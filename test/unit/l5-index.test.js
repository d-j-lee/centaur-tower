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
