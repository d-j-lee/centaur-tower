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
  assert.deepEqual(s, { enabled: true, at: T0 + 5, levels: [0], parts: [{ ...part(), level: 0, lowered: 0, rest: null, by: 'tower', at: T0, why: 'restart', head8: 'a3f9c2e1', brokenAt: 2, brokenWhy: 'hash', brokenFile: null, brokenCause: null, brokenPlace: null, torn: null }] });
  assert.equal(pilotStatus({ enabled: true, partitions: [part()], now: T0 }).parts[0].why, 'restart', 'an account with no gauge yet is a restarted one');
  // A journal that could not be read broke before its first line: 0 is a break, and its reason tells it from a line's.
  const unread = pilotStatus({ enabled: true, partitions: [part()], broken: { '0a1b2c3d': 0 }, brokenWhy: { '0a1b2c3d': 'unreadable' }, now: T0 }).parts[0];
  assert.deepEqual([unread.brokenAt, unread.brokenWhy], [0, 'unreadable']);
  const moved = pilotStatus({ enabled: true, partitions: [part()], broken: { '0a1b2c3d': 1 }, brokenWhy: { '0a1b2c3d': 'missing' }, brokenFile: { '0a1b2c3d': 'journal-9.jsonl' }, now: T0 }).parts[0];
  assert.deepEqual([moved.brokenAt, moved.brokenWhy, moved.brokenFile], [1, 'missing', 'journal-9.jsonl'], 'a break in a file moved aside names it');
  const unlisted = pilotStatus({ enabled: true, partitions: [part()], broken: { '0a1b2c3d': 0 }, brokenWhy: { '0a1b2c3d': 'unreadable' }, brokenCause: { '0a1b2c3d': 'folder' }, now: T0 }).parts[0];
  assert.deepEqual([unlisted.brokenAt, unlisted.brokenWhy, unlisted.brokenCause], [0, 'unreadable', 'folder'], 'a journal that could not be read says why');
  const placed = pilotStatus({ enabled: true, partitions: [part()], broken: { '0a1b2c3d': 11 }, brokenWhy: { '0a1b2c3d': 'seq' }, brokenPlace: { '0a1b2c3d': 'c1:10' }, now: T0 }).parts[0];
  assert.deepEqual([placed.brokenAt, placed.brokenPlace], [11, 'c1:10'], 'where in the journal the lines the chain does not vouch for begin');
  const whole = pilotStatus({ enabled: true, partitions: [part()], now: T0 }).parts[0];
  assert.deepEqual([whole.brokenAt, whole.brokenWhy], [null, null]);
  assert.equal(pilotStatus({ enabled: true, partitions: [part({ id: 'toString' })], brokenWhy: {}, now: T0 }).parts[0].brokenWhy, null, 'a key never reaches a prototype');
  // A last line cut short that the journal cut off at its check: the file, how many bytes and their hash, for health to show.
  const cut = { file: 'pilot/0a1b2c3d/journal.jsonl', bytes: 14, sha256: 'ab'.repeat(32) };
  assert.deepEqual(pilotStatus({ enabled: true, partitions: [part()], torn: { '0a1b2c3d': cut }, now: T0 }).parts[0].torn, cut);
});

test('status: two accounts at different levels are AP 3·2 in the accounts\' order; at one level, one number; no account, AP 0', () => {
  const set = (level) => ({ ...restartGauge(T0), level, by: 'human', why: 'set' });
  const two = [part(), part({ id: '9f8e7d6c', root: '/home/a/.claude-work' })];
  assert.deepEqual(pilotStatus({ enabled: true, partitions: two, gauges: { '0a1b2c3d': set(3), '9f8e7d6c': set(2) }, now: T0 }).levels, [3, 2]);
  assert.deepEqual(pilotStatus({ enabled: true, partitions: two, gauges: { '0a1b2c3d': set(3), '9f8e7d6c': set(3) }, now: T0 }).levels, [3]);
  assert.deepEqual(pilotStatus({ enabled: true, partitions: [], now: T0 }).levels, [0]);
});

test('status: on, it needs now — a finite number, not NaN, not Infinity, not a date\'s text', () => {
  assert.throws(() => pilotStatus({ enabled: true, partitions: [] }), TypeError);
  for (const now of [NaN, Infinity, -Infinity, '2026-12-21', null]) assert.throws(() => pilotStatus({ enabled: true, partitions: [part()], now }), TypeError, String(now));
});

test('status: an account\'s level is the one its gauge holds — what checkGauge would refuse (a level not one, a lower that is no map) is AP 0, not what it says; held below it, the kinds and sessions are counted', () => {
  const held = { ...restartGauge(T0), level: 3, lower: { steer: 1 }, sessions: { s1: 2, s2: 3 }, by: 'human', why: 'set' };
  const [p] = pilotStatus({ enabled: true, partitions: [part()], gauges: { '0a1b2c3d': held }, now: T0 }).parts;
  assert.deepEqual([p.level, p.lowered], [3, 2], 'steering and one session below AP 3; a session at the level is not held below it');
  for (const bad of [{ level: 9 }, { level: '3' }, { level: 3, lower: null }, { level: 3, sessions: undefined }]) {
    const s = pilotStatus({ enabled: true, partitions: [part()], gauges: { '0a1b2c3d': { ...held, ...bad } }, now: T0 });
    assert.deepEqual([s.parts[0].level, s.parts[0].lowered, s.levels], [0, 0, [0]], JSON.stringify(bad));
  }
});

test('status: a part\'s rest is its own copy — changing it changes no gauge the desk holds', () => {
  const gauge = { ...restartGauge(T0), rest: { why: 'budget', until: T0 + 60_000 } };
  const [p] = pilotStatus({ enabled: true, partitions: [part()], gauges: { '0a1b2c3d': gauge }, now: T0 }).parts;
  assert.deepEqual(p.rest, { why: 'budget', until: T0 + 60_000 });
  assert.notEqual(p.rest, gauge.rest);
  p.rest.until = 0;
  assert.equal(gauge.rest.until, T0 + 60_000);
  assert.equal(pilotStatus({ enabled: true, partitions: [part()], gauges: { '0a1b2c3d': { ...gauge, rest: 'nap' } }, now: T0 }).parts[0].rest, null, 'a rest that is no map is none');
});

test('status: an account whose id is a name an object has from its prototype gets nothing from the prototype — no gauge, no head, no break', () => {
  for (const id of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const [p] = pilotStatus({ enabled: true, partitions: [part({ id })], gauges: {}, heads: {}, broken: {}, brokenWhy: {}, now: T0 }).parts;
    assert.deepEqual([p.level, p.by, p.why, p.at, p.head8, p.brokenAt, p.brokenWhy], [0, 'tower', 'restart', T0, null, null, null], id);
  }
  const [q] = pilotStatus({ enabled: true, partitions: [part()], gauges: null, heads: 'x', broken: [], now: T0 }).parts;
  assert.deepEqual([q.level, q.why, q.head8, q.brokenAt], [0, 'restart', null, null], 'maps that are not maps hold nothing');
});
