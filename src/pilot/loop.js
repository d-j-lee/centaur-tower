// The autopilot's watch. At the index's beat (LOOP_MS, the second the index scans by) it takes a new look at the fleet —
// the overview's rows as a point reads them, and the desk's waiting requests, holds and watching (viewOf) — sets it
// beside the look before (src/core/pilot/triggers.js pointsOf), removes the points it already counted (by their
// dedupKey, the last SEEN_KEYS of them) and counts the rest in their account's points.json: the account, the kind, the
// time and, for a hold, the guard that held it (S38). No session id and no text is counted (rule 7). It calls no model
// and puts nothing into a session: it looks, removes repeats and counts.
//
// The tower makes it always and it reads the policy at every beat, for the policy changes while the tower runs: made
// only while the autopilot is on, it would count nothing turned on until the tower started again. While the autopilot
// does not stand that read is all a beat does — no overview is made, and the look before is forgotten, so turning it on
// again starts from a first look and counts nothing that changed meanwhile in a burst.
//
// It loads src/core alone; the index, the desks and the policy come in as arguments. The tower (src/cli/tower.js) makes
// it and hands it to createTower, so no route imports src/pilot.
import { standing } from '../core/pilot/status.js';
import { viewRowOf, pointsOf } from '../core/pilot/triggers.js';

/** How often the watch looks: the index's own beat. */
export const LOOP_MS = 1000;
/** How long a look keeps the overview it made, without a change the index told: then it is made again. */
export const REMAKE_MS = 5000;
/** How many points counted last the watch remembers by their dedupKey, so that none of them is counted again. */
export const SEEN_KEYS = 1024;

/**
 * A look at the fleet as decision points read it (src/core/pilot/triggers.js View): the overview's rows through
 * viewRowOf; the desk's waiting requests by their id, session, kind (a gate request has none: 'gate') and time; the held
 * directives of each session in an account by their id, session, the guard that held them and when; whether the human
 * watches and when they last did; the accounts; and how many directions each saved. No title, no text of a request or
 * of a directive.
 * @param {{overview:{sessions?:object[]}, desk:{overviewApprovals:() => object[], listDirectives:(id:string) => object[],
 *   watching:() => boolean, watchingAt:number}, partitions:string[], stamps:Record<string, number>, at:number}} o
 *   partitions: the accounts' ids; stamps: how many directions each account saved in this run (PilotDesk#directionStamps)
 * @returns {import('../core/pilot/triggers.js').View}
 */
export function viewOf({ overview, desk, partitions, stamps, at }) {
  const rows = (Array.isArray(overview?.sessions) ? overview.sessions : []).map(viewRowOf);
  const approvals = desk.overviewApprovals().map((a) => ({ id: a.id, sessionId: a.sessionId, kind: a.kind ?? 'gate', requestedAt: a.requestedAt }));
  const held = [];
  for (const r of rows) {
    if (typeof r.partition !== 'string') continue;
    for (const d of desk.listDirectives(r.id)) {
      if (d.status === 'held') held.push({ sessionId: r.id, id: d.id, why: d.heldWhy ?? null, at: d.heldAt ?? null });
    }
  }
  return { at, partitions, rows, approvals, held, watching: desk.watching(), watchedAt: Number(desk.watchingAt) || 0, directions: stamps };
}

/**
 * The watch, made once for the tower's run. It hears the index's 'change' from the moment it is made.
 * @param {{index:import('node:events').EventEmitter & {overview:() => object}, desk:object,
 *   pilot:{partitions:() => {id:string}[], directionStamps:() => Record<string, number>, countPoint:(id:string, kind:string, at:number, why?:string|null) => void},
 *   policy:() => object|null, clock?:() => number, everyMs?:number, remakeMs?:number}} o
 *   index: the tower's index (src/store/index.js); desk: its desk (src/store/desk.js); pilot: the autopilot's desk
 *   (src/store/pilotdesk.js), which counts; policy: the policy in force, read at every beat (one that throws is off)
 * @returns {{start:() => void, stop:() => void, tick:() => import('../core/pilot/triggers.js').Point[],
 *   on:(event:'point', fn:(point:import('../core/pilot/triggers.js').Point) => void) => () => void,
 *   view:() => import('../core/pilot/triggers.js').View|null}}
 *   start: looks every everyMs on a timer that holds no process open; stop: ends the timer and the hearing of the index,
 *   and may be called before start or again. tick: one look, the points it counted. on('point'): hears each point counted,
 *   whole (its session too), and gives back what stops it. view: the last look, null while the autopilot does not stand.
 */
export function createLoop({ index, desk, pilot, policy, clock = Date.now, everyMs = LOOP_MS, remakeMs = REMAKE_MS }) {
  let prev = null;                // the last look
  let made = null;                // the overview it was made of
  let madeAt = -Infinity;
  let changed = true;
  let timer = null;
  let hearing = false;
  const seen = new Set();         // the dedupKeys of the points counted last, oldest first
  const listeners = new Set();
  const onChange = () => { changed = true; };
  const hear = () => { if (!hearing) { index.on('change', onChange); hearing = true; } };
  hear();

  function tick() {
    let config = null;
    try { config = policy(); } catch { config = null; }
    if (!standing(config)) {
      prev = null;
      made = null;
      return [];
    }
    const now = clock();
    if (made === null || changed || now - madeAt >= remakeMs || now < madeAt) {
      made = index.overview();
      madeAt = now;
      changed = false;
    }
    const next = viewOf({ overview: made, desk, partitions: pilot.partitions().map((p) => p.id), stamps: pilot.directionStamps(), at: now });
    const before = prev;
    prev = next;
    if (before === null) return [];
    const counted = [];
    for (const point of pointsOf(before, next)) {
      if (seen.has(point.dedupKey)) continue;
      seen.add(point.dedupKey);
      if (seen.size > SEEN_KEYS) seen.delete(seen.values().next().value);
      // The guard that held a hold is the later look's: the hold whose id and time the point refers to.
      const why = point.kind === 'held' ? (next.held.find((h) => `${h.id}:${h.at}` === point.ref)?.why ?? null) : null;
      pilot.countPoint(point.partition, point.kind, point.at, why);
      counted.push(point);
      for (const fn of [...listeners]) {
        try { fn(point); } catch { /* a listener's failure is its own: the count stands */ }
      }
    }
    return counted;
  }

  return {
    start() {
      hear();
      if (timer) return;
      // A look that fails is looked at again at the next beat: the watch never takes the tower down.
      timer = setInterval(() => { try { tick(); } catch { /* the next beat looks again */ } }, everyMs);
      timer.unref?.();
    },
    stop() {
      if (timer) { clearInterval(timer); timer = null; }
      if (hearing) { index.off('change', onChange); hearing = false; }
    },
    tick,
    on(event, fn) {
      if (event !== 'point' || typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    view: () => prev,
  };
}
