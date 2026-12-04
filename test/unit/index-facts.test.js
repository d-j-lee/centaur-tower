// The key metadata a session's row carries, the cheap facts the desk asks for, and what the index hands the desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { glanceEntries } from '../../src/core/fleet.js';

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
    assert.deepEqual(Object.keys(decided).sort(), ['decidedAt', 'decidedBy', 'decision', 'grants', 'head', 'id', 'length', 'lines', 'requestedAt', 'rule', 'sessionId', 'tool', 'why'], `redact: ${redact}`);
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
