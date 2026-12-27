// Tower sessions and Weave projects describe different things. A name (even a UUID) is not a join key.
// Only a deliberate re-sort moves existing positions. A change of urgency can still be reached by Next.
import { contextLevelOf, toldSignal } from './words.js';
import { deliveryOf } from './delivery.js';

const list = value => Array.isArray(value) ? value : [];
const byDue = (a, b) => (a.until ?? Infinity) - (b.until ?? Infinity);
const rank = card => card.lane === 'decide' ? 0 : card.lane === 'check' ? 1 : card.report ? 2 : card.working ? 3 : 4;
const byPriority = (a, b) => rank(a) - rank(b) || byDue(a, b) || b.score - a.score;

/** One signal for a session, and the independent facts behind it. A report can also need a check. */
function towerCard(row, asks, elapsed) {
  const { state, reason } = row.status;
  // A review signal also accompanies silent, interrupted and failed turns. Match the briefing.
  const hasReport = state === 'your_turn' && reason === 'turn_done' && row.status.noReport !== true;
  const attention = list(row.attention).filter(a => hasReport || a.code !== 'review');
  // An answer that goes back to a terminal can still be a question. A gate waiting only on its expired
  // Tower request is different: until the next overview, report that uncertainty instead of a decision.
  const expired = elapsed && !asks.length && state === 'needs_you' && reason === 'approval';
  const signal = expired ? null : toldSignal({ ...row.status, signal: attention[0] });
  const unread = state === 'your_turn' && row.unread === true;
  const report = unread && hasReport;
  const decide = asks.length > 0 || (state === 'needs_you' && !expired);
  const unreached = (row.stop === 'armed' || row.stop === 'applied') && row.stopNote === 'unreached';
  const unsent = row.directivesPending > 0 && deliveryOf(row, 'now').alarm;
  const issue = unreached || unsent || expired || row.error || row.evidence === 'failing' || row.agents?.failed > 0 ||
    (unread && (!hasReport || ['stale', 'none', 'unclear'].includes(row.evidence))) ||
    (signal && (signal.level >= 2 || ['rate_limited', 'turn_failed', 'limit_lifted'].includes(reason)));
  return {
    key: 't:' + row.id, row, asks, attention, signal, expired, unreached, unsent, until: asks[0]?.deadline ?? null,
    score: Number.isFinite(row.score) ? row.score : 0, report, working: state === 'working',
    lane: decide ? 'decide' : issue ? 'check' : 'watch',
  };
}

/** Requests belong to the session even when it has another signal. Do not count a question twice. */
export function cardsOf(overview, projects, now) {
  const asks = new Map();
  const elapsed = new Set();
  for (const a of list(overview?.approvals)) {
    if (!(a.deadline > now)) {
      if (a.kind == null || a.kind === 'gate') elapsed.add(a.sessionId);
      continue;
    }
    if (!asks.has(a.sessionId)) asks.set(a.sessionId, []);
    asks.get(a.sessionId).push(a);
  }
  for (const group of asks.values()) group.sort((a, b) => a.deadline - b.deadline);
  const cards = list(overview?.sessions).map(row => towerCard(row, asks.get(row.id) ?? [], elapsed.has(row.id)));
  for (const p of list(projects)) {
    if (p.until !== null && !(p.until > now)) continue;
    cards.push({
      key: 'w:' + p.ref, project: p, until: p.until, lane: p.lane, score: 0,
      report: p.activity === 'review' && !p.signal,
      working: p.workers > 0 || ['busy', 'started', 'checking'].includes(p.phase) ||
        (!p.signal && ['board', 'monitor', 'director', 'validation'].includes(p.activity)),
    });
  }
  return cards.sort(byPriority);
}

export function orderOf(cards, previous, pins) {
  const live = new Set(cards.map(c => c.key));
  const picked = new Set();
  for (const key of [...pins, ...previous, ...live]) if (live.has(key)) picked.add(key);
  return [...picked];
}

export function inLane(card, filter, pins = []) {
  if (filter === 'pins') return pins.includes(card.key);
  if (filter === 'report') return card.report;
  if (filter === 'working') return card.working;
  return filter === 'all' || card.lane === filter;
}

/** Only a control the user pressed may cross pages, leave a filter or select another card. */
export function nextDecision(cards, current) {
  const decisions = cards.filter(c => c.lane === 'decide');
  return decisions.length ? decisions[(decisions.findIndex(c => c.key === current) + 1) % decisions.length].key : null;
}

// Same PC. A clock jump, peer expiry or an unanswered read must never leave live commands behind.
export function bridgeLive(link, now) {
  return link?.connected === true && Number.isSafeInteger(link.at) && now >= link.at && now - link.at < 6000;
}

/** Width and height in CSS pixels, after the Windows scale factor, browser controls and page zoom. */
export function gridOf(width, height, compact = true) {
  if (compact && width >= 1040 && height >= 250) {
    const columns = width >= 1180 ? 2 : 1;
    const rows = height >= 900 ? 6 : height >= 568 ? 5 : height >= 454 ? 4 : height >= 344 ? 3 : 2;
    return { columns, rows, size: columns * rows, portrait: false, compact: true };
  }
  const portrait = width < 920 && height > width;
  const columns = portrait ? (width < 600 ? 1 : 2) : width >= 2220 ? 4 : width >= 1510 ? 3 : width >= 1040 ? 2 : 1;
  const rows = portrait ? Math.max(1, Math.min(5, Math.floor((height - 400) / 168))) : height >= 950 ? 3 : height >= 344 ? 2 : 1;
  return { columns, rows, size: columns * rows, portrait };
}

export const TOWER_KEYS = ['detail', 'flow', 'reports', 'commands', 'workspace', 'jobs', 'next', 'pin', 'tasks'];
export const WEAVE_KEYS = ['attention', 'term', 'monitor', 'validation', 'criteria', 'board', 'next', 'pin', 'tasks'];
export const PROMPTS = ['brief', 'verify', 'repro', 'audit', 'danger', 'options', 'trim', 'unblock', 'handoff'];
const MINE = ['detail', 'next', 'pin', 'brief', 'verify', 'repro', 'audit', 'options', 'handoff'];
export const SHARED_KEYS = ['detail', 'next', 'pin', ...PROMPTS];
export const PERSONAL_KEYS = [...new Set([...SHARED_KEYS, ...TOWER_KEYS, ...WEAVE_KEYS, 'flight'])];

export function supportsKey(card, key) {
  if (SHARED_KEYS.includes(key)) return true;
  return card?.project ? WEAVE_KEYS.includes(key) || key === 'flight' : TOWER_KEYS.includes(key);
}

/** The optional personal bank persists only fixed actions and pool pointers. Never store a session or prompt. */
export function slotsOf(values) {
  return MINE.map((fallback, i) => {
    const v = Array.isArray(values) ? values[i] : null;
    if (PERSONAL_KEYS.includes(v)) return v;
    if (typeof v?.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v.id) && Number.isSafeInteger(v.rev) && v.rev >= 0) return { id: v.id, rev: v.rev };
    return fallback;
  });
}

/** Never substitute an edited snippet, even one whose first line is identical. */
export function slotFor(ref, pool) {
  return list(pool).find(p => p.snippet === true && p.id === ref.id && p.rev === ref.rev) ?? null;
}

export function touchKey(e) {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return -1;
  return /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : -1;
}

// A point of comparison is not "seen". It belongs to this tab, holds no free text and sends nothing.
// Compare the current state to the marked one, not to a log of intermediate events while the tab slept.
function facts(c) {
  if (c.project) return { weave: c.project.rev };
  const s = c.row;
  const a = c.signal;
  return {
    requests: JSON.stringify(c.asks.map(q => q.id)),
    issue: JSON.stringify([s.agents?.failed || 0, s.jobs?.failed || 0, c.expired, !!s.error, s.stop, s.stopNote, c.unsent,
      a?.code, a?.level, a?.code === 'context_high' ? null : a?.since]),
    report: c.report ? s.status.since ?? true : null,
    checks: s.evidence,
    context: contextLevelOf(s.context?.pct),
    state: s.status.state === 'your_turn' ? [s.status.state, s.status.reason, s.status.noReport, s.status.since].join('/') : s.status.state,
  };
}

export function markOf(cards) {
  return new Map(cards.map(c => [c.key, facts(c)]));
}

export function changeOf(c, baseline) {
  if (!baseline) return null;
  const before = baseline.get(c.key);
  if (!before) return 'new';
  const current = facts(c);
  return Object.keys(current).find(field => current[field] !== before[field]) ?? null;
}

// A hint on the fixed AI bank, not an action. It never reads a command, prompt, path or model answer.
export function nudgeOf(c) {
  if (!c || c.unreached) return null;
  const p = c.project;
  const signal = p?.signal ?? c.signal?.code;
  if (c.asks?.some(a => !a.kind || a.kind === 'gate' || a.kind === 'permission') ||
    ['approval', 'permission', 'account'].includes(signal)) return 'danger';
  if (c.lane === 'decide') return 'options';
  if (['rate_limited', 'quota', 'blocked', 'directorLimit', 'directorMeter'].includes(signal)) return 'unblock';
  if (c.row?.evidence === 'failing' || ['failed', 'tool', 'error_loop', 'turn_failed', 'validation'].includes(signal)) return 'repro';
  if (contextLevelOf(c.row?.context?.pct)) return 'trim';
  if (c.lane === 'check') return 'verify';
  if (c.report) return 'audit';
  return c.working ? 'brief' : 'handoff';
}
