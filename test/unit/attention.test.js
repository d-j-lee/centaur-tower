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

// ── the states 0.5.0 adds (D86, D87) ─────────────────────────────────────────────────────────────────────────────────────
test('attention: a usage limit that lifted is level 2 as a failed turn was, under its own code — never turn_failed (D87)', () => {
  const s = load(fake().prompt('go').end('You\'ve hit your limit'));
  const status = { state: 'your_turn', reason: 'limit_lifted', basis: 'inferred', since: s.lastTs };
  const signals = attentionFor(s, status, { now: s.lastTs + MIN, seenTs: s.lastTs });
  assert.deepEqual(signals.map((a) => [a.code, a.level]), [['limit_lifted', 2]]);
  assert.equal(signals[0].text, 'You\'ve hit your limit', 'the last words, as a failed turn carries them');
});

test('attention: a stop Claude Code will continue past carries auto with its time; one it will not, none (D87)', () => {
  const s = load(fake().prompt('go').end('You\'ve hit your limit'));
  const until = T0 + 2 * HOUR;
  const status = { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: T0, until };
  assert.deepEqual(attentionFor(s, { ...status, auto: true }, { now: T0 + MIN, seenTs: s.lastTs })[0], { code: 'rate_limited', level: 2, since: T0, until, auto: true });
  assert.equal(Object.hasOwn(attentionFor(s, status, { now: T0 + MIN, seenTs: s.lastTs })[0], 'auto'), false);
});

test('attention: continuing after the limit raises nothing; waiting for Enter and an MCP input dialog call for the human', () => {
  const s = load(fake().prompt('go').end('You\'ve hit your limit'));
  assert.deepEqual(attentionFor(s, { state: 'working', reason: 'resuming', basis: 'inferred', since: s.lastTs }, { now: s.lastTs + MIN }).map((a) => a.code), []);
  const enter = attentionFor(s, { state: 'needs_you', reason: 'quota_enter', basis: 'observed', since: s.lastTs }, { now: s.lastTs + MIN });
  assert.deepEqual(enter.map((a) => [a.code, a.level, a.text]), [['quota_enter', 3, '']]);
  const mcp = load(fake().prompt('예약').pending('mcp__calendar__book', { title: '회의' }));
  const asked = attentionFor(mcp, { state: 'needs_you', reason: 'elicitation', basis: 'observed', since: mcp.lastTs }, { now: mcp.lastTs + MIN });
  assert.deepEqual([asked[0].code, asked[0].level], ['elicitation', 3]);
  assert.match(asked[0].text, /^mcp__calendar__book: /, 'the call waiting on the dialog');
  // A turn interrupted (Esc) is told at level 0, as an interrupted session always was.
  const esc = attentionFor(s, { state: 'your_turn', reason: 'interrupted', basis: 'observed', since: s.lastTs }, { now: s.lastTs + MIN, seenTs: s.lastTs });
  assert.deepEqual(esc.map((a) => [a.code, a.level]), [['interrupted', 0]]);
});
