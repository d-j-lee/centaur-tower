// The desk's side of waking a resting session (D93; off by default, D94): the waiters it keeps in memory only (D6), the
// guard on what a wake may hand over (D35: only what the human sent for this rest, a question confirmed), the limits
// (wake.maxSessions, wake.windowMinutes), the hand-over itself and what became of it (C25: woken, unconfirmed), the
// continued turn told by the Stop's own key (C17), a stop that holds every wake back (C19), and a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, growth } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { Desk, DeskError, WAKE_HAND_MS, WAKE_SETTLE_MS } from '../../src/store/desk.js';
import { wakeUntil, wakeState, WAKE_LOST_MS, WAKE_BUDGET, WAKE_CONFIRM_MS } from '../../src/core/wake.js';

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const SID = '11111111-aaaa-4bbb-8ccc-0000000000a1';
const SID2 = '11111111-aaaa-4bbb-8ccc-0000000000a2';
const ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
const KEY_FORM = /^(?:[0-9a-f]{32,128}|[A-Za-z0-9_-]{22,128})$/;
let n = 0;
/** A waiter id as the waiter makes one: 32 hex digits. */
const hex = () => { n += 1; return n.toString(16).padStart(32, '0'); };
const END = 'a1b2c3d4e5f60718';
const arm = (o = {}) => { const waiter = hex(); return { sessionId: SID, waiter, endsOnQuestion: false, endKey: END, background: 0, ppid: 900 + n, pid: 901, hardSec: 43_500, ...o }; };
/** What the index tells the desk at arming: known, not headless, a version that wakes, the transcript's last times. */
const FACTS = { known: true, headless: false, version: '2.1.346', turnTs: 1_000, promptTs: 500 };

function env({ policy = ON } = {}) {
  const clock = { t: T0 };
  const conf = { policy };
  const home = tmpDir('centaur-home-');
  const state = new State(home, () => clock.t);
  const desk = new Desk({ state, clock: () => clock.t, policy: () => conf.policy, limits: { wakeHandMs: 40 } });
  const facts = (over = {}) => ({ ...FACTS, policy: conf.policy, ...over });
  return { clock, conf, home, state, desk, facts };
}
/** Arms a waiter and starts its poll, as the waiter does at once: the poll's promise and the waiter id. */
function armed(e, o = {}, facts = {}) {
  const a = arm(o);
  const r = e.desk.armWake(a, e.facts(facts));
  assert.ok(r.key, JSON.stringify(r));
  const poll = e.desk.pollWake(a.waiter, 25_000, { policy: e.conf.policy });
  return { a, r, poll };
}
const now = (e, text = '테스트부터 돌려줘', o = {}) => e.desk.queueDirective(o.sessionId ?? SID, text, { when: 'now', ...o });

test('the hand-over waits about two seconds for the waiter\'s next poll before it is refused (review-wake 8)', () => {
  assert.equal(WAKE_HAND_MS, 2_000);
});

test('armWake refuses what cannot be woken, and says why in a word the waiter writes down: off, unknown, old or unknown Claude Code, a finished -p', () => {
  const cases = [
    ['off', { policy: { wake: { enabled: false } } }, {}],
    ['off', { policy: {} }, {}],
    ['unknown_session', {}, { known: false }],
    ['old_claude', {}, { version: '2.1.340' }],
    ['unknown_claude', {}, { version: null }],
    ['unknown_claude', {}, { version: '2.1.346 (Claude Code)' }],
    ['headless', {}, { headless: true }],
  ];
  for (const [exit, o, facts] of cases) {
    const e = env(o);
    assert.deepEqual(e.desk.armWake(arm(), e.facts(facts)), { exit }, exit);
    assert.equal(e.desk.wakeWaiting(), 0, `${exit}: nothing armed`);
    assert.equal(e.desk.wakeOf(SID).waiter, null);
  }
  // The last refusal is kept for the session (review-wake 10): not a waiter that came and went unseen.
  const e = env();
  e.desk.armWake(arm(), e.facts({ headless: true }));
  assert.equal(e.desk.wakeOf(SID).last.outcome, 'headless');
  // A -p that waits on background work keeps its waiter alive: armed.
  assert.ok(e.desk.armWake(arm({ background: 3 }), e.facts({ headless: true })).key);
});

test('armWake arms: the window the policy gives, cut short by the hook\'s timeout, and a fresh random key each time, kept in memory only', () => {
  const e = env();
  const a = arm();
  const r = e.desk.armWake(a, e.facts());
  assert.deepEqual(Object.keys(r).sort(), ['key', 'pollMs', 'until']);
  assert.equal(r.until, wakeUntil({ armedAt: T0, windowMinutes: 60, hardSec: 43_500 }));
  assert.equal(r.pollMs, 25_000);
  assert.match(r.key, KEY_FORM);
  const b = e.desk.armWake(arm({ sessionId: SID2 }), e.facts());
  assert.notEqual(b.key, r.key, 'a key for each arming');
  // A short hook timeout ends the window before the policy's.
  const short = e.desk.armWake(arm({ sessionId: '11111111-aaaa-4bbb-8ccc-0000000000a3', hardSec: 600 }), e.facts());
  assert.equal(short.until, wakeUntil({ armedAt: T0, windowMinutes: 60, hardSec: 600 }));
  // The same waiter id again (the waiter arms once: a replay) is not armed over the first.
  assert.ok(e.desk.armWake({ ...a }, e.facts()).exit);
  // Nothing of it is on disk: not the key, not the waiter.
  e.desk.queueDirective(SID, 'x', { when: 'now' });
  const disk = fs.readdirSync(e.home, { recursive: true }).filter((f) => fs.statSync(path.join(e.home, f)).isFile()).map((f) => fs.readFileSync(path.join(e.home, f), 'utf8')).join('\n');
  assert.ok(!disk.includes(r.key) && !disk.includes(a.waiter));
});

test('a newer waiter of the same session supersedes the older: its poll ends with a close, and so does any poll after', async () => {
  const e = env();
  const first = armed(e);
  const second = armed(e);
  assert.deepEqual(await first.poll, { exit: 'superseded' });
  assert.deepEqual(await e.desk.pollWake(first.a.waiter, 25_000, { policy: ON }), { exit: 'superseded' });
  assert.equal(e.desk.wakeWaiting(), 1);
  assert.equal(e.desk.wakeOf(SID).waiter.armedAt, T0);
  e.desk.wakeDone(second.a.waiter, 'deadline');
  await second.poll;
});

test('wake.maxSessions: past it the waiter that has rested longest is let go (evicted)', async () => {
  const e = env({ policy: { wake: { enabled: true, windowMinutes: 60, maxSessions: 2 } } });
  const ids = ['11111111-aaaa-4bbb-8ccc-0000000000b1', '11111111-aaaa-4bbb-8ccc-0000000000b2', '11111111-aaaa-4bbb-8ccc-0000000000b3'];
  const polls = [];
  for (const id of ids) { polls.push(armed(e, { sessionId: id })); e.clock.t += 1_000; }
  assert.deepEqual(await polls[0].poll, { exit: 'evicted' });
  assert.equal(e.desk.wakeOf(ids[0]).last.outcome, 'evicted');
  assert.equal(e.desk.wakeWaiting(), 2);
  for (const p of polls.slice(1)) e.desk.wakeDone(p.a.waiter, 'deadline');
  await Promise.all(polls.map((p) => p.poll));
});

test('pollWake: an unknown waiter is null (404), a poll is answered after its wait with the key and nothing to do, and a newer poll answers the older', async () => {
  const e = env();
  assert.equal(await e.desk.pollWake(hex(), 10, { policy: ON }), null);
  const a = arm();
  const { key } = e.desk.armWake(a, e.facts());
  e.clock.t += 5_000;
  assert.deepEqual(await e.desk.pollWake(a.waiter, 5, { policy: ON }), { key, wake: null });
  assert.equal(e.desk.wakeOf(SID).waiter.lastPollAt, T0 + 5_000);
  const older = e.desk.pollWake(a.waiter, 25_000, { policy: ON });
  const newer = e.desk.pollWake(a.waiter, 25_000, { policy: ON });
  assert.deepEqual(await older, { key, wake: null });
  // The policy turned off: the next poll closes it.
  assert.deepEqual(await e.desk.pollWake(a.waiter, 25_000, { policy: { wake: { enabled: false } } }), { exit: 'off' });
  assert.deepEqual(await newer, { exit: 'off' });
});

test('sweep: a waiter that stopped polling for 40 s is lost; one past its window is expired — while a poll hangs it is not lost', async () => {
  const e = env();
  const lost = arm();
  e.desk.armWake(lost, e.facts());
  const hanging = armed(e, { sessionId: SID2 });
  e.clock.t += WAKE_LOST_MS;
  const changed = e.desk.sweep();
  assert.deepEqual(changed, [SID]);
  assert.equal(e.desk.wakeOf(SID).last.outcome, 'lost');
  assert.notEqual(e.desk.wakeOf(SID2).waiter, null, 'its poll still hangs: it is there');
  e.clock.t = wakeUntil({ armedAt: T0, windowMinutes: 60, hardSec: 43_500 });
  assert.deepEqual(e.desk.sweep(), [SID2]);
  assert.deepEqual(await hanging.poll, { exit: 'expired' });
  assert.equal(e.desk.wakeOf(SID2).last.outcome, 'expired');
});

test('the guard (D35): a wake hands over only what the human sent for this rest — after its waiter armed, a now item, within the budget', async () => {
  const e = env();
  const before = now(e, '쉬기 전에 넣은 글');
  const early = e.desk.authorizeWake(SID, now(e, '이전 쉼에 깨우라고 한 글').id, { ack: null, rev: 1 });
  e.clock.t += 1_000;
  const { r, poll } = armed(e);
  // Nothing authorized for this rest: nothing goes, whatever waits.
  assert.deepEqual(e.desk.tryWake(SID, { resting: true, turnTs: 1_000 }), []);
  for (const when of ['turnEnd', 'hold']) {
    const d = e.desk.queueDirective(SID, `${when} 글`, { when });
    assert.throws(() => e.desk.authorizeWake(SID, d.id, { rev: d.rev }), (err) => err instanceof DeskError && err.code === 'wake_when', when);
  }
  e.clock.t += 1_000;
  const d = e.desk.authorizeWake(SID, before.id, { ack: null, rev: before.rev });
  assert.equal(d.wakeAt, e.clock.t);
  assert.equal(d.rev, before.rev + 1);
  // Not resting, or a stop armed (C19): nothing is handed over.
  assert.deepEqual(e.desk.tryWake(SID, { resting: false, turnTs: 1_000 }), []);
  e.desk.armStop(SID);
  assert.deepEqual(e.desk.tryWake(SID, { resting: true, turnTs: 1_000 }), []);
  e.desk.cancelStop(SID, e.desk.stopOf(SID).id);
  const handed = e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  assert.deepEqual(handed, [before.id]);
  const answer = await poll;
  assert.equal(answer.key, r.key, 'under the key it armed with');
  assert.deepEqual(answer.wake, { items: [{ id: before.id, text: '쉬기 전에 넣은 글' }], ack: null });
  const after = e.desk.getDirective(SID, before.id);
  assert.deepEqual([after.status, after.via], ['claimed', 'Wake']);
  assert.equal(e.desk.getDirective(SID, early.id).status, 'pending', 'the earlier rest\'s word waits for the next hook point');
});

test('a hand-over that cannot be written down wakes nobody: the item waits as sent, the waiter goes on waiting, and the next try hands it over once', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1_000;
  const made = now(e);
  const sent = e.desk.authorizeWake(SID, made.id, { ack: null, rev: made.rev });
  const wake = () => e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  e.state.write = () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
  assert.throws(wake, /ENOSPC/);
  delete e.state.write;
  assert.deepEqual(e.desk.getDirective(SID, sent.id), sent);
  assert.ok(e.desk.wakeHanging(SID), 'its poll was not answered');
  e.clock.t += 1_000;
  assert.deepEqual([wake(), wake()], [[sent.id], []]);
  assert.deepEqual((await poll).wake.items.map((d) => d.id), [sent.id]);
});

test('the budget: the items of one wake fit in WAKE_BUDGET, at least one goes; the ack is the strongest of what was confirmed', async () => {
  const e = env();
  const { a, poll } = armed(e);
  e.clock.t += 1;
  const big = [now(e, 'a'.repeat(3_000)), now(e, 'b'.repeat(3_000))].map((d) => e.desk.authorizeWake(SID, d.id, { ack: 'question', rev: d.rev }));
  assert.equal(WAKE_BUDGET, 4_500);
  assert.deepEqual(e.desk.tryWake(SID, { resting: true, turnTs: 1_000 }), [big[0].id]);
  assert.deepEqual((await poll).wake.ack, 'question');
  // The handed waiter asks again (its answer was lost on the way): the same answer, at once.
  const again = await e.desk.pollWake(a.waiter, 25_000, { policy: ON });
  assert.deepEqual(again.wake.items.map((i) => i.id), [big[0].id]);
});

test('the hand-over contract: whether a poll hangs now, and a short wait for the next poll before giving up (409 by the route)', async () => {
  const e = env();
  const a = arm();
  e.desk.armWake(a, e.facts());
  assert.equal(e.desk.wakeHanging(SID), false, 'armed, its first poll not here yet');
  assert.equal(await e.desk.awaitWakePoll(SID, 30), false, 'no poll came');
  const waiting = e.desk.awaitWakePoll(SID, 2_000);
  const poll = e.desk.pollWake(a.waiter, 25_000, { policy: ON });
  assert.equal(await waiting, true, 'the poll came within the wait');
  assert.equal(e.desk.wakeHanging(SID), true);
  e.desk.wakeDone(a.waiter, 'deadline');
  assert.deepEqual(await poll, { exit: 'deadline' });
  assert.equal(e.desk.wakeHanging(SID), false);
});

test('C17: a waiter of the Stop that continued the turn is closed by that Stop\'s key — whichever of the two comes first, never by a clock', async () => {
  // The Stop's report comes first: the waiter with its key is refused, once.
  const e = env();
  e.desk.noteStopEnd(SID, { endKey: END, continued: true });
  assert.deepEqual(e.desk.armWake(arm(), e.facts()), { exit: 'continued' });
  // The continued turn ended three seconds later (another key): its waiter is armed — no ten-second window.
  e.clock.t += 3_000;
  assert.ok(e.desk.armWake(arm({ endKey: '0f0f0f0f0f0f0f0f' }), e.facts()).key);
  // The waiter comes first: the Stop's report closes it.
  const f = env();
  const { poll } = armed(f);
  assert.equal(f.desk.noteStopEnd(SID, { endKey: '1111111111111111', continued: true }), false, 'another Stop\'s key closes nothing');
  assert.equal(f.desk.noteStopEnd(SID, { endKey: END, continued: false }), false, 'a Stop that handed nothing out did not continue the turn');
  assert.equal(f.desk.noteStopEnd(SID, { endKey: END, continued: true }), true);
  assert.deepEqual(await poll, { exit: 'continued' });
  assert.equal(f.desk.wakeOf(SID).last.outcome, 'continued');
  // The key is used once: a later Stop that ended on the same words is not taken for the continued one.
  const g = env();
  g.desk.noteStopEnd(SID, { endKey: END, continued: true });
  assert.deepEqual(g.desk.armWake(arm(), g.facts()), { exit: 'continued' });
  assert.ok(g.desk.armWake(arm(), g.facts()).key);
  // No key (no last message, I8): nothing is judged — a waiter without one is armed, a Stop without one closes nothing.
  const h = env();
  h.desk.noteStopEnd(SID, { endKey: null, continued: true });
  assert.ok(h.desk.armWake(arm({ endKey: null }), h.facts()).key);
  assert.equal(h.desk.noteStopEnd(SID, { endKey: 'not-a-key', continued: true }), false);
});

test('C17 on the same words: the continued turn\'s own Stop says it follows a continuation (stop_hook_active), so its waiter is not taken for the waiter of the Stop that continued', async () => {
  // S1 handed a turn-end item out and so continued the turn; its own waiter never armed (it found no tower, or crashed).
  // The continued turn ended on the same words — the same key — and its waiter arms before S2's report.
  const e = env();
  e.desk.noteStopEnd(SID, { endKey: END, continued: true, stopActive: false });
  e.clock.t += 5_000;
  const w2 = arm({ stopActive: true });
  const r = e.desk.armWake(w2, e.facts());
  assert.ok(r.key, JSON.stringify(r));
  // S1's waiter, later still (S1 followed no continuation): refused, and the waiter of this rest stays.
  assert.deepEqual(e.desk.armWake(arm({ stopActive: false }), e.facts()), { exit: 'continued' });
  // S2's report, handing nothing out: the waiter stays.
  assert.equal(e.desk.noteStopEnd(SID, { endKey: END, continued: false, stopActive: true }), false);
  assert.equal(e.desk.liveWaiter(SID)?.waiter, w2.waiter);
  // A Stop that followed no continuation and continued the turn is not the Stop of a waiter that followed one.
  const f = env();
  const { a, poll } = armed(f, { stopActive: true });
  assert.equal(f.desk.noteStopEnd(SID, { endKey: END, continued: true, stopActive: false }), false);
  assert.equal(f.desk.liveWaiter(SID)?.waiter, a.waiter);
  f.desk.wakeDone(a.waiter, 'deadline');
  await poll;
  // Where both followed a continuation (a chain), or either does not say, the two cannot be told apart: refused, as
  // before — the cautious side.
  for (const [stop, waiter] of [[true, true], [undefined, true], [false, undefined], [null, true]]) {
    const g = env();
    g.desk.noteStopEnd(SID, { endKey: END, continued: true, ...(stop === undefined ? {} : { stopActive: stop }) });
    assert.deepEqual(g.desk.armWake(arm(waiter === undefined ? {} : { stopActive: waiter }), g.facts()), { exit: 'continued' }, `Stop ${stop}, waiter ${waiter}`);
  }
});

test('a newer turn closes the waiter (review-wake 2): a hook point of the main session or the index\'s evidence; a handed one closes as woke', async () => {
  const e = env();
  const { poll } = armed(e);
  assert.equal(e.desk.noteHookPoint(SID), true);
  assert.deepEqual(await poll, { exit: 'turn_started' });
  assert.equal(e.desk.wakeOf(SID).last.outcome, 'turn_started');
  const next = armed(e);
  assert.equal(e.desk.wakeTurnStarted(SID), true);
  assert.deepEqual(await next.poll, { exit: 'turn_started' });
  assert.equal(e.desk.wakeTurnStarted(SID), false, 'nothing live: nothing to close');
  const third = armed(e);
  e.clock.t += 1;
  const d = now(e);
  e.desk.authorizeWake(SID, d.id, { rev: d.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await third.poll;
  assert.equal(e.desk.noteHookPoint(SID), true);
  assert.equal(e.desk.wakeOf(SID).last.outcome, 'woke');
});

test('C25: what became of a handed directive — the marker delivers it; the waiter\'s word and a new turn make it woken; no sign and a rest again past the confirm time, unconfirmed', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const items = [now(e, '하나'), now(e, '둘'), now(e, '셋')].map((d) => e.desk.authorizeWake(SID, d.id, { rev: d.rev }));
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await poll;
  const [one, two, three] = items.map((d) => d.id);
  // Not yet known: no word, no new turn, not resting again.
  assert.equal(e.desk.confirmWake(SID, { woke: new Set(), turnTs: 1_000, resting: false }), false);
  // The waiter said it woke with one and two; the transcript has a newer assistant record: woken (inferred).
  e.desk.confirmWake(SID, { woke: new Set([one, two]), turnTs: 2_000, resting: false });
  assert.deepEqual(items.map((d) => e.desk.getDirective(SID, d.id).status), ['woken', 'woken', 'claimed']);
  // The marker of one is seen: delivered.
  e.desk.observeDelivered(SID, new Set([one]));
  assert.deepEqual([e.desk.getDirective(SID, one).status, e.desk.getDirective(SID, one).via], ['delivered', 'Wake']);
  // Three: the session rests again, but the confirm time has not passed — still on its way.
  e.desk.confirmWake(SID, { woke: new Set([one, two]), turnTs: 2_000, resting: true });
  assert.equal(e.desk.getDirective(SID, three).status, 'claimed');
  // Not sent again by itself: no hook point takes it, and the two-minute retry passes it by.
  e.clock.t += 130_000;
  e.desk.sweep();
  assert.equal(e.desk.getDirective(SID, three).status, 'claimed', 'the claim retry passes a wake by');
  assert.deepEqual(e.desk.claim(SID, { via: 'PostToolBatch' }), []);
  e.desk.confirmWake(SID, { woke: new Set([one, two]), turnTs: 2_000, resting: true });
  const left = e.desk.getDirective(SID, three);
  assert.equal(left.status, 'unconfirmed');
  assert.equal(left.wakeAt, undefined, 'no longer authorized: a wake the human sends again');
  assert.deepEqual(e.desk.claim(SID, { via: 'PostToolBatch' }), [], 'unconfirmed is never sent again by itself');
  // The human may send it again: wake it again, or edit it back into the queue.
  const again = e.desk.authorizeWake(SID, three, { rev: left.rev });
  assert.equal(again.status, 'pending');
  // A woken item cannot be taken back or changed: it went to the session as far as anyone can tell.
  assert.equal(e.desk.cancelDirective(SID, two, {}), false);
  assert.throws(() => e.desk.editDirective(SID, two, { text: 'x', rev: e.desk.getDirective(SID, two).rev }), (err) => err.code === 'already_delivered');
});

test('the transcript\'s clock is compared with itself only: ten minutes ahead of the desk, the record at the hand-over is not a new turn', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const d = now(e);
  e.desk.authorizeWake(SID, d.id, { rev: d.rev });
  const ahead = T0 + 10 * 60_000;
  e.desk.tryWake(SID, { resting: true, turnTs: ahead });
  await poll;
  e.desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: ahead, resting: false });
  assert.equal(e.desk.getDirective(SID, d.id).status, 'claimed', 'the waiter\'s word alone is no turn');
  // A hook point of the main session after the hand-over is evidence of a turn of its own.
  e.clock.t += 1;
  e.desk.noteHookPoint(SID);
  e.desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: ahead, resting: false });
  assert.equal(e.desk.getDirective(SID, d.id).status, 'woken');
});

test('a wake seen to have started a turn, where that cannot be written, is written by a heartbeat once there is room: a restart does not bring the words back as a draft', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const d = now(e);
  e.desk.authorizeWake(SID, d.id, { rev: d.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await poll;
  e.clock.t += 1;
  const write = e.state.write;
  e.state.write = () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
  try { assert.equal(e.desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: 2_000, resting: false }), true); } finally { e.state.write = write; }
  assert.equal(e.desk.getDirective(SID, d.id).status, 'woken');
  assert.ok(e.state.writeHealth().lastError, 'said in the write health until it is written');
  e.desk.own(1);
  assert.deepEqual([e.state.read(SID, 'directives').map((x) => x.status), e.state.writeHealth().lastError], [['woken'], null]);
});

test('a restart (D6): a woken item comes back woken, and its marker still delivers it; one authorized but not handed comes back a draft that no waiter takes', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const woken = now(e, '깨운 글');
  e.desk.authorizeWake(SID, woken.id, { rev: woken.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await poll;
  e.desk.confirmWake(SID, { woke: new Set([woken.id]), turnTs: 2_000, resting: false });
  const waiting = now(e, '깨우라고 했지만 아직');
  e.desk.authorizeWake(SID, waiting.id, { rev: waiting.rev });
  const unconfirmed = now(e, '확인 못 함');
  Object.assign(e.desk.find(SID, unconfirmed.id), { status: 'unconfirmed', via: 'Wake' });
  e.desk.persist(SID);

  const again = new Desk({ state: e.state, clock: () => e.clock.t, policy: () => ON });
  const back = (id) => again.getDirective(SID, id);
  assert.deepEqual([back(woken.id).status, back(woken.id).fromDisk], ['woken', true]);
  assert.deepEqual([back(waiting.id).status, back(waiting.id).wakeAt], ['draft', undefined]);
  assert.equal(back(unconfirmed.id).status, 'draft');
  again.observeDelivered(SID, new Set([woken.id, waiting.id]));
  assert.equal(back(woken.id).status, 'delivered', 'a woken item\'s marker delivers it, read from disk as it is');
  assert.equal(back(waiting.id).status, 'draft', 'a draft from disk is not delivered by a marker');
  // A waiter armed with the new tower hands over nothing the old one was told to.
  const a = arm();
  again.armWake(a, { ...FACTS, policy: ON });
  const p = again.pollWake(a.waiter, 25_000, { policy: ON });
  assert.deepEqual(again.tryWake(SID, { resting: true, turnTs: 1_000 }), []);
  again.wakeDone(a.waiter, 'deadline');
  await p;
});

test('streak: the wakes since the human last prompted, on the desk\'s clock — wakes, not items', async () => {
  const e = env();
  for (let i = 0; i < 2; i += 1) {
    const { poll } = armed(e);
    e.clock.t += 1;
    for (const text of ['가', '나']) { const d = now(e, `${text}${i}`); e.desk.authorizeWake(SID, d.id, { rev: d.rev }); }
    e.desk.tryWake(SID, { resting: true, turnTs: 1_000 + i });
    await poll;
    e.clock.t += 1;
  }
  assert.equal(e.desk.wakeOf(SID).streak, 2);
  e.desk.notePrompt(SID, 9_000);
  assert.equal(e.desk.wakeOf(SID).streak, 0);
});

test('moved: a waiter whose Claude Code now runs another session — /clear, /resume — is closed, at arming, at a poll and at a look', async () => {
  const e = env();
  const old = armed(e, { ppid: 777 });
  const now2 = armed(e, { sessionId: SID2, ppid: 777 });
  assert.deepEqual(await old.poll, { exit: 'moved' });
  assert.equal(e.desk.wakeOf(SID).last.outcome, 'moved');
  e.desk.wakeDone(now2.a.waiter, 'deadline');
  await now2.poll;
  // The registry says pid 555 runs another session now: the next look closes this one's waiter, and a poll says so.
  const f = env();
  const w = armed(f, { ppid: 555 });
  assert.deepEqual(f.desk.closeMovedWaiters((pid) => (pid === 555 ? SID2 : null)), [SID]);
  assert.deepEqual(await w.poll, { exit: 'moved' });
  const g = env();
  const a = arm({ ppid: 556 });
  g.desk.armWake(a, g.facts());
  assert.deepEqual(await g.desk.pollWake(a.waiter, 25_000, { policy: ON, owner: (pid) => (pid === 556 ? SID2 : null) }), { exit: 'moved' });
  // Its own session's entry, or none, is no move.
  const h = env();
  const own = armed(h, { ppid: 557 });
  assert.deepEqual(h.desk.closeMovedWaiters((pid) => (pid === 557 ? SID : null)), []);
  h.desk.wakeDone(own.a.waiter, 'deadline');
  await own.poll;
});

test('the signature of a session\'s wake moves when it is armed, closed or its window closes — never with a poll', async () => {
  const e = env();
  const empty = e.desk.wakeSignature(SID);
  const { a, poll } = armed(e);
  const armedSig = e.desk.wakeSignature(SID);
  assert.notEqual(armedSig, empty);
  e.clock.t += 20_000;
  const p = e.desk.pollWake(a.waiter, 5, { policy: ON });
  assert.equal(e.desk.wakeSignature(SID), armedSig, 'a poll changes nothing a view shows');
  e.clock.t += WAKE_LOST_MS;
  assert.notEqual(e.desk.wakeSignature(SID), armedSig, 'past its last poll by 40 s: no longer ready, before the sweep closes it');
  await p; await poll;
});

test('sweep grows with the waiters as a line does (growth)', () => {
  const desks = [16, 64].map((count) => {
    const e = env({ policy: { wake: { enabled: true, windowMinutes: 60, maxSessions: 64 } } });
    for (let i = 0; i < count; i += 1) e.desk.armWake(arm({ sessionId: `11111111-aaaa-4bbb-8ccc-${String(i).padStart(12, '0')}`, ppid: 1000 + i }), e.facts());
    return e.desk;
  });
  const r = growth(new Array(64).fill(desks[1]), new Array(16).fill(desks[0]), (list) => { for (let i = 0; i < 50; i += 1) list[0].sweep(); });
  assert.ok(r.ok, r.detail);
});

// ── the settle window and the arm, against a newer turn (W4-WAKE-1); the hand-over's own reason (W4-WAKE-3, S1); woken
// items and the open-item limit (F2); and the behaviours the mutations M3 left untested (F6) ───────────────────────────

test('the settle window takes a late answer for the waiter\'s own only while no record that opens a turn is newer than its mark — except the prompt its Stop answered (W4-WAKE-1)', () => {
  // Armed at the transcript's turnTs 1000 (its last answer then) after the human's prompt at 500.
  const own = env();
  armed(own);
  own.clock.t += 1_000;
  assert.equal(own.desk.wakeLateAnswer(SID, 2_000, 500), true, 'the newest opener is older than its mark: its own answer, written late');
  assert.equal(own.desk.liveWaiter(SID).turnTs, 2_000, 'which becomes its mark');
  // A turn Claude Code opened by itself (a notification) after its mark: the answer is that turn's, not the waiter's.
  const auto = env();
  armed(auto);
  auto.clock.t += 1_000;
  assert.equal(auto.desk.wakeLateAnswer(SID, 2_000, 1_500), false);
  assert.equal(auto.desk.liveWaiter(SID).turnTs, 1_000, 'its mark is not moved');
  // A one-message turn: its prompt (1200) came after the answer before it (1000) and its only answer is written late.
  const one = env();
  armed(one, {}, { turnTs: 1_000, promptTs: 1_200 });
  one.clock.t += 1_000;
  assert.equal(one.desk.wakeLateAnswer(SID, 1_300, 1_200), true, 'the opener is the prompt its Stop answered');
  // The same for a turn the tower woke: the wake's reminder (1200) is the prompt its Stop answered.
  const woke = env();
  armed(woke, {}, { turnTs: 1_000, promptTs: 500, openTs: 1_200 });
  woke.clock.t += 1_000;
  assert.equal(woke.desk.wakeLateAnswer(SID, 1_300, 1_200), true, 'a woken one-message turn');
  // Past the settle window, nothing is taken.
  const late = env();
  armed(late);
  late.clock.t += WAKE_SETTLE_MS;
  assert.equal(late.desk.wakeLateAnswer(SID, 2_000, 500), false);
});

test('a handed waiter takes no late answer: the woken turn\'s first answer, however soon, closes it as woke (M3)', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const d = now(e);
  e.desk.authorizeWake(SID, d.id, { rev: d.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await poll;
  e.clock.t += 500;
  assert.equal(e.desk.wakeLateAnswer(SID, 2_000, 500), false, 'within the settle window, but handed');
  assert.equal(e.desk.liveWaiter(SID).status, 'handed');
});

test('the arm guard: a waiter of a Stop whose report came, followed by a hook point of a newer turn, is not left ready (W4-WAKE-1)', () => {
  // The Stop reported its key, the human typed (UserPromptSubmit), then the Stop's waiter armed: refused as turn_started.
  const e = env();
  e.desk.noteStopEnd(SID, { endKey: END, continued: false });
  e.desk.noteHookPoint(SID);
  assert.deepEqual(e.desk.armWake(arm(), e.facts()), { exit: 'turn_started' });
  assert.equal(e.desk.wakeOf(SID).waiter, null);
  assert.equal(e.desk.wakeOf(SID).last.outcome, 'turn_started');
  // The hook point came before the Stop's report (the prompt of the turn that Stop ended): armed.
  const before = env();
  before.desk.noteHookPoint(SID);
  before.desk.noteStopEnd(SID, { endKey: END, continued: false });
  assert.ok(before.desk.armWake(arm(), before.facts()).key);
  // Another Stop's report (another key): not this waiter's Stop — nothing judged.
  const other = env();
  other.desk.noteStopEnd(SID, { endKey: 'ffffffffffffffff', continued: false });
  other.desk.noteHookPoint(SID);
  assert.ok(other.desk.armWake(arm(), other.facts()).key);
  // No key on the waiter, or no report yet: the guard judges nothing (two clocks are never mixed).
  const keyless = env();
  keyless.desk.noteStopEnd(SID, { endKey: END, continued: false });
  keyless.desk.noteHookPoint(SID);
  assert.ok(keyless.desk.armWake(arm({ endKey: null }), keyless.facts()).key);
  const early = env();
  early.desk.noteHookPoint(SID);
  assert.ok(early.desk.armWake(arm(), early.facts()).key);
});

test('after a hand-over the session\'s wake says it waits for the turn it woke (handed), not that no waiter came — until that turn\'s Stop arms a new one (W4-WAKE-3, S1)', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const d = now(e);
  e.desk.authorizeWake(SID, d.id, { rev: d.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await poll;
  const why = () => {
    const info = e.desk.wakeOf(SID);
    return wakeState({ policy: ON, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, waiter: info.waiter, last: info.last, now: e.clock.t }).why;
  };
  assert.equal(why(), 'handed', 'handed, the woken turn not seen yet');
  // The woken turn's hook point closes the handed waiter as woke: still waiting for that turn.
  e.desk.noteHookPoint(SID);
  assert.equal(e.desk.wakeOf(SID).last.outcome, 'woke');
  assert.equal(why(), 'handed');
  // Let go by the sweep with no turn seen: the same.
  const g = env();
  const w = armed(g);
  g.clock.t += 1;
  const x = now(g);
  g.desk.authorizeWake(SID, x.id, { rev: x.rev });
  g.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await w.poll;
  g.clock.t += WAKE_CONFIRM_MS;
  g.desk.sweep();
  assert.equal(g.desk.wakeOf(SID).last.outcome, 'woke');
  // That turn's Stop arms a new waiter: ready again.
  const next = armed(e);
  assert.equal(why(), null);
  e.desk.wakeDone(next.a.waiter, 'deadline');
  await next.poll;
});

test('woken items do not count against the open-item limit: they stand with the finished ones, and their marker still delivers them — after a restart too (F2)', async () => {
  const e = env();
  const limited = new Desk({ state: e.state, clock: () => e.clock.t, policy: () => ON, limits: { items: 3, wakeHandMs: 40 } });
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const a = arm();
    limited.armWake(a, e.facts());
    const p = limited.pollWake(a.waiter, 25_000, { policy: ON });
    e.clock.t += 1;
    const d = limited.queueDirective(SID, `깨운 글 ${i}`, { when: 'now' });
    limited.authorizeWake(SID, d.id, { rev: d.rev });
    limited.tryWake(SID, { resting: true, turnTs: 1_000 + i });
    await p;
    e.clock.t += 1;
    limited.confirmWake(SID, { woke: new Set([d.id]), turnTs: 2_000 + i, resting: false });
    assert.equal(limited.getDirective(SID, d.id).status, 'woken');
    ids.push(d.id);
  }
  // Five woken, the limit three: a new directive is still taken.
  const more = limited.queueDirective(SID, '하나 더', { when: 'now' });
  assert.equal(more.status, 'pending');
  limited.queueDirective(SID, '둘 더', { when: 'now' });
  limited.queueDirective(SID, '셋 더', { when: 'now' });
  assert.throws(() => limited.queueDirective(SID, '넷 더', { when: 'now' }), (err) => err.code === 'item_limit', 'the items that wait still count');
  // A woken item's marker still delivers it.
  limited.observeDelivered(SID, new Set([ids[0]]));
  assert.equal(limited.getDirective(SID, ids[0]).status, 'delivered');
  // Read back after a restart, the woken ones still do not count; and their marker still delivers them.
  const again = new Desk({ state: e.state, clock: () => e.clock.t, policy: () => ON, limits: { items: 4 } });
  assert.deepEqual(ids.slice(1).map((id) => again.getDirective(SID, id).status), ['woken', 'woken', 'woken', 'woken']);
  assert.equal(again.queueDirective(SID, '다시 뜬 뒤', { when: 'now' }).status, 'pending', 'three drafts and one new: four, the woken not counted');
  again.observeDelivered(SID, new Set([ids[1]]));
  assert.equal(again.getDirective(SID, ids[1]).status, 'delivered');
});

test('the history keeps woken items as finished ones: past HISTORY the oldest go, the items that wait never (F2)', async () => {
  const e = env();
  const desk = new Desk({ state: e.state, clock: () => e.clock.t, policy: () => ON, limits: { wakeHandMs: 40 } });
  const woken = [];
  for (let i = 0; i < 52; i += 1) {
    const a = arm();
    desk.armWake(a, e.facts());
    const p = desk.pollWake(a.waiter, 25_000, { policy: ON });
    e.clock.t += 1;
    const d = desk.queueDirective(SID, `w${i}`, { when: 'now' });
    desk.authorizeWake(SID, d.id, { rev: d.rev });
    desk.tryWake(SID, { resting: true, turnTs: 1_000 + i });
    await p;
    e.clock.t += 1;
    desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: 5_000 + i, resting: false });
    woken.push(d.id);
  }
  const waiting = desk.queueDirective(SID, '기다리는 것', { when: 'turnEnd' });
  const list = desk.listDirectives(SID).map((d) => d.id);
  assert.ok(list.includes(waiting.id));
  assert.equal(list.filter((id) => woken.includes(id)).length, 50, 'the newest fifty woken kept, as finished items are');
  assert.ok(!list.includes(woken[0]) && !list.includes(woken[1]));
});

test('a wake still on its way is not woken by the human\'s own turn: their prompt\'s hook point, or a turn the transcript says a prompt opened, since the hand-over says nothing of the wake (FA-N1)', async () => {
  const handed = () => {
    const e = env();
    const { poll } = armed(e);
    e.clock.t += 1;
    const d = now(e);
    e.desk.authorizeWake(SID, d.id, { rev: d.rev });
    e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
    return { e, d, poll };
  };
  // The human typed (UserPromptSubmit) after the hand-over: neither that hook point, the tool calls of their turn after
  // it, nor their turn's answer is the woken turn — even with the waiter's word, which it writes for every hand-over.
  const typed = handed();
  await typed.poll;
  typed.e.clock.t += 20_000;
  typed.e.desk.noteHookPoint(SID, 'UserPromptSubmit');
  typed.e.desk.noteHookPoint(SID, 'PreToolUse');
  typed.e.desk.confirmWake(SID, { woke: new Set([typed.d.id]), turnTs: 1_000, resting: false });
  assert.equal(typed.e.desk.getDirective(SID, typed.d.id).status, 'claimed', 'hook points of the human\'s turn');
  typed.e.desk.confirmWake(SID, { woke: new Set([typed.d.id]), turnTs: 3_000, openTs: 2_500, resting: false });
  assert.equal(typed.e.desk.getDirective(SID, typed.d.id).status, 'claimed', 'their turn\'s answer');
  // It stays for the human to send again: unconfirmed once the session rests again past the confirm time.
  typed.e.clock.t += WAKE_CONFIRM_MS;
  typed.e.desk.confirmWake(SID, { woke: new Set([typed.d.id]), turnTs: 3_000, openTs: 2_500, resting: true });
  assert.equal(typed.e.desk.getDirective(SID, typed.d.id).status, 'unconfirmed');
  // A turn a record opened after the hand-over's mark (a prompt, a notification) explains a newer answer, hook points
  // of that turn included.
  const opener = handed();
  await opener.poll;
  opener.e.clock.t += 1;
  opener.e.desk.noteHookPoint(SID, 'PreToolUse');
  opener.e.desk.confirmWake(SID, { woke: new Set([opener.d.id]), turnTs: 3_000, openTs: 2_500, resting: false });
  assert.equal(opener.e.desk.getDirective(SID, opener.d.id).status, 'claimed');
  // The woken turn itself, as before: no human prompt and no opener since the mark — a tool call of that turn, or its
  // answer, makes the item woken (inferred).
  const woke = handed();
  await woke.poll;
  woke.e.clock.t += 1;
  woke.e.desk.noteHookPoint(SID, 'PreToolUse');
  woke.e.desk.confirmWake(SID, { woke: new Set([woke.d.id]), turnTs: 1_000, openTs: 500, resting: false });
  assert.equal(woke.e.desk.getDirective(SID, woke.d.id).status, 'woken', 'a hook point of the woken turn');
  const answered = handed();
  await answered.poll;
  answered.e.desk.confirmWake(SID, { woke: new Set([answered.d.id]), turnTs: 3_000, openTs: 500, resting: false });
  assert.equal(answered.e.desk.getDirective(SID, answered.d.id).status, 'woken', 'its answer');
});

test('the woken turn\'s own prompt (UserPromptSubmit holding the tower\'s wake text, noteHookPoint \'Wake\') is its sign, whatever else the transcript shows: a turn-opening record after the mark is then that turn\'s own (FA-N1)', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const d = now(e);
  e.desk.authorizeWake(SID, d.id, { rev: d.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await poll;
  e.clock.t += 1;
  e.desk.noteHookPoint(SID, 'Wake', ['other-item']);
  e.desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: 1_000, openTs: 2_500, resting: false });
  assert.equal(e.desk.getDirective(SID, d.id).status, 'claimed', 'a prompt naming other items is no sign of this one');
  e.desk.noteHookPoint(SID, 'Wake', [d.id]);
  e.desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: 1_000, openTs: 2_500, resting: false });
  assert.equal(e.desk.getDirective(SID, d.id).status, 'woken');
  // An unconfirmed one, too, when the woken turn's prompt comes late.
  const f = env();
  const w = armed(f);
  f.clock.t += 1;
  const x = now(f);
  f.desk.authorizeWake(SID, x.id, { rev: x.rev });
  f.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await w.poll;
  f.clock.t += WAKE_CONFIRM_MS;
  f.desk.confirmWake(SID, { woke: new Set(), turnTs: 1_000, resting: true });
  assert.equal(f.desk.getDirective(SID, x.id).status, 'unconfirmed');
  f.clock.t += 1;
  f.desk.noteHookPoint(SID, 'Wake', [x.id]);
  f.desk.confirmWake(SID, { woke: new Set([x.id]), turnTs: 1_000, openTs: 2_500, resting: false });
  assert.equal(f.desk.getDirective(SID, x.id).status, 'woken');
});

test('a prompt that names other items is still another turn for the item it does not name: its hook points and answer say nothing of that wake (verifier ad5d764 probe G)', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const a = now(e);
  e.desk.authorizeWake(SID, a.id, { rev: a.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await poll;
  e.clock.t += 1;
  // The human pastes an old wake text into their prompt: it names an item that is not this one.
  e.desk.noteHookPoint(SID, 'Wake', ['lx0abc-0011223344']);
  e.desk.noteHookPoint(SID, 'PreToolUse');
  e.desk.confirmWake(SID, { woke: new Set([a.id]), turnTs: 1_000, resting: false });
  assert.equal(e.desk.getDirective(SID, a.id).status, 'claimed');
});

test('one wake\'s own prompt is a sign of its items only: an earlier wake left unconfirmed stays the human\'s to send again (FA-N1, verifier probe E)', async () => {
  const e = env();
  const first = armed(e);
  e.clock.t += 1;
  const a = now(e, '첫 번째');
  e.desk.authorizeWake(SID, a.id, { rev: a.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await first.poll;
  e.clock.t += WAKE_CONFIRM_MS;
  e.desk.confirmWake(SID, { woke: new Set([a.id]), turnTs: 1_000, resting: true });
  assert.equal(e.desk.getDirective(SID, a.id).status, 'unconfirmed');
  // The human typed; later a second wake goes, and its turn's prompt names it alone.
  e.clock.t += 1_000;
  e.desk.noteHookPoint(SID, 'UserPromptSubmit');
  e.clock.t += 60_000;
  const second = armed(e);
  e.clock.t += 1;
  const b = now(e, '두 번째');
  e.desk.authorizeWake(SID, b.id, { rev: b.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 5_000 });
  await second.poll;
  e.clock.t += 1;
  e.desk.noteHookPoint(SID, 'Wake', [b.id]);
  e.desk.confirmWake(SID, { woke: new Set([a.id, b.id]), turnTs: 6_000, openTs: 5_500, resting: false });
  assert.deepEqual([e.desk.getDirective(SID, a.id).status, e.desk.getDirective(SID, b.id).status], ['unconfirmed', 'woken']);
});

test('an unconfirmed wake comes to woken once the turn shows after all — the waiter\'s word and a newer turn — and to delivered by its marker (F2, W4-WAKE-2)', async () => {
  const e = env();
  const { poll } = armed(e);
  e.clock.t += 1;
  const d = now(e);
  e.desk.authorizeWake(SID, d.id, { rev: d.rev });
  e.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await poll;
  e.clock.t += WAKE_CONFIRM_MS;
  e.desk.confirmWake(SID, { woke: new Set(), turnTs: 1_000, resting: true });
  assert.equal(e.desk.getDirective(SID, d.id).status, 'unconfirmed');
  // A newer turn without the waiter's word is not enough.
  e.desk.confirmWake(SID, { woke: new Set(), turnTs: 3_000, resting: false });
  assert.equal(e.desk.getDirective(SID, d.id).status, 'unconfirmed');
  // The waiter's word is there for every hand-over: a newer turn that a record the transcript names opened (the human's
  // prompt, a notification) after the hand-over's mark is that record's turn, not the woken one (FA-2) — and a hook
  // point alone (the human's UserPromptSubmit) says nothing of it either.
  e.desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: 3_000, openTs: 2_500, resting: false });
  assert.equal(e.desk.getDirective(SID, d.id).status, 'unconfirmed', 'an opener newer than the mark');
  e.desk.noteHookPoint(SID);
  e.desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: 1_000, resting: false });
  assert.equal(e.desk.getDirective(SID, d.id).status, 'unconfirmed', 'a hook point and no newer answer');
  // The waiter said it woke with it, and a newer turn: woken (inferred).
  assert.equal(e.desk.confirmWake(SID, { woke: new Set([d.id]), turnTs: 3_000, resting: false }), true);
  assert.equal(e.desk.getDirective(SID, d.id).status, 'woken');
  // Its marker delivers it.
  e.desk.observeDelivered(SID, new Set([d.id]));
  assert.equal(e.desk.getDirective(SID, d.id).status, 'delivered');
  // An unconfirmed item's marker delivers it straight away, too.
  const f = env();
  const w = armed(f);
  f.clock.t += 1;
  const x = now(f);
  f.desk.authorizeWake(SID, x.id, { rev: x.rev });
  f.desk.tryWake(SID, { resting: true, turnTs: 1_000 });
  await w.poll;
  f.clock.t += WAKE_CONFIRM_MS;
  f.desk.confirmWake(SID, { woke: new Set(), turnTs: 1_000, resting: true });
  f.desk.observeDelivered(SID, new Set([x.id]));
  assert.equal(f.desk.getDirective(SID, x.id).status, 'delivered');
});
