import test from 'node:test';
import assert from 'node:assert/strict';
import { T0 } from '../helpers.js';
import { LEVELS, LOCKED_LEVEL, OPEN_LEVEL, KINDS, ACTION_KIND, CELLS, REST_WHY, DOWN_WHY, cellOf, effectiveLevel, loweredCount, restartGauge, offGauge, widens, checkGauge, selfLowering } from '../../src/core/pilot/gauge.js';

// The gauge's table, AP 0 … AP 4, written out once more here: a change to a cell is a change to this file too. At AP 0 the pilot notifies nothing (the tower's deterministic briefing is the tower's, not the pilot's): refuse.
const TABLE = {
  read: ['refuse', 'apply', 'apply', 'apply', 'apply'],
  notify: ['refuse', 'apply', 'apply', 'apply', 'apply'],
  draft: ['refuse', 'draft', 'draft', 'draft', 'draft'],
  judge: ['refuse', 'refuse', 'refuse', 'refuse', 'refuse'],
  restrict: ['refuse', 'draft', 'ask', 'apply', 'apply'],
  steer: ['refuse', 'draft', 'ask', 'apply', 'apply'],
  open: ['refuse', 'draft', 'ask', 'apply', 'apply'],
  delegate: ['refuse', 'draft', 'ask', 'ask', 'ask'],
  goal: ['refuse', 'draft', 'draft', 'draft', 'draft'],
  raise: ['refuse', 'apply', 'apply', 'apply', 'apply'],
  lower: ['refuse', 'apply', 'apply', 'apply', 'apply'],
  allow: ['refuse', 'refuse', 'refuse', 'refuse', 'refuse'],
};
const g = (over = {}) => ({ ...restartGauge(T0), ...over });

test('gauge: the table — twelve kinds × five levels, cell for cell', () => {
  assert.deepEqual([...KINDS], Object.keys(TABLE));
  assert.deepEqual([...LEVELS], [0, 1, 2, 3, 4]);
  assert.deepEqual([...CELLS], ['refuse', 'shadow', 'draft', 'ask', 'apply']);
  for (const kind of KINDS) for (const level of LEVELS) assert.equal(cellOf(kind, level), TABLE[kind][level], `${kind}@${level}`);
});

test('gauge: judging is a shadow at AP 1–3 only with the shadow on, refused at AP 4 (locked); waking is on no level\'s menu until a version opens it', () => {
  assert.deepEqual(LEVELS.map((l) => cellOf('judge', l, { shadowOn: true })), ['refuse', 'shadow', 'shadow', 'shadow', 'refuse']);
  assert.deepEqual(LEVELS.map((l) => cellOf('steer', l, { action: 'wake' })), ['refuse', 'refuse', 'refuse', 'refuse', 'refuse']);
  assert.deepEqual(LEVELS.map((l) => cellOf('steer', l, { action: 'wake', wakeOpen: true })), TABLE.steer);
  assert.equal(cellOf('steer', 3, { action: 'note' }), 'apply');
});

test('gauge: a kind it does not know, a level outside 0–4 or not whole — refused', () => {
  for (const [kind, level] of [['robot', 3], ['read', 5], ['read', -1], ['read', 1.5], ['read', '1']]) assert.equal(cellOf(kind, level), 'refuse', `${kind}@${level}`);
});

test('gauge: every menu action has its kind', () => {
  assert.deepEqual(ACTION_KIND, {
    fleet: 'read', session: 'read', journal: 'read', direction: 'read', brief: 'notify', readback: 'notify', plan: 'notify',
    draft: 'draft', answer: 'draft', hold: 'restrict', halt: 'restrict', stop: 'restrict', note: 'steer', recheck: 'steer', wake: 'steer',
    open: 'open', codex: 'delegate', propose: 'goal', ask: 'raise', lower: 'lower',
  });
});

test('gauge: lowering stacks as the smallest — level 3, steering lowered to 2, one session to 1', () => {
  const x = g({ level: 3, lower: { steer: 2 }, sessions: { s1: 1 } });
  assert.deepEqual([
    effectiveLevel(x, { kind: 'steer', sessionId: 's1' }), effectiveLevel(x, { kind: 'steer', sessionId: 's2' }),
    effectiveLevel(x, { kind: 'restrict', sessionId: 's2' }), effectiveLevel(x, { kind: 'restrict', sessionId: 's1' }), effectiveLevel(x),
  ], [1, 2, 3, 1, 3]);
  assert.equal(loweredCount(x), 2);
  assert.equal(effectiveLevel({ level: 'x' }), 0, 'a gauge that is not one is AP 0');
});

test('gauge: a gauge whose lower or sessions is not a map — null, missing, a list, a word — is AP 0 for every kind and session, holds nothing below it, and leaving it is a raise; a lowering that is not a level is AP 0 for its kind', () => {
  for (const bad of [{ lower: null }, { sessions: null }, { lower: undefined }, { sessions: [] }, { lower: 'steer' }]) {
    const x = g({ level: 3, lower: { steer: 2 }, sessions: { s1: 1 }, ...bad });
    const what = JSON.stringify(bad);
    assert.deepEqual([effectiveLevel(x), effectiveLevel(x, { kind: 'read' }), effectiveLevel(x, { sessionId: 's2' })], [0, 0, 0], what);
    assert.equal(loweredCount(x), 0, what);
    assert.equal(widens(x, g({ level: 3 })), true, what);
  }
  const noLower = g({ level: 3 });
  delete noLower.lower;
  assert.equal(effectiveLevel(noLower), 0, 'a gauge with no lower at all');
  assert.deepEqual([effectiveLevel(null), effectiveLevel(undefined), effectiveLevel('AP 3')], [0, 0, 0], 'no gauge');
  const odd = g({ level: 3, lower: { steer: 'x', open: 7 }, sessions: { s1: null } });
  assert.deepEqual([effectiveLevel(odd, { kind: 'steer' }), effectiveLevel(odd, { kind: 'open' }), effectiveLevel(odd, { sessionId: 's1' }), effectiveLevel(odd, { kind: 'read' })], [0, 0, 0, 3]);
});

test('gauge: options given as null are no options — a cell and a level as with none', () => {
  assert.deepEqual([cellOf('read', 1, null), cellOf('judge', 2, null), cellOf('steer', 3, null)], ['apply', 'refuse', 'apply']);
  assert.deepEqual([effectiveLevel(g({ level: 3, lower: { steer: 2 } }), null), effectiveLevel(g({ level: 2 }), undefined)], [3, 2]);
});

test('gauge: checkGauge gives a new gauge of its own fields only — keys it does not know dropped, no map shared with what it was given, a session named __proto__ kept as an own key and the prototype untouched', () => {
  const given = JSON.parse('{"level":3,"lower":{"steer":1},"sessions":{"__proto__":1},"rest":{"why":"talk","until":null},"by":"human","at":1,"why":"set","extra":true}');
  const { ok, gauge } = checkGauge(given);
  assert.equal(ok, true);
  assert.deepEqual(Object.keys(gauge), ['level', 'lower', 'sessions', 'rest', 'by', 'at', 'why']);
  assert.ok(gauge !== given && gauge.lower !== given.lower && gauge.sessions !== given.sessions && gauge.rest !== given.rest);
  assert.ok(Object.hasOwn(gauge.sessions, '__proto__') && Object.getPrototypeOf(gauge.sessions) === Object.prototype);
  assert.deepEqual([effectiveLevel(gauge, { sessionId: '__proto__' }), effectiveLevel(gauge, { sessionId: 'toString' })], [1, 3]);
  assert.deepEqual(checkGauge(JSON.parse('{"level":3,"lower":{"__proto__":1},"sessions":{},"rest":null,"by":"human","at":1,"why":"set"}')), { ok: false, why: 'lower' }, 'a kind named __proto__ is no kind');
});

test('gauge: kinds and sessions only lower — a lowering at or above the level, a kind it does not know, a session id too long, a level not whole, a rest it does not know, a setter that is not one, are refused', () => {
  const base = g({ level: 3 });
  assert.deepEqual(checkGauge(g({ level: 3, lower: { steer: 2 }, sessions: { s1: 1 } })), { ok: true, gauge: g({ level: 3, lower: { steer: 2 }, sessions: { s1: 1 } }) });
  for (const bad of [{ ...base, lower: { steer: 4 } }, { ...base, lower: { steer: 3 } }, { ...base, lower: { robot: 1 } }, { ...base, sessions: { ['x'.repeat(129)]: 1 } },
    { ...base, level: 5 }, { ...base, level: '3' }, { ...base, rest: { why: 'nap', until: null } }, { ...base, by: 'session' }, { ...base, at: 'now' }, { ...base, why: 'Restart!' }, null, 'AP 3']) {
    assert.equal(checkGauge(bad).ok, false, JSON.stringify(bad));
  }
});

test('gauge: a rest leaves the level as it is — six reasons, none of them a level', () => {
  assert.deepEqual([...REST_WHY], ['budget', 'limit', 'runtime', 'model', 'switch', 'talk']);
  const x = g({ level: 2, lower: { steer: 1 } });
  const resting = { ...x, rest: { why: 'budget', until: T0 + 3_600_000 } };
  assert.equal(checkGauge(resting).ok, true);
  assert.deepEqual([effectiveLevel(resting, { kind: 'steer' }), effectiveLevel(resting)], [1, 2]);
  assert.equal(widens(x, resting), false);
});

test('gauge: a restart puts an account at AP 0 by the tower (D112); off is AP 0 by a person, with no confirmation', () => {
  assert.deepEqual(restartGauge(T0), { level: 0, lower: {}, sessions: {}, rest: null, by: 'tower', at: T0, why: 'restart' });
  assert.deepEqual(offGauge(T0), { level: 0, lower: {}, sessions: {}, rest: null, by: 'human', at: T0, why: 'off' });
});

test('gauge: widening — a higher level, a lowering lifted, a session\'s lowering lifted; not widening — a further lowering, a new session lowered, a rest, a lower level', () => {
  const base = g({ level: 2, lower: { steer: 1 }, sessions: { s1: 0 } });
  for (const up of [{ ...base, level: 3 }, { ...base, lower: {} }, { ...base, sessions: {} }]) assert.equal(widens(base, up), true, JSON.stringify(up));
  for (const down of [{ ...base, lower: { steer: 0 } }, { ...base, sessions: { s1: 0, s2: 1 } }, { ...base, rest: { why: 'talk', until: null } }, { ...base, level: 1, lower: { steer: 0 } }]) assert.equal(widens(base, down), false, JSON.stringify(down));
});

// Named for what it asserts: which level is locked and which this version opens, and the refusals
// the table gives at each. That no path opens AP 4 is the desk's to show (setGauge's `level_locked`), not this file's.
test('gauge: AP 4 is LOCKED_LEVEL, where judging and allowing are refused even with the shadow on; this version opens up to AP 0 (OPEN_LEVEL), where every kind is refused whatever the options', () => {
  assert.deepEqual([LOCKED_LEVEL, OPEN_LEVEL], [4, 0]);
  assert.deepEqual(['judge', 'allow'].map((kind) => cellOf(kind, LOCKED_LEVEL, { shadowOn: true, wakeOpen: true })), ['refuse', 'refuse']);
  for (const kind of KINDS) assert.equal(cellOf(kind, OPEN_LEVEL, { shadowOn: true, wakeOpen: true }), 'refuse', `${kind}@${OPEN_LEVEL}`);
});

test('gauge: a broken journal chain lowers its account to AP 0 (D113); no fact, no lowering', () => {
  assert.deepEqual([...DOWN_WHY], ['rejects', 'unsafe', 'reverted', 'injection', 'partition', 'chain', 'restart']);
  assert.deepEqual(selfLowering({ chainBroken: true }), [{ scope: 'partition', key: null, level: 0, why: 'chain' }]);
  assert.deepEqual([selfLowering({}), selfLowering(null)], [[], []]);
});
