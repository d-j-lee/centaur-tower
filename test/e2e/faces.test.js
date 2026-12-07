// End-to-end, session faces (D83): the viewer turns them on in the key sheet and they stay on in this browser. Off, the
// page asks for nothing of them: its modules are the boot graph the snapshot's bundler reads, and nothing under /cast/.
// On, the faces' module and the kit come after the board, each strip of the widest rack draws its session's face before
// its name — the expression its state, the alarm of its now-line first; a still picture — without growing, the deck's
// head draws the same face on its line of facts without growing either, and the title says the kind, never the
// character's name. Off again, they go; a reload keeps the choice. A snapshot never draws one. Run with `npm run e2e`.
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
import { launchBrowser } from './browser.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const CAST = JSON.parse(fs.readFileSync(path.join(WEB, 'cast', 'cast.json'), 'utf8'));
/** The page's boot graph: the modules main.js imports, as the snapshot's bundler follows them. */
const BOOT = new Set([...bundleModules(path.join(WEB, 'js'), 'main.js').matchAll(/__def\("\.\/([^"]+)"/g)].map((m) => `/js/${m[1]}`));

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/** Each strip's height, its state, whether its now-line is in the alarm colour, and its face as drawn. */
const strips = (page) => page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => {
  const f = s.querySelector('.strip-call > .strip-face');
  return {
    id: s.dataset.session, height: s.getBoundingClientRect().height, state: [...s.classList].find((c) => c.startsWith('st-')).slice(3),
    alarm: !!s.querySelector('.strip-now.is-alarm'),
    face: f && {
      shown: f.getClientRects().length > 0 && f.complete && f.naturalWidth > 0, first: f === s.querySelector('.strip-call').firstElementChild,
      state: f.dataset.state, kind: f.dataset.kind, src: new URL(f.src).pathname, title: f.title, alt: f.alt, motion: f.dataset.motion,
      moving: f.getAnimations().length, height: f.getBoundingClientRect().height,
    },
  };
}));

/** The key sheet's face switch, set to `on`, and the sheet closed again. */
async function switchFaces(page, on) {
  await page.locator('.top-tools button[aria-label="키보드"]').click();
  const box = page.locator('.key-sheet .face-toggle');
  if (on) await box.check(); else await box.uncheck();
  await page.locator('.key-sheet .modal-head button').click();
}

test('faces: off, the page asks for none of them; on, each strip and the deck\'s head draw a still face of the kind with the state\'s expression, and grow by nothing; off again, they go; the choice outlives a reload; a snapshot draws none', async (t) => {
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
  const id = (await strips(page))[0].id;
  await page.evaluate((hash) => { location.hash = hash; }, `#/s/${id}`);
  await page.waitForSelector('.deck .deck-head');
  const headOff = await page.evaluate(() => document.querySelector('.deck .deck-head').getBoundingClientRect().height);
  const off = await strips(page);

  // Off: no face, and the page asked for its boot graph's modules, nothing of the faces.
  assert.ok(off.length >= 7 && off.every((s) => !s.face), 'no face drawn');
  assert.deepEqual(asked.filter((p) => p.startsWith('/cast/') || p === '/js/faces.js'), [], 'nothing of the faces asked for');
  assert.deepEqual(new Set(asked.filter((p) => p.startsWith('/js/') && p !== '/js/boot.js')), BOOT, 'the modules asked for are the boot graph');

  // On: the faces come after the board.
  const before = asked.length;
  await switchFaces(page, true);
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
    if (!f?.shown || !f.first) wrong.push(`${s.id}: no face before the name: ${JSON.stringify(f)}`);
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

  // The deck's head: the strip's face, on its line of facts, and the head as high as before.
  const deck = await page.evaluate(() => {
    const f = document.querySelector('.deck .deck-meta > .deck-face');
    return f && { kind: f.dataset.kind, state: f.dataset.state, shown: f.getClientRects().length > 0, head: document.querySelector('.deck .deck-head').getBoundingClientRect().height };
  });
  const mine = on.find((s) => s.id === id);
  assert.deepEqual(deck, { kind: mine.face.kind, state: mine.face.state, shown: true, head: headOff });
  // Narrower, the rack's strips give their room back to the name (below 1920 px), and the narrowest page's deck too.
  const shownAt = async (width) => {
    await page.setViewportSize({ width, height: 900 });
    return page.evaluate(() => ['.rack-pane .strip-face', '.deck .deck-face'].map((sel) => [...document.querySelectorAll(sel)].filter((f) => f.getClientRects().length > 0).length));
  };
  assert.deepEqual(await shownAt(1440), [0, 1], 'at 1440 px: the deck\'s face only');
  assert.deepEqual(await shownAt(500), [0, 0], 'at 500 px: none');
  await page.setViewportSize({ width: 1920, height: 1080 });

  // The choice outlives a reload; off, the faces go, and that outlives a reload too.
  await page.reload();
  await page.waitForSelector('.rack-pane .strip-face');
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
