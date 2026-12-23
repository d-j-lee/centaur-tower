// End-to-end: the workspace viewer (D40). The Workspace tab opens on the files the session changed; a spec it wrote in
// a scratch folder opens as a document with a table of contents, folds all and to a level, and marks the section a
// later edit changed; a secret's values are hidden, a key is refused, a link out of the workspace is not followed; and
// what the session did to a file is shown as diffs. At 1440 and at 1024 wide. A snapshot carries no workspace viewer.
// Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { buildWorkspace, KEY_LINES } from '../fixtures/workspace/build.js';
import { DRAW_CHARS, DRAW_ROWS, LINE_CHARS, MARK_COST, PAGE_CHARS, PAGE_ROWS } from '../../web/js/diff.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passOn } from './browser.js';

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
test.before(async () => { browser = await launchBrowser(); });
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

async function open(t, app, width, { id = ID, height = 900, before } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page, { ignore: REFUSED });
  if (before) await before(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid, id);
  await page.click('.tab:has-text("작업 공간")');
  await waitOrTell(page, '.ws-touched', seen);
  return { page, seen };
}

/** How far the panes that scroll scroll sideways: the deck pane, and the layout that scrolls it below 980. */
const sideways = (page) => page.evaluate(() => Object.fromEntries(['.deck-pane', '.layout'].map((sel) => {
  const el = document.querySelector(sel);
  return [sel, el ? el.scrollWidth - el.clientWidth : null];
})));

const touchedItem = (page, name) => page.locator('.ws-touched li').filter({ has: page.locator('.ws-open', { hasText: name }) });
const folds = (page) => page.locator('.ws-file-view .md-fold').evaluateAll((els) => els.map((el) => el.getAttribute('aria-expanded')));

for (const width of [1440, 1024]) {
  test(`the workspace at ${width}: files the session changed first, a spec as a document, secrets hidden, the session's edits as diffs`, async (t) => {
    const { app, ws, s, root, plan } = await setUp(t);
    const { page, seen } = await open(t, app, width);

    // The files this session and its subagents changed come first, before the folders.
    assert.equal(await page.locator('.ws-viewer h3').first().innerText(), '이 세션과 서브에이전트가 만진 파일');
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
    // The page does not scroll; the pane that does must not scroll sideways either.
    const over = await sideways(page);
    assert.ok(over['.deck-pane'] <= 0 && over['.layout'] <= 0, JSON.stringify(over));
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

// ── what the session did to a file: the cases the calls themselves make hard ─────────────────────

const EID = 'e0000b53-de00-4000-8000-000000000b53';

/**
 * A tower on one session in a fresh project: `build(s, proj)` adds its calls (and writes the files they leave). `cwd`: the
 * session stood there instead.
 */
async function towerWith(t, build, { cwd } = {}) {
  const proj = path.join(tmpDir('centaur-wse-'), 'proj');
  fs.mkdirSync(proj, { recursive: true });
  const s = new FakeSession({ id: EID, cwd: cwd ?? proj, start: Date.now() - 30 * MIN, branch: 'main' }).prompt('고쳐줘').say('고칩니다.');
  build(s, proj);
  s.end('끝');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [s]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  return { app, proj, s, root };
}

const write = (s, file, content) => { fs.writeFileSync(file, content); return s.tool('Write', { file_path: file, content }, { text: `File created successfully at: ${file}` }); };
const calls = (page) => page.locator('.ws-edits .ws-call');

test('a file only a subagent edited: browsed and opened, its edits are shown, the agent named with its hidden characters marked', async (t) => {
  const { app, proj, s, root } = await towerWith(t, (s, proj) => {
    fs.mkdirSync(path.join(proj, 'docs'));
    fs.writeFileSync(path.join(proj, 'docs', 'plan.md'), '# Plan\n\nv2\n');
    fs.writeFileSync(path.join(proj, 'docs', 'quiet.md'), '# Quiet\n');
    write(s, path.join(proj, 'main.txt'), 'm\n');
    s.agent({ type: 'general-purpose', description: '계획 ‮수정', build: (a) => a.tool('Edit', { file_path: path.join(proj, 'docs', 'plan.md'), old_string: 'v1', new_string: 'v2' }, { text: 'The file has been updated.' }) });
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  assert.equal(await page.locator('.ws-touched li').count(), 2, 'the subagent\'s file is in the list');
  assert.deepEqual([await touchedItem(page, 'plan.md').locator('.flag').allInnerTexts(), await touchedItem(page, 'main.txt').locator('.flag').count()], [['서브에이전트가 바꿈'], 0]);
  await page.click('.ws-browse');
  await page.locator('.ws-entries [data-entry="docs"] button').click();
  await page.locator('.ws-entries [data-entry="plan.md"] button').click();
  await page.waitForSelector('.ws-file-view .md-doc');
  await calls(page).first().waitFor();
  assert.equal(await calls(page).count(), 1);
  const head = await calls(page).locator('.ws-call-head').textContent();
  assert.ok(head.includes('⟨U+202E⟩') && !head.includes('‮'), head);
  assert.deepEqual([await calls(page).locator('.d-del .code').innerText(), await calls(page).locator('.d-add .code').innerText()], ['v1', 'v2']);
  // The panel says what it is made of.
  assert.match(await page.locator('.ws-edits .ws-edits-scope').innerText(), /편집·쓰기 도구 호출만/);
  // A file nobody edited, browsed: no panel.
  await page.locator('.ws-entries [data-entry="quiet.md"] button').click();
  await page.waitForFunction(() => /quiet\.md/.test(document.querySelector('.ws-file-head')?.textContent ?? ''));
  await page.waitForSelector('.ws-file-view .md-doc');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.ws-edits').count(), 0);
  // A subagent changes another file while the tab is shown: no call of the session's own, and the list is read again.
  s.agent({ type: 'general-purpose', description: '이어서', build: (a) => a.tool('Write', { file_path: path.join(proj, 'docs', 'later.md'), content: '# Later\n' }) });
  writeTree(root, [s]);
  await app.index.scan();
  app.tower.broadcast('change', { ids: [EID] });
  await touchedItem(page, 'later.md').waitFor();
  assert.equal(await page.locator('.ws-touched li').count(), 3);
  assert.deepEqual(seen.problems, []);
});

test('a file on a network share the session does not stand on: it is not opened, and what the session did to it is still shown; a device path says it once', async (t) => {
  // No test reaches a network: a call that names the host would be answered here, and none is made.
  const asked = [];
  for (const name of ['lstat', 'realpath', 'stat', 'open']) {
    const was = fs.promises[name];
    t.mock.method(fs.promises, name, function (p, ...rest) {
      if (!/[\\/]srv9[\\/]/.test(String(p))) return was.call(this, p, ...rest);
      asked.push(`${name} ${p}`);
      return Promise.reject(Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }));
    });
  }
  const { app } = await towerWith(t, (s) => {
    s.tool('Edit', { file_path: '\\\\srv9\\share\\plan.md', old_string: 'v1', new_string: 'v2' }, { text: 'The file has been updated.' })
      .tool('Edit', { file_path: '\\\\?\\UNC\\srv9\\share\\old\\..\\plan.md', old_string: 'v2', new_string: 'v3' }, { text: 'The file has been updated.' })
      .tool('Write', { file_path: '\\\\?\\pipe\\agent', content: 'x' }, { text: 'ok' });
  }, { cwd: 'C:\\work\\app' });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  assert.equal(await touchedItem(page, 'plan.md').count(), 1, 'one file, however it was spelled');
  await touchedItem(page, 'plan.md').locator('.ws-open').click();
  await page.waitForSelector('.ws-refused');
  assert.match(await page.locator('.ws-refused').innerText(), /UNC·장치 경로는 받지 않습니다/);
  await calls(page).first().waitFor();
  assert.deepEqual([await calls(page).locator('.d-del .code').allInnerTexts(), await calls(page).locator('.d-add .code').allInnerTexts()], [['v1', 'v2'], ['v2', 'v3']]);
  await touchedItem(page, 'agent').locator('.ws-open').click();
  await page.waitForFunction(() => /pipe/.test(document.querySelector('.ws-file-head')?.textContent ?? '') && document.querySelector('.ws-refused'));
  await page.waitForTimeout(300);
  assert.deepEqual([await page.locator('.ws-file-view [role="alert"]').count(), await page.locator('.ws-edits').count()], [1, 0]);
  assert.deepEqual(asked, []);
  assert.deepEqual(seen.problems, []);
});

test('a session folder named with a hidden character: the root picker draws it marked', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    write(s, path.join(proj, 'a.txt'), 'a\n');
    const other = path.join(path.dirname(proj), 'other‮txt.exe');
    fs.mkdirSync(other);
    s.cwd = other;
    s.tick(MIN).prompt('저쪽에서도').say('네.');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  const options = await page.locator('.ws-root-pick option').evaluateAll((els) => els.map((el) => [el.value.includes('‮'), el.textContent]));
  assert.equal(options.length, 2);
  assert.ok(options.some(([raw, text]) => raw && text.includes('⟨U+202E⟩')), JSON.stringify(options));
  assert.ok(options.every(([, text]) => !text.includes('‮')), JSON.stringify(options));
  assert.deepEqual(seen.problems, []);
});

test('a file a shell command may have changed between two writes: the panel says it may have, and says what it shows', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'f.txt');
    write(s, f, 'one\n');
    s.tool('Bash', { command: 'sed -i s/one/two/ f.txt' }, { text: '' });
    write(s, f, 'two\nthree\n');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 2);
  assert.equal(await calls(page).nth(0).locator('.ws-call-shell').count(), 0);
  assert.match(await calls(page).nth(1).locator('.ws-call-shell').innerText(), /셸 명령[\s\S]*바뀌었을 수 있습니다/);
  assert.match(await page.locator('.ws-edits .ws-edits-scope').innerText(), /편집·쓰기 도구 호출만/);
  assert.deepEqual(seen.problems, []);
});

test('a replace all that would build 81,000,000 characters: drawn at once, with its own text and a word that it is too large to rebuild', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'gen.txt');
    write(s, f, 'a'.repeat(9000));
    s.tool('Edit', { file_path: f, old_string: 'a', new_string: 'b'.repeat(9000), replace_all: true }, { text: 'The file has been updated.' });
    write(s, f, 'x\n');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 3);
  await calls(page).nth(2).locator('.ws-diff').waitFor();
  assert.match(await calls(page).nth(1).locator('.ws-call-big').innerText(), /너무 커서/);
  assert.match(await calls(page).nth(2).innerText(), /파일 전체를 씀/);
  const longest = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('.ws-diff td.code')].map((td) => td.textContent.length)));
  assert.ok(longest <= 9000 * 2, `the longest line drawn: ${longest}`);
  assert.deepEqual(errors, []);
  assert.deepEqual(seen.problems, []);
});

test('a few KB of replace-alls over a text multiplied near the bound: drawn at once, the call where the work ran out says so, the rest are their own text', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'gen.txt');
    write(s, f, 'b'.repeat(2000));
    s.tool('Edit', { file_path: f, old_string: 'b', new_string: 'b'.repeat(2000), replace_all: true }, { text: 'The file has been updated.' });
    // Each part goes over all 4,000,000 characters; together three hundred times.
    const swaps = Array.from({ length: 100 }, (_, i) => (i % 2 ? { old_string: 'c', new_string: 'b', replace_all: true } : { old_string: 'b', new_string: 'c', replace_all: true }));
    for (let k = 0; k < 3; k += 1) s.tool('MultiEdit', { file_path: f, edits: swaps }, { text: 'Applied 100 edits.' });
    write(s, f, 'x\n');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 6);
  await calls(page).nth(5).locator('.ws-diff').waitFor();
  assert.deepEqual(await calls(page).evaluateAll((els) => els.map((el) => !!el.querySelector('.ws-call-much'))), [false, false, true, false, false, false]);
  assert.match(await calls(page).nth(2).locator('.ws-call-much').innerText(), /일이 너무 많/);
  assert.match(await calls(page).nth(5).innerText(), /파일 전체를 씀/, 'the last write is its own text');
  assert.equal(await page.evaluate(() => 1), 1, 'the page answers');
  assert.deepEqual(errors, []);
  assert.deepEqual(seen.problems, []);
});

test('48 MultiEdits of 100 edits each: at most DRAW_ROWS rows drawn, the newest call first, the rest counted or folded, each ask a page more', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'gen.txt');
    fs.writeFileSync(f, 'x\n');
    for (let k = 0; k < 48; k += 1) {
      s.tool('MultiEdit', { file_path: f, edits: Array.from({ length: 100 }, (_, i) => ({ old_string: `${'a\n'.repeat(48)}${i}`, new_string: `${'b\n'.repeat(48)}${i}` })) }, { text: 'Applied 100 edits.' });
    }
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  // Drawn whole, the answer is 465,600 rows: that took tens of seconds.
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 48, null, { timeout: 15_000 });
  const drawn = () => page.evaluate(() => {
    const all = [...document.querySelectorAll('.ws-edits .ws-call')];
    return { rows: document.querySelectorAll('.ws-edits .ws-diff tr').length, newest: all.at(-1).querySelectorAll('.ws-diff tr.d-add').length,
      folded: all.filter((el) => el.classList.contains('is-folded')).length, counted: all.at(-1).querySelectorAll('.ws-diff-box.is-count').length };
  });
  const first = await drawn();
  assert.ok(first.rows > 0 && first.rows <= DRAW_ROWS, JSON.stringify(first));
  assert.ok(first.newest > 0, `the newest call's diffs are drawn: ${JSON.stringify(first)}`);
  assert.equal(first.folded, 47, JSON.stringify(first));
  assert.ok(first.counted > 0, JSON.stringify(first));
  assert.match(await calls(page).first().innerText(), /MultiEdit[\s\S]*100/);
  assert.match(await page.locator('.ws-edits .ws-edits-budget').innerText(), new RegExp(String(DRAW_ROWS).replace(/\B(?=(\d{3})+$)/g, ',?')));
  // The oldest call, asked for: a page of rows, not all 9,700 of them.
  await calls(page).first().locator('.ws-call-open').click();
  await calls(page).first().locator('.ws-diff tr').first().waitFor();
  const opened = await calls(page).first().locator('.ws-diff tr').count();
  assert.ok(opened > 0 && opened <= PAGE_ROWS, `${opened} rows for the call opened`);
  // A diff past the budget, asked for: its rows, a page at most.
  const count = calls(page).last().locator('.ws-diff-box.is-count').first();
  await count.locator('.ws-diff-more').click();
  await page.waitForFunction((n) => document.querySelectorAll('.ws-edits .ws-call')[47].querySelectorAll('.ws-diff-box.is-count').length === n - 1, first.counted);
  const after = await drawn();
  assert.ok(after.rows - first.rows - opened <= PAGE_ROWS && after.rows > first.rows + opened, JSON.stringify({ first, opened, after }));
  assert.deepEqual(seen.problems, []);
});

/** Per drawn line: the characters of its own text, apart from the word that says how many more it has. */
const drawnLines = (page) => page.evaluate(() => [...document.querySelectorAll('.ws-edits .ws-diff td.code')]
  .map((td) => [...td.childNodes].filter((n) => !n.classList?.contains('ws-cut')).map((n) => n.textContent).join('').length));

test('lines of millions of characters, and many lines of thousands: the first draw draws DRAW_CHARS characters at most, a line LINE_CHARS, each ask a bounded page more', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    // The proof: each third call is compared with one line of 4,000,001 characters, built from a few KB of answer.
    const f = path.join(proj, 'gen.txt');
    for (let k = 0; k < 12; k += 1) {
      write(s, f, `${'a'.repeat(2000)}x`);
      s.tool('Edit', { file_path: f, old_string: 'a', new_string: 'b'.repeat(2000), replace_all: true }, { text: 'The file has been updated.' });
      write(s, f, 'x\n');
    }
    // Two hundred lines of 9,000 characters before each write: the rows' budget alone would draw 18 M characters.
    const g = path.join(proj, 'wide.txt');
    for (let k = 0; k < 16; k += 1) {
      write(s, g, 'a\n'.repeat(200));
      s.tool('Edit', { file_path: g, old_string: 'a', new_string: 'b'.repeat(9000), replace_all: true }, { text: 'The file has been updated.' });
      write(s, g, 'x\n');
    }
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.locator('.ws-touched li[data-touched$="gen.txt"] .ws-open').click();
  // Drawn whole, the first draw took ten seconds and more.
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 36, null, { timeout: 30_000 });
  await calls(page).last().locator('.ws-diff .d-del').waitFor();
  const first = await drawnLines(page);
  const total = first.reduce((a, b) => a + b, 0);
  assert.ok(total <= DRAW_CHARS, `${total} characters drawn`);
  assert.ok(Math.max(...first) <= LINE_CHARS, `the longest line drawn: ${Math.max(...first)}`);
  assert.ok((await page.locator('.ws-edits .ws-diff tr').count()) <= DRAW_ROWS);
  // The newest call's long line: its first LINE_CHARS characters, and how many it has past them.
  const del = calls(page).last().locator('.ws-diff .d-del td.code').first();
  assert.match(await del.locator('.ws-cut').innerText(), new RegExp(`${(4_000_001 - LINE_CHARS).toLocaleString('en-US').replace(/,/g, ',?')}자`));
  assert.equal((await del.evaluate((td) => [...td.childNodes].filter((n) => !n.classList?.contains('ws-cut')).map((n) => n.textContent).join(''))).length, LINE_CHARS);
  // Asked for, it draws LINE_CHARS more of itself; nothing else moves.
  await del.locator('.ws-line-more').click();
  await page.waitForFunction((n) => {
    const td = [...document.querySelectorAll('.ws-edits .ws-call')].at(-1).querySelector('.ws-diff .d-del td.code');
    return [...td.childNodes].filter((x) => !x.classList?.contains('ws-cut')).map((x) => x.textContent).join('').length === n;
  }, 2 * LINE_CHARS);
  const wider = await drawnLines(page);
  assert.equal(wider.reduce((a, b) => a + b, 0) - total, LINE_CHARS);

  // Many lines of 9,000 characters: the characters run out before the rows do. The newest call is drawn, the oldest folded.
  await page.locator('.ws-touched li[data-touched$="wide.txt"] .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 48, null, { timeout: 30_000 });
  await calls(page).last().locator('.ws-diff .d-del').first().waitFor();
  const many = await drawnLines(page);
  const sum = many.reduce((a, b) => a + b, 0);
  assert.ok(sum > 0 && sum <= DRAW_CHARS, `${sum} characters drawn`);
  assert.ok(await calls(page).first().evaluate((el) => el.classList.contains('is-folded')), 'the oldest call is folded');
  assert.match(await page.locator('.ws-edits .ws-edits-budget').innerText(), new RegExp(String(DRAW_CHARS).replace(/\B(?=(\d{3})+$)/g, ',?')));
  // The newest diff's next page: PAGE_CHARS characters at most.
  const more = calls(page).last().locator('.ws-diff-more').first();
  await more.click();
  await page.waitForFunction((n) => [...document.querySelectorAll('.ws-edits .ws-diff td.code')].length > n, many.length);
  const paged = await drawnLines(page);
  const added = paged.reduce((a, b) => a + b, 0) - sum;
  assert.ok(added > 0 && added <= PAGE_CHARS, `${added} characters the ask added`);
  assert.equal(await page.evaluate(() => 1), 1, 'the page answers');
  assert.deepEqual(errors, []);
  assert.deepEqual(seen.problems, []);
});

test('lines of millions of hidden characters: each is a mark of its own, and the first draw draws DRAW_CHARS / MARK_COST of them at most', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'rtl.txt');
    for (let k = 0; k < 16; k += 1) {
      write(s, f, `${'a'.repeat(2000)}x`);
      s.tool('Edit', { file_path: f, old_string: 'a', new_string: '\u202E'.repeat(2000), replace_all: true }, { text: 'The file has been updated.' });
      write(s, f, 'x\n');
    }
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.locator('.ws-touched .ws-open').click();
  // Counted as characters, the marks were 192,000 elements: seconds of drawing.
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 48, null, { timeout: 30_000 });
  await calls(page).last().locator('.ws-diff .d-del').waitFor();
  const marks = await page.locator('.ws-edits .ws-diff td.code .bidi').count();
  assert.ok(marks > 0 && marks <= DRAW_CHARS / MARK_COST, `${marks} marks drawn`);
  const del = calls(page).last().locator('.ws-diff .d-del td.code').first();
  assert.ok((await del.textContent()).includes('⟨U+202E⟩') && !(await del.textContent()).includes('\u202E'), 'drawn as marks');
  assert.equal(await page.evaluate(() => 1), 1, 'the page answers');
  assert.deepEqual(errors, []);
  assert.deepEqual(seen.problems, []);
});

test('fifty notebook cells of hidden characters: the newest drawn as marks, the rest folded, within DRAW_CHARS; a folded cell drawn when asked', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const nb = path.join(proj, 'nb.ipynb');
    fs.writeFileSync(nb, '{}\n');
    for (let k = 0; k < 50; k += 1) s.tool('NotebookEdit', { notebook_path: nb, cell_id: `c${k}`, new_source: '\u202E'.repeat(7000), edit_mode: 'replace', cell_type: 'code' }, { text: `Updated cell c${k}` });
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.locator('.ws-touched .ws-open').click();
  // Drawn whole, the 341,300 marks blocked the page for seconds.
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 50, null, { timeout: 30_000 });
  await calls(page).last().locator('.ws-cell-text').waitFor();
  const marks = await page.locator('.ws-edits .ws-cell .bidi').count();
  assert.ok(marks > 0 && marks <= DRAW_CHARS / MARK_COST, `${marks} marks drawn`);
  assert.ok(await calls(page).first().evaluate((el) => el.classList.contains('is-folded')), 'the oldest cell is folded');
  await calls(page).first().locator('.ws-call-open').click();
  await calls(page).first().locator('.ws-cell-text .bidi').first().waitFor();
  const opened = await calls(page).first().locator('.ws-cell .bidi').count();
  assert.ok(opened > 0 && opened <= LINE_CHARS, `${opened} marks for the cell opened`);
  assert.equal(await page.evaluate(() => 1), 1, 'the page answers');
  assert.deepEqual(errors, []);
  assert.deepEqual(seen.problems, []);
});

test('a re-read whose answer is the same draws nothing again: the rows on screen stay the nodes they were', async (t) => {
  const { app, s, root, proj } = await towerWith(t, (s0, p) => {
    write(s0, path.join(p, 'f.txt'), 'one\n');
    s0.tool('Edit', { file_path: path.join(p, 'f.txt'), old_string: 'one', new_string: 'two' }, { text: 'The file has been updated.' });
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call .ws-diff tr').length > 0);
  await page.evaluate(() => { window.__row = document.querySelector('.ws-edits .ws-diff tr'); window.__draws = document.querySelector('.ws-edits .ws-calls').dataset.draws; });
  let reads = 0;
  page.on('requestfinished', (r) => { if (/files\/edits/.test(r.url())) reads += 1; });
  // The session moves: it writes another file. The viewer reads this file's edits again, and gets the same answer.
  fs.writeFileSync(path.join(proj, 'g.txt'), 'g\n');
  s.tick(MIN).prompt('또').tool('Write', { file_path: path.join(proj, 'g.txt'), content: 'g\n' }, { text: 'File created.' }).end('끝');
  writeTree(root, [s]);
  await app.index.scan();
  app.tower.broadcast('change', { ids: [EID] });
  await page.waitForFunction(() => document.querySelectorAll('.ws-touched li').length === 2);
  for (let i = 0; i < 40 && reads < 1; i += 1) await page.waitForTimeout(100);
  assert.ok(reads >= 1, 'the edits were read again');
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({ same: window.__row === document.querySelector('.ws-edits .ws-diff tr'), connected: window.__row.isConnected,
    was: window.__draws, draws: document.querySelector('.ws-edits .ws-calls').dataset.draws }));
  assert.match(String(after.was), /^\d+$/, JSON.stringify(after));
  assert.deepEqual([after.same, after.connected, after.draws], [true, true, after.was], JSON.stringify(after));
  assert.deepEqual(seen.problems, []);
});

test('an empty file written with nothing known before it: said as an empty file of 0 lines, never as the same text as before', async (t) => {
  const { app } = await towerWith(t, (s, proj) => { write(s, path.join(proj, '__init__.py'), ''); });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await calls(page).first().waitFor();
  const said = await calls(page).first().innerText();
  assert.match(said, /빈 파일[\s\S]*0줄/, said);
  assert.doesNotMatch(said, /앞과 같은 내용/, said);
  assert.deepEqual(seen.problems, []);
});

test('a notebook cell edit is one cell with its own text; the next write is compared with the write before it', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const nb = path.join(proj, 'nb.ipynb');
    write(s, nb, '{\n "cells": [],\n "v": 1\n}\n');
    s.tool('NotebookEdit', { notebook_path: nb, cell_id: 'c‮1', new_source: 'print(2)', edit_mode: 'replace', cell_type: 'code' }, { text: 'Updated cell c1' });
    write(s, nb, '{\n "cells": [],\n "v": 2\n}\n');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 3);
  const cell = calls(page).nth(1);
  assert.equal(await cell.locator('.ws-diff').count(), 0, 'a cell is not diffed');
  assert.equal(await cell.locator('.ws-cell-text').innerText(), 'print(2)');
  const said = await cell.locator('.ws-cell').textContent();
  assert.match(said, /셀/);
  assert.ok(said.includes('⟨U+202E⟩') && !said.includes('‮'), said);
  const next = calls(page).nth(2);
  assert.match(await next.innerText(), /앞의 쓰기와 비교/);
  assert.deepEqual([await next.locator('.d-del .code').innerText(), await next.locator('.d-add .code').innerText()], [' "v": 1', ' "v": 2']);
  assert.deepEqual(seen.problems, []);
});

test('changes the line diff cannot show are said in words; trailing spaces on a changed line are drawn', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'q.txt');
    write(s, f, 'a\r\nb\r\n');
    write(s, f, 'a\nb\n');
    write(s, f, 'a\nb  \n');
    write(s, f, 'a\nb  ');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 4);
  const stat = (k) => calls(page).nth(k).locator('.ws-diff-stat').innerText();
  assert.match(await stat(1), /줄 끝[\s\S]*CRLF[\s\S]*LF/);
  assert.doesNotMatch(await stat(1), /\+0/);
  assert.match(await stat(3), /마지막 줄바꿈[\s\S]*없어/);
  assert.doesNotMatch(await stat(3), /\+0/);
  const third = calls(page).nth(2);
  assert.equal(await third.locator('.d-add .ws-trail').count(), 1);
  assert.equal(await third.locator('.d-del .ws-trail').count(), 0);
  assert.equal((await third.locator('.d-add .ws-trail').textContent()).length, 2);
  assert.deepEqual(seen.problems, []);
});

test('a no-break space added at the end of a line is drawn ⍽ in the trailing run, unlike a space\'s ·, and its tooltip says what it is (A2-2)', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'n.txt');
    write(s, f, 'x = 1\n');
    write(s, f, 'x = 1 \n');
    write(s, f, 'x = 1 \n');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 3);
  const second = calls(page).nth(1);
  assert.deepEqual(await second.locator('.d-add .ws-trail').allTextContents(), ['⍽'], 'the added line shows what it ends with');
  assert.equal(await second.locator('.d-del .ws-trail').count(), 0);
  assert.match(await second.locator('.d-add .ws-trail').getAttribute('title'), /줄 끝 공백 1개[\s\S]*공백 문자 1개\(U\+00A0,/);
  assert.equal(await second.locator('.ws-unseen').count(), 0, 'the space is seen: no invisible-only note');
  // A space for the no-break space: the two read the same (the note), and the marks show which is which.
  const third = calls(page).nth(2);
  assert.deepEqual([await third.locator('.d-del .ws-trail').allTextContents(), await third.locator('.d-add .ws-trail').allTextContents()], [['⍽'], ['·']]);
  assert.equal(await third.locator('.d-add .ws-unseen').count(), 1);
  assert.deepEqual(seen.problems, []);
});

test('a narrow no-break space (U+202F) added at the end of a line is drawn ⍽ in the trailing run, and its tooltip names it by its code point (R3-2)', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'p.txt');
    write(s, f, 'prix : 5 €\n');
    write(s, f, 'prix : 5 €\u202F\u00A0\n');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 2);
  const second = calls(page).nth(1);
  assert.deepEqual(await second.locator('.d-add .ws-trail').allTextContents(), ['⍽⍽'], 'the added line shows what it ends with');
  assert.equal(await second.locator('.d-del .ws-trail').count(), 0);
  const tip = await second.locator('.d-add .ws-trail').getAttribute('title');
  assert.match(tip, /줄 끝 공백 2개/);
  assert.match(tip, /U\+00A0, U\+202F/, 'the run\'s characters, each by its code point');
  assert.deepEqual(seen.problems, []);
});

for (const width of [1024, 1440]) {
  test(`at ${width}, a session with 45 files: opening one ${width < 1200 ? 'brings the file into sight and its name gets the focus' : 'leaves the pane where it was'}`, async (t) => {
    const { app } = await towerWith(t, (s, proj) => {
      for (let i = 0; i < 45; i += 1) write(s, path.join(proj, `f${String(i).padStart(2, '0')}.txt`), `${i}\n`);
    });
    const { page, seen } = await open(t, app, width, { id: EID });
    assert.equal(await page.locator('.ws-touched li').count(), 45);
    const item = page.locator('.ws-touched li').nth(40).locator('.ws-open');
    const name = (await item.innerText()).trim();
    await item.scrollIntoViewIfNeeded();
    const top = await page.evaluate(() => document.querySelector('.deck-pane').scrollTop);
    await item.click();
    await page.waitForFunction((n) => document.querySelector('.ws-file-head')?.textContent.includes(n), name);
    await page.waitForTimeout(300);
    const at = await page.evaluate(() => {
      const pane = document.querySelector('.deck-pane').getBoundingClientRect();
      const head = document.querySelector('.ws-file-name').getBoundingClientRect();
      const active = document.activeElement;
      return { pane: { top: pane.top, bottom: pane.bottom }, head: { top: head.top, bottom: head.bottom }, scrollTop: document.querySelector('.deck-pane').scrollTop,
        focus: active?.classList.contains('ws-file-name') ? 'name' : active?.classList.contains('ws-open') ? 'button' : active?.tagName };
    });
    if (width < 1200) {
      assert.ok(at.head.top >= at.pane.top - 1 && at.head.bottom <= at.pane.bottom + 1, JSON.stringify(at));
      assert.equal(at.focus, 'name', JSON.stringify(at));
    } else {
      assert.equal(at.scrollTop, top, JSON.stringify(at));
      assert.equal(at.focus, 'button', JSON.stringify(at));
    }
    assert.deepEqual(seen.problems, []);
  });
}

test('at 1024 by 900, 45 files: when the file\'s first reading arrives, its name moves to the pane\'s top and its text follows; a re-read does not move', async (t) => {
  const long = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n');
  const { app, s, root, proj } = await towerWith(t, (s0, p) => {
    for (let i = 0; i < 45; i += 1) write(s0, path.join(p, `f${String(i).padStart(2, '0')}.txt`), i === 40 ? long : `${i}\n`);
  });
  // The reading is held back a moment, so the first scroll surely runs before the text is there.
  const { page, seen } = await open(t, app, 1024, {
    id: EID,
    before: (pg) => pg.route('**/workspace/file?**', async (route) => { await new Promise((r) => setTimeout(r, 300)); await route.continue(); }),
  });
  const item = touchedItem(page, 'f40.txt').locator('.ws-open');
  await item.scrollIntoViewIfNeeded();
  await item.click();
  await page.waitForFunction(() => document.querySelector('.ws-file-view .ws-text')?.textContent.includes('line 199'));
  await page.waitForTimeout(300);
  // The pane that scrolls: the nearest box around the file's name that scrolls, or the page.
  const where = () => page.evaluate(() => {
    const name = document.querySelector('.ws-file-name');
    let pane = name.parentElement;
    while (pane && !(/(auto|scroll)/.test(getComputedStyle(pane).overflowY) && pane.scrollHeight > pane.clientHeight)) pane = pane.parentElement;
    pane = pane ?? document.scrollingElement;
    const top = pane === document.scrollingElement ? 0 : pane.getBoundingClientRect().top;
    const body = document.querySelector('.ws-file-view .ws-text').getBoundingClientRect();
    window.__pane = pane;
    return { pane: top, head: name.getBoundingClientRect().top, body: { top: body.top, bottom: body.bottom }, view: innerHeight, scrollTop: pane.scrollTop,
      which: pane.className || pane.tagName };
  });
  const at = await where();
  assert.ok(at.head - at.pane >= -1 && at.head - at.pane <= 120, JSON.stringify(at));
  assert.ok(at.body.top < at.view && at.body.bottom > 0, JSON.stringify(at));
  // The human scrolls away; the session writes the file again and the page reads it again: nothing moves.
  await page.evaluate(() => { window.__pane.scrollTop = 0; });
  s.tick(MIN).prompt('또');
  write(s, path.join(proj, 'f40.txt'), `${long}\nmore`).end('끝');
  writeTree(root, [s]);
  await app.index.scan();
  app.tower.broadcast('change', { ids: [EID] });
  await page.waitForFunction(() => document.querySelector('.ws-file-view .ws-text')?.textContent.includes('more'), null, { timeout: 15000 });
  await page.waitForTimeout(300);
  assert.equal((await where()).scrollTop, 0);
  assert.deepEqual(seen.problems, []);
});

test('the page asks for one file\'s edits once at a time: a move while a reading is out waits for it, then reads once', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let hit;
  const first = new Promise((r) => { hit = r; });
  const flights = { now: 0, most: 0, sent: 0 };
  const { app, s, root, proj } = await towerWith(t, (s0, p) => { write(s0, path.join(p, 'f.txt'), 'one\n'); });
  const { page, seen } = await open(t, app, 1440, {
    id: EID,
    before: (pg) => pg.route('**/files/edits?**', async (route) => {
      flights.sent += 1; flights.now += 1; flights.most = Math.max(flights.most, flights.now);
      hit();
      if (flights.sent === 1) await gate;
      const response = await passOn(route);
      flights.now -= 1;
      if (!response) return;
      await route.fulfill({ response });
    }),
  });
  await page.locator('.ws-touched .ws-open').click();
  await first;
  // The session edits the file while the first reading is out.
  fs.writeFileSync(path.join(proj, 'f.txt'), 'two\n');
  s.tick(MIN).prompt('또').tool('Edit', { file_path: path.join(proj, 'f.txt'), old_string: 'one', new_string: 'two' }, { text: 'The file has been updated.' }).end('끝');
  writeTree(root, [s]);
  await app.index.scan();
  app.tower.broadcast('change', { ids: [EID] });
  await page.waitForFunction(() => /수정 1/.test(document.querySelector('.ws-touched li')?.textContent ?? ''));
  await page.waitForTimeout(400);
  release();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 2);
  assert.equal(flights.most, 1, JSON.stringify(flights));
  assert.equal(flights.sent, 2, JSON.stringify(flights));
  assert.deepEqual(seen.problems, []);
});

for (const width of [1024, 900]) {
  test(`at ${width}, a notebook cell with a long unbroken id: the id wraps, and the pane does not scroll sideways`, async (t) => {
    const id = `c${'x'.repeat(189)}`;
    const { app } = await towerWith(t, (s, proj) => {
      const nb = path.join(proj, 'nb.ipynb');
      write(s, nb, '{\n "cells": []\n}\n');
      s.tool('NotebookEdit', { notebook_path: nb, cell_id: id, new_source: 'print(1)', edit_mode: 'replace', cell_type: 'code' }, { text: 'Updated cell' });
    });
    const { page, seen } = await open(t, app, width, { id: EID });
    await page.locator('.ws-touched .ws-open').click();
    await page.waitForSelector('.ws-edits .ws-cell');
    assert.ok((await page.locator('.ws-cell').first().textContent()).includes(id));
    const over = await sideways(page);
    assert.ok(over['.deck-pane'] <= 0 && over['.layout'] <= 0, JSON.stringify(over));
    assert.deepEqual(seen.problems, []);
  });
}

test('a line that differs from the one it replaces only in characters nobody sees says so; a BOM and a zero-width space are drawn as marks', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'u.txt');
    write(s, f, 'const a = 1;\nb c\nd\n');
    write(s, f, '﻿const a = 1;\nb c\nd​\n');
    write(s, f, 'const a = 2;\nb c\nd​\n');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 3);
  const second = calls(page).nth(1);
  assert.equal(await second.locator('.d-add').count(), 3);
  assert.equal(await second.locator('.d-add .ws-unseen').count(), 3, 'each of the three lines says only invisible characters changed');
  assert.match(await second.locator('.d-add .ws-unseen').first().innerText(), /보이지 않는 문자만/);
  const added = await second.locator('.d-add .code').allTextContents();
  assert.ok(added[0].startsWith('⟨U+FEFF⟩') && added[2].includes('⟨U+200B⟩'), JSON.stringify(added));
  assert.ok(added.every((x) => !/[﻿​]/.test(x)), 'none of them is left unseen');
  // A change one can see is not one.
  assert.equal(await calls(page).nth(2).locator('.ws-unseen').count(), 0);
  assert.deepEqual(seen.problems, []);
});

test('an ideographic space in place of a space says only invisible characters differ; the Ogham space mark, drawn as a dash one sees, does not (R3-2)', async (t) => {
  const { app } = await towerWith(t, (s, proj) => {
    const f = path.join(proj, 'o.txt');
    write(s, f, 'a b\nc d\n');
    write(s, f, 'a　b\nc d\n');
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await page.locator('.ws-touched .ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 2);
  const added = calls(page).nth(1).locator('.d-add');
  assert.deepEqual(await added.locator('.code').allTextContents(), ['a　b — 보이지 않는 문자만 다름', 'c d']);
  assert.equal(await added.nth(0).locator('.ws-unseen').count(), 1, 'a blank for a blank: the line reads the same');
  assert.equal(await added.nth(1).locator('.ws-unseen').count(), 0, 'the dash is plain to see: no note says otherwise');
  assert.deepEqual(seen.problems, []);
});

test('a file ranked below the top fifty, open, is read again when the session edits it again', async (t) => {
  // Fifty-one files written three times each rank above it; one more edit keeps it below them all.
  const { app, s, root, proj } = await towerWith(t, (s0, p) => {
    write(s0, path.join(p, 'low.txt'), 'one\n');
    for (let i = 0; i < 51; i += 1) for (let k = 0; k < 3; k += 1) write(s0, path.join(p, `f${String(i).padStart(2, '0')}.txt`), `${i} ${k}\n`);
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  const lite = async () => (await (await fetch(`${app.base}/api/sessions/${EID}/lite`, { headers: { 'x-centaur-token': app.token } })).json());
  const before = await lite();
  assert.ok(!(before.files ?? []).some((f) => f.path.endsWith('low.txt')), 'the file is not among the lite detail\'s top fifty');
  await touchedItem(page, 'low.txt').locator('.ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 1);
  fs.writeFileSync(path.join(proj, 'low.txt'), 'two\n');
  s.tick(MIN).prompt('또').tool('Edit', { file_path: path.join(proj, 'low.txt'), old_string: 'one', new_string: 'two' }, { text: 'The file has been updated.' }).end('끝');
  writeTree(root, [s]);
  await app.index.scan();
  app.tower.broadcast('change', { ids: [EID] });
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 2, null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.ws-file-view .ws-text')?.textContent.includes('two'));
  assert.deepEqual(seen.problems, []);
});

test('a file ranked below the top fifty, open, is read again when the session\'s edit of it fails: the panel lists the failed call (A2-3)', async (t) => {
  const { app, s, root, proj } = await towerWith(t, (s0, p) => {
    write(s0, path.join(p, 'low.txt'), 'one\n');
    for (let i = 0; i < 51; i += 1) for (let k = 0; k < 3; k += 1) write(s0, path.join(p, `f${String(i).padStart(2, '0')}.txt`), `${i} ${k}\n`);
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await touchedItem(page, 'low.txt').locator('.ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 1);
  // The edit's result is an error: the file's own counts take it back, and the top fifty do not move.
  s.tick(MIN).prompt('또').tool('Edit', { file_path: path.join(proj, 'low.txt'), old_string: 'nope', new_string: 'two' }, { error: 'String to replace not found in file.' }).end('끝');
  writeTree(root, [s]);
  await app.index.scan();
  app.tower.broadcast('change', { ids: [EID] });
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 2, null, { timeout: 15000 });
  assert.equal(await page.locator('.ws-edits .ws-call.is-failed').count(), 1, 'the failed call is listed, as failed');
  assert.deepEqual(seen.problems, []);
});

test('an open file a subagent is editing is read again when the edit gets its result, in a later scan than its call', async (t) => {
  const { app, s, root, proj } = await towerWith(t, (s0, p) => {
    write(s0, path.join(p, 'theirs.txt'), 'one\n');
    s0.agent({ type: 'general-purpose', description: '고치기', running: true, build: (a) => a.tool('Edit', { file_path: path.join(p, 'theirs.txt'), old_string: 'one', new_string: 'two' }, { text: 'The file has been updated.' }) });
    s0.agents[0].result = s0.agents[0].records.pop();                       // the edit waits: its result is not written yet
  });
  const { page, seen } = await open(t, app, 1440, { id: EID });
  await touchedItem(page, 'theirs.txt').locator('.ws-open').click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 2);
  const text = () => page.locator('.ws-file-view .ws-text').textContent();
  assert.equal(await text(), 'one\n');
  fs.writeFileSync(path.join(proj, 'theirs.txt'), 'two\n');
  s.agents[0].records.push(s.agents[0].result);
  writeTree(root, [s]);
  await app.index.scan();
  app.tower.broadcast('change', { ids: [EID] });
  await page.waitForFunction(() => document.querySelector('.ws-file-view .ws-text')?.textContent === 'two\n', null, { timeout: 15000 });
  assert.deepEqual(seen.problems, []);
});

/** The result of the session's last call, in a record of its own, after the call was read: refused by the human, or done. */
function answer(s, { refused }) {
  const use = [...s.records].reverse().find((r) => r.message?.content?.some?.((b) => b.type === 'tool_use'));
  const id = use.message.content.find((b) => b.type === 'tool_use').id;
  s.tick(30_000);
  const r = s.base('user');
  const text = refused
    ? "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."
    : 'The file has been updated.';
  r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: refused }] };
  r.sourceToolAssistantUUID = use.uuid;
  if (refused) { r.toolDenialKind = 'user-rejected'; r.toolUseResult = 'User rejected tool use'; }
  s.records.push(r);
}

for (const refused of [true, false]) {
  test(`a file ranked below the top fifty, open: the session's edit of it waits for its result, which comes in a later scan ${refused ? 'refused' : 'done'} — the panel says so (R3-1)`, async (t) => {
    const { app, s, root, proj } = await towerWith(t, (s0, p) => {
      write(s0, path.join(p, 'low.txt'), 'one\n');
      for (let i = 0; i < 51; i += 1) for (let k = 0; k < 3; k += 1) write(s0, path.join(p, `f${String(i).padStart(2, '0')}.txt`), `${i} ${k}\n`);
    });
    const { page, seen } = await open(t, app, 1440, { id: EID });
    await touchedItem(page, 'low.txt').locator('.ws-open').click();
    await page.waitForFunction(() => document.querySelectorAll('.ws-edits .ws-call').length === 1);
    const moved = async () => { writeTree(root, [s]); await app.index.scan(); app.tower.broadcast('change', { ids: [EID] }); };
    // Scan 1: the call, waiting for the human.
    s.tick(MIN).prompt('또').pending('Edit', { file_path: path.join(proj, 'low.txt'), old_string: 'one', new_string: 'two' });
    await moved();
    await page.waitForFunction(() => {
      const listed = document.querySelectorAll('.ws-edits .ws-call');
      return listed.length === 2 && [...listed[1].querySelectorAll('.flag')].some((f) => f.textContent === '결과를 기다리는 중');
    });
    // Scan 2: its result.
    if (!refused) fs.writeFileSync(path.join(proj, 'low.txt'), 'two\n');
    answer(s, { refused });
    await moved();
    await page.waitForFunction((failed) => {
      const listed = document.querySelectorAll('.ws-edits .ws-call');
      const flags = [...(listed[1]?.querySelectorAll('.flag') ?? [])].map((f) => f.textContent);
      return listed.length === 2 && !flags.includes('결과를 기다리는 중') && listed[1].classList.contains('is-failed') === failed;
    }, refused);
    if (!refused) await page.waitForFunction(() => document.querySelector('.ws-file-view .ws-text')?.textContent.includes('two'));
    assert.deepEqual(seen.problems, []);
  });
}
