// The decision-free skeleton of the briefing: per account, which sessions are done, which are at work and which wait on
// the human — chosen without a model, from the overview's rows alone. Done is only what carries an observed mark (the
// evidence says `verified`); a session's own report that it is done is not done (P4). The skeleton makes no words:
// planWords in web/js/words.js says them. It stands from AP 0 on, and it is the floor that remains when model calls
// stop.
//
// A row is named as src/store/index.js summary names its fields: id, label, status ({state, reason, since}), evidence
// (its state), unread, and partition, the id of the account the row is in. A row whose partition is no string is in no
// account.
//
// Pure: no input or output, no clock, nothing loaded. `now` is the caller's.

/** The three columns of an account's skeleton, in the order a screen shows them. */
export const PLAN_BUCKETS = Object.freeze(['done', 'working', 'waiting']);
/** The reasons of an idle session that is done when its evidence is verified: the human reviewed it, or it ran headless
 * to its end. */
export const DONE_IDLE = Object.freeze(['reviewed', 'headless_done']);
/** The reasons of a session whose turn is the human's that is done when its evidence is verified: its turn ended as a
 * turn ends. One interrupted, stopped by a usage limit, left after a limit lifted or ended by an API error is not. */
export const DONE_TURN = Object.freeze(['turn_done']);

/**
 * Where a row goes in its account's skeleton.
 * @param {object} row a row of the overview
 * @returns {'done'|'working'|'waiting'|'resting'|null} null for a state the skeleton does not place
 */
function bucketOf(row) {
  const state = row.status?.state;
  const reason = row.status?.reason;
  if (row.evidence === 'verified' && ((state === 'your_turn' && DONE_TURN.includes(reason)) || (state === 'idle' && DONE_IDLE.includes(reason)))) return 'done';
  if (state === 'working') return 'working';
  if (state === 'needs_you' || state === 'your_turn') return 'waiting';
  if (state === 'idle') return 'resting';
  return null;
}

/**
 * The skeleton of every account that has a row, keyed by the account's id in the order its first row comes; inside an
 * account each column keeps the rows' order. Done: verified evidence on a session whose turn is the human's because it
 * ended (DONE_TURN), or that rests reviewed or after a headless run to its end — a verified session parked long at rest
 * is only counted resting. Waiting: a session that needs the human (`why: 'needs_you'`) or whose turn is the human's
 * without a mark or for another reason (`why: 'your_turn'`), each with its status's reason. Any other idle session is
 * counted resting.
 * @param {object[]} rows the overview's rows
 * @param {{now:number}} o now: when the skeleton is made — the caller's clock
 * @returns {Record<string, {at:number, done:{id:string, label:string, mark:{kind:'verified'}, unread:boolean}[],
 *   working:{id:string, label:string}[],
 *   waiting:{id:string, label:string, why:'needs_you'|'your_turn', reason:string}[], resting:number}>}
 */
export function planOf(rows, { now } = {}) {
  if (!Number.isFinite(now)) throw new TypeError('planOf needs now: the time is the caller\'s to give');
  const parts = new Map();
  for (const row of rows) {
    if (typeof row?.partition !== 'string') continue;
    let part = parts.get(row.partition);
    if (!part) parts.set(row.partition, (part = { at: now, done: [], working: [], waiting: [], resting: 0 }));
    const bucket = bucketOf(row);
    if (bucket === null) continue;
    if (bucket === 'done') part.done.push({ id: row.id, label: row.label, mark: { kind: 'verified' }, unread: row.unread === true });
    else if (bucket === 'working') part.working.push({ id: row.id, label: row.label });
    else if (bucket === 'waiting') part.waiting.push({ id: row.id, label: row.label, why: row.status.state, reason: row.status.reason });
    else part.resting += 1;
  }
  // fromEntries makes each account its own property, whatever its id: a key never reaches a prototype.
  return Object.fromEntries(parts);
}

/**
 * The four numbers of an account's skeleton; all zero for an account with no row (no part).
 * @param {ReturnType<typeof planOf>[string]|null|undefined} part
 * @returns {{done:number, working:number, waiting:number, resting:number}}
 */
export function planCounts(part) {
  const n = (list) => (Array.isArray(list) ? list.length : 0);
  return { done: n(part?.done), working: n(part?.working), waiting: n(part?.waiting), resting: Number.isFinite(part?.resting) ? part.resting : 0 };
}
