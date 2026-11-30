// The Desk: the single authority for everything the human said to their sessions — directives,
// pinned north stars, approval decisions — and for whether the human is watching right now.
// It lives in the tower's memory. Files are journals for the UI and for restarts; a hook never
// trusts them, it asks the Desk over loopback. So a process that edits the state directory can
// make noise, but it cannot forge a directive or an approval.
import crypto from 'node:crypto';
import { isSafeId } from './state.js';

const CLAIM_RETRY_MS = 120_000;
const MAX_ATTEMPTS = 3;
const CLAIM_BUDGET = 9000;          // hook additionalContext is capped at 10,000 characters
const APPROVAL_GRACE_MS = 20_000;
const WATCHING_MS = 30_000;
const HISTORY = 50;

const newId = (now) => `${now.toString(36)}-${crypto.randomBytes(5).toString('hex')}`;

export class Desk {
  /**
   * @param {{state:import('./state.js').State, clock?:()=>number, readOnly?:boolean}} o
   *   readOnly: show journals without taking ownership (used by snapshot and doctor)
   */
  constructor({ state, clock = Date.now, readOnly = false }) {
    this.state = state;
    this.clock = clock;
    this.readOnly = readOnly;
    this.directives = new Map();
    this.northStars = new Map();
    this.approvals = new Map();
    this.waiters = new Map();
    this.watchingAt = 0;
    for (const id of state.sessionIds()) {
      const pin = state.read(id, 'northstar');
      if (pin?.text) this.northStars.set(id, pin);
      const list = state.read(id, 'directives');
      if (!Array.isArray(list)) continue;
      // Whatever was still queued belongs to a previous tower run: it is shown, never delivered.
      const kept = list.filter((d) => d && isSafeId(d.id) && typeof d.text === 'string').slice(-HISTORY)
        .map((d) => (!readOnly && (d.status === 'pending' || d.status === 'claimed') ? { ...d, status: 'stale' } : d));
      this.directives.set(id, kept);
      if (!readOnly) this.persist(id);
    }
    for (const a of state.readLog('approvals', HISTORY)) if (a?.id) this.approvals.set(a.id, a);
  }

  persist(sessionId) {
    if (this.readOnly) return;
    const list = this.directives.get(sessionId) ?? [];
    this.state.write(sessionId, 'directives', list.slice(-HISTORY));
    this.state.setInboxCount(sessionId, list.filter((d) => d.status === 'pending').length);
  }

  // ── directives ────────────────────────────────────────────────────────────────────────────────
  queueDirective(sessionId, text) {
    const now = this.clock();
    const d = { id: newId(now), sessionId, text, queuedAt: now, status: 'pending', attempts: 0, via: null };
    const list = this.directives.get(sessionId) ?? [];
    list.push(d);
    this.directives.set(sessionId, list);
    this.state.sessionDir(sessionId);
    this.persist(sessionId);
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
  northStar(sessionId) { return this.northStars.get(sessionId) ?? null; }
  setNorthStar(sessionId, text) {
    const pin = { text, source: 'human', updatedAt: this.clock() };
    this.northStars.set(sessionId, pin);
    this.state.write(sessionId, 'northstar', pin);
    return pin;
  }

  // ── approvals ─────────────────────────────────────────────────────────────────────────────────
  requestApproval({ sessionId, tool, command, rule, why = '', cwd = null, agentId = null, timeoutSec = 120 }) {
    const now = this.clock();
    const a = { id: newId(now), sessionId, tool, command: String(command ?? '').slice(0, 8000), rule, why, cwd, agentId, requestedAt: now, expiresAt: now + timeoutSec * 1000 + APPROVAL_GRACE_MS, decision: null, note: '', decidedAt: null };
    this.approvals.set(a.id, a);
    return { ...a };
  }
  getApproval(id) { const a = this.approvals.get(id); return a ? { ...a } : null; }
  pendingApprovals() { return [...this.approvals.values()].filter((a) => a.decision === null).map((a) => ({ ...a })); }
  recentApprovals(limit = 20) { return [...this.approvals.values()].filter((a) => a.decision !== null).slice(-limit).map((a) => ({ ...a })); }
  approvalsFor(sessionId) { return [...this.approvals.values()].filter((a) => a.decision === null && a.sessionId === sessionId).length; }

  settle(a, decision, note) {
    a.decision = decision; a.note = note; a.decidedAt = this.clock();
    if (!this.readOnly) this.state.appendLog('approvals', a);
    for (const resolve of this.waiters.get(a.id) ?? []) resolve({ ...a });
    this.waiters.delete(a.id);
    return { ...a };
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
  /** Resolves with the approval once decided, or after `ms` with `decision: null`. */
  waitApproval(id, ms) {
    const a = this.approvals.get(id);
    if (!a) return Promise.resolve(null);
    if (a.decision !== null) return Promise.resolve({ ...a });
    return new Promise((resolve) => {
      const set = this.waiters.get(id) ?? new Set();
      this.waiters.set(id, set);
      const done = (value) => { clearTimeout(timer); set.delete(done); resolve(value); };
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
    for (const a of this.approvals.values()) {
      if (a.decision === null && now > a.expiresAt) { this.settle(a, 'expired', ''); changed.add(a.sessionId); }
    }
    return [...changed];
  }
}
