// End-to-end: desktop notifications are the human's choice. The page asks the browser for permission only when the
// toggle in the connection sheet is pressed; then, while the tab is hidden, a session that starts waiting for the
// human (a level-3 signal) is notified once, and one that does so while the tab is in view is not. A hidden tab does not
// tell the tower it is watching: a notification is not presence. The browser's Notification and the tab's visibility
// are stand-ins put in place before the page loads. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

const ID = (n) => `b00000${n}0-de00-4000-8000-0000000000${n}${n}`;

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** Stand-ins: a Notification that records what it was asked, and a visibility the test sets (window.__hide(true)). */
const STANDINS = () => {
  window.__asked = 0;
  window.__shown = [];
  window.__presence = 0;
  let hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  window.__hide = (on) => { hidden = on; document.dispatchEvent(new Event('visibilitychange')); };
  class FakeNotification {
    constructor(title, options = {}) { window.__shown.push({ title, body: options.body ?? '', tag: options.tag ?? '' }); this.onclick = null; }
    close() {}
    static requestPermission() { window.__asked += 1; FakeNotification.permission = 'granted'; return Promise.resolve('granted'); }
  }
  FakeNotification.permission = 'default';
  window.Notification = FakeNotification;
  const fetchWas = window.fetch;
  window.fetch = (input, init) => {
    if (String(input?.url ?? input).includes('api/presence')) window.__presence += 1;
    return fetchWas(input, init);
  };
};

// A session that is working by its tail: its last record must stay well inside the 120 s in which a tail counts as
// recent (TIMING.activeMs). Two minutes ago left 0.9 s, which a slow Windows runner spent before the tower first looked.
const working = (n) => new FakeSession({ id: ID(n), cwd: `/work/notify-${n}`, start: Date.now() - 20_000, branch: `n${n}` })
  .prompt('배포 스크립트를 고쳐줘').say('스크립트를 고칩니다.');

const approval = (app, sessionId, command) => fetch(`${app.base}/hook/approval`, {
  method: 'POST', headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId, tool: 'Bash', command, segment: command, rule: 'force-push', why: 'e2e', timeoutSec: 300 }),
}).then((r) => r.json());
/** The tower hears that someone watches (the hidden tab does not say so): its gate files requests only then. */
const beat = (app) => fetch(`${app.base}/api/presence`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: '{}' });

test('notifications: permission is asked only on the toggle; a new needs-you while hidden is notified once, never while in view, and is not presence', async (t) => {
  const root = tmpDir('centaur-claude-');
  const a = working(1);
  const b = working(2);
  writeTree(root, [a, b]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(10_000);
  await context.addInitScript(STANDINS);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__asked), 0, 'nothing is asked when the page opens');

  await page.click('.top-clients');
  await page.waitForSelector('.clients .nf-toggle');
  assert.equal(await page.evaluate(() => window.__asked), 0, 'nor when the sheet opens');
  await page.click('.clients .nf-toggle');
  await page.waitForFunction(() => window.__asked === 1);
  await page.waitForSelector('.clients .nf-toggle[aria-pressed="true"]');
  await page.keyboard.press('Escape');

  // Hidden: no more presence from this tab. A session starts waiting for the human: one notification.
  await page.evaluate(() => window.__hide(true));
  const presenceAtHide = await page.evaluate(() => window.__presence);
  await beat(app);
  assert.equal((await approval(app, a.id, 'git push --force origin release')).watching, true);
  await page.waitForFunction(() => window.__shown.length === 1, null, { timeout: 15_000 });
  const [shown] = await page.evaluate(() => window.__shown);
  assert.match(shown.title, /notify-1/);
  assert.match(shown.body, /승인 대기/);
  assert.ok(!shown.body.includes('git push'), 'no command or transcript text goes into a notification');
  // The board is read again (a change, the slow tick): still one notification for that one session.
  await beat(app);
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => window.__shown.length), 1);
  assert.equal(await page.evaluate(() => window.__presence), presenceAtHide, 'a hidden tab beats no presence, notified or not');

  // In view: a new needs-you is on the board, not in a notification.
  await page.evaluate(() => window.__hide(false));
  await beat(app);
  assert.equal((await approval(app, b.id, 'git push --force origin main')).watching, true);
  await page.waitForFunction(() => document.querySelectorAll('.dock .approval, .approval').length >= 2 || document.querySelector('.dock-count')?.innerText === '2');
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => window.__shown.length), 1);
  assert.deepEqual(seen.problems, []);
});
