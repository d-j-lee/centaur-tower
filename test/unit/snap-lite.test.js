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
import { fake, tmpDir } from '../helpers.js';

test('the snapshot page counts a subagent gone quiet but not over as running, as the tower\'s row does (D-L3), and cuts the files subagents changed as the tower\'s lite detail does', async () => {
  const fixture = FIXTURES.find((f) => f.name === 'quiet-agent');
  // The fixture's process is this one (alive), as in the coherence harness.
  const now = Date.now();
  const dir = tmpDir('centaur-snaplite-');
  const root = path.join(dir, 'claude');
  const s = sessionOf(fixture, now);
  // A session that read two of the files its subagent changed: two files, in both lists.
  const both = fake().prompt('나눠서').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'x' })
    .agent({ type: 'general-purpose', description: 'x', build: (sub) => { for (const p of ['a', 'b']) sub.tool('Edit', { file_path: `/work/shop-api/${p}.js`, old_string: 'a', new_string: 'b' }); sub.end('ok'); } }).end('ok');
  // A session whose subagent changed sixty files, one with a token in its name.
  const token = `ghp_${'a1B2'.repeat(9)}`;
  const many = fake().prompt('나눠서').agent({ type: 'general-purpose', description: 'x', build: (sub) => { for (let i = 0; i < 60; i += 1) sub.tool('Edit', { file_path: `/work/shop-api/${i ? `f${i}` : token}.js`, old_string: 'a', new_string: 'b' }); sub.end('ok'); } }).end('ok');
  writeTree(root, [s, many, both]);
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
  const files = await api.lite(many.id);
  assert.deepEqual([files.filesByAgents?.length, files.filesByAgentsTotal, files.counts.files, 'filesOwn' in files], [50, 60, 60, false], 'its subagents\' files are cut as the tower\'s lite detail cuts them');
  const once = await api.lite(both.id);
  assert.deepEqual([once.filesTotal, once.filesByAgentsTotal, once.filesDistinct, files.filesDistinct], [2, 2, 2, 60], 'and each file is counted once, as the tower counts it');
  assert.ok(!JSON.stringify(snap).includes(token), 'their paths are masked');
});
