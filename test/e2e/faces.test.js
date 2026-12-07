// End-to-end, session faces (D83): the viewer turns them on in the key sheet and they stay on in this browser. Off, the
// page asks for nothing of them: its modules are the boot graph the snapshot's bundler reads, and nothing under /cast/.
// On, the faces' module and the kit are asked for when the switch is turned on (or, on a page that opens with it on,
// beside the board's first data); each strip of the widest rack draws its session's face beside its intent, under the
// start of its name — the expression its state, the alarm of its now-line first; a still picture — and takes none of the
// name's row, its project's or the now-line's room, nor any height: a name as long as a fleet's takes the lines it takes
// without a face. With a deck open the strips draw none (the face goes with the intent); the deck's head draws the same
// face on its line of facts, only where that line is one line, and grows by nothing; the title says the kind, never the
// character's name. Off again, they go; a reload keeps the choice. A snapshot never draws one. The deck's face takes its
// expression from the deck's own status line, where it says other than the board's row; and a strip whose intent line
// draws nothing (a title of white space) draws no face, which would stand out of the strip. The places are the switch's:
// nothing moves when the pictures arrive, a picture that does not load leaves its place empty, and a picture is fetched
// only where it is drawn. The deck head's red permission-mode badge leads its line of facts and is never cut, faces or not.
// Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { runTower } from '../../src/cli/tower.js';
import { bundleModules } from '../../src/snapshot/bundle.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { t as words } from '../../web/js/i18n.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser, passOn } from './browser.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const CAST = JSON.parse(fs.readFileSync(path.join(WEB, 'cast', 'cast.json'), 'utf8'));
/** The page's boot graph: the modules main.js imports, as the snapshot's bundler follows them. */
const BOOT = new Set([...bundleModules(path.join(WEB, 'js'), 'main.js').matchAll(/__def\("\.\/([^"]+)"/g)].map((m) => `/js/${m[1]}`));

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** Each strip's height, its state, whether its now-line is in the alarm colour, and its face as drawn. */
const strips = (page) => page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => {
  const f = s.querySelector(':scope > .strip-face');
  const box = (el) => el.getBoundingClientRect();
  // The glyphs of the name, the now-line and the intent, clipped to their boxes: what a face must not stand on.
  const text = [...s.querySelectorAll('.strip-call > b, .strip-call > span, .strip-now, .strip-intent')].filter((el) => el.getClientRects().length).flatMap((el) => {
    const b = box(el);
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].map((r) => ({ left: Math.max(r.left, b.left), right: Math.min(r.right, b.right), top: Math.max(r.top, b.top), bottom: Math.min(r.bottom, b.bottom) })).filter((r) => r.right > r.left && r.bottom > r.top);
  });
  const fb = f && box(f);
  const name = box(s.querySelector('.strip-call > b'));
  const now = box(s.querySelector('.strip-now'));
  const intent = box(s.querySelector('.strip-intent'));
  return {
    id: s.dataset.session, height: box(s).height, state: [...s.classList].find((c) => c.startsWith('st-')).slice(3),
    alarm: !!s.querySelector('.strip-now.is-alarm'),
    face: f && {
      shown: f.getClientRects().length > 0 && f.complete && f.naturalWidth > 0,
      // under the start of the name and the now-line, beside the intent, and on no glyph
      under: Math.abs(fb.left - name.left) <= 1 && fb.top >= now.bottom - 1 && fb.right <= intent.left + 1 && fb.bottom <= box(s).bottom,
      onText: text.filter((r) => Math.min(r.right, fb.right) - Math.max(r.left, fb.left) > 0.5 && Math.min(r.bottom, fb.bottom) - Math.max(r.top, fb.top) > 0.5).length,
      state: f.dataset.state, kind: f.dataset.kind, src: new URL(f.src).pathname, title: f.title, alt: f.alt, motion: f.dataset.motion,
      moving: f.getAnimations().length, height: fb.height,
    },
  };
}));

/**
 * Names as a fleet gives them (D79): nine branches of 29 to 40 characters, the length a strip's face once pushed onto a
 * second line, and a Korean name of 25 characters about as wide as the longest.
 */
const NAMES = ['fix/checkout-timeout-retry-logic', 'feat/refund-api-partial-refunds', 'chore/upgrade-node-26-and-deps', 'feat/settlement-export-csv-v2',
  'docs/architecture-faces-section', 'feat/order-history-pagination', 'refactor/payment-gateway-adapter', 'fix/flaky-e2e-on-windows-runner',
  'feat/settlement-export-streaming-cursors', '결제-모듈-부분-환불-응답에-남은-금액-더하기'];

/**
 * Each strip that draws a face, given each of NAMES in turn: its height, its name's height and width, its project's width,
 * its now-line's and where the age at the end of that line stands, with the face drawn and with the face put away — read
 * in one frame, the strip's own name put back after. What differs is listed; `n` is how many strips were read.
 */
const nameRoom = (page) => page.evaluate((names) => {
  const out = { n: 0, differ: [] };
  for (const s of document.querySelectorAll('.rack-pane a.strip.has-face')) {
    const f = s.querySelector(':scope > .strip-face');
    const b = s.querySelector('.strip-call > b');
    const p = s.querySelector('.strip-call > span');
    if (!f || !f.getClientRects().length) continue;
    out.n += 1;
    const kids = [...b.childNodes];
    const now = s.querySelector('.strip-now');
    const age = s.querySelector('.strip-nowline > .strip-time');
    const read = () => ({ strip: s.getBoundingClientRect().height, name: b.getBoundingClientRect().height, nameWidth: b.getBoundingClientRect().width, project: p ? p.clientWidth : 0, now: now.clientWidth, age: [age.getBoundingClientRect().left, age.getBoundingClientRect().top] });
    for (const name of names) {
      b.textContent = name;
      const on = read();
      s.classList.remove('has-face');
      f.style.display = 'none';
      const off = read();
      s.classList.add('has-face');
      f.style.display = '';
      if (JSON.stringify(on) !== JSON.stringify(off)) out.differ.push(`${s.dataset.session.slice(0, 8)} ${name}: ${JSON.stringify(off)} without the face, ${JSON.stringify(on)} with`);
    }
    b.replaceChildren(...kids);
  }
  return out;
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
  return { shown: f.getClientRects().length > 0, on, off };
});

/** The key sheet's face switch, set to `on`, and the sheet closed again. */
async function switchFaces(page, on) {
  await page.locator('.top-tools button[aria-label="키보드"]').click();
  const box = page.locator('.key-sheet .face-toggle');
  if (on) await box.check(); else await box.uncheck();
  await page.locator('.key-sheet .modal-head button').click();
}

test('faces: off, the page asks for none of them; on, each strip (beside its intent) and the deck\'s head draw a still face of the kind with the state\'s expression, take no room from a name or the now-line and grow by nothing; off again, they go; the choice outlives a reload; a snapshot draws none', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  const asked = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.protocol.startsWith('http')) asked.push(u.pathname); });
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  const off = await strips(page);
  const id = off[0].id;
  await view(page, `#/s/${id}`);
  const headOff = await page.evaluate(() => document.querySelector('.deck .deck-head').getBoundingClientRect().height);

  // Off: no face, and the page asked for its boot graph's modules, nothing of the faces.
  assert.ok(off.length >= 7 && off.every((s) => !s.face), 'no face drawn');
  assert.deepEqual(asked.filter((p) => p.startsWith('/cast/') || p === '/js/faces.js'), [], 'nothing of the faces asked for');
  assert.deepEqual(new Set(asked.filter((p) => p.startsWith('/js/') && p !== '/js/boot.js')), BOOT, 'the modules asked for are the boot graph');

  // On: the faces' module and the kit are asked for once the switch is turned on.
  const before = asked.length;
  await switchFaces(page, true);
  await page.waitForFunction((n) => document.querySelectorAll('.rack-pane img.strip-face').length === n, off.length);
  // With the deck open, the strips' faces have gone with their intents, and their pictures are not fetched.
  assert.equal(await stripFaces(page), 0, 'no strip face while a deck is open');
  const deckOwn = await page.evaluate(() => new URL(document.querySelector('.deck .deck-meta > img.deck-face').src).pathname);
  assert.deepEqual([...new Set(asked.slice(before).filter((p) => p.endsWith('.png')))], [deckOwn], 'only the deck\'s picture while a deck is open');
  await view(page, '#/');
  await page.waitForFunction((n) => [...document.querySelectorAll('.rack-pane .strip-face')].filter((f) => f.complete && f.naturalWidth > 0).length === n, off.length);
  const on = await strips(page);
  const later = asked.slice(before);
  assert.ok(['/js/faces.js', '/cast/cast.js', '/cast/cast.json'].every((p) => later.includes(p)), later.join(' '));
  assert.deepEqual(later.filter((p) => p.startsWith('/cast/') && !/^\/cast\/(cast\.js|cast\.json|[\w-]+\/bust\/(needs_you|working|your_turn|idle|alarm)\.png)$/.test(p)), [], 'only the kit and still pictures');
  const names = Object.values(CAST.characters).map((c) => c.name);
  const wrong = [];
  for (const s of on) {
    const was = off.find((x) => x.id === s.id);
    const want = s.alarm ? 'alarm' : s.state;
    const f = s.face;
    if (!f?.shown || !f.under || f.onText) wrong.push(`${s.id}: no face under the start of the name, clear of the text: ${JSON.stringify(f)}`);
    else {
      if (f.state !== want || !f.src.endsWith(`/bust/${want}.png`)) wrong.push(`${s.id}: ${s.state}${s.alarm ? ' (alarm)' : ''} drawn as ${f.state} ${f.src}`);
      // The demo's kinds are read from words: inferred, and said so. The kind only, never the character's name.
      if (f.title !== `${words(`cast.role.${f.kind}`)} ${words('wd.inferred')}` || names.some((n) => f.title.includes(n))) wrong.push(`${s.id}: title ${f.title}`);
      if (f.alt !== '' || f.motion !== 'off' || f.moving) wrong.push(`${s.id}: not a still decoration: ${JSON.stringify(f)}`);
    }
    if (s.height !== was.height) wrong.push(`${s.id}: ${was.height} px high without a face, ${s.height} px with`);
  }
  assert.deepEqual(wrong, []);
  assert.ok(on.some((s) => s.face.state === 'alarm') && new Set(on.map((s) => s.face.state)).size >= 4, `the demo's expressions: ${on.map((s) => s.face.state)}`);

  // Each of NAMES in every strip, from 1920 px to 2560 (the rack stops growing at 460 px from about 2091): the face takes
  // nothing of the name's row, its project's room, the now-line's, the age's place or the strip's height.
  for (const width of [1920, 1999, 2048, 2560]) {
    await page.setViewportSize({ width, height: 1080 });
    const room = await nameRoom(page);
    assert.ok(room.n >= 7, `${width}: ${room.n} strips drew a face`);
    assert.deepEqual(room.differ, [], `${width}`);
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  await view(page, `#/s/${id}`);

  // The deck's head: the strip's face, on its line of facts, and the head as high as before.
  const deck = await page.evaluate(() => {
    const f = document.querySelector('.deck .deck-meta > .deck-face');
    return f && { kind: f.dataset.kind, state: f.dataset.state, shown: f.getClientRects().length > 0, head: document.querySelector('.deck .deck-head').getBoundingClientRect().height };
  });
  const mine = on.find((s) => s.id === id);
  assert.deepEqual(deck, { kind: mine.face.kind, state: mine.face.state, shown: true, head: headOff });
  // The head with its face and without, in one frame, at each layout whose facts are one line: as high.
  const form = async (width, w) => {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForFunction((c) => document.querySelector('.app')?.classList.contains(c), `w-${w}`);
  };
  const heads = [];
  for (const [width, w] of [[1024, 'm'], [1366, 'l'], [1920, 'xl']]) {
    await form(width, w);
    const h = await headRoom(page);
    if (!h.shown || h.on !== h.off) heads.push(`${width}: ${JSON.stringify(h)}`);
  }
  assert.deepEqual(heads, []);
  // Narrower than 1920 px the strips draw none (a narrower rack would give more of its intents to the face); at 980 px
  // and below, where the deck's facts wrap onto more lines, the deck's head draws none either. [strips on the board, deck]
  const shownAt = async (width, w) => {
    await form(width, w);
    const deck = await page.evaluate(() => [...document.querySelectorAll('.deck .deck-face')].filter((f) => f.getClientRects().length > 0).length);
    await view(page, '#/');
    const board = await stripFaces(page);
    await view(page, `#/s/${id}`);
    return [board, deck];
  };
  assert.deepEqual(await shownAt(1800, 'xl'), [0, 1], 'at 1800 px: the deck\'s face only');
  assert.deepEqual(await shownAt(1440, 'l'), [0, 1], 'at 1440 px: the deck\'s face only');
  assert.deepEqual(await shownAt(900, 's'), [0, 0], 'at 900 px: none');
  assert.deepEqual(await shownAt(500, 's'), [0, 0], 'at 500 px: none');
  await page.setViewportSize({ width: 1920, height: 1080 });

  // The choice outlives a reload; off, the faces go, and that outlives a reload too.
  await view(page, '#/');
  await page.reload();
  await page.waitForSelector('.rack-pane img.strip-face');
  await switchFaces(page, false);
  await page.waitForFunction(() => !document.querySelector('.strip-face, .deck-face'));
  const reloaded = asked.length;
  await page.reload();
  await waitOrTell(page, '.strip', seen);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.strip-face, .deck-face').count(), 0);
  assert.deepEqual(asked.slice(reloaded).filter((p) => p.startsWith('/cast/') || p === '/js/faces.js'), []);
  assert.deepEqual(seen.problems, []);

  // A snapshot, even in a browser that has faces on: none drawn, no switch, nothing asked for but the file.
  const file = path.join(tmpDir('centaur-snap-'), 'snapshot.html');
  fs.writeFileSync(file, renderSnapshot(await buildSnapshot(app.index)));
  const snap = await context.newPage();
  const snapSeen = watchPage(snap);
  const requests = [];
  snap.on('request', (r) => { if (!r.url().startsWith('data:')) requests.push(r.url()); });
  await snap.addInitScript(() => { try { localStorage.setItem('centaur.faces', '1'); } catch { /* no storage here */ } });
  await snap.goto(pathToFileURL(file).href);
  await waitOrTell(snap, '.strip', snapSeen);
  await snap.locator('.top-tools button[aria-label="키보드"]').click();
  await snap.waitForSelector('.key-sheet .read-guide');
  assert.equal(await snap.locator('.strip-face, .deck-face, .face-toggle').count(), 0);
  assert.deepEqual(requests, [pathToFileURL(file).href]);
  assert.deepEqual(snapSeen.problems, []);
});

test('faces: the deck\'s face takes its expression from the deck\'s own status line, not from the board\'s row', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => { try { localStorage.setItem('centaur.faces', '1'); } catch { /* no storage here */ } });
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane img.strip-face', seen);
  await page.waitForFunction(() => [...document.querySelectorAll('.rack-pane .strip-face')].every((f) => f.tagName === 'IMG'));
  // A session the board's row says is not resting (its now-line not in the alarm colour); its deck's record is made to
  // say it rests, as a deck read a moment after the row would.
  const row = (await strips(page)).find((s) => s.state !== 'idle' && !s.alarm);
  assert.ok(row?.face, 'a strip of a session at work or waiting, with its face');
  await page.route(`**/api/sessions/${row.id}/lite**`, async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const d = await res.json();
    await route.fulfill({ response: res, json: { ...d, status: { ...d.status, state: 'idle', reason: 'reviewed' } } });
  });
  await view(page, `#/s/${row.id}`);
  await page.waitForSelector('.deck.st-idle .deck-meta > img.deck-face');
  const deck = await page.evaluate(() => { const f = document.querySelector('.deck .deck-meta > img.deck-face'); return { kind: f.dataset.kind, state: f.dataset.state, src: new URL(f.src).pathname }; });
  const strip = await page.evaluate((id) => document.querySelector(`.rack-pane a.strip[data-session="${id}"] > .strip-face`)?.dataset.state, row.id);
  assert.equal(strip, row.state, 'the strip\'s face says the row\'s state');
  assert.deepEqual(deck, { kind: row.face.kind, state: 'idle', src: deck.src.replace(/[\w-]+\.png$/, 'idle.png') }, `the deck says it rests; the row says ${row.state}`);
  assert.deepEqual(seen.problems, []);
});

test('faces: a strip whose intent line draws nothing has no face — the face stands beside the intent, and an empty line has no room for it', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => { try { localStorage.setItem('centaur.faces', '1'); } catch { /* no storage here */ } });
  const page = await context.newPage();
  const seen = watchPage(page);
  // The first strip's session titled with white space only (a custom title is the transcript's word, and the row keeps
  // it as given): its intent line collapses to its padding, a row lower than a face.
  const target = '11111111-de00-4000-8000-000000000001';
  await page.route('**/api/overview**', async (route) => {
    const res = await passOn(route);
    if (!res) return;
    const o = await res.json();
    await route.fulfill({ response: res, json: { ...o, sessions: (o.sessions ?? []).map((s) => (s.id === target ? { ...s, title: ' \t ' } : s)) } });
  });
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane .strip-face', seen);
  await page.waitForFunction(() => [...document.querySelectorAll('.rack-pane .strip-face')].every((f) => f.complete && f.naturalWidth > 0));
  const read = await page.evaluate((id) => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => {
    const f = s.querySelector(':scope > .strip-face');
    const box = s.getBoundingClientRect();
    const fb = f && f.getClientRects().length ? f.getBoundingClientRect() : null;
    return { id: s.dataset.session, mine: s.dataset.session === id, intent: s.querySelector('.strip-intent').getBoundingClientRect().height, hasFace: s.classList.contains('has-face'), face: !!fb, inside: !fb || (fb.top >= box.top - 0.5 && fb.bottom <= box.bottom + 0.5) };
  }), target);
  const mine = read.find((s) => s.mine);
  assert.ok(mine && mine.intent < 22, `the empty intent line is lower than a face: ${JSON.stringify(mine)}`);
  assert.deepEqual({ hasFace: mine.hasFace, face: mine.face }, { hasFace: false, face: false }, `no face, and the strip as without faces: ${JSON.stringify(mine)}`);
  assert.ok(read.filter((s) => !s.mine).every((s) => s.face), 'the other strips keep theirs');
  assert.deepEqual(read.filter((s) => !s.inside).map((s) => s.id), [], 'no face outside its strip');
  assert.deepEqual(seen.problems, []);
});

/** The demo's settlement-export, whose later prompts ran in acceptEdits: its deck's head draws the red mode badge. */
const LOOSE = '10101010-de00-4000-8000-000000000010';

test('faces: the deck head\'s red permission-mode badge is never what gives way — whole at 981, 1024 and 1366 px, in Korean and English, faces off and on', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  // Scrollbars drawn: the room a line of facts has is what a desktop browser leaves it.
  const barred = await launchBrowser({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  t.after(() => barred.close());
  const cut = [];
  for (const locale of ['ko-KR', 'en-US']) {
    for (const on of [false, true]) {
      const context = await barred.newContext({ viewport: { width: 1366, height: 768 }, locale });
      context.setDefaultTimeout(8000);
      await context.addInitScript((v) => { try { localStorage.setItem('centaur.faces', v); } catch { /* no storage here */ } }, on ? '1' : '0');
      const page = await context.newPage();
      const seen = watchPage(page);
      await page.goto(`${app.url}&next=/s/${LOOSE}`);
      await waitOrTell(page, '.deck .deck-meta > .mode-badge.is-alarm', seen);
      if (on) await page.waitForFunction(() => { const f = document.querySelector('.deck .deck-meta > img.deck-face'); return !!f && f.complete && f.naturalWidth > 0; });
      for (const [width, w] of [[981, 'm'], [1024, 'm'], [1366, 'l']]) {
        await page.setViewportSize({ width, height: 768 });
        await page.waitForFunction((c) => document.querySelector('.app')?.classList.contains(c), `w-${w}`);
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
      await context.close();
    }
  }
  assert.deepEqual(cut, [], 'the badge whole inside the line of facts');
});

/**
 * Where the board's text and the deck head's stand: each strip's name, intent (its text) and now-line, and the head's
 * title, name and each item on its line of facts. A face's own element is left out; what it pushes is not.
 */
const places = (page) => page.evaluate(() => {
  const left = (el) => (el ? Math.round(el.getBoundingClientRect().left * 10) / 10 : null);
  const textLeft = (el) => {
    if (!el) return null;
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getClientRects()[0];
    return r ? Math.round(r.left * 10) / 10 : null;
  };
  const strips = [...document.querySelectorAll('.rack-pane a.strip')].map((s) => ({
    id: s.dataset.session, name: left(s.querySelector('.strip-call > b')), intent: left(s.querySelector('.strip-intent')),
    text: textLeft(s.querySelector('.strip-intent')), now: left(s.querySelector('.strip-now')), height: s.getBoundingClientRect().height,
  }));
  const head = document.querySelector('.deck .deck-head');
  const deck = head && {
    title: JSON.stringify(head.querySelector('h1').getBoundingClientRect()), height: head.getBoundingClientRect().height,
    facts: [...head.querySelectorAll('.deck-meta > :not(.deck-face)')].map((el) => `${el.textContent.trim().slice(0, 12)} ${left(el)}`),
  };
  return { strips, deck };
});

test('faces: the room comes with the switch, not with the kit — when the faces arrive nothing on the board or in the deck\'s head moves, only the pictures appear', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => { try { localStorage.setItem('centaur.faces', '1'); } catch { /* no storage here */ } });
  // The kit's data held back until the page is read: what stands before the faces come.
  let open = () => {};
  let gate = Promise.resolve();
  const hold = () => { gate = new Promise((r) => { open = r; }); };
  await context.route('**/cast/cast.json', async (route) => { await gate; await route.continue(); });
  const arrived = (page, sel) => page.waitForFunction((s) => { const f = [...document.querySelectorAll(s)]; return f.length > 0 && f.every((x) => x.tagName === 'IMG' && x.complete && x.naturalWidth > 0); }, sel);

  // A page opened with faces on: the board.
  hold();
  const page = await context.newPage();
  const seen = watchPage(page);
  const asked = page.waitForRequest('**/cast/cast.json');
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane a.strip', seen);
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
  const deck = await context.newPage();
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

test('faces: a picture that does not load leaves its place empty — no broken-image box in a strip or in the deck\'s head, and nothing moves', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => { try { localStorage.setItem('centaur.faces', '1'); } catch { /* no storage here */ } });
  await context.route('**/cast/**/*.png', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }));
  const page = await context.newPage();
  // The browser's own line for each refused picture is expected here.
  const seen = watchPage(page, { ignore: /status of 404/ });
  /** The faces' elements under `scope`, once every picture asked for has failed: how many, and which draw a broken image. */
  const failed = async (scope) => {
    await page.waitForFunction((s) => {
      const f = [...document.querySelectorAll(`${s} .strip-face, ${s} .deck-face`)];
      return f.length > 0 && f.every((x) => x.tagName !== 'IMG' || x.complete);
    }, scope);
    return page.evaluate((s) => {
      const f = [...document.querySelectorAll(`${s} .strip-face, ${s} .deck-face`)];
      return {
        n: f.length,
        broken: f.filter((x) => x.tagName === 'IMG' && x.getClientRects().length > 0 && x.naturalWidth === 0).map((x) => x.getAttribute('src')),
        boxes: f.filter((x) => x.getClientRects().length > 0).map((x) => Math.round(x.getBoundingClientRect().width)),
      };
    }, scope);
  };
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane a.strip.has-face', seen);
  const board = await failed('.rack-pane');
  assert.ok(board.n >= 7, `${board.n} faces' places`);
  assert.deepEqual(board.broken, [], 'no broken picture drawn on the board');
  assert.ok(board.boxes.length >= 7 && board.boxes.every((w) => w === 22), `each place kept: ${board.boxes}`);
  await view(page, `#/s/${await page.evaluate(() => document.querySelector('.rack-pane a.strip').dataset.session)}`);
  const deck = await failed('.deck .deck-meta');
  assert.deepEqual(deck.broken, [], 'no broken picture drawn in the deck\'s head');
  assert.deepEqual(deck.boxes, [22], 'the head\'s place kept');
  assert.deepEqual(seen.problems, []);
});

test('faces: a kit that does not come gives the places back — the board and the deck\'s head as with faces off, and nothing said', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane a.strip', seen);
  const off = await places(page);
  // On, with the kit's data refused: the places come with the switch, and go when the kit does not.
  await context.route('**/cast/cast.json', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }));
  const refused = page.waitForResponse('**/cast/cast.json');
  await switchFaces(page, true);
  await refused;
  await page.waitForFunction(() => !document.querySelector('.strip-face, .deck-face, .strip.has-face'));
  assert.deepEqual(await places(page), off, 'the board as with faces off');
  await view(page, `#/s/${off.strips[0].id}`);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.deck-face').count(), 0, 'no place in the deck\'s head');
  assert.deepEqual(seen.problems.filter((p) => !/status of 404/.test(p)), [], 'nothing said but the browser\'s own line for the refused file');
});

test('faces: on, a picture is fetched only where a face is drawn — none for the board at 1440 px, the deck\'s own at 1440, none at 900 px', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  await context.addInitScript(() => { try { localStorage.setItem('centaur.faces', '1'); } catch { /* no storage here */ } });
  const page = await context.newPage();
  const seen = watchPage(page);
  const pictures = [];
  page.on('request', (r) => { const p = new URL(r.url()).pathname; if (/^\/cast\/.+\.png$/.test(p)) pictures.push(p); });
  /** The kit has come and each strip holds its picture, drawn or not: a moment for any fetch to start. */
  const settled = async () => {
    await page.waitForFunction(() => document.querySelectorAll('.rack-pane img.strip-face').length >= 7);
    await page.waitForTimeout(400);
  };
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane a.strip', seen);
  await settled();
  assert.deepEqual(pictures, [], 'the board at 1440 px draws no face, and fetches none');
  const ids = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => s.dataset.session));
  await view(page, `#/s/${ids[0]}`);
  await page.waitForFunction(() => { const f = document.querySelector('.deck .deck-meta > img.deck-face'); return !!f && f.complete && f.naturalWidth > 0; });
  const own = await page.evaluate(() => new URL(document.querySelector('.deck .deck-meta > img.deck-face').src).pathname);
  assert.deepEqual([...new Set(pictures)], [own], 'the deck\'s face at 1440 px, and only it');
  pictures.length = 0;
  await page.setViewportSize({ width: 900, height: 900 });
  await page.waitForFunction(() => document.querySelector('.app')?.classList.contains('w-s'));
  await view(page, `#/s/${ids[1]}`);
  await page.waitForSelector('.deck .deck-meta > img.deck-face', { state: 'attached' });
  await view(page, '#/');
  await settled();
  assert.deepEqual(pictures, [], 'at 900 px no face is drawn, and none is fetched');
  assert.deepEqual(seen.problems, []);
});
