// End-to-end, round 4: what the human must be able to see and do when things are not calm — a
// request at the gate, a tower that went away, a pin from a previous run — and the smaller repairs
// around them. Each test gets its own tower, so what one changes another does not see.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { FakeSession, encodeCwd, writeTree } from '../../src/demo/fabricate.js';
import { buildDemo } from '../../src/demo/scenarios.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { setLang, t as word } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

const MIN = 60_000;
const DAY = 86_400_000;
/** The id of the n-th demo session (see src/demo/scenarios.js). */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;
const BUILT_IN_RULES = ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'mcp-destructive'];

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** A demo tower that stops when the test ends. */
async function start(t, opts = {}) {
  const app = await runTower({ demo: true, port: 0, quiet: true, ...opts });
  t.after(() => app.stop());
  return app;
}

/** Opens a page in a fresh browser profile and collects anything that went wrong on it. */
async function open(t, url, { prepare, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(6000);
  const page = await context.newPage();
  const seen = watchPage(page);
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

// ── U1: the approval request ─────────────────────────────────────────────────────────────────────

test('U1a: a request from another session is announced above an open deck in a narrow window', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url, { viewport: { width: 900, height: 800 } });
  await page.click('.strip:has-text("ts-migration")');
  await page.waitForSelector('.deck h1');
  // The demo's request (mobile-app wants to force-push) is not this session's.
  const bar = page.locator('.dock-head');
  await bar.waitFor();
  assert.equal(await page.locator('.dock-count').innerText(), '1');
  assert.match(await bar.innerText(), /mobile-app[\s\S]*git push --force-with-lease origin release\/2\.4/, 'the bar names the session and shows what it asks for');
  // Reading further down the deck does not take it out of sight.
  assert.ok(await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); return window.scrollY; }) > 150, 'the deck is longer than the window');
  assert.equal(await page.evaluate(() => { const b = document.querySelector('.dock').getBoundingClientRect(); return b.top >= 0 && b.bottom <= window.innerHeight; }), true);
  // A second session reaches the gate while the human is reading this deck.
  ask(app, { sessionId: DEMO(4), command: 'git reset --hard origin/main', rule: 'discard-changes', why: 'Uncommitted changes or a branch would be lost.', cwd: '/work/infra' });
  await page.waitForFunction(() => document.querySelector('.dock-count')?.innerText === '2');
  assert.equal(await bar.getAttribute('aria-expanded'), 'false', 'in a narrow window the bar stays a bar until asked');
  await bar.click();
  assert.equal(await page.locator('.dock .approval').count(), 2);
  assert.match(await page.locator('.dock').innerText(), /git reset --hard origin\/main/);
  assert.match(await page.locator('.deck h1').innerText(), /TypeScript/, 'the deck being read is still there');
  // …and it can be decided from here.
  await page.locator('.approval', { hasText: 'git reset --hard' }).locator('.btn.is-deny').click();
  await page.waitForFunction(() => document.querySelector('.dock-count')?.innerText === '1');
  // (The demo's own decided request is one from days ago.)
  assert.deepEqual(app.desk.recentApprovals(5).map((a) => [a.rule, a.decision]), [['drop-data', 'allow'], ['discard-changes', 'deny']]);
});

test('U1a: in a wide window the cards themselves sit above whatever is open', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  for (const where of ['.strip:has-text("ts-migration")', '.top a:has-text("타임라인")', '.top a:has-text("브리핑")']) {
    await page.click(where);
    await page.waitForSelector('.dock .approval .cmd');
    assert.equal(await page.locator('.approval').count(), 1, `one card, once, after ${where}`);
    assert.equal(await page.locator('.approval .btn.is-primary').isVisible(), true);
  }
});

test('U1a: on a phone the approval bar stays in sight while the page scrolls, and the composer never ends up under it', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url, { viewport: { width: 390, height: 800 } });
  await page.click('.strip:has-text("live-charts")');
  await page.waitForSelector('.compose-closed');
  await page.waitForSelector('.dock-head');
  const where = () => page.evaluate(() => {
    const dock = document.querySelector('.dock').getBoundingClientRect();
    const field = document.querySelector('.compose textarea')?.getBoundingClientRect();
    return {
      barInSight: dock.top >= 0 && dock.bottom <= window.innerHeight,
      fieldInSight: !!field && field.top >= 0 && field.bottom <= window.innerHeight,
      fieldUnderBar: !!field && !(field.bottom <= dock.top || field.top >= dock.bottom),
    };
  });
  const toTheEnd = () => page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, document.documentElement.scrollHeight); return window.scrollY; });
  const clear = { barInSight: true, fieldInSight: true, fieldUnderBar: false };

  assert.ok(await toTheEnd() > 300, 'the deck is longer than the screen');
  assert.equal((await where()).barInSight, true, 'far down the deck the bar is still there');
  await page.click('.compose-closed');                       // focus goes to the field
  assert.deepEqual(await where(), clear);
  await page.click('.dock-head');                            // now with the cards open: the bar is at its tallest
  await page.waitForSelector('.dock .approval');
  await toTheEnd();
  await page.locator('.compose textarea').focus();           // the browser brings the field back into view
  assert.deepEqual(await where(), clear, 'with the cards open as well');
  assert.ok(await page.evaluate(() => document.querySelector('.dock').getBoundingClientRect().height <= window.innerHeight * 0.6), 'the open bar leaves room for the page');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scrolling');
});

test('U1b/U1c: the card shows the part that matched first, then the whole command with its length, and the reason in the language of the interface', async (t) => {
  const app = await start(t);
  app.desk.withdrawApproval(app.desk.pendingApprovals()[0].id, 'test');
  const segment = 'git push --force origin main';
  const command = `cat > docs/notes.md <<'EOF'\n${'meeting notes line\n'.repeat(540)}EOF\ngit add docs && git commit -qm notes && ${segment}`;
  assert.ok(command.length > 10_000);
  app.desk.requestApproval({ sessionId: DEMO(4), tool: 'Bash', command, segment, rule: 'force-push', why: 'Overwrites history on the remote.', cwd: '/work/infra' });
  app.desk.requestApproval({ sessionId: DEMO(2), tool: 'Bash', command: './deploy.sh prod', segment: './deploy.sh prod', rule: 'prod-deploy', why: '운영 배포는 사람이 본다', cwd: '/work/web-console' });
  const { page } = await open(t, app.url);
  const card = page.locator('.approval', { hasText: 'docs/notes.md' });
  const own = page.locator('.approval', { hasText: './deploy.sh prod' });
  await card.waitFor();

  assert.equal(await card.locator('.approval-segment').innerText(), segment);
  assert.equal(await card.locator('.cmd').evaluate((el) => el.textContent), command, 'the whole command is on the card, to the last character');
  const [part, whole] = await Promise.all([card.locator('.approval-segment').boundingBox(), card.locator('.cmd').boundingBox()]);
  assert.ok(part.y + part.height <= whole.y, 'the matched part comes first');
  const box = await card.locator('.cmd').evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, overflow: getComputedStyle(el).overflowY, tab: el.tabIndex }));
  assert.ok(box.scroll > box.client && /auto|scroll/.test(box.overflow) && box.client <= 420, `a long command scrolls inside its box (${JSON.stringify(box)})`);
  assert.equal(box.tab, 0, 'and the box can be scrolled from the keyboard');
  assert.ok((await card.innerText()).includes(command.length.toLocaleString('en-US')), 'the card says how many characters the command has');
  assert.equal(await own.locator('.approval-segment').count(), 0, 'a command that matched as a whole is shown once');

  assert.match(await card.innerText(), /원격 이력을 덮어씁니다/);
  assert.doesNotMatch(await card.innerText(), /Overwrites history/);
  assert.match(await own.innerText(), /운영 배포는 사람이 본다/, "a user's own rule keeps the user's own words");
  await english(page);
  assert.match(await card.innerText(), /Overwrites history on the remote/);
  assert.doesNotMatch(await card.innerText(), /원격 이력을/);
  assert.match(await own.innerText(), /운영 배포는 사람이 본다/);
});

test('U1d: deciding a request that is no longer waiting says so on the card', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  await page.waitForSelector('.approval .btn.is-primary');
  // So that only the click below makes the page ask again. News the index told just before still has the board read once
  // more, a quarter of a second later: with the request already withdrawn, that read takes its card away before it can be
  // pressed. The button waits longer than that to be pressable (useSettle), so the request goes once it is.
  app.index.stop();
  await page.waitForSelector('.approval .btn.is-primary:not([aria-disabled])');
  const [pending] = app.desk.pendingApprovals();
  app.desk.withdrawApproval(pending.id, 'timeout');            // the hook gave up waiting; this page has not heard yet
  await page.click('.approval .btn.is-primary');
  await page.waitForSelector('.approval-gone');
  assert.match(await page.locator('.approval-gone').innerText(), /더 이상 기다리고 있지 않습니다/);
  assert.equal(await page.locator('.approval .btn.is-primary').count(), 0, 'nothing is left to press as if it still counted');
  assert.equal(app.desk.getApproval(pending.id).decision, 'withdrawn');
  assert.deepEqual(problems.filter((p) => !/status of 409\b/.test(p)), [], 'the refusal is handled, not thrown');
  await page.click('.approval .btn:has-text("닫기")');
  await page.waitForFunction(() => !document.querySelector('.approval'));
});

// ── U2: the north star ───────────────────────────────────────────────────────────────────────────

test('U2a: a pin from before the tower restarted is shown as not in force until it is confirmed', async (t) => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  writeTree(root, buildDemo().sessions);
  new Desk({ state: new State(home) }).setNorthStar(DEMO(7), '모듈 하나씩, 매번 테스트 통과. (이전 실행에서 고정)');
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  t.after(() => app.stop());
  assert.equal(app.desk.northStar(DEMO(7)).confirmed, false, 'the tower read the pin from disk');

  // A snapshot reads every pin from disk, so there the flag says nothing and nothing is flagged.
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const snap = await open(t, pathToFileURL(file).href);
  await deck(snap.page, DEMO(7));
  assert.match(await snap.page.locator('.north-text').innerText(), /이전 실행에서 고정/);
  assert.equal(await snap.page.locator('.north-hold').count(), 0);

  const { page } = await open(t, app.url);
  await page.waitForSelector('.rack-pane');
  await deck(page, DEMO(7));
  const hold = page.locator('.north-hold');
  await hold.waitFor();
  assert.match(await hold.innerText(), /다시 시작되기 전에 고정[\s\S]*확인하기 전에는/);
  assert.match(await page.locator('.north-text').innerText(), /이전 실행에서 고정/);
  assert.deepEqual(await hold.locator('button').allInnerTexts(), ['확인', '고치기']);
  await hold.locator('button', { hasText: '확인' }).click();
  await page.waitForFunction(() => !document.querySelector('.north-hold'));
  assert.equal(app.desk.northStar(DEMO(7)).confirmed, true);
  assert.match(await page.locator('.north-label').innerText(), /직접 고정함/);
});

test('U2b/U2c: the editor never holds more than the tower accepts, and a refused save says so and keeps the text', async (t) => {
  const app = await start(t);
  const long = new FakeSession({ id: EXTRA(21), cwd: '/work/long-brief', start: 0, branch: 'long-brief' })
    .prompt(`요구 사항을 정리해줘. ${'가나다라마바사아자차 '.repeat(300)}`).end('정리했습니다.').endAt(Date.now() - 20 * MIN);
  await add(app, [long]);
  const { page, seen } = await open(t, app.url);
  await waitOrTell(page, '.strip', seen);
  await deck(page, long.id);
  await page.click('.north .linkish:has-text("고치기")');
  const field = page.locator('.north textarea');
  assert.equal(await field.getAttribute('maxlength'), '2000');
  assert.equal((await field.inputValue()).length, 2000, 'what is prefilled fits the limit');
  await page.click('.north .btn.is-primary');
  await page.waitForFunction(() => !document.querySelector('.north textarea'));
  assert.equal(app.desk.northStar(long.id)?.text.length <= 2000, true, 'so saving it unchanged works');

  await page.route('**/api/sessions/*/northstar', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"internal error"}' }));
  await page.click('.north .linkish:has-text("고치기")');
  await field.fill('테스트를 먼저 통과시킨다');
  await page.click('.north .btn.is-primary');
  await page.waitForSelector('.north .form-error');
  assert.match(await page.locator('.north .form-error').innerText(), /저장하지 못했습니다/);
  assert.equal(await field.inputValue(), '테스트를 먼저 통과시킨다', 'the text is still in the editor');
});

// ── U3: a tower that went away ───────────────────────────────────────────────────────────────────

test('U3a/U3d: when the tower restarts an open board locks itself, and the new link opens in the same tab', async (t) => {
  const towers = [await runTower({ demo: true, port: 0, quiet: true })];
  t.after(() => towers.at(-1).stop());
  const { page, seen } = await open(t, towers[0].url);
  await waitOrTell(page, '.strip', seen);
  await towers[0].stop();
  towers.push(await runTower({ demo: true, port: towers[0].port, quiet: true }));
  assert.notEqual(towers[1].token, towers[0].token);

  await page.waitForSelector('.locked', { timeout: 15_000 });
  assert.equal(await page.locator('.strip').count(), 0, 'the board of the previous run is not left on screen');
  assert.match(await page.locator('.locked').innerText(), /다시 시작[\s\S]*링크/);
  // The human pastes the newly printed link into this tab: only the part after # differs.
  await page.goto(towers[1].url);
  await waitOrTell(page, '.strip', seen, { timeout: 10_000 });
  assert.ok(!(await page.evaluate(() => location.href)).includes('token='), 'the token leaves the address bar');
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.token')), towers[1].token);
});

test('U3d: the locked screen opens the board when the printed link is pasted into the same tab', async (t) => {
  const app = await start(t);
  const { page, seen } = await open(t, `${app.base}/`);
  await page.waitForSelector('.empty');
  assert.match(await page.locator('.empty').innerText(), /잠겨 있습니다/);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  assert.ok(!(await page.evaluate(() => location.href)).includes('token='));
});

test('U3b/U3c: while the tower does not answer the page says so, stops offering writes, keeps what it had, and recovers by itself', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  await page.click('.strip:has-text("live-charts")');
  await page.click('.compose-closed');
  await page.fill('.compose textarea', '차트 색 대비부터 확인해줘');
  const send = page.locator('.compose .btn.is-primary');
  assert.equal(await send.isDisabled(), false);

  const server = app.tower.server;
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  const banner = page.locator('.banner.is-offline');
  await banner.waitFor({ timeout: 10_000 });
  assert.match(await banner.innerText(), /응답하지 않습니다[\s\S]*\d{1,2}:\d{2}/, 'it says what happened and how old the picture is');
  assert.equal(await send.isDisabled(), true);
  assert.equal(await page.locator('.compose textarea').inputValue(), '차트 색 대비부터 확인해줘', 'the draft is kept');
  assert.deepEqual([await page.locator('.approval .btn.is-primary').isDisabled(), await page.locator('.approval .btn.is-deny').isDisabled()], [true, true]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

  // A session that cannot be loaded now is not a session that does not exist.
  await page.click('.strip:has-text("ci-flake")');
  await page.waitForSelector('.deck-pane .empty');
  assert.doesNotMatch(await page.locator('.deck-pane').innerText(), /찾을 수 없습니다/);
  // The one that was open is shown as it was last known.
  await page.click('.strip:has-text("live-charts")');
  await page.waitForSelector('.deck h1');
  assert.match(await page.locator('.deck h1').innerText(), /실시간 매출 차트/);

  await new Promise((resolve) => server.listen(app.port, '127.0.0.1', resolve));
  await page.waitForFunction(() => !document.querySelector('.banner.is-offline'), null, { timeout: 15_000 });
  // (The banner going moves the band up, and controls that moved wait a moment before they take a press.)
  await page.locator('.approval .btn.is-primary:not([aria-disabled="true"])').waitFor();
  assert.equal(await page.locator('.approval .btn.is-primary').isDisabled(), false, 'the controls come back');
  await page.click('.strip:has-text("ci-flake")');
  await page.waitForFunction(() => document.querySelector('.deck h1')?.innerText.includes('CI'));
});

// ── U4: keyboard ─────────────────────────────────────────────────────────────────────────────────

test('U4a: typing right after opening the composer or the north-star editor goes into the field', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  await page.click('.strip:has-text("live-charts")');
  await page.click('.compose-closed');
  await page.keyboard.type('try the config first');
  assert.equal(await page.locator('.compose textarea').inputValue(), 'try the config first');
  await page.click('.north .linkish:has-text("고치기")');
  await page.keyboard.type(' keep it small, just that');
  assert.match(await page.locator('.north textarea').inputValue(), / keep it small, just that/);
  assert.ok((await page.evaluate(() => location.hash)).includes(DEMO(2)), 'still in the session');
  // With nothing editable in focus the single keys are shortcuts, as before.
  await page.locator('.deck h1').click();
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('t');
  await page.waitForFunction(() => location.hash === '#/timeline');
});

test('U4b: the raw-record drawer keeps the keyboard to itself and hands focus back', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  await page.click('.strip:has-text("data-pipeline")');
  const opener = page.locator('.report.is-top .linkish', { hasText: '원본' });
  await opener.click();
  await page.waitForSelector('.drawer .raw');
  const drawer = page.locator('.drawer');
  assert.deepEqual([await drawer.getAttribute('role'), await drawer.getAttribute('aria-modal')], ['dialog', 'true']);
  const inside = () => page.evaluate(() => !!document.activeElement?.closest('.drawer'));
  assert.equal(await inside(), true, 'focus moves into the drawer');
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    assert.equal(await inside(), true, `${key} stays in the drawer`);
  }
  const hash = await page.evaluate(() => location.hash);
  await page.keyboard.press('j');
  await page.keyboard.press('t');
  assert.equal(await page.evaluate(() => location.hash), hash, 'shortcuts of the page behind do not fire');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.drawer'));
  assert.equal(await page.evaluate(() => location.hash), hash, 'Escape closes the drawer and nothing else');
  assert.equal(await page.locator('.report.is-top').count(), 1);
  assert.equal(await opener.evaluate((el) => el === document.activeElement), true, 'focus is back on the control that opened it');
});

test('U4c: a subagent opens from the keyboard, through a real link', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  await page.click('.strip:has-text("live-charts")');
  await page.click('.tab:has-text("에이전트")');
  const link = page.locator('.tabpanel a[href*="/a/"]').first();
  assert.match(await link.getAttribute('href'), new RegExp(`^#/s/${DEMO(2)}/a/\\w+$`));
  assert.match(await link.innerText(), /대시보드 컴포넌트 구조 파악/);
  await link.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash.includes('/a/'));
  await page.waitForFunction(() => document.querySelector('.deck .turn-prompt')?.innerText.includes('src/dashboard'));
  assert.match(await page.locator('.deck h1').innerText(), /대시보드 컴포넌트 구조 파악/);
});

// ── U5: the resume command ───────────────────────────────────────────────────────────────────────

test('U5: the resume command is quoted for the shell it will be pasted into, and what is copied is what is shown', async (t) => {
  const app = await start(t);
  const posix = new FakeSession({ id: EXTRA(22), cwd: "/home/kim/My Projects/kim's shop api", start: 0, branch: 'spaced' }).prompt('정리해줘').end('정리했습니다.').endAt(Date.now() - 9 * MIN);
  const windows = new FakeSession({ id: EXTRA(23), cwd: "D:\\Work\\Kim Minsu's\\shop-api", start: 0, branch: 'windows' }).prompt('정리해줘').end('정리했습니다.').endAt(Date.now() - 8 * MIN);
  await add(app, [posix, windows]);
  const { page, seen } = await open(t, app.url, { permissions: ['clipboard-read', 'clipboard-write'] });
  await waitOrTell(page, '.strip', seen);
  const expected = [
    [posix, `cd '/home/kim/My Projects/kim'\\''s shop api' && claude --resume ${posix.id}`],
    [windows, `Set-Location -LiteralPath 'D:\\Work\\Kim Minsu''s\\shop-api'; claude --resume ${windows.id}`],
  ];
  for (const [session, line] of expected) {
    await deck(page, session.id);
    await page.click('.deck-actions .btn:has-text("재개 명령 복사")');
    await page.waitForSelector('.deck-head + .resume-row .resume');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), line);
    assert.equal(await page.locator('.deck-head + .resume-row .resume').evaluate((el) => el.textContent), line, 'what is copied is what is shown');
  }
  // One helper builds the line everywhere; UNC paths and a session without a directory are covered too.
  const made = await page.evaluate((cases) => import('./js/format.js').then((m) => cases.map((resume) => m.resumeCommand(resume).line)), [
    { command: 'claude --resume x', cwd: '/srv/app' }, { command: 'claude --resume x', cwd: '\\\\nas\\share\\my app' }, { command: 'claude --resume x', cwd: 'c:/Users/kim' }, { command: 'claude --resume x', cwd: null },
  ]);
  assert.deepEqual(made, ["cd '/srv/app' && claude --resume x", "cd '\\\\nas\\share\\my app'; claude --resume x", "cd 'c:/Users/kim'; claude --resume x", 'claude --resume x']);
  if (process.platform !== 'win32') {
    // The POSIX form really lands in a directory whose name has a space and an apostrophe.
    const dir = fs.realpathSync(tmpDir("centaur kim's shop "));
    const [line] = await page.evaluate((cwd) => import('./js/format.js').then((m) => [m.resumeCommand({ command: 'pwd', cwd }).line]), dir);
    const ran = spawnSync('sh', ['-c', line], { encoding: 'utf8' });
    assert.deepEqual([ran.status, ran.stdout.trim()], [0, dir]);
  }
});

// ── U6: read-only snapshot and timeline ──────────────────────────────────────────────────────────

test('U6a/U6b: a snapshot offers no control that cannot work, and names the span its timeline covers', async (t) => {
  const app = await start(t);
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const { page, problems, seen } = await open(t, pathToFileURL(file).href);
  await waitOrTell(page, '.strip', seen);
  assert.match(await page.locator('.brief').innerText(), /최근 6시간/, 'the label follows the data');
  const rawButtons = () => page.locator('button', { hasText: /^원본$/ }).count();
  await page.click('.strip:has-text("data-pipeline")');
  await page.waitForSelector('.report.is-top');
  assert.equal(await rawButtons(), 0, 'no raw button next to a report');
  await page.locator('.turn').first().locator('.chip').first().click();
  await page.waitForSelector('.items .item');
  assert.equal(await rawButtons(), 0, 'nor next to a tool call');
  await page.click('.tab:has-text("명령")');
  await page.waitForSelector('.tabpanel table');
  assert.equal(await rawButtons(), 0, 'nor next to a command');
  await page.click('.top a:has-text("타임라인")');
  await page.waitForSelector('.lanes');
  assert.equal(await page.locator('.deck-pane button[aria-pressed]').count(), 0, 'no range buttons: the snapshot holds one range');
  assert.match(await page.locator('.deck-pane .section-head').innerText(), /6시간/);
  assert.deepEqual(problems, []);
});

test('U6b/U6c: the live briefing names the span it asked for, and a timeline longer than a day dates its ticks', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url);
  await page.waitForSelector('.lanes');
  assert.match(await page.locator('.brief').innerText(), /최근 3시간/);
  await page.click('.top a:has-text("타임라인")');
  await page.waitForSelector('.lanes');
  await page.click('.deck-pane button:has-text("72시간")');
  await page.waitForFunction(() => (document.querySelector('.lane-axis')?.innerText.match(/\d{1,2}\/\d{1,2}/g) ?? []).length === 5);
  await page.click('.deck-pane button:has-text("6시간")');
  await page.waitForFunction(() => !/\d\/\d/.test(document.querySelector('.lane-axis')?.innerText ?? '/'));

  // An answer without `hours` (an older tower): the label comes from the span of the data.
  const older = await open(t, app.url, {
    prepare: (p) => p.route('**/api/timeline?hours=3', async (route) => {
      const response = await passOn(route);
      if (!response) return;
      const body = await bodyOf(response, route);
      if (!body) return;
      delete body.hours;
      body.since = body.now - 5 * 3_600_000;
      await route.fulfill({ response, json: body });
    }),
  });
  await older.page.waitForSelector('.lanes');
  assert.match(await older.page.locator('.brief').innerText(), /최근 5시간/);
});

// ── U7: evidence ─────────────────────────────────────────────────────────────────────────────────

test('U7: evidence is shown per kind of check with the run it rests on, and the strip tells "no check ran" from "checked before the last change"', async (t) => {
  const app = await start(t);
  const now = Date.now();
  const unchecked = new FakeSession({ id: EXTRA(24), cwd: '/work/zz-unchecked', start: 0, branch: 'readme' }).prompt('README를 다듬어줘')
    .tool('Edit', { file_path: '/work/zz-unchecked/README.md', old_string: 'a', new_string: 'b' }).end('다듬었습니다.').endAt(now - 4 * MIN);
  const delegated = new FakeSession({ id: EXTRA(25), cwd: '/work/zz-delegated', start: 0, branch: 'tax' }).prompt('세금 계산을 고쳐줘')
    .tool('Edit', { file_path: '/work/zz-delegated/src/tax.ts', old_string: 'a', new_string: 'b' })
    .agent({ type: 'general-purpose', description: '검사 실행', build: (a) => a.tool('Bash', { command: 'npm test -- tax' }, { text: '31 passing', ms: 6000 }).tool('Bash', { command: 'npm run lint | tail -5' }, { text: 'ok', ms: 2000 }).end('통과했습니다.') })
    .end('고쳤습니다.').endAt(now - 6 * MIN);
  await add(app, [unchecked, delegated]);
  const { page } = await open(t, app.url);
  await page.waitForSelector('.strip:has-text("zz-unchecked")');

  // The strip: two different facts, two different marks.
  const mark = (name) => page.locator(`.strip:has-text("${name}") .strip-flags .flag`).first().evaluate((el) => ({ look: el.innerHTML, title: el.getAttribute('title') }));
  const [stale, none] = [await mark('docs-site'), await mark('zz-unchecked')];
  assert.notEqual(stale.look, none.look, 'edited-after-check and never-checked do not share a mark');
  assert.match(stale.title, /수정 후 미검증/);
  assert.match(none.title, /검사 없음/);
  const legend = await page.locator('.rack-legend').innerText();
  assert.match(legend, /수정 후 미검증[\s\S]*검사 없음[\s\S]*결과 가려짐/);

  const evidence = async (id) => { await deck(page, id); return page.locator('.gauge.is-evidence'); };
  let gauge = await evidence(DEMO(3));                     // tests passed after the last edit
  assert.match(await gauge.innerText(), /검증됨[\s\S]*테스트 통과[\s\S]*python -m pytest -q/);
  assert.match(await gauge.getAttribute('title'), /셸 명령[\s\S]*서브에이전트/);
  assert.doesNotMatch(await gauge.getAttribute('title'), /Edit\/Write 도구로 한 수정만/);
  gauge = await evidence(DEMO(5));                         // the build passed, then two more files changed
  assert.match(await gauge.innerText(), /수정 후 미검증[\s\S]*빌드 통과\(그 뒤 파일이 바뀜\)[\s\S]*npm run build/);
  gauge = await evidence(delegated.id);                    // a subagent ran the checks; the state rests on its tests, not on the lint run after them
  assert.match(await gauge.innerText(), /검증됨[\s\S]*테스트 통과[\s\S]*린트 결과 가려짐[\s\S]*npm test -- tax/);
  assert.doesNotMatch(await gauge.innerText(), /npm run lint/);
  assert.match(await gauge.innerText(), /서브에이전트가 실행/);
  assert.match(await gauge.locator('a').getAttribute('href'), new RegExp(`^#/s/${delegated.id}/a/\\w+$`), 'and the run links to that subagent');
});

// ── U8: empty and broken states ──────────────────────────────────────────────────────────────────

test('U8: an empty board says which projects directory was not found', async (t) => {
  const root = path.join(tmpDir('centaur-none-'), 'not-here');
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page } = await open(t, app.url);
  await page.waitForFunction(() => /찾지 못했습니다/.test(document.querySelector('.rack-pane')?.innerText ?? ''));
  const text = await page.locator('.rack-pane').innerText();
  assert.ok(text.includes(path.join(root, 'projects')), text);
  assert.doesNotMatch(text, /Claude Code를 실행하면 여기에 스트립이 생깁니다/);
  // The usual cause first — Claude Code has not run here yet — then the other config directory.
  const first = text.indexOf('Claude Code를 한 번 실행하면 생깁니다');
  assert.ok(first > 0 && first < text.indexOf('--root'), text);
});

test('U8: when every session is archived the board says so and lists them; opening one loads its deck', async (t) => {
  const root = tmpDir('centaur-claude-');
  const old = new FakeSession({ id: EXTRA(26), cwd: '/work/old-thing', start: Date.now() - 40 * DAY }).prompt('오래 전에 맡긴 일').end('끝냈습니다.');
  writeTree(root, [old]);
  const past = new Date(Date.now() - 40 * DAY);
  fs.utimesSync(path.join(root, 'projects', encodeCwd(old.cwd), `${old.id}.jsonl`), past, past);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  assert.deepEqual([app.index.overview().sessions.length, app.index.archive().length], [0, 1]);
  const { page } = await open(t, app.url);
  await page.waitForFunction(() => /보관/.test(document.querySelector('.rack-pane .empty')?.innerText ?? ''));
  assert.match(await page.locator('.rack-pane .empty').innerText(), /오래된 세션 1개가 보관돼 있습니다/);
  await page.click('.rack-pane .empty a:has-text("보관된 세션 보기")');
  await page.waitForSelector('.archive a');
  assert.match(await page.locator('.archive').innerText(), /work-old-thing/);
  await page.click('.archive a');
  await page.waitForFunction(() => document.querySelector('.deck h1')?.innerText.includes('오래 전에 맡긴 일'));
  await page.waitForFunction(() => document.querySelector('.bay.st-idle .n')?.innerText === '1');   // opened, it is on the board again (in the idle bay)
});

test('U8: sessions that could not be read, undigested records, policy problems and an unwritable state directory are shown', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url, {
    prepare: (p) => p.route('**/api/health', async (route) => {
      const response = await passOn(route);
      if (!response) return;
      const body = await bodyOf(response, route);
      if (!body) return;
      Object.assign(body, {
        errors: [{ id: DEMO(3), message: 'EACCES: permission denied, open transcript' }], recordErrors: 4,
        policy: { problems: ['gate.timeoutSec is not a number: using 120', 'unknown key "gatee"'] },
        state: { writable: false, lastError: 'ENOSPC: no space left on device' },
      });
      await route.fulfill({ response, json: body });
    }),
  });
  await page.waitForSelector('.health');
  const brief = await page.locator('.brief').innerText();
  assert.match(brief, /읽지 못한 세션 1개[\s\S]*EACCES: permission denied/);
  assert.match(brief, /해석하지 못한 레코드 4개/);
  assert.match(brief, /config\.json에 문제가 있습니다[\s\S]*gate\.timeoutSec is not a number[\s\S]*unknown key "gatee"/);
  assert.match(brief, /상태 디렉터리에 쓸 수 없습니다[\s\S]*ENOSPC/);
  assert.equal(await page.locator(`.health a[href="#/s/${DEMO(3)}"]`).count(), 1, 'the unreadable session can be opened from the notice');
});

test('while hooks cannot find the tower every view says so under the header, and nothing says that approvals come here; written again, the words go by themselves', async (t) => {
  const app = await start(t);
  let state = { writable: false, lastError: 'tower.json: ENOSPC: no space left on device, write', found: false, foundError: 'tower.json: ENOSPC: no space left on device, write' };
  const { page } = await open(t, app.url, {
    prepare: (p) => p.route('**/api/health', async (route) => {
      const response = await passOn(route);
      if (!response) return;
      const body = await bodyOf(response, route);
      if (!body) return;
      await route.fulfill({ response, json: { ...body, state } });
    }),
  });
  const banner = page.locator('.banner.is-unfound[role="alert"]');
  await banner.waitFor();
  const words = /훅이 이 관제탑을 찾지 못합니다 · 승인 게이트가 여기서 묻지 않고, 멈춤도 지시도 세션에 가지 않습니다 · 남은 것은 Claude Code 자신의 권한 확인뿐입니다 · 디스크 공간과 상태 디렉터리의 tower\.json을 확인하세요[\s\S]*ENOSPC/;
  assert.match(await banner.innerText(), words);
  assert.equal(await page.locator('.live').getAttribute('title'), '훅이 이 관제탑을 찾지 못합니다', 'not that the gate waits here');
  await page.click('a[href="#/timeline"]');
  assert.match(await banner.innerText(), words, 'in every view');
  await page.click('.top-clients');
  await page.waitForSelector('.cl-away p');
  const away = await page.locator('.cl-away').innerText();
  assert.match(away, /훅이 이 관제탑을 찾지 못합니다/);
  assert.doesNotMatch(away, /보는 사람이 없을 때 오는 승인 요청/);
  await page.keyboard.press('Escape');
  // On a phone, with a reason that names a path of one long word.
  const why = `tower.json: EISDIR: illegal operation on a directory, rename '/home/${'operator_of_the_tower_'.repeat(4)}/tower.json'`;
  state = { writable: false, lastError: why, found: false, foundError: why };
  await page.setViewportSize({ width: 360, height: 800 });
  const boards = [];      // the reads of the whole board from here on; news of a session names its ids
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === '/api/overview' && !u.search) boards.push(u.pathname); });
  app.tower.broadcast('found', { found: false });  // told as it turns: the page reads the health again
  await page.waitForFunction(() => document.querySelector('.banner.is-unfound').textContent.includes('EISDIR'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, 'no sideways scroll');
  state = { writable: true, lastError: null, found: true, foundError: null };
  app.tower.broadcast('found', { found: true });
  await banner.waitFor({ state: 'detached' });
  assert.deepEqual(boards, [], 'the health alone: no row of the board shows it');
  assert.match(await page.locator('.live').getAttribute('title'), /승인 게이트가 관제탑에서 기다립니다/);
});

// ── U9: story and search ─────────────────────────────────────────────────────────────────────────

test('U9: a turn that nobody typed is labelled by what started it', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url, {
    prepare: (p) => p.route(`**/api/sessions/${DEMO(3)}/lite`, async (route) => {
      const response = await passOn(route);
      if (!response) return;
      const body = await bodyOf(response, route);
      if (!body) return;
      const [row] = body.story.index;
      const woken = ['task_done', 'peer', 'schedule', 'other', undefined, 'ci_review', 'monitor', 'restart'].map((wake, i) => ({ ...row, n: 10 + i, human: false, prompt: null, wake }));
      body.story.index = [row, ...woken];
      await route.fulfill({ response, json: body });
    }),
  });
  await page.click('.strip:has-text("data-pipeline")');
  await page.waitForSelector('.trow[data-turn="17"]');
  const label = (n) => page.locator(`.trow[data-turn="${n}"] .trow-label`).innerText();
  assert.match(await label(10), /백그라운드 작업이 끝나/);
  assert.match(await label(11), /다른 에이전트나 세션이 보낸 메시지/);
  assert.match(await label(12), /예약된 확인/);
  assert.match(await label(13), /자동으로 시작/);
  assert.match(await label(14), /이전 대화에서 이어진 작업/, 'without the field it reads as before');
  assert.match(await label(15), /PR·CI 알림으로 시작/);
  assert.match(await label(16), /모니터가 본 사건으로 시작/);
  assert.match(await label(17), /컨테이너가 다시 시작되어/);
  assert.match(await label(1), /야간 ETL/);
});

test('U9: search says when there is more than it shows, sends a subagent hit to that subagent, and asks for a second character', async (t) => {
  const app = await start(t);
  const agentId = [...app.index.entries.get(DEMO(2)).agents.keys()][0];
  const asked = [];
  const { page, seen } = await open(t, app.url, {
    prepare: async (p) => {
      p.on('request', (r) => { if (r.url().includes('/api/search')) asked.push(new URL(r.url()).searchParams.get('q')); });
      await p.route('**/api/search?q=zz', (route) => route.fulfill({ json: {
        hits: [
          { id: DEMO(2), agentId, title: '대시보드', project: 'web-console', line: 3, ts: Date.now(), kind: 'A', excerpt: 'zz found inside a subagent' },
          { id: DEMO(3), title: '야간 ETL', project: 'data-pipeline', line: 5, ts: Date.now(), kind: 'A', excerpt: 'zz found in the session itself' },
        ],
        truncated: true,
      } }));
    },
  });
  await waitOrTell(page, '.strip', seen);
  const search = async (q) => { await page.fill('input.search', q); await page.press('input.search', 'Enter'); };
  await search('환불');                                                     // today's answer: a plain array
  await page.waitForSelector('.results .result');
  assert.doesNotMatch(await page.locator('.deck-pane').innerText(), /결과가 더 있습니다/);
  await search('zz');
  await page.waitForFunction(() => document.querySelectorAll('.results .result').length === 2);
  assert.deepEqual(await page.locator('.results .result').evaluateAll((els) => els.map((el) => el.getAttribute('href'))), [`#/s/${DEMO(2)}/a/${agentId}`, `#/s/${DEMO(3)}`]);
  assert.match(await page.locator('.deck-pane').innerText(), /결과가 더 있습니다[\s\S]*검색어를 더 구체적으로/);
  await search('a');
  await page.waitForFunction(() => /두 글자/.test(document.querySelector('.deck-pane')?.innerText ?? ''));
  assert.ok(!asked.includes('a'), 'a query the tower would answer with nothing is not sent');
  await search('환');
  await page.waitForFunction(() => /"환"/.test(document.querySelector('.deck-pane')?.innerText ?? ''));
  assert.doesNotMatch(await page.locator('.deck-pane').innerText(), /두 글자/, 'one Korean syllable is a word');
  assert.ok(asked.includes('환'));
});

// ── U10: one language at a time ──────────────────────────────────────────────────────────────────

test('U10: every interface string exists in both languages, and English mode leaves no Korean behind outside transcript content', async (t) => {
  const app = await start(t);
  const now = Date.now();
  await add(app, [
    new FakeSession({ id: EXTRA(27), cwd: '/work/zz-unchecked', start: 0, branch: 'readme' }).prompt('README를 다듬어줘')
      .tool('Edit', { file_path: '/work/zz-unchecked/README.md', old_string: 'a', new_string: 'b' }).end('다듬었습니다.').endAt(now - 4 * MIN),
  ]);
  ask(app, { sessionId: DEMO(4), command: 'echo ok && git reset --hard origin/main', segment: 'git reset --hard origin/main', rule: 'discard-changes', why: 'Uncommitted changes or a branch would be lost.', cwd: '/work/infra' });
  const { page, problems, seen } = await open(t, app.url);
  await waitOrTell(page, '.strip', seen);

  const keys = await page.evaluate(() => import('./js/i18n.js').then((m) => m.langKeys()));
  assert.deepEqual([...keys.ko].sort(), [...keys.en].sort(), 'the two tables have the same keys');
  for (const rule of BUILT_IN_RULES) assert.ok(keys.en.includes(`gate.why.${rule}`), `gate.why.${rule}`);

  await english(page);
  // Transcript content is marked translate="no" where it is rendered; everything else is the interface. An element takes
  // the translate mode of its nearest ancestor that sets one (HTML): the interface's words inside such content say
  // translate="yes" again, and are the interface's.
  const korean = () => page.evaluate(() => {
    const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
    const content = (el) => !!el.closest('script, style, noscript') || el.closest('[translate]')?.getAttribute('translate') === 'no';
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (HANGUL.test(node.nodeValue) && !content(node.parentElement)) found.push(node.nodeValue.trim().slice(0, 80));
    }
    for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
      if (content(el)) continue;
      for (const name of ['title', 'aria-label', 'placeholder']) {
        const value = el.getAttribute(name);
        if (value && HANGUL.test(value)) found.push(`${name}="${value.slice(0, 80)}"`);
      }
    }
    return found;
  });
  const clean = async (where) => assert.deepEqual(await korean(), [], where);

  await clean('briefing');
  await page.click('.bay-head[aria-expanded="false"]');                   // the idle bay
  await clean('rack with the idle bay open');
  await page.click('.top a:has-text("Timeline")');
  await page.waitForSelector('.lanes');
  await clean('timeline');
  await page.fill('input.search', 'npm');
  await page.press('input.search', 'Enter');
  await page.waitForSelector('.results .result');
  await clean('search results');
  await page.fill('input.search', 'a');
  await page.press('input.search', 'Enter');
  await page.waitForFunction(() => !document.querySelector('.results'));
  await clean('search hint');

  for (const s of app.index.overview().sessions) {
    await deck(page, s.id);
    await clean(`deck of ${s.project}`);
    for (const tab of await page.locator('.tabs .tab').all()) {
      await tab.click();
      await clean(`deck of ${s.project}, tab ${await tab.innerText()}`);
    }
    await page.locator('.tabs .tab').first().click();
    const chip = page.locator('.turn .chip').first();
    if (await chip.count()) { await chip.click(); await clean(`deck of ${s.project}, an opened step`); }
    const closed = page.locator('.compose-closed');
    if (await closed.count()) await closed.click();
    await page.locator('.north button', { hasText: 'Edit' }).first().click();
    await page.locator('.deck-actions .btn', { hasText: 'Copy resume command' }).click();
    await clean(`deck of ${s.project}, composer, editor and resume command open`);
  }
  const raw = page.locator('.turn .linkish', { hasText: /^Raw$/ }).first();      // not the one in the evidence gauge's line, which is out of sight
  await raw.click();
  await page.waitForSelector('.drawer .raw');
  await clean('raw drawer');
  await page.keyboard.press('Escape');
  await page.click('.tab:has-text("Agents")');
  await clean('agents tab');
  assert.deepEqual(problems, []);
});

// ── the page's words where a reader stumbled (0.5.1) ─────────────────────────────────────────────

test('U10: a state just begun reads 방금 / just now on the deck\'s status line, Korean wraps between words and English as before, and the deny reason\'s field names the deny and says whole what it is for', async (t) => {
  const app = await start(t);
  const { page, problems, seen } = await open(t, app.url, { viewport: { width: 1600, height: 900 } });
  await waitOrTell(page, '.strip', seen);
  // The demo's freshest state began as the demo was built: well inside the 45 seconds that read as 방금 / just now.
  const fresh = app.index.overview().sessions.filter((s) => s.status.since).sort((a, b) => b.status.since - a.status.since)[0];
  assert.ok(Date.now() - fresh.status.since < 15_000, `the demo has a state just begun: ${fresh.status.state} ${Date.now() - fresh.status.since} ms`);
  await deck(page, fresh.id);
  const held = page.locator('.deck .statusline > span.muted');
  const words = (lang) => { setLang(lang); return { justNow: word('deck.justNow'), note: word('approval.note'), label: word('approval.note.label') }; };
  const ko = words('ko');
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'ko');
  assert.equal(await held.innerText(), ko.justNow, 'plain 방금, never 방금째');
  assert.equal(ko.justNow, '방금');
  const wrap = () => page.evaluate(() => { const s = getComputedStyle(document.body); return [s.wordBreak, s.overflowWrap]; });
  assert.deepEqual(await wrap(), ['keep-all', 'break-word'], 'Korean wraps between words, and a word longer than its line still breaks');
  // The gate's cards: the placeholder may be cut in a narrow field, the accessible name is not.
  const note = page.locator('.approval-note').first();
  await note.waitFor({ state: 'attached' });
  assert.deepEqual([await note.getAttribute('placeholder'), await note.getAttribute('aria-label')], [ko.note, ko.label]);

  await english(page);
  const en = words('en');
  await deck(page, fresh.id);
  assert.equal(await held.innerText(), en.justNow, 'plain just now, never "for now"');
  assert.equal(en.justNow, 'just now');
  assert.deepEqual(await wrap(), ['normal', 'normal'], 'English wraps as it always did');
  assert.deepEqual([await note.getAttribute('placeholder'), await note.getAttribute('aria-label')], [en.note, en.label]);
  assert.match(en.note, /deny/i, 'the short English placeholder still names the deny');
  assert.deepEqual(problems, []);
});
