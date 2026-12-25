// End-to-end: what a session wrote about itself — its title, its project and branch, its prompts, its tasks, the names
// of the tools it called, its subagents' titles — is drawn with the marks of its hidden characters (format.js marked())
// on every page surface that names it: the rack, the deck's head and meta strip, the Flow tab's turn list and the files a
// turn changed, the Reports tab, the story's calls, a subagent's deck, the briefing's list and its list of sessions it
// could not read, the archive, and the requests at the band. A direction override left raw would reorder the words on
// screen. A mark stays a mark where it is put: inline, in the alarm colour, and the line it is in keeps its height. Each
// test gets its own tower.
// Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, encodeCwd, writeTree } from '../../src/demo/fabricate.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const RLO = '‮';
const MARK = '⟨U+202E⟩';
const ID = 'e0000081-de00-4000-8000-000000000081';
const PLAIN = 'e0000082-de00-4000-8000-000000000082';
const PLAIN2 = 'e0000083-de00-4000-8000-000000000083';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** A tower over `sessions` only, with no registry: nothing on the page is news the test did not make. */
async function tower(t, sessions) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

async function open(t, url, width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(url);
  await waitOrTell(page, '.strip', seen);
  return { page, problems: seen.problems };
}

/** Two frames: whatever the page was about to draw has been drawn. */
const drawn = (page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));

test('marks: a session\'s title, project, branch, prompt, task, tool name and subagent title show U+202E as a mark on the rack, the deck, Flow, Reports and the story', async (t) => {
  const now = Date.now();
  const s = new FakeSession({ id: ID, cwd: `/work/zz-${RLO}ppa`, start: 0, branch: `fix-${RLO}brang` })
    .prompt(`fix the ${RLO}txt.exe parser`)
    .tool('Edit', { file_path: `/work/zz-${RLO}ppa/src/parse.js`, old_string: 'a', new_string: 'b' })
    .tool(`mcp__srv__${RLO}loot`, { q: 'x' }, { text: 'ok' })
    .agent({ type: `rev${RLO}iew`, description: `check ${RLO}kcehc`, build: (a) => a.tool('Read', { file_path: '/work/x.js' }, { text: 'x' }).end('ok') })
    .end('done')
    .setTasks([{ subject: `task ${RLO}ksat`, status: 'in_progress' }, { subject: 'other', status: 'completed' }])
    .endAt(now - 3 * MIN);
  const app = await tower(t, [s]);
  const agentId = (await app.index.detail(ID)).agents[0].agentId;
  const { page, problems } = await open(t, app.url);

  // Every place is read, and every one that reads wrong is named.
  const wrong = [];
  const marked = async (what, locator) => {
    await locator.first().waitFor();
    const texts = await locator.evaluateAll((els) => els.map((el) => el.textContent));
    const text = texts.join(' | ');
    if (!text.includes(MARK) || text.includes(RLO)) wrong.push(`${what}: ${JSON.stringify(text)}`);
  };

  // The rack: the strip names the session by its title, its project and its branch.
  const strip = page.locator(`.rack-pane a.strip[data-session="${ID}"]`);
  await marked('the strip\'s title', strip.locator('.strip-intent'));
  await marked('the strip\'s project and branch', strip.locator('.strip-call'));

  // The deck: its head, the branch, and the tasks chip that names the task in progress.
  await strip.click();
  await page.waitForSelector('.deck h1');
  await marked('the deck\'s title', page.locator('.deck h1'));
  // (the face's disc, a span on the same line before the name since D95, is a decoration with no words)
  await marked('the deck\'s project and branch', page.locator('.deck-meta > span:not(.deck-face)').first());
  await marked('the deck\'s branch', page.locator('.deck-branch'));
  await marked('the tasks chip', page.locator('.meta-strip .gauge', { hasText: 'ksat' }).locator('small'));

  // Flow: the human's prompt in the turn list; the story's calls, by the name of the tool called.
  await marked('the Flow tab\'s turn list', page.locator('.trow.is-human .trow-label'));
  const chips = page.locator('.deck .turn .chip');
  await chips.first().waitFor();
  const names = [];
  for (let i = 0; i < await chips.count(); i += 1) {
    if (await chips.nth(i).getAttribute('aria-expanded') !== 'true') await chips.nth(i).click();
    await drawn(page);
    names.push(...await page.locator('.deck .turn .items .item-main .mono').evaluateAll((els) => els.map((el) => el.textContent)));
  }
  const tool = names.filter((n) => n.includes('loot'));
  if (!tool.length || tool.some((n) => !n.includes(MARK) || n.includes(RLO))) wrong.push(`the story's tool name: ${JSON.stringify(names)}`);

  // Reports: each report under the prompt that asked for it.
  await page.locator('.tabs .tab').nth(1).click();
  await marked('the Reports tab\'s prompt', page.locator('.report-item-prompt'));

  // A subagent's deck: its title and its type.
  await page.evaluate((h) => { location.hash = h; }, `#/s/${ID}/a/${agentId}`);
  await page.waitForFunction(() => document.querySelector('.deck h1')?.textContent.includes('kcehc'));
  await marked('the subagent deck\'s title', page.locator('.deck h1'));
  await marked('the subagent deck\'s type', page.locator('.deck-meta b'));

  assert.deepEqual(wrong, [], 'every place shows the mark, and no raw override is left to act');
  assert.deepEqual(problems, []);
});

test('marks (E2-1): the strip\'s call box draws a mark in the project or the branch inline, visible and in the alarm colour, and keeps its height — at 1000 and 1300 px', async (t) => {
  const now = Date.now();
  const s = new FakeSession({ id: ID, cwd: `/work/zz-${RLO}ppa`, start: 0, branch: `fix-${RLO}brang` }).prompt('fix the parser').end('done').endAt(now - 4 * MIN);
  // Two sessions without marks: the strip measured beside the marked one is not the rack's first, whose top rule adds a pixel.
  const plain = [PLAIN, PLAIN2].map((id, i) => new FakeSession({ id, cwd: '/work/zz-ppa', start: 0, branch: 'fix-brang' }).prompt('fix the parser').end('done').endAt(now - (i ? 3 : 5) * MIN));
  const app = await tower(t, [s, ...plain]);
  const wrong = [];
  for (const width of [1000, 1300]) {
    const { page, problems } = await open(t, app.url, width);
    await page.locator('.rack-pane a.strip').nth(2).waitFor();
    const seen = await page.evaluate(({ id, plainIds }) => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, w: r.width, h: r.height }; };
      // The alarm colour a mark is drawn in where nothing else applies to it.
      const probe = document.body.appendChild(Object.assign(document.createElement('span'), { className: 'bidi', textContent: 'x' }));
      const alarm = getComputedStyle(probe).color;
      probe.remove();
      const strip = document.querySelector(`.rack-pane a.strip[data-session="${id}"]`);
      const other = plainIds.map((p) => document.querySelector(`.rack-pane a.strip[data-session="${p}"]`)).find((el) => !el.matches(':first-of-type'));
      const call = strip.querySelector('.strip-call');
      const marks = [...call.querySelectorAll('.bidi')].map((m) => {
        const line = m.closest('.strip-call > *');                         // the project's line or the branch's
        const style = getComputedStyle(m);
        return { in: line.tagName, lineShown: getComputedStyle(line).display !== 'none', display: style.display, color: style.color, box: box(m) };
      });
      return {
        app: document.querySelector('.app')?.className, alarm, first: strip.matches(':first-of-type'), marks,
        call: box(call), plainCall: box(other.querySelector('.strip-call')), strip: box(strip), plainStrip: box(other),
      };
    }, { id: ID, plainIds: [PLAIN, PLAIN2] });
    const at = `${width} px (${seen.app})`;
    assert.equal(seen.first, false, `${at}: the marked strip is measured where it has no top rule`);
    // The project's line is shown at every width the call box is; the branch's line is left out at the middle width.
    if (!seen.marks.some((m) => m.in === 'B' && m.lineShown)) wrong.push(`${at}: the project's line is not shown: ${JSON.stringify(seen.marks)}`);
    for (const m of seen.marks.filter((x) => x.lineShown)) {
      const inside = m.box.top >= seen.call.top - 0.5 && m.box.bottom <= seen.call.bottom + 0.5;
      if (m.display !== 'inline' || !(m.box.w > 0 && m.box.h > 0) || !inside || m.color !== seen.alarm) wrong.push(`${at}: the mark in ${m.in} is not drawn as a mark: ${JSON.stringify({ ...m, alarm: seen.alarm, call: seen.call })}`);
    }
    if (seen.call.h !== seen.plainCall.h) wrong.push(`${at}: the call box is ${seen.call.h} px high with marks, ${seen.plainCall.h} px without`);
    if (seen.strip.h !== seen.plainStrip.h) wrong.push(`${at}: the strip is ${seen.strip.h} px high with marks, ${seen.plainStrip.h} px without`);
    assert.deepEqual(problems, [], at);
  }
  assert.deepEqual(wrong, [], 'each mark stays a mark on its own line of the call box, which keeps the height of one without marks');
});

test('marks (E2-2): the Flow tab\'s list of the files a turn changed shows U+202E in a path as a mark', async (t) => {
  const now = Date.now();
  const s = new FakeSession({ id: ID, cwd: '/work/zz', start: 0 })
    .prompt('fix the parser')
    .tool('Edit', { file_path: `/work/zz/src/${RLO}gpj.js`, old_string: 'a', new_string: 'b' })
    .tool('Edit', { file_path: '/work/zz/src/plain.js', old_string: 'a', new_string: 'b' })
    .end('done')
    .endAt(now - 3 * MIN);
  const app = await tower(t, [s]);
  const { page, problems } = await open(t, app.url);
  await page.locator(`.rack-pane a.strip[data-session="${ID}"]`).click();
  const files = page.locator('.in-turn .in-turn-row', { hasText: 'plain.js' }).locator('.mono');
  await files.waitFor();
  const text = await files.textContent();
  assert.ok(text.includes(`src/${MARK}gpj.js`) && !text.includes(RLO), `the changed files: ${JSON.stringify(text)}`);
  assert.ok(text.includes('src/plain.js'), 'the other path is listed as it is');
  assert.deepEqual(problems, []);
});

test('marks (R3-3): the briefing\'s list names a session by its label and title with U+202E as a mark, so does its list of sessions it could not read, and the item keeps its height', async (t) => {
  const now = Date.now();
  const s = new FakeSession({ id: ID, cwd: `/work/zz-${RLO}ppa`, start: 0, branch: `fix-${RLO}brang` }).prompt(`fix the ${RLO}txt.exe parser`).end('done').endAt(now - 4 * MIN);
  // Two sessions without marks: the item measured beside the marked one is not the list's first, whose top rule adds a pixel.
  const plain = [PLAIN, PLAIN2].map((id, i) => new FakeSession({ id, cwd: '/work/zz-ppa', start: 0, branch: 'fix-brang' }).prompt('fix the txt.exe parser').end('done').endAt(now - (i ? 3 : 5) * MIN));
  const app = await tower(t, [s, ...plain]);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  // The tower could not read the marked session's transcript once: the briefing's health names it.
  await page.route('**/api/health', async (route) => {
    const response = await passOn(route);
    if (!response) return;
    const body = await bodyOf(response, route);
    if (!body) return;
    await route.fulfill({ response, json: { ...body, errors: [{ id: ID, message: 'unreadable' }] } });
  });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  const item = (id) => page.locator('.queue-item', { has: page.locator(`a[href$="${id}"]`) });
  await item(ID).waitFor();
  await item(PLAIN).waitFor();
  await item(PLAIN2).waitFor();
  assert.deepEqual(await Promise.all([ID, PLAIN2].map((id) => item(id).evaluate((el) => el.matches(':first-child')))), [false, false], 'neither item measured is the list\'s first');
  const who = await item(ID).locator('.queue-who').evaluate((el) => ({
    project: el.querySelector('b').textContent, title: el.querySelector('.queue-title').textContent, all: el.textContent,
    marks: [...el.querySelectorAll('.bidi')].map((m) => getComputedStyle(m).display),
  }));
  const wrong = [];
  if (!who.project.includes(MARK)) wrong.push(`the project: ${JSON.stringify(who.project)}`);
  if (!who.title.includes(MARK)) wrong.push(`the title: ${JSON.stringify(who.title)}`);
  // One name for the session (UI-7): its label, here its checkout's folder, which is the project; then the title.
  if (who.all.split(MARK).length !== 3 || who.all.includes(RLO)) wrong.push(`the label and the title: ${JSON.stringify(who.all)}`);
  if (who.marks.some((d) => d !== 'inline')) wrong.push(`a mark is not inline: ${JSON.stringify(who.marks)}`);
  const heights = await Promise.all([ID, PLAIN2].map((id) => item(id).evaluate((el) => el.getBoundingClientRect().height)));
  if (heights[0] !== heights[1]) wrong.push(`the item is ${heights[0]} px high with marks, ${heights[1]} px without`);
  const unread = page.locator('.health-bad li a');
  await unread.waitFor();
  const named = await unread.textContent();
  // The same one name there (UI-7): the label, which is the project here — one mark, the branch not said again.
  if (named.split(MARK).length !== 2 || named.includes(RLO)) wrong.push(`the session it could not read: ${JSON.stringify(named)}`);
  assert.deepEqual(wrong, [], 'every place shows the mark, and no raw override is left to act');
  assert.deepEqual(seen.problems, []);
});

test('marks (R3-3): the archive names a session by its title and project with U+202E as a mark, and the row keeps its height', async (t) => {
  const root = tmpDir('centaur-claude-');
  const old = (id, cwd) => new FakeSession({ id, cwd, start: Date.now() - 40 * DAY }).prompt('오래 전에 맡긴 일').end('끝냈습니다.');
  const sessions = [old(ID, '/work/zz-ppa'), old(PLAIN, '/work/zz-ppa2')];
  writeTree(root, sessions);
  // A project folder named with the override (Claude Code writes none, but the tower lists whatever folder is there).
  const marked = path.join(root, 'projects', `-work-zz-${RLO}ppa`);
  fs.renameSync(path.join(root, 'projects', encodeCwd('/work/zz-ppa')), marked);
  const past = new Date(Date.now() - 40 * DAY);
  fs.utimesSync(path.join(marked, `${ID}.jsonl`), past, past);
  fs.utimesSync(path.join(root, 'projects', encodeCwd('/work/zz-ppa2'), `${PLAIN}.jsonl`), past, past);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  assert.equal(app.index.archive().length, 2);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  // The row's title, when the answer carries one, is the session's own words too.
  await page.route('**/api/archive', async (route) => {
    const response = await passOn(route);
    if (!response) return;
    const rows = await bodyOf(response, route);
    if (!rows) return;
    await route.fulfill({ response, json: rows.map((r) => (r.id === ID ? { ...r, title: `fix the ${RLO}txt.exe parser` } : r)) });
  });
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane .empty', seen);
  await page.evaluate(() => { location.hash = '#/archive'; });
  const row = (id) => page.locator('.archive tbody tr', { has: page.locator(`a[href$="${id}"]`) });
  await row(ID).waitFor();
  await row(PLAIN).waitFor();
  const cells = await row(ID).evaluate((el) => ({ title: el.querySelector('a').textContent, project: el.querySelectorAll('td')[1].textContent }));
  const wrong = [];
  for (const [what, text] of Object.entries(cells)) if (!text.includes(MARK) || text.includes(RLO)) wrong.push(`the ${what}: ${JSON.stringify(text)}`);
  const heights = await Promise.all([ID, PLAIN].map((id) => row(id).evaluate((el) => el.getBoundingClientRect().height)));
  if (heights[0] !== heights[1]) wrong.push(`the row is ${heights[0]} px high with marks, ${heights[1]} px without`);
  assert.deepEqual(wrong, [], 'every place shows the mark, and no raw override is left to act');
  assert.deepEqual(seen.problems, []);
});

test('marks (A1): the decision ledger shows U+202E in a push\'s remote as a mark, in its row and in the turn\'s decisions, so it names the remote the push went to', async (t) => {
  const s = new FakeSession({ id: ID, cwd: '/work/zz-push', start: 0 })
    .prompt('환불 고쳐서 올려줘')
    .tool('Bash', { command: `git push ${RLO}gro.live main` }, { text: '' })
    .end('올렸습니다.')
    .endAt(Date.now() - 2 * MIN);
  const app = await tower(t, [s]);
  const { page, problems } = await open(t, app.url);
  await page.locator(`.rack-pane a.strip[data-session="${ID}"]`).click();
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid && !!document.querySelector('.flow .trow'), ID);
  const inTurn = page.locator('.in-turn .in-turn-row', { hasText: '푸시' });
  await inTurn.waitFor();
  const turnText = await inTurn.textContent();
  assert.ok(turnText.includes(`→ ${MARK}gro.live`) && !turnText.includes(RLO), `the turn's decisions: ${JSON.stringify(turnText)}`);
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press('D');
  const out = page.locator('.flow-ledger li[data-kind="push"] .ledger-out');
  await out.waitFor();
  const outText = await out.textContent();
  assert.ok(outText.includes(`→ ${MARK}gro.live`) && !outText.includes(RLO), `the ledger row: ${JSON.stringify(outText)}`);
  assert.deepEqual(problems, []);
});

test('marks: a request at the band names its session with U+202E as a mark — in the one-line card, the full card, the list past the fifth and the head of the folded band — and the link reads as it looks; the deck\'s head shows one in where the session runs', async (t) => {
  const s = new FakeSession({ id: ID, cwd: `/work/zz-${RLO}ppa`, start: Date.now() - 20_000, entrypoint: `cli${RLO}x` }).prompt('배포해줘').say('살펴봅니다.');
  const other = (id, cwd) => new FakeSession({ id, cwd, start: Date.now() - 20_000 }).prompt('배포해줘').say('살펴봅니다.');
  const app = await tower(t, [s, other(PLAIN, '/work/api'), other(PLAIN2, '/work/web')]);
  const { page, problems } = await open(t, app.url);
  const file = (sessionId, n) => {
    const a = app.desk.requestApproval({ sessionId, tool: 'Bash', command: `git push --force origin b${n}`, segment: `git push --force origin b${n}`, rule: 'force-push', cwd: '/work', why: '' });
    app.tower.broadcast('approval', { id: a.id, sessionId });
    app.tower.broadcast('change', { ids: [sessionId] });
  };
  file(ID, 1);
  const wrong = [];
  const look = async (what, selector) => {
    await page.locator(selector).first().waitFor();
    const text = await page.locator(selector).first().textContent();
    if (!text.includes(`zz-${MARK}ppa`) || text.includes(RLO)) wrong.push(`${what}: ${JSON.stringify(text)}`);
  };
  await look('the one-line card', '.approval.is-compact .approval-who');
  await page.setViewportSize({ width: 1100, height: 900 });
  await look('the full card', '.approval:not(.is-compact) h2 .approval-who');
  if (await page.locator('.approval h2').getByRole('link', { name: `zz-${MARK}ppa`, exact: true }).count() !== 1) wrong.push('the full card\'s link by its name');
  [PLAIN, PLAIN, PLAIN2, PLAIN2, ID].forEach((id, i) => file(id, i + 2));
  await look('the list past the fifth', '.approval-row b');
  await page.locator('.dock-head').click();
  await look('the folded band\'s head', '.dock-first b');
  await page.evaluate((h) => { location.hash = h; }, `#/s/${ID}`);
  await page.locator('.deck-meta').waitFor();
  const meta = await page.locator('.deck-meta').textContent();
  if (!meta.includes(`cli${MARK}x`) || meta.includes(RLO)) wrong.push(`the deck's head: ${JSON.stringify(meta)}`);
  assert.deepEqual(wrong, [], 'every place shows the mark, and no raw override is left to act');
  assert.deepEqual(problems, []);
});
