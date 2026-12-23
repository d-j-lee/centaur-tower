// End-to-end: what the page says of two accounts and of what followed the human's decisions, on the real tower and in a
// real browser. Two config folders are two accounts: the head names the stopped one in no more room than one account
// takes, and the sessions one usage limit stopped share a row of the queue while every count stays a count of sessions.
// The ledger says how the call the human allowed ended, as it ends, and what stands in the record after a directive; the
// words are web/js/words.js's and web/js/ledger.js's. The second account is these tests' alone (runTower demoAccounts):
// everybody else's demo has one. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTower } from '../../src/cli/tower.js';
import { intakeOf } from '../../src/core/intake.js';
import { writeIntake } from '../../src/store/intake.js';
import { setLang, t as word } from '../../web/js/i18n.js';
import { STATE_GLYPH, clockAt } from '../../web/js/words.js';
import { afterWords, cameWords } from '../../web/js/ledger.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passEdited } from './browser.js';

/** The id of the n-th demo session (see src/demo/scenarios.js); 12 and 13 are the second account's. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const HOUR = 3600_000;
const flat = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();

let browser;
test.before(async () => { browser = await launchBrowser(); setLang('ko'); });
test.after(async () => { await browser?.close(); });

const start = async (t, demoAccounts) => { const app = await runTower({ demo: true, port: 0, quiet: true, demoAccounts }); t.after(() => app.stop()); return app; };

/** A page on the demo tower. `edit(path, body)` may change what the tower answered before the page reads it (passEdited). */
async function open(t, app, { width = 1366, height = 900, edit = null, locale = 'ko-KR' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  if (edit) await page.route((u) => u.pathname.startsWith('/api/') && !u.pathname.endsWith('/stream'), (route) => passEdited(route, edit));
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, problems: seen.problems };
}

async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow .trow'), id);
}

/** The open deck's ledger (`D`), once its first row is drawn. */
async function ledger(page) {
  await page.keyboard.press('D');
  await page.locator('.flow-ledger li').first().waitFor();
}

const get = async (app, p) => (await fetch(`${app.base}${p}`, { headers: { 'x-centaur-token': app.token } })).json();

test('two accounts take no more room in the head than one account with the same stop, at 1024, 1366 and 1600', { timeout: 60_000 }, async (t) => {
  const two = await start(t, 2);
  const one = await start(t, 1);
  // The first account's limits, as its status line reports them: the title has a line for an account something is known of.
  const now = Date.now();
  const used = { five_hour: { used_percentage: 12, resets_at: Math.floor((now + 2 * HOUR) / 1000) }, seven_day: { used_percentage: 20, resets_at: Math.floor((now + 50 * HOUR) / 1000) } };
  assert.equal(writeIntake(two.state, DEMO(1), intakeOf({ session_id: DEMO(1), rate_limits: used }, { at: now }).record, { now }), 'written');
  await two.index.scan();
  const { account, accounts } = await get(two, '/api/overview');
  const { stopped } = account;
  assert.deepEqual(accounts.map((a) => [a.folder, !!a.stopped, !!a.intake]), [['claude-work', true, false], ['claude', false, true]]);
  const edit = (path, body) => (path === '/api/overview' ? { ...body, account: { ...body.account, stopped } } : null);
  for (const width of [1024, 1366, 1600]) {
    const seen = {};
    for (const [what, app, o] of [['two', two, {}], ['one', one, { edit }]]) {
      const { page, problems } = await open(t, app, { width, ...o });
      const band = page.locator('.top .account-band');
      await band.locator('.is-red').first().waitFor();
      seen[what] = { height: (await page.locator('.top').boundingBox()).height, text: flat(await band.textContent()), title: await band.getAttribute('title') };
      assert.deepEqual(problems, []);
      await page.close();
    }
    const said = word('sig.rate_limited.until', { at: clockAt(stopped.resetsAt, Date.now()) });
    assert.equal(said, `사용 한도로 멈춤 · ${clockAt(stopped.resetsAt, Date.now())}에 풀림`);
    assert.equal(seen.two.height, seen.one.height, `${width}: ${JSON.stringify(seen)}`);
    assert.ok(seen.two.text.startsWith(`claude-work: ${said}`), `${width}: ${seen.two.text}`);
    assert.ok(seen.one.text.startsWith(said) && !seen.one.text.includes('claude'), `${width}: ${seen.one.text}`);
    assert.deepEqual(seen.two.title.split('\n').map((line) => line.split(':')[0]), ['claude-work', 'claude'], `${width}: a line for each account: ${seen.two.title}`);
  }
});

test('sessions one limit stopped share one queue row; it opens by pointer and by keyboard, and every count stays a count of sessions', { timeout: 60_000 }, async (t) => {
  const app = await start(t, 2);
  const { sessions } = await get(app, '/api/overview');
  const { page, problems } = await open(t, app);
  const kept = () => page.evaluate(() => [Object.keys(localStorage).sort(), Object.keys(sessionStorage).sort()]);
  const before = await kept();
  const row = page.locator('.brief .queue .queue-item').filter({ hasText: word('brief.limit.n', { n: 2 }) });
  const members = page.locator('.brief .queue .queue-item.is-member');
  const button = row.locator('button');
  const state = async () => [await button.getAttribute('aria-expanded'), (await button.innerText()).trim(), await members.count()];
  await row.waitFor();
  assert.equal(await row.count(), 1);
  const said = flat(await row.innerText());
  for (const part of ['세션 2개', 'invoice-sync', 'macro-search', 'claude-work', '5시간 한도']) assert.ok(said.includes(part), `${part}: ${said}`);
  assert.equal(await row.locator('a.btn').count(), 0, 'a row of two sessions opens neither');
  assert.deepEqual(await state(), ['false', '펼치기', 0]);

  // Folded, every count and every other list is of sessions.
  for (const n of [12, 13]) assert.equal(await page.locator(`a.strip[data-session="${DEMO(n)}"]`).count(), 1, `the strip of session ${n}`);
  const count = (st) => sessions.filter((s) => s.status.state === st).length;
  assert.equal(await page.title(), `(${count('needs_you')}) Centaur Tower`);
  const states = ['needs_you', 'working', 'your_turn', 'idle'];
  assert.deepEqual((await page.locator('.top .tally > span').allTextContents()).map(flat), states.map((st) => `${STATE_GLYPH[st]}${count(st)}${word(`state.${st}`)}`));
  assert.ok(states.every((st) => count(st) > 0), 'each state has a session: no count is right by being empty');

  await button.click();
  assert.deepEqual(await state(), ['true', '접기', 2]);
  assert.deepEqual(await members.locator('a.btn').evaluateAll((els) => els.map((a) => a.getAttribute('href'))), [`#/s/${DEMO(12)}`, `#/s/${DEMO(13)}`]);
  for (const k of [0, 1]) assert.ok(await members.nth(k).isVisible());
  await button.click();
  assert.deepEqual(await state(), ['false', '펼치기', 0]);
  await button.click();
  assert.deepEqual(await kept(), before, 'opening the row leaves nothing in the browser');
  await page.reload();
  await row.waitFor();
  assert.deepEqual(await state(), ['false', '펼치기', 0], 'an opened row is not remembered');
  assert.deepEqual(await kept(), before);

  await button.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await state(), ['true', '접기', 2]);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), `#/s/${DEMO(12)}`);
  await page.keyboard.press('Enter');
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid, DEMO(12));
  assert.equal(await page.evaluate(() => location.hash), `#/s/${DEMO(12)}`);
  assert.deepEqual(problems, []);
});

test('Allow and Deny: the ledger says how the allowed call ended, without a reload, and adds nothing to a denial', { timeout: 60_000 }, async (t) => {
  for (const decision of ['allow', 'deny']) {
    const app = await start(t);
    const { page, problems } = await open(t, app);
    await deck(page, DEMO(6));
    await ledger(page);
    await page.evaluate(() => { window.sameDocument = true; });
    const card = page.locator('.dock .approval').filter({ hasText: 'git push --force-with-lease origin release/2.4' });
    await card.locator(`.btn.${decision === 'allow' ? 'is-primary' : 'is-deny'}:not([aria-disabled="true"])`).click();
    const row = page.locator('.flow-ledger li[data-kind="approval"]');
    const out = row.locator('.ledger-out');
    const said = decision === 'allow' ? '허용함 · 호출이 끝남(오류 기록 없음)' : '거부함';
    await out.filter({ hasText: decision === 'allow' ? /^허용함/ : /^거부함/ }).waitFor();
    // The turn is over once the session has reported: the deck has read the record behind it, and the strip rests.
    await page.locator('.flow .trow .trow-report').waitFor();
    await page.locator(`a.strip.st-your_turn[data-session="${DEMO(6)}"]`).waitFor();
    await page.waitForFunction((text) => document.querySelector('.flow-ledger li[data-kind="approval"] .ledger-out')?.textContent === text, said)
      .catch(async (err) => { err.message += `\n  the row: ${flat(await row.innerText())}`; throw err; });
    assert.equal(await out.count(), 1);
    assert.equal(await out.getAttribute('title') ?? '', decision === 'allow' ? word('flow.came.tip') : '');
    // The request names its call, so the turn is that of the call's end; nothing is said of how a denied one ended, and its turn is matched by time.
    assert.equal(await row.locator('button').innerText(), word(decision === 'allow' ? 'flow.goto' : 'flow.goto.inferred', { n: 1 }));
    assert.equal(await page.evaluate(() => window.sameDocument), true, 'the page was not loaded again');
    assert.deepEqual(problems, []);
  }
});

test('weekly-report: its approval, its directive and its hand-back read as the design words them', { timeout: 60_000 }, async (t) => {
  const app = await start(t);
  const { decisions } = await get(app, `/api/sessions/${DEMO(8)}/lite`);
  const of = (kind) => decisions.find((x) => x.kind === kind);
  const out = async (page, kind) => page.locator(`.flow-ledger li[data-kind="${kind}"] .ledger-out`).allTextContents();
  const { page, problems } = await open(t, app);
  await deck(page, DEMO(8));
  await ledger(page);
  assert.deepEqual(await out(page, 'approval'), ['허용함 · 호출이 끝남(오류 기록 없음)']);
  assert.deepEqual(await out(page, 'directive'), ['전달됨 · 그 뒤 파일 1개 변경 · 테스트 통과']);
  await page.keyboard.press('D');
  const head = page.locator('.flow-panel .turn').first();
  await head.waitFor();
  const last = flat(await head.innerText());
  assert.ok(last.includes('서브에이전트의 결과를 받아 이어진 턴') && !last.includes('다른 에이전트나 세션이 보낸'), last);
  assert.deepEqual(problems, []);

  const { page: en, problems: also } = await open(t, app, { locale: 'en-US' });
  await deck(en, DEMO(8));
  await ledger(en);
  const lines = [await out(en, 'approval'), await out(en, 'directive')];
  setLang('en');
  const want = [cameWords(of('approval').came), afterWords(of('directive').after)];
  setLang('ko');
  assert.deepEqual(want, ['the call ended (no error recorded)', 'then 1 file(s) changed · tests passed']);
  assert.deepEqual(lines, [[`allowed · ${want[0]}`], [`delivered · ${want[1]}`]]);
  assert.deepEqual(also, []);
});
