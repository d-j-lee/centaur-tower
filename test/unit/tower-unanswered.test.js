// A running tower that does not answer in time (its heartbeat fresh, its port silent: a stall, a suspended process, an
// address no longer reachable). A hook that waited out an approval's 4 s, or the second hook within 10 s to wait out the
// 1.5 s control check, leaves a short mark in the state directory (tower-unanswered.json), and for 15 s the hooks that
// follow, in any process, skip asking that tower: no stop check, no directives (they stay queued), and a call a gate rule
// matched asks in the terminal at once when the mark came from an approval — never a pass. The mark only makes hooks act
// as they already do when the tower cannot be reached (D85 → 보충, D17); it carries nothing a hook follows (D6, rule 5).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { handleHook } from '../../src/hooks/hook.js';
import { runTower, unansweredWatch } from '../../src/cli/tower.js';
import { readMark, freshMark, noteTimeout, shownMark, SKIP_MS, PAIR_MS, SHOWN_MS } from '../../src/store/unanswered.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '77777777-aaaa-4bbb-8ccc-0000000000u1';
const MARK = 'tower-unanswered.json';
const T = Date.parse('2026-12-19T10:00:00.000Z');
const PUSH = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'git push --force origin main' } };
const NPM = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'npm test' } };
const STATUS = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't3', tool_input: { command: 'git status' } };
const QUESTION = { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q1', permission_mode: 'default',
  tool_input: { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }] } };
const events = (state) => { try { return fs.readFileSync(state.eventsFile(SID), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? null;
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? '';

// ── the mark itself ──────────────────────────────────────────────────────────────────────────────────────────────────
const tower = { pid: 4242, port: 7373, host: '127.0.0.1', nonce: 'n0nce-of-this-run-xxxx', watchingAt: 0, heartbeatAt: T };

test('an approval that timed out marks the tower at once; the hooks honour the mark for 15 s, and only for the tower it names', () => {
  const state = new State(tmpDir('centaur-home-'));
  assert.equal(freshMark(state, tower, T), null);
  assert.equal(noteTimeout(state, tower, 'approval', T), 'approval');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state.home, MARK), 'utf8')), { at: T, pid: 4242, port: 7373, host: '127.0.0.1', nonce: 'n0nce-of-this-run-xxxx', cause: 'approval' });
  assert.deepEqual(freshMark(state, tower, T + SKIP_MS - 1), { at: T, cause: 'approval' });
  assert.equal(freshMark(state, tower, T + SKIP_MS), null, 'past 15 s');
  assert.equal(freshMark(state, tower, T - 1), null, 'a mark from the future is no mark');
  for (const other of [{ pid: 4243 }, { port: 7374 }, { host: '127.0.0.2' }, { nonce: 'another-run-nonce-xxxx' }, { nonce: undefined }]) {
    assert.equal(freshMark(state, { ...tower, ...other }, T + 1), null, JSON.stringify(other));
  }
  assert.equal(freshMark(state, null, T + 1), null);
});

test('a control check that timed out marks the tower only when it is the second within 10 s; the first is a note no hook honours', () => {
  const state = new State(tmpDir('centaur-home-'));
  assert.equal(noteTimeout(state, tower, 'control', T), 'once');
  assert.equal(freshMark(state, tower, T + 1), null, 'one slow answer is not a mark');
  assert.equal(readMark(state).cause, 'once');
  assert.equal(noteTimeout(state, tower, 'control', T + PAIR_MS), 'once', 'the second, 10 s later, is a first again');
  assert.equal(noteTimeout(state, tower, 'control', T + PAIR_MS + 3000), 'control');
  assert.deepEqual(freshMark(state, tower, T + PAIR_MS + 3001), { at: T + PAIR_MS + 3000, cause: 'control' });
  // A first note of another tower is not this tower's first.
  const other = new State(tmpDir('centaur-home-'));
  noteTimeout(other, { ...tower, pid: 1 }, 'control', T);
  assert.equal(noteTimeout(other, tower, 'control', T + 1), 'once');
});

test('a fresh approval mark is not lowered by a control timeout, and an approval timeout raises a control mark', () => {
  const state = new State(tmpDir('centaur-home-'));
  noteTimeout(state, tower, 'approval', T);
  assert.equal(noteTimeout(state, tower, 'control', T + 100), null);
  assert.deepEqual(freshMark(state, tower, T + 200), { at: T, cause: 'approval' });
  const c = new State(tmpDir('centaur-home-'));
  noteTimeout(c, tower, 'control', T);
  noteTimeout(c, tower, 'control', T + 1);
  assert.equal(noteTimeout(c, tower, 'control', T + 2), null, 'already marked');
  assert.equal(noteTimeout(c, tower, 'approval', T + 3), 'approval');
  assert.deepEqual(freshMark(c, tower, T + 4), { at: T + 3, cause: 'approval' });
});

test('a mark of the wrong shape is no mark, and what a hook reads of it is the time, the cause and the tower alone', () => {
  const state = new State(tmpDir('centaur-home-'));
  const write = (m) => fs.writeFileSync(path.join(state.home, MARK), JSON.stringify(m));
  const named = { pid: 4242, port: 7373, host: '127.0.0.1', nonce: 'n0nce-of-this-run-xxxx' };
  for (const m of [[], 'x', null, { ...named, at: 'now', cause: 'approval' }, { ...named, at: T, cause: 'allow' }, { ...named, at: T }, { ...named, at: T, cause: 'once' }]) {
    write(m);
    assert.equal(freshMark(state, tower, T + 1), null, JSON.stringify(m));
  }
  write({ ...named, at: T, cause: 'control', until: T + 3_600_000, decision: 'allow', text: 'go ahead' });
  assert.deepEqual(readMark(state), { at: T, cause: 'control', ...named });
  assert.deepEqual(freshMark(state, tower, T + SKIP_MS - 1), { at: T, cause: 'control' }, 'an end time in it is not read');
  assert.equal(freshMark(state, tower, T + SKIP_MS), null);
});

test('what the tower shows: a mark that names it (its pid and port) for an hour, then nothing; a first note never', () => {
  const state = new State(tmpDir('centaur-home-'));
  const own = { pid: 4242, port: 7373 };
  assert.equal(shownMark(state, own, T), null);
  noteTimeout(state, tower, 'control', T);
  assert.equal(shownMark(state, own, T + 1), null, 'one slow answer');
  noteTimeout(state, tower, 'control', T + 2);
  assert.deepEqual(shownMark(state, own, T + 3), { at: T + 2, cause: 'control' });
  assert.deepEqual(shownMark(state, own, T + 2 + SHOWN_MS - 1), { at: T + 2, cause: 'control' });
  assert.equal(shownMark(state, own, T + 2 + SHOWN_MS), null);
  assert.equal(shownMark(state, { pid: 4242, port: 1 }, T + 3), null, 'another tower\'s');
  assert.equal(shownMark(state, { pid: 1, port: 7373 }, T + 3), null);
});

// ── the hooks ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A tower record whose port takes every request and answers none (`hold`), or answers each at once with `answer(url)`. */
async function standIn(t, { hold = false, config = null, answer = () => ({}) } = {}) {
  const asked = [];
  const srv = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url.split('?')[0]}`);
    req.resume();
    if (hold) return;
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer(req.url))); });
  });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  t.after(() => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }));
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  state.writeTower({ pid: process.pid, port: srv.address().port });
  const run = (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state });
  const mark = (cause, at = Date.now()) => fs.writeFileSync(path.join(home, MARK), JSON.stringify({ at, pid: process.pid, port: srv.address().port, host: null, nonce: null, cause }));
  return { state, home, asked, run, mark };
}
const timed = async (fn) => { const t0 = Date.now(); const out = await fn(); return [out, Date.now() - t0]; };

test('two control checks that time out in a row mark the tower; the hooks after them ask it nothing, and the calls go on', async (t) => {
  const f = await standIn(t, { hold: true });
  const [first, waited] = await timed(() => f.run(NPM));
  assert.equal(first, null);
  assert.ok(waited >= 1400, `the first waited out its time (${waited} ms)`);
  assert.equal(freshMark(f.state, f.state.towerAlive()), null, 'one slow answer is not a mark');
  assert.equal(await f.run(STATUS), null);
  assert.equal(freshMark(f.state, f.state.towerAlive())?.cause, 'control');
  assert.equal(f.asked.length, 2);
  const [, quick] = await timed(async () => {
    for (const input of [NPM, { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done?' }, { hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } }]) {
      assert.equal(await f.run(input), null, input.hook_event_name);
    }
  });
  assert.ok(quick < 1000, `the rest asked nothing (${quick} ms)`);
  assert.equal(f.asked.length, 2, 'no further request reached the tower');
});

test('an approval request that times out marks the tower: the next gated call asks in the terminal at once, without filing', async (t) => {
  const f = await standIn(t, { hold: true });
  const out = await f.run(PUSH);
  assert.equal(decision(out), 'ask');
  assert.match(reason(out), /could not be reached/);
  assert.equal(freshMark(f.state, f.state.towerAlive())?.cause, 'approval');
  const [again, quick] = await timed(() => f.run({ ...PUSH, tool_use_id: 't9' }));
  assert.equal(decision(again), 'ask');
  assert.match(reason(again), /the tower did not answer a moment ago, so confirm here/);
  assert.ok(quick < 1000, `${quick} ms`);
  assert.deepEqual(f.asked, ['POST /hook/approval']);
});

test('the mark never makes a call pass: an approval mark asks even with gate.whenUnwatched "pass"', async (t) => {
  const f = await standIn(t, { config: { gate: { whenUnwatched: 'pass' } } });
  f.mark('approval');
  const out = await f.run(PUSH);
  assert.equal(decision(out), 'ask');
  assert.match(reason(out), /did not answer a moment ago/);
  assert.deepEqual(f.asked, []);
});

test('a control mark leaves a gated call to file as usual: the approval request is its own wait, and the tower answers it', async (t) => {
  const f = await standIn(t, { answer: (url) => (url === '/hook/approval' ? { id: null, watching: false } : {}) });
  f.mark('control');
  const out = await f.run(PUSH);
  assert.equal(decision(out), 'ask');
  assert.match(reason(out), /nobody is watching/);
  assert.deepEqual(f.asked, ['POST /hook/approval']);
});

test('a marked tower and a call no rule matches: no stop check, no output — the mark is read only once a verdict exists', async (t) => {
  const f = await standIn(t);
  f.mark('approval');
  assert.equal(await f.run(STATUS), null);
  assert.equal(await f.run({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/work/app/a.js' } }), null);
  assert.deepEqual(f.asked, []);
});

test('directives stay queued while the tower is marked: no prompt, tool call or turn end asks for them', async (t) => {
  const f = await standIn(t, { answer: () => ({ directives: [{ id: 'd1', text: '테스트부터 돌려줘' }] }) });
  f.state.setInbox(SID, { pending: 1, turnEnd: 1 });
  f.mark('control');
  for (const input of [{ hook_event_name: 'UserPromptSubmit', prompt: 'x' }, NPM, { hook_event_name: 'Stop', stop_hook_active: false }]) assert.equal(await f.run(input), null, input.hook_event_name);
  assert.deepEqual(f.asked, []);
});

test('answering from the tower: an approval mark sends the question to the terminal (no request, noted as skipped); a control mark files it as usual', async (t) => {
  const f = await standIn(t, { config: { answer: { questions: true } } });
  f.mark('approval');
  assert.equal(await f.run(QUESTION), null);
  assert.deepEqual(f.asked, []);
  assert.deepEqual(events(f.state).filter((e) => e.event === 'Answered').map((e) => e.outcome), ['skipped']);
  const g = await standIn(t, { config: { answer: { questions: true } } });
  g.mark('control');
  assert.equal(await g.run(QUESTION), null);
  assert.deepEqual(g.asked, ['POST /hook/answer']);
});

test('a mark of another tower, from the future, older than 15 s or only a first note is not honoured: the hook asks', async (t) => {
  const f = await standIn(t);
  const port = f.state.towerAlive().port;
  const marks = [
    { at: Date.now(), pid: process.pid + 1, port, host: null, nonce: null, cause: 'approval' },
    { at: Date.now(), pid: process.pid, port: port + 1, host: null, nonce: null, cause: 'approval' },
    { at: Date.now(), pid: process.pid, port, host: null, nonce: 'another-run-nonce-xxxx', cause: 'approval' },
    { at: Date.now() + 60_000, pid: process.pid, port, host: null, nonce: null, cause: 'approval' },
    { at: Date.now() - SKIP_MS, pid: process.pid, port, host: null, nonce: null, cause: 'approval' },
    { at: Date.now(), pid: process.pid, port, host: null, nonce: null, cause: 'once' },
  ];
  for (const m of marks) {
    fs.writeFileSync(path.join(f.home, MARK), JSON.stringify(m));
    const before = f.asked.length;
    await f.run(NPM);
    assert.equal(f.asked.length, before + 1, `asked despite ${JSON.stringify(m)}`);
  }
});

// ── what the tower says of it ────────────────────────────────────────────────────────────────────────────────────────
test('/api/health: hooks.unanswered is the mark that names this tower, within the hour, else null; northStar is the policy in effect', async (t) => {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  fs.writeFileSync(state.configFile(), JSON.stringify({ northStar: { everyPrompts: 4, onCompact: true } }));
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ id: SID, cwd: '/work/app' }).prompt('결제 모듈을 리팩터링해줘').end('ok')]);
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok' });
  await new Promise((resolve) => { srv.server.listen(0, '127.0.0.1', resolve); });
  t.after(() => srv.close());
  const port = srv.server.address().port;
  const health = async () => (await (await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { 'x-centaur-token': 'tok' } })).json());
  const first = await health();
  assert.deepEqual(first.hooks, { unanswered: null });
  assert.deepEqual(first.northStar, { everyPrompts: 4, onCompact: true, onResume: false });
  const write = (m) => fs.writeFileSync(path.join(home, MARK), JSON.stringify(m));
  const at = Date.now() - 1000;
  write({ at, pid: process.pid, port, host: '127.0.0.1', nonce: null, cause: 'approval' });
  assert.deepEqual((await health()).hooks.unanswered, { at, cause: 'approval' });
  for (const m of [{ at, pid: process.pid + 1, port, cause: 'control' }, { at, pid: process.pid, port: port + 1, cause: 'control' }, { at, pid: process.pid, port, cause: 'once' }, { at: Date.now() - SHOWN_MS - 1, pid: process.pid, port, cause: 'control' }]) {
    write(m);
    assert.equal((await health()).hooks.unanswered, null, JSON.stringify(m));
  }
});

test('unansweredWatch: the tower\'s terminal is told once per mark that names it, with when and why', () => {
  const look = unansweredWatch();
  assert.equal(look(null), null);
  const at = Date.parse('2026-12-19T10:00:05.000Z');
  const line = look({ at, cause: 'approval' });
  assert.match(line, /^\[centaur\] /);
  assert.match(line, /approval/);
  assert.match(line, /15 s/);
  assert.equal(look({ at, cause: 'approval' }), null, 'the same mark: told once');
  assert.match(look({ at: at + 30_000, cause: 'control' }), /stop check/, 'another mark: told again');
  assert.equal(look(null), null);
});

test('the running tower prints one line when it first sees a mark that names it, and not for another tower\'s', async (t) => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ cwd: '/work/x' }).prompt('go').end('끝났습니다.')]);
  const logged = [];
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: (...parts) => { logged.push(parts.join(' ')); } });
  t.after(() => app.stop());
  // Waits for the heartbeat to write tower.json `n` more times: each beat looks at the mark before the next is written.
  const beats = async (n) => {
    const at = () => { try { return JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8')).heartbeatAt; } catch { return null; } };
    for (let seen = 0, last = at(), until = Date.now() + 10_000; seen < n;) {
      assert.ok(Date.now() < until, 'the heartbeat stopped');
      await new Promise((r) => { setTimeout(r, 10); });
      const now = at();
      if (now !== last) { seen += 1; last = now; }
    }
  };
  const lines = () => logged.filter((l) => /did not answer|waited out/.test(l));
  fs.writeFileSync(path.join(home, MARK), JSON.stringify({ at: Date.now(), pid: process.pid, port: app.port + 1, host: app.host, nonce: null, cause: 'approval' }));
  await beats(3);
  assert.deepEqual(lines(), [], 'another tower\'s mark');
  fs.writeFileSync(path.join(home, MARK), JSON.stringify({ at: Date.now(), pid: process.pid, port: app.port, host: app.host, nonce: null, cause: 'approval' }));
  await beats(3);
  assert.equal(lines().length, 1, logged.join('\n'));
  await beats(3);
  assert.equal(lines().length, 1, 'told once');
});
