// End-to-end: what the page says with the words every surface shares (wave B, D46) — a strip's glyph and one name, what
// happened since the human last looked (the strip's count, the deck's line), the account's band at the page's head, a
// session's facts on the deck's meta line, the next compaction beside the context, the hooks' error log in the briefing,
// and where a cost was measured. Each is checked against the words function itself (web/js/words.js), in Korean.
// Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, encodeCwd, writeTree } from '../../src/demo/fabricate.js';
import { tmpDir } from '../helpers.js';
import { setLang, t } from '../../web/js/i18n.js';
import { STATE_GLYPH, sinceWords, accountWords, accountLines, bandHead, metaWords, compactionWords, hookErrorsWords } from '../../web/js/words.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passEdited, passOn } from './browser.js';


/** The id of the n-th demo session (see src/demo/scenarios.js); 10 is the long day in the settlement worktree. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const text = (pieces) => (pieces ?? []).map((p) => p[1]).join('');
const HOUR = 3600_000;

let browser;
test.before(async () => { browser = await launchBrowser(); setLang('ko'); });
test.after(async () => { await browser?.close(); });

async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/**
 * A page on the demo tower. `edit(path, body)` may change what the tower answered (an overview, a lite detail) before the
 * page reads it: the page under test is the same, the data is what the demo does not make.
 */
async function open(t, app, { width = 1366, height = 768, edit = null, locale = 'ko-KR', timezoneId } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale, timezoneId });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  if (edit) {
    await page.route((u) => u.pathname.startsWith('/api/') && !u.pathname.endsWith('/stream'), (route) => passEdited(route, edit));
  }
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, seen };
}

/** The window at another width, once the page has drawn itself for it: with that width's class (web/js/main.js widthOf). */
async function resize(page, width, height = 768) {
  await page.setViewportSize({ width, height });
  await page.waitForFunction((cls) => document.querySelector('.app')?.classList.contains(cls), width >= 1600 ? 'w-xl' : width >= 1200 ? 'w-l' : width > 980 ? 'w-m' : 'w-s');
  // A change within one width class is drawn on the frames after the resize.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow .trow'), id);
}

const get = async (app, p) => (await fetch(`${app.base}${p}`, { headers: { 'x-centaur-token': app.token } })).json();

test('a strip draws its state\'s glyph (⚑ ● ◆ ○) and the header tallies with the same glyphs; a session is named by its label, the project second', async (t) => {
  const app = await start(t);
  const { sessions } = await get(app, '/api/overview');
  const { page, seen } = await open(t, app);
  for (const s of sessions) {
    const strip = page.locator(`a.strip[data-session="${s.id}"]`);
    if (!(await strip.count())) continue;              // a folded bay
    assert.equal((await strip.locator('.strip-glyph').innerText()).trim(), STATE_GLYPH[s.status.state], s.id);
    const call = (await strip.locator('.strip-call').innerText()).replace(/\s+/g, ' ').trim();
    const project = s.label.includes(s.project) ? '' : ` · ${s.project}`;
    assert.equal(call, `${s.label}${project}`, `${s.id}: the label, the project second`);
  }
  const tally = await page.locator('.top .tally > span').allInnerTexts();
  assert.deepEqual(tally.map((x) => x.trim()[0]), ['⚑', '●', '◆', '○'], JSON.stringify(tally));
  // One name on every surface that names a session (UI-7): the approval dock, the activity lanes, the pool's picker.
  const named = (id) => { const s = sessions.find((x) => x.id === id); return `${s.label}${s.label.includes(s.project) ? '' : ` · ${s.project}`}`; };
  const flat = (x) => x.replace(/\s+/g, ' ').trim();
  const approvals = (await get(app, '/api/approvals')).pending;
  assert.ok(approvals.length, 'the demo has an approval waiting');
  const asked = approvals.map((a) => named(a.sessionId));
  await page.locator('.approval-who, .dock-first b').first().waitFor();
  const dockNames = await page.locator('.approval-who, .dock-first b, .approval-row b').allInnerTexts();
  assert.ok(dockNames.length > 0);
  for (const name of dockNames) assert.ok(asked.includes(flat(name)), `the approval dock says "${flat(name)}", not one of ${JSON.stringify(asked)}`);
  const lanes = await page.locator('.lanes a.lane').evaluateAll((els) => els.map((a) => [a.getAttribute('href'), a.querySelector('.lane-name').innerText]));
  assert.ok(lanes.length > 0);
  for (const [href, name] of lanes) {
    const id = decodeURIComponent(href.split('/').pop());
    assert.equal(flat(name), named(id), `the activity lane of ${id}`);
  }
  const options = await page.locator('.pool-board select option').evaluateAll((els) => els.map((o) => [o.value, o.textContent]));
  for (const [id, name] of options.filter(([id]) => sessions.some((x) => x.id === id))) assert.equal(flat(name), named(id), `the pool's picker: ${id}`);
  assert.deepEqual(seen.problems, []);
});

test('since the human last looked: a strip counts what happened, its title says it in sinceWords\' words, and the deck says it under its status line', async (ctx) => {
  const app = await start(ctx);
  const id = DEMO(10);
  const { sessions } = await get(app, '/api/overview');
  const row = sessions.find((s) => s.id === id);
  const said = sinceWords(row.since);
  assert.ok(said, 'the long day has something since the human last looked (automatic turns)');
  const { page, seen } = await open(ctx, app, { width: 1920, height: 1080 });
  // The idle bay is folded: open it.
  await page.locator('.bay.st-idle .bay-head').click();
  const flag = page.locator(`a.strip[data-session="${id}"] .flag.is-since`);
  await flag.waitFor();
  const auto = Object.values(row.since.turns.auto).reduce((a, b) => a + b, 0);
  const events = auto + row.since.compactions + row.since.rateLimited + Object.values(row.since.runsEnded).reduce((a, b) => a + b, 0) + row.since.outbound.push + row.since.outbound.pr;
  assert.equal(await flag.evaluate((el) => el.firstChild.textContent), `+${events}`);
  assert.equal(await flag.getAttribute('title'), `${t('since.h')}: ${text(said)}`);
  // A session with nothing since: no flag.
  const quiet = sessions.find((s) => !sinceWords(s.since) && s.status.state !== 'idle');
  if (quiet) assert.equal(await page.locator(`a.strip[data-session="${quiet.id}"] .flag.is-since`).count(), 0);
  await deck(page, id);
  const line = page.locator('.deck .deck-since');
  await line.waitFor();
  assert.equal((await line.innerText()).replace(/\s+/g, ' ').trim(), `${t('since.h')} ${text(said)}`.replace(/\s+/g, ' '));
  assert.deepEqual(seen.problems, []);
});

test('the page\'s head carries the account\'s band: accountWords of the overview\'s account, the stop first; a band that knows nothing is not drawn (D100)', async (ctx) => {
  const app = await start(ctx);
  const now = Date.now();
  const account = { stopped: { type: 'five_hour', resetsAt: now + 2 * HOUR, sessionId: DEMO(1), observedAt: now - 60_000 },
    intake: { fiveHourPct: 92, fiveHourResetsAt: now + 2 * HOUR, sevenDayPct: 40, sevenDayResetsAt: now + 50 * HOUR, at: now - 30_000 } };
  const { page, seen } = await open(ctx, app, { edit: (path, body) => (path === '/api/overview' ? { ...body, account } : null) });
  const band = page.locator('.top .account-band');
  await band.waitFor();
  assert.equal((await band.innerText()).replace(/\s+/g, ' ').trim(), text(accountWords(account, Date.now())).replace(/\s+/g, ' '));
  assert.ok(await band.locator('.is-red').count() >= 1, 'the stop and a limit over 90 % are red');
  await page.close();
  // A demo board reports no limit and no stop: the head says nothing of the account (D100) — no band, no title, no
  // "unknown" anywhere in the head (the status line and glance still say it, where the limits are looked for).
  for (const [locale, lang] of [['ko-KR', 'ko'], ['en-US', 'en']]) {
    const { page: plain, seen: also } = await open(ctx, app, { locale });
    await plain.locator('.top .tally').waitFor();
    await plain.waitForTimeout(300);
    setLang(lang);
    const said = t('acct.unknown.head');
    setLang('ko');
    assert.equal(await plain.locator('.top .account-band').count(), 0, `${locale}: no band`);
    assert.ok(!(await plain.locator('.top').innerText()).includes(said), `${locale}: the head does not say "${said}"`);
    assert.deepEqual(also.problems, []);
    await plain.close();
  }
  assert.deepEqual(seen.problems, []);
});

test('the account\'s band never pushes the page\'s head past the window: the live word stays on screen and nothing scrolls sideways; a band with nothing known is not drawn and costs nothing', { timeout: 120_000 }, async (ctx) => {
  const app = await start(ctx);
  const now = Date.now();
  const account = { stopped: { type: 'five_hour', resetsAt: now + 83 * 60_000, sessionId: DEMO(1), observedAt: now - 60_000 },
    intake: { fiveHourPct: 100, fiveHourResetsAt: now + 83 * 60_000, sevenDayPct: 64, sevenDayResetsAt: now + 3 * 86400_000, at: now } };
  const wrong = [];
  const measure = (page) => page.evaluate(() => {
    const top = document.querySelector('.top');
    const live = document.querySelector('.top .live').getBoundingClientRect();
    const band = document.querySelector('.top .account-band').getBoundingClientRect();
    return { live: live.right, band: { left: band.left, width: band.width }, height: top.getBoundingClientRect().height, wide: document.documentElement.scrollWidth, W: innerWidth };
  });
  for (const locale of ['ko-KR', 'en-US']) {
    for (const width of [1200, 1366, 1440, 1600, 1920]) {
      const { page, seen } = await open(ctx, app, { width, locale, edit: (path, body) => (path === '/api/overview' ? { ...body, account } : null) });
      await page.locator('.top .account-band .is-red').first().waitFor();
      const m = await measure(page);
      if (m.live > m.W || m.wide > m.W) wrong.push(`${locale} ${width} stopped: live word ends at ${Math.round(m.live)}, page ${m.wide} wide in a ${m.W} window`);
      if (m.band.width < 120 || m.band.left < 0) wrong.push(`${locale} ${width} stopped: the band has ${Math.round(m.band.width)} px for the stop`);
      assert.deepEqual(seen.problems, []);
      await page.close();
    }
    // The demo board reports no limit: no band (D100), and the head stays in the window.
    for (const width of [1200, 1280, 1366]) {
      const { page } = await open(ctx, app, { width, locale });
      const m = await page.evaluate(() => ({ band: !!document.querySelector('.top .account-band'), live: document.querySelector('.top .live').getBoundingClientRect().right, wide: document.documentElement.scrollWidth, W: innerWidth }));
      if (m.band) wrong.push(`${locale} ${width} unknown: a band is drawn`);
      if (m.live > m.W || m.wide > m.W) wrong.push(`${locale} ${width} unknown: live word ends at ${Math.round(m.live)}, page ${m.wide} wide`);
      await page.close();
    }
  }
  assert.deepEqual(wrong, []);
});

test('two accounts: the head names the stopped one, is as high as with one account, and its title has a line for each; both stopped, every word of the stops is in sight — lifting today and tomorrow, with short names and long ones; in a narrow window two names that differ only at their end read differently', { timeout: 240_000 }, async (ctx) => {
  const app = await start(ctx);
  // The browser's time zone is the one where it is past nine in the morning now: a stop that lifts three or seven hours
  // on lifts on its same day, one a day after that on another day, whose date the head says, whenever this runs.
  const east = ((9 - new Date().getUTCHours() + 36) % 24) - 12;
  const timezoneId = `Etc/GMT${east > 0 ? '-' : '+'}${Math.abs(east)}`;
  const now = Date.now();
  const NAMES = { short: [{ folder: '.claude-work' }, { folder: '.claude' }], long: [{ folder: '.claude-work-company-account-seoul-hq' }, { folder: '.claude', name: 'Personal side projects and study, 2026' }],
    alike: [{ folder: '.claude-personal' }, { folder: '.claude-work' }], wider: [{ folder: '.claude-work' }, { folder: '.claude-work-of-a-company-whose-account-has-a-name-longer-than-a-line-of-a-narrow-window' }] };
  const acc = (id, named, lifts) => ({ id, name: null, kind: null, ...named, stopped: lifts === null ? null : { type: 'five_hour', resetsAt: now + lifts * HOUR, sessionId: DEMO(1), observedAt: now - 60_000 },
    intake: { fiveHourPct: lifts === null ? 12 : 100, fiveHourResetsAt: now + 5 * HOUR, sevenDayPct: 20, sevenDayResetsAt: now + 50 * HOUR, at: now } });
  const wrong = [];
  /** The band's words that are cut (a name's own ellipsis aside), its names' widths, what can be read of them, and the head they are in. */
  const measure = (page) => page.evaluate(() => {
    const band = document.querySelector('.top .account-band');
    const kept = band.querySelector('.band-kept');
    const b = band.getBoundingClientRect();
    const names = [...kept.querySelectorAll('.is-name')];
    // Every character that can be read: a space at the end of a line hangs past the box, and nothing of it is missed.
    const inSight = (el) => {
      const rects = [];
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        for (let i = 0; i < text.length; i += 1) {
          if (/\s/.test(text.data[i])) continue;
          const one = document.createRange();
          one.setStart(text, i);
          one.setEnd(text, i + 1);
          rects.push(...[...one.getClientRects()].filter((r) => r.width > 0));
        }
      }
      return rects.length > 0 && rects.every((r) => r.left >= Math.max(b.left, 0) - 0.5 && r.right <= Math.min(b.right, innerWidth) + 0.5 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1);
    };
    const cut = [...kept.children].filter((el) => !names.includes(el) && !inSight(el)).map((el) => el.textContent);
    // A name's width with room to spare: the whole of it, or its first 24 letters' room.
    const spare = (el) => {
      const copy = el.cloneNode(true);
      copy.style.cssText = 'position: absolute; display: block; white-space: pre; max-width: 24ch';
      kept.append(copy);
      const { width } = copy.getBoundingClientRect();
      copy.remove();
      return width;
    };
    const widths = names.map((el) => el.getBoundingClientRect().width);
    // What can be read of a name: the whole of it, or as many of its first letters as its box holds with the ellipsis.
    const read = (el, width) => {
      const copy = el.cloneNode(true);
      copy.style.cssText = 'position: absolute; display: block; white-space: pre; min-width: 0; max-width: none';
      kept.append(copy);
      const whole = copy.textContent;
      for (let n = whole.length; n >= 0; n -= 1) {
        copy.textContent = n < whole.length ? `${whole.slice(0, n)}…` : whole;
        if (n === 0 || copy.getBoundingClientRect().width <= width + 0.05) break;
      }
      copy.remove();
      return copy.textContent;
    };
    return { cut, kept: kept.textContent, title: band.title, names: widths, read: names.map((el, i) => read(el, widths[i])), short: names.some((el, i) => widths[i] < spare(el) - 1), free: b.right - kept.lastElementChild.getBoundingClientRect().right,
      height: document.querySelector('.top').getBoundingClientRect().height, wide: document.documentElement.scrollWidth, W: innerWidth };
  });
  for (const locale of ['ko-KR', 'en-US']) {
    let board = {};
    const { page, seen } = await open(ctx, app, { locale, timezoneId, edit: (path, body) => (path === '/api/overview' ? { ...body, ...board } : null) });
    for (const [day, later] of [['today', 0], ['tomorrow', 24]]) {
      const two = (names, other) => [acc('bbbbbbbb', names[0], later + 3), acc('aaaaaaaa', names[1], other)];
      const { stopped, intake } = two(NAMES.short, null)[0];
      const boards = { alone: null, one: two(NAMES.short, null), both: two(NAMES.short, later + 7), 'one, long names': two(NAMES.long, null), 'both, long names': two(NAMES.long, later + 7) };
      const alone = {};                                      // the head's height with one account, by the window's width
      for (const [what, accounts] of Object.entries(boards)) {
        board = { account: { stopped, intake }, ...(accounts ? { accounts } : {}) };
        await page.reload();
        await waitOrTell(page, '.top .account-band .is-red', seen);
        for (const width of [360, 390, 980, 1200, 1366, 1600, 1899, 1900, 1920]) {
          const at = `${locale} ${width} ${day}, ${what}`;
          await resize(page, width);
          // The words by the page's own clock, in its time zone: the same modules the page runs.
          const want = await page.evaluate(async ([account, accs, others]) => {
            const { accountLines, bandHead } = await import('/js/words.js');
            const head = bandHead(accountLines(account, accs, Date.now(), { unknown: false, others }));
            return { kept: head.kept.map((p) => p[1]).join(''), title: head.title };
          }, [board.account, accounts, width >= 1600 && width < 1900 ? 'count' : true]);
          const m = await measure(page);
          if (m.cut.length || m.wide > m.W || m.W !== width) wrong.push(`${at}: ${JSON.stringify(m)}`);
          if (m.kept !== want.kept || m.title !== want.title) wrong.push(`${at}: "${m.kept}" / "${m.title}"`);
          if (/\d+\/\d+ \d\d:\d\d/.test(m.kept) !== (day === 'tomorrow')) wrong.push(`${at}: the case is not what it is called: "${m.kept}"`);
          if (m.names.length !== (!accounts ? 0 : what.startsWith('both') && (width < 1600 || width >= 1900) ? 2 : 1) || m.names.some((w) => w < 20)) wrong.push(`${at}: the names' widths ${JSON.stringify(m.names)}`);
          if (width >= 1600 && m.short && m.free > 1) wrong.push(`${at}: a name is cut where ${m.free} px are free`);
          // Which account stopped is what this line is for: where its words are longest, with a date, its name still has the room.
          if (what === 'one' && day === 'tomorrow' && width >= 1600 && width < 1900 && (m.short || m.height !== 48)) wrong.push(`${at}: the name of the stopped account has ${m.names} px, the head is ${m.height} px high`);
          if (accounts && width === 1600) {
            // Less room than the words need, whatever the names give: the head makes it, as for one account's stop.
            const search = page.locator('.top .search');
            await search.evaluate((el) => { el.style.width = '330px'; });
            const tight = await measure(page);
            await search.evaluate((el) => { el.style.width = ''; });
            if (tight.cut.length || tight.wide > tight.W || tight.names.some((w) => w < 20)) wrong.push(`${at}, a wider search box: ${JSON.stringify(tight)}`);
          }
          if (!accounts) alone[width] = m.height;
          else if ((what.startsWith('one') || width >= 1600) && m.height !== alone[width]) wrong.push(`${at}: ${m.height} px high, ${alone[width]} with one account`);
        }
        assert.deepEqual(seen.problems, [], `${locale} ${day}, ${what}`);
      }
      // A narrow window, where the row has the least room: the account that stopped is told from the other by its name, also
      // where the row is full; and of two that stopped neither name is cut, but one that no line of the row would hold.
      const narrow = {};
      for (const [what, accounts] of Object.entries({ personal: two(NAMES.alike, null), work: two([...NAMES.alike].reverse(), null), both: two(NAMES.alike, later + 7), wider: two(NAMES.wider, later + 7) })) {
        board = { account: { stopped, intake }, accounts };
        await page.reload();
        await waitOrTell(page, '.top .account-band .is-red', seen);
        for (const width of [360, 390]) {
          await resize(page, width);
          const m = narrow[`${what} ${width}`] = await measure(page);
          if (m.cut.length || m.wide > m.W || m.W !== width) wrong.push(`${locale} ${width} ${day}, names alike, ${what}: ${JSON.stringify(m)}`);
        }
      }
      for (const width of [360, 390]) {
        const [personal, work, both, wider] = ['personal', 'work', 'both', 'wider'].map((what) => narrow[`${what} ${width}`].read);
        const at = `${locale} ${width} ${day}`;
        if (personal[0] === work[0]) wrong.push(`${at}: .claude-personal and .claude-work both read "${work[0]}"`);
        if (both.join() !== '.claude-personal,.claude-work') wrong.push(`${at}, both stopped: the names read ${JSON.stringify(both)}`);
        if (wider[0] !== '.claude-work' || !/^\.claude-work-of-a.*…$/.test(wider[1])) wrong.push(`${at}, one name wider than a line: the names read ${JSON.stringify(wider)}`);
      }
    }
    await page.close();
  }
  assert.deepEqual(wrong, []);
});

test('a second account that appears in an open page: the first answer about some sessions to tell the accounts apart is followed by one whole read of the board, and the news after it by none', async (ctx) => {
  // Two config folders, and a session in the first alone: one account, until the second folder has one too.
  const base = tmpDir('centaur-two-');
  const [mine, work] = ['.claude', '.claude-work'].map((folder) => path.join(base, folder));
  for (const root of [mine, work]) fs.mkdirSync(root);
  const session = (id, cwd) => new FakeSession({ id, cwd, start: Date.now() - 10 * 60_000 }).prompt('작업').say('시작합니다.').end('끝났습니다.');
  const blog = session('aaaaaaaa-0000-4000-8000-000000000001', '/work/blog');
  const shop = session('bbbbbbbb-0000-4000-8000-000000000002', '/work/shop-api');
  writeTree(mine, [blog]);
  const app = await runTower({ root: [mine, work], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  ctx.after(() => app.stop());
  const { page, seen } = await open(ctx, app);
  await page.waitForTimeout(500);                            // the page's first reads are over
  const asked = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === '/api/overview') asked.push(u.search); });
  /** What the page reads of the overview when the tower tells it of news of session `s`. */
  const readFor = async (s) => {
    asked.length = 0;
    const row = page.waitForResponse((r) => { const u = new URL(r.url()); return u.pathname === '/api/overview' && u.search === `?ids=${s.id}`; });
    app.tower.broadcast('change', { ids: [s.id] });
    await row;
    await page.waitForTimeout(700);
    return [...asked];
  };
  assert.deepEqual(await readFor(blog), [`?ids=${blog.id}`], 'one account');
  writeTree(work, [shop]);
  await app.index.scan();
  assert.deepEqual(await readFor(shop), [`?ids=${shop.id}`, ''], 'the rows this answer did not bring name no account: the board is read whole, once');
  assert.deepEqual(await readFor(blog), [`?ids=${blog.id}`], 'every row names its account');
  assert.deepEqual(seen.problems, []);
});

test('where the head has no room for the account\'s band, the band drops whole groups and never a fragment (D70): at 1024, 1200, 1280 and 1366 in Korean and English each group of a known use is drawn whole or not at all; the demo\'s band, which knows nothing, is not drawn at any width (D100)', { timeout: 120_000 }, async (ctx) => {
  const app = await start(ctx);
  const now = Date.now();
  const account = { stopped: null, intake: { fiveHourPct: 34, fiveHourResetsAt: now + 83 * 60_000, sevenDayPct: 12, sevenDayResetsAt: now + 3 * 86400_000, at: now } };
  const wrong = [];
  const drawn = {};
  for (const locale of ['ko-KR', 'en-US']) {
    for (const width of [1024, 1200, 1280, 1366]) {
      for (const known of [false, true]) {
        const { page, seen } = await open(ctx, app, { width, locale, ...(known ? { edit: (path, body) => (path === '/api/overview' ? { ...body, account } : null) } : {}) });
        if (!known) {
          await page.waitForTimeout(200);
          drawn[`${locale} ${width} demo`] = await page.locator('.top .account-band').count();
          assert.deepEqual(seen.problems, []);
          await page.close();
          continue;
        }
        await page.locator('.top .account-band').waitFor({ state: 'attached' });
        await page.locator('.top .account-band .is-dim').first().waitFor({ state: 'attached' });
        // the glyphs on the band's line (what wraps below it is not drawn): each whole inside the band, none cut at its edge
        const m = await page.evaluate(() => {
          const band = document.querySelector('.top .account-band');
          const b = band.getBoundingClientRect();
          const glyphs = [];
          const walker = document.createTreeWalker(band, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.textContent.trim()) continue;
            const r = document.createRange();
            r.selectNodeContents(n);
            for (const q of r.getClientRects()) if (q.width > 0 && q.top < b.bottom - 1 && q.bottom > b.top + 1) glyphs.push({ text: n.textContent, l: q.left, r: q.right });
          }
          const cut = glyphs.filter((g) => g.l < b.left - 0.5 || g.r > b.right + 0.5).map((g) => g.text);
          const ellipsis = [...band.querySelectorAll('*')].filter((el) => getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent);
          return { cut, ellipsis, shown: glyphs.map((g) => g.text).join(''), width: Math.round(b.width), wide: document.documentElement.scrollWidth, W: innerWidth };
        });
        const at = `${locale} ${width}${known ? ' known' : ' demo'}`;
        drawn[at] = m.shown;
        if (m.cut.length || m.ellipsis.length) wrong.push(`${at}: ${JSON.stringify(m)}`);
        if (m.wide > m.W) wrong.push(`${at}: the page is ${m.wide} px wide in a ${m.W} px window`);
        assert.deepEqual(seen.problems, [], at);
        await page.close();
      }
    }
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(Object.entries(drawn).filter(([at, n]) => at.endsWith(' demo') && n !== 0), [], 'the demo\'s band, knowing nothing, is never drawn');
  assert.ok(Object.keys(drawn).some((at) => at.endsWith(' known') && drawn[at].length > 0), 'a known use is drawn where there is room');
});

test('a band that warns (a limit at 75–89 %, yellow) keeps what it says whole up to the warning, all of it in its title — on a row of its own below 1600 px, inline at 1600 — in Korean and English; the head stays in the window', { timeout: 150_000 }, async (ctx) => {
  const app = await start(ctx);
  const now = Date.now();
  const wrong = [];
  // The warning first (the five hours), and the warning second (the seven days, behind a five-hour use that says nothing).
  const accounts = {
    '5h 85%': { stopped: null, intake: { fiveHourPct: 85, fiveHourResetsAt: now + 83 * 60_000, sevenDayPct: 40, sevenDayResetsAt: now + 3 * 86400_000, at: now } },
    '7d 80%': { stopped: null, intake: { fiveHourPct: 30, fiveHourResetsAt: now + 83 * 60_000, sevenDayPct: 80, sevenDayResetsAt: now + 3 * 86400_000, at: now } },
  };
  for (const [what, account] of Object.entries(accounts)) {
    for (const locale of ['ko-KR', 'en-US']) {
      for (const width of [1024, 1100, 1200, 1280, 1366, 1600]) {
        const { page, seen } = await open(ctx, app, { width, locale, edit: (path, body) => (path === '/api/overview' ? { ...body, account } : null) });
        await page.locator('.top .account-band .is-yellow').first().waitFor({ state: 'attached' });
        const m = await page.evaluate(() => {
          const band = document.querySelector('.top .account-band');
          const b = band.getBoundingClientRect();
          const pieces = [...band.querySelectorAll('span:not(:has(span))')];               // the pieces, in their order
          const upTo = pieces.indexOf(band.querySelector('.is-yellow'));
          const cut = pieces.slice(0, upTo + 1).filter((el) => { const r = el.getBoundingClientRect(); return r.width === 0 || r.left < b.left - 1 || r.right > b.right + 1; }).map((el) => el.textContent);
          return { cut, warn: band.querySelector('.is-yellow').textContent, row: document.querySelector('.top').classList.contains('has-band-row'), title: band.getAttribute('title'), text: band.textContent,
            live: document.querySelector('.top .live').getBoundingClientRect().right, wide: document.documentElement.scrollWidth, W: innerWidth };
        });
        const at = `${what} ${locale} ${width}`;
        if (m.cut.length) wrong.push(`${at}: ${JSON.stringify(m.cut)} cut, up to the warning "${m.warn}"`);
        if (m.row !== (width < 1600)) wrong.push(`${at}: the band on a row of its own: ${m.row}`);
        if ((m.title ?? '').replace(/\s+/g, ' ').trim() !== m.text.replace(/\s+/g, ' ').trim()) wrong.push(`${at}: title ${JSON.stringify(m.title)} is not the band's ${JSON.stringify(m.text)}`);
        if (m.live > m.W || m.wide > m.W) wrong.push(`${at}: live word ends at ${Math.round(m.live)}, page ${m.wide} wide in a ${m.W} window`);
        assert.deepEqual(seen.problems, []);
        await page.close();
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test('the deck says a session\'s facts in metaWords\' words, the next compaction beside the context in compactionWords\', and where its cost was measured', async (t) => {
  const app = await start(t);
  const id = DEMO(10);
  const meta = { effort: 'high', pr: { number: 42, state: 'approved' }, worktree: { name: 'settlement', branch: 'feat/settlement-export' }, version: '2.1.337' };
  const { page, seen } = await open(t, app, {
    width: 1920, height: 1080,
    edit: (path, body) => (path.endsWith(`${id}/lite`) ? { ...body, meta, cost: { usd: 1.42 } } : path === '/api/overview' ? { ...body, sessions: body.sessions.map((s) => (s.id === id ? { ...s, cost: { usd: 1.5, live: true } } : s)) } : null),
  });
  await deck(page, id);
  const lite = await get(app, `/api/sessions/${id}/lite`);
  const facts = page.locator('.deck .deck-facts');
  await facts.waitFor();
  // The label ("shop-api ⑂settlement") already names the worktree: the facts do not say it again.
  assert.equal((await facts.innerText()).replace(/\s+/g, ' ').trim(), text(metaWords({ ...meta, worktree: null })).replace(/\s+/g, ' '));
  assert.equal(await page.locator('.deck .deck-meta').filter({ hasText: 'Claude Code 2.1.337' }).count(), 1, 'the version is said once');
  const cmp = text(compactionWords(lite.compaction));
  assert.ok(cmp, `the long day has a compaction estimate: ${JSON.stringify(lite.compaction)}`);
  assert.ok((await page.locator('.deck .gauge.is-context').innerText()).includes(cmp.split(' · ')[0]), 'the distance beside the context');
  // The status line counts the cost now: the live figure, said to be the status line's.
  const cost = page.locator('.deck .gauge.is-cost');
  assert.match(await cost.innerText(), /\$1\.50[\s\S]*상태 줄/);
  assert.deepEqual(seen.problems, []);
});

test('the briefing says once, with the command to run, that the hooks\' error log grew since the tower started', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app, { edit: (path, body) => (path === '/api/overview' ? { ...body, sessions: body.sessions.map((s) => ({ ...s, hookErrorsGrew: true })) } : null) });
  const line = page.locator('.brief .notice.is-hook-errors');
  await line.waitFor();
  assert.equal(await line.count(), 1);
  assert.equal((await line.innerText()).replace(/\s+/g, ' ').trim(), text(hookErrorsWords(true)));
  assert.equal(await line.locator('code').innerText(), 'centaur doctor');
  assert.deepEqual(seen.problems, []);
});

// ── a long session, a page at a time (SCALE-5, SCALE-6: the page halves of D68) ────────────────────────

test('a long session: the Commands tab reads its newest page, an older page on request and what came after on a change; the lite detail is read since its revision', { timeout: 90_000 }, async (ctx) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000c05-de00-4000-8000-000000000c05';
  const s = new FakeSession({ id, cwd: '/work/paging', start: Date.now() - 30 * 60_000, branch: 'main' }).prompt('명령을 많이 돌려줘');
  for (let i = 0; i < 230; i += 1) s.tool('Bash', { command: `echo step-${i}` }, { text: `step-${i}` });
  s.end('다 돌렸습니다.');
  const cut = s.records.length;
  s.prompt('테스트도 돌려줘').tool('Bash', { command: 'npm test -- --grep paging' }, { text: '1 passing' }).end('통과했습니다.');
  writeTree(root, [s]);
  const file = path.join(root, 'projects', encodeCwd('/work/paging'), `${id}.jsonl`);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  fs.writeFileSync(file, `${lines.slice(0, cut).join('\n')}\n`);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  ctx.after(() => app.stop());
  const { page, seen } = await open(ctx, app, { width: 1920, height: 1080 });
  const asked = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.endsWith('/commands') || u.pathname.endsWith('/lite')) asked.push(`${u.pathname.split('/').at(-1)}${u.search}`); });
  await deck(page, id);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('4');
  await page.waitForSelector('.tabpanel table tbody tr');
  assert.deepEqual(asked.filter((x) => x.startsWith('commands')), ['commands?limit=200'], 'the newest page, not the whole list');
  assert.equal(await page.locator('.tabpanel table tbody tr').count(), 200);
  assert.equal((await page.locator('.cmd-held').innerText()).trim(), '최근 200개 · 모두 230개');
  // While older pages are unread, the check and failure counts are of the commands held, and say so (P4).
  const filters = () => page.locator('.tabpanel .filters button').allInnerTexts();
  assert.deepEqual((await filters()).map((x) => x.trim()), ['전체 230', '최근 중 검증 0', '최근 중 실패 0']);
  // The page before it, on request: every command, in order.
  await page.locator('.cmd-older').click();
  await page.waitForFunction(() => document.querySelectorAll('.tabpanel table tbody tr').length === 230);
  assert.deepEqual((await filters()).map((x) => x.trim()), ['전체 230', '검증만 0', '실패 0'], 'the whole list held: its counts');
  assert.ok(asked.some((x) => /^commands\?before=\d+&limit=200$/.test(x)), JSON.stringify(asked));
  assert.equal(await page.locator('.cmd-older').count(), 0, 'nothing older left');
  assert.match(await page.locator('.tabpanel table tbody tr').first().innerText(), /echo step-0/);
  // The session goes on: the lite detail is read since its revision, and the list asks for what came after its last line.
  asked.length = 0;
  fs.appendFileSync(file, `${lines.slice(cut).join('\n')}\n`);
  await page.waitForFunction(() => [...document.querySelectorAll('.tabpanel table tbody tr')].some((tr) => tr.textContent.includes('npm test -- --grep paging')), null, { timeout: 20_000 });
  assert.equal(await page.locator('.tabpanel table tbody tr').count(), 231, 'the new command added to what was held, nothing lost');
  assert.ok(asked.some((x) => /^lite\?since=[0-9a-f]+\.\d+\.\d+$/.test(x)), `the lite detail since its revision: ${JSON.stringify(asked)}`);
  assert.ok(asked.some((x) => /^commands\?after=\d+&limit=200$/.test(x)), `what came after: ${JSON.stringify(asked)}`);
  assert.ok(!asked.includes('commands?limit=200'), 'the list did not start again');
  // The flow shows the new turn: the rows that changed came, the rest were kept.
  await page.keyboard.press('1');
  await page.waitForFunction(() => document.querySelectorAll('.flow-list .trow.is-human').length === 2);
  assert.deepEqual(seen.problems, []);
});

test('the Commands tab loses nothing when the session changes again while a page is on its way: the page is merged, and what came after it is asked', { timeout: 90_000 }, async (ctx) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000c06-de00-4000-8000-000000000c06';
  const s = new FakeSession({ id, cwd: '/work/onitsway', start: Date.now() - 30 * 60_000, branch: 'main' }).prompt('명령을 많이 돌려줘');
  for (let i = 0; i < 230; i += 1) s.tool('Bash', { command: `echo step-${i}` }, { text: `step-${i}` });
  s.end('다 돌렸습니다.');
  const cut = s.records.length;
  s.prompt('하나 더').tool('Bash', { command: 'echo live-a' }, { text: 'a' }).end('a.');
  const mid = s.records.length;
  s.prompt('또 하나').tool('Bash', { command: 'echo live-b' }, { text: 'b' }).end('b.');
  writeTree(root, [s]);
  const file = path.join(root, 'projects', encodeCwd('/work/onitsway'), `${id}.jsonl`);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  fs.writeFileSync(file, `${lines.slice(0, cut).join('\n')}\n`);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  ctx.after(() => app.stop());
  const { page, seen } = await open(ctx, app, { width: 1920, height: 1080 });
  await deck(page, id);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('4');
  await page.waitForSelector('.tabpanel table tbody tr');
  // The first page asked after the last line is answered by the tower at once and reaches the page only when let go:
  // a slow link (a tunnel, a tower far away) on which the session changes again meanwhile.
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  let held = null;
  await page.route((u) => u.pathname.endsWith('/commands') && u.search.includes('after='), async (route) => {
    if (held) return route.continue();
    held = route.request().url();
    const res = await passOn(route);
    if (!res) return;
    await released;
    return route.fulfill({ response: res });
  });
  const lites = [];
  page.on('requestfinished', (r) => { if (new URL(r.url()).pathname.endsWith('/lite')) lites.push(Date.now()); });
  fs.appendFileSync(file, `${lines.slice(cut, mid).join('\n')}\n`);
  for (let i = 0; i < 200 && !held; i += 1) await new Promise((r) => setTimeout(r, 50));
  assert.ok(held, 'the change asked what came after');
  const before = lites.length;
  fs.appendFileSync(file, `${lines.slice(mid).join('\n')}\n`);
  for (let i = 0; i < 300 && lites.length === before; i += 1) await new Promise((r) => setTimeout(r, 50));
  assert.ok(lites.length > before, 'the second change reached the page');
  await new Promise((r) => setTimeout(r, 300));
  release();
  const has = (what) => page.evaluate((w) => [...document.querySelectorAll('.tabpanel table tbody tr')].some((tr) => tr.textContent.includes(w)), what);
  await page.waitForFunction(() => ['echo live-a', 'echo live-b'].every((w) => [...document.querySelectorAll('.tabpanel table tbody tr')].some((tr) => tr.textContent.includes(w))), null, { timeout: 15_000 })
    .catch(async () => assert.fail(`after the page on its way: live-a ${await has('echo live-a')}, live-b ${await has('echo live-b')}`));
  assert.equal(await page.locator('.tabpanel table tbody tr').count(), 202);
  assert.equal((await page.locator('.cmd-held').innerText()).trim(), '최근 202개 · 모두 232개');
  assert.deepEqual(seen.problems, []);
});

test('the Commands tab says of a killed session\'s last command that its end was not recorded, behind a line an earlier crash left torn too', { timeout: 90_000 }, async (ctx) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000c08-de00-4000-8000-000000000c08';
  const s = new FakeSession({ id, cwd: '/work/killed', start: Date.now() - 30 * 60_000, branch: 'main' }).prompt('올려줘')
    .tool('Bash', { command: 'npm test' }, { text: '3 passing' }).pending('Bash', { command: 'git push origin main' });
  writeTree(root, [s]);
  const file = path.join(root, 'projects', encodeCwd('/work/killed'), `${id}.jsonl`);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  fs.writeFileSync(file, `${[...lines.slice(0, -1), '{"type":"assistant","mess', '', lines.at(-1)].join('\n')}\n`);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  ctx.after(() => app.stop());
  const { page, seen } = await open(ctx, app, { width: 1920, height: 1080 });
  await deck(page, id);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('4');
  await page.waitForSelector('.tabpanel table tbody tr');
  const said = await page.locator('.tabpanel table tbody tr').evaluateAll((rows) => rows.map((tr) => [tr.cells[0].textContent.trim(), tr.cells[3].textContent.trim()]));
  assert.deepEqual(said, [['npm test', '오류 기록 없음'], ['git push origin main', '결과 모름(끝이 기록되지 않음)']]);
  assert.deepEqual(seen.problems, []);
});

test('the Commands tab paints only a command that ran and failed as an error: a call denied before it ran — by the gate or by the human — says so, is not painted red and is not counted as failed (ko, en)', { timeout: 90_000 }, async (ctx) => {
  const root = tmpDir('centaur-claude-');
  const id = 'e0000c07-de00-4000-8000-000000000c07';
  const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
  const s = new FakeSession({ id, cwd: '/work/denied', start: Date.now() - 30 * 60_000, branch: 'main' }).prompt('배포해')
    .tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' })
    .tool('Bash', { command: 'git push --force origin main' }, { error: 'PreToolUse:Bash hook error: [Centaur Tower] force-push — Overwrites history on the remote.' })
    .tool('Bash', { command: 'rm -rf dist' }, { error: REJECTED, denial: 'user-rejected' })
    .end('막혔습니다.');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  ctx.after(() => app.stop());
  for (const [locale, lang] of [['ko-KR', 'ko'], ['en-US', 'en']]) {
    const { page, seen } = await open(ctx, app, { width: 1920, height: 1080, locale });
    await deck(page, id);
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press('4');
    await page.waitForSelector('.tabpanel table tbody tr');
    const rows = await page.locator('.tabpanel table tbody tr').evaluateAll((trs) => trs.map((tr) => [tr.querySelector('.mono')?.textContent ?? '', tr.classList.contains('is-error'), tr.children[3]?.textContent ?? '']));
    const filters = (await page.locator('.tabpanel .filters button').allInnerTexts()).map((x) => x.trim());
    setLang(lang);
    try {
      const by = new Map(rows.map(([cmd, ...rest]) => [cmd, rest]));
      assert.deepEqual([...by.keys()].sort(), ['git push --force origin main', 'npm test', 'rm -rf dist'], `${locale}: ${JSON.stringify(rows)}`);
      assert.deepEqual(by.get('npm test'), [true, t('cmd.fail', { n: 1 })], `${locale}: the one that ran and failed`);
      assert.deepEqual(by.get('git push --force origin main'), [false, t('cmd.denied')], `${locale}: the gate denied it`);
      assert.deepEqual(by.get('rm -rf dist'), [false, t('cmd.denied')], `${locale}: the human rejected it`);
      assert.equal(filters[2], t('cmd.failed', { n: 1 }), `${locale}: ${JSON.stringify(filters)}`);
    } finally { setLang('ko'); }
    assert.deepEqual(seen.problems, []);
  }
});

// ── a tower that hangs with its stream open (CLIWEB-1) ───────────────────────────────────────────────

test('a tower stopped with its connection open (SIGSTOP): the page stops saying live and says the tower does not answer, and is live again once it runs', { skip: process.platform === 'win32' ? 'SIGSTOP is POSIX' : false, timeout: 150_000 }, async (ctx) => {
  const { spawn } = await import('node:child_process');
  const bin = fileURLToPath(new URL('../../bin/centaur.js', import.meta.url));
  const child = spawn(process.execPath, [bin, 'demo', '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  ctx.after(() => { try { child.kill('SIGCONT'); child.kill('SIGINT'); } catch { /* gone */ } });
  let out = '';
  const url = await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { out += d; const m = /open\s+(http:\/\/\S+#ticket=\S+)/.exec(out); if (m && /found\s+/.test(out)) resolve(m[1]); });
    child.on('exit', (code) => reject(new Error(`demo exited ${code}`)));
  });
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'ko-KR' });
  ctx.after(() => context.close());
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForSelector('.strip');
  const liveNow = () => page.evaluate(() => { const el = document.querySelector('.top .live'); return !!el && !el.classList.contains('is-off') && el.textContent.includes('실시간') && !document.querySelector('.banner.is-offline'); });
  await page.waitForFunction(() => document.querySelector('.top .live')?.textContent.includes('실시간'));
  assert.equal(await liveNow(), true);
  child.kill('SIGSTOP');
  // The stream stays open and carries nothing: within the quiet span (40 s), the page gives it up and says so.
  await page.waitForSelector('.banner.is-offline', { timeout: 70_000 });
  assert.equal(await liveNow(), false, 'the page no longer says live');
  // The head's word agrees with the banner from the moment it shows: not "live" beside "the tower is not answering".
  const word = await page.evaluate(() => { const el = document.querySelector('.top .live'); return { text: el.textContent.trim(), off: el.classList.contains('is-off') }; });
  assert.ok(word.off && !word.text.includes('실시간'), `the head's word with the banner: ${JSON.stringify(word)}`);
  child.kill('SIGCONT');
  await page.waitForFunction(() => !document.querySelector('.banner.is-offline') && document.querySelector('.top .live')?.textContent.includes('실시간'), null, { timeout: 30_000 });
});
