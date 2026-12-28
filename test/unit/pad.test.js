import test from 'node:test';
import assert from 'node:assert/strict';
import { peersOf, orderedPad, targetOf, sameTarget, nextCall, watchOpen, recallPad } from '../../web/js/pad-model.js';

const r = (id, state) => ({ id, label: 'same', status: { state } });
const q = (id, sessionId, deadline, kind) => ({ id, sessionId, requestedAt: 1, deadline, kind });
const slots = [r('one', 'working'), r('two', 'needs_you'), r('three', 'your_turn'), r('four', 'idle')];
const asks = [q('a', 'one', 60), q('b', 'four', 45, 'question'), q('c', 'four', 30, 'plan'), q('d', 'two', 20, 'other')];

test('an actionable request is picked by deadline, never by project name, unknown kind or age alone', () => {
  const list = orderedPad(slots, asks, 10);
  assert.deepEqual(list.map((s) => s.row.id), ['four', 'one', 'two', 'three']);
  assert.deepEqual(list[0].requests.map((a) => a.id), ['c', 'b']);
  assert.equal(list[2].requests.length, 0);
  assert.equal(nextCall(list, 'four'), 'one');
  assert.equal(nextCall(list, 'two'), 'four');
  assert.equal(nextCall(list, 'unlisted'), 'four');
  assert.equal(nextCall(orderedPad(slots, [], 50), 'two'), null);
  assert.deepEqual(orderedPad(slots, asks, 60).flatMap((s) => s.requests), []);
  assert.equal(slots[0].id, 'one');
  assert.equal(asks[0].id, 'a');
});

test('a hand on a review stays on the same request and session, including its dates and kind', () => {
  const pinned = targetOf(asks[1]);
  assert.ok(sameTarget(pinned, { ...asks[1] }, 44));
  assert.ok(!sameTarget(pinned, asks[1], 45));
  for (const replacement of [null, asks[2], ...Object.keys(pinned).map((k) => ({ ...asks[1], [k]: 'different' }))])
    assert.ok(!sameTarget(pinned, replacement, 11));
  assert.ok(!sameTarget(null, asks[0], 3));
  assert.equal(targetOf({ ...asks[0], extra: 'not copied' }).kind, 'gate');
  assert.equal(targetOf(asks[3]), null);
});

test('watching is opt-in, ends on either clock and cannot outlive a clock reversal', () => {
  const began = { wall: 200, tick: 100 };
  assert.ok(!watchOpen(null, 200, 100));
  assert.ok(watchOpen(began, 200, 100));
  assert.ok(!watchOpen(began, 199, 100));
  assert.ok(!watchOpen(began, 201, 99));
  assert.ok(!watchOpen(began, 900200, 101));
  assert.ok(!watchOpen(began, 201, 900100));
});

test('returning to the console preserves an explicit target or reports it gone', () => {
  assert.equal(recallPad('absent', [{ row: slots[0] }]), 'absent');
  assert.equal(recallPad(null, [{ row: slots[1] }]), 'two');
  assert.equal(recallPad(null, []), null);
});

test('a checkpoint remembers only identities, counters and outcomes, and reports net changes without marking a session seen', async () => {
  const { checkpoint, changesSince } = await import('../../web/js/pad-model.js');
  const sample = { ...slots[0], lastTs: 3, intent: 'private goal', cwd: '/private', evidence: 'verified',
    counts: { edits: 4, tools: 7, errors: 1 }, directivesPending: 1 };
  const initial = orderedPad([sample], [{ ...asks[0], head: 'private command' }], 10);
  const before = checkpoint(initial, 10);
  assert.equal(before.at, 10);
  assert.doesNotMatch(JSON.stringify([...before.rows]), /private/);
  assert.equal(changesSince(initial[0], before), null);
  sample.counts.edits++;
  sample.counts.tools += 5;
  sample.evidence = 'stale';
  sample.status = slots[1].status;
  sample.directivesPending = 0;
  const changed = changesSince(orderedPad([sample], [q('new', 'one', 50)], 20)[0], before);
  assert.deepEqual(changed, { arrived: 1, left: 1, state: 'working', evidence: 'verified', edits: 1, tools: 5, pending: -1 });
  assert.deepEqual(changesSince({ row: slots[2], requests: [] }, before), { fresh: true });
  assert.deepEqual(changesSince({ row: { ...sample, counts: { edits: 0, tools: 0 } }, requests: [] }, before),
    { left: 1, state: 'working', evidence: 'verified', recounted: true, pending: -1 });
  assert.equal(before.rows.get('one').edits, 4);
});

test('an observed question cannot silently become an approvable request, nor a lost check a pass', async () => {
  const { checkpoint, changesSince, needsProof } = await import('../../web/js/pad-model.js');
  const base = { ...slots[1], evidence: 'na', lastTs: 1, counts: { tools: 2, edits: 0 } };
  const before = checkpoint(orderedPad([base], [], 10), 10);
  assert.equal(needsProof(base), false);
  assert.equal(needsProof({ ...base, evidence: 'failing' }), true);
  assert.equal(needsProof({ ...base, evidence: 'stale' }), true);
  assert.equal(needsProof({ ...base, evidence: 'none' }), true);
  assert.deepEqual(changesSince({ row: { ...base, lastTs: 2 }, requests: [] }, before), { activity: true });
  assert.equal(changesSince({ row: { ...base, lastTs: 2 }, requests: [] }, null), null);
  assert.deepEqual(changesSince({ row: base, requests: [q('a', 'two', 20, 'question')] }, before), { arrived: 1 });
});

test('compare only explicit working folders in the same partition, using the latest recorded location', () => {
  const row = { id: 'here', cwd: '/src', resume: { cwd: '/src/a' }, partition: 'one' };
  const match = { row: { ...row, id: 'peer', cwd: '/elsewhere' }, change: { edits: 2 } };
  const list = [{ row }, match,
    { row: { ...row, id: 'other', partition: 'two' } },
    { row: { ...row, id: 'away', resume: { cwd: '/src/b' } } },
    { row: { ...row, id: 'child', resume: { cwd: '/src/a/.claude/worktrees/try' } } },
    { row: { ...row, id: 'alias', resume: { cwd: '/src/A' } } },
    { row: { ...row, id: 'unknown', partition: null } },
    { row: { id: 'unlisted' }, unlisted: true }];
  assert.deepEqual(peersOf(row, list), [match]);
  assert.deepEqual(peersOf(null, list), []);
  assert.deepEqual(peersOf({ ...row, partition: null }, list), []);
  assert.deepEqual(peersOf({ id: 'lost', partition: 'one' }, [{ row: { id: 'missing', partition: 'one' } }]), []);
});
