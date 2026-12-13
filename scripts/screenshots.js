#!/usr/bin/env node
// Regenerates the README and GUIDE pictures from the demo fleet, so they never drift from the UI.
// Usage: node scripts/screenshots.js   (needs playwright and the render suite's terminal, like `npm run e2e` and `npm run render`)
//
//   GUIDE:  deck.png, story-dark.png — the page as it is.
//   README: tour-*.png — the page and the two terminals with numbered marks drawn over them. A page mark names its
//           element by selector. A terminal mark finds its rows by their words (a time, the state, the gutter, a
//           footer's own phrase); where it ends on the row above the next part, that row is checked too. A mark that
//           no longer finds what it names stops this script instead of pointing at the wrong place. The numbers are explained under each picture in README.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runTower } from '../src/cli/tower.js';
import { runWatch } from '../src/cli/watch.js';
import { runCockpit } from '../src/cli/cockpit/app.js';
import { createScreen } from '../src/cli/tty/screen.js';
import { FakeTTY } from '../test/render/harness.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'img');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ── numbered marks ───────────────────────────────────────────────────────────────────────────────────────────────

const MARK = '#6d28d9';

/**
 * Draws numbered marks over the page: an outline around each element and a numbered disc at its corner.
 * `marks`: [{ n, sel, at?: 'tl'|'tr'|'bl'|'br'|'l'|'r', pad?: number|{l,t,r,b}, box?: false }]. `sel` may be a list: the outline
 * then holds all of them. 'l' is outside on the left, 'r' inside at the right end, both at mid height. A negative pad side
 * draws the outline inside the element there. Throws when a selector finds nothing.
 */
async function mark(page, marks) {
  await page.evaluate(({ marks: list, color }) => {
    document.querySelectorAll('[data-shot-mark]').forEach((el) => el.remove());
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    for (const m of list) {
      const rects = [].concat(m.sel).map((sel) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error(`mark ${m.n}: nothing matches ${sel}`);
        return el.getBoundingClientRect();
      });
      const r = { left: Math.min(...rects.map((x) => x.left)), top: Math.min(...rects.map((x) => x.top)),
        right: Math.max(...rects.map((x) => x.right)), bottom: Math.max(...rects.map((x) => x.bottom)) };
      const p = typeof m.pad === 'object' ? m.pad : { l: m.pad ?? 3, t: m.pad ?? 3, r: m.pad ?? 3, b: m.pad ?? 3 };
      const box = { x: Math.max(1, r.left - p.l), y: Math.max(1, r.top - p.t), r: Math.min(vw - 1, r.right + p.r), b: Math.min(vh - 1, r.bottom + p.b) };
      if (m.box !== false) {
        const o = document.createElement('div');
        o.dataset.shotMark = '';
        Object.assign(o.style, { position: 'fixed', left: `${box.x}px`, top: `${box.y}px`, width: `${box.r - box.x}px`, height: `${box.b - box.y}px`,
          border: `2.5px solid ${color}`, borderRadius: '6px', pointerEvents: 'none', zIndex: 99998, boxSizing: 'border-box' });
        document.body.append(o);
      }
      const d = 26;
      const at = m.at ?? 'tl';
      let x = at.endsWith('r') ? box.r - d / 2 : box.x - d / 2;
      let y = at.startsWith('b') ? box.b - d / 2 : box.y - d / 2;
      if (at === 'l') { x = box.x - d - 4; y = (box.y + box.b) / 2 - d / 2; }
      if (at === 'r') { x = box.r - d - 6; y = (box.y + box.b) / 2 - d / 2; }
      x = Math.min(Math.max(2, x), vw - d - 2);
      y = Math.min(Math.max(2, y), vh - d - 2);
      const b = document.createElement('div');
      b.dataset.shotMark = '';
      b.textContent = String(m.n);
      Object.assign(b.style, { position: 'fixed', left: `${x}px`, top: `${y}px`, width: `${d}px`, height: `${d}px`, borderRadius: '50%',
        background: color, color: '#fff', font: '700 15px/26px system-ui, sans-serif', textAlign: 'center', pointerEvents: 'none',
        zIndex: 99999, boxShadow: '0 0 0 2.5px #fff, 0 1px 4px rgba(0,0,0,.35)' });
      document.body.append(b);
    }
  }, { marks, color: MARK });
}

// ── the terminals ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The terminal pictures are drawn in dj 모시 어둠 (D99): the 16 colours, background and foreground of web/dj/terminal/ansi.json's
 * mosi.dark, the scheme Centaur carries for Windows Terminal. Without that file the script stops: it does not draw in other
 * colours unsaid.
 */
function djDark() {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'dj', 'terminal', 'ansi.json');
  let dark;
  try { dark = JSON.parse(fs.readFileSync(file, 'utf8')).mosi.dark; } catch (e) { throw new Error(`${file}: ${e.message} — bring dj's terminal colours first (node scripts/dj-sync.js <dj-assets checkout>)`); }
  const names = ['black', 'red', 'green', 'yellow', 'blue', 'purple', 'cyan', 'white'];
  const keys = [...names, ...names.map((n) => `bright${n[0].toUpperCase()}${n.slice(1)}`), 'background', 'foreground'];
  const bad = keys.filter((k) => !/^#[0-9a-f]{6}$/i.test(String(dark?.[k])));
  if (bad.length) throw new Error(`${file}: mosi.dark has no colour for ${bad.join(', ')}`);
  return dark;
}
const DJ_DARK = djDark();
const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'purple', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow',
  'brightBlue', 'brightPurple', 'brightCyan', 'brightWhite'].map((k) => DJ_DARK[k]);
const TERM = { bg: DJ_DARK.background, fg: DJ_DARK.foreground, cw: 9, ch: 24 };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A colour of the xterm.js buffer as CSS: default, the 16 named ones, the 256 cube and greys, or RGB. */
function cssColor(cell, fg) {
  const isDefault = fg ? cell.isFgDefault() : cell.isBgDefault();
  if (isDefault) return null;
  const v = fg ? cell.getFgColor() : cell.getBgColor();
  if (fg ? cell.isFgRGB() : cell.isBgRGB()) return `#${v.toString(16).padStart(6, '0')}`;
  if (v < 16) return ANSI[v];
  if (v < 232) { const c = v - 16; const k = (n) => (n ? n * 40 + 55 : 0); return `rgb(${k(Math.floor(c / 36))},${k(Math.floor(c / 6) % 6)},${k(c % 6)})`; }
  const g = (v - 232) * 10 + 8;
  return `rgb(${g},${g},${g})`;
}

/** The screen being shown, as HTML: one row per line, every cell at its own width so the columns hold in any font. */
function termHtml(term, title) {
  const b = term.buffer.active;
  const rows = [];
  const shown = screenRows(term).length;
  for (let y = 0; y < shown; y += 1) {
    const line = b.getLine(b.viewportY + y);
    let row = '';
    for (let x = 0; x < term.cols; x += 1) {
      const cell = line?.getCell(x);
      if (!cell || cell.getWidth() === 0) continue;
      const w = cell.getWidth();
      let fg = cssColor(cell, true) ?? TERM.fg;
      let bg = cssColor(cell, false);
      if (cell.isBold() && fg !== TERM.fg) { const i = ANSI.indexOf(fg); if (i >= 0 && i < 8) fg = ANSI[i + 8]; }
      if (cell.isInverse()) { const f = fg; fg = bg ?? TERM.bg; bg = f; }
      // A wide character's font is drawn nearly two cells wide, as terminals scale their CJK fallback: syllables do not
      // stand apart, and the row keeps room above and below them for the marks' outlines.
      const style = [`width:${w * TERM.cw}px`, `color:${fg}`];
      if (w === 2) style.push(`font-size:${2 * TERM.cw - 1}px`);
      if (bg) style.push(`background:${bg}`);
      if (cell.isBold()) style.push('font-weight:700');
      if (cell.isDim()) style.push('opacity:.6');
      if (cell.isItalic()) style.push('font-style:italic');
      if (cell.isUnderline()) style.push('text-decoration:underline');
      row += `<span style="${style.join(';')}">${esc(cell.getChars() || ' ')}</span>`;
    }
    rows.push(`<div class="r">${row}</div>`);
  }
  return `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; background: #f6f3ed; }
    .win { display: inline-block; margin: 14px; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 10px rgba(0,0,0,.28); background: ${TERM.bg}; }
    .bar { height: 30px; background: #2d2d2d; color: #bbb; font: 13px/30px system-ui, sans-serif; padding: 0 12px; }
    .scr { position: relative; padding: 10px 12px; font: 15px/${TERM.ch}px 'JetBrains Mono', 'Cascadia Mono', Consolas, 'D2Coding', 'WenQuanYi Zen Hei Mono', monospace; }
    .r { height: ${TERM.ch}px; white-space: pre; display: flex; }
    .r span { display: inline-block; flex: none; overflow: visible; }
  </style><div class="win"><div class="bar">${esc(title)}</div><div class="scr">${rows.join('')}</div></div>`;
}

/** The text of the screen's rows down to the last one with text, and one empty row under it (where the cursor rests). */
function screenRows(term) {
  const b = term.buffer.active;
  const all = [];
  for (let y = 0; y < term.rows; y += 1) all.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? '');
  let last = all.length - 1;
  while (last > 0 && !all[last].trim()) last -= 1;
  return all.slice(0, Math.min(all.length, last + 2));
}

/** The first row whose text matches, from a row on. Throws when there is none, so a mark never points at the wrong row. */
function rowOf(rows, re, from = 0) {
  for (let i = from; i < rows.length; i += 1) if (re.test(rows[i])) return i;
  throw new Error(`no row matches ${re}`);
}

/** Marks over a terminal picture by rows: [{ n, from, to }] (rows of the screen, 0-based, inclusive), the discs in a right gutter. */
async function markRows(page, marks) {
  await page.evaluate(({ list, ch, color }) => {
    const host = document.querySelector('.scr');
    host.style.paddingRight = '40px';            // a gutter for the discs: no text under them
    const width = host.getBoundingClientRect().width;
    for (const m of list) {
      const top = 10 + m.from * ch + 1;
      const height = (m.to - m.from + 1) * ch - 2;
      const o = document.createElement('div');
      Object.assign(o.style, { position: 'absolute', left: '5px', top: `${top}px`, width: `${width - 10}px`, height: `${height}px`,
        border: `2px solid ${color}`, borderRadius: '5px', boxSizing: 'border-box', pointerEvents: 'none' });
      host.append(o);
      const d = 18;
      const b = document.createElement('div');
      b.textContent = String(m.n);
      Object.assign(b.style, { position: 'absolute', left: `${width - d - 12}px`, top: `${top + height / 2 - d / 2}px`, width: `${d}px`, height: `${d}px`,
        borderRadius: '50%', background: color, color: '#fff', font: '700 12px/18px system-ui, sans-serif', textAlign: 'center',
        boxShadow: '0 0 0 2px #fff' });
      host.append(b);
    }
  }, { list: marks, ch: TERM.ch, color: MARK });
}

/** A screen of the cockpit or watch that writes into a headless terminal, drawn as the user's terminal would. */
const quietScreen = (o) => createScreen({ ...o, resizeDelayMs: 0, pollMs: 0 });

async function shootTerm(browser, term, { title, file, marks }) {
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  await page.setContent(termHtml(term, title));
  await page.evaluate(() => document.fonts.ready);
  if (marks?.length) await markRows(page, marks);
  await (await page.$('.win')).screenshot({ path: path.join(out, file) });
  await page.close();
}

/** `centaur watch --demo` in a side pane: the demo session's turn told at a readable size, the live line at the bottom. */
async function watchPicture(browser) {
  const tty = new FakeTTY({ cols: 92, rows: 22, model: 'vscode', convertEol: true });
  let stop = null;
  await runWatch({ demo: true, out: tty, lang: 'ko', color: true, bell: false, screen: quietScreen, onStop: (s) => { stop = s; } });
  await sleep(5200);
  await tty.settled();
  return { tty, stop };
}

/**
 * `centaur cockpit --demo`: the fleet, the followed session and the approval waiting at the tower, in one terminal. The
 * picture waits until the fleet row says this terminal is watching (the cockpit tells the tower so once it has started),
 * so it shows the state in which an approval is decided here rather than handed to the session's terminal.
 */
async function cockpitPicture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-shot-'));
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  const tty = new FakeTTY({ cols: 110, rows: 26, model: 'vscode', onReply: (s) => { setImmediate(() => inp.emit('data', s)); } });
  const cockpit = await runCockpit({ demo: true, home, port: 0, out: tty, inp, lang: 'ko', color: true, bell: 'off', away: 0,
    env: { TERM_PROGRAM: 'vscode' }, open: () => {}, screen: quietScreen });
  let rows = [];
  for (let i = 0; i < 60; i += 1) {
    await sleep(500);
    await cockpit.settle?.();
    await tty.settled();
    rows = screenRows(tty.term);
    if (rows.some((r) => /관제: 이 터미널/.test(r))) break;
  }
  if (!rows.some((r) => /관제: 이 터미널/.test(r))) throw new Error('cockpit: the fleet row never said this terminal is watching');
  return { tty, home, stop: async () => { await cockpit.stop(); fs.rmSync(home, { recursive: true, force: true }); } };
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────────

const app = await runTower({ demo: true, port: 0, quiet: true });
const browser = await chromium.launch();
const written = [];
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2, locale: 'ko-KR' });
  await page.goto(app.url);
  await page.waitForSelector('.strip');
  // The pictures show the request as it is when it can be decided: Allow and Deny wait a moment after their card appears.
  await page.waitForSelector('.dock .approval .btn.is-primary:not([aria-disabled="true"])');
  await page.waitForTimeout(400);

  // README ① the briefing: the request at the gate, the rack's four bays, what changed since you last looked, the queue.
  // A taller window, so the picture ends below the activity lanes and their legend instead of across them.
  await page.setViewportSize({ width: 1360, height: 1000 });
  await page.waitForTimeout(400);
  await mark(page, [
    { n: 1, sel: '.dock .approval', pad: 2 },
    { n: 2, sel: '.rack-pane nav', pad: 2 },
    { n: 3, sel: '.brief-since', pad: 4, at: 'l' },
    { n: 4, sel: '.queue', pad: 4 },
  ]);
  await page.screenshot({ path: path.join(out, 'tour-briefing.png') });
  written.push('tour-briefing.png');
  await mark(page, []);
  await page.setViewportSize({ width: 1360, height: 860 });

  // GUIDE: the deck with the request folded to its bar, which is how it accompanies whatever the human is reading.
  await page.click('.dock-head');
  await page.click('.strip:has-text("data-pipeline")');
  await page.waitForSelector('.report.is-top');
  await page.mouse.move(900, 700);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'deck.png') });
  written.push('deck.png');

  // README ② the same deck, read: the state and its basis, the north star, the meta strip, the story, the request's bar.
  await mark(page, [
    { n: 1, sel: '.deck .statusline', pad: 2 },
    { n: 2, sel: '.deck .north', pad: 2 },
    { n: 3, sel: '.deck .meta-strip', pad: 2 },
    { n: 4, sel: '.deck .flow', pad: 3 },
    { n: 5, sel: '.dock', pad: 1, at: 'tr' },
  ]);
  await page.screenshot({ path: path.join(out, 'tour-deck.png') });
  written.push('tour-deck.png');
  await mark(page, []);

  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.click('.strip:has-text("ts-migration")');
  await page.waitForFunction(() => document.querySelector('.deck h1')?.innerText.includes('TypeScript'));
  await page.locator('.turn').first().locator('.chip').first().click();
  await page.mouse.move(900, 700);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'story-dark.png') });
  written.push('story-dark.png');

  // README ③ the request at the gate, at a width where it is a whole card: the rule, the command, the north star, the
  // time left, Allow and Deny. The same page (a new one would need a new ticket: the first one is spent).
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.setViewportSize({ width: 980, height: 560 });
  await page.click('.dock-head');
  await page.waitForSelector('.dock.is-open .approval .btn.is-primary:not([aria-disabled="true"])');
  await page.mouse.move(970, 550);
  await page.waitForTimeout(400);
  const dock = await (await page.$('.dock')).boundingBox();
  await mark(page, [
    { n: 1, sel: ['.dock .approval-why', '.dock .approval-meta'], pad: 2, at: 'r' },
    { n: 2, sel: '.dock .approval-north', pad: { l: -6, t: 2, r: 2, b: 2 }, at: 'r' },
    { n: 3, sel: '.dock .approval pre.cmd', pad: 2, at: 'r' },
    { n: 4, sel: '.dock .approval-act', pad: 3, at: 'r' },
    { n: 5, sel: '.dock .approval-restrict', pad: 2, at: 'r' },
    { n: 6, sel: '.dock .approval-clock', pad: 3, at: 'l' },
  ]);
  await page.screenshot({ path: path.join(out, 'tour-approval.png'), clip: { x: 0, y: Math.floor(dock.y) - 4, width: 980, height: Math.ceil(dock.height + 12) } });
  written.push('tour-approval.png');
  await page.close();

  // README ④ the terminals.
  const w = await watchPicture(browser);
  {
    // Every mark is found by the words of its rows: the header ends on the session's state, the feed rows start with a time.
    const rows = screenRows(w.tty.term);
    const head = rowOf(rows, /· (작업 중|내 차례|나를 기다림|쉬는 중)\s*$/);
    const since = rowOf(rows, /마지막으로 본 뒤/, head);
    const calls = rowOf(rows, /나를 기다림/, since);
    const live = rowOf(rows, /^[●⚑◆○] /, calls + 1);
    // The feed ends on the row above the since line: that row must hold text, or the feed's mark would take a blank row.
    if (!rows[since - 1]?.trim()) throw new Error('watch: no feed row right above the since line');
    await shootTerm(browser, w.tty.term, { title: 'centaur watch --demo', file: 'tour-watch.png', marks: [
      { n: 1, from: head, to: rowOf(rows, /북극성/, head) },
      { n: 2, from: rowOf(rows, /^\d\d:\d\d /, head), to: since - 1 },
      { n: 3, from: since, to: since },
      { n: 4, from: calls, to: calls },
      { n: 5, from: live, to: live },
    ] });
  }
  await w.stop?.();
  w.tty.dispose();
  written.push('tour-watch.png');

  const c = await cockpitPicture();
  {
    // The stream's rows carry the session gutter (│); the footer's rows are found by their own words.
    const rows = screenRows(c.tty.term);
    const gate = rowOf(rows, /^⚑ 승인 \d/);
    const fleet = rowOf(rows, /관제: 이 터미널/, gate + 1);
    // The stream starts on the first row with the session gutter above the gate and ends right above it, on a gutter row.
    const stream = rowOf(rows, /│/);
    if (stream >= gate || !/│/.test(rows[gate - 1])) throw new Error('cockpit: no stream rows with the session gutter above the gate');
    const focus = rowOf(rows, /^▶/, fleet + 1);
    await shootTerm(browser, c.tty.term, { title: 'centaur cockpit --demo', file: 'tour-cockpit.png', marks: [
      { n: 1, from: stream, to: gate - 1 },
      { n: 2, from: gate, to: gate },
      { n: 3, from: fleet, to: fleet },
      { n: 4, from: focus, to: focus },
    ] });
  }
  await c.stop();
  c.tty.dispose();
  written.push('tour-cockpit.png');

  console.log(`wrote ${written.length} pictures to ${out}: ${written.join(', ')}`);
} finally {
  await browser.close();
  await app.stop();
}
