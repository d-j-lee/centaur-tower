#!/usr/bin/env node
// The rack at the widths people use (D79). At common display scales screens are 1200–1599 CSS px wide
// (1920 at 125% is 1536, at 150% 1280; 1366 at 100%) and a maximized window leaves 601–737 px of height; Chromium there
// draws real scroll bars, which take 15 px from a rack that scrolls. This starts a demo tower (and, for each age of the
// fixture's AGES — 4 min to 2 days — one with the long names of test/e2e/fixtures/long-names.js written into it at that
// age), opens the board and a deck in Chromium with its scroll bars drawn (Playwright hides them unless told not to), and
// says for every width × height × language what the human
// reads in the rack: each name and project whole, cut or hidden, the now-lines cut, the strips' heights, the header's
// tally and account band, sideways scroll and console errors; the same of the narrow layout at 390×844 and 720×1024. Then
// a few pages that are not the rack: the timeline's names, the jobs page's overlapping words, the deck's small
// targets. And what the rack's width costs the deck (P1): where every demo deck's first turn row starts on the first
// screen, beside the same deck of another checkout (--base) opened at the same moment — a wider rack narrows the deck,
// its title and chips wrap, and the flow drops. With --faces, the rack and the deck's head with the viewer's session faces
// off and on (D83), side by side: whether a face cuts a name or a project the strip shows whole without it, or grows a
// strip or the head, and how much of the now-line, the intent and the deck's line of facts it takes. The strip's face is
// drawn at every width of the widest layout, its own width threshold (styles.css) set aside: it is what the threshold is
// chosen from. Each page with faces on is also read with its faces put away in the same frame, so the clock cannot move
// what is compared: each strip's height, the boxes of its name, project, now-line and age, and the deck's head.
//
//   node test/measure/rack-widths.mjs [--repo <checkout>] [--base <checkout>] [--quick | --other | --decks | --faces] [--table] [--shots <dir>]
//   --repo <dir>   the towers of another checkout (`git archive <commit> | tar -x -C <dir>`), measured the same way:
//                  the page before and after a change, side by side
//   --base <dir>   the decks' first turn rows of <dir>'s demo tower too, each beside --repo's: how much lower each starts
//   --quick        widths 1024 1366 1536 only, height 633, the board only (and the decks at 1280 and 1366)
//   --other        only the pages that are not the rack, and the narrow layout
//   --decks        only the decks' first turn rows
//   --faces        only the rack (the demo's, and the long names' at each age) and the deck's head of the demo's first
//                  strip at FACE_WIDTHS × 737, each with faces off and on: what a face cuts, whether a strip or the head
//                  grows, and which boxes it moves
//   --table        a table per tower instead of the JSON document
//   --shots <dir>  a screenshot of the board at each width (height 633, ko)
//
// Run it under a scratch HOME and TMPDIR: the demo writes its fleet under the temporary directory and removes it when it
// stops. It reads nothing of the machine's own Claude Code. One JSON document on stdout (or the tables).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser } from '../e2e/browser.js';
import { writeLongNames, LONG_NAME, PAIR, LONG_IDS, AGES } from '../e2e/fixtures/long-names.js';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIDTHS = [981, 1024, 1199, 1200, 1280, 1366, 1536, 1599, 1600, 1920];
const HEIGHTS = [601, 633, 737];
const LOCALES = ['ko-KR', 'en-US'];
/** The narrow layout, below 981 px, where the rack is as wide as the window: a phone, and a window beside another. */
const NARROW = [[390, 844], [720, 1024]];
/** The widths measured again with the rail docked beside a deck (it starts closed below 1600 px). */
const RAIL_AT = [1200, 1366, 1599];
const DECK = '11111111-de00-4000-8000-000000000001';   // the demo's first strip, refund-api
/** The widths whose decks' first turn rows are measured: every width the rack is not at its widest, and 1440. */
const DECK_WIDTHS = [981, 1024, 1199, 1200, 1280, 1366, 1440, 1536, 1599];
/**
 * The widths the faces are measured at: the middle layouts from their first width (981 px), where the deck's head draws
 * one, and the widest (from 1600 px), where a strip may draw one too — its threshold, the widths below and above it, and
 * past 2091 px, where the rack stops growing.
 */
const FACE_WIDTHS = [981, 1024, 1366, 1600, 1680, 1760, 1800, 1840, 1920, 1999, 2048, 2560];
/** The id of the n-th demo session (src/demo/scenarios.js); the demo's decks are those of the board's strips and the tenth. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;

function args(argv) {
  const out = { repo: HERE, base: null, quick: false, other: false, decks: false, faces: false, table: false, shots: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo') out.repo = path.resolve(argv[++i]);
    else if (a === '--base') out.base = path.resolve(argv[++i]);
    else if (a === '--quick') out.quick = true;
    else if (a === '--other') out.other = true;
    else if (a === '--decks') out.decks = true;
    else if (a === '--faces') out.faces = true;
    else if (a === '--table') out.table = true;
    else if (a === '--shots') out.shots = path.resolve(argv[++i]);
    else throw new Error(`unexpected argument ${a} — usage: rack-widths.mjs [--repo <checkout>] [--base <checkout>] [--quick | --other | --decks | --faces] [--table] [--shots <dir>]`);
  }
  return out;
}

/** What the rack and the header show, read in the page. */
function readRack() {
  const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const over = (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  const stateOf = (el) => (!el ? 'absent' : !shown(el) || el.clientWidth < 1 ? 'hidden' : over(el) ? 'cut' : 'whole');
  /** The lines a box's text takes: the distinct tops of its line boxes. */
  const lines = (el) => {
    if (!shown(el)) return 0;
    const range = document.createRange();
    range.selectNodeContents(el);
    const box = el.getBoundingClientRect();
    return new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.top < box.bottom - 2).map((r) => Math.round(r.top))).size;
  };
  /** How many of an element's characters are drawn inside its box: on its last line, ahead of the ellipsis. */
  const visible = (el) => {
    const text = el.textContent;
    if (!over(el)) return text.length;
    const box = el.getBoundingClientRect();
    const chars = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.length; i += 1) {
        const r = document.createRange();
        r.setStart(node, i); r.setEnd(node, i + 1);
        chars.push(r.getBoundingClientRect());
      }
    }
    const inside = chars.filter((c) => c.bottom <= box.bottom + 1);
    const last = Math.max(...inside.map((c) => Math.round(c.top)));
    let n = 0;
    for (const c of chars) {
      if (c.bottom > box.bottom + 1 || c.right > box.right + 1 || (Math.round(c.top) === last && c.right > box.right - 14)) return n;
      n += 1;
    }
    return n;
  };
  const strips = [...document.querySelectorAll('.rack-pane a.strip')].filter(shown).map((s) => {
    const name = s.querySelector('.strip-call > b');
    const project = s.querySelector('.strip-call > span');
    const now = s.querySelector('.strip-now');
    const intent = s.querySelector('.strip-intent');
    const b = s.getBoundingClientRect();
    return {
      id: s.dataset.session, state: [...s.classList].find((c) => c.startsWith('st-')).slice(3), cocked: s.classList.contains('is-cocked'),
      name: name?.textContent ?? '', nameState: stateOf(name), nameLines: lines(name), nameShown: name ? visible(name) : 0,
      project: stateOf(project), now: stateOf(now), nowWidth: shown(now) ? Math.round(now.getBoundingClientRect().width) : 0, time: s.querySelector('.strip-time')?.textContent ?? '',
      intent: shown(intent), intentState: stateOf(intent), intentWidth: shown(intent) ? Math.round(intent.getBoundingClientRect().width) : 0,
      fuel: shown(s.querySelector('.fuel-bar')), height: Math.round(b.height),
      // the boxes a face must not move, to a hundredth of a pixel: the strip, the name, the project, the now-line, the age
      boxes: [s, name, project, now, s.querySelector('.strip-time')].map((el) => { if (!shown(el)) return null; const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 100) / 100); }),
      fuelAt: (() => { const bar = s.querySelector('.fuel-bar'); if (!shown(bar)) return 'none'; const r = bar.getBoundingClientRect(); return r.height <= 3.5 && b.bottom - r.bottom <= 4 ? 'edge' : 'side'; })(),
      flags: [...s.querySelectorAll('.strip-flags > .flag')].filter(shown).length,
    };
  });
  // Text drawn over other text in the rack: a flag or the gauge over the now-line or the name.
  const rect = (el) => el.getBoundingClientRect();
  const hits = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4;
  let overlaps = 0;
  let barOverText = 0;
  for (const s of document.querySelectorAll('.rack-pane a.strip')) {
    const side = [...s.querySelectorAll('.strip-flags > *, .strip-flags .fuel > span:not(.fuel-bar), .strip-time')].filter(shown).map(rect);
    // the glyphs drawn, line by line, clipped to their content box: an ellipsis ends where the content does, not in the
    // padding
    const text = [...s.querySelectorAll('.strip-now, .strip-intent, .strip-call > b')].filter(shown).flatMap((el) => {
      const outer = rect(el);
      const cs = getComputedStyle(el);
      const px = (p) => parseFloat(cs[p]) || 0;
      const box = { left: outer.left + px('borderLeftWidth') + px('paddingLeft'), right: outer.right - px('borderRightWidth') - px('paddingRight'), top: outer.top + px('borderTopWidth') + px('paddingTop'), bottom: outer.bottom - px('borderBottomWidth') - px('paddingBottom') };
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].map((r) => ({ left: Math.max(r.left, box.left), right: Math.min(r.right, box.right), top: Math.max(r.top, box.top), bottom: Math.min(r.bottom, box.bottom) })).filter((r) => r.right > r.left && r.bottom > r.top);
    });
    overlaps += side.reduce((n, a) => n + text.filter((b) => hits(a, b)).length, 0);
    // the gauge's bar where it has left the side (D79): a few px high, so any line box it touches counts
    const bar = s.querySelector('.strip-flags .fuel-bar');
    if (shown(bar)) { const a = rect(bar); barOverText += text.filter((b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5).length; }
  }
  const band = document.querySelector('.account-band');
  const tally = document.querySelector('.tally');
  const width = (sel) => { const el = document.querySelector(sel); return el && shown(el) ? Math.round(el.getBoundingClientRect().width) : 0; };
  return {
    form: document.querySelector('.app')?.className.match(/\bw-(xl|l|m|s)\b/)?.[1] ?? null,
    rack: width('.rack-pane'), rackInner: document.querySelector('.rack-pane')?.clientWidth ?? 0, deck: width('.deck-pane'), railWidth: width('.layout > .rail'),
    strips, overlaps, barOverText,
    head: Math.round(document.querySelector('.top').getBoundingClientRect().height),
    tally: tally && shown(tally) ? { width: Math.round(rect(tally).width), text: tally.innerText.replace(/\s+/g, ' ').trim() } : null,
    // the band's box, and the words drawn on its line: it drops whole groups, a group that does not fit goes below it (D70)
    band: band && shown(band) ? { shown: band.clientWidth, drawn: [...band.children].filter((g) => g.getBoundingClientRect().top < band.getBoundingClientRect().bottom - 1).map((g) => g.textContent).join(''), whole: band.textContent } : null,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    faces: [...document.querySelectorAll('.strip-face')].filter(shown).length,
  };
}

/** The pages that are not the rack: the timeline's names, words drawn over words on the jobs page, and the deck's
 *  targets smaller than 24 px that are not words inside a sentence. */
function readOther(kind) {
  const shown = (el) => !!el && el.getClientRects().length > 0;
  if (kind === 'timeline') {
    const names = [...document.querySelectorAll('.lanes .lane-name')].filter(shown);
    return { names: names.length, cut: names.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent) };
  }
  if (kind === 'jobs') {
    const boxes = [];
    for (const el of document.querySelectorAll('.fleet-jobs .job-basis')) {
      if (!shown(el)) continue;
      const a = el.getBoundingClientRect();
      const walker = document.createTreeWalker(el.closest('tr') ?? el.parentElement, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (el.contains(node) || !node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const b of range.getClientRects()) {
          const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (x > 2 && y > 2) boxes.push(`${el.textContent} ↔ ${node.textContent.trim().slice(0, 40)} (${Math.round(x)}×${Math.round(y)})`);
        }
      }
    }
    return { overlaps: boxes };
  }
  const small = [];
  for (const el of document.querySelectorAll('.deck-pane button, .deck-pane a[href], .deck-pane select, .deck-pane summary')) {
    if (!shown(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= 24 && r.height >= 24) continue;
    if (getComputedStyle(el).display === 'inline') continue;             // a link inside a sentence (WCAG 2.5.8's exception)
    small.push(`${el.className || el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 16)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
  }
  return { small };
}

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
}

/** The deck's head: its height, its title's, and how far its line of facts runs past its end (what is cut there). */
function readHead() {
  const h = document.querySelector('.deck .deck-head');
  const t = h?.querySelector('h1');
  const m = h?.querySelector('.deck-meta');
  return h ? { head: Math.round(h.getBoundingClientRect().height * 10) / 10, title: Math.round(t.getBoundingClientRect().height * 10) / 10, over: m ? m.scrollWidth - m.clientWidth : 0 } : null;
}

/**
 * The rack and the deck's head with the page's faces, then with them put away and back, in one frame (no render between,
 * so the clock moves nothing): { on, away }.
 */
const withAndWithout = `(() => {
  const read = () => ({ ...(${readRack.toString()})(), deckHead: (${readHead.toString()})() });
  const on = read();
  const faces = [...document.querySelectorAll('.strip-face, .deck-face')];
  const strips = [...document.querySelectorAll('.strip.has-face')];
  for (const f of faces) f.style.display = 'none';
  for (const s of strips) s.classList.remove('has-face');
  const away = read();
  for (const s of strips) s.classList.add('has-face');
  for (const f of faces) f.style.display = '';
  return { on, away };
})()`;

/** The rack (and the deck's head) as read, and with faces on, as read again with them put away in the same frame. */
async function readPage(page, face) {
  if (!face) return { ...(await page.evaluate(readRack)), deckHead: await page.evaluate(readHead) };
  const { on, away } = await page.evaluate(withAndWithout);
  return { ...on, away };
}

/** Every [width, height] of `widths` at each of `heights`. */
const sizesOf = (widths, heights) => heights.flatMap((h) => widths.map((w) => [w, h]));

/** Whether the page's faces are in: no place still waiting for its picture, and every picture drawn loaded. */
function facesIn() {
  const places = [...document.querySelectorAll('.strip-face, .deck-face')];
  return places.length > 0 && places.every((f) => f.tagName === 'IMG' && (f.getClientRects().length === 0 || (f.complete && f.naturalWidth > 0)));
}

async function measureTower(browser, url, { sizes, decks, shots, label, faces = [false] }) {
  const rows = [];
  for (const locale of LOCALES) for (const [width, height] of sizes) for (const face of faces) {
    const rails = decks && RAIL_AT.includes(width) ? [false, true] : [false];
    for (const rail of rails) {
      const context = await browser.newContext({ viewport: { width, height }, locale });
      const page = await context.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
      if (rail) await page.addInitScript(() => { try { localStorage.setItem('centaur.rail.l', '1'); } catch { /* no storage */ } });
      if (face) await page.addInitScript(() => { try { localStorage.setItem('centaur.faces', '1'); } catch { /* no storage */ } });
      await page.goto(url());
      await page.waitForSelector('.rack-pane a.strip', { timeout: 15_000 });
      // The strip's face at any width of the widest layout: its rules (the face, and the strip's column for it) again, out
      // of the @media that sets its threshold.
      if (face) {
        await page.evaluate(() => {
          const rules = [...document.styleSheets].flatMap((sheet) => { try { return [...sheet.cssRules]; } catch { return []; } });
          const inner = rules.filter((r) => r.conditionText?.includes('min-width')).flatMap((r) => [...r.cssRules]).filter((r) => /\.strip-face|\.has-face/.test(r.selectorText ?? ''));
          const sheet = document.head.appendChild(document.createElement('style')).sheet;
          for (const r of inner) sheet.insertRule(r.cssText, sheet.cssRules.length);
        });
      }
      // The faces' places come with the switch, their pictures with the kit: every place holds its picture, and each picture
      // drawn has loaded (one not drawn is not fetched, loading="lazy").
      if (face) await page.waitForFunction(facesIn, null, { timeout: 15_000 });
      await page.waitForTimeout(800);   // the overview, the account band and the timeline arrive after the first strips
      await settle(page);
      const at = { tower: label, locale: locale.slice(0, 2), width, height, rail, problems, ...(faces.length > 1 ? { faceOn: face } : {}) };
      if (!rail) rows.push({ ...at, view: 'board', ...(await readPage(page, face)) });
      if (shots && !rail && height === 633 && locale === 'ko-KR') await page.screenshot({ path: path.join(shots, `${label}-${width}.png`) });
      if (decks) {
        await page.evaluate((hash) => { location.hash = hash; }, `#/s/${DECK}`);
        await page.waitForSelector('.deck-pane .deck h1', { timeout: 15_000 });
        if (face) await page.waitForFunction(facesIn, null, { timeout: 15_000 });
        if (rail) await page.waitForSelector('.layout > .rail', { timeout: 15_000 });
        await settle(page);
        // the head, its title, and how far its line of facts runs past its end (what is cut there)
        rows.push({ ...at, view: 'deck', ...(await readPage(page, face)) });
      }
      await context.close();
    }
  }
  return rows;
}

async function measureOther(browser, url, widths) {
  const out = [];
  for (const locale of LOCALES) for (const width of widths) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale });
    const page = await context.newPage();
    await page.goto(url());
    await page.waitForSelector('.rack-pane a.strip', { timeout: 15_000 });
    const row = { locale: locale.slice(0, 2), width };
    for (const [kind, hash, ready] of [['timeline', '#/timeline', '.lanes .lane'], ['jobs', '#/jobs', '.fleet-jobs .job-basis'], ['deck', `#/s/${DECK}`, '.deck .meta-strip']]) {
      await page.evaluate((h) => { location.hash = h; }, hash);
      await page.waitForSelector(ready, { timeout: 15_000 });
      await page.waitForTimeout(500);
      await settle(page);
      row[kind] = await page.evaluate(readOther, kind);
    }
    out.push(row);
    await context.close();
  }
  return out;
}

/**
 * Where the open deck's first turn row starts, and what above it decides that: the deck's width, its head, title and
 * chips. Tops are the page's, not the window's (a deck may open scrolled, and the scroll follows the deck before it).
 */
function readFirstRow() {
  const box = (sel) => { const el = document.querySelector(sel); if (!el || !el.getClientRects().length) return null; const b = el.getBoundingClientRect(); return { top: Math.round((b.top + window.scrollY) * 10) / 10, height: Math.round(b.height * 10) / 10 }; };
  return {
    deck: Math.round(document.querySelector('.deck-pane')?.getBoundingClientRect().width ?? 0), rack: Math.round(document.querySelector('.rack-pane')?.getBoundingClientRect().width ?? 0),
    row: box('.flow .trow'), head: box('.deck .deck-head'), title: box('.deck .deck-head h1'), chips: box('.deck .meta-strip'), tools: box('.flow-tools'),
  };
}

/**
 * The first turn row of every demo deck in each tower of `towers` ([{label, url}]), the towers' pages opened side by side
 * at each width × height × language so their demos are read at the same moment. One row per tower, size, language, deck.
 */
async function measureFirstRows(browser, towers, sizes) {
  const rows = [];
  const one = async ({ label, url }, locale, width, height) => {
    const context = await browser.newContext({ viewport: { width, height }, locale });
    try {
      const page = await context.newPage();
      const problems = [];
      page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
      await page.goto(url());
      await page.waitForSelector('.rack-pane a.strip', { timeout: 15_000 });
      await page.waitForTimeout(800);   // the overview and the account band arrive after the first strips
      const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((el) => el.dataset.session));
      const out = [];
      for (const id of [...new Set([...ids, DEMO(10)])]) {
        await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
        await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow .trow'), id, { timeout: 15_000 });
        await page.waitForTimeout(300);
        await settle(page);
        out.push({ tower: label, locale: locale.slice(0, 2), width, height, deckId: id.slice(0, 8), ...(await page.evaluate(readFirstRow)), problems: problems.length });
      }
      return out;
    } finally { await context.close(); }
  };
  for (const locale of LOCALES) for (const [width, height] of sizes) {
    for (const got of await Promise.all(towers.map((tower) => one(tower, locale, width, height)))) rows.push(...got);
  }
  return rows;
}

/**
 * Each deck's first turn row beside the base's (the first tower's rows against the second's): how much lower it starts
 * (`drop`, px; negative is higher), with the deck's width and its head's height in both; and the worst drop per size.
 */
function firstRowDrops(rows, label, baseLabel) {
  const key = (r) => `${r.locale} ${r.width}×${r.height} ${r.deckId}`;
  const base = new Map(rows.filter((r) => r.tower === baseLabel).map((r) => [key(r), r]));
  const each = rows.filter((r) => r.tower === label).map((r) => {
    const b = base.get(key(r));
    const drop = r.row && b?.row ? Math.round((r.row.top - b.row.top) * 10) / 10 : null;
    return { at: key(r), drop, deck: `${b?.deck}→${r.deck}`, head: `${b?.head?.height}→${r.head?.height}`, chips: `${b?.chips?.height}→${r.chips?.height}`, row: `${b?.row?.top}→${r.row?.top}`, bottom: r.row ? Math.round(r.row.top + r.row.height) : null };
  });
  const worst = new Map();
  for (const e of each) {
    const at = e.at.split(' ').slice(0, 2).join(' ');
    const w = worst.get(at);
    if (!w || (e.drop ?? -Infinity) > (w.drop ?? -Infinity)) worst.set(at, { at, drop: e.drop, deck: e.at.split(' ')[2], over2: 0 });
  }
  for (const e of each) if (e.drop > 2) worst.get(e.at.split(' ').slice(0, 2).join(' ')).over2 += 1;
  return { each, worst: [...worst.values()] };
}

/**
 * The rack with faces beside the same rack without (rows measured with faceOn false and true at each size): the strips whose
 * name or project a face cuts or hides that were whole without it, the strips whose height changed, the now-lines and
 * intents it cuts and the least width it leaves them, and the deck's head: its height and how far its facts run past
 * their end.
 */
function facesAgainst(rows) {
  const key = (r) => `${r.tower} ${r.locale} ${r.width}×${r.height} ${r.view}${r.rail ? '+rail' : ''}`;
  const off = new Map(rows.filter((r) => r.faceOn === false).map((r) => [key(r), r]));
  return rows.filter((r) => r.faceOn === true).map((r) => {
    const b = off.get(key(r));
    const was = new Map(b.strips.map((s) => [s.id, s]));
    // whole, then cut, then hidden: a face makes a strip worse when its name or project goes down that order, or the name takes another line
    const rank = { whole: 2, cut: 1, hidden: 0, absent: 0 };
    const worse = r.strips.filter((s) => { const w = was.get(s.id); return w && (rank[s.nameState] < rank[w.nameState] || rank[s.project] < rank[w.project] || s.nameLines > w.nameLines); });
    const grew = r.strips.filter((s) => was.get(s.id) && was.get(s.id).height !== s.height);
    return {
      at: key(r), form: r.form, rack: r.rack, faces: r.faces, names: `${b.strips.filter((s) => s.nameState === 'cut').length}→${r.strips.filter((s) => s.nameState === 'cut').length} cut`,
      projects: `${b.strips.filter((s) => s.project === 'cut').length}→${r.strips.filter((s) => s.project === 'cut').length} cut`,
      worse: worse.map((s) => { const w = was.get(s.id); return `${s.name.slice(0, 24)}${s.nameState !== w.nameState ? ` name ${w.nameState}→${s.nameState}` : ''}${s.project !== w.project ? ` project ${w.project}→${s.project}` : ''}${s.nameLines > w.nameLines ? ' +line' : ''}`; }).join(', ') || '-',
      grew: grew.length,
      nowCut: `${b.strips.filter((s) => s.now === 'cut').length}→${r.strips.filter((s) => s.now === 'cut').length}`,
      nowMin: `${Math.min(...b.strips.map((s) => s.nowWidth))}→${Math.min(...r.strips.map((s) => s.nowWidth))}`,
      intentCut: `${b.strips.filter((s) => s.intentState === 'cut').length}→${r.strips.filter((s) => s.intentState === 'cut').length}`,
      head: r.deckHead && b.deckHead ? `${b.deckHead.head}→${r.deckHead.head} (title ${b.deckHead.title}→${r.deckHead.title}, facts over ${b.deckHead.over}→${r.deckHead.over})` : '-',
      // in the same frame, faces put away: the strips whose height or whose name, project, now-line or age box moved, and
      // whether the deck's head changed height
      moved: r.away ? r.strips.filter((s) => { const w = r.away.strips.find((x) => x.id === s.id); return !w || JSON.stringify(w.boxes) !== JSON.stringify(s.boxes); }).length : '-',
      headMoved: r.away && r.deckHead ? r.away.deckHead.head !== r.deckHead.head : '-',
      problems: r.problems.length + b.problems.length,
    };
  });
}

/** One line per measured page, the counts a human reads first. */
function summary(rows) {
  return rows.map((r) => {
    const count = (key, value) => r.strips.filter((s) => s[key] === value).length;
    const heights = [...new Set(r.strips.map((s) => `${s.cocked ? 'c' : ''}${s.height}`))].sort().join('/');
    return {
      at: `${r.tower} ${r.locale} ${r.width}×${r.height} ${r.view}${r.rail ? '+rail' : ''}`, form: r.form, rack: r.rack, inner: r.rackInner, deck: r.deck,
      names: `${count('nameState', 'whole')}/${count('nameState', 'cut')}/${count('nameState', 'hidden')}`, twoLines: r.strips.filter((s) => s.nameLines > 1).length,
      projects: `${count('project', 'whole')}/${count('project', 'cut')}/${count('project', 'hidden')}`, nowCut: count('now', 'cut'),
      nowMin: Math.min(...r.strips.map((s) => s.nowWidth)), heights, overlaps: r.overlaps, barOverText: r.barOverText ?? 0, sideways: r.sideways, problems: r.problems.length,
      gauge: [...new Set(r.strips.map((s) => s.fuelAt))].sort().join('/'),
      tally: r.tally?.width ?? 0, band: r.band ? `${r.band.shown}px ${r.band.drawn.length}/${r.band.whole.length}` : '-', head: r.head,
    };
  });
}

/** Whether each name of the long-name fleet is whole, and whether the pair can be told apart by what is drawn of them. */
function longNames(rows) {
  return rows.map((r) => {
    const of = (id) => r.strips.find((s) => s.id === id);
    const [a, b, long] = [of(LONG_IDS.a), of(LONG_IDS.b), of(LONG_IDS.long)];
    // Told apart: what is drawn of the two differs within what is drawn of both (not one a prefix of the other).
    const apart = (x, y) => {
      const [p, q] = [x.name.slice(0, x.nameShown), y.name.slice(0, y.nameShown)];
      for (let i = 0; i < Math.min(p.length, q.length); i += 1) if (p[i] !== q[i]) return true;
      return false;
    };
    return {
      at: `${r.locale} ${r.width}×${r.height} ${r.view}${r.rail ? '+rail' : ''}`, form: r.form, age: long?.time ?? '',
      long: long ? `${long.nameState} ${long.nameLines}L ${long.nameShown}/${LONG_NAME.length} ${long.height}px` : 'absent',
      pair: a && b ? `${a.nameState}/${b.nameState} ${a.nameLines}L/${b.nameLines}L ${a.nameShown}+${b.nameShown}/${PAIR[0].length} ${a.height}/${b.height}px` : 'absent',
      toldApart: !!(a && b) && apart(a, b) && a.nameLines <= 2 && b.nameLines <= 2,
    };
  });
}

function table(title, list) {
  if (!list.length) return '';
  const keys = Object.keys(list[0]);
  return [`\n## ${title}\n`, `| ${keys.join(' | ')} |`, `|${keys.map(() => '---').join('|')}|`, ...list.map((r) => `| ${keys.map((k) => String(r[k])).join(' | ')} |`)].join('\n');
}

async function main() {
  const o = args(process.argv.slice(2));
  const { runTower } = await import(pathToFileURL(path.join(o.repo, 'src/cli/tower.js')).href);
  const widths = o.quick ? [1024, 1366, 1536] : WIDTHS;
  const heights = o.quick ? [633] : HEIGHTS;
  if (o.shots) fs.mkdirSync(o.shots, { recursive: true });
  const browser = await launchBrowser({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  const demo = await runTower({ demo: true, port: 0, quiet: true });
  const longs = [];
  const base = o.base ? await (await import(pathToFileURL(path.join(o.base, 'src/cli/tower.js')).href)).runTower({ demo: true, port: 0, quiet: true }) : null;
  try {
    const only = o.other || o.decks;
    // a tower for each age the long names are read at, written that far back
    if (!only) {
      for (const age of AGES) {
        const tower = await runTower({ demo: true, port: 0, quiet: true });
        longs.push({ age, tower });
        writeLongNames(tower.index.roots[0], Date.now() - age.back);
        await tower.index.scan();
      }
    }
    if (o.faces) {
      // The faces only: the widest layout, each width with faces off and on; the demo's deck head too, and the long names
      // at every age (the age ends the now-line's row, which the strip's face column lies under).
      const sizes = sizesOf(FACE_WIDTHS, [737]);
      const report = { at: new Date().toISOString(), repo: o.repo, scrollbars: 'drawn', widths: FACE_WIDTHS, heights: [737], locales: LOCALES, stripFace: 'drawn at every width (threshold set aside)' };
      report.demo = await measureTower(browser, () => demo.url, { sizes, decks: true, label: 'demo', faces: [false, true] });
      report.long = [];
      for (const { age, tower } of longs) report.long.push(...await measureTower(browser, () => tower.url, { sizes, decks: false, label: `long-${age.en}`, faces: [false, true] }));
      report.faces = facesAgainst([...report.demo, ...report.long]);
      report.longFaces = longNames(report.long.filter((r) => r.faceOn));
      if (o.table) process.stdout.write(`${table('faces off → on', report.faces)}\n${table('long names with faces', report.longFaces)}\n`);
      else process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
      return;
    }
    const report = { at: new Date().toISOString(), repo: o.repo, base: o.base, scrollbars: 'drawn', widths, heights, locales: LOCALES };
    // The pages that are not the rack first, while the demo is fresh: its fleet moves on as the minutes pass, and the
    // running workflow whose row the jobs page is read on with it (read minutes later, the row said other words).
    report.other = o.quick || o.decks ? [] : await measureOther(browser, () => demo.url, [1024, 1366, 1920]);
    report.narrow = o.quick || o.decks ? [] : await measureTower(browser, () => demo.url, { sizes: NARROW, decks: false, label: 'narrow' });
    report.demo = only ? [] : await measureTower(browser, () => demo.url, { sizes: sizesOf(widths, heights), decks: !o.quick, shots: o.shots, label: 'demo' });
    report.long = [];
    for (const { age, tower } of longs) report.long.push(...await measureTower(browser, () => tower.url, { sizes: sizesOf(widths, o.quick ? heights : [633]), decks: !o.quick, shots: o.shots, label: `long-${age.en}` }));
    // The decks' first turn rows, this tower's beside the base's at the same moment.
    const towers = [{ label: 'repo', url: () => demo.url }, ...(base ? [{ label: 'base', url: () => base.url }] : [])];
    report.firstRows = o.other ? [] : await measureFirstRows(browser, towers, o.quick ? sizesOf([1280, 1366], [633]) : sizesOf(DECK_WIDTHS, HEIGHTS));
    report.firstRowDrops = base ? firstRowDrops(report.firstRows, 'repo', 'base') : null;
    report.summary = summary(report.demo);
    report.narrowSummary = summary(report.narrow);
    report.longSummary = longNames(report.long);
    if (o.table) {
      process.stdout.write(`${table('demo', report.summary)}\n${table('long names', report.longSummary)}\n${table('long names: the rack', summary(report.long))}\n${table('narrow', report.narrowSummary)}\n`);
      if (report.firstRowDrops) process.stdout.write(`${table('the decks\' first turn row against the base: the worst drop per size (px), and how many decks drop more than 2 px', report.firstRowDrops.worst)}\n`);
      for (const r of report.other) process.stdout.write(`\n${r.locale} ${r.width}: timeline cut ${r.timeline.cut.length}/${r.timeline.names} ${JSON.stringify(r.timeline.cut)} · jobs overlaps ${JSON.stringify(r.jobs.overlaps)} · deck small ${JSON.stringify(r.deck.small)}`);
      process.stdout.write('\n');
    } else process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
  } finally {
    await demo.stop();
    for (const { tower } of longs) await tower.stop();
    await base?.stop();
    await browser.close();
  }
}

await main();
