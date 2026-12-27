// A session at a glance (D44, D46): one session in numbers and short words — its state and how that is known, its loudest
// signal, its own intention, the tool running, the evidence state, the desk's counts, the ids of its face (D99), in the
// tower's glance file the stop the tower holds for it (D85, glanceStopOf) — and never a command, a tool's input or anything
// a hook could take for the human's word: the glance is for display only (D44). What it keeps of a transcript (a title, the
// session's own words, a tool's name) is masked before it is cut, as every text that is persisted from a session is, and
// what the index had cut before loses the word that cut went through.
// The fleet made of these entries is src/core/fleet.js. No I/O and no clock.
import { redact, MASK } from './redact.js';
import { finite, count, clip, faceOf, glanceKind } from './fleet.js';

const TITLE_MAX = 80;
const INTENT_MAX = 120;
const RULE_MAX = 100;
const letters = (s) => (typeof s === 'string' ? (s.match(/\p{L}/gu) ?? []).length : 0);
/** Whether the index had cut a text before it came here: headline() cuts a title and what was said, with an ellipsis. */
const wasCut = (text, max) => text.length >= max - 1 && text.endsWith('…');
/**
 * A cut text without the word its cut went through: the head of a secret has no shape a mask knows. A word is a run of
 * ASCII characters, as a credential is; an address goes whole, for the password in it may be written in any script.
 * Empty where no other word is left. A mask that took the ellipsis with it is the end of the broken word.
 */
function whole(text) {
  let end = text.length - (text.endsWith(MASK) ? MASK.length : 1);
  while (end > 0 && text[end - 1] > ' ' && text[end - 1] <= '~') end -= 1;
  const word = text.slice(0, -1).search(/\S*$/);
  if (text.includes('://', word)) end = word;
  return text.slice(0, end).trim() ? `${text.slice(0, end)}…` : '';
}
/**
 * A session's text as the glance keeps it: masked first, then cut — a cut first could keep the head of a secret. One cut
 * before is masked as it came, for a mask may know a secret by the word after it, and again without the word it broke.
 */
function shown(text, max) {
  if (typeof text !== 'string') return '';
  const masked = redact(text);
  return clip(wasCut(text, max) ? redact(whole(masked)) : masked, max);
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
  const short = String(row.id ?? '').slice(0, 8);
  const title = typeof row.title === 'string' && row.title !== short && letters(row.title) >= 4 ? row.title : null;
  const context = { pct: finite(row.context?.pct) ? row.context.pct : null, window: finite(row.context?.window) ? row.context.window : null, exact: row.context?.windowInferred === false };
  return {
    id: String(row.id ?? ''),
    // Whose usage limits the session spends: its account's key, only where the overview tells accounts apart (Index#manyAccounts).
    ...(typeof row.account === 'string' ? { account: row.account } : {}),
    // What the session is called in a row of sessions: the name the human gave it, else its repository, else its project.
    label: shown(row.name || row.label || row.project || short, TITLE_MAX) || short,
    title: title ? shown(title, TITLE_MAX) || null : null,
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
