// End-to-end: the Flow and Reports tabs. A long session reads by its turn index, each turn's body read when it is
// opened and not again unless its row changed; the keys move through the turns and filter them; what ended since the
// human last looked is counted until they have looked; every report is listed, folded to its first section; and a
// snapshot does all of this from the data it carries. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { buildDemo } from '../../src/demo/scenarios.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { t as word, setLang } from '../../web/js/i18n.js';
import { wakeKeyOf } from '../fixtures/surfaces.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

const MIN = 60_000;
/** The id of the n-th demo session (see src/demo/scenarios.js); 10 is the sixty-turn long day. */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

async function start(t, sessions = []) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  if (sessions.length) { writeTree(app.index.roots[0], sessions); await app.index.scan(); }
  return app;
}

/**
 * The demo's sessions under a tower that writes nothing by itself: every piece of news is the test's own. Nor does it
 * keep the demo's registry: those pids would be read in this machine's process table, and one of them that starts or
 * ends there while the test runs is news of its session that the test did not make.
 */
async function calm(t) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, buildDemo().sessions);
  fs.rmSync(path.join(root, 'sessions'), { recursive: true, force: true });
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

async function open(t, url, { prepare, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ko-KR', ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  if (prepare) await prepare(page);
  await page.goto(url);
  await waitOrTell(page, '.strip', seen);
  return { page, context, problems: seen.problems };
}

async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow .trow'), id);
}

/** The lite detail as the tower sends it. */
const lite = async (app, id) => (await fetch(`${app.base}/api/sessions/${id}/lite`, { headers: { 'x-centaur-token': app.token } })).json();

test('flow: the last turn of a session interrupted before its report is said to be interrupted, in its row and in its head, as the status line says it', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  await deck(page, DEMO(9));
  assert.deepEqual(await page.evaluate(() => ['.flow .trow-state', '.turn .turn-state'].map((at) => [...document.querySelectorAll(at)].map((e) => e.textContent))), [[word('turn.state.interrupted')], [word('turn.state.interrupted')]]);
  assert.deepEqual(problems, []);
});

test('flow: a turn whose prompt was only an image is called a prompt without text, in its row and in its head, and not work continued from an earlier conversation', async (t) => {
  const s = new FakeSession({ id: EXTRA(92), cwd: '/work/zz-image', start: 0, branch: 'image' }).prompt('화면을 봐줘').end('어느 화면인가요.')
    .tick(MIN).prompt([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }]).end('단추가 겹칩니다.').endAt(Date.now() - 2 * MIN);
  const app = await start(t, [s]);
  const { page, problems } = await open(t, app.url);
  await deck(page, s.id);
  await page.waitForSelector('.flow-panel .turn[data-turn="2"]:not(.is-loading)');
  assert.equal(await page.locator('.trow[data-turn="2"] .trow-label').innerText(), '(글 없는 프롬프트)');
  assert.equal(await page.locator('.flow-panel .turn[data-turn="2"] .turn-prompt').innerText(), '(글 없는 프롬프트)');
  await page.keyboard.press('Shift+D');
  await page.waitForSelector('.flow-ledger');
  assert.deepEqual(await page.locator('.flow-ledger li[data-kind="prompt"] .text').allInnerTexts(), ['(글 없는 프롬프트)', '화면을 봐줘'], 'and in the ledger, newest first');
  assert.deepEqual(problems, []);
});

/**
 * Five turns: a human turn of ten phases, two automatic turns (folded together), and two more human turns; the last
 * report has two sections.
 */
function keyed(now) {
  let s = new FakeSession({ id: EXTRA(91), cwd: '/work/zz-keys', start: 0, branch: 'keys' }).prompt('첫 번째 요청: 내보내기를 만들어줘');
  for (let i = 1; i <= 10; i += 1) s = s.say(`${i}단계를 진행합니다.`).tool('Read', { file_path: `/work/zz-keys/src/f${i}.js` }, { text: '…' });
  return s.end('첫 번째 보고입니다.')
    .tick(MIN).wake('task', { taskId: 'w0001keys', status: 'completed' }).say('작업 결과를 확인합니다.').end('작업이 끝났습니다.')
    .tick(MIN).wake('remote').end('알림을 확인했습니다.')
    .tick(MIN).prompt('두 번째 요청: 테스트를 붙여줘').say('테스트를 씁니다.').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('두 번째 보고입니다.')
    .tick(MIN).prompt('세 번째 요청: 정리해줘').say('정리합니다.').tool('Read', { file_path: '/work/zz-keys/README.md' }, { text: '…' })
    .end('## 결과\n정리를 마쳤습니다.\n\n## 다음 단계\n배포 전에 검토가 필요합니다.')
    .endAt(now - 2 * MIN);
}

// ── keys ────────────────────────────────────────────────────────────────────────────────────────

test('[ and ] step through the turns, { and } through the human\'s, h lists only the human\'s, o unfolds every phase, D opens the ledger', async (t) => {
  const s = keyed(Date.now());
  const app = await start(t, [s]);
  const { page, problems } = await open(t, app.url);
  await deck(page, s.id);
  await page.evaluate(() => document.activeElement?.blur?.());
  const selected = () => page.evaluate(() => document.querySelector('.flow-list .trow.is-selected')?.dataset.turn ?? null);
  const shown = () => page.evaluate(() => document.querySelector('.flow-panel .turn:not(.is-loading)')?.dataset.turn ?? null);
  const press = async (key, want) => {
    await page.keyboard.press(key);
    await page.waitForFunction((n) => document.querySelector('.flow-list .trow.is-selected')?.dataset.turn === n && document.querySelector('.flow-panel .turn:not(.is-loading)')?.dataset.turn === n, want);
  };
  assert.deepEqual([await selected(), await shown()], ['5', '5'], 'the latest turn to start with');
  assert.equal(await page.locator('.flow-list .trow.is-fold[aria-expanded="false"]').count(), 1, 'the two automatic turns are one row');
  // The fold's glyph stands in the number column once; its label does not say it again.
  const foldText = await page.locator('.flow-list .trow.is-fold').first().innerText();
  assert.equal(foldText.split('⟲').length - 1, 1, foldText);
  await press('BracketLeft', '4');
  await press('BracketLeft', '3');                                // inside the fold: the fold opens
  assert.equal(await page.locator('.flow-list .trow.is-fold[aria-expanded="true"]').count(), 1);
  await press('BracketRight', '4');
  await press('Shift+BracketLeft', '1');                          // {: the human's turn before this one, past the automatic ones
  await press('Shift+BracketRight', '4');                         // }
  await press('Shift+BracketLeft', '1');

  // o: every phase of the turn, none folded away; again: as before.
  assert.equal(await page.locator('.flow-panel .turn .fold').count(), 1, 'ten phases: the middle ones are folded');
  const phases = await page.locator('.flow-panel .turn .phase').count();
  await page.keyboard.press('o');
  await page.waitForFunction(() => !document.querySelector('.flow-panel .turn .fold'));
  assert.ok(await page.locator('.flow-panel .turn .phase').count() > phases);
  await page.keyboard.press('o');
  await page.waitForSelector('.flow-panel .turn .fold');

  // h: the human's turns only; [ and ] then go through those.
  await page.keyboard.press('h');
  await page.waitForFunction(() => !document.querySelector('.flow-list .trow.is-auto, .flow-list .trow.is-fold'));
  assert.deepEqual(await page.locator('.flow-list .trow').evaluateAll((rows) => rows.map((r) => r.dataset.turn)), ['1', '4', '5']);
  assert.equal(await page.locator('.flow-tools [aria-pressed="true"]').innerText(), '사람 턴만');
  await press('BracketRight', '4');
  // A key right after h reads the list h just drew: [ from 4 is the automatic turn 3 again, not the human's 1.
  await page.keyboard.press('h');
  await press('BracketLeft', '3');
  await page.waitForSelector('.flow-list .trow.is-auto');
  await press('BracketRight', '4');

  // D: the decisions ledger in place of the turn; again: the turn.
  await page.keyboard.press('D');
  await page.waitForSelector('.flow-ledger-pane');
  assert.equal(await page.locator('.flow-panel .turn').count(), 0);
  // Newest first (LS-7); its toggle gives the old order back.
  assert.match(await page.locator('.flow-ledger-pane').innerText(), /세 번째 요청[\s\S]*두 번째 요청[\s\S]*첫 번째 요청/, 'the human\'s prompts are in it, the newest first');
  await page.locator('.ledger-order').click();
  assert.match(await page.locator('.flow-ledger-pane').innerText(), /첫 번째 요청[\s\S]*두 번째 요청[\s\S]*세 번째 요청/, 'and in the order they came');
  await page.keyboard.press('D');
  await page.waitForSelector('.flow-panel .turn[data-turn="4"]');
  assert.deepEqual(problems, []);
});

// ── a fold of automatic turns ───────────────────────────────────────────────────────────────────

/**
 * Five turns: the human's; three a background task woke, two when their tasks failed and one when its time limit killed
 * it (measured 334: `<status>killed</status>`), folded into one closed row; and the human's again.
 */
function woken(now) {
  return new FakeSession({ id: EXTRA(94), cwd: '/work/zz-fold', start: 0, branch: 'fold' }).prompt('빌드와 e2e를 뒤에서 돌려 둬').end('백그라운드로 돌립니다.')
    .tick(MIN).wake('task', { taskId: 'bfold0001', status: 'failed' }).end('빌드가 실패했습니다.')
    .tick(MIN).wake('task', { taskId: 'bfold0002', status: 'killed' }).end('e2e가 시간 한도에 걸려 멈췄습니다.')
    .tick(MIN).wake('task', { taskId: 'bfold0003', status: 'failed' }).end('린트가 실패했습니다.')
    .tick(MIN).prompt('고쳐줘').say('고칩니다.').end('고쳤습니다.')
    .endAt(now - 2 * MIN);
}

for (const [lang, locale] of [['ko', 'ko-KR'], ['en', 'en-US']]) {
  test(`a closed fold of automatic turns counts each by how its task ended, and never words a failed or killed task as finished (${lang})`, async (t) => {
    const s = woken(Date.now());
    const app = await start(t, [s]);
    const { page, problems } = await open(t, app.url, { locale });
    await deck(page, s.id);
    const fold = page.locator('.flow-list .trow.is-fold[aria-expanded="false"]');
    assert.equal(await fold.count(), 1, 'the three automatic turns are one closed row');
    const said = await fold.locator('.trow-meta > span').allTextContents();
    // The words the page has for each turn the fold holds (web/js/flow.js FoldRow: flow.kind.<key>), keyed by the words
    // every surface says the turn with (words.js wakeLabel: a background task's by how it ended), each with its count.
    setLang(lang);
    t.after(() => setLang('ko'));
    const [from, to] = said[0].split('–').map(Number);
    const counts = new Map();
    for (const turn of (await app.index.detail(s.id)).story.turns.filter((x) => x.n >= from && x.n <= to)) counts.set(wakeKeyOf(turn), (counts.get(wakeKeyOf(turn)) ?? 0) + 1);
    assert.deepEqual([from, to, Object.fromEntries(counts)], [2, 4, { 'task_done.failed': 2, 'task_done.update': 1 }], 'the fold holds two failed tasks\' turns and a killed one\'s');
    assert.deepEqual((said[1] ?? '').split(' · ').sort(), [...counts].map(([k, n]) => `${word(`flow.kind.${k}`)} ${n}`).sort(), said.join(' | '));
    assert.ok(!said.join(' ').includes(word('flow.kind.task_done')), `no task in the fold finished: ${said.join(' | ')}`);
    assert.deepEqual(problems, []);
  });
}

// ── what a turn costs ───────────────────────────────────────────────────────────────────────────

test('a long session opens with its index and its latest turn; an old turn costs one request when opened, and none more while its row is unchanged', async (t) => {
  const app = await start(t);
  const id = DEMO(10);
  const { page, problems } = await open(t, app.url);
  const asked = [];
  page.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith(`/api/sessions/${id}`)) asked.push(p.slice(`/api/sessions/${id}`.length) || '/'); });
  // The rail's notes card, docked open at 1920, reads the session's memos once when it is drawn, at a moment of its own
  // (before or after the first turn row is). The test waits for that read to be answered: every read from then on is
  // counted, memos included.
  const memos = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sessions/${id}/memos`);
  await deck(page, id);
  await memos;
  assert.deepEqual([...asked].sort(), ['/lite', '/memos'], 'the index and the latest turn come in one answer; the rail reads the memos once');
  assert.equal(await page.locator('.flow-list .trow:not(.is-fold)').count() + await page.locator('.flow-list .trow.is-fold').count() > 40, true);
  asked.length = 0;
  await page.click('.flow-list .trow[data-turn="6"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="6"]');
  assert.deepEqual(asked, ['/turns/6'], 'one request for the old turn');

  // News of this session: the index is read again; turn 6's row did not change, so the turn is not.
  for (let i = 0; i < 2; i += 1) {
    const reread = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sessions/${id}/lite`);
    app.tower.broadcast('change', { ids: [id] });
    await reread;
  }
  await page.waitForTimeout(300);
  assert.deepEqual(asked, ['/turns/6', '/lite', '/lite']);
  assert.equal(await page.locator('.flow-panel .turn[data-turn="6"]').count(), 1);
  // Back to the latest turn (an automatic one, in the last fold): it came with the index, so that costs nothing.
  await page.locator('.flow-list .trow.is-fold').last().click();
  await page.click('.flow-list .trow[data-turn="60"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="60"]');
  assert.deepEqual(asked, ['/turns/6', '/lite', '/lite']);
  assert.deepEqual(problems, []);
});

test('a list the reader paged back keeps every row when its window moves on with a new turn', async (t) => {
  // 402 turns: the lite detail holds the latest 400 (3–402), and the older two come with "이전 턴".
  const build = (turns) => {
    let s = new FakeSession({ id: EXTRA(93), cwd: '/work/zz-window', start: 0, branch: 'window' });
    for (let i = 1; i <= turns; i += 1) s = s.tick(1000).prompt(`요청 ${i}`).end(`보고 ${i}`);
    return s;
  };
  const app = await start(t, [build(402)]);
  const id = EXTRA(93);
  const { page, problems } = await open(t, app.url);
  await deck(page, id);
  const listed = () => page.locator('.flow-list .trow[data-turn]').evaluateAll((els) => els.map((el) => Number(el.dataset.turn)));
  assert.deepEqual((await listed()).slice(0, 2), [3, 4], 'the latest 400 turns');
  await page.click('.flow-list .flow-more');
  await page.waitForSelector('.flow-list .trow[data-turn="1"]');
  assert.equal((await listed()).length, 402);
  // A new turn: the lite detail's window is now 4–403, and turn 3 is in neither it nor the page read before.
  writeTree(app.index.roots[0], [build(403)]);
  await app.index.scan();
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sessions/${id}/lite`);
  app.tower.broadcast('change', { ids: [id] });
  await reread;
  await page.waitForSelector('.flow-list .trow[data-turn="403"]');
  const after = await listed();
  assert.equal(after.length, 403, 'every turn is still listed');
  assert.deepEqual(after.slice(0, 4), [1, 2, 3, 4]);
  assert.deepEqual(problems, []);
});

// ── what is new ─────────────────────────────────────────────────────────────────────────────────

test('"새 소식 n" counts the turns that ended since the human last looked at the session, marks them, and is gone once they have looked', async (t) => {
  const app = await start(t);
  const id = DEMO(10);
  const rows = (await lite(app, id)).story.index;
  assert.equal(rows.length, 60);
  const { page, problems } = await open(t, app.url);
  // This browser last showed the session when turn 50 had ended.
  await page.evaluate(([sid, at]) => localStorage.setItem('centaur.looked', JSON.stringify({ [sid]: at })), [id, rows[49].end]);
  await deck(page, id);
  assert.equal(await page.locator('.news-pill').innerText(), '새 소식 10');
  assert.equal(await page.locator('.flow-fresh').innerText(), '새 턴 10');
  const marked = await page.locator('.flow-list .trow.is-unread').evaluateAll((els) => els.map((el) => el.dataset.turn ?? `fold ${el.dataset.fold}`));
  assert.ok(marked.length > 0 && marked.every((n) => !/^\d+$/.test(n) || Number(n) > 50), JSON.stringify(marked));
  // Still marked while the human reads: another tab and back.
  await page.click('.tab:has-text("보고")');
  await page.click('.news-pill');
  await page.waitForSelector('.flow-list');
  assert.equal(await page.locator('.news-pill').innerText(), '새 소식 10');

  // Looked at: another session, then this one again.
  await deck(page, DEMO(3));
  await deck(page, id);
  assert.equal(await page.locator('.news-pill').count(), 0);
  assert.equal(await page.locator('.flow-list .is-unread').count(), 0);
  assert.deepEqual(problems, []);
});

// ── reports ─────────────────────────────────────────────────────────────────────────────────────

test('the Reports tab lists every report, newest first, each folded to its first section; the rest is read on request', async (t) => {
  const s = keyed(Date.now());
  const app = await start(t, [s]);
  const { page, problems } = await open(t, app.url);
  await deck(page, DEMO(10));
  await page.click('.tab:has-text("보고")');
  await page.waitForSelector('.reports .report-item');
  const reported = (await lite(app, DEMO(10))).story.index.filter((r) => r.final).map((r) => String(r.n)).reverse();
  assert.equal(reported.length, 56);
  assert.deepEqual(await page.locator('.reports .report-item').evaluateAll((els) => els.map((el) => el.dataset.turn)), reported, 'every report, newest first');

  await deck(page, s.id);
  await page.click('.tab:has-text("보고")');
  await page.waitForSelector('.reports .report-item');
  assert.deepEqual(await page.locator('.reports .report-item').evaluateAll((els) => els.map((el) => el.dataset.turn)), ['5', '4', '3', '2', '1'], 'the automatic turns\' reports too');
  const last = page.locator('.reports .report-item[data-turn="5"]');
  assert.match(await last.innerText(), /결과[\s\S]*정리를 마쳤습니다/);
  assert.doesNotMatch(await last.innerText(), /다음 단계|배포 전에/, 'folded to its first section');
  await last.locator('button', { hasText: '전체 보기' }).click();
  await page.waitForFunction(() => /배포 전에 검토가 필요합니다/.test(document.querySelector('.reports .report-item[data-turn="5"]')?.innerText ?? ''));
  assert.equal(await page.locator('.reports .report-item[data-turn="4"] button', { hasText: '전체 보기' }).count(), 0, 'a one-section report has nothing more');

  // z and x fold and unfold the reports where they are: the Reports tab stays.
  await page.evaluate(() => document.activeElement?.blur?.());
  const unfolded = () => page.locator('.reports [data-md-fold][aria-expanded="true"]').count();
  assert.ok(await unfolded() > 0, 'sections open to start with');
  await page.keyboard.press('z');
  await page.waitForFunction(() => !document.querySelector('.reports [data-md-fold][aria-expanded="true"]'));
  assert.equal(await page.locator('.tab[aria-selected="true"]').innerText(), '보고', 'still on Reports');
  await page.keyboard.press('x');
  await page.waitForFunction(() => !document.querySelector('.reports [data-md-fold][aria-expanded="false"]'));
  assert.equal(await page.locator('.tab[aria-selected="true"]').innerText(), '보고');
  // The flow's own keys still take the human to the Flow tab.
  await page.keyboard.press(']');
  await page.waitForSelector('.flow-list');
  assert.deepEqual(problems, []);
});

// ── what one change costs ───────────────────────────────────────────────────────────────────────

test('news of a session costs that session\'s row of the overview and, when it is open, its lite detail; the board takes the row in its place', async (t) => {
  const app = await calm(t);
  const id = DEMO(10);
  const { page, problems } = await open(t, app.url);
  // The rail's notes card, docked open at 1920, reads the session's memos once when it is drawn: that read is over
  // before the test listens, so whatever is read from then on is what the news costs.
  const memos = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sessions/${id}/memos`);
  await deck(page, id);
  await memos;
  await page.waitForTimeout(500);
  const asked = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/') && u.pathname !== '/api/presence' && u.pathname !== '/api/stream') asked.push(u.pathname + u.search); });
  const strips = () => page.locator('.rack-pane a.strip').evaluateAll((els) => els.map((el) => el.dataset.session));
  const before = await strips();
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sessions/${id}/lite`);
  app.tower.broadcast('change', { ids: [id] });
  await reread;
  await page.waitForTimeout(300);
  // The lite detail is asked since the revision the page holds (SCALE-6): only its rows that changed come.
  assert.deepEqual(asked.map((x) => x.replace(/\?since=[0-9a-f]+\.\d+\.\d+$/, '')).sort(), [`/api/overview?ids=${encodeURIComponent(id)}`, `/api/sessions/${id}/lite`].sort(), 'the row and the lite detail, nothing else');
  assert.ok(asked.some((x) => /\/lite\?since=/.test(x)), `the lite detail since its revision: ${asked}`);
  assert.deepEqual(await strips(), before, 'the board is the same board');

  // News of another session: its row only. A session the tower no longer lists leaves the board.
  asked.length = 0;
  const other = before.find((x) => x !== id);
  const row = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview');
  app.tower.broadcast('change', { ids: [other] });
  await row;
  await page.waitForTimeout(300);
  assert.deepEqual(asked, [`/api/overview?ids=${encodeURIComponent(other)}`]);
  await page.route('**/api/overview?ids=*', async (route) => {
    const response = await passOn(route);
    if (!response) return;
    const body = await bodyOf(response, route);
    if (!body) return;
    body.sessions = body.sessions.filter((s) => s.id !== other);
    await route.fulfill({ response, json: body });
  });
  app.tower.broadcast('change', { ids: [other] });
  await page.waitForFunction((sid) => ![...document.querySelectorAll('.rack-pane a.strip')].some((el) => el.dataset.session === sid), other);
  assert.deepEqual(await strips(), before.filter((x) => x !== other));
  assert.deepEqual(problems, []);
});

test('a run of the briefing helper starting or ending is not news of the board: the page reads nothing again for it', async (t) => {
  const app = await calm(t);
  const id = DEMO(10);
  const { page, problems } = await open(t, app.url);
  const memos = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sessions/${id}/memos`);
  await deck(page, id);
  await memos;
  const asked = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname === '/api/overview' || u.pathname.endsWith('/lite')) asked.push(u.pathname + u.search); });
  const other = (await page.locator('.rack-pane a.strip').evaluateAll((els) => els.map((el) => el.dataset.session))).find((x) => x !== id);
  // The open session's run starts and ends, then news of another session follows on the same stream: once that news is
  // read, the frames before it were handled, and what was read is what the news costs — nothing for the run.
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview');
  app.tower.broadcast('assist', { sessionId: id, runId: 'r1', state: 'running' });
  app.tower.broadcast('assist', { sessionId: id, runId: 'r1', state: 'done' });
  app.tower.broadcast('change', { ids: [other] });
  await read;
  assert.deepEqual(asked, [`/api/overview?ids=${encodeURIComponent(other)}`]);
  assert.deepEqual(problems, []);
});

// ── the Jobs tab ────────────────────────────────────────────────────────────────────────────────

test('the Agents and jobs tab lists the subagents without reading the full detail, then or on news of the session', async (t) => {
  const app = await start(t);
  const id = DEMO(2);
  const { page, problems } = await open(t, app.url);
  const asked = [];
  page.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith(`/api/sessions/${id}`)) asked.push(p.slice(`/api/sessions/${id}`.length) || '/'); });
  await deck(page, id);
  await page.click('.tab:has-text("에이전트")');
  await page.waitForSelector('.tabpanel a[href*="/a/"]');
  assert.match(await page.locator('.tabpanel').innerText(), /대시보드 컴포넌트 구조 파악/);
  // News that the jobs moved: the lite detail again, and the tab's rows again — never the whole detail.
  const full = await (await fetch(`${app.base}/api/sessions/${id}/lite`, { headers: { 'x-centaur-token': app.token } })).json();
  await page.route((u) => u.pathname === `/api/sessions/${id}/lite`, async (route) => {
    const response = await passOn(route);
    if (!response) return;
    const body = await bodyOf(response, route);
    if (!body) return;
    body.agents = { ...body.agents, running: (full.agents?.running ?? 0) + 1 };
    await route.fulfill({ response, json: body });
  });
  const reread = page.waitForResponse((r) => { const p = new URL(r.url()).pathname; return p.startsWith(`/api/sessions/${id}`) && !p.endsWith('/lite'); });
  app.tower.broadcast('change', { ids: [id] });
  await reread;
  assert.ok(!asked.includes('/'), `never the full detail: ${asked.join(' ')}`);
  assert.deepEqual(problems, []);
});

// ── the snapshot ────────────────────────────────────────────────────────────────────────────────

test('a snapshot opens from disk with Flow and Reports working from the data it carries, and asks for nothing', async (t) => {
  const s = keyed(Date.now());
  const app = await start(t, [s]);
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ko-KR' });
  t.after(() => context.close());
  const page = await context.newPage();
  const seen = watchPage(page);
  const { problems } = seen;
  const requests = [];
  page.on('request', (r) => { if (!r.url().startsWith('data:')) requests.push(r.url()); });
  await page.goto(pathToFileURL(file).href);
  await waitOrTell(page, '.strip', seen);
  await deck(page, s.id);
  assert.equal(await page.locator('.flow-panel .turn[data-turn="5"]').count(), 1, 'the latest turn');
  await page.click('.flow-list .trow[data-turn="1"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="1"] .phase');
  await page.click('.flow-list .trow.is-fold');
  await page.click('.flow-list .trow[data-turn="2"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="2"]');
  await page.click('.tab:has-text("보고")');
  await page.waitForSelector('.reports .report-item[data-turn="5"]');
  await page.locator('.reports .report-item[data-turn="5"] button', { hasText: '전체 보기' }).click();
  await page.waitForFunction(() => /배포 전에 검토가 필요합니다/.test(document.querySelector('.reports .report-item[data-turn="5"]')?.innerText ?? ''));
  await deck(page, DEMO(10));
  await page.click('.flow-list .trow[data-turn="6"]');
  await page.waitForSelector('.flow-panel .turn[data-turn="6"]');
  assert.deepEqual(problems, []);
  assert.deepEqual(requests, [pathToFileURL(file).href], 'nothing but the file itself');
});
