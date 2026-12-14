// How the e2e suite launches Chromium (test/e2e/browser.js): on Windows without TcpPortRandomizationWin, the feature
// that makes Chromium set SO_RANDOMIZE_PORT before each connect (docs/VERIFICATION.md, 흔들린 테스트). Chromium keeps
// only the last --disable-features switch it is given, and Playwright already sends one, so the feature joins
// Playwright's own list in one switch instead of replacing it. Only browser.js loads Playwright, by any of its packages
// in any quotes, by name or by a path through node_modules, and no other e2e file launches or connects to a browser
// itself (any of Playwright's launchers, however its method is reached, or a second browser through the BrowserType
// behind the one it was given). What this reads is the source's code, comments aside, and where a reading is in doubt
// it fails rather than lets a load through, since it reads only this repository's own e2e files: a name in a regular
// expression or a variable called browserType fails too. A file that reaches Playwright by a name it builds at run time,
// or by a package name in another case (which Windows and macOS resolve), is not seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchOptions, bodyOf } from '../e2e/browser.js';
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
 * `src` with its comments blanked, every offset in its place; with `strings`, the text of its strings and templates too
 * (a template's substitutions stay: they are code). Regular expressions stay: a stretch jsPieces reads as one may be a
 * division, and what stands there is code. The guard reads this repository's own e2e files, so where a reading is in
 * doubt it fails rather than lets a load through.
 */
function codeOf(src, strings = false) {
  const out = src.split('');
  const blank = (from, to) => { for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' '; };
  const { comments, strings: pieces } = jsPieces(src);
  for (const [from, to] of comments) blank(from, to);
  if (strings) for (const p of pieces) for (const [from, to] of p.spans) blank(from, to);
  return out.join('');
}

/** Where a TypeScript file's type-only imports and exports stand (Node strips them; they load nothing), read at a statement's start. */
const typeOnly = (src) => [...codeOf(src, true).matchAll(/(?:^|[;}])[ \t]*((?:import|export)\s+type\b\s*(?:\{[^}]*\}\s*|\*\s*as\s+[\w$]+\s+|(?!from\b)[\w$]+\s+)from\s*['"][^'"\n]*['"])/gmd)].map((m) => m.indices[1]);

/** A string's text with its escapes and percent-encoding read (`'pl\\x61ywright'`, `'pl%61ywright'`). */
const decoded = (text) => {
  const read = text.replace(/\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|([^]))/g, (all, x, braced, u, c) => (x ?? u ? String.fromCharCode(parseInt(x ?? u, 16)) : braced ? String.fromCodePoint(parseInt(braced, 16)) : c));
  try { return decodeURIComponent(read); } catch { return read; }
};

/**
 * Whether a file's source names one of Playwright's packages to load it: playwright, playwright-core or @playwright/test,
 * or a path inside one, in any quotes (an import, a require, a dynamic import). By its name: a string that starts with
 * it, escaped or percent-encoded. By a path through node_modules: the string, its escapes read or its backslashes taken
 * as they stand, read as a path with slashes, normalized as Node does, its folder in any case
 * (`'../../node_modules/./playwright/index.mjs'`, `String.raw\`..\\node_modules\\playwright\``). A relative path to a folder of the suite's
 * own (`'./playwright/notes.js'`) is neither, nor, in TypeScript (by `name`), a type-only import.
 */
const loadsPlaywright = (src, name = 'x.js') => {
  const skip = /\.[cm]?ts$/.test(name) ? typeOnly(src) : [];
  return jsPieces(codeOf(src)).strings.some((p) => {
    if (skip.some(([from, to]) => p.at >= from && p.at < to)) return false;
    const texts = [decoded(p.text), p.text.replace(/\\+/g, '/')];
    return texts.some((t) => /^(?:@playwright\/test|playwright(?:-core)?)(?:\/|$)/.test(t)
      || /(?:^|\/)node_modules\/(?:@playwright\/test|playwright(?:-core)?)(?:\/|$)/i.test(path.posix.normalize(t.replaceAll('\\', '/'))));
  });
};
/**
 * Whether a file's source gets a browser of its own: any of Playwright's launchers (chromium, firefox, webkit, _electron,
 * _android), launching (a browser, a browser server, a persistent context) or connecting (connect, connectOverCDP), or
 * reached by any computed key (`chromium[how]()`); or the BrowserType behind a browser launchBrowser returned, which
 * launches a second one without its launch options: any name or property `browserType`, `_browserType` or `_parent`, and
 * a string `'browserType'` (a key). Comments are not read, nor, but for such a key, the text of strings.
 */
const launchesBrowser = (src) => {
  const code = codeOf(src, true);
  return /\b(?:chromium|firefox|webkit|_electron|_android)\s*\??\.\s*(?:launch(?:Server|PersistentContext)?|connect(?:OverCDP)?)\s*\(/.test(code)
    || /(?<![\w$.])(?:chromium|firefox|webkit|_electron|_android)\s*(?:\?\.)?\s*\[/.test(code)
    || /(?<![\w$])(?:_?browserType|_parent)\b/.test(code)
    || jsPieces(codeOf(src)).strings.some((p) => /^_?browserType$/.test(decoded(p.text)));
};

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
    // A name escaped, or percent-encoded.
    "const pw = await import('pl\\x61ywright');", "const pw = await import('../../node_modules/pl%61ywright/index.mjs');",
    // A Windows path, with backslashes, written as a string or raw.
    String.raw`const pw = require('..\\..\\node_modules\\playwright');`, 'const pw = require(String.raw`..\\..\\node_modules\\playwright`);',
    // A default import whose name starts with "type", and an import after a string that holds "import type {".
    "import types from 'playwright';", 'const help = "write it as: import type {";\nimport { chromium } from \'playwright\';\nconst close = \'}\';',
  ];
  for (const src of load) assert.ok(loadsPlaywright(src), src);
  // In TypeScript, a type-only import is stripped and loads nothing; in JavaScript it is no such thing.
  assert.ok(!loadsPlaywright("import type { Page } from 'playwright';", 'helper.ts'));
  assert.ok(loadsPlaywright("import type from 'playwright';", 'helper.ts'), 'import type from is a default import named type');
  const launch = ['await chromium.launch()', 'await chromium .launch ({ headless: true })', 'await chromium.launchServer()', 'await chromium.launchPersistentContext(dir)',
    // Any of Playwright's browsers, and a browser reached by connecting rather than launching.
    'await firefox.launch()', 'await webkit.launchPersistentContext(dir)', "await chromium.connectOverCDP('http://localhost:9222')", 'await firefox.connect(ws)',
    // Optional and computed access, Playwright's other launchers, and a second browser from the one launchBrowser gives.
    'await chromium?.launch()', "await chromium['launch']()", 'await _electron.launch({ args })', 'const second = await browser.browserType().launch();', 'const type = browser.browserType();',
    // browserType however it is reached, and inside a template's substitution.
    'const t = browser._browserType();', 'const t = browser.browserType?.();', "const t = browser['browserType']();", 'const t = browser.browserType.call(browser);',
    'const v = `${await (await browser.browserType().launch()).version()} is what the second browser reports, said at length`;',
    // The BrowserType behind a browser, and a launch where jsPieces reads a division as a regular expression.
    'const t = browser._parent;', 'const x = {} / chromium.launch() / 1;',
    // Any name for the BrowserType, a destructured one included, and a launcher's key that is not one plain literal.
    'const { browserType } = browser;', 'const { _browserType: t } = browser;', "const browserType = 'chromium';", 'const opts = { browserType };',
    'await chromium[how]()', "await chromium['l\\x61unch']()", "await chromium['laun' + 'ch']()"];
  for (const src of launch) assert.ok(launchesBrowser(src), src);
  // What browser.js's callers write, and words about Playwright, are neither.
  for (const src of ["import { launchBrowser } from './browser.js';", 'browser = await launchBrowser();', '// Playwright already sends one', "const PLAYWRIGHT = ['--headless'];", "'playwrights'", "import { notes } from './playwright-notes.js';", 'await page.launchSomething()',
    // A URL or a path that ends in a folder named playwright, and connect words that are not Playwright's.
    "const ISSUE = 'https://github.com/microsoft/playwright/issues/1234';", "// as 'microsoft/playwright' tracks it", "path.join(tmp, 'out/playwright')", '// firefox.connect( is not used', 'el.webkit.connectedCallback()',
    // A folder of the suite's own named playwright, a name or key that is not a browser's, a version's index, a type-only import.
    "import { notes } from './playwright/notes.js';", "const dir = path.join(root, './playwright/');", 'const v = versions.chromium[0];',
    // A link's target, and the product's name said as a word.
    "a.target = '_parent';", "const BRAND = 'Playwright';"]) {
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
    assert.ok(!loadsPlaywright(src, name), `${name} loads Playwright itself`);
    assert.ok(!launchesBrowser(src), `${name} launches or connects to a browser itself`);
    if (/launchBrowser\(/.test(src)) {
      launching.push(name);
      assert.match(src, /^import \{[^}]*\blaunchBrowser\b[^}]*\} from '(\.\.\/)*\.\/browser\.js';$|^import \{[^}]*\blaunchBrowser\b[^}]*\} from '(\.\.\/)+browser\.js';$/m, `${name} calls launchBrowser without importing it`);
    }
  }
  assert.ok(launching.length >= 20, `only ${launching.length} e2e files launch a browser`);
});

test('bodyOf reads an answer\'s JSON body; a body it cannot read gives null and lets the request go, as passOn does — the page sees it fail rather than wait (T2)', async () => {
  const aborted = [];
  const route = { abort: async () => { aborted.push(true); } };
  assert.deepEqual(await bodyOf({ json: async () => ({ ok: 1 }) }, route), { ok: 1 });
  assert.deepEqual(aborted, []);
  assert.equal(await bodyOf({ json: async () => { throw new Error('Response has been disposed'); } }, route), null);
  assert.deepEqual(aborted, [true], 'let go');
  // An abort that fails too (the page is gone) is let go as well.
  assert.equal(await bodyOf({ json: async () => { throw new SyntaxError('not JSON'); } }, { abort: async () => { throw new Error('closed'); } }), null);
});
