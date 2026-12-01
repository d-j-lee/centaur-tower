// The Desk: the single authority for everything the human said to their sessions — directives,
// pinned north stars, approval decisions — and for whether the human is watching right now.
// It lives in the tower's memory. Files are journals for the UI and for restarts; a hook never
// trusts them, it asks the Desk over HTTP on the address the tower bound. So a process that edits
// the state directory can make noise, but it cannot forge a directive or an approval.
import crypto from 'node:crypto';
import { isSafeId } from './state.js';

const CLAIM_RETRY_MS = 120_000;
const MAX_ATTEMPTS = 3;
const CLAIM_BUDGET = 9000;          // hook additionalContext is capped at 10,000 characters
const APPROVAL_GRACE_MS = 20_000;
const WATCHING_MS = 30_000;
const HISTORY = 50;
// Hooks file approval requests without a token, so every list they can grow has a ceiling.
const MAX_PENDING_PER_SESSION = 3;
const MAX_PENDING = 30;
const MAX_DECIDED = 200;
const MAX_WAITERS = 100;
const MAX_UNWRITTEN = 100;          // decisions the journal could not take yet; past that the oldest is given up

const newId = (now) => `${now.toString(36)}-${crypto.randomBytes(5).toString('hex')}`;

/** Too many approvals are already waiting for the human; the hook asks in the terminal instead. */
export class ApprovalLimitError extends Error {}
/** The desk only shows the journals: it takes no directive and no pin. */
export class ReadOnlyError extends Error {}

// ── what a journal may give back ────────────────────────────────────────────────────────────────
// Anything can be in a file. A record comes back as the fields the desk itself writes, each of its
// own type, or not at all — so nothing downstream meets a status that is not a string.
const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function directiveFrom(d, sessionId) {
  if (d === null || typeof d !== 'object' || !isSafeId(d.id) || typeof d.text !== 'string' || typeof d.status !== 'string' || !d.status) return null;
  const out = { id: d.id, sessionId, text: d.text.slice(0, 4000), queuedAt: num(d.queuedAt), status: d.status.slice(0, 20), attempts: num(d.attempts), via: str(d.via, 40) || null };
  for (const key of ['claimedAt', 'deliveredAt']) if (typeof d[key] === 'number' && Number.isFinite(d[key])) out[key] = d[key];
  return out;
}

/** The journal holds decisions: a line without one is not a request anybody is waiting on. */
function approvalFrom(a) {
  if (a === null || typeof a !== 'object' || typeof a.id !== 'string' || !a.id || typeof a.decision !== 'string' || !a.decision) return null;
  return {
    id: a.id.slice(0, 64), sessionId: str(a.sessionId, 128), tool: str(a.tool, 200), command: str(a.command, 60_000), segment: str(a.segment, 4000), rule: str(a.rule, 100), why: str(a.why, 500),
    cwd: str(a.cwd, 1000) || null, agentId: str(a.agentId, 200) || null, requestedAt: num(a.requestedAt), expiresAt: num(a.expiresAt),
    decision: a.decision.slice(0, 20), note: str(a.note, 500), decidedAt: typeof a.decidedAt === 'number' && Number.isFinite(a.decidedAt) ? a.decidedAt : null,
  };
}

export class Desk {
  /**
   * Reads the journals and writes nothing: a desk only starts rewriting them in takeOwnership(),
   * so a tower that fails to start cannot disturb the one that is running.
   * @param {{state:import('./state.js').State, clock?:()=>number, readOnly?:boolean}} o
   *   readOnly: show journals without taking ownership (used by snapshot and doctor)
   */
  constructor({ state, clock = Date.now, readOnly = false }) {
    this.state = state;
    this.clock = clock;
    this.readOnly = readOnly;
    this.directives = new Map();
    this.northStars = new Map();
    this.approvals = new Map();         // pending in the order asked, then decided in the order decided
    this.waiters = new Map();
    this.waiting = 0;
    this.unwritten = [];                // decided approvals the journal still owes a line, oldest first
    this.watchingAt = 0;
    for (const id of state.sessionIds()) {
      const pin = state.read(id, 'northstar');
      // A file cannot vouch for itself: whatever it says about `confirmed`, a pin read from disk is
      // only shown until the human confirms it in this run. It may have been planted while no tower ran.
      if (pin && typeof pin.text === 'string' && pin.text) this.northStars.set(id, { text: pin.text.slice(0, 4000), source: 'human', updatedAt: Number(pin.updatedAt) || 0, confirmed: false });
      const list = state.read(id, 'directives');
      if (!Array.isArray(list)) continue;
      // Whatever was still queued belongs to a previous tower run: it is shown, never delivered.
      const kept = list.map((d) => directiveFrom(d, id)).filter(Boolean).slice(-HISTORY)
        .map((d) => (!readOnly && (d.status === 'pending' || d.status === 'claimed') ? { ...d, status: 'stale' } : d));
      this.directives.set(id, kept);
    }
    for (const a of state.readLog('approvals', HISTORY).map(approvalFrom)) if (a) this.approvals.set(a.id, a);
  }

  /** A desk that only shows the journals has no tower behind it to deliver a directive or to stand by a pin: it takes none. */
  assertWritable() { if (this.readOnly) throw new ReadOnlyError('this desk is read-only'); }

  /**
   * Makes this desk the one that writes the journals: what the previous run left queued is recorded
   * as stale and the inbox flags hooks read are reset. The tower calls it once it is listening.
   */
  takeOwnership() {
    if (this.readOnly) return;
    for (const sessionId of this.directives.keys()) this.persist(sessionId);
  }

  persist(sessionId) {
    if (this.readOnly) return;
    const list = this.directives.get(sessionId) ?? [];
    this.state.write(sessionId, 'directives', list.slice(-HISTORY));
    this.state.setInboxCount(sessionId, list.filter((d) => d.status === 'pending').length);
  }

  // ── directives ────────────────────────────────────────────────────────────────────────────────
  queueDirective(sessionId, text) {
    this.assertWritable();
    const now = this.clock();
    const d = { id: newId(now), sessionId, text, queuedAt: now, status: 'pending', attempts: 0, via: null };
    const had = this.directives.has(sessionId);
    const list = this.directives.get(sessionId) ?? [];
    list.push(d);
    this.directives.set(sessionId, list);
    try {
      this.state.sessionDir(sessionId);
      this.persist(sessionId);
    } catch (err) {
      // Not journalled means not queued: the human must not be shown a pending directive that the
      // flag file hooks read does not announce. The journal may be half written, so it is put back too.
      list.pop();
      try { this.persist(sessionId); } catch { /* the journal cannot be written either way */ }
      if (!had) this.directives.delete(sessionId);
      throw err;
    }
    return { ...d };
  }

  cancelDirective(sessionId, id) {
    const d = (this.directives.get(sessionId) ?? []).find((x) => x.id === id && x.status === 'pending');
    if (!d) return false;
    d.status = 'cancelled';
    this.persist(sessionId);
    return true;
  }

  listDirectives(sessionId) { return (this.directives.get(sessionId) ?? []).map((d) => ({ ...d })); }
  pendingCount(sessionId) { return (this.directives.get(sessionId) ?? []).filter((d) => d.status === 'pending' || d.status === 'claimed').length; }

  /** Hands out pending directives, oldest first, within the context budget. Each goes to one claim. */
  claim(sessionId, { via, budget = CLAIM_BUDGET } = {}) {
    const now = this.clock();
    const out = [];
    let used = 0;
    for (const d of this.directives.get(sessionId) ?? []) {
      if (d.status !== 'pending') continue;
      if (out.length && used + d.text.length > budget) break;
      d.status = 'claimed'; d.claimedAt = now; d.via = via ?? null; d.attempts += 1;
      used += d.text.length;
      out.push({ id: d.id, text: d.text });
    }
    if (out.length) this.persist(sessionId);
    return out;
  }

  /** Marks directives delivered once their marker has been seen in the session's transcript. */
  observeDelivered(sessionId, ids) {
    let changed = false;
    for (const d of this.directives.get(sessionId) ?? []) {
      if ((d.status === 'claimed' || d.status === 'pending') && ids.has(d.id)) { d.status = 'delivered'; d.deliveredAt = this.clock(); changed = true; }
    }
    if (changed) this.persist(sessionId);
    return changed;
  }

  // ── north star ────────────────────────────────────────────────────────────────────────────────
  /** The pin with its `confirmed` flag. Only a confirmed pin may be injected as the human's word. */
  northStar(sessionId) { const pin = this.northStars.get(sessionId); return pin ? { ...pin } : null; }
  setNorthStar(sessionId, text) {
    this.assertWritable();
    const before = this.northStars.get(sessionId);
    const pin = { text, source: 'human', updatedAt: this.clock(), confirmed: true };
    this.northStars.set(sessionId, pin);
    try { this.state.write(sessionId, 'northstar', pin); } catch (err) {
      // What could not be saved is not pinned: the pin the human last saw saved stays.
      if (before) this.northStars.set(sessionId, before); else this.northStars.delete(sessionId);
      throw err;
    }
    return { ...pin };
  }
  /** The human looked at a pin that came from disk and said it is theirs. @returns the pin, or null if nothing is pinned */
  confirmNorthStar(sessionId) {
    this.assertWritable();
    const pin = this.northStars.get(sessionId);
    if (!pin) return null;
    if (!pin.confirmed) {
      pin.confirmed = true;
      try { this.state.write(sessionId, 'northstar', pin); } catch (err) { pin.confirmed = false; throw err; }
    }
    return { ...pin };
  }

  // ── approvals ─────────────────────────────────────────────────────────────────────────────────
  /**
   * @param {{sessionId:string, tool:string, command:string, segment?:string, rule:string, why?:string, cwd?:string|null, agentId?:string|null, timeoutSec?:number}} request
   *   command: everything that would run; segment: the simple command inside it that matched the rule
   * @throws {ApprovalLimitError} when too many requests are already waiting
   */
  requestApproval({ sessionId, tool, command, segment = '', rule, why = '', cwd = null, agentId = null, timeoutSec = 120 }) {
    const pending = [...this.approvals.values()].filter((a) => a.decision === null);
    if (pending.filter((a) => a.sessionId === sessionId).length >= MAX_PENDING_PER_SESSION) throw new ApprovalLimitError(`${MAX_PENDING_PER_SESSION} approvals are already waiting for this session`);
    if (pending.length >= MAX_PENDING) throw new ApprovalLimitError(`${MAX_PENDING} approvals are already waiting`);
    const now = this.clock();
    // The command is kept whole: the human decides on exactly what they are shown.
    const a = { id: newId(now), sessionId, tool, command: String(command ?? ''), segment: String(segment ?? ''), rule, why, cwd, agentId, requestedAt: now, expiresAt: now + timeoutSec * 1000 + APPROVAL_GRACE_MS, decision: null, note: '', decidedAt: null };
    this.approvals.set(a.id, a);
    return { ...a };
  }
  getApproval(id) { const a = this.approvals.get(id); return a ? { ...a } : null; }
  pendingApprovals() { return [...this.approvals.values()].filter((a) => a.decision === null).map((a) => ({ ...a })); }
  recentApprovals(limit = 20) { return [...this.approvals.values()].filter((a) => a.decision !== null).slice(-limit).map((a) => ({ ...a })); }
  approvalsFor(sessionId) { return [...this.approvals.values()].filter((a) => a.decision === null && a.sessionId === sessionId).length; }

  settle(a, decision, note) {
    a.decision = decision; a.note = note; a.decidedAt = this.clock();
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
  /** @param {'allow'|'deny'} decision */
  decideApproval(id, decision, note = '') {
    const a = this.approvals.get(id);
    if (!a || a.decision !== null) throw new Error(`approval ${id} is not pending`);
    return this.settle(a, decision, note);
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
  markWatching() { this.watchingAt = this.clock(); }
  watching() { return this.clock() - this.watchingAt < WATCHING_MS; }

  /** Housekeeping: retry directives whose delivery was never observed, expire orphaned approvals. */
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
    return [...changed];
  }
}
