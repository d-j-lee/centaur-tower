// What the command line says of itself and of the Node.js it runs on: its version in one line, one line on a Node.js
// older than the oldest one Centaur is tested on (D59) for a command a person starts, and nothing from the two that
// Claude Code starts, whose output is read as theirs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { NODE_MIN } from '../../src/cli/doctor.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'centaur.js');
/** A module that makes the process say it is Node.js `v`: the command line reads process.versions.node, as doctor does. */
const asNode = (v) => ['--import', `data:text/javascript,${encodeURIComponent(`Object.defineProperty(process, 'versions', { value: { ...process.versions, node: ${JSON.stringify(v)} } });`)}`];
const run = (args, { node = null, input = '', home = tmpDir('centaur-home-') } = {}) => spawnSync(process.execPath, [...(node ? asNode(node) : []), BIN, ...args], { encoding: 'utf8', input, env: { ...process.env, CENTAUR_HOME: home, CENTAUR_LANG: 'en' }, timeout: 30_000 });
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

test('on a Node.js older than the oldest one tested a command a person starts says so in one line on stderr, and runs', () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('작업').end('끝')]);
  const glance = ['glance', '--json', '--root', root];
  const old = run(glance, { node: '20.20.2' });
  assert.deepEqual([old.status, old.stderr], [0, LINE]);
  assert.equal(JSON.parse(old.stdout).schema, JSON.parse(run(glance).stdout).schema, 'its output is its own');
  for (const node of [`${NODE_MIN}.0.0`, '26.14.0', null]) assert.equal(run(glance, { node }).stderr, '', String(node));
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
