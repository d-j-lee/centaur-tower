// End-to-end: the page's layout and keys of wave B (L7) — modal sheets that keep the keyboard (CLIWEB-4), the deck's id
// copy that says what happened (CLIWEB-10), the workspace's browse button (UI-15), the review keys and one Esc (UI-9), a
// long session opened at its latest turn with compactions folded (LS-7), the deck's chips (UI-6), the strip's now-line
// (UI-1), an empty prompt pool (UI-13) and where a finished turn's report is read (UI-2, as wave C left it). Run with
// `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTower } from '../../src/cli/tower.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passEdited } from './browser.js';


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
async function open(t, app, { width = 1366, height = 768, permissions = [], locale = 'ko-KR', edit = null, faces = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale, permissions });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  // faces: '0' turns the faces off in this browser (D95: on unless turned off); null leaves the default
  if (faces !== null) await context.addInitScript((v) => { try { localStorage.setItem('centaur.faces', v); } catch { /* no storage */ } }, faces);
  const page = await context.newPage();
  const seen = watchPage(page);
  if (edit) {
    await page.route((u) => u.pathname.startsWith('/api/') && !u.pathname.endsWith('/stream'), (route) => passEdited(route, edit));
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

test('at 1024, 1366 and 1920, in Korean and in English, no chip of the deck\'s strip cuts what it says: the verification\'s verdict is whole wherever it shows (its checks and its run give way first), the strip wraps instead, and the closed composer is "✎ n" below 1600 and beside a docked rail, so 1920 has no more rows of chips than 1366', { timeout: 150_000 }, async (t) => {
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

test('in a window 390 wide, the words for files only shell commands changed wrap inside their chip: nothing scrolls sideways', async (t) => {
  const app = await start(t);
  // The session also wrote a scratch file, so that the chip says the longer of its two texts.
  const edit = (path, body) => (path === `/api/sessions/${DEMO(6)}/lite` ? { ...body, files: [{ path: '/tmp/notes.md', edits: 0, writes: 1 }] } : null);
  for (const [locale, words] of [['ko-KR', '프로젝트는 셸 명령만(파일 모름)'], ['en-US', 'project: shell only (files unknown)']]) {
    const { page, seen } = await open(t, app, { width: 390, height: 800, locale, edit });
    await deck(page, DEMO(6));
    const chip = await page.evaluate(() => {
      const g = document.querySelector('.meta-strip .gauge.is-worded');
      const text = document.createRange();
      text.selectNodeContents(g.querySelector('dd'));
      return { words: g.querySelector('dd').textContent, past: Math.max(0, Math.round(text.getBoundingClientRect().right - g.getBoundingClientRect().right)),
        sideways: ['.deck-pane', '.layout'].map((sel) => { const el = document.querySelector(sel); return el.scrollWidth - el.clientWidth; }) };
    });
    assert.deepEqual(chip, { words, past: 0, sideways: [0, 0] }, locale);
    assert.deepEqual(seen.problems, []);
  }
});

test('at a phone\'s width no row of chips leaves an empty cell: the words for files only shell commands changed take the whole of a row they stand in alone', async (t) => {
  const app = await start(t);
  // With tasks and subagents too, the chip beside each neighbour is wider than the window.
  const edit = (path, body) => (path === `/api/sessions/${DEMO(6)}/lite` ? { ...body, taskProgress: { done: 2, total: 5, active: '키보드 조작과 포커스 처리' }, agents: { ...body.agents, total: 2, running: 1 } } : null);
  const gaps = [];
  for (const locale of ['ko-KR', 'en-US']) {
    const { page, seen } = await open(t, app, { width: 390, height: 800, locale, edit });
    await deck(page, DEMO(6));
    for (const width of [390, 480]) {
      await page.setViewportSize({ width, height: 800 });
      const { worded, left } = await page.evaluate(() => {
        const strip = document.querySelector('.meta-strip');
        const ends = new Map();                          // the top of each row → where its last chip ends
        for (const g of strip.querySelectorAll('.gauge')) { const b = g.getBoundingClientRect(); ends.set(Math.round(b.top), b.right); }
        const edge = strip.getBoundingClientRect().right - parseFloat(getComputedStyle(strip).borderRightWidth);
        return { worded: strip.querySelectorAll('.gauge.is-worded').length, left: [...ends.values()].map((right) => Math.round(edge - right)) };
      });
      assert.equal(worded, 1, `${locale} ${width}`);
      if (left.some((px) => px > 1)) gaps.push(`${locale} ${width}: px left empty at the end of each row: ${left.join(', ')}`);
    }
    assert.deepEqual(seen.problems, []);
  }
  assert.deepEqual(gaps, []);
});

test('in a window 390 wide, the mark of a file a subagent changed wraps in its table cell: the workspace tab does not scroll sideways', async (t) => {
  const app = await start(t);
  // The demo's columns are blank: with figures in them, as after an hour of work, the table has the least room.
  const file = (path) => ({ path, abs: `/repo/${path}`, reads: 12, edits: 24, writes: 3, added: 1280, removed: 640, last: Date.now() });
  const edit = (path, body) => (path === `/api/sessions/${DEMO(6)}/lite` ? { ...body, files: [file('src/a.js')], filesTotal: 1, filesByAgents: [file('src/b.js')], filesByAgentsTotal: 1 } : null);
  for (const [locale, tab] of [['ko-KR', '작업 공간'], ['en-US', 'Workspace']]) {
    const { page, seen } = await open(t, app, { width: 390, height: 800, locale, edit });
    await deck(page, DEMO(6));
    await page.click(`.tab:has-text("${tab}")`);
    await page.click('details.ws-all summary');
    await page.locator('.ws-all .table td .flag').waitFor();
    assert.deepEqual(await page.evaluate(() => ['.deck-pane', '.layout'].map((sel) => { const el = document.querySelector(sel); return el.scrollWidth - el.clientWidth; })), [0, 0], locale);
    assert.deepEqual(seen.problems, []);
  }
});

test('in a window 390 wide, the ledger\'s button to an inferred turn wraps before its mark: the row keeps its words and nothing scrolls sideways', async (t) => {
  const app = await start(t);
  // The same request twice: in a turn known by its call, and in one matched by its time (refBy).
  const asked = { ts: Date.now(), kind: 'approval', line: null, text: 'git push --force-with-lease origin feature/a-long-name', outcome: 'withdrawn', ref: 12, reason: null, rule: 'force-push' };
  const decisions = [{ ...asked, id: 'known' }, { ...asked, id: 'inferred', refBy: 'time' }];
  const edit = (path, body) => (path === `/api/sessions/${DEMO(6)}/lite` ? { ...body, decisions } : null);
  for (const [locale, buttons] of [['ko-KR', ['턴 12로 (추정)', '턴 12로']], ['en-US', ['to turn 12 (inferred)', 'to turn 12']]]) {
    const { page, seen } = await open(t, app, { width: 390, height: 800, locale, edit });
    await deck(page, DEMO(6));
    await page.keyboard.press('Shift+D');
    await page.locator('.flow-ledger li[data-kind="approval"]').first().waitFor();
    // Newest first: of two at one time, the later in the list.
    const got = await page.evaluate(() => ({
      rows: [...document.querySelectorAll('.flow-ledger li[data-kind="approval"]')].map((li) => {
        const button = li.querySelector('button');
        return { button: button.textContent, words: li.querySelector('.text').getBoundingClientRect().width, past: [li, button].map((el) => el.scrollWidth - el.clientWidth) };
      }),
      sideways: ['.deck-pane', '.layout'].map((sel) => { const el = document.querySelector(sel); return el.scrollWidth - el.clientWidth; }),
    }));
    assert.deepEqual(got.rows.map((r) => r.button), buttons);
    assert.deepEqual(got.rows.map((r) => r.past), [[0, 0], [0, 0]], `${locale}: a row or its button runs past its box`);
    assert.deepEqual(got.sideways, [0, 0], locale);
    const [inferred, known] = got.rows.map((r) => r.words);
    assert.ok(known > 0 && inferred >= known / 2, `${locale}: the words are ${inferred} px wide beside the mark, ${known} px without it`);
    assert.deepEqual(seen.problems, []);
  }
});

test('in one column (390, 561, 600 and 900 wide), the context chip says when the next compaction comes inside its box, no number broken over two lines: the deck does not scroll sideways, in the longer words of a percentage Claude Code measured too', async (t) => {
  const app = await start(t);
  // The demo's sessions have no status line: their count and window are the transcript's, four figures with the percentage.
  const measured = (path, body) => (path === `/api/sessions/${DEMO(10)}/lite` ? { ...body, context: { ...body.context, tokens: null } } : null);
  for (const [locale, words] of [['ko-KR', /^다음 압축까지 \d+k \(추정\)$/], ['en-US', /^next compaction in \d+k \(est\.\)$/]]) for (const [edit, figures] of [[null, 4], [measured, 3]]) {
    const { page, seen } = await open(t, app, { width: 390, height: 800, locale, edit });
    await deck(page, DEMO(10));
    for (const width of [390, 561, 600, 900]) {
      await page.setViewportSize({ width, height: 800 });
      const chip = await page.evaluate(() => {
        const g = document.querySelector('.meta-strip .gauge.is-context');
        const range = document.createRange();
        range.selectNodeContents(g.querySelector('dd'));
        const past = Math.max(0, Math.round(range.getBoundingClientRect().right - g.getBoundingClientRect().right));
        // Each figure of the chip with its unit, and on how many lines it stands.
        const figures = [];
        const texts = document.createTreeWalker(g, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) for (const m of texts.currentNode.data.matchAll(/\d[\d.]*[kM%]?/g)) {
          range.setStart(texts.currentNode, m.index);
          range.setEnd(texts.currentNode, m.index + m[0].length);
          figures.push(new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size);
        }
        return { words: g.querySelector('.next-compaction').textContent, past, figures, sideways: ['.deck-pane', '.layout'].map((sel) => { const el = document.querySelector(sel); return el.scrollWidth - el.clientWidth; }) };
      });
      assert.match(chip.words, words);
      assert.deepEqual([chip.past, chip.figures, chip.sideways], [0, Array(figures).fill(1), [0, 0]], `${locale} ${width}, ${figures} figures: px past the chip, the lines of each figure, px the deck and the page scroll sideways`);
    }
    assert.deepEqual(seen.problems, []);
  }
});

test('the Workspace tab says as many files as the list it opens, the subagents\' among them and each once, and the list how many rows it leaves out; in that list a name\'s hidden characters are marked, in the session\'s own rows and in a subagent\'s', async (t) => {
  const app = await start(t);
  // U+202E turns the letters after it round: drawn as given, `gpj.js` would read `sj.jpg`.
  const file = (path) => ({ path, abs: `/repo/${path}`, reads: 1, edits: 2, writes: 0, added: 4, removed: 1, last: Date.now() });
  const own = file('src/\u202egpj.js');
  const theirs = file('lib/\u202egpj.js');
  const edit = (path, body) => (path === `/api/sessions/${DEMO(6)}/lite` ? { ...body, files: [own], filesTotal: 2, filesByAgents: [theirs, file('src/b.js'), own], filesByAgentsTotal: 4, filesDistinct: 4 } : null);
  for (const [locale, tab, all, more] of [['ko-KR', '작업 공간', '읽고 바꾼 파일 모두 (4)', '그 밖에 2행'], ['en-US', 'Workspace', 'Every file read or changed (4)', '2 more row(s)']]) {
    const { page, seen } = await open(t, app, { width: 1280, height: 800, locale, edit });
    await deck(page, DEMO(6));
    assert.equal(await page.locator(`.tab:has-text("${tab}") .n`).textContent(), '4', locale);
    await page.click(`.tab:has-text("${tab}")`);
    assert.equal(await page.locator('details.ws-all summary').textContent(), all, 'the number the list itself says');
    await page.click('details.ws-all summary');
    await page.locator('.ws-all .table td .flag').first().waitFor();
    assert.deepEqual(await page.locator('.ws-all tbody td:first-child .mono').allTextContents(), ['src/⟨U+202E⟩gpj.js', 'lib/⟨U+202E⟩gpj.js', 'src/b.js', 'src/⟨U+202E⟩gpj.js'], locale);
    assert.equal(await page.locator('.ws-all .table + .muted').textContent(), more, 'the one left out is a row in each list');
    assert.deepEqual(seen.problems, []);
  }
});

test('the words for files only shell commands changed push the first turn no lower than a number in their place would (D80)', async (t) => {
  const app = await start(t);
  const wrong = [];
  for (const locale of ['ko-KR', 'en-US']) {
    for (const [width, height] of [[1024, 768], [1280, 800], [1366, 768], [1440, 900], [1920, 1080]]) {
      const at = [];
      for (const filesAtLeast of [false, true]) {
        const edit = (path, body) => (path === `/api/sessions/${DEMO(6)}/lite` ? { ...body, counts: { ...body.counts, filesAtLeast } } : null);
        const { page, context } = await open(t, app, { width, height, locale, edit });
        await deck(page, DEMO(6));
        at.push(await page.evaluate(() => {
          const worded = document.querySelector('.meta-strip .gauge.is-worded');
          const chips = () => document.querySelector('.meta-strip').getBoundingClientRect().height;
          const now = { worded: !!worded, chips: chips(), turn: document.querySelector('.flow .trow').getBoundingClientRect().top };
          // Fonts differ from machine to machine: the row has 16 px to spare for a chip that asks for more.
          if (worded) worded.style.flexBasis = `${parseFloat(getComputedStyle(worded).flexBasis) + 16}px`;
          return { ...now, wider: chips() };
        }));
        await context.close();
      }
      const [number, words] = at;
      assert.deepEqual([number.worded, words.worded], [false, true]);
      if (words.chips > number.chips || words.turn > number.turn) wrong.push(`${locale} ${width}: chips ${number.chips} → ${words.chips}, the first turn ${number.turn} → ${words.turn}`);
      else if (words.wider > number.chips) wrong.push(`${locale} ${width}: chips ${number.chips} → ${words.wider} where the words ask for 16 px more`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('the words for files only shell commands changed are the first to take the room their row of chips has left, in a narrow window as in a wide one, and no more than 200 px of it above a phone\'s width', async (t) => {
  const app = await start(t);
  // The session also wrote a scratch file, so that the chip says the longer of its two texts.
  const edit = (path, body) => (path === `/api/sessions/${DEMO(6)}/lite` ? { ...body, files: [{ path: '/tmp/notes.md', edits: 0, writes: 1 }] } : null);
  const wrong = [];
  for (const locale of ['ko-KR', 'en-US']) {
    const { page, seen } = await open(t, app, { locale, edit });
    await deck(page, DEMO(6));
    for (const [width, cls] of [[390, 'w-s'], [540, 'w-s'], [768, 'w-s'], [820, 'w-s'], [980, 'w-s'], [1280, 'w-l'], [1366, 'w-l'], [1920, 'w-xl']]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction((c) => document.querySelector('.app')?.classList.contains(c), cls);
      // The room left is what the chip gains when the others of its row take none of it: the measure is the same in any font.
      const [has, could] = await page.evaluate(() => {
        const worded = document.querySelector('.meta-strip .gauge.is-worded');
        const others = [...document.querySelectorAll('.meta-strip .gauge')].filter((g) => g !== worded);
        const wide = () => worded.getBoundingClientRect().width;
        const now = wide();
        for (const g of others) g.style.flexGrow = '0';
        const first = wide();
        for (const g of others) g.style.flexGrow = '';
        return [now, first];
      });
      if ((width > 560 && has > 200.5) || could - has > 4) wrong.push(`${locale} ${width}: ${Math.round(has)} px wide, ${Math.round(could)} px if first`);
    }
    assert.deepEqual(seen.problems, []);
  }
  assert.deepEqual(wrong, []);
});

// ── the strip's now-line (UI-1) ─────────────────────────────────────────────────────────────────────

test('a strip\'s now-line has a row of its own at 1920 and 1366, the intent under it and away while a deck is open; at 1100 the now-line is shown and the intent is not — faces on (the default) and off', async (t) => {
  const app = await start(t);
  const geometry = (page) => page.evaluate(() => {
    const strip = document.querySelector('.rack-pane a.strip.st-needs_you') ?? document.querySelector('.rack-pane a.strip');
    const box = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), width: Math.round(b.width), shown: getComputedStyle(el).display !== 'none' && b.width > 0 }; };
    // the now-line's row: the now-line, and from 981 px its age at the end (D79)
    return { rack: Math.round(document.querySelector('.rack-pane').getBoundingClientRect().width), call: box(strip.querySelector('.strip-call')), now: box(strip.querySelector('.strip-nowline')), intent: box(strip.querySelector('.strip-intent')) };
  });
  const wrong = [];
  // From 1200 px faces take a 4 px wider tab column (D95): the now-line's row box is 4 px shorter with them, 220 px
  // without, and its words keep their room (they start where they do without a face).
  for (const faces of [null, '0'])
  for (const [width, height] of [[1920, 1080], [1366, 768], [1100, 800]]) {
    const { page, seen } = await open(t, app, { width, height, faces });
    const board = await geometry(page);
    await deck(page, DEMO(10));
    const decked = await geometry(page);
    const at = `${width} faces ${faces ?? 'on'}: ${JSON.stringify({ board, decked })}`;
    const least = faces === '0' ? 220 : 208;
    if (width >= 1200) {
      if (!(board.now.shown && board.now.top > board.call.top && board.now.width >= least)) wrong.push(`the now-line its own row, at least ${least} px: ${at}`);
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

// ── where a finished turn's report is read (UI-2, as wave C left it) ────────────────────────────────

test('a finished session\'s deck has nothing beside the north star — the status line names the report\'s turn, a button that opens it whole — and offers the review once, in the head; its turn shows the report, in its words, before the phases; a working one keeps its latest phases beside the north star', async (t) => {
  const app = await start(t);
  const get = async (p) => (await fetch(`${app.base}${p}`, { headers: { 'x-centaur-token': app.token } })).json();
  const board = (await get('/api/overview')).sessions;
  const done = board.find((s) => s.status.state === 'your_turn' && s.unread);
  const working = board.find((s) => s.status.state === 'working');
  const { page, seen } = await open(t, app, { width: 1366, height: 768 });
  await deck(page, done.id);
  const lite = await get(`/api/sessions/${done.id}/lite`);
  const first = lite.story.last.final.text.split('\n').find((l) => l.trim()).replace(/^#+\s*/, '').slice(0, 12);
  // The deck says the report's words once (wave C, page density), in the turn pane; the status line names its turn, and
  // nothing beside the north star says the turn or the verdict again.
  assert.equal(await page.locator('.deck-brief > *').count(), 1, 'the north star alone in its row');
  const ref = page.locator('.deck .statusline button', { hasText: `턴 ${lite.story.last.n}` });
  assert.equal(await ref.count(), 1, 'the status line names the turn, as a button');
  assert.equal(await ref.getAttribute('title'), '전체 보기');
  assert.equal((await page.locator('.deck .statusline').innerText()).includes(first), false, 'the status line does not say the report');
  // The review is offered once on the deck: in the head, beside the resume line's tools.
  assert.equal(await page.locator('.deck button', { hasText: '확인함으로 표시' }).count(), 1);
  assert.equal(await page.locator('.deck .deck-actions button', { hasText: '확인함으로 표시' }).count(), 1);
  // The finished turn's pane: the report, in its words, before the phases, on the first screen at 1366×768.
  const order = await page.evaluate(() => {
    const body = document.querySelector('.flow-panel .turn .turn-body');
    const report = body?.querySelector('.report');
    const phase = body?.querySelector('.phase');
    return report && phase ? !!(report.compareDocumentPosition(phase) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
  });
  assert.equal(order, true, 'the report comes before the phases');
  const report = page.locator('.flow-panel .report.is-top');
  assert.ok((await report.innerText()).includes(first), 'the turn pane says the report');
  const top = await report.evaluate((el) => el.getBoundingClientRect().top);
  assert.ok(top < 768, `the report starts on the first screen: ${top}`);
  await deck(page, working.id);
  await page.locator('.deck-brief .latest').waitFor();
  assert.equal(await page.locator('.deck-brief > *').count(), 2, 'a session at work keeps its latest phases beside the north star');
  assert.deepEqual(seen.problems, []);
});

test('whatever the last report holds — long text with links, a table, a code block, a code block with a long line, a wide table — none of it is said above the deck\'s tabs, the tabs are on the first screen at 1366×768, and the status line\'s one stop for the keyboard is the turn that opens it', { timeout: 120_000 }, async (t) => {
  const app = await start(t);
  const id = DEMO(3);
  const rows = Array.from({ length: 24 }, (_, i) => `| src/file${i + 1}.js | ${i * 7 + 3} |`).join('\n');
  const code = Array.from({ length: 30 }, (_, i) => `const step${i + 1} = run(${i + 1});`).join('\n');
  const long = `npm run build -- --filter ${Array.from({ length: 30 }, (_, i) => `packages/module-${i + 1}`).join(' ')}`;
  const head = `| ${Array.from({ length: 14 }, (_, i) => `열 ${i + 1}`).join(' | ')} |`;
  const table = `${head}\n|${'---|'.repeat(14)}\n| ${Array.from({ length: 14 }, (_, i) => `값-${i + 1}-증분적재`).join(' | ')} |`;
  const cases = {
    'long text with links': Array.from({ length: 24 }, (_, i) => `줄 ${i + 1}: 증분 적재로 전환했고 테스트 ${27 + i}개가 통과했습니다. [링크 ${i + 1}](https://example.com/${i + 1})`).join('\n'),
    'a line, then a table': `변경을 마쳤습니다.\n\n| 파일 | 줄 |\n|---|---|\n${rows}`,
    'a table': `| 파일 | 줄 |\n|---|---|\n${rows}`,
    'a line, then a code block': `변경을 마쳤습니다.\n\n\`\`\`js\n${code}\n\`\`\``,
    'a code block with a long line': `\`\`\`sh\n${long}\n\`\`\``,
    'a line, then a wide table': `결과입니다.\n\n${table}`,
  };
  const tokens = ['증분 적재로', '변경을 마쳤습니다', 'src/file1.js', 'step1', 'packages/module-1', '값-1-', '결과입니다'];
  const wrong = [];
  for (const [what, text] of Object.entries(cases)) {
    const { page, seen } = await open(t, app, { edit: (path, body) => (path.endsWith(`${id}/lite`) && body?.story?.last?.final ? { ...body, story: { ...body.story, last: { ...body.story.last, final: { ...body.story.last.final, text } } } } : null) });
    await deck(page, id);
    await page.locator('.deck .statusline button').first().waitFor();
    const g = await page.evaluate(() => {
      // The status line and whatever stands beside the north star (the north star itself is the human's prompt, which
      // may share words with the report).
      const above = [document.querySelector('.deck .statusline'), ...document.querySelectorAll('.deck-brief > :not(.north)')];
      return { pieces: above.reduce((n, el) => n + el.querySelectorAll('.md, pre, table, a').length, 0), text: above.map((el) => el.innerText).join('\n'),
        stops: [...document.querySelector('.deck .statusline').querySelectorAll('button, a[href], select, input, textarea, [tabindex]:not([tabindex="-1"])')].map((el) => el.textContent.trim()),
        beside: document.querySelectorAll('.deck-brief > :not(.north)').length, tabs: document.querySelector('.deck .tabs').getBoundingClientRect().top };
    });
    if (g.pieces) wrong.push(`${what}: the status line and what stands beside the north star hold ${g.pieces} pieces of the report`);
    if (g.beside) wrong.push(`${what}: ${g.beside} thing(s) beside the north star`);
    for (const token of tokens) if (text.includes(token) && g.text.includes(token)) wrong.push(`${what}: above the tabs it says "${token}"`);
    if (g.tabs > 768) wrong.push(`${what}: the deck's tabs are at ${Math.round(g.tabs)} px, below the first screen`);
    if (g.stops.length !== 1 || !/턴 \d+/.test(g.stops[0])) wrong.push(`${what}: the status line's keyboard stops are ${JSON.stringify(g.stops)}, not the one turn`);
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
