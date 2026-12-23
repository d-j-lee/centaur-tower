// The speed comparison of two trees (test/measure/compare-trees.mjs): what it takes, what it calls noise, when it says
// no, and that a run leaves nothing behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { State } from '../../src/store/state.js';
import { parseArgs, ROWS, GROUPS, FULL, MEMORY_MB, median, noiseOf, verdictOf, tableOf, exitCodeOf, reasonOf, main } from '../measure/compare-trees.mjs';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const row = (id) => ROWS.find((r) => r.id === id);
/** The sizes of a run that only shows whether every row is measured. */
const SMALL = { sessions: 4, turns: 1, heavyTurns: 1, long: 2, longTurns: 24, agents: 5, spawns: 1, turnsOfArms: 1, rounds: 1, scans: 1, overviews: 1, opens: 1, looks: 1, draws: 1, rebuilds: 1 };
/** main() with what it would print kept. */
async function ran(argv, size) {
  const said = { log: [], err: [] };
  const code = await main(argv, { log: (s) => said.log.push(s), err: (s) => said.err.push(s) }, size);
  return { code, log: said.log.join('\n'), err: said.err.join('\n') };
}

test('the rows and their limits are the design\'s: nothing for a hook and the status line, 5% for the fleet, 10% for a look, 8.6 MB to be asked about', () => {
  assert.deepEqual(ROWS.map((r) => [r.id, r.group, r.limit]), [
    ['hook', 'hook', 0], ['ask', 'ask', 0], ['status', 'status', 0], ['scan', 'index', 5], ['overview', 'index', 5],
    ['open', 'open', 10], ['watch', 'watch', 10], ['cockpit', 'cockpit', 10], ['agents', 'agents', 10], ['memory', 'memory', null],
  ]);
  assert.deepEqual(GROUPS, ['hook', 'ask', 'status', 'index', 'open', 'watch', 'cockpit', 'agents', 'memory']);
  assert.equal(MEMORY_MB, 8.6);
  assert.deepEqual([FULL.sessions, FULL.agents, FULL.spawns], [1000, 1000, 40]);
});

test('both folders are asked for; a group is one of its own; anything else is refused before anything runs', () => {
  const ok = parseArgs(['--base', 'old', '--head', 'new']);
  assert.deepEqual(ok, { base: 'old', head: 'new', only: GROUPS, times: 1, posix: false, json: false, keep: false, help: false, problem: null });
  assert.deepEqual(parseArgs(['--head', 'new', '--base', 'old', '--only', 'index,hook', '--times', '3', '--posix', '--json', '--keep']),
    { base: 'old', head: 'new', only: ['hook', 'index'], times: 3, posix: true, json: true, keep: true, help: false, problem: null });
  assert.equal(parseArgs(['--help']).help, true);
  const problem = (...argv) => parseArgs(argv).problem;
  assert.equal(problem(), '--base takes the folder of a centaur-tower');
  assert.equal(problem('--base', 'old'), '--head takes the folder of a centaur-tower');
  assert.equal(problem('--base', '--head', 'new'), '--base takes the folder of a centaur-tower');
  assert.equal(problem('--base', 'a', '--head', 'b', '--only', 'hook,scan'), '--only takes hook, ask, status, index, open, watch, cockpit, agents, memory, not "scan"');
  assert.equal(problem('--base', 'a', '--head', 'b', '--only'), '--only takes hook, ask, status, index, open, watch, cockpit, agents, memory');
  for (const n of ['0', '21', '1.5', 'x']) assert.equal(problem('--base', 'a', '--head', 'b', '--times', n), '--times takes a whole number from 1 to 20', n);
  assert.equal(problem('--base', 'a', '--head', 'b', '--runs', '3'), 'unknown argument "--runs"');
});

test('the median is the middle one, or the mean of the two in the middle; nothing measured has none', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([5, NaN, 7]), 6);
  assert.equal(median([]), null);
});

test('the noise band is the largest difference between the old tree and itself, round by round', () => {
  assert.equal(noiseOf([100, 100, 100], [102, 80, 100]), 25);   // 100 against 80, over the smaller
  assert.equal(noiseOf([50], [50]), 0);
  assert.equal(noiseOf([100, 100], [101]), 1, 'a round only one of them has is not compared');
  assert.equal(noiseOf([], []), null);
});

test('a row misses only past its limit and the noise together', () => {
  const [a, b] = [[100, 100, 100], [102, 100, 100]];            // noise 2%
  const said = (id, head, x = a, y = b) => verdictOf(row(id), { a: x, b: y, head }).verdict;
  assert.deepEqual([said('hook', [102, 102, 102]), said('hook', [102.1, 102.1, 102.1])], ['pass', 'miss']);
  assert.deepEqual([said('scan', [107, 107, 107]), said('scan', [107.1, 107.1, 107.1])], ['pass', 'miss']);
  assert.deepEqual([said('open', [112, 112, 112]), said('open', [112.1, 112.1, 112.1])], ['pass', 'miss']);
  assert.equal(said('hook', [60, 60, 60]), 'pass', 'faster is no miss');
  const r = verdictOf(row('scan'), { a, b, head: [104, 90, 200] });
  assert.deepEqual([r.id, r.base, r.head, r.change, r.noise], ['scan', 100, 104, 4, 2]);
});

test('a row whose noise is past 5% is not passed on it: it is measured again — unless it is past even that', () => {
  const [a, b] = [[100, 100, 100], [106, 100, 100]];            // noise 6%
  const said = (head) => verdictOf(row('scan'), { a, b, head }).verdict;
  assert.equal(said([100, 100, 100]), 'noisy');
  assert.equal(said([111, 111, 111]), 'noisy');
  assert.equal(said([111.1, 111.1, 111.1]), 'miss');
  assert.equal(verdictOf(row('scan'), { a, b: [105, 100, 100], head: [100] }).verdict, 'pass', '5% itself is not past it');
});

test('memory is told in megabytes, and more than 8.6 is a question for the owner, not a pass', () => {
  const of = (head) => { const r = verdictOf(row('memory'), { a: [60], b: [60], head: [head] }); return [r.change.toFixed(1), r.verdict]; };
  assert.deepEqual([of(60), of(68.5), of(68.7), of(50)], [['0.0', 'pass'], ['8.5', 'pass'], ['8.7', 'ask'], ['-10.0', 'pass']]);
});

test('what was not measured does not pass', () => {
  assert.equal(verdictOf(row('hook'), { a: [1], b: [1], head: [] }).verdict, 'missing');
  assert.equal(verdictOf(row('hook'), { a: [], b: [], head: [1] }).verdict, 'missing');
});

test('the table says each row\'s limit, noise and verdict; only a run whose every row passed ends 0', () => {
  const pass = verdictOf(row('hook'), { a: [40], b: [40.4], head: [40] });
  const miss = verdictOf(row('scan'), { a: [1000], b: [1000], head: [1100] });
  const ask = verdictOf(row('memory'), { a: [60], b: [60], head: [70] });
  const noisy = verdictOf(row('watch'), { a: [6], b: [9], head: [6] });
  const lines = tableOf([pass, miss, ask, noisy]).split('\n');
  assert.deepEqual(lines, [
    '| what | base | head | change | limit | noise | |',
    '|---|---|---|---|---|---|---|',
    '| hook, no tower (PreToolUse, Bash) | 40.2 ms | 40.0 ms | -0.5% | +0% | 1.0% | pass |',
    '| first scan, 1,000 sessions | 1000 ms | 1100 ms | +10.0% | +5% | 0.0% | MISS |',
    '| memory after reading 1,000 sessions | 60.0 MB | 70.0 MB | +10.0 MB | 8.6 MB | 0.0% | over 8.6 MB: explain it and ask the owner |',
    '| one watch look | 7.5 ms | 6.0 ms | -20.0% | +10% | 50.0% | measure again with --times |',
  ]);
  assert.deepEqual([exitCodeOf([pass]), exitCodeOf([pass, miss]), exitCodeOf([ask]), exitCodeOf([noisy]), exitCodeOf([])], [0, 1, 1, 1, 1]);
});

test('--help names every group and ends 0; wrong arguments, and a folder that is no centaur-tower, end 2 and say which', async () => {
  assert.deepEqual(await ran(['--base', repo]), { code: 2, log: '', err: 'compare-trees: --head takes the folder of a centaur-tower (see --help)' });
  const help = await ran(['--help']);
  assert.equal(help.code, 0);
  for (const group of GROUPS) assert.match(help.log, new RegExp(`\\b${group}\\b`));
  const empty = tmpDir('centaur-no-tree-');
  assert.deepEqual(await ran(['--base', repo, '--head', empty]), { code: 2, log: '', err: 'compare-trees: --head: not a centaur-tower folder (it has no .claude-plugin/marketplace.json or bin/centaur.js)' });
});

test('a folder that lacks a part of a centaur-tower is a wrong folder too: 2, and nothing is made for it', async (t) => {
  const partial = (...without) => {
    const root = tmpDir('centaur-partial-');
    for (const name of ['.claude-plugin', 'bin', 'hooks', 'package.json']) if (!without.includes(name)) fs.cpSync(path.join(repo, name), path.join(root, name), { recursive: true });
    for (const name of ['src', 'web']) if (!without.includes(name)) fs.mkdirSync(path.join(root, name));
    return root;
  };
  const wrong = ['src', 'web', 'hooks', 'package.json'].map((name) => [name, ['--base', repo, '--head', partial(name)]]);
  const both = ['--base', partial('src', 'web'), '--head', repo];
  const made = t.mock.method(fs, 'mkdtempSync');
  for (const [name, argv] of wrong) assert.deepEqual(await ran(argv), { code: 2, log: '', err: `compare-trees: --head: not a centaur-tower folder (it has no ${name})` });
  assert.deepEqual(await ran(both), { code: 2, log: '', err: 'compare-trees: --base: not a centaur-tower folder (it has no src or web)' });
  assert.equal(made.mock.callCount(), 0);
});

test('a program that failed is quoted from the line that names its error, not from what Node puts before it or from the end of a long stack', () => {
  const stack = Array.from({ length: 10 }, (_, i) => `    at step${i} (file:///${'deep/'.repeat(20)}x.js:${i}:1)`);
  const uncaught = (error) => ['(node:1) ExperimentalWarning: something is new', 'file:///x.js:12', '    throw it;', '    ^', '', error, ...stack, '', 'Node.js v22.23.5', ''];
  for (const error of ['Error: planted', 'TypeError [ERR_PLANTED]: planted', 'DOMException [TimeoutError]: planted', 'FATAL ERROR: planted']) {
    for (const end of ['\n', '\r\n']) assert.equal(reasonOf(uncaught(error).join(end)), [error, stack[0], stack[1]].join('\n'), error);
  }
  assert.equal(reasonOf(`Error: planted ${'x'.repeat(900)}\n${stack.join('\n')}`), `Error: planted ${'x'.repeat(585)}`, 'a long line keeps its beginning');
  assert.equal(reasonOf(['Error: one that was caught', stack[0], ...uncaught('Error: planted')].join('\n')).split('\n')[0], 'Error: planted', 'the last one is what ended it');
  assert.deepEqual([reasonOf('centaur: planted\n'), reasonOf(`${'x'.repeat(900)} planted\n`), reasonOf('')], ['centaur: planted', `${'x'.repeat(592)} planted`, ''], 'without such a line, the end');
});

test('a small run of every group on this tree measures every row, and leaves nothing in the temp folder', { timeout: 120_000 }, async () => {
  const temp = tmpDir('centaur-compare-test-');
  const before = process.env.TMPDIR; const was = [process.env.TEMP, process.env.TMP];
  Object.assign(process.env, { TMPDIR: temp, TEMP: temp, TMP: temp });
  try {
    const { log, err } = await ran(['--base', repo, '--head', repo, '--json'], SMALL);
    const said = JSON.parse(log);
    assert.equal(said.posix, false, 'which kind of path was planted');
    assert.deepEqual(said.results.map((r) => r.id), ROWS.map((r) => r.id), err);
    for (const r of said.results) assert.ok(r.verdict !== 'missing' && r.base > 0 && r.head > 0, `${r.id}: ${JSON.stringify(r)}`);
    assert.ok(!log.includes(temp) && !log.includes(repo), 'no path in what is printed');
    assert.deepEqual(fs.readdirSync(temp), []);
  } finally {
    for (const [k, v] of [['TMPDIR', before], ['TEMP', was[0]], ['TMP', was[1]]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

/** Runs with the temp folder in `temp`. */
async function inTemp(temp, run) {
  const names = ['TMPDIR', 'TEMP', 'TMP'];
  const was = names.map((k) => process.env[k]);
  for (const k of names) process.env[k] = temp;
  try { return await run(); } finally { names.forEach((k, i) => { if (was[i] === undefined) delete process.env[k]; else process.env[k] = was[i]; }); }
}

test('the made-up sessions work on a Windows drive, and with --posix under /work: their folders and every file they name', { timeout: 120_000 }, async () => {
  for (const [more, inside, encoded] of [[[], /^C:\\work\\p\d+(\\src\\[\w-]+\.js)?$/, /^C--work-p\d+$/], [['--posix'], /^\/work\/p\d+(\/src\/[\w-]+\.js)?$/, /^-work-p\d+$/]]) {
    const temp = tmpDir('centaur-compare-paths-');
    const { log, err } = await inTemp(temp, () => ran(['--base', repo, '--head', repo, '--only', 'index,open,agents,memory', '--keep', ...more], SMALL));
    assert.doesNotMatch(log, /not measured/, err);
    assert.equal(/--posix/.test(log), more.length > 0, 'the report says it');
    const seen = { folders: new Set(), places: new Set() };
    for (const file of fs.readdirSync(temp, { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl') && f.includes(`${path.sep}projects${path.sep}`))) {
      const parts = file.split(path.sep);
      seen.folders.add(parts[parts.indexOf('projects') + 1]);
      const text = fs.readFileSync(path.join(temp, file), 'utf8');
      for (const [, , said] of text.matchAll(/"(cwd|file_path)":("(?:[^"\\]|\\.)*")/g)) seen.places.add(JSON.parse(said));
    }
    // Two groups of one session or more in each of these folders, a file read, and a file changed.
    assert.ok(seen.folders.size >= 4 && seen.places.size > 8, `${[...seen.folders]} ${seen.places.size}`);
    for (const folder of seen.folders) assert.match(folder, encoded);
    for (const place of seen.places) assert.match(place, inside);
  }
});

test('the subagents of the agents row change files too, as many as they read, and an index counts each of them; --json says the kind of path', { timeout: 120_000 }, async () => {
  const temp = tmpDir('centaur-compare-agents-');
  const { log, err } = await inTemp(temp, () => ran(['--base', repo, '--head', repo, '--only', 'agents', '--keep', '--json', '--posix'], SMALL));
  assert.equal(JSON.parse(log).posix, true, err);
  const [run] = fs.readdirSync(temp);
  const root = path.join(temp, run, 'agents-0', 'claude');
  const files = fs.readdirSync(root, { recursive: true }).map(String).filter((f) => f.includes(`${path.sep}subagents${path.sep}`) && f.endsWith('.jsonl'));
  assert.equal(files.length, SMALL.agents);
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const named = (tool) => [...text.matchAll(/"name":"(\w+)"/g)].filter(([, name]) => name === tool).length;
    assert.deepEqual([named('Read'), named('Edit')], [2, 2], file);
  }
  const state = new State(path.join(temp, 'state'));
  const index = new Index({ roots: [root], state, desk: new Desk({ state, readOnly: true }) });
  await index.scan();
  assert.equal(index.overview().sessions[0].counts.files, 2 * SMALL.agents);
});

/** A copy of this tree in which each [file, text, more] has `more` right after the one place that says `text`. */
function planted(...edits) {
  const root = tmpDir('centaur-planted-');
  for (const name of ['.claude-plugin', 'bin', 'hooks', 'src', 'web', 'package.json']) fs.cpSync(path.join(repo, name), path.join(root, name), { recursive: true });
  for (const [file, text, more] of edits) {
    const parts = fs.readFileSync(path.join(root, file), 'utf8').split(text);
    assert.equal(parts.length, 2, `${file} says once: ${text}`);
    fs.writeFileSync(path.join(root, file), parts.join(text + more));
  }
  return root;
}
/** A small run of those groups: no row of them is measured, and the reason said for each group is the one given. */
async function notMeasured(trees, reasons) {
  const groups = Object.keys(reasons);
  const { code, log, err } = await ran(['--base', trees.base ?? repo, '--head', trees.head ?? repo, '--only', groups.join(','), '--json'], SMALL);
  const verdicts = JSON.parse(log).results.map((r) => [r.id, r.verdict]);
  assert.deepEqual(verdicts, ROWS.filter((r) => groups.includes(r.group)).map((r) => [r.id, 'missing']), err);
  assert.equal(code, 1);
  for (const [group, why] of Object.entries(reasons)) assert.match(err.split('\n').find((l) => l.startsWith(`compare-trees: ${group} was not measured: `)) ?? err, why);
}
const BROKEN = " throw new Error('planted');";
const DETAIL = ['src/store/index.js', 'async detail(id, agentId = null) {'];

test('a tree that fails without ending badly is fast, and is not measured: each row says which tree, and why', { timeout: 120_000 }, async () => {
  const head = planted(
    ['src/store/state.js', '  appendEvent(sessionId, event) {', BROKEN],
    ['src/cli/statusline.js', 'write = true, face = null }) {', BROKEN],
    ['src/store/index.js', '  async refreshEntry(e, { hot = false } = {}) {', BROKEN],
    [...DETAIL, ' return null;'],
  );
  await notMeasured({ head }, {
    hook: /the hook of --head left no line of its session/, status: /the status line of --head .*planted/,
    index: /--head could not read a session: planted/, open: /--head gave no detail of the session that moved/,
    agents: /--head could not read a session: planted/, memory: /--head could not read a session: planted/,
  });
  const base = planted(['src/cli/statusline.js', 'write = true, face = null }) {', BROKEN], ['src/core/session.js', '    apply(s, normalize(raw, line, s.mask));', BROKEN]);
  await notMeasured({ base }, { status: /the status line of --base .*planted/, index: /--base lost \d+ records/ });
  const alone = planted(['src/store/index.js', 'function agentFiles(dir, settled = () => false) {', ' return [];']);
  await notMeasured({ head: alone }, { agents: /--head read 0 subagents of 5/ });
});

test('the reason a probe failed begins with the line that names its error', { timeout: 120_000 }, async () => {
  // Node puts the line of the import and a mark under it before the error of a name a module does not export.
  await notMeasured({ head: planted(['src/store/index.js', "import fs from 'node:fs';", "\nimport { planted } from './state.js';"]) }, { index: /: it ended with 1: SyntaxError: .*'planted'/ });
  await notMeasured({ head: planted([...DETAIL, ` throw new Error('planted ${'x'.repeat(600)}');`]) }, { open: /: it ended with 1: Error: planted x/ });
});

test('the commit told of a tree is the one it was copied at, not where its folder has moved to since', { timeout: 120_000 }, async () => {
  const head = planted();
  fs.mkdirSync(path.join(head, '.git'));
  const at = (c) => fs.writeFileSync(path.join(head, '.git', 'HEAD'), `${c.repeat(40)}\n`);
  at('a');
  const log = [];
  // The first word on stderr is that the group is measured: only then the folder moves on.
  const io = { log: (s) => log.push(s), err: () => at('b') };
  assert.notEqual(await main(['--base', repo, '--head', head, '--only', 'status', '--json'], io, SMALL), 2);
  assert.equal(fs.readFileSync(path.join(head, '.git', 'HEAD'), 'utf8')[0], 'b');
  assert.equal(JSON.parse(log.join('\n')).head.commit, 'a'.repeat(7));
});

test('a watch and a cockpit that go on after a look that failed are not measured', { timeout: 120_000 }, async () => {
  // Each has read its two sessions when the third call fails: that one is timed.
  const third = (n) => ` globalThis.${n} = (globalThis.${n} ?? 0) + 1; if (globalThis.${n} > 2)${BROKEN}`;
  const unread = /--head gave no detail of the session that moved/;
  await notMeasured({ head: planted([...DETAIL, third('details')]) }, { watch: /--head said .*planted/, cockpit: unread });
  const told = planted(['src/core/feed.js', "export function observe(mem, view, { depth = 'phase', checks = 'proof', extraRules = [] } = {}) {", third('told')]);
  await notMeasured({ head: told }, { watch: /--head said .*planted/, cockpit: /--head said .*planted/ });
  const rows = planted(['src/store/index.js', '  row(e) {\n    try {', BROKEN]);
  await notMeasured({ head: rows }, { watch: /--head could not read a session: planted/, cockpit: unread });
});

test('a look is timed with its own drawing, not with that of the tree before it', { timeout: 120_000 }, async () => {
  const head = planted(['src/cli/tty/screen.js', '  function mainFrame() {', ' for (const t = performance.now(); performance.now() - t < 100;) {}']);
  const { log, err } = await ran(['--base', repo, '--head', head, '--only', 'watch,cockpit', '--json'], SMALL);
  for (const r of JSON.parse(log).results) assert.ok(r.head >= 100, `${r.id}: ${JSON.stringify(r)} ${err}`);
});

test('a hook that asks no tower, or gets no answer from it, is not measured as one that asks', { timeout: 120_000 }, async () => {
  const context = ['src/server/routes/desk.js', '      const id = body.sessionId;'];
  await notMeasured({ head: planted(['src/store/state.js', '  towerAlive(now = this.clock()) {', " if (process.argv.includes('hook')) return null;"]) }, { ask: /the hook of --head asked no tower/ });
  await notMeasured({ head: planted([...context, BROKEN]) }, { ask: /the tower of --head answered its hook with 500/ });
  await notMeasured({ head: planted([...context, " ctx.state.writeHome('tower-unanswered', { at: Date.now(), cause: 'control' });"]) }, { ask: /hooks of --head gave up on their tower/ });
});
