// The refined terminal's script. From a session's story it picks what a person watching beside the
// session should see go by: a turn opening, an intention stated (once work starts under it), a check that
// proved something, a call for the human, the report that hands the turn back — and around them the news
// the session's transcript alone does not tell: subagents and workflow runs starting and ending, what the
// human queued reaching the session or being held, an approval asked and how it went. The tool-by-tool
// stream beneath is summed up, never replayed; checks that prove nothing are counted, not told; a wake turn
// that did next to nothing is one line. It returns data only: the terminal (src/cli/lines.js) words it and
// src/cli/watch.js draws it. No I/O and no clock.
import { filledLines, firstLine, headline, nthLine } from './text.js';
import { gateCheck } from './gate.js';
import { analyzeCommand } from './shell.js';
import { agentCounts, jobCounts, observedBasis } from './jobs.js';
import { stopOutcome, answerOutcome } from './flow.js';
import { ANSWER_KINDS } from './answer.js';

/** On a first look, how many of the latest turn's intentions are told. The earlier ones are counted, not told. */
export const CATCH_UP_PHASES = 6;
/**
 * The signals that interrupt the feed: the session is blocked on the human — an MCP input dialog and a lifted limit
 * waiting for Enter among them (D86, D87) — or going wrong while it runs.
 */
const NEEDS_YOU = new Set(['question', 'plan', 'permission', 'approval', 'waiting', 'maybe_blocked', 'elicitation', 'quota_enter']);
const TOLD_SIGNALS = new Set([...NEEDS_YOU, 'error_loop', 'blocked_loop', 'context_high', 'check_failed']);
/** Beats with no line of their own (a subagent's check, a signal, news from the desk) come after everything that has one. */
const LAST = Number.MAX_SAFE_INTEGER;
/** Phases that hold the human's words — a message typed mid-turn, a queued prompt a hook delivered — not the session's. */
const HUMAN = new Set(['steer', 'directive']);
/** What a live line never takes for the session's intention: the human's words, a compaction marker. */
const NOT_INTENTION = new Set([...HUMAN, 'compact']);
/** A turn nobody typed that ran at most this many tools, changed nothing, failed nothing and proved nothing is told as one line. */
const WAKE_TOOLS = 2;
/** Over, with no more to come. `lost`: work a container restart named by its task id (src/core/jobs.js, GROUND-TRUTH §2). */
const ENDED = new Set(['completed', 'failed', 'killed', 'lost']);
const RUN_STATUS = new Set(['running', 'completed', 'failed', 'killed', 'lost', 'unknown']);
/** How many assisting-session runs the memory keeps as told: the oldest are forgotten past this. */
const ASSIST_KEPT = 200;
const DIRECTIVE_STEP = { pending: 'queued', claimed: 'queued', delivered: 'delivered', held: 'held', draft: 'draft', stale: 'stale', undelivered: 'undelivered', failed: 'failed',
  // A wake (D93, C25): a turn opened after the hand-over with its marker not seen in the record yet (inferred, never
  // delivered: CHARTER P4), or no sign of either — the human's to send again, never sent again by itself.
  woken: 'woken', unconfirmed: 'unconfirmed' };
/**
 * A directive's step, by the desk's status: one claimed by a wake waiter (via 'Wake') is being woken, not waiting for a
 * hook point as one a hook claimed is.
 */
const directiveStep = (d) => (d.status === 'claimed' && d.via === 'Wake' ? 'waking' : Object.hasOwn(DIRECTIVE_STEP, d.status) ? DIRECTIVE_STEP[d.status] : null);
/** The steps of a wake after the hand-over, timed by it: the desk names no time of its own for them. */
const WAKE_STEPS = new Set(['waking', 'woken', 'unconfirmed']);
/**
 * What the human still has in hand when the feed first looks: these are told — a wake in flight, and one left unconfirmed,
 * which only the human sends again; what was settled before is history.
 */
const STILL_OPEN = new Set(['queued', 'held', 'draft', 'waking', 'unconfirmed']);
const APPROVAL_STEP = { allow: 'allowed', deny: 'denied', withdrawn: 'withdrawn', expired: 'expired' };
/**
 * Where an approval request ended up. A withdrawal the gate stepped aside from because nobody watched (note `passed`,
 * gate.whenUnwatched "pass") is its own step: the tower did not decide it, and it did not go back to the terminal
 * either — Claude Code's own rules asked or ran it. A denial the human's stop of the turn made (the desk's `stopped`,
 * D85) is its own step too: nobody read the card to deny it.
 */
const approvalStep = (a) => (a.decision === null || a.decision === undefined ? 'requested'
  : a.decision === 'deny' && a.stopped === true ? 'stopped'
    : a.decision === 'withdrawn' && a.note === 'passed' ? 'passed' : APPROVAL_STEP[a.decision] ?? null);
/**
 * Where an answer request (D91) ended up, as the ledger says it (flow.js answerOutcome, D46). A decision the tower holds is
 * told once the hook said it applied it (`tower`); until then (`decided`) nothing is: it may never have reached Claude Code.
 * The away recap (fleet.js awayDigest) reads a beat's step as the gate's: `withdrawn` handed to the terminal — denied, in a
 * headless session (H8) — and `expired` handed on — ended, not known whether as a denial, there. A permission check
 * withdrawn ends as the gate's ask does, and keeps its step; one expired keeps the gate's `expired`. A question's or a
 * plan's withdrawal is its own step (`askWithdrawn`): nothing says one in a headless session was a denial.
 */
const ANSWER_STEP = { requested: 'requested', tower: 'tower', stopped: 'stopped', terminal: 'terminal', handback: 'handback', withdrawn: 'withdrawn' };
const answerStep = (a) => {
  const o = answerOutcome(a);
  if (o === 'withdrawn' && a.decision === 'expired') return 'expired';
  if (o === 'withdrawn' && a.kind !== 'permission') return 'askWithdrawn';
  return o !== null && Object.hasOwn(ANSWER_STEP, o) ? ANSWER_STEP[o] : null;
};
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const hasLine = (run) => run.line !== null && run.line !== undefined;
/** How many letters a text has (any script; a Hangul syllable is one): "?" has none, "ok" two. */
const letters = (text) => (String(text ?? '').match(/\p{L}/gu) ?? []).length;

/** What has been told about one session. One per session, kept by the caller between looks. */
export function newMemory() {
  return {
    seen: false, turns: new Map(), checks: new Set(), signals: new Map(), from: { line: -Infinity, ts: -Infinity },
    agents: new Map(), runs: new Map(), directives: new Map(), approvals: new Map(),
    assist: new Set(),             // the assisting-session runs whose end was told
    came: new Set(),               // the decided requests whose call's end was told (tellCame)
    approvalStands: false,         // an "approval" signal told the session's wait before any request of it was in view
    stop: null,                    // the stop last told: {id, step, unreached} (tellStop)
    answered: null,                // the hook's last Answered line looked at, as a key (tellUnwatched)
    northStar: null,               // the hook's last NorthStar line looked at, as a key (tellNorthStar)
    toldEvidence: undefined,       // the evidence (evidenceKey) the human last saw — at the first look, then each end line — to see a turn move it
  };
}

const turnMemory = (mem, n) => {
  let tm = mem.turns.get(n);
  if (!tm) { tm = { opened: false, told: 0, closed: 0, end: null, endLine: null, past: null, first: 0, times: new Map(), wake: false, auto: false }; mem.turns.set(n, tm); }
  return tm;
};
/** The evidence as a person reads it at a turn's end: its state and the changes since the last check. */
const evidenceKey = (view) => `${view.evidence?.state ?? 'na'}|${view.evidence?.editsAfter ?? 0}`;

/**
 * Is this turn over? An earlier turn always is. The latest one is when it was interrupted, or when it has a closing text
 * and the session is no longer at work on it. Quiet alone does not say so: a long think reads as idle when no registry
 * can tell, and a registry can still say idle when the next prompt is already written. A closing text alone does not
 * either: the model may still be writing the tool call that follows it.
 */
const isClosed = (turn, report, latest, status) => !latest || turn.state === 'interrupted' || (report !== null && status.state !== 'working' && status.state !== 'needs_you');
/**
 * The report a turn ended with. One the session was compacted after the story files as a phase before the compaction, and
 * the turn then holds no closing text (story.js): while nothing but compactions came after it, it is the turn's end still.
 * @param {number|null} [past] the line of a report this feed already saw the turn go on after, with no compaction since (a
 *   call that only keeps the task list files the report too, and the story does not show it): no end of the turn
 */
function reportOf(turn, past) {
  if (turn.final || turn.phases.at(-1)?.src !== 'compact') return turn.final;
  const said = turn.phases.findLast((phase) => phase.src !== 'compact');
  return said?.src === 'report' && said.line !== past ? said : null;
}
/** What an end was told for: an interrupt once, a report by its line (a turn sent back to work ends again with a new one). */
const endKey = (turn, past) => (turn.state === 'interrupted' ? 'interrupted' : `${reportOf(turn, past)?.line ?? '-'}`);
const isWake = (turn) => !turn.human && typeof turn.wake === 'string';
/** Did a check in the session's tree pass or fail: something a person may act on. */
const proves = (run) => !run.elsewhere && (run.outcome === 'pass' || run.outcome === 'fail');

/**
 * How a check is shown. One that passed is named by its own command (shell.js checkOf): every part of a line that passed
 * ran. One that failed or hid its result shows the line it was typed on: which part of it decided is not known. That line
 * is the one the command reader placed the check on (run.checkLine, analyzeCommand's `line`) — never a heredoc body or a
 * comment that only mentions it. A run that carries none is placed by the reader here; a line the kept command does not
 * reach (a long command is kept clipped) gives way to the check's own command.
 */
function named(run) {
  const cmd = String(run.cmd ?? '');
  const check = run.check ? String(run.check).replace(/\\\r?\n\s*/g, ' ') : null;
  if (check && run.outcome === 'pass') return { text: firstLine(check, 400), more: false };
  const at = Number.isInteger(run.checkLine) ? run.checkLine : placed(cmd);
  const typed = at === null ? '' : nthLine(cmd, at, 400);
  return { text: typed || firstLine(check ?? cmd, 400), more: filledLines(cmd) > 1 };
}
/**
 * The line the command reader places a run's check on, for a run that carries none — read as a POSIX line (a run does not
 * say which shell ran it), and, as every other caller reads a command, never letting the reader fail the feed.
 */
function placed(cmd) {
  try { return analyzeCommand(cmd).line; } catch { return null; }
}
const lastLineOf = (turn) => {
  const phase = turn.phases.at(-1);
  return phase?.steps.at(-1)?.to ?? phase?.line ?? turn.line;
};
const checkKey = (run) => (hasLine(run) ? `l${run.line}` : `a${run.agentId}|${run.ts}|${run.cmd}`);

/** Everything up to the latest turn is history: marked told, so that only the latest turn is told on a first look. */
function catchUp(mem, view, beats) {
  const { turns } = view.story;
  for (const turn of turns.slice(0, -1)) {
    Object.assign(turnMemory(mem, turn.n), { opened: true, told: turn.phases.length, closed: turn.phases.length, end: endKey(turn) });
  }
  const latest = turns.at(-1);
  if (latest) {
    const skip = Math.max(0, latest.phases.length - CATCH_UP_PHASES);
    const tm = turnMemory(mem, latest.n);
    tm.told = skip; tm.closed = skip; tm.first = skip;
    const first = latest.phases[skip];
    if (skip) beats.push({ kind: 'skipped', sid: view.id, turn: latest.n, n: skip, at: first.line - 0.1 });
    mem.from = skip ? { line: first.line, ts: first.start ?? -Infinity } : { line: latest.line, ts: latest.start ?? -Infinity };
  } else {
    mem.from = { line: Infinity, ts: Infinity };
  }
  for (const run of view.evidence?.runs ?? []) {
    const before = hasLine(run) ? run.line < mem.from.line : (run.ts ?? -Infinity) < mem.from.ts;
    if (before) mem.checks.add(checkKey(run));
  }
}

/** Was this (an agent, a run) already there before the point a first look starts telling from? */
const beforeFrom = (mem, line, ts) => (finite(line) ? line < mem.from.line : (finite(ts) ? ts : -Infinity) < mem.from.ts);

/** `denied`: how many of the step's calls did not run; no key where none (story.js). */
const stepsOf = (phase) => phase.steps.map((s) => {
  const step = { cls: s.cls, count: s.count, errors: s.errors, labels: s.labels, more: s.more };
  if (s.denied) step.denied = s.denied;
  return step;
});
/** A turn's first beat. One nobody typed carries what woke it and its `status`: how a background task ended, or `handback`, a subagent's result. */
const turnBeat = (sid, turn) => ({
  kind: 'turn', sid, turn: turn.n, ts: turn.ts, prompt: turn.prompt, human: turn.human, wake: turn.wake, ...(turn.status ? { status: turn.status } : {}),
  continued: turn.n === 0, at: turn.line,
});
const phaseBeat = (sid, turn, phase, i) => ({
  kind: 'phase', sid, turn: turn.n, i, ts: phase.start, src: phase.src, title: phase.title, note: phase.note,
  text: HUMAN.has(phase.src) ? phase.text ?? null : null, preTokens: phase.preTokens ?? null, at: phase.line,
});

/**
 * The checks that prove nothing — a hidden result, another tree — counted by where they ran: a session's own by their line,
 * a subagent's by their time. Built once per look; each phase's count is two binary searches.
 */
function quietIndex(view) {
  const lines = { masked: [], elsewhere: [] };
  const times = { masked: [], elsewhere: [] };
  for (const run of view.evidence?.runs ?? []) {
    if (proves(run)) continue;
    const kind = run.elsewhere ? 'elsewhere' : 'masked';
    if (hasLine(run)) lines[kind].push(run.line);
    else if (finite(run.ts)) times[kind].push(run.ts);
  }
  for (const list of [lines.masked, lines.elsewhere, times.masked, times.elsewhere]) list.sort((a, b) => a - b);
  const below = (list, x) => { let lo = 0; let hi = list.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < x) lo = mid + 1; else hi = mid; } return lo; };
  const within = (list, from, to) => below(list, to) - below(list, from);
  return (from, to, start, end) => ({
    masked: within(lines.masked, from, to) + (finite(start) ? within(times.masked, start, end) : 0),
    elsewhere: within(lines.elsewhere, from, to) + (finite(start) ? within(times.elsewhere, start, end) : 0),
  });
}

const SHELLS = ['Bash', 'PowerShell'];

/**
 * A command the gate would ask about, as Bash or as PowerShell: by its own rules as shipped (whatever a policy turns
 * off) or by a rule the policy adds (`gate.extraRules`), read as the gate reads it.
 */
const gated = (cmd, extraRules) => typeof cmd !== 'string' || SHELLS.some((tool) => gateCheck(tool, { command: cmd }, { extraRules }) !== null);

/** Whether a policy rule names this tool, as the gate matches a rule's `tool`; a malformed rule names none, as the gate ignores it. */
function ruleNames(rule, tool) {
  try { return rule !== null && typeof rule === 'object' && typeof rule.tool === 'string' && typeof rule.pattern === 'string' && new RegExp(`^(?:${rule.tool})$`).test(tool); } catch { return false; }
}

/**
 * A tool other than a shell the gate would ask about: an MCP tool its own rule flags by name, or a tool a policy rule
 * names. The session keeps no input of such a tool to read the rule's pattern against, so naming it is enough.
 */
const gatedTool = (name, extraRules) => !SHELLS.includes(name) && (gateCheck(name, {}) !== null || extraRules.some((rule) => ruleNames(rule, name)));

/**
 * A turn nobody typed that is told as one line (never one the tower woke: it holds the human's directives): few tools,
 * none of them failed or denied, no edit, no shell command that changes
 * the tree (shell.js analyzeCommand, as the session read it: the view's `commands`) and no tool call the gate would ask
 * about (a force push, a publish, an MCP tool named for deleting: outside the tree, and the last thing to fold; a policy's
 * own rules count too), none kept only in part, no check in this tree, no evidence
 * other than what the human last saw (a subagent's changes land there too), nothing asked of the human, no failure
 * of the turn itself. Anything else is told in full: its end line says what the fold would hide. A first look never
 * asks: the latest turn is the one the human comes to, and its evidence has nothing earlier to be compared with.
 * @param {string} told the evidence (evidenceKey) the human last saw: the last end line's, else the first look's
 */
function smallWake(view, turn, latest, until, told, extraRules) {
  // A turn the tower woke (D93) opened on the human's directives: their words are told, never folded away.
  if (turn.wake === 'tower') return false;
  if (!isWake(turn) || turn.stats.tools > WAKE_TOOLS || turn.stats.edits > 0 || turn.stats.errors > 0 || turn.state === 'waiting') return false;
  // A denied call is no error of the turn's (story.js), and still not one to fold away.
  if (turn.phases.some((phase) => phase.steps.some((step) => step.items.some((item) => item.denied)))) return false;
  if (turn.phases.some((phase) => phase.steps.some((step) => Object.keys(step.names).some((name) => gatedTool(name, extraRules))))) return false;
  const inTurn = (run) => (hasLine(run) ? run.line >= turn.line && run.line < until : finite(run.ts) && finite(turn.start) && run.ts >= turn.start && run.ts <= (turn.end ?? turn.start));
  // A check in this tree moves the evidence (its last check, its state), whether or not it proved anything.
  if ((view.evidence?.runs ?? []).some((run) => !run.elsewhere && inTurn(run))) return false;
  if (turn.stats.commands > 0) {
    // A command is vouched for only by the session's own reading of it; with none in the view, it may have changed anything.
    if (!Array.isArray(view.commands)) return false;
    if (view.commands.some((c) => c && hasLine(c) && c.line >= turn.line && c.line < until && (c.mutating === true || c.cut === true || gated(c.cmd, extraRules)))) return false;
  }
  // The evidence is the session's now: it speaks for the latest turn only, as an end line's does.
  if (latest && told !== evidenceKey(view)) return false;
  if (latest && (view.status?.reason === 'turn_failed' || view.status?.reason === 'limit_lifted' || view.status?.reason === 'rate_limited')) return false;
  if (latest && (view.attention ?? []).some((a) => TOLD_SIGNALS.has(a.code) && (NEEDS_YOU.has(a.code) || a.level >= 2))) return false;
  return true;
}

function tellTurn(mem, view, turn, latest, until, opts, beats) {
  const sid = view.id;
  const tm = turnMemory(mem, turn.n);
  const report = reportOf(turn, tm.past);
  const key = endKey(turn, tm.past);
  const closed = isClosed(turn, report, latest, view.status);
  const { phases } = turn;
  if (!tm.opened) {
    if (!(opts.first && latest) && smallWake(view, turn, latest, until, mem.toldEvidence, opts.extraRules)) {
      // It may still grow: nothing is said until it closes, and then one line says it all — and, when it handed the
      // turn back, says that too, as an end does.
      if (!closed) return;
      Object.assign(tm, { opened: true, wake: true, told: phases.length, closed: phases.length, end: key, endLine: report?.line ?? null });
      beats.push({ kind: 'wake', sid, turn: turn.n, ts: turn.ts, wake: turn.wake, ...(turn.status ? { status: turn.status } : {}), report: report ? headline(report.text, 240) : null, ms: turn.ms ?? null,
        yourTurn: latest && view.status.state === 'your_turn', at: (report?.line ?? lastLineOf(turn)) + 0.6 });
      return;
    }
    tm.opened = true;
    beats.push(turnBeat(sid, turn));
  }
  // An intention is told once work starts under it, or once something follows it: until then the model may still rename it.
  while (tm.told < phases.length) {
    const i = tm.told;
    const phase = phases[i];
    // A report that is the turn's end still (reportOf) is told by that end, below, and waits for it.
    const ending = phase === report && tm.end !== key;
    const settled = phase.steps.length > 0 || i < phases.length - 1 || closed || HUMAN.has(phase.src) || phase.src === 'compact' || phase.src === 'report';
    if (!settled || (ending && !closed)) break;
    tm.told += 1;
    if (phase.src === 'report' && phase !== report) tm.past = phase.line;
    // A report this feed already gave as a turn's end comes back as a phase when the turn went on: it is not told twice.
    if (ending || (phase.src === 'report' && phase.line === tm.endLine)) continue;
    const human = HUMAN.has(phase.src);
    // The same intention said again in the same turn is not news: its summary counts the times.
    const prev = i > tm.first ? phases[i - 1] : null;
    if (!human && prev && phase.title && phase.title === prev.title && !HUMAN.has(prev.src)) { tm.times.set(i, (tm.times.get(i - 1) ?? 1) + 1); continue; }
    if (opts.depth !== 'phase' && !human) continue;
    if (!phase.title && phase.src !== 'compact' && !human) continue;
    beats.push(phaseBeat(sid, turn, phase, i));
  }
  // A phase is summed up once the next one has begun, or the turn is over.
  while (tm.closed < tm.told) {
    const i = tm.closed;
    const phase = phases[i];
    if (!(i < phases.length - 1 || closed)) break;
    tm.closed += 1;
    if (opts.depth !== 'phase' || !phase.steps.length) continue;
    const next = phases[i + 1];
    beats.push({
      kind: 'done', sid, turn: turn.n, i, ts: phase.end, title: phase.title, steps: stepsOf(phase), tools: phase.tools, errors: phase.errors,
      ms: phase.start !== null && phase.end !== null ? phase.end - phase.start : null,
      quiet: opts.quiet ? opts.quiet(phase.line, next?.line ?? until, phase.start, next?.start ?? turn.end) : null,
      times: tm.times.get(i) ?? null,
      at: phase.steps.at(-1).to + 0.4,
    });
  }
  if (closed && tm.closed === phases.length && tm.end !== key) {
    tm.end = key;
    tm.endLine = report?.line ?? null;
    // The end said Claude Code continues on its own at the reset (D87): a promise the feed takes back if the limit
    // lifts with nobody continuing (promisedLift).
    tm.auto = latest && view.status.reason === 'rate_limited' && view.status.auto === true;
    const ev = latest ? view.evidence : null;
    if (latest) mem.toldEvidence = evidenceKey(view);
    const last = ev?.last ? { cmd: named(ev.last).text, category: ev.last.category, outcome: ev.last.outcome } : null;
    beats.push({
      // The story calls the latest turn open where its report was compacted: told here, it is done.
      kind: 'end', sid, turn: turn.n, ts: turn.end, state: turn.state === 'open' ? 'done' : turn.state, report: report ? headline(report.text, 240) : null,
      // An earlier turn's end told only now says how it ended by itself: one that died on an API error left no report.
      failed: latest ? view.status.reason === 'turn_failed' : turn.final?.apiError === true, yourTurn: latest && view.status.state === 'your_turn',
      // A usage limit stopped it: when the limit lifts (null when the record does not say), as the status has it, and
      // whether Claude Code is expected to continue then (D87). One that lifted with nobody continuing: the human's to
      // prompt again, a lifted limit and not a failed turn.
      ...(latest && view.status.reason === 'rate_limited' ? { until: finite(view.status.until) ? view.status.until : null, ...(view.status.auto === true ? { auto: true } : {}) } : {}),
      ...(latest && view.status.reason === 'limit_lifted' ? { lifted: true } : {}),
      stats: { ...turn.stats }, ms: turn.ms ?? null,
      evidence: ev ? { state: ev.state, editsAfter: ev.editsAfter, last } : null,
      at: (report?.line ?? lastLineOf(turn)) + 0.6,
    });
  }
}

/**
 * A subagent's status as the feed tells it. One it does not know is unknown, as a run's is (tellRuns): the index's
 * `unknown` (statusCtx: a background subagent with no transcript here that nothing vouches for any more — no notice, no
 * live process), or a word another version writes. None of them is said to run.
 */
const AGENT_STATUS = { running: 'running', async_launched: 'running', quiet: 'quiet', done: 'completed', completed: 'completed', error: 'failed', failed: 'failed', killed: 'killed' };
const agentStatus = (s) => (typeof s === 'string' && Object.hasOwn(AGENT_STATUS, s) ? AGENT_STATUS[s] : 'unknown');
/** At work as far as the feed told it: running, or quiet (still open). Nobody vouching for one of these any more is news. */
const AT_WORK = new Set(['running', 'quiet']);
const agentOf = (a, status) => {
  const agent = {
    id: String(a.agentId ?? a.toolUseId ?? ''), name: a.description ?? a.label ?? '', type: a.type ?? null, background: a.background === true,
    run: a.workflow ?? a.run ?? null, phase: a.phase ?? null, status,
    ms: finite(a.startTs) && finite(a.endTs) ? a.endTs - a.startTs : finite(a.quietMs) ? a.quietMs : null,
    tools: finite(a.tools) ? a.tools : 0, errors: finite(a.errors) ? a.errors : 0, said: a.said ?? null,
  };
  if (finite(a.denied) && a.denied > 0) agent.denied = a.denied;
  return agent;
};

/**
 * Subagents starting, going quiet, becoming unknown and ending, from the index's agent rows. Each change is said once;
 * the starts, the unknowns and the ends of one look are each one beat. At turn depth only the background agents are told:
 * a foreground subagent is part of the turn that waits for it. "Running" and "quiet" are inferred from its transcript
 * moving; an end is a record. One that nobody can say runs any more is told as unknown, as a run is (tellRuns): when it
 * goes from running or quiet to unknown, and when it is first seen so — never as started. Back to running is not news.
 */
function tellAgents(mem, view, depth, first, beats) {
  if (!Array.isArray(view.agents)) return;
  const seen = new Set();
  const started = [];
  const quiet = [];
  const unknown = [];
  const ended = [];
  for (const a of view.agents) {
    if (a === null || typeof a !== 'object') continue;
    const id = String(a.agentId ?? a.toolUseId ?? '');
    if (!id) continue;
    seen.add(id);
    const status = agentStatus(a.status);
    const prev = mem.agents.get(id);
    const told = depth === 'phase' || a.background === true;
    if (!prev) {
      mem.agents.set(id, { status, quiet: status === 'quiet' });
      // A first look tells the agents still at work in what it tells; one that ended before it looked is history.
      if (!told || (first && (ENDED.has(status) || beforeFrom(mem, a.line, a.startTs)))) continue;
      (ENDED.has(status) ? ended : status === 'unknown' ? unknown : started).push([a, status]);
      continue;
    }
    if (prev.status === status) continue;
    const was = prev.status;
    prev.status = status;
    if (ENDED.has(status)) { if (!ENDED.has(was) && told) ended.push([a, status]); continue; }
    if (status === 'unknown') { if (AT_WORK.has(was) && told) unknown.push([a, status]); continue; }
    if (status === 'quiet' && !prev.quiet) { prev.quiet = true; if (told) quiet.push([a, status]); }
  }
  for (const id of mem.agents.keys()) if (!seen.has(id)) mem.agents.delete(id);
  const lines = started.map(([a]) => a.line).filter(finite);
  // When: the first of the starts, the last of the ends. Going quiet has no record of its own.
  const timeOf = (list, key, pick) => { const ts = list.map(([a]) => a[key]).filter(finite); return ts.length ? pick(...ts) : null; };
  const beat = (step, list, basis, at) => ({ kind: 'agent', sid: view.id, step, basis, agents: list.map(([a, status]) => agentOf(a, status)), at,
    ts: step === 'start' ? timeOf(list, 'startTs', Math.min) : step === 'end' ? timeOf(list, 'endTs', Math.max) : null });
  if (started.length) beats.push(beat('start', started, 'inferred', lines.length ? Math.min(...lines) + 0.3 : LAST));
  if (quiet.length) beats.push(beat('quiet', quiet, 'inferred', LAST));
  // No record says when nobody could vouch for it any more: the beat has no time, and nothing observed it.
  if (unknown.length) beats.push(beat('unknown', unknown, 'inferred', LAST));
  if (ended.length) beats.push(beat('end', ended, 'observed', LAST));
}

/**
 * Workflow runs, from the jobs the index read (D37: run records, journals, notices). A run starts, finishes a phase (all
 * of its agents ended), and ends. A run that no record, notice or live process vouches for is "unknown": it is never said
 * to be running, and a running run that becomes unknown is told so. A run a container restart named is "lost": ended, as
 * the restart's notice says, at the restart's time. A resumed run keeps its id under a new task id, and
 * the jobs list each launch (D37): each launch is followed as its own. A beat's basis is the jobs reading's own
 * (observedBasis): observed only when a run record or a notice says it; a journal that moves is a reading.
 */
function tellRuns(mem, view, first, beats) {
  const runs = view.jobs?.runs;
  if (!Array.isArray(runs)) return;
  const seen = new Set();
  for (const r of runs) {
    if (r === null || typeof r !== 'object' || r.runId === undefined || r.runId === null) continue;
    const id = String(r.runId);
    const key = r.taskId === undefined || r.taskId === null ? id : `${id}\u0000${r.taskId}`;
    seen.add(key);
    const status = RUN_STATUS.has(r.status) ? r.status : 'unknown';
    const phases = (Array.isArray(r.phases) ? r.phases : []).map((p) => {
      const agents = Array.isArray(p?.agents) ? p.agents : [];
      const state = (a) => String(a?.state ?? a?.status ?? '');
      return { name: p?.title ?? p?.name ?? null, done: agents.filter((a) => ['done', 'completed', 'failed', 'killed'].includes(state(a))).length,
        running: agents.filter((a) => ['running', 'quiet'].includes(state(a))).length, total: agents.length };
    });
    const finished = phases.filter((p) => p.total > 0 && p.done === p.total).map((p) => p.name);
    const beat = (step, extra = {}) => ({ kind: 'run', sid: view.id, step, runId: id, label: r.label ?? null, status, basis: observedBasis(r.basis) ? 'observed' : 'inferred',
      source: r.basis ?? null, phases, ts: step === 'start' ? r.startTs ?? null : step === 'end' ? r.endTs ?? null : null, at: LAST, ...extra });
    const prev = mem.runs.get(key);
    if (!prev) {
      mem.runs.set(key, { status, done: new Set(finished) });
      if (first && beforeFrom(mem, null, r.startTs)) continue;
      beats.push(beat(ENDED.has(status) ? 'end' : 'start'));
      continue;
    }
    const newly = finished.filter((name) => !prev.done.has(name));
    for (const name of newly) prev.done.add(name);
    const was = prev.status;
    prev.status = status;
    if (status !== was && (ENDED.has(status) || (status === 'unknown' && was === 'running'))) { beats.push(beat('end')); continue; }
    if (newly.length && !ENDED.has(status)) beats.push(beat('phase', { finished: newly }));
  }
  for (const key of mem.runs.keys()) if (!seen.has(key)) mem.runs.delete(key);
}

/**
 * The assisting session's answers that came back (view.assist: the kept records of the runs the caller watches — a brief
 * the cockpit sent, routes/assist.js): each run's end is told once, ready or failed. The caller puts in the view only the
 * runs it is waiting for, so a first look tells them too. A record's time is its start: the beat's is its end.
 */
function tellAssist(mem, view, beats) {
  if (!Array.isArray(view.assist)) return;
  for (const r of view.assist) {
    if (r === null || typeof r !== 'object' || typeof r.runId !== 'string' || mem.assist.has(r.runId)) continue;
    mem.assist.add(r.runId);
    if (mem.assist.size > ASSIST_KEPT) mem.assist.delete(mem.assist.values().next().value);
    const failed = typeof r.error === 'string' && r.error !== '';
    beats.push({ kind: 'assist', sid: view.id, runId: r.runId, step: failed ? 'failed' : 'ready', of: typeof r.kind === 'string' ? r.kind : 'brief',
      error: failed ? r.error : null, ts: finite(r.at) ? r.at + (finite(r.ms) && r.ms > 0 ? r.ms : 0) : null, at: LAST });
  }
}

/**
 * What the human left for the session (the desk's directives): queued, delivered and how, held and why, a draft brought
 * back from disk, and a wake's steps (waking, woken, unconfirmed: D93). Each step is told once. A first look tells only
 * what is still in the human's hands.
 */
function tellDirectives(mem, view, first, beats) {
  if (!Array.isArray(view.directives)) return;
  const seen = new Set();
  for (const d of view.directives) {
    if (d === null || typeof d !== 'object' || typeof d.id !== 'string') continue;
    seen.add(d.id);
    const step = directiveStep(d);
    const prev = mem.directives.get(d.id);
    if (!step || step === prev) { if (prev === undefined) mem.directives.set(d.id, step); continue; }
    mem.directives.set(d.id, step);
    if (first && !STILL_OPEN.has(step)) continue;
    const ts = step === 'delivered' ? d.deliveredAt ?? d.claimedAt : step === 'queued' || step === 'draft' ? d.queuedAt : WAKE_STEPS.has(step) ? d.claimedAt : d.heldAt;
    beats.push({
      kind: 'directive', sid: view.id, did: d.id, when: d.when ?? 'now', origin: d.origin ?? 'typed', by: d.by ?? null, step,
      why: d.heldWhy ?? null, via: d.via ?? null, text: String(d.text ?? ''), fromDisk: d.fromDisk === true, ts: finite(ts) && ts > 0 ? ts : null, at: LAST,
    });
  }
  for (const id of mem.directives.keys()) if (!seen.has(id)) mem.directives.delete(id);
}

/**
 * Approval requests of this session: asked (with the rule and the head of the command), then allowed, denied, handed back
 * to the terminal or expired — each once. A first look tells only what still waits.
 *
 * A wait for an approval is told once, by whichever the feed sees first: the request's own line, or the session's needs-you
 * state for an approval (the "approval" signal, which says only that some request of the session waits). While a request
 * the feed can see waits, its line has told the wait — in this look or an earlier one — and the signal is not told, however
 * often its `since` moves (it moves with every record of a session that writes on while, say, a background subagent's
 * command waits). A signal told while no request could be seen stands for the wait while it lasts: it is not told again when
 * its `since` moves, and the requests the next look that sees any finds waiting are not told again either. Every request's
 * end is told.
 *
 * The answer requests of the same session (D91: a question, a plan, a permission check that waits at the tower's band) are
 * among them: a wait is told with its kind (`apKind`) where a gate request names its rule, and an end by answerStep — the
 * tower's decision (`decision`) only once the hook applied it.
 * @param {boolean} standing the signal told the wait before any request of it was in view, and still stands
 * @returns {boolean} whether a request of this session waits in the view: then the wait is told by request lines
 */
function tellApprovals(mem, view, first, beats, standing) {
  if (!Array.isArray(view.approvals) && !Array.isArray(view.approvalsDecided)) return false;
  const seen = new Set();
  let waiting = false;
  for (const a of [...(view.approvals ?? []), ...(view.approvalsDecided ?? [])]) {
    if (a === null || typeof a !== 'object' || typeof a.id !== 'string') continue;
    seen.add(a.id);
    const answer = ANSWER_KINDS.includes(a.kind);
    const step = answer ? answerStep(a) : approvalStep(a);
    if (step === 'requested') waiting = true;
    if (!step || mem.approvals.get(a.id) === step) continue;
    mem.approvals.set(a.id, step);
    if (first && step !== 'requested') continue;
    if (step === 'requested' && standing) continue;
    // A gate request's note is a reason when it was withdrawn, passed or denied; an answer request's when it was
    // withdrawn (a code) or the tower denied or rejected it (the human's words).
    const said = answer ? step === 'withdrawn' || step === 'askWithdrawn' ? a.decision === 'withdrawn' : step === 'tower' && (a.decision === 'deny' || a.decision === 'reject')
      : step === 'withdrawn' || step === 'passed' || step === 'denied';
    beats.push({
      kind: 'approval', sid: view.id, aid: a.id, step, by: a.decidedBy ?? null, reason: said ? a.note || null : null,
      rule: a.rule ?? null, head: typeof a.head === 'string' ? a.head : String(a.command ?? (answer ? a.text : '') ?? '').slice(0, 200),
      ts: step === 'requested' ? a.requestedAt ?? null : a.decidedAt ?? null, at: LAST,
      // A headless session (claude -p) has no terminal to ask: a request handed back ended as a denial there (H8).
      ...(view.headless === true ? { headless: true } : {}),
      ...(answer ? { apKind: a.kind, ...(step === 'tower' ? { decision: a.decision } : {}) } : {}),
    });
  }
  for (const id of mem.approvals.keys()) if (!seen.has(id)) mem.approvals.delete(id);
  return waiting;
}

/** The step of a decided request's call, by the decision: how one its person allowed ended, or that one they denied ran. */
const CAME_STEP = { allow: 'came', deny: 'ran' };
/**
 * The ends the feed tells (of src/core/outcome.js CALL_OUTCOMES): not a call still open, nor one nobody can tell of, nor
 * one that only launched something: how a subagent or a run goes has beats of its own.
 */
const TOLD_ENDS = new Set(['notRun', 'cut', 'failed', 'ended']);

/**
 * How the call of a decided request ended (its `came`, src/core/outcome.js callOutcome; D118), once, when its end is
 * first seen: of one its person allowed, and of one they denied that ran all the same. A request that went back to the
 * terminal says it in the ledger only. A call that had ended before the first look is history. The detail says no time
 * of the end, so the beat has none.
 */
function tellCame(mem, view, first, beats) {
  if (!Array.isArray(view.approvalsDecided)) return;
  const seen = new Set();
  for (const a of view.approvalsDecided) {
    if (a === null || typeof a !== 'object' || typeof a.id !== 'string') continue;
    seen.add(a.id);
    if (!Object.hasOwn(CAME_STEP, a.decision) || !TOLD_ENDS.has(a.came?.what) || mem.came.has(a.id)) continue;
    mem.came.add(a.id);
    if (first) continue;
    beats.push({ kind: 'approval', sid: view.id, aid: a.id, step: CAME_STEP[a.decision], came: a.came, rule: a.rule || null, ts: null, at: LAST,
      ...(ANSWER_KINDS.includes(a.kind) ? { apKind: a.kind } : {}) });
  }
  for (const id of mem.came) if (!seen.has(id)) mem.came.delete(id);
}

/**
 * An answer request that went to the terminal because nobody watched the tower (D91): the hook asked, the tower took it
 * for nobody's to answer and kept no record (design-answer §3.5), so only the hook's own `Answered` line says so — the
 * session's last one, as the index folded it (view.answered: {n, id, kind, outcome, ts}; `n` counts the lines, so two of
 * one millisecond are two). Told once per line; a line the first look finds is history. The hook's other words are told
 * by the desk's record (tellApprovals), or not at all. In a headless session no terminal asked it: the beat says so.
 */
function tellUnwatched(mem, view, first, beats) {
  const a = view.answered;
  if (a === null || typeof a !== 'object' || !ANSWER_KINDS.includes(a.kind) || typeof a.outcome !== 'string') return;
  const key = `${finite(a.n) ? a.n : ''}|${finite(a.ts) ? a.ts : ''}|${typeof a.id === 'string' ? a.id : ''}|${a.kind}|${a.outcome}`;
  if (mem.answered === key) return;
  mem.answered = key;
  if (first || a.outcome !== 'unwatched') return;
  beats.push({
    kind: 'approval', sid: view.id, aid: null, step: 'unwatched', apKind: a.kind, by: null, reason: null, rule: null, head: null, ts: finite(a.ts) ? a.ts : null, at: LAST,
    ...(view.headless === true ? { headless: true } : {}),
  });
}

/** The points at which a hook puts a pinned north star into the session (its NorthStar line's `trigger`). */
const STAR_TRIGGERS = new Set(['compact', 'resume', 'every']);
/**
 * The hook put the goal the human pinned into the session (0.5.3: only a pin, only where the policy turned it on), from
 * its own NorthStar line as the index folded it (view.northStarSent: {n, trigger, ts}; `n` counts the lines). Told once
 * per line, with the point it went in at; a line the first look finds is history.
 */
function tellNorthStar(mem, view, first, beats) {
  const s = view.northStarSent;
  if (s === null || typeof s !== 'object' || !STAR_TRIGGERS.has(s.trigger)) return;
  const key = `${finite(s.n) ? s.n : ''}|${finite(s.ts) ? s.ts : ''}|${s.trigger}`;
  if (mem.northStar === key) return;
  mem.northStar = key;
  if (!first) beats.push({ kind: 'north', sid: view.id, trigger: s.trigger, ts: finite(s.ts) ? s.ts : null, at: LAST });
}

/** When each of a stop's steps happened, by its record: what was asked, what a hook took, how it ended. */
const STOP_TIME = { requested: 'requestedAt', agent: 'requestedAt', applied: 'appliedAt' };

/**
 * The human's stop of the turn (D85), from the desk's last record of it with the index's readings (view.stop,
 * stopOutcome): each step once — asked, taken by a subagent or the session's hook, how it ended — and, once, that it is
 * not reaching the session while it is still open (`unreached`, the index's reading). A first look tells a stop still
 * open; one that ended before it looked is history. A new stop is told from its own steps. A stop told as stopped is
 * not taken back when the session is at work again before its next turn is read (the registry busy first, a background
 * subagent's request): only the transcript showing that the turn ran on past it (unconfirmed) is told after it.
 */
function tellStop(mem, view, first, beats) {
  const stop = view.stop;
  const seen = stopOutcome(stop);
  if (!seen) return;
  const id = String(stop.id ?? '');
  const prev = mem.stop?.id === id ? mem.stop : null;
  const step = prev?.step === 'stopped' && seen === 'applied' ? 'stopped' : seen;
  const open = stop.status === 'armed' || stop.status === 'applied';
  const unreached = open && stop.unreached === true;
  mem.stop = { id, step, unreached: prev?.unreached === true || unreached };
  const beat = (s, ts) => ({ kind: 'stop', sid: view.id, id, step: s, via: typeof stop.appliedVia === 'string' ? stop.appliedVia : null, by: typeof stop.by === 'string' ? stop.by : null,
    ts: finite(ts) ? ts : null, at: LAST });
  if (step !== prev?.step && !(first && !open)) beats.push(beat(step, stop[STOP_TIME[step] ?? 'endedAt']));
  if (unreached && prev?.unreached !== true) beats.push(beat('unreached', null));
}

/**
 * Whether the latest turn's end was told saying Claude Code would continue on its own once the usage limit lifted
 * (D87). If the limit then lifts with nobody continuing it (limit_lifted), the feed tells that once, as a warning, so the
 * promise does not stand; a lifted limit the end itself told, or one told with no promise, is not told again.
 */
function promisedLift(mem, view) {
  const n = view.story?.turns?.at(-1)?.n;
  return n !== undefined && mem.turns.get(n)?.auto === true;
}

/**
 * What is new about a session since the last look.
 * @param {object} mem newMemory(), kept by the caller for this session; it is updated in place
 * @param {object} view the session as the index describes it (src/cli/lines.js viewOf): id, title, status, attention,
 *   story, evidence, and when the index has them agents, jobs, directives, approvals, approvalsDecided, name, headless,
 *   stop (the desk's last stop of the session, D85)
 * @param {{depth?:'phase'|'turn', checks?:'proof'|'all', extraRules?:object[]}} [opts]
 *   depth — phase: every intention, its summary, every subagent · turn: turns, calls for the human, reports, background work
 *   checks — proof: a check is told when it passed or failed in this session's tree; the rest are counted in their phase's
 *   summary · all: every check is told
 *   extraRules — the policy's `gate.extraRules`: a wake turn one of them would ask about is not folded
 * @returns {object[]} beats in the order they happened; a first look starts with `hello` and the latest turn
 */
export function observe(mem, view, { depth = 'phase', checks = 'proof', extraRules = [] } = {}) {
  const beats = [];
  const sid = view.id;
  const first = !mem.seen;
  if (first) {
    mem.seen = true;
    // A north star of no words ("?", "ok") says nothing about where the session is headed: it is not told.
    const north = typeof view.northStar === 'string' && letters(view.northStar) >= 4 ? view.northStar : null;
    beats.push({ kind: 'hello', sid, title: view.title ?? null, label: labelOf(view), project: view.project ?? null, branch: view.branch ?? null, northStar: north,
      state: view.status.state, basis: view.status.basis ?? null, reason: view.status.reason, at: -Infinity });
    catchUp(mem, view, beats);
    // What a later wake turn's evidence is compared with until an end line tells it: what the session had when first seen.
    mem.toldEvidence = evidenceKey(view);
  }
  const { turns } = view.story;
  const opts = { depth, first, quiet: checks === 'all' ? null : quietIndex(view), extraRules: Array.isArray(extraRules) ? extraRules : [] };
  turns.forEach((turn, k) => {
    const tm = mem.turns.get(turn.n);
    // A turn that is over and fully told has nothing left to say.
    if (tm && k < turns.length - 1 && tm.end === endKey(turn, tm.past) && tm.closed === turn.phases.length) return;
    tellTurn(mem, view, turn, k === turns.length - 1, turns[k + 1]?.line ?? Infinity, opts, beats);
  });
  for (const run of view.evidence?.runs ?? []) {
    const key = checkKey(run);
    if (mem.checks.has(key)) continue;
    mem.checks.add(key);
    // At turn depth a check is told by the report that ends its turn, and a run of failures by its signal.
    if (depth !== 'phase') continue;
    // One that proves nothing about this session's tree is counted in its phase's summary instead.
    if (checks !== 'all' && !proves(run)) continue;
    const own = hasLine(run);
    const { text, more } = named(run);
    beats.push({ kind: 'check', sid, ts: run.ts ?? null, cmd: text, more, category: run.category,
      outcome: run.outcome, ms: run.ms ?? null, exit: run.exitUnsaid === true ? null : run.exit ?? null, agent: !own, elsewhere: run.elsewhere === true, at: own ? run.line + 0.2 : LAST });
  }
  tellAgents(mem, view, depth, first, beats);
  tellRuns(mem, view, first, beats);
  tellDirectives(mem, view, first, beats);
  tellStop(mem, view, first, beats);
  tellAssist(mem, view, beats);
  // An "approval" signal told while no request was in view, and still there: the wait is told. It stands for the requests
  // not yet in view until a look sees one, or it goes away.
  const stands = mem.approvalStands && (view.attention ?? []).some((a) => a?.code === 'approval');
  const waiting = tellApprovals(mem, view, first, beats, stands);
  tellCame(mem, view, first, beats);
  tellUnwatched(mem, view, first, beats);
  tellNorthStar(mem, view, first, beats);
  mem.approvalStands = stands && !waiting;
  const now = new Map();
  const promised = promisedLift(mem, view);
  for (const a of view.attention ?? []) {
    if (!TOLD_SIGNALS.has(a.code) && !(a.code === 'limit_lifted' && promised)) continue;
    const before = mem.signals.get(a.code);
    // A call for the human is news once per wait: a new wait has a new `since`. A warning is news once while it lasts and
    // again only when it rises a level; its `since` moves with every record of a session at work.
    const fresh = !before || a.level > before.level || (NEEDS_YOU.has(a.code) && before.since !== a.since);
    now.set(a.code, fresh ? a : { ...a, level: Math.max(a.level, before.level) });
    // A request in view is the wait this signal would announce: its line told it (tellApprovals). A signal that already
    // stands for the wait is not told again when its `since` moves.
    if (!fresh || (a.code === 'approval' && (waiting || stands))) continue;
    if (a.code === 'approval') mem.approvalStands = true;
    beats.push({ kind: 'signal', sid, ts: a.since ?? null, code: a.code, level: a.level, text: a.text ?? '', n: a.n ?? null, since: a.since ?? null, needsYou: NEEDS_YOU.has(a.code), at: LAST });
  }
  mem.signals = now;
  return beats.sort((a, b) => a.at - b.at);
}

/**
 * The latest turns' intentions since a time, for a person turning to a session: no memory read or written. At most `max`
 * intentions; the earlier ones are counted in a `skipped` beat. The human's prompts in that span come with them.
 * @param {object} view as for observe() @param {{since?:number, max?:number}} [opts]
 */
export function recap(view, { since = -Infinity, max = CATCH_UP_PHASES } = {}) {
  const sid = view.id;
  const beats = [];
  for (const turn of view.story?.turns ?? []) {
    if ((turn.end ?? turn.ts ?? -Infinity) < since) continue;
    if (turn.human && (turn.ts ?? -Infinity) >= since) beats.push(turnBeat(sid, turn));
    turn.phases.forEach((phase, i) => {
      if ((phase.start ?? -Infinity) < since || (!phase.title && phase.src !== 'compact')) return;
      beats.push(phaseBeat(sid, turn, phase, i));
    });
  }
  const phases = beats.filter((b) => b.kind === 'phase');
  const drop = Math.max(0, phases.length - Math.max(0, max));
  if (!drop) return beats;
  const dropped = new Set(phases.slice(0, drop));
  const kept = beats.filter((b) => !dropped.has(b));
  const at = (phases[drop]?.at ?? LAST) - 0.1;
  return [...kept, { kind: 'skipped', sid, turn: phases[drop - 1].turn, n: drop, at }].sort((a, b) => a.at - b.at);
}

/** A prompt says what a session is about only with at least this many letters: "?", "ㅇ", "!!" do not. */
const LABEL_LETTERS = 2;

/**
 * What a session is called on a screen: the name the human gave it, else its title when the title is words (not "?",
 * not an id), else the headline of the latest prompt that has words — "?" and the like are passed over for an earlier
 * one — else its project and the start of its id.
 */
export function labelOf(view) {
  if (typeof view.name === 'string' && view.name.trim() && view.nameSource !== 'derived') return view.name.trim();
  const id = String(view.id ?? '');
  const title = typeof view.title === 'string' ? view.title.trim() : '';
  if (title && title !== id.slice(0, 8) && letters(title) >= 4) return title;
  const turns = view.story?.turns ?? [];
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    // A slash command names what to run (`/autocompact auto all`), not the work.
    if (!turn.human || turn.slash || typeof turn.prompt !== 'string') continue;
    const head = headline(turn.prompt, 80);
    if (letters(head) >= LABEL_LETTERS) return head;
  }
  return `${view.project ?? 'session'}#${id.slice(0, 4)}`;
}

/**
 * A signal as the live view carries it: its code, level and text, its count where it has one (the calls in a row of
 * error_loop and blocked_loop, which a line says with their number or not at all), and for a turn a usage limit stopped
 * when it lifts and whether Claude Code is expected to continue on its own then (`until`, `auto`, D87) — as a glance
 * entry's signal carries them (src/core/glance.js glanceOf), so the live line and the glance say the same words (D46).
 * @param {{code:string, level:number, text?:string, n?:number, until?:number, auto?:boolean}} a an attention signal (src/core/attention.js)
 * @returns {{code:string, level:number, text:string, n?:number, until?:number, auto?:true}}
 */
export function liveSignalOf(a) {
  return { code: a.code, level: a.level, text: a.text ?? '', ...(finite(a.n) ? { n: a.n } : {}), ...(finite(a.until) ? { until: a.until } : {}),
    ...(a.auto === true ? { auto: true } : {}) };
}

/**
 * The counts the live line shows (liveOf: agents running and failed, jobs running and unknown) as an index row carries
 * them, for a quick path's change key (watch, the cockpit). They can move with the clock alone: a run whose journal
 * stops turns unknown with nothing new in the transcript, and a live line rebuilt from a cached view would keep the old
 * count.
 * @param {{agents?:{running?:number, failed?:number}|null, jobs?:{running?:number, unknown?:number}|null}} row
 */
export function liveCountsKey(row) {
  return [row?.agents?.running, row?.agents?.failed, row?.jobs?.running, row?.jobs?.unknown].map((n) => n ?? 0).join(',');
}

/**
 * The one line that stays at the bottom of the terminal: where the session stands and what it is doing right now — in
 * its own words. The human's words (a steer, a delivered directive) and a compaction are never its intention; what the
 * session said in answer to the human is. The subagents and the background jobs are counted apart, as the index's row
 * counts them (agentCounts, jobCounts): a workflow run is a job, its subagents are subagents. `until`: when a usage limit
 * that stopped the turn lifts (the status's, reason rate_limited), which the line says with it; `auto`: that Claude Code
 * is expected to continue on its own then (the status's, D87), which the line says instead of when it lifts, as the
 * glance, the status line and the page's strip do (words.js toldSignal, D46).
 * @returns {{sid:string, title:string|null, state:string, reason:string|null, since:number|null, until:number|null, auto?:true, turnStart:number|null,
 *   phase:string|null, tool:object|null, task:string|null, evidence:string|null, editsAfter:number, context:number|null,
 *   agents:{running:number, failed:number}, jobs:{running:number, unknown:number}, signal:object|null}}
 */
export function liveOf(view) {
  const turn = view.story.turns.at(-1);
  // At rest, what the rows say (glance.js glanceOf): the report nobody has read, no words of a turn that left none.
  const { report = null, noReport } = view.status;
  const phase = report === null && noReport !== true && turn ? turn.phases.findLast((p) => (p.title && !NOT_INTENTION.has(p.src)) || (HUMAN.has(p.src) && p.note)) : null;
  const top = (view.attention ?? []).find((a) => a.level >= 2 && TOLD_SIGNALS.has(a.code));
  const agents = agentCounts(view.agents, { since: view.lastPromptTs });
  const jobs = jobCounts(view.jobs);
  return {
    sid: view.id, title: view.title ?? null, state: view.status.state, reason: view.status.reason, since: view.status.since ?? null,
    until: finite(view.status.until) ? view.status.until : null, ...(view.status.auto === true ? { auto: true } : {}),
    turnStart: turn?.start ?? null, phase: phase ? (HUMAN.has(phase.src) ? phase.note : phase.title) : report, tool: view.activity?.tool ?? null, task: view.activity?.task ?? null,
    evidence: view.evidence?.state ?? null, editsAfter: view.evidence?.editsAfter ?? 0, context: view.context?.pct ?? null,
    agents: { running: agents.running, failed: agents.failed }, jobs: { running: jobs.running, unknown: jobs.unknown },
    signal: top ? liveSignalOf(top) : null,
  };
}
