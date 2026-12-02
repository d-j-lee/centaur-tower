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

// ── round 8b ─────────────────────────────────────────────────────────────────────────────────────

/** Resolves once neither the document nor the rack has moved for a few frames: a scroll that was started has ended. */
const settled = (page) => page.evaluate(() => new Promise((done) => {
  let last = '';
  let same = 0;
  const look = () => {
    const now = `${window.scrollY} ${document.querySelector('.rack-pane')?.scrollTop}`;
    same = now === last ? same + 1 : 0;
    last = now;
    if (same >= 6) done(); else requestAnimationFrame(look);
  };
  look();
}));
const place = (page) => page.evaluate(() => [Math.round(window.scrollY), Math.round(document.querySelector('.rack-pane').scrollTop)]);

// ── W1: a press that lands on no content moves no focus, and changes nothing about the keys ───────

test('W1: after a click on a strip, a press on the window\'s scroll bar or on no content at all leaves the keys that scroll with the deck', async (t) => {
  const app = await start(t);
  // The window's scroll bar shown, as on a desktop: Playwright's Chromium hides it unless told not to.
  const barred = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => barred.close());
  const context = await barred.newContext({ viewport: { width: 1440, height: 480 }, locale: 'ko-KR' });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(app.url);
  await page.waitForSelector('.strip');
  await page.click('.bay.st-idle .bay-head');
  const ids = await shown(page);
  // A press on the window's scroll bar goes down on the root element, like the one sent to it by script below.
  // Where the scroll bar takes no room (an overlay scroll bar) there is none to drag: the presses sent by script remain.
  const bar = await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth);
  if (!(bar > 0)) t.diagnostic(`no room taken by the window's scroll bar (${bar}px): its drag is not tried here`);
  await page.evaluate(() => {
    window.__downs = [];
    document.addEventListener('mousedown', (e) => { window.__downs.push(e.target === document ? 'document' : e.target.tagName); }, true);
  });
  const presses = [
    ...(bar > 0 ? [['a drag on the window\'s scroll bar', 'HTML', async () => {
      const x = 1440 - Math.ceil(bar / 2);
      await page.mouse.move(x, 40);
      await page.mouse.down();
      await page.mouse.move(x, 70, { steps: 4 });
      await page.mouse.up();
    }]] : []),
    ['a press sent to the root element', 'HTML', () => page.evaluate(() => { document.documentElement.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); })],
    ['a press sent to the document itself', 'document', () => page.evaluate(() => { document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); })],
  ];
  for (const [what, on, press] of presses) {
    for (const key of ['PageDown', 'Space', 'ArrowDown', 'End']) {
      await page.locator(`a.strip[data-session="${ids[1]}"]`).click();
      await opened(page, ids[1]);
      await press();
      await settled(page);
      assert.equal(await page.evaluate(() => window.__downs.at(-1)), on, `${what} goes down on ${on}`);
      assert.equal(await page.evaluate(() => document.activeElement.dataset?.session), ids[1], `${what} leaves the focus on the strip`);
      // The rack halfway, so that it could move; the document at its top.
      await page.evaluate(() => {
        const rack = document.querySelector('.rack-pane');
        rack.scrollTop = Math.round((rack.scrollHeight - rack.clientHeight) / 2);
        window.scrollTo(0, 0);
      });
      await settled(page);
      const before = await place(page);
      await page.keyboard.press(key);
      await page.waitForFunction((b) => Math.round(window.scrollY) !== b, before[0], { timeout: 3000 }).catch(() => {});
      await settled(page);
      const after = await place(page);
      assert.ok(after[0] > before[0], `after a click on a strip and ${what}, ${key} scrolls the deck (${before} → ${after})`);
      assert.equal(after[1], before[1], `and leaves the rack where it is (${what}, ${key})`);
    }
  }
  assert.deepEqual(problems, []);
  await context.close();
});

// ── W2: j and k take the focus on a strip along to the strip of the session they open ─────────────

test('W2: j and k move the focus from a strip to the strip of the session they open, so Enter stays on it; focus elsewhere stays where it is', async (t) => {
  const app = await start(t, 8);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 480 } });
  await page.click('.bay.st-idle .bay-head');
  const ids = await shown(page);
  const focus = () => page.evaluate(() => {
    const el = document.activeElement;
    return { on: el.dataset?.session ?? el.tagName, ring: el.matches(':focus-visible'), y: Math.round(window.scrollY) };
  });
  await page.locator(`a.strip[data-session="${ids[1]}"]`).click();
  await opened(page, ids[1]);
  for (const [key, n] of [['j', 2], ['j', 3], ['k', 2], ['j', 3]]) {
    await page.keyboard.press(key);
    await opened(page, ids[n]);
    assert.deepEqual(await focus(), { on: ids[n], ring: true, y: 0 }, `${key}: the focus and its ring are on the strip of the session now open, and the page has not moved`);
  }
  await page.keyboard.press('Enter');
  await drawn(page);
  assert.equal(await hash(page), `#/s/${ids[3]}`, 'Enter reopens the session that is open: nothing changes');
  assert.equal((await focus()).on, ids[3]);
  // At the first strip k opens nothing, and the focus stays where it is.
  await page.locator(`a.strip[data-session="${ids[0]}"]`).click();
  await opened(page, ids[0]);
  await page.keyboard.press('k');
  await drawn(page);
  assert.deepEqual([await hash(page), (await focus()).on], [`#/s/${ids[0]}`, ids[0]]);
  // With the focus anywhere but on a strip, j and k leave it there.
  await page.focus('.top .brand');
  await page.keyboard.press('j');
  await opened(page, ids[1]);
  assert.equal(await page.evaluate(() => document.activeElement.matches('.top .brand')), true, 'j with the focus on the header leaves it there');
  assert.deepEqual(problems, []);
});

// ── W3: an address set before the app listens for routes ────────────────────────────────────────

test('W3: an address set after the page\'s first draw and before it listens for routes still opens its deck', async (t) => {
  const app = await start(t);
  const id = EXTRA(62);
  for (let n = 0; n < 3; n += 1) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
    t.after(() => context.close());
    context.setDefaultTimeout(8000);
    const page = await context.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    // The address changes in the first animation frame, ahead of whatever the page itself asked that frame for:
    // after the first draw, before the effects that follow it.
    await page.addInitScript((h) => {
      const frame = window.requestAnimationFrame.bind(window);
      let first = true;
      window.requestAnimationFrame = (cb) => frame((ts) => { if (first) { first = false; location.hash = h; } cb(ts); });
    }, `#/s/${id}`);
    await page.goto(app.url);
    await page.waitForFunction((h) => location.hash === h, `#/s/${id}`);
    await page.waitForSelector('.strip');
    await opened(page, id);
    assert.deepEqual(problems, [], `try ${n + 1}`);
  }
});

// ── W4: the stand-down follows the write a human started, from the moment it starts ───────────────

/** Holds every request to this address until the test lets it through, then answers it with `answer` or lets it go on. */
async function gate(page, pattern, answer = null) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(pattern, async (route) => {
    await held;
    if (answer) await route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
    else await route.continue().catch(() => route.abort('connectionrefused'));
  });
  return () => release();
}

/**
 * The next click in the page is followed, in the same task, by a keydown of each key on whatever has the focus
 * then; `afterKeys` resolves to the address right after them.
 */
const keysWithClick = (page, keys) => page.evaluate((list) => {
  window.addEventListener('click', () => {
    for (const key of list) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    window.__afterKeys = location.hash;
  }, { once: true });
}, keys);
const afterKeys = (page) => page.evaluate(() => window.__afterKeys);

test('W4: a key pressed in the same task as the click that starts a write reaches no shortcut — Send, Seen, Allow — and the answer ends that', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  const id = EXTRA(61);

  // Send: keys in the same task as the click, then a real key at once.
  await deck(page, id);
  await page.click('.compose-closed');
  await page.keyboard.type('first check the config');
  let release = await gate(page, '**/api/sessions/*/directives');
  await keysWithClick(page, ['t', 'j', 'Escape']);
  await page.click('.compose .btn.is-primary');
  await page.keyboard.press('t');
  await drawn(page);
  assert.equal(await afterKeys(page), `#/s/${id}`, 'Send: no shortcut fired by a key in the same task as the click');
  assert.equal(await hash(page), `#/s/${id}`, 'Send: nor by a key pressed at once');
  release();
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === '' && document.activeElement === document.querySelector('.compose textarea'));
  await page.unroute('**/api/sessions/*/directives');
  await page.keyboard.type('then');
  assert.equal(await page.locator('.compose textarea').inputValue(), 'then', 'sent: the keyboard is the field\'s again');

  // Seen is not switched off while it asks: the focus stays on it.
  const seen = '.deck-actions .btn >> nth=0';
  assert.equal(await page.locator(seen).textContent(), '확인함으로 표시');
  release = await gate(page, '**/seen');
  await keysWithClick(page, ['t', 'j']);
  await page.click(seen);
  await page.keyboard.press('k');
  await drawn(page);
  assert.equal(await afterKeys(page), `#/s/${id}`, 'Seen: no shortcut fired by a key in the same task as the click');
  assert.equal(await hash(page), `#/s/${id}`, 'Seen: nor by a key pressed while it is out');
  // A key that is not a shortcut still does what it does: Tab moves the focus on, and Shift+Tab back to Seen.
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement === [...document.querySelectorAll('.deck-actions .btn')].at(-1)), true, 'Tab is not held back');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('t');
  await drawn(page);
  assert.equal(await hash(page), `#/s/${id}`, 'back on Seen while it is still out: no shortcut');
  release();
  await page.waitForFunction(() => ![...document.querySelectorAll('.deck-actions .btn')].some((b) => b.textContent === '확인함으로 표시'));
  await page.unroute('**/seen');
  await page.keyboard.press('t');
  await page.waitForFunction(() => location.hash === '#/timeline');

  // Allow, refused.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => location.hash === '#/');
  const first = (await shown(page))[0];
  await ready(page);
  release = await gate(page, '**/api/approvals/**', { status: 400, body: { error: 'nope' } });
  await keysWithClick(page, ['t', 'j']);
  await page.click(allow);
  await page.keyboard.press('j');
  await drawn(page);
  assert.equal(await afterKeys(page), '#/', 'Allow: no shortcut fired by a key in the same task as the click');
  assert.equal(await hash(page), '#/', 'Allow: nor by a key pressed at once');
  release();
  await page.waitForSelector('.approval .form-error[role="alert"]');
  await page.keyboard.press('j');
  await page.waitForFunction((sid) => location.hash === `#/s/${sid}`, first);
  assert.deepEqual(problems.filter((p) => !/status of 400/.test(p)), [], 'nothing went wrong but the refusal the test made');
});

test('W4: a write still out holds the shortcuts back after the tower stops, until it fails — Allow, Send', async (t) => {
  for (const control of ['Allow', 'Send']) {
    const app = await start(t);
    const { page } = await open(t, app.url);
    const first = (await shown(page))[0];
    let release;
    if (control === 'Allow') {
      await ready(page);
      release = await gate(page, '**/api/approvals/**');
      await page.click(allow);
      await page.waitForSelector(`${allow}[disabled]`);
    } else {
      await deck(page, EXTRA(61));
      await page.click('.compose-closed');
      await page.keyboard.type('first check the config');
      release = await gate(page, '**/api/sessions/*/directives');
      await page.click('.compose .btn.is-primary');
      await page.waitForSelector('.compose .btn.is-primary[disabled]');
    }
    const at = await hash(page);
    await app.stop();
    await offline(page);
    await focusIsOnNothing(page);
    for (const key of ['t', 'j', 'k', 'Escape']) {
      await page.keyboard.press(key);
      await drawn(page);
      assert.equal(await hash(page), at, `${control}: offline, with its request still out, ${key} fires no shortcut`);
    }
    release();
    if (control === 'Allow') {
      await page.waitForSelector('.approval .form-error[role="alert"]', { timeout: 10_000 });
      await focusIsOnNothing(page);
      await page.keyboard.press('j');
      await page.waitForFunction((sid) => location.hash === `#/s/${sid}`, first);
    } else {
      // Failed: the text is still there, and so is the keyboard.
      await page.waitForSelector('.compose .form-error[role="alert"]', { timeout: 10_000 });
      await page.waitForFunction(() => document.activeElement === document.querySelector('.compose textarea'));
      await page.keyboard.type(' twice');
      assert.equal(await page.locator('.compose textarea').inputValue(), 'first check the config twice');
      await page.evaluate(() => document.activeElement.blur());
    }
    await page.keyboard.press('t');
    await page.waitForFunction(() => location.hash === '#/timeline');
  }
});
