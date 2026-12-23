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
import { sinceWords, WAKE_GLYPH } from '../../web/js/words.js';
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

test('leaving: the briefing says a line only when it changes what the human does; the connection sheet always says what happens while nobody watches', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  ctx.after(() => setLang('ko'));
  // Each line: its own words (without its buttons'), its buttons' words and its height.
  const away = (page) => page.evaluate(() => [...document.querySelectorAll('.brief .brief-away')].map((el) => ({
    text: [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim(),
    buttons: [...el.querySelectorAll('button')].map((b) => b.textContent), height: el.getBoundingClientRect().height,
  })));
  const headless = () => new FakeSession({ id: ID(7), cwd: '/work/batch', start: Date.now() - 20_000, branch: 'h7' }).headless().prompt('밤새 돌려줘').say('돌립니다.');

  // A headless session at work and the gate on (its default): with nobody watching, its approvals end up denied.
  const one = await tower(ctx, [headless()]);
  assert.equal(one.index.overview().sessions[0].headless, true);
  let { page, seen } = await open(ctx, one, { width: 1200 });
  await drawn(page);
  let lines = await away(page);
  assert.deepEqual(lines.map((l) => [l.text, l.buttons]), [[t('brief.away.headless'), []]], 'a fact about the policy: nothing to turn on or close');
  assert.ok(lines[0].height <= 24, `one line at 1200 px: ${lines[0].height}`);
  // The connection sheet says it always, and how far turn-end directives chain.
  await page.click('.top-clients');
  await page.waitForSelector('.clients .cl-away');
  const sheet = await page.locator('.clients .cl-away').innerText();
  assert.ok(sheet.includes(t('cl.away.ask')), sheet);
  assert.ok(sheet.includes(t('cl.away.chain', { n: 1 })), sheet);
  assert.deepEqual(seen.problems, []);

  // The gate steps aside when nobody watches ("pass"): the line would not be true, so it is not said.
  const passing = await tower(ctx, [headless()], { policy: { gate: { whenUnwatched: 'pass' } } });
  ({ page, seen } = await open(ctx, passing));
  await drawn(page);
  assert.deepEqual(await away(page), []);
  await page.click('.top-clients');
  await page.waitForSelector('.clients .cl-away');
  assert.ok((await page.locator('.clients .cl-away').innerText()).includes(t('cl.away.pass')));

  // A session waits for the human, notifications are off and the browser was never asked (a real browser's first state,
  // permission "default"): a line with the button that turns them on; the button asks the browser (the human's click),
  // and the line goes.
  const waiting = await tower(ctx, [asking(1), working(2)]);
  ({ page, seen } = await open(ctx, waiting, { width: 1200, notify: { permission: 'default', on: false } }));
  await drawn(page);
  lines = await away(page);
  assert.deepEqual(lines.map((l) => [l.text, l.buttons]), [[t('brief.away.notify'), [t('nf.on'), t('act.close')]]]);
  assert.ok(lines[0].height <= 24, `one line at 1200 px: ${lines[0].height}`);
  assert.equal(await page.evaluate(() => window.__asked), 0, 'nothing is asked until the human clicks');
  await page.click('.brief .brief-away .brief-away-on');
  await page.waitForFunction(() => window.__asked === 1);
  await page.waitForFunction(() => !document.querySelector('.brief .brief-away'));
  // The same first state, and the human closes the line: it goes, asks nothing, and stays closed in this browser.
  ({ page, seen } = await open(ctx, waiting, { width: 1200, notify: { permission: 'default', on: false } }));
  await drawn(page);
  assert.equal((await away(page)).length, 1);
  await page.click('.brief .brief-away .brief-away-close');
  await page.waitForFunction(() => !document.querySelector('.brief .brief-away'));
  assert.equal(await page.evaluate(() => window.__asked), 0, 'closing asks the browser nothing');
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  await page.waitForSelector('.brief h1');
  await drawn(page);
  assert.deepEqual(await away(page), [], 'closed in this browser: not drawn again after a reload');
  // Blocked for this address ("denied"): the button could not turn them on, so the briefing says nothing; the connection
  // sheet says why.
  ({ page, seen } = await open(ctx, waiting, { width: 1200, notify: { permission: 'denied', on: false } }));
  await drawn(page);
  assert.deepEqual(await away(page), []);
  await page.click('.top-clients');
  await page.waitForSelector('.clients .nf');
  assert.ok((await page.locator('.clients .nf').innerText()).includes(t('nf.denied')));
  // Allowed, and turned off in this browser: the human chose that here; nothing to say. On already: nothing to say.
  for (const notify of [{ permission: 'granted', on: false }, { permission: 'granted', on: true }]) {
    ({ page, seen } = await open(ctx, waiting, { notify }));
    await drawn(page);
    assert.deepEqual(await away(page), [], JSON.stringify(notify));
  }

  // Both at once: one line, the headless session's first.
  const both = await tower(ctx, [asking(1), headless()]);
  ({ page, seen } = await open(ctx, both, { notify: { permission: 'default', on: false } }));
  await drawn(page);
  assert.deepEqual((await away(page)).map((l) => l.text), [t('brief.away.headless')]);
  assert.deepEqual(seen.problems, []);
});

test('leaving: the composer says, as a turn-end directive is past the chain, that from that one on they go after the next prompt', { timeout: 90_000 }, async (ctx) => {
  setLang('ko');
  ctx.after(() => setLang('ko'));
  const api = (app, method, p, body) => fetch(`${app.base}${p}`, { method, headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  const note = (page) => page.evaluate(() => document.querySelector('.compose .compose-chain')?.textContent ?? null);
  const app = await tower(ctx, [working(1), working(2)]);
  const { page, seen } = await open(ctx, app);
  await composer(page, ID(1));
  assert.equal(await note(page), null, 'the first turn-end directive is inside the chain (1)');
  await api(app, 'POST', `/api/sessions/${ID(1)}/directives`, { text: '끝나면 테스트도 돌려줘', when: 'turnEnd' });
  await page.waitForFunction((want) => document.querySelector('.compose .compose-chain')?.textContent === want, t('compose.chain', { n: 2, chain: 1 }));
  // Turn-end directives off by policy: said so, and none of them goes after a prompt either.
  const off = await tower(ctx, [working(3)], { policy: { directives: { chain: 0 } } });
  const o = await open(ctx, off);
  await composer(o.page, ID(3));
  assert.equal(await note(o.page), t('compose.chain.off'));
  // Turn-end delivery off (directives.onStop false): the hook asks for nothing at a turn end, so none goes — not "from the
  // second on" — and the connection sheet does not say they chain.
  const stopOff = await tower(ctx, [working(4)], { policy: { directives: { onStop: false } } });
  const s = await open(ctx, stopOff);
  await composer(s.page, ID(4));
  assert.equal(await note(s.page), t('compose.chain.onStop'), 'nothing queued yet: the human learns it as they choose when it goes');
  await api(stopOff, 'POST', `/api/sessions/${ID(4)}/directives`, { text: '끝나면 테스트도 돌려줘', when: 'turnEnd' });
  await s.page.waitForSelector('.compose li[data-when="turnEnd"]');
  assert.equal(await note(s.page), t('compose.chain.onStop'), 'one queued: still none goes');
  await s.page.click('.top-clients');
  await s.page.waitForSelector('.clients .cl-away');
  const sheet = await s.page.locator('.clients .cl-away').innerText();
  assert.ok(sheet.includes(t('cl.away.onStop.off')), sheet);
  assert.ok(!sheet.includes(t('cl.away.chain', { n: 1 })), `no chain is said while none goes: ${sheet}`);
  assert.deepEqual([...seen.problems, ...o.seen.problems, ...s.seen.problems], []);
});

test('a board whose token stops working locks with words true for both causes: its token rotated (POST /api/rotate), and the tower restarted', { timeout: 60_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx, [asking(1), working(2)]);
  // rotated from elsewhere: nothing restarted, and the terminal printed no new link
  const rotated = await open(ctx, app, { width: 1200, height: 800 });
  const answer = await fetch(`${app.base}/api/rotate`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(answer.status, 200);
  await rotated.page.waitForSelector('.locked', { timeout: 15_000 });
  const afterRotate = await rotated.page.locator('.locked').innerText();
  assert.ok(afterRotate.includes(t('err.restarted')) && afterRotate.includes(t('err.locked.how')), afterRotate);
  assert.ok(!afterRotate.includes('관제탑이 다시 시작되어'), `not a restart said as what happened: ${afterRotate}`);
  // the tower restarted on the same address: the same words
  const first = await tower(ctx, [asking(3)]);
  const restarted = await open(ctx, first, { width: 1200, height: 800 });
  const { port } = new URL(first.base);
  await first.stop();
  const second = await runTower({ root: first.index.roots, home: tmpDir('centaur-home-'), port: Number(port), quiet: true });
  ctx.after(() => second.stop());
  await restarted.page.waitForSelector('.locked', { timeout: 15_000 });
  const afterRestart = await restarted.page.locator('.locked').innerText();
  assert.ok(afterRestart.includes(t('err.restarted')), afterRestart);
  const ignore = (p) => /status of 401/.test(p) || /ERR_CONNECTION_REFUSED|net::ERR/.test(p);
  assert.deepEqual([...rotated.seen.problems, ...restarted.seen.problems].filter((p) => !ignore(p)), []);
});

test('first time: the locked page says how to make a new link; the key sheet says how to read the screen', { timeout: 60_000 }, async (ctx) => {
  setLang('ko');
  ctx.after(() => setLang('ko'));
  const app = await tower(ctx, [asking(1), working(2)]);
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: 'ko-KR' });
  ctx.after(() => context.close());
  const locked = await context.newPage();
  await locked.goto(`${app.base}/`);
  await locked.waitForSelector('.locked');
  const NEW = '관제탑을 띄운 터미널에서 t를 치고 Enter, 화면에 나온 page link 숫자를 치고 Enter';
  const times = (text) => text.replace(/\s+/g, ' ').split(NEW).length - 1;
  const bare = await locked.locator('.locked').innerText();
  assert.ok(bare.includes(t('err.locked')) && bare.includes(t('err.locked.new')), bare);
  assert.equal(times(bare), 1, `the way to a new link, once: ${bare}`);

  const { page, seen } = await open(ctx, app, { width: 1200, height: 800 });
  // A link opened in one browser, then again in another: the refusal above says how to get a new one; the page does not
  // repeat it. (app.url is a fresh one-time link each time it is read.)
  const link = app.url;
  const firstContext = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: 'ko-KR' });
  ctx.after(() => firstContext.close());
  const first = await firstContext.newPage();
  await first.goto(link);
  await first.waitForSelector('.strip');
  const used = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: 'ko-KR' });
  ctx.after(() => used.close());
  const again = await used.newPage();
  await again.goto(link);
  await again.waitForSelector('.locked .banner.is-claim');
  const refused = await again.locator('.locked').innerText();
  assert.ok(refused.includes(t('auth.claim.used').slice(0, 12)) && refused.includes(t('err.locked')), refused);
  assert.equal(times(refused), 1, `the way to a new link, once under a refusal that says it: ${refused}`);
  await page.keyboard.press('?');
  await page.waitForSelector('.key-sheet .read-guide');
  const guide = (await page.locator('.key-sheet .read-guide').innerText()).replace(/\s+/g, ' ');
  for (const words of [t('pg.read.h'), '⚑', '●', '◆', '○', t('state.needs_you'), t('pg.read.zone.needs_you'), t('pg.read.zone.idle'),
    '△', '?', '✕', '✎', '!', t('ev.stale.mark'), t('ev.none.mark'), t('ev.unclear.mark'), t('ev.failing.mark'), t('pg.read.error'),
    t('wd.inferred'), t('basis.inferred.tip'), t('ev.verified'), t('pg.read.verified'), t('pg.read.term.p'),
    // what this page puts on the first screen beside the words: +n, the unread dot, the context's edge line, the wake glyphs
    '+', t('pg.read.since'), t('pg.read.unread'), t('pg.read.context'), t('pg.read.wake'), ...Object.values(WAKE_GLYPH),
    ...Object.keys(WAKE_GLYPH).map((k) => t(`turn.wake.${k}`)), t('pg.read.term.yellow')]) {
    assert.ok(guide.includes(words.replace(/\s+/g, ' ')), `the guide says «${words}»: ${guide}`);
  }
  assert.equal(await page.locator('.key-sheet .read-guide svg').count() >= 1, true, '⊘ is drawn as the rack draws it');
  // drawn as the rack draws them: the unread dot as the dot before a name, +n as the strip's flag, the edge line as a line
  const drawn = await page.locator('.key-sheet .read-guide').evaluate((g) => {
    const look = (el) => (el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height), bg: getComputedStyle(el).backgroundColor, round: getComputedStyle(el).borderRadius } : null);
    const yellow = [...g.querySelectorAll('.pieces .is-yellow')].map((el) => ({ text: el.textContent, bold: el.classList.contains('is-bold') }));
    return { dot: look(g.querySelector('.read-dot')), line: look(g.querySelector('.read-line')), since: g.querySelector('.flag.is-since')?.textContent ?? null, yellow };
  });
  assert.ok(drawn.dot && drawn.dot.w === 7 && drawn.dot.h === 7 && drawn.dot.round === '50%', `the unread dot: ${JSON.stringify(drawn)}`);
  assert.ok(drawn.line && drawn.line.h === 3 && drawn.line.w >= 30, `the context's edge line: ${JSON.stringify(drawn)}`);
  assert.match(drawn.since ?? '', /^\+\d+$/, 'the +n flag as the strip draws it');
  assert.ok(drawn.yellow.some((p) => p.text.includes(t('pg.read.term.yellow')) && !p.bold), `plain yellow, apart from the bold yellow of a session waiting: ${JSON.stringify(drawn.yellow)}`);
  assert.deepEqual(seen.problems, []);
});

test('an empty tower offers the demo either way: with no session yet, and where Claude Code has never run on this computer', async (ctx) => {
  const none = tmpDir('centaur-claude-');
  const quiet = tmpDir('centaur-claude-');
  fs.mkdirSync(path.join(quiet, 'projects'));
  for (const [root, heading] of [[none, 'empty.noroot.h'], [quiet, 'empty.h']]) {
    const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
    ctx.after(() => app.stop());
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      ctx.after(() => setLang('ko'));
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: LOCALE[lang] });
      ctx.after(() => context.close());
      const page = await context.newPage();
      await page.goto(app.url);
      await page.waitForSelector('.rack-pane .empty');
      const text = (await page.locator('.rack-pane .empty').innerText()).replace(/\s+/g, ' ');
      assert.ok(text.includes(t(heading)), `${lang} ${heading}: ${text}`);
      assert.ok(text.includes(t('empty.look').replace('{cmd}', `node bin/centaur.js demo --port ${app.port + 1}`)), `${lang}: how to look around first: ${text}`);
    }
  }
});
