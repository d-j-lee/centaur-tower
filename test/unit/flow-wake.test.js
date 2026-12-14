// src/core/flow.js and a wake (D93): the turn index, the counts since the human last looked and the ledger of decisions
// say a turn the tower woke as the tower's (wake 'tower') — never the human's prompt — and a directive handed to a wake
// waiter as the desk says it: 'woken' (a turn opened, its marker not seen in the record yet: inferred, C25) and
// 'unconfirmed' (no sign of either: for the human to send again) are never 'delivered' (CHARTER P4).
//
// The desk's statuses and fields are assumed as the W4 seam I1 builds them (P9a's, the same wave): pending → claimed
// (via 'Wake') → woken → delivered (via 'Wake'), and unconfirmed. Which record carries a wake's reminder into the
// transcript has not been measured: these fixtures put it in a plain user record (추정), known by its words (story.js
// isWakeText).
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { turnIndex, foldAuto, decisionsOf, sinceOf, fleetSince, liteOf } from '../../src/core/flow.js';
import { wakeText } from '../../src/core/wake.js';

const P = '/work/shop-api/';
const MIN = 60_000;
const edit = (file) => ({ file_path: `${P}${file}`, old_string: 'a', new_string: 'b' });

/** A human turn, the human looks, then the tower wakes the resting session with a directive and it works on it. */
function wokenSession() {
  const f = fake().prompt('결제 고쳐줘').tool('Edit', edit('pay.js')).end('고쳤습니다.');
  const seenAt = f.clock + MIN;
  f.tick(10 * MIN).promptRaw(wakeText([{ id: 'dw1', text: '세금은 따로 계산해' }], null)).tool('Edit', edit('tax.js')).end('세금을 나눴습니다.');
  return { f, s: load(f), seenAt };
}

test('turnIndex: a turn the tower woke is a row of its kind, not the human\'s — and the lite row words it from its kind', () => {
  const { s } = wokenSession();
  const rows = turnIndex(buildStory(s), { commands: s.commands });
  assert.deepEqual(rows.map((r) => [r.n, r.human, r.wake]), [[1, true, null], [2, false, 'tower']]);
  const lite = liteOf({ id: s.id, story: buildStory(s), commands: s.commands, intents: s.intents, directives: [], approvalsDecided: [] });
  const row = lite.story.index.find((r) => r.n === 2);
  assert.equal(row.wake, 'tower');
  assert.equal(row.human, undefined, 'not a human turn');
  assert.equal(row.prompt, undefined, 'the page words it from its kind (the stand-in prompt is not sent)');
});

test('sinceOf: a turn the tower woke counts among the automatic turns, under its own kind, never as the human\'s; fleetSince sums it', () => {
  const { s, seenAt } = wokenSession();
  const since = sinceOf(s, seenAt);
  assert.deepEqual(since.turns, { human: 0, auto: { ci_review: 0, monitor: 0, restart: 0, task_done: 0, peer: 0, tower: 1, other: 0 } });
  // A wake event the session model names 'tower' counts the same.
  const g = load(fake().prompt('go').end('ok'));
  g.events.push({ k: 'W', l: 50, t: g.lastTs + 5 * MIN, wake: 'tower', status: null });
  assert.equal(sinceOf(g, g.lastTs).turns.auto.tower, 1);
  assert.equal(fleetSince([{ since }, { since: sinceOf(g, g.lastTs) }]).turns.auto.tower, 2);
});

test('decisionsOf: a directive the desk says woken comes to "woken", one unconfirmed to "unconfirmed" — never "delivered" — and one a wake handed over says so (via Wake)', () => {
  const { s } = wokenSession();
  const story = buildStory(s);
  const d = (status, o = {}) => ({ id: `d-${status}`, text: `${status} 지시`, status, when: 'now', queuedAt: 1, via: 'Wake', claimedAt: 2, ...o });
  const directives = [d('woken', { wakeAt: 2 }), d('unconfirmed'), d('claimed'), d('delivered', { deliveredAt: 3 }), { id: 'd-hook', text: '훅으로', status: 'delivered', when: 'now', via: 'PostToolBatch', deliveredAt: 4 }];
  const rows = decisionsOf({ intents: s.intents, story, directives, approvalsDecided: [] });
  const of = (id) => rows.find((r) => r.id === id);
  assert.deepEqual([of('d-woken').outcome, of('d-woken').via], ['woken', 'Wake']);
  assert.deepEqual([of('d-unconfirmed').outcome, of('d-unconfirmed').via], ['unconfirmed', 'Wake']);
  assert.deepEqual([of('d-claimed').outcome, of('d-claimed').via], ['claimed', 'Wake']);
  assert.deepEqual([of('d-delivered').outcome, of('d-delivered').via], ['delivered', 'Wake']);
  // Any other hook point's row is as it was: no via.
  assert.equal(Object.hasOwn(of('d-hook'), 'via'), false);
  assert.equal(of('d-hook').outcome, 'delivered');
});

test('decisionsOf: a wake\'s reminder is no prompt row of the human\'s, even where the session model kept it as an intent; the directive it carried is the row', () => {
  const { s } = wokenSession();
  const story = buildStory(s);
  // The session model as it stands may count the reminder as a prompt (session.js reads no wake): the ledger does not.
  const intents = [...s.intents, { n: 9, line: 5, ts: 1, text: wakeText([{ id: 'dw1', text: '세금은 따로 계산해' }], null) }];
  const rows = decisionsOf({ intents, story, directives: [{ id: 'dw1', text: '세금은 따로 계산해', status: 'woken', when: 'now', via: 'Wake', queuedAt: 1 }], approvalsDecided: [] });
  assert.deepEqual(rows.filter((r) => r.kind === 'prompt').map((r) => r.text), ['결제 고쳐줘']);
  const dir = rows.filter((r) => r.kind === 'directive');
  assert.deepEqual(dir.map((r) => [r.id, r.outcome, r.ref]), [['dw1', 'woken', 2]], 'one row, the desk\'s word, in the turn the wake opened');
});

test('foldAuto: a turn the tower woke is never folded into a run of automatic turns — it holds the human\'s directives — and it breaks a run as a human turn does', () => {
  const wake = (f, id) => f.promptRaw(wakeText([{ id, text: `지시 ${id}` }], null)).end(`${id} 했습니다.`);
  // A CI review's turn, then a turn the tower woke: neither is folded (the lone CI turn stays, as any lone one does).
  const one = fake().prompt('a').end('b').wake('remote').end('c');
  wake(one.tick(MIN), 'dA');
  const s1 = load(one);
  const rows1 = foldAuto(turnIndex(buildStory(s1), { commands: s1.commands }));
  assert.deepEqual(rows1.map((r) => (r.auto ? ['auto', r.byKind] : [r.n, r.wake])), [[1, null], [2, 'ci_review'], [3, 'tower']]);
  // Two automatic turns, a turn the tower woke, two more: the run is cut there, as by a human turn, and no fold counts it.
  const two = fake().prompt('a').end('b').wake('remote').end('c').wake('task').end('d');
  wake(two.tick(MIN), 'dB').wake('remote').end('e').wake('peer').end('f');
  const s2 = load(two);
  const rows2 = foldAuto(turnIndex(buildStory(s2), { commands: s2.commands }));
  assert.deepEqual(rows2.map((r) => (r.auto ? ['auto', r.from, r.to] : [r.n, r.wake])), [[1, null], ['auto', 2, 3], [4, 'tower'], ['auto', 5, 6]]);
  assert.ok(rows2.every((r) => !r.auto || !Object.hasOwn(r.byKind, 'tower')), 'no fold counts a turn the tower woke');
  // Two the tower woke in a row: each its own row.
  const three = fake().prompt('a').end('b');
  wake(wake(three.tick(MIN), 'dC').tick(MIN), 'dD');
  const s3 = load(three);
  assert.deepEqual(foldAuto(turnIndex(buildStory(s3), { commands: s3.commands })).map((r) => (r.auto ? 'auto' : [r.n, r.wake])), [[1, null], [2, 'tower'], [3, 'tower']]);
});
