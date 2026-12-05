// Reading run records and journals (src/store/jobs.js), and the decision content the session model keeps: what a
// human decides on — a failing check's output, a plan, a question with its options — is not clipped away (D37).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, load, tmpDir, T0 } from '../helpers.js';
import { JOURNAL_MAX, LINE_MAX, RECORD_MAX, RunFiles, parseRecord } from '../../src/store/jobs.js';
import { checkOutput, describeTool } from '../../src/core/tools.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const MIN = 60_000;
const RUN = 'wf_0a1b2c3d-4e5';
const record = (extra = {}) => ({
  runId: RUN, taskId: 'w1', status: 'completed', workflowName: 'audit', summary: 'nightly audit', startTime: T0, durationMs: 9 * MIN, agentCount: 2, totalTokens: 9000, totalToolCalls: 30,
  phases: [{ title: 'Find', detail: '' }, { title: 'Fix', detail: '' }],
  workflowProgress: [
    { type: 'workflow_phase', index: 0, title: 'Find' },
    { type: 'workflow_agent', index: 0, label: 'find:a', phaseIndex: 0, phaseTitle: 'Find', agentId: 'a1', model: 'claude-model-a', state: 'done', startedAt: T0 + 1000, durationMs: 60_000, tokens: 4000, toolCalls: 12, lastToolName: 'Grep', resultPreview: '{"ok":true}' },
    { type: 'workflow_agent', index: 1, label: 'fix:a', phaseIndex: 1, phaseTitle: 'Fix', state: 'start', tokens: 0, toolCalls: 0 },
  ],
  ...extra,
});

function sessionDir() {
  const dir = path.join(tmpDir('centaur-runs-'), 'session');
  fs.mkdirSync(path.join(dir, 'workflows'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'subagents', 'workflows', RUN), { recursive: true });
  return dir;
}
const writeRecord = (dir, value, name = RUN) => fs.writeFileSync(path.join(dir, 'workflows', `${name}.json`), typeof value === 'string' ? value : JSON.stringify(value));
const journalFile = (dir, name = RUN) => path.join(dir, 'subagents', 'workflows', name, 'journal.jsonl');
const reader = (dir) => new RunFiles({ dir, show: (v) => (typeof v === 'string' ? v.slice(0, 300) : ''), keep: (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : ''), seal: (v) => v });

test('a run record is read once and again only when it changes; its agents, phases and totals are typed', async () => {
  const dir = sessionDir();
  writeRecord(dir, record());
  const runs = reader(dir);
  await runs.refresh();
  const [run] = runs.list();
  assert.deepEqual([run.runId, run.record.status, run.record.name, run.record.phases.map((p) => p.title), run.record.totals], [RUN, 'completed', 'audit', ['Find', 'Fix'], { tokens: 9000, tools: 30, agents: 2 }]);
  assert.deepEqual(run.record.agents.map((a) => [a.agentId, a.label, a.phase, a.state, a.tokens, a.tools, a.endTs === null ? null : a.endTs - a.startTs, a.lastTool?.name ?? null]), [['a1', 'find:a', 'Find', 'done', 4000, 12, 60_000, 'Grep'], [null, 'fix:a', 'Fix', 'start', 0, 0, null, null]]);
  const reads = runs.reads;
  await runs.refresh();
  await runs.refresh();
  assert.equal(runs.reads, reads, 'an unchanged record is not read again (stat cache hit)');
  writeRecord(dir, record({ status: 'killed', error: 'Error: Workflow aborted' }));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(dir, 'workflows', `${RUN}.json`), later, later);
  await runs.refresh();
  assert.deepEqual([runs.reads, runs.list()[0].record.status], [reads + 1, 'killed']);
  assert.deepEqual(runs.drift(), {});
});

test('malformed, oversized and unknown records and journal lines are dropped and counted as drift', async () => {
  const dir = sessionDir();
  writeRecord(dir, '{ not json');
  writeRecord(dir, { status: 7 }, 'wf_badstatus');
  writeRecord(dir, '[]', 'wf_array');
  fs.writeFileSync(journalFile(dir), [
    JSON.stringify({ type: 'launched' }),
    '{"type":"started"',                                                 // cut off
    JSON.stringify({ type: 'started', agentId: 'a1', label: 'find:a', phase: 'Find' }),
    JSON.stringify({ type: 'teleported', agentId: 'a1' }),               // a kind not known here
    JSON.stringify({ type: 'result' }),                                  // names no agent
    JSON.stringify('just a string'),
    JSON.stringify({ type: 'result', agentId: 'a1', result: { ok: true } }),
  ].join('\n') + '\n');
  const runs = reader(dir);
  await runs.refresh();
  const byId = Object.fromEntries(runs.list().map((r) => [r.runId, r]));
  assert.deepEqual([byId[RUN].record, byId.wf_badstatus.record, byId.wf_array.record], [null, null, null]);
  assert.deepEqual(byId[RUN].journal.agents.map((a) => [a.agentId, a.state, a.result]), [['a1', 'done', '{"ok":true}']]);
  assert.deepEqual(runs.drift(), { 'workflow-record': 3, 'workflow-journal': 3, 'workflow-journal:teleported': 1 });
  // Too large to be a record: not read at all.
  const big = sessionDir();
  writeRecord(big, `{"status":"completed","pad":"${'x'.repeat(RECORD_MAX)}"}`);
  const huge = reader(big);
  await huge.refresh();
  assert.deepEqual([huge.list()[0].record, huge.drift()], [null, { 'workflow-record:too-large': 1 }]);
  // A journal line longer than any real one is dropped; the lines around it are read.
  fs.writeFileSync(journalFile(big), [JSON.stringify({ type: 'started', agentId: 'a2', label: 'x', phase: 'P', pad: 'y'.repeat(LINE_MAX) }), JSON.stringify({ type: 'started', agentId: 'a3', label: 'z', phase: 'P' })].join('\n') + '\n');
  await huge.refresh();
  assert.deepEqual([huge.list()[0].journal.agents.map((a) => a.agentId), huge.drift()['workflow-journal:too-large']], [['a3'], 1]);
  assert.ok(JOURNAL_MAX > LINE_MAX);
});

test('a FIFO or a link where a run record should be is not read, and the reader does not wait on it', { skip: process.platform === 'win32' && 'no FIFOs on Windows' }, async () => {
  const dir = sessionDir();
  const target = path.join(dir, 'elsewhere.json');
  fs.writeFileSync(target, JSON.stringify(record()));
  fs.symlinkSync(target, path.join(dir, 'workflows', `${RUN}.json`));
  fs.mkdirSync(path.join(dir, 'subagents', 'workflows', 'wf_fifo'), { recursive: true });
  const { execFileSync } = await import('node:child_process');
  execFileSync('mkfifo', [path.join(dir, 'workflows', 'wf_fifo.json')]);
  execFileSync('mkfifo', [path.join(dir, 'subagents', 'workflows', 'wf_fifo', 'journal.jsonl')]);
  // A FIFO with no writer holds a reader that opens or reads it for good — synchronously, the whole thread — so the read
  // is made in a child process, and the assertion is only that it finishes. The bound tells "never" from "late": reading
  // two small files takes milliseconds on any runner, and a held reader would not finish in any time. No speed is claimed.
  const NEVER_MS = 60_000;
  const { pathToFileURL } = await import('node:url');
  const script = `const { RunFiles } = await import(${JSON.stringify(pathToFileURL(path.resolve('src/store/jobs.js')).href)});
    const runs = new RunFiles({ dir: ${JSON.stringify(dir)}, show: (v) => String(v), keep: (v) => String(v), seal: (v) => v });
    await runs.refresh();
    process.stdout.write(JSON.stringify({ list: runs.list().map((r) => [r.runId, r.record, r.journal]), drift: runs.drift() }));`;
  let out;
  try { out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { timeout: NEVER_MS, encoding: 'utf8' }); } catch (err) {
    assert.fail(err.code === 'ETIMEDOUT' ? `the reader did not finish: a FIFO held it (${NEVER_MS} ms)` : String(err.stderr || err.message));
  }
  const read = JSON.parse(out);
  assert.deepEqual(read.list, [[RUN, null, null], ['wf_fifo', null, null]], 'neither the linked record nor the FIFOs are read');
  assert.equal(read.drift['workflow-record'], 2);
  // In this process too, the same reader answers.
  const runs = reader(dir);
  await runs.refresh();
  assert.deepEqual(runs.list().map((r) => [r.runId, r.record]), [[RUN, null], ['wf_fifo', null]]);
});

test('a run id that could leave the folder is never read, and the runs of one session are capped', async () => {
  const dir = sessionDir();
  fs.mkdirSync(path.join(dir, 'subagents', 'workflows', '-rf'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'subagents', 'workflows', 'ok_run'), { recursive: true });
  const runs = reader(dir);
  assert.deepEqual(runs.names(), ['ok_run', RUN]);
  for (let i = 0; i < 230; i += 1) fs.mkdirSync(path.join(dir, 'subagents', 'workflows', `wf_${String(i).padStart(4, '0')}`));
  assert.equal(runs.names().length, 200);
});

test('parseRecord keeps what is typed and nothing else', () => {
  assert.deepEqual(parseRecord(null), { record: null, drift: { 'workflow-record': 1 } });
  const { record: r } = parseRecord({ status: 'completed', phases: 'Find', workflowProgress: [null, 5, { type: 'workflow_agent', agentId: { x: 1 }, label: ['l'], tokens: -3, toolCalls: 'many', startedAt: 'yesterday' }], totalTokens: 'lots' });
  assert.deepEqual([r.phases, r.agents, r.totals], [[], [{ agentId: null, label: '', phase: null, state: null, model: null, startTs: null, queuedAt: null, ms: null, endTs: null, tokens: 0, tools: 0, lastTool: null, result: null }], { tokens: null, tools: null, agents: null }]);
});

test('a masked export shows no piece of a secret written into a job: a command, its output path, a monitor event, a run record, a journal', async () => {
  const { runSnapshot } = await import('../../src/snapshot/snapshot.js');
  const { writeTree } = await import('../../src/demo/fabricate.js');
  // Letters nothing else in an export holds three of in a row (as in the export tests): three in a row are a piece of a secret.
  const LETTERS = 'QXJKVYWZPB';
  let seed = 7;
  const body = (n) => { let out = ''; while (out.length < n) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; out += LETTERS[(seed >>> 8) % 10]; } return out; };
  const token = () => `ghp_${body(36)}`;
  const f = fake().prompt('배포 확인해줘')
    .background(`curl -H "Authorization: token ${token()}" https://api.example.com/deploy`, { desc: `deploy with ${token()}`, taskId: 'bsecret01' })
    .monitor(`watch ${token()}`, { taskId: 'bmonsec01' }).monitorEvent('bmonsec01', `seen ${token()}`, { desc: 'w' })
    .workflow({ name: `audit-${token()}`, agents: [{ label: `find:${token()}`, phase: `P-${token()}`, build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }) }], record: 'completed' })
    .end('ok');
  f.shellDone('bsecret01', { exit: 0 });
  const run = f.workflows[0];
  run.record.summary = `summary ${token()}`;
  run.record.workflowProgress.find((p) => p.type === 'workflow_agent').resultPreview = `{"key":"${token()}"}`;
  run.journal.push({ type: 'result', agentId: run.agents[0].agentId, result: { note: token() } });
  // Two shapes of folder: as made, and one whose name holds a backslash, which JSON escapes. Every Windows path holds
  // one; on POSIX it is a letter of the name, so this run checks the escaped form on every system.
  const under = (dir, name) => { if (!name) return dir; const sub = path.join(dir, name); fs.mkdirSync(sub, { recursive: true }); return sub; };
  // The export is JSON text: a path stands in it in its escaped form, so that is the form counted and taken out.
  const inJson = (p) => JSON.stringify(p).slice(1, -1);
  for (const name of ['', 'a\\b']) {
    const root = under(tmpDir('centaur-claude-'), name);
    writeTree(root, [f]);
    const out = path.join(tmpDir('centaur-out-'), 'snap.html');
    // The state folder's name is random (mkdtemp) and the export shows it (health.stateHome): three of the letters in a
    // row there are chance, not a secret.
    const home = under(tmpDir('centaur-home-'), name);
    const log = console.log; console.log = () => {};
    try { await runSnapshot({ root: [root], home, out, redact: true, days: 100_000 }); } finally { console.log = log; }
    const written = /window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(fs.readFileSync(out, 'utf8'))[1];
    // What is taken out is the folder's name alone, where the export shows the state folder, and nothing around it.
    const shape = `folder ${JSON.stringify(home)}`;
    assert.equal(JSON.parse(written).health.stateHome, home, shape);
    if (name) assert.notEqual(inJson(home), home, `JSON escapes this folder's name: ${shape}`);
    assert.equal(written.split(JSON.stringify(home)).length - 1, written.split(inJson(home)).length - 1, `the state folder appears only as a whole value: ${shape}`);
    const json = written.split(inJson(root)).join('<tmp>').split(inJson(home)).join('<home>');
    const data = JSON.parse(json);
    const jobs = Object.values(data.sessions)[0].jobs;
    assert.deepEqual([jobs.shells.length, jobs.monitors.length, jobs.runs.length, jobs.monitors[0].events], [1, 1, 1, 1], `the jobs are in the export: ${shape}`);
    assert.deepEqual(json.match(new RegExp(`[${LETTERS}]{3}`, 'g')) ?? [], [], shape);
  }
});

// ── decision content ────────────────────────────────────────────────────────────────────────────────────────────────
test('a failing check keeps the head of its output, its last 1,200 characters and the lines that name failures', () => {
  const banner = '> shop-api@1.0.0 test\n> node --test\n\n';
  const noise = Array.from({ length: 400 }, (_, i) => `ok ${i} - something passes`).join('\n');
  const failures = Array.from({ length: 30 }, (_, i) => `not ok ${i} - refund ${i} FAIL: expected 100 got 99`).join('\n');
  const summary = `\n# tests 431\n# pass 401\n# fail 30\n${'x'.repeat(1100)}\nTests: 30 failed`;
  const output = `${banner}${noise}\n${failures}\n${noise}${summary}`;
  const kept = checkOutput(output);
  assert.ok(kept.startsWith(banner.trim()), 'the head is kept');
  assert.ok(kept.endsWith('Tests: 30 failed') && kept.includes('# fail 30'), 'the tail is kept');
  assert.equal(kept.split('\n').filter((l) => l.includes('FAIL: expected')).length, 20, 'at most 20 marked lines');
  assert.ok(kept.length < 300 + 1200 + 20 * 201 + 10);
  assert.equal(checkOutput('Exit code 1\nshort failure'), 'Exit code 1\nshort failure', 'a short output is kept whole');
  // Through the session: the failing check's result carries it; a failing command that is not a check keeps 300 characters.
  const f = fake().prompt('테스트 돌려줘').tool('Bash', { command: 'npm test' }, { error: `Exit code 1\n${output}` }).tool('Bash', { command: 'cat missing.txt' }, { error: `Exit code 1\n${'cat: missing.txt: No such file\n'.repeat(100)}` }).end('실패합니다.');
  const [check, other] = load(f).events.filter((ev) => ev.k === 'U');
  assert.ok(check.head.endsWith('Tests: 30 failed') && check.head.includes('FAIL: expected'), check.head.slice(-80));
  assert.ok(other.head.length <= 300);
});

test('a plan keeps 20,000 characters and a question keeps its options (8 × 8, 300 characters each)', () => {
  const plan = `# 환불 API 계획\n${'- 단계: 원장 기준으로 다시 계산한다.\n'.repeat(140)}`;
  assert.ok(plan.length > 3000);
  assert.equal(describeTool('ExitPlanMode', { plan }).detail, plan);
  assert.equal(describeTool('ExitPlanMode', { plan: 'p'.repeat(30_000) }).detail.length, 20_000);
  const questions = [
    { question: '부분 환불 금액을 어떻게 검증할까요?', header: '환불 검증', multiSelect: false, options: [{ label: '원장 기준 재계산', description: '서버가 원장으로 다시 계산합니다' }, { label: '요청 값 신뢰', description: '클라이언트 값을 그대로 씁니다' }] },
    { question: 'Which rounding?', options: Array.from({ length: 10 }, (_, i) => ({ label: `mode ${i}`, description: 'd'.repeat(400) })) },
  ];
  const { label, detail } = describeTool('AskUserQuestion', { questions });
  assert.equal(label, '부분 환불 금액을 어떻게 검증할까요?');
  const lines = detail.split('\n');
  assert.deepEqual(lines.slice(0, 3), ['[환불 검증] 부분 환불 금액을 어떻게 검증할까요?', '  1. 원장 기준 재계산 — 서버가 원장으로 다시 계산합니다', '  2. 요청 값 신뢰 — 클라이언트 값을 그대로 씁니다']);
  assert.equal(lines.filter((l) => /^ {2}\d+\. mode/.test(l)).length, 8, 'eight options of a question at most');
  assert.ok(lines.includes('  … +2'));
  assert.ok(lines.every((l) => l.length <= 2 + 3 + 300 + 3 + 300));
  // Kept in the session model as shown — masked before the cut, like every text the model keeps to show.
  const s = load(fake().prompt('go').pending('AskUserQuestion', { questions }));
  assert.equal([...s.pending.values()][0].detail, detail);
});

test('check_failed: the latest run of a check failed in a session that changed nothing — not when it changed files', () => {
  const now = (s) => s.lastTs + MIN;
  const signals = (s) => { const st = inferStatus(s, { now: now(s) }); return attentionFor(s, st, { now: now(s), evidence: evidenceFor(s) }).map((a) => [a.code, a.level]); };
  const ran = load(fake().prompt('테스트 돌려봐').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' }).end('실패합니다.'));
  assert.deepEqual([evidenceFor(ran).state, signals(ran)], ['na', [['check_failed', 2], ['review', 1]]]);
  const edited = load(fake().prompt('고쳐줘').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' }).end('실패합니다.'));
  assert.deepEqual([evidenceFor(edited).state, signals(edited).map(([code]) => code)], ['failing', ['failing', 'review']]);
  const passedAfter = load(fake().prompt('go').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' }).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('통과합니다.'));
  assert.deepEqual(signals(passedAfter).map(([code]) => code), ['review'], 'the latest run passed');
  const text = attentionFor(ran, inferStatus(ran, { now: now(ran) }), { now: now(ran) }).find((a) => a.code === 'check_failed').text;
  assert.equal(text, 'npm test');
});

test('fleetJobs: a session whose only open job is unknown is listed past 200 sessions with newer ended work, after those with running work', async () => {
  const HOUR = 60 * MIN;
  // Two hundred and one sessions ran a shell recently, and it ended; an older one launched a shell nobody can say
  // finished (unknown); a newer one has a shell running.
  const ended = Array.from({ length: 201 }, (_, i) => {
    const id = `bend${String(i).padStart(5, '0')}`;
    return fake({ cwd: `/work/e${i}`, start: T0 + 2 * HOUR + i * MIN }).prompt('돌려줘').background('npm test', { desc: 'test', taskId: id }).tick(MIN).shellDone(id, { exit: 0 }).end('끝');
  });
  const lost = fake({ cwd: '/work/lost', start: T0 }).prompt('돌려줘').background('npm run lint', { desc: 'lint', taskId: 'blost0001' }).end('돌리는 중');
  const live = fake({ cwd: '/work/live', start: T0 + HOUR }).prompt('돌려줘').background('npm run dev', { desc: 'dev', taskId: 'blive0001' }).end('돌리는 중').live('busy');
  const all = [...ended, lost, live];
  const now = Math.max(...all.map((f) => f.clock)) + MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, all);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  const fleet = index.fleetJobs();
  const ids = fleet.sessions.map((s) => s.id);
  assert.equal(fleet.sessions.length, 200);
  assert.equal(fleet.more, 3, 'three sessions of ended work only are past the cap');
  assert.deepEqual(fleet.sessions.find((s) => s.id === lost.id)?.shells.map((x) => [x.taskId, x.status]), [['blost0001', 'unknown']], 'the unknown job is listed');
  assert.deepEqual(ids.slice(0, 2), [live.id, lost.id], 'running work first, then unknown work, then the rest by their latest work');
  assert.equal(ids[2], ended.at(-1).id);
});

test('fleetJobs: open work and ended work each have their own room under the cap — 230 stale unknown jobs do not push out a failure an hour old (A2-1)', async () => {
  const HOUR = 60 * MIN;
  // Two hundred and thirty sessions over the past weeks each left a background shell nobody can say finished
  // (`npm run dev` when the session exited: unknown); one session's `npm test` failed an hour ago.
  const stale = Array.from({ length: 230 }, (_, i) => {
    const id = `bdev${String(i).padStart(5, '0')}`;
    return fake({ cwd: `/work/dev${i}`, start: T0 + i * 2 * HOUR }).prompt('서버 띄워줘').background('npm run dev', { desc: 'dev', taskId: id }).end('띄웠습니다');
  });
  const last = Math.max(...stale.map((f) => f.clock));
  const failed = fake({ cwd: '/work/today', start: last + 3 * 24 * HOUR }).prompt('테스트').background('npm test', { desc: 'test', taskId: 'btoday001' }).tick(MIN).shellDone('btoday001', { exit: 1 }).end('실패했습니다');
  const all = [...stale, failed];
  const now = failed.clock + HOUR;
  const root = tmpDir('centaur-claude-');
  writeTree(root, all);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  const fleet = index.fleetJobs();
  assert.equal(fleet.sessions.length, 200);
  assert.deepEqual(fleet.sessions.find((s) => s.id === failed.id)?.shells.map((x) => [x.taskId, x.status, x.exit]), [['btoday001', 'failed', 1]], 'the failure is listed');
  assert.deepEqual([fleet.more, fleet.moreOf], [31, { open: 31, ended: 0 }], 'what was left out, by kind: stale open work only');
  assert.equal(fleet.sessions.at(-1).id, failed.id, 'open work first, then ended work');
  assert.ok(fleet.sessions.slice(0, -1).every((s) => s.unknown), 'the rest of the room is the unknown work, the newest first');
  assert.equal(fleet.sessions[0].id, stale.at(-1).id);
});

test('fleetJobs: when both kinds are past half the cap, each keeps half of it, and `more` says how many of each are left out (A2-1)', async () => {
  const HOUR = 60 * MIN;
  const stale = Array.from({ length: 120 }, (_, i) => {
    const id = `bdev${String(i).padStart(5, '0')}`;
    return fake({ cwd: `/work/dev${i}`, start: T0 + i * HOUR }).prompt('서버 띄워줘').background('npm run dev', { desc: 'dev', taskId: id }).end('띄웠습니다');
  });
  const ended = Array.from({ length: 110 }, (_, i) => {
    const id = `bend${String(i).padStart(5, '0')}`;
    return fake({ cwd: `/work/e${i}`, start: T0 + 200 * HOUR + i * MIN }).prompt('돌려줘').background('npm test', { desc: 'test', taskId: id }).tick(MIN).shellDone(id, { exit: 0 }).end('끝');
  });
  const all = [...stale, ...ended];
  const now = Math.max(...all.map((f) => f.clock)) + MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, all);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  const fleet = index.fleetJobs();
  const ids = fleet.sessions.map((s) => s.id);
  assert.equal(ids.length, 200);
  assert.deepEqual([fleet.more, fleet.moreOf], [30, { open: 20, ended: 10 }]);
  assert.deepEqual(ids.slice(0, 100), stale.slice(-100).reverse().map((f) => f.id), 'the newest hundred sessions of open work');
  assert.deepEqual(ids.slice(100), ended.slice(-100).reverse().map((f) => f.id), 'then the newest hundred of ended work');
});
