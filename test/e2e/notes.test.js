// End-to-end: what the human leaves on the page. A memo saves itself and is there after a reload; the composer queues
// by delivery time (Ctrl+Enter now, Alt+Enter at the turn end, "보류로" kept) and every item says where it stands — a
// turn-end item reads delivered once the hook claimed it and its marker is in the transcript, a held one can be
// released, and what a restarted tower read from disk waits as a draft until the human queues it again. The pool is on
// the briefing and goes to a session; a snippet goes into the composer in one click; the evidence chip offers a check
// without a pipe. Nothing is sent without a click. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { watchPage, waitOrTell } from './page-watch.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const MIN = 60_000;
const ID = (n) => `f000000${n}-de00-4000-8000-00000000000${n}`;

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

/** A session at work right now: a human prompt and an answer still going. */
const working = (n, cwd, prompt = '결제 모듈의 오류 처리를 정리해줘') => new FakeSession({ id: ID(n), cwd, start: Date.now() - 2 * MIN, branch: `b${n}` })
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

  // Deleted elsewhere while the field still holds it: the next save makes it a memo again, not an error.
  const [m] = app.desk.memos(s.id);
  const gone = await fetch(`${app.base}/api/sessions/${s.id}/memos/${m.id}?rev=${m.rev}`, { method: 'DELETE', headers: { 'x-centaur-token': app.token } });
  assert.ok(gone.ok, String(gone.status));
  await page.keyboard.type('!');
  await page.waitForFunction(() => document.querySelector('.memo-state')?.dataset.state === 'saved' && document.querySelector('.memo-list')?.innerText.includes('3단계!'));
  assert.deepEqual(app.desk.memos(s.id).map((x) => x.text), ['배포 전에 마이그레이션 순서 확인 — 3단계!']);

  await page.reload();
  await waitOrTell(page, '.deck h1', seen);
  await page.keyboard.press('m');
  await page.waitForFunction(() => document.querySelector('.card-notes .memo-list')?.innerText.includes('배포 전에 마이그레이션 순서 확인 — 3단계'));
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
  assert.match(await page.locator('.compose li[data-when="turnEnd"]').innerText(), /턴이 끝나면 보냄/);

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
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '로그 수준을 warn으로 낮춰줘');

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

test('after a restart, what waited comes back as drafts read from disk, and only a click queues one again', async (t) => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const s = working(5, '/work/restart');
  const first = await tower(t, [s], { root, home, keep: true });
  await api(first.app, 'POST', `/api/sessions/${s.id}/directives`, { text: '첫 번째: 지금', when: 'now' });
  await api(first.app, 'POST', `/api/sessions/${s.id}/directives`, { text: '두 번째: 턴 끝', when: 'turnEnd' });
  await first.app.stop();

  const { app } = await tower(t, [s], { root, home });
  const { page, seen } = await open(t, app);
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
  assert.deepEqual(seen.problems, []);
});

test('the pool is on the briefing: a draft goes to a session; a snippet stays and goes into a composer in one click; the evidence chip offers a check without a pipe', async (t) => {
  const a = working(6, '/work/pool-a');
  const b = new FakeSession({ id: ID(7), cwd: '/work/pool-b', start: Date.now() - 5 * MIN, branch: 'masked' })
    .prompt('테스트 고쳐줘').tool('Edit', { file_path: '/work/pool-b/src/a.js', old_string: 'a', new_string: 'b' })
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
  assert.deepEqual(app.desk.listDirectives(b.id), []);
  assert.deepEqual(seen.problems, []);
});
