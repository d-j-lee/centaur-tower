// End-to-end: in forced colours (Windows high contrast) the browser paints every background in the system's Canvas,
// so a mark drawn only as a coloured background vanishes: the briefing's activity lanes ("최근 3시간") lost their bars,
// marks and error diamonds, and the context gauge became an empty frame. web/styles.css draws them in system colours
// under `@media (forced-colors: active)`, on the properties themselves (the dj-assets bridge's variables are not
// redefined there). This opens the demo with forced colours on, in the light and the dark scheme, and asks of each mark
// that it has a size and paints something other than what it stands on. Run with `npm run e2e`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTower } from '../../src/cli/tower.js';
import { watchPage, waitOrTell } from './page-watch.js';
import { launchBrowser } from './browser.js';

let browser;
test.before(async () => { browser = await launchBrowser(); });
test.after(async () => { await browser?.close(); });

/**
 * What each element matching `selector` paints, against the background it stands on (its nearest ancestor that paints
 * one): its size, and whether its background or a border is in a colour that is neither transparent nor that ground.
 */
const paints = (page, selector) => page.evaluate((sel) => {
  const seen = (c) => c !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(c);
  const groundOf = (el) => {
    for (let a = el.parentElement; a; a = a.parentElement) { const bg = getComputedStyle(a).backgroundColor; if (seen(bg)) return bg; }
    return 'none';
  };
  return [...document.querySelectorAll(sel)].map((el) => {
    const cs = getComputedStyle(el);
    const ground = groundOf(el);
    const box = el.getBoundingClientRect();
    const border = ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(cs[`border${side}Width`]) >= 1 && cs[`border${side}Style`] !== 'none'
      && seen(cs[`border${side}Color`]) && cs[`border${side}Color`] !== ground);
    const fill = seen(cs.backgroundColor) && cs.backgroundColor !== ground;
    return { what: `${el.className} ${Math.round(box.width * 10) / 10}×${Math.round(box.height * 10) / 10} bg ${cs.backgroundColor} on ${ground}`, sized: box.width >= 1 && box.height >= 1, painted: fill || border };
  });
}, selector);

test('in forced colours, light and dark, the briefing\'s activity bars, prompt, error and compaction marks and the context gauge\'s fill are drawn: a size, and a paint that is not what they stand on', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', forcedColors: 'active' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  await waitOrTell(page, '.lanes .lane-bar', seen);
  assert.equal(await page.evaluate(() => matchMedia('(forced-colors: active)').matches), true, 'the page is in forced colours');
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme, forcedColors: 'active' });
    const wrong = [];
    const count = {};
    for (const selector of ['.lanes .lane-bar:not(.is-open)', '.lanes .lane-bar.is-open', '.lanes .lane-mark', '.lanes .lane-err', '.lanes .lane-cut', '.legend .lane-bar', '.rack-pane .fuel-bar i']) {
      const found = await paints(page, selector);
      count[selector] = found.length;
      for (const p of found) if (!p.sized || !p.painted) wrong.push(`${scheme} ${selector}: ${p.what}`);
    }
    // The demo draws each kind at least once, so an empty list is the page changing, not a pass.
    for (const [selector, n] of Object.entries(count)) assert.ok(n > 0, `${scheme}: the demo draws ${selector}`);
    assert.deepEqual(wrong, [], scheme);
  }
  assert.deepEqual(seen.problems, []);
});

test('in forced colours, light and dark, with faces on (the default), each strip\'s state glyph keeps a size and a colour unlike what it stands on, and the face\'s disc stands clear of it in the tab', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'ko-KR', forcedColors: 'active' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.rack-pane .strip-face > img', seen);
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme, forcedColors: 'active' });
    const read = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a.strip')].map((s) => {
      const seenColour = (c) => c !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(c);
      const g = s.querySelector('.strip-glyph');
      let ground = 'none';
      for (let a = g.parentElement; a; a = a.parentElement) { const bg = getComputedStyle(a).backgroundColor; if (seenColour(bg)) { ground = bg; break; } }
      const gb = g.getBoundingClientRect();
      const f = s.querySelector(':scope > .strip-face');
      const fb = f && f.getClientRects().length ? f.getBoundingClientRect() : null;
      const clear = !fb || Math.min(fb.bottom, gb.bottom) - Math.max(fb.top, gb.top) <= 0.5;
      return { id: s.dataset.session.slice(0, 8), sized: gb.width >= 1 && gb.height >= 1, colour: getComputedStyle(g).color, ground, face: !!fb, clear };
    }));
    assert.ok(read.length >= 7 && read.every((r) => r.face), `${scheme}: every strip draws its face`);
    assert.deepEqual(read.filter((r) => !r.sized || r.colour === r.ground || !r.clear), [], scheme);
  }
  assert.deepEqual(seen.problems, []);
});

test('in forced colours, light and dark, the open session\'s strip has a frame no other strip has, a tab that is not selected has no line under it, and the focus ring is told from both', async (t) => {
  const app = await runTower({ demo: true, port: 0, quiet: true });
  t.after(() => app.stop());
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'ko-KR', forcedColors: 'active' });
  t.after(() => context.close());
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const seen = watchPage(page);
  await page.goto(app.url);
  await waitOrTell(page, '.strip', seen);
  await page.locator('.strip').nth(1).click();
  await page.waitForSelector('.tabs .tab[aria-selected="true"]');
  await page.waitForSelector('.strip.is-selected');
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme, forcedColors: 'active' });
    await page.evaluate(() => document.activeElement?.blur());
    const read = () => page.evaluate(() => {
      const seenColour = (c) => c !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(c);
      const groundOf = (el) => { for (let a = el; a; a = a.parentElement) { const bg = getComputedStyle(a).backgroundColor; if (seenColour(bg)) return bg; } return 'none'; };
      const line = (cs, side, ground) => parseFloat(cs[`border${side}Width`]) >= 1 && cs[`border${side}Style`] !== 'none' && seenColour(cs[`border${side}Color`]) && cs[`border${side}Color`] !== ground;
      // A focus ring no box that scrolls cuts off: it stands inside every such ancestor.
      const ring = (el) => {
        const cs = getComputedStyle(el);
        if (cs.outlineStyle === 'none' || parseFloat(cs.outlineWidth) < 2 || cs.outlineColor === groundOf(el)) return false;
        const out = parseFloat(cs.outlineOffset) + parseFloat(cs.outlineWidth);
        const b = el.getBoundingClientRect();
        for (let a = el.parentElement; a; a = a.parentElement) {
          if (getComputedStyle(a).overflowY === 'visible') continue;
          const c = a.getBoundingClientRect();
          if (b.top - out < c.top - 0.5 || b.bottom + out > c.bottom + 0.5 || b.left - out < c.left - 0.5) return 'cut';
        }
        return true;
      };
      return {
        strips: [...document.querySelectorAll('.rack-pane a.strip')].map((s) => {
          const frame = getComputedStyle(s, '::after');
          return { open: s.classList.contains('is-selected'), framed: frame.content !== 'none' && ['Top', 'Right', 'Bottom', 'Left'].every((side) => line(frame, side, groundOf(s)) && parseFloat(frame[`border${side}Width`]) >= 2), ring: ring(s) };
        }),
        tabs: [...document.querySelectorAll('.tabs .tab')].map((b) => ({ open: b.getAttribute('aria-selected') === 'true', lined: line(getComputedStyle(b), 'Bottom', groundOf(b)), ring: ring(b) })),
      };
    });
    const at = await read();
    assert.equal(at.strips.filter((s) => s.open).length, 1, scheme);
    assert.deepEqual(at.strips.filter((s) => s.framed !== s.open || s.ring), [], `${scheme}: only the open session is framed`);
    assert.ok(at.tabs.length >= 4 && at.tabs.filter((b) => b.open).length === 1, scheme);
    assert.deepEqual(at.tabs.filter((b) => b.lined !== b.open || b.ring), [], `${scheme}: only the selected tab is lined`);
    // With the focus on them by keyboard, the ring stands around the frame and around the tab.
    await page.locator('.strip.is-selected').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.deepEqual((await read()).strips.filter((s) => s.open || s.ring), [{ open: true, framed: true, ring: true }], scheme);
    await page.locator('.tabs .tab[aria-selected="true"]').focus();
    await page.keyboard.press('ArrowRight');
    const tabs = (await read()).tabs.filter((b) => b.ring);
    assert.deepEqual(tabs.map((b) => b.ring), [true], `${scheme}: ${JSON.stringify(tabs)}`);
    await page.keyboard.press('ArrowLeft');
  }
  assert.deepEqual(seen.problems, []);
});
