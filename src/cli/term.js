// Text for a terminal. What a transcript holds is untrusted, and a terminal runs the escape sequences in
// what it prints: a colour, a cursor move that draws over the lines above, a window title, a write to the
// clipboard. So no control character from it reaches the terminal as itself: each is shown by its code
// point, ⟨U+001B⟩. So are the characters that change the order in which the text around them is drawn
// and those that end a paragraph, as the web interface shows them (D26).

// Built from code points: these characters cannot stand in the source as themselves, and an editor or a
// tool may turn an escape for them into the character on the way.
const cp = (...codes) => String.fromCodePoint(...codes);
const span = (from, to) => `${cp(from)}-${cp(to)}`;
// C0 except the tab, DEL and C1; the direction controls; the line and paragraph separators.
const CONTROL = new RegExp(`[${span(0x00, 0x08)}${span(0x0a, 0x1f)}${span(0x7f, 0x9f)}${cp(0x061c, 0x200e, 0x200f)}${span(0x202a, 0x202e)}${span(0x2066, 0x2069)}${cp(0x2028, 0x2029)}]`, 'g');
const codePoint = (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;

/** Text that is safe to print: a tab becomes a space, every other control character its code point. */
export function safe(text) {
  return String(text ?? '').replace(/\t/g, ' ').replace(CONTROL, codePoint);
}

// Terminal cells. East Asian wide and full-width characters (Hangul, Han, kana, full-width forms, most
// emoji) take two; combining marks and zero-width characters take none. Close enough to wcwidth for
// clipping a line: a line that comes out a cell short is not a problem, one that wraps would be.
const WIDE = new RegExp(`[${[[0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd]].map(([a, b]) => span(a, b)).join('')}]|\\p{Emoji_Presentation}`, 'u');
const ZERO = new RegExp(`[\\p{Mn}\\p{Me}${span(0x200b, 0x200d)}${cp(0xfeff)}]`, 'u');
const widthOf = (ch) => (ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1);

/** How many cells the text takes. */
export function cells(text) {
  let n = 0;
  for (const ch of String(text)) n += widthOf(ch);
  return n;
}

/** The text cut to `max` cells, with "…" where it was cut. */
export function fit(text, max) {
  const s = String(text);
  if (cells(s) <= max) return s;
  let out = '';
  let n = 0;
  for (const ch of s) {
    const w = widthOf(ch);
    if (n + w > max - 1) break;
    out += ch; n += w;
  }
  return `${out}…`;
}

const SGR = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36 };

/**
 * One line from its pieces, each `[style, text]` or plain text. Every piece is made safe, the line is cut to
 * `cols` cells, and the styles ("bold yellow") become colour codes when `color` is on.
 * @param {(string|[string, string])[]} pieces
 * @param {{color?:boolean, cols?:number}} [opts]
 */
export function paint(pieces, { color = false, cols = Infinity } = {}) {
  let room = cols;
  let out = '';
  for (const piece of pieces) {
    if (room <= 0) break;
    const [style, raw] = Array.isArray(piece) ? piece : ['', piece];
    let text = safe(raw);
    if (!text) continue;
    const w = cells(text);
    if (w > room) { text = fit(text, room); room = 0; } else room -= w;
    const codes = String(style).split(/\s+/).map((s) => SGR[s]).filter(Boolean);
    out += color && codes.length ? `\u001b[${codes.join(';')}m${text}\u001b[0m` : text;
  }
  return out;
}
