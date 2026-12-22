// A one-row text editor for the cockpit's footer: a directive, a next prompt, a memo, a reason for a denial, a
// ticket typed with echo off. It is not Node's readline, which leaves stale rows when the text crosses a row
// boundary (measured with Hangul and wide characters at the edge): it never wraps. The text scrolls sideways
// so the caret stays in sight; line breaks are shown as ↵ on the same row.
//
// The caret moves by grapheme (Intl.Segmenter, a piece at a time: web/js/graphemes.js), so a Hangul syllable written as jamo, an emoji with VS16 and
// a family joined by ZWJ are each one step and one deletion. Enter and Ctrl+J insert a line break: nothing
// is ever sent from here. The review chord (Ctrl+S unless the keymap says otherwise) answers 'review' when
// there is text, and the keymap decides what review means; Esc answers 'close' and the draft stays.
//
// The text is a gap buffer of graphemes: those before the caret, and those after it with the nearest last. A key
// costs what it changes, not the length of the draft: graphemes are segmented again only around the place text
// went in or out, and a row is drawn from the graphemes it shows. A paste that arrives as typed keys (no bracketed
// paste, as from Node 20 on Windows) costs time in proportion to its length.
//
// The row is drawn in the steady alphabet (term.js steady()), as the screen draws every footer row, so the caret
// column is the one every terminal puts the cursor at. steady() itself shows a hidden character by its code point (a
// zero-width space is ⟨U+200B⟩); a grapheme it draws as nothing (a lone mark, a lone joiner or variation selector, a
// skin tone standing alone) shows its first code point as ⟨U+XXXX⟩ here, so every grapheme takes at least one cell.
import { cells, steady } from '../term.js';
import { graphemesOf } from '../../../web/js/graphemes.js';

const graphemes = (s) => Array.from(graphemesOf(s));
const isSpace = (x) => /^\s$/u.test(x) && x !== '\n';
const escaped = (x) => `⟨U+${x.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;
/** One grapheme as the row draws it. */
const drawn = (x) => steady(x) || escaped(x);
/** Cells the text keeps on the row however long the prompt is (fewer only in a narrower window). */
const TEXT_KEEPS = 8;

/**
 * @param {{prompt?:string|Array, text?:string, max?:number, echo?:boolean, history?:string[],
 *          review?:{name:string, ctrl?:boolean, meta?:boolean}}} [o]
 *   `history`: earlier texts of this kind, oldest first; the caller keeps one list per kind and adds to it.
 */
export function createEditor({ prompt = '', text = '', max = 4000, echo = true, history = [], review = { name: 's', ctrl: true } } = {}) {
  let left = [];        // the graphemes before the caret
  let right = [];       // the graphemes after the caret, the nearest last
  let size = 0;         // the text's length in UTF-16 units, as `max` and the tower count it
  let start = 0;        // the first grapheme shown
  let hist = null;      // index into history while walking it
  let draft = '';
  let full = false;

  const count = () => left.length + right.length;
  const at = (i) => (i < left.length ? left[i] : right[right.length - 1 - (i - left.length)]);
  const joined = () => left.join('') + right.slice().reverse().join('');
  /** Moves the caret to grapheme `to`, at the cost of the distance. */
  const moveTo = (to) => {
    while (left.length > to) right.push(left.pop());
    while (left.length < to && right.length) left.push(right.pop());
  };
  const lineStart = () => { let i = left.length; while (i > 0 && left[i - 1] !== '\n') i -= 1; return i; };
  const lineEnd = () => { let i = left.length; while (i < count() && at(i) !== '\n') i += 1; return i; };
  const wordLeft = () => { const c = left.length; let i = c; while (i > 0 && isSpace(at(i - 1))) i -= 1; while (i > 0 && !isSpace(at(i - 1)) && at(i - 1) !== '\n') i -= 1; return i === c && i > 0 ? i - 1 : i; };
  const wordRight = () => { const c = left.length; const n = count(); let i = c; while (i < n && isSpace(at(i))) i += 1; while (i < n && !isSpace(at(i)) && at(i) !== '\n') i += 1; return i === c && i < n ? i + 1 : i; };

  /**
   * Puts `add` in at the caret and segments again where graphemes can join or part: from the last grapheme
   * before the caret until a new boundary falls on an old one. Whether there is a boundary depends only on the
   * text before it and the character after it (UAX #29), so past that point nothing changed. The window doubles,
   * so a long run that does change (regional indicators pairing the other way) costs its own length. The caret
   * ends after the grapheme that holds the last character put in, as if the text up to there were segmented alone.
   */
  function rejoin(add) {
    const lead = (left.length ? left.pop() : '') + add;
    if (!lead) return;
    for (let take = 4; ; take *= 2) {
      const n = Math.min(take, right.length);
      const whole = n === right.length;
      let text = lead;
      const old = new Set([lead.length]);
      for (let k = 1; k <= n; k += 1) { text += right[right.length - k]; old.add(text.length); }
      const parts = graphemes(text);
      let end = 0;
      let sync = -1;
      for (let j = 0; j < parts.length; j += 1) {
        end += parts[j].length;
        if (end >= lead.length && old.has(end) && (whole || end < text.length)) { sync = j; break; }
      }
      if (sync < 0) continue;
      // the old graphemes after the caret that the new ones replace
      for (let e = lead.length; e < end;) e += right.pop().length;
      const after = [];
      let off = 0;
      for (let j = 0; j <= sync; j += 1) {
        if (off < lead.length) left.push(parts[j]); else after.push(parts[j]);
        off += parts[j].length;
      }
      for (let j = after.length - 1; j >= 0; j -= 1) right.push(after[j]);
      return;
    }
  }

  /** Takes out the graphemes from `from` to `to` (the caret lies between them) and lets their neighbours meet. */
  function remove(from, to) {
    if (to <= from) return;
    moveTo(to);
    for (let i = from; i < to; i += 1) size -= left.pop().length;
    rejoin('');
  }

  function insert(s) {
    const room = max - size;
    let length = 0;
    let cut = false;
    let add = '';
    for (const segment of graphemesOf(s)) {
      if (length + segment.length > room) { cut = true; break; }
      add += segment;
      length += segment.length;
    }
    if (!add) { full = cut || full; return; }
    rejoin(add);
    size += length;
    full = cut || size >= max;
  }

  function setText(t) {
    const s = String(t ?? '');
    left = graphemes(s);
    right = [];
    size = s.length;
    start = 0;
    full = size >= max;
  }
  setText(text);

  /** The prompt in the steady alphabet, cut to `budget` cells with … at its end when it is longer. */
  function promptRow(budget) {
    const all = (Array.isArray(prompt) ? prompt : [['dim', String(prompt ?? '')]])
      .map((p) => (Array.isArray(p) ? [p[0], steady(p[1])] : ['', steady(p)]));
    const total = all.reduce((w, p) => w + cells(p[1]), 0);
    if (total <= budget) return { pieces: all, width: total };
    const pieces = [];
    let width = 0;
    for (const [style, s] of all) {
      let kept = '';
      for (const ch of s) {
        if (width + cells(ch) > budget - 1) break;
        kept += ch;
        width += cells(ch);
      }
      if (kept) pieces.push([style, kept]);
      if (kept.length < s.length) break;
    }
    if (budget >= 1) { pieces.push(['dim', '…']); width += 1; }
    return { pieces, width };
  }

  const matches = (k, chord) => k.name === chord.name && !!k.ctrl === !!chord.ctrl && !!k.meta === !!chord.meta;

  return {
    /**
     * One key from the decoder. Returns 'review' (the review chord, with text), 'close' (Esc) or null.
     * @param {{name:string, text?:string, ctrl?:boolean, meta?:boolean, paste?:boolean}} k
     */
    key(k) {
      if (!k) return null;
      if (k.paste) { insert(k.text); return null; }
      if (matches(k, review)) return joined().trim() ? 'review' : null;
      if (k.name === 'escape' && !k.meta) return 'close';
      full = size >= max;
      if (k.name === 'return' || (k.name === 'j' && k.ctrl)) { insert('\n'); return null; }
      const caret = left.length;
      if (k.ctrl || k.meta) {
        switch (k.name) {
          case 'a': moveTo(lineStart()); break;
          case 'e': moveTo(lineEnd()); break;
          case 'u': remove(lineStart(), caret); break;
          case 'k': remove(caret, lineEnd()); break;
          case 'w': case 'backspace': remove(wordLeft(), caret); break;
          case 'left': case 'b': moveTo(wordLeft()); break;
          case 'right': case 'f': moveTo(wordRight()); break;
          case 'd': remove(caret, Math.min(count(), caret + 1)); break;
          case 'home': moveTo(0); break;
          case 'end': moveTo(count()); break;
          default: break;
        }
        return null;
      }
      switch (k.name) {
        case 'left': moveTo(Math.max(0, caret - 1)); return null;
        case 'right': moveTo(caret + 1); return null;
        case 'home': moveTo(lineStart()); return null;
        case 'end': moveTo(lineEnd()); return null;
        case 'backspace': remove(Math.max(0, caret - 1), caret); return null;
        case 'delete': remove(caret, Math.min(count(), caret + 1)); return null;
        case 'up':
          if (!history.length) return null;
          if (hist === null) { draft = joined(); hist = history.length - 1; } else hist = Math.max(0, hist - 1);
          setText(history[hist]);
          return null;
        case 'down':
          if (hist === null) return null;
          hist += 1;
          if (hist >= history.length) { hist = null; setText(draft); } else setText(history[hist]);
          return null;
        case 'tab': return null;
        default:
          if (k.text && !k.escape) insert(k.text);
          return null;
      }
    },
    text: joined,
    set(t) { setText(t); hist = null; },
    /**
     * The row at `cols` columns: `pieces` for paint(), in the steady alphabet, and the caret's column. Never wider
     * than cols − 1: a prompt that would leave the text fewer than 8 cells is cut, with … at its end. The work is
     * the row's width plus how far the caret moved since the last row, whatever the length of the draft.
     * @returns {{pieces:Array, caret:number, full:boolean}}
     */
    render(cols) {
      const width = Math.max(0, Math.floor(cols) - 1);
      const head = promptRow(width - Math.min(width, TEXT_KEEPS));
      const room = width - head.width;
      const n = count();
      const caret = left.length;
      const mark = room >= 3 ? 1 : 0;      // a ‹ or › cell where text is hidden, when the row has room for one
      // How each grapheme is shown: a line break as ↵, a hidden text as •, anything else as drawn().
      const shown = (i) => { const x = at(i); return x === '\n' ? ['dim', '↵'] : !echo ? ['', '•'] : ['', drawn(x)]; };
      const widthOf = (i) => cells(shown(i)[1]);
      // Scroll: keep the caret in sight, with a marker on each side where text is hidden. `first` is the
      // leftmost first grapheme that still shows the caret; every grapheme takes a cell, so the walk is short.
      if (start > caret) start = caret;
      const after = caret < n ? mark : 0;
      let first = caret;
      for (let w = 0; first > 0; first -= 1) {
        w += widthOf(first - 1);
        if ((first - 1 > 0 ? mark : 0) + w > room - after) break;
      }
      if (start < first) start = first;
      // Scroll back when everything from an earlier grapheme to the end fits (text was deleted at the end).
      let tail = 0;
      for (let i = start; i < n && tail <= room; i += 1) tail += widthOf(i);
      while (start > first && tail + widthOf(start - 1) + mark <= room) { start -= 1; tail += widthOf(start); }
      const pieces = [...head.pieces];
      let used = 0;
      if (start > 0 && mark) { pieces.push(['dim', '‹']); used += 1; }
      let caretCol = null;
      let i = start;
      for (; i < n; i += 1) {
        if (i === caret) caretCol = used;
        const p = shown(i);
        const w = cells(p[1]);
        if (used + w > (i < n - 1 ? room - mark : room)) break;
        pieces.push(p);
        used += w;
      }
      if (caretCol === null) caretCol = used;
      if (i < n && mark) pieces.push(['dim', '›']);
      return { pieces, caret: Math.min(head.width + caretCol, width), full };
    },
  };
}
