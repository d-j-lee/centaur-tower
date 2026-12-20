// End-to-end: the gate's card after its wait, and the page's word when hooks skipped the tower. When the hook stops waiting
// (withdrawn, note "timeout") the card stays in the band, closed, with the wait's real length — "No decision here within
// 20s." — and what became of the request: the terminal's permission prompt, or, in a headless session, a denial for want
// of a terminal (band.test.js has the rest: every deck, no trace beside it, Close). Such cards take no card place of a
// request still waiting, and of several only the last to leave stays a card, the rest one line (V2-1) — never the one the
// human's focus is in, which stays a card where it is (C4). The countdown is in the alarm colour only in the last half of
// the wait, at most its last 30 s. While the tower's health says hooks skipped it (health.hooks.unanswered), a banner says
// from when and what that did to gated commands; Close puts that one away.
// Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTower } from '../../src/cli/tower.js';
import { t as word, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passOn, bodyOf } from './browser.js';

const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const PUSH = { sessionId: DEMO(4), command: 'git push --force origin main', rule: 'force-push', cwd: '/work/infra' };

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });
test.afterEach(() => setLang('ko'));

/** A demo tower with nothing waiting at the gate, stopped when the test ends. */
async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  for (const a of app.desk.pendingApprovals()) app.desk.withdrawApproval(a.id, 'test');
  return app;
}

/**
 * A page on the tower. `fx.headless`: the sessions the board says are headless; `fx.unanswered`: what the health says of
 * hooks that skipped the tower (undefined: the health as the tower gives it).
 */
async function open(t, app, { locale = 'ko-KR', fx = {} } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.route((u) => u.pathname === '/api/overview', async (route) => {
    const response = await passOn(route);
    const body = response && await bodyOf(response, route);
    if (!body) return;
    const sessions = (body.sessions ?? []).map((s) => (fx.headless?.has(s.id) ? { ...s, headless: true } : s));
    await route.fulfill({ response, json: { ...body, sessions } });
  });
  await page.route((u) => u.pathname === '/api/health', async (route) => {
    const response = await passOn(route);
    const body = response && await bodyOf(response, route);
    if (!body) return;
    await route.fulfill({ response, json: fx.unanswered === undefined ? body : { ...body, hooks: { ...(body.hooks ?? {}), unanswered: fx.unanswered } } });
  });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, problems: seen.problems };
}

function ask(app, request) {
  const a = app.desk.requestApproval({ tool: 'Bash', segment: request.command, why: '', ...request });
  app.tower.broadcast('approval', { id: a.id, sessionId: a.sessionId });
  app.tower.broadcast('change', { ids: [a.sessionId] });
  return a;
}
function withdraw(app, a, why) {
  app.desk.withdrawApproval(a.id, why);
  app.tower.broadcast('change', { ids: [a.sessionId] });
}
const ready = (page, a) => page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary:not([disabled]):not([aria-disabled="true"])`).waitFor();
const goneText = (page, a, want) => page.waitForFunction(([id, text]) => document.querySelector(`.approval[data-approval="${id}"] .approval-gone p`)?.textContent === text, [a.id, want]);

test('after a 20 s wait the card says, in English, that there was no decision here within 20s and the session went back to its terminal\'s permission prompt; a headless session\'s, that it was denied with no terminal (ko too)', async (t) => {
  const app = await start(t);
  const fx = { headless: new Set([DEMO(2)]) };
  const en = await open(t, app, { locale: 'en-US', fx });
  const a = ask(app, { ...PUSH, timeoutSec: 20 });
  await ready(en.page, a);
  withdraw(app, a, 'timeout');
  await goneText(en.page, a, 'No decision here within 20s. The session stopped waiting and went back to the permission prompt in its terminal.');
  const h = ask(app, { ...PUSH, sessionId: DEMO(2), timeoutSec: 45 });
  await ready(en.page, h);
  withdraw(app, h, 'timeout');
  await goneText(en.page, h, 'No decision here within 45s. The hook stopped waiting, and with no terminal to ask in (a headless session) it was denied.');
  assert.deepEqual(en.problems, []);

  const ko = await open(t, app, { fx });
  const b = ask(app, { ...PUSH, sessionId: DEMO(2), timeoutSec: 30 });
  await ready(ko.page, b);
  withdraw(app, b, 'timeout');
  await goneText(ko.page, b, `${word('approval.left', { s: 30 })} ${word('approval.was.headless.denied')}`);
  // A page opened after they left keeps none of them: only what it saw leave stays.
  assert.equal(await ko.page.locator(`.approval[data-approval="${a.id}"], .approval[data-approval="${h.id}"]`).count(), 0);
  assert.deepEqual(ko.problems, []);
});

test('closed cards take no card place of a waiting request (V2-1): after five waits ran out a new request is a card with Allow, the last to leave stays a closed card and the rest are one line; the band stays low; Close puts the line away, Show unfolds it', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app, { locale: 'en-US' });
  const sids = [1, 2, 3, 4, 5, 6, 7, 8].map(DEMO);
  const asked = [];
  for (let i = 0; i < 5; i += 1) {
    const a = ask(app, { ...PUSH, sessionId: sids[i], command: `git push --force origin b${i}`, timeoutSec: 20 });
    await ready(page, a);
    asked.push(a);
  }
  for (const a of asked) withdraw(app, a, 'timeout');
  const six = ask(app, { ...PUSH, sessionId: sids[5], command: 'git push --force origin six', timeoutSec: 20 });
  await ready(page, six);
  const line = page.locator('.dock .approval-waited');
  await page.waitForFunction(() => document.querySelector('.dock .approval-waited')?.firstChild?.textContent.trim() === '4 more request(s) whose wait ran out');
  const seen = await page.evaluate((id) => {
    const band = document.querySelector('.dock').getBoundingClientRect();
    const body = document.querySelector('.dock-body').getBoundingClientRect();
    const allow = document.querySelector(`.approval[data-approval="${id}"] .btn.is-primary`).getBoundingClientRect();
    return {
      closed: [...document.querySelectorAll('.dock .approval[data-approval]')].filter((c) => c.querySelector('.approval-gone')).map((c) => c.dataset.approval),
      rows: document.querySelectorAll('.approval-row').length,
      band: Math.round(band.height), viewport: window.innerHeight,
      allowInSight: allow.top >= body.top && allow.bottom <= body.bottom,
    };
  }, six.id);
  assert.deepEqual(seen.closed, [asked[4].id], 'one closed card: the last to leave');
  assert.equal(seen.rows, 0, 'the new request is not a row');
  assert.ok(seen.allowInSight, 'its Allow is in sight without scrolling the band');
  // On 0.5.3 before this the five closed cards kept the places: the new request was a row without Allow, the band 509 px of 900.
  assert.ok(seen.band <= seen.viewport * 0.4, `the band stays low: ${seen.band} px of ${seen.viewport}`);
  // Close puts away what the line stands for, and only that: the closed card and the waiting request stay.
  await line.locator('button', { hasText: 'Close' }).click();
  await page.waitForFunction(() => !document.querySelector('.dock .approval-waited'));
  assert.equal(await page.locator('.dock .approval .approval-gone').count(), 1);
  await page.waitForFunction((id) => document.activeElement?.closest('.approval')?.dataset.approval === id, asked[4].id); // the focus goes to the card that stays, never to nothing
  await ready(page, six);
  // The human goes back to the board: the focus leaves the closed card (one the focus is in does not fold, C4 — the next test).
  await page.locator('.strip').first().focus();
  // Two more waits run out: the last to leave is the closed card, the two before it the line; Show makes them cards again.
  const more = [ask(app, { ...PUSH, sessionId: sids[6], command: 'git push --force origin b6', timeoutSec: 20 }), ask(app, { ...PUSH, sessionId: sids[7], command: 'git push --force origin b7', timeoutSec: 20 })];
  for (const a of more) await ready(page, a);
  for (const a of more) withdraw(app, a, 'timeout');
  await page.waitForFunction(() => document.querySelector('.dock .approval-waited')?.firstChild?.textContent.trim() === '2 more request(s) whose wait ran out');
  const bandNow = Math.round((await page.locator('.dock').boundingBox()).height);
  assert.ok(Math.abs(bandNow - seen.band) <= 2, `two closed cards in the line take the band the room four did: ${seen.band} px with four, ${bandNow} px with two`);
  await line.locator('button', { hasText: 'Show' }).click();
  await page.waitForFunction(() => !document.querySelector('.dock .approval-waited') && document.querySelectorAll('.dock .approval .approval-gone').length === 3);
  await page.waitForFunction((id) => document.activeElement?.closest('.approval')?.dataset.approval === id, asked[4].id); // to the first of those unfolded
  await ready(page, six);
  assert.deepEqual(problems, []);
});

test('a closed card the human\'s focus is in does not fold when another card\'s wait runs out (C4): the focus stays on its Close, and the card stays once they tab on', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app, { locale: 'en-US' });
  const asked = [];
  for (const [i, name] of ['A', 'LIVE', 'B'].entries()) {
    const a = ask(app, { ...PUSH, sessionId: DEMO(i + 1), command: `git push --force origin ${name}`, timeoutSec: 20 });
    await ready(page, a); // one by one, so that the band opens on the first and stays open
    asked.push(a);
  }
  const [A, L, B] = asked;
  // The card says the wait ran out once the tower's record came: the drawing that puts it among the cards kept after their wait.
  const said = 'No decision here within 20s. The session stopped waiting and went back to the permission prompt in its terminal.';
  withdraw(app, A, 'timeout');
  await goneText(page, A, said);
  const close = page.locator(`.approval[data-approval="${A.id}"] .approval-gone .btn`).first();
  await close.focus();
  const where = () => page.evaluate(() => ({
    focus: document.activeElement?.closest('.approval')?.dataset.approval ?? null,
    onClose: !!document.activeElement?.closest('.approval-gone'),
    closed: [...document.querySelectorAll('.dock .approval[data-approval]')].filter((c) => c.querySelector('.approval-gone')).map((c) => c.dataset.approval),
    line: document.querySelector('.dock .approval-waited')?.firstChild?.textContent.trim() ?? null,
  }));
  // B left after A, so B is the closed card that stays by the rule; A holds the focus and stays too, where it is.
  withdraw(app, B, 'timeout');
  await goneText(page, B, said); // the drawing that would fold A
  await page.waitForTimeout(1200); // and a drawing of the page's clock after it
  // On 0.5.3 before this A folded into the line under the human's hand and the focus went to the live card's command.
  assert.deepEqual(await where(), { focus: A.id, onClose: true, closed: [A.id, B.id], line: null });
  // The human tabs on: A stays a card, as one they unfolded, and nothing moves behind them.
  await page.keyboard.press('Tab');
  await page.waitForFunction((id) => document.activeElement?.closest('.approval')?.dataset.approval !== id, A.id);
  await page.waitForTimeout(1500);
  assert.deepEqual((await where()).closed, [A.id, B.id]);
  await ready(page, L);
  assert.deepEqual(problems, []);
});

test('a card the tower settled any other way while it was on screen goes as before: an ended turn, a decision from another page', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app);
  const a = ask(app, PUSH);
  const b = ask(app, { ...PUSH, sessionId: DEMO(2) });
  await ready(page, a);
  await ready(page, b);
  withdraw(app, a, 'ended');
  app.desk.decideApproval(b.id, 'deny', '', { by: 'other tab' });
  app.tower.broadcast('change', { ids: [b.sessionId] });
  await page.waitForFunction(([x, y]) => !document.querySelector(`.approval[data-approval="${x}"]`) && !document.querySelector(`.approval[data-approval="${y}"]`), [a.id, b.id]);
  assert.equal(await page.locator('.approval-gone').count(), 0);
  assert.deepEqual(problems, []);
});

test('the countdown is in the alarm colour only in the last half of the wait (at most its last 30 s)', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app);
  const long = ask(app, { ...PUSH, sessionId: DEMO(2), timeoutSec: 120 });
  const short = ask(app, { ...PUSH, timeoutSec: 8 });
  await ready(page, long);
  await ready(page, short);
  const clock = (a) => page.locator(`.approval[data-approval="${a.id}"] .approval-clock`);
  assert.doesNotMatch(await clock(long).getAttribute('class'), /is-short/, '120 s: not before its last 30 s');
  const early = await clock(short).evaluate((el) => ({ short: el.classList.contains('is-short'), text: el.textContent }));
  assert.equal(early.short, false, `8 s: not in its first half (${early.text})`);
  await page.waitForFunction((id) => document.querySelector(`.approval[data-approval="${id}"] .approval-clock`)?.classList.contains('is-short'), short.id, { timeout: 8000 });
  const left = Number(/0:0(\d)/.exec(await clock(short).innerText())?.[1]);
  assert.ok(left <= 4, `alarm with ${left} s of 8 left`);
  withdraw(app, long, 'test');
  withdraw(app, short, 'test');
  assert.deepEqual(problems, []);
});

test('while the health says hooks skipped the tower, a banner says from when and that gated commands asked in the terminal; Close puts it away, and a health that says null shows none', async (t) => {
  const app = await start(t);
  const at = Date.now() - 4000;
  const fx = { unanswered: { at, cause: 'approval' } };
  const { page, problems } = await open(t, app, { locale: 'en-US', fx });
  const banner = page.locator('.banner.is-skipped');
  await banner.waitFor();
  const hms = await page.evaluate((ms) => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'); }, at);
  assert.equal(await banner.evaluate((el) => el.firstChild.textContent.trim()), `Hooks skipped this tower for 15 s from ${hms}: it did not answer in time; gated commands asked in the terminal, and stops and directives did not reach the sessions.`);
  await banner.locator('button').click();
  await page.waitForFunction(() => !document.querySelector('.banner.is-skipped'));
  // A stop check that timed out: the banner does not say gated commands asked in the terminal.
  fx.unanswered = { at: at + 1000, cause: 'control' };
  await page.reload();
  await banner.waitFor();
  assert.doesNotMatch(await banner.innerText(), /gated commands/);
  fx.unanswered = null;
  await page.reload();
  await page.locator('.strip').first().waitFor();
  await page.waitForTimeout(300);
  assert.equal(await banner.count(), 0);
  assert.deepEqual(problems, []);
});
