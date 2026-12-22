// The autopilot's watch. At the index's beat (LOOP_MS, the second the index scans by) it takes a new look at the fleet —
// the overview's rows as a point reads them, and the desk's waiting requests, holds and watching (viewOf) — sets it
// beside the look before (src/core/pilot/triggers.js pointsOf), removes the points it already counted (by their
// dedupKey, the last SEEN_KEYS of them) and counts the rest in their account's points.json: the account, the kind, the
// time and, for a hold, the guard that held it (S38). No session id and no text is counted (rule 7). It calls no model
// and puts nothing into a session: it looks, removes repeats and counts.
//
// A look that fails, or a point whose count fails, is said in the tower's log — the first of a run of failures, one line
// with the error's message and nothing of a session — so a watch that stopped counting is not taken for a quiet week.
// It is said again only after a look that went well, or a beat that found the autopilot off. A point whose count failed
// is not taken as counted; the others of its look are counted all the same.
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
/**
 * How many points the watch remembers by their dedupKey, so that none of them is counted again: the points counted
 * last, a point raised again being as new as one counted now — a session that keeps flapping stays remembered.
 */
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
 * @param {{index:{overview:() => object, on:(event:string, fn:Function) => void, off:(event:string, fn:Function) => void},
 *   desk:object, pilot:{partitions:() => {id:string}[], directionStamps:() => Record<string, number>,
 *   countPoint:(id:string, kind:string, at:number, why?:string|null) => void}, policy:() => object|null,
 *   clock?:() => number, everyMs?:number, remakeMs?:number, log?:(...parts:any[]) => void}} o
 *   index: the tower's index (src/store/index.js), whose 'change' it hears; desk: its desk (src/store/desk.js); pilot:
 *   the autopilot's desk (src/store/pilotdesk.js), which counts; policy: the policy in force, read at every beat (one
 *   that throws is off); log: where the first failure of a run is said (the tower's log)
 * @returns {{start:() => void, stop:() => void, tick:() => import('../core/pilot/triggers.js').Point[],
 *   on:(event:'point', fn:(point:import('../core/pilot/triggers.js').Point) => void) => () => void,
 *   view:() => import('../core/pilot/triggers.js').View|null}}
 *   start: looks every everyMs on a timer that holds no process open; stop: ends the timer and the hearing of the index,
 *   and may be called before start or again. tick: one look, the points it counted; it never throws — a failure is
 *   logged. on('point'): hears each point counted, whole (its session too), and gives back what stops it; a listener
 *   that throws stops no count. view: the last look, null while the autopilot does not stand.
 */
export function createLoop({ index, desk, pilot, policy, clock = Date.now, everyMs = LOOP_MS, remakeMs = REMAKE_MS, log = () => {} }) {
  let prev = null;                // the last look
  let made = null;                // the overview it was made of
  let madeAt = -Infinity;
  let changed = true;
  let timer = null;
  let hearing = false;
  const seen = new Set();         // the dedupKeys remembered, the least recent first
  const listeners = new Set();
  let failing = false;            // a failure was said, and no look has gone well since
  const onChange = () => { changed = true; };
  const hear = () => { if (!hearing) { index.on('change', onChange); hearing = true; } };
  hear();
  /** Says the first failure of a run in the log: one line, the error's message (never a session or a text, rule 7). */
  const failed = (err) => {
    if (!failing) log('[centaur] the autopilot\'s watch failed — decision points are not counted until it looks again without failing:', err?.message ?? String(err));
    failing = true;
  };
  /** Remembers a key as the most recent, the least recent forgotten past SEEN_KEYS. */
  const remember = (key) => {
    seen.delete(key);
    seen.add(key);
    if (seen.size > SEEN_KEYS) seen.delete(seen.values().next().value);
  };

  function tick() {
    let config = null;
    try { config = policy(); } catch { config = null; }
    if (!standing(config)) {
      prev = null;
      made = null;
      failing = false;            // a run of failures ends here: a failure once it is on again is said again
      return [];
    }
    let next;
    let points;
    try {
      const now = clock();
      if (made === null || changed || now - madeAt >= remakeMs || now < madeAt) {
        made = index.overview();
        madeAt = now;
        changed = false;
      }
      next = viewOf({ overview: made, desk, partitions: pilot.partitions().map((p) => p.id), stamps: pilot.directionStamps(), at: now });
      points = prev === null ? [] : pointsOf(prev, next);
    } catch (err) {
      failed(err);                // the look before stays: the next beat looks again from it
      return [];
    }
    prev = next;
    const counted = [];
    let well = true;
    for (const point of points) {
      if (seen.has(point.dedupKey)) { remember(point.dedupKey); continue; }
      // The guard that held a hold is the later look's: the hold whose id and time the point refers to.
      const why = point.kind === 'held' ? (next.held.find((h) => `${h.id}:${h.at}` === point.ref)?.why ?? null) : null;
      try {
        pilot.countPoint(point.partition, point.kind, point.at, why);
      } catch (err) {
        well = false;
        failed(err);              // not taken as counted: raised again, it counts
        continue;
      }
      remember(point.dedupKey);
      counted.push(point);
      for (const fn of [...listeners]) {
        try { fn(point); } catch { /* a listener's failure is its own: the count stands */ }
      }
    }
    if (well) failing = false;
    return counted;
  }

  return {
    start() {
      hear();
      if (timer) return;
      // tick() logs its own failures and never throws; this guard is for the log itself: the watch never takes the
      // tower down.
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
