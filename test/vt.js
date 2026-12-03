// A small terminal for tests: it reads what a program wrote and keeps the screen a terminal would show, so a
// test can ask what is on the rows, what went into history and where the cursor is — without a dependency
// (the render suite does the same against xterm.js). It knows what screen.js writes: CR, LF, BS, BEL, CUU/
// CUD/CUF/CUB, CHA, CUP, ED, EL, the alternate screen (?1049h/l), DECSC/DECRC, DSR 6 and DECRQM (answered
// through `onReply`), SGR (ignored) and OSC (recorded, not drawn). Text wraps at `cols` by cells(), as
// xterm does: a character written into the last column leaves the cursor there until the next one.
// On a change of width it reflows the main screen the way xterm.js does: rows that wrapped are joined and cut
// again; the row holding the cursor is reflowed too only with `reflowCursorLine` (Windows Terminal).
import { cells } from '../src/cli/term.js';

const blankRow = () => ({ cells: [], wrapped: false });

export class VT {
  /** @param {{cols?:number, rows?:number, scrollback?:number, reflowCursorLine?:boolean, onReply?:(s:string)=>void}} [o] */
  constructor({ cols = 80, rows = 24, scrollback = 5000, reflowCursorLine = false, onReply = () => {} } = {}) {
    Object.assign(this, { cols, rows, scrollbackMax: scrollback, reflowCursorLine, onReply });
    this.main = { lines: Array.from({ length: rows }, blankRow), base: 0, x: 0, y: 0, pending: false, saved: null };
    this.altBuf = null;
    this.oscs = [];           // { ps, pt }
    this.bells = 0;
    this.modes = new Map();   // DEC private mode → on/off
    this.titleStack = 0;
    this.carry = '';          // an unfinished escape sequence from the last write
    this.writes = 0;
  }

  get buf() { return this.altBuf ?? this.main; }
  get alt() { return this.altBuf !== null; }
  get cursor() { return { x: this.buf.x, y: this.buf.y }; }
  get title() { return [...this.oscs].reverse().find((o) => o.ps === '0' || o.ps === '2')?.pt ?? null; }

  /** Feeds output as a terminal would receive it. */
  write(data) {
    this.writes += 1;
    let s = this.carry + String(data);
    this.carry = '';
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '\u001b') {
        const end = this._escape(s, i);
        if (end === -1) { this.carry = s.slice(i); return; }
        i = end;
        continue;
      }
      const code = c.codePointAt(0);
      if (code < 0x20 || code === 0x7f) { this._control(c); i += 1; continue; }
      const ch = String.fromCodePoint(code);
      this._print(ch);
      i += ch.length;
    }
  }

  _control(c) {
    const b = this.buf;
    if (c === '\r') { b.x = 0; b.pending = false; } else if (c === '\n') { b.pending = false; this._lineFeed(); } else if (c === '\b') { b.pending = false; b.x = Math.max(0, b.x - 1); } else if (c === '\u0007') this.bells += 1;
    else if (c === '\t') { b.pending = false; b.x = Math.min(this.cols - 1, (Math.floor(b.x / 8) + 1) * 8); }
  }

  _row(y) { return this.buf.lines[this.buf.base + y]; }

  _lineFeed() {
    const b = this.buf;
    if (b.y < this.rows - 1) { b.y += 1; return; }
    if (this.alt) { b.lines.shift(); b.lines.push(blankRow()); return; }
    b.lines.push(blankRow());
    b.base += 1;
    if (b.base > this.scrollbackMax) { b.lines.shift(); b.base -= 1; }
  }

  _print(ch) {
    const b = this.buf;
    const row = () => this._row(b.y);
    // A character that draws in the cell before it: a mark, a VS16, a jamo vowel after a leading consonant.
    const prev = this._prevCell();
    if (prev) {
      const delta = cells(prev.cell.ch + ch) - cells(prev.cell.ch);
      if (delta === 0) { prev.cell.ch += ch; return; }
      if (delta === 1 && cells(ch) === 0 && prev.cell.w === 1) { prev.cell.ch += ch; this._widen(prev); return; }
    }
    const w = Math.max(1, cells(ch));
    if (b.pending || (w === 2 && b.x === this.cols - 1)) {
      // a wide character that does not fit leaves the last cell empty (not a space of the text)
      if (w === 2 && !b.pending) row().cells[b.x] = { ch: '', w: 1, pad: true };
      b.x = 0; b.pending = false;
      this._lineFeed();
      row().wrapped = true;
    }
    const r = row();
    this._clearAt(r, b.x, w);
    r.cells[b.x] = { ch, w };
    if (w === 2) r.cells[b.x + 1] = { ch: '', w: 0 };
    if (b.x + w >= this.cols) { b.x = this.cols - 1; b.pending = true; } else b.x += w;
  }

  /** The cell written just before the cursor, if any, on this row. */
  _prevCell() {
    const b = this.buf;
    const r = this._row(b.y);
    let x = b.pending ? this.cols - 1 : b.x - 1;
    while (x >= 0 && r.cells[x]?.w === 0) x -= 1;
    if (x < 0 || !r.cells[x]) return null;
    return { cell: r.cells[x], x, r };
  }

  _widen(prev) {
    const b = this.buf;
    if (prev.x + 1 >= this.cols || b.pending) return;
    prev.cell.w = 2;
    prev.r.cells[prev.x + 1] = { ch: '', w: 0 };
    if (b.x + 1 >= this.cols) { b.x = this.cols - 1; b.pending = true; } else b.x += 1;
  }

  _clearAt(r, x, w) {
    for (let k = x; k < x + w; k += 1) {
      const c = r.cells[k];
      if (c?.w === 0 && k > 0 && r.cells[k - 1]?.w === 2) r.cells[k - 1] = { ch: ' ', w: 1 };
      if (c?.w === 2 && r.cells[k + 1]?.w === 0) r.cells[k + 1] = { ch: ' ', w: 1 };
    }
  }

  /** Parses one escape sequence at s[i]; returns the index after it, or -1 when it is cut off. */
  _escape(s, i) {
    const next = s[i + 1];
    if (next === undefined) return -1;
    if (next === '[') {
      let j = i + 2;
      while (j < s.length && /[0-9;?$<=> ]/.test(s[j])) j += 1;
      if (j >= s.length) return -1;
      this._csi(s.slice(i + 2, j), s[j]);
      return j + 1;
    }
    if (next === ']') {
      let j = i + 2;
      for (; j < s.length; j += 1) {
        if (s[j] === '\u0007') { this._osc(s.slice(i + 2, j)); return j + 1; }
        if (s[j] === '\u001b') { if (j + 1 >= s.length) return -1; if (s[j + 1] === '\\') { this._osc(s.slice(i + 2, j)); return j + 2; } }
      }
      return -1;
    }
    if (next === '7') { this.buf.saved = { x: this.buf.x, y: this.buf.y }; return i + 2; }
    if (next === '8') { const sv = this.buf.saved; if (sv) { this.buf.x = sv.x; this.buf.y = sv.y; this.buf.pending = false; } return i + 2; }
    return i + 2;
  }

  _osc(body) {
    const at = body.indexOf(';');
    this.oscs.push({ ps: at === -1 ? body : body.slice(0, at), pt: at === -1 ? '' : body.slice(at + 1) });
  }

  _csi(params, final) {
    const b = this.buf;
    const priv = params.startsWith('?');
    const nums = params.replace(/^[?]/, '').replace(/\$$/, '').split(';').map((n) => (n === '' ? NaN : Number(n)));
    const n = (k, d) => (Number.isFinite(nums[k]) && nums[k] > 0 ? nums[k] : d);
    if (params.endsWith('$') && final === 'p') {   // DECRQM: say which private modes this terminal knows
      const mode = nums[0];
      const known = [1049, 2004, 1004, 2026, 25].includes(mode);
      this.onReply(`\u001b[?${mode};${known ? (this.modes.get(mode) ? 1 : 2) : 0}$y`);
      return;
    }
    if (priv && (final === 'h' || final === 'l')) {
      for (const m of nums) {
        this.modes.set(m, final === 'h');
        if (m === 1049) this._alt(final === 'h');
      }
      return;
    }
    switch (final) {
      case 'A': b.y = Math.max(0, b.y - n(0, 1)); b.pending = false; break;
      case 'B': b.y = Math.min(this.rows - 1, b.y + n(0, 1)); b.pending = false; break;
      case 'C': b.x = Math.min(this.cols - 1, b.x + n(0, 1)); b.pending = false; break;
      case 'D': b.x = Math.max(0, b.x - n(0, 1)); b.pending = false; break;
      case 'G': b.x = Math.min(this.cols - 1, n(0, 1) - 1); b.pending = false; break;
      case 'H': case 'f': b.y = Math.min(this.rows - 1, n(0, 1) - 1); b.x = Math.min(this.cols - 1, n(1, 1) - 1); b.pending = false; break;
      case 'J': this._eraseDisplay(Number.isFinite(nums[0]) ? nums[0] : 0); break;
      case 'K': this._eraseLine(Number.isFinite(nums[0]) ? nums[0] : 0); break;
      case 'n': if (nums[0] === 6) this.onReply(`\u001b[${b.y + 1};${b.x + 1}R`); break;
      case 't': if (nums[0] === 22) this.titleStack += 1; else if (nums[0] === 23) this.titleStack -= 1; break;
      default: break;   // SGR and anything else: no effect on the text
    }
  }

  _eraseLine(mode) {
    const r = this._row(this.buf.y);
    const x = this.buf.x;
    this.buf.pending = false;
    // Erasing a row from its first column also ends its being a continuation of the row above (as xterm.js does).
    if (mode === 0) { r.cells.length = Math.min(r.cells.length, x); if (x === 0) r.wrapped = false; } else if (mode === 1) for (let k = 0; k <= x; k += 1) r.cells[k] = { ch: ' ', w: 1 };
    else { r.cells = []; r.wrapped = false; }
  }

  _eraseDisplay(mode) {
    const b = this.buf;
    if (mode === 0) {
      this._eraseLine(0);
      for (let y = b.y + 1; y < this.rows; y += 1) { const r = this._row(y); r.cells = []; r.wrapped = false; }
    } else if (mode === 1) {
      for (let y = 0; y < b.y; y += 1) this._row(y).cells = [];
      this._eraseLine(1);
    } else if (mode === 2 || mode === 3) {
      for (let y = 0; y < this.rows; y += 1) { const r = this._row(y); r.cells = []; r.wrapped = false; }
    }
  }

  _alt(on) {
    if (on && !this.altBuf) {
      this.main.saved1049 = { x: this.main.x, y: this.main.y };
      this.altBuf = { lines: Array.from({ length: this.rows }, blankRow), base: 0, x: 0, y: 0, pending: false, saved: null };
    } else if (!on && this.altBuf) {
      this.altBuf = null;
      const sv = this.main.saved1049;
      if (sv) { this.main.x = Math.min(sv.x, this.cols - 1); this.main.y = Math.min(sv.y, this.rows - 1); this.main.pending = false; }
    }
  }

  /** The terminal window changes size: the main screen reflows (xterm.js's way), the alternate one is cleared to fit. */
  resize(cols, rows) {
    if (cols !== this.cols) this._reflow(cols);
    this.cols = cols;
    this._resizeRows(this.main, rows);
    if (this.altBuf) this.altBuf = { lines: Array.from({ length: rows }, blankRow), base: 0, x: Math.min(this.altBuf.x, cols - 1), y: Math.min(this.altBuf.y, rows - 1), pending: false, saved: null };
    this.rows = rows;
  }

  _resizeRows(b, rows) {
    if (rows < this.rows) {
      // As xterm.js: rows below the cursor go first; then rows at the top go into history.
      for (let k = this.rows; k > rows; k -= 1) {
        if (b.lines.length > b.base + b.y + 1) b.lines.pop(); else { b.base += 1; b.y -= 1; }
      }
      if (b.y < 0) b.y = 0;
    } else if (rows > this.rows) {
      for (let k = this.rows; k < rows; k += 1) {
        // Pull a row back from history when the cursor is on the last line of the buffer; else add a blank row below.
        const lastLine = b.lines.length - 1;
        if (b.base > 0 && b.base + b.y >= lastLine) { b.base -= 1; b.y += 1; } else b.lines.push(blankRow());
      }
    }
    while (b.lines.length < b.base + rows) b.lines.push(blankRow());
    // the saved cursor of the alternate screen's switch follows the rows it was on
    if (b.saved1049) b.saved1049.y = Math.min(b.saved1049.y, rows - 1);
  }

  _reflow(newCols) {
    const b = this.main;
    const cursorAbs = b.base + b.y;
    const savedAbs = this.alt && b.saved1049 ? b.base + b.saved1049.y : null;
    // Rows into logical lines: a row that wrapped continues the row above.
    const groups = [];
    b.lines.forEach((r, i) => { if (r.wrapped && groups.length) groups.at(-1).push(i); else groups.push([i]); });
    const out = [];
    const where = new Map();   // absolute row index before → { row, x } after, for the cursor and the saved cursor
    const space = { ch: ' ', w: 1 };
    for (const g of groups) {
      const marks = [[cursorAbs, b.x], ...(savedAbs === null ? [] : [[savedAbs, b.saved1049.x]])].filter(([abs]) => g.includes(abs));
      if (marks.length && !this.reflowCursorLine) {
        // The row holding the cursor keeps its shape (xterm.js's default): cut, not wrapped again.
        for (const i of g) {
          for (const [abs, x] of marks) if (abs === i) where.set(abs, { row: out.length, x: Math.min(x, newCols - 1) });
          out.push({ cells: b.lines[i].cells.slice(0, newCols), wrapped: b.lines[i].wrapped });
        }
        continue;
      }
      // The characters of the logical line (a wide one once), and where each mark falls among them.
      const units = [];
      const offsets = new Map();
      for (const i of g) {
        const row = b.lines[i].cells;
        for (let x = 0; x < Math.min(row.length, this.cols); x += 1) {
          for (const [abs, mx] of marks) if (abs === i && mx === x) offsets.set(abs, units.length);
          const c = row[x] ?? space;
          if (c.w !== 0 && !c.pad) units.push(c);
        }
        for (const [abs, mx] of marks) if (abs === i && !offsets.has(abs)) offsets.set(abs, units.length + (mx - Math.min(row.length, this.cols)));
      }
      const keepTo = Math.max(0, ...offsets.values());
      while (units.length > keepTo && units.at(-1).ch === ' ') units.pop();
      const rowsOut = [{ cells: [], wrapped: false }];
      const placedAt = [];
      for (const u of units) {
        let row = rowsOut.at(-1);
        if (row.cells.length + u.w > newCols) { row = { cells: [], wrapped: true }; rowsOut.push(row); }
        placedAt.push({ row: rowsOut.length - 1, x: row.cells.length });
        row.cells.push(u);
        if (u.w === 2) row.cells.push({ ch: '', w: 0 });
      }
      for (const [abs, off] of offsets) {
        let at = placedAt[off];
        if (!at) {
          // after the last character: count on from the end of the last row
          const lastRow = rowsOut.length - 1;
          const x = rowsOut[lastRow].cells.length + (off - units.length);
          at = { row: lastRow + Math.floor(x / newCols), x: x % newCols };
          while (rowsOut.length <= at.row) rowsOut.push({ cells: [], wrapped: true });
        }
        where.set(abs, { row: out.length + at.row, x: at.x });
      }
      out.push(...rowsOut);
    }
    // The cursor stays as far from the bottom of the screen as it was.
    const fromBottom = this.rows - 1 - b.y;
    const cursor = where.get(cursorAbs) ?? { row: out.length - 1, x: 0 };
    while (out.length < cursor.row + 1 + fromBottom) out.push(blankRow());
    const base = Math.max(0, cursor.row + 1 + fromBottom - this.rows);
    while (out.length < base + this.rows) out.push(blankRow());
    // Rows below the screen's last are not kept.
    out.length = Math.max(base + this.rows, cursor.row + 1);
    b.lines = out;
    b.base = base;
    b.y = cursor.row - base;
    b.x = cursor.x;
    b.pending = false;
    const saved = savedAbs === null ? null : where.get(savedAbs);
    if (saved) b.saved1049 = { x: saved.x, y: Math.max(0, saved.row - base) };
  }

  /** Every row from the oldest in history to the last on screen: its text (right-trimmed) and whether it continues the row above. */
  rowsAll() {
    const b = this.main;
    return b.lines.slice(0, b.base + this.rows).map((r) => {
      const full = r.cells.map((c) => (c ? c.ch : ' ')).join('');
      return { wrapped: r.wrapped, text: full.replace(/\s+$/, ''), full };
    });
  }

  /** The rows of the screen being shown (the alternate one while it is on). */
  screen() {
    const b = this.buf;
    return b.lines.slice(b.base, b.base + this.rows).map((r) => r.cells.map((c) => (c ? c.ch : ' ')).join('').replace(/\s+$/, ''));
  }

  /** History and screen as logical lines (a wrapped row joined to the row above), down to the last row written or the cursor. */
  logical() {
    const rows = this.rowsAll();
    let last = this.main.base + this.main.y;
    for (let i = rows.length - 1; i > last; i -= 1) if (rows[i].text) { last = i; break; }
    const shown = rows.slice(0, last + 1);
    const out = [];
    // a row continued on the next keeps its trailing spaces: they are text, not the end of the line
    shown.forEach((r, i) => {
      const t = shown[i + 1]?.wrapped ? r.full : r.text;
      if (r.wrapped && out.length) out[out.length - 1] += t; else out.push(t);
    });
    return out.map((l) => l.replace(/\s+$/, ''));
  }
}
