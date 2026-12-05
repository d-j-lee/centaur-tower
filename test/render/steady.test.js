// The steady alphabet (term.js steady()) against the terminals themselves: every character of it takes the cells
// cells() counts in VS Code's model and in Windows Terminal's, and text made of it lands, and rewraps on a narrower
// window, exactly where wrapAt() says. This is what lets screen.js climb back over its footer after a resize.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cells, steady, wrapAt, paint } from '../../src/cli/term.js';
import { makeTerm } from './harness.js';

const MODELS = ['vscode', 'wt'];
const widthsOf = (model) => makeTerm({ cols: 20, rows: 2, model })._core.unicodeService;

/** Every code point steady() keeps as itself, over the blocks the alphabet was taken from. */
function alphabet() {
  const out = [];
  for (let c = 0x20; c <= 0x3fffd; c += 1) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const ch = String.fromCodePoint(c);
    if (steady(ch) === ch && ch.normalize('NFC') === ch) out.push(ch);
  }
  return out;
}
const ALPHABET = alphabet();

test('every character of the steady alphabet takes the cells cells() counts, in both terminal models', () => {
  assert.ok(ALPHABET.length > 100_000, `${ALPHABET.length} characters`);
  const ws = Object.fromEntries(MODELS.map((m) => [m, widthsOf(m)]));
  const wrong = [];
  for (const ch of ALPHABET) {
    const c = cells(ch);
    for (const m of MODELS) {
      const w = ws[m].getStringCellWidth(ch);
      if (w !== c && wrong.length < 20) wrong.push(`U+${ch.codePointAt(0).toString(16)} cells ${c}, ${m} ${w}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// A small deterministic generator (mulberry32), so a failure can be replayed.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Where wrapAt() puts each character of a steady text at `cols`: [row, x, char]. */
function predicted(text, cols) {
  const out = [];
  let at = 0;
  for (const ch of text) {
    const p = wrapAt(text, cols, at);
    out.push([p.row, p.x, ch]);
    at += cells(ch);
  }
  return out;
}
/** Where the terminal put each character, from row `top` on. */
function drawn(term, top, rows) {
  const b = term.buffer.normal;
  const out = [];
  for (let y = 0; y < rows; y += 1) {
    const line = b.getLine(top + y);
    for (let x = 0; x < term.cols; x += 1) {
      const cell = line?.getCell(x);
      if (cell && cell.getWidth() > 0 && cell.getChars()) out.push([y, x, cell.getChars()]);
    }
  }
  return out;
}
const write = (term, s) => new Promise((resolve) => { term.write(s, resolve); });

// Raw text the cockpit's footer may be handed: Korean, Han, kana, the program's symbols, emoji of every kind, and the
// characters the terminals disagree about. steady() turns each into the alphabet; the terminals must then agree.
const RAW = ['가', '한', '글', 'ㄱ', '漢', 'か', 'Ａ', '・', '﹐', 'a', 'Z', '7', ' ', '·', '●', '◆', '│', '━', '…', '⚑', '▶', '⏎', '↵', '•',
  '⚠️', '✔️', '❤️', '1️⃣', '🇰🇷', '🇯🇵', '👨‍👩‍👧', '👍🏽', '🚀', '✅', '🖥️', '🗂️', '🫠', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '한', 'é', '​', '\t', '\u001b', 'क्ष', 'ไทย'];

for (const model of MODELS) {
  test(`${model}: steady text lands where wrapAt() says, drawn at one width and rewrapped at a narrower one`, async () => {
    const rand = rng(model === 'vscode' ? 11 : 29);
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const wrong = [];
    for (let run = 0; run < 400 && wrong.length === 0; run += 1) {
      const from = 20 + Math.floor(rand() * 101);
      const to = 8 + Math.floor(rand() * (from - 8));
      let raw = '';
      const n = 5 + Math.floor(rand() * 90);
      for (let i = 0; i < n; i += 1) raw += rand() < 0.6 ? pick(RAW) : pick(ALPHABET);
      const text = paint([raw], { cols: from - 1, steady: true });
      const term = makeTerm({ cols: from, rows: 40, model, scrollback: 0 });
      await write(term, `${text}\r\n`);
      const before = drawn(term, 0, 1);
      if (JSON.stringify(before) !== JSON.stringify(predicted(text, from))) wrong.push(`${from} cols: ${JSON.stringify(raw)} drawn ${JSON.stringify(before)}`);
      term.resize(to, 40);
      const rows = wrapAt(text, to).rows;
      const after = drawn(term, 0, rows + 1);
      if (JSON.stringify(after) !== JSON.stringify(predicted(text, to))) wrong.push(`${from}→${to}: ${JSON.stringify(raw)}\n drawn ${JSON.stringify(after)}\n wrapAt ${JSON.stringify(predicted(text, to))}`);
      term.dispose();
    }
    assert.deepEqual(wrong, []);
  });
}
