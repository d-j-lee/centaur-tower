// Graphemes: what is drawn, measured and edited as one character, for a text of any length (D51).

/** The segmenter, built when a text first needs one: it takes 10–18 ms to build (D_NEW_statusline). Null without Intl.Segmenter. */
let built;
const segmenter = () => {
  if (built === undefined) built = typeof Intl === 'object' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  return built;
};

/**
 * A text of characters that stand alone: each one grapheme whatever stands before or after it (UAX #29: no Extend,
 * SpacingMark, Prepend, ZWJ, regional indicator, Hangul jamo, CR or LF). Printable ASCII, Latin-1, general punctuation,
 * the symbols from U+2100 to U+27BF (⑂, ⚑, ●, ☀, arrows and boxes) and Hangul syllables. Every one of them is checked
 * against the segmenter in test/unit/graphemes.test.js.
 */
export const ALONE = /^[\x20-\x7e\xa0-\xff\u2010-\u2027\u2030-\u205e\u2100-\u27bf\uac00-\ud7a3]*$/;

/** About how many UTF-16 units go to the segmenter at once. */
export const PIECE = 256;

const isHigh = (code) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code) => code >= 0xdc00 && code <= 0xdfff;

/**
 * The graphemes of `text`, in order, handed to the segmenter a piece at a time. Node 20's Intl.Segmenter costs the
 * square of the text it is handed (80,000 characters take 13 s; Node 22 takes 20 ms), so a piece costs at most about
 * PIECE² and the whole text its length.
 *
 * Whether there is a boundary depends only on the text before it and the one character after it (UAX #29), and the
 * text after a boundary segments as it does in the whole text, so a piece that starts on a boundary has the whole
 * text's boundaries everywhere but at its end. A piece is never cut between the two halves of a surrogate pair; its
 * last grapheme may run on past the cut, so it starts the next piece. A single grapheme longer than a piece doubles
 * the piece until another boundary is in it. Lazy: a reader that stops early pays for what it read (and for one scan
 * of the text, which tells a text of characters that stand alone, ALONE, from others: that text is cut into its
 * characters and no segmenter is built for it). Without Intl.Segmenter, each code point is one.
 * @param {*} text read as a string; null and undefined are the empty text
 * @param {number} [piece]
 * @returns {Generator<string>}
 */
export function* graphemesOf(text, piece = PIECE) {
  const s = text == null ? '' : String(text);
  const SEGMENTER = ALONE.test(s) ? null : segmenter();
  if (!SEGMENTER) {
    for (const ch of s) yield ch;
    return;
  }
  let from = 0;
  let take = Math.max(1, piece);
  while (from < s.length) {
    let to = Math.min(s.length, from + take);
    if (to < s.length && isHigh(s.charCodeAt(to - 1)) && isLow(s.charCodeAt(to))) to = to - 1 > from ? to - 1 : to + 1;
    if (to >= s.length) {
      for (const x of SEGMENTER.segment(from ? s.slice(from) : s)) yield x.segment;
      return;
    }
    const parts = Array.from(SEGMENTER.segment(s.slice(from, to)), (x) => x.segment);
    if (parts.length < 2) { take *= 2; continue; }
    const last = parts.pop();
    for (const g of parts) yield g;
    from = to - last.length;
    take = Math.max(1, piece);
  }
}
