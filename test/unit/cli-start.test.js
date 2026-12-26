// What the command line says of itself and of the Node.js it runs on: its version in one line, one line on a Node.js
// older than the oldest one Centaur is tested on (D59) for a command a person starts, and nothing from the two that
// Claude Code starts, whose output is read as theirs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { runTower } from '../../src/cli/tower.js';
import { NODE_MIN } from '../../src/cli/doctor.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'centaur.js');
/** A module that makes the process say it is Node.js `v`: the command line reads process.versions.node, as doctor does. */
const asNode = (v) => ['--import', `data:text/javascript,${encodeURIComponent(`Object.defineProperty(process, 'versions', { value: { ...process.versions, node: ${JSON.stringify(v)} } });`)}`];
/** A module that has the process read an administrator's settings from `dir` (useManagedSettingsDir). */
const managedIn = (dir) => ['--import', `data:text/javascript,${encodeURIComponent(`import { useManagedSettingsDir } from ${JSON.stringify(pathToFileURL(path.join(path.dirname(BIN), '..', 'src', 'store', 'claudeSettings.js')).href)}; useManagedSettingsDir(${JSON.stringify(dir)});`)}`];
/** A module that makes every write to `out`, an output of the process, fail with `code`. */
const writeFails = (out, code) => ['--import', `data:text/javascript,${encodeURIComponent(`process.${out}._write = (chunk, encoding, done) => done(Object.assign(new Error(${JSON.stringify(`write ${code}`)}), { code: ${JSON.stringify(code)} }));`)}`];
/** Runs the command line · settings: a folder that stands for the user's, the project's and an administrator's settings folders, so that no settings file of this machine is read · load: modules it loads first. */
const run = (args, { node = null, input = '', home = tmpDir('centaur-home-'), settings = null, load = [] } = {}) => spawnSync(process.execPath, [...load, ...(node ? asNode(node) : []), ...(settings ? managedIn(settings) : []), BIN, ...args], {
  encoding: 'utf8', input, env: { ...process.env, CENTAUR_HOME: home, CENTAUR_LANG: 'en', ...(settings ? { CLAUDE_CONFIG_DIR: settings } : {}) }, ...(settings ? { cwd: settings } : {}), timeout: 30_000,
});
const LINE = `centaur: Node.js 20.20.2 is older than ${NODE_MIN}, the oldest one Centaur is tested on. Starting anyway.\n`;

test('centaur --version prints the version of this copy, one line and nothing else', () => {
  const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const r = run(['--version']);
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, `${version}\n`, '']);
  assert.deepEqual(run(['--version'], { node: '20.20.2' }).stderr, '', 'nothing is started');
});

test('--help names --version, and --no-face beside --face', () => {
  const help = run(['--help']).stdout;
  assert.match(help, /^ {2}--face {16}Put the face of the session's kind of work first \(dj kit, no colour\)\n {2}--no-face {13}With --setup: leave the face out of the entry it prints$/m);
  assert.match(help, /^ {2}--version {13}Print the version of this copy and do nothing else$/m);
});

/** Runs the command line with `gone`, one of its outputs, already closed at the reader's end; what it says on the other one. */
const intoClosed = (args, gone) => new Promise((resolve) => {
  const p = spawn(process.execPath, [BIN, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CENTAUR_HOME: tmpDir('centaur-home-'), CENTAUR_LANG: 'en' } });
  p[gone].destroy();
  let said = '';
  p[gone === 'stdout' ? 'stderr' : 'stdout'].on('data', (c) => { said += c; });
  p.on('close', (code) => resolve({ code, said }));
});

test('help and the version into a pipe whose reader went away (`centaur --help | head -1`) end quietly, and so does what is said of a wrong command line', { timeout: 60_000 }, async () => {
  for (const args of [[], ['help'], ['-h'], ['--help'], ['watch', '--help'], ['hook', '--help'], ['--version']]) assert.deepEqual(await intoClosed(args, 'stdout'), { code: 0, said: '' }, args.join(' '));
  for (const args of [['nope'], ['watch', '--bogus'], ['cockpit']]) assert.deepEqual(await intoClosed(args, 'stderr'), { code: 2, said: '' }, args.join(' '));
  const setup = run(['statusline', '--setup', '--bogus'], { load: writeFails('stderr', 'EPIPE'), settings: tmpDir('centaur-settings-') });
  assert.deepEqual([setup.status, setup.stdout], [2, ''], 'the status line\'s own refusal of a line a person typed');
});

test('a reader or a terminal that went away is what each system calls it (EPIPE, Windows\' EOF, EIO); any other failed write still fails, and so does EIO to a file, which is the disk\'s', () => {
  /** `centaur --help` whose write to `out` fails with `code` · load: modules it loads after that. */
  const failing = (code, out = 'pipe', load = []) => spawnSync(process.execPath, [...writeFails('stdout', code), ...load, BIN, '--help'], { encoding: 'utf8', stdio: ['ignore', out, 'pipe'], timeout: 30_000 });
  for (const code of ['EPIPE', 'EOF', 'EIO']) { const r = failing(code); assert.deepEqual([r.status, r.stderr], [0, ''], code); }
  const full = failing('ENOSPC');
  assert.notEqual(full.status, 0);
  assert.match(full.stderr, /ENOSPC/);
  const fd = fs.openSync(path.join(tmpDir('centaur-out-'), 'help.txt'), 'w');
  try { const r = failing('EIO', fd); assert.notEqual(r.status, 0); assert.match(r.stderr, /EIO/); } finally { fs.closeSync(fd); }
  // An output whose descriptor is not open any more (here a number no file has) cannot be told to be a file: it is gone too.
  const closed = failing('EIO', 'pipe', ['--import', 'data:text/javascript,process.stdout.fd = 2 ** 20;']);
  assert.deepEqual([closed.status, closed.stderr], [0, ''], 'EIO, and no descriptor to ask');
});

test('on a Node.js older than the oldest one tested a command a person starts says so in one line on stderr, and runs', () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('작업').end('끝')]);
  const glance = ['glance', '--json', '--root', root];
  const old = run(glance, { node: '20.20.2' });
  assert.deepEqual([old.status, old.stderr], [0, LINE]);
  assert.equal(JSON.parse(old.stdout).schema, JSON.parse(run(glance).stdout).schema, 'its output is its own');
  for (const node of [`${NODE_MIN}.0.0`, '26.14.0', null]) assert.equal(run(glance, { node }).stderr, '', String(node));
});

test('on it a command line that starts nothing says nothing of it: the status line\'s setup, help, a command there is not, an option the command does not have', () => {
  const node = '20.20.2';
  const noted = [];
  for (const [line, r, status] of [
    ['statusline --setup', run(['statusline', '--setup'], { node, settings: tmpDir('centaur-claude-') }), 0],
    ['watch --help', run(['watch', '--help'], { node }), 0],
    ['nope', run(['nope'], { node }), 2],
    ['watch --bogus', run(['watch', '--bogus'], { node }), 2],
  ]) {
    assert.equal(r.status, status, `${line}: ${r.stderr}`);
    if (r.stderr.includes(LINE)) noted.push(line);
  }
  assert.deepEqual(noted, []);
});

test('on it a value an option does not take is said alone, not after a line that the command starts anyway', () => {
  for (const [args, said] of [
    [['watch', '--checks', 'x'], 'centaur watch: option --checks takes proof or all, not "x"'],
    [['cockpit', '--checks', 'x'], 'centaur cockpit: option --checks takes proof or all, not "x"'],
    [['cockpit', '--bell', 'z'], 'centaur cockpit: option --bell takes needs, all or off, not "z"'],
  ]) {
    const r = run(args, { node: '20.20.2' });
    assert.deepEqual([r.status, r.stdout, r.stderr], [2, '', `${said} — see centaur --help\n`]);
  }
});

test('the tower starts on it all the same', async (t) => {
  const p = spawn(process.execPath, [...asNode('20.20.2'), BIN, 'tower', '--port', '0', '--root', tmpDir('centaur-claude-'), '--home', tmpDir('centaur-home-')], { env: { ...process.env, CENTAUR_LANG: 'en' } });
  t.after(() => p.kill());
  let err = ''; let out = '';
  p.stderr.on('data', (c) => { err += c; });
  await new Promise((resolve, reject) => {
    p.stdout.on('data', (c) => { out += c; if (/http:\/\/127\.0\.0\.1:\d+/.test(out)) resolve(); });
    p.on('exit', (code) => reject(new Error(`ended with ${code}: ${err}`)));
  });
  assert.ok(err.startsWith(LINE), err);
});

test('as it starts, the tower says what waits for the human since a restart, this one or one before it, in one line, and nothing where nothing does', async (t) => {
  const [root, home] = [tmpDir('centaur-claude-'), tmpDir('centaur-home-')];
  const ids = ['aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002'];
  writeTree(root, ids.map((id, i) => new FakeSession({ id, cwd: `/work/out${i}`, start: Date.now() - 20_000, branch: 'main' }).prompt('go').say('on it')));
  const said = async () => {
    const p = spawn(process.execPath, [BIN, 'tower', '--port', '0', '--root', root, '--home', home], { env: { ...process.env, CENTAUR_LANG: 'en' } });
    t.after(() => p.kill());
    let out = '';
    const ended = new Promise((resolve) => { p.on('exit', resolve); });
    await new Promise((resolve, reject) => {
      p.stdout.on('data', (c) => { out += c; if (out.includes('never prints its access token')) resolve(); });
      ended.then((code) => reject(new Error(`ended with ${code}: ${out}`)));
    });
    p.kill();
    await ended;
    return out.split('\n').filter((line) => /^ {2}(waiting|restart) /.test(line));
  };
  assert.deepEqual(await said(), []);
  const before = await runTower({ root: [root], home, port: 0, quiet: true });
  try {
    for (const text of ['첫 번째', '두 번째']) before.desk.queueDirective(ids[0], text);
    before.desk.setNorthStar(ids[1], '결제만 고친다');
  } finally { await before.stop(); }
  assert.deepEqual(await said(), ['  waiting 2 directive(s) to put back, since a restart; see the page'], 'a pin the policy puts into no session is none');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ northStar: { onResume: true } }));
  assert.deepEqual(await said(), ['  waiting 2 directive(s) to put back and 1 north star(s) to confirm, since a restart; see the page'], 'the drafts of the start before, counted as what waits');
});

test('the hook, the waiter and the status line say nothing about it, and doctor says it as its own check', () => {
  const stop = JSON.stringify({ session_id: 's-1', hook_event_name: 'Stop' });
  for (const args of [['hook', 'Stop'], ['hook', 'Wait', '--hard', '30']]) {
    const r = run(args, { node: '20.20.2', input: stop });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], args.join(' '));
  }
  const line = run(['statusline'], { node: '20.20.2', input: JSON.stringify({ session_id: 's-1' }) });
  assert.deepEqual([line.status, line.stderr], [0, '']);
  assert.doesNotMatch(line.stdout, /Node\.js/);
  const doctor = run(['doctor', '--json', '--root', tmpDir('centaur-claude-')], { node: '20.20.2' });
  assert.equal(doctor.stderr, '');
  assert.equal(JSON.parse(doctor.stdout).checks.find((c) => c.name === 'Node.js').level, 'fail');
});
