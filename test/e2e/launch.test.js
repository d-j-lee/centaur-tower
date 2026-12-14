// End-to-end, opening a session in a terminal from the page through Claude Code's deep link (D89): no link stands until
// the viewer turns on "this browser is on the tower's computer" in the view popover (D97, off by default — a link opens on
// the computer it is clicked on, and loopback does not prove that is the tower's: review-truth 6); then a closed session's
// resume box carries a link to reopen it beside its resume command, and the pool offers a new session in a folder of the
// fleet's. Where the tower would not have it (its policy off, another computer, no handler), no link, one short word with
// why; with the switch off, nothing at all (D80). Links are checked by their attributes only: nothing is clicked open.
// A real tower over fabricated sessions; the health's `launch` is assumed as the wave's seam gives it (I4: {local,
// platform, handler, off}, laid over the tower's answer — the wake server, another package of this wave, puts it there).
// Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { deepLinkOf, reopenLink } from '../../web/js/deeplink.js';
import { t, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

const ID = (n) => `b1a40000-de00-4000-8000-${String(n).padStart(12, '0')}`;
const TITLE = { 1: '정리해줘', 2: '문서를 고쳐줘' };
const START = () => Date.now() - 20_000;
/** The tower's own system, as its health names it (os.platform): the browser of these tests runs on the same computer. */
const LAUNCH = { local: true, platform: process.platform, handler: 'registered', off: false };

const fleet = () => ({
  closed: new FakeSession({ id: ID(1), cwd: '/work/closed', start: START(), branch: 'closed' }).prompt('정리해줘').end('정리했습니다.'),
  open: new FakeSession({ id: ID(2), cwd: '/work/open', start: START(), branch: 'open' }).prompt('문서를 고쳐줘').end('고쳤습니다.').live('idle', { pid: process.pid }),
});

async function tower(ctx, sessions) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  writeTree(root, Object.values(sessions));
  const state = new State(home, () => Date.now());
  for (const s of Object.values(sessions)) state.appendEvent(s.id, { event: 'SessionStart', source: 'startup' });
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  ctx.after(() => app.stop());
  return app;
}

/**
 * Opens the page with the health's launch as `fx.launch` says (undefined: none, as an older tower's — whatever this
 * tower's own health carries is taken out).
 */
async function open(ctx, app, fx) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  ctx.after(() => context.close());
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.route((u) => u.pathname === '/api/health', async (route) => {
    const response = await passOn(route);
    const body = response && await bodyOf(response, route);
    if (!body) return;
    const older = { ...body };
    delete older.launch;
    await route.fulfill({ response, json: fx.launch === undefined ? older : { ...older, launch: fx.launch } });
  });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, seen };
}

async function composer(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await page.waitForFunction((title) => document.querySelector('.deck h1')?.textContent === title, TITLE[Number(id.slice(-2))]);
  if (await page.locator('.compose-closed').count()) await page.click('.compose-closed');
  await page.waitForSelector('.compose textarea');
}
/** The view popover's "same computer" switch: whether it is there, and turns it on or off when asked. */
async function sameComputer(page, on) {
  await page.locator('.top-tools .view-btn').click();
  await page.waitForSelector('.view-menu');
  const box = page.locator('.view-menu .view-local');
  const there = (await box.count()) > 0;
  if (there && on !== undefined) { if (on) await box.check(); else await box.uncheck(); }
  await page.keyboard.press('Escape');
  return there;
}
/** What a closed session's resume box offers beside its command. */
const offer = (page) => page.evaluate(() => {
  const box = document.querySelector('.compose .resume-box');
  const a = box?.querySelector('a.launch-reopen');
  const no = box?.querySelector('.launch-no');
  return { box: !!box, href: a?.getAttribute('href') ?? null, title: a?.getAttribute('title') ?? null, no: no?.getAttribute('title') ?? null, boxes: document.querySelectorAll('.compose .resume-box').length };
});

test('the switch is off by default: no link anywhere; on, a closed session\'s resume box carries one — /resume beside the resume command, which stays the main way', { timeout: 90_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const fx = { launch: LAUNCH };
  const { page, seen } = await open(ctx, app, fx);
  await composer(page, sessions.closed.id);
  const before = await offer(page);
  assert.deepEqual([before.box, before.href, before.no], [true, null, null], 'off: the resume command alone, no link and no word about one');
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.sameComputer')), null);
  assert.equal(await sameComputer(page, true), true, 'the switch is in the view popover');
  await page.waitForSelector('.compose .resume-box a.launch-reopen');
  const on = await offer(page);
  assert.equal(on.href, reopenLink({ cwd: '/work/closed', id: sessions.closed.id }).url);
  assert.equal(on.title, t('launch.reopen.tip'));
  assert.match(on.title, /claude --resume/, 'the tip says how /resume differs from the resume command');
  assert.equal(on.boxes, 1, 'no line added: the link stands in the resume box');
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.sameComputer')), '1', 'kept in this browser');
  // The resume command is still there, with its copy button first.
  assert.deepEqual(await page.evaluate(() => [...document.querySelector('.compose .resume-box').children].map((el) => el.tagName.toLowerCase())).then((tags) => tags.slice(0, 3)), ['code', 'button', 'a']);
  // An open session's terminal is where to type: no link, no word about one.
  await composer(page, sessions.open.id);
  assert.equal(await page.locator('.compose a.launch-reopen, .compose .launch-no').count(), 0);
  assert.ok(await page.locator('.compose .compose-open').count());
  // Turned off again: gone, the key forgotten.
  await composer(page, sessions.closed.id);
  await sameComputer(page, false);
  await page.waitForFunction(() => !document.querySelector('.compose a.launch-reopen'));
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.sameComputer')), null);
  assert.deepEqual(seen.problems, []);
});

test('where the tower would not have a link: one short word with why (the tower computer\'s handler, another computer); its policy off or an older tower: not even the switch', { timeout: 90_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const fx = { launch: { ...LAUNCH, handler: 'missing' } };
  const { page, seen } = await open(ctx, app, fx);
  await page.evaluate(() => localStorage.setItem('centaur.sameComputer', '1'));
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  await composer(page, sessions.closed.id);
  await page.waitForSelector('.compose .launch-no');
  let got = await offer(page);
  assert.deepEqual([got.href, got.no], [null, t('launch.why.missing')]);
  assert.match(got.no, /관제탑 컴퓨터/, 'the handler said to be the tower computer\'s');
  assert.equal(await page.locator('.compose .launch-no').textContent(), t('launch.no'));
  fx.launch = { ...LAUNCH, local: false };
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  await composer(page, sessions.closed.id);
  await page.waitForSelector('.compose .launch-no');
  got = await offer(page);
  assert.deepEqual([got.href, got.no], [null, t('launch.why.remote')]);
  // The policy off: no link, the reason said where the switch was on — and the popover has no switch to turn.
  fx.launch = { ...LAUNCH, off: true };
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  await composer(page, sessions.closed.id);
  await page.waitForSelector('.compose .launch-no');
  assert.equal((await offer(page)).no, t('launch.why.off'));
  assert.equal(await sameComputer(page), false);
  // A tower that says nothing of launching: nothing at all.
  fx.launch = undefined;
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  await composer(page, sessions.closed.id);
  assert.deepEqual(await offer(page).then((o) => [o.href, o.no]), [null, null]);
  assert.equal(await sameComputer(page), false);
  assert.deepEqual(seen.problems, []);
});

test('the pool offers a new session in a folder of the fleet\'s, only with the switch on: the link carries the draft, and the draft stays', { timeout: 90_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const draft = app.desk.poolAdd('결제 테스트를 고쳐줘', { by: 'test' });
  const fx = { launch: LAUNCH };
  const { page, seen } = await open(ctx, app, fx);
  await page.waitForSelector(`.pool-board li[data-pool="${draft.id}"] .pool-to`);
  const groups = () => page.locator(`.pool-board li[data-pool="${draft.id}"] .pool-to optgroup`).count();
  assert.equal(await groups(), 0, 'off: no folders, only sessions');
  await sameComputer(page, true);
  await page.waitForFunction((id) => !!document.querySelector(`.pool-board li[data-pool="${id}"] .pool-to optgroup`), draft.id);
  const folders = await page.locator(`.pool-board li[data-pool="${draft.id}"] .pool-to optgroup option`).evaluateAll((els) => els.map((o) => o.textContent));
  assert.deepEqual([...folders].sort(), ['/work/closed', '/work/open']);
  assert.equal(await page.locator(`.pool-board li[data-pool="${draft.id}"] .pool-to optgroup`).getAttribute('label'), t('launch.group'));
  await page.locator(`.pool-board li[data-pool="${draft.id}"] .pool-to`).selectOption({ label: '/work/closed' });
  const link = page.locator(`.pool-board li[data-pool="${draft.id}"] a.pool-launch`);
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), deepLinkOf({ cwd: '/work/closed', q: '결제 테스트를 고쳐줘' }).url);
  assert.equal(await link.textContent(), t('launch.new'));
  assert.equal(await page.locator(`.pool-board li[data-pool="${draft.id}"] .pool-assign`).count(), 0, 'the link takes the place of "give to a session"');
  // The folder offer goes (the switch off): the pick goes with it — "give to a session" comes back with nothing picked,
  // and offers nothing it would not do (lesson 7).
  await sameComputer(page, false);
  await page.waitForFunction((id) => !document.querySelector(`.pool-board li[data-pool="${id}"] .pool-to optgroup`), draft.id);
  const assign = page.locator(`.pool-board li[data-pool="${draft.id}"] .pool-assign`);
  await assign.waitFor();
  assert.equal(await link.count(), 0);
  assert.equal(await assign.isDisabled(), true, 'no session picked: nothing to give it to');
  assert.equal(await page.locator(`.pool-board li[data-pool="${draft.id}"] .pool-to`).inputValue(), '');
  assert.equal(await page.locator(`.pool-board li[data-pool="${draft.id}"] .pool-when`).isDisabled(), false);
  const pool = app.desk.pool();
  assert.deepEqual((Array.isArray(pool) ? pool : pool.pool ?? []).map((p) => p.id), [draft.id], 'nothing was sent: the draft stays');
  assert.deepEqual(seen.problems, []);
});
