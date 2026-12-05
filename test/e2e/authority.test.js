// End-to-end: the door in a real browser. The link the tower prints carries a one-time ticket: it opens the page once
// and leaves the address bar clean; the same link a second time is refused with an alarm the page's tower lists; a
// rotation locks a tab of another browser. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runTower } from '../../src/cli/tower.js';
import { watchPage, waitOrTell } from './page-watch.js';

const { chromium } = createRequire(import.meta.url)('playwright');

let browser;
let app;
let printed = [];
test.before(async () => {
  browser = await chromium.launch();
  // The demo, as `centaur demo` starts it: what it prints is what the human copies.
  const original = console.log;
  console.log = (...a) => printed.push(a.join(' '));
  try { app = await runTower({ demo: true, port: 0, input: null, log: () => {} }); } finally { console.log = original; }
});
test.after(async () => { await browser?.close(); await app?.stop(); });

/** A tab in a browser profile of its own, with whatever went wrong on the page collected. */
async function tab(t, context) {
  const ctx = context ?? await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  if (!context) t.after(() => ctx.close());
  const page = await ctx.newPage();
  const seen = watchPage(page);
  return { page, context: ctx, problems: seen.problems, seen };
}
const href = (page) => page.evaluate(() => location.href);
const clients = async () => (await fetch(`${app.base}/api/clients`, { headers: { 'x-centaur-token': app.token } })).json();

test('the printed link opens the page once: the board shows, the token is stored, the address bar keeps neither ticket nor token', async (t) => {
  const link = /open\s+(\S+#ticket=\S+)/.exec(printed.join('\n'))?.[1];
  assert.ok(link, `a ticket link was printed:\n${printed.join('\n')}`);
  assert.ok(!printed.join('\n').includes(app.token), 'the token was never printed');
  const { page, problems, seen } = await tab(t);
  await page.goto(link);
  await waitOrTell(page, '.strip', seen);
  const at = await href(page);
  assert.ok(!at.includes('ticket=') && !at.includes('token='), at);
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.token')), app.token);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.claim ?? null), null);
  assert.deepEqual(problems, []);

  // The same link in another browser: refused, nothing shown, and the tower lists the alarm with both peers.
  const other = await tab(t);
  await other.page.goto(link);
  await other.page.waitForSelector('.empty');
  assert.equal(await other.page.evaluate(() => document.documentElement.dataset.claim), 'used');
  assert.equal(await other.page.locator('.strip').count(), 0);
  assert.equal(await other.page.evaluate(() => localStorage.getItem('centaur.token')), null);
  assert.ok(!(await href(other.page)).includes('ticket='));
  const { alarms } = await clients();
  const alarm = alarms.find((a) => a.what === 'ticket_used');
  assert.ok(alarm, JSON.stringify(alarms));
  assert.match(alarm.first.peer, /127\.0\.0\.1.*Chrome/);
  assert.match(alarm.again.peer, /127\.0\.0\.1.*Chrome/);
});

test('a link with an in-app address lands there; pasting a fresh link into an open tab lets it in and starts it over', async (t) => {
  const minted = await (await fetch(`${app.base}/api/tickets`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'page', next: '/timeline' }) })).json();
  const { page, problems, seen } = await tab(t);
  await page.goto(minted.link);
  await page.waitForFunction(() => location.hash === '#/timeline');
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.token')), app.token);
  await waitOrTell(page, '.strip', seen);
  assert.deepEqual(problems, []);

  // A locked tab (its requests are refused with 401, which the browser logs): the human pastes a link into it.
  const locked = await tab(t);
  await locked.page.goto(`${app.base}/`);
  await locked.page.waitForSelector('.empty');
  await locked.page.goto(app.url);              // only the part after # differs: the page claims it and starts over
  await waitOrTell(locked.page, '.strip', locked.seen);
  assert.ok(!(await href(locked.page)).includes('ticket='));
  assert.equal(await locked.page.evaluate(() => localStorage.getItem('centaur.token')), app.token);
});

test('an unknown or retired link says why on the page (data-claim), and the address bar is cleared', async (t) => {
  const { page } = await tab(t);
  await page.goto(`${app.base}/#ticket=${'A'.repeat(32)}`);
  await page.waitForSelector('.empty');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.claim), 'unknown');
  assert.ok(!(await href(page)).includes('ticket='));
  // Eight newer links retire the oldest one waiting: it says so, not that time ran out.
  const oldest = app.url;
  for (let i = 0; i < 8; i += 1) void app.url;
  const retired = await tab(t);
  await retired.page.goto(oldest);
  await retired.page.waitForSelector('.empty');
  assert.equal(await retired.page.evaluate(() => document.documentElement.dataset.claim), 'evicted');
});

test('a #token= link is not taken: a page elsewhere cannot replace the token this browser holds, nor hand it one (security F6)', async (t) => {
  // A browser that holds the token, sent to a #token= link (as a page on another site can do): it keeps its own.
  const held = await tab(t);
  await held.page.goto(app.url);
  await waitOrTell(held.page, '.strip', held.seen);
  await held.page.goto(`${app.base}/#token=${'A'.repeat(32)}`);
  await waitOrTell(held.page, '.strip', held.seen);
  assert.equal(await held.page.evaluate(() => localStorage.getItem('centaur.token')), app.token);
  assert.ok(!(await href(held.page)).includes('token='));
  await held.page.reload();
  await waitOrTell(held.page, '.strip', held.seen);
  // A fresh browser given the real token in a link: nothing is stored, the page stays locked.
  const fresh = await tab(t);
  await fresh.page.goto(`${app.base}/#token=${app.token}`);
  await fresh.page.waitForSelector('.empty');
  assert.equal(await fresh.page.evaluate(() => localStorage.getItem('centaur.token')), null);
  assert.ok(!(await href(fresh.page)).includes('token='));
});

test('rotating the token locks every tab that held the old one', async (t) => {
  const first = await tab(t);
  await first.page.goto(app.url);
  await waitOrTell(first.page, '.strip', first.seen);
  const rotated = await (await fetch(`${app.base}/api/rotate`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json();
  assert.equal(rotated.token, app.token, 'the tower holds the new token');
  await first.page.waitForSelector('.locked', { timeout: 15_000 });
  assert.equal(await first.page.locator('.strip').count(), 0);
  assert.deepEqual((await clients()).alarms.filter((a) => a.what === 'rotated').map((a) => a.by), ['page']);
  // A fresh link lets it in again.
  await first.page.goto(app.url);
  await waitOrTell(first.page, '.strip', first.seen, { timeout: 10_000 });
});
