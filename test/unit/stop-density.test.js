// A stop's read-outs with the hook points 0.5.3 leaves (D85 → 보충): without PostToolBatch a read, an edit, a search
// or a file write passes no hook of Centaur's, so a stop waits for a call our PreToolUse runs for (src/core/hookpoints.js),
// a permission prompt or the turn's end. It is "not reaching the session" only once such calls went by without it, and it
// does not run out while the session is seen at work.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIN = 60_000;

/** A tower on a fake tree (the real door, desk and index), its clock a little after the sessions' last records: at work. */
async function towerEnv(t, sessions, { at = Math.max(...sessions.map((s) => s.clock)) + 20_000 } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: at };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  for (const s of sessions) state.appendEvent(s.id, { event: 'UserPromptSubmit', chars: 4 });
  const desk = new Desk({ state, clock: () => clock.t });
  const index = new Index({ roots: [root], state, desk, now: () => clock.t, isAlive: () => true });
  await index.scan();
  const srv = createTower({ index, state, desk, webDir: path.join(ROOT, 'web'), token: 'tok', clock: () => clock.t });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const send = async (p, method, body, headers) => {
    const res = await fetch(`${base}${p}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return {
    root, state, desk, index, clock,
    api: (method, p, body) => send(p, method, body, { 'x-centaur-token': 'tok' }),
    hook: (body) => send('/hook/context', 'POST', body, { 'x-centaur-hook': '1', 'x-centaur-hook-version': '0.5.3' }),
    rewrite: () => writeTree(root, sessions),
  };
}
// At work: its last record a tool's result, each call to the model one message.
const working = () => fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).tool('Grep', { pattern: 'charge' }, { text: 'a.js' });
const stopPath = (id) => `/api/sessions/${id}/stop`;

test('armed, then five calls to the model that only read and edit files: no hook point went by, so the stop is not "not reaching the session" — the row, the detail and the views say it waits', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  const p = '/work/shop-api/pay.js';
  f.tool('Read', { file_path: p }, { text: 'x' }).tool('Edit', { file_path: p, old_string: 'a', new_string: 'b' }, { text: 'ok' })
    .tool('Read', { file_path: p }, { text: 'y' }).tool('Edit', { file_path: p, old_string: 'c', new_string: 'd' }, { text: 'ok' })
    .tool('Grep', { pattern: 'refund' }, { text: 'pay.js' });
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  const d = (await e.api('GET', `/api/sessions/${f.id}`)).body;
  assert.deepEqual([d.stop.status, d.stop.unreached, d.stop.outcome], ['armed', false, 'requested']);
  const row = (await e.api('GET', '/api/overview')).body.sessions.find((s) => s.id === f.id);
  assert.deepEqual([row.stop, row.stopNote], ['armed', null]);
});

test('armed, then two calls to the model that each held a Bash call, the stop not taken: two hook points went by without it — not reaching the session', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  await e.api('POST', stopPath(f.id), {});
  f.tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' }).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  assert.equal((await e.api('GET', `/api/sessions/${f.id}`)).body.stop.unreached, false, 'one hook point may have been on its way');
  f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).tool('Bash', { command: 'npm run lint' }, { text: 'ok' });
  e.rewrite(); e.clock.t = f.clock + 1000;
  await e.index.scan();
  const d = (await e.api('GET', `/api/sessions/${f.id}`)).body;
  assert.deepEqual([d.stop.status, d.stop.unreached], ['armed', true]);
  const row = (await e.api('GET', '/api/overview')).body.sessions.find((s) => s.id === f.id);
  assert.equal(row.stopNote, 'unreached');
});

test('an MCP call, a subagent start and a PowerShell command are hook points as a Bash call is: two of them after the arming, the stop not taken, and it is not reaching the session', async (t) => {
  for (const [a, b] of [['mcp__github__get_issue', 'Agent'], ['PowerShell', 'Workflow']]) {
    const f = working();
    const e = await towerEnv(t, [f]);
    await e.api('POST', stopPath(f.id), {});
    f.tool(a, { x: 1 }, { text: 'ok' }).tool(b, { prompt: 'look' }, { text: 'ok' });
    e.rewrite(); e.clock.t = f.clock + 1000;
    await e.index.scan();
    assert.equal((await e.api('GET', `/api/sessions/${f.id}`)).body.stop.unreached, true, `${a}, ${b}`);
  }
});

test('armed while the session works on by reading and editing for twenty minutes: the stop does not run out while it is seen at work; the turn\'s reported end ends it', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const { stop } = (await e.api('POST', stopPath(f.id), {})).body;
  for (let i = 0; i < 20; i += 1) {
    f.tick(MIN - 900).tool(i % 2 ? 'Edit' : 'Read', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
    e.rewrite(); e.clock.t = f.clock + 1000;
    await e.index.tick();
  }
  let s = e.desk.stopOf(f.id);
  assert.ok(e.clock.t - stop.requestedAt > 19 * MIN, 'well past fifteen minutes since it was asked for');
  assert.deepEqual([s.id, s.status], [stop.id, 'armed'], 'seen at work all along: still waiting for a hook point');
  // The turn's end, as its Stop hook reports it.
  await e.hook({ sessionId: f.id, via: 'Stop', want: { control: true }, ended: { by: 'stop' } });
  s = e.desk.stopOf(f.id);
  assert.deepEqual([s.status, s.endedBy], ['ended', 'stop']);
});

test('armed, the session seen at work for a while and then no longer — its open tail gone quiet, no rest shown: fifteen minutes after it was last seen at work the stop runs out, not before', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const { stop } = (await e.api('POST', stopPath(f.id), {})).body;
  for (let i = 0; i < 10; i += 1) {
    f.tick(MIN - 900).tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
    e.rewrite(); e.clock.t = f.clock + 1000;
    await e.index.tick();
  }
  const lastWork = f.clock;
  // Nothing more is written: two minutes on it no longer reads as at work (an open tail gone quiet, not a rest).
  const quietFor = async (ms) => { while (e.clock.t < lastWork + ms) { e.clock.t += MIN; await e.index.tick(); } };
  await quietFor(15 * MIN);
  assert.equal(e.desk.stopOf(f.id).status, 'armed', 'fifteen minutes after its last record, but it read as at work for a while after it');
  await quietFor(18 * MIN);
  const s = e.desk.stopOf(f.id);
  assert.deepEqual([s.id, s.status], [stop.id, 'expired']);
});
