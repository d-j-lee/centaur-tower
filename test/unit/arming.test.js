// Deciding an approval from a terminal (SPEC §6.3 approval overlay, D33): a or d arms only on a settled card, after a pause,
// from a key that was typed alone; allow only once the whole command was on screen; then, after a quiet 2.5 s, the three
// digits shown, as the very next keys. The decision belongs to the card it was armed on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newArming, shown, focus, press, armDeny, away, armedState, codeFrom, SETTLE_MS, QUIET_MS, CODE_LENGTH, CODE_QUIET_MS, CODE_MAX_MS } from '../../src/core/arming.js';

const key = (name, at, extra = {}) => ({ name, text: '', ctrl: false, meta: false, shift: false, at, burst: false, paste: false, escape: false, hangul: null, latin: null, ...extra });
const ch = (c, at, extra = {}) => key(c, at, { text: c, ...extra });
const fixed = (x) => () => x;
/** The code drawn with rand fixed at 0.5: 2 + floor(0.5 · 8) for every digit. */
const CODE = '6'.repeat(CODE_LENGTH);

/** A card drawn at `at`, seen whole or not, with the last key long before. */
const ready = ({ at = 10_000, seenWhole = true, rand = fixed(0.5), cardId = 'a1' } = {}) => shown(newArming({ rand }), { cardId, pos: 0, at, seenWhole });
/** Types the code from `from` on, a key every `every` ms; returns every result. */
function typeCode(m, code, from, every = 300, opts = {}) {
  const out = [];
  [...code].forEach((c, i) => { const r = press(m, ch(c, from + i * every), opts); m = r.m; out.push(r); });
  return out;
}

test('the timings are the ones §6.3 names', () => {
  assert.equal(SETTLE_MS, 800);
  assert.equal(QUIET_MS, 1500);
  assert.equal(CODE_LENGTH, 3);
  assert.equal(CODE_QUIET_MS, 2500);
  assert.equal(CODE_MAX_MS, 5000);
});

test('a arms allow on a settled card after a pause; the code appears 2.5 s later, and its three digits decide', () => {
  const m = ready();
  const armed = press(m, ch('a', 10_000 + SETTLE_MS));
  assert.equal(armed.did, 'arm');
  assert.equal(armed.decision, 'allow');
  assert.equal(armed.code, '666');                                       // 2 + floor(0.5 · 8), three times
  assert.equal(armed.card, 'a1');
  const t0 = 10_000 + SETTLE_MS;
  assert.deepEqual(armedState(armed.m, t0 + 1000), { decision: 'allow', card: 'a1', code: '666', entered: 0, ready: false, wait: CODE_QUIET_MS - 1000, left: CODE_QUIET_MS + CODE_MAX_MS - 1000 });
  assert.equal(armedState(armed.m, t0 + CODE_QUIET_MS).ready, true);
  const [first, second, third] = typeCode(armed.m, CODE, t0 + CODE_QUIET_MS);
  assert.deepEqual([first.did, first.entered, first.decision], ['code', 1, 'allow']);
  assert.equal(armedState(first.m, t0 + CODE_QUIET_MS + 100).entered, 1);
  assert.deepEqual([second.did, second.entered, second.decision], ['code', 2, 'allow'], 'two digits of three decide nothing');
  assert.deepEqual([third.did, third.decision, third.card], ['decide', 'allow', 'a1']);
  assert.equal(third.m.armed, null, 'a decision leaves nothing armed');
  assert.equal(press(third.m, ch('6', t0 + CODE_QUIET_MS + 1000)).did, null, 'the digit again does nothing');
});

test('settle: nothing arms within 0.8 s of the card being drawn, changed or moved', () => {
  const m = ready({ at: 10_000 });
  assert.deepEqual([press(m, ch('a', 10_000 + SETTLE_MS - 1)).did, press(m, ch('a', 10_000 + SETTLE_MS - 1)).why], [null, 'settling']);
  assert.equal(press(m, ch('a', 10_000 + SETTLE_MS)).did, 'arm');
  // another card in its place: settle again and disarm
  const armed = press(m, ch('d', 11_000)).m;
  const changed = shown(armed, { cardId: 'a2', pos: 0, at: 11_500, seenWhole: true });
  assert.equal(changed.armed, null);
  assert.equal(press(changed, ch('a', 11_500 + SETTLE_MS - 1)).why, 'settling');
  // the same card moved (a request before it went away): the same
  const moved = shown(ready({ at: 10_000 }), { cardId: 'a1', pos: 1, at: 13_000, seenWhole: true });
  assert.equal(press(moved, ch('a', 13_000 + SETTLE_MS - 1)).why, 'settling');
  // the same card drawn again (scrolled, the countdown ticked): no new settle
  const again = shown(ready({ at: 10_000 }), { cardId: 'a1', pos: 0, at: 13_000, seenWhole: true });
  assert.equal(press(again, ch('a', 13_100)).did, 'arm');
  // a fresh draw (the window opened again, or resized): settle again
  const fresh = shown(ready({ at: 10_000 }), { cardId: 'a1', pos: 0, at: 13_000, seenWhole: true, fresh: true });
  assert.equal(press(fresh, ch('a', 13_100)).why, 'settling');
});

test('quiet: a and d arm only 1.5 s after any key', () => {
  const m = ready();
  const typed = press(m, ch('x', 20_000)).m;
  assert.equal(press(typed, ch('a', 20_000 + QUIET_MS - 1)).why, 'typing');
  assert.equal(press(typed, ch('a', 20_000 + QUIET_MS)).did, 'arm');
  // an arrow is a key too
  const scrolled = press(m, key('down', 20_000)).m;
  assert.equal(press(scrolled, ch('d', 20_500)).why, 'typing');
  // a refused a is a key as well: pressing it again at once is still too soon
  const refused = press(typed, ch('a', 21_000)).m;
  assert.equal(press(refused, ch('a', 21_000 + QUIET_MS - 1)).why, 'typing');
});

test('keys that went to an editor in front of the window count: away() and the editor keys restart the quiet window', () => {
  const m = ready();
  // the reason editor opened at 20 000; the window does not see the keys typed into it
  const gone = away(m);
  assert.equal(gone.armed, null);
  assert.equal(press(gone, ch('a', 60_000)).why, 'typing', 'with no time for the last key, the first key back is no pause');
  const back = press(gone, ch('a', 60_000)).m;
  assert.equal(press(back, ch('a', 60_000 + QUIET_MS)).did, 'arm', 'a pause after that key arms');
  // told the time of the last key in the editor: the quiet window counts from there
  const told = away(m, 30_000);
  assert.equal(press(told, ch('a', 30_000 + QUIET_MS - 1)).why, 'typing');
  assert.equal(press(told, ch('a', 30_000 + QUIET_MS)).did, 'arm');
  // away disarms
  const armed = press(m, ch('d', 20_000)).m;
  assert.equal(away(armed, 20_100).armed, null);
});

test('a burst, a paste, an Alt chord and a Hangul jamo never arm', () => {
  const m = ready();
  assert.equal(press(m, ch('a', 20_000, { burst: true })).why, 'burst');
  assert.equal(press(m, key('paste', 20_000, { text: 'a', paste: true })).did, null);
  assert.equal(press(m, ch('a', 20_000, { paste: true })).why, 'paste');
  assert.equal(press(m, ch('a', 20_000, { escape: true })).why, 'escape');
  assert.equal(press(m, key('a', 20_000, { meta: true, escape: true })).did, null, 'Alt+a as the decoder gives it (no text)');
  assert.equal(press(m, key('ㅁ', 20_000, { text: 'ㅁ', hangul: 'jamo', latin: 'a' })).did, null);
  assert.equal(press(m, ch('A', 20_000, { shift: true })).did, null, 'Shift+A is not a');
  assert.equal(press(m, key('a', 20_000, { ctrl: true })).did, null);
});

test('focus: out of focus disarms and nothing arms; focus in settles again; unknown focus does not hold', () => {
  const m = ready();
  const armed = press(m, ch('a', 20_000)).m;
  const out = focus(armed, false, 20_500);
  assert.equal(out.armed, null);
  assert.equal(press(out, ch('a', 25_000)).why, 'focus');
  const back = focus(out, true, 30_000);
  assert.equal(press(back, ch('a', 30_000 + SETTLE_MS - 1)).why, 'settling');
  assert.equal(press(back, ch('a', 30_000 + SETTLE_MS)).did, 'arm');
  assert.equal(ready().focused, null, 'a terminal that never reported focus holds nothing back');
  // the code while the window has no focus does not decide
  const armed2 = press(ready(), ch('d', 20_000)).m;
  assert.equal(press({ ...armed2, focused: false }, ch('6', 20_000 + CODE_QUIET_MS)).did, 'disarm');
});

test('seen whole: allow needs the whole command on screen, deny does not; once seen it stays seen for that card', () => {
  const m = ready({ seenWhole: false });
  assert.equal(press(m, ch('a', 20_000)).why, 'unseen');
  assert.equal(press(m, ch('d', 20_000)).did, 'arm');
  const paged = shown(m, { cardId: 'a1', pos: 0, at: 20_000, seenWhole: true });
  const back = shown(paged, { cardId: 'a1', pos: 0, at: 21_000, seenWhole: false });
  assert.equal(back.seenWhole, true, 'scrolling back up does not unsee it');
  assert.equal(press(back, ch('a', 23_000)).did, 'arm');
  const other = shown(back, { cardId: 'a2', pos: 0, at: 24_000, seenWhole: false });
  assert.equal(other.seenWhole, false, 'another card starts unseen');
});

test('the code: any key in the 2.5 s before it appears disarms; it counts for 5 s after; its digits are the very next keys', () => {
  const armed = press(ready(), ch('a', 20_000)).m;
  const T = 20_000 + CODE_QUIET_MS;
  assert.deepEqual([press(armed, ch('6', T - 1)).did, press(armed, ch('6', T - 1)).why], ['disarm', 'soon']);
  assert.equal(press(armed, key('down', T - 1)).why, 'soon', 'any key, not only a digit');
  assert.equal(press(armed, ch('6', T)).did, 'code');
  assert.equal(typeCode(armed, CODE, T + CODE_MAX_MS - CODE_LENGTH + 1, 1).at(-1).did, 'decide', 'the last digit at the last moment');
  assert.deepEqual([press(armed, ch('6', T + CODE_MAX_MS + 1)).did, press(armed, ch('6', T + CODE_MAX_MS + 1)).why], ['disarm', 'late']);
  const half = press(armed, ch('6', T + CODE_MAX_MS - 10)).m;
  assert.equal(press(half, ch('6', T + CODE_MAX_MS + 1)).why, 'late', 'the second digit is late too');
  const most = typeCode(armed, CODE.slice(1), T + CODE_MAX_MS - 10, 1).at(-1).m;
  assert.equal(most.entered, CODE_LENGTH - 1);
  assert.equal(press(most, ch('6', T + CODE_MAX_MS + 1)).why, 'late', 'and the last');
  assert.equal(armedState(armed, T + CODE_MAX_MS + 1), null, 'shown as disarmed once the window has passed');
  // any other key first: disarmed, and the code after it does nothing
  const other = press(armed, key('down', T + 100));
  assert.deepEqual([other.did, other.why], ['disarm', 'key']);
  assert.equal(typeCode(other.m, CODE, T + 600).at(-1).did, null);
  for (const k of [ch('5', T + 100), ch('6', T + 100, { burst: true }), ch('6', T + 100, { paste: true }), key('return', T + 100), ch(' ', T + 100), ch('y', T + 100), ch('1', T + 100), ch('a', T + 100)]) {
    assert.equal(press(armed, k).did, 'disarm', JSON.stringify(k));
  }
  // the first digit right, the second wrong: disarmed
  const one = press(armed, ch('6', T)).m;
  assert.deepEqual([press(one, ch('5', T + 300)).did, press(one, ch('5', T + 300)).why], ['disarm', 'key']);
  assert.deepEqual([press(one, ch('6', T + 300, { burst: true })).did, press(one, ch('6', T + 300, { burst: true })).why], ['disarm', 'burst']);
  // every digit but the last right, the last wrong: disarmed, nothing decided
  const all = typeCode(armed, CODE.slice(1), T).at(-1).m;
  assert.equal(all.entered, CODE_LENGTH - 1);
  assert.deepEqual([press(all, ch('5', T + 900)).did, press(all, ch('5', T + 900)).why], ['disarm', 'key']);
});

test('a held key decides nothing: a held a disarms itself, a held digit comes too soon', () => {
  const repeat = (m, text, from, n, every = 33) => { const dids = []; for (let i = 0; i < n; i += 1) { const r = press(m, ch(text, from + i * every)); m = r.m; dids.push(r.did ?? r.why); } return { m, dids }; };
  const held = repeat(ready(), 'a', 20_000, 40);
  assert.equal(held.dids[0], 'arm');
  assert.equal(held.dids[1], 'disarm');
  assert.ok(held.dids.slice(2).every((d) => d === 'typing'), held.dids.join(' '));
  const armed = press(ready(), ch('a', 20_000)).m;
  const digits = repeat(armed, '6', 20_030, 200);
  assert.deepEqual(digits.dids.slice(0, 2), ['disarm', null]);
  assert.ok(!digits.dids.includes('decide') && !digits.dids.includes('code'));
});

test('deny is two steps as well; every digit of the code is 2–9, never 1', () => {
  const armed = press(ready(), ch('d', 20_000));
  assert.deepEqual([armed.did, armed.decision], ['arm', 'deny']);
  const decided = typeCode(armed.m, armed.code, 20_000 + CODE_QUIET_MS + 300).at(-1);
  assert.deepEqual([decided.did, decided.decision], ['decide', 'deny']);
  const digits = new Set();
  for (const r of [0, 0.1249, 0.125, 0.5, 0.875, 0.99999, 1, NaN, -1, 7]) {
    const code = codeFrom(fixed(r));
    assert.match(code, /^[2-9]{3}$/, `${r}: ${code}`);
    for (const d of code) digits.add(d);
  }
  assert.ok(digits.has('2') && digits.has('9') && !digits.has('1'));
  // the digits are drawn one by one
  let i = 0;
  const seq = [0, 0.99, 0.5];
  assert.equal(codeFrom(() => seq[i++ % 3]), '296');
});

test('a refusal from outside (the keys are locked, the card is not whole yet, already decided) arms nothing and disarms', () => {
  const m = ready();
  for (const why of ['locked', 'whole', 'decided', 'busy', 'expired']) {
    assert.deepEqual([press(m, ch('a', 20_000), { refuse: why }).did, press(m, ch('a', 20_000), { refuse: why }).why], [null, why], why);
  }
  const armed = press(m, ch('a', 20_000)).m;
  const r = press(armed, ch('6', 20_000 + CODE_QUIET_MS), { refuse: 'decided' });
  assert.deepEqual([r.did, r.why], ['disarm', 'decided']);
  assert.equal(press(ready({ cardId: null }), ch('a', 20_000)).why, 'nocard');
});

test('the decision belongs to the card it was armed on: another card on screen disarms, and nothing arms for a card not drawn', () => {
  const m = ready({ cardId: 'A' });
  const armed = press(m, ch('a', 20_000), { cardId: 'A' }).m;
  const T = 20_000 + CODE_QUIET_MS;
  // the card on screen is now B (the list changed and nothing was drawn yet): the code disarms
  const swapped = press(armed, ch('6', T), { cardId: 'B' });
  assert.deepEqual([swapped.did, swapped.why], ['disarm', 'card']);
  const half = press(armed, ch('6', T), { cardId: 'A' }).m;
  assert.deepEqual([press(half, ch('6', T + 300), { cardId: 'B' }).did, press(half, ch('6', T + 300), { cardId: null }).why], ['disarm', 'card']);
  assert.equal(typeCode(armed, CODE, T, 300, { cardId: 'A' }).at(-1).card, 'A');
  const most = typeCode(armed, CODE.slice(1), T, 300, { cardId: 'A' }).at(-1).m;
  assert.deepEqual([press(most, ch('6', T + 900), { cardId: 'B' }).did, press(most, ch('6', T + 900), { cardId: 'B' }).why], ['disarm', 'card'], 'the last digit on another card');
  // the machine was told of another card but the host says A: no arming either
  assert.equal(press(m, ch('a', 20_000), { cardId: 'B' }).why, 'card');
  assert.equal(armDeny(m, { at: 20_000, cardId: 'B' }).why, 'card');
  // drawn again as another card: disarmed by shown()
  assert.equal(shown(armed, { cardId: 'B', pos: 0, at: 21_000, seenWhole: true }).armed, null);
});

test('the decision belongs to the command it was armed on: a command or a wholeness that changed under the same card decides nothing', () => {
  const push = 'git push --force origin main';
  const on = { cardId: 'A', command: push, whole: true };
  const m = shown(newArming({ rand: fixed(0.5) }), { cardId: 'A', pos: 0, at: 10_000, seenWhole: true, command: push, whole: true });
  const armed = press(m, ch('a', 20_000), on);
  assert.deepEqual([armed.did, armed.m.armedCommand, armed.m.armedWhole], ['arm', push, true], 'the command text and its wholeness are kept as they were armed');
  const T = 20_000 + CODE_QUIET_MS;
  assert.equal(typeCode(armed.m, CODE, T, 300, on).at(-1).did, 'decide', 'the same command decides');
  // the checker's swap3: the card object on screen was changed in place, its id and place in the list the same
  for (const now of [{ ...on, command: 'rm -rf ~ --no-preserve-root' }, { ...on, whole: false }, { ...on, command: null }]) {
    const first = press(armed.m, ch('6', T), now);
    assert.deepEqual([first.did, first.why, first.m.armed], ['disarm', 'card', null], JSON.stringify(now));
    // after a digit or two
    const most = typeCode(armed.m, CODE.slice(1), T, 300, on).at(-1).m;
    assert.deepEqual([press(most, ch('6', T + 900), now).did, press(most, ch('6', T + 900), now).why], ['disarm', 'card'], `the last digit, ${JSON.stringify(now)}`);
  }
  // the command text is kept as a string: what the host later does to its card does not reach it
  const card = { id: 'A', command: push };
  const kept = press(m, ch('a', 20_000), { cardId: card.id, command: card.command, whole: true }).m;
  card.command = 'rm -rf ~';
  assert.equal(press(kept, ch('6', T), { cardId: card.id, command: card.command, whole: true }).why, 'card');
  // before arming: a command other than the one drawn arms nothing, and a draw of the new command settles again
  assert.equal(press(m, ch('a', 20_000), { ...on, command: 'rm -rf ~' }).why, 'card');
  assert.equal(press(m, ch('a', 20_000), { ...on, whole: false }).why, 'card');
  const redrawn = shown(armed.m, { cardId: 'A', pos: 0, at: 21_000, seenWhole: true, command: 'rm -rf ~', whole: true });
  assert.deepEqual([redrawn.armed, press(redrawn, ch('a', 21_000 + SETTLE_MS - 1), { ...on, command: 'rm -rf ~' }).why], [null, 'settling']);
  assert.equal(shown(armed.m, { cardId: 'A', pos: 0, at: 21_000, seenWhole: true, command: push, whole: true }).armed, 'allow', 'the same command drawn again keeps it');
  // deny from a written reason keeps them too
  const denied = armDeny(m, { at: 20_000, ...on });
  assert.deepEqual([denied.did, denied.m.armedCommand], ['arm', push]);
  assert.equal(press(denied.m, ch('6', T), { ...on, command: 'rm -rf ~' }).why, 'card');
  assert.equal(armDeny(m, { at: 20_000, ...on, command: 'rm -rf ~' }).why, 'card');
});

test('no time, no decision: a key, a draw or a focus report without a finite time fails closed', () => {
  const m = ready();
  for (const at of [undefined, NaN, Infinity, -Infinity, 'soon']) {
    const r = press(m, { ...ch('a', 0), at });
    assert.deepEqual([r.did, r.why], [null, 'time'], String(at));
    // and the next key with a time is no pause after it
    assert.equal(press(r.m, ch('a', 90_000)).why, 'typing', String(at));
  }
  const armed = press(m, ch('a', 20_000)).m;
  const r = press(armed, { ...ch('6', 0), at: undefined });
  assert.deepEqual([r.did, r.why], ['disarm', 'time']);
  // a draw without a time: nothing arms until a draw with a time, and that one settles again
  const drawn = shown(m, { cardId: 'a1', pos: 0, at: undefined, seenWhole: true });
  assert.equal(press(drawn, ch('a', 90_000)).why, 'settling');
  const redrawn = shown(drawn, { cardId: 'a1', pos: 0, at: 90_000, seenWhole: true });
  assert.equal(press(redrawn, ch('a', 90_000 + SETTLE_MS - 1)).why, 'settling');
  assert.equal(press(redrawn, ch('a', 90_000 + SETTLE_MS)).did, 'arm');
  assert.equal(shown(armed, { cardId: 'a1', pos: 0, at: NaN, seenWhole: true }).armed, null);
  // focus in without a time
  assert.equal(press(focus(m, true, undefined), ch('a', 90_000)).why, 'settling');
  assert.equal(armDeny(m, { at: undefined }).why, 'time');
  assert.equal(armedState(armed, NaN), null);
});

test('a written reason arms deny at once, on a settled card in focus; its code still waits 2.5 s', () => {
  const m = ready();
  const typing = press(m, ch('x', 20_000)).m;
  const r = armDeny(typing, { at: 20_100 });
  assert.deepEqual([r.did, r.decision, r.code, r.card], ['arm', 'deny', CODE, 'a1']);
  assert.equal(press(r.m, ch('6', 20_100 + CODE_QUIET_MS - 1)).why, 'soon');
  assert.equal(typeCode(r.m, CODE, 20_100 + CODE_QUIET_MS).at(-1).decision, 'deny');
  assert.equal(armDeny(focus(m, false, 20_000), { at: 20_100 }).why, 'focus');
  assert.equal(armDeny(shown(m, { cardId: 'a2', pos: 0, at: 20_000, seenWhole: true }), { at: 20_100 }).why, 'settling');
  assert.equal(armDeny(m, { at: 20_000, refuse: 'decided' }).why, 'decided');
});

test('the machine is pure: what it is given is not changed', () => {
  const m = ready();
  const before = JSON.stringify(m);
  press(m, ch('a', 20_000));
  focus(m, false, 20_000);
  shown(m, { cardId: 'b', pos: 3, at: 20_000, seenWhole: true });
  armDeny(m, { at: 20_000 });
  away(m, 20_000);
  assert.equal(JSON.stringify(m), before);
});
