// The mark of a running tower that did not answer in time (D_NEW_unanswered, D85 → 보충): <state>/tower-unanswered.json,
// {at, pid, port, host, nonce, cause}. A hook writes it after waiting out a request to a tower whose heartbeat is fresh —
// an approval or an answer request's 4 s ('approval'), or the 1.5 s control check a second time within PAIR_MS
// ('control'; the first is only a note, cause 'once') — and for SKIP_MS the hooks that follow, in any process, skip asking
// the tower it names: no stop check, no directives, and a call a gate rule matched asks in the terminal at once when the
// mark came from an approval. The tower shows a mark that names it for SHOWN_MS (/api/health hooks.unanswered) and prints
// a line when it first sees one.
//
// Anything local can write this file (D16). So a hook reads only the time, the cause and the tower it names, ignores a
// time in the future, another tower and a mark past SKIP_MS, and never reads an end time or anything else in it. All a mark
// can do is make hooks act as they already do when the tower cannot be reached — no stop, no directives, the terminal
// asks — which a process able to write here could already bring about by deleting tower.json (D17). It never makes a call
// pass, and it is never an instruction or an approval (rule 5, D6, D7).
//
// Pure over a State (src/store/state.js): readHome and writeHome do the reading and the atomic writing, the State's clock
// the time.
const NAME = 'tower-unanswered';
/** How long hooks skip a marked tower. */
export const SKIP_MS = 15_000;
/** Within how long a second control timeout makes a mark of the first one's note. */
export const PAIR_MS = 10_000;
/** How long the tower shows a mark that names it. */
export const SHOWN_MS = 60 * 60_000;
const MARKS = new Set(['approval', 'control']);
const CAUSES = new Set([...MARKS, 'once']);

const num = (v) => (Number.isInteger(v) ? v : null);
const word = (v) => (typeof v === 'string' ? v : null);
/** A tower's identity as a record and a mark carry it: pid and port as whole numbers, host and nonce as strings, else null. */
const identity = (t) => ({ pid: num(t?.pid), port: num(t?.port), host: word(t?.host), nonce: word(t?.nonce) });

/**
 * The file as a hook reads it: its time, its cause and the tower it names, or null when it is not a mark of that shape.
 * @returns {{at:number, cause:'approval'|'control'|'once', pid:number|null, port:number|null, host:string|null, nonce:string|null}|null}
 */
export function readMark(state) {
  let m;
  try { m = state.readHome(NAME); } catch { return null; }
  if (m === null || typeof m !== 'object' || Array.isArray(m) || !Number.isFinite(m.at) || !CAUSES.has(m.cause)) return null;
  return { at: m.at, cause: m.cause, ...identity(m) };
}

/** Whether a mark names this tower (towerAlive's record): its pid, port, host and nonce, each as the record holds it. */
export function sameTower(mark, tower) {
  if (!mark || !tower) return false;
  const a = identity(mark);
  const b = identity(tower);
  return a.pid === b.pid && a.port === b.port && a.host === b.host && a.nonce === b.nonce;
}

/** The mark when it names `tower`, is not from the future and is younger than `within`; else null. */
function markOf(state, tower, now, within, causes) {
  const m = readMark(state);
  if (!m || !causes.has(m.cause) || !sameTower(m, tower) || m.at > now || now - m.at >= within) return null;
  return m;
}

/**
 * The mark the hooks honour now: one that names the running tower and is younger than SKIP_MS. A first note is none.
 * @returns {{at:number, cause:'approval'|'control'}|null}
 */
export function freshMark(state, tower, now = state.clock()) {
  const m = markOf(state, tower, now, SKIP_MS, MARKS);
  return m ? { at: m.at, cause: m.cause } : null;
}

/**
 * A request to `tower` ran out of its time: an approval or answer request's ('approval'), or a control check's ('control').
 * An approval's marks the tower now (raising a control mark); a control check's marks it only when a note of the first
 * one, for this tower, is younger than PAIR_MS, and otherwise leaves that note. A fresh mark is never lowered. Throws only
 * when the file cannot be written.
 * @param {'approval'|'control'} kind
 * @returns {'approval'|'control'|'once'|null} what was written, null when nothing was
 */
export function noteTimeout(state, tower, kind, now = state.clock()) {
  const write = (cause) => { state.writeHome(NAME, { at: now, ...identity(tower), cause }); return cause; };
  const held = freshMark(state, tower, now);
  if (kind === 'approval') return held?.cause === 'approval' ? null : write('approval');
  if (held) return null;
  return markOf(state, tower, now, PAIR_MS, new Set(['once'])) ? write('control') : write('once');
}

/**
 * The mark the tower shows of itself: one that names it — its own pid and port, which a hook copied from the record it
 * writes — and is younger than SHOWN_MS. Display only.
 * @param {{pid:number, port:number}} own
 * @returns {{at:number, cause:'approval'|'control'}|null}
 */
export function shownMark(state, own, now = state.clock()) {
  const m = readMark(state);
  if (!m || !MARKS.has(m.cause) || m.pid !== num(own?.pid) || m.port !== num(own?.port) || m.at > now || now - m.at >= SHOWN_MS) return null;
  return { at: m.at, cause: m.cause };
}
