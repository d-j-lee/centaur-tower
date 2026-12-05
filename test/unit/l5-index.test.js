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
