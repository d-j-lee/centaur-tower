// Decision points: two successive looks at the fleet compared, without a model, for the moments the human or a pilot
// would decide something — a turn came back, a session is blocked, a directive was held at its turn's end, a signal
// fired, a usage limit lifted, the human came back, a direction was saved, a background session changed state. Each
// point carries the key that removes its repeats (dedupKey) and the key that counts how often the same trigger came
// back (triggerKey). A look is made of the overview's rows, through viewRowOf, and of the desk's values alone, so the
// same two looks always give the same points, in POINT_KINDS order.
//
// The first look, and a session first seen in a look, is no change: a restart does not raise a burst of points. A
// request or a hold is told apart by its id, so a new one counts whenever it comes. A signal is a rise: its code at the
// level in the later row and not in the earlier one, told by the code alone — an error loop's `since` moves with every
// record a working session writes, so one loop seen over many looks is one signal. A session's point is raised only
// while its row is in both looks and the later row is in an account (its partition a string).
//
// The thresholds (which signals, from which level; how long away before coming back counts) are first defaults, to be
// revisited once an owner's week shows how often each kind comes.
//
// Pure: no input or output, no clock, nothing loaded. The time of a look is the caller's.

/** The kinds of decision point; their order is the order pointsOf gives them in. */
export const POINT_KINDS = Object.freeze(['turn_back', 'blocked', 'held', 'signal', 'lifted', 'back', 'direction', 'bg_state']);
/** The reasons of a session waiting on the human that block it — a question, a plan, a permission check, an MCP input
 * dialog: they raise `blocked`, never `turn_back`. */
export const BLOCKED_REASONS = Object.freeze(['question', 'plan', 'permission', 'elicitation']);
/** The attention codes that raise `signal`: the same failure again and again, and a turn that ended in an error. */
export const SIGNAL_CODES = Object.freeze(['error_loop', 'turn_failed']);
/** The least level at which one of SIGNAL_CODES raises `signal`, when the earlier row did not carry it at this level. */
export const SIGNAL_LEVEL = 2;
/** How many minutes without anyone watching make watching again a `back`. */
export const BACK_MINUTES = 5;

/** The reasons of a turn handed back that are another kind's, or none: blocked, a request the tower holds (its own
 * `blocked`, by its id), and a usage limit's stop and lift (`lifted`). */
const NOT_TURN_BACK = new Set([...BLOCKED_REASONS, 'approval', 'rate_limited', 'limit_lifted']);
/** The reasons a usage limit's stop goes to when it lifts. */
const LIFTED_TO = new Set(['limit_lifted', 'resuming']);
const MINUTE_MS = 60_000;
/** An attention entry that is a signal: one of SIGNAL_CODES at SIGNAL_LEVEL or above. */
const signalling = (a) => SIGNAL_CODES.includes(a?.code) && a.level >= SIGNAL_LEVEL;

/**
 * @typedef {{state:string|null, reason:string|null, since:number|null}} ViewStatus
 * @typedef {{id:string, partition:string|null, status:ViewStatus, attention:{code:string, level:number, since:number|null}[],
 *   rateLimit:{resetsAt:number|null}|null}} ViewRow
 * @typedef {{at:number, partitions:string[], rows:ViewRow[], approvals:{id:string, sessionId:string, kind:string, requestedAt:number}[],
 *   held:{sessionId:string, id:string, why:string, at:number}[], watching:boolean, watchedAt:number,
 *   directions:Record<string, number>, bg?:Record<string, string>}} View
 * @typedef {{kind:string, partition:string, sessionId:string|null, ref:string, at:number, dedupKey:string, triggerKey:string}} Point
 */

/**
 * The fields of an overview row that a point reads, and nothing else: no title, no label, no text of a signal.
 * @param {object} row a row of the overview (src/store/index.js summary)
 * @returns {ViewRow}
 */
export function viewRowOf(row) {
  const status = row?.status ?? {};
  const attention = Array.isArray(row?.attention) ? row.attention : [];
  return {
    id: row?.id,
    partition: typeof row?.partition === 'string' ? row.partition : null,
    status: { state: status.state ?? null, reason: status.reason ?? null, since: status.since ?? null },
    attention: attention.map((a) => ({ code: a?.code, level: a?.level, since: a?.since ?? null })),
    rateLimit: row?.rateLimit ? { resetsAt: row.rateLimit.resetsAt ?? null } : null,
  };
}

/** The key that removes a point's repeats: its kind, its session (or account when it has none) and its reference. */
export function dedupKey(point) {
  return `${point.kind}|${point.sessionId ?? point.partition}|${point.ref}`;
}

/** The key under which the same trigger is counted again: its kind and its session (or account when it has none). */
export function triggerKey(point) {
  return `${point.kind}|${point.sessionId ?? point.partition}`;
}

/** A record's own value under a key; a key the record does not own (`constructor`, `__proto__`) has none. */
const own = (record, key) => (record && typeof record === 'object' && Object.hasOwn(record, key) ? record[key] : undefined);
/** How many directions an account saved, as a look says: 0 when the look says nothing of it. */
const stamp = (directions, p) => {
  const n = own(directions, p);
  return Number.isFinite(n) ? n : 0;
};

/**
 * The decision points between two looks, in POINT_KINDS order; inside a kind, in the order of the later look's rows
 * (`blocked`: a session's status first, the tower's new requests after them, in their order), its holds, or its
 * accounts. The first look (`prev` null) raises none.
 * @param {View|null} prev the earlier look
 * @param {View} next the later look; every point is at its time
 * @param {{backMinutes?:number}} [o] backMinutes: how long without anyone watching makes watching again a `back`
 * @returns {Point[]}
 */
export function pointsOf(prev, next, { backMinutes = BACK_MINUTES } = {}) {
  if (prev == null) return [];
  const byKind = new Map(POINT_KINDS.map((kind) => [kind, []]));
  const raise = (kind, partition, sessionId, ref) => {
    const point = { kind, partition, sessionId, ref: String(ref), at: next.at };
    point.dedupKey = dedupKey(point);
    point.triggerKey = triggerKey(point);
    byKind.get(kind).push(point);
  };
  const before = new Map((prev.rows ?? []).map((r) => [r.id, r]));
  const after = new Map((next.rows ?? []).map((r) => [r.id, r]));
  /** The later row of a session a point may be raised for: in both looks, in an account. */
  const placed = (sessionId) => {
    const r = after.get(sessionId);
    return r && before.has(sessionId) && typeof r.partition === 'string' ? r : null;
  };

  for (const r of next.rows ?? []) {
    if (!placed(r.id)) continue;
    const was = before.get(r.id);
    const { state, reason, since } = r.status ?? {};
    const moved = was.status?.state !== state || was.status?.reason !== reason;
    if (moved && (state === 'your_turn' || state === 'needs_you') && !NOT_TURN_BACK.has(reason)) raise('turn_back', r.partition, r.id, `${state}:${reason}:${since}`);
    if (moved && state === 'needs_you' && BLOCKED_REASONS.includes(reason)) raise('blocked', r.partition, r.id, `${reason}:${since}`);
    const raised = new Set((was.attention ?? []).filter(signalling).map((a) => a.code));
    for (const a of r.attention ?? []) {
      if (!signalling(a) || raised.has(a.code)) continue;
      raised.add(a.code);
      raise('signal', r.partition, r.id, `${a.code}:${a.since}`);
    }
    if (was.status?.reason === 'rate_limited' && LIFTED_TO.has(reason)) raise('lifted', r.partition, r.id, was.rateLimit?.resetsAt ?? since);
    const bgWas = own(prev.bg, r.id);
    const bgNow = own(next.bg, r.id);
    if (bgWas !== undefined && bgNow !== undefined && bgWas !== bgNow) raise('bg_state', r.partition, r.id, bgNow);
  }

  const asked = new Set((prev.approvals ?? []).map((a) => a.id));
  for (const a of next.approvals ?? []) {
    const r = asked.has(a.id) ? null : placed(a.sessionId);
    if (r) raise('blocked', r.partition, a.sessionId, a.id);
  }

  const heldKey = (h) => JSON.stringify([h.id, h.at]);
  const wasHeld = new Set((prev.held ?? []).map(heldKey));
  for (const h of next.held ?? []) {
    const r = wasHeld.has(heldKey(h)) ? null : placed(h.sessionId);
    if (r) raise('held', r.partition, h.sessionId, `${h.id}:${h.at}`);
  }

  const partitions = next.partitions ?? [];
  if (prev.watching !== true && next.watching === true && next.watchedAt - prev.watchedAt >= backMinutes * MINUTE_MS) {
    for (const p of partitions) raise('back', p, null, next.watchedAt);
  }
  for (const p of partitions) {
    if (stamp(next.directions, p) > stamp(prev.directions, p)) raise('direction', p, null, stamp(next.directions, p));
  }

  return POINT_KINDS.flatMap((kind) => byKind.get(kind));
}

/**
 * One point per account: of an account's points, the one with the latest time, the later in the list among equals.
 * The accounts keep the order in which each first came.
 * @param {Point[]} points
 * @returns {Point[]}
 */
export function mergeByPartition(points) {
  const latest = new Map();
  for (const point of points) {
    const kept = latest.get(point.partition);
    if (!kept || point.at >= kept.at) latest.set(point.partition, point);
  }
  return [...latest.values()];
}
