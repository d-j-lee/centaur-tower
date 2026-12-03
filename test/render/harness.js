// The render suite's terminal: the bytes a program wrote, replayed into xterm.js headless (the terminal of VS
// Code) with the width rules of the terminals the user works in, and read back as rows, history and cursor.
// Development dependencies only (`npm ci`): @xterm/headless 6.0.0, @xterm/addon-unicode11 0.9.0 (VS Code's
// widths) and @xterm/addon-unicode-graphemes 0.4.0 (grapheme clusters, as Windows Terminal ≥ 1.22 counts them).
//
// Models:
//   vscode       xterm.js with Unicode 11 widths: VS Code's terminal
//   wt           grapheme clusters (an emoji with VS16 takes two cells) and the cursor's row rewrapped on a
//                narrower window: the closest model of Windows Terminal ≥ 1.22 here
//   vscode-reflow  Unicode 11 widths with the cursor's row rewrapped: conhost and other terminals that do so
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless');
const { Unicode11Addon } = require('@xterm/addon-unicode11');
// The graphemes addon decodes its Unicode table with Buffer.from(base64) when it loads and reads it through
// `.buffer` without the byteOffset, so its widths depend on where Node's shared Buffer pool happened to be
// (measured: an emoji came out one cell or two by pool position alone). With the pool off while it loads, the
// table starts at offset 0 and reads right. oracle() below checks that it did.
const savedPool = Buffer.poolSize;
Buffer.poolSize = 0;
const { UnicodeGraphemesAddon } = require('@xterm/addon-unicode-graphemes');
Buffer.poolSize = savedPool;

export const MODELS = {
  vscode: { widths: '11', reflowCursorLine: false, wt: false },
  wt: { widths: 'graphemes', reflowCursorLine: true, wt: true },
  'vscode-reflow': { widths: '11', reflowCursorLine: true, wt: false },
};

/** A headless terminal of a model. */
export function makeTerm({ cols = 80, rows = 24, model = 'vscode', scrollback = 5000, convertEol = false } = {}) {
  const m = MODELS[model];
  const term = new Terminal({ cols, rows, scrollback, allowProposedApi: true, reflowCursorLine: m.reflowCursorLine, convertEol });
  if (m.widths === '11') { term.loadAddon(new Unicode11Addon()); term.unicode.activeVersion = '11'; }
  if (m.widths === 'graphemes') term.loadAddon(new UnicodeGraphemesAddon());
  return term;
}

/** How many cells the terminal of a model gives a text written at the start of a row. */
export async function widthIn(model, text) {
  const term = makeTerm({ cols: 200, rows: 3, model });
  await new Promise((resolve) => { term.write(text, resolve); });
  const w = term.buffer.active.cursorX + term.buffer.active.cursorY * 200;
  term.dispose();
  return w;
}

/**
 * A stream that looks like a TTY to the program and feeds every write, in order, to a headless terminal.
 * `resize()` changes both at once, in the order the writes came; `settled()` waits for the terminal to have
 * read everything. The terminal's own answers (cursor position, DECRPM) go to `onReply`. `convertEol` does
 * what a pty's ONLCR does for a program that ends lines with LF alone (watch does; screen.js writes CR LF).
 */
export class FakeTTY extends EventEmitter {
  constructor({ cols = 80, rows = 24, model = 'vscode', onReply = () => {}, convertEol = false } = {}) {
    super();
    this.isTTY = true;
    this.columns = cols;
    this.rows = rows;
    this.model = model;
    this.term = makeTerm({ cols, rows, model, convertEol });
    this.chunks = [];
    this.queue = Promise.resolve();
    this.term.onData((data) => onReply(data));
  }

  write(data, cb) {
    const s = String(data);
    this.chunks.push({ cols: this.columns, data: s });
    this.queue = this.queue.then(() => new Promise((resolve) => { this.term.write(s, resolve); })).then(() => { if (typeof cb === 'function') cb(); });
    return true;
  }

  resize(cols, rows = this.rows) {
    this.queue = this.queue.then(() => {
      this.term.resize(cols, rows);
      this.columns = cols;
      this.rows = rows;
      this.chunks.push({ cols, resize: true, data: '' });
      this.emit('resize');
    });
    return this.queue;
  }

  settled() { return this.queue; }
  dispose() { this.term.dispose(); }
}

/** Every row of the normal buffer (history and screen): text cut at the window's width, and whether it continues the row above. */
export function rowsOf(term) {
  const b = term.buffer.normal;
  const out = [];
  for (let i = 0; i < b.length; i += 1) {
    const line = b.getLine(i);
    // `full` keeps the spaces the text holds up to its last written cell; an empty cell left where a wide
    // character did not fit is not text (translateToString would make it a space).
    let full = '';
    let kept = 0;
    for (let x = 0; x < term.cols; x += 1) {
      const cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const chars = cell.getChars();
      full += chars || ' ';
      if (chars) kept = full.length;
    }
    out.push({ wrapped: line.isWrapped, text: line.translateToString(true, 0, term.cols), full: full.slice(0, kept) });
  }
  return out;
}

/** Logical lines (wrapped rows joined) of the normal buffer down to the last row written or the cursor, blank ones left out. */
export function linesOf(term) {
  const b = term.buffer.normal;
  const all = rowsOf(term);
  let last = b.baseY + b.cursorY;
  for (let i = all.length - 1; i > last; i -= 1) if (all[i].text) { last = i; break; }
  const rows = all.slice(0, last + 1);
  const out = [];
  rows.forEach((r, i) => {
    const t = rows[i + 1]?.wrapped ? r.full : r.text;
    if (r.wrapped && out.length) out[out.length - 1] += t; else out.push(t);
  });
  return out.map((l) => l.replace(/\s+$/, '')).filter((l) => l);
}

/** The rows of the screen being shown (the alternate one while it is on), right-trimmed. */
export function screenOf(term) {
  const b = term.buffer.active;
  const out = [];
  for (let y = 0; y < term.rows; y += 1) out.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? '');
  return out;
}

/**
 * Compares history with what was printed: every printed line once and in order (a line may have been cut
 * with "…" at the width it was printed at), nothing else. With `repeats`, runs of lines printed again by a
 * redraw (lines already printed, in their order) are allowed and counted. A footer row or any text never
 * printed is still stale. Returns what is wrong, or [] when nothing is; `counted.repeats` says how many lines
 * showed again.
 */
export function compareHistory(history, printed, { repeats = false, counted = {} } = {}) {
  const problems = [];
  const is = (h, p) => { const head = h.replace(/…$/, ''); return head.length > 0 && p.startsWith(head); };
  let j = 0;
  counted.repeats = 0;
  for (let i = 0; i < history.length; i += 1) {
    const h = history[i];
    if (j < printed.length && is(h, printed[j])) { j += 1; continue; }
    if (repeats) {
      // a redraw printed the tail of the stream again: a run of lines already printed, in their order
      const from = printed.slice(0, j).findIndex((p) => is(h, p));
      if (from !== -1) {
        let m = 1;
        while (from + m < j && i + m < history.length && is(history[i + m], printed[from + m])) m += 1;
        counted.repeats += m; i += m - 1;
        continue;
      }
    }
    problems.push(`stale or out of order: ${JSON.stringify(h)}`);
  }
  if (j < printed.length) problems.push(`lost ${printed.length - j} line(s), first ${JSON.stringify(printed[j])}`);
  return problems;
}

// ── watch: what an ideal terminal shows for a stream that redraws its last line with CR + EL ──────────────

/** What an infinitely wide terminal that never reflows shows: the committed lines and the line being drawn. */
export function idealOf(stream) {
  const lines = [];
  let cur = [];
  let pos = 0;
  const re = /\u001b\[([0-9;?]*)([A-Za-z])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\r|\n|\u0007|[^\u001b\r\n\u0007]/gsu;
  let m;
  while ((m = re.exec(stream))) {
    const t = m[0];
    if (m[2]) {
      if (m[2] === 'K' && m[1] === '2') cur = [];
      else if (m[2] === 'K' && (m[1] === '' || m[1] === '0')) cur = cur.slice(0, pos);
      continue;
    }
    if (t.startsWith('\u001b]')) continue;
    if (t === '\r') { pos = 0; continue; }
    if (t === '\n') { lines.push(cur.join('')); cur = []; pos = 0; continue; }
    if (t === '\u0007') continue;
    cur[pos] = t; pos += 1;
  }
  return [...lines, cur.join('')].map((l) => l.replace(/\s+$/, '')).filter((l) => l);
}

/** Rows that wrapped (a row continued by the next) in the normal buffer. */
export function wrapsOf(term) {
  return rowsOf(term).filter((r) => r.wrapped).length;
}
