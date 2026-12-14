// The cockpit's keys (D33, D34): a key typed for another pane must not act, and a deliberate human acts in two keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import { KEYMAP, COMMANDS, newKeys, step, ask, pending, bindings, keyOf, label, QUIET_VIEW_MS, QUIET_ACT_MS, CONFIRM_QUIET_MS, CONFIRM_MAX_MS, LOCK_STRAYS, LOCK_WINDOW_MS } from '../../src/core/keymap.js';
import { CODE_LENGTH } from '../../src/core/arming.js';
import { decode, newDecoder, BURST_MS } from '../../src/cli/tty/input.js';
import { ko as keysKo, en as keysEn } from '../../web/js/strings/keys.js';
import { ko as stopKo, en as stopEn } from '../../web/js/strings/stop.js';
import { ko as launchKo, en as launchEn } from '../../web/js/strings/launch.js';

// A command's words live with its feature's strings (C16): most in keys.js, the stop's in stop.js (D85), opening a
// terminal's in launch.js (D89).
const ko = { ...keysKo, ...stopKo, ...launchKo };
const en = { ...keysEn, ...stopEn, ...launchEn };

// Keys as the key decoder (src/cli/tty/input.js) hands them over.
const key = (name, at, extra = {}) => ({ name, text: '', ctrl: false, meta: false, shift: false, at, burst: false, paste: false, escape: false, hangul: null, latin: null, ...extra });
const ch = (c, at, extra = {}) => (c === ' ' ? key('space', at, { text: ' ', ...extra }) : /^[A-Z]$/.test(c) ? key(c.toLowerCase(), at, { text: c, shift: true, ...extra }) : key(c, at, { text: c, ...extra }));
const ctrl = (c, at, extra = {}) => key(c, at, { ctrl: true, ...extra });
const jamo = (c, latin, at) => key(c, at, { text: c, hangul: 'jamo', latin });
const syllable = (c, at) => key(c, at, { text: c, hangul: 'syllable' });
const ENTER = (at) => key('return', at);
const ESC = (at) => key('escape', at);
const TAB = (at) => key('tab', at);
const fixed = (x) => () => x;
/** The code a fixed rand draws: the same digit CODE_LENGTH times. */
const same = (d) => d.repeat(CODE_LENGTH);
const CODE_RE = new RegExp(`^[2-9]{${CODE_LENGTH}}$`);

/** Types a code into a confirm line from `from` on, a key every 300 ms; returns the last answer. */
function code(s, digits, from, opts = {}) {
  let out = null;
  [...digits].forEach((c, i) => { const r = step(s, ch(c, from + i * 300), { now: 0, ...opts }); s = r.s; out = r.out; });
  return out;
}

/** Runs keys through the machine, in one mode; returns the outputs and the last state. */
function run(keys, opts = {}, s = newKeys({ rand: fixed(0.5) })) {
  const outs = [];
  for (const k of keys) { const r = step(s, k, { now: k.at, mode: 'normal', ...opts }); s = r.s; outs.push(r.out); }
  return { outs, s, last: outs.at(-1) };
}

test('KEYMAP: no key is bound twice in a mode, every bound command has a class and a string in Korean and English', () => {
  for (const mode of ['normal', 'edit', 'approval', 'overlay']) {
    const seen = new Set();
    for (const { key: k, id } of KEYMAP[mode]) {
      assert.ok(!seen.has(k), `${mode}: ${k} bound twice`);
      seen.add(k);
      assert.ok(COMMANDS[id], `${mode}: ${k} → ${id} has no class`);
    }
  }
  const review = KEYMAP.chords.review;
  assert.deepEqual({ name: review.name, ctrl: !!review.ctrl }, { name: 's', ctrl: true }, 'the review chord is Ctrl+S unless the Windows kit says otherwise');
  assert.ok(!KEYMAP.edit.some((b) => b.key === keyOf(key(review.name, 0, { ctrl: !!review.ctrl, meta: !!review.meta }))), 'the review chord is not bound a second time in the editor');
  for (const [id, cls] of Object.entries(COMMANDS)) {
    assert.ok(['view', 'open', 'outward', 'decide'].includes(cls), `${id}: ${cls}`);
    assert.ok(typeof ko[`key.${id}`] === 'string' && ko[`key.${id}`], `key.${id} in Korean`);
    assert.ok(typeof en[`key.${id}`] === 'string' && en[`key.${id}`], `key.${id} in English`);
  }
  // The keys §6.3 names, where it names them.
  const at = (mode, k) => KEYMAP[mode].find((b) => b.key === k)?.id;
  assert.equal(at('normal', 'i'), 'edit.directive');
  assert.equal(at('normal', 'n'), 'edit.next');
  assert.equal(at('normal', 'q'), 'quit');
  assert.equal(at('normal', 'C-c'), 'quit');
  assert.equal(at('normal', 'v'), 'overlay.approval');
  assert.equal(at('approval', 'a'), 'approve.allow');
  assert.equal(at('approval', 'd'), 'approve.deny');
  for (const k of ['return', 'space', 'y', '1']) for (const mode of ['edit', 'approval', 'overlay']) assert.notEqual(COMMANDS[at(mode, k)], 'decide', `${mode}: ${k}`);
  for (const id of new Set(Object.values(KEYMAP).flatMap((x) => (Array.isArray(x) ? x.map((b) => b.id) : [])))) assert.ok(id in COMMANDS, id);
});

test('X stops the focused session\'s turn (D85, C21): the page\'s key, a command that acts outside the cockpit — after a pause and through the confirm code; the help lists it', () => {
  const at = (mode, k) => KEYMAP[mode].find((b) => b.key === k)?.id;
  assert.equal(at('normal', 'X'), 'session.stop');
  assert.equal(at('normal', 'x'), undefined, 'x stays no command: the tests of text typed into the wrong pane type it');
  assert.equal(COMMANDS['session.stop'], 'outward');
  for (const mode of ['edit', 'approval', 'overlay']) assert.equal(at(mode, 'X'), undefined, `${mode}: X is not the stop there`);
  const { outs, s } = run([ch('X', 5000)], {}, newKeys({ rand: fixed(0.3) }));
  assert.deepEqual(outs[0], { kind: 'confirm', id: 'session.stop', code: same('4'), entered: 0 });
  assert.deepEqual(code(s, same('4'), 5000 + CONFIRM_QUIET_MS), { kind: 'act', id: 'session.stop' });
  assert.deepEqual(run([ch('v', 5000), ch('X', 5000 + QUIET_ACT_MS - 1)]).last, { kind: 'hint', id: 'quiet' }, 'X right after typing is a stray, never a stop');
  assert.notEqual(run([jamo('ㅌ', 'X', 5000)]).last?.kind, 'confirm', 'a lone jamo on the X key never stops');
  assert.deepEqual(bindings('normal').find((r) => r.id === 'session.stop'), { id: 'session.stop', cls: 'outward', keys: ['X'] });
  assert.ok(ko['key.session.stop'] && en['key.session.stop']);
});

test('t reopens the focused closed session in a terminal (D89): it acts outside the cockpit — a link opened —, so after a pause and through the confirm code; the help lists it', () => {
  const at = (mode, k) => KEYMAP[mode].find((b) => b.key === k)?.id;
  assert.equal(at('normal', 't'), 'session.open');
  assert.equal(at('normal', 'T'), 'ticket', 'T stays the terminal ticket');
  assert.equal(COMMANDS['session.open'], 'outward');
  for (const mode of ['edit', 'approval', 'overlay']) assert.equal(at(mode, 't'), undefined, `${mode}: t is not the reopening there`);
  const { outs, s } = run([ch('t', 5000)], {}, newKeys({ rand: fixed(0.3) }));
  assert.deepEqual(outs[0], { kind: 'confirm', id: 'session.open', code: same('4'), entered: 0 });
  assert.deepEqual(code(s, same('4'), 5000 + CONFIRM_QUIET_MS), { kind: 'act', id: 'session.open' });
  assert.deepEqual(run([ch('e', 5000), ch('t', 5000 + QUIET_ACT_MS - 1)]).last, { kind: 'hint', id: 'quiet' }, 't right after typing is a stray, never a link');
  assert.notEqual(run([jamo('ㅅ', 't', 5000)]).last?.kind, 'confirm', 'a lone jamo on the t key never opens anything');
  assert.deepEqual(bindings('normal').find((r) => r.id === 'session.open'), { id: 'session.open', cls: 'outward', keys: ['t'] });
  assert.ok(ko['key.session.open'] && en['key.session.open']);
});

test('help is generated from KEYMAP: every bound command in every mode, with key labels', () => {
  for (const mode of ['normal', 'edit', 'approval', 'overlay']) {
    const rows = bindings(mode);
    const ids = new Set(KEYMAP[mode].map((b) => b.id));
    if (mode === 'edit') ids.add('edit.send');
    assert.deepEqual(new Set(rows.map((r) => r.id)), ids, mode);
    for (const r of rows) { assert.ok(r.keys.length > 0, r.id); assert.equal(r.cls, COMMANDS[r.id]); }
  }
  assert.deepEqual(bindings('normal').find((r) => r.id === 'focus.badge').keys, ['1–9']);
  assert.deepEqual(bindings('edit').find((r) => r.id === 'edit.send').keys, ['Ctrl+S']);
  assert.deepEqual(bindings('normal').find((r) => r.id === 'quit').keys, ['q', 'Ctrl+C']);
  assert.equal(label('S-tab'), 'Shift+Tab');
  assert.equal(label('pagedown'), 'PgDn');
  assert.equal(label('escape'), 'Esc');
});

test('keyOf: a key as the keymap names it', () => {
  assert.equal(keyOf(ch('v', 0)), 'v');
  assert.equal(keyOf(ch('M', 0)), 'M');
  assert.equal(keyOf(ch('?', 0)), '?');
  assert.equal(keyOf(ch(' ', 0)), 'space');
  assert.equal(keyOf(ctrl('s', 0)), 'C-s');
  assert.equal(keyOf(key('a', 0, { meta: true, escape: true })), 'M-a');
  assert.equal(keyOf(TAB(0)), 'tab');
  assert.equal(keyOf(key('tab', 0, { shift: true, escape: true })), 'S-tab');
  assert.equal(keyOf(ENTER(0)), 'return');
  assert.equal(keyOf(key('paste', 0, { text: 'a7', paste: true })), 'paste');
});

test('view keys act 1.0 s after the previous printable key or Enter; Tab and Ctrl+L at once', () => {
  assert.equal(QUIET_VIEW_MS, 1000);
  assert.equal(QUIET_ACT_MS, 1500);
  assert.deepEqual(run([ch('v', 5000)]).last, { kind: 'command', id: 'overlay.approval' });
  const early = run([ch('x', 5000), ch('v', 5000 + QUIET_VIEW_MS - 1)]);
  assert.notEqual(early.last?.kind, 'command', 'inside the quiet window a view letter does nothing');
  assert.deepEqual(run([ch('x', 5000), ch('v', 5000 + QUIET_VIEW_MS)]).last, { kind: 'command', id: 'overlay.approval' });
  assert.notEqual(run([ENTER(5000), ch('3', 5500)]).last?.kind, 'command', 'Enter counts as a printable key');
  assert.deepEqual(run([ch('3', 9000)]).last, { kind: 'command', id: 'focus.badge', arg: 3 });
  assert.deepEqual(run([ch('0', 9000)]).last, { kind: 'command', id: 'focus.urgent' });
  assert.deepEqual(run([ch('x', 5000), TAB(5100)]).last, { kind: 'command', id: 'focus.next' }, 'Tab is no letter: no quiet window');
  assert.deepEqual(run([ch('x', 5000), key('tab', 5100, { shift: true, escape: true })]).last, { kind: 'command', id: 'focus.prev' });
  assert.deepEqual(run([ch('x', 5000), ctrl('l', 5100)]).last, { kind: 'command', id: 'repaint' });
  // A key that is not printable (an arrow) does not start a quiet window
  assert.deepEqual(run([key('up', 5000), ch('v', 5100)]).last, { kind: 'command', id: 'overlay.approval' });
});

test('open keys act 1.5 s after the previous printable key and open an editor, sending nothing', () => {
  for (const [c, id] of [['i', 'edit.directive'], ['n', 'edit.next'], ['m', 'edit.memo'], ['M', 'edit.memoAll'], ['e', 'edit.northStar']]) {
    assert.deepEqual(run([ch(c, 5000)]).last, { kind: 'command', id }, c);
    assert.notEqual(run([ch('x', 5000), ch(c, 5000 + QUIET_ACT_MS - 1)]).last?.kind, 'command', c);
    assert.deepEqual(run([ch('x', 5000), ch(c, 5000 + QUIET_ACT_MS)]).last, { kind: 'command', id }, c);
  }
  // Tab then i a moment later: Tab is no printable key, so i is taken
  assert.deepEqual(run([TAB(3000), ch('i', 3250)]).last, { kind: 'command', id: 'edit.directive' });
});

test('outward keys open a confirm line; its code of three digits 2–9 appears 2.5 s later, and only the code as the very next keys acts', () => {
  assert.equal(CONFIRM_QUIET_MS, 2500);
  assert.equal(CONFIRM_MAX_MS, 10_000);
  for (const [c, id] of [['c', 'seen'], ['o', 'page'], ['b', 'brief'], ['P', 'policy.ack'], ['T', 'ticket'], ['q', 'quit']]) {
    const { outs, s } = run([ch(c, 5000)], {}, newKeys({ rand: fixed(0.3) }));
    const CODE = same('4');
    assert.deepEqual(outs[0], { kind: 'confirm', id, code: CODE, entered: 0 }, c);
    const T = 5000 + CONFIRM_QUIET_MS;
    assert.deepEqual(step(s, ch('4', T), { now: 0 }).out, { kind: 'confirm', id, code: CODE, entered: 1 }, `${c}: the first digit`);
    assert.deepEqual(code(s, CODE.slice(1), T), { kind: 'confirm', id, code: CODE, entered: CODE_LENGTH - 1 }, `${c}: all but the last digit act on nothing`);
    assert.deepEqual(code(s, CODE, T), { kind: 'act', id }, c);
    assert.deepEqual(step(s, ch('4', T - 1), { now: 0 }).out, { kind: 'hint', id: 'early' }, `${c}: before the code appears`);
    assert.equal(step(s, ch('4', T - 1), { now: 0 }).s.confirm, null, `${c}: a key before the code cancels the line`);
    const last = 300 * (CODE_LENGTH - 1);                   // code() types a digit every 300 ms
    assert.deepEqual(code(s, CODE, T + CONFIRM_MAX_MS - last), { kind: 'act', id }, `${c}: at the end of the window`);
    assert.notEqual(code(s, CODE, T + CONFIRM_MAX_MS - last + 1)?.kind, 'act', `${c}: too late`);
    assert.notEqual(step(s, ch('4', T, { burst: true }), { now: 0 }).out?.kind, 'confirm', `${c}: a burst`);
    assert.notEqual(step(s, key('paste', T, { text: CODE, paste: true }), { now: 0 }).out?.kind, 'confirm', `${c}: a paste`);
    for (let i = 0; i < CODE_LENGTH; i += 1) {
      const wrong = `${CODE.slice(0, i)}5${CODE.slice(i + 1)}`;
      assert.notEqual(code(s, wrong, T)?.kind, 'act', `${c}: digit ${i + 1} wrong (${wrong})`);
    }
    // any other key cancels: the right code after it does nothing
    const cancelled = step(s, ch('x', T), { now: 0 }).s;
    assert.equal(cancelled.confirm, null);
    assert.notEqual(code(cancelled, CODE, T + 600)?.kind, 'act');
  }
  // Ctrl+C is a chord: it opens the quit line at once, and a second Ctrl+C cancels it
  const quit = run([ch('x', 5000), ctrl('c', 5100)], {}, newKeys({ rand: fixed(0) }));
  assert.deepEqual(quit.last, { kind: 'confirm', id: 'quit', code: same('2'), entered: 0 });
  assert.deepEqual(step(quit.s, ctrl('c', 5400), { now: 0 }).out, { kind: 'hint', id: 'early' });
  assert.deepEqual(step(quit.s, ctrl('c', 5100 + CONFIRM_QUIET_MS), { now: 0 }).out, { kind: 'hint', id: 'cancelled' });
  assert.notEqual(run([ch('x', 5000), ch('q', 5400)]).last?.kind, 'confirm', 'q inside the quiet window opens nothing');
});

test('the code has no 1, and Enter, Space, y and 1 never act or confirm', () => {
  const digits = new Set();
  for (const r of [0, 0.0001, 0.124, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.874, 0.875, 0.9999, 0.99999999, 1, NaN, -1]) {
    const out = run([ch('q', 5000)], {}, newKeys({ rand: fixed(r) })).last;
    assert.match(out.code, CODE_RE, `${r}: ${out.code}`);
    for (const d of out.code) digits.add(d);
  }
  assert.deepEqual([...digits].sort(), ['2', '3', '4', '5', '6', '7', '8', '9']);
  for (const mode of ['normal', 'edit', 'approval', 'overlay']) {
    const opts = mode === 'approval' ? { mode: 'overlay', overlay: 'approval' } : mode === 'overlay' ? { mode: 'overlay', overlay: 'flow' } : { mode, editorText: 'go on' };
    for (const make of [ENTER, (at) => ch(' ', at), (at) => ch('y', at), (at) => ch('1', at)]) {
      const out = step(newKeys({ rand: fixed(0) }), make(9000), { now: 9000, ...opts }).out;
      assert.ok(!out || !['act', 'confirm'].includes(out.kind), `${mode}: ${keyOf(make(0))} → ${JSON.stringify(out)}`);
      if (mode === 'approval') assert.ok(!out || out.kind !== 'command' || COMMANDS[out.id] !== 'decide', `${mode}: ${keyOf(make(0))}`);
    }
  }
  // 1 as the answer to a confirm line: no digit is ever 1, so it cancels
  const s = run([ch('q', 5000)], {}, newKeys({ rand: fixed(0) })).s;
  assert.notEqual(step(s, ch('1', 5000 + CONFIRM_QUIET_MS), { now: 0 }).out?.kind, 'act');
  assert.notEqual(step(s, ENTER(5000 + CONFIRM_QUIET_MS), { now: 0 }).out?.kind, 'act');
});

test('a key without a time is taken at `now`, and a confirm line measures from there', () => {
  const s = run([ch('q', 5000)], {}, newKeys({ rand: fixed(0) })).s;
  assert.deepEqual(step(s, { ...ch('2', 0), at: undefined }, { now: 5000 + CONFIRM_QUIET_MS - 1 }).out, { kind: 'hint', id: 'early' });
  assert.deepEqual(step(s, { ...ch('2', 0), at: NaN }, { now: 5000 + CONFIRM_QUIET_MS }).out, { kind: 'confirm', id: 'quit', code: same('2'), entered: 1 });
});

test('two strays within 2 s lock every key but Esc, which unlocks', () => {
  assert.equal(LOCK_STRAYS, 2);
  assert.equal(LOCK_WINDOW_MS, 2000);
  // prose: x is no command, the second stray locks
  const { outs, s } = run([ch('x', 5000), ch('z', 5300)]);
  assert.equal(outs[0], null);
  assert.deepEqual(outs[1], { kind: 'lock' });
  assert.equal(s.locked, true);
  for (const k of [ch('v', 9000), TAB(9000), ctrl('c', 9000), ch('q', 9000), ENTER(9000), ch('3', 9000)]) assert.deepEqual(step(s, k, { now: 0 }).out, { kind: 'lock' }, keyOf(k));
  assert.deepEqual(step(s, ESC(9000), { now: 0 }).out, { kind: 'hint', id: 'unlocked' });
  const open = step(s, ESC(9000), { now: 0 }).s;
  assert.equal(open.locked, false);
  assert.deepEqual(step(open, ch('v', 11000), { now: 0 }).out, { kind: 'command', id: 'overlay.approval' });
  // strays further apart than the window do not lock
  assert.equal(run([ch('x', 5000), ch('z', 5000 + LOCK_WINDOW_MS + 1)]).s.locked, false);
  // a command key inside its quiet window is a stray, and says why
  assert.deepEqual(run([ch('x', 5000), ch('i', 5600)]).outs[1], { kind: 'lock' });
  assert.deepEqual(run([ch('i', 5000), ch('q', 5100)], { mode: 'normal' }).outs[1]?.kind, 'hint');
  // a burst, a paste and a Hangul syllable are strays
  assert.deepEqual(run([ch('v', 5000, { burst: true }), ch('v', 5100, { burst: true })]).last, { kind: 'lock' });
  assert.deepEqual(run([key('paste', 5000, { text: 'iq', paste: true }), key('paste', 5100, { text: 'v', paste: true })]).last, { kind: 'lock' });
  assert.deepEqual(run([syllable('한', 5000)]).last, { kind: 'hint', id: 'hangul' });
  assert.deepEqual(run([syllable('한', 5000), syllable('글', 5200)]).last, { kind: 'lock' });
  // keys that print nothing are no strays
  assert.equal(run([key('up', 5000), key('down', 5100), key('backspace', 5200)]).s.locked, false);
});

test('Hangul: a lone jamo is its 2-beolsik key for view and open keys; outward and decision keys never take a jamo', () => {
  assert.deepEqual(run([jamo('ㅍ', 'v', 5000)]).last, { kind: 'command', id: 'overlay.approval' });
  assert.deepEqual(run([jamo('ㅑ', 'i', 5000)]).last, { kind: 'command', id: 'edit.directive' });
  assert.deepEqual(run([jamo('ㅜ', 'n', 5000)]).last, { kind: 'command', id: 'edit.next' });
  for (const [j, latin] of [['ㅂ', 'q'], ['ㅐ', 'o'], ['ㅊ', 'c'], ['ㅠ', 'b']]) assert.deepEqual(run([jamo(j, latin, 5000)]).last, { kind: 'hint', id: 'hangul' }, j);
  const overlay = { mode: 'overlay', overlay: 'approval' };
  assert.deepEqual(run([jamo('ㅁ', 'a', 5000)], overlay).last, { kind: 'hint', id: 'hangul' }, 'ㅁ is not allow');
  assert.deepEqual(run([jamo('ㅇ', 'd', 5000)], overlay).last, { kind: 'hint', id: 'hangul' }, 'ㅇ is not deny');
  assert.deepEqual(run([jamo('ㅓ', 'j', 5000)], overlay).last, { kind: 'command', id: 'scroll.down' });
  // the quiet window holds for a jamo too
  assert.notEqual(run([ch('x', 5000), jamo('ㅍ', 'v', 5100)]).last?.kind, 'command');
});

test('the editor: Enter is a newline, the review chord with text opens the confirm line, Tab cycles the delivery time, Esc closes', () => {
  const ed = { mode: 'edit', editor: 'edit.directive', editorText: '반올림은 버림으로' };
  const s0 = newKeys({ rand: fixed(0.9) });
  assert.deepEqual(step(s0, ENTER(5000), { now: 0, ...ed }).out, { kind: 'edit', key: ENTER(5000) });
  assert.deepEqual(step(s0, ctrl('j', 5000), { now: 0, ...ed }).out.kind, 'edit');
  assert.deepEqual(step(s0, ch('q', 5000), { now: 0, ...ed }).out.kind, 'edit', 'letters are text in an editor');
  assert.deepEqual(step(s0, TAB(5000), { now: 0, ...ed }).out, { kind: 'command', id: 'edit.when' });
  assert.deepEqual(step(s0, ESC(5000), { now: 0, ...ed }).out, { kind: 'command', id: 'edit.close' });
  const review = step(s0, ctrl('s', 5000), { now: 0, ...ed });
  assert.deepEqual(review.out, { kind: 'confirm', id: 'edit.send', code: same('9'), entered: 0 });
  assert.deepEqual(code(review.s, same('9'), 5000 + CONFIRM_QUIET_MS, ed), { kind: 'act', id: 'edit.send' });
  // a second Ctrl+S cancels; a letter cancels and is typed — before the code appears as well as after
  assert.deepEqual(step(review.s, ctrl('s', 5300), { now: 0, ...ed }).out, { kind: 'hint', id: 'early' });
  assert.deepEqual(step(review.s, ch('x', 5700), { now: 0, ...ed }).out, { kind: 'edit', key: ch('x', 5700) });
  assert.deepEqual(step(review.s, ch('x', 5000 + CONFIRM_QUIET_MS), { now: 0, ...ed }).out, { kind: 'edit', key: ch('x', 5000 + CONFIRM_QUIET_MS) });
  assert.deepEqual(step(review.s, ESC(5000 + CONFIRM_QUIET_MS), { now: 0, ...ed }).out, { kind: 'hint', id: 'cancelled' }, 'Esc only cancels the line; the editor stays');
  // the first digit right, then a letter: typed, and the line is gone
  const half = step(review.s, ch('9', 5000 + CONFIRM_QUIET_MS), { now: 0, ...ed });
  assert.deepEqual(half.out, { kind: 'confirm', id: 'edit.send', code: same('9'), entered: 1 });
  const typedOn = step(half.s, ch('x', 5000 + CONFIRM_QUIET_MS + 300), { now: 0, ...ed });
  assert.deepEqual([typedOn.out.kind, typedOn.s.confirm], ['edit', null]);
  // nothing to send; a review chord in a burst
  assert.deepEqual(step(s0, ctrl('s', 5000), { now: 0, ...ed, editorText: '  \n ' }).out, { kind: 'hint', id: 'empty' });
  assert.equal(step(s0, ctrl('s', 5000, { burst: true }), { now: 0, ...ed }).out, null);
  // the reason for a denial goes back to the approval window armed, not through a confirm line
  assert.deepEqual(step(s0, ctrl('s', 5000), { now: 0, ...ed, editor: 'reason' }).out, { kind: 'command', id: 'approve.denyNote' });
  assert.equal(step(s0, ctrl('s', 5000), { now: 0, ...ed, editor: 'reason' }).s.confirm, null);
  assert.deepEqual(step(s0, TAB(5000), { now: 0, ...ed, editor: 'reason' }).out.kind, 'edit');
  // the lock does not hold in an editor: text is text
  const locked = run([ch('x', 5000), ch('z', 5100)]).s;
  assert.equal(step(locked, ch('x', 6000), { now: 0, ...ed }).out.kind, 'edit');
});

test('the approval window: a and d go to the arming machine; n waits for a pause; o asks for the digit; navigation at once; strays lock', () => {
  const ov = { mode: 'overlay', overlay: 'approval' };
  assert.deepEqual(run([ch('x', 5000), ch('a', 5100)], ov).last, { kind: 'command', id: 'approve.allow' }, 'a is judged by the arming machine, not here');
  assert.deepEqual(run([ch('d', 5000)], ov).last, { kind: 'command', id: 'approve.deny' });
  assert.deepEqual(run([ch('n', 5000)], ov).last, { kind: 'command', id: 'approve.reason' });
  assert.notEqual(run([ch('j', 5000), ch('n', 5100)], ov).last?.kind, 'command');
  assert.deepEqual(run([ch('o', 5000)], ov, newKeys({ rand: fixed(0) })).last, { kind: 'confirm', id: 'approve.page', code: same('2'), entered: 0 });
  for (const [k, id] of [[ch('j', 5100), 'scroll.down'], [ch('k', 5100), 'scroll.up'], [key('down', 5100), 'scroll.down'], [key('pagedown', 5100), 'scroll.pageDown'],
    [key('home', 5100), 'scroll.top'], [key('end', 5100), 'scroll.bottom'], [ch(']', 5100), 'approve.next'], [ch('[', 5100), 'approve.prev']]) {
    assert.deepEqual(run([ch('j', 5000), k], ov).last, { kind: 'command', id }, id);
  }
  assert.deepEqual(run([ch('q', 5000)], ov).last, { kind: 'command', id: 'overlay.close' });
  assert.deepEqual(run([ESC(5000)], ov).last, { kind: 'command', id: 'overlay.close' });
  assert.deepEqual(run([ch('x', 5000), ch(' ', 5100)], ov).last, { kind: 'lock' });
  assert.deepEqual(run([ENTER(5000), ch('1', 5100)], ov).last, { kind: 'lock' });
  // armed: the very next key belongs to the arming machine, whatever it is; Esc still closes
  for (const k of [ch('7', 5100), ch('x', 5100), key('down', 5100), ch('a', 5100)]) assert.deepEqual(run([k], { ...ov, armed: true }).last, { kind: 'edit', key: k }, keyOf(k));
  assert.deepEqual(run([ESC(5100)], { ...ov, armed: true }).last, { kind: 'command', id: 'overlay.close' });
  // a decision key in a burst or a paste is a stray
  assert.equal(run([ch('a', 5000, { burst: true }), ch('a', 5010, { burst: true })], ov).last.kind, 'lock');
});

test('other overlays get their own keys; Esc and q close; a write they ask for goes through the confirm line', () => {
  const ov = { mode: 'overlay', overlay: 'queue' };
  assert.deepEqual(run([ch('t', 5000)], ov).last, { kind: 'edit', key: ch('t', 5000) });
  assert.deepEqual(run([ch('q', 5000)], ov).last, { kind: 'command', id: 'overlay.close' });
  assert.equal(run([key('paste', 5000, { text: 'x', paste: true })], ov).last, null);
  const asked = ask(newKeys({ rand: fixed(0.6) }), 'queue.cancel', { now: 5000, arg: 'd1' });
  assert.deepEqual(asked.out, { kind: 'confirm', id: 'queue.cancel', code: same('6'), entered: 0 });
  assert.deepEqual(pending(asked.s, 5500), { id: 'queue.cancel', code: same('6'), entered: 0, ready: false, wait: CONFIRM_QUIET_MS - 500, left: CONFIRM_QUIET_MS + CONFIRM_MAX_MS - 500, arg: 'd1' });
  assert.equal(pending(asked.s, 5000 + CONFIRM_QUIET_MS).ready, true);
  assert.equal(pending(asked.s, 5000 + CONFIRM_QUIET_MS + CONFIRM_MAX_MS + 1), null);
  assert.equal(pending(asked.s, NaN), null);
  const half = step(asked.s, ch('6', 5000 + CONFIRM_QUIET_MS), { now: 0, ...ov });
  assert.equal(pending(half.s, 5000 + CONFIRM_QUIET_MS + 100).entered, 1);
  assert.deepEqual(code(asked.s, same('6'), 5000 + CONFIRM_QUIET_MS, ov), { kind: 'act', id: 'queue.cancel', arg: 'd1' });
  assert.deepEqual(step(asked.s, ch('t', 5000 + CONFIRM_QUIET_MS), { now: 0, ...ov }).out, { kind: 'hint', id: 'cancelled' }, 'the cancelling key does nothing else');
});

test('an inspection window: a paste, a Hangul syllable, a burst and a key typed too soon are strays, two lock, Esc unlocks — as in normal mode (R-P12-12)', () => {
  // The sessions list is not among them: its letters type its search (the next test).
  for (const overlay of ['queue', 'files', 'jobs', 'flow', 'brief', 'help']) {
    const ov = { mode: 'overlay', overlay };
    // text typed into the wrong pane: the probe's bursts
    assert.equal(run([ch('c', 5000, { burst: true })], ov).last, null, `${overlay}: a burst c is no key of the window's`);
    assert.deepEqual(run([ch('i', 5000, { burst: true }), ch('h', 5010, { burst: true }), ch('e', 5020, { burst: true })], ov).outs, [null, { kind: 'lock' }, { kind: 'lock' }], overlay);
    assert.deepEqual(run([key('down', 5000, { burst: true }), key('down', 5010, { burst: true })], ov).last, { kind: 'lock' }, `${overlay}: a burst of any key, as in normal mode`);
    const paste = (at) => key('paste', at, { text: 'x', paste: true });
    assert.deepEqual(run([paste(5000), paste(5100)], ov).outs, [null, { kind: 'lock' }], `${overlay}: pastes`);
    assert.deepEqual(run([syllable('한', 5000)], ov).last, { kind: 'hint', id: 'hangul' }, `${overlay}: a syllable`);
    // a key that types a character acts only after a pause; moving about (j k, the arrows, the pages) needs none
    assert.deepEqual(run([ch('x', 5000), ch('c', 5100)], ov).last, { kind: 'hint', id: 'quiet' }, `${overlay}: c too soon`);
    assert.deepEqual(run([ch('x', 5000), ch('c', 5000 + QUIET_ACT_MS - 1)], ov).last, { kind: 'hint', id: 'quiet' }, `${overlay}: c just too soon`);
    assert.deepEqual(run([ch('x', 5000), ch('c', 5000 + QUIET_ACT_MS)], ov).last, { kind: 'edit', key: ch('c', 5000 + QUIET_ACT_MS) }, `${overlay}: c after the pause`);
    assert.deepEqual(run([jamo('ㅊ', 'c', 5000), jamo('ㅊ', 'c', 5100)], ov).last, { kind: 'hint', id: 'quiet' }, `${overlay}: a jamo too soon`);
    assert.deepEqual(run([ch('x', 5000), ch('x', 5100), ch('c', 5200)], ov).last, { kind: 'lock' }, `${overlay}: strays lock`);
    for (const k of [ch('j', 5100), ch('k', 5100), key('down', 5100), key('up', 5100), key('pagedown', 5100), key('home', 5100), ctrl('n', 5100), key('delete', 5100), ENTER(5100)]) {
      assert.deepEqual(run([ch('x', 5000), k], ov).last, { kind: 'edit', key: k }, `${overlay}: ${keyOf(k)} at once`);
    }
    // q and Esc close at once; a q in a burst or a paste does not
    assert.deepEqual(run([ch('x', 5000), ch('q', 5100)], ov).last, { kind: 'command', id: 'overlay.close' }, `${overlay}: q`);
    assert.notDeepEqual(run([ch('q', 5000, { burst: true })], ov).last, { kind: 'command', id: 'overlay.close' }, `${overlay}: a burst q`);
    assert.deepEqual(run([ch('x', 5000, { burst: true }), ESC(5005)], ov).last, { kind: 'command', id: 'overlay.close' }, `${overlay}: Esc`);
    // locked: every key is the lock line; Esc unlocks, and only the next Esc closes
    const locked = run([ch('i', 5000, { burst: true }), ch('h', 5010, { burst: true })], ov).s;
    assert.equal(locked.locked, true);
    for (const k of [ch('c', 9000), key('down', 9000), ch('q', 9000), ENTER(9000)]) assert.deepEqual(step(locked, k, { now: 0, ...ov }).out, { kind: 'lock' }, `${overlay}: ${keyOf(k)} while locked`);
    const open = step(locked, ESC(9000), { now: 0, ...ov });
    assert.deepEqual(open.out, { kind: 'hint', id: 'unlocked' }, overlay);
    assert.deepEqual(step(open.s, ESC(9100), { now: 0, ...ov }).out, { kind: 'command', id: 'overlay.close' }, overlay);
  }
});

test('the sessions list: its letters type its search at typing speed, a Hangul syllable among them; a paste and a burst are still strays, and the lock holds (R-P12-12)', () => {
  const ov = { mode: 'overlay', overlay: 'sessions' };
  // "bill", a letter every 150 ms: each one reaches the search
  const bill = [...'bill'].map((c, i) => ch(c, 5000 + i * 150));
  assert.deepEqual(run(bill, ov).outs, bill.map((k) => ({ kind: 'edit', key: k })));
  // a Korean label: syllables two seconds apart, and at typing speed; a lone jamo too
  const gyeolje = [syllable('결', 5000), syllable('제', 7000)];
  const typed = run(gyeolje, ov);
  assert.deepEqual(typed.outs, gyeolje.map((k) => ({ kind: 'edit', key: k })));
  assert.equal(typed.s.locked, false);
  const quick = [syllable('결', 5000), syllable('제', 5150), jamo('ㅅ', 't', 5300)];
  assert.deepEqual(run(quick, ov).outs, quick.map((k) => ({ kind: 'edit', key: k })));
  // j, k and the digits are text here too, and so are Backspace, Enter and the arrows
  for (const k of [ch('j', 5100), ch('k', 5100), ch('3', 5100), key('backspace', 5100), ENTER(5100), key('down', 5100)]) {
    assert.deepEqual(run([ch('x', 5000), k], ov).last, { kind: 'edit', key: k }, keyOf(k));
  }
  // closing: q (while no search is typed, the next test) and Esc at once; a q in a burst or a paste does not close
  assert.deepEqual(run([ch('x', 5000), ch('q', 5100)], ov).last, { kind: 'command', id: 'overlay.close' });
  assert.deepEqual(run([ch('x', 5000), ESC(5100)], ov).last, { kind: 'command', id: 'overlay.close' });
  assert.notDeepEqual(run([ch('q', 5000, { burst: true })], ov).last, { kind: 'command', id: 'overlay.close' });
  // text from another pane is still a stray: a burst, a paste; two lock
  assert.equal(run([ch('c', 5000, { burst: true })], ov).last, null);
  assert.deepEqual(run([ch('i', 5000, { burst: true }), ch('h', 5010, { burst: true }), ch('e', 5020, { burst: true })], ov).outs, [null, { kind: 'lock' }, { kind: 'lock' }]);
  const paste = (at) => key('paste', at, { text: 'x', paste: true });
  assert.deepEqual(run([paste(5000), paste(5100)], ov).outs, [null, { kind: 'lock' }]);
  // locked: every key is the lock line, a syllable included; Esc unlocks, and only the next Esc closes
  const locked = run([ch('i', 5000, { burst: true }), ch('h', 5010, { burst: true })], ov).s;
  assert.equal(locked.locked, true);
  for (const k of [ch('b', 9000), syllable('결', 9000), key('down', 9000), ch('q', 9000), ENTER(9000)]) assert.deepEqual(step(locked, k, { now: 0, ...ov }).out, { kind: 'lock' }, `${keyOf(k)} while locked`);
  const open = step(locked, ESC(9000), { now: 0, ...ov });
  assert.deepEqual(open.out, { kind: 'hint', id: 'unlocked' });
  assert.deepEqual(step(open.s, ESC(9100), { now: 0, ...ov }).out, { kind: 'command', id: 'overlay.close' });
});

test('the sessions list: while a search is typed, q is a letter of it and only Esc closes; with none typed, q closes (C-L8)', () => {
  const ov = { mode: 'overlay', overlay: 'sessions' };
  const typing = { ...ov, searching: true };
  const q = ch('q', 5100);
  assert.deepEqual(run([ch('x', 5000), q], typing).last, { kind: 'edit', key: q }, 'q goes into the search');
  assert.deepEqual(run([ch('x', 5000), ch('q', 5100), ch('q', 5250)], typing).outs.slice(1).map((o) => o?.kind), ['edit', 'edit']);
  assert.deepEqual(run([ch('x', 5000), ESC(5100)], typing).last, { kind: 'command', id: 'overlay.close' }, 'Esc still closes');
  assert.deepEqual(run([ch('q', 5000)], ov).last, { kind: 'command', id: 'overlay.close' }, 'nothing typed: q closes');
  // text from another pane is still a stray there: a q in a burst or a paste
  assert.equal(run([ch('q', 5000, { burst: true })], typing).last, null);
  assert.equal(run([key('paste', 5000, { text: 'q', paste: true })], typing).last, null);
  // a window that is no search: q closes, whatever `searching` says
  assert.deepEqual(run([ch('q', 5000)], { mode: 'overlay', overlay: 'jobs', searching: true }).last, { kind: 'command', id: 'overlay.close' });
});

test('the sessions list: a burst of a key that is no letter — an arrow, a page, Backspace, Enter — is a stray, and two of them lock, as in every window (R-P12-18)', () => {
  const ov = { mode: 'overlay', overlay: 'sessions' };
  assert.deepEqual(run([key('down', 5000, { burst: true }), key('down', 5010, { burst: true })], ov).outs, [null, { kind: 'lock' }], 'a burst of down');
  for (const name of ['down', 'up', 'pagedown', 'pageup', 'backspace', 'return']) {
    assert.equal(run([key(name, 5000, { burst: true })], ov).last, null, `a burst ${name} reaches no row`);
    assert.deepEqual(run([key(name, 5000, { burst: true }), key(name, 5010, { burst: true })], ov).outs, [null, { kind: 'lock' }], `two burst ${name}`);
    // after a letter typed at typing speed, which the search takes
    assert.deepEqual(run([ch('b', 5000), key(name, 5005, { burst: true }), key(name, 5010, { burst: true })], ov).outs,
      [{ kind: 'edit', key: ch('b', 5000) }, null, { kind: 'lock' }], `b, then a burst of ${name}`);
  }
  // a burst Enter picks no session: alone, after a letter, in a chunk of text from another pane
  assert.equal(run([ch('b', 5000), ENTER(5005)].map((k, i) => (i ? { ...k, burst: true } : k)), ov).last, null, 'b, then a burst Enter');
  assert.deepEqual(run([ch('x', 5000, { burst: true }), key('return', 5000, { burst: true })], ov).outs, [null, { kind: 'lock' }], 'x and Enter in one chunk');
  const locked = run([key('down', 5000, { burst: true }), key('return', 5010, { burst: true })], ov).s;
  assert.equal(locked.locked, true);
  for (const k of [ENTER(9000), key('down', 9000), ch('b', 9000)]) assert.deepEqual(step(locked, k, { now: 0, ...ov }).out, { kind: 'lock' }, `${keyOf(k)} while locked`);
});

/** Chunks as a terminal sends them, through the decoder and then the keymap, in one mode: what each key did, and the lock. */
function feed(chunks, opts) {
  let d = newDecoder();
  let s = newKeys({ rand: fixed(0.3) });
  const outs = [];
  for (const [text, at] of chunks) {
    const r = decode(d, Buffer.from(text, 'utf8'), at);
    d = r.state;
    for (const k of r.keys) { const x = step(s, k, { now: at, mode: 'normal', ...opts }); s = x.s; outs.push([k.text || k.name, x.out?.kind === 'edit' ? 'edit' : x.out]); }
  }
  return { outs, locked: s.locked };
}

test('the sessions list: an IME commits the last syllable with the Enter that ends the search, in one chunk or two, and the Enter picks; a paste does not (R-P12-17)', () => {
  const ov = { mode: 'overlay', overlay: 'sessions' };
  const picked = (r) => ({ outs: r.outs.map(([k, out]) => [k, out]), locked: r.locked });
  const all = (...ks) => ({ outs: ks.map((k) => [k, 'edit']), locked: false });
  // 배 typed, then the IME hands over 포 and the Enter that committed it: in one chunk, or Enter 1 ms later in its own
  assert.deepEqual(picked(feed([['배', 10000], ['포\r', 10400]], ov)), all('배', '포', 'return'), 'one chunk');
  assert.deepEqual(picked(feed([['배', 10000], ['포', 10400], ['\r', 10401]], ov)), all('배', '포', 'return'), 'two chunks 1 ms apart');
  assert.deepEqual(picked(feed([['배포\r', 10000]], ov)), all('배', '포', 'return'), 'a chunk of syllables ending in Enter');
  assert.deepEqual(picked(feed([['배', 10000], ['포', 10400], ['\r', 10400 + BURST_MS - 1]], ov)), all('배', '포', 'return'), 'Enter within the burst window');
  assert.deepEqual(picked(feed([['b', 10000], ['i', 10150], ['l', 10300], ['l', 10450], ['\r', 10600]], ov)), all('b', 'i', 'l', 'l', 'return'), 'bill at typing speed');
  // A burst that is not made of syllables, or an Enter that is not the one that committed one, is still a stray.
  assert.deepEqual(feed([['\u001b[200~배포\r\u001b[201~', 10000]], ov), { outs: [['배포\n', null]], locked: false }, 'a pasted label and Enter pick nothing');
  assert.equal(feed([['\u001b[200~배포\r\u001b[201~', 10000], ['\u001b[200~배포\r\u001b[201~', 10100]], ov).locked, true, 'two pastes lock');
  assert.deepEqual(feed([['배 포\r', 10000]], ov), { outs: [['배', 'edit'], [' ', null], ['포', { kind: 'lock' }], ['return', { kind: 'lock' }]], locked: true }, 'a space in the burst');
  assert.deepEqual(feed([['xy배\r', 10000]], ov).locked, true, 'letters, a syllable and Enter in one chunk');
  assert.deepEqual(feed([['b', 10000], ['포\r', 10000 + 5]], ov).outs.slice(1), [['포', null], ['return', { kind: 'lock' }]], 'a syllable linked to a letter before it');
  assert.deepEqual(feed([['배', 10000], ['\r\r', 10000 + BURST_MS]], ov), { outs: [['배', 'edit'], ['return', null], ['return', { kind: 'lock' }]], locked: true },
    'Enter in a chunk of its own past the burst window');
  assert.deepEqual(feed([['배', 10000], ['포\r\r', 10400]], ov).outs.slice(1), [['포', 'edit'], ['return', 'edit'], ['return', null]], 'one Enter commits, a second is a stray');
  // Every other window, and normal mode, keep R-P12-12's guard: a syllable is a stray there, and the burst locks.
  for (const opts of [{ mode: 'normal' }, ...['queue', 'files', 'jobs', 'flow', 'brief', 'help'].map((overlay) => ({ mode: 'overlay', overlay }))]) {
    const tag = opts.overlay ?? opts.mode;
    for (const chunks of [[['배', 10000], ['포\r', 10400]], [['배', 10000], ['포', 10400], ['\r', 10401]]]) {
      const r = feed(chunks, opts);
      assert.equal(r.locked, true, `${tag}: ${JSON.stringify(r.outs)}`);
      assert.ok(r.outs.every(([, out]) => out !== 'edit' && out?.kind !== 'command'), `${tag}: ${JSON.stringify(r.outs)}`);
    }
  }
});

test('step is pure: the state it is given is never changed', () => {
  const s = newKeys({ rand: fixed(0.2) });
  const before = JSON.stringify(s);
  step(s, ch('q', 5000), { now: 0 });
  step(s, ch('x', 5000), { now: 0 });
  assert.equal(JSON.stringify(s), before);
});
