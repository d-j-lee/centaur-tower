// src/core/metrics.js: the context reading, and how far the next compaction is, read from the session's history (LS-2).
// The session model's compaction fields (compactions, autocompactAt) are the field contract's: the tests set them by hand
// on a loaded session.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, T0 } from '../helpers.js';
import { contextInfo } from '../../src/core/metrics.js';
import { attentionFor } from '../../src/core/attention.js';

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
