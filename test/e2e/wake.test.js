// End-to-end, waking a resting session from the page (D93, D94): the composer says it can be woken and for how long, its
// main button wakes and sends, and the item it makes says waking, then woken (inferred — never "delivered" before the
// transcript shows its marker, CHARTER P4), then delivered; a session that cannot be woken says why, at the end of the
// same line; with waking off (the default) the line says so once, and only where waking would apply. A real tower over
// fabricated sessions. What the wake server gives — the rows' and details' `wake`, the health's `wake`, the 201 of a
// directive sent by waking — is assumed here as design-wake §6.4–§6.5 and the wave's seams (I1–I4) give it, laid over the
// tower's answers (the wake server is another package of this wave): each `wake` is built by src/core/wake.js wakeState
// itself (I2). Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { wakeState } from '../../src/core/wake.js';
import { t, tOr, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

const ID = (n) => `a1e70000-de00-4000-8000-${String(n).padStart(12, '0')}`;
const TITLE = { 1: '문서를 고쳐줘', 2: '결제 모듈을 고쳐줘', 3: '정리해줘' };
const START = () => Date.now() - 20_000;
const ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };

/** A resting session alive by the registry (this very process), one at work, one closed: every one hooked. */
const fleet = () => ({
  resting: new FakeSession({ id: ID(1), cwd: '/work/docs', start: START(), branch: 'docs', version: '2.1.346' }).prompt('문서를 고쳐줘').end('고쳤습니다.').live('idle', { pid: process.pid }),
  working: new FakeSession({ id: ID(2), cwd: '/work/run', start: START(), branch: 'run', version: '2.1.346' }).prompt('결제 모듈을 고쳐줘').say('오류 처리를 살펴봅니다.').live('busy', { pid: process.pid }),
  closed: new FakeSession({ id: ID(3), cwd: '/work/closed', start: START(), branch: 'closed', version: '2.1.346' }).prompt('정리해줘').end('정리했습니다.'),
});

async function tower(ctx, sessions) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  writeTree(root, Object.values(sessions));
  const state = new State(home, () => Date.now());
  for (const s of Object.values(sessions)) state.appendEvent(s.id, { event: 'SessionStart', source: 'startup' });
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  ctx.after(() => app.stop());
  return app;
}

/**
 * What the wake server would add to the tower's answers, held by the test: each session's `wake` (or none), the items a
 * wake made (laid over the detail's directives), the health's `wake`. Every answer of the page's reads passes through it.
 */
async function overlay(page, fx) {
  const lay = (row) => (row && Object.hasOwn(fx.wake, row.id) ? { ...row, wake: fx.wake[row.id] } : row);
  await page.route((u) => u.pathname === '/api/overview', async (route) => {
    const response = await passOn(route);
    const body = response && await bodyOf(response, route);
    if (!body) return;
    await route.fulfill({ response, json: { ...body, sessions: (body.sessions ?? []).map(lay) } });
  });
  await page.route((u) => /^\/api\/sessions\/[^/]+\/lite$/.test(u.pathname), async (route) => {
    const response = await passOn(route);
    const read = response && await bodyOf(response, route);
    if (!read) return;
    const body = lay(read);
    const items = fx.items.filter((x) => x.sessionId === body.id);
    await route.fulfill({ response, json: items.length ? { ...body, directives: [...(body.directives ?? []), ...items] } : body });
  });
  await page.route((u) => u.pathname === '/api/health', async (route) => {
    const response = await passOn(route);
    const body = response && await bodyOf(response, route);
    if (!body) return;
    await route.fulfill({ response, json: { ...body, wake: { enabled: fx.enabled, windowMinutes: 60, maxSessions: 8, waiting: 1 } } });
  });
}

async function open(ctx, app, fx, lang = 'ko') {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: lang === 'en' ? 'en-US' : 'ko-KR' });
  ctx.after(() => context.close());
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await overlay(page, fx);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return { page, seen };
}

/** Opens a session's deck and its composer. */
async function composer(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
  await page.waitForFunction((title) => document.querySelector('.deck h1')?.textContent === title, TITLE[Number(id.slice(-2))]);
  if (await page.locator('.compose-closed').count()) await page.click('.compose-closed');
  await page.waitForSelector('.compose textarea');
}
/** What the composer's first line shows, and the title of what it adds about waking. */
const line = (page) => page.evaluate(() => {
  const p = document.querySelector('.compose > h2 + p');
  const note = p?.querySelector('.wake-no');
  return { text: p?.textContent ?? null, title: p?.getAttribute('title') ?? null, note: note?.textContent ?? null, noteTitle: note?.getAttribute('title') ?? null, lines: document.querySelectorAll('.compose > p').length };
});

test('wake and send: the line says how long it can be woken, the main button wakes; the item says waking, woken (inferred), then delivered', { timeout: 90_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const now = Date.now();
  const id = sessions.resting.id;
  const fx = {
    enabled: true, items: [],
    wake: { [id]: wakeState({ policy: ON, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now,
      waiter: { armedAt: now - 60_000, until: now + 30 * 60_000, lastPollAt: now - 1000, endsOnQuestion: false } }) },
  };
  const sent = [];
  const { page, seen } = await open(ctx, app, fx);
  await page.route((u) => u.pathname === `/api/sessions/${id}/directives`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    sent.push(body);
    // I3: 201 with the item handed to the waiter (claimed, via Wake).
    const item = { id: 'dwake001', sessionId: id, text: body.text, when: 'now', status: 'claimed', via: 'Wake', rev: 2, queuedAt: Date.now(), claimedAt: Date.now(), wakeAt: Date.now(), origin: 'typed' };
    fx.items = [item];
    return route.fulfill({ status: 201, json: item });
  });
  await composer(page, id);
  const before = await line(page);
  assert.match(before.text, /^쉬는 중 · 깨울 수 있음 · (?:29|30)분 남음/, before.text);
  assert.equal(before.note, null, 'ready: nothing more on the line');
  const main = page.locator('.compose-send .btn.is-primary');
  assert.equal(await main.getAttribute('data-act'), 'wake');
  assert.equal(await main.textContent(), t('nt.send.wake'));
  assert.equal(await page.locator('.compose-send [data-act="nowNoWake"]').textContent(), t('nt.send.nowNoWake'));
  await page.fill('.compose textarea', '사이드바 링크도 확인해줘');
  await main.click();
  await page.waitForSelector('.compose li[data-item="dwake001"]');
  assert.deepEqual(sent, [{ text: '사이드바 링크도 확인해줘', when: 'now', wake: true }], 'sent by waking, no question to read');
  const flag = () => page.locator('.compose li[data-item="dwake001"] .flag').textContent();
  assert.equal(await flag(), t('nt.st.waking'));
  // The waiter took it: the row's wake says the session waits for the turn it woke (handed) — not that no waiter came
  // (W4-WAKE-3, S1). The turn's own Stop arms the next waiter.
  fx.wake[id] = wakeState({ policy: ON, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now, last: { outcome: 'handed' } });
  app.index.emit('change', [id]);
  await page.waitForFunction((want) => document.querySelector('.compose .wake-no')?.getAttribute('title') === want, t('wake.why.handed'));
  assert.equal((await line(page)).note, ` · ${t('wake.no')}`);
  // A turn opened after the hand-over, its marker not seen yet: woken — inferred, not delivered.
  fx.items = [{ ...fx.items[0], status: 'woken', rev: 3 }];
  app.index.emit('change', [id]);
  await page.waitForFunction((want) => document.querySelector('.compose li[data-item="dwake001"] .flag')?.textContent === want, t('nt.st.woken'));
  assert.doesNotMatch(await flag(), /전달됨/);
  // The marker in the transcript: delivered, seen in the record.
  fx.items = [{ ...fx.items[0], status: 'delivered', rev: 4, deliveredAt: Date.now() }];
  app.index.emit('change', [id]);
  const delivered = t('nt.st.delivered', { via: tOr('f.via.Wake', '—') });
  await page.waitForFunction((want) => document.querySelector('.compose li[data-item="dwake001"] .flag')?.textContent === want, delivered);
  assert.deepEqual(seen.problems, []);
});

test('a question at the turn\'s end is read before the wake: the main button says so and sends ack; Ctrl+Enter only puts the focus there', { timeout: 60_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const now = Date.now();
  const id = sessions.resting.id;
  const fx = { enabled: true, items: [], wake: { [id]: wakeState({ policy: ON, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now,
    waiter: { armedAt: now - 60_000, until: now + 10 * 60_000, lastPollAt: now - 1000, endsOnQuestion: true } }) } };
  const sent = [];
  const { page, seen } = await open(ctx, app, fx);
  await page.route((u) => u.pathname === `/api/sessions/${id}/directives`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    sent.push(route.request().postDataJSON());
    // A stop was armed meanwhile (C19): the tower refuses the wake and says why (I3).
    return route.fulfill({ status: 409, json: { error: 'this session cannot be woken right now', code: 'wake_not_ready', why: 'stopping' } });
  });
  await composer(page, id);
  const main = page.locator('.compose-send .btn.is-primary');
  assert.equal(await main.getAttribute('data-act'), 'wakeAck');
  assert.equal(await main.textContent(), t('nt.send.wakeAck.question'));
  await page.fill('.compose textarea', '네, 원장 기준으로');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.activeElement?.dataset?.act === 'wakeAck');
  assert.deepEqual(sent, [], 'Ctrl+Enter does not pass a question');
  await main.click();
  await page.waitForSelector('.compose .compose-notes .form-error');
  assert.deepEqual(sent, [{ text: '네, 원장 기준으로', when: 'now', wake: true, ack: true }]);
  assert.equal(await page.locator('.compose .compose-notes .form-error').textContent(), t('compose.err', { why: t('wake.why.stopping') }), 'refused: said by the reason the tower gave, not a list of guesses (lesson 8)');
  assert.equal(await page.inputValue('.compose textarea'), '네, 원장 기준으로', 'refused: the words stay in the field');
  assert.deepEqual(seen.problems.filter((p) => !/409/.test(p)), []);
});

test('why a session cannot be woken, at the end of the same line (D80) — and waking off said once, only where waking would apply', { timeout: 90_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const now = Date.now();
  const [resting, working, closed] = [sessions.resting.id, sessions.working.id, sessions.closed.id];
  const at = (o) => wakeState({ policy: ON, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now, ...o });
  const fx = { enabled: true, items: [], wake: { [resting]: at({ last: { outcome: 'expired' } }) } };
  const { page, seen } = await open(ctx, app, fx);
  await composer(page, resting);
  const expired = await line(page);
  assert.equal(expired.note, ` · ${t('wake.no')}`);
  assert.equal(expired.noteTitle, t('wake.why.expired', { min: 60 }));
  assert.equal(expired.title, t('dl.now.open'), 'the line itself: type in its open terminal');
  assert.ok(await page.locator('.compose .compose-open').count(), 'and the terminal way beside it');
  const lines = expired.lines;
  // not_armed: does not blame an older plugin or a later tower alone.
  fx.wake[resting] = at();
  app.index.emit('change', [resting]);
  await page.waitForFunction((want) => document.querySelector('.compose .wake-no')?.getAttribute('title') === want, t('wake.why.not_armed'));
  // Off — the default (D94): said once, short, with the policy key, at the end of the same line; no line is added.
  fx.enabled = false;
  fx.wake = {
    [resting]: wakeState({ policy: { wake: { enabled: false } }, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now }),
    [working]: wakeState({ policy: { wake: { enabled: false } }, hooked: true, version: '2.1.346', status: { state: 'working', reason: 'busy' }, alive: true, now }),
    [closed]: wakeState({ policy: { wake: { enabled: false } }, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: false, now }),
  };
  app.index.emit('change', [resting, working, closed]);
  await page.waitForFunction((want) => document.querySelector('.compose .wake-no')?.textContent === want, ` · ${t('wake.why.off')}`);
  const off = await line(page);
  assert.equal(off.lines, lines, 'the same number of lines: off adds none');
  assert.equal(await page.locator('.compose-send .btn.is-primary').getAttribute('data-act'), 'now', 'off: sending is as before waking existed');
  for (const other of [working, closed]) {
    await composer(page, other);
    assert.equal(await page.locator('.compose .wake-no').count(), 0, `${other}: a working or closed session says nothing about waking`);
  }
  assert.deepEqual(seen.problems, []);
});

test('an item left before the rest offers to wake; one whose wake was not confirmed is the human\'s to wake again, queue again or withdraw — never sent again by itself', { timeout: 60_000 }, async (ctx) => {
  setLang('ko');
  const sessions = fleet();
  const app = await tower(ctx, sessions);
  const now = Date.now();
  const id = sessions.resting.id;
  const fx = {
    enabled: true,
    wake: { [id]: wakeState({ policy: ON, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now,
      waiter: { armedAt: now - 60_000, until: now + 30 * 60_000, lastPollAt: now - 1000, endsOnQuestion: false } }) },
    items: [
      { id: 'dold001', sessionId: id, text: '쉬기 전에 넣은 지시', when: 'now', status: 'pending', rev: 1, queuedAt: now - 5 * 60_000, origin: 'typed' },
      { id: 'dunc001', sessionId: id, text: '확인 못 한 깨움', when: 'now', status: 'unconfirmed', via: 'Wake', rev: 3, queuedAt: now - 3 * 60_000, claimedAt: now - 3 * 60_000, origin: 'typed' },
    ],
  };
  const calls = [];
  const { page, seen } = await open(ctx, app, fx);
  await page.route((u) => /\/api\/sessions\/[^/]+\/directives\/[^/]+(?:\/wake)?$/.test(u.pathname), async (route) => {
    const req = route.request();
    if (req.method() === 'GET') return route.continue();
    const url = new URL(req.url());
    // A withdrawal names its revision in the query (the desk's routes); the others in the body.
    calls.push([req.method(), url.pathname.split('/').slice(-2).join('/'), req.method() === 'DELETE' ? url.search : req.postDataJSON()]);
    return route.fulfill({ status: 200, json: req.method() === 'DELETE' ? { ok: true } : { ...fx.items[0], status: 'claimed', via: 'Wake', rev: 2 } });
  });
  await composer(page, id);
  const old = page.locator('.compose li[data-item="dold001"] [data-act="wake"]');
  assert.equal(await old.textContent(), t('item.wake'));
  const unc = page.locator('.compose li[data-item="dunc001"]');
  assert.equal(await unc.locator('.flag').textContent(), t('nt.st.unconfirmed'));
  assert.ok(await unc.locator('.flag.is-alarm').count(), 'the human\'s to act on: in the warning colour');
  assert.equal(await unc.locator('[data-act="wake"]').textContent(), t('item.wake.again'));
  assert.equal(await unc.locator('[data-act="requeue"]').textContent(), t('item.requeue'));
  assert.equal(await unc.locator('[data-act="cancel"]').textContent(), t('act.cancel'), 'withdrawn as any open item is (the desk lets it: EDITABLE)');
  await old.click();
  await unc.locator('[data-act="wake"]').click();
  await unc.locator('[data-act="requeue"]').click();
  await unc.locator('[data-act="cancel"]').click();
  for (let i = 0; i < 50 && calls.length < 4; i += 1) await page.waitForTimeout(50);
  assert.deepEqual(calls, [
    ['POST', 'dold001/wake', { rev: 1 }],
    ['POST', 'dunc001/wake', { rev: 3 }],
    ['PATCH', 'directives/dunc001', { when: 'now', rev: 3 }],
    ['DELETE', 'directives/dunc001', '?rev=3'],
  ]);
  assert.deepEqual(seen.problems, []);
});
