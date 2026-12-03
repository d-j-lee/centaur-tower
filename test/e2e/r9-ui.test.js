// End-to-end, round 9: a session id that is a file name with any character in it, a command that holds
// characters which reorder the text around them, and the writes whose controls stay on under the focus.
// Each test gets its own tower.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { buildDemo } from '../../src/demo/scenarios.js';

const { chromium } = createRequire(import.meta.url)('playwright');

const MIN = 60_000;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;
/** The id of the n-th demo session (see src/demo/scenarios.js). */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser?.close(); });

/** A finished session whose report waits to be read. */
const finished = (id, n, now) => new FakeSession({ id, cwd: `/work/zz-fleet-${n}`, start: 0, branch: `b${n}` }).prompt(`task ${n}`).end(`done ${n}`).endAt(now - n * MIN);

/** A demo tower and `extra` more sessions whose report waits to be read (61, 62, …), plus `more`. */
async function start(t, extra = 5, more = []) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const now = Date.now();
  writeTree(app.index.roots[0], [...Array.from({ length: extra }, (_, i) => finished(EXTRA(61 + i), 61 + i, now)), ...more.map((make) => make(now))]);
  await app.index.scan();
  return app;
}

/** The demo's sessions under a tower that files no request by itself: every request on the page is the test's own. */
async function calm(t, more = []) {
  const root = tmpDir('centaur-claude-');
  const now = Date.now();
  writeTree(root, [...buildDemo().sessions, ...more.map((make) => make(now))]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/** Files an approval request the way the hook endpoint does, and tells open pages. */
function ask(app, request) {
  const a = app.desk.requestApproval({ tool: 'Bash', segment: request.command, why: '', cwd: null, ...request });
  app.tower.broadcast('approval', { id: a.id, sessionId: a.sessionId });
  app.tower.broadcast('change', { ids: [a.sessionId] });
  return a;
}

/** Opens a page in a fresh browser profile and collects anything that went wrong on it. */
async function open(t, url, { prepare, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  if (prepare) await prepare(page);
  await page.goto(url);
  await page.waitForSelector('.strip');
  return { page, problems };
}

/** Two frames: whatever the page was about to draw or do has been drawn and done. */
const drawn = (page) => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
/** The session the address names, as the page reads it (the browser writes some characters of an id escaped there). */
const at = (page) => page.evaluate(() => decodeURIComponent(location.hash));
/** The session of the strip that has the focus, or what has the focus when it is not a strip. */
const focused = (page) => page.evaluate(() => document.activeElement.dataset?.session ?? document.activeElement.tagName);

/** The sessions whose strip the rack shows, in the order it shows them. */
const shown = (page) => page.locator('.rack-pane a.strip').evaluateAll((strips) => strips.map((el) => el.dataset.session));

/** Resolves once the deck on screen is this session's, with its strip marked in the rack where it has one. */
async function opened(page, id) {
  await page.waitForFunction((sid) => {
    const title = document.querySelector('.deck h1');
    const mark = [...document.querySelectorAll('.strip')].find((el) => el.dataset.session === sid);
    return decodeURIComponent(location.hash) === `#/s/${sid}` && !!title && (!mark || (mark.classList.contains('is-selected') && title.textContent === mark.querySelector('.strip-intent').textContent));
  }, id);
  await drawn(page);
}

async function deck(page, id) {
  await page.evaluate((h) => { location.hash = h; }, `#/s/${encodeURIComponent(id)}`);
  await opened(page, id);
}

// ── U1: j and k through strips whose session id holds a character a selector would read as syntax ───

test('U1: j and k reach, open and focus the strip of a session whose id holds a quote, a bracket or a backslash, from above and from below', async (t) => {
  // A Windows file name cannot hold " or \: there only the ids a file name may hold are written.
  const odd = ["notes 'draft' 1", 'brackets [x] 2', ...(process.platform === 'win32' ? [] : ['notes "draft" 3', 'back\\slash 4'])];
  const app = await start(t, 5, odd.map((id, i) => (now) => new FakeSession({ id, cwd: `/work/zz-odd-${i}`, start: 0, branch: `odd${i}` }).prompt(`odd task ${i}`).end('done').endAt(now - (61.5 + i) * MIN)));
  const { page, problems } = await open(t, app.url);
  await page.click('.bay.st-idle .bay-head');
  for (const id of odd) {
    const order = await shown(page);
    const n = order.indexOf(id);
    assert.ok(n > 0 && n < order.length - 1, `${id}: its strip has a strip above it and one below (${n} of ${order.length})`);
    // From the strip above, with the focus on it: j opens the odd session and takes the focus to its strip.
    await page.locator('.rack-pane a.strip').nth(n - 1).click();
    await opened(page, order[n - 1]);
    await page.keyboard.press('j');
    await opened(page, id);
    assert.deepEqual([await at(page), await focused(page)], [`#/s/${id}`, id], `${id}: j from the strip above opens it and the focus is on its strip`);
    // On past it, and back from below.
    await page.keyboard.press('j');
    await opened(page, order[n + 1]);
    assert.equal(await focused(page), order[n + 1], `${id}: j goes on past it`);
    await page.keyboard.press('k');
    await opened(page, id);
    assert.deepEqual([await at(page), await focused(page)], [`#/s/${id}`, id], `${id}: k from the strip below opens it and the focus is on its strip`);
    // With the focus anywhere else, j and k still step to it and leave the focus where it is.
    await page.focus('.top .brand');
    await page.keyboard.press('k');
    await opened(page, order[n - 1]);
    await page.keyboard.press('j');
    await opened(page, id);
    assert.equal(await page.evaluate(() => document.activeElement.matches('.top .brand')), true, `${id}: j with the focus on the header leaves it there`);
  }
  assert.deepEqual(problems, []);
});

// ── U2: a command shows every character it holds, in the order it runs ────────────────────────────

const REORDERS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const ALL = '\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\u200E\u200F\u061C';
/** What the human must read for a command: each character that reorders text, written as its code point. */
const escaped = (s) => s.replace(REORDERS, (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

/**
 * How an element reads on screen: its text, how many reordering characters are left in it, the escapes
 * (elements whose text is one ⟨U+XXXX⟩) and whether each is drawn unlike the text around it, and how many
 * characters stand left of the one before them on the same line — none, for text that reads left to right.
 */
function reading(el) {
  const text = el.textContent;
  const controls = (text.match(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g) || []).length;
  const marks = [...el.querySelectorAll('*')].filter((m) => /^⟨U\+[0-9A-F]{4}⟩$/.test(m.textContent));
  const unlike = marks.filter((m) => {
    const own = getComputedStyle(m);
    const around = getComputedStyle(m.parentElement);
    return own.color !== around.color || own.backgroundColor !== around.backgroundColor;
  }).length;
  const boxes = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    for (let i = 0; i < node.data.length; i += 1) {
      if (/\s/.test(node.data[i])) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const box = [...range.getClientRects()].find((b) => b.width > 0);
      if (box) boxes.push({ c: node.data[i], x: box.left + box.width / 2, y: box.top + box.height / 2, h: box.height });
    }
  }
  const backwards = [];
  for (let i = 1; i < boxes.length; i += 1) {
    const [a, b] = [boxes[i - 1], boxes[i]];
    if (Math.abs(a.y - b.y) < Math.min(a.h, b.h) / 2 && b.x <= a.x) backwards.push(`${a.c}${b.c}`);
  }
  return { text, controls, marks: marks.length, unlike, backwards };
}

/** reading() of the first element that matches, as the assertions below compare it. */
const readOf = (locator) => locator.first().evaluate(reading);
const reads = (got, text, label) => {
  assert.equal(got.text, text, `${label}: the text, with each reordering character as its code point`);
  assert.deepEqual([got.controls, got.backwards], [0, []], `${label}: no reordering character is left, and it reads left to right`);
  assert.equal(got.unlike, got.marks, `${label}: every escape is drawn unlike the text around it`);
};

test('U2: the approval card shows each character that reorders text as a visible escape, and the command reads left to right — the whole command, the matched part, the folded bar', async (t) => {
  const app = await calm(t);
  // The finding's command: an override that would show /home/user/project backwards, as a junk relative path.
  const whole = `rm -rf "\u202E" /home/user/project "\u202C"`;
  const part = `rm -rf "\u2067" /home/user/project "\u2069"`;
  const inner = `cd /work/app && ${part} && echo ${ALL}`;
  ask(app, { sessionId: DEMO(4), command: whole, rule: 'recursive-delete', cwd: '/work/infra' });
  ask(app, { sessionId: DEMO(2), command: inner, segment: part, rule: 'recursive-delete', cwd: '/work/\u202Eppa' });
  const { page, problems } = await open(t, app.url);
  await page.waitForSelector('.dock .approval .cmd');
  const cards = page.locator('.dock .approval');
  assert.equal(await cards.count(), 2);

  const first = cards.filter({ hasText: 'infra' });
  reads(await readOf(first.locator('.cmd')), escaped(whole), 'whole command');
  assert.equal(escaped(whole), 'rm -rf "⟨U+202E⟩" /home/user/project "⟨U+202C⟩"');
  assert.equal(await first.locator('.approval-segment').count(), 0, 'a command that matched as a whole is shown once');

  const second = cards.nth(1);
  reads(await readOf(second.locator('.approval-segment')), escaped(part), 'matched part');
  reads(await readOf(second.locator('.cmd')), escaped(inner), 'whole command around the matched part');
  reads(await readOf(second.locator('.cmd mark')), escaped(part), 'the matched part marked in the whole command');
  assert.equal((await readOf(second.locator('.cmd'))).marks, 2 + ALL.length, 'one escape for each reordering character');
  reads(await readOf(second.locator('.approval-meta .mono')), escaped('/work/\u202Eppa'), 'the directory it runs in');
  assert.match(await second.locator('.approval-label').last().innerText(), new RegExp(`${inner.length}자`), 'the length stated is the command\'s own');

  // Right-to-left letters are drawn in the order they run, too: no argument changes places on screen.
  const rtl = 'rm -rf ./\u05D0 1 2 \u05D1';
  ask(app, { sessionId: DEMO(3), command: rtl, rule: 'recursive-delete', cwd: '/work/web' });
  await page.waitForFunction(() => document.querySelectorAll('.dock .approval').length === 3);
  reads(await readOf(cards.nth(2).locator('.cmd')), rtl, 'right-to-left letters');

  // The bar a band folds into shows the first request the same way.
  const narrow = await open(t, app.url, { viewport: { width: 900, height: 800 } });
  await narrow.page.waitForSelector('.dock-first code');
  reads(await readOf(narrow.page.locator('.dock-first code')), escaped(whole), 'folded bar');
  assert.deepEqual([...problems, ...narrow.problems], []);
});

test('U2: a command shows its reordering characters as visible escapes in the briefing, the deck\'s check, its commands, its story and its resume line — and what is copied is the line itself', async (t) => {
  const id = EXTRA(81);
  const cmd = `npm test -- "${ALL}" /home/user/project`;
  const cwd = '/work/zz-bidi/\u2067x\u2069';
  const app = await calm(t, [(now) => new FakeSession({ id, cwd, start: 0, branch: 'bidi' })
    .prompt('fix the parser')
    .tool('Edit', { file_path: '/work/zz-bidi/src/p.js', old_string: 'a', new_string: 'b' }, { text: 'The file has been updated.' })
    .tool('Bash', { command: cmd }, { error: 'Exit code 1\n1 failing' })
    .end('tests fail')
    .endAt(now - MIN)]);
  const { page, problems } = await open(t, app.url, {
    prepare: (p) => p.addInitScript(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied.push(String(text)); } } });
    }),
  });
  const text = escaped(cmd);
  assert.equal((text.match(/⟨U\+/g) || []).length, 12);

  // The briefing: the check that fails is named by its command.
  const item = page.locator('.queue-item', { hasText: 'npm test' });
  reads(await readOf(item.locator('.queue-what [translate="no"]')), text, 'briefing');

  await deck(page, id);
  const check = page.locator('.gauge.is-evidence small.line .mono');
  reads(await readOf(check), text, 'the check the evidence rests on');
  assert.equal(await check.getAttribute('title'), text, 'its tooltip holds the same escapes');

  // The story: the step's chip, and the call itself once the chip is opened.
  const chip = page.locator('.chip', { hasText: 'npm test' });
  reads(await readOf(chip.locator('.what')), text, 'the story step');
  await chip.click();
  const call = await readOf(page.locator('.items .item-main > span[translate="no"]', { hasText: 'npm test' }));
  assert.ok(call.text.endsWith(text), `the story's tool call: ${call.text}`);
  reads({ ...call, text }, text, 'the story\'s tool call');

  await page.locator('.tabs .tab').nth(3).click();
  reads(await readOf(page.locator('.tabpanel tbody .mono')), text, 'the commands tab');

  // The resume line: a folder name that reorders text is not pasted into a shell at all — the line has no cd, and
  // says why beside it — and what is copied is what is shown.
  const line = `claude --resume ${id}`;
  await page.locator('.deck-actions .btn').last().click();
  await page.waitForSelector('.resume-row .resume-box');
  reads(await readOf(page.locator('.resume-row code')), escaped(line), 'the resume line');
  assert.match(await page.locator('.resume-row .resume-for').innerText(), /폴더 이름에 줄바꿈이나 제어 문자가 있어 cd를 넣지 않았습니다/);
  assert.equal(await page.evaluate(() => window.__copied.at(-1)), line, 'what is copied is the line itself, every character of it');
  assert.deepEqual(problems, []);
});

// ── U3: Seen and Acknowledge do not stand the shortcuts down ──────────────────────────────────────

/**
 * Holds every request to this address until released; `asked` resolves once one has arrived, and the promise
 * `release()` returns once the tower's answer to it has reached the page.
 */
async function gate(page, pattern) {
  let open;
  let arrived;
  const held = new Promise((resolve) => { open = resolve; });
  const asked = new Promise((resolve) => { arrived = resolve; });
  await page.route(pattern, async (route) => {
    arrived();
    await held;
    await route.continue().catch(() => route.abort('connectionrefused').catch(() => {}));
  });
  const release = async () => {
    const answered = page.waitForResponse((res) => res.request().method() !== 'GET' && !res.url().endsWith('/presence'));
    open();
    await answered;
  };
  return { release, asked };
}

/** The next click in the page is followed, in the same task, by a keydown of each key on whatever has the focus then. */
const keysWithClick = (page, keys) => page.evaluate((list) => {
  window.addEventListener('click', () => {
    for (const key of list) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    window.__afterKeys = location.hash;
  }, { once: true });
}, keys);
const afterKeys = (page) => page.evaluate(() => window.__afterKeys);

test('U3: Seen and Acknowledge stay on, with the focus on them, while they ask: a shortcut pressed then fires — after a click, Enter or Space; Cancel still holds its keys', async (t) => {
  const app = await start(t);
  const { page, problems } = await open(t, app.url);
  const seen = '.deck-actions .btn >> nth=0';

  for (const [how, id] of [['click, keys in its task', EXTRA(61)], ['click', EXTRA(62)], ['Enter', EXTRA(63)], ['Space', EXTRA(64)]]) {
    await deck(page, id);
    assert.equal(await page.locator(seen).textContent(), '확인함으로 표시');
    const out = await gate(page, '**/seen');
    if (how === 'click, keys in its task') {
      await keysWithClick(page, ['t']);
      await page.click(seen);
      await out.asked;
      assert.equal(await afterKeys(page), '#/timeline', 'Seen: a key in the same task as the click fires its shortcut');
    } else {
      if (how === 'click') await page.click(seen);
      else { await page.focus(seen); await page.keyboard.press(how); }
      await out.asked;
      assert.deepEqual(await page.evaluate(() => [document.activeElement.textContent, document.activeElement.disabled]), ['확인함으로 표시', false], `Seen (${how}): on, and the focus on it, while it asks`);
      const order = await shown(page);
      const next = order[order.indexOf(id) + 1];
      await page.keyboard.press('j');
      await page.waitForFunction((h) => location.hash === h, `#/s/${next}`, { timeout: 3000 }).catch(() => {});
      assert.equal(await at(page), `#/s/${next}`, `Seen (${how}): j, pressed while it asks, opens the next strip's session`);
    }
    await out.release();
    await page.waitForFunction((sid) => !([...document.querySelectorAll('.strip')].find((el) => el.dataset.session === sid)?.classList.contains('is-unread')), id);
    await page.unroute('**/seen');
  }

  // Acknowledge: the policy file changed while the tower ran.
  for (const [n, how] of [[1, 'click, keys in its task'], [2, 'click']]) {
    fs.writeFileSync(app.state.configFile(), JSON.stringify({ gate: { timeoutSec: 100 + n } }));
    await page.evaluate(() => { location.hash = '#/'; });
    await page.reload();
    const ack = page.locator('.notice .linkish');
    await ack.waitFor();
    const out = await gate(page, '**/api/policy/ack');
    if (how === 'click, keys in its task') {
      await keysWithClick(page, ['t']);
      await ack.click();
      await out.asked;
      assert.equal(await afterKeys(page), '#/timeline', 'Acknowledge: a key in the same task as the click fires its shortcut');
    } else {
      await ack.click();
      await out.asked;
      assert.equal(await page.evaluate(() => document.activeElement.textContent), '확인했음');
      const first = (await shown(page))[0];
      await page.keyboard.press('j');
      await page.waitForFunction((h) => location.hash === h, `#/s/${first}`, { timeout: 3000 }).catch(() => {});
      assert.equal(await at(page), `#/s/${first}`, 'Acknowledge: j, pressed while it asks, opens the first strip\'s session');
    }
    await out.release();
    await page.unroute('**/api/policy/ack');
  }

  // Cancel switches itself off while it asks: the keys typed then were meant for it, and reach no shortcut until its answer.
  await deck(page, DEMO(4));
  const cancel = page.locator('.directives .linkish');
  const out = await gate(page, '**/api/sessions/*/directives/*');
  await cancel.click();
  await out.asked;
  await page.keyboard.press('j');
  await page.keyboard.press('t');
  await drawn(page);
  assert.equal(await at(page), `#/s/${DEMO(4)}`, 'Cancel: no shortcut while it asks');
  await out.release();
  await page.waitForFunction(() => !document.querySelector('.directives .linkish'));
  await page.unroute('**/api/sessions/*/directives/*');
  await page.keyboard.press('t');
  await page.waitForFunction(() => location.hash === '#/timeline');
  assert.deepEqual(problems, []);
});
