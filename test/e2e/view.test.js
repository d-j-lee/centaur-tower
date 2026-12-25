// End-to-end, the head's view (D97): one popover in the place of 0.4.0's ◑ button, for the brightness (follow the system,
// light, dark) and the faces (D95). Light and dark set the page's data-theme and keep the choice; "follow the system"
// takes data-theme away and forgets it, so the page follows the system's scheme now and after a reload. The face switch
// turns the strips' faces off and on. Not modal: Esc, a click outside and the button again close it with the focus back
// on the button, and Esc closes the popover only — the deck behind it stays open. The head stays one line and the button
// takes no more room than the ◑ did, its word read out and never drawn (drawn from 1600 px, it cost the account's band
// whole groups), so the band keeps its groups. A snapshot's view has the brightness only. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const HOUR = 3600_000;

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/** What the health says of opening terminals (I4), where a test fixes it: the tower's own computer, its handler there. */
const LAUNCH = { local: true, platform: process.platform, handler: 'registered', off: false };

/**
 * A page on `app`; `account`, when given, is what the overview says of the account (the demo reports none); `launch`, when
 * given, what the health says of opening terminals (I4) — else the tower's own word.
 */
async function open(t, app, { width = 1366, height = 768, locale = 'ko-KR', colorScheme = 'light', account = null, hash = '', launch } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, locale, colorScheme });
  t.after(() => ctx.close());
  ctx.setDefaultTimeout(8000);
  const page = await ctx.newPage();
  const seen = watchPage(page);
  if (account) {
    await page.route('**/api/overview**', async (route) => {
      const res = await passOn(route);
      if (!res) return;
      const body = await bodyOf(res, route);
      if (!body) return;
      return route.fulfill({ response: res, json: { ...body, account } });
    });
  }
  if (launch !== undefined) {
    await page.route((u) => u.pathname === '/api/health', async (route) => {
      const res = await passOn(route);
      const body = res && await bodyOf(res, route);
      if (!body) return;
      return route.fulfill({ response: res, json: { ...body, launch } });
    });
  }
  await page.goto(app.url + (hash ? `&next=${hash}` : ''));
  await waitOrTell(page, '.strip', seen);
  return { page, ctx, seen };
}

const theme = (page) => page.evaluate(() => ({ attr: document.documentElement.dataset.theme ?? null, kept: localStorage.getItem('centaur.theme'), bg: getComputedStyle(document.body).backgroundColor }));
/**
 * The accent and its letters the dj theme sets in a mode (web/dj/theme.css, its bridge from dj-assets v0.7.1: D98): the
 * light root block, or the chosen-dark one.
 */
function themeAccent(mode) {
  const css = fs.readFileSync(new URL('../../web/dj/theme.css', import.meta.url), 'utf8');
  const block = mode === 'dark' ? css.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/)?.[1] : css.match(/(?:^|\n):root\s*\{([^}]*)\}/)?.[1];
  return ['--accent', '--accent-ink'].map((v) => block?.match(new RegExp(`${v}:\\s*([^;]+);`))?.[1].trim() ?? null);
}
/** The root's computed --ink and --accent / --accent-ink, the dj theme laid on (index.html links web/dj/theme.css). */
const inks = (page) => page.evaluate(() => { const c = getComputedStyle(document.documentElement); return ['--ink', '--accent', '--accent-ink'].map((v) => c.getPropertyValue(v).trim()); });
const focused = (page) => page.evaluate(() => document.activeElement?.className ?? '');

test('the view: the button opens a popover with the brightness and the faces; light and dark set data-theme and keep it, "follow the system" takes it away and forgets it, and a reload follows the choice', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { colorScheme: 'dark', launch: LAUNCH });
  const btn = page.locator('.top-tools .view-btn');
  assert.equal(await btn.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(await btn.getAttribute('aria-expanded'), 'false');
  assert.equal(await btn.getAttribute('aria-label'), '보기 — 밝기와 얼굴');
  await btn.click();
  await page.waitForSelector('.view-menu[role="dialog"]');
  assert.equal(await btn.getAttribute('aria-expanded'), 'true');
  // The brightness, the faces — and, where the tower says how terminals open (I4), the "same computer" switch (D89), off.
  assert.deepEqual(await page.locator('.view-menu .view-choice').allInnerTexts(), ['시스템을 따름', '밝게', '어둡게', '얼굴 보이기', '이 브라우저는 관제탑과 같은 컴퓨터에 있음']);
  assert.equal(await page.locator('.view-menu .view-local').isChecked(), false, 'the terminal links\' switch is off by default');
  assert.equal(await page.locator('.view-menu input[value="system"]').isChecked(), true, 'nothing stored: the system\'s');
  assert.equal(await page.locator('.view-menu .view-faces').isChecked(), true, 'faces on by default');
  const system = await theme(page);
  assert.deepEqual([system.attr, system.kept], [null, null]);

  await page.locator('.view-menu input[value="light"]').check();
  const light = await theme(page);
  assert.deepEqual([light.attr, light.kept], ['light', 'light']);
  assert.notEqual(light.bg, system.bg, 'the system is dark here: light changes the page');
  // The accent is the dj theme's own, mode by mode (its bridge sets --accent and --accent-ink: D98), not its ink.
  const [lightInk, ...lightAccent] = await inks(page);
  assert.ok(themeAccent('light').every(Boolean), 'the theme sets an accent');
  assert.deepEqual(lightAccent, themeAccent('light'), 'light: the theme\'s accent');
  assert.notEqual(lightAccent[0], lightInk);
  await page.locator('.view-menu input[value="dark"]').check();
  assert.deepEqual(Object.values(await theme(page)).slice(0, 2), ['dark', 'dark']);
  const [darkInk, ...darkAccent] = await inks(page);
  assert.notEqual(darkInk, lightInk);
  assert.deepEqual(darkAccent, themeAccent('dark'), 'dark: the theme\'s accent');
  await page.locator('.view-menu input[value="light"]').check();
  await page.locator('.view-menu input[value="system"]').check();
  const back = await theme(page);
  assert.deepEqual([back.attr, back.kept], [null, null], 'no data-theme, nothing kept');
  assert.equal(back.bg, system.bg, 'the page follows the system again, now');
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  assert.deepEqual(Object.values(await theme(page)).slice(0, 2), [null, null], 'and after a reload');
  await page.locator('.top-tools .view-btn').click();
  await page.locator('.view-menu input[value="dark"]').check();
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  assert.equal((await theme(page)).attr, 'dark', 'a kept choice is applied before paint (boot.js)');
  await page.locator('.top-tools .view-btn').click();
  assert.equal(await page.locator('.view-menu input[value="dark"]').isChecked(), true, 'the popover says the choice kept');
  assert.deepEqual(seen.problems, []);
});

test('the view\'s face switch turns the strips\' faces off and on, kept in this browser', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app);
  await page.waitForSelector('.rack-pane .strip-face > img');
  await page.locator('.top-tools .view-btn').click();
  await page.locator('.view-menu .view-faces').uncheck();
  await page.waitForFunction(() => !document.querySelector('.strip-face, .strip.has-face'));
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.faces')), '0');
  await page.locator('.view-menu .view-faces').check();
  await page.waitForSelector('.rack-pane .strip-face > img');
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.faces')), '1');
  assert.deepEqual(seen.problems, []);
});

test('the view is not modal: Esc, a click outside and the button again close it, the focus back on the button; Esc closes the popover only, and the open deck stays', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { hash: `/s/${DEMO(1)}` });
  await page.waitForSelector('.deck .deck-head');
  const btn = page.locator('.top-tools .view-btn');
  // Esc on the button, the popover open: the popover closes, the deck stays.
  await btn.click();
  await page.waitForSelector('.view-menu');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.view-menu', { state: 'detached' });
  assert.match(await focused(page), /view-btn/);
  assert.equal(await page.locator('.deck .deck-head').count(), 1, 'the deck is still open');
  assert.match(await page.evaluate(() => location.hash), /#\/s\//);
  // Esc on a choice inside it.
  await btn.click();
  await page.locator('.view-menu input[value="system"]').focus();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.view-menu', { state: 'detached' });
  assert.match(await focused(page), /view-btn/);
  assert.equal(await page.locator('.deck .deck-head').count(), 1, 'the deck is still open');
  // A second Esc, the popover closed, is the page's again.
  await page.keyboard.press('Escape');
  // A click outside, from inside the popover: closed, the focus back on the button.
  await btn.click();
  await page.locator('.view-menu .view-faces').focus();
  await page.mouse.click(700, 740);
  await page.waitForSelector('.view-menu', { state: 'detached' });
  // The button again.
  await btn.click();
  await page.waitForSelector('.view-menu');
  await btn.click();
  await page.waitForSelector('.view-menu', { state: 'detached' });
  assert.match(await focused(page), /view-btn/);
  // The keyboard alone: Tab from the button goes into the popover.
  await btn.press('Enter');
  await page.waitForSelector('.view-menu');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.view-menu')), true, 'Tab goes into the popover');
  assert.deepEqual(seen.problems, []);
});

test('the view holds the keyboard while it is open, wherever the focus is: Esc closes the popover only — after a click on its words too, which takes no focus — and the page\'s single keys (t, j, ?) stand down, so the deck and the view behind it stay', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { hash: `/s/${DEMO(1)}` });
  await page.waitForSelector('.deck .deck-head');
  const btn = page.locator('.top-tools .view-btn');
  const state = () => page.evaluate(() => ({
    hash: location.hash, popover: !!document.querySelector('.view-menu'), deck: !!document.querySelector('.deck .deck-head'),
    sheet: !!document.querySelector('.key-sheet'), active: document.activeElement?.tagName ?? null,
  }));
  // A click on the popover's words, its legend or its padding takes no focus: the focus falls to the page's body.
  for (const words of ['.view-menu p.muted', '.view-menu legend']) {
    await btn.click();
    await page.waitForSelector('.view-menu');
    await page.locator(words).first().click();
    const before = await state();
    assert.equal(before.active, 'BODY', `a click on ${words} leaves the focus on the body`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.view-menu', { state: 'detached' });
    const after = await state();
    assert.deepEqual([after.popover, after.deck, after.hash], [false, true, before.hash], `Esc after a click on ${words}: the popover closes, the deck stays`);
  }
  // The popover open with the focus on its button (where a click on it leaves the focus): the page's keys do nothing.
  await btn.click();
  await page.waitForSelector('.view-menu');
  const open0 = await state();
  for (const key of ['t', 'j', 'k', '?', '0', '\\']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(50);
    const now = await state();
    assert.deepEqual([now.hash, now.popover, now.sheet], [open0.hash, true, false], `${key} with the view open`);
  }
  // Closed, the keys are the page's again.
  await page.keyboard.press('Escape');
  await page.waitForSelector('.view-menu', { state: 'detached' });
  await page.keyboard.press('t');
  await page.waitForFunction(() => location.hash === '#/timeline');
  assert.deepEqual(seen.problems, []);
});

/** The head's rows and its view button: whether brand, tally and tools share one row, the button's width, whether its word is drawn. */
const head = (page) => page.evaluate(() => {
  const top = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
  const brand = top('.top .brand');
  const tools = top('.top .top-tools');
  const tally = top('.top .tally');
  const word = [...document.querySelectorAll('.top .view-btn span')].some((s) => s.getBoundingClientRect().width > 1 && !s.classList.contains('sr'));
  const centre = (r) => r.top + r.height / 2;
  return {
    oneRow: Math.abs(centre(brand) - centre(tools)) < 6 && Math.abs(centre(tally) - centre(tools)) < 6,
    button: Math.round(top('.top .view-btn').width * 10) / 10, word, wide: document.documentElement.scrollWidth, W: innerWidth,
  };
});

/** The account band's groups on its line. */
const bandGroups = (page) => page.evaluate(() => {
  const band = document.querySelector('.top .account-band');
  if (!band) return [];
  const b = band.getBoundingClientRect();
  return [...band.children].filter((g) => { const r = g.getBoundingClientRect(); return r.width > 0 && r.top < b.bottom - 1 && r.bottom > b.top + 1; }).map((g) => g.textContent);
});

test('the head stays one line and the view button is the ◑ alone at every width, as narrow as 0.4.0\'s (34 px), its word read out: the account\'s band keeps the groups it had beside the ◑ — in Korean and English, a band with a stop and known limits, and one with known limits', { timeout: 120_000 }, async (t) => {
  const app = await start(t);
  const now = Date.now();
  const account = { stopped: { type: 'five_hour', resetsAt: now + 2 * HOUR, sessionId: DEMO(1), observedAt: now - 60_000 },
    intake: { fiveHourPct: 92, fiveHourResetsAt: now + 2 * HOUR, sevenDayPct: 40, sevenDayResetsAt: now + 50 * HOUR, at: now - 30_000 } };
  const quiet = { stopped: null, intake: { fiveHourPct: 34, fiveHourResetsAt: now + 83 * 60_000, sevenDayPct: 12, sevenDayResetsAt: now + 3 * 86400_000, at: now } };
  const wrong = [];
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [what, acct] of [['stopped', account], ['known', quiet]]) {
      const { page, seen } = await open(t, app, { width: 1200, height: 768, locale, account: acct });
      await page.waitForSelector('.top .account-band');
      for (const width of [1200, 1280, 1366, 1536, 1600, 1680, 1760, 1919]) {
        await page.setViewportSize({ width, height: 768 });
        await page.waitForFunction((xl) => document.querySelector('.app')?.classList.contains(xl ? 'w-xl' : 'w-l'), width >= 1600);
        const h = await head(page);
        const at = `${locale} ${what} ${width}: ${JSON.stringify(h)}`;
        if (!h.oneRow || h.wide > h.W) wrong.push(`the head on one line: ${at}`);
        if (h.word || h.button > 34.5) wrong.push(`the ◑ alone, 34 px at most: ${at}`);
        // The band beside the view as beside 0.4.0's ◑: the same groups with the view's box swapped for a plain ◑ button.
        const shown = await bandGroups(page);
        await page.evaluate(() => {
          const view = document.querySelector('.top .view');
          const old = document.createElement('button');
          old.className = 'ghost view-was';
          const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          for (const [k, v] of [['viewBox', '0 0 16 16'], ['width', '14'], ['height', '14'], ['style', 'vertical-align:-2px']]) icon.setAttribute(k, v);
          old.append(icon);
          view.style.display = 'none';
          view.after(old);
        });
        const was = await bandGroups(page);
        await page.evaluate(() => { document.querySelector('.top .view-was').remove(); document.querySelector('.top .view').style.display = ''; });
        if (JSON.stringify(shown) !== JSON.stringify(was)) wrong.push(`the band's groups as beside 0.4.0's ◑: ${at} ${JSON.stringify({ shown, was })}`);
      }
      // What a screen reader reads: the word, at every width.
      assert.ok((await page.locator('.top .view-btn').innerText()).includes(locale === 'ko-KR' ? '보기' : 'View'), locale);
      assert.deepEqual(seen.problems, []);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the view\'s popover is inside the window, under its button and by the head, at every width a phone or a narrow window has, in Korean and English', async (t) => {
  const app = await start(t);
  const wrong = [];
  for (const locale of ['ko-KR', 'en-US']) {
    const { page, seen } = await open(t, app, { width: 320, height: 844, locale });
    await page.click('.top .view-btn');
    await page.waitForSelector('.view-menu');
    for (const width of [320, 360, 390, 430, 480, 560, 561, 640, 768, 980]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForFunction((w) => innerWidth === w, width);
      const at = await page.evaluate(() => {
        const [m, b, head] = ['.view-menu', '.view-btn', '.top'].map((s) => document.querySelector(s).getBoundingClientRect());
        return { left: Math.round(m.left), right: Math.round(m.right), top: Math.round(m.top), under: Math.round(b.bottom), head: Math.round(head.bottom), W: document.documentElement.clientWidth };
      });
      if (at.left < 0 || at.right > at.W || at.top < at.under || at.top > at.head + 10) wrong.push(`${locale} ${width}: ${JSON.stringify(at)}`);
    }
    assert.deepEqual(seen.problems, []);
  }
  assert.deepEqual(wrong, []);
});

test('the key sheet (?) reads the screen first, then the keys, and says where the view is changed; it explains a strip\'s face only where faces are drawn', async (t) => {
  const app = await start(t);
  for (const faces of [null, '0']) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'ko-KR' });
    t.after(() => ctx.close());
    if (faces) await ctx.addInitScript((v) => { try { localStorage.setItem('centaur.faces', v); } catch { /* no storage */ } }, faces);
    const page = await ctx.newPage();
    const seen = watchPage(page);
    await page.goto(app.url);
    await waitOrTell(page, '.strip', seen);
    if (!faces) await page.waitForSelector('.rack-pane .strip-face > img');
    // By its button, named for both things it opens on: how to read the screen, and the keys.
    await page.getByRole('button', { name: '도움말 · 화면 읽는 법과 키보드' }).click();
    await page.waitForSelector('.key-sheet .read-guide');
    assert.deepEqual(await page.locator('.key-sheet :is(h2, h3)').allInnerTexts(), ['도움말 · 화면 읽는 법과 키보드', '화면 읽는 법', '키보드']);
    const sheet = await page.evaluate(() => {
      const guide = document.querySelector('.key-sheet .read-guide');
      const keys = document.querySelector('.key-sheet .key-guide');
      return {
        guideFirst: !!(guide.compareDocumentPosition(keys) & Node.DOCUMENT_POSITION_FOLLOWING),
        view: document.querySelector('.key-sheet .key-view')?.textContent ?? null,
        face: !!document.querySelector('.key-sheet .read-face'), switch: !!document.querySelector('.key-sheet input[type="checkbox"]'),
      };
    });
    assert.deepEqual(sheet, { guideFirst: true, view: '밝기와 얼굴은 머리의 보기(◑)에서 바꿉니다.', face: !faces, switch: false }, `faces ${faces ?? 'on'}`);
    assert.deepEqual(seen.problems, []);
  }
});

test('a snapshot\'s view has the brightness only: no face switch, named for what it holds', async (t) => {
  const app = await start(t);
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'ko-KR' });
  t.after(() => ctx.close());
  const page = await ctx.newPage();
  const seen = watchPage(page);
  await page.goto(pathToFileURL(file).href);
  await waitOrTell(page, '.strip', seen);
  const btn = page.locator('.top-tools .view-btn');
  assert.equal(await btn.getAttribute('aria-label'), '보기 — 밝기');
  await btn.click();
  await page.waitForSelector('.view-menu');
  assert.deepEqual(await page.locator('.view-menu .view-choice').allInnerTexts(), ['시스템을 따름', '밝게', '어둡게']);
  assert.equal(await page.locator('.view-menu .view-local').count(), 0, 'no terminal links\' switch either: a snapshot opens no terminal (D89)');
  await page.locator('.view-menu input[value="dark"]').check();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  await page.waitForSelector('.key-sheet .key-view');
  assert.equal(await page.locator('.key-sheet .key-view').textContent(), '밝기는 머리의 보기(◑)에서 바꿉니다.', 'a snapshot has no face to switch');
  assert.deepEqual(seen.problems, []);
});
