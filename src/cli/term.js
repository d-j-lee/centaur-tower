// Text for a terminal. What a transcript holds is untrusted, and a terminal runs the escape sequences in
// what it prints: a colour, a cursor move that draws over the lines above, a window title, a write to the
// clipboard. So no control character from it reaches the terminal as itself: each is shown by its code
// point, ⟨U+001B⟩. So are the characters that change the order in which the text around them is drawn,
// those that end a paragraph, and the invisible characters ordinary text has no use for — a zero-width
// space, a word joiner, a BOM —, as the web interface shows them (D26), and the tag characters, which the
// terminals draw as nothing: words spelled in them would reach the screen unseen. The set is the web
// interface's (web/js/format.js HIDDEN), and the rest of C0 and C1, which only a terminal runs.
//
// The tag rule (web/js/format.js keeps it word for word):
// The tag characters (U+E0000–E007F) are drawn as nothing, so each is shown by its code point, except in the three
// subdivision flags Unicode recommends for general use (RGI), England's, Scotland's and Wales's, which are drawn as
// they are: U+1F3F4, then the tags that spell "gbeng", "gbsct" or "gbwls", then U+E007F. Every other tag character is
// shown by its code point, wherever it stands and whatever it spells: a lone one, any other run after U+1F3F4 (another
// subdivision, capitals, a run cut short or made longer, words cut into flag-sized pieces), a run without U+E007F, a
// run not right after U+1F3F4, and one after U+E007F. So no unseen letter reaches the screen but the three flags' own.

// Built from code points: these characters cannot stand in the source as themselves, and an editor or a
// tool may turn an escape for them into the character on the way.
const cp = (...codes) => String.fromCodePoint(...codes);
const span = (from, to) => `${cp(from)}-${cp(to)}`;
// C0 except the tab, DEL and C1; the direction controls; the line and paragraph separators; the zero-width space, the
// word joiner and the BOM; the tag characters.
const CONTROL_CLASS = `${span(0x00, 0x08)}${span(0x0a, 0x1f)}${span(0x7f, 0x9f)}${cp(0x061c, 0x200e, 0x200f)}${span(0x202a, 0x202e)}${span(0x2066, 0x2069)}${cp(0x2028, 0x2029)}${cp(0x200b, 0x2060, 0xfeff)}${span(0xe0000, 0xe007f)}`;
const IS_CONTROL = new RegExp(`^[${CONTROL_CLASS}]$`, 'u');
const codePoint = (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;
// The three flags of the tag rule above: U+1F3F4, and the tags that follow it in one of them.
const FLAG = 0x1f3f4;
const tagsOf = (letters) => [...letters].map((ch) => cp(0xe0000 + ch.codePointAt(0))).join('');
const FLAG_TAGS = `(?:${['gbeng', 'gbsct', 'gbwls'].map(tagsOf).join('|')})${cp(0xe007f)}`;
const FLAG_SEQ = new RegExp(`${cp(FLAG)}${FLAG_TAGS}`, 'gu');
const FLAG_TAIL = new RegExp(FLAG_TAGS, 'uy');
// One of the three flags (group 1), kept as it is, or a control character.
const CONTROL = new RegExp(`(${cp(FLAG)}${FLAG_TAGS})|[${CONTROL_CLASS}]`, 'gu');
/** The tags of one of the three flags of the tag rule whose U+1F3F4 ends at `at`, or ''. */
function flagTail(text, at) {
  FLAG_TAIL.lastIndex = at;
  return FLAG_TAIL.exec(text)?.[0] ?? '';
}

/**
 * Text that is safe to print: a tab becomes a space, every other control character its code point; the three flags of
 * the tag rule stay as they are.
 */
export function safe(text) {
  return String(text ?? '').replace(/\t/g, ' ').replace(CONTROL, (c, flag) => flag ?? codePoint(c));
}

/**
 * The mark Claude Code's status line shows a hidden character by (statusline.js): one cell, which every terminal draws
 * alike (it is in the steady alphabet, steady()). U+2370, a box with a question mark in it: a character is here that the
 * line does not show as itself.
 */
export const HIDDEN_MARK = '\u2370';

/**
 * Text safe to print where a row has no cells to spare, Claude Code's status line, whose width the session's name
 * shares with its context and cost: as safe(), but each control character is one HIDDEN_MARK, never its code point —
 * ten cells for a tag character would push the line's other pieces out. A tab becomes a space; the three flags of the
 * tag rule stay as they are. The page and the cockpit name every one by its code point (D26).
 */
export function safeCell(text) {
  return String(text ?? '').replace(/\t/g, ' ').replace(CONTROL, (c, flag) => flag ?? HIDDEN_MARK);
}

/** One character made safe: the unit safe() works in, for code that walks a text. */
const safeChar = (ch) => (ch === '\t' ? ' ' : IS_CONTROL.test(ch) ? codePoint(ch) : ch);

// Terminal cells. East Asian wide and full-width characters (Hangul, Han, kana, full-width forms, most
// emoji) take two; combining marks and zero-width characters take none. Close enough to wcwidth for
// clipping a line: a line that comes out a cell short is not a problem, one that wraps would be. Where the
// terminals we measured disagree (Windows Terminal ≥ 1.22 counts grapheme clusters, VS Code counts code
// points by Unicode 11), the count is the larger one, so a cut line wraps in neither. The symbols of the
// emoji blocks that are drawn as text unless a VS16 follows (🖥 🗂 🌡) take one cell in both, and count one.
const WIDE = new RegExp(`[${[[0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3041, 0x3247], [0x3250, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe52], [0xfe54, 0xfe66], [0xfe68, 0xfe6b], [0xff00, 0xff60], [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe4], [0x16ff0, 0x16ff1], [0x17000, 0x18cff], [0x18d00, 0x18d7f], [0x1b000, 0x1b2ff], [0x1f200, 0x1f202], [0x1f210, 0x1f23b], [0x1f240, 0x1f248], [0x1f250, 0x1f251], [0x1f260, 0x1f265],
  [0x1f300, 0x1f320], [0x1f32d, 0x1f335], [0x1f337, 0x1f37c], [0x1f37e, 0x1f393], [0x1f3a0, 0x1f3ca], [0x1f3cf, 0x1f3d3], [0x1f3e0, 0x1f3f0], [0x1f3f4, 0x1f3f4],
  [0x1f3f8, 0x1f43e], [0x1f440, 0x1f440], [0x1f442, 0x1f4fc], [0x1f4ff, 0x1f53d], [0x1f54b, 0x1f54e], [0x1f550, 0x1f567], [0x1f57a, 0x1f57a], [0x1f595, 0x1f596],
  [0x1f5a4, 0x1f5a4], [0x1f5fb, 0x1f64f], [0x1f90c, 0x1f9ff], [0x20000, 0x3fffd]].map(([a, b]) => span(a, b)).join('')}]|\\p{Emoji_Presentation}`, 'u');
// Zero width: marks, the joiners and the BOM. Not the zero-width space: Windows Terminal draws it in a cell of
// its own (measured in its grapheme model), so it counts one. Nor U+16FE4, a mark the terminals draw in a cell.
const ZERO = new RegExp(`[\\p{Mn}\\p{Me}${span(0x200c, 0x200d)}${cp(0xfeff)}]`, 'u');
const WIDE_MARK = 0x16fe4;
const VS16 = 0xfe0f;
// Conjoining Hangul jamo: a leading consonant (L), a vowel (V), a trailing consonant (T), basic and extended blocks.
const isL = (c) => (c >= 0x1100 && c <= 0x115f) || (c >= 0xa960 && c <= 0xa97c);
const isV = (c) => (c >= 0x1160 && c <= 0x11a7) || (c >= 0xd7b0 && c <= 0xd7c6);
const isT = (c) => (c >= 0x11a8 && c <= 0x11ff) || (c >= 0xd7cb && c <= 0xd7fb);
const isSyllable = (c) => c >= 0xac00 && c <= 0xd7a3;

/**
 * Widths character by character, with the little a terminal remembers of the character before: a VS16 turns
 * a one-cell base into a two-cell emoji; a vowel or a final consonant after a leading consonant (Hangul
 * written as jamo, NFD) is drawn in the syllable's two cells. Marks leave the base as it was.
 * @returns {(code:number, ch:string) => number}
 */
function widths() {
  let prev = -1;        // the code point of the last character that was not a mark
  let prevWidth = 0;    // the cells it takes so far
  return (code, ch) => {
    if (code === VS16) {
      const w = prevWidth === 1 ? 1 : 0;
      if (w) prevWidth = 2;
      return w;
    }
    if (ZERO.test(ch) && code !== WIDE_MARK) return 0;
    const joined = (isV(code) && (isL(prev) || isV(prev))) || (isT(code) && (isV(prev) || isT(prev) || isSyllable(prev)));
    const w = joined ? 0 : WIDE.test(ch) ? 2 : 1;
    prev = code; prevWidth = w;
    return w;
  };
}

/** How many cells the text takes. */
export function cells(text) {
  const step = widths();
  let n = 0;
  for (const ch of String(text ?? '')) n += step(ch.codePointAt(0), ch);
  return n;
}

/**
 * Walks a text by the units a terminal draws together — a character and the zero-width characters that
 * follow it, or one of the three flags of the tag rule whole, counted as cells() counts it — and calls
 * `take(unit, width)` until it returns false. `map` shows a character as something else (a control character by
 * its code point), which then stands alone. It reads at most `budget` code points and the tags of a flag it
 * reaches, so a huge text costs what its visible start costs. Returns true when the whole text was walked.
 */
function walk(text, take, { map = (ch) => ch, budget = Infinity } = {}) {
  let step = widths();
  let unit = '';
  let unitWidth = 0;
  let seen = 0;
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    i += ch.length;
    seen += 1;
    if (seen > budget) { if (unit) take(unit, unitWidth); return false; }
    const tail = ch.codePointAt(0) === FLAG ? flagTail(text, i) : '';
    if (tail) {
      if (unit && !take(unit, unitWidth)) return false;
      unit = ch + tail;
      unitWidth = 0;
      for (const c of unit) unitWidth += step(c.codePointAt(0), c);
      i += tail.length;
      continue;
    }
    const shown = map(ch);
    if (shown !== ch) {
      if (unit && !take(unit, unitWidth)) return false;
      unit = shown; unitWidth = cells(shown);
      step = widths();      // a mark after a control character's code point does not join it
      continue;
    }
    const code = ch.codePointAt(0);
    const w = step(code, ch);
    const joins = unit !== '' && (w === 0 || code === VS16);
    if (joins) { unit += ch; unitWidth += w; continue; }
    if (unit && !take(unit, unitWidth)) return false;
    unit = ch; unitWidth = w;
  }
  if (unit && !take(unit, unitWidth)) return false;
  return true;
}

/** How many code points a cut may read for `max` cells: room for marks, jamo and joined emoji, and no more. */
const budgetFor = (max) => (Number.isFinite(max) ? max * 4 + 64 : Infinity);

/**
 * Cuts a text to `max` cells: the whole text when it fits, else the longest start that leaves a cell for
 * "…", and the "…". Stops reading once `max` cells are filled. `more`: the text goes on past `s`.
 * @returns {{text:string, width:number, whole:boolean}}
 */
function cut(s, max, map, more = false) {
  let text = '';
  let width = 0;
  let before = null;    // the text and width that still leave a cell for "…"
  const whole = walk(s, (unit, w) => {
    if (width + w > max) return false;
    if (before === null && width + w > max - 1) before = { text, width };
    text += unit; width += w;
    return true;
  }, { map, budget: budgetFor(max) }) && !more;
  if (whole) return { text, width, whole };
  const keep = before ?? { text, width };
  return { text: `${keep.text}…`, width: keep.width + 1, whole };
}

/** The text cut to `max` cells, with "…" where it was cut. It stops reading once `max` cells are filled. */
export function fit(text, max) {
  if (!(max > 0)) return '';
  return cut(String(text ?? ''), max).text;
}

/**
 * Where a terminal that wraps text at `cols` puts the cell `at` of a row holding `text` (no escape sequences):
 * `{ rows, row, x }` — how many rows the text then takes, and the row and column of that cell. A wide
 * character that does not fit at the end of a row moves whole to the next, as terminals draw it; a cell past
 * the end of the text counts on from it. This is how screen.js knows what a narrower window did to its rows.
 */
export function wrapAt(text, cols, at = 0) {
  let row = 0;
  let x = 0;
  let cell = 0;
  let found = null;
  walk(String(text ?? ''), (unit, w) => {
    if (x + w > cols && x > 0) { row += 1; x = 0; }
    if (found === null && cell + w > at) found = { row, x };
    x += w; cell += w;
    return true;
  });
  const rows = row + 1;
  if (found === null) {
    // past the text: as far on as the cell is, wrapping where the row is full
    let fx = x + (at - cell);
    let frow = row;
    while (fx >= cols) { fx -= cols; frow += 1; }
    found = { row: frow, x: fx };
  }
  return { rows, ...found };
}

// The steady alphabet: characters that every terminal we model draws in exactly the cells cells() counts, alone
// or next to any other of them. It leaves out what the terminals count differently — a VS16 emoji (VS Code 1
// cell, Windows Terminal 2), a flag, a ZWJ family or a skin tone (one 2-cell cluster in Windows Terminal, 2 to 6
// cells in VS Code), the emoji newer than VS Code's Unicode 11 table — and what joins its neighbour into one
// cluster (marks, joiners, selectors, modifiers, conjoining jamo, regional indicators). Generated from xterm.js
// headless with both terminals' width rules over every code point of the blocks below;
// test/render/steady.test.js checks every one of them again.
const STEADY = new RegExp(`^[${[
  [0x20, 0x7e], [0xa0, 0xac], [0xae, 0x2ff], [0x370, 0x377], [0x37a, 0x37f], [0x384, 0x38a], [0x38c, 0x38c], [0x38e, 0x3a1], [0x3a3, 0x482],
  [0x48a, 0x52f], [0x1e00, 0x1eff], [0x2010, 0x2027], [0x2030, 0x205e], [0x2070, 0x2071], [0x2074, 0x208e], [0x2090, 0x209c], [0x20a0, 0x20c1],
  [0x2100, 0x218b], [0x2190, 0x2429], [0x2440, 0x244a], [0x2460, 0x2b73], [0x2b76, 0x2bff], [0x2e00, 0x2e5d], [0x2e80, 0x2e99], [0x2e9b, 0x2ef3],
  [0x2f00, 0x2fd5], [0x2ff0, 0x2ffb], [0x3000, 0x3029], [0x3030, 0x303f], [0x3041, 0x3096], [0x309b, 0x30ff], [0x3105, 0x312f], [0x3131, 0x3163],
  [0x3165, 0x318e], [0x3190, 0x31ba], [0x31c0, 0x31e3], [0x31f0, 0x321e], [0x3220, 0xa48c], [0xa490, 0xa4c6], [0xac00, 0xd7a3], [0xf900, 0xfa6d],
  [0xfa70, 0xfad9], [0xfe10, 0xfe19], [0xfe30, 0xfe52], [0xfe54, 0xfe66], [0xfe68, 0xfe6b], [0xff01, 0xff9d], [0xffa0, 0xffbe], [0xffc2, 0xffc7],
  [0xffca, 0xffcf], [0xffd2, 0xffd7], [0xffda, 0xffdc], [0xffe0, 0xffe6], [0xffe8, 0xffee], [0x1f100, 0x1f1ad], [0x1f200, 0x1f202], [0x1f210, 0x1f23b],
  [0x1f240, 0x1f248], [0x1f250, 0x1f251], [0x1f260, 0x1f265], [0x1f300, 0x1f3fa], [0x1f400, 0x1f6d5], [0x1f6e0, 0x1f6ec], [0x1f6f0, 0x1f6fa],
  [0x1f7e0, 0x1f7eb], [0x1f900, 0x1f90b], [0x1f90d, 0x1f93a], [0x1f93c, 0x1f945], [0x1f947, 0x1f971], [0x1f973, 0x1f976], [0x1f97a, 0x1f9a2],
  [0x1f9a5, 0x1f9aa], [0x1f9ae, 0x1f9ca], [0x1f9cd, 0x1fa57], [0x1fa60, 0x1fa6d], [0x1fa70, 0x1fa73], [0x1fa78, 0x1fa7a], [0x1fa80, 0x1fa82],
  [0x1fa90, 0x1fa95], [0x20000, 0x2a6df], [0x2a700, 0x2b81d], [0x2b820, 0x2cead], [0x2ceb0, 0x2ebe0], [0x2ebf0, 0x2ee5d], [0x2f800, 0x2fa1d],
  [0x30000, 0x3134a], [0x31350, 0x33479]
].map(([a, b]) => span(a, b)).join('')}]$`, 'u');
// Not drawn in steady text: they only change how the character before them is drawn. Not the zero-width space, the
// word joiner and the BOM, which are drawn as nothing, nor the tag characters: each is shown by code point, as safe()
// shows it, but the tags in the three flags of the tag rule, which steady() draws as U+1F3F4 alone.
const SILENT = new RegExp(`[\\p{M}${span(0x200c, 0x200d)}${span(0x1f3fb, 0x1f3ff)}]`, 'u');
const RI_A = 0x1f1e6;

/**
 * Text drawn only in the steady alphabet, so that where every character lands, and how a narrower window rewraps
 * it, is known in every terminal: what screen.js draws under the stream and climbs back over. Composed first
 * (NFC: NFD Hangul and accented letters become one character); a tab becomes a space; a flag's letters stand
 * for it (🇰🇷 → KR); marks, joiners, selectors and skin tones are left out (⚠️ → ⚠, 👨‍👩‍👧 → 👨👩👧); every other
 * character is shown by its code point, as safe() shows a control character — a zero-width space, a word joiner, a BOM
 * and a tag character too, the last except in the three flags of the tag rule: their tags join U+1F3F4 into one
 * cluster, which steady text leaves out, so each is drawn as U+1F3F4 alone (England's: 🏴 and its tags → 🏴).
 * steady(steady(t)) === steady(t).
 */
export function steady(text) {
  let out = '';
  for (const ch of String(text ?? '').normalize('NFC').replace(FLAG_SEQ, cp(FLAG))) {
    if (STEADY.test(ch)) { out += ch; continue; }
    const code = ch.codePointAt(0);
    if (code === 0x09) out += ' ';
    else if (code >= RI_A && code <= RI_A + 25) out += String.fromCharCode(0x41 + code - RI_A);
    else if (!SILENT.test(ch)) out += codePoint(ch);
  }
  return out;
}

/** The first `n` code points of a text, and whether more follow: what may be read of a text without walking it all. */
function head(s, n) {
  if (!Number.isFinite(n) || s.length <= n) return { text: s, more: false };
  let i = 0;
  for (let k = 0; k < n && i < s.length; k += 1) i += s.codePointAt(i) > 0xffff ? 2 : 1;
  return { text: s.slice(0, i), more: i < s.length };
}

/**
 * Text with every control character taken out, not shown: for a window title, which shows no marks. The three flags of
 * the tag rule stay as they are.
 */
export function strip(text) {
  return String(text ?? '').replace(CONTROL, (c, flag) => flag ?? '').replace(/\t/g, ' ');
}

const SGR = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36 };
const ESC = '\u001b';
const ST = `${ESC}\\`;
// What may stand in a link target as it is; every other byte of its UTF-8 is percent-encoded.
const URL_KEEP = /^[A-Za-z0-9/._~:?#=&%-]$/;

/** A link target as OSC 8 may carry it: no byte outside [A-Za-z0-9/._~:?#=&%-] left as itself. */
function encodeTarget(url) {
  let out = '';
  for (const ch of String(url ?? '')) {
    if (URL_KEEP.test(ch)) { out += ch; continue; }
    for (const byte of Buffer.from(ch, 'utf8')) out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}
const wrapLink = (shown, url) => `${ESC}]8;;${encodeTarget(url)}${ST}${shown}${ESC}]8;;${ST}`;

const LINKS = new WeakSet();
/**
 * A piece, `[style, text, url]`, that opens `url` where the terminal knows links. paint() draws it as an OSC 8
 * link when its `links` option is on and as its text otherwise; it makes the text safe and percent-encodes the
 * target, so neither can end the sequence or start another. The piece can sit among a line's pieces or stand for
 * a whole line: print([link(…)]) is a line of one link, not three pieces of text.
 * @returns {[string, string, string]}
 */
export function link(text, url, style = '') {
  const piece = [String(style ?? ''), String(text ?? ''), String(url ?? '')];
  LINKS.add(piece);
  return piece;
}

const ASIDES = new WeakMap();                    // piece → the words of it that are whole or not there ('' for none)
/**
 * A piece, `[style, text]`, whose parentheses say what the words before them do not: paint() and the cockpit's clip()
 * never cut it inside them, for "끝남(오류 기록 없음)" cut there reads as "(오류 기록…", its opposite. Where the cut would
 * fall inside, the line ends before the opening one. Nor inside a count that " · " joins to the one before it, for
 * "도구 3 · 실행되지 않음 1" cut there reads as "도구 3 · 실행되…": the line ends after the count before it. Nor inside
 * `keep`, words of `text` that stand in no parentheses and say something else when cut ("실행되지 않음", "ended with an
 * error"). For the interface's own words, whose parentheses hold no others.
 * @returns {[string, string]}
 */
export function aside(style, text, keep = '') {
  const piece = [String(style ?? ''), String(text ?? '')];
  ASIDES.set(piece, String(keep ?? ''));
  return piece;
}
/**
 * A piece whole or not there: words that end in what they rest on ("작업 중 (추정)"), which cut before that would say a
 * guess as a fact.
 */
export const whole = (style, text) => aside(style, text, text);
/**
 * What a piece says where only `cutText` of it fits, "…" at its end: one made by aside() ends before the parenthesis, the
 * count or the words to keep that the cut fell in, any other as it is. For whoever cuts pieces: paint(), and the cockpit's clip().
 */
export function cutPiece(piece, cutText) {
  const keep = ASIDES.get(piece);
  if (keep === undefined) return cutText;
  const text = piece[1];
  const at = keep ? text.indexOf(keep) : -1;
  const left = cutText.length - 1;                 // without its "…"
  if (at >= 0 && left >= at && left < at + keep.length) return `${text.slice(0, at).trimEnd()}…`;
  return cutText.replace(/\s*(?:\([^()]*|·[^()·]*)…$/u, '…');
}

/** A line's pieces: a line is a string, an array of pieces, or one piece made by link(). */
export function piecesOf(line) {
  return LINKS.has(line) ? [line] : Array.isArray(line) ? line : [line];
}

/**
 * One line from its pieces, each `[style, text]`, `[style, text, url]` (a link) or plain text. Every piece is
 * made safe, the line is cut to `cols` cells, the styles ("bold yellow") become colour codes when `color` is
 * on, and a piece with a target becomes a link when `links` is on. A piece made by aside() is not cut inside its
 * parentheses or its counts. With `steady` every piece is drawn in the steady alphabet (steady()). It reads no more of the pieces than fits.
 * @param {(string|[string, string]|[string, string, string])[]} pieces
 * @param {{color?:boolean, cols?:number, links?:boolean, steady?:boolean}} [opts]
 */
export function paint(pieces, { color = false, cols = Infinity, links = false, steady: even = false } = {}) {
  let room = cols;
  let out = '';
  for (const piece of piecesOf(pieces)) {
    if (room <= 0) break;
    const [style, raw, url] = Array.isArray(piece) ? piece : ['', piece];
    const s = String(raw ?? '');
    if (!s) continue;
    let c;
    if (even) { const h = head(s, budgetFor(room)); c = cut(steady(h.text), room, undefined, h.more); } else c = cut(s, room, safeChar);
    room = c.whole ? room - c.width : 0;
    if (!c.text) continue;
    const said = c.whole ? c.text : cutPiece(piece, c.text);
    const text = links && url ? wrapLink(said, url) : said;
    const codes = String(style ?? '').split(/\s+/).map((name) => SGR[name]).filter(Boolean);
    out += color && codes.length ? `${ESC}[${codes.join(';')}m${text}${ESC}[0m` : text;
  }
  return out;
}
