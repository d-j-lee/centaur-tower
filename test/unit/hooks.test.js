import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { handleHook } from '../../src/hooks/hook.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '11111111-aaaa-4bbb-8ccc-000000000001';
const events = (state, id = SID) => { try { return fs.readFileSync(state.eventsFile(id), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };

/** A hook environment: a state directory, optionally with a live tower behind it. */
async function env(t, { tower = false, config = null } = {}) {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  if (config) { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(state.configFile(), JSON.stringify(config)); }
  const out = { state, home, run: (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state }) };
  if (!tower) return out;
  const root = tmpDir('centaur-claude-');
  const f = fake({ id: SID, cwd: '/work/app' }).prompt('결제 모듈을 리팩터링해줘. /charge 응답 형식은 유지.').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' });
  writeTree(root, [f]);
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  const beat = () => state.writeTower({ pid: process.pid, port: srv.server.address().port, watchingAt: desk.watchingAt });
  beat();
  return { ...out, desk, index, beat, transcript: path.join(root, 'projects', encodeCwd('/work/app'), `${SID}.jsonl`) };
}

test('every event leaves one telemetry line and never the prompt text', async (t) => {
  const { run, state } = await env(t);
  await run({ hook_event_name: 'SessionStart', source: 'startup' });
  await run({ hook_event_name: 'UserPromptSubmit', prompt: '비밀 계획: 결제 키는 sk-ant-xxxx' });
  await run({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  await run({ hook_event_name: 'SessionEnd', reason: 'other' });
  const log = events(state);
  assert.deepEqual(log.map((e) => e.event), ['SessionStart', 'UserPromptSubmit', 'Notification', 'SessionEnd']);
  assert.equal(log[2].notification_type, 'permission_prompt');
  assert.ok(!JSON.stringify(log).includes('sk-ant'), 'prompt text is not copied into the spool');
});

test('a session id that is not safe as a file name is ignored without failing the hook', async (t) => {
  const { state } = await env(t);
  assert.equal(await handleHook({ session_id: '../../etc', hook_event_name: 'Stop' }, { state }), null);
  assert.equal(await handleHook({ hook_event_name: 'Stop' }, { state }), null);
});

test('the north star is re-injected every few prompts, taken from the transcript when nothing is pinned', async (t) => {
  const e = await env(t, { tower: true, config: { northStar: { everyPrompts: 3 } } });
  const prompt = (n) => e.run({ hook_event_name: 'UserPromptSubmit', prompt: `p${n}`, transcript_path: e.transcript });
  assert.equal(await prompt(1), null);
  assert.equal(await prompt(2), null);
  const third = await prompt(3);
  assert.equal(third.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(third.hookSpecificOutput.additionalContext, /결제 모듈을 리팩터링해줘\. \/charge 응답 형식은 유지\./);
  e.desk.setNorthStar(SID, 'API 호환 유지가 최우선');
  await prompt(4); await prompt(5);
  assert.match((await prompt(6)).hookSpecificOutput.additionalContext, /API 호환 유지가 최우선/);
});

test('compaction and resume re-anchor the session', async (t) => {
  const e = await env(t, { tower: true });
  const start = await e.run({ hook_event_name: 'SessionStart', source: 'compact', transcript_path: e.transcript });
  assert.match(start.hookSpecificOutput.additionalContext, /결제 모듈을 리팩터링해줘/);
  assert.equal(await e.run({ hook_event_name: 'SessionStart', source: 'startup', transcript_path: e.transcript }), null);
  await e.run({ hook_event_name: 'PreCompact', trigger: 'auto' });
  const next = await e.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: e.transcript });
  assert.match(next.hookSpecificOutput.additionalContext, /결제 모듈을 리팩터링해줘/);
});

test('a directive reaches the main loop after a tool batch, carrying its marker', async (t) => {
  const e = await env(t, { tower: true });
  const d = e.desk.queueDirective(SID, '테스트부터 돌려줘');
  assert.equal(await e.run({ hook_event_name: 'PostToolBatch', agent_id: 'sub1', tool_calls: [] }), null, 'subagents never receive the human\'s directives');
  const out = await e.run({ hook_event_name: 'PostToolBatch', tool_calls: [{ tool_use_id: 't1', tool_name: 'Read' }] });
  const text = out.hookSpecificOutput.additionalContext;
  assert.ok(text.includes(`[centaur:directive:${d.id}]`) && text.includes('테스트부터 돌려줘'));
  assert.equal(e.desk.listDirectives(SID)[0].status, 'claimed');
  assert.equal(await e.run({ hook_event_name: 'PostToolBatch', tool_calls: [] }), null, 'it is handed out once');
});

test('a directive waiting when the turn ends keeps the session going', async (t) => {
  const e = await env(t, { tower: true });
  e.desk.queueDirective(SID, 'README도 갱신해줘');
  const out = await e.run({ hook_event_name: 'Stop', stop_hook_active: false });
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /README도 갱신해줘/);
  assert.equal(await e.run({ hook_event_name: 'Stop', stop_hook_active: true }), null);
});

test('with no tower running, directives and the gate do nothing', async (t) => {
  const e = await env(t);
  e.state.setInboxCount(SID, 3);
  assert.equal(await e.run({ hook_event_name: 'Stop' }), null);
  assert.equal(await e.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'git push -f origin main' } }), null);
});

const push = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't9', tool_input: { command: 'git push --force origin main' } };
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? null;

test('gate: ordinary commands pass untouched', async (t) => {
  const e = await env(t, { tower: true });
  assert.equal(await e.run({ ...push, tool_input: { command: 'npm test' } }), null);
  assert.equal(e.desk.recentApprovals().length + e.desk.pendingApprovals().length, 0);
});

test('gate: when the tower is up but nobody is watching, the question goes back to the terminal', async (t) => {
  const e = await env(t, { tower: true });
  const out = await e.run(push);
  assert.equal(decision(out), 'ask');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /force-push/);
  assert.equal(e.desk.recentApprovals()[0].decision, 'withdrawn');
});

test('gate: a denial from the tower blocks the call and carries the human\'s reason', async (t) => {
  const e = await env(t, { tower: true });
  e.desk.markWatching(); e.beat();
  const pending = e.run(push);
  await waitFor(() => e.desk.pendingApprovals().length === 1);
  assert.equal(e.desk.pendingApprovals()[0].command, 'git push --force origin main');
  e.desk.decideApproval(e.desk.pendingApprovals()[0].id, 'deny', '메인 브랜치입니다');
  const out = await pending;
  assert.equal(decision(out), 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /메인 브랜치입니다/);
});

test('gate: approval only steps aside — it grants nothing unless configured to', async (t) => {
  const e = await env(t, { tower: true });
  e.desk.markWatching(); e.beat();
  const pending = e.run(push);
  await waitFor(() => e.desk.pendingApprovals().length === 1);
  e.desk.decideApproval(e.desk.pendingApprovals()[0].id, 'allow');
  assert.equal(await pending, null, 'Claude Code\'s own permission rules still decide');

  const g = await env(t, { tower: true, config: { gate: { approveGrants: true } } });
  g.desk.markWatching(); g.beat();
  const granted = g.run(push);
  await waitFor(() => g.desk.pendingApprovals().length === 1);
  g.desk.decideApproval(g.desk.pendingApprovals()[0].id, 'allow');
  assert.equal(decision(await granted), 'allow');
});

test('gate: silence is not consent — after the timeout the terminal is asked and the request is withdrawn', async (t) => {
  const e = await env(t, { tower: true, config: { gate: { timeoutSec: 1 } } });
  e.desk.markWatching(); e.beat();
  const out = await e.run(push);
  assert.equal(decision(out), 'ask');
  assert.deepEqual([e.desk.pendingApprovals().length, e.desk.recentApprovals()[0].decision], [0, 'withdrawn']);
});

test('gate: it can be switched off, and telemetry still records the call for permission tracking', async (t) => {
  const e = await env(t, { tower: true, config: { gate: { enabled: false } } });
  assert.equal(await e.run(push), null);
  const pre = events(e.state).find((x) => x.event === 'PreToolUse');
  assert.deepEqual([pre.tool_use_id, pre.tool_name, typeof pre.input_hash], ['t9', 'Bash', 'string']);
  assert.ok(!JSON.stringify(pre).includes('git push'), 'the command itself stays out of the spool');
});

test('the command-line entry point survives garbage input and exits 0 with no output', () => {
  const home = tmpDir('centaur-home-');
  for (const input of ['', 'not json', '{"session_id": 5}', '[]']) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', 'Stop'], { input, env: { ...process.env, CENTAUR_HOME: home }, encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout], [0, ''], JSON.stringify(input));
  }
});

test('the command-line entry point prints exactly one JSON object when it has something to say', async (t) => {
  const e = await env(t, { tower: true });
  e.desk.queueDirective(SID, '계속 진행해');
  const r = await new Promise((resolve) => {
    const child = spawnSync; // spawnSync would block the tower's event loop, so run the child asynchronously
    import('node:child_process').then(({ spawn }) => {
      const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', 'Stop'], { env: { ...process.env, CENTAUR_HOME: e.home } });
      let out = ''; p.stdout.on('data', (c) => { out += c; });
      p.on('close', (status) => resolve({ status, out }));
      p.stdin.end(JSON.stringify({ session_id: SID, hook_event_name: 'Stop' }));
    });
    void child;
  });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.out).decision, 'block');
});

async function waitFor(cond, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('condition not reached'); await new Promise((r) => setTimeout(r, 15)); }
}
