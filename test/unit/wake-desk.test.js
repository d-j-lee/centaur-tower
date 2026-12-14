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
import { Desk, DeskError, WAKE_HAND_MS } from '../../src/store/desk.js';
import { wakeUntil, WAKE_LOST_MS, WAKE_BUDGET } from '../../src/core/wake.js';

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
