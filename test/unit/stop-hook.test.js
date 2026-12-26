// The hook's side of a stop (D85, C3, C17): while the tower runs it asks at every point, whatever the session's inbox
// says, and when a stop is live it answers that event's documented stop (hooks.md, document grade): a tool call denied
// and the turn ended, a permission check denied with interrupt, a Stop ended. It never fails the session (CLAUDE.md
// rule 4): a slow or broken tower is no stop, and an error inside exits 0. PostToolBatch is no longer registered
// (D103): a hook that is still handed it records it and does nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { handleHook } from '../../src/hooks/hook.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '77777777-aaaa-4bbb-8ccc-000000000007';
const STOP_REASON = '[Centaur Tower] The operator stopped this turn from the control tower.';
const STOP_DENY = 'Stopped in Centaur Tower: the operator stopped this turn. Do not retry this call; wait for the user.';
const events = (state) => { try { return fs.readFileSync(state.eventsFile(SID), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };

/** A hook environment with a live tower in this process (the real door, desk and index). */
async function towerEnv(t, { config = null } = {}) {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  const root = tmpDir('centaur-claude-');
  // At work now (a session the index sees resting ends an armed stop: C19).
  writeTree(root, [fake({ id: SID, cwd: '/work/app', start: Date.now() - 10_000 }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' })]);
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  state.writeTower({ pid: process.pid, port: srv.server.address().port });
  return { state, home, desk, run: (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state }) };
}

/** A tower that answers every /hook request with `answer(url, body)` and records what it was asked. */
async function fakeTower(t, answer = () => ({})) {
  const asked = [];
  const srv = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : null;
    asked.push({ method: req.method, url: req.url, body });
    const out = await answer(req.url, body, req, res);
    if (out === undefined) return;   // the answer holds the request
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(r)); });
  const state = new State(tmpDir('centaur-home-'));
  state.writeTower({ pid: process.pid, port: srv.address().port });
  return { state, asked, run: (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state }) };
}
const STOP = { directives: [], northStar: null, watching: false, held: [], control: { stop: { id: 's1', scope: 'main' } } };
const NONE = { directives: [], northStar: null, watching: false, held: [], control: { stop: null } };

const preStop = { continue: false, stopReason: STOP_REASON, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: STOP_DENY } };
const permStop = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: STOP_DENY, interrupt: true } } };
const turnStop = { continue: false, stopReason: STOP_REASON };

test('a live stop: each event answers its own documented stop — a tool call (shell, agent, question, a gated command; main and subagent), a permission check, the turn\'s end', async (t) => {
  const e = await towerEnv(t, { config: { gate: { extraRules: [{ id: 'agent-spawn', tool: 'Agent', pattern: '.' }] } } });
  e.desk.armStop(SID, { by: '페이지' });
  const cases = [
    [{ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } }, preStop],
    [{ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'git push --force origin main' } }, preStop],
    [{ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't3', tool_input: { description: '배포', prompt: 'x', subagent_type: 'general-purpose' } }, preStop],
    [{ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 't4', tool_input: { questions: [] } }, preStop],
    [{ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: { file_path: '/work/app/a.js' } }, permStop],
    [{ hook_event_name: 'PreToolUse', agent_id: 'a1b2', tool_name: 'Bash', tool_use_id: 't5', tool_input: { command: 'npm test' } }, preStop],
    [{ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: '끝났습니다.' }, turnStop],
  ];
  for (const [input, want] of cases) assert.deepEqual(await e.run(input), want, `${input.hook_event_name} ${input.tool_name ?? input.agent_id ?? ''}`);
  assert.equal(e.desk.pendingApprovals().length + e.desk.recentApprovals(Infinity).length, 0, 'nothing was filed for the human: the stop came first');
  const stopped = events(e.state).filter((x) => x.event === 'Stopped');
  assert.deepEqual(stopped.map((x) => [x.via, x.agent_id]), [['PreToolUse', undefined], ['PreToolUse', undefined], ['PreToolUse', undefined], ['PreToolUse', undefined], ['PermissionRequest', undefined], ['PreToolUse', 'a1b2'], ['Stop', undefined]], 'a Stopped line for each, the tower\'s own (D86)');
  assert.deepEqual([e.desk.stopOf(SID).appliedVia, e.desk.stopOf(SID).agentHits, e.desk.stopOf(SID).status, e.desk.stopOf(SID).endedBy], ['PreToolUse', 1, 'ended', 'stop']);
});

test('a live stop at Stop: no block, whatever the tower hands out — the turn-end item is held, not sent (two layers: the tower and the hook)', async (t) => {
  const e = await towerEnv(t);
  const d = e.desk.queueDirective(SID, '끝나면 문서도', { when: 'turnEnd' });
  e.desk.armStop(SID, { by: '페이지' });
  assert.deepEqual(await e.run({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: '끝났습니다.' }), turnStop);
  assert.deepEqual([e.desk.getDirective(SID, d.id).status, e.desk.getDirective(SID, d.id).heldWhy], ['held', 'stopped']);
  // A tower that hands out an item together with a stop: the hook still ends the turn.
  const f = await fakeTower(t, () => ({ ...STOP, directives: [{ id: 'x', text: '다음', when: 'turnEnd' }] }));
  f.state.setInbox(SID, { pending: 0, turnEnd: 1 });
  assert.deepEqual(await f.run({ hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: '끝' }), turnStop);
});

test('the hook asks at every point while the tower runs, whatever the inbox says — the human\'s stop does not depend on a file the session can write (critic 7)', async (t) => {
  const f = await fakeTower(t, () => NONE);
  f.state.setInbox(SID, { pending: 0, turnEnd: 0 });
  const inputs = [
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } },
    { hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: {} },
    { hook_event_name: 'PreToolUse', agent_id: 'a1', tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'npm test' } },
    { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: '끝' },
    { hook_event_name: 'UserPromptSubmit', prompt: 'x' },
    { hook_event_name: 'StopFailure', error: 'rate_limit' },
    { hook_event_name: 'Interrupt', source: 'user', reason: 'stop', via: 'terminal' },
  ];
  for (const input of inputs) assert.equal(await f.run(input), null, input.hook_event_name);
  const asked = f.asked.map((a) => [a.body.via, a.body.agentId ?? null, a.body.want.control === true, a.body.ended?.by ?? null]);
  assert.deepEqual(asked, [
    ['PreToolUse', null, true, null],
    ['PermissionRequest', null, true, null],
    ['PreToolUse', 'a1', true, null],
    ['Stop', null, true, 'stop'],
    ['UserPromptSubmit', null, true, 'prompt'],
    ['StopFailure', null, false, 'stopFailure'],
    ['Interrupt', null, false, 'interrupt'],
  ]);
  assert.deepEqual(f.asked.at(-1).body.ended, { by: 'interrupt', source: 'user', reason: 'stop' }, 'an Interrupt reports its listed words');
  // A subagent's Stop, StopFailure or Interrupt is not the session's turn: nothing is reported for it.
  const n = f.asked.length;
  for (const event of ['StopFailure', 'Interrupt']) await f.run({ hook_event_name: event, agent_id: 'a1' });
  await f.run({ hook_event_name: 'Stop', agent_id: 'a1' });
  assert.equal(f.asked.length, n);
});

test('with no tower running nothing is asked, and nothing stops', async () => {
  const state = new State(tmpDir('centaur-home-'));
  const run = (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state });
  for (const input of [
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } },
    { hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: {} },
    { hook_event_name: 'Stop', stop_hook_active: false },
  ]) assert.equal(await run(input), null, input.hook_event_name);
  assert.ok(!events(state).some((x) => x.event === 'Stopped'));
});

test('a tower that does not answer in time is no stop: the request is cut off, nothing is thrown, the call goes on (rule 4)', async (t) => {
  let held = 0;
  let cut = 0;
  const f = await fakeTower(t, (url, body, req) => { held += 1; req.socket.on('close', () => { cut += 1; }); return undefined; });
  assert.equal(await f.run({ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: {} }), null);
  assert.equal(await f.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } }), null);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([held, cut], [2, 2], 'both requests were cut off by the hook, not answered');
  // And one that answers with an error or with nonsense.
  const g = await fakeTower(t, () => ({ control: 'stop' }));
  assert.equal(await g.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } }), null);
  const h = await fakeTower(t, () => ({ control: { stop: 'yes' } }));
  assert.equal(await h.run({ hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: {} }), null, 'a stop that is not a record is none');
});

test('the gate waiting on the human: a stop settles the request, and the hook stops the turn there', async (t) => {
  const e = await towerEnv(t);
  e.desk.markWatching();
  const pending = e.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't9', tool_input: { command: 'git push --force origin main' } });
  const end = Date.now() + 3000;
  while (!e.desk.pendingApprovals().length) { if (Date.now() > end) throw new Error('no request filed'); await new Promise((r) => setTimeout(r, 15)); }
  e.desk.armStop(SID, { by: '페이지' });
  assert.deepEqual(await pending, preStop);
  assert.deepEqual([e.desk.stopOf(SID).status, e.desk.stopOf(SID).appliedVia], ['applied', 'approval']);
  assert.deepEqual(events(e.state).filter((x) => x.event === 'Stopped').map((x) => x.via), ['approval']);
  // A human's denial whose reason reads "stopped" stays a denial with that reason.
  const g = await towerEnv(t);
  g.desk.markWatching();
  const asked = g.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't9', tool_input: { command: 'git push --force origin main' } });
  const until = Date.now() + 3000;
  while (!g.desk.pendingApprovals().length) { if (Date.now() > until) throw new Error('no request filed'); await new Promise((r) => setTimeout(r, 15)); }
  g.desk.decideApproval(g.desk.pendingApprovals()[0].id, 'deny', 'stopped');
  const out = await asked;
  assert.deepEqual([out.continue, out.hookSpecificOutput.permissionDecision], [undefined, 'deny']);
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /Reason: stopped/);
});

test('a call whose id is far too long for a request goes by the gate as any other: filed for the human without the id, an allow and a deny reach the hook, and an armed stop is taken', async (t) => {
  const call = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'x'.repeat(300_000), tool_input: { command: 'git push --force origin main' } };
  const e = await towerEnv(t);
  e.desk.markWatching();
  for (const decision of ['allow', 'deny']) {
    let out;
    const answered = e.run(call).then((o) => { out = o; });
    const end = Date.now() + 3000;
    while (!e.desk.pendingApprovals().length && out === undefined) { if (Date.now() > end) throw new Error('no request filed'); await new Promise((r) => setTimeout(r, 15)); }
    assert.equal(out, undefined, `${decision}: the hook answered before anybody decided: ${JSON.stringify(out)}`);
    const [filed] = e.desk.pendingApprovals();
    assert.deepEqual([filed.command, filed.toolUseId], [call.tool_input.command, null]);
    e.desk.decideApproval(filed.id, decision, '');
    await answered;
    assert.equal(out?.hookSpecificOutput?.permissionDecision, decision === 'deny' ? 'deny' : undefined, decision);
  }
  e.desk.armStop(SID, { by: '페이지' });
  assert.deepEqual(await e.run(call), preStop);
  assert.deepEqual([e.desk.stopOf(SID).status, e.desk.stopOf(SID).appliedVia], ['applied', 'PreToolUse']);
});

test('Stop carries the stop_hook_active flag and the last message\'s key — the first 16 hex of its SHA-256 — never the message (rule 7, C17)', async (t) => {
  const f = await fakeTower(t, () => NONE);
  const secret = '배포 키는 sk-ant-api03-SECRETSECRET 입니다. 끝났습니다.';
  await f.run({ hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: secret });
  await f.run({ hook_event_name: 'Stop', stop_hook_active: false });
  const [first, second] = f.asked.map((a) => a.body);
  assert.deepEqual([first.stopActive, first.endKey], [true, crypto.createHash('sha256').update(secret).digest('hex').slice(0, 16)]);
  assert.deepEqual([second.stopActive, second.endKey], [false, null], 'no message: no key');
  assert.ok(!JSON.stringify(f.asked).includes('SECRET') && !JSON.stringify(events(f.state)).includes('SECRET'));
  // directives.onStop off still asks whether to stop (and asks for no item).
  const g = await fakeTower(t, () => STOP);
  fs.writeFileSync(g.state.configFile(), JSON.stringify({ directives: { onStop: false } }));
  assert.deepEqual(await g.run({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: '끝' }), turnStop);
  assert.deepEqual(g.asked[0].body.want, { control: true, directives: false, turnEnd: false });
});

test('PostToolBatch, which 0.5.3 does not register, is telemetry only: the tower is asked nothing, nothing is said, no tool ids are kept (D103)', async (t) => {
  const f = await fakeTower(t, () => STOP);
  f.state.setInbox(SID, { pending: 2, turnEnd: 1 });
  assert.equal(await f.run({ hook_event_name: 'PostToolBatch', tool_calls: [{ tool_use_id: 't1' }] }), null);
  assert.equal(await f.run({ hook_event_name: 'PostToolBatch', agent_id: 'a1', tool_calls: [{ tool_use_id: 't2' }] }), null);
  assert.equal(f.asked.length, 0, 'not a stop point any more, nor a claim point');
  assert.deepEqual(events(f.state).map(({ ts, ...x }) => x), [{ event: 'PostToolBatch' }, { event: 'PostToolBatch', agent_id: 'a1' }]);
  assert.ok(!events(f.state).some((x) => x.event === 'Stopped'));
});

test('Notification telemetry keeps the type as a plain word only (rule 7)', async (t) => {
  const f = await fakeTower(t, () => NONE);
  await f.run({ hook_event_name: 'Notification', notification_type: 'elicitation_dialog' });
  await f.run({ hook_event_name: 'Notification', notification_type: 'needs your OK: rm -rf /' });
  assert.deepEqual(events(f.state).filter((x) => x.event === 'Notification').map((x) => x.notification_type), ['elicitation_dialog', null]);
});

test('a mid-turn directive goes at a main-session tool call that passes, with the stop check in the same request; a subagent never gets one', async (t) => {
  const e = await towerEnv(t);
  const d = e.desk.queueDirective(SID, '테스트부터 돌려줘');
  const call = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } };
  assert.equal(await e.run({ ...call, agent_id: 'sub1', tool_use_id: 't1' }), null);
  assert.equal(e.desk.getDirective(SID, d.id).status, 'pending', 'a subagent takes nothing');
  const out = await e.run({ ...call, tool_use_id: 't2' });
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(out.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.ok(out.hookSpecificOutput.additionalContext.includes(`[centaur:directive:${d.id}]`));
  assert.deepEqual([e.desk.getDirective(SID, d.id).status, e.desk.getDirective(SID, d.id).via], ['claimed', 'PreToolUse']);
});

test('the passing path asks for directives only for the main session, only with items waiting and directives.midTurn on — and a stop wins over items handed with it', async (t) => {
  const items = { ...NONE, directives: [{ id: 'x1', text: '테스트부터' }] };
  const call = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } };
  const f = await fakeTower(t, () => items);
  f.state.setInbox(SID, { pending: 1, turnEnd: 0 });
  const out = await f.run(call);
  assert.deepEqual([f.asked[0].body.via, f.asked[0].body.want], ['PreToolUse', { control: true, directives: true }]);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.match(out.hookSpecificOutput.additionalContext, /\[centaur:directive:x1\]\n테스트부터/);
  assert.equal(await f.run({ ...call, agent_id: 'a1' }), null, 'a subagent says nothing of what any tower hands it');
  assert.equal(f.asked[1].body.want.directives, false);
  f.state.setInbox(SID, { pending: 0, turnEnd: 1 });
  await f.run(call);
  assert.equal(f.asked[2].body.want.directives, false, 'no now item waiting: the stop check alone (1.5 s)');
  const off = await fakeTower(t, () => NONE);
  fs.writeFileSync(off.state.configFile(), JSON.stringify({ directives: { midTurn: false } }));
  off.state.setInbox(SID, { pending: 1, turnEnd: 0 });
  await off.run(call);
  assert.equal(off.asked[0].body.want.directives, false, 'directives.midTurn off');
  const g = await fakeTower(t, () => ({ ...STOP, directives: [{ id: 'x2', text: '다음' }] }));
  g.state.setInbox(SID, { pending: 1, turnEnd: 0 });
  assert.deepEqual(await g.run(call), preStop);
});

test('a prompt whose count cannot be written still tells the tower that a new prompt came: a stop it holds ends with the turn it was asked for', async (t) => {
  const f = await fakeTower(t, () => NONE);
  fs.writeFileSync(f.state.configFile(), JSON.stringify({ northStar: { everyPrompts: 2 } }));
  fs.mkdirSync(path.join(f.state.sessionDir(SID), 'meta.json'), { recursive: true });   // a directory where the count should be
  assert.equal(await f.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x' }), null);
  assert.deepEqual(f.asked.map((a) => [a.body.via, a.body.ended]), [['UserPromptSubmit', { by: 'prompt' }]]);
});

test('the command line: every event exits 0 and prints at most one JSON object, even when the state directory cannot be written (rule 4)', () => {
  const blocked = path.join(tmpDir('centaur-home-'), 'not-a-directory');
  fs.writeFileSync(blocked, 'a file where the state directory should be');
  for (const input of [
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } },
    { hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: {} },
    { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: '끝' },
    { hook_event_name: 'StopFailure', error: 'server_error' },
    { hook_event_name: 'UserPromptSubmit', prompt: 'x' },
  ]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', input.hook_event_name], { input: JSON.stringify({ session_id: SID, ...input }), env: { ...process.env, CENTAUR_HOME: blocked }, encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout], [0, ''], input.hook_event_name);
  }
});

test('the command line against a tower with a live stop prints the stop and exits 0', async (t) => {
  const e = await towerEnv(t);
  e.desk.armStop(SID, { by: '페이지' });
  const out = await new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', 'PreToolUse'], { env: { ...process.env, CENTAUR_HOME: e.home, WT_SESSION: '' } });
    let text = ''; p.stdout.on('data', (c) => { text += c; });
    p.on('close', (status) => resolve({ status, text }));
    p.stdin.end(JSON.stringify({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } }));
  });
  assert.equal(out.status, 0);
  assert.deepEqual(JSON.parse(out.text), preStop);
});

test('SessionStart reports a resume — a session taken up again — so that a stop the tower holds ends with the turn it was asked for; a compaction mid-turn reports nothing (review 3), nor does a source that runs in the background (D103)', async (t) => {
  // startup, clear and fork are a session id of their own, so no stop can be waiting for them; and their hook runs in the
  // background (hooks/hooks.json), so a report could reach the tower after the first prompt and end a stop armed for it.
  const f = await fakeTower(t, () => NONE);
  for (const source of ['startup', 'clear', 'fork', 'something new']) {
    assert.equal(await f.run({ hook_event_name: 'SessionStart', source }), null, source);
    assert.equal(f.asked.length, 0, `${source}: the tower is asked nothing`);
  }
  for (const source of ['resume', 'compact']) await f.run({ hook_event_name: 'SessionStart', source });
  await f.run({ hook_event_name: 'SessionStart', source: 'resume', agent_id: 'a1' });
  assert.deepEqual(f.asked.filter((a) => a.body.ended).map((a) => [a.body.via, a.body.ended]), [['SessionStart', { by: 'start', source: 'resume' }]]);
  // A resume that re-anchors carries the report in the same request.
  const g = await fakeTower(t, () => ({ ...NONE, northStar: { text: '결제 모듈을 리팩터링', source: 'human', updatedAt: 1 } }));
  fs.writeFileSync(g.state.configFile(), JSON.stringify({ northStar: { onResume: true } }));
  const out = await g.run({ hook_event_name: 'SessionStart', source: 'resume' });
  assert.match(out.hookSpecificOutput.additionalContext, /결제 모듈을 리팩터링/);
  assert.deepEqual(g.asked.map((a) => [a.body.want.northStar, a.body.ended]), [[true, { by: 'start', source: 'resume' }]]);
  // Against the real tower: the armed stop ends, and the new process's first tool batch is not stopped.
  const e = await towerEnv(t);
  e.desk.armStop(SID, { by: '페이지' });
  const resumed = await e.run({ hook_event_name: 'SessionStart', source: 'resume' });
  assert.equal(resumed?.continue, undefined, 'a SessionStart is never stopped');
  assert.deepEqual([e.desk.stopOf(SID).status, e.desk.stopOf(SID).endedBy], ['ended', 'start']);
  assert.equal(await e.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } }), null);
  // A stop armed after a background source started the session is not ended by it.
  const g2 = await towerEnv(t);
  g2.desk.armStop(SID, { by: '페이지' });
  for (const source of ['startup', 'clear', 'fork']) assert.equal(await g2.run({ hook_event_name: 'SessionStart', source }), null, source);
  assert.equal(g2.desk.stopOf(SID).status, 'armed');
});

test('a Stop under a continuation asks for a turn-end item: it waits as long as any request for items does, not the stop check\'s 1.5 s (F5)', async (t) => {
  const f = await fakeTower(t, async (url, body) => {
    await new Promise((r) => setTimeout(r, 2000));
    return { ...NONE, directives: [{ id: 'd1', text: 'run the tests next', when: 'turnEnd' }] };
  });
  f.state.setInbox(SID, { pending: 0, turnEnd: 1 });
  const out = await f.run({ hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: '끝' });
  assert.deepEqual(f.asked[0].body.want, { control: true, directives: false, turnEnd: true });
  assert.equal(out?.decision, 'block');
  assert.match(out.reason, /run the tests next/);
});
