// The command line Chromium really gets from test/e2e/browser.js. Chromium keeps only the last --disable-features
// switch, so with Windows' options it must get exactly one, holding every feature Playwright turns off and
// TcpPortRandomizationWin. Read from a browser server's process, on this machine's Chromium. And passOn: a routed
// request the tower can no longer answer is let go instead of throwing after the test ended.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { launchedArgs, launchBrowser, passOn } from './browser.js';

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

test('passOn: a routed request the server can no longer answer is let go, not thrown after the test ended', { timeout: 60_000 }, async (t) => {
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}/x`;
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  const answered = [];
  await page.route('**/x', async (route) => {
    const response = await passOn(route);
    answered.push(response ? await response.text() : null);
    if (response) await route.fulfill({ response });
  });
  await page.goto(url);
  // As at the end of a test: the tower stops first (t.after runs in the order registered) and the page asks once more.
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  const failed = await page.goto(url, { timeout: 5000 }).then(() => null, (err) => err.message);
  assert.deepEqual(answered, ['ok', null]);
  assert.match(failed ?? '', /net::ERR_FAILED|aborted/i, 'the page sees the request let go');
});
