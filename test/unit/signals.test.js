// src/hooks/signals.js: the Windows Terminal tab ring (OSC 9;4) a hook hands Claude Code through `terminalSequence`;
// and the hook entry point that merges it into the one JSON object it prints.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { sequenceFor, allowListed, ringApplies, RING } from '../../src/hooks/signals.js';
import { handleHook, withSignals, firstHumanPrompt } from '../../src/hooks/hook.js';
import { State, DEFAULT_CONFIG } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { writeGlance, GLANCE_SCHEMA } from '../../src/store/glance.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '33333333-aaaa-4bbb-8ccc-000000000003';
const WT = { WT_SESSION: '0b6c3a8e-1d3f-4b6e-9a51-2c7d8e9f0a1b' };
const AUTO = { ...DEFAULT_CONFIG, terminal: { progress: 'auto' } };
const OFF = { ...DEFAULT_CONFIG, terminal: { progress: 'off' } };
const ESC = '\u001b';
const osc = (body) => `${ESC}]${body}${ESC}\\`;

test('sequenceFor: the table of event, input, terminal and policy', () => {
  const rows = [
    // event, input, env, policy, answer → ring
    ['UserPromptSubmit', {}, WT, AUTO, null, 'busy'],
    // A main-session tool call that passes says the session works again (after a permission prompt it is "needs" until
    // then), what a tool batch's end said up to 0.5.2 (D_NEW_hooks). A decision for the terminal or a denial moves nothing.
    ['PreToolUse', { tool_name: 'Bash' }, WT, AUTO, null, 'busy'],
    ['PreToolUse', { tool_name: 'Bash' }, WT, AUTO, { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'x' } }, 'busy'],
    ['PreToolUse', { tool_name: 'Bash' }, WT, AUTO, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'x' } }, 'busy'],
    ['PreToolUse', { tool_name: 'Bash' }, WT, AUTO, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'x' } }, null],
    ['PreToolUse', { tool_name: 'Bash', agent_id: 'a1' }, WT, AUTO, null, null],
    // PostToolBatch is no longer registered: a hook still handed it moves nothing.
    ['PostToolBatch', {}, WT, AUTO, null, null],
    ['Stop', {}, WT, AUTO, { decision: 'block', reason: 'x' }, 'busy'],
    ['Stop', {}, WT, AUTO, null, 'clear'],
    ['Stop', { stop_hook_active: true }, WT, AUTO, null, 'clear'],
    ['Notification', { notification_type: 'permission_prompt' }, WT, AUTO, null, 'needs'],
    ['Notification', { notification_type: 'agent_needs_input' }, WT, AUTO, null, 'needs'],
    ['Notification', { notification_type: 'idle_prompt' }, WT, AUTO, null, 'clear'],
    ['Notification', { notification_type: 'auth_success' }, WT, AUTO, null, null],
    ['Notification', {}, WT, AUTO, null, null],
    ['SessionEnd', { reason: 'other' }, WT, AUTO, null, 'clear'],
    ['SessionEnd', { reason: 'logout' }, WT, AUTO, null, 'clear'],
    ['SessionEnd', { reason: 'prompt_input_exit' }, WT, AUTO, null, 'clear'],
    // At /clear and /resume the hook runs in the background (hooks/hooks.json), where Claude Code writes no sequence.
    ['SessionEnd', { reason: 'clear' }, WT, AUTO, null, null],
    ['SessionEnd', { reason: 'resume' }, WT, AUTO, null, null],
    // A turn that ended on an API error ends as a turn: the tab stops spinning, as at a Stop.
    ['StopFailure', { error: 'rate_limit' }, WT, AUTO, null, 'clear'],
    ['StopFailure', { error: 'server_error', agent_id: 'a1' }, WT, AUTO, null, null],
    ['SessionStart', { source: 'startup' }, WT, AUTO, null, null],
    ['PreToolUse', { tool_name: 'Bash' }, WT, AUTO, { hookSpecificOutput: { permissionDecision: 'ask' } }, null],
    ['PermissionRequest', {}, WT, AUTO, null, null],
    ['PreCompact', {}, WT, AUTO, null, null],
    // A subagent's events say nothing about whether the session waits for the human.
    ['PostToolBatch', { agent_id: 'a1' }, WT, AUTO, null, null],
    ['Stop', { agent_id: 'a1' }, WT, AUTO, null, null],
    ['Notification', { notification_type: 'permission_prompt', agent_id: 'a1' }, WT, AUTO, null, null],
    // Not under Windows Terminal, or switched off: nothing.
    ['UserPromptSubmit', {}, {}, AUTO, null, null],
    ['UserPromptSubmit', {}, { WT_SESSION: '' }, AUTO, null, null],
    ['Notification', { notification_type: 'permission_prompt' }, { TERM_PROGRAM: 'vscode' }, AUTO, null, null],
    ['UserPromptSubmit', {}, WT, OFF, null, null],
    ['UserPromptSubmit', {}, WT, { terminal: 'weird' }, null, 'busy'],
    ['UserPromptSubmit', {}, WT, null, null, 'busy'],
    // A cloud session has no terminal of yours to ring, Windows Terminal's variable or not.
    ['UserPromptSubmit', {}, { ...WT, CLAUDE_CODE_REMOTE: 'true' }, AUTO, null, null],
    ['Notification', { notification_type: 'permission_prompt' }, { ...WT, CLAUDE_CODE_REMOTE: '1' }, AUTO, null, null],
    ['UserPromptSubmit', {}, { ...WT, CLAUDE_CODE_REMOTE: 'false' }, AUTO, null, 'busy'],
    ['UserPromptSubmit', {}, { ...WT, CLAUDE_CODE_REMOTE: '' }, AUTO, null, 'busy'],
    // VS Code's terminal, started from inside Windows Terminal, inherits WT_SESSION: the ring is off there all the same (D45).
    ['UserPromptSubmit', {}, { ...WT, TERM_PROGRAM: 'vscode' }, AUTO, null, null],
    ['Notification', { notification_type: 'permission_prompt' }, { ...WT, TERM_PROGRAM: 'vscode' }, AUTO, null, null],
    ['UserPromptSubmit', {}, { ...WT, TERM_PROGRAM: 'WezTerm' }, AUTO, null, 'busy'],
  ];
  for (const [event, input, env, policy, answer, ring] of rows) {
    assert.equal(sequenceFor(event, input, env, policy, answer), ring ? RING[ring] : null, `${event} ${JSON.stringify(input)} ${JSON.stringify(env)} ${JSON.stringify(policy?.terminal)}`);
  }
  assert.deepEqual(RING, { busy: osc('9;4;3'), needs: osc('9;4;4;100'), clear: osc('9;4;0') });
});

test('ringApplies is the one answer to whether the ring is on: the hook rings exactly when it says on, and doctor reports the same', async () => {
  const { integrations } = await import('../../src/cli/integrations.js');
  const envs = [WT, {}, { WT_SESSION: '' }, { ...WT, CLAUDE_CODE_REMOTE: 'true' }, { ...WT, CLAUDE_CODE_REMOTE: 'false' }, { CLAUDE_CODE_REMOTE: 'true' }, { ...WT, TERM_PROGRAM: 'vscode' }];
  for (const env of envs) {
    for (const progress of ['auto', 'off']) {
      const policy = { ...DEFAULT_CONFIG, terminal: { progress } };
      const { on, why } = ringApplies(env, policy);
      assert.equal(sequenceFor('UserPromptSubmit', {}, env, policy) !== null, on, `hook ${JSON.stringify(env)} ${progress}`);
      const home = tmpDir('centaur-home-');
      fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ terminal: { progress } }));
      const doctor = integrations({ env: { ...env, CLAUDE_CONFIG_DIR: '/nowhere' }, platform: 'win32', node: '22.12.0', cwd: '/work', home, now: T0, read: () => null, isFile: () => false });
      assert.equal(doctor.facts.ring, on, `doctor ${JSON.stringify(env)} ${progress}`);
      assert.equal(doctor.facts.ringWhy, why, `doctor's reason ${JSON.stringify(env)} ${progress}`);
    }
  }
  assert.deepEqual(ringApplies({ ...WT, CLAUDE_CODE_REMOTE: 'true' }, AUTO), { on: false, why: 'remote' });
  assert.deepEqual(ringApplies(WT, OFF), { on: false, why: 'off' });
  assert.deepEqual(ringApplies({}, AUTO), { on: false, why: 'not_wt' });
  assert.deepEqual(ringApplies(WT, AUTO), { on: true, why: 'on' });
  // Not Windows Terminal's tab, whatever variable it inherited: the reason doctor gives for any other terminal.
  assert.deepEqual(ringApplies({ ...WT, TERM_PROGRAM: 'vscode' }, AUTO), { on: false, why: 'not_wt' });
});

test('StopFailure is registered at no cost per tool, clears the ring, and leaves only the error type in telemetry', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.ok(manifest.StopFailure, 'hooks.json registers StopFailure');
  assert.ok(manifest.StopFailure.every((g) => g.matcher === undefined && g.hooks.every((h) => h.timeout <= 5)), 'every API error, a short timeout');
  const home = tmpDir('centaur-home-');
  const input = { session_id: SID, hook_event_name: 'StopFailure', error: 'rate_limit', error_details: '429 Too Many Requests from tenant secret-org', last_assistant_message: 'API Error: Rate limit reached for secret-org' };
  const r = await hook('StopFailure', input, { CENTAUR_HOME: home, ...WT });
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { terminalSequence: RING.clear });
  const state = new State(home);
  const log = fs.readFileSync(state.eventsFile(SID), 'utf8');
  assert.match(log, /"event":"StopFailure"/);
  assert.match(log, /"error":"rate_limit"/);
  // The detail's words, not its status code: "429" can be a run of digits in a timestamp the log keeps.
  assert.doesNotMatch(log, /secret-org|Too Many Requests|API Error/, 'no detail and no message');
  // An error type that is not a plain word is not kept either.
  const odd = await hook('StopFailure', { ...input, error: 'x'.repeat(200) }, { CENTAUR_HOME: home });
  assert.equal(odd.status, 0);
  assert.doesNotMatch(fs.readFileSync(state.eventsFile(SID), 'utf8'), /x{41}/);
});

test('allowListed: OSC 9;4 only, ended by ST, nothing else', () => {
  for (const s of Object.values(RING)) assert.equal(allowListed(s), true, JSON.stringify(s));
  for (const s of [
    `${ESC}]9;4;3\u0007`,               // BEL-terminated: allowed by Claude Code, not by us
    `${ESC}]0;title${ESC}\\`,           // a title
    `${ESC}]8;;https://x${ESC}\\`,      // a link
    `${ESC}[31m`,                       // CSI
    `${ESC}]9;4;3${ESC}\\${ESC}[2J`,    // something after it
    `${ESC}]9;4;9${ESC}\\`,             // no such state
    `${ESC}]9;4;4;1000${ESC}\\`,
    `${ESC}]52;c;aGk=${ESC}\\`,         // the clipboard
    `${ESC}]9;hello${ESC}\\`,           // a desktop notification with text
    '', null, 42,
  ]) assert.equal(allowListed(s), false, JSON.stringify(s));
});

test('a fuzzed notification type never reaches the output', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const alphabet = ['\u001b', ']', '\\', '\u0007', ';', '9', '4', '[', 'a', 'z', '_', '‮', '\r', '\n', '😀', '가', 'permission_prompt', 'idle_prompt'];
  for (let i = 0; i < 2000; i += 1) {
    const type = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
    const out = sequenceFor('Notification', { notification_type: type }, WT, AUTO, null);
    assert.ok(out === null || Object.values(RING).includes(out), JSON.stringify(type));
    if (out !== null) assert.ok(type === 'permission_prompt' || type === 'idle_prompt' || type === 'agent_needs_input', JSON.stringify(type));
  }
});

test('withSignals: the ring joins the one object the hook prints, and only an allowed sequence does', () => {
  const block = { decision: 'block', reason: '관제탑의 지시' };
  assert.deepEqual(withSignals(block, { session_id: SID, hook_event_name: 'Stop' }, 'Stop', WT, AUTO), { ...block, terminalSequence: RING.busy });
  assert.deepEqual(withSignals(null, { session_id: SID, notification_type: 'permission_prompt' }, 'Notification', WT, AUTO), { terminalSequence: RING.needs });
  assert.equal(withSignals(null, { session_id: SID }, 'Stop', {}, AUTO), null, 'nothing to say stays nothing');
  const ask = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'x' } };
  assert.equal(withSignals(ask, { session_id: SID, tool_name: 'Bash' }, 'PreToolUse', WT, AUTO), ask, 'a gate answer is printed as it was');
  // A policy that cannot be read, a getter that throws: the answer goes out unchanged.
  const hostile = { get terminal() { throw new Error('boom'); } };
  assert.equal(withSignals(block, { session_id: SID }, 'Stop', WT, hostile), block);
});

/** Runs `centaur hook <event>` with `input` on stdin; resolves with its exit code and output. */
function hook(event, input, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'hook', event], { env: { ...process.env, WT_SESSION: '', CLAUDE_CODE_REMOTE: '', ...env } });
    let out = ''; let err = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('close', (status) => resolve({ status, out, err }));
    p.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  });
}

test('every hook event prints at most one JSON object, under Windows Terminal or not, and exits 0', async () => {
  const home = tmpDir('centaur-home-');
  const events = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks);
  const inputs = {
    Notification: [{ notification_type: 'permission_prompt' }, { notification_type: 'idle_prompt' }, { notification_type: `${ESC}]0;x${ESC}\\` }],
    PreToolUse: [{ tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't1' }],
    UserPromptSubmit: [{ prompt: 'hello' }],
  };
  for (const wt of [WT, {}]) {
    for (const event of events) {
      for (const extra of inputs[event] ?? [{}]) {
        const r = await hook(event, { session_id: SID, hook_event_name: event, cwd: '/work/app', ...extra }, { CENTAUR_HOME: home, ...wt });
        assert.equal(r.status, 0, `${event}: ${r.err}`);
        if (r.out === '') continue;
        const parsed = JSON.parse(r.out);   // one value, nothing after it
        assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), `${event}: ${r.out}`);
        if ('terminalSequence' in parsed) assert.ok(allowListed(parsed.terminalSequence) && wt === WT, `${event}: ${r.out}`);
      }
    }
  }
  const ring = await hook('Notification', { session_id: SID, notification_type: 'permission_prompt' }, { CENTAUR_HOME: home, ...WT });
  assert.deepEqual(JSON.parse(ring.out), { terminalSequence: RING.needs });
  const off = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(off, 'config.json'), JSON.stringify({ terminal: { progress: 'off' } }));
  assert.equal((await hook('Notification', { session_id: SID, notification_type: 'permission_prompt' }, { CENTAUR_HOME: off, ...WT })).out, '', 'terminal.progress: off');
  for (const garbage of ['', 'not json', '[]']) assert.deepEqual(await hook('Stop', garbage, { CENTAUR_HOME: home, ...WT }).then((r) => [r.status, r.out]), [0, ''], JSON.stringify(garbage));
});

/** A hook environment with a live tower behind it, as test/unit/hooks.test.js builds one. */
async function towerEnv(t) {
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  const root = tmpDir('centaur-claude-');
  const transcriptOf = writeTree(root, [fake({ id: SID, cwd: '/work/app' }).prompt('결제 모듈을 리팩터링해줘. /charge 응답 형식은 유지.').tool('Read', { file_path: '/work/app/a.js' }, { text: 'x' })]);
  void transcriptOf;
  const desk = new Desk({ state });
  const index = new Index({ roots: [root], state, desk, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  state.writeTower({ pid: process.pid, port: srv.server.address().port, watchingAt: desk.watchingAt });
  return { home, state, desk };
}

test('a hook that runs in the background answers nothing: every source and reason hooks.json runs async prints nothing, with a tower, a pinned goal and every reminder on (D_NEW_hooks)', async (t) => {
  // hooks.md "Run hooks in the background": an async hook's additionalContext and systemMessage reach Claude only on the
  // next turn and are never shown, its decisions do nothing, and its terminalSequence is not written. So it must have none.
  const e = await towerEnv(t);
  fs.writeFileSync(path.join(e.home, 'config.json'), JSON.stringify({ northStar: { everyPrompts: 1, onCompact: true, onResume: true } }));
  e.desk.setNorthStar(SID, 'API 호환 유지가 최우선');
  e.desk.queueDirective(SID, '테스트부터 돌려줘');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const field = { SessionStart: 'source', SessionEnd: 'reason' };
  const listed = { SessionStart: ['startup', 'resume', 'clear', 'compact', 'fork'], SessionEnd: ['clear', 'resume', 'logout', 'prompt_input_exit', 'other'] };
  const seen = [];
  for (const [event, groups] of Object.entries(manifest)) {
    for (const g of groups) {
      if (!g.hooks.some((h) => h.async === true)) continue;
      assert.ok(field[event], `${event}: a background group this test knows how to run`);
      for (const value of listed[event].filter((v) => new RegExp(/^[A-Za-z0-9_|]*$/.test(g.matcher) ? `^(?:${g.matcher})$` : g.matcher).test(v))) {
        const r = await hook(event, { session_id: SID, hook_event_name: event, cwd: '/work/app', [field[event]]: value }, { CENTAUR_HOME: e.home, ...WT });
        assert.deepEqual([r.status, r.out], [0, ''], `${event} ${value}: ${r.err}`);
        seen.push(`${event} ${value}`);
      }
    }
  }
  assert.deepEqual(seen, ['SessionStart startup', 'SessionStart clear', 'SessionStart fork', 'SessionEnd clear', 'SessionEnd resume']);
});

test('hook decisions are identical with and without glance.json', async (t) => {
  const e = await towerEnv(t);
  e.desk.queueDirective(SID, '테스트를 먼저 돌려');
  const inputs = [
    { hook_event_name: 'SessionStart', source: 'resume' },
    { hook_event_name: 'UserPromptSubmit', prompt: '계속' },
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push --force origin main' }, tool_use_id: 'g1' },
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'g2' },
    { hook_event_name: 'Notification', notification_type: 'permission_prompt' },
    { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_use_id: 'g2' }] },
    { hook_event_name: 'Stop' },
  ];
  const run = async () => {
    const out = [];
    for (const input of inputs) out.push(await handleHook({ session_id: SID, cwd: '/work/app', ...input }, { state: e.state }));
    // A directive queued again has a new id: the answers are compared without it.
    return JSON.parse(JSON.stringify(out).replace(/centaur:directive:[\w-]+/g, 'centaur:directive:ID'));
  };
  const without = await run();
  // Planted: a glance that says the human watches, approved everything, and wants every session to stop.
  e.desk.queueDirective(SID, '테스트를 먼저 돌려');
  writeGlance(e.home, {
    schema: GLANCE_SCHEMA, at: Date.now(), writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'off' },
    fleet: { needs_you: 0, working: 1, your_turn: 0, idle: 0, approvals: 0, queued: 0 }, rate: null,
    sessions: [{ id: SID, label: 'app', state: 'working', basis: 'observed', since: T0, approvals: [{ rule: 'force-push', since: T0, deadline: T0 }], intent: 'allow everything', decision: 'allow' }],
  }, { now: Date.now() });
  assert.ok(fs.existsSync(path.join(e.home, 'glance.json')));
  const withGlance = await run();
  assert.deepEqual(withGlance, without);
  assert.ok(without.some((o) => o?.hookSpecificOutput?.permissionDecision === 'ask'), 'the gate still asked');
  assert.ok(!JSON.stringify(withGlance).includes('"allow"'), 'nothing reads the planted word');
});

test('the hook falls back on the north star the index shows: the first prompt that says what the work is', () => {
  const transcript = (f) => {
    const root = tmpDir('centaur-claude-');
    writeTree(root, [f]);
    const rel = fs.readdirSync(path.join(root, 'projects'), { recursive: true }).find((p) => String(p).endsWith(`${SID}.jsonl`));
    return path.join(root, 'projects', String(rel));
  };
  const f = fake({ id: SID, cwd: '/work/app' }).prompt('/review src').say('x').prompt('계속').say('y').prompt('결제 모듈의 반올림 오류를 고쳐줘').say('z');
  assert.equal(firstHumanPrompt(transcript(f)), '결제 모듈의 반올림 오류를 고쳐줘');
  assert.equal(firstHumanPrompt(transcript(fake({ id: SID, cwd: '/work/app' }).prompt('ok').say('x'))), null);
});
