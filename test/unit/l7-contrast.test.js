// The page's colours read (CLIWEB-5): text that carries information is at least 4.5:1 against what it sits on, and the
// state tab's glyph — a meaningful graphic — at least 3:1 against its state's colour, in the light theme and the dark one
// (WCAG 2 AA). Computed over the tokens in web/styles.css, so a token changed later is measured again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CSS = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'styles.css'), 'utf8');

/** The tokens of the first block that starts with `head`: { name: '#rrggbb' }. */
function tokens(head) {
  const at = CSS.indexOf(head);
  assert.ok(at >= 0, head);
  const block = CSS.slice(at, CSS.indexOf('}', at));
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2].toLowerCase()]));
}
const light = tokens(':root {');
const dark = { ...light, ...tokens(':root[data-theme="dark"] {') };
const darkBySystem = { ...light, ...tokens(':root:not([data-theme="light"]) {') };

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('the dark theme is the same whether the system or the human chose it', () => {
  assert.deepEqual(darkBySystem, dark);
});

test('small text that carries information reads at 4.5:1: --faint on the paper and the inset, --pencil on the board too, in both themes', () => {
  const wrong = [];
  for (const [theme, k] of [['light', light], ['dark', dark]]) {
    for (const [fg, bg] of [['faint', 'paper'], ['faint', 'inset'], ['pencil', 'paper'], ['pencil', 'board'], ['pencil', 'inset'], ['ink', 'board']]) {
      const r = ratio(k[fg], k[bg]);
      if (r < 4.5) wrong.push(`${theme}: --${fg} ${k[fg]} on --${bg} ${k[bg]} is ${r.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('what carries information on the board is drawn in --pencil, not --faint (tab counts, the activity axis, hints)', () => {
  const colourOf = (selector) => {
    const at = CSS.indexOf(`${selector} {`);
    assert.ok(at >= 0, selector);
    return /color:\s*var\(--([\w-]+)\)/.exec(CSS.slice(at, CSS.indexOf('}', at)))?.[1];
  };
  for (const sel of ['.tab .n', '.lane-axis', '.queue-title', '.bay-head .hint', '.bay-empty', '.rail-head .hint', '.item-ms']) assert.equal(colourOf(sel), 'pencil', sel);
});

test('the state tab\'s glyph reads at 3:1 on every state\'s colour, the needs-you and idle tabs in ink on the light theme', () => {
  const at = CSS.indexOf('.st-needs_you, .st-idle {');
  assert.ok(at >= 0, 'the needs-you and idle states set their own tab ink');
  assert.match(CSS.slice(at, CSS.indexOf('}', at)), /--tab-ink:\s*var\(--tab-ink-strong\)/);
  const wrong = [];
  for (const [theme, k] of [['light', light], ['dark', dark]]) {
    for (const [state, colour, ink] of [['needs_you', 'hold', 'tab-ink-strong'], ['idle', 'park', 'tab-ink-strong'], ['working', 'air', 'tab-ink'], ['your_turn', 'land', 'tab-ink']]) {
      const r = ratio(k[ink], k[colour]);
      if (r < 3) wrong.push(`${theme} ${state}: --${ink} ${k[ink]} on --${colour} ${k[colour]} is ${r.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(wrong, []);
});
