// The refined terminal's script. From a session's story it picks what a person watching beside the
// session should see go by: a turn opening, an intention stated (once work starts under it), a check's
// result, a call for the human, the report that hands the turn back. The tool-by-tool stream beneath
// them is summed up, never replayed. It returns data only: the terminal (src/cli/watch.js) words and
// draws it. No I/O and no clock.
import { firstLine, headline } from './text.js';

/** On a first look, how many of the latest turn's intentions are told. The earlier ones are counted, not told. */
export const CATCH_UP_PHASES = 6;
/** The signals that interrupt the feed: the session is blocked on the human, or going wrong while it runs. */
const NEEDS_YOU = new Set(['question', 'plan', 'permission', 'approval', 'waiting', 'maybe_blocked']);
const TOLD_SIGNALS = new Set([...NEEDS_YOU, 'error_loop', 'context_high']);
/** Beats with no line of their own (a subagent's check, a signal) come after everything that has one. */
const LAST = Number.MAX_SAFE_INTEGER;

/** What has been told about one session. One per session, kept by the caller between looks. */
export function newMemory() {
  return { seen: false, turns: new Map(), checks: new Set(), signals: new Map(), from: { line: -Infinity, ts: -Infinity } };
}

const turnMemory = (mem, n) => {
  let tm = mem.turns.get(n);
  if (!tm) { tm = { opened: false, told: 0, closed: 0, end: null, endLine: null }; mem.turns.set(n, tm); }
  return tm;
};

/**
 * Is this turn over? An earlier turn always is. The latest one is when it was interrupted, or when it has a closing text
 * and the session is no longer at work on it. Quiet alone does not say so: a long think reads as idle when no registry
 * can tell, and a registry can still say idle when the next prompt is already written. A closing text alone does not
 * either: the model may still be writing the tool call that follows it.
 */
const isClosed = (turn, latest, status) => !latest || turn.state === 'interrupted' || (turn.final !== null && status.state !== 'working' && status.state !== 'needs_you');
/** What an end was told for: an interrupt once, a report by its line (a turn sent back to work ends again with a new one). */
const endKey = (turn) => (turn.state === 'interrupted' ? 'interrupted' : `${turn.final?.line ?? '-'}`);

/**
 * How a check is shown. One that passed is named by its own command (shell.js checkOf): every part of a line that passed
 * ran. One that failed or hid its result shows the line it was typed on: which part of it decided is not known.
 */
function named(run) {
  const cmd = String(run.cmd ?? '');
  const check = run.check ? String(run.check).replace(/\\\r?\n\s*/g, ' ') : null;
  const lines = cmd.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (check && run.outcome === 'pass') return { text: firstLine(check, 400), more: false };
  const head = check ? firstLine(check, 400) : null;
  const line = head ? lines.find((l) => l.includes(head)) : undefined;
  return { text: firstLine(line ?? cmd, 400), more: lines.length > 1 };
}
const lastLineOf = (turn) => {
  const phase = turn.phases.at(-1);
  return phase?.steps.at(-1)?.to ?? phase?.line ?? turn.line;
};
const checkKey = (run) => (run.line !== null && run.line !== undefined ? `l${run.line}` : `a${run.agentId}|${run.ts}|${run.cmd}`);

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
    tm.told = skip; tm.closed = skip;
    const first = latest.phases[skip];
    if (skip) beats.push({ kind: 'skipped', sid: view.id, turn: latest.n, n: skip, at: first.line - 0.1 });
    mem.from = skip ? { line: first.line, ts: first.start ?? -Infinity } : { line: latest.line, ts: latest.start ?? -Infinity };
  } else {
    mem.from = { line: Infinity, ts: Infinity };
  }
  for (const run of view.evidence?.runs ?? []) {
    const before = run.line !== null && run.line !== undefined ? run.line < mem.from.line : (run.ts ?? -Infinity) < mem.from.ts;
    if (before) mem.checks.add(checkKey(run));
  }
}

const stepsOf = (phase) => phase.steps.map((s) => ({ cls: s.cls, count: s.count, errors: s.errors, labels: s.labels, more: s.more }));

function tellTurn(mem, view, turn, latest, depth, beats) {
  const sid = view.id;
  const tm = turnMemory(mem, turn.n);
  const closed = isClosed(turn, latest, view.status);
  if (!tm.opened) {
    tm.opened = true;
    beats.push({ kind: 'turn', sid, turn: turn.n, ts: turn.ts, prompt: turn.prompt, human: turn.human, wake: turn.wake, continued: turn.n === 0, at: turn.line });
  }
  const { phases } = turn;
  // An intention is told once work starts under it, or once something follows it: until then the model may still rename it.
  while (tm.told < phases.length) {
    const i = tm.told;
    const phase = phases[i];
    const settled = phase.steps.length > 0 || i < phases.length - 1 || closed || phase.src === 'steer' || phase.src === 'compact' || phase.src === 'report';
    if (!settled) break;
    tm.told += 1;
    // A report this feed already gave as a turn's end comes back as a phase when the turn went on: it is not told twice.
    if (phase.src === 'report' && phase.line === tm.endLine) continue;
    const human = phase.src === 'steer';
    if (depth !== 'phase' && !human) continue;
    if (!phase.title && phase.src !== 'compact') continue;
    beats.push({ kind: 'phase', sid, turn: turn.n, i, ts: phase.start, src: phase.src, title: phase.title, note: phase.note, preTokens: phase.preTokens ?? null, at: phase.line });
  }
  // A phase is summed up once the next one has begun, or the turn is over.
  while (tm.closed < tm.told) {
    const i = tm.closed;
    const phase = phases[i];
    if (!(i < phases.length - 1 || closed)) break;
    tm.closed += 1;
    if (depth !== 'phase' || !phase.steps.length) continue;
    beats.push({ kind: 'done', sid, turn: turn.n, i, ts: phase.end, title: phase.title, steps: stepsOf(phase), tools: phase.tools, errors: phase.errors,
      ms: phase.start !== null && phase.end !== null ? phase.end - phase.start : null, at: phase.steps.at(-1).to + 0.4 });
  }
  if (closed && tm.closed === phases.length && tm.end !== endKey(turn)) {
    tm.end = endKey(turn);
    tm.endLine = turn.final?.line ?? null;
    const ev = latest ? view.evidence : null;
    const last = ev?.last ? { cmd: named(ev.last).text, category: ev.last.category, outcome: ev.last.outcome } : null;
    beats.push({
      kind: 'end', sid, turn: turn.n, ts: turn.end, state: turn.state, report: turn.final ? headline(turn.final.text, 240) : null,
      failed: latest && view.status.reason === 'turn_failed', yourTurn: latest && view.status.state === 'your_turn',
      stats: { ...turn.stats }, ms: turn.ms ?? null,
      evidence: ev ? { state: ev.state, editsAfter: ev.editsAfter, last } : null,
      at: (turn.final?.line ?? lastLineOf(turn)) + 0.6,
    });
  }
}

/**
 * What is new about a session since the last look.
 * @param {object} mem newMemory(), kept by the caller for this session; it is updated in place
 * @param {{id:string, title?:string, project?:string, branch?:string, northStar?:string|null, status:object, attention:object[],
 *          story:{turns:object[]}, evidence?:object}} view the session as the index describes it
 * @param {{depth?:'phase'|'turn'}} [opts] phase: every intention and check · turn: turns, calls for the human and reports
 * @returns {object[]} beats in the order they happened; a first look starts with `hello` and the latest turn
 */
export function observe(mem, view, { depth = 'phase' } = {}) {
  const beats = [];
  const sid = view.id;
  if (!mem.seen) {
    mem.seen = true;
    beats.push({ kind: 'hello', sid, title: view.title ?? null, project: view.project ?? null, branch: view.branch ?? null, northStar: view.northStar ?? null,
      state: view.status.state, reason: view.status.reason, at: -Infinity });
    catchUp(mem, view, beats);
  }
  const { turns } = view.story;
  turns.forEach((turn, k) => {
    const tm = mem.turns.get(turn.n);
    // A turn that is over and fully told has nothing left to say.
    if (tm && k < turns.length - 1 && tm.end === endKey(turn) && tm.closed === turn.phases.length) return;
    tellTurn(mem, view, turn, k === turns.length - 1, depth, beats);
  });
  for (const run of view.evidence?.runs ?? []) {
    const key = checkKey(run);
    if (mem.checks.has(key)) continue;
    mem.checks.add(key);
    // At turn depth a check is told by the report that ends its turn, and a run of failures by its signal.
    if (depth !== 'phase') continue;
    const own = run.line !== null && run.line !== undefined;
    const { text, more } = named(run);
    beats.push({ kind: 'check', sid, ts: run.ts ?? null, cmd: text, more, category: run.category,
      outcome: run.outcome, ms: run.ms ?? null, exit: run.exit ?? null, agent: !own, elsewhere: run.elsewhere === true, at: own ? run.line + 0.2 : LAST });
  }
  const now = new Map();
  for (const a of view.attention ?? []) {
    if (!TOLD_SIGNALS.has(a.code)) continue;
    const before = mem.signals.get(a.code);
    // A call for the human is news once per wait: a new wait has a new `since`. A warning is news once while it lasts and
    // again only when it rises a level; its `since` moves with every record of a session at work.
    const fresh = !before || a.level > before.level || (NEEDS_YOU.has(a.code) && before.since !== a.since);
    now.set(a.code, fresh ? a : { ...a, level: Math.max(a.level, before.level) });
    if (!fresh) continue;
    beats.push({ kind: 'signal', sid, ts: a.since ?? null, code: a.code, level: a.level, text: a.text ?? '', n: a.n ?? null, since: a.since ?? null, needsYou: NEEDS_YOU.has(a.code), at: LAST });
  }
  mem.signals = now;
  return beats.sort((a, b) => a.at - b.at);
}

/** The one line that stays at the bottom of the terminal: where the session stands and what it is doing right now. */
export function liveOf(view) {
  const turn = view.story.turns.at(-1);
  const phase = turn ? turn.phases.findLast((p) => p.title && p.src !== 'compact') : null;
  const top = (view.attention ?? []).find((a) => a.level >= 2 && TOLD_SIGNALS.has(a.code));
  return {
    sid: view.id, title: view.title ?? null, state: view.status.state, reason: view.status.reason, since: view.status.since ?? null,
    turnStart: turn?.start ?? null, phase: phase?.title ?? null, tool: view.activity?.tool ?? null, task: view.activity?.task ?? null,
    evidence: view.evidence?.state ?? null, editsAfter: view.evidence?.editsAfter ?? 0, context: view.context?.pct ?? null,
    agents: view.agentsRunning ?? 0, signal: top ? { code: top.code, level: top.level, text: top.text ?? '' } : null,
  };
}
