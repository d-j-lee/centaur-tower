// The counts of how far a person's sessions really meet (test/measure/count-relations.mjs): that a history whose answer
// is known is counted right, what each of the script's own rules takes and leaves, and that it reads without writing and
// prints nothing but numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, growth, tmpDir } from '../helpers.js';
import { PLANTED, PRIVATE, SECRET, plantRelations } from '../fixtures/relations.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { CALL_OUTCOMES, UNSEEN_WHY } from '../../src/core/outcome.js';
import { Index } from '../../src/store/index.js';
import { State } from '../../src/store/state.js';
import { TABLE, countIn, main, overtakenPasses, pairsWithin, parseArgs, reduceSession, samePrNumbers, stopGroups, tally } from '../measure/count-relations.mjs';

const NOW = Date.parse('2026-11-30T09:00:00.000Z');
const MIN = 60_000;

/** An environment of the test's own, with nothing in it: no run falls back to the folders of the person who runs the tests. */
const NOWHERE = tmpDir('centaur-nowhere-');
const env = { CLAUDE_CONFIG_DIR: path.join(NOWHERE, 'claude'), CENTAUR_HOME: path.join(NOWHERE, 'home') };
/** main() with what it would print kept. */
async function ran(argv, planted) {
  const said = { log: [], err: [] };
  const code = await main(argv, { log: (s) => said.log.push(s), err: (s) => said.err.push(s), env, now: () => NOW }, planted);
  return { code, log: said.log.join('\n'), err: said.err.join('\n') };
}
const argsOf = (p) => [...p.roots.flatMap((root) => ['--root', root]), '--home', p.home];
const numberAt = (text, label) => Number(text.split('\n').find((line) => line.trim().startsWith(label))?.match(/(\d+)$/)?.[1] ?? NaN);

/** Every file below the folders, with its size and its time. */
const listed = (...dirs) => dirs.flatMap((dir) => fs.readdirSync(dir, { recursive: true }).sort().map((name) => {
  const st = fs.statSync(path.join(dir, name));
  return `${dir} ${name} ${st.size} ${st.mtimeMs}`;
}));

/** A session as reduceSession leaves one, with times in minutes: `at` its changes of `file`, in its folder, each at a time or somewhere from one to another. */
let ord = 0;
const met = ({ folder = '/w/a', file = '/w/a/x.js', at = [], pass = [], fail = [], here = true, ...rest } = {}) => {
  ord += 1;
  const runs = [...pass.map((t) => ({ t: t * MIN, pass: true })), ...fail.map((t) => ({ t: t * MIN, pass: false }))].sort((a, b) => a.t - b.t);
  return { ord, account: 'one', folder, agents: 0, changes: at.map((t) => { const [first, last] = [t].flat(); return { from: first * MIN, t: (last ?? first) * MIN, file, here }; }), runs, stop: null, prs: [], decisions: [], ...rest };
};

test('a planted history is counted exactly', async () => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  const got = await countIn({ roots: p.roots, home: p.home, days: 30, now: () => NOW });
  const c = tally(got, { accounts: 2, days: 30, peakMB: 0 });
  const { accounts, days, sessions, subagents, unread } = c.read;
  assert.deepEqual({ accounts, days, sessions, subagents, unread }, PLANTED.read);
  assert.deepEqual(c.folder, PLANTED.folder);
  assert.deepEqual(c.file, PLANTED.file);
  assert.deepEqual(c.overtaken, PLANTED.overtaken);
  assert.deepEqual(c.stops, PLANTED.stops);
  assert.deepEqual(c.prs, PLANTED.prs);
  assert.equal(c.recorded, PLANTED.recorded);
  assert.deepEqual(c.approvals, PLANTED.approvals);
  assert.deepEqual(c.directives, PLANTED.directives);
  assert.equal(new Set(got.sessions.map((s) => s.account)).size, 2);
});

test('nothing it read can be found in what it prints: table, --json and errors', async (t) => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  const table = await ran(argsOf(p));
  assert.equal(table.code, 0);
  const withSlash = table.log.split('\n').filter((line) => line.includes('/'));
  assert.equal(withSlash.length, 1, withSlash.join('\n'));
  assert.match(withSlash[0], /^centaur\.count-relations\/1 · /);
  assert.equal(table.log.split('\n')[0], '----- paste from here -----');
  assert.equal(table.log.split('\n')[1], withSlash[0]);
  assert.equal(table.log.split('\n').at(-1), '----- to here -----');
  assert.equal(numberAt(table.log, 'sessions read'), 9);
  assert.equal(numberAt(table.log, 'files not read'), 0);
  assert.ok(table.log.includes('A shell command that changes files\n  counts only if it ran in that folder.'), table.log);

  const json = await ran([...argsOf(p), '--json']);
  assert.equal(json.code, 0);
  const said = JSON.parse(json.log);
  assert.deepEqual([said.read.sessions, said.file, said.approvals], [9, PLANTED.file, PLANTED.approvals]);
  const texts = [];
  const walk = (v, at) => { if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`); else if (typeof v !== 'number') texts.push(at); };
  walk(said, '');
  assert.deepEqual(texts, ['.kit', '.version']);

  const { open } = fs.promises;
  t.mock.method(fs.promises, 'open', async (file, ...rest) => {
    if (String(file).includes('r60000')) throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: 'EACCES' });
    return open(file, ...rest);
  });
  const torn = await ran(argsOf(p));
  assert.equal(torn.code, 1);
  assert.deepEqual([numberAt(torn.log, 'files not read'), numberAt(torn.log, 'sessions read')], [1, 8]);

  for (const out of [table, json, torn]) assert.ok(!`${out.log}\n${out.err}`.includes(SECRET), `${out.log}\n${out.err}`);
});

test('it writes nothing where it reads, opens no settings and no login, and --demo leaves nothing behind', async (t) => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  // A directive the state folder does not call delivered though the transcript shows it: a desk that may write puts that right.
  new State(p.home, () => NOW).write(`r90000-${SECRET}`, 'directives', [{ id: `d-${SECRET}`, sessionId: `r90000-${SECRET}`, text: SECRET, when: 'wake', status: 'woken', queuedAt: NOW - 20 * MIN }]);
  const before = listed(...p.roots, p.home);
  // A folder in the place of a settings file fails whoever opens it, but a reader may swallow that: so what is asked for is noted.
  const opened = [];
  for (const [on, name] of [[fs, 'openSync'], [fs, 'readFileSync'], [fs, 'statSync'], [fs, 'lstatSync'], [fs, 'existsSync'], [fs, 'createReadStream'], [fs.promises, 'open'], [fs.promises, 'readFile'], [fs.promises, 'stat']]) {
    const real = on[name];
    t.mock.method(on, name, function (file, ...rest) { opened.push(String(file)); return real.call(this, file, ...rest); });
  }
  assert.equal((await ran(argsOf(p))).code, 0);
  assert.ok(opened.some((file) => file.endsWith('.jsonl')), 'the readers are noted');
  assert.deepEqual(opened.filter((file) => PRIVATE.includes(path.basename(file))), []);
  assert.deepEqual(listed(...p.roots, p.home), before);

  // The demo makes its folder in the temp folder, and only there.
  const temp = tmpDir('centaur-temp-');
  const kept = Object.fromEntries(['TMPDIR', 'TEMP', 'TMP'].map((name) => [name, process.env[name]]));
  t.after(() => { for (const [name, value] of Object.entries(kept)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  for (const name of Object.keys(kept)) process.env[name] = temp;
  opened.length = 0;
  assert.equal((await ran(['--demo'])).code, 0);
  assert.ok(opened.some((file) => file.startsWith(path.join(temp, 'centaur-count-'))), 'the demo was in the temp folder');
  assert.deepEqual(fs.readdirSync(temp), []);
});

test('a state folder that is not there is not made: the approvals are none', async () => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  const home = path.join(tmpDir('centaur-count-'), 'none');
  const out = await ran([...p.roots.flatMap((root) => ['--root', root]), '--home', home, '--json']);
  assert.equal(out.code, 0);
  const said = JSON.parse(out.log);
  assert.deepEqual([said.recorded, said.approvals.counted, said.read.sessions], [0, 0, 9]);
  assert.equal(fs.existsSync(home), false);
});

test('what is there and does not read is a file not read, and so is a config folder without transcripts', async () => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  const unread = async (argv) => { const out = await ran(argv); return [out.code, numberAt(out.log, 'files not read'), numberAt(out.log, 'sessions read')]; };
  // A line nothing can be made of is a record, not a file: a transcript still being written ends in one.
  assert.equal(numberAt((await ran(argsOf(p))).log, 'records not understood'), 0);
  fs.appendFileSync(p.old, '{"type":"user","mess\n');
  assert.equal(numberAt((await ran(argsOf(p))).log, 'records not understood'), 1);
  fs.utimesSync(p.old, 0, 0);
  const none = tmpDir('centaur-count-');
  assert.deepEqual(await unread([...argsOf(p), '--root', none]), [1, 1, 9]);
  const journal = path.join(p.home, 'approvals.jsonl');
  fs.rmSync(journal);
  fs.mkdirSync(journal);
  assert.deepEqual(await unread(argsOf(p)), [1, 1, 9]);
  const state = new State(p.home, () => NOW);
  state.write(`r90000-${SECRET}`, 'directives', []);
  fs.writeFileSync(path.join(state.sessionDir(`r90000-${SECRET}`), 'directives.json'), '[{"id":');
  assert.deepEqual(await unread(argsOf(p)), [1, 2, 9]);
});

test('a project folder that cannot be listed is told as not read, and its sessions are not counted', async (t) => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  const projects = path.join(p.roots[0], 'projects');
  const shut = fs.readdirSync(projects).map((name) => path.join(projects, name)).find((dir) => fs.readdirSync(dir).some((name) => name.startsWith('r70000')));
  const { readdirSync } = fs;
  t.mock.method(fs, 'readdirSync', (dir, ...rest) => {
    if (String(dir) === shut) throw Object.assign(new Error(`EACCES: permission denied, scandir '${dir}'`), { code: 'EACCES' });
    return readdirSync(dir, ...rest);
  });
  const out = await ran(argsOf(p));
  assert.deepEqual([out.code, numberAt(out.log, 'files not read'), numberAt(out.log, 'sessions read')], [1, 1, 8]);
  assert.ok(!`${out.log}\n${out.err}`.includes(SECRET), out.err);
});

test('a folder of subagents that cannot be listed is told as not read, a workflow run\'s too; a session without one is not', async (t) => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  const projects = path.join(p.roots[0], 'projects');
  const project = fs.readdirSync(projects).map((name) => path.join(projects, name)).find((dir) => fs.readdirSync(dir).some((name) => name.startsWith('r70000')));
  const id = fs.readdirSync(project).find((name) => name.startsWith('r70000')).slice(0, -6);
  const run = path.join(project, id, 'subagents', 'workflows', 'wf_1');
  fs.mkdirSync(run, { recursive: true });
  assert.equal(numberAt((await ran(argsOf(p))).log, 'files not read'), 0);
  const { readdirSync } = fs;
  let shut = null;
  t.mock.method(fs, 'readdirSync', (dir, ...rest) => {
    if (String(dir) === shut) throw Object.assign(new Error(`EACCES: permission denied, scandir '${dir}'`), { code: 'EACCES' });
    return readdirSync(dir, ...rest);
  });
  for (shut of [path.join(project, id, 'subagents'), path.dirname(run), run]) {
    const out = await ran(argsOf(p));
    assert.deepEqual([out.code, numberAt(out.log, 'files not read')], [1, 1], path.relative(project, shut));
  }
});

test('one config folder given twice, in two spellings, is one account; wrong arguments end 2 before anything is read', async (t) => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  const twice = await ran(['--root', p.roots[0], '--root', `${p.roots[0]}/`, '--home', p.home, '--json']);
  assert.deepEqual([twice.code, JSON.parse(twice.log).read.accounts, JSON.parse(twice.log).read.sessions], [0, 1, 8]);

  const listedDirs = [];
  const { readdirSync } = fs;
  t.mock.method(fs, 'readdirSync', (dir, ...rest) => { listedDirs.push(String(dir)); return readdirSync(dir, ...rest); });
  for (const [argv, given] of [
    [['--days', '0'], '0'], [['--days', '3651'], '3651'], [['--days', '1.5'], '1.5'], [['--days'], null], [['--root'], null], [['--root', '--json'], '--json'], [['--home'], null], [['--wat'], '--wat'],
    [['--demo', '--root', p.roots[0]], p.roots[0]], [[p.roots[0]], p.roots[0]],
  ]) {
    const out = await ran(argv);
    assert.deepEqual([out.code, out.log], [2, ''], argv.join(' '));
    assert.match(out.err, /^count-relations: [^\n]+$/, argv.join(' '));
    if (given !== null) assert.ok(!out.err.split(/[\s,;:()]+/).includes(given), out.err);
  }
  assert.deepEqual(listedDirs, []);
  assert.deepEqual(parseArgs([]), { mode: 'count', roots: [], home: null, days: 30, json: false, problem: null });
  assert.equal(parseArgs(['--days', '3650']).days, 3650);
});

test('--help says who runs it, that it only reads and what it opens, and whose the rules are', async () => {
  const out = await ran(['--help']);
  assert.equal(out.code, 0);
  assert.match(out.log, /^Counts how far/);
  for (const said of [/^A person runs it/m, /^It only reads/m, /this script's own/, /--demo/]) assert.match(out.log, said);
  // What the product's reader opens beside what is counted: a person is told of it before they run this on their own.
  for (const opened of ['sessions/<pid>.json', 'task lists', 'what its hooks\nnoted', 'north stars', 'marks of what was seen', 'memos', 'prompt pool']) assert.ok(out.log.includes(opened), opened);
});

test('at no time are more than eight sessions held by one index', async () => {
  const root = tmpDir('centaur-count-');
  writeTree(root, Array.from({ length: 20 }, (_, i) => fake({ start: NOW - 60 * MIN }).prompt(`${i}`).tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('done')));
  const held = [];
  const got = await countIn({ roots: [root], home: path.join(root, 'none'), days: 30, now: () => NOW, onIndex: (index) => held.push(index) });
  const opened = held.map((index) => [...index.entries.values()].filter((e) => !e.stub).length);
  assert.deepEqual(opened.sort((a, b) => a - b), [4, 8, 8]);
  assert.equal(got.sessions.length, 20);
});

test('how far it is comes in numbers alone, once in fifty sessions', async () => {
  const root = tmpDir('centaur-count-');
  writeTree(root, Array.from({ length: 51 }, (_, i) => fake({ start: NOW - MIN, cwd: `/work/${SECRET}/${i}` }).prompt(SECRET).end('done')));
  const out = await ran(['--root', root, '--home', path.join(root, 'none')]);
  assert.deepEqual([out.code, out.err], [0, 'count-relations: 50 of 51 sessions']);
});

test('an approved call a live session still waits for is open, not lost', async () => {
  const root = tmpDir('centaur-count-');
  const home = path.join(root, 'home');
  const command = 'git push --force origin main';
  const f = fake({ start: NOW - 5_000 }).prompt('push').pending('Bash', { command }).live('busy');
  writeTree(root, [f], { pid: process.pid - 1 });
  new State(home, () => NOW).appendLog('approvals', { id: 'ap-1', sessionId: f.id, tool: 'Bash', command, rule: 'force-push', toolUseId: f.openedLast, requestedAt: NOW - 2_000, decision: 'allow', decidedAt: NOW - 1_000 });
  const { approvals } = tally(await countIn({ roots: [root], home, days: 30, now: () => NOW }), { accounts: 1, days: 30, peakMB: 0 });
  assert.deepEqual([approvals.counted, approvals.open, approvals.unseen], [1, 1, 0]);
});

test('two sessions are a pair when one change of each is at most an hour apart, however many changes each made', () => {
  const pairs = (...sessions) => [pairsWithin(sessions, 'folder').pairs, pairsWithin(sessions, 'file').pairs];
  assert.deepEqual(pairs(met({ at: [0, 50, 100] }), met({ at: [160] })), [1, 1]);
  assert.deepEqual(pairs(met({ at: [0, 50, 100] }), met({ at: [161] })), [0, 0]);
  assert.deepEqual(pairs(met({ at: [0, 200] }), met({ at: [100] })), [0, 0]);
  // Several stretches of each that meet are still one pair, and so are several files.
  assert.deepEqual(pairs(met({ at: [0, 200] }), met({ at: [10, 210] })), [1, 1]);
  assert.deepEqual(pairs(met({ at: [0] }), met({ folder: '/w/b', at: [10], here: false })), [0, 1]);
  assert.deepEqual(pairsWithin([met({ at: [0] }), met({ at: [10] }), met({ at: [20] })], 'folder'), { pairs: 3, sessions: 3, places: 1 });
  // A session that changed a file of its folder by a shell command names no file.
  assert.deepEqual(pairs(met({ at: [0], file: null }), met({ at: [10] })), [1, 0]);
  // A change made at some time from one to another is near what it is near at every one of them, whichever came first.
  assert.deepEqual(pairs(met({ at: [[0, 40]] }), met({ at: [60] })), [1, 1]);
  assert.deepEqual(pairs(met({ at: [[0, 40]] }), met({ at: [61] })), [0, 0]);
  assert.deepEqual(pairs(met({ at: [0] }), met({ at: [[10, 60]] })), [1, 1]);
  assert.deepEqual(pairs(met({ at: [0] }), met({ at: [[10, 61]] })), [0, 0]);
  assert.deepEqual(pairs(met({ at: [[0, 100]] }), met({ at: [50] })), [1, 1]);
  assert.deepEqual(pairs(met({ at: [[0, 100]] }), met({ at: [70] })), [0, 0]);
  // It fills no gap between two others of its session that it can lie outside of, and hides none of them.
  assert.deepEqual(pairs(met({ at: [0, [10, 100], 140] }), met({ at: [75] })), [0, 0]);
  assert.deepEqual(pairs(met({ at: [0, [10, 60], 50] }), met({ at: [110] })), [1, 1]);
  // A stretch that ended long ago does not hide one that still goes on.
  assert.deepEqual(pairsWithin([met({ at: [0, 60, 120, 180] }), met({ at: [30] }), met({ at: [200] })], 'folder'), { pairs: 2, sessions: 3, places: 1 });
});

test('overtaken', () => {
  const over = (own, ...others) => overtakenPasses([met({ pass: [10], ...own }), ...others]).overtaken;
  assert.equal(over({}, met({ at: [20] })), 1);
  assert.equal(over({}, met({ at: [70] })), 1);
  assert.equal(over({}, met({ at: [5] })), 0);
  assert.equal(over({}, met({ at: [71] })), 0);
  assert.equal(over({ at: [15] }, met({ at: [20] })), 0, 'its own change came first');
  assert.equal(over({ pass: [10, 15] }, met({ at: [20] })), 1, 'the later of its passes only');
  assert.equal(over({ fail: [15] }, met({ at: [20] })), 0, 'it checked again first');
  assert.equal(over({ pass: [], fail: [10] }, met({ at: [20] })), 0);
  assert.equal(over({}, met({ folder: '/w/b', at: [20] })), 0);
  assert.equal(over({}, met({ at: [20], here: false })), 0, 'a file outside the folder');
  // Of a change made at some time from one to another, only what is so at every one of them.
  assert.equal(over({}, met({ at: [[11, 20]] })), 1);
  assert.equal(over({}, met({ at: [[9, 20]] })), 0, 'it can have come before the check passed');
  assert.equal(over({}, met({ at: [[11, 71]] })), 0, 'it can have come more than an hour after it');
  assert.equal(over({}, met({ at: [[9, 20], 30] })), 1, 'the one after it surely came later');
  assert.equal(over({}, met({ at: [[11, 71]] }), met({ at: [30] })), 1, 'another one surely came within the hour');
  assert.equal(over({ at: [[15, 30]] }, met({ at: [20] })), 0, 'its own can have come first');
  assert.equal(over({ at: [[5, 30]] }, met({ at: [20] })), 0, 'its own can have come first, or before the check');
  assert.equal(over({ at: [[21, 30]] }, met({ at: [20] })), 1);
  assert.equal(over({ fail: [15] }, met({ at: [[11, 20]] })), 0, 'it can have checked again first');
  assert.deepEqual(overtakenPasses([met({ pass: [10, 100] }), met({ at: [20, 110] }), met({ pass: [500] })]), { passes: 3, overtaken: 2, sessions: 1 });
});

test('stops', () => {
  const stop = (type, resetsAt, account = 'one') => met({ account, stop: { type, resetsAt } });
  const of = (...sessions) => { const { groups, shared, most, unknown } = stopGroups(sessions); return { groups, shared, most, unknown }; };
  assert.deepEqual(of(stop('five_hour', 1_000_000), stop('five_hour', 1_060_000)), { groups: 1, shared: 1, most: 2, unknown: 0 });
  assert.deepEqual(of(stop('five_hour', 1_000_000), stop('five_hour', 1_060_001)), { groups: 2, shared: 0, most: 1, unknown: 0 });
  assert.deepEqual(of(stop('five_hour', 1_000_000), stop('five_hour', 1_000_000, 'two')), { groups: 2, shared: 0, most: 1, unknown: 0 });
  assert.deepEqual(of(stop('five_hour', 1_000_000), stop('seven_day', 1_000_000)), { groups: 2, shared: 0, most: 1, unknown: 0 });
  assert.deepEqual(of(stop(null, 1_000_000), stop('five_hour', null), met()), { groups: 0, shared: 0, most: 0, unknown: 2 });
  assert.deepEqual(stopGroups([stop('seven_day_opus', 1), stop('five_hour', 1)]), { stopped: 2, groups: 2, shared: 0, most: 1, unknown: 0, five_hour: 1, seven_day: 0, other: 1 });
});

test('one number is two pull requests where two repositories have it', () => {
  const prs = (...list) => met({ prs: list.map(([repo, number]) => ({ repo, number })) });
  assert.deepEqual(samePrNumbers([prs(['o/a', 7], ['o/b', 7]), prs(['O/A', 7], ['o/a', 8])]), { prs: 3, numbers: 1, sessions: 1 });
  assert.deepEqual(samePrNumbers([prs(['o/a', 7]), prs(['o/b', 7])]), { prs: 2, numbers: 1, sessions: 0 });
  assert.deepEqual(samePrNumbers([prs([null, 7], ['o/a', 7])]), { prs: 1, numbers: 0, sessions: 0 }, 'a repository nobody names is not another one');
});

test('a change belongs to the folder when it has no name or its file is in it; a temporary file is no change', () => {
  const reduce = (cwd, own) => reduceSession({ cwd }, own.map((c) => ({ from: 1, t: 1, ...c })), { account: 'one', ord: 1 });
  assert.deepEqual(reduce('/w/a', [{ path: null, cwd: '/w/a' }, { path: '/w/a/x' }, { path: '/w/ab/x' }, { path: '/tmp/x' }, { path: '/w/a/y', open: true }]).changes, [
    { from: 1, t: 1, file: null, here: true }, { from: 1, t: 1, file: '/w/a/x', here: true }, { from: 1, t: 1, file: '/w/ab/x', here: false },
  ]);
  // A file a subagent changed, at its last change; and only the checks that say something of this folder, at their end.
  const { changes, runs } = reduceSession({ cwd: '/w/a', filesByAgents: [{ abs: '/w/a/z', last: 5 }, { abs: '/tmp/z', last: 5 }, { abs: '/w/a/open', last: null }],
    evidenceDetail: { runs: [{ ts: 1, ms: 10, outcome: 'pass' }, { ts: 2, ms: 10, outcome: 'pass', elsewhere: true }, { ts: 3, ms: 0, outcome: 'masked' }, { ts: 4, ms: null, outcome: 'pass' }] } }, [], { account: 'one', ord: 1 });
  assert.deepEqual([changes, runs], [[{ from: 5, t: 5, file: '/w/a/z', here: true }], [{ t: 11, pass: true }, { t: 3, pass: false }]]);
  // A command run from another checkout changes that one, and a time nobody recorded is near nothing.
  assert.deepEqual(reduce('/w/a', [{ path: null, cwd: '/w/a/.claude/worktrees/b' }, { path: null, cwd: '/w/a', t: null }, { path: null, cwd: '/w/a', from: null }, { path: null, cwd: '/w/a', t: NaN }]).changes, []);
  // A session that lives under the temp folder works there: its files are its project's.
  assert.deepEqual(reduce('/tmp/p', [{ path: '/tmp/p/x' }, { path: '/tmp/q' }]).changes, [{ from: 1, t: 1, file: '/tmp/p/x', here: true }]);
  // On a drive and on a network share the case and the slashes tell nothing apart, whatever system this runs on.
  for (const [written, again] of [['C:\\Work\\A', 'c:/work/a'], ['\\\\Host\\Share\\A', '//host/share/a']]) {
    const [one, two] = [reduce(written, [{ path: `${written}\\x.js` }]), reduce(again, [{ path: `${again}/X.js` }])];
    assert.equal(one.folder, two.folder);
    assert.deepEqual(one.changes, two.changes);
    assert.equal(one.changes[0].here, true, written);
  }
});

/** What the sessions come to when they are read: [pairs in a folder, pairs on a file, checks passed, checks overtaken]. */
async function comesTo(...sessions) {
  const root = tmpDir('centaur-count-');
  writeTree(root, sessions);
  const c = tally(await countIn({ roots: [root], home: path.join(root, 'none'), days: 30, now: () => NOW }), { accounts: 1, days: 30, peakMB: 0 });
  return [c.folder.pairs, c.file.pairs, c.overtaken.passes, c.overtaken.overtaken];
}
/** A session of one folder, from a minute on, and what it does there: a call is over after `res.ms`, the time it takes or waits. */
const from = (minute) => fake({ start: NOW - (300 - minute) * MIN }).prompt('work');
const edits = (f, res = { text: 'ok' }) => f.tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, res);
const shell = (f, command, res = { text: '1 passing' }) => f.tool('Bash', { command }, res);
const REFUSED = { error: "The user doesn't want to proceed with this tool use.", denial: 'user-rejected' };

test('a call that was denied, and one with no result, changed nothing', async () => {
  const beside = (build) => comesTo(shell(edits(from(0)), 'npm test').end('done'), build(from(10)));
  const nothing = [0, 0, 1, 0];
  assert.deepEqual(await beside((f) => shell(f, 'rm -rf src', REFUSED).end('done')), nothing);
  assert.deepEqual(await beside((f) => shell(f, 'npm test && prettier --write .', REFUSED).end('done')), nothing);
  assert.deepEqual(await beside((f) => f.pending('Bash', { command: 'rm -rf src' })), nothing);
  assert.deepEqual(await beside((f) => edits(f, REFUSED).end('done')), nothing);
  assert.deepEqual(await beside((f) => f.pending('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' })), nothing);
  // The person moved on before it had a result: none will come.
  assert.deepEqual(await beside((f) => f.pending('Bash', { command: 'rm -rf src' }).prompt('never mind').end('done')), nothing);
  // The same of what a subagent asked for.
  const agent = (build) => (f) => f.agent({ type: 'general-purpose', description: 'work', build }).end('done');
  assert.deepEqual(await beside(agent((sub) => edits(sub, REFUSED).end('done'))), nothing);
  assert.deepEqual(await beside(agent((sub) => sub.pending('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }))), nothing);
  // One that ran did, and so may one that ran and failed.
  assert.deepEqual(await beside((f) => shell(f, 'rm -rf src', { text: '' }).end('done')), [1, 0, 1, 1]);
  assert.deepEqual(await beside((f) => shell(f, 'rm -rf src', { error: 'Exit code 1\nrm: src/a: Permission denied' }).end('done')), [1, 0, 1, 1]);
  assert.deepEqual(await beside(agent((sub) => edits(sub).end('done'))), [1, 1, 1, 1]);
  // An answered call beside one with no result: the answered one stands, at its own time.
  assert.deepEqual(await beside(agent((sub) => edits(sub).pending('Edit', { file_path: '/work/shop-api/a.js', old_string: 'b', new_string: 'c' }))), [1, 1, 1, 1]);
});

test('a check and a change are counted at the time they were over, not at the time they were asked for', async () => {
  // A check that goes from 0 to 40 minutes: only what comes after it can overtake it, and for an hour from then on.
  const long = (command = 'npm test') => shell(from(0), command, { text: '1 passing', ms: 40 * MIN }).end('done');
  const overtaken = async (...sessions) => (await comesTo(...sessions)).slice(2);
  assert.deepEqual(await overtaken(long(), edits(from(10)).end('done')), [1, 0]);
  assert.deepEqual(await overtaken(long(), edits(from(70)).end('done')), [1, 1]);
  assert.deepEqual(await overtaken(long(), edits(from(101)).end('done')), [1, 0]);
  // What its own command changed after the check comes first; what it changed before it does not.
  assert.deepEqual(await overtaken(long('npm test && prettier --write .'), edits(from(50)).end('done')), [1, 0]);
  assert.deepEqual(await overtaken(long('npm install && npm test'), edits(from(50)).end('done')), [1, 1]);
  // While it checks again, the check before it is the last one that says anything, and it is the one overtaken: once.
  const again = () => { const f = shell(from(0), 'npm test'); f.clock = NOW - 290 * MIN; return shell(f, 'npm test', { text: '1 passing', ms: 20 * MIN }).end('done'); };
  assert.deepEqual(await overtaken(again(), edits(from(20)).end('done')), [2, 1]);
  assert.deepEqual(await overtaken(again(), edits(from(40)).end('done')), [2, 1]);

  // A change that waited 90 minutes for a person was made after them: far from what was near when it was asked for, near what comes next.
  const waited = { text: 'ok', ms: 90 * MIN };
  const agent = (f, res) => f.agent({ type: 'general-purpose', description: 'work', build: (sub) => edits(sub, res).end('done') }).end('done');
  for (const late of [() => edits(from(10), waited).end('done'), () => agent(from(10), waited)]) {
    assert.equal((await comesTo(edits(from(0)).end('done'), late()))[0], 0);
    assert.equal((await comesTo(edits(from(155)).end('done'), late()))[0], 1);
    assert.deepEqual(await overtaken(shell(from(0), 'npm test').end('done'), late()), [1, 0]);
  }
  // An edit whose record has no time does not take the place of one that has.
  const untimed = from(10).agent({ type: 'general-purpose', description: 'work', build: (sub) => {
    const timed = edits(sub).records.length;
    for (const r of edits(sub).records.slice(timed)) delete r.timestamp;
    return sub.end('done');
  } }).end('done');
  assert.deepEqual((await comesTo(edits(from(0)).end('done'), untimed)).slice(0, 2), [1, 1]);
  // Of a file a subagent changed again and again, the last time stands: here at 10 and at 100 minutes.
  const twice = from(10).agent({ type: 'general-purpose', description: 'work', build: (sub) => { edits(sub).clock = NOW - 200 * MIN; return edits(sub).end('done'); } }).end('done');
  assert.equal((await comesTo(edits(from(155)).end('done'), twice))[0], 1);
});

test('a shell command changed its files at some time before it was over: only what is so at every such time is counted', async () => {
  const passes = () => shell(from(1), 'npm test', { text: '1 passing', ms: 4 * MIN }).end('done');
  const runs = (minute, command, minutes) => shell(from(minute), command, { text: '1 passing', ms: minutes * MIN }).end('done');
  const overtaken = async (...sessions) => (await comesTo(...sessions)).slice(2);
  // The other session's check ran and passed within these: the files can have changed before it began, and with an edit
  // that stands before a long command they did.
  for (const command of ["sed -i 's/a/b/' src/a.js && npm test", 'npm install && npm test', 'git checkout -- src && npm test']) assert.deepEqual(await overtaken(passes(), runs(0, command, 10)), [2, 0], command);
  for (const command of ['npm install', "sed -i 's/a/b/' src/a.js && sleep 600", 'npm test && prettier --write .']) assert.equal((await overtaken(passes(), runs(0, command, 10)))[1], 0, command);
  // One asked for after the check had passed changed them after it, and an edit surely came later than one that was over.
  assert.deepEqual(await overtaken(passes(), runs(6, 'npm install && npm test', 10)), [2, 1]);
  assert.deepEqual(await overtaken(passes(), runs(0, 'npm install', 10), edits(from(20)).end('done')), [1, 1]);
  // One that waited 90 minutes for a person, or ran for as long, is near neither what came first nor what comes after it.
  for (const command of ['rm -rf src', 'npm install && npm test']) {
    assert.equal((await comesTo(edits(from(0)).end('done'), runs(10, command, 90)))[0], 0, command);
    assert.equal((await comesTo(edits(from(155)).end('done'), runs(10, command, 90)))[0], 0, command);
    assert.equal((await overtaken(shell(from(0), 'npm test').end('done'), runs(10, command, 90)))[1], 0, command);
  }
  assert.equal((await comesTo(edits(from(65)).end('done'), runs(0, "sed -i 's/a/b/' src/a.js && npm test", 10)))[0], 0);
  assert.equal((await comesTo(edits(from(59)).end('done'), runs(0, "sed -i 's/a/b/' src/a.js && npm test", 10)))[0], 1);
  // One in the background is over when its notice says so, not when it was launched; without a notice it can still go on.
  const launched = (minute, over) => {
    const f = from(minute).background('npm install', { desc: 'install', taskId: 'b1' });
    if (over !== null) { f.clock = NOW - (300 - over) * MIN; f.shellDone('b1'); }
    return f.end('done');
  };
  assert.deepEqual(await overtaken(passes(), launched(6, 30)), [1, 1]);
  assert.deepEqual(await overtaken(passes(), launched(6, 90)), [1, 0]);
  assert.deepEqual(await overtaken(passes(), launched(6, null)), [1, 0]);
  for (const over of [true, false]) {
    const own = from(0).background('npm install', { desc: 'install', taskId: 'b1' });
    shell(own, 'npm test').clock = NOW - 290 * MIN;
    if (over) own.shellDone('b1');
    assert.deepEqual(await overtaken(own.end('done'), edits(from(20)).end('done')), [1, 0], 'its own can have come first');
  }
  // Two that are not over are two, not one and its copy.
  const going = () => shell(from(0).background('npm install', { desc: 'install', taskId: 'b1' }), 'npm test').end('done');
  const beside = from(0.5).background('npm install', { desc: 'install', taskId: 'b2' }).end('done');
  assert.deepEqual(await overtaken(beside, going(), edits(from(20)).end('done')), [1, 0]);
});

test('a session does not meet the one it was forked from in what it copied of it', async () => {
  const root = tmpDir('centaur-count-');
  const first = fake({ start: NOW - 60 * MIN }).prompt('one').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).directivesIn([{ id: 'd1', text: 'two' }], 'Read')
    .tool('Bash', { command: 'npm test' }, { text: '1 passing' }).tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).rateLimited('five_hour', NOW);
  const fork = fake({ start: NOW - 60 * MIN });
  fork.records = first.records.map((r) => ({ ...r, sessionId: fork.id }));
  writeTree(root, [first, fork]);
  const counted = async () => {
    const c = tally(await countIn({ roots: [root], home: path.join(root, 'none'), days: 30, now: () => NOW }), { accounts: 1, days: 30, peakMB: 0 });
    return [c.read.sessions, c.folder.pairs, c.file.pairs, c.overtaken.passes, c.overtaken.overtaken, c.stops.stopped, c.directives.delivered];
  };
  assert.deepEqual(await counted(), [2, 0, 0, 1, 0, 1, 1]);
  // From where it goes on by itself it is a session like any other.
  fork.clock = first.clock + MIN;
  writeTree(root, [fork.prompt('three').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'b', new_string: 'c' }, { text: 'ok' }).end('done')]);
  first.clock += 2 * MIN;
  writeTree(root, [first.prompt('four').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'c', new_string: 'd' }, { text: 'ok' }).end('done')]);
  assert.deepEqual((await counted()).slice(0, 3), [2, 1, 1]);
});

test('what two forked sessions both hold makes no pair and no overtaken check between them, whichever of them is listed first', async () => {
  const edit = (f, minute) => { f.clock = NOW - (120 - minute) * MIN; return f.tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }); };
  /** [pairs in a folder, pairs on a file, checks passed, checks overtaken]: `on` says when each of the two goes on with an edit of its own, and `third` when a session of nobody's copy makes one; `open`: both hold a background command whose end no record tells. */
  const forked = async ([first, second], { on = [], third = null, open = false }) => {
    const id = (x) => `${x}0000000-0000-4000-8000-000000000001`;
    const one = edit(fake({ id: id(first), start: NOW - 120 * MIN }).prompt('one'), 1).tool('Bash', { command: 'npm test' }, { text: '1 passing' });
    if (open) one.background('npm install', { desc: 'install', taskId: 'b1' });
    const two = fake({ id: id(second), start: NOW - 120 * MIN });
    two.records = one.records.map((r) => ({ ...r, sessionId: two.id }));
    [one, two].forEach((f, i) => { if (Number.isFinite(on[i])) edit(f, on[i]).end('done'); });
    return comesTo(one, two, ...(third === null ? [] : [edit(fake({ id: id('c'), start: NOW - 120 * MIN }).prompt('other'), third).end('done')]));
  };
  for (const [what, o, want] of [
    ['neither goes on', {}, [0, 0, 1, 0]],
    ['the first goes on', { on: [20] }, [0, 0, 1, 0]],
    ['the second goes on', { on: [null, 20] }, [0, 0, 1, 0]],
    ['both go on: what each did by itself is a pair, and the check was of both', { on: [20, 30] }, [1, 1, 1, 0]],
    ['another session meets what both hold: once', { third: 10 }, [1, 1, 1, 1]],
    ['another session meets that, and what the first did later', { on: [20], third: 10 }, [1, 1, 1, 1]],
    ['another session meets that, and what the second did later', { on: [null, 20], third: 10 }, [1, 1, 1, 1]],
    ['the same, and the first goes on, where both hold a command that may still run', { on: [20], third: 10, open: true }, [1, 1, 1, 0]],
    ['the same, and the second goes on, where both hold a command that may still run', { on: [null, 20], third: 10, open: true }, [1, 1, 1, 0]],
  ]) for (const ids of ['ab', 'ba']) assert.deepEqual(await forked([...ids], o), want, `${what}, ${ids}`);
});

test('the sweeps grow with the history, not with its square', () => {
  // Two sessions that change one file again and again within one hour, and many short ones over the years after it: what
  // is compared with each other, the changes of the two or the sessions of the folder, shows.
  const history = (n) => ({
    length: n,
    sessions: [
      met({ at: Array.from({ length: n / 4 }, (_, i) => i / 1000) }),
      met({ at: Array.from({ length: n / 4 }, (_, i) => (i + 0.5) / 1000), pass: Array.from({ length: n / 4 }, (_, i) => (i + 0.75) / 1000) }),
      ...Array.from({ length: n / 2 }, (_, i) => met({ at: [90 + i * 90], pass: [91 + i * 90] })),
    ],
  });
  const large = history(80_000);
  const small = history(20_000);
  for (const [name, run] of [['folder', (h) => pairsWithin(h.sessions, 'folder').pairs], ['file', (h) => pairsWithin(h.sessions, 'file').pairs], ['overtaken', (h) => overtakenPasses(h.sessions).overtaken]]) {
    const g = growth(large, small, run);
    assert.ok(g.ok, `${name}: ${g.detail}`);
    assert.ok(run(small) > 0, `${name}: there is something to count`);
  }
});

test('an error of its own is said by its code or not at all', async (t) => {
  const p = plantRelations(tmpDir('centaur-count-'), NOW);
  let thrown = new Error(`cannot read ${SECRET}`);
  t.mock.method(Index.prototype, 'detail', async () => { throw thrown; });
  assert.deepEqual(await ran(argsOf(p)), { code: 1, log: '', err: 'count-relations: stopped: an error of its own' });
  thrown = Object.assign(new Error(SECRET), { code: 'ENOSPC' });
  assert.deepEqual(await ran(argsOf(p)), { code: 1, log: '', err: 'count-relations: stopped: ENOSPC' });
  thrown = Object.assign(new Error(SECRET), { code: SECRET });
  assert.deepEqual(await ran(argsOf(p)), { code: 1, log: '', err: 'count-relations: stopped: an error of its own' });
});

test('every word the product has for a call\'s end has its row in the table', () => {
  for (const word of [...CALL_OUTCOMES, ...UNSEEN_WHY]) assert.equal(TABLE.filter((row) => row.at === `approvals.${word}`).length, 1, word);
  assert.equal(new Set(TABLE.map((row) => row.label)).size, TABLE.length, 'a label names one count');
  assert.equal(new Set(TABLE.map((row) => row.at)).size, TABLE.length);
});

test('--demo says whether every count is the planted one', async () => {
  const right = await ran(['--demo']);
  assert.equal(right.code, 0, right.log);
  assert.equal(right.log.split('\n').at(-1), 'self-test: every count is the planted one');
  assert.match(right.log, /^Fabricated data: these numbers describe a planted history, not yours\.$/m);
  const wrong = await ran(['--demo'], { ...PLANTED, file: { ...PLANTED.file, pairs: 3 } });
  assert.equal(wrong.code, 1);
  const { label } = TABLE.find((row) => row.at === 'file.pairs');
  assert.deepEqual(wrong.log.split('\n').filter((line) => line.startsWith('self-test:')), [`self-test: ${label} is 2, planted 3`]);
  // As JSON the counts are one document, and what the test says of them is beside it.
  const json = await ran(['--demo', '--json']);
  assert.deepEqual([json.code, JSON.parse(json.log).fabricated, json.err], [0, true, 'self-test: every count is the planted one']);
});
