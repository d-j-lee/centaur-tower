// End-to-end, answering from the tower in the band (D91): the four kinds of card — the gate's, a question, a plan,
// Claude Code's own permission check — stand at one weight (one title, one padding, one row of outlined buttons of one
// size); every decision button waits for the whole record and then its moment (0.8 s, D19), a press begun before that
// deciding nothing; a question is answered with the options it offers, in its shape, and every card can be answered from
// the keyboard alone; "터미널에서 답하기" sends a request back, and the trace says so by its kind; a request a stop
// settled says the stop denied it, naming nobody (W2 words F9), and a card a late decision met keeps its place; the
// composer and the connection sheet say where answers are given (C8, C23), and a hidden tab is told of a request held at
// the band (C6). A real tower over fabricated sessions. The gate's request is the desk's own; the requests of the
// new kinds are filed on a desk of their own (src/store/desk.js requestAnswer) and served by the page's routes in the
// shapes the tower's routes serve them — heads, whole records, a decision's refusal, the decided head the index carries
// (approvalsDecided) — so that a test can hold one back or let it come late; the health's answer policy and the detail's
// `answering` likewise: what the page sends is recorded.
// Geometry is compared within one frame (the same script, the same fonts), never against a number of pixels. Run with
// `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { inputHash } from '../../src/core/answer.js';
import { routes } from '../../src/server/routes/desk.js';
import { t, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passOn, bodyOf } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

const ID = (n) => `a0e50000-de00-4000-8000-${String(n).padStart(12, '0')}`;
const START = () => Date.now() - 20_000;
const TITLE = { 1: '결제 화면의 색을 정해줘', 2: '배포 계획을 세워줘', 3: '설정 파일을 써줘', 4: '릴리스를 밀어줘' };
const QUESTIONS = [
  { question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue', description: 'the sea' }] },
  { question: 'Which checks?', header: 'Checks', multiSelect: true, options: [{ label: 'lint' }, { label: 'test' }, { label: 'build' }] },
];
// The cards' texts as the answer server writes them (src/core/answer.js answerCard): requests() checks each against it.
const QTEXT = 'Colour\nWhich colour?\n1. Red\n2. Blue — the sea\n\nChecks\nWhich checks?\n1. lint\n2. test\n3. build';
const PLAN = `# 배포 계획\n\n1. 스테이징에 올린다\n2. 연기 시험을 돌린다\n3. 본 서버에 올린다\n${'- 확인 항목\n'.repeat(12)}`;
const PERM = '{\n  "file_path": "/work/write/app.config.json",\n  "content": "{}"\n}';
const WRITE = { file_path: '/work/write/app.config.json', content: '{}' };
const PLAN_FILE = '/home/u/.claude/plans/deploy.md';
const PUSH = 'git push --force origin release';

/**
 * Stand-ins put in place before the page loads (as test/e2e/notify.test.js does): notifications on and allowed, a
 * Notification that records what it was asked to show, and a visibility the test sets (window.__hide(true)).
 */
const NOTIFY_STANDINS = () => {
  window.__shown = [];
  let hidden = false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  window.__hide = (on) => { hidden = on; document.dispatchEvent(new Event('visibilitychange')); };
  class FakeNotification {
    constructor(title, options = {}) { window.__shown.push({ title, body: options.body ?? '', tag: options.tag ?? '' }); this.onclick = null; }
    close() {}
    static requestPermission() { return Promise.resolve('granted'); }
  }
  FakeNotification.permission = 'granted';
  window.Notification = FakeNotification;
  try { localStorage.setItem('centaur.notify', '1'); } catch { /* the page then says nothing, and the test says so */ }
};

/** Four hooked sessions: one asks a question, one presents a plan, one writes a file, one pushes. */
const fleet = () => ({
  asking: new FakeSession({ id: ID(1), cwd: '/work/ask', start: START(), branch: 'ask' }).prompt(TITLE[1]).pending('AskUserQuestion', { questions: QUESTIONS }).live('waiting', { pid: process.pid }),
  planning: new FakeSession({ id: ID(2), cwd: '/work/plan', start: START(), branch: 'plan' }).prompt(TITLE[2]).pending('ExitPlanMode', { plan: PLAN }).live('waiting', { pid: process.pid }),
  writing: new FakeSession({ id: ID(3), cwd: '/work/write', start: START(), branch: 'write' }).prompt(TITLE[3]).pending('Write', WRITE).live('waiting', { pid: process.pid }),
  pushing: new FakeSession({ id: ID(4), cwd: '/work/push', start: START(), branch: 'push' }).prompt(TITLE[4]).pending('Bash', { command: PUSH }).live('busy', { pid: process.pid }),
});

async function tower(ctx) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const sessions = fleet();
  writeTree(root, Object.values(sessions));
  const state = new State(home, () => Date.now());
  for (const s of Object.values(sessions)) state.appendEvent(s.id, { event: 'SessionStart', source: 'startup' });
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  ctx.after(() => app.stop());
  for (const a of app.desk.pendingApprovals()) app.desk.withdrawApproval(a.id, 'test');
  return app;
}

/** The gate's request, filed the way the hook endpoint files it, and told to open pages. */
function gate(app, command = PUSH) {
  const a = app.desk.requestApproval({ sessionId: ID(4), tool: 'Bash', command, segment: PUSH, rule: 'force-push', why: '', cwd: '/work/push' });
  app.tower.broadcast('approval', { id: a.id, sessionId: a.sessionId });
  app.tower.broadcast('change', { ids: [a.sessionId] });
  return a;
}

/** The refusal a route throws, as src/server/http.js's HttpError carries it: its status, and what else the door sends. */
class FixtureHttpError extends Error {
  constructor(status, message, { close = false, ...said } = {}) { super(message); this.status = status; this.close = close; this.said = said; }
}

/** The ids this file gives the requests of the new kinds, by kind. */
const FIXED = { question: 'ans-q1', plan: 'ans-p1', permission: 'ans-r1' };

/**
 * The heads (the overview's) and whole records (GET /api/approvals/:id) of the new kinds as the answer server makes them:
 * filed through requestAnswer on a desk of their own for the tool calls the sessions wait on — the permission check right
 * after the gate allowed the same call, so it says so (`again`, H4) — then given this file's ids and timed from now.
 * `decide` settles one there through the decide route itself (its refusals, status and code, are the route's) and gives
 * the decided head the index's detail carries of it (approvalsDecided); `record` is GET /api/approvals/:id of a settled one.
 * So no shape the page meets here is a copy that could drift from the tower's.
 */
function requests({ headless = false } = {}) {
  const state = new State(tmpDir('centaur-answer-desk-'));
  const desk = new Desk({ state });
  const index = new Index({ roots: [], state, desk });
  const g = desk.requestApproval({ sessionId: ID(3), tool: 'Write', command: PERM, segment: PERM, rule: 'write', why: '', cwd: '/work/write', grants: false, inputHash: inputHash(WRITE) });
  desk.decideApproval(g.id, 'allow', '', { by: 'page', shownLength: PERM.length });
  const filed = [
    desk.requestAnswer({ sessionId: ID(1), kind: 'question', tool: 'AskUserQuestion', toolUseId: 'toolu_q1', input: { questions: QUESTIONS }, cwd: '/work/ask', headless }),
    desk.requestAnswer({ sessionId: ID(2), kind: 'plan', tool: 'ExitPlanMode', toolUseId: 'toolu_p1', input: { plan: PLAN, planFilePath: PLAN_FILE }, cwd: '/work/plan', priorMode: 'acceptEdits', headless }),
    desk.requestAnswer({ sessionId: ID(3), kind: 'permission', tool: 'Write', input: WRITE, cwd: '/work/write', headless }),
  ];
  for (const [a, text] of [[filed[0], QTEXT], [filed[1], PLAN], [filed[2], PERM]]) assert.equal(a.text, text, `${a.kind}: this file's text is the server's`);
  const fixed = new Map(filed.map((a) => [a.id, FIXED[a.kind]]));
  const deskId = new Map(filed.map((a) => [FIXED[a.kind], a.id]));
  const now = Date.now();
  const ago = { question: 4, plan: 3, permission: 2 };
  const timed = (a) => ({ ...a, id: fixed.get(a.id), requestedAt: now - ago[a.kind] * 1000, deadline: now + 120_000,
    ...(Number.isFinite(a.expiresAt) ? { expiresAt: now + 120_000 + (a.expiresAt - a.deadline) } : {}) });
  const heads = desk.approvalHeads().filter((h) => fixed.has(h.id)).map(timed);
  const whole = Object.fromEntries(filed.map((a) => [FIXED[a.kind], timed(desk.getApproval(a.id))]));
  /**
   * A decision as POST /api/approvals/:aid takes it: the decide route itself (src/server/routes/desk.js approval.decide) on
   * this desk, its refusal sent as the tower's door sends one ({ error, ...said }, src/server/http.js) — so a refusal's status
   * and code are the route's own, never a table of this file's (K10).
   */
  const route = routes().find((r) => r.name === 'approval.decide');
  const decide = (id, body) => {
    const aid = deskId.get(id);
    const asked = desk.getApproval(aid);
    const ctx = { desk, HttpError: FixtureHttpError, actor: { kind: 'page', label: 'page' }, readJson: async () => body, isSafeId: () => false, changed: async () => {} };
    return route.run(ctx, { params: { aid }, headers: {} }).then(({ status, body: done }) => {
      const head = index.approvalsDecided(asked.sessionId).find((x) => x.id === aid);
      return { status, json: { ...done, id }, decided: { ...head, id } };
    }, (e) => {
      if (!(e instanceof FixtureHttpError)) throw e;
      return { status: e.status, json: { error: e.message, ...e.said } };
    });
  };
  /** GET /api/approvals/:aid of one settled here: the record, as the tower keeps it once decided. */
  const record = (id) => { const a = desk.getApproval(deskId.get(id)); return a && a.decision !== null ? { ...a, id } : null; };
  /** The hook stops waiting for one (POST /hook/approval/:id/withdraw), or the desk settles it so (settleElsewhere, the ENDED contract): `note` says why. */
  const withdraw = (id, note) => desk.withdrawApproval(deskId.get(id), note);
  return { heads, whole, decide, record, withdraw };
}

test('the fixture refuses a decision as the decide route does — its status, and a code only where the route sends one (K10)', async () => {
  const { decide } = requests();
  // A plan takes no allow: the desk's bad_decision, which the route sends as a 400 with no code (UNCODED).
  const odd = await decide('ans-p1', { decision: 'allow', shownLength: 0 });
  assert.equal(odd.status, 400);
  assert.ok(!('code' in odd.json), `no code: ${JSON.stringify(odd.json)}`);
  // An affirmative decision on less than the whole: 409 not_shown, with the length.
  const short = await decide('ans-p1', { decision: 'approve', shownLength: 3 });
  assert.deepEqual([short.status, short.json.code, short.json.length], [409, 'not_shown', PLAN.length]);
  // Settled, then decided again: 409 not_pending with how it was settled, as the desk says it (C4, the 409 contract).
  assert.equal((await decide('ans-p1', { decision: 'reject', shownLength: 0 })).status, 200);
  const late = await decide('ans-p1', { decision: 'approve', shownLength: PLAN.length });
  assert.deepEqual([late.status, late.json.code, late.json.decision, late.json.decidedBy], [409, 'not_pending', 'reject', 'page']);
});

/**
 * A page whose new kinds of request are this fixture's: the overview carries their heads while they wait, a whole record
 * is answered from `whole` (held back while `hold` is set), and a decision on one is recorded (`sent`) and settles it —
 * then it is among the open session's decided (approvalsDecided). The health says answering is on (`answer`); the lite
 * detail of a session with a request at the band says so (`answering`). Every other request goes to the tower.
 */
async function open(ctx, app, { answer = { questions: true, plans: true, permissions: true, timeoutSec: 120 }, kinds = ['question', 'plan', 'permission'], viewport = { width: 1440, height: 900 }, quiet = [], notifications = false, headless = false, locale = 'ko-KR' } = {}) {
  const context = await browser.newContext({ viewport, locale });
  ctx.after(() => context.close());
  context.setDefaultTimeout(10_000);
  if (notifications) await context.addInitScript(NOTIFY_STANDINS);
  const page = await context.newPage();
  const seen = watchPage(page);
  const { heads, whole, decide, record, withdraw } = requests({ headless });
  const waiting = new Map(heads.filter((h) => kinds.includes(h.kind)).map((h) => [h.id, h]));
  const decided = [];
  const sent = [];
  // quiet: sessions whose rows carry no level-3 signal yet (their need starts later, as one that starts while the page is open).
  // bandLate: sessions whose rows do not say yet that a request waits at the band (the desk's record comes an overview late).
  // failing: the whole records of this file's requests are refused (503) while set — the tower restarting, say.
  // holdBoard: while set, the board (GET /api/overview) is not read again until it settles.
  // answerLate: while set, a decision the tower took is answered only when it settles — the board told first, as when an
  // overview read is served while the decide route still awaits its own (routes/desk.js approval.decide).
  // refuseNext: the next decision is answered with this response instead (a tower restarting, say), once.
  // leaveWhileSent: {id, note, status?} — that request leaves without the decision sent for it (withdrawn, `note`) while
  // the decision is in flight; its answer waits for answerLate, then is the tower's (409) — or `status`, a failure.
  // failAfterTake: {id, status} — the tower takes that decision, but its answer is lost (`status`): the page cannot know.
  // holdList: while set, the tower's list (GET /api/approvals) is not answered until it settles.
  const fx = { page, seen, sent, waiting, decided, hold: null, holdBoard: null, holdList: null, answerLate: null, refuseNext: null, leaveWhileSent: null, failAfterTake: null, failing: false, withdraw, quiet: new Set(quiet), bandLate: new Set() };
  /** One leaves the list without the human's decision: withdrawn at the tower (`note`), and the board told, as the tower tells it. */
  fx.leave = (id, note) => { const h = waiting.get(id); withdraw(id, note); waiting.delete(id); app.tower.broadcast('change', { ids: [h.sessionId] }); };
  /** One decided at the tower by another surface (as the decide route takes it, by `page`), the page not told. */
  fx.decideElsewhere = (id, body) => decide(id, body);
  await page.addInitScript(() => {
    // When each whole record came back to the page, and when each card's "터미널에서 답하기" first stopped saying it was not ready.
    window.__arrived = {};
    window.__ready = {};
    const send = window.fetch;
    window.fetch = (...args) => {
      const m = /^api\/approvals\/([^/?]+)$/.exec(String(args[0]));
      if (m && (args[1]?.method ?? 'GET') === 'GET') return send(...args).then((r) => { if (r.ok && !(m[1] in window.__arrived)) window.__arrived[m[1]] = performance.now(); return r; });
      return send(...args);
    };
    new MutationObserver(() => {
      for (const b of document.querySelectorAll('.approval[data-approval] .ans-back')) {
        const id = b.closest('.approval').dataset.approval;
        if (b.getAttribute('aria-disabled') !== 'true' && !b.disabled && !(id in window.__ready)) window.__ready[id] = performance.now();
      }
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.route((u) => /^\/api\/approvals\/[^/]+$/.test(u.pathname), async (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    if (!Object.hasOwn(whole, id)) { await route.continue(); return; }
    if (route.request().method() === 'GET') {
      if (fx.hold) await fx.hold;
      if (fx.failing) { await route.fulfill({ status: 503, json: { error: 'restarting' } }); return; }
      // One the page was never shown is one the tower does not know; one settled is the tower's record of it.
      const got = waiting.has(id) ? whole[id] : record(id);
      if (!got) { await route.fulfill({ status: 404, json: { error: `approval ${id} is not pending`, code: 'not_pending' } }); return; }
      await route.fulfill({ status: 200, json: { ...got, northStar: null } });
      return;
    }
    const body = JSON.parse(route.request().postData() ?? '{}');
    sent.push({ id, ...body });
    if (fx.refuseNext) { const r = fx.refuseNext; fx.refuseNext = null; await route.fulfill(r); return; }
    if (fx.leaveWhileSent?.id === id) {
      const { note, status } = fx.leaveWhileSent;
      fx.leaveWhileSent = null;
      fx.leave(id, note);
      await fx.answerLate;
      if (status) { await route.fulfill({ status, json: { error: 'restarting' } }); return; }
    }
    if (!waiting.has(id) && !record(id)) { await route.fulfill({ status: 409, json: { error: `approval ${id} is not pending`, code: 'not_pending' } }); return; }
    const asked = waiting.get(id);
    const done = await decide(id, body);
    if (done.decided) { waiting.delete(id); decided.push(done.decided); }
    if (fx.answerLate && done.decided && asked) { app.tower.broadcast('change', { ids: [asked.sessionId] }); await fx.answerLate; }
    if (fx.failAfterTake?.id === id && done.decided) { const { status } = fx.failAfterTake; fx.failAfterTake = null; await route.fulfill({ status, json: { error: 'restarting' } }); return; }
    await route.fulfill({ status: done.status, json: done.json });
  });
  // GET /api/approvals: the tower's list, with this file's requests — waiting, and as the tower keeps the settled ones.
  await page.route((u) => u.pathname === '/api/approvals', async (route) => {
    if (route.request().method() !== 'GET') { await route.fallback(); return; }
    if (fx.holdList) await fx.holdList;
    const res = await passOn(route);
    if (!res) return;
    const o = await bodyOf(res, route);
    if (o === null) return;
    const settled = Object.keys(whole).map((id) => record(id)).filter(Boolean);
    await route.fulfill({ response: res, json: { ...o, pending: [...(o.pending ?? []), ...waiting.values()], decided: [...(o.decided ?? []), ...settled] } });
  });
  await page.route((u) => u.pathname === '/api/overview', async (route) => {
    if (fx.holdBoard) await fx.holdBoard;
    const res = await passOn(route);
    if (!res) return;
    const o = await bodyOf(res, route);
    if (o === null) return;
    // A row says a request of its session waits at the band (`answering`, design-answer §5) — unless its record is late.
    const row = (s) => {
      const at = [...waiting.values()].find((h) => h.sessionId === s.id);
      const attention = fx.quiet.has(s.id) ? (s.attention ?? []).filter((a) => a.level < 3) : s.attention;
      return { ...s, attention, answering: at && !fx.bandLate.has(s.id) ? { id: at.id, kind: at.kind } : null };
    };
    await route.fulfill({ response: res, json: { ...o, sessions: (o.sessions ?? []).map(row), approvals: [...(o.approvals ?? []), ...waiting.values()] } });
  });
  await page.route((u) => u.pathname === '/api/health', async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const h = await bodyOf(res, route);
    if (h === null) return;
    await route.fulfill({ response: res, json: { ...h, answer } });
  });
  await page.route((u) => /^\/api\/sessions\/[^/]+\/lite$/.test(u.pathname), async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const d = await bodyOf(res, route);
    if (d === null) return;
    const at = [...waiting.values()].find((h) => h.sessionId === d.id);
    const mine = decided.filter((x) => x.sessionId === d.id);
    await route.fulfill({ response: res, json: { ...d, answering: at ? { id: at.id, kind: at.kind } : null, answerable: !!at, approvalsDecided: [...(d.approvalsDecided ?? []), ...mine] } });
  });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  return fx;
}

/** Opens a session's deck. */
async function deckOf(page, n) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${ID(n)}`);
  await page.waitForFunction((title) => document.querySelector('.deck h1')?.textContent === title, TITLE[n]);
}
/** The band opened, if it started folded. */
async function unfold(page) {
  const head = page.locator('.dock-head');
  if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
  await page.locator('.dock-body').waitFor();
}
const card = (page, id) => page.locator(`.approval[data-approval="${id}"]`);
/** A card's decision buttons once they take a press: every one of them ready (aria-disabled gone) — the question's send aside, which waits for picks. */
const ready = (page, id) => page.waitForFunction((x) => {
  const c = document.querySelector(`.approval[data-approval="${x}"]`);
  const buttons = c ? [...c.querySelectorAll('.approval-act .btn')].filter((b) => !(c.dataset.kind === 'question' && b.classList.contains('is-primary'))) : [];
  return buttons.length > 0 && buttons.every((b) => b.getAttribute('aria-disabled') !== 'true' && !b.disabled);
}, id);
/** How an element is drawn: its fill, outline, type and box (not its colour, which says what a button does). */
const look = (locator) => locator.evaluate((el) => {
  const s = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return { fill: s.backgroundColor, border: s.borderTopWidth, style: s.borderTopStyle, weight: s.fontWeight, size: s.fontSize, height: Math.round(r.height), pad: `${s.paddingLeft} ${s.paddingTop}` };
});

test('the four kinds of card stand at one weight: one title, one padding, one row of outlined buttons of one size — none filled (C9, D81)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const { page, seen } = await open(ctx, app);
  // Two lines: the gate's request is its card, not the one-line row (a shape of its own, the gate's only).
  const g = gate(app, `git fetch origin\n${PUSH}`);
  await page.locator(`.dock-head`).waitFor();
  // The band's head says a mixed band; folded, its first request by its kind.
  await page.waitForFunction((want) => document.querySelector('.dock-title')?.textContent === want, t('dock.h.mixed'));
  if (await page.locator('.dock-head').getAttribute('aria-expanded') !== 'true') {
    const first = await page.locator('.dock-first').innerText();
    assert.ok(first.includes(TITLE[4]) || first.includes(t('ans.q.h')), first);
  }
  await unfold(page);
  const ids = [g.id, 'ans-q1', 'ans-p1', 'ans-r1'];
  for (const id of ids) await ready(page, id);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.approval[data-kind]')].map((c) => c.dataset.kind).sort()), ['gate', 'permission', 'plan', 'question']);
  // One card: the same padding, title and rule above, whatever its kind.
  const cardLook = await Promise.all(ids.map((id) => card(page, id).evaluate((el) => {
    const s = getComputedStyle(el);
    const h = getComputedStyle(el.querySelector('h2'));
    return { pad: `${s.paddingTop} ${s.paddingRight} ${s.paddingBottom} ${s.paddingLeft}`, rule: `${s.borderTopWidth} ${s.borderTopStyle}`, fill: s.backgroundColor, title: `${h.fontSize} ${h.fontWeight}` };
  })));
  for (const [i, l] of cardLook.entries()) assert.deepEqual(l, cardLook[0], `${ids[i]}: the gate's card — ${JSON.stringify(cardLook)}`);
  // One row of buttons: every decision button of every card drawn alike (the question's send once an answer is chosen).
  await card(page, 'ans-q1').locator('input[type="radio"]').first().check();
  await card(page, 'ans-q1').locator('input[type="checkbox"]').first().check();
  await page.waitForFunction(() => document.querySelector('.approval[data-approval="ans-q1"] .btn.is-primary')?.getAttribute('aria-disabled') !== 'true');
  const buttons = [];
  for (const id of ids) for (const b of await card(page, id).locator('.approval-act .btn').all()) buttons.push({ id, cls: await b.getAttribute('class'), ...(await look(b)) });
  assert.equal(buttons.length, 2 + 2 + 3 + 3, 'allow·deny · send·back · approve·reject·back · allow·deny·back');
  const base = buttons[0];
  for (const b of buttons) {
    assert.deepEqual({ border: b.border, style: b.style, weight: b.weight, size: b.size, pad: b.pad }, { border: base.border, style: base.style, weight: base.weight, size: base.size, pad: base.pad }, `${b.id} ${b.cls}: ${JSON.stringify(buttons)}`);
    assert.ok(Math.abs(b.height - base.height) <= 1, `${b.id} ${b.cls}: as tall as the rest (${b.height} and ${base.height})`);
  }
  const paper = await card(page, g.id).evaluate((el) => getComputedStyle(el).backgroundColor);
  for (const b of buttons) assert.equal(b.fill, paper, `${b.id} ${b.cls}: not filled`);
  // The plan's feedback field is drawn as the note fields are — the permission card's reason, the gate's (V3C-7) —, light and dark.
  const field = (locator) => locator.evaluate((el) => { const s = getComputedStyle(el); return { border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`, fill: s.backgroundColor, pad: `${s.paddingTop} ${s.paddingLeft}`, radius: s.borderTopLeftRadius }; });
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    const [plan, permission, gateNote] = [await field(card(page, 'ans-p1').locator('.ans-note')), await field(card(page, 'ans-r1').locator('.approval-note')), await field(card(page, g.id).locator('.approval-note'))];
    assert.deepEqual(plan, permission, `${scheme}: the plan's feedback as the permission card's reason`);
    assert.deepEqual(plan, gateNote, `${scheme}: and as the gate's`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  // (The accent is only the focus ring's: test/unit/css-vars.test.js holds every declaration that uses it to its places, D98.)
  assert.deepEqual(seen.problems, []);
});

test('every decision button waits for the whole record and then 0.8 s; a press before that decides nothing, and a question is sent with the options it offers, in its shape', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { kinds: [] });
  const { page, sent, waiting } = fx;
  let release;
  fx.hold = new Promise((resolve) => { release = resolve; });
  const { heads } = requests();
  waiting.set('ans-q1', heads[0]);
  app.tower.broadcast('change', { ids: [ID(1)] });
  const back = card(page, 'ans-q1').locator('.ans-back');
  await back.waitFor();
  await page.waitForTimeout(1200);                              // far longer than 0.8 s: what is missing is the record
  assert.equal(await back.getAttribute('aria-disabled'), 'true', 'not ready while only the head is there');
  await back.click({ force: true });
  assert.deepEqual(sent, [], 'the press decided nothing');
  release();
  fx.hold = null;
  await card(page, 'ans-q1').locator('fieldset').first().waitFor();
  // A press in the card's first moment, the record on it: nothing.
  await back.click({ force: true });
  assert.deepEqual(sent, [], 'a press in the first moment decides nothing');
  await ready(page, 'ans-q1');
  const at = await page.evaluate(() => ({ arrived: window.__arrived['ans-q1'], ready: window.__ready['ans-q1'] }));
  assert.ok(Number.isFinite(at.arrived) && Number.isFinite(at.ready) && at.ready - at.arrived >= 800, `ready ${Math.round(at.ready - at.arrived)} ms after the record came`);
  // Nothing chosen at first: send says why it does not take a press.
  const send = card(page, 'ans-q1').locator('.btn.is-primary');
  assert.equal(await send.getAttribute('aria-disabled'), 'true');
  assert.equal(await send.getAttribute('title'), t('ans.q.need'));
  assert.equal(await card(page, 'ans-q1').locator('input:checked').count(), 0, 'nothing chosen at first');
  // The single question: radio buttons, one choice; the multiple one: check boxes, any — and the other words.
  assert.equal(await card(page, 'ans-q1').locator('fieldset').nth(0).locator('input[type="radio"]').count(), 3);
  assert.equal(await card(page, 'ans-q1').locator('fieldset').nth(1).locator('input[type="checkbox"]').count(), 4);
  assert.ok((await card(page, 'ans-q1').locator('fieldset').nth(1).innerText()).includes(t('ans.q.multi')));
  await card(page, 'ans-q1').getByLabel('Blue').check();
  await card(page, 'ans-q1').getByLabel('build').check();
  await card(page, 'ans-q1').getByLabel('lint').check();
  await card(page, 'ans-q1').locator('fieldset').nth(1).getByLabel(t('ans.q.other')).check();
  assert.equal(await send.getAttribute('aria-disabled'), 'true', 'an other chosen with nothing written is no answer');
  await card(page, 'ans-q1').getByLabel(t('ans.q.otherPh')).fill(' e2e ');
  await page.waitForFunction(() => document.querySelector('.approval[data-approval="ans-q1"] .btn.is-primary')?.getAttribute('aria-disabled') !== 'true');
  await send.click();
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-q1"]'));
  assert.deepEqual(sent, [{ id: 'ans-q1', decision: 'answer', note: '', shownLength: QTEXT.length, picks: [{ options: [1], other: null }, { options: [0, 2], other: 'e2e' }] }]);
  assert.deepEqual(fx.seen.problems, []);
});

test('every card answered from the keyboard alone: arrows choose a question\'s option, Space ticks one, Tab moves, Enter decides — a plan approved, a permission check denied with its turn stopped', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { viewport: { width: 1440, height: 1400 } });
  const { page, sent } = fx;
  await page.locator('.dock-head').waitFor();
  await unfold(page);
  for (const id of ['ans-q1', 'ans-p1', 'ans-r1']) await ready(page, id);
  /** Presses Tab until the focus is on `selector` (inside the card `id`); at most `max` presses. */
  const tabTo = async (id, selector, { back = false, max = 30 } = {}) => {
    for (let i = 0; i < max; i += 1) {
      if (await page.evaluate(([x, sel]) => document.activeElement?.matches?.(`.approval[data-approval="${x}"] ${sel}`) ?? false, [id, selector])) return;
      await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
    }
    throw new Error(`the focus never reached ${id} ${selector}: ${await page.evaluate(() => document.activeElement?.outerHTML?.slice(0, 120))}`);
  };
  // Where the keyboard starts: the band's head (put there once; from here on, keys only).
  await page.locator('.dock-head').focus();
  // The question: the first group's radio buttons, the arrow to the second option; Tab into the check boxes, Space; send.
  await tabTo('ans-q1', 'fieldset:nth-of-type(1) input[type="radio"]');
  await page.keyboard.press('ArrowDown');
  await tabTo('ans-q1', 'fieldset:nth-of-type(2) input[type="checkbox"]');
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await tabTo('ans-q1', '.btn.is-primary');
  await page.waitForFunction(() => document.querySelector('.approval[data-approval="ans-q1"] .btn.is-primary')?.getAttribute('aria-disabled') !== 'true');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-q1"]'));
  // The plan: Tab to approve, Enter.
  await tabTo('ans-p1', 'pre.plan');
  await tabTo('ans-p1', '.btn.is-primary');
  await ready(page, 'ans-p1');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-p1"]'));
  // The permission check: Tab to "stop this turn too", Space; back to Deny, Enter.
  await tabTo('ans-r1', 'pre.cmd');
  await tabTo('ans-r1', '.ans-interrupt input');
  await page.keyboard.press('Space');
  await tabTo('ans-r1', '.btn.is-deny', { back: true });
  await ready(page, 'ans-r1');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-r1"]'));
  assert.deepEqual(sent.map((x) => [x.id, x.decision, x.picks ?? null, x.interrupt ?? null, x.shownLength]), [
    ['ans-q1', 'answer', [{ options: [1], other: null }, { options: [0, 1], other: null }], null, QTEXT.length],
    ['ans-p1', 'approve', null, null, PLAN.length],
    ['ans-r1', 'deny', null, true, PERM.length],
  ]);
  assert.deepEqual(fx.seen.problems, []);
});

test('a plan is drawn as written with its length, the mode before it and what approving does; a permission check whole, with the gate\'s allow it repeats; "터미널에서 답하기" sends one back, and the trace names it by its kind', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app);
  const { page, sent } = fx;
  await deckOf(page, 2);
  await unfold(page);
  await ready(page, 'ans-p1');
  const plan = card(page, 'ans-p1');
  assert.equal(await plan.locator('pre.plan').textContent(), PLAN, 'the plan as written, not as markdown');
  assert.equal(await plan.locator('pre.plan h1, pre.plan ol, pre.plan li').count(), 0);
  const words = await plan.innerText();
  assert.ok(words.includes(t('ans.plan.full', { n: PLAN.length.toLocaleString('ko-KR') })) || words.includes(t('ans.plan.full', { n: String(PLAN.length) })), words);
  assert.ok(words.includes(t('ans.plan.mode', { mode: t('mode.acceptEdits') })), `the mode before the plan (review-answer 3): ${words}`);
  assert.ok(words.includes(t('ans.plan.does')), words);
  assert.ok(words.includes('/home/u/.claude/plans/deploy.md'), 'the plan file');
  const perm = card(page, 'ans-r1');
  assert.equal(await perm.locator('pre.cmd').textContent(), PERM);
  const pwords = await perm.innerText();
  for (const key of ['ans.perm.h', 'ans.perm.again', 'ans.perm.does', 'ans.perm.interrupt']) assert.ok(pwords.includes(t(key)), `${key}: ${pwords}`);
  // Sent back to the terminal: the card goes, and the open session's band keeps the trace in its kind's words.
  await plan.locator('.ans-back').click();
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-p1"]'));
  assert.deepEqual(sent.map((x) => [x.id, x.decision]), [['ans-p1', 'handback']]);
  const trace = page.locator('.dock-back[data-gave-back="ans-p1"]');
  await trace.waitFor();
  const said = await trace.innerText();
  assert.ok(said.includes(t('pg.gaveBack.h.plan')) && said.includes(t('pg.gaveBack.handback')), said);
  // The composer of a session whose question waits at the band says it is answered there (C8).
  await deckOf(page, 1);
  await page.locator('.compose-closed, .compose').first().waitFor();
  if (await page.locator('.compose-closed').count()) await page.locator('.compose-closed').click();
  await page.waitForFunction((want) => [...document.querySelectorAll('.compose p')].some((p) => p.textContent === want), t('compose.waiting.band.question'));
  assert.deepEqual(fx.seen.problems, []);
});

/** Counts, in the page, every change after which the card `id` is not in the band (window.__absent). */
const watchAbsent = (page, id) => page.evaluate((x) => {
  window.__absent = 0;
  new MutationObserver(() => { if (!document.querySelector(`.approval[data-approval="${x}"]`)) window.__absent += 1; }).observe(document.body, { subtree: true, childList: true });
}, id);
/** The ids of the band's cards, top to bottom. */
const cardOrder = (page) => page.evaluate(() => [...document.querySelectorAll('.approval[data-approval]')].map((c) => c.dataset.approval));

test('a request a stop settled says the stop denied it, naming nobody, never "denied (by …)" (C4, W2 words F9): at once when the tower\'s 409 says so, the record never asked; and when a 409 does not say (an older tower) and the record cannot be had, no more than that it stopped waiting; the card never leaves the band meanwhile', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  for (const [tower409, lookup] of [['says', 'failing'], ['silent', 'slow'], ['silent', 'failing']]) {
    const what = `${tower409} 409, ${lookup} record`;
    const app = await tower(ctx);
    const fx = await open(ctx, app, { kinds: [] });
    const { page } = fx;
    // The record the band asks before it says a denial: slow to come, or refused (the tower restarting, a lost answer).
    let asked = 0;
    await page.route((u) => u.pathname === '/api/approvals', async (route) => {
      asked += 1;
      await new Promise((resolve) => { setTimeout(resolve, 1000); });
      if (lookup === 'failing') await route.fulfill({ status: 503, json: { error: 'restarting' } });
      else await route.continue();
    });
    // An older tower's 409 names the decision and who, and not the stop.
    if (tower409 === 'silent') {
      await page.route((u) => /^\/api\/approvals\/[^/]+$/.test(u.pathname), async (route) => {
        if (route.request().method() !== 'POST') { await route.fallback(); return; }
        const res = await passOn(route);
        if (!res) return;
        const body = await bodyOf(res, route);
        if (!body) return;
        const { stopped, ...rest } = body;
        await route.fulfill({ response: res, json: rest });
      });
    }
    const a = gate(app);
    const allow = card(page, a.id).locator('.btn.is-primary');
    await ready(page, a.id);
    await watchAbsent(page, a.id);
    // The page has not heard of the stop when Allow is pressed: the board is held from here (the index's next look, within
    // a second, would tell it — later than the press on a quiet machine, earlier on a loaded one) until the card has said
    // the request stopped waiting. Then the board is read again, without the request: the card must stay where it is.
    let release;
    fx.holdBoard = new Promise((resolve) => { release = resolve; });
    app.desk.armStop(ID(4), { by: 'page' });                      // the stop denies the waiting request; the page has not heard yet
    assert.equal(app.desk.approvals.get(a.id).stopped, true);
    const looked = tower409 === 'silent' ? page.waitForResponse((r) => new URL(r.url()).pathname === '/api/approvals') : null;
    await allow.click();
    const gone = card(page, a.id).locator('.approval-gone');
    await gone.waitFor();
    await looked;
    const reread = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview');
    fx.holdBoard = null;
    release();
    await reread;
    if (lookup === 'slow' || tower409 === 'says') await page.waitForFunction(([x, want]) => document.querySelector(`.approval[data-approval="${x}"] .approval-gone p`)?.textContent.includes(want), [a.id, t('approval.was.stopped')]);
    await page.waitForTimeout(tower409 === 'says' ? 1300 : 200);
    const said = await gone.innerText();
    assert.ok(said.includes(t('approval.gone')), `${what}: ${said}`);
    if (lookup === 'slow' || tower409 === 'says') assert.ok(said.includes(t('approval.was.stopped')), `${what}: ${said}`);
    else assert.equal(said.split('\n')[0], t('approval.gone'), `${what}: the record could not be had: no more than that it stopped waiting (F7): ${said}`);
    if (tower409 === 'says') assert.equal(asked, 0, `${what}: the 409 said it, so the record was not asked`);
    assert.ok(!said.includes(t('approval.was.deny')) && !said.includes(t('pg.ap.by', { by: 'page' })), `${what}: not a person's denial: ${said}`);
    assert.equal(await page.evaluate(() => window.__absent), 0, `${what}: the card never left the band`);
    assert.deepEqual(fx.seen.problems.filter((p) => !p.includes('409') && !p.includes('503')), []);
  }
});

test('a late decision keeps the card where it was (answering off, as before): two waiting, the first decided in another tab and then pressed — it never leaves the band, the order stays, and the person\'s denial is said with who denied it', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { answer: { questions: false, plans: false, permissions: false, timeoutSec: 120 }, kinds: [] });
  const { page } = fx;
  // The tower's record comes late: the card must hold its place while the band asks for it.
  await page.route((u) => u.pathname === '/api/approvals', async (route) => { await new Promise((resolve) => { setTimeout(resolve, 1000); }); await route.continue(); });
  const a1 = gate(app, `echo one\n${PUSH}`);
  const a2 = gate(app, `echo two\n${PUSH}`);
  await page.locator('.dock-head').waitFor();
  await unfold(page);
  for (const a of [a1, a2]) await ready(page, a.id);
  assert.deepEqual(await cardOrder(page), [a1.id, a2.id]);
  await watchAbsent(page, a1.id);
  // Held until the card has said so, then read again without the request (as in the stop's test above).
  let release;
  fx.holdBoard = new Promise((resolve) => { release = resolve; });
  app.desk.decideApproval(a1.id, 'deny', 'not now', { by: 'other-tab', shownLength: 0 });
  await card(page, a1.id).locator('.btn.is-primary').click();
  await card(page, a1.id).locator('.approval-gone').waitFor();
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview');
  fx.holdBoard = null;
  release();
  await reread;
  await page.waitForFunction(([x, want]) => document.querySelector(`.approval[data-approval="${x}"] .approval-gone p`)?.textContent.includes(want), [a1.id, t('approval.was.deny')]);
  const said = await card(page, a1.id).locator('.approval-gone').innerText();
  assert.ok(said.includes(t('pg.ap.by', { by: 'other-tab' })), `a person's denial, with who: ${said}`);
  assert.deepEqual(await cardOrder(page), [a1.id, a2.id], 'no card moved');
  assert.equal(await page.evaluate(() => window.__absent), 0, 'the card never left the band');
  assert.deepEqual(fx.seen.problems.filter((p) => !p.includes('409')), []);
});

test('answering off, the gate\'s Allow sends the reason typed on its card, as it always did: the desk keeps it with the decision', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { answer: { questions: false, plans: false, permissions: false, timeoutSec: 120 }, kinds: [] });
  const { page } = fx;
  const a = gate(app, `git fetch origin\n${PUSH}`);
  await page.locator('.dock-head').waitFor();
  await unfold(page);
  await ready(page, a.id);
  await card(page, a.id).locator('.approval-note').fill('릴리스 확인함');
  await card(page, a.id).locator('.btn.is-primary').click();
  await page.waitForFunction((x) => !document.querySelector(`.approval[data-approval="${x}"]`), a.id);
  const was = app.desk.approvals.get(a.id);
  assert.deepEqual([was.decision, was.note], ['allow', '릴리스 확인함']);
  assert.deepEqual(fx.seen.problems, []);
});

test('a plan rejected with feedback sends the feedback with the rejection (design-answer §6.6)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { kinds: ['plan'] });
  const { page, sent } = fx;
  await page.locator('.dock-head').waitFor();
  await unfold(page);
  await ready(page, 'ans-p1');
  await card(page, 'ans-p1').locator('.ans-note').fill('스테이징 전에 백업을 넣어 주세요');
  await card(page, 'ans-p1').locator('.btn.is-deny').click();
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-p1"]'));
  assert.deepEqual(sent, [{ id: 'ans-p1', decision: 'reject', note: '스테이징 전에 백업을 넣어 주세요', shownLength: PLAN.length }]);
  assert.deepEqual(fx.seen.problems, []);
});

test('with questions answered at the tower, the composer of a session that asks one — none at the band — drops the tail that says the tower answers none (C8, the health\'s answer read by the page)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  for (const [answer, key] of [[{ questions: true, plans: false, permissions: false, timeoutSec: 120 }, 'compose.waiting.cli.on'], [{ questions: false, plans: false, permissions: false, timeoutSec: 120 }, 'compose.waiting.cli']]) {
    const fx = await open(ctx, app, { answer, kinds: [] });
    const { page } = fx;
    await deckOf(page, 1);
    await page.locator('.compose-closed, .compose').first().waitFor();
    if (await page.locator('.compose-closed').count()) await page.locator('.compose-closed').click();
    await page.waitForFunction((want) => [...document.querySelectorAll('.compose p')].some((p) => p.textContent === want), t(key));
    assert.deepEqual(fx.seen.problems, []);
  }
});

test('a hidden tab is told of a question held at the band in the tower\'s words, with its time (nf.answer.request, C6) — also when the desk\'s record reaches the board an overview after the question itself', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { kinds: [], quiet: [ID(1)], notifications: true });
  const { page, waiting } = fx;
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__hide(true));
  // The transcript shows the question before the hook files it at the band: the board first says the session asks.
  fx.quiet.clear();
  fx.bandLate.add(ID(1));
  waiting.set('ans-q1', requests().heads[0]);
  app.tower.broadcast('change', { ids: [ID(1)] });
  await page.waitForFunction(() => window.__shown.length >= 1);
  // Then the desk's record of the request at the band.
  fx.bandLate.clear();
  app.tower.broadcast('change', { ids: [ID(1)] });
  await page.waitForFunction(() => window.__shown.length >= 2);
  const shown = await page.evaluate(() => window.__shown);
  const [before, after] = t('nf.answer.request', { who: '\u0000', what: t('ans.kind.question'), s: 120 }).split('\u0000');
  assert.ok(shown[1].body.startsWith(before) && shown[1].body.endsWith(after), `the tower's words: ${JSON.stringify(shown)}`);
  assert.equal(shown[1].tag, shown[0].tag, 'under the same tag: it replaces the notification that said to answer in the session');
  assert.deepEqual(fx.seen.problems, []);
});

test('the connection sheet says which kinds the tower answers, and where questions and plans go while nobody watches the page — only while any is on (C23); off, the band and the sheet are as before', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  for (const [answer, want] of [[{ questions: true, plans: false, permissions: true, timeoutSec: 120 }, true], [{ questions: false, plans: false, permissions: false, timeoutSec: 120 }, false]]) {
    const fx = await open(ctx, app, { answer, kinds: [] });
    const { page } = fx;
    await page.click('.top-clients');
    const sheet = page.locator('.clients');
    await sheet.waitFor();
    await page.waitForFunction(() => document.querySelector('.cl-away p'));
    const text = await sheet.locator('.cl-away').innerText();
    const line = t('conn.answer', { q: t('conn.on'), p: t('conn.off'), r: t('conn.on') });
    assert.equal(text.includes(line), want, text);
    assert.equal(text.includes(t('cl.away.answer')), want, text);
    if (!want) assert.ok(!text.includes(t('conn.answer', { q: '', p: '', r: '' }).split(':')[0]), text);
    // With answering off, a gate request alone keeps the gate's band.
    if (!want) {
      await page.keyboard.press('Escape');
      const a = gate(app);
      await page.waitForFunction((x) => document.querySelector(`.approval[data-approval="${x}"]`), a.id);
      const title = await page.locator('.dock-title').count() ? await page.locator('.dock-title').innerText() : t('dock.h');
      assert.equal(title, t('dock.h'));
      app.desk.withdrawApproval(a.id, 'test');
    }
    assert.deepEqual(fx.seen.problems, []);
  }
});

/** The text of a card's line under its buttons that says it stopped waiting, once it is there. */
const goneText = async (page, id) => { const gone = card(page, id).locator('.approval-gone p'); await gone.waitFor(); return gone.innerText(); };

test('each kind says its own words on the band (F2, F6, V3C-2, V3C-8, K11): the countdown\'s title by kind and headless — part of the heading\'s name —, the band\'s landmark, the question card\'s line on the now-items that go right after its answer, what a headless question card sends, and what each card says while its whole record cannot be had', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  // A now-item and a turn-end item wait for the session that asks the question: only the now-item goes right after the answer.
  app.desk.queueDirective(ID(1), '테스트를 먼저 돌려');
  app.desk.queueDirective(ID(1), '끝나면 커밋', { when: 'turnEnd' });
  for (const headless of [false, true]) {
    const fx = await open(ctx, app, { headless });
    const { page } = fx;
    await unfold(page);
    for (const id of ['ans-q1', 'ans-p1', 'ans-r1']) await ready(page, id);
    const title = (id) => card(page, id).locator('.approval-clock').getAttribute('title');
    const want = headless
      ? { 'ans-q1': t('ans.deadline.headless'), 'ans-p1': t('ans.deadline.headless'), 'ans-r1': t('ans.deadline.headlessDenied') }
      : { 'ans-q1': t('ans.deadline.question'), 'ans-p1': t('ans.deadline.plan'), 'ans-r1': t('pg.ap.deadline') };
    for (const [id, words] of Object.entries(want)) {
      assert.equal(await title(id), words, `${headless ? 'headless' : 'terminal'} ${id}: the countdown's title`);
      // The timer sits in the heading: its title is part of the heading's name, and that name stays true.
      const heading = await card(page, id).locator('h2').ariaSnapshot();
      assert.ok(heading.includes(words), `${id}: the heading's name holds the true title: ${heading}`);
    }
    assert.ok(!(await card(page, 'ans-q1').locator('h2').ariaSnapshot()).includes(t('pg.ap.deadline')), 'a question\'s heading names no permission prompt');
    assert.equal(await page.locator('section.dock').getAttribute('aria-label'), t('dock.label.mixed'), 'the landmark of a mixed band');
    const notes = await card(page, 'ans-q1').locator('.approval-restrict').allInnerTexts();
    assert.ok(notes.includes(t('ans.q.queued', { n: 1 })), `the now-item, not the turn-end item: ${JSON.stringify(notes)}`);
    assert.equal(notes.includes(t('ans.q.does')), !headless, `${JSON.stringify(notes)}`);
    assert.equal(notes.includes(t('ans.q.does.headless')), headless, `${JSON.stringify(notes)}`);
    assert.deepEqual(fx.seen.problems, []);
  }
  // A card whose whole record could not be had says what works meanwhile, in its kind's words.
  const fx = await open(ctx, app);
  fx.failing = true;
  const { page } = fx;
  await unfold(page);
  for (const [id, key] of [['ans-q1', 'ans.fail.question'], ['ans-p1', 'ans.fail.plan'], ['ans-r1', 'ans.fail.permission']]) {
    const [before, after] = t(key).split('{why}');
    await page.waitForFunction(([x, start]) => document.querySelector(`.approval[data-approval="${x}"] .approval-wait`)?.textContent.startsWith(start), [id, before]);
    const said = await card(page, id).locator('.approval-wait').innerText();
    assert.ok(said.endsWith(after.replace('{back}', t('ans.handback'))), `${id}: ${said}`);
    assert.ok(!said.includes(t('pg.ap.failed', { why: '' }).split('(')[0]), `${id}: not the gate's words about a command: ${said}`);
  }
  assert.deepEqual(fx.seen.problems.filter((p) => !p.includes('503')), []);
});

test('a late decision is told how its request was settled, from the tower\'s 409 (F3, the ENDED and 409 contracts): answered in the terminal first, the session\'s turn or process ended first, and a headless session\'s request not answered here — a permission check as a denial', { timeout: 120_000 }, async (ctx) => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const app = await tower(ctx);
    for (const headless of [false, true]) {
      const fx = await open(ctx, app, { headless, locale: lang === 'en' ? 'en-US' : 'ko-KR' });
      const { page } = fx;
      await unfold(page);
      for (const id of ['ans-q1', 'ans-p1', 'ans-r1']) await ready(page, id);
      // Each settled at the tower under the human's hand; the page has not heard. Then its "터미널에서 답하기" is pressed.
      const notes = headless ? { 'ans-q1': 'timeout', 'ans-p1': 'ended', 'ans-r1': 'error' } : { 'ans-q1': 'elsewhere', 'ans-p1': 'ended', 'ans-r1': 'timeout' };
      for (const [id, note] of Object.entries(notes)) fx.withdraw(id, note);
      const want = headless
        ? { 'ans-q1': t('approval.was.headless.unanswered'), 'ans-p1': t('approval.was.ended'), 'ans-r1': t('approval.was.headless.denied') }
        : { 'ans-q1': t('approval.was.elsewhere'), 'ans-p1': t('approval.was.ended'), 'ans-r1': t('approval.was.withdrawn') };
      for (const [id, words] of Object.entries(want)) {
        await card(page, id).locator('.ans-back').click();
        const said = await goneText(page, id);
        assert.equal(said, `${t('approval.gone')} ${words}`, `${lang} ${headless ? 'headless' : 'terminal'} ${id}`);
      }
      if (headless) assert.ok(!(await goneText(page, 'ans-q1')).includes(t('approval.was.withdrawn.question')), 'no terminal\'s question to go back to');
      assert.deepEqual(fx.seen.problems.filter((p) => !p.includes('409')), []);
    }
  }
  setLang('ko');
});

test('offline, only the decision buttons wait (V3C-1): a question\'s own words keep the focus and the keys — what is typed next is typed, never a page shortcut — and its choices and the permission card\'s "stop this turn too" stay as they were', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app);
  const { page } = fx;
  await unfold(page);
  for (const id of ['ans-q1', 'ans-r1']) await ready(page, id);
  const q = card(page, 'ans-q1');
  await q.locator('.ans-q').first().locator('input[type="radio"]').last().check();     // the first question's "기타"
  const other = q.locator('.ans-other');
  await other.click();
  await page.keyboard.type('use the ');
  // The tower stops answering: the page goes offline under the human's typing.
  await app.stop();
  await page.locator('.banner.is-offline').waitFor({ timeout: 15_000 });
  const state = () => page.evaluate(() => ({
    active: document.activeElement?.className ?? '', hash: location.hash,
    fieldsets: [...document.querySelectorAll('.approval[data-approval="ans-q1"] fieldset')].map((f) => f.disabled),
    stop: document.querySelector('.approval[data-approval="ans-r1"] .ans-interrupt input')?.disabled,
    decisions: [...document.querySelectorAll('.approval[data-approval] .approval-act .btn')].map((b) => b.disabled),
  }));
  const offline = await state();
  assert.ok(offline.active.includes('ans-other'), `the focus stays in the field: ${JSON.stringify(offline)}`);
  assert.ok(offline.fieldsets.every((d) => d === false), `the choices are not switched off: ${JSON.stringify(offline)}`);
  assert.equal(offline.stop, false, '"stop this turn too" is not switched off');
  assert.ok(offline.decisions.length > 0 && offline.decisions.every((d) => d === true), `the decision buttons wait: ${JSON.stringify(offline)}`);
  await page.keyboard.type('staging t');
  assert.equal(await other.inputValue(), 'use the staging t', 'what was typed went into the field');
  assert.equal((await state()).hash, '#/', 'no key ran a page shortcut (t opens the timeline)');
  // The check box takes the keyboard offline too.
  await card(page, 'ans-r1').locator('.ans-interrupt input').focus();
  await page.keyboard.press('Space');
  assert.equal(await card(page, 'ans-r1').locator('.ans-interrupt input').isChecked(), true);
});

test('rows past the first five say each new kind\'s word first, and their countdown\'s title by kind (L9, F2): four gate requests, then a question, a plan and a permission check — the plan and the permission check are rows', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  // Four of the gate's, filed before the page opens so that they come first (three for one session, the most it may have).
  for (const command of [PUSH, `${PUSH} --tags`, `${PUSH} --all`]) gate(app, command);
  app.desk.requestApproval({ sessionId: ID(3), tool: 'Bash', command: 'git push --force origin hotfix', segment: 'git push --force origin hotfix', rule: 'force-push', why: '', cwd: '/work/write' });
  const fx = await open(ctx, app);
  const { page } = fx;
  await unfold(page);
  const rows = page.locator('.approval-rows .approval-row');
  await page.waitForFunction(() => document.querySelectorAll('.approval-rows .approval-row').length === 2);
  assert.deepEqual(await rows.evaluateAll((els) => els.map((el) => el.dataset.approval)), ['ans-p1', 'ans-r1'], 'the sixth and seventh are rows');
  const [plan, permission] = await rows.allInnerTexts();
  assert.ok(plan.startsWith(`${t('ans.kind.plan')} `), `the sixth row leads with its kind: ${plan}`);
  assert.ok(permission.startsWith(`${t('ans.kind.permission')} `), `the seventh too: ${permission}`);
  assert.equal(await rows.nth(0).locator('.approval-clock').getAttribute('title'), t('ans.deadline.plan'));
  assert.equal(await rows.nth(1).locator('.approval-clock').getAttribute('title'), t('pg.ap.deadline'));
  assert.deepEqual(fx.seen.problems, []);
});

test('a request that leaves without the human\'s decision while they wrote or picked on its card stays, no longer waiting, with what they wrote there to copy and the focus where it was, until they close it; an untouched card leaves as before (V3C-4)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app);
  const { page } = fx;
  await unfold(page);
  for (const id of ['ans-q1', 'ans-p1', 'ans-r1']) await ready(page, id);
  // The plan's feedback is being typed when the hook stops waiting for it.
  const FEEDBACK = 'Please do not ship before the review. ';
  const note = card(page, 'ans-p1').locator('.ans-note');
  await note.click();
  await page.keyboard.type(FEEDBACK);
  fx.leave('ans-p1', 'timeout');
  const left = `${t('ans.gone.left')} ${t('approval.was.withdrawn.plan')}`;
  await page.waitForFunction(([x, want]) => document.querySelector(`.approval[data-approval="${x}"] .approval-gone p`)?.textContent === want, ['ans-p1', left]);
  const plan = await card(page, 'ans-p1').evaluate((el) => {
    const field = el.querySelector('.ans-note');
    return { value: field?.value, readOnly: field?.readOnly, focused: document.activeElement === field, buttons: el.querySelectorAll('.approval-act .btn').length };
  });
  assert.deepEqual(plan, { value: FEEDBACK, readOnly: true, focused: true, buttons: 0 }, 'the feedback stays in its field, read-only, the focus in it, no button to press');
  await page.keyboard.type('t');
  assert.equal(await page.evaluate(() => location.hash), '#/', 'the next key went to the field, not the page');
  assert.equal(await note.inputValue(), FEEDBACK, 'and changed nothing there');
  // An untouched card leaves as before: no line, nothing kept.
  fx.leave('ans-r1', 'elsewhere');
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-r1"]'));
  // The question: a choice and its own words, then the session's turn or process ends first (the ENDED contract).
  const q = card(page, 'ans-q1');
  await q.locator('.ans-q').first().locator('input[type="radio"]').last().check();
  await q.locator('.ans-other').fill('the blue one, as on the site');
  fx.leave('ans-q1', 'ended');
  const ended = `${t('ans.gone.left')} ${t('approval.was.ended')}`;
  await page.waitForFunction(([x, want]) => document.querySelector(`.approval[data-approval="${x}"] .approval-gone p`)?.textContent === want, ['ans-q1', ended]);
  const question = await q.evaluate((el) => ({ other: el.querySelector('.ans-other')?.value, readOnly: el.querySelector('.ans-other')?.readOnly, picked: el.querySelector('.ans-q input[type="radio"]:checked') !== null, frozen: [...el.querySelectorAll('.ans-q input[type="radio"], .ans-q input[type="checkbox"]')].every((i) => i.disabled) }));
  assert.deepEqual(question, { other: 'the blue one, as on the site', readOnly: true, picked: true, frozen: true });
  // Closed, each goes.
  await card(page, 'ans-p1').locator('.approval-gone .btn').click();
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-p1"]'));
  await q.locator('.approval-gone .btn').click();
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-q1"]'));
  assert.deepEqual(fx.seen.problems, []);
});

test('a decision delivered closes its card as decided until the request leaves: a second press sends nothing and never says the decision was not delivered; a 409 that meets the very decision pressed says it was decided the same way (V3C-5) — only for a decision that is its word alone: an answer met by another answer was not delivered (NF1)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { kinds: ['plan'] });
  const { page, sent } = fx;
  await unfold(page);
  await ready(page, 'ans-p1');
  // The board is read slowly (a big fleet, a tunnel): the card stays after the decision until it is.
  let release;
  fx.holdBoard = new Promise((resolve) => { release = resolve; });
  const approve = card(page, 'ans-p1').locator('.btn.is-primary');
  await approve.click();
  await page.waitForFunction(() => [...document.querySelectorAll('.approval[data-approval="ans-p1"] .approval-act .btn')].every((b) => b.getAttribute('aria-disabled') === 'true' && !b.disabled));
  assert.equal(sent.length, 1);
  assert.equal(fx.decided.length, 1, 'the decision reached the tower');
  await approve.click({ force: true });              // aria-disabled: it takes the click, and decides nothing
  await page.waitForTimeout(400);
  assert.equal(sent.length, 1, 'the second press sent nothing');
  assert.equal(await card(page, 'ans-p1').locator('.approval-gone').count(), 0, 'nothing says it was not delivered');
  release();
  fx.holdBoard = null;
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-p1"]'));
  // Decided the same way elsewhere first (by `page` in another tab, say), then pressed here: decided the same way.
  const fx2 = await open(ctx, app, { kinds: ['plan'] });
  await unfold(fx2.page);
  await ready(fx2.page, 'ans-p1');
  assert.equal((await fx2.decideElsewhere('ans-p1', { decision: 'approve', shownLength: PLAN.length })).status, 200);
  await card(fx2.page, 'ans-p1').locator('.btn.is-primary').click();
  assert.equal(await goneText(fx2.page, 'ans-p1'), `${t('ans.gone.same')} ${t('pg.ap.by', { by: 'page' })}`);
  assert.ok(!(await goneText(fx2.page, 'ans-p1')).includes(t('approval.gone')), 'never "not delivered"');
  // Answered differently elsewhere, then answered here: the 409 says only "answer", so this answer was not delivered (NF1).
  const fx3 = await open(ctx, app, { kinds: ['question'] });
  await unfold(fx3.page);
  await ready(fx3.page, 'ans-q1');
  const q = card(fx3.page, 'ans-q1');
  assert.equal((await fx3.decideElsewhere('ans-q1', { decision: 'answer', shownLength: QTEXT.length, picks: [{ options: [1], other: null }, { options: [2], other: null }] })).status, 200);
  await q.locator('fieldset:nth-of-type(1) input[type="radio"]').first().check();
  await q.locator('fieldset:nth-of-type(2) input[type="checkbox"]').first().check();
  await q.locator('.btn.is-primary').click();
  const told = await goneText(fx3.page, 'ans-q1');
  assert.ok(told.startsWith(t('approval.gone')), `not delivered: ${told}`);
  assert.ok(!told.includes(t('ans.gone.same')), 'never "decided the same way"');
  assert.deepEqual([...fx.seen.problems, ...fx2.seen.problems, ...fx3.seen.problems].filter((p) => !p.includes('409')), []);
});

test('a card the person decided never stays as one that left without their decision, when the board drops its request before the decision\'s answer arrives (NF2)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { kinds: ['question'] });
  const { page } = fx;
  await unfold(page);
  await ready(page, 'ans-q1');
  const q = card(page, 'ans-q1');
  await q.locator('fieldset:nth-of-type(1) input[type="radio"]').first().check();
  await q.locator('fieldset:nth-of-type(2) input[type="checkbox"]').first().check();
  let release;
  fx.answerLate = new Promise((resolve) => { release = resolve; });
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview' && !fx.waiting.has('ans-q1'));
  await q.locator('.btn.is-primary').click();
  await reread;
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.approval[data-approval="ans-q1"] .approval-gone').count(), 0, 'never "no longer waiting… stays here until you close it"');
  release();
  fx.answerLate = null;
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-q1"]'));
  assert.equal(fx.decided.length, 1, 'the answer reached the tower');
  assert.deepEqual(fx.seen.problems, []);
});

test('a card whose request leaves for another reason while its decision is in flight stays where it is, with what was written there, and says how it ended once the decision comes back: refused by the tower (409), or failed — never claiming a failed decision was not delivered (N1, N3)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { kinds: ['plan', 'permission'] });
  const { page } = fx;
  await unfold(page);
  for (const id of ['ans-p1', 'ans-r1']) await ready(page, id);
  const FEEDBACK = 'my feedback to copy';
  const p = card(page, 'ans-p1');
  await p.locator('.ans-note').fill(FEEDBACK);
  const order = () => page.evaluate(() => [...document.querySelectorAll('.dock .approval[data-approval]')].map((c) => c.dataset.approval));
  let release;
  fx.answerLate = new Promise((resolve) => { release = resolve; });
  fx.leaveWhileSent = { id: 'ans-p1', note: 'timeout' };
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview' && !fx.waiting.has('ans-p1'));
  await p.locator('.btn.is-deny').click();
  await reread;
  await page.waitForTimeout(400);
  assert.deepEqual(await order(), ['ans-p1', 'ans-r1'], 'while its decision is out, the card stays where it was');
  assert.equal(await p.locator('.approval-gone').count(), 0, 'and says nothing yet');
  assert.equal(await p.locator('.ans-note').inputValue(), FEEDBACK);
  release();
  fx.answerLate = null;
  const told = await goneText(page, 'ans-p1');
  assert.ok(told.startsWith(t('approval.gone')), `the 409: not delivered — ${told}`);
  assert.deepEqual(await order(), ['ans-p1', 'ans-r1'], 'in place');
  assert.equal(await p.locator('.ans-note').inputValue(), FEEDBACK, 'what was written stays to copy');
  // A question with its picks; the request leaves while the answer is out, and the answer fails (503): still kept.
  const fx2 = await open(ctx, app, { kinds: ['question'] });
  await unfold(fx2.page);
  await ready(fx2.page, 'ans-q1');
  const q = card(fx2.page, 'ans-q1');
  await q.locator('fieldset:nth-of-type(1) input[type="radio"]').first().check();
  await q.locator('fieldset:nth-of-type(2) input[type="checkbox"]').first().check();
  let release2;
  fx2.answerLate = new Promise((resolve) => { release2 = resolve; });
  fx2.leaveWhileSent = { id: 'ans-q1', note: 'timeout', status: 503 };
  const reread2 = fx2.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview' && !fx2.waiting.has('ans-q1'));
  // The band asks the tower's record of the card it holds as left, while the answer is still out.
  const recorded = fx2.page.waitForResponse(async (r) => new URL(r.url()).pathname === '/api/approvals' && r.request().method() === 'GET'
    && ((await r.json().catch(() => null))?.decided ?? []).some((d) => d.id === 'ans-q1'));
  await q.locator('.btn.is-primary').click();
  await reread2;
  await recorded;
  await fx2.page.waitForTimeout(200);
  assert.equal(await q.count(), 1, 'kept while the answer is out');
  // The answer fails; the tower's list is held, so only what the band already knew can be said.
  let releaseList;
  fx2.holdList = new Promise((resolve) => { releaseList = resolve; });
  release2();
  fx2.answerLate = null;
  // A failure says nothing of whether the answer arrived (N3): no longer waiting, kept, and what the tower's record says —
  // known already, so said at once, not after another round (T1).
  const failed = await goneText(fx2.page, 'ans-q1');
  releaseList();
  fx2.holdList = null;
  assert.ok(failed.startsWith(t('ans.gone.left')) && !failed.includes(t('approval.gone')), `failed after it left: ${failed}`);
  assert.ok(failed.includes(t('approval.was.withdrawn.question')), `what it came to, at once: ${failed}`);
  assert.ok(await q.locator('.ans-q input[type="radio"]:checked').count() === 1, 'the picks stay');
  // The tower took the answer, but its answer was lost (503): never "not delivered" — the record says it was answered here.
  const fx3 = await open(ctx, app, { kinds: ['question'] });
  await unfold(fx3.page);
  await ready(fx3.page, 'ans-q1');
  const q3 = card(fx3.page, 'ans-q1');
  await q3.locator('fieldset:nth-of-type(1) input[type="radio"]').first().check();
  await q3.locator('fieldset:nth-of-type(2) input[type="checkbox"]').first().check();
  let release3;
  fx3.answerLate = new Promise((resolve) => { release3 = resolve; });
  fx3.failAfterTake = { id: 'ans-q1', status: 503 };
  const reread3 = fx3.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview' && !fx3.waiting.has('ans-q1'));
  await q3.locator('.btn.is-primary').click();
  await reread3;
  release3();
  fx3.answerLate = null;
  // What it came to arrives with the tower's record; the head never says it was not delivered meanwhile.
  await fx3.page.waitForFunction(([x, by]) => document.querySelector(`.approval[data-approval="${x}"] .approval-gone p`)?.textContent.includes(by), ['ans-q1', t('pg.ap.by', { by: 'page' })]);
  const lost = await goneText(fx3.page, 'ans-q1');
  assert.equal(fx3.decided.length, 1, 'the tower took it');
  assert.ok(lost.startsWith(t('ans.gone.left')) && !lost.includes(t('approval.gone')), `never "not delivered": ${lost}`);
  assert.ok(lost.includes(t('pg.ap.by', { by: 'page' })), `the record's account: ${lost}`);
  assert.deepEqual([...fx.seen.problems, ...fx2.seen.problems, ...fx3.seen.problems].filter((x) => !x.includes('409') && !x.includes('503')), []);
});

test('a decision the tower refused (503) can be sent again from the same card, and is delivered (N2)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { kinds: ['plan'] });
  const { page } = fx;
  await unfold(page);
  await ready(page, 'ans-p1');
  fx.refuseNext = { status: 503, json: { error: 'restarting' } };
  await card(page, 'ans-p1').locator('.btn.is-primary').click();
  await card(page, 'ans-p1').locator('.form-error').waitFor();
  await ready(page, 'ans-p1');
  await card(page, 'ans-p1').locator('.btn.is-primary').click();
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-p1"]'));
  assert.deepEqual(fx.sent.map((x) => x.decision), ['approve', 'approve'], 'sent again');
  assert.equal(fx.decided.length, 1, 'and delivered');
  assert.deepEqual(fx.seen.problems.filter((x) => !x.includes('503')), []);
});

test('the focus never falls to nothing on the band (V3C-6): a question answered from the keyboard gives it to the next card\'s first control, and Tab goes on to that card\'s decision; a card that stopped waiting under a press gives it to its Close, and closed, to the next card; a row past five opened takes it into its card; the last card leaving gives it to the pane below the band (NF3)', { timeout: 120_000 }, async (ctx) => {
  setLang('ko');
  const app = await tower(ctx);
  const fx = await open(ctx, app, { viewport: { width: 1440, height: 1400 } });
  const { page } = fx;
  await unfold(page);
  for (const id of ['ans-q1', 'ans-p1', 'ans-r1']) await ready(page, id);
  const focus = () => page.evaluate(() => { const el = document.activeElement; return { card: el?.closest?.('.approval')?.dataset.approval ?? null, what: el === document.body ? 'body' : `${el?.tagName.toLowerCase()}.${[...(el?.classList ?? [])].join('.')}` }; });
  // The question from the keyboard: a choice in each group, then Send with Enter.
  await card(page, 'ans-q1').locator('fieldset:nth-of-type(1) input[type="radio"]').first().focus();
  await page.keyboard.press('Space');
  await card(page, 'ans-q1').locator('fieldset:nth-of-type(2) input[type="checkbox"]').first().focus();
  await page.keyboard.press('Space');
  await card(page, 'ans-q1').locator('.btn.is-primary').focus();
  await page.waitForFunction(() => document.querySelector('.approval[data-approval="ans-q1"] .btn.is-primary')?.getAttribute('aria-disabled') !== 'true');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-q1"]'));
  await page.waitForFunction(() => document.activeElement !== document.body);
  assert.deepEqual(await focus(), { card: 'ans-p1', what: 'pre.plan' }, 'the next card\'s first control: the plan, to be read');
  await page.keyboard.press('Tab');
  assert.deepEqual(await focus(), { card: 'ans-p1', what: 'button.btn.is-primary' }, 'Tab goes on to its decision');
  // The plan stops waiting while its Reject is pressed: the card says so, and its Close takes the focus.
  // (The board drops it when it is next read — held until the card has said so.)
  let release;
  fx.holdBoard = new Promise((resolve) => { release = resolve; });
  fx.withdraw('ans-p1', 'timeout');
  fx.waiting.delete('ans-p1');
  await ready(page, 'ans-p1');                       // the card moved up when the question left: its moment again
  await card(page, 'ans-p1').locator('.btn.is-deny').focus();
  await page.keyboard.press('Enter');
  await card(page, 'ans-p1').locator('.approval-gone').waitFor();
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview');
  fx.holdBoard = null;
  release();
  await reread;
  await page.waitForFunction(() => document.activeElement?.closest?.('.approval-gone') !== null);
  assert.deepEqual(await focus(), { card: 'ans-p1', what: 'button.btn.is-small' }, 'its Close');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval="ans-p1"]'));
  await page.waitForFunction(() => document.activeElement !== document.body);
  assert.deepEqual(await focus(), { card: 'ans-r1', what: 'pre.cmd' }, 'closed, the next card');
  assert.deepEqual(fx.seen.problems.filter((p) => !p.includes('409')), []);

  // A row past five, opened from the keyboard: its card takes the focus.
  const app2 = await tower(ctx);
  for (const command of [PUSH, `${PUSH} --tags`, `${PUSH} --all`]) gate(app2, command);
  app2.desk.requestApproval({ sessionId: ID(3), tool: 'Bash', command: 'git push --force origin hotfix', segment: 'git push --force origin hotfix', rule: 'force-push', why: '', cwd: '/work/write' });
  const fx2 = await open(ctx, app2);
  await unfold(fx2.page);
  await fx2.page.waitForFunction(() => document.querySelectorAll('.approval-rows .approval-row').length === 2);
  await fx2.page.locator('.approval-row[data-approval="ans-p1"] button').focus();
  await fx2.page.keyboard.press('Enter');
  await card(fx2.page, 'ans-p1').waitFor();
  await fx2.page.waitForFunction(() => document.activeElement?.closest?.('.approval')?.dataset.approval === 'ans-p1');
  assert.equal((await fx2.page.evaluate(() => document.activeElement.tagName)).toLowerCase(), 'pre', 'into the opened card, at what is to be read');
  assert.deepEqual(fx2.seen.problems, []);

  // The last request answered from the keyboard: the band goes with it, and the focus goes to the pane it stood above (NF3).
  const fx3 = await open(ctx, await tower(ctx), { kinds: ['question'] });
  await unfold(fx3.page);
  await ready(fx3.page, 'ans-q1');
  const last = card(fx3.page, 'ans-q1');
  await last.locator('fieldset:nth-of-type(1) input[type="radio"]').first().focus();
  await fx3.page.keyboard.press('Space');
  await last.locator('fieldset:nth-of-type(2) input[type="checkbox"]').first().focus();
  await fx3.page.keyboard.press('Space');
  await last.locator('.btn.is-primary').focus();
  await fx3.page.waitForFunction(() => document.querySelector('.approval[data-approval="ans-q1"] .btn.is-primary')?.getAttribute('aria-disabled') !== 'true');
  await fx3.page.keyboard.press('Enter');
  await fx3.page.waitForFunction(() => !document.querySelector('.dock'));
  await fx3.page.waitForFunction(() => document.activeElement !== document.body, null, { timeout: 3_000 }).catch(() => {});
  assert.equal(await fx3.page.evaluate(() => (document.activeElement === document.body ? 'body' : document.activeElement?.matches('main.deck-pane') ? 'pane' : document.activeElement?.tagName)), 'pane', 'never to nothing: the pane');
  assert.deepEqual(fx3.seen.problems, []);
});
