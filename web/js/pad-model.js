// The target of a touch is an identity, never a display label, position or
// "current top priority". Keep the words themselves out of navigation state.
export function targetOf(a) {
  if (!a?.id || !a.sessionId || !Number.isFinite(a.requestedAt) || !Number.isFinite(a.deadline)) return null;
  const kind = a.kind ?? 'gate';
  if (!['gate', 'permission', 'question', 'plan'].includes(kind)) return null;
  return { id: a.id, sessionId: a.sessionId, kind, requestedAt: a.requestedAt, deadline: a.deadline };
}

export function sameRequest(target, a) {
  const current = targetOf(a);
  return !!target && !!current && Object.keys(current).every((k) => current[k] === target[k]);
}

export function sameTarget(target, a, now) {
  return sameRequest(target, a) && now < target.deadline;
}

/** Keep the fleet's ordering inside each group. A filed request comes
 * before an observation, and an earlier deadline before a later one. */
export function orderedPad(sessions, approvals, now) {
  const bySession = new Map();
  for (const a of approvals ?? []) {
    if (!targetOf(a) || !(a.deadline > now)) continue;
    if (!bySession.has(a.sessionId)) bySession.set(a.sessionId, []);
    bySession.get(a.sessionId).push(a);
  }
  const rank = (s) => s.requests.length ? 0 : s.row.status.state === 'needs_you' ? 1 : 2;
  // A hook can file before the first transcript has arrived. Give the
  // request its own row, without manufacturing a session record.
  const known = new Set(sessions.map((row) => row.id));
  const unlisted = [...bySession].filter(([id]) => !known.has(id)).map(([id, group]) => ({
    id, status: { state: 'needs_you' }, lastTs: group[0].requestedAt,
  }));
  return [...sessions, ...unlisted].map((row) => {
    const requests = (bySession.get(row.id) ?? []).sort((a, b) => a.deadline - b.deadline);
    return { row, requests, unlisted: !known.has(row.id), waiting: requests.length > 0 || row.status.state === 'needs_you' };
  }).sort((a, b) => rank(a) - rank(b) || (a.requests[0]?.deadline ?? 0) - (b.requests[0]?.deadline ?? 0));
}

// Last recorded working folder, as on the resume link. We compare literal
// locations only. Neither a branch name nor a project label identifies a tree.
export function folderOf(row) {
  const cwd = row?.resume?.cwd ?? row?.cwd;
  return typeof cwd === 'string' && cwd.trim() ? cwd : null;
}

export function peersOf(row, list) {
  const cwd = folderOf(row);
  if (!cwd || !row.partition) return [];
  return list.filter(({ row: other }) => other.id !== row.id && other.partition === row.partition && folderOf(other) === cwd);
}

export function nextCall(list, current) {
  const rows = list.filter((x) => x.waiting).map((x) => x.row.id);
  const next = rows[(rows.indexOf(current) + 1) % rows.length];
  return next && next !== current ? next : null;
}

export function recallPad(selected, list) {
  return selected ?? list[0]?.row.id ?? null;
}

export const WATCH_MS = 15 * 60 * 1000;
export function watchOpen(began, wall, tick) {
  return !!began && wall >= began.wall && tick >= began.tick &&
    wall - began.wall < WATCH_MS && tick - began.tick < WATCH_MS;
}

export function needsProof(row) {
  return ['failing', 'stale', 'none', 'unclear'].includes(row.evidence);
}

// This is a comparison of two views, not an audit log. Capture only the
// observed counters, states and identities in memory, never a transcript.
export function checkpoint(list, at) {
  return { at, rows: new Map(list.map(({ row, requests }) => [row.id, {
    requests: requests.map((a) => a.id), state: row.status.state, evidence: row.evidence,
    tools: row.counts?.tools, edits: row.counts?.edits, pending: row.directivesPending, lastTs: row.lastTs,
  }])) };
}

// A row for a request can vanish before its first transcript. Do not
// put old identities back on the board or guess why the row disappeared.
export function departedSince(list, before) {
  const current = new Set(list.map((x) => x.row.id));
  const left = { rows: 0, requests: 0 };
  if (before) for (const [id, row] of before.rows) {
    if (current.has(id)) continue;
    left.rows++;
    left.requests += row.requests.length;
  }
  return left;
}

export function changesSince({ row, requests }, before) {
  if (!before) return null;
  const was = before.rows.get(row.id);
  if (!was) return { fresh: true };
  const delta = {};
  const arrived = requests.filter((a) => !was.requests.includes(a.id)).length;
  const left = was.requests.filter((id) => !requests.some((a) => a.id === id)).length;
  if (arrived) delta.arrived = arrived;
  // A request may expire or be withdrawn. Its absence proves no decision.
  if (left) delta.left = left;
  if (was.state && was.state !== row.status.state) delta.state = was.state;
  if (was.evidence && row.evidence && was.evidence !== row.evidence) delta.evidence = was.evidence;
  for (const key of ['edits', 'tools']) {
    const n = row.counts?.[key] - was[key];
    if (n > 0) delta[key] = n;
    if (n < 0) delta.recounted = true;
  }
  const pending = row.directivesPending - was.pending;
  if (pending) delta.pending = pending;
  if (Object.keys(delta).length) return delta;
  return row.lastTs > was.lastTs ? { activity: true } : null;
}
