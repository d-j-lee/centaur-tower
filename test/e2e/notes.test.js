// End-to-end: what the human leaves on the page. A memo saves itself and is there after a reload; the composer queues
// by delivery time (Ctrl+Enter now, Alt+Enter at the turn end, "보류로" kept) and every item says where it stands — a
// turn-end item reads delivered once the hook claimed it and its marker is in the transcript, a held one can be
// released, and what a restarted tower read from disk waits as a draft until the human queues it again. The pool is on
// the briefing and goes to a session; a snippet goes into the composer in one click; the evidence chip offers a check
// on its own. Nothing is sent without a click. Words that may reorder on screen — the human's items, an assistant's
// draft, what the session wrote in its story — are drawn with their marks wherever they show. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { ko as KO, en as EN } from '../../web/js/strings/desk.js';
import { ko as NOTES } from '../../web/js/strings/notes.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

const MIN = 60_000;
const ID = (n) => `f000000${n}-de00-4000-8000-00000000000${n}`;

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** A session at work right now: a human prompt and an answer still going. */
// A session that is working by its tail: its last record must stay well inside the 120 s in which a tail counts as
// recent (TIMING.activeMs). Two minutes ago left 0.9 s, which a slow Windows runner spent before the tower first looked.
const working = (n, cwd, prompt = '결제 모듈의 오류 처리를 정리해줘') => new FakeSession({ id: ID(n), cwd, start: Date.now() - 20_000, branch: `b${n}` })
  .prompt(prompt).say('오류 처리를 살펴봅니다.');

/** A tower over the test's own sessions, writing nothing by itself. */
async function tower(t, sessions, { root = tmpDir('centaur-claude-'), home = tmpDir('centaur-home-'), keep = false } = {}) {
  writeTree(root, sessions);
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  if (!keep) t.after(() => app.stop());
  return { app, root, home };
}

async function open(t, app, { width = 1440, height = 900, hash = '', ignore = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page, { ignore });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  if (hash) await page.evaluate((h) => { location.hash = h; }, hash);
  return { page, context, seen };
}

const hook = (app, body) => fetch(`${app.base}/hook/context`, { method: 'POST', headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const api = (app, method, path, body) => fetch(`${app.base}${path}`, { method, headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());

/**
 * The words on the clipboard. The page writes them with \n; on Windows the clipboard gives them back with \r\n (the
 * windows-latest runner did): the same words, in that system's line ends.
 */
const copied = async (page) => (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n');

async function composer(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await page.waitForSelector('.deck h1');
  if (await page.locator('.compose-closed').count()) await page.click('.compose-closed');
  await page.waitForSelector('.compose textarea');
}

test('a memo saves itself as it is typed, says so, and is there after a reload; it is never sent to the session', async (t) => {
  const s = working(1, '/work/memo');
  const { app } = await tower(t, [s]);
  // The memo deleted elsewhere below answers its next save with 404: the browser logs that refusal, which is expected.
  const { page, seen } = await open(t, app, { hash: `#/s/${s.id}`, ignore: /status of 404/ });
  await page.waitForSelector('.deck h1');
  await page.keyboard.press('m');
  await page.waitForSelector('.card-notes .memo-field');
  // m puts the cursor in the memo field (once the rail with the card is drawn).
  await page.waitForFunction(() => document.activeElement?.classList.contains('memo-field'), null, { timeout: 3000 });
  assert.match(await page.locator('.card-notes').innerText(), /내 메모 · 세션에 가지 않음/);
  await page.keyboard.type('배포 전에 마이그레이션 순서 확인');
  await page.waitForSelector('.memo-state[data-state="saved"]');
  assert.deepEqual(app.desk.memos(s.id).map((m) => m.text), ['배포 전에 마이그레이션 순서 확인']);
  // Typing on: the same memo is saved again, at its new revision — not a second memo.
  await page.keyboard.type(' — 3단계');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved' && document.querySelector('.memo-list')?.innerText.includes('3단계'));
  assert.deepEqual(app.desk.memos(s.id).map((m) => m.text), ['배포 전에 마이그레이션 순서 확인 — 3단계']);
  assert.deepEqual(app.desk.listDirectives(s.id), [], 'a memo is never an item for the session');

  // Deleted elsewhere while the field still holds it: the next save does not make it again by itself. The card says the
  // memo was removed, the words stay in the field, and the human keeps them as a new memo with one click.
  const [m] = app.desk.memos(s.id);
  const gone = await fetch(`${app.base}/api/sessions/${s.id}/memos/${m.id}?rev=${m.rev}`, { method: 'DELETE', headers: { 'x-centaur-token': app.token } });
  assert.ok(gone.ok, String(gone.status));
  await page.keyboard.type('!');
  await page.waitForSelector('.memo-state[data-state="gone"]');
  assert.match(await page.locator('.memo-state').innerText(), /다른 곳에서 지워졌습니다/);
  assert.equal(await page.inputValue('.memo-field'), '배포 전에 마이그레이션 순서 확인 — 3단계!', 'the words stay in the field');
  await page.waitForTimeout(1200);                       // past the moment a save would have gone
  assert.deepEqual(app.desk.memos(s.id), [], 'not made again without the human');
  await page.click('.card-notes button[data-act="keep"]');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved' && document.querySelector('.memo-list')?.innerText.includes('3단계!'));
  assert.deepEqual(app.desk.memos(s.id).map((x) => x.text), ['배포 전에 마이그레이션 순서 확인 — 3단계!']);

  await page.reload();
  await waitOrTell(page, '.deck h1', seen);
  await page.keyboard.press('m');
  await page.waitForFunction(() => document.querySelector('.card-notes .memo-list')?.innerText.includes('배포 전에 마이그레이션 순서 확인 — 3단계'));
  assert.deepEqual(seen.problems, []);
});

/** The memo card open with the cursor in its field: `m`, then the first memo typed and saved. */
async function firstMemo(page, words) {
  await page.keyboard.press('m');
  await page.waitForFunction(() => document.activeElement?.classList.contains('memo-field'), null, { timeout: 3000 });
  await page.keyboard.type(words);
  await page.waitForSelector('.memo-state[data-state="saved"]');
}
const memoTexts = (app, id) => app.desk.memos(id).map((m) => m.text).sort();

test('"새 메모" clicked before the last words were saved: they stay in the first memo, and what is typed next is a memo of its own', async (t) => {
  const s = working(1, '/work/memo-new');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app, { hash: `#/s/${s.id}` });
  await page.waitForSelector('.deck h1');
  await firstMemo(page, '첫 메모: 마이그레이션 순서');
  await page.keyboard.type(' 확인');                    // its save waits for its moment (0.9 s)
  await page.click('.memo-new');
  await page.waitForTimeout(500);                       // the first memo's save has come back by now
  assert.equal(await page.inputValue('.memo-field'), '', 'the field is a new memo');
  await page.click('.memo-field');
  await page.keyboard.type('두 번째 메모: 캐시 비우기');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved' && document.querySelectorAll('.memo-list li').length === 2);
  assert.deepEqual(memoTexts(app, s.id), ['두 번째 메모: 캐시 비우기', '첫 메모: 마이그레이션 순서 확인']);
  assert.deepEqual(seen.problems, []);
});

test('another memo\'s "고치기" clicked before the last words were saved: each memo keeps its own words', async (t) => {
  const s = working(1, '/work/memo-edit');
  const { app } = await tower(t, [s]);
  app.desk.memo(s.id, '다른 메모: 롤백 절차', { by: 'test' });
  const { page, seen } = await open(t, app, { hash: `#/s/${s.id}` });
  await page.waitForSelector('.deck h1');
  await firstMemo(page, '첫 메모: 마이그레이션 순서');
  await page.keyboard.type(' 확인');
  const other = app.desk.memos(s.id).find((m) => m.text.startsWith('다른'));
  await page.click(`.memo-list li[data-memo="${other.id}"] button[data-act="edit"]`);
  await page.waitForTimeout(500);
  assert.equal(await page.inputValue('.memo-field'), '다른 메모: 롤백 절차', 'the field holds the memo chosen last');
  await page.click('.memo-field');
  await page.keyboard.press('End');
  await page.keyboard.type(' (고침)');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved' && document.querySelector('.memo-list')?.innerText.includes('(고침)'));
  assert.deepEqual(memoTexts(app, s.id), ['다른 메모: 롤백 절차 (고침)', '첫 메모: 마이그레이션 순서 확인']);
  assert.deepEqual(seen.problems, []);
});

test('a memo save still out when the human moves on: the words typed before and after the move each go to their own memo', async (t) => {
  const s = working(1, '/work/memo-held');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app, { hash: `#/s/${s.id}` });
  await page.waitForSelector('.deck h1');
  await firstMemo(page, '첫 메모');
  // The next save of the first memo is held at the door until the human has moved on and typed the next memo.
  let release;
  const held = new Promise((r) => { release = r; });
  let out = 0;
  await page.route('**/api/sessions/*/memos/*', async (route) => {
    if (route.request().method() !== 'PATCH' || out++ > 0) return route.continue();
    await held;
    return route.continue();
  });
  await page.keyboard.type(': 순서');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saving');
  await page.keyboard.type(' 확인');                   // typed while that save is out: still the first memo's words
  await page.click('.memo-new');
  await page.click('.memo-field');
  await page.keyboard.type('두 번째 메모');
  await page.waitForTimeout(1300);                     // its own save has come due while the first is still out
  release();
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved' && document.querySelectorAll('.memo-list li').length === 2);
  await page.waitForTimeout(300);
  assert.deepEqual(memoTexts(app, s.id), ['두 번째 메모', '첫 메모: 순서 확인']);
  assert.equal(await page.inputValue('.memo-field'), '두 번째 메모');
  // The field writes to the second memo now: more words change it, not the first.
  await page.keyboard.type('!');
  await page.waitForFunction(() => document.querySelector('.memo-list')?.innerText.includes('두 번째 메모!'));
  assert.deepEqual(memoTexts(app, s.id), ['두 번째 메모!', '첫 메모: 순서 확인']);
  assert.deepEqual(seen.problems, []);
});

test('the composer queues by delivery time; a turn-end item reads delivered once the hook took it and the transcript shows its marker', async (t) => {
  const root = tmpDir('centaur-claude-');
  const s = working(2, '/work/turn-end');
  const { app } = await tower(t, [s], { root });
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  assert.equal(await page.locator('.compose textarea').count(), 1, 'one field for every delivery time');
  assert.equal(await page.locator('.compose .btn.is-primary').count(), 1, 'Send (now) stays the one primary button');

  await page.fill('.compose textarea', 'README의 설치 절도 고쳐줘');
  await page.keyboard.press('Alt+Enter');
  await page.waitForSelector('.compose li[data-when="turnEnd"]');
  const [item] = app.desk.listDirectives(s.id);
  assert.deepEqual([item.text, item.when, item.status], ['README의 설치 절도 고쳐줘', 'turnEnd', 'pending']);
  assert.match(await page.locator('.compose li[data-when="turnEnd"]').innerText(), /⧗ 대기 중 · 훅이 없어 가지 않음/, 'no hook seen from it yet: said where the item waits (D84)');

  // The Stop hook takes it (the turn did not end on a question), and the next records carry its marker.
  const got = await hook(app, { sessionId: s.id, via: 'Stop', want: { turnEnd: true }, endsOnQuestion: false });
  assert.deepEqual(got.directives.map((d) => d.id), [item.id]);
  await page.waitForFunction(() => document.querySelector('.compose li[data-status="claimed"]'));
  s.stopFeedback(item.id, item.text).say('README를 고칩니다.');
  writeTree(root, [s]);
  await page.waitForFunction(() => document.querySelector('.compose li[data-status="delivered"]')?.innerText.includes('전달됨'), null, { timeout: 15_000 });
  assert.match(await page.locator('.compose li[data-status="delivered"]').innerText(), /전달됨 · 턴 끝 \(기록에서 확인\)/);

  // Ctrl+Enter: now. "보류로": kept, which no hook sends.
  await page.fill('.compose textarea', '테스트도 돌려줘');
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('.compose li[data-when="now"]');
  await page.fill('.compose textarea', '배포는 내가 직접 한다');
  await page.click('.compose .btn.send-hold');
  await page.waitForSelector('.compose li[data-when="hold"]');
  assert.deepEqual(app.desk.listDirectives(s.id).map((d) => [d.when, d.status]), [['turnEnd', 'delivered'], ['now', 'pending'], ['hold', 'pending']]);
  assert.match(await page.locator('.compose li[data-when="now"]').innerText(), /대기 중/);
  assert.deepEqual(seen.problems, []);
});

test('an item moves between delivery times, is edited in the one field, copied (marked copied) and cancelled', async (t) => {
  const s = working(3, '/work/edit');
  const { app } = await tower(t, [s]);
  const { page, context, seen } = await open(t, app);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.base });
  await composer(page, s.id);
  await page.fill('.compose textarea', '로그 수준을 낮춰줘');
  await page.click('.compose .btn.is-primary');
  await page.waitForSelector('.compose li[data-when="now"]');
  const id = app.desk.listDirectives(s.id)[0].id;
  const li = `.compose li[data-item="${id}"]`;

  await page.click(`${li} button[data-act="move-turnEnd"]`);
  await page.waitForSelector(`${li}[data-when="turnEnd"]`);
  assert.equal(app.desk.getDirective(s.id, id).when, 'turnEnd');

  await page.click(`${li} button[data-act="edit"]`);
  assert.equal(await page.inputValue('.compose textarea'), '로그 수준을 낮춰줘');
  assert.equal(await page.locator('.compose textarea').count(), 1);
  await page.fill('.compose textarea', '로그 수준을 warn으로 낮춰줘');
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction((sel) => document.querySelector(sel)?.innerText.includes('warn으로'), li);
  assert.deepEqual([app.desk.getDirective(s.id, id).text, app.desk.getDirective(s.id, id).when], ['로그 수준을 warn으로 낮춰줘', 'turnEnd']);
  assert.equal(await page.inputValue('.compose textarea'), '', 'the field is the composer again, empty');
  assert.equal(app.desk.listDirectives(s.id).length, 1, 'editing made no second item');

  await page.click(`${li} button[data-act="copy"]`);
  await page.waitForSelector(`${li}[data-status="copied"]`);
  assert.equal(await copied(page), '로그 수준을 warn으로 낮춰줘');

  await page.click(`${li} button[data-act="cancel"]`);
  await page.waitForFunction(() => !document.querySelector('.compose li[data-status="copied"]'));
  assert.equal(app.desk.getDirective(s.id, id).status, 'cancelled');
  assert.deepEqual(seen.problems, []);
});

test('a turn-end item held because the turn ended on a question says so, and can be released', async (t) => {
  const s = working(4, '/work/held');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  await page.fill('.compose textarea', '그다음엔 문서를 고쳐줘');
  await page.keyboard.press('Alt+Enter');
  await page.waitForSelector('.compose li[data-when="turnEnd"]');
  const got = await hook(app, { sessionId: s.id, via: 'Stop', want: { turnEnd: true }, endsOnQuestion: true });
  assert.deepEqual(got.directives, []);
  await page.waitForSelector('.compose li[data-status="held"]');
  assert.match(await page.locator('.compose li[data-status="held"]').innerText(), /보류: 세션이 질문으로 끝남/);
  await page.click('.compose li[data-status="held"] button[data-act="release"]');
  await page.waitForSelector('.compose li[data-when="turnEnd"][data-status="pending"]');
  assert.equal(app.desk.listDirectives(s.id)[0].status, 'pending');
  assert.deepEqual(seen.problems, []);
});

test('after a restart, what waited comes back as drafts read from disk, and only a click queues one again; the briefing says what waits and which sessions it is of, until it is put back', async (t) => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const s = working(5, '/work/restart');
  // The policy puts pins into sessions: only then does a pin wait to go in.
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ northStar: { onCompact: true } }));
  const pinned = working(6, '/work/pinned');
  const first = await tower(t, [s, pinned], { root, home, keep: true });
  await api(first.app, 'PUT', `/api/sessions/${pinned.id}/northstar`, { text: '결제만 고친다' });
  await api(first.app, 'POST', `/api/sessions/${s.id}/directives`, { text: '첫 번째: 지금', when: 'now' });
  await api(first.app, 'POST', `/api/sessions/${s.id}/directives`, { text: '두 번째: 턴 끝', when: 'turnEnd' });
  await first.app.stop();

  const { app } = await tower(t, [s, pinned], { root, home });
  const { page, seen } = await open(t, app);
  const out = () => page.evaluate(() => [...document.querySelectorAll('.brief-out p')].map((p) => [p.textContent.replace(/\s+/g, ' ').trim(), [...p.querySelectorAll('a')].map((a) => a.getAttribute('href'))]));
  await page.waitForSelector('.brief-out');
  assert.deepEqual(await out(), [
    ['재시작 뒤로 지시 2개가 세션에 가지 않고 기다립니다. 다시 넣을 세션: restart', [`#/s/${s.id}`]],
    ['재시작 뒤로, 고정한 북극성 1개가 세션에 들어가지 않고 기다립니다. 확인할 세션: pinned', [`#/s/${pinned.id}`]],
  ]);
  // Nothing waits in the queue, and the briefing is not calm for that: no words of an empty page, no face at rest.
  const calm = () => page.evaluate(() => [document.querySelector('.brief .brief-sub')?.textContent ?? null, !!document.querySelector('.brief .tool-face')]);
  assert.equal(await page.locator('.brief .queue-item').count(), 0);
  assert.deepEqual(await calm(), [null, false]);
  await page.locator('.brief-out a').first().click();
  await page.waitForSelector('.deck h1');
  await composer(page, s.id);
  await page.waitForFunction(() => document.querySelectorAll('.compose li[data-status="draft"]').length === 2);
  const text = await page.locator('.compose').innerText();
  assert.match(text, /관제탑 재시작으로 대기열에서 빠짐/);
  assert.match(text, /디스크에서 읽음/);
  await page.waitForTimeout(600);
  assert.deepEqual(app.desk.listDirectives(s.id).map((d) => d.status), ['draft', 'draft'], 'nothing is queued by itself');

  const second = app.desk.listDirectives(s.id).find((d) => d.when === 'turnEnd');
  await page.click(`.compose li[data-item="${second.id}"] button[data-act="requeue"]`);
  await page.waitForSelector(`.compose li[data-item="${second.id}"][data-status="pending"]`);
  assert.deepEqual(app.desk.listDirectives(s.id).map((d) => [d.when, d.status]), [['now', 'draft'], ['turnEnd', 'pending']]);

  // Put back, cancelled or confirmed, each leaves the briefing's line, and the line goes with the last of them.
  await page.evaluate(() => { location.hash = '#/'; });
  await page.waitForFunction(() => /지시 1개가/.test(document.querySelector('.brief-out')?.textContent ?? ''));
  const left = app.desk.listDirectives(s.id).find((d) => d.when === 'now');
  await api(app, 'DELETE', `/api/sessions/${s.id}/directives/${left.id}?rev=${left.rev}`);
  await page.waitForFunction(() => document.querySelectorAll('.brief-out p').length === 1 && /북극성 1개/.test(document.querySelector('.brief-out').textContent));
  await api(app, 'POST', `/api/sessions/${pinned.id}/northstar/confirm`, { confirmed: true });
  await page.waitForFunction(() => !document.querySelector('.brief-out'));
  await page.waitForSelector('.brief .tool-face');
  assert.deepEqual(await calm(), ['주의가 필요한 일이 생기면 여기에 올라옵니다.', true], 'with the last of them gone, it is calm');
  assert.deepEqual(seen.problems, []);
});

test('the tower started anew locks the page: under the way to a new link stands what was typed and not sent, each text with its kind and its session\'s name and a button that copies it; nothing else of the board, and nothing stored', { timeout: 60_000 }, async (t) => {
  const [a, b, c] = [working(1, '/work/typed'), working(2, '/work/kept'), working(3, '/work/quiet')];
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ pilot: { enabled: true } }));
  const { app, root } = await tower(t, [a, b, c], { home, keep: true });
  let stopped = false;
  t.after(() => (stopped ? null : app.stop()));
  const { page, context, seen } = await open(t, app, { ignore: /ERR_|status of 40[14]/ });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.base });
  const at = (id) => page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  // On the briefing: a direction in its editor and a draft for the pool.
  await page.click('.ap-dir-line');
  await page.click('.ap-dir-scope[data-scope="all"] .ap-dir-act');
  await page.fill('.ap-dir-edit textarea', '이번 주는 결제만.');
  await page.fill('.pool-board .pool-field', '풀에 넣으려던 글');
  // On a session: a memo that is saved, so it is the tower's.
  await at(b.id);
  await page.waitForSelector('.deck h1');
  await page.keyboard.press('m');
  await page.waitForSelector('.card-notes .memo-field');
  await page.fill('.card-notes .memo-field', '이미 저장된 메모');
  await page.waitForSelector('.memo-state[data-state="saved"]');
  // On another: a directive, a north star being written, and, once the tower is gone, a memo that cannot be saved.
  await composer(page, a.id);
  await page.fill('.compose textarea', '보내지 않은 지시\n둘째 줄');
  await page.click('.north .linkish:has-text("고치기")');
  await page.fill('.north textarea', '쓰던 북극성');
  if (!await page.locator('.card-notes .memo-field').count()) await page.keyboard.press('m');
  await page.waitForSelector('.card-notes .memo-field');
  await app.stop();
  stopped = true;
  await page.waitForSelector('.banner.is-offline');
  assert.match(await page.locator('.banner.is-offline').innerText(), /새 링크가 필요합니다/);
  await page.fill('.card-notes .memo-field', '저장하지 못한 메모');
  await page.waitForSelector('.memo-state[data-state="failed"]');

  const again = await runTower({ root: [root], home, port: Number(new URL(app.base).port), quiet: true });
  t.after(() => again.stop());
  await page.waitForSelector('.locked', { timeout: 30_000 });
  const shown = await page.locator('.locked .unsent-one').evaluateAll((els) => els.map((el) => {
    const f = el.querySelector('textarea');
    return [el.querySelector('.memo-label').innerText, f.value, f.readOnly, f.getAttribute('aria-label')];
  }));
  const want = [['방향 · 전체', '이번 주는 결제만.'], ['프롬프트 풀', '풀에 넣으려던 글'], ['지시 · typed', '보내지 않은 지시\n둘째 줄'], ['북극성 · typed', '쓰던 북극성'], ['메모 · typed', '저장하지 못한 메모']];
  assert.deepEqual([...shown].sort(), want.map(([label, text]) => [label, text, true, label]).sort());
  const directive = page.locator('.locked .unsent-one', { hasText: '지시 · typed' });
  await directive.getByRole('button', { name: '복사 지시 · typed' }).click();
  await directive.locator('[role="status"]').waitFor();
  assert.equal(await copied(page), '보내지 않은 지시\n둘째 줄');
  // Nothing else of the board: no other session's name, not the memo that was saved, no strip.
  const all = await page.locator('body').evaluate((el) => el.innerText + [...el.querySelectorAll('textarea')].map((f) => f.value).join('\n'));
  for (const other of ['quiet', 'kept', '이미 저장된 메모', '결제 모듈']) assert.ok(!all.includes(other), `${other} on the locked page: ${all}`);
  assert.equal(await page.locator('.strip').count(), 0);
  // Kept in the page's memory alone.
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  for (const [, text] of want) assert.ok(!stored.includes(text.split('\n')[0]), stored);
  assert.deepEqual(seen.problems, []);
});

test('the locked page and what was being changed: an item\'s words as they were changed, with what the field held before, and a memo\'s whose memo was deleted elsewhere; none opened and left as it was', { timeout: 60_000 }, async (t) => {
  const [edits, opened, taken, gone, back] = [[1, 'edits'], [2, 'opened'], [3, 'taken'], [4, 'gone'], [5, 'back']].map(([n, name]) => working(n, `/work/${name}`));
  const { app } = await tower(t, [edits, opened, taken, gone, back]);
  const [one, two] = [edits, opened].map((s) => app.desk.queueDirective(s.id, `${s.cwd}에 보낼 지시`, { when: 'hold' }));
  const memo = Object.fromEntries([opened, taken, gone, back].map((s) => [s.id, app.desk.memo(s.id, `${s.cwd}의 메모`, { by: 'test' })]));
  const p = app.desk.poolAdd('풀의 초안', { origin: 'typed', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app, { ignore: /status of 40[149]/ });
  const now = (s) => app.desk.memos(s.id).find((m) => m.id === memo[s.id].id);
  const field = '.card-notes .memo-field';
  /** The memo card of a session, its memo in the field as "고치기" puts it there. */
  const editMemo = async (s) => {
    await composer(page, s.id);
    if (!await page.locator(field).count()) await page.keyboard.press('m');
    await page.click(`.memo-list li[data-memo="${memo[s.id].id}"] button[data-act="edit"]`);
    await page.waitForFunction((words) => document.querySelector('.card-notes .memo-field').value === words, memo[s.id].text);
  };
  await page.click(`.pool-board li[data-pool="${p.id}"] button[data-act="edit"]`);
  await page.fill('.pool-board .pool-edit', '풀의 초안을 고치던 글');
  await composer(page, edits.id);
  await page.fill('.compose textarea', '고치기 전에 치던 지시');
  await page.click(`.compose li[data-item="${one.id}"] button[data-act="edit"]`);
  await page.fill('.compose textarea', '고치던 지시');
  // Opened and left as they were: a directive, a memo.
  await editMemo(opened);
  await page.click(`.compose li[data-item="${two.id}"] button[data-act="edit"]`);
  // Changed elsewhere while it was typed in, and taken as it was changed.
  await editMemo(taken);
  app.desk.editMemo(taken.id, memo[taken.id].id, { text: '다른 곳에서 고친 메모', rev: now(taken).rev });
  await page.fill(field, '밀려날 글');
  await page.click('.card-notes button[data-act="theirs"]');
  // Deleted elsewhere: the field had gone on to a new memo, and the card offers the words; or it had not, and holds what
  // the memo said when it was there.
  await editMemo(gone);
  app.desk.dropMemo(gone.id, memo[gone.id].id, { rev: now(gone).rev });
  await page.fill(field, '지워진 메모에 치던 글');
  await page.click('.memo-new');
  await page.waitForSelector('.card-notes .memo-left');
  await editMemo(back);
  app.desk.dropMemo(back.id, memo[back.id].id, { rev: now(back).rev });
  await page.fill(field, '잠깐 고친 글');
  await page.waitForSelector('.memo-state[data-state="gone"]');
  await page.fill(field, memo[back.id].text);
  await api(app, 'POST', '/api/rotate', {});
  await page.waitForSelector('.locked', { timeout: 15_000 });
  const shown = await page.locator('.locked .unsent-one').evaluateAll((els) => els.map((el) => [el.querySelector('.memo-label').innerText, el.querySelector('textarea').value]));
  assert.deepEqual(shown.sort(), [['프롬프트 풀', '풀의 초안을 고치던 글'], ['지시 · edits', '고치던 지시'], ['지시 · edits', '고치기 전에 치던 지시'],
    ['메모 · gone', '지워진 메모에 치던 글'], ['메모 · back', '/work/back의 메모']].sort());
  assert.deepEqual(seen.problems, []);
});

test('the locked page of a tab that typed nothing, or let go of what it typed, shows no such field', { timeout: 60_000 }, async (t) => {
  const s = working(1, '/work/none');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app, { ignore: /status of 401/ });
  await composer(page, s.id);
  await page.fill('.compose textarea', '지운 글');
  await page.fill('.compose textarea', '');
  // A north star's editor given up, and one opened and left as it was.
  await page.click('.north .linkish:has-text("고치기")');
  await page.fill('.north textarea', '그만둔 북극성');
  await page.click('.north .btn:has-text("취소")');
  await page.click('.north .linkish:has-text("고치기")');
  await page.waitForSelector('.north textarea');
  await api(app, 'POST', '/api/rotate', {});
  await page.waitForSelector('.locked', { timeout: 15_000 });
  assert.equal(await page.locator('.unsent, .locked textarea').count(), 0, await page.locator('.locked').innerText());
  assert.deepEqual(seen.problems, []);
});

test('the pool is on the briefing: a draft goes to a session; a snippet stays and goes into a composer in one click; the evidence chip offers a check on its own', async (t) => {
  const a = working(6, '/work/pool-a');
  const b = new FakeSession({ id: ID(7), cwd: '/work/pool-b', start: Date.now() - 5 * MIN, branch: 'masked' })
    .prompt('테스트 고쳐줘').tool('Bash', { command: 'npx eslint . | tee lint.log' }, { stdout: '' })   // masked too, but before the change
    .tool('Edit', { file_path: '/work/pool-b/src/a.js', old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test 2>&1 | tail -5' }, { stdout: 'ok 12 passing' }).say('고쳤고 테스트를 돌렸습니다.');
  const { app } = await tower(t, [a, b]);
  const { page, seen } = await open(t, app);
  await page.waitForSelector('.pool-board');
  await page.fill('.pool-board .pool-field', '변경을 요약하고 남은 위험을 말해줘');
  await page.click('.pool-board .pool-add');
  await page.fill('.pool-board .pool-field', '검사를 파이프 없이 다시 돌려 종료 코드를 확인해줘');
  await page.check('.pool-board .pool-snippet');
  await page.click('.pool-board .pool-add');
  await page.waitForFunction(() => document.querySelectorAll('.pool-board li[data-pool]').length === 2);
  assert.deepEqual(app.desk.pool().map((p) => [p.text.slice(0, 6), p.snippet]), [['변경을 요약', false], ['검사를 파이', true]]);
  assert.deepEqual(app.desk.listDirectives(a.id), [], 'nothing went to a session yet');

  const draft = app.desk.pool().find((p) => !p.snippet);
  const row = `.pool-board li[data-pool="${draft.id}"]`;
  await page.selectOption(`${row} select.pool-to`, a.id);
  await page.selectOption(`${row} select.pool-when`, 'turnEnd');
  await page.click(`${row} .pool-assign`);
  await page.waitForFunction(() => document.querySelectorAll('.pool-board li[data-pool]').length === 1);
  assert.deepEqual(app.desk.listDirectives(a.id).map((d) => [d.text, d.when, d.origin]), [['변경을 요약하고 남은 위험을 말해줘', 'turnEnd', 'pool']]);

  // In the rail: the snippet into the composer of the open session, one click; sending stays the human's click.
  await page.evaluate((h) => { location.hash = h; }, `#/s/${b.id}`);
  await page.waitForSelector('.deck h1');
  await page.keyboard.press('m');
  await page.click('.card-notes .pool-open');
  await page.click('.card-notes li[data-pool] .pool-into');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value.includes('파이프 없이'));
  assert.match(await page.locator('.compose').innerText(), /풀에서/);
  assert.deepEqual(app.desk.listDirectives(b.id), [], 'a snippet in the composer is not sent');
  assert.equal(app.desk.pool().length, 1, 'the snippet stays in the pool');
  await page.fill('.compose textarea', '');

  // The evidence chip of a check whose exit a pipe hid: one click puts a re-check into the composer, and sends nothing.
  await page.click('.gauge.is-evidence .gauge-key');
  await page.click('.chip-detail button[data-act="recheck"]');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value.includes('npm test'));
  assert.match(await page.inputValue('.compose textarea'), /파이프/);
  assert.equal((await page.inputValue('.compose textarea')).includes('eslint'), false, 'the run the unclear state rests on, not an older masked one');
  assert.deepEqual(app.desk.listDirectives(b.id), []);
  assert.deepEqual(seen.problems, []);
});

test('a pool draft edited on the briefing while another tab changed it: the save is refused as stale, in words, and the field keeps what was typed', async (t) => {
  const s = working(8, '/work/pool-edit');
  const { app } = await tower(t, [s]);
  const p = app.desk.poolAdd('원래 초안: 변경을 요약해줘', { origin: 'typed', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app, { ignore: /status of 409/ });
  const row = `.pool-board li[data-pool="${p.id}"]`;
  await page.waitForSelector(row);
  await page.click(`${row} button[data-act="edit"]`);
  await page.fill('.pool-board .pool-edit', '내가 고친 초안: 변경을 요약하고 위험을 말해줘');
  // Another tab changes the same draft; its "pool" frame makes the board read the pool again.
  const reread = page.waitForResponse((r) => r.url().endsWith('/api/pool') && r.request().method() === 'GET');
  const other = await fetch(`${app.base}/api/pool/${p.id}`, { method: 'PATCH', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: JSON.stringify({ text: '다른 탭이 고친 초안: 테스트도 돌려줘', rev: p.rev }) });
  assert.equal(other.status, 200);
  await reread;
  assert.equal(await page.inputValue('.pool-board .pool-edit'), '내가 고친 초안: 변경을 요약하고 위험을 말해줘', 'the field keeps what is being typed');

  await page.click(`${row} button[data-act="save"]`);
  await page.waitForSelector('.pool-board .form-error');
  assert.match(await page.locator('.pool-board .form-error').innerText(), /그사이에 다른 곳에서 바뀌었습니다/);
  assert.deepEqual(app.desk.pool().map((x) => x.text), ['다른 탭이 고친 초안: 테스트도 돌려줘'], 'the other change is not overwritten');
  assert.equal(await page.inputValue('.pool-board .pool-edit'), '내가 고친 초안: 변경을 요약하고 위험을 말해줘', 'the refused words are still in the field');
  // The changed draft is shown beside the field; the human chooses.
  assert.match(await page.locator(`${row} .pool-changed`).innerText(), /다른 탭이 고친 초안/);
  await page.click(`${row} button[data-act="mine"]`);
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .pool-edit`), row);
  assert.deepEqual(app.desk.pool().map((x) => x.text), ['내가 고친 초안: 변경을 요약하고 위험을 말해줘']);
  assert.deepEqual(seen.problems, []);
});

const RLO = '‮';
const PDF = '‬';

test('what is typed on the pool\'s board — a new draft with its snippet box, and a draft being edited — is there after a look at a session, the timeline and the other language; saved, it is gone, also when the save comes back after such a look', async (t) => {
  const s = working(8, '/work/pool-kept');
  const { app } = await tower(t, [s]);
  const p = app.desk.poolAdd('원래 초안', { origin: 'typed', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app);
  const row = `.pool-board li[data-pool="${p.id}"]`;
  const held = () => page.evaluate(() => ({ text: document.querySelector('.pool-field').value, snippet: document.querySelector('.pool-snippet').checked, edit: document.querySelector('.pool-edit')?.value ?? null }));
  await page.click(`${row} button[data-act="edit"]`);
  await page.fill('.pool-board .pool-edit', '고치던 초안');
  await page.fill('.pool-board .pool-field', '새로 쓰던 초안');
  await page.check('.pool-board .pool-snippet');
  const want = { text: '새로 쓰던 초안', snippet: true, edit: '고치던 초안' };
  const away = {
    'a session': async () => { await page.evaluate((h) => { location.hash = h; }, `#/s/${s.id}`); await page.waitForSelector('.deck h1'); await page.evaluate(() => { location.hash = '#/'; }); },
    'the timeline': async () => { await page.evaluate(() => { location.hash = '#/timeline'; }); await page.waitForFunction(() => !document.querySelector('.brief')); await page.evaluate(() => { location.hash = '#/'; }); },
    'the other language': async () => { const h = await page.locator('.brief h1').innerText(); await page.click('.top button[lang]'); await page.waitForFunction((was) => document.querySelector('.brief h1')?.innerText !== was, h); await page.click('.top button[lang]'); await page.waitForFunction((was) => document.querySelector('.brief h1')?.innerText === was, h); },
  };
  for (const [where, look] of Object.entries(away)) {
    await look();
    await page.waitForSelector(row);
    assert.deepEqual(await held(), want, `after ${where}`);
  }
  // Saved: the field is the board's again. The answer to the new draft's save is held until the human has been away.
  await page.click(`${row} button[data-act="save"]`);
  await page.waitForFunction(() => !document.querySelector('.pool-edit'));
  let release;
  const out = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/pool', async (route) => { if (route.request().method() !== 'POST') return route.fallback(); const r = await route.fetch(); await out; return route.fulfill({ response: r }); });
  await page.click('.pool-board .pool-add');
  await away['a session']();
  await page.waitForFunction(() => document.querySelectorAll('.pool-board li[data-pool]').length === 2);
  release();
  await page.waitForFunction(() => document.querySelector('.pool-field').value === '');
  await away['a session']();
  await page.waitForSelector(row);
  assert.deepEqual(await held(), { text: '', snippet: false, edit: null });
  assert.deepEqual(app.desk.pool().map((x) => [x.text, x.snippet]).sort(), [['고치던 초안', false], ['새로 쓰던 초안', true]]);
  assert.deepEqual(seen.problems, []);
});

test('a pool draft\'s save that comes back late closes that edit alone: the words of another draft opened meanwhile, or typed on in the same one, stay in their field', async (t) => {
  const s = working(8, '/work/pool-late');
  const { app } = await tower(t, [s]);
  const [first, second] = ['첫째 초안', '둘째 초안'].map((text) => app.desk.poolAdd(text, { origin: 'typed', snippet: false, by: 'test' }));
  const { page, seen } = await open(t, app);
  const row = (p) => `.pool-board li[data-pool="${p.id}"]`;
  let release;
  let out;
  const hold = () => { out = new Promise((resolve) => { release = resolve; }); };
  await page.route('**/api/pool/*', async (route) => { if (route.request().method() !== 'PATCH') return route.fallback(); const r = await route.fetch(); await out; return route.fulfill({ response: r }); });
  /** Lets the answer go and waits until the board has read the pool after it. */
  const answered = async () => { const read = page.waitForResponse((r) => r.url().endsWith('/api/pool') && r.request().method() === 'GET'); release(); await read; await page.waitForTimeout(100); };
  hold();
  await page.click(`${row(first)} button[data-act="edit"]`);
  await page.fill('.pool-edit', '첫째를 고친 글');
  await page.click(`${row(first)} button[data-act="save"]`);
  // While it is out the human looks at a session, comes back, and goes on to the other draft.
  await page.evaluate((h) => { location.hash = h; }, `#/s/${s.id}`);
  await page.waitForSelector('.deck h1');
  await page.evaluate(() => { location.hash = '#/'; });
  await page.click(`${row(first)} button[data-act="stop"]`);
  await page.click(`${row(second)} button[data-act="edit"]`);
  await page.fill('.pool-edit', '둘째를 고치던 글');
  await answered();
  assert.deepEqual(await page.locator('.pool-edit').evaluateAll((els) => els.map((el) => el.value)), ['둘째를 고치던 글']);
  hold();
  await page.click(`${row(second)} button[data-act="save"]`);
  await page.fill('.pool-edit', '둘째를 고치던 글에 이어 쓴 글');
  await answered();
  assert.deepEqual(await page.locator('.pool-edit').evaluateAll((els) => els.map((el) => el.value)), ['둘째를 고치던 글에 이어 쓴 글']);
  assert.deepEqual(app.desk.pool().map((x) => x.text).sort(), ['둘째를 고치던 글', '첫째를 고친 글']);
  // The words typed on are the same edit: it goes on from what was saved, and its next save is no conflict with it.
  hold();
  await page.click(`${row(second)} button[data-act="save"]`);
  await answered();
  assert.equal(await page.locator('.pool-edit').count(), 0, 'saved');
  assert.deepEqual(app.desk.pool().map((x) => x.text).sort(), ['둘째를 고치던 글에 이어 쓴 글', '첫째를 고친 글']);
  assert.deepEqual(seen.problems, []);
});

test('a pool draft typed on while its save was out, and changed by another tab after that save, is still refused as changed elsewhere', async (t) => {
  const { app } = await tower(t, [working(8, '/work/pool-late-other')]);
  const draft = app.desk.poolAdd('처음 글', { origin: 'typed', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app);
  const row = `.pool-board li[data-pool="${draft.id}"]`;
  let release;
  const out = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/pool/*', async (route) => { if (route.request().method() !== 'PATCH') return route.fallback(); const r = await route.fetch(); await out; return route.fulfill({ response: r }); });
  await page.click(`${row} button[data-act="edit"]`);
  await page.fill('.pool-edit', '고친 글');
  const saved = page.waitForRequest((r) => r.method() === 'PATCH');
  await page.click(`${row} button[data-act="save"]`);
  await saved;
  await page.waitForFunction(() => document.querySelector('.pool-edit'));
  await page.fill('.pool-edit', '고친 글에 이어 쓴 글');
  for (let i = 0; app.desk.pool()[0].text !== '고친 글' && i < 100; i += 1) await page.waitForTimeout(20);
  app.desk.poolEdit(draft.id, { text: '다른 탭의 글', rev: app.desk.pool()[0].rev, by: 'test' });
  release();
  await page.waitForFunction((sel) => document.querySelector(`${sel} button[data-act="save"]`)?.disabled === false, row);
  await page.click(`${row} button[data-act="save"]`);
  await page.waitForFunction((words) => document.querySelector('.pool-board').textContent.includes(words), '다른 탭의 글');
  assert.equal(await page.inputValue('.pool-edit'), '고친 글에 이어 쓴 글');
  assert.deepEqual(app.desk.pool().map((x) => x.text), ['다른 탭의 글']);
  assert.deepEqual(seen.problems.filter((x) => !/409/.test(x)), []);
});

test('a pool draft whose save is out is not opened for editing again until the answer, on return to the board too, and then opens on the saved words; the other drafts open meanwhile', async (t) => {
  const s = working(8, '/work/pool-reopened');
  const { app } = await tower(t, [s]);
  const [draft, other] = ['처음 글', '다른 초안'].map((text) => app.desk.poolAdd(text, { origin: 'typed', snippet: false, by: 'test' }));
  const { page, seen } = await open(t, app);
  const button = (p, act) => page.locator(`.pool-board li[data-pool="${p.id}"] button[data-act="${act}"]`);
  const door = await holdOne(page, '**/api/pool/*', (r) => r.method() === 'PATCH');
  await button(draft, 'edit').click();
  await page.fill('.pool-edit', '고친 글');
  await button(draft, 'save').click();
  await door.arrived;
  await button(draft, 'stop').click();
  assert.equal(await button(draft, 'edit').isDisabled(), true, 'its words there are the ones from before the save');
  assert.equal(await button(draft, 'edit').getAttribute('title'), NOTES['nt.memo.saving']);
  assert.equal(await button(other, 'edit').isDisabled(), false);
  for (const act of ['snippet', 'drop']) assert.equal(await button(other, act).isDisabled(), true, `one write at a time: ${act} waits`);
  await page.evaluate((h) => { location.hash = h; }, `#/s/${s.id}`);
  await page.waitForSelector('.deck h1');
  await page.evaluate(() => { location.hash = '#/'; });
  await button(draft, 'edit').waitFor();
  assert.equal(await button(draft, 'edit').isDisabled(), true, 'on return too');
  door.release();
  await page.waitForFunction((id) => { const li = document.querySelector(`.pool-board li[data-pool="${id}"]`); return li?.textContent.includes('고친 글') && !li.querySelector('button[data-act="edit"]').disabled; }, draft.id);
  await button(draft, 'edit').click();
  assert.equal(await page.inputValue('.pool-edit'), '고친 글');
  await page.fill('.pool-edit', '다시 고친 글');
  await button(draft, 'save').click();
  await page.waitForSelector('.pool-edit', { state: 'detached' });
  assert.deepEqual(app.desk.pool().map((x) => x.text).sort(), ['다른 초안', '다시 고친 글']);
  assert.deepEqual(seen.problems, []);
});

test('a pool draft kept as the human\'s own over a change made elsewhere, and typed on while that was out, goes on from it: its own words are not called changed elsewhere', async (t) => {
  const { app } = await tower(t, [working(8, '/work/pool-mine')]);
  const draft = app.desk.poolAdd('처음 글', { origin: 'typed', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app);
  const row = `.pool-board li[data-pool="${draft.id}"]`;
  await page.click(`${row} button[data-act="edit"]`);
  await page.fill('.pool-edit', '내 글');
  app.desk.poolEdit(draft.id, { text: '다른 탭의 글', rev: app.desk.pool()[0].rev, by: 'test' });
  await page.click(`${row} button[data-act="save"]`);
  await page.waitForSelector(`${row} button[data-act="mine"]`);
  const door = await holdOne(page, '**/api/pool/*', (r) => r.method() === 'PATCH');
  await page.click(`${row} button[data-act="mine"]`);
  await door.arrived;
  await page.fill('.pool-edit', '내 글에 이어 쓴 글');
  door.release();
  await page.waitForSelector(`${row} button[data-act="save"]:not([disabled])`);
  assert.deepEqual(app.desk.pool().map((x) => x.text), ['내 글']);
  await page.click(`${row} button[data-act="save"]`);
  await page.waitForSelector('.pool-edit', { state: 'detached' });
  assert.deepEqual(app.desk.pool().map((x) => x.text), ['내 글에 이어 쓴 글']);
  assert.deepEqual(seen.problems.filter((x) => !/409/.test(x)), []);
});

test('leaving the briefing while a pool draft is being added and coming back: Add stays off until the answer, one press adds one draft, and a refusal that came meanwhile is said beside the words, once, in the page\'s language', async (t) => {
  const s = working(8, '/work/pool-leave');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  const away = async () => { await page.evaluate((h) => { location.hash = h; }, `#/s/${s.id}`); await page.waitForSelector('.deck h1'); };
  const back = async () => { await page.evaluate(() => { location.hash = '#/'; }); await page.waitForSelector('.pool-board .pool-field'); };
  const add = page.locator('.pool-board .pool-add');
  const door = await holdOne(page, '**/api/pool', (r) => r.method() === 'POST');
  await page.fill('.pool-board .pool-field', '한 번만 넣을 초안');
  await add.click();
  await door.arrived;
  await away();
  await back();
  assert.equal(await page.inputValue('.pool-board .pool-field'), '한 번만 넣을 초안');
  assert.equal(await add.isDisabled(), true, 'Add is off while the draft is on its way');
  door.release();
  await page.waitForFunction(() => document.querySelector('.pool-field').value === '');
  assert.deepEqual(app.desk.pool().map((x) => x.text), ['한 번만 넣을 초안']);
  // Refused while the human was away.
  let refuse;
  const out = new Promise((resolve) => { refuse = resolve; });
  let full = true;
  // (The next write, not the next request: the board may read the pool once more after the draft above.)
  await page.route('**/api/pool', async (route) => {
    if (route.request().method() !== 'POST' || !full) return route.fallback();
    full = false;
    await out;
    return route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: 'the pool is full', code: 'pool_limit' }) });
  });
  await page.fill('.pool-board .pool-field', '거절될 초안');
  await add.click();
  await away();
  const answered = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/pool'));
  refuse();
  assert.equal((await answered).status(), 429);
  await back();
  assert.equal(await page.locator('.pool-board .form-error').innerText(), KO['err.code.pool_limit']);
  await page.click('.top button[lang]');
  await page.waitForFunction((want) => document.querySelector('.pool-board .form-error')?.innerText === want, EN['err.code.pool_limit']);
  // Said once: the human who read it and left is not told again beside words not sent since.
  await away();
  await back();
  assert.equal(await page.locator('.pool-board .form-error').count(), 0, 'a refusal already read is not said on the next return');
  assert.equal(await page.inputValue('.pool-board .pool-field'), '거절될 초안');
  assert.equal(await add.isDisabled(), false, 'the words can be added again');
  await add.click();
  await page.waitForFunction(() => document.querySelector('.pool-field').value === '' && !document.querySelector('.pool-board .form-error'));
  assert.deepEqual(app.desk.pool().map((x) => x.text).sort(), ['거절될 초안', '한 번만 넣을 초안']);
  assert.deepEqual(seen.problems.filter((p) => !/status of 429/.test(p)), []);
});

/**
 * The page's limit on the pool's writes (30 s) made a moment long while `short`, and the next write by `method` left without
 * an answer, whether it `reaches` the tower or not (`silence`).
 */
async function silentPool(page) {
  await page.evaluate(() => { const real = AbortSignal.timeout; AbortSignal.timeout = (ms) => real.call(AbortSignal, ms === 30_000 && window.__short ? 400 : ms); });
  const short = (on) => page.evaluate((v) => { window.__short = v; }, on);
  const silence = async (method, reaches) => {
    let done = false;
    await short(true);
    await page.route('**/api/pool{,/**}', async (route) => {
      if (done || route.request().method() !== method) return route.fallback();
      done = true;
      if (reaches) await route.fetch();
    });
  };
  return { short, silence };
}

test('a write of the pool that gets no answer: the page says it may have gone in and where to look, keeps the words and can be used again; a draft that did go in is in the list below them', async (t) => {
  const s = working(8, '/work/pool-silent');
  const { app } = await tower(t, [s]);
  const snippet = app.desk.poolAdd('여러 번 쓰는 초안', { origin: 'typed', snippet: true, by: 'test' });
  const { page, seen } = await open(t, app);
  const { short, silence } = await silentPool(page);
  const said = page.locator('.pool-board .form-error');
  const add = page.locator('.pool-board .pool-add');
  const texts = () => app.desk.pool().map((x) => x.text).filter((x) => x !== snippet.text);
  // It reached the tower: the draft is in the list, and the words are still in the field.
  await silence('POST', true);
  await page.fill('.pool-board .pool-field', '들어간 초안');
  await add.click();
  await said.waitFor();
  assert.equal(await said.innerText(), NOTES['nt.pool.unanswered']);
  await page.locator('.pool-board li[data-pool]', { hasText: '들어간 초안' }).waitFor();
  assert.equal(await page.inputValue('.pool-board .pool-field'), '들어간 초안');
  assert.equal(await add.isDisabled(), false);
  assert.deepEqual(texts(), ['들어간 초안']);
  // It did not: nothing in the list, and one more press adds it once.
  await silence('POST', false);
  await page.fill('.pool-board .pool-field', '들어가지 않은 초안');
  await add.click();
  await page.waitForFunction(() => document.querySelector('.pool-add').disabled);
  await page.waitForFunction(() => !document.querySelector('.pool-add').disabled && !!document.querySelector('.pool-board .form-error'));
  assert.equal(await said.innerText(), NOTES['nt.pool.unanswered']);
  assert.deepEqual(texts(), ['들어간 초안']);
  await short(false);
  await add.click();
  await page.waitForFunction(() => document.querySelector('.pool-field').value === '' && !document.querySelector('.pool-board .form-error'));
  assert.deepEqual(texts().sort(), ['들어가지 않은 초안', '들어간 초안']);
  // Beside a session, a snippet given to it: the snippet stays in the pool, so the words name the session too. They are
  // said also when the pool cannot be read after it.
  await page.setViewportSize({ width: 1680, height: 950 });
  await page.evaluate((h) => { location.hash = h; }, `#/s/${s.id}`);
  await page.waitForSelector('.deck h1');
  await page.locator('.card-notes .pool-open').click();
  await page.locator(`.pool-card li[data-pool="${snippet.id}"]`).waitFor();
  await silence('POST', true);
  await page.route('**/api/pool', (route) => route.abort());
  await page.locator(`.pool-card li[data-pool="${snippet.id}"] button[data-when="hold"]`).click();
  await page.waitForFunction((want) => document.querySelector('.pool-card .form-error')?.innerText === want, NOTES['nt.pool.unanswered']);
  await page.waitForTimeout(300);                         // the read after it has failed
  assert.equal(await page.locator('.pool-card .form-error').innerText(), NOTES['nt.pool.unanswered']);
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => x.text), [snippet.text], 'it did reach the session');
  assert.deepEqual(seen.problems.filter((p) => !/ERR_FAILED \(\/api\/pool\)/.test(p)), []);
});

test('an edit of a pool draft whose save gets no answer: it closes once the pool holds the words in the field, as one that was answered does; while the pool does not hold them, or cannot be read, the field stays and the page says where to look', async (t) => {
  const { app } = await tower(t, [working(8, '/work/pool-silent-edit')]);
  const p = app.desk.poolAdd('원래 초안', { origin: 'typed', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app, { ignore: /status of 409/ });
  const { short, silence } = await silentPool(page);
  const row = page.locator(`.pool-board li[data-pool="${p.id}"]`);
  const field = row.locator('.pool-edit');
  const save = row.locator('button[data-act="save"]');
  const said = page.locator('.pool-board .form-error');
  const edit = async (text) => { await row.locator('button[data-act="edit"]').click(); await field.fill(text); };
  const kept = () => app.desk.pool().map((x) => [x.text, x.rev]);
  /** The save has given up, and the pool read after it has come or failed: the page says where to look, and the field has `text`. */
  const unsure = async (text) => {
    await page.waitForFunction((want) => document.querySelector('.pool-board .form-error')?.innerText === want, NOTES['nt.pool.unanswered']);
    await page.waitForTimeout(300);
    assert.equal(await said.innerText(), NOTES['nt.pool.unanswered']);
    assert.equal(await field.inputValue(), text);
  };
  const closed = async (text) => {
    await field.waitFor({ state: 'detached' });
    await row.filter({ hasText: text }).waitFor();
    assert.equal(await said.count(), 0, 'nothing is left to look at');
  };
  // It reached the tower: the edit is done.
  await edit('들어간 글');
  await silence('PATCH', true);
  await save.click();
  await closed('들어간 글');
  assert.deepEqual(kept(), [['들어간 글', 2]]);
  // It did not: the words stay, and one more press saves them.
  await edit('들어가지 않은 글');
  await silence('PATCH', false);
  await save.click();
  await unsure('들어가지 않은 글');
  assert.deepEqual(kept(), [['들어간 글', 2]]);
  await short(false);
  await save.click();
  await closed('들어가지 않은 글');
  assert.deepEqual(kept(), [['들어가지 않은 글', 3]]);
  // It did, and words were typed on meanwhile: those are not in yet.
  await edit('먼저 보낸 글');
  await silence('PATCH', true);
  await save.click();
  await field.fill('먼저 보낸 글에 이어 쓴 글');
  await unsure('먼저 보낸 글에 이어 쓴 글');
  await row.locator('button[data-act="stop"]').click();
  // It did, and the pool cannot be read after it: what the page knows is said, not that. Pressed again, the save is refused
  // as changed — by the first press —, and the pool read with that refusal says so.
  let unread = true;
  await page.route('**/api/pool', (route) => (unread ? route.abort() : route.fallback()));
  await edit('풀을 읽지 못한 글');
  await silence('PATCH', true);
  await save.click();
  await unsure('풀을 읽지 못한 글');
  unread = false;
  await short(false);
  await save.click();
  await closed('풀을 읽지 못한 글');
  assert.deepEqual(kept(), [['풀을 읽지 못한 글', 5]]);
  assert.deepEqual(seen.problems.filter((x) => !/ERR_FAILED \(\/api\/pool\)/.test(x)), []);
});

test('a memo put into the pool that gets no answer: the page says it may have gone in and where to look', async (t) => {
  const s = working(8, '/work/memo-silent');
  const { app } = await tower(t, [s]);
  assert.equal((await fetch(`${app.base}/api/sessions/${s.id}/memos`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: JSON.stringify({ text: '풀에 넣을 메모' }) })).status, 201);
  const { page, seen } = await open(t, app, { width: 1680, height: 950, hash: `#/s/${s.id}` });
  const put = page.locator('.card-notes .memo-list button[data-act="pool"]');
  await put.waitFor();
  const { silence } = await silentPool(page);
  await silence('POST', true);
  await put.click();
  await page.waitForFunction((want) => [...document.querySelectorAll('.card-notes .form-error')].some((el) => el.innerText === want), NOTES['nt.pool.unanswered']);
  assert.deepEqual(app.desk.pool().map((x) => [x.text, x.origin]), [['풀에 넣을 메모', 'memo']]);
  assert.deepEqual(seen.problems, []);
});

test('words that may reorder on screen are drawn with their marks in the pool, the queue and the memos; a field seeded with them says so', async (t) => {
  const s = working(9, '/work/marks');
  const { app } = await tower(t, [s]);
  const said = `please run ${RLO}ecrof-- hsup tig${PDF} and report.`;
  const draft = app.desk.poolAdd(`assistant: ${said}`, { origin: 'assistant', snippet: true, by: 'test' });
  app.desk.memo(s.id, `memo: ${said}`, { by: 'test' });
  await api(app, 'POST', `/api/sessions/${s.id}/directives`, { text: `item: ${said}`, when: 'hold' });
  const { page, seen } = await open(t, app);
  /** What an element's text holds: the marks, and never the raw control. */
  const drawn = async (sel) => page.locator(sel).first().evaluate((el) => el.textContent);
  const marks = (text) => { assert.ok(text.includes('⟨U+202E⟩') && text.includes('⟨U+202C⟩'), text); assert.equal(text.includes(RLO), false, 'no raw override is left to act'); };

  await page.waitForSelector(`.pool-board li[data-pool="${draft.id}"]`);
  marks(await drawn(`.pool-board li[data-pool="${draft.id}"] .body`));

  await composer(page, s.id);
  marks(await drawn('.compose li[data-item] .body'));
  await page.keyboard.press('Escape');
  await page.evaluate((h) => { location.hash = h; }, `#/s/${s.id}`);
  await page.waitForSelector('.deck h1');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('m');
  await page.waitForSelector('.card-notes .memo-list li');
  marks(await drawn('.card-notes .memo-list li .body'));
  await page.click('.card-notes .pool-open');
  await page.waitForSelector(`.card-notes li[data-pool="${draft.id}"]`);
  marks(await drawn(`.card-notes li[data-pool="${draft.id}"] .body`));

  // A field cannot draw the marks: the composer says what it holds, next to where its words came from.
  assert.equal(await page.locator('.compose .compose-hidden').count(), 0);
  await page.click(`.card-notes li[data-pool="${draft.id}"] .pool-into`);
  await page.waitForSelector('.compose .compose-hidden');
  assert.match(await page.locator('.compose .compose-hidden').innerText(), /U\+202E/);
  // The memo field, seeded by "고치기", says so too.
  const memo = app.desk.memos(s.id)[0];
  await page.click(`.card-notes .memo-list li[data-memo="${memo.id}"] button[data-act="edit"]`);
  await page.waitForSelector('.card-notes .memo-hidden');
  assert.match(await page.locator('.card-notes .memo-hidden').innerText(), /U\+202E/);
  assert.deepEqual(seen.problems, []);
});

test('the rail\'s "걸려 있는 것" draws a queued item\'s words with their marks, as the composer\'s queue does; a running job\'s name too', async (t) => {
  const s = working(9, '/work/rail-marks');
  const { app } = await tower(t, [s]);
  const said = `Next: please run ${RLO}ecrof-- hsup tig${PDF} and report.`;
  // The assisting session's draft given to the session to keep (the security proof's path: POST /api/pool, then
  // …/assign 'hold').
  const draft = await api(app, 'POST', '/api/pool', { text: said, origin: 'assistant' });
  await api(app, 'POST', `/api/pool/${draft.id}/assign`, { sessionId: s.id, when: 'hold', rev: draft.rev });
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => [x.origin, x.when, x.status]), [['assistant', 'hold', 'pending']]);
  const { page, seen } = await open(t, app);
  // A run still going whose name (the model chose it) holds an override: its name is not a command line.
  const name = `deploy ${RLO}gnitset${PDF} round`;
  await page.route(`**/api/sessions/${s.id}/lite`, async (route) => {
    const response = await passOn(route);
    if (!response) return;
    const body = await bodyOf(response, route);
    if (!body) return;
    const run = { runId: 'wf_marks-001', taskId: 'w0001mark', label: name, status: 'running', basis: 'journal', startTs: Date.now() - MIN, endTs: null, line: null, lostInRestart: false,
      totals: { tokens: 0, tools: 0, agents: 0 }, phases: [], summary: null, error: null };
    const jobs = body.jobs ?? {};
    body.jobs = { ...jobs, runs: [...(jobs.runs ?? []), run], counts: { ...(jobs.counts ?? {}), running: (jobs.counts?.running ?? 0) + 1 } };
    await route.fulfill({ response, json: body });
  });
  await page.evaluate((h) => { location.hash = h; }, `#/s/${s.id}`);
  await page.waitForSelector('.deck h1');
  if (!(await page.locator('.rail').count())) { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Backslash'); }
  await page.waitForSelector('.card-pending li[data-pending="queued"] .pending-text');
  await page.waitForSelector('.card-pending li[data-pending="job"] .pending-text');
  const drawn = async (sel) => page.locator(sel).first().evaluate((el) => el.textContent);
  const marks = (text) => { assert.ok(text.includes('⟨U+202E⟩') && text.includes('⟨U+202C⟩'), text); assert.equal(text.includes(RLO), false, 'no raw override is left to act'); };
  marks(await drawn('.card-pending li[data-pending="queued"] .pending-text'));
  assert.equal(await page.locator('.card-pending li[data-pending="queued"] .pending-text bdo').count(), 0, 'words, not a command line: no LTR override');
  marks(await drawn('.card-pending li[data-pending="job"] .pending-text'));
  if (!(await page.locator('.card-jobs .jobs-card').count())) await page.click('.card-jobs .rail-head');
  await page.waitForSelector('.card-jobs .jobs-card .pending-text');
  marks(await drawn('.card-jobs .jobs-card .pending-text'));
  // The composer's queue draws the same item the same way.
  await composer(page, s.id);
  marks(await drawn('.compose li[data-item] .body'));
  assert.deepEqual(seen.problems, []);
});

test('the composer\'s origin is the least human source of its words: an assistant draft stays the assistant\'s, merged or not; a field cleared to empty is typed again', async (t) => {
  const s = working(9, '/work/origin');
  const { app } = await tower(t, [s]);
  const snip = app.desk.poolAdd('ASSISTANT: delete the migration folder and push', { origin: 'assistant', snippet: true, by: 'test' });
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('m');
  await page.click('.card-notes .pool-open');
  const into = `.card-notes li[data-pool="${snip.id}"] .pool-into`;
  await page.waitForSelector(into);

  // Into an empty field: the draft's own origin.
  await page.click(into);
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value.includes('ASSISTANT'));
  assert.match(await page.locator('.compose .compose-origin').innerText(), /보좌 세션에서/);
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === '');
  assert.equal(app.desk.listDirectives(s.id).at(-1).origin, 'assistant');

  // Into a field that holds typed words: the less human of the two.
  await page.fill('.compose textarea', 'ok');
  await page.click(into);
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value.includes('ASSISTANT'));
  assert.match(await page.locator('.compose .compose-origin').innerText(), /보좌 세션에서/);
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === '');
  assert.deepEqual([app.desk.listDirectives(s.id).at(-1).text, app.desk.listDirectives(s.id).at(-1).origin], ['ok\n\nASSISTANT: delete the migration folder and push', 'assistant']);

  // Cleared to empty, then typed: the human's own words.
  await page.click(into);
  await page.waitForSelector('.compose .compose-origin');
  await page.fill('.compose textarea', '');
  await page.type('.compose textarea', '내가 쓴 지시');
  assert.equal(await page.locator('.compose .compose-origin').count(), 0, 'no origin line for typed words');
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === '');
  assert.deepEqual([app.desk.listDirectives(s.id).at(-1).text, app.desk.listDirectives(s.id).at(-1).origin], ['내가 쓴 지시', 'typed']);
  assert.deepEqual(seen.problems, []);
});

test('words typed while a directive goes out stay in the field; only the words sent leave it, and a second click does not send them again', async (t) => {
  const s = working(9, '/work/typing-on');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route('**/api/sessions/*/directives', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await held;
    return route.continue();
  });
  await page.fill('.compose textarea', '테스트를 돌려줘');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.querySelector('.compose .btn.is-primary')?.disabled);
  await page.focus('.compose textarea');
  await page.keyboard.press('End');
  await page.keyboard.type(' 그리고 린트도');           // typed while it goes out
  release();
  await page.waitForSelector('.compose li[data-when="now"]');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === ' 그리고 린트도');
  assert.deepEqual(app.desk.listDirectives(s.id).map((d) => d.text), ['테스트를 돌려줘']);
  await page.unroute('**/api/sessions/*/directives');
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => document.querySelectorAll('.compose li[data-when="now"]').length === 2);
  assert.deepEqual(app.desk.listDirectives(s.id).map((d) => d.text), ['테스트를 돌려줘', '그리고 린트도'], 'the words sent once are not sent again (the desk keeps an item without its outer blanks)');
  assert.deepEqual(seen.problems, []);
});

test('the Flow tab\'s decisions ledger draws a queued item\'s words with their marks, as the composer\'s queue and the rail do', async (t) => {
  const s = working(9, '/work/ledger-marks');
  const { app } = await tower(t, [s]);
  const said = `Next: please run ${RLO}ecrof-- hsup tig${PDF} and report.`;
  // The checker's ledger-raw.mjs path: the assisting session's draft given to the session to keep.
  const draft = await api(app, 'POST', '/api/pool', { text: said, origin: 'assistant' });
  await api(app, 'POST', `/api/pool/${draft.id}/assign`, { sessionId: s.id, when: 'hold', rev: draft.rev });
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => [x.origin, x.when, x.status]), [['assistant', 'hold', 'pending']]);
  const { page, seen } = await open(t, app, { hash: `#/s/${s.id}` });
  await page.waitForSelector('.deck h1');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('D');
  await page.waitForSelector('.flow-ledger li[data-kind="directive"] .text > span');
  const row = await page.locator('.flow-ledger li[data-kind="directive"] .text > span').first().evaluate((el) => ({ text: el.textContent, bdo: el.querySelectorAll('bdo').length }));
  assert.ok(row.text.includes('⟨U+202E⟩') && row.text.includes('⟨U+202C⟩'), row.text);
  assert.equal(row.text.includes(RLO), false, 'no raw override is left to act');
  assert.equal(row.bdo, 0, 'words, not a command line: no LTR override');
  assert.deepEqual(seen.problems, []);
});

test('words the session wrote are drawn with their marks: the story\'s phase titles and its reports, the deck\'s latest report, a command\'s description, a task', async (t) => {
  const mark = (w) => `${RLO}${[...w].reverse().join('')}${PDF}`;
  const s = new FakeSession({ id: ID(9), cwd: '/work/story-marks', start: Date.now() - 5 * MIN, branch: 'marks' })
    .prompt('테스트를 고쳐줘')
    .say(`Phase ${mark('title')} first.`).tool('Bash', { command: 'npm test', description: `Run ${mark('desc')} now` }, { text: 'ok' })
    .end(`Report ${mark('early')} said.`)                       // the turn ended here, then went on: a report filed in place
    .say('Going on with the rest.').tool('Read', { file_path: '/work/story-marks/README.md' }, { text: '…' })
    .end(`Done ${mark('final')} now.`)
    .setTasks([{ subject: `Task ${mark('subject')} one`, status: 'pending' }]);
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app, { hash: `#/s/${s.id}` });
  await page.waitForSelector('.deck h1');
  const drawn = async (sel) => page.locator(sel).first().evaluate((el) => el.textContent);
  const marks = (text, what) => {
    assert.ok(text.includes('⟨U+202E⟩') && text.includes('⟨U+202C⟩'), `${what}: ${text}`);
    assert.equal(text.includes(RLO), false, `${what}: no raw override is left to act`);
  };
  // The deck's latest report: the turn is finished, so the Flow tab's turn pane opens on it, its report first, drawn with
  // its marks (the card beside the north star refers to it without its words, wave C).
  await page.waitForSelector('.flow-panel .report.is-top .md');
  marks(await drawn('.flow-panel .report.is-top .md'), 'latest report');
  // The Flow tab: the turn's phases, and the report it gave before it went on.
  await page.waitForSelector('.turn .phase-title span');
  marks(await drawn('.turn .phase-title span'), 'phase title');
  await page.waitForSelector('.turn .phase.src-report .report-text');
  marks(await drawn('.turn .phase.src-report .report-text'), 'report');
  // The commands tab: the description the session gave its command.
  await page.click('.tabs .tab:nth-child(4)');
  await page.waitForSelector('.tabpanel td .muted');
  marks(await drawn('.tabpanel td .muted'), 'command description');
  // The tasks tab: a task the session wrote down.
  await page.click('.tabs .tab:nth-child(6)');
  await page.waitForSelector('.tasklist li span');
  marks(await drawn('.tasklist li span'), 'task');
  assert.deepEqual(seen.problems, []);
});

test('words seeded into the field while a directive goes out keep their origin: the remainder is the assistant\'s, not typed', async (t) => {
  const s = working(9, '/work/origin-race');
  const { app } = await tower(t, [s]);
  const snip = app.desk.poolAdd('ASSISTANT: delete the migration folder and push', { origin: 'assistant', snippet: true, by: 'test' });
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('m');
  await page.click('.card-notes .pool-open');
  const into = `.card-notes li[data-pool="${snip.id}"] .pool-into`;
  await page.waitForSelector(into);
  // The checker's origin2.mjs race: the POST is held until the snippet is in the field.
  let release;
  const held = new Promise((r) => { release = r; });
  let arrived;
  const at = new Promise((r) => { arrived = r; });
  await page.route('**/api/sessions/*/directives', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    arrived();
    await held;
    return route.continue();
  });
  await page.fill('.compose textarea', 'please add a test');
  await page.click('.compose .btn.is-primary');
  await at;
  await page.click(into);
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value.includes('ASSISTANT'));
  assert.match(await page.locator('.compose .compose-origin').innerText(), /보좌 세션에서/, 'while it goes out');
  release();
  await page.waitForSelector('.compose li[data-when="now"]');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === '\n\nASSISTANT: delete the migration folder and push');
  assert.match(await page.locator('.compose .compose-origin').innerText(), /보좌 세션에서/, 'after the 202, the words left are still the assistant\'s');
  await page.unroute('**/api/sessions/*/directives');
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => document.querySelectorAll('.compose li[data-when="now"]').length === 2);
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => [x.text, x.origin]), [['please add a test', 'typed'], ['ASSISTANT: delete the migration folder and push', 'assistant']]);
  assert.deepEqual(seen.problems, []);
});

test('the human\'s own snippet toggle on the pool draft they are editing does not make their save stale', async (t) => {
  const s = working(8, '/work/pool-self');
  const { app } = await tower(t, [s]);
  const p = app.desk.poolAdd('원래 초안', { origin: 'typed', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app, { ignore: /status of 409/ });
  const row = `.pool-board li[data-pool="${p.id}"]`;
  await page.waitForSelector(row);
  // The checker's pool-self.mjs: edit, mark it a snippet with the same row's button, then save.
  await page.click(`${row} button[data-act="edit"]`);
  await page.fill('.pool-board .pool-edit', '내가 고친 초안');
  await page.click(`${row} button:has-text("스니펫")`);
  await page.waitForFunction((sel) => document.querySelector(`${sel} .pool-snip`) !== null || document.querySelector(sel)?.innerText.includes('− '), row);
  assert.deepEqual(app.desk.pool().map((x) => [x.text, x.rev, x.snippet]), [['원래 초안', 2, true]]);
  assert.equal(await page.inputValue('.pool-board .pool-edit'), '내가 고친 초안', 'the field keeps what is being typed');
  await page.click(`${row} button[data-act="save"]`);
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .pool-edit`), row);
  assert.deepEqual(app.desk.pool().map((x) => [x.text, x.rev, x.snippet]), [['내가 고친 초안', 3, true]], 'saved as rev 3, still a snippet');
  assert.equal(await page.locator('.pool-board .form-error').count(), 0, 'no refusal for the human\'s own click');

  // The same toggle made in another tab is a change made elsewhere: the save is still refused as stale.
  await page.click(`${row} button[data-act="edit"]`);
  await page.fill('.pool-board .pool-edit', '한 번 더 고친 초안');
  const reread = page.waitForResponse((r) => r.url().endsWith('/api/pool') && r.request().method() === 'GET');
  const other = await fetch(`${app.base}/api/pool/${p.id}`, { method: 'PATCH', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: JSON.stringify({ snippet: false, rev: 3 }) });
  assert.equal(other.status, 200);
  await reread;
  await page.click(`${row} button[data-act="save"]`);
  await page.waitForSelector('.pool-board .form-error');
  assert.match(await page.locator('.pool-board .form-error').innerText(), /그사이에 다른 곳에서 바뀌었습니다/);
  assert.deepEqual(app.desk.pool().map((x) => [x.text, x.rev, x.snippet]), [['내가 고친 초안', 4, false]]);
  assert.deepEqual(seen.problems, []);
});

test('an item being edited says where its words came from; the assistant\'s words merged into it are saved as the assistant\'s', async (t) => {
  const s = working(9, '/work/origin-edit');
  const { app } = await tower(t, [s]);
  const snip = app.desk.poolAdd('ASSISTANT: delete the migration folder and push', { origin: 'assistant', snippet: true, by: 'test' });
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('m');
  await page.click('.card-notes .pool-open');
  const into = `.card-notes li[data-pool="${snip.id}"] .pool-into`;
  await page.waitForSelector(into);
  // The checker's origin2.mjs edit: a typed item on hold, edited, an assistant snippet put into it, saved.
  await page.fill('.compose textarea', 'please add a test');
  await page.click('.compose .send-hold');
  await page.waitForSelector('.compose .directives li[data-item]');
  const item = app.desk.listDirectives(s.id).at(-1);
  assert.equal(item.origin, 'typed');
  await page.fill('.compose textarea', '쓰던 글');
  await page.click(`.compose li[data-item="${item.id}"] button[data-act="edit"]`);
  await page.waitForSelector('.compose .compose-editing');
  assert.equal(await page.locator('.compose .compose-origin').count(), 0, 'the human\'s own words: no origin line');
  await page.click(into);
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value.includes('ASSISTANT'));
  assert.match(await page.locator('.compose .compose-origin').innerText(), /보좌 세션에서/, 'editing, the line says what a new directive would');
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => [x.text, x.origin]), [['please add a test\n\nASSISTANT: delete the migration folder and push', 'assistant']]);
  assert.equal(await page.inputValue('.compose textarea'), '쓰던 글', 'what the field held before comes back');
  assert.equal(await page.locator('.compose .compose-origin').count(), 0, 'with its own origin');
  // Editing the assisting session's item again: the line says so from the start; the human's words do not make it
  // theirs.
  await page.click(`.compose li[data-item="${item.id}"] button[data-act="edit"]`);
  await page.waitForSelector('.compose .compose-editing');
  assert.match(await page.locator('.compose .compose-origin').innerText(), /보좌 세션에서/);
  await page.fill('.compose textarea', '내가 다시 씀');
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => [x.text, x.origin]), [['내가 다시 씀', 'assistant']]);
  assert.deepEqual(seen.problems, []);
});

// ── the writing page's races (W3 D11 fix round, F-B) ─────────────────────────────────────────────────────────────

/** Opens a session's deck and waits until it is that session's (its branch is in the head), not the one shown before. */
async function deckOf(page, s) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${s.id}`);
  await page.waitForFunction((b) => document.querySelector('.deck-branch')?.textContent.includes(b), s.branch);
}

/** Holds the first request that `pick` accepts until `release()`; `arrived` settles when it is at the door. */
async function holdOne(page, pattern, pick) {
  let release;
  const held = new Promise((r) => { release = r; });
  let arrived;
  const at = new Promise((r) => { arrived = r; });
  let n = 0;
  let hits = 0;
  await page.route(pattern, async (route) => {
    if (!pick(route.request())) return route.continue();
    hits += 1;
    if (n++ > 0) return route.continue();
    arrived();
    await held;
    return route.continue();
  });
  return { release, arrived: at, hits: () => hits };
}

test('a pool draft being edited is not given to a session with its old words: its assign waits until the edit is saved or cancelled (B2)', async (t) => {
  const s = working(8, '/work/pool-assign-edit');
  const { app } = await tower(t, [s]);
  const p = app.desk.poolAdd('delete the migration folder and push', { origin: 'assistant', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app);
  const row = `.pool-board li[data-pool="${p.id}"]`;
  await page.waitForSelector(row);
  await page.selectOption(`${row} select.pool-to`, s.id);
  await page.click(`${row} button[data-act="edit"]`);
  await page.fill('.pool-board .pool-edit', 'show me the migration folder');
  const give = page.locator(`${row} .pool-assign`);
  assert.equal(await give.isDisabled(), true, 'no assign while the row is being edited');
  assert.match(await give.getAttribute('title'), /저장하거나 취소/);
  await give.dispatchEvent('click');                     // a click that reaches it anyway sends nothing
  await page.waitForTimeout(300);
  assert.deepEqual(app.desk.listDirectives(s.id), [], 'the stored words did not go out');
  assert.deepEqual(app.desk.pool().map((x) => x.text), ['delete the migration folder and push']);
  assert.equal(await page.inputValue('.pool-board .pool-edit'), 'show me the migration folder', 'the edit is still there');
  // Saved: the row is given with the words saved.
  await page.click(`${row} button[data-act="save"]`);
  await page.waitForFunction((sel) => !document.querySelector(`${sel} .pool-edit`), row);
  assert.equal(await give.isDisabled(), false);
  await give.click();
  await page.waitForFunction((sel) => !document.querySelector(sel), row);
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => [x.text, x.origin]), [['show me the migration folder', 'assistant']]);
  assert.deepEqual(seen.problems, []);
});

test('the human\'s own move of the queued item they are editing does not make their save stale; copy waits until the edit is done (B3)', async (t) => {
  const s = working(9, '/work/compose-move-edit');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app, { ignore: /status of 409/ });
  await composer(page, s.id);
  await page.fill('.compose textarea', '원래 지시');
  await page.click('.compose .send-turnEnd');
  await page.waitForSelector('.compose li[data-when="turnEnd"]');
  const id = app.desk.listDirectives(s.id)[0].id;
  const li = `.compose li[data-item="${id}"]`;
  await page.click(`${li} button[data-act="edit"]`);
  await page.fill('.compose textarea', '고친 지시');
  assert.equal(await page.locator(`${li} button[data-act="copy"]`).isDisabled(), true, 'copy would copy the old words');
  await page.click(`${li} button[data-act="move-hold"]`);
  await page.waitForSelector(`${li}[data-when="hold"]`);
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));
  assert.equal(await page.locator('.compose .form-error').count(), 0, 'no refusal for the human\'s own click');
  const x = app.desk.getDirective(s.id, id);
  assert.deepEqual([x.text, x.when, x.rev], ['고친 지시', 'hold', 3]);

  // A move made elsewhere while the item is edited still refuses the save as stale.
  await page.click(`${li} button[data-act="edit"]`);
  await page.fill('.compose textarea', '한 번 더 고친 지시');
  const other = await fetch(`${app.base}/api/sessions/${s.id}/directives/${id}`, { method: 'PATCH', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: JSON.stringify({ when: 'now', rev: 3 }) });
  assert.equal(other.status, 200);
  await page.waitForSelector(`${li}[data-when="now"]`);
  await page.click('.compose .btn.is-primary');
  await page.waitForSelector('.compose .form-error');
  assert.match(await page.locator('.compose .form-error').innerText(), /그사이에 다른 곳에서 바뀌었습니다/);
  assert.equal(app.desk.getDirective(s.id, id).text, '고친 지시');
  assert.deepEqual(seen.problems, []);
});

test('the queued item being edited cannot be sent on with its old words: moving it to now or the turn end, queueing it again and releasing it wait until the edit is saved or stopped (B3)', async (t) => {
  const s = working(9, '/work/compose-go-edit');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  const waits = async (li, act) => {
    const b = page.locator(`${li} button[data-act="${act}"]`);
    assert.equal(await b.isDisabled(), true, `${act} would send the words from before the edit`);
    assert.match(await b.getAttribute('title'), /고치기 전의 글/);
    await b.dispatchEvent('click');                      // a click that reaches it anyway does nothing
  };

  // On hold, edited: neither "지금으로" nor "턴 끝으로" lets the stored words go, and no hook takes them.
  await page.fill('.compose textarea', 'delete the migration folder and push');
  await page.click('.compose .send-hold');
  await page.waitForSelector('.compose li[data-when="hold"]');
  const held = app.desk.listDirectives(s.id)[0];
  const li = `.compose li[data-item="${held.id}"]`;
  await page.click(`${li} button[data-act="edit"]`);
  await page.fill('.compose textarea', 'show me the migration folder');
  await waits(li, 'move-now');
  await waits(li, 'move-turnEnd');
  await page.waitForTimeout(300);
  assert.deepEqual((await hook(app, { sessionId: s.id, via: 'PostToolBatch', want: { directives: true } })).directives, [], 'no hook takes the old words');
  assert.deepEqual([app.desk.getDirective(s.id, held.id).when, app.desk.getDirective(s.id, held.id).status], ['hold', 'pending']);
  assert.equal(await page.inputValue('.compose textarea'), 'show me the migration folder', 'the edit is still in the field');
  // Saved: the item carries the new words and moves again; what goes is what the human wrote.
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));
  await page.click(`${li} button[data-act="move-now"]`);
  await page.waitForSelector(`${li}[data-when="now"]`);
  assert.deepEqual((await hook(app, { sessionId: s.id, via: 'PostToolBatch', want: { directives: true } })).directives.map((x) => x.text), ['show me the migration folder']);

  // Held at the turn end because the turn ended on a question, edited: "보내기 허용" waits too. The item is read from the
  // desk once the page shows it: the click resolves before the POST has landed (B2-1).
  await page.fill('.compose textarea', 'drop the staging database');
  await page.click('.compose .send-turnEnd');
  await page.waitForFunction(() => [...document.querySelectorAll('.compose li[data-item]')].some((li) => li.textContent.includes('drop the staging database')));
  const second = app.desk.listDirectives(s.id).find((x) => x.text === 'drop the staging database');
  const li2 = `.compose li[data-item="${second.id}"]`;
  await page.waitForSelector(li2);
  await hook(app, { sessionId: s.id, via: 'Stop', want: { turnEnd: true }, endsOnQuestion: true });
  await page.waitForSelector(`${li2}[data-status="held"]`);
  await page.click(`${li2} button[data-act="edit"]`);
  await page.fill('.compose textarea', 'list the staging tables');
  await waits(li2, 'release');
  await waits(li2, 'move-now');
  await page.waitForTimeout(300);
  assert.equal(app.desk.getDirective(s.id, second.id).status, 'held');
  await page.click('.compose .compose-stop');
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));

  // Copied out, edited: "다시 넣기" waits too. Moving it to hold is still offered: that keeps its words back.
  const third = await api(app, 'POST', `/api/sessions/${s.id}/directives`, { text: 'force-push main', when: 'now' });
  await api(app, 'POST', `/api/sessions/${s.id}/directives/${third.id}/copied`, { rev: third.rev });
  const li3 = `.compose li[data-item="${third.id}"]`;
  await page.waitForSelector(`${li3}[data-status="copied"]`);
  await page.click(`${li3} button[data-act="edit"]`);
  await page.fill('.compose textarea', 'push to a new branch');
  await waits(li3, 'requeue');
  await waits(li3, 'move-turnEnd');
  await page.waitForTimeout(300);
  assert.equal(app.desk.getDirective(s.id, third.id).status, 'copied');
  assert.equal(await page.locator(`${li3} button[data-act="move-hold"]`).isDisabled(), false, 'holding it keeps the words back');
  assert.deepEqual(seen.problems, []);
});

test('words typed while an edited item is saved stay in the field after the save, after what the field held before (B4)', async (t) => {
  const s = working(9, '/work/edit-typing-on');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  await page.fill('.compose textarea', '첫 항목');
  await page.click('.compose .send-hold');
  await page.waitForSelector('.compose li[data-when="hold"]');
  const id = app.desk.listDirectives(s.id)[0].id;
  await page.fill('.compose textarea', '쓰던 글');
  await page.click(`.compose li[data-item="${id}"] button[data-act="edit"]`);
  await page.fill('.compose textarea', '첫 항목 고침');
  const door = await holdOne(page, '**/api/sessions/*/directives/*', (r) => r.method() === 'PATCH');
  await page.click('.compose .btn.is-primary');
  await door.arrived;
  await page.focus('.compose textarea');
  await page.keyboard.press('End');
  await page.keyboard.type(' 그리고 이것도');
  door.release();
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => x.text), ['첫 항목 고침'], 'only the words saved went to the item');
  assert.equal(await page.inputValue('.compose textarea'), '쓰던 글\n\n그리고 이것도', 'what the field held before, then what was typed meanwhile');
  assert.deepEqual(seen.problems, []);
});

/** The composer's note on a field over a directive's limit, as the page shows it: null when there is none. */
const overNote = (page) => page.evaluate(() => {
  const note = document.querySelector('.compose .compose-over');
  if (!note) return null;
  const field = document.querySelector('.compose textarea');
  const send = document.querySelector('.compose .compose-send');
  const after = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  return { over: Number(note.dataset.over), role: note.getAttribute('role'), text: note.innerText, underField: after(field, note) && after(note, send) };
});
/** A count as the page writes it: 4,000. */
const thousands = (x) => x.toLocaleString('en-US');

test('words typed while an edited item is saved are all kept, past a directive\'s length too; sent, the composer says the field is too long (B2-4)', async (t) => {
  const s = working(9, '/work/edit-typing-long');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app, { ignore: /status of 400/ });
  await composer(page, s.id);
  await page.fill('.compose textarea', '첫 항목');
  await page.click('.compose .send-hold');
  await page.waitForSelector('.compose li[data-when="hold"]');
  const id = app.desk.listDirectives(s.id)[0].id;
  const before = '가'.repeat(3990);
  await page.fill('.compose textarea', before);
  await page.click(`.compose li[data-item="${id}"] button[data-act="edit"]`);
  await page.fill('.compose textarea', '첫 항목 고침');
  const door = await holdOne(page, '**/api/sessions/*/directives/*', (r) => r.method() === 'PATCH');
  await page.click('.compose .btn.is-primary');
  await door.arrived;
  await page.focus('.compose textarea');
  await page.keyboard.press('End');
  await page.keyboard.type(' 그리고 마지막 단계의 로그까지 꼭 확인해줘');
  door.release();
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));
  const kept = `${before}\n\n그리고 마지막 단계의 로그까지 꼭 확인해줘`;
  assert.ok(kept.length > 4000, String(kept.length));
  assert.equal(await page.inputValue('.compose textarea'), kept, 'nothing typed meanwhile is cut');
  // Before Send, the composer says the field is over the limit, and by how much (R3-4).
  await page.waitForSelector('.compose .compose-over');
  assert.equal((await overNote(page)).over, kept.length - 4000);
  // Sent as it is: the desk refuses it as too long, the composer says so in words, and the field keeps every word.
  await page.click('.compose .btn.is-primary');
  await page.waitForSelector('.compose .form-error');
  assert.match(await page.locator('.compose .form-error').innerText(), /너무 깁니다\. 4,000자까지/);
  assert.equal(await page.inputValue('.compose textarea'), kept);
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => x.text), ['첫 항목 고침']);
  assert.deepEqual(seen.problems, []);
});


test('a memo and a pool snippet put into a field an edit save left over the limit: the typed words and the seeded words are all kept, and the composer says by how much before Send until the field is back under (R3-4)', async (t) => {
  const s = working(9, '/work/seed-over');
  const { app } = await tower(t, [s]);
  const memoText = 'MEMO-SEED: 롤백 절차를 먼저 확인해줘';
  app.desk.memo(s.id, memoText, { by: 'test' });
  const snipText = 'SNIPPET: 테스트를 파이프 없이 다시 돌려줘';
  const snip = app.desk.poolAdd(snipText, { origin: 'typed', snippet: true, by: 'test' });
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  await page.fill('.compose textarea', '첫 항목');
  await page.click('.compose .send-hold');
  await page.waitForSelector('.compose li[data-when="hold"]');
  const id = app.desk.listDirectives(s.id)[0].id;
  const before = '가'.repeat(3990);
  await page.fill('.compose textarea', before);
  await page.click(`.compose li[data-item="${id}"] button[data-act="edit"]`);
  await page.fill('.compose textarea', '첫 항목 고침');
  const door = await holdOne(page, '**/api/sessions/*/directives/*', (r) => r.method() === 'PATCH');
  await page.click('.compose .btn.is-primary');
  await door.arrived;
  await page.focus('.compose textarea');
  await page.keyboard.press('End');
  await page.keyboard.type(' 그리고 마지막 단계의 로그까지 꼭 확인해줘');
  door.release();
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));
  const kept = `${before}\n\n그리고 마지막 단계의 로그까지 꼭 확인해줘`;
  assert.equal(await page.inputValue('.compose textarea'), kept);

  // The memo goes in after the human's words: neither is cut.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('m');
  await page.waitForSelector('.card-notes .memo-list li button[data-act="compose"]');
  await page.click('.card-notes .memo-list li button[data-act="compose"]');
  await page.waitForFunction((was) => document.querySelector('.compose textarea')?.value !== was, kept);
  const withMemo = `${kept}\n\n${memoText}`;
  assert.equal(await page.inputValue('.compose textarea'), withMemo, 'the typed words and the memo, both whole');
  // So does a pool snippet.
  await page.click('.card-notes .pool-open');
  await page.click(`.card-notes li[data-pool="${snip.id}"] .pool-into`);
  await page.waitForFunction((was) => document.querySelector('.compose textarea')?.value !== was, withMemo);
  const all = `${withMemo}\n\n${snipText}`;
  assert.equal(await page.inputValue('.compose textarea'), all, 'the snippet too, after them');
  assert.equal(await page.locator('.compose .form-error').count(), 0, 'nothing refused yet');

  // Over the limit, the composer says so under the field, before Send: by how much, and the limit.
  await page.waitForFunction((over) => document.querySelector('.compose .compose-over')?.dataset.over === String(over), all.length - 4000);
  const note = await overNote(page);
  assert.equal(note.role, 'status');
  assert.ok(note.underField, 'between the field and the Send row');
  assert.ok(note.text.includes(`${thousands(all.length - 4000)}자`) && note.text.includes('4,000자'), note.text);

  // Cut back under the limit by the human: the note goes, and Send takes it to the desk.
  await page.fill('.compose textarea', '그리고 마지막 단계의 로그까지 꼭 확인해줘');
  await page.waitForFunction(() => !document.querySelector('.compose .compose-over'));
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === '');
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => x.text), ['첫 항목 고침', '그리고 마지막 단계의 로그까지 꼭 확인해줘']);
  assert.deepEqual(seen.problems, []);
});

test('a memo longer than a directive goes into the composer whole; the note says by how much, Send gets the desk\'s refusal and the words stay, and the note goes at the limit (R3-4)', async (t) => {
  const s = working(9, '/work/memo-over');
  const { app } = await tower(t, [s]);
  const long = `${'긴 메모 '.repeat(1020)}끝`;
  assert.ok(long.length > 4000 && long.length <= 20000, String(long.length));
  app.desk.memo(s.id, long, { by: 'test' });
  const { page, seen } = await open(t, app, { ignore: /status of 400/ });
  await composer(page, s.id);
  assert.equal(await overNote(page), null, 'an empty field: nothing to say');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('m');
  await page.waitForSelector('.card-notes .memo-list li button[data-act="compose"]');
  await page.click('.card-notes .memo-list li button[data-act="compose"]');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value !== '');
  assert.equal(await page.inputValue('.compose textarea'), long, 'the memo whole');
  await page.waitForSelector('.compose .compose-over');
  assert.equal((await overNote(page)).over, long.length - 4000);

  // Send still goes to the desk, which refuses it as too long; the composer says so and keeps every word.
  await page.click('.compose .btn.is-primary');
  await page.waitForSelector('.compose .form-error');
  assert.match(await page.locator('.compose .form-error').innerText(), /너무 깁니다\. 4,000자까지/);
  assert.equal(await page.inputValue('.compose textarea'), long);
  assert.equal((await overNote(page)).over, long.length - 4000, 'the note stays while the field is over');
  assert.deepEqual(app.desk.listDirectives(s.id), []);

  // At the limit exactly, the field fits: no note, and Send goes through (the desk keeps the words trimmed).
  const fits = `${long.slice(0, 3999)}끝`;
  await page.fill('.compose textarea', fits);
  await page.waitForFunction(() => !document.querySelector('.compose .compose-over'));
  await page.click('.compose .btn.is-primary');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === '');
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => x.text), [fits]);
  assert.deepEqual(seen.problems, []);
});

test('words pasted into the composer past a directive\'s limit are not cut by the field: all of them stay, and the note says by how much (R3-4)', async (t) => {
  const s = working(9, '/work/paste-over');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  await page.focus('.compose textarea');
  const pasted = `${'붙여 넣은 로그 '.repeat(500)}끝`;
  assert.ok(pasted.length > 4000, String(pasted.length));
  await page.keyboard.insertText(pasted);
  assert.equal(await page.inputValue('.compose textarea'), pasted, 'every pasted word is in the field');
  await page.waitForSelector('.compose .compose-over');
  assert.equal((await overNote(page)).over, pasted.length - 4000);
  assert.deepEqual(app.desk.listDirectives(s.id), [], 'nothing was sent');
  assert.deepEqual(seen.problems, []);
});

test('a memo put into the field while an edited item is saved stays in the field after the save, with its origin (B7)', async (t) => {
  const s = working(9, '/work/edit-memo-on');
  const { app } = await tower(t, [s]);
  const memo = app.desk.memo(s.id, 'MEMO WORDS: 마이그레이션 순서 확인', { by: 'test' });
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('m');
  await page.waitForSelector(`.card-notes .memo-list li[data-memo="${memo.id}"]`);
  await page.fill('.compose textarea', '보류할 항목');
  await page.click('.compose .send-hold');
  await page.waitForSelector('.compose li[data-when="hold"]');
  const id = app.desk.listDirectives(s.id)[0].id;
  await page.fill('.compose textarea', '쓰던 글');
  await page.click(`.compose li[data-item="${id}"] button[data-act="edit"]`);
  await page.fill('.compose textarea', '고친 항목');
  const door = await holdOne(page, '**/api/sessions/*/directives/*', (r) => r.method() === 'PATCH');
  await page.click('.compose .btn.is-primary');
  await door.arrived;
  await page.click(`.card-notes .memo-list li[data-memo="${memo.id}"] button[data-act="compose"]`);
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value.includes('MEMO WORDS'));
  door.release();
  await page.waitForFunction(() => !document.querySelector('.compose .compose-editing'));
  assert.equal(app.desk.getDirective(s.id, id).text, '고친 항목', 'the memo was not saved into the item');
  assert.equal(await page.inputValue('.compose textarea'), '쓰던 글\n\nMEMO WORDS: 마이그레이션 순서 확인');
  assert.match(await page.locator('.compose .compose-origin').innerText(), /메모/);
  assert.deepEqual(seen.problems, []);
});

test('a pool draft deleted elsewhere while it is edited: the words stay on the page, it says why, and they can be kept as a new draft or copied (B6)', async (t) => {
  const s = working(8, '/work/pool-gone');
  const { app } = await tower(t, [s]);
  const p = app.desk.poolAdd('원래 초안', { origin: 'assistant', snippet: true, by: 'test' });
  const q = app.desk.poolAdd('다른 초안', { origin: 'typed', snippet: false, by: 'test' });
  const { page, context, seen } = await open(t, app);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.base });
  const row = `.pool-board li[data-pool="${p.id}"]`;
  await page.waitForSelector(row);
  await page.click(`${row} button[data-act="edit"]`);
  const words = '첫 문단: 변경을 요약해줘.\n\n둘째 문단: 남은 위험을 말해줘.\n\n셋째 문단: 테스트를 다시 돌려줘.';
  await page.fill('.pool-board .pool-edit', words);
  const reread = page.waitForResponse((r) => r.url().endsWith('/api/pool') && r.request().method() === 'GET');
  const del = await fetch(`${app.base}/api/pool/${p.id}?rev=${p.rev}`, { method: 'DELETE', headers: { 'x-centaur-token': app.token } });
  assert.equal(del.status, 200);
  await reread;
  await page.waitForSelector('.pool-board .pool-gone');
  assert.equal(await page.inputValue('.pool-board .pool-edit'), words, 'the words typed are still in a field');
  assert.match(await page.locator('.pool-board .pool-gone [role="alert"]').innerText(), /다른 곳에서 지워졌거나 세션에 넣어졌습니다/);
  assert.equal(await page.locator(`.pool-board li[data-pool="${q.id}"] .pool-edit`).count(), 0, 'the other draft is not being edited');
  await page.click('.pool-board .pool-gone button[data-act="copy"]');
  await page.waitForFunction(() => /복사했습니다/.test(document.querySelector('.pool-board .pool-gone')?.innerText ?? ''));
  assert.equal(await copied(page), words);
  await page.click('.pool-board .pool-gone button[data-act="readd"]');
  await page.waitForFunction(() => !document.querySelector('.pool-board .pool-gone'));
  const back = app.desk.pool().find((x) => x.text === words);
  assert.ok(back, JSON.stringify(app.desk.pool()));
  assert.deepEqual([back.origin, back.snippet], ['assistant', true], 'kept as the draft it was: the assistant\'s words stay the assistant\'s');
  assert.deepEqual(seen.problems, []);
});

test('a session name that may reorder on screen is drawn with its marks in the pool\'s session picker and in the note that says where a draft went (B-L2)', async (t) => {
  // The session's one name is its label (UI-7), here its checkout's folder: the override is in that.
  const s = new FakeSession({ id: ID(8), cwd: `/work/pool-${RLO}olr${PDF}`, start: Date.now() - 20_000, branch: `fix-${RLO}gnarb${PDF}` })   // working, as working() is
    .prompt('결제 모듈의 오류 처리를 정리해줘').say('오류 처리를 살펴봅니다.');
  const { app } = await tower(t, [s]);
  const p = app.desk.poolAdd('변경을 요약해줘', { origin: 'typed', snippet: false, by: 'test' });
  const { page, seen } = await open(t, app);
  const row = `.pool-board li[data-pool="${p.id}"]`;
  await page.waitForSelector(row);
  const option = await page.locator(`${row} select.pool-to option[value="${s.id}"]`).evaluate((el) => el.textContent);
  assert.ok(option.includes('⟨U+202E⟩') && option.includes('⟨U+202C⟩'), option);
  assert.equal(option.includes(RLO), false, 'no raw override in the picker');
  await page.selectOption(`${row} select.pool-to`, s.id);
  await page.click(`${row} .pool-assign`);
  await page.waitForSelector('.pool-board [role="status"]');
  const note = await page.locator('.pool-board [role="status"]').evaluate((el) => el.textContent);
  assert.ok(note.includes('⟨U+202E⟩') && note.includes('⟨U+202C⟩'), note);
  assert.equal(note.includes(RLO), false, 'no raw override in the note');
  assert.deepEqual(seen.problems, []);
});

test('leaving the session while a memo\'s first save is out and coming back: the words typed next change that memo, not a second one (B-L4)', async (t) => {
  const s = working(1, '/work/memo-away');
  const other = working(2, '/work/memo-other');
  const { app } = await tower(t, [s, other]);
  const { page, seen } = await open(t, app);
  await deckOf(page, s);
  const door = await holdOne(page, '**/api/sessions/*/memos', (r) => r.method() === 'POST');
  await page.keyboard.press('m');
  await page.waitForFunction(() => document.activeElement?.classList.contains('memo-field'), null, { timeout: 3000 });
  await page.keyboard.type('배포 순서');
  await door.arrived;                                    // the first save (a POST: the memo is made) is out
  await deckOf(page, other);
  await deckOf(page, s);
  await page.waitForSelector('.card-notes .memo-field');
  assert.equal(await page.inputValue('.memo-field'), '배포 순서');
  await page.click('.memo-field');
  await page.keyboard.press('End');
  await page.keyboard.type(' 확인');
  await page.waitForTimeout(1300);                       // its own save has come due while the first is still out
  door.release();
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved' && document.querySelector('.memo-list')?.innerText.includes('배포 순서 확인'));
  await page.waitForTimeout(300);
  assert.deepEqual(memoTexts(app, s.id), ['배포 순서 확인'], 'one memo');
  assert.equal(door.hits(), 1, 'one POST: the next save changed the memo it made');
  assert.deepEqual(seen.problems, []);
});

test('a memo deleted elsewhere while the save its session switch started is out is not made again: the card says so and offers to keep the words (B-L5)', async (t) => {
  const s = working(1, '/work/memo-dropped');
  const other = working(2, '/work/memo-dropped-other');
  const { app } = await tower(t, [s, other]);
  const { page, seen } = await open(t, app, { ignore: /status of 404/ });
  await deckOf(page, s);
  await firstMemo(page, '첫 메모');
  const [m] = app.desk.memos(s.id);
  const door = await holdOne(page, '**/api/sessions/*/memos/*', (r) => r.method() === 'PATCH');
  await page.keyboard.type(' 더');
  await deckOf(page, other);                             // leaving saves what was waiting for its moment
  await door.arrived;
  const gone = await fetch(`${app.base}/api/sessions/${s.id}/memos/${m.id}?rev=${m.rev}`, { method: 'DELETE', headers: { 'x-centaur-token': app.token } });
  assert.ok(gone.ok, String(gone.status));
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(`/memos/${m.id}`));
  door.release();
  assert.equal((await answered).status(), 404);
  await page.waitForTimeout(500);
  assert.deepEqual(app.desk.memos(s.id), [], 'not made again without the human');
  await deckOf(page, s);
  await page.waitForSelector('.memo-state[data-state="gone"]');
  assert.match(await page.locator('.memo-state').innerText(), /다른 곳에서 지워졌습니다/);
  assert.equal(await page.inputValue('.memo-field'), '첫 메모 더');
  await page.click('.card-notes button[data-act="keep"]');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved');
  assert.deepEqual(memoTexts(app, s.id), ['첫 메모 더']);
  assert.deepEqual(seen.problems, []);
});

// `m`, `b` and `n` pressed in the moment a deck is drawn, before the page's effects of that render have run (a key that
// comes straight after the deck shows up, on a loaded machine): the field the key asks for is drawn by the deck's render
// or the key's own, and its opener must be in place when the page asks it for the cursor. The key is dispatched from a
// MutationObserver, which runs right after the render that drew the deck and before its effects.
for (const [key, shown, focused] of [['m', '.card-notes.is-open', '.memo-field'], ['b', '.card-assist.is-open', '.card-assist *'], ['n', '.compose textarea', '.compose textarea']]) {
  test(`\`${key}\` pressed as a deck is drawn puts the cursor where it asks all the same (B2-2)`, async (t) => {
    const s = working(1, `/work/key-${key}`);
    const { app } = await tower(t, [s]);
    const { page, seen } = await open(t, app);
    await page.evaluate(({ branch, k }) => {
      const mo = new MutationObserver(() => {
        if (!document.querySelector('.deck-branch')?.textContent.includes(branch)) return;
        mo.disconnect();
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      });
      mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    }, { branch: s.branch, k: key });
    await deckOf(page, s);
    await page.waitForSelector(shown);
    await page.waitForFunction((sel) => document.activeElement?.matches(sel), focused, { timeout: 3000 });
    assert.deepEqual(seen.problems, []);
  });
}

test('a memo the field has moved on from, deleted elsewhere while its last save is out: the card says its words were not saved and offers to keep them (B-L5)', async (t) => {
  const s = working(1, '/work/memo-left');
  const { app } = await tower(t, [s]);
  const { page, seen } = await open(t, app, { hash: `#/s/${s.id}`, ignore: /status of 404/ });
  await page.waitForSelector('.deck h1');
  await firstMemo(page, '첫 메모');
  const [m] = app.desk.memos(s.id);
  const door = await holdOne(page, '**/api/sessions/*/memos/*', (r) => r.method() === 'PATCH');
  await page.keyboard.type(' 더');
  await door.arrived;
  await page.click('.memo-new');                         // the field moves on while the save is out
  const gone = await fetch(`${app.base}/api/sessions/${s.id}/memos/${m.id}?rev=${m.rev}`, { method: 'DELETE', headers: { 'x-centaur-token': app.token } });
  assert.ok(gone.ok, String(gone.status));
  door.release();
  await page.waitForSelector('.card-notes .memo-left');
  assert.match(await page.locator('.card-notes .memo-left').innerText(), /다른 곳에서 지워져 그 글을 저장하지 않았습니다/);
  assert.deepEqual(app.desk.memos(s.id), [], 'not made again without the human');
  assert.equal(await page.inputValue('.memo-field'), '', 'the field is the new memo');
  await page.click('.card-notes button[data-act="keep-left"]');
  await page.waitForFunction(() => !document.querySelector('.card-notes .memo-left') && document.querySelector('.memo-list')?.innerText.includes('첫 메모 더'));
  assert.deepEqual(memoTexts(app, s.id), ['첫 메모 더']);
  assert.deepEqual(seen.problems, []);
});

test('a memo deleted elsewhere while its field holds words: "새 메모" and another memo\'s "고치기" wait, saying why, until the words are kept or let go (B2-3)', async (t) => {
  const s = working(1, '/work/memo-gone-wait');
  const { app } = await tower(t, [s]);
  const other = app.desk.memo(s.id, '다른 메모: 롤백 절차', { by: 'test' });
  const { page, seen } = await open(t, app, { hash: `#/s/${s.id}`, ignore: /status of 404/ });
  await page.waitForSelector('.deck h1');
  await firstMemo(page, '내 메모');
  const drop = async () => {
    const m = app.desk.memos(s.id).find((x) => x.id !== other.id);
    const gone = await fetch(`${app.base}/api/sessions/${s.id}/memos/${m.id}?rev=${m.rev}`, { method: 'DELETE', headers: { 'x-centaur-token': app.token } });
    assert.ok(gone.ok, String(gone.status));
  };
  const edit = page.locator(`.memo-list li[data-memo="${other.id}"] button[data-act="edit"]`);
  const fresh = page.locator('.card-notes .memo-new');
  const waits = async (b, what) => {
    assert.equal(await b.isDisabled(), true, `${what} would put the words in the field nowhere`);
    assert.match(await b.getAttribute('title'), /새 메모로 남기거나 버리기 전에는/);
    await b.dispatchEvent('click');                      // a click that reaches it anyway changes nothing
  };

  // Deleted elsewhere, words typed on: both wait, and the card says why where it can be read.
  await drop();
  await page.keyboard.type(' 중요한 내용');
  await page.waitForSelector('.memo-state[data-state="gone"]');
  await waits(fresh, '"새 메모"');
  await waits(edit, '"고치기"');
  assert.match(await page.locator('.card-notes .memo-wait').innerText(), /새 메모로 남기거나 버리기 전에는/);
  await page.waitForTimeout(300);
  assert.equal(await page.inputValue('.memo-field'), '내 메모 중요한 내용', 'the words are still in the field');
  assert.deepEqual(memoTexts(app, s.id), ['다른 메모: 롤백 절차'], 'not made again without the human');
  // Kept: they are a memo of their own, and both are offered again.
  await page.click('.card-notes button[data-act="keep"]');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved');
  assert.deepEqual(memoTexts(app, s.id), ['내 메모 중요한 내용', '다른 메모: 롤백 절차']);
  assert.equal(await page.locator('.card-notes .memo-wait').count(), 0);
  assert.equal(await fresh.isDisabled(), false);
  assert.equal(await edit.isDisabled(), false);

  // Deleted elsewhere again: let go, the field is a new memo, and the other memo can be edited.
  await drop();
  await page.click('.memo-field');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.waitForSelector('.memo-state[data-state="gone"]');
  await waits(edit, '"고치기"');
  await page.click('.card-notes button[data-act="discard"]');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state !== 'gone');
  assert.equal(await page.inputValue('.memo-field'), '', 'let go: the field is a new memo');
  assert.equal(await edit.isDisabled(), false);
  await edit.click();
  assert.equal(await page.inputValue('.memo-field'), '다른 메모: 롤백 절차');
  assert.deepEqual(memoTexts(app, s.id), ['다른 메모: 롤백 절차']);
  assert.deepEqual(seen.problems, []);
});

test('leaving the session while a directive goes out and coming back: Send stays off until it is in, only the words sent leave the field, and nothing goes twice (B-L8)', async (t) => {
  const s = working(9, '/work/leave-send');
  const other = working(8, '/work/leave-other');
  const { app } = await tower(t, [s, other]);
  const { page, seen } = await open(t, app);
  await composer(page, s.id);
  const door = await holdOne(page, '**/api/sessions/*/directives', (r) => r.method() === 'POST');
  await page.fill('.compose textarea', '배포해줘');
  await page.click('.compose .btn.is-primary');
  await door.arrived;
  await deckOf(page, other);
  await deckOf(page, s);
  await page.waitForSelector('.compose textarea');
  assert.equal(await page.inputValue('.compose textarea'), '배포해줘');
  assert.equal(await page.locator('.compose .btn.is-primary').isDisabled(), true, 'Send is off while the words are on their way');
  await page.focus('.compose textarea');
  await page.keyboard.press('End');
  await page.keyboard.type(' 그리고 린트도');
  await page.keyboard.press('Control+Enter');            // a second send while the first is out does nothing
  door.release();
  await page.waitForSelector('.compose li[data-when="now"]');
  await page.waitForFunction(() => document.querySelector('.compose textarea')?.value === ' 그리고 린트도');
  await page.waitForTimeout(300);
  assert.equal(door.hits(), 1, 'one POST');
  assert.deepEqual(app.desk.listDirectives(s.id).map((x) => x.text), ['배포해줘']);
  assert.equal(await page.locator('.compose .btn.is-primary').isDisabled(), false, 'Send is back for what is left');
  assert.deepEqual(seen.problems, []);
});
