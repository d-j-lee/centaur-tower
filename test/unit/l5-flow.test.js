// What a session's subagents sent off the machine (src/core/flow.js): a push or a pull request a subagent's command made
// is in the session's ledger and its since counts, as the session's own is. The index hands the subagents' sending
// commands over (delegatedWork's `sent`, the detail's `sentByAgents`); here they are given by hand, as the index gives them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { sinceOf, decisionsOf, liteOf } from '../../src/core/flow.js';

const MIN = 60_000;

/** A session that delegates in its second turn; its subagent pushes and merges a PR, one push of it fails. */
function delegating() {
  const f = fake().prompt('준비해줘').end('준비했습니다.');
  const seenAt = f.clock + MIN;
  f.tick(10 * MIN).prompt('배포해줘').say('서브에이전트에게 맡깁니다.');
  const at = f.clock + 30_000;
  f.tick(MIN).end('맡겼습니다.');
  const s = load(f);
  const sent = [
    { ts: at, ok: true, denied: false, agentId: 'a1', outbound: [{ kind: 'push', remote: 'origin', branch: 'feat/pay', force: false }] },
    { ts: at + 1000, ok: true, denied: false, agentId: 'a1', outbound: [{ kind: 'push', remote: 'origin', branch: 'feat/pay', force: true }] },
    { ts: at + 2000, ok: false, denied: false, agentId: 'a1', outbound: [{ kind: 'push', remote: 'origin', branch: 'main', force: false }] },
    { ts: at + 3000, ok: true, denied: false, agentId: 'a1', outbound: [{ kind: 'pr_merge', number: 12 }] },
  ];
  return { f, s, seenAt, sent, at };
}

test('decisionsOf: a subagent\'s push and merge are in the session\'s ledger, in the turn they happened in, by time', () => {
  const { s, sent, at } = delegating();
  const story = buildStory(s);
  const out = decisionsOf({ intents: s.intents, story, commands: s.commands, sentByAgents: sent })
    .filter((d) => d.kind === 'push' || d.kind === 'pr').map((d) => [d.kind, d.ref, d.ts, d.line, d.text ?? null, d.n ?? null, d.force ?? false, d.outcome ?? null, d.number ?? null, d.agentId ?? null]);
  assert.deepEqual(out, [
    ['push', 2, at, null, 'feat/pay', 2, true, null, null, 'a1'],
    ['pr', 2, at + 3000, null, null, null, false, 'merged', 12, 'a1'],
  ]);
});

test('liteOf: the ledger takes the detail\'s sentByAgents', () => {
  const { s, sent } = delegating();
  const lite = liteOf({ story: buildStory(s), intents: s.intents, commands: s.commands, sentByAgents: sent });
  assert.deepEqual(lite.decisions.filter((d) => d.kind === 'push' || d.kind === 'pr').map((d) => [d.kind, d.text ?? d.number, d.agentId]), [['push', 'feat/pay', 'a1'], ['pr', 12, 'a1']]);
  assert.equal(lite.sentByAgents, undefined, 'the list itself stays out of the lite detail');
});

test('sinceOf: a subagent\'s pushes and merges after the baseline count, given in extra.sent; a failed one does not', () => {
  const { s, sent, seenAt, at } = delegating();
  assert.deepEqual(sinceOf(s, seenAt, { extra: { runs: [], changes: [], sent } }).outbound, { push: 2, pr: 1 });
  assert.deepEqual(sinceOf(s, at + 1500, { extra: { runs: [], changes: [], sent } }).outbound, { push: 0, pr: 1 }, 'only what came after the baseline');
  assert.deepEqual(sinceOf(s, seenAt).outbound, { push: 0, pr: 0 }, 'without the subagents\' work, the session\'s own');
});

test('the lite detail cuts filesByAgents and says how many there are; the session\'s own counted files stay out of it', () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ path: `f${i}.js`, abs: `/work/shop-api/f${i}.js`, edits: 1, writes: 0, added: 1, removed: 0, last: i, agents: 1 }));
  const lite = liteOf({ story: { turns: [] }, filesByAgents: rows, filesOwn: rows });
  assert.deepEqual([lite.filesByAgents.length, lite.filesByAgentsTotal, 'filesOwn' in lite], [50, 60, false]);
  assert.deepEqual([liteOf({}).filesByAgents, liteOf({}).filesByAgentsTotal], [[], 0], 'a detail without them');
});
