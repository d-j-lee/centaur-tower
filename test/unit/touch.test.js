// Selection belongs to a source and to a single session or project, never to a label or a grid position.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OPTIONS, parseArgs } from '../../src/cli/args.js';
import { runTower } from '../../src/cli/tower.js';
import { cardsOf, orderOf, inLane, nextDecision, slotsOf, slotFor, gridOf, bridgeLive, touchKey, markOf, changeOf, nudgeOf, supportsKey } from '../../web/js/touch-model.js';

const row = (id, state, attention = [], more = {}) => ({
  id, label: 'same', status: { state, basis: 'observed' }, attention, activity: {}, ...more,
});
const now = 1_999_000;
const p = { ref: 'one', rev: 'first', label: 'same', provider: 'codex', phase: 'approval', activity: 'term',
  signal: 'approval', lane: 'decide', until: now + 5000, changes: 2, more: 2, secondary: ['account', 'failed'], tasks: 2, reserved: 1, workers: 3 };
const gate = { sessionId: 'two', id: 'gate1', deadline: now + 8000, head: 'hello' };
const overview = { sessions: [
  row('one', 'working', [{ code: 'error_loop', level: 2, n: 3 }]),
  row('two', 'working'), row('three', 'your_turn', [], { status: { state: 'your_turn', reason: 'turn_done' }, unread: true, evidence: 'stale' }),
  row('four', 'needs_you', [{ code: 'question', level: 3 }]),
  row('five', 'idle'), row('six', 'working'),
], approvals: [gate, { ...gate, id: 'gate2', deadline: now + 15000 }] };

test('a timed approval outranks an untimed question, failures, unchecked reports and work, without conflating sources', () => {
  const cards = cardsOf(overview, [p], now);
  assert.deepEqual(cards.map(c => c.key), ['w:one', 't:two', 't:four', 't:one', 't:three', 't:six', 't:five']);
  assert.equal(cards[1].asks.length, 2);
  assert.equal(cards[1].until, now + 8000);
  assert.equal(cards.filter(c => inLane(c, 'decide')).length, 3);
  assert.equal(cards.filter(c => inLane(c, 'check')).length, 2);
  assert.equal(cards.filter(c => inLane(c, 'report')).length, 1);
  assert.equal(nextDecision(cards, 't:two'), 't:four');
  assert.equal(nextDecision(cards, 't:four'), 'w:one');
  assert.equal(nextDecision(cards, 't:one'), 'w:one');
  assert.equal(nextDecision([], null), null);
});

test('a pin or a new sort cannot redirect a tap, and a disappearing target has no fallback', () => {
  const cards = cardsOf(overview, [p], now);
  const first = orderOf(cards, [], ['t:one']);
  assert.equal(first[0], 't:one');
  const changed = cardsOf({ ...overview, sessions: [row('new', 'needs_you'), ...overview.sessions.slice(1)] }, [], now);
  assert.deepEqual(orderOf(changed, first, ['t:one']), [...first.slice(2), 't:new']);
  assert.equal(orderOf(changed, [], [])[0], 't:two');
  assert.equal(inLane(cards[0], 'pins', ['t:one']), false);
  assert.equal(inLane(cards[3], 'pins', ['t:one']), true);
});

test('expired requests never appear as actionable deadlines, and unknown or unproven state does not become success', () => {
  const cards = cardsOf(overview, [p], now + 16000);
  assert.equal(cards.some(c => c.key === 'w:one'), false);
  assert.equal(cards.find(c => c.key === 't:two').asks.length, 0);
  const [held] = cardsOf({}, [{ ...p, phase: 'held', lane: 'decide', signal: 'account', until: null }], now);
  assert.equal(held.lane, 'decide');
  const [review] = cardsOf({}, [{ ...p, phase: 'idle', lane: 'watch', signal: null, activity: 'review', until: null }], now);
  assert.equal(inLane(review, 'report'), true);
  assert.deepEqual(cardsOf(null, [], now), []);
});

test('a timed-out link and a clock discontinuity invalidate Weave targets', () => {
  const good = { connected: true, at: now, projects: [p] };
  assert.equal(bridgeLive(good, now + 5999), true);
  assert.equal(bridgeLive(good, now + 6000), false);
  assert.equal(bridgeLive(good, now - 50), false);
  assert.equal(bridgeLive({ ...good, connected: false }, now), false);
  assert.equal(bridgeLive(null, now), false);
});

test('action layouts accept fixed actions or versioned pool references, never arbitrary programs or stale snippets', () => {
  const pool = [{ id: 'mine', rev: 2, snippet: true, text: '내 문구' }];
  const ref = { id: 'mine', rev: 2 };
  const layout = slotsOf(['verify', '__proto__', 'powershell.exe', ref, { id: 'a', rev: 1, text: 'not stored' }]);
  assert.equal(layout.length, 9);
  assert.equal(layout[0], 'verify');
  assert.equal(layout.includes('powershell.exe'), false);
  assert.equal(layout.includes('__proto__'), false);
  assert.equal(JSON.stringify(layout).includes('not stored'), false);
  assert.equal(slotFor(ref, pool)?.text, '내 문구');
  assert.equal(slotFor(ref, [{ ...pool[0], rev: 3 }]), null);
  assert.equal(slotFor(ref, [{ ...pool[0], snippet: false }]), null);
  assert.equal(slotFor(ref, []), null);
  assert.deepEqual(slotsOf({ length: 9 }), slotsOf(null));
});

test('hardware sizes, Korean IME and long presses', () => {
  for (const [w, h, n] of [[2560, 720, 8], [2048, 576, 6], [1707, 480, 6], [1280, 360, 4], [1280, 265, 2]]) {
    assert.equal(gridOf(w, h, false).size, n, w + '×' + h);
  }
  for (const [w, h, n] of [[2560, 720, 10], [2048, 576, 10], [1707, 480, 8], [1280, 360, 6], [1280, 265, 4]]) {
    assert.equal(gridOf(w, h).size, n, w + '×' + h);
  }
  assert.ok(gridOf(350, 710).size > 0);
  assert.equal(touchKey({ key: '1' }), 0);
  assert.equal(touchKey({ key: '9' }), 8);
  for (const mod of ['isComposing', 'repeat', 'ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'defaultPrevented']) {
    assert.equal(touchKey({ key: '1', [mod]: true }), -1);
  }
  assert.equal(touchKey({ key: '1', keyCode: 229 }), -1);
});

test('a touch start stays in the usual one-use link, including launcher and demo', async () => {
  for (const command of ['tower', 'demo']) {
    assert.deepEqual(parseArgs(['--touch'], OPTIONS[command]), { _: [], touch: true });
  }
  const launches = [];
  for (const auth of [true, false]) {
    const app = await runTower({ demo: true, quiet: true, auth, port: 0, open: true, touch: true, launch: url => launches.push(url) });
    try {
      const url = launches.shift();
      if (!auth) {
        assert.equal(url, app.base + '/#/touch');
        continue;
      }
      const at = url => new URLSearchParams(new URL(url).hash.slice(1));
      assert.equal(at(url).get('next'), '/touch');
      assert.ok(at(url).get('ticket'));
      assert.ok(!url.includes(app.token));
      assert.ok(at(app.url).get('ticket') !== at(url).get('ticket'));
    } finally { await app.stop(); }
  }
});

test('a return to the screen compares important transitions, not every tool call or unread counter', () => {
  const cards = cardsOf(overview, [p], now);
  const baseline = markOf(cards);
  assert.deepEqual(cards.map(c => changeOf(c, baseline)), cards.map(() => null));
  const focus = cards.find(c => c.key === 't:six');
  assert.equal(changeOf(focus, null), null);
  const edited = attrs => ({ ...focus, row: { ...focus.row, ...attrs } });
  assert.equal(changeOf(edited({ lastTs: now, context: { pct: 34 }, intent: 'private', counts: { tools: 90 } }), baseline), null);
  assert.equal(changeOf(edited({ context: { pct: 90 } }), baseline), 'context');
  assert.equal(changeOf(edited({ evidence: 'failing' }), baseline), 'checks');
  assert.equal(changeOf(edited({ agents: { failed: 1 } }), baseline), 'issue');
  assert.equal(changeOf({ ...focus, key: 't:new' }, baseline), 'new');
  assert.equal(changeOf({ ...cards[1], asks: [{ ...gate, id: 'other' }] }, baseline), 'requests');
  assert.equal(changeOf({ ...cards[0], project: { ...p, changes: 7 } }, baseline), null);
  assert.equal(changeOf({ ...cards[0], project: { ...p, rev: 'new' } }, baseline), 'weave');
  assert.ok(!JSON.stringify([...baseline]).includes('hello'));
  assert.ok(!JSON.stringify([...baseline]).includes('same'));
});

test('the AI suggestion has a visible cause and never moves or fires a key', () => {
  const cards = cardsOf(overview, [p], now);
  assert.equal(nudgeOf(cards[0]), 'danger');
  assert.equal(nudgeOf(cards[2]), 'options');
  assert.equal(nudgeOf(cards[3]), 'repro');
  assert.equal(nudgeOf(cards[4]), 'verify');
  assert.equal(nudgeOf({ row: { context: { pct: 87 } } }), 'trim');
  assert.equal(nudgeOf(null), null);
  assert.deepEqual(slotsOf(['commands', 'term', 'tasks', 'flight']).slice(0, 4), ['commands', 'term', 'tasks', 'flight']);
  assert.equal(supportsKey(cards[1], 'term'), false);
  assert.equal(supportsKey(cards[0], 'commands'), false);
  assert.equal(supportsKey(cards[0], 'flight'), true);
  assert.equal(supportsKey(cards[1], 'tasks'), true);
  assert.equal(supportsKey(cards[0], 'tasks'), true);
  assert.equal(supportsKey(cards[0], 'reviewPermission'), false);
});

test('only a gate past its deadline leaves the decision list; the same row can still have its own question', () => {
  const approval = { status: { state: 'needs_you', reason: 'approval' } };
  const old = { ...gate, deadline: now - 1 };
  const data = { sessions: [row('two', 'needs_you', [{ code: 'approval', level: 3 }], approval)], approvals: [old] };
  const [gone] = cardsOf(data, [], now);
  assert.equal(gone.lane, 'check');
  assert.equal(gone.expired, true);
  assert.equal(gone.signal, null);
  assert.equal(nextDecision([gone], null), null);
  assert.equal(cardsOf({ ...data, approvals: [old, gate] }, [], now)[0].lane, 'decide');
  const [ask] = cardsOf({ ...data, sessions: [row('two', 'needs_you', [{ code: 'question', level: 3 }])] }, [], now);
  assert.equal(ask.lane, 'decide');
});

test('a global hook warning belongs to the tower and cannot turn every card into an incident', () => {
  const [a] = cardsOf({ sessions: [row('s', 'working')] }, [], now);
  const [b] = cardsOf({ sessions: [{ ...a.row, hookErrorsGrew: true }] }, [], now);
  assert.equal(b.lane, 'watch');
  assert.equal(changeOf(b, markOf([a])), null);
});

test('a failed stop is urgent even during work, and an unhooked instruction cannot look delivered', () => {
  const plain = row('run', 'working');
  const watch = data => cardsOf({ sessions: [{ ...plain, ...data }] }, [], now)[0];
  const first = watch({ stop: 'armed' });
  const miss = watch({ stop: 'armed', stopNote: 'unreached' });
  assert.equal(miss.lane, 'check');
  assert.equal(changeOf(miss, markOf([first])), 'issue');
  assert.equal(nudgeOf(miss), null);
  assert.equal(watch({ directivesPending: 2, hooked: false }).lane, 'check');
  assert.equal(watch({ directivesPending: 2, hooked: true }).lane, 'watch');
});

test('an unread interruption, limit, failed or silent turn is a check, never a fresh report', () => {
  const turn = (reason, noReport, unread = true) => cardsOf({ sessions: [
    row('turn', 'your_turn', [{ code: 'review', level: 1 }], { status: { state: 'your_turn', reason, noReport }, unread }),
  ] }, [], now)[0];
  for (const reason of ['interrupted', 'rate_limited', 'turn_failed', 'limit_lifted', 'turn_done']) {
    const c = turn(reason, reason === 'turn_done');
    assert.equal(inLane(c, 'report'), false, reason);
    assert.equal(inLane(c, 'check'), true, reason);
    assert.notEqual(nudgeOf(c), 'audit');
  }
  assert.equal(inLane(turn('turn_done', false), 'report'), true);
  assert.equal(inLane(turn('turn_done', false, false), 'report'), false);
  assert.equal(inLane(turn('turn_done', true, false), 'check'), false);
});

test('running helpers remain visible beside another Weave signal', () => {
  const [c] = cardsOf({}, [{ ...p, phase: 'idle', lane: 'check', signal: 'validation', workers: 1, until: null }], now);
  assert.equal(inLane(c, 'working'), true);
  assert.equal(inLane(c, 'check'), true);
});
