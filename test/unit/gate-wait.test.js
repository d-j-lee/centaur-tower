// How long a gated call waits for the human in the tower (D107, owner decision 2): 20 s by default, then Claude
// Code's own prompt in the terminal. One number in one place: every fallback that used to say 120 reads the policy's
// default (src/store/state.js DEFAULT_CONFIG). Answering from the tower keeps its own 120 s (answer.timeoutSec).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State, DEFAULT_CONFIG } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { handleHook } from '../../src/hooks/hook.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '12121212-aaaa-4bbb-8ccc-0000000000g1';
const PUSH = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'git push --force origin main' } };

test('the gate waits 20 s by default, and answering keeps its 120 s', () => {
  assert.equal(DEFAULT_CONFIG.gate.timeoutSec, 20);
  assert.equal(DEFAULT_CONFIG.answer.timeoutSec, 120);
});

/** A state directory whose tower is a stub nobody watches, and the bodies of the approval requests it was sent. */
async function filed(t) {
  const bodies = [];
  const srv = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/hook/approval') bodies.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/hook/approval' ? { id: null, watching: false } : {}));
  });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  t.after(() => new Promise((r) => { srv.close(r); }));
  const state = new State(tmpDir('centaur-home-'));
  state.writeTower({ pid: process.pid, port: srv.address().port });
  return { state, bodies };
}

test('the approval request a gated call files says the wait it will keep: the default when the policy says none', async (t) => {
  const { state, bodies } = await filed(t);
  await handleHook({ session_id: SID, cwd: '/work/app', ...PUSH }, { state });
  fs.writeFileSync(state.configFile(), JSON.stringify({ gate: { timeoutSec: 45 } }));
  await handleHook({ session_id: SID, cwd: '/work/app', ...PUSH, tool_use_id: 't2' }, { state });
  assert.deepEqual(bodies.map((b) => b.timeoutSec), [20, 45]);
});

test('the approval request a gated call files names the call: the hook input\'s tool_use_id in the form the desk keeps, null when there is none or it has another', async (t) => {
  const { state, bodies } = await filed(t);
  const { tool_use_id, ...unnamed } = PUSH;
  for (const input of [PUSH, unnamed, { ...PUSH, tool_use_id: 7 }, { ...PUSH, tool_use_id: '' }, { ...PUSH, tool_use_id: 'toolu_sub', agent_id: 'a1' },
    { ...PUSH, tool_use_id: 'x'.repeat(128) }, { ...PUSH, tool_use_id: 'x'.repeat(129) }, { ...PUSH, tool_use_id: 'a b' }, { ...PUSH, tool_use_id: 't1\n' }]) {
    await handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state });
  }
  assert.deepEqual(bodies.map((b) => [b.toolUseId, b.agentId]), [['t1', null], [null, null], [null, null], [null, null], ['toolu_sub', 'a1'], ['x'.repeat(128), null], [null, null], [null, null], [null, null]]);
});

test('a request that names no usable wait is held for the default gate wait, at the route and at the desk', async (t) => {
  const state = new State(tmpDir('centaur-home-'));
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ id: SID, cwd: '/work/app' }).prompt('결제 모듈을 리팩터링해줘').end('ok')]);
  const desk = new Desk({ state });
  const at = desk.requestApproval({ sessionId: SID, tool: 'Bash', command: 'x', rule: 'r' });
  assert.equal(at.timeoutSec, 20);
  assert.equal(at.deadline - at.requestedAt, 20_000);
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok' });
  await new Promise((resolve) => { srv.server.listen(0, '127.0.0.1', resolve); });
  t.after(() => srv.close());
  desk.markWatching({ kind: 'page', id: 'p1', label: '페이지' });
  for (const timeoutSec of [undefined, 'soon', 0, -3]) {
    const res = await fetch(`http://127.0.0.1:${srv.server.address().port}/hook/approval`, {
      method: 'POST', headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: SID, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', timeoutSec }),
    });
    assert.ok(res.ok, `${res.status}`);
    const { id } = await res.json();
    assert.ok(id, JSON.stringify(timeoutSec));
    const a = desk.getApproval(id);
    assert.equal(a.timeoutSec, 20, JSON.stringify(timeoutSec));
    desk.withdrawApproval(id, 'test');
  }
});

test('a heartbeat far ahead of this PC\'s clock: while the tower\'s process runs a gated call still asks; once it is gone the gate says nothing, as with no tower, and nothing is sent to the port it had; one a little ahead is read by its age alone', async (t) => {
  const { state, bodies } = await filed(t);
  const { port } = state.towerAlive();
  const ahead = Date.now() + 3_600_000;
  const call = () => handleHook({ session_id: SID, cwd: '/work/app', ...PUSH }, { state });
  state.writeTower({ pid: process.pid, port }, ahead);
  assert.equal((await call()).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(bodies.length, 1);
  const gone = { pid: 2 ** 22 + 12345, port };
  state.writeTower(gone, ahead);
  assert.equal(await call(), null);
  assert.equal(bodies.length, 1);
  // Ahead by less than the 20 s a heartbeat goes stale in: the process is not looked at, since a hook that cannot see it
  // (another pid namespace on the same state folder) would take a running tower for none.
  state.writeTower(gone, Date.now() + 10_000);
  assert.equal((await call()).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(bodies.length, 2);
});
