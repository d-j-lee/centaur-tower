// What the index (src/store/index.js) hands every surface in stage 3 (wave A2): the row's fields of the field contract,
// what a waiting approval request makes of a session's since, the subagents' work in the evidence and the ledger, and
// the overview's account band and fleet since. Sessions come from fake() through writeTree, read by a real Index.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir, T0, wideFileIds } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { liteOf } from '../../src/core/flow.js';

const MIN = 60_000;

async function indexOf(sessions, { now = T0 + 30 * MIN, isAlive = () => true, ...extra } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = typeof now === 'function' ? now : () => now;
  const state = new State(tmpDir('centaur-home-'), clock);
  const desk = new Desk({ state, clock });
  const index = new Index({ roots: [root], state, desk, now: clock, isAlive, ...extra });
  await index.scan();
  return { index, state, desk, root };
}
const rowOf = (index, id) => index.overview().sessions.find((r) => r.id === id);

// ── the window is the status line's to report, never a hook event's ─────────────────────────────────────────
test('a hook event that carries a context_window does not set the window: no hook sends one, and telemetry decides nothing', async () => {
  const f = fake({ context: 188_000 }).prompt('go').pending('Bash', { command: 'npm test' });
  // A session that moved a moment ago: the scan reads its telemetry again.
  const { index } = await indexOf([f], { now: f.clock + MIN });
  index.state.appendEvent(f.id, { event: 'Stop', context_window: 1_000_000 });
  await index.scan();
  const row = rowOf(index, f.id);
  assert.deepEqual([row.context.window, row.context.windowInferred, row.context.exact], [200_000, true, false]);
});

// ── a session waits for its approval request since the request was made ─────────────────────────────────────
test('a subagent\'s command gated now waits since now, not since the main transcript last moved 90 minutes ago', async () => {
  const NOW = T0 + 95 * MIN;
  const f = fake({ cwd: '/work/app' }).prompt('Migrate the billing service to the new queue');
  f.tick(5 * MIN).agent({ type: 'general-purpose', description: 'migrate billing', running: true, build: (a) => { for (let i = 0; i < 40; i += 1) a.tick(2 * MIN).tool('Bash', { command: `npm run step${i}` }, { text: 'ok' }); } });
  const { index, desk } = await indexOf([f], { now: NOW, isAlive: () => false });
  desk.markWatching({ kind: 'page', label: 'x' });
  const req = desk.requestApproval({ sessionId: f.id, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', why: 'rewrites history', cwd: '/work/app', agentId: f.agents[0].agentId, timeoutSec: 120, grants: false });
  await index.scan();
  const row = rowOf(index, f.id);
  assert.ok(row.lastTs <= NOW - 85 * MIN, 'the main transcript has been quiet');
  assert.deepEqual([row.status.state, row.status.reason, row.status.since], ['needs_you', 'approval', req.requestedAt]);
  assert.equal(req.requestedAt, NOW);
});

// ── FEED-1: a subagent's check says the line of its command it was typed on, as the session's own checks do ────────
test('a subagent\'s check run carries the line of its command the check is on (checkLine), as the session\'s own run does', async () => {
  const f = fake().prompt('결제 고쳐줘').tool('Edit', { file_path: '/work/shop-api/pay.js', old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'echo own\nnpm run lint' }, { text: 'ok' })
    .agent({ type: 'general-purpose', description: 'test it', build: (a) => a.tool('Bash', { command: 'echo prep\ncd /work/shop-api\nnpm test' }, { text: '3 passing' }).end('통과') })
    .end('고쳤습니다.');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const d = await index.detail(f.id);
  const runs = d.evidenceDetail.runs.map((r) => [r.agentId === null ? 'own' : 'agent', r.category, r.checkLine]);
  assert.deepEqual(runs, [['own', 'lint', 1], ['agent', 'test', 2]]);
});

// ── the detail carries the session's pull-request links, so the ledger's "opened" comes from them ─────────────────────
test('the detail carries the PR links, and the lite ledger opens a PR at its first link', async () => {
  const f = fake().prompt('PR 올려줘').tool('Bash', { command: 'gh pr create --fill' }, { text: 'https://github.com/acme/shop-api/pull/12' }).prLink(12).end('올렸습니다.');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const d = await index.detail(f.id);
  assert.deepEqual((d.prs ?? []).map((p) => [p.number, p.url]), [[12, 'https://github.com/acme/shop-api/pull/12']]);
  const prs = liteOf(d).decisions.filter((x) => x.kind === 'pr').map((x) => [x.outcome, x.number ?? null, x.url ?? null]);
  assert.deepEqual(prs, [['opened', 12, 'https://github.com/acme/shop-api/pull/12']], 'one PR opened, at its link — not the create command besides');
});

// ── what the subagents sent off the machine is the session's too: in the ledger (A1 integration review) ──────────────
test('a subagent\'s push — in the session\'s tree or in a worktree of its own — and its PR merge are in the session\'s ledger', async () => {
  const f = fake().prompt('배포해줘')
    .agent({ type: 'general-purpose', description: 'push it', build: (a) => a.tool('Bash', { command: 'git push origin feat/pay' }, { text: '' }).tool('Bash', { command: 'gh pr merge 12 --squash' }, { text: 'merged' }).end('끝') })
    .workflow({ name: 'fanout', agents: [{ label: 'wt', worktree: true, build: (a) => a.tool('Bash', { command: 'git push origin wt/one' }, { text: '' }) }] })
    .end('맡겼습니다.');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const d = await index.detail(f.id);
  const outward = liteOf(d).decisions.filter((x) => x.kind === 'push' || x.kind === 'pr').map((x) => [x.kind, x.text ?? x.number, x.outcome ?? null, !!x.agentId]);
  assert.deepEqual(outward, [['push', 'feat/pay', null, true], ['pr', 12, 'merged', true], ['push', 'wt/one', null, true]]);
  assert.ok(d.sentByAgents.every((c) => Object.keys(c).sort().join() === 'agentId,background,denied,interrupted,ok,outbound,ts'), 'only what the ledger reads: no command text');
});

// ── the field contract's row: one name, the meta, headless, since, the rate-limit stop, the hooks' version ───────────
test('the row\'s label is one name: the one the session was given, else its checkout (repository, ⑂ worktree)', async () => {
  const named = fake({ cwd: '/work/shop-api/.claude/worktrees/refund', name: 'release-cleanup' }).prompt('정리해줘').end('정리했습니다.').live('idle');
  const tree = fake({ cwd: '/work/shop-api/.claude/worktrees/refund' }).prompt('환불 API를 만들어줘').end('만들었습니다.');
  const plain = fake({ cwd: '/work/mobile-app' }).prompt('앱을 고쳐줘').end('고쳤습니다.');
  const { index } = await indexOf([named, tree, plain]);
  assert.deepEqual([named, tree, plain].map((f) => [rowOf(index, f.id).label, rowOf(index, f.id).project]), [['release-cleanup', 'refund'], ['shop-api ⑂refund', 'refund'], ['mobile-app', 'mobile-app']]);
});

test('the row\'s meta: the effort the session last ran at, its pull requests, the worktree it is in — from the transcript, without a status line', async () => {
  const f = fake({ cwd: '/work/shop-api/.claude/worktrees/refund', branch: 'worktree-refund' }).prompt('환불 고쳐줘').effort('high').say('고칩니다.').prLink(12).prLink(13).end('올렸습니다.');
  const bare = fake({ cwd: '/work/docs' }).prompt('문서를 고쳐줘').end('고쳤습니다.');
  const { index } = await indexOf([f, bare]);
  const meta = rowOf(index, f.id).meta;
  assert.deepEqual([meta.effort, meta.prs.map((p) => [p.number, p.url]), meta.worktree, meta.pr, meta.version],
    ['high', [[12, 'https://github.com/acme/shop-api/pull/12'], [13, 'https://github.com/acme/shop-api/pull/13']], { name: 'refund', branch: 'worktree-refund' }, null, null]);
  assert.equal(rowOf(index, bare.id).meta, null, 'nothing known: no meta, as before');
});

test('the row says when a rate limit stopped the session and whether nobody sits at it (headless)', async () => {
  const stopped = fake().prompt('리팩터링해줘').rateLimited('seven_day', T0 + 11 * 60 * MIN);
  const sdk = fake().headless().prompt('README 요약해줘').end('요약했습니다.');
  const { index } = await indexOf([stopped, sdk]);
  const r = rowOf(index, stopped.id);
  assert.deepEqual([r.rateLimit.type, r.rateLimit.resetsAt, typeof r.rateLimit.t, r.headless], ['seven_day', Math.floor((T0 + 11 * 60 * MIN) / 1000) * 1000, 'number', false]);
  assert.deepEqual([rowOf(index, sdk.id).rateLimit, rowOf(index, sdk.id).headless], [null, true]);
});

test('the row carries the hooks\' version the session last started with, from its SessionStart telemetry', async () => {
  const f = fake().prompt('go').say('working');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  assert.equal(rowOf(index, f.id).hookVersion, null, 'no SessionStart seen');
  index.state.appendEvent(f.id, { event: 'SessionStart', source: 'startup', v: '0.2.9' });
  index.state.appendEvent(f.id, { event: 'PostToolUse', tool_use_id: 'x' });
  await index.scan();
  assert.equal(rowOf(index, f.id).hookVersion, '0.2.9');
  index.state.appendEvent(f.id, { event: 'SessionStart', source: 'resume' });
  await index.scan();
  assert.equal(rowOf(index, f.id).hookVersion, null, 'a hook older than the report says none');
});

test('the rows say whether hook-errors.log grew since the index started, with one stat of it per overview', async () => {
  const f = fake().prompt('go').end('ok');
  const g = fake().prompt('또').end('ok');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f, g]);
  const home = tmpDir('centaur-home-');
  const log = path.join(home, 'hook-errors.log');
  fs.writeFileSync(log, '2026-11-30T09:00:00.000Z PreToolUse Error: old\n');
  const clock = () => T0 + 30 * MIN;
  const state = new State(home, clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock }), now: clock, isAlive: () => true });
  await index.scan();
  assert.deepEqual(index.overview().sessions.map((r) => r.hookErrorsGrew), [false, false], 'what was there before is not news');
  fs.appendFileSync(log, '2026-11-30T09:30:00.000Z Stop Error: new\n');
  const stat = fs.statSync;
  let looks = 0;
  fs.statSync = (p, ...rest) => { if (String(p) === log) looks += 1; return stat(p, ...rest); };
  try {
    assert.deepEqual(index.overview().sessions.map((r) => r.hookErrorsGrew), [true, true]);
  } finally { fs.statSync = stat; }
  assert.equal(looks, 1);
});

test('a new hook-errors.log in place of the old one is news even where file ids pass 2^53, as NTFS gives them', async (t) => {
  const f = fake().prompt('go').end('ok');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const log = path.join(home, 'hook-errors.log');
  fs.writeFileSync(log, '2026-11-30T09:00:00.000Z PreToolUse Error: an old one, long enough\n');
  wideFileIds(t, [[fs, 'statSync']]);
  const clock = () => T0 + 30 * MIN;
  const state = new State(home, clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock }), now: clock, isAlive: () => true });
  await index.scan();
  assert.deepEqual(index.overview().sessions.map((r) => r.hookErrorsGrew), [false]);
  fs.renameSync(log, `${log}.old`);                        // set aside, its record kept: the new file gets another id
  fs.writeFileSync(log, '2026-11-30T09:30:00.000Z Stop Error: new\n');
  assert.deepEqual(index.overview().sessions.map((r) => r.hookErrorsGrew), [true], 'another file, shorter than the old');
});

test('the row and the detail say what happened since the human last looked, from one baseline, the subagents\' pushes included', async () => {
  const f = fake().prompt('배포 준비해줘').end('준비했습니다.');
  const promptAt = Date.parse(f.records[0].timestamp);
  f.tick(10 * MIN).wake('remote').tool('Bash', { command: 'git push origin feat/pay' }, { text: '' })
    .agent({ type: 'general-purpose', description: 'merge', build: (a) => a.tool('Bash', { command: 'gh pr merge 12' }, { text: 'merged' }).end('합쳤습니다') })
    .end('푸시했습니다.');
  const { index } = await indexOf([f], { now: f.clock + MIN });
  const r = rowOf(index, f.id);
  assert.equal(r.since.from, promptAt, 'never looked: since the last prompt');
  assert.deepEqual([r.since.turns.auto.ci_review, r.since.outbound], [1, { push: 1, pr: 1 }]);
  const d = await index.detail(f.id);
  assert.deepEqual(d.since, r.since);
  index.markSeen(f.id);
  assert.deepEqual(rowOf(index, f.id).since.outbound, { push: 0, pr: 0 }, 'looked at: nothing since');
});

test('the overview carries the account band and the fleet\'s since; the detail the compaction reading', async () => {
  const resetsAt = T0 + 11 * 60 * MIN;
  const stopped = fake().prompt('리팩터링해줘').tick(MIN).compact({ preTokens: 160_000 }).say('이어서').rateLimited('seven_day', resetsAt);
  const other = fake().prompt('문서 고쳐줘').tick(MIN).wake('remote').end('고쳤습니다.');
  const { index } = await indexOf([stopped, other]);
  const ov = index.overview();
  assert.deepEqual(ov.account, { stopped: { type: 'seven_day', resetsAt: Math.floor(resetsAt / 1000) * 1000, sessionId: stopped.id, observedAt: rowOf(index, stopped.id).rateLimit.t }, intake: null });
  assert.equal(ov.fleetSince.turns.auto.ci_review, 1);
  assert.equal(ov.fleetSince.compactions, 1);
  assert.equal(ov.fleetSince.rateLimited, 1);
  assert.equal(ov.fleetSince.sessions, 2);
  const d = await index.detail(stopped.id);
  assert.deepEqual([d.compaction?.count, d.compaction?.basis], [1, 'history']);
  assert.equal((await index.detail(other.id)).compaction, null);
});

// ── A2 review: the flag reaches a page without anything else moving; the glance can ask the band the overview gives ──
test('a scan that finds hook-errors.log grown reports every row changed, once', async () => {
  const f = fake().prompt('go').end('ok');
  const g = fake().prompt('또').end('ok');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f, g]);
  const home = tmpDir('centaur-home-');
  const clock = () => T0 + 30 * MIN;
  const state = new State(home, clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock }), now: clock, isAlive: () => true });
  await index.scan();
  assert.deepEqual(await index.scan({ hotOnly: false }), [], 'nothing moved');
  fs.appendFileSync(path.join(home, 'hook-errors.log'), '2026-11-30T09:30:00.000Z Stop Error: new\n');
  assert.deepEqual(await index.scan({ hotOnly: true }), [f.id, g.id].sort(), 'every row says it now');
  assert.deepEqual(await index.scan({ hotOnly: true }), [], 'and says so once');
});

test('the account band is one reading for the overview and for whoever asks the index for it (the glance)', async () => {
  const stopped = fake().prompt('리팩터링해줘').rateLimited('seven_day', T0 + 11 * 60 * MIN);
  const other = fake().prompt('문서 고쳐줘').end('고쳤습니다.');
  const { index } = await indexOf([stopped, other]);
  const ov = index.overview();
  assert.equal(ov.account.stopped.sessionId, stopped.id);
  assert.deepEqual(index.account(ov.generatedAt), ov.account);
});
