// The fleet at a glance, computed once for every surface that shows it (D46): the cockpit's footer and title, the
// status line, `centaur glance`, the page's rack. A glance entry is one session in numbers and short words — its state
// and how that is known, its loudest signal, its own intention, the tool running, the evidence state, the desk's counts,
// the ids of its face (D99), in the tower's glance file the stop the tower holds for it (D85, glanceStopOf) — and never a
// command, a tool's input or anything a hook could take for the human's word: the glance is for display only (D44). What
// it keeps of a transcript (a title, the session's own words, a tool's name) is masked before it is cut, as every text
// that is persisted from a session is. No I/O and no clock: the time is the caller's.
import { redact } from './redact.js';

const ORDER = { needs_you: 0, your_turn: 1, working: 2, idle: 3 };
const BADGES = 9;
const TITLE_MAX = 80;
const INTENT_MAX = 120;
const RULE_MAX = 100;
/**
 * The signals that call for the human (an MCP input dialog and a lifted limit waiting for Enter among them, D86, D87), and
 * the failures worth a bell (a turn that failed, a loop of failures or of refusals, a failing check) — with a turn a usage
 * limit stopped, and one whose limit lifted with nobody continuing it (D87), which nothing will take up until the human does.
 */
const NEEDS_YOU = new Set(['question', 'plan', 'permission', 'approval', 'waiting', 'maybe_blocked', 'elicitation', 'quota_enter']);
const FAILURES = new Set(['turn_failed', 'rate_limited', 'limit_lifted', 'error_loop', 'blocked_loop', 'failing', 'check_failed']);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const count = (v) => (finite(v) && v > 0 ? Math.floor(v) : 0);
/** Text cut to `max` UTF-16 units with "…", never through a surrogate pair. */
function clip(text, max) {
  const s = typeof text === 'string' ? text : '';
  if (s.length <= max) return s;
  let out = '';
  for (const ch of s) { if (out.length + ch.length > max - 1) break; out += ch; }
  return `${out}…`;
}
const letters = (s) => (typeof s === 'string' ? (s.match(/\p{L}/gu) ?? []).length : 0);
/** A session's text as the glance keeps it: masked first, then cut — a cut first could keep the head of a secret. */
const shown = (text, max) => clip(typeof text === 'string' ? redact(text) : '', max);
/** An id of the face kit (a kind of work, a character): a short word, nothing a reader could take for a path or a control. */
const FACE_ID = /^[A-Za-z0-9][\w-]{0,31}$/;
/**
 * A session's face as the tower's glance writer read it from the whole overview row, with the page's own rules (D99,
 * D46: src/cli/tower.js): the kind of work and its character, two ids — never the name, title or north star it was read
 * from. Anything else is none. A reader of the glance file holds an entry's face to the same rule (the file can be planted).
 */
export const faceOf = (f) => (f && typeof f === 'object' && typeof f.kind === 'string' && FACE_ID.test(f.kind) && typeof f.character === 'string' && FACE_ID.test(f.character)
  ? { kind: f.kind, character: f.character } : null);

/** A stop's statuses and outcomes as the desk and the core say them (src/store/desk.js, src/core/flow.js stopOutcome, D85). */
const STOP_STATUS = new Set(['armed', 'applied', 'ended', 'cancelled', 'expired']);
const STOP_OUTCOME = new Set(['requested', 'agent', 'applied', 'stopped', 'first', 'agentFirst', 'failed', 'unconfirmed', 'cancelled', 'expired', 'agentExpired', 'deniedExpired']);
/** A hook point a hook took a stop at (PreToolUse, approval), or how a stop ended (stop, rest, timeout): one plain word. */
const STOP_WORD = /^[A-Za-z]{1,32}$/;
const ID_MAX = 64;
const BY_MAX = 80;
/**
 * The kinds of a request answered from the tower (D91): a question, a plan, Claude Code's own permission check. A glance
 * entry's waiting request carries its kind as one of these words only (K9) — a word, like its rule, never its text (D44,
 * rule 7) — so every surface that reads the glance words it as the attached cockpit does; a gate request carries none.
 */
const GLANCE_KINDS = new Set(['question', 'plan', 'permission']);
/** A waiting request's kind as a glance keeps it and a reader takes it (the file can be planted): one of GLANCE_KINDS, else null. */
export const glanceKind = (a) => (a && typeof a.kind === 'string' && GLANCE_KINDS.has(a.kind) ? a.kind : null);
/**
 * The waiting requests a fleet's counts tell apart from its approvals (K9): a question and a plan, answered on the tower's
 * page, as the attached cockpit counts them (ck.answer.page) — a permission check is among the approvals, as its approval
 * window's tab counts it. A gate request has no kind, so with answering off the counts are as they were.
 */
const ON_PAGE = new Set(['question', 'plan']);
/**
 * How many requests of an entry wait (`all`) and how many of them are answered on the page (`asks`). The glance file's
 * `approvals` stays the total, as before K9, and `asks` the part of it a reader that knows it counts apart (N2): a status
 * line of an older version, which knows no `asks`, still counts a question at the band as something waiting.
 */
export function waitsOf(e) {
  const list = Array.isArray(e?.approvals) ? e.approvals : [];
  return { all: list.length, asks: list.filter((a) => ON_PAGE.has(glanceKind(a))).length };
}
/**
 * A session's stop as the glance carries it (D85): the detail's stop as the index gives it (src/store/index.js
 * stopDetail) — what became of it (`outcome`, the one reading every surface says, D46), whether it is not reaching the
 * session and whether it is still awaited, its hook point, its times and who asked — for the readers that cannot ask the
 * tower, `centaur watch` first: the stop lives only in the tower's memory. Known words and finite times only, else null
 * (or 0): the tower's glance writer bounds it so, and a reader holds an entry's stop to the same rule (the file can be
 * planted; display only, D44). Null for anything that is not a stop.
 * @param {object|null} s
 */
export function glanceStopOf(s) {
  if (!s || typeof s !== 'object' || !STOP_STATUS.has(s.status) || typeof s.id !== 'string' || !s.id) return null;
  const time = (v) => (finite(v) ? v : null);
  const word = (v) => (typeof v === 'string' && STOP_WORD.test(v) ? v : null);
  return {
    id: clip(s.id, ID_MAX), status: s.status, outcome: STOP_OUTCOME.has(s.outcome) ? s.outcome : null,
    // How many waiting requests it denied (`settled`) travels with it: a reader of the glance reads the record as the index
    // does (stopOutcome: deniedExpired, D46).
    unreached: s.unreached === true, awaiting: s.awaiting === true, appliedVia: word(s.appliedVia), agentHits: count(s.agentHits), settled: count(s.settled),
    requestedAt: time(s.requestedAt), appliedAt: time(s.appliedAt), endedAt: time(s.endedAt), endedBy: word(s.endedBy), seenAt: time(s.seenAt),
    by: typeof s.by === 'string' && s.by ? clip(s.by, BY_MAX) : null,
  };
}

/**
 * One session at a glance, from an index row (src/store/index.js summary) and its waiting approval requests. Every number
 * is the row's: the context and the cost as the index decided them (Claude Code's own while its status line speaks for
 * the session), the directives queued (`directivesPending`) and the memos kept. So whoever builds a glance from the same
 * rows builds the same one: the glance file and the cockpit do it through glanceEntries().
 * @param {object} row
 * @param {{approvals?:object[]}} [ctx] approvals: this session's waiting requests (only their rule, times and `grants`, what its
 *   allow does as its hook filed it, are kept — and the kind of a request answered from the tower, as a word: glanceKind)
 */
export function glanceOf(row, { approvals = [] } = {}) {
  const status = row.status ?? {};
  const top = (row.attention ?? [])[0] ?? null;
  const tool = row.activity?.tool ?? null;
  const title = typeof row.title === 'string' && row.title !== String(row.id ?? '').slice(0, 8) && letters(row.title) >= 4 ? row.title : null;
  const context = { pct: finite(row.context?.pct) ? row.context.pct : null, window: finite(row.context?.window) ? row.context.window : null, exact: row.context?.windowInferred === false };
  return {
    id: String(row.id ?? ''),
    // Whose usage limits the session spends: its account's key, only where the overview tells accounts apart (Index#manyAccounts).
    ...(typeof row.account === 'string' ? { account: row.account } : {}),
    // What the session is called in a row of sessions: the name the human gave it, else its repository, else its project.
    label: shown(row.name || row.label || row.project || String(row.id ?? '').slice(0, 8), TITLE_MAX),
    title: title ? shown(title, TITLE_MAX) : null,
    state: status.state ?? 'idle', basis: status.basis === 'observed' ? 'observed' : 'inferred', reason: status.reason ?? null, since: finite(status.since) ? status.since : null,
    // A finished turn that left no text at its end (inferStatus): its unread turn is no report. No key otherwise.
    ...(status.noReport === true ? { noReport: true } : {}),
    // A count it carries (n), when a rate-limit stop lifts (until) and whether Claude Code is expected to continue then
    // (auto, D87): numbers and a flag the surfaces word.
    signal: top ? { code: String(top.code), level: finite(top.level) ? top.level : 0, ...(finite(top.n) ? { n: top.n } : {}), ...(finite(top.until) ? { until: top.until } : {}),
      ...(top.auto === true ? { auto: true } : {}) } : null,
    // The session's own words for what it is doing (its task, else what it said last), never the human's prompt. What was
    // said before a turn ended with no text is an earlier moment's: not what the session says now.
    intent: shown(row.activity?.task || (status.noReport === true ? '' : status.report ?? row.activity?.said) || '', INTENT_MAX) || null,
    // A tool's name and how long it has run: its input (a command, a path) stays out.
    tool: tool && typeof tool.name === 'string' ? { name: shown(tool.name, 64), since: finite(tool.since) ? tool.since : null } : null,
    evidence: typeof row.evidence === 'string' ? row.evidence : 'na', editsAfter: count(row.editsAfter ?? row.evidenceDetail?.editsAfter),
    context,
    agents: { running: count(row.agents?.running), failed: count(row.agents?.failed) },
    jobs: { running: count(row.jobs?.running), unknown: count(row.jobs?.unknown) },
    approvals: (Array.isArray(approvals) ? approvals : []).filter((a) => a && (a.decision === null || a.decision === undefined)).slice(0, 8)
      // What its allow does, as its hook filed it (`grants`, D7): true or false, null when the request does not say.
      .map((a) => ({ rule: clip(String(a.rule ?? ''), RULE_MAX), since: finite(a.requestedAt) ? a.requestedAt : null, deadline: finite(a.deadline) ? a.deadline : null,
        grants: a.grants === true || a.grants === false ? a.grants : null, ...(glanceKind(a) ? { kind: glanceKind(a) } : {}) })),
    queued: count(row.directivesPending), memos: count(row.memos),
    cost: { usd: finite(row.cost?.usd) ? row.cost.usd : null, live: finite(row.cost?.usd) && row.cost.live === true },
    mode: typeof row.mode === 'string' ? clip(row.mode, 32) : null,
    unread: row.unread === true, score: finite(row.score) ? row.score : 0, rank: 0,
    // The face the glance writer read for the session (`centaur statusline --face` draws it): its kind and character only.
    face: faceOf(row.face),
  };
}

/**
 * The glance entries of an overview: one for each row (src/store/index.js overview().sessions), with the waiting requests
 * of its session. The tower's glance file and the cockpit, whichever way it reads the tower, build their fleets here.
 * @param {object[]} rows @param {object[]} [approvals] the requests waiting (the overview's, or the glance's), any session
 */
export function glanceEntries(rows, approvals = []) {
  const waiting = new Map();
  for (const a of Array.isArray(approvals) ? approvals : []) {
    if (!a || typeof a !== 'object') continue;
    const sid = String(a.sessionId ?? '');
    if (!waiting.has(sid)) waiting.set(sid, []);
    waiting.get(sid).push(a);
  }
  return (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object').map((row) => glanceOf(row, { approvals: waiting.get(String(row.id ?? '')) ?? [] }));
}

/** Who comes first: whoever waits for the human (the longest and loudest first), then unread turns, then work, then rest. */
function compare(a, b) {
  return (ORDER[a.state] ?? 4) - (ORDER[b.state] ?? 4)
    || (a.state === 'your_turn' ? Number(b.unread === true) - Number(a.unread === true) : 0)
    || (b.score ?? 0) - (a.score ?? 0)
    || (b.since ?? 0) - (a.since ?? 0)
    || String(a.id).localeCompare(String(b.id));
}

/**
 * The fleet in order, each session with a badge 1–9 it keeps while it is in the fleet (a new one takes the lowest free
 * number), the counts behind a title or a status line, and the most urgent session.
 * @param {object[]} entries glanceOf() entries
 * @param {{entries:object[]}|null} prev the previous fleetOf() result, for the badges
 * @param {{now?:number}} [opts] the caller's clock (the order needs none: ages come from each entry's `since`)
 */
export function fleetOf(entries, prev) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && typeof e === 'object').map((e) => ({ ...e }));
  list.sort(compare);
  // Two sessions of one repository are told apart by the start of their ids, as `centaur watch` tags them.
  const named = new Map();
  for (const e of list) named.set(e.label, (named.get(e.label) ?? 0) + 1);
  for (const e of list) if (named.get(e.label) > 1) e.label = `${e.label}#${String(e.id).slice(0, 4)}`;
  const before = new Map();
  for (const e of prev?.entries ?? []) if (e.badge) before.set(e.id, e.badge);
  const taken = new Set();
  for (const e of list) {
    const b = before.get(e.id);
    if (b && !taken.has(b)) { e.badge = b; taken.add(b); } else e.badge = null;
  }
  let free = 1;
  for (const e of list) {
    if (e.badge) continue;
    while (free <= BADGES && taken.has(free)) free += 1;
    if (free > BADGES) break;
    e.badge = free; taken.add(free);
  }
  const counts = { needs_you: 0, working: 0, your_turn: 0, idle: 0, approvals: 0, queued: 0 };
  let asks = 0;
  list.forEach((e, i) => {
    e.rank = i + 1;
    if (Object.hasOwn(ORDER, e.state)) counts[e.state] += 1;
    const waits = waitsOf(e);
    counts.approvals += waits.all;
    asks += waits.asks;
    counts.queued += count(e.queued);
  });
  // The questions and plans at the band, the part of `approvals` counted apart (K9, N2): only when some wait, so a glance
  // with answering off is as it was.
  if (asks) counts.asks = asks;
  return { entries: list, counts, top: list[0]?.id ?? null };
}

/**
 * How an answer request's end (D91, src/core/feed.js answerStep) counts, by its step, as the watch line says it (K4). A
 * question or a plan is not an approval — the attached cockpit counts them apart (ck.answer.page, K9) —: one handed to the
 * terminal (withdrawn by the hook, sent back, gone unwatched, answered there first, expired) counts as such (`asks`); in a
 * headless session it ended with no terminal to ask, whether as a denial not known (`asksEnded`). A permission check counts
 * as the gate's approval does: to the terminal (`withdrawn`), or in a headless session denied when nobody answered it (-p
 * denies an ask, H8) and ended when Claude Code settled it before an answer (K5). A permission check's withdrawal and
 * expiry are the gate's own steps. Explicit maps.
 */
const ASK_END = new Set(['askWithdrawn', 'handback', 'unwatched', 'terminal', 'expired']);
const PERMISSION_END = { handback: 'denied', unwatched: 'denied', terminal: 'ended' };
const ANSWER_KIND = new Set(['question', 'plan', 'permission']);
/**
 * The directive steps the away recap counts, each under its count (an explicit map): the last one a directive took in the
 * window. A step not here (queued, waking, a draft, a copy) counts nothing: it is not news of where the words went.
 */
const DIRECTIVE_COUNT = { delivered: 'delivered', woken: 'woken', unconfirmed: 'unconfirmed', held: 'held' };

/**
 * What happened while the human was away, from the beats told meanwhile (a cockpit keeps them): how many sessions asked
 * for the human, turns that came back to them (`reports`: with a report, cut or failed), approvals handed back to the
 * terminal, approvals a headless session's hook handed back (`denied`: no terminal to ask, and claude -p denies an ask —
 * counted apart, as the page's ledger says them, H8), a headless session's approvals that expired (`ended`: no terminal to
 * ask either, and whether as a denial is not known — apart again, as the page's band says them), approvals the gate
 * stepped aside from because nobody watched (`passed`: not handed to the terminal — Claude Code's own rules asked or ran
 * them — so counted apart), questions and plans handed to the terminal and a headless session's that ended with no
 * terminal to ask (`asks`, `asksEnded`: not approvals), answer requests whose session's turn or process ended before an
 * answer (`gone`, the desk's note 'ended': none of those, in any session), subagents that ended and failed, queued words
 * delivered and held, warnings — and those a wake handed over (D93): woken (a turn opened, its marker not seen: inferred,
 * never counted as delivered, C25) and unconfirmed. A directive counts once, by the last step it was seen to take in
 * the window (its session and id): one handed to a wake, woken and then seen in the record is one delivered, as the
 * feed tells each step of one item (DIRECTIVE_COUNT). An answer request's other ends count as ASK_END and
 * PERMISSION_END say (K4). Counts only.
 * @param {object[]} beats @param {{since:number, now?:number}} opts
 */
export function awayDigest(beats, { since = -Infinity } = {}) {
  const out = { waiting: 0, reports: 0, withdrawn: 0, denied: 0, ended: 0, asks: 0, asksEnded: 0, gone: 0, passed: 0, agentsEnded: 0, agentsFailed: 0, delivered: 0, woken: 0, unconfirmed: 0, held: 0, health: 0 };
  const asked = new Set();
  // Each directive's last step in the window, by its session and id, in the order the beats were told.
  const lastStep = new Map();
  for (const b of Array.isArray(beats) ? beats : []) {
    if (!b || !(finite(b.ts) ? b.ts >= since : false)) continue;
    const answer = b.kind === 'approval' && ANSWER_KIND.has(b.apKind);
    if ((b.kind === 'signal' && b.needsYou) || (b.kind === 'approval' && b.step === 'requested')) asked.add(b.sid);
    else if (b.kind === 'signal' && b.level >= 2) out.health += 1;
    else if ((b.kind === 'end' && (b.yourTurn || b.report)) || (b.kind === 'wake' && b.yourTurn)) out.reports += 1;
    else if (answer && (b.step === 'withdrawn' || b.step === 'askWithdrawn') && b.reason === 'ended') out.gone += 1;
    else if (answer && b.apKind !== 'permission' && ASK_END.has(b.step)) out[b.headless === true ? 'asksEnded' : 'asks'] += 1;
    else if (answer && Object.hasOwn(PERMISSION_END, b.step)) out[b.headless === true ? PERMISSION_END[b.step] : 'withdrawn'] += 1;
    else if (b.kind === 'approval' && b.step === 'withdrawn' && b.headless === true) out.denied += 1;
    else if (b.kind === 'approval' && b.step === 'expired' && b.headless === true) out.ended += 1;
    else if (b.kind === 'approval' && (b.step === 'withdrawn' || b.step === 'expired')) out.withdrawn += 1;
    else if (b.kind === 'approval' && b.step === 'passed') out.passed += 1;
    else if (b.kind === 'agent' && b.step === 'end') {
      for (const a of b.agents ?? []) { if (a.status === 'failed') out.agentsFailed += 1; else out.agentsEnded += 1; }
    } else if (b.kind === 'directive' && typeof b.did === 'string' && b.did) lastStep.set(`${b.sid}\u0000${b.did}`, b.step);
    else if (b.kind === 'directive' && Object.hasOwn(DIRECTIVE_COUNT, b.step)) out[DIRECTIVE_COUNT[b.step]] += 1;
  }
  for (const step of lastStep.values()) if (Object.hasOwn(DIRECTIVE_COUNT, step)) out[DIRECTIVE_COUNT[step]] += 1;
  out.waiting = asked.size;
  return out;
}

const entriesOf = (fleet) => (Array.isArray(fleet) ? fleet : fleet?.entries ?? []);
const failingOf = (e) => (e.signal && FAILURES.has(e.signal.code) && e.signal.level >= 2 ? e.signal.code : null);

/**
 * Whether the terminal should ring, and the numbers its title and taskbar show. It rings for something that begins: a
 * session that starts to need the human, a turn of a followed session that has just ended, a failure — never for what continues.
 * bell 'all' also rings when a followed session changes state; 'off' never rings. The counts are numbers only: a title or
 * a taskbar is made of them and of the program's own words, never of a transcript's. The taskbar has the hook's shapes
 * (src/hooks/signals.js, D45, D78): the warning bar while a session needs the human, a spinning ring while one works,
 * else none — an unread turn is counted in the title, not given a bar of its own.
 * @param {object|object[]|null} prev @param {object|object[]} next fleetOf() results (or their entries)
 * @param {{followed?:Set<string>|string[]|null, focused?:string|null, bell?:'needs'|'all'|'off'}} [opts]
 * @returns {{bell:boolean, counts:{needs_you:number, working:number, your_turn:number, idle:number, unread:number, approvals:number, queued:number},
 *            taskbar:'none'|'warning'|'indeterminate'}}
 */
export function chime(prev, next, { followed = null, focused = null, bell = 'needs' } = {}) {
  const was = new Map(entriesOf(prev).map((e) => [e.id, e]));
  const follows = (id) => !followed || (followed instanceof Set ? followed.has(id) : followed.includes(id)) || id === focused;
  let ring = false;
  for (const e of entriesOf(next)) {
    const p = was.get(e.id);
    const newWait = e.state === 'needs_you' && (!p || p.state !== 'needs_you' || p.since !== e.since);
    const newReport = e.state === 'your_turn' && e.unread && follows(e.id) && (!p || p.state !== 'your_turn' || !p.unread || p.since !== e.since);
    const fail = failingOf(e);
    const newFailure = fail && follows(e.id) && (!p || failingOf(p) !== fail);
    const changed = follows(e.id) && p && p.state !== e.state;
    if (newWait || newReport || newFailure || (bell === 'all' && changed)) ring = true;
  }
  const list = entriesOf(next);
  const counts = { needs_you: 0, working: 0, your_turn: 0, idle: 0, unread: 0, approvals: 0, queued: 0 };
  for (const e of list) {
    if (Object.hasOwn(ORDER, e.state)) counts[e.state] += 1;
    if (e.state === 'your_turn' && e.unread) counts.unread += 1;
    counts.approvals += Array.isArray(e.approvals) ? e.approvals.length : 0;
    counts.queued += count(e.queued);
  }
  const taskbar = counts.needs_you ? 'warning' : counts.working ? 'indeterminate' : 'none';
  return { bell: bell !== 'off' && ring, counts, taskbar };
}

/** A rate-limit report with no reset time says something for this long. */
const RATE_FRESH_MS = 3600_000;

/**
 * The account's rate limits, from the freshest status-line report that has them (intake records, src/core/intake.js
 * checkIntake — read here as data: the intake is for display only, and so is this module). They are the account's, not a
 * session's, so the latest report speaks for all. A window whose reset time has passed is left out; a report without
 * reset times counts while it is under RATE_FRESH_MS old. A report from the future proves nothing.
 * @param {(object|null)[]} intakes @param {number} now
 * @returns {{fiveHourPct:number|null, fiveHourResetsAt:number|null, sevenDayPct:number|null, sevenDayResetsAt:number|null, at:number}|null}
 */
export function accountRate(intakes, now) {
  let best = null;
  for (const r of Array.isArray(intakes) ? intakes : []) {
    if (!r || !finite(r.at) || r.at > now || !r.rate || typeof r.rate !== 'object') continue;
    if (!finite(r.rate.fiveHourPct) && !finite(r.rate.sevenDayPct)) continue;
    if (!best || r.at > best.at) best = r;
  }
  if (!best) return null;
  const window = (share, resetsAt) => {
    if (!finite(share)) return [null, null];
    if (finite(resetsAt)) return resetsAt > now ? [share, resetsAt] : [null, null];
    return now - best.at <= RATE_FRESH_MS ? [share, null] : [null, null];
  };
  const [fiveHourPct, fiveHourResetsAt] = window(best.rate.fiveHourPct, best.rate.fiveHourResetsAt);
  const [sevenDayPct, sevenDayResetsAt] = window(best.rate.sevenDayPct, best.rate.sevenDayResetsAt);
  if (fiveHourPct === null && sevenDayPct === null) return null;
  return { fiveHourPct, fiveHourResetsAt, sevenDayPct, sevenDayResetsAt, at: best.at };
}

/**
 * The account's band (D44): what the account's limits say, beside any one session. `stopped` is the newest rate-limit
 * stop a session met (its `rateLimit`, the field contract's) whose reset is still ahead: observed for the session that
 * met it (`sessionId`), and only a reading for the others of the account, which share its limits but did not say so
 * themselves — the surfaces mark them (추정). `intake` is the status line's report of the limits (accountRate), when
 * one is fresh enough to say anything. Numbers and codes only.
 * @param {{id?:string, sessionId?:string, rateLimit?:{type?:string, resetsAt?:number, t?:number}|null, intake?:object|null}[]} sessions
 *   each session's last rate-limit stop and its last intake record (checkIntake)
 * @param {number} now the caller's clock
 * @returns {{stopped:{type:string|null, resetsAt:number, sessionId:string, observedAt:number|null}|null, intake:object|null}}
 */
export function accountBand(sessions, now) {
  if (!finite(now)) throw new TypeError('accountBand needs now: the time is the caller\'s to give');
  const list = (Array.isArray(sessions) ? sessions : []).filter((x) => x && typeof x === 'object');
  let stopped = null;
  for (const x of list) {
    const r = x.rateLimit;
    if (!r || typeof r !== 'object' || !finite(r.resetsAt) || r.resetsAt <= now) continue;
    const at = finite(r.t) ? r.t : null;
    if (stopped && (stopped.observedAt ?? -Infinity) >= (at ?? -Infinity)) continue;
    stopped = { type: typeof r.type === 'string' && r.type ? clip(r.type, 32) : null, resetsAt: r.resetsAt, sessionId: String(x.id ?? x.sessionId ?? ''), observedAt: at };
  }
  return { stopped, intake: accountRate(list.map((x) => x.intake), now) };
}

/**
 * Each account's band: accountBand once over each account's own sessions, so that one account's stop never stands beside
 * another's limits. First the stopped accounts, the one that lifts first at the head (when work can go on); then by the
 * most used of the windows known, the highest first; then the accounts nothing is known of. The same standing is told
 * apart by the key, never by which session came first.
 * @param {{account?:string, id?:string, rateLimit?:object|null, intake?:object|null}[]} sessions accountBand's sessions,
 *   each with its account's key (src/core/partition.js accountKeyOf); those that name none are one account, ''
 * @param {number} now the caller's clock
 * @returns {{account:string, stopped:object|null, intake:object|null}[]}
 */
export function accountBands(sessions, now) {
  if (!finite(now)) throw new TypeError('accountBands needs now: the time is the caller\'s to give');
  const byAccount = new Map();
  for (const x of Array.isArray(sessions) ? sessions : []) {
    const account = String(x?.account ?? '');
    if (!byAccount.has(account)) byAccount.set(account, []);
    byAccount.get(account).push(x);
  }
  const lifts = (b) => b.stopped?.resetsAt ?? Number.MAX_VALUE;
  const used = (b) => Math.max(b.intake?.fiveHourPct ?? -1, b.intake?.sevenDayPct ?? -1);
  return [...byAccount].map(([account, list]) => ({ account, ...accountBand(list, now) }))
    .sort((a, b) => lifts(a) - lifts(b) || used(b) - used(a) || (a.account < b.account ? -1 : 1));
}
