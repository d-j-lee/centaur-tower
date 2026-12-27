// The failure report the CI workflow leaves on a pull request (.github/workflows/ci.yml). GitHub runs a `shell: bash`
// step as `bash --noprofile --norc -eo pipefail <file>`, so any line of a report that ends non-zero ends it before the
// comment is posted, and continue-on-error hides that: grep that finds no failure (1), grep cut off by head (141). Each
// report step runs here as GitHub runs it, with a stub `gh`, against the logs a failed run leaves. Skipped where no
// bash is found (on Windows, Git Bash as Claude Code finds it).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { gitBashFor } from '../../src/cli/statusline.js';
import { setupText } from '../../src/cli/statussetup.js';
import { integrations } from '../../src/cli/integrations.js';
import { E2E_RATE } from '../../scripts/sockets.js';
import { SESSION_NAME, ascii, claudeShell, run as runProgram, snippetCommand } from '../../scripts/install-smoke.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { WEB_DIR } from '../../src/cli/tower.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const YML = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
const LAB = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'win-probe.yml'), 'utf8');

/** The line that names a job, with a comment after the name or without one. */
const JOB = /^ {2}([A-Za-z0-9_-]+):(?: +#.*)?\s*$/;
/** The jobs of the workflow, each with its steps as written: the lines of each `- ` item under `steps:`. */
function jobsOf(yml) {
  const jobs = {};
  let inJobs = false;
  let steps = null;
  for (const line of yml.split('\n')) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (/^[^\s#]/.test(line)) inJobs = false;
    const job = inJobs && JOB.exec(line);
    if (job) { steps = []; jobs[job[1]] = steps; continue; }
    if (!steps) continue;
    if (/^ {6}- /.test(line)) steps.push([line.slice(8)]);
    else if (steps.length && (line.trim() === '' || /^ {8}/.test(line))) steps.at(-1).push(line.slice(8));
  }
  return jobs;
}
/** A step's `run: |` block (a comment may follow the bar), dedented; null when it has none. */
function runOf(step) {
  const at = step.findIndex((l) => /^run: \|(?: +#.*)?\s*$/.test(l));
  if (at < 0) return null;
  const body = [];
  for (const l of step.slice(at + 1)) { if (l.trim() && !/^ {2}/.test(l)) break; body.push(l.slice(2)); }
  return `${body.join('\n').replace(/\n+$/, '')}\n`;
}
/** A step's own value for a key, without the blanks and the comment after it; null when it has none. */
const field = (step, key) => step.map((l) => new RegExp(`^(?:- )?${key}: (.*?)(?: +#.*)?\\s*$`).exec(l)?.[1]).find((v) => v !== undefined) ?? null;
/** Each job's own time limit, in minutes (its `timeout-minutes`); null when it has none. */
function jobLimits(yml) {
  const out = {};
  let inJobs = false;
  let job = null;
  for (const line of yml.split('\n')) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (/^[^\s#]/.test(line)) inJobs = false;
    const named = inJobs && JOB.exec(line);
    if (named) { job = named[1]; out[job] = null; continue; }
    const limit = job && /^ {4}timeout-minutes: (\d+)\b/.exec(line);
    if (limit) out[job] = Number(limit[1]);
  }
  return out;
}
/** The workflow's triggers as written under `on:`: each event, with the lines under it (indent dropped). */
function triggersOf(yml) {
  const out = {};
  let inOn = false;
  let event = null;
  for (const line of yml.split('\n')) {
    if (/^on:\s*$/.test(line)) { inOn = true; continue; }
    if (/^\S/.test(line)) inOn = false;
    if (!inOn || !line.trim() || /^\s*#/.test(line)) continue;
    const top = /^ {2}([a-z_]+):\s*(.*)$/.exec(line);
    if (top) { event = top[1]; out[event] = top[2] ? [top[2]] : []; } else if (event) out[event].push(line.slice(4));
  }
  return out;
}
/** Each job's own `key: value` lines (`runs-on`, `timeout-minutes`, ...), not its steps', without a trailing comment. */
function jobKeys(yml) {
  const out = {};
  let inJobs = false;
  let job = null;
  for (const line of yml.split('\n')) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (/^[^\s#]/.test(line)) inJobs = false;
    const named = inJobs && JOB.exec(line);
    if (named) { job = named[1]; out[job] = {}; continue; }
    const kv = job && inJobs && /^ {4}([a-z-]+):(?: (.*?))?\s*(?:#.*)?$/.exec(line);
    if (kv) out[job][kv[1]] = kv[2] ?? '';
  }
  return out;
}
/**
 * A job's lines as written, comments too: the comment just above its name (which is the job's own), then everything to
 * the next job's comment or name, or the end. Empty when there is no such job.
 */
function jobText(yml, name) {
  const lines = yml.split('\n');
  const at = lines.findIndex((l) => JOB.exec(l)?.[1] === name);
  if (at < 0) return '';
  let start = at;
  while (start > 0 && /^ {2}#/.test(lines[start - 1])) start--;
  const end = lines.findIndex((l, i) => i > at && (JOB.test(l) || /^[^\s#]/.test(l)));
  let stop = end < 0 ? lines.length : end;
  while (stop > at + 1 && /^ {2}#/.test(lines[stop - 1])) stop--;
  return lines.slice(start, stop).join('\n');
}
/** Lines without their comments, the blank ones left out: a comment, and where it stands, changes nothing of what they say. */
const said = (lines) => lines.map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd()).filter((l) => l.trim());
/** What the workflow and each of its jobs grant the token under `permissions:`, in no order: '' is the workflow. */
function grantsOf(yml) {
  const out = {};
  let where = '';
  let block = null;               // the grants being read, and the indent of their `permissions:`
  for (const line of said(yml.split('\n'))) {
    const indent = line.search(/\S/);
    if (block && indent <= block.indent) block = null;
    if (block) { out[where].push(line.trim()); out[where].sort(); continue; }
    if (/^\S/.test(line)) where = '';
    where = JOB.exec(line)?.[1] ?? where;
    const own = /^( *)(["']?)permissions\2:(.*)$/.exec(line);
    if (!own) continue;
    out[where] = own[3].trim() ? [own[3].trim()] : [];
    block = { indent };
  }
  return out;
}
/** A top-level block's own `key: value` lines (`concurrency`, ...) as written, without a trailing comment. */
function blockOf(yml, name) {
  const out = {};
  let inside = false;
  for (const line of yml.split('\n')) {
    if (line === `${name}:`) { inside = true; continue; }
    if (/^\S/.test(line)) inside = false;
    const kv = inside && /^ {2}([a-z-]+): (.*?)\s*(?:#.*)?$/.exec(line);
    if (kv) out[kv[1]] = kv[2];
  }
  return out;
}
/**
 * A workflow's keys outside its scripts, in order, each with the keys above it (an item of a list by its number) and its
 * value. This is no YAML parser: it reads the one way ci.yml is written, and what it cannot read so is in `unread` rather
 * than passed over, for YAML might find a key there. That way is `key: value` on one line, `key:` over the lines under it,
 * `- ` before an item's first key, and `run: |` over a script: so not a quoted key, a blank before the colon, a value on
 * the next line, a {…} or an alias, nor any character outside printable ASCII, since YAML ends a line at some of them.
 */
const PLAIN = /^ *(- )?([A-Za-z][\w-]*):(?: ([^\s#&*!|>'"%@`{[?-].*?|\{\}|\[[\w., -]*\]|\|))?(?: +#.*)?$/;
function keysOf(yml) {
  const keys = [];
  const unread = [];
  let above = [];        // the keys and items this line may stand under, each with its column
  let script = null;     // the column of the key whose script (`run: |`) these lines are
  let items = 0;
  for (const line of yml.split('\n')) {
    if (/[^ -~]/.test(line)) { unread.push(line); continue; }
    const col = line.search(/\S/);
    if (col < 0 || (script !== null && col > script)) continue;
    script = null;
    if (line[col] === '#') continue;
    const [, item, key, value = ''] = PLAIN.exec(line) ?? [];
    if (!key) { unread.push(line); continue; }
    above = above.filter((a) => a.col < col);
    if (item) above.push({ col, is: items++ });
    keys.push({ above: above.map((a) => a.is), key, value });
    above.push({ col: item ? col + 2 : col, is: key });
    if (value === '|') script = item ? col + 2 : col;
  }
  return { keys, unread };
}
/**
 * What could keep a job or a step from deciding, each as `where > key: value`: every `if`, `continue-on-error`, `shell`
 * and `defaults` of the workflow, a step's by its name (or by what it runs), every variable set for more than one step or
 * named BASH_ENV (bash runs the file it names before a step's lines), and every line keysOf could not read.
 */
function waysOut(yml) {
  const { keys, unread } = keysOf(yml);
  const nameOf = (item) => ['name', 'run', 'uses'].map((key) => keys.find((k) => k.key === key && k.above.at(-1) === item)?.value).find(Boolean) ?? 'a step with no name';
  const wide = ({ above, key }) => /^env$/i.test(key) && !above.some((a) => typeof a === 'number');
  const found = keys.filter((k) => /^(?:if|continue-on-error|shell|defaults|BASH_ENV)$/i.test(k.key) || wide(k)).map(({ above, key, value }) => {
    const where = above.filter((a) => a !== 'jobs' && a !== 'steps').map((a) => (typeof a === 'number' ? nameOf(a) : a));
    return [...where, `${key}: ${value}`.trimEnd()].join(' > ');
  });
  return [...found, ...unread.map((line) => `not read (printable ASCII only, one key a line; no quoted, flow or folded value), write it plainly: ${line.trim()}`)];
}
/** An `if:` as GitHub reads it: without the ${{ }} that YAML needs around an expression starting with `!`. */
const condOf = (step) => (field(step, 'if') ?? '').replace(/^\$\{\{\s*(.*?)\s*\}\}$/, '$1');
const JOBS = jobsOf(YML);
const LAB_JOBS = jobsOf(LAB);
/**
 * The job that gathers the others into the one check a ruleset can require (D101): it reads their results and fails
 * when one did not succeed. It writes no log and posts no report, since the job that failed posts its own, and so it is
 * given no token. The rules for reports and the logs they quote below are the other jobs'.
 */
const GATHER = 'quality';
// The jobs that run on a push to main alone: there is no pull request to post a failure on, so they have no report and
// their failure is the run's (the release ledger, scripts/release-ledger.js). ci quality does not wait for them: they run
// after the merge they would have to gate.
const PUSH_ONLY = ['ledger'];
/** The jobs that run on a pull request and post their failure on it: every job but ci quality and the push-only ones. */
const REPORTING = Object.keys(JOBS).filter((job) => job !== GATHER && !PUSH_ONLY.includes(job));
/** Each reporting job's report: the step that posts the comment. */
const REPORTS = Object.fromEntries(REPORTING.map((name) => [name, JOBS[name].map(runOf).find((r) => r?.includes('gh pr comment')) ?? null]));

const BASH = process.platform === 'win32'
  ? gitBashFor(process.env, (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } })
  : (spawnSync('bash', ['-c', 'exit 0']).status === 0 ? 'bash' : null);

// TAP as scripts/test.js streams it into the log when stdout is not a terminal: a subtest's lines are indented.
const ok = (n, name, pad = '') => [`# Subtest: ${name}`, `ok ${n} - ${name}`, '  ---', '  duration_ms: 0.41', "  type: 'test'", '  ...'].map((l) => pad + l);
const notOk = (n, name, why, pad = '') => [
  `# Subtest: ${name}`, `not ok ${n} - ${name}`, '  ---', '  duration_ms: 1.27', "  type: 'test'", "  location: '/w/test/unit/x.test.js:9:1'",
  "  failureType: 'testCodeFailure'", `  error: '${why}'`, "  code: 'ERR_ASSERTION'", "  name: 'AssertionError'", '  expected: 2', '  actual: 1',
  "  operator: 'strictEqual'", '  stack: |-', '    TestContext.<anonymous> (file:///w/test/unit/x.test.js:9:30)', '  ...',
].map((l) => pad + l);
const tap = (tests, { end = true } = {}) => {
  const failed = tests.filter((l) => /^not ok/.test(l)).length;
  const lines = ['TAP version 13', ...tests];
  if (end) lines.push(`1..${tests.filter((l) => /^(?:not )?ok \d/.test(l)).length}`, '# tests 40', `# fail ${failed}`);
  return `${lines.join('\n')}\n`;
};
const passing = Array.from({ length: 30 }, (_, i) => ok(i + 1, `passes ${i + 1}`)).flat();
const STATIC_FAIL = '  ok   syntax  231 files\n  FAIL interface strings  sl.setup.x has no English\n';

/**
 * How a job ends, as the logs it leaves: `static` is what the check job's static checks wrote (ci-report.log), `tap`
 * the test stream (ci-unit.log in the check job, ci-report.log in the others). A missing one is not there.
 */
const ENDINGS = {
  'a static check failed and the tests passed': { static: STATIC_FAIL, tap: tap(passing), shows: ['sl.setup.x has no English', '# fail 0'] },
  'the tests never ended (the stream stops at an ok)': { tap: tap(passing, { end: false }), shows: ['ok 30 - passes 30'] },
  'one test failed': { tap: tap([...passing, ...notOk(31, 'fails', 'the reason')]), shows: ['not ok 31 - fails', 'the reason'] },
  'three hundred tests failed (more than the pipe holds)': { tap: tap(Array.from({ length: 300 }, (_, i) => notOk(i + 1, `fails ${i + 1}`, `reason ${i + 1} ${'x'.repeat(200)}`)).flat()), shows: ['not ok 1 - fails 1', 'reason 1 '] },
  // The far zones' log (the check job's alone) as long: its section is cut too, and the report still posted.
  'three hundred tests failed in a far zone too': {
    tap: tap([...passing, ...notOk(31, 'fails', 'the reason')]),
    tz: `--- TZ=Pacific/Auckland\n${tap(Array.from({ length: 300 }, (_, i) => notOk(i + 1, `far ${i + 1}`, `far reason ${i + 1} ${'x'.repeat(200)}`)).flat())}`,
    shows: ['not ok 31 - fails', 'the reason', '--- TZ=Pacific/Auckland', 'not ok 1 - far 1'],
  },
  'a subtest failed': {
    tap: tap([...passing, '# Subtest: parent', ...ok(1, 'inner passes', '    '), ...notOk(2, 'inner fails', 'the inner reason', '    '), '    1..2', ...notOk(31, 'parent', '1 subtest failed')]),
    shows: ['    not ok 2 - inner fails', 'the inner reason', 'not ok 31 - parent'],
  },
  'the job failed before anything ran': { shows: ['failed before'] },
};
/**
 * How the install job ends, as the log its steps write (ci-install.log): each step's name as it starts, what it proved,
 * and the reason it failed. A step stopped at its time limit leaves its name last.
 */
const INSTALL_ENDINGS = {
  'a step failed and said why': { log: '--- unpack the ZIP as a colleague does\nok: unpacked\n--- doctor in Windows PowerShell 5.1\nFAILED: doctor exited 1\n', shows: ['--- doctor in Windows PowerShell 5.1', 'FAILED: doctor exited 1'] },
  'a step reached its time limit (the log ends at its name)': { log: '--- unpack the ZIP as a colleague does\nok: unpacked\n--- demo answers GET / with 200\n', shows: ['--- demo answers GET / with 200'] },
  'a long log (more than the pipe holds)': { log: `${Array.from({ length: 2000 }, (_, i) => `ok: line ${i} ${'x'.repeat(100)}`).join('\n')}\n--- npm\nFAILED: the last reason\n`, shows: ['FAILED: the last reason'] },
  'the job failed before the walk began': { shows: ['failed before'] },
};
/** The logs a job's report reads, as a job that ended so leaves them. */
const logsOf = (job, ending) => {
  if (job === 'check') return { 'ci-report.log': ending.static, 'ci-unit.log': ending.tap, 'ci-unit-tz.log': ending.tz };
  if (job === 'install') return { 'ci-install.log': ending.log };
  return { 'ci-report.log': ending.tap };
};

/**
 * Runs a report as GitHub would, in a directory holding these logs; `gh` is a stub that keeps what it was asked. `before`
 * is bash run ahead of the report (a stub of its own). The Node running the tests is on the PATH, as setup-node puts one.
 */
function report(script, logs, { before = '' } = {}) {
  const dir = tmpDir('centaur-ci-');
  for (const [name, text] of Object.entries(logs)) if (typeof text === 'string') fs.writeFileSync(path.join(dir, name), text);
  // A function comes before any gh on the PATH: the real one is never run.
  const stub = 'gh() { printf \'%s\\n\' "$*" >> gh.calls; while [ $# -gt 0 ]; do if [ "$1" = --body-file ]; then cat "$2" > gh.body; fi; shift; done; }\n';
  fs.writeFileSync(path.join(dir, 'step.sh'), stub + before + script);
  const env = { ...process.env, GH_TOKEN: 'x', TITLE: 'check (windows-latest, node 22)', HEAD_SHA: '0123456789abcdef', PR_NUMBER: '7', GITHUB_REPOSITORY: 'o/r' };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${path.dirname(process.execPath)}${path.delimiter}${env[pathKey] ?? ''}`;
  const r = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', 'step.sh'], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  return { status: r.status, stderr: r.stderr, calls: read('gh.calls'), body: read('gh.body') ?? '' };
}

// The deployment the tower is written for is Windows (README), and the basics have been checked on both runners up to
// 0.5.0. So CI runs on Windows runners alone (D101): check and render on both Node lines (D59), e2e on Node 26, and the
// README's install path from a ZIP on Node 22, the README's minimum. CI does not run Linux.
test('CI runs on Windows runners only (D101): check and render on Node 22 and 26, e2e on Node 26, the install walk on Node 22', () => {
  const matrices = {};
  let job = null;
  for (const line of YML.split('\n')) {
    const named = JOB.exec(line);
    if (named) { job = named[1]; matrices[job] = {}; continue; }
    const kv = job && /^ {8}(os|node): \[(.*)\]\s*$/.exec(line);
    if (kv) matrices[job][kv[1]] = kv[2].split(',').map((v) => v.trim());
  }
  assert.deepEqual(matrices.check, { os: ['windows-latest'], node: ['22', '26'] });
  assert.deepEqual(matrices.render, { os: ['windows-latest'], node: ['22', '26'] });
  assert.deepEqual(matrices.e2e, { os: ['windows-latest'] });
  // Nothing else in a matrix: an `exclude:` would drop one of those runs, an `include:` add or change one.
  const { keys } = keysOf(YML);
  const inMatrix = (name) => keys.filter((k) => k.above.join(' > ') === `jobs > ${name} > strategy > matrix`).map((k) => k.key);
  assert.deepEqual(['check', 'render', 'e2e'].map(inMatrix), [['os', 'node'], ['os', 'node'], ['os']]);
  const nodeOf = (name) => keys.filter((k) => k.above[1] === name && k.key === 'node-version').map((k) => [k.above.at(-1), k.value]);
  for (const name of ['check', 'render']) assert.deepEqual(nodeOf(name), [['with', '${{ matrix.node }}']], `${name} on its matrix's Node`);
  const setup = JOBS.e2e.find((st) => /actions\/setup-node/.test(st[0]));
  assert.equal(setup && setup.map((l) => /^\s*node-version: (.*)$/.exec(l)?.[1]).find(Boolean), '26', 'e2e on Node 26');
  // The install walk: one Windows runner, no matrix, on the lowest Node the README admits (package.json's engines).
  assert.equal(jobKeys(YML).install?.['runs-on'], 'windows-latest');
  assert.equal(jobKeys(YML).install?.strategy, undefined, 'no matrix');
  const min = /^>=(\d+)$/.exec(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).engines.node)?.[1];
  const installSetup = JOBS.install?.find((st) => /actions\/setup-node/.test(st[0]));
  assert.equal(installSetup && installSetup.map((l) => /^\s*node-version: (.*)$/.exec(l)?.[1]).find(Boolean), min, `the install walk on Node ${min}`);
  assert.doesNotMatch(YML, /ubuntu|macos/i, 'no other runner anywhere in the workflow');
});

// A comment may follow a job's name. Read past, the job would count as more steps of the one above it, and nothing below
// would ask whether ci quality waits for it. Nor does a comment at the left margin end the jobs: YAML passes over it, and
// a job below it runs as any other does.
test('a comment after a job\'s name, or at the left margin under it, hides no job: its steps, its keys, its limit and its text are read as without it', () => {
  for (const [yml, jobs] of [[YML, JOBS], [LAB, LAB_JOBS]]) {
    for (const job of Object.keys(jobs)) {
      for (const note of ['   # a note: on it', '\n# a note: at the margin']) {
        const noted = yml.replace(new RegExp(`^  ${job}:.*$`, 'm'), () => `  ${job}:${note}`);
        assert.notEqual(noted, yml, job);
        assert.deepEqual([jobsOf(noted), jobKeys(noted), jobLimits(noted)], [jobs, jobKeys(yml), jobLimits(yml)], `${job}:${note}`);
        const below = (text) => text.split('\n').filter((l) => !l.startsWith(`  ${job}:`) && !l.startsWith('# a note'));
        for (const name of Object.keys(jobs)) assert.deepEqual(below(jobText(noted, name)), below(jobText(yml, name)), `${job}:${note}, ${name}'s text`);
      }
    }
  }
  // A job after the last one, under such a comment, is one more.
  const more = `${YML}\n# One more.\n  one-more:\n    timeout-minutes: 5\n    uses: ./.github/workflows/one-more.yml\n`;
  for (const read of [jobsOf, jobKeys, jobLimits]) assert.deepEqual(Object.keys(read(more)), [...Object.keys(JOBS), 'one-more'], read.name);
});

/** The reporting jobs whose last step is not the one that posts the report. */
const notReportLast = (jobs) => REPORTING.filter((job) => !runOf(jobs[job].at(-1))?.includes('gh pr comment'));
test('every job of the workflow but ci quality and the push-only ones has a report step that posts its failure on the pull request, as its last step', () => {
  const names = Object.keys(JOBS);
  assert.deepEqual(names, ['check', 'render', 'e2e', 'install', 'quality', 'ledger'], `ci.yml's jobs are ${names.join(', ')}: name a new one here. One that runs on a pull request goes in ci quality's needs (left out, its failure blocks nothing) and gets a time limit and a last step that posts its failure; one that runs on a push to main alone goes in PUSH_ONLY`);
  assert.deepEqual(Object.keys(REPORTS), ['check', 'render', 'e2e', 'install']);
  for (const [job, script] of Object.entries(REPORTS)) assert.ok(script, `${job}: no step runs gh pr comment`);
  const early = notReportLast(JOBS);
  assert.deepEqual(early, [], `${early.join(', ')}: move the step that posts the failure to the end of the job. Its if: is failure(), which is false until a step above it has failed, so a failure below it is never posted`);
  // The rule on the same steps with each job's last one first: the report is there, and not last.
  assert.deepEqual(notReportLast(Object.fromEntries(REPORTING.map((job) => [job, [JOBS[job].at(-1), ...JOBS[job].slice(0, -1)]]))), REPORTING);
  // ci quality fails only when a job it waits for did not succeed, and that job's report is already on the pull request.
  assert.deepEqual((JOBS[GATHER] ?? []).map(runOf).filter((r) => r?.includes('gh pr comment')), [], 'ci quality posts no report');
  for (const job of PUSH_ONLY) assert.ok(!JOBS[job].some((s) => /gh pr comment/.test(s.join('\n'))), `${job}: runs on a push to main, where there is no pull request to post on`);
});

const setsNode = (step) => /^actions\/setup-node@/.test(field(step, 'uses') ?? '');
/**
 * The steps that run something before the job's setup-node step has, by name or by what they run; every one when the job
 * has no such step. They run on whatever Node the runner has.
 */
const beforeNode = (steps) => {
  const at = steps.findIndex(setsNode);
  return steps.slice(0, at < 0 ? steps.length : at).filter((s) => field(s, 'run') !== null).map((s) => field(s, 'name') ?? field(s, 'run'));
};
// The install and ledger jobs have the order of all their steps in tests of their own, below.
test('the check, render and e2e jobs run nothing before their setup-node step: a suite above it would test the runner\'s own Node, the same one in both runs of a matrix', () => {
  for (const job of ['check', 'render', 'e2e']) {
    const steps = JOBS[job];
    assert.deepEqual(beforeNode(steps), [], `${job}: move the setup-node step above these, which run on whatever Node the runner has`);
    // The rule on the steps in another order, and without that step: every step that runs something is found.
    const others = steps.filter((s) => !setsNode(s));
    const running = others.filter((s) => s.some((l) => /^run: /.test(l)));
    assert.ok(running.length >= 2, `${job}: its suite and its report`);
    for (const order of [[...others, ...steps.filter(setsNode)], others]) assert.equal(beforeNode(order).length, running.length, job);
  }
});

// On a pull request, a newer push makes the older run useless, so it is cancelled. The group is the pull request's, so
// any other run of it does the same: a reopening, or a re-run of an older run. Outside a pull request the group cancels
// nothing: a run on main is the record that the merged tree passed (0.6.0's push run started 55 s after 0.5.3's rerun on
// main had ended). A group per ref is not enough even with cancelling off for main: by default a group holds one waiting
// run, and the next push to main would replace it. So the group is the pull request's number, or else the run's own id.
// A merge queue (merge_group) would run CI as a pull request does, so a ruleset could require it there.
test('CI runs on a push to main, a pull request and the merge queue, and its concurrency group cancels a run only for another run of the same pull request', () => {
  assert.deepEqual(triggersOf(YML), { push: ['branches: [main]'], pull_request: [], merge_group: [] });
  assert.deepEqual(blockOf(YML, 'concurrency'), {
    group: 'ci-${{ github.event.pull_request.number || github.run_id }}',
    'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
  });
});

// The one name a ruleset requires (D101), in place of six that follow the matrices and the job names. It waits for every
// job that runs on a pull request and passes only when each succeeded: failed, cancelled and skipped all fail it. None of
// those jobs has an `if:`, so a skipped one was never run and proved nothing. The release ledger runs on a push to main
// alone, after the merge, so it is not among them. It runs under always(): a job that needs a failed job is otherwise
// skipped, and GitHub counts a skipped required check as passed (docs: jobs.<job_id>.if); !cancelled() would skip it on
// a cancelled run, the same hole. No checkout, no permissions, one bash step on the runner every job here uses.
const RESULTS_LINE = "  RESULTS: ${{ join(needs.*.result, ' ') }}";
test('ci quality waits for every job that runs on a pull request, runs whatever they did, and reads their results with nothing checked out', () => {
  const keys = jobKeys(YML)[GATHER];
  assert.ok(keys, 'a quality job');
  assert.equal(keys.name, 'ci quality');
  assert.equal(keys.if, 'always()');
  assert.equal(keys['runs-on'], 'windows-latest');
  assert.equal(keys.permissions, '{}', 'no token: it reads only what GitHub gives it');
  assert.equal(keys.strategy, undefined, 'no matrix: one name');
  assert.ok(Number.isInteger(jobLimits(YML)[GATHER]), 'a time limit of its own');
  const needs = /^\[(.*)\]$/.exec(keys.needs ?? '')?.[1].split(',').map((s) => s.trim());
  assert.deepEqual(needs, REPORTING, `every job that runs on a pull request, since one left out blocks nothing when it fails: write needs: [${REPORTING.join(', ')}], on one line`);
  const steps = JOBS[GATHER];
  assert.equal(steps.length, 1, 'one step');
  assert.deepEqual(steps.flat().filter((l) => /^\s*(?:- )?uses:/.test(l)), [], 'no action: nothing checked out or set up');
  assert.equal(field(steps[0], 'shell'), 'bash');
  assert.ok(steps[0].includes(RESULTS_LINE), `the results of every job it needs, in RESULTS: ${steps[0].join('\n')}`);
});

// A step whose `if:` is false is skipped, and a step under continue-on-error counts as passed when it fails: either way
// its job succeeds, and ci quality reads that success. A bash step under another `shell:` than `bash` (its own, or one
// from a `defaults:` over it) loses the -e and pipefail that end it at a failing line. So each such line the workflow has
// is named here with its reason, and a new or a changed one is a decision to take, not something to find out later.
const AFTER_CHECK = "!cancelled() && (steps.check.outcome == 'success' || steps.check.outcome == 'failure')";
const under = (place, ...lines) => lines.map((line) => `${place} > ${line}`);
const WAYS_OUT = [
  // The suites. The unit tests run whether the static checks passed or failed, but not when the job failed before those ran.
  ...under('check > check', 'shell: bash'),
  ...under('check > unit tests', `if: \${{ ${AFTER_CHECK} }}`, 'shell: bash'),
  ...under('check > unit tests in far time zones', `if: \${{ runner.os == 'Windows' && ${AFTER_CHECK} }}`, 'shell: bash'),
  ...under('render > render', 'shell: bash'),
  // The socket tables are measurements of a Windows runner, around the e2e that decides.
  ...under('e2e > socket table before e2e (Windows)', "if: runner.os == 'Windows'", 'continue-on-error: true', 'shell: pwsh'),
  ...under('e2e > e2e', 'shell: bash'),
  ...under('e2e > socket table (Windows)', "if: ${{ !cancelled() && runner.os == 'Windows' }}", 'continue-on-error: true', 'shell: pwsh'),
  // The install walk is PowerShell 7, and Windows PowerShell 5.1 where a step is about that one.
  ...under('install', 'defaults:', 'defaults > run > shell: pwsh', 'help in Windows PowerShell 5.1 > shell: powershell', 'doctor in Windows PowerShell 5.1 > shell: powershell'),
  // A report is posted only for a failure on a pull request, and a fork's token cannot comment: the job has failed either way.
  ...['check', 'render', 'e2e', 'install'].flatMap((job) => under(`${job} > report the failure on the pull request`, "if: failure() && github.event_name == 'pull_request'", 'continue-on-error: true', 'shell: bash')),
  // ci quality runs whatever the others did; the ledger runs on a push to main alone.
  ...under('quality', 'if: always()', 'every other job succeeded > shell: bash'),
  ...under('ledger', "if: github.event_name == 'push' && github.ref == 'refs/heads/main'", 'release ledger > shell: bash'),
];
test('nothing that decides CI can be switched off or fail without failing its job: every if, continue-on-error, shell and defaults of the workflow is one of those named, and every line of it is written so that one would be seen', () => {
  assert.deepEqual(waysOut(YML).sort(), [...WAYS_OUT].sort());
});

test('a line that switches a step or a job off, or could hide one that does, is found in whatever way YAML lets it be written', () => {
  const now = waysOut(YML).join('\n');
  const missed = [];
  const added = (what, from, to) => {
    const yml = YML.replace(from, () => to);
    assert.notEqual(yml, YML, `${what}: this test edits a copy of ci.yml, and what the edit replaces is not there: ${from}. Write that line as it was, or change it here too`);
    if (waysOut(yml).join('\n') === now) missed.push(what);
  };
  const step = '      - name: e2e\n';
  const col = ' '.repeat(8);
  for (const line of [
    'if: false', '"if": false', "'if': false", 'if : false', 'if:   false', 'if:\n          false', 'if: >-\n          false', 'IF: false', '!!str if: false', '? if\n        : false',
    'continue-on-error: true', '"continue-on-error": true', "'continue-on-error' : true", 'continue-on-error:\n          true',
    'shell: bash {0}', '"shell": bash {0}', '<<: { if: false }', '<<: *off', 'env: { A: b }', 'env: &off',
    // YAML ends a line at a CR too, and its 1.1 at these.
    ...['\r', '\u0085', '\u2028', '\u2029'].flatMap((end) => [`id: e2e${end}${col}if: false`, `# a comment${end}${col}if: false`]),
  ]) added(`a step's ${JSON.stringify(line)}`, step, `${step}${col}${line}\n`);
  // After a step's script, whose own lines are not keys: a key of the step, and a line under one.
  const script = '          exit $status\n      # The sampler';
  for (const line of ['if: false', 'env:\n          <<: *off']) added(`after a script, ${JSON.stringify(line)}`, script, script.replace('\n', () => `\n${col}${line}\n`));
  added('after a script that is its step\'s first key', step, `      - run: |\n          exit 1\n${col}if: false\n${step}`);
  added('a step in flow style', step, `      - { name: x, if: false, run: exit 1 }\n${step}`);
  added('a job\'s quoted key', '    name: ci quality\n', '    name: ci quality\n    "continue-on-error": true\n');
  added('a job\'s own shell', '    name: render (', '    defaults:\n      run:\n        shell: bash {0}\n    name: render (');
  added('a job in flow style', '\njobs:\n', '\njobs:\n  x: { if: false }\n');
  added('the workflow\'s shell', '\njobs:\n', '\ndefaults:\n  run:\n    shell: bash {0}\njobs:\n');
  added('the workflow\'s shell in flow style', '\njobs:\n', '\ndefaults: { run: { shell: "bash {0}" } }\njobs:\n');
  // bash runs the file BASH_ENV names before a step's own lines, whatever --noprofile and --norc say.
  added('a variable of every job', '\njobs:\n', '\nenv:\n  BASH_ENV: scripts/x.sh\njobs:\n');
  added('a variable of every step', '    name: release ledger\n    if', '    name: release ledger\n    env:\n      BASH_ENV: scripts/x.sh\n    if');
  added('a step\'s BASH_ENV', step, `${step}${col}env:\n${col}  BASH_ENV: scripts/x.sh\n`);
  added('another value of one that is named', /^ {4}if: always\(\) *(?: #.*)?$/m, '    if: success()');
  assert.deepEqual(missed, []);
  // An ordinary line may be refused too, by its letters or its quotes alone, so the finding says why.
  for (const line of ['# 정적 검사', "id: 'e2e'"]) {
    const found = waysOut(YML.replace(step, () => `${step}${col}${line}\n`)).filter((l) => !WAYS_OUT.includes(l));
    assert.deepEqual(found, [`not read (printable ASCII only, one key a line; no quoted, flow or folded value), write it plainly: ${line}`]);
  }
});

// ci quality reads whether a job succeeded, and a job that runs a suite succeeds when the suite's step does. So that step
// runs its own suite and ends with the suite's exit status, not cat's or tee's. The e2e step, the far zones, the install
// walk and the ledger have tests of their own below.
test('the check, unit test and render steps run their suite and end with its exit status', () => {
  const kept = (suite) => `status=0\nnode scripts/${suite} > ci-report.log 2>&1 || status=$?\ncat ci-report.log\nexit $status\n`;
  const scriptOf = (job, name) => runOf(JOBS[job].find((s) => field(s, 'name') === name) ?? []);
  assert.equal(scriptOf('check', 'check'), kept('check.js --no-tests'));
  assert.equal(scriptOf('check', 'unit tests'), 'set +e\nnode scripts/test.js unit 2>&1 | tee ci-unit.log\nexit "${PIPESTATUS[0]}"\n');
  assert.equal(scriptOf('render', 'render'), kept('test.js render'));
});

/** The quality step's script run as GitHub runs a bash step, given the RESULTS GitHub would give it. */
function gather(results) {
  const dir = tmpDir('centaur-ci-');
  fs.writeFileSync(path.join(dir, 'step.sh'), runOf(JOBS[GATHER]?.[0] ?? []) ?? 'exit 99\n');
  const env = { ...process.env, RESULTS: results };
  const r = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', 'step.sh'], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test('ci quality passes only when every job it waits for succeeded: a failed, cancelled or skipped one fails it', { skip: BASH ? false : 'no bash here' }, () => {
  const passes = {
    'success success success success': true,
    'success failure success success': false,
    'cancelled success success success': false,
    'success success success skipped': false,
    // An empty result, which GitHub does not give, fails it too, as does no result at all.
    'success success success ': false,
    'success  success success': false,
    '': false,
  };
  const got = Object.fromEntries(Object.keys(passes).map((r) => [r, gather(r).status === 0]));
  assert.deepEqual(got, passes);
  // The log says how the jobs ended; which job it was, its own check says.
  const failed = gather('success failure success success');
  assert.match(failed.out, /^results: success failure success success$/m);
  assert.match(failed.out, /^not every job succeeded\b/m);
});

/** The line of a checkout that keeps no token, with a comment after the value or without one. */
const KEEPS_NO_TOKEN = /^\s+persist-credentials: false(?: +#.*)?\s*$/;
/** Where a workflow leaves its token to more than the report steps: a checkout that keeps it, or a mention of it anywhere else (a job's env, the workflow's). */
function tokenLeaks(yml) {
  const TOKEN = /github\s*(?:\.\s*token|\[\s*['"]token)|\btojson\(\s*github\s*\)|\bsecrets\b/gi;
  const steps = Object.entries(jobsOf(yml)).flatMap(([job, list]) => list.map((lines) => ({ job, lines })));
  const kept = steps.filter(({ lines }) => lines.some((l) => /^\s*(?:- )?uses: ['"]?actions\/checkout@/i.test(l)) && !lines.some((l) => KEEPS_NO_TOKEN.test(l))).map(({ job }) => `${job}: a checkout keeps it`);
  const mentions = (text) => (text.match(TOKEN) ?? []).length;
  const reports = steps.filter(({ lines }) => lines.some((l) => /gh pr comment/.test(l))).reduce((n, { lines }) => n + mentions(lines.join('\n')), 0);
  return mentions(yml) === reports ? kept : [...kept, `${mentions(yml) - reports} mention(s) outside the report steps`];
}

test('no job leaves the workflow\'s token in its checkout, where npm ci and the tests could read it: only the report step is given one', () => {
  assert.deepEqual([tokenLeaks(YML), tokenLeaks(LAB)], [[], []]);
  assert.deepEqual(tokenLeaks(YML.replaceAll('persist-credentials: false', () => 'persist-credentials: false   # no token')), [], 'a comment after the value');
  // What the rule sees, by the ways it could be broken.
  const broken = (from, to) => { const yml = YML.replace(from, to); assert.notEqual(yml, YML, String(from)); return tokenLeaks(yml).length; };
  const E2E = /\n  e2e:(?: +#.*)?\n/;
  assert.equal(broken('persist-credentials: false', 'fetch-depth: 1'), 1, 'a checkout without the key');
  assert.equal(broken('persist-credentials: false', 'persist-credentials: false#x'), 1, 'another value: YAML starts a comment only after a blank');
  assert.equal(broken(/- uses: (actions\/checkout@v\d+)\n\s+with:\n\s+persist-credentials: false/, '- name: checkout\n        uses: $1'), 1, 'a named one');
  assert.equal(broken(/- uses: (actions\/checkout@v\d+)\n\s+with:\n\s+persist-credentials: false/, "- uses: '$1'"), 1, 'a quoted one');
  assert.equal(broken(/run: npm ci\b/, 'env:\n          T: ${{ toJSON(github) }}\n        run: npm ci'), 1, 'the whole context');
  assert.equal(broken(/run: npm ci\b/, 'env:\n          T: ${{ GITHUB.TOKEN }}\n        run: npm ci'), 1, 'in capitals');
  assert.equal(broken(E2E, '\n  e2e:\n    env:\n      GH_TOKEN: ${{ github.token }}\n'), 1, 'a job\'s env');
  assert.equal(broken(/^jobs:$/m, "env:\n  T: ${{ secrets['GITHUB_TOKEN'] }}\njobs:"), 1, 'the workflow\'s env');
  assert.equal(broken(/run: npm ci\b/, "env:\n          T: ${{ github['token'] }}\n        run: npm ci"), 1, 'another step\'s env');
});

test('a report is posted however the job ended: no line of it ends the step first under -e and pipefail', { skip: BASH ? false : 'no bash here' }, () => {
  const wrong = [];
  for (const [job, script] of Object.entries(REPORTS)) {
    for (const [how, ending] of Object.entries(job === 'install' ? INSTALL_ENDINGS : ENDINGS)) {
      const r = report(script, logsOf(job, ending));
      const what = `${job}, ${how}`;
      if (r.status !== 0) wrong.push(`${what}: the step ended with ${r.status}`);
      if (r.calls !== 'pr comment 7 --repo o/r --body-file ci-comment.md\n') { wrong.push(`${what}: gh was not asked to post the report`); continue; }
      // The static checks' failure is the check job's alone; the others' tests are their whole log.
      const shows = job === 'check' || job === 'install' ? ending.shows : ending.shows.filter((s) => s !== 'sl.setup.x has no English' && !/TZ=|far /.test(s));
      for (const s of shows) if (!r.body.includes(s)) wrong.push(`${what}: the report does not show "${s.trim()}"`);
      if (!(r.body.startsWith('**check (windows-latest, node 22)** failed at `0123456`') && r.body.endsWith('```\n'))) wrong.push(`${what}: not a whole report: ${r.body.slice(0, 120)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// The install log's paths have Korean letters, and what a step quotes from PowerShell (Out-String) ends its lines with
// CRLF. A cut 4000 bytes from the end can fall inside a letter (a U+FFFD at the top of the report), and the CRs came
// through into the comment (16 in bf994a1's report). So the report starts the cut at a letter and drops the CRs; if node
// fails, it still posts tail's bytes, the CRs dropped.
test('the install report quotes the log from the start of a letter, without CRs, and is posted when node fails too', { skip: BASH ? false : 'no bash here' }, () => {
  const head = `--- npm global install under a Restricted policy, and npm rm -g\n${Array.from({ length: 150 }, (_, i) => `FAILED: centaur : File D:\\a\\_temp\\ct\\Users\\\uD64D \uAE38\uB3D9\\AppData ${i}\r\n`).join('')}`;
  const last = 'FAILED: the last reason\r\n';
  const cutsInLetter = (s) => { const b = Buffer.from(s); return (b[b.length - 4000] & 0xc0) === 0x80; };
  const pad = Array.from({ length: 100 }, (_, n) => n).find((n) => cutsInLetter(`${head}${'.'.repeat(n)}\n${last}`));
  assert.ok(pad !== undefined, 'a log whose last 4000 bytes start inside a letter');
  const log = `${head}${'.'.repeat(pad)}\n${last}`;
  const quoted = (body) => body.slice(body.indexOf('```\n') + 4, body.lastIndexOf('\n```\n'));
  const r = report(REPORTS.install, { 'ci-install.log': log });
  assert.equal(r.calls, 'pr comment 7 --repo o/r --body-file ci-comment.md\n', r.stderr);
  assert.ok(!r.body.includes('\uFFFD'), `no broken letter: ${JSON.stringify(quoted(r.body).slice(0, 80))}`);
  assert.ok(!r.body.includes('\r'), 'no CR');
  const q = quoted(r.body);
  assert.ok(log.replace(/\r/g, '').endsWith(q) && q.endsWith('FAILED: the last reason\n'), `the end of the log: ${JSON.stringify(q.slice(-80))}`);
  assert.ok(Buffer.byteLength(q) <= 4000 && Buffer.byteLength(q) > 3800, `about its last 4000 bytes: ${Buffer.byteLength(q)}`);
  // node missing or failing: the report is posted all the same, with tail's bytes and no CR.
  const bare = report(REPORTS.install, { 'ci-install.log': log }, { before: 'node() { return 127; }\n' });
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(bare.calls, 'pr comment 7 --repo o/r --body-file ci-comment.md\n', bare.stderr);
  assert.ok(bare.body.includes('FAILED: the last reason\n') && !bare.body.includes('\r'), bare.body.slice(-200));
});

// A job that reaches its own timeout-minutes is cancelled, and a report under `if: failure()` does not run on a cancelled
// job; a step that reaches its own fails, and the report runs. So the report shows where a run that never ended stopped
// only when every step writing a log it quotes has a limit of its own — and those limits, used up one after another,
// still end before the job's. A bash step writes its log with > or tee; a PowerShell step (the install job's) appends to
// it with [IO.File]::AppendAllText. ci quality and the push-only ledger post no report; their own limits are tested elsewhere.
test('every step that writes a log a report quotes has a time limit of its own, below its job\'s, so a run that never ends fails the step and the report still posts', () => {
  const limits = jobLimits(YML);
  const wrong = [];
  for (const job of REPORTING) {
    const steps = JOBS[job];
    const limit = limits[job];
    if (!Number.isInteger(limit)) { wrong.push(`${job}: no timeout-minutes of its own`); continue; }
    const logs = [...new Set(REPORTS[job]?.match(/\bci-[a-z-]+\.log\b/g) ?? [])];
    assert.ok(logs.length, `${job}: its report quotes a log`);
    const writers = new Set();
    for (const log of logs) {
      const name = log.replace('.', '\\.');
      const writes = new RegExp(`(?:>|\\btee(?:\\s+-a)?)\\s*${name}\\b|AppendAllText\\("[^"]*\\\\${name}"`);
      const found = steps.filter((s) => { const run = runOf(s); return run && !run.includes('gh pr comment') && writes.test(run); });
      if (!found.length) wrong.push(`${job}: no step writes ${log}`);
      for (const s of found) writers.add(s);
    }
    let total = 0;
    for (const s of writers) {
      const name = `${job}/${field(s, 'name') ?? '(unnamed)'}`;
      const own = parseInt(field(s, 'timeout-minutes') ?? '', 10);
      if (!Number.isInteger(own)) { wrong.push(`${name}: writes a log the report quotes, with no timeout-minutes of its own`); continue; }
      if (!(own < limit)) wrong.push(`${name}: ${own} minutes, not below the job's ${limit}`);
      total += own;
    }
    if (!(total < limit)) wrong.push(`${job}: the steps that write the logs may take ${total} minutes one after another, not below the job's ${limit}`);
  }
  assert.deepEqual(wrong, []);
});

/**
 * The steps whose `if:` reads a step (`steps.<id>.…`) that is not above them, each with what to do about it. A step's
 * result is there only once it has run: read earlier it is empty, so a suite that runs when it is 'success' or 'failure'
 * is skipped on every run, and its job succeeds with no test run.
 */
const readsAhead = (steps) => steps.flatMap((s, i) => [...new Set([...condOf(s).matchAll(/\bsteps\.([\w-]+)/g)].map((m) => m[1]))]
  .filter((id) => !steps.slice(0, i).some((above) => field(above, 'id') === id))
  .map((id) => `${field(s, 'name')}: its if: reads steps.${id}, and no step above it has id: ${id}. Until that step has run its outcome is empty, neither 'success' nor 'failure': move this step below it, or write the id it has now`));
test('the unit tests run after the static checks whether those passed or failed, and not when the job failed before them', () => {
  const steps = JOBS.check;
  assert.deepEqual(Object.values(JOBS).flatMap(readsAhead), []);
  const check = steps.find((s) => field(s, 'name') === 'check');
  const unit = steps.find((s) => field(s, 'name') === 'unit tests');
  assert.ok(check && unit, 'the check job has a check step and a unit tests step');
  // A comment or a blank after a value is no part of it.
  assert.deepEqual(['id: check   # read below', 'id: check ', 'id: a#b'].map((line) => field([line], 'id')), ['check', 'check', 'a#b']);
  assert.deepEqual(['run: |   # streamed', 'run: | ', 'run: |'].map((line) => runOf([line, '  exit 1'])), Array(3).fill('exit 1\n'));
  const id = field(check, 'id');
  assert.ok(id, 'the check step has an id the unit tests step can name');
  const cond = field(unit, 'if') ?? '';
  // `!cancelled()` alone also runs them after a failed checkout or setup-node, on whatever Node the runner has.
  for (const outcome of ['success', 'failure']) assert.ok(cond.includes(`steps.${id}.outcome == '${outcome}'`), `the check step's id reads "${id}", so the unit tests step's if: needs steps.${id}.outcome == '${outcome}': ${cond}`);
  // The rule on the steps in another order: with the static checks last, both suites read them too early.
  const late = readsAhead([...steps.filter((s) => s !== check), check]);
  assert.deepEqual(late.map((l) => l.split(':')[0]), ['unit tests', 'unit tests in far time zones']);
});

// A test that expects a bare "01:00" where the code rightly prints "12/14 01:00" fails only where local midnight falls
// between a fixture's now and the hours after it, and CI's own zone is UTC: the third time that class came back. So the
// check jobs run the unit tests again under two far zones, after the unit tests and under the same condition, with a time
// limit of their own, each run's exit status deciding the step (not tee's), and written to a log of their own the report
// quotes (ci-unit-tz.log), each under a line naming the zone. CI runs on Windows (D101). There the step sets the
// runner's own zone (Set-TimeZone, with the Windows id of each zone) rather than TZ, so the tests go through the path a
// Windows user's machine takes: the system zone, detected and mapped from its Windows id. It checks that Node reads the
// offset of that zone for 2026-12-14 before it runs the tests there (a zone that did not take fails the step, rather
// than passing in UTC), fails on a zone it has no Windows id for, and leaves the runner in UTC.
const FAR_ZONES = [['Pacific/Auckland', 'New Zealand Standard Time', -780], ['Etc/GMT+12', 'Dateline Standard Time', 720]];
const ZONE_NAMES = FAR_ZONES.map(([zone]) => zone);
/**
 * Bash stubs for running the far-zone step here: `pwsh` sets $ZONE to the IANA zone of the Windows id it is given (and
 * appends the id to zones.txt); a zone in `untaken` stays in UTC, as a Set-TimeZone that did not take. `node -p` runs the
 * step's own expression in the real Node, with Date's getTimezoneOffset answering for $ZONE through Intl (an explicit
 * timeZone): TZ is not how the zone reaches it, since Git Bash did not hand TZ to a Windows Node (526479a's CI). Any
 * other `node` call runs `body`.
 */
const OFFSET_IN = [
  'const zone = process.argv[2];',
  'Date.prototype.getTimezoneOffset = function () {',
  "  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(this).find((p) => p.type === 'timeZoneName').value;",
  "  const m = /GMT([+-])(\\d{2}):(\\d{2})/.exec(name);",
  "  return (m ? (m[1] === '+' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0) || 0;",
  '};',
  'console.log(eval(process.argv[3]));',
].join('\n');
const zoneStubs = ({ untaken = [], body }) => {
  const ids = FAR_ZONES.map(([zone, id]) => `'${id}') ZONE='${untaken.includes(zone) ? 'Etc/UTC' : zone}';;`).join(' ');
  return `pwsh() { local id; id="$(printf %s "$*" | sed -n "s/.*Set-TimeZone -Id '\\([^']*\\)'.*/\\1/p")"; printf '%s\\n' "$id" >> zones.txt; case "$id" in ${ids} UTC) ZONE='Etc/UTC';; *) ZONE="?$id";; esac; }\n`
    + `node() { if [ "$1" = -p ]; then command node offset-in.cjs "\${ZONE:-Etc/UTC}" "$2"; return; fi; ${body}; }\n`;
};
test('the check jobs run the unit tests again in far time zones on Windows, after the unit tests: the zone is set and checked, each run decides the step, and the report quotes what it wrote', { skip: BASH ? false : 'no bash here' }, () => {
  const steps = JOBS.check;
  const unitAt = steps.findIndex((s) => field(s, 'name') === 'unit tests');
  const farAt = steps.findIndex((s) => ZONE_NAMES.every((z) => (runOf(s) ?? '').includes(z)));
  assert.ok(unitAt >= 0 && farAt > unitAt, `the far-zone step (${farAt}) comes after the unit tests (${unitAt})`);
  const far = steps[farAt];
  const cond = condOf(far);
  assert.match(cond, /runner\.os == 'Windows'/, cond);
  assert.ok(cond.includes(condOf(steps[unitAt])), `the unit tests' own condition too: ${cond}`);
  assert.ok(Number.isInteger(parseInt(field(far, 'timeout-minutes') ?? '', 10)), 'a time limit of its own');
  assert.equal(field(far, 'shell'), 'bash');
  const run = runOf(far);
  assert.match(run, /\btee -a ci-unit-tz\.log\b/, 'it writes a log of its own');
  assert.doesNotMatch(run, /\bci-unit\.log\b/, 'not the UTC run\'s, whose tail the report quotes');
  assert.ok(REPORTS.check.includes('ci-unit-tz.log'), 'the report quotes it');
  // The zone is checked on a fixed day in the far zones' summer, not today (which passes only part of the year), and it
  // reaches Node through the runner's own zone, never TZ (D101): TZ appears only in the label line naming the zone.
  assert.match(run, /node -p "new Date\(Date\.UTC\(2026, 11, 14\)\)\.getTimezoneOffset\(\)"/, 'the offset Node reads on 2026-12-14');
  assert.doesNotMatch(run.replace(/^.*echo "--- TZ=.*$/m, ''), /\bTZ\b/, 'the step sets no TZ');
  // As GitHub runs it, with the stubs: `node` says which zone it ran in and fails in one of them, or in none.
  const runIn = ({ failIn = 'none', untaken = [], script = run } = {}) => {
    const dir = tmpDir('centaur-ci-');
    const body = `printf 'ran %s in %s\\n' "$*" "$ZONE"; if [ "$ZONE" = "${failIn}" ]; then echo 'not ok 7 - expected 01:00'; return 1; fi; echo '# fail 0'`;
    fs.writeFileSync(path.join(dir, 'offset-in.cjs'), OFFSET_IN);
    fs.writeFileSync(path.join(dir, 'step.sh'), zoneStubs({ untaken, body }) + script);
    const env = { ...process.env };
    delete env.TZ;
    const r = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', 'step.sh'], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
    const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '');
    return { status: r.status, log: read('ci-unit-tz.log'), zones: read('zones.txt').trim().split('\n') };
  };
  const clean = runIn();
  assert.equal(clean.status, 0, clean.log);
  assert.deepEqual(clean.zones, [...FAR_ZONES.map(([, id]) => id), 'UTC'], 'each zone set in turn, then the runner back in UTC');
  for (const [zone, , offset] of FAR_ZONES) {
    assert.ok(clean.log.includes(`ran scripts/test.js unit in ${zone}`), `${zone}: ${clean.log}`);
    assert.ok(clean.log.includes(`Node reads offset ${offset} in ${zone}`), `the log shows the offset Node read in ${zone}: ${clean.log}`);
    assert.ok(clean.log.includes(`--- TZ=${zone}`) && clean.log.indexOf(`--- TZ=${zone}`) < clean.log.indexOf(`unit in ${zone}`), `a line names ${zone} before its run`);
    const failed = runIn({ failIn: zone });
    assert.notEqual(failed.status, 0, `${zone} failed: the step fails`);
    assert.ok(failed.log.includes('not ok 7 - expected 01:00'), 'and the log the report quotes shows the failure');
    assert.ok(ZONE_NAMES.every((z) => failed.log.includes(`unit in ${z}`)), 'the other zone still runs');
    // The zone did not take (Node still reads UTC there): the step fails, says so in the log, and runs no tests in it.
    const untaken = runIn({ untaken: [zone] });
    assert.notEqual(untaken.status, 0, `${zone} did not take: the step fails`);
    assert.ok(!untaken.log.includes(`unit in ${zone}`), `no tests run in ${zone} while the runner is not in it: ${untaken.log}`);
    assert.equal(untaken.log.split('ran scripts/test.js unit').length - 1, ZONE_NAMES.length - 1, `one run for each zone that took, none in UTC in its place: ${untaken.log}`);
    assert.match(untaken.log, new RegExp(`${zone.replace(/[/+]/g, '\\$&')}[^\\n]*offset 0`), 'the log names the zone and the offset Node read');
    assert.ok(ZONE_NAMES.filter((z) => z !== zone).every((z) => untaken.log.includes(`unit in ${z}`)), 'the other zone still runs');
    assert.equal(untaken.zones.at(-1), 'UTC', 'and the runner is left in UTC');
  }
  // A zone added to the list with no Windows id: the step fails and names it, and runs no tests under its name.
  const loop = /for zone in ([^;\n]+); do/.exec(run);
  assert.ok(loop, 'the step loops over its zones');
  const unknown = runIn({ script: run.replace(loop[0], `for zone in ${loop[1]} Mars/Base; do`) });
  assert.notEqual(unknown.status, 0, 'a zone with no Windows id fails the step');
  assert.match(unknown.log, /Mars\/Base/, 'and the log names it');
  assert.ok(!unknown.log.includes('unit in Mars/Base') && !/in Mars\/Base/.test(unknown.log.replace(/[^\n]*no Windows[^\n]*/g, '')), `no tests run under its name: ${unknown.log}`);
  assert.ok(ZONE_NAMES.every((z) => unknown.log.includes(`unit in ${z}`)), 'the known zones still run');
  assert.equal(unknown.log.split('ran scripts/test.js unit').length - 1, ZONE_NAMES.length, `one run for each known zone, none for the unknown: ${unknown.log}`);
});

// The far-zone runs come after the UTC run. Appended to the UTC run's log, their passing summaries took the tail the
// report quotes to show where that run stopped, and the zone of a failure sat thousands of lines above it: at b854997
// a PR report ended in 'fail 0' while the UTC run had failed. So each log the report quotes is one step's, and the
// report gives the far zones a section of their own that names each zone. Run here as GitHub runs the three steps, in
// order, in one directory, with a stub `node` that streams each run's TAP and a stub `gh`.
test('the far-zone runs write a log of their own, quoted in a section of its own: the unit tests\' tail still shows where the UTC run stopped, and a far zone\'s failure is named with its zone', { skip: BASH ? false : 'no bash here' }, () => {
  const steps = JOBS.check;
  const unit = runOf(steps.find((s) => field(s, 'name') === 'unit tests'));
  const far = runOf(steps.find((s) => ZONE_NAMES.every((z) => (runOf(s) ?? '').includes(z))));
  /**
   * The three steps one after another: `utc` the UTC run's stream and its exit status (124: stopped at its limit), `zones`
   * each far zone's stream and status. Returns the report's body, and the part of it under each section's heading.
   */
  const job = (utc, zones) => {
    const dir = tmpDir('centaur-ci-');
    fs.writeFileSync(path.join(dir, 'ci-report.log'), '  ok   syntax  231 files\n');
    fs.writeFileSync(path.join(dir, 'offset-in.cjs'), OFFSET_IN);
    fs.writeFileSync(path.join(dir, 'utc.tap'), utc.tap);
    for (const [zone, z] of Object.entries(zones)) fs.writeFileSync(path.join(dir, `${zone.replace('/', '_')}.tap`), z.tap);
    const node = zoneStubs({ body: `if [ -n "$ZONE" ]; then f="$(printf %s "$ZONE" | tr / _).tap"; cat "$f"; case "$ZONE" in ${Object.entries(zones).map(([z, v]) => `'${z}') return ${v.status};;`).join(' ')} esac; fi; cat utc.tap; return ${utc.status}` });
    const gh = 'gh() { while [ $# -gt 0 ]; do if [ "$1" = --body-file ]; then cat "$2" > gh.body; fi; shift; done; }\n';
    const env = { ...process.env, GH_TOKEN: 'x', TITLE: 'check (windows-latest, node 22)', HEAD_SHA: '0123456789abcdef', PR_NUMBER: '7', GITHUB_REPOSITORY: 'o/r' };
    delete env.TZ;
    for (const [name, script] of [['unit.sh', node + unit], ['far.sh', node + far], ['report.sh', gh + REPORTS.check]]) {
      fs.writeFileSync(path.join(dir, name), script);
      spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', name], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
    }
    const body = fs.existsSync(path.join(dir, 'gh.body')) ? fs.readFileSync(path.join(dir, 'gh.body'), 'utf8') : '';
    const unitAt = body.indexOf('\n--- unit tests\n');
    const farAt = body.indexOf('\n--- unit tests in far time zones\n');
    return { body, unit: unitAt < 0 ? '' : body.slice(unitAt, farAt > unitAt ? farAt : undefined), far: farAt < 0 ? '' : body.slice(farAt) };
  };
  const pass = (zone) => ({ tap: tap(passing.map((l) => l.replace(/passes/, `passes in ${zone}`))), status: 0 });
  const zonesPass = Object.fromEntries(ZONE_NAMES.map((z) => [z, pass(z)]));
  const wrong = [];
  // (a) The UTC run failed, the far zones passed: the unit tests' section shows the failure and ends where the UTC run
  // ended, with no far zone in it; the far zones' section names each zone and its passing summary.
  const a = job({ tap: tap([...passing, ...notOk(31, 'the words of the new states', 'expected 01:00 actual 12/14 01:00')]), status: 1 }, zonesPass);
  if (!a.unit.includes('not ok 31 - the words of the new states')) wrong.push(`(a) the UTC failure is not under the unit tests: ${a.unit.slice(0, 200)}`);
  if (!a.unit.includes('# fail 1') || /TZ=|passes in /.test(a.unit)) wrong.push(`(a) the unit tests' section does not end where the UTC run ended: ${a.unit.slice(-300)}`);
  for (const z of ZONE_NAMES) if (!a.far.includes(`--- TZ=${z}`)) wrong.push(`(a) the far zones' section does not name ${z}: ${a.far.slice(0, 300)}`);
  // (b) The UTC run never ended (stopped at its limit), the far zones passed: the tail shows where it stopped.
  const b = job({ tap: tap([...passing, '# Subtest: cockpit i, words, Ctrl+S'], { end: false }), status: 124 }, zonesPass);
  if (!b.unit.includes('# Subtest: cockpit i, words, Ctrl+S') || /TZ=|passes in |# fail 0/.test(b.unit)) wrong.push(`(b) the unit tests' tail does not show where the UTC run stopped: ${b.unit.slice(-300)}`);
  // (c) The UTC run passed, one far zone failed: its failure is under its zone's name, in the far zones' section.
  const c = job({ tap: tap(passing), status: 0 }, { ...zonesPass, 'Pacific/Auckland': { tap: tap([...passing, ...notOk(77, 'a clock', 'expected 01:00 actual 12/14 01:00')]), status: 1 } });
  const named = c.far.indexOf('--- TZ=Pacific/Auckland');
  const failed = c.far.indexOf('not ok 77 - a clock');
  if (!(named >= 0 && failed > named && !c.far.slice(named, failed).includes('--- TZ=Etc/GMT+12'))) wrong.push(`(c) the far zone's failure is not under its zone: ${c.far.slice(0, 600)}`);
  if (!c.far.includes('expected 01:00 actual 12/14 01:00')) wrong.push('(c) nor its reason');
  if (c.unit.includes('not ok 77')) wrong.push('(c) a far zone\'s failure is quoted as the UTC run\'s');
  assert.deepEqual(wrong, []);
});

// Windows e2e attempts have failed with ERR_NO_BUFFER_SPACE (docs/VERIFICATION.md, 흔들린 테스트): four on Node 26, three
// of them naming a stylesheet. On a pull request the e2e job keeps only cheap evidence of the socket table on Windows:
// the port ranges and the nonpaged pool before and after the e2e step, and a sampler of the table and the pool during it
// (scripts/sockets.js). None of it may decide the job, change the e2e step, or stand between a failure and its report.
// The random-port probe, which leaves many thousands of TIME_WAIT entries and takes minutes, is a lab of its own
// (win-probe.yml, below).
test('on Windows the e2e job samples the socket table around the e2e step, and none of it decides the job or keeps the report from being posted', () => {
  const steps = JOBS.e2e;
  const at = (pred, what) => { const i = steps.findIndex(pred); assert.ok(i >= 0, `the e2e job has ${what}`); return i; };
  const runs = (s, text) => (runOf(s) ?? '').includes(text);
  const before = at((s) => runs(s, 'scripts/sockets.js before'), 'a step that runs scripts/sockets.js before');
  const e2e = at((s) => field(s, 'name') === 'e2e', 'the e2e step');
  const after = at((s) => runs(s, 'scripts/sockets.js after'), 'a step that runs scripts/sockets.js after');
  const report = at((s) => runs(s, 'gh pr comment'), 'its report');
  assert.ok(before < e2e && e2e < after && after < report, `order: before ${before}, e2e ${e2e}, after ${after}, report ${report}`);
  // Before: Windows only. After: after a failed e2e step too, but not on a cancelled run (a sampler nobody stops ends
  // with the job anyway).
  assert.equal(condOf(steps[before]), "runner.os == 'Windows'");
  assert.equal(condOf(steps[after]), "!cancelled() && runner.os == 'Windows'");
  for (const [what, i] of Object.entries({ before, after })) {
    const s = steps[i];
    assert.equal(field(s, 'continue-on-error'), 'true', `${what}: its own failure does not fail the job`);
    assert.ok(Number.isInteger(parseInt(field(s, 'timeout-minutes') ?? '', 10)), `${what}: a time limit of its own`);
  }
  // The e2e step itself is as it was: no pipe, and the suite's own exit status decides it.
  const run = runOf(steps[e2e]);
  assert.match(run, /^status=0\nnode scripts\/test\.js e2e > ci-report\.log 2>&1 \|\| status=\$\?\ncat ci-report\.log\nexit \$status\n$/, run);
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/sockets.js')), 'scripts/sockets.js exists');
  // No step of ci.yml runs the probe or its verdict.
  const probing = Object.entries(JOBS).flatMap(([job, list]) => list.filter((s) => /random-port-probe|sockets\.js probe/.test(runOf(s) ?? '')).map((s) => `${job}/${field(s, 'name')}`));
  assert.deepEqual(probing, []);
});

// A job that reaches its own timeout-minutes is cancelled before its report runs. The steps without a limit of their
// own (checkout, setup-node, npm ci, playwright install, and the report's few seconds) are given the most they have taken,
// with some room: before the first step with a limit, the Windows e2e job took 2.5 to 4.1 minutes in the 44 jobs whose
// logs were read (Dec 3 to 5), and the check and render jobs well under a minute on Windows (run 47582432577). In the
// install job checkout and setup-node took 18 s in run 49350269858 (job 151869325152) and 10 s in run 49353371945, and the
// report 6 s in the first: it is given a minute and a half. ci quality has no step with a limit and no checkout or
// setup-node: setting up the job and one bash step that compares a few words. It took 4 to 7 s in its first two runs on
// pull requests (51565604714, 51604138547): it is given a minute as the check and render jobs are for their checkout and
// setup-node. The release ledger's checkout fetches the whole history and the tags (fetch-depth 0), and it has setup-node
// and no report: in its first run on main (51798559177) those two took 16 s and the whole job 22 s. A minute too.
const UNLIMITED = { check: 1, render: 1, e2e: 4.5, install: 1.5, quality: 1, ledger: 1 };
test('in every job, the steps\' own limits, used up one after another, and the steps without one, as long as they have taken, end before the job\'s own limit', () => {
  const limits = jobLimits(YML);
  assert.deepEqual(Object.keys(UNLIMITED), Object.keys(JOBS), 'a time for the steps without a limit, in every job: UNLIMITED names them in ci.yml\'s order');
  const wrong = [];
  for (const [job, steps] of Object.entries(JOBS)) {
    const total = UNLIMITED[job] + steps.reduce((sum, s) => sum + (parseInt(field(s, 'timeout-minutes') ?? '0', 10) || 0), 0);
    if (!(total < limits[job])) wrong.push(`${job}: ${total} minutes, not below the job's ${limits[job]}`);
  }
  assert.deepEqual(wrong, []);
});

// The release ledger (scripts/release-ledger.js, D62): on a push to main, each version that reached main's first-parent
// history since the script's baseline is matched with its v<version> tag. A job of its own, so that it stays out of the
// jobs a pull request runs: on Windows like every job (D101), with the README's lowest Node, a checkout of the whole
// history and the tags, no token left in it, and nothing beyond the workflow's contents: read. It calls no GitHub API.
// The script's exit status decides the job: 1 when a version other than the current one has no tag, 0 with a warning when
// the current one has none yet (its merge is pushed before it can be tagged), 2 when it could not judge the history.
test('the release ledger runs on a push to main alone: the whole history and the tags, read-only, the script\'s exit status deciding the job', () => {
  const keys = jobKeys(YML).ledger;
  // Its own keys, all of them: a needs that fails would leave it skipped, a matrix would run it twice, a concurrency
  // group could cancel it, and none of defaults, env, environment or continue-on-error may change what its step says.
  assert.deepEqual(Object.keys(keys ?? {}).sort(), ['if', 'name', 'permissions', 'runs-on', 'steps', 'timeout-minutes']);
  assert.equal(keys.if, "github.event_name == 'push' && github.ref == 'refs/heads/main'", 'on a push to main, not on a pull request');
  assert.deepEqual(triggersOf(YML).push, ['branches: [main]'], 'the workflow runs on a push to main');
  assert.equal(keys['runs-on'], 'windows-latest');
  assert.doesNotMatch(jobText(YML, 'ledger'), /\bgh\s|GH_TOKEN|github\.token|\bsecrets\b|api\.github\.com|curl|Invoke-(?:WebRequest|RestMethod)/i, 'no GitHub API and no token');
  const steps = JOBS.ledger;
  assert.deepEqual(steps.map((s) => field(s, 'uses') ?? field(s, 'name')), ['actions/checkout@v7', 'actions/setup-node@v7', 'release ledger']);
  const [checkout, setup, run] = steps;
  // The pushed commit of this repository (no ref, no repository), its whole history and with it the tags, no token left.
  assert.deepEqual(said(checkout).sort(), ['  fetch-depth: 0', '  persist-credentials: false', 'uses: actions/checkout@v7', 'with:']);
  const min = /^>=(\d+)$/.exec(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).engines.node)?.[1];
  assert.equal(setup.map((l) => /^\s*node-version: (.*)$/.exec(l)?.[1]).find(Boolean), min, `on Node ${min}`);
  // The script alone, with its own baseline (no --since here): nothing that would turn its exit status into a pass.
  assert.deepEqual(said(run).map((l) => l.split(':')[0]).sort(), ['name', 'run', 'shell', 'timeout-minutes']);
  assert.equal(field(run, 'run'), 'node scripts/release-ledger.js');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'release-ledger.js')));
  const own = parseInt(field(run, 'timeout-minutes') ?? '', 10);
  assert.ok(Number.isInteger(own) && own < jobLimits(YML).ledger, 'a limit of its own, below the job\'s');
});

test('the workflow grants the token what the failure report on a pull request needs, ci quality nothing and the ledger the reading of the repository: no job grants itself more', () => {
  assert.deepEqual(grantsOf(YML), { '': ['contents: read', 'pull-requests: write'], quality: ['{}'], ledger: ['contents: read'] });
});

test('a grant is seen however it is written, and a comment, a blank line or another order is none', () => {
  const TOP = '\npermissions:\n  contents: read\n';
  const yml = `name: x\n${TOP}  issues: write\n\njobs:\n  one:\n    name: one\n    steps:\n      - run: a\n  two:\n    permissions: {}\n    steps:\n      - run: b\n`;
  const grants = { '': ['contents: read', 'issues: write'], two: ['{}'] };
  assert.deepEqual(grantsOf(yml), grants);
  const edited = (from, to) => { assert.ok(yml.includes(from)); return grantsOf(yml.replace(from, () => to)); };
  for (const [what, from, to] of [
    ['the workflow writes', TOP, '\npermissions:\n  contents: write\n'],
    ['one more, after a blank line', TOP, `${TOP}\n  id-token: write\n`],
    ['one more, after a comment at the margin', TOP, `${TOP}# c\n  id-token: write\n`],
    ['a quoted key', TOP, `${TOP}  "id-token": write\n`],
    ['a job that takes them all', '\n  one:\n', '\n  one:\n    permissions: write-all\n'],
    ['a job that writes', '\n  one:\n', '\n  one:\n    "permissions":\n      contents: write\n'],
    ['a job that had none', 'permissions: {}', 'permissions: read-all'],
  ]) assert.notDeepEqual(edited(from, to), grants, what);
  for (const [what, from, to] of [
    ['a comment on the key', TOP, '\npermissions:   # the token\n  contents: read\n'],
    ['a comment line', TOP, `${TOP}  # for the report\n`],
    ['a blank line', TOP, `${TOP}\n`],
    ['another order', `${TOP}  issues: write`, '\npermissions:\n  issues: write\n  contents: read'],
  ]) assert.deepEqual(edited(from, to), grants, what);
});

// The random-port probe (scripts/random-port-probe.ps1) as a lab: a workflow of its own that a push to lab/win-probe
// starts, or a hand (workflow_dispatch), never a pull request or main; one job on Windows with Node 26 set up as ci.yml
// sets it up, no e2e; the probe, then `node scripts/sockets.js probe` on what it wrote, whatever the probe did (the rules
// of the verdict are probeVerdict's, tested in sockets.test.js).
const labProbe = () => LAB_JOBS.probe?.findIndex((s) => /scripts\/random-port-probe\.ps1/.test(runOf(s) ?? '')) ?? -1;
test('the random-port probe runs in a lab of its own: on a push to lab/win-probe or by hand, nowhere else', () => {
  assert.deepEqual(triggersOf(LAB), { push: ['branches: [lab/win-probe]'], workflow_dispatch: [] });
  assert.deepEqual(Object.keys(LAB_JOBS), ['probe'], 'one job');
});

test('the lab is one Windows job on Node 26 with no e2e, and the verdict follows the probe whatever the probe did', () => {
  const keys = jobKeys(LAB).probe;
  assert.equal(keys['runs-on'], 'windows-latest');
  assert.equal(keys.strategy, undefined, 'no matrix');
  const steps = LAB_JOBS.probe;
  // checkout and setup-node at the versions ci.yml uses, and Node 26 as ci.yml's e2e job asks for it.
  const uses = steps.map((s) => field(s, 'uses')).filter(Boolean);
  const ciUses = new Set(Object.values(JOBS).flat().map((s) => field(s, 'uses')).filter(Boolean));
  assert.deepEqual(uses.map((u) => u.replace(/@.*/, '')), ['actions/checkout', 'actions/setup-node']);
  for (const u of uses) assert.ok(ciUses.has(u), `${u}: as ci.yml has it`);
  const setup = steps.find((s) => /^actions\/setup-node@/.test(field(s, 'uses') ?? ''));
  assert.ok(setup.some((l) => /^\s+node-version: 26\s*$/.test(l)), setup.join('\n'));
  // No e2e, and nothing installed: the probe is PowerShell and sockets.js needs Node alone (a `run:` on one line too).
  for (const s of steps) assert.doesNotMatch(runOf(s) ?? field(s, 'run') ?? '', /scripts\/test\.js|playwright|npm (?:ci|install)/);
  const probe = labProbe();
  const verdict = steps.findIndex((s) => /node scripts\/sockets\.js probe /.test(runOf(s) ?? ''));
  assert.ok(probe >= 0 && verdict > probe, `the verdict step (${verdict}) comes after the probe step (${probe})`);
  assert.equal(field(steps[probe], 'shell'), 'pwsh');
  // A step of its own under always(): it runs when the probe threw, failed or ran out of time.
  assert.equal(condOf(steps[verdict]), 'always()');
  // It reads the file the probe writes.
  const out = /-Out (\S+)/.exec(runOf(steps[probe]))?.[1];
  const read = /sockets\.js probe (\S+)/.exec(runOf(steps[verdict]))?.[1];
  assert.ok(out && out === read, `the probe writes ${out}, the verdict reads ${read}`);
});

// Before the first step with a limit, checkout and setup-node took 10 to 42 s on Windows in the same 44 e2e jobs (with
// npm's cache, which the lab does not use); the lab gives them a minute.
const LAB_UNLIMITED = 1;
test('the lab ends within ten minutes, and the probe\'s time budget ends inside its step\'s own limit; it aims for 10 failures at the e2e\'s rate', () => {
  const limit = jobLimits(LAB).probe;
  assert.ok(Number.isInteger(limit) && limit <= 10, `the job's limit: ${limit}`);
  const steps = LAB_JOBS.probe;
  const wrong = [];
  let total = LAB_UNLIMITED;
  for (const s of steps.filter((x) => runOf(x))) {
    const own = parseInt(field(s, 'timeout-minutes') ?? '', 10);
    if (!Number.isInteger(own)) wrong.push(`${field(s, 'name')}: no timeout-minutes of its own`);
    else total += own;
  }
  if (!(total < limit)) wrong.push(`${total} minutes, not below the job's ${limit}`);
  assert.deepEqual(wrong, []);
  // The probe's parameters as the step gives them, or as the script's defaults.
  const probe = steps[labProbe()];
  const ps1 = fs.readFileSync(path.join(ROOT, 'scripts', 'random-port-probe.ps1'), 'utf8');
  const param = (name) => Number(new RegExp(`-${name} (\\d+)`).exec(runOf(probe))?.[1] ?? new RegExp(`\\[int\\]\\$${name} = (\\d+)`).exec(ps1)?.[1]);
  const budget = param('BudgetSec');
  // About five minutes of connects, and a minute left in the step for pwsh, compiling and the reads before and after.
  assert.ok(budget > 0 && budget <= 300, `budget ${budget} s`);
  assert.ok(budget + 60 <= 60 * parseInt(field(probe, 'timeout-minutes'), 10), `budget ${budget} s in a step of ${field(probe, 'timeout-minutes')} minutes`);
  assert.ok(param('PerArm') * E2E_RATE >= 10, `${param('PerArm')} connects per arm expect ${param('PerArm') * E2E_RATE}`);
  // It writes what it has every few seconds, so a step stopped at its limit still leaves counts.
  assert.ok(param('WriteEverySec') > 0 && param('WriteEverySec') <= 10, `writes every ${param('WriteEverySec')} s`);
});

// The README's path as a colleague walks it, on a Windows runner (the install job): a ZIP made as GitHub's Download ZIP
// makes it (git archive), unpacked with Expand-Archive one folder deeper under a profile whose name has Korean letters
// and a space; --help and doctor in Windows PowerShell 5.1; the demo answering GET / with 200; doctor --integrations'
// Windows Terminal lines run in both PowerShells; statusline --setup's snippet run the way Claude Code runs a status line;
// npm's global install under a Restricted policy, and npm rm -g. The job cannot run here, and no PowerShell either: what
// can be checked without Windows is checked below, against the code whose output the job reads.
const INSTALL = JOBS.install ?? [];
const INSTALL_TEXT = jobText(YML, 'install');
const walkRun = (name) => runOf(INSTALL.find((s) => field(s, 'name') === name) ?? []) ?? '';
/** The walk's steps in order: each one's name, the shell it names (null: the job's pwsh), and what its script must do. */
const WALK = [
  ['unpack the ZIP as a colleague does', null, [/git archive --format=zip --prefix=centaur-tower-main\/ /, /Expand-Archive -LiteralPath /, /'bin\\centaur\.js', 'docs', 'README\.md'/, /IndexOf\(\$bytes, \[byte\]13\)/, /GITHUB_ENV/]],
  ['help in Windows PowerShell 5.1', 'powershell', [/node bin\/centaur\.js --help/, /node "\$env:CT_DIR\\bin\\centaur\.js" --help/, /Set-Location -LiteralPath \$env:CT_OUTER/, /Cannot find module/]],
  ['demo answers GET / with 200', null, [/Start-Process -FilePath node/, /'demo', '--port'/, /Invoke-WebRequest/, /-ne 200/, /Stop-Process -Id \$p\.Id/]],
  ['doctor in Windows PowerShell 5.1', 'powershell', [/node bin\/centaur\.js doctor/, / FAIL /, /\\\.centaur\\sessions/, /\$env:CENTAUR_HOME = /, /\$env:CENTAUR_HOME\\sessions/]],
  ['Windows Terminal colours, by the lines doctor prints', null, [/capture node bin\/centaur\.js doctor --integrations/, /foreach \(\$shell in 'powershell', 'pwsh'\)/, /-EncodedCommand/, /Get-FileHash/, /dj schemes are installed/]],
  ['status line snippet, run as Claude Code runs it', null, [/setup node bin\/centaur\.js statusline --setup/, /foreach \(\$how in 'bash', 'powershell', 'pwsh'\)/, /statusline \$how /, /'\$0\.42'/]],
  ['npm global install under a Restricted policy, and npm rm -g', null, [/npm\.cmd i -g \./, /NPM_CONFIG_REGISTRY = 'http:\/\/127\.0\.0\.1:9\/'/, /'centaur', 'centaur\.cmd', 'centaur\.ps1'/, /LinkType/, /Restricted 'centaur\.cmd'/, /Restricted 'centaur'/, /RemoteSigned 'centaur'/, /setup centaur\.cmd statusline --setup/, /npm\.cmd rm -g centaur-tower/, /foreach \(\$s in 'centaur', 'centaur\.cmd', 'centaur\.ps1', 'node_modules\\centaur-tower'\) \{ if \(Test-Path -LiteralPath "\$prefix\\\$s"\)/]],
  ['watch and cockpit print a frame', null, [/'watch', '--demo', '--once'/, /'cockpit', '--demo', '--frame'/, /refund-api/]],
];
/**
 * What stops each step of the walk from passing without proving what it logs: each condition as the step writes it after
 * `if (`, whose block throws, as many times as it is listed. A check removed, or its condition weakened, is missing.
 */
const GUARDS = {
  'unpack the ZIP as a colleague does': [
    '$LASTEXITCODE -ne 0',                                                        // git archive made the ZIP
    '-not (Test-Path -LiteralPath (Join-Path $dir $p))',                          // with what the README names
    '[Array]::IndexOf($bytes, [byte]13) -ge 0',                                   // with LF line endings
  ],
  'help in Windows PowerShell 5.1': [
    '$PSVersionTable.PSVersion.Major -ne 5',
    "$LASTEXITCODE -ne 0 -or $out -notmatch 'centaur doctor'",                    // from the folder
    "$LASTEXITCODE -ne 0 -or $out -notmatch 'centaur doctor'",                    // by its path
    "$LASTEXITCODE -eq 0 -or $out -notmatch 'Cannot find module'",                // from the folder above
  ],
  'demo answers GET / with 200': [
    '$code -ne 200',
    "-not $page.Contains('<title>Centaur Tower</title>')",                        // the page is the tower's
    '$made.Count -ne 1',                                                          // one folder under TEMP
    'Test-Path -LiteralPath (Join-Path $env:CT_PROF $d)',                         // nothing in ~\.claude or ~\.centaur
    '-not $p.WaitForExit(15000)',
  ],
  'doctor in Windows PowerShell 5.1': [
    '$PSVersionTable.PSVersion.Major -ne 5',
    "$code -ne 0 -or $out -match ' FAIL '",
    '-not (Test-Path -LiteralPath "$env:CT_PROF\\.centaur\\sessions" -PathType Container)',
    'Test-Path -LiteralPath "$env:CT_PROF\\.claude"',
    '$LASTEXITCODE -ne 0',                                                        // with CENTAUR_HOME
    '-not (Test-Path -LiteralPath "$env:CENTAUR_HOME\\sessions" -PathType Container)',
  ],
  'Windows Terminal colours, by the lines doctor prints': [
    '$r.code -ne 0',
    '$lines.Count -ne 2',
    '-not $lines[1].Contains($env:CT_DIR)',
    '$LASTEXITCODE -ne 0',                                                        // each shell ran the lines
    '-not (Test-Path -LiteralPath $frag -PathType Leaf)',
    '(Get-FileHash -LiteralPath $frag).Hash -ne (Get-FileHash -LiteralPath $src).Hash',
    "$r.code -ne 0 -or $r.out -notmatch 'dj schemes are installed'",
  ],
  'status line snippet, run as Claude Code runs it': [
    '$r.code -ne 0',
    '$r.command -cne $want',
    'Test-Path -LiteralPath "$env:CT_PROF\\.claude"',
    "$s.code -ne 0 -or -not $s.out.Contains($mark) -or -not $s.out.Contains('$0.42')", // each shell's line names the session
  ],
  'npm global install under a Restricted policy, and npm rm -g': [
    '$LASTEXITCODE -ne 0',                                                        // npm.cmd i -g .
    '-not (Test-Path -LiteralPath "$prefix\\$s" -PathType Leaf)',                 // the three shims
    '-not $link.LinkType',                                                        // a link, not a copy
    'Test-Path -LiteralPath "$env:CT_DIR\\node_modules"',
    '$LASTEXITCODE -eq 3',                                                        // the policy the probe asked for took
    "$r.code -ne 0 -or $r.said -notmatch 'centaur doctor'",                       // centaur.cmd under Restricted
    "$r.code -eq 0 -or $r.said -notmatch 'UnauthorizedAccess'",                   // centaur refused under Restricted
    "$r.code -ne 0 -or $r.said -notmatch 'centaur doctor'",                       // centaur under RemoteSigned
    '$r.code -ne 0',                                                              // centaur.cmd statusline --setup
    '$r.command -cne $want',
    '$LASTEXITCODE -ne 0',                                                        // npm.cmd rm -g
    'Test-Path -LiteralPath "$prefix\\$s"',                                       // nothing left
    '-not (Test-Path -LiteralPath "$env:CT_DIR\\bin\\centaur.js")',               // the folder kept
  ],
  'watch and cockpit print a frame': [
    "$r.code -ne 0 -or -not $r.out.Contains('refund-api')",
    '$left.Count',
  ],
};
/**
 * The conditions a step's script throws on: each `if (<condition>) {` whose block holds a throw, the condition as written.
 * Lines that are comments are not read.
 */
function guardsOf(script) {
  const text = script.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const closing = (at, open, close) => { let depth = 1; let i = at; for (; i < text.length && depth; i++) { if (text[i] === open) depth++; else if (text[i] === close) depth--; } return i; };
  const out = [];
  for (const m of text.matchAll(/\bif \(/g)) {
    const from = m.index + m[0].length;
    const to = closing(from, '(', ')');
    const brace = text.indexOf('{', to);
    if (brace < 0 || text.slice(to, brace).trim()) continue;
    if (/\bthrow\b/.test(text.slice(brace + 1, closing(brace + 1, '{', '}') - 1))) out.push(text.slice(from, to - 1));
  }
  return out;
}
/** The snippet the job expects from statusline --setup for the folder it unpacked, as its PowerShell builds it. */
const WANT = '$want = "node \'" + ($env:CT_DIR -replace \'\\\\\', \'/\') + "/bin/centaur.js\' statusline"';
/** A folder as the job makes it: under a profile named with Korean letters and a space, one folder deeper. */
const UNPACKED = 'D:\\a\\_temp\\ct\\Users\\\uD64D \uAE38\uB3D9\\Downloads\\centaur-tower-main\\centaur-tower-main';

// The refusal under a Restricted policy, as Windows PowerShell 5.1 printed it on the runner (run 49350269858): Out-String
// wraps the error at the console width, so the sentence comes back with runs of spaces ('running scripts is   disabled'),
// and its words follow the system's language. The step recognises the refusal by its error id (UnauthorizedAccess, a
// PSSecurityException), which neither the width nor the language changes.
const REFUSED_51 = [
  'centaur : File D:\\a\\_temp\\ct\\Users\\\uD64D', '\uAE38\uB3D9\\AppData\\Roaming\\npm\\centaur.ps1 cannot be loaded because running scripts is   disabled on this system. For',
  'more information, see about_Execution_Policies at   https:/go.microsoft.com/fwlink/?LinkID=135170.  At line:1',
  "char:103  + ... ffective policy: ' + (Get-ExecutionPolicy); exit 3 }; centaur --help; ...  +",
  '~~~~~~~      + CategoryInfo          : SecurityError: (:) [], PSSecurityException      + FullyQualifiedErrorId :', 'UnauthorizedAccess',
].join('\n');
test('the install job recognises the Restricted refusal by its error id, not by the wrapped English sentence', () => {
  const run = walkRun('npm global install under a Restricted policy, and npm rm -g');
  const m = /Probe \$shell Restricted 'centaur'\s*\n(?:\s*#.*\n)*\s*if \(\$r\.code -eq 0 -or \$r\.said -notmatch '([^']+)'\)/.exec(run);
  assert.ok(m, 'the refusal check is a -notmatch on what the shell said');
  const refused = new RegExp(m[1], 'i');
  assert.ok(refused.test(REFUSED_51), `the check matches the refusal as the runner printed it: ${m[1]}`);
  assert.ok(refused.test(REFUSED_51.replace(/running scripts is\s+disabled on this system/, 'l\u2019ex\u00E9cution de scripts est d\u00E9sactiv\u00E9e')), 'and in another language');
  assert.ok(!refused.test('centaur doctor   check the setup\nusage: centaur <command>'), 'but not a help text that ran');
  // PowerShell 7's default error view (ConciseView) prints the message alone, without the error id (run 49352315427):
  // the probe asks both shells for the full record.
  assert.match(run, /\$script = "`\$ErrorView = 'NormalView'; /, 'the probe sets the full error view before it runs anything');
});

test('the install job walks the README\'s path in order, each step in the shell it names, after checkout and setup-node and before its report', () => {
  assert.ok(INSTALL.length, 'the workflow has an install job');
  assert.match(INSTALL_TEXT, /^ {4}defaults:\n {6}run:\n {8}shell: pwsh$/m, 'its steps run in PowerShell 7 unless they name another shell');
  const named = INSTALL.map((s) => field(s, 'name') ?? field(s, 'uses'));
  assert.deepEqual(named, ['actions/checkout@v7', 'actions/setup-node@v7', ...WALK.map(([name]) => name), 'report the failure on the pull request']);
  const wrong = [];
  for (const [name, shell, does] of WALK) {
    const step = INSTALL.find((s) => field(s, 'name') === name);
    if (field(step, 'shell') !== shell) wrong.push(`${name}: shell ${field(step, 'shell')}, not ${shell ?? "the job's pwsh"}`);
    const run = runOf(step) ?? '';
    for (const re of does) if (!re.test(run)) wrong.push(`${name}: does not ${re}`);
  }
  assert.equal(field(INSTALL.at(-1), 'shell'), 'bash', 'the report is bash, as in the other jobs');
  assert.deepEqual(wrong, []);
});

// The job cannot run here, so what keeps a step from passing without proving its claim is read from its script: each
// check whose failure throws (GUARDS). One removed, or its condition replaced by one that never holds, is named.
test('each step of the walk throws on every check that stands between it and what it logs: none removed or weakened', () => {
  assert.deepEqual(Object.keys(GUARDS), WALK.map(([name]) => name), 'a list of checks for each step of the walk');
  const wrong = [];
  for (const [name, conditions] of Object.entries(GUARDS)) {
    const found = guardsOf(walkRun(name));
    for (const c of conditions) {
      const at = found.indexOf(c);
      if (at < 0) wrong.push(`${name}: no throw on ${c}`); else found.splice(at, 1);
    }
  }
  assert.deepEqual(wrong, []);
  // What the reading sees: a check commented out, or one whose block does not throw, is no check.
  assert.deepEqual(guardsOf('if ($a) { throw "x" }\n# if ($b) { throw "y" }\nif ($c) { Note "z" }\nif ($d) {\n  netsh x\n  throw "w"\n}\n'), ['$a', '$d']);
});

// A Group Policy over the execution policy would make -ExecutionPolicy Restricted a no-op, and centaur's refusal a check
// of nothing: the probe's script first sees the policy it was started under take, and an exit 3 fails the step.
test('the policy probe sees the policy it asked for take before it runs the command, and a policy that did not take fails the step', () => {
  const run = walkRun('npm global install under a Restricted policy, and npm rm -g');
  const script = /^ *\$script = "(.*)"$/m.exec(run)?.[1] ?? '';
  const check = "if ((Get-ExecutionPolicy) -ne '$policy') { 'effective policy: ' + (Get-ExecutionPolicy); exit 3 }";
  assert.ok(script.includes(check), `the probe checks the policy: ${script}`);
  assert.ok(script.indexOf(check) < script.indexOf('$name --help'), 'before it runs the command');
  assert.match(run, /\$said = & \$shell -NoProfile -NonInteractive -ExecutionPolicy \$policy -EncodedCommand \$b64 /, 'in a shell started under that policy');
  assert.ok(guardsOf(run).includes('$LASTEXITCODE -eq 3'), 'and its exit 3 throws');
});

// A step's script reaches the runner as a file whose encoding the runner chooses, and Windows PowerShell 5.1 reads a
// file without a byte order mark in the ANSI code page. So the job is ASCII, and every Korean letter in it is made from
// its code point: the profile's name (with its space), TEMP, CENTAUR_HOME, and the session the status line names.
test('the install job is ASCII: every Korean letter it uses is made from its code point, and the session it looks for is the one the harness sends', () => {
  assert.ok(INSTALL_TEXT, 'the workflow has an install job');
  const off = INSTALL_TEXT.split('\n').filter((l) => /[^\x20-\x7e]/.test(l));
  assert.deepEqual(off, [], 'no character outside printable ASCII');
  const made = [...INSTALL_TEXT.matchAll(/-join \[char\[\]\]\(([^)]*)\)/g)].map((m) => String.fromCharCode(...m[1].split(',').map((x) => Number(x.trim()))));
  assert.ok(made.length >= 4, `Korean made from code points in the profile, TEMP, CENTAUR_HOME and the session: ${made.length}`);
  for (const s of made) assert.match(s, /^[\uAC00-\uD7A3 ]+$/, `${JSON.stringify(s)}: Hangul syllables (and a space) alone`);
  const user = /\$user = -join \[char\[\]\]\(([^)]*)\)/.exec(INSTALL_TEXT);
  assert.ok(user && String.fromCharCode(...user[1].split(',').map(Number)).includes(' '), 'the profile\'s name has a space');
  const marks = [...INSTALL_TEXT.matchAll(/'smoke-' \+ \(-join \[char\[\]\]\(([^)]*)\)\)/g)].map((m) => `smoke-${String.fromCharCode(...m[1].split(',').map(Number))}`);
  assert.ok(marks.length, 'the status line steps look for a session by its name');
  for (const m of marks) assert.equal(m, SESSION_NAME, 'the name the harness sends on the status line\'s stdin');
});

// D60: nothing in CI runs the real claude.
test('the install job and its harness never run claude, and name no runner but windows-latest', () => {
  const runs = INSTALL.map((s) => (runOf(s) ?? '').replace(/#.*$/gm, '')).join('\n');
  // A command word: not a folder (~\.claude), not a variable (CLAUDE_CONFIG_DIR), not the product's name in a message.
  assert.doesNotMatch(runs, /(?<![\w.$\\/-])claude(?:\.(?:exe|cmd|ps1))?(?![\w-])/);
  const harness = fs.readFileSync(path.join(ROOT, 'scripts', 'install-smoke.js'), 'utf8');
  assert.doesNotMatch(harness, /['"`]claude\b/, 'the harness names no claude to spawn');
  assert.doesNotMatch(INSTALL_TEXT, /ubuntu|macos/i);
  assert.deepEqual([...INSTALL_TEXT.matchAll(/runs-on: (.*)/g)].map((m) => m[1].trim()), ['windows-latest']);
});

// Each step appends to the log its report quotes (ci-install.log): its name as it starts, what it proved, and, through a
// trap that then fails the step, why it failed. A step stopped at its time limit leaves its name last. The runner ends a
// PowerShell step with the last native exit code unless it exits first, so each step ends with `exit 0` after its checks.
// Windows PowerShell 5.1 turns a native command's stderr into an error, which Stop would end the step at: its steps say
// Continue, and say which PowerShell they ran in, so a runner that gave them PowerShell 7 does not pass for 5.1.
test('each step of the walk logs its name, what it proved and why it failed, fails loudly, and ends 0 only after its checks', () => {
  const wrong = [];
  for (const [name, shell] of WALK) {
    const run = walkRun(name);
    const say = (what) => wrong.push(`${name}: ${what}`);
    if (!/^\$ErrorActionPreference = '(?:Stop|Continue)'/.test(run)) say('does not start by setting $ErrorActionPreference');
    if (shell === 'powershell' && !/^\$ErrorActionPreference = 'Continue'/.test(run)) say('Windows PowerShell 5.1 with Stop ends at a native command\'s first line of stderr');
    if (shell === 'powershell' && !/\$PSVersionTable\.PSVersion\.Major -ne 5\) \{ throw/.test(run)) say('does not check that it runs in Windows PowerShell 5.1');
    if (!run.includes('function Note([string]$s) { [IO.File]::AppendAllText("$env:GITHUB_WORKSPACE\\ci-install.log", "$s`n", (New-Object Text.UTF8Encoding $false)) }')) say('does not append to ci-install.log in UTF-8');
    if (!run.includes('trap { Note "FAILED: $_"; break }')) say('has no trap that logs the failure and then fails the step');
    if (!run.includes(`Note '--- ${name}'`)) say('does not log its name as it starts');
    if (!/\bthrow\b/.test(run)) say('throws on nothing');
    if (!/Note ["']ok: /.test(run)) say('logs nothing it proved');
    if (!/\nexit 0\n$/.test(run)) say('does not end with exit 0');
    if ((run.match(/\bexit 0\b/g) ?? []).length !== 1) say('exits 0 before the end, past checks it has not made');
  }
  assert.deepEqual(wrong, []);
});

// Ctrl-C into the demo's own console needs a harness that attaches to it (FreeConsole, AttachConsole,
// GenerateConsoleCtrlEvent), which can fail on the runner for reasons of its own. Stop-Process ends it without its
// handlers, so what the demo leaves in TEMP after it is not the README's claim and is not checked.
test('the demo is stopped with Stop-Process, and what a kill leaves in TEMP is not asserted', () => {
  const run = walkRun('demo answers GET / with 200');
  assert.doesNotMatch(run, /AttachConsole|GenerateConsoleCtrlEvent|FreeConsole/);
  const stop = run.indexOf('Stop-Process -Id $p.Id');
  assert.ok(stop > 0, 'it stops the demo');
  assert.match(run, /^# .*graceful.*not exercised/im, 'a comment says the graceful stop is not exercised');
  assert.doesNotMatch(run.slice(stop), /Get-ChildItem -LiteralPath \$tmp/, 'nothing lists TEMP after the kill');
  // Before the kill: one centaur-demo-* folder under that TEMP, and nothing in ~\.claude or ~\.centaur.
  assert.match(run.slice(0, stop), /Get-ChildItem -LiteralPath \$tmp -Directory -Filter 'centaur-demo-\*'/);
  assert.match(run.slice(0, stop), /foreach \(\$d in '\.claude', '\.centaur'\)/);
});

// Any program listening on the demo's port answers GET / with 200 as well as the demo does. So the step takes the 200 as
// the demo's only when the page that came with it holds what the tower serves at GET / (web/index.html): asked here of a
// tower started on the demo's web folder.
test('the demo step takes a 200 as the demo\'s only when the page that came with it is the one the tower serves at GET /', async (t) => {
  const run = walkRun('demo answers GET / with 200');
  assert.match(run, /\$code = \$got\.StatusCode; \$page = \[string\]\$got\.Content\b/, 'the status and the page from one answer');
  const want = /\bif \(-not \$page\.Contains\('([^']+)'\)\) \{ throw\b/.exec(run)?.[1];
  assert.ok(want, 'the step throws on a page without the tower\'s mark');
  assert.ok(run.indexOf(want) > run.indexOf('if ($code -ne 200)') && run.indexOf(want) < run.indexOf('Note "ok: '), 'after the 200, before the step logs what it proved');
  const root = tmpDir('centaur-ci-');
  const now = () => Date.parse('2026-12-14T00:00:00Z');
  const state = new State(path.join(root, 'home'), now);
  const desk = new Desk({ state, clock: now });
  const index = new Index({ roots: [path.join(root, 'claude')], state, desk, now, isAlive: () => true });
  const tower = createTower({ index, state, desk, webDir: WEB_DIR, token: 'ci-test-token', log: () => {} });
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const res = await fetch(`http://127.0.0.1:${tower.server.address().port}/`);
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes(want), `the tower's GET / holds ${want}`);
  assert.ok(!'<html><head><title>Directory listing for /</title></head></html>'.includes(want), 'not what any server\'s page holds');
});

// The job picks doctor's two PowerShell lines out of `doctor --integrations` by their indent (doctor prints a detail's
// further lines under its first: the mark, the name padded to 18, a space each) and runs them. Here doctor's own check,
// for Windows and the folder the job unpacks, printed as doctor prints it, and the job's own pattern.
test('the lines the job picks out of doctor --integrations are the two that copy dj\'s fragment from the unpacked folder', () => {
  const run = walkRun('Windows Terminal colours, by the lines doctor prints');
  const pick = /Where-Object \{ \$_ -match '([^']+)' \}/.exec(run);
  assert.ok(pick, 'the step picks lines by a pattern');
  const home = tmpDir('centaur-ci-');
  const source = `${UNPACKED}\\web\\dj\\terminal\\dj-assets.json`;
  const { checks } = integrations({ env: { LOCALAPPDATA: `${UNPACKED}\\..\\..\\..\\AppData\\Local`, PATH: '' }, platform: 'win32', home, packageDir: UNPACKED, isFile: (p) => p === source, read: () => null });
  const mark = { ok: '  ok  ', warn: ' warn ', fail: ' FAIL ', info: ' info ' };
  const printed = checks.map((c) => `${mark[c.level]} ${c.name.padEnd(18)} ${c.detail}`).join('\n').split('\n');
  const lines = printed.filter((l) => new RegExp(pick[1]).test(l)).map((l) => l.trim());
  assert.equal(lines.length, 2, printed.join('\n'));
  assert.match(lines[0], /^New-Item -ItemType Directory -Force "\$env:LOCALAPPDATA\\Microsoft\\Windows Terminal\\Fragments\\dj-assets"/);
  assert.ok(lines[1].startsWith('Copy-Item -LiteralPath ') && lines[1].includes(source), lines[1]);
  // The step checks that the copy came from that folder, and that each shell's copy is the file itself.
  assert.match(run, /\$lines\[1\]\.Contains\(\$env:CT_DIR\)/);
  assert.match(run, /\(Get-FileHash -LiteralPath \$frag\)\.Hash -ne \(Get-FileHash -LiteralPath \$src\)\.Hash/);
});

// statusline --setup prints the node form with the folder's path (forward slashes, single quotes) on Windows: before
// npm i -g, and (src/cli/statusline.js on Windows) after it too, where `centaur` would resolve to npm's centaur.ps1.
// The job expects that form both times; the harness reads it out of the printed text.
test('the snippet the job expects is the one statusline --setup prints on Windows for the unpacked folder, before and after npm i -g', () => {
  for (const name of ['status line snippet, run as Claude Code runs it', 'npm global install under a Restricted policy, and npm rm -g']) {
    const run = walkRun(name);
    assert.ok(run.includes(WANT), `${name}: expects ${WANT}`);
    assert.match(run, /\$r\.command -cne \$want\b/, `${name}: compares the printed command with it, case and all`);
  }
  const printed = setupText({ platform: 'win32', found: [], binPath: `${UNPACKED}\\bin\\centaur.js` });
  assert.equal(snippetCommand(printed), `node '${UNPACKED.replace(/\\/g, '/')}/bin/centaur.js' statusline`);
  assert.equal(snippetCommand('  nothing here\n'), null);
  assert.equal(snippetCommand('  {\n    "statusLine": {\n  }\n'), null, 'a block that does not parse');
});

// The frames step looks for the demo fleet's first session by its name.
test('the frames the job checks name a session the demo fleet has', () => {
  const run = walkRun('watch and cockpit print a frame');
  const name = /Contains\('([a-z-]+)'\)/.exec(run)?.[1];
  assert.equal(name, 'refund-api');
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'demo', 'scenarios.js'), 'utf8'), new RegExp(`name: '${name}'`));
});

// The harness (scripts/install-smoke.js) prints what a program wrote as JSON in ASCII alone, so no console code page or
// shell's decoding stands between those bytes and the step that checks them; and runs a status line command as Claude
// Code runs one, with a status line's JSON on stdin. Here through bash, where there is one (on Windows, Git Bash where
// Claude Code finds it first).
const HARNESS = path.join(ROOT, 'scripts', 'install-smoke.js');
const harness = (args, env = {}) => {
  const home = tmpDir('centaur-ci-');
  const r = spawnSync(process.execPath, [HARNESS, ...args], { cwd: home, encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: home, USERPROFILE: home, CENTAUR_HOME: path.join(home, 'state'), CLAUDE_CONFIG_DIR: path.join(home, 'claude'), ...env } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, home };
};
const [HARNESS_BASH] = (() => { try { return claudeShell('bash', process.platform); } catch { return [null]; } })();
const harnessBash = HARNESS_BASH && (HARNESS_BASH === 'bash' ? BASH : fs.existsSync(HARNESS_BASH));

test('the harness prints what a program wrote, exit code and all, as JSON in ASCII alone', () => {
  assert.equal(ascii({ s: '\uD64D \uAE38\uB3D9 \u00e9 \u{1F600}' }), '{"s":"\\ud64d \\uae38\\ub3d9 \\u00e9 \\ud83d\\ude00"}');
  assert.deepEqual(JSON.parse(ascii({ s: '\uD64D\n' })), { s: '\uD64D\n' });
  const r = harness(['capture', process.execPath, '-e', "process.stdout.write('out \\uD64D\\n'); process.stderr.write('err \\uAE38'); process.exit(3)"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^[\x20-\x7e]*\n$/, `ASCII alone: ${r.stdout}`);
  assert.deepEqual(JSON.parse(r.stdout), { code: 3, out: 'out \uD64D\n', err: 'err \uAE38' });
  // What statusline --setup prints on Windows for the unpacked folder, read back. A child prints the text here: run as a
  // command, --setup would read this machine's settings (integrations.test.js).
  const printed = setupText({ platform: 'win32', found: [], binPath: `${UNPACKED}\\bin\\centaur.js` });
  const s = harness(['setup', process.execPath, '-e', `process.stdout.write(${JSON.stringify(printed)})`]);
  assert.match(s.stdout, /^[\x20-\x7e]*\n$/, `ASCII alone: ${s.stdout}`);
  const got = JSON.parse(s.stdout);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.command, `node '${UNPACKED.replace(/\\/g, '/')}/bin/centaur.js' statusline`);
  // What it cannot do, it says, and ends 2: nothing for the step to read as a result.
  const bad = harness(['nothing']);
  assert.equal(bad.status, 2);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /usage/);
});

test('the harness runs a status line command as Claude Code runs it, with the session\'s JSON on stdin, and its line comes back with the Korean intact', { skip: harnessBash ? false : 'no bash here' }, () => {
  const dir = tmpDir('centaur-ci-');
  const file = path.join(dir, 'snippet.txt');
  const bin = path.join(ROOT, 'bin', 'centaur.js').replace(/\\/g, '/');
  assert.ok(!bin.includes("'"), 'the checkout\'s path can be single-quoted');
  fs.writeFileSync(file, `node '${bin}' statusline\n`);
  const r = harness(['statusline', 'bash', file]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^[\x20-\x7e]*\n$/, `ASCII alone: ${r.stdout}`);
  const got = JSON.parse(r.stdout);
  assert.equal(got.code, 0, got.err);
  assert.ok(got.out.includes(SESSION_NAME) && got.out.includes('$0.42'), got.out);
  // A shell that is not there, or not one Claude Code runs a status line in, is no result.
  const none = harness(['statusline', 'zsh', file]);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /usage/);
});

// Where Claude Code finds each shell on Windows, and what it gives it before the command (GROUND-TRUTH §5, code 334): the
// harness runs the status line in each exactly so. The section itself is read too, so the two cannot drift apart.
test('on Windows the harness runs a status line at the paths and with the arguments GROUND-TRUTH §5 records', () => {
  const gt = fs.readFileSync(path.join(ROOT, 'docs', 'GROUND-TRUTH.md'), 'utf8');
  const s5 = gt.slice(gt.indexOf('\n## 5. '), gt.indexOf('\n## 6. '));
  const ps = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];
  const want = {
    bash: ['C:\\Program Files\\Git\\bin\\bash.exe', ['-c']],
    powershell: ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ps],
    pwsh: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', ps],
  };
  for (const [exe] of Object.values(want)) assert.ok(s5.includes(`\`${exe}\``), `§5 records ${exe}`);
  assert.ok(s5.includes(`\`${ps.join(' ')}\`로 준다`), '§5 records the PowerShell arguments');
  assert.ok(s5.includes('명령은 `-c`로 준다'), '§5 records -c for Git Bash');
  for (const [how, w] of Object.entries(want)) assert.deepEqual(claudeShell(how, 'win32'), w, how);
  // Off Windows bash alone, to test the harness with; no other shell anywhere.
  assert.deepEqual(claudeShell('bash', 'linux'), ['bash', ['-c']]);
  for (const [how, platform] of [['powershell', 'linux'], ['pwsh', 'darwin'], ['zsh', 'win32'], ['cmd', 'win32']]) {
    assert.throws(() => claudeShell(how, platform), /to run a status line in here/, `${how} on ${platform}`);
  }
});

// The step reads a 0 as passing. So a program that ran out of time, or that the harness would not run, is -1, never the 0
// a missing exit status could read as. A .cmd runs through cmd.exe, which reads the line itself (%, ^, quotes, spaces,
// letters past ASCII): the harness runs one only when each word is one cmd.exe takes as it is.
test('the harness gives a run that ran out of time, or a .cmd line cmd.exe would read its own way, the exit code -1', () => {
  const slow = runProgram(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { timeout: 300 });
  assert.equal(slow.code, -1, JSON.stringify(slow));
  assert.match(slow.err, /^ran out of 0\.3 s/);
  for (const odd of ['a b', '%PATH%', '"x"', '^x', '!x!', '(x)', '\uD64D']) {
    const r = runProgram('no-such-centaur.cmd', ['statusline', odd], { platform: 'win32' });
    assert.deepEqual(r, { code: -1, out: '', err: `not run: cmd.exe would read ${JSON.stringify(odd)} its own way` }, odd);
  }
  assert.equal(runProgram('C:\\Program Files\\npm\\centaur.CMD', ['--help'], { platform: 'win32' }).code, -1, 'the program\'s own path too, any case');
  assert.equal(runProgram('centaur.bat', ['a b'], { platform: 'win32' }).code, -1, 'a .bat too');
  // Words of letters, digits and _ . : \ / = - (as the job's centaur.cmd and its two arguments are) are run.
  assert.doesNotMatch(runProgram('no-such-centaur.cmd', ['statusline', '--once', 'D:\\a\\_temp\\x.json', 'k=v'], { platform: 'win32' }).err, /^not run/);
});
