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
