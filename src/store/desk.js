// The Desk: the single authority for everything the human leaves for their sessions — items with a
// delivery time (directives), memos and pool drafts, pinned north stars, approval decisions — and
// for whether the human is watching right now. It lives in the tower's memory. Files are journals
// for the UI and for restarts; a hook never trusts them, it asks the Desk over HTTP on the address
// the tower bound. So a process that edits the state directory can make noise, but it cannot forge
// a directive or an approval (D6).
//
// An item is what the human queued for a session (ARCHITECTURE: 지시, D35):
//   when 'now'      handed to the next hook point: after a tool batch, or with the next prompt
//   when 'turnEnd'  handed out by a `Stop` as the session's next prompt, one per stop, in the order they
//                   became turn-end items, under the release guard (src/core/release.js): held when the turn
//                   ended on a question (or the hook could not tell), after a denial or a withdrawal, past
//                   `directives.chain` such items since the human last prompted
//   when 'hold'     never handed out by a hook: the human copies it and pastes it themselves
// The claim table in claim() is the only place an item leaves the desk for a session.
import crypto from 'node:crypto';
import { isSafeId } from './state.js';
import { Notes, DeskError, ReadOnlyError, ORIGINS } from './notes.js';
import { HELD_WHY, SELF_LIFTING } from '../core/release.js';

export { DeskError, ReadOnlyError };

const CLAIM_RETRY_MS = 120_000;
const MAX_ATTEMPTS = 3;
/**
 * What the now items handed out at once may take of the hook's context, which Claude Code caps at 10,000 characters
 * (GROUND-TRUTH §3): each item's words with the marker line before them and the blank line after (itemCost). The rest
 * is room for the hook's heading over them. A north star in the same context is the route's to take off it.
 */
export const CLAIM_BUDGET = 9000;
/** `[centaur:directive:<id>]\n` before an item and `\n\n` after it, as the hook prints them (src/hooks/hook.js directiveText). */
const MARK = '[centaur:directive:]\n'.length + '\n\n'.length;
const itemCost = (d) => d.text.length + d.id.length + MARK;
const APPROVAL_GRACE_MS = 20_000;
const WATCHING_MS = 30_000;
/**
 * How long a hidden tab with notifications on counts as watching after its last beat, under gate.waitForNotified (D90):
 * a browser slows a hidden tab's timers to one a minute, so a 30-second beat comes late.
 */
const NOTIFIED_MS = 150_000;
/** How long a stop waits for a hook point (armed), or for the turn's end once a hook took it (applied) (D85). */
const STOP_TTL_MS = 15 * 60_000;
const MAX_STOPS = 1000;             // sessions whose last stop the desk remembers
const HISTORY = 50;                 // finished items kept per session, besides the open ones
const OPEN_ITEMS = 50;              // items still waiting or in delivery, per session
const MAX_TEXT = 4000;
const HEAD = 200;                   // characters of a command an approval head carries
// Hooks file approval requests without a token, so every list they can grow has a ceiling.
const MAX_PENDING_PER_SESSION = 3;
const MAX_PENDING = 30;
const MAX_DECIDED = 200;
const MAX_WAITERS = 100;
const MAX_UNWRITTEN = 100;          // decisions the journal could not take yet; past that the oldest is given up
const NO_FILES = 'null|null';      // what sessionStamp() says of a session with no journal and no pin
const MAX_WATCHERS = 32;
const MAX_PROMPTS = 10_000;         // sessions whose latest human prompt the desk remembers

export const WHEN = ['now', 'turnEnd', 'hold'];
/** Statuses of an item that is not finished: it may still be delivered, edited, copied or cancelled. */
const OPEN = new Set(['pending', 'claimed', 'held', 'draft', 'copied']);
/** Statuses the human may still change (claimed is on its way; the others are finished). */
const EDITABLE = new Set(['pending', 'held', 'draft', 'copied']);
/**
 * How human the source of an item's words is: the assisting session's least, a memo's or the pool's next, the human's
 * own typing most. The page orders the words in its composer the same way (web/js/notes.js HUMAN).
 */
const ORIGIN_HUMAN = { assistant: 0, memo: 1, pool: 1, typed: 2 };

const newId = (now) => `${now.toString(36)}-${crypto.randomBytes(5).toString('hex')}`;

/** A stop that may still reach the session: asked for and not yet taken (armed), or taken by a hook (applied). */
const LIVE_STOP = new Set(['armed', 'applied']);
/** The hook points at which a stop is handed out and taken: a tool call, the end of a tool batch, a permission check, a gate that waited. */
const STOP_POINTS = new Set(['PreToolUse', 'PostToolBatch', 'PermissionRequest', 'approval']);
/** The hook points at which the turn ends, and the word a stop ended there keeps. At these a stop is only read. */
const TURN_ENDS = { Stop: 'stop', StopFailure: 'stopFailure', Interrupt: 'interrupt', UserPromptSubmit: 'prompt' };
/**
 * Besides those, a new process for the session ends a stop (`start`): a SessionStart reported only when the session
 * was started, resumed or cleared (src/server/routes/desk.js), never for a compaction mid-turn — whatever turn a stop
 * was asked for is over then. Nothing is handed out there.
 */
const ENDS_A_STOP = { ...TURN_ENDS, SessionStart: 'start' };

/** Too many approvals are already waiting for the human; the hook asks in the terminal instead. */
export class ApprovalLimitError extends Error {}

// ── what a journal may give back ────────────────────────────────────────────────────────────────
// Anything can be in a file. A record comes back as the fields the desk itself writes, each of its
// own type, or not at all — so nothing downstream meets a status that is not a string.
const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const label = (value) => (typeof value === 'string' && value ? value.slice(0, 80) : null);
const revOf = (value) => (Number.isInteger(value) && value > 0 ? value : 1);
/** What an allow does for a request, as its hook filed it: true or false, or null when that is not known. */
const grantsOf = (value) => (value === true || value === false ? value : null);

function directiveFrom(d, sessionId) {
  if (d === null || typeof d !== 'object' || !isSafeId(d.id) || typeof d.text !== 'string' || typeof d.status !== 'string' || !d.status) return null;
  const out = {
    id: d.id, sessionId, text: d.text.slice(0, MAX_TEXT), when: WHEN.includes(d.when) ? d.when : 'now', status: d.status.slice(0, 20),
    origin: ORIGINS.includes(d.origin) ? d.origin : 'typed', by: label(d.by), rev: revOf(d.rev), queuedAt: num(d.queuedAt), attempts: num(d.attempts), via: str(d.via, 40) || null,
  };
  for (const key of ['claimedAt', 'deliveredAt', 'copiedAt', 'heldAt', 'turnEndAt']) if (typeof d[key] === 'number' && Number.isFinite(d[key])) out[key] = d[key];
  if (HELD_WHY.includes(d.heldWhy)) out.heldWhy = d.heldWhy;
  if (d.fromDisk === true) out.fromDisk = true;
  return out;
}

/** The journal holds decisions: a line without one is not a request anybody is waiting on. */
function approvalFrom(a) {
  if (a === null || typeof a !== 'object' || typeof a.id !== 'string' || !a.id || typeof a.decision !== 'string' || !a.decision) return null;
  return {
    id: a.id.slice(0, 64), sessionId: str(a.sessionId, 128), tool: str(a.tool, 200), command: str(a.command, 60_000), segment: str(a.segment, 4000), rule: str(a.rule, 100), why: str(a.why, 500),
    cwd: str(a.cwd, 1000) || null, agentId: str(a.agentId, 200) || null, requestedAt: num(a.requestedAt), expiresAt: num(a.expiresAt), deadline: num(a.deadline), timeoutSec: num(a.timeoutSec),
    decision: a.decision.slice(0, 20), note: str(a.note, 500), decidedAt: typeof a.decidedAt === 'number' && Number.isFinite(a.decidedAt) ? a.decidedAt : null, decidedBy: label(a.decidedBy),
    grants: grantsOf(a.grants), ...(a.stopped === true ? { stopped: true } : {}),
  };
}

/** The same words however they were spaced: how a pasted item is recognised among the human's prompts. */
const words = (text) => text.replace(/\s+/g, ' ').trim();

/** The first `HEAD` characters of a command, never ending on half a surrogate pair. */
function headOf(command) {
  if (command.length <= HEAD) return command;
  const cut = command.slice(0, HEAD);
  const last = cut.charCodeAt(HEAD - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
function linesOf(command) {
  if (!command) return 0;
  let n = 1;
  for (let i = command.indexOf('\n'); i !== -1; i = command.indexOf('\n', i + 1)) n += 1;
  return n;
}

export class Desk {
  /**
   * Reads the journals and writes nothing: a desk only starts rewriting them in takeOwnership(),
   * so a tower that fails to start cannot disturb the one that is running.
   * @param {{state:import('./state.js').State, clock?:()=>number, policy?:()=>object, readOnly?:boolean, limits?:{items?:number}}} o
   *   policy: the policy in force, read when it matters (watching(): gate.waitForNotified) — injected as the clock is;
   *     the state directory's policy file when left out
   *   readOnly: show journals without taking ownership (used by snapshot, watch and doctor)
   *   limits.items: open items per session (tests raise it to measure growth)
   */
  constructor({ state, clock = Date.now, policy = null, readOnly = false, limits = {} }) {
    this.state = state;
    this.clock = clock;
    this.policy = typeof policy === 'function' ? policy : () => state.config();
    this.readOnly = readOnly;
    this.limits = { items: OPEN_ITEMS, ...limits };
    this.startedAt = clock();
    this.directives = new Map();
    this.northStars = new Map();
    this.approvals = new Map();         // pending in the order asked, then decided in the order decided
    this.waiters = new Map();
    this.waiting = 0;
    this.unwritten = [];                // decided approvals the journal still owes a line, oldest first
    this.watchingAt = 0;
    this.notifiedAt = 0;                // the last beat of a hidden tab with notifications on (D90)
    this.presence = new Map();          // actor → { kind, label, at, notifiedAt }, oldest beat first
    // session → its last stop (D85), live or finished, in memory only: a restarted tower has none (D6).
    this.stops = new Map();
    // session → { at, stopId }: when its turn was last stopped, on the desk's clock — a stop a hook took, or an Esc
    // (turnFacts' stoppedSince). Not when a stop was only asked for: one cancelled or never taken stopped nothing.
    this.stopNotes = new Map();
    // session → when its last approval request went back to the terminal because nobody watched (lastGaveBack).
    this.gaveBack = new Map();
    // session → { ts, at }: the latest human prompt's time in its transcript, and when this desk first saw it on its own
    // clock. Only `at` is compared with claims and decisions (notePrompt()).
    this.prompts = new Map();
    this.notes = new Notes({ state, clock, readOnly });
    this.stamps = new Map();            // read-only: what each journal was when last read (reread())
    for (const id of state.sessionIds()) this.readSession(id);
    this.readApprovals();
  }

  /** One session's journals as this desk shows them: its pinned north star and its items. */
  readSession(id) {
    if (this.readOnly) this.stamps.set(id, this.sessionStamp(id));
    this.northStars.delete(id);
    this.directives.delete(id);
    const pin = this.state.read(id, 'northstar');
    // A file cannot vouch for itself: whatever it says about `confirmed`, a pin read from disk is
    // only shown until the human confirms it in this run. It may have been planted while no tower ran.
    if (pin && typeof pin.text === 'string' && pin.text) this.northStars.set(id, { text: pin.text.slice(0, 4000), source: 'human', updatedAt: Number(pin.updatedAt) || 0, confirmed: false, by: label(pin.by) });
    const list = this.state.read(id, 'directives');
    if (!Array.isArray(list)) return;
    const kept = list.slice(-(this.limits.items + HISTORY)).map((d) => directiveFrom(d, id)).filter(Boolean);
    // What a previous tower run left is shown, never delivered: whatever was waiting comes back as a
    // draft the human sends again or not, and nothing from disk carries a hold reason. Nor does anything from disk
    // become delivered by what the transcripts show (observeDelivered(), observePrompts()) until the human acts on it.
    this.directives.set(id, this.readOnly ? kept : kept.map((d) => {
      const x = { ...d, fromDisk: true };
      if ((x.when === 'now' || x.when === 'turnEnd') && (x.status === 'pending' || x.status === 'claimed' || x.status === 'held')) {
        x.status = 'draft';
        delete x.heldWhy;
      }
      return x;
    }));
  }

  /** The decided approvals the journal holds. Nothing waiting is ever in it: a request lives in the tower's memory (D30). */
  readApprovals() {
    if (this.readOnly) this.stamps.set('', this.state.stamp(null, 'approvals'));
    for (const a of this.state.readLog('approvals', HISTORY).map(approvalFrom)) if (a) this.approvals.set(a.id, a);
  }

  sessionStamp(id) { return `${this.state.stamp(id, 'directives')}|${this.state.stamp(id, 'northstar')}`; }

  /**
   * A desk that only shows the journals reads again the ones that changed since it last read them, so a reader that
   * outlives a change (a live watch) shows what a tower running elsewhere has queued, delivered, held or decided since.
   * A tower's own desk never does: what it holds in memory is what it journals.
   * @param {string[]|null} [ids] the sessions to look at; every session with state when left out
   * @returns {string[]} the sessions whose items, pin or decided approvals were read again
   */
  reread(ids = null) {
    if (!this.readOnly) return [];
    const changed = new Set();
    for (const id of ids ?? this.state.sessionIds()) {
      // A session never read had no files when this desk was made: no files now is no change.
      if (!isSafeId(id) || (this.stamps.get(id) ?? NO_FILES) === this.sessionStamp(id)) continue;
      this.readSession(id);
      changed.add(id);
    }
    if (this.stamps.get('') !== this.state.stamp(null, 'approvals')) {
      const before = new Map([...this.approvals].map(([id, a]) => [id, JSON.stringify(a)]));
      this.approvals = new Map();
      this.readApprovals();
      for (const [id, a] of this.approvals) if (before.get(id) !== JSON.stringify(a)) changed.add(a.sessionId);
      for (const id of before.keys()) if (!this.approvals.has(id)) changed.add(JSON.parse(before.get(id)).sessionId);
    }
    return [...changed];
  }

  /** A desk that only shows the journals has no tower behind it to deliver a directive or to stand by a pin: it takes none. */
  assertWritable() { if (this.readOnly) throw new ReadOnlyError('this desk is read-only'); }

  /**
   * Makes this desk the one that writes the journals: what the previous run left queued is recorded
   * as drafts and the inbox flags hooks read are reset. The tower calls it once it is listening.
   */
  takeOwnership() {
    if (this.readOnly) return;
    for (const sessionId of this.directives.keys()) this.persist(sessionId);
  }

  /**
   * The turn-end item a `Stop` would ask the guard about: of those still waiting (pending or held), the one that
   * became a turn-end item first (`turnEndAt`, or when it was queued). Turn-end items are the human's next prompts
   * in the order they made them so, so a later one never goes ahead of an earlier one; one held for the human holds
   * the queue behind it.
   */
  static firstTurnEnd(list) {
    let first = null;
    for (const d of list) {
      if (d.when !== 'turnEnd' || (d.status !== 'pending' && d.status !== 'held')) continue;
      if (first === null || Desk.turnEndOf(d) < Desk.turnEndOf(first)) first = d;
    }
    return first;
  }
  /** When an item became a turn-end item: when it was queued as one, or when the human made it one later. */
  static turnEndOf(d) { return typeof d.turnEndAt === 'number' ? d.turnEndAt : d.queuedAt; }
  /** Whether a `Stop` may ask the guard about this item now: not while it waits for the human's release. */
  static askable(d) { return d !== null && (d.status === 'pending' || SELF_LIFTING.has(d.heldWhy)); }

  /** What a hook may find for this session: the now items, and the turn-end items a `Stop` may hand out. */
  static inboxOf(list) {
    let pending = 0;
    let turnEnd = 0;
    for (const d of list) {
      if (d.when === 'now' && d.status === 'pending') pending += 1;
      else if (d.when === 'turnEnd' && (d.status === 'pending' || d.status === 'held')) turnEnd += 1;
    }
    // Behind an item held for the human nothing goes, so there is nothing for a hook to ask about.
    return { pending, turnEnd: Desk.askable(Desk.firstTurnEnd(list)) ? turnEnd : 0 };
  }

  /** Keeps every open item and the newest finished ones, in memory and in the journal. */
  trim(sessionId) {
    const list = this.directives.get(sessionId) ?? [];
    let finished = list.reduce((n, d) => n + (OPEN.has(d.status) ? 0 : 1), 0);
    if (finished <= HISTORY) return list;
    const kept = list.filter((d) => OPEN.has(d.status) || (finished-- <= HISTORY));
    this.directives.set(sessionId, kept);
    return kept;
  }

  persist(sessionId) {
    if (this.readOnly) return;
    const list = this.trim(sessionId);
    this.state.write(sessionId, 'directives', list);
    this.state.setInbox(sessionId, Desk.inboxOf(list));
  }

  /** Runs `change` on an item and journals it; a change the journal cannot take is put back and thrown. */
  commit(sessionId, d, change) {
    const before = { ...d };
    change(d);
    try { this.persist(sessionId); } catch (err) {
      for (const key of Object.keys(d)) if (!(key in before)) delete d[key];
      Object.assign(d, before);
      try { this.persist(sessionId); } catch { /* the journal cannot be written either way */ }
      throw err;
    }
    return { ...d };
  }

  static text(text) {
    if (typeof text !== 'string' || !text.trim()) throw new DeskError('empty', 'directive text is empty');
    if (text.length > MAX_TEXT) throw new DeskError('too_long', `directive is longer than ${MAX_TEXT} characters`, { limit: MAX_TEXT });
    return text;
  }

  // ── items ─────────────────────────────────────────────────────────────────────────────────────
  /**
   * Queues what the human left for a session.
   * @param {{when?:'now'|'turnEnd'|'hold', origin?:'typed'|'pool'|'memo'|'assistant', by?:string|null}} [o]
   *   by: the actor the door attributed the request to — never a name from a request body
   * @throws {DeskError} bad_when, bad_origin, empty, too_long, item_limit; {ReadOnlyError}
   */
  queueDirective(sessionId, text, { when = 'now', origin = 'typed', by = null } = {}) {
    this.assertWritable();
    if (!WHEN.includes(when)) throw new DeskError('bad_when', `when must be one of ${WHEN.join(', ')}`);
    if (!ORIGINS.includes(origin)) throw new DeskError('bad_origin', `origin must be one of ${ORIGINS.join(', ')}`);
    Desk.text(text);
    const had = this.directives.has(sessionId);
    const list = this.directives.get(sessionId) ?? [];
    if (list.filter((d) => OPEN.has(d.status)).length >= this.limits.items) throw new DeskError('item_limit', `${this.limits.items} items already wait for this session`);
    const now = this.clock();
    const d = { id: newId(now), sessionId, text, when, status: 'pending', origin, by: label(by), rev: 1, queuedAt: now, attempts: 0, via: null };
    list.push(d);
    this.directives.set(sessionId, list);
    try {
      this.state.sessionDir(sessionId);
      this.persist(sessionId);
    } catch (err) {
      // Not journalled means not queued: the human must not be shown a pending item that the flag
      // file hooks read does not announce. The journal may be half written, so it is put back too.
      list.splice(list.indexOf(d), 1);
      try { this.persist(sessionId); } catch { /* the journal cannot be written either way */ }
      if (!had) this.directives.delete(sessionId);
      throw err;
    }
    return { ...d };
  }

  find(sessionId, id) {
    const d = (this.directives.get(sessionId) ?? []).find((x) => x.id === id);
    if (!d) throw new DeskError('unknown', 'no such item');
    return d;
  }
  getDirective(sessionId, id) { const d = (this.directives.get(sessionId) ?? []).find((x) => x.id === id); return d ? { ...d } : null; }

  static assertEditable(d) {
    if (d.status === 'claimed' || d.status === 'delivered') throw new DeskError('already_delivered', 'it is already on its way to the session', { item: { ...d } });
    if (!EDITABLE.has(d.status)) throw new DeskError('not_editable', `an item that is ${d.status} cannot be changed`, { item: { ...d } });
  }
  /** The human acts on what they saw: the revision they name must be the item's (no_rev when they name none). */
  static assertRev(d, rev) {
    if (rev === undefined || rev === null) throw new DeskError('no_rev', 'say which revision of it you saw (rev)');
    if (rev !== d.rev) throw new DeskError('stale', 'it was changed since you saw it', { item: { ...d } });
  }

  /**
   * Changes the text or the delivery time of an item the human has not let go of yet. A new delivery
   * time sends it (again): a draft or a held item becomes pending; a new text alone does not. An item that
   * becomes a turn-end item now (from another delivery time, or a draft or copied item sent again) takes its
   * place behind the turn-end items already waiting; one that already waited keeps its place.
   * Either way the item is now the human's in this run: no longer from disk. An edit may say where its words came from
   * (`origin`): the item keeps the less human of what it was and that (ORIGIN_HUMAN), so words of the assisting
   * session, a memo or the pool merged into it are no longer saved as typed, and no edit makes an item more human than
   * it was.
   * @param {{text?:string, when?:string, origin?:string, rev:number, by?:string|null}} patch rev: the revision the human saw
   * @throws {DeskError} no_rev, stale, already_delivered, not_editable, bad_when, bad_origin, empty, too_long
   */
  editDirective(sessionId, id, { text, when, origin, rev, by = null } = {}) {
    this.assertWritable();
    const d = this.find(sessionId, id);
    Desk.assertEditable(d);
    Desk.assertRev(d, rev);
    if (when !== undefined && !WHEN.includes(when)) throw new DeskError('bad_when', `when must be one of ${WHEN.join(', ')}`);
    if (origin !== undefined && !ORIGINS.includes(origin)) throw new DeskError('bad_origin', `origin must be one of ${ORIGINS.join(', ')}`);
    if (text !== undefined) Desk.text(text);
    return this.commit(sessionId, d, (x) => {
      if (text !== undefined) x.text = text;
      if (origin !== undefined && ORIGIN_HUMAN[origin] < (ORIGIN_HUMAN[x.origin] ?? ORIGIN_HUMAN.typed)) x.origin = origin;
      if (when !== undefined) {
        const waited = x.when === 'turnEnd' && (x.status === 'pending' || x.status === 'held');
        if (when === 'turnEnd' && !waited) x.turnEndAt = this.clock();
        x.when = when;
        x.status = 'pending';
        delete x.heldWhy; delete x.heldAt; delete x.copiedAt;
      }
      x.rev += 1;
      x.by = label(by) ?? x.by;
      delete x.fromDisk;
    });
  }

  /**
   * Withdraws an item the human has not let go of yet.
   * @param {{rev?:number, by?:string|null}} [o] a revision, when given, must be the item's (the route always gives one)
   * @returns {boolean} whether it was cancelled (false: unknown, or already on its way or finished)
   * @throws {DeskError} stale — the revision given is not the item's
   */
  cancelDirective(sessionId, id, { rev, by = null } = {}) {
    const d = (this.directives.get(sessionId) ?? []).find((x) => x.id === id);
    if (!d) return false;
    if (rev !== undefined) Desk.assertRev(d, rev);
    if (!EDITABLE.has(d.status)) return false;
    this.assertWritable();
    this.commit(sessionId, d, (x) => { x.status = 'cancelled'; x.rev += 1; x.by = label(by) ?? x.by; });
    return true;
  }

  /**
   * The human saw why a turn-end item is held and puts it back in the queue, in its place. Nothing more: every check
   * runs again at the next `Stop`, so a new question, denial or withdrawal holds it again and the human sees that
   * hold. A hold that lifts by itself (a spent chain, `chain: 0`) is not released.
   * @param {{rev:number, by?:string|null}} o rev: the revision the human saw
   * @throws {DeskError} no_rev, stale, not_held, not_releasable, unknown
   */
  releaseDirective(sessionId, id, { rev, by = null } = {}) {
    this.assertWritable();
    const d = this.find(sessionId, id);
    Desk.assertRev(d, rev);
    if (d.status !== 'held') throw new DeskError('not_held', 'it is not held', { item: { ...d } });
    if (SELF_LIFTING.has(d.heldWhy)) throw new DeskError('not_releasable', 'this hold lifts by itself: after your next prompt, or when the policy changes', { item: { ...d } });
    return this.commit(sessionId, d, (x) => {
      x.status = 'pending';
      delete x.heldWhy; delete x.heldAt;
      x.rev += 1; x.by = label(by) ?? x.by;
    });
  }

  /**
   * The human copied the item out to paste it themselves: no hook hands it out any more, and a human prompt with
   * its words marks it delivered (observePrompts()). The human acted on it: it is no longer from disk.
   * @param {{rev:number, by?:string|null}} o rev: the revision the human saw
   */
  markCopied(sessionId, id, { rev, by = null } = {}) {
    this.assertWritable();
    const d = this.find(sessionId, id);
    Desk.assertEditable(d);
    Desk.assertRev(d, rev);
    return this.commit(sessionId, d, (x) => {
      x.status = 'copied'; x.copiedAt = this.clock();
      delete x.heldWhy; delete x.heldAt; delete x.fromDisk;
      x.rev += 1; x.by = label(by) ?? x.by;
    });
  }

  listDirectives(sessionId) { return (this.directives.get(sessionId) ?? []).map((d) => ({ ...d })); }
  /** Items still waiting to reach the session: queued, on their way, or held at a turn's end. */
  pendingCount(sessionId) { return (this.directives.get(sessionId) ?? []).filter((d) => d.when !== 'hold' && (d.status === 'pending' || d.status === 'claimed' || d.status === 'held')).length; }

  /**
   * The claim table, the only way an item leaves the desk for a session:
   *   PostToolBatch, UserPromptSubmit (any via but Stop)  the now items, oldest first, within `budget`
   *   Stop, stopActive false   the now items if there are any; otherwise the first turn-end item alone, if released
   *   Stop, stopActive true    never a now item; the first turn-end item alone, if released
   *   any                      hold, draft and copied items: never
   * "Released" is what `release` says — the guard's answer (src/core/release.js), or a function of the
   * item giving it. Without a guard no turn-end item goes. When the guard says no, the first turn-end
   * item is held with the reason; one held for a spent chain or `chain: 0` is asked about again at the
   * next `Stop`, one held for the human (question, unknown end, denial, withdrawal) waits for their release, which
   * puts it back to be asked about at the next `Stop` like any other.
   * @param {{via?:string, stopActive?:boolean, release?:{ok:boolean, why?:string}|((item:object)=>{ok:boolean, why?:string}),
   *          budget?:number, held?:Array<{id:string, why:string}>}} [o] held: receives the items this call held
   * @returns {Array<{id:string, text:string, when:string}>}
   */
  claim(sessionId, { via, stopActive = false, release, budget = CLAIM_BUDGET, held = null } = {}) {
    const list = this.directives.get(sessionId) ?? [];
    const now = this.clock();
    const out = [];
    let changed = false;
    const take = (d) => {
      d.status = 'claimed'; d.claimedAt = now; d.via = via ?? null; d.attempts += 1;
      delete d.heldWhy; delete d.heldAt;
      out.push({ id: d.id, text: d.text, when: d.when });
    };
    const nowItems = () => {
      let used = 0;
      for (const d of list) {
        if (d.status !== 'pending' || d.when !== 'now') continue;
        if (out.length && used + itemCost(d) > budget) break;
        take(d);
        used += itemCost(d);
      }
    };
    if (via !== 'Stop') nowItems();
    else {
      if (stopActive !== true) nowItems();
      if (!out.length && release) {
        const first = Desk.firstTurnEnd(list);
        // Held for the human (a question, a denial, a withdrawal): it waits for their release, and so does the queue behind it.
        if (first && !Desk.askable(first)) held?.push({ id: first.id, why: first.heldWhy });
        else if (first) {
          const verdict = typeof release === 'function' ? release({ ...first }) : release;
          if (verdict?.ok === true) take(first);
          else {
            const why = HELD_WHY.includes(verdict?.why) ? verdict.why : 'off';
            if (first.status !== 'held' || first.heldWhy !== why) { first.status = 'held'; first.heldWhy = why; first.heldAt = now; changed = true; }
            held?.push({ id: first.id, why });
          }
        }
      }
    }
    if (out.length || changed) this.persist(sessionId);
    return out;
  }

  /**
   * The human prompted: notes when this desk first saw the session's latest human prompt, on the desk's own clock.
   * The transcript's time (`ts`) only tells a newer prompt from one already seen; it is never compared with the
   * desk's clock, on which claims and decisions are timed, so a transcript clock that runs ahead or behind changes no
   * hold. A prompt dated no later than one already seen starts nothing: that can only hold more, never less.
   * The index shows the desk each new prompt as it reads it (observePrompts()); the routes have it read the
   * session first wherever a time is compared (a Stop, an approval request, a decision).
   */
  notePrompt(sessionId, ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return;
    const seen = this.prompts.get(sessionId);
    if (seen && seen.ts >= ts) return;
    this.prompts.delete(sessionId);
    this.prompts.set(sessionId, { ts, at: this.clock() });
    if (this.prompts.size > MAX_PROMPTS) this.prompts.delete(this.prompts.keys().next().value);
  }

  /**
   * What the release guard needs to know about this session since the human last prompted, every time on the
   * desk's clock: since this desk first saw that prompt (notePrompt()).
   * @param {{lastPromptTs?:number|null}} [o] the index's last human prompt, in the transcript's time: noted if it is
   *   new; no prompt seen at all → since this desk started
   * @returns {{chainUsed:number, deniedSince:boolean, withdrawnSince:boolean, passedOnly:boolean, since:number}}
   *   withdrawnSince counts an expired request too: it went back to the terminal as well; passedOnly: there was a
   *   withdrawal and every one was a request the gate stepped aside from because nobody watched (note `passed`).
   *   A request a stop settled (`stopped`) is not a denial here: stoppedSince() counts it (C4)
   */
  turnFacts(sessionId, { lastPromptTs } = {}) {
    this.notePrompt(sessionId, lastPromptTs);
    const since = this.prompts.get(sessionId)?.at ?? this.startedAt;
    let chainUsed = 0;
    for (const d of this.directives.get(sessionId) ?? []) if (d.when === 'turnEnd' && typeof d.claimedAt === 'number' && d.claimedAt >= since) chainUsed += 1;
    let deniedSince = false;
    let withdrawnSince = false;
    let handedBack = false;
    for (const a of this.approvals.values()) {
      if (a.sessionId !== sessionId || a.decidedAt === null || a.decidedAt < since) continue;
      if (a.stopped === true) continue;
      if (a.decision === 'deny') deniedSince = true;
      else if (a.decision === 'withdrawn' || a.decision === 'expired') {
        withdrawnSince = true;
        if (a.decision === 'expired' || a.note !== 'passed') handedBack = true;
      }
    }
    return { chainUsed, deniedSince, withdrawnSince, passedOnly: withdrawnSince && !handedBack, since };
  }

  /**
   * Whether the session's turn was stopped since the human last prompted, on the desk's clock as turnFacts() times it
   * (the release guard's `stoppedSince`, D85): a stop a hook took, an Esc of the user's, or an approval request a stop
   * settled (`stopped`). A stop only asked for, cancelled or never taken stopped nothing.
   * @param {{lastPromptTs?:number|null}} [o] as turnFacts() takes it
   */
  stoppedSince(sessionId, { lastPromptTs } = {}) {
    this.notePrompt(sessionId, lastPromptTs);
    const since = this.prompts.get(sessionId)?.at ?? this.startedAt;
    const note = this.stopNotes.get(sessionId);
    if (note && note.at >= since) return true;
    for (const a of this.approvals.values()) if (a.sessionId === sessionId && a.stopped === true && a.decidedAt !== null && a.decidedAt >= since) return true;
    return false;
  }

  /**
   * Marks items delivered once their marker has been seen in the session's transcript (observed: only a hook puts it
   * there). Never an item read from disk that the human has not acted on in this run: a file and a transcript line
   * together could otherwise show words the human never queued as delivered.
   */
  observeDelivered(sessionId, ids) {
    let changed = false;
    for (const d of this.directives.get(sessionId) ?? []) {
      if (OPEN.has(d.status) && d.fromDisk !== true && ids.has(d.id)) { d.status = 'delivered'; d.deliveredAt = this.clock(); changed = true; }
    }
    if (changed) this.persist(sessionId);
    return changed;
  }

  /**
   * The index calls this with the human's prompts as it reads them. The newest is noted as the human's latest prompt
   * (notePrompt()). A copied item is delivered by hand when a human prompt with the same words (however spaced)
   * appears at or after the moment it was copied; never one read from disk that the human has not acted on in this
   * run (a planted `copied` item stays from disk).
   * @param {Array<{text:string, ts:number}>} prompts
   */
  observePrompts(sessionId, prompts) {
    if (!Array.isArray(prompts)) return false;
    const latest = new Map();          // words → the latest time they were prompted
    let newest = null;
    for (const p of prompts) {
      if (p === null || typeof p !== 'object' || typeof p.text !== 'string' || typeof p.ts !== 'number' || !Number.isFinite(p.ts)) continue;
      if (newest === null || p.ts > newest) newest = p.ts;
      const key = words(p.text);
      if (key && !(latest.get(key) >= p.ts)) latest.set(key, p.ts);
    }
    this.notePrompt(sessionId, newest);
    const copied = (this.directives.get(sessionId) ?? []).filter((d) => d.status === 'copied' && d.fromDisk !== true);
    if (!copied.length) return false;
    let changed = false;
    for (const d of copied) {
      const ts = latest.get(words(d.text));
      if (ts !== undefined && ts >= (d.copiedAt ?? 0)) { d.status = 'delivered'; d.via = 'hand'; d.deliveredAt = this.clock(); changed = true; }
    }
    if (changed) this.persist(sessionId);
    return changed;
  }

  // ── memos and the pool (notes.js) ─────────────────────────────────────────────────────────────
  /** @param {string} scope a session id, or '*' for every session */
  memos(scope) { return this.notes.memos(scope); }
  memo(scope, text, { by = null } = {}) { return this.notes.add(scope, text, { by }); }
  editMemo(scope, mid, patch = {}) { return this.notes.edit(scope, mid, patch); }
  dropMemo(scope, mid, opts = {}) { return this.notes.drop(scope, mid, opts); }
  pool() { return this.notes.pool(); }
  poolAdd(text, opts = {}) { return this.notes.poolAdd(text, opts); }
  poolEdit(pid, patch = {}) { return this.notes.poolEdit(pid, patch); }
  poolDrop(pid, opts = {}) { return this.notes.poolDrop(pid, opts); }

  /**
   * Gives a pool draft to a session as an item with a delivery time. A snippet stays in the pool to be
   * used again; any other draft moves. The item's origin stays where the words came from: an
   * assisting session's or a memo's draft is still theirs, a draft the human typed into the pool is 'pool'.
   */
  poolAssign(pid, sessionId, { when = 'now', by = null, rev } = {}) {
    this.assertWritable();
    const p = this.notes.poolFind(pid);
    if (rev !== undefined) Notes.checkRev(p, rev);
    const origin = p.origin === 'assistant' || p.origin === 'memo' ? p.origin : 'pool';
    const d = this.queueDirective(sessionId, p.text, { when, origin, by });
    if (!p.snippet) {
      try { this.notes.poolDrop(pid); } catch (err) {
        // The draft could not leave the pool: the item does not stay queued either, or it could be sent twice.
        const item = this.find(sessionId, d.id);
        item.status = 'cancelled';
        try { this.persist(sessionId); } catch { /* reported by the throw below */ }
        throw err;
      }
    }
    return d;
  }

  // ── north star ────────────────────────────────────────────────────────────────────────────────
  /** The pin with its `confirmed` flag. Only a confirmed pin may be injected as the human's word. */
  northStar(sessionId) { const pin = this.northStars.get(sessionId); return pin ? { ...pin } : null; }
  setNorthStar(sessionId, text, { by = null } = {}) {
    this.assertWritable();
    const before = this.northStars.get(sessionId);
    const pin = { text, source: 'human', updatedAt: this.clock(), confirmed: true, by: label(by) };
    this.northStars.set(sessionId, pin);
    try { this.state.write(sessionId, 'northstar', pin); } catch (err) {
      // What could not be saved is not pinned: the pin the human last saw saved stays.
      if (before) this.northStars.set(sessionId, before); else this.northStars.delete(sessionId);
      throw err;
    }
    return { ...pin };
  }
  /** The human looked at a pin that came from disk and said it is theirs. @returns the pin, or null if nothing is pinned */
  confirmNorthStar(sessionId, { by = null } = {}) {
    this.assertWritable();
    const pin = this.northStars.get(sessionId);
    if (!pin) return null;
    if (!pin.confirmed) {
      const before = { ...pin };
      pin.confirmed = true;
      pin.by = label(by) ?? pin.by;
      try { this.state.write(sessionId, 'northstar', pin); } catch (err) { Object.assign(pin, before); throw err; }
    }
    return { ...pin };
  }

  // ── approvals ─────────────────────────────────────────────────────────────────────────────────
  /**
   * @param {{sessionId:string, tool:string, command:string, segment?:string, rule:string, why?:string, cwd?:string|null, agentId?:string|null, timeoutSec?:number, grants?:boolean|null}} request
   *   command: everything that would run; segment: the simple command inside it that matched the rule; grants: what an
   *   allow does as the hook will act on it (true: it also skips Claude Code's own permission check), null when not known —
   *   kept for the surfaces to word Allow by, never handed back to the hook
   * @returns the record: `deadline` is what the hook waits for (requestedAt + timeoutSec), `expiresAt`
   *   when the desk gives up on a hook that never came back (a grace later)
   * @throws {ApprovalLimitError} when too many requests are already waiting
   */
  requestApproval({ sessionId, tool, command, segment = '', rule, why = '', cwd = null, agentId = null, timeoutSec = 120, grants = null }) {
    const pending = [...this.approvals.values()].filter((a) => a.decision === null);
    if (pending.filter((a) => a.sessionId === sessionId).length >= MAX_PENDING_PER_SESSION) throw new ApprovalLimitError(`${MAX_PENDING_PER_SESSION} approvals are already waiting for this session`);
    if (pending.length >= MAX_PENDING) throw new ApprovalLimitError(`${MAX_PENDING} approvals are already waiting`);
    const now = this.clock();
    const sec = typeof timeoutSec === 'number' && Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : 120;
    // The command is kept whole: the human decides on exactly what they are shown.
    const a = {
      id: newId(now), sessionId, tool, command: String(command ?? ''), segment: String(segment ?? ''), rule, why, cwd, agentId,
      requestedAt: now, deadline: now + sec * 1000, timeoutSec: sec, expiresAt: now + sec * 1000 + APPROVAL_GRACE_MS, decision: null, note: '', decidedAt: null, decidedBy: null,
      grants: grantsOf(grants),
    };
    this.approvals.set(a.id, a);
    return { ...a };
  }
  getApproval(id) { const a = this.approvals.get(id); return a ? { ...a } : null; }
  pendingApprovals() { return [...this.approvals.values()].filter((a) => a.decision === null).map((a) => ({ ...a })); }
  recentApprovals(limit = 20) { return [...this.approvals.values()].filter((a) => a.decision !== null).slice(-limit).map((a) => ({ ...a })); }
  approvalsFor(sessionId) { return [...this.approvals.values()].filter((a) => a.decision === null && a.sessionId === sessionId).length; }
  /** What an overview carries of each waiting request: a head of the command, its length and lines — never the rest (D41). */
  approvalHeads() {
    return [...this.approvals.values()].filter((a) => a.decision === null).map((a) => ({
      id: a.id, sessionId: a.sessionId, rule: a.rule, why: a.why, tool: a.tool, cwd: a.cwd, agentId: a.agentId, requestedAt: a.requestedAt, deadline: a.deadline,
      head: headOf(a.command), length: a.command.length, lines: linesOf(a.command), grants: a.grants,
    }));
  }
  /** The overview's approvals: their heads; the page fetches each command whole (D41). */
  overviewApprovals() { return this.approvalHeads(); }

  settle(a, decision, note, by = null) {
    a.decision = decision; a.note = note; a.decidedAt = this.clock(); a.decidedBy = by;
    if (decision === 'withdrawn' && note === 'unwatched') {
      this.gaveBack.delete(a.sessionId);
      this.gaveBack.set(a.sessionId, a.decidedAt);
      if (this.gaveBack.size > MAX_PROMPTS) this.gaveBack.delete(this.gaveBack.keys().next().value);
    }
    // The decision stands whether or not the journal takes it: the hook that waits has to hear it,
    // and the human must not be told "not pending" about a click that worked. Health shows the
    // failure, and the line is kept to be written once the journal can be.
    if (!this.readOnly) {
      this.unwritten.push(a);
      if (this.unwritten.length > MAX_UNWRITTEN) this.unwritten.shift();
      this.flushJournal();
    }
    for (const resolve of [...(this.waiters.get(a.id) ?? [])]) resolve({ ...a });
    // Decided approvals are kept newest last and only so many of them, so the one just decided is
    // never the one forgotten, however long it waited.
    this.approvals.delete(a.id);
    this.approvals.set(a.id, a);
    let extra = [...this.approvals.values()].filter((x) => x.decision !== null).length - MAX_DECIDED;
    for (const [id, x] of this.approvals) {
      if (extra <= 0) break;
      if (x.decision !== null) { this.approvals.delete(id); extra -= 1; }
    }
    return { ...a };
  }
  /**
   * Writes the journal lines that are still owed, in the order they were decided. A full volume gets
   * room again without anyone deciding anything, so the tower calls this on every heartbeat; the
   * failure stays in health until nothing waits.
   */
  flushJournal() {
    if (this.readOnly) return;
    while (this.unwritten.length) {
      try { this.state.appendLog('approvals', this.unwritten[0]); } catch (err) { this.state.noteWrite('approvals.jsonl', err); return; }
      this.unwritten.shift();
    }
    this.state.noteWrite('approvals.jsonl');
  }
  /**
   * The human's decision, made on exactly what was shown (D19, D41). An allow is taken only when the whole
   * command was on screen. A deny is taken on whatever part of it was: refusing never needs more reading than the
   * human did, so the brake is never harder to pull than to see.
   * @param {'allow'|'deny'} decision
   * @param {{by?:string|null, shownLength?:number|null}} [o] by: the actor the door attributed the decision to;
   *   shownLength: how many characters (UTF-16 code units, as JavaScript counts them) of the command were on screen.
   *   Left out (undefined) it is not checked — the route leaves it out only for the page, until the page sends it
   * @throws {DeskError} not_pending (with the `decision` it has, and `decidedBy` when known), shown_unknown (no whole number from 0 to the command's
   *   length), not_shown (an allow on less than the whole command), bad_decision
   */
  decideApproval(id, decision, note = '', { by = null, shownLength } = {}) {
    const a = this.approvals.get(id);
    if (!a || a.decision !== null) throw new DeskError('not_pending', `approval ${id} is not pending`, a ? { ...(a.decidedBy ? { decidedBy: a.decidedBy } : {}), decision: a.decision } : {});
    if (decision !== 'allow' && decision !== 'deny') throw new DeskError('bad_decision', 'decision must be allow or deny');
    if (shownLength !== undefined) {
      const length = a.command.length;
      if (!(Number.isInteger(shownLength) && shownLength >= 0 && shownLength <= length)) throw new DeskError('shown_unknown', 'the decision does not say how much of the command was shown', { length });
      if (decision === 'allow' && shownLength !== length) throw new DeskError('not_shown', 'an allow needs the whole command on screen', { length });
    }
    return this.settle(a, decision, note, label(by));
  }
  /** The hook stopped waiting (timeout, or nobody was watching) and handed the question back to the terminal. */
  withdrawApproval(id, reason = '') {
    const a = this.approvals.get(id);
    return a && a.decision === null ? this.settle(a, 'withdrawn', reason) : null;
  }
  /**
   * Resolves with the approval once decided, or after `ms` with `decision: null`. Only so many
   * callers wait at once; past that the current state is returned immediately.
   */
  waitApproval(id, ms) {
    const a = this.approvals.get(id);
    if (!a) return Promise.resolve(null);
    if (a.decision !== null || this.waiting >= MAX_WAITERS) return Promise.resolve({ ...a });
    return new Promise((resolve) => {
      const set = this.waiters.get(id) ?? new Set();
      this.waiters.set(id, set);
      this.waiting += 1;
      const done = (value) => {
        clearTimeout(timer);
        set.delete(done);
        if (!set.size) this.waiters.delete(id);
        this.waiting -= 1;
        resolve(value);
      };
      const timer = setTimeout(() => done({ ...a }), ms);
      set.add(done);
    });
  }

  // ── presence ──────────────────────────────────────────────────────────────────────────────────
  /**
   * An actor says the human is looking. Each actor beats for itself; a caller that names none is the page.
   * `notified`: the beat of a hidden tab with notifications on (D90). It is not looking: it counts as watching only under
   * gate.waitForNotified, and only for NOTIFIED_MS (watching()).
   * @param {{kind?:string, id?:string, label?:string}} [actor] @param {{notified?:boolean}} [o]
   */
  markWatching(actor = {}, { notified = false } = {}) {
    const now = this.clock();
    if (notified === true) this.notifiedAt = now; else this.watchingAt = now;
    const kind = typeof actor?.kind === 'string' && actor.kind ? actor.kind.slice(0, 20) : 'page';
    const name = label(actor?.label);
    const key = `${kind}:${typeof actor?.id === 'string' ? actor.id.slice(0, 80) : name ?? ''}`;
    const was = this.presence.get(key);
    this.presence.delete(key);
    this.presence.set(key, notified === true ? { kind, label: name, at: was?.at ?? 0, notifiedAt: now } : { kind, label: name, at: now, notifiedAt: was?.notifiedAt ?? 0 });
    while (this.presence.size > MAX_WATCHERS) this.presence.delete(this.presence.keys().next().value);
  }
  /** Whether a hidden tab with notifications on counts as watching: the policy says so (D90). Unreadable, it does not. */
  notifiedCounts() {
    try { return this.policy()?.gate?.waitForNotified === true; } catch { return false; }
  }
  /**
   * Whether the human is watching: anything in view beat within WATCHING_MS, or — under gate.waitForNotified — a hidden
   * tab with notifications on within NOTIFIED_MS (D90). The policy is read only when that last can decide.
   */
  watching() {
    const now = this.clock();
    if (now - this.watchingAt < WATCHING_MS) return true;
    return now - this.notifiedAt < NOTIFIED_MS && this.notifiedCounts();
  }
  /**
   * Who is watching now: those in view, latest beat first, then — when they count (D90) — the hidden tabs with
   * notifications on, each marked `notified: true` with its last such beat as `at`.
   */
  watchers() {
    const now = this.clock();
    const all = [...this.presence.values()];
    const seen = all.filter((w) => now - w.at < WATCHING_MS).sort((a, b) => b.at - a.at).map(({ kind, label: name, at }) => ({ kind, label: name, at }));
    const hidden = all.filter((w) => !(now - w.at < WATCHING_MS) && now - (w.notifiedAt ?? 0) < NOTIFIED_MS);
    if (!hidden.length || !this.notifiedCounts()) return seen;
    return [...seen, ...hidden.sort((a, b) => b.notifiedAt - a.notifiedAt).map(({ kind, label: name, notifiedAt }) => ({ kind, label: name, at: notifiedAt, notified: true }))];
  }
  /** When the session's last approval request went back to the terminal because nobody watched (the desk's clock), or null. */
  lastGaveBack(sessionId) { return this.gaveBack.get(sessionId) ?? null; }

  /** Housekeeping: retry items whose delivery was never observed, expire orphaned approvals. */
  sweep() {
    const now = this.clock();
    const changed = new Set();
    for (const [sessionId, list] of this.directives) {
      for (const d of list) {
        if (d.status !== 'claimed' || now - d.claimedAt < CLAIM_RETRY_MS) continue;
        d.status = d.attempts >= MAX_ATTEMPTS ? 'undelivered' : 'pending';
        changed.add(sessionId);
      }
      if (changed.has(sessionId)) this.persist(sessionId);
    }
    for (const a of [...this.approvals.values()]) {
      if (a.decision === null && now > a.expiresAt) { this.settle(a, 'expired', ''); changed.add(a.sessionId); }
    }
    for (const id of this.sweepStops()) changed.add(id);
    return [...changed];
  }

  // ── stops (D85) ───────────────────────────────────────────────────────────────────────────────
  // armed → applied (a hook took it at a tool call, a tool batch's end, a permission check or a gate that waited) →
  // ended (a turn end a hook reported, a new process for the session, a rest the index saw, or 15 minutes). Armed, it may
  // be cancelled — unless it already denied a waiting request — or expire after 15 minutes. Whether the turn really
  // stopped is the transcript's to say: `seenAt`, when the index saw the main turn at rest after a hook took it with no
  // further call to the model (restSeen). Every report of a hook is unauthenticated (D16): it can end a stop early, which
  // loses a limit and grants nothing; it never makes the screen say the turn stopped.

  /** The session's last stop, live or finished, or null. */
  stopOf(sessionId) { const s = this.stops.get(sessionId); return s ? { ...s } : null; }
  /** 'armed' or 'applied' while a stop may still reach the session, else null (what a row carries). */
  stopState(sessionId) { const s = this.stops.get(sessionId); return s && LIVE_STOP.has(s.status) ? s.status : null; }

  /**
   * The human asks for the session's turn to stop at its next hook point. One per session: while one is live it is
   * given back. The session's waiting approval requests are denied at once and marked `stopped` (a field of its own,
   * never the note a human writes), so the hook that waits on one stops the turn there; the turn-end items are not held
   * here — only once a hook takes the stop (noteStopped), so a stop cancelled before then holds nothing. `settled`: how
   * many it denied so (a stop that denied one cannot be taken back: the denial has gone to the hook, cancelStop).
   * @param {{by?:string|null, active?:boolean}} [o] by: the actor the door attributed the request to; active: whether
   *   the session was seen at work when it was asked for (`activeSeen`; not, for one that only looked blocked — a call
   *   pending and nothing written for minutes: then the next prompt ends the stop, turnEnded)
   * @returns {{stop:object, created:boolean}}
   * @throws {ReadOnlyError}
   */
  armStop(sessionId, { by = null, active = true } = {}) {
    this.assertWritable();
    const live = this.stops.get(sessionId);
    if (live && LIVE_STOP.has(live.status)) return { stop: { ...live }, created: false };
    const now = this.clock();
    const stop = { id: newId(now), sessionId, by: label(by), requestedAt: now, status: 'armed', appliedAt: null, appliedVia: null, agentHits: 0, endedAt: null, endedBy: null, seenAt: null, activeSeen: active !== false, settled: 0 };
    this.stops.delete(sessionId);
    this.stops.set(sessionId, stop);
    if (this.stops.size > MAX_STOPS) {
      for (const [id, s] of this.stops) { if (this.stops.size <= MAX_STOPS) break; if (!LIVE_STOP.has(s.status)) this.stops.delete(id); }
    }
    for (const a of [...this.approvals.values()]) {
      if (a.decision !== null || a.sessionId !== sessionId) continue;
      a.stopped = true;
      this.settle(a, 'deny', '', label(by));
      stop.settled += 1;
    }
    return { stop: { ...stop }, created: true };
  }

  /**
   * The index saw the session's main turn at work after an armed stop was asked for (a call to the model since): a
   * prompt no longer ends it, since it may be one Claude Code opened mid-turn (turnEnded). @returns {boolean} whether it changed
   */
  noteActive(sessionId) {
    const s = this.stops.get(sessionId);
    if (!s || s.status !== 'armed' || s.activeSeen === true) return false;
    s.activeSeen = true;
    return true;
  }

  /**
   * What a hook point asks: the session's live stop, as `{id, scope}`, or null. Handed out, it is not used up: the next
   * point gets it again, so whatever asked first (anything local may, D16) cannot hide it from the real hook. At a tool
   * call, a tool batch's end, a permission check or a gate that waited, the main session's first such point applies it
   * (status `applied`: the hook took it) and the turn counts as stopped; a subagent's only counts (`agentHits`: that
   * subagent stops, the session's turn when its call returns). At a turn's end (TURN_ENDS) it is only read.
   * @param {{via?:string, agentId?:string|null}} [o]
   */
  stopFor(sessionId, { via, agentId = null } = {}) {
    const s = this.stops.get(sessionId);
    if (!s || !LIVE_STOP.has(s.status)) return null;
    if (TURN_ENDS[via]) return { id: s.id, scope: 'main' };
    if (!STOP_POINTS.has(via)) return null;
    if (agentId) { s.agentHits += 1; return { id: s.id, scope: 'agent' }; }
    if (s.status === 'armed') {
      s.status = 'applied'; s.appliedAt = this.clock(); s.appliedVia = via;
      this.noteStopped(sessionId, s.id);
    }
    return { id: s.id, scope: 'main' };
  }

  /**
   * The session's turn was stopped (a hook took a stop, or an Esc): stoppedSince() says so until the human prompts again, and
   * the first turn-end item waiting is held as `stopped` (the rest wait behind it), for the human to release.
   */
  noteStopped(sessionId, stopId) {
    this.stopNotes.delete(sessionId);
    this.stopNotes.set(sessionId, { at: this.clock(), stopId });
    if (this.stopNotes.size > MAX_PROMPTS) this.stopNotes.delete(this.stopNotes.keys().next().value);
    const first = Desk.firstTurnEnd(this.directives.get(sessionId) ?? []);
    if (first && first.status === 'pending') {
      first.status = 'held'; first.heldWhy = 'stopped'; first.heldAt = this.clock();
      try { this.persist(sessionId); } catch { /* held in memory: the journal says so once it can be written */ }
    }
  }

  /**
   * A hook reported the end of the session's turn (`via` one of ENDS_A_STOP): a live stop ends with that word — but at
   * UserPromptSubmit only one a hook took, or one asked for while the session only looked blocked and not seen at work
   * since (`activeSeen`): Claude Code opens prompts of its own mid-turn (a background subagent's report) that must not
   * wipe a stop that has not reached a working turn yet, while one left armed on a session killed with a call pending
   * would cut the human's next turn (review 3). An Interrupt from the user (Esc), or one while a stop was live, is a
   * stopped turn (noteStopped); a new process (SessionStart) is not.
   * @param {{via?:string, source?:string|null}} [o]
   * @returns {boolean} whether a stop ended
   */
  turnEnded(sessionId, { via, source = null } = {}) {
    const endedBy = ENDS_A_STOP[via];
    if (!endedBy) return false;
    const s = this.stops.get(sessionId);
    const live = !!s && LIVE_STOP.has(s.status);
    if (via === 'Interrupt' && (source === 'user' || live)) this.noteStopped(sessionId, live ? s.id : null);
    if (!live || (via === 'UserPromptSubmit' && s.status === 'armed' && s.activeSeen !== false)) return false;
    s.status = 'ended'; s.endedAt = this.clock(); s.endedBy = endedBy;
    return true;
  }

  /**
   * The index saw the session's main turn at rest (C19). An armed stop ends (`rest`): no hook took it, and left armed it
   * would cut the human's next turn. An applied one ends, and is seen — the transcript shows the turn over after a hook
   * took it — only with `seen`: the index says not when the transcript shows the session calling the model again after
   * that (a report anyone could send applied it, or the session did not honour it: review 2). One a hook's report ended
   * is marked seen, on the same terms. @param {{seen?:boolean}} [o] @returns {boolean} whether anything changed
   */
  restSeen(sessionId, { seen = true } = {}) {
    const s = this.stops.get(sessionId);
    if (!s) return false;
    const now = this.clock();
    if (s.status === 'armed') { s.status = 'ended'; s.endedAt = now; s.endedBy = 'rest'; return true; }
    if (s.status === 'applied') { s.status = 'ended'; s.endedAt = now; s.endedBy = 'rest'; if (seen) s.seenAt = now; return true; }
    if (seen && s.status === 'ended' && s.appliedAt !== null && s.seenAt === null) { s.seenAt = now; return true; }
    return false;
  }

  /**
   * The human takes back a stop no hook has taken yet — not the main turn's, nor a subagent's (`agentHits`: that subagent
   * already stopped on it, so "taken back" would be untrue) — and that denied no waiting request (that denial has gone to
   * the hook, and the hook stops the turn on it) (D85). @param {{by?:string|null}} [o]
   * @throws {DeskError} already_applied (a hook took it, a subagent obeyed it, or it denied a request: it went to the
   *   session), unknown (no such stop, or it is over)
   */
  cancelStop(sessionId, id, { by = null } = {}) {
    const s = this.stops.get(sessionId);
    if (!s || s.id !== id) throw new DeskError('unknown', 'no such stop');
    if (s.appliedAt !== null || s.agentHits > 0 || s.settled > 0) throw new DeskError('already_applied', 'the stop has already gone to the session');
    if (s.status !== 'armed') throw new DeskError('unknown', 'this stop is over');
    s.status = 'cancelled'; s.endedAt = this.clock(); s.cancelledBy = label(by);
    this.dropNote(sessionId, s.id);
    return true;
  }

  /** A stop that ended without stopping a turn leaves no note of one. */
  dropNote(sessionId, stopId) {
    if (this.stopNotes.get(sessionId)?.stopId === stopId) this.stopNotes.delete(sessionId);
  }

  /** Armed for STOP_TTL_MS: expired. Applied for STOP_TTL_MS with no turn end seen: ended as a timeout. @returns {string[]} */
  sweepStops() {
    const now = this.clock();
    const changed = [];
    for (const [sessionId, s] of this.stops) {
      if (s.status === 'armed' && now - s.requestedAt >= STOP_TTL_MS) { s.status = 'expired'; s.endedAt = now; this.dropNote(sessionId, s.id); changed.push(sessionId); }
      else if (s.status === 'applied' && now - s.appliedAt >= STOP_TTL_MS) { s.status = 'ended'; s.endedAt = now; s.endedBy = 'timeout'; changed.push(sessionId); }
    }
    return changed;
  }
}
