// End-to-end, round 7: what the keyboard reaches and what stays on screen when something changes
// under the human — a route under the raw-record drawer, a button switched off under the focus, news
// of two sessions at once, strips that are folded away, a click in the rack beside the deck — and
// which shells the resume line is written for. Each test gets its own tower.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { buildDemo } from '../../src/demo/scenarios.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const MIN = 60_000;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

/** A finished session whose report waits to be read. */
const finished = (n, now, cwd = `/work/zz-fleet-${n}`) => new FakeSession({ id: EXTRA(n), cwd, start: 0, branch: `b${n}` }).prompt(`task ${n}`).end(`done ${n}`).endAt(now - n * MIN);

/**
 * A demo tower and `extra` more sessions whose report waits to be read (61, 62, …): with five the
 * your-turn bay holds exactly the seven strips a bay shows, with eight it holds three more than that.
 */
async function start(t, extra = 5) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const now = Date.now();
  writeTree(app.index.roots[0], Array.from({ length: extra }, (_, i) => finished(61 + i, now)));
  await app.index.scan();
  return app;
}

/** The demo's sessions under a tower that writes nothing by itself: every piece of news is the test's own. */
async function calm(t) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, buildDemo().sessions);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/** Opens a page in a fresh browser profile and collects anything that went wrong on it. */
async function open(t, url, { prepare, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  if (prepare) await prepare(page);
  await page.goto(url);
  await page.waitForSelector('.strip');
  return { page, context, problems };
}

/** Two frames: whatever the page was about to draw or do has been drawn and done. */
const drawn = (page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
const hash = (page) => page.evaluate(() => location.hash);

/** Goes to a session's deck by address, the way a bookmarked link would, and waits until it is drawn. */
async function deck(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await opened(page, id);
}

/** Resolves once the deck on screen is this session's, with its strip marked in the rack where it has one. */
async function opened(page, id) {
  await page.waitForFunction((sid) => {
    const title = document.querySelector('.deck h1');
    const strip = document.querySelector(`.strip[data-session="${sid}"]`);
    return location.hash === `#/s/${sid}` && !!title && (!strip || (strip.classList.contains('is-selected') && title.textContent === strip.querySelector('.strip-intent').textContent));
  }, id);
  await drawn(page);
}

/** The sessions whose strip the rack shows, in the order it shows them. */
const shown = (page) => page.locator('.rack-pane a.strip').evaluateAll((strips) => strips.map((el) => el.dataset.session));

// ── U4: the raw-record drawer belongs to the session it was opened from ───────────────────────────

test('U4: the raw-record drawer closes when the route changes under it — Back, Forward, an address typed into the tab', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  const [a, b] = [EXTRA(61), EXTRA(62)];
  const raw = async () => {
    await page.locator('.report.is-top .linkish', { hasText: '원본' }).click();
    await page.waitForSelector('.drawer .raw');
  };
  const drawer = () => page.locator('.drawer').count();
  await deck(page, b);
  await deck(page, a);                                   // two entries in the tab's history: b, then a

  await raw();
  await page.goBack();
  await opened(page, b);
  assert.equal(await drawer(), 0, 'Back to the session before: the drawer of the one that was left is gone');
  await raw();
  await page.goForward();
  await opened(page, a);
  assert.equal(await drawer(), 0, 'Forward: the same');
  await raw();
  await page.evaluate(() => { location.hash = '#/timeline'; });
  await page.waitForSelector('.deck-pane .lanes');
  await drawn(page);
  assert.equal(await drawer(), 0, 'an address typed into the tab: the same');
  // The drawer took the keyboard while it was open; with it gone the shortcuts are the page's again.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => location.hash === '#/');

  // What the drawer did before stays: Escape closes it and leaves the session where it is.
  await deck(page, a);
  await raw();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.drawer'));
  assert.equal(await hash(page), `#/s/${a}`);
  assert.deepEqual(problems, []);
});

// ── U5: the keyboard after "Leave directive" ──────────────────────────────────────────────────────

test('U5: what is typed after a directive is sent lands in the field, on success and on refusal; a key that meets a switched-off button reaches no shortcut', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  const id = EXTRA(61);
  const field = page.locator('.compose textarea');
  const send = page.locator('.compose .btn.is-primary');
  /** Holds every request to this address until the test lets it through, or answers it with `answer`. */
  const gate = async (pattern, answer = null) => {
    let open;
    const held = new Promise((resolve) => { open = resolve; });
    await page.route(pattern, async (route) => {
      await held;
      if (answer) await route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
      else await route.continue();
    });
    return () => { open(); };
  };

  await deck(page, id);
  await page.click('.compose-closed');
  await page.keyboard.type('first check the config');
  assert.equal(await field.inputValue(), 'first check the config');

  // Sent, and on its way: the button that had the focus is switched off. Keys typed now have no field to go to.
  let release = await gate('**/api/sessions/*/directives');
  await send.click();
  await page.waitForSelector('.compose .btn.is-primary[disabled]');
  await page.keyboard.type('then');
  await page.keyboard.press('j');
  await drawn(page);
  assert.equal(await hash(page), `#/s/${id}`, 'no shortcut fired while the button was switched off');
  release();
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === '' && document.querySelectorAll('.compose .directives li').length > 0);
  await page.unroute('**/api/sessions/*/directives');
  await page.keyboard.type('then run the tests');
  assert.deepEqual([await hash(page), await field.inputValue()], [`#/s/${id}`, 'then run the tests'], 'sent: the next directive lands in the field');

  // Refused: the text stays, and so does the keyboard.
  release = await gate('**/api/sessions/*/directives', { status: 400, body: { error: 'nope' } });
  await send.click();
  release();
  await page.waitForSelector('.compose .form-error[role="alert"]');
  await page.keyboard.type(' too');
  assert.deepEqual([await hash(page), await field.inputValue()], [`#/s/${id}`, 'then run the tests too'], 'refused: what is typed next lands in the field');
  await page.unroute('**/api/sessions/*/directives');

  // The north star's editor has the same shape while it is open.
  const editor = page.locator('.north textarea');
  await page.click('.north .north-label .linkish');
  await page.keyboard.type(' — keep it small');
  release = await gate('**/api/sessions/*/northstar', { status: 400, body: { error: 'nope' } });
  await page.click('.north .btn.is-primary');
  await page.waitForSelector('.north .btn.is-primary[disabled]');
  await page.keyboard.press('t');
  await drawn(page);
  assert.equal(await hash(page), `#/s/${id}`, 'no shortcut fired while Save was switched off');
  release();
  await page.waitForSelector('.north .form-error[role="alert"]');
  await page.keyboard.type(', then tidy');
  assert.equal(await hash(page), `#/s/${id}`);
  assert.ok((await editor.inputValue()).includes(' — keep it small, then tidy'), 'refused: what is typed next lands in the editor');
  await page.unroute('**/api/sessions/*/northstar');
  // Saved: the editor closes. Its button is gone, not switched off, and the shortcuts are the page's again.
  await page.click('.north .btn.is-primary');
  await page.waitForFunction(() => !document.querySelector('.north textarea'));
  await page.keyboard.press('t');
  await page.waitForFunction(() => location.hash === '#/timeline');
  assert.deepEqual(problems.filter((p) => !/status of 400/.test(p)), [], 'nothing went wrong but the two refusals the test made');
});

// ── U6: news of two sessions at once ─────────────────────────────────────────────────────────────

test('U6: news of another session right behind news of the open one does not cost the open deck its update', async (t) => {
  const app = await calm(t);
  const { page, problems } = await open(t, app.url);
  const [mine, other] = await shown(page);
  await deck(page, mine);
  const reads = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname === `/api/sessions/${mine}/lite`) reads.push(r.url()); });
  const batch = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview');
  app.tower.broadcast('change', { ids: [mine] });
  await sleep(100);
  app.tower.broadcast('change', { ids: [other] });
  await batch;                                            // the page has stopped waiting for more news and read the board
  await page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sessions/${mine}/lite`, { timeout: 3000 }).catch(() => {});
  await drawn(page);
  assert.equal(reads.length, 1, 'the open deck was read again, once');
  assert.deepEqual(problems, []);
});

// ── U7: j and k move through what is shown ────────────────────────────────────────────────────────

test('U7: j and k step through the strips that are shown, in their order; unfolding a bay or showing more brings its strips in', async (t) => {
  const app = await start(t, 8);
  const { page, problems } = await open(t, app.url);
  const all = await page.locator('.tally b').evaluateAll((counts) => counts.reduce((sum, el) => sum + Number(el.textContent), 0));
  let order = await shown(page);
  assert.ok(order.length < all - 4, `the idle bay is folded and a bay holds more than it shows (${order.length} of ${all})`);
  await page.evaluate(() => document.activeElement?.blur?.());

  /** Presses a key that must open this session. */
  const step = async (key, id, what) => {
    const before = await hash(page);
    await page.keyboard.press(key);
    await page.waitForFunction((h) => location.hash !== h, before);
    assert.equal(await hash(page), `#/s/${id}`, what);
    await opened(page, id);
  };
  await step('j', order[0], 'from the board, j opens the first strip');
  // At the first strip k does nothing: the j after it goes to the second.
  await page.keyboard.press('k');
  await step('j', order[1], 'k at the first strip, then j');
  for (let n = 2; n < order.length; n += 1) await step('j', order[n], `j to strip ${n + 1} of the ${order.length} shown`);
  // At the last strip shown j does nothing: the k after it goes to the one above.
  await page.keyboard.press('j');
  await step('k', order.at(-2), 'j at the last strip shown, then k');
  await step('j', order.at(-1), 'and back');

  // Showing the rest of a bay and unfolding the idle bay bring those strips into the order.
  await page.locator('.bay.st-your_turn .linkish').click();
  await page.locator('.bay.st-idle .bay-head').click();
  order = await shown(page);
  assert.equal(order.length, all, 'now every session has a strip');
  const at = order.indexOf((await hash(page)).slice('#/s/'.length));
  assert.ok(at >= 0 && at < order.length - 4, 'the session open is no longer at the end');
  await page.evaluate(() => document.activeElement?.blur?.());
  for (let n = at + 1; n < order.length; n += 1) await step('j', order[n], `j to strip ${n + 1} of ${order.length}`);
  for (let n = order.length - 2; n >= 0; n -= 1) await step('k', order[n], `k to strip ${n + 1} of ${order.length}`);
  assert.deepEqual(problems, []);
});

test('U7: a page loaded on a session\'s address brings its strip into sight in a long rack without scrolling the page; a strip that is not shown moves nothing', async (t) => {
  const app = await start(t);
  const { page: first, context } = await open(t, app.url, { viewport: { width: 1440, height: 480 } });
  const order = await shown(first);
  const base = app.url.split('#')[0];
  const sight = (page, id) => page.evaluate((sid) => {
    const band = document.querySelector('.dock')?.getBoundingClientRect().bottom ?? 0;
    const b = document.querySelector(`[data-session="${sid}"]`).getBoundingClientRect();
    return b.height > 0 && b.top >= band - 1 && b.bottom <= window.innerHeight + 1;
  }, id);
  const place = (page) => page.evaluate(() => [Math.round(window.scrollY), Math.round(document.querySelector('.rack-pane').scrollTop)]);

  const page = await context.newPage();                   // same profile: the token is already known
  await page.goto(`${base}#/s/${order.at(-1)}`);
  await page.waitForSelector(`.strip.is-selected[data-session="${order.at(-1)}"]`);
  await opened(page, order.at(-1));
  const unscrolled = await page.evaluate((sid) => document.querySelector('.rack-pane').scrollTop + document.querySelector(`[data-session="${sid}"]`).getBoundingClientRect().top, order.at(-1));
  assert.ok(unscrolled > 480, `with the rack at its top, the strip would be below the window (${unscrolled})`);
  await page.waitForFunction((sid) => {
    const b = document.querySelector(`[data-session="${sid}"]`).getBoundingClientRect();
    return b.bottom <= window.innerHeight + 1;
  }, order.at(-1), { timeout: 3000 }).catch(() => {});
  assert.equal(await sight(page, order.at(-1)), true, 'the strip of the session loaded is in sight');
  assert.equal((await place(page))[0], 0, 'and the page itself has not moved');

  // A session whose strip is folded away: its deck opens and nothing is scrolled.
  const hidden = app.index.overview().sessions.find((s) => s.status.state === 'idle').id;
  const other = await context.newPage();
  await other.goto(`${base}#/s/${hidden}`);
  await opened(other, hidden);
  assert.equal(await other.locator(`[data-session="${hidden}"]`).count(), 0, 'its strip is not shown');
  assert.deepEqual(await place(other), [0, 0]);
});

// ── U8: which shells the resume line is written for ──────────────────────────────────────────────

test('U8: next to a Windows resume line a note names the shells it is for (PowerShell 5.1 and 7); the note is not copied, and a POSIX line has none', async (t) => {
  const app = await start(t, 0);
  const now = Date.now();
  writeTree(app.index.roots[0], [finished(71, now, 'D:\\Work\\Kim Minsu\\shop-api'), finished(72, now, '/work/kim/shop api')]);
  await app.index.scan();
  const { page, problems } = await open(t, app.url, {
    prepare: (p) => p.addInitScript(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied.push(String(text)); } } });
    }),
  });
  const copy = async (id) => {
    await deck(page, id);
    await page.locator('.deck-actions .btn').last().click();
    await page.waitForSelector('.resume-row .resume-box');
    return {
      copied: await page.evaluate(() => window.__copied.at(-1)),
      code: await page.locator('.resume-row code').innerText(),
      notes: await page.locator('.resume-row .resume-for').allInnerTexts(),
      inCode: await page.locator('.resume-row code .resume-for').count(),
    };
  };
  const win = await copy(EXTRA(71));
  assert.equal(win.copied, `Set-Location -LiteralPath 'D:\\Work\\Kim Minsu\\shop-api'; claude --resume ${EXTRA(71)}`);
  assert.deepEqual([win.notes, win.inCode], [['PowerShell 5.1 · 7용'], 0], 'the note stands next to the line, not in it');
  assert.doesNotMatch(win.copied, /PowerShell/);
  // The box beside the composer of a session at rest shows the same line, and the same note.
  await page.click('.compose-closed');
  assert.deepEqual(await page.locator('.compose .resume-for').allInnerTexts(), ['PowerShell 5.1 · 7용']);

  const posix = await copy(EXTRA(72));
  assert.equal(posix.copied, `cd '/work/kim/shop api' && claude --resume ${EXTRA(72)}`);
  assert.deepEqual(posix.notes, [], 'a POSIX line has no note');

  await page.click('button.ghost:has-text("EN")');
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  assert.deepEqual((await copy(EXTRA(71))).notes, ['for PowerShell 5.1 · 7']);
  assert.deepEqual(problems, []);
});

// ── R1: the keys that scroll, after a click in the rack ──────────────────────────────────────────

test('R1: above 980px, after a click in a rack longer than its pane, Space, PageDown, the arrows and End scroll the deck, not the rack', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 480 } });
  const place = () => page.evaluate(() => [Math.round(window.scrollY), Math.round(document.querySelector('.rack-pane').scrollTop)]);
  /** Resolves once neither the document nor the rack has moved for a few frames: a scroll the keys started has ended. */
  const still = () => page.evaluate(() => new Promise((done) => {
    let last = '';
    let same = 0;
    const look = () => {
      const now = `${window.scrollY} ${document.querySelector('.rack-pane').scrollTop}`;
      same = now === last ? same + 1 : 0;
      last = now;
      if (same >= 6) done(); else requestAnimationFrame(look);
    };
    look();
  }));
  /** Presses keys with the page at its top, and returns where the document and the rack are before, and once the scroll has ended. */
  const scrollWith = async (keys) => {
    await still();
    await page.evaluate(() => window.scrollTo(0, 0));
    const before = await place();
    for (const key of keys) await page.keyboard.press(key);
    await page.waitForFunction(() => window.scrollY > 0, null, { timeout: 3000 }).catch(() => {});
    await still();
    return [before, await place()];
  };
  // (Tab with nothing in focus is the browser's: on a page just loaded it starts at the top, in the header.)
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.matches('.top .brand')), true, 'Tab on a page just loaded goes to the first control of the header');
  await page.click('.bay.st-idle .bay-head');
  const ids = await shown(page);
  assert.ok(await page.evaluate(() => document.querySelector('.rack-pane nav').getBoundingClientRect().height > 2 * window.innerHeight), 'the rack is much longer than the window');

  await page.locator(`a.strip[data-session="${ids[1]}"]`).click();
  await opened(page, ids[1]);
  for (const keys of [['Space'], ['PageDown'], ['ArrowDown', 'ArrowDown', 'ArrowDown'], ['End']]) {
    const [before, after] = await scrollWith(keys);
    assert.ok(after[0] > 0, `after a click on a strip, ${keys.join(' ')} scrolls the deck (${before} → ${after})`);
    assert.equal(after[1], before[1], `and leaves the rack where it is (${keys.join(' ')})`);
  }
  // j and k afterwards do not hand the keys to the rack.
  await page.keyboard.press('j');
  await opened(page, ids[2]);
  await page.keyboard.press('j');
  await opened(page, ids[3]);
  let [before, after] = await scrollWith(['Space']);
  assert.ok(after[0] > 0 && after[1] === before[1], `after a click on a strip and j j, Space scrolls the deck (${before} → ${after})`);
  // With nothing in focus the browser would send them to whatever was clicked last — here a strip: when the focus
  // has been dropped (as a script does), or when the control that had it went with the deck it was on.
  await page.locator(`a.strip[data-session="${ids[1]}"]`).click();
  await opened(page, ids[1]);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('j');
  await opened(page, ids[2]);
  await page.keyboard.press('j');
  await opened(page, ids[3]);
  [before, after] = await scrollWith(['Space']);
  assert.ok(after[0] > 0 && after[1] === before[1], `after a click on a strip, the focus dropped and j j, Space scrolls the deck (${before} → ${after})`);
  await page.locator(`a.strip[data-session="${ids[1]}"]`).click();
  await opened(page, ids[1]);
  await page.locator('.deck .deck-actions .btn').last().focus();   // into the deck, not with the mouse: a control on it has the focus
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('.deck')), true);
  await page.keyboard.press('j');                         // that deck goes, and its control with it
  await opened(page, ids[2]);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'the focus went with the deck');
  [before, after] = await scrollWith(['PageDown']);
  assert.ok(after[0] > 0 && after[1] === before[1], `after the focused control went with its deck, PageDown scrolls the deck (${before} → ${after})`);
  // Nor does a click on a bay's head.
  await page.click('.bay.st-idle .bay-head');
  [before, after] = await scrollWith(['PageDown']);
  assert.ok(after[0] > 0 && after[1] === before[1], `after a click on a bay's head, PageDown scrolls the deck (${before} → ${after})`);
  assert.deepEqual(problems, []);
});
