// End-to-end: the assisting session's card on the page, with a fake `claude` (test/fixtures/fake-claude.mjs, through
// CENTAUR_CLAUDE): the real one is never run. Off, the card says how to turn it on. On, `b` puts the keyboard in it; a
// preview shows exactly what would be sent and where it goes; only Send sends; the answer comes framed as an opinion
// with its cost, and "초안으로 옮기기" makes a pool draft that is sent nowhere. A run that ends while the stream is down
// is read back when it returns. No part of the card is ever inside or over the approval dock. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { killAll } from '../../src/assist/run.js';
import { CREDENTIAL_VARS } from '../../src/core/pilot/env.js';
import { ko as NOTES } from '../../web/js/strings/notes.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passOn } from './browser.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
process.env.CENTAUR_CLAUDE = path.join(HERE, '..', 'fixtures', process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.mjs');
process.env.FAKE_CLAUDE_MODE = 'ok';

const MIN = 60_000;
const ID = (n) => `a55e000${n}-de00-4000-8000-00000000000${n}`;

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { killAll(); await browser?.close(); });

const session = (n) => new FakeSession({ id: ID(n), cwd: `/work/assist-${n}`, start: Date.now() - 3 * MIN, branch: `a${n}` })
  .prompt('결제 모듈의 오류 처리를 정리해줘').tool('Bash', { command: 'npm test' }, { text: 'ok 3 passing' }).say('정리하고 있습니다.');

async function tower(t, sessions, { on = true } = {}) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  writeTree(root, sessions);
  if (on) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ assist: { enabled: true } }));
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  t.after(() => app.stop());
  // The configuration folder a run is started with, as the tower's shell would name it: this session's account's or not.
  const was = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(tmpDir('centaur-login-'), '.claude-work');
  t.after(() => { if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = was; });
  return app;
}

async function open(t, app, { width = 1440, height = 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.bay', seen);  // the sessions here rest: their strips are folded away
  return { page, context, seen };
}

/**
 * Whether a console error is the event stream a test cuts on purpose: /api/stream ended in the middle of its body
 * (closeAllConnections), before its answer, or by a route that aborts it, as page-watch names it. Any other error, on
 * /api/stream or anywhere else (ERR_NO_BUFFER_SPACE among them), is a problem.
 */
const streamCut = (problem) => /^Failed to load resource: net::(ERR_INCOMPLETE_CHUNKED_ENCODING|ERR_EMPTY_RESPONSE|ERR_FAILED) \(\/api\/stream\)$/.test(problem);

async function deck(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await page.waitForSelector('.deck h1');
}

const runs = async (app, id) => (await fetch(`${app.base}/api/sessions/${id}/assist`, { headers: { 'x-centaur-token': app.token } })).json();
const approval = (app, sessionId) => fetch(`${app.base}/hook/approval`, {
  method: 'POST', headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId, tool: 'Bash', command: 'git push --force origin main', segment: 'git push --force origin main', rule: 'force-push', why: 'e2e', timeoutSec: 300 }),
}).then((r) => r.json());

/** Whether two boxes share any area. */
const overlaps = (a, b) => !!(a && b) && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** No part of the card inside the dock, and no box of it over the dock's. */
async function apart(page) {
  assert.equal(await page.locator('.dock').count(), 1, 'the dock is on screen');
  assert.equal(await page.locator('.dock .assist-card, .dock [class*="assist"]').count(), 0, 'nothing of the card is inside the dock');
  const dock = await page.locator('.dock').boundingBox();
  const card = await page.locator('.assist-card').boundingBox();
  assert.ok(card, 'the card is on screen');
  assert.ok(!overlaps(card, dock), `the card (${JSON.stringify(card)}) is not over the dock (${JSON.stringify(dock)})`);
}

test('off, the card says how to turn the helper on and offers nothing to send', async (t) => {
  const s = session(1);
  const app = await tower(t, [s], { on: false });
  const { page, seen } = await open(t, app);
  await deck(page, s.id);
  await page.keyboard.press('b');
  await page.waitForSelector('.assist-card');
  assert.match(await page.locator('.assist-card').innerText(), /assist\.enabled/);
  assert.equal(await page.locator('.assist-card .assist-preview, .assist-card .assist-send').count(), 0);
  assert.deepEqual(seen.problems, []);
});

test('on: b, a preview of exactly what is sent, Send, a framed answer with its cost; a draft from it is sent nowhere; never on the dock', async (t) => {
  const s = session(2);
  const app = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  await deck(page, s.id);
  assert.equal((await approval(app, s.id)).watching, true, 'the page is watching, so the request waits at the dock');
  await page.waitForSelector('.dock');

  await page.keyboard.press('b');
  await page.waitForSelector('.assist-card .assist-preview');
  // b puts the keyboard in the card (once the rail with the card is drawn).
  await page.waitForFunction(() => !!document.activeElement?.closest('.assist-card'), null, { timeout: 3000 });
  await apart(page);
  assert.deepEqual(await runs(app, s.id), [], 'nothing has been sent');

  await page.fill('.assist-card .assist-ask', '지금 무엇을 확인해야 하나?');
  // Names the credential variables set in the tower's shell, and no value of one.
  const were = Object.fromEntries(CREDENTIAL_VARS.map((name) => [name, process.env[name]]));
  t.after(() => { for (const [name, value] of Object.entries(were)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  for (const name of CREDENTIAL_VARS) delete process.env[name];
  process.env.ANTHROPIC_API_KEY = 'the-value-of-it';
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9/the-address';
  await page.click('.assist-card .assist-preview');
  await page.waitForSelector('.assist-card .assist-preview-box');
  const box = await page.locator('.assist-card .assist-preview-box').innerText();
  const said = await page.locator('.assist-card .assist-preview-box p').allInnerTexts();
  const to = said.indexOf('보내는 곳: Claude Code가 쓰는 계정과 API(설정 폴더 .claude-work)');
  assert.ok(to >= 0, box);
  assert.equal(said[to + 1], '이 실행이 받는 환경 변수 ANTHROPIC_API_KEY이(가) 그 폴더의 로그인보다 먼저 쓰일 수 있음');
  assert.equal(said[to + 2], '이 실행이 받는 환경 변수 ANTHROPIC_BASE_URL이(가) 요청이 가는 주소나 요청의 헤더를 바꿀 수 있음');
  assert.ok(!/the-value-of-it|the-address/.test(await page.content()));
  assert.match(box, /가림 \d+/);
  assert.match(box, /sha [0-9a-f]{12}/);
  assert.match(box, /한도 \$/);
  await page.click('.assist-card .assist-bytes-toggle');
  const bytes = await page.locator('.assist-card pre.assist-bytes:not(.is-system)').innerText();
  assert.match(bytes, /지금 무엇을 확인해야 하나\?/, 'the bytes shown are the ones that go, the question included');
  assert.deepEqual(await runs(app, s.id), [], 'a preview sends nothing');

  await page.click('.assist-card .assist-send');
  await page.waitForSelector('.assist-card .assist-answer', { timeout: 20_000 });
  const answer = await page.locator('.assist-card .assist-answer').first().innerText();
  assert.match(answer, /조언 · 모델 의견 — 증거가 아닙니다/);
  assert.match(answer, /\$0\.0123/);
  assert.match(answer, /인용 \d+/);
  const [run] = await runs(app, s.id);
  assert.ok(run?.runId);
  // The frame of the run's end reached the page (the card shows the last one the stream carried).
  await page.waitForFunction((want) => {
    const el = document.querySelector('.assist-card');
    return el?.dataset.assistSession === want.id && el.dataset.assistRun === want.runId && el.dataset.assistState === 'done';
  }, { id: s.id, runId: run.runId });

  // A draft the tower did not answer for, within the page's 30 s (a moment here): the page says it may have gone in and
  // where to look, and it can be pressed again.
  await page.route('**/api/pool', () => {}, { times: 1 });
  await page.evaluate(() => { const real = AbortSignal.timeout; AbortSignal.timeout = (ms) => { if (ms !== 30_000) return real.call(AbortSignal, ms); AbortSignal.timeout = real; return real.call(AbortSignal, 400); }; });
  await page.click('.assist-card .assist-answer .assist-draft');
  await page.waitForFunction((want) => [...document.querySelectorAll('.assist-card .form-error')].some((el) => el.innerText === want), NOTES['nt.pool.unanswered']);
  assert.deepEqual(app.desk.pool(), []);
  await page.click('.assist-card .assist-answer .assist-draft');
  await page.waitForSelector('.assist-card .assist-drafted');
  assert.deepEqual(app.desk.pool().map((p) => p.origin), ['assistant']);
  assert.deepEqual(app.desk.listDirectives(s.id), [], 'the draft is sent to no session');
  await apart(page);

  // On a narrower window the rail is a drawer over the page: the card still keeps off the dock.
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.waitForFunction(() => document.querySelector('.app')?.classList.contains('w-m'));
  await page.keyboard.press('b');
  await page.waitForSelector('.assist-card');
  await apart(page);
  assert.deepEqual(seen.problems, []);
});

test('a run that ends while the stream is down is read back when the stream returns', async (t) => {
  const s = session(3);
  const app = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  await deck(page, s.id);
  await page.keyboard.press('b');
  await page.click('.assist-card .assist-preview');
  await page.waitForSelector('.assist-card .assist-send');
  // Send is clicked while the page is live; the request is held until the stream is down, and the stream stays
  // down until the run is over: neither its start nor its end reaches the page as a frame.
  await page.route('**/api/stream', (route) => route.abort());
  await page.route('**/api/sessions/*/assist', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    app.tower.server.closeAllConnections();
    await page.waitForFunction(() => document.querySelector('.live')?.classList.contains('is-off'));
    return route.continue();
  });
  await page.click('.assist-card .assist-send');
  await page.waitForSelector('.assist-card .assist-running');
  for (let i = 0; i < 200 && !(await runs(app, s.id)).length; i += 1) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await runs(app, s.id)).length, 1, 'the run ended and was kept');
  await page.unroute('**/api/stream');
  await page.waitForSelector('.assist-card .assist-answer', { timeout: 15_000 });
  assert.equal(await page.locator('.assist-card .assist-running').count(), 0, 'not left running');
  assert.deepEqual(seen.problems.filter((p) => !streamCut(p)), [], 'nothing went wrong but the stream the test cut');
});

test('the fleet briefing on the board: preview, Send, a framed answer', async (t) => {
  const app = await tower(t, [session(4), session(5)]);
  const { page, seen } = await open(t, app);
  await page.waitForSelector('.fleet-assist');
  await page.click('.fleet-assist .assist-open');
  await page.click('.fleet-assist .assist-preview');
  await page.waitForSelector('.fleet-assist .assist-preview-box');
  const box = await page.locator('.fleet-assist .assist-preview-box').innerText();
  assert.match(box, /함대 브리핑/);
  assert.ok(box.includes('보내는 곳: Claude Code가 쓰는 계정과 API(설정 폴더 .claude-work)'), box);
  await page.click('.fleet-assist .assist-send');
  await page.waitForSelector('.fleet-assist .assist-answer', { timeout: 20_000 });
  assert.match(await page.locator('.fleet-assist .assist-answer').first().innerText(), /조언 · 모델 의견 — 증거가 아닙니다/);
  assert.deepEqual(seen.problems, []);
});

/** The card is done with its run: nothing says it is running and Preview can be pressed again. */
const settled = (page) => page.waitForFunction(() => {
  const card = document.querySelector('.assist-card');
  return !!card?.querySelector('.assist-answer') && !card.querySelector('.assist-running') && card.querySelector('.assist-preview')?.disabled === false;
}, null, { timeout: 10_000 });

test('the card leaves "running" whichever reaches the page first: Send\'s answer or the end of the run', async (t) => {
  const s = session(6);
  const app = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  await deck(page, s.id);
  await page.keyboard.press('b');

  // The end first: Send's 202 is held until the stream has said the run ended and the card has read the answer.
  await page.click('.assist-card .assist-preview');
  await page.waitForSelector('.assist-card .assist-send');
  await page.route('**/api/sessions/*/assist', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await passOn(route);
    if (!response) return;
    await page.waitForFunction(() => document.querySelector('.assist-card')?.dataset.assistState === 'done' && !!document.querySelector('.assist-card .assist-answer'), null, { timeout: 20_000 });
    await page.waitForTimeout(200);
    return route.fulfill({ response });
  });
  await page.click('.assist-card .assist-send');
  await settled(page);
  await page.unroute('**/api/sessions/*/assist');
  assert.equal((await runs(app, s.id)).length, 1);

  // The answer first: the run hangs until it is stopped, which is only after the card has heard its 202.
  process.env.FAKE_CLAUDE_MODE = 'hang';
  t.after(() => { process.env.FAKE_CLAUDE_MODE = 'ok'; });
  await page.click('.assist-card .assist-preview');
  await page.waitForSelector('.assist-card .assist-send');
  const sent = page.waitForResponse((r) => r.url().endsWith('/assist') && r.request().method() === 'POST');
  await page.click('.assist-card .assist-send');
  assert.equal((await sent).status(), 202);
  await page.waitForSelector('.assist-card .assist-running');
  killAll();
  await page.waitForFunction(() => document.querySelector('.assist-card')?.dataset.assistState === 'failed');
  await settled(page);
  assert.equal((await runs(app, s.id)).length, 2);
  assert.deepEqual(seen.problems, []);
});

test('after a gap in the stream, the fleet briefing reads its answers again only if it had read them before', async (t) => {
  const app = await tower(t, [session(7), session(8)]);
  const { page, seen } = await open(t, app);
  let reads = 0;
  page.on('request', (r) => { if (r.method() === 'GET' && new URL(r.url()).pathname === '/api/assist/fleet') reads += 1; });
  await page.waitForSelector('.fleet-assist');
  await page.click('.fleet-assist .assist-open');
  await page.waitForSelector('.fleet-assist .assist-load');
  const gap = async () => {
    app.tower.server.closeAllConnections();
    await page.waitForFunction(() => document.querySelector('.live')?.classList.contains('is-off'));
    await page.waitForFunction(() => !document.querySelector('.live')?.classList.contains('is-off'), null, { timeout: 15_000 });
    await page.waitForTimeout(600);
  };
  await gap();
  assert.equal(reads, 0, 'never read, so nothing to read again');
  await page.click('.fleet-assist .assist-load');
  await page.waitForFunction(() => !document.querySelector('.fleet-assist .assist-load'));
  assert.equal(reads, 1);
  await gap();
  assert.equal(reads, 2, 'read before the gap: read again after it');
  assert.deepEqual(seen.problems.filter((p) => !streamCut(p)), [], 'nothing went wrong but the stream the test cut twice');
});

test('a reopened deck does not read the card\'s answers again for a run whose end it has already heard (B-L6)', async (t) => {
  const s = session(9);
  const app = await tower(t, [s]);
  const { page, seen } = await open(t, app);
  let reads = 0;
  page.on('request', (r) => { if (r.method() === 'GET' && new URL(r.url()).pathname === `/api/sessions/${s.id}/assist`) reads += 1; });
  await deck(page, s.id);
  await page.keyboard.press('b');
  await page.click('.assist-card .assist-preview');
  await page.waitForSelector('.assist-card .assist-send');
  await page.click('.assist-card .assist-send');
  await settled(page);
  await page.waitForFunction(() => document.querySelector('.assist-card')?.dataset.assistState === 'done');
  await page.waitForTimeout(300);
  const before = reads;
  assert.ok(before >= 1, 'the end of the run was read once');
  for (let i = 0; i < 2; i += 1) {
    await page.evaluate(() => { location.hash = '#/'; });
    await page.waitForFunction(() => !document.querySelector('.assist-card'));
    await deck(page, s.id);
    await page.waitForSelector('.assist-card');
    await page.waitForFunction(() => document.querySelector('.assist-card')?.dataset.assistState === 'done');
    await page.waitForTimeout(500);
  }
  assert.equal(reads, before, 'opening the deck again is not a reason to read');
  // Asked for, they are read, as they always were.
  await page.click('.assist-card .assist-load');
  for (let i = 0; i < 100 && reads === before; i += 1) await page.waitForTimeout(50);
  await page.waitForTimeout(300);
  assert.equal(reads, before + 1, '"지난 답 보기" reads the answers');
  assert.deepEqual(seen.problems, []);
});

/** Three alarm banners above the dock: a terminal ticket and a page ticket each used twice, and a run of wrong tickets. */
async function threeAlarms(app) {
  const mint = (kind) => fetch(`${app.base}/api/tickets`, { method: 'POST', headers: { 'x-centaur-token': app.token, 'content-type': 'application/json', origin: app.base }, body: JSON.stringify(kind === 'terminal' ? { kind, label: 'x' } : { kind }) }).then((r) => r.json());
  const claim = (ticket) => fetch(`${app.base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket, 'content-type': 'application/json' }, body: '{}' });
  for (const kind of ['terminal', 'page']) { const m = await mint(kind); await claim(m.ticket); await claim(m.ticket); }
  for (let i = 0; i < 25; i += 1) await claim(`nope${i}`);
}

test('below 1200px the rail drawer starts at the dock\'s bottom edge on screen, wherever the header and banners put it, and follows it', async (t) => {
  const s = session(9);
  const app = await tower(t, [s]);
  const context = await browser.newContext({ viewport: { width: 1180, height: 700 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(10_000);
  // Every rail card folded but the assisting session's: the drawer is its card.
  await context.addInitScript(() => { for (const n of ['pending', 'jobs', 'notes']) localStorage.setItem(`centaur.card.${n}`, '0'); localStorage.setItem('centaur.card.assist', '1'); });
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.bay', seen);
  await deck(page, s.id);
  assert.equal((await approval(app, s.id)).watching, true, 'the page is watching, so the request waits at the dock');
  await page.waitForSelector('.dock .approval');
  let moved = 0;                                        // how many scrolls moved the dock: the drawer was seen to follow it
  for (const banners of [0, 3]) {
    if (banners) {
      await threeAlarms(app);
      await page.waitForFunction((n) => document.querySelectorAll('.banner.is-alarm').length >= n, banners);
    }
    for (const width of [1180, 1024, 900, 700]) {
      await page.setViewportSize({ width, height: 700 });
      await page.waitForFunction((cls) => document.querySelector('.app')?.classList.contains(cls), width > 980 ? 'w-m' : 'w-s');
      if (!(await page.locator('.rail.is-drawer').count())) await page.keyboard.press('b');
      await page.waitForSelector('.rail.is-drawer .assist-card');
      const at = `${width}px, ${banners} banners`;
      const check = async (when) => {
        await page.waitForTimeout(100);                 // a frame for the drawer to follow
        const box = await page.evaluate(() => {
          const r = (sel) => { const el = document.querySelector(sel); if (!el) throw new Error(`no ${sel}`); const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
          return { dock: r('.dock'), drawer: r('.rail.is-drawer'), card: r('.assist-card'), top: r('.top') };
        });
        const edge = Math.max(0, box.dock.bottom);
        assert.ok(box.drawer.top >= edge - 0.5 && box.drawer.top <= edge + 2, `${at}, ${when}: the drawer starts at the dock's bottom edge (${edge}), not at ${box.drawer.top}`);
        assert.ok(box.card.top >= edge - 0.5, `${at}, ${when}: the assisting session's card (${box.card.top}) is below the dock (${edge})`);
        if (when === 'at rest') assert.ok(box.dock.top >= box.top.bottom - 0.5, `${at}: the dock is below the header`);
        return edge;
      };
      const rest = await check('at rest');
      // The page scrolls under the band: the window, if it scrolls, and the panes that hold the board and the deck.
      await page.evaluate(() => { window.scrollTo(0, 400); for (const el of document.querySelectorAll('.layout, .deck-pane, .rack-pane')) el.scrollTop = 400; });
      if (Math.abs((await check('scrolled')) - rest) > 1) moved += 1;
      await page.evaluate(() => { window.scrollTo(0, 0); for (const el of document.querySelectorAll('.layout, .deck-pane, .rack-pane')) el.scrollTop = 0; });
    }
  }
  assert.ok(moved >= 2, `the dock moved under a scroll at some widths, with and without banners (${moved})`);
  assert.equal(await page.locator('.dock .approval').count(), 1, 'the request waited at the dock all along');
  assert.deepEqual(seen.problems, []);
});

test('a long variable name breaks inside the preview: the card stays in the rail, docked at its narrowest and as a drawer on a phone\'s width', async (t) => {
  const s = session(8);
  const app = await tower(t, [s]);
  const were = Object.fromEntries(CREDENTIAL_VARS.map((name) => [name, process.env[name]]));
  t.after(() => { for (const [name, value] of Object.entries(were)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });
  for (const name of CREDENTIAL_VARS) delete process.env[name];
  const long = ['CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR', 'CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR'];
  for (const name of long) process.env[name] = 'x';
  for (const [width, drawer] of [[1200, false], [400, true]]) {
    const { page, seen } = await open(t, app, { width });
    await deck(page, s.id);
    await page.keyboard.press('b');
    await page.click('.assist-card .assist-preview');
    await page.waitForSelector('.assist-card .assist-preview-box');
    const at = await page.evaluate(() => {
      const rail = document.querySelector('.rail');
      return { drawer: rail.classList.contains('is-drawer'), room: rail.clientWidth, wide: rail.scrollWidth, said: document.querySelector('.assist-preview-box').innerText };
    });
    assert.equal(at.drawer, drawer, `${width}px`);
    for (const name of long) assert.ok(at.said.includes(name), `${width}px: ${name} is there whole`);
    assert.ok(at.wide <= at.room, `${width}px: the rail's content is ${at.wide}px wide in ${at.room}px`);
    assert.deepEqual(seen.problems, []);
  }
});
