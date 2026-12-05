// The snapshot page's lite detail (web/js/api.js) over the detail the snapshot embeds. A file of its own: the page's
// data layer reads the embedded snapshot once, when it is imported, so the snapshot is built before the import.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { FIXTURES, sessionOf, UPTIME } from '../fixtures/surfaces.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { buildSnapshot } from '../../src/snapshot/snapshot.js';
import { tmpDir } from '../helpers.js';

test('the snapshot page counts a subagent gone quiet but not over as running, as the tower\'s row does (D-L3)', async () => {
  const fixture = FIXTURES.find((f) => f.name === 'quiet-agent');
  // The fixture's process is this one (alive), as in the coherence harness.
  const now = Date.now();
  const dir = tmpDir('centaur-snaplite-');
  const root = path.join(dir, 'claude');
  const s = sessionOf(fixture, now);
  writeTree(root, [s]);
  const clock = () => now;
  const state = new State(path.join(dir, 'home'), clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock }), now: clock, uptime: UPTIME });
  await index.scan();
  const snap = await buildSnapshot(index);
  index.stop?.();
  const row = snap.overview.sessions.find((r) => r.id === s.id);
  const embedded = snap.sessions[s.id].agents;
  // The case: the one subagent's status word is not 'running', and the core says it is at work.
  assert.deepEqual(embedded.map((a) => [a.status === 'running', a.atWork]), [[false, true]]);
  assert.equal(row.agents.running, 1, 'the tower\'s row counts it');

  const noop = () => {};
  globalThis.window = {
    __CENTAUR_SNAPSHOT__: JSON.parse(JSON.stringify(snap)),
    preact: { h: noop, render: noop }, htm: { bind: () => noop },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
  };
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  const { api } = await import('../../web/js/api.js');
  const lite = await api.lite(s.id);
  assert.deepEqual(lite.agents, { total: 1, running: 1 }, 'and so does the page that reads the snapshot');
});
