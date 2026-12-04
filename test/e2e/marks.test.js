// End-to-end: what a session wrote about itself — its title, its project and branch, its prompts, its tasks, the names
// of the tools it called, its subagents' titles — is drawn with the marks of its hidden characters (format.js marked())
// on every page surface that names it: the rack, the deck's head and meta strip, the Flow tab's turn list, the Reports
// tab, the story's calls and a subagent's deck. A direction override left raw would reorder the words on screen. Each
// test gets its own tower. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { watchPage, waitOrTell } from './page-watch.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const MIN = 60_000;
const RLO = '‮';
const MARK = '⟨U+202E⟩';
const ID = 'e0000081-de00-4000-8000-000000000081';

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

/** A tower over `sessions` only, with no registry: nothing on the page is news the test did not make. */
async function tower(t, sessions) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

async function open(t, url) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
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
  await marked('the deck\'s project and branch', page.locator('.deck-meta > span').first());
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
