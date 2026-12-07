// End-to-end, the human's moments that add no height to the first screen (D80). Coming back: what happened across the
// fleet since the human last looked takes the briefing's subtitle's place — the queue under it stays where it was —
// and drops whole groups from the right where the line has no room. Called: a session that waits for the human says in
// its composer where it is answered, by where it runs, in the place of the delivery hint. Leaving: the briefing says a
// line only when it changes what the human does (a headless session whose approvals a gate with nobody watching turns
// into denials; notifications off while a session waits, with the button that turns them on), the connection sheet always
// says what happens while nobody watches, and the composer says when a turn-end directive is past the chain. First time:
// the locked page says how to get a new link, and the key sheet says how to read the screen. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { t, setLang } from '../../web/js/i18n.js';
import { sinceWords } from '../../web/js/words.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

const ID = (n) => `d4000000-de00-4000-8000-${String(n).padStart(12, '0')}`;
const LOCALE = { ko: 'ko-KR', en: 'en-US' };

/** A session asking the human a question right now (observed: the question is in its transcript, moments ago). */
const asking = (n, o = {}) => new FakeSession({ id: ID(n), cwd: `/work/ask-${n}`, start: Date.now() - 20_000, branch: `a${n}`, ...o })
  .prompt('대시보드를 만들어줘').pending('AskUserQuestion', { questions: [{ question: '차트 라이브러리는?' }] });
/** A session at work by its tail (well inside the 120 s a tail counts as recent). */
const working = (n, o = {}) => new FakeSession({ id: ID(n), cwd: `/work/run-${n}`, start: Date.now() - 20_000, branch: `w${n}`, ...o })
  .prompt('결제 모듈을 고쳐줘').say('오류 처리를 살펴봅니다.');
/** A finished turn with something of every kind the fleet's since counts after its prompt: a change, a push, a PR, a compaction, a woken turn. */
const busy = (n) => new FakeSession({ id: ID(n), cwd: `/work/busy-${n}`, start: Date.now() - 5 * 60_000, branch: `b${n}` })
  .prompt('고쳐줘').tool('Edit', { file_path: `/work/busy-${n}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' })
  .tool('Bash', { command: 'git push origin feat' }, { text: 'done' }).prLink(10 + n).compact().wake('task', { taskId: `w${n}` }).say('계속합니다.').end('끝');

/** A tower over these sessions; `seen`: the human looked at every one of them just now (nothing happened since). */
async function tower(ctx, sessions, { seen = false, policy = null } = {}) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  writeTree(root, sessions);
  if (seen) { const state = new State(home, () => Date.now()); for (const s of sessions) state.markSeen(s.id, Date.now()); }
  if (policy) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(policy));
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  ctx.after(() => app.stop());
  return app;
}

/**
 * Stand-ins put in place before the page loads: a Notification the test sets (`permission`), and notifications `on` in this
 * browser or not. window.__asked counts the permission requests.
 */
const NOTIFY = ({ permission, on }) => {
  window.__asked = 0;
  class FakeNotification {
    constructor() { this.onclick = null; }
    close() {}
    static requestPermission() { window.__asked += 1; FakeNotification.permission = 'granted'; return Promise.resolve('granted'); }
  }
  FakeNotification.permission = permission;
  window.Notification = FakeNotification;
  try { localStorage.setItem('centaur.notify', on ? '1' : '0'); } catch { /* no storage */ }
};

async function open(ctx, app, { lang = 'ko', width = 1440, height = 900, notify = { permission: 'granted', on: true } } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale: LOCALE[lang] });
  ctx.after(() => context.close());
  context.setDefaultTimeout(10_000);
  await context.addInitScript(NOTIFY, notify);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  await page.waitForSelector('.brief h1');
  return { page, seen };
}

/** Two frames: whatever the page was about to draw has been drawn. */
const drawn = (page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));

/** Where the briefing's subtitle and queue stand, and what the subtitle's place says. */
const briefing = (page) => page.evaluate(() => {
  const box = (el) => (el ? el.getBoundingClientRect() : null);
  const sub = document.querySelector('.brief .brief-sub');
  return {
    since: !!document.querySelector('.brief .brief-since'), text: sub?.textContent ?? '', title: sub?.getAttribute('title') ?? '',
    subTop: box(sub)?.top ?? null, subHeight: box(sub)?.height ?? null, queueTop: box(document.querySelector('.brief .queue'))?.top ?? null,
  };
});

/**
 * The groups of the since line as the eye finds them: each whole on the line (inside it, left to right) or out of sight
 * below it — and which. A group partly on the line is a defect.
 */
const sinceGroups = (page) => page.evaluate(() => {
  const line = document.querySelector('.brief .brief-since');
  const at = line.getBoundingClientRect();
  return [...line.children].map((el) => {
    const b = el.getBoundingClientRect();
    const shown = b.top >= at.top - 0.5 && b.bottom <= at.bottom + 0.5 && b.right <= at.right + 0.5 && b.left >= at.left - 0.5;
    const hidden = b.top >= at.bottom - 0.5;
    return { text: el.textContent, shown, hidden, cut: el.scrollWidth > el.clientWidth + 1 };
  });
});

for (const [lang, width] of [['ko', 1440], ['en', 1200]]) test(`coming back: the fleet's since takes the subtitle's place in words.js's words, and the queue under it does not move (${lang}, ${width})`, { timeout: 90_000 }, async (ctx) => {
  setLang(lang);
  ctx.after(() => setLang('ko'));
  const sessions = () => [asking(1), busy(2), busy(3), busy(4)];
  const back = await tower(ctx, sessions());
  const looked = await tower(ctx, sessions(), { seen: true });
  const a = await open(ctx, back, { lang, width });
  const b = await open(ctx, looked, { lang, width });
  await drawn(a.page);
  await drawn(b.page);
  const came = await briefing(a.page);
  const was = await briefing(b.page);
  const words = sinceWords(back.index.overview().fleetSince).map((p) => p[1]).join('');
  assert.equal(came.since, true, 'something happened since the human looked: the line says it');
  assert.equal(came.text.replace(/\s+/g, ' ').trim(), `${t('since.h')} ${words}`.replace(/\s+/g, ' '), 'the head, then sinceWords\' words whole');
  assert.equal(came.title, `${t('since.h')}: ${words}`);
  assert.equal(was.since, false, 'nothing happened since: the subtitle');
  assert.equal(was.text, t('brief.sub'));
  assert.ok(came.queueTop !== null && was.queueTop !== null, 'both briefings list what waits');
  assert.ok(Math.abs(came.queueTop - was.queueTop) <= 0.5, `the queue starts at ${came.queueTop} with the since line, at ${was.queueTop} with the subtitle`);
  assert.ok(Math.abs(came.subHeight - was.subHeight) <= 0.5, `the line is as tall as the subtitle: ${came.subHeight} and ${was.subHeight}`);
  const groups = await sinceGroups(a.page);
  assert.ok(groups.every((g) => g.shown || g.hidden), JSON.stringify(groups));
  assert.deepEqual([...a.seen.problems, ...b.seen.problems], []);
});

test('coming back to a narrow window: the since line drops whole groups from the right and stays one line', { timeout: 60_000 }, async (ctx) => {
  setLang('en');
  ctx.after(() => setLang('ko'));
  const app = await tower(ctx, [asking(1), busy(2), busy(3), busy(4)]);
  const { page, seen } = await open(ctx, app, { lang: 'en', width: 640, height: 900 });
  await drawn(page);
  const groups = await sinceGroups(page);
  const line = await briefing(page);
  assert.ok(line.since);
  assert.ok(groups.every((g) => g.shown || g.hidden), `every group whole on the line or out of sight: ${JSON.stringify(groups)}`);
  const shown = groups.filter((g) => g.shown).length;
  assert.ok(shown >= 1 && groups[0].shown, 'the head and the first group are on the line');
  assert.ok(groups.slice(shown).every((g) => g.hidden), 'what is dropped is dropped from the right');
  assert.ok(shown < groups.length, `at 640 px some group is dropped (${groups.map((g) => g.text).join(' | ')})`);
  assert.ok(line.subHeight <= 22, `one line: ${line.subHeight}px`);
  assert.ok(line.title.includes(groups.at(-1).text.replace(/^ · /, '')), 'the title says what was dropped');
  assert.deepEqual(seen.problems, []);
});

/** Opens a session's deck and its composer; resolves with what the composer says above its field. */
async function composer(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector(`.strip.is-selected[data-session="${sid}"]`) && document.querySelector('.deck h1'), id);
  if (await page.locator('.compose-closed').count()) await page.click('.compose-closed');
  await page.waitForSelector('.compose textarea');
  return page.evaluate(() => [...document.querySelectorAll('.compose > p')].map((p) => p.textContent));
}

for (const lang of ['ko', 'en']) test(`called: a waiting session's composer says where it is answered, in the delivery hint's place (${lang})`, { timeout: 90_000 }, async (ctx) => {
  setLang(lang);
  ctx.after(() => setLang('ko'));
  const sessions = [
    asking(1),                                                      // a terminal session
    asking(2, { entrypoint: 'remote' }),                            // a cloud session, answered in the Claude app
    new FakeSession({ id: ID(3), cwd: '/work/ask-3', start: Date.now() - 20_000, branch: 'a3' }).headless()
      .prompt('보고서를 써줘').pending('AskUserQuestion', { questions: [{ question: '어느 형식?' }] }),
    // Waiting by its tail only: a call left open for ten minutes, nothing since (inferred).
    new FakeSession({ id: ID(4), cwd: '/work/ask-4', start: Date.now() - 10 * 60_000, branch: 'a4' }).prompt('빌드해줘').pending('Bash', { command: 'npm run build' }),
    asking(5, { entrypoint: 'sdk-ts' }),                            // an app built on the SDK: where it was opened
    working(6),
  ];
  const app = await tower(ctx, sessions);
  const { page, seen } = await open(ctx, app, { lang });
  const rows = new Map(app.index.overview().sessions.map((r) => [r.id, r]));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => `${rows.get(ID(n)).status.state} ${rows.get(ID(n)).status.basis}`),
    ['needs_you observed', 'needs_you observed', 'needs_you observed', 'needs_you inferred', 'needs_you observed', 'working inferred']);
  assert.equal(rows.get(ID(3)).headless, true);
  const want = [[1, 'compose.waiting.cli'], [2, 'compose.waiting.remote'], [3, 'compose.waiting.headless'], [4, 'compose.waiting.cli.if'], [5, 'compose.waiting.other']];
  const work = await composer(page, ID(6));
  assert.equal(work[0], t('compose.p'), 'a working session: when the directive goes');
  for (const [n, key] of want) {
    const said = await composer(page, ID(n));
    assert.equal(said[0], t(key), `session ${n}: ${key}`);
    assert.ok(!said.includes(t('compose.p')), `session ${n}: the hint is replaced, not added to`);
    assert.equal(said.length, work.length, `session ${n}: no line more than a working session's composer has`);
  }
  // The tower's own approval: decided in the band above.
  await fetch(`${app.base}/api/presence`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: '{}' });
  const asked = await fetch(`${app.base}/hook/approval`, {
    method: 'POST', headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: ID(6), tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', why: 'e2e', timeoutSec: 300 }),
  }).then((r) => r.json());
  assert.equal(asked.watching, true);
  await composer(page, ID(6));
  await page.waitForFunction((want) => document.querySelector('.compose > p')?.textContent === want, t('compose.waiting.approval'), { timeout: 20_000 });
  assert.deepEqual(seen.problems, []);
});
