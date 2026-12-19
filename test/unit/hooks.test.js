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
import { handleHook, call } from '../../src/hooks/hook.js';
import { wakeText } from '../../src/core/wake.js';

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
  return { ...out, desk, index, beat, root, f, port: srv.server.address().port, transcript: path.join(root, 'projects', encodeCwd('/work/app'), `${SID}.jsonl`) };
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

const npmTest = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } };

test('a directive reaches the main loop at its next tool call that passes, carrying its marker, as context alone (D_NEW_hooks)', async (t) => {
  const e = await env(t, { tower: true });
  const d = e.desk.queueDirective(SID, '테스트부터 돌려줘');
  assert.equal(await e.run({ ...npmTest, agent_id: 'sub1', tool_use_id: 't0' }), null, 'subagents never receive the human\'s directives');
  const out = await e.run({ ...npmTest, tool_use_id: 't1' });
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: out.hookSpecificOutput.additionalContext } }, 'no decision: the call goes on (rule 6)');
  const text = out.hookSpecificOutput.additionalContext;
  assert.ok(text.includes(`[centaur:directive:${d.id}]`) && text.includes('테스트부터 돌려줘'));
  assert.deepEqual([e.desk.listDirectives(SID)[0].status, e.desk.listDirectives(SID)[0].via], ['claimed', 'PreToolUse']);
  assert.equal(await e.run({ ...npmTest, tool_use_id: 't2' }), null, 'it is handed out once');
  // Any call that passes takes them: a subagent's start, an MCP call, a question while answering is off.
  for (const [i, input] of [
    { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: 'x', prompt: 'y', subagent_type: 'general-purpose' } },
    { hook_event_name: 'PreToolUse', tool_name: 'mcp__github__get_me', tool_input: {} },
    { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [] } },
  ].entries()) {
    const next = e.desk.queueDirective(SID, `그다음 ${i}`);
    const got = await e.run({ ...input, tool_use_id: `u${i}` });
    assert.equal(got?.hookSpecificOutput?.permissionDecision, undefined, input.tool_name);
    assert.ok(got.hookSpecificOutput.additionalContext.includes(`[centaur:directive:${next.id}]`), input.tool_name);
  }
});

test('a call the gate asks about takes no directive: a decision never carries context, and the items wait for a call that passes', async (t) => {
  const e = await env(t, { tower: true });
  const d = e.desk.queueDirective(SID, '테스트부터 돌려줘');
  const out = await e.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't9', tool_input: { command: 'git push --force origin main' } });
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask', 'nobody watches: back to the terminal');
  assert.equal(out.hookSpecificOutput.additionalContext, undefined);
  assert.equal(e.desk.getDirective(SID, d.id).status, 'pending');
  assert.ok((await e.run({ ...npmTest, tool_use_id: 't10' })).hookSpecificOutput.additionalContext.includes(d.id));
});

test('directives.midTurn off: a tool call takes no directive, and the next prompt does', async (t) => {
  const e = await env(t, { tower: true, config: { directives: { midTurn: false } } });
  const d = e.desk.queueDirective(SID, '테스트부터 돌려줘');
  assert.equal(await e.run({ ...npmTest, tool_use_id: 't1' }), null);
  assert.equal(e.desk.getDirective(SID, d.id).status, 'pending');
  const next = await e.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: e.transcript });
  assert.ok(next.hookSpecificOutput.additionalContext.includes(d.id));
});

test('a directive claimed at a tool call is delivered only when its marker shows in the transcript: one that never lands stays claimed (PreToolUse context is documented, not measured)', async (t) => {
  const e = await env(t, { tower: true });
  const d = e.desk.queueDirective(SID, '테스트부터 돌려줘');
  assert.ok((await e.run({ ...npmTest, tool_use_id: 't1' })).hookSpecificOutput.additionalContext.includes(d.id));
  e.f.tool('Bash', { command: 'npm test' }, { text: 'ok' });
  writeTree(e.root, [e.f]);
  await e.index.scan();
  assert.equal(e.desk.getDirective(SID, d.id).status, 'claimed', 'no marker in the transcript: claimed, never delivered');
  // The shape a context-giving hook leaves (GROUND-TRUTH §2, measured for PostToolBatch; for PreToolUse inferred).
  e.f.raw({ type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'PreToolUse', content: [`[centaur:directive:${d.id}]\n테스트부터 돌려줘`] } });
  writeTree(e.root, [e.f]);
  await e.index.scan();
  assert.equal(e.desk.getDirective(SID, d.id).status, 'delivered');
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

test('gate: the request says what allow does under the policy it was filed under, and keeps saying it when the policy changes', async (t) => {
  for (const [before, after] of [[true, false], [false, true]]) {
    const e = await env(t, { tower: true, config: { gate: { approveGrants: before } } });
    e.desk.markWatching(); e.beat();
    const api = async (p) => (await fetch(`http://127.0.0.1:${e.port}${p}`, { headers: { 'x-centaur-token': 'tok' } })).json();
    const pending = e.run(push);
    await waitFor(() => e.desk.pendingApprovals().length === 1);
    const { id } = e.desk.pendingApprovals()[0];
    fs.writeFileSync(e.state.configFile(), JSON.stringify({ gate: { approveGrants: after } }));
    assert.equal(e.state.config().gate.approveGrants, after);
    // As the tower serves it after the change: the overview's head, the list's head, the whole record.
    const served = [(await api('/api/overview')).approvals[0], (await api('/api/approvals')).pending[0], await api(`/api/approvals/${id}`)];
    assert.deepEqual(served.map((a) => [a.id, a.grants]), [[id, before], [id, before], [id, before]], `filed under approveGrants ${before}`);
    e.desk.decideApproval(id, 'allow');
    // What the request said is what the hook does: allow grants only when it was filed under approveGrants.
    assert.equal(decision(await pending), before ? 'allow' : null);
    const decided = (await api('/api/approvals')).decided.find((a) => a.id === id);
    const detail = (await api(`/api/sessions/${SID}`)).approvalsDecided.find((a) => a.id === id);
    assert.deepEqual([decided.grants, detail.grants], [before, before], 'a decided request still says what its allow did');
  }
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

// ── what reaches the gate (D88) ──────────────────────────────────────────────────────────────────────────
const AGENT_RULES = { gate: { extraRules: [{ id: 'agent-spawn', tool: 'Agent|Workflow', pattern: '.', why: '에이전트 시작' }] } };
const STARTS = [['Agent', { description: '배포', prompt: '스테이징에 배포해', subagent_type: 'general-purpose' }], ['Workflow', { name: 'release', input: { tag: 'v2' } }]];
const ANSWERS = [['AskUserQuestion', { questions: [{ question: '어느 쪽으로 할까요?', header: '방향', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }], ['ExitPlanMode', { plan: '1. 고친다\n2. 시험한다' }]];

test('gate: a rule the human wrote for agent and workflow starts asks the tower, reading the start\'s input, and a denial blocks it (D88)', async (t) => {
  for (const [tool, input] of STARTS) {
    const e = await env(t, { tower: true, config: AGENT_RULES });
    e.desk.markWatching(); e.beat();
    const pending = e.run({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: 'a1', tool_input: input });
    await waitFor(() => e.desk.pendingApprovals().length === 1);
    const a = e.desk.pendingApprovals()[0];
    assert.deepEqual([a.tool, a.rule, a.command], [tool, 'agent-spawn', JSON.stringify(input)], tool);
    e.desk.decideApproval(a.id, 'deny', '지금은 띄우지 마세요');
    const out = await pending;
    assert.equal(decision(out), 'deny', tool);
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /지금은 띄우지 마세요/);
  }
});

test('gate: an allowed agent start only steps aside (rule 6), and with no rule for it the start passes untouched', async (t) => {
  const e = await env(t, { tower: true, config: AGENT_RULES });
  e.desk.markWatching(); e.beat();
  const pending = e.run({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'a2', tool_input: STARTS[0][1] });
  await waitFor(() => e.desk.pendingApprovals().length === 1);
  e.desk.decideApproval(e.desk.pendingApprovals()[0].id, 'allow');
  assert.equal(await pending, null, 'Claude Code\'s own permission rules still decide');

  const f = await env(t, { tower: true });
  f.desk.markWatching(); f.beat();
  for (const [tool, input] of STARTS) assert.equal(await f.run({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: 'a3', tool_input: input }), null, tool);
  assert.equal(f.desk.recentApprovals().length + f.desk.pendingApprovals().length, 0, 'no built-in rule reads an agent start (D15)');
});

test('gate: the question and plan tools never reach the gate, even under a rule that names every tool — recorded, and nothing asked', async (t) => {
  const every = { gate: { timeoutSec: 1, extraRules: [{ id: 'everything', tool: '.*', pattern: '.', why: '모두' }] } };   // a short wait, should a request be filed
  const e = await env(t, { tower: true, config: every });
  e.desk.markWatching(); e.beat();
  for (const [tool, input] of ANSWERS) assert.equal(await e.run({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: `q-${tool}`, tool_input: input }), null, tool);
  assert.equal(e.desk.recentApprovals().length + e.desk.pendingApprovals().length, 0, 'no approval request was filed');
  const pre = events(e.state).filter((x) => x.event === 'PreToolUse');
  assert.deepEqual(pre.map((x) => [x.tool_name, x.tool_use_id, typeof x.input_hash]), ANSWERS.map(([tool]) => [tool, `q-${tool}`, 'string']), 'each call is still recorded');
  assert.ok(!JSON.stringify(pre).includes('어느 쪽으로') && !JSON.stringify(pre).includes('고친다'), 'never the question or the plan (rule 7)');
  // The same rule still reaches a tool the gate sees: the guard is the tool, not the rule.
  const pending = e.run({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'a4', tool_input: STARTS[0][1] });
  await waitFor(() => e.desk.pendingApprovals().length === 1);
  assert.equal(e.desk.pendingApprovals()[0].rule, 'everything');
  e.desk.decideApproval(e.desk.pendingApprovals()[0].id, 'deny');
  assert.equal(decision(await pending), 'deny');
});

test('gate: the hook stops the question and plan tools before the gate, not only gateCheck — the gate\'s policy is never read for them (D88)', async (t) => {
  // gateCheck refuses these tools too; this pins handleHook's own dispatch, the seam the stop check and answer() join later.
  const e = await env(t, { config: { gate: { extraRules: [{ id: 'everything', tool: '.*', pattern: '.' }] } } });
  const read = e.state.config.bind(e.state);
  const gateReads = [];
  let calling = null;
  e.state.config = () => new Proxy(read(), { get: (cfg, key) => { if (key === 'gate') gateReads.push(calling); return Reflect.get(cfg, key); } });
  for (const [tool, input] of [...ANSWERS, ...STARTS, ['Bash', { command: 'ls' }]]) {
    calling = tool;
    assert.equal(await e.run({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: `d-${tool}`, tool_input: input }), null, tool);
  }
  assert.deepEqual(gateReads, ['Agent', 'Workflow', 'Bash'], 'only the tools the gate sees reach gate(), which reads the gate policy first');
});

test('gate: with a tower up and no one watching, the dispatch still keeps the question and plan tools from gate() — the gated ones are asked at once (D88)', async (t) => {
  // The tower-up state is the only one where the gate decides anything, so the dispatch is pinned there too.
  const e = await env(t, { tower: true, config: { gate: { extraRules: [{ id: 'everything', tool: '.*', pattern: '.' }] } } });
  const read = e.state.config.bind(e.state);
  const gateReads = [];
  let calling = null;
  e.state.config = () => new Proxy(read(), { get: (cfg, key) => { if (key === 'gate') gateReads.push(calling); return Reflect.get(cfg, key); } });
  for (const [tool, input] of [...ANSWERS, ...STARTS, ['Bash', { command: 'ls' }]]) {
    calling = tool;
    const out = await e.run({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: `u-${tool}`, tool_input: input });
    assert.equal(decision(out), ANSWERS.some(([name]) => name === tool) ? null : 'ask', tool);
  }
  // The tower in this process shares the State and reads the gate policy again for each gated call.
  assert.deepEqual([...new Set(gateReads)], ['Agent', 'Workflow', 'Bash'], 'only the tools the gate sees reach gate()');
});

test('gate: with no tower running, agent starts and the answer tools pass as before, whatever the rules say', async (t) => {
  const e = await env(t, { config: { gate: { extraRules: [{ id: 'everything', tool: '.*', pattern: '.' }] } } });
  for (const [tool, input] of [...STARTS, ...ANSWERS, ['Bash', { command: 'git push --force origin main' }]]) {
    assert.equal(await e.run({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: 't1', tool_input: input }), null, tool);
  }
  assert.equal(events(e.state).filter((x) => x.event === 'PreToolUse').length, 5, 'every call recorded');
});

// ── Interrupt: newly registered, observed only (D86) ─────────────────────────────────────────────────────
test('Interrupt is recorded with its plain words only and answers nothing, with or without a tower', async (t) => {
  for (const tower of [false, true]) {
    const e = await env(t, { tower });
    assert.equal(await e.run({ hook_event_name: 'Interrupt', source: 'user', reason: 'stop', via: 'terminal' }), null);
    assert.equal(await e.run({ hook_event_name: 'Interrupt', source: 'system', reason: 'permission_denied', via: 'client', agent_id: 'sub1' }), null);
    assert.equal(await e.run({ hook_event_name: 'Interrupt', source: 'the user pressed Esc', reason: { why: 'x' }, via: 'sk-ant-secret', message: 'Interrupted by the user while editing secrets.txt' }), null);
    assert.equal(await e.run({ hook_event_name: 'Interrupt' }), null);
    const log = events(e.state).filter((x) => x.event === 'Interrupt');
    assert.deepEqual(log.map(({ event, agent_id, source, reason, via }) => ({ event, agent_id, source, reason, via })), [
      { event: 'Interrupt', agent_id: undefined, source: 'user', reason: 'stop', via: 'terminal' },
      { event: 'Interrupt', agent_id: 'sub1', source: 'system', reason: 'permission_denied', via: 'client' },
      { event: 'Interrupt', agent_id: undefined, source: null, reason: null, via: null },
      { event: 'Interrupt', agent_id: undefined, source: null, reason: null, via: null },
    ], `tower ${tower}`);
    const text = JSON.stringify(log);
    assert.ok(!text.includes('secret') && !text.includes('Esc') && !text.includes('message'), 'nothing but the listed words (rule 7)');
  }
});

test('Interrupt through the command line: exits 0 and prints nothing, even when the state directory cannot be written (rule 4)', () => {
  const home = tmpDir('centaur-home-');
  const blocked = path.join(tmpDir('centaur-home-'), 'not-a-directory');
  fs.writeFileSync(blocked, 'a file where the state directory should be');
  for (const dir of [home, blocked]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', 'Interrupt'], { input: JSON.stringify({ session_id: SID, hook_event_name: 'Interrupt', source: 'user', reason: 'stop', via: 'terminal' }), env: { ...process.env, CENTAUR_HOME: dir }, encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout], [0, ''], dir);
  }
  assert.equal(events(new State(home)).at(-1).event, 'Interrupt');
});

// ── the hook's HTTP call, shared with the waiter (D93) ────────────────────────────────────────────────────
test('call is exported: it reaches the tower the record names, with the hook\'s header, and refuses a record with no usable port', async (t) => {
  const e = await env(t, { tower: true });
  const tower = e.state.towerAlive();
  e.desk.queueDirective(SID, '테스트부터 돌려줘');
  const got = await call(tower, 'POST', '/hook/context', { sessionId: SID, via: 'PostToolBatch', want: { directives: true } });
  assert.deepEqual(got.directives.map((d) => d.text), ['테스트부터 돌려줘'], 'the hook\'s route answered: the call carried x-centaur-hook');
  await assert.rejects(call({ port: 0 }, 'GET', '/hook/approval/x'), /no usable port/);
  await assert.rejects(call(tower, 'GET', '/hook/approval/nope?wait=0'), (err) => err.status === 404);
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

// ── turn-end delivery at Stop (D35): the hook against the desk's route ──────────────────────────────
/** A hook environment whose tower serves the desk's routes (test/desk-door.js stands in for the door). */
async function deskEnv(t, { config = null } = {}) {
  const { deskDoor } = await import('../desk-door.js');
  const home = tmpDir('centaur-home-');
  const now = { t: Date.now() };
  const state = new State(home);
  if (config) { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(state.configFile(), JSON.stringify(config)); }
  const desk = new Desk({ state });
  const facts = { lastPromptTs: Date.now() - 60_000 };
  const index = { entries: new Map([[SID, {}]]), facts: (id) => (id === SID ? { ...facts } : null) };
  const door = deskDoor({ desk, state, index });
  const srv = await door.listen();
  t.after(() => srv.close());
  state.writeTower({ pid: process.pid, port: srv.port });
  return { state, home, desk, facts, now, run: (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state }) };
}
const stop = (active, last = '테스트를 모두 통과했습니다.') => ({ hook_event_name: 'Stop', stop_hook_active: active, last_assistant_message: last });

test('the context a hook hands over stays under Claude Code\'s 10,000 characters: many short items, and long ones beside a long north star', async (t) => {
  const e = await deskEnv(t);
  for (let i = 0; i < 50; i += 1) e.desk.queueDirective(SID, String(i % 10).repeat(180));
  const batch = (await e.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } })).hookSpecificOutput.additionalContext;
  const given = e.desk.listDirectives(SID).filter((d) => d.status === 'claimed').length;
  assert.ok(batch.length <= 10_000, `${batch.length} characters`);
  assert.ok(given > 1 && given < 50 && batch.split('[centaur:directive:').length - 1 === given, `${given} given`);

  // A prompt due for the north star (here: after a compaction) with a 4,000-character pin and two 4,000-character items.
  const f = await deskEnv(t);
  f.desk.setNorthStar(SID, '★'.repeat(4000));
  const [a, b] = ['가', '나'].map((c) => f.desk.queueDirective(SID, c.repeat(4000)));
  f.state.setMeta(SID, { reanchor: true });
  const text = (await f.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x' })).hookSpecificOutput.additionalContext;
  assert.ok(text.length <= 10_000, `${text.length} characters`);
  assert.ok(text.includes('★'.repeat(4000)) && text.includes(`[centaur:directive:${a.id}]`), 'the star and the first item go');
  assert.deepEqual([a, b].map((d) => f.desk.getDirective(SID, d.id).status), ['claimed', 'pending'], 'the second waits for the next hook');

  // Due for the north star with none at the tower: the hook reads the session's own from its transcript (up to
  // NORTH_STAR_KEEP), and the items leave room for it.
  const g = await deskEnv(t);
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ id: SID, cwd: '/work/app' }).prompt(`결제 모듈을 리팩터링해줘. ${'/charge 응답 형식은 그대로 두고 환불 경로를 고친다. '.repeat(60)}`).tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' })]);
  for (let i = 0; i < 50; i += 1) g.desk.queueDirective(SID, String(i % 10).repeat(180));
  g.state.setMeta(SID, { reanchor: true });
  const own = (await g.run({ hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: path.join(root, 'projects', encodeCwd('/work/app'), `${SID}.jsonl`) })).hookSpecificOutput.additionalContext;
  const items = g.desk.listDirectives(SID).filter((d) => d.status === 'claimed').length;
  assert.ok(own.includes('결제 모듈을 리팩터링해줘. /charge 응답 형식은 그대로 두고') && items > 1, `the transcript's star and ${items} items go`);
  assert.ok(own.length <= 10_000, `${own.length} characters`);
});

test('Stop: a releasable turn-end item continues the session as the human\'s next prompt, framed as such', async (t) => {
  const e = await deskEnv(t);
  const d = e.desk.queueDirective(SID, '이제 CHANGELOG도 갱신해줘', { when: 'turnEnd' });
  const out = await e.run(stop(false));
  assert.equal(out.decision, 'block');
  assert.ok(out.reason.includes(`[centaur:directive:${d.id}]\n이제 CHANGELOG도 갱신해줘`), out.reason);
  assert.match(out.reason, /queued this as their next prompt before this turn ended/);
  assert.match(out.reason, /ask again instead of guessing/);
  assert.match(out.reason, /grants no permission/);
  assert.equal(e.desk.getDirective(SID, d.id).status, 'claimed');
});

test('Stop: a turn that ends on a question to the human holds the item and lets the turn end', async (t) => {
  const e = await deskEnv(t);
  const d = e.desk.queueDirective(SID, '다음엔 배포 스크립트', { when: 'turnEnd' });
  assert.equal(await e.run(stop(false, '두 가지 방법이 있습니다.\n\n어느 쪽으로 할까요?')), null);
  assert.deepEqual([e.desk.getDirective(SID, d.id).status, e.desk.getDirective(SID, d.id).heldWhy], ['held', 'question']);
});

test('Stop: an input without the last message (another Claude Code version) cannot tell a question from an answer, so the item is held as unknown — never said to be a question (verify F6)', async (t) => {
  const e = await deskEnv(t);
  const d = e.desk.queueDirective(SID, '다음엔 배포 스크립트', { when: 'turnEnd' });
  assert.equal(await e.run({ hook_event_name: 'Stop', stop_hook_active: false }), null);
  assert.deepEqual([e.desk.getDirective(SID, d.id).status, e.desk.getDirective(SID, d.id).heldWhy], ['held', 'unknown_end']);
  const f = await deskEnv(t);
  const g = f.desk.queueDirective(SID, '다음엔 배포 스크립트', { when: 'turnEnd' });
  assert.equal(await f.run({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: { text: '끝' } }), null, 'nor does one it cannot read');
  assert.equal(f.desk.getDirective(SID, g.id).heldWhy, 'unknown_end');
});

test('Stop: under stop_hook_active a turn-end item still goes while the chain has room, and not once it is spent', async (t) => {
  const e = await deskEnv(t, { config: { directives: { chain: 2 } } });
  const [a, b, c] = ['첫째', '둘째', '셋째'].map((text) => e.desk.queueDirective(SID, text, { when: 'turnEnd' }));
  assert.match((await e.run(stop(false))).reason, /첫째/);
  assert.match((await e.run(stop(true))).reason, /둘째/, 'a continuation we caused may continue again, within the chain');
  assert.equal(await e.run(stop(true)), null, 'the chain is spent: the turn ends');
  assert.deepEqual([a, b, c].map((d) => e.desk.getDirective(SID, d.id).status), ['claimed', 'claimed', 'held']);
  assert.equal(e.desk.getDirective(SID, c.id).heldWhy, 'chain');
});

test('Stop: a now item is never delivered under stop_hook_active — the hook does not even ask, and drops one a tower hands it', async (t) => {
  const e = await deskEnv(t);
  const d = e.desk.queueDirective(SID, '지금 할 것');
  assert.equal(await e.run(stop(true)), null);
  assert.equal(e.desk.getDirective(SID, d.id).status, 'pending', 'the tower was not asked for it (only whether to stop, D85)');

  // A tower of another version that hands out now items whatever the hook says.
  const http = await import('node:http');
  const asked = [];
  const legacy = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    asked.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ directives: [{ id: 'old-1', text: '지금 할 것' }], northStar: null, watching: false }));
  });
  await new Promise((r) => legacy.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => legacy.close(r)));
  e.state.writeTower({ pid: process.pid, port: legacy.address().port });
  e.state.setInbox(SID, { pending: 1, turnEnd: 1 });
  assert.equal(await e.run(stop(true)), null, 'only a turn-end item may continue a continuation');
  assert.deepEqual(asked[0].want, { control: true, directives: false, turnEnd: true }, 'a tower that knows no turn-end items is not asked for now items: it would claim them for nothing');
  assert.equal((await e.run(stop(false))).decision, 'block', 'at the end of a human turn a now item still goes, as today');
  assert.deepEqual(asked[1].want, { control: true, directives: true, turnEnd: true });
});

test('Stop: under stop_hook_active the desk is asked for turn-end items only, and never claims a now item', async (t) => {
  const e = await deskEnv(t);
  const now = e.desk.queueDirective(SID, '지금 할 것');
  const end = e.desk.queueDirective(SID, '다음 프롬프트', { when: 'turnEnd' });
  assert.match((await e.run(stop(true))).reason, /다음 프롬프트/);
  assert.deepEqual([e.desk.getDirective(SID, now.id).status, e.desk.getDirective(SID, end.id).status], ['pending', 'claimed']);
});

test('Stop: nothing waiting, turn-end delivery switched off, or no tower — the hook stays silent', async (t) => {
  const e = await deskEnv(t, { config: { directives: { onStop: false } } });
  e.desk.queueDirective(SID, '다음 프롬프트', { when: 'turnEnd' });
  assert.equal(await e.run(stop(false)), null, 'directives.onStop is off');
  const f = await deskEnv(t);
  assert.equal(await f.run(stop(false)), null, 'nothing waits');
  f.desk.queueDirective(SID, '다음 프롬프트', { when: 'turnEnd' });
  assert.equal(await f.run({ ...stop(false), agent_id: 'sub1' }), null, 'a subagent\'s stop is not the session\'s');
  f.state.clearTower();
  assert.equal(await f.run(stop(false)), null, 'no tower');
  const g = await deskEnv(t, { config: { directives: { chain: 0 } } });
  g.desk.queueDirective(SID, '다음 프롬프트', { when: 'turnEnd' });
  assert.equal(await g.run(stop(false)), null, 'chain 0: no turn-end delivery');
});

test('Stop: the telemetry and the tower get a boolean for the last message, never its text', async (t) => {
  const e = await deskEnv(t);
  e.desk.queueDirective(SID, '다음 프롬프트', { when: 'turnEnd' });
  const secret = '배포 키는 sk-ant-api03-SECRETSECRET 입니다. 이대로 진행할까요?';
  await e.run(stop(false, secret));
  const log = fs.readFileSync(e.state.eventsFile(SID), 'utf8');
  assert.ok(!log.includes('SECRET') && !log.includes('진행할까요'), log);
  assert.deepEqual(JSON.parse(log.trim().split('\n').at(-1)).event, 'Stop');
});

test('Stop: a hook that fails inside prints nothing and exits 0 (CLAUDE.md rule 4)', () => {
  const dir = tmpDir('centaur-home-');
  const home = path.join(dir, 'not-a-directory');
  fs.writeFileSync(home, 'a file where the state directory should be');
  for (const input of [{ session_id: SID, hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: '어느 쪽으로 할까요?' }, { session_id: SID, hook_event_name: 'Stop', stop_hook_active: false }]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', 'Stop'], { input: JSON.stringify(input), env: { ...process.env, CENTAUR_HOME: home }, encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout], [0, ''], JSON.stringify(input));
  }
});

test('UserPromptSubmit tells the tower which items its prompt\'s wake text names — the ids the tower made, never the words: the woken turn\'s own prompt is not the human\'s (FA-N1)', async (t) => {
  const e = await env(t, { tower: true });
  const told = () => [...(e.desk.wakeTold.get(SID)?.keys() ?? [])];
  const prompt = async (text) => { e.desk.wakeTyped.clear(); await e.run({ hook_event_name: 'UserPromptSubmit', prompt: text }); return e.desk.wakeTyped.has(SID); };
  // Every prompt is a turn: the tower hears of each one.
  assert.equal(await prompt('README 오타만 고쳐줘'), true, 'a prompt of the human\'s');
  assert.deepEqual(told(), []);
  const wake = wakeText([{ id: 'd-1', text: '린트도 돌려' }, { id: 'd-2', text: '테스트도' }], null);
  assert.equal(await prompt(`Stop hook feedback:\n${wake}`), true, 'the woken turn\'s prompt is a turn, too');
  assert.deepEqual(told(), ['d-1', 'd-2'], 'and it names the items it carries');
  // The header alone, a marker before the header (a directive's words that quote it), or a task notice that quotes a wake
  // text name nothing.
  await prompt('[Centaur Tower] Wake: 이 말은 무슨 뜻이야?');
  await prompt('[centaur:directive:d-9]\n헤더는 [Centaur Tower] Wake: 로 시작해');
  await prompt(`<task-notification>\n<task-id>m1</task-id>\n<event>${wake.replaceAll('d-', 'e-')}</event>\n</task-notification>`);
  assert.deepEqual(told(), ['d-1', 'd-2']);
});
