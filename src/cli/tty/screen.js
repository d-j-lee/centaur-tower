// The terminal screen of the cockpit: a stream of lines on the main screen, where the terminal keeps them in
// its own history (scroll back, search and copy as usual, D30), and a footer of up to four rows under the last
// line, redrawn in place. Inspection views open on the alternate screen; what the stream says meanwhile is
// held and printed when they close, so nothing is drawn where it would be lost.
//
// How it draws, and why (measured in xterm.js headless and a model terminal, test/render and test/vt.js):
// - The footer sits under the last line of the stream, and under the footer one empty row, the anchor, where
//   the cursor rests (hidden). One write per frame: back up to the footer's first row, erase down, the new
//   lines each ending in CR LF, the footer, the anchor; with an editor open the cursor goes one row up to
//   its caret instead — wrapped in synchronized output (?2026) when the terminal says it knows it. Every
//   position is relative to the cursor: nothing depends on the window's height being reported right
//   (Windows refreshes it late), and the stream starts where the shell left the cursor instead of leaving
//   blank rows in history.
// - No row is ever drawn into the last column: a terminal that wraps there would push the footer down.
// - A narrower window rewraps rows. Every reflowing terminal rewraps the rows above the cursor and keeps the
//   cursor under them, so the way back up is counted at the new width (`wrapAt`). They differ about the
//   cursor's own row: VS Code leaves it as it was, xterm.js with reflowCursorLine moves the cursor to its
//   last row, Windows Terminal (conhost) keeps it with its character; and xterm.js pushes a cursor down by
//   the rows inserted below it too. An empty last row is the same in all of them: that is the anchor. With
//   the caret on the footer's last row, where it stood past the new width the screen asks where the cursor
//   went (DSR 6) when the caller routes answers, else goes by WT_SESSION. The terminal rewraps the moment it
//   resizes, and the screen counts how only once it has waited the resize out (`resizeDelayMs`, so a drag is
//   absorbed once): a main-screen frame asked for in the wait is drawn after it, never counted at the old rows.
// - Restoring: stop() erases the footer, leaves the alternate screen, shows the cursor, turns off what was
//   turned on (bracketed paste, focus reports, the taskbar state, the title it pushed, raw mode) and resolves
//   only once that write is done, so the caller can set exitCode and let the process end on its own: on
//   Windows a write to the console is asynchronous and process.exit() may cut it.
//
// What it is given to draw is pieces (term.js paint()): every piece is made safe, so no text steers the
// terminal (D26). Titles take only the program's words (control characters removed), the taskbar only states.
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { paint, fit, strip, wrapAt, link as termLink, piecesOf } from '../term.js';
import { t } from '../../../web/js/i18n.js';

const ESC = '\u001b';
const CSI = `${ESC}[`;
const BEL = '\u0007';
/** Lines kept for repaint(). */
export const RING = 500;
/** Lines held while an overlay is open; past this the oldest give way to a line that counts them. */
export const HELD_MAX = 2000;
/** Two bells closer than this ring once. */
const BELL_GAP_MS = 5000;
/** The most base64 an OSC 52 copy carries; terminals refuse or cut longer ones. */
const COPY_MAX = 100_000;
/** How long the screen waits for the terminal to say where the cursor is. */
const REPLY_WAIT_MS = 150;
/** Windows Terminal's taskbar states (OSC 9;4): state and value. The hook's three (src/hooks/signals.js RING, D78). */
const TASKBAR = { none: '0;0', warning: '4;100', indeterminate: '3;0' };

const up = (n) => (n > 0 ? `${CSI}${n}A` : '');
const asPieces = piecesOf;

/**
 * What a terminal does to the row the cursor is on when the window gets narrower: 'keep' it as it was (VS Code,
 * xterm.js's default), rewrap it and keep the cursor with its 'char'acter (conhost, VTE), rewrap it and move
 * the cursor to its 'last' row (xterm.js with reflowCursorLine), or 'ask' (not known: the screen asks the
 * terminal where the cursor went, and draws the window again where the answer cannot tell).
 */
export const CURSOR_ROW = ['keep', 'char', 'last', 'ask'];
const cursorRowOf = (env) => (env.TERM_PROGRAM === 'vscode' ? 'keep' : 'ask');

/**
 * @param {{out?:NodeJS.WriteStream, inp?:NodeJS.ReadStream|null, now?:()=>number, color?:boolean, links?:boolean,
 *          footerMax?:number, wt?:boolean, sync?:'probe'|'on'|'off', cursorRow?:'keep'|'char'|'last'|'ask',
 *          resizeDelayMs?:number, pollMs?:number}} [o]
 *   `sync: 'probe'` asks the terminal whether it knows synchronized output and where its cursor is, and so
 *   needs the caller to hand the answers to `reply()` (startInput's onReply). `inp`: raw mode is turned off
 *   at stop(). `wt`: Windows Terminal (WT_SESSION), the only terminal given the taskbar sequence.
 *   `cursorRow`: see CURSOR_ROW; by default 'keep' in VS Code (TERM_PROGRAM=vscode), else 'ask'.
 */
export function createScreen({ out = process.stdout, inp = null, now = Date.now, color = true, links, footerMax = 4,
  wt = !!process.env.WT_SESSION, sync = 'off', cursorRow = cursorRowOf(process.env), resizeDelayMs = 60,
  pollMs = process.platform === 'win32' ? 1000 : 0 } = {}) {
  const tty = !!out.isTTY;
  const events = new EventEmitter();
  const useLinks = links ?? (tty && color);
  const probing = tty && sync === 'probe';
  let syncOn = tty && sync === 'on';

  const ring = [];
  let queued = [];          // lines to print with the next frame
  let held = [];            // lines printed while an overlay is open
  let heldDropped = 0;      // and how many of them gave way
  let footRows = [];
  let caretCol = null;
  let drawn = null;         // the footer on the main screen: { texts, painted, cols, caret }
  let mainDirty = false;
  let resized = null;       // a resize the main screen has not absorbed yet: { k } (rows the cursor moved down)
  let repaintDue = false;
  let cursorShown = null;
  const ov = { open: false, entered: false, leaving: false, rows: [], caret: null, dirty: false };
  let lastBell = -Infinity;
  let bellDue = false;
  let titleText = null;
  let titleDue = false;
  let titlePushed = false;
  let bar = 'none';
  let barDue = false;
  let extra = '';           // OSC 52 waiting for the next write
  let scheduled = false;
  let waiting = null;       // an answer the screen asked the terminal for
  let resizeTimer = null;
  let pollTimer = null;
  let stopped = false;
  let last = Promise.resolve();
  const waiters = [];

  const size = () => (tty
    ? { cols: out.columns > 0 ? out.columns : 80, rows: out.rows > 0 ? out.rows : 24 }
    : { cols: out.columns > 0 ? out.columns : 200, rows: out.rows > 0 ? out.rows : 50 });
  const room = (cols) => (tty ? Math.max(1, cols - 1) : cols);
  const paintLine = (line, cols) => paint(asPieces(line), { color, cols: room(cols), links: useLinks });
  // Footer rows are drawn in the steady alphabet (term.js steady()): the screen climbs back over them after a
  // narrower window rewrapped them, and can count those rows only where every terminal draws the same cells.
  const paintFoot = (line, cols) => paint(asPieces(line), { color, cols: room(cols), links: useLinks, steady: true });
  const plainFoot = (line, cols) => paint(asPieces(line), { cols: room(cols), steady: true });

  function write(s) {
    if (!s) return;
    last = new Promise((resolve) => {
      try { out.write(s, () => resolve()); } catch { resolve(); }
    });
  }

  function settle() {
    if (scheduled || resizeTimer || waiting) return;
    const ws = waiters.splice(0);
    if (ws.length) last.then(() => ws.forEach((f) => f()));
  }

  function schedule() {
    if (scheduled || stopped) return;
    scheduled = true;
    setImmediate(run);
  }

  /**
   * From the cursor (on the anchor under the footer, or at the caret on the footer's last row) back up to the
   * footer's first row, and erase from there down. After a resize the rows above the cursor are counted at
   * the width they now have: every reflowing terminal rewraps them, and keeps the cursor under them.
   */
  function toTop(cols) {
    if (!drawn || !drawn.texts.length) return `\r${CSI}J`;
    const onCaret = drawn.caret !== null;
    const above = onCaret ? drawn.texts.slice(0, -1) : drawn.texts;
    let n = above.length;
    if (resized) {
      for (const t of above) n += wrapAt(t, cols).rows - 1;
      if (onCaret) n += resized.k;
    }
    return `\r${up(n)}${CSI}J`;
  }

  function mainFrame() {
    const { cols, rows } = size();
    const shown = footRows.slice(0, Math.max(0, Math.min(footerMax, rows - 2)));
    const painted = shown.map((r) => paintFoot(r, cols));
    const caret = shown.length && caretCol !== null ? Math.max(0, Math.min(caretCol, cols - 1)) : null;
    const same = drawn && !resized && !repaintDue && !queued.length && drawn.cols === cols && drawn.caret === caret
      && drawn.painted.length === painted.length && drawn.painted.every((p, i) => p === painted[i]);
    if (same) return '';
    let s;
    let lines = queued;
    if (repaintDue) {
      for (const l of queued) ring.push(l);
      if (ring.length > RING) ring.splice(0, ring.length - RING);
      lines = ring.slice(-Math.max(0, rows - shown.length - (shown.length ? 1 : 0)));
      s = `${CSI}H${CSI}J`;
    } else {
      s = toTop(cols);
      for (const l of queued) ring.push(l);
      if (ring.length > RING) ring.splice(0, ring.length - RING);
    }
    for (const line of lines) s += `${paintLine(line, cols)}\r\n`;
    queued = [];
    repaintDue = false;
    resized = null;
    // The footer, then the anchor: an empty row the cursor rests on, or the caret one row up.
    if (shown.length) {
      s += `${painted.join('\r\n')}\r\n`;
      if (caret !== null) s += `${up(1)}${caret ? `${CSI}${caret}C` : ''}`;
    }
    const show = caret !== null;
    if (show !== cursorShown) { s += `${CSI}?25${show ? 'h' : 'l'}`; cursorShown = show; }
    drawn = { texts: shown.map((r) => plainFoot(r, cols)), painted, cols, caret };
    return s;
  }

  function overlayFrame() {
    const { cols, rows } = size();
    const painted = ov.rows.slice(0, rows).map((r) => paintLine(r, cols));
    let s = '';
    for (let i = 0; i < rows; i += 1) s += `${CSI}${i + 1};1H${painted[i] ?? ''}${CSI}K`;
    const c = ov.caret;
    if (c && Number.isInteger(c.row) && Number.isInteger(c.col)) {
      s += `${CSI}${Math.min(rows, c.row + 1)};${Math.min(cols, c.col + 1)}H`;
      if (cursorShown !== true) { s += `${CSI}?25h`; cursorShown = true; }
    } else if (cursorShown !== false) { s += `${CSI}?25l`; cursorShown = false; }
    return s;
  }

  /**
   * After a resize with the caret shown: how many rows the cursor moved down within its own row, which the
   * way back up must count. Nothing to decide when the cursor rests on the anchor, or when the caret's row
   * still fits the window; else it depends on the terminal (CURSOR_ROW). Where it is not known, the screen
   * asks (DSR 6) and, when even the answer cannot tell, draws the window again: a few lines may then show
   * twice in history, but none is lost and no stale row is left. Returns true while an answer is awaited.
   */
  function decideCursor({ ask = true } = {}) {
    if (!resized || !drawn?.texts.length || drawn.caret === null) return false;
    const cols = size().cols;
    const text = drawn.texts.at(-1);
    const at = wrapAt(text, cols, drawn.caret);
    const rows = Math.max(wrapAt(text, cols).rows, at.row + 1);
    if (rows <= 1) { resized.k = 0; return false; }
    if (cursorRow === 'keep') resized.k = 0;
    else if (cursorRow === 'char') resized.k = at.row;
    else if (cursorRow === 'last') resized.k = rows - 1;
    else if (ask && probing && drawn.caret >= cols && at.x !== cols - 1) {
      // Only a terminal that keeps the cursor with its character puts it at that column.
      waiting = { at, timer: setTimeout(() => { waiting = null; redraw(); schedule(); settle(); }, REPLY_WAIT_MS) };
      write(`${CSI}6n`);
      return true;
    } else redraw();
    return false;
  }
  /** The lines held during an overlay go to the stream, after a line that counts those that gave way. */
  function release() {
    if (heldDropped) queued.push([['dim', t('tty.held.skipped', { n: heldDropped })]]);
    queued.push(...held);
    held = [];
    heldDropped = 0;
  }
  /** Draw the window again instead of climbing back up through rows whose shape is not known. */
  function redraw() { resized = null; repaintDue = true; }

  function signals() {
    let s = '';
    if (titleDue) {
      if (!titlePushed) { s += `${CSI}22;0t`; titlePushed = true; }
      s += `${ESC}]0;${titleText}${BEL}`;
      titleDue = false;
    }
    if (barDue) { s += `${ESC}]9;4;${TASKBAR[bar]}${BEL}`; barDue = false; }
    if (extra) { s += extra; extra = ''; }
    if (bellDue) { s += BEL; bellDue = false; }
    return s;
  }

  function run() {
    scheduled = false;
    if (stopped || waiting) { settle(); return; }
    if (!tty) {
      const { cols } = size();
      const s = queued.map((l) => `${paintLine(l, cols)}\n`).join('');
      queued = [];
      write(s);
      settle();
      return;
    }
    let s = '';
    if (ov.leaving) {
      s += `${CSI}?1049l`;
      ov.leaving = false; ov.entered = false;
      cursorShown = null;
      mainDirty = true;
      if (decideCursor()) { write(s); settle(); return; }
    }
    // A resize not absorbed yet: the terminal has rewrapped the footer, and the rows it made are counted only then
    // (handleResize, which draws what waits). A main-screen frame drawn now would climb back by the rows it had (F4).
    const settling = resizeTimer !== null;
    if (ov.open) {
      if (!ov.entered) {
        if (settling) { s += signals(); if (s) write(s); settle(); return; }
        if (mainDirty || queued.length) s += mainFrame();
        mainDirty = false;
        s += `${CSI}?1049h${CSI}H${CSI}2J`;
        ov.entered = true; ov.dirty = true; cursorShown = null;
      }
      if (ov.dirty) { s += overlayFrame(); ov.dirty = false; }
    } else if (!settling && (mainDirty || queued.length || resized || repaintDue)) {
      s += mainFrame();
      mainDirty = false;
    }
    s += signals();
    if (s) write(syncOn ? `${CSI}?2026h${s}${CSI}?2026l` : s);
    settle();
  }

  function handleResize() {
    resizeTimer = null;
    if (stopped) return;
    if (drawn) resized ??= { k: 0 };
    mainDirty = true;
    if (ov.open) ov.dirty = true;
    events.emit('resize', size());
    if (!ov.open && decideCursor()) return;
    schedule();
    settle();
  }

  const onResize = () => {
    if (stopped) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(handleResize, resizeDelayMs);
  };
  if (tty && typeof out.on === 'function') out.on('resize', onResize);
  // Windows refreshes the size it reports only when told the window changed; ask it now and then.
  if (tty && pollMs > 0 && typeof out._refreshSize === 'function') {
    pollTimer = setInterval(() => { try { out._refreshSize(); } catch { /* the console went away */ } }, pollMs);
    pollTimer.unref?.();
  }

  /** What stop() writes, also written synchronously if the process exits without calling it. */
  function restoreText() {
    let s = '';
    if (ov.entered) s += `${CSI}?1049l`;
    s += `${CSI}0m${CSI}?25h${CSI}?2004l${CSI}?1004l`;
    if (wt) s += `${ESC}]9;4;${TASKBAR.none}${BEL}`;
    if (titlePushed) s += `${CSI}23;0t`;
    return s;
  }
  const onExit = () => {
    if (stopped || typeof out.fd !== 'number') return;
    try { fs.writeSync(out.fd, restoreText()); } catch { /* nothing left to write to */ }
  };
  if (tty && out === process.stdout) process.on('exit', onExit);

  if (probing) write(`${CSI}?2026$p`);

  return {
    /** Prints lines (each a string or pieces) above the footer. While an overlay is open they wait for it to close. */
    print(lines) {
      if (stopped) return;
      for (const l of lines ?? []) (ov.open ? held : queued).push(l);
      if (held.length > HELD_MAX) { heldDropped += held.length - HELD_MAX; held.splice(0, held.length - HELD_MAX); }
      schedule();
    },
    /** The footer's rows (each a string or pieces), at most `footerMax` and at most the window's rows less two (the anchor, a line). */
    footer(rows) {
      footRows = [...(rows ?? [])];
      mainDirty = true;
      schedule();
    },
    /** The cursor on the footer's last row at this column (an editor's caret), or null for no cursor. */
    caret(col) {
      caretCol = Number.isFinite(col) ? Math.max(0, Math.floor(col)) : null;
      mainDirty = true;
      schedule();
    },
    overlay: {
      open() {
        if (ov.open || stopped) return;
        ov.open = true; ov.leaving = false; ov.dirty = true;
        schedule();
      },
      /** The overlay's rows, top to bottom; `caret: { row, col }` puts the cursor there. */
      draw(rows, { caret = null } = {}) {
        ov.rows = [...(rows ?? [])];
        ov.caret = caret;
        ov.dirty = true;
        schedule();
      },
      close() {
        if (!ov.open) return;
        ov.open = false;
        release();
        if (ov.entered) ov.leaving = true;
        mainDirty = true;
        schedule();
      },
      isOpen: () => ov.open,
    },
    /** Draws the window again: the last printed lines that fit, the footer under them (Ctrl+L). */
    repaint() {
      if (ov.open) ov.dirty = true; else repaintDue = true;
      schedule();
    },
    bell() {
      if (!tty || now() - lastBell < BELL_GAP_MS) return;
      lastBell = now();
      bellDue = true;
      schedule();
    },
    /** The window title, from the program's words and counts; control characters are taken out. */
    title(pieces) {
      if (!tty) return;
      const raw = asPieces(pieces).map((p) => (Array.isArray(p) ? p[1] : p)).join('');
      const text = fit(strip(raw), 80);
      if (text === titleText) return;
      titleText = text;
      titleDue = true;
      schedule();
    },
    /** Windows Terminal's taskbar and tab progress state; nothing in any other terminal. */
    taskbar(state) {
      if (!tty || !wt || !(state in TASKBAR) || state === bar) return;
      bar = state;
      barDue = true;
      schedule();
    },
    /** Puts text on the clipboard through the terminal (OSC 52, base64). False when it cannot. */
    copy(text) {
      if (!tty || stopped) return false;
      const b64 = Buffer.from(String(text ?? ''), 'utf8').toString('base64');
      if (b64.length > COPY_MAX) return false;
      extra += `${ESC}]52;c;${b64}${BEL}`;
      schedule();
      return true;
    },
    link: termLink,
    size,
    on(event, fn) { events.on(event, fn); return () => events.off(event, fn); },
    /** An answer from the terminal, as startInput's onReply gives it. */
    reply(r) {
      if (!r) return;
      if (r.kind === 'decrpm' && r.mode === 2026) syncOn = tty && [1, 2, 3].includes(r.value);
      if (r.kind === 'cpr' && waiting) {
        clearTimeout(waiting.timer);
        const { at } = waiting;
        waiting = null;
        if (resized && r.col - 1 === at.x) resized.k = at.row; else redraw();
        schedule();
      }
    },
    /** Resolves once everything asked for so far has been written. */
    flush() {
      return new Promise((resolve) => { waiters.push(resolve); settle(); });
    },
    /** Erases the footer and restores the terminal; resolves after that write is done. */
    async stop() {
      if (stopped) return last;
      stopped = true;
      clearTimeout(resizeTimer); resizeTimer = null;
      clearInterval(pollTimer);
      if (waiting) { clearTimeout(waiting.timer); waiting = null; }
      out.off?.('resize', onResize);
      process.off('exit', onExit);
      release();
      const { cols } = size();
      if (!tty) {
        const s = [...queued, ...footRows].map((l) => `${paintLine(l, cols)}\n`).join('');
        write(s);
        await last;
        return;
      }
      let s = '';
      if (ov.entered) s += `${CSI}?1049l`;
      decideCursor({ ask: false });
      if (repaintDue) {
        // the window again, without the footer: the last lines that fit, then whatever was still to print
        for (const l of queued) ring.push(l);
        s += `${CSI}H${CSI}J${ring.slice(-Math.max(0, size().rows - 1)).map((l) => `${paintLine(l, cols)}\r\n`).join('')}`;
      } else {
        s += toTop(cols);
        for (const line of queued) s += `${paintLine(line, cols)}\r\n`;
      }
      queued = [];
      s += signals();
      s += restoreText().replace(`${CSI}?1049l`, '');
      if (inp?.isTTY && typeof inp.setRawMode === 'function') { try { inp.setRawMode(false); } catch { /* already closed */ } }
      write(s);
      ov.entered = false;
      await last;
      const ws = waiters.splice(0);
      ws.forEach((f) => f());
    },
  };
}
