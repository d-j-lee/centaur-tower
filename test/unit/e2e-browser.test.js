// How the e2e suite launches Chromium (test/e2e/browser.js): on Windows without TcpPortRandomizationWin, the feature
// that makes Chromium set SO_RANDOMIZE_PORT before each connect. On the Windows runner that option alone made loopback
// connects fail with WSAENOBUFS, which Chromium reports as ERR_NO_BUFFER_SPACE (docs/VERIFICATION.md, 흔들린 테스트).
// Every e2e file launches through launchBrowser, so a new one cannot bring the flake back by launching on its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchArgs } from '../e2e/browser.js';

const E2E = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'e2e');

test('on Windows the e2e Chromium runs without TcpPortRandomizationWin; elsewhere with its defaults', () => {
  assert.deepEqual(launchArgs('win32'), ['--disable-features=TcpPortRandomizationWin']);
  for (const platform of ['linux', 'darwin']) assert.deepEqual(launchArgs(platform), [], platform);
});

test('every e2e file launches Chromium through launchBrowser, never chromium.launch itself', () => {
  const files = fs.readdirSync(E2E).filter((f) => f.endsWith('.js') && f !== 'browser.js');
  const launching = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(E2E, f), 'utf8');
    assert.doesNotMatch(src, /chromium\s*\.\s*launch\s*\(/, `${f} launches Chromium itself`);
    if (/launchBrowser\(/.test(src)) {
      launching.push(f);
      assert.match(src, /^import \{ launchBrowser \} from '\.\/browser\.js';$/m, `${f} calls launchBrowser without importing it`);
    }
  }
  assert.ok(launching.length >= 20, `only ${launching.length} e2e files launch a browser`);
});
