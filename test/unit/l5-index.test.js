// What the index (src/store/index.js) hands every surface in stage 3 (wave A2): the row's fields of the field contract,
// what a waiting approval request makes of a session's since, the subagents' work in the evidence and the ledger, and
// the overview's account band and fleet since. Sessions come from fake() through writeTree, read by a real Index.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, tmpDir, T0 } from '../helpers.js';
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

// ── DEAD-1: the window is the status line's to report, never a hook event's ─────────────────────────────────────────
test('a hook event that carries a context_window does not set the window: no hook sends one, and telemetry decides nothing', async () => {
  const f = fake({ context: 188_000 }).prompt('go').pending('Bash', { command: 'npm test' });
  // A session that moved a moment ago: the scan reads its telemetry again.
  const { index } = await indexOf([f], { now: f.clock + MIN });
  index.state.appendEvent(f.id, { event: 'Stop', context_window: 1_000_000 });
  await index.scan();
  const row = rowOf(index, f.id);
  assert.deepEqual([row.context.window, row.context.windowInferred, row.context.exact], [200_000, true, false]);
});

// ── CORE-1: a session waits for its approval request since the request was made ─────────────────────────────────────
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
  assert.ok(d.sentByAgents.every((c) => Object.keys(c).sort().join() === 'agentId,denied,ok,outbound,ts'), 'only what the ledger reads: no command text');
});
