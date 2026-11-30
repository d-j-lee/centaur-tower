// Observed verification evidence: which checks actually ran, what their exit status proved, and
// whether project files changed afterwards. It reports what the transcript shows and never judges
// whether the work is *correct*.
import { VERIFYING } from './shell.js';
import { asText } from './text.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const outcomeOf = (c) => (c.masked ? 'masked' : c.ok ? 'pass' : 'fail');
/** A check that finished in the foreground. One still running, or left in the background, has proven nothing yet. */
const counts = (c) => c !== null && typeof c === 'object' && VERIFYING.has(c.category) && typeof c.ok === 'boolean' && c.background !== true;

/**
 * Was this change made after that run started?
 * The clocks answer: a change and a run can sit in different transcripts (the session's own and a
 * subagent's), where line numbers compare nothing. When the clocks cannot tell — the same
 * millisecond, or a record without a timestamp — the session's own transcript still has its line
 * order; across transcripts the answer is then "after": not proven.
 */
function isAfter(change, run) {
  if (finite(change.t) && finite(run.ts) && change.t !== run.ts) return change.t > run.ts;
  if (change.l !== null && run.line !== null) return change.l > run.line;
  // One subagent command can both change files and check them (`npm install && npm test`): there the check comes last.
  return !(change.l === null && run.line === null && finite(change.t) && finite(run.ts));
}

/**
 * @param {object} session session model
 * @param {{changes?:number[], runs?:{ts:number, cmd:string, category:string, ok:boolean|null, masked:boolean, background:boolean, exit?:number|null, ms?:number|null, agentId?:string}[]}|null} [extra]
 *   what the session's subagents did, which its own transcript does not record: the times of their
 *   project changes and the commands they ran (checks are picked out here).
 * @returns {{state:'na'|'none'|'failing'|'unclear'|'stale'|'verified', last:object|null, editsAfter:number, runs:object[],
 *            checks:Record<string,'pass'|'fail'|'masked'>, passed:string[]}}
 *   Every category of check (test, typecheck, lint, build) is judged by its latest run.
 *   na: nothing changed · none: changes but no check observed · failing: some category's latest run failed ·
 *   verified: at least one category passed after the last change and none is failing ·
 *   unclear: none passed after the last change, but one ran after it with its exit status masked (pipe, `|| true`, `;`) ·
 *   stale: checks ran only before the last change.
 *   last: the most recent run · editsAfter: changes after it · runs: every run, oldest first (line is null for a subagent's) ·
 *   checks: latest outcome per category · passed: the categories whose latest run passed after the last change.
 */
export function evidenceFor(session, extra = null) {
  const own = session.commands.filter(counts).map((c) => ({ line: c.line, ts: c.ts, cmd: c.cmd, category: c.category, ms: c.ms, exit: c.exit, outcome: outcomeOf(c), agentId: null }));
  const delegated = (Array.isArray(extra?.runs) ? extra.runs : []).filter(counts)
    .map((r) => ({ line: null, ts: finite(r.ts) ? r.ts : null, cmd: asText(r.cmd), category: r.category, ms: finite(r.ms) ? r.ms : null, exit: finite(r.exit) ? r.exit : null, outcome: outcomeOf(r), agentId: asText(r.agentId) || null }));
  // One timeline for all runs, by time. One of the session's own runs without a clock takes the time
  // of the run before it (and line order settles ties); a subagent's sorts first, where it cannot be the latest.
  let clock = -Infinity;
  const timed = [
    ...own.map((run) => { if (finite(run.ts)) clock = run.ts; return { run, at: clock }; }),
    ...delegated.map((run) => ({ run, at: run.ts ?? -Infinity })),
  ].sort((a, b) => (a.at === b.at ? 0 : a.at - b.at) || (a.run.line ?? -1) - (b.run.line ?? -1));
  const runs = timed.map((x) => x.run);

  const changes = [
    ...(session.changes ?? session.changeLines.map((l) => ({ l, t: null }))),
    ...(Array.isArray(extra?.changes) ? extra.changes : []).map((t) => ({ l: null, t })),
  ];
  const changesAfter = (run) => changes.reduce((n, c) => n + (isAfter(c, run) ? 1 : 0), 0);

  const latest = new Map();
  for (const run of runs) latest.set(run.category, run);
  const checks = Object.fromEntries([...latest].map(([category, run]) => [category, run.outcome]));
  const current = [...latest.values()].filter((run) => changesAfter(run) === 0);       // latest runs nothing changed after
  const passed = [...VERIFYING].filter((category) => current.some((run) => run.category === category && run.outcome === 'pass'));
  const last = runs.at(-1) ?? null;
  const editsAfter = last ? changesAfter(last) : changes.length;

  let state;
  if (!changes.length) state = 'na';
  else if (!last) state = 'none';
  else if (Object.values(checks).includes('fail')) state = 'failing';
  else if (passed.length) state = 'verified';
  else if (current.some((run) => run.outcome === 'masked')) state = 'unclear';
  else state = 'stale';
  return { state, last, editsAfter, runs, checks, passed };
}
