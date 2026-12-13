// End-to-end, where a directive goes, said by the deck's composer in each state a session can be in (web/js/delivery.js,
// D84): its one line on when it goes, the send row's buttons and their sentences, what a resting session offers beside
// it (its open terminal, or the resume command), an item's flag and the rail once a directive waits. A real tower over
// fabricated sessions whose hook was seen (telemetry in the state directory), one alive by the registry, one closed,
// one headless, one delegating, one whose hook was never seen. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { t, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

const ID = (n) => `d1e10000-de00-4000-8000-${String(n).padStart(12, '0')}`;
const START = () => Date.now() - 20_000;

/**
 * The fleet: each a state the composer speaks of differently. Every one is hooked but the last. A live one's registry
 * entry names this very process, which runs; one with no entry in a registry that can be read whole has gone.
 */
const fleet = () => ({
  working: new FakeSession({ id: ID(1), cwd: '/work/run', start: START(), branch: 'run' }).prompt('결제 모듈을 고쳐줘').say('오류 처리를 살펴봅니다.').live('busy', { pid: process.pid }),
  asking: new FakeSession({ id: ID(2), cwd: '/work/ask', start: START(), branch: 'ask' }).prompt('대시보드를 만들어줘').pending('AskUserQuestion', { questions: [{ question: '차트 라이브러리는?' }] }).live('waiting', { pid: process.pid }),
  open: new FakeSession({ id: ID(3), cwd: '/work/open', start: START(), branch: 'open' }).prompt('문서를 고쳐줘').end('고쳤습니다.').live('idle', { pid: process.pid }),
  closed: new FakeSession({ id: ID(4), cwd: '/work/closed', start: START(), branch: 'closed' }).prompt('정리해줘').end('정리했습니다.'),
  headless: new FakeSession({ id: ID(5), cwd: '/work/batch', start: START(), branch: 'batch' }).headless().prompt('보고서를 써줘').end('썼습니다.'),
  delegating: new FakeSession({ id: ID(6), cwd: '/work/review', start: START(), branch: 'review' }).prompt('리뷰해줘')
    .agent({ type: 'reviewer', description: 'review the diff', running: true, build: (sub) => sub.say('보는 중') }).live('busy', { pid: process.pid }),
  nohook: new FakeSession({ id: ID(7), cwd: '/work/bare', start: START(), branch: 'bare' }).prompt('빌드해줘').say('빌드합니다.').live('busy', { pid: process.pid }),
});

async function tower(ctx, sessions) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  writeTree(root, Object.values(sessions));
  const state = new State(home, () => Date.now());
  for (const [name, s] of Object.entries(sessions)) if (name !== 'nohook') state.appendEvent(s.id, { event: 'SessionStart', source: 'startup' });
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  ctx.after(() => app.stop());
  return app;
}

async function open(ctx, app, lang) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: lang === 'en' ? 'en-US' : 'ko-KR' });
  ctx.after(() => context.close());
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, seen };
}

/** Each session's first prompt: the head of its deck (a resting session's strip may be folded in the rack, so no strip is waited for). */
const TITLE = { 1: '결제 모듈을 고쳐줘', 2: '대시보드를 만들어줘', 3: '문서를 고쳐줘', 4: '정리해줘', 5: '보고서를 써줘', 6: '리뷰해줘', 7: '빌드해줘' };
/** Opens a session's deck and its composer; resolves with what the composer shows. */
async function composer(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await page.waitForFunction((title) => document.querySelector('.deck h1')?.textContent === title, TITLE[Number(id.slice(-2))]);
  if (await page.locator('.compose-closed').count()) await page.click('.compose-closed');
  await page.waitForSelector('.compose textarea');
  return page.evaluate(() => {
    const c = document.querySelector('.compose');
    return {
      lines: [...c.querySelectorAll(':scope > p')].map((p) => p.textContent),
      first: c.querySelector(':scope > h2 + p')?.getAttribute('title') ?? null,
      buttons: [...c.querySelectorAll('.compose-send .btn')].map((b) => ({ act: b.dataset.act, text: b.textContent, title: b.getAttribute('title'), primary: b.classList.contains('is-primary') })),
      keys: c.querySelector('.compose-keys')?.textContent ?? null,
      open: c.querySelector('.compose-open')?.textContent ?? null,
      resume: !!c.querySelector('.resume-box'),
    };
  });
}

for (const lang of ['ko', 'en']) test(`the composer says where a directive goes, and offers the buttons that fit, in each state (${lang})`, { timeout: 120_000 }, async (ctx) => {
  setLang(lang);
  ctx.after(() => setLang('ko'));
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const rows = new Map(app.index.overview().sessions.map((r) => [r.id, r]));
  const row = (name) => rows.get(sessions[name].id);
  // The fixture is what it means to be.
  assert.deepEqual(Object.keys(sessions).map((name) => [name, row(name).status.state, row(name).hooked, row(name).alive]), [
    ['working', 'working', true, true], ['asking', 'needs_you', true, true], ['open', 'your_turn', true, true], ['closed', 'your_turn', true, false],
    ['headless', 'idle', true, false], ['delegating', 'working', true, true], ['nohook', 'working', false, true]]);
  assert.equal(row('delegating').status.delegating, true);
  const { page, seen } = await open(ctx, app, lang);
  const acts = (c) => c.buttons.map((b) => `${b.primary ? '*' : ''}${b.act}`);

  const work = await composer(page, sessions.working.id);
  assert.equal(work.lines[0], t('dl.now.working'), 'working: right after the next tool batch');
  assert.equal(work.first, t('dl.now.working'), 'and the whole sentence on hover, where the strip cuts it');
  assert.deepEqual(acts(work), ['*now', 'turnEnd', 'hold']);
  assert.deepEqual(work.buttons.map((b) => b.title), [t('dl.now.working'), t('dl.turnEnd.working'), t('dl.hold')]);
  assert.equal(work.keys, t('nt.send.keys'));
  assert.deepEqual([work.open, work.resume], [null, false]);

  const ask = await composer(page, sessions.asking.id);
  assert.equal(ask.lines[0], t('compose.waiting.cli'), 'a question: where it is answered');
  assert.deepEqual(acts(ask), ['*hold', 'afterAnswer', 'turnEnd'], 'on hold first: what is written now is seldom the answer');
  assert.deepEqual(ask.buttons.map((b) => b.text), [t('nt.send.hold'), t('nt.send.afterAnswer'), t('nt.send.turnEnd')]);
  assert.deepEqual(ask.buttons.map((b) => b.title), [t('dl.hold'), t('dl.now.answer'), t('dl.turnEnd.answer')]);
  assert.equal(ask.keys, t('nt.send.keys.answer'));

  const open_ = await composer(page, sessions.open.id);
  assert.equal(open_.lines[0], t('dl.now.open'));
  assert.deepEqual([open_.open, open_.resume], [t('compose.idle'), false], 'its terminal is open: type there — no resume command for a second process');
  assert.deepEqual(open_.buttons.map((b) => b.title), [t('dl.now.open'), t('dl.turnEnd.resting'), t('dl.hold')]);

  const closed = await composer(page, sessions.closed.id);
  assert.equal(closed.lines[0], t('dl.now.closed'));
  assert.deepEqual([closed.open, closed.resume], [null, true], 'closed: the resume command');

  const headless = await composer(page, sessions.headless.id);
  assert.equal(headless.lines[0], t('dl.now.headless'));
  assert.equal(headless.resume, true);

  const agent = await composer(page, sessions.delegating.id);
  assert.equal(agent.lines[0], t('dl.now.agent'), 'a subagent runs: not until its call returns, and never to the subagent');

  const bare = await composer(page, sessions.nohook.id);
  assert.deepEqual(bare.lines.slice(0, 2), [t('compose.p'), t('compose.nohook')], 'no hook seen: the general rule, and that none was seen');
  assert.equal(bare.buttons[0].title, t('dl.nohook'));
  assert.deepEqual(seen.problems, []);
});

test('a directive left for a resting session waits "with the next prompt" — its flag, the rail and the closed composer say so; one for a question waits on the answer', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const { page, seen } = await open(ctx, app, 'ko');
  const sent = (id, body) => fetch(`${app.base}/api/sessions/${id}/directives`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

  // Two for the resting session, now and at the turn end: the turn is over, so the next prompt — and the next turn's end.
  await composer(page, sessions.open.id);
  await sent(sessions.open.id, { text: '다음엔 표도 고쳐줘', when: 'now' });
  await sent(sessions.open.id, { text: '끝나면 요약해줘', when: 'turnEnd' });
  await page.waitForFunction(() => document.querySelectorAll('.compose li[data-status="pending"]').length === 2);
  const flags = await page.evaluate(() => [...document.querySelectorAll('.compose li[data-status="pending"]')].map((li) => ({ when: li.dataset.when, text: li.querySelector('.flag').textContent, title: li.querySelector('.flag').getAttribute('title') })));
  const byWhen = Object.fromEntries(flags.map((f) => [f.when, f]));
  assert.deepEqual(byWhen.now, { when: 'now', text: '⧗ 대기 중 · 다음 프롬프트와 함께', title: t('dl.now.open') });
  assert.deepEqual(byWhen.turnEnd, { when: 'turnEnd', text: '⧗ 대기 중 · 다음 턴이 끝나면', title: t('dl.turnEnd.resting') });
  // The rail says it in the same few words.
  if (!(await page.locator('.rail').count())) { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Backslash'); }
  await page.waitForSelector('.card-pending .pending');
  const rail = await page.evaluate(() => [...document.querySelectorAll('.card-pending li[data-pending="queued"]')].map((li) => li.querySelector('.pending-what').textContent));
  assert.deepEqual(rail.sort(), [t('dl.s.nextTurn'), t('dl.s.prompt')].sort());

  // The question: Ctrl+Enter still sends now — said as "after the answer" — and the main button keeps it on hold.
  await composer(page, sessions.asking.id);
  await page.fill('.compose textarea', '차트는 나중에 정하자');
  await page.click('.compose .compose-send .btn.is-primary');
  await page.waitForFunction(() => document.querySelector('.compose li[data-when="hold"]'));
  await page.fill('.compose textarea', '먼저 표부터');
  await page.focus('.compose textarea');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.querySelector('.compose li[data-when="now"][data-status="pending"]'));
  const items = app.desk.listDirectives(sessions.asking.id).map((x) => [x.text, x.when]);
  assert.deepEqual(items, [['차트는 나중에 정하자', 'hold'], ['먼저 표부터', 'now']]);
  assert.equal(await page.locator('.compose li[data-when="now"] .flag').textContent(), '⧗ 대기 중 · 답한 뒤');

  // Closed, the composer of a session with nothing waiting says when "now" would go, in few words.
  await page.evaluate((h) => { location.hash = h; }, `#/s/${sessions.working.id}`);
  await page.waitForFunction((title) => document.querySelector('.deck h1')?.textContent === title && document.querySelector('.compose-closed'), TITLE[1]);
  assert.equal(await page.locator('.compose-closed .muted').textContent(), ` — ${t('compose.short', { short: t('dl.s.batch') })}`);
  assert.deepEqual(seen.problems, []);
});
