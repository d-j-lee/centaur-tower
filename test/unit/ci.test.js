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

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const YML = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

/** The jobs of the workflow, each with its steps as written: the lines of each `- ` item under `steps:`. */
function jobsOf(yml) {
  const jobs = {};
  let inJobs = false;
  let steps = null;
  for (const line of yml.split('\n')) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (/^\S/.test(line)) inJobs = false;
    const job = inJobs && /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (job) { steps = []; jobs[job[1]] = steps; continue; }
    if (!steps) continue;
    if (/^ {6}- /.test(line)) steps.push([line.slice(8)]);
    else if (steps.length && (line.trim() === '' || /^ {8}/.test(line))) steps.at(-1).push(line.slice(8));
  }
  return jobs;
}
/** A step's `run: |` block, dedented; null when it has none. */
function runOf(step) {
  const at = step.findIndex((l) => /^run: \|\s*$/.test(l));
  if (at < 0) return null;
  const body = [];
  for (const l of step.slice(at + 1)) { if (l.trim() && !/^ {2}/.test(l)) break; body.push(l.slice(2)); }
  return `${body.join('\n').replace(/\n+$/, '')}\n`;
}
const field = (step, key) => step.map((l) => new RegExp(`^(?:- )?${key}: (.*)$`).exec(l)?.[1]).find((v) => v !== undefined) ?? null;
/** Each job's own time limit, in minutes (its `timeout-minutes`); null when it has none. */
function jobLimits(yml) {
  const out = {};
  let inJobs = false;
  let job = null;
  for (const line of yml.split('\n')) {
    if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
    if (/^\S/.test(line)) inJobs = false;
    const named = inJobs && /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (named) { job = named[1]; out[job] = null; continue; }
    const limit = job && /^ {4}timeout-minutes: (\d+)\b/.exec(line);
    if (limit) out[job] = Number(limit[1]);
  }
  return out;
}
const JOBS = jobsOf(YML);
/** Each job's report: the step that posts the comment. */
const REPORTS = Object.fromEntries(Object.entries(JOBS).map(([name, steps]) => [name, steps.map(runOf).find((r) => r?.includes('gh pr comment')) ?? null]));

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
  'a subtest failed': {
    tap: tap([...passing, '# Subtest: parent', ...ok(1, 'inner passes', '    '), ...notOk(2, 'inner fails', 'the inner reason', '    '), '    1..2', ...notOk(31, 'parent', '1 subtest failed')]),
    shows: ['    not ok 2 - inner fails', 'the inner reason', 'not ok 31 - parent'],
  },
  'the job failed before anything ran': { shows: ['failed before'] },
};

/** Runs a report as GitHub would, in a directory holding these logs; `gh` is a stub that keeps what it was asked. */
function report(script, logs) {
  const dir = tmpDir('centaur-ci-');
  for (const [name, text] of Object.entries(logs)) if (typeof text === 'string') fs.writeFileSync(path.join(dir, name), text);
  // A function comes before any gh on the PATH: the real one is never run.
  const stub = 'gh() { printf \'%s\\n\' "$*" >> gh.calls; while [ $# -gt 0 ]; do if [ "$1" = --body-file ]; then cat "$2" > gh.body; fi; shift; done; }\n';
  fs.writeFileSync(path.join(dir, 'step.sh'), stub + script);
  const env = { ...process.env, GH_TOKEN: 'x', TITLE: 'check (ubuntu-latest, node 22)', HEAD_SHA: '0123456789abcdef', PR_NUMBER: '7', GITHUB_REPOSITORY: 'o/r' };
  const r = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', 'step.sh'], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  return { status: r.status, stderr: r.stderr, calls: read('gh.calls'), body: read('gh.body') ?? '' };
}

test('every job of the workflow has a report step that posts its failure on the pull request', () => {
  assert.deepEqual(Object.keys(JOBS), ['check', 'render', 'e2e']);
  for (const [job, script] of Object.entries(REPORTS)) assert.ok(script, `${job}: no step runs gh pr comment`);
});

test('a report is posted however the job ended: no line of it ends the step first under -e and pipefail', { skip: BASH ? false : 'no bash here' }, () => {
  const wrong = [];
  for (const [job, script] of Object.entries(REPORTS)) {
    for (const [how, ending] of Object.entries(ENDINGS)) {
      const logs = job === 'check' ? { 'ci-report.log': ending.static, 'ci-unit.log': ending.tap } : { 'ci-report.log': ending.tap };
      const r = report(script, logs);
      const what = `${job}, ${how}`;
      if (r.status !== 0) wrong.push(`${what}: the step ended with ${r.status}`);
      if (r.calls !== 'pr comment 7 --repo o/r --body-file ci-comment.md\n') { wrong.push(`${what}: gh was not asked to post the report`); continue; }
      // The static checks' failure is the check job's alone; the others' tests are their whole log.
      const shows = job === 'check' ? ending.shows : ending.shows.filter((s) => s !== 'sl.setup.x has no English');
      for (const s of shows) if (!r.body.includes(s)) wrong.push(`${what}: the report does not show "${s.trim()}"`);
      if (!(r.body.startsWith('**check (ubuntu-latest, node 22)** failed at `0123456`') && r.body.endsWith('```\n'))) wrong.push(`${what}: not a whole report: ${r.body.slice(0, 120)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// A job that reaches its own timeout-minutes is cancelled, and a report under `if: failure()` does not run on a cancelled
// job; a step that reaches its own fails, and the report runs. So the report shows where a run that never ended stopped
// only when every step writing a log it quotes has a limit of its own — and those limits, used up one after another,
// still end before the job's.
test('every step that writes a log a report quotes has a time limit of its own, below its job\'s, so a run that never ends fails the step and the report still posts', () => {
  const limits = jobLimits(YML);
  const wrong = [];
  for (const [job, steps] of Object.entries(JOBS)) {
    const limit = limits[job];
    if (!Number.isInteger(limit)) { wrong.push(`${job}: no timeout-minutes of its own`); continue; }
    const logs = [...new Set(REPORTS[job]?.match(/\bci-[a-z]+\.log\b/g) ?? [])];
    assert.ok(logs.length, `${job}: its report quotes a log`);
    const writers = new Set();
    for (const log of logs) {
      const writes = new RegExp(`(?:>|\\btee)\\s*${log.replace('.', '\\.')}\\b`);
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

test('the unit tests run after the static checks whether those passed or failed, and not when the job failed before them', () => {
  const steps = JOBS.check;
  const check = steps.find((s) => field(s, 'name') === 'check');
  const unit = steps.find((s) => field(s, 'name') === 'unit tests');
  assert.ok(check && unit, 'the check job has a check step and a unit tests step');
  const id = field(check, 'id');
  assert.ok(id, 'the check step has an id the unit tests step can name');
  const cond = field(unit, 'if') ?? '';
  // `!cancelled()` alone also runs them after a failed checkout or setup-node, on whatever Node the runner has.
  assert.match(cond, new RegExp(`steps\\.${id}\\.outcome == 'success'`), cond);
  assert.match(cond, new RegExp(`steps\\.${id}\\.outcome == 'failure'`), cond);
});

// Windows e2e attempts have failed with ERR_NO_BUFFER_SPACE (docs/VERIFICATION.md, 흔들린 테스트): four on Node 26, three
// of them naming a stylesheet. The e2e job keeps evidence of the socket table on Windows: the port ranges and the
// nonpaged pool before and after the e2e step, a sampler of the table and the pool during it (scripts/sockets.js), and,
// last, a probe of loopback connects (scripts/random-port-probe.ps1), which leaves many thousands of TIME_WAIT entries
// behind. None of it may decide the job, change the e2e step, or stand between a failure and its report.
//
// The probe makes connects in two arms, in turn: with SO_RANDOMIZE_PORT as Chromium sets it, and without it (the
// control), in bursts of six, the server ending each first as the tower does. It stops when, at the e2e's 1.4e-4
// failures per connect, the random arm expects 10 (5 at least), or when its time budget runs out, and says which.
// `node scripts/sockets.js probe` then prints both arms' failures, the one-sided Fisher exact p that the random arm
// fails more, and a verdict from these rules, taken in this order (probeVerdict):
//   1. the control arm failed twice or more: ports or buffers (nonpaged pool) ran out, which says nothing about H4;
//   2. the random arm failed 5 times or more, p < 0.01, the control at most once, and 5 or more of the random arm's
//      failures were WSAENOBUFS (10055), the e2e's error: H4 supported;
//   3. as 2, with fewer than 5 WSAENOBUFS: random ports fail more, but not with the e2e's error;
//   4. no failure in either arm: this does not refute H4 (the probe's connects are not Chromium's);
//   5. anything else: inconclusive.
test('on Windows the e2e job samples the socket table around the e2e step, and none of it decides the job or keeps the report from being posted', () => {
  const steps = JOBS.e2e;
  const at = (pred, what) => { const i = steps.findIndex(pred); assert.ok(i >= 0, `the e2e job has ${what}`); return i; };
  const runs = (s, text) => (runOf(s) ?? '').includes(text);
  const before = at((s) => runs(s, 'scripts/sockets.js before'), 'a step that runs scripts/sockets.js before');
  const e2e = at((s) => field(s, 'name') === 'e2e', 'the e2e step');
  const after = at((s) => runs(s, 'scripts/sockets.js after'), 'a step that runs scripts/sockets.js after');
  const report = at((s) => runs(s, 'gh pr comment'), 'its report');
  const probe = at((s) => runs(s, 'scripts/random-port-probe.ps1'), 'a step that runs scripts/random-port-probe.ps1');
  assert.ok(before < e2e && e2e < after && after < report && report < probe, `order: before ${before}, e2e ${e2e}, after ${after}, report ${report}, probe ${probe}`);
  for (const [what, i] of Object.entries({ before, after, probe })) {
    const s = steps[i];
    const cond = field(s, 'if') ?? '';
    assert.match(cond, /runner\.os == 'Windows'/, `${what}: Windows only`);
    if (what !== 'before') assert.match(cond, /always\(\)/, `${what}: runs after a failed e2e step too`);
    assert.equal(field(s, 'continue-on-error'), 'true', `${what}: its own failure does not fail the job`);
    assert.ok(Number.isInteger(parseInt(field(s, 'timeout-minutes') ?? '', 10)), `${what}: a time limit of its own`);
  }
  // The e2e step itself is as it was: no pipe, and the suite's own exit status decides it.
  const run = runOf(steps[e2e]);
  assert.match(run, /^status=0\nnode scripts\/test\.js e2e > ci-report\.log 2>&1 \|\| status=\$\?\ncat ci-report\.log\nexit \$status\n$/, run);
  for (const f of ['scripts/sockets.js', 'scripts/random-port-probe.ps1']) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} exists`);
  // The probe's verdict is printed by the same step, after the probe; the probe has two minutes at most.
  const probeRun = runOf(steps[probe]);
  const verdict = probeRun.indexOf('scripts/sockets.js probe');
  assert.ok(verdict > probeRun.indexOf('scripts/random-port-probe.ps1'), `the probe step prints the verdict after the probe: ${probeRun}`);
  assert.ok(parseInt(field(steps[probe], 'timeout-minutes'), 10) <= 2, 'the probe has two minutes at most');
});

// A job that reaches its own timeout-minutes is cancelled before its report runs. The steps without a limit of their
// own (checkout, setup-node, npm ci, playwright install, and the report's few seconds) are given the most they have taken,
// with some room: before the first step with a limit, the Windows e2e job took 2.5 to 4.1 minutes in the 43 jobs whose
// logs were read (Dec 3 to 5), and the check and render jobs well under a minute on Windows (run 47582432577).
const UNLIMITED = { check: 1, render: 1, e2e: 4.5 };
test('in every job, the steps\' own limits, used up one after another, and the steps without one, as long as they have taken, end before the job\'s own limit', () => {
  const limits = jobLimits(YML);
  assert.deepEqual(Object.keys(UNLIMITED), Object.keys(JOBS), 'a time for the steps without a limit, in every job');
  const wrong = [];
  for (const [job, steps] of Object.entries(JOBS)) {
    const total = UNLIMITED[job] + steps.reduce((sum, s) => sum + (parseInt(field(s, 'timeout-minutes') ?? '0', 10) || 0), 0);
    if (!(total < limits[job])) wrong.push(`${job}: ${total} minutes, not below the job's ${limits[job]}`);
  }
  assert.deepEqual(wrong, []);
});
