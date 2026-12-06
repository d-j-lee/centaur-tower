// End-to-end, round 10: a character that ends the paragraph it stands in (a carriage return, the information
// separators, NEL, the line and paragraph separators) inside a command, every place the page shows a command,
// and a session id that holds "%". Each test gets its own tower.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { buildDemo } from '../../src/demo/scenarios.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

const MIN = 60_000;
const EXTRA = (n) => `e00000${n}-de00-4000-8000-0000000000${n}`;
/** The id of the n-th demo session (see src/demo/scenarios.js). */
const DEMO = (n) => `${String(n).repeat(8).slice(0, 8)}-de00-4000-8000-${String(n).padStart(12, '0')}`;

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/**
 * A tower over the demo's sessions (unless `withDemo` is false) and `more`, which files no request by itself: every
 * request on the page is the test's own. No session's process counts as running here.
 */
async function tower(t, more = [], { withDemo = true } = {}) {
  const root = tmpDir('centaur-claude-');
  const now = Date.now();
  writeTree(root, [...(withDemo ? buildDemo().sessions : []), ...more.map((make) => make(now))]);
  const app = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => app.stop());
  return app;
}

/** A demo tower, where every session's process counts as running, and `more` sessions besides. */
async function demo(t, more = []) {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const now = Date.now();
  writeTree(app.index.roots[0], more.map((make) => make(now)));
  await app.index.scan();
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
  const seen = watchPage(page);
  if (prepare) await prepare(page);
  await page.goto(url);
  await waitOrTell(page, '.strip', seen);
  return { page, problems: seen.problems };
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

// ── What a command must read as ────────────────────────────────────────────────────────────────────

// The characters a command must not hold unseen: those that reorder the text around them, and those that end the
// paragraph they stand in (a carriage return that is not part of a CRLF, U+001C–U+001E, NEL) or the line (U+2028).
// A line feed is a line break, and so is a CRLF.
const HIDDEN = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u001C-\u001E\u0085\u2028\u2029]|\r(?!\n)/g;
/** What the human must read for a command: each of those characters written as its code point. */
const escaped = (s) => s.replace(HIDDEN, (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

/**
 * How each element reads on screen: its text, how many of the hidden characters are left in it, its escapes
 * (elements whose text is one ⟨U+XXXX⟩) and how many of them are drawn unlike the text around them, the pairs of
 * characters drawn out of the order they run in — the later one left of the earlier on the same line, or on a line
 * above it — and how many lines it takes. Self-contained: it runs in the page.
 */
function readAll(els) {
  const hidden = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u001C-\u001E\u0085\u2028\u2029]|\r(?!\n)/g;
  return els.map((el) => {
    const text = el.textContent;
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
        const code = node.data.charCodeAt(i);
        if (code >= 0xDC00 && code <= 0xDFFF) continue;                    // the second half of a pair is measured with the first
        if (/[\s\x00-\x1F\x7F-\x9F]/.test(node.data[i])) continue;         // nothing to see
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, code >= 0xD800 && code <= 0xDBFF ? i + 2 : i + 1);
        const box = [...range.getClientRects()].find((b) => b.width > 0);
        if (box) boxes.push({ c: node.data.slice(i, code >= 0xD800 && code <= 0xDBFF ? i + 2 : i + 1), x: box.left + box.width / 2, y: box.top + box.height / 2, h: box.height });
      }
    }
    const backwards = [];
    const rows = [];
    for (let i = 0; i < boxes.length; i += 1) {
      const b = boxes[i];
      if (!rows.some((y) => Math.abs(y - b.y) < b.h / 2)) rows.push(b.y);
      if (i === 0) continue;
      const a = boxes[i - 1];
      const sameLine = Math.abs(a.y - b.y) < Math.min(a.h, b.h) / 2;
      if ((sameLine && b.x <= a.x) || (!sameLine && b.y < a.y)) backwards.push(`${a.c}${b.c}`);
    }
    return { text, hidden: (text.match(hidden) || []).length, marks: marks.length, unlike, backwards, lines: rows.length };
  });
}
/** readAll() of the first element that matches, once there is one. */
const readOf = async (locator) => {
  await locator.first().waitFor({ state: 'attached' });
  return (await locator.evaluateAll(readAll))[0];
};

/** The element reads as `text` (each hidden character as its code point), with none left, every escape drawn as one, and in the order it runs. */
const reads = (got, text, label) => {
  assert.ok(got, `${label}: on the page`);
  assert.equal(got.text, text, `${label}: the text, with each hidden character as its code point`);
  assert.deepEqual([got.hidden, got.backwards], [0, []], `${label}: no hidden character is left, and it reads in the order it runs`);
  assert.equal(got.unlike, got.marks, `${label}: every escape is drawn unlike the text around it`);
};
/** Text in someone's own words, which may hold a command: every hidden character is shown as its code point (the words keep their direction). */
const marked = (got, text, label) => {
  assert.ok(got, `${label}: on the page`);
  assert.equal(got.text, text, `${label}: the text, with each hidden character as its code point`);
  assert.equal(got.hidden, 0, `${label}: no hidden character is left`);
  assert.equal(got.unlike, got.marks, `${label}: every escape is drawn unlike the text around it`);
};

const HE = ['\u05D0', '\u05D1'];
const AR = ['\u0627', '\u0628'];

// ── B1: a character that ends a paragraph does not end the run-order reading ─────────────────────

test('B1: a carriage return, NEL, U+001C–U+001E or a line or paragraph separator in a command is shown as a mark and the command still reads in the order it runs — on the approval card, its folded bar, and in every kind of box legible() draws in', async (t) => {
  const app = await tower(t);
  // The finding: a carriage return before a right-to-left run drew the home directory before "rm".
  const home = `rm -rf ./build\r${AR[0]} ~ ${AR[1]}`;
  const every = `rm -rf x\u0085${HE[0]} ~ ${HE[1]}\u2029${AR[0]} .. ${AR[1]}\u2028\u001C${HE[0]} /* ${HE[1]}\u001D\u001E ~`;
  // A line feed is a line break, and so is a CRLF: each line reads in the order it runs, the lines from the top.
  const lines = `cd /tmp\nrm -rf ./${HE[0]} 1 2 ${HE[1]}\r\nls ~\u2029${HE[0]} ~ ${HE[1]}`;
  ask(app, { sessionId: DEMO(4), command: home, rule: 'recursive-delete', cwd: `/work/in\r${HE[0]} fra ${HE[1]}` });
  const { page, problems } = await open(t, app.url);
  await page.waitForSelector('.dock .approval .cmd');
  const card = page.locator('.dock .approval').first();
  assert.equal(escaped(home), `rm -rf ./build⟨U+000D⟩${AR[0]} ~ ${AR[1]}`);
  reads(await readOf(card.locator('.cmd')), escaped(home), 'the whole command');
  reads(await readOf(card.locator('.approval-meta .mono')), escaped(`/work/in\r${HE[0]} fra ${HE[1]}`), 'the directory it runs in');

  ask(app, { sessionId: DEMO(2), command: every, rule: 'recursive-delete' });
  ask(app, { sessionId: DEMO(3), command: `echo start && ${lines}`, segment: lines, rule: 'recursive-delete' });
  await page.waitForFunction(() => document.querySelectorAll('.dock .approval').length === 3);
  const second = page.locator('.dock .approval').nth(1);
  reads(await readOf(second.locator('.cmd')), escaped(every), 'separators of every kind');
  assert.equal((await readOf(second.locator('.cmd'))).marks, 6, 'one escape for each');
  const third = page.locator('.dock .approval').nth(2);
  const whole = await readOf(third.locator('.cmd'));
  reads(whole, escaped(`echo start && ${lines}`), 'lines');
  assert.equal(whole.lines, 3, 'a line feed and a CRLF are line breaks, and nothing else is');
  reads(await readOf(third.locator('.approval-segment')), escaped(lines), 'the matched part, over lines');
  reads(await readOf(third.locator('.cmd mark')), escaped(lines), 'the matched part marked in the whole command');

  // The bar a band folds into shows the first request the same way.
  const narrow = await open(t, app.url, { viewport: { width: 900, height: 800 } });
  await narrow.page.waitForSelector('.dock-first code');
  reads(await readOf(narrow.page.locator('.dock-first code')), escaped(home), 'folded bar');

  // Every separator, before a right-to-left run that holds what a delete would take, in each kind of box a command is drawn in.
  const SEPS = { CR: '\r', CRLF: '\r\n', LF: '\n', PS: '\u2029', LS: '\u2028', NEL: '\u0085', FS: '\u001C', GS: '\u001D', RS: '\u001E', US: '\u001F', VT: '\u000B', FF: '\u000C', TAB: '\t' };
  const RTLS = { he: HE, ar: AR, adlam: ['\u{1E900}', '\u{1E901}'], arDigit: [AR[0], '\u0661'] };
  const PATTERNS = {
    'arg-after': (s, a, b) => `rm -rf ./build${s}${a} ~ ${b}`,
    'two-args': (s, a, b) => `rm -rf x${s}${a} ~ .. ${b}`,
    'sep-first': (s, a, b) => `rm -rf ${s}${a} ~ ${b}`,
    'ctl+sep': (s, a, b) => `rm -rf x\u202E${s}${a} ~ ${b}`,
  };
  const grid = [];
  for (const [sn, s] of Object.entries(SEPS)) for (const [rn, [a, b]] of Object.entries(RTLS)) for (const [pn, make] of Object.entries(PATTERNS)) grid.push({ key: `${sn}/${rn}/${pn}`, cmd: make(s, a, b) });
  assert.equal(grid.length, 208);
  await page.evaluate(async (list) => {
    const { legible } = await import('./js/format.js');
    const { html, render } = await import('./js/lib.js');
    const host = document.createElement('div');
    host.id = 'grid';
    host.style.cssText = 'position:absolute;left:0;top:0;width:3000px;background:var(--paper)';
    document.body.append(host);
    for (const { key, cmd } of list) {
      // A command box (pre-wrap), a line of text (normal), and a line that does not wrap (nowrap).
      for (const [box, style] of [['pre', ''], ['span', 'display:block'], ['span', 'display:block;white-space:nowrap']]) {
        const el = document.createElement(box);
        if (box === 'pre') el.className = 'cmd';
        else el.className = 'mono';
        el.style.cssText = style;
        el.dataset.key = `${key} ${box}${style.includes('nowrap') ? ' nowrap' : ''}`;
        host.append(el);
        render(html`${legible(cmd)}`, el);
      }
    }
  }, grid);
  const got = await page.locator('#grid > *').evaluateAll(readAll);
  const keys = await page.locator('#grid > *').evaluateAll((els) => els.map((el) => el.dataset.key));
  assert.equal(got.length, grid.length * 3);
  const wrong = [];
  got.forEach((r, i) => {
    const want = escaped(grid[Math.floor(i / 3)].cmd);
    if (r.text !== want || r.hidden || r.backwards.length || r.unlike !== r.marks) wrong.push(`${keys[i]}: ${JSON.stringify({ text: r.text === want, hidden: r.hidden, backwards: r.backwards })}`);
  });
  assert.deepEqual(wrong, [], 'every command of the grid reads in the order it runs, in every box, with each hidden character as a mark');

  // A tooltip cannot carry the reading order, but it shows the same marks: a CRLF and a line feed stay line breaks.
  const tip = await page.evaluate(async () => (await import('./js/format.js')).legibleText('a\rb\r\nc\u2029d\u0085e\u001Cf\u001Dg\u001Eh\u2028i\u202Ej\nk'));
  assert.equal(tip, 'a⟨U+000D⟩b\r\nc⟨U+2029⟩d⟨U+0085⟩e⟨U+001C⟩f⟨U+001D⟩g⟨U+001E⟩h⟨U+2028⟩i⟨U+202E⟩j\nk');
  assert.deepEqual([...problems, ...narrow.problems], []);
});

// ── B2: every place that shows a command ──────────────────────────────────────────────────────────

test('B2: every place the page shows a command shows it legibly — the briefing\'s needs-you row, the strip\'s now line, the status line, the search results, the timeline, the raw record and the Agents tab\'s background work; the AI\'s words show every hidden character as a mark', async (t) => {
  const rlo = 'rm -rf "\u202E" /home/user/project "\u202C"';
  const sep = `rm -rf ./build\r${AR[0]} ~ ${AR[1]} /home/user/project`;
  const prose = `Moved \u202Eelif\u202C and ./${HE[0]} 1 2 ${HE[1]} under /home/user/project\u2029then\u0085stopped\rhere`;
  const ids = { perm: EXTRA(91), work: EXTRA(92), words: EXTRA(93), bg: EXTRA(94) };
  const cwd = '/work/zz-words/a\u2029b';
  const app = await demo(t, [
    (now) => new FakeSession({ id: ids.perm, cwd: '/work/zz-perm', start: 0, branch: 'perm' }).prompt('clean up').say('cleaning').pending('Bash', { command: rlo }).endAt(now - 20_000).live('waiting', { waitingFor: 'permission' }),
    (now) => new FakeSession({ id: ids.work, cwd: '/work/zz-work', start: 0, branch: 'work' }).prompt('build it').say('building').pending('Bash', { command: sep }).endAt(now - 20_000).live('busy'),
    (now) => new FakeSession({ id: ids.words, cwd, start: 0, branch: 'words' }).prompt('rename \u202Eelif\u202C please').end(prose).endAt(now - 2 * MIN),
    // (A tool whose result says it went to the background and names no workflow: the work is listed under the call's own label, the command.)
    (now) => new FakeSession({ id: ids.bg, cwd: '/work/zz-bg', start: 0, branch: 'bg' }).prompt('watch it')
      .tool('Bash', { command: rlo, run_in_background: true }, { text: 'Started in the background', structured: { status: 'async_launched', taskId: 'bgtask01' } })
      .end('watching').endAt(now - 3 * MIN),
  ]);
  const { page, problems } = await open(t, app.url, {
    prepare: (p) => p.addInitScript(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied.push(String(text)); } } });
    }),
  });
  const strip = (id) => page.locator(`.rack-pane a.strip[data-session="${id}"] .strip-now [translate="no"]`);
  // Every place is read, and every one that reads wrong is named.
  const wrong = [];
  const soft = (fn) => (...args) => { try { fn(...args); } catch (e) { wrong.push(e.message.split('\n')[0]); } };
  const [command, words, holds] = [soft(reads), soft(marked), soft((ok, label) => assert.ok(ok, label))];

  // The briefing: the session waits on a shell command, and its row names it, "Bash: <command>".
  command(await readOf(page.locator('.queue-item', { hasText: 'zz-perm' }).locator('.queue-what [translate="no"]')), escaped(`Bash: ${rlo}`), 'the briefing\'s needs-you row');
  // The rack: what each session is doing or waiting on.
  command(await readOf(strip(ids.perm)), escaped(`Bash: ${rlo}`), 'the strip of a session waiting on a command');
  command(await readOf(strip(ids.work)), escaped(sep), 'the strip of a session running a command');
  words(await readOf(strip(ids.words)), escaped(prose), 'the strip of a session that said something');

  // The deck's status line says the same — but for a finished turn's words, which the deck says once (wave C), in the
  // Flow tab's turn pane: there the status line names the turn, and the pane draws the words with every hidden character
  // as a mark.
  for (const [id, text, how] of [[ids.perm, `Bash: ${rlo}`, command], [ids.work, sep, command]]) {
    await deck(page, id);
    how(await readOf(page.locator('.statusline .grow [translate="no"]')), escaped(text), `the status line of ${id}`);
  }
  await deck(page, ids.words);
  holds(await page.locator('.statusline .grow [translate="no"]').count() === 0, 'the status line of a finished turn does not say its words again');
  holds((await page.locator('.statusline .grow').innerText()).includes('턴 1'), 'the status line of a finished turn names it');
  holds((await page.locator('.deck-brief .latest-report').innerText()).includes('elif') === false, 'the card beside the north star refers to the report without its words');
  // (Markdown takes a lone CR for a line ending, as CommonMark does and the turn pane always has; every other hidden
  // character is a mark.)
  words(await readOf(page.locator('.flow-panel .report.is-top .md')), escaped(prose.replace(/\r(?!\n)/g, '\n')), 'the turn pane\'s report');
  // The resume line: a folder name that ends a paragraph is not pasted into a shell at all — the line has no cd, and
  // says why beside it — and it is copied as it is shown.
  const line = `claude --resume ${ids.words}`;
  await page.locator('.deck-actions .btn').last().click();
  await page.waitForSelector('.resume-row .resume-box');
  command(await readOf(page.locator('.resume-row code')), escaped(line), 'the resume line');
  holds(/폴더 이름에 줄바꿈이나 제어 문자가 있어 cd를 넣지 않았습니다/.test(await page.locator('.resume-row .resume-for').innerText()), 'the resume line says why it has no cd');
  assert.equal(await page.evaluate(() => window.__copied.at(-1)), line, 'what is copied is the line itself, every character of it');

  // The raw record behind a command: a record is code, and each of its lines reads in the order it runs.
  for (const [id, cmd] of [[ids.perm, rlo], [ids.work, sep]]) {
    await deck(page, id);
    await page.locator('.tabs .tab').nth(3).click();
    await page.locator('.tabpanel tbody .linkish').first().click();
    await page.waitForSelector('.drawer .raw pre');
    const raw = await readOf(page.locator('.drawer .raw pre'));
    holds(raw.hidden === 0 && raw.backwards.length === 0 && raw.unlike === raw.marks, `the raw record of ${id} reads in the order it runs, with each hidden character as a mark: ${JSON.stringify([raw.hidden, raw.backwards])}`);
    holds(raw.text.includes(escaped(JSON.stringify(cmd))), `the raw record of ${id} holds the command`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.drawer'));
  }

  // The Agents tab: background work that is a command.
  await deck(page, ids.bg);
  await page.locator('.tabs .tab').nth(4).click();
  command(await readOf(page.locator('.run-head b')), escaped(rlo), 'the background work\'s label');

  // The search results: a tool call's hit is a command; a hit in someone's words keeps their direction, with every mark.
  const answer = page.waitForResponse((res) => res.url().includes('/api/search'));
  await page.evaluate((q) => { location.hash = `#/search/${encodeURIComponent(q)}`; }, '/home/user/project');
  const { hits } = await (await answer).json();
  await page.waitForFunction((n) => document.querySelectorAll('.results .result').length === n, hits.length);
  assert.ok(hits.some((h) => h.kind === 'U') && hits.some((h) => h.kind === 'A'), `both kinds of hit: ${hits.map((h) => h.kind)}`);
  const found = await page.locator('.results .result > span[translate="no"]').evaluateAll(readAll);
  hits.forEach((h, i) => (h.kind === 'U' ? command : words)(found[i], escaped(h.excerpt), `search hit ${i} (${h.kind})`));
  const heads = await page.locator('.results .result small [translate="no"]').evaluateAll(readAll);
  holds(heads.every((h) => h.hidden === 0), 'the session a hit is in is named with every mark');

  // The timeline: each lane's session, by its project, its name and its title.
  await page.evaluate(() => { location.hash = '#/timeline'; });
  const lane = page.locator(`.lane[href="#/s/${ids.words}"]`);
  await lane.waitFor();
  holds(await lane.getAttribute('title') === escaped('rename \u202Eelif\u202C please'), 'the lane\'s title, with every mark');
  words(await readOf(lane.locator('.lane-name b')), escaped('a\u2029b'), 'the lane\'s project');
  assert.deepEqual(wrong, [], 'every place reads as it must');
  assert.deepEqual(problems, []);
});

// ── B3: a session id that holds "%" ───────────────────────────────────────────────────────────────

test('B3: a session id that holds "%" or a tab opens that session, not another — from its strip, by j and k, and by its address', async (t) => {
  // A Windows file name cannot hold a tab: there only the ids a file name may hold are written.
  const tab = process.platform === 'win32' ? [] : ['ta\tb'];
  const odd = ['a%41b', 'pc%zz', ...tab];
  // "aAb" is what "a%41b" reads as once decoded a second time: a session of its own.
  const fleet = [EXTRA(61), 'a%41b', 'aAb', 'pc%zz', ...tab, EXTRA(62)];
  const app = await tower(t, fleet.map((id, i) => (now) => new FakeSession({ id, cwd: `/work/zz-pc-${i}`, start: 0, branch: `pc${i}` }).prompt(`task ${i}`).end(`done ${i}`).endAt(now - (i + 1) * MIN)), { withDemo: false });
  const { page, problems } = await open(t, app.url);
  const order = await shown(page);
  assert.deepEqual([...order].sort(), [...fleet].sort(), 'every session has its strip');
  for (const id of odd) {
    const n = order.indexOf(id);
    assert.ok(n > 0 && n < order.length - 1, `${JSON.stringify(id)}: its strip has a strip above it and one below (${n} of ${order.length})`);
    const strips = page.locator('.rack-pane a.strip');
    assert.equal(await strips.nth(n).getAttribute('href'), `#/s/${encodeURIComponent(id)}`, `${JSON.stringify(id)}: the strip's address names it`);
    // Its strip, clicked.
    await strips.nth(n).click();
    await opened(page, id);
    // j from the strip above, on past it, and k back from below.
    await strips.nth(n - 1).click();
    await opened(page, order[n - 1]);
    await page.keyboard.press('j');
    await opened(page, id);
    assert.deepEqual([await at(page), await focused(page)], [`#/s/${id}`, id], `${JSON.stringify(id)}: j from the strip above opens it and the focus is on its strip`);
    await page.keyboard.press('j');
    await opened(page, order[n + 1]);
    await page.keyboard.press('k');
    await opened(page, id);
    assert.deepEqual([await at(page), await focused(page)], [`#/s/${id}`, id], `${JSON.stringify(id)}: k from the strip below opens it`);
    // Its address, typed.
    await page.evaluate(() => { location.hash = '#/'; });
    await page.waitForSelector('.brief');
    await deck(page, id);
  }
  // The session the odd id would have been read as is still itself.
  await page.locator('.rack-pane a.strip').nth(order.indexOf('aAb')).click();
  await opened(page, 'aAb');
  assert.deepEqual(problems, []);
});

