// The life of a stop at its edges (D85): what a subagent's taking means for taking it back, and the tab ring of an
// answer that ends the turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State, DEFAULT_CONFIG } from '../../src/store/state.js';
import { Desk, DeskError } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { stopOutput, withSignals } from '../../src/hooks/hook.js';
import { RING } from '../../src/hooks/signals.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A tower on a fake tree (the real door, desk and index), its clock a little after the sessions' last records: at work. */
async function towerEnv(t, sessions, { at = Math.max(...sessions.map((s) => s.clock)) + 20_000, config = null } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const clock = { t: at };
  const state = new State(tmpDir('centaur-home-'), () => clock.t);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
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
    hook: (body) => send('/hook/context', 'POST', body, { 'x-centaur-hook': '1', 'x-centaur-hook-version': '0.5.0' }),
    rewrite: () => writeTree(root, sessions),
    detail: async (id) => (await send(`/api/sessions/${id}`, 'GET', undefined, { 'x-centaur-token': 'tok' })).body.stop,
  };
}
// At work: its last record a tool's result, each call to the model one message.
const working = () => fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).tool('Grep', { pattern: 'charge' }, { text: 'a.js' });
const stopPath = (id) => `/api/sessions/${id}/stop`;

// ── taking back a stop a subagent obeyed ─────────────────────────────────────────────────────────────────────────────

test('cancelStop: a stop a subagent already obeyed (agentHits) has gone to the session — taking it back is refused as already applied, and it stays armed for the main turn', () => {
  const state = new State(tmpDir('centaur-stop-'), () => 1_000_000);
  const desk = new Desk({ state, clock: () => 1_000_000 });
  const { stop } = desk.armStop('sess-1', { by: '페이지' });
  desk.stopFor('sess-1', { via: 'PostToolBatch', agentId: 'a1' });
  assert.deepEqual([desk.stopOf('sess-1').status, desk.stopOf('sess-1').agentHits], ['armed', 1], 'the scenario: a subagent took it');
  assert.throws(() => desk.cancelStop('sess-1', stop.id, {}), (err) => err instanceof DeskError && err.code === 'already_applied');
  assert.deepEqual([desk.stopOf('sess-1').status, desk.stopState('sess-1')], ['armed', 'armed']);
  assert.deepEqual(desk.stopFor('sess-1', { via: 'PostToolBatch' }), { id: stop.id, scope: 'main' }, 'still there for the main turn');
});

test('DELETE /api/sessions/:id/stop/:sid after a subagent obeyed the stop: 409 already_applied, the record not cancelled', async (t) => {
  const f = working();
  const e = await towerEnv(t, [f]);
  const { stop } = (await e.api('POST', stopPath(f.id), {})).body;
  const agent = await e.hook({ sessionId: f.id, via: 'PreToolUse', agentId: 'a1b2c3', want: { control: true } });
  assert.deepEqual(agent.body.control.stop, { id: stop.id, scope: 'agent' });
  const back = await e.api('DELETE', `${stopPath(f.id)}/${stop.id}`);
  assert.deepEqual([back.status, back.body.code], [409, 'already_applied']);
  assert.deepEqual([e.desk.stopOf(f.id).status, e.desk.stopOf(f.id).agentHits], ['armed', 1]);
  assert.equal((await e.detail(f.id)).outcome, 'agent');
});

// ── the tab ring of an answer that ends the turn ─────────────────────────────────────────────────────────────────────

test('the tab ring: an answer that ends the turn (continue:false) clears it — at a tool batch\'s end and at a tool call — never the busy ring (Windows Terminal)', () => {
  const WT = { WT_SESSION: 'x' };
  const input = { session_id: '77777777-aaaa-4bbb-8ccc-000000000007' };
  for (const event of ['PostToolBatch', 'PreToolUse', 'Stop']) {
    const out = withSignals(stopOutput(event), { ...input, hook_event_name: event }, event, WT, DEFAULT_CONFIG);
    assert.equal(out.continue, false, event);
    assert.equal(out.terminalSequence, RING.clear, `${event}: the turn ends here`);
  }
  // Not a stop: a tool batch's end goes on working, a tool call says nothing, a subagent's stop moves no ring.
  assert.equal(withSignals(null, { ...input, hook_event_name: 'PostToolBatch' }, 'PostToolBatch', WT, DEFAULT_CONFIG).terminalSequence, RING.busy);
  assert.equal(withSignals(null, { ...input, hook_event_name: 'PreToolUse' }, 'PreToolUse', WT, DEFAULT_CONFIG), null);
  assert.equal(withSignals(stopOutput('PostToolBatch'), { ...input, agent_id: 'a1', hook_event_name: 'PostToolBatch' }, 'PostToolBatch', WT, DEFAULT_CONFIG).terminalSequence, undefined);
  // Off by policy, or outside Windows Terminal: no ring, stop or not.
  assert.equal(withSignals(stopOutput('PostToolBatch'), { ...input, hook_event_name: 'PostToolBatch' }, 'PostToolBatch', {}, DEFAULT_CONFIG).terminalSequence, undefined);
  assert.equal(withSignals(stopOutput('PreToolUse'), { ...input, hook_event_name: 'PreToolUse' }, 'PreToolUse', WT, { ...DEFAULT_CONFIG, terminal: { progress: 'off' } }).terminalSequence, undefined);
});
