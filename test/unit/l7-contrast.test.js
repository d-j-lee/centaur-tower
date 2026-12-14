// The page's colours read (CLIWEB-5): text that carries information is at least 4.5:1 against what it sits on, and the
// state tab's glyph — a meaningful graphic — at least 3:1 against its state's colour, in the light theme and the dark one
// (WCAG 2 AA). Computed over the tokens in web/styles.css, so a token changed later is measured again, and over the same
// tokens with web/dj/theme.css laid on them (the dj-assets theme the page links right after styles.css, scripts/dj-sync.js):
// what the page shows is the overlaid palette, and the tower's own is what shows if the theme does not load.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const CSS = fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8');
const THEME = fs.readFileSync(path.join(WEB, 'dj', 'theme.css'), 'utf8');
const uncommented = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The tokens of the first block of `css` that starts with `head`: { name: '#rrggbb' | 'var(--other)' }. */
function tokens(css, head) {
  const text = uncommented(css);
  const at = text.indexOf(head);
  assert.ok(at >= 0, head);
  const block = text.slice(at, text.indexOf('}', at));
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6}|var\(--[\w-]+\))/gi)].map((m) => [m[1], m[2].toLowerCase()]));
}
/** A palette with each var(--x) replaced by what --x ends in there, as the cascade substitutes it on the root element. */
function resolved(k) {
  const end = (v, depth = 0) => { const ref = /^var\(--([\w-]+)\)$/.exec(v ?? ''); return ref && depth < 8 ? end(k[ref[1]], depth + 1) : v; };
  return Object.fromEntries(Object.entries(k).map(([name, v]) => [name, end(v)]));
}
const LIGHT = ':root {';
const DARK = ':root[data-theme="dark"] {';
const DARK_BY_SYSTEM = ':root:not([data-theme="light"]) {';
/**
 * The light, dark and system-dark palettes of sheets laid one on another, as the cascade reads them: a dark block
 * (:root[data-theme="dark"], :root:not([data-theme="light"])) outranks every :root, and of two blocks alike the later
 * sheet's wins; a token set to var(--x) is --x of the palette it ends in (the tower's --accent is var(--ink)).
 */
function palette(sheets) {
  const light = Object.assign({}, ...sheets.map((css) => tokens(css, LIGHT)));
  return {
    light: resolved(light),
    dark: resolved({ ...light, ...Object.assign({}, ...sheets.map((css) => tokens(css, DARK))) }),
    darkBySystem: resolved({ ...light, ...Object.assign({}, ...sheets.map((css) => tokens(css, DARK_BY_SYSTEM))) }),
  };
}
const PALETTES = [['web/styles.css', palette([CSS])], ['web/styles.css + web/dj/theme.css', palette([CSS, THEME])]];
/** [palette's name, theme, tokens] for the light and the dark theme of each palette. */
const THEMES = PALETTES.flatMap(([name, p]) => [[name, 'light', p.light], [name, 'dark', p.dark]]);

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('the dark theme is the same whether the system or the human chose it, with the dj theme laid on too', () => {
  for (const [name, p] of PALETTES) assert.deepEqual(p.darkBySystem, p.dark, name);
});

test('every token the dj theme sets is a #rrggbb that this measure reads, in each of its three blocks', () => {
  for (const head of [LIGHT, DARK, DARK_BY_SYSTEM]) {
    const text = uncommented(THEME);
    const at = text.indexOf(head);
    assert.ok(at >= 0, `web/dj/theme.css has ${head}`);
    const set = [...text.slice(at, text.indexOf('}', at)).matchAll(/(--[\w-]+):\s*([^;}]*)/g)].map((m) => [m[1], m[2].trim()]);
    assert.ok(set.length > 0, head);
    assert.deepEqual(set.filter(([, v]) => !/^#[0-9a-f]{6}$/i.test(v)), [], head);
  }
});

test('small text that carries information reads at 4.5:1: --faint on the paper and the inset, --pencil on the board too, in both themes', () => {
  const wrong = [];
  for (const [name, theme, k] of THEMES) {
    for (const [fg, bg] of [['faint', 'paper'], ['faint', 'inset'], ['pencil', 'paper'], ['pencil', 'board'], ['pencil', 'inset'], ['ink', 'board']]) {
      const r = ratio(k[fg], k[bg]);
      if (r < 4.5) wrong.push(`${name} ${theme}: --${fg} ${k[fg]} on --${bg} ${k[bg]} is ${r.toFixed(2)}:1`);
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
  for (const [name, theme, k] of THEMES) {
    for (const [state, colour, ink] of [['needs_you', 'hold', 'tab-ink-strong'], ['idle', 'park', 'tab-ink-strong'], ['working', 'air', 'tab-ink'], ['your_turn', 'land', 'tab-ink']]) {
      const r = ratio(k[ink], k[colour]);
      if (r < 3) wrong.push(`${name} ${theme} ${state}: --${ink} ${k[ink]} on --${colour} ${k[colour]} is ${r.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the shared words\' colours (Pieces) read at 4.5:1 wherever they stand — the page\'s head on the board, the strips and the deck on paper', () => {
  // The rule whose selector list names `selector` (".pieces .is-green { … }").
  const colourOf = (selector) => {
    const rule = [...CSS.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)].find((m) => m[1].split(',').map((x) => x.trim()).includes(selector));
    assert.ok(rule, selector);
    return /color:\s*var\(--([\w-]+)\)/.exec(rule[2])?.[1];
  };
  const wrong = [];
  for (const style of ['red', 'yellow', 'green', 'dim']) {
    const token = colourOf(`.pieces .is-${style}`);
    for (const [name, theme, k] of THEMES) {
      for (const bg of ['board', 'paper', 'inset']) {
        const r = ratio(k[token], k[bg]);
        if (r < 4.5) wrong.push(`${name} ${theme}: .is-${style} --${token} ${k[token]} on --${bg} ${k[bg]} is ${r.toFixed(2)}:1`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test('the header tally\'s state glyph is drawn in its state\'s ink: 4.5:1 on the board in both themes', () => {
  const at = CSS.indexOf('.tally .tally-glyph {');
  assert.ok(at >= 0);
  assert.match(CSS.slice(at, CSS.indexOf('}', at)), /color:\s*var\(--state-ink\)/);
  const wrong = [];
  for (const [name, theme, k] of THEMES) {
    for (const ink of ['hold-ink', 'air-ink', 'land-ink', 'park-ink']) {
      const r = ratio(k[ink], k.board);
      if (r < 4.5) wrong.push(`${name} ${theme}: --${ink} ${k[ink]} on --board is ${r.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the accent\'s places read (D98): --accent, a ring and an outline, at 3:1 on the paper, the board and the inset; --accent-ink, a link\'s letters, at 4.5:1 on the paper and the board', () => {
  const wrong = [];
  for (const [name, theme, k] of THEMES) {
    assert.ok(k.accent && k['accent-ink'], `${name} ${theme}: the accent is defined`);
    for (const [fg, bg, min] of [['accent', 'paper', 3], ['accent', 'board', 3], ['accent', 'inset', 3], ['accent-ink', 'paper', 4.5], ['accent-ink', 'board', 4.5]]) {
      const r = ratio(k[fg], k[bg]);
      if (r < min) wrong.push(`${name} ${theme}: --${fg} ${k[fg]} on --${bg} ${k[bg]} is ${r.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the accent is the ink of the palette shown, until a theme sets its own (D98): the tower\'s accent follows --ink in each palette, and so does the accent of a laid-on theme that sets none (the dj bridge today sets its own, and is skipped)', () => {
  const themeSetsAccent = /--accent(-ink)?\s*:/.test(uncommented(THEME));
  for (const [name, p] of PALETTES) {
    if (name.includes('theme.css') && themeSetsAccent) continue;
    for (const theme of ['light', 'dark', 'darkBySystem']) {
      assert.equal(p[theme].accent, p[theme].ink, `${name} ${theme}: --accent`);
      assert.equal(p[theme]['accent-ink'], p[theme].ink, `${name} ${theme}: --accent-ink`);
    }
  }
});

/** CIE L*a*b* of an sRGB hex colour, D65 white (what dj-assets' bridge measures, C-069), and CIE76 ΔE between two. */
const lab = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const xyz = [0.4124564 * r + 0.3575761 * g + 0.1804375 * b, 0.2126729 * r + 0.7151522 * g + 0.0721750 * b, 0.0193339 * r + 0.1191920 * g + 0.9503041 * b];
  const [fx, fy, fz] = xyz.map((v, i) => v / [0.95047, 1, 1.08883][i]).map((t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116));
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};
const deltaE76 = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));

test('lab() and deltaE76: white is L* 100, black 0, and a colour is 0 from itself', () => {
  const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) < 0.01);
  assert.ok(near(lab('#ffffff'), [100, 0, 0]), String(lab('#ffffff')));
  assert.ok(near(lab('#000000'), [0, 0, 0]), String(lab('#000000')));
  assert.equal(deltaE76('#2c6a5d', '#2c6a5d'), 0);
  // dj's own figure for the nearest pair (mosi dark accent against the your-turn green, C-069): 13.1.
  assert.equal(deltaE76('#5db3a0', '#45be9b').toFixed(1), '13.1');
});

test('the dj theme\'s accent stands apart from the state signals in colour (D98, dj C-069): CIE76 ΔE ≥ 10, lightness included, from --hold, --air, --land and --alarm in each mode, for typical colour vision. Its brightness is close to --land and --air in dark mode, so for other eyes what keeps it from reading as a state is where it is drawn: a ring, an outline, an underline, a link\'s letters, the chosen row\'s edge, never a fill, a wash or a state\'s mark (D78)', () => {
  const wrong = [];
  for (const [name, theme, k] of THEMES.filter(([name]) => name.includes('theme.css'))) {
    for (const signal of ['hold', 'air', 'land', 'alarm']) {
      const d = deltaE76(k.accent, k[signal]);
      if (d < 10) wrong.push(`${name} ${theme}: --accent ${k.accent} vs --${signal} ${k[signal]} is ΔE ${d.toFixed(1)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the dj theme\'s alarm mark and waiting mark differ in brightness (D98, dj C-069): --alarm against --hold at 1.5:1 or more in each mode', () => {
  const wrong = [];
  for (const [name, theme, k] of THEMES.filter(([name]) => name.includes('theme.css'))) {
    const r = ratio(k.alarm, k.hold);
    if (r < 1.5) wrong.push(`${name} ${theme}: --alarm ${k.alarm} vs --hold ${k.hold} is ${r.toFixed(2)}:1`);
  }
  assert.deepEqual(wrong, []);
});

test('palette() reads a token set to another token, var(--x), as the cascade does: from the merged palette it ends in', () => {
  const later = ':root { --a: #333333; }\n:root[data-theme="dark"] { --c: #444444; }\n:root:not([data-theme="light"]) { --c: #444444; }';
  const p = palette([':root { --a: #111111; --b: var(--a); }\n:root[data-theme="dark"] { --a: #222222; }\n:root:not([data-theme="light"]) { --a: #222222; }', later]);
  assert.deepEqual([p.light.b, p.dark.b, p.darkBySystem.b], ['#333333', '#222222', '#222222']);
});

test('an alarm\'s letters (--alarm-ink) read at 4.5:1 where they stand — the paper, the board, the inset and the alarm\'s wash — and an alarm\'s mark (--alarm, a flag\'s frame) at 3:1 on the paper', () => {
  const wrong = [];
  for (const [name, theme, k] of THEMES) {
    for (const [fg, bg, min] of [['alarm-ink', 'paper', 4.5], ['alarm-ink', 'board', 4.5], ['alarm-ink', 'inset', 4.5], ['alarm-ink', 'alarm-wash', 4.5], ['alarm', 'paper', 3]]) {
      const r = ratio(k[fg], k[bg]);
      if (r < min) wrong.push(`${name} ${theme}: --${fg} ${k[fg]} on --${bg} ${k[bg]} is ${r.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(wrong, []);
});
