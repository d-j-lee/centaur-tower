// How the e2e suite launches Chromium (test/e2e/browser.js): on Windows without TcpPortRandomizationWin, the feature
// that makes Chromium set SO_RANDOMIZE_PORT before each connect (docs/VERIFICATION.md, 흔들린 테스트). Chromium keeps
// only the last --disable-features switch it is given, and Playwright already sends one, so the feature joins
// Playwright's own list in one switch instead of replacing it. Only browser.js loads Playwright, by any of its packages
// in any quotes, and no other e2e file calls chromium.launch, launchServer or launchPersistentContext itself, so none
// can launch a browser some other way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchOptions } from '../e2e/browser.js';

const E2E = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'e2e');
const PLAYWRIGHT = ['--headless', '--disable-features=PaintHolding,ThirdPartyStoragePartitioning,AutoDeElevate', '--no-sandbox'];
const disables = (opts) => (opts.args ?? []).filter((a) => a.startsWith('--disable-features='));

test('on Windows the feature joins Playwright\'s own --disable-features in one switch, and Playwright\'s is dropped', () => {
  const opts = launchOptions({}, { platform: 'win32', defaults: PLAYWRIGHT });
  assert.deepEqual(disables(opts), ['--disable-features=PaintHolding,ThirdPartyStoragePartitioning,AutoDeElevate,TcpPortRandomizationWin']);
  assert.deepEqual(opts.ignoreDefaultArgs, ['--disable-features=PaintHolding,ThirdPartyStoragePartitioning,AutoDeElevate'], 'only Playwright\'s switch is left out');
});

test('a caller\'s own options survive: its args, its ignoreDefaultArgs, and features it disables itself', () => {
  const opts = launchOptions({ args: ['--lang=ko', '--disable-features=Translate'], ignoreDefaultArgs: ['--hide-scrollbars'], slowMo: 5 }, { platform: 'win32', defaults: PLAYWRIGHT });
  assert.deepEqual(disables(opts), ['--disable-features=PaintHolding,ThirdPartyStoragePartitioning,AutoDeElevate,Translate,TcpPortRandomizationWin']);
  assert.ok(opts.args.includes('--lang=ko'));
  assert.deepEqual(opts.ignoreDefaultArgs, ['--hide-scrollbars', '--disable-features=PaintHolding,ThirdPartyStoragePartitioning,AutoDeElevate']);
  assert.equal(opts.slowMo, 5);
});

test('elsewhere the options are the caller\'s, untouched', () => {
  for (const platform of ['linux', 'darwin']) {
    const given = { args: ['--lang=ko'], ignoreDefaultArgs: ['--hide-scrollbars'] };
    assert.deepEqual(launchOptions(given, { platform, defaults: PLAYWRIGHT }), given, platform);
    assert.deepEqual(launchOptions({}, { platform, defaults: PLAYWRIGHT }), {}, platform);
  }
});

/** Every script under test/e2e (.js, .mjs, .cjs), at any depth (scripts/test.js runs the tests at any depth). */
function e2eFiles(dir = E2E, out = []) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) e2eFiles(p, out);
    else if (/\.[cm]?js$/.test(d.name)) out.push(p);
  }
  return out;
}

/**
 * Whether a file's source names one of Playwright's packages to load it: playwright, playwright-core or @playwright/test,
 * or a path inside one, in any quotes (an import, a require, a dynamic import).
 */
const loadsPlaywright = (src) => /['"`](@playwright\/test|playwright(-core)?)(\/[^'"`]*)?['"`]/.test(src);
/** Whether a file's source launches Chromium on its own: a browser, a browser server or a persistent context. */
const launchesChromium = (src) => /chromium\s*\.\s*launch(Server|PersistentContext)?\s*\(/.test(src);

test('the guard sees every way a file can load Playwright or launch Chromium on its own', () => {
  const load = [
    "import { chromium } from 'playwright';",
    'const { chromium } = createRequire(import.meta.url)("playwright-core");',
    'const { chromium } = createRequire(import.meta.url)(`playwright`);',
    "const { chromium } = await import('playwright-core/lib/inprocess');",
    "import { test, chromium } from '@playwright/test';",
    'const pw = require(`@playwright/test/lib/index.js`);',
  ];
  for (const src of load) assert.ok(loadsPlaywright(src), src);
  const launch = ['await chromium.launch()', 'await chromium .launch ({ headless: true })', 'await chromium.launchServer()', 'await chromium.launchPersistentContext(dir)'];
  for (const src of launch) assert.ok(launchesChromium(src), src);
  // What browser.js's callers write, and words about Playwright, are neither.
  for (const src of ["import { launchBrowser } from './browser.js';", 'browser = await launchBrowser();', '// Playwright already sends one', "const PLAYWRIGHT = ['--headless'];", "'playwrights'"]) {
    assert.ok(!loadsPlaywright(src) && !launchesChromium(src), src);
  }
});

test('only test/e2e/browser.js loads Playwright; every e2e file launches through launchBrowser', () => {
  const files = e2eFiles().filter((f) => path.relative(E2E, f) !== 'browser.js');
  const launching = [];
  for (const f of files) {
    const name = path.relative(E2E, f);
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!loadsPlaywright(src), `${name} loads Playwright itself`);
    assert.ok(!launchesChromium(src), `${name} launches Chromium itself`);
    if (/launchBrowser\(/.test(src)) {
      launching.push(name);
      assert.match(src, /^import \{[^}]*\blaunchBrowser\b[^}]*\} from '(\.\.\/)*\.\/browser\.js';$|^import \{[^}]*\blaunchBrowser\b[^}]*\} from '(\.\.\/)+browser\.js';$/m, `${name} calls launchBrowser without importing it`);
    }
  }
  assert.ok(launching.length >= 20, `only ${launching.length} e2e files launch a browser`);
});
