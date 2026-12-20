import test from 'node:test';
import assert from 'node:assert/strict';
import { T0 } from '../helpers.js';
import { pilotStatus } from '../../src/core/pilot/status.js';
import { restartGauge } from '../../src/core/pilot/gauge.js';

const part = (over = {}) => ({ id: '0a1b2c3d', root: '/home/a/.claude', name: null, kind: 'work', declared: null, confirmed: false, fromDisk: false, rev: 1, ...over });

test('status: off says it is off and nothing more (D100)', () => {
  assert.deepEqual(pilotStatus({ enabled: false, partitions: [part()], gauges: { '0a1b2c3d': restartGauge(T0) }, now: T0 }), { enabled: false, at: T0, parts: [], levels: [] });
});

test('status: on, each account with its level, its lowerings, its rest, who set it and why, its journal head in 8 digits, where its chain broke and why', () => {
  const s = pilotStatus({ enabled: true, partitions: [part()], gauges: { '0a1b2c3d': restartGauge(T0) }, heads: { '0a1b2c3d': { seq: 4, h: 'a3f9c2e1'.padEnd(64, '0') } }, broken: { '0a1b2c3d': 2 }, brokenWhy: { '0a1b2c3d': 'hash' }, now: T0 + 5 });
  assert.deepEqual(s, { enabled: true, at: T0 + 5, levels: [0], parts: [{ ...part(), level: 0, lowered: 0, rest: null, by: 'tower', at: T0, why: 'restart', head8: 'a3f9c2e1', brokenAt: 2, brokenWhy: 'hash' }] });
  assert.equal(pilotStatus({ enabled: true, partitions: [part()], now: T0 }).parts[0].why, 'restart', 'an account with no gauge yet is a restarted one');
  // A journal that could not be read broke before its first line: 0 is a break, and its reason tells it from a line's.
  const unread = pilotStatus({ enabled: true, partitions: [part()], broken: { '0a1b2c3d': 0 }, brokenWhy: { '0a1b2c3d': 'unreadable' }, now: T0 }).parts[0];
  assert.deepEqual([unread.brokenAt, unread.brokenWhy], [0, 'unreadable']);
  const whole = pilotStatus({ enabled: true, partitions: [part()], now: T0 }).parts[0];
  assert.deepEqual([whole.brokenAt, whole.brokenWhy], [null, null]);
  assert.equal(pilotStatus({ enabled: true, partitions: [part({ id: 'toString' })], brokenWhy: {}, now: T0 }).parts[0].brokenWhy, null, 'a key never reaches a prototype');
});

test('status: two accounts at different levels are AP 3·2 in the accounts\' order; at one level, one number; no account, AP 0', () => {
  const set = (level) => ({ ...restartGauge(T0), level, by: 'human', why: 'set' });
  const two = [part(), part({ id: '9f8e7d6c', root: '/home/a/.claude-work' })];
  assert.deepEqual(pilotStatus({ enabled: true, partitions: two, gauges: { '0a1b2c3d': set(3), '9f8e7d6c': set(2) }, now: T0 }).levels, [3, 2]);
  assert.deepEqual(pilotStatus({ enabled: true, partitions: two, gauges: { '0a1b2c3d': set(3), '9f8e7d6c': set(3) }, now: T0 }).levels, [3]);
  assert.deepEqual(pilotStatus({ enabled: true, partitions: [], now: T0 }).levels, [0]);
});

test('status: on, it needs now', () => {
  assert.throws(() => pilotStatus({ enabled: true, partitions: [] }), TypeError);
});
