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
import { E2E_RATE } from '../../scripts/sockets.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const YML = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
const LAB = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'win-probe.yml'), 'utf8');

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
    if (/^\S/.test(line)) inJobs = false;
    const named = inJobs && /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (named) { job = named[1]; out[job] = {}; continue; }
    const kv = job && inJobs && /^ {4}([a-z-]+):(?: (.*?))?\s*(?:#.*)?$/.exec(line);
    if (kv) out[job][kv[1]] = kv[2] ?? '';
  }
  return out;
}
/** An `if:` as GitHub reads it: without the ${{ }} that YAML needs around an expression starting with `!`. */
const condOf = (step) => (field(step, 'if') ?? '').replace(/^\$\{\{\s*(.*?)\s*\}\}$/, '$1');
const JOBS = jobsOf(YML);
const LAB_JOBS = jobsOf(LAB);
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

/** Runs a report as GitHub would, in a directory holding these logs; `gh` is a stub that keeps what it was asked. */
function report(script, logs) {
  const dir = tmpDir('centaur-ci-');
  for (const [name, text] of Object.entries(logs)) if (typeof text === 'string') fs.writeFileSync(path.join(dir, name), text);
  // A function comes before any gh on the PATH: the real one is never run.
  const stub = 'gh() { printf \'%s\\n\' "$*" >> gh.calls; while [ $# -gt 0 ]; do if [ "$1" = --body-file ]; then cat "$2" > gh.body; fi; shift; done; }\n';
  fs.writeFileSync(path.join(dir, 'step.sh'), stub + script);
  const env = { ...process.env, GH_TOKEN: 'x', TITLE: 'check (windows-latest, node 22)', HEAD_SHA: '0123456789abcdef', PR_NUMBER: '7', GITHUB_REPOSITORY: 'o/r' };
  const r = spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', 'step.sh'], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  return { status: r.status, stderr: r.stderr, calls: read('gh.calls'), body: read('gh.body') ?? '' };
}

// The deployment the tower is written for is Windows (README), and the basics have been checked on both runners up to
// 0.5.0. So CI runs on Windows runners alone (D101): check and render on both Node lines (D59), e2e on Node 26. CI does not
// run Linux.
test('CI runs on Windows runners only (D101): check and render on Node 22 and 26, e2e on Node 26', () => {
  const matrices = {};
  let job = null;
  for (const line of YML.split('\n')) {
    const named = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (named) { job = named[1]; matrices[job] = {}; continue; }
    const kv = job && /^ {8}(os|node): \[(.*)\]\s*$/.exec(line);
    if (kv) matrices[job][kv[1]] = kv[2].split(',').map((v) => v.trim());
  }
  assert.deepEqual(matrices.check, { os: ['windows-latest'], node: ['22', '26'] });
  assert.deepEqual(matrices.render, { os: ['windows-latest'], node: ['22', '26'] });
  assert.deepEqual(matrices.e2e, { os: ['windows-latest'] });
  const setup = JOBS.e2e.find((st) => /actions\/setup-node/.test(st[0]));
  assert.equal(setup && setup.map((l) => /^\s*node-version: (.*)$/.exec(l)?.[1]).find(Boolean), '26', 'e2e on Node 26');
  assert.doesNotMatch(YML, /ubuntu|macos/i, 'no other runner anywhere in the workflow');
});

test('every job of the workflow has a report step that posts its failure on the pull request', () => {
  assert.deepEqual(Object.keys(JOBS), ['check', 'render', 'e2e']);
  for (const [job, script] of Object.entries(REPORTS)) assert.ok(script, `${job}: no step runs gh pr comment`);
});

test('a report is posted however the job ended: no line of it ends the step first under -e and pipefail', { skip: BASH ? false : 'no bash here' }, () => {
  const wrong = [];
  for (const [job, script] of Object.entries(REPORTS)) {
    for (const [how, ending] of Object.entries(ENDINGS)) {
      const logs = job === 'check' ? { 'ci-report.log': ending.static, 'ci-unit.log': ending.tap, 'ci-unit-tz.log': ending.tz } : { 'ci-report.log': ending.tap };
      const r = report(script, logs);
      const what = `${job}, ${how}`;
      if (r.status !== 0) wrong.push(`${what}: the step ended with ${r.status}`);
      if (r.calls !== 'pr comment 7 --repo o/r --body-file ci-comment.md\n') { wrong.push(`${what}: gh was not asked to post the report`); continue; }
      // The static checks' failure is the check job's alone; the others' tests are their whole log.
      const shows = job === 'check' ? ending.shows : ending.shows.filter((s) => s !== 'sl.setup.x has no English' && !/TZ=|far /.test(s));
      for (const s of shows) if (!r.body.includes(s)) wrong.push(`${what}: the report does not show "${s.trim()}"`);
      if (!(r.body.startsWith('**check (windows-latest, node 22)** failed at `0123456`') && r.body.endsWith('```\n'))) wrong.push(`${what}: not a whole report: ${r.body.slice(0, 120)}`);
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
    const logs = [...new Set(REPORTS[job]?.match(/\bci-[a-z-]+\.log\b/g) ?? [])];
    assert.ok(logs.length, `${job}: its report quotes a log`);
    const writers = new Set();
    for (const log of logs) {
      const writes = new RegExp(`(?:>|\\btee(?:\\s+-a)?)\\s*${log.replace('.', '\\.')}\\b`);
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
