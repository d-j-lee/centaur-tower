// windows-10 — A checkout whose path contains "[…]" (D:\[work]\centaur-tower, "/home/me/p [work]/ct"):
// the test launcher must run the tests, and neither it nor scripts/check.js may report success
// after running none.
//
//   node windows-10.mjs <path-to-a-checkout>
//
// What is run: the checkout's own scripts/test.js and scripts/check.js, from copies placed under
// directories with such names. So that the result does not depend on how long the real suite takes,
// the copies carry a stand-in suite of this script's own — test/unit/sample.test.js and
// test/e2e/sample.test.js, two passing tests each — in place of the checkout's test/ directory
// (a whole copy keeps test/measure, whose kits use interface strings check.js looks for).
// "Ran" is read from the TAP summary line `# tests N` the launcher prints, and from check.js's
// "unit tests P/N passing" line.
//
// This needs a Node whose `node --test` reads its arguments as glob patterns (21 and later). The
// script asks this Node first; on one that takes them literally the finding cannot occur and the
// verdict is UNDECIDED.
//
// Differences between the trees: none in how the scripts are called. The audited launcher handed
// absolute paths to `node --test`; the current one hands paths relative to the repository and
// fails a run in which no test ran.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(process.argv[2] ?? '');
let tmp = null;
const done = (verdict, text) => {
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* nothing to do */ }
  console.log(`${verdict}: ${text}`);
  process.exit({ FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 }[verdict]);
};

const SAMPLE = "import { test } from 'node:test';\nimport assert from 'node:assert';\ntest('one', () => { assert.equal(1, 1); });\ntest('two', () => { assert.equal(2, 2); });\n";
const SKIP = new Set(['.git', 'node_modules', '.claude', 'test']);
// Of test/, a whole copy keeps what check.js reads besides the suite: test/measure, the kits a person runs, which speak
// with interface strings no other code names (scripts/string-use.js SPEAKERS). Without them the control fails on keys
// "used nowhere", whatever the path.
const KEEP_IN_TEST = new Set(['measure']);
const copied = (rel) => {
  const [top, next] = rel.split(path.sep);
  if (top !== 'test') return !SKIP.has(top);
  return next === undefined || KEEP_IN_TEST.has(next);
};

try {
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'scripts', 'test.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, NODE_OPTIONS: '', FORCE_COLOR: '0' };
  const node = (cwd, args) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 60_000 });
  const testsRan = (out) => { const m = /^(?:#|ℹ) tests (\d+)/m.exec(out); return m ? Number(m[1]) : null; };

  /** A copy of the checkout under tmp/<name>/ct with the stand-in suite; `whole`: everything check.js looks at, not just the launcher. */
  const place = (name, whole = false, extraTests = {}) => {
    const dest = path.join(tmp, name, 'ct');
    fs.mkdirSync(dest, { recursive: true });
    if (whole) fs.cpSync(root, dest, { recursive: true, filter: (src) => { const rel = path.relative(root, src); return rel === '' || copied(rel); } });
    else { fs.cpSync(path.join(root, 'scripts'), path.join(dest, 'scripts'), { recursive: true }); fs.copyFileSync(path.join(root, 'package.json'), path.join(dest, 'package.json')); }
    for (const [file, text] of Object.entries({ 'test/unit/sample.test.js': SAMPLE, 'test/e2e/sample.test.js': SAMPLE, ...extraTests })) {
      fs.mkdirSync(path.dirname(path.join(dest, file)), { recursive: true });
      fs.writeFileSync(path.join(dest, file), text);
    }
    return dest;
  };
  /** The launcher as `npm test` / `npm run e2e` call it. */
  const launch = (dir, suite) => { const r = node(dir, ['scripts/test.js', suite]); return { exit: r.status, ran: testsRan(r.stdout) ?? 0, tail: (r.stderr || r.stdout).trim().split('\n').at(-1) ?? '' }; };
  const green = (r) => r.exit === 0;
  const showRun = (r) => `${r.ran} test(s) ran, exit ${r.exit}`;

  // Does this Node read `--test` arguments as patterns? An absolute path through "[work]" tells.
  const probeDir = place('probe [work]');
  const probe = node(probeDir, ['--test', '--test-reporter=tap', path.join(probeDir, 'test', 'unit', 'sample.test.js')]);
  if (testsRan(probe.stdout) === 2) done('UNDECIDED', `node ${process.versions.node} takes \`--test\` arguments literally, so a path with brackets is harmless here — the finding needs Node 21 or later`);

  // Control: an ordinary path. Two tests run, on every tree.
  const plain = place('plain');
  for (const suite of ['unit', 'e2e']) {
    const r = launch(plain, suite);
    if (r.ran !== 2 || r.exit !== 0) done('UNDECIDED', `control (plain path, ${suite}): ${showRun(r)} — ${r.tail}`);
  }

  const wrong = [];
  const right = [];
  // The finding: "p [work]", for `npm test` and `npm run e2e` …
  const bracket = place('p [work]');
  const main = {};
  for (const suite of ['unit', 'e2e']) {
    const r = launch(bracket, suite);
    main[suite] = r;
    (r.ran === 2 && green(r) ? right : wrong).push(`"p [work]", ${suite}: ${showRun(r)}${r.ran === 0 && green(r) ? ' — success without a single test' : ''}`);
  }
  // … and for `npm run check`, on a whole copy.
  const checkOf = (dir) => {
    const r = node(dir, ['scripts/check.js']);
    const m = /unit tests\s+(\d+)\/(\d+) passing/.exec(r.stdout);
    return { exit: r.status, line: m ? `unit tests ${m[1]}/${m[2]} passing` : null, ran: m ? Number(m[2]) : null, passed: /all checks passed/.test(r.stdout), tail: r.stdout.trim().split('\n').slice(-3).join(' ⏎ ') };
  };
  const checkPlain = checkOf(place('whole', true));
  if (checkPlain.ran !== 2 || !checkPlain.passed || checkPlain.exit !== 0) done('UNDECIDED', `control (check.js in a plain path): ${checkPlain.line ?? 'no unit-test line'}, exit ${checkPlain.exit} — ${checkPlain.tail}`);
  const check = checkOf(place('w [work]', true));
  if (check.ran === null) done('UNDECIDED', `check.js in "w [work]" printed no unit-test line (exit ${check.exit}) — ${check.tail}`);
  const checkFalseGreen = check.ran === 0 && check.passed && check.exit === 0;
  (check.ran === 2 && check.passed && check.exit === 0 ? right : wrong).push(`"w [work]", check.js: ${check.line}${check.passed ? ', "all checks passed"' : ''}, exit ${check.exit}`);

  // Close variations: other characters a glob reads as syntax, in the checkout's path.
  for (const name of ['p {a,b} (x86)', 'star*dir', 'q?dir', 'neg[!a]', '[work]']) {
    let dir;
    try { dir = place(name); } catch (err) { right.push(`"${name}": not a directory name on this system (${err.code})`); continue; }
    const r = launch(dir, 'unit');
    (r.ran === 2 && green(r) ? right : wrong).push(`"${name}", unit: ${showRun(r)}${r.ran === 0 && green(r) ? ' — success without a single test' : ''}`);
  }
  // A run in which nothing ran must not be green, wherever the checkout is. Here the suite's only
  // test file sits in a directory of the repository itself that a glob cannot name (test/lone/[group]/).
  const lone = launch(place('lone', false, { 'test/lone/[group]/only.test.js': SAMPLE }), 'lone');
  (lone.ran === 2 || !green(lone) ? right : wrong).push(`a suite whose only file is test/lone/[group]/only.test.js: ${showRun(lone)}${lone.ran === 0 && green(lone) ? ' — success without a single test' : ''}`);
  // Reported, not counted: brackets inside the repository's own test tree (no such directory exists in the checkout).
  const nested = launch(place('nested', false, { 'test/unit/[group]/more.test.js': SAMPLE }), 'unit');
  const aside = nested.ran === 4 ? '' : ` (not counted: a test file under test/unit/[group]/ is ${nested.ran === 2 ? 'silently left out' : `handled as: ${showRun(nested)}`})`;

  const falseGreen = main.unit.ran === 0 && green(main.unit);
  if (falseGreen) done('OPEN', `on node ${process.versions.node}, in a checkout under "p [work]" the launcher runs nothing and reports success${checkFalseGreen ? ', and check.js prints "unit tests 0/0 passing … all checks passed"' : ''} — ${wrong.join(' | ')}`);
  if (wrong.length) done('PARTIAL', `still wrong — ${wrong.join(' | ')}${aside}`);
  done('FIXED', `on node ${process.versions.node} the tests run from every such path, and a run of nothing is red — ${right.join(' | ')}${aside}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
