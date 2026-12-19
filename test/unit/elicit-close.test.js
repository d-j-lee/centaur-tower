// An MCP server's request for input (Notification elicitation_dialog / elicitation_url_dialog, D86) once PostToolBatch is
// gone (0.5.3): no tool batch's end closes a scope's wait any more, and the close notifications are document grade only.
// A main Stop, StopFailure or SessionEnd closes every scope's; a scope whose own transcript shows the conversation went on
// after the dialog opened is closed as an answered permission prompt is (promptAnswered).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const MIN = 60_000;

async function indexOf(sessions, now) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  return { index, state, root };
}

test('a subagent\'s MCP dialog with no close, then the main session\'s Stop: every scope\'s wait closes — and so at a main StopFailure and at SessionEnd', async () => {
  for (const [end, extra] of [['Stop', {}], ['StopFailure', { error: 'rate_limit' }], ['SessionEnd', { reason: 'exit' }]]) {
    const f = fake().prompt('go').say('working');
    const { index, state } = await indexOf([f], f.clock + MIN);
    const at = f.clock;
    state.appendEvent(f.id, { ts: at + 1000, event: 'Notification', notification_type: 'elicitation_dialog', agent_id: 'a1' });
    state.appendEvent(f.id, { ts: at + 1500, event: 'Notification', notification_type: 'elicitation_url_dialog', agent_id: 'a2' });
    await index.scan();
    assert.equal((await index.detail(f.id)).hook.elicitSince, at + 1000, `${end}: open before`);
    state.appendEvent(f.id, { ts: at + 2000, event: end, ...extra });
    await index.scan();
    assert.equal((await index.detail(f.id)).hook.elicitSince, null, end);
  }
});

test('a dialog whose scope\'s transcript shows the conversation went on after it — the call it waited on answered, the model writing again — is closed; one whose call still waits stays open, in the detail, the row\'s status and the views', async () => {
  // Main scope: the MCP call that asked has its result and the session wrote on after the dialog opened.
  const went = fake().prompt('이슈를 올려줘').tool('mcp__github__create_issue', { title: 'x' }, { text: 'created', ms: 5000 }).say('올렸습니다. 이어서 봅니다.');
  const asking = fake().prompt('이슈를 올려줘').pending('mcp__github__create_issue', { title: 'x' });
  const callAt = (f) => Date.parse(f.records.find((r) => r.message?.content?.[0]?.type === 'tool_use').timestamp);
  const { index, state } = await indexOf([went, asking], Math.max(went.clock, asking.clock) + 30_000);
  for (const f of [went, asking]) state.appendEvent(f.id, { ts: callAt(f) + 100, event: 'Notification', notification_type: 'elicitation_dialog' });
  await index.scan();
  assert.equal((await index.detail(went.id)).hook.elicitSince, null, 'the conversation went on: answered');
  assert.equal((await index.detail(asking.id)).hook.elicitSince, callAt(asking) + 100, 'its call still waits');
  const row = (id) => index.overview().sessions.find((r) => r.id === id);
  assert.notEqual(row(went.id).status.reason, 'elicitation');
  assert.deepEqual([row(asking.id).status.state, row(asking.id).status.reason], ['needs_you', 'elicitation']);
});

test('a subagent\'s dialog whose own transcript shows it went on is closed; while its call waits it stays open', async () => {
  let sub = null;
  const f = fake().prompt('조사해줘').agent({ type: 'general-purpose', description: '이슈 정리', background: true, build: (s) => { sub = s; s.pending('mcp__github__create_issue', { title: 'x' }); } }).say('기다립니다.');
  const agentId = f.agents[0].agentId;
  const asked = Date.parse(sub.records.at(-1).timestamp) + 100;
  const { index, state, root } = await indexOf([f], f.clock + 30_000);
  state.appendEvent(f.id, { ts: asked, event: 'Notification', notification_type: 'elicitation_dialog', agent_id: agentId });
  await index.scan();
  assert.equal((await index.detail(f.id)).hook.elicitSince, asked, 'its call still waits');
  // The call is answered and the subagent writes on.
  const use = sub.records.at(-1).message.content[0];
  sub.tick(2000);
  const r = sub.base('user');
  r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.id, content: 'created', is_error: false }] };
  sub.records.push(r);
  sub.say('올렸습니다.');
  writeTree(root, [f]);
  await index.scan();
  assert.equal((await index.detail(f.id)).hook.elicitSince, null);
});
