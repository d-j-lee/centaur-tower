// End-to-end: one finished deck says each thing once (wave C, page density). The AI's report is said in its words once,
// whole: in the Flow tab's turn pane, which opens on the last turn with the report first (CHARTER P3). The status line
// refers to it by its turn — in place of its words, or after a signal the report does not say — and that turn is the
// button that opens it whole, in view, focused and announced as the report; nothing beside the north star repeats the
// turn or the verdict, so the north star has its row to itself. The review action is offered once, in the head. The
// head's branch mark is drawn, not left to whichever font has ⎇. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTower } from '../../src/cli/tower.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passOn } from './browser.js';

/**
 * The id of the n-th demo session (src/demo/scenarios.js): 5 is docs-site, finished with a report of two sentences; 3 is
 * data-pipeline, finished with one of four; 10 is the sixty-turn day, at rest.
 */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const SIZES = [[1024, 768], [1366, 768], [1920, 1080]];
const WORDS = {
  'ko-KR': { seen: '확인함으로 표시', all: '전체 보기', state: '내 차례', tag: '보고', turn: (n) => `턴 ${n}`, report: 'AI의 보고' },
  'en-US': { seen: 'Mark as reviewed', all: 'Read all of it', state: 'Your turn', tag: 'Report', turn: (n) => `Turn ${n}`, report: 'The AI\'s report' },
};

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/**
 * A page on the demo tower; `app.url` is a fresh one-time link each time it is read. band: 'folded' — the human folded
 * the request band before (the page keeps that choice), as below 1200 px the demo's one request opens it whole (D19).
 * edit(path, body) may change what the tower answered (a lite detail) before the page reads it.
 */
async function open(t, app, { width = 1366, height = 768, locale = 'ko-KR', band = null, edit = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  if (band === 'folded') await page.addInitScript(() => { localStorage.setItem('centaur.band', '0'); });
  if (edit) {
    await page.route((u) => u.pathname.startsWith('/api/') && !u.pathname.endsWith('/stream'), async (route) => {
      const res = await passOn(route);
      if (!res) return;
      const path = new URL(route.request().url()).pathname;
      let body;
      try { body = await res.json(); } catch { return route.fulfill({ response: res }); }
      return route.fulfill({ response: res, json: edit(path, body) ?? body });
    });
  }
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

/**
 * A lite detail whose last report is `text`, longer than the pane's eighteen lines, so "전체 보기" is all of it, its last
 * line too. With `more`, what else the tower answers for that session changes as well.
 */
const longReport = (id, text, more = (b) => b) => (path, body) => (path.endsWith(`${id}/lite`) && body?.story?.last?.final
  ? more({ ...body, story: { ...body.story, last: { ...body.story.last, final: { ...body.story.last.final, text } } } }) : null);
/** The last report made longer than eighteen lines, ending in a line the test looks for (END). */
const END = '끝 문장';
const lengthened = (text) => `${text}\n\n${Array.from({ length: 40 }, (_, i) => `- 항목 ${i + 1}: 문서 검토 결과를 하나씩 확인했습니다.`).join('\n')}\n\n${END}: 더 할 일은 없습니다.`;

/**
 * An element as Chromium hands it to a screen reader (its accessibility tree, over CDP): its role, its accessible name,
 * whether it has the focus.
 */
async function axOf(page, selector) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    const node = nodes[0] ?? {};
    return { role: node.role?.value ?? null, name: node.name?.value ?? null, focused: (node.properties ?? []).some((p) => p.name === 'focused' && p.value?.value === true) };
  } finally { await cdp.detach(); }
}

/**
 * The status line's turn has done what it says: the Flow tab shows turn n with its report whole (no clamp, its last line
 * drawn) and in view, the keyboard's focus on it — announced as the report, a region named by its label (not by the raw
 * record's button beside the label) — and its row selected in the list.
 */
async function arrivedWhole(page, n, how, locale = 'ko-KR') {
  await page.waitForFunction((turn) => document.querySelector('.flow-panel .turn')?.dataset.turn === String(turn)
    && !!document.querySelector('.flow-panel .report.is-top') && !document.querySelector('.flow-panel .report.is-top .md-more'), n);
  // The focus follows once the page has drawn the turn (an effect after the paint, two of them when the Flow tab is
  // drawn anew): it is waited for, a little, rather than read in the same frame as the turn appears.
  await page.waitForFunction(() => document.activeElement === document.querySelector('.flow-panel .report.is-top'), null, { timeout: 3000 }).catch(() => {});
  const box = await page.locator('.flow-panel .report.is-top').evaluate((el, end) => {
    const r = el.getBoundingClientRect();
    const last = [...el.querySelectorAll('.md p')].find((p) => p.textContent.includes(end));
    const e = last?.getBoundingClientRect();
    return { top: r.top, h: innerHeight, focused: el === document.activeElement, end: e && e.height > 0 ? Math.round(e.bottom - r.top) : null, clamped: el.querySelector('.md-wrap')?.classList.contains('is-clamped') };
  }, END);
  assert.ok(box.top >= 0 && box.top < box.h, `${how}: the report is in view: ${JSON.stringify(box)}`);
  assert.ok(box.focused, `${how}: the keyboard's focus is on the report`);
  assert.ok(box.end !== null && box.clamped === false, `${how}: the report whole, to its last line: ${JSON.stringify(box)}`);
  assert.deepEqual(await axOf(page, '.flow-panel .report.is-top'), { role: 'region', name: WORDS[locale].report, focused: true }, `${how}: a screen reader hears the report by its label`);
  assert.equal(await page.evaluate(() => document.querySelector('.flow-list .trow.is-selected')?.dataset.turn ?? null), String(n), `${how}: its row is shown and selected`);
}

/** The controls on the deck's status line, as a keyboard reaches them: their text and their tip. */
const statusControls = (page) => page.evaluate(() => [...document.querySelectorAll('.deck .statusline button, .deck .statusline a, .deck .statusline [tabindex]')]
  .map((el) => ({ text: el.textContent.replace(/\s+/g, ' ').trim(), title: el.getAttribute('title') })));

/** The report's first sentence, as the session wrote it. */
const firstSentence = (text) => text.split('\n').find((l) => l.trim()).replace(/^#+\s*/, '').split(/(?<=[.!?。])\s/)[0];
/** The report's sentences, as the session wrote them. */
const sentencesOf = (text) => text.replace(/\n+/g, ' ').split(/(?<=[.!?。])\s+/).map((x) => x.trim()).filter((x) => x.length >= 5);

/**
 * Where each probe is painted on the deck's first screen: a text node inside the deck holding it, inside the window and
 * inside every box that clips it, and the topmost thing at its first letters. Also each control on screen that marks
 * the report reviewed.
 */
const firstScreen = (page, probes, seenWords) => page.evaluate(({ probes, seenWords }) => {
  const deckEl = document.querySelector('.deck');
  const place = (el) => (el.closest('.statusline') ? 'status line' : el.closest('.deck-brief') ? 'beside the north star' : el.closest('.flow-panel') ? 'turn pane'
    : el.closest('.deck-head') ? 'head' : 'deck');
  const clipped = (r, el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const b = a.getBoundingClientRect();
      if (r.top < b.top - 1 || r.bottom > b.bottom + 1 || r.left < b.left - 1 || r.right > b.right + 1) return true;
    }
    return false;
  };
  const words = probes.map((probe) => {
    const places = [];
    const walker = document.createTreeWalker(deckEl, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = n.data.indexOf(probe);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(n, at); range.setEnd(n, at + probe.length);
      const rects = [...range.getClientRects()].filter((x) => x.width > 0 && x.height > 0);
      if (!rects.length || rects.some((r) => r.bottom > innerHeight || r.top < 0 || r.left < 0 || r.right > innerWidth || clipped(r, n.parentElement))) continue;
      const r = rects[0];
      const hit = document.elementFromPoint(r.left + Math.min(3, r.width / 2), r.top + r.height / 2);
      if (hit && (n.parentElement.contains(hit) || hit.contains(n.parentElement))) places.push(place(n.parentElement));
    }
    return places;
  });
  const review = [...deckEl.querySelectorAll('button')].filter((b) => {
    const r = b.getBoundingClientRect();
    return b.textContent.trim() === seenWords && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0;
  }).map((b) => place(b));
  return { words, review };
}, { probes, seenWords });

/**
 * The windows a deck is read in, and where its report must be said: once, in the turn pane. At 1024 the demo's request
 * at the gate opens whole (D19) and the report starts under the first screen; with the band folded, as the human may
 * fold it, the report is on it. Open or folded, nothing else on the first screen says its words.
 */
const WINDOWS = [
  ...SIZES.filter(([w]) => w > 1024).map(([width, height]) => ({ width, height, band: null, once: true })),
  { width: 1024, height: 768, band: 'folded', once: true },
  { width: 1024, height: 768, band: null, once: false },
];

test('a finished deck says its report in words once — in the turn pane, the report first — and offers its review once, in the head; the status line refers to it by its turn, a button, and nothing beside the north star repeats it, at 1024, 1366 and 1920, in Korean and English', { timeout: 120_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(5);
  const last = (await lite(app, id)).story.last;
  const probe = firstSentence(last.final.text).slice(0, 16);
  const wrong = [];
  for (const locale of ['ko-KR', 'en-US']) {
    const w = WORDS[locale];
    for (const { width, height, band, once } of WINDOWS) {
      const at = `${locale} ${width}×${height}${band ? ` (band ${band})` : ''}`;
      const { page, seen } = await open(t, app, { width, height, locale, band });
      await deck(page, id);
      const got = await firstScreen(page, [probe], w.seen);
      const places = got.words[0];
      if (once ? JSON.stringify(places) !== JSON.stringify(['turn pane']) : places.some((p) => p !== 'turn pane') || places.length > 1) {
        wrong.push(`${at}: the report's first sentence is painted in ${JSON.stringify(places)}, not ${once ? 'once in the turn pane' : 'at most once, in the turn pane'}`);
      }
      if (JSON.stringify(got.review) !== JSON.stringify(['head'])) wrong.push(`${at}: "${w.seen}" is offered in ${JSON.stringify(got.review)}, not once in the head`);
      // The status line refers to the report: the state, the report's tag and its turn — the words a screen reader hears.
      const status = (await page.locator('.deck .statusline').innerText()).replace(/\s+/g, ' ');
      if (!(status.includes(w.state) && status.includes(w.tag) && status.includes(w.turn(last.n))) || status.includes(probe)) wrong.push(`${at}: the status line says ${JSON.stringify(status)}, not the state, "${w.tag}" and "${w.turn(last.n)}" alone`);
      // The turn it names is the one control on the line: the button that opens the report whole ("전체 보기" as its tip).
      const ref = await page.evaluate(() => [...document.querySelectorAll('.deck .statusline button, .deck .statusline a, .deck .statusline [tabindex]')]
        .map((el) => ({ text: el.textContent.replace(/\s+/g, ' ').trim(), title: el.getAttribute('title') })));
      if (ref.length !== 1 || !ref[0].text.includes(w.turn(last.n)) || ref[0].title !== w.all) wrong.push(`${at}: the status line's controls are ${JSON.stringify(ref)}, not one button naming ${w.turn(last.n)} with the tip "${w.all}"`);
      // Beside the north star nothing repeats the turn or the verdict the status line and the chips say: the north star
      // has the row to itself.
      const brief = await page.evaluate(() => {
        const row = document.querySelector('.deck-brief');
        const north = row.querySelector('.north');
        return { children: [...row.children].map((el) => el.className), north: Math.round(north.getBoundingClientRect().width), row: Math.round(row.getBoundingClientRect().width) };
      });
      if (brief.children.length !== 1 || brief.north < brief.row - 1) wrong.push(`${at}: beside the north star ${JSON.stringify(brief)}, not the north star alone across the row`);
      // The turn pane opens on that turn, its report first and in its words.
      const pane = await page.evaluate(() => {
        const body = document.querySelector('.flow-panel .turn .turn-body');
        const report = body?.querySelector('.report.is-top');
        return { first: !!report && body.firstElementChild === report, text: report?.innerText ?? null };
      });
      if (!pane.first) wrong.push(`${at}: the turn's report is not the first thing in its body`);
      if (!pane.text?.includes(probe)) wrong.push(`${at}: the turn pane's report does not say it: ${JSON.stringify(pane.text)}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${at}: no sideways scroll`);
      assert.deepEqual(seen.problems, []);
      await page.close();
    }
  }
  assert.deepEqual(wrong, []);
});

test('a report of several sentences is said whole once on the deck\'s first screen — every sentence, its last one too, in the turn pane — at 1366 and 1920, and at 1024 with the request band folded, in Korean and English; nothing else on the first screen says any of it', { timeout: 120_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(3);
  const sentences = sentencesOf((await lite(app, id)).story.last.final.text);
  assert.ok(sentences.length >= 4, `a report of several sentences: ${JSON.stringify(sentences)}`);
  // Each sentence's first and last ten letters: the whole of it is drawn where both are.
  const probes = sentences.flatMap((x) => [x.slice(0, 10), x.slice(-10)]);
  const wrong = [];
  for (const locale of ['ko-KR', 'en-US']) {
    for (const { width, height, band, once } of WINDOWS) {
      const at = `${locale} ${width}×${height}${band ? ` (band ${band})` : ''}`;
      const { page, seen } = await open(t, app, { width, height, locale, band });
      await deck(page, id);
      const got = await firstScreen(page, probes, WORDS[locale].seen);
      got.words.forEach((places, i) => {
        const bad = once ? JSON.stringify(places) !== JSON.stringify(['turn pane']) : places.some((p) => p !== 'turn pane') || places.length > 1;
        if (bad) wrong.push(`${at}: ${JSON.stringify(probes[i])} is painted in ${JSON.stringify(places)}, not ${once ? 'once in the turn pane' : 'at most once, in the turn pane'}`);
      });
      assert.deepEqual(seen.problems, []);
      await page.close();
    }
  }
  assert.deepEqual(wrong, []);
});

test('the status line\'s turn opens it in the Flow tab with the report whole and in view, its row selected, from another turn of the Flow tab, from another tab and with human turns only on (which it turns off, the turn being one nobody typed); a session at rest names the report it refers to', { timeout: 60_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(10);
  const last = (await lite(app, id)).story.last;
  const probe = firstSentence(last.final.text).slice(0, 16);
  const { page, seen } = await open(t, app, { width: 1366, height: 768, edit: longReport(id, lengthened(last.final.text)) });
  await deck(page, id);
  // At rest, the status line still says that what it refers to is a report: the reason, then "보고 턴 60".
  const status = (await page.locator('.deck .statusline').innerText()).replace(/\s+/g, ' ');
  assert.ok(status.includes('쉬는 중') && status.includes(`보고 턴 ${last.n}`) && !status.includes(probe), `the status line names the report: ${JSON.stringify(status)}`);
  const ref = page.locator('.deck .statusline button', { hasText: `턴 ${last.n}` });
  await ref.waitFor();
  const paneReport = page.locator('.flow-panel .report.is-top');
  assert.ok((await paneReport.innerText()).includes(probe), 'the pane says the report');
  assert.equal(await paneReport.locator('.md-more').count(), 1, 'clamped to eighteen lines, with "더 보기", to start with');
  // Another turn in the Flow tab, the tab left as it is: the status line's turn comes back to the last turn, whole.
  await page.click('.flow-list .trow[data-turn="1"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="1"]:not(.is-loading)');
  await ref.click();
  await arrivedWhole(page, last.n, 'from turn 1');
  // Another turn, then another tab: the same.
  await page.click('.flow-list .trow[data-turn="1"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="1"]:not(.is-loading)');
  await page.click('.tab:has-text("명령")');
  await page.waitForSelector('.tabpanel table');
  await ref.click();
  await arrivedWhole(page, last.n, 'from the Commands tab');
  // Human turns only (h), the last turn one nobody typed: the list hides its row, so the filter is turned off and the row
  // is shown, selected.
  await page.click('.flow-list .trow[data-turn="1"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="1"]:not(.is-loading)');
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('h');
  const humanOnly = page.locator('.flow-tools button', { hasText: '사람 턴만' });
  await page.waitForFunction(() => document.querySelector('.flow-tools button[aria-pressed="true"]')?.textContent.includes('사람 턴만'));
  assert.equal(await page.locator(`.flow-list .trow[data-turn="${last.n}"]`).count(), 0, `with h on, the list hides turn ${last.n}, which nobody typed`);
  await ref.click();
  await arrivedWhole(page, last.n, 'with human turns only');
  assert.equal(await humanOnly.getAttribute('aria-pressed'), 'false', 'the filter that hid the turn is off');
  assert.deepEqual(seen.problems, []);
});

test('a finished turn whose status line tells a signal — failing checks, a stop by a usage limit — keeps the signal in its own words and adds the report\'s turn after it, the line\'s one control, which opens the report whole with the focus on it, from another tab, in Korean and English', { timeout: 90_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(5);
  const last = (await lite(app, id)).story.last;
  const until = Date.now() + 45 * 60_000;
  // What the demo deck does not make: its checks failing, or a usage limit that stopped it, after a turn with a report.
  const SIGNALS = {
    failing: {
      words: { 'ko-KR': ['실패 중', 'npm test'], 'en-US': ['Failing', 'npm test'] },
      edit: (b) => ({ ...b, evidence: { ...b.evidence, state: 'failing' }, attention: [{ code: 'failing', level: 2, since: b.status.since, text: 'npm test' }] }),
    },
    rate_limited: {
      words: { 'ko-KR': ['사용 한도로 멈춤'], 'en-US': ['Stopped by a usage limit'] },
      edit: (b) => ({ ...b, status: { ...b.status, reason: 'rate_limited', until }, attention: [{ code: 'rate_limited', level: 2, since: b.status.since, until }] }),
    },
  };
  const REPORT = { 'ko-KR': (n) => `보고 턴 ${n}`, 'en-US': (n) => `report of turn ${n}` };
  const TAB = { 'ko-KR': '명령', 'en-US': 'Commands' };
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [code, signal] of Object.entries(SIGNALS)) {
      const how = `${locale} ${code}`;
      const { page, seen } = await open(t, app, { width: 1366, height: 768, locale, edit: longReport(id, lengthened(last.final.text), signal.edit) });
      await deck(page, id);
      // The signal stays in its own words, and the report's turn follows it: the line's one control, "전체 보기" its tip.
      const status = (await page.locator('.deck .statusline').innerText()).replace(/\s+/g, ' ');
      for (const word of signal.words[locale]) assert.ok(status.includes(word), `${how}: the status line keeps the signal's "${word}": ${JSON.stringify(status)}`);
      const controls = await statusControls(page);
      assert.deepEqual(controls, [{ text: REPORT[locale](last.n), title: WORDS[locale].all }], `${how}: the status line's one control is the report's turn, after the signal: ${JSON.stringify(status)}`);
      assert.ok(status.indexOf(REPORT[locale](last.n)) > status.indexOf(signal.words[locale].at(-1)), `${how}: the turn comes after the signal: ${JSON.stringify(status)}`);
      // From another tab, it opens the report whole, in view, with the focus on it.
      await page.click(`.tab:has-text("${TAB[locale]}")`);
      await page.waitForSelector('.tabpanel table');
      await page.locator('.deck .statusline button').click();
      await arrivedWhole(page, last.n, `${how}, from the ${TAB[locale]} tab`, locale);
      assert.deepEqual(seen.problems, []);
      await page.close();
    }
  }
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
