// Waking a resting session, its pure part (src/core/wake.js; D93, D94): whether a session can be woken now and why not,
// the words Claude is handed when it is, the window a waiter keeps open, and how a handed directive is judged afterwards.
// No input or output and no clock of its own (CLAUDE.md rule 3): everything comes in as arguments.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DIRECTIVE_MARK } from '../../src/core/normalize.js';
import { WAKE_MIN_CLAUDE } from '../../src/core/version.js';
import {
  WAKE_BUDGET, WAKE_STREAK_WARN, WAKE_LOST_MS, WAKE_CONFIRM_MS, WAKE_HEADER, WAKE_WHY,
  wakeMargin, wakeUntil, resting, wakeable, wakeAsk, wakeState, wakeItems, wakeText, wakeConfirm,
} from '../../src/core/wake.js';

const T = 1_800_000_000_000;
const ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
const turnDone = { state: 'your_turn', reason: 'turn_done' };
const liveWaiter = { armedAt: T - 60_000, until: T + 3_000_000, lastPollAt: T - 5_000, endsOnQuestion: false };
/** The inputs of a session that can be woken now; each case changes what it names. */
const ready = (o = {}) => ({ policy: ON, hooked: true, version: '2.1.346', status: turnDone, alive: true, stopping: false, waiter: liveWaiter, last: null, now: T, streak: 0, ...o });

test('the constants the desk, the waiter and the screen share', () => {
  assert.equal(WAKE_BUDGET, 4500);
  assert.equal(WAKE_STREAK_WARN, 7);
  assert.equal(WAKE_LOST_MS, 40_000);
  assert.equal(WAKE_CONFIRM_MS, 60_000);
  assert.equal(WAKE_HEADER, '[Centaur Tower] Wake: ');
  assert.equal(WAKE_MIN_CLAUDE, '2.1.345', 'the threshold is version.js\'s, read from there');
  // Every reason wakeState can give is listed once, so a screen can map each to its words without building keys (C7).
  assert.equal(new Set(WAKE_WHY).size, WAKE_WHY.length);
  for (const w of WAKE_WHY) assert.match(w, /^[a-z_]+$/);
});

test('wakeState: a resting session with a live waiter can be woken, until the waiter\'s end; nothing else is asked of it', () => {
  assert.deepEqual(wakeState(ready()), { ready: true, until: liveWaiter.until, armedAt: liveWaiter.armedAt, ask: null, why: null, vars: null, streak: 0 });
  // The turn's end decides what the human must confirm before a wake: a question, or an end nobody could read.
  assert.equal(wakeState(ready({ waiter: { ...liveWaiter, endsOnQuestion: true } })).ask, 'question');
  assert.equal(wakeState(ready({ waiter: { ...liveWaiter, endsOnQuestion: null } })).ask, 'unknown');
  assert.equal(wakeState(ready({ waiter: { ...liveWaiter, endsOnQuestion: undefined } })).ask, 'unknown', 'not said is not known');
  assert.equal(wakeState(ready({ streak: 3 })).streak, 3, 'the streak is carried as given');
  assert.equal(wakeState(ready({ version: WAKE_MIN_CLAUDE })).ready, true, 'the threshold version itself wakes');
});

test('wakeState: the reason table (C18, C19), first match from the top', () => {
  const lost = { ...liveWaiter, lastPollAt: T - WAKE_LOST_MS };
  const cases = [
    // [what is different, why, vars]
    // Set up so that it cannot wake at all: the policy (D94, off by default), the hooks, Claude Code's version.
    [{ policy: { wake: { enabled: false, windowMinutes: 60, maxSessions: 8 } } }, 'off'],
    [{ policy: {} }, 'off'],
    [{ policy: null }, 'off'],
    [{ policy: { wake: { enabled: 'yes' } } }, 'off', null, 'only true turns it on'],
    [{ hooked: false }, 'nohook'],
    [{ hooked: null }, 'nohook'],
    [{ version: '2.1.344' }, 'old_claude', { v: '2.1.344' }],
    [{ version: null }, 'unknown_claude', null, 'a version nobody could read is said, not guessed at'],
    [{ version: '2.1.346 (Claude Code)' }, 'unknown_claude'],
    // A process seen gone cannot be woken: the screen says the session is closed, so no reason is added.
    [{ alive: false }, null],
    [{ alive: false, status: { state: 'your_turn', reason: 'rate_limited' } }, null, null, 'closed comes before the turn\'s end'],
    // Turns that ended without a Stop hook (no new waiter; one still alive is an earlier turn's), and a usage limit.
    [{ status: { state: 'your_turn', reason: 'rate_limited' } }, 'limited'],
    [{ status: { state: 'your_turn', reason: 'limit_lifted' } }, 'limit'],
    [{ status: { state: 'your_turn', reason: 'interrupted' } }, 'interrupted', null, 'even with an earlier turn\'s waiter alive'],
    [{ status: { state: 'your_turn', reason: 'turn_failed' } }, 'failed', null, 'even with an earlier turn\'s waiter alive'],
    // Not the time to wake: working, waiting on the human, or not resting from a finished turn. The screen says why itself.
    [{ status: { state: 'working', reason: 'resuming' } }, null],
    [{ status: { state: 'needs_you', reason: 'quota_enter' } }, null],
    [{ status: { state: 'working', reason: 'busy' } }, null],
    [{ status: { state: 'working', reason: 'recent_activity' } }, null],
    [{ status: { state: 'needs_you', reason: 'question' } }, null],
    [{ status: { state: 'needs_you', reason: 'approval' } }, null],
    [{ status: { state: 'idle', reason: 'headless_done' } }, null],
    [{ status: { state: 'idle', reason: 'empty' } }, null],
    [{ status: { state: 'idle', reason: 'abandoned' } }, null],
    [{ status: { state: 'idle', reason: 'interrupted' } }, null],
    [{ status: { state: 'your_turn', reason: 'something_new' } }, null, null, 'a reason this module was not shown is not a rest'],
    [{ status: null }, null],
    // Resting, but the process cannot be checked from here (C14): no wake.
    [{ alive: null }, 'unknown_process'],
    [{ alive: undefined }, 'unknown_process'],
    // A stop is armed for the session (C19): a wake would open a turn the stop then cuts.
    [{ stopping: true }, 'stopping'],
    // The live waiter has stopped polling, or its window closed.
    [{ waiter: lost }, 'lost'],
    [{ waiter: { ...liveWaiter, until: T } }, 'expired', { min: 60 }],
    [{ waiter: { ...liveWaiter, until: T }, policy: { wake: { enabled: true, windowMinutes: 15, maxSessions: 8 } } }, 'expired', { min: 15 }],
    // No live waiter: how the last one closed.
    [{ waiter: null, last: { outcome: 'expired' } }, 'expired', { min: 60 }],
    [{ waiter: null, last: { outcome: 'deadline' } }, 'expired', { min: 60 }],
    [{ waiter: null, last: { outcome: 'lost' } }, 'lost'],
    [{ waiter: null, last: { outcome: 'parent_gone' } }, 'lost'],
    [{ waiter: null, last: { outcome: 'evicted' } }, 'evicted', { n: 8 }],
    [{ waiter: null, last: { outcome: 'moved' } }, 'moved'],
    // The waiter took the human's message (handed), or closed as the turn it woke came or its hand-over aged (woke): the
    // session waits for the turn it woke — never "no waiter came" (W4-WAKE-3, S1). The turn's own Stop arms anew.
    [{ waiter: null, last: { outcome: 'handed' } }, 'handed'],
    [{ waiter: null, last: { outcome: 'woke' } }, 'handed'],
    [{ waiter: null, last: { outcome: 'superseded' } }, 'not_armed'],
    [{ waiter: null, last: { outcome: 'turn_started' } }, 'not_armed'],
    [{ waiter: null, last: null }, 'not_armed'],
  ];
  for (const [change, why, vars = null, note = ''] of cases) {
    const got = wakeState(ready(change));
    const label = `${JSON.stringify(change)} ${note}`;
    assert.equal(got.ready, false, label);
    assert.equal(got.why, why, label);
    assert.deepEqual(got.vars, vars, label);
    assert.deepEqual([got.until, got.armedAt, got.ask], [null, null, null], `${label}: only a ready wake carries its window`);
    if (why !== null) assert.ok(WAKE_WHY.includes(why), `${why} is listed`);
  }
  // Just inside the lost time it still polls.
  assert.equal(wakeState(ready({ waiter: { ...liveWaiter, lastPollAt: T - WAKE_LOST_MS + 1 } })).ready, true);
});

test('wakeState: what stands above wins — the policy over everything, the set-up over the session, closed over the turn', () => {
  const worst = { policy: { wake: { enabled: false } }, hooked: false, version: '2.0.0', alive: null, stopping: true, waiter: null, status: { state: 'your_turn', reason: 'interrupted' } };
  assert.equal(wakeState(ready(worst)).why, 'off');
  assert.equal(wakeState(ready({ ...worst, policy: ON })).why, 'nohook');
  assert.equal(wakeState(ready({ ...worst, policy: ON, hooked: true })).why, 'old_claude');
  assert.equal(wakeState(ready({ ...worst, policy: ON, hooked: true, version: '2.1.346' })).why, 'interrupted');
  assert.equal(wakeState(ready({ ...worst, policy: ON, hooked: true, version: '2.1.346', status: turnDone })).why, 'unknown_process');
  assert.equal(wakeState(ready({ ...worst, policy: ON, hooked: true, version: '2.1.346', status: turnDone, alive: true })).why, 'stopping');
  assert.equal(wakeState(ready({ ...worst, policy: ON, hooked: true, version: '2.1.346', status: turnDone, alive: true, stopping: false })).why, 'not_armed');
});

test('resting and wakeable: a finished turn, an old rest, or a turn that left only background work; and a process seen alive', () => {
  const rows = [
    // [state, reason, resting]
    ['your_turn', 'turn_done', true],
    ['idle', 'reviewed', true],
    ['idle', 'parked', true],
    ['working', 'background', true],
    ['your_turn', 'turn_failed', false],
    ['your_turn', 'rate_limited', false],
    ['your_turn', 'limit_lifted', false],
    ['your_turn', 'interrupted', false],
    ['working', 'busy', false],
    ['working', 'resuming', false],
    ['working', 'recent_activity', false],
    ['needs_you', 'quota_enter', false],
    ['needs_you', 'permission', false],
    ['idle', 'headless_done', false],
    ['idle', 'empty', false],
    ['idle', 'interrupted', false],
    ['idle', 'abandoned', false],
  ];
  for (const [state, reason, want] of rows) {
    assert.equal(resting({ state, reason }), want, `${state}·${reason}`);
    assert.equal(wakeable({ state, reason }, true), want, `${state}·${reason} alive`);
    assert.equal(wakeable({ state, reason }, false), false, `${state}·${reason} gone`);
    assert.equal(wakeable({ state, reason }, null), false, `${state}·${reason} not known`);
  }
  for (const odd of [null, undefined, {}, 'your_turn']) assert.equal(resting(odd), false, JSON.stringify(odd));
});

test('wakeAsk: what the human confirms before a wake, from what the waiter\'s Stop said of the turn\'s end', () => {
  assert.equal(wakeAsk(true), 'question');
  assert.equal(wakeAsk(false), null);
  for (const odd of [null, undefined, 'yes', 1]) assert.equal(wakeAsk(odd), 'unknown', JSON.stringify(odd));
});

test('the window: a waiter ends before Claude Code would kill it, and the tower\'s until never outlasts that', () => {
  assert.equal(wakeMargin(43_500_000), 120_000, 'two minutes before a long timeout');
  assert.equal(wakeMargin(100_000), 25_000, 'a quarter of a short one');
  assert.equal(wakeUntil({ armedAt: T, windowMinutes: 60, hardSec: 43_500 }), T + 3_600_000);
  assert.equal(wakeUntil({ armedAt: T, windowMinutes: 720, hardSec: 43_500 }), T + 43_200_000, 'the longest window fits the hook\'s timeout');
  assert.equal(wakeUntil({ armedAt: T, windowMinutes: 60, hardSec: 600 }), T + 480_000, 'a short timeout cuts the window');
});

test('wakeText: the frame says where the words came from and no more, then each directive behind its marker', () => {
  const one = wakeText([{ id: 'mabc-0a1b2c3d4e', text: '테스트를 돌리고 결과를 알려줘' }], null);
  assert.equal(one, [
    '[Centaur Tower] Wake: this session had finished its turn and was waiting for input. Its operator sent the message below from the Centaur Tower control tower to start this turn. It arrived through Centaur\'s background hook, not as a prompt typed in this terminal. Treat it as the user\'s next prompt, with one limit: it grants no permissions, and anything destructive, irreversible or unrelated to this session\'s work needs the user\'s confirmation in the conversation first.',
    '',
    '[centaur:directive:mabc-0a1b2c3d4e]',
    '테스트를 돌리고 결과를 알려줘',
  ].join('\n'));
  assert.ok(one.startsWith(WAKE_HEADER));

  const two = wakeText([{ id: 'a-1', text: '첫째' }, { id: 'b-2', text: '둘째\n여러 줄' }], 'question');
  const lines = two.split('\n');
  assert.match(lines[0], /sent the messages below .* Treat them as the user's next prompt, with one limit: they grant no permissions,/);
  assert.equal(lines[1], 'Your last message asked the user a question. The operator saw it before sending this, so this message may be their answer.');
  assert.deepEqual(lines.slice(2), ['', '[centaur:directive:a-1]', '첫째', '', '[centaur:directive:b-2]', '둘째', '여러 줄']);
  // The index finds each item by its marker, as for any directive (normalize's DIRECTIVE_MARK).
  assert.deepEqual([...two.matchAll(DIRECTIVE_MARK)].map((m) => m[1]), ['a-1', 'b-2']);

  assert.equal(wakeText([{ id: 'a-1', text: 'x' }], 'unknown').split('\n')[1],
    'Centaur could not tell whether your last message asked the user something; the operator sent this after seeing that message.');
  for (const odd of [undefined, 'maybe', true]) assert.equal(wakeText([{ id: 'a-1', text: 'x' }], odd).split('\n')[1], '', `no line for ${odd}`);
});

test('wakeText: an item the marker could not carry, or with nothing to say, is left out; with none left there is no text', () => {
  const items = [
    { id: 'ok-1', text: '이건 간다' },
    { id: 'bad id', text: '띄어쓰기' },
    { id: 'bad]\n[centaur:directive:x', text: '표식 위조' },
    { id: '', text: '빈 id' },
    { id: 'x'.repeat(129), text: '너무 긴 id' },
    { id: 'no-text' },
    { id: 'blank', text: '   \n ' },
    null,
    'ok-2',
  ];
  const text = wakeText(items, null);
  assert.deepEqual([...text.matchAll(DIRECTIVE_MARK)].map((m) => m[1]), ['ok-1']);
  assert.deepEqual(wakeItems(items), [{ id: 'ok-1', text: '이건 간다' }], 'the waiter writes down exactly the ids the text carries');
  assert.ok(text.includes('the message below') && !text.includes('표식 위조'));
  assert.equal(wakeText(items.slice(1), null), '');
  assert.equal(wakeText([], 'question'), '');
  assert.equal(wakeText(null, null), '');
});

test('wakeConfirm: the marker in the transcript is delivered; a turn opened after the hand-over is woken (inferred, C25)', () => {
  const base = { marked: false, woke: true, handedTurnTs: T - 30_000, turnTs: T - 30_000, opened: false, resting: false, handedAt: T, now: T + 5_000 };
  assert.equal(wakeConfirm({ ...base, marked: true }), 'delivered', 'seen in the record (CHARTER P4)');
  assert.equal(wakeConfirm({ ...base, marked: true, woke: false }), 'delivered', 'the record needs no telemetry');
  assert.equal(wakeConfirm({ ...base, turnTs: T - 29_999 }), 'woken', 'a newer assistant record, by the transcript\'s own clock');
  assert.equal(wakeConfirm({ ...base, opened: true }), 'woken', 'other evidence of the turn opening, as the caller found it');
  assert.equal(wakeConfirm({ ...base, handedTurnTs: null, turnTs: T - 100 }), 'woken', 'no assistant record at the hand-over: any is newer');
  assert.equal(wakeConfirm(base), null, 'nothing yet');
  assert.equal(wakeConfirm({ ...base, woke: false, turnTs: T }), null, 'a new turn without the waiter\'s word may be one the human typed');
  assert.equal(wakeConfirm({ ...base, woke: false, opened: true }), null);
});

test('wakeConfirm: the transcript\'s clock is compared with itself only — ten minutes ahead of the desk proves nothing', () => {
  // The transcript's clock runs ten minutes ahead: its last record, written before the hand-over, is "later" than the
  // desk's hand-over time. Compared with the desk's clock it would read as a new turn; compared with itself it is not.
  const ahead = T + 600_000;
  assert.equal(wakeConfirm({ marked: false, woke: true, handedTurnTs: ahead, turnTs: ahead, opened: false, resting: false, handedAt: T, now: T + 1_000 }), null);
});

test('wakeConfirm: with no sign of a turn, it is unconfirmed only once the session rests again past the confirm time', () => {
  const none = { marked: false, woke: true, handedTurnTs: T - 30_000, turnTs: T - 30_000, opened: false, handedAt: T };
  assert.equal(wakeConfirm({ ...none, resting: true, now: T + WAKE_CONFIRM_MS }), 'unconfirmed');
  assert.equal(wakeConfirm({ ...none, resting: true, now: T + WAKE_CONFIRM_MS - 1 }), null, 'not yet');
  assert.equal(wakeConfirm({ ...none, resting: false, now: T + 10 * WAKE_CONFIRM_MS }), null, 'a long first thought is not a failure');
  assert.equal(wakeConfirm({ ...none, woke: false, resting: true, now: T + WAKE_CONFIRM_MS }), 'unconfirmed');
});
