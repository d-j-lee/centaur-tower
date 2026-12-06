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
import { tmpDir } from '../helpers.js';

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
    else if (/\.[cm]?[jt]s$/.test(d.name)) out.push(p);
  }
  return out;
}

/**
 * `src` with its comments blanked, every offset in its place; with `strings`, the text of its strings and
 * templates too (a template's substitutions stay: they are code). Regular expressions stay: a stretch jsPieces reads as
 * one may be a division, and a launch there is code. In TypeScript, a type-only import or export is blanked whole: Node
 * strips it, and it loads nothing.
 */
function codeOf(src, strings = false) {
  const out = src.split('');
  const blank = (from, to) => { for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' '; };
  const { comments, strings: pieces } = jsPieces(src);
  for (const [from, to] of comments) blank(from, to);
  const typeOnly = /\b(?:import|export)\s+type\s*(?:\{[^}]*\}|\*\s*as\s+[\w$]+|(?!from\b)[\w$]+)\s*from\s*(['"])[^'"\n]*\1/g;
  for (const m of out.join('').matchAll(typeOnly)) blank(m.index, m.index + m[0].length);
  if (strings) for (const p of pieces) for (const [from, to] of p.spans) blank(from, to);
  return out.join('');
}

/** A string's text with its escapes and percent-encoding read (`'pl\x61ywright'`, `'pl%61ywright'`). */
const decoded = (text) => {
  const read = text.replace(/\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|([^]))/g, (all, x, braced, u, c) => (x ?? u ? String.fromCharCode(parseInt(x ?? u, 16)) : braced ? String.fromCodePoint(parseInt(braced, 16)) : c === '\\' ? '/' : c));
  try { return decodeURIComponent(read); } catch { return read; }
};
const PACKAGE = String.raw`(?:@playwright[\\/]+test|playwright(?:-core)?)`;

/**
 * Whether a file's source names one of Playwright's packages to load it: playwright, playwright-core or @playwright/test,
 * or a path inside one, in any quotes (an import, a require, a dynamic import). By its name: a string that starts with
 * it, in any case (Windows and macOS find a package so), escaped or percent-encoded. By a path through node_modules: the
 * string read as a path with slashes and normalized as Node does (`'../../node_modules/./playwright/index.mjs'`). A
 * relative path to a folder of the suite's own (`'./playwright/notes.js'`) is neither.
 */
const loadsPlaywright = (src) => jsPieces(codeOf(src)).strings.some((p) => {
  const text = decoded(p.text);
  if (new RegExp(`^${PACKAGE}(?:[\\/]|$)`, 'i').test(text)) return true;
  return new RegExp(`(?:^|/)node_modules/${PACKAGE}(?:/|$)`, 'i').test(path.posix.normalize(text.replaceAll('\\', '/')));
});
/**
 * Whether a file's source gets a browser of its own: any of Playwright's launchers (chromium, firefox, webkit, _electron,
 * _android), by a dot, `?.` or a key naming the method, launching (a browser, a browser server, a persistent context) or
 * connecting (connect, connectOverCDP); or the BrowserType behind a browser launchBrowser returned (`browserType()`,
 * `_browserType`, `_parent`), which launches a second one without its launch options, reached as a property, a call or
 * a quoted key. Comments are not read, nor, but for such a key, the text of strings.
 */
const launchesBrowser = (src) => /\b(?:chromium|firefox|webkit|_electron|_android)\s*\??\.\s*(?:launch(?:Server|PersistentContext)?|connect(?:OverCDP)?)\s*\(|[.?]\s*(?:_?browserType|_parent)\b|(?<![\w$.])_?browserType\s*(?:\?\.\s*)?\(/.test(codeOf(src, true))
  || /\b(?:chromium|firefox|webkit|_electron|_android)\s*(?:\?\.)?\s*\[\s*['"`](?:launch|connect)/.test(codeOf(src))
  || jsPieces(codeOf(src)).strings.some((p) => /^(?:_?browserType|_parent)$/.test(decoded(p.text)));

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
    // A path that Node normalizes to one through node_modules, and a folder name in another case (Windows, macOS).
    "const pw = await import('../../node_modules/./playwright/index.mjs');",
    "const pw = await import('../../node_modules/.bin/../playwright/index.mjs');",
    "const pw = await import('../../node_modules/Playwright/index.mjs');",
    // A name in another case (resolved on Windows and macOS), escaped, or percent-encoded.
    "import { chromium } from 'Playwright';", "const pw = await import('pl\\x61ywright');", "const pw = await import('../../node_modules/pl%61ywright/index.mjs');",
    // A Windows path, with backslashes.
    String.raw`const pw = require('..\\..\\node_modules\\playwright');`,
  ];
  for (const src of load) assert.ok(loadsPlaywright(src), src);
  const launch = ['await chromium.launch()', 'await chromium .launch ({ headless: true })', 'await chromium.launchServer()', 'await chromium.launchPersistentContext(dir)',
    // Any of Playwright's browsers, and a browser reached by connecting rather than launching.
    'await firefox.launch()', 'await webkit.launchPersistentContext(dir)', "await chromium.connectOverCDP('http://localhost:9222')", 'await firefox.connect(ws)',
    // Optional and computed access, Playwright's other launchers, and a second browser from the one launchBrowser gives.
    'await chromium?.launch()', "await chromium['launch']()", 'await _electron.launch({ args })', 'const second = await browser.browserType().launch();', 'const type = browser.browserType();',
    // browserType however it is reached, and inside a template's substitution.
    'const t = browser._browserType();', 'const t = browser.browserType?.();', "const t = browser['browserType']();", 'const t = browser.browserType.call(browser);',
    'const v = `${await (await browser.browserType().launch()).version()} is what the second browser reports, said at length`;',
    // The BrowserType behind a browser, and a launch where jsPieces reads a division as a regular expression.
    'const t = browser._parent;', 'const x = {} / chromium.launch() / 1;'];
  for (const src of launch) assert.ok(launchesBrowser(src), src);
  // What browser.js's callers write, and words about Playwright, are neither.
  for (const src of ["import { launchBrowser } from './browser.js';", 'browser = await launchBrowser();', '// Playwright already sends one', "const PLAYWRIGHT = ['--headless'];", "'playwrights'", "import { notes } from './playwright-notes.js';", 'await page.launchSomething()',
    // A URL or a path that ends in a folder named playwright, and connect words that are not Playwright's.
    "const ISSUE = 'https://github.com/microsoft/playwright/issues/1234';", "// as 'microsoft/playwright' tracks it", "path.join(tmp, 'out/playwright')", '// firefox.connect( is not used', 'el.webkit.connectedCallback()',
    // A folder of the suite's own named playwright, a name or key that is not a browser's, a version's index, a type-only import.
    "import { notes } from './playwright/notes.js';", "const dir = path.join(root, './playwright/');", "const browserType = 'chromium';", 'const opts = { browserType };', 'const v = versions.chromium[0];', "import type { Page } from 'playwright';"]) {
    assert.ok(!loadsPlaywright(src) && !launchesBrowser(src), src);
  }
});

test('the files the guard reads are every script Node runs under test/e2e, TypeScript too, at any depth', () => {
  const dir = tmpDir('centaur-e2e-files-');
  for (const name of ['a.test.js', 'b.mjs', 'c.cjs', 'd.ts', 'e.mts', 'f.cts', 'sub/g.ts', 'notes.md']) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), '');
  }
  assert.deepEqual(e2eFiles(dir).map((p) => path.relative(dir, p).replaceAll('\\', '/')).sort(), ['a.test.js', 'b.mjs', 'c.cjs', 'd.ts', 'e.mts', 'f.cts', 'sub/g.ts']);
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
