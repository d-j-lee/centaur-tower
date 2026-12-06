// Fourth verification round — the session model, the story, status inference and the live index.
// Each test is a defect the adversarial audit proved by running code (ids in brackets are the audit's).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, growth, load, tmpDir, T0 } from '../helpers.js';
import { writeTree, encodeCwd, statusLineInput } from '../../src/demo/fabricate.js';
import { normalize } from '../../src/core/normalize.js';
import { ingestLine } from '../../src/core/session.js';
import { buildStory } from '../../src/core/story.js';
import { inferStatus, promptAnswered, TIMING } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { contextInfo } from '../../src/core/metrics.js';
import { excerpt, headline, relPath } from '../../src/core/text.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { writeIntake } from '../../src/store/intake.js';
import { intakeOf } from '../../src/core/intake.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const P = '/work/shop-api/';
const pick = (st) => [st.state, st.reason, st.basis];
const edit = (f, file = `${P}a.js`, res = {}) => f.tool('Edit', { file_path: file, old_string: 'a', new_string: 'b' }, res);
const lastStamp = (records) => Date.parse(records.at(-1).timestamp);

function tree(build) {
  const root = tmpDir('centaur-claude-');
  const sessions = build();
  writeTree(root, sessions);
  return { root, sessions, home: tmpDir('centaur-home-') };
}
const mkIndex = ({ root, home }, extra = {}) => {
  const now = extra.now ?? (() => T0 + 10 * MIN);
  const state = new State(home, now);
  return new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true, ...extra });
};
const transcriptOf = (t, f) => path.join(t.root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
const append = (file, records) => fs.appendFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
const rowOf = (index, id) => index.overview().sessions.find((r) => r.id === id);
/** Writes sessions/<pid>.json the way Claude Code does for a running session. */
function register(t, f, pid, entry) {
  const dir = path.join(t.root, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, sessionId: f.id, cwd: f.cwd, startedAt: T0, kind: 'interactive', entrypoint: 'cli', ...entry }));
}

// ── E1 [core-2]: an archived session that is resumed leaves the archive ────────────────────────
function archived() {
  const f = fake({ start: T0 - 40 * DAY }).prompt('오래된 작업').end('끝');
  const current = fake().prompt('지금 작업').end('끝');
  const t = tree(() => [f, current]);
  const old = new Date(T0 - 40 * DAY);
  fs.utimesSync(transcriptOf(t, f), old, old);
  return { f, current, t };
}

test('E1 index: an archived session that is resumed is loaded by the scan that sees it move', async () => {
  const { f, current, t } = archived();
  const index = mkIndex(t, { recentDays: 30 });
  await index.scan();
  assert.deepEqual([index.overview().sessions.map((r) => r.id), index.overview().archived], [[current.id], 1]);
  assert.deepEqual(await index.scan(), [], 'an untouched archive stays where it is');
  assert.equal(index.overview().archived, 1);

  // `claude --resume <id>`: the same transcript grows.
  f.clock = T0 + 5 * MIN;
  const before = f.records.length;
  f.prompt('이어서 해줘').pending('AskUserQuestion', { questions: [{ question: '운영 DB를 마이그레이션할까요?' }] });
  append(transcriptOf(t, f), f.records.slice(before));
  assert.deepEqual(await index.scan(), [f.id], 'the scan that notices the change reports it');
  const row = rowOf(index, f.id);
  assert.deepEqual([index.overview().archived, row.status.state, row.status.reason, row.attention[0].text], [0, 'needs_you', 'question', '운영 DB를 마이그레이션할까요?']);
});

test('E1 index: a live registry entry is enough to bring an archived session back, even on a quick scan', async () => {
  const { f, t } = archived();
  const index = mkIndex(t, { recentDays: 30 });
  await index.scan();
  assert.equal(index.overview().archived, 1);
  register(t, f, 5150, { status: 'idle' });
  assert.deepEqual(await index.scan({ hotOnly: true }), [f.id]);
  assert.deepEqual([index.overview().archived, rowOf(index, f.id)?.title], [0, '오래된 작업']);
});

// ── E2 [core-4]: background work that is not a freshly moving Agent transcript ─────────────────
const withWorkflow = (o = {}) => fake().prompt('감사를 돌려줘').say('워크플로를 띄웁니다.').workflow({
  name: 'audit', ...o,
  agents: o.agents ?? [{ label: 'find:core', phase: 'Find', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }), done: false }],
}).end('워크플로를 백그라운드로 띄웠습니다. 끝나면 알려드리겠습니다.');

test('E2a session: a tool result that reports a background launch registers background work, and its notice closes it', () => {
  const f = withWorkflow();
  const s = load(f);
  const run = f.workflows[0];
  assert.deepEqual(s.background.map((b) => [b.taskId, b.tool, b.type, b.runId, b.toolUseId, b.status, b.endTs]), [[run.taskId, 'Workflow', 'local_workflow', run.runId, run.toolUseId, 'running', null]]);
  assert.equal(s.agents.length, 0, 'a workflow is not a subagent');
  f.notify(run.taskId, { toolUseId: run.toolUseId });
  const done = load(f);
  assert.deepEqual(done.background.map((b) => [b.status, b.endTs !== null]), [['completed', true]]);
  // A notice for a task this transcript never launched (a subagent's background shell) changes nothing.
  f.notify('b9unknown');
  assert.deepEqual(load(f).background.map((b) => b.status), ['completed']);
});

test('E2a session: an agent Claude Code sent to the background by itself is a background agent', () => {
  const f = fake().prompt('go').agent({ type: 'Explore', description: '조사', background: 'auto', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }) }).end('띄웠습니다');
  assert.equal(f.records.find((r) => r.message?.content?.[0]?.name === 'Agent').message.content[0].input.run_in_background, undefined);
  assert.deepEqual(load(f).agents.map((a) => [a.background, a.status]), [[true, 'async_launched']]);
});

test('E2a index: a running workflow reads as working in the background until its notice arrives', async () => {
  const f = withWorkflow().live('idle');
  const t = tree(() => [f]);
  const index = mkIndex(t, { now: () => f.clock + 20 * MIN });
  await index.scan();
  assert.deepEqual(pick(rowOf(index, f.id).status), ['working', 'background', 'inferred']);
  const d = await index.detail(f.id);
  assert.deepEqual(d.background.map((b) => [b.taskId, b.tool, b.status]), [[f.workflows[0].taskId, 'Workflow', 'running']]);

  const before = f.records.length;
  f.notify(f.workflows[0].taskId, { toolUseId: f.workflows[0].toolUseId });
  append(transcriptOf(t, f), f.records.slice(before));
  await index.scan();
  assert.deepEqual(pick(rowOf(index, f.id).status), ['your_turn', 'turn_done', 'observed']);
});

// Changed in phase 2 (D37): a run counted as running for twelve hours on nothing but its age. Without a registry nothing
// shows the process that launched it alive, so a run that nothing shows running is "unknown" and keeps nobody working.
test('E2a index: without a registry a workflow that nothing shows running is unknown, and the session is not working for it', async () => {
  const f = withWorkflow();
  const t = tree(() => [f]);
  const at = async (ms) => { const index = mkIndex(t, { now: () => f.clock + ms }); await index.scan(); const d = await index.detail(f.id); return [...pick(d.status), d.jobs.runs.map((r) => [r.status, r.basis])]; };
  assert.deepEqual(await at(3 * HOUR), ['your_turn', 'turn_done', 'inferred', [['unknown', 'inferred']]]);
  assert.deepEqual(await at(TIMING.parkMs + HOUR), ['idle', 'parked', 'inferred', [['unknown', 'inferred']]]);
  // While one of its subagents writes, it is seen running whatever the registry says.
  const last = lastStamp(f.workflows[0].agents[0].records);
  const moving = mkIndex(t, { now: () => last + 30_000 });
  await moving.scan();
  const d = await moving.detail(f.id);
  assert.deepEqual([...pick(d.status), d.jobs.runs.map((r) => [r.status, r.basis])], ['working', 'background', 'inferred', [['running', 'journal']]]);
});

test('E2a index: the subagents of a workflow run are tailed, listed and counted in the evidence', async () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).workflow({
    name: 'fix',
    agents: [
      { label: 'fix:eng', phase: 'Fix', build: (a) => edit(a, `${P}src/pay.js`).tool('Bash', { command: 'npm run lint' }, { error: 'Exit code 1' }) },
      { label: 'fix:cmd', phase: 'Fix', build: (a) => a.tool('Read', { file_path: `${P}b.js` }, { text: 'x' }), done: false },
    ],
  }).end('띄웠습니다');
  const t = tree(() => [f]);
  const [eng, cmd] = f.workflows[0].agents;
  const index = mkIndex(t, { now: () => lastStamp(cmd.records) + 30_000 });
  await index.scan();
  const d = await index.detail(f.id);
  const rows = Object.fromEntries(d.agents.map((a) => [a.agentId, a]));
  assert.deepEqual([rows[eng.agentId].type, rows[eng.agentId].description, rows[eng.agentId].workflow, rows[eng.agentId].status, rows[eng.agentId].tools], ['workflow-subagent', 'fix:eng', f.workflows[0].runId, 'completed', 3]);
  assert.deepEqual([rows[cmd.agentId].status, rows[cmd.agentId].workflow], ['running', f.workflows[0].runId]);
  assert.equal(d.agents.every((a) => a.workflow === null || a.background === false), true, 'the run is the background work, not each of its subagents');
  // The check passed before the workflow's subagent rewrote a file and failed a check of its own.
  assert.deepEqual([d.evidence, d.evidenceDetail.checks], ['failing', { test: 'pass', lint: 'fail' }]);
  const sub = await index.detail(f.id, eng.agentId);
  assert.deepEqual([sub.type, sub.story.turns[0].prompt], ['workflow-subagent', 'fix:eng']);
  assert.equal((await index.raw(f.id, { from: 0, to: 0, agentId: eng.agentId })).length, 1);
});

test('E2a index: a workflow subagent that starts while its session is cold is found by the next full scan', async () => {
  const f = withWorkflow({ agents: [{ label: 'find:a', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }) }] });
  const t = tree(() => [f]);
  const run = path.join(t.root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', 'workflows', f.workflows[0].runId);
  const stamp = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));
  stamp(transcriptOf(t, f), lastStamp(f.records));
  stamp(path.join(run, `agent-${f.workflows[0].agents[0].agentId}.jsonl`), lastStamp(f.workflows[0].agents[0].records));
  const clock = { t: f.clock + 30 * MIN };
  const index = mkIndex(t, { now: () => clock.t });
  await index.scan();
  assert.deepEqual((await index.detail(f.id)).agents.map((a) => a.status), ['completed']);
  // The run starts its next subagent. Nothing the session itself wrote says so.
  const next = fake({ id: f.id, agentId: 'a0b0c0d0e0f0a0b0c', start: clock.t });
  next.promptRaw('fix:b').tool('Read', { file_path: `${P}b.js` }, { text: 'x' });
  fs.writeFileSync(path.join(run, 'agent-a0b0c0d0e0f0a0b0c.jsonl'), next.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  stamp(path.join(run, 'agent-a0b0c0d0e0f0a0b0c.jsonl'), lastStamp(next.records));
  clock.t += MIN;
  assert.deepEqual(await index.scan(), [f.id]);
  const d = await index.detail(f.id);
  assert.deepEqual([d.agents.map((a) => [a.status, a.workflow === f.workflows[0].runId]), pick(d.status)], [[['completed', true], ['running', true]], ['working', 'background', 'inferred']]);
});

const quietAgent = () => fake().prompt('백그라운드로 테스트 돌려줘')
  .agent({ type: 'general-purpose', description: '긴 테스트 실행', background: true, build: (sub) => sub.say('테스트를 돌립니다.').pending('Bash', { command: 'npm run e2e' }) })
  .end('백그라운드 에이전트를 띄웠습니다. 끝나면 알려드리겠습니다.');

test('E2b index: a background agent that has gone quiet is still running while its process is alive', async () => {
  const f = quietAgent().live('idle');
  const t = tree(() => [f]);
  const last = lastStamp(f.agents[0].records);
  for (const after of [30_000, 130_000, 290_000, 3 * HOUR, 20 * HOUR]) {
    const index = mkIndex(t, { now: () => last + after });
    await index.scan();
    const d = await index.detail(f.id);
    assert.deepEqual([...pick(d.status), d.agents[0].status], ['working', 'background', 'inferred', after < 120_000 ? 'running' : 'quiet'], `+${after / 1000}s`);
  }
});

test('E2b index: without a registry a quiet background agent counts until the parking threshold, and never once it reported back', async () => {
  const f = quietAgent();
  const t = tree(() => [f]);
  const last = lastStamp(f.agents[0].records);
  const at = async (ms, extra = {}) => { const index = mkIndex(t, { now: () => last + ms, ...extra }); await index.scan(); return pick(rowOf(index, f.id).status); };
  assert.deepEqual(await at(290_000), ['working', 'background', 'inferred']);
  assert.deepEqual(await at(3 * HOUR), ['working', 'background', 'inferred']);
  assert.deepEqual(await at(TIMING.parkMs + HOUR), ['idle', 'parked', 'inferred'], 'a launch older than the parking threshold is not believed without a process');
  // The process is known to be gone: its background work went with it.
  fs.mkdirSync(path.join(t.root, 'sessions'), { recursive: true });
  assert.deepEqual(await at(290_000), ['your_turn', 'turn_done', 'observed']);
  fs.rmSync(path.join(t.root, 'sessions'), { recursive: true });
  // The completion notice: quiet now means finished.
  append(transcriptOf(t, f), f.notify(f.agents[0].agentId).records.slice(-1));
  assert.deepEqual(await at(290_000), ['your_turn', 'turn_done', 'inferred']);
});

test('E2b index: a background agent whose transcript is not on disk has not thereby finished — nor is it running for ever', async () => {
  const f = quietAgent();
  const t = tree(() => [f]);
  fs.rmSync(path.join(t.root, 'projects', encodeCwd(f.cwd), f.id), { recursive: true });
  const at = async (ms, extra = {}) => { const index = mkIndex(t, { now: () => f.clock + ms, ...extra }); await index.scan(); const d = await index.detail(f.id); return [...pick(d.status), d.agents[0].status, d.agents[0].hasTranscript]; };
  assert.deepEqual(await at(HOUR), ['working', 'background', 'inferred', 'running', false]);
  // Past the bound nothing vouches for it: the session no longer counts it, and its row no longer says it runs (W3 fix round 2, item D-5).
  assert.deepEqual(await at(TIMING.parkMs + HOUR), ['idle', 'parked', 'inferred', 'unknown', false]);
});

// ── E3 [core-8]: a wake is a turn boundary, and a report is never the title of a later phase ───
const TRIGGER = { notifications: [{ notification_id: 'n-1', origin: 'trigger_fire', queued_at: '2026-11-30T09:20:00Z', content: 'check the PR', arrived_at: '2026-11-30T09:20:00.100Z' }], remaining: 0, read_at: '2026-11-30T09:20:01.000Z' };
const WEBHOOK = { notifications: [{ notification_id: 'n-2', origin: 'github_webhook', queued_at: '2026-11-30T09:30:00Z', content: 'ci failed', arrived_at: '2026-11-30T09:30:00.100Z' }], remaining: 0, read_at: '2026-11-30T09:30:01.000Z' };

function wokenSession() {
  const f = fake().prompt('PR 올리고 CI 지켜봐줘');
  f.say('PR을 만듭니다.').tool('Bash', { command: 'gh pr create --fill' }, { text: 'https://x/pr/1' }).end('PR을 올렸습니다. CI 결과를 기다립니다.');
  f.tick(10 * MIN).wake('remote').tool('ReadNotifications', {}, { text: '<wake reason="external-event">…</wake>', structured: WEBHOOK }).end('CI가 실패했습니다. 단위 테스트 3건이 깨졌고 아직 고치지 않았습니다.');
  f.tick(10 * MIN).wake('remote').end('방금 온 알림은 중복이라 조치할 내용이 없습니다.');
  f.tick(10 * MIN).wake('peer', { text: '[Subagent hand-back] 검증을 마쳤습니다.' }).tool('Bash', { command: 'gh pr checks 1' }, { text: 'all green' }).end('CI가 통과했습니다.');
  f.tick(10 * MIN).wake('remote').tool('ReadNotifications', {}, { text: '<system-reminder>…</system-reminder>', structured: TRIGGER }).end('예약한 점검입니다. 변동 없습니다.');
  f.tick(10 * MIN).wake('task', { taskId: 'w0001abcd', status: 'completed' }).end('워크플로가 끝났습니다. 결과를 정리했습니다.');
  f.tick(10 * MIN).wake('task', { taskId: 'w0002abcd', status: 'failed' }).end('두 번째 실행은 실패했습니다.');
  return f;
}

test('E3 normalize: a non-human user record that starts a turn is a wake; injected context stays meta', () => {
  const first = wokenSession().records.find((r) => r.origin?.kind === 'task-notification');
  assert.deepEqual([first.turnOrigin, first.turnPosition, first.promptSource], ['task_notification', { promptIndex: 1, turnIndex: 2 }, 'system']);
  const kinds = wokenSession().records.filter((r) => r.type === 'user' && r.origin && r.origin.kind !== 'human').map((r, i) => { const n = normalize(r, i); return [n.kind, n.wake]; });
  assert.deepEqual(kinds, [['wake', 'ci_review'], ['wake', 'ci_review'], ['wake', 'peer'], ['wake', 'ci_review'], ['wake', 'task_done'], ['wake', 'task_done']]);
  const user = (extra, content = 'x') => normalize({ type: 'user', message: { role: 'user', content }, ...extra }, 0);
  // Measured: a notification kept for the transcript only starts no turn, nor does anything a hook or the system injects.
  assert.equal(user({ origin: { kind: 'task-notification', producer: 'session-task', runId: 'r1' }, promptSource: 'system', queueTranscriptOnly: true }).kind, 'meta');
  assert.equal(user({ isMeta: true, rowSource: 'hook', hookText: true }).kind, 'meta');
  assert.equal(user({ isMeta: true }, '<system-reminder>…</system-reminder>').kind, 'meta');
  assert.equal(user({ isCompactSummary: true, turnOrigin: 'task_notification', turnPosition: { promptIndex: 1, turnIndex: 7 } }).kind, 'compact_summary');
  assert.deepEqual([user({ origin: { kind: 'human' }, turnOrigin: 'human' }).kind, user({ turnOrigin: 'sdk', promptSource: 'sdk' }).human], ['prompt', true]);
  // Kinds nobody has seen yet: a scheduler is recognised by name, anything else is still a wake.
  assert.deepEqual([user({ origin: { kind: 'scheduled-trigger' }, turnOrigin: 'scheduled_trigger' }).wake, user({ origin: { kind: 'quantum' }, turnOrigin: 'quantum' }).wake, user({ origin: { kind: {} }, turnOrigin: 'x' }).wake], ['schedule', 'other', 'other']);
});

test('E3 story: every wake opens a turn labelled by its source, and each report stays with its own turn', () => {
  const s = load(wokenSession());
  const { turns } = buildStory(s);
  assert.deepEqual(turns.map((t) => [t.n, t.wake, t.human, t.prompt, t.final?.text]), [
    [1, null, true, 'PR 올리고 CI 지켜봐줘', 'PR을 올렸습니다. CI 결과를 기다립니다.'],
    [2, 'ci_review', false, 'PR or CI event', 'CI가 실패했습니다. 단위 테스트 3건이 깨졌고 아직 고치지 않았습니다.'],
    [3, 'ci_review', false, 'PR or CI event', '방금 온 알림은 중복이라 조치할 내용이 없습니다.'],
    [4, 'peer', false, 'message from another agent', 'CI가 통과했습니다.'],
    [5, 'schedule', false, 'scheduled check-in', '예약한 점검입니다. 변동 없습니다.'],
    [6, 'task_done', false, 'background task finished', '워크플로가 끝났습니다. 결과를 정리했습니다.'],
    [7, 'task_done', false, 'background task failed', '두 번째 실행은 실패했습니다.'],
  ]);
  const titles = turns.flatMap((t) => t.phases.map((p) => p.title));
  assert.deepEqual(titles, ['PR을 만듭니다.', null, null, null], 'no report titles a phase');
  assert.deepEqual([s.counts.prompts, s.intents.length, s.counts.wakes], [1, 1, 6], 'a wake is not a human prompt');
  assert.equal(turns.every((t) => t.state === 'done'), true);
});

test('E3 story: a report followed by more work in the same turn is kept as a report, not as the next title', () => {
  // A Stop hook sent the model back to work: no wake record, just more tool calls after the closing text.
  const f = fake().prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).end('작업을 마쳤습니다. 테스트는 아직입니다.');
  f.meta('Stop hook feedback: 테스트를 돌려주세요').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('테스트도 통과했습니다.');
  const [turn, ...rest] = buildStory(load(f)).turns;
  assert.equal(rest.length, 0);
  assert.deepEqual(turn.phases.map((p) => [p.src, p.title, p.steps.map((x) => x.cls)]), [['auto', null, ['explore']], ['report', '작업을 마쳤습니다. 테스트는 아직입니다.', []], ['auto', null, ['run']]]);
  assert.deepEqual([turn.phases[1].text, turn.phases[1].line, turn.final.text], ['작업을 마쳤습니다. 테스트는 아직입니다.', 3, '테스트도 통과했습니다.']);

  // Two reports with nothing in between (the record that woke the session named no turn origin).
  const g = fake().prompt('go').end('첫 보고입니다.');
  g.raw({ type: 'user', timestamp: new Date(g.clock).toISOString(), message: { role: 'user', content: 'x' }, origin: { kind: 'task-notification' } });
  g.end('둘째 보고입니다.');
  const [only] = buildStory(load(g)).turns;
  assert.deepEqual([only.phases.map((p) => [p.src, p.text]), only.final.text], [[['report', '첫 보고입니다.']], '둘째 보고입니다.']);

  // The error a turn died on is not an intention either, should a retry get through.
  const e = fake().prompt('go');
  e.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(e.clock).toISOString(), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
  e.tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).end('끝');
  assert.deepEqual(buildStory(load(e)).turns[0].phases.map((p) => [p.src, p.title]), [['report', 'API Error: 529 Overloaded'], ['auto', null]]);

  // Narration is still what it was: the last thing said before a tool titles the phase.
  const h = fake().prompt('go').say('먼저 읽어 보겠습니다.').tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).end('끝');
  assert.deepEqual(buildStory(load(h)).turns[0].phases.map((p) => [p.src, p.title]), [['narration', '먼저 읽어 보겠습니다.']]);
});

test('E3 status: a session that was just woken is working, and a wake closes the task its notice names', () => {
  const f = withWorkflow();
  const run = f.workflows[0];
  f.tick(5 * MIN).wake('task', { taskId: run.taskId, toolUseId: run.toolUseId });
  const s = load(f);
  assert.deepEqual(s.background.map((b) => b.status), ['completed']);
  assert.deepEqual(pick(inferStatus(s, { now: s.lastTs + 5000 })), ['working', 'recent_activity', 'inferred']);
});

test('E3 attention: failures before a wake do not count toward an error loop in the turn it starts', () => {
  const f = fake().prompt('go');
  for (let i = 0; i < 3; i += 1) f.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' });
  f.end('세 번 실패했습니다. 원인을 찾지 못했습니다.');
  const looping = (g) => { const s = load(g); const ctx = { now: s.lastTs + 10_000 }; return attentionFor(s, inferStatus(s, ctx), ctx).some((x) => x.code === 'error_loop'); };
  const same = fake().prompt('go');
  for (let i = 0; i < 3; i += 1) same.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' });
  assert.equal(looping(same.pending('Bash', { command: 'npm test' })), true);
  assert.equal(looping(f.tick(10 * MIN).wake('remote').pending('ReadNotifications', {})), false);
});

// ── E4 [product-10]: one-line summaries keep the identifiers the AI wrote ──────────────────────
test('E4 text: only markdown spans are unwrapped — identifiers, globs and lone markers survive', () => {
  const rows = [
    ['Renamed `user_id` to account_id in snake_case_name', 'Renamed user_id to account_id in snake_case_name'],
    ['Run npm run build:* and check *.test.js', 'Run npm run build:* and check *.test.js'],
    ['Fixed `user_id` handling in auth_service.py and __init__.py; NODE_ENV and MAX_RETRY_COUNT are unchanged', 'Fixed user_id handling in auth_service.py and __init__.py; NODE_ENV and MAX_RETRY_COUNT are unchanged'],
    ['glob src/**/*.test.js now matches', 'glob src/**/*.test.js now matches'],
    ['Changed SELECT * FROM users to list columns', 'Changed SELECT * FROM users to list columns'],
    ['테스트(test_rerun_is_idempotent)를 추가했습니다', '테스트(test_rerun_is_idempotent)를 추가했습니다'],
    ['events(created_at, account_id) 인덱스를 추가', 'events(created_at, account_id) 인덱스를 추가'],
    ['**결제 흐름**을 먼저 파악하겠습니다', '결제 흐름을 먼저 파악하겠습니다'],
    ['**Note:** the *second* run is ***much*** faster', 'Note: the second run is much faster'],
    ['This is __very important__ and _really_ matters', 'This is very important and really matters'],
    ['**`npm test`** passes, see [the log](https://x/y_z)', 'npm test passes, see the log'],
    ['**bold with *nested* emphasis** stays readable', 'bold with nested emphasis stays readable'],
    ['Moved it to src/__tests__/pay.test.js and __mocks__', 'Moved it to src/__tests__/pay.test.js and __mocks__'],
    ['The __name__ check and _private fields; a * b + c * d; 2 ** 8', 'The __name__ check and _private fields; a * b + c * d; 2 ** 8'],
    ['def run(*args, **kwargs) and count(*) and x*y*z', 'def run(*args, **kwargs) and count(*) and x*y*z'],
    ['Use `*` for any file and `**` for any depth', 'Use * for any file and ** for any depth'],
    ['Patterns `*a` and `b*` are both kept', 'Patterns *a and b* are both kept'],
    ['_ and * alone, a_ b _c, **unclosed and `unclosed', '_ and * alone, a_ b _c, **unclosed and `unclosed'],
    ['- **Done**: wrote `a_b.js`', 'Done: wrote a_b.js'],
    ['## Renamed `get_user` → `fetch_user`', 'Renamed get_user → fetch_user'],
  ];
  for (const [input, expected] of rows) {
    assert.equal(excerpt(input, 400), expected, input);
    assert.equal(headline(input, 400), expected, `headline: ${input}`);
  }
  assert.equal(headline('Renamed `user_id` to account_id in snake_case_name'), 'Renamed user_id to account_id in snake_case_name');
  // Text that used to be cheap stays cheap: the cost grows with the length, not with its square.
  const marks = (n) => `${'*a '.repeat(n)}${'_b '.repeat(n)}${'`c '.repeat(n)}`;
  const cost = growth(marks(20_000), marks(5_000), (text) => { headline(text); });
  assert.ok(cost.ok, cost.detail);
});

// ── E5 [windows-1]: a registry written inside Linux, read where there is no /proc ──────────────
test('E5 index: without a pid namespace of its own, the tower leaves Linux registry entries unverified', async () => {
  const asking = fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }).live('waiting', { pidDomain: 'linux:abc:pid:[4026532281]' });
  const busy = fake().prompt('go').pending('Bash', { command: 'npm test' }).live('busy', { pidDomain: 'linux:abc:pid:[4026532281]' });
  const t = tree(() => [asking, busy]);
  // Windows or macOS: no /proc, and a Linux pid means nothing in this process table.
  const index = mkIndex(t, { now: () => T0 + 60_000, isAlive: () => false, pidNamespace: () => null });
  await index.scan();
  assert.deepEqual(pick(rowOf(index, asking.id).status), ['needs_you', 'question', 'observed']);
  assert.deepEqual(pick(rowOf(index, busy.id).status), ['working', 'recent_activity', 'inferred']);
  assert.deepEqual(index.health().roots.map((r) => r.registry), [true]);

  // An entry that names no foreign domain is still checked here, and a dead pid is dead.
  const local = fake().prompt('go').pending('Bash', { command: 'npm test' }).live('busy');
  const u = tree(() => [local]);
  const native = mkIndex(u, { now: () => T0 + 60_000, isAlive: () => false, pidNamespace: () => null });
  await native.scan();
  assert.deepEqual(pick(rowOf(native, local.id).status), ['idle', 'interrupted', 'observed']);
});

// ── E6 [windows-2]: Git Bash, Cygwin and WSL spellings of a path under a drive-letter cwd ──────
test('E6 text: a drive-letter cwd recognises its own files however the shell spells the path', () => {
  const cwd = 'C:\\Users\\me\\proj';
  const rows = [
    ['/c/Users/me/proj/src/a.js', 'src/a.js'],
    ['/C/Users/me/proj/src/a.js', 'src/a.js'],
    ['/cygdrive/c/Users/me/proj/src/a.js', 'src/a.js'],
    ['/mnt/c/users/ME/proj/src/a.js', 'src/a.js'],
    ['C:/Users/me/proj/src/a.js', 'src/a.js'],
    ['c:\\users\\me\\proj\\src\\a.js', 'src/a.js'],
    // Not under the cwd: returned as written (separators normalised), because callers detect "outside" by that.
    ['/c/Users/me/other/a.js', '/c/Users/me/other/a.js'],
    ['/d/Users/me/proj/src/a.js', '/d/Users/me/proj/src/a.js'],
    ['/c/Users/me/AppData/Local/Temp/x.txt', '/c/Users/me/AppData/Local/Temp/x.txt'],
    ['/tmp/x.txt', '/tmp/x.txt'],
    ['/cygdrive/c/Users/me/projects/a.js', '/cygdrive/c/Users/me/projects/a.js'],
    ['src/a.js', 'src/a.js'],
  ];
  for (const [input, expected] of rows) assert.equal(relPath(input, cwd), expected, input);
  assert.deepEqual([relPath('/c/proj/a.js', 'C:\\'), relPath('c:/proj/a.js', 'C:\\'), relPath('/d/proj/a.js', 'C:\\')], ['proj/a.js', 'proj/a.js', '/d/proj/a.js'], 'a drive root is a drive-letter cwd too');
  // A POSIX cwd has no drive letters to translate.
  assert.deepEqual([relPath('/c/work/proj/a.js', '/c/work/proj'), relPath('/mnt/c/x/a.js', '/work/proj')], ['a.js', '/mnt/c/x/a.js']);
});

test('E6 evidence: a change made through a Git Bash path makes an earlier check stale', () => {
  const cwd = 'C:\\Users\\me\\proj';
  const start = () => fake({ cwd }).prompt('go').tool('Edit', { file_path: `${cwd}\\src\\pay.js`, old_string: 'a', new_string: 'b' }).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  assert.equal(evidenceFor(load(start())).state, 'verified');
  for (const command of ["sed -i 's/a/b/' /c/Users/me/proj/src/pay.js", 'rm /cygdrive/c/Users/me/proj/src/pay.js', 'echo x > /mnt/c/Users/me/proj/src/pay.js']) {
    const ev = evidenceFor(load(start().tool('Bash', { command }, { text: '' })));
    assert.deepEqual([ev.state, ev.editsAfter], ['stale', 1], command);
  }
  assert.equal(evidenceFor(load(start().tool('Bash', { command: 'echo x > /c/Users/me/AppData/Local/Temp/note.txt' }, { text: '' }))).state, 'verified', 'a scratch file is still scratch');
  const s = load(fake({ cwd }).prompt('go').tool('Write', { file_path: '/c/Users/me/proj/src/new.js', content: 'x' }));
  assert.deepEqual([evidenceFor(s).state, [...s.files.keys()]], ['none', ['src/new.js']]);
});

// ── E7: seams with the command reader ──────────────────────────────────────────────────────────
test('E7a session: a PowerShell command is read as PowerShell', () => {
  // In PowerShell a backslash before a quote is a path separator, not an escape.
  const command = 'Write-Host "C:\\proj\\out\\"; npm test # "x"';
  const s = load(fake({ cwd: 'C:\\proj' }).prompt('go').tool('PowerShell', { command }, { text: 'ok' }).tool('Bash', { command }, { text: 'ok' }));
  assert.deepEqual(s.commands.map((c) => c.category), ['test', 'other']);
});

test('E7b session: a long command is analysed; only an absurdly long one gets the cautious reading', () => {
  const long = `npm test # ${'x'.repeat(150_000)}`;
  const absurd = `npm test # ${'x'.repeat(250_000)}`;
  const s = load(fake().prompt('go').tool('Bash', { command: long }, { text: 'ok' }).tool('Bash', { command: absurd }, { text: 'ok' }));
  assert.deepEqual(s.commands.map((c) => [c.category, c.mutating]), [['test', false], ['other', true]]);
});

test('E7c [core-6] session: an Edit or Write that failed changed nothing', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  edit(f, `${P}a.js`, { error: 'String to replace not found in file.' });
  f.tool('Write', { file_path: `${P}new.js`, content: '1\n2\n' }, { error: 'File has not been read yet.' });
  f.tool('NotebookEdit', { notebook_path: `${P}n.ipynb`, new_source: 'x' }, { error: 'Cell not found' });
  const s = load(f.end('끝'));
  const ev = evidenceFor(s);
  assert.deepEqual([ev.state, ev.editsAfter, s.changes.length, s.changeLines.length], ['verified', 0, 1, 1]);
  const a = s.files.get('a.js');
  assert.deepEqual([a.edits, a.added, a.removed, s.counts.edits, s.counts.toolErrors], [1, 1, 1, 1, 3]);
  assert.deepEqual([...s.files.keys()], ['a.js'], 'a file only ever touched by a failed write is not in the ledger');
  const [turn] = buildStory(s).turns;
  assert.deepEqual([turn.stats.edits, turn.stats.files, turn.stats.errors], [1, 1, 3]);

  // A session whose only edit failed has changed nothing at all.
  const none = load(edit(fake().prompt('go'), `${P}a.js`, { error: 'String to replace not found in file.' }).end('실패'));
  assert.deepEqual([evidenceFor(none).state, none.counts.edits, none.files.size], ['na', 0, 0]);
  // A failed edit of a file that was read keeps the read.
  const read = load(edit(fake().prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' }), `${P}a.js`, { error: 'nope' }));
  assert.deepEqual([read.files.get('a.js').reads, read.files.get('a.js').edits], [1, 0]);
  // While the result is still out, the cautious reading stands: the edit may have happened.
  const open = load(fake().prompt('go').pending('Edit', { file_path: `${P}a.js`, old_string: 'a', new_string: 'b' }));
  assert.deepEqual([open.changes.length, open.counts.edits], [1, 1]);
});

// ── E8 [core-7]: a pid that answers is not proof that it is the session ────────────────────────
test('E8 status: what an unchecked registry entry says is inferred, not observed', () => {
  const done = load(fake().prompt('go').end('끝'));
  const running = load(fake().prompt('go').pending('Bash', { command: 'npm run build' }));
  const st = (s, registry, extra = {}) => pick(inferStatus(s, { now: s.lastTs + MIN, registry: { alive: true, ...registry }, registryKnown: true, ...extra }));
  for (const [checked, basis] of [[false, 'inferred'], [true, 'observed'], [undefined, 'observed']]) {
    assert.deepEqual(st(running, { status: 'busy', checked }), ['working', 'busy', basis]);
    assert.deepEqual(st(running, { status: 'waiting', checked }), ['needs_you', 'waiting', basis]);
    assert.deepEqual(st(done, { status: 'idle', checked }), ['your_turn', 'turn_done', basis]);
  }
  // A prompt a hook saw open is observed whoever owns the pid.
  assert.deepEqual(st(running, { status: 'waiting', checked: false }, { hook: { permissionSince: running.lastTs + 1000 } }), ['needs_you', 'permission', 'observed']);
  // A question is in the transcript — but that it still waits after six hours is only the registry's word.
  const asking = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  const late = (checked) => pick(inferStatus(asking, { now: asking.lastTs + 3 * DAY, registry: { alive: true, status: 'waiting', checked }, registryKnown: true }));
  assert.deepEqual([late(true), late(false)], [['needs_you', 'question', 'observed'], ['needs_you', 'question', 'inferred']]);
  assert.deepEqual(pick(inferStatus(asking, { now: asking.lastTs + MIN, registry: { alive: true, status: 'waiting', checked: false } })), ['needs_you', 'question', 'observed']);
});

test('E8 index: where start times cannot be compared, a reboot proves a session dead and anything else is unproven', async () => {
  const asking = fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }).live('waiting');
  const busy = fake().prompt('go').pending('Bash', { command: 'npm test' }).live('busy');
  const t = tree(() => [asking, busy]);
  const threeDays = () => T0 + 3 * DAY;
  const statuses = async (extra) => { const index = mkIndex(t, { now: threeDays, procStartOf: () => null, ...extra }); await index.scan(); return [asking, busy].map((f) => pick(rowOf(index, f.id).status)); };
  // The machine was booted an hour ago; the registry entries are three days old. Whatever answers to those pids is not Claude Code.
  assert.deepEqual(await statuses({ uptime: () => 3600 }), [['idle', 'interrupted', 'observed'], ['idle', 'interrupted', 'observed']]);
  // Up for a month: the pid may be the session or a stranger. The registry is used, and labelled for what it is.
  const unproven = mkIndex(t, { now: threeDays, procStartOf: () => null, uptime: () => 30 * 86_400 });
  await unproven.scan();
  assert.deepEqual([asking, busy].map((f) => pick(rowOf(unproven, f.id).status)), [['needs_you', 'question', 'inferred'], ['working', 'busy', 'inferred']]);
  assert.deepEqual([rowOf(unproven, asking.id).attention[0].level, rowOf(unproven, busy.id).live], [2, true]);
  // A registry file without procStart is the same case even where /proc exists.
  assert.deepEqual(await statuses({ procStartOf: () => '117', uptime: () => 30 * 86_400 }), [['needs_you', 'question', 'inferred'], ['working', 'busy', 'inferred']]);
  // A caller that answers for its own sessions (the demo) is taken at its word, as before.
  assert.deepEqual(await statuses({}), [['needs_you', 'question', 'observed'], ['working', 'busy', 'observed']]);

  // With a start time that matches, the entry is proven — whatever the uptime says.
  const proven = fake().prompt('go').pending('Bash', { command: 'npm test' }).live('busy', { procStart: '117' });
  const u = tree(() => [proven]);
  const index = mkIndex(u, { now: threeDays, procStartOf: () => '117', uptime: () => 3600 });
  await index.scan();
  assert.deepEqual(pick(rowOf(index, proven.id).status), ['working', 'busy', 'observed']);
});

// ── E9 [core-9]: a foreground subagent at work is its parent at work ───────────────────────────
test('E9 status: while a session waits only for its subagents, their activity is its activity', () => {
  const s = load(fake().prompt('go').pending('Agent', { description: '리팩터링', subagent_type: 'general-purpose', prompt: 'x' }));
  const now = s.lastTs + 5 * MIN;
  assert.deepEqual(pick(inferStatus(s, { now })), ['needs_you', 'maybe_blocked', 'inferred']);
  assert.deepEqual(pick(inferStatus(s, { now, agentTs: now - 20_000 })), ['working', 'recent_activity', 'inferred']);
  assert.deepEqual(pick(inferStatus(s, { now, agentTs: now - 3 * MIN })), ['needs_you', 'maybe_blocked', 'inferred'], 'a subagent that stopped too');
  assert.deepEqual(pick(inferStatus(s, { now, agentTs: now + DAY })), ['working', 'recent_activity', 'inferred'], 'a clock ahead of ours is read as now');
  // Something else is pending as well: a subagent's progress says nothing about that call.
  const mixed = load(fake().prompt('go').pending('Bash', { command: 'npm run build' }).pending('Task', { description: 'x', prompt: 'y' }));
  assert.deepEqual(pick(inferStatus(mixed, { now: mixed.lastTs + 5 * MIN, agentTs: mixed.lastTs + 5 * MIN - 1000 })), ['needs_you', 'maybe_blocked', 'inferred']);
});

function delegating() {
  const f = fake().prompt('리팩터링해줘').agent({ type: 'general-purpose', description: '리팩터링', running: true, build: (a) => { for (let i = 0; i < 12; i += 1) a.tick(20_000).tool('Read', { file_path: `${P}f${i}.js` }, { text: 'x' }); } });
  const t = tree(() => [f]);
  const sub = path.join(t.root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', `agent-${f.agents[0].agentId}.jsonl`);
  const stamp = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));
  stamp(transcriptOf(t, f), lastStamp(f.records));
  stamp(sub, lastStamp(f.agents[0].records));
  let n = 0;
  // The subagent goes on: one more tool call, written at `at`.
  const more = (at) => {
    const a = fake({ id: f.id, agentId: f.agents[0].agentId, start: at });
    n += 1; a.n = 90_000 + n * 10; a.toolN = a.n; a.msgN = a.n;
    a.tool('Read', { file_path: `${P}more.js` }, { text: 'x' });
    append(sub, a.records);
    stamp(sub, lastStamp(a.records));
  };
  return { f, t, more, subLast: lastStamp(f.agents[0].records) };
}

test('E9 index: without a usable registry a foreground subagent keeps its parent working, and keeps being read', async () => {
  const { f, t, more, subLast } = delegating();
  const clock = { t: subLast + 20_000 };
  const index = mkIndex(t, { now: () => clock.t });
  await index.scan();
  assert.ok(clock.t - lastStamp(f.records) > 3 * MIN, 'the parent itself wrote nothing for minutes');
  assert.deepEqual([...pick(rowOf(index, f.id).status), (await index.detail(f.id)).agents[0].tools], ['working', 'recent_activity', 'inferred', 12]);

  // Quick scans every ten minutes: the parent's own transcript is long cold, the subagent's is not.
  for (let i = 1; i <= 3; i += 1) {
    clock.t += 10 * MIN;
    more(clock.t - 10_000);
    await index.scan({ hotOnly: true });
    assert.deepEqual([(await index.detail(f.id)).agents[0].tools, rowOf(index, f.id).status.state], [12 + i, 'working'], `quick scan ${i}`);
  }
  // After a silence longer than the hot window the next full scan still finds what the subagent wrote.
  clock.t += 40 * MIN;
  more(clock.t - 10_000);
  await index.scan({ hotOnly: true });
  assert.equal((await index.detail(f.id)).agents[0].tools, 15, 'a quick scan does not look at cold sessions');
  await index.scan();
  assert.equal((await index.detail(f.id)).agents[0].tools, 16);
});

// ── E10 [core-10]: the context gauge ───────────────────────────────────────────────────────────
test('E10 context: a message Claude Code wrote itself does not reset the gauge', () => {
  const f = fake({ context: 196_000 }).prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
  const before = load(f);
  const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  // The same zero usage under a model id in angle brackets, with and without the error flag.
  f.raw({ type: 'assistant', timestamp: new Date(f.clock).toISOString(), message: { id: 'syn1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'No response requested.' }], usage: zero } });
  f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'err2', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'Prompt is too long' }], usage: zero } });
  const s = load(f);
  assert.ok(before.usage.context > 196_000);
  assert.deepEqual([s.usage.context, s.usage.contextPeak, s.usage.messages, s.model], [before.usage.context, before.usage.contextPeak, before.usage.messages, 'claude-model-a']);
  assert.equal(contextInfo(s).pct, 98);
  assert.equal(s.last.apiError, true, 'the turn still ended on the error');
});

test('E10 context: the window widens on this session\'s own evidence only, and says when it is an assumption', () => {
  const s = load(fake().prompt('go').end('끝'));
  s.usage.context = 188_964; s.usage.contextPeak = 188_964;
  assert.deepEqual(contextInfo(s), { tokens: 188_964, window: 200_000, pct: 94, windowInferred: true });
  // Another session of the same model id once used more: that says nothing about this one's window.
  assert.deepEqual(contextInfo(s, { modelPeak: 368_000 }), { tokens: 188_964, window: 200_000, pct: 94, windowInferred: true });
  // Its own peak, a model id that names the window, or the hook's word.
  s.usage.contextPeak = 420_000;
  assert.deepEqual(contextInfo(s), { tokens: 188_964, window: 1_000_000, pct: 19, windowInferred: true });
  s.usage.contextPeak = 188_964; s.model = 'claude-model-a[1m]';
  assert.deepEqual(contextInfo(s), { tokens: 188_964, window: 1_000_000, pct: 19, windowInferred: true });
  s.model = 'claude-model-a';
  assert.deepEqual(contextInfo(s, { window: 500_000 }), { tokens: 188_964, window: 500_000, pct: 38, windowInferred: false });
});

test('E10 index: one session\'s large context does not shrink another session\'s gauge', async () => {
  const big = fake({ context: 300_000 }).prompt('go').end('끝');
  const near = fake({ context: 188_000 }).prompt('go').pending('Bash', { command: 'npm test' }).live('busy');
  const t = tree(() => [big, near]);
  const index = mkIndex(t, { now: () => T0 + 30_000 });
  await index.scan();
  const row = rowOf(index, near.id);
  assert.deepEqual([row.model, rowOf(index, big.id).model, row.context.window, row.context.windowInferred, rowOf(index, big.id).context.window], ['claude-model-a', 'claude-model-a', 200_000, true, 1_000_000]);
  assert.ok(row.context.pct >= 94 && row.attention.some((a) => a.code === 'context_high' && a.level === 2));
  // The window is reported by the session's own status line (its intake), the one source that says it.
  const at = T0 + 30_000;
  assert.equal(writeIntake(index.state, near.id, intakeOf(JSON.stringify(statusLineInput(near, { window: 1_000_000, usedPct: 19 })), { at }).record, { now: at }), 'written');
  await index.scan();
  assert.deepEqual([rowOf(index, near.id).context.window, rowOf(index, near.id).context.windowInferred], [1_000_000, false]);
});

// ── E11 [core-11][product-12]: search ──────────────────────────────────────────────────────────
test('E11 index: search answers newest session first, a few hits from each, subagents included, and says when there is more', async () => {
  const old = fake({ cwd: '/work/aaa-old', start: T0 - 5 * HOUR }).prompt('오래된 작업');
  for (let i = 0; i < 30; i += 1) old.tool('Bash', { command: `npm test -- --shard=${i}` }, { text: 'ok' });
  old.end('끝');
  const current = fake({ cwd: '/work/zzz-current' }).prompt('환불 로직을 고쳐줘').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' })
    .agent({ type: 'general-purpose', description: '인프라 정리', build: (a) => a.tool('Bash', { command: 'terraform destroy -auto-approve' }, { text: 'ok' }).end('정리했습니다') })
    .pending('AskUserQuestion', { questions: [{ question: 'npm test 가 실패합니다. 계속할까요?' }] });
  const t = tree(() => [old, current]);
  const index = mkIndex(t);
  await index.scan();

  const hits = index.search('npm test');
  assert.ok(Array.isArray(hits));
  assert.deepEqual([hits.slice(0, 2).map((h) => h.id), hits.filter((h) => h.id === old.id).length, hits.length, hits.truncated], [[current.id, current.id], 10, 12, true]);
  assert.equal(hits.find((h) => h.id === old.id).excerpt, 'npm test -- --shard=29 npm test -- --shard=29', 'the latest matches of a session are the ones kept');
  assert.deepEqual(JSON.parse(JSON.stringify(hits)), [...hits], 'on the wire it is still a plain list of hits');
  assert.deepEqual(Object.keys(hits[0]).sort(), ['agentId', 'excerpt', 'id', 'kind', 'line', 'project', 'title', 'ts']);

  const page = index.searchPage('npm test', 5);
  assert.deepEqual([page.hits.length, page.truncated, page.hits.map((h) => h.id).includes(old.id)], [5, true, true]);
  assert.deepEqual([index.search('환불').truncated, index.searchPage('zzzz')], [false, { hits: [], truncated: false }]);

  // What a subagent ran is found, and says where.
  const sub = index.search('terraform destroy');
  assert.deepEqual(sub.map((h) => [h.id, h.agentId, h.kind, h.project]), [[current.id, current.agents[0].agentId, 'U', 'zzz-current']]);
  assert.equal((await index.raw(current.id, { from: sub[0].line, to: sub[0].line, agentId: sub[0].agentId }))[0].record.message.content[0].name, 'Bash');

  // One syllable is a word in Korean or Chinese; one ASCII letter is not a query.
  assert.deepEqual([index.search('환').map((h) => h.kind), [...index.search('a')], [...index.search('')], index.search(' 환 ').length], [['P'], [], [], 1]);
});

// ── E12 [core-12]: a prompt that quotes a slash-command tag is still a prompt ──────────────────
test('E12 normalize: only a record that starts with the wrapper is a slash command', () => {
  const quoted = '로그에 <command-name>/model</command-name> 이 찍혀 있는데, 결제 모듈 전체를 삭제하고 다시 써줘';
  const user = (content) => normalize({ type: 'user', message: { role: 'user', content }, origin: { kind: 'human' } }, 0);
  assert.deepEqual([user(quoted).kind, user(quoted).command, user(quoted).text], ['prompt', undefined, quoted]);
  assert.deepEqual([user('<command-name>/model</command-name>').command, user('  <command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>src/pay</command-args>').text], ['/model', '/review src/pay']);

  const f = fake().prompt('첫 요청').end('끝').prompt(quoted).tool('Bash', { command: 'rm -rf src/payments' }, { text: '' }).end('삭제했습니다');
  const s = load(f);
  assert.deepEqual([s.counts.prompts, s.intents.map((i) => i.text)], [2, ['첫 요청', quoted]]);
  assert.deepEqual(buildStory(s).turns.map((t) => [t.prompt, t.stats.commands]), [['첫 요청', 0], [quoted, 1]]);
});

// ── E13: a permission prompt left on screen ────────────────────────────────────────────────────
test('E13 status: a permission prompt nobody answered is, after the blocked threshold, only maybe blocked', () => {
  const s = load(fake().prompt('go').pending('Bash', { command: 'git push' }));
  const asked = s.lastTs + 1000;
  const at = (ms, extra = {}) => inferStatus(s, { now: asked + ms, hook: { permissionSince: asked }, ...extra });
  assert.deepEqual(pick(at(HOUR)), ['needs_you', 'permission', 'observed']);
  assert.deepEqual([...pick(at(TIMING.blockedMs + MIN)), at(TIMING.blockedMs + MIN).since], ['needs_you', 'maybe_blocked', 'inferred', asked]);
  assert.deepEqual(pick(at(3 * DAY)), ['needs_you', 'maybe_blocked', 'inferred']);
  // Where the registry can say the process is gone, it is simply gone.
  assert.deepEqual(pick(at(3 * DAY, { registryKnown: true, registry: null })), ['idle', 'interrupted', 'observed']);
});

test('E13 status: a prompt is answered when the conversation went on and nothing issued before it still waits', () => {
  const base = () => fake().prompt('go').pending('Bash', { command: 'git push' });
  const asked = (f) => f.clock + 500;
  const open = base();
  assert.equal(promptAnswered(load(open), asked(open)), false, 'nothing moved');
  // The tool ran (allowed) or was refused: either way its result is in the transcript.
  for (const res of [{ text: 'pushed' }, { error: 'Permission denied by user' }]) {
    const f = fake().prompt('go');
    const at = f.clock + 1400;
    f.tool('Bash', { command: 'git push' }, { ...res, ms: 60_000 });
    assert.equal(promptAnswered(load(f), at), true);
  }
  // A parallel call finishing is not an answer.
  const par = fake().prompt('go');
  const push = par.toolId(); const read = par.toolId();
  par.block({ type: 'tool_use', id: push, name: 'Bash', input: { command: 'git push' } }, 'tool_use');
  par.block({ type: 'tool_use', id: read, name: 'Read', input: { file_path: `${P}a.js` } }, 'tool_use');
  const prompted = par.clock + 500;
  par.tick(5000);
  const r = par.base('user'); r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: read, content: 'x' }] }; par.records.push(r);
  assert.equal(promptAnswered(load(par), prompted), false);
  // Neither is a record that is not part of the conversation.
  const noticed = base();
  const when = asked(noticed);
  noticed.tick(5000).notify('b9unknown');
  assert.equal(promptAnswered(load(noticed), when), false);
  // Esc at the prompt: the call is given up, the prompt with it.
  const esc = base();
  const escAt = asked(esc);
  esc.tick(5000).raw({ type: 'user', timestamp: new Date(esc.clock).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } });
  assert.equal(promptAnswered(load(esc), escAt), true);
});

test('E13 index: a prompt whose answer no hook reported is dropped once its own transcript shows it answered', async () => {
  const f = fake().prompt('go').pending('Bash', { command: 'git push' });
  const toolUseId = f.records.at(-1).message.content[0].id;
  const t = tree(() => [f]);
  const asked = f.clock + 500;
  const clock = { t: asked };
  const index = mkIndex(t, { now: () => clock.t });
  index.state.appendEvent(f.id, { event: 'PreToolUse', tool_name: 'Bash', tool_use_id: toolUseId, input_hash: 'aaa' });
  index.state.appendEvent(f.id, { event: 'PermissionRequest', tool_name: 'Bash', input_hash: 'aaa' });
  clock.t += MIN;
  await index.scan();
  assert.deepEqual([...pick(rowOf(index, f.id).status), (await index.detail(f.id)).hook.permissionSince], ['needs_you', 'permission', 'observed', asked]);
  // The hooks went silent (removed, or the events file is gone) but the session carried on.
  const from = f.records.length;
  const result = f.tick(30_000).base('user');
  result.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'pushed' }] };
  f.records.push(result);
  f.openMsg = null;
  f.tick(300).end('푸시했습니다');
  append(transcriptOf(t, f), f.records.slice(from));
  clock.t = f.clock + MIN;
  await index.scan();
  assert.deepEqual([...pick(rowOf(index, f.id).status), (await index.detail(f.id)).hook.permissionSince], ['your_turn', 'turn_done', 'inferred', null]);
});

test('E13 index: a prompt inside a background subagent is not answered by its parent moving on', async () => {
  const f = fake().prompt('go').agent({ type: 'general-purpose', description: '배포', background: true, build: (a) => a.pending('Bash', { command: 'git push' }) });
  const agent = f.agents[0];
  const prompted = lastStamp(agent.records) + 1500;
  f.tick(10_000).end('백그라운드로 띄웠습니다.');
  const t = tree(() => [f]);
  const clock = { t: prompted };
  const index = mkIndex(t, { now: () => clock.t });
  const toolUseId = agent.records.at(-1).message.content[0].id;
  index.state.appendEvent(f.id, { event: 'PreToolUse', tool_name: 'Bash', tool_use_id: toolUseId, input_hash: 'aaa', agent_id: agent.agentId });
  index.state.appendEvent(f.id, { event: 'PermissionRequest', tool_name: 'Bash', input_hash: 'aaa', agent_id: agent.agentId });
  clock.t = lastStamp(f.records) + MIN;
  await index.scan();
  assert.ok(lastStamp(f.records) > prompted, 'the parent wrote after the prompt opened');
  assert.deepEqual(pick(rowOf(index, f.id).status), ['needs_you', 'permission', 'observed']);
  // The subagent's own call returns: now it is answered.
  const sub = path.join(t.root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', `agent-${agent.agentId}.jsonl`);
  const a = fake({ id: f.id, agentId: agent.agentId, start: clock.t });
  const r = a.base('user'); r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'pushed' }] };
  append(sub, [r]);
  clock.t += 10_000;
  await index.scan();
  assert.notEqual(rowOf(index, f.id).status.reason, 'permission');
});

// ── The fields this round started to read are as untrusted as the rest ─────────────────────────
test('odd values in the newly read fields are digested like any other', () => {
  const HOSTILE = '{"toString":1,"valueOf":2,"__proto__":{"length":3},"constructor":null,"length":-1,"kind":{"toString":0},"origin":7,"map":8}';
  const ODD = ['null', 'true', '0', '-1', '1e400', '""', '"x"', '"__proto__"', '"trigger_fire"', '"async_launched"', '[]', '{}', '[null]', '[[]]', `[${HOSTILE},null,3,"s"]`, HOSTILE, JSON.stringify('x'.repeat(100_000)), `${'['.repeat(3000)}${']'.repeat(3000)}`];
  const TEMPLATES = [
    (v) => `{"type":"user","message":{"content":"<task-notification><task-id>t1</task-id><status>completed</status></task-notification>"},"origin":{"kind":"task-notification"},"turnOrigin":${v},"turnPosition":${v}}`,
    (v) => `{"type":"user","message":{"content":${v}},"origin":{"kind":${v}},"turnOrigin":"peer","isMeta":${v}}`,
    (v) => `{"type":"user","message":{"content":"x"},"origin":${v},"turnOrigin":${v},"queueTranscriptOnly":${v}}`,
    (v) => `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"known","content":"ok"}]},"toolUseResult":{"status":"async_launched","taskId":${v},"taskType":${v},"runId":${v},"workflowName":${v},"agentId":${v}}}`,
    (v) => `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"known","content":"ok"}]},"toolUseResult":{"status":${v},"taskId":"t1","notifications":${v}}}`,
    (v) => `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"known","content":"ok"}]},"toolUseResult":{"notifications":[${v},{"origin":${v}},{"origin":"trigger_fire"}]}}`,
    (v) => `{"type":"attachment","attachment":{"type":"queued_command","prompt":${v},"origin":${v},"commandMode":${v}}}`,
    (v) => `{"type":"attachment","attachment":{"type":"queued_command","prompt":"<task-notification><task-id>t1</task-id><status>completed</status></task-notification>","origin":{"kind":${v}}}}`,
    (v) => `{"type":"assistant","message":{"id":"m","model":${v},"stop_reason":"end_turn","content":[{"type":"text","text":"done"}],"usage":${v}},"isApiErrorMessage":${v}}`,
  ];
  const s = load(fake().prompt('go'));
  let line = 10;
  for (const [t, template] of TEMPLATES.entries()) {
    for (const [i, v] of ODD.entries()) {
      const tool = ['Workflow', 'Agent', 'ReadNotifications', 'Edit'][(t + i) % 4];
      for (const text of [JSON.stringify({ type: 'assistant', timestamp: new Date(T0 + line * 1000).toISOString(), message: { id: `k${line}`, content: [{ type: 'tool_use', id: 'known', name: tool, input: { file_path: `${P}a.js` } }] } }), template(v)]) {
        let rec;
        assert.doesNotThrow(() => { rec = normalize(JSON.parse(text), line); }, `normalize: template ${t}, value ${i}`);
        assert.equal(typeof rec.kind, 'string');
        ingestLine(s, text, line);
        line += 1;
      }
    }
  }
  assert.equal(s.errors, 0, s.firstError ?? '');
  assert.ok(s.background.every((b) => typeof b.taskId === 'string' && b.taskId.length <= 64 && (b.runId === null || typeof b.runId === 'string') && typeof b.label === 'string'));
  assert.ok(s.events.filter((ev) => ev.k === 'W').every((ev) => ['ci_review', 'monitor', 'restart', 'task_done', 'peer', 'schedule', 'other'].includes(ev.wake)));
  assert.doesNotThrow(() => JSON.stringify([buildStory(s), inferStatus(s, { now: T0 }), evidenceFor(s), contextInfo(s), s.background]));
  assert.ok(Number.isFinite(s.usage.context) && s.counts.edits >= 0 && [...s.files.values()].every((f) => f.edits >= 0 && f.writes >= 0 && f.added >= 0 && f.removed >= 0));
});
