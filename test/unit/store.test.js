import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { Tail } from '../../src/store/tail.js';
import { State } from '../../src/store/state.js';
import { Index } from '../../src/store/index.js';

const collect = async (tail) => { const out = []; await tail.readNew((text, n) => out.push([n, text])); return out; };

test('tail: a half-written last line is held back until its newline arrives', async () => {
  const file = path.join(tmpDir(), 't.jsonl');
  fs.writeFileSync(file, '{"a":1}\n{"b":');
  const tail = new Tail(file);
  assert.deepEqual(await collect(tail), [[0, '{"a":1}']]);
  fs.appendFileSync(file, '2}\n{"c":"한글"}\n');
  assert.deepEqual(await collect(tail), [[1, '{"b":2}'], [2, '{"c":"한글"}']]);
  assert.deepEqual(await collect(tail), []);
});

test('tail: a truncated file is read again from the start', async () => {
  const file = path.join(tmpDir(), 't.jsonl');
  fs.writeFileSync(file, '{"a":1}\n{"b":2}\n');
  const tail = new Tail(file);
  await collect(tail);
  fs.writeFileSync(file, '{"z":9}\n');
  assert.deepEqual(await collect(tail), [[0, '{"z":9}']]);
  assert.equal(tail.resets, 1);
});

test('tail: any line range can be re-read from disk by line number', async () => {
  const file = path.join(tmpDir(), 't.jsonl');
  fs.writeFileSync(file, ['{"n":0}', '{"n":"하나"}', '{"n":2}', '{"n":3}'].join('\n') + '\n');
  const tail = new Tail(file);
  await collect(tail);
  assert.deepEqual(await tail.readRange(1, 2), [[1, '{"n":"하나"}'], [2, '{"n":2}']]);
  assert.deepEqual(await tail.readRange(3, 99), [[3, '{"n":3}']]);
});

test('state: a directive is delivered to exactly one claimer', () => {
  const st = new State(tmpDir());
  const { id } = st.queueDirective('sess-1', '테스트부터 돌려줘');
  assert.deepEqual(st.listDirectives('sess-1').map((d) => [d.id, d.status]), [[id, 'pending']]);
  const first = st.claimDirectives('sess-1', 'Stop');
  const second = st.claimDirectives('sess-1', 'PostToolUse');
  assert.deepEqual([first.map((d) => d.text), second], [['테스트부터 돌려줘'], []]);
  const [d] = st.listDirectives('sess-1');
  assert.deepEqual([d.status, d.via], ['delivered', 'Stop']);
});

test('state: the north star is set once automatically and can be replaced by the human', () => {
  const st = new State(tmpDir());
  assert.equal(st.northStar('s'), null);
  st.setNorthStar('s', '결제 모듈 리팩터링', { source: 'first-prompt', ifAbsent: true });
  st.setNorthStar('s', '다른 프롬프트', { source: 'first-prompt', ifAbsent: true });
  assert.equal(st.northStar('s').text, '결제 모듈 리팩터링');
  st.setNorthStar('s', '결제 모듈 리팩터링 — API 호환 유지', { source: 'human' });
  assert.deepEqual([st.northStar('s').text, st.northStar('s').source], ['결제 모듈 리팩터링 — API 호환 유지', 'human']);
});

test('state: an approval moves from pending to decided and reports the decision', () => {
  const st = new State(tmpDir());
  const id = st.requestApproval({ sessionId: 's', tool: 'Bash', summary: 'git push --force', rule: 'force-push' });
  assert.deepEqual(st.pendingApprovals().map((a) => a.id), [id]);
  assert.equal(st.approvalDecision(id), null);
  st.decideApproval(id, 'deny', '메인 브랜치입니다');
  assert.deepEqual(st.pendingApprovals(), []);
  assert.deepEqual([st.approvalDecision(id).decision, st.approvalDecision(id).note], ['deny', '메인 브랜치입니다']);
  assert.throws(() => st.decideApproval(id, 'allow'), /not pending/);
});

test('state: session ids that could escape the state directory are rejected', () => {
  const st = new State(tmpDir());
  for (const bad of ['../x', 'a/b', '', '..', 'a\\b']) assert.throws(() => st.queueDirective(bad, 'x'), /invalid session id/);
});

test('state: the tower heartbeat goes stale', () => {
  const st = new State(tmpDir());
  assert.equal(st.towerAlive(1000), null);
  st.writeTower({ pid: 1, port: 7373, clients: 2 }, 1_000_000);
  assert.equal(st.towerAlive(1_005_000).clients, 2);
  assert.equal(st.towerAlive(1_060_000), null);
});

function tree(build) {
  const root = tmpDir('centaur-claude-');
  const sessions = build();
  writeTree(root, sessions);
  return { root, sessions, home: tmpDir('centaur-home-') };
}
const mkIndex = ({ root, home }, extra = {}) => new Index({ roots: [root], state: new State(home), now: () => T0 + 10 * 60_000, isAlive: () => true, ...extra });

test('index: sessions are discovered with project, title and status', async () => {
  const t = tree(() => [
    fake({ cwd: '/work/shop-api' }).prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝'),
    fake({ cwd: '/work/web-console' }).prompt('대시보드를 만들어줘').pending('AskUserQuestion', { questions: [{ question: '차트 라이브러리는?' }] }),
  ]);
  const index = mkIndex(t);
  await index.scan();
  const rows = index.overview().sessions;
  assert.deepEqual(rows.map((r) => [r.project, r.title, r.status.state]).sort(), [['shop-api', '결제 모듈을 리팩터링해줘', 'your_turn'], ['web-console', '대시보드를 만들어줘', 'needs_you']]);
  assert.equal(rows[0].status.state, 'needs_you', 'the most urgent session comes first');
  assert.equal(rows[0].attention[0].text, '차트 라이브러리는?');
});

test('index: records appended after the first scan are picked up incrementally', async () => {
  const f = fake().prompt('go').pending('Bash', { command: 'npm test' });
  const t = tree(() => [f]);
  const index = mkIndex(t);
  await index.scan();
  const file = path.join(t.root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
  const before = f.records.length;
  f.records.pop();
  f.toolN -= 1; f.openMsg = null;
  f.tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('테스트 통과');
  fs.appendFileSync(file, f.records.slice(before).map((r) => JSON.stringify(r)).join('\n') + '\n');
  const changed = await index.scan();
  assert.deepEqual(changed, [f.id]);
  const row = index.overview().sessions[0];
  assert.deepEqual([row.status.state, row.counts.tools], ['your_turn', 1]);
});

test('index: the live registry and hook events drive the observed status', async () => {
  const busy = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('중간 보고').live('busy');
  const blocked = fake().prompt('go').pending('Bash', { command: 'git push' }).live('waiting', { waitingFor: 'permission' });
  const t = tree(() => [busy, blocked]);
  const state = new State(t.home);
  state.appendEvent(blocked.id, { event: 'PermissionRequest', tool_name: 'Bash', ts: blocked.clock + 500 });
  const index = new Index({ roots: [t.root], state, now: () => T0 + 5 * 60_000, isAlive: () => true });
  await index.scan();
  const by = Object.fromEntries(index.overview().sessions.map((r) => [r.id, r.status]));
  assert.deepEqual([by[busy.id].state, by[busy.id].reason, by[busy.id].basis], ['working', 'busy', 'observed']);
  assert.deepEqual([by[blocked.id].state, by[blocked.id].reason], ['needs_you', 'permission']);
});

test('index: a registry entry whose process is gone does not count as live', async () => {
  const f = fake().prompt('go').pending('Bash', { command: 'npm test' }).live('busy');
  const t = tree(() => [f]);
  const index = mkIndex(t, { isAlive: () => false });
  await index.scan();
  assert.deepEqual([index.overview().sessions[0].status.state, index.overview().sessions[0].status.reason], ['idle', 'interrupted']);
});

test('index: detail carries story, files, subagents and the on-disk task list', async () => {
  const f = fake().prompt('go').say('탐색을 맡깁니다')
    .agent({ type: 'Explore', description: '결제 코드 탐색', build: (a) => a.tool('Grep', { pattern: 'charge' }, { text: '3 files' }).end('찾았습니다') })
    .tool('Edit', { file_path: '/work/shop-api/src/pay.js', old_string: 'a', new_string: 'b\nc' }).end('끝')
    .setTasks([{ subject: '탐색', status: 'completed' }, { subject: '수정', status: 'in_progress', activeForm: '수정 중' }]);
  const t = tree(() => [f]);
  const index = mkIndex(t);
  await index.scan();
  const d = await index.detail(f.id);
  assert.equal(d.story.turns.length, 1);
  assert.deepEqual(d.files.map((x) => [x.path, x.edits]), [['src/pay.js', 1]]);
  assert.deepEqual(d.agents.map((a) => [a.type, a.description, a.status, a.tools]), [['Explore', '결제 코드 탐색', 'completed', 1]]);
  assert.deepEqual(d.tasks.map((x) => [x.subject, x.status]), [['탐색', 'completed'], ['수정', 'in_progress']]);
  assert.deepEqual([d.taskProgress.done, d.taskProgress.total], [1, 2]);
  const sub = await index.detail(f.id, d.agents[0].agentId);
  assert.equal(sub.story.turns[0].final.text, '찾았습니다');
});

test('index: raw records can be fetched by line range, with oversized strings clipped', async () => {
  const f = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x'.repeat(50_000) }).end('끝');
  const t = tree(() => [f]);
  const index = mkIndex(t);
  await index.scan();
  const rows = await index.raw(f.id, { from: 1, to: 2 });
  assert.deepEqual(rows.map((r) => [r.line, r.record.type]), [[1, 'assistant'], [2, 'user']]);
  assert.ok(rows[1].record.message.content[0].content.length < 5000);
  const full = await index.raw(f.id, { from: 2, to: 2, full: true });
  assert.equal(full[0].record.message.content[0].content.length, 50_000);
});

test('index: marking a session seen clears its review signal and its unread flag', async () => {
  const f = fake().prompt('go').end('끝났습니다');
  const t = tree(() => [f]);
  const index = mkIndex(t);
  await index.scan();
  assert.deepEqual([index.overview().sessions[0].unread, index.overview().sessions[0].attention.map((a) => a.code)], [true, ['review']]);
  index.markSeen(f.id);
  assert.deepEqual([index.overview().sessions[0].unread, index.overview().sessions[0].attention], [false, []]);
});

test('index: sessions older than the recent window stay unparsed stubs until opened', async () => {
  const f = fake({ start: T0 - 90 * 86_400_000 }).prompt('오래된 작업').end('끝');
  const t = tree(() => [f]);
  const file = path.join(t.root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
  const old = new Date(T0 - 90 * 86_400_000);
  fs.utimesSync(file, old, old);
  const index = mkIndex(t, { recentDays: 30 });
  await index.scan();
  assert.equal(index.overview().sessions.length, 0);
  assert.equal(index.overview().archived, 1);
  const d = await index.detail(f.id);
  assert.equal(d.title, '오래된 작업');
});

test('index: unknown record kinds surface in health as format drift', async () => {
  const f = fake().prompt('go').raw({ type: 'quantum-flux' }).end('끝');
  const t = tree(() => [f]);
  const index = mkIndex(t);
  await index.scan();
  assert.deepEqual(index.health().drift, { 'quantum-flux': 1 });
});

test('index: a background agent is running while its transcript moves, done once it hands back', async () => {
  const f = fake().prompt('go').agent({ type: 'Explore', description: '조사', background: true, build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }) });
  const t = tree(() => [f]);
  const sub = path.join(t.root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', `agent-${f.agents[0].agentId}.jsonl`);
  const last = Date.parse(f.agents[0].records.at(-1).timestamp);
  const fresh = mkIndex(t, { now: () => last + 30_000 });
  await fresh.scan();
  assert.equal((await fresh.detail(f.id)).agents[0].status, 'running');
  const quiet = mkIndex(t, { now: () => last + 10 * 60_000 });
  await quiet.scan();
  assert.equal((await quiet.detail(f.id)).agents[0].status, 'quiet');
  const a = fake({ id: f.id, agentId: f.agents[0].agentId });
  a.tool('SubagentHandback', { report: '결과' }, { text: 'ok' });
  fs.appendFileSync(sub, a.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  await quiet.scan();
  assert.equal((await quiet.detail(f.id)).agents[0].status, 'completed');
});

test('index: the timeline gives one lane per recent session with its turns and human prompts', async () => {
  const f = fake().prompt('첫 요청').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' }).end('끝').tick(60_000).prompt('두 번째').end('끝');
  const t = tree(() => [f]);
  const index = mkIndex(t);
  await index.scan();
  const [lane] = index.timeline(T0 - 3_600_000).lanes;
  assert.equal(lane.id, f.id);
  assert.deepEqual(lane.turns.map((x) => x.n), [1, 2]);
  assert.equal(lane.prompts.length, 2);
  assert.equal(lane.errors.length, 1);
  assert.deepEqual(index.timeline(T0 + 86_400_000).lanes, []);
});
