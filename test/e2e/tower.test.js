// End-to-end: the real server, the real UI, a real browser. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { encodeCwd } from '../../src/demo/fabricate.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

let browser;
let app;
test.before(async () => {
  browser = await launchBrowser();
  app = await runTower({ demo: true, port: 0, quiet: true });
});
test.after(async () => { await browser?.close(); await app?.stop(); });

/** Opens the tower in a fresh browser profile and collects anything that went wrong on the page. */
async function open(url = app.url, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', ...options });
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(url);
  return { page, context, problems: seen.problems, seen };
}

test('the link opens the board, and the token leaves the address bar', async () => {
  const { page, context, problems, seen } = await open();
  await waitOrTell(page, '.strip', seen);
  assert.equal(await page.locator('.strip').count(), 7, 'seven strips are visible; the idle bay stays folded');
  assert.ok(!(await page.evaluate(() => location.href)).includes('token='));
  assert.match(await page.locator('.brief h1').innerText(), /2개가 당신을 기다립니다/);
  assert.deepEqual(problems, []);
  await context.close();
});

test('without the token nothing is shown', async () => {
  const { page, context } = await open(`${app.base}/`);
  await page.waitForSelector('.empty');
  assert.match(await page.locator('.empty').innerText(), /잠겨 있습니다/);
  assert.equal(await page.locator('.strip').count(), 0);
  await context.close();
});

test('sessions that need the human come first and are pulled out of the rack', async () => {
  const { page, context, seen } = await open();
  await waitOrTell(page, '.strip', seen);
  const first = page.locator('.strip').first();
  assert.match(await first.getAttribute('class'), /is-cocked/);
  assert.equal(await page.locator('.strip.is-cocked').count(), 2);
  const [cocked, plain] = await Promise.all([first.boundingBox(), page.locator('.strip:not(.is-cocked)').first().boundingBox()]);
  assert.ok(cocked.x < plain.x, 'a cocked strip sits further left than the others');
  await context.close();
});

test('opening a session shows its intent, where it stands and a story that unfolds on demand', async () => {
  const { page, context, problems } = await open();
  await page.click('.strip:has-text("ts-migration")');
  await page.waitForSelector('.deck h1');
  assert.match(await page.locator('.north-text').innerText(), /checkout의 공개 타입은 바꾸지 않는다/);
  assert.match(await page.locator('.statusline').innerText(), /작업 중[\s\S]*관측/);
  assert.match(await page.locator('.gauges').innerText(), /87%/);
  assert.match(await page.locator('.turn').first().innerText(), /컨텍스트 압축/);
  assert.equal(await page.locator('.items').count(), 0);
  await page.locator('.turn').first().locator('.chip').first().click();
  assert.equal(await page.locator('.items .item').count() >= 1, true);
  await page.click('.tab:has-text("명령")');
  await page.waitForSelector('.tabpanel table');
  assert.match(await page.locator('.tabpanel').innerText(), /npx tsc --noEmit/);
  assert.deepEqual(problems, []);
  await context.close();
});

test('a finished session puts the report right under the intent, with what was actually verified', async () => {
  const { page, context } = await open();
  await page.click('.strip:has-text("data-pipeline")');
  await page.waitForSelector('.report.is-top');
  assert.match(await page.locator('.report.is-top').innerText(), /검증: 검증됨[\s\S]*증분 적재로 전환했습니다/);
  await page.click('.strip:has-text("docs-site")');
  await page.waitForFunction(() => document.querySelector('.report.is-top')?.innerText.includes('수정 후 미검증'));
  await context.close();
});

test('an approval can be denied from the board and the decision reaches the desk', async () => {
  const { page, context } = await open();
  await page.waitForSelector('.approval');
  assert.match(await page.locator('.approval .cmd').innerText(), /git push --force-with-lease origin release\/2\.4/);
  const [pending] = app.desk.pendingApprovals();
  await page.fill('.approval input', 'E2E: 릴리스 브랜치는 건드리지 않는다');
  await page.click('.approval .btn.is-deny');
  await page.waitForFunction(() => !document.querySelector('.approval'));
  const decided = app.desk.getApproval(pending.id);
  assert.deepEqual([decided.decision, decided.note], ['deny', 'E2E: 릴리스 브랜치는 건드리지 않는다']);
  await context.close();
});

test('a directive typed in the deck is queued for that session', async () => {
  const { page, context } = await open();
  await page.click('.strip:has-text("live-charts")');
  await page.waitForSelector('.compose-closed');
  await page.click('.compose-closed');
  await page.fill('.compose textarea', '차트 색 대비부터 확인해줘');
  await page.click('.compose .btn.is-primary');
  await page.waitForSelector('.directives li');
  assert.match(await page.locator('.directives li').innerText(), /차트 색 대비부터 확인해줘[\s\S]*대기 중/);
  const id = await page.evaluate(() => location.hash.split('/')[2]);
  assert.deepEqual(app.desk.listDirectives(id).map((d) => [d.text, d.status]), [['차트 색 대비부터 확인해줘', 'pending']]);
  await context.close();
});

test('marking a report as reviewed clears its unread mark', async () => {
  const { page, context } = await open();
  await page.click('.strip:has-text("data-pipeline")');
  await page.waitForSelector('.deck-actions');
  assert.equal(await page.locator('.strip.is-unread:has-text("data-pipeline")').count(), 1);
  await page.click('.deck-actions .btn:has-text("확인함으로 표시")');
  await page.waitForFunction(() => ![...document.querySelectorAll('.strip.is-unread')].some((el) => el.innerText.includes('data-pipeline')));
  await context.close();
});

test('new transcript records show up on the board without a reload', async () => {
  const { page, context } = await open();
  await page.waitForSelector('.strip:has-text("ci-flake")');
  const entry = [...app.index.entries.values()].find((e) => e.session.cwd === '/work/infra');
  const last = JSON.parse(fs.readFileSync(entry.file, 'utf8').trim().split('\n').at(-1));
  const result = { ...last, type: 'user', uuid: 'e2e-result', parentUuid: last.uuid, timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: last.message.content[0].id, content: '12 passing' }] } };
  const answer = { ...last, uuid: 'e2e-answer', parentUuid: 'e2e-result', timestamp: new Date().toISOString(), message: { ...last.message, id: 'msg_e2e', stop_reason: 'tool_use', content: [{ type: 'text', text: 'E2E 라이브 갱신 확인: healthcheck를 추가했습니다.' }] } };
  fs.appendFileSync(entry.file, `${JSON.stringify(result)}\n${JSON.stringify(answer)}\n`);
  await page.waitForFunction(() => document.querySelector('.rack-pane').innerText.includes('E2E 라이브 갱신 확인'), null, { timeout: 8000 });
  await context.close();
});

test('the interface switches language and theme', async () => {
  const { page, context, seen } = await open();
  await waitOrTell(page, '.strip', seen);
  await page.click('button.ghost:has-text("EN")');
  await page.waitForFunction(() => document.querySelector('.tally').innerText.includes('Needs you'));
  assert.match(await page.locator('.brief h1').innerText(), /waiting for you|to review|working|quiet/);
  // The brightness is in the head's view (D97): dark, then light, each unlike the other.
  await page.click('.view-btn');
  await page.locator('.view-menu input[value="dark"]').check();
  const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.locator('.view-menu input[value="light"]').check();
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), dark);
  await context.close();
});

test('the board fits a phone without sideways scrolling', async () => {
  const { page, context, seen } = await open(app.url, { viewport: { width: 390, height: 800 } });
  await waitOrTell(page, '.strip', seen);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await context.close();
});

test('a snapshot opens from disk with no server, no network and no script blocked', async () => {
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  const page = await context.newPage();
  const seen = watchPage(page);
  const { problems } = seen;
  const requests = [];
  page.on('request', (r) => { if (!r.url().startsWith('data:')) requests.push(r.url()); });
  await page.goto(pathToFileURL(file).href);
  await waitOrTell(page, '.strip', seen);
  assert.match(await page.locator('.banner').innerText(), /스냅샷/);
  await page.click('.strip:has-text("ts-migration")');
  await page.waitForSelector('.deck h1');
  assert.equal(await page.locator('.compose, .compose-closed').count(), 0, 'a snapshot offers no way to intervene');
  assert.deepEqual(problems, []);
  assert.deepEqual(requests, [pathToFileURL(file).href]);
  await context.close();
});

test('a snapshot leaves the scroll place of a reload to the browser, which the tower\'s page takes from it', async () => {
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const { page, context, problems, seen } = await open(pathToFileURL(file).href, { viewport: { width: 1280, height: 600 } });
  await waitOrTell(page, '.strip', seen);
  assert.equal(await page.evaluate(() => history.scrollRestoration), 'auto');
  assert.deepEqual(problems, []);
  await context.close();
  const live = await open(app.url);
  await waitOrTell(live.page, '.strip', live.seen);
  assert.equal(await live.page.evaluate(() => history.scrollRestoration), 'manual');
  assert.deepEqual(live.problems, []);
  await live.context.close();
});

test('another search starts at the top of its results, by an address typed in and by Back', async () => {
  const { page, context, problems, seen } = await open(app.url, { viewport: { width: 1280, height: 420 } });
  await waitOrTell(page, '.strip', seen);
  const shown = (q) => page.waitForFunction((v) => document.querySelector('.results .result') && document.querySelector('.pane-h').textContent.includes(v), q);
  const down = () => page.evaluate(() => { window.scrollTo(0, 300); return Math.round(scrollY); });
  // The new search is drawn first and the page goes up right after it.
  const atTop = (what) => page.waitForFunction(() => scrollY === 0, null, { timeout: 5000 }).catch(() => assert.fail(`${what}: the page stayed down`));
  await page.evaluate(() => { location.hash = '#/search/test'; });
  await shown('test');
  assert.ok(await down() > 100, 'the page is longer than the window');
  // The heading says the new words a moment before their results come: the page is scrolled over those, not the old ones.
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/search' && new URL(r.url()).searchParams.get('q') === 'npm');
  await page.evaluate(() => { location.hash = '#/search/npm'; });
  await (await answered).finished();
  await shown('npm');
  await atTop('the next search');
  assert.ok(await down() > 100, 'the page is longer than the window');
  await page.goBack();
  await shown('test');
  await atTop('the one before it, by Back');
  assert.deepEqual(problems, []);
  await context.close();
});

test('a snapshot fragment works inside a host page that does not pass the address hash along', async () => {
  const file = path.join(tmpDir('centaur-snap-'), 'host.html');
  const fragment = renderSnapshot(await buildSnapshot(app.index), undefined, { fragment: true });
  // A host shell like the one a page-hosting service wraps around the fragment, with hash changes disabled.
  const guard = '<script>Object.defineProperty(window, "onhashchange", { set() {}, get() { return null; } }); window.addEventListener = new Proxy(window.addEventListener, { apply(t, self, args) { if (args[0] !== "hashchange") return Reflect.apply(t, self, args); } });</script>';
  fs.writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8">${guard}</head><body>${fragment}</body></html>`);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'ko-KR' });
  const page = await context.newPage();
  const seen = watchPage(page);
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(pathToFileURL(file).href);
  await waitOrTell(page, '.strip', seen);
  await page.click('.strip:has-text("ts-migration")');
  await page.waitForSelector('.deck h1');
  assert.match(await page.locator('.deck h1').innerText(), /TypeScript/);
  await page.click('.top a:has-text("타임라인")');
  await page.waitForSelector('.lanes');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.brief h1');
  assert.deepEqual(problems, []);
  await context.close();
});

test('the tower process does not write the access token into its state directory; the browser keeps it in its own storage for the origin', async () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
  const leaked = walk(app.state.home).filter((f) => fs.readFileSync(f, 'utf8').includes(app.token));
  assert.deepEqual(leaked, []);
  assert.ok(encodeCwd('/work/infra'));
  // Where it does live: the page's origin-scoped storage (which the browser persists in its profile), not a cookie.
  const { page, context, seen } = await open();
  await waitOrTell(page, '.strip', seen);
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.token')), app.token);
  assert.deepEqual(await context.cookies(), []);
  await context.close();
});
