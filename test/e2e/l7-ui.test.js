// End-to-end: the page's layout and keys of wave B (L7) — modal sheets that keep the keyboard (CLIWEB-4), the deck's id
// copy that says what happened (CLIWEB-10), the workspace's browse button (UI-15), the review keys and one Esc (UI-9), a
// long session opened at its latest turn with compactions folded (LS-7), the deck's chips (UI-6), the strip's now-line
// (UI-1), an empty prompt pool (UI-13) and the last report under the north star (UI-2). Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTower } from '../../src/cli/tower.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';


/** The id of the n-th demo session (see src/demo/scenarios.js); 10 is the sixty-turn day. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/**
 * A page on the demo tower, in `locale`. `edit(path, body)` may change what the tower answered (a lite detail) before the
 * page reads it: the page under test is the same, the data is what the demo does not make.
 */
async function open(t, app, { width = 1366, height = 768, permissions = [], locale = 'ko-KR', edit = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale, permissions });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  if (edit) {
    await page.route((u) => u.pathname.startsWith('/api/') && !u.pathname.endsWith('/stream'), async (route) => {
      const res = await route.fetch();
      const path = new URL(route.request().url()).pathname;
      let body;
      try { body = await res.json(); } catch { return route.fulfill({ response: res }); }
      return route.fulfill({ response: res, json: edit(path, body) ?? body });
    });
  }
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
    ['raw records', '.report-label button.linkish:has-text("원본")'],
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
    return { scrollTop: list.scrollTop, inside: b.top >= a.top && b.bottom <= Math.min(a.bottom, window.innerHeight), n: row.dataset.turn ?? null, fold: row.dataset.fold ?? null, page: window.scrollY, list: [Math.round(a.top), Math.round(a.bottom)], row: [Math.round(b.top), Math.round(b.bottom)] };
  });
  assert.ok(g.scrollTop > 0 && g.inside, `the selected (latest) turn is in the list's view and in the window: ${JSON.stringify(g)}`);
  // The latest turn, or the folded run of automatic turns that holds it.
  assert.ok(g.n === '60' || (g.fold !== null && Number(g.fold) <= 60), JSON.stringify(g));
  assert.equal(g.page, 0, 'only the list scrolled');
  assert.deepEqual(seen.problems, []);
});

// ── the review keys and one Esc (UI-9) ──────────────────────────────────────────────────────────────

test('0 opens the most urgent session, u the next report not yet seen, c marks the open one seen; Esc closes the docked rail at 1366, then goes back to the briefing', async (t) => {
  const app = await start(t);
  const get = async (p) => (await fetch(`${app.base}${p}`, { headers: { 'x-centaur-token': app.token } })).json();
  const { page, seen } = await open(t, app, { width: 1366, height: 768 });
  const route = () => page.evaluate(() => location.hash);
  const blur = () => page.evaluate(() => document.activeElement?.blur?.());
  await blur();
  await page.keyboard.press('0');
  const board = (await get('/api/overview')).sessions;
  await page.waitForFunction((id) => location.hash.includes(id), board.find((s) => s.status.state === 'needs_you').id);
  // u: a report not yet seen (the board's first such), and c marks it seen without deciding anything.
  const unseen = board.filter((s) => s.status.state === 'your_turn' && s.unread);
  assert.ok(unseen.length > 0, 'the demo has a report not yet seen');
  await blur();
  await page.keyboard.press('u');
  await page.waitForFunction((id) => location.hash.includes(id), unseen[0].id);
  await page.waitForFunction((id) => document.querySelector('.flow')?.dataset.flow === id, unseen[0].id);
  await blur();
  await page.keyboard.press('c');
  await page.waitForFunction(async (id) => !document.querySelector('.deck-actions .btn')?.textContent.includes('확인함으로 표시'), unseen[0].id, { timeout: 5000 }).catch(() => {});
  const after = (await get('/api/overview')).sessions.find((s) => s.id === unseen[0].id);
  assert.equal(after.unread, false, 'c marked the report seen');
  // Esc: the docked rail first (opened with \), then the briefing.
  await blur();
  await page.keyboard.press('\\');
  await page.waitForSelector('.layout.has-rail');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.layout.has-rail'));
  assert.ok((await route()).includes(unseen[0].id), 'the deck stays');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => location.hash === '#/' || location.hash === '');
  // The key sheet lists the new keys.
  await page.keyboard.press('?');
  const keys = await page.locator('.key-sheet dt kbd').allInnerTexts();
  for (const k of ['0', 'u', 'c', 'Esc']) assert.ok(keys.includes(k), `${k} in ${keys}`);
  assert.deepEqual(seen.problems, []);
});

test('Esc puts a docked rail away for this deck only: the rail stays as the human set it with \\ — after a reload and on the next deck — and a second Esc goes back to the briefing', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { width: 1920, height: 1080 });
  await deck(page, DEMO(3));
  await page.waitForSelector('.layout.has-rail');                 // docked by default on the widest windows
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.layout.has-rail'));
  assert.ok((await page.evaluate(() => location.hash)).includes(DEMO(3)), 'the deck stays');
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.rail.xl')), null, 'Esc stores nothing');
  // The rail put away, its count is in the deck's head, and the count brings the rail back.
  const badge = page.locator('.deck-tools .rail-badge');
  assert.equal(await badge.locator('.n').count(), 1, 'the caught items\' count shows while the rail is put away');
  await badge.click();
  await page.waitForSelector('.layout.has-rail');
  assert.equal(await page.locator('.deck-tools .rail-badge').count(), 0, 'beside a docked rail the count is the rail\'s own');
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.rail.xl')), null, 'the count stores nothing either');
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.layout.has-rail'));
  // Another deck: the rail as the human set it.
  await deck(page, DEMO(1));
  await page.waitForSelector('.layout.has-rail');
  // \ brings it back where Esc put it away.
  await deck(page, DEMO(3));
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.layout.has-rail'));
  await page.keyboard.press('\\');
  await page.waitForSelector('.layout.has-rail');
  // A reload: the rail docked as before.
  await page.reload();
  await deck(page, DEMO(3));
  await page.waitForSelector('.layout.has-rail');
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.layout.has-rail'));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => location.hash === '#/' || location.hash === '');
  assert.deepEqual(seen.problems, []);
});

// ── the deck's chips (UI-6) ─────────────────────────────────────────────────────────────────────────

test('at 1024, 1366 and 1920, in Korean and in English, no chip of the deck\'s strip cuts what it says: the verification\'s verdict is whole wherever it shows (its checks and its run give way first), the strip wraps instead, and the closed composer is "✎ n" below 1600 and beside a docked rail, so 1920 has no more rows of chips than 1366; the last report\'s card keeps its controls inside the deck', { timeout: 150_000 }, async (t) => {
  const app = await start(t);
  const rowsAt = {};                                          // `${locale} ${width}` → { id: rows of chips }
  for (const [width, height, locale] of [[1024, 768, 'ko-KR'], [1366, 768, 'ko-KR'], [1920, 1080, 'ko-KR'], [1024, 768, 'en-US'], [1366, 768, 'en-US'], [1920, 1080, 'en-US']]) {
    const rows = (rowsAt[`${locale} ${width}`] = {});
    const { page, seen } = await open(t, app, { width, height, locale });
    const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((el) => el.dataset.session));
    const cut = [];
    for (const id of [...new Set([...ids, ...Array.from({ length: 10 }, (_, i) => DEMO(i + 1))])]) {
      await deck(page, id);
      // A chip's dd or its parts end where they show what they hold: a part that gives way says so with an ellipsis.
      const clipped = await page.evaluate(() => [...document.querySelectorAll('.meta-strip .gauge')].filter((g) => {
        const dd = g.querySelector('dd');
        const cutPart = [...dd.querySelectorAll('*')].some((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis' && getComputedStyle(el).overflow !== 'visible');
        return dd.scrollWidth > dd.clientWidth + 1 || g.scrollWidth > g.clientWidth + 1 || cutPart;
      }).map((g) => g.innerText.replace(/\s+/g, ' ')));
      if (clipped.length) cut.push(`${locale} ${width} ${id.slice(0, 8)}: ${clipped.join(' | ')}`);
      // The verdict is the chip's figure: never an ellipsis while anything is on screen of it.
      const verdict = await page.evaluate(() => {
        const st = document.querySelector('.meta-strip .gauge.is-evidence dd [class^="ev-"]');
        if (!st || getComputedStyle(st).display === 'none' || st.getBoundingClientRect().width === 0) return null;
        const rest = [...st.closest('dd').querySelectorAll('small.checks, small.line')].map((el) => `${el.className} ${Math.round(el.getBoundingClientRect().width)}px`);
        return st.scrollWidth > st.clientWidth + 1 ? `"${st.textContent}" ${st.clientWidth} of ${st.scrollWidth} px beside ${rest.join(', ') || 'nothing'}` : null;
      });
      if (verdict) cut.push(`${locale} ${width} ${id.slice(0, 8)}: the verdict ${verdict}`);
      rows[id] = await page.evaluate(() => new Set([...document.querySelectorAll('.meta-strip .gauge')].map((g) => Math.round(g.getBoundingClientRect().top))).size);
      const outside = await page.evaluate(() => {
        const card = document.querySelector('.deck-brief .latest-report');
        if (!card) return [];
        const right = card.getBoundingClientRect().right;
        return [...card.querySelectorAll('button, b, span')].filter((el) => el.getBoundingClientRect().right > right + 1).map((el) => el.textContent.trim());
      });
      if (outside.length) cut.push(`${locale} ${width} ${id.slice(0, 8)}: the report card's ${JSON.stringify(outside)} past its edge`);
    }
    assert.deepEqual(cut, [], 'every chip says all it holds');
    const word = () => page.evaluate(() => { const el = document.querySelector('.deck-strip > .compose-closed .compose-word'); return el ? Math.round(el.getBoundingClientRect().width) : null; });
    if (width < 1600) assert.ok((await word()) !== null && (await word()) <= 1, `the pen and the key only at ${width}: ${await word()}`);
    else {
      // The widest windows: with the rail docked beside the deck (about as wide as at 1366), the composer is its pen too.
      assert.ok(await page.locator('.layout.has-rail').count(), 'the rail docked by default at 1920');
      assert.ok((await word()) !== null && (await word()) <= 1, `the pen and the key beside a docked rail at ${width}: ${await word()}`);
      await page.evaluate(() => document.activeElement?.blur?.());
      await page.keyboard.press('\\');
      await page.waitForFunction(() => !document.querySelector('.layout.has-rail'));
      assert.ok((await word()) > 50, `the words with the rail closed at ${width}: ${await word()}`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'no sideways scroll');
    assert.deepEqual(seen.problems, []);
  }
  // The widest common window, its rail docked: never more rows of chips than the same deck has at 1366.
  const taller = [];
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [id, n] of Object.entries(rowsAt[`${locale} 1920`])) if (n > rowsAt[`${locale} 1366`][id]) taller.push(`${locale} ${id.slice(0, 8)}: ${n} rows at 1920, ${rowsAt[`${locale} 1366`][id]} at 1366`);
  }
  assert.deepEqual(taller, []);
});

// ── the strip's now-line (UI-1) ─────────────────────────────────────────────────────────────────────

test('a strip\'s now-line has a row of its own at 1920 and 1366, the intent under it and away while a deck is open; at 1100 the now-line is shown and the intent is not', async (t) => {
  const app = await start(t);
  const geometry = (page) => page.evaluate(() => {
    const strip = document.querySelector('.rack-pane a.strip.st-needs_you') ?? document.querySelector('.rack-pane a.strip');
    const box = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), width: Math.round(b.width), shown: getComputedStyle(el).display !== 'none' && b.width > 0 }; };
    return { rack: Math.round(document.querySelector('.rack-pane').getBoundingClientRect().width), call: box(strip.querySelector('.strip-call')), now: box(strip.querySelector('.strip-now')), intent: box(strip.querySelector('.strip-intent')) };
  });
  const wrong = [];
  for (const [width, height] of [[1920, 1080], [1366, 768], [1100, 800]]) {
    const { page, seen } = await open(t, app, { width, height });
    const board = await geometry(page);
    await deck(page, DEMO(10));
    const decked = await geometry(page);
    const at = `${width}: ${JSON.stringify({ board, decked })}`;
    if (width >= 1200) {
      if (!(board.now.shown && board.now.top > board.call.top && board.now.width >= 220)) wrong.push(`the now-line its own row, at least 220 px: ${at}`);
      if (!(board.intent.shown && board.intent.top > board.now.top)) wrong.push(`the intent under the now-line on the board: ${at}`);
      if (decked.intent.shown) wrong.push(`the intent away while a deck is open: ${at}`);
      if (!decked.now.shown) wrong.push(`the now-line stays while a deck is open: ${at}`);
    } else {
      if (!board.now.shown || board.intent.shown) wrong.push(`the now-line shown, the intent not: ${at}`);
    }
    if (width === 1920 && !(board.rack >= 400 && board.rack <= 460)) wrong.push(`the rack grows with the window at 1920 (22vw): ${at}`);
    assert.deepEqual(seen.problems, []);
  }
  assert.deepEqual(wrong, []);
});

// ── the last report under the north star (UI-2) ────────────────────────────────────────────────────

test('a finished session shows its last report beside the north star — first section, verification word, read all — reviewed once, in the head, and its turn shows the report before the phases; a working one keeps its latest phases', async (t) => {
  const app = await start(t);
  const get = async (p) => (await fetch(`${app.base}${p}`, { headers: { 'x-centaur-token': app.token } })).json();
  const board = (await get('/api/overview')).sessions;
  const done = board.find((s) => s.status.state === 'your_turn' && s.unread);
  const working = board.find((s) => s.status.state === 'working');
  const { page, seen } = await open(t, app, { width: 1366, height: 768 });
  await deck(page, done.id);
  const card = page.locator('.deck-brief .latest-report');
  await card.waitFor();
  const lite = await get(`/api/sessions/${done.id}/lite`);
  const first = lite.story.last.final.text.split('\n').find((l) => l.trim()).replace(/^#+\s*/, '').slice(0, 12);
  const text = await card.innerText();
  assert.ok(text.includes(first), `the report's first section: ${JSON.stringify(text)} has ${JSON.stringify(first)}`);
  assert.match(text, /검증: /);
  assert.equal(await card.locator('button', { hasText: '전체 보기' }).count(), 1);
  // The review is offered once on the deck (wave C, page density): in the head, beside the resume line's tools.
  assert.equal(await card.locator('button', { hasText: '확인함으로 표시' }).count(), 0);
  assert.equal(await page.locator('.deck button', { hasText: '확인함으로 표시' }).count(), 1);
  assert.equal(await page.locator('.deck .deck-actions button', { hasText: '확인함으로 표시' }).count(), 1);
  // The card is on the first screen at 1366×768.
  const bottom = await card.evaluate((el) => el.getBoundingClientRect().bottom);
  assert.ok(bottom <= 768, `on the first screen: ${bottom}`);
  // The finished turn's pane: the report before the phases.
  const order = await page.evaluate(() => {
    const body = document.querySelector('.flow-panel .turn .turn-body');
    const report = body?.querySelector('.report');
    const phase = body?.querySelector('.phase');
    return report && phase ? !!(report.compareDocumentPosition(phase) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
  });
  assert.equal(order, true, 'the report comes before the phases');
  await deck(page, working.id);
  await page.locator('.deck-brief .latest').waitFor();
  assert.equal(await page.locator('.deck-brief .latest-report').count(), 0, 'a session at work keeps its latest phases');
  assert.deepEqual(seen.problems, []);
});

test('a long last report on the card shows its first two lines and ends in an ellipsis: no "more" control hides in the clipped text, nothing in it takes the keyboard\'s focus, and the focus never scrolls it', async (t) => {
  const app = await start(t);
  const id = DEMO(3);
  const long = Array.from({ length: 8 }, (_, i) => `줄 ${i + 1}: 증분 적재로 전환했고 테스트 ${27 + i}개가 통과했습니다. [링크 ${i + 1}](https://example.com/${i + 1})`).join('\n');
  const { page, seen } = await open(t, app, { edit: (path, body) => (path.endsWith(`${id}/lite`) && body?.story?.last?.final ? { ...body, story: { ...body.story, last: { ...body.story.last, final: { ...body.story.last.final, text: long } } } } : null) });
  await deck(page, id);
  const card = page.locator('.deck-brief .latest-report');
  await card.waitFor();
  assert.equal(await card.locator('.md-more').count(), 0, 'the whole turn is one click away (전체 보기): no "more" inside the card');
  const box = card.locator('.latest-text');
  const shown = await box.evaluate((el) => ({ h: el.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(el.querySelector('p, li') ?? el).lineHeight) }));
  assert.ok(shown.h <= 2 * shown.lh + 2, `two lines: ${JSON.stringify(shown)}`);
  assert.match(await box.innerText(), /^줄 1:/);
  // The text is a glimpse: its links are not stops of the keyboard (전체 보기 opens the whole turn, where they are).
  assert.ok(await box.locator('a').count() >= 2, 'the report\'s links are drawn');
  assert.deepEqual(await box.evaluate((el) => [...el.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]')].filter((x) => x.tabIndex >= 0).map((x) => x.textContent.trim())), [], 'nothing in the card\'s text takes the focus');
  // Tab from the card's last control on through the page: the focus never goes into the text, which never scrolls.
  await card.locator('.latest-acts button').last().focus();
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('Tab');
    assert.equal(await box.evaluate((el) => el.contains(document.activeElement)), false, `Tab ${i + 1} went into the clipped text`);
    assert.equal(await box.evaluate((el) => el.scrollTop), 0, `after Tab ${i + 1}`);
  }
  // Nor from before the card: Shift+Tab back from the card's first control.
  await card.locator('.latest-acts button').first().focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await box.evaluate((el) => el.contains(document.activeElement)), false, 'Shift+Tab went into the clipped text');
  assert.deepEqual(seen.problems, []);
});

test('a last report whose first section is a table or a code block keeps the card to two lines: the deck\'s tabs stay on the first screen at 1366×768, and its controls take no focus', { timeout: 90_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(3);
  const rows = Array.from({ length: 12 }, (_, i) => `| src/file${i + 1}.js | ${i * 7 + 3} |`).join('\n');
  const code = Array.from({ length: 15 }, (_, i) => `const step${i + 1} = run(${i + 1});`).join('\n');
  const cases = {
    'a line, then a table': `변경을 마쳤습니다.\n\n| 파일 | 줄 |\n|---|---|\n${rows}`,
    'a table': `| 파일 | 줄 |\n|---|---|\n${rows}`,
    'a line, then a code block': `변경을 마쳤습니다.\n\n\`\`\`js\n${code}\n\`\`\``,
    'a code block': `\`\`\`js\n${code}\n\`\`\``,
  };
  const wrong = [];
  for (const [what, text] of Object.entries(cases)) {
    const { page, seen } = await open(t, app, { edit: (path, body) => (path.endsWith(`${id}/lite`) && body?.story?.last?.final ? { ...body, story: { ...body.story, last: { ...body.story.last, final: { ...body.story.last.final, text } } } } : null) });
    await deck(page, id);
    await page.locator('.deck-brief .latest-report .latest-text').waitFor();
    const g = await page.evaluate(() => {
      const box = document.querySelector('.deck-brief .latest-report .latest-text');
      const md = box.querySelector('.md') ?? box;
      return { h: box.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(md).lineHeight), tabs: document.querySelector('.deck .tabs').getBoundingClientRect().top,
        focusable: [...box.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]')].filter((x) => x.tabIndex >= 0).map((x) => x.textContent.trim()) };
    });
    if (g.h > 2 * g.lh + 2) wrong.push(`${what}: the card's text is ${Math.round(g.h)} px, two lines are ${Math.round(2 * g.lh)}`);
    if (g.tabs > 768) wrong.push(`${what}: the deck's tabs are at ${Math.round(g.tabs)} px, below the first screen`);
    if (g.focusable.length) wrong.push(`${what}: ${JSON.stringify(g.focusable)} take the focus inside the card's text`);
    assert.deepEqual(seen.problems, []);
    await page.close();
  }
  assert.deepEqual(wrong, []);
});

test('a Tab walk through the last report\'s card stops at its controls only: a code block with a long line or a wide table in its text, which Chromium would make a stop of as a scroller, is none', { timeout: 90_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(3);
  const long = `npm run build -- --filter ${Array.from({ length: 30 }, (_, i) => `packages/module-${i + 1}`).join(' ')}`;
  const head = `| ${Array.from({ length: 14 }, (_, i) => `열 ${i + 1}`).join(' | ')} |`;
  const table = `${head}\n|${'---|'.repeat(14)}\n| ${Array.from({ length: 14 }, (_, i) => `값-${i + 1}-증분적재`).join(' | ')} |`;
  const cases = {
    'a code block with a long line': `\`\`\`sh\n${long}\n\`\`\``,
    'a line, then a code block with a long line': `명령을 돌렸습니다.\n\n\`\`\`sh\n${long}\n\`\`\``,
    'a wide table': table,
    'a line, then a wide table': `결과입니다.\n\n${table}`,
  };
  const wrong = [];
  for (const [what, text] of Object.entries(cases)) {
    const { page, seen } = await open(t, app, { edit: (path, body) => (path.endsWith(`${id}/lite`) && body?.story?.last?.final ? { ...body, story: { ...body.story, last: { ...body.story.last, final: { ...body.story.last.final, text } } } } : null) });
    await deck(page, id);
    const card = page.locator('.deck-brief .latest-report');
    await card.locator('.latest-text .md').waitFor();
    // The text holds what overflows sideways: the case is the one where a scroller would be a stop.
    const wide = await card.locator('.latest-text').evaluate((el) => [...el.querySelectorAll('pre, .md-table')].some((x) => x.scrollWidth > x.clientWidth + 1));
    if (!wide) wrong.push(`${what}: nothing in the card's text is wider than its box, so the walk proves nothing`);
    // Into the card from the stop before it, through it, and out of it, as a human with a keyboard goes.
    await card.locator('.latest-acts button').first().focus();
    await page.keyboard.press('Shift+Tab');
    const stops = [];
    for (let i = 0, entered = false; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      const at = await card.evaluate((el) => {
        const a = document.activeElement;
        return { inCard: el.contains(a), inText: !!a && !!el.querySelector('.latest-text')?.contains(a), what: a ? `${a.tagName.toLowerCase()}.${[...a.classList].join('.')} ${a.textContent.trim().slice(0, 20)}` : 'none' };
      });
      stops.push(at.what);
      if (at.inText) wrong.push(`${what}: Tab ${i + 1} stops in the card's text, at ${at.what}`);
      if (at.inCard) entered = true;
      else if (entered) break;
    }
    const controls = await card.locator('.latest-acts button').count();
    if (stops.length !== controls + 1) wrong.push(`${what}: ${stops.length} stops from the one before the card to the one after it (${JSON.stringify(stops)}), not its ${controls} controls and one more`);
    assert.deepEqual(seen.problems, []);
    await page.close();
  }
  assert.deepEqual(wrong, []);
});

// ── an empty prompt pool (UI-13) ────────────────────────────────────────────────────────────────────

test('an empty prompt pool is one line on the briefing; it opens to its whole composer as the human writes', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { width: 1366, height: 768 });
  const board = page.locator('.pool-board');
  await board.waitFor();
  await page.waitForFunction(() => !!document.querySelector('.pool-board.is-empty'));
  const folded = await board.evaluate((el) => Math.round(el.getBoundingClientRect().height));
  assert.ok(folded <= 56, `one line: ${folded} px`);
  await page.locator('.pool-field').fill('다음 세션에 줄 지시');
  await page.waitForFunction(() => !document.querySelector('.pool-board.is-empty'));
  const opened = await board.evaluate((el) => Math.round(el.getBoundingClientRect().height));
  assert.ok(opened > folded, `the whole composer once something is written: ${opened} px`);
  assert.equal(await page.locator('.pool-add').isEnabled(), true);
  assert.deepEqual(seen.problems, []);
});
