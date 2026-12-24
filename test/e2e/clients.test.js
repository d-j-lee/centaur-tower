// End-to-end: the connection sheet. It says who the tower takes this tab for and who watches; it lists the terminals
// let in, each with its own "끊기", and the door's alarms; it makes a terminal ticket that is shown this once, with a
// countdown and a copy button; and "모두 끊고 새 토큰", behind a confirmation, cuts off other browsers and every terminal
// while this tab, and the other tabs of its browser profile, go on. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTower } from '../../src/cli/tower.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function demo(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/** A tab in a browser profile of its own (its own stored token), let in with a fresh link. */
async function tab(t, app, { ignore = null } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  const seen = watchPage(page, { ignore });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, context, seen };
}

async function sheet(page) {
  await page.click('.top-clients');
  await page.waitForSelector('.clients[role="dialog"]');
}

test('the sheet says who this tab is; a terminal ticket is shown once, with a countdown and a copy button', async (t) => {
  const app = await demo(t);
  const { page, context, seen } = await tab(t, app);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.base });
  await sheet(page);
  await page.waitForSelector('.clients .cl-tab');
  // The heading is drawn at once; who this tab is comes with the tower's health, a moment later. Reading before it
  // came failed once on a CI runner (main 6d5b21c), with the section showing only its heading and the alert switch.
  await page.waitForFunction(() => /page/.test(document.querySelector('.clients .cl-tab')?.innerText ?? ''), null, { timeout: 5000 });
  assert.match(await page.locator('.clients .cl-tab').innerText(), /이 탭/);
  assert.match(await page.locator('.clients .cl-tab').innerText(), /page/);

  await page.fill('.clients input.cl-label', '노트북 터미널');
  await page.click('.clients .cl-mint');
  await page.waitForSelector('.clients .cl-ticket code');
  const ticket = (await page.locator('.clients .cl-ticket code').innerText()).trim();
  assert.match(ticket, /^[A-Za-z0-9_-]{20,}$/);
  assert.match(await page.locator('.clients .cl-left').innerText(), /\d+:\d{2} 남음/);
  const before = await page.locator('.clients .cl-left').innerText();
  await page.waitForFunction((was) => document.querySelector('.clients .cl-left')?.innerText !== was, before, { timeout: 5000 });
  await page.click('.clients .cl-ticket .cl-copy');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), ticket);
  assert.ok(app.auth.waitingTickets().some((x) => x.kind === 'terminal' && x.label === '노트북 터미널'));

  // Closed and opened again: the ticket is not shown again, only that one waits.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.clients'));
  await sheet(page);
  await page.waitForSelector('.clients table');
  assert.equal(await page.locator('.clients .cl-ticket code').count(), 0);
  assert.ok(!(await page.locator('.clients').innerText()).includes(ticket));
  assert.deepEqual(seen.problems, []);
});

test('a terminal let in with a ticket is listed, and after "끊기" its next request is refused with 401', async (t) => {
  const app = await demo(t);
  const { page, seen } = await tab(t, app);
  await sheet(page);
  await page.fill('.clients input.cl-label', '원격 터미널');
  await page.click('.clients .cl-mint');
  const ticket = (await page.locator('.clients .cl-ticket code').innerText()).trim();
  const claimed = await (await fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket, 'content-type': 'application/json' }, body: '{}' })).json();
  assert.ok(claimed.credential, JSON.stringify(claimed));
  const asTerminal = () => fetch(`${app.base}/api/overview`, { headers: { 'x-centaur-client': claimed.credential } });
  assert.equal((await asTerminal()).status, 200);

  await page.keyboard.press('Escape');
  await sheet(page);
  const row = page.locator('.clients tr[data-client]', { hasText: '원격 터미널' });
  await row.waitFor();
  assert.match(await row.innerText(), /터미널/);
  await row.locator('.cl-revoke').click();
  await page.waitForFunction(() => ![...document.querySelectorAll('.clients tr[data-client]')].some((r) => r.innerText.includes('원격 터미널')));
  assert.equal((await asTerminal()).status, 401);
  assert.deepEqual(seen.problems, []);
});

test('"모두 끊고 새 토큰" asks first; then a tab of another browser locks and this one goes on with the new token', async (t) => {
  const app = await demo(t);
  const other = await tab(t, app);
  const { page, seen } = await tab(t, app);
  const old = app.token;
  await sheet(page);
  await page.click('.clients .cl-rotate');
  assert.equal(app.token, old, 'nothing happens before the confirmation');
  await page.click('.clients .cl-rotate-yes');
  await page.waitForSelector('.clients .cl-rotated');
  assert.notEqual(app.token, old);
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.token')), app.token, 'this tab holds the new token');
  await other.page.waitForSelector('.locked', { timeout: 15_000 });
  // This tab is not locked: it reads the board again with the new token.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(3500);
  assert.equal(await page.locator('.locked').count(), 0);
  await page.evaluate(() => { location.hash = '#/timeline'; });
  await page.waitForSelector('.lanes, .timeline, .empty');
  assert.equal(await page.locator('.strip').count() > 0, true);
  assert.deepEqual(seen.problems, []);
});

test('"모두 끊고 새 토큰" says what happens: tabs at this same address carry on with the new token, another browser and every terminal are cut off', async (t) => {
  const app = await demo(t);
  const elsewhere = await tab(t, app);                              // another browser profile
  const { page, context, seen } = await tab(t, app);
  const twin = await context.newPage();                             // a second tab of the same profile: the token is stored for both
  const twinSeen = watchPage(twin);
  await twin.goto(`${app.base}/`);
  await waitOrTell(twin, '.strip', twinSeen);
  const minted = await (await fetch(`${app.base}/api/tickets`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json', origin: app.base }, body: JSON.stringify({ kind: 'terminal', label: '터미널' }) })).json();
  const claimed = await (await fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': minted.ticket, 'content-type': 'application/json' }, body: '{}' })).json();
  const asTerminal = () => fetch(`${app.base}/api/overview`, { headers: { 'x-centaur-client': claimed.credential } });
  assert.equal((await asTerminal()).status, 200);

  await sheet(page);
  await page.click('.clients .cl-rotate');
  const asked = await page.locator('.clients .cl-rotate-box').innerText();
  assert.match(asked, /다른 브라우저와 모든 터미널이 끊기/, asked);
  assert.match(asked, /같은 주소로 연 다른 탭은[^.]*새 토큰으로 이어/, asked);
  assert.doesNotMatch(asked, /프로필/, 'the token is kept per address, not per browser profile (B-L7)');
  await page.click('.clients .cl-rotate-yes');
  await page.waitForSelector('.clients .cl-rotated');
  const done = await page.locator('.clients .cl-rotated').innerText();
  assert.match(done, /같은 주소로 연 다른 탭은 새 토큰으로 이어/, done);
  assert.match(done, /다른 브라우저[^.]*터미널은[^.]*다시 들어와야/, done);
  assert.doesNotMatch(done, /프로필/, done);

  // What it said is what happened.
  await elsewhere.page.waitForSelector('.locked', { timeout: 15_000 });
  assert.equal((await asTerminal()).status, 401, 'the terminal credential is cut off');
  await twin.waitForFunction(() => !document.querySelector('.live')?.classList.contains('is-off'), null, { timeout: 15_000 });
  await twin.waitForTimeout(3500);                                  // past the stream's retry: it came back with the new token
  assert.equal(await twin.locator('.locked').count(), 0, 'the other tab of this browser is not locked');
  assert.equal(await twin.evaluate(() => localStorage.getItem('centaur.token')), app.token);
  assert.ok(!(await twin.locator('.live').getAttribute('class')).includes('is-off'), 'and it is live');
  assert.deepEqual(seen.problems, []);
});

test('what this tower reads — where it looks, its sessions and those archived, the sessions where hooks were seen, the record kinds it does not know — is said in the sheet, always; the briefing says none of it while nothing needs doing (D100)', async (t) => {
  const app = await demo(t);
  const { page, seen } = await tab(t, app);
  await page.waitForSelector('.brief h1');
  await page.waitForTimeout(300);
  const brief = await page.locator('.brief').innerText();
  for (const said of ['감시 중', '모든 레코드 종류를 압니다', '훅이 보인 세션']) assert.ok(!brief.includes(said), `the briefing does not say "${said}"`);
  await sheet(page);
  await page.waitForSelector('.clients .cl-reads');
  const reads = await page.locator('.clients .cl-reads').innerText();
  const health = await (await fetch(`${app.base}/api/health`, { headers: { 'x-centaur-token': app.token } })).json();
  assert.match(reads, /감시 중 /);
  for (const r of health.roots) assert.ok(reads.includes(r.root), r.root);
  assert.ok(reads.includes(`세션 ${health.sessions}개 · 보관 ${health.archived}개 · 훅이 보인 세션 ${health.hooked}개`), reads);
  assert.match(reads, Object.keys(health.drift ?? {}).length ? /이 판이 모르는 레코드 종류: / : /모든 레코드 종류를 압니다/);
  const heads = await page.locator('.clients h3').allInnerTexts();
  assert.ok(heads.includes('이 관제탑이 읽는 곳'), heads.join(' | '));
  assert.deepEqual(seen.problems, []);
});
