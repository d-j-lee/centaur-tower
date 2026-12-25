// End-to-end: the page at the widths the human works at. 1920×1080 and 1024×768, and between them the 1200–1599 px
// common display scales put screens at (1920 at 125% is 1536, at 150% 1280; 1366 at 100%), a maximized
// window 601–737 px high: 1440×900 here, and the rack at 1366 and 1536 with the scroll bars drawn, as Chromium draws
// them on Windows (D79; test/measure/rack-widths.mjs measures every width). What needs the human, the session's
// identity and facts and the flow of its work are on the first screen; the rack names every session whole without taking
// the deck's room, its context gauge giving way first; the rail is docked where there is room and a drawer where there is
// not; the keys work under a Korean input method; the info sheet, the meta strip's chips, the resume menu and a used
// link's message. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';
import { writeLongNames, LONG_IDS, LONG_NAME, PAIR, AGES } from './fixtures/long-names.js';
import { t as word, setLang } from '../../web/js/i18n.js';

const MIN = 60_000;
/** The id of the n-th demo session (see src/demo/scenarios.js). */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;
const SIZES = [[1920, 1080], [1440, 900], [1024, 768]];
/**
 * How much room to spare, in px, a comparison of laid-out widths asks for before it holds a wrap against the page: layout
 * places boxes at fractions of a pixel (1/64 px in Chromium), so a closer call than this is the layout's, not the rule's.
 */
const SPARE = 0.5;

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** A demo tower, as `centaur demo` starts it (one request at the gate: a one-line command), stopped when the test ends. */
async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/** A page in a fresh browser profile; anything that went wrong on it is collected. */
async function open(t, url, { prepare, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  if (prepare) await prepare(page);
  await page.goto(url);
  await waitOrTell(page, '.strip', seen);
  return { page, context, problems: seen.problems };
}

/** Goes to a session's deck by address and waits for its turn list. */
async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow .trow'), id);
}

/** Where things are on screen, rounded. */
const geometry = (page) => page.evaluate(() => {
  const box = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), width: Math.round(b.width), height: Math.round(b.height) }; };
  return {
    width: document.querySelector('.app')?.className.match(/\bw-(xl|l|m|s)\b/)?.[1] ?? null,
    flow: box('.flow'), row: box('.flow .trow'), deck: box('.deck-pane'), band: box('.dock'), chips: box('.meta-strip'),
    composer: !!document.querySelector('.deck-strip > .compose'),
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});

// ── the first screen ────────────────────────────────────────────────────────────────────────────

test('at 1920, 1440 and 1024: no sideways scroll; the first turn row is on the first screen, with one request at the gate at 1024 too; the flow starts by 420 px with one request at 1920; the deck is at least 760 px wide at 1024', async (t) => {
  const app = await start(t);
  assert.equal(app.desk.pendingApprovals().length, 1, 'one request at the gate');
  for (const [width, height] of SIZES) {
    const { page, problems } = await open(t, app.url, { viewport: { width, height } });
    const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((el) => el.dataset.session));
    assert.ok(ids.length >= 7, `the board's strips (${ids.length})`);
    let measured = 0;
    for (const id of [...ids, DEMO(10)]) {                     // and the sixty-turn day, opened from its address
      await deck(page, id);
      const g = await geometry(page);
      const what = `${width}×${height} ${id.slice(0, 8)} ${JSON.stringify(g)}`;
      assert.ok(g.sideways <= 0, `no sideways scroll: ${what}`);
      if (width >= 1200) {
        assert.ok(g.row.bottom <= height, `the first turn row is on the first screen: ${what}`);
        assert.ok(g.band.height <= 72, `the one-line request is one row: ${what}`);
      }
      // The composer opens by itself only for a session with directives waiting at the desk (they are listed in it).
      // A strip whose chips need two rows wraps rather than cut a figure (UI-6): one chip row more, 34 px.
      if (width === 1920 && !g.composer) { assert.ok(g.flow.top <= (g.chips.height > 40 ? 454 : 420), `the flow starts by 420 px (454 with two rows of chips): ${what}`); measured += 1; }
      if (width === 1024) {
        assert.equal(g.width, 'm');
        assert.ok(g.deck.width >= 760, `the deck is at least 760 px wide: ${what}`);
        // Below 1200 the request is the whole card (D19 reads it whole there): the first turn row is still all on the
        // first screen, under it, wherever the composer is closed.
        if (!g.composer) assert.ok(g.row.bottom <= height, `the whole first turn row is on the first screen: ${what}`);
      }
    }
    if (width === 1920) assert.ok(measured >= 7, `the flow's top was measured on ${measured} decks`);
    assert.deepEqual(problems, []);
  }
});

test('in English too, at 1920, 1440 and 1024: no sideways scroll, the deck at least 760 px wide at 1024, and the first screen as in Korean, except on the decks listed with what makes English longer there', { timeout: 180_000 }, async (t) => {
  const app = await start(t);
  assert.equal(app.desk.pendingApprovals().length, 1, 'one request at the gate');
  // Where the first screen falls short in English, measured on the demo decks: the list must be exactly what is short,
  // so a deck that falls short anew fails here, and so does one that no longer does, until it is struck off.
  const SHORT = {};
  // Within a few pixels of short, by the fonts: short or not, either passes, and the test says which. Since the shell
  // menu's options took their short names (9c6a82d), the head's actions fit on its first row beside the id and info
  // buttons at 1920 on decks 3 and 5, by about 5.6 px with the measuring container's two fallback fonts; actions 1.7%
  // wider take a second row and the flow starts at 461 px, past 454. The CI runners' fonts are wider: a1b833b's runs
  // put the flow at 461 px on ubuntu and 463 px on windows. The waiver is that cause and no other: a flow past its budget
  // on these decks passes only while the head's tools take a second row, and by no more than that row (37 px). Anything
  // else that pushes the flow down, and the first turn row, are held as on any other deck.
  const EDGE = {
    '1920×1080 33333333': "in the measuring container the head's actions fit its first row by about 5.6 px; on wider fonts the flow starts at about 461 px",
    '1920×1080 55555555': "in the measuring container the head's actions fit its first row by about 5.6 px; on wider fonts the flow starts at about 461 px",
  };
  const short = {};
  const edge = {};   // the edge decks whose flow starts past its budget
  /** One more reason `at` is short, beside any it already has. */
  const note = (at, why) => { short[at] = short[at] ? `${short[at]}; ${why}` : why; };
  for (const [width, height] of SIZES) {
    const { page, problems } = await open(t, app.url, { viewport: { width, height }, locale: 'en-US' });
    const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((el) => el.dataset.session));
    assert.ok(ids.length >= 7, `the board's strips (${ids.length})`);
    let measured = 0;
    for (const id of [...ids, DEMO(10)]) {
      await deck(page, id);
      const g = await geometry(page);
      const at = `${width}×${height} ${id.slice(0, 8)}`;
      const what = `${at} ${JSON.stringify(g)}`;
      assert.ok(g.sideways <= 0, `no sideways scroll: ${what}`);
      if (width >= 1200) {
        if (g.row.bottom > height) note(at, `the first turn row ends at ${g.row.bottom}`);
        assert.ok(g.band.height <= 72, `the one-line request is one row: ${what}`);
      }
      if (width === 1920 && !g.composer) {
        const budget = g.chips.height > 40 ? 454 : 420;
        const why = `the flow starts at ${g.flow.top} with ${g.chips.height > 40 ? 'two rows' : 'one row'} of chips`;
        // Rows of the head's tools as drawn: the id, the info button and the actions, which go to a second row when wider.
        const toolsRows = g.flow.top > budget && at in EDGE ? await page.evaluate(() => {
          const tools = document.querySelector('.deck .deck-tools');
          const items = tools ? [...tools.children].filter((el) => el.getBoundingClientRect().width > 0) : [];
          return items.map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top)
            .reduce((r, b) => (b.top >= r.bottom - 1 ? { n: r.n + 1, bottom: b.bottom } : { n: r.n, bottom: Math.max(r.bottom, b.bottom) }), { n: 0, bottom: -Infinity }).n;
        }) : 0;
        if (toolsRows >= 2 && g.flow.top <= budget + 37) edge[at] = `${why}, the head's tools on ${toolsRows} rows`;
        else if (g.flow.top > budget) note(at, toolsRows ? `${why}, the head's tools on ${toolsRows} row${toolsRows > 1 ? 's' : ''}` : why);
        measured += 1;
      }
      if (width === 1024) {
        assert.equal(g.width, 'm');
        assert.ok(g.deck.width >= 760, `the deck is at least 760 px wide: ${what}`);
        if (!g.composer && g.row.bottom > height) note(at, `the first turn row ends at ${g.row.bottom}`);
      }
    }
    if (width === 1920) assert.ok(measured >= 7, `the flow's top was measured on ${measured} decks`);
    assert.deepEqual(problems, []);
  }
  for (const at of Object.keys(EDGE)) {
    const said = [at in edge && `${edge[at]} (waived)`, at in short && short[at]].filter(Boolean).join('; ');
    t.diagnostic(`${at}: ${said ? `short, ${said}` : 'not short'} — ${EDGE[at]}`);
  }
  assert.deepEqual(Object.keys(short).sort(), Object.keys(SHORT).sort(), `short of the first screen in English: ${JSON.stringify(short)}`);
});

test('the deck head\'s tools never cover its title — "Mark as reviewed" is the deck\'s one review control — and its actions take a second row only when they do not fit on one with the shell menu at its narrowest, which at 1024 it gives way to (6em) before they wrap, at 1920, 1366 and 1024, in Korean and English, on every demo deck', { timeout: 180_000 }, async (t) => {
  const app = await start(t);
  const covered = [];
  const pinned = { 'ko-KR': 0, 'en-US': 0 };                // decks where the give-way was held at 1024
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [width, height] of [[1920, 1080], [1366, 768], [1024, 768]]) {
      const { page, problems } = await open(t, app.url, { viewport: { width, height }, locale });
      const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((el) => el.dataset.session));
      for (const id of [...ids, DEMO(10)]) {
        await deck(page, id);
        // Every line box of the title as drawn (the clamp hides what is past its second line) against every control in
        // the head's tools.
        const hits = await page.evaluate(() => {
          const h1 = document.querySelector('.deck .deck-head h1');
          const shown = h1.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(h1);
          const lines = [...range.getClientRects()].filter((r) => r.width > 0 && r.bottom <= shown.bottom + 1 && r.top >= shown.top - 1);
          const controls = [...document.querySelectorAll('.deck .deck-tools button, .deck .deck-tools select')].filter((el) => el.getBoundingClientRect().width > 0);
          const meet = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
          return controls.flatMap((el) => { const b = el.getBoundingClientRect(); return lines.some((r) => meet(r, b)) ? [el.textContent.trim() || el.tagName.toLowerCase()] : []; });
        });
        if (hits.length) covered.push(`${locale} ${width}×${height} ${id.slice(0, 8)}: ${JSON.stringify(hits)}`);
        // A second row of actions costs the first screen a line at 1024: the shell menu gives way first, so the actions
        // wrap only when the buttons and the menu at its narrowest (its min-width) do not fit in the tools' column. That
        // depends on the fonts (the CI runners' are wider), so what is held is the rule, not the count of rows. The widths
        // are compared as laid out, unrounded, and a wrap is held against the page only when the actions would have fit
        // with SPARE to spare: a closer call is the layout's fractions of a pixel, not the rule.
        const wrap = await page.evaluate(() => {
          // Rows as drawn: an item starts a row when it is below every item of the row before.
          const rowsOf = (els) => els.map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top)
            .reduce((r, b) => (b.top >= r.bottom - 1 ? { n: r.n + 1, bottom: b.bottom } : { n: r.n, bottom: Math.max(r.bottom, b.bottom) }), { n: 0, bottom: -Infinity }).n;
          const box = document.querySelector('.deck .deck-actions');
          if (!box) return null;
          const items = [...box.children].filter((el) => el.getBoundingClientRect().width > 0);
          const gap = parseFloat(getComputedStyle(box).columnGap) || 0;
          // (A menu with no min-width of its own cannot give way: it counts at the width it has.)
          const least = (el) => { const min = parseFloat(getComputedStyle(el).minWidth); return Number.isFinite(min) && min > 0 ? min : el.getBoundingClientRect().width; };
          const need = items.reduce((sum, el) => sum + (el.tagName === 'SELECT' ? least(el) : el.getBoundingClientRect().width), 0) + gap * (items.length - 1);
          const tools = box.parentElement;
          const cs = getComputedStyle(tools);
          const room = tools.getBoundingClientRect().width - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, k) => sum + parseFloat(cs[k]), 0);
          return { rows: rowsOf(items), need, room };
        });
        if (wrap && wrap.rows > 1 && wrap.need + SPARE <= wrap.room) covered.push(`${locale} ${width}×${height} ${id.slice(0, 8)}: the head's actions take ${wrap.rows} rows though they need ${wrap.need} px of ${wrap.room}`);
        // The give-way itself, held whatever the fonts: with the actions' room cut to what the buttons and the menu at
        // its narrowest by design (6em) need, and SPARE more, they still take one row. Without the give-way the menu keeps
        // its own width (up to 180 px) and the actions wrap, however wide the buttons are. (Where even that does not fit
        // in the tools' column, as wider fonts can make it on a deck with three actions, the cut is not made there.)
        if (width === 1024) {
          const cut = await page.evaluate((spare) => {
            const rowsOf = (els) => els.map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top)
              .reduce((r, b) => (b.top >= r.bottom - 1 ? { n: r.n + 1, bottom: b.bottom } : { n: r.n, bottom: Math.max(r.bottom, b.bottom) }), { n: 0, bottom: -Infinity }).n;
            const box = document.querySelector('.deck .deck-actions');
            if (!box) return null;
            const menu = box.querySelector('select.resume-shell');
            const items = [...box.children].filter((el) => el.getBoundingClientRect().width > 0);
            const gap = parseFloat(getComputedStyle(box).columnGap) || 0;
            const narrowest = 6 * parseFloat(getComputedStyle(menu).fontSize);
            const need = items.reduce((sum, el) => sum + (el === menu ? narrowest : el.getBoundingClientRect().width), 0) + gap * (items.length - 1);
            const tools = getComputedStyle(box.parentElement);
            const room = box.parentElement.getBoundingClientRect().width - ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, k) => sum + parseFloat(tools[k]), 0);
            if (need + spare > room) return null;
            const held = box.style.maxWidth;
            box.style.maxWidth = `${need + spare}px`;
            const got = { rows: rowsOf(items), menu: menu.getBoundingClientRect().width, need };
            box.style.maxWidth = held;
            return got;
          }, SPARE);
          if (cut) pinned[locale] += 1;
          if (cut && cut.rows !== 1) covered.push(`${locale} ${width}×${height} ${id.slice(0, 8)}: with ${cut.need + SPARE} px for the actions, which need ${cut.need} px with the shell menu at 6em, they take ${cut.rows} rows: the menu (${cut.menu} px) does not give way`);
        }
      }
      assert.deepEqual(problems, []);
      await page.close();
    }
  }
  assert.deepEqual(covered, []);
  assert.ok(pinned['ko-KR'] > 0 && pinned['en-US'] > 0, `the give-way was held at 1024 in both languages: ${JSON.stringify(pinned)}`);
});

test('wherever the shell menu gives way, it still shows what tells the chosen shell from the other three — bash, 7, 5.1, cmd — at 1024 in Korean and English on every demo deck, and its title is the shell\'s name in full', { timeout: 120_000 }, async (t) => {
  const app = await start(t);
  // What tells each shell from the other three, and its name in full: the shells keep their names in both languages.
  const TELLS = { posix: 'bash', pwsh: '7', powershell: '5.1', cmd: 'cmd' };
  const FULL = { posix: 'bash · zsh · Git Bash', pwsh: 'PowerShell 7', powershell: 'Windows PowerShell 5.1', cmd: 'cmd.exe' };
  const hidden = [];
  for (const locale of ['ko-KR', 'en-US']) {
    const { page, problems } = await open(t, app.url, { viewport: { width: 1024, height: 768 }, locale });
    const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((el) => el.dataset.session));
    for (const id of [...ids, DEMO(10)]) {
      await deck(page, id);
      for (const [shell, tells] of Object.entries(TELLS)) {
        await page.selectOption('.deck .deck-actions select.resume-shell', shell);
        await page.waitForFunction((s) => document.querySelector('.deck .deck-actions select.resume-shell')?.value === s, shell);
        // The label up to what tells it, and how wide the menu must be to show that much: a twin of the menu holding only
        // it, at the width it takes for itself (its padding, border and arrow with the text).
        const got = await page.evaluate((tell) => {
          const menu = document.querySelector('.deck .deck-actions select.resume-shell');
          const label = menu.selectedOptions[0]?.textContent ?? '';
          const at = label.indexOf(tell);
          const part = at < 0 ? null : label.slice(0, at + tell.length);
          const twin = menu.cloneNode(false);
          twin.append(Object.assign(document.createElement('option'), { textContent: part ?? label }));
          twin.style.cssText = 'position:absolute;visibility:hidden;flex:none;width:auto;min-width:0;max-width:none;left:0;top:0';
          menu.parentElement.append(twin);
          const needs = twin.getBoundingClientRect().width;
          twin.remove();
          return { label, part, needs, has: menu.getBoundingClientRect().width, title: menu.title };
        }, tells);
        const at = `${locale} ${id.slice(0, 8)} ${shell}`;
        if (got.part === null) hidden.push(`${at}: the menu says "${got.label}", without "${tells}"`);
        else if (got.has + SPARE < got.needs) hidden.push(`${at}: the menu (${got.has} px) cuts "${got.label}" before "${got.part}" ends (${got.needs} px)`);
        if (got.title !== FULL[shell]) hidden.push(`${at}: the menu's title is ${JSON.stringify(got.title)}, not "${FULL[shell]}"`);
      }
    }
    assert.deepEqual(problems, []);
    await page.close();
  }
  assert.deepEqual(hidden, []);
});

test('below 1600 px the closed composer is its pen and its n key (UI-6), in every layout but the widest; its words stay in its title, and at 1600 and above they are shown — except beside a docked rail, where the deck is as narrow as at 1366', async (t) => {
  const app = await start(t);
  for (const width of [1700, 1280, 1100, 1024, 980, 900, 700]) {
    const { page, problems } = await open(t, app.url, { viewport: { width, height: 800 } });
    await deck(page, DEMO(10));
    await page.waitForSelector('.deck-strip > .compose-closed');
    const measure = () => page.evaluate(() => {
      const closed = document.querySelector('.deck-strip > .compose-closed');
      const word = closed.querySelector('.compose-word').getBoundingClientRect();
      return {
        width: document.querySelector('.app').className.match(/\bw-(xl|l|m|s)\b/)?.[1] ?? null,
        word: Math.round(word.width), button: Math.round(closed.getBoundingClientRect().width), title: closed.title,
        pen: closed.textContent.includes('✎'), key: closed.querySelector('kbd')?.textContent ?? null,
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    let g = await measure();
    let what = `${width}px ${JSON.stringify(g)}`;
    assert.deepEqual([g.pen, g.key, g.title], [true, 'n', '이 세션에 지시 남기기'], `the pen, the key and the words in its title: ${what}`);
    if (width >= 1600) {
      assert.ok(await page.locator('.layout.has-rail').count(), `the rail docked by default: ${what}`);
      assert.ok(g.word <= 1 && g.button < 100, `beside the docked rail, the pen and the key only: ${what}`);
      await page.keyboard.press('Backslash');
      await page.waitForFunction(() => !document.querySelector('.layout.has-rail'));
      g = await measure();
      what = `${width}px, rail closed ${JSON.stringify(g)}`;
      assert.ok(g.word > 50, `the words are shown: ${what}`);
    } else assert.ok(g.word <= 1 && g.button < 100, `the pen and the key only: ${what}`);
    assert.ok(g.sideways <= 0, `no sideways scroll: ${what}`);
    assert.deepEqual(problems, []);
  }
});

// ── the rack at the widths people use (D79) ─────────────────────────────────────────────────────

/** A browser that draws its scroll bars, as Chromium does on Windows: a rack that scrolls is 15 px narrower inside. */
async function scrollBars(t) {
  const drawn = await launchBrowser({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => drawn.close());
  return drawn;
}

/**
 * The board in a browser that draws its scroll bars, its fonts loaded. `faces`: null leaves the default (on, D95); '0' turns
 * them off in this browser — D79's own baseline, which its invariants are checked in as well as with faces on.
 */
async function board(t, drawn, url, viewport, locale, faces = null) {
  const context = await drawn.newContext({ viewport, locale });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  if (faces !== null) await context.addInitScript((v) => { try { localStorage.setItem('centaur.faces', v); } catch { /* no storage */ } }, faces);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(url);
  await waitOrTell(page, '.strip', seen);
  await page.evaluate(() => document.fonts.ready);
  return { page, problems: seen.problems };
}

/** Each strip's name as the rack draws it: the lines it takes, and whether any of it is cut off or hidden. */
const rackNames = (page) => page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => {
  const b = s.querySelector('.strip-call > b');
  const box = b.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(b);
  const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.top < box.bottom - 2).map((r) => Math.round(r.top))).size;
  return { id: s.dataset.session, name: b.textContent, lines, shown: box.width > 1, cut: b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1 };
}));

test('an open composer keeps a field one can write in, at every width and in both languages: half the screen, a zoomed page, a phone, and beside a docked rail; Send goes under the field where there is no room beside it', async (t) => {
  const app = await start(t);
  const id = DEMO(2);
  const got = [];
  for (const lang of ['ko', 'en']) {
    const { page, problems } = await open(t, app.url, { viewport: { width: 1920, height: 900 } });
    await page.evaluate((l) => localStorage.setItem('centaur.lang', l), lang);
    await page.reload();
    await deck(page, id);
    await page.click('.compose-closed');
    await page.waitForSelector('.compose textarea');
    for (const width of [390, 540, 640, 683, 760, 960, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await frames(page);
      got.push({ lang, width, ...await page.evaluate(() => {
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        const c = box('.compose');
        const f = box('.compose textarea');
        const s = box('.compose-send');
        const inner = c.width - 26;   // its padding and frame
        const buttons = [...document.querySelectorAll('.compose-send .btn')].map((b) => b.getBoundingClientRect());
        return {
          field: Math.round(f.width), room: Math.round(inner), under: s.top >= f.bottom,
          // The page cuts what is too wide without a scroll bar, so the composer is held against the strip it stands in.
          out: c.right > box('.deck-strip').right + 1 || buttons.some((b) => b.right > c.right || b.left < c.left), sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      }) });
    }
    assert.deepEqual(problems, []);
  }
  assert.deepEqual(got.filter((g) => g.field < Math.min(g.room, 320) - 1), [], 'the field has 320 px, or all the room there is');
  assert.deepEqual(got.filter((g) => g.out || g.sideways > 0), [], 'nothing leaves the composer or the page');
  assert.deepEqual([...new Set(got.filter((g) => g.width === 1920).map((g) => g.under))], [false], 'where there is room Send stays beside the field, which costs no height');
});

test('the words of a waiting directive have 240 px or all the room there is, at every width and in both languages: its state and what it offers go under them', async (t) => {
  const app = await start(t);
  const text = '대비를 먼저 봐줘. 어두운 화면에서 범례와 축의 글자가 배경에 묻히지 않는지 확인하고, 묻히면 색을 바꿔줘.';
  // Every state a waiting one is in: held, for the turn's end, and at once — in a session no hook was seen from too, whose state is the longest.
  for (const [n, whens] of [[2, ['hold', 'turnEnd']], [7, ['now', 'turnEnd']]]) for (const when of whens) app.desk.queueDirective(DEMO(n), text, { when });
  const got = [];
  for (const lang of ['ko', 'en']) for (const n of [2, 7]) {
    const { page, problems } = await open(t, app.url, { viewport: { width: 1920, height: 900 } });
    await page.evaluate((l) => localStorage.setItem('centaur.lang', l), lang);
    await page.reload();
    await deck(page, DEMO(n));
    await page.waitForSelector('.compose .directives .body');
    for (const width of [390, 480, 600, 640, 760, 1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await frames(page);
      got.push(...await page.evaluate((at) => [...document.querySelectorAll('.compose .directives .body')].map((b) => ({
        ...at, body: Math.round(b.getBoundingClientRect().width), room: Math.round(b.closest('li').getBoundingClientRect().width), tall: Math.round(b.getBoundingClientRect().height),
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      })), { lang, n, width }));
    }
    assert.deepEqual(problems, []);
  }
  assert.equal(got.length, 2 * 8 * 4, 'every item was measured at every width');
  assert.deepEqual(got.filter((g) => g.body < Math.min(g.room, 240) - 1 || g.sideways > 0), []);
});

test('what a waiting directive offers, and a long north star\'s [more], are 24 px targets like the rest of the deck', async (t) => {
  const app = await start(t);
  const id = DEMO(2);
  app.desk.queueDirective(id, '차트 색 대비부터 확인해줘', { when: 'hold' });
  app.desk.setNorthStar(id, '키보드만으로 조작할 수 있어야 한다. '.repeat(20).trim());
  const { page } = await open(t, app.url, { viewport: { width: 700, height: 900 } });
  await deck(page, id);
  await page.click('.compose-closed, .compose h2');
  await page.waitForSelector('.item-act');
  await page.waitForSelector('.north-more');
  const targets = await page.evaluate(() => [...document.querySelectorAll('.item-act, .north-more')].map((el) => { const r = el.getBoundingClientRect(); return { what: el.textContent, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; }));
  assert.ok(targets.length >= 4, JSON.stringify(targets));
  assert.deepEqual(targets.filter((x) => x.w < 24 || x.h < 24), []);
});

test('the search field lets go: after Enter, and on Esc, the single keys are the page\'s again', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  const focused = () => page.evaluate(() => document.activeElement?.className ?? '');
  await page.keyboard.press('/');
  assert.match(await focused(), /search/);
  await page.keyboard.press('Escape');
  assert.doesNotMatch(await focused(), /search/, 'Esc leaves the field');
  assert.equal(await page.evaluate(() => location.hash.replace(/^#\/?$/, '')), '', 'and does nothing else');
  await page.keyboard.press('/');
  await page.keyboard.type('dashboard');
  // The Enter that ends a Hangul composition is the input method's, not the page's.
  await page.evaluate(() => { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })); });
  await frames(page);
  assert.deepEqual([await focused(), await page.evaluate(() => location.hash.includes('search'))].map((x) => (typeof x === 'string' ? /search/.test(x) : x)), [true, false], 'an Enter that ends a composition searches for nothing');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash === '#/search/dashboard');
  assert.doesNotMatch(await focused(), /search/, 'Enter hands the page back');
  await page.keyboard.press('t');
  await page.waitForFunction(() => location.hash === '#/timeline');
});

test('the rack at the widths people use — 1024, and 1366 and 1536 (1366 at 100%, 1920 at 125%) — names every demo session whole, in at most two lines, with the scroll bars drawn, in Korean and English, faces on (the default) and off; below 1600 the header counts each bay by its glyph and number, its word in the count\'s title and read out', { timeout: 180_000 }, async (t) => {
  const app = await start(t);
  const drawn = await scrollBars(t);
  const wrong = [];
  for (const faces of [null, '0'])
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [width, height] of [[1024, 633], [1366, 633], [1536, 737]]) {
      const { page, problems } = await board(t, drawn, app.url, { width, height }, locale, faces);
      if (faces === null && width >= 1200) await page.waitForSelector('.rack-pane .strip-face > img');
      const at = `${locale} ${width}×${height} faces ${faces ?? 'on'}`;
      const names = await rackNames(page);
      if (names.length < 7) wrong.push(`${at}: ${names.length} strips`);
      for (const n of names) if (!n.shown || n.cut || n.lines > 2) wrong.push(`${at}: ${JSON.stringify(n)}`);
      // The tally: each count's word is not drawn, and is in its title and in what a screen reader reads.
      const tally = await page.locator('.top .tally > span').evaluateAll((spans) => spans.map((s) => {
        const word = [...s.childNodes].find((n) => (n.nodeType === 3 && n.textContent.trim()) || (n.nodeType === 1 && !n.matches('.tally-glyph, b')));
        const drawnWidth = !word ? null : word.nodeType === 3 ? (() => { const r = document.createRange(); r.selectNodeContents(word); return r.getBoundingClientRect().width; })() : word.getBoundingClientRect().width;
        return { title: s.title, word: word?.textContent.trim() ?? '', drawn: drawnWidth === null ? null : drawnWidth > 1, read: s.innerText.replace(/\s+/g, ' ').trim() };
      }));
      if (tally.length !== 4) wrong.push(`${at}: ${tally.length} counts in the tally`);
      for (const c of tally) if (c.drawn !== false || !c.word || !c.title.includes(c.word) || !c.read.includes(c.word)) wrong.push(`${at}: the tally ${JSON.stringify(c)}`);
      assert.deepEqual(problems, [], at);
    }
  }
  assert.deepEqual(wrong, []);
});

test('names as a real fleet gives them — a 40-character name, and two that differ only in their last character — are whole in at most two lines at 1366 with the scroll bars drawn, in Korean and English, at the ages a fleet shows them (4 minutes to 2 days, the widest labels 10시간 and 25m among them), faces on (the default) and off, so the two are told apart (D79)', { timeout: 180_000 }, async (t) => {
  const drawn = await scrollBars(t);
  const ids = [LONG_IDS.long, LONG_IDS.a, LONG_IDS.b];
  const wrong = [];
  for (const age of AGES) {
    const app = await start(t);
    writeLongNames(app.index.roots[0], Date.now() - age.back);
    await app.index.scan();
    for (const faces of [null, '0'])
    for (const locale of ['ko-KR', 'en-US']) {
      const { page, problems } = await board(t, drawn, app.url, { width: 1366, height: 633 }, locale, faces);
      await page.locator(`.rack-pane a.strip[data-session="${LONG_IDS.b}"]`).waitFor();
      if (faces === null) await page.waitForSelector(`.rack-pane a.strip[data-session="${LONG_IDS.b}"] > .strip-face > img`);
      const at = `${locale} at ${age.ko} faces ${faces ?? 'on'}`;
      // the age the fixture was written for is the one the rack shows
      assert.equal(await page.locator(`.rack-pane a.strip[data-session="${LONG_IDS.long}"] .strip-time:visible`).textContent(), age[locale.slice(0, 2)], at);
      const names = await rackNames(page);
      const of = (id) => names.find((n) => n.id === id);
      assert.deepEqual(ids.map((id) => of(id)?.name), [LONG_NAME, ...PAIR], `${at}: ${JSON.stringify(names)}`);
      for (const n of ids.map(of)) if (n.cut || !n.shown || n.lines > 2) wrong.push(`${at}: ${JSON.stringify(n)}`);
      assert.deepEqual(problems, [], at);
    }
  }
  assert.deepEqual(wrong, [], 'each long name is whole, in two lines at most');
});

/** The labels the rack's age takes over a session's life (format.js ago), one digit and two, minutes, hours and days. */
const AGE_LABELS = { 'ko-KR': ['방금', '4분', '10분', '59분', '1시간', '10시간', '24시간', '2일', '30일'], 'en-US': ['now', '4m', '10m', '59m', '1h', '10h', '24h', '2d', '30d'] };

/** A working session that has said nothing yet — prompted, before its first tool or word: its now-line is empty. */
const QUIET = 'e0000091-de00-4000-8000-000000000091';
function writeQuiet(root, now = Date.now()) {
  const s = new FakeSession({ id: QUIET, cwd: '/work/shop-api', start: 0, branch: 'feat/quiet' })
    .prompt('결제 모듈을 리팩터링하고 부분 환불 엔드포인트를 더해주고 그 다음에 정산 내보내기의 커서를 스트리밍으로 바꾸고 문서까지 고쳐줘')
    .endAt(now - 3 * MIN);
  writeTree(root, [s]);
  // Busy in the registry, with a pid of its own: writeTree numbers its entries from 4100, which the demo's sessions hold.
  const at = Date.parse(s.records.at(-1).timestamp);
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sessions', '9191.json'), JSON.stringify({ pid: 9191, sessionId: QUIET, cwd: s.cwd, startedAt: at, version: s.version, kind: 'interactive', entrypoint: 'cli', name: 'feat/quiet', status: 'busy', updatedAt: at, statusUpdatedAt: at }));
}

/**
 * Sets every strip's age to each label in turn and reads, in the same task (the page draws nothing of its own in between),
 * each strip's height and its name's width, and what the now-line's row runs into: the age's glyphs over the name, the
 * project, the now-line, the intent or a mark, or out of its strip; the now-line's over the intent; the gauge's edge line
 * over any of them. From 981 px the age ends the now-line's row in its own width, 8 px after the now-line that takes the rest.
 */
const clockMoves = (page, labels, quiet) => page.evaluate(([labels, quiet]) => {
  const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const rect = (r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom });
  const cut = (a, b) => ({ l: Math.max(a.l, b.l), r: Math.min(a.r, b.r), t: Math.max(a.t, b.t), b: Math.min(a.b, b.b) });
  const hit = (a, b) => { const i = cut(a, b); return i.r - i.l > 0.5 && i.b - i.t > 0.5; };
  // the glyphs an element draws, line by line, clipped to its content box where it clips
  const glyphs = (el) => {
    if (!shown(el) || !el.textContent.trim()) return [];
    const cs = getComputedStyle(el);
    const o = el.getBoundingClientRect();
    const px = (p) => parseFloat(cs[p]) || 0;
    const box = cs.overflowX === 'hidden' ? { l: o.left + px('paddingLeft'), r: o.right - px('paddingRight'), t: o.top + px('paddingTop'), b: o.bottom - px('paddingBottom') } : null;
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].map(rect).map((r) => (box ? cut(r, box) : r)).filter((r) => r.r - r.l > 0.5 && r.b - r.t > 0.5);
  };
  const inRow = /\bw-(xl|l|m)\b/.test(document.querySelector('.app').className);
  const strips = [...document.querySelectorAll('.rack-pane a.strip')];
  const nameOf = (s) => s.querySelector('.strip-call > b').textContent;
  const read = () => strips.map((s) => `${Math.round(s.getBoundingClientRect().height * 10) / 10}/${Math.round(s.querySelector('.strip-call').getBoundingClientRect().width * 10) / 10}`);
  const runInto = (label) => strips.flatMap((s) => {
    const out = [];
    const ages = [...s.querySelectorAll('.strip-time')].filter(shown);
    if (ages.length !== 1) return [`"${label}" ${nameOf(s)}: ${ages.length} ages shown`];
    const age = glyphs(ages[0]);
    const strip = rect(s.getBoundingClientRect());
    const now = s.querySelector('.strip-now');
    const near = {
      name: glyphs(s.querySelector('.strip-call > b')), project: glyphs(s.querySelector('.strip-call > span')), 'now-line': glyphs(now), intent: glyphs(s.querySelector('.strip-intent')),
      mark: [...s.querySelectorAll('.strip-flags .flag, .strip-flags .fuel > span:not(.fuel-bar)')].filter(shown).map((f) => rect(f.getBoundingClientRect())),
    };
    for (const a of age) {
      if (a.l < strip.l - 0.5 || a.r > strip.r + 0.5 || a.t < strip.t - 0.5 || a.b > strip.b + 0.5) out.push('the age out of its strip');
      for (const [what, list] of Object.entries(near)) if (list.some((x) => hit(a, x))) out.push(`the age over the ${what}`);
    }
    if (near['now-line'].some((n) => near.intent.some((x) => hit(n, x)))) out.push('the now-line over the intent');
    const bar = s.querySelector('.fuel-bar');
    if (shown(bar) && getComputedStyle(bar).position === 'absolute') {
      const b = rect(bar.getBoundingClientRect());
      for (const [what, list] of Object.entries({ ...near, age })) if (list.some((x) => hit(b, x))) out.push(`the gauge's line over the ${what}`);
    }
    if (inRow && age.length) {
      const end = now.getBoundingClientRect().right - (parseFloat(getComputedStyle(now).paddingRight) || 0);
      const gap = age[0].l - end;
      if (gap < 7 || gap > 9) out.push(`the now-line ends ${Math.round(gap)} px before the age`);
    }
    return out.map((o) => `"${label}" ${nameOf(s)}: ${o}`);
  });
  const q = document.querySelector(`.rack-pane a.strip[data-session="${quiet}"]`);
  const before = read();
  const out = runInto('as drawn');
  for (const label of labels) {
    for (const el of document.querySelectorAll('.rack-pane .strip-time')) el.textContent = label;
    read().forEach((now, i) => { if (now !== before[i]) out.push(`"${label}" ${nameOf(strips[i])}: height/name ${before[i]} → ${now}`); });
    out.push(...runInto(label));
  }
  return { strips: strips.length, quiet: !!q && q.classList.contains('st-working') && q.querySelector('.strip-now').textContent === '', out };
}, [labels, quiet]);

test('the clock does not move the rack (D79): with every strip\'s age set to each label a session takes, from 방금 to 30일 (now to 30d), each strip is as high and its name as wide as before, and the now-line\'s row runs into nothing — from 981 px the age ends it in its own width, so only the now-line\'s ellipsis moves —, a working session that has said nothing yet among them, at 1920, 1366, 1024, 720 and 390 in Korean and English with the scroll bars drawn, from 981 px with a deck open too, faces on (the default) and off — only what happens to a session moves its strip', { timeout: 360_000 }, async (t) => {
  const app = await start(t);
  writeLongNames(app.index.roots[0]);
  writeQuiet(app.index.roots[0]);
  await app.index.scan();
  const drawn = await scrollBars(t);
  const wrong = [];
  for (const faces of [null, '0'])
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [width, height] of [[1920, 1080], [1366, 633], [1024, 633], [720, 1024], [390, 844]]) {
      const { page, problems } = await board(t, drawn, app.url, { width, height }, locale, faces);
      await page.locator(`.rack-pane a.strip[data-session="${LONG_IDS.b}"]`).waitFor();
      await page.locator(`.rack-pane a.strip[data-session="${QUIET}"]`).waitFor();
      if (faces === null && width >= 1200) await page.waitForSelector(`.rack-pane a.strip[data-session="${QUIET}"] > .strip-face > img`);
      for (const opened of width > 980 ? [null, DEMO(7)] : [null]) {
        if (opened) { await deck(page, opened); await frames(page); }
        const at = `${locale} ${width}${opened ? ' with a deck open' : ''} faces ${faces ?? 'on'}`;
        const moved = await clockMoves(page, AGE_LABELS[locale], QUIET);
        if (moved.strips < 11) wrong.push(`${at}: ${moved.strips} strips`);
        if (!moved.quiet) wrong.push(`${at}: the session that has said nothing yet is not a working strip with an empty now-line`);
        wrong.push(...moved.out.map((m) => `${at}: ${m}`));
      }
      assert.deepEqual(problems, [], `${locale} ${width}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the narrowest rack keeps what a strip there can show (D79): at 390 px a report with +n, ✎n and an evidence mark shows its mark and neither of the others, and the legend under the rack lists only the marks a strip there can show, no ✎ — the key sheet says where ✎ is then; at 1366 the same strip shows all three and the legend lists ✎, in Korean and English', { timeout: 120_000 }, async (t) => {
  const app = await start(t);
  const drawn = await scrollBars(t);
  const id = DEMO(5);                                   // docs-site: a report whose checks ran before its last change (△)
  const since = { turns: { human: 0, auto: { ci_review: 0, monitor: 0, restart: 0, task_done: 2, peer: 0, schedule: 0, other: 0 } }, compactions: 1,
    runsEnded: { completed: 0, failed: 0, killed: 0, lost: 0 }, filesChanged: 0, outbound: { push: 1, pr: 0 }, rateLimited: 0 };
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [width, height] of [[390, 844], [1366, 633]]) {
      const context = await drawn.newContext({ viewport: { width, height }, locale });
      t.after(() => context.close());
      context.setDefaultTimeout(8000);
      const page = await context.newPage();
      const seen = watchPage(page);
      // the overview gives the strip all three: the count of what happened since, a directive waiting, and its evidence
      await page.route('**/api/overview**', async (route) => {
        const response = await passOn(route);
        if (!response) return;
        const body = await bodyOf(response, route);
        if (!body) return;
        if (Array.isArray(body.sessions)) body.sessions = body.sessions.map((s) => (s.id === id ? { ...s, since, directivesPending: 2 } : s));
        await route.fulfill({ response, json: body });
      });
      await page.goto(app.url);
      await waitOrTell(page, '.strip', seen);
      const strip = page.locator(`.rack-pane a.strip[data-session="${id}"]`);
      await strip.locator('.flag.is-directive').waitFor({ state: 'attached' });
      const m = await page.evaluate((sid) => {
        const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
        const s = document.querySelector(`.rack-pane a.strip[data-session="${sid}"]`);
        return {
          since: shown(s.querySelector('.flag.is-since')), directive: shown(s.querySelector('.flag.is-directive')),
          marks: [...s.querySelectorAll('.flag[data-evidence]')].map((f) => shown(f)),
          legend: [...document.querySelectorAll('.rack-legend > span')].filter(shown).map((el) => el.textContent.trim()),
        };
      }, id);
      const at = `${locale} ${width}: ${JSON.stringify(m)}`;
      const narrow = width <= 560;
      assert.deepEqual([m.since, m.directive], [!narrow, !narrow], `+n and ✎n ${narrow ? 'leave the strip' : 'are on it'} — ${at}`);
      assert.ok(m.marks.length === 1 && m.marks.every(Boolean), `its evidence mark stays — ${at}`);
      assert.equal(m.legend.some((w) => w.startsWith('✎')), !narrow, `the legend lists ✎ only where a strip shows it — ${at}`);
      assert.ok(['△', '?', '✕'].every((g) => m.legend.some((w) => w.startsWith(g))), `the evidence marks are in the legend — ${at}`);
      if (narrow) {
        await page.keyboard.press('?');
        const guide = (await page.locator('.key-sheet .read-guide').innerText()).replace(/\s+/g, ' ');
        setLang(locale.slice(0, 2));
        const where = word('pg.read.directive');
        setLang('ko');
        assert.ok(guide.includes(where.replace(/\s+/g, ' ')), `the key sheet says where ✎ is at this width: ${guide}`);
      }
      assert.deepEqual(seen.problems, [], at);
    }
  }
});

/** The rack's widths the deck's first screen is laid out for (D79) — 280 px from 1200 px, beside a docked rail too, 240 px
 *  below — forced over the page's own. */
const RACK_BEFORE = '.app.w-l .layout { grid-template-columns: 280px minmax(0, 1fr) !important; } .app.w-l .layout.has-rail { grid-template-columns: 280px minmax(0, 1fr) 340px !important; } .app.w-m .layout { grid-template-columns: 240px minmax(0, 1fr) !important; }';

/** Two frames: whatever the page was about to draw has been drawn. */
const frames = (page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));

test('the rack gives a name its room without taking the deck\'s (P1, D79): at 1199×737, 1280×601 and 1366×633 in Korean and English with the scroll bars drawn, every demo deck\'s first turn row starts where it does with the rack at 280 px (240 px below 1200), within 2 px — a rack widened to 316–352 px narrowed the deck, its title and chips took another line and its flow dropped by up to 67 px', { timeout: 240_000 }, async (t) => {
  const app = await start(t);
  const drawn = await scrollBars(t);
  const wrong = [];
  // the row's place in the page, not in the window: a deck may open scrolled, and the old rack's shorter page clamps it
  const top = (page) => page.evaluate(() => document.querySelector('.flow .trow').getBoundingClientRect().top + window.scrollY);
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [width, height] of [[1199, 737], [1280, 601], [1366, 633]]) {
      const { page, problems } = await board(t, drawn, app.url, { width, height }, locale);
      const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((el) => el.dataset.session));
      for (const id of [...ids, DEMO(10)]) {
        await deck(page, id);
        await frames(page);
        const now = await top(page);
        const before = await page.addStyleTag({ content: RACK_BEFORE });
        await frames(page);
        const then = await top(page);
        await before.evaluate((el) => el.remove());
        await frames(page);
        const again = await top(page);
        // lower than with the old rack, and still lower once the old rack is gone again: the rack's doing, not a late arrival
        if (now - then > 2 && again - then > 2) wrong.push(`${locale} ${width}×${height} ${id.slice(0, 8)}: ${Math.round(now - then)} px lower`);
      }
      assert.deepEqual(problems, [], `${locale} ${width}×${height}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('beside a docked rail the deck keeps its 760 px with 20 px to spare for a scroll bar wider than Chromium\'s 15, at 1415 and 1440 with the scroll bars drawn', async (t) => {
  const app = await start(t);
  const drawn = await scrollBars(t);
  for (const width of [1415, 1440]) {
    const context = await drawn.newContext({ viewport: { width, height: 900 }, locale: 'ko-KR' });
    t.after(() => context.close());
    context.setDefaultTimeout(8000);
    await context.addInitScript(() => { try { localStorage.setItem('centaur.rail.l', '1'); } catch { /* no storage */ } });
    const page = await context.newPage();
    const seen = watchPage(page);
    await page.goto(app.url);
    await waitOrTell(page, '.strip', seen);
    await deck(page, DEMO(3));
    await page.waitForSelector('.layout.has-rail > .rail');
    const g = await geometry(page);
    const bar = await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth);
    assert.ok(bar >= 15, `the page's scroll bar is drawn (${bar} px)`);
    assert.ok(g.sideways <= 0 && g.deck.width >= 780, `${width}: the deck beside the rail is ${g.deck.width} px`);
    assert.deepEqual(seen.problems, []);
  }
});

test('where the rack is narrow the context gauge gives way first (D79): at 1366 and 1024 it leaves the strip\'s side for a thin bar along the strip\'s bottom edge that takes no height, its percentage in its title, and the side keeps the figure only from 70 % and only at 1366, as before; at 1920 it is in the side as before', async (t) => {
  const app = await start(t);
  const drawn = await scrollBars(t);
  for (const [width, height, form, opened] of [[1366, 633, 'l', null], [1366, 633, 'l', DEMO(7)], [1024, 633, 'm', DEMO(7)], [1920, 1080, 'xl', null]]) {
    const { page, problems } = await board(t, drawn, app.url, { width, height }, 'ko-KR');
    if (opened) await deck(page, opened);                     // the strips without their intent, one of them framed
    const read = () => page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => {
      const strip = s.getBoundingClientRect();
      const fuel = s.querySelector('.strip-side .fuel');
      const bar = s.querySelector('.strip-side .fuel-bar').getBoundingClientRect();
      const side = s.querySelector('.strip-side').getBoundingClientRect();
      // the line boxes of the name, the now-line and the intent that the bar touches
      const touched = [...s.querySelectorAll('.strip-call > b, .strip-now, .strip-intent')].filter((el) => el.getClientRects().length).flatMap((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return [...range.getClientRects()].filter((r) => Math.min(r.right, bar.right) - Math.max(r.left, bar.left) > 1 && Math.min(r.bottom, bar.bottom) - Math.max(r.top, bar.top) > 0.5).map(() => el.className);
      });
      return {
        id: s.dataset.session.slice(0, 8), pct: Number(/(\d+)\s*%/.exec(fuel.title)?.[1]), height: Math.round(strip.height * 10) / 10,
        bar: { h: bar.height, w: bar.width, fromBottom: Math.round((strip.bottom - bar.bottom) * 10) / 10, inSide: bar.left >= side.left - 1 && bar.right <= side.right + 1 && bar.bottom <= side.bottom + 1, touched },
        figure: [...fuel.children].filter((x) => !x.classList.contains('fuel-bar') && x.getClientRects().length).map((x) => x.textContent.trim()).join(''),
      };
    }));
    const strips = await read();
    const at = `${width}×${height}${opened ? ' with a deck open' : ''}`;
    assert.ok(strips.length >= 7 && strips.every((s) => Number.isFinite(s.pct)), `${at}: every gauge says its percentage in its title ${JSON.stringify(strips)}`);
    assert.ok(strips.some((s) => s.pct >= 70), `${at}: the demo has a gauge at 70 % or more`);
    for (const s of strips) {
      const what = `${at} ${JSON.stringify(s)}`;
      if (form === 'xl') {
        assert.ok(s.bar.inSide && s.bar.w >= 30, `in the side: ${what}`);
        assert.equal(s.figure, s.pct >= 70 ? `${s.pct}%` : '', `the figure from 70 %: ${what}`);
        continue;
      }
      assert.ok(!s.bar.inSide && s.bar.h > 0 && s.bar.h <= 3 && s.bar.fromBottom >= 0 && s.bar.fromBottom <= 4 && s.bar.w >= 100, `a thin bar along the strip's bottom edge, out of the side: ${what}`);
      assert.deepEqual(s.bar.touched, [], `under the words, not over them: ${what}`);
      assert.equal(s.figure, form === 'l' && s.pct >= 70 ? `${s.pct}%` : '', `the figure only from 70 % at l: ${what}`);
    }
    if (form !== 'xl') {
      // the bar takes no room: without it every strip is as high
      const tag = await page.addStyleTag({ content: '.strip-side .fuel-bar { display: none !important; }' });
      await frames(page);
      assert.deepEqual((await read()).map((s) => s.height), strips.map((s) => s.height), `${at}: the strips are as high without the bar`);
      await tag.evaluate((el) => el.remove());
    }
    assert.deepEqual(problems, [], at);
  }
});

test('at 1366 in English the timeline names every demo session whole; on the jobs page no basis runs over the words beside it ("journal (inferred)" in a column narrower than it); the deck\'s controls — the chips\' names, "Raw", "Edit", the Flow tab\'s filters — are at least 24 px each way (WCAG 2.5.8), the meta strip and the head as high as before, the filters a pixel clear of their row\'s edges', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1366, height: 768 }, locale: 'en-US' });
  await page.evaluate(() => { location.hash = '#/timeline'; });
  await page.waitForSelector('.lanes .lane');
  const cut = await page.locator('.lanes .lane-name').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
  assert.deepEqual(cut, [], 'no name cut in the timeline');
  await page.evaluate(() => { location.hash = '#/jobs'; });
  await page.waitForSelector('.fleet-jobs .job-basis');
  const over = await page.evaluate(() => [...document.querySelectorAll('.fleet-jobs .job-basis')].flatMap((el) => {
    const a = el.getBoundingClientRect();
    const hits = [];
    const walker = document.createTreeWalker(el.closest('tr'), NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (el.contains(node) || !node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const b of range.getClientRects()) {
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) hits.push(`${el.textContent} ↔ ${node.textContent.trim().slice(0, 30)}`);
      }
    }
    return hits;
  }));
  assert.deepEqual(over, [], 'no basis over the words beside it');
  await deck(page, DEMO(1));
  const small = await page.evaluate(() => [...document.querySelectorAll('.deck-pane button, .deck-pane a[href], .deck-pane select')]
    .filter((el) => el.getClientRects().length && getComputedStyle(el).display !== 'inline')
    .map((el) => { const r = el.getBoundingClientRect(); return { what: `${el.className} ${el.textContent.trim().slice(0, 16)}`, w: r.width, h: r.height }; })
    .filter((x) => x.w < 24 || x.h < 24));
  assert.deepEqual(small, [], 'every control of the deck is at least 24 px each way');
  // The Flow tab's filters stay a pixel inside their row, above and below: a pressed one's frame does not meet the list's
  // top rule or the row's own.
  const touching = await page.evaluate(() => {
    const row = document.querySelector('.flow-tools');
    const r = row.getBoundingClientRect();
    const rule = parseFloat(getComputedStyle(row).borderBottomWidth);
    return [...row.querySelectorAll('.ghost')].map((el) => { const b = el.getBoundingClientRect(); return { what: el.textContent, above: Math.round((b.top - r.top) * 100) / 100, below: Math.round((r.bottom - rule - b.bottom) * 100) / 100 }; })
      .filter((g) => g.above < 1 || g.below < 1);
  });
  assert.deepEqual(touching, [], 'the Flow tab\'s filters are a pixel clear of their row\'s edges');
  // The targets grew inside the room they had: the meta strip, the deck's head, the north star, the Flow tab's tools and
  // the first turn row are as high and where they were in the layout before the 24 px targets — the stylesheet's rules as
  // they were then: the declarations the 24 px rule added taken out (null), the one it changed set back.
  const heights = () => page.evaluate(() => ['.deck .meta-strip', '.deck .deck-head', '.deck .deck-brief', '.flow-tools', '.flow .trow'].map((sel) => {
    const el = document.querySelector(sel);
    return el ? `${sel} ${Math.round(el.getBoundingClientRect().height * 10) / 10} at ${Math.round(el.getBoundingClientRect().top * 10) / 10}` : `${sel} none`;
  }));
  const grown = await heights();
  const BEFORE = {
    '.gauge-key': { 'min-width': null, 'min-height': null },
    '.deck-pane button.linkish': { 'min-width': null, 'min-height': null, 'margin-block': null },
    '.flow-tools .ghost': { 'min-height': null, 'margin-block': null, 'padding-top': '1px', 'padding-bottom': '1px' },
  };
  const undone = await page.evaluate((before) => {
    const out = [];
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = [...sheet.cssRules]; } catch { continue; }
      for (const rule of rules) {
        const props = before[rule.selectorText];
        if (!props || !rule.style) continue;
        for (const [p, v] of Object.entries(props)) {
          if (!rule.style.getPropertyValue(p)) continue;
          if (v === null) rule.style.removeProperty(p); else rule.style.setProperty(p, v);
          out.push(`${rule.selectorText} ${p}`);
        }
      }
    }
    return out;
  }, BEFORE);
  assert.deepEqual(undone.sort(), Object.entries(BEFORE).flatMap(([sel, props]) => Object.keys(props).map((p) => `${sel} ${p}`)).sort(), 'every declaration the 24 px rule added or changed was found');
  await frames(page);
  assert.deepEqual(grown, await heights(), 'as high, and where they were');
  assert.deepEqual(problems, []);
});

// ── the rail ────────────────────────────────────────────────────────────────────────────────────

test('the rail: docked and open at 1920, closed with its badge in the deck header at 1440, a drawer at 1024; \\ toggles it and each width remembers', async (t) => {
  const app = await start(t);
  const rail = async (page) => page.evaluate(() => {
    const el = document.querySelector('.rail');
    return { shown: !!el, drawer: !!el?.classList.contains('is-drawer'), badge: !!document.querySelector('.deck-head .rail-badge'), docked: !!document.querySelector('.layout.has-rail') };
  });

  const wide = await open(t, app.url, { viewport: { width: 1920, height: 1080 } });
  await deck(wide.page, DEMO(3));
  assert.deepEqual(await rail(wide.page), { shown: true, drawer: false, badge: false, docked: true }, 'open and docked at 1920');
  await wide.page.keyboard.press('Backslash');
  await wide.page.waitForFunction(() => !document.querySelector('.rail'));
  assert.deepEqual(await rail(wide.page), { shown: false, drawer: false, badge: true, docked: false }, 'closed: the badge takes its place');
  await wide.page.reload();
  await deck(wide.page, DEMO(3));
  assert.deepEqual(await rail(wide.page), { shown: false, drawer: false, badge: true, docked: false }, 'remembered at this width');
  await wide.page.keyboard.press('Backslash');
  await wide.page.waitForSelector('.rail');
  assert.deepEqual(await rail(wide.page), { shown: true, drawer: false, badge: false, docked: true });

  const middle = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  await deck(middle.page, DEMO(3));
  assert.deepEqual(await rail(middle.page), { shown: false, drawer: false, badge: true, docked: false }, 'closed at 1440 until asked for');
  await middle.page.keyboard.press('Backslash');
  await middle.page.waitForSelector('.rail');
  assert.deepEqual(await rail(middle.page), { shown: true, drawer: false, badge: false, docked: true }, 'docked when opened');
  const layout = await geometry(middle.page);
  assert.ok(layout.sideways <= 0 && layout.deck.width >= 760, JSON.stringify(layout));

  const narrow = await open(t, app.url, { viewport: { width: 1024, height: 768 } });
  await deck(narrow.page, DEMO(3));
  assert.deepEqual(await rail(narrow.page), { shown: false, drawer: false, badge: true, docked: false });
  await narrow.page.keyboard.press('Backslash');
  await narrow.page.waitForSelector('.rail.is-drawer');
  assert.equal((await rail(narrow.page)).docked, false, 'over the deck, not beside it');
  await narrow.page.keyboard.press('Escape');
  await narrow.page.waitForFunction(() => !document.querySelector('.rail'));
  assert.match(await narrow.page.evaluate(() => location.hash), /#\/s\//, 'Escape closed the drawer, not the deck');
  await narrow.page.click('.deck-head .rail-badge');
  await narrow.page.waitForSelector('.rail.is-drawer');
  for (const x of [wide, middle, narrow]) assert.deepEqual(x.problems, []);
});

// ── keys under a Korean input method ────────────────────────────────────────────────────────────

test('a key pressed while a Korean input method composes (key "Process", the J key\'s code) moves the rack; so does the jamo the J key types', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  const order = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((el) => el.dataset.session));
  const press = (init) => page.evaluate((i) => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...i })), init);
  const at = () => page.evaluate(() => location.hash);
  await press({ key: 'Process', code: 'KeyJ', keyCode: 229 });
  await page.waitForFunction((h) => location.hash === h, `#/s/${order[0]}`);
  await press({ key: 'Process', code: 'KeyJ', keyCode: 229 });
  await page.waitForFunction((h) => location.hash === h, `#/s/${order[1]}`);
  await press({ key: 'ㅓ', code: 'KeyJ' });
  await page.waitForFunction((h) => location.hash === h, `#/s/${order[2]}`);
  await press({ key: 'ㅏ', code: 'KeyK' });
  await page.waitForFunction((h) => location.hash === h, `#/s/${order[1]}`);
  assert.equal(await at(), `#/s/${order[1]}`);
  // The deck's own keys read the same way: Process + Digit2 is the Reports tab.
  await page.waitForSelector('.deck .tab');
  await press({ key: 'Process', code: 'Digit2', keyCode: 229 });
  await page.waitForFunction(() => document.querySelector('.tab[aria-selected="true"]')?.innerText.startsWith('보고'));
  assert.deepEqual(problems, []);
});

// ── the info sheet and the meta strip ───────────────────────────────────────────────────────────

test('i opens the info sheet: full id, transcript path, size and lines, record errors, unknown formats, hook signals, mode, process, tokens, cost, thinking time, compactions, context window', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  await deck(page, DEMO(3));
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('i');
  const sheet = page.locator('.info-sheet[role="dialog"]');
  await sheet.waitFor();
  const fields = await sheet.locator('dt').allInnerTexts();
  for (const name of ['세션 id', '트랜스크립트', '크기', '레코드 오류', '모르는 형식', '훅 신호', '권한 모드', '프로세스', '토큰', '비용', '사고 시간', '압축', '컨텍스트 창']) {
    assert.ok(fields.includes(name), `${name} in ${JSON.stringify(fields)}`);
  }
  const value = (name) => sheet.locator('dt', { hasText: new RegExp(`^${name}$`) }).locator('xpath=following-sibling::dd[1]').innerText();
  assert.match(await value('세션 id'), new RegExp(DEMO(3)), 'the whole id, not its first eight characters');
  assert.match(await value('트랜스크립트'), new RegExp(`${DEMO(3)}\\.jsonl`));
  assert.match(await value('크기'), /^[\d,]+바이트 · [\d,]+줄$/);
  assert.match(await value('레코드 오류'), /없음/);
  assert.match(await value('프로세스'), /레지스트리|pid/);
  assert.match(await value('컨텍스트 창'), /보고된 크기|추정한 크기/);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.info-sheet'));
  assert.match(await page.evaluate(() => location.hash), new RegExp(DEMO(3)), 'Escape closed the sheet, not the deck');
  assert.deepEqual(problems, []);
});

test('the info sheet says the permission mode the session works under: the default one by its name, and after an approved plan the one its next call ran under, with the red badge of a loose one; "not recorded" only where nothing says it', async (t) => {
  const app = await start(t);
  const now = Date.now();
  const at = (n, mode) => new FakeSession({ id: EXTRA(n), cwd: `/work/mode-${n}`, start: now - 5 * MIN }).prompt(`task ${n}`, { mode });
  const plain = at(84, 'default').end('done');
  const planned = at(85, 'bypassPermissions').tool('EnterPlanMode', {}, { text: 'Entered plan mode.' })
    .tool('ExitPlanMode', { plan: '1. fix it' }, { text: 'User has approved your plan. You can now start coding.' }).say('Starting.');
  writeTree(app.index.roots[0], [plain, planned]);
  await app.index.scan();
  const { page, problems } = await open(t, app.url);
  const badge = page.locator('.deck .mode-badge');
  const mode = async () => {
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press('i');
    const said = await page.locator('.info-sheet dt', { hasText: /^권한 모드$/ }).locator('xpath=following-sibling::dd[1]').innerText();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.info-sheet'));
    return said;
  };
  await deck(page, plain.id);
  assert.deepEqual([await mode(), await badge.count()], [word('mode.default'), 0]);
  await deck(page, planned.id);
  assert.deepEqual([await mode(), await badge.count()], [word('pg.info.mode.none'), 0]);
  // The first call of the main turn after the approval, as the hook writes it down.
  app.state.appendEvent(planned.id, { event: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_after', mode: 'bypassPermissions' });
  await page.locator('.deck .mode-badge.is-alarm', { hasText: word('mode.bypassPermissions') }).waitFor();
  assert.equal(await mode(), word('mode.bypassPermissions'));
  assert.deepEqual(problems, []);
});

test('each chip of the meta strip opens what it sums up: context and verification in place, to-dos, changes, jobs and failed commands in their tab, cost in the info sheet', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, {
    // No demo session has ended with a cost yet: this one says it had.
    prepare: (p) => p.route(`**/api/sessions/${DEMO(2)}/lite*`, async (route) => {
      const response = await passOn(route);
      if (!response) return;
      const body = await bodyOf(response, route);
      if (!body) return;
      await route.fulfill({ response, json: { ...body, cost: { usd: 4.12 } } });
    }),
  });
  await deck(page, DEMO(2));
  const chips = await page.locator('.meta-strip .gauge-key').allInnerTexts();
  assert.deepEqual(chips, ['컨텍스트', '검증', '할 일', '변경', '작업', '도구 오류', '비용']);
  const chip = (name) => page.locator('.meta-strip .gauge-key', { hasText: new RegExp(`^${name}$`) });
  const tab = () => page.locator('.tab[aria-selected="true"]').innerText();

  await chip('컨텍스트').click();
  await page.waitForSelector('.chip-detail[data-detail="context"]');
  assert.match(await page.locator('.chip-detail').innerText(), /쓰고 있는 컨텍스트[\s\S]*컨텍스트 창/);
  assert.equal(await chip('컨텍스트').getAttribute('aria-expanded'), 'true');
  await chip('검증').click();
  await page.waitForSelector('.chip-detail[data-detail="evidence"]');
  assert.equal(await page.locator('.chip-detail').count(), 1, 'one detail at a time');
  await chip('검증').click();
  await page.waitForFunction(() => !document.querySelector('.chip-detail'));

  await chip('할 일').click();
  assert.match(await tab(), /^할 일/);
  assert.ok(await page.locator('.tabpanel .tasklist li').count() > 0);
  await chip('변경').click();
  assert.match(await tab(), /^작업 공간/);
  await chip('작업').click();
  assert.match(await tab(), /^에이전트·작업/);
  await chip('도구 오류').click();
  assert.match(await tab(), /^명령/);
  await page.waitForSelector('.tabpanel .filters');
  assert.match(await page.locator('.tabpanel .filters [aria-pressed="true"]').innerText(), /실패/);
  await chip('비용').click();
  await page.waitForSelector('.info-sheet');
  assert.match(await page.locator('.info-sheet').innerText(), /비용\s*\$4\.12/);
  assert.deepEqual(problems, []);
});

// ── the resume menu ─────────────────────────────────────────────────────────────────────────────

test('a context Claude Code measured whose count the transcript does not share: the chip and its detail say the percentage and the window, and no count', async (t) => {
  const app = await start(t);
  // While the status line speaks for a session the row's percentage is Claude Code's; where the transcript's count reads
  // otherwise the row carries none (src/core/metrics.js contextInfo).
  const { page, problems } = await open(t, app.url, {
    prepare: (p) => p.route(`**/api/sessions/${DEMO(2)}/lite*`, async (route) => {
      const response = await passOn(route);
      if (!response) return;
      const body = await bodyOf(response, route);
      if (!body) return;
      await route.fulfill({ response, json: { ...body, context: { tokens: null, window: 200_000, pct: 41, windowInferred: false, exact: true } } });
    }),
  });
  await deck(page, DEMO(2));
  const chip = page.locator('.meta-strip .gauge.is-context dd');
  await page.waitForFunction(() => /41%/.test(document.querySelector('.meta-strip .gauge.is-context dd')?.textContent ?? ''));
  assert.equal((await chip.innerText()).replace(/\s+/g, ' ').trim(), '41% 창 200k · Claude Code가 잰 사용률');
  await page.locator('.meta-strip .gauge-key', { hasText: /^컨텍스트$/ }).click();
  await page.waitForSelector('.chip-detail[data-detail="context"]');
  const detail = await page.locator('.chip-detail .info-list').innerText();
  assert.match(detail, /쓰고 있는 컨텍스트\s+창 200k · Claude Code가 잰 사용률 \(41%\)/);
  assert.match(detail, /컨텍스트 창\s+보고된 크기/);
  assert.deepEqual(problems, []);
});

test('the resume menu writes the line for the shell chosen — PowerShell 5.1, PowerShell 7, cmd.exe, bash — remembers it, and starts from the path\'s own kind', async (t) => {
  const app = await start(t);
  const now = Date.now();
  const at = (n, cwd) => new FakeSession({ id: EXTRA(n), cwd, start: 0, branch: `b${n}` }).prompt(`task ${n}`).end(`done ${n}`).endAt(now - n * MIN);
  writeTree(app.index.roots[0], [at(81, 'D:\\Work\\Kim Minsu\'s\\shop-api'), at(82, '/work/kim/shop api'), at(83, 'E:\\other\\app')]);
  await app.index.scan();
  const { page, problems } = await open(t, app.url, {
    prepare: (p) => p.addInitScript(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied.push(String(text)); } } });
    }),
  });
  const line = async () => {
    await page.locator('.deck-actions .btn').last().click();
    await page.waitForSelector('.resume-row .resume-box');
    return { copied: await page.evaluate(() => window.__copied.at(-1)), shown: await page.locator('.resume-row code').innerText(), note: await page.locator('.resume-row .resume-for').allInnerTexts() };
  };
  const id = EXTRA(81);
  await deck(page, id);
  assert.equal(await page.locator('select.resume-shell').inputValue(), 'powershell', 'a drive-letter path starts with Windows PowerShell');
  let got = await line();
  assert.deepEqual(got, { copied: `Set-Location -LiteralPath 'D:\\Work\\Kim Minsu''s\\shop-api'; claude --resume ${id}`, shown: got.copied, note: ['PowerShell 5.1 · 7용'] });
  await page.selectOption('select.resume-shell', 'cmd');
  got = await line();
  assert.deepEqual(got, { copied: `cd /d "D:\\Work\\Kim Minsu's\\shop-api" && claude --resume ${id}`, shown: got.copied, note: ['cmd.exe용'] });
  await page.selectOption('select.resume-shell', 'pwsh');
  got = await line();
  assert.equal(got.copied, `Set-Location -LiteralPath 'D:\\Work\\Kim Minsu''s\\shop-api'; claude --resume ${id}`);
  assert.deepEqual(got.note, ['PowerShell 7용']);
  await page.selectOption('select.resume-shell', 'cmd');

  // Another Windows path opens with the last choice for Windows paths; a POSIX path keeps its own.
  await deck(page, EXTRA(83));
  assert.equal(await page.locator('select.resume-shell').inputValue(), 'cmd', 'remembered for Windows paths');
  assert.equal((await line()).copied, `cd /d "E:\\other\\app" && claude --resume ${EXTRA(83)}`);
  await deck(page, EXTRA(82));
  assert.equal(await page.locator('select.resume-shell').inputValue(), 'posix');
  got = await line();
  assert.deepEqual([got.copied, got.note], [`cd '/work/kim/shop api' && claude --resume ${EXTRA(82)}`, []]);
  assert.deepEqual(problems, []);
});

// ── a used link ─────────────────────────────────────────────────────────────────────────────────

test('a link that was already used says so on the page, and how to get a new one', async (t) => {
  const app = await start(t);
  const link = app.url;
  const first = await open(t, link);
  assert.equal(await first.page.evaluate(() => document.documentElement.dataset.claim ?? null), null);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(link);
  await page.waitForSelector('.banner.is-claim');
  assert.match(await page.locator('.banner.is-claim').innerText(), /이미 쓰인 링크입니다[\s\S]*새 링크/);
  assert.equal(await page.locator('.strip').count(), 0, 'and nothing of the board is shown');
});
