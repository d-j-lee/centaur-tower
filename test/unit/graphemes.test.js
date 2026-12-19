import test from 'node:test';
import assert from 'node:assert/strict';
import { graphemesOf, ALONE } from '../../web/js/graphemes.js';
import { growth } from '../helpers.js';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const whole = (s) => Array.from(segmenter.segment(s), (x) => x.segment);
const isSurrogate = (code) => code >= 0xd800 && code <= 0xdfff;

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

// What joins across a cut: flags pair by their count, ZWJ sequences and skin tones (astral, so a cut can fall between
// their surrogates), marks after a base, Hangul jamo, CR LF, a prepended sign, a conjunct, and lone surrogates.
const BITS = ['a', ' ', '\n', '\r', '\r\n', '🇰', '🇷', '🇰🇷', '‍', '👩', '👩‍💻', '🏻', '👍🏻', '⚠️', '️', 'e', '́',
  '̈', 'ᄒ', 'ᅡ', 'ᆫ', '한', '؀', 'क', '्', 'ष', 'क्ष', '\ud800', '\udc00', '😀'];

test('graphemesOf: the graphemes of the whole text, wherever the pieces are cut', () => {
  const r = rng(29);
  for (let n = 0; n < 400; n += 1) {
    let s = '';
    const length = 1 + Math.floor(r() * 60);
    for (let i = 0; i < length; i += 1) s += BITS[Math.floor(r() * BITS.length)];
    const expected = whole(s);
    for (const piece of [1, 2, 3, 4, 7, 16, 256]) {
      assert.deepEqual(Array.from(graphemesOf(s, piece)), expected, `${JSON.stringify(s)} in pieces of ${piece}`);
    }
  }
});

test('graphemesOf: a grapheme longer than a piece stays whole, and so does a long run of flags', () => {
  const s = `x${'́'.repeat(50)}y${'🇰🇷'.repeat(20)}🇰${'👩‍💻'.repeat(9)}`;
  assert.deepEqual(Array.from(graphemesOf(s, 4)), whole(s));
});

test('graphemesOf: nothing in, nothing out; anything else is read as its text', () => {
  assert.deepEqual(Array.from(graphemesOf('')), []);
  assert.deepEqual(Array.from(graphemesOf(null)), []);
  assert.deepEqual(Array.from(graphemesOf(undefined)), []);
  assert.deepEqual(Array.from(graphemesOf(12)), ['1', '2']);
});

const PARA = '반올림은 원 단위 버림으로 하고, 부분 환불은 원래 결제의 통화로 돌려준다. Keep /charge response unchanged. ⚠️ 🇰🇷 ';
const textOf = (n) => Array.from(PARA.repeat(Math.ceil(n / PARA.length) + 1)).slice(0, n).join('');

test('graphemesOf: a long text costs its length (handed whole to Node 20\'s segmenter it would cost its square)', () => {
  const g = growth(textOf(80_000), textOf(20_000), (text) => { for (const x of graphemesOf(text)) void x; });
  assert.ok(g.ok, g.detail);
});

// The characters that stand alone (ALONE): one grapheme each, whatever stands beside them. A text of them alone never
// builds a segmenter (10–18 ms to construct, D_NEW_statusline), which most status line runs then do without. Each one
// is set between two of every grapheme class among them — 'a' (any other), U+00AD (a control), 가 and 각 (Hangul LV and
// LVT), ☀ and ● (pictographs), ⑂ — so a character that joined with what comes before it (a mark, a vowel or final jamo)
// or with what follows it (a prepended sign, a leading jamo) would be cut otherwise by the segmenter.
const BESIDE = ['a', '\u00ad', '가', '각', '☀', '●', '⑂'];

test('ALONE: every character it names is one grapheme beside any of them, as the segmenter cuts it — checked for each one', () => {
  const alone = [];
  for (let code = 0; code <= 0xffff; code += 1) if (ALONE.test(String.fromCharCode(code))) alone.push(String.fromCharCode(code));
  assert.ok(alone.length > 13_000, `${alone.length} characters`);
  assert.ok(alone.every((c) => !isSurrogate(c.charCodeAt(0))), 'each a whole character');
  for (const p of BESIDE) {
    const s = p + alone.join(p) + p;
    const got = Array.from(graphemesOf(s));
    const want = whole(s);
    assert.equal(got.length, want.length, `beside ${JSON.stringify(p)}`);
    for (let i = 0; i < want.length; i += 1) if (got[i] !== want[i]) assert.fail(`beside ${JSON.stringify(p)}: ${JSON.stringify(want[i])} is one grapheme`);
  }
});

test('graphemesOf: a text of characters that stand alone never builds a segmenter; another builds one, once, when it is first read', async () => {
  const Real = Intl.Segmenter;
  let built = 0;
  Intl.Segmenter = class extends Real { constructor(...a) { super(...a); built += 1; } };
  try {
    const { graphemesOf: fresh } = await import('../../web/js/graphemes.js?counting');
    assert.equal(built, 0, 'importing builds none');
    assert.deepEqual(Array.from(fresh('refund-api · 결제 모듈 ⚑ ⑂settlement … 5시간 24% │ ◆3')), Array.from('refund-api · 결제 모듈 ⚑ ⑂settlement … 5시간 24% │ ◆3'));
    assert.deepEqual(Array.from(fresh('x'.repeat(5000))).length, 5000);
    assert.equal(built, 0, 'text that stands alone builds none');
    assert.deepEqual(Array.from(fresh('👍🏽 ok')), ['👍🏽', ' ', 'o', 'k']);
    assert.deepEqual(Array.from(fresh('ok 👍🏽')), ['o', 'k', ' ', '👍🏽']);
    assert.equal(built, 1, 'built once, for the first text that needed it');
  } finally { Intl.Segmenter = Real; }
});
