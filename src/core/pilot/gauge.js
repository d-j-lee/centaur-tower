// The autopilot's gauge: what each level lets the pilot do on its own, kind by kind.
//
// A level is "what the pilot may do on its own", and it is enforced kind by kind: the table below (TABLE) gives one
// cell for each kind at each level. What a person holds is one level and the exceptions that put a kind or a session
// below it; there is no dial that raises one kind above the level. A rest is not a level: it says "call no model now"
// and leaves the level as it is. The highest level this version opens is OPEN_LEVEL, and AP 4 is locked: no path opens
// it, a person's included. Who holds a gauge, and what holds after a restart, is the desk's (D112).
//
// Pure: it imports nothing, does no input or output and reads no clock. `at` is the caller's.

/** The levels, AP 0 (Off) … AP 4 (Delegated). */
export const LEVELS = Object.freeze([0, 1, 2, 3, 4]);
/** AP 4: drawn locked, and opened by no path. */
export const LOCKED_LEVEL = 4;
/** The highest level this version opens; a version that opens a level raises it. */
export const OPEN_LEVEL = 0;
/** The kinds an action is enforced by, in the order of TABLE. */
export const KINDS = Object.freeze(['read', 'notify', 'draft', 'judge', 'restrict', 'steer', 'open', 'delegate', 'goal', 'raise', 'lower', 'allow']);
/** Each menu action's kind. Judging (the pilot's choice on a request) and allowing have no menu action. */
export const ACTION_KIND = Object.freeze({
  fleet: 'read', session: 'read', journal: 'read', direction: 'read',
  brief: 'notify', readback: 'notify', plan: 'notify',
  draft: 'draft', answer: 'draft',
  hold: 'restrict', halt: 'restrict', stop: 'restrict',
  note: 'steer', recheck: 'steer', wake: 'steer',
  open: 'open', codex: 'delegate', propose: 'goal', ask: 'raise', lower: 'lower',
});
/** What a cell of the table says: refused; in the journal only; a draft on the queue; one press away; done. */
export const CELLS = Object.freeze(['refuse', 'shadow', 'draft', 'ask', 'apply']);
/** Why an account rests. None of them is a level. */
export const REST_WHY = Object.freeze(['budget', 'limit', 'runtime', 'model', 'switch', 'talk']);
/** Why a level went down without a person asking: codes, which a screen says by an explicit map (`ap.down.*`). */
export const DOWN_WHY = Object.freeze(['rejects', 'unsafe', 'reverted', 'injection', 'partition', 'chain', 'restart']);

/** Who set a gauge. */
const SETTERS = Object.freeze(['human', 'pilot', 'tower']);
/** A gauge's `why`: a code, not words. */
const WHY_CODE = /^[a-z_]{1,40}$/;
/** A session id a gauge lowers: 1–128 characters. */
const SESSION_MAX = 128;

// The table, AP 0 … AP 4, without its options: refuse, shadow (in the journal only), draft (on the queue), ask (one
// press away), apply (done). Judging and allowing are refuse at every level, AP 4 included; judging's shadow at AP 1–3
// comes with the option (cellOf), never at AP 4. At AP 0 the pilot notifies nothing: what the tower's own
// deterministic briefing says is the tower's, not the pilot's.
const TABLE = Object.freeze({
  read: Object.freeze(['refuse', 'apply', 'apply', 'apply', 'apply']),
  notify: Object.freeze(['refuse', 'apply', 'apply', 'apply', 'apply']),
  draft: Object.freeze(['refuse', 'draft', 'draft', 'draft', 'draft']),
  judge: Object.freeze(['refuse', 'refuse', 'refuse', 'refuse', 'refuse']),
  restrict: Object.freeze(['refuse', 'draft', 'ask', 'apply', 'apply']),
  steer: Object.freeze(['refuse', 'draft', 'ask', 'apply', 'apply']),
  open: Object.freeze(['refuse', 'draft', 'ask', 'apply', 'apply']),
  delegate: Object.freeze(['refuse', 'draft', 'ask', 'ask', 'ask']),
  goal: Object.freeze(['refuse', 'draft', 'draft', 'draft', 'draft']),
  raise: Object.freeze(['refuse', 'apply', 'apply', 'apply', 'apply']),
  lower: Object.freeze(['refuse', 'apply', 'apply', 'apply', 'apply']),
  allow: Object.freeze(['refuse', 'refuse', 'refuse', 'refuse', 'refuse']),
});

/**
 * An account's gauge, as the desk holds it.
 * @typedef {{ level: 0|1|2|3|4, lower: Record<string, number>, sessions: Record<string, number>,
 *   rest: null | { why: string, until: number|null }, by: 'human'|'pilot'|'tower', at: number, why: string }} Gauge
 */

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** A level as a gauge holds it: one of LEVELS, and AP 0 for anything else. */
const levelOr0 = (v) => (LEVELS.includes(v) ? v : 0);
const keysOf = (v) => (isMap(v) ? Object.keys(v) : []);

/**
 * One cell of TABLE. Anything it does not know (a kind, a level outside 0–4 or not whole) is refused. Judging is a
 * shadow at AP 1–3 only with the shadow on (an option, off by default), and refused at AP 4. Waking is on no level's
 * menu until a version opens it: `action: 'wake'` is refused unless `wakeOpen`. Options given as null are none.
 * @param {string} kind one of KINDS @param {number} level one of LEVELS
 * @param {{action?:string|null, shadowOn?:boolean, wakeOpen?:boolean}|null} [o] shadowOn and wakeOpen count only when `true`
 * @returns {'refuse'|'shadow'|'draft'|'ask'|'apply'}
 */
export function cellOf(kind, level, o) {
  const { action = null, shadowOn = false, wakeOpen = false } = o ?? {};
  if (!KINDS.includes(kind) || !LEVELS.includes(level)) return 'refuse';
  if (action === 'wake' && wakeOpen !== true) return 'refuse';
  if (kind === 'judge' && shadowOn === true && level > 0 && level < LOCKED_LEVEL) return 'shadow';
  return TABLE[kind][level];
}

/**
 * The level that holds for a kind and a session: the smallest of the level, the kind's lowering and the session's.
 * A level that is not one of LEVELS counts as AP 0, and so does no gauge, and a gauge whose `lower` or `sessions` is
 * not a map — null or missing included: what checkGauge would refuse holds nothing above AP 0. Options given as null
 * are none.
 * @param {Gauge|any} gauge @param {{kind?:string|null, sessionId?:string|null}|null} [o] @returns {number}
 */
export function effectiveLevel(gauge, o) {
  const { kind = null, sessionId = null } = o ?? {};
  const lower = gauge?.lower;
  const sessions = gauge?.sessions;
  if (!isMap(lower) || !isMap(sessions)) return 0;
  let level = levelOr0(gauge?.level);
  if (kind !== null && Object.hasOwn(lower, kind)) level = Math.min(level, levelOr0(lower[kind]));
  if (sessionId !== null && Object.hasOwn(sessions, sessionId)) level = Math.min(level, levelOr0(sessions[sessionId]));
  return level;
}

/**
 * How many kinds and sessions are held below the level: the n of `· 낮춤 n` beside a level.
 * @param {Gauge|any} gauge @returns {number}
 */
export function loweredCount(gauge) {
  const level = effectiveLevel(gauge);
  if (level === 0) return 0;
  let n = 0;
  for (const map of [gauge.lower, gauge.sessions]) for (const v of Object.values(map)) if (levelOr0(v) < level) n += 1;
  return n;
}

/** The gauge every account starts with when the tower starts: AP 0, set by the tower (D112). @param {number} at @returns {Gauge} */
export function restartGauge(at) {
  return { level: 0, lower: {}, sessions: {}, rest: null, by: 'tower', at, why: 'restart' };
}

/** The gauge a person's off leaves: AP 0, set by a person, no confirmation asked. @param {number} at @returns {Gauge} */
export function offGauge(at) {
  return { level: 0, lower: {}, sessions: {}, rest: null, by: 'human', at, why: 'off' };
}

/**
 * Whether going from `before` to `after` raises what holds anywhere: the level, a kind's or a session's — a lowering
 * lifted is a raise. It compares effectiveLevel for the level alone, for every kind in KINDS and in either `lower`,
 * and for every session in either `sessions`. A rest is not a level, so starting or ending one widens nothing.
 * @param {Gauge|any} before @param {Gauge|any} after @returns {boolean}
 */
export function widens(before, after) {
  const up = (o) => effectiveLevel(after, o) > effectiveLevel(before, o);
  if (up({})) return true;
  for (const kind of new Set([...KINDS, ...keysOf(before?.lower), ...keysOf(after?.lower)])) if (up({ kind })) return true;
  for (const sessionId of new Set([...keysOf(before?.sessions), ...keysOf(after?.sessions)])) if (up({ sessionId })) return true;
  return false;
}

/**
 * A gauge that came from a body or from disk, checked. `level` is one of LEVELS; `lower` maps kinds of KINDS, and
 * `sessions` session ids of 1–128 characters, to whole levels below `level` (kinds and sessions only lower); `rest` is
 * null or `{ why ∈ REST_WHY, until: finite number | null }`; `by` is human, pilot or tower; `at` a finite number;
 * `why` a code of 1–40 of a–z and `_`. The gauge it gives is a new object with these fields only.
 * @param {any} value
 * @returns {{ok:true, gauge:Gauge} | {ok:false, why:'gauge'|'level'|'lower'|'sessions'|'rest'|'by'|'at'|'why'}}
 */
export function checkGauge(value) {
  if (!isMap(value)) return { ok: false, why: 'gauge' };
  const { level, lower, sessions, rest, by, at, why } = value;
  if (!LEVELS.includes(level)) return { ok: false, why: 'level' };
  const below = (v) => Number.isInteger(v) && v >= 0 && v < level;
  if (!isMap(lower) || !Object.entries(lower).every(([k, v]) => KINDS.includes(k) && below(v))) return { ok: false, why: 'lower' };
  const sessionOk = ([k, v]) => k.length >= 1 && k.length <= SESSION_MAX && below(v);
  if (!isMap(sessions) || !Object.entries(sessions).every(sessionOk)) return { ok: false, why: 'sessions' };
  if (rest !== null && !(isMap(rest) && REST_WHY.includes(rest.why) && (rest.until === null || Number.isFinite(rest.until)))) return { ok: false, why: 'rest' };
  if (!SETTERS.includes(by)) return { ok: false, why: 'by' };
  if (!Number.isFinite(at)) return { ok: false, why: 'at' };
  if (typeof why !== 'string' || !WHY_CODE.test(why)) return { ok: false, why: 'why' };
  return {
    ok: true,
    gauge: {
      level,
      lower: Object.fromEntries(Object.entries(lower)),
      sessions: Object.fromEntries(Object.entries(sessions)),
      rest: rest === null ? null : { why: rest.why, until: rest.until },
      by, at, why,
    },
  };
}

/**
 * Where the facts lower the level without a person asking, each with its DOWN_WHY. One row is made so far: a broken
 * journal chain puts its account at AP 0 (D113). The other rows (rejections 3 in a row or 20 in a day, a repeated
 * action, an unsafe sample, a person undoing the pilot, a suspected injection, an account's signal unlike its
 * declaration) are added, each with its table test, by the changes that make those facts.
 * @param {{chainBroken?:boolean}|null} facts chainBroken counts only when `true`
 * @returns {{scope:'kind'|'session'|'partition', key:string|null, level:number, why:string}[]} [] where no fact lowers
 */
export function selfLowering(facts) {
  const out = [];
  if (facts?.chainBroken === true) out.push({ scope: 'partition', key: null, level: 0, why: 'chain' });
  return out;
}
