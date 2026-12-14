// Background work as the session's records, its run records and journals show it (D37, §3.4): what runs, what
// ended — observed — and what nobody can tell any more.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, growth, load, tmpDir, T0 } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { agentAtWork, agentCounts, jobCounts, jobsOf, lives, observedBasis } from '../../src/core/jobs.js';
import { foldJournal, journalView, newJournal, parseRecord } from '../../src/store/jobs.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { liveOf } from '../../src/core/feed.js';
import { liteOf } from '../../src/core/flow.js';
import { viewOf } from '../../src/cli/lines.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const pick = (st) => [st.state, st.reason, st.basis];

function tree(sessions) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  return { root, home: tmpDir('centaur-home-') };
}
async function indexOf({ root, home }, now, extra = {}) {
  const state = new State(home, () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true, ...extra });
  await index.scan();
  return index;
}

// ── shells ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test('a background shell whose notice says it failed with exit code 1 is failed, exit 1 — and its command row says so', () => {
  const f = fake().prompt('테스트를 백그라운드로 돌려줘').background('npm test', { desc: '테스트', taskId: 'b1test001' }).end('돌리는 중입니다.');
  const launched = load(f);
  assert.deepEqual(launched.commands.map((c) => [c.background, c.ok, c.exit]), [[true, null, null]], 'the launch proves nothing about the command');
  f.tick(MIN).shellDone('b1test001', { exit: 1 });
  const s = load(f);
  const jobs = jobsOf({ session: s, now: f.clock, alive: true });
  assert.deepEqual(jobs.shells.map((x) => [x.taskId, x.status, x.exit, x.basis, x.desc, x.outputPath.endsWith('/tasks/b1test001.output')]), [['b1test001', 'failed', 1, 'notice', '테스트', true]]);
  assert.deepEqual(s.commands.map((c) => [c.background, c.ok, c.exit, c.ms > MIN - 5000]), [[true, false, 1, true]]);
  assert.deepEqual(jobs.counts, { running: 0, failed: 1, unknown: 0 });
  // A background run proves nothing for the evidence, whatever its notice says (evidence.js counts only foreground checks).
  assert.equal(observedBasis(jobs.shells[0].basis), true);
});

test('a shell that has not reported back runs while the process that launched it lives, and is unknown otherwise', () => {
  const f = fake().prompt('서버 띄워줘').background('npm run dev', { desc: 'dev server', taskId: 'b2server1' }).end('띄웠습니다.');
  const s = load(f);
  const launchedAt = s.shells[0].startTs;
  const status = (live) => jobsOf({ session: s, now: f.clock + HOUR, ...live }).shells[0].status;
  assert.equal(status({ alive: true }), 'running');
  assert.equal(status({ alive: false }), 'unknown', 'no live process to vouch for it');
  assert.equal(status({ alive: true, liveSince: launchedAt + 1000 }), 'unknown', 'launched by an earlier process of the session');
  assert.equal(status({ alive: true, liveSince: launchedAt - 1000 }), 'running');
  // Stopped by the session itself: observed, whatever the process does.
  f.stopTask('b2server1', 'local_bash', 'npm run dev');
  const stopped = jobsOf({ session: load(f), now: f.clock, alive: true }).shells[0];
  assert.deepEqual([stopped.status, stopped.basis, stopped.by], ['stopped', 'notice', 'stop']);
});

test('a background command stopped at its time limit, and one that "completed" with exit 1 (grep found nothing), read as they were written', () => {
  const f = fake().prompt('go')
    .background('until test -f done; do sleep 5; done', { desc: '기다리기', taskId: 'b3wait001' })
    .background('grep -r TODO src', { desc: 'TODO 찾기', taskId: 'b3grep001' }).end('기다립니다.');
  f.shellDone('b3wait001', { limit: true }).notify('b3grep001', { status: 'completed', summary: 'Background command "TODO 찾기" completed (exit code 1: No matches found)' });
  const jobs = jobsOf({ session: load(f), now: f.clock, alive: true });
  assert.deepEqual(jobs.shells.map((x) => [x.taskId, x.status, x.exit]), [['b3wait001', 'stopped', null], ['b3grep001', 'completed', 1]]);
  assert.deepEqual(jobs.counts, { running: 0, failed: 0, unknown: 0 });
});

// ── monitors ────────────────────────────────────────────────────────────────────────────────────────────────────────
test('a monitor counts each event once — queued, then delivered — and ends with its stream or when it expires', () => {
  const f = fake().prompt('CI 지켜봐줘').monitor('CI jobs', { taskId: 'bmon00001', timeoutMs: 30 * MIN }).end('지켜보는 중입니다.');
  f.monitorEvent('bmon00001', 'check (ubuntu, 20) ok', { desc: 'CI jobs' }).monitorEvent('bmon00001', 'check (ubuntu, 20) ok', { desc: 'CI jobs', delivered: false });
  const s = load(f);
  const running = jobsOf({ session: s, now: f.clock, alive: true }).monitors[0];
  assert.deepEqual([running.status, running.events, running.lastEvent], ['running', 2, 'check (ubuntu, 20) ok'], 'the same text twice is two events; its delivered copy is not a third');
  const expired = jobsOf({ session: s, now: f.clock + HOUR, alive: true }).monitors[0];
  assert.deepEqual([expired.status, expired.basis, expired.endTs === expired.expiresAt], ['completed', 'inferred', true]);
  f.monitorEvent('bmon00001', 'e2e (windows): complete', { desc: 'CI jobs', end: true });
  const ended = jobsOf({ session: load(f), now: f.clock, alive: true }).monitors[0];
  assert.deepEqual([ended.status, ended.basis, ended.events], ['completed', 'notice', 3]);
});

test('a monitor whose events pile up in the queue while the session is busy, then arrive together, counts each event once', () => {
  for (const n of [17, 30, 200]) {
    const f = fake().prompt('CI 지켜봐줘').monitor('CI jobs', { taskId: 'bmon00002', timeoutMs: 30 * MIN }).end('지켜보는 중입니다.');
    const from = f.records.length;
    for (let i = 0; i < n; i += 1) f.monitorEvent('bmon00002', `job ${i} finished`, { desc: 'CI jobs', delivered: false });
    const queued = f.records.slice(from).filter((r) => r.type === 'queue-operation');
    for (const q of queued) f.records.push({ type: 'attachment', attachment: { type: 'queued_command', prompt: q.content, commandMode: 'task-notification', origin: { kind: 'task-notification' } }, timestamp: new Date(f.clock).toISOString(), uuid: `u-deliver-${f.records.length}`, sessionId: f.id, cwd: f.cwd });
    const m = jobsOf({ session: load(f), now: f.clock, alive: true }).monitors[0];
    assert.deepEqual([m.events, m.lastEvent], [n, `job ${n - 1} finished`], `${n} events queued, then delivered`);
  }
});

// ── runs ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const sixAgents = (done = true) => [
  { label: 'explore:data', phase: 'Explore', build: (a) => a.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }), done },
  { label: 'explore:ux', phase: 'Explore', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }), done },
  { label: 'explore:gaps', phase: 'Explore', build: (a) => a.tool('Grep', { pattern: 'z' }, { text: 'y' }), done },
  { label: 'design:cockpit', phase: 'Design', build: (a) => a.tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'x' }), done: false },
];

test('journal records give the agents their states, phase by phase, while the run runs', () => {
  const f = fake().prompt('설계해줘').workflow({ name: 'phase2', agents: sixAgents() }).end('띄웠습니다.');
  const run = f.workflows[0];
  const journal = newJournal();
  for (const r of run.journal) foldJournal(journal, r);
  const jobs = jobsOf({ session: load(f), runs: [{ runId: run.runId, record: null, journal: journalView(journal), journalMtime: null }], now: f.clock, alive: true });
  assert.deepEqual(jobs.runs.map((r) => [r.runId, r.label, r.status, r.basis]), [[run.runId, 'phase2', 'running', 'inferred']]);
  assert.deepEqual(jobs.runs[0].phases.map((p) => [p.title, p.agents.map((a) => [a.label, a.state])]), [
    ['Explore', [['explore:data', 'done'], ['explore:ux', 'done'], ['explore:gaps', 'done']]],
    ['Design', [['design:cockpit', 'running']]],
  ]);
  // A failed agent in the journal (named in 2.1.332) reads failed.
  foldJournal(journal, { type: 'failed', agentId: run.agents[3].agentId });
  const failed = jobsOf({ session: load(f), runs: [{ runId: run.runId, record: null, journal: journalView(journal) }], now: f.clock, alive: true });
  assert.equal(failed.runs[0].phases[1].agents[0].state, 'failed');
});

test('a run whose record says killed is closed, observed, and keeps no session "working · background"; agents queued and never started read queued', async () => {
  const f = fake().prompt('설계해줘').workflow({ name: 'phase2', agents: sixAgents(false).slice(0, 2), queued: [{ label: 'judge:a', phase: 'Judge' }, { label: 'judge:b', phase: 'Judge' }], record: 'killed' })
    .end('띄웠습니다.').live('idle');
  const t = tree([f]);
  const index = await indexOf(t, f.clock + 10 * MIN);
  const d = await index.detail(f.id);
  const run = d.jobs.runs[0];
  assert.deepEqual([run.status, run.basis, run.totals.agents], ['killed', 'record', 4]);
  assert.deepEqual(run.phases.map((p) => [p.title, p.agents.map((a) => a.state)]), [['Explore', ['killed', 'killed']], ['Judge', ['queued', 'queued']]]);
  assert.deepEqual(pick(d.status), ['your_turn', 'turn_done', 'observed'], 'a dead run does not keep the session working');
  assert.deepEqual([d.background.map((b) => [b.status, b.basis]), index.overview().sessions[0].jobs], [[['killed', 'record']], { running: 0, failed: 0, unknown: 0 }]);
  // Without the record the same run, launched by the live process, would be running — this is what the record changes.
  fs.rmSync(path.join(t.root, 'projects', encodeCwd(f.cwd), f.id, 'workflows'), { recursive: true });
  const without = await (await indexOf(t, f.clock + 10 * MIN)).detail(f.id);
  assert.deepEqual([without.jobs.runs[0].status, without.jobs.runs[0].basis, pick(without.status)], ['running', 'inferred', ['working', 'background', 'inferred']]);
});

test('a run a container restart names is lost — observed, by the restart\'s notice — even while the process lives, and counts as neither running nor unknown (LS-4)', async () => {
  const f = fake().prompt('최종 검증 돌려줘').workflow({ name: 'final-check', lost: true }).end('띄웠습니다.');
  f.tick(20 * MIN).restart([{ desc: 'final-check', taskId: f.workflows[0].taskId }]).prompt('?').end('재시작으로 작업이 사라졌습니다.').live('idle');
  const s = load(f);
  assert.equal(typeof s.restart?.l, 'number');
  const jobs = jobsOf({ session: s, now: f.clock, alive: true });
  assert.deepEqual(jobs.runs.map((r) => [r.status, r.basis, r.lostInRestart]), [['lost', 'restart', false]]);
  assert.equal(observedBasis(jobs.runs[0].basis), true, 'the restart says so: its reminder names the task (GROUND-TRUTH §2)');
  assert.deepEqual(jobs.counts, { running: 0, failed: 0, unknown: 0 });
  const index = await indexOf(tree([f]), f.clock + MIN);
  assert.deepEqual(pick(index.overview().sessions[0].status), ['your_turn', 'turn_done', 'observed']);
  assert.deepEqual(index.overview().sessions[0].jobs, { running: 0, failed: 0, unknown: 0 });
  // Launched after the restart, the same run is running.
  const g = fake().prompt('go').restart([]).workflow({ name: 'again', lost: true }).end('띄웠습니다.');
  assert.equal(jobsOf({ session: load(g), now: g.clock, alive: true }).runs[0].status, 'running');
  // A restart that names nothing: what was launched before it is not known to run, and nothing says it was lost.
  const h = fake().prompt('go').workflow({ name: 'quiet', lost: true }).end('띄웠습니다.');
  h.tick(MIN).restart([]).live('idle');
  assert.deepEqual(jobsOf({ session: load(h), now: h.clock, alive: true }).runs.map((r) => [r.status, r.basis, r.lostInRestart]), [['unknown', 'inferred', true]]);
});

test('a background shell and a monitor a restart names are lost too; the lite detail lists neither among the open work (LS-4)', () => {
  const f = fake().prompt('서버 띄우고 로그 봐줘').background('npm run dev', { desc: 'dev server', taskId: 'bdev00031' }).monitor('watch log', { taskId: 'bmon00031' })
    .background('npm run worker', { desc: 'worker', taskId: 'bwrk00031' }).end('띄웠습니다.');
  f.tick(MIN).restart([{ desc: 'dev server', taskId: 'bdev00031' }, { desc: 'watch log', taskId: 'bmon00031' }]).live('idle');
  const jobs = jobsOf({ session: load(f), now: f.clock, alive: true });
  assert.deepEqual(jobs.shells.map((x) => [x.taskId, x.status, x.basis]), [['bdev00031', 'lost', 'restart'], ['bwrk00031', 'unknown', 'inferred']]);
  assert.deepEqual(jobs.monitors.map((x) => [x.taskId, x.status, x.basis]), [['bmon00031', 'lost', 'restart']]);
  assert.deepEqual(jobs.counts, { running: 0, failed: 0, unknown: 1 }, 'the one the restart did not name is the only one nobody can tell');
  assert.deepEqual(jobCounts({ runs: [{ status: 'lost' }], shells: [{ status: 'lost' }], monitors: [{ status: 'lost' }] }), { running: 0, failed: 0, unknown: 0 });
  const lite = liteOf({ story: { turns: [] }, jobs });
  assert.deepEqual([lite.jobs.shells.map((x) => x.taskId), lite.jobs.monitors.map((x) => x.taskId)], [['bwrk00031'], []]);
});

test('a lost run ends when the restart that named it came: the time the session keeps for its task, else the latest restart\'s (LS-4)', () => {
  const f = fake().prompt('go').workflow({ name: 'a', lost: true }).background('npm run dev', { desc: 'dev', taskId: 'bdev00176' })
    .monitor('watch log', { taskId: 'bmon00176' }).end('ok');
  const [a] = f.workflows;
  f.tick(MIN).restart([{ desc: 'a', taskId: a.taskId }, { desc: 'dev', taskId: 'bdev00176' }, { desc: 'watch log', taskId: 'bmon00176' }]).live('idle');
  const s = load(f);
  const ends = (session) => {
    const jobs = jobsOf({ session, now: f.clock, alive: true });
    return [...jobs.runs, ...jobs.shells, ...jobs.monitors].map((r) => [r.status, r.endTs]);
  };
  // The session model keeps, for each id a restart named, the time of the restart that named it.
  assert.equal(s.restartLost instanceof Map, true);
  assert.deepEqual(ends(s), [['lost', s.restart.t], ['lost', s.restart.t], ['lost', s.restart.t]]);
  // A model that keeps the time each task was lost says when, whatever restart came since.
  const at = s.restart.t - 30_000;
  const timed = { ...s, restartLost: new Map([[a.taskId, { l: s.restart.l, t: at }], ['bdev00176', at], ['bmon00176', at]]) };
  assert.deepEqual(ends(timed), [['lost', at], ['lost', at], ['lost', at]]);
});

test('a task an earlier restart named was lost when that restart came, not at the latest restart', () => {
  const f = fake().prompt('go').workflow({ name: 'first', lost: true }).end('ok');
  f.tick(MIN).restart([{ desc: 'first', taskId: f.workflows[0].taskId }]);
  const firstRestart = f.clock;
  f.tick(10 * MIN).prompt('again').workflow({ name: 'second', lost: true }).end('ok');
  f.tick(MIN).restart([{ desc: 'second', taskId: f.workflows[1].taskId }]).live('idle');
  const s = load(f);
  const runs = jobsOf({ session: s, now: f.clock, alive: true }).runs.map((r) => [r.label, r.status, r.endTs]);
  assert.ok(runs.find(([label]) => label === 'first')[2] < firstRestart, 'the first restart, not the second');
  assert.equal(runs.find(([label]) => label === 'second')[2], s.restart.t);
});

test('a run resumed after a restart keeps its id under a new task: the launch the restart killed is lost, the resumed one runs, and the run counts once', () => {
  const f = fake().prompt('설계 워크플로 돌려줘').workflow({ name: 'phase2', lost: true }).end('띄웠습니다.');
  const first = f.workflows[0];
  f.tick(20 * MIN).restart([{ desc: 'phase2', taskId: first.taskId }]).prompt('이어서 돌려줘').workflow({ name: 'phase2', resume: first.runId, record: 'completed' }).end('이어 띄웠습니다.');
  const second = f.workflows[1];
  assert.deepEqual([second.runId, second.taskId === first.taskId], [first.runId, false], 'measured (2.1.335): resumeFromRunId keeps the run id, the task id is new');
  const s = load(f);
  const now = f.clock;
  // While the resumed launch runs its journal moves; that says nothing about the launch the restart killed.
  const moving = { runId: first.runId, record: null, journal: null, journalMtime: now - 30_000 };
  const running = jobsOf({ session: s, runs: [moving], now, alive: true });
  assert.deepEqual(running.runs.map((r) => [r.taskId, r.status, r.basis, r.lostInRestart]), [[first.taskId, 'lost', 'restart', false], [second.taskId, 'running', 'journal', false]]);
  assert.deepEqual(running.counts, { running: 1, failed: 0, unknown: 0 });
  // The record names the launch it closes (its taskId): the resumed one. The one the restart killed stays lost.
  const { record } = parseRecord(second.record);
  assert.equal(record.taskId, second.taskId);
  const done = jobsOf({ session: s, runs: [{ ...moving, record }], now, alive: true });
  assert.deepEqual(done.runs.map((r) => [r.taskId, r.status, r.basis, r.lostInRestart]), [[first.taskId, 'lost', 'restart', false], [second.taskId, 'completed', 'record', false]]);
  assert.deepEqual(done.runs.map((r) => r.recorded), [false, true], 'one launch holds the record: the page shows its totals once, as the whole record\'s');
  assert.deepEqual(running.runs.map((r) => r.recorded), [false, false]);
  // A record that names no launch of this transcript is the latest launch's.
  const unnamed = jobsOf({ session: s, runs: [{ ...moving, record: { ...record, taskId: null } }], now, alive: true });
  assert.deepEqual(unnamed.runs.map((r) => [r.status, r.basis]), [['lost', 'restart'], ['completed', 'record']]);
  // Just after a restart the killed run's journal can still look fresh: the restart says it is lost all the same.
  const g = fake().prompt('최종 검증 돌려줘').workflow({ name: 'final-check', lost: true }).end('띄웠습니다.');
  g.tick(MIN).restart([{ desc: 'final-check', taskId: g.workflows[0].taskId }]).live('idle');
  const fresh = jobsOf({ session: load(g), runs: [{ runId: g.workflows[0].runId, record: null, journal: null, journalMtime: g.clock - 30_000 }], now: g.clock, alive: true });
  assert.deepEqual(fresh.runs.map((r) => [r.status, r.basis, r.lostInRestart]), [['lost', 'restart', false]]);
});

// ── subagents at work: what makes a session work in the background is what its counts count (D-L3) ─────────────────
test('a subagent is at work while it runs; a background one also while it is quiet but still open and not lost', () => {
  const open = () => true;
  const shut = () => false;
  const lost = () => true;
  const cases = [
    // [what the row says, what the store knows, at work]
    [{ status: 'running' }, {}, true],
    [{ status: 'quiet' }, { open }, false],
    [{ status: 'completed', background: true, hasTranscript: true }, { open }, false],
    [{ status: 'failed', background: true }, { open }, false],
    [{ status: 'running', background: true, hasTranscript: true }, { open: shut }, true],
    [{ status: 'running', background: true, hasTranscript: false }, { open }, true],
    [{ status: 'running', background: true, hasTranscript: false }, { open: shut }, false],
    [{ status: 'quiet', background: true, hasTranscript: true }, { open }, true],
    [{ status: 'quiet', background: true, hasTranscript: true }, { open: shut }, false],
    [{ status: 'quiet', background: true, hasTranscript: true }, { open, lost }, false],
    [{ status: 'quiet', background: true, hasTranscript: true }, {}, false],
    [null, { open }, false],
  ];
  for (const [row, ctx, want] of cases) assert.equal(agentAtWork(row, ctx), want, JSON.stringify([row, Object.keys(ctx)]));
});

test('the counts count a subagent by what the store found of it (atWork), and by its status where the store said nothing', () => {
  const rows = [
    { status: 'quiet', background: true, atWork: true },
    { status: 'quiet', background: true, atWork: true },
    { status: 'running', background: true, atWork: false },
    { status: 'running' },
    { status: 'quiet' },
    { status: 'failed', endTs: T0 + MIN },
  ];
  assert.deepEqual(agentCounts(rows, { since: T0 }), { total: 6, running: 3, failed: 1 });
});

test('a session kept working by a background subagent gone quiet counts it running; once its process is gone, neither', async () => {
  const quiet = () => fake().prompt('뒤에서 정리해').agent({ type: 'general-purpose', description: 'tidy up', background: true, build: (sub) => sub.say('정리를 시작합니다.') }).end('맡겼습니다.');
  const rowOf = async (f, extra = {}) => {
    const index = await indexOf(tree([f]), f.clock + 5 * MIN, extra);
    const row = index.overview().sessions.find((r) => r.id === f.id);
    const d = await index.detail(f.id);
    // The detail's rows are the ones the row counted: the live line (watch, the cockpit's row C) and the page count them alike.
    return { status: pick(row.status), agents: row.agents, rows: d.agents.map((a) => a.status), live: liveOf(viewOf(d)).agents.running, page: liteOf(d).agents.running };
  };
  assert.deepEqual(await rowOf(quiet().live('idle')), { status: ['working', 'background', 'inferred'], agents: { total: 1, running: 1, failed: 0 }, rows: ['quiet'], live: 1, page: 1 });
  assert.deepEqual(await rowOf(quiet().live('idle'), { isAlive: () => false }), { status: ['your_turn', 'turn_done', 'observed'], agents: { total: 1, running: 0, failed: 0 }, rows: ['quiet'], live: 0, page: 0 });
});

test('a background subagent with no transcript here is shown running only while it counts as running: once its process is gone, it is unknown everywhere (W3 fix round 2, item D-5)', async () => {
  const { setLang, getLang, t } = await import('../../web/js/i18n.js');
  const { createJobs } = await import('../../src/cli/cockpit/overlays/agents.js');
  const f = fake().prompt('뒤에서 정리해').agent({ type: 'general-purpose', description: 'tidy up', background: true, build: (sub) => sub.say('정리를 시작합니다.') }).end('맡겼습니다.').live('idle');
  const at = tree([f]);
  // The launch is in the session's transcript; the subagent's own file is not here (another machine's, or not yet written).
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)]));
  const theirs = walk(at.root).filter((p) => path.basename(p).startsWith('agent-'));
  assert.ok(theirs.length > 0, 'the fake wrote the subagent its own transcript');
  for (const p of theirs) fs.rmSync(p);
  const now = f.clock + 5 * MIN;
  const was = getLang();
  try {
    for (const alive of [true, false]) {
      const index = await indexOf({ root: at.root, home: tmpDir('centaur-home-') }, now, { isAlive: () => alive });
      const row = index.overview().sessions.find((r) => r.id === f.id);
      const d = await index.detail(f.id);
      assert.deepEqual(d.agents.map((a) => [a.background, a.hasTranscript]), [[true, false]]);
      const running = alive ? 1 : 0;
      // The row, the live line and the page count it; the jobs tab's rows (the agents route carries d.agents) and the g window show it.
      assert.deepEqual([row.agents.running, liveOf(viewOf(d)).agents.running, liteOf(d).agents.running], [running, running, running], `alive ${alive}`);
      assert.deepEqual(d.agents.map((a) => a.status), [alive ? 'running' : 'unknown'], `alive ${alive}: the row's status says what the counts count`);
      for (const lang of ['ko', 'en']) {
        setLang(lang);
        let loading = null;
        const g = createJobs({ focus: () => f.id, port: { detail: (sid) => index.detail(sid) }, now: () => now, label: () => 'tidy', track: (p) => { loading = p; } });
        await loading;
        const rows = g.render({ cols: 200, rows: 40 }).map((r) => (Array.isArray(r) ? r : [r]).map((p) => (Array.isArray(p) ? p[1] : String(p))).join(''));
        const line = rows.find((l) => l.includes('tidy up')) ?? '';
        assert.equal(line.includes(t('job.agent.running')), alive, `${lang} alive ${alive}: ${line}`);
        assert.equal(line.includes(t('job.status.unknown')), !alive, `${lang} alive ${alive}: ${line}`);
        // The jobs tab words a row's status as agent.<status>.
        assert.notEqual(t(`agent.${d.agents[0].status}`), `agent.${d.agents[0].status}`, `${lang}: the jobs tab has a word for ${d.agents[0].status}`);
      }
    }
  } finally { setLang(was); }
});

test('the g window\'s clock: work under a second old reads 방금 / just now — never "1초 미만째" / "for <1s" — and older work how long it has run', async () => {
  const { setLang, getLang, t } = await import('../../web/js/i18n.js');
  const { createJobs } = await import('../../src/cli/cockpit/overlays/agents.js');
  const now = T0 + HOUR;
  // A plain subagent, a run with its agent, and a background shell, all running since `now - age`.
  const detailAt = (age) => ({
    agents: [{ type: 'general-purpose', description: 'tidy up', status: 'running', startTs: now - age }],
    jobs: {
      runs: [{ runId: 'r1', label: 'final-check', status: 'running', basis: 'record', startTs: now - age, phases: [{ title: 'check', agents: [{ agentId: 'a1', label: 'checker', state: 'running', startTs: now - age }] }] }],
      shells: [{ desc: 'dev server', cmd: 'npm run dev', status: 'running', basis: 'inferred', startTs: now - age }],
      monitors: [],
    },
  });
  const linesOf = async (age) => {
    let loading = null;
    const g = createJobs({ focus: () => 'sid', port: { detail: async () => detailAt(age) }, now: () => now, label: () => 'tidy', track: (p) => { loading = p; } });
    await loading;
    const rows = g.render({ cols: 200, rows: 40 }).map((r) => (Array.isArray(r) ? r : [r]).map((p) => (Array.isArray(p) ? p[1] : String(p))).join(''));
    return ['tidy up', 'final-check', 'checker', 'dev server'].map((name) => rows.find((l) => l.includes(name)) ?? `(no row for ${name})`);
  };
  const was = getLang();
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const age of [0, 400]) {
        for (const line of await linesOf(age)) {
          assert.ok(line.endsWith(` · ${t('deck.justNow')}`), `${lang} ${age} ms: ${line}`);
          assert.ok(!line.includes(t('t.lt1s')), `${lang} ${age} ms: ${line}`);
        }
      }
      for (const line of await linesOf(5_000)) assert.ok(line.endsWith(` · ${t('deck.since', { t: t('t.s', { n: 5 }) })}`), `${lang} 5 s: ${line}`);
    }
  } finally { setLang(was); }
});

// ── what is not a notice: words a human or another agent writes about one (I9) ────────────────────────────────────
// A restart is read only from what Claude Code itself writes as one: its harness reminder, or a task notification with
// the task-notification origin. The prompt queue says nobody's origin — a human's mid-turn message goes there too
// (measured on the lead transcript: "?" and Korean prompts were enqueued as text) — so it never tells a restart, and
// tells a task's end only when the whole entry is a notice. A subagent's hand-back (peer) is never a notice.
const RESTART_QUOTE = '<task-notification>\n<status>stopped</status>\n<summary>The container running this session was restarted before background work reported back: "final-check" (task w0001aaaa). That work is lost — no result or further notification will arrive for it.</summary>\n</task-notification>';
const steer = (f, text) => {
  f.records.push({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(f.clock).toISOString(), sessionId: f.id, content: text });
  f.records.push({ type: 'attachment', attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' } }, timestamp: new Date(f.clock + 10).toISOString(), uuid: `u-steer-${f.records.length}`, sessionId: f.id, cwd: f.cwd });
  return f.tick(1000);
};
async function workingAfter(f) {
  const index = await indexOf(tree([f]), f.clock + 2 * MIN);
  const d = await index.detail(f.id);
  return { status: pick(d.status), runs: d.jobs.runs.map((r) => [r.status, r.basis, r.lostInRestart]), shells: d.jobs.shells.map((x) => [x.status, x.basis]), restartAt: d.jobs.restartAt };
}

test('a human\'s mid-turn message that quotes a restart notice restarts nothing: the run and the shell still run', async () => {
  const f = fake().prompt('최종 검증 워크플로 돌려줘').workflow({ name: 'final-check', lost: true }).background('npm run dev', { desc: 'dev server', taskId: 'bdev00001' });
  steer(f.tick(MIN), `어제 이런 알림이 왔는데 무슨 뜻이야? ${RESTART_QUOTE}`);
  steer(f, RESTART_QUOTE);                                    // the same, pasted as the whole message
  f.end('설명하자면 …').live('idle');
  assert.deepEqual(await workingAfter(f), { status: ['working', 'background', 'inferred'], runs: [['running', 'inferred', false]], shells: [['running', 'inferred']], restartAt: null });
});

test('a subagent\'s hand-back that quotes a restart notice, or any notice, closes nothing', async () => {
  const quoted = (notice) => `<agent-message from="a0001peer">\n[Subagent hand-back] Report: GROUND-TRUTH §2 — a restart is told as ${notice} with no task id.\n</agent-message>`;
  const f = fake().prompt('워크플로 돌리고 조사 에이전트 결과 기다려').workflow({ name: 'final-check', lost: true }).background('npm run dev', { desc: 'dev server', taskId: 'bdev00002' }).end('띄웠습니다.');
  f.tick(MIN).wake('peer', { text: quoted(RESTART_QUOTE) }).end('보고를 받았습니다.');
  f.tick(MIN).wake('peer', { text: RESTART_QUOTE }).end('보고를 받았습니다.');
  f.tick(MIN).wake('peer', { text: '<task-notification>\n<task-id>bdev00002</task-id>\n<status>completed</status>\n<summary>Background command "dev server" completed (exit code 0)</summary>\n</task-notification>' }).end('보고를 받았습니다.').live('idle');
  assert.deepEqual(await workingAfter(f), { status: ['working', 'background', 'inferred'], runs: [['running', 'inferred', false]], shells: [['running', 'inferred']], restartAt: null });
});

test('a notice quoted inside a human\'s message does not close the task it names; the notice Claude Code queues does', () => {
  const f = fake().prompt('서버 띄워줘').background('npm run dev', { desc: 'dev server', taskId: 'bdev00003' }).end('띄웠습니다.');
  steer(f, '이거 끝난 거야? <task-notification>\n<task-id>bdev00003</task-id>\n<status>failed</status>\n<summary>Background command "dev server" failed with exit code 1</summary>\n</task-notification>');
  assert.deepEqual(jobsOf({ session: load(f), now: f.clock, alive: true }).shells.map((x) => [x.status, x.exit]), [['running', null]]);
  f.shellDone('bdev00003', { exit: 1 });
  assert.deepEqual(jobsOf({ session: load(f), now: f.clock, alive: true }).shells.map((x) => [x.status, x.exit]), [['failed', 1]]);
});

test('a container restart Claude Code writes is read: its harness reminder, and its notice delivered with the task-notification origin', () => {
  const lost = (o) => {
    const f = fake().prompt('go').workflow({ name: 'final-check', lost: true }).end('띄웠습니다.').tick(MIN);
    f.restart([{ desc: 'final-check', taskId: f.workflows[0].taskId }], o);
    return jobsOf({ session: load(f), now: f.clock, alive: true }).runs.map((r) => [r.status, r.basis]);
  };
  assert.deepEqual(lost(), [['lost', 'restart']], 'the queue copy and the reminder (measured: every restart)');
  assert.deepEqual(lost({ reminder: false, delivered: true }), [['lost', 'restart']], 'the notice, delivered as a turn of its own');
  assert.deepEqual(lost({ reminder: false }), [['running', 'inferred']], 'the queue copy alone names no origin: it is not read as a restart');
});

// Measured (2.1.334, the lead transcript): the queue entry and the reminder tell a restart at once; its notice is delivered
// when the session is next free — there 4.5 minutes later, after the session had relaunched the lost runs, which then ran
// for another hour. The late copy tells the same restart again: the work launched before it is not lost.
test('a restart notice delivered after the session relaunched its work does not make that work lost', async () => {
  const f = fake().prompt('최종 검증 돌려줘').workflow({ name: 'final-check', lost: true }).end('띄웠습니다.');
  const first = f.workflows[0];
  const lostOnce = [{ desc: 'final-check', taskId: first.taskId }];
  f.tick(20 * MIN).restart(lostOnce).prompt('?').workflow({ name: 'final-check', lost: true }).end('다시 띄웠습니다.');
  const second = f.workflows[1];
  f.tick(4 * MIN).restartDelivered(lostOnce).end('이미 다시 띄웠습니다.');
  const s = load(f);
  const moving = { runId: second.runId, record: null, journal: null, journalMtime: f.clock - 30_000 };
  const jobs = jobsOf({ session: s, runs: [moving], now: f.clock, alive: true });
  assert.deepEqual(jobs.runs.map((r) => [r.taskId, r.status, r.basis, r.lostInRestart]), [[first.taskId, 'lost', 'restart', false], [second.taskId, 'running', 'journal', false]]);
  assert.deepEqual(jobs.counts, { running: 1, failed: 0, unknown: 0 });
  f.live('idle');
  assert.deepEqual(await workingAfter(f), { status: ['working', 'background', 'inferred'], runs: [['lost', 'restart', false], ['running', 'inferred', false]], shells: [], restartAt: s.restart.t });
  // A second restart, then the first one's notice arriving late: the line stays at the second, the latest told.
  const g = fake().prompt('go').workflow({ name: 'a', lost: true }).end('ok');
  const [a] = g.workflows;
  g.tick(MIN).restart([{ desc: 'a', taskId: a.taskId }]).prompt('again').workflow({ name: 'b', lost: true }).end('ok');
  const [, b] = g.workflows;
  g.tick(MIN).restart([{ desc: 'b', taskId: b.taskId }]).prompt('again').workflow({ name: 'c', lost: true }).end('ok');
  g.tick(MIN).restartDelivered([{ desc: 'a', taskId: a.taskId }]).end('ok');
  assert.deepEqual(jobsOf({ session: load(g), now: g.clock, alive: true }).runs.map((r) => [r.status, r.basis]), [['lost', 'restart'], ['lost', 'restart'], ['running', 'inferred']]);
});

test('a run stopped with TaskStop is killed by the session (observed) — before any record says so', () => {
  const f = fake().prompt('go').workflow({ name: 'long' }).end('띄웠습니다.');
  f.prompt('그만 멈춰').stopTask(f.workflows[0].taskId, 'local_workflow', 'long').end('멈췄습니다.');
  const jobs = jobsOf({ session: load(f), now: f.clock, alive: true });
  assert.deepEqual(jobs.runs.map((r) => [r.status, r.basis]), [['killed', 'notice']]);
});

test('a run with files on disk that this transcript never launched is listed by its id, its status from its record', () => {
  const runs = [{ runId: 'wf_00000000-0ff', record: { status: 'completed', name: 'older', startTs: T0, ms: 5 * MIN, phases: [{ title: 'Find' }], agents: [{ agentId: 'a1', label: 'find:x', phase: 'Find', state: 'done', tokens: 1200, tools: 9 }], totals: { tokens: 1200, tools: 9, agents: 1 } }, journal: null }];
  const jobs = jobsOf({ session: load(fake().prompt('go').end('ok')), runs, now: T0 + HOUR });
  assert.deepEqual(jobs.runs.map((r) => [r.runId, r.label, r.status, r.basis, r.endTs - r.startTs, r.totals.tools]), [['wf_00000000-0ff', 'older', 'completed', 'record', 5 * MIN, 9]]);
});

test('liveness: alive, after the last restart, and not older than the live process', () => {
  const restart = { l: 10, t: T0 + HOUR };
  assert.equal(lives({ line: 12, startTs: T0 + 2 * HOUR }, { alive: true, restart }), true);
  assert.equal(lives({ line: 8, startTs: T0 + 2 * HOUR }, { alive: true, restart }), false, 'the line decides where there is one, not the clock');
  assert.equal(lives({ line: null, startTs: T0 }, { alive: true, restart }), false);
  assert.equal(lives({ line: null, startTs: T0 + 2 * HOUR }, { alive: false }), false);
  assert.equal(lives({}, { alive: true }), true);
  assert.deepEqual(jobCounts({ runs: [{ status: 'running' }], shells: [{ status: 'failed' }, { status: 'unknown' }], monitors: null }), { running: 1, failed: 1, unknown: 1 });
  assert.throws(() => jobsOf({ session: {}, now: undefined }), /now/);
});

test('the demo: a long worktree session whose killed run reads killed by its record, a run its restart named lost, shells with their exit codes', async () => {
  const { writeDemo, buildDemo } = await import('../../src/demo/scenarios.js');
  const root = tmpDir('centaur-claude-');
  const now = T0 + 10 * HOUR;
  const state = new State(tmpDir('centaur-home-'), () => now);
  const desk = new Desk({ state, clock: () => now });
  const demo = writeDemo(root, desk, state, now);
  const index = new Index({ roots: [root], state, desk, now: () => now, isAlive: () => true });
  await index.scan();
  const long = demo.sessions.find((s) => s.cwd.includes('/.claude/worktrees/'));
  const d = await index.detail(long.id);
  const human = d.story.turns.filter((t) => t.human).length;
  assert.deepEqual([d.story.turns.length, d.counts.compactions, human < d.story.turns.length], [60, 4, true], 'sixty turns, four compactions, automatic turns among them');
  assert.ok(d.lastTs - d.startedAt >= 6 * HOUR - 10 * MIN, 'about six hours');
  assert.deepEqual([d.label, d.mode, d.status.state, d.status.reason], ['shop-api ⑂settlement', 'acceptEdits', 'idle', 'parked']);
  const runs = Object.fromEntries(d.jobs.runs.map((r) => [r.label, r]));
  assert.deepEqual([runs['export-review'].status, runs['export-review'].basis, runs['export-review'].phases.map((p) => [p.title, p.agents.length])], ['completed', 'record', [['Review', 3], ['Fix', 3]]]);
  assert.deepEqual([runs['load-review'].status, runs['load-review'].basis, runs['load-review'].phases.flatMap((p) => p.agents.map((a) => a.state))], ['killed', 'record', ['killed', 'killed', 'queued', 'queued']]);
  assert.deepEqual([runs['nightly-audit'].status, runs['nightly-audit'].basis], ['lost', 'restart']);
  const shells = d.jobs.shells;
  assert.ok(shells.some((x) => x.status === 'completed' && x.exit === 0) && shells.some((x) => x.status === 'failed' && x.exit === 144), JSON.stringify(shells.map((x) => [x.status, x.exit])));
  for (const x of shells) assert.ok(fs.existsSync(x.outputPath), `${x.taskId}: its output file is where the session says`);
  assert.deepEqual(d.jobs.monitors.map((m) => [m.status, m.basis, m.events]), [['completed', 'notice', 3]]);
  assert.ok(d.story.turns.some((t) => t.prompt?.split('\n').length === 3), 'a three-line prompt');
  assert.ok(d.commands.some((c) => c.masked && c.category === 'test'), 'a masked check');
  assert.ok(d.story.turns.flatMap((t) => t.phases).flatMap((p) => p.steps).flatMap((s) => s.items).some((it) => it.name === 'ExitPlanMode' && it.detail.length >= 3000), 'a plan of 3,000 characters, kept whole');
  assert.equal(load({ id: long.id, records: long.records }).events.filter((ev) => ev.k === 'D').length, 1, 'a Stop-hook directive');
  assert.equal(d.hooked, false, 'no hook telemetry');
  // Its killed run keeps nobody working; the needs-you question offers its options.
  assert.equal(index.overview().sessions.find((r) => r.id === long.id).jobs.running, 0);
  const asking = (await index.detail(buildDemo(now).sessions[0].id)).story.turns.at(-1).phases.flatMap((p) => p.steps).flatMap((s) => s.items).find((it) => it.name === 'AskUserQuestion');
  assert.match(asking.detail, /1\. 원장 기준 재계산 — /);
});

test('every status a run row can carry is worded in Korean and in English where the deck words it (agent.<status>)', async () => {
  const { setLang, tOr, getLang } = await import('../../web/js/i18n.js');
  const was = getLang();
  // detail.background[].status is the jobs status of the run (src/store/index.js); deck.js words it as tOr(`agent.${status}`).
  const statuses = ['running', 'completed', 'failed', 'killed', 'lost', 'unknown'];
  try {
    setLang('ko');
    const ko = statuses.map((st) => tOr(`agent.${st}`, null));
    assert.deepEqual(ko.map((w) => typeof w === 'string' && /[가-힣]/.test(w)), statuses.map(() => true), JSON.stringify(ko));
    setLang('en');
    const en = statuses.map((st) => tOr(`agent.${st}`, null));
    assert.deepEqual(en.map((w) => typeof w === 'string' && w !== '' && !/[가-힣]/.test(w)), statuses.map(() => true), JSON.stringify(en));
  } finally { setLang(was); }
});

test('folding a journal grows linearly with its length (10,000 lines)', () => {
  const lines = (n) => {
    const out = [{ type: 'launched' }];
    for (let i = 0; i < n; i += 1) {
      const id = `a${Math.floor(i / 2) % 250}`;
      out.push(i % 2 ? { type: 'result', key: `k${i - 1}`, agentId: id, result: { ok: true, n: i } } : { type: 'started', key: `k${i}`, agentId: id, label: `agent ${i}`, phase: `P${i % 7}` });
    }
    return out.map((r) => JSON.stringify(r)).join('\n');
  };
  const fold = (text) => { const j = newJournal(); for (const line of text.split('\n')) foldJournal(j, JSON.parse(line)); return journalView(j); };
  const big = lines(10_000);
  assert.equal(fold(big).agents.length, 250, 'agents are kept by id');
  const g = growth(big, lines(2500), fold);
  assert.ok(g.ok, g.detail);
});

test('every basis a job can carry is drawn and explained on the page: a chip rule (solid for an observation) and a tooltip in both languages', async () => {
  const { ko, en } = await import('../../web/js/strings/panels.js');
  const info = await import('../../web/js/strings/info.js');
  // A notice (a task notice, or the session's own TaskStop) is explained by the shared transcript word's tooltip (jobBasisWord).
  const tipOf = (lang, table, basis) => (basis === 'notice' ? info[lang]['basis.transcript.tip'] : table[`jb.basis.${basis}.tip`]);
  const css = fs.readFileSync(new URL('../../web/css/jobs.css', import.meta.url), 'utf8');
  for (const basis of ['record', 'notice', 'restart', 'journal', 'inferred']) {
    const rule = css.match(new RegExp(`\\.job-basis\\.is-${basis}\\s*\\{([^}]*)\\}`));
    assert.ok(rule, `a chip rule for ${basis}`);
    assert.equal(/border-style:\s*solid/.test(rule[1]), observedBasis(basis), `${basis}: solid exactly when it is an observation`);
    for (const [lang, table] of [['ko', ko], ['en', en]]) assert.ok(tipOf(lang, table, basis), `${lang} tooltip for ${basis}`);
  }
});
