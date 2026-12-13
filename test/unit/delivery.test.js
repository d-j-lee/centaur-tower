// Where and when a directive actually goes, decided in one place for every surface (web/js/delivery.js, D84, D46): the
// composer's lines and send buttons, the queue's items, the rail, the cockpit's row B. D84's table is asserted
// row by row as it is written, the turn-end column with it; then the send row (composeActions, Ctrl+Enter), the
// waiting items (waitingWords), the stop button's reach (stopOf) and the words in both languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryOf, waitingWords, stopOf, composeActions, ctrlEnterOf, resumeAid, LONG_WAIT_MS } from '../../web/js/delivery.js';
import { t, setLang, langKeys } from '../../web/js/i18n.js';
import { clockAt } from '../../web/js/words.js';

const NOW = Date.parse('2026-12-13T09:00:00.000Z');
const MIN = 60_000;
/** A session row as the tower sends it, hooked and alive unless said otherwise. */
const S = (state, reason, o = {}) => ({ hooked: true, alive: true, live: true, headless: false, entrypoint: 'cli', ...o, status: { state, reason, basis: 'observed', ...(o.status ?? {}) } });
const pick = (d) => [d.path, d.key, d.short, d.alarm];
const ready = (o = {}) => ({ ready: true, until: NOW + 7 * MIN + 10_000, armedAt: NOW - MIN, ask: null, why: null, streak: 0, ...o });

// D84's table, `when = 'now'`, first row that matches wins. Each row: [#, what, session, [path, key, short, alarm]].
const NOW_ROWS = [
  [1, 'no hook seen', S('working', 'busy', { hooked: false }), ['none', 'dl.nohook', 'dl.s.nohook', true]],
  [1, 'no hook beats a question', S('needs_you', 'question', { hooked: false }), ['none', 'dl.nohook', 'dl.s.nohook', true]],
  [1, 'no hook beats waking', S('your_turn', 'turn_done', { hooked: false, wake: ready() }), ['none', 'dl.nohook', 'dl.s.nohook', true]],
  [1, 'hooked not said (an old snapshot): no hook', { status: { state: 'working', reason: 'busy' } }, ['none', 'dl.nohook', 'dl.s.nohook', true]],
  [3, 'resting, can be woken', S('your_turn', 'turn_done', { wake: ready() }), ['wake', 'dl.now.wake', 'dl.s.wake', false]],
  [3, 'can be woken, the last reply a question', S('your_turn', 'turn_done', { wake: ready({ ask: 'question' }) }), ['wake', 'dl.now.wake.question', 'dl.s.wake', false]],
  [3, 'can be woken, the last reply unknown', S('your_turn', 'turn_done', { wake: ready({ ask: 'unknown' }) }), ['wake', 'dl.now.wake.unknown', 'dl.s.wake', false]],
  [3, 'background work only and can be woken: waking comes before row 5', S('working', 'background', { wake: ready() }), ['wake', 'dl.now.wake', 'dl.s.wake', false]],
  [4, 'working, its open calls all subagents', S('working', 'recent_activity', { status: { delegating: true } }), ['agent', 'dl.now.agent', 'dl.s.agent', false]],
  [5, 'working on background work only', S('working', 'background'), ['prompt', 'dl.now.background', 'dl.s.prompt', false]],
  [6, 'working', S('working', 'busy'), ['batch', 'dl.now.working', 'dl.s.batch', false]],
  [6, 'working by its tail, no delegating said (an older tower)', S('working', 'recent_activity'), ['batch', 'dl.now.working', 'dl.s.batch', false]],
  [6, 'continuing after a limit', S('working', 'resuming'), ['batch', 'dl.now.working', 'dl.s.batch', false]],
  [7, 'waiting for the tower\'s approval', S('needs_you', 'approval'), ['batch', 'dl.now.approval', 'dl.s.batch', false]],
  [7, 'a call that has not finished (estimate)', S('needs_you', 'maybe_blocked'), ['batch', 'dl.now.maybe', 'dl.s.batch', false]],
  [8, 'a question waiting in the band', S('needs_you', 'question', { answering: { id: 'a1', kind: 'question' } }), ['answer', 'dl.now.answer.band', 'dl.s.answer', false]],
  [8, 'a permission check waiting in the band', S('needs_you', 'permission', { answering: { id: 'a2', kind: 'permission' } }), ['answer', 'dl.now.answer.band', 'dl.s.answer', false]],
  [9, 'a question', S('needs_you', 'question'), ['answer', 'dl.now.answer', 'dl.s.answer', false]],
  [9, 'a plan', S('needs_you', 'plan'), ['answer', 'dl.now.answer', 'dl.s.answer', false]],
  [9, 'a permission prompt', S('needs_you', 'permission'), ['answer', 'dl.now.answer', 'dl.s.answer', false]],
  [9, 'waiting for input', S('needs_you', 'waiting'), ['answer', 'dl.now.answer', 'dl.s.answer', false]],
  [9, 'an MCP input', S('needs_you', 'elicitation'), ['answer', 'dl.now.answer', 'dl.s.answer', false]],
  [10, 'the limit lifted, Enter awaited', S('needs_you', 'quota_enter'), ['prompt', 'dl.now.quotaEnter', 'dl.s.prompt', false]],
  [11, 'a usage limit Claude Code continues after', S('your_turn', 'rate_limited', { status: { auto: true, until: NOW + 2 * 3_600_000 } }), ['prompt', 'dl.now.quota.auto', 'dl.s.quotaAuto', false]],
  [12, 'a usage limit', S('your_turn', 'rate_limited', { status: { until: NOW + 2 * 3_600_000 } }), ['prompt', 'dl.now.quota', 'dl.s.prompt', false]],
  [12, 'auto said, but from the cloud app: not trusted', S('your_turn', 'rate_limited', { entrypoint: 'remote', status: { auto: true, until: NOW + 3_600_000 } }), ['prompt', 'dl.now.quota', 'dl.s.prompt', false]],
  [12, 'auto said, but the limit lifts more than a day away: not trusted', S('your_turn', 'rate_limited', { status: { auto: true, until: NOW + 30 * 3_600_000 } }), ['prompt', 'dl.now.quota', 'dl.s.prompt', false]],
  // When the limit lifts not said (the record did not say, src/core/status.js `until: null`): no time to name, nothing promised.
  [12, 'auto said, but when the limit lifts not known (null): not trusted', S('your_turn', 'rate_limited', { status: { auto: true, until: null } }), ['prompt', 'dl.now.quota', 'dl.s.prompt', false]],
  [12, 'auto said, and no lift time at all: not trusted', S('your_turn', 'rate_limited', { status: { auto: true } }), ['prompt', 'dl.now.quota', 'dl.s.prompt', false]],
  [13, 'a headless run that ended', S('idle', 'headless_done', { headless: true, alive: false }), ['reopen', 'dl.now.headless', 'dl.s.reopen', false]],
  [13, 'headless, its turn over', S('your_turn', 'turn_done', { headless: true }), ['reopen', 'dl.now.headless', 'dl.s.reopen', false]],
  [14, 'resting, its process alive', S('your_turn', 'turn_done'), ['prompt', 'dl.now.open', 'dl.s.prompt', false]],
  [14, 'resting, opened in the Claude app', S('your_turn', 'turn_done', { entrypoint: 'remote' }), ['prompt', 'dl.now.app', 'dl.s.prompt', false]],
  [14, 'a turn that failed: rows 13–16 now', S('your_turn', 'turn_failed'), ['prompt', 'dl.now.open', 'dl.s.prompt', false]],
  [14, 'the limit lifted: rows 13–16 now', S('your_turn', 'limit_lifted'), ['prompt', 'dl.now.open', 'dl.s.prompt', false]],
  [14, 'interrupted: rows 13–16 now', S('your_turn', 'interrupted'), ['prompt', 'dl.now.open', 'dl.s.prompt', false]],
  // An item that does not wake it (left without waking, or before the wait began) goes at the next hook point: the next
  // prompt, or the first tool batch of a turn another wake opens — not only "the next prompt you type" (review-wake 17).
  [14, 'can be woken, but this item was left before the wait (no wakeAt)', S('your_turn', 'turn_done', { wake: ready() }), ['prompt', 'dl.now.noWake', 'dl.s.noWake', false], { item: { id: 'x', when: 'now' } }],
  [14, 'can be woken from the Claude app, an item that does not wake it', S('your_turn', 'turn_done', { entrypoint: 'remote', wake: ready() }), ['prompt', 'dl.now.noWake', 'dl.s.noWake', false], { item: {} }],
  [3, 'can be woken, and this item asked to be sent by waking', S('your_turn', 'turn_done', { wake: ready() }), ['wake', 'dl.now.wake', 'dl.s.wake', false], { item: { id: 'x', when: 'now', wakeAt: NOW } }],
  [14, 'not ready to wake: as any resting session', S('your_turn', 'turn_done', { wake: { ready: false, why: 'off' } }), ['prompt', 'dl.now.open', 'dl.s.prompt', false]],
  [15, 'resting, whether its process lives not known', S('your_turn', 'turn_done', { alive: null }), ['prompt', 'dl.now.unknown', 'dl.s.prompt', false]],
  [15, 'an older tower (no alive) and not live: not known, never "closed"', S('your_turn', 'turn_done', { alive: undefined, live: false }), ['prompt', 'dl.now.unknown', 'dl.s.prompt', false]],
  [14, 'an older tower (no alive) and live', S('your_turn', 'turn_done', { alive: undefined, live: true }), ['prompt', 'dl.now.open', 'dl.s.prompt', false]],
  [16, 'resting, its process gone', S('your_turn', 'turn_done', { alive: false }), ['reopen', 'dl.now.closed', 'dl.s.reopen', false]],
  [16, 'idle and parked, its process gone', S('idle', 'parked', { alive: false }), ['reopen', 'dl.now.closed', 'dl.s.reopen', false]],
];

test('deliveryOf, now: D84\'s table, row by row', () => {
  for (const [n, what, s, want, o] of NOW_ROWS) assert.deepEqual(pick(deliveryOf(s, 'now', { now: NOW, ...o })), want, `${n} ${what}`);
});

test('deliveryOf, hold: held whatever the state — but no hook seen still says so first', () => {
  for (const s of [S('working', 'busy'), S('needs_you', 'question'), S('your_turn', 'turn_done', { wake: ready() }), S('idle', 'parked', { alive: false })]) {
    assert.deepEqual(pick(deliveryOf(s, 'hold', { now: NOW })), ['hold', 'dl.hold', 'dl.s.hold', false], `${s.status.state} ${s.status.reason}`);
  }
  assert.deepEqual(pick(deliveryOf(S('working', 'busy', { hooked: false }), 'hold', { now: NOW })), ['none', 'dl.nohook', 'dl.s.nohook', true]);
});

// The turn-end column, with its rows for a request in the band and the Enter awaited.
const TURN_END_ROWS = [
  ['no hook seen', S('your_turn', 'turn_done', { hooked: false }), ['none', 'dl.nohook', 'dl.s.nohook', true]],
  ['working, delegating', S('working', 'recent_activity', { status: { delegating: true } }), ['turnEnd', 'dl.turnEnd.working', 'dl.s.turnEnd', false]],
  ['background work only', S('working', 'background'), ['nextTurn', 'dl.turnEnd.background', 'dl.s.nextTurn', false]],
  ['background work only, can be woken: still the next turn (waking is for now)', S('working', 'background', { wake: ready() }), ['nextTurn', 'dl.turnEnd.background', 'dl.s.nextTurn', false]],
  ['working', S('working', 'busy'), ['turnEnd', 'dl.turnEnd.working', 'dl.s.turnEnd', false]],
  ['continuing after a limit', S('working', 'resuming'), ['turnEnd', 'dl.turnEnd.working', 'dl.s.turnEnd', false]],
  ['the tower\'s approval', S('needs_you', 'approval'), ['turnEnd', 'dl.turnEnd.working', 'dl.s.turnEnd', false]],
  ['a call not finished', S('needs_you', 'maybe_blocked'), ['turnEnd', 'dl.turnEnd.working', 'dl.s.turnEnd', false]],
  ['a question in the band', S('needs_you', 'question', { answering: { id: 'a', kind: 'question' } }), ['answer', 'dl.turnEnd.answer.band', 'dl.s.answerTurn', false]],
  ['a question', S('needs_you', 'question'), ['answer', 'dl.turnEnd.answer', 'dl.s.answerTurn', false]],
  ['an MCP input', S('needs_you', 'elicitation'), ['answer', 'dl.turnEnd.answer', 'dl.s.answerTurn', false]],
  ['the limit lifted, Enter awaited', S('needs_you', 'quota_enter'), ['nextTurn', 'dl.turnEnd.quotaEnter', 'dl.s.nextTurn', false]],
  ['a limit Claude Code continues after', S('your_turn', 'rate_limited', { status: { auto: true, until: NOW + 3_600_000 } }), ['nextTurn', 'dl.turnEnd.quota.auto', 'dl.s.nextTurn', false]],
  ['a usage limit: no Stop hook ran', S('your_turn', 'rate_limited'), ['nextTurn', 'dl.turnEnd.nostop.quota', 'dl.s.nextTurn', false]],
  ['auto said, when the limit lifts not known: no Stop hook ran, nothing promised', S('your_turn', 'rate_limited', { status: { auto: true, until: null } }), ['nextTurn', 'dl.turnEnd.nostop.quota', 'dl.s.nextTurn', false]],
  ['a failed turn: no Stop hook ran', S('your_turn', 'turn_failed'), ['nextTurn', 'dl.turnEnd.nostop.failed', 'dl.s.nextTurn', false]],
  // A limit that lifted ended its turn on the limit, not on an error: the limit's words.
  ['the limit lifted: no Stop hook ran', S('your_turn', 'limit_lifted'), ['nextTurn', 'dl.turnEnd.nostop.quota', 'dl.s.nextTurn', false]],
  ['interrupted: no Stop hook ran', S('your_turn', 'interrupted'), ['nextTurn', 'dl.turnEnd.nostop.interrupted', 'dl.s.nextTurn', false]],
  ['resting, alive', S('your_turn', 'turn_done'), ['nextTurn', 'dl.turnEnd.resting', 'dl.s.nextTurn', false]],
  ['resting, can be woken', S('your_turn', 'turn_done', { wake: ready() }), ['nextTurn', 'dl.turnEnd.resting', 'dl.s.nextTurn', false]],
  ['resting, headless', S('idle', 'headless_done', { headless: true, alive: false }), ['nextTurn', 'dl.turnEnd.resting', 'dl.s.nextTurn', false]],
  ['resting, closed', S('idle', 'parked', { alive: false }), ['nextTurn', 'dl.turnEnd.resting', 'dl.s.nextTurn', false]],
];

test('deliveryOf, turn end: the column of a directive sent for the turn\'s end', () => {
  for (const [what, s, want] of TURN_END_ROWS) assert.deepEqual(pick(deliveryOf(s, 'turnEnd', { now: NOW })), want, what);
});

test('deliveryOf: the words it fills in — minutes left to wake (never under one), the time Claude Code continues', () => {
  assert.deepEqual(deliveryOf(S('your_turn', 'turn_done', { wake: ready() }), 'now', { now: NOW }).vars, { min: 8 }, '7 min 10 s left: 8');
  assert.deepEqual(deliveryOf(S('your_turn', 'turn_done', { wake: ready({ until: NOW + 5_000 }) }), 'now', { now: NOW }).vars, { min: 1 }, 'seconds left: still 1');
  const until = NOW + 2 * 3_600_000;
  // The time as every surface prints it for that now (words.js clockAt): "11:00", or "12/14 01:00" where two hours on is
  // another day than NOW's in this time zone — the test holds in any zone.
  const at = deliveryOf(S('your_turn', 'rate_limited', { status: { auto: true, until } }), 'now', { now: NOW }).vars.at;
  assert.match(at, /^(?:\d{1,2}\/\d{1,2} )?\d\d:\d\d$/);
  assert.equal(at, clockAt(until, NOW));
  assert.equal(deliveryOf(S('working', 'busy'), 'now', { now: NOW }).vars, undefined, 'no words to fill: none');
});

test('deliveryOf: Claude Code continuing on its own is said only with both clocks known — the lift time and the caller\'s now', () => {
  const auto = (until) => S('your_turn', 'rate_limited', { status: { auto: true, until } });
  assert.equal(deliveryOf(auto(NOW + 2 * 3_600_000), 'now').key, 'dl.now.quota', 'no now handed: how far off the lift is not known');
  assert.equal(deliveryOf(auto(NOW + 30 * 3_600_000), 'now').key, 'dl.now.quota', 'a weekly limit, no now: not trusted either');
  assert.equal(deliveryOf(auto(NOW + 2 * 3_600_000), 'turnEnd').key, 'dl.turnEnd.nostop.quota');
  for (const until of [null, undefined, NaN, '2026-12-13T11:00:00Z']) {
    const d = deliveryOf(auto(until), 'now', { now: NOW });
    assert.deepEqual([d.key, d.vars], ['dl.now.quota', undefined], `until ${String(until)}: no time named`);
  }
});

test('deliveryOf: no row is lost to what a session does not carry (a null, an empty object, a status of an unknown state)', () => {
  assert.deepEqual(pick(deliveryOf(null, 'now')), ['none', 'dl.nohook', 'dl.s.nohook', true]);
  assert.deepEqual(pick(deliveryOf({ hooked: true }, 'now')), ['prompt', 'dl.now.unknown', 'dl.s.prompt', false], 'no status, alive not known: resting, softly');
  assert.deepEqual(pick(deliveryOf(S('needs_you', 'something_new'), 'now')), ['answer', 'dl.now.answer', 'dl.s.answer', false], 'a wait the page does not know: answered where the session runs');
  assert.deepEqual(pick(deliveryOf(S('working', 'busy'), 'sometime')), ['batch', 'dl.now.working', 'dl.s.batch', false], 'an unknown delivery time reads as now');
});

test('resumeAid: a resting session whose terminal is open is typed into there; one closed, not known or headless gets the resume command; waking needs neither', () => {
  assert.equal(resumeAid(S('your_turn', 'turn_done')), 'open');
  for (const s of [S('your_turn', 'turn_done', { alive: false }), S('your_turn', 'turn_done', { alive: null }), S('idle', 'headless_done', { headless: true, alive: false }), S('your_turn', 'turn_done', { headless: true })]) assert.equal(resumeAid(s), 'resume', JSON.stringify(s));
  assert.equal(resumeAid(S('your_turn', 'turn_done', { wake: ready() })), null, 'waking is the one way');
  assert.equal(resumeAid(S('your_turn', 'turn_done', { entrypoint: 'remote' })), null, 'open in the Claude app: neither a terminal to type into nor a resume command for a second process');
  for (const s of [S('working', 'busy'), S('needs_you', 'question')]) assert.equal(resumeAid(s), null, `${s.status.state}: not resting`);
  assert.equal(resumeAid(S('your_turn', 'turn_done', { hooked: false })), 'open', 'no hook seen: its terminal still is where it is typed into');
});

/** The send row as ids, the first one the main button. */
const ids = (s) => composeActions(s).map((a) => a.id);

test('composeActions: the send row — default · a question waiting · can be woken · can be woken once the question is read', () => {
  assert.deepEqual(ids(S('working', 'busy')), ['now', 'turnEnd', 'hold'], 'default: now first');
  assert.deepEqual(ids(S('your_turn', 'turn_done')), ['now', 'turnEnd', 'hold']);
  assert.deepEqual(ids(S('needs_you', 'approval')), ['now', 'turnEnd', 'hold'], 'the tower\'s approval is not a question');
  assert.deepEqual(ids(S('working', 'busy', { hooked: false })), ['now', 'turnEnd', 'hold']);
  for (const reason of ['question', 'plan', 'permission', 'waiting', 'elicitation']) assert.deepEqual(ids(S('needs_you', reason)), ['hold', 'afterAnswer', 'turnEnd'], `${reason}: hold first`);
  assert.deepEqual(ids(S('needs_you', 'question', { answering: { id: 'a', kind: 'question' } })), ['hold', 'afterAnswer', 'turnEnd']);
  assert.deepEqual(ids(S('needs_you', 'quota_enter')), ['now', 'turnEnd', 'hold'], 'Enter sends a prompt: now goes with it');
  assert.deepEqual(ids(S('your_turn', 'turn_done', { wake: ready() })), ['wake', 'nowNoWake', 'turnEnd', 'hold']);
  assert.deepEqual(ids(S('your_turn', 'turn_done', { wake: ready({ ask: 'question' }) })), ['wakeAck', 'nowNoWake', 'turnEnd', 'hold']);
  assert.deepEqual(ids(S('your_turn', 'turn_done', { wake: ready({ ask: 'unknown' }) })), ['wakeAck', 'nowNoWake', 'turnEnd', 'hold']);
  assert.deepEqual(ids(S('your_turn', 'turn_done', { wake: { ready: false, why: 'off' } })), ['now', 'turnEnd', 'hold'], 'waking off: as today');
  assert.deepEqual(ids(S('your_turn', 'turn_done', { hooked: false, wake: ready() })), ['now', 'turnEnd', 'hold'], 'no hook seen: nothing can wake it');
});

test('composeActions: what each button sends, its words, and the sentence it carries as its title', () => {
  const by = (s) => Object.fromEntries(composeActions(s, { now: NOW }).map((a) => [a.id, a]));
  const work = by(S('working', 'busy'));
  assert.deepEqual([work.now.when, work.now.label, work.now.title, work.now.primary], ['now', 'act.send', 'dl.now.working', true]);
  assert.deepEqual([work.turnEnd.when, work.turnEnd.label, work.turnEnd.title, work.turnEnd.primary], ['turnEnd', 'nt.send.turnEnd', 'dl.turnEnd.working', false]);
  assert.deepEqual([work.hold.when, work.hold.label, work.hold.title], ['hold', 'nt.send.hold', 'dl.hold']);
  const ask = by(S('needs_you', 'question'));
  assert.deepEqual([ask.hold.primary, ask.afterAnswer.when, ask.afterAnswer.label, ask.afterAnswer.title, ask.afterAnswer.primary], [true, 'now', 'nt.send.afterAnswer', 'dl.now.answer', false]);
  assert.equal(ask.turnEnd.title, 'dl.turnEnd.answer');
  assert.equal(by(S('needs_you', 'question', { answering: { id: 'a', kind: 'question' } })).afterAnswer.title, 'dl.now.answer.band');
  const wake = by(S('your_turn', 'turn_done', { wake: ready() }));
  assert.deepEqual([wake.wake.when, wake.wake.wake, wake.wake.ack, wake.wake.label, wake.wake.title, wake.wake.primary], ['now', true, false, 'nt.send.wake', 'dl.now.wake', true]);
  assert.deepEqual(wake.wake.vars, { min: 8 }, 'the minutes left go with it');
  assert.deepEqual([wake.nowNoWake.when, wake.nowNoWake.wake, wake.nowNoWake.label, wake.nowNoWake.title], ['now', false, 'nt.send.nowNoWake', 'dl.now.noWake'], 'at the next hook point, not waking (review-wake 17)');
  assert.equal(wake.turnEnd.title, 'dl.turnEnd.resting');
  const q = by(S('your_turn', 'turn_done', { wake: ready({ ask: 'question' }) }));
  assert.deepEqual([q.wakeAck.when, q.wakeAck.wake, q.wakeAck.ack, q.wakeAck.label, q.wakeAck.title], ['now', true, true, 'nt.send.wakeAck.question', 'dl.now.wake.question']);
  assert.equal(by(S('your_turn', 'turn_done', { wake: ready({ ask: 'unknown' }) })).wakeAck.label, 'nt.send.wakeAck.unknown');
  for (const s of [S('working', 'busy'), S('needs_you', 'question'), S('your_turn', 'turn_done', { wake: ready() })]) {
    assert.equal(composeActions(s).filter((a) => a.primary).length, 1, 'one main button');
    assert.ok(composeActions(s)[0].primary, 'and it comes first');
  }
});

test('ctrlEnterOf: Ctrl+Enter keeps meaning now — sent by waking where waking is the way, never past a question to read; the hint says which', () => {
  assert.deepEqual(ctrlEnterOf(S('working', 'busy')), { send: 'now', focus: null, hint: 'nt.send.keys' });
  assert.deepEqual(ctrlEnterOf(S('needs_you', 'question')), { send: 'afterAnswer', focus: null, hint: 'nt.send.keys.answer' }, 'still now: the key does not change its meaning, its words do');
  assert.deepEqual(ctrlEnterOf(S('your_turn', 'turn_done', { wake: ready() })), { send: 'wake', focus: null, hint: 'nt.send.keys.wake' });
  assert.deepEqual(ctrlEnterOf(S('your_turn', 'turn_done', { wake: ready({ ask: 'unknown' }) })), { send: null, focus: 'wakeAck', hint: 'nt.send.keys.ack' }, 'a question to read is not passed with one key');
});

test('waitingWords: a waiting item says when it goes, and how long it has waited past ten minutes where it waits on the human', () => {
  setLang('ko');
  const item = (when, queuedAt) => ({ id: 'x', status: 'pending', when, queuedAt });
  const rest = S('your_turn', 'turn_done');
  const nine = waitingWords(rest, item('now', NOW - 9 * MIN), NOW);
  assert.deepEqual(nine, { text: t('dl.waiting', { short: t('dl.s.prompt') }), title: t('dl.now.open'), alarm: false });
  const eleven = waitingWords(rest, item('now', NOW - 11 * MIN), NOW);
  assert.equal(eleven.text, `${t('dl.waiting', { short: t('dl.s.prompt') })} · ${t('dl.waited', { t: t('t.m', { n: 11 }) })}`);
  assert.ok(LONG_WAIT_MS === 10 * MIN);
  // Waiting on the human: the next prompt, a reopening, the next turn, an answer. Not on the session's own work.
  for (const [s, when, waited] of [[S('working', 'busy'), 'now', false], [S('working', 'busy'), 'turnEnd', false], [S('needs_you', 'question'), 'now', true],
    [S('your_turn', 'turn_done', { alive: false }), 'now', true], [rest, 'turnEnd', true], [S('working', 'recent_activity', { status: { delegating: true } }), 'now', false]]) {
    const w = waitingWords(s, item(when, NOW - 11 * MIN), NOW);
    assert.equal(w.text.includes(t('dl.waited', { t: t('t.m', { n: 11 }) })), waited, `${s.status.state} ${s.status.reason} ${when}: ${w.text}`);
  }
  assert.equal(waitingWords(rest, item('now', NOW - 3 * 3_600_000), NOW).text.endsWith(t('dl.waited', { t: t('t.h', { n: 3 }) })), true, 'in hours');
  const nohook = waitingWords(S('working', 'busy', { hooked: false }), item('now', NOW), NOW);
  assert.deepEqual([nohook.alarm, nohook.text.includes(t('dl.s.nohook')), nohook.title], [true, true, t('dl.nohook')]);
});

test('stopOf: a stop reaches a hook point — working, the tower\'s approval, a request waiting in the band; not a question asked in the terminal, not a resting session', () => {
  assert.deepEqual(stopOf(S('working', 'busy', { hooked: false })), { can: false, key: 'stop.nohook' });
  assert.deepEqual(stopOf(S('working', 'busy')), { can: true, key: 'stop.where.working' });
  assert.deepEqual(stopOf(S('working', 'resuming')), { can: true, key: 'stop.where.working' });
  assert.deepEqual(stopOf(S('working', 'recent_activity', { status: { delegating: true } })), { can: true, key: 'stop.where.agent' });
  assert.deepEqual(stopOf(S('needs_you', 'approval')), { can: true, key: 'stop.where.approval' });
  assert.deepEqual(stopOf(S('needs_you', 'maybe_blocked')), { can: true, key: 'stop.where.working' });
  for (const reason of ['question', 'plan', 'permission', 'waiting', 'elicitation']) assert.deepEqual(stopOf(S('needs_you', reason)), { can: false, key: 'stop.where.answer' }, reason);
  // A question, a plan or a permission check the hook holds at the tower's band can be stopped — the hook is alive.
  for (const kind of ['question', 'plan', 'permission']) assert.deepEqual(stopOf(S('needs_you', kind, { answering: { id: 'a', kind } })), { can: true, key: 'stop.where.band' }, kind);
  for (const s of [S('working', 'background'), S('your_turn', 'turn_done'), S('idle', 'parked', { alive: false }), S('needs_you', 'quota_enter'), null]) assert.equal(stopOf(s), null, JSON.stringify(s?.status ?? null));
});

test('every key the module can name has words in both languages, and a session\'s words fill in', () => {
  const { ko, en } = langKeys();
  const named = new Set();
  const rows = [...NOW_ROWS.map(([, , s, , o]) => [s, 'now', o]), ...TURN_END_ROWS.map(([, s]) => [s, 'turnEnd']), [S('working', 'busy'), 'hold']];
  for (const [s, when, o] of rows) { const d = deliveryOf(s, when, { now: NOW, ...o }); named.add(d.key); named.add(d.short); }
  for (const s of [S('working', 'busy'), S('needs_you', 'question'), S('your_turn', 'turn_done', { wake: ready({ ask: 'question' }) }), S('your_turn', 'turn_done', { wake: ready({ ask: 'unknown' }) }), S('your_turn', 'turn_done', { wake: ready() })]) {
    for (const a of composeActions(s)) { named.add(a.label); named.add(a.title); }
    named.add(ctrlEnterOf(s).hint);
  }
  for (const s of [S('working', 'busy', { hooked: false }), S('working', 'busy'), S('working', 'recent_activity', { status: { delegating: true } }), S('needs_you', 'approval'), S('needs_you', 'question'), S('needs_you', 'question', { answering: { id: 'a', kind: 'question' } })]) named.add(stopOf(s).key);
  named.add('dl.waited');
  named.add('dl.waiting');
  for (const key of named) assert.ok(ko.includes(key) && en.includes(key), `${key} in both languages`);
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      assert.match(t('dl.now.wake', { min: 8 }), /8/, `${lang}: the minutes left`);
      assert.match(t('dl.s.wake', { min: 8 }), /8/, `${lang}: the short too`);
      assert.match(t('dl.now.quota.auto', { at: '11:00' }), /11:00/, `${lang}: the time`);
      assert.match(t('dl.waited', { t: '11' }), /11/);
      assert.match(t('dl.waiting', { short: 'X' }), /^⧗ .*X$/, `${lang}: the item flag's frame`);
      for (const key of named) assert.ok(!/\{(?!min\}|at\}|t\}|short\})\w+\}/.test(t(key)), `${lang} ${key}: no blank it cannot fill`);
    }
  } finally { setLang('ko'); }
});
