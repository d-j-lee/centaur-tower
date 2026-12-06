// The command line Chromium really gets from test/e2e/browser.js. Chromium keeps only the last --disable-features
// switch, so with Windows' options it must get exactly one, holding every feature Playwright turns off and
// TcpPortRandomizationWin. Read from a browser server's process, on this machine's Chromium.
import test from 'node:test';
import assert from 'node:assert/strict';
import { launchedArgs } from './browser.js';

const DISABLE = '--disable-features=';
const disables = (argv) => argv.filter((a) => a.startsWith(DISABLE));

test('with Windows\' options Chromium gets one --disable-features: Playwright\'s whole list and TcpPortRandomizationWin', async () => {
  const plain = disables(await launchedArgs({}, { platform: 'linux' }));
  assert.equal(plain.length, 1, 'Playwright sends a list of its own');
  const win = disables(await launchedArgs({}, { platform: 'win32' }));
  assert.equal(win.length, 1, `one switch, not ${win.length}`);
  const features = new Set(win[0].slice(DISABLE.length).split(','));
  for (const f of plain[0].slice(DISABLE.length).split(',')) assert.ok(features.has(f), `${f} is still off`);
  assert.ok(features.has('TcpPortRandomizationWin'));
});

test('a caller\'s ignoreDefaultArgs still applies with Windows\' options', async () => {
  const argv = await launchedArgs({ ignoreDefaultArgs: ['--hide-scrollbars'] }, { platform: 'win32' });
  assert.ok(!argv.includes('--hide-scrollbars'));
  assert.equal(disables(argv).length, 1);
});
