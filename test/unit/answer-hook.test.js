// Answering from the tower (D91), the hook's side: when the human turned a kind on, a question (AskUserQuestion) and a plan
// (ExitPlanMode) at PreToolUse and Claude Code's own permission check at PermissionRequest are held for the tower's answer,
// after the stop check (C3). The JSON is the hook's, built from the tool input it was handed (design-answer §3.4): the tower
// gives picks and decisions only. Off, nothing changes, byte for byte; no answer, any error, anything that does not fit is
// no output — the terminal asks. Telemetry carries the outcome word and the tower it asked, never a text (rule 7).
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
import { handleHook } from '../../src/hooks/hook.js';
import { inputHash } from '../../src/core/answer.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '99999999-aaaa-4bbb-8ccc-000000000009';
const QUESTIONS = [
  { question: 'Which colour?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false },
  { question: 'Which checks?', header: 'Checks', options: [{ label: 'lint' }, { label: 'test' }, { label: 'build' }], multiSelect: true },
];
const Q_INPUT = { questions: QUESTIONS };
const PLAN_INPUT = { plan: '## Refactor\n1. Extract the parser\n2. Test it', planFilePath: '/home/me/.claude/plans/refactor.md' };
const BASH_INPUT = { command: 'npm test', description: 'Run the tests' };
const ON = { answer: { questions: true, plans: true, permissions: true, timeoutSec: 30 } };
const OFF = { answer: { questions: false, plans: false, permissions: false, timeoutSec: 30 } };
const STOP_REASON = '[Centaur Tower] The operator stopped this turn from the control tower.';
const STOP_DENY = 'Stopped in Centaur Tower: the operator stopped this turn. Do not retry this call; wait for the user.';
const preStop = { continue: false, stopReason: STOP_REASON, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: STOP_DENY } };
const permStop = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: STOP_DENY, interrupt: true } } };

const events = (state) => { try { return fs.readFileSync(state.eventsFile(SID), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
const answered = (state) => events(state).filter((e) => e.event === 'Answered');
const question = (over = {}) => ({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q1', tool_input: Q_INPUT, permission_mode: 'default', ...over });
const plan = (over = {}) => ({ hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode', tool_use_id: 'toolu_p1', tool_input: PLAN_INPUT, permission_mode: 'plan', ...over });
const permission = (over = {}) => ({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: BASH_INPUT, permission_mode: 'default', ...over });

async function waitFor(cond, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('condition not reached'); await new Promise((r) => setTimeout(r, 10)); }
}

/** A hook environment: a state directory, with a live tower in this process unless `tower: false`. */
async function env(t, { tower = true, config = ON, noAuth = false } = {}) {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  const out = { state, home, run: (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state }) };
  if (!tower) return out;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ id: SID, cwd: '/work/app', start: Date.now() - 10_000 }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' })]);
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok', noAuth, log: () => {} });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  const port = srv.server.address().port;
  state.writeTower({ pid: process.pid, port });
  return { ...out, desk, index, port, page: () => desk.markWatching({ kind: 'page', id: 'page', label: 'page' }) };
}
/** Waits for the hook's request to stand at the desk, then decides it as the page would. */
async function decide(e, decision, extra = {}) {
  await waitFor(() => e.desk.pendingApprovals().length === 1);
  const a = e.desk.pendingApprovals()[0];
  return e.desk.decideApproval(a.id, decision, extra.note ?? '', { by: 'page', shownLength: AFFIRM.has(decision) ? a.length : 0, ...extra });
}
const AFFIRM = new Set(['answer', 'approve', 'allow']);

/** A tower that answers /hook/answer and GET /hook/approval with `answer(url, body)`, and records what it was asked. */
async function fakeTower(t, answer) {
  const asked = [];
  const srv = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : null;
    asked.push({ method: req.method, url: req.url, body });
    const got = await answer(req.url, body, asked);
    const [status, out] = Array.isArray(got) ? got : [200, got];
    res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); return new Promise((r) => srv.close(r)); });
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  fs.writeFileSync(state.configFile(), JSON.stringify(ON));
  state.writeTower({ pid: process.pid, port: srv.address().port });
  return { state, asked, port: srv.address().port, run: (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state }) };
}
/** A fake tower that files every answer request as `fake-1` and answers it with `decision(posted)`. */
const filing = (t, decision) => fakeTower(t, (url, body, asked) => {
  if (url === '/hook/answer') return { id: 'fake-1', watching: true, deadline: Date.now() + 30_000 };
  if (url.startsWith('/hook/approval/fake-1?')) { const posted = asked.find((a) => a.url === '/hook/answer').body; return { id: 'fake-1', kind: posted.kind, stop: false, note: '', toolUseId: posted.toolUseId, inputHash: posted.inputHash, ...decision(posted) }; }
  if (url.endsWith('/withdraw')) return { ok: true };
  return { directives: [], northStar: null, watching: true, held: [], control: { stop: null } };
});

// ── off: nothing changes ──────────────────────────────────────────────────────────────────────────────────────────
test('off (the default): every answer point gives what it gave before, byte for byte — nothing filed, no Answered line, the stop check as it was', async (t) => {
  for (const config of [null, OFF]) {
    const e = await env(t, { config });
    e.page();
    for (const input of [question(), plan(), permission(), permission({ tool_name: 'Write', tool_input: { file_path: '/work/app/a.js', content: 'x' } })]) {
      assert.equal(await e.run(input), null, `${JSON.stringify(config)} ${input.tool_name}`);
    }
    assert.deepEqual([e.desk.pendingApprovals().length, e.desk.recentApprovals().length, answered(e.state).length], [0, 0, 0], JSON.stringify(config));
    // A live stop: the same stop as before (the stop check still runs at every answer point).
    e.desk.armStop(SID, { by: 'page' });
    assert.deepEqual(await e.run(question({ tool_use_id: 'toolu_q2' })), preStop);
    assert.deepEqual(await e.run(permission()), permStop);
  }
  // One kind on leaves the other two as they were.
  const e = await env(t, { config: { answer: { questions: true } } });
  e.page();
  assert.equal(await e.run(plan()), null);
  assert.equal(await e.run(permission()), null);
  assert.deepEqual([e.desk.pendingApprovals().length, answered(e.state).length], [0, 0]);
});

test('off, the command line prints exactly what it printed before: nothing for a question with no stop, the stop for one with a live stop', async (t) => {
  const e = await env(t, { config: OFF });
  e.page();
  const cli = (input) => new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', input.hook_event_name], { env: { ...process.env, CENTAUR_HOME: e.home } });
    let out = ''; p.stdout.on('data', (c) => { out += c; });
    p.on('close', (status) => resolve({ status, out }));
    p.stdin.end(JSON.stringify({ session_id: SID, cwd: '/work/app', ...input }));
  });
  assert.deepEqual(await cli(question()), { status: 0, out: '' });
  assert.deepEqual(await cli(permission()), { status: 0, out: '' });
  e.desk.armStop(SID, { by: 'page' });
  const stopped = await cli(question({ tool_use_id: 'toolu_q3' }));
  assert.deepEqual([stopped.status, JSON.parse(stopped.out)], [0, preStop]);
});

// ── on: no tower, nobody who can answer, a card that cannot be drawn ──────────────────────────────────────────────
test('on, with no tower: no output, nothing asked, and the line says no_tower', async (t) => {
  const e = await env(t, { tower: false });
  assert.equal(await e.run(question()), null);
  assert.equal(await e.run(permission()), null);
  assert.deepEqual(answered(e.state).map((a) => [a.of, a.kind, a.outcome, a.id]), [['PreToolUse', 'question', 'no_tower', null], ['PermissionRequest', 'permission', 'no_tower', null]]);
});

test('on, with nobody watching: no output and no record at the desk — a turn-end item is never held for it (§3.5)', async (t) => {
  const e = await env(t);
  for (const input of [question(), plan(), permission()]) assert.equal(await e.run(input), null, input.tool_name);
  assert.deepEqual([e.desk.pendingApprovals().length, e.desk.recentApprovals().length], [0, 0]);
  assert.deepEqual(answered(e.state).map((a) => a.outcome), ['unwatched', 'unwatched', 'unwatched']);
  assert.equal(e.desk.turnFacts(SID).withdrawnSince, false);
});

test('only a console watching: a question or a plan is not filed (nobody there can answer it); a permission check is (C6)', async (t) => {
  const e = await env(t);
  e.desk.markWatching({ kind: 'console', id: 'c1', label: 'console' });
  assert.equal(await e.run(question()), null);
  assert.equal(await e.run(plan()), null);
  assert.equal(e.desk.pendingApprovals().length, 0);
  const pending = e.run(permission());
  await waitFor(() => e.desk.pendingApprovals().length === 1);
  assert.equal(e.desk.pendingApprovals()[0].kind, 'permission');
  await decide(e, 'handback');
  assert.equal(await pending, null);
});

test('a card no tower shows is not asked about: two questions with one text, a plan past 60,000 characters, the answer tools at PermissionRequest', async (t) => {
  const e = await env(t);
  e.page();
  assert.equal(await e.run(question({ tool_input: { questions: [QUESTIONS[0], QUESTIONS[0]] } })), null);
  assert.equal(await e.run(plan({ tool_input: { plan: 'x'.repeat(60_001) } })), null);
  assert.equal(await e.run(question({ tool_use_id: undefined })), null, 'a question with no tool call id cannot be told apart from another');
  for (const tool of ['AskUserQuestion', 'ExitPlanMode']) assert.equal(await e.run(permission({ tool_name: tool, tool_input: tool === 'ExitPlanMode' ? PLAN_INPUT : Q_INPUT })), null, tool);
  assert.equal(await e.run(permission({ tool_name: 'mcp__srv__do', tool_input: { a: 1 } })), null, 'an MCP tool (requiresUserInteraction is not known)');
  assert.equal(e.desk.pendingApprovals().length + e.desk.recentApprovals().length, 0);
  assert.deepEqual(answered(e.state).map((a) => a.outcome), ['unshowable', 'unshowable', 'unshowable', 'unshowable']);
});

// ── on: the exact JSON for each decision ──────────────────────────────────────────────────────────────────────────
test('① a question answered in the tower: allow with the original questions and the answers the hook wrote from the picks', async (t) => {
  const e = await env(t);
  e.page();
  const pending = e.run(question());
  await decide(e, 'answer', { picks: [{ options: [1], other: null }, { options: [0, 2], other: 'e2e' }] });
  assert.deepEqual(await pending, {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: 'Answered in Centaur Tower.',
      updatedInput: { questions: QUESTIONS, answers: { 'Which colour?': 'Blue', 'Which checks?': 'lint, build, e2e' } },
      additionalContext: '[Centaur Tower] The operator answered this question in the control tower, not in the terminal.',
    },
    systemMessage: 'Centaur Tower: answered in the tower.',
  });
  // Several picks go in the order the options stand, not the order they were pressed.
  const again = e.run(question({ tool_use_id: 'toolu_q9' }));
  await decide(e, 'answer', { picks: [{ options: [0] }, { options: [2, 0] }] });
  assert.equal((await again).hookSpecificOutput.updatedInput.answers['Which checks?'], 'lint, build');
});

test('② a plan approved: allow with the input as received, no updatedPermissions; ③ rejected: deny, stay in plan mode, the feedback under its mark', async (t) => {
  const e = await env(t);
  e.page();
  const approving = e.run(plan());
  await decide(e, 'approve');
  const ok = await approving;
  assert.deepEqual(ok.hookSpecificOutput.updatedInput, PLAN_INPUT);
  assert.deepEqual([ok.hookSpecificOutput.permissionDecision, ok.systemMessage, 'updatedPermissions' in ok.hookSpecificOutput], ['allow', 'Centaur Tower: plan approved in the tower.', false]);
  const rejecting = e.run(plan({ tool_use_id: 'toolu_p2' }));
  const a = await decide(e, 'reject', { note: 'BRAVO도' });
  const no = await rejecting;
  assert.equal(no.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(no.hookSpecificOutput.permissionDecisionReason, /Stay in plan mode/);
  assert.ok(no.hookSpecificOutput.permissionDecisionReason.endsWith(`Their feedback:\n[centaur:answer:${a.id}]\nBRAVO도`));
});

test('④ a permission allowed: behavior allow, no updatedInput nor updatedPermissions; ⑤ denied with or without stopping the turn', async (t) => {
  const e = await env(t);
  e.page();
  const allowing = e.run(permission());
  await decide(e, 'allow');
  const ok = await allowing;
  assert.deepEqual(ok, { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } }, systemMessage: 'Centaur Tower: allowed in the tower (this call only).' });
  assert.deepEqual(Object.keys(ok.hookSpecificOutput.decision), ['behavior']);
  const stopping = e.run(permission());
  await decide(e, 'deny', { note: 'not now', interrupt: true });
  assert.deepEqual((await stopping).hookSpecificOutput.decision, { behavior: 'deny', message: 'Denied in Centaur Tower by its operator. Reason: not now', interrupt: true });
  const plain = e.run(permission());
  await decide(e, 'deny');
  assert.deepEqual((await plain).hookSpecificOutput.decision, { behavior: 'deny', message: 'Denied in Centaur Tower by its operator.' });
});

test('handed back, timed out: no output — the terminal asks; a timeout withdraws the request', async (t) => {
  const e = await env(t);
  e.page();
  const back = e.run(question());
  await decide(e, 'handback');
  assert.equal(await back, null);
  const f = await env(t, { config: { answer: { questions: true, timeoutSec: 1 } } });
  f.page();
  assert.equal(await f.run(question()), null);
  assert.deepEqual([f.desk.recentApprovals()[0].decision, f.desk.recentApprovals()[0].note], ['withdrawn', 'timeout']);
  assert.deepEqual(answered(f.state).map((a) => a.outcome), ['timeout']);
});

test('a decision that is not the request\'s own gives no output and withdraws it — the hook checks the shape itself, whoever answers (a fake tower)', async (t) => {
  const cases = [
    ['an option out of range', (p) => ({ decision: 'answer', picks: [{ options: [5] }, { options: [0] }] })],
    ['one answer short', () => ({ decision: 'answer', picks: [{ options: [1] }] })],
    ['two picks for one choice', () => ({ decision: 'answer', picks: [{ options: [0, 1] }, { options: [0] }] })],
    ['another input', () => ({ decision: 'answer', picks: [{ options: [1] }, { options: [0] }], inputHash: 'ffffffffffffffff' })],
    ['another call', () => ({ decision: 'answer', picks: [{ options: [1] }, { options: [0] }], toolUseId: 'toolu_other' })],
    ['another kind', () => ({ decision: 'answer', picks: [{ options: [1] }, { options: [0] }], kind: 'plan' })],
  ];
  for (const [label, decision] of cases) {
    const f = await filing(t, decision);
    assert.equal(await f.run(question()), null, label);
    assert.deepEqual(f.asked.filter((a) => a.url.endsWith('/withdraw')).map((a) => a.body.reason), ['error'], label);
    assert.deepEqual(answered(f.state).map((a) => a.outcome), ['mismatch'], label);
  }
  // The same fake tower's well-formed answer is applied: the hook cannot tell a real tower from a fake (answer-forgery).
  const ok = await filing(t, () => ({ decision: 'answer', picks: [{ options: [1] }, { options: [0] }] }));
  assert.deepEqual((await ok.run(question())).hookSpecificOutput.updatedInput.answers, { 'Which colour?': 'Blue', 'Which checks?': 'lint' });
});

test('a tower that refuses the request (404, 413, 400) gives no output, and the stop is still checked at that point (C3)', async (t) => {
  for (const status of [404, 413, 400]) {
    const f = await fakeTower(t, (url) => (url === '/hook/answer' ? [status, { error: 'no' }] : { directives: [], northStar: null, watching: true, held: [], control: { stop: { id: 's1', scope: 'main' } } }));
    assert.deepEqual(await f.run(question()), preStop, `${status}: the stop it then asks for`);
    assert.deepEqual(f.asked.map((a) => a.url), ['/hook/answer', '/hook/context'], `${status}`);
    assert.deepEqual(answered(f.state).map((a) => a.outcome), ['refused'], `${status}`);
  }
  // A tower that cannot be reached at all: no output, nothing thrown.
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  fs.writeFileSync(state.configFile(), JSON.stringify(ON));
  state.writeTower({ pid: process.pid, port: 1 });
  assert.equal(await handleHook({ session_id: SID, cwd: '/work/app', ...question() }, { state }), null);
  assert.deepEqual(answered(state).map((a) => a.outcome), ['error']);
});

// ── the stop and the answer (C3, C4) ──────────────────────────────────────────────────────────────────────────────
test('a stop live when the hook asks: nothing is filed and the event\'s stop is written; a stop asked for while the request waits at the band settles it, and the hook stops the turn there (C4)', async (t) => {
  const e = await env(t);
  e.page();
  e.desk.armStop(SID, { by: 'page' });
  assert.deepEqual(await e.run(question()), preStop);
  assert.deepEqual(await e.run(permission()), permStop);
  assert.equal(e.desk.pendingApprovals().length + e.desk.recentApprovals().length, 0, 'nothing filed over a live stop');
  // Waiting at the band.
  for (const [input, stop] of [[question({ tool_use_id: 'toolu_q5' }), preStop], [permission(), permStop]]) {
    const f = await env(t);
    f.page();
    const pending = f.run(input);
    await waitFor(() => f.desk.pendingApprovals().length === 1);
    f.desk.armStop(SID, { by: 'page' });
    assert.deepEqual(await pending, stop, input.hook_event_name);
    assert.deepEqual([f.desk.stopOf(SID).status, f.desk.stopOf(SID).appliedVia], ['applied', 'approval']);
    assert.deepEqual(events(f.state).filter((x) => x.event === 'Stopped').map((x) => x.via), ['approval']);
    assert.deepEqual(answered(f.state).map((a) => a.outcome), ['stopped']);
  }
});

test('a live stop is taken before the tower says why it files nothing (C3): nobody watching, the kind off at the tower, no authentication', async (t) => {
  // Nobody watching: no page, no console.
  const nobody = await env(t);
  // The kind off in the policy the tower reads, on in the hook's (a hook that read another file, or an older read).
  const off = await env(t, { config: OFF });
  const hookState = new State(tmpDir('centaur-home-'));
  fs.writeFileSync(hookState.configFile(), JSON.stringify(ON));
  hookState.writeTower({ pid: process.pid, port: off.port });
  off.run = (input) => handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state: hookState });
  off.page();
  // A tower without authentication.
  const open = await env(t, { noAuth: true });
  open.page();
  for (const [label, e] of [['nobody watching', nobody], ['off at the tower', off], ['no authentication', open]]) {
    e.desk.armStop(SID, { by: 'page' });
    assert.deepEqual(await e.run(question()), preStop, `${label}: question`);
    assert.deepEqual(await e.run(plan()), preStop, `${label}: plan`);
    assert.deepEqual(await e.run(permission()), permStop, `${label}: permission`);
    assert.equal(e.desk.pendingApprovals().length + e.desk.recentApprovals().length, 0, `${label}: nothing filed`);
    assert.equal(e.desk.stopOf(SID).status, 'applied', label);
  }
});

test('the question and plan tools never reach the gate, even on, under a rule that names every tool', async (t) => {
  const e = await env(t, { config: { ...ON, gate: { timeoutSec: 1, extraRules: [{ id: 'all', tool: '.*', pattern: '.' }] } } });
  e.page();
  const pending = e.run(question());
  await waitFor(() => e.desk.pendingApprovals().length === 1);
  assert.deepEqual([e.desk.pendingApprovals()[0].kind, e.desk.pendingApprovals()[0].rule], ['question', undefined]);
  await decide(e, 'handback');
  assert.equal(await pending, null);
});

// ── never fails the session (rule 4) ──────────────────────────────────────────────────────────────────────────────
test('a policy that cannot be read is no answer and no ask: the stop check alone, and the line says unreadable', async (t) => {
  const e = await env(t);
  e.page();
  e.state.config = () => { throw new Error('unreadable policy'); };
  assert.equal(await e.run(question()), null);
  assert.equal(await e.run(permission()), null);
  assert.deepEqual(answered(e.state).map((a) => a.outcome), ['unreadable', 'unreadable']);
  assert.equal(e.desk.pendingApprovals().length, 0);
});

test('an exception anywhere inside answering is no output: the hook never throws out of it', async (t) => {
  const e = await env(t);
  e.page();
  e.state.towerAlive = () => { throw new Error('boom'); };
  assert.equal(await e.run(question()), null);
  assert.equal(await e.run(permission()), null);
});

test('the command line: on, with any input it is handed, exits 0 and prints at most one JSON object', async (t) => {
  const e = await env(t);
  e.page();
  const cli = (input) => new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', 'PreToolUse'], { env: { ...process.env, CENTAUR_HOME: e.home } });
    let out = ''; p.stdout.on('data', (c) => { out += c; });
    p.on('close', (status) => resolve({ status, out }));
    p.stdin.end(typeof input === 'string' ? input : JSON.stringify({ session_id: SID, cwd: '/work/app', ...input }));
  });
  for (const input of ['not json', question({ tool_input: 'garbage' }), question({ tool_input: { questions: [{ question: 5 }] } }), plan({ tool_input: null })]) {
    const r = await cli(input);
    assert.equal(r.status, 0, JSON.stringify(input).slice(0, 80));
    assert.ok(r.out === '' || typeof JSON.parse(r.out) === 'object', r.out);
  }
  const answering = cli(question());
  await decide(e, 'answer', { picks: [{ options: [0] }, { options: [1] }] });
  const r = await answering;
  assert.deepEqual([r.status, JSON.parse(r.out).hookSpecificOutput.updatedInput.answers], [0, { 'Which colour?': 'Red', 'Which checks?': 'test' }]);
});

// ── telemetry (rule 7) ────────────────────────────────────────────────────────────────────────────────────────────
test('telemetry: the Answered line names the request, the outcome and the tower asked — never a question, a label, a plan or a reason; PreToolUse carries the mode word', async (t) => {
  const e = await env(t);
  e.page();
  const q = e.run(question());
  // The 'Other' text is one no id, hash or number in the telemetry can contain: request ids end in random hex, and a
  // short ASCII word like 'e2e' turned up inside one about once in two hundred runs.
  const qa = await decide(e, 'answer', { picks: [{ options: [1] }, { options: [0], other: '직접 쓴 답 Ω' }] });
  await q;
  const p = e.run(plan({ tool_input: { plan: '비밀 계획: sk-ant-xxxx를 지운다' } }));
  await decide(e, 'reject', { note: '사유는 비밀번호 hunter2' });
  await p;
  const lines = answered(e.state);
  assert.deepEqual(lines.map((a) => [a.event, a.of, a.kind, a.outcome]), [['Answered', 'PreToolUse', 'question', 'answer'], ['Answered', 'PreToolUse', 'plan', 'reject']]);
  assert.deepEqual([lines[0].id, lines[0].towerPid, lines[0].towerPort, lines[0].towerHost, lines[0].towerNonce], [qa.id, process.pid, e.port, null, null]);
  const text = JSON.stringify(events(e.state));
  for (const secret of ['Blue', '직접 쓴 답', 'Which colour', 'sk-ant', '비밀', 'hunter2']) assert.ok(!text.includes(secret), secret);
  const pre = events(e.state).filter((x) => x.event === 'PreToolUse');
  assert.deepEqual(pre.map((x) => x.mode), ['default', 'plan']);
  // A mode that is not a plain word is not copied.
  await e.run({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 'r1', tool_input: {}, permission_mode: 'rm -rf / ; echo' });
  assert.equal(events(e.state).at(-1).mode, null);
  // The tower's host and nonce from its record, when they are a literal address and a nonce.
  e.state.writeTower({ pid: process.pid, port: e.port, host: '127.0.0.1', nonce: e.desk.nonce });
  const again = e.run(permission());
  await decide(e, 'allow');
  await again;
  assert.deepEqual([answered(e.state).at(-1).towerHost, answered(e.state).at(-1).towerNonce], ['127.0.0.1', e.desk.nonce]);
  e.state.writeTower({ pid: process.pid, port: e.port, host: 'evil.example', nonce: 'has spaces and words' });
  const odd = e.run(permission());
  await decide(e, 'allow');
  await odd;
  assert.deepEqual([answered(e.state).at(-1).towerHost, answered(e.state).at(-1).towerNonce], [null, null], 'a name or a sentence is not copied');
});

test('the gate\'s request carries the input\'s hash (for `again`), and the gate does what it did', async (t) => {
  const e = await env(t, { config: { gate: { approveGrants: false } } });
  e.page();
  const pending = e.run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'g1', tool_input: { command: 'git push --force origin main' } });
  await waitFor(() => e.desk.pendingApprovals().length === 1);
  const g = e.desk.pendingApprovals()[0];
  assert.deepEqual([g.kind ?? 'gate', g.inputHash], ['gate', inputHash({ command: 'git push --force origin main' })]);
  e.desk.decideApproval(g.id, 'allow', '', { shownLength: g.command.length });
  assert.equal(await pending, null, 'an allow only lifts the brake');
});
