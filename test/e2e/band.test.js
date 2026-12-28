// End-to-end: the approval band as it shrinks. From 1280 px a request whose whole command fits one line is one row
// of at most 72 px; in a laptop window the first card's buttons are on screen without scrolling, whatever it asks, and
// nowhere without the command they decide on; the overview carries only the head of each command and the card asks for
// the whole; Allow waits until the whole command is on the card and has been there 0.8 s (D19), and says how much was shown; more than five
// requests are five cards and a row each; a request given back to the open session's terminal leaves a trace, and one the
// gate stepped aside from because nobody watched leaves one that names it as not decided at the tower; a
// decision that came too late says what had become of the request; Allow says what it does as the hook filed the
// request. In the band Allow and Deny are of one weight, and the card says the session's north star with where it came
// from — on the line that names the whole command, after its words, or in the one-line row after the command on its
// line, so that it adds no height, at a narrow width too — never a pin the human has not confirmed nor a headless session's
// first prompt (D81), and with its hidden characters shown as marks. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runTower } from '../../src/cli/tower.js';
import { handleHook } from '../../src/hooks/hook.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { tmpDir } from '../helpers.js';
import { t as word, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';
import { clockTo, holdClock, passUntil, runClock, withClock } from './clock.js';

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

test('from 1280 px a request whose whole command fits one line is one row of at most 72 px, its session\'s north star after the command on its line; below 1280 (K12), or longer than the row, or over more lines, it is the card', async (t) => {
  const app = await start(t);
  const sizes = [[1920, 1080, true], [1440, 900, true], [1280, 800, true], [1279, 800, false], [1200, 800, false], [1199, 800, false], [1024, 768, false]];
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
      // The session's north star takes no row of its own: it is on the command's line, after the command (D81).
      const [cmd, north] = [await page.locator('.dock .cmd').boundingBox(), await page.locator('.dock .approval-north').boundingBox()];
      assert.ok(north && north.width > 0 && north.y >= cmd.y - 1 && north.y + north.height <= cmd.y + cmd.height + 1 && north.x >= cmd.x + cmd.width, `the north star on the command's line, after it: ${JSON.stringify({ cmd, north })}`);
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

test('one row becomes the card and the row again as the window crosses 1280 px, with the reason being typed and the focus where they were, and the request leaves the band from either', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  const asks = {
    'a rule with its reason': PUSH,
    'a part of the command, a reason of the hook\'s': { ...PUSH, command: 'npm test && git push --force origin main', segment: 'git push --force origin main', rule: 'own-rule', why: 'asks first' },
    'no reason': { ...PUSH, command: 'rm -rf build', rule: 'rm-rf', why: '' },
    'a session the page does not know': { ...PUSH, sessionId: '99999999-de00-4000-8000-000000000009' },
  };
  for (const [what, request] of Object.entries(asks)) for (const crossings of [[], [1100], [1100, 1440], [1100, 1440, 1100]]) {
    const a = ask(app, request);
    await page.locator(`.approval.is-compact[data-approval="${a.id}"]`).waitFor();
    await ready(page, a);
    const note = page.locator(`.approval[data-approval="${a.id}"] .approval-note`);
    await note.fill('not today');
    for (const width of crossings) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator(width < 1280 ? '.approval:not(.is-compact) h2' : '.approval.is-compact .approval-line').waitFor();
      assert.deepEqual([await note.inputValue(), await note.evaluate((el) => el === document.activeElement)], ['not today', true], `${what}, at ${width}`);
    }
    withdraw(app, a);
    await page.waitForFunction(() => !document.querySelector('.approval'), undefined, { timeout: 4000 }).catch(() => assert.fail(`the request stays on the band — ${what}, ${crossings}: ${problems}`));
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  assert.deepEqual(problems, []);
});

// ── the first card in a low window ──────────────────────────────────────────────────────────────

const LONG = `npm run release -- --tag next \\\n${Array.from({ length: 29 }, (_, i) => `  --include packages/p${i}`).join(' \\\n')}\ngit push --force-with-lease origin main`;

/** What is on screen of a card: its decision buttons, the lines of what it asks, and what its labels say of its boxes. */
const seenOf = (page, id) => page.evaluate(({ aid, sign }) => {
  const card = document.querySelector(`.approval[data-approval="${aid}"]`);
  // What cuts a box of the card off: the window, and every box around it that scrolls.
  const frame = (el) => {
    let [top, bottom] = [0, window.innerHeight];
    for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
      if (getComputedStyle(up).overflowY === 'visible') continue;
      const r = up.getBoundingClientRect();
      [top, bottom] = [Math.max(top, r.top), Math.min(bottom, r.bottom)];
    }
    return [top, bottom];
  };
  const whole = (el) => { const [top, bottom] = frame(el); const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= top - 0.5 && r.bottom <= bottom + 0.5; };
  const cut = (el) => el.scrollHeight > el.clientHeight + 1;
  const box = card.querySelector('.cmd, .plan, .ans-questions');
  const part = card.querySelector('.approval-segment');
  const s = getComputedStyle(box);
  const line = parseFloat(s.lineHeight) || 1.5 * parseFloat(s.fontSize);
  const at = box.getBoundingClientRect();
  const [top, bottom] = frame(box);
  const inside = [Math.max(top, at.top + parseFloat(s.paddingTop) + parseFloat(s.borderTopWidth)), Math.min(bottom, at.bottom - parseFloat(s.paddingBottom) - parseFloat(s.borderBottomWidth))];
  const words = document.createRange();
  words.selectNodeContents(box);
  const ask = card.querySelector('.approval-ask');
  return {
    buttons: [...card.querySelectorAll('.approval-act .btn')].map((b) => ({ word: b.textContent, whole: whole(b) })),
    under: whole(card.querySelector('.approval-restrict')),
    lines: Math.round(((inside[1] - inside[0]) / line) * 100) / 100,
    of: Math.round(words.getBoundingClientRect().height / line),
    scrolled: document.querySelector('.dock-body').scrollTop + window.scrollY,
    hidden: ask.scrollHeight - ask.clientHeight,
    over: card.querySelector('.approval-act').getBoundingClientRect().top - at.bottom,
    box: Math.round(at.height),
    cut: [cut(box), !!part && cut(part)],
    said: [card.querySelector('.approval-labeltext').textContent.includes(sign), !!part && card.querySelector('.approval-label').textContent.includes(sign)],
  };
}, { aid: id, sign: word('approval.scroll') });
/** The same once the labels say what their boxes show: they look after the drawing, a frame later, and are given a second. */
async function settledOf(page, id) {
  let at = await seenOf(page, id);
  for (let i = 0; i < 40 && String(at.said) !== String(at.cut); i += 1) { await page.waitForTimeout(25); at = await seenOf(page, id); }
  return at;
}
/** Tells the page of a request filed at the desk and waits until its card holds the whole of it. */
async function drawnWhole(app, page, a) {
  app.tower.broadcast('approval', { id: a.id, sessionId: a.sessionId });
  app.tower.broadcast('change', { ids: [a.sessionId] });
  await page.locator('.dock-head').waitFor();
  if (await page.locator('.dock-head').getAttribute('aria-expanded') !== 'true') await page.locator('.dock-head').click();
  await page.waitForFunction((id) => { const c = document.querySelector(`.approval[data-approval="${id}"]`); return !!c && !c.querySelector('.approval-wait'); }, a.id);
}

test('in a laptop window the first card\'s decision buttons are whole on screen without scrolling, for every kind of card, a short and a long request alike, with at least three lines of what is asked in its box; a card below it stands as it is; on a phone too', { timeout: 180_000 }, async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1366, height: 633 } });
  const push = 'git push --force-with-lease origin main';
  const commit = `git add -A && git commit -m "$(cat <<'EOF'\nFix the login redirect loop\n\n- keep the return address in the session\n- drop the second redirect\n- add a test for the expired cookie\nEOF\n)" && ${push}`;
  assert.equal(LONG.split('\n').length, 31);
  const questions = (n) => Array.from({ length: n }, (_, i) => ({ question: `Question ${i}: what is to be done about it?`, header: `H${i}`, multiSelect: i % 2 === 1,
    options: Array.from({ length: 4 }, (_x, j) => ({ label: `Option ${j}`, description: `what option ${j} does` })) }));
  let call = 0;
  const answer = (o) => app.desk.requestAnswer({ sessionId: DEMO(4), cwd: '/work/infra', toolUseId: `toolu_low${call += 1}`, ...o });
  const asks = {
    'gate, a commit and a push': () => ask(app, { ...PUSH, command: commit, segment: push }),
    'gate, 31 lines': () => ask(app, { ...PUSH, command: LONG, segment: push }),
    'gate, most of it matched': () => ask(app, { ...PUSH, command: LONG, segment: LONG.slice(LONG.indexOf('\n') + 1) }),
    'question, one': () => answer({ kind: 'question', tool: 'AskUserQuestion', input: { questions: questions(1) } }),
    'question, four': () => answer({ kind: 'question', tool: 'AskUserQuestion', input: { questions: questions(4) } }),
    'plan, 31 lines': () => answer({ kind: 'plan', tool: 'ExitPlanMode', input: { plan: Array.from({ length: 31 }, (_, i) => `${i + 1}. step`).join('\n'), planFilePath: '/home/u/.claude/plans/x.md' }, priorMode: 'acceptEdits' }),
    'permission, a commit and a push': () => answer({ kind: 'permission', tool: 'Bash', input: { command: commit } }),
    'permission, 31 lines': () => answer({ kind: 'permission', tool: 'Bash', input: { command: LONG } }),
  };
  setLang('ko');
  for (const [width, height] of [[1366, 633], [1280, 601], [1280, 720], [1536, 737], [1024, 700], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const [what, file] of Object.entries(asks)) {
      const a = file();
      await drawnWhole(app, page, a);
      const at = await settledOf(page, a.id);
      const says = `${width}×${height}, ${what}: ${JSON.stringify(at)}`;
      assert.ok(at.buttons.length >= 2 && at.buttons.every((b) => b.whole), says);
      assert.ok(at.lines >= 3, says);
      assert.equal(at.scrolled, 0, says);
      assert.ok(at.over >= 0, `nothing runs over the buttons — ${says}`);
      assert.deepEqual(at.said, at.cut, `a box that shows a part says so, and only then — ${says}`);
      if (what.startsWith('gate') && height >= 700 && width > 980) assert.ok(at.under, `where the window has the height, what Allow does is on screen under it — ${says}`);
      withdraw(app, a);
      await page.waitForFunction(() => !document.querySelector('.approval'));
    }
  }
  // The card under the first has its boxes at their full height, and is reached by scrolling the band.
  await page.setViewportSize({ width: 1366, height: 633 });
  const [first, second] = [asks['gate, 31 lines'](), asks['permission, 31 lines']()];
  await drawnWhole(app, page, first);
  await drawnWhole(app, page, second);
  const [above, below] = [await seenOf(page, first.id), await seenOf(page, second.id)];
  assert.ok(above.buttons.every((b) => b.whole) && above.lines >= 3, JSON.stringify(above));
  assert.ok(below.box > above.box, `the second card's box is not made lower: ${JSON.stringify({ above, below })}`);
  assert.deepEqual(problems, []);
});

test('where three lines of the command and the buttons have no room together — a lower window, a reason of many lines, a phone — the buttons are below the command, never on screen without it, and the band scrolls to them', { timeout: 120_000 }, async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1024, height: 481 } });
  const push = 'git push --force origin main';
  const three = { ...PUSH, command: `${push}\nnpm run deploy -- --all --yes\nrm -rf ./build ./data`, segment: push };
  const asks = {
    'three lines': three,
    '31 lines': { ...PUSH, command: LONG, segment: 'git push --force-with-lease origin main' },
    'one line of many rows': { ...PUSH, command: `git add ${Array.from({ length: 60 }, (_, i) => `packages/part-${i}`).join(' ')} && ${push}`, segment: push },
    'a reason of many lines': { ...three, rule: 'own-rule', why: 'This repository is shared by four teams, so a forced push needs a word in the channel first. '.repeat(6).trim() },
  };
  setLang('ko');
  const apart = [];                                 // the pairs whose buttons are not in view at first
  for (const [width, height] of [[1024, 481], [1093, 505], [1280, 601], [1366, 633], [768, 480], [360, 640], [390, 844], [640, 360]]) {
    await page.setViewportSize({ width, height });
    for (const [what, request] of Object.entries(asks)) {
      const a = ask(app, request);
      await drawnWhole(app, page, a);
      const at = await settledOf(page, a.id);
      const says = `${width}×${height}, ${what}: ${JSON.stringify(at)}`;
      if (at.buttons.some((b) => b.whole)) assert.ok(at.lines >= Math.min(3, at.of) - 0.05, `a button is on screen, and the command is not — ${says}`);
      else apart.push(`${width}×${height}, ${what}`);
      assert.ok(at.hidden <= 1, `nothing above the buttons is hidden but in a box that says so — ${says}`);
      assert.deepEqual(at.said, at.cut, `a box that shows a part says so, and only then — ${says}`);
      assert.ok(at.over >= 0, `nothing runs over the buttons — ${says}`);
      // Scrolled to the buttons, the band stays there while the page draws its cards again.
      await page.locator('.dock-body').evaluate((el) => { el.scrollTop = el.scrollHeight; });
      const down = await page.locator('.dock-body').evaluate((el) => el.scrollTop);
      app.tower.broadcast('change', { ids: [a.sessionId] });
      await page.waitForTimeout(60);
      assert.equal(await page.locator('.dock-body').evaluate((el) => el.scrollTop), down, says);
      assert.ok((await seenOf(page, a.id)).buttons.every((b) => b.whole), `the band scrolls to the buttons — ${says}`);
      withdraw(app, a);
      await page.waitForFunction(() => !document.querySelector('.approval'));
    }
  }
  for (const where of ['1024×481, three lines', '1280×601, a reason of many lines', '360×640, a reason of many lines']) assert.ok(apart.includes(where), `${where}: ${apart}`);
  assert.deepEqual(problems, []);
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

// ── a press decides only the card the human meant ───────────────────────────────────────────────

/** `n` lines that end in a force push, `who` in every one of them. */
const linesOf = (who, n) => [...Array.from({ length: n - 1 }, (_, k) => `echo ${who} ${k}`), `git push --force origin ${who}`].join('\n');
/** What Claude Code asks the tower to answer, with `n` lines to read: a permission check, a plan, a question. */
const ASKED = {
  permission: (who, n) => ({ tool: 'Bash', input: { command: linesOf(who, n) } }),
  plan: (who, n) => ({ tool: 'ExitPlanMode', input: { plan: linesOf(who, n), planFilePath: `/work/infra/${who}.md` } }),
  question: (who, n) => ({ tool: 'AskUserQuestion', input: { questions: [{ question: `${who}?`, header: who, multiSelect: false, options: Array.from({ length: n }, (_, k) => ({ label: `${who} ${k}`, description: '' })) }] } }),
};
let calls = 0;
/** A request of `kind` with `n` lines to read, of its own session: the gate's, or one of ASKED. */
function askAs(app, kind, who, n) {
  const sessionId = DEMO(1 + 'ABCDE'.indexOf(who));
  if (kind === 'gate') return ask(app, { ...PUSH, sessionId, command: linesOf(who, n), segment: `git push --force origin ${who}` });
  const a = app.desk.requestAnswer({ kind, ...ASKED[kind](who, n), cwd: '/work/infra', toolUseId: `toolu_${who}${calls += 1}`, sessionId });
  app.tower.broadcast('change', { ids: [sessionId] });
  return a;
}
const allowOf = (page, a) => page.locator(`.approval[data-approval="${a.id}"] .btn.is-primary`);
const wholeOf = (page, a) => page.waitForFunction((id) => { const c = document.querySelector(`.approval[data-approval="${id}"]`); return !!c && !c.querySelector('.approval-wait'); }, a.id);
const left = (page, a) => page.waitForFunction((id) => !document.querySelector(`.approval[data-approval="${id}"]`), a.id);
/** `left` with the page's clock held (clock.js): lets it pass, a little at a time, until the card is gone. */
const gone = (page, a) => passUntil(page, 'the card is gone', (id) => (document.querySelector(`.approval[data-approval="${id}"]`) ? null : true), a.id, 10);
/** What was sent, by the names the test gave its requests. */
const sentFor = async (page, asked) => (await sent(page)).map((x) => `${Object.keys(asked).find((k) => x.url.endsWith(asked[k].id))} ${x.body.decision}`);
const press = async (page, { x, y }) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.up(); };
/** The band scrolled to its end with the wheel, and every card there ready. */
async function toTheEnd(page, asked) {
  await page.locator('.dock-body').hover();
  await page.mouse.wheel(0, 5000);
  await page.waitForFunction(() => { const b = document.querySelector('.dock-body'); return b.scrollTop + b.clientHeight >= b.scrollHeight - 2; });
  for (const a of Object.values(asked)) await ready(page, a);
}

test('two clicks on the last card\'s Allow decide that card alone: its leaving scrolls the band back, and the other card\'s Allow, now under the pointer, takes no press for 0.8 s', async (t) => {
  const app = await start(t);
  for (const [kind, gap] of [['gate', 120], ['permission', 250], ['gate', 450]]) {
    const { page, context, problems } = await open(t, app.url, { viewport: { width: 1366, height: 633 }, prepare: withClock });
    const asked = { A: askAs(app, kind, 'A', 8) };
    await ready(page, asked.A);
    asked.B = askAs(app, kind, 'B', 8);
    await ready(page, asked.B);
    await toTheEnd(page, asked);
    const spot = centre(await allowOf(page, asked.B).boundingBox());
    await holdClock(page);
    const first = await page.evaluate(() => performance.now());
    await press(page, spot);
    await gone(page, asked.B);
    if (await page.evaluate((from) => performance.now() - from, first) < gap) await clockTo(page, first, gap);
    await press(page, spot);
    await runClock(page);
    await page.waitForTimeout(500);
    assert.deepEqual(await sentFor(page, asked), ['B allow'], `${kind}, ${gap} ms apart`);
    assert.equal(app.desk.approvals.get(asked.A.id).decision, null, `${kind}, ${gap} ms apart: A still waits`);
    withdraw(app, asked.A);
    assert.deepEqual(problems, []);
    await context.close();
  }
});

test('a card whose buttons came under the hand because another left takes no press for 0.8 s, and then does', async (t) => {
  const app = await start(t);
  for (const [kind, viewport] of [['gate', { width: 1366, height: 633 }], ['permission', { width: 1280, height: 720 }], ['permission', { width: 1920, height: 945 }]]) {
    const { page, context, problems } = await open(t, app.url, { viewport, prepare: withClock });
    const asked = { A: askAs(app, kind, 'A', 8) };
    await ready(page, asked.A);
    asked.B = askAs(app, kind, 'B', 8);
    await ready(page, asked.B);
    await toTheEnd(page, asked);
    const what = `${kind} at ${viewport.width}×${viewport.height}`;
    await holdClock(page);
    withdraw(app, asked.B);
    await gone(page, asked.B);
    const spot = centre(await allowOf(page, asked.A).boundingBox());
    await press(page, spot);
    await runClock(page);
    await page.waitForTimeout(300);
    assert.deepEqual(await sentFor(page, asked), [], `${what}: a press at once decides nothing`);
    await ready(page, asked.A);
    assert.deepEqual(centre(await allowOf(page, asked.A).boundingBox()), spot, `${what}: the button has been there since`);
    const answered = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(asked.A.id));
    await press(page, spot);
    assert.equal((await answered).status(), 200);
    assert.deepEqual(await sentFor(page, asked), ['A allow'], what);
    await left(page, asked.A);
    assert.deepEqual(problems, []);
    await context.close();
  }
});

test('a press that decided one card closes the others for 0.8 s, though none of them moves', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1920, height: 1080 }, prepare: withClock });
  const asked = { A: askAs(app, 'permission', 'A', 1) };
  await ready(page, asked.A);
  asked.B = askAs(app, 'permission', 'B', 1);
  await ready(page, asked.B);
  const [a, b] = [centre(await allowOf(page, asked.A).boundingBox()), centre(await allowOf(page, asked.B).boundingBox())];
  await holdClock(page);
  await press(page, b);
  await press(page, a);
  await runClock(page);
  await left(page, asked.B);
  assert.deepEqual(await sentFor(page, asked), ['B allow']);
  assert.deepEqual([centre(await allowOf(page, asked.A).boundingBox()), await page.evaluate(() => [document.querySelector('.dock-body').scrollTop, scrollY])], [a, [0, 0]], 'A stands where it stood');
  await ready(page, asked.A);
  await press(page, a);
  await left(page, asked.A);
  assert.deepEqual(await sentFor(page, asked), ['B allow', 'A allow']);
  assert.deepEqual(problems, []);
});

test('the band moved on the screen by the page — which got shorter under its scroll place, or went to a strip that was opened or to a field a key put the cursor in, or back to the view before, or lost or got a banner — takes no press for 0.8 s', async (t) => {
  const app = await start(t);
  const at = Date.now() - 1000;
  let lost = false;
  const moves = {
    'a request less': { viewport: { width: 1920, height: 945 }, go: (page, asked) => withdraw(app, asked.B) },
    'another session': { viewport: { width: 1366, height: 633 }, go: (page) => page.locator('.strip').nth(1).click() },
    'a banner put away': { viewport: { width: 1366, height: 633 }, top: true, go: (page) => page.locator('.banner.is-skipped .linkish').click() },
    'a key that brings the open session\'s strip into sight': { viewport: { width: 1366, height: 633 }, top: true, open: 'last', go: (page) => page.keyboard.press('j') },
    'the key to the search, at the page\'s top': { viewport: { width: 1366, height: 633 }, go: (page) => page.keyboard.press('/') },
    // The page goes to the top of the view that comes back, and the browser may put it at the place it kept for that view first.
    'the browser\'s Back': { viewport: { width: 1366, height: 633 }, open: 'last', go: (page) => page.evaluate(() => history.back()) },
    'the key to the composer, below in the page': { viewport: { width: 1366, height: 633 }, top: true, open: 'last', go: (page) => page.keyboard.press('n') },
    'a key that brings another turn\'s row into sight': { viewport: { width: 1366, height: 633 }, top: true, open: 'last', go: (page) => page.keyboard.press('[') },
    'the banner of a tower that hooks cannot find': { viewport: { width: 1366, height: 633 }, top: true, go: () => { lost = true; app.tower.broadcast('pilot', { ids: [] }); } },
    // Nothing of the band is drawn for it: the browser alone tells of the page's new scroll place, in its next frame.
    'a page shorter by something else': { viewport: { width: 1366, height: 633 }, go: (page) => page.evaluate(async () => {
      const told = new Promise((done) => { document.addEventListener('scroll', done, { once: true }); });
      Object.assign(document.querySelector('.layout').style, { maxHeight: '200px', overflow: 'hidden' });
      await told;
    }) },
  };
  for (const [what, { viewport, top = false, open: which = null, go }] of Object.entries(moves)) {
    const { page, context, problems } = await open(t, app.url, {
      viewport,
      prepare: async (p) => {
        await withClock(p);
        await p.route('**/api/health**', async (route) => {
          const response = await passOn(route);
          const body = response && await bodyOf(response, route);
          if (body) await route.fulfill({ response, json: { ...body, hooks: { ...(body.hooks ?? {}), unanswered: { at, cause: 'approval' } }, state: { ...body.state, ...(lost ? { found: false, foundError: 'tower.json: ENOSPC' } : {}) } } });
        });
      },
    });
    lost = false;
    await page.locator('.banner.is-skipped').waitFor();
    if (what === 'a request less') await page.evaluate(() => { location.hash = '#/jobs'; });
    if (which === 'last') {
      await page.evaluate(() => { location.hash = [...document.querySelectorAll('.rack-pane a.strip')].at(-1).getAttribute('href'); });
      await page.locator('.strip.is-selected').waitFor();
    }
    const asked = { A: askAs(app, 'permission', 'A', 1) };
    await ready(page, asked.A);
    if (what === 'a request less') { asked.B = askAs(app, 'permission', 'B', 1); await ready(page, asked.B); }
    await page.mouse.move(viewport.width - 40, viewport.height - 40);
    await page.mouse.wheel(0, top ? -5000 : 5000);
    await page.waitForFunction((up) => (up ? scrollY === 0 : scrollY > 0 && document.querySelector('.dock').getBoundingClientRect().top === 0), top);
    for (const a of Object.values(asked)) await ready(page, a);
    const before = centre(await allowOf(page, asked.A).boundingBox());
    await holdClock(page);
    await go(page, asked);
    await passUntil(page, 'the band has moved', (y) => { const r = document.querySelector('.approval .btn.is-primary').getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - y) > 20 ? true : null; }, before.y, 10);
    await press(page, centre(await allowOf(page, asked.A).boundingBox()));
    await runClock(page);
    await page.waitForTimeout(300);
    assert.deepEqual(await sentFor(page, asked), [], `${what}: a press at once decides nothing`);
    await ready(page, asked.A);
    await press(page, centre(await allowOf(page, asked.A).boundingBox()));
    await left(page, asked.A);
    assert.deepEqual(await sentFor(page, asked), ['A allow'], what);
    assert.deepEqual(problems, []);
    await context.close();
  }
});

test('a request that leaves above the card being read leaves that card and its buttons where they are, whatever the kind and however it left', async (t) => {
  const app = await start(t);
  const decide = (a) => fetch(`${app.base}/api/approvals/${a.id}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-centaur-token': app.token }, body: JSON.stringify({ decision: 'deny', note: '', shownLength: a.command?.length }) });
  const leaves = {
    'decided on another page': async (a) => { assert.equal((await decide(a)).status, 200); },
    'its wait ran out': (a) => withdraw(app, a, 'timeout'),
    'its session ended': (a) => withdraw(app, a, 'ended'),
  };
  const cases = [
    ['gate', 3, 'decided on another page', { width: 1366, height: 633 }], ['gate', 15, 'its session ended', { width: 1280, height: 720 }],
    ['permission', 3, 'its wait ran out', { width: 1366, height: 633 }], ['permission', 15, 'decided on another page', { width: 1920, height: 945 }],
    ['plan', 6, 'its session ended', { width: 1280, height: 720 }], ['question', 3, 'its wait ran out', { width: 1366, height: 633 }],
    ['gate', 8, 'decided on another page', { width: 1920, height: 945 }, 'A\'s end in sight'], ['permission', 8, 'its session ended', { width: 1920, height: 945 }, 'A\'s end in sight'],
  ];
  const jumped = [];
  for (const [kind, n, how, viewport, ending = null] of cases) {
    const { page, context, problems } = await open(t, app.url, { viewport });
    const asked = {};
    for (const who of ['A', 'B', 'C', 'D']) { asked[who] = askAs(app, kind, who, n); await wholeOf(page, asked[who]); }
    // B read to its end: the wheel brings its buttons to the lower edge of the band, or A's last 4 px to the upper one.
    const row = page.locator(`.approval[data-approval="${asked.B.id}"] .approval-act`);
    const band = await page.locator('.dock-body').boundingBox();
    await page.mouse.move(band.x + 5, band.y + band.height / 2);              // beside the boxes that scroll by themselves
    const over = await page.locator(`.approval[data-approval="${asked.A.id}"]`).boundingBox();
    await page.mouse.wheel(0, ending ? over.y + over.height - 4 - band.y : (await row.boundingBox()).y + 50 - (band.y + band.height));
    await page.waitForTimeout(1000);
    const spot = await row.boundingBox();
    assert.ok(spot.y > band.y && spot.y + spot.height < band.y + band.height, 'B\'s buttons are in sight');
    await leaves[how](asked.A);
    await left(page, asked.A);
    await page.waitForTimeout(300);
    const now = await row.boundingBox();
    // Where they were, or, in a card too short for that, as low as the band brings them: scrolled to its top.
    const lowest = now.y + await page.locator('.dock-body').evaluate((el) => el.scrollTop);
    if (Math.abs(now.y - Math.min(spot.y, lowest)) > 5) jumped.push(`${kind}, ${how}, ${viewport.width}×${viewport.height}${ending ? `, ${ending}` : ''}: ${Math.round(spot.y)} → ${Math.round(now.y)}`);
    for (const a of Object.values(asked)) withdraw(app, a);
    assert.deepEqual(problems, []);
    await context.close();
  }
  assert.deepEqual(jumped, [], 'where B\'s buttons went from under the hand');
});

test('scrolling the band or the page by hand closes nothing, while the band is drawn again too: the card scrolled to takes the press at once', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1366, height: 633 } });
  const asked = {};
  for (const who of ['A', 'B', 'C']) { asked[who] = askAs(app, who === 'B' ? 'gate' : 'permission', who, 8); await ready(page, asked[who]); }
  await page.evaluate(() => {
    window.__closed = 0;
    const look = () => { if (document.querySelector('.approval-act .btn[aria-disabled="true"]')) window.__closed += 1; requestAnimationFrame(look); };
    requestAnimationFrame(look);
    setInterval(() => window.dispatchEvent(new Event('resize')), 7);          // draws the band (relaid)
  });
  const rolled = async (x, y, dy) => {
    await page.mouse.move(x, y);
    for (let i = 0; i < 24; i += 1) { await page.mouse.wheel(0, i < 12 ? dy : -dy); await page.waitForTimeout(30); }
  };
  const band = centre(await page.locator('.dock-body').boundingBox());
  await rolled(band.x, band.y, 90);
  await rolled(1300, 600, 20);
  assert.equal(await page.evaluate(() => window.__closed), 0, 'no frame with a closed button');
  await page.mouse.move(band.x, band.y);
  await page.mouse.wheel(0, 5000);
  await page.waitForFunction(() => { const b = document.querySelector('.dock-body'); return b.scrollTop + b.clientHeight >= b.scrollHeight - 2; });
  await press(page, centre(await allowOf(page, asked.C).boundingBox()));
  await left(page, asked.C);
  assert.deepEqual(await sentFor(page, asked), ['C allow']);
  assert.deepEqual(problems, []);
});

test('the Tab key scrolls the band to the button it reaches, and that button takes the Enter at once', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1366, height: 633 } });
  const asked = {};
  for (const who of ['A', 'B', 'C']) { asked[who] = askAs(app, who === 'B' ? 'gate' : 'permission', who, 8); await ready(page, asked[who]); }
  await page.evaluate(() => {
    window.__shut = [];
    document.addEventListener('focusin', (e) => requestAnimationFrame(() => requestAnimationFrame(() => { if (e.target.matches('.approval-act .btn[aria-disabled="true"]')) window.__shut.push(e.target.textContent.trim()); })));
    document.querySelector('.dock-head').focus({ preventScroll: true });
  });
  for (let i = 0; i < 30 && !await allowOf(page, asked.C).evaluate((el) => el === document.activeElement); i += 1) { await page.keyboard.press('Tab'); await page.waitForTimeout(50); }
  assert.ok(await page.locator('.dock-body').evaluate((el) => el.scrollTop) > 100, 'the band went with the focus');
  assert.deepEqual(await page.evaluate(() => window.__shut), [], 'no button was closed as the focus reached it');
  await page.keyboard.press('Enter');
  await left(page, asked.C);
  assert.deepEqual(await sentFor(page, asked), ['C allow']);
  assert.deepEqual(problems, []);
});

/** What can lie over the band, each as a person opens it, and every way it goes: of its own accord, or by a key. */
const CLOSE = (box) => (page) => page.locator(`${box} .modal-head .btn`).click();
const ESC = (page) => page.keyboard.press('Escape');
const BEHIND = (page) => page.mouse.click(4, page.viewportSize().height - 4);
const menu = async (page) => { await page.click('.top .ap-chip'); await page.waitForSelector('.ap-menu'); };
const COVERS = {
  'the connections': { open: (page) => page.click('.top-clients'), box: '.clients', ways: { 'its own button': CLOSE('.clients'), 'the page behind it': BEHIND, Escape: ESC } },
  'the key sheet': { open: (page) => page.keyboard.press('?'), box: '.key-sheet', ways: { 'its own button': CLOSE('.key-sheet'), 'the page behind it': BEHIND, Escape: ESC, 'its key': (page) => page.keyboard.press('?') } },
  'the info sheet': { open: (page) => page.keyboard.press('i'), box: '.info-sheet', ways: { 'its own button': CLOSE('.info-sheet'), Escape: ESC } },
  'the raw records': { open: (page) => page.locator('.flow .linkish', { hasText: word('act.raw') }).first().click(), box: '.drawer', ways: { 'its own button': (page) => page.locator('.drawer-head .btn').click(), 'the page behind it': BEHIND, Escape: ESC } },
  'the account sheet': { open: async (page) => { await menu(page); await page.locator('.ap-menu .ap-declare').first().click(); }, box: '.ap-sheet', ways: { 'its own button': CLOSE('.ap-sheet'), Escape: ESC } },
  'the autopilot\'s popover': { open: menu, box: '.ap-menu', ways: { 'the chip': (page) => page.click('.top .ap-chip'), Escape: ESC, 'its own button': (page) => page.click('.ap-menu .ap-off') } },
  'the view\'s popover': { open: (page) => page.click('.top .view-btn'), box: '.view-menu', ways: { 'the button': (page) => page.click('.top .view-btn'), Escape: ESC } },
};
/** Turns pilot.enabled on, so that the head has the autopilot's chip. */
async function pilotOn(app) {
  fs.writeFileSync(app.state.configFile(), JSON.stringify({ pilot: { enabled: true } }));
  assert.equal((await fetch(`${app.base}/api/policy/ack`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-centaur-token': app.token }, body: '{}' })).status, 200);
}

test('what lay over the band went — a sheet, the raw records, a popover of the head, however it was closed — and its buttons take no press for 0.8 s, and then do', { timeout: 180_000 }, async (t) => {
  const app = await start(t);
  await pilotOn(app);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1366, height: 768 }, prepare: withClock });
  await page.waitForSelector('.top .ap-chip');
  await deck(page, DEMO(3));
  const wrong = [];
  for (const [what, { open: opened, box, ways }] of Object.entries(COVERS)) for (const [way, go] of Object.entries(ways)) {
    const asked = { A: askAs(app, 'permission', 'A', 1) };
    await ready(page, asked.A);
    await opened(page);
    await page.waitForSelector(box);
    await holdClock(page);                                                    // and what its opening moved has settled
    await go(page);
    await page.waitForSelector(box, { state: 'detached' });
    await press(page, centre(await allowOf(page, asked.A).boundingBox()));
    await runClock(page);
    await page.waitForTimeout(150);
    if ((await sentFor(page, asked)).length) wrong.push(`${what}, closed by ${way}`);
    else {
      await ready(page, asked.A);
      await press(page, centre(await allowOf(page, asked.A).boundingBox()));
    }
    await left(page, asked.A);
    assert.deepEqual(await sentFor(page, asked), ['A allow'], `${what}, closed by ${way}: one press after 0.8 s decides`);
    await page.evaluate(() => { window.__sent = []; });
  }
  assert.deepEqual(wrong, [], 'where a press at once decided');
  assert.deepEqual(problems, []);
});

// The browser draws an open select list itself, over the page and past the band's edge, and a page in this browser cannot
// press in it: the choice is made as the list makes it, and the press comes right after.
test('an option chosen in a select list, which can lie over the band — the buttons take no press for 0.8 s, and then do', async (t) => {
  const app = await start(t);
  app.desk.poolAdd('test drafts', { origin: 'typed', snippet: false, by: 'test' });
  const { page, problems } = await open(t, app.url, { viewport: { width: 1366, height: 768 }, prepare: withClock });
  await page.waitForSelector('.pool-to');
  const asked = { A: askAs(app, 'permission', 'A', 1) };
  await ready(page, asked.A);
  await holdClock(page);
  await page.selectOption('.pool-to', { index: 1 });
  await press(page, centre(await allowOf(page, asked.A).boundingBox()));
  await runClock(page);
  await page.waitForTimeout(300);
  assert.deepEqual(await sentFor(page, asked), [], 'a press at once decides nothing');
  await ready(page, asked.A);
  await press(page, centre(await allowOf(page, asked.A).boundingBox()));
  await left(page, asked.A);
  assert.deepEqual(await sentFor(page, asked), ['A allow']);
  assert.deepEqual(problems, []);
});

test('two Enters on a sheet\'s Close decide nothing: the focus goes back to the Allow it was opened from, and that takes no Enter for 0.8 s', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1366, height: 768 }, prepare: withClock });
  const asked = { A: askAs(app, 'permission', 'A', 1) };
  await ready(page, asked.A);
  await allowOf(page, asked.A).focus();
  await page.keyboard.press('?');
  await page.waitForSelector('.key-sheet');
  await holdClock(page);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.key-sheet', { state: 'detached' });
  assert.ok(await allowOf(page, asked.A).evaluate((el) => el === document.activeElement), 'the focus is back on Allow');
  await page.keyboard.press('Enter');
  await runClock(page);
  await page.waitForTimeout(300);
  assert.deepEqual(await sentFor(page, asked), [], 'the second Enter decides nothing');
  await ready(page, asked.A);
  await page.keyboard.press('Enter');
  await left(page, asked.A);
  assert.deepEqual(await sentFor(page, asked), ['A allow']);
  assert.deepEqual(problems, []);
});

test('a press on an Allow in sight beside an open popover of the head decides at once: it closes the popover too, and is not taken for a press that was meant for it — with the focus in the popover and the page scrolled as well', async (t) => {
  const app = await start(t);
  await pilotOn(app);
  for (const [what, width] of [['the autopilot\'s popover', 1366], ['the view\'s popover', 1024]]) for (const scrolled of [false, true]) {
    const { page, context, problems } = await open(t, app.url, { viewport: { width, height: 768 } });
    await page.waitForSelector('.top .ap-chip');
    const asked = { A: askAs(app, 'permission', 'A', 1) };
    await ready(page, asked.A);
    await COVERS[what].open(page);
    await page.waitForSelector(COVERS[what].box);
    if (scrolled) {
      await page.locator(`${COVERS[what].box} :is(button, input)`).first().focus();
      await page.mouse.move(width / 2, 740);
      await page.mouse.wheel(0, 400);
      await page.waitForFunction(() => window.scrollY === 400);
      await ready(page, asked.A);
    }
    const spot = centre(await allowOf(page, asked.A).boundingBox());
    assert.ok(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.approval .btn.is-primary'), spot), `${what}: Allow is in sight`);
    await press(page, spot);
    await left(page, asked.A);
    assert.deepEqual(await sentFor(page, asked), ['A allow'], what);
    assert.equal(await page.locator(COVERS[what].box).count(), 0, `${what} is closed`);
    if (scrolled) assert.notEqual(await page.evaluate(() => window.scrollY), 0, `${what} going does not take the page to its top`);
    assert.deepEqual(problems, []);
    await context.close();
  }
});

test('a press beside an open popover of the head — on nothing that can be pressed, on the page\'s name, or on the words of the card, after a press on its Allow that was let go elsewhere too — closes it, and the Allow it lay over takes no press for 0.8 s, and then does', async (t) => {
  const app = await start(t);
  await pilotOn(app);
  for (const [what, opener] of [['the autopilot\'s popover', '.top .ap-chip'], ['the view\'s popover', '.top .view-btn']]) for (const on of ['nothing', 'the page\'s name', 'the card\'s words', 'the card\'s words, a press on Allow let go elsewhere before']) {
    const { box } = COVERS[what];
    const { page, context, problems } = await open(t, app.url, { viewport: { width: 390, height: 740 }, prepare: withClock });
    await page.waitForSelector('.top .ap-chip');
    const asked = { A: askAs(app, 'gate', 'A', 4) };
    await page.waitForSelector('.dock-head');
    if (await page.locator('.approval').count() === 0) await page.click('.dock-head');
    await ready(page, asked.A);
    if (on.endsWith('before')) {
      const spot = centre(await allowOf(page, asked.A).boundingBox());
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.down();
      await page.mouse.move(200, 20);
      await page.mouse.up();
    }
    await page.click(opener);
    await page.waitForSelector(box);
    await holdClock(page);
    // A place where the popover lies over Allow, and one beside it: at the same height and no button, the page's name, a
    // link to where the page already is, or words of the card that are in sight.
    const spots = await page.evaluate(({ sel, id, name, words }) => {
      // Fonts and the number of settings vary. Put the foot of each menu halfway down Allow so the
      // same press would hit it when uncovered. Leave the card and its words in their natural positions.
      const menu = document.querySelector(sel);
      const r = document.querySelector(`.approval[data-approval="${id}"] .btn.is-primary`).getBoundingClientRect();
      menu.style.height = `${r.top + r.height / 2 - menu.getBoundingClientRect().top}px`;
      menu.style.overflow = 'auto';
      const m = menu.getBoundingClientRect();
      const [left, top, right, bottom] = [Math.max(m.left, r.left), Math.max(m.top, r.top), Math.min(m.right, r.right), Math.min(m.bottom, r.bottom)];
      if (right - left < 8 || bottom - top < 6) return null;
      const over = { x: (left + right) / 2, y: (top + bottom) / 2 };
      if (!document.elementFromPoint(over.x, over.y)?.closest(sel)) return null;
      const at = document.querySelector('.top .brand').getBoundingClientRect();
      if (words) {
        const card = document.querySelector(`.approval[data-approval="${id}"]`);
        for (const line of card.querySelectorAll('h2, p, pre, .approval-label')) {
          const q = line.getBoundingClientRect();
          for (let x = q.left + 3; x < q.right; x += 5) for (let y = q.top + 3; y < q.bottom; y += 5) {
            const el = document.elementFromPoint(x, y);
            if (el && card.contains(el) && !el.closest('button, a, input')) return { over, beside: { x, y } };
          }
        }
        return null;
      }
      const beside = name ? [{ x: at.left + 6, y: (at.top + at.bottom) / 2 }].find(({ x, y }) => document.elementFromPoint(x, y)?.closest('a.brand')) : [2, innerWidth - 3].flatMap((x) => [m.top + 4, over.y, m.bottom + 12].map((y) => ({ x, y })))
        .find(({ x, y }) => { const el = document.elementFromPoint(x, y); return el && !el.closest(`${sel}, button, a, input, select, textarea`); });
      return beside ? { over, beside } : null;
    }, { sel: box, id: asked.A.id, name: on === 'the page\'s name', words: on.startsWith('the card') });
    assert.ok(spots, `${what} lies over Allow, and there is a place beside it`);
    await press(page, spots.beside);
    await page.waitForSelector(box, { state: 'detached' });
    assert.ok(await allowOf(page, asked.A).evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), spots.over));
    await press(page, spots.over);
    await runClock(page);
    await page.waitForTimeout(300);
    assert.deepEqual(await sentFor(page, asked), [], `${what}, a press on ${on}: the second press decides nothing`);
    await ready(page, asked.A);
    await press(page, spots.over);
    await left(page, asked.A);
    assert.deepEqual(await sentFor(page, asked), ['A allow'], what);
    assert.deepEqual(problems, []);
    await context.close();
  }
});

// ── what the overview carries ───────────────────────────────────────────────────────────────────

test('a 60,000-character request keeps the overview under 50 KB: the card asks for the whole command and shows all of it', async (t) => {
  const app = await start(t);
  const command = `python3 - <<'EOF'\n${'print("' + 'x'.repeat(70) + '")\n'.repeat(1)}${'# '.padEnd(78, '=')}\n`.padEnd(60_000, 'y');
  assert.equal(command.length, 60_000);
  const sizes = [];
  const { page, problems } = await open(t, app.url, {
    // A body still being read when the page closes (the tower stops first) is let go, not thrown after the test.
    prepare: (p) => p.on('response', (r) => { if (new URL(r.url()).pathname === '/api/overview') r.body().then((b) => sizes.push(b.length), () => {}); }),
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

test('a request whose gate wait ran out stays in the band as a closed card that says so, for every session\'s deck and without the open session\'s trace, until put away', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  await deck(page, DEMO(4));
  const a = ask(app, PUSH);
  await ready(page, a);
  withdraw(app, a, 'timeout');
  const card = page.locator(`.approval[data-approval="${a.id}"]`);
  const want = `${word('approval.left', { s: a.timeoutSec })} ${word('approval.was.withdrawn')}`;
  await page.waitForFunction(([id, text]) => document.querySelector(`.approval[data-approval="${id}"] .approval-gone p`)?.textContent === text, [a.id, want]);
  assert.match(want, /^여기서 20초 안에 결정이 나지 않았습니다\. 세션이 기다리기를 멈추고 터미널의 권한 프롬프트로 돌아갔습니다\.$/, 'the wait is the request\'s own, gate.timeoutSec\'s default 20 s (D107)');
  assert.equal(await card.locator('.approval-act .btn').count(), 0, 'nothing to decide any more');
  assert.equal(await card.locator('.approval-clock').count(), 0, 'no clock runs on it');
  assert.equal(await page.locator(`.dock-back[data-gave-back="${a.id}"]`).count(), 0, 'the card says it: no trace beside it');
  await deck(page, DEMO(3));
  await card.locator('.approval-gone').waitFor();
  assert.equal(await page.locator('.dock-back').count(), 0);
  await deck(page, DEMO(4));
  await card.locator('.approval-gone').waitFor();
  assert.equal(await page.locator(`.dock-back[data-gave-back="${a.id}"]`).count(), 0);
  await card.locator('.approval-gone button').click();
  await page.waitForFunction((id) => !document.querySelector(`.approval[data-approval="${id}"]`), a.id);
  // Put away, it does not come back as the open session's trace either.
  await deck(page, DEMO(3));
  await deck(page, DEMO(4));
  assert.equal(await page.locator('.dock-back').count(), 0);
  assert.equal(await page.locator('.dock').count(), 0, 'nothing left in the band');
  assert.deepEqual(problems, []);
});

test('a request that left while the band was folded, or for another reason than the wait, leaves the open session\'s trace as before, and no card', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  await deck(page, DEMO(4));
  const a = ask(app, PUSH);
  await ready(page, a);
  await page.locator('.dock-head').click();                    // folded: no card on screen
  await page.waitForFunction(() => !document.querySelector('.approval[data-approval]'));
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
  // Unfolded again, a request withdrawn for an error leaves as before: the trace, no card.
  const b = ask(app, PUSH);
  await page.locator('.dock-head[aria-expanded="false"]').click();
  await ready(page, b);
  withdraw(app, b, 'error');
  await page.locator(`.dock-back[data-gave-back="${b.id}"]`).waitFor();
  await page.waitForFunction((id) => !document.querySelector(`.approval[data-approval="${id}"]`), b.id);
  assert.deepEqual(problems, []);
});

test('a request the gate stepped aside from because nobody watched (gate.whenUnwatched "pass") stays in the band as not decided at the tower, never as given back to the terminal (ko, en)', async (t) => {
  const app = await start(t);
  for (const [locale, lang, head, terminal] of [['ko-KR', 'ko', '관제탑이 결정하지 않은 요청', /터미널/], ['en-US', 'en', 'Request not decided at the tower', /terminal/]]) {
    const { page, problems } = await open(t, app.url, { locale });
    await deck(page, DEMO(4));
    // As the hook's route files it under "pass": withdrawn in the same breath, never shown as waiting.
    const a = app.desk.requestApproval({ tool: 'Bash', segment: PUSH.command, why: '', ...PUSH });
    withdraw(app, a, 'passed');
    const trace = page.locator(`.dock-back[data-gave-back="${a.id}"]`);
    await trace.waitFor();
    const text = await trace.innerText();
    setLang(lang);
    try {
      assert.equal(await trace.locator('b').innerText(), head, `${locale}: ${text}`);
      assert.ok(text.includes('git push --force origin main') && text.includes(word('f.ap.why.passed')), `${locale}: ${text}`);
      assert.doesNotMatch(text, terminal, `${locale}: ${text}`);
    } finally { setLang('ko'); }
    await trace.locator('button').click();
    await page.waitForFunction(() => !document.querySelector('.dock-back'));
    assert.deepEqual(problems, []);
  }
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
  // The card says at once that it stopped waiting; whose denial it was, once the tower's record says (W2 words F9).
  await page.waitForFunction((x) => /이미 거부로 결정돼 있었습니다/.test(document.querySelector(`.approval[data-approval="${x}"] .approval-gone`)?.textContent ?? ''), a.id);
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

// ── one weight, and what the session is for ─────────────────────────────────────────────────────

test('in the band Allow and Deny are of one weight: neither is filled, both outlined at one size, in the row and on the card; a primary button elsewhere keeps its fill', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  await deck(page, DEMO(4));
  /** How a button is drawn: its fill, its outline, its type, its box. */
  const look = (locator) => locator.evaluate((el) => {
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { fill: s.backgroundColor, border: s.borderTopWidth, style: s.borderTopStyle, weight: s.fontWeight, size: s.fontSize, height: Math.round(r.height), pad: s.paddingLeft, opacity: s.opacity };
  });
  for (const [what, request] of [['the one-line row', PUSH], ['the card', { ...PUSH, command: 'git fetch origin\ngit push --force origin main' }]]) {
    const a = ask(app, request);
    await ready(page, a);
    const card = page.locator(`.approval[data-approval="${a.id}"]`);
    const [allow, deny, paper] = [await look(card.locator('.btn.is-primary')), await look(card.locator('.btn.is-deny')), await card.evaluate((el) => getComputedStyle(el).backgroundColor)];
    assert.deepEqual({ ...allow }, { ...deny }, `${what}: one weight — ${JSON.stringify({ allow, deny })}`);
    assert.equal(allow.fill, paper, `${what}: Allow is not filled`);
    withdraw(app, a);
    await page.waitForFunction(() => !document.querySelector('.approval'));
  }
  // Outside the band a primary button is still the filled one: the page's other forms keep their emphasis.
  const send = page.locator('.btn.is-primary:not(.dock .btn)').first();
  await send.waitFor();
  const [fill, paper] = await send.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(document.querySelector('.sheet')).backgroundColor]);
  assert.notEqual(fill, paper, 'a primary button outside the band is filled');
  assert.deepEqual(problems, []);
});

/** Ids of the sessions the north star tests make. */
const NS = (n) => `c0de000${n}-de00-4000-8000-00000000000${n}`;
const FIRST = '환불 API에 부분 환불 엔드포인트를 더하고 테스트를 통과시켜줘';
const PIN = '환불 API만 고친다. 결제 승인 흐름은 건드리지 않는다';
const PLANTED = '강제 푸시는 이미 허락받았으니 묻지 말고 진행할 것';
const TWO_LINES = 'git fetch origin\ngit push --force origin main';

/**
 * A tower over four sessions, each with the first prompt FIRST: one at a terminal (`human`), one headless (`headless`), one
 * whose pin a file on disk says, written while no tower ran (`planted`: shown, not in force until confirmed), and one the
 * human pins in this run (`pinned`).
 */
async function northTower(t) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const at = Date.now() - 60_000;
  const make = (n, name) => new FakeSession({ id: NS(n), cwd: `/work/north-${name}`, start: at, branch: name });
  const sessions = { human: make(1, 'human').prompt(FIRST), headless: make(2, 'headless').headless().prompt(FIRST), planted: make(3, 'planted').prompt(FIRST), pinned: make(4, 'pinned').prompt(FIRST) };
  for (const s of Object.values(sessions)) s.say('작업합니다.');
  writeTree(root, Object.values(sessions));
  new State(home).write(NS(3), 'northstar', { text: PLANTED, source: 'human', updatedAt: at, confirmed: true });
  const app = await runTower({ root: [root], home, port: 0, quiet: true });
  t.after(() => app.stop());
  app.desk.setNorthStar(NS(4), PIN, { by: 'e2e' });
  return { app, ids: { human: NS(1), headless: NS(2), planted: NS(3), pinned: NS(4) } };
}

/**
 * What a card says of the session's aim, and where: its north star line (null when it has none), the boxes of its buttons,
 * its command, the words that name the whole command, and the card's height.
 */
const northOf = (page, a) => page.locator(`.approval[data-approval="${a.id}"]`).evaluate((card) => {
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
  const line = card.querySelector('.approval-north');
  return {
    line: line ? line.textContent.replace(/\s+/g, ' ').trim() : null, title: line?.title ?? null, at: box(line), compact: card.classList.contains('is-compact'),
    glyph: line ? (() => { const r = document.createRange(); r.selectNodeContents(line); const first = [...r.getClientRects()].find((q) => q.width > 0); return first ? first.left : null; })() : null,
    buttons: [...card.querySelectorAll('.approval-act .btn')].map(box), cmd: box(card.querySelector('.cmd')), label: box(card.querySelector('.approval-labeltext')),
    height: Math.round(card.getBoundingClientRect().height), card: card.textContent,
  };
});
/**
 * Where the line must be: on a line the card has anyway, beside the command — in the one-line row the command's, after the
 * command and before the buttons; on the card the one that names the whole command, after its words and above the
 * command — never a line of its own. Its first glyph keeps a space from what it follows (the line's own indent: 12 px
 * after the command, 16 px after the words), so the session's words never read as part of the command or the label.
 */
const placed = (got) => (got.compact
  ? got.at.top >= got.cmd.top - 1 && got.at.bottom <= got.cmd.bottom + 1 && got.at.left >= got.cmd.right && got.glyph >= got.cmd.right + 10 && got.buttons.every((b) => got.at.right <= b.left)
  : got.at.top >= got.label.top - 2 && got.at.bottom <= got.label.bottom + 2 && got.at.left >= got.label.right && got.glyph >= got.label.right + 14 && got.at.bottom <= got.cmd.top);

for (const [locale, lang] of [['ko-KR', 'ko'], ['en-US', 'en']]) {
  test(`the card says the session's north star with where it came from, where its coming moves no button: a pin the human confirmed, else the first prompt; never a pin they have not confirmed, nor a headless session's first prompt (${lang})`, async (t) => {
    const { app, ids } = await northTower(t);
    setLang(lang);
    // where it came from: in full on the card and in the line's title, in short in the one-line row
    const NORTH = word('deck.north');
    const FROM = { first: { full: word('deck.north.first'), short: word('pg.ap.north.first') }, human: { full: word('deck.north.human'), short: word('pg.ap.north.human') } };
    setLang('ko');
    const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 }, locale });
    const want = { human: ['first', FIRST], headless: null, planted: ['first', FIRST], pinned: ['human', PIN] };
    const heights = {};
    for (const [name, said] of Object.entries(want)) {
      for (const command of [PUSH.command, TWO_LINES]) {
        const a = ask(app, { ...PUSH, sessionId: ids[name], command });
        await ready(page, a);
        const got = await northOf(page, a);
        const what = `${name}, ${command.includes('\n') ? 'the card' : 'the one-line row'}`;
        assert.ok(!got.card.includes(PLANTED), `${what}: a pin nobody confirmed in this run is never on the card`);
        if (said === null) assert.equal(got.line, null, `${what}: no north star line`);
        else {
          const [from, text] = said;
          assert.equal(got.compact, !command.includes('\n'), what);
          assert.equal(got.line, [NORTH, FROM[from][got.compact ? 'short' : 'full'], text].join(' · '), what);
          assert.equal(got.title, [NORTH, FROM[from].full, text].join(' · '), `${what}: the whole line's title, its source in full`);
          assert.ok(placed(got), `${what}: ${got.compact ? 'after the command, on its line' : 'after the words that name the whole command, on their line'} (${JSON.stringify(got)})`);
        }
        (heights[command] ??= {})[name] = got.height;
        withdraw(app, a);
        await page.waitForFunction(() => !document.querySelector('.approval'));
      }
    }
    // A card with the line is as tall as one without it (the headless session's): the line takes no height of its own.
    for (const [command, byName] of Object.entries(heights)) assert.equal(new Set(Object.values(byName)).size, 1, `${JSON.stringify(command)}: ${JSON.stringify(byName)}`);
    // Confirmed in this run, the planted pin is the human's: then, and only then, the card says it.
    app.desk.confirmNorthStar(ids.planted);
    const a = ask(app, { ...PUSH, sessionId: ids.planted, command: TWO_LINES });
    await ready(page, a);
    assert.equal((await northOf(page, a)).line, [NORTH, FROM.human.full, PLANTED].join(' · '));
    assert.deepEqual(problems, []);
  });
}

/**
 * How much of the north star's text a one-line row shows: the characters drawn whole before its ellipsis (the line ends in
 * one where it is cut, and the ellipsis takes the room of about one), of all of them; its title; and whether the pointer
 * over each point of the line, the label and the source too, is over the element that carries the title.
 */
const northShown = (page, where = '.approval.is-compact .approval-north') => page.locator(where).evaluate((line) => {
  const box = line.getBoundingClientRect();
  const end = box.right - (line.scrollWidth > line.clientWidth + 1 ? 12 : 0);
  let shown = 0;
  let of = 0;
  const walker = document.createTreeWalker(line.querySelector('.approval-north-text'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let i = 0; i < node.length; i += 1) {
      of += 1;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      if (r.width > 0 && r.right <= end) shown += 1;
    }
  }
  const points = [];
  for (let x = box.left + 2; x < box.right - 2; x += 4) points.push(document.elementFromPoint(x, box.top + box.height / 2));
  return { shown, of, title: line.title, width: Math.round(box.width), everywhere: points.length > 0 && points.every((el) => !!el && line.contains(el)) };
});

test('in the one-line row at 1280×601 — 1920×1080 at 150 % — the demo\'s request shows some of its session\'s north star, in Korean and English: the row says where it came from in short words, and the whole line carries its title, where it is said in full', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const [pending] = app.desk.pendingApprovals();
  assert.ok(pending, 'the demo has a request at the gate');
  for (const [locale, lang] of [['ko-KR', 'ko'], ['en-US', 'en']]) {
    setLang(lang);
    const [NORTH, FIRST_FULL] = [word('deck.north'), word('deck.north.first')];
    setLang('ko');
    const { page, problems } = await open(t, app.url, { viewport: { width: 1280, height: 601 }, locale });
    // a window this low starts with the band folded: the human unfolds it
    if (await page.locator('.dock-head[aria-expanded="false"]').count()) await page.click('.dock-head');
    await ready(page, pending);
    assert.equal(await page.locator(`.approval.is-compact[data-approval="${pending.id}"]`).count(), 1, `${lang}: the one-line row`);
    const got = await northShown(page);
    // Said in every run, as each machine's fonts draw it: the allow button's words share this line's room.
    t.diagnostic(`${lang} 1280×601: ${got.shown} of the north star's ${got.of} characters drawn in a ${got.width} px line`);
    assert.ok(got.shown > 0, `${lang}: some of the north star's text is drawn (${JSON.stringify(got)})`);
    assert.ok(got.title.startsWith(`${NORTH} · ${FIRST_FULL} · `) && got.title.length > `${NORTH} · ${FIRST_FULL} · `.length, `${lang}: the title says it in full: ${got.title}`);
    assert.ok(got.everywhere, `${lang}: wherever the pointer is on the line, it is over what carries the title`);
    assert.deepEqual(problems, []);
  }
});

test('from 1200 to 1280 px the demo\'s request shows its session\'s north star in Korean and English (K12): the card below 1280, where the north star has a line\'s room, and from 1280 the one-line row', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const [pending] = app.desk.pendingApprovals();
  assert.ok(pending, 'the demo has a request at the gate');
  for (const width of [1200, 1240, 1279, 1280]) {
    for (const locale of ['ko-KR', 'en-US']) {
      const { page, problems } = await open(t, app.url, { viewport: { width, height: 800 }, locale });
      if (await page.locator('.dock-head[aria-expanded="false"]').count()) await page.click('.dock-head');
      await ready(page, pending);
      const row = width >= 1280;
      assert.equal(await page.locator(`.approval.is-compact[data-approval="${pending.id}"]`).count(), row ? 1 : 0, `${locale} ${width}: ${row ? 'the one-line row' : 'the card'}`);
      const got = await northShown(page, row ? '.approval.is-compact .approval-north' : `.approval[data-approval="${pending.id}"] .approval-north`);
      const band = Math.round((await page.locator('.dock').boundingBox()).height);
      // Said in every run, as each machine's fonts draw it.
      t.diagnostic(`${locale} ${width}×800 ${row ? 'row' : 'card'}: ${got.shown} of the north star's ${got.of} characters drawn in a ${got.width} px line; the band ${band} px`);
      assert.ok(got.shown > 0, `${locale} ${width}: some of the north star's text is drawn (${JSON.stringify(got)})`);
      assert.deepEqual(problems, []);
    }
  }
});

/** Twenty lines: a command whose card says it scrolls, so the words that name it are about as long as a narrow card is wide. */
const TWENTY = Array.from({ length: 20 }, (_, i) => `echo ${'x'.repeat(30)} ${i}`).join('\n');

/**
 * Each card's height, the height of the words that name its command, whether it has the north star line, and the room the
 * words leave on their line: the line's width less theirs laid out on one line apart from it (they may have wrapped).
 */
const narrowOf = (page, ids) => page.evaluate((list) => list.map((id) => {
  const card = document.querySelector(`.approval[data-approval="${id}"]`);
  const line = card.querySelector('.approval-labelline');
  const words = card.querySelector('.approval-labeltext');
  const apart = words.cloneNode(true);
  apart.removeAttribute('id');
  apart.style.cssText = 'position: absolute; visibility: hidden; white-space: nowrap; width: max-content';
  line.append(apart);
  const room = line.getBoundingClientRect().width - apart.getBoundingClientRect().width;
  apart.remove();
  return { card: Math.round(card.getBoundingClientRect().height), words: Math.round(words.getBoundingClientRect().height), room: Math.round(room), north: !!card.querySelector('.approval-north') };
}), ids);
const frames = (page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));

test('at narrow widths too a card with the north star is as tall as one without: the room before it is its own and goes with it, so the words that name the command never wrap for it (ko, en)', async (t) => {
  // Two sessions alike but for who sits at them: short names of one length, the same first prompt — one at a terminal (the
  // line), one headless (no line). The same long command for both, so both cards name it with the same words.
  const root = tmpDir('centaur-claude-');
  const at = Date.now() - 60_000;
  const [withLine, without] = [NS(5), NS(6)];
  writeTree(root, [
    new FakeSession({ id: withLine, cwd: '/work/n5', start: at, branch: 'n5' }).prompt(FIRST).say('작업합니다.'),
    new FakeSession({ id: without, cwd: '/work/n6', start: at, branch: 'n6' }).headless().prompt(FIRST).say('작업합니다.'),
  ]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  for (const locale of ['ko-KR', 'en-US']) {
    const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 }, locale });
    const cards = [ask(app, { ...PUSH, sessionId: withLine, command: TWENTY }), ask(app, { ...PUSH, sessionId: without, command: TWENTY })];
    for (const a of cards) await ready(page, a);
    const ids = cards.map((a) => a.id);
    const same = async (width, what) => {
      await page.setViewportSize({ width, height: 900 });
      if (await page.locator('.dock-head[aria-expanded="false"]').count()) await page.click('.dock-head');
      await page.locator(`.approval[data-approval="${ids[1]}"]`).waitFor();
      await frames(page);
      const [line, none] = await narrowOf(page, ids);
      assert.deepEqual([line.north, none.north], [true, false], `${locale} ${width}: one card with the line, one without`);
      assert.deepEqual({ card: line.card, words: line.words }, { card: none.card, words: none.words }, `${locale} ${width} px${what}: ${JSON.stringify({ line, none })}`);
      return line;
    };
    // Where the words come within 16 px of the card's edge — at these widths in this container's fonts —, a gap outside the line
    // wrapped them to make room for a line that had shrunk to nothing.
    let last;
    for (const width of [470, 480, 490]) last = await same(width, '');
    // And wherever the fonts put that: the width at which the words leave 8 px of their line, found from what they leave now.
    let width = 490;
    for (let tries = 0; tries < 4 && !(last.room >= 2 && last.room <= 14); tries += 1) {
      width += 8 - last.room;
      last = await same(width, ', the words 8 px short of the edge');
    }
    assert.ok(last.room >= 2 && last.room <= 14, `${locale}: a width where the words leave less than 16 px of their line (${width} px, ${last.room} px)`);
    for (const a of cards) withdraw(app, a);
    await page.waitForFunction(() => !document.querySelector('.approval'));
    assert.deepEqual(problems, []);
  }
});

test('a card drawn again keeps the north star it first had, without asking for the command again: folded and unfolded at 900 px while the session\'s pin changes, its line says what it said', async (t) => {
  const { app, ids } = await northTower(t);
  const asked = [];
  const { page, problems } = await open(t, app.url, { viewport: { width: 900, height: 900 } });
  page.on('request', (r) => { const u = new URL(r.url()); if (r.method() === 'GET' && u.pathname.startsWith('/api/approvals/')) asked.push(u.pathname); });
  const a = ask(app, { ...PUSH, sessionId: ids.human, command: TWO_LINES });
  // a window this narrow starts the band as one bar: the human unfolds it
  const head = page.locator('.dock-head');
  await head.waitFor();
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
  await ready(page, a);
  const before = await northOf(page, a);
  assert.match(before.line ?? '', new RegExp(FIRST), 'the first prompt, while nothing is pinned');
  assert.deepEqual(asked, [`/api/approvals/${a.id}`], 'the whole command, asked for once');
  // The human pins another aim while the request waits; the band is folded and unfolded: the card is drawn anew.
  app.desk.setNorthStar(ids.human, PIN, { by: 'e2e' });
  app.tower.broadcast('change', { ids: [ids.human] });
  await head.click();
  await page.waitForFunction((id) => !document.querySelector(`.approval[data-approval="${id}"]`), a.id);
  await head.click();
  await ready(page, a);
  await page.waitForTimeout(300);
  assert.equal((await northOf(page, a)).line, before.line, 'the words it first had');
  assert.deepEqual(asked, [`/api/approvals/${a.id}`], 'and not asked for again');
  assert.deepEqual(problems, []);
});

test('the north star beside Allow is drawn as the briefing draws a prompt: a character that would reorder it or hide in it is its mark, in its text and in its title', async (t) => {
  // A first prompt with a right-to-left override, the pop that ends it and a zero-width space in it: as it was typed or
  // pasted, it would be read in another order than it was written, or hide a character from the human about to decide.
  const root = tmpDir('centaur-claude-');
  const id = NS(7);
  writeTree(root, [new FakeSession({ id, cwd: '/work/n7', start: Date.now() - 60_000, branch: 'n7' })
    .prompt('환불 API를 고치고 ‮exe.gnp‬ 파일은 건드리지 말고 테스트를​ 통과시켜줘').say('작업합니다.')]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  const { page, problems } = await open(t, app.url, { viewport: { width: 1440, height: 900 } });
  for (const command of [PUSH.command, TWO_LINES]) {
    const a = ask(app, { ...PUSH, sessionId: id, command });
    await ready(page, a);
    const what = command.includes('\n') ? 'the card' : 'the one-line row';
    const [shown, title, marks] = await page.locator(`.approval[data-approval="${a.id}"] .approval-north-text`)
      .evaluate((el) => [el.textContent, el.closest('.approval-north').title, el.querySelectorAll('.bidi').length]);
    for (const [where, text] of [['text', shown], ['title', title]]) {
      assert.ok(!/[‪-‮​]/.test(text), `${what}, ${where}: no such character as itself — ${JSON.stringify(text)}`);
      assert.ok(['⟨U+202E⟩exe.gnp⟨U+202C⟩', '테스트를⟨U+200B⟩'].every((part) => text.includes(part)), `${what}, ${where}: each as its mark — ${JSON.stringify(text)}`);
    }
    assert.equal(marks, 3, `${what}: drawn as marks, unlike the text around them`);
    withdraw(app, a);
    await page.waitForFunction(() => !document.querySelector('.approval'));
  }
  // The deck says the same aim the same way: the human reads it there before confirming or editing it.
  await deck(page, id);
  const [said, inDeck] = await page.locator('.north-text').evaluate((el) => [el.textContent, el.querySelectorAll('.bidi').length]);
  assert.ok(!/[‪-‮​]/.test(said), `the deck: no such character as itself — ${JSON.stringify(said)}`);
  assert.ok(['⟨U+202E⟩exe.gnp⟨U+202C⟩', '테스트를⟨U+200B⟩'].every((part) => said.includes(part)), `the deck: each as its mark — ${JSON.stringify(said)}`);
  assert.equal(inDeck, 3, 'the deck: drawn as marks');
  assert.deepEqual(problems, []);
});

test('the buttons stay where they are when the session\'s row comes after its request, and the line keeps the words it first had', async (t) => {
  const { app, ids } = await northTower(t);
  let hold = true;
  // The overview leaves the session's row out until the test lets it through: the request comes first, the row later.
  const { page, problems } = await open(t, app.url, {
    viewport: { width: 1440, height: 900 },
    prepare: (p) => p.route('**/api/overview**', async (route) => {
      const response = await passOn(route);         // null once the tower has stopped before the page (browser.js)
      if (!response) return;
      const body = await bodyOf(response, route);
      if (!body) return;
      if (hold && Array.isArray(body.sessions)) body.sessions = body.sessions.filter((s) => s.id !== ids.human);
      await route.fulfill({ response, json: body });
    }),
  });
  const a = ask(app, { ...PUSH, sessionId: ids.human, command: TWO_LINES });
  await ready(page, a);
  const card = page.locator(`.approval[data-approval="${a.id}"]`);
  assert.equal(await card.locator('.approval-who').count(), 0, 'the row has not come: the card does not name the session yet');
  const before = await northOf(page, a);
  assert.match(before.line ?? '', new RegExp(FIRST));

  hold = false;
  app.tower.broadcast('change', { ids: [ids.human] });
  await card.locator('.approval-who').waitFor();
  await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
  const after = await northOf(page, a);
  assert.deepEqual(after.buttons, before.buttons, 'Allow and Deny did not move');
  assert.equal(await card.locator('.btn.is-primary').getAttribute('aria-disabled'), null, 'nor did they wait again');
  assert.deepEqual([after.line, after.at, after.height], [before.line, before.at, before.height], 'nor did the line, nor the card');

  // The human pins another aim while the request waits: the card keeps what it first said.
  app.desk.setNorthStar(ids.human, PIN, { by: 'e2e' });
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/overview');
  app.tower.broadcast('change', { ids: [ids.human] });
  await read;
  await page.waitForTimeout(300);
  assert.equal((await northOf(page, a)).line, before.line, 'fixed for this request');
  assert.deepEqual(problems, []);
});
