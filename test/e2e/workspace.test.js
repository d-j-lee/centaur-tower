// End-to-end: the workspace viewer (P13). The Workspace tab opens on the files the session changed; a spec it wrote in
// a scratch folder opens as a document with a table of contents, folds all and to a level, and marks the section a
// later edit changed; a secret's values are hidden, a key is refused, a link out of the workspace is not followed; and
// what the session did to a file is shown as diffs. At 1440 and at 1024 wide. A snapshot carries no workspace viewer.
// Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { buildWorkspace, KEY_LINES } from '../fixtures/workspace/build.js';
import { watchPage, waitOrTell } from './page-watch.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const MIN = 60_000;
const ID = 'e0000b52-de00-4000-8000-000000000b52';
// The refusals this page asks for on purpose (a key file) answer 403; the browser logs each.
const REFUSED = /status of 403/;

const SPEC = (design) => [
  '# 내보내기 명세', '', '정산 내보내기의 범위와 설계.', '',
  '## 목표', '', '한 달치 정산을 CSV와 엑셀로 내려보낸다.', '', '### 범위', '', '가맹점 하나, 한 달.', '',
  '## 설계', '', design, '', '### 커서', '', '키셋 페이지로 읽는다.', '',
  '## 검증', '', 'e2e로 확인한다.', '',
].join('\n');
const GUIDE = '# 안내\n\n[A 문서](a.md)와 [바깥](../../outside/notes.txt)을 보세요.\n';

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

/**
 * A session that worked in a hostile workspace: it wrote a spec in a scratch folder outside the project, a guide in the
 * project, edited a document, the .env and the key. Its transcript is the test's own, written into a fresh tower's root.
 */
async function setUp(t) {
  const base = tmpDir('centaur-wsv-');
  const ws = await buildWorkspace(base);
  t.after(() => ws.close());
  const plan = path.join(base, 'plans', 'export-spec.md');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, SPEC('스트리밍으로 내려보낸다.'));
  const guide = path.join(ws.root, 'docs', 'guide.md');
  fs.writeFileSync(guide, GUIDE);
  const s = new FakeSession({ id: ID, cwd: ws.root, start: Date.now() - 40 * MIN, branch: 'main' })
    .prompt('내보내기 명세를 쓰고 문서를 정리해줘').say('명세부터 씁니다.')
    .tool('Write', { file_path: plan, content: SPEC('스트리밍으로 내려보낸다.') }, { text: `File created successfully at: ${plan}` })
    .tool('Write', { file_path: guide, content: GUIDE }, { text: `File created successfully at: ${guide}` })
    .tool('Edit', { file_path: path.join(ws.root, 'docs', 'a.md'), old_string: 'Text of A.', new_string: 'Text of A, rewritten.' }, { text: 'The file has been updated.' })
    .tool('Edit', { file_path: path.join(ws.root, '.env'), old_string: 'DB_PASSWORD=hunter2', new_string: 'DB_PASSWORD=hunter3' }, { text: 'The file has been updated.' })
    .tool('Edit', { file_path: path.join(ws.root, 'id_rsa'), old_string: KEY_LINES[0], new_string: KEY_LINES[1] }, { text: 'The file has been updated.' })
    .end('명세와 문서를 정리했습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  return { app, ws, s, root, plan };
}

async function open(t, app, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page, { ignore: REFUSED });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${ID}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid, ID);
  await page.click('.tab:has-text("작업 공간")');
  await waitOrTell(page, '.ws-touched', seen);
  return { page, seen };
}

const touchedItem = (page, name) => page.locator('.ws-touched li').filter({ has: page.locator('.ws-open', { hasText: name }) });
const folds = (page) => page.locator('.ws-file-view .md-fold').evaluateAll((els) => els.map((el) => el.getAttribute('aria-expanded')));

for (const width of [1440, 1024]) {
  test(`the workspace at ${width}: files the session changed first, a spec as a document, secrets hidden, the session's edits as diffs`, async (t) => {
    const { app, ws, s, root, plan } = await setUp(t);
    const { page, seen } = await open(t, app, width);

    // The files this session changed come first, before the folders.
    assert.equal(await page.locator('.ws-viewer h3').first().innerText(), '이 세션이 만진 파일');
    const spec = touchedItem(page, 'export-spec.md');
    assert.match(await spec.innerText(), /임시 파일[\s\S]*프로젝트 밖/);
    assert.equal(await page.locator('.ws-touched li').count(), 5);

    // The spec opens as a document: a table of contents, fold all, fold to level 2, unfold all.
    await spec.locator('.ws-open').click();
    await page.waitForSelector('.ws-file-view .md-toc');
    assert.equal(await page.locator('.md-toc li').count(), 6);
    await page.click('.md-toc [data-md-level="-1"]');
    // A folded section hides the sections in it: only the title's fold is left, shut.
    assert.deepEqual(await folds(page), ['false']);
    assert.equal(await page.locator('.md-toc li.is-folded').count(), 6);
    // To level 2: the title open, its three sections shut (their own sections inside them).
    await page.click('.md-toc [data-md-level="2"]');
    assert.deepEqual(await folds(page), ['true', 'false', 'false', 'false']);
    await page.click('.md-toc [data-md-level="0"]');
    assert.deepEqual(await folds(page), ['true', 'true', 'true', 'true', 'true', 'true']);
    // What the session did to it: one whole write, every line added.
    await page.waitForSelector('.ws-edits .ws-call');
    assert.equal(await page.locator('.ws-edits .ws-call').count(), 1);
    assert.match(await page.locator('.ws-edits .ws-call').innerText(), /Write[\s\S]*턴 1[\s\S]*파일 전체를 씀/);
    assert.equal(await page.locator('.ws-edits .d-add').count(), SPEC('x').split('\n').length - 1);

    // The session edits the spec again while it is shown: the section that changed is marked, and the edit is listed.
    fs.writeFileSync(plan, SPEC('스트리밍으로, 한 번에 천 줄씩 내려보낸다.'));
    s.tick(MIN).prompt('설계 절을 고쳐줘')
      .tool('Edit', { file_path: plan, old_string: '스트리밍으로 내려보낸다.', new_string: '스트리밍으로, 한 번에 천 줄씩 내려보낸다.' }, { text: 'The file has been updated.' })
      .end('고쳤습니다.');
    writeTree(root, [s]);
    await app.index.scan();
    app.tower.broadcast('change', { ids: [ID] });
    await page.waitForSelector('.ws-file-view article .flag.is-hold');
    assert.deepEqual(await page.locator('.ws-file-view article .flag.is-hold').evaluateAll((els) => els.map((el) => el.closest('h2').textContent)), [await page.locator('.ws-file-view article h2', { hasText: '설계' }).textContent()]);
    assert.equal(await page.locator('.md-toc li.is-changed').count(), 1);
    await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 2);
    const edit = page.locator('.ws-edits .ws-call').nth(1);
    assert.match(await edit.innerText(), /Edit[\s\S]*턴 2/);
    assert.deepEqual([await edit.locator('.d-del .code').innerText(), await edit.locator('.d-add .code').innerText()], ['스트리밍으로 내려보낸다.', '스트리밍으로, 한 번에 천 줄씩 내려보낸다.']);

    // .env: its values hidden in the file and in the session's edit of it.
    await touchedItem(page, '.env').locator('.ws-open').click();
    await page.waitForSelector('.ws-file-view .ws-masked');
    await page.waitForSelector('.ws-edits .ws-call');
    assert.match(await page.locator('.ws-edits .ws-call').innerText(), /가림 \d+곳/);
    // The key: refused, and nothing of it on the page; the session's edit of it is not read either.
    await touchedItem(page, 'id_rsa').locator('.ws-open').click();
    await page.waitForSelector('.ws-file-view .ws-refused');
    assert.match(await page.locator('.ws-file-view .ws-refused').innerText(), /열쇠나 자격 증명 파일/);
    assert.equal(await page.locator('.ws-edits').count(), 0);
    const text = await page.evaluate(() => document.body.innerText);
    for (const secret of ['hunter2', 'hunter3', KEY_LINES[0], KEY_LINES[1]]) assert.ok(!text.includes(secret), `${secret} is not shown`);

    // The folders, listed only when asked: a key and a link out of the workspace are listed with the reason they do not open.
    assert.equal(await page.locator('.ws-entries').count(), 0);
    await page.click('.ws-browse');
    const entry = (name) => page.locator(`.ws-entries [data-entry="${name}"]`);
    await entry('id_rsa').waitFor();
    assert.equal(await entry('id_rsa').locator('button').count(), 0);
    assert.match(await entry('id_rsa').innerText(), /열쇠나 자격 증명 파일/);
    assert.match(await entry('.env').innerText(), /값 가림/);
    if (ws.links) {
      assert.equal(await entry('link-out').locator('button').count(), 0);
      assert.match(await entry('link-out').innerText(), /작업 공간 밖을 가리키는 링크/);
    }
    // A document in the project: a link to another of its files goes there; one out of the workspace is not a link.
    await entry('docs').locator('button').click();
    await entry('guide.md').locator('button').click();
    await page.waitForSelector('.ws-file-view .md-blocked');
    assert.match(await page.locator('.ws-file-view .md-blocked').innerText(), /outside\/notes\.txt/);
    await page.locator('.ws-file-view a.md-link', { hasText: 'A 문서' }).click();
    await page.waitForFunction(() => /docs\/a\.md/.test(document.querySelector('.ws-file-head')?.textContent ?? ''));
    await page.waitForSelector('.ws-edits .ws-call');
    const a = page.locator('.ws-edits .ws-call');
    assert.deepEqual([await a.locator('.d-del .code').innerText(), await a.locator('.d-add .code').innerText()], ['Text of A.', 'Text of A, rewritten.']);

    // Two panes on a wide screen, one above the other below 1200; never wider than the window.
    const box = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { side: r('.ws-side'), main: r('.ws-main'), scroll: document.documentElement.scrollWidth, inner: window.innerWidth };
    });
    if (width >= 1200) assert.ok(box.main.left >= box.side.right - 1, JSON.stringify(box));
    else assert.ok(box.main.top >= box.side.bottom - 1, JSON.stringify(box));
    assert.ok(box.scroll <= box.inner, JSON.stringify(box));
    assert.deepEqual(seen.problems, []);
  });
}

test('the opened file is still open when the tab comes back; the lite list is there, folded', async (t) => {
  const { app } = await setUp(t);
  const { page, seen } = await open(t, app, 1440);
  await touchedItem(page, 'guide.md').locator('.ws-open').click();
  await page.waitForSelector('.ws-file-view .md-doc');
  await page.click('.tab:has-text("흐름")');
  await page.click('.tab:has-text("작업 공간")');
  await page.waitForSelector('.ws-file-view .md-doc');
  assert.match(await page.locator('.ws-file-head').innerText(), /docs\/guide\.md/);
  assert.equal(await page.locator('details.ws-all').getAttribute('open'), null);
  await page.click('details.ws-all summary');
  assert.ok(await page.locator('details.ws-all table tbody tr').count() >= 5);
  assert.deepEqual(seen.problems, []);
});

test('a snapshot has no workspace viewer: the list of files only, and it asks for nothing', async (t) => {
  const { app } = await setUp(t);
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  const page = await context.newPage();
  const seen = watchPage(page);
  const requests = [];
  page.on('request', (r) => { if (!r.url().startsWith('data:')) requests.push(r.url()); });
  await page.goto(pathToFileURL(file).href);
  await waitOrTell(page, '.strip', seen);
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${ID}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid, ID);
  await page.click('.tab:has-text("작업 공간")');
  await page.waitForSelector('.ws-viewer.is-snapshot');
  assert.match(await page.locator('.ws-viewer').innerText(), /스냅샷에는 작업 공간 보기가 없습니다/);
  assert.equal(await page.locator('.ws-touched, .ws-file-view, .ws-entries').count(), 0);
  assert.ok(await page.locator('.ws-viewer table tbody tr').count() >= 5);
  // The fleet's jobs in a snapshot: the board's counts, and a word that that is all there is.
  await page.evaluate(() => { location.hash = '#/jobs'; });
  await page.waitForSelector('.fleet-jobs');
  assert.match(await page.locator('.fleet-jobs').innerText(), /스냅샷에는 보드의 개수만 있습니다/);
  assert.deepEqual(seen.problems, []);
  assert.deepEqual(requests, [pathToFileURL(file).href], 'nothing but the file itself');
});
