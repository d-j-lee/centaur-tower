// End-to-end, session faces (D95, which replaced D83's switch and places): faces are on unless the viewer turned them off in
// the view popover (D97), and that choice stays in this browser. From 1200 px each strip's tab column is 26 px wide (32
// pulled out) and holds, under the state's glyph, a 28 px disc of the session's face — the head of the kind's still
// picture, zoomed — deck open or not; the expression is its state, the alarm of its now-line first. It takes none of a
// strip's height and none of its words' room: the column is 4 px wider than without a face and the words start 6 px after
// it, not 10 — at 32 px (38 pulled out), where they start without one. So each strip's own name keeps its lines and, at
// each measured size and in each language, the faces cut the same of a fleet's (strip, name) pairs as without them,
// whatever fonts the system draws the names in — measured with the scroll bars drawn and said in the run's output (at
// 1280×601, 1366×633 and 1536×737, in Korean and English: the same 2 of 70). From 981 to 1199 px the strips draw none;
// the deck's head draws the same disc from 981 px on its line of facts and grows by nothing; the title says the kind,
// never the character's name. Off, the page asks for nothing of them: its modules are the boot graph, and nothing under /cast/. The places are
// the switch's: nothing moves when the pictures arrive, a picture that does not load leaves its place empty, a kit that
// does not come gives the places back, and a picture is fetched only where it is drawn. The tower's own face (D96, 녹녹이)
// stands on the empty rack, on a quiet briefing and on the locked page, one on a screen, never where something waits; a
// snapshot draws no face of any kind. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { bundleModules } from '../../src/snapshot/bundle.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { t as words, setLang } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { bodyOf, launchBrowser, passOn } from './browser.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const CAST = JSON.parse(fs.readFileSync(path.join(WEB, 'cast', 'cast.json'), 'utf8'));
/** The page's boot graph: the modules main.js imports, as the snapshot's bundler follows them. */
const BOOT = new Set([...bundleModules(path.join(WEB, 'js'), 'main.js').matchAll(/__def\("\.\/([^"]+)"/g)].map((m) => `/js/${m[1]}`));
/** The demo's settlement-export, whose later prompts ran in acceptEdits: its deck's head draws the red mode badge. */
const LOOSE = '10101010-de00-4000-8000-000000000010';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** A context, faces as this browser keeps them: undefined (nothing stored: the default), '1' or '0'. */
async function context(t, { width = 1366, height = 768, locale = 'ko-KR', faces, browserFrom = browser } = {}) {
  const ctx = await browserFrom.newContext({ viewport: { width, height }, locale });
  t.after(() => ctx.close());
  ctx.setDefaultTimeout(10_000);
  if (faces !== undefined) await ctx.addInitScript((v) => { try { localStorage.setItem('centaur.faces', v); } catch { /* no storage here */ } }, faces);
  return ctx;
}

/** Every strip's face has its picture: drawn or not, the element is there and has loaded where it is drawn. */
const facesIn = (page) => page.waitForFunction(() => {
  const strips = [...document.querySelectorAll('.rack-pane a.strip')];
  return strips.length > 0 && strips.every((s) => { const f = s.querySelector(':scope > .strip-face'); const img = f?.querySelector('img'); return !!img && (f.getClientRects().length === 0 || (img.complete && img.naturalWidth > 0)); });
});

/** Each strip: its height, its state, whether its now-line is in the alarm colour, and its face as drawn. */
const strips = (page) => page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => {
  const f = s.querySelector(':scope > .strip-face');
  const img = f?.querySelector('img');
  const box = (el) => el.getBoundingClientRect();
  const sb = box(s);
  const fb = f && f.getClientRects().length ? box(f) : null;
  const glyph = box(s.querySelector('.strip-glyph'));
  const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  return {
    id: s.dataset.session, height: sb.height, state: [...s.classList].find((c) => c.startsWith('st-')).slice(3),
    alarm: !!s.querySelector('.strip-now.is-alarm'), hasFace: s.classList.contains('has-face'),
    face: fb && {
      shown: !!img && img.complete && img.naturalWidth > 0, w: Math.round(fb.width), h: Math.round(fb.height),
      // in the tab's column, the strip's first 32 px (the column is 26 px, 32 pulled out, and the 28 px disc reaches 2 px
      // past the narrower one), inside the strip, ending before the name's words start; clear of the state's glyph
      inTab: fb.left - sb.left >= -0.5 && fb.right - sb.left <= 32.5 && fb.top >= sb.top - 0.5 && fb.bottom <= sb.bottom + 0.5
        && fb.right <= box(s.querySelector('.strip-call > b')).left + 0.5,
      onGlyph: overlap(fb, glyph), round: getComputedStyle(f).borderRadius === '50%',
      state: f.dataset.state, kind: f.dataset.kind, src: img && new URL(img.src).pathname, title: f.title, hidden: f.getAttribute('aria-hidden'),
      alt: img?.alt, motion: img?.dataset.motion, moving: img ? img.getAnimations().length : 0, zoomed: img ? Math.round(img.getBoundingClientRect().width) : 0,
    },
  };
}));

/**
 * Names as a fleet gives them (D79): nine branches of 29 to 40 characters and a Korean name of 25 characters about as wide
 * as the longest.
 */
const NAMES = ['fix/checkout-timeout-retry-logic', 'feat/refund-api-partial-refunds', 'chore/upgrade-node-26-and-deps', 'feat/settlement-export-csv-v2',
  'docs/architecture-faces-section', 'feat/order-history-pagination', 'refactor/payment-gateway-adapter', 'fix/flaky-e2e-on-windows-runner',
  'feat/settlement-export-streaming-cursors', '결제-모듈-부분-환불-응답에-남은-금액-더하기'];

/**
 * Each strip that draws a face, given each of NAMES in turn and its own name: the strip's height, its name's height and
 * whether the name is cut, with the face drawn and with the face put away (the strip as with faces off) — read in one
 * frame, the strip's own name put back after. `differ`: what breaks D79 (the strip's own name changed, a long name cut on
 * its first line, more than two lines or one line taller); `costs`: where the face cost a long name a second line or its
 * tail (none: its words have the room they have without it); `n` how many strips were read; `pairs` the (strip, fleet
 * name) pairs read, `wholeOff` how many of them are whole without the face, `cutOff` and `cutOn` which are cut without it
 * and with it (`id name`); `narrower` the room the now-lines' words lose to the face (their box less its padding: none);
 * `starts` where the name's, the now-line's and the intent's words start, past the strip's left edge, with the face and
 * without it (`on|off`, the same: 32 px, 38 pulled out).
 */
const nameRoom = (page) => page.evaluate((names) => {
  const out = { n: 0, pairs: 0, wholeOff: 0, cutOff: [], cutOn: [], differ: [], costs: [], narrower: new Set(), starts: new Set() };
  for (const s of document.querySelectorAll('.rack-pane a.strip.has-face')) {
    const f = s.querySelector(':scope > .strip-face');
    const b = s.querySelector('.strip-call > b');
    if (!f || !f.getClientRects().length) continue;
    out.n += 1;
    const kids = [...b.childNodes];
    const now = s.querySelector('.strip-nowline');
    const read = () => ({ strip: s.getBoundingClientRect().height, name: b.getBoundingClientRect().height, cut: b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1 });
    // the room the now-line's words have: its box less its padding
    const words = () => { const c = getComputedStyle(now); return now.getBoundingClientRect().width - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight); };
    const start = (el) => Math.round(el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft) - s.getBoundingClientRect().left);
    const starts = () => [s.querySelector('.strip-call'), now, s.querySelector('.strip-intent')].map(start).join('/');
    const startsOn = starts();
    s.classList.remove('has-face');
    f.style.display = 'none';
    out.starts.add(`${startsOn}|${starts()}`);
    s.classList.add('has-face');
    f.style.display = '';
    for (const name of [null, ...names]) {
      if (name) b.textContent = name;
      const on = read();
      const nowOn = words();
      s.classList.remove('has-face');
      f.style.display = 'none';
      const off = read();
      out.narrower.add(Math.round(words() - nowOn));
      s.classList.add('has-face');
      f.style.display = '';
      // The strip's own name: as without the face. A fleet's long name: never cut on its first line (D79) — it takes its
      // second, and only then ends in an ellipsis.
      const lines = (r) => Math.round(r.name / parseFloat(getComputedStyle(b).lineHeight));
      const own = name === null;
      if (own ? JSON.stringify(on) !== JSON.stringify(off) || on.cut : (on.cut && lines(on) < 2) || lines(on) > 2 || on.strip - off.strip > 21) {
        out.differ.push(`${s.dataset.session.slice(0, 8)} ${name ?? '(its own)'}: ${JSON.stringify(off)} without the face, ${JSON.stringify(on)} with`);
      }
      const pair = `${s.dataset.session.slice(0, 8)} ${name}`;
      if (!own) { out.pairs += 1; if (!off.cut) out.wholeOff += 1; if (off.cut) out.cutOff.push(pair); if (on.cut) out.cutOn.push(pair); }
      if (!own && JSON.stringify(on) !== JSON.stringify(off)) out.costs.push(`${s.dataset.session.slice(0, 8)} ${name}: ${on.cut && !off.cut ? 'cut' : on.cut ? 'cut, as without the face' : 'a second line'}`);
    }
    b.replaceChildren(...kids);
  }
  return { ...out, narrower: [...out.narrower], starts: [...out.starts] };
}, NAMES);

/** The page at `hash` (the board, or a deck), once it is drawn. */
async function view(page, hash) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForFunction((open) => !!document.querySelector('.layout.has-selection') === open && !!document.querySelector('.deck .deck-head') === open, hash !== '#/');
}

/** How many of the strips' faces are drawn. */
const stripFaces = (page) => page.evaluate(() => [...document.querySelectorAll('.rack-pane .strip-face')].filter((f) => f.getClientRects().length > 0).length);

/** The deck's head with its face drawn and put away, in one frame: their heights. */
const headRoom = (page) => page.evaluate(() => {
  const head = document.querySelector('.deck .deck-head');
  const f = head.querySelector('.deck-meta > .deck-face');
  const on = head.getBoundingClientRect().height;
  f.style.display = 'none';
  const off = head.getBoundingClientRect().height;
  f.style.display = '';
  return { shown: f.getClientRects().length > 0, on, off, w: Math.round(f.getBoundingClientRect().width) };
});

/** The view popover's face switch, set to `on`, and the popover closed again. */
async function switchFaces(page, on) {
  await page.locator('.top-tools .view-btn').click();
  const box = page.locator('.view-menu .view-faces');
  if (on) await box.check(); else await box.uncheck();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.view-menu', { state: 'detached' });
}

/** Where a width class is on. */
const form = async (page, width, w, height = 768) => {
  await page.setViewportSize({ width, height });
  await page.waitForFunction((c) => document.querySelector('.app')?.classList.contains(c), `w-${w}`);
};

test('faces are on by default: at 1280×601, 1366×633 and 1536×737 (1920 at 150, 125 %) in Korean and English, the scroll bars drawn, every strip — board or deck open — holds a still 28 px disc of its kind\'s face in its tab column, clear of the glyph and of the words, with its state\'s expression; the name\'s, now-line\'s and intent\'s words start where they do without the face and have as much room, each strip\'s own name keeps its lines, a fleet\'s long name is never cut on its first line, and at each size and in each language the faces cut the same (strip, name) pairs as without them, the counts said in the run\'s output', { timeout: 180_000 }, async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  // Scroll bars drawn, as D79's layout tests measure: the rack's room is what a desktop browser leaves it (15 px less).
  const barred = await launchBrowser({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => barred.close());
  const names = Object.values(CAST.characters).map((c) => c.name);
  const wrong = [];
  const cost = { pairs: 0, cut: 0, whole: 0 };
  for (const locale of ['ko-KR', 'en-US']) {
    const ctx = await context(t, { width: 1280, height: 601, locale, browserFrom: barred });
    const page = await ctx.newPage();
    const seen = watchPage(page);
    await page.goto(app.url);
    await waitOrTell(page, '.rack-pane .strip-face', seen);
    setLang(locale.slice(0, 2));
    for (const [width, height] of [[1280, 601], [1366, 633], [1536, 737]]) {
      await page.setViewportSize({ width, height });
      for (const deck of [false, true]) {
        await view(page, deck ? `#/s/${LOOSE}` : '#/');
        await facesIn(page);
        const at = `${locale} ${width}×${height}${deck ? ' deck open' : ''}`;
        const read = await strips(page);
        if (read.length < 7) wrong.push(`${at}: ${read.length} strips`);
        for (const s of read) {
          const f = s.face;
          const want = s.alarm ? 'alarm' : s.state;
          if (!s.hasFace || !f?.shown || !f.inTab || f.onGlyph || f.w !== 28 || f.h !== 28 || !f.round) { wrong.push(`${at} ${s.id.slice(0, 8)}: no disc in the tab: ${JSON.stringify(s)}`); continue; }
          if (f.state !== want || !f.src.endsWith(`/bust/${want}.png`)) wrong.push(`${at} ${s.id.slice(0, 8)}: ${s.state}${s.alarm ? ' (alarm)' : ''} drawn as ${f.state} ${f.src}`);
          // The demo's kinds are read from words: inferred, and said so. The kind only, never the character's name.
          if (f.title !== `${words(`cast.role.${f.kind}`)} ${words('wd.inferred')}` || names.some((n) => f.title.includes(n))) wrong.push(`${at}: title ${f.title}`);
          if (f.hidden !== 'true' || f.alt !== '' || f.motion !== 'off' || f.moving) wrong.push(`${at}: not a still decoration: ${JSON.stringify(f)}`);
          if (f.zoomed !== 39) wrong.push(`${at}: the head is drawn ${f.zoomed} px, not 28 × 1.4`);
        }
        if (!deck) {
          assert.ok(read.some((s) => s.face?.state === 'alarm') && new Set(read.map((s) => s.face?.state)).size >= 4, `the demo's expressions: ${read.map((s) => s.face?.state)}`);
          const room = await nameRoom(page);
          if (room.n < 7) wrong.push(`${at}: ${room.n} strips drew a face`);
          wrong.push(...room.differ.map((d) => `${at}: ${d}`));
          // What a face costs a long name, said in the run's output if anything (for VERIFICATION): which names it cuts that
          // are whole without it, and which take a second line.
          if (room.costs.length) t.diagnostic(`${at}: the face cost ${room.costs.join('; ')}`);
          // D95 keeps D79's names: the words start where they do without the face (the 26 px column and 6 px, as 22 and 10),
          // so the faces cut the same (strip, name) pairs as without them, whatever the fonts draw them in.
          t.diagnostic(`${at}: of ${room.pairs} (strip, name) pairs, ${room.cutOff.length} are cut without the face, ${room.cutOn.length} with it`);
          const sameCut = room.cutOn.length === room.cutOff.length && room.cutOn.every((p) => room.cutOff.includes(p));
          if (!sameCut) wrong.push(`${at}: cut with the face [${room.cutOn.join('; ')}], without it [${room.cutOff.join('; ')}]: not the same pairs`);
          cost.pairs += room.pairs;
          cost.cut += room.costs.filter((c) => c.endsWith(': cut')).length;
          cost.whole += room.wholeOff;
          if (room.narrower.some((n) => n !== 0)) wrong.push(`${at}: the now-line's words lost ${room.narrower} px to the face, not none`);
          if (room.starts.some((x) => { const [on, off] = x.split('|'); return on !== off; })) wrong.push(`${at}: the name's, now-line's and intent's words start ${room.starts} px past the strip's edge (with the face|without): not where they do without it`);
        }
      }
    }
    setLang('ko');
    assert.deepEqual(seen.problems, [], locale);
  }
  t.diagnostic(`a fleet's names in the demo's strips, 3 sizes × 2 languages, scroll bars drawn: of ${cost.pairs} (strip, name) pairs, ${cost.whole} are whole without the face and ${cost.cut} of those are cut with it`);
  assert.deepEqual(wrong, []);
});

test('faces: from 981 to 1199 px the strips draw none and the deck\'s head does; at 980 px and below neither; the deck\'s head keeps its height at 1024, 1366 and 1920 and its disc stays under an English title\'s descenders', { timeout: 120_000 }, async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const ctx = await context(t, { width: 1100, height: 800, locale: 'en-US' });
  // A title with descenders on its one line: the disc reaches 4 px into the title line's padding, never into its glyphs.
  await ctx.route(`**/api/sessions/${LOOSE}/lite**`, async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const d = await bodyOf(res, route);
    if (!d) return;
    await route.fulfill({ response: res, json: { ...d, title: 'gpqy jgpqy typography query' } });
  });
  const page = await ctx.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane a.strip.has-face', seen);
  const at = async () => {
    const deck = await page.evaluate(() => [...document.querySelectorAll('.deck .deck-face')].filter((f) => f.getClientRects().length > 0).length);
    await view(page, '#/');
    const board = await stripFaces(page);
    await view(page, `#/s/${LOOSE}`);
    return [board, deck];
  };
  await view(page, `#/s/${LOOSE}`);
  await form(page, 1199, 'm');
  assert.deepEqual(await at(), [0, 1], 'at 1199 px: the deck\'s face only');
  await form(page, 1100, 'm');
  assert.deepEqual(await at(), [0, 1], 'at 1100 px: the deck\'s face only');
  await form(page, 1200, 'l');
  assert.ok((await at())[0] >= 7, 'at 1200 px: the strips\' faces');
  await form(page, 980, 's');
  assert.deepEqual(await at(), [0, 0], 'at 980 px: none');
  await form(page, 500, 's');
  assert.deepEqual(await at(), [0, 0], 'at 500 px: none');
  const heads = [];
  for (const [width, w] of [[1024, 'm'], [1366, 'l'], [1920, 'xl']]) {
    await form(page, width, w, 900);
    await page.waitForFunction(() => { const i = document.querySelector('.deck .deck-face > img'); return !!i && i.complete && i.naturalWidth > 0; });
    const h = await headRoom(page);
    if (!h.shown || h.on !== h.off || h.w !== 28) heads.push(`${width}: ${JSON.stringify(h)}`);
    const clear = await page.evaluate(() => {
      const h1 = document.querySelector('.deck .deck-head h1');
      const range = document.createRange();
      range.selectNodeContents(h1);
      const glyphs = Math.max(...[...range.getClientRects()].map((r) => r.bottom));
      const disc = document.querySelector('.deck .deck-face').getBoundingClientRect();
      return { glyphs, disc: disc.top, title: h1.textContent };
    });
    if (clear.disc < clear.glyphs - 0.5) heads.push(`${width}: the disc's top ${clear.disc} is above the title's glyphs' bottom ${clear.glyphs}`);
  }
  assert.deepEqual(heads, []);
  assert.deepEqual(seen.problems, []);
});

test('faces off (\'0\'): the page asks for none of them — its modules are the boot graph, nothing under /cast/ — and draws no face of any kind; on in the view popover, the faces\' module and the kit come and the strips draw them; off again, they go, and the choice outlives a reload; a snapshot draws none and has no face switch', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const ctx = await context(t, { width: 1366, height: 768, faces: '0' });
  const page = await ctx.newPage();
  const seen = watchPage(page);
  const asked = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.protocol.startsWith('http')) asked.push(u.pathname); });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  await view(page, `#/s/${LOOSE}`);
  await view(page, '#/');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.strip-face, .deck-face, .tool-face, .strip.has-face').count(), 0, 'no face, no place for one');
  assert.deepEqual(asked.filter((p) => p.startsWith('/cast/') || /^\/js\/(tool)?faces?\.js$/.test(p) || p === '/js/toolface.js'), [], 'nothing of the faces asked for');
  assert.deepEqual(new Set(asked.filter((p) => p.startsWith('/js/') && p !== '/js/boot.js')), BOOT, 'the modules asked for are the boot graph');

  const before = asked.length;
  await switchFaces(page, true);
  await facesIn(page);
  const later = asked.slice(before);
  assert.ok(['/js/faces.js', '/js/toolface.js', '/cast/cast.js', '/cast/cast.json'].every((p) => later.includes(p)), later.join(' '));
  assert.deepEqual(later.filter((p) => p.startsWith('/cast/') && !/^\/cast\/(cast\.js|cast\.json|[\w-]+\/bust\/(needs_you|working|your_turn|idle|alarm)\.png)$/.test(p)), [], 'only the kit and still pictures');
  assert.ok(await stripFaces(page) >= 7);
  assert.equal(await page.evaluate(() => localStorage.getItem('centaur.faces')), '1');

  await switchFaces(page, false);
  await page.waitForFunction(() => !document.querySelector('.strip-face, .deck-face'));
  const reloaded = asked.length;
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.strip-face, .deck-face, .tool-face').count(), 0);
  assert.deepEqual(asked.slice(reloaded).filter((p) => p.startsWith('/cast/') || p === '/js/faces.js' || p === '/js/toolface.js'), []);
  assert.deepEqual(seen.problems, []);

  // A snapshot, in a browser that keeps faces on: none drawn, no switch, nothing asked for but the file.
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const snapCtx = await context(t, { width: 1366, height: 768, faces: '1' });
  const snap = await snapCtx.newPage();
  const snapSeen = watchPage(snap);
  const requests = [];
  snap.on('request', (r) => { if (!r.url().startsWith('data:')) requests.push(r.url()); });
  await snap.goto(pathToFileURL(file).href);
  await waitOrTell(snap, '.strip', snapSeen);
  await snap.locator('.top-tools .view-btn').click();
  await snap.waitForSelector('.view-menu');
  await snap.keyboard.press('Escape');
  await snap.keyboard.press('?');
  await snap.waitForSelector('.key-sheet .read-guide');
  assert.equal(await snap.locator('.strip-face, .deck-face, .tool-face, .view-faces, .read-face').count(), 0);
  assert.deepEqual(requests, [pathToFileURL(file).href]);
  assert.deepEqual(snapSeen.problems, []);
});

test('faces: the deck\'s face takes its expression from the deck\'s own status line, not from the board\'s row', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const ctx = await context(t, { width: 1920, height: 1080 });
  const page = await ctx.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane .strip-face > img', seen);
  await facesIn(page);
  // A session the board's row says is not resting (its now-line not in the alarm colour); its deck's record is made to
  // say it rests, as a deck read a moment after the row would.
  const row = (await strips(page)).find((s) => s.state !== 'idle' && !s.alarm);
  assert.ok(row?.face, 'a strip of a session at work or waiting, with its face');
  await page.route(`**/api/sessions/${row.id}/lite**`, async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const d = await bodyOf(res, route);
    if (!d) return;
    await route.fulfill({ response: res, json: { ...d, status: { ...d.status, state: 'idle', reason: 'reviewed' } } });
  });
  await view(page, `#/s/${row.id}`);
  await page.waitForSelector('.deck.st-idle .deck-meta > .deck-face > img');
  const deck = await page.evaluate(() => { const f = document.querySelector('.deck .deck-meta > .deck-face'); return { kind: f.dataset.kind, state: f.dataset.state, src: new URL(f.querySelector('img').src).pathname }; });
  const strip = await page.evaluate((id) => document.querySelector(`.rack-pane a.strip[data-session="${id}"] > .strip-face`)?.dataset.state, row.id);
  assert.equal(strip, row.state, 'the strip\'s face says the row\'s state');
  assert.deepEqual(deck, { kind: row.face.kind, state: 'idle', src: deck.src.replace(/[\w-]+\.png$/, 'idle.png') }, `the deck says it rests; the row says ${row.state}`);
  assert.deepEqual(seen.problems, []);
});

test('faces: a strip whose title is white space keeps its face — the disc stands in the tab\'s column, whatever the strip\'s lines', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const ctx = await context(t, { width: 1920, height: 1080 });
  const page = await ctx.newPage();
  const seen = watchPage(page);
  const target = '11111111-de00-4000-8000-000000000001';
  await page.route('**/api/overview**', async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const o = await bodyOf(res, route);
    if (!o) return;
    await route.fulfill({ response: res, json: { ...o, sessions: (o.sessions ?? []).map((s) => (s.id === target ? { ...s, title: ' \t ' } : s)) } });
  });
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane .strip-face', seen);
  await facesIn(page);
  const read = await strips(page);
  const mine = read.find((s) => s.id === target);
  assert.ok(mine?.hasFace && mine.face?.shown && mine.face.inTab, JSON.stringify(mine));
  assert.deepEqual(read.filter((s) => !s.face?.inTab).map((s) => s.id), [], 'every face inside its strip\'s tab');
  assert.deepEqual(seen.problems, []);
});

test('faces: the deck head\'s red permission-mode badge is never what gives way — whole at 981, 1024 and 1366 px, in Korean and English, faces off and on', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  // Scrollbars drawn: the room a line of facts has is what a desktop browser leaves it.
  const barred = await launchBrowser({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => barred.close());
  const cut = [];
  for (const locale of ['ko-KR', 'en-US']) {
    for (const on of [false, true]) {
      const ctx = await context(t, { width: 1366, height: 768, locale, faces: on ? undefined : '0', browserFrom: barred });
      const page = await ctx.newPage();
      const seen = watchPage(page);
      await page.goto(`${app.url}&next=/s/${LOOSE}`);
      await waitOrTell(page, '.deck .deck-meta > .mode-badge.is-alarm', seen);
      if (on) await page.waitForFunction(() => { const f = document.querySelector('.deck .deck-meta > .deck-face > img'); return !!f && f.complete && f.naturalWidth > 0; });
      for (const [width, w] of [[981, 'm'], [1024, 'm'], [1366, 'l']]) {
        await form(page, width, w);
        const r = await page.evaluate(() => {
          const m = document.querySelector('.deck .deck-meta');
          const mb = m.getBoundingClientRect();
          const bb = m.querySelector('.mode-badge').getBoundingClientRect();
          const f = m.querySelector('.deck-face');
          return { left: Math.round(bb.left - mb.left), right: Math.round(mb.right - bb.right), width: Math.round(bb.width), face: !!f && f.getClientRects().length > 0 };
        });
        if (r.left < 0 || r.right < 0 || r.width < 1 || r.face !== on) cut.push(`${locale} ${width} faces ${on ? 'on' : 'off'}: ${JSON.stringify(r)}`);
      }
      assert.deepEqual(seen.problems, [], `${locale} faces ${on ? 'on' : 'off'}`);
      await ctx.close();
    }
  }
  assert.deepEqual(cut, [], 'the badge whole inside the line of facts');
});

/**
 * Where the board's text and the deck head's stand: each strip's name, intent (its text), now-line and glyph, and the
 * head's title, name and each item on its line of facts. A face's own element is left out; what it pushes is not.
 */
const places = (page) => page.evaluate(() => {
  const at = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return `${Math.round(b.left * 10) / 10},${Math.round(b.top * 10) / 10}`; };
  const strips = [...document.querySelectorAll('.rack-pane a.strip')].map((s) => ({
    id: s.dataset.session, name: at(s.querySelector('.strip-call > b')), intent: at(s.querySelector('.strip-intent')),
    now: at(s.querySelector('.strip-now')), glyph: at(s.querySelector('.strip-glyph')), height: s.getBoundingClientRect().height,
  }));
  const head = document.querySelector('.deck .deck-head');
  const deck = head && {
    title: JSON.stringify(head.querySelector('h1').getBoundingClientRect()), height: head.getBoundingClientRect().height,
    facts: [...head.querySelectorAll('.deck-meta > :not(.deck-face)')].map((el) => `${el.textContent.trim().slice(0, 12)} ${at(el)}`),
  };
  return { strips, deck };
});

test('faces: the room comes with the switch, not with the kit — when the faces arrive nothing on the board or in the deck\'s head moves, only the pictures appear', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const ctx = await context(t, { width: 1366, height: 768 });
  // The kit's data held back until the page is read: what stands before the faces come.
  let open = () => {};
  let gate = Promise.resolve();
  const hold = () => { gate = new Promise((r) => { open = r; }); };
  await ctx.route('**/cast/cast.json', async (route) => { await gate; await route.continue(); });
  const arrived = (page, sel) => page.waitForFunction((s) => { const f = [...document.querySelectorAll(s)]; return f.length > 0 && f.every((x) => { const i = x.querySelector('img'); return !!i && i.complete && i.naturalWidth > 0; }); }, sel);

  // A page opened with faces on (the default): the board.
  hold();
  const page = await ctx.newPage();
  const seen = watchPage(page);
  const asked = page.waitForRequest('**/cast/cast.json');
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane a.strip.has-face', seen);
  await asked;
  const before = await places(page);
  open();
  await arrived(page, '.rack-pane .strip-face');
  const after = await places(page);
  assert.ok(before.strips.length >= 7);
  assert.deepEqual(after.strips, before.strips, 'the board, as the page opened with faces on');

  // Off, then on again with the kit held: the room comes with the switch; the pictures, later, move nothing.
  await switchFaces(page, false);
  await page.waitForFunction(() => !document.querySelector('.strip-face'));
  hold();
  await switchFaces(page, true);
  await page.waitForFunction(() => document.querySelectorAll('.rack-pane a.strip.has-face').length >= 7);
  const turned = await places(page);
  open();
  await arrived(page, '.rack-pane .strip-face');
  assert.deepEqual(await places(page), turned, 'the board, as the switch was turned on');
  assert.deepEqual(turned.strips, before.strips, 'the same room as a page opened with faces on');

  // A deck opened with faces on: its head.
  hold();
  const deck = await ctx.newPage();
  const deckSeen = watchPage(deck);
  const deckAsked = deck.waitForRequest('**/cast/cast.json');
  await deck.goto(`${app.url}&next=/s/${before.strips[0].id}`);
  await waitOrTell(deck, '.deck .deck-head .deck-meta', deckSeen);
  await deckAsked;
  const head = (await places(deck)).deck;
  open();
  await arrived(deck, '.deck .deck-meta > .deck-face');
  assert.deepEqual((await places(deck)).deck, head, 'the deck\'s head');
  assert.deepEqual([...seen.problems, ...deckSeen.problems], []);
});

test('faces: a picture that does not load leaves its place empty — no broken-image box in a strip or in the deck\'s head, the 28 px discs kept, and nothing moves', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const ctx = await context(t, { width: 1366, height: 768 });
  await ctx.route('**/cast/**/*.png', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }));
  const page = await ctx.newPage();
  // The browser's own line for each refused picture is expected here.
  const seen = watchPage(page, { ignore: /status of 404/ });
  /** The faces' elements under `scope`, once every picture asked for has failed: how many, and which draw a broken image. */
  const failed = async (scope) => {
    await page.waitForFunction((s) => {
      const f = [...document.querySelectorAll(`${s} .strip-face, ${s} .deck-face`)];
      return f.length > 0 && f.every((x) => !x.querySelector('img') || x.querySelector('img').complete);
    }, scope);
    await page.waitForFunction((s) => [...document.querySelectorAll(`${s} .strip-face, ${s} .deck-face`)].every((x) => !x.querySelector('img')), scope);
    return page.evaluate((s) => {
      const f = [...document.querySelectorAll(`${s} .strip-face, ${s} .deck-face`)];
      return {
        n: f.length,
        broken: [...document.querySelectorAll(`${s} .strip-face img, ${s} .deck-face img`)].filter((x) => x.getClientRects().length > 0 && x.naturalWidth === 0).map((x) => x.getAttribute('src')),
        boxes: f.filter((x) => x.getClientRects().length > 0).map((x) => Math.round(x.getBoundingClientRect().width)),
      };
    }, scope);
  };
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane a.strip.has-face', seen);
  const board = await failed('.rack-pane');
  assert.ok(board.n >= 7, `${board.n} faces' places`);
  assert.deepEqual(board.broken, [], 'no broken picture drawn on the board');
  assert.ok(board.boxes.length >= 7 && board.boxes.every((w) => w === 28), `each place kept: ${board.boxes}`);
  await view(page, `#/s/${await page.evaluate(() => document.querySelector('.rack-pane a.strip').dataset.session)}`);
  const deck = await failed('.deck .deck-meta');
  assert.deepEqual(deck.broken, [], 'no broken picture drawn in the deck\'s head');
  assert.deepEqual(deck.boxes, [28], 'the head\'s place kept');
  assert.deepEqual(seen.problems, []);
});

test('faces: a kit that does not come gives the places back — the board and the deck\'s head as with faces off, and nothing said', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const offCtx = await context(t, { width: 1366, height: 768, faces: '0' });
  const offPage = await offCtx.newPage();
  await offPage.goto(app.url);
  await offPage.waitForSelector('.rack-pane a.strip');
  const off = await places(offPage);
  const ctx = await context(t, { width: 1366, height: 768 });
  await ctx.route('**/cast/cast.json', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }));
  const page = await ctx.newPage();
  const seen = watchPage(page, { ignore: /status of 404/ });
  const refused = page.waitForResponse('**/cast/cast.json');
  await page.goto(app.url);
  await refused;
  await page.waitForFunction(() => document.querySelectorAll('.rack-pane a.strip').length >= 7 && !document.querySelector('.strip-face, .deck-face, .strip.has-face'));
  assert.deepEqual(await places(page), off, 'the board as with faces off');
  await view(page, `#/s/${off.strips[0].id}`);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.deck-face').count(), 0, 'no place in the deck\'s head');
  assert.deepEqual(seen.problems, [], 'nothing said but the browser\'s own line for the refused file');
});

test('faces: a picture is fetched only where a face is drawn — none for the board at 1100 px, the deck\'s own there, none at 900 px', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const ctx = await context(t, { width: 1100, height: 900 });
  const page = await ctx.newPage();
  const seen = watchPage(page);
  const pictures = [];
  page.on('request', (r) => { const p = new URL(r.url()).pathname; if (/^\/cast\/.+\.png$/.test(p)) pictures.push(p); });
  /** The kit has come and each strip holds its picture, drawn or not: a moment for any fetch to start. */
  const settled = async () => {
    await page.waitForFunction(() => document.querySelectorAll('.rack-pane .strip-face > img').length >= 7);
    await page.waitForTimeout(400);
  };
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane a.strip', seen);
  await settled();
  assert.deepEqual(pictures, [], 'the board at 1100 px draws no face, and fetches none');
  const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => s.dataset.session));
  await view(page, `#/s/${ids[0]}`);
  await page.waitForFunction(() => { const f = document.querySelector('.deck .deck-meta > .deck-face > img'); return !!f && f.complete && f.naturalWidth > 0; });
  const own = await page.evaluate(() => new URL(document.querySelector('.deck .deck-meta > .deck-face > img').src).pathname);
  assert.deepEqual([...new Set(pictures)], [own], 'the deck\'s face at 1100 px, and only it');
  pictures.length = 0;
  await form(page, 900, 's', 900);
  await view(page, `#/s/${ids[1]}`);
  await page.waitForSelector('.deck .deck-meta > .deck-face > img', { state: 'attached' });
  await view(page, '#/');
  await settled();
  assert.deepEqual(pictures, [], 'at 900 px no face is drawn, and none is fetched');
  assert.deepEqual(seen.problems, []);
});

// ── the tower's own face (D96) ─────────────────────────────────────────────────────────────────

/** The tool faces on the page: where each stands and its picture. */
const toolFaces = (page) => page.evaluate(() => [...document.querySelectorAll('.tool-face')].map((f) => ({
  where: f.closest('.rack-pane') ? 'rack' : f.closest('.brief') ? 'brief' : f.closest('.locked') ? 'locked' : 'elsewhere',
  cls: f.className, src: new URL(f.src).pathname, w: Math.round(f.getBoundingClientRect().width), alt: f.alt, loaded: f.complete && f.naturalWidth > 0,
})));

test('the tower\'s face: at rest on the empty rack (none on the briefing beside it), on a quiet briefing where nothing waits, on the locked page; none on the demo\'s briefing, where sessions wait; faces off, none at all', async (t) => {
  // An empty tower: its projects directory is there, no session in it.
  const root = tmpDir('centaur-claude-');
  fs.mkdirSync(path.join(root, 'projects'), { recursive: true });
  const empty = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => empty.stop());
  const ctx = await context(t, { width: 1366, height: 768 });
  const page = await ctx.newPage();
  const seen = watchPage(page);
  await page.goto(empty.url);
  await page.waitForSelector('.rack-pane .empty h2');
  await page.waitForFunction(() => { const f = document.querySelector('.tool-face'); return !!f && f.complete && f.naturalWidth > 0; });
  assert.deepEqual(await toolFaces(page), [{ where: 'rack', cls: 'tool-face is-rack', src: '/cast/noknogi/bust/idle.png', w: 56, alt: '', loaded: true }], 'one, on the empty rack');
  // The empty rack's line names the demo command as code, in the form README's first steps type it: `centaur` is a
  // command only after `npm i -g .`, which a ZIP or a clone never runs. A tower serves this page, so the command names
  // the port after the page's: typed as shown, it runs beside the tower (7374 beside the default 7373, l7-page.test.js).
  const portOf = (app) => Number(new URL(app.base).port);
  assert.equal(await page.locator('.rack-pane .empty p code').textContent(), `node bin/centaur.js demo --port ${portOf(empty) + 1}`);
  assert.ok(!(await page.locator('.rack-pane .empty p').textContent()).includes('`'), 'no backtick');
  assert.deepEqual(seen.problems, []);
  // Another empty tower, on another port: its own port's next one, not the first tower's.
  const other = await runTower({ root: [root], home: tmpDir('centaur-home-'), port: 0, quiet: true });
  t.after(() => other.stop());
  assert.notEqual(portOf(other), portOf(empty));
  const otherPage = await ctx.newPage();
  const otherSeen = watchPage(otherPage);
  await otherPage.goto(other.url);
  await otherPage.waitForSelector('.rack-pane .empty p code');
  assert.equal(await otherPage.locator('.rack-pane .empty p code').textContent(), `node bin/centaur.js demo --port ${portOf(other) + 1}`);
  assert.deepEqual(otherSeen.problems, []);
  await otherPage.close();

  // The locked page (a fresh browser, no token): one, larger.
  const lockedCtx = await context(t, { width: 1366, height: 768 });
  const locked = await lockedCtx.newPage();
  const lockedSeen = watchPage(locked, { ignore: /status of 401/ });
  await locked.goto(`${empty.base}/`);
  await locked.waitForSelector('.empty.locked');
  await locked.waitForFunction(() => { const f = document.querySelector('.tool-face'); return !!f && f.complete && f.naturalWidth > 0; });
  assert.deepEqual((await toolFaces(locked)).map((f) => [f.where, f.cls, f.w]), [['locked', 'tool-face is-locked', 96]]);
  assert.deepEqual(lockedSeen.problems, []);

  // The demo: sessions wait for the human, so the briefing draws none and the rack has strips.
  const demo = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => demo.stop());
  const demoPage = await ctx.newPage();
  await demoPage.goto(demo.url);
  await demoPage.waitForSelector('.brief h1');
  await facesIn(demoPage);
  assert.deepEqual(await toolFaces(demoPage), [], 'none where something waits');

  // Faces off: none on the empty rack nor on the locked page.
  const offCtx = await context(t, { width: 1366, height: 768, faces: '0' });
  const offPage = await offCtx.newPage();
  await offPage.goto(empty.url);
  await offPage.waitForSelector('.rack-pane .empty h2');
  await offPage.waitForTimeout(300);
  assert.equal(await offPage.locator('.tool-face').count(), 0);
});

test('the tower\'s face on a quiet briefing: at rest when every session rests, at work when one works; the prompt pool stands where it does with faces off, at 1200, 1366 and 1536 in Korean and English', { timeout: 120_000 }, async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  // The demo made quiet: nothing waits, nothing unread, no approval, nothing since the human last looked.
  const quiet = (working) => async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const o = await bodyOf(res, route);
    if (!o) return;
    const sessions = (o.sessions ?? []).map((s, i) => ({ ...s, unread: false, attention: [], status: { ...s.status, state: working && i === 0 ? 'working' : 'idle', reason: working && i === 0 ? 'tool' : 'reviewed' } }));
    await route.fulfill({ response: res, json: { ...o, sessions, approvals: [], fleetSince: null } });
  };
  const wrong = [];
  for (const locale of ['ko-KR', 'en-US']) {
    for (const width of [1200, 1366, 1536]) {
      const pool = {};
      for (const faces of [undefined, '0']) {
        const ctx = await context(t, { width, height: 800, locale, faces });
        await ctx.route('**/api/overview**', quiet(false));
        const page = await ctx.newPage();
        const seen = watchPage(page);
        await page.goto(app.url);
        await page.waitForSelector('.brief .pool-board');
        if (faces === undefined) await page.waitForFunction(() => { const f = document.querySelector('.brief .tool-face'); return !!f && f.complete && f.naturalWidth > 0; });
        else await page.waitForTimeout(300);
        const face = await toolFaces(page);
        pool[faces ?? 'on'] = await page.evaluate(() => Math.round(document.querySelector('.brief .pool-board').getBoundingClientRect().top));
        const want = faces === undefined ? [['brief', 'tool-face is-brief', '/cast/noknogi/bust/idle.png', 56]] : [];
        if (JSON.stringify(face.map((f) => [f.where, f.cls, f.src, f.w])) !== JSON.stringify(want)) wrong.push(`${locale} ${width} faces ${faces ?? 'on'}: ${JSON.stringify(face)}`);
        assert.deepEqual(seen.problems, []);
        await ctx.close();
      }
      if (pool.on !== pool['0']) wrong.push(`${locale} ${width}: the pool at ${pool.on} with the face, ${pool['0']} without`);
    }
  }
  // One session at work: the face works too.
  const ctx = await context(t, { width: 1366, height: 800 });
  await ctx.route('**/api/overview**', quiet(true));
  const page = await ctx.newPage();
  await page.goto(app.url);
  await page.waitForFunction(() => { const f = document.querySelector('.brief .tool-face'); return !!f && f.complete && f.naturalWidth > 0; });
  assert.equal((await toolFaces(page))[0].src, '/cast/noknogi/bust/working.png');
  assert.deepEqual(wrong, []);
});
