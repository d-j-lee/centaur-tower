import test from 'node:test';
import assert from 'node:assert/strict';
import { graphemesOf } from '../../web/js/graphemes.js';
import { growth } from '../helpers.js';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const whole = (s) => Array.from(segmenter.segment(s), (x) => x.segment);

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
