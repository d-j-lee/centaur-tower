// Observed verification evidence: which checks actually ran, what their exit status proved, and
// whether project files changed afterwards. It reports what the transcript shows and never judges
// whether the work is *correct*.
import { VERIFYING } from './shell.js';
import { asText, isWithin, resolveDots } from './text.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const outcomeOf = (c) => (c.masked ? 'masked' : c.ok ? 'pass' : 'fail');
/** A check that finished in the foreground. One still running, or left in the background, has proven nothing yet. */
const counts = (c) => c !== null && typeof c === 'object' && VERIFYING.has(c.category) && typeof c.ok === 'boolean' && c.background !== true;

/** The worktree a directory is in: the innermost `.claude/worktrees/<name>` on its path. */
const WORKTREE = /^(.*\/\.claude\/worktrees\/[^/]+)(?:\/|$)/;

/**
 * Does work done in the directory `cwd` — by a subagent — say anything about this session's tree?
 * Yes when `cwd` is the directory the session started in or the one it is in now, or lies below
 * one of them — but not inside a worktree the session itself is not in: that is another checkout,
 * and a test passing there has not checked the edits made here.
 * @returns {boolean|null} null when it cannot be told: no directory given, or the session never said where it is
 */
export function inTree(session, cwd) {
  const roots = rootsOf(session);
  if (typeof cwd !== 'string' || cwd === '' || !roots.length) return null;
  if (!roots.some((root) => isWithin(cwd, root))) return false;
  return !otherCheckout(session, cwd);
}

/** The directories a session calls its own: where it started and where it is now. */
const rootsOf = (session) => [session?.cwd, session?.cwdNow].filter((dir) => typeof dir === 'string' && dir !== '');

/** Is `cwd` inside a worktree the session itself is not in — another checkout of the repository? */
export function otherCheckout(session, cwd) {
  if (typeof cwd !== 'string' || cwd === '') return false;
  const worktree = WORKTREE.exec(resolveDots(cwd))?.[1];
  return !!worktree && !rootsOf(session).some((root) => isWithin(root, worktree));
}

/**
 * Does a check that a subagent ran in `cwd` say anything about this session's tree?
 * Yes from inside the tree, and from a directory above it: a suite run at the repository root covers
 * the package the session works in, and its failure is the session's failure. Not from beside it and
 * not from another checkout.
 * @returns {boolean|null} null when it cannot be told
 */
export function coversTree(session, cwd) {
  const here = inTree(session, cwd);
  if (here !== false) return here;
  return !otherCheckout(session, cwd) && rootsOf(session).some((root) => isWithin(root, cwd));
}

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
 * @param {{changes?:number[], runs?:{ts:number, cmd:string, category:string, ok:boolean|null, masked:boolean, background:boolean, exit?:number|null, ms?:number|null, agentId?:string, elsewhere?:boolean}[]}|null} [extra]
 *   what the session's subagents did, which its own transcript does not record: the times of their
 *   project changes and the commands they ran (checks are picked out here).
 * @returns {{state:'na'|'none'|'failing'|'unclear'|'stale'|'verified', last:object|null, editsAfter:number, runs:object[],
 *            checks:Record<string,'pass'|'fail'|'masked'>, passed:string[]}}
 *   Every category of check (test, typecheck, lint, build) is judged by its latest run. A run the
 *   command reader says ran somewhere else (`elsewhere`: `cd ../other && npm test`) checked another
 *   tree: it is listed in `runs` and decides nothing — not the state, not `checks`, not `last`.
 *   na: nothing changed · none: changes but no check observed · failing: some category's latest run failed ·
 *   verified: at least one category passed after the last change and none is failing ·
 *   unclear: none passed after the last change, but one ran after it with its exit status masked (pipe, `|| true`, `;`) ·
 *   stale: checks ran only before the last change.
 *   last: the most recent run that decides · editsAfter: changes after it · runs: every run, oldest first (line is null for a subagent's) ·
 *   checks: latest outcome per category · passed: the categories whose latest run passed after the last change.
 */
export function evidenceFor(session, extra = null) {
  const own = session.commands.filter(counts).map((c) => ({ line: c.line, ts: c.ts, cmd: c.cmd, category: c.category, ms: c.ms, exit: c.exit, outcome: outcomeOf(c), agentId: null, elsewhere: c.elsewhere === true }));
  const delegated = (Array.isArray(extra?.runs) ? extra.runs : []).filter(counts)
    .map((r) => ({ line: null, ts: finite(r.ts) ? r.ts : null, cmd: asText(r.cmd), category: r.category, ms: finite(r.ms) ? r.ms : null, exit: finite(r.exit) ? r.exit : null, outcome: outcomeOf(r), agentId: asText(r.agentId) || null, elsewhere: r.elsewhere === true }));
  // One timeline for all runs, by time. One of the session's own runs without a clock takes the time
  // of the run before it (and line order settles ties); a subagent's sorts first, where it cannot be the latest.
  let clock = -Infinity;
  const timed = [
    ...own.map((run) => { if (finite(run.ts)) clock = run.ts; return { run, at: clock }; }),
    ...delegated.map((run) => ({ run, at: run.ts ?? -Infinity })),
  ].sort((a, b) => (a.at === b.at ? 0 : a.at - b.at) || (a.run.line ?? -1) - (b.run.line ?? -1));
  const runs = timed.map((x) => x.run);
  const deciding = runs.filter((run) => !run.elsewhere);

  const changes = [
    ...(session.changes ?? session.changeLines.map((l) => ({ l, t: null }))),
    ...(Array.isArray(extra?.changes) ? extra.changes : []).map((t) => ({ l: null, t })),
  ];
  const changesAfter = (run) => changes.reduce((n, c) => n + (isAfter(c, run) ? 1 : 0), 0);

  const latest = new Map();
  for (const run of deciding) latest.set(run.category, run);
  const checks = Object.fromEntries([...latest].map(([category, run]) => [category, run.outcome]));
  const current = [...latest.values()].filter((run) => changesAfter(run) === 0);       // latest runs nothing changed after
  const passed = [...VERIFYING].filter((category) => current.some((run) => run.category === category && run.outcome === 'pass'));
  const last = deciding.at(-1) ?? null;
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
