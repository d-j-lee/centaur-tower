// What the page reads of a long session without the whole of it (D38): a row per turn, the decisions the human and the
// session made, and a lite detail that carries those instead of every step and every command. The whole of a turn is
// one request away (turnOf). Pure: the story, the commands and the desk's records come in, plain data goes out.
import { EDIT_TOOLS, askKind, prToolOutcome } from './tools.js';
import { prRef, repoOf } from './refs.js';
import { asText, clip, firstLine } from './text.js';
import { agentCounts, jobsOf } from './jobs.js';
import { counts, evidenceFor, fileKeyOf, runOutcome, spelledPath } from './evidence.js';
import { cwdAt } from './session.js';
import { wakeKeyOf } from './story.js';

/** Rows the lite detail carries at once: older ones come a page at a time (`before`). */
export const INDEX_PAGE = 400;
const CHANGED_KEPT = 8;
const PHASES_KEPT = 12;
const PROMPT_HEAD = 300;
/** How much of a report a row carries: enough for its first section, folded, in the Reports tab. */
const REPORT_HEAD = 600;
const TITLE_KEEP = 160;
const DECISION_TEXT = 240;
const DECISIONS_KEPT = 200;
const FILES_KEPT = 50;
const COMMAND_HEAD = 200;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
/** A report cut at a line break before `max`, so the head is whole lines of markdown. */
function reportHead(text, max = REPORT_HEAD) {
  const s = asText(text);
  if (s.length <= max) return { text: s, length: s.length, cut: false };
  const at = s.lastIndexOf('\n', max);
  return { text: s.slice(0, at > max / 3 ? at : max), length: s.length, cut: true };
}

/** The leading and trailing compaction phases of a turn: what happened between it and its neighbours. */
function compactEdges(phases) {
  let lead = 0;
  while (lead < phases.length && phases[lead]?.src === 'compact') lead += 1;
  let trail = 0;
  while (trail < phases.length - lead && phases[phases.length - 1 - trail]?.src === 'compact') trail += 1;
  return { lead, trail };
}
const compactOf = (p) => (p ? { line: p.line ?? null, ts: p.start ?? null, preTokens: finite(p.preTokens) ? p.preTokens : null, trigger: asText(p.trigger) || null } : null);

/**
 * One row per turn: what the turn list shows and what tells the page a turn it has open changed.
 * @param {{turns:object[]}} story buildStory()
 * @param {{commands?:object[], seenAt?:number|null}} [o] commands: the session's (src/core/session.js) · seenAt: when the human last looked
 */
export function turnIndex(story, { commands = [], seenAt = null } = {}) {
  const turns = list(story?.turns);
  // Commands in line order, walked once alongside the turns: a turn owns the lines from its own to the next turn's.
  const runs = list(commands).filter(counts).sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  let k = 0;
  const looked = finite(seenAt) && seenAt > 0 ? seenAt : null;
  const rows = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const next = turns[i + 1];
    const phases = list(turn.phases);
    const { lead, trail } = compactEdges(phases);
    const prev = i > 0 ? list(turns[i - 1].phases) : [];
    const prevTrail = i > 0 ? compactEdges(prev).trail : 0;
    // A compaction between two turns is shown before the later one: the one the turn before ended on, or the one it opened with.
    const between = prevTrail ? prev[prev.length - 1] : lead ? phases[lead - 1] : null;
    const own = phases.slice(lead && !prevTrail ? lead : 0, next && trail ? phases.length - trail : phases.length);

    const checks = [];
    const end = next ? next.line : Infinity;
    while (k < runs.length && (runs[k].line ?? 0) < turn.line) k += 1;
    for (; k < runs.length && (runs[k].line ?? 0) < end; k += 1) {
      const c = runs[k];
      const at = checks.findIndex((x) => x.cat === c.category && !!x.elsewhere === (c.elsewhere === true));
      const check = c.elsewhere === true ? { cat: c.category, outcome: runOutcome(c), elsewhere: true } : { cat: c.category, outcome: runOutcome(c) };
      if (at >= 0) checks[at] = check; else checks.push(check);      // the latest run of a kind in this turn says how it stands
    }

    const changed = [];
    let changedMore = 0;
    const seen = new Set();
    for (const p of phases) for (const step of list(p.steps)) {
      if (step.cls !== 'edit') continue;
      for (const item of list(step.items)) {
        const file = asText(item.detail);
        if (item.err || !file || seen.has(file)) continue;
        seen.add(file);
        if (changed.length < CHANGED_KEPT) changed.push(file); else changedMore += 1;
      }
    }

    const stats = turn.stats ?? {};
    const final = turn.final && typeof turn.final === 'object' ? { line: turn.final.line ?? null, ...reportHead(turn.final.text) } : null;
    const prompt = asText(turn.prompt);
    const row = {
      n: turn.n, line: turn.line, start: turn.start, end: turn.end, human: turn.human === true, wake: turn.wake ?? null, state: turn.state,
      ms: finite(turn.ms) ? turn.ms : null,
      stats: { tools: stats.tools ?? 0, edits: stats.edits ?? 0, errors: stats.errors ?? 0 },
      prompt: prompt.length > PROMPT_HEAD ? clip(prompt, PROMPT_HEAD) : prompt, final,
      phases: own.slice(0, PHASES_KEPT).map((p) => {
        const phase = { title: p.title == null ? null : clip(p.title, TITLE_KEEP), src: p.src, errors: p.errors ?? 0 };
        if (p.denied) phase.denied = p.denied;
        return phase;
      }),
      changed, checks, compactBefore: compactOf(between),
      unread: looked !== null && finite(turn.end ?? turn.start) && (turn.end ?? turn.start) > looked,
    };
    if (stats.denied) row.stats.denied = stats.denied;
    if (turn.slash) row.slash = true;
    if (typeof turn.status === 'string' && turn.status) row.status = turn.status;      // how the task that woke it ended, or `handback`: a subagent's result woke it
    if (prompt.length > PROMPT_HEAD) row.promptLength = prompt.length;
    if (own.length > PHASES_KEPT) row.phasesMore = own.length - PHASES_KEPT;
    if (changedMore) row.changedMore = changedMore;
    if (stats.compactions) row.compactions = stats.compactions;
    rows.push(row);
  }
  return rows;
}

/**
 * Consecutive automatic turns (two or more) as one row: what started them, by kind — a background task's by how it ended
 * and a subagent's result apart from other messages, under the key of its words (story.js wakeKeyOf: 'task_done.failed',
 * 'peer.handback'), so a fold never counts a failed task's turn as a finished one's — and what a reader must not miss:
 * their errors and edits, the calls that did not run (`denied`, where there are any), and whether any moved since the human
 * last looked. Human turns, turns the tower woke (D93: they
 * hold the human's directives, never folded away — feed.js smallWake) and a lone automatic turn stay.
 * @returns {object[]} rows, some of them { auto: true, from, to, count, byKind, stats, unread, start, end, state, turns }
 */
export function foldAuto(rows) {
  const out = [];
  let run = [];
  // A turn the tower woke stands as a human turn does: a row of its own that cuts a run.
  const stands = (r) => r.human || r.wake === 'tower';
  const flush = () => {
    if (run.length >= 2) {
      const byKind = {};
      const stats = { tools: 0, edits: 0, errors: 0 };
      for (const r of run) {
        const kind = wakeKeyOf(r);
        byKind[kind] = (byKind[kind] ?? 0) + 1;
        for (const key of ['tools', 'edits', 'errors']) stats[key] += r.stats?.[key] ?? 0;
        if (r.stats?.denied) stats.denied = (stats.denied ?? 0) + r.stats.denied;
      }
      const last = run.at(-1);
      out.push({
        auto: true, from: run[0].n, to: last.n, count: run.length, byKind, stats, unread: run.some((r) => r.unread),
        start: run[0].start, end: last.end, state: last.state, line: run[0].line, turns: run.map((r) => r.n),
        compactBefore: run[0].compactBefore ?? null,
      });
    } else out.push(...run);
    run = [];
  };
  for (const r of list(rows)) {
    // A compaction before a turn is a row of its own on the page: an automatic run does not swallow it.
    if (!stands(r) && !(r.compactBefore && run.length)) { run.push(r); continue; }
    flush();
    if (!stands(r)) run.push(r); else out.push(r);
  }
  flush();
  return out;
}

/** The number of the turn a record line falls in (turns are in line order). */
function turnAtLine(turns, line) {
  if (!finite(line)) return null;
  let lo = 0;
  let hi = turns.length - 1;
  let found = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((turns[mid].line ?? 0) <= line) { found = turns[mid].n; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}
/** The number of the turn that was running at a time. */
function turnAtTime(turns, ts) {
  if (!finite(ts)) return null;
  let found = null;
  for (const t of turns) { if (finite(t.start) && t.start <= ts) found = t.n; else if (finite(t.start)) break; }
  return found;
}
/**
 * The turn a ledger row stands in, as the row's keys: the turn of its line in the session's own record or, with no line
 * there (null), the turn that was running at its time. That is an inference and the row says so (`refBy: 'time'`), as
 * does one whose line is that of a call whose basis is not `observed` (`guessed`). No key where the line is known, or no
 * turn is.
 */
function placeOf(turns, line, ts, guessed = false) {
  const ref = line !== null ? turnAtLine(turns, line) : turnAtTime(turns, ts);
  return ref !== null && (line === null || guessed) ? { ref, refBy: 'time' } : { ref };
}

// ── a stop (D85) ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A stop's statuses as the desk keeps them (design-truth §4.3). */
const STOP_STATUS = new Set(['armed', 'applied', 'ended', 'cancelled', 'expired']);

/**
 * What became of a stop, as the ledger and the terminal say it (D85), from the record alone: the desk's (design-truth
 * §4.3: status, appliedAt, agentHits, endedBy) with what the index adds of the transcript (src/store/index.js noteStop:
 * `seenAt` on the desk's record, `unreached` and `awaiting` on the detail's). The index is the one place that judges
 * whether the turn stopped — by counting the calls to the model after a hook took the stop, never by comparing the desk's
 * clock with the transcript's — and this only says it. What the record says of the hooks is what anything local could
 * have told the tower (D16): that a hook took the stop is "applied", never "stopped". The turn stopped where the index saw
 * it at rest with at most one call to the model after the take (seenAt). Taken and ended by a report, it stays as taken
 * while the index may still see that (awaiting); seen to run on, or not seen in time, it is unconfirmed. An end on an API
 * error is a turn that failed; one before any hook took it came first — unless a subagent's hook took it (agentHits):
 * then that subagent stopped on it and the main turn ended without it (`agentFirst`), never "the turn ended before the
 * stop reached it", since a stop a subagent obeyed has gone to the session and cannot be taken back (D46, Desk.cancelStop).
 * For the same reason one that ran out after a subagent's hook took it (`agentExpired`) was not withdrawn: the session's
 * own turn reached no hook point of its own in fifteen minutes, and the tower no longer waits for one. Nor was one that
 * denied the approval request waiting for the session when it was asked for (`settled`, `deniedExpired`): that denial
 * went to the hook (taking it back is refused, Desk.cancelStop), and what is known is only that it denied the request and
 * no hook point came in fifteen minutes, so the tower no longer waits. A subagent's taking is said first where both happened.
 * @param {object|null} stop the detail's `stop` (the desk's last record for the session, with the index's readings)
 * @returns {'requested'|'agent'|'applied'|'stopped'|'first'|'agentFirst'|'failed'|'unconfirmed'|'cancelled'|'expired'|'agentExpired'|'deniedExpired'|null}
 *   null: no stop, or a record of a shape not known here
 */
export function stopOutcome(stop) {
  if (!isObj(stop) || !STOP_STATUS.has(stop.status)) return null;
  const agent = finite(stop.agentHits) && stop.agentHits > 0;
  if (stop.status === 'armed') return agent ? 'agent' : 'requested';
  if (stop.status === 'expired') return agent ? 'agentExpired' : finite(stop.settled) && stop.settled > 0 ? 'deniedExpired' : 'expired';
  if (stop.status !== 'ended') return stop.status;
  if (stop.endedBy === 'stopFailure') return 'failed';
  if (!finite(stop.appliedAt)) return stop.endedBy === 'timeout' ? 'unconfirmed' : agent ? 'agentFirst' : 'first';
  if (finite(stop.seenAt)) return 'stopped';
  return stop.awaiting === true && stop.unreached !== true ? 'applied' : 'unconfirmed';
}

/**
 * What Claude Code itself says of a call it could not take stands in this tag, and no refusal was seen in it: the human's,
 * a hook's (the tower's own rejection of a plan among them) or a rule's (GROUND-TRUTH §2). One sent back before it ran
 * (`denied`) did not run, as its turn counts it; any other in the tag failed. Any other error of a question or a plan is
 * read as a refusal: how every refusal is written has not been measured, and one must never read as a failure.
 */
const OWN_ERROR = /^<tool_use_error>/;
const askOutcome = (kind, item) => (item.err ? (!OWN_ERROR.test(asText(item.head)) ? 'rejected' : item.denied ? 'notRun' : 'failed') : item.done || item.orphan === false && item.rl != null ? (kind === 'plan' ? 'approved' : 'answered') : 'open');

// ── an answer request (D91) ──────────────────────────────────────────────────────────────────────────────────────────

/** The decisions the human gives at the tower for each kind of answer request (design-answer §5.1). */
const ANSWER_DECISIONS = { question: ['answer'], plan: ['approve', 'reject'], permission: ['allow', 'deny'] };

/**
 * What became of an answer request (D91), as the ledger, the watch and the cockpit say it, from the record alone: the
 * desk's (design-answer §5.1: kind, decision, note, `stopped`) with the index's reading `applied` — the hook's `Answered`
 * telemetry for the request's id carried the desk's decision as its outcome. The index is the one place that ties the
 * hook's report to the desk's record, and this only says it (D46). A decision the tower holds is the tower's answer only
 * once the hook said it applied it (`tower`): the hook may have died before it heard it (Esc, Claude Code's timeout) or
 * never asked at all — a request any local process can post with a real tool call id read from the transcript (D16,
 * review-answer issue 12) — and then nothing the tower decided reached Claude Code (`decided`). A denial a stop gave is
 * the stop's (C4: `stopped`), never the human's. One the transcript resolved first was answered in the terminal
 * (`terminal`: settleElsewhere's `elsewhere`); one the human sent back is `handback`; one withdrawn for any other reason —
 * the hook's wait ran out or failed, Claude Code ended the hook, the session's turn or process ended before an answer
 * (settleElsewhere's `ended`: nobody answered it, in the terminal or here) — is `withdrawn`.
 * @param {object|null} a the desk's record of a question, a plan or a permission check, with the index's `applied`
 * @returns {'requested'|'tower'|'decided'|'stopped'|'terminal'|'handback'|'withdrawn'|null} null: not an answer request,
 *   or a record of a shape not known here
 */
export function answerOutcome(a) {
  if (!isObj(a) || !Object.hasOwn(ANSWER_DECISIONS, a.kind)) return null;
  const d = a.decision;
  if (d === null || d === undefined) return 'requested';
  if (d === 'deny' && a.stopped === true) return 'stopped';
  if (ANSWER_DECISIONS[a.kind].includes(d)) return a.applied === true ? 'tower' : 'decided';
  if (d === 'withdrawn') return a.note === 'elsewhere' ? 'terminal' : 'withdrawn';
  if (d === 'expired') return 'withdrawn';
  if (d === 'handback') return 'handback';
  return null;
}
/** Whether a record is one of the answer requests, a question, a plan or a permission check (not the gate's). */
const isAnswer = (a) => isObj(a) && Object.hasOwn(ANSWER_DECISIONS, a.kind);

// ── what left the machine ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What an MCP tool's call did to a pull request, once its result came and was not an error: 'opened' or 'merged'
 * (prToolOutcome), or null. Whether Claude Code links a PR opened this way (`prs`) is not known, so an opened one counts
 * as a create command does: only where the session has no links at all.
 * @returns {'opened'|'merged'|null}
 */
const prByTool = (x) => (isObj(x) && x.done === true && !x.err ? prToolOutcome(asText(x.name)) : null);
/** A command that ran and whose result marks no error, one that was cut off among them: what it sent is counted as having left the machine. */
const sent = (c) => isObj(c) && c.ok === true && c.denied !== true;
const HTTPS = /^https:\/\/\S+$/;
const NONE_SENT = Object.freeze([]);
/**
 * What a command sent off the machine — pushes, pull requests created or merged — as the command reader said it when the
 * session model took the command in (src/core/session.js, from analyzeCommand's `outbound` over the command as typed and
 * in the shell that ran it; CLAUDE.md rule 11). It is not read again here from the clipped, masked text the record shows.
 * @returns {{kind:string, remote?:string|null, branch?:string|null, force?:boolean, number?:number|null, repo?:string, auto?:boolean}[]}
 */
const outboundOf = (c) => (Array.isArray(c?.outbound) ? c.outbound : NONE_SENT);

/**
 * The ledger's rows for what left the machine: a push, one per turn and branch with how many there were (`n`) and
 * whether any was forced; a pull request opened (the first link Claude Code wrote for it, `prs`: firstLinks, and the row
 * says it is one, `linked`; or, where the session has no links at all, a create command or the MCP tool, which
 * `decisionsOf` finds in the story) and merged (a merge command, or the MCP tool). What a command sent whose call was cut
 * off (runOutcome `cut`) stands in a row that says so (`cut`): such pushes are counted apart from those that were not.
 * The subagents' commands that sent something (`sentByAgents`, the index's) count as the session's own do: their lines are
 * their own transcripts', so they fall in the turn running at their time (placeOf), and their rows say which subagent
 * (`agentId`).
 */
function outwardOf(turns, commands, prs, sentByAgents = []) {
  const out = [];
  const linked = firstLinks(prs);
  const pushes = new Map();
  const all = [...list(commands), ...list(sentByAgents).filter(isObj).map((c) => ({ ...c, line: null, agentId: asText(c.agentId) || null }))];
  for (const c of all) {
    const outbound = outboundOf(c);
    if (!outbound.length || !sent(c)) continue;
    const ts = finite(c.ts) ? c.ts : null;
    const line = finite(c.line) ? c.line : null;
    const place = placeOf(turns, line, ts);
    const by = c.agentId ? { agentId: c.agentId } : {};
    for (const o of outbound) {
      if (!isObj(o)) continue;
      const cut = runOutcome(c) === 'cut';
      if (o.kind === 'push') {
        const remote = asText(o.remote) || null;
        const branch = asText(o.branch) || null;
        const key = `${place.ref}\u0000${remote ?? ''}\u0000${branch ?? ''}\u0000${c.agentId ?? ''}\u0000${cut}`;
        const at = pushes.get(key);
        if (at) { at.n += 1; if (o.force === true) at.force = true; continue; }
        const entry = { ts, kind: 'push', line, text: branch, outcome: null, ...place, remote, n: 1, ...by };
        if (o.force === true) entry.force = true;
        if (cut) entry.cut = true;
        pushes.set(key, entry);
        out.push(entry);
      } else if (o.kind === 'pr_merge' || (o.kind === 'pr_create' && !linked.length)) {
        const merged = o.kind === 'pr_merge';
        const entry = { ts, kind: 'pr', line, text: null, outcome: merged ? 'merged' : 'opened', ...place, number: merged && Number.isSafeInteger(o.number) ? o.number : null, repo: asText(o.repo) || null, ...by };
        if (cut) entry.cut = true;
        out.push(entry);
      }
    }
  }
  for (const p of linked) {
    const ts = linkTime(p);
    const line = finite(p.l) ? p.l : finite(p.line) ? p.line : null;
    const url = typeof p.url === 'string' && HTTPS.test(p.url) ? p.url : null;
    out.push({ ts, kind: 'pr', line, text: null, outcome: 'opened', ...placeOf(turns, line, ts), number: p.number, repo: repoOf(p), url, linked: true });
  }
  return out;
}

/**
 * What was decided in this session, in time order: the human's prompts and steers, the items they queued (with what
 * became of them), the approval requests they settled or that went back to the terminal (with the reason, as a code
 * the page words), north stars they pinned, the questions and plans the session put to them, compactions, and what left
 * the machine (outwardOf): pushes (`push`, with the branch as its text) and pull requests opened and merged (`pr`, with
 * its number and `repo`, each null where nothing said it, and `showRepo` on all of them where they name two repositories
 * or more: a number alone would not say which), and the human's stop of a turn (`stop`, D85: what became of it,
 * stopOutcome, at the time it was asked; the desk keeps the last one only). An approval a stop denied came to `stopped`
 * (the desk's `stopped`), never to the human's denial. A row of a request whose call the detail read carries how that call
 * ended (`came`, src/core/outcome.js callOutcome), which is never the request's outcome. A row of a directive the record
 * shows read carries what stands in the record after it (`after`, outcome.js afterDirectives): one the desk says was
 * delivered, or no longer holds. One handed to a wake whose marker is not seen, not confirmed or pasted by hand carries none.
 * Each row has the turn it stands in (`ref`), and says where that turn is an inference (`refBy`, placeOf): a stop, a north
 * star, a link whose record has no line and what a subagent did are matched by their time. So is an approval, unless its
 * call was found in the session's own record: then it stands in the turn of that call, known where the request named the
 * call by its id (`came.basis` observed), one that still runs too, and an inference where the call was found by its text
 * or its end was not recorded (`no_end`, which has no basis).
 * An answer request (D91) is no row of its own when it was a question or a plan: the transcript's row says what came of
 * it, and where the tower's answer was the one the hook applied (answerOutcome `tower`), that row says so (`via: 'tower'`,
 * by whom, and the request's id) — one decision, one row. A permission check is an approval row of its kind
 * (`apKind: 'permission'`), with the desk's decision as its outcome, and `via: 'tower'` where the hook applied it; one the
 * tower decided that no hook said it applied has no outcome (answerOutcome `decided`: nothing says it was allowed).
 * @param {{intents?:object[], story?:{turns:object[]}, directives?:object[], approvalsDecided?:object[], northStar?:object|null,
 *   directivesAfter?:{id:string, after:object}[], commands?:object[], prs?:object[], sentByAgents?:object[],
 *   stop?:object|null}} o directivesAfter: what followed each directive the session read, from the detail · commands: the
 *   session's (src/core/session.js) · prs: its pull-request links · sentByAgents: its subagents' commands that sent
 *   something, {ts, ok, denied, interrupted, background, outbound, agentId} · stop: the detail's stop (the desk's last of
 *   the session, with the index's readings)
 * @returns {{ts:number|null, kind:string, line:number|null, text:string|null, outcome:string|null, ref:number|null, refBy?:'time', reason?:string|null, id?:string, agentId?:string}[]}
 */
export function decisionsOf({ intents = [], story = null, directives = [], directivesAfter = [], approvalsDecided = [], northStar = null, commands = [], prs = [], sentByAgents = [], stop = null } = {}) {
  const turns = list(story?.turns);
  const out = [];
  const linked = firstLinks(prs).length > 0;
  // The questions and plans the tower answered, by the tool call each answered: the transcript's row of that call says so.
  const atTower = new Map();
  for (const a of list(approvalsDecided)) {
    if (isAnswer(a) && a.kind !== 'permission' && typeof a.toolUseId === 'string' && a.toolUseId && answerOutcome(a) === 'tower') atTower.set(a.toolUseId, a);
  }
  for (const i of list(intents)) {
    if (!isObj(i)) continue;
    out.push({ ts: finite(i.ts) ? i.ts : null, kind: i.queued ? 'steer' : 'prompt', line: finite(i.line) ? i.line : null, text: clip(i.text, DECISION_TEXT), outcome: null, ref: turnAtLine(turns, i.line) });
  }
  // A directive the story shows delivered: where it landed, by its id.
  const landed = new Map();
  for (const t of turns) for (const p of list(t.phases)) {
    if (p.src === 'directive') {
      const id = list(p.directives)[0] ?? null;
      const entry = { ts: finite(p.start) ? p.start : null, line: finite(p.line) ? p.line : null, ref: t.n, text: p.text ?? p.title ?? null };
      if (id && !landed.has(id)) landed.set(id, entry);
      else if (!id) out.push({ ...entry, kind: 'directive', text: clip(entry.text, DECISION_TEXT), outcome: 'delivered' });
    }
    if (p.src === 'compact') out.push({ ts: finite(p.start) ? p.start : null, kind: 'compact', line: finite(p.line) ? p.line : null, text: null, outcome: asText(p.trigger) || null, ref: t.n, tokens: finite(p.preTokens) ? p.preTokens : null });
    for (const step of list(p.steps)) for (const item of list(step.items)) {
      const pr = prByTool(item);
      if (pr === 'merged' || (pr === 'opened' && !linked)) out.push({ ts: finite(item.t) ? item.t : null, kind: 'pr', line: finite(item.l) ? item.l : null, text: null, outcome: pr, ref: t.n, number: item.pr?.number ?? null, repo: item.pr?.repo ?? null });
      const kind = askKind(item.name);
      if (!kind) continue;
      const text = kind === 'plan' ? firstLine(item.detail, DECISION_TEXT) : clip(item.label, DECISION_TEXT);
      const row = { ts: finite(item.t) ? item.t : null, kind, line: finite(item.l) ? item.l : null, text, outcome: askOutcome(kind, item), ref: t.n };
      const tower = typeof item.id === 'string' && item.id ? atTower.get(item.id) : undefined;
      if (tower && tower.kind === kind) Object.assign(row, { via: 'tower', by: tower.decidedBy ?? null, id: tower.id ?? undefined });
      out.push(row);
    }
  }
  const followed = new Map(list(directivesAfter).filter((x) => isObj(x) && isObj(x.after)).map((x) => [x.id, x.after]));
  for (const d of list(directives)) {
    if (!isObj(d)) continue;
    const at = landed.get(d.id);
    landed.delete(d.id);
    const ts = finite(d.deliveredAt) ? d.deliveredAt : finite(d.queuedAt) ? d.queuedAt : at?.ts ?? null;
    // The desk's word is the outcome: one handed to a wake waiter (via 'Wake', D93) says so, and comes to 'woken' while
    // its marker is not seen in the record (inferred, C25) or 'unconfirmed' — never 'delivered' until the record shows it.
    const row = { ts, kind: d.when === 'turnEnd' ? 'queued' : 'directive', line: at?.line ?? null, text: clip(d.text, DECISION_TEXT), outcome: asText(d.status) || null, ref: at?.ref ?? null, reason: asText(d.heldWhy) || null, id: d.id };
    if (d.via === 'Wake') row.via = 'Wake';
    if (at && d.status === 'delivered' && followed.has(d.id)) row.after = followed.get(d.id);
    out.push(row);
  }
  for (const [id, at] of landed) {
    const row = { ts: at.ts, kind: 'directive', line: at.line, text: clip(at.text, DECISION_TEXT), outcome: 'delivered', ref: at.ref, id };
    if (followed.has(id)) row.after = followed.get(id);
    out.push(row);
  }
  for (const a of list(approvalsDecided)) {
    if (!isObj(a)) continue;
    // A question or a plan is told by the transcript's row of its tool call (above).
    if (isAnswer(a) && a.kind !== 'permission') continue;
    const ts = finite(a.decidedAt) ? a.decidedAt : finite(a.requestedAt) ? a.requestedAt : null;
    // A withdrawal's note is the tower's or the hook's reason (a code the page words); a denial's is the human's own words.
    // One the gate stepped aside from because nobody watched (`passed`) did not go back to the terminal: its own outcome.
    const back = a.decision === 'withdrawn' || a.decision === 'expired';
    // A permission check the tower decided that no hook said it applied (answerOutcome 'decided') claims no outcome: the
    // decision may never have reached Claude Code, and the watch says nothing of it either (D46). Who decided stays.
    const unapplied = isAnswer(a) && answerOutcome(a) === 'decided';
    const outcome = unapplied ? null : a.decision === 'deny' && a.stopped === true ? 'stopped' : a.decision === 'withdrawn' && a.note === 'passed' ? 'passed' : asText(a.decision) || null;
    // How the call it was about ended, as the index read it (src/core/outcome.js callOutcome); no key where nothing is said.
    const came = a.decision && isObj(a.came) ? a.came : null;
    // The turn of that call, where it is in this session's own record: a subagent's line is of another.
    const line = came && finite(came.line) && !a.agentId ? came.line : null;
    const row = { ts, kind: 'approval', line: null, text: clip(a.head ?? a.command ?? (isAnswer(a) ? a.text : undefined), DECISION_TEXT), outcome, ...placeOf(turns, line, a.requestedAt ?? ts, came?.basis !== 'observed'), reason: back ? asText(a.note) || null : null, id: a.id ?? undefined, rule: a.rule ?? null, by: a.decidedBy ?? null };
    // Claude Code's own permission check, answered at the tower (D91): its kind, and whether the hook applied the decision.
    if (isAnswer(a)) Object.assign(row, { apKind: 'permission', ...(answerOutcome(a) === 'tower' ? { via: 'tower' } : {}) });
    if (came) row.came = came;
    out.push(row);
  }
  if (isObj(northStar) && northStar.source !== 'first-prompt' && asText(northStar.text)) {
    const ts = finite(northStar.updatedAt) ? northStar.updatedAt : null;
    out.push({ ts, kind: 'north', line: null, text: clip(northStar.text, DECISION_TEXT), outcome: asText(northStar.source) || null, ...placeOf(turns, null, ts) });
  }
  const stopped = stopOutcome(stop);
  if (stopped) {
    const at = finite(stop.requestedAt) ? stop.requestedAt : null;
    const open = stop.status === 'armed' || stop.status === 'applied';
    out.push({ ts: at, kind: 'stop', line: null, text: null, outcome: stopped, ...placeOf(turns, null, at), via: asText(stop.appliedVia) || null, by: asText(stop.by) || null,
      id: asText(stop.id) || undefined, ...(open && stop.unreached === true ? { unreached: true } : {}) });
  }
  out.push(...outwardOf(turns, commands, prs, sentByAgents));
  const pulls = out.filter((d) => d.kind === 'pr');
  if (new Set(pulls.filter((d) => d.repo).map((d) => d.repo.toLowerCase())).size > 1) for (const d of pulls) d.showRepo = true;
  // In time order; what has no time keeps its place among its own kind, at the start.
  return out.map((d, i) => [d, i]).sort((a, b) => (a[0].ts ?? -Infinity) - (b[0].ts ?? -Infinity) || a[1] - b[1]).map(([d]) => d);
}

/** What an approval request of this session shows outside the band: its head (D41), never the whole command. */
function approvalHead(a) {
  const command = asText(a.command);
  return {
    id: a.id ?? null, sessionId: a.sessionId ?? null, rule: a.rule ?? null, why: a.why ?? null, tool: a.tool ?? null, agentId: a.agentId ?? null,
    requestedAt: a.requestedAt ?? null, deadline: a.deadline ?? null, head: command.slice(0, COMMAND_HEAD), length: command.length,
    lines: command ? command.split('\n').length : 0,
  };
}

/**
 * A job as a list shows it: what it is, how it stands, on what basis, since when — no phases, no agents, no output. A
 * monitor says how many events it reported and when the last came (not what it said), a shell how many bytes its
 * output holds as the store last asked the disk (`outputBytes`, not what it says): the Jobs tab reads again when those
 * move.
 */
const jobHead = (j) => {
  if (!isObj(j)) return null;
  const head = { taskId: j.taskId ?? null, status: j.status ?? null, basis: j.basis ?? null, startTs: j.startTs ?? null, endTs: j.endTs ?? null };
  if (j.runId !== undefined) Object.assign(head, { runId: j.runId, label: clip(j.label, TITLE_KEEP), lostInRestart: j.lostInRestart === true });
  if (j.cmd !== undefined) Object.assign(head, { cmd: clip(j.cmd, COMMAND_HEAD), desc: clip(j.desc, TITLE_KEEP), exit: j.exit ?? null, outputBytes: Number.isSafeInteger(j.outputBytes) ? j.outputBytes : null });
  else if (j.desc !== undefined) head.desc = clip(j.desc, TITLE_KEEP);
  if (j.events !== undefined) Object.assign(head, { events: Number.isInteger(j.events) ? j.events : 0, lastEventTs: j.lastEventTs ?? null });
  return head;
};

/** The story's plain-English words for a task wake that finished (src/core/story.js): the page's default reading of one. */
const TASK_DONE = 'background task finished';

/**
 * A row as the lite detail sends it: what is null, false, zero or empty is left out (the page reads a missing field as
 * that), so a long session's index costs what its turns say, not what they could say. `unread` is left to the page,
 * which compares `end` with the detail's `seenAt` and with when it last showed the session itself.
 */
function slimRow(r) {
  const out = { n: r.n, line: r.line, start: r.start, end: r.end };
  if (r.state !== 'done') out.state = r.state;
  // A turn nobody typed has no words of its own: the page words it from `wake` — a task's from how it ended, which only
  // the tower's plain-English fallback says when the turn carries no `status`.
  if (r.human || !r.wake || (r.wake === 'task_done' && !r.status && r.prompt !== TASK_DONE)) out.prompt = r.prompt;
  if (r.human) out.human = true;
  if (r.wake) out.wake = r.wake;
  if (r.status) out.status = r.status;
  if (r.slash) out.slash = true;
  const stats = {};
  for (const [k, v] of Object.entries(r.stats ?? {})) if (v) stats[k] = v;
  if (Object.keys(stats).length) out.stats = stats;
  if (r.final) out.final = r.final.cut ? { text: r.final.text, length: r.final.length, cut: true } : { text: r.final.text };
  // A turn of one plain intention is its prompt and its report; a row names the phases of a turn that had several, and
  // always the human's words inside it (a steer, a directive) and a phase that failed — at most three.
  const telling = (p) => p.errors || p.src === 'steer' || p.src === 'directive';
  const named = r.phases.length > 1 ? r.phases : r.phases.filter(telling);
  const phases = named.slice(0, 3).map((p) => Object.fromEntries(Object.entries({ title: p.title, src: p.src, errors: p.errors }).filter(([, v]) => v !== null && v !== undefined && v !== 0)));
  if (phases.length) out.phases = phases;
  if (r.phases.length > 1 && (r.phases.length > phases.length || r.phasesMore)) out.phasesMore = r.phases.length - phases.length + (r.phasesMore ?? 0);
  if (r.changed.length) out.changed = r.changed;
  if (r.changedMore) out.changedMore = r.changedMore;
  if (r.checks.length) out.checks = r.checks;
  if (r.compactBefore) out.compactBefore = r.compactBefore;
  if (r.compactions) out.compactions = r.compactions;
  if (r.promptLength) out.promptLength = r.promptLength;
  return out;
}
/** A file as the deck's lists show it: the path and what was done to it. */
const fileHead = (f) => {
  if (!isObj(f)) return null;
  const out = { path: f.path };
  for (const key of ['reads', 'edits', 'writes', 'added', 'removed']) if (f[key]) out[key] = f[key];
  out.last = f.last ?? null;
  return out;
};
/** The latest check run of each kind, in the order they ran. */
function latestRuns(runs) {
  const all = list(runs).filter(isObj);
  const last = new Map(all.map((r, i) => [r.category, i]));
  return all.filter((r, i) => last.get(r.category) === i);
}
/** A decision as the lite detail sends it: no null fields. */
/** A clipped text without the mark clip() ends it with. */
const unclipped = (s) => { const t = asText(s); return t.endsWith('…') ? t.slice(0, -1) : t; };
/** Two clippings of one prompt (the row's and the ledger's): the shorter starts the longer. */
function samePrompt(a, b) {
  const x = unclipped(a);
  const y = unclipped(b);
  if (!x || !y) return x === y;
  return x.length <= y.length ? y.startsWith(x) : x.startsWith(y);
}

const slimDecision = (d) => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null && v !== undefined));

/**
 * How many of the session's edit and write calls wait for no result any more: its result came, an error or not, or the
 * session stopped waiting for it. The story's steps of edit calls count their calls and the ones still open: a call
 * leaves the open ones once, and none comes back, so this only grows.
 */
const settledEdits = (turns) => {
  let n = 0;
  for (const turn of turns) for (const phase of list(turn?.phases)) for (const step of list(phase?.steps)) {
    if (step?.cls === 'edit' && finite(step.count) && finite(step.open)) n += step.count - step.open;
  }
  return n;
};

/**
 * The detail a page reads on every change: the summary and the deck's facts, the turn index (a page of it), the last
 * turn whole, the decisions, the evidence without every run, job heads, the top files and its subagents' — and no
 * commands, no steps of older turns, no subagent rows (the full detail, one request away, has those).
 * @param {object} detail Index.detail()
 * @param {{before?:number, limit?:number}} [o] before: rows of turns numbered below this · limit: rows at most
 */
export function liteOf(detail, { before = null, limit = INDEX_PAGE } = {}) {
  if (!isObj(detail)) return null;
  // Left out besides: what the page does not read of the summary (the tool counts, the board's score, the headlines of
  // the intent and the pin) or reads elsewhere here (usage holds the tokens, northStarFull the pin), and the session's own
  // counted files (filesOwn), which the Workspace route and the cockpit read from the full detail. What followed each
  // directive (directivesAfter) is in the ledger's rows.
  const { story, commands, files, intents, evidenceDetail, jobs, approvals, taskLog, agents, background, tools, sentByAgents, directivesAfter, filesDistinct, filesByAgents, filesByAgentsSettled, filesOwn: _filesOwn, tokens: _tokens, intent: _intent, northStar: _northStar, score: _score, ...rest } = detail;
  const turns = list(story?.turns);
  const all = turnIndex(story, { commands, seenAt: detail.seenAt });
  const below = finite(Number(before)) && Number(before) > 0 ? all.filter((r) => r.n < Number(before)) : all;
  const size = Number.isInteger(limit) && limit > 0 ? limit : INDEX_PAGE;
  const index = below.slice(-size);
  const folds = foldAuto(index).filter((r) => r.auto).map(({ turns: _t, compactBefore: _c, line: _l, ...fold }) => fold);
  const shown = new Map(index.map((r) => [r.n, r.prompt]));
  // A prompt whose row is on this page is in the ledger as that row (the page puts the human rows in it): the ledger
  // carries the prompts of older turns only, and everything else. The row and the ledger clip a prompt at different
  // lengths, so the two are the same prompt when one clipped text starts the other.
  const decisions = decisionsOf({ intents, story, directives: detail.directives, directivesAfter, approvalsDecided: detail.approvalsDecided, northStar: detail.northStarFull, commands, prs: detail.prs, sentByAgents,
    stop: detail.stop ?? null })
    .filter((d) => !(d.kind === 'prompt' && d.ref !== null && shown.has(d.ref) && samePrompt(shown.get(d.ref), d.text))).map(slimDecision);
  const ev = isObj(evidenceDetail) ? evidenceDetail : {};
  const filesList = list(files);
  const agentFiles = list(filesByAgents);
  // Counted as every line counts them (agentCounts): running is what keeps the session at work (atWork).
  const counted = agentCounts(list(agents), { since: detail.lastPromptTs });
  const lite = {
    ...rest,
    agents: { total: counted.total, running: counted.running },
    story: { index: index.map(slimRow), folds, last: turns.at(-1) ?? null, total: turns.length, more: below.length > index.length },
    decisions: decisions.slice(-DECISIONS_KEPT),
    // Of the check runs, the latest of each kind, in the order they ran (the deck's table of checks), and the run the
    // state rests on as evidenceFor names it (`restsOn`, src/core/evidence.js restingRun): the deck's gauge names that
    // one. An unclear state's is also `unclearRun`, the run the deck asks to run again.
    evidence: {
      state: ev.state ?? null, checks: ev.checks ?? {}, passed: ev.passed ?? [], last: ev.last ?? null, editsAfter: ev.editsAfter ?? 0, runs: latestRuns(ev.runs),
      restsOn: ev.restsOn ?? null,
      unclearRun: ev.state === 'unclear' ? ev.unclearRun ?? null : null,
    },
    files: filesList.slice(0, FILES_KEPT).map(fileHead),
    filesTotal: filesList.length,
    // The files its subagents changed, those the session changed too among them: the first ones, how many there are, and
    // how many of the subagents' edits of them have their result, which moves when one comes in a later scan than its call.
    filesByAgents: agentFiles.slice(0, FILES_KEPT),
    filesByAgentsTotal: agentFiles.length,
    // How many files the two lists name before they are cut, one that both name counted once (distinctFilesOf).
    ...(finite(filesDistinct) ? { filesDistinct } : {}),
    filesByAgentsSettled: finite(filesByAgentsSettled) ? filesByAgentsSettled : 0,
    // Two counts that only grow, kept apart so that neither takes back what the other adds: the edit and write calls the
    // session made, those whose result was an error included (the tool tally counts a call when it is made and takes
    // none back, where a file's own counts take back one that failed; without a tally, the files' own counts), and how
    // many of them have their result (settledEdits()). The Workspace tab reads an open file again when either moves: when
    // a call of it is made, below the top FILES_KEPT too, and when its result comes, in the same scan or a later one,
    // failed or done (its edits panel then says so, where it said the call waited for its result).
    fileCalls: isObj(tools) ? [...EDIT_TOOLS].reduce((sum, name) => sum + (finite(tools[name]) ? tools[name] : 0), 0)
      : filesList.reduce((sum, f) => sum + (finite(f?.edits) ? f.edits : 0) + (finite(f?.writes) ? f.writes : 0), 0),
    fileSettled: settledEdits(turns),
    commandsTotal: list(commands).length,
    approvals: list(approvals).filter(isObj).map(approvalHead),
  };
  if (decisions.length > DECISIONS_KEPT) lite.decisionsMore = decisions.length - DECISIONS_KEPT;
  if (isObj(jobs)) {
    // Counts and heads: the Jobs tab reads the whole of them from its own route.
    const open = (j) => j?.status === 'running' || j?.status === 'unknown';
    lite.jobs = {
      counts: jobs.counts ?? null, restartAt: jobs.restartAt ?? null,
      runs: list(jobs.runs).map(jobHead),
      shells: list(jobs.shells).filter(open).map(jobHead),
      monitors: list(jobs.monitors).filter(open).map(jobHead),
    };
  }
  return lite;
}

/**
 * One whole turn, by its number, or null. Turn 0 is the work before the first prompt (a resumed or continued session's,
 * src/core/story.js): the turns are numbered from 1 otherwise, so a turn sits at its number less one, or at its number.
 */
export function turnOf(detail, n) {
  const k = typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : n;
  if (!isObj(detail) || !Number.isInteger(k) || k < 0) return null;
  const turns = list(detail.story?.turns);
  for (const at of [turns[k - 1], turns[k]]) if (at && at.n === k) return at;
  return turns.find((t) => t.n === k) ?? null;
}

// ── since the human last looked ──────────────────────────────────────────────────────────────────────────────────────

/**
 * What wakes a turn nobody typed, as the field contract names it (normalize.js wakeKind), and the tower's wake waiter
 * (`tower`, D93: story.js knows its reminder by its words).
 */
const AUTO_KINDS = ['ci_review', 'monitor', 'restart', 'task_done', 'peer', 'tower', 'other'];
/** The kinds before those six (task, peer, schedule, other): a task that reported back is one that is done; the rest are other. */
const WAKE_BEFORE = { task: 'task_done' };
const wakeKey = (kind) => (AUTO_KINDS.includes(kind) ? kind : Object.hasOwn(WAKE_BEFORE, kind) ? WAKE_BEFORE[kind] : 'other');
/** How a run ended, as the counts say it: a run the session or its limit stopped is killed. */
const RUN_ENDS = { completed: 'completed', failed: 'failed', killed: 'killed', stopped: 'killed', lost: 'lost' };

const newCounts = () => ({
  turns: { human: 0, auto: Object.fromEntries(AUTO_KINDS.map((k) => [k, 0])) }, compactions: 0,
  runsEnded: { completed: 0, failed: 0, killed: 0, lost: 0 }, filesChanged: 0, filesAtLeast: false, outbound: { push: 0, pr: 0 }, rateLimited: 0,
});

/**
 * Since when "since" counts: the later of when the human last looked at the session (the tower's `seenAt`) and when they
 * last spoke to it (`lastPromptTs`, a prompt or a message typed mid-turn). One baseline for every surface (D65).
 * @param {number|null} seenAt @param {{lastPromptTs?:number|null}|null} session
 * @returns {number|null} null when the human has done neither
 */
export function sinceBaseline(seenAt, session) {
  const seen = finite(seenAt) && seenAt > 0 ? seenAt : null;
  const prompt = finite(session?.lastPromptTs) && session.lastPromptTs > 0 ? session.lastPromptTs : null;
  if (seen === null) return prompt;
  return prompt === null ? seen : Math.max(seen, prompt);
}

/** The session as it stood at `from`, for evidenceFor: its commands and changes up to then (by their times). */
const asOf = (session, from) => ({
  commands: list(session.commands).filter((c) => isObj(c) && !(finite(c.ts) && c.ts > from)),
  changes: list(session.changes).filter((c) => isObj(c) && !(finite(c.t) && c.t > from)),
});
const extraAsOf = (extra, from) => (isObj(extra) ? {
  runs: list(extra.runs).filter((r) => isObj(r) && !(finite(r.ts) && r.ts > from)),
  changes: list(extra.changes).filter((t) => !(finite(t) && t > from)),
} : null);
/**
 * The first link Claude Code wrote for each pull request (`prs`, the session model's): when the PR was opened. One is told
 * from another by its repository and number (prRef); a link that names no repository, not even in its address, by its
 * number alone, and it is never taken for one whose repository is known.
 */
const firstLinks = (prs) => {
  const seen = new Set();
  return list(prs).filter((p) => {
    if (!isObj(p) || !Number.isSafeInteger(p.number)) return false;
    const key = prRef({ repo: repoOf(p), number: p.number }) ?? `#${p.number}`;
    return !seen.has(key) && seen.add(key);
  });
};
const linkTime = (p) => (finite(p.t) ? p.t : finite(p.ts) ? p.ts : null);

/** Is the time `t` after `from`? Where `from` is null everything is; otherwise an unknown time is not. */
const later = (t, from) => from === null || (finite(t) && t > from);

/**
 * What the file of a change is called, kept with the change once its session's files were listed (changedRowsOf): its
 * `key` (fileKeyOf) and, for a change a row took its path from, the whole path as the list says it (`abs`, spelledPath).
 * Neither moves: a change's path is written once, and its directory is the one of its line (cwdAt), which a later record
 * cannot come before, whatever its clock says. A change taken back takes its names along. Nothing is kept for a session
 * nobody opened: the names take about as much room as the change itself.
 */
const NAMES = new WeakMap();
const LISTED = new WeakSet();      // the session models whose files were listed

/** The names of a session's own change; null for a shell command's, which names no file. */
function ownNames(session, c) {
  const { p } = c;
  if (typeof p !== 'string' || !p) return null;
  const names = { key: fileKeyOf(p, cwdAt(session, c.l)), abs: null };
  if (LISTED.has(session)) NAMES.set(c, names);
  return names;
}

/** The key of the file a session's own change names (fileKeyOf), kept or worked out; null for a shell command's, which names none. */
export const changeKeyOf = (session, c) => (NAMES.get(c) ?? ownNames(session, c))?.key ?? null;

/**
 * Walks the changes after `from` (all of them where it is null) that a count of files is made of: the session's own that
 * name a file, from the newest back to the first one at or before `from`, then its subagents' (`extra.touched`, which
 * come in no order of time).
 * @param {(key:string|null, change:object, theirs:boolean)=>void} visit `key`: the file's (fileKeyOf); null for a
 *   subagent's shell command, which changed files and names none · `theirs`: is the change a subagent's?
 */
function eachChange(session, from, extra, visit) {
  const changes = list(session?.changes);
  for (let i = changes.length - 1; i >= 0; i -= 1) {
    const c = changes[i];
    if (!isObj(c)) continue;
    if (from !== null && finite(c.t) && c.t <= from) break;
    if (!later(c.t, from)) continue;
    const names = NAMES.get(c) ?? ownNames(session, c);
    if (names) visit(names.key, c, false);
  }
  for (const c of isObj(extra) ? list(extra.touched) : []) if (isObj(c) && later(c.t, from)) visit(c.key ?? null, c, true);
}

/** The whole path of the file a change names, as a list of files says it (spelledPath): worked out once, and kept. */
function listedPath(session, c, key, theirs) {
  let names = NAMES.get(c);
  if (!names) NAMES.set(c, names = { key, abs: null });
  return names.abs ??= theirs ? spelledPath(c.path) : spelledPath(c.p, cwdAt(session, c.l));
}

/**
 * The project files a session and its subagents changed after `from`: how many, and the lines the edits added and removed
 * (a notebook edit, NotebookEdit, has no line count and adds 0).
 * The session's own are the ones its changes name (session.js): an Edit or a Write that did not fail, and not of a scratch
 * file. One file is one however it is spelled and whoever changed it. A shell command names no file, so what it changed is
 * not in `n`; one that changes files and was not denied makes `n` a floor (`atLeast`), whether it ended, failed (it may
 * have written before it stopped) or has no result yet.
 * @param {object|null} session @param {number|null} [from]
 * @param {{touched?:{t:number|null, key:string|null, added:number, removed:number}[]}|null} [extra] what its subagents changed
 * @returns {{n:number, added:number, removed:number, atLeast:boolean}}
 */
export function changedFilesOf(session, from = null, extra = null) {
  const since = finite(from) ? from : null;
  const files = new Set();
  const out = { n: 0, added: 0, removed: 0, atLeast: false };
  eachChange(session, since, extra, (key, c) => {
    if (key === null) { out.atLeast = true; return; }
    files.add(key);
    out.added += num(c.added); out.removed += num(c.removed);
  });
  out.n = files.size;
  const commands = list(session?.commands);
  for (let i = commands.length - 1; i >= 0 && !out.atLeast; i -= 1) {
    const c = commands[i];
    if (!isObj(c)) continue;
    if (since !== null && finite(c.ts) && c.ts <= since) break;
    if (later(c.ts, since) && c.mutating === true && c.denied !== true) out.atLeast = true;
  }
  return out;
}

/** The most changed first; of two changed as often, the one changed last. */
const byChanges = (a, b) => (b.edits + b.writes) - (a.edits + a.writes) || (b.last ?? 0) - (a.last ?? 0);

/**
 * The files changedFilesOf(session, null, extra) counts, by name: a row for each the session changed itself (`own`) and
 * for each its subagents changed (`byAgents`), the most changed first. A file both changed has a row in each. The session
 * model's own list of files (`files`) is no such list: it keeps a path relative to where the session stood, so one row
 * there can be two files, and two rows one file.
 * @param {object|null} session @param {{touched?:object[]}|null} [extra] what its subagents changed (the index's delegatedWork)
 * @returns {{own:{abs:string, edits:number, writes:number, added:number, removed:number, last:number|null, line:number}[],
 *   byAgents:{abs:string, edits:number, writes:number, added:number, removed:number, last:number|null, agents:number}[]}}
 *   abs: the whole path as the session's latest change of it spelled it, or the first of a subagent's (one no directory
 *   places stays as written) · last: when it was last changed · line: the session's last change of it · agents: how many
 *   subagents changed it
 */
export function changedRowsOf(session, extra = null) {
  if (isObj(session)) LISTED.add(session);
  const own = new Map();
  const byAgents = new Map();
  eachChange(session, null, extra, (key, c, theirs) => {
    if (key === null) return;
    const rows = theirs ? byAgents : own;
    let row = rows.get(key);
    if (!row) {
      row = { abs: listedPath(session, c, key, theirs), edits: 0, writes: 0, added: 0, removed: 0, last: null };
      if (theirs) row.agents = new Set(); else row.line = c.l;
      rows.set(key, row);
    }
    row[c.write === true ? 'writes' : 'edits'] += 1;
    row.added += num(c.added); row.removed += num(c.removed);
    if (finite(c.t) && (row.last === null || c.t > row.last)) row.last = c.t;
    if (theirs) row.agents.add(c.agentId);
  });
  return { own: [...own.values()].sort(byChanges), byAgents: [...byAgents.values()].map((row) => ({ ...row, agents: row.agents.size })).sort(byChanges) };
}

/**
 * How many files the session read or changed and its subagents changed, each counted once: those changedFilesOf(session,
 * null, extra) counts, and those of the session model's own list (`files`), which holds what it only read and its scratch
 * files too. A path that list keeps relative is taken from the directory of the file's last touch, and one file is told
 * from another as the count of changed files tells it (fileKeyOf).
 * @param {object|null} session @param {{touched?:object[]}|null} [extra] what its subagents changed (the index's delegatedWork)
 */
export function distinctFilesOf(session, extra = null) {
  const keys = new Set();
  eachChange(session, null, extra, (key) => { if (key !== null) keys.add(key); });
  for (const [name, f] of session?.files ?? []) keys.add(fileKeyOf(name, cwdAt(session, f.lastLine)));
  return keys.size;
}

/**
 * What happened in a session since `baseline` (sinceBaseline), in counts only — the surfaces word them: the turns started
 * since, the human's and the automatic ones by what woke them; compactions; workflow runs that ended, by how; the
 * evidence state then and now; the project files changed, and whether that number is a floor (changedFilesOf); pushes and
 * pull-request events (opened, merged) that left the machine; whether a rate limit stopped it. With no baseline, everything
 * counts and `before` is null. From the baseline sinceBaseline gives the human's turns are none: it is at or after their
 * last prompt.
 *
 * It reads the session's events, changes and commands from the newest back to the baseline: the work is what happened
 * since, not the session.
 * @param {object} session the session model (src/core/session.js) with the field contract's prs, rateLimit and outbound
 * @param {number|null} baseline
 * @param {{jobs?:{runs:object[]}|null, evidence?:{state:string}|null, extra?:object|null,
 *   changed?:{n:number, atLeast:boolean}|null}} [o] jobs: jobsOf()'s reading,
 *   which the run records on disk inform (without it, the session's own notices) · evidence: evidenceFor() now, as the
 *   caller has it (with its subagents' work, `extra`, which also informs the state then) · extra.sent: the subagents'
 *   commands that sent something ({ts, ok, denied, outbound}), counted in `outbound` as the session's own are ·
 *   extra.touched: what the subagents changed, counted with the session's own (changedFilesOf) · changed: that count from
 *   this baseline, where the caller has it
 * @returns {{from:number|null, turns:{human:number, auto:Record<string, number>}, compactions:number,
 *   runsEnded:{completed:number, failed:number, killed:number, lost:number}, checks:{before:string|null, now:string|null},
 *   filesChanged:number, filesAtLeast:boolean, outbound:{push:number, pr:number}, rateLimited:number}}
 */
export function sinceOf(session, baseline, { jobs = null, evidence = null, extra = null, changed = null } = {}) {
  const from = finite(baseline) ? baseline : null;
  const out = { from, ...newCounts(), checks: { before: null, now: null } };
  if (!isObj(session)) return out;
  const after = (t) => later(t, from);
  const linked = firstLinks(session.prs);
  // Records are written in time order: walking back, the first one at or before the baseline ends the walk.
  const events = list(session.events);
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (!isObj(ev)) continue;
    if (from !== null && finite(ev.t) && ev.t <= from) break;
    if (!after(ev.t)) continue;
    // A wake's reminder opens a turn of the tower's, never the human's (story.js): counted as such — but not one that
    // came queued into a turn that had not ended, which opens none (the session model's `queued`, W4 A4).
    if (ev.k === 'P' && ev.woke === true) { if (!ev.queued) out.turns.auto.tower += 1; }
    else if (ev.k === 'P') { if (ev.human === true && !ev.local && !ev.queued) out.turns.human += 1; }
    else if (ev.k === 'W') out.turns.auto[wakeKey(ev.wake)] += 1;
    else if (ev.k === 'C') out.compactions += 1;
    else if (ev.k === 'U') {
      const pr = prByTool(ev);
      if (pr === 'merged' || (pr === 'opened' && !linked.length)) out.outbound.pr += 1;
    }
  }
  const files = changed ?? changedFilesOf(session, from, extra);
  out.filesChanged = files.n; out.filesAtLeast = files.atLeast;

  out.outbound.pr += linked.filter((p) => after(linkTime(p))).length;
  const countSent = (c) => {
    for (const o of outboundOf(c)) {
      if (o?.kind === 'push') out.outbound.push += 1;
      else if (o?.kind === 'pr_merge' || (o?.kind === 'pr_create' && !linked.length)) out.outbound.pr += 1;
    }
  };
  const commands = list(session.commands);
  for (let i = commands.length - 1; i >= 0; i -= 1) {
    const c = commands[i];
    if (!isObj(c)) continue;
    if (from !== null && finite(c.ts) && c.ts <= from) break;
    if (!after(c.ts) || !sent(c)) continue;
    countSent(c);
  }
  // What the subagents' commands sent (the index's delegatedWork, `extra.sent`): several transcripts, so not in one order.
  for (const c of isObj(extra) ? list(extra.sent) : []) if (isObj(c) && after(c.ts) && sent(c)) countSent(c);

  const runs = isObj(jobs) ? list(jobs.runs) : jobsOf({ session, now: finite(session.lastTs) ? session.lastTs : 0 }).runs;
  for (const r of runs) {
    const how = isObj(r) && typeof r.status === 'string' && Object.hasOwn(RUN_ENDS, r.status) ? RUN_ENDS[r.status] : null;
    if (how && finite(r.endTs) && after(r.endTs)) out.runsEnded[how] += 1;
  }
  out.checks.now = isObj(evidence) && typeof evidence.state === 'string' ? evidence.state : evidenceFor(asOf(session, Infinity), extra).state;
  if (from !== null) out.checks.before = evidenceFor(asOf(session, from), extraAsOf(extra, from)).state;
  out.rateLimited = isObj(session.rateLimit) && finite(session.rateLimit.t) && after(session.rateLimit.t) ? 1 : 0;
  return out;
}

const num = (v) => (finite(v) && v > 0 ? v : 0);

/**
 * The fleet's since: every row's sinceOf() counters summed (each row's from its own baseline), and how many sessions had
 * anything happen — a count above zero, or checks that stand otherwise than they did. Counts only; the files changed are
 * a floor (`filesAtLeast`) where any row's are.
 * @param {{since?:object}[]} rows
 */
export function fleetSince(rows) {
  const out = { sessions: 0, ...newCounts() };
  for (const row of list(rows)) {
    const s = isObj(row) && isObj(row.since) ? row.since : null;
    if (!s) continue;
    const add = [
      [out.turns, 'human', s.turns?.human], [out, 'compactions', s.compactions], [out, 'filesChanged', s.filesChanged], [out, 'rateLimited', s.rateLimited],
      ...AUTO_KINDS.map((k) => [out.turns.auto, k, s.turns?.auto?.[k]]),
      ...Object.keys(out.runsEnded).map((k) => [out.runsEnded, k, s.runsEnded?.[k]]),
      ...Object.keys(out.outbound).map((k) => [out.outbound, k, s.outbound?.[k]]),
    ];
    if (s.filesAtLeast === true) out.filesAtLeast = true;
    let any = isObj(s.checks) && s.checks.before != null && s.checks.before !== s.checks.now;
    for (const [to, key, v] of add) { to[key] += num(v); if (num(v)) any = true; }
    if (any) out.sessions += 1;
  }
  return out;
}
