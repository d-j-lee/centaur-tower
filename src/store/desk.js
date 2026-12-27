// The Desk: the single authority for everything the human leaves for their sessions — items with a
// delivery time (directives), memos and pool drafts, pinned north stars, approval decisions — and
// for whether the human is watching right now. It lives in the tower's memory. Files are journals
// for the UI and for restarts; a hook never trusts them, it asks the Desk over HTTP on the address
// the tower bound. So a process that edits the state directory can make noise, but it cannot forge
// a directive or an approval (D6).
//
// An item is what the human queued for a session (ARCHITECTURE: 지시, D35):
//   when 'now'      handed to the next hook point: the main session's next tool call that passes (0.5.3 hooks; a
//                   tool batch's end with 0.5.2 hooks), or the next prompt
//   when 'turnEnd'  handed out by a `Stop` as the session's next prompt, one per stop, in the order they
//                   became turn-end items, under the release guard (src/core/release.js): held when the turn
//                   ended on a question (or the hook could not tell), after a denial or a withdrawal, past
//                   `directives.chain` such items since the human last prompted
//   when 'hold'     never handed out by a hook: the human copies it and pastes it themselves
// A now item the human sent by waking (D93) goes to the session's wake waiter instead, if that session rests and its
// waiter armed before the human said so (wakeAt): pending → claimed (via Wake) → woken (a turn opened, its marker not
// seen yet) → delivered, or unconfirmed (no sign of a turn: for the human to send again, never sent again by itself; it
// comes to woken if the turn shows after all). A woken item stands with the finished ones for the open-item limit and the
// history: only its marker, which may never be seen, is left to wait for.
// The claim table in claim() is the only place an item leaves the desk for a session. An item a hook took is on its way
// (claimed) until its marker shows in the transcript; one that never shows is tried again (sweep): after two minutes, but
// one a passing tool call took only once its turn is seen over (noteTurnOver), since it reaches the model beside that
// call's result, however long the call takes.
//
// An approval request is the gate's (it carries no kind, D7) or, when the human turned answering on (D91), a question, a plan or
// a permission check a hook holds for the tower's answer: one map, one set of limits, one way to settle. The desk rebuilds
// an answer's card from the tool input with the hook's own functions (src/core/answer.js), takes each kind's own decisions
// on exactly what was shown (D41), and journals the new kinds' heads only: a plan or a file's content is never on disk.
import crypto from 'node:crypto';
import path from 'node:path';
import { isSafeId, DEFAULT_CONFIG } from './state.js';
import { Kept, keepsWords } from './kept.js';
import { Notes, DeskError, ReadOnlyError, ORIGINS } from './notes.js';
import { HELD_WHY, SELF_LIFTING } from '../core/release.js';
import { PILOT_POINTS } from '../core/pilot/release.js';
import { ANSWER_KINDS, answerCard, answersFrom, textProblem, MAX_SHOWN, MAX_OTHER, MAX_PLAN_NOTE, MAX_DENY_NOTE } from '../core/answer.js';
import { WAKE_BUDGET, WAKE_LOST_MS, WAKE_CONFIRM_MS, wakeUntil, wakeConfirm } from '../core/wake.js';
import { versionAtLeast, WAKE_MIN_CLAUDE } from '../core/version.js';

export { DeskError, ReadOnlyError };

/** How long an item a prompt, a Stop or a tool batch's end (0.5.2 hooks) handed over waits for its marker before it is tried again. */
const CLAIM_RETRY_MS = 120_000;
/**
 * The point whose hand-over goes with a call it lets pass (0.5.3 hooks, D103): Claude reads it beside that call's result
 * (GROUND-TRUTH §3), and the call may wait on the human (a question, a plan, a permission prompt) or run long (a long
 * command, an MCP call, a foreground subagent or workflow) for any time. No clock alone tries it again (V1-1): an item put
 * back while the call still runs could be edited or cancelled by the human, and the old words would still arrive — or go
 * twice. It is tried again once the turn is seen over (noteTurnOver: a Stop, StopFailure or Interrupt a hook reported, a
 * rest the index saw last) and CLAIM_READ_GRACE_MS has passed with no marker, or CLAIM_STALE_MS after the hand-over with
 * no end seen at all.
 */
const AFTER_CALL = 'PreToolUse';
/** The turn seen over, how long the index has to read the marker its last records hold before the item is tried again. */
const CLAIM_READ_GRACE_MS = 10_000;
/** A tool call's hand-over whose turn is never seen over — a session gone without a word — is tried again after this. */
const CLAIM_STALE_MS = 6 * 60 * 60_000;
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
/**
 * How many sessions' files the tower's start may find it cannot write before it leaves the rest to the heartbeats: a file
 * another program holds is waited for (writeAtomic, 0.2 s), and nobody has a tower meanwhile.
 */
const OWN_FAILS = 5;
/** The name a session's directives file has in the state's write health. */
const ownedFile = (sessionId) => `sessions/${sessionId}/directives.json`;
/** How long a beat counts as watching. The cockpit reads the health again at the first beat after a longer gap. */
export const WATCHING_MS = 30_000;
/**
 * How long a hidden tab with notifications on counts as watching after its last beat, under gate.waitForNotified (D90):
 * a browser slows a hidden tab's timers to one a minute, so a 30-second beat comes late.
 */
const NOTIFIED_MS = 150_000;
/**
 * How long a stop waits for a hook point (armed) once the session is no longer seen at work, or for the turn's end once a
 * hook took it (applied) (D85, → 보충: an armed one does not run out while the index sees the session at work, noteWorking).
 */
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
/** The kinds whose beat says a person watches (D90, D111). The door's HUMANS (src/server/auth.js) is the same list: the store does not import the server, and a test keeps the two alike. */
export const WATCHER_KINDS = Object.freeze(['page', 'console', 'terminal']);
const MAX_PROMPTS = 10_000;         // sessions whose latest human prompt the desk remembers
const WAKE_TOLD_KEPT = 50;          // items a session's woken turns' prompts named that the desk remembers (the newest)
/**
 * How long a gate allow that only lifted the brake (grants false) makes a permission check of the same call read as asked
 * again (`again`, audit H4): Claude Code asks right after the call the human just allowed in the tower.
 */
const AGAIN_MS = 60_000;
/** The decisions each kind takes (D91): an affirmative one needs the whole text on screen; a hand-back sends it to the terminal. */
const DECISIONS = { gate: ['allow', 'deny'], question: ['answer', 'handback'], plan: ['approve', 'reject', 'handback'], permission: ['allow', 'deny', 'handback'] };
const AFFIRMATIVE = new Set(['allow', 'answer', 'approve']);
/** What a human may write beside a decision of each kind (the plan's feedback, a permission's reason): past it, refused, never cut. */
const NOTE_MAX = { plan: MAX_PLAN_NOTE, permission: MAX_DENY_NOTE };
const INPUT_HASH = /^[0-9a-f]{16}$/;            // src/core/answer.js inputHash
const TOOL_USE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MODE = /^[A-Za-z]{1,20}$/;                // a permission mode as Claude Code names it (rule 7: a word, never more)
const FLAGS = new Set(['unsandboxed', 'background', 'unknown']);

// ── waking (D93) ────────────────────────────────────────────────────────────────────────────────
/** How long a hand-over waits for the waiter's next poll when none hangs (between two polls), before it is refused. */
export const WAKE_HAND_MS = 2_000;
/** What one poll asks the waiter to wait (it asks for this, and the route cuts it at 30 s). */
const WAKE_POLL_MS = 25_000;
/** Closed waiters kept, to answer a late poll with how they closed; the oldest go first. */
const WAKE_CLOSED_KEPT = 256;
/** A handed waiter is let go this long after its hand-over: it exited with 2, and its answer was taken. */
const WAKE_HANDED_KEEP_MS = WAKE_CONFIRM_MS;
/** How long the Stop that continued a turn is remembered for its waiter (C17) — a bound on two parallel processes, not a judgement. */
const WAKE_END_MS = 60_000;
/**
 * How long after a waiter arms an assistant record alone is still read as its Stop's own last answer, not a newer turn:
 * Claude Code starts the Stop's hooks, and so the waiter, perhaps before that record is on disk (not measured). A bound on
 * a write racing a process start, not a judgement; a human prompt is a newer turn at any time.
 */
export const WAKE_SETTLE_MS = 5_000;
/** The callers one session's hand-over may have waiting for its waiter's next poll at once. */
const WAKE_HAND_WAITERS = 16;
/** Hand-overs remembered per session, for the streak. */
const WAKE_HANDS_KEPT = 64;
const WAITER_ID = /^[0-9a-f]{32}$/;
const END_KEY = /^[0-9a-f]{16}$/;
/** The order of what the human confirmed of the turn's end before a wake (D35): a question above a turn nobody could read. */
const ACK_RANK = { question: 2, unknown: 1 };

export const WHEN = ['now', 'turnEnd', 'hold'];
/**
 * Statuses of an item that is not finished: it may still be delivered, edited, copied or cancelled. A woken item may still
 * be delivered (its marker seen); an unconfirmed one waits for the human to send it again.
 */
const OPEN = new Set(['pending', 'claimed', 'held', 'draft', 'copied', 'woken', 'unconfirmed']);
/**
 * The open items that count against the open-item limit and are kept beside the history: all but woken (W4 F2). A woken
 * item went to the session as far as anyone can tell — it waits for nothing but its marker, which may never be seen (a
 * wake whose reminder lands where normalize finds no marker) — so it stands with the finished ones; its marker still
 * delivers it while it is kept (observeDelivered reads OPEN).
 */
const LIMITED = new Set([...OPEN].filter((status) => status !== 'woken'));
/** Statuses the human may still change (claimed and woken are on their way; the others are finished). */
const EDITABLE = new Set(['pending', 'held', 'draft', 'copied', 'unconfirmed']);
/**
 * How human the source of an item's words is: the autopilot's least (D111), the assisting session's next, a memo's or
 * the pool's next, the human's own typing most. The page orders the words in its composer the same way
 * (web/js/notes.js HUMAN).
 */
const ORIGIN_HUMAN = { pilot: 0, assistant: 1, memo: 2, pool: 2, typed: 3 };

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
/**
 * The turn ends a hook reports that say the turn a tool call's hand-over went with is over (V1-1, noteTurnOver): its
 * Stop, StopFailure or Interrupt. Not a prompt — Claude Code opens prompts of its own mid-turn (a background subagent's
 * report), while that call may still run (C1) — nor a new process: a resume may be the same session in another terminal,
 * and startup, clear and fork run in the background and may land after the new process's first call (D103).
 */
const TURN_OVER_WORDS = new Set(['Stop', 'StopFailure', 'Interrupt']);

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
const wordOf = (value, re) => (typeof value === 'string' && re.test(value) ? value : null);
const kindOf = (value) => (ANSWER_KINDS.includes(value) ? value : 'gate');
/**
 * What a decision that came too late is told of how its request was settled (409 not_pending): the decision, who made it
 * when known, `stopped` when a stop settled it (C4: a field of its own, never the note), the withdrawal's note — why the
 * hook stopped waiting, or that the session moved on without the tower — and `headless` for a request of a headless
 * session, which has no terminal to go back to. The band and the cockpit word it by these (C5: one shape).
 */
const settledOf = (a) => ({
  ...(a.decidedBy ? { decidedBy: a.decidedBy } : {}), decision: a.decision,
  ...(a.stopped === true ? { stopped: true } : {}), ...(a.decision === 'withdrawn' ? { note: typeof a.note === 'string' ? a.note : '' } : {}),
  ...(a.headless === true ? { headless: true } : {}),
});
/** A text a human wrote with its line breaks made plain: a pasted CRLF or CR is a line feed, not a control character. */
const plainBreaks = (text) => (typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : text);
/** The picks as the desk keeps them: one {options, other} per question, nothing else. */
const picksOf = (picks) => (Array.isArray(picks) ? picks.slice(0, 8).map((p) => ({
  options: Array.isArray(p?.options) ? p.options.filter((n) => Number.isInteger(n) && n >= 0 && n < 64).slice(0, 64) : [],
  other: typeof p?.other === 'string' ? p.other.slice(0, MAX_OTHER) : null,
})) : null);
/** A question list cut to what tells the picks apart: the question, its header and the labels, each to a head (the journal). */
const questionsHead = (questions) => (Array.isArray(questions) ? questions.slice(0, 8).filter((q) => q && typeof q === 'object').map((q) => ({
  question: str(q.question, HEAD), header: str(q.header, HEAD), multiSelect: q.multiSelect === true,
  options: (Array.isArray(q.options) ? q.options : []).slice(0, 12).map((o) => ({ label: str(o?.label, HEAD) })),
})) : []);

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

/**
 * The journal holds decisions: a line without one is not a request anybody is waiting on. A line without a kind, or with one
 * nobody knows, is the gate's (journals from before answering). A new kind's line holds its head only (journalLine).
 */
function approvalFrom(a) {
  if (a === null || typeof a !== 'object' || typeof a.id !== 'string' || !a.id || typeof a.decision !== 'string' || !a.decision) return null;
  const kind = kindOf(a.kind);
  const base = {
    id: a.id.slice(0, 64), sessionId: str(a.sessionId, 128), tool: str(a.tool, 200), command: str(a.command, 60_000), segment: str(a.segment, 4000), rule: str(a.rule, 100), why: str(a.why, 500),
    cwd: str(a.cwd, 1000) || null, agentId: str(a.agentId, 200) || null, requestedAt: num(a.requestedAt), expiresAt: num(a.expiresAt), deadline: num(a.deadline), timeoutSec: num(a.timeoutSec),
    decision: a.decision.slice(0, 20), note: str(a.note, kind === 'plan' ? MAX_PLAN_NOTE : 500), decidedAt: typeof a.decidedAt === 'number' && Number.isFinite(a.decidedAt) ? a.decidedAt : null, decidedBy: label(a.decidedBy),
    grants: grantsOf(a.grants), ...(a.stopped === true ? { stopped: true } : {}),
  };
  if (kind === 'gate') {
    return { ...base, ...(wordOf(a.inputHash, INPUT_HASH) ? { inputHash: a.inputHash } : {}), ...(wordOf(a.toolUseId, TOOL_USE_ID) ? { toolUseId: a.toolUseId } : {}) };
  }
  const text = str(a.text, MAX_SHOWN) || base.command;
  return {
    ...base, kind, command: text, text, length: num(a.length) || text.length, toolUseId: wordOf(a.toolUseId, TOOL_USE_ID), inputHash: wordOf(a.inputHash, INPUT_HASH),
    mode: wordOf(a.mode, MODE), headless: a.headless === true,
    ...(kind === 'question' ? { questions: questionsHead(a.questions), picks: picksOf(a.picks) } : {}),
    ...(kind === 'plan' ? { planFile: str(a.planFile, 4096) || null, priorMode: wordOf(a.priorMode, MODE) } : {}),
    ...(kind === 'permission' ? { flags: Array.isArray(a.flags) ? a.flags.filter((f) => FLAGS.has(f)) : [], again: a.again === true, interrupt: a.interrupt === true } : {}),
  };
}

/** What the journal keeps of a decided request: the gate's whole (it always has), a new kind's head only (D91, D30). */
function journalLine(a) {
  if (kindOf(a.kind) === 'gate') return a;
  const head = headOf(a.text ?? '');
  return { ...a, text: head, command: head, ...(a.kind === 'question' ? { questions: questionsHead(a.questions) } : {}) };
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
   *   limits.items: open items per session (tests raise it to measure growth); limits.wakeHandMs: how long a hand-over
   *     waits for a waiter's next poll (WAKE_HAND_MS; tests shorten it)
   */
  constructor({ state, clock = Date.now, policy = null, readOnly = false, limits = {} }) {
    this.state = state;
    this.clock = clock;
    this.policy = typeof policy === 'function' ? policy : () => state.config();
    this.readOnly = readOnly;
    this.limits = { items: OPEN_ITEMS, wakeHandMs: WAKE_HAND_MS, ...limits };
    this.startedAt = clock();
    // This run's own word, written into the tower's record (tower.json) by the heartbeat and carried back by a hook's
    // Answered line: what tells this tower's answers from those of an earlier run or another process (D92). Not a secret:
    // anyone who reads the record reads it. Memory only.
    this.nonce = crypto.randomBytes(16).toString('base64url');
    // Where this tower listens, once it does (identify): what a hook's Answered line must name to be this tower's.
    this.self = null;
    this.directives = new Map();
    this.northStars = new Map();
    this.approvals = new Map();         // pending in the order asked, then decided in the order decided
    this.waiters = new Map();
    this.waiting = 0;
    this.unwritten = [];                // decided approvals the journal still owes a line, oldest first
    this.unowned = new Set();           // sessions whose files are still to be written (takeOwnership(), owe()), the next to try first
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
    // Waking (D93), in memory only (D6): a restarted tower knows no waiter, and the waiters it knew end with 0 at their next
    // poll (a 404). waiter id → its record (live, and the last closed ones: a late poll hears how it closed).
    this.wakeWaiters = new Map();
    this.wakeLive = new Map();          // session → the id of its waiter that waits or was handed directives
    this.wakeLast = new Map();          // session → { outcome, at }: how its last waiter closed, or the last arming refused
    this.wakePolls = new Map();         // waiter id → the poll that hangs: { resolve, timer }
    this.wakeHandWaits = new Map();     // session → hand-overs waiting for its waiter's next poll
    this.wakeHands = new Map();         // session → when it was woken (the desk's clock), the newest last: the streak
    this.wakeOpened = new Map();        // session → when a main hook point other than Stop last came (the desk's clock)
    this.wakeTyped = new Map();         // session → when any prompt (UserPromptSubmit) last came, the woken turn's own too (the desk's clock)
    this.wakeTold = new Map();          // session → Map(item id → when a prompt whose wake text names it came: the hook says so)
    this.stopEnds = new Map();          // session → { endKey, continued, stopActive, at }: its last Stop's key, whether it continued the turn (C17), and whether it followed one
    // How the journals are read, and which of them could not be: none of those is written over (kept.js). A desk that
    // only shows waits for no file: it looks again when the file changes (reread()).
    this.kept = new Kept(readOnly ? { waitMs: 0 } : {});
    const ids = this.kept.sessionIds(state);
    this.notes = new Notes({ state, clock, readOnly, kept: this.kept, ids });
    this.stamps = new Map();            // read-only: what each journal was when last read whole (reread())
    for (const id of ids) this.readSession(id);
    this.readApprovals();
  }

  /**
   * One session's journals as this desk shows them: its pinned north star and its items. A file there and not read just now
   * (another program holds it, or it is cut) leaves what this desk showed of it.
   * @returns {boolean} whether both were read, or are not there
   */
  readSession(id) {
    const [starFile, listFile] = [this.fileOf(id, 'northstar'), this.fileOf(id, 'directives')];
    const stamp = this.readOnly ? this.sessionStamp(id) : null;
    const pin = this.kept.read(starFile, {
      shape: (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.text === 'string' && v.text !== '',
      whole: (v) => v.text.length <= MAX_TEXT,
    });
    // A list with entries of which none is an item is not a list the tower wrote: unread, not empty. One that holds words
    // that are not taken, in an entry or past the most that are kept (trim()), is unread in part.
    const most = this.limits.items + HISTORY;
    const list = this.kept.read(listFile, {
      shape: (v) => Array.isArray(v) && (v.length === 0 || v.some((d) => directiveFrom(d, id))),
      whole: (v) => v.length <= most && v.filter((d) => !LIMITED.has(d?.status)).length <= HISTORY && v.every((d) => keepsWords(d, directiveFrom(d, id))),
    });
    const whole = !this.kept.isUnread(starFile) && !this.kept.isUnread(listFile);
    // Only what was read whole keeps its stamp: a reader looks again at the rest each time (reread()), its file gone too.
    if (this.readOnly) this.stamps.set(id, whole ? stamp : 'unread');
    if (!this.kept.isUnread(starFile)) this.northStars.delete(id);
    // A file cannot vouch for itself: whatever it says about `confirmed`, a pin read from disk is
    // only shown until the human confirms it in this run. It may have been planted while no tower ran.
    if (pin) this.northStars.set(id, { text: pin.text.slice(0, MAX_TEXT), source: 'human', updatedAt: Number(pin.updatedAt) || 0, confirmed: false, by: label(pin.by) });
    if (!this.kept.isUnread(listFile)) this.directives.delete(id);
    if (list === null) return whole;
    const kept = list.slice(-most).map((d) => directiveFrom(d, id)).filter(Boolean);
    // What a previous tower run left is shown, never delivered: whatever was waiting comes back as a
    // draft the human sends again or not, and nothing from disk carries a hold reason. Nor does anything from disk
    // become delivered by what the transcripts show (observeDelivered(), observePrompts()) until the human acts on it.
    // A wake's permission (wakeAt) is never read back (D6): an item a waiter was to take comes back a draft like any other
    // that waited, and so does one whose wake was never confirmed. A woken item stays woken — it went to the session as far
    // as anyone can tell — and its marker, seen later, still delivers it (observeDelivered).
    this.directives.set(id, this.readOnly ? kept : kept.map((d) => {
      const x = { ...d, fromDisk: true };
      if ((x.when === 'now' || x.when === 'turnEnd') && (x.status === 'pending' || x.status === 'claimed' || x.status === 'held' || x.status === 'unconfirmed')) {
        x.status = 'draft';
        delete x.heldWhy;
      }
      return x;
    }));
    return whole;
  }

  /** The decided approvals the journal holds. Nothing waiting is ever in it: a request lives in the tower's memory (D30). */
  readApprovals() {
    const stamp = this.readOnly ? this.state.stamp(null, 'approvals') : null;
    const read = this.state.readLog('approvals', HISTORY).map(approvalFrom).filter(Boolean);
    // A journal that is there and gives nothing may only be held for a moment: what a reader showed of it stays, and it
    // looks again (reread()).
    if (this.readOnly) this.stamps.set('', read.length === 0 && stamp !== null ? 'nothing' : stamp);
    if (this.readOnly && read.length === 0 && stamp !== null) return;
    this.approvals = new Map(read.map((a) => [a.id, a]));
  }

  /** One of a session's journals, by name. */
  fileOf(id, name) { return path.join(this.state.sessionDir(id), `${name}.json`); }
  /** Writes a session's journal whole. One that is there and was never read is put aside first (kept.js). A failure is thrown. */
  writeKept(id, name, value) { this.kept.write(this.fileOf(id, name), this.clock(), () => this.state.write(id, name, value)); }
  /** The journals that are there and could not be read: nothing of them is shown, and none is written over. @returns {{file:string, why:string}[]} */
  unread() { return this.kept.unread(); }

  sessionStamp(id) { return `${this.state.stamp(id, 'directives')}|${this.state.stamp(id, 'northstar')}`; }

  /**
   * A desk that only shows the journals reads again the ones that changed since it last read them, so a reader that
   * outlives a change (a live watch) shows what a tower running elsewhere has queued, delivered, held or decided since.
   * A tower's own desk never does: what it holds in memory is what it journals. The memos and the pool are read once.
   * @param {string[]|null} [ids] the sessions to look at; every session with state when left out
   * @returns {string[]} the sessions whose items, pin or decided approvals were read again
   */
  reread(ids = null) {
    if (!this.readOnly) return [];
    const changed = new Set();
    const shown = (id) => JSON.stringify([this.northStars.get(id), this.directives.get(id)]);
    for (const id of ids ?? this.kept.sessionIds(this.state)) {
      // A session never read had no files when this desk was made: no files now is no change.
      if (!isSafeId(id) || (this.stamps.get(id) ?? NO_FILES) === this.sessionStamp(id)) continue;
      const before = shown(id);
      // One with a file still not read is looked at every time: it changed only if what is shown did.
      if (this.readSession(id) || shown(id) !== before) changed.add(id);
    }
    if (this.stamps.get('') !== this.state.stamp(null, 'approvals')) {
      const before = new Map([...this.approvals].map(([id, a]) => [id, JSON.stringify(a)]));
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
   * What a session holds from before waits as drafts in this desk's memory, written or not, and a hook gets only what the
   * tower answers: a file that cannot be written keeps neither the tower from starting nor the other sessions waiting.
   */
  takeOwnership() {
    if (this.readOnly) return;
    for (const sessionId of this.directives.keys()) this.unowned.add(sessionId);
    this.own();
  }

  /**
   * This session's file could not be written (`err`): it is tried again on every heartbeat (own()), behind the others that
   * wait for one, and the failure stands in the state's write health until it is written.
   */
  owe(sessionId, err) {
    this.unowned.delete(sessionId);
    this.unowned.add(sessionId);
    this.state.noteWrite(ownedFile(sessionId), err);
  }

  /**
   * Writes the sessions still to be written, until `fails` of them could not be. The tower calls it on every heartbeat,
   * for one: a file another program holds takes 0.2 s, which no hook that waits for a decision is made to wait. It calls
   * it once more as it stops, when no heartbeat comes after.
   */
  own(fails = OWN_FAILS) {
    for (const sessionId of [...this.unowned]) {
      try { this.persist(sessionId); } catch (err) {
        this.owe(sessionId, err);
        fails -= 1;
        if (fails <= 0) return;
      }
    }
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
    let finished = list.reduce((n, d) => n + (LIMITED.has(d.status) ? 0 : 1), 0);
    if (finished <= HISTORY) return list;
    const kept = list.filter((d) => LIMITED.has(d.status) || (finished-- <= HISTORY));
    this.directives.set(sessionId, kept);
    return kept;
  }

  persist(sessionId) {
    if (this.readOnly) return;
    const list = this.trim(sessionId);
    this.writeKept(sessionId, 'directives', list);
    this.state.setInbox(sessionId, Desk.inboxOf(list));
    if (this.unowned.delete(sessionId)) this.state.noteWrite(ownedFile(sessionId));
  }

  /** Runs `change` on an item and journals it; a change the journal cannot take is put back and thrown. */
  commit(sessionId, d, change) {
    const before = { ...d };
    change(d);
    this.persistOr(sessionId, [[d, before]]);
    return { ...d };
  }

  /**
   * Journals a session's items; what cannot be written down is put back as it was, in memory and, where the journal took
   * it and only the flag failed, in the journal too, before the error goes on.
   * @param {Array<[object, object]>} changed each item with what it was before
   */
  persistOr(sessionId, changed) {
    const list = this.directives.get(sessionId);
    try { this.persist(sessionId); } catch (err) {
      // An item the change finished may have been one finished item too many (trim()): it is on the list again.
      if (list) this.directives.set(sessionId, list);
      for (const [d, before] of changed) {
        for (const key of Object.keys(d)) if (!(key in before)) delete d[key];
        Object.assign(d, before);
      }
      this.persistOrOwe(sessionId);
      throw err;
    }
  }

  /** Writes a session's journal as memory has it now — after a refused change, or one nobody waits for an answer to — or else on a heartbeat (owe()). */
  persistOrOwe(sessionId) { try { this.persist(sessionId); } catch (err) { this.owe(sessionId, err); } }

  static text(text) {
    if (typeof text !== 'string' || !text.trim()) throw new DeskError('empty', 'directive text is empty');
    if (text.length > MAX_TEXT) throw new DeskError('too_long', `directive is longer than ${MAX_TEXT} characters`, { limit: MAX_TEXT });
    return text;
  }

  // ── items ─────────────────────────────────────────────────────────────────────────────────────
  /**
   * Queues what the human left for a session.
   * @param {{when?:'now'|'turnEnd'|'hold', origin?:'typed'|'pool'|'memo'|'assistant'|'pilot', by?:string|null}} [o]
   *   by: the actor the door attributed the request to — never a name from a request body
   * @throws {DeskError} bad_when, bad_origin, empty, too_long, item_limit; {ReadOnlyError}
   */
  queueDirective(sessionId, text, { when = 'now', origin = 'typed', by = null } = {}) {
    this.assertWritable();
    if (!WHEN.includes(when)) throw new DeskError('bad_when', `when must be one of ${WHEN.join(', ')}`);
    if (!ORIGINS.includes(origin)) throw new DeskError('bad_origin', `origin must be one of ${ORIGINS.join(', ')}`);
    Desk.text(text);
    const file = this.fileOf(sessionId, 'directives');
    const had = this.directives.has(sessionId);
    const list = this.directives.get(sessionId) ?? [];
    if (list.filter((d) => LIMITED.has(d.status)).length >= this.limits.items) throw new DeskError('item_limit', `${this.limits.items} items already wait for this session`);
    const now = this.clock();
    const d = { id: newId(now), sessionId, text, when, status: 'pending', origin, by: label(by), rev: 1, queuedAt: now, attempts: 0, via: null };
    list.push(d);
    this.directives.set(sessionId, list);
    try {
      this.persist(sessionId);
    } catch (err) {
      // Not journalled means not queued: the human must not be shown a pending item that the flag file hooks read does not
      // announce. Where the journal took the item and only the flag failed, the journal is put back too; one this desk
      // does not know was not written, and stays as it is.
      list.splice(list.indexOf(d), 1);
      if (this.kept.knows(file)) this.persistOrOwe(sessionId);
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
    if (d.status === 'claimed' || d.status === 'delivered' || d.status === 'woken') throw new DeskError('already_delivered', 'it is already on its way to the session', { item: { ...d } });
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
   * The now-items still waiting for a hook to take them (none a hook already took): those the next hook point that takes
   * now-items hands over — after a question's answer, the next tool call that passes (0.5.3 hooks) or the tool batch the
   * answer ends (0.5.2 hooks) (claim()). The row carries it (directivesNow).
   */
  nowWaiting(sessionId) { return Desk.inboxOf(this.directives.get(sessionId) ?? []).pending; }
  /**
   * What of a session waits for the human since a restart (D6), this run's start or one before it: its directives a start
   * made drafts of and nobody has put back, and its pin until the human confirms it. A desk that only shows the journals
   * made none.
   * @returns {{directives:number, northStar:boolean}|null} null: nothing of it
   */
  takenOut(sessionId) {
    if (this.readOnly) return null;
    const directives = (this.directives.get(sessionId) ?? []).filter((d) => d.status === 'draft').length;
    const northStar = this.northStars.get(sessionId)?.confirmed === false;
    return directives || northStar ? { directives, northStar } : null;
  }

  /**
   * The claim table, the only way an item leaves the desk for a session:
   *   PreToolUse, PostToolBatch, UserPromptSubmit (any via but Stop)  the now items, oldest first, within `budget` — the
   *                            route offers them only at those points (src/server/routes/desk.js MID_TURN, NO_CLAIM)
   *   Stop, stopActive false   the now items if there are any; otherwise the first turn-end item alone, if released
   *   Stop, stopActive true    never a now item; the first turn-end item alone, if released
   *   Wake                     the now items the human sent by waking after the waiter armed (`only`: wakeAt ≥ its
   *                            armedAt), oldest first, within WAKE_BUDGET (tryWake, D93)
   *   any                      hold, draft and copied items: never; turn-end items: never but at a Stop
   *   a pilot's item (origin pilot, D111): only at PreToolUse, PostToolBatch or Stop; a now item only past `guard`
   *                            (none: it waits; a no: it waits and goes in `held`); a turn-end item past `release` as any other
   * "Released" is what `release` says — the guard's answer (src/core/release.js), or a function of the
   * item giving it. Without a guard no turn-end item goes. When the guard says no, the first turn-end
   * item is held with the reason; one held for a spent chain or `chain: 0` is asked about again at the
   * next `Stop`, one held for the human (question, unknown end, denial, withdrawal) waits for their release, which
   * puts it back to be asked about at the next `Stop` like any other.
   * What it takes goes out only once it is written down: where that fails (a full disk) it throws, and the items wait as
   * they did, for the next hook point with room.
   * @param {{via?:string, stopActive?:boolean, release?:{ok:boolean, why?:string}|((item:object)=>{ok:boolean, why?:string}),
   *          budget?:number, held?:Array<{id:string, why:string}>, only?:(item:object)=>boolean,
   *          guard?:(item:object)=>{ok:boolean, why?:string}}} [o] held: receives the items this call held; only: which
   *   now items may go (a wake's); guard: whether a pilot's now item may go at this point (pilotRelease, src/core/pilot/release.js)
   * @returns {Array<{id:string, text:string, when:string, origin:string}>} origin: where the item's words came from (ORIGINS)
   */
  claim(sessionId, { via, stopActive = false, release, budget = CLAIM_BUDGET, held = null, only = null, guard = null } = {}) {
    const list = this.directives.get(sessionId) ?? [];
    const now = this.clock();
    const out = [];
    let changed = false;
    const taken = [];
    const take = (d) => {
      taken.push([d, { ...d }]);
      d.status = 'claimed'; d.claimedAt = now; d.via = via ?? null; d.attempts += 1;
      delete d.heldWhy; delete d.heldAt; delete d.overSeenAt;
      out.push({ id: d.id, text: d.text, when: d.when, origin: d.origin });
    };
    // A pilot's now item (D111): only at PILOT_POINTS, and only past `guard`. Without one it waits as it is; past a no it
    // waits too — pending, so the next point asks again and the human can still edit or cancel it — and says why.
    const pilotPasses = (d) => {
      if (!PILOT_POINTS.includes(via) || typeof guard !== 'function') return false;
      const verdict = guard({ ...d });
      if (verdict?.ok === true) return true;
      held?.push({ id: d.id, why: HELD_WHY.includes(verdict?.why) ? verdict.why : 'off' });
      return false;
    };
    const nowItems = () => {
      let used = 0;
      for (const d of list) {
        if (d.status !== 'pending' || d.when !== 'now') continue;
        if (typeof only === 'function' && !only(d)) continue;
        if (d.origin === 'pilot' && !pilotPasses(d)) continue;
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
    if (out.length || changed) this.persistOr(sessionId, taken);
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
      // A refusal in the tower — the gate's or a permission's deny, a plan rejected — is a denial; a request that went back to
      // the terminal — withdrawn, expired, handed back by the human, answered elsewhere — a withdrawal (D35, D91). An
      // answer, an approval, an allow is neither.
      if (a.decision === 'deny' || a.decision === 'reject') deniedSince = true;
      else if (a.decision === 'withdrawn' || a.decision === 'expired' || a.decision === 'handback') {
        withdrawnSince = true;
        if (a.decision !== 'withdrawn' || a.note !== 'passed') handedBack = true;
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
   * together could otherwise show words the human never queued as delivered. A woken item is the exception (I1): it says
   * already that it went to the session, and its marker only says it was seen there.
   */
  observeDelivered(sessionId, ids) {
    let changed = false;
    for (const d of this.directives.get(sessionId) ?? []) {
      if (OPEN.has(d.status) && (d.fromDisk !== true || d.status === 'woken') && ids.has(d.id)) { d.status = 'delivered'; d.deliveredAt = this.clock(); changed = true; }
    }
    if (changed) this.persistOrOwe(sessionId);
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
    if (changed) this.persistOrOwe(sessionId);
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
   * used again; any other draft moves. The item's origin stays where the words came from: the autopilot's, an
   * assisting session's or a memo's draft is still theirs, a draft the human typed into the pool is 'pool'.
   */
  poolAssign(pid, sessionId, { when = 'now', by = null, rev } = {}) {
    this.assertWritable();
    const p = this.notes.poolFind(pid);
    if (rev !== undefined) Notes.checkRev(p, rev);
    const origin = p.origin === 'pilot' || p.origin === 'assistant' || p.origin === 'memo' ? p.origin : 'pool';
    const d = this.queueDirective(sessionId, p.text, { when, origin, by });
    if (!p.snippet) {
      try { this.notes.poolDrop(pid); } catch (err) {
        // The draft could not leave the pool: the item does not stay queued either, or it could be sent twice.
        const item = this.find(sessionId, d.id);
        item.status = 'cancelled';
        this.persistOrOwe(sessionId);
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
    try { this.writeKept(sessionId, 'northstar', pin); } catch (err) {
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
      try { this.writeKept(sessionId, 'northstar', pin); } catch (err) { Object.assign(pin, before); throw err; }
    }
    return { ...pin };
  }

  // ── approvals ─────────────────────────────────────────────────────────────────────────────────
  /**
   * @param {{sessionId:string, tool:string, command:string, segment?:string, rule:string, why?:string, cwd?:string|null, agentId?:string|null, timeoutSec?:number, grants?:boolean|null, inputHash?:string|null, toolUseId?:string|null}} request
   *   command: everything that would run; segment: the simple command inside it that matched the rule; grants: what an
   *   allow does as the hook will act on it (true: it also skips Claude Code's own permission check), null when not known —
   *   kept for the surfaces to word Allow by, never handed back to the hook
   * @returns the record: `deadline` is what the hook waits for (requestedAt + timeoutSec), `expiresAt`
   *   when the desk gives up on a hook that never came back (a grace later)
   * @throws {ApprovalLimitError} when too many requests are already waiting
   */
  requestApproval({ sessionId, tool, command, segment = '', rule, why = '', cwd = null, agentId = null, timeoutSec = DEFAULT_CONFIG.gate.timeoutSec, grants = null, inputHash = null, toolUseId = null }) {
    this.assertRoom(sessionId);
    const now = this.clock();
    const sec = typeof timeoutSec === 'number' && Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : DEFAULT_CONFIG.gate.timeoutSec;
    // The command is kept whole: the human decides on exactly what they are shown.
    const a = {
      id: newId(now), sessionId, tool, command: String(command ?? ''), segment: String(segment ?? ''), rule, why, cwd, agentId,
      requestedAt: now, deadline: now + sec * 1000, timeoutSec: sec, expiresAt: now + sec * 1000 + APPROVAL_GRACE_MS, decision: null, note: '', decidedAt: null, decidedBy: null,
      grants: grantsOf(grants),
      // The tool input's hash as the hook took it (src/core/answer.js inputHash), or null: what tells a permission check of
      // the same call that follows an allow of this one (`again`). Never shown.
      inputHash: wordOf(inputHash, INPUT_HASH),
      // The tool call this request is about, or null: not said (an older hook), or not in an id's form. Any local process can
      // make one up, so nothing that is allowed rests on it (D7).
      toolUseId: wordOf(toolUseId, TOOL_USE_ID),
    };
    this.approvals.set(a.id, a);
    return { ...a };
  }

  /** Throws when one more request would pass the limits: MAX_PENDING_PER_SESSION for the session, MAX_PENDING in all. */
  assertRoom(sessionId) {
    const pending = [...this.approvals.values()].filter((a) => a.decision === null);
    if (pending.filter((a) => a.sessionId === sessionId).length >= MAX_PENDING_PER_SESSION) throw new ApprovalLimitError(`${MAX_PENDING_PER_SESSION} approvals are already waiting for this session`);
    if (pending.length >= MAX_PENDING) throw new ApprovalLimitError(`${MAX_PENDING} approvals are already waiting`);
  }

  /**
   * A question, a plan or a permission check a hook holds for the tower's answer (D91). The card is rebuilt here from the
   * tool input with the hook's own function (answerCard): the words a hook sends beside it are not read, and an input the
   * hook hashed otherwise is not this card. A permission check that follows a gate allow of the same call within AGAIN_MS,
   * which only lifted the brake, says so (`again`, audit H4).
   * @param {{sessionId:string, kind:'question'|'plan'|'permission', tool:string, toolUseId?:string|null, input:object,
   *   cwd?:string|null, home?:string|null, agentId?:string|null, timeoutSec?:number, inputHash?:string|null,
   *   mode?:string|null, priorMode?:string|null, headless?:boolean}} request
   *   home: where the call's removal targets that may be the human's own are placed (src/core/answer.js permissionCard);
   *   mode: the permission mode the hook was handed; priorMode: the last mode the tower saw before plan mode, which an
   *   approved plan is documented to return to only on another path (review: the card says it); headless: `claude -p`
   * @throws {DeskError} answer_kind, unshowable (with `why`), too_long (`limit`), input_mismatch; {ApprovalLimitError}
   */
  requestAnswer({ sessionId, kind, tool, toolUseId = null, input, cwd = null, home = null, agentId = null, timeoutSec = 120, inputHash = null, mode = null, priorMode = null, headless = false }) {
    if (!ANSWER_KINDS.includes(kind)) throw new DeskError('answer_kind', 'an answer is for a question, a plan or a permission check');
    const call = kind === 'permission' ? null : wordOf(toolUseId, TOOL_USE_ID);
    if (kind !== 'permission' && !call) throw new DeskError('unshowable', 'a question or a plan is answered for one tool call', { why: 'no_call' });
    const card = answerCard(kind, tool, input, { cwd, home });
    if (!card.ok) {
      if (card.why === 'too_long') throw new DeskError('too_long', `the card is longer than ${MAX_SHOWN} characters`, { limit: MAX_SHOWN });
      throw new DeskError('unshowable', 'no card shows this', { why: card.why });
    }
    if (inputHash !== null && inputHash !== undefined && inputHash !== card.inputHash) throw new DeskError('input_mismatch', 'the input is not the one the hook hashed');
    this.assertRoom(sessionId);
    const now = this.clock();
    const sec = typeof timeoutSec === 'number' && Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : 120;
    const a = {
      id: newId(now), sessionId, kind, tool: String(tool), toolUseId: call, inputHash: card.inputHash, agentId: agentId || null, cwd: cwd || null,
      requestedAt: now, deadline: now + sec * 1000, timeoutSec: sec, expiresAt: now + sec * 1000 + APPROVAL_GRACE_MS, decision: null, note: '', decidedAt: null, decidedBy: null,
      // The card's one text, under both names: the surfaces that show a request whole read `command` (D41).
      text: card.text, command: card.text, length: card.length, mode: wordOf(mode, MODE), headless: headless === true,
    };
    if (kind === 'question') Object.assign(a, { questions: card.questions, picks: null });
    if (kind === 'plan') Object.assign(a, { planFile: card.planFile, priorMode: wordOf(priorMode, MODE) });
    if (kind === 'permission') {
      const again = [...this.approvals.values()].some((g) => kindOf(g.kind) === 'gate' && g.sessionId === sessionId && g.decision === 'allow' && g.grants === false
        && g.tool === a.tool && g.inputHash !== null && g.inputHash === card.inputHash && g.decidedAt !== null && g.decidedAt >= now - AGAIN_MS);
      Object.assign(a, { flags: card.flags, again, interrupt: false });
    }
    this.approvals.set(a.id, a);
    return { ...a };
  }
  getApproval(id) { const a = this.approvals.get(id); return a ? { ...a } : null; }
  pendingApprovals() { return [...this.approvals.values()].filter((a) => a.decision === null).map((a) => ({ ...a })); }
  recentApprovals(limit = 20) { return [...this.approvals.values()].filter((a) => a.decision !== null).slice(-limit).map((a) => ({ ...a })); }
  approvalsFor(sessionId) { return [...this.approvals.values()].filter((a) => a.decision === null && a.sessionId === sessionId).length; }
  /**
   * What an overview carries of each waiting request: a head of its text, its length and lines — never the rest (D41). A
   * gate request as it always was; a new kind with its kind and what its card says about itself, never a rule or grants.
   */
  approvalHeads() {
    return [...this.approvals.values()].filter((a) => a.decision === null).map((a) => (kindOf(a.kind) === 'gate' ? {
      id: a.id, sessionId: a.sessionId, rule: a.rule, why: a.why, tool: a.tool, cwd: a.cwd, agentId: a.agentId, requestedAt: a.requestedAt, deadline: a.deadline,
      head: headOf(a.command), length: a.command.length, lines: linesOf(a.command), grants: a.grants,
    } : {
      id: a.id, sessionId: a.sessionId, kind: a.kind, tool: a.tool, cwd: a.cwd, agentId: a.agentId, requestedAt: a.requestedAt, deadline: a.deadline,
      head: headOf(a.text), length: a.length, lines: linesOf(a.text), mode: a.mode, headless: a.headless,
      ...(a.kind === 'question' ? { questions: a.questions.length } : {}),
      ...(a.kind === 'plan' ? { priorMode: a.priorMode } : {}),
      ...(a.kind === 'permission' ? { again: a.again, flags: [...a.flags] } : {}),
    }));
  }
  /** The session's oldest waiting question, plan or permission request, as `{id, kind}`, or null (what a row carries: `answering`). */
  answeringFor(sessionId) {
    for (const a of this.approvals.values()) if (a.decision === null && a.sessionId === sessionId && kindOf(a.kind) !== 'gate') return { id: a.id, kind: a.kind };
    return null;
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
      try { this.state.appendLog('approvals', journalLine(this.unwritten[0])); } catch (err) { this.state.noteWrite('approvals.jsonl', err); return; }
      this.unwritten.shift();
    }
    this.state.noteWrite('approvals.jsonl');
  }
  /**
   * The human's decision, made on exactly what was shown (D19, D41). An affirmative decision — the gate's allow, a question's
   * answer, a plan's approval, a permission's allow — is taken only when the whole text was on screen. A refusal or a
   * hand-back is taken on whatever part of it was: refusing never needs more reading than the human did, so the brake is
   * never harder to pull than to see. Each kind takes its own words (DECISIONS); a question's answer carries picks that fit
   * its questions (answersFrom, the check the hook makes again), a refusal of a plan or a permission check a note within its
   * kind's limit, and only a permission's denial may also stop the turn (`interrupt`).
   * @param {'allow'|'deny'|'answer'|'approve'|'reject'|'handback'} decision
   * @param {{by?:string|null, shownLength?:number|null, picks?:unknown, interrupt?:unknown}} [o] by: the actor the door attributed the decision to;
   *   shownLength: how many characters (UTF-16 code units, as JavaScript counts them) of the text were on screen.
   *   Left out (undefined) it is not checked — the route leaves it out only for the page, until the page sends it
   * @throws {DeskError} not_pending (with the `decision` it has, `decidedBy` when known, and what a late decision must be told
   *   of how it was settled: `stopped` when a stop settled it (C4), the withdrawal's `note`, `headless` for a request of a
   *   headless session), shown_unknown (no whole number from 0 to the text's length), not_shown (an affirmative decision on
   *   less than the whole text), bad_decision, bad_picks, too_long (`limit`), bad_note
   */
  decideApproval(id, decision, note = '', { by = null, shownLength, picks, interrupt = false } = {}) {
    const a = this.approvals.get(id);
    if (!a || a.decision !== null) throw new DeskError('not_pending', `approval ${id} is not pending`, a ? settledOf(a) : {});
    const kind = kindOf(a.kind);
    if (!DECISIONS[kind].includes(decision)) throw new DeskError('bad_decision', `decision must be ${DECISIONS[kind].join(', ')}`);
    if (interrupt !== false && interrupt !== undefined && !(kind === 'permission' && decision === 'deny' && interrupt === true)) throw new DeskError('bad_decision', 'only a denied permission check can also stop the turn');
    if (shownLength !== undefined) {
      const length = kind === 'gate' ? a.command.length : a.length;
      if (!(Number.isInteger(shownLength) && shownLength >= 0 && shownLength <= length)) throw new DeskError('shown_unknown', 'the decision does not say how much of the command was shown', { length });
      if (AFFIRMATIVE.has(decision) && shownLength !== length) throw new DeskError('not_shown', 'an allow needs the whole command on screen', { length });
    }
    if (kind === 'gate') return this.settle(a, decision, note, label(by));
    let words = '';
    if (NOTE_MAX[kind] && (decision === 'reject' || decision === 'deny')) {
      words = plainBreaks(typeof note === 'string' ? note : '');
      const problem = textProblem(words, NOTE_MAX[kind]);
      if (problem === 'too_long') throw new DeskError('too_long', `the note is longer than ${NOTE_MAX[kind]} characters`, { limit: NOTE_MAX[kind] });
      if (problem) throw new DeskError('bad_note', 'the note holds a control character');
      words = words.trim();
    }
    let kept = null;
    if (decision === 'answer') {
      kept = picksOf(Array.isArray(picks) ? picks.map((p) => (p && typeof p === 'object' ? { ...p, other: plainBreaks(p.other ?? null) } : p)) : picks);
      // The picks as given must fit, before anything of them is cut: what the desk keeps is what was checked.
      const given = Array.isArray(picks) ? picks.map((p) => (p && typeof p === 'object' ? { ...p, other: plainBreaks(p.other ?? null) } : p)) : picks;
      if (!answersFrom(a.questions, given).ok || !answersFrom(a.questions, kept).ok) throw new DeskError('bad_picks', 'the picks do not answer these questions');
    }
    if (kind === 'question') a.picks = kept;
    if (kind === 'permission') a.interrupt = decision === 'deny' && interrupt === true;
    return this.settle(a, decision, words, label(by));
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
   * Only a person's beat counts: any other kind changes nothing (WATCHER_KINDS, D111).
   * `notified`: the beat of a hidden tab with notifications on (D90). It is not looking: it counts as watching only under
   * gate.waitForNotified, and only for NOTIFIED_MS (watching()).
   * @param {{kind?:string, id?:string, label?:string}} [actor] @param {{notified?:boolean}} [o]
   */
  markWatching(actor = {}, { notified = false } = {}) {
    const kind = typeof actor?.kind === 'string' && actor.kind ? actor.kind.slice(0, 20) : 'page';
    if (!WATCHER_KINDS.includes(kind)) return;
    const now = this.clock();
    if (notified === true) this.notifiedAt = now; else this.watchingAt = now;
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
   * Whether someone who can answer this kind of request watches (C6): a question or a plan needs the page — a tab in view
   * within WATCHING_MS, or, under gate.waitForNotified, a hidden page tab with notifications on within NOTIFIED_MS (D90) —
   * since neither cockpit nor terminal answers them; a permission check or the gate's request, anyone who watching() counts.
   * Otherwise a question would wait in a tower nobody can answer it in while the terminal shows nothing (D91).
   * @param {'gate'|'question'|'plan'|'permission'} kind
   */
  watchedFor(kind) {
    if (kind !== 'question' && kind !== 'plan') return this.watching();
    const now = this.clock();
    const pages = [...this.presence.values()].filter((w) => w.kind === 'page');
    if (pages.some((w) => now - w.at < WATCHING_MS)) return true;
    return pages.some((w) => now - (w.notifiedAt ?? 0) < NOTIFIED_MS) && this.notifiedCounts();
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

  /**
   * Waiting answer requests the session has moved past without the tower (D91), so no card is left for the human to answer
   * a request that is already over: a question or a plan whose tool call got its result in the transcript (the human
   * pressed Esc, or it was answered another way), a permission check the index saw its scope go on from (`movedOn`) —
   * settled `withdrawn`/`elsewhere`; and any of the three whose session ended after it was filed, the process or the turn
   * (`ended`: SessionEnd, a new process, a failed turn) — settled `withdrawn`/`ended`: nobody answered it (ENDED). Request
   * ids are the index's, read from the session's events in order, never by a clock. A gate request and anything decided
   * are not touched.
   * @param {{resolvedToolUseIds?:Iterable<string>, movedOn?:Iterable<string>, ended?:Iterable<string>}} [o]
   * @returns {string[]} the ids settled
   */
  settleElsewhere(sessionId, { resolvedToolUseIds = [], movedOn = [], ended = [] } = {}) {
    const resolved = new Set(resolvedToolUseIds);
    const moved = new Set(movedOn);
    const over = new Set(ended);
    const settled = [];
    for (const a of [...this.approvals.values()]) {
      if (a.decision !== null || a.sessionId !== sessionId || !ANSWER_KINDS.includes(a.kind)) continue;
      if (over.has(a.id)) {
        this.settle(a, 'withdrawn', 'ended');
        settled.push(a.id);
        continue;
      }
      const done = a.kind === 'permission' ? moved.has(a.id) : a.toolUseId !== null && resolved.has(a.toolUseId);
      if (!done) continue;
      this.settle(a, 'withdrawn', 'elsewhere');
      settled.push(a.id);
    }
    return settled;
  }

  /**
   * Where this tower listens, once it does: its pid, port and address — what a hook's Answered line must name, beside the
   * nonce, to be one of this tower's answers (D92). Whatever is not a number or a word of its own is not known (null).
   */
  identify({ pid, port, host } = {}) {
    this.self = {
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null,
      host: typeof host === 'string' && host && host.length <= 64 ? host : null,
    };
  }

  /**
   * Housekeeping: retry items whose delivery was never observed, expire orphaned approvals. A hand-over at a passing tool
   * call is retried only after its turn was seen over and the index had CLAIM_READ_GRACE_MS to read its marker, or after
   * CLAIM_STALE_MS (AFTER_CALL); any other after CLAIM_RETRY_MS.
   */
  sweep() {
    const now = this.clock();
    const changed = new Set();
    for (const [sessionId, list] of this.directives) {
      for (const d of list) {
        // A wake's hand-over is never handed out again by a clock: the index says what became of it (confirmWake), and
        // a turn that is slow to show must not take the same words twice (review-wake 7).
        if (d.status !== 'claimed' || d.via === 'Wake') continue;
        const due = d.via === AFTER_CALL
          ? (typeof d.overSeenAt === 'number' && now - d.overSeenAt >= CLAIM_READ_GRACE_MS) || now - d.claimedAt >= CLAIM_STALE_MS
          : now - d.claimedAt >= CLAIM_RETRY_MS;
        if (!due) continue;
        d.status = d.attempts >= MAX_ATTEMPTS ? 'undelivered' : 'pending';
        delete d.overSeenAt;
        changed.add(sessionId);
      }
      if (changed.has(sessionId)) this.persistOrOwe(sessionId);
    }
    for (const a of [...this.approvals.values()]) {
      if (a.decision === null && now > a.expiresAt) { this.settle(a, 'expired', ''); changed.add(a.sessionId); }
    }
    for (const id of this.sweepStops()) changed.add(id);
    for (const id of this.sweepWake()) changed.add(id);
    return [...changed];
  }

  // ── stops (D85) ───────────────────────────────────────────────────────────────────────────────
  // armed → applied (a hook took it at a tool call, a tool batch's end, a permission check or a gate that waited) →
  // ended (a turn end a hook reported, a new process for the session, a rest the index saw, or 15 minutes). Armed, it may
  // be cancelled — unless it already denied a waiting request — or expire 15 minutes after the index last saw the session
  // at work (noteWorking): a stretch of reads and edits passes no hook point and must not wear it out. Whether the turn really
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
    const stop = { id: newId(now), sessionId, by: label(by), requestedAt: now, status: 'armed', appliedAt: null, appliedVia: null, agentHits: 0, endedAt: null, endedBy: null, seenAt: null, activeSeen: active !== false, workingAt: null, settled: 0 };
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
   * The index saw the session's main turn at work while its stop is armed (a call to the model since its last look, or a
   * working status): the stop's time to run out counts from now (`workingAt`, sweepStops). Never a view change.
   * @returns {boolean} whether an armed stop was there to note it on
   */
  noteWorking(sessionId) {
    const s = this.stops.get(sessionId);
    if (!s || s.status !== 'armed') return false;
    s.workingAt = this.clock();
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
      this.persistOrOwe(sessionId);
    }
  }

  /**
   * A hook reported the end of the session's turn (`via` one of ENDS_A_STOP): a live stop ends with that word — but at
   * UserPromptSubmit only one a hook took, or one asked for while the session only looked blocked and not seen at work
   * since (`activeSeen`): Claude Code opens prompts of its own mid-turn (a background subagent's report) that must not
   * wipe a stop that has not reached a working turn yet, while one left armed on a session killed with a call pending
   * would cut the human's next turn (review 3). An Interrupt from the user (Esc), or one while a stop was live, is a
   * stopped turn (noteStopped); a new process (SessionStart) is not. A tool call's hand-over hears only a Stop, a
   * StopFailure or an Interrupt as its turn's end (TURN_OVER_WORDS, C1).
   * @param {{via?:string, source?:string|null}} [o]
   * @returns {boolean} whether a stop ended
   */
  turnEnded(sessionId, { via, source = null } = {}) {
    const endedBy = ENDS_A_STOP[via];
    if (!endedBy) return false;
    if (TURN_OVER_WORDS.has(via)) this.noteTurnOver(sessionId);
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
   * is marked seen, on the same terms. It says nothing of a tool call's hand-over (C6): a stop's rest may be read with no
   * grace (Index#noteStop), and only a rest the index saw last (Index#noteHandedOver) is that turn over.
   * @param {{seen?:boolean}} [o] @returns {boolean} whether anything changed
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
   * The session's turn is over as far as the tower can tell (V1-1): a turn's end a hook reported (turnEnded,
   * TURN_OVER_WORDS), or a rest the index saw last for STOP_REST_GRACE_MS (Index#noteHandedOver). An item a tool call took before now (AFTER_CALL) — its call has returned or
   * was cut, and its marker, if any, is written — is tried again unless that marker is seen within CLAIM_READ_GRACE_MS
   * (sweep). Only the first such word after a hand-over counts; one before it says nothing of its call. `claimedBy`: only
   * items taken at or before then (the index's rest says nothing of a hand-over until it has lasted 10 s past it). Never
   * read back from a journal: an item on its way comes back from disk as a draft. @returns {boolean} whether an item was marked
   */
  noteTurnOver(sessionId, { claimedBy = Infinity } = {}) {
    let marked = false;
    for (const d of this.directives.get(sessionId) ?? []) {
      if (d.status !== 'claimed' || d.via !== AFTER_CALL || typeof d.overSeenAt === 'number' || !(d.claimedAt <= claimedBy)) continue;
      d.overSeenAt = this.clock();
      marked = true;
    }
    return marked;
  }

  /** Whether an item a tool call of the session took waits for its turn to be seen over (noteTurnOver): what the index looks for. */
  awaitsTurnOver(sessionId) {
    return (this.directives.get(sessionId) ?? []).some((d) => d.status === 'claimed' && d.via === AFTER_CALL && typeof d.overSeenAt !== 'number');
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

  /**
   * Armed for STOP_TTL_MS since it was asked for and since the session was last seen at work (noteWorking): expired.
   * Applied for STOP_TTL_MS with no turn end seen: ended as a timeout. @returns {string[]}
   */
  sweepStops() {
    const now = this.clock();
    const changed = [];
    for (const [sessionId, s] of this.stops) {
      if (s.status === 'armed' && now - Math.max(s.requestedAt, Number.isFinite(s.workingAt) ? s.workingAt : 0) >= STOP_TTL_MS) { s.status = 'expired'; s.endedAt = now; this.dropNote(sessionId, s.id); changed.push(sessionId); }
      else if (s.status === 'applied' && now - s.appliedAt >= STOP_TTL_MS) { s.status = 'ended'; s.endedAt = now; s.endedBy = 'timeout'; changed.push(sessionId); }
    }
    return changed;
  }

  // ── waking (D93; off by default, D94) ─────────────────────────────────────────────────────────
  // A resting session's Stop starts a waiter in the background (src/hooks/waiter.js), which arms here once and then
  // long-polls. The desk hands it the now items the human sent by waking after it armed, under the key it gave at arming
  // (memory only, like everything here: D6), and the waiter writes them to stderr and exits 2 for Claude Code to wake the
  // session. Every other end is a close the waiter hears as a word: off, superseded (a newer waiter of the session),
  // turn_started (a newer turn: the human typed, or Claude Code opened one), continued (the Stop it came from continued the
  // turn: C17), evicted (wake.maxSessions), moved (its Claude Code runs another session now), expired, lost, woke, and its
  // own (deadline, parent_gone, error). Its reports reach the tower without a token (D16): a forged one can close or
  // supersede a waiter — a wake lost — and never hand over words the human did not send.

  /** The record of a waiter, or undefined. */
  liveWaiter(sessionId) {
    const id = this.wakeLive.get(sessionId);
    const w = id === undefined ? undefined : this.wakeWaiters.get(id);
    return w && w.status !== 'closed' ? w : undefined;
  }

  /** Closes a waiter with the word its poll is answered with, and keeps that word for the session's screen. */
  closeWaiter(w, outcome) {
    if (w.status === 'closed') return false;
    w.status = 'closed';
    w.outcome = outcome;
    w.closedAt = this.clock();
    if (this.wakeLive.get(w.sessionId) === w.waiter) this.wakeLive.delete(w.sessionId);
    this.noteWakeLast(w.sessionId, outcome);
    const poll = this.wakePolls.get(w.waiter);
    if (poll) { this.wakePolls.delete(w.waiter); poll.done({ exit: outcome }); }
    // A closed waiter is kept to answer a late poll; past WAKE_CLOSED_KEPT the oldest are let go (a poll then gets a 404,
    // which the waiter ends on as well).
    let closed = 0;
    for (const x of this.wakeWaiters.values()) if (x.status === 'closed') closed += 1;
    for (const [id, x] of this.wakeWaiters) {
      if (closed <= WAKE_CLOSED_KEPT) break;
      if (x.status === 'closed') { this.wakeWaiters.delete(id); closed -= 1; }
    }
    return true;
  }

  /** How the session's last waiter closed, or why the last arming was refused (review-wake 10). */
  noteWakeLast(sessionId, outcome) {
    this.wakeLast.delete(sessionId);
    this.wakeLast.set(sessionId, { outcome, at: this.clock() });
    if (this.wakeLast.size > MAX_PROMPTS) this.wakeLast.delete(this.wakeLast.keys().next().value);
  }

  /**
   * A waiter arms, once (src/hooks/waiter.js), for the Stop it was started at. In this order: the policy is off; the
   * session is not one the tower shows; its Claude Code is older than WAKE_MIN_CLAUDE or its version is not known (lead
   * decision: not known is not woken); a finished `claude -p` with no background work (its waiter dies with it); the
   * Stop it came from handed a directive out and so continued the turn (C17: the same key, whichever came first —
   * never a clock — unless afterContinuation tells the two Stops apart); a replay of a waiter id already seen. Then a
   * newer waiter of the session supersedes the older; one
   * whose Claude Code process (`ppid`) another session's waiter now names moved on (/clear, /resume); past
   * wake.maxSessions the one that armed first is evicted. The window is the policy's, cut short by the hook's timeout.
   * A waiter whose Stop's report came (the same key) and was followed by a hook point of the main session's newer turn
   * (noteHookPoint: the human typed, a tool ran) is that newer turn's past: refused as turn_started, so it never waits
   * with the earlier Stop's end (W4-WAKE-1). With no key, or no report yet, this judges nothing — by the order the desk
   * heard the two, never by a clock.
   * `turnTs`, `promptTs`: the session's newest assistant record and human prompt as the index read them just now — the
   * transcript's own clock, which the index compares with itself only to see a newer turn (wakeTurnStarted). `openTs`:
   * when the prompt that opened the transcript's newest turn was written (the human's or a wake's), null when a
   * notification opened it — the prompt the waiter's Stop answered, for wakeLateAnswer.
   * @param {{sessionId:string, waiter:string, endsOnQuestion:boolean|null, endKey:string|null, stopActive?:boolean|null,
   *   background:number, ppid:number|null, pid:number|null, hardSec:number}} arm the route checked its shape
   * @param {{policy?:object, known?:boolean, headless?:boolean, version?:string|null, turnTs?:number|null, promptTs?:number|null, openTs?:number|null}} [facts]
   * @returns {{until:number, pollMs:number, key:string}|{exit:string}}
   */
  armWake(arm, { policy = this.policy(), known = false, headless = false, version = null, turnTs = null, promptTs = null, openTs = null } = {}) {
    const { sessionId } = arm;
    const wake = policy?.wake ?? {};
    const refuse = (exit) => { if (exit !== 'off') this.noteWakeLast(sessionId, exit); return { exit }; };
    if (wake.enabled !== true) return refuse('off');
    if (known !== true) return { exit: 'unknown_session' };
    const recent = versionAtLeast(version, WAKE_MIN_CLAUDE);
    if (recent !== true) return refuse(recent === false ? 'old_claude' : 'unknown_claude');
    if (headless === true && !(arm.background > 0)) return refuse('headless');
    const now = this.clock();
    if (END_KEY.test(arm.endKey ?? '')) {
      const end = this.stopEnds.get(sessionId);
      if (end && end.continued && end.endKey === arm.endKey && !Desk.afterContinuation(end, arm) && now - end.at < WAKE_END_MS) { this.stopEnds.delete(sessionId); return refuse('continued'); }
      if (end && end.endKey === arm.endKey && end.newer === true) return refuse('turn_started');
    }
    if (!WAITER_ID.test(arm.waiter) || this.wakeWaiters.has(arm.waiter)) return { exit: 'known_waiter' };
    const older = this.liveWaiter(sessionId);
    if (older) this.closeWaiter(older, older.status === 'handed' ? 'woke' : 'superseded');
    if (Number.isInteger(arm.ppid)) {
      for (const w of [...this.wakeWaiters.values()]) if (w.status !== 'closed' && w.sessionId !== sessionId && w.ppid === arm.ppid) this.closeWaiter(w, 'moved');
    }
    const max = Number.isInteger(wake.maxSessions) && wake.maxSessions > 0 ? wake.maxSessions : 8;
    for (;;) {
      const waiting = [...this.wakeWaiters.values()].filter((w) => w.status === 'waiting');
      if (waiting.length < max) break;
      this.closeWaiter(waiting.reduce((a, b) => (b.armedAt < a.armedAt ? b : a)), 'evicted');
    }
    const windowMinutes = Number.isFinite(wake.windowMinutes) && wake.windowMinutes > 0 ? wake.windowMinutes : 60;
    const w = {
      waiter: arm.waiter, sessionId, key: crypto.randomBytes(16).toString('base64url'), armedAt: now,
      until: wakeUntil({ armedAt: now, windowMinutes, hardSec: arm.hardSec }),
      endsOnQuestion: arm.endsOnQuestion === true || arm.endsOnQuestion === false ? arm.endsOnQuestion : null,
      endKey: END_KEY.test(arm.endKey ?? '') ? arm.endKey : null, stopActive: typeof arm.stopActive === 'boolean' ? arm.stopActive : null,
      background: arm.background, ppid: arm.ppid ?? null, pid: arm.pid ?? null,
      turnTs: Number.isFinite(turnTs) ? turnTs : null, promptTs: Number.isFinite(promptTs) ? promptTs : null, openTs: Number.isFinite(openTs) ? openTs : null,
      lastPollAt: now, status: 'waiting', outcome: null, closedAt: null, handed: null, handedAt: null,
    };
    this.wakeWaiters.set(w.waiter, w);
    this.wakeLive.set(sessionId, w.waiter);
    this.wakeLast.delete(sessionId);
    return { until: w.until, pollMs: WAKE_POLL_MS, key: w.key };
  }

  /**
   * A waiter's long poll. Unknown: null (the route's 404, after which the waiter never arms again). Closed: the word it
   * closed with. The policy off, or its Claude Code running another session (`owner`: the registry's word for a pid):
   * closed so now. Handed: the same directives under the same key, at once — its last answer may have been lost on the
   * way (review-wake 8). Past its window: expired. Otherwise it waits `ms` for a hand-over and is answered with nothing to
   * do; a newer poll answers the older. Every answer that is not a close carries the key (D93).
   * @param {{policy?:object, owner?:((pid:number)=>string|null|undefined)|null}} [o]
   * @returns {Promise<null|{exit:string}|{key:string, wake:null|{items:object[], ack:string|null}}>}
   */
  pollWake(waiter, ms, { policy = this.policy(), owner = null } = {}) {
    const w = this.wakeWaiters.get(waiter);
    if (!w) return Promise.resolve(null);
    if (w.status === 'closed') return Promise.resolve({ exit: w.outcome });
    if (policy?.wake?.enabled !== true) { this.closeWaiter(w, 'off'); return Promise.resolve({ exit: 'off' }); }
    if (this.movedOn(w, owner)) { this.closeWaiter(w, 'moved'); return Promise.resolve({ exit: 'moved' }); }
    if (w.status === 'handed') return Promise.resolve({ key: w.key, wake: w.handed });
    const now = this.clock();
    if (!(now < w.until)) { this.closeWaiter(w, 'expired'); return Promise.resolve({ exit: 'expired' }); }
    w.lastPollAt = now;
    const before = this.wakePolls.get(waiter);
    if (before) { this.wakePolls.delete(waiter); before.done({ key: w.key, wake: null }); }
    const wait = Math.max(0, Math.min(Number.isFinite(ms) ? ms : 0, 30_000));
    const answer = new Promise((resolve) => {
      let timer = null;
      const done = (value) => {
        clearTimeout(timer);
        if (this.wakePolls.get(waiter)?.done === done) this.wakePolls.delete(waiter);
        resolve(value);
      };
      // A timer that holds the process, as an approval's wait does: the waiter's request is open meanwhile.
      timer = setTimeout(() => done({ key: w.key, wake: null }), wait);
      this.wakePolls.set(waiter, { done });
    });
    // Whoever waited for this session's next poll to hand over to it may now (review-wake 8).
    for (const done of [...(this.wakeHandWaits.get(w.sessionId) ?? [])]) done(true);
    return answer;
  }

  /** Whether the registry says the waiter's Claude Code process (`ppid`) now runs another session (/clear, /resume). */
  movedOn(w, owner) {
    if (typeof owner !== 'function' || !Number.isInteger(w.ppid)) return false;
    let at = null;
    try { at = owner(w.ppid); } catch { at = null; }
    return typeof at === 'string' && at !== '' && at !== w.sessionId;
  }

  /** The waiter ends by itself and says so (deadline, parent_gone, error). @returns {string|null} its session, when it closed */
  wakeDone(waiter, outcome) {
    const w = this.wakeWaiters.get(waiter);
    return w && this.closeWaiter(w, outcome) ? w.sessionId : null;
  }

  /** Whether the session's waiter is waiting with a poll that hangs now: a hand-over reaches it at once. */
  wakeHanging(sessionId) {
    const w = this.liveWaiter(sessionId);
    return !!w && w.status === 'waiting' && this.wakePolls.has(w.waiter);
  }

  /**
   * Waits up to `ms` for the session's waiter to poll, when no poll hangs: between two polls there is a gap (the round
   * trip, at least 500 ms after a quick answer), and a wake the screen offered must not be refused for falling in it
   * (review-wake 8, lesson 7). @returns {Promise<boolean>} whether a poll hangs
   */
  awaitWakePoll(sessionId, ms = this.limits.wakeHandMs) {
    if (this.wakeHanging(sessionId)) return Promise.resolve(true);
    const set = this.wakeHandWaits.get(sessionId) ?? new Set();
    if (!this.liveWaiter(sessionId) || set.size >= WAKE_HAND_WAITERS) return Promise.resolve(false);
    this.wakeHandWaits.set(sessionId, set);
    return new Promise((resolve) => {
      let timer = null;
      const done = (ok) => {
        clearTimeout(timer);
        set.delete(done);
        if (!set.size && this.wakeHandWaits.get(sessionId) === set) this.wakeHandWaits.delete(sessionId);
        resolve(ok === true && this.wakeHanging(sessionId));
      };
      timer = setTimeout(() => done(false), Math.max(0, ms));
      set.add(done);
    });
  }

  /**
   * The human sends a now item by waking (D93): it may go to this rest's waiter (tryWake), and only to a waiter armed
   * before this moment (wakeAt). What the human confirmed of the turn's end before sending (D35) is kept with it, for the
   * wake's text (wakeText). An unconfirmed wake may be sent so again.
   * @param {{ack?:'question'|'unknown'|null, by?:string|null, rev:number}} o rev: the revision the human saw
   * @throws {DeskError} no_rev, stale, unknown, wake_when (not a now item), not_pending (on its way, finished, a draft…)
   */
  authorizeWake(sessionId, id, { ack = null, by = null, rev } = {}) {
    this.assertWritable();
    const d = this.find(sessionId, id);
    Desk.assertRev(d, rev);
    if (d.when !== 'now') throw new DeskError('wake_when', 'only a "now" item can be sent by waking', { item: { ...d } });
    if (d.status !== 'pending' && d.status !== 'unconfirmed') throw new DeskError('not_pending', `an item that is ${d.status} cannot be sent by waking`, { item: { ...d } });
    return this.commit(sessionId, d, (x) => {
      x.status = 'pending';
      x.wakeAt = this.clock();
      if (ack === 'question' || ack === 'unknown') x.wakeAck = ack; else delete x.wakeAck;
      x.rev += 1;
      x.by = label(by) ?? x.by;
      delete x.fromDisk;
    });
  }

  /**
   * Hands the session's waiter what the human sent by waking, when everything still holds: it waits, its poll hangs, it
   * polled within WAKE_LOST_MS and its window is open, the session rests (`resting`, as the index judges it just now), no
   * stop is armed (C19), and there are items it may take (claim's Wake row). Its poll is answered with them and the
   * strongest ack, under its key; it is `handed`, and the session counts one wake. `turnTs`: the session's newest
   * assistant record now (the transcript's clock), against which a newer turn tells the wake opened one (confirmWake).
   * @returns {string[]} the ids handed over
   */
  tryWake(sessionId, { resting = false, turnTs = null } = {}) {
    const w = this.liveWaiter(sessionId);
    if (!w || w.status !== 'waiting' || resting !== true) return [];
    const poll = this.wakePolls.get(w.waiter);
    const now = this.clock();
    if (!poll || !(now < w.until) || !(now - w.lastPollAt < WAKE_LOST_MS)) return [];
    if (this.stopState(sessionId) !== null) return [];
    const items = this.claim(sessionId, { via: 'Wake', budget: WAKE_BUDGET, only: (d) => typeof d.wakeAt === 'number' && d.wakeAt >= w.armedAt });
    if (!items.length) return [];
    let ack = null;
    for (const item of items) {
      const d = this.find(sessionId, item.id);
      d.wakeTurnTs = Number.isFinite(turnTs) ? turnTs : null;
      if ((ACK_RANK[d.wakeAck] ?? 0) > (ACK_RANK[ack] ?? 0)) ack = d.wakeAck;
    }
    w.status = 'handed';
    w.handed = { items: items.map(({ id, text }) => ({ id, text })), ack };
    w.handedAt = now;
    const hands = this.wakeHands.get(sessionId) ?? [];
    hands.push(now);
    if (hands.length > WAKE_HANDS_KEPT) hands.shift();
    this.wakeHands.delete(sessionId);
    this.wakeHands.set(sessionId, hands);
    if (this.wakeHands.size > MAX_PROMPTS) this.wakeHands.delete(this.wakeHands.keys().next().value);
    this.wakePolls.delete(w.waiter);
    poll.done({ key: w.key, wake: w.handed });
    return items.map((d) => d.id);
  }

  /**
   * Whether a waiter (`waiter`, its arming) came from a later Stop than the Stop report `stop`, although the two carry the
   * same key (the same last words): the report's Stop followed no continuation and the waiter's Stop followed one
   * (stop_hook_active, GROUND-TRUTH §3: the Stop that ends a continued turn says so). A Stop that continued the turn
   * was then not the waiter's — the waiter's is the continued turn's own end, or one after it. Anything else, both
   * following a continuation (a chain) or either not saying, cannot be told apart, and C17 judges by the key alone: the
   * cautious side, a rest with no waiter rather than a wake into a turn at work.
   * @param {{stopActive?:boolean|null}} stop @param {{stopActive?:boolean|null}} waiter @returns {boolean}
   */
  static afterContinuation(stop, waiter) {
    return stop?.stopActive === false && waiter?.stopActive === true;
  }

  /**
   * The session's Stop reported its key, whether it handed a directive out — a turn the hook continued (C17) — and
   * whether it followed a continuation itself (`stopActive`). A waiter of that Stop (the same key, and not told apart by
   * afterContinuation) is closed `continued`, whether it armed before this or arms after it (armWake); a Stop without a
   * key judges nothing (I8). @returns {boolean} whether a waiter closed
   */
  noteStopEnd(sessionId, { endKey, continued, stopActive = null } = {}) {
    if (typeof endKey !== 'string' || !END_KEY.test(endKey)) return false;
    const end = { endKey, continued: continued === true, stopActive: typeof stopActive === 'boolean' ? stopActive : null, at: this.clock(), newer: false };
    this.stopEnds.delete(sessionId);
    this.stopEnds.set(sessionId, end);
    if (this.stopEnds.size > MAX_PROMPTS) this.stopEnds.delete(this.stopEnds.keys().next().value);
    if (continued !== true) return false;
    const w = this.liveWaiter(sessionId);
    if (!w || w.status !== 'waiting' || w.endKey !== endKey || Desk.afterContinuation(end, w)) return false;
    this.stopEnds.delete(sessionId);
    return this.closeWaiter(w, 'continued');
  }

  /**
   * A hook point of the session's main turn other than its Stop (`via`, the hook event): a turn after the Stop its waiter
   * came from — the human typed, Claude Code opened one, the woken turn itself (review-wake 2). The waiter closes
   * (`turn_started`, or `woke` for one already handed), and a wake handed before now has a sign of its turn
   * (confirmWake). `via` 'Wake' is a UserPromptSubmit whose prompt holds the tower's wake text, with the items it names
   * (`ids`, the hook reads them: wakeIdsIn): the woken turn's own prompt, a sign of those items alone. Any other
   * UserPromptSubmit — the human's, or a turn a notification opened (measured: it fires there too) — is another turn's,
   * and says nothing of the wake (FA-N1); so is a woken turn's, for the items it does not name.
   * @returns {boolean} whether a waiter closed
   */
  noteHookPoint(sessionId, via = null, ids = []) {
    const at = this.clock();
    const keep = (map, value) => {
      map.delete(sessionId);
      map.set(sessionId, value);
      if (map.size > MAX_PROMPTS) map.delete(map.keys().next().value);
    };
    keep(this.wakeOpened, at);
    // Every prompt is a turn of its own — the woken turn's, too, for every item its wake text does not name.
    if (via === 'UserPromptSubmit' || via === 'Wake') keep(this.wakeTyped, at);
    if (via === 'Wake' && ids.length) {
      const told = this.wakeTold.get(sessionId) ?? new Map();
      for (const id of ids) { told.delete(id); told.set(id, at); }
      while (told.size > WAKE_TOLD_KEPT) told.delete(told.keys().next().value);
      keep(this.wakeTold, told);
    }
    // The session's last Stop report is now followed by a newer turn: a waiter of that Stop that arms after this is not
    // left waiting (armWake, W4-WAKE-1). The order the two came in, not their times.
    const end = this.stopEnds.get(sessionId);
    if (end) end.newer = true;
    return this.wakeTurnStarted(sessionId);
  }

  /**
   * The index saw an assistant record newer than the waiter's mark and no newer human prompt. A waiting waiter takes it
   * for its Stop's own last answer written late — that record becomes its mark — only within WAKE_SETTLE_MS of arming,
   * and only while no record that opens a turn (`openTs`: the transcript's newest, src/core/session.js lastTurnOpenTs) is
   * newer than its mark, unless that record is the prompt its Stop answered (its promptTs or openTs at arming: a turn of
   * one message, the human's or the tower's, whose answer is written late). Otherwise the answer is a newer turn's
   * (wakeTurnStarted): one Claude Code opened by itself, or one the human typed before the waiter armed (W4-WAKE-1).
   * The times are the transcript's, compared only with each other.
   * @param {number|null} turnTs @param {number|null} [openTs]
   * @returns {boolean} whether the waiter took it as its own (nothing closed)
   */
  wakeLateAnswer(sessionId, turnTs, openTs = null) {
    const w = this.liveWaiter(sessionId);
    if (!w || w.status !== 'waiting' || !Number.isFinite(turnTs) || this.clock() - w.armedAt >= WAKE_SETTLE_MS) return false;
    const opened = Number.isFinite(openTs) && (w.turnTs === null || openTs > w.turnTs) && openTs !== w.promptTs && openTs !== w.openTs;
    if (opened) return false;
    w.turnTs = turnTs;
    return true;
  }

  /** The index saw a newer turn in the transcript than the one the waiter's Stop ended: it closes. @returns {boolean} */
  wakeTurnStarted(sessionId) {
    const w = this.liveWaiter(sessionId);
    return !!w && this.closeWaiter(w, w.status === 'handed' ? 'woke' : 'turn_started');
  }

  /**
   * What became of the directives handed to the session's waiter, as far as the index can tell now (wakeConfirm, C25):
   * woken when the waiter's telemetry names it (`woke`) and a turn opened after the hand-over — a newer assistant record
   * than at the hand-over (`turnTs`, the transcript's clock against itself) or a hook point of the main session since; no
   * sign of either, the session resting again and WAKE_CONFIRM_MS gone by — unconfirmed, for the human to send again,
   * never by itself. A marker seen delivers it, here or not (observeDelivered).
   * The waiter's word is written for every hand-over, acted on or not, so the turn must be the woken one (FA-2, FA-N1).
   * Its own prompt says so outright, of the items it names (noteHookPoint 'Wake'). Otherwise another turn must not explain what shows: no record
   * the transcript names opened a turn since the hand-over's mark (`openTs`: the newest record that opened a turn,
   * src/core/session.js lastTurnOpenTs — the human's prompt, a notification; a wake's reminder normalize reads delivers by
   * its marker instead), and no prompt came since the hand-over that does not name this item (UserPromptSubmit, or a
   * woken turn's for other items). An unconfirmed
   * one comes to woken on the newer answer (F2) or its own prompt, never on another hook point alone. The transcript's
   * times are compared with each other, the desk's with the desk's.
   * @param {{woke?:Set<string>, turnTs?:number|null, openTs?:number|null, resting?:boolean}} o
   * @returns {boolean} whether anything changed
   */
  confirmWake(sessionId, { woke = new Set(), turnTs = null, openTs = null, resting = false } = {}) {
    const now = this.clock();
    let changed = false;
    for (const d of this.directives.get(sessionId) ?? []) {
      // An unconfirmed wake whose turn shows after all comes to woken (above); one read from disk is a draft by then,
      // which nothing here touches.
      if (d.via !== 'Wake' || (d.status !== 'claimed' && d.status !== 'unconfirmed')) continue;
      const handedTurnTs = Number.isFinite(d.wakeTurnTs) ? d.wakeTurnTs : null;
      const late = d.status === 'unconfirmed';
      const since = (map) => (map.get(sessionId) ?? -Infinity) > d.claimedAt;
      const told = (this.wakeTold.get(sessionId)?.get(d.id) ?? -Infinity) > d.claimedAt;
      const explained = !told && ((Number.isFinite(openTs) && (handedTurnTs === null || openTs > handedTurnTs)) || since(this.wakeTyped));
      if (late && explained) continue;
      // Another turn explains what shows: no sign of the woken one, and only the confirm time may still say unconfirmed.
      const opened = told || (!late && since(this.wakeOpened));
      const verdict = wakeConfirm({ marked: false, woke: !explained && woke.has(d.id), handedTurnTs, turnTs, opened, resting, handedAt: d.claimedAt, now });
      if (verdict === 'woken') { d.status = 'woken'; changed = true; }
      else if (verdict === 'unconfirmed' && d.status === 'claimed') { d.status = 'unconfirmed'; delete d.wakeAt; delete d.wakeAck; changed = true; }
    }
    if (changed) this.persistOrOwe(sessionId);
    return changed;
  }

  /**
   * Closes every waiter whose Claude Code process the registry says now runs another session (`owner`): after /clear or
   * a /resume inside it, an old waiter would hold a place under wake.maxSessions for its whole window (review-wake 20).
   * @returns {string[]} the sessions whose waiter closed
   */
  closeMovedWaiters(owner) {
    const out = [];
    if (typeof owner !== 'function') return out;
    for (const w of [...this.wakeWaiters.values()]) if (w.status !== 'closed' && this.movedOn(w, owner) && this.closeWaiter(w, 'moved')) out.push(w.sessionId);
    return out;
  }

  /**
   * What src/core/wake.js wakeState needs of the desk for a session: its waiter while it waits (its window, its last
   * poll, how its Stop ended), how the last one closed (or a refusal), and the wakes since the human last prompted — on
   * the desk's clock, as turnFacts times everything (review-wake 12).
   */
  wakeOf(sessionId) {
    const w = this.liveWaiter(sessionId);
    const waiter = w && w.status === 'waiting' ? { armedAt: w.armedAt, until: w.until, lastPollAt: w.lastPollAt, endsOnQuestion: w.endsOnQuestion } : null;
    const last = w && w.status === 'handed' ? { outcome: 'handed' } : this.wakeLast.get(sessionId) ?? null;
    return { waiter, last: last ? { outcome: last.outcome } : null, streak: this.wakeStreak(sessionId) };
  }

  /** The wakes since the human last prompted (Desk.notePrompt, the desk's clock) — wakes, not the items they carried. */
  wakeStreak(sessionId) {
    const since = this.prompts.get(sessionId)?.at ?? this.startedAt;
    return (this.wakeHands.get(sessionId) ?? []).filter((at) => at >= since).length;
  }

  /**
   * The session's wake as a word for the index's signature: its waiter and whether it is inside its window and polling
   * (what moves with time alone), how the last closed, the streak — never the time of a poll (review-wake 15).
   */
  wakeSignature(sessionId) {
    const w = this.liveWaiter(sessionId);
    const now = this.clock();
    const live = w ? `${w.waiter.slice(0, 8)}:${w.status}:${now < w.until && now - w.lastPollAt < WAKE_LOST_MS}` : '';
    return `${live}/${this.wakeLast.get(sessionId)?.outcome ?? ''}/${this.wakeStreak(sessionId)}`;
  }

  /** How many waiters wait now (health). */
  wakeWaiting() {
    let n = 0;
    for (const w of this.wakeWaiters.values()) if (w.status === 'waiting') n += 1;
    return n;
  }

  /**
   * Housekeeping (sweep): a waiting waiter past its window is expired; one that has not polled for WAKE_LOST_MS and has no
   * poll hanging is lost; a handed one is let go once its hand-over is old (it exited with 2). The Stop keys kept for
   * C17 go after WAKE_END_MS. @returns {string[]} the sessions whose waiter closed
   */
  sweepWake() {
    const now = this.clock();
    const changed = [];
    for (const w of [...this.wakeWaiters.values()]) {
      if (w.status === 'waiting') {
        if (!(now < w.until)) { if (this.closeWaiter(w, 'expired')) changed.push(w.sessionId); }
        else if (!(now - w.lastPollAt < WAKE_LOST_MS) && !this.wakePolls.has(w.waiter)) { if (this.closeWaiter(w, 'lost')) changed.push(w.sessionId); }
      } else if (w.status === 'handed' && now - w.handedAt >= WAKE_HANDED_KEEP_MS) {
        if (this.closeWaiter(w, 'woke')) changed.push(w.sessionId);
      }
    }
    for (const [id, end] of this.stopEnds) if (!(now - end.at < WAKE_END_MS)) this.stopEnds.delete(id);
    return changed;
  }
}
