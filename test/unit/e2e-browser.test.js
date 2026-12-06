// How the e2e suite launches Chromium (test/e2e/browser.js): on Windows without TcpPortRandomizationWin, the feature
// that makes Chromium set SO_RANDOMIZE_PORT before each connect (docs/VERIFICATION.md, 흔들린 테스트). Chromium keeps
// only the last --disable-features switch it is given, and Playwright already sends one, so the feature joins
// Playwright's own list in one switch instead of replacing it. Only browser.js loads Playwright, so no e2e file can
// launch a browser some other way.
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

/** Every .js file under test/e2e, at any depth (scripts/test.js runs them at any depth). */
function e2eFiles(dir = E2E, out = []) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) e2eFiles(p, out);
    else if (d.name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('only test/e2e/browser.js loads Playwright; every e2e file launches through launchBrowser', () => {
  const files = e2eFiles().filter((f) => path.relative(E2E, f) !== 'browser.js');
  const launching = [];
  for (const f of files) {
    const name = path.relative(E2E, f);
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /['"]playwright(-core)?['"]/, `${name} loads Playwright itself`);
    if (/launchBrowser\(/.test(src)) {
      launching.push(name);
      assert.match(src, /^import \{[^}]*\blaunchBrowser\b[^}]*\} from '(\.\.\/)*\.\/browser\.js';$|^import \{[^}]*\blaunchBrowser\b[^}]*\} from '(\.\.\/)+browser\.js';$/m, `${name} calls launchBrowser without importing it`);
    }
  }
  assert.ok(launching.length >= 20, `only ${launching.length} e2e files launch a browser`);
});
