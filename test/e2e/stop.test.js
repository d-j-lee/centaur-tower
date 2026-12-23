// End-to-end, stopping a turn from the page (D85): the deck's stop place at the end of its status line — the button, its
// confirm for five seconds that takes no press for its first moment (a double click is one press: D19), the request,
// what the stop has come to and its cancel —, the X key that opens that confirm (x still unfolds the markdown: C21), the
// button switched off where no stop can reach and absent where nothing runs, the strip's ■ on its call line, and the key
// sheet's rows (X, and ■ in how to read the screen). A real tower over fabricated sessions whose hook was seen. The
// stop's routes and the detail's and row's `stop` are taken in the shape design-truth §4.5 gives them, answered here by
// the page's routes (the server wave builds them): what the page sends is recorded, and the tower's answers carry the
// stop this fixture holds. And the page's side of the gate's policy (T6, D90): the connection sheet's lines on the gate,
// a hidden tab with notifications that tells the tower it watches, and an approval's notification that says how long it
// waits in the tower. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { t, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

const ID = (n) => `5e0e0000-de00-4000-8000-${String(n).padStart(12, '0')}`;
const START = () => Date.now() - 20_000;
const TITLE = { 1: '결제 모듈을 고쳐줘', 2: '대시보드를 만들어줘', 3: '정리해줘' };

/** A turn that runs, a question answered in the terminal, a session closed: each hooked. */
const fleet = () => ({
  working: new FakeSession({ id: ID(1), cwd: '/work/run', start: START(), branch: 'run' }).prompt(TITLE[1]).say('오류 처리를 살펴봅니다.').live('busy', { pid: process.pid }),
  asking: new FakeSession({ id: ID(2), cwd: '/work/ask', start: START(), branch: 'ask' }).prompt(TITLE[2]).pending('AskUserQuestion', { questions: [{ question: '차트 라이브러리는?' }] }).live('waiting', { pid: process.pid }),
  closed: new FakeSession({ id: ID(3), cwd: '/work/closed', start: START(), branch: 'closed' }).prompt(TITLE[3]).end('정리했습니다.'),
});

async function tower(ctx, sessions, { config = null } = {}) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  if (config) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  writeTree(root, Object.values(sessions));
  const state = new State(home, () => Date.now());
  for (const s of Object.values(sessions)) state.appendEvent(s.id, { event: 'SessionStart', source: 'startup' });
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  ctx.after(() => app.stop());
  return app;
}

/**
 * A page whose stop routes are this fixture's: a POST asks for a stop (201 with it; 200 with the one that stands), a
 * DELETE takes an armed one back; the lite detail carries the stop held for its session, and the overview's row its
 * state (armed, applied or null). `sent` records what the page asked, in order.
 */
async function open(ctx, app, lang = 'ko') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: lang === 'en' ? 'en-US' : 'ko-KR' });
  ctx.after(() => context.close());
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  const seen = watchPage(page);
  const held = new Map();
  const sent = [];
  await page.route(/\/api\/sessions\/[^/]+\/stop(\/[^/?]+)?$/, async (route) => {
    const req = route.request();
    const [, id, sid] = /\/api\/sessions\/([^/]+)\/stop(?:\/([^/?]+))?$/.exec(new URL(req.url()).pathname);
    sent.push(`${req.method()} ${decodeURIComponent(id)}${sid ? ` ${decodeURIComponent(sid)}` : ''}`);
    const was = held.get(decodeURIComponent(id));
    if (req.method() === 'POST') {
      if (was && (was.status === 'armed' || was.status === 'applied')) { await route.fulfill({ status: 200, json: { stop: was } }); return; }
      const stop = { id: `st-${sent.length}`, sessionId: decodeURIComponent(id), by: 'page', requestedAt: Date.now(), status: 'armed', appliedAt: null, appliedVia: null, agentHits: 0, endedAt: null, endedBy: null, unreached: false };
      held.set(stop.sessionId, stop);
      await route.fulfill({ status: 201, json: { stop } });
      return;
    }
    if (!was || was.status !== 'armed') { await route.fulfill({ status: 409, json: { error: 'the stop has already gone to the session', code: 'already_applied' } }); return; }
    held.set(was.sessionId, { ...was, status: 'cancelled', endedAt: Date.now() });
    await route.fulfill({ status: 200, json: { ok: true } });
  });
  await page.route((u) => /^\/api\/sessions\/[^/]+\/lite$/.test(u.pathname), async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const d = await bodyOf(res, route);
    if (!d) return;
    await route.fulfill({ response: res, json: held.has(d.id) ? { ...d, stop: held.get(d.id) } : d });
  });
  await page.route((u) => u.pathname === '/api/overview', async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const o = await bodyOf(res, route);
    if (!o) return;
    const state = (id) => { const s = held.get(id); return s && (s.status === 'armed' || s.status === 'applied') ? s.status : null; };
    await route.fulfill({ response: res, json: { ...o, sessions: (o.sessions ?? []).map((r) => (held.has(r.id) ? { ...r, stop: state(r.id) } : r)) } });
  });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, seen, held, sent };
}

/** Opens a session's deck. */
async function deckOf(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await page.waitForFunction((title) => document.querySelector('.deck h1')?.textContent === title, TITLE[Number(id.slice(-2))]);
}
/** Waits for the stop's confirm to take a press: its first moment, it takes none (STOP_SETTLE_MS, aria-disabled). */
const settled = (page) => page.locator('.deck-stop-confirm:not([aria-disabled="true"])').waitFor();
/** The deck's stop place as it stands: its buttons (text, title, on or off, focused) and its words. */
const place = (page) => page.evaluate(() => {
  const p = document.querySelector('.deck .statusline .deck-stop-place');
  if (!p) return null;
  return {
    buttons: [...p.querySelectorAll('button')].map((b) => ({ cls: [...b.classList].find((c) => c.startsWith('deck-')), text: b.textContent, title: b.getAttribute('title'), off: b.disabled, focused: document.activeElement === b })),
    state: p.querySelector('.deck-stop-state')?.textContent ?? null,
    alarm: p.querySelector('.deck-stop-state')?.classList.contains('is-alarm') ?? false,
    last: p.parentElement.lastElementChild === p,
  };
});

test('the deck stops a running turn: one press opens the confirm, the second asks the tower, the place says the stop stands and takes it back (D85)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const row = app.index.overview().sessions.find((r) => r.id === sessions.working.id);
  assert.deepEqual([row.status.state, row.hooked], ['working', true], 'the fixture runs a turn with its hook seen');
  const { page, seen, sent } = await open(ctx, app);
  await deckOf(page, ID(1));
  const first = await place(page);
  assert.deepEqual(first.buttons, [{ cls: 'deck-stop', text: t('stop.btn'), title: t('stop.where.working'), off: false, focused: false }]);
  assert.equal(first.last, true, 'the stop place ends the deck\'s status line');
  await page.click('.deck-stop');
  await page.waitForFunction(() => document.activeElement?.classList.contains('deck-stop-confirm'));
  const asking = await place(page);
  assert.deepEqual(asking.buttons.map((b) => [b.cls, b.text]), [['deck-stop-confirm', t('stop.confirm')], ['deck-stop-back', t('act.cancel')]]);
  assert.equal(asking.buttons[0].focused, true, 'the confirm has the focus: Enter is the second press');
  assert.deepEqual(sent, [], 'one press asks nothing');
  await settled(page);
  await page.click('.deck-stop-confirm');
  await page.waitForFunction((want) => document.querySelector('.deck .deck-stop-state')?.textContent === want, t('stop.armed'));
  assert.deepEqual(sent, [`POST ${ID(1)}`]);
  const armed = await place(page);
  assert.deepEqual(armed.buttons.map((b) => [b.cls, b.text]), [['deck-unstop', t('act.cancel')]], 'while a stop stands: its cancel, no second stop');
  // The strip says it too: ■ on its call line, before the name — news while the stop may reach the session (the hold
  // flag), the alarm only while the index says it does not (web/js/rack.js stopFlag).
  await page.waitForSelector(`.rack-pane a.strip[data-session="${ID(1)}"] .strip-call .flag.is-hold.is-stop`);
  const geo = await page.evaluate((id) => {
    const strip = document.querySelector(`.rack-pane a.strip[data-session="${id}"]`);
    const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
    const flag = strip.querySelector('.strip-call .is-stop');
    const name = strip.querySelector('.strip-call > b');
    return { flag: box(flag), call: box(strip.querySelector('.strip-call')), name: box(name), now: box(strip.querySelector('.strip-nowline') ?? strip.querySelector('.strip-now')),
      title: flag.getAttribute('title'), lead: name.firstElementChild === flag };
  }, ID(1));
  assert.equal(geo.title, t('stop.flag'));
  assert.equal(geo.lead, true, 'the flag leads the name');
  const mid = (b) => (b.top + b.bottom) / 2;
  assert.ok(mid(geo.flag) >= geo.call.top && mid(geo.flag) <= geo.call.bottom, `the flag stands on the call line: ${JSON.stringify(geo)}`);
  assert.ok(mid(geo.flag) < geo.now.top, `above the now-line: ${JSON.stringify(geo)}`);
  // Taken back: the cancel asks the tower to drop it, and the button comes back.
  await page.click('.deck-unstop');
  await page.waitForSelector('.deck .deck-stop');
  assert.deepEqual(sent, [`POST ${ID(1)}`, `DELETE ${ID(1)} st-1`]);
  assert.equal(await page.locator(`.rack-pane a.strip[data-session="${ID(1)}"] .is-stop`).count(), 0, 'the strip\'s ■ goes with it');
  assert.deepEqual(seen.problems, []);
});

/**
 * Waits for the stop button to come back after its confirm closed by itself; if it does not, says what the page showed:
 * how long it waited, the connection's word (the place is not drawn offline, nor while a request goes unanswered), the
 * offline banner, the stop place and the focus. A Windows run timed out here once (0c03cd0) and left nothing to read.
 */
async function buttonBack(page, seen, timeout) {
  const from = Date.now();
  try {
    await page.waitForSelector('.deck .deck-stop', { timeout });
  } catch (err) {
    const state = await page.evaluate(() => ({
      live: document.querySelector('.live')?.textContent ?? null,
      banner: document.querySelector('.banner.is-offline')?.textContent ?? null,
      place: document.querySelector('.deck .deck-stop-place')?.outerHTML?.slice(0, 600) ?? null,
      status: document.querySelector('.deck .statusline')?.textContent?.slice(0, 200) ?? null,
      focus: document.activeElement?.className ?? null,
    })).catch((e) => ({ unreadable: e.message }));
    err.message += `\n  waited: ${Date.now() - from} ms\n  page: ${JSON.stringify(state)}\n  problems: ${JSON.stringify(seen.problems)}\n  requests: ${JSON.stringify(seen.requests)}`;
    throw err;
  }
}

test('X opens the stop\'s confirm from the keyboard and Enter is the second press; x still unfolds; the confirm closes by itself after five seconds (D85, C21)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const { page, seen, sent } = await open(ctx, app);
  await deckOf(page, ID(1));
  await page.keyboard.press('x');
  assert.equal(await page.locator('.deck-stop-confirm').count(), 0, 'x unfolds the markdown, as it did');
  await page.keyboard.press('Shift+X');
  await page.waitForFunction(() => document.activeElement?.classList.contains('deck-stop-confirm'));
  // Left alone, the confirm gives the button back.
  await buttonBack(page, seen, 8000);
  assert.deepEqual(sent, [], 'nothing was asked');
  await page.keyboard.press('Shift+X');
  await page.waitForFunction(() => document.activeElement?.classList.contains('deck-stop-confirm'));
  await settled(page);
  await page.keyboard.press('Enter');
  await page.waitForFunction((want) => document.querySelector('.deck .deck-stop-state')?.textContent === want, t('stop.armed'));
  assert.deepEqual(sent, [`POST ${ID(1)}`]);
  // The key sheet lists X beside x, and how to read the screen says what the strip's ■ is.
  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  await page.waitForSelector('.key-sheet');
  const rows = await page.evaluate(() => [...document.querySelectorAll('.key-sheet .key-guide dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent ?? '']));
  assert.ok(rows.some(([k, said]) => k === 'X' && said === t('pg.key.stop')), JSON.stringify(rows));
  assert.ok(rows.some(([k, said]) => k === 'x' && said === t('pg.key.unfold')), JSON.stringify(rows));
  const marks = await page.evaluate(() => [...document.querySelectorAll('.key-sheet .read-guide dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent ?? '']));
  assert.ok(marks.some(([k, said]) => k === '■' && said === t('stop.flag')), JSON.stringify(marks));
  assert.deepEqual(seen.problems, []);
});

test('a double click on the stop button is one press: its confirm takes no press for its first moment, then the next asks the tower (D85, D19)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const { page, seen, sent } = await open(ctx, app);
  await deckOf(page, ID(1));
  const b = await page.locator('.deck .deck-stop').boundingBox();
  await page.mouse.dblclick(b.x + 8, b.y + b.height / 2);
  await page.waitForTimeout(1000);
  assert.deepEqual(sent, [], 'the second click of the double click landed on the confirm as it opened, and asked nothing');
  assert.equal(await page.locator('.deck .deck-stop-state').count(), 0, 'no stop stands');
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('deck-stop-confirm') === true), true, 'the confirm is open, with the focus');
  await settled(page);
  await page.click('.deck-stop-confirm');
  await page.waitForFunction((want) => document.querySelector('.deck .deck-stop-state')?.textContent === want, t('stop.armed'));
  assert.deepEqual(sent, [`POST ${ID(1)}`], 'a press once it settled is the second press');
  assert.deepEqual(seen.problems, []);
});

test('where no stop can reach, the button is off and its title says why; where nothing runs, there is none (D85)', { timeout: 120_000 }, async (ctx) => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const sessions = fleet();
    const app = await tower(ctx, sessions);
    const { page, seen } = await open(ctx, app, lang);
    await deckOf(page, ID(2));
    assert.deepEqual((await place(page)).buttons, [{ cls: 'deck-stop', text: t('stop.btn'), title: t('stop.where.answer'), off: true, focused: false }], `${lang}: a question answered in the terminal`);
    await page.keyboard.press('Shift+X');
    assert.equal(await page.locator('.deck-stop-confirm').count(), 0, `${lang}: X opens nothing there`);
    await deckOf(page, ID(3));
    assert.equal(await place(page), null, `${lang}: a closed session runs no turn`);
    assert.deepEqual(seen.problems, []);
  }
  setLang('ko');
});

/** Stand-ins put in place before the page loads: notifications granted and on, a Notification that records what it was asked, a visibility the test sets. */
const STANDINS = () => {
  window.__shown = [];
  let hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  window.__hide = (on) => { hidden = on; document.dispatchEvent(new Event('visibilitychange')); };
  class FakeNotification {
    constructor(title, options = {}) { window.__shown.push({ title, body: options.body ?? '' }); this.onclick = null; }
    close() {}
    static requestPermission() { return Promise.resolve('granted'); }
  }
  FakeNotification.permission = 'granted';
  window.Notification = FakeNotification;
  try { localStorage.setItem('centaur.notify', '1'); } catch { /* no storage here */ }
};

test('the gate\'s policy on the page (T6, D90): the connection sheet says what the gate sees and how long a request waits; a hidden tab with notifications tells the tower it watches; an approval\'s notification says to decide in the tower within that time', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const s = new FakeSession({ id: ID(4), cwd: '/work/gate-4', start: START(), branch: 'g4' }).prompt('배포 스크립트를 고쳐줘').say('스크립트를 고칩니다.');
  const app = await tower(ctx, { s }, { config: { gate: { enabled: true, waitForNotified: true, timeoutSec: 90 } } });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  ctx.after(() => context.close());
  context.setDefaultTimeout(10_000);
  await context.addInitScript(STANDINS);
  const page = await context.newPage();
  const seen = watchPage(page);
  const presence = [];
  await page.route((u) => u.pathname === '/api/presence', async (route) => { presence.push(route.request().postData() ?? ''); await route.continue(); });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);

  // The connection sheet: how long a request waits for a hidden tab with notifications, and which tools the gate sees.
  await page.click('.top-clients');
  await page.waitForFunction((want) => [...document.querySelectorAll('.clients .cl-away p')].some((p) => p.textContent === want), t('cl.away.scope'));
  const lines = await page.evaluate(() => [...document.querySelectorAll('.clients .cl-away p')].map((p) => p.textContent));
  assert.ok(lines.includes(t('cl.away.notified', { s: 90 })), JSON.stringify(lines));
  assert.ok(lines.includes(t('cl.away.scope')), JSON.stringify(lines));
  await page.keyboard.press('Escape');

  // Hidden, with notifications on, under that policy: the tab tells the tower it watches, and says it is hidden.
  await page.evaluate(() => window.__hide(true));
  const hiddenBeat = JSON.stringify({ hidden: true, notify: true });
  // At once on the change, or at the next beat (10 s) if the health had not come yet.
  for (let i = 0; i < 150 && !presence.includes(hiddenBeat); i += 1) await page.waitForTimeout(100);
  assert.ok(presence.includes(hiddenBeat), `a hidden tab's beat: ${JSON.stringify(presence)}`);

  // A request waits for the human: the notification says to decide in the tower within the gate's time.
  const filed = await fetch(`${app.base}/hook/approval`, {
    method: 'POST', headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: s.id, tool: 'Bash', command: 'git push --force origin release', segment: 'git push --force origin release', rule: 'force-push', why: 'e2e', timeoutSec: 90 }),
  }).then((r) => r.json());
  assert.equal(filed.watching, true, 'the hidden tab\'s beat counts as watching');
  await page.waitForFunction(() => window.__shown.length === 1, null, { timeout: 15_000 });
  const [shown] = await page.evaluate(() => window.__shown);
  const [head, tail] = t('nf.approval', { who: '\u0000', s: 90 }).split('\u0000');
  assert.ok(shown.body.startsWith(head) && shown.body.endsWith(tail) && shown.body.length > head.length + tail.length, JSON.stringify(shown));
  assert.ok(!shown.body.includes('git push'), 'no command text goes into a notification');
  assert.deepEqual(seen.problems, []);
});

test('with the gate off, the connection sheet has no line on what it sees or how long a request waits (D80)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions, { config: { gate: { enabled: false, waitForNotified: true } } });
  const { page, seen } = await open(ctx, app);
  await page.click('.top-clients');
  await page.waitForFunction((want) => [...document.querySelectorAll('.clients .cl-away p')].some((p) => p.textContent === want), t('cl.away.off'));
  const lines = await page.evaluate(() => [...document.querySelectorAll('.clients .cl-away p')].map((p) => p.textContent));
  assert.ok(!lines.includes(t('cl.away.scope')), JSON.stringify(lines));
  assert.ok(!lines.some((l) => l === t('cl.away.notified', { s: 120 })), JSON.stringify(lines));
  assert.deepEqual(seen.problems, []);
});
