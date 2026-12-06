// End-to-end: one finished deck's first screen says each thing once (wave C, page density). The AI's report is in its
// words once — on the card beside the north star (UI-2, CHARTER P3) — and the status line and the turn pane refer to it;
// the review action is offered once, in the head; the card's "전체 보기" opens that turn in the Flow tab with its report
// whole. The head's branch mark is drawn, not left to whichever font has ⎇. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTower } from '../../src/cli/tower.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

/** The id of the n-th demo session (src/demo/scenarios.js): 5 is docs-site, finished; 10 is the sixty-turn day, idle. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const SIZES = [[1024, 768], [1366, 768], [1920, 1080]];
const WORDS = {
  'ko-KR': { seen: '확인함으로 표시', all: '전체 보기', state: '내 차례', tag: '보고', turn: (n) => `턴 ${n}` },
  'en-US': { seen: 'Mark as reviewed', all: 'Read all of it', state: 'Your turn', tag: 'Report', turn: (n) => `Turn ${n}` },
};

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/** A page on the demo tower; `app.url` is a fresh one-time link each time it is read. */
async function open(t, app, { width = 1366, height = 768, locale = 'ko-KR' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, seen };
}

async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow-panel .turn:not(.is-loading)'), id);
  await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
}

const lite = async (app, id) => (await fetch(`${app.base}/api/sessions/${id}/lite`, { headers: { 'x-centaur-token': app.token } })).json();

/** The report's first sentence, as the session wrote it. */
const firstSentence = (text) => text.split('\n').find((l) => l.trim()).replace(/^#+\s*/, '').split(/(?<=[.!?。])\s/)[0];

/**
 * What the deck shows on the first screen: each place a text node starting `probe` is painted (inside the window, and the
 * topmost thing at its first letters), and each control that marks the report reviewed that is on screen.
 */
const firstScreen = (page, probe, seenWords) => page.evaluate(({ probe, seenWords }) => {
  const deckEl = document.querySelector('.deck');
  const place = (el) => (el.closest('.statusline') ? 'status line' : el.closest('.latest-report') ? 'card' : el.closest('.flow-panel') ? 'turn pane'
    : el.closest('.deck-head') ? 'head' : 'deck');
  const painted = (range, node) => {
    const r = [...range.getClientRects()].find((x) => x.width > 0 && x.height > 0);
    if (!r || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
    const hit = document.elementFromPoint(r.left + Math.min(3, r.width / 2), r.top + r.height / 2);
    return !!hit && (node.parentElement.contains(hit) || hit.contains(node.parentElement));
  };
  const words = [];
  const walker = document.createTreeWalker(deckEl, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const at = n.data.indexOf(probe);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(n, at); range.setEnd(n, at + probe.length);
    if (painted(range, n)) words.push(place(n.parentElement));
  }
  const review = [...deckEl.querySelectorAll('button')].filter((b) => {
    const r = b.getBoundingClientRect();
    return b.textContent.trim() === seenWords && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0;
  }).map((b) => place(b));
  return { words, review };
}, { probe, seenWords });

test('a finished deck says its report in words once on the first screen — the card beside the north star — and offers its review once, in the head; the status line and the turn pane refer to it, at 1024, 1366 and 1920, in Korean and English', { timeout: 120_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(5);
  const last = (await lite(app, id)).story.last;
  const probe = firstSentence(last.final.text).slice(0, 16);
  const wrong = [];
  for (const locale of ['ko-KR', 'en-US']) {
    const w = WORDS[locale];
    for (const [width, height] of SIZES) {
      const at = `${locale} ${width}×${height}`;
      const { page, seen } = await open(t, app, { width, height, locale });
      await deck(page, id);
      const got = await firstScreen(page, probe, w.seen);
      if (JSON.stringify(got.words) !== JSON.stringify(['card'])) wrong.push(`${at}: the report's first sentence is painted in ${JSON.stringify(got.words)}, not once in the card`);
      if (JSON.stringify(got.review) !== JSON.stringify(['head'])) wrong.push(`${at}: "${w.seen}" is offered in ${JSON.stringify(got.review)}, not once in the head`);
      // The status line refers to the report: the state, the report's tag and its turn — the words a screen reader hears.
      const status = (await page.locator('.deck .statusline').innerText()).replace(/\s+/g, ' ');
      if (!(status.includes(w.state) && status.includes(w.tag) && status.includes(w.turn(last.n)))) wrong.push(`${at}: the status line says ${JSON.stringify(status)}, not the state, "${w.tag}" and "${w.turn(last.n)}"`);
      // The turn pane opens on that turn, its report first and folded to a reference with "전체 보기".
      const pane = await page.evaluate(() => {
        const body = document.querySelector('.flow-panel .turn .turn-body');
        const report = body?.querySelector('.report.is-top');
        return { first: !!report && body.firstElementChild === report, text: report?.innerText ?? null, buttons: [...(report?.querySelectorAll('button') ?? [])].map((b) => b.textContent.trim()) };
      });
      if (!pane.first) wrong.push(`${at}: the turn's report is not the first thing in its body`);
      if (pane.text === null || pane.text.includes(probe)) wrong.push(`${at}: the turn pane repeats the report: ${JSON.stringify(pane.text)}`);
      if (!pane.buttons.includes(w.all)) wrong.push(`${at}: the turn pane's report offers ${JSON.stringify(pane.buttons)}, not "${w.all}"`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${at}: no sideways scroll`);
      assert.deepEqual(seen.problems, []);
      await page.close();
    }
  }
  assert.deepEqual(wrong, []);
});

test('the card\'s "전체 보기" opens its turn in the Flow tab with the report whole, from another tab or another turn; the pane\'s own "전체 보기" opens it in place', { timeout: 60_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(10);
  const last = (await lite(app, id)).story.last;
  const probe = firstSentence(last.final.text).slice(0, 16);
  const { page, seen } = await open(t, app, { width: 1366, height: 768 });
  await deck(page, id);
  const card = page.locator('.deck-brief .latest-report');
  await card.waitFor();
  const paneReport = page.locator('.flow-panel .report.is-top');
  assert.equal((await paneReport.innerText()).includes(probe), false, 'folded to start with');
  // The pane's own button opens it where it is.
  await paneReport.locator('button', { hasText: '전체 보기' }).click();
  await page.waitForFunction((p) => document.querySelector('.flow-panel .report.is-top')?.innerText.includes(p), probe);
  // Another turn, then another tab: the card's button comes back to the last turn, whole, in view.
  await page.click('.flow-list .trow[data-turn="1"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="1"]:not(.is-loading)');
  await page.click('.tab:has-text("명령")');
  await page.waitForSelector('.tabpanel table');
  await card.locator('button', { hasText: '전체 보기' }).click();
  await page.waitForFunction(({ n, p }) => document.querySelector('.flow-panel .turn')?.dataset.turn === String(n)
    && document.querySelector('.flow-panel .report.is-top')?.innerText.includes(p), { n: last.n, p: probe });
  const box = await paneReport.evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight }; });
  assert.ok(box.top >= 0 && box.top < box.h, `the report is in view: ${JSON.stringify(box)}`);
  assert.equal(await page.locator('.flow-list .trow.is-selected').getAttribute('data-turn'), String(last.n));
  assert.deepEqual(seen.problems, []);
});

test('the deck head\'s branch mark is drawn as a branch, not left to a font: its text still reads "⎇ <branch>", and the glyph is the accessible name', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { width: 1366, height: 768 });
  await deck(page, DEMO(5));
  const meta = page.locator('.deck .deck-head .deck-meta');
  assert.match(await meta.innerText(), /docs-site ⎇ docs\/v2-spec/);
  const mark = await meta.evaluate((el) => {
    const branch = el.querySelector('.deck-branch');
    const svg = branch?.querySelector('svg');
    const glyph = [...(branch?.querySelectorAll('*') ?? [])].find((x) => x.children.length === 0 && x.textContent === '⎇');
    const box = (x) => { const r = x.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
    return { svg: svg ? { ...box(svg), hidden: svg.getAttribute('aria-hidden') } : null, glyph: glyph ? { ...box(glyph), hidden: glyph.closest('[aria-hidden="true"]') !== null } : null };
  });
  assert.ok(mark.svg && mark.svg.w >= 8 && mark.svg.h >= 8 && mark.svg.hidden === 'true', `an icon drawn beside the branch: ${JSON.stringify(mark)}`);
  assert.ok(mark.glyph && mark.glyph.w <= 1 && mark.glyph.h <= 1 && !mark.glyph.hidden, `⎇ kept as text for a screen reader, not painted: ${JSON.stringify(mark)}`);
  assert.deepEqual(seen.problems, []);
});
