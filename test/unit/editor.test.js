import test from 'node:test';
import assert from 'node:assert/strict';
import { createEditor } from '../../src/cli/tty/editor.js';
import { decode, newDecoder } from '../../src/cli/tty/input.js';
import { cells, paint, steady } from '../../src/cli/term.js';
import { growth } from '../helpers.js';

const RLO = String.fromCharCode(0x202e);

/** Types text as the decoder would hand it over: one chunk per character, far enough apart. */
function typeInto(ed, text) {
  let state = newDecoder();
  let at = 1000;
  const results = [];
  for (const ch of text) {
    const r = decode(state, ch, at += 100);
    state = r.state;
    for (const k of r.keys) results.push(ed.key(k));
  }
  return results;
}
const press = (ed, name, mods = {}) => ed.key({ name, text: '', ctrl: false, meta: false, shift: false, at: 0, burst: false, paste: false, escape: false, hangul: null, latin: null, ...mods });
const line = (ed, cols) => { const r = ed.render(cols); return { text: paint(r.pieces), caret: r.caret }; };

test('typing inserts at the caret; Enter and Ctrl+J insert a newline, shown as ↵, and never send', () => {
  const ed = createEditor({ prompt: '지시> ' });
  typeInto(ed, '반올림은');
  assert.equal(press(ed, 'return'), null);
  typeInto(ed, '원 단위');
  assert.equal(press(ed, 'j', { ctrl: true }), null);
  typeInto(ed, '버림');
  assert.equal(ed.text(), '반올림은\n원 단위\n버림');
  const r = line(ed, 80);
  assert.equal(r.text, '지시> 반올림은↵원 단위↵버림');
  assert.equal(r.caret, cells('지시> 반올림은↵원 단위↵버림'));
});

test('Ctrl+S with text returns review; with nothing (or only spaces) it does nothing; Esc closes and keeps the draft', () => {
  const ed = createEditor({ prompt: '> ' });
  assert.equal(press(ed, 's', { ctrl: true }), null);
  typeInto(ed, '   ');
  assert.equal(press(ed, 's', { ctrl: true }), null);
  typeInto(ed, 'ok');
  assert.equal(press(ed, 's', { ctrl: true }), 'review');
  assert.equal(press(ed, 'escape'), 'close');
  assert.equal(ed.text(), '   ok');
  // the review chord is data: VS Code may keep Ctrl+S for itself
  const other = createEditor({ review: { name: 'x', ctrl: true } });
  typeInto(other, 'a');
  assert.equal(press(other, 's', { ctrl: true }), null);
  assert.equal(press(other, 'x', { ctrl: true }), 'review');
});

test('the caret moves by grapheme over Hangul, NFD Hangul, ZWJ emoji and VS16 emoji', () => {
  const nfd = '한';
  const family = '👨‍👩‍👧';
  const warn = '⚠️';
  const ed = createEditor({ prompt: '' });
  ed.set(`가${nfd}${family}${warn}z`);
  const cols = [];
  cols.push(ed.render(80).caret);
  for (let i = 0; i < 5; i += 1) { press(ed, 'left'); cols.push(ed.render(80).caret); }
  // from the end, as the row draws them (the steady alphabet, the same in every terminal):
  // z(1) ⚠️ as ⚠ (1) the family as 👨👩👧 (6) 한(2) 가(2)
  assert.deepEqual(cols, [12, 11, 10, 4, 2, 0]);
  press(ed, 'right');
  press(ed, 'delete');
  assert.equal(ed.text(), `가${family}${warn}z`, 'Delete takes the whole NFD syllable');
  press(ed, 'end');
  press(ed, 'backspace');
  press(ed, 'backspace');
  assert.equal(ed.text(), `가${family}`, 'Backspace takes the VS16 emoji whole');
  press(ed, 'backspace');
  assert.equal(ed.text(), '가', 'and the ZWJ family whole');
});

test('horizontal scroll keeps the caret visible and the row inside cols − 1', () => {
  const ed = createEditor({ prompt: '지시> ' });
  const text = '결제 모듈을 리팩터링하고 부분 환불 API를 추가해줘. 기존 /charge 응답 형식은 바꾸면 안 돼. '.repeat(3);
  typeInto(ed, text);
  for (const cols of [20, 33, 40, 80]) {
    const r = ed.render(cols);
    const shown = paint(r.pieces);
    assert.ok(cells(shown) <= cols - 1, `${cols}: ${cells(shown)}`);
    assert.ok(r.caret <= cols - 1 && r.caret >= cells('지시> '), `${cols}: caret ${r.caret}`);
    assert.ok(shown.startsWith('지시> '));
  }
  // walk the caret to the start: it stays on screen at every step
  for (let i = 0; i < [...text].length; i += 1) {
    press(ed, 'left');
    const r = ed.render(30);
    assert.ok(r.caret <= 29 && r.caret >= cells('지시> '));
    assert.ok(cells(paint(r.pieces)) <= 29);
  }
  assert.equal(ed.render(30).caret, cells('지시> '));
});

test('echo off shows a dot per character and nothing of the text', () => {
  const ed = createEditor({ prompt: '티켓: ', echo: false });
  typeInto(ed, 'abc한글');
  const r = line(ed, 80);
  assert.equal(r.text, '티켓: •••••');
  assert.equal(ed.text(), 'abc한글');
});

test('max is enforced in characters (the tower counts the same way), a paste cut at a whole character', () => {
  const ed = createEditor({ max: 10 });
  typeInto(ed, '0123456789abc');
  assert.equal(ed.text(), '0123456789');
  const ed2 = createEditor({ max: 5 });
  ed2.key({ name: 'paste', text: 'ab🚀🚀🚀', paste: true, ctrl: false, meta: false, escape: false });
  assert.equal(ed2.text(), 'ab🚀', 'an emoji is never cut in half');
  assert.equal(ed2.render(40).full, true);
});

test('a paste goes in as text, line breaks included, and is never a command', () => {
  const ed = createEditor({});
  assert.equal(ed.key({ name: 'paste', text: 'one\ntwo', paste: true }), null);
  assert.equal(ed.text(), 'one\ntwo');
});

test('history per kind: ↑ and ↓ walk it and give the draft back', () => {
  const history = ['first', 'second'];
  const ed = createEditor({ history });
  typeInto(ed, 'draft');
  press(ed, 'up');
  assert.equal(ed.text(), 'second');
  press(ed, 'up');
  assert.equal(ed.text(), 'first');
  press(ed, 'up');
  assert.equal(ed.text(), 'first');
  press(ed, 'down');
  assert.equal(ed.text(), 'second');
  press(ed, 'down');
  assert.equal(ed.text(), 'draft');
  // another kind keeps another history
  const memo = createEditor({ history: [] });
  press(memo, 'up');
  assert.equal(memo.text(), '');
});

test('line editing keys: Ctrl+U, Ctrl+W, Home, End, Ctrl+A, Ctrl+E, word moves', () => {
  const ed = createEditor({});
  typeInto(ed, 'first line');
  press(ed, 'return');
  typeInto(ed, 'second words here');
  press(ed, 'w', { ctrl: true });
  assert.equal(ed.text(), 'first line\nsecond words ');
  press(ed, 'a', { ctrl: true });
  typeInto(ed, '> ');
  assert.equal(ed.text(), 'first line\n> second words ');
  press(ed, 'e', { ctrl: true });
  press(ed, 'left', { ctrl: true });
  typeInto(ed, 'X');
  assert.equal(ed.text(), 'first line\n> second Xwords ');
  press(ed, 'u', { ctrl: true });
  assert.equal(ed.text(), 'first line\nwords ');
  press(ed, 'home');
  press(ed, 'backspace');
  assert.equal(ed.text(), 'first linewords ', 'Backspace at a line start joins the lines');
  press(ed, 'tab');
  assert.equal(ed.text(), 'first linewords ', 'Tab belongs to the keymap, not to the text');
});

test('the text shown is made safe: a control character in a draft is a mark, not a command to the terminal', () => {
  const ed = createEditor({});
  ed.set(`a\u001b[2Jb${RLO}c`);
  const shown = paint(ed.render(80).pieces);
  assert.ok(!shown.includes('\u001b') && !shown.includes(RLO), JSON.stringify(shown));
});

// ---- cost: a key costs what it changes, not the length of the draft ----

const PARA = '반올림은 원 단위 버림으로 하고, 부분 환불은 원래 결제의 통화로 돌려준다. Keep /charge response unchanged. ⚠️ 🇰🇷 ';
const textOf = (n) => Array.from(PARA.repeat(Math.ceil(n / PARA.length) + 1)).slice(0, n).join('');

test('a paste that arrives as typed keys (no bracketed paste, as from Node 20 on Windows) costs time in proportion to its length', () => {
  // decoded as the cockpit would get it, then fed key by key, with the row drawn after every key
  const keysOf = (n) => decode(newDecoder(), textOf(n), 0).keys;
  const large = keysOf(10_000);
  const small = keysOf(2_500);
  assert.ok(large.length >= 9_000 && large.every((k) => !k.paste), 'no paste markers: typed keys');
  const run = (keys) => { const ed = createEditor({ max: 1e9 }); for (const k of keys) { ed.key(k); ed.render(80); } };
  const g = growth(large, small, run);
  assert.ok(g.ok, g.detail);
});

test('typing in the middle of a long draft costs the same per key as typing at its end', () => {
  const run = (text) => {
    const ed = createEditor({ max: 1e9, text });
    ed.key({ name: 'home', ctrl: true });
    for (const ch of Array.from(text).slice(0, text.length >> 2)) { ed.key({ name: ch, text: ch }); ed.render(80); }
  };
  const g = growth(textOf(16_000), textOf(4_000), run);
  assert.ok(g.ok, g.detail);
});

test('jumping to either end of a long draft and drawing it costs the jump, not its square', () => {
  const run = (text) => {
    const ed = createEditor({ max: 1e9, text });
    for (let i = 0; i < 4; i += 1) {
      ed.key({ name: 'home', ctrl: true }); ed.render(80);
      ed.key({ name: 'end', ctrl: true }); ed.render(80);
      ed.key({ name: 'backspace' }); ed.render(30);
    }
  };
  const g = growth(textOf(40_000), textOf(10_000), run);
  assert.ok(g.ok, g.detail);
});

// Node 20's Intl.Segmenter costs the square of the text it is handed (80,000 characters: 13 s), so a whole draft
// handed to it at once — a draft set or recalled, a paste — would freeze the cockpit for as long (D51).
test('setting a long draft costs its length, on every Node the tower runs on', () => {
  const g = growth(textOf(80_000), textOf(20_000), (text) => { createEditor({ max: 1e9, text }).render(80); });
  assert.ok(g.ok, g.detail);
});

test('a long bracketed paste costs its length', () => {
  const g = growth(textOf(80_000), textOf(20_000), (text) => { const ed = createEditor({ max: 1e9 }); ed.key({ paste: true, text }); ed.render(80); });
  assert.ok(g.ok, g.detail);
});

test('a paste far longer than the room left costs the room, not the paste', () => {
  const g = growth(textOf(400_000), textOf(100_000), (text) => { const ed = createEditor({}); ed.key({ paste: true, text }); ed.render(80); });
  assert.ok(g.ok, g.detail);
});

// ---- the graphemes stay those of the whole text, edited one piece at a time ----

function rng(seed) {   // mulberry32: exact in doubles, so a failure replays
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const split = (s) => Array.from(segmenter.segment(s), (x) => x.segment);
const shownAs = (x) => steady(x) || `⟨U+${x.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;

/** The editor's text and caret worked out the slow way: the whole text segmented again after every change. */
function reference() {
  let g = [];
  let caret = 0;
  const redo = (before, after) => { g = split(before + after); caret = split(before).length; };
  const lineStart = () => { let i = caret; while (i > 0 && g[i - 1] !== '\n') i -= 1; return i; };
  const lineEnd = () => { let i = caret; while (i < g.length && g[i] !== '\n') i += 1; return i; };
  const remove = (from, to) => { if (to > from) redo(g.slice(0, from).join(''), g.slice(to).join('')); };
  return {
    key(k) {
      if (k.ctrl) {
        if (k.name === 'u') remove(lineStart(), caret);
        else if (k.name === 'k') remove(caret, lineEnd());
        return;
      }
      switch (k.name) {
        case 'left': caret = Math.max(0, caret - 1); return;
        case 'right': caret = Math.min(g.length, caret + 1); return;
        case 'home': caret = lineStart(); return;
        case 'end': caret = lineEnd(); return;
        case 'backspace': remove(Math.max(0, caret - 1), caret); return;
        case 'delete': remove(caret, Math.min(g.length, caret + 1)); return;
        case 'return': redo(`${g.slice(0, caret).join('')}\n`, g.slice(caret).join('')); return;
        default: redo(g.slice(0, caret).join('') + k.text, g.slice(caret).join(''));
      }
    },
    text: () => g.join(''),
    next: () => g[caret],
    /** The caret's column on a row wide enough for everything. */
    column: () => g.slice(0, caret).reduce((w, x) => w + cells(x === '\n' ? '↵' : shownAs(x)), 0),
  };
}

test('graphemes that join or part across an edit (flag halves, marks, ZWJ, VS16, jamo, viramas) stay those of the whole text', () => {
  // Characters typed one at a time that join with their neighbours, and deletions that bring others together.
  const ATOMS = ['a', ' ', '한', 'ᄀ', 'ᅡ', 'ᆨ', 'e', '́', '̈', '🇦', '🇰', '🇷',
    '‍', '️', '🏽', '👨', '👩', 'क', '्', 'ष', 'ท', 'ั', '​', '1', '⃣', 'x'];
  const KEYS = [{ name: 'left' }, { name: 'right' }, { name: 'home' }, { name: 'end' }, { name: 'backspace' }, { name: 'delete' },
    { name: 'return' }, { name: 'u', ctrl: true }, { name: 'k', ctrl: true }];
  const rand = rng(7);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const wrong = [];
  for (let run = 0; run < 400 && !wrong.length; run += 1) {
    const ed = createEditor({ prompt: '> ', max: 1e9 });
    const ref = reference();
    const keys = [];
    for (let step = 0; step < 60 && !wrong.length; step += 1) {
      const k = rand() < 0.65 ? (() => { const t = pick(ATOMS); return { name: t, text: t }; })() : pick(KEYS);
      keys.push(k.text ?? `${k.ctrl ? '^' : ''}${k.name}`);
      ed.key(k);
      ref.key(k);
      const r = ed.render(4000);
      if (ed.text() !== ref.text() || r.caret !== 2 + ref.column()) {
        wrong.push(`${JSON.stringify(keys)}: text ${JSON.stringify(ed.text())} want ${JSON.stringify(ref.text())}, caret ${r.caret} want ${2 + ref.column()}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

// ---- the row: inside cols − 1 at every width, the caret where the terminal draws it ----

/** What a row painted as the screen paints the footer holds at column `col`: a character, or '' past its end. */
function charAt(row, col) {
  let x = 0;
  for (const ch of row) {
    if (x === col) return ch;
    x += cells(ch);
    if (x > col) return null;   // inside a wide character
  }
  return '';
}

test('a prompt wider than the window is cut, so the row stays inside cols − 1 and the text keeps 8 cells', () => {
  for (const prompt of ['next prompt [지금]> ', [['dim', 'next '], ['bold', 'prompt [지금]> ']]]) {
    const ed = createEditor({ prompt, text: 'a漢' });
    const r = ed.render(15);
    const row = paint(r.pieces, { steady: true });
    assert.ok(cells(row) <= 14, `${cells(row)} cells: ${row}`);
    assert.ok(row.endsWith('…a漢'), row);
    assert.equal(r.caret, cells(row), 'the caret after the text, in sight');
  }
});

test('at every width the row stays inside cols − 1 and the caret column holds the grapheme after the caret', () => {
  const ATOMS = ['a', 'b', ' ', '한', '글', '⚠️', '👨‍👩‍👧', 'é', '漢', '🇰🇷', '\t', 'x', '1️⃣', '﹐', '́', '​', 'क्ष', '\u001b'];
  const KEYS = [{ name: 'left' }, { name: 'right' }, { name: 'home' }, { name: 'end' }, { name: 'backspace' }, { name: 'delete' },
    { name: 'return' }, { name: 'u', ctrl: true }, { name: 'k', ctrl: true }];
  const rand = rng(23);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const wrong = [];
  for (let run = 0; run < 1500 && wrong.length < 5; run += 1) {
    const echo = rand() < 0.9;
    const ed = createEditor({ prompt: pick(['', '지시> ', 'next prompt [지금]> ', [['dim', '사유 ⚠️ '], ['', '> ']]]), max: 1e9, echo });
    const ref = reference();
    for (let step = 0; step < 40 && wrong.length < 5; step += 1) {
      const k = rand() < 0.6 ? (() => { const t = pick(ATOMS); return { name: t, text: t, paste: [...t].length > 1 }; })() : pick(KEYS);
      ed.key(k);
      ref.key(k);
      const cols = 1 + Math.floor(rand() * 70);
      const r = ed.render(cols);
      const row = paint(r.pieces, { steady: true });
      const problems = [];
      if (cells(row) > Math.max(0, cols - 1)) problems.push(`row ${cells(row)} cells`);
      if (r.caret > Math.max(0, cols - 1)) problems.push(`caret ${r.caret}`);
      if (paint(r.pieces) !== row) problems.push('a piece is not in the steady alphabet');
      const next = ref.next();
      const want = next === undefined ? [''] : [[...(next === '\n' ? '↵' : !echo ? '•' : shownAs(next))][0], '›'];
      const under = charAt(row, r.caret);
      // a window too narrow for the prompt's ellipsis and a marker may show the text without them
      if (cols >= 12 && !want.includes(under)) problems.push(`${JSON.stringify(under)} under the caret, want ${JSON.stringify(want[0])}`);
      if (problems.length) wrong.push(`${cols} cols, ${JSON.stringify(ed.text())}: ${problems.join(', ')} in ${JSON.stringify(row)} caret ${r.caret}`);
    }
  }
  assert.deepEqual(wrong, []);
});
