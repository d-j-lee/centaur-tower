// End-to-end: the page's layout and keys of wave B (L7) — modal sheets that keep the keyboard (CLIWEB-4), the deck's id
// copy that says what happened (CLIWEB-10), the workspace's browse button (UI-15), the review keys and one Esc (UI-9), a
// long session opened at its latest turn with compactions folded (LS-7), the deck's chips (UI-6), the strip's now-line
// (UI-1), an empty prompt pool (UI-13) and the last report under the north star (UI-2). Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runTower } from '../../src/cli/tower.js';
import { watchPage, waitOrTell } from './page-watch.js';

const { chromium } = createRequire(import.meta.url)('playwright');

/** The id of the n-th demo session (see src/demo/scenarios.js); 10 is the sixty-turn day. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

async function open(t, app, { width = 1366, height = 768, permissions = [] } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'ko-KR', permissions });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, seen, context };
}

async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow .trow'), id);
}

/** Whether the focus is inside the open modal, and whether one is open. */
const focusState = (page) => page.evaluate(() => {
  const modal = document.querySelector('[aria-modal="true"]');
  return { open: !!modal, inside: !!modal && modal.contains(document.activeElement) };
});

// ── modal sheets keep the keyboard (CLIWEB-4) ──────────────────────────────────────────────────────

test('the key sheet, the info sheet, the connections sheet and the raw-record drawer keep the focus inside, close on Escape and give it back to their opener', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app);
  await deck(page, DEMO(10));
  const sheets = [
    ['key sheet', '.top-tools button[aria-label="키 목록"], .top-tools button:has-text("?")'],
    ['info sheet', '.deck-info'],
    ['connections', '.top-clients'],
    ['raw records', '.report-label button.linkish'],
  ];
  const wrong = [];
  for (const [what, opener] of sheets) {
    const button = page.locator(opener).first();
    await button.focus();
    await button.press('Enter');
    await page.waitForSelector('[aria-modal="true"]');
    for (let i = 0; i < 15; i += 1) {
      await page.keyboard.press('Tab');
      const s = await focusState(page);
      if (!s.inside) { wrong.push(`${what}: Tab ${i + 1} took the focus out`); break; }
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[aria-modal="true"]'), null, { timeout: 2000 }).catch(() => wrong.push(`${what}: Escape did not close it`));
    const back = await button.evaluate((el) => document.activeElement === el);
    if (!back) wrong.push(`${what}: the focus did not come back to its opener`);
    if (!(await page.evaluate(() => location.hash)).includes(DEMO(10))) wrong.push(`${what}: Escape also left the deck`);
    if (await focusState(page).then((s) => s.open)) { await page.keyboard.press('Escape'); }
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(seen.problems, []);
});

// ── the deck's id copy (CLIWEB-10) and the workspace's browse button (UI-15) ─────────────────────────

test('the deck\'s session-id copy says it copied, or that it could not, as every other copy does', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { permissions: ['clipboard-read', 'clipboard-write'] });
  await deck(page, DEMO(10));
  await page.locator('.deck-short').click();
  const said = page.locator('.deck-tools [role="status"]');
  await said.waitFor();
  assert.equal((await said.innerText()).trim(), '복사됨');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), DEMO(10));
  // No clipboard (http on another host, a tunnel): it says so.
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }); });
  await page.locator('.deck-short').click();
  await page.locator('.deck-tools [role="alert"]').waitFor();
  assert.match(await page.locator('.deck-tools [role="alert"]').innerText(), /복사하지 못했습니다/);
  assert.deepEqual(seen.problems, []);
});

test('the workspace tab\'s browse button reads "폴더 둘러보기 <project>" with a space between them', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app);
  await deck(page, DEMO(10));
  await page.locator('.tab', { hasText: '작업 공간' }).click();
  const browse = page.locator('.ws-browse');
  await browse.waitFor();
  assert.match(await browse.evaluate((el) => el.textContent), /^폴더 둘러보기 \S/);
  assert.deepEqual(seen.problems, []);
});

// ── a long session opens at its latest turn (LS-7) ──────────────────────────────────────────────────

test('a long session\'s turn list opens scrolled to the latest turn, not turn 1; the page itself does not move', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { width: 1366, height: 768 });
  await deck(page, DEMO(10));
  await page.waitForFunction(() => (document.querySelector('.flow-list')?.scrollTop ?? 0) > 0, null, { timeout: 3000 }).catch(() => {});
  const g = await page.evaluate(() => {
    const list = document.querySelector('.flow-list');
    const row = list.querySelector('.trow.is-selected');
    const a = list.getBoundingClientRect();
    const b = row.getBoundingClientRect();
    return { scrollTop: list.scrollTop, inside: b.top >= a.top && b.bottom <= a.bottom, n: row.dataset.turn ?? null, fold: row.dataset.fold ?? null, page: window.scrollY };
  });
  assert.ok(g.scrollTop > 0 && g.inside, `the selected (latest) turn is in the list's view: ${JSON.stringify(g)}`);
  // The latest turn, or the folded run of automatic turns that holds it.
  assert.ok(g.n === '60' || (g.fold !== null && Number(g.fold) <= 60), JSON.stringify(g));
  assert.equal(g.page, 0, 'only the list scrolled');
  assert.deepEqual(seen.problems, []);
});
