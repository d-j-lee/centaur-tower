// The key metadata a session's row carries, the cheap facts the desk asks for, and what the index hands the desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk, WAKE_SETTLE_MS } from '../../src/store/desk.js';
import { Index, SYNTHETIC_EVENTS } from '../../src/store/index.js';
import { glanceEntries } from '../../src/core/glance.js';
import { viewOf } from '../../src/cli/lines.js';
import { MASK, redactDeep } from '../../src/core/redact.js';
import { placeFiles, touched } from '../../src/store/workspace.js';
import { autoContinueReader, useManagedSettingsDir } from '../../src/store/claudeSettings.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const MIN = 60_000;

async function indexOf(sessions, { now = T0 + 30 * MIN, desk = null, ...extra } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: desk ?? new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true, ...extra });
  await index.scan();
  return { index, state };
}
const rowOf = (index, id) => index.overview().sessions.find((r) => r.id === id);

test('a prompt under bypassPermissions shows as the row\'s mode; the default mode shows as none', async () => {
  const bypass = fake().prompt('배포 스크립트를 고쳐줘', { mode: 'default' }).end('고쳤습니다.').prompt('이제 바로 적용해줘', { mode: 'bypassPermissions' }).end('적용했습니다.');
  const plain = fake().prompt('README를 고쳐줘').end('고쳤습니다.');
  const steered = fake().prompt('리팩터링해줘', { mode: 'acceptEdits' }).say('시작합니다.');
  const { index } = await indexOf([bypass, plain, steered]);
  assert.deepEqual([rowOf(index, bypass.id).mode, rowOf(index, plain.id).mode, rowOf(index, steered.id).mode], ['bypassPermissions', null, 'acceptEdits']);
});

test('a row says no plan mode once the plan was approved: the deck\'s badge, the info sheet and the sessions window read it from there', async () => {
  const plan = (res) => fake().prompt('계획부터 세워줘', { mode: 'plan' }).tool('ExitPlanMode', { plan: '1. 고친다' }, res);
  const asked = plan({ pending: true });
  const working = plan({ text: 'User has approved your plan. You can now start coding.' }).pending('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' });
  const { index } = await indexOf([asked, working]);
  assert.deepEqual([rowOf(index, asked.id).mode, rowOf(index, working.id).mode, (await index.detail(working.id)).mode], ['plan', null, null]);
});

test('the detail tells the default mode from one that is not known, which the row shows alike', async () => {
  const plain = fake().prompt('README를 고쳐줘', { mode: 'default' }).end('고쳤습니다.');
  const loose = fake().prompt('바로 적용해줘', { mode: 'bypassPermissions' }).end('적용했습니다.');
  const unsaid = fake().prompt('고쳐줘', { mode: undefined }).end('고쳤습니다.');
  delete unsaid.records[0].permissionMode;
  const { index } = await indexOf([plain, loose, unsaid]);
  const said = async (f) => { const d = await index.detail(f.id); return [d.mode, d.modeSaid]; };
  assert.deepEqual([await said(plain), await said(loose), await said(unsaid)], [[null, 'default'], ['bypassPermissions', 'bypassPermissions'], [null, null]]);
});

/** A plan the human approved in a session prompted under `mode`, and when Claude Code wrote the approval. */
const approvedPlan = (mode, { entered = mode !== 'plan' } = {}) => {
  const f = fake().prompt('계획부터 세워줘', { mode });
  if (entered) f.tool('EnterPlanMode', {}, { text: 'Entered plan mode.' });
  f.tool('ExitPlanMode', { plan: '1. 고친다' }, { text: 'User has approved your plan. You can now start coding.' });
  return { f, at: Date.parse(f.records.at(-1).timestamp) };
};
/** Every place that says a session's mode, once its hooks wrote these PreToolUse lines ({mode, ts, ...}). */
async function modesOf(f, lines) {
  const { index, state } = await indexOf([f]);
  for (const line of lines) state.appendEvent(f.id, { event: 'PreToolUse', tool_name: 'Bash', tool_use_id: `u-${line.mode}-${line.ts}`, ...line });
  await index.touch(f.id);
  const row = rowOf(index, f.id);
  const detail = await index.detail(f.id);
  assert.deepEqual([detail.mode, glanceEntries([row])[0].mode, viewOf(detail).mode], [row.mode, row.mode, row.mode], 'the deck, the glance and the watch say the row\'s');
  const facts = index.facts(f.id).mode;
  assert.equal(detail.modeSaid, facts, 'the info sheet says what the facts do');
  return { row: row.mode, facts };
}

test('after an approved plan a session\'s mode is the one its next main-turn call ran under, as the hooks wrote it', async () => {
  const { f, at } = approvedPlan('bypassPermissions');
  const said = async (...lines) => (await modesOf(f, lines)).row;
  const before = { mode: 'bypassPermissions', ts: at - 5000 };
  assert.equal(await said(), null, 'no hook line at all: it is not known');
  assert.equal(await said(before, { mode: 'plan', ts: at - 10 }), null, 'only lines from before the approval');
  assert.equal(await said({ mode: 'bypassPermissions', ts: at + 4000, agent_id: 'agent-3' }), null, 'a subagent\'s mode is its own');
  assert.equal(await said({ mode: null, ts: at + 4000 }), null, 'a line that names no mode');
  assert.equal(await said(before, { mode: 'plan', ts: at - 10 }, { mode: 'bypassPermissions', ts: at + 4000 }), 'bypassPermissions');
  assert.equal(await said({ mode: 'bypassPermissions', ts: at + 4000 }, { mode: 'acceptEdits', ts: at + 9000 }), 'acceptEdits', 'the last call says it');
  assert.equal(await said({ mode: 'bypassPermissions', ts: at + 4000 }, { mode: null, ts: at + 9000 }), 'bypassPermissions', 'a later line that names none takes nothing back');
  // The default mode is known too, and is nothing to warn of.
  assert.deepEqual(await modesOf(f, [{ mode: 'default', ts: at + 4000 }]), { row: null, facts: 'default' });
  // Back in plan mode by a key, which no record tells: the approval did not end this one.
  assert.equal(await said({ mode: 'bypassPermissions', ts: at + 4000 }, { mode: 'plan', ts: at + 9000 }), 'plan');
  // The prompt that opened the plan was written in plan mode; or the plan mode came by a key after a prompt in another.
  for (const { f: g, at: t } of [approvedPlan('plan'), approvedPlan('default', { entered: false })]) {
    assert.deepEqual(await modesOf(g, [{ mode: 'plan', ts: t - 10 }, { mode: 'acceptEdits', ts: t + 4000 }]), { row: 'acceptEdits', facts: 'acceptEdits' });
  }
});

test('a mode whose time ties with the approval\'s, or is missing, is still shown: only plan mode, which the approval ended, is not', async () => {
  const { f, at } = approvedPlan('bypassPermissions');
  assert.equal((await modesOf(f, [{ mode: 'bypassPermissions', ts: at }])).row, 'bypassPermissions', 'the same moment');
  assert.equal((await modesOf(f, [{ mode: 'plan', ts: at }])).row, null, 'the plan\'s own call at the same moment');
  assert.equal((await modesOf(f, [{ mode: 'plan', ts: at - 10 }, { mode: 'bypassPermissions', ts: null }])).row, 'bypassPermissions', 'a line without a time');
  assert.equal((await modesOf(f, [{ mode: 'plan', ts: null }])).row, null);
  assert.equal((await modesOf(f, [{ mode: 'bypassPermissions', ts: at + 4000 }, { mode: 'plan', ts: null }])).row, 'plan', 'it follows the line before it');
  // An approval written without a time came after the records before it.
  const undated = approvedPlan('bypassPermissions').f;
  delete undated.records.at(-1).timestamp;
  const asked = Date.parse(undated.records.at(-2).timestamp);
  assert.equal((await modesOf(undated, [{ mode: 'bypassPermissions', ts: asked - 5000 }, { mode: 'plan', ts: asked }])).row, null);
  assert.equal((await modesOf(undated, [{ mode: 'plan', ts: asked }, { mode: 'bypassPermissions', ts: asked + 4000 }])).row, 'bypassPermissions');
});

test('a prompt after the approval that names the mode has the last word again, until a later main-turn call ran under another', async () => {
  const last = (more, ...later) => { const p = approvedPlan('bypassPermissions'); more(p.f); return modesOf(p.f, [{ mode: 'bypassPermissions', ts: p.at + 100 }, ...later.map((l) => ({ ...l, ts: l.ts === null ? null : p.f.clock + l.ts }))]); };
  const next = (f) => f.end('했습니다.').prompt('이어서', { mode: 'auto' });
  assert.deepEqual(await last(next), { row: 'auto', facts: 'auto' });
  assert.deepEqual(await last(next, { mode: 'acceptEdits', ts: 60_000 }), { row: 'acceptEdits', facts: 'acceptEdits' });
  // A slash command that never reached the model is no prompt of theirs: the mode after the approval stays the hooks'.
  assert.equal((await last((f) => f.tick(1000).prompt('<command-name>/cost</command-name>', { mode: 'default' })
    .raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '<local-command-stdout>$0.12</local-command-stdout>' } }))).row, 'bypassPermissions');
});

test('a session that entered plan mode itself is said to plan until a later main-turn call ran under another mode: the human took it out by a key, which no record tells', async () => {
  const enter = (f) => { f.tool('EnterPlanMode', {}, { text: 'Entered plan mode.' }); return { f, at: Date.parse(f.records.at(-1).timestamp) }; };
  // Entered after a prompt, and entered again after a plan was approved.
  for (const make of [() => enter(fake().prompt('고쳐줘', { mode: 'bypassPermissions' })), () => enter(approvedPlan('bypassPermissions').f)]) {
    const { f, at } = make();
    const said = async (...lines) => (await modesOf(f, lines)).facts;
    const before = { mode: 'bypassPermissions', ts: at - 1 };
    assert.equal(await said(), 'plan', 'no hook line at all');
    assert.equal(await said(before), 'plan', 'a call from before it entered');
    assert.equal(await said(before, { mode: 'plan', ts: at + 4000 }), 'plan', 'still planning');
    assert.equal(await said({ mode: 'bypassPermissions', ts: at + 4000, agent_id: 'agent-3' }), 'plan', 'a subagent\'s mode is its own');
    assert.equal(await said(before, { mode: 'plan', ts: at + 4000 }, { mode: 'bypassPermissions', ts: at + 9000 }), 'bypassPermissions', 'taken out by a key');
    assert.equal(await said({ mode: 'bypassPermissions', ts: at }), 'bypassPermissions', 'the same moment: a loose mode that is known is shown');
    assert.deepEqual(await modesOf(f, [{ mode: 'default', ts: at + 4000 }]), { row: null, facts: 'default' });
  }
  const later = (more) => { const { f, at } = enter(fake().prompt('고쳐줘', { mode: 'auto' })); more(f); return modesOf(f, [{ mode: 'bypassPermissions', ts: at + 100 }]); };
  assert.equal((await later((f) => f.end('계획했습니다.').prompt('계속 계획해줘', { mode: 'plan' }))).row, 'plan', 'their prompt names the mode again');
  assert.equal((await later((f) => f.tick(1000).prompt('<command-name>/cost</command-name>', { mode: 'default' })
    .raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '<local-command-stdout>$0.12</local-command-stdout>' } }))).row, 'bypassPermissions', 'a slash command that ran locally does not');
});

test('a mode changed by a key in the middle of a turn is the one a main-turn call ran under since the prompt: what the page says is what the hooks know', async () => {
  const prompted = (mode) => { const f = fake().prompt('고쳐줘', { mode }).say('봅니다.'); return { f, at: Date.parse(f.records[0].timestamp) }; };
  for (const [mode, changed] of [['default', 'bypassPermissions'], ['plan', 'bypassPermissions'], ['plan', 'acceptEdits'], ['default', 'plan'], ['acceptEdits', 'bypassPermissions']]) {
    const { f, at } = prompted(mode);
    const said = async (...lines) => (await modesOf(f, lines)).facts;
    assert.equal(await said(), mode, 'no hook line: the prompt\'s');
    assert.equal(await said({ mode: changed, ts: at - 1 }), mode, 'a call from before the prompt');
    assert.equal(await said({ mode: changed, ts: at + 4000, agent_id: 'agent-3' }), mode, 'a subagent\'s mode is its own');
    assert.equal(await said({ mode, ts: at + 1000 }, { mode: changed, ts: at + 4000 }), changed, `${mode} → ${changed}`);
    // Written without a time, by something that is not the hook: the prompt keeps the word.
    assert.equal(await said({ mode: changed, ts: null }), mode, 'a line without a time');
  }
  // Tightened: the warning goes with the mode.
  const { f, at } = prompted('bypassPermissions');
  assert.deepEqual(await modesOf(f, [{ mode: 'default', ts: at + 4000 }]), { row: null, facts: 'default' });
  // A prompt whose record names no mode, and none before it: what the hooks wrote is all that is known.
  const unsaid = prompted(undefined).f;
  delete unsaid.records[0].permissionMode;
  assert.equal((await modesOf(unsaid, [{ mode: 'bypassPermissions', ts: at + 4000 }])).row, 'bypassPermissions');
  // A message typed in the middle of the turn names no mode, and takes nothing back.
  const steered = prompted('default');
  steered.f.raw({ type: 'attachment', timestamp: new Date(steered.f.clock).toISOString(), attachment: { type: 'queued_command', prompt: '이것도 봐줘', origin: { kind: 'human' } } });
  assert.equal((await modesOf(steered.f, [{ mode: 'bypassPermissions', ts: steered.f.clock + 4000 }])).row, 'bypassPermissions');
  // A slash command that never reached the model names one in some versions: it is no prompt, and takes nothing back either.
  const costed = prompted('default');
  costed.f.tick(9000).prompt('<command-name>/cost</command-name>', { mode: 'default' })
    .raw({ type: 'user', timestamp: new Date(costed.f.clock).toISOString(), message: { role: 'user', content: '<local-command-stdout>$0.12</local-command-stdout>' } });
  assert.equal((await modesOf(costed.f, [{ mode: 'bypassPermissions', ts: costed.at + 3000 }])).row, 'bypassPermissions');
});

test('a plan entered by a key and approved leaves the mode from before the plan, which its card says too: the last call\'s, not the prompt\'s; the default one is not known to be back', async () => {
  // [the prompt's, a call's after it, what is said once the plan is approved]
  for (const [typed, called, left] of [['bypassPermissions', 'default', null], ['acceptEdits', 'bypassPermissions', 'bypassPermissions'], ['bypassPermissions', 'acceptEdits', 'acceptEdits'],
    ['bypassPermissions', null, 'bypassPermissions'], ['default', 'bypassPermissions', 'bypassPermissions'], ['default', null, null]]) {
    const { f, at } = approvedPlan(typed, { entered: false });
    const typedAt = Date.parse(f.records[0].timestamp);
    const plan = { mode: 'plan', ts: at - 10 };
    const lines = called ? [{ mode: called, ts: typedAt }, plan] : [plan];
    assert.deepEqual(await modesOf(f, lines), { row: left, facts: left }, `${typed}, a call under ${called}`);
    assert.equal((await modesOf(f, [{ mode: 'auto', ts: typedAt - 1000 }, ...lines])).facts, left, 'a call from before the prompt says nothing');
    assert.equal((await modesOf(f, [...lines, { mode: 'dontAsk', ts: at + 4000 }])).facts, 'dontAsk', 'the next call says it');
  }
});

test('a line of plan mode that came late takes back no mode a call after the approval ran under', async () => {
  const { f, at } = approvedPlan('bypassPermissions');
  assert.equal((await modesOf(f, [{ mode: 'bypassPermissions', ts: at + 4000 }, { mode: 'plan', ts: at - 10 }])).row, 'bypassPermissions');
});

test('what a hook line says is a mode only if it is a word, and its time only if it is a number', async () => {
  const { f, at } = approvedPlan('bypassPermissions');
  for (const mode of ['bypass permissions', '<b>auto</b>', 'a'.repeat(21), '', 7, ['auto'], { word: 'auto' }]) {
    assert.deepEqual(await modesOf(f, [{ mode, ts: at + 4000 }]), { row: null, facts: null }, JSON.stringify(mode));
  }
  assert.equal((await modesOf(f, [{ mode: 'bypassPermissions', ts: 'soon' }])).row, 'bypassPermissions', 'as a line without a time');
  assert.equal((await modesOf(f, [{ mode: 'plan', ts: 'soon' }])).row, null);
  // A key's shape is a word too: an export masks it here as everywhere.
  const { index, state } = await indexOf([f], { mask: (value) => redactDeep(value) });
  state.appendEvent(f.id, { event: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'u1', mode: 'AKIAABCDEFGHIJKLMNOP', ts: at + 4000 });
  await index.touch(f.id);
  assert.equal(rowOf(index, f.id).mode, MASK);
  // A transcript none of whose records has a time: any call the hooks wrote down may be after the approval.
  const undated = approvedPlan('bypassPermissions').f;
  for (const r of undated.records) delete r.timestamp;
  assert.equal((await modesOf(undated, [{ mode: 'bypassPermissions', ts: at }])).row, 'bypassPermissions');
});

test('the row names the repository, and a worktree after ⑂; it carries the last prompt\'s time, the version and the entrypoint', async () => {
  const tree = fake({ cwd: '/work/shop-api/.claude/worktrees/refund', version: '2.1.334', entrypoint: 'remote' }).prompt('환불 API를 만들어줘').end('만들었습니다.');
  const home = fake({ cwd: '/work/shop-api' }).prompt('결제 흐름을 정리해줘').tick(5 * MIN).prompt('테스트도 추가해줘').end('추가했습니다.');
  const windows = fake({ cwd: 'C:\\Users\\dev\\shop-api\\.claude\\worktrees\\fix-ci' }).prompt('CI를 고쳐줘').end('고쳤습니다.');
  const { index } = await indexOf([tree, home, windows]);
  const t = rowOf(index, tree.id);
  assert.deepEqual([t.label, t.version, t.entrypoint, t.project], ['shop-api ⑂refund', '2.1.334', 'remote', 'refund']);
  const h = rowOf(index, home.id);
  assert.deepEqual([h.label, h.lastPromptTs], ['shop-api', Date.parse(home.records.filter((r) => r.origin?.kind === 'human').at(-1).timestamp)]);
  assert.equal(rowOf(index, windows.id).label, 'shop-api ⑂fix-ci');
});

test('index.facts answers without building the story: last prompt, mode as written, liveness, where it is', async () => {
  const f = fake().prompt('go', { mode: 'auto' }).end('ok').live('idle');
  const { index } = await indexOf([f]);
  const facts = index.facts(f.id);
  assert.deepEqual(facts, { lastPromptTs: Date.parse(f.records[0].timestamp), mode: 'auto', alive: true, cwd: '/work/shop-api' });
  assert.equal(index.facts('no-such-session'), null);
  const dead = await indexOf([f], { isAlive: () => false });
  assert.equal(dead.index.facts(f.id).alive, false);
});

test('the detail carries when the human last looked, and this session\'s finished approval requests by their heads', async () => {
  const f = fake().prompt('배포해줘').end('준비됐습니다.');
  const other = fake().prompt('다른 일').end('ok');
  const now = T0 + 30 * MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f, other]);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  const long = `git push --force origin main ${'x'.repeat(500)}\nsecond line`;
  for (let i = 0; i < 12; i += 1) desk.decideApproval(desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: i === 11 ? long : `rm -rf build${i}`, rule: 'rm-recursive' }).id, i % 2 ? 'allow' : 'deny', '');
  desk.withdrawApproval(desk.requestApproval({ sessionId: other.id, tool: 'Bash', command: 'git push -f', rule: 'force-push' }).id, 'timeout');
  state.markSeen(f.id, now - MIN);
  const index = new Index({ roots: [root], state, desk, now: () => now, isAlive: () => true });
  await index.scan();
  const d = await index.detail(f.id);
  assert.equal(d.seenAt, now - MIN);
  assert.equal(d.approvalsDecided.length, 10, 'the last ten');
  const last = d.approvalsDecided.at(-1);
  assert.deepEqual([last.decision, last.head.length, last.length, last.lines, 'command' in last, 'segment' in last], ['allow', 200, long.length, 2, false, false]);
  assert.ok(d.approvalsDecided.every((a) => a.sessionId === f.id));
  assert.equal((await index.detail(other.id)).approvalsDecided[0].decision, 'withdrawn');
});

test('a finished approval keeps its reason live: the feed tells why it was denied or handed back (index → viewOf → observe)', async () => {
  // The feed (src/core/feed.js) reads the reason from `note`; the index is what hands it over. Each side's own tests fake the other.
  const { viewOf } = await import('../../src/cli/lines.js');
  const { newMemory, observe } = await import('../../src/core/feed.js');
  const f = fake().prompt('배포해줘').end('준비됐습니다.');
  const now = Date.parse(f.records.at(-1).timestamp) + MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  const index = new Index({ roots: [root], state, desk, now: () => now, isAlive: () => true });
  await index.scan();
  const denied = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push -f origin main', rule: 'force-push', why: 'Overwrites history on the remote.' });
  const handed = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'rm -rf build', rule: 'rm-recursive', why: 'Deletes a folder tree.' });
  const mem = newMemory();
  observe(mem, viewOf(await index.detail(f.id)));
  desk.decideApproval(denied.id, 'deny', '운영 브랜치에는 밀지 마세요');
  desk.withdrawApproval(handed.id, 'timeout');
  const d = await index.detail(f.id);
  const byId = Object.fromEntries(d.approvalsDecided.map((a) => [a.id, a]));
  assert.deepEqual([byId[denied.id].note, byId[denied.id].why], ['운영 브랜치에는 밀지 마세요', 'Overwrites history on the remote.']);
  assert.deepEqual([byId[handed.id].note, byId[handed.id].why], ['timeout', 'Deletes a folder tree.']);
  const told = observe(mem, viewOf(d)).filter((b) => b.kind === 'approval').map((b) => [b.aid, b.step, b.reason]);
  assert.deepEqual(told, [[denied.id, 'denied', '운영 브랜치에는 밀지 마세요'], [handed.id, 'withdrawn', 'timeout']]);
});

test('a snapshot carries a decided approval\'s rule and why, decision, actor and time, its masked command head and a hand-back\'s reason — never the human\'s note or the cwd', async () => {
  const { runSnapshot } = await import('../../src/snapshot/snapshot.js');
  const f = fake({ cwd: '/home/kim/work/shop-api' }).prompt('배포해줘').end('준비됐습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const now = Date.parse(f.records.at(-1).timestamp) + MIN;
  const desk = new Desk({ state: new State(home, () => now), clock: () => now });
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const a = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: `curl -H "Authorization: Bearer ${token}" https://api.example.com/deploy && rm -rf build`, rule: 'network', why: 'network call', cwd: '/home/kim/work/shop-api' });
  desk.decideApproval(a.id, 'deny', 'not now, call Kim at 010-1234-5678');
  desk.withdrawApproval(desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push -f', rule: 'force-push', why: 'rewrites the remote' }).id, 'unwatched');
  for (const redact of [true, false]) {
    const out = `${tmpDir('centaur-out-')}/snap.html`;
    const log = console.log; console.log = () => {};
    try { await runSnapshot({ root: [root], home, out, redact, days: 100_000 }); } finally { console.log = log; }
    const html = (await import('node:fs')).readFileSync(out, 'utf8');
    const data = JSON.parse(/window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(html)[1]);
    const [decided, handed] = Object.values(data.sessions)[0].approvalsDecided;
    assert.deepEqual(Object.keys(decided).sort(), ['decidedAt', 'decidedBy', 'decision', 'grants', 'head', 'id', 'length', 'lines', 'requestedAt', 'rule', 'sessionId', 'stopped', 'tool', 'why'], `redact: ${redact}`);
    assert.deepEqual([decided.rule, decided.decision, decided.lines, decided.why], ['network', 'deny', 1, 'network call']);
    assert.deepEqual([handed.decision, handed.note], ['withdrawn', 'unwatched'], 'the reason a request went back to the terminal is the tower\'s word, not the human\'s: it goes');
    assert.ok(!html.includes('010-1234-5678') && !html.includes('call Kim'), 'the note stays on this machine');
    if (redact) assert.ok(!decided.head.includes(token) && decided.head.startsWith('curl -H'), decided.head);
  }
});

test('the north star falls back on the first prompt that states the work, in the row and in the detail', async () => {
  const f = fake().prompt('?').end('무엇을 할까요?').prompt('주문 서비스를 TypeScript로 옮겨줘').end('옮기겠습니다.');
  const { index } = await indexOf([f]);
  assert.equal(rowOf(index, f.id).northStar, '주문 서비스를 TypeScript로 옮겨줘');
  const d = await index.detail(f.id);
  assert.deepEqual([d.northStarFull.text, d.northStarFull.source], ['주문 서비스를 TypeScript로 옮겨줘', 'first-prompt']);
});

test('the index hands a desk that takes them the human prompts it has not seen, and asks a desk for its overview of approvals', async () => {
  const f = fake().prompt('첫 번째 요청입니다').end('ok').prompt('두 번째 요청입니다').end('ok');
  const now = T0 + 30 * MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  const seen = [];
  desk.observePrompts = (id, prompts) => seen.push([id, prompts.map((p) => p.text)]);
  desk.overviewApprovals = () => [{ id: 'head-1', head: 'git push…' }];
  const index = new Index({ roots: [root], state, desk, now: () => now, isAlive: () => true });
  await index.scan();
  await index.scan();
  assert.deepEqual(seen, [[f.id, ['첫 번째 요청입니다', '두 번째 요청입니다']]], 'each prompt once');
  assert.deepEqual(index.overview().approvals, [{ id: 'head-1', head: 'git push…' }]);
  // A desk without these (today's) is not asked: the overview lists its pending approvals.
  const plain = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await plain.scan();
  assert.deepEqual(plain.overview().approvals, []);
});

test('detail.agents carry their phase, how long they have been quiet, and their last tool', async () => {
  const f = fake().prompt('감사를 돌려줘').workflow({ name: 'audit', agents: [{ label: 'find:core', phase: 'Find', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }), done: false }] }).end('띄웠습니다.');
  const last = Date.parse(f.workflows[0].agents[0].records.at(-1).timestamp);
  const { index } = await indexOf([f], { now: last + 5 * MIN });
  const [a] = (await index.detail(f.id)).agents;
  assert.deepEqual([a.phase, a.status, a.quietMs, a.lastTool.name, a.lastTool.since <= last], ['Find', 'quiet', 5 * MIN, 'Grep', true]);
});

test('a row carries the edits after the last check and the subagents that failed in this turn: the glance built from rows counts what the detail counts', async () => {
  const F = '/work/shop-api/a.js';
  const edit = (f, from, to) => f.tool('Edit', { file_path: F, old_string: from, new_string: to });
  const stale = edit(edit(edit(fake().prompt('환불 규칙을 고쳐줘'), 'a', 'b').tool('Bash', { command: 'npm test' }, { text: 'ok' }), 'b', 'c'), 'c', 'd').say('두 군데 더 고쳤습니다.');
  const helper = (f, description) => f.tool('Agent', { description, subagent_type: 'general-purpose', prompt: description }, { error: 'Agent failed: the model stopped' });
  const failing = helper(helper(fake().prompt('어제 일').tick(MIN), '지난 턴의 조사').end('끝냈습니다.').tick(5 * MIN).prompt('오늘 일'), '이번 턴의 조사').say('다시 해 보겠습니다.');
  const { index } = await indexOf([stale, failing]);
  const rows = index.overview().sessions;
  const [s, f] = [stale.id, failing.id].map((id) => glanceEntries(rows).find((e) => e.id === id));
  assert.equal((await index.detail(stale.id)).evidenceDetail.editsAfter, 2);
  assert.deepEqual([rowOf(index, stale.id).editsAfter, s.editsAfter], [2, 2], 'the row and its glance entry say the two edits after the passing check');
  assert.deepEqual([rowOf(index, failing.id).agents.failed, f.agents.failed], [1, 1], 'the subagent that failed in this turn counts; the one from the turn before does not');
  assert.deepEqual([rowOf(index, stale.id).agents.failed, s.agents.failed], [0, 0]);
});

// ── whether the session's process runs: true, false, or not known (D84) ──────────────────────────────────────────────
// `live` stays the boolean it was (true only for a live registry entry); `alive` says, beside it, whether "not live" was
// seen or only not seen: false where the registry can be read here and proves the process gone, null where it cannot.
const NS = 'pid:[4026531836]';
const here = `linux:abc123:${NS}`;
const elsewhere = 'linux:def456:pid:[4026532999]';
const liveness = (index, id) => { const r = rowOf(index, id); return [r.alive, r.live]; };

test('a session with a live registry entry is alive (true) — remote or headless alike: the entrypoint does not decide', async () => {
  const cli = fake().prompt('go').say('working').live('busy', { pidDomain: here });
  const remote = fake({ entrypoint: 'remote' }).prompt('환불 API를 만들어줘').say('만듭니다.').live('busy', { pidDomain: here });
  const headless = fake().headless().prompt('README 요약해줘').say('요약합니다.').live('busy', { pidDomain: here });
  const { index } = await indexOf([cli, remote, headless], { pidNamespace: () => NS });
  for (const f of [cli, remote, headless]) assert.deepEqual(liveness(index, f.id), [true, true], f.id);
  const d = await index.detail(remote.id);
  assert.deepEqual([d.alive, d.live, d.entrypoint], [true, true, 'remote'], 'the detail carries what the row carries');
});

test('where the registry can be read here, no entry or a dead pid proves the process gone (false): a finished `claude -p`, a closed terminal', async () => {
  const running = fake().prompt('go').say('working').live('busy', { pidDomain: here });   // the registry folder is there and readable
  const done = fake().headless().prompt('README 요약해줘').end('요약했습니다.');           // `-p` exited: its entry went with it
  const closed = fake({ entrypoint: 'remote' }).prompt('환불 API').end('만들었습니다.');   // a remote session whose process ended
  const { index } = await indexOf([running, done, closed], { pidNamespace: () => NS });
  assert.deepEqual(liveness(index, done.id), [false, false]);
  assert.deepEqual(liveness(index, closed.id), [false, false]);
  assert.equal((await index.detail(done.id)).alive, false);
  // An entry whose pid no longer answers is gone too.
  const dead = await indexOf([fake().prompt('go').end('ok').live('idle', { pidDomain: here })], { pidNamespace: () => NS, isAlive: () => false });
  assert.deepEqual(dead.index.overview().sessions.map((r) => [r.alive, r.live]), [[false, false]]);
});

test('where the registry cannot be seen from here, alive is not known (null) and live stays false: no registry, another pid namespace, no /proc', async () => {
  // No registry folder at all (a tree with no live session, an older Claude Code, another machine's copy).
  const bare = fake().prompt('go').end('ok');
  const none = await indexOf([bare], { pidNamespace: () => NS });
  assert.deepEqual(liveness(none.index, bare.id), [null, false]);
  assert.equal((await none.index.detail(bare.id)).alive, null);
  assert.equal(none.index.health().roots[0].registry, false, 'the health says there is no registry to read');
  // A remote session whose entry was written in another pid namespace (a container): its pid cannot be checked here,
  // and nothing in that root proves another session gone either.
  const remote = fake({ entrypoint: 'remote' }).prompt('환불 API').say('만듭니다.').live('busy', { pidDomain: elsewhere });
  const other = fake().prompt('또').end('ok');
  const foreign = await indexOf([remote, other], { pidNamespace: () => NS });
  assert.deepEqual(liveness(foreign.index, remote.id), [null, false]);
  assert.deepEqual(liveness(foreign.index, other.id), [null, false]);
  // No pid namespace to compare (Windows, macOS): an entry written inside Linux cannot be checked.
  const linux = fake().headless().prompt('README 요약해줘').say('요약합니다.').live('busy', { pidDomain: here });
  const noProc = await indexOf([linux], { pidNamespace: () => null });
  assert.deepEqual(liveness(noProc.index, linux.id), [null, false]);
});

test('alive and the status read the registry the same way: a finished `claude -p` rests as done only where its process is known gone', async () => {
  const done = fake().headless().prompt('README 요약해줘').end('요약했습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [done]);
  const state = new State(tmpDir('centaur-home-'), () => T0 + 30 * MIN);
  const make = () => new Index({ roots: [root], state, desk: new Desk({ state, clock: () => T0 + 30 * MIN }), now: () => T0 + 30 * MIN, isAlive: () => true, pidNamespace: () => NS });
  const unknown = make();
  await unknown.scan();
  // An empty registry folder can be read: then no entry proves the process gone.
  fs.mkdirSync(path.join(root, 'sessions'));
  const known = make();
  await known.scan();
  const [u, k] = [rowOf(unknown, done.id), rowOf(known, done.id)];
  assert.deepEqual([u.alive, u.status.basis], [null, 'inferred']);
  assert.notEqual(u.status.reason, 'headless_done', 'not seen is not gone');
  assert.deepEqual([k.alive, k.status.state, k.status.reason, k.status.basis], [false, 'idle', 'headless_done', 'observed']);
});

test('a registry entry that does not read, or a registry folder that does not list, proves nothing gone: alive is null, not false', async () => {
  const at = T0 + 30 * MIN;
  // Each case: a running session whose own entry cannot be read here, beside one whose entry reads.
  const cases = [
    ['an entry torn mid-write', (id) => `{"pid":4242,"sessionId":"${id}","status":"bu`],
    ['an entry that names its session another way', (id) => JSON.stringify({ pid: 4242, session_id: id, status: 'busy', pidDomain: here })],
    ['an entry with no pid to check', (id) => JSON.stringify({ pid: '4242', sessionId: id, status: 'busy', pidDomain: here })],
    ['an entry that is not an object', () => '[]'],
  ];
  for (const [what, entry] of cases) {
    const running = fake().prompt('go').say('working');
    const readable = fake().prompt('또').say('working').live('busy', { pidDomain: here });
    const root = tmpDir('centaur-claude-');
    writeTree(root, [running, readable]);
    fs.writeFileSync(path.join(root, 'sessions', '4242.json'), entry(running.id));
    const state = new State(tmpDir('centaur-home-'), () => at);
    const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => true, pidNamespace: () => NS });
    await index.scan();
    assert.deepEqual(liveness(index, running.id), [null, false], what);
    assert.equal(rowOf(index, running.id).status.basis, 'inferred', `${what}: the status does not observe it gone either`);
    assert.equal((await index.detail(running.id)).alive, null, what);
    assert.deepEqual(liveness(index, readable.id), [true, true], `${what}: an entry that reads is read as before`);
  }
  // A `sessions` that is there but cannot be listed (here a file; a folder this process may not read is the same).
  const quiet = fake().prompt('go').say('working');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [quiet]);
  fs.writeFileSync(path.join(root, 'sessions'), '');
  const state = new State(tmpDir('centaur-home-'), () => at);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => true, pidNamespace: () => NS });
  await index.scan();
  assert.deepEqual(liveness(index, quiet.id), [null, false], 'a registry folder that does not list');
  assert.equal(rowOf(index, quiet.id).status.basis, 'inferred');
});

test('when a root turns from checkable to not (or back), the sessions without an entry there change: the scan reports them', async () => {
  const closed = fake().prompt('go').end('ok');
  const running = fake().prompt('또').say('working').live('busy', { pidDomain: here });   // its own entry decides it: unchanged
  const root = tmpDir('centaur-claude-');
  writeTree(root, [closed, running]);
  const at = T0 + 30 * MIN;
  const state = new State(tmpDir('centaur-home-'), () => at);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => true, pidNamespace: () => NS });
  await index.scan();
  assert.deepEqual([rowOf(index, closed.id).alive, rowOf(index, running.id).alive], [false, true], 'a registry every entry of which reads: no entry proves it gone');
  // A session in another pid namespace (a container sharing the config folder) writes its entry: nothing here can be
  // checked against that root any more.
  const foreign = path.join(root, 'sessions', '77.json');
  fs.writeFileSync(foreign, JSON.stringify({ pid: 77, sessionId: 'someone-else', status: 'busy', pidDomain: elsewhere }));
  assert.deepEqual(await index.scan(), [closed.id]);
  assert.equal(rowOf(index, closed.id).alive, null);
  fs.rmSync(foreign);
  assert.deepEqual(await index.scan(), [closed.id]);
  assert.equal(rowOf(index, closed.id).alive, false);
});

test('an entry removed between listing and reading is a session that ended, not one that did not read: the root stays checkable and nothing flaps', async (t) => {
  const closed = fake().prompt('go').end('ok');
  const running = fake().prompt('또').say('working').live('busy', { pidDomain: here });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [closed, running]);
  const ending = path.join(root, 'sessions', '9999.json');
  fs.writeFileSync(ending, JSON.stringify({ pid: 9999, sessionId: 'just-ended', status: 'idle', pidDomain: here }));
  const at = T0 + 30 * MIN;
  const state = new State(tmpDir('centaur-home-'), () => at);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => at }), now: () => at, isAlive: () => true, pidNamespace: () => NS });
  await index.scan();
  assert.equal(rowOf(index, closed.id).alive, false);
  // The session ends while the registry is being read: its entry is listed, then gone before it is read (ENOENT).
  const read = fs.readFileSync;
  const gone = (file, ...rest) => {
    if (path.resolve(String(file)) === path.resolve(ending)) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' });
    return read.call(fs, file, ...rest);
  };
  t.mock.method(fs, 'readFileSync', gone);
  assert.deepEqual(await index.scan(), [], 'no session changed');
  assert.deepEqual([rowOf(index, closed.id).alive, rowOf(index, running.id).alive], [false, true]);
  t.mock.restoreAll();
  // An entry that is there but cannot be read (here EACCES) still proves nothing gone.
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (path.resolve(String(file)) === path.resolve(ending)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return read.call(fs, file, ...rest);
  });
  assert.deepEqual(await index.scan(), [closed.id]);
  assert.equal(rowOf(index, closed.id).alive, null);
});

// ── the tower's own telemetry lines are not Claude Code's hooks (D86) ───────────────────────────────────────────────
test('the tower\'s own telemetry lines (Stopped, Answered, Wait, NorthStar) are read but not counted: hook.count, hook.last and hooked skip them', async () => {
  assert.deepEqual([...SYNTHETIC_EVENTS].sort(), ['Answered', 'NorthStar', 'Stopped', 'Wait']);
  const f = fake().prompt('go').say('working');
  const quiet = fake().prompt('또').say('working');
  const { index } = await indexOf([f, quiet], { now: f.clock + MIN });
  const at = f.clock;
  index.state.appendEvent(f.id, { ts: at, event: 'UserPromptSubmit' });
  index.state.appendEvent(f.id, { ts: at + 1000, event: 'Stopped', via: 'PreToolUse' });
  index.state.appendEvent(f.id, { ts: at + 2000, event: 'Answered', kind: 'question' });
  index.state.appendEvent(f.id, { ts: at + 3000, event: 'Wait', phase: 'armed' });
  index.state.appendEvent(f.id, { ts: at + 3500, event: 'NorthStar', via: 'SessionStart', trigger: 'compact', chars: 9, pinAt: at - 1000 });
  // A session the tower wrote lines for but where no hook of Claude Code's ran is not hooked.
  index.state.appendEvent(quiet.id, { ts: at, event: 'Wait', phase: 'armed' });
  index.state.appendEvent(quiet.id, { ts: at, event: 'Stopped', via: 'Stop' });
  index.state.appendEvent(quiet.id, { ts: at, event: 'NorthStar', via: 'UserPromptSubmit', trigger: 'every', chars: 9, pinAt: at - 1000 });
  await index.scan();
  const d = await index.detail(f.id);
  assert.deepEqual([d.hook.count, d.hook.last], [1, { event: 'UserPromptSubmit', ts: at }]);
  assert.equal(rowOf(index, f.id).hooked, true);
  const q = await index.detail(quiet.id);
  assert.deepEqual([q.hook.count, q.hook.last, q.hooked], [0, null, false]);
  assert.equal(index.health().hooked, 1);
  // A line of Claude Code's after them is counted as before, and the lines between change nothing it folds.
  index.state.appendEvent(f.id, { ts: at + 4000, event: 'SessionEnd' });
  await index.scan();
  const after = await index.detail(f.id);
  assert.deepEqual([after.hook.count, after.hook.last, after.hook.endedAt], [2, { event: 'SessionEnd', ts: at + 4000 }, at + 4000]);
});

// ── the observation hooks, folded (D86) ─────────────────────────────────────────────────────────────────────────────
test('Notification\'s elicitation types open an MCP input wait per scope, closed by its end, by the tool finishing in that scope, and by an Interrupt', async () => {
  const f = fake().prompt('go').say('working');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const at = f.clock;
  const ev = (ts, event, extra = {}) => index.state.appendEvent(f.id, { ts: at + ts, event, ...extra });
  const hook = async () => { await index.scan(); return (await index.detail(f.id)).hook; };
  ev(1000, 'Notification', { notification_type: 'elicitation_dialog' });
  ev(2000, 'Notification', { notification_type: 'elicitation_url_dialog', agent_id: 'a1' });
  assert.equal((await hook()).elicitSince, at + 1000, 'the earliest open wait');
  ev(3000, 'Notification', { notification_type: 'elicitation_complete' });
  assert.equal((await hook()).elicitSince, at + 2000, 'the main wait closed; the subagent\'s is still open');
  ev(4000, 'PostToolBatch', { tool_use_ids: [], agent_id: 'a1' });
  assert.equal((await hook()).elicitSince, null, 'the subagent\'s tool finished in its scope');
  ev(5000, 'Notification', { notification_type: 'elicitation_dialog' });
  ev(6000, 'Notification', { notification_type: 'elicitation_response' });
  assert.equal((await hook()).elicitSince, null, 'a response closes it too');
  ev(7000, 'Notification', { notification_type: 'elicitation_dialog' });
  ev(8000, 'PostToolUse', { tool_use_id: 't1', agent_id: 'other' });
  assert.equal((await hook()).elicitSince, at + 7000, 'a tool finishing in another scope does not');
  ev(9000, 'UserPromptSubmit');
  assert.equal((await hook()).elicitSince, null);
  ev(10000, 'Notification', { notification_type: 'elicitation_dialog' });
  ev(11000, 'Interrupt', { source: 'user', reason: 'stop', via: 'terminal' });
  assert.equal((await hook()).elicitSince, null);
});

test('the quota notifications are kept as the last one with its time; an Interrupt of the main session is kept and clears its permission prompts; SessionStart forgets both', async () => {
  const f = fake().prompt('go').say('working');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const at = f.clock;
  const ev = (ts, event, extra = {}) => index.state.appendEvent(f.id, { ts: at + ts, event, ...extra });
  const hook = async () => { await index.scan(); return (await index.detail(f.id)).hook; };
  for (const [i, kind] of ['fired', 'stale', 'disabled'].entries()) {
    ev(1000 + i, 'Notification', { notification_type: `quota_auto_resume_${kind}` });
    assert.deepEqual((await hook()).quota, { kind, ts: at + 1000 + i }, kind);
  }
  ev(2000, 'Notification', { notification_type: 'quota_auto_resume_something_new' });
  assert.equal((await hook()).quota.kind, 'disabled', 'a type not known here changes nothing');
  ev(3000, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 't1', input_hash: 'h' });
  ev(3100, 'PermissionRequest', { tool_name: 'Bash', input_hash: 'h' });
  assert.equal((await hook()).permissionSince, at + 3100);
  ev(4000, 'Interrupt', { source: 'user', reason: 'stop', via: 'terminal', agent_id: 'a1' });
  assert.deepEqual([(await hook()).interruptedAt, (await hook()).permissionSince], [null, at + 3100], 'a subagent\'s interrupt is not the session\'s');
  ev(5000, 'Interrupt', { source: 'user', reason: 'stop', via: 'terminal' });
  const h = await hook();
  assert.deepEqual([h.interruptedAt, h.permissionSince], [at + 5000, null]);
  ev(6000, 'SessionStart', { source: 'resume' });
  const s = await hook();
  assert.deepEqual([s.interruptedAt, s.quota], [null, null]);
});

test('a SessionStart written after the session\'s SessionEnd does not erase that end when it ran in the background (startup, clear, fork: D103) or mid-session (compact); a resume does, and so does an older line that names no source (V2-4)', async () => {
  for (const [source, erases] of [['startup', false], ['clear', false], ['fork', false], ['compact', false], ['resume', true], [null, true], [undefined, true]]) {
    const f = fake().prompt('go').end('done');
    const { index } = await indexOf([f], { now: f.clock + MIN });
    const at = f.clock;
    index.state.appendEvent(f.id, { ts: at + 1000, event: 'SessionEnd', reason: 'other' });
    index.state.appendEvent(f.id, { ts: at + 1200, event: 'SessionStart', ...(source === undefined ? {} : { source }) });
    await index.scan();
    assert.equal((await index.detail(f.id)).hook.endedAt, erases ? null : at + 1000, String(source));
  }
});

test('a SessionStart that ran in the background (startup, clear, fork: D103) or mid-session (compact) and was written after an Esc or a usage-limit notice keeps them, as it keeps an end: an Esc in the first moment of a session still reads as the human\'s turn, interrupted; a resume and an older line that names no source erase them (C3)', async () => {
  for (const [source, erases] of [['startup', false], ['clear', false], ['fork', false], ['compact', false], ['resume', true], [null, true], [undefined, true]]) {
    const f = fake().prompt('요약해줘').say('읽는 중');
    const { index } = await indexOf([f], { now: f.clock + 5000 });
    const at = f.clock;
    index.state.appendEvent(f.id, { ts: at + 5, event: 'Notification', notification_type: 'quota_auto_resume_stale' });
    index.state.appendEvent(f.id, { ts: at + 10, event: 'Interrupt', source: 'user', reason: null });
    index.state.appendEvent(f.id, { ts: at + 20, event: 'SessionStart', ...(source === undefined ? {} : { source }) });
    await index.scan();
    const d = await index.detail(f.id);
    assert.deepEqual([d.hook.interruptedAt, d.hook.quota], erases ? [null, null] : [at + 10, { kind: 'stale', ts: at + 5 }], String(source));
    if (!erases) assert.deepEqual([d.status.state, d.status.reason], ['your_turn', 'interrupted'], String(source));
  }
});

test('a StopFailure of the main session ends its turn as the hooks saw it: its permission prompts and MCP input waits close', async () => {
  const f = fake().prompt('go').say('working');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const at = f.clock;
  const ev = (ts, event, extra = {}) => index.state.appendEvent(f.id, { ts: at + ts, event, ...extra });
  ev(1000, 'Notification', { notification_type: 'permission_prompt' });
  ev(1100, 'Notification', { notification_type: 'elicitation_dialog' });
  await index.scan();
  assert.ok((await index.detail(f.id)).hook.permissionSince !== null);
  ev(2000, 'StopFailure', { error: 'rate_limit', agent_id: 'a1' });
  await index.scan();
  assert.ok((await index.detail(f.id)).hook.permissionSince !== null, 'a subagent\'s failure is not the session\'s');
  ev(3000, 'StopFailure', { error: 'rate_limit' });
  await index.scan();
  const h = (await index.detail(f.id)).hook;
  assert.deepEqual([h.permissionSince, h.elicitSince, h.count], [null, null, 4]);
});

test('the tower\'s Stopped line: the main session\'s is kept as stoppedAt, one at a permission check closes that scope\'s prompts — not counted, so it enters the signature itself (D86)', async () => {
  const f = fake().prompt('go').say('working');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const at = f.clock;
  const ev = (ts, event, extra = {}) => index.state.appendEvent(f.id, { ts: at + ts, event, ...extra });
  ev(1000, 'PreToolUse', { tool_name: 'Write', tool_use_id: 't1', input_hash: 'h' });
  ev(1100, 'PermissionRequest', { tool_name: 'Write', input_hash: 'h' });
  await index.scan();
  assert.equal((await index.detail(f.id)).hook.permissionSince, at + 1100);
  ev(1200, 'Stopped', { via: 'PermissionRequest' });
  assert.deepEqual(await index.scan(), [f.id], 'the scan reports the change though hook.count did not move');
  const h = (await index.detail(f.id)).hook;
  assert.deepEqual([h.count, h.stoppedAt, h.permissionSince], [2, at + 1200, null]);
  ev(1300, 'Stopped', { via: 'PostToolBatch', agent_id: 'a1' });
  await index.scan();
  assert.equal((await index.detail(f.id)).hook.stoppedAt, at + 1200, 'a subagent stopped is not the session stopped');
});

/** A session whose last turn a usage limit stopped (GROUND-TRUTH §2), the reset an hour on. */
const limitedBy = (f) => { f.prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }); return f.rateLimited('five_hour', f.clock + 60 * MIN); };

test('the settings reader is asked only of a session whose last turn a usage limit stopped: every other one costs nothing and is not known (D87)', async () => {
  const plain = fake({ cwd: '/work/plain' }).prompt('go').say('working');
  const limited = limitedBy(fake({ cwd: '/work/limited' }));
  // A limit that stopped an earlier turn: the human took the session up again, and its last turn is an ordinary one.
  const before = limitedBy(fake({ cwd: '/work/before' })).prompt('again').end('done');
  const headless = limitedBy(fake({ cwd: '/work/headless' }).headless());
  const remote = limitedBy(fake({ cwd: '/work/remote', entrypoint: 'remote' }));
  const asked = [];
  const { index } = await indexOf([plain, limited, before, headless, remote], { now: limited.clock + MIN, autoContinue: (cwd) => { asked.push(cwd); return true; } });
  index.overview();
  const ctxOf = (f) => { const e = index.entries.get(f.id); return index.statusCtx(e, index.agentRows(e)).autoContinue; };
  assert.deepEqual([plain, limited, before, headless, remote].map(ctxOf), [null, true, null, false, null]);
  assert.deepEqual([...new Set(asked)], ['/work/limited'], 'asked of the limited interactive session alone');
  assert.equal(rowOf(index, limited.id).status.auto, true);
});

test('the status is given the folded observations and whether the session continues by itself after a usage limit: injected, not known by default (D87)', async () => {
  const cli = limitedBy(fake());
  const remote = limitedBy(fake({ entrypoint: 'remote' }));
  const headless = limitedBy(fake().headless());
  const { index } = await indexOf([cli, remote, headless]);
  const ctxOf = (idx, f) => { const e = idx.entries.get(f.id); return idx.statusCtx(e, idx.agentRows(e)); };
  assert.deepEqual([cli, remote, headless].map((f) => ctxOf(index, f).autoContinue), [null, null, false], 'without the setting reader: not known, but a headless session never waits');
  const asked = [];
  const told = await indexOf([cli, remote, headless], { now: cli.clock + MIN, autoContinue: (cwd) => { asked.push(cwd); return true; } });
  assert.deepEqual([cli, remote, headless].map((f) => ctxOf(told.index, f).autoContinue), [true, null, false]);
  assert.ok(asked.length > 0 && asked.every((cwd) => cwd === '/work/shop-api'), 'asked for the interactive session alone, with where it runs');
  const broken = await indexOf([cli], { autoContinue: () => { throw new Error('unreadable'); } });
  assert.equal(ctxOf(broken.index, cli).autoContinue, null);
  const at = cli.clock;
  told.index.state.appendEvent(cli.id, { ts: at, event: 'Notification', notification_type: 'elicitation_dialog' });
  told.index.state.appendEvent(cli.id, { ts: at + 1, event: 'Notification', notification_type: 'quota_auto_resume_stale' });
  told.index.state.appendEvent(cli.id, { ts: at + 2, event: 'Interrupt', source: 'user' });
  told.index.state.appendEvent(cli.id, { ts: at + 3, event: 'Notification', notification_type: 'elicitation_dialog' });
  await told.index.scan();
  const { hook } = ctxOf(told.index, cli);
  assert.deepEqual([hook.elicitSince, hook.quota, hook.interruptedAt], [at + 3, { kind: 'stale', ts: at + 1 }, at + 2]);
});

test('a row carries when its last approval request went back to the terminal unwatched, and its stop state; a change to either is reported by the scan', async () => {
  const f = fake().prompt('배포해줘').say('준비합니다.');
  const now = f.clock + MIN;   // at work: a resting session ends an armed stop (C19)
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  const index = new Index({ roots: [root], state, desk, now: () => now, isAlive: () => true });
  await index.scan();
  assert.equal(rowOf(index, f.id).status.state, 'working');
  assert.deepEqual([rowOf(index, f.id).gaveBackAt, rowOf(index, f.id).stop], [null, null]);
  desk.withdrawApproval(desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push -f', rule: 'force-push' }).id, 'unwatched');
  assert.deepEqual(await index.scan(), [f.id]);
  assert.equal(rowOf(index, f.id).gaveBackAt, now);
  desk.armStop(f.id, { by: '페이지' });
  assert.deepEqual(await index.scan(), [f.id]);
  assert.equal(rowOf(index, f.id).stop, 'armed');
  desk.stopFor(f.id, { via: 'PostToolBatch' });
  assert.deepEqual(await index.scan(), [f.id]);
  assert.equal(rowOf(index, f.id).stop, 'applied');
});

test('a decided approval\'s head says when a stop settled it', async () => {
  const f = fake().prompt('배포해줘').say('준비합니다.');
  const { index } = await indexOf([f]);
  index.desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push -f', rule: 'force-push' });
  index.desk.armStop(f.id, { by: '페이지' });
  index.desk.decideApproval(index.desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'rm -rf build', rule: 'rm-recursive' }).id, 'deny', 'stopped');
  const [stopped, denied] = (await index.detail(f.id)).approvalsDecided;
  assert.deepEqual([stopped.decision, stopped.stopped, denied.decision, denied.stopped], ['deny', true, 'deny', false]);
});

test('a main Stopped line read in a later scan than its tool batch\'s line changes nothing counted but stoppedAt: the scan still reports it (F8)', async () => {
  const f = fake().prompt('go').say('working');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const at = f.clock;
  index.state.appendEvent(f.id, { ts: at + 1000, event: 'PostToolBatch', tool_use_ids: [] });
  await index.scan();
  index.state.appendEvent(f.id, { ts: at + 1100, event: 'Stopped', via: 'PostToolBatch' });
  assert.deepEqual(await index.scan(), [f.id]);
  const h = (await index.detail(f.id)).hook;
  assert.deepEqual([h.count, h.stoppedAt, h.permissionSince], [1, at + 1100, null]);
});

test('Claude Code\'s settings reader plugs into the index as it is: asked with the session\'s folder, its answer is what the status is given (D87)', async () => {
  const cli = limitedBy(fake());
  const ctxOf = (idx, f) => { const e = idx.entries.get(f.id); return idx.statusCtx(e, idx.agentRows(e)); };
  const files = { managedDir: '/nonexistent-managed', list: () => [], env: { HOME: '/nonexistent-home' }, platform: 'linux' };
  const on = await indexOf([cli], { autoContinue: autoContinueReader({ ...files, read: () => null }) });
  assert.equal(ctxOf(on.index, cli).autoContinue, true, 'no settings file names it: on, as Claude Code\'s default');
  const off = await indexOf([cli], { autoContinue: autoContinueReader({ ...files, read: () => ({ autoContinueAtUsageLimit: false }) }) });
  assert.equal(ctxOf(off.index, cli).autoContinue, false);
});

test('the settings are asked of the folder the running process started in: its live registry entry\'s, else where the session started — not where a `cd` took it (D87)', async () => {
  // Claude Code reads a project's settings from the folder it was started in; a `cd` in the session moves the folder its
  // later records carry (session.cwdNow), not that one.
  const moved = (o = {}) => {
    const f = fake({ cwd: '/work/shop-api', ...o }).prompt('go');
    f.cwd = '/work/shop-api/packages/api';
    limitedBy(f);
    f.cwd = '/work/shop-api';   // the transcript stays in the start folder's project folder
    return f;
  };
  // No registry here: nothing says where its process started, nor that it is gone.
  const quiet = moved();
  // Resumed from another folder: that process started there, and its registry entry says so (GROUND-TRUTH §2, the registry).
  const resumed = moved().live('idle', { cwd: '/work/elsewhere' });
  let asked = null;
  const reader = { now: quiet.clock + MIN, autoContinue: (cwd) => { asked = cwd; return true; } };
  const askedOf = async (f) => { const { index } = await indexOf([f], reader); asked = null; index.autoContinueOf(index.entries.get(f.id)); return [index.entries.get(f.id).session.cwdNow, asked]; };
  assert.deepEqual(await askedOf(quiet), ['/work/shop-api/packages/api', '/work/shop-api'], 'the session did move; asked where it started');
  assert.deepEqual(await askedOf(resumed), ['/work/shop-api/packages/api', '/work/elsewhere']);
});

test('a limited session whose process is known gone is not asked either: nothing continues it, so the answer is of no use (D87)', async () => {
  // Its registry entry's pid is dead; another's process reported its end (SessionEnd) after its last record.
  const dead = limitedBy(fake({ cwd: '/work/dead' })).live('idle', { pid: 999_999 });
  const ended = limitedBy(fake({ cwd: '/work/ended' })).live('idle');
  const waiting = limitedBy(fake({ cwd: '/work/waiting' })).live('idle');
  const asked = [];
  const { index } = await indexOf([dead, ended, waiting], { now: waiting.clock + MIN, isAlive: (pid) => pid !== 999_999, autoContinue: (cwd) => { asked.push(cwd); return true; } });
  index.state.appendEvent(ended.id, { ts: ended.clock + 1000, event: 'SessionEnd' });
  await index.scan();
  asked.length = 0;
  index.overview();
  const ctxOf = (f) => { const e = index.entries.get(f.id); return index.statusCtx(e, index.agentRows(e)).autoContinue; };
  assert.deepEqual([dead, ended, waiting].map(ctxOf), [null, null, true]);
  assert.deepEqual([...new Set(asked)], ['/work/waiting']);
});

test('a session found under another account\'s config root (--root, D64) has its settings asked with that root: Claude Code read its user settings from the folder it ran with (D87)', async () => {
  // Two config roots, a limited session under each, started in the same folder. Temporary folders only: this process's
  // own config folder (CLAUDE_CONFIG_DIR) says off, the first root on, the second off; the managed folder is the test's.
  const dir = tmpDir('centaur-claude-roots-');
  const rootOf = (name, value) => {
    const root = path.join(dir, name);
    fs.mkdirSync(root);
    if (value !== undefined) fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ autoContinueAtUsageLimit: value }));
    return root;
  };
  const own = rootOf('own', false);
  const on = rootOf('on', true);
  const off = rootOf('off', false);
  const cwd = path.join(dir, 'shop-api');
  const a = limitedBy(fake({ cwd }));
  const b = limitedBy(fake({ cwd }));
  writeTree(on, [a]);
  writeTree(off, [b]);
  const now = Math.max(a.clock, b.clock) + MIN;
  const indexOver = async (autoContinue) => {
    const state = new State(tmpDir('centaur-home-'), () => now);
    const index = new Index({ roots: [on, off], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true, autoContinue });
    await index.scan();
    return index;
  };
  const ctxOf = (index, f) => { const e = index.entries.get(f.id); return index.statusCtx(e, index.agentRows(e)).autoContinue; };
  // The reader is told the root each session was found under, with its folder.
  const asked = [];
  const told = await indexOver((where, root) => { asked.push([where, root]); return true; });
  assert.deepEqual([ctxOf(told, a), ctxOf(told, b)], [true, true]);
  assert.deepEqual(new Set(asked.map((x) => x.join(' | '))), new Set([`${cwd} | ${on}`, `${cwd} | ${off}`]));
  // Claude Code's settings reader as the live readers build it: each session reads its own root's.
  useManagedSettingsDir(path.join(dir, 'managed'));
  try {
    const index = await indexOver(autoContinueReader({ env: { CLAUDE_CONFIG_DIR: own, HOME: dir } }));
    assert.deepEqual([ctxOf(index, a), ctxOf(index, b)], [true, false], 'the on root\'s session on, the off root\'s off: neither this process\'s own nor the other\'s');
    assert.deepEqual([rowOf(index, a.id).status.auto, rowOf(index, b.id).status.auto], [true, undefined]);
  } finally { useManagedSettingsDir(null); }
});

test('opening a session whose turn only the Interrupt report says was cut clears its review, as opening the same turn with the Esc recorded does: what the human saw is the session as it reads, the cut (G-N3, V-G3a)', async () => {
  const esc = (f) => f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } });
  const reported = fake().prompt('run the suite').say('Running.').pending('Bash', { command: 'npm test' });
  const recorded = esc(fake().prompt('run the suite').say('Running.').pending('Bash', { command: 'npm test' }).tick(3000));
  const root = tmpDir('centaur-claude-');
  writeTree(root, [reported, recorded]);
  const clock = { t: reported.clock + 3000 };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => clock.t }), now: () => clock.t, isAlive: () => true });
  await index.scan();
  state.appendEvent(reported.id, { ts: clock.t, event: 'Interrupt', source: 'user' });
  clock.t += MIN;
  await index.scan();
  const codes = (f) => rowOf(index, f.id).attention.map((a) => a.code);
  for (const f of [reported, recorded]) assert.deepEqual(codes(f), ['review', 'interrupted'], `before it is opened: ${f === reported ? 'reported' : 'recorded'}`);
  index.markSeen(reported.id);
  index.markSeen(recorded.id);
  clock.t += MIN;
  await index.scan();
  for (const f of [reported, recorded]) {
    const r = rowOf(index, f.id);
    assert.deepEqual([r.status.state, r.status.reason, r.unread, codes(f)], ['your_turn', 'interrupted', false, ['interrupted']], `opened: ${f === reported ? 'reported' : 'recorded'}`);
  }
});

test('the seen mark is never later than the tower\'s clock: an Interrupt report stamped ahead of it is seen up to now, so the next report is still news (V-9a)', async () => {
  const f = fake().prompt('run the suite').say('Running.').pending('Bash', { command: 'npm test' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const clock = { t: f.clock + 3000 };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => clock.t }), now: () => clock.t, isAlive: () => true });
  await index.scan();
  state.appendEvent(f.id, { ts: clock.t + 60 * MIN, event: 'Interrupt', source: 'user' });
  clock.t += MIN;
  await index.scan();
  index.markSeen(f.id);
  assert.ok(state.seen(f.id) <= clock.t, `seen ${state.seen(f.id) - clock.t} ms ahead of the clock`);
});

// ── waking (D93): what the index tells the desk and what rows carry ─────────────────────────────────────────────────
const WAKE_ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
/** A tower's desk with waking on, on a tree of resting live sessions of a Claude Code that wakes; hooked by default. */
async function wakeIndex(sessions, { now = Math.max(...sessions.map((s) => s.clock)) + 30_000, hooked = sessions, policy = WAKE_ON } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: now };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  fs.writeFileSync(state.configFile(), JSON.stringify(policy));
  for (const s of hooked) state.appendEvent(s.id, { event: 'UserPromptSubmit', ts: s.clock - 1000 });
  const desk = new Desk({ state, clock: () => clock.t });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true });
  await index.scan();
  const arm = (f, o = {}) => {
    const waiter = (o.waiter ?? crypto.randomBytes(16).toString('hex'));
    const r = desk.armWake({ sessionId: f.id, waiter, endsOnQuestion: false, endKey: null, background: 0, ppid: o.ppid ?? 7000, pid: 7001, hardSec: 43_500 }, { ...index.wakeArmFacts(f.id), policy: state.config() });
    return { waiter, r };
  };
  return { root, clock, state, desk, index, arm, rewrite: () => writeTree(root, sessions) };
}
const resting = (o = {}) => fake({ version: '2.1.346', ...o }).prompt('README를 고쳐줘').end('고쳤습니다.').live('idle');

test('a row and a detail carry the session\'s wake as src/core/wake.js wakeState says it; off by default, and a read-only desk carries none', async () => {
  const f = resting();
  const off = await wakeIndex([f], { policy: {} });
  assert.deepEqual(rowOf(off.index, f.id).wake, { ready: false, until: null, armedAt: null, ask: null, why: 'off', vars: null, streak: 0 });
  const on = await wakeIndex([f]);
  assert.equal(rowOf(on.index, f.id).wake.why, 'not_armed');
  const { waiter, r } = on.arm(f);
  const poll = on.desk.pollWake(waiter, 25_000, { policy: on.state.config() });
  const row = rowOf(on.index, f.id);
  assert.deepEqual(row.wake, { ready: true, until: r.until, armedAt: on.clock.t, ask: null, why: null, vars: null, streak: 0 });
  assert.deepEqual((await on.index.detail(f.id)).wake, row.wake, 'the detail says what the row says');
  assert.deepEqual(on.index.wakeFor(f.id), row.wake, 'and so does what the routes ask');
  on.desk.wakeDone(waiter, 'deadline');
  await poll;
  // A watch's or a snapshot's index (its desk only shows the journals) has no waiters to tell of.
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const ro = new Index({ roots: [root], state: new State(tmpDir('centaur-home-'), () => on.clock.t), now: () => on.clock.t, isAlive: () => true });
  await ro.scan();
  assert.equal(ro.desk.readOnly, true);
  assert.equal(Object.hasOwn(rowOf(ro, f.id), 'wake'), false);
});

test('the version a wake is judged by is the running process\'s (registry), before the transcript\'s; the registry\'s version is read', async () => {
  const f = fake({ version: '2.1.340' }).prompt('go').end('done').live('idle', { version: '2.1.346' });
  const e = await wakeIndex([f]);
  assert.equal(e.index.registry.get(f.id).version, '2.1.346');
  assert.equal(e.index.wakeArmFacts(f.id).version, '2.1.346');
  assert.equal(rowOf(e.index, f.id).wake.why, 'not_armed', 'not old_claude: the process that runs is new enough');
  // The row says the version its wake was judged by (FB-1): the page reads row.version to know whether "waking is off"
  // applies (web/js/ledger.js wakeApplies), and the detail inherits it.
  assert.equal(rowOf(e.index, f.id).version, '2.1.346');
  assert.equal((await e.index.detail(f.id)).version, '2.1.346');
  const g = fake({ version: '2.1.340' }).prompt('go').end('done').live('idle', { version: undefined });
  const e2 = await wakeIndex([g]);
  assert.deepEqual([rowOf(e2.index, g.id).wake.why, rowOf(e2.index, g.id).wake.vars], ['old_claude', { v: '2.1.340' }]);
  assert.equal(rowOf(e2.index, g.id).version, '2.1.340', 'no live version: the transcript\'s');
  // An entry whose process is gone says nothing of what runs now: the transcript's.
  const h = fake({ version: '2.1.340' }).prompt('go').end('done').live('idle', { version: '2.1.346' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [h]);
  const gone = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), isAlive: () => false });
  await gone.scan();
  assert.equal(rowOf(gone, h.id).version, '2.1.340');
});

test('arming facts: known, headless, the version, and the transcript\'s last assistant record and human prompt as read now', async () => {
  const f = resting();
  const e = await wakeIndex([f]);
  const facts = e.index.wakeArmFacts(f.id);
  const s = e.index.entries.get(f.id).session;
  // openTs: the prompt that opened the newest turn — here the human's (W4-WAKE-1: the prompt the waiter's Stop answered).
  assert.deepEqual(facts, { known: true, headless: false, version: '2.1.346', turnTs: s.lastAssistantTs, promptTs: s.lastPromptTs, openTs: s.lastPromptTs });
  assert.deepEqual(e.index.wakeArmFacts('no-such-session'), { known: false, headless: false, version: null, turnTs: null, promptTs: null, openTs: null });
});

test('a newer turn in the transcript closes the waiter (turn_started): an assistant record or a human prompt newer than at arming — the transcript\'s clock against itself', async () => {
  const f = resting();
  const e = await wakeIndex([f]);
  const { waiter } = e.arm(f);
  const poll = e.desk.pollWake(waiter, 25_000, { policy: e.state.config() });
  // A rescan with nothing new keeps it.
  await e.index.scan();
  assert.notEqual(e.desk.wakeOf(f.id).waiter, null);
  // The human typed in the terminal: a new prompt and its answer.
  f.tick(5_000).prompt('하나 더 고쳐줘').say('고칩니다.');
  e.rewrite();
  e.clock.t += 10_000;
  await e.index.scan();
  assert.deepEqual(await poll, { exit: 'turn_started' });
  assert.equal(e.desk.wakeOf(f.id).last.outcome, 'turn_started');
});

test('the Stop\'s own last answer, written after its waiter armed, is no newer turn: within the settle time an answer alone moves the waiter\'s mark; a human prompt still closes it, and past that time an answer does', async () => {
  // Armed while the turn's last answer is not on disk yet (Claude Code may write it after its Stop hooks start).
  const f = fake({ version: '2.1.346' }).prompt('README를 고쳐줘').say('고치는 중입니다.').live('idle');
  const e = await wakeIndex([f]);
  const { waiter } = e.arm(f);
  const poll = e.desk.pollWake(waiter, 25_000, { policy: e.state.config() });
  const armedTs = e.desk.wakeWaiters.get(waiter).turnTs;
  f.tick(300).end('고쳤습니다.');
  e.rewrite();
  e.clock.t += 1_000;
  await e.index.scan();
  assert.notEqual(e.desk.wakeOf(f.id).waiter, null, 'still waiting: that is the answer its Stop ended on');
  assert.ok(e.desk.wakeWaiters.get(waiter).turnTs > armedTs, 'and the waiter\'s mark is that answer now');
  // Past the settle time an answer alone is a newer turn (one Claude Code opened itself).
  e.clock.t += WAKE_SETTLE_MS;
  f.tick(10_000).say('알림을 받았습니다.');
  e.rewrite();
  await e.index.scan();
  assert.deepEqual(await poll, { exit: 'turn_started' });
  // Within the settle time a human prompt closes it at once.
  const g = resting();
  const e2 = await wakeIndex([g]);
  const w2 = e2.arm(g);
  const poll2 = e2.desk.pollWake(w2.waiter, 25_000, { policy: e2.state.config() });
  g.tick(300).prompt('하나 더 고쳐줘').say('네.');
  e2.rewrite();
  e2.clock.t += 500;
  await e2.index.scan();
  assert.deepEqual(await poll2, { exit: 'turn_started' });
});

test('the waiter\'s woke ids are kept per session: woke then the next waiter\'s armed in one read still confirms the wake (review-wake 6)', async () => {
  const f = resting();
  const e = await wakeIndex([f]);
  const { waiter } = e.arm(f);
  const poll = e.desk.pollWake(waiter, 25_000, { policy: e.state.config() });
  const d = e.desk.queueDirective(f.id, '테스트부터 돌려줘', { when: 'now' });
  e.desk.authorizeWake(f.id, d.id, { rev: d.rev });
  const turnTs = e.index.entries.get(f.id).session.lastAssistantTs;
  assert.deepEqual(e.desk.tryWake(f.id, { resting: true, turnTs }), [d.id]);
  await poll;
  // The woken turn: an answer in the transcript, then the waiter's word and the next Stop's waiter, read together.
  f.tick(3_000).say('테스트를 돌립니다.').end('통과했습니다.');
  e.rewrite();
  e.state.appendEvent(f.id, { event: 'Wait', phase: 'woke', ids: [d.id], ts: f.clock - 2_000 });
  e.state.appendEvent(f.id, { event: 'Wait', phase: 'armed', ts: f.clock });
  e.clock.t += 5_000;
  await e.index.scan();
  assert.equal(e.desk.getDirective(f.id, d.id).status, 'woken');
});

test('moved: a waiter whose Claude Code process the registry now names for another session is closed at the next look', async () => {
  const f = resting();
  const g = resting().live('idle', { pid: 7123 });
  const e = await wakeIndex([f, g]);
  const { waiter } = e.arm(f, { ppid: 7123 });
  const poll = e.desk.pollWake(waiter, 25_000, { policy: e.state.config() });
  await e.index.scan();
  assert.deepEqual(await poll, { exit: 'moved' });
  assert.equal(rowOf(e.index, f.id).wake.why, 'moved');
});

test('the signature moves when a waiter arms and when its window closes, never with a poll; the scan reports it', async () => {
  const f = resting();
  const e = await wakeIndex([f]);
  const sig = () => e.index.signature(e.index.entries.get(f.id));
  const before = sig();
  const { waiter } = e.arm(f);
  const armed = sig();
  assert.notEqual(armed, before);
  assert.deepEqual(await e.index.scan(), [f.id], 'the scan says the session changed');
  e.clock.t += 10_000;
  await e.desk.pollWake(waiter, 1, { policy: e.state.config() });
  assert.equal(sig(), armed, 'a poll is no change');
  assert.deepEqual(await e.index.scan(), []);
  e.clock.t += 45_000;
  assert.notEqual(sig(), armed, 'no poll for 40 s: no longer ready');
});

test('a woken turn is not the human\'s prompt (I6): a prompt record that opens with the wake header moves neither the last prompt nor the desk\'s', async () => {
  const { WAKE_HEADER, wakeText } = await import('../../src/core/wake.js');
  const f = resting();
  const e = await wakeIndex([f]);
  const human = e.index.facts(f.id).lastPromptTs;
  const seenAt = e.desk.prompts.get(f.id)?.ts;
  const text = wakeText([{ id: 'd-1', text: '테스트부터 돌려줘' }], null);
  assert.ok(text.startsWith(WAKE_HEADER));
  // Where a woken turn's words land is not measured: here, as a plain user record (estimated, design-wake §1.2) — a
  // prompt the human typed (origin.kind human) is the human's whatever it begins with (W4 F3).
  f.tick(5_000).promptRaw(text).end('돌렸습니다.');
  e.rewrite();
  e.clock.t += 10_000;
  await e.index.scan();
  assert.equal(e.index.facts(f.id).lastPromptTs, human, 'the human\'s last prompt is still the one they typed');
  assert.equal(e.desk.prompts.get(f.id)?.ts, seenAt, 'the desk was not told of a prompt');
  assert.equal(e.index.wakeArmFacts(f.id).promptTs, human);
});

test('a woken turn\'s record is the tower\'s everywhere (I6): the row\'s intent and the prompt counts stay the human\'s, and its markers deliver what it carried', async () => {
  const { wakeText } = await import('../../src/core/wake.js');
  const f = resting();
  const e = await wakeIndex([f]);
  const { waiter } = e.arm(f);
  const poll = e.desk.pollWake(waiter, 25_000, { policy: e.state.config() });
  const d = e.desk.queueDirective(f.id, '테스트부터 돌려줘', { when: 'now' });
  e.desk.authorizeWake(f.id, d.id, { rev: d.rev });
  assert.deepEqual(e.desk.tryWake(f.id, { resting: true, turnTs: e.index.entries.get(f.id).session.lastAssistantTs }), [d.id]);
  await poll;
  const before = await e.index.detail(f.id);
  assert.equal(rowOf(e.index, f.id).intent, 'README를 고쳐줘');
  // The woken turn's words (where they land is not measured: here, as a plain user record — estimated, design-wake §1.2).
  f.tick(3_000).promptRaw(wakeText([{ id: d.id, text: '테스트부터 돌려줘' }], null)).end('통과했습니다.');
  e.rewrite();
  e.clock.t += 5_000;
  await e.index.scan();
  const detail = await e.index.detail(f.id);
  assert.equal(rowOf(e.index, f.id).intent, 'README를 고쳐줘', 'the row\'s intent is still what the human asked');
  assert.deepEqual([detail.counts.prompts, detail.intents.length], [before.counts.prompts, before.intents.length], 'no prompt of the human\'s was added');
  assert.equal(e.desk.getDirective(f.id, d.id).status, 'delivered', 'its marker says it reached the session');
});

test('a change of the wake policy reaches every row: the next tick reports it with the sweep\'s, so a page reads the new wake (review-wake 15)', async () => {
  const f = resting();
  const e = await wakeIndex([f], { policy: {} });
  const tick = async () => (await e.index.tick()).filter((id) => id === f.id);
  assert.equal(rowOf(e.index, f.id).wake.why, 'off');
  await tick();
  assert.deepEqual(await tick(), []);
  // The human turns waking on: every row's wakeState changes, and nothing else about the session did.
  fs.writeFileSync(e.state.configFile(), JSON.stringify(WAKE_ON));
  assert.deepEqual(await e.index.scan(), [], 'the session itself did not change');
  assert.deepEqual(await tick(), [f.id]);
  assert.equal(rowOf(e.index, f.id).wake.why, 'not_armed');
  assert.deepEqual(await tick(), [], 'once');
  // The window and the limit are the wake's words too (expired {min}, evicted {n}).
  fs.writeFileSync(e.state.configFile(), JSON.stringify({ wake: { ...WAKE_ON.wake, windowMinutes: 120 } }));
  assert.deepEqual(await tick(), [f.id]);
  fs.writeFileSync(e.state.configFile(), JSON.stringify({ wake: { ...WAKE_ON.wake, windowMinutes: 120, maxSessions: 16 } }));
  assert.deepEqual(await tick(), [f.id]);
  // A key that is not the wake's moves no row.
  fs.writeFileSync(e.state.configFile(), JSON.stringify({ wake: { ...WAKE_ON.wake, windowMinutes: 120, maxSessions: 16 }, directives: { chain: 2 } }));
  assert.deepEqual(await tick(), []);
  // And back off: a ready row would offer a wake the server refuses (wake_off) until something else moved it.
  const { waiter } = e.arm(f);
  await e.index.scan();
  assert.equal(rowOf(e.index, f.id).wake.why, null);
  fs.writeFileSync(e.state.configFile(), '{}');
  assert.deepEqual(await tick(), [f.id]);
  assert.equal(rowOf(e.index, f.id).wake.why, 'off');
  e.desk.wakeDone(waiter, 'deadline');
});

test('a woken turn is not the human\'s prompt on the row and the detail either (I6, lesson 9): their lastPromptTs and the "since" baseline stay at the human\'s', async () => {
  const { wakeText } = await import('../../src/core/wake.js');
  const f = fake({ version: '2.1.346' }).prompt('README를 고쳐줘').tool('Edit', { file_path: '/work/shop-api/README.md', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end('고쳤습니다.').live('idle');
  const e = await wakeIndex([f]);
  const human = e.index.facts(f.id).lastPromptTs;
  assert.equal(rowOf(e.index, f.id).since.filesChanged, 1, 'the human\'s turn changed README since they last spoke');
  // The woken turn's words (where they land is not measured: here, as a plain user record — estimated, design-wake §1.2).
  f.tick(5_000).promptRaw(wakeText([{ id: 'd-1', text: '테스트부터 돌려줘' }], null)).end('돌렸습니다.');
  e.rewrite();
  e.clock.t += 10_000;
  await e.index.scan();
  const row = rowOf(e.index, f.id);
  const detail = await e.index.detail(f.id);
  assert.equal(row.lastPromptTs, human, 'the row\'s last prompt is the one the human typed');
  assert.equal(detail.lastPromptTs, human, 'and so is the detail\'s: the page\'s chain note and "since" read it');
  assert.equal(row.since.filesChanged, 1, 'the "since" baseline did not move to the woken turn');
  assert.equal(detail.since.filesChanged, 1);
  // The human types again: their prompt is the last one everywhere.
  f.tick(5_000).prompt('고마워').end('네.');
  e.rewrite();
  e.clock.t += 10_000;
  await e.index.scan();
  const typed = e.index.entries.get(f.id).session.lastPromptTs;
  assert.ok(typed > human);
  assert.deepEqual([rowOf(e.index, f.id).lastPromptTs, e.index.facts(f.id).lastPromptTs, (await e.index.detail(f.id)).lastPromptTs], [typed, typed, typed]);
});

const SHOP = '/work/shop-api';
const change = (file) => ({ file_path: /^(?:\/|[A-Z]:)/.test(file) ? file : `${SHOP}/${file}`, old_string: 'a', new_string: 'b\nc' });
const SED = { command: "sed -i 's/a/b/' src/x.js" };

test('the files a session\'s subagents changed are its changed files, wherever they stood; scratch, another checkout\'s and a failed edit\'s are not', async () => {
  const other = `${SHOP}/.claude/worktrees/other`;
  const f = fake().prompt('go').tool('Edit', change('a.js')).tool('Write', { file_path: `${SHOP}/.claude/skills/x/SKILL.md`, content: 'x' });
  f.agent({ type: 'general-purpose', description: 'here', build: (a) => a.tool('Edit', change('a.js')).tool('Edit', change('b.js')).tool('Edit', change('b.js')).tool('Edit', change('gone.js'), { error: 'no' })
    .tool('Write', { file_path: '/tmp/notes.md', content: 'x' }).tool('Write', { file_path: `${SHOP}/.claude/settings.json`, content: '{}' }).tool('Edit', change(`${other}/src/e.js`)).end('ok') });
  f.workflow({ agents: [
    { label: 'beside', cwd: '/work/shop-web', build: (a) => a.tool('Edit', change('/work/shop-web/c.js')) },
    { label: 'own checkout', worktree: true, build: (a) => a.tool('Edit', change(`${a.cwd}/a2.js`)).tool('Edit', change('/work/shop-web/c2.js')).tool('Edit', change('d.js')) },
  ] });
  const { index } = await indexOf([f]);
  const { counts } = rowOf(index, f.id);
  // a.js (twice, once each), b.js (twice), the neighbour's c.js, and d.js, written here by its full path from a checkout of its own.
  assert.deepEqual([counts.files, counts.filesAtLeast, counts.added, counts.removed], [4, false, 12, 6]);
  assert.equal(rowOf(index, f.id).since.filesChanged, 4);
  // The session's own edit into another checkout counts, as it did.
  f.tool('Edit', change(`${other}/src/f.js`));
  assert.equal(rowOf((await indexOf([f])).index, f.id).counts.files, 5);
});

test('what a subagent touched is chosen by where the file is and whether it worked here, and names it by key and whole path with its size and state', async () => {
  const f = fake().prompt('go');
  const three = (a) => a.tool('Edit', change('/work/shop-web/c.js')).tool('Bash', SED, { text: '' }).tool('Edit', change('a.js'));
  f.workflow({ agents: [
    { label: 'in another checkout', cwd: `${SHOP}/.claude/worktrees/other`, build: three },
    { label: 'given a worktree, stood here', worktree: true, build: (a) => { a.cwd = SHOP; three(a); } },
    // To a subagent that stands in the skill's folder SKILL.md is a project's file; from the session's directory it is scratch.
    { label: 'in a skill', cwd: `${SHOP}/.claude/skills/x`, build: (a) => a.tool('Write', { file_path: 'SKILL.md', content: 'x' }) },
    { label: 'beside', cwd: '/work/shop-web', done: false, build: (a) => a.tool('Bash', SED, { text: '' }).tool('Write', { file_path: 'd.js', content: 'x\ny' }).pending('Edit', change('/work/shop-web/e.js')) },
  ] });
  const { index } = await indexOf([f]);
  const { touched } = index.delegatedWork(index.entries.get(f.id));
  const by = f.workflows[0].agents.map((a) => a.agentId);
  const edit = (path, agentId, o = {}) => ({ key: path, path, added: 2, removed: 1, agentId, write: false, open: false, ...o });
  assert.deepEqual(touched.map(({ t: _t, ...x }) => x), [
    edit(`${SHOP}/a.js`, by[0]), edit(`${SHOP}/a.js`, by[1]),
    edit('/work/shop-web/d.js', by[3], { removed: 0, write: true }), edit('/work/shop-web/e.js', by[3], { open: true }),
    { key: null, path: null, added: 0, removed: 0, agentId: by[3], write: false, open: false },
  ]);
  assert.ok(touched.every((x) => Number.isFinite(x.t)));
});

test('counts.files is "at least" when a subagent working here changed files by a shell command, not when it was denied or stood in a checkout of its own', async () => {
  const floor = async (build, o = {}) => {
    const f = fake().prompt('go').tool('Edit', change('a.js'));
    f.workflow({ agents: [{ label: 'x', build, ...o }] });
    const { counts, since } = rowOf((await indexOf([f])).index, f.id);
    return [counts.files, counts.filesAtLeast, since.filesAtLeast];
  };
  assert.deepEqual(await floor((a) => a.tool('Bash', SED, { text: '' })), [1, true, true]);
  assert.deepEqual(await floor((a) => a.tool('Bash', SED, { error: "PreToolUse:Bash hook error: no" })), [1, false, false]);
  assert.deepEqual(await floor((a) => a.tool('Bash', SED, { text: '' }), { worktree: true }), [1, false, false]);
  assert.deepEqual(await floor((a) => a.pending('Edit', change('b.js')), { done: false }), [2, false, false], 'an edit whose result is not in counts');
});

test('a row of a session with no subagent, scratch file, shell change or denied call counts its files as it did; the rest of its counts are what they were', async () => {
  const f = fake().prompt('go').tool('Edit', change('a.js')).tool('Write', { file_path: `${SHOP}/b.js`, content: 'x' }).tool('Read', { file_path: `${SHOP}/c.js` }, { text: 'x' }).end('ok');
  assert.deepEqual(rowOf((await indexOf([f])).index, f.id).counts, { prompts: 1, tools: 3, errors: 0, edits: 2, files: 2, compactions: 0, filesAtLeast: false, added: 3, removed: 1 });
});

test('what the evidence counts of the subagents is as it was: by where they stood, another checkout\'s file by its full path included', async () => {
  const f = fake().prompt('go').tool('Edit', change('a.js')).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  f.agent({ type: 'general-purpose', description: 'here', build: (a) => a.tool('Edit', change(`${SHOP}/.claude/worktrees/other/e.js`)).tool('Bash', SED, { text: '' }).end('ok') });
  const row = rowOf((await indexOf([f])).index, f.id);
  assert.deepEqual([row.evidence, row.editsAfter, row.counts.files, row.counts.filesAtLeast], ['stale', 2, 1, true]);
});

// ── A directory the session has left. What its subagents changed there stays its change, as its own edits there do; a check counts only by where it started and stands now ──
const FIX = `${SHOP}/.claude/worktrees/fix`;
/** One subagent for each file, each launched where the session stands and editing its file by its full path. */
const helpers = (f, ...files) => { for (const file of files) f.agent({ type: 'general-purpose', description: 'x', build: (a) => a.tool('Edit', change(file)).end('ok') }); return f; };
const goTo = (f, cwd) => { f.cwd = cwd; return f.say('here now'); };
const npmTest = (f) => f.tool('Bash', { command: 'npm test' }, { text: 'ok' });
/** The row's files, "at least" and evidence of the session `steps` make: before it goes back to where it started, and after. */
async function stayedAndLeft(steps, o = {}) {
  const out = [];
  for (const back of [false, true]) {
    const f = fake(o).prompt('go');
    const home = f.cwd;
    steps(f);
    if (back) goTo(f, home);
    const row = rowOf((await indexOf([f.end('ok')])).index, f.id);
    out.push([row.counts.files, row.counts.filesAtLeast, row.evidence]);
  }
  return out;
}

test('what the subagents changed in a worktree or a scratch folder the session stood in stays counted after it leaves, in the number of files and in the evidence', async () => {
  const [a, b, c, own] = ['a', 'b', 'c', 'own'].map((x) => `${FIX}/${x}.js`);
  const cases = [
    ['three subagents, and the session\'s own test there', (f) => npmTest(helpers(goTo(f, FIX), a, b, c)), [3, false, 'verified']],
    ['three subagents and no check', (f) => helpers(goTo(f, FIX), a, b, c), [3, false, 'none']],
    ['one edit of its own and three subagents\'', (f) => helpers(goTo(f, FIX).tool('Edit', change(own)), a, b, c), [4, false, 'none']],
    ['one subagent in one worktree, then two in another', (f) => helpers(goTo(helpers(goTo(f, FIX), a), `${SHOP}/.claude/worktrees/b`), `${SHOP}/.claude/worktrees/b/a.js`, `${SHOP}/.claude/worktrees/b/b.js`), [3, false, 'none']],
    ['a scratch folder outside the tree', (f) => helpers(goTo(f, '/tmp/p').tool('Edit', change('/tmp/p/own.js')), '/tmp/p/a.js', '/tmp/p/b.js', '/tmp/p/c.js'), [4, false, 'none']],
    ['a folder of the tree whose files are scratch from its top', (f) => helpers(goTo(f, `${SHOP}/.claude/skills/x`), `${SHOP}/.claude/skills/x/SKILL.md`), [1, false, 'none']],
    ['a shell command there, which names no file', (f) => goTo(f, FIX).agent({ type: 'general-purpose', description: 'x', build: (s) => s.tool('Bash', SED, { text: '' }).end('ok') }), [0, true, 'none']],
    ['a subfolder of the worktree, and a file beside it', (f) => helpers(goTo(f, `${FIX}/src`), `${FIX}/src/a.js`, `${FIX}/lib/b.js`), [2, false, 'none']],
    ['a file there named by a subagent that stands in the repository', (f) => helpers(goTo(goTo(f, FIX), SHOP), a), [1, false, 'none']],
    ['a worktree inside that worktree, and a file of the outer one', (f) => helpers(goTo(f, `${FIX}/.claude/worktrees/in`), `${FIX}/.claude/worktrees/in/a.js`, `${FIX}/b.js`), [2, false, 'none']],
    ['a sibling folder', (f) => helpers(goTo(f, '/work/shop-web'), '/work/shop-web/a.js', '/work/shop-web/b.js'), [2, false, 'none']],
  ];
  for (const [name, steps, expected] of cases) assert.deepEqual(await stayedAndLeft(steps), [expected, expected], name);
  // A session that starts below the repository's root, or in a folder of a worktree: which part of the worktree it stood in
  // first is nothing to what a subagent changed in the rest of it.
  const [part, all] = [`${FIX}/packages/api`, `${FIX}/shared/x.js`];
  const outside = (f, file) => f.agent({ type: 'general-purpose', description: 'x', build: (a) => { a.cwd = '/tmp'; a.tool('Edit', change(file)).end('ok'); } });
  for (const [name, cwd, steps] of [
    ['a folder of the worktree, then its root', `${SHOP}/packages/api`, (f) => helpers(goTo(goTo(f, part), FIX), all)],
    ['its root, then the folder', `${SHOP}/packages/api`, (f) => goTo(helpers(goTo(f, FIX), all), part)],
    ['the root of the worktree it started in a folder of', part, (f) => helpers(goTo(f, FIX), all)],
    ['a scratch folder of the worktree, then a folder of it, and a subagent that stands elsewhere', `${SHOP}/packages/api`, (f) => outside(goTo(goTo(f, `${FIX}/.claude/skills/x`), `${FIX}/pkg`), `${FIX}/pkg/a.js`)],
  ]) assert.deepEqual(await stayedAndLeft(steps, { cwd }), [[1, false, 'none'], [1, false, 'none']], name);
  const drive = 'C:\\Repo\\.claude\\worktrees\\fix';
  const win = await stayedAndLeft((f) => helpers(goTo(f, drive), `${drive}\\a.ts`, '/c/repo/.claude/worktrees/fix/A.ts', 'C:\\REPO\\.claude\\worktrees\\FIX\\b.ts'), { cwd: 'C:\\Repo' });
  assert.deepEqual(win, [[2, false, 'none'], [2, false, 'none']], 'on a drive, however the worktree is spelled');
});

test('a session that works in a scratch folder: a subagent that stands in the scratch folder above it may have changed its files, and one that stands in another has not', async () => {
  const sh = (command) => (a) => a.tool('Bash', { command }, { text: '' });
  const edit = (file) => (a) => a.tool('Edit', change(file));
  // Its own edit and a passing test, where it stands by then; then a subagent, standing at `at`, does `does`.
  const after = async (home, at, does, stands = home) => {
    const f = npmTest(goTo(fake({ cwd: home }).prompt('go'), stands).tool('Edit', change(`${stands}/own.js`)))
      .agent({ type: 'general-purpose', description: 'x', build: (a) => { a.cwd = at; does(a).end('ok'); } }).end('ok');
    const row = rowOf((await indexOf([f])).index, f.id);
    return [row.evidence, row.editsAfter, row.counts.files, row.counts.filesAtLeast];
  };
  for (const [home, above, name] of [
    ['/home/u/.claude/skills/x', '/home/u/.claude', 'skills/x'], ['/home/u/.claude/skills/x', '/home/u/.claude/skills', 'x'],
    ['/home/u/.cache/p', '/home/u/.cache', 'p'], [`${SHOP}/.claude/skills/x`, `${SHOP}/.claude`, 'skills/x'], ['/tmp/p', '/tmp', 'p'],
  ]) {
    assert.deepEqual(await after(home, above, sh(`sed -i 's/a/b/' ${name}/own.js`)), ['stale', 1, 1, true], `${home}, by a command from ${above}`);
    assert.deepEqual(await after(home, above, edit(`${above}/${name}/new.js`)), ['stale', 1, 2, false], `${home}, by a path from ${above}`);
    assert.deepEqual(await after(home, above, edit('/work/other/x.js')), ['stale', 1, 2, false], `${home}, a file outside it from ${above}`);
  }
  for (const [home, elsewhere] of [['/tmp/p', '/tmp/q'], ['/home/u/.claude/skills/x', '/home/u/.claude/skills/y'], [SHOP, '/home/u/.claude/skills'], [SHOP, '/tmp']]) {
    assert.deepEqual(await after(home, elsewhere, sh(SED.command)), ['verified', 0, 1, false], `${home}, from ${elsewhere}`);
  }
  // The folder that holds the scratch files of Claude Code or of a cache is none itself: what a command changed from there may be anybody's.
  for (const [home, at, command, stands] of [
    [SHOP, '/home/u/.claude', `sed -i 's/a/b/' ${SHOP}/own.js`], [`${SHOP}/packages/api`, `${SHOP}/.claude`, 'cd .. && npx prettier --write .'], [SHOP, '/home/u/.cache', SED.command],
    [SHOP, '/home/u/.claude', "sed -i 's/a/b/' skills/x/own.js", '/home/u/.claude/skills/x'], ['C:\\Repo', 'C:\\Users\\u\\.claude', SED.command],
  ]) {
    assert.deepEqual(await after(home, at, sh(command), stands), ['stale', 1, 1, true], `${home}${stands ? `, moved to ${stands}` : ''}, from ${at}`);
  }
  // A scratch file beside the tree is nobody's change, written from there as when the session writes it itself.
  for (const [home, at, file] of [['/tmp/p', '/tmp', '/tmp/notes.md'], [SHOP, '/home/u/.claude', '/home/u/.claude/plans/a.md'], ['/home/u/.claude/skills/x', '/home/u/.claude', '/home/u/.claude/plans/a.md']]) {
    assert.deepEqual(await after(home, at, edit(file)), ['verified', 0, 1, false], `${home}, ${file} from ${at}`);
  }
  // A file in the session's tree is the same file however its path is written.
  const written = (file_path) => (a) => a.tool('Edit', { file_path, old_string: 'a', new_string: 'b' });
  for (const [at, whole, relative, files] of [[`${SHOP}/.claude`, `${SHOP}/.claude/skills/x/SKILL.md`, 'skills/x/SKILL.md', 1], ['/tmp/q', `${SHOP}/x.js`, '../../work/shop-api/x.js', 2]]) {
    for (const file of [whole, relative]) assert.deepEqual(await after(SHOP, at, written(file)), ['stale', 1, files, false], `${file} from ${at}`);
  }
  // One that only visits a scratch folder: what a subagent does above it is read the same while the session is there and after.
  const above = (f) => goTo(f, '/tmp/p').agent({ type: 'general-purpose', description: 'x', build: (a) => { a.cwd = '/tmp'; sh(SED.command)(a).end('ok'); } });
  assert.deepEqual(await stayedAndLeft(above), [[0, false, 'na'], [0, false, 'na']]);
});

test('a worktree the session never stood in is another checkout; so is one given to a subagent as its own, once the session that looked into it has left', async () => {
  const never = await stayedAndLeft((f) => helpers(f, `${FIX}/a.js`, `${FIX}/b.js`));
  assert.deepEqual(never.map(([files]) => files), [0, 0]);
  // The session goes to look at what a subagent did in the checkout it was given, and another subagent works beside it there.
  const given = (f, then = (x) => x) => {
    f.workflow({ agents: [{ label: 'x', worktree: true, build: (a) => a.tool('Edit', change(`${a.cwd}/a.js`)) }] });
    const dir = f.workflows[0].agents[0].meta.worktreePath;
    return then(goTo(f, dir), dir);
  };
  assert.deepEqual((await stayedAndLeft((f) => given(f))).map(([files]) => files), [1, 0]);
  assert.deepEqual((await stayedAndLeft((f) => given(f, (g, dir) => helpers(g, `${dir}/b.js`)))).map(([files]) => files), [2, 1], 'the one that was given no worktree is the session\'s');
  // Both edit the same file of it: it is the session's as the one's change and not as the other's, whichever of the two is read first.
  for (const beside of [(g, dir) => helpers(g, `${dir}/a.js`), (g, dir) => g.workflow({ agents: [{ label: 'y', build: (a) => a.tool('Edit', change(`${dir}/a.js`)) }] })]) {
    const f = goTo(given(fake().prompt('go'), beside), SHOP).end('ok');
    const row = rowOf((await indexOf([f])).index, f.id);
    assert.deepEqual([row.counts.files, row.editsAfter], [1, 1]);
  }
  // Given a worktree of its own, it wrote into another one the session has stood in, by the file's full path.
  const across = await stayedAndLeft((f) => goTo(f, FIX).workflow({ agents: [{ label: 'x', worktree: true, cwd: SHOP, build: (a) => a.tool('Edit', change(`${FIX}/a.js`)) }] }));
  assert.deepEqual(across.map(([files]) => files), [1, 1]);
});

test('a test a subagent runs in a worktree the session has left verifies nothing: not an edit made in the repository since, nor the edits made there', async () => {
  const testIn = (f, cwd) => f.agent({ type: 'general-purpose', description: 'test it', build: (a) => { a.cwd = cwd; npmTest(a).end('ok'); } });
  const evidence = async (f) => { const row = rowOf((await indexOf([f.end('ok')])).index, f.id); return [row.counts.files, row.evidence]; };
  const left = () => goTo(helpers(goTo(fake().prompt('go'), FIX), `${FIX}/a.js`, `${FIX}/b.js`, `${FIX}/c.js`), SHOP);
  assert.deepEqual(await evidence(testIn(left(), FIX)), [3, 'none'], 'the three edits made there');
  assert.deepEqual(await evidence(testIn(left().tool('Edit', change('here.js')), FIX)), [4, 'none'], 'an edit made in the repository afterwards');
  assert.deepEqual(await evidence(testIn(npmTest(left()).tool('Edit', change('here.js')), FIX)), [4, 'stale'], 'the session\'s own test stands, before that edit');
  assert.deepEqual(await evidence(testIn(left().tool('Edit', change('here.js')), SHOP)), [4, 'verified'], 'one run where the session stands does');
});

test('a subagent\'s denied command that changes files is a change to the evidence, as the session\'s own is; a denied edit is none', async () => {
  const DENIED = { error: 'no', denial: 'user-rejected' };
  const f = fake().prompt('go');
  const at = [];
  const mark = (a) => { at.push(a.clock); return a; };
  f.agent({ type: 'general-purpose', description: 'here', build: (a) => {
    mark(a).tool('Bash', SED, DENIED).tool('Edit', change('gone.js'), DENIED).tool('Bash', { command: 'npm test' }, DENIED);
    mark(a).tool('Bash', { command: 'npm test && npx prettier --write .' }, DENIED);
    a.cwd = '/work/shop-web';
    mark(a).tool('Bash', SED, DENIED);
    a.cwd = `${SHOP}/.claude/worktrees/other`;
    a.tool('Bash', SED, DENIED).end('ok');
  } });
  const { index } = await indexOf([f]);
  assert.deepEqual(index.delegatedWork(index.entries.get(f.id)).changes, [at[0], at[1] + 900, at[2]], 'one after a check on its own line stands where the command ended');
  assert.deepEqual([rowOf(index, f.id).evidence, rowOf(index, f.id).editsAfter], ['none', 3]);
});

test('on Windows a file its session and its subagents spell each their own way is one file, in a worktree the session stands in too', async () => {
  for (const cwd of ['C:\\Repo', 'C:\\Repo\\.claude\\worktrees\\w']) {
    const posix = cwd.replace(/\\/g, '/').replace('C:', '/c');
    const f = fake({ cwd }).prompt('go').tool('Edit', { file_path: `${cwd}\\src\\A.ts`, old_string: 'a', new_string: 'b' });
    f.agent({ type: 'general-purpose', description: 'x', build: (a) => a.tool('Edit', { file_path: `${posix}/src/a.ts`, old_string: 'a', new_string: 'b' }).tool('Write', { file_path: `${cwd.toLowerCase()}\\src\\B.ts`, content: 'x' }).end('ok') });
    const { counts } = rowOf((await indexOf([f])).index, f.id);
    assert.deepEqual([counts.files, counts.added, counts.removed], [2, 3, 2], cwd);
  }
});

test('the number of files changed is the length of the Workspace\'s list without its scratch files: a session that moved, one in the home directory, one that went to a scratch clone and back, Windows spellings', async () => {
  const ENV = { home: '/home/me', tmp: '/tmp', win: false };
  const tree = `${SHOP}/.claude/worktrees/w`;
  const sub = (f, ...files) => f.agent({ type: 'general-purpose', description: 'x', build: (a) => { for (const file of files) a.tool('Edit', change(file)); a.end('ok'); } });
  const moved = fake().prompt('go').tool('Edit', change('src/a.js')).tool('Edit', change('src/b.js'));
  moved.cwd = tree;                                                     // into a worktree: the same relative path is another file
  sub(moved.tool('Edit', change(`${tree}/src/a.js`)).tool('Edit', change('src/b.js')).tool('Write', { file_path: '/tmp/notes.md', content: 'x' }).tool('Write', { file_path: `${tree}/.claude/settings.json`, content: '{}' }), `${tree}/src/a.js`, 'src/c.js', '/tmp/theirs.md');
  const broad = fake({ cwd: '/home/me' }).prompt('go').tool('Edit', change('/home/me/notes.md')).tool('Edit', change('/home/me/.cache/a.js')).tool('Write', { file_path: '/tmp/b.js', content: 'x' });
  const clone = fake().prompt('go').tool('Edit', change('a.js'));
  clone.cwd = '/tmp/clone';
  clone.tool('Edit', change('/tmp/clone/b.js'));
  clone.cwd = SHOP;
  clone.tool('Read', { file_path: `${SHOP}/a.js` }, { text: 'x' });
  const win = fake({ cwd: 'C:\\Repo' }).prompt('go').tool('Edit', change('C:\\Repo\\src\\A.ts')).tool('Edit', change('/c/Repo/src/a.ts'));
  sub(win, '/mnt/c/repo/src/A.ts', 'C:\\Repo\\B.ts');
  const wsl = fake({ cwd: '\\\\wsl.localhost\\Ubuntu\\repo' }).prompt('go').tool('Edit', { file_path: '\\\\wsl.localhost\\Ubuntu\\repo\\a.js', old_string: 'a', new_string: 'b' });
  const { index } = await indexOf([moved, broad, clone, win, wsl]);
  const list = async (f) => {
    const rows = touched(await placeFiles(await index.detail(f.id), async () => null), ENV);
    assert.equal(rowOf(index, f.id).counts.files, rows.filter((x) => !x.scratch).length, f.cwd);
    return rows.map((x) => `${x.path}${x.scratch ? ' scratch' : ''}${x.byAgents ? ' agents' : ''}`).sort();
  };
  assert.deepEqual(await list(moved), [`${tree}/src/a.js`, `${SHOP}/src/a.js`, `${SHOP}/src/b.js`, `${SHOP}/src/c.js agents`, `${tree}/.claude/settings.json scratch`, '/tmp/notes.md scratch'].sort());
  assert.deepEqual(await list(broad), ['/home/me/.cache/a.js', '/home/me/notes.md', '/tmp/b.js scratch']);
  assert.deepEqual(await list(clone), ['/tmp/clone/b.js', `${SHOP}/a.js`]);
  assert.deepEqual(await list(win), ['C:\\Repo\\B.ts agents', 'C:\\Repo\\src\\a.ts']);
  assert.deepEqual(await list(wsl), ['\\\\wsl.localhost\\Ubuntu\\repo\\a.js']);
});

test('the detail\'s filesByAgents: a row per file the subagents changed, most changed first, with its lines, the last time and how many of them changed it', async () => {
  const f = fake().prompt('go').tool('Edit', change('a.js'));
  for (const files of [['a.js', 'b.js'], ['b.js', 'b.js']]) f.agent({ type: 'general-purpose', description: 'x', build: (a) => { for (const file of files) a.tool('Edit', change(file)); a.tool('Write', { file_path: '/tmp/t.md', content: 'x' }).end('ok'); } });
  const { index } = await indexOf([f]);
  const d = await index.detail(f.id);
  const [b, a] = d.filesByAgents;
  assert.deepEqual([d.filesByAgents.length, { ...b, last: null }, [a.path, a.edits, a.agents]], [2, { path: 'b.js', abs: `${SHOP}/b.js`, edits: 3, writes: 0, added: 6, removed: 3, last: null, agents: 2 }, ['a.js', 1, 1]]);
  assert.ok(b.last > a.last);
  assert.equal(d.files.length, 1, 'the session\'s own files are its own');
});

test('the lite detail counts the subagents\' edits that have their result: when one\'s result comes in a later scan than its call, that number alone moves', async () => {
  const { liteOf } = await import('../../src/core/flow.js');
  const cell = { notebook_path: `${SHOP}/n.ipynb`, cell_id: 'c1', new_source: 'x' };
  for (const [tool, input] of [['Edit', change('b.js')], ['Write', { file_path: `${SHOP}/b.js`, content: 'x' }], ['NotebookEdit', cell]]) {
    const f = fake().prompt('go').tool('Edit', change('a.js'));
    // The last of its calls waits for its result; one on a scratch file, and one that failed, are on no file counted.
    f.agent({ type: 'general-purpose', description: 'x', running: true, build: (a) => a.tool(tool, input).tool('Write', { file_path: '/tmp/t.md', content: 'x' }).tool('Edit', change('b.js'), { error: 'no' }).tool(tool, input) });
    const [sub] = f.agents;
    const all = sub.records;
    const root = tmpDir('centaur-claude-');
    const state = new State(tmpDir('centaur-home-'), () => T0 + 30 * MIN);
    const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => T0 + 30 * MIN }), now: () => T0 + 30 * MIN, isAlive: () => true });
    const upTo = async (n) => { sub.records = all.slice(0, n); writeTree(root, [f]); await index.scan(); return liteOf(await index.detail(f.id)); };
    assert.equal(all.at(-1).message.content[0].type, 'tool_result');
    const [before, called, done] = [await upTo(all.length - 2), await upTo(all.length - 1), await upTo(all.length)];
    assert.deepEqual([before, called, done].map((d) => d.filesByAgentsSettled), [1, 1, 2], tool);
    const rest = ({ files, filesTotal, fileCalls, fileSettled, filesByAgentsTotal, counts }) => ({ files, filesTotal, fileCalls, fileSettled, filesByAgentsTotal, files_: counts.files, added: counts.added, removed: counts.removed });
    assert.deepEqual(rest(done), rest(called), 'the call moved what there was to move');
  }
  assert.equal(liteOf({}).filesByAgentsSettled, 0, 'a detail without it');
});
