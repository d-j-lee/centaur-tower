import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { decode, newDecoder, startInput, JAMO_LATIN, MAX_PENDING, PASTE_MS, PASTE_MAX } from '../../src/cli/tty/input.js';

const ESC = '\u001b';
/** Decodes chunks given as [text or bytes, time]; returns every key and reply, and the last state. */
function run(chunks) {
  let state = newDecoder();
  const keys = [];
  const replies = [];
  for (const [chunk, at] of chunks) {
    const r = decode(state, chunk, at);
    state = r.state; keys.push(...r.keys); replies.push(...r.replies);
  }
  return { keys, replies, state };
}
const one = (chunk) => {
  const { keys } = run([[chunk, 1000], ['', 2000]]);
  assert.equal(keys.length, 1, `${JSON.stringify(chunk)} → ${JSON.stringify(keys)}`);
  return keys[0];
};
const pick = (k) => {
  const out = { name: k.name };
  for (const f of ['ctrl', 'meta', 'shift', 'escape']) if (k[f]) out[f] = true;
  return out;
};

// What each terminal sends for a key. VT input: Linux terminals, and Windows from Node 22.17 (libuv RAW_VT:
// the console host sends VT sequences). libuv RAW: Windows under Node 20 — libuv turns key events into
// Cygwin-style sequences (src/win/tty.c). Both must read the same.
const TABLE = [
  // [what, bytes, key]
  ['Enter', '\r', { name: 'return' }],
  ['Ctrl+J (newline)', '\n', { name: 'j', ctrl: true }],
  ['Tab', '\t', { name: 'tab' }],
  ['Shift+Tab (VT)', `${ESC}[Z`, { name: 'tab', shift: true, escape: true }],
  ['Backspace (VT: DEL)', '\x7f', { name: 'backspace' }],
  ['Backspace (libuv RAW: BS)', '\b', { name: 'backspace' }],
  ['Ctrl+S', '\x13', { name: 's', ctrl: true }],
  ['Ctrl+C', '\x03', { name: 'c', ctrl: true }],
  ['Ctrl+D', '\x04', { name: 'd', ctrl: true }],
  ['Ctrl+U', '\x15', { name: 'u', ctrl: true }],
  ['Ctrl+W', '\x17', { name: 'w', ctrl: true }],
  ['Ctrl+A', '\x01', { name: 'a', ctrl: true }],
  ['Ctrl+L', '\x0c', { name: 'l', ctrl: true }],
  ['Ctrl+Space', '\x00', { name: 'space', ctrl: true }],
  ['a', 'a', { name: 'a' }],
  ['A', 'A', { name: 'a', shift: true }],
  ['?', '?', { name: '?' }],
  ['space', ' ', { name: 'space' }],
  ['7', '7', { name: '7' }],
  ['Up (VT normal)', `${ESC}[A`, { name: 'up', escape: true }],
  ['Up (VT application)', `${ESC}OA`, { name: 'up', escape: true }],
  ['Left', `${ESC}[D`, { name: 'left', escape: true }],
  ['Ctrl+Left (VT and libuv RAW)', `${ESC}[1;5D`, { name: 'left', ctrl: true, escape: true }],
  ['Shift+Right', `${ESC}[1;2C`, { name: 'right', shift: true, escape: true }],
  ['Alt+Up (VT)', `${ESC}[1;3A`, { name: 'up', meta: true, escape: true }],
  ['Alt+Up (libuv RAW: ESC before the key)', `${ESC}${ESC}[A`, { name: 'up', meta: true, escape: true }],
  ['Home (VT)', `${ESC}[H`, { name: 'home', escape: true }],
  ['End (VT)', `${ESC}[F`, { name: 'end', escape: true }],
  ['Home (libuv RAW, rxvt)', `${ESC}[1~`, { name: 'home', escape: true }],
  ['End (libuv RAW, rxvt)', `${ESC}[4~`, { name: 'end', escape: true }],
  ['Home (SS3)', `${ESC}OH`, { name: 'home', escape: true }],
  ['Ctrl+Home (libuv RAW)', `${ESC}[1;5~`, { name: 'home', ctrl: true, escape: true }],
  ['Delete', `${ESC}[3~`, { name: 'delete', escape: true }],
  ['Insert', `${ESC}[2~`, { name: 'insert', escape: true }],
  ['PageUp', `${ESC}[5~`, { name: 'pageup', escape: true }],
  ['PageDown', `${ESC}[6~`, { name: 'pagedown', escape: true }],
  ['Shift+PageDown (libuv RAW)', `${ESC}[6;2~`, { name: 'pagedown', shift: true, escape: true }],
  ['F1 (VT)', `${ESC}OP`, { name: 'f1', escape: true }],
  ['F1 (libuv RAW, linux console)', `${ESC}[[A`, { name: 'f1', escape: true }],
  ['F5 (libuv RAW)', `${ESC}[[E`, { name: 'f5', escape: true }],
  ['F5 (VT)', `${ESC}[15~`, { name: 'f5', escape: true }],
  ['F12', `${ESC}[24~`, { name: 'f12', escape: true }],
  ['Ctrl+F1 (libuv RAW, rxvt)', `${ESC}[11^`, { name: 'f1', ctrl: true, escape: true }],
  ['Shift+F12 (libuv RAW, rxvt)', `${ESC}[24$`, { name: 'f12', shift: true, escape: true }],
  // libuv RAW sends Shift+F3–F10 as rxvt's F13–F20 (Shift+F1 and F2 send F11's and F12's bytes: not told apart)
  ['Shift+F3 (libuv RAW, rxvt)', `${ESC}[25~`, { name: 'f3', shift: true, escape: true }],
  ['Shift+F4 (libuv RAW, rxvt)', `${ESC}[26~`, { name: 'f4', shift: true, escape: true }],
  ['Shift+F5 (libuv RAW, rxvt)', `${ESC}[28~`, { name: 'f5', shift: true, escape: true }],
  ['Shift+F6 (libuv RAW, rxvt)', `${ESC}[29~`, { name: 'f6', shift: true, escape: true }],
  ['Shift+F7 (libuv RAW, rxvt)', `${ESC}[31~`, { name: 'f7', shift: true, escape: true }],
  ['Shift+F8 (libuv RAW, rxvt)', `${ESC}[32~`, { name: 'f8', shift: true, escape: true }],
  ['Shift+F9 (libuv RAW, rxvt)', `${ESC}[33~`, { name: 'f9', shift: true, escape: true }],
  ['Shift+F10 (libuv RAW, rxvt)', `${ESC}[34~`, { name: 'f10', shift: true, escape: true }],
  ['Ctrl+Shift+F3 (libuv RAW, rxvt)', `${ESC}[25^`, { name: 'f3', ctrl: true, shift: true, escape: true }],
  ['Shift+F1 (VT, so also Node ≥ 22.17 on Windows)', `${ESC}[1;2P`, { name: 'f1', shift: true, escape: true }],
  ['Shift+F2 (VT)', `${ESC}[1;2Q`, { name: 'f2', shift: true, escape: true }],
  ['Alt+b (meta)', `${ESC}b`, { name: 'b', meta: true, escape: true }],
  ['Alt+Enter (meta return)', `${ESC}\r`, { name: 'return', meta: true, escape: true }],
  ['Alt+Backspace', `${ESC}\x7f`, { name: 'backspace', meta: true, escape: true }],
];

test('decode(): every key of the table, in both Windows encodings and VT input', () => {
  for (const [what, bytes, want] of TABLE) assert.deepEqual(pick(one(bytes)), want, what);
});

// libuv's own table, copied from src/win/tty.c (`get_vt100_fn_key`, libuv v1.x at 38a2ba80): what Node 20 on
// Windows sends for a key without a character, as [key, plain, Shift, Ctrl, Ctrl+Shift] after the ESC. Alt puts
// one more ESC in front. The numpad rows repeat the navigation rows' bytes for the same keys.
const LIBUV_RAW = [
  ['insert', '[2~', '[2;2~', '[2;5~', '[2;6~'],
  ['end', '[4~', '[4;2~', '[4;5~', '[4;6~'],
  ['down', '[B', '[1;2B', '[1;5B', '[1;6B'],
  ['pagedown', '[6~', '[6;2~', '[6;5~', '[6;6~'],
  ['left', '[D', '[1;2D', '[1;5D', '[1;6D'],
  ['clear', '[G', '[1;2G', '[1;5G', '[1;6G'],
  ['right', '[C', '[1;2C', '[1;5C', '[1;6C'],
  ['up', '[A', '[1;2A', '[1;5A', '[1;6A'],
  ['home', '[1~', '[1;2~', '[1;5~', '[1;6~'],
  ['pageup', '[5~', '[5;2~', '[5;5~', '[5;6~'],
  ['delete', '[3~', '[3;2~', '[3;5~', '[3;6~'],
  ['insert', '[2~', '[2;2~', '[2;5~', '[2;6~'], // VK_NUMPAD0
  ['end', '[4~', '[4;2~', '[4;5~', '[4;6~'], // VK_NUMPAD1
  ['down', '[B', '[1;2B', '[1;5B', '[1;6B'], // VK_NUMPAD2
  ['pagedown', '[6~', '[6;2~', '[6;5~', '[6;6~'], // VK_NUMPAD3
  ['left', '[D', '[1;2D', '[1;5D', '[1;6D'], // VK_NUMPAD4
  ['clear', '[G', '[1;2G', '[1;5G', '[1;6G'], // VK_NUMPAD5
  ['right', '[C', '[1;2C', '[1;5C', '[1;6C'], // VK_NUMPAD6
  ['up', '[A', '[1;2A', '[1;5A', '[1;6A'], // VK_NUMPAD7
  ['home', '[1~', '[1;2~', '[1;5~', '[1;6~'], // VK_NUMPAD8
  ['pageup', '[5~', '[5;2~', '[5;5~', '[5;6~'], // VK_NUMPAD9
  ['delete', '[3~', '[3;2~', '[3;5~', '[3;6~'], // VK_DECIMAL
  ['f1', '[[A', '[23~', '[11^', '[23^'],
  ['f2', '[[B', '[24~', '[12^', '[24^'],
  ['f3', '[[C', '[25~', '[13^', '[25^'],
  ['f4', '[[D', '[26~', '[14^', '[26^'],
  ['f5', '[[E', '[28~', '[15^', '[28^'],
  ['f6', '[17~', '[29~', '[17^', '[29^'],
  ['f7', '[18~', '[31~', '[18^', '[31^'],
  ['f8', '[19~', '[32~', '[19^', '[32^'],
  ['f9', '[20~', '[33~', '[20^', '[33^'],
  ['f10', '[21~', '[34~', '[21^', '[34^'],
  ['f11', '[23~', '[23$', '[23^', '[23@'],
  ['f12', '[24~', '[24$', '[24^', '[24@'],
];

test('decode(): every key libuv RAW sends reads as that key, with or without Alt; only the bytes libuv gives two keys cannot', () => {
  const MODS = [{}, { shift: true }, { ctrl: true }, { ctrl: true, shift: true }];
  const label = (k) => [k.ctrl && 'Ctrl', k.shift && 'Shift', k.name.toUpperCase()].filter(Boolean).join('+');
  const sentBy = new Map();   // bytes → the distinct keys libuv sends them for
  for (const [name, ...seqs] of LIBUV_RAW) {
    seqs.forEach((seq, m) => {
      const k = { name, ...MODS[m], escape: true };
      const keys = sentBy.get(seq) ?? [];
      if (!keys.some((o) => label(o) === label(k))) keys.push(k);
      sentBy.set(seq, keys);
    });
  }
  // The table itself gives four byte strings to two keys each, so no reader of the bytes can tell them apart:
  // Shift+F1 and F11, Shift+F2 and F12, and the same two with Ctrl. Every other string belongs to one key.
  const shared = [...sentBy].filter(([, keys]) => keys.length > 1).map(([seq, keys]) => [seq, keys.map(label).sort()]);
  assert.deepEqual(shared, [
    ['[23~', ['F11', 'Shift+F1']],
    ['[23^', ['Ctrl+F11', 'Ctrl+Shift+F1']],
    ['[24~', ['F12', 'Shift+F2']],
    ['[24^', ['Ctrl+F12', 'Ctrl+Shift+F2']],
  ]);
  for (const [seq, keys] of sentBy) {
    // A shared string reads as F11/F12, as VT terminals and rxvt read those bytes.
    const want = keys.length === 1 ? keys[0] : keys.find((k) => k.name === 'f11' || k.name === 'f12');
    assert.deepEqual(pick(one(`${ESC}${seq}`)), want, `ESC${seq}`);
    assert.deepEqual(pick(one(`${ESC}${ESC}${seq}`)), { ...want, meta: true }, `Alt: ESC ESC${seq}`);
  }
});

test('decode(): text and names — a printable key carries its text, an escape sequence none', () => {
  assert.equal(one('a').text, 'a');
  assert.equal(one('A').text, 'A');
  assert.equal(one(' ').text, ' ');
  assert.equal(one(`${ESC}[A`).text, '');
  assert.equal(one('\x13').text, '');
  const k = one('é');
  assert.equal(k.name, 'é');
  assert.equal(k.text, 'é');
});

test('decode(): ESC alone is the Escape key once the wait is over; ESC with a key in the same chunk is meta', () => {
  // ESC at the end of a chunk waits: the next byte may be the rest of a sequence.
  let r = run([[ESC, 1000]]);
  assert.equal(r.keys.length, 0);
  r = run([[ESC, 1000], ['', 1100]]);
  assert.deepEqual(r.keys.map(pick), [{ name: 'escape' }]);
  assert.equal(r.keys[0].escape, false, 'the Escape key itself is a key, not an escape sequence');
  // the rest of a sequence arriving at once completes it
  r = run([[ESC, 1000], ['[A', 1001]]);
  assert.deepEqual(r.keys.map(pick), [{ name: 'up', escape: true }]);
  // a key long after a lone ESC: the Escape key, then that key
  r = run([[ESC, 1000], ['b', 1500]]);
  assert.deepEqual(r.keys.map(pick), [{ name: 'escape' }, { name: 'b' }]);
  // two escapes in one chunk
  r = run([[`${ESC}${ESC}`, 1000], ['', 1100]]);
  assert.deepEqual(r.keys.map(pick), [{ name: 'escape', meta: true, escape: true }]);
});

test('decode(): UTF-8 split across chunks (ed 95 | 9c) gives one Hangul syllable', () => {
  const r = run([[Buffer.from([0xed, 0x95]), 1000], [Buffer.from([0x9c]), 1030]]);
  assert.equal(r.keys.length, 1);
  assert.equal(r.keys[0].text, '한');
  assert.equal(r.keys[0].hangul, 'syllable');
  assert.equal(r.keys[0].latin, null);
  // an escape sequence split anywhere, too
  const s = run([[`${ESC}[1;`, 1000], ['5D', 1001]]);
  assert.deepEqual(s.keys.map(pick), [{ name: 'left', ctrl: true, escape: true }]);
});

test('decode(): a lone jamo carries the key it sits on in 2-beolsik; a syllable carries none', () => {
  const k = one('ㅁ');
  assert.equal(k.hangul, 'jamo');
  assert.equal(k.latin, 'a');
  assert.equal(one('ㅓ').latin, 'j');
  assert.equal(one('ㅃ').latin, 'Q');
  assert.equal(one('ㅘ').latin, null, 'a compound vowel has no single key');
  assert.equal(one('a').hangul, null);
  // the table covers the 33 keys of the layout, no two jamo on one key
  const keys = Object.values(JAMO_LATIN);
  assert.equal(new Set(keys).size, keys.length);
  for (const c of 'qwertyuiopasdfghjklzxcvbnm') assert.ok(keys.includes(c), c);
  for (const c of 'QWERTOP') assert.ok(keys.includes(c), c);
});

test('decode(): bracketed paste is one paste key of text, never keys, whatever it holds', () => {
  const body = `첫 줄\r\n둘째 줄\rabc${'\t'}q${ESC}x\u0007`;
  const r = run([[`${ESC}[200~${body}${ESC}[201~`, 1000]]);
  assert.equal(r.keys.length, 1);
  assert.equal(r.keys[0].name, 'paste');
  assert.equal(r.keys[0].paste, true);
  assert.equal(r.keys[0].text, '첫 줄\n둘째 줄\nabc\tqx', 'line ends as LF; controls dropped');
  // a paste split over chunks, the end marker itself split
  const s = run([[`${ESC}[200~ab`, 1000], [`c${ESC}[20`, 1001], ['1~d', 1002]]);
  assert.deepEqual(s.keys.map((k) => [k.name, k.text, !!k.paste]), [['paste', 'ab', true], ['paste', 'c', true], ['d', 'd', false]]);
});

test('decode(): a paste whose end marker never comes ends 2 s after it began; what comes then is typed again', () => {
  // the verifier's case: ESC[200~hello, Ctrl+C 5 s later, then Esc
  let r = run([[`${ESC}[200~hello`, 1000], ['\x03', 6000], [ESC, 7000], ['', 7100]]);
  assert.deepEqual(r.keys.map((k) => [k.name, k.text, !!k.paste]), [['paste', 'hello', true], ['c', '', false], ['escape', '', false]]);
  assert.equal(r.state.paste, false);
  // within the 2 s the paste goes on, its end marker split over chunks
  r = run([[`${ESC}[200~one`, 1000], [`${ESC}[20`, 1000 + PASTE_MS - 500], ['1~x', 1000 + PASTE_MS - 1]]);
  assert.deepEqual(r.keys.map((k) => [k.name, k.text, !!k.paste]), [['paste', 'one', true], ['x', 'x', false]]);
  // what the paste held when its time ran out (a possible start of the end marker) is read as typed: a lone ESC is Escape
  r = run([[`${ESC}[200~abc${ESC}`, 1000], ['', 1000 + PASTE_MS], ['', 1000 + PASTE_MS + 100]]);
  assert.deepEqual(r.keys.map((k) => [k.name, !!k.paste]), [['paste', true], ['escape', false]]);
  assert.equal(r.state.paste, false);
});

test('decode(): a paste ends after 1 MiB without its end marker, cut at a whole character; the rest is typed', () => {
  assert.equal(PASTE_MAX, 1024 * 1024);
  let r = run([[`${ESC}[200~${'a'.repeat(PASTE_MAX - 10)}`, 1000], ['a'.repeat(13), 1001]]);
  const pasted = r.keys.filter((k) => k.paste).map((k) => k.text).join('');
  assert.equal(pasted.length, PASTE_MAX);
  assert.deepEqual(r.keys.filter((k) => !k.paste).map((k) => [k.name, k.burst]), [['a', true], ['a', true], ['a', true]]);
  assert.equal(r.state.paste, false);
  // counted in UTF-8 bytes: 한 is three, so the cut falls before the syllable that would pass the cap
  const fits = Math.floor(PASTE_MAX / 3);
  r = run([[`${ESC}[200~${'한'.repeat(fits + 2)}`, 1000]]);
  const text = r.keys.filter((k) => k.paste).map((k) => k.text).join('');
  assert.equal(Buffer.byteLength(text), fits * 3);
  assert.equal(r.keys.filter((k) => !k.paste && k.text === '한').length, 2);
});

test('decode(): Alt+] or Alt+P with a key typed within the Escape wait gives both keys; a terminal string cut short is dropped', () => {
  let r = run([[`${ESC}]`, 1000], ['a', 1010], ['', 1100]]);
  assert.deepEqual(r.keys.map(pick), [{ name: ']', meta: true, escape: true }, { name: 'a' }]);
  r = run([[`${ESC}P`, 1000], ['\r', 1010], ['', 1100]]);
  assert.deepEqual(r.keys.map(pick), [{ name: 'p', meta: true, shift: true, escape: true }, { name: 'return' }]);
  r = run([[`${ESC}_`, 1000], [`${ESC}[A`, 1010], ['', 1100]]);
  assert.deepEqual(r.keys.map(pick), [{ name: '_', meta: true, escape: true }, { name: 'up', escape: true }]);
  r = run([[`${ESC}]`, 1000], ['', 1100]]);
  assert.deepEqual(r.keys.map(pick), [{ name: ']', meta: true, escape: true }]);
  // an OSC reply that stopped short is not typed text
  r = run([[`${ESC}]11;rgb:ffff/ffff/ffff`, 1000], ['', 1100]]);
  assert.deepEqual(r.keys, []);
});

test('decode(): two printable characters in one chunk, or keys under 15 ms apart, are a burst', () => {
  let r = run([['ab', 1000]]);
  assert.deepEqual(r.keys.map((k) => k.burst), [true, true]);
  // Node 20 on Windows has no bracketed paste: a paste is a chunk of keys, Enter among them
  r = run([['line one\rline two', 1000]]);
  assert.ok(r.keys.every((k) => k.burst));
  r = run([['a', 1000], ['b', 1010]]);
  assert.deepEqual(r.keys.map((k) => k.burst), [false, true]);
  r = run([['a', 1000], ['b', 1200]]);
  assert.deepEqual(r.keys.map((k) => k.burst), [false, false]);
  // one key from a sequence is not a burst
  r = run([[`${ESC}[A`, 1000], [`${ESC}[A`, 1100]]);
  assert.deepEqual(r.keys.map((k) => k.burst), [false, false]);
  // each key is stamped with the time its chunk came
  assert.deepEqual(r.keys.map((k) => k.at), [1000, 1100]);
});

test('decode(): replies to what the program asked (CPR, DECRPM) and focus reports are not keys, even mixed in', () => {
  const r = run([[`a${ESC}[12;40R${ESC}[?2026;2$yb${ESC}[I${ESC}[O`, 1000]]);
  assert.deepEqual(r.keys.map((k) => k.name), ['a', 'b']);
  assert.deepEqual(r.replies, [{ kind: 'cpr', row: 12, col: 40 }, { kind: 'decrpm', mode: 2026, value: 2 }, { kind: 'focus', focused: true }, { kind: 'focus', focused: false }]);
  // a reply alone, split
  const s = run([[`${ESC}[3`, 1000], [';7R', 1001]]);
  assert.deepEqual(s.replies, [{ kind: 'cpr', row: 3, col: 7 }]);
  assert.equal(s.keys.length, 0);
});

test('decode(): a sequence it does not know is dropped, not read as letters', () => {
  const r = run([[`${ESC}[99;99;99z${ESC}]11;rgb:0000/0000/0000${ESC}\\x`, 1000]]);
  assert.deepEqual(r.keys.map((k) => k.name), ['x']);
});

test('decode(): a sequence that never ends is given up, not kept growing', () => {
  let state = newDecoder();
  state = decode(state, `${ESC}[`, 1000).state;
  for (let i = 0; i < 200; i += 1) state = decode(state, '1234567890;'.repeat(10), 1001).state;
  assert.ok(state.text.length <= MAX_PENDING, `${state.text.length} characters kept`);
  // and what comes after it is read again
  const r = decode(state, 'q', 2000);
  assert.ok(r.keys.some((k) => k.name === 'q'));
  let osc = decode(newDecoder(), `${ESC}]0;`, 1000).state;
  for (let i = 0; i < 200; i += 1) osc = decode(osc, 'x'.repeat(100), 1001).state;
  assert.ok(osc.text.length <= MAX_PENDING);
});

test('decode() is pure: the state passed in is not changed', () => {
  const state = newDecoder();
  const frozen = JSON.stringify(state);
  decode(state, `${ESC}[200~abc`, 1000);
  decode(state, Buffer.from([0xed]), 1000);
  assert.equal(JSON.stringify(state), frozen);
});

test('startInput(): a paste left open ends on its own when its time is up, and what it held comes out', async () => {
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: false, resume() {}, pause() {} });
  const keys = [];
  let t = 1000;
  const input = startInput({ inp, out: null, now: () => t, onKey: (k) => keys.push(k), escapeMs: 5, pasteMs: 20 });
  inp.emit('data', Buffer.from(`${ESC}[200~abc${ESC}`));
  t += 25;
  await new Promise((r) => { setTimeout(r, 80); });
  t += 80;
  await new Promise((r) => { setTimeout(r, 40); });
  assert.deepEqual(keys.map((k) => [k.name, !!k.paste]), [['paste', true], ['escape', false]]);
  inp.emit('data', Buffer.from('\x03'));
  assert.deepEqual(keys.at(-1).name, 'c');
  await input.stop();
});

test('startInput(): raw mode, bracketed paste and focus on; keys and replies routed; stop() restores', async () => {
  const inp = new EventEmitter();
  const modes = [];
  Object.assign(inp, { isTTY: true, setRawMode: (on) => { modes.push(on); }, resume() {}, pause() {} });
  const writes = [];
  const out = { isTTY: true, write: (s, cb) => { writes.push(String(s)); cb?.(); return true; } };
  const keys = [];
  const replies = [];
  const focus = [];
  let t = 1000;
  const input = startInput({ inp, out, now: () => t, onKey: (k) => keys.push(k), onReply: (r) => replies.push(r), onFocus: (f) => focus.push(f), escapeMs: 5 });
  assert.deepEqual(modes, [true]);
  assert.ok(writes.join('').includes(`${ESC}[?2004h`) && writes.join('').includes(`${ESC}[?1004h`));
  inp.emit('data', Buffer.from('a'));
  t += 100;
  inp.emit('data', Buffer.from(`${ESC}[5;1R${ESC}[O`));
  inp.emit('data', Buffer.from(ESC));
  await new Promise((r) => { setTimeout(r, 30); });
  assert.deepEqual(keys.map((k) => k.name), ['a', 'escape']);
  assert.deepEqual(replies, [{ kind: 'cpr', row: 5, col: 1 }]);
  assert.deepEqual(focus, [false]);
  await input.stop();
  assert.deepEqual(modes, [true, false]);
  assert.ok(writes.join('').includes(`${ESC}[?2004l`) && writes.join('').includes(`${ESC}[?1004l`));
  assert.equal(inp.listenerCount('data'), 0);
});
