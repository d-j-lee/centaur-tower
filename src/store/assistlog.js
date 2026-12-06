// What the assisting session answered, and when it ran (D43). Answers are kept per scope — a session's in
// <home>/assist/session-<id>.jsonl, the fleet's in fleet.jsonl, so no session id can name the fleet's — masked, the last
// KEPT of each, owner-only. When runs started, for the hourly cap that the tower and `centaur brief` share, is in
// <home>/assist/runs.json; one that cannot be read stops runs (the cap fails closed). One run at a time per state
// directory, across processes: <home>/assist/run.lock, created exclusively and naming its holder as the index names a
// process — pid, start and pid namespace — so a reused pid is told from its holder, and a holder in another pid
// namespace is never taken for gone. None of it is authority: nothing here is read as a human's word, and no index,
// status, evidence or signal reads it (I1).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readOwnFile, appendOwnFile, decodeText, isSafeId } from './state.js';
import { pidAlive, procStartOf as startOfPid, pidNamespace as namespaceHere } from './index.js';

/** Answers kept per scope. */
export const KEPT = 20;
const HOUR_MS = 3_600_000;
/** runs.json never holds more than this many times, whatever the cap is set to. */
const RUNS_KEPT = 120;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
/** A lock file that cannot be read is taken for one being written for this long, then for one left half-written. */
const UNREAD_LOCK_MS = 5000;

/** The scope of the fleet's answers, and of a session's: kept apart, whatever the session's id is. */
export const FLEET = 'fleet';
export const sessionScope = (id) => `session:${id}`;
const fileOf = (scope) => {
  if (scope === FLEET) return 'fleet.jsonl';
  const id = typeof scope === 'string' && scope.startsWith('session:') ? scope.slice('session:'.length) : null;
  if (id !== null && isSafeId(id)) return `session-${id}.jsonl`;
  throw new Error(`invalid scope for the assisting session's log: ${JSON.stringify(scope)}`);
};

/** The locks this process holds, by token: a lock file with this pid and another token was left by an earlier process. */
const HELD = new Set();

const coded = (message, code, more = {}) => Object.assign(new Error(message), { code, ...more });
const unreadable = (file, why) => coded(`the times of this hour's runs of the assisting session cannot be read from ${file}${why ? ` (${why})` : ''}: fix or remove that file`, 'assist_unreadable', { file });
const busy = () => coded('the assisting session is already running from this state directory', 'assist_busy');
/** Held from another pid namespace: a refusal of its own, for a lock that never lets go by itself when its holder died there. */
const busyElsewhere = (file) => coded(`the run lock ${file} was taken in another pid namespace (a container, or the host), where this process cannot tell whether its holder still runs: if no assisting session runs there, delete that file`, 'assist_lock_elsewhere', { file });

/**
 * This process as a run lock or a run's pid file names its owner: its pid, its start as the kernel tells it, and its
 * pid namespace (both null where there is no /proc).
 * @param {{procStartOf?:(pid:number)=>string|null, pidNamespace?:()=>string|null}} [o]
 */
export function ownerHere({ procStartOf = startOfPid, pidNamespace = namespaceHere } = {}) {
  const start = procStartOf(process.pid);
  return { pid: process.pid, procStart: start == null ? null : String(start), pidNamespace: pidNamespace() ?? null };
}

/**
 * Whether the process a lock or a pid file names is still there, judged as the index judges a registry entry:
 * 'foreign' when it was recorded in another pid namespace — one this process cannot look into, whatever its pid does
 * here (a record from where there is no /proc, seen from where there is, is one too) — then 'gone' when no process has
 * its pid, 'reused' when one does but started at another time, else 'alive'. A record without a namespace (written
 * before they were) or without a start, or a start that cannot be read here, leaves the pid alone to decide.
 * @param {{pid:number, procStart?:string|null, pidNamespace?:string|null}} rec
 * @param {{isAlive:(pid:number)=>boolean, procStartOf:(pid:number)=>string|null, pidNamespace:()=>string|null}} o
 * @returns {'alive'|'gone'|'reused'|'foreign'}
 */
export function judgeOwner(rec, { isAlive, procStartOf, pidNamespace }) {
  if (Object.hasOwn(rec, 'pidNamespace')) {
    const there = typeof rec.pidNamespace === 'string' ? rec.pidNamespace : null;
    if (there !== (pidNamespace() ?? null)) return 'foreign';
  }
  if (!isAlive(rec.pid)) return 'gone';
  if (typeof rec.procStart === 'string') {
    const now = procStartOf(rec.pid);
    if (now != null && String(now) !== rec.procStart) return 'reused';
  }
  return 'alive';
}

export class AssistLog {
  /**
   * @param {string} home the state directory
   * @param {{isAlive?:(pid:number)=>boolean, procStartOf?:(pid:number)=>string|null, pidNamespace?:()=>string|null}} [o]
   *   how the holder of the run lock is judged (judgeOwner): the index's own by default
   */
  constructor(home, { isAlive = pidAlive, procStartOf = startOfPid, pidNamespace = namespaceHere } = {}) {
    this.home = home;
    this.judge = { isAlive, procStartOf, pidNamespace };
  }

  dir() { return path.join(this.home, 'assist'); }
  /** @param {string} scope FLEET or sessionScope(id) */
  file(scope) { return path.join(this.dir(), fileOf(scope)); }
  runsFile() { return path.join(this.dir(), 'runs.json'); }
  lockFile() { return path.join(this.dir(), 'run.lock'); }
  ensureDir() { fs.mkdirSync(this.dir(), { recursive: true, mode: DIR_MODE }); }

  /** The last KEPT answers of a scope, oldest first. A torn or foreign line is skipped. */
  list(scope) {
    let bytes = null;
    try { bytes = readOwnFile(this.file(scope)); } catch { return []; }
    if (!bytes) return [];
    const out = [];
    for (const line of decodeText(bytes).split('\n')) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); if (r && typeof r === 'object' && typeof r.runId === 'string') out.push(r); } catch { /* torn */ }
    }
    return out.slice(-KEPT);
  }

  /** Adds an answer; once the file holds more than KEPT, it is written again with the last KEPT. */
  append(scope, record) {
    this.ensureDir();
    const file = this.file(scope);
    appendOwnFile(file, `${JSON.stringify(record)}\n`);
    const all = this.list(scope);
    let lines = 0;
    try { lines = decodeText(readOwnFile(file) ?? Buffer.alloc(0)).split('\n').filter((l) => l.trim()).length; } catch { lines = 0; }
    if (lines > KEPT) writeOwn(file, all.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }

  /**
   * When runs started within the hour before `now`. No runs.json counts none; one that cannot be read, is not a
   * regular file, or does not hold a list of times throws (code 'assist_unreadable', naming the file): the cap is not
   * taken to be unspent when its count is unknown.
   */
  runsSince(now) {
    const file = this.runsFile();
    let bytes;
    try { bytes = readOwnFile(file); } catch (err) { throw unreadable(file, err?.code || err?.message); }
    if (bytes === null) return [];
    let data;
    try { data = JSON.parse(decodeText(bytes)); } catch { throw unreadable(file, 'not JSON'); }
    if (!data || typeof data !== 'object' || !Array.isArray(data.runs)) throw unreadable(file, 'no list of runs');
    const runs = data.runs.filter((t) => typeof t === 'number' && Number.isFinite(t));
    return runs.filter((t) => t > now - HOUR_MS && t <= now + 60_000);
  }

  /** Counts a run against the hourly cap: a run counts once it starts, whatever it cost and however it ended. */
  noteRun(now) {
    this.ensureDir();
    const runs = [...this.runsSince(now), now].slice(-RUNS_KEPT);
    writeOwn(this.runsFile(), JSON.stringify({ runs }));
  }

  /**
   * Takes the run lock of this state directory: one run at a time, whichever process starts it (the tower, `centaur
   * brief`). The file is created exclusively and names its holder (ownerHere); it is stale when that process is gone,
   * when its pid now belongs to a process that started at another time, or when it names this process but a lock this
   * process does not hold (an earlier process that had the pid). A stale lock is moved aside and taken. Held: throws
   * code 'assist_busy' — or 'assist_lock_elsewhere', with `file`, when the holder is in another pid namespace and cannot
   * be judged from here.
   * @param {number} now when, for the record
   * @returns {{release:()=>void}} lets go once; letting go again, or after the file was taken from it, does nothing
   */
  lock(now) {
    this.ensureDir();
    const file = this.lockFile();
    const me = ownerHere(this.judge);
    for (let tries = 0; tries < 4; tries += 1) {
      const token = crypto.randomBytes(8).toString('hex');
      try {
        fs.writeFileSync(file, JSON.stringify({ ...me, token, at: now }), { mode: FILE_MODE, flag: 'wx' });
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        const seen = this.lockHolder(file);
        if (seen.why === 'foreign') throw busyElsewhere(file);
        if (!seen.stale) throw busy();
        clearStale(file, seen.token);
        continue;
      }
      HELD.add(token);
      let done = false;
      return {
        release: () => {
          if (done) return;
          done = true;
          HELD.delete(token);
          try { if (readLock(file)?.token === token) fs.rmSync(file, { force: true }); } catch { /* gone already */ }
        },
      };
    }
    throw busy();
  }

  /**
   * Who holds the lock file, and whether it is stale. Reads only. why: 'none' (no lock) · 'unread' (being written, or
   * left half-written: stale once older than a few seconds) · 'mine' (this process holds it) · 'earlier' (this pid, a
   * lock this process does not hold) · or how judgeOwner judged its holder ('alive', 'gone', 'reused', 'foreign').
   * @returns {{stale:boolean, token:string|null, why:string, pid:number|null}}
   */
  lockHolder(file = this.lockFile()) {
    let lock;
    try { lock = readLock(file); } catch {
      lock = undefined;
    }
    if (lock === null) return { stale: true, token: null, why: 'none', pid: null };
    if (!lock || !Number.isInteger(lock.pid) || lock.pid <= 0 || typeof lock.token !== 'string') {
      // Being written right now, or left half-written: only the latter for long.
      let age = 0;
      try { age = Date.now() - fs.lstatSync(file).mtimeMs; } catch { return { stale: true, token: null, why: 'none', pid: null }; }
      return { stale: age > UNREAD_LOCK_MS, token: typeof lock?.token === 'string' ? lock.token : null, why: 'unread', pid: null };
    }
    const held = { token: lock.token, pid: lock.pid };
    const why = judgeOwner(lock, this.judge);
    if (why === 'foreign') return { ...held, stale: false, why };
    if (lock.pid === process.pid) return HELD.has(lock.token) ? { ...held, stale: false, why: 'mine' } : { ...held, stale: true, why: 'earlier' };
    return { ...held, stale: why !== 'alive', why };
  }
}

/** The lock file's content: null when there is none; undefined when it does not hold a lock. Throws when unreadable. */
function readLock(file) {
  const bytes = readOwnFile(file);
  if (bytes === null) return null;
  try { const v = JSON.parse(decodeText(bytes)); return v && typeof v === 'object' ? v : undefined; } catch { return undefined; }
}

/**
 * Moves a stale lock aside and removes it. Should another process have taken the lock between the look and the move,
 * what was moved is not the stale one: it goes back, unless the name was taken again meanwhile.
 */
function clearStale(file, token) {
  const aside = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.stale`;
  try { fs.renameSync(file, aside); } catch (err) { if (err.code === 'ENOENT') return; throw err; }
  let moved;
  try { moved = readLock(aside); } catch { moved = undefined; }
  if (token !== null && moved?.token !== token) {
    try { fs.linkSync(aside, file); } catch { /* taken again: the newer one stands */ }
  }
  try { fs.rmSync(aside, { force: true }); } catch { /* left for the next look */ }
}

/** Writes a whole file for the owner alone, through a temporary file and a rename: a reader never sees half of it. */
function writeOwn(file, text) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: FILE_MODE, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to undo */ }
    throw err;
  }
}
