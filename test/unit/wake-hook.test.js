// The wake waiter as Claude Code runs it (D93): `node bin/centaur.js hook Wait --hard <s>` with the Stop's input on
// stdin, in the background (asyncRewake). It exits 2 only when the tower it armed with hands it what the human sent by
// waking — the framed words on stderr, a short line on stdout — and 0 every other way: off (the default, D94: nothing is
// asked), no tower, a tower from before 0.5.0, input it cannot read, a module that does not load (CLAUDE.md rule 4).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { wakeText } from '../../src/core/wake.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };

/** Runs `hook Wait` from `dir`'s bin with `input` on stdin, as Claude Code would; resolves when it exits. */
function waiter(home, input, { dir = ROOT, argv = ['--hard', '600'], env = {} } = {}) {
  const p = spawn(process.execPath, [path.join(dir, 'bin', 'centaur.js'), 'hook', 'Wait', ...argv], { env: { ...process.env, CENTAUR_HOME: home, ...env } });
  let stdout = ''; let stderr = '';
  p.stdout.on('data', (c) => { stdout += c; });
  p.stderr.on('data', (c) => { stderr += c; });
  const done = new Promise((resolve) => { p.on('close', (status) => resolve({ status, stdout, stderr })); });
  p.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  const timer = setTimeout(() => p.kill(), 30_000);
  return done.finally(() => clearTimeout(timer));
}
const stopOf = (f, message = '고쳤습니다.') => ({ session_id: f.id, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: message, transcript_path: '/x.jsonl', cwd: f.cwd });
const until = async (what, ok, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!ok()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => { setTimeout(r, 20); }); }
};

/** A real tower on a fake tree, its record written where the waiter looks. */
async function tower(t, sessions, { config = ON } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  for (const s of sessions) state.appendEvent(s.id, { event: 'UserPromptSubmit', ts: s.clock - 1_000 });
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const port = srv.server.address().port;
  state.writeTower({ pid: process.pid, port });
  t.after(async () => { for (const w of desk.wakeWaiters.keys()) desk.wakeDone(w, 'deadline'); await srv.close(); });
  const api = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-centaur-token': 'tok', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { home, state, desk, index, srv, api };
}
const resting = () => fake({ version: '2.1.346' }).prompt('README를 고쳐줘').end('고쳤습니다.').live('idle');

test('as Claude Code runs it: off by default with a tower running — 0, nothing said, nothing asked of the tower, no line written', async (t) => {
  const f = resting();
  const e = await tower(t, [f], { config: null });
  const r = await waiter(e.home, stopOf(f));
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.equal(e.desk.wakeWaiters.size, 0, 'the tower was not asked');
  assert.equal(e.desk.wakeLast.size, 0);
  const events = fs.readFileSync(e.state.eventsFile(f.id), 'utf8');
  assert.ok(!events.includes('"Wait"'), 'no Wait line');
  assert.ok(!events.includes('"Stop"'), 'never the Stop hook\'s handler: the Stop is handled once (C1)');
  assert.ok(!fs.existsSync(path.join(e.home, 'hook-errors.log')));
});

test('as Claude Code runs it: input it cannot read, no tower, a tower from before 0.5.0 — 0 and nothing said', async (t) => {
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(new State(home).configFile(), JSON.stringify(ON));
  for (const input of ['not json', '', '[]', JSON.stringify({ hook_event_name: 'Stop' })]) {
    const r = await waiter(home, input, { argv: ['--hard', '30'] });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], JSON.stringify(input));
  }
  const f = resting();
  assert.deepEqual(Object.values(await waiter(home, stopOf(f))), [0, '', ''], 'no tower');
  // A tower of 0.4.0 has no /hook/wake: it answers 404, and the waiter never arms again.
  const seen = [];
  const old = http.createServer((req, res) => { seen.push(`${req.method} ${req.url}`); req.resume(); req.on('end', () => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}'); }); });
  await new Promise((resolve) => old.listen(0, '127.0.0.1', resolve));
  t.after(() => old.close());
  new State(home).writeTower({ pid: process.pid, port: old.address().port });
  const r = await waiter(home, stopOf(f));
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.deepEqual(seen, ['POST /hook/wake'], 'one arm, never sent again');
  assert.ok(!fs.existsSync(path.join(home, 'hook-errors.log')), 'a refusal is no error');
});

test('as Claude Code runs it: armed with the tower, it wakes the session when the human sends by waking — stderr the framed words, stdout a line, 2', async (t) => {
  const f = resting();
  const e = await tower(t, [f]);
  const running = waiter(e.home, stopOf(f));
  await until('the waiter to arm and poll', () => e.desk.wakeHanging(f.id));
  assert.equal(e.index.wakeFor(f.id).ready, true);
  const sent = await e.api('POST', `/api/sessions/${f.id}/directives`, { text: '깨워서 미안. 테스트부터 돌려줘', wake: true });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  const r = await running;
  assert.equal(r.status, 2, r.stderr);
  assert.equal(r.stderr, wakeText([{ id: sent.body.id, text: '깨워서 미안. 테스트부터 돌려줘' }], null));
  assert.equal(r.stdout, 'centaur-wake 1\n');
  const lines = fs.readFileSync(e.state.eventsFile(f.id), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.event === 'Wait');
  assert.deepEqual(lines.map((l) => [l.phase, l.ids ?? null]), [['armed', null], ['woke', [sent.body.id]]]);
  assert.ok(!JSON.stringify(lines).includes('테스트부터'), 'the words are never in telemetry (rule 7)');
  assert.deepEqual([e.desk.getDirective(f.id, sent.body.id).status, e.desk.getDirective(f.id, sent.body.id).via], ['claimed', 'Wake']);
});

test('as Claude Code runs it: the tower closes the wait (a newer turn) — 0, nothing said', async (t) => {
  const f = resting();
  const e = await tower(t, [f]);
  const running = waiter(e.home, stopOf(f));
  await until('the waiter to arm and poll', () => e.desk.wakeHanging(f.id));
  e.desk.noteHookPoint(f.id);
  const r = await running;
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  const last = fs.readFileSync(e.state.eventsFile(f.id), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  assert.deepEqual([last.event, last.phase, last.why], ['Wait', 'closed', 'turn_started']);
});

test('as Claude Code runs it: a module of the waiter that does not load — 0, nothing printed, one line in hook-errors.log naming Wait', () => {
  const dir = tmpDir('centaur-broken-');
  for (const part of ['bin', 'src', 'web']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  fs.appendFileSync(path.join(dir, 'src', 'hooks', 'waiter.js'), '\nexport const = ;\n');
  const home = tmpDir('centaur-home-');
  return waiter(home, stopOf(resting()), { dir }).then((r) => {
    assert.deepEqual([r.status, r.stdout], [0, ''], r.stderr);
    const log = fs.readFileSync(path.join(home, 'hook-errors.log'), 'utf8');
    assert.equal((log.match(/^\d{4}-\d\d-\d\dT/gm) ?? []).length, 1);
    assert.match(log, / Wait the hook could not load/);
  });
});
