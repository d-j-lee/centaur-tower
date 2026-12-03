// End-to-end, round 6: a rack longer than the window and the deck next to it each keep their place
// when the keyboard moves through the sessions, and the resume line for a Windows directory is read
// as written by every shell it may be pasted into. Each test gets its own tower.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const MIN = 60_000;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

/**
 * A demo tower with a fleet of fourteen: the demo's nine sessions and five more whose report waits
 * to be read. Its rack is longer than a small window, and no bay holds more strips than it shows.
 */
async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const now = Date.now();
  writeTree(app.index.roots[0], [61, 62, 63, 64, 65].map((n) => new FakeSession({ id: EXTRA(n), cwd: `/work/zz-fleet-${n}`, start: 0, branch: `b${n}` }).prompt(`task ${n}`).end(`done ${n}`).endAt(now - n * MIN)));
  await app.index.scan();
  return app;
}

/** Opens a page in a fresh browser profile and collects anything that went wrong on it. */
async function open(t, url, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(url);
  await page.waitForSelector('.strip');
  return { page, problems };
}

/** Two frames: whatever the page was about to draw or do has been drawn and done. */
const drawn = (page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));

/**
 * Resolves once the deck on screen is the one of this session, with its strip marked in the rack — and
 * what the page does after it has drawn a new route (it goes to its top) has been done as well.
 */
async function opened(page, id) {
  await page.waitForFunction((sid) => {
    const strip = document.querySelector(`.strip.is-selected[data-session="${sid}"]`);
    const title = document.querySelector('.deck h1');
    return !!strip && !!title && title.textContent === strip.querySelector('.strip-intent').textContent;
  }, id);
  await drawn(page);
}

/** Is the strip of this session, and is the title of the deck, fully inside the window and clear of the approval band? */
const inSight = (page, id) => page.evaluate((sid) => {
  const band = document.querySelector('.dock')?.getBoundingClientRect().bottom ?? 0;
  const inside = (el) => { const b = el.getBoundingClientRect(); return b.height > 0 && b.top >= band - 1 && b.bottom <= window.innerHeight + 1; };
  return { strip: inside(document.querySelector(`[data-session="${sid}"]`)), title: inside(document.querySelector('.deck h1')) };
}, id);

/** Where things are: the document, the rack inside its pane, the selected strip and the deck's title in the window. */
const place = (page) => page.evaluate(() => [window.scrollY, document.querySelector('.rack-pane').scrollTop, document.querySelector('.strip.is-selected').getBoundingClientRect().top, document.querySelector('.deck h1').getBoundingClientRect().top].map(Math.round));

/**
 * A live update of this session, taken in by the page: the rack and the deck have both been read again.
 * (The page waits a moment for more news and then goes by the last it heard. News of another session right
 * behind this one — the demo writes to one every few seconds — takes its place, and the deck is not read:
 * so the tower says it again until it has been.)
 */
async function liveUpdate(app, page, id) {
  const wanted = ['/api/overview', `/api/sessions/${id}/lite`];
  const read = new Set();
  const note = (response) => { const what = wanted.find((path) => new URL(response.url()).pathname === path); if (what) read.add(what); };
  page.on('response', note);
  const end = Date.now() + 15_000;
  while (read.size < wanted.length) {
    if (Date.now() > end) assert.fail('timed out waiting for the page to read the rack and the deck again');
    app.tower.broadcast('change', { ids: [id] });
    await new Promise((r) => setTimeout(r, 600));
  }
  page.off('response', note);
  await drawn(page);
}

// ── U1: j/k through a rack longer than the window ────────────────────────────────────────────────

for (const width of [1440, 981]) {
  test(`U1: at ${width}px, j and k through a rack longer than the window keep the selected strip in sight and open every deck at its top`, async (t) => {
    const app = await start(t);
    // (Below 1200 px the strips are one line each: a lower window keeps the rack much longer than it.)
    const { page, problems } = await open(t, app.url, { viewport: { width, height: width >= 1200 ? 480 : 340 } });
    await page.click('.bay.st-idle .bay-head');                  // the idle bay starts folded: now every session has a strip
    const ids = await page.locator('a.strip').evaluateAll((strips) => strips.map((el) => el.dataset.session));
    const fleet = await page.locator('.tally b').evaluateAll((counts) => counts.reduce((sum, el) => sum + Number(el.textContent), 0));
    assert.deepEqual([ids.length, fleet >= 12], [fleet, true], 'a fleet of twelve or more, and every session of it has a strip');
    assert.ok(await page.evaluate(() => document.querySelector('.rack-pane nav').getBoundingClientRect().height > 2 * window.innerHeight), 'the rack is much longer than the window');
    await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });

    const press = async (key, id, n) => {
      await page.keyboard.press(key);
      await opened(page, id);
      assert.deepEqual(await inSight(page, id), { strip: true, title: true }, `after "${key}" to session ${n + 1} of ${ids.length}`);
    };
    for (const [n, id] of ids.entries()) await press('j', id, n);            // down to the last session

    // There, with the rack at its end and the document scrolled down the deck: the raw-record drawer
    // and a live update leave everything where it is.
    await page.locator('.turn').first().locator('.chip').first().click();
    const raw = page.locator('.items .linkish', { hasText: '원본' }).first();
    await raw.waitFor();
    await raw.evaluate((el) => window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - window.innerHeight * 0.75));
    const before = await place(page);
    assert.ok(before[0] > 100 && before[1] > 100, `the document and the rack are both scrolled (${before})`);
    await raw.click();
    await page.waitForSelector('.drawer .raw');
    assert.deepEqual(await place(page), before, 'opening the raw-record drawer moved nothing');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.drawer'));
    assert.deepEqual(await place(page), before, 'closing it moved nothing');
    await liveUpdate(app, page, ids.at(-1));
    assert.deepEqual(await place(page), before, 'a live update, which reads the rack and the deck again, moved nothing');

    await page.evaluate(() => document.activeElement?.blur?.());
    for (let n = ids.length - 2; n >= 0; n -= 1) await press('k', ids[n], n);   // and back up to the first
    assert.deepEqual(problems, []);
  });
}

test('U1: at 980px, where an open session replaces the list, the page starts at the top of the session', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 980, height: 480 } });
  const scrolled = () => page.evaluate(() => Math.round(window.scrollY));
  const title = () => page.evaluate(() => { const b = document.querySelector('.deck h1').getBoundingClientRect(); return b.top >= 0 && b.bottom <= window.innerHeight; });
  const ids = await page.locator('a.strip').evaluateAll((strips) => strips.map((el) => el.dataset.session));
  // One column: the whole list, then the briefing. Here the list is not a pane that scrolls by itself.
  const listed = () => page.evaluate(() => document.querySelector('.rack-pane nav').getBoundingClientRect().bottom <= document.querySelector('.deck-pane').getBoundingClientRect().top);
  assert.equal(await listed(), true, 'the list ends before the briefing begins');
  const last = page.locator('a.strip').last();
  await last.scrollIntoViewIfNeeded();
  assert.ok(await scrolled() > 100, 'the list is longer than the window');
  await last.click();
  await opened(page, ids.at(-1));
  assert.deepEqual([await scrolled(), await title()], [0, true], 'a session opened from far down the list');
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 200); });
  await page.keyboard.press('k');
  await opened(page, ids.at(-2));
  assert.deepEqual([await scrolled(), await title()], [0, true], 'and the one "k" goes to from there');
  await page.evaluate(() => window.scrollTo(0, 200));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.brief h1');
  // (The list is drawn first and the page goes to its top a moment later: wait for that, then look.)
  await page.waitForFunction(() => window.scrollY === 0).catch(() => {});
  assert.deepEqual([await scrolled(), await listed()], [0, true], 'and the list it goes back to');
  assert.deepEqual(problems, []);
});

// ── U2: the resume line for a Windows directory ──────────────────────────────────────────────────

test('U2: a Windows directory is single-quoted — PowerShell and Git Bash read that as written, a UNC path and a closing backslash included; double quotes only for an apostrophe', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  const cases = [
    ['C:\\Users\\me\\my proj', "cd 'C:\\Users\\me\\my proj'; claude --resume x"],
    ['C:\\', "cd 'C:\\'; claude --resume x"],
    ['\\\\nas\\share\\my app', "cd '\\\\nas\\share\\my app'; claude --resume x"],
    ["C:\\Users\\O'Brien\\proj", 'cd "C:\\Users\\O\'Brien\\proj"; claude --resume x'],
    ["C:\\it's\\$x", "cd 'C:\\it''s\\$x'; claude --resume x"],
    ['/home/kim/my proj', "cd '/home/kim/my proj' && claude --resume x"],
    // PowerShell ends a single-quoted string at a typographic apostrophe as it does at a plain one.
    ['C:\\Users\\Kim’s docs', 'cd "C:\\Users\\Kim’s docs"; claude --resume x'],
  ];
  const made = await page.evaluate((list) => import('./js/format.js').then((m) => list.map((cwd) => m.resumeCommand({ command: 'claude --resume x', cwd }))), cases.map(([cwd]) => cwd));
  assert.deepEqual(made.map((command) => command.line), cases.map(([, line]) => line));
  if (process.platform !== 'win32') {
    // Git Bash is bash: given the word after `cd`, it must read back the directory, every backslash of it.
    for (const [i, [cwd]] of cases.slice(0, 3).entries()) {
      const word = /^cd (.+); $/.exec(made[i].cd)[1];
      const ran = spawnSync('bash', ['-c', `printf '%s' ${word}`], { encoding: 'utf8' });
      assert.deepEqual([ran.status, ran.stdout], [0, cwd]);
    }
  }
});
