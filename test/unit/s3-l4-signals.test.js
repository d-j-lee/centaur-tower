// Stage 3, core signals: how far the next compaction is (LS-2, contextInfo), a session a rate limit stopped (attention),
// and the account's band (fleet.js accountBand). The session model's new fields (compactions, autocompactAt, rateLimit)
// are the field contract's; the tests build them by hand on a loaded session.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, T0 } from '../helpers.js';
import { contextInfo } from '../../src/core/metrics.js';
import { attentionFor } from '../../src/core/attention.js';
import { accountBand, accountRate, glanceOf } from '../../src/core/fleet.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const K = 1000;

/** A session at `tokens` of context, past 200k once (so its window reads 1M), with the compactions given. */
function sessionWith(tokens, compactions, extra = {}) {
  const s = load(fake().prompt('긴 작업').end('계속합니다.'));
  s.usage.context = tokens;
  s.usage.contextPeak = Math.max(tokens, 400 * K);
  return Object.assign(s, { compactions, autocompactAt: null }, extra);
}
const auto = (t, preTokens) => ({ t, preTokens, postTokens: 60 * K, trigger: 'auto' });

// ── LS-2: the compaction ceiling ─────────────────────────────────────────────────────────────────────────────────────
test('contextInfo: the ceiling is the median size the session compacted at, its distance, how many and how often — read from history', () => {
  const s = sessionWith(300 * K, [auto(T0, 368 * K), auto(T0 + 20 * MIN, 372 * K), auto(T0 + 50 * MIN, 366 * K)]);
  const info = contextInfo(s);
  assert.deepEqual(info.compaction, { ceiling: 368 * K, basis: 'history', distance: 68 * K, count: 3, lastAt: T0 + 50 * MIN, cadenceMs: 25 * MIN });
  // The percentage stays the window's: the ceiling is beside it, not instead of it.
  assert.deepEqual([info.pct, info.window, info.windowInferred], [30, 1_000_000, true]);
  // At or past the ceiling the distance is none left.
  assert.equal(contextInfo(sessionWith(380 * K, s.compactions)).compaction.distance, 0);
  // An even number of sizes: the middle two, halved.
  assert.equal(contextInfo(sessionWith(0, [auto(T0, 360 * K), auto(T0 + MIN, 370 * K)])).compaction.ceiling, 365 * K);
});

test('contextInfo: only automatic compactions after the human\'s last /autocompact say where the ceiling is, and it takes two', () => {
  const before = [auto(T0, 800 * K), auto(T0 + HOUR, 790 * K)];
  // The human moved the threshold: what compacted before says nothing of where it is now.
  const moved = sessionWith(200 * K, [...before, auto(T0 + 3 * HOUR, 368 * K)], { autocompactAt: T0 + 2 * HOUR });
  assert.deepEqual(contextInfo(moved).compaction, { ceiling: null, basis: 'history', distance: null, count: 3, lastAt: T0 + 3 * HOUR, cadenceMs: null });
  moved.compactions.push(auto(T0 + 4 * HOUR, 370 * K));
  assert.deepEqual([contextInfo(moved).compaction.ceiling, contextInfo(moved).compaction.cadenceMs], [369 * K, HOUR]);
  // A /compact the human typed compacts wherever it was: it is counted, and says nothing of the ceiling.
  const manual = sessionWith(100 * K, [auto(T0, 368 * K), { t: T0 + MIN, preTokens: 120 * K, postTokens: 30 * K, trigger: 'manual' }, auto(T0 + 2 * MIN, 370 * K)]);
  assert.deepEqual([contextInfo(manual).compaction.ceiling, contextInfo(manual).compaction.count], [369 * K, 3]);
  // The status line's figure can contradict the transcript's count: no count, so no distance either.
  const said = contextInfo(sessionWith(300 * K, [auto(T0, 368 * K), auto(T0 + MIN, 368 * K)]), { window: 1_000_000, usedPct: 55 });
  assert.deepEqual([said.tokens, said.compaction.ceiling, said.compaction.distance], [null, 368 * K, null]);
});

test('contextInfo: a session that never compacted carries no compaction, and the context signal is not moved by the ceiling', () => {
  const none = sessionWith(150 * K, []);
  assert.equal('compaction' in contextInfo(none), false);
  const s = load(fake().prompt('go').end('ok'));
  s.usage.context = 150_000; s.usage.contextPeak = 150_000;
  assert.deepEqual(contextInfo(s), { tokens: 150_000, window: 200_000, pct: 75, windowInferred: true }, 'without the contract\'s fields: as before');
  // 8k from the ceiling at 36% of the window: no context signal — the ceiling is a reading, the signal stays the window's.
  const near = sessionWith(360 * K, [auto(T0, 368 * K), auto(T0 + 20 * MIN, 368 * K)]);
  assert.equal(contextInfo(near).compaction.distance, 8 * K);
  const signals = attentionFor(near, { state: 'working', reason: 'busy', basis: 'observed', since: T0 }, { now: T0 + HOUR });
  assert.equal(signals.some((x) => x.code === 'context_high'), false);
});

// ── a rate-limit stop ────────────────────────────────────────────────────────────────────────────────────────────────
test('attention: a session a rate limit stopped waits, at level 2, until the reset — a code and a time, not a failed turn', () => {
  const s = load(fake().prompt('go').end('You\'ve hit your limit'));
  const resetsAt = T0 + 11 * HOUR;
  s.rateLimit = { type: 'seven_day', status: 'rejected', resetsAt, t: T0 };
  const status = { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: T0, until: resetsAt };
  const signals = attentionFor(s, status, { now: T0 + MIN, seenTs: s.lastTs });
  assert.deepEqual(signals[0], { code: 'rate_limited', level: 2, since: T0, until: resetsAt });
  assert.equal(signals.some((x) => x.code === 'turn_failed'), false);
  assert.equal(typeof signals[0].text, 'undefined', 'no words in the core: the surfaces word the code and the time');
  // The status without a time: the session's own stop says when.
  const bare = attentionFor(s, { ...status, until: undefined }, { now: T0 + MIN, seenTs: s.lastTs });
  assert.equal(bare[0].until, resetsAt);
  // A failed turn is still a failed turn.
  assert.equal(attentionFor(s, { ...status, reason: 'turn_failed', until: undefined }, { now: T0 + MIN })[0].code, 'turn_failed');
});

test('a glance entry keeps the reset time of a rate-limit stop with its signal', () => {
  const row = { id: 'a', status: { state: 'your_turn', basis: 'observed', reason: 'rate_limited', since: T0 }, attention: [{ code: 'rate_limited', level: 2, since: T0, until: T0 + HOUR }] };
  assert.deepEqual(glanceOf(row).signal, { code: 'rate_limited', level: 2, until: T0 + HOUR });
  const other = { ...row, attention: [{ code: 'context_high', level: 1, since: T0, n: 84 }] };
  assert.deepEqual(glanceOf(other).signal, { code: 'context_high', level: 1, n: 84 });
});

// ── the account band ─────────────────────────────────────────────────────────────────────────────────────────────────
test('accountBand: the newest stop whose reset is still ahead, which session saw it, and the intake\'s rate when there is one', () => {
  const now = T0 + 2 * HOUR;
  const sessions = [
    { id: 'aaaa', rateLimit: { type: 'seven_day', status: 'rejected', resetsAt: now + 9 * HOUR, t: T0 } },
    { id: 'bbbb', rateLimit: { type: 'five_hour', status: 'rejected', resetsAt: now - MIN, t: T0 + HOUR } },      // newer, already reset
    { id: 'cccc', rateLimit: null },
    { id: 'dddd', rateLimit: { type: 'five_hour', status: 'rejected', resetsAt: now + HOUR, t: T0 + 30 * MIN } },
  ];
  assert.deepEqual(accountBand(sessions, now), { stopped: { type: 'five_hour', resetsAt: now + HOUR, sessionId: 'dddd', observedAt: T0 + 30 * MIN }, intake: null });
  assert.deepEqual(accountBand(sessions.slice(1, 3), now), { stopped: null, intake: null }, 'a stop already reset is over');
  const intake = (at, five, seven) => ({ at, rate: { fiveHourPct: five, fiveHourResetsAt: now + HOUR, sevenDayPct: seven, sevenDayResetsAt: now + 5 * HOUR } });
  const withIntake = [{ id: 'aaaa', rateLimit: null, intake: intake(now - 5 * MIN, 40, 70) }, { id: 'bbbb', rateLimit: null, intake: intake(now - MIN, 42, 71) }];
  assert.deepEqual(accountBand(withIntake, now), { stopped: null, intake: { fiveHourPct: 42, fiveHourResetsAt: now + HOUR, sevenDayPct: 71, sevenDayResetsAt: now + 5 * HOUR, at: now - MIN } });
  assert.deepEqual(accountBand(null, now), { stopped: null, intake: null });
  assert.throws(() => accountBand(sessions), /now/);
});

test('accountRate: the freshest status-line report that has the limits; a window already reset, or a report too old to say, is left out', () => {
  const NOW = T0;
  const later = NOW + HOUR;
  const r = (at, five, fiveAt, seven, sevenAt) => ({ at, rate: { fiveHourPct: five, fiveHourResetsAt: fiveAt, sevenDayPct: seven, sevenDayResetsAt: sevenAt } });
  assert.deepEqual(accountRate([r(NOW - 9000, 10, later, 20, later), r(NOW - 1000, 30, later, 40, later), null, { at: NOW, rate: null }], NOW),
    { fiveHourPct: 30, fiveHourResetsAt: later, sevenDayPct: 40, sevenDayResetsAt: later, at: NOW - 1000 });
  assert.deepEqual(accountRate([r(NOW - 1000, 30, NOW - 1, 40, later)], NOW), { fiveHourPct: null, fiveHourResetsAt: null, sevenDayPct: 40, sevenDayResetsAt: later, at: NOW - 1000 });
  assert.deepEqual(accountRate([r(NOW - 1000, 30, null, 40, null)], NOW), { fiveHourPct: 30, fiveHourResetsAt: null, sevenDayPct: 40, sevenDayResetsAt: null, at: NOW - 1000 });
  assert.equal(accountRate([r(NOW - 2 * HOUR, 30, null, 40, null)], NOW), null);
  assert.equal(accountRate([r(NOW - 1000, 30, NOW - 5, 40, NOW - 5)], NOW), null);
  assert.equal(accountRate([], NOW), null);
  assert.equal(accountRate([{ at: NOW + MIN, rate: { fiveHourPct: 99 } }], NOW), null, 'a report from the future proves nothing');
});
