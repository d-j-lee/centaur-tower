// Observed verification evidence: which checks actually ran, what their exit status proved, and
// whether project files changed afterwards. It reports what the transcript shows and never judges
// whether the work is *correct*.
import { VERIFYING } from './shell.js';
import { MOUNTED, asText, isWithin, resolveDots } from './text.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** A line number as the command reader gives one (analyzeCommand's `line`): a whole number from 0, else null. */
const lineNo = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

/**
 * How a run ended, as a check's result is read: the first that holds. `open`: no result yet, or none but the launch's ·
 * `denied`: it never ran · `background`: it was sent to the background, whatever its notice says · `cut`: the result says
 * it was cut off and marks no error · `masked`: its line hides how the check went · `pass` · `fail`. Of a run that counts()
 * it is one of the last three. How a call a person decided on ended is callOutcome's to say (outcome.js), not this.
 * @param {{ok?:boolean|null, denied?:boolean, background?:boolean, interrupted?:boolean, masked?:boolean}} c a command of the session model
 * @returns {'open'|'denied'|'background'|'cut'|'masked'|'pass'|'fail'}
 */
export function runOutcome(c) {
  if (c.ok === null) return 'open';
  if (c.denied) return 'denied';
  if (c.background) return 'background';
  if (c.ok && c.interrupted) return 'cut';
  if (c.masked) return 'masked';
  return c.ok ? 'pass' : 'fail';
}

/**
 * A check that finished in the foreground. One still running, or left in the background, has proven nothing yet; one
 * denied before it ran (`denied`: the human rejected it, a PreToolUse hook or auto mode refused it — GROUND-TRUTH §2)
 * proves nothing at all, though its error result reads like a failure. Nor does one the result says was cut off
 * (`interrupted`) and does not mark an error: what it printed until then is no pass. Marked an error, it is a failure.
 */
export const counts = (c) => c !== null && typeof c === 'object' && VERIFYING.has(c.category) && typeof c.ok === 'boolean' && c.background !== true && c.denied !== true && !(c.ok && c.interrupted === true);

/** The worktree a directory is in: the innermost `.claude/worktrees/<name>` on its path. */
const WORKTREE = /^(.*\/\.claude\/worktrees\/[^/]+)(?:\/|$)/;

/** A path on a Windows drive (`C:\…`, `C:/…`), or the drive itself. */
const ON_DRIVE = /^[a-zA-Z]:(?:[\\/]|$)/;
/** A whole POSIX path with nothing to resolve: no "\", no empty segment, no "." or "..". */
const PLAIN_POSIX = /^(?:\/(?!\.{0,2}(?:\/|$))[^/\\]+)+$/;

/**
 * The whole path of the file `p` names for a session standing in the directory `cwd`: separators as "/", "." and ".."
 * resolved, a relative path joined to `cwd`, its case as written. A leading `/c/`, `/cygdrive/c/` or `/mnt/c/` is a drive
 * only under a drive `cwd`: from anywhere else `/c` is a folder. A leading "//" is a network share (onShare), except under
 * a POSIX `cwd`, where it is the root. A path that begins with "~" (`~/notes.md`, `~user/notes.md`) is in a home directory
 * the text does not place, not in `cwd`: it is never joined. With no `cwd` a relative path stays relative.
 * @param {unknown} p @param {unknown} [cwd]
 * @returns {string|null} null for no path
 */
export function wholePath(p, cwd = null) {
  if (typeof p !== 'string' || p === '') return null;
  const dir = typeof cwd === 'string' ? cwd : '';
  const drive = ON_DRIVE.test(dir);
  // In a session on a POSIX path nearly every path is one of these: no split, no copy. On a drive none is, and each is worked out.
  if (!drive && PLAIN_POSIX.test(p)) return p;
  let full = p.replace(/\\/g, '/');
  if (drive) full = full.replace(MOUNTED, '$1:/');
  else if (/^\/(?![\\/])/.test(dir)) full = full.replace(/^\/+/, '/');
  if (dir && !/^[/~]/.test(full) && !ON_DRIVE.test(full)) full = `${dir.replace(/\\/g, '/').replace(/\/+$/, '')}/${full}`;
  const once = full.replace(/\/{2,}/g, '/');
  return full.startsWith('//') ? onShare(once) : resolveDots(once);
}

/**
 * A path that began with "//", its separators written once by now ("/host/share/a.md"), resolved. The long form of a share
 * ("//?/UNC/host/share/…") is the share, and a drive's ("//?/C:/…") the drive, as canonicalPath() reads them; another
 * device path keeps its head. No ".." climbs past the server and the share's name: Windows stops there.
 */
function onShare(once) {
  const long = /^\/[?.]\/(?:UNC(?=\/)|(?=[a-zA-Z]:(?:\/|$)))/i.exec(once)?.[0] ?? '';
  const named = once.slice(long.length);
  if (!named.startsWith('/')) return resolveDots(named);
  const [root] = /^\/[^/]*(?:\/[^/]+)?/.exec(named);
  return `/${root}${resolveDots(named.slice(root.length))}`;
}

/** Is it on a drive or a network share, where the case does not tell two files apart? */
const foldsCase = (path) => ON_DRIVE.test(path) || /^[\\/]{2}/.test(path);

/** The whole path of a file (wholePath) with the separator of the place it is in: "\\" on a drive or a network share. */
export function spelledPath(p, cwd = null) {
  const full = wholePath(p, cwd);
  return full !== null && foldsCase(full) ? full.replace(/\//g, '\\') : full;
}

/**
 * A file as one key, however it was spelled: its whole path (wholePath), in lower case where the case does not tell two
 * files apart: on a drive or a network share, and under "~" for a session that stands on one. A POSIX path keeps its case.
 * @returns {string|null} null for no path
 */
export function fileKeyOf(p, cwd = null) {
  const full = wholePath(p, cwd);
  if (full === null) return null;
  return foldsCase(full[0] === '~' && typeof cwd === 'string' ? cwd : full) ? full.toLowerCase() : full;
}

/**
 * Does work done in the directory `cwd` — by a subagent — say anything about this session's tree?
 * Yes when `cwd` is the directory the session started in or the one it is in now, or lies below
 * one of them — but not inside a worktree the session itself is not in: that is another checkout,
 * and a test passing there has not checked the edits made here.
 * @param {{cwd?:string|null, cwdNow?:string|null, stood?:Stood}} session `stood`: where else it has stood, given only to
 *   ask about what was changed (stoodApart); a check is asked about without it
 * @returns {boolean|null} null when it cannot be told: no directory given, or the session never said where it is
 */
export function inTree(session, cwd) {
  const roots = rootsOf(session);
  if (typeof cwd !== 'string' || cwd === '' || !roots.length) return null;
  if (!roots.some((root) => isWithin(cwd, root)) && !stoodOver(session, cwd).length) return false;
  return !otherCheckout(session, cwd);
}

/** The directories a session calls its own: where it started and where it is now. */
const rootsOf = (session) => [session?.cwd, session?.cwdNow].filter((dir) => typeof dir === 'string' && dir !== '');

/** Is `cwd` inside a worktree the session itself is not in — another checkout of the repository? */
export function otherCheckout(session, cwd) {
  if (typeof cwd !== 'string' || cwd === '') return false;
  const worktree = WORKTREE.exec(resolveDots(cwd))?.[1];
  return !!worktree && !rootsOf(session).some((root) => isWithin(root, worktree)) && session?.stood?.worktrees.has(fileKeyOf(worktree)) !== true;
}

/**
 * Where a session has stood, beside where it started and where it is now, as fileKeyOf() spells it: the directories, and
 * the worktrees they are in. Looked up, never walked: a session can have stood in thousands.
 * @typedef {{dirs:Set<string>, worktrees:Set<string>}} Stood
 */

/**
 * Adds a directory, and every worktree it is in, to where a session has stood. A worktree is one checkout: to have stood in
 * a folder of it is to have stood in it, whichever of its folders came first.
 */
export function addStood(stood, dir) {
  stood.dirs.add(fileKeyOf(dir).replace(/\/+$/, ''));
  for (let at = resolveDots(dir), worktree; (worktree = WORKTREE.exec(at)?.[1]); at = worktree.slice(0, worktree.lastIndexOf('/.claude/worktrees/'))) {
    const key = fileKeyOf(worktree);
    stood.worktrees.add(key);
    stood.dirs.add(key);
  }
}

/** The directories in `session.stood` that `path` is, or lies below. */
export function stoodOver(session, path) {
  const over = [];
  if (!session?.stood?.dirs.size) return over;
  for (let at = fileKeyOf(path) ?? ''; at; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) if (session.stood.dirs.has(at)) over.push(at);
  return over;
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
 * One transcript answers by its lines: it is written in the order things happened, whatever its clock
 * says — a clock that steps back, or a session resumed on a host whose clock is behind, stamps a later
 * edit earlier than the check before it. The clocks answer only for a change and a run in different
 * transcripts (the session's own and a subagent's), where line numbers compare nothing. When they
 * cannot tell — the same millisecond, or a record without a timestamp — the answer is "after": not proven.
 */
export function isAfter(change, run) {
  if (finite(change.l) && finite(run.line)) return change.l > run.line;
  if (finite(change.t) && finite(run.ts) && change.t !== run.ts) return change.t > run.ts;
  // One subagent command can both change files and check them (`npm install && npm test`): there the check comes last. A
  // command that changes files after its own check (`npm test && prettier --write .`) is stamped after it — by its line
  // here, and in a subagent's transcript by the time it ended (see markLateChange in session.js).
  return !(change.l === null && run.line === null && finite(change.t) && finite(run.ts));
}

/**
 * Where each run stands on the one timeline of all runs. A transcript keeps its own order — the session's
 * runs come in the order of their lines, a subagent's in the order its transcript has them — and its clock
 * only places it among the others: a run stands no earlier than the one before it in its own transcript,
 * and one without a clock stands where that one does. A subagent's run with nothing before it to stand by
 * (no clock, and first, or no transcript named) stands first, where it cannot be the latest.
 */
function timeline(own, delegated) {
  let clock = -Infinity;
  const lines = own.every((run) => finite(run.line)) ? [...own].sort((a, b) => a.line - b.line) : own;
  const placed = lines.map((run) => { if (finite(run.ts) && run.ts > clock) clock = run.ts; return { run, at: clock, own: 1 }; });
  const clocks = new Map();
  for (const run of delegated) {
    const before = run.agentId === null ? -Infinity : clocks.get(run.agentId) ?? -Infinity;
    const at = finite(run.ts) && run.ts > before ? run.ts : before;
    if (run.agentId !== null) clocks.set(run.agentId, at);
    placed.push({ run, at, own: 0 });
  }
  // The same instant: a subagent's run first, the session's own after it; otherwise in the order given, which is a transcript's own.
  return placed.sort((a, b) => (a.at === b.at ? 0 : a.at - b.at) || a.own - b.own).map((x) => x.run);
}

/** A run decides unless the command reader says it ran in another tree (`cd ../other && npm test`). */
export const decides = (run) => run?.elsewhere !== true;

/** The latest run of each category among the runs that decide, `runs` in timeline order (evidenceFor's `runs`). */
export function latestRuns(runs) {
  const latest = new Map();
  for (const run of Array.isArray(runs) ? runs : []) if (decides(run)) latest.set(run.category, run);
  return latest;
}

/**
 * The checks that stand as passed: each category's latest deciding run, where it passed, in timeline order. A change
 * is checked when one of them is not before it (isAfter) — the rule the state `verified` is made of, for a reader
 * that marks changes one by one (the cockpit's files window).
 */
export function standingPasses(runs) {
  const latest = new Set(latestRuns(runs).values());
  return (Array.isArray(runs) ? runs : []).filter((run) => latest.has(run) && run.outcome === 'pass');
}

/**
 * The run a state names (the attention signal's text, the run the state rests on): the latest run of a kind of check
 * whose latest outcome is `outcome` — not simply the last check that ran, and never one that ran somewhere else, which
 * decided nothing. One rule for every reader.
 * @param {{runs?:object[], checks?:Record<string,string>}|null} ev evidenceFor()
 * @param {'pass'|'fail'|'masked'} outcome
 * @param {string[]|null} [kinds] only these kinds of check
 * @returns {object|null}
 */
export function namedRun(ev, outcome, kinds = null) {
  const runs = Array.isArray(ev?.runs) ? ev.runs : [];
  return runs.findLast((r) => r && !r.elsewhere && ev.checks?.[r.category] === outcome && (!kinds || kinds.includes(r.category))) ?? null;
}

/**
 * The run a state rests on (evidenceFor's `restsOn`): the one the deck's gauge names beside the state — the run the
 * attention signal names (failing, unclear) and "검사만 따로 다시 돌리기" asks for (unclear). Which is not always the most
 * recent check: lint may be what fails while a build ran after it. failing: the latest run of a kind that fails ·
 * verified: the latest run of a kind that passed after the last change · stale: the latest run of a kind whose latest run
 * passed, before the changes · unclear: the latest run of a kind whose result is hidden. Never a run made in another
 * tree (namedRun). Any other state rests on no run.
 * @param {{state?:string, runs?:object[], checks?:Record<string,string>, passed?:string[]}|null} ev evidenceFor()
 * @returns {object|null}
 */
export function restingRun(ev) {
  switch (ev?.state) {
    case 'failing': return namedRun(ev, 'fail');
    case 'verified': return namedRun(ev, 'pass', Array.isArray(ev.passed) ? ev.passed : []);
    case 'stale': return namedRun(ev, 'pass');
    case 'unclear': return namedRun(ev, 'masked');
    default: return null;
  }
}

/**
 * @param {object} session session model
 * @param {{changes?:number[], runs?:{ts:number, cmd:string, check?:string|null, checkLine?:number|null, category:string, ok:boolean|null, masked:boolean, background:boolean, exit?:number|null, ms?:number|null, agentId?:string, elsewhere?:boolean, denied?:boolean}[]}|null} [extra]
 *   what the session's subagents did, which its own transcript does not record: the times of their
 *   project changes and the commands they ran (checks are picked out here), each subagent's in the
 *   order its transcript has them — `agentId` says which runs share a transcript.
 * @returns {{state:'na'|'none'|'failing'|'unclear'|'stale'|'verified', last:object|null, editsAfter:number, runs:object[],
 *            checks:Record<string,'pass'|'fail'|'masked'>, passed:string[], restsOn:object|null, unclearRun:object|null}}
 *   Every category of check (test, typecheck, lint, build) is judged by its latest run. A run the
 *   command reader says ran somewhere else (`elsewhere`: `cd ../other && npm test`) checked another
 *   tree: it is listed in `runs` and decides nothing — not the state, not `checks`, not `last`.
 *   na: nothing changed · none: changes but no check observed · failing: some category's latest run failed ·
 *   verified: at least one category passed after the last change and none is failing ·
 *   unclear: none passed after the last change, but one ran after it whose result is hidden (`masked`: a pipe, `|| true`, `;`, or no
 *   error recorded for a line that ends in a command such as grep or git diff, analyzeCommand's softEnd) ·
 *   stale: checks ran only before the last change.
 *   last: the most recent run that decides · editsAfter: changes after it · runs: every run, oldest first (line is null for a subagent's;
 *   checkLine: the line of its command the check was typed on, as the command reader placed it — null when none was recorded;
 *   exitUnsaid: `exit` is filled in, the record says no code — no such key where it says one) ·
 *   checks: latest outcome per category · passed: the categories whose latest run passed after the last change ·
 *   restsOn: the run the state rests on (restingRun) · unclearRun: the same run where the state is unclear, else null.
 */
export function evidenceFor(session, extra = null) {
  const asSaid = (run, c) => { if (c.exitUnsaid === true) run.exitUnsaid = true; return run; };
  const own = session.commands.filter(counts).map((c) => asSaid({ line: c.line, ts: c.ts, cmd: c.cmd, check: c.check ?? null, checkLine: lineNo(c.checkLine), category: c.category, ms: c.ms, exit: c.exit, outcome: runOutcome(c), agentId: null, elsewhere: c.elsewhere === true }, c));
  const delegated = (Array.isArray(extra?.runs) ? extra.runs : []).filter(counts)
    .map((r) => asSaid({ line: null, ts: finite(r.ts) ? r.ts : null, cmd: asText(r.cmd), check: asText(r.check) || null, checkLine: lineNo(r.checkLine), category: r.category, ms: finite(r.ms) ? r.ms : null, exit: finite(r.exit) ? r.exit : null, outcome: runOutcome(r), agentId: asText(r.agentId) || null, elsewhere: r.elsewhere === true }, r));
  const runs = timeline(own, delegated);
  const deciding = runs.filter(decides);

  const changes = [
    ...(session.changes ?? session.changeLines.map((l) => ({ l, t: null }))),
    ...(Array.isArray(extra?.changes) ? extra.changes : []).map((t) => ({ l: null, t })),
  ];
  const changesAfter = (run) => changes.reduce((n, c) => n + (isAfter(c, run) ? 1 : 0), 0);

  const latest = latestRuns(runs);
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
  const ev = { state, last, editsAfter, runs, checks, passed };
  // Every state names the run it rests on, by the rule the attention signal names a run with: every reader (the lite
  // detail, the deck's gauge, a snapshot that carries this whole) gets the one run. An unclear state's is also the run
  // "검사만 따로 다시 돌리기" asks for again.
  ev.restsOn = restingRun(ev);
  ev.unclearRun = state === 'unclear' ? ev.restsOn : null;
  return ev;
}
