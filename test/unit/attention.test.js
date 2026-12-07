// src/core/attention.js: what needs the human, as codes and levels; the surfaces word them. A session a rate limit stopped
// (its rateLimit, the field contract's) is set by hand on a loaded session.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, T0 } from '../helpers.js';
import { attentionFor } from '../../src/core/attention.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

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

// ── what is not a signal ─────────────────────────────────────────────────────────────────────────────────────────────
test('attention: record kinds the reader does not know are the drift sensor\'s (health, briefing, doctor, the deck\'s info), never a session\'s signal', () => {
  const s = load(fake().prompt('go').raw({ type: 'quantum-flux' }).raw({ type: 'quantum-flux' }).end('ok'));
  assert.deepEqual(s.drift.unknown, { 'quantum-flux': 2 }, 'the reader counted them');
  for (const ctx of [{}, { reportDrift: true }]) {
    const codes = attentionFor(s, { state: 'your_turn', reason: 'turn_done', basis: 'inferred', since: s.lastTs }, { now: s.lastTs + MIN, ...ctx }).map((a) => a.code);
    assert.deepEqual(codes, ['review'], JSON.stringify(ctx));
  }
});
