// End-to-end, round 8: the page's keyboard after a control was switched off under the focus, and after a
// click — a busy button stands the shortcuts down only while its own request is out, and a click leaves
// the focus where the browser puts it while the keys that scroll still scroll the deck. Each test gets its
// own tower.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const MIN = 60_000;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

/** A finished session whose report waits to be read. */
const finished = (n, now) => new FakeSession({ id: EXTRA(n), cwd: `/work/zz-fleet-${n}`, start: 0, branch: `b${n}` }).prompt(`task ${n}`).end(`done ${n}`).endAt(now - n * MIN);

/** A demo tower and `extra` more sessions whose report waits to be read (61, 62, …). */
async function start(t, extra = 5) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const now = Date.now();
  writeTree(app.index.roots[0], Array.from({ length: extra }, (_, i) => finished(61 + i, now)));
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
const hash = (page) => page.evaluate(() => location.hash);
const focusIsOnNothing = (page) => page.waitForFunction(() => document.activeElement === document.body);

/** Resolves once the deck on screen is this session's, with its strip marked in the rack where it has one. */
async function opened(page, id) {
  await page.waitForFunction((sid) => {
    const title = document.querySelector('.deck h1');
    const strip = document.querySelector(`.strip[data-session="${sid}"]`);
    return location.hash === `#/s/${sid}` && !!title && (!strip || (strip.classList.contains('is-selected') && title.textContent === strip.querySelector('.strip-intent').textContent));
  }, id);
  await drawn(page);
}

async function deck(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await opened(page, id);
}

/** The sessions whose strip the rack shows, in the order it shows them. */
const shown = (page) => page.locator('.rack-pane a.strip').evaluateAll((strips) => strips.map((el) => el.dataset.session));

/** Holds every request to this address until the test lets it through; the tower may be gone by then. */
async function hold(page, pattern) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(pattern, async (route) => { await held; await route.continue().catch(() => route.abort('connectionrefused')); });
  return () => release();
}

const allow = '.approval .btn.is-primary';
const ready = (page) => page.waitForFunction((sel) => { const b = document.querySelector(sel); return !!b && !b.disabled && !b.getAttribute('aria-disabled'); }, allow);
const offline = (page) => page.waitForSelector('.banner.is-offline', { timeout: 10_000 });

// ── V1: a switched-off control stands the shortcuts down only while its own request is out ───────────

test('V1: a control switched off because the tower stopped answering does not stand the shortcuts down — Allow clicked as it stops, Allow focused', async (t) => {
  for (const how of ['clicked as the tower stops', 'focused when the tower stops']) {
    const app = await start(t);
    const { page } = await open(t, app.url);
    const first = (await shown(page))[0];
    await ready(page);
    if (how === 'clicked as the tower stops') {
      // The decision is on its way when the tower stops: it fails, and the page goes offline.
      const release = await hold(page, '**/api/approvals/**');
      await page.click(allow);
      await page.waitForSelector(`${allow}[disabled]`);
      await app.stop();
      release();
      await page.waitForSelector('.approval .form-error[role="alert"]', { timeout: 10_000 });
    } else {
      await page.focus(allow);
      await app.stop();
    }
    await offline(page);
    await focusIsOnNothing(page);
    assert.equal(await page.locator(allow).isDisabled(), true, `${how}: Allow is off while the tower does not answer`);
    await page.keyboard.press('j');
    await page.waitForFunction((id) => location.hash === `#/s/${id}`, first);
    await page.keyboard.press('t');
    await page.waitForFunction(() => location.hash === '#/timeline');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => location.hash === '#/');
    await page.keyboard.press('/');
    await page.waitForFunction(() => document.activeElement?.matches('.top .search'));
    assert.equal(await hash(page), '#/', `${how}: j, t, Escape and / are the page's`);
  }
});

test('V1: the same after "Seen" was clicked as the tower stopped, and with Send focused when it stops', async (t) => {
  for (const how of ['Seen clicked', 'Send focused']) {
    const app = await start(t);
    const { page } = await open(t, app.url);
    const order = await shown(page);
    const id = EXTRA(61);
    await deck(page, id);
    if (how === 'Seen clicked') {
      const release = await hold(page, '**/seen');
      await page.click('.deck-actions .btn >> nth=0');
      await app.stop();
      release();
    } else {
      await page.click('.compose-closed');
      await page.keyboard.type('first check the config');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.matches('.compose .btn.is-primary')), true, 'Send has the focus');
      await app.stop();
    }
    await offline(page);
    await focusIsOnNothing(page);
    const next = order[order.indexOf(id) + 1];
    await page.keyboard.press('j');
    await page.waitForFunction((h) => location.hash !== h, `#/s/${id}`, { timeout: 3000 }).catch(() => {});
    assert.equal(await hash(page), `#/s/${next}`, `${how}: j opens the next strip's session`);
  }
});

test('V1: Allow clicked with the tower answering stands the shortcuts down while the decision is out, and its answer ends that', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  const first = (await shown(page))[0];
  await ready(page);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/approvals/**', async (route) => { await held; await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"nope"}' }); });
  await page.click(allow);
  await page.waitForSelector(`${allow}[disabled]`);
  await focusIsOnNothing(page);
  await page.keyboard.press('t');
  await page.keyboard.press('j');
  await drawn(page);
  assert.equal(await hash(page), '#/', 'no shortcut while the decision is out');
  release();
  await page.waitForSelector('.approval .form-error[role="alert"]');
  assert.equal(await page.locator(allow).isDisabled(), false, 'refused: Allow is on again');
  await page.keyboard.press('j');
  await page.waitForFunction((id) => location.hash === `#/s/${id}`, first);
  assert.deepEqual(problems.filter((p) => !/status of 400/.test(p)), [], 'nothing went wrong but the refusal the test made');
});

// ── V2: a click leaves the focus where the browser puts it ─────────────────────────────────────────

test('V2: after a click on plain text in a deck, Tab goes to the next control after it and the page stays where it is', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 500 } });
  for (const id of (await shown(page)).slice(0, 3)) {
    await deck(page, id);
    await page.locator('.tabs .tab').nth(3).click();                   // the commands: a table of plain text
    await page.waitForSelector('.tabpanel table');
    const at = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.tabpanel tbody tr')].at(-1);
      row.scrollIntoView({ block: 'center' });
      const box = row.querySelector('td').getBoundingClientRect();
      return { x: box.left + 3, y: box.top + box.height / 2 };
    });
    await drawn(page);
    await page.mouse.click(at.x, at.y);
    const y = await page.evaluate(() => Math.round(window.scrollY));
    assert.ok(y > 0, 'the page is scrolled down to the row');
    await page.keyboard.press('Tab');
    await drawn(page);
    const to = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.tabpanel tbody tr')].at(-1);
      return { raw: document.activeElement === row.querySelector('button'), y: Math.round(window.scrollY) };
    });
    assert.deepEqual(to, { raw: true, y }, `${id.slice(0, 8)}: Tab goes to that row's Raw, and the page does not jump`);
  }
  assert.deepEqual(problems, []);
});

test('V2: Shift+Tab with nothing in focus goes to the last control of the page, and the rack does not move', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  await page.keyboard.press('Shift+Tab');
  await drawn(page);
  const got = await page.evaluate(() => {
    const stops = [...document.querySelectorAll('a[href], button:not([disabled]), input, textarea, select, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.getClientRects().length > 0);
    return { last: document.activeElement === stops.at(-1), inRack: !!document.activeElement.closest('.rack-pane'), rack: document.querySelector('.rack-pane').scrollTop };
  });
  assert.deepEqual(got, { last: true, inRack: false, rack: 0 });
  assert.deepEqual(problems, []);
});

test('V2: after a click on a bay\'s head or on "more", Space presses it again; after a click on a strip, Tab goes to the next strip', async (t) => {
  const app = await start(t, 8);
  const { page, problems } = await open(t, app.url);
  const head = page.locator('.bay.st-idle .bay-head');
  await head.click();
  assert.equal(await head.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.querySelector('.bay.st-idle .bay-head').getAttribute('aria-expanded') === 'false');
  const more = page.locator('.bay.st-your_turn .linkish');
  const folded = await more.textContent();
  await more.click();
  assert.notEqual(await more.textContent(), folded);
  await page.keyboard.press('Space');
  await page.waitForFunction((text) => document.querySelector('.bay.st-your_turn .linkish').textContent === text, folded);

  const order = await shown(page);
  for (const n of [0, 3]) {
    await page.locator(`a.strip[data-session="${order[n]}"]`).click();
    await opened(page, order[n]);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset?.session), order[n + 1], `a click on strip ${n + 1}, then Tab: strip ${n + 2}`);
  }
  assert.deepEqual(problems, []);
});

test('V2: above 980px, after a mouse click in the rack, every key that scrolls scrolls the deck, up and down, and Space on a strip too', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 480 } });
  const place = () => page.evaluate(() => [Math.round(window.scrollY), Math.round(document.querySelector('.rack-pane').scrollTop)]);
  /** Resolves once neither the document nor the rack has moved for a few frames. */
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
  await page.click('.bay.st-idle .bay-head');
  const ids = await shown(page);
  const clicks = [
    ['a strip', async () => { await page.locator(`a.strip[data-session="${ids[1]}"]`).click(); await opened(page, ids[1]); }],
    ['the rack beside the strips', () => page.locator('.rack-pane .bay.st-working .bay-head').click()],
  ];
  for (const [what, click] of clicks) {
    for (const [key, down] of [['Space', true], ['PageDown', true], ['ArrowDown', true], ['End', true], ['PageUp', false], ['ArrowUp', false], ['Home', false]]) {
      await click();
      await still();
      // The rack halfway, so that it could move either way; the document at the end its key moves away from.
      await page.evaluate((top) => {
        const rack = document.querySelector('.rack-pane');
        rack.scrollTop = (rack.scrollHeight - rack.clientHeight) / 2;
        window.scrollTo(0, top ? 0 : document.documentElement.scrollHeight);
      }, down);
      await still();
      const before = await place();
      await page.keyboard.press(key);
      await page.waitForFunction((b) => Math.round(window.scrollY) !== b, before[0], { timeout: 3000 }).catch(() => {});
      await still();
      const after = await place();
      assert.ok(down ? after[0] > before[0] : after[0] < before[0], `after a click on ${what}, ${key} scrolls the deck (${before} → ${after})`);
      assert.equal(after[1], before[1], `and leaves the rack where it is (${what}, ${key})`);
    }
  }
  assert.deepEqual(problems, []);
});
