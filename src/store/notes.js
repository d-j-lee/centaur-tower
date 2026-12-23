// The human's own notes on the desk: memos (per session, or for every session) and the prompt pool
// (drafts that belong to no session yet). No path delivers either by itself: a memo is never sent, and
// a pool draft reaches a session only when the human assigns it, which makes it an item the desk's
// claim table governs (desk.js). The tower keeps them in memory; the files are journals for restarts,
// and what a journal gives back is shown as "from disk" until the human edits it in this run (D6).
import crypto from 'node:crypto';
import path from 'node:path';
import { isSafeId } from './state.js';
import { Kept, keepsWords } from './kept.js';

// ── what the desk refuses (desk.js re-exports these; the route module maps each code to a status) ──
/** The desk only shows the journals: it takes no directive, pin, memo or draft. */
export class ReadOnlyError extends Error {}
/**
 * A request the desk turns down, with a word that does not change (`code`): the page and the cockpit
 * word it in their language (`err.code.<code>`). `extra` rides along to the answer — the current
 * item for a stale revision, who decided for a request already decided, a length limit.
 */
export class DeskError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); this.extra = extra; }
}

export const LIMITS = {
  memoText: 20_000,          // a memo is the human's scratch pad: long, but bounded
  memosPerSession: 50,
  memosGlobal: 200,          // the '*' scope
  poolText: 4000,            // a pool draft becomes an item, which carries at most this much
  pool: 200,
};
/**
 * Where a pool draft's words came from; assigning it keeps that true (the assisting session's draft stays the
 * assisting session's). The autopilot's draft (`pilot`) is the least human of them (D111).
 */
export const ORIGINS = ['typed', 'pool', 'memo', 'assistant', 'pilot'];

const newId = (now) => `${now.toString(36)}-${crypto.randomBytes(5).toString('hex')}`;
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const label = (v) => (typeof v === 'string' && v ? v.slice(0, 80) : null);
const isScope = (scope) => scope === '*' || isSafeId(scope);

// ── what a journal may give back ────────────────────────────────────────────────────────────────
// Anything can be in a file. A record comes back as the fields this module writes, each of its own
// type, or not at all; whatever it says about itself, it is from disk.
function memoFrom(m, scope) {
  if (m === null || typeof m !== 'object' || !isSafeId(m.id) || typeof m.text !== 'string' || !m.text) return null;
  return { id: m.id, scope, text: m.text.slice(0, LIMITS.memoText), by: label(m.by), at: num(m.at), rev: Math.max(1, Math.trunc(num(m.rev, 1))), fromDisk: true };
}
function poolFrom(p) {
  if (p === null || typeof p !== 'object' || !isSafeId(p.id) || typeof p.text !== 'string' || !p.text) return null;
  return {
    id: p.id, text: p.text.slice(0, LIMITS.poolText), origin: ORIGINS.includes(p.origin) ? p.origin : 'typed', snippet: p.snippet === true,
    by: label(p.by), at: num(p.at), rev: Math.max(1, Math.trunc(num(p.rev, 1))), fromDisk: true,
  };
}
const copy = (x) => ({ ...x });

export class Notes {
  /**
   * Reads the journals and writes nothing until something changes.
   * @param {{state:import('./state.js').State, clock?:()=>number, readOnly?:boolean, kept?:Kept, ids?:string[]}} o kept:
   *   how the files are read and written, and which of them could not be read; ids: the sessions with a folder (the desk
   *   hands over its own of both)
   */
  constructor({ state, clock = Date.now, readOnly = false, kept = new Kept(readOnly ? { waitMs: 0 } : {}), ids = kept.sessionIds(state) }) {
    this.state = state;
    this.clock = clock;
    this.readOnly = readOnly;
    this.kept = kept;
    this.memoLists = new Map();          // scope → memos, oldest first
    this.poolList = [];
    // A list with entries of which none is one of these is not a list the tower wrote: unread, not empty. One that holds
    // words that are not taken, in an entry or past the most that are kept, is unread in part.
    const listOf = (scope, name, from, most) => (kept.read(this.file(scope, name), {
      shape: (v) => Array.isArray(v) && (v.length === 0 || v.some(from)),
      whole: (v) => v.length <= most && v.every((x) => keepsWords(x, from(x))),
    }) ?? []).map(from).filter(Boolean).slice(-most);
    for (const id of ids) {
      const list = listOf(id, 'notes', (m) => memoFrom(m, id), LIMITS.memosPerSession);
      if (list.length) this.memoLists.set(id, list);
    }
    const global = listOf('*', 'notes', (m) => memoFrom(m, '*'), LIMITS.memosGlobal);
    if (global.length) this.memoLists.set('*', global);
    this.poolList = listOf('*', 'pool', poolFrom, LIMITS.pool);
  }

  /** The journal of a scope: a session's own, or at the top of the state directory for '*'. */
  file(scope, name) { return path.join(scope === '*' ? this.state.home : this.state.sessionDir(scope), `${name}.json`); }

  assertWritable() { if (this.readOnly) throw new ReadOnlyError('this desk is read-only'); }

  /**
   * Replaces a list with `next` and journals it. Not journalled means not kept: the human must not be
   * shown a memo that a restart would lose, so on a failed write the list is put back and the error thrown.
   */
  commit(get, set, next, write) {
    const before = get();
    set(next);
    try { write(next); } catch (err) { set(before); throw err; }
  }

  // ── memos ─────────────────────────────────────────────────────────────────────────────────────
  memos(scope) { return (this.memoLists.get(scope) ?? []).map(copy); }

  writeMemos(scope, list) {
    this.kept.write(this.file(scope, 'notes'), this.clock(), () => { if (scope === '*') this.state.writeHome('notes', list); else this.state.write(scope, 'notes', list); });
  }

  commitMemos(scope, next) {
    this.commit(() => this.memoLists.get(scope), (list) => { if (list?.length) this.memoLists.set(scope, list); else this.memoLists.delete(scope); }, next, (list) => this.writeMemos(scope, list));
  }

  static text(text, max, tooLong) {
    if (typeof text !== 'string' || !text.trim()) throw new DeskError('empty', 'the text is empty');
    if (text.length > max) throw new DeskError(tooLong, `the text is longer than ${max} characters`, { limit: max });
    return text;
  }

  /** @param {string} scope a session id, or '*' for every session */
  add(scope, text, { by = null } = {}) {
    this.assertWritable();
    if (!isScope(scope)) throw new DeskError('bad_scope', 'a memo belongs to a session or to every session ("*")');
    Notes.text(text, LIMITS.memoText, 'memo_too_long');
    const list = this.memoLists.get(scope) ?? [];
    const max = scope === '*' ? LIMITS.memosGlobal : LIMITS.memosPerSession;
    if (list.length >= max) throw new DeskError('memo_limit', `${max} memos are already kept here`);
    const now = this.clock();
    const memo = { id: newId(now), scope, text, by: label(by), at: now, rev: 1 };
    this.commitMemos(scope, [...list, memo]);
    return copy(memo);
  }

  find(scope, mid) {
    const memo = (this.memoLists.get(scope) ?? []).find((m) => m.id === mid);
    if (!memo) throw new DeskError('unknown', 'no such memo');
    return memo;
  }

  /** The human acts on what they saw: the revision they name must be the memo's or the draft's (no_rev when they name none). */
  static checkRev(item, rev) {
    if (rev === undefined || rev === null) throw new DeskError('no_rev', 'say which revision of it you saw (rev)');
    if (rev !== item.rev) throw new DeskError('stale', 'it was changed since you saw it', { item: copy(item) });
  }

  edit(scope, mid, { text, rev, by = null } = {}) {
    this.assertWritable();
    const memo = this.find(scope, mid);
    Notes.checkRev(memo, rev);
    const next = { ...memo, text: text === undefined ? memo.text : Notes.text(text, LIMITS.memoText, 'memo_too_long'), by: label(by), at: this.clock(), rev: memo.rev + 1 };
    delete next.fromDisk;
    this.commitMemos(scope, this.memoLists.get(scope).map((m) => (m.id === mid ? next : m)));
    return copy(next);
  }

  /** @param {{rev?:number}} [o] a revision, when given, must be the memo's (the route always gives one) */
  drop(scope, mid, { rev } = {}) {
    this.assertWritable();
    const memo = this.find(scope, mid);
    if (rev !== undefined) Notes.checkRev(memo, rev);
    this.commitMemos(scope, this.memoLists.get(scope).filter((m) => m.id !== mid));
    return true;
  }

  // ── the pool ──────────────────────────────────────────────────────────────────────────────────
  pool() { return this.poolList.map(copy); }

  commitPool(next) {
    this.commit(() => this.poolList, (list) => { this.poolList = list; }, next, (list) => this.kept.write(this.file('*', 'pool'), this.clock(), () => this.state.writeHome('pool', list)));
  }

  poolAdd(text, { origin = 'typed', snippet = false, by = null } = {}) {
    this.assertWritable();
    if (!ORIGINS.includes(origin)) throw new DeskError('bad_origin', `origin must be one of ${ORIGINS.join(', ')}`);
    Notes.text(text, LIMITS.poolText, 'too_long');
    if (this.poolList.length >= LIMITS.pool) throw new DeskError('pool_limit', `${LIMITS.pool} drafts are already in the pool`);
    const now = this.clock();
    const p = { id: newId(now), text, origin, snippet: snippet === true, by: label(by), at: now, rev: 1 };
    this.commitPool([...this.poolList, p]);
    return copy(p);
  }

  poolFind(pid) {
    const p = this.poolList.find((x) => x.id === pid);
    if (!p) throw new DeskError('unknown', 'no such draft');
    return p;
  }

  poolEdit(pid, { text, snippet, rev, by = null } = {}) {
    this.assertWritable();
    const p = this.poolFind(pid);
    Notes.checkRev(p, rev);
    const next = { ...p, text: text === undefined ? p.text : Notes.text(text, LIMITS.poolText, 'too_long'), snippet: typeof snippet === 'boolean' ? snippet : p.snippet, by: label(by), at: this.clock(), rev: p.rev + 1 };
    delete next.fromDisk;
    this.commitPool(this.poolList.map((x) => (x.id === pid ? next : x)));
    return copy(next);
  }

  poolDrop(pid, { rev } = {}) {
    this.assertWritable();
    const p = this.poolFind(pid);
    if (rev !== undefined) Notes.checkRev(p, rev);
    this.commitPool(this.poolList.filter((x) => x.id !== pid));
    return true;
  }
}
