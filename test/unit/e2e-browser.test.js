// How the e2e suite launches Chromium (test/e2e/browser.js): on Windows without TcpPortRandomizationWin, the feature
// that makes Chromium set SO_RANDOMIZE_PORT before each connect (docs/VERIFICATION.md, 흔들린 테스트). Chromium keeps
// only the last --disable-features switch it is given, and Playwright already sends one, so the feature joins
// Playwright's own list in one switch instead of replacing it. Only browser.js loads Playwright, by any of its packages
// in any quotes, by name or by a path through node_modules, and no other e2e file launches or connects to a browser
// itself (any of Playwright's launchers, however its method is reached, or a second browser by browserType()). What this
// reads is the source's code, comments aside: a file that reaches Playwright by a name it builds at run time is not seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchOptions } from '../e2e/browser.js';
import { jsPieces } from '../../scripts/string-use.js';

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

/** `src` with its comments blanked and, with `strings`, the text of its quoted strings too, every offset in its place. */
function codeOf(src, strings = false) {
  const { comments, strings: quoted } = jsPieces(src);
  const out = src.split('');
  const blank = (from, to) => { for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' '; };
  for (const [from, to] of comments) blank(from, to);
  if (strings) for (const q of quoted) blank(q.at + 1, q.at + 1 + q.text.length);
  return out.join('');
}

/**
 * Whether a file's source names one of Playwright's packages to load it: playwright, playwright-core or @playwright/test,
 * or a path inside one, in any quotes (an import, a require, a dynamic import), by its name or by a path through
 * node_modules that reaches it, with slashes or backslashes (`'../../node_modules/playwright/index.mjs'`).
 */
const loadsPlaywright = (src) => /['"`](?:[^'"`\n]*[\\/])?(?:(?<=['"`])|node_modules[\\/]+)(?:@playwright[\\/]+test|playwright(?:-core)?)(?:[\\/][^'"`\n]*)?['"`]/.test(codeOf(src));
/**
 * Whether a file's source gets a browser of its own: any of Playwright's launchers (chromium, firefox, webkit, _electron,
 * _android), by a dot, `?.` or a computed key, launching (a browser, a browser server, a persistent context) or
 * connecting (connect, connectOverCDP); or a browser's `browserType()`, which gives a second browser from the one
 * launchBrowser returns, without its launch options. Comments are not read, nor, for this, the text of strings.
 */
const launchesBrowser = (src) => /\b(?:chromium|firefox|webkit|_electron|_android)\s*(?:\??\.\s*(?:launch(?:Server|PersistentContext)?|connect(?:OverCDP)?)\s*\(|(?:\?\.)?\s*\[)|\bbrowserType\s*\(/.test(codeOf(src, true));

test('the guard sees every way a file can load Playwright or get a browser of its own', () => {
  const load = [
    "import { chromium } from 'playwright';",
    'const { chromium } = createRequire(import.meta.url)("playwright-core");',
    'const { chromium } = createRequire(import.meta.url)(`playwright`);',
    "const { chromium } = await import('playwright-core/lib/inprocess');",
    "import { test, chromium } from '@playwright/test';",
    'const pw = require(`@playwright/test/lib/index.js`);',
    // By a path through node_modules: the package is the same, loaded without its name.
    "import { firefox } from '../../node_modules/playwright/index.mjs';",
    "const pw = await import('/repo/node_modules/@playwright/test/index.js');",
    'const { webkit } = require("../node_modules/playwright-core");',
    // A Windows path, with backslashes.
    String.raw`const pw = require('..\\..\\node_modules\\playwright');`,
  ];
  for (const src of load) assert.ok(loadsPlaywright(src), src);
  const launch = ['await chromium.launch()', 'await chromium .launch ({ headless: true })', 'await chromium.launchServer()', 'await chromium.launchPersistentContext(dir)',
    // Any of Playwright's browsers, and a browser reached by connecting rather than launching.
    'await firefox.launch()', 'await webkit.launchPersistentContext(dir)', "await chromium.connectOverCDP('http://localhost:9222')", 'await firefox.connect(ws)',
    // Optional and computed access, Playwright's other launchers, and a second browser from the one launchBrowser gives.
    'await chromium?.launch()', "await chromium['launch']()", 'await _electron.launch({ args })', 'const second = await browser.browserType().launch();', 'const type = browser.browserType();'];
  for (const src of launch) assert.ok(launchesBrowser(src), src);
  // What browser.js's callers write, and words about Playwright, are neither.
  for (const src of ["import { launchBrowser } from './browser.js';", 'browser = await launchBrowser();', '// Playwright already sends one', "const PLAYWRIGHT = ['--headless'];", "'playwrights'", "import { notes } from './playwright-notes.js';", 'await page.launchSomething()',
    // A URL or a path that ends in a folder named playwright, and connect words that are not Playwright's.
    "const ISSUE = 'https://github.com/microsoft/playwright/issues/1234';", "// as 'microsoft/playwright' tracks it", "path.join(tmp, 'out/playwright')", '// firefox.connect( is not used', 'el.webkit.connectedCallback()']) {
    assert.ok(!loadsPlaywright(src) && !launchesBrowser(src), src);
  }
});

test('only test/e2e/browser.js loads Playwright; every e2e file launches through launchBrowser', () => {
  const files = e2eFiles().filter((f) => path.relative(E2E, f) !== 'browser.js');
  const launching = [];
  for (const f of files) {
    const name = path.relative(E2E, f);
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!loadsPlaywright(src), `${name} loads Playwright itself`);
    assert.ok(!launchesBrowser(src), `${name} launches or connects to a browser itself`);
    if (/launchBrowser\(/.test(src)) {
      launching.push(name);
      assert.match(src, /^import \{[^}]*\blaunchBrowser\b[^}]*\} from '(\.\.\/)*\.\/browser\.js';$|^import \{[^}]*\blaunchBrowser\b[^}]*\} from '(\.\.\/)+browser\.js';$/m, `${name} calls launchBrowser without importing it`);
    }
  }
  assert.ok(launching.length >= 20, `only ${launching.length} e2e files launch a browser`);
});
