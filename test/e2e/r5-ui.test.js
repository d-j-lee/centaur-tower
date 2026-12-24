// End-to-end, round 5: the approval band must not turn a click or a key aimed elsewhere into a
// decision, must leave alone what the human did to it, and the seams with what the tower now sends.
// Each test gets its own tower. Where a test is about the first moment of a card, the test holds the
// page's clock and moves it itself: a press lands exactly as long after the card was drawn as the
// test says, on a slow machine as on a fast one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree, statusLineInput } from '../../src/demo/fabricate.js';
import { writeIntake } from '../../src/store/intake.js';
import { intakeOf } from '../../src/core/intake.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

const MIN = 60_000;
/** The id of the n-th demo session (see src/demo/scenarios.js). */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;
const FORCE_PUSH = { sessionId: DEMO(4), command: 'git push --force origin main', rule: 'force-push', cwd: '/work/infra' };
const WIPE = { sessionId: DEMO(3), command: 'rm -rf dist', rule: 'recursive-delete', cwd: '/work/data-pipeline' };
const PUBLISH = { sessionId: DEMO(2), command: 'npm publish', rule: 'publish', cwd: '/work/web-console' };

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** A demo tower that stops when the test ends. `calm`: nothing is waiting at the gate when it starts. */
async function start(t, { calm = false, ...opts } = {}) {
  const app = await runTower({ demo: true, port: 0, quiet: true, ...opts });
  t.after(() => app.stop());
  if (calm) for (const a of app.desk.pendingApprovals()) app.desk.withdrawApproval(a.id, 'test');
  return app;
}

/**
 * Records, in the page's own clock, when each approval card came on screen or left it, what was
 * under every press when it began, and every decision the page sent to the tower.
 */
const watchBand = (page) => page.addInitScript(() => {
  const seen = { on: {}, off: {}, presses: [], sent: [] };
  window.__band = seen;
  const look = () => {
    const now = performance.now();
    const here = new Set([...document.querySelectorAll('.approval[data-approval]')].map((el) => el.dataset.approval));
    for (const id of here) if (!(id in seen.on) || id in seen.off) { seen.on[id] = now; delete seen.off[id]; }
    for (const id of Object.keys(seen.on)) if (!here.has(id) && !(id in seen.off)) seen.off[id] = now;
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true });
  const press = (e) => {
    const el = e.type === 'keydown' ? document.activeElement : document.elementFromPoint(e.clientX, e.clientY);
    const control = el?.closest?.('button, a, input') ?? null;
    seen.presses.push({ at: performance.now(), key: e.key ?? null, card: el?.closest?.('.approval')?.dataset.approval ?? null, control: control ? String(control.className) : '', unready: control?.getAttribute('aria-disabled') === 'true', disabled: control?.disabled === true });
  };
  document.addEventListener('pointerdown', press, true);
  document.addEventListener('keydown', press, true);
  const send = window.fetch;
  window.fetch = (...args) => { if (args[1]?.method === 'POST' && String(args[0]).startsWith('api/approvals/')) seen.sent.push(String(args[0])); return send(...args); };
});

/** Opens a page in a fresh browser profile and collects anything that went wrong on it. */
async function open(t, url, { prepare, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await watchBand(page);
  if (prepare) await prepare(page);
  await page.goto(url);
  return { page, context, problems: seen.problems, seen };
}

/** Puts more sessions on the board of a running demo tower. */
async function add(app, sessions) {
  writeTree(app.index.roots[0], sessions);
  await app.index.scan();
}

/** Goes to a session's deck by address, the way a bookmarked link would. */
async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => location.hash.includes(sid) && !!document.querySelector('.deck h1'), id);
}

/**
 * Waits for what arrives on its own time and can move the board without any request arriving: the
 * web font (it swaps in when loaded and changes the width of every Latin word) and the live link
 * (its label is in the header, which wraps at narrow widths). A position measured before them is
 * not the page's resting place: on a slow Windows runner, the board once sat 24px higher there.
 */
async function settled(page) {
  await page.waitForFunction(() => document.fonts.status === 'loaded' && ['실시간', 'Live'].includes(document.querySelector('.live')?.textContent.trim()));
}

/**
 * Where the board sits, together with everything above it that could move it: the header, the
 * banners, the dock and the page's own scroll. Compared whole, so a failure names the part that moved.
 */
const placeOf = (page) => page.evaluate(() => {
  const box = (sel) => document.querySelector(sel)?.getBoundingClientRect();
  return {
    header: Math.round(box('.top').height), banners: document.querySelectorAll('.shell > .banner').length, scroll: Math.round(scrollY),
    dock: Math.round(box('.dock').height), strip: Math.round(box('.strip').top), deck: Math.round(box('.deck-pane').top),
  };
});

const english = async (page) => {
  await page.click('button.ghost:has-text("EN")');
  await page.waitForFunction(() => document.documentElement.lang === 'en' && !!document.querySelector('.tally')?.innerText.includes('Needs you'));
};

/** Files an approval request the way the hook endpoint does, and tells open pages. */
function ask(app, request) {
  const a = app.desk.requestApproval({ tool: 'Bash', segment: request.command, why: '', cwd: null, ...request });
  app.tower.broadcast('approval', { id: a.id, sessionId: a.sessionId });
  app.tower.broadcast('change', { ids: [a.sessionId] });
  return a;
}
/** The hook gave up waiting (or the request was decided in another tab), and open pages hear of it. */
function withdraw(app, a) {
  app.desk.withdrawApproval(a.id, 'test');
  app.tower.broadcast('change', { ids: [a.sessionId] });
}

/** Waits (generously) until something is true on the tower's side. */
async function until(what, check, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail(`timed out waiting until ${what}`);
}

/** Resolves once the card of this request has been on screen for `ms`, by the page's clock. */
const onFor = (page, id, ms) => page.waitForFunction(([i, m]) => { const b = window.__band; return i in b.on && !(i in b.off) && performance.now() - b.on[i] >= m; }, [id, ms], { timeout: 15_000 });
const lastPress = (page) => page.evaluate(() => window.__band.presses.at(-1));
/** The decisions the page has sent to the tower so far: a press that must decide nothing adds none. */
const sent = (page) => page.evaluate(() => window.__band.sent);
const centre = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const control = (page, a, which) => page.locator(`.approval[data-approval="${a.id}"] .btn.is-${which}`);
/** Waits until the decision controls of a card can be pressed. */
const ready = (page, a) => page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary:not([disabled]):not([aria-disabled="true"])`).waitFor();
const boxOf = async (locator) => { const b = await locator.boundingBox(); return [b.x, b.y, b.width, b.height].map(Math.round); };
/** Makes the page say it is in the background or in front, as a tab does, and returns when by the page's clock. */
const setShown = (page, shown) => page.evaluate((state) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
  return performance.now();
}, shown ? 'visible' : 'hidden');

// ── the page's clock in the test's hands ─────────────────────────────────────────────────────────
// Allow and Deny go by the page's clock: performance.now() and a timer (web/js/approvals.js). Playwright
// can replace both in the page. The tests of a card's first moment have it do so and hold the clock:
// time passes there only when the test says so, and by as much as it says.

/** For open()'s `prepare`: the page gets a clock that can be held. Until it is held it runs as any clock does. */
const withClock = (page) => page.clock.install();
/** Stops the page's clock, a little ahead of where it was. From here on it moves only when the test moves it. */
const holdClock = async (page) => page.clock.pauseAt(await page.evaluate(() => Date.now()) + 10_000);
/**
 * Lets the page's time pass, `step` ms at a time, until `check` gives something there, and returns that.
 * (News from the tower reaches the screen through the page's timers: with the clock held, nothing new would be drawn.)
 */
async function passUntil(page, what, check, arg, step = 50) {
  const end = Date.now() + 15_000;
  for (;;) {
    const got = await page.evaluate(check, arg);
    if (got !== null) return got;
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
    await page.clock.runFor(step);
    await new Promise((r) => setTimeout(r, 10));
  }
}
/** Lets time pass until the card of this request is on screen, and returns when it was drawn, by the page's clock. */
const cardDrawn = (page, id) => passUntil(page, 'the card is on screen', (i) => { const b = window.__band; return i in b.on && !(i in b.off) ? b.on[i] : null; }, id);
/**
 * Lets time pass, a millisecond at a time, until the whole command is on the card of this request (its line saying the
 * command is still being fetched is gone), and returns when, by the page's clock. A card comes on screen with the head
 * of the command and asks the tower for the whole; the answer comes in the test's time, not the page's, and until it
 * has come the card is that line taller and its Allow lower.
 */
const wholeOnCard = (page, id) => passUntil(page, 'the whole command is on the card', (i) => {
  const card = document.querySelector(`.approval[data-approval="${i}"]`);
  return card && !card.querySelector('.approval-wait') ? performance.now() : null;
}, id, 1);
/** Lets time pass until the card of this request is gone, and returns when it went. */
const cardGone = (page, id) => passUntil(page, 'the card is gone', (i) => window.__band.off[i] ?? null, id);
/** Moves the page's clock to exactly `ms` after `mark`, a time on that clock. */
const clockTo = async (page, mark, ms) => page.clock.runFor(mark + ms - await page.evaluate(() => performance.now()));

// ── H1: a decision control never acts on a click or a key the human aimed at something else ─────

test('H1a: a request that lands under a resting pointer is not allowed by the click that was already on its way', async (t) => {
  const app = await start(t, { calm: true });
  // Below 1200 px the band shows the full card, whose Allow lands over the rack (band.test.js: the compact row).
  const { page, seen } = await open(t, app.url, { viewport: { width: 1100, height: 800 }, prepare: withClock });
  await waitOrTell(page, '.strip', seen);
  // Where Allow will be once a card is there with its whole command: a throwaway request shows it, once its Allow is
  // ready (the whole command on the card and the card still for a moment), so that nothing on the card moves any more.
  const probe = ask(app, FORCE_PUSH);
  await ready(page, probe);
  const at = centre(await control(page, probe, 'primary').boundingBox());
  withdraw(app, probe);
  await page.waitForFunction(() => !document.querySelector('.dock'));
  await page.mouse.move(at.x, at.y);
  assert.match(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('a, button')?.className ?? '', [at.x, at.y]), /\bstrip\b/, 'with nothing waiting, the pointer rests on a strip');
  const hash = await page.evaluate(() => location.hash);

  // The request arrives; 200 ms after its card is on screen the human clicks where the strip was. Before that its whole
  // command has come (whenever the tower answers, the page's clock moves by no more than a millisecond meanwhile): the
  // card is the probe's, and Allow is under the pointer.
  await holdClock(page);
  const a = ask(app, FORCE_PUSH);
  const shown = await cardDrawn(page, a.id);
  const whole = await wholeOnCard(page, a.id);
  assert.ok(whole - shown < 200, `the whole command was on the card before the click (${whole - shown} ms after the card)`);
  await clockTo(page, shown, 200);
  await page.mouse.down();
  await page.mouse.up();
  const press = await lastPress(page);
  assert.equal(press.at - shown, 200, 'the click came 200 ms after the card, by the clock the card goes by');
  assert.deepEqual([press.card, /is-primary/.test(press.control)], [a.id, true], 'the click landed on Allow');
  assert.deepEqual([press.unready, press.disabled], [true, false], 'which showed itself as not ready yet, without being switched off');
  await clockTo(page, shown, 1500);
  assert.deepEqual([await sent(page), app.desk.getApproval(a.id).decision], [[], null], 'a click 200 ms after the card appeared decides nothing');
  assert.equal(await page.evaluate(() => location.hash), hash, 'and goes nowhere');
  assert.equal(await control(page, a, 'primary').getAttribute('aria-disabled'), null, 'after the moment has passed the control is ready');

  // The same click, 1.5 s after the card appeared, is a decision.
  await page.mouse.down();
  await page.mouse.up();
  await until('the request is allowed', () => app.desk.getApproval(a.id).decision === 'allow');
});

test('H1a: a card that moves under the pointer because the band re-flowed holds its controls for the same moment', async (t) => {
  const app = await start(t, { calm: true });
  const first = ask(app, FORCE_PUSH);
  const second = ask(app, { ...FORCE_PUSH, sessionId: DEMO(2), cwd: '/work/web' });
  // Two full cards, one above the other (below 1200 px); the next test has the compact rows at 1280.
  const { page } = await open(t, app.url, { viewport: { width: 1100, height: 800 }, prepare: withClock });
  await ready(page, first);
  await ready(page, second);
  const at = centre(await control(page, first, 'primary').boundingBox());
  await page.mouse.move(at.x, at.y);

  // The first request stops waiting (its hook timed out): the second card takes its place.
  await holdClock(page);
  withdraw(app, first);
  const moved = await cardGone(page, first.id);
  await clockTo(page, moved, 200);
  await page.mouse.down();
  await page.mouse.up();
  const click = await lastPress(page);
  await page.mouse.down();                                     // a second press begins now and is let go only later…
  const press = await lastPress(page);
  assert.deepEqual([click.at - moved, press.at - moved], [200, 200], 'both presses began 200 ms after the move');
  assert.deepEqual([click.card, /is-primary/.test(click.control)], [second.id, true], 'the other request\'s Allow is now where the pointer rests');
  assert.deepEqual([click.unready, press.unready], [true, true], 'and shows that it is not ready');
  await clockTo(page, moved, 1500);
  await page.mouse.up();                                       // …which does not make it a press on a control that was ready
  assert.deepEqual([await sent(page), app.desk.getApproval(second.id).decision], [[], null], 'neither the click right after the move nor the press that began then decides anything');
  await ready(page, second);
  await page.mouse.down();
  await page.mouse.up();
  await until('the second request is allowed', () => app.desk.getApproval(second.id).decision === 'allow');
});

test('H1a: from 1200 px, two one-line requests are two compact rows; when the first goes the second becomes the band\'s one row, and its Allow holds there for the same moment', async (t) => {
  const app = await start(t, { calm: true });
  const OTHER = { ...FORCE_PUSH, sessionId: DEMO(2), cwd: '/work/web' };
  const { page, seen } = await open(t, app.url, { viewport: { width: 1280, height: 800 }, prepare: withClock });
  await waitOrTell(page, '.strip', seen);
  // Where the one row's Allow is: the same request alone shows it.
  const probe = ask(app, OTHER);
  await ready(page, probe);
  assert.equal(await page.locator('.dock.is-row .approval.is-compact').count(), 1, 'one one-line request is the band\'s one row');
  const at = centre(await control(page, probe, 'primary').boundingBox());
  withdraw(app, probe);
  await page.waitForFunction(() => !document.querySelector('.dock'));

  const first = ask(app, FORCE_PUSH);
  const second = ask(app, OTHER);
  await ready(page, first);
  await ready(page, second);
  assert.deepEqual([await page.locator('.dock.is-row').count(), await page.locator('.approval.is-compact').count()], [0, 2], 'two compact rows, one above the other');
  const was = centre(await control(page, second, 'primary').boundingBox());
  assert.ok(Math.abs(was.y - at.y) >= 20, `the second row's Allow is elsewhere before the re-flow (${Math.round(was.y)} vs ${Math.round(at.y)})`);
  await page.mouse.move(at.x, at.y);

  // The first request stops waiting: the band re-flows into one row and the second's Allow comes to rest under the pointer.
  await holdClock(page);
  withdraw(app, first);
  const moved = await cardGone(page, first.id);
  await clockTo(page, moved, 200);
  await page.mouse.down();
  await page.mouse.up();
  const click = await lastPress(page);
  assert.equal(click.at - moved, 200, 'the click came 200 ms after the re-flow');
  assert.equal(await page.locator('.dock.is-row .approval.is-compact').count(), 1, 'the band is one row now');
  assert.deepEqual([click.card, /is-primary/.test(click.control)], [second.id, true], 'the second request\'s Allow is where the pointer rests');
  assert.deepEqual([click.unready, click.disabled], [true, false], 'and shows that it is not ready, without being switched off');
  await clockTo(page, moved, 1500);
  assert.deepEqual([await sent(page), app.desk.getApproval(second.id).decision], [[], null], 'the click right after the re-flow decides nothing');
  await ready(page, second);
  await page.mouse.down();
  await page.mouse.up();
  await until('the second request is allowed', () => app.desk.getApproval(second.id).decision === 'allow');
});

test('H1a: a card drawn while the page was in the background waits its moment from when the page is shown; one already seen does not wait again', async (t) => {
  const app = await start(t, { calm: true });
  const { page, seen } = await open(t, app.url, { viewport: { width: 1280, height: 800 }, prepare: withClock });
  await waitOrTell(page, '.strip', seen);
  await holdClock(page);
  await setShown(page, false);
  const a = ask(app, FORCE_PUSH);
  await clockTo(page, await cardDrawn(page, a.id), 1500);      // long past a first moment that nobody saw
  const at = centre(await control(page, a, 'primary').boundingBox());
  await page.mouse.move(at.x, at.y);
  const shownAt = await setShown(page, true);
  await clockTo(page, shownAt, 200);
  await page.mouse.down();
  await page.mouse.up();
  const press = await lastPress(page);
  assert.equal(press.at - shownAt, 200, 'the click came 200 ms after the page was shown');
  assert.deepEqual([press.card, /is-primary/.test(press.control), press.unready], [a.id, true, true], 'Allow shows that it is not ready');
  await clockTo(page, shownAt, 1500);
  assert.deepEqual([await sent(page), app.desk.getApproval(a.id).decision], [[], null], 'a click right after the page came to the front decides nothing');

  // Away and back with nothing changed: the card is where the human last saw it.
  await ready(page, a);
  await setShown(page, false);
  await setShown(page, true);
  assert.equal(await control(page, a, 'primary').getAttribute('aria-disabled'), null, 'coming back to a card already seen does not make it wait again');
  await page.mouse.down();
  await page.mouse.up();
  await until('the request is allowed', () => app.desk.getApproval(a.id).decision === 'allow');
});

test('H1b: Enter and Space do nothing on a decision control that is not ready yet, and focus stays where it is', async (t) => {
  const app = await start(t, { calm: true });
  const { page, seen } = await open(t, app.url, { viewport: { width: 1280, height: 800 }, prepare: withClock });
  await waitOrTell(page, '.strip', seen);
  await holdClock(page);
  const a = ask(app, FORCE_PUSH);
  const shown = await cardDrawn(page, a.id);
  await clockTo(page, shown, 100);
  const focused = () => page.evaluate(() => { const el = document.activeElement; return el?.closest('.approval') ? String(el.className) : el?.tagName; });
  await control(page, a, 'primary').evaluate((el) => el.focus());
  assert.match(await focused(), /is-primary/, 'a control that is not ready can still hold focus');
  await page.keyboard.press('Enter');
  const enter = await lastPress(page);
  await page.keyboard.down('Space');                          // held down from before the control is ready…
  const space = await lastPress(page);
  assert.deepEqual([enter.key, enter.at - shown, space.key, space.at - shown], ['Enter', 100, ' ', 100], 'both keys went down 100 ms after the card');
  assert.deepEqual([enter.unready, space.unready], [true, true]);
  await clockTo(page, shown, 1500);
  await page.keyboard.up('Space');                            // …and let go after: a press that began too early does not count
  assert.deepEqual([await sent(page), app.desk.getApproval(a.id).decision], [[], null], 'neither key decided anything');
  assert.match(await focused(), /is-primary/, 'focus was not thrown away');
  await page.keyboard.press('Enter');
  await until('the request is allowed from the keyboard', () => app.desk.getApproval(a.id).decision === 'allow');
});

test('H1c: the band appears without taking the keyboard', async (t) => {
  const app = await start(t, { calm: true });
  const { page, seen } = await open(t, app.url, { viewport: { width: 1280, height: 800 } });
  await waitOrTell(page, '.strip', seen);
  await page.click('.top input.search');
  await page.keyboard.type('npm');
  const a = ask(app, FORCE_PUSH);
  await onFor(page, a.id, 300);
  await page.keyboard.type(' test');
  assert.equal(await page.locator('.top input.search').inputValue(), 'npm test', 'what is being typed keeps going where it was going');
  await page.evaluate(() => document.activeElement.blur());
  const b = ask(app, WIPE);
  await onFor(page, b.id, 300);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'with nothing in focus, nothing in the band takes it');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  assert.deepEqual(app.desk.pendingApprovals().map((x) => x.id).sort(), [a.id, b.id].sort());
});

// ── H2: what the human did to the band stays done ────────────────────────────────────────────────

for (const [width, height] of [[900, 700], [390, 844]]) {
  test(`H2: at ${width}px, cards the human opened and the reason being typed survive another request, and the click on its way to Deny lands on Deny`, async (t) => {
    const app = await start(t, { calm: true });
    const first = ask(app, FORCE_PUSH);
    const { page } = await open(t, app.url, { viewport: { width, height } });
    const bar = page.locator('.dock-head');
    await bar.waitFor();
    assert.equal(await bar.getAttribute('aria-expanded'), 'false', 'a narrow window starts with the bar');
    await bar.click();
    await page.fill(`.approval[data-approval="${first.id}"] .approval-note`, 'not on a release branch');
    await ready(page, first);
    const deny = control(page, first, 'deny');
    const before = await boxOf(deny);
    const at = centre(await deny.boundingBox());
    await page.mouse.move(at.x, at.y);
    const hash = await page.evaluate(() => location.hash);

    const second = ask(app, WIPE);
    await page.waitForFunction(() => document.querySelector('.dock-count')?.innerText === '2');
    assert.equal(await bar.getAttribute('aria-expanded'), 'true', 'the band stays open');
    assert.equal(await page.locator('.dock .approval').count(), 2);
    assert.deepEqual(await boxOf(deny), before, 'the card being read has not moved');
    const [a, b] = await Promise.all([page.locator(`.approval[data-approval="${first.id}"]`).evaluate((el) => el.offsetTop + el.offsetHeight), page.locator(`.approval[data-approval="${second.id}"]`).evaluate((el) => el.offsetTop)]);
    assert.ok(b >= a, 'the new card is below it');
    assert.equal(await page.locator(`.approval[data-approval="${first.id}"] .approval-note`).inputValue(), 'not on a release branch');

    await page.mouse.down();
    await page.mouse.up();
    await until('the first request is denied', () => app.desk.getApproval(first.id).decision === 'deny');
    assert.equal(app.desk.getApproval(first.id).note, 'not on a release branch');
    assert.equal(await page.evaluate(() => location.hash), hash, 'the click did not fall through to the board');
    assert.equal(app.desk.getApproval(second.id).decision, null);
  });
}

test('H2: in a wide window two open cards stay open and in place when a third request arrives', async (t) => {
  const app = await start(t, { calm: true });
  const first = ask(app, FORCE_PUSH);
  const { page } = await open(t, app.url, { viewport: { width: 1280, height: 800 } });
  await control(page, first, 'deny').waitFor();                // one request and room: the card is shown at once
  const second = ask(app, WIPE);
  await control(page, second, 'deny').waitFor();
  await page.fill(`.approval[data-approval="${first.id}"] .approval-note`, 'typed while reading');
  const before = [await boxOf(control(page, first, 'deny')), await boxOf(control(page, second, 'deny'))];
  ask(app, PUBLISH);
  await page.waitForFunction(() => document.querySelector('.dock-count')?.innerText === '3');
  assert.equal(await page.locator('.dock-head').getAttribute('aria-expanded'), 'true', 'how the band starts was decided when it appeared, not again now');
  assert.equal(await page.locator('.dock .approval').count(), 3);
  assert.deepEqual([await boxOf(control(page, first, 'deny')), await boxOf(control(page, second, 'deny'))], before, 'nothing above the new card moved');
  assert.equal(await page.locator(`.approval[data-approval="${first.id}"] .approval-note`).inputValue(), 'typed while reading');
});

test('H2: a band the human folded stays folded when a request arrives, and the reason typed on a card is still there when it is opened again', async (t) => {
  const app = await start(t, { calm: true });
  const first = ask(app, FORCE_PUSH);
  const { page } = await open(t, app.url, { viewport: { width: 1280, height: 800 } });
  const bar = page.locator('.dock-head');
  const note = page.locator(`.approval[data-approval="${first.id}"] .approval-note`);
  await note.fill('wait for the release to be cut');
  await bar.click();                                           // the human folds the band
  assert.equal(await bar.getAttribute('aria-expanded'), 'false');
  await settled(page);
  const place = () => placeOf(page);
  const before = await place();
  assert.equal(await page.locator('.dock-head.is-news').count(), 0);

  const second = ask(app, WIPE);
  await page.waitForFunction(() => document.querySelector('.dock-count')?.innerText === '2');
  await page.waitForTimeout(300);
  assert.equal(await bar.getAttribute('aria-expanded'), 'false', 'a new request does not undo the fold');
  assert.equal(await page.locator('.dock .approval').count(), 0);
  assert.deepEqual(await place(), before, 'the count changed and nothing else moved');
  assert.equal(await page.locator('.dock-head.is-news').count(), 1, 'the bar marks that something new is waiting');
  // Drawing the whole page again — a change of language — is not news either, and loses nothing.
  await english(page);
  assert.equal(await bar.getAttribute('aria-expanded'), 'false');

  await bar.click();
  await note.waitFor();
  assert.equal(await note.inputValue(), 'wait for the release to be cut', 'the reason belongs to its request, not to the card that happened to be on screen');
  assert.equal(await page.locator('.dock-head.is-news').count(), 0);
  await ready(page, first);
  await control(page, first, 'deny').click();
  await until('the first request is denied', () => app.desk.getApproval(first.id).decision === 'deny');
  assert.equal(app.desk.getApproval(first.id).note, 'wait for the release to be cut');
  assert.equal(app.desk.getApproval(second.id).decision, null);
});

test('H2: a bar nobody has opened keeps its height when the count changes, also where its summary has lines of its own', async (t) => {
  const app = await start(t, { calm: true });
  ask(app, { sessionId: DEMO(4), command: 'ls', rule: 'my-own-rule', cwd: '/w' });
  const { page } = await open(t, app.url, { viewport: { width: 600, height: 800 } });
  const bar = page.locator('.dock-head');
  await bar.waitFor();
  await settled(page);
  const place = () => placeOf(page);
  const before = await place();
  // The summary is one short line here, and the bar has the room of two: a longer one cannot make it taller.
  const lines = await page.locator('.dock-first').evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
  assert.ok(lines > 1.9 && lines < 2.1, `the summary takes two lines of room whatever it says (${lines})`);
  ask(app, WIPE);
  await page.waitForFunction(() => document.querySelector('.dock-count')?.innerText === '2');
  await page.waitForFunction(() => /외 1건/.test(document.querySelector('.dock-first')?.innerText ?? ''));
  assert.equal(await bar.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(await place(), before, 'the count changed and nothing else moved');
});

// ── H3: drafts ───────────────────────────────────────────────────────────────────────────────────

test('H3: a directive draft and an unsaved north star wait in their own session while the human looks at another', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  await page.click('.strip:has-text("live-charts")');
  await page.click('.compose-closed');
  await page.fill('.compose textarea', '차트 색 대비부터 확인해줘');
  await page.click('.north .linkish:has-text("고치기")');
  await page.fill('.north textarea', '키보드만으로 조작 가능해야 한다 (아직 저장 안 함)');

  await page.click('.strip:has-text("ci-flake")');
  await page.waitForFunction(() => document.querySelector('.deck h1')?.innerText.includes('CI'));
  assert.equal(await page.locator('.north textarea').count(), 0, 'the other session has no editor open');
  assert.doesNotMatch(await page.locator('.deck').innerText(), /차트 색 대비/);
  await page.click('.compose-closed, .compose h2');
  assert.equal(await page.locator('.compose textarea').inputValue(), '', 'and no draft that is not its own');

  await page.click('.strip:has-text("live-charts")');
  await page.waitForFunction(() => document.querySelector('.deck h1')?.innerText.includes('실시간 매출 차트'));
  assert.equal(await page.locator('.compose textarea').inputValue(), '차트 색 대비부터 확인해줘', 'the draft is where it was left, with the composer open');
  assert.equal(await page.locator('.north textarea').inputValue(), '키보드만으로 조작 가능해야 한다 (아직 저장 안 함)', 'and so is the unsaved north star');
  // Coming back is not a request to type: the single-key shortcuts still work.
  assert.equal(await page.evaluate(() => /TEXTAREA|INPUT/.test(document.activeElement?.tagName ?? '')), false, 'no field took focus by itself');
  // The drafts are the page's, not a component's: drawing everything again (a change of language) keeps them.
  await english(page);
  assert.equal(await page.locator('.compose textarea').inputValue(), '차트 색 대비부터 확인해줘');
  assert.equal(await page.locator('.north textarea').inputValue(), '키보드만으로 조작 가능해야 한다 (아직 저장 안 함)');
  // Sending the draft empties it for good.
  await page.click('.compose .btn.is-primary');
  await page.waitForSelector('.directives li');
  await page.click('.strip:has-text("ci-flake")');
  await page.waitForFunction(() => document.querySelector('.deck h1')?.innerText.includes('CI'));
  await page.click('.strip:has-text("live-charts")');
  await page.waitForFunction(() => document.querySelector('.deck h1')?.innerText.includes('실시간 매출 차트'));
  assert.equal(await page.locator('.compose textarea').inputValue(), '');
});

// ── H4: story, context window, background work — against what the index really sends ────────────

/** A session that launched two workflow runs: the first failed and woke it, the second is still running. */
function flow(now) {
  const id = EXTRA(31);
  return new FakeSession({ id, cwd: '/work/zz-flow', start: 0, branch: 'flow' })
    .prompt('회귀를 병렬로 고쳐줘')
    .workflow({ name: 'fix-round', agents: [
      { label: 'fix:cmd', build: (a) => a.tool('Bash', { command: 'npm test' }, { text: 'ok' }) },
      { label: 'fix:ui', build: (a) => a.tool('Read', { file_path: '/work/zz-flow/web/x.js' }, { text: '…' }) }] })
    .end('워크플로를 시작했습니다. 끝나면 알려 드리겠습니다.')
    .tick(5 * MIN)
    .wake('task', { taskId: `w0001${id.slice(0, 4)}`, status: 'failed' })
    .say('실패한 단계를 확인합니다.')
    .tool('Read', { file_path: '/work/zz-flow/log.txt' }, { text: '…' })
    .end('fix:ui 단계가 실패했습니다. 다시 돌립니다.')
    .tool('Bash', { command: 'git status' }, { text: 'clean' })
    .workflow({ name: 'fix-round-2', agents: [{ label: 'fix:ui again', build: (a) => a.tool('Read', { file_path: '/work/zz-flow/web/y.js' }, { text: '…' }), done: false }] })
    .wake('peer', { text: '다른 세션에서 온 메시지' })
    .say('메시지를 확인했습니다.')
    .wake('remote')
    .end('알림을 확인했습니다.')
    .endAt(now - 20_000);
}

test('H4: a wake turn is worded by the interface — a failed background task says so — and a report inside a turn reads as the report', async (t) => {
  const app = await start(t);
  const s = flow(Date.now());
  await add(app, [s]);
  const story = (await app.index.detail(s.id)).story.turns;
  assert.deepEqual(story.map((turn) => [turn.wake, turn.prompt]), [[null, '회귀를 병렬로 고쳐줘'], ['task_done', 'background task failed'], ['peer', 'message from another agent'], ['ci_review', 'PR or CI event']], 'what this tower sends');
  const { page, seen } = await open(t, app.url);
  await waitOrTell(page, '.strip', seen);
  await deck(page, s.id);
  await page.click('.trow.is-fold[data-fold="2"]');            // the three automatic turns, folded into one row
  await page.waitForSelector('.trow[data-turn="4"]');
  const label = (n) => page.locator(`.trow[data-turn="${n}"] .trow-label`).innerText();
  assert.match(await label(2), /백그라운드 작업이 실패/);
  assert.match(await label(3), /다른 에이전트나 세션이 보낸 메시지/);
  assert.match(await label(4), /PR·CI 알림으로 시작/);
  assert.doesNotMatch(await page.locator('.tabpanel').innerText(), /background task|message from another agent|notification|PR or CI event/, "the tower's English fallback is not shown next to the interface's own words");
  assert.match(await label(1), /회귀를 병렬로 고쳐줘/);

  // The text that closed the turn before it went on: the report, in full, with no step list.
  await page.click('.trow[data-turn="2"]');
  const report = page.locator('.turn[data-turn="2"] .phase.src-report');
  await report.waitFor();
  assert.match(await report.innerText(), /AI의 보고[\s\S]*fix:ui 단계가 실패했습니다\. 다시 돌립니다\./);
  assert.equal(await report.locator('.chips, .phase-title').count(), 0);
  assert.equal(await page.locator('.turn[data-turn="2"] .phase').count(), 3, 'the phases around it are still there');

  await english(page);
  assert.match(await label(2), /background task failed/i);
});

test('H4: a turn that carries the status of its task wake is labelled from it', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url, {
    prepare: (p) => p.route(`**/api/sessions/${DEMO(3)}/lite`, async (route) => {
      const response = await passOn(route);
      if (!response) return;
      const body = await bodyOf(response, route);
      if (!body) return;
      const [row] = body.story.index;
      const woken = [['completed', 'background task finished'], ['failed', null], ['killed', null], [null, 'background task failed']].map(([status, prompt], i) => ({ ...row, n: 10 + i, human: false, prompt, wake: 'task_done', status }));
      body.story.index = [row, ...woken];
      await route.fulfill({ response, json: body });
    }),
  });
  await page.click('.strip:has-text("data-pipeline")');
  await page.waitForSelector('.trow[data-turn="13"]');
  const label = (n) => page.locator(`.trow[data-turn="${n}"] .trow-label`).innerText();
  assert.match(await label(10), /^백그라운드 작업이 끝나 이어진 턴$/);
  assert.match(await label(11), /^백그라운드 작업이 실패해 이어진 턴$/);
  assert.match(await label(12), /^백그라운드 작업의 알림으로 이어진 턴$/);
  assert.match(await label(13), /^백그라운드 작업이 실패해 이어진 턴$/, 'a tower that sends only its English label is still understood');
});

test('H4: the context gauge says when the window size is an estimate', async (t) => {
  const app = await start(t);
  // The status line of one running session reported its window (its intake, the one source of it, which speaks only for
  // a live session); for the others the tower assumes one.
  const at = Date.now();
  const told = intakeOf(JSON.stringify(statusLineInput({ id: DEMO(4), cwd: '/work/infra' }, { window: 200_000 })), { at }).record;
  assert.equal(writeIntake(app.state, DEMO(4), told, { now: at }), 'written');
  await app.index.scan();
  assert.deepEqual([(await app.index.detail(DEMO(4))).context.windowInferred, (await app.index.detail(DEMO(5))).context.windowInferred], [false, true]);
  const { page, seen } = await open(t, app.url);
  await waitOrTell(page, '.strip', seen);
  const gauge = async (id) => { await deck(page, id); return page.locator('.gauge.is-context'); };
  assert.match(await (await gauge(DEMO(5))).getAttribute('title'), /창 크기[\s\S]*추정/);
  assert.equal(await (await gauge(DEMO(4))).getAttribute('title'), null, 'a reported window is not called an estimate');
});

test('H4: workflow runs are listed with their state, each with its subagents under it', async (t) => {
  const app = await start(t);
  const s = flow(Date.now());
  await add(app, [s]);
  const d = await app.index.detail(s.id);
  assert.deepEqual(d.background.map((b) => [b.runId, b.label, b.status]), [[`wf_${s.id.slice(0, 8)}-001`, 'fix-round', 'failed'], [`wf_${s.id.slice(0, 8)}-002`, 'fix-round-2', 'running']], 'what this tower sends');
  const { page, seen } = await open(t, app.url);
  await waitOrTell(page, '.strip', seen);
  await deck(page, s.id);
  await page.click('.tab:has-text("에이전트")');
  const run = (n) => page.locator(`.tabpanel [data-run="wf_${s.id.slice(0, 8)}-00${n}"]`);
  await run(1).waitFor();
  assert.match(await run(1).locator('.run-head').innerText(), /fix-round[\s\S]*실패/);
  assert.match(await run(2).locator('.run-head').innerText(), /fix-round-2[\s\S]*실행 중/);
  assert.deepEqual(await run(1).locator('a[href*="/a/"]').allInnerTexts(), ['fix:cmd', 'fix:ui']);
  assert.deepEqual(await run(2).locator('a[href*="/a/"]').allInnerTexts(), ['fix:ui again']);
  assert.equal(await page.locator('.tabpanel a[href*="/a/"]').count(), 3, 'each subagent is listed once');
  // A session without background work keeps the plain list.
  await deck(page, DEMO(2));
  await page.click('.tab:has-text("에이전트")');
  await page.waitForSelector('.tabpanel table');
  assert.equal(await page.locator('.tabpanel [data-run]').count(), 0);
});

// ── H5, H6: search and timeline say what happened ───────────────────────────────────────────────

test('H5: a search that found nothing says only that, even when the tower stopped early', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app.url, {
    prepare: (p) => p.route('**/api/search?q=zz', (route) => route.fulfill({ json: { hits: [], truncated: true } })),
  });
  await waitOrTell(page, '.strip', seen);
  await page.fill('.top input.search', 'zz');
  await page.press('.top input.search', 'Enter');
  await page.waitForFunction(() => /일치하는 내용이 없습니다/.test(document.querySelector('.deck-pane')?.innerText ?? ''));
  assert.doesNotMatch(await page.locator('.deck-pane').innerText(), /결과가 더 있습니다/);
});

test('H6: a timeline opened while the tower is away says it could not be loaded, and loads when the tower is back', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app.url);
  await waitOrTell(page, '.strip', seen);
  const server = app.tower.server;
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  await page.locator('.banner.is-offline').waitFor({ timeout: 10_000 });
  await page.click('.top a:has-text("타임라인")');
  await page.waitForFunction(() => /불러오지 못했습니다/.test(document.querySelector('.deck-pane')?.innerText ?? ''));
  assert.doesNotMatch(await page.locator('.deck-pane').innerText(), /이 구간에 활동한 세션이 없습니다/);
  await new Promise((resolve) => server.listen(app.port, '127.0.0.1', resolve));
  await page.waitForSelector('.deck-pane .lanes', { timeout: 15_000 });
  assert.doesNotMatch(await page.locator('.deck-pane').innerText(), /불러오지 못했습니다/);
});

// ── H7: the run the evidence rests on ────────────────────────────────────────────────────────────

test('H7: the verification gauge names the run its state rests on, not simply the most recent one', async (t) => {
  const app = await start(t);
  const now = Date.now();
  const edit = (s, name) => s.tool('Edit', { file_path: `${s.cwd}/src/${name}.ts`, old_string: 'a', new_string: 'b' });
  const S = (n, name) => new FakeSession({ id: EXTRA(n), cwd: `/work/zz-${name}`, start: 0, branch: name }).prompt(`${name}을 고쳐줘`);
  // failing: lint failed; the build that ran after it hid its result.
  const failing = edit(S(41, 'failing'), 'a').tool('Bash', { command: 'npm run lint' }, { error: 'Exit code 1\n3 problems', ms: 2000 }).tick(MIN)
    .tool('Bash', { command: 'npm run build | tail -3' }, { text: 'done', ms: 3000 }).end('끝').endAt(now - 5 * MIN);
  // verified: tests passed after the last change; a lint run after them hid its result.
  const verified = edit(S(42, 'verified'), 'a').tool('Bash', { command: 'npm test -- tax' }, { text: '31 passing', ms: 6000 }).tick(MIN)
    .tool('Bash', { command: 'npm run lint | tail -5' }, { text: 'ok', ms: 2000 }).end('끝').endAt(now - 6 * MIN);
  // checked before the last change: tests passed, a build hid its result, then two files changed.
  const stale = edit(S(43, 'stale'), 'a').tool('Bash', { command: 'npm test' }, { text: '12 passing', ms: 6000 }).tick(MIN)
    .tool('Bash', { command: 'npm run build | tail -1' }, { text: 'done', ms: 3000 }).tick(MIN);
  edit(edit(stale, 'b'), 'c').end('끝').endAt(now - 7 * MIN);
  // result hidden: the only check after the change hid its result.
  const unclear = edit(S(44, 'unclear'), 'a').tool('Bash', { command: 'npm test | tail -2' }, { text: 'ok', ms: 6000 }).end('끝').endAt(now - 8 * MIN);
  await add(app, [failing, verified, stale, unclear]);
  assert.deepEqual(await Promise.all([failing, verified, stale, unclear].map(async (s) => (await app.index.detail(s.id)).evidenceDetail.state)), ['failing', 'verified', 'stale', 'unclear']);
  const { page, seen } = await open(t, app.url);
  await waitOrTell(page, '.strip', seen);
  const line = async (id) => { await deck(page, id); return page.locator('.gauge.is-evidence small.line').innerText(); };

  assert.match(await line(failing.id), /^실패한 검사: npm run lint · /, 'failing: the latest run of the kind that fails');
  assert.match(await line(verified.id), /^통과한 검사: npm test -- tax · /, 'verified: the run that passed after the last change');
  const staleLine = await line(stale.id);
  assert.match(staleLine, /^마지막으로 통과한 검사: npm test · /, 'checked before the last change: the last run that passed');
  assert.match(staleLine, /이후 수정 2건 이상/, 'with the changes that came after, as far as the tower counted them');
  assert.match(await line(unclear.id), /^결과가 가려진 검사: npm test \| tail -2 · /);
  const demoLine = await line(DEMO(5));                         // the build passed, then two more files changed
  assert.match(demoLine, /^마지막으로 통과한 검사: npm run build · [\s\S]*이후 수정 2건$/, 'the count is exact when the run named is the last one');
  assert.match(await line(DEMO(3)), /^통과한 검사: python -m pytest -q · /);
});

// ── H8: scrolling ────────────────────────────────────────────────────────────────────────────────

test('H8: another session or another view starts at the top of the page; the raw drawer and live updates leave the scroll alone', async (t) => {
  const app = await start(t);
  // The Flow tab shows one turn at a time, so the deck is about a screen long: a low window leaves it room to scroll.
  const { page } = await open(t, app.url, { viewport: { width: 1440, height: 480 } });
  await page.click('.strip:has-text("ts-migration")');
  await page.waitForSelector('.deck .turn');
  const scrolled = () => page.evaluate(() => Math.round(window.scrollY));
  await page.locator('.turn').first().locator('.chip').first().click();
  const raw = page.locator('.items .linkish', { hasText: '원본' }).first();
  await raw.waitFor();
  // Down the deck, far enough that its head is out of sight, with a raw button in clear view under the band.
  const down = await raw.evaluate((el) => { window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - window.innerHeight * 0.75); return Math.round(window.scrollY); });
  assert.ok(down > 150, `the document is what scrolls (${down})`);

  // The raw-record drawer opens and closes over the page as it is.
  const at = centre(await raw.boundingBox());
  await page.mouse.click(at.x, at.y);
  await page.waitForSelector('.drawer .raw');
  assert.equal(await scrolled(), down);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.drawer'));
  assert.equal(await scrolled(), down);
  // A live update re-reads the deck in place. (The tower says it again until the deck has been read: news
  // of another session — the demo writes to one every few seconds — must not leave this test waiting for nothing.)
  let reread = false;
  const note = (r) => { if (r.url().includes(`/api/sessions/${DEMO(7)}`)) reread = true; };
  page.on('response', note);
  for (const end = Date.now() + 15_000; !reread;) {
    if (Date.now() > end) assert.fail('timed out waiting for the page to read the deck again');
    app.tower.broadcast('change', { ids: [DEMO(7)] });
    await new Promise((r) => setTimeout(r, 600));
  }
  page.off('response', note);
  await page.waitForTimeout(200);
  assert.equal(await scrolled(), down);

  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('k');                              // the session above this one in the rack
  await page.waitForFunction(() => !!document.querySelector('.deck h1') && !document.querySelector('.deck h1').innerText.includes('TypeScript'));
  await page.waitForTimeout(200);
  assert.equal(await scrolled(), 0, 'a deck opened with j/k starts at its top');
  await page.evaluate(() => window.scrollTo(0, 300));
  assert.equal(await scrolled(), 300);
  await page.keyboard.press('t');
  await page.waitForSelector('.deck-pane .lanes');
  assert.equal(await scrolled(), 0, 'and so does another view');
});

// ── H10: refusals ────────────────────────────────────────────────────────────────────────────────

test('H10: a refusal that carries a code is explained in the language of the interface; one without keeps the tower\'s own words', async (t) => {
  const app = await start(t);
  let answer = { status: 400, body: { error: 'directive is longer than 4000 characters', code: 'too_long', limit: 4000 } };
  const { page } = await open(t, app.url, {
    prepare: (p) => p.route('**/api/sessions/*/directives', (route) => route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) })),
  });
  await page.click('.strip:has-text("live-charts")');
  await page.click('.compose-closed');
  await page.fill('.compose textarea', '차트 색 대비부터 확인해줘');
  const send = async () => { await page.click('.compose .btn.is-primary'); await page.waitForSelector('.compose .form-error[role="alert"]'); return page.locator('.compose .form-error[role="alert"]').innerText(); };
  let said = await send();
  assert.match(said, /보내지 못했습니다\.[\s\S]*4,000자/);
  assert.doesNotMatch(said, /directive is longer|characters/, 'the code is worded by the interface');
  answer = { status: 400, body: { error: 'this session id cannot receive directives' } };
  said = await send();
  assert.match(said, /관제탑이 요청을 받지 않았습니다: this session id cannot receive directives/, 'no code: as before');
  answer = { status: 409, body: { error: 'nope', code: 'some_code_from_the_future' } };
  assert.match(await send(), /관제탑이 요청을 받지 않았습니다: nope/, 'a code the interface has no words for: as before');
  assert.equal(await page.locator('.compose textarea').inputValue(), '차트 색 대비부터 확인해줘');

  const explained = () => page.evaluate(() => import('./js/format.js').then((m) => ['too_long', 'not_pending', 'unknown_session', 'not_pinned', 'read_only', 'limit'].map((code) => m.explain({ status: 400, code, limit: 2000, message: 'RAW SERVER TEXT' }))));
  const ko = await explained();
  await english(page);
  const en = await explained();
  for (const text of [...ko, ...en]) assert.doesNotMatch(text, /RAW SERVER TEXT|err\./);
  assert.equal(new Set([...ko, ...en]).size, 12, 'every code has its own sentence in each language');
  for (const text of ko) assert.match(text, /[가-힣]/);
  for (const text of en) assert.doesNotMatch(text, /[가-힣]/);
  assert.match(ko[0], /2,000자/);
  assert.match(en[0], /2,000 characters/);
});

// ── H11: the resume line for a Windows directory ─────────────────────────────────────────────────

test('H11: a Windows directory is quoted so that PowerShell and Git Bash read it alike — single quotes, double quotes for an apostrophe; the PowerShell form only where "$" or a backtick would be expanded too', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, app.url);
  await waitOrTell(page, '.strip', seen);
  const cases = ['C:\\Users\\me\\my proj', "D:\\Work\\Kim Minsu's\\shop-api", 'c:/Users/kim', 'C:\\Users\\me\\$proj', "C:\\it's\\pay`roll", "/home/kim/kim's shop"];
  const made = await page.evaluate((list) => import('./js/format.js').then((m) => list.map((cwd) => m.resumeCommand({ command: 'claude --resume x', cwd }).line)), cases);
  assert.deepEqual(made, [
    "cd 'C:\\Users\\me\\my proj'; claude --resume x",
    'cd "D:\\Work\\Kim Minsu\'s\\shop-api"; claude --resume x',
    "cd 'c:/Users/kim'; claude --resume x",
    "cd 'C:\\Users\\me\\$proj'; claude --resume x",
    "cd 'C:\\it''s\\pay`roll'; claude --resume x",
    "cd '/home/kim/kim'\\''s shop' && claude --resume x",
  ]);
  if (process.platform !== 'win32') {
    // Git Bash is bash: it must read the quoted directory back as the directory, apostrophe included.
    for (const [i, cwd] of cases.slice(0, 3).entries()) {
      const quoted = /^cd (.+); claude --resume x$/.exec(made[i])[1];
      const ran = spawnSync('bash', ['-c', `printf '%s' ${quoted}`], { encoding: 'utf8' });
      assert.deepEqual([ran.status, ran.stdout], [0, cwd]);
    }
  }
});
