// End-to-end: the approval band as it shrinks. From 1200 px a request whose whole command fits one line is one row
// of at most 72 px; the overview carries only the head of each command and the card asks for the whole; Allow waits
// until the whole command is on the card and has been there 0.8 s (D19), and says how much was shown; more than five
// requests are five cards and a row each; a request given back to the open session's terminal leaves a trace; a
// decision that came too late says what had become of the request; Allow says what it does as the hook filed the
// request. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runTower } from '../../src/cli/tower.js';
import { handleHook } from '../../src/hooks/hook.js';
import { t as word, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

/** The id of the n-th demo session (see src/demo/scenarios.js). */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;
const PUSH = { sessionId: DEMO(4), command: 'git push --force origin main', rule: 'force-push', cwd: '/work/infra' };

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** A demo tower with nothing waiting at the gate, stopped when the test ends. */
async function start(t) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  for (const a of app.desk.pendingApprovals()) app.desk.withdrawApproval(a.id, 'test');
  return app;
}

/** A page that records every decision it sends (the body as sent) and when, by its own clock, Allow became ready. */
async function open(t, url, { prepare, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.addInitScript(() => {
    window.__sent = [];
    const send = window.fetch;
    window.__at = {};
    window.fetch = (...args) => {
      const asks = String(args[0]).startsWith('api/approvals/');
      if (asks && args[1]?.method === 'POST') window.__sent.push({ url: String(args[0]), body: JSON.parse(args[1].body) });
      // When the whole command came back to the page: nothing drawn from it can be earlier.
      if (asks && (args[1]?.method ?? 'GET') === 'GET') return send(...args).then((r) => { if (r.ok && !('arrived' in window.__at)) window.__at.arrived = performance.now(); return r; });
      return send(...args);
    };
    // When the card's command element first held the whole command, and when its Allow first stopped saying it was not ready.
    new MutationObserver(() => {
      const card = document.querySelector('.approval[data-approval]');
      if (!card) return;
      const now = performance.now();
      const cmd = card.querySelector('.cmd');
      const allow = card.querySelector('.btn.is-primary');
      if (window.__want && cmd && cmd.textContent.length >= window.__want && !('whole' in window.__at)) window.__at.whole = now;
      if (allow && allow.getAttribute('aria-disabled') !== 'true' && !allow.disabled && !('ready' in window.__at)) window.__at.ready = now;
    }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  if (prepare) await prepare(page);
  await page.goto(url);
  await waitOrTell(page, '.strip', seen);
  return { page, context, problems: seen.problems };
}

/** Files a request the way the hook endpoint does, and tells open pages. */
function ask(app, request) {
  const a = app.desk.requestApproval({ tool: 'Bash', segment: request.command, why: '', ...request });
  app.tower.broadcast('approval', { id: a.id, sessionId: a.sessionId });
  app.tower.broadcast('change', { ids: [a.sessionId] });
  return a;
}
function withdraw(app, a, why = 'test') {
  app.desk.withdrawApproval(a.id, why);
  app.tower.broadcast('change', { ids: [a.sessionId] });
}

async function deck(page, id) {
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForFunction((sid) => document.querySelector('.flow')?.dataset.flow === sid, id);
}
const ready = (page, a) => page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary:not([disabled]):not([aria-disabled="true"])`).waitFor();
const sent = (page) => page.evaluate(() => window.__sent);
const centre = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/**
 * Whether a console error is the refusal a test makes on purpose: Chromium's words for a load answered with `status`, and
 * the path page-watch names it by. Any other error on the page, on any other path or with any other status, is a problem.
 */
const refusal = (problem, status, pathname) => problem.startsWith(`Failed to load resource: the server responded with a status of ${status} (`)
  && problem.endsWith(`) (${pathname})`);

// ── one row ─────────────────────────────────────────────────────────────────────────────────────

test('from 1200 px a request whose whole command fits one line is one row of at most 72 px; below 1200, or longer than the row, or over more lines, it is the card', async (t) => {
  const app = await start(t);
  const sizes = [[1920, 1080, true], [1440, 900, true], [1200, 800, true], [1199, 800, false], [1024, 768, false]];
  for (const [width, height, row] of sizes) {
    const { page, problems } = await open(t, app.url, { viewport: { width, height } });
    await deck(page, DEMO(3));
    const a = ask(app, PUSH);
    await ready(page, a);
    const band = await page.locator('.dock').boundingBox();
    const what = `${width}: ${Math.round(band.height)} px`;
    assert.equal(await page.locator('.dock.is-row .approval.is-compact').count(), row ? 1 : 0, what);
    if (row) {
      assert.ok(band.height <= 72, `one row: ${what}`);
      assert.match(await page.locator('.approval.is-compact .cmd').innerText(), /^git push --force origin main$/);
      assert.match(await page.locator('.approval.is-compact').innerText(), /ci-flake · infra/, 'whose request it is: its label, then its project (UI-7)');
    } else assert.ok(band.height > 72, `the card: ${what}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `no sideways scroll at ${width}`);
    withdraw(app, a);
    await page.waitForFunction(() => !document.querySelector('.approval'));
    assert.deepEqual(problems, []);
  }

  const { page } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  // One line, but longer than the row: it does not fit, so it is the card, where all of it can be read.
  const wide = ask(app, { ...PUSH, command: `curl -fsSL https://example.com/install.sh -o /tmp/i.sh && bash /tmp/i.sh --prefix /opt/tools --with-${'x'.repeat(120)}` });
  await ready(page, wide);
  assert.equal(await page.locator('.approval.is-compact').count(), 0, 'a line wider than the row is the card');
  assert.match(await page.locator(`.approval[data-approval="${wide.id}"] .cmd`).innerText(), new RegExp(`--with-x{120}$`));
  withdraw(app, wide);
  await page.waitForFunction(() => !document.querySelector('.approval'));
  const lines = ask(app, { ...PUSH, command: 'git fetch origin\ngit push --force origin main' });
  await ready(page, lines);
  assert.equal(await page.locator('.approval.is-compact').count(), 0, 'two lines are the card');
});

// ── the whole command, then 0.8 s ───────────────────────────────────────────────────────────────

test('Allow waits until the whole command has come and has been on the card 0.8 s; a press before that decides nothing; the decision says how much was shown', async (t) => {
  const app = await start(t);
  const command = `npm run release -- --tag next \\\n${Array.from({ length: 30 }, (_, i) => `  --include packages/p${i}`).join(' \\\n')}`;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { page, problems } = await open(t, app.url, {
    prepare: (p) => p.route('**/api/approvals/*', async (route) => {
      if (route.request().method() === 'GET') await held;
      await route.continue();
    }),
  });
  await page.evaluate((n) => { window.__want = n; }, command.length);
  const a = ask(app, { ...PUSH, command });
  const allow = page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary`);
  await allow.waitFor();
  assert.match(await page.locator(`.approval[data-approval="${a.id}"]`).innerText(), /불러오는 중|가져오는 중|…/, 'the card says the rest is on its way');
  await page.waitForTimeout(1500);                               // far longer than 0.8 s: what is missing is the command
  assert.equal(await allow.getAttribute('aria-disabled'), 'true', 'not ready while only the head is there');
  await allow.click({ force: true });
  assert.deepEqual(await sent(page), [], 'the press decided nothing');

  release();
  await ready(page, a);
  const at = await page.evaluate(() => window.__at);
  assert.ok(Number.isFinite(at.arrived) && Number.isFinite(at.whole) && Number.isFinite(at.ready), JSON.stringify(at));
  // The observer sees the drawing a little after it happened, so the 0.8 s is measured from the answer's arrival, which comes before it.
  assert.ok(at.arrived <= at.whole && at.whole < at.ready, `came, drawn, then ready: ${JSON.stringify(at)}`);
  assert.ok(at.ready - at.arrived >= 800, `ready ${Math.round(at.ready - at.arrived)} ms after the whole command came`);
  assert.ok(at.ready - at.whole < 3000, `and not much later (${Math.round(at.ready - at.whole)} ms)`);
  // The page notes the decision as it sends it; the desk has it once the answer is back.
  const answered = page.waitForResponse((r) => r.url().includes(`/api/approvals/${a.id}`) && r.request().method() === 'POST');
  await allow.click();
  assert.equal((await answered).status(), 200);
  const [decision] = await sent(page);
  assert.deepEqual([decision.body.decision, decision.body.shownLength], ['allow', command.length], 'all of it was shown, and the page says so');
  assert.equal(app.desk.approvals.get(a.id).decision, 'allow');
  assert.deepEqual(problems, []);
});

test('the whole command that could not be had is asked for again, with Allow off meanwhile; once it comes, Allow waits its 0.8 s', async (t) => {
  const app = await start(t);
  const command = 'git push --force origin main && git push --force origin release';
  let fails = 2;
  const asked = [];
  const { page, problems } = await open(t, app.url, {
    prepare: (p) => p.route('**/api/approvals/*', async (route) => {
      if (route.request().method() === 'GET') {
        asked.push(Date.now());
        if (fails > 0) { fails -= 1; await route.fulfill({ status: 503, json: { error: 'tower busy' } }); return; }
      }
      await route.continue();
    }),
  });
  const a = ask(app, { ...PUSH, command });
  const allow = page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary`);
  await allow.waitFor();
  await page.waitForFunction(() => /받지 못했습니다/.test(document.querySelector('.approval')?.innerText ?? ''));
  assert.equal(await allow.getAttribute('aria-disabled'), 'true', 'closed while the command is missing');
  await allow.click({ force: true });
  assert.deepEqual(await sent(page), [], 'the press decided nothing');
  // No reload: the card asks again, later each time, and Allow comes once the whole command is on it.
  await ready(page, a);
  assert.equal(asked.length, 3, 'asked three times');
  assert.ok(asked[2] - asked[1] > asked[1] - asked[0], `each wait longer than the one before: ${asked[1] - asked[0]}, ${asked[2] - asked[1]} ms`);
  const answered = page.waitForResponse((r) => r.url().includes(`/api/approvals/${a.id}`) && r.request().method() === 'POST');
  await allow.click();
  assert.equal((await answered).status(), 200);
  assert.deepEqual((await sent(page)).map((x) => [x.body.decision, x.body.shownLength]), [['allow', command.length]]);
  // The two refusals of the whole command, and nothing else.
  assert.deepEqual(problems.map((p) => refusal(p, 503, `/api/approvals/${a.id}`)), [true, true], problems.join('\n'));
});

test('in the one-line row too: a request that lands under a resting pointer is not allowed by the click already on its way', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  await deck(page, DEMO(3));
  // Where Allow will be: the same request, once, put away again.
  const first = ask(app, PUSH);
  await ready(page, first);
  assert.equal(await page.locator('.approval.is-compact').count(), 1);
  const spot = centre(await page.locator(`.approval[data-approval="${first.id}"] .btn.is-primary`).boundingBox());
  withdraw(app, first);
  await page.waitForFunction(() => !document.querySelector('.approval'));

  await page.mouse.move(spot.x, spot.y);
  const a = ask(app, PUSH);
  await page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary`).waitFor();
  const under = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.btn')?.className ?? '', spot);
  assert.match(under, /is-primary/, 'Allow came to rest under the pointer');
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(1200);
  assert.deepEqual(await sent(page), [], 'the click that was on its way decided nothing');
  assert.equal(app.desk.approvals.get(a.id).decision, null);
  await ready(page, a);
  const answered = page.waitForResponse((r) => r.url().includes(`/api/approvals/${a.id}`) && r.request().method() === 'POST');
  await page.mouse.click(spot.x, spot.y);
  assert.equal((await answered).status(), 200);
  assert.equal((await sent(page)).length, 1);
  assert.equal(app.desk.approvals.get(a.id).decision, 'allow');
  assert.deepEqual(problems, []);
});

// ── what the overview carries ───────────────────────────────────────────────────────────────────

test('a 60,000-character request keeps the overview under 50 KB: the card asks for the whole command and shows all of it', async (t) => {
  const app = await start(t);
  const command = `python3 - <<'EOF'\n${'print("' + 'x'.repeat(70) + '")\n'.repeat(1)}${'# '.padEnd(78, '=')}\n`.padEnd(60_000, 'y');
  assert.equal(command.length, 60_000);
  const sizes = [];
  const { page, problems } = await open(t, app.url, {
    prepare: (p) => p.on('response', async (r) => { if (new URL(r.url()).pathname === '/api/overview') sizes.push((await r.body()).length); }),
  });
  await page.evaluate((n) => { window.__want = n; }, command.length);
  const a = ask(app, { ...PUSH, command });
  await ready(page, a);
  await page.waitForTimeout(300);
  assert.ok(sizes.length >= 2, `the overview was read again (${sizes.length})`);
  assert.ok(sizes.every((n) => n < 50_000), `every overview under 50 KB: ${sizes.join(', ')}`);
  const direct = await (await fetch(`${app.base}/api/overview`, { headers: { 'x-centaur-token': app.token } })).text();
  assert.ok(Buffer.byteLength(direct) < 50_000, `${Buffer.byteLength(direct)} bytes`);
  assert.ok(!direct.includes('y'.repeat(300)), 'the overview carries the head, not the command');
  assert.equal(await page.locator(`.approval[data-approval="${a.id}"] .cmd`).evaluate((el) => el.textContent.length), command.length, 'the card shows all of it');
  assert.deepEqual(problems, []);
});

// ── many requests ───────────────────────────────────────────────────────────────────────────────

test('more than five requests: five cards and one row for each of the rest, each with its clock; a row opens as a card', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  const asked = [ask(app, { ...PUSH, sessionId: DEMO(1) })];
  await ready(page, asked[0]);
  for (let i = 2; i <= 7; i += 1) asked.push(ask(app, { ...PUSH, sessionId: DEMO(i), command: `git push --force origin feature-${i}` }));
  await page.waitForFunction(() => document.querySelectorAll('.approval-row').length === 2);
  assert.equal(await page.locator('.dock .approval[data-approval]').count(), 5);
  const rows = await page.locator('.approval-row').evaluateAll((els) => els.map((el) => el.dataset.approval));
  assert.deepEqual(rows, asked.slice(5).map((a) => a.id), 'the last two to come are rows');
  for (const id of rows) assert.match(await page.locator(`.approval-row[data-approval="${id}"] .approval-clock`).innerText(), /^\d+:\d\d 남음$/);
  assert.match(await page.locator('.approval-rows').getAttribute('aria-label'), /그 밖의 요청 2개/);
  await page.click(`.approval-row[data-approval="${rows[0]}"] button`);
  await page.waitForSelector(`.dock .approval[data-approval="${rows[0]}"]`);
  assert.equal(await page.locator('.approval-row').count(), 1);
  assert.deepEqual(problems, []);
});

test('the clock counts down to the deadline, in hours when it is that far', async (t) => {
  const app = await start(t);
  const { page } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  const a = ask(app, { ...PUSH, timeoutSec: 24 * 3600 });
  await ready(page, a);
  assert.match(await page.locator(`.approval[data-approval="${a.id}"] .approval-clock`).innerText(), /^2[34]:\d\d:\d\d 남음$/);
  const b = ask(app, { ...PUSH, sessionId: DEMO(2), timeoutSec: 90 });
  await ready(page, b);
  assert.match(await page.locator(`.approval[data-approval="${b.id}"] .approval-clock`).innerText(), /^1:[23]\d 남음$/);
});

// ── given back, decided elsewhere ───────────────────────────────────────────────────────────────

test('a request the gate gave back to the open session\'s terminal stays in the band with its reason, for that session only, until put away', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  await deck(page, DEMO(4));
  const a = ask(app, PUSH);
  await ready(page, a);
  withdraw(app, a, 'timeout');
  const trace = page.locator(`.dock-back[data-gave-back="${a.id}"]`);
  await trace.waitFor();
  assert.match(await trace.innerText(), /터미널로 돌아간 요청[\s\S]*git push --force origin main[\s\S]*훅이 기다리다 시간이 다 됨/);
  assert.equal(await page.locator('.approval').count(), 0, 'nothing to decide any more');
  await deck(page, DEMO(3));
  await page.waitForFunction(() => !document.querySelector('.dock-back'));
  await deck(page, DEMO(4));
  await trace.waitFor();
  await trace.locator('button').click();
  await page.waitForFunction(() => !document.querySelector('.dock-back'));
  assert.deepEqual(problems, []);
});

test('a decision that came too late says it was not delivered, and what had become of the request and by whom', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  const a = ask(app, PUSH);
  await ready(page, a);
  app.desk.decideApproval(a.id, 'deny', 'no', { by: 'cockpit' });   // decided in the terminal; the page has not heard yet
  await page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary`).click();
  const gone = page.locator(`.approval[data-approval="${a.id}"] .approval-gone`);
  await gone.waitFor();
  assert.match(await gone.innerText(), /방금 누른 결정은 전달되지 않았습니다[\s\S]*이미 거부로 결정돼 있었습니다[\s\S]*\(cockpit\)/);
  assert.doesNotMatch(await gone.innerText(), /not_pending/, 'never a code');
  assert.equal(app.desk.approvals.get(a.id).decision, 'deny', 'the terminal\'s decision stands');
  // The tower's refusal of the late decision, and nothing else.
  assert.deepEqual(problems.map((p) => refusal(p, 409, `/api/approvals/${a.id}`)), [true], problems.join('\n'));
});

// ── what Allow does ─────────────────────────────────────────────────────────────────────────────

test('Allow says what it does as the hook filed the request: under gate.approveGrants it also skips Claude Code\'s own check, and the page never says otherwise', async (t) => {
  const app = await start(t);
  setLang('ko');
  const [GRANTS, RESTRICT] = [word('arm.grants'), word('approval.restrict')];
  const policy = (on) => fs.writeFileSync(app.state.configFile(), JSON.stringify({ gate: { approveGrants: on } }));
  /** The real gate, as Claude Code runs it at PreToolUse: it files the request under the policy it reads now. */
  const gate = (command) => handleHook({ session_id: PUSH.sessionId, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: PUSH.cwd }, { state: app.state });
  const known = new Set();
  /** The request the hook just filed, once the page shows it: the page hears of it on its own time. */
  const filed = async () => {
    const shown = await page.waitForFunction((seen) => [...document.querySelectorAll('.approval[data-approval]')].map((el) => el.dataset.approval).find((id) => !seen.includes(id)), [...known]);
    const id = await shown.jsonValue();
    known.add(id);
    return app.desk.approvals.get(id);
  };
  const says = async (a) => {
    const card = page.locator(`.approval[data-approval="${a.id}"]`);
    return card.locator('.approval-restrict').count().then(async (n) => (n ? card.locator('.approval-restrict').innerText() : card.locator('.btn.is-primary').getAttribute('title')));
  };
  const allow = (a) => page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary`).click();
  const TWO_LINES = 'git fetch origin\ngit push --force origin main';

  policy(true);
  let watching;
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 }, prepare: (p) => { watching = p.waitForResponse((r) => r.url().endsWith('/api/presence') && r.ok()); } });
  await watching;                                                  // the gate files a request only while someone watches
  // Filed under approveGrants: the one-line row's Allow and the card's line say it skips Claude Code's own check, and it does.
  let hook = gate(PUSH.command);
  let a = await filed();
  await ready(page, a);
  assert.equal(await page.locator(`.approval.is-compact[data-approval="${a.id}"]`).count(), 1, 'the one-line row');
  assert.equal(await says(a), GRANTS);
  await allow(a);
  assert.equal((await hook)?.hookSpecificOutput?.permissionDecision, 'allow', 'what the page said is what allow did');
  hook = gate(TWO_LINES);
  a = await filed();
  await ready(page, a);
  assert.equal(await page.locator(`.approval:not(.is-compact)[data-approval="${a.id}"] .approval-restrict`).innerText(), GRANTS, 'the card');
  app.desk.decideApproval(a.id, 'deny', 'test');
  await hook;
  // A request that does not say (filed by an older hook) is worded from the policy the page last read.
  a = ask(app, PUSH);
  known.add(a.id);
  await ready(page, a);
  assert.equal(await says(a), GRANTS);
  withdraw(app, a);

  // The policy turned off after the page read it: a request filed now says allow leaves Claude Code's rules in force, and so it does.
  policy(false);
  hook = gate(PUSH.command);
  a = await filed();
  await ready(page, a);
  assert.equal(await says(a), RESTRICT, 'the request says so, not the policy the page read before');
  await allow(a);
  assert.equal(await hook, null, 'allow only lifted the brake (D7)');
  hook = gate(TWO_LINES);
  a = await filed();
  await ready(page, a);
  assert.equal(await page.locator(`.approval[data-approval="${a.id}"] .approval-restrict`).innerText(), RESTRICT);
  app.desk.decideApproval(a.id, 'deny', 'test');
  await hook;
  assert.deepEqual(problems, []);
});
