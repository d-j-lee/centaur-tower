// The command line Chromium really gets from test/e2e/browser.js. Chromium keeps only the last --disable-features
// switch, so with Windows' options it must get exactly one, holding every feature Playwright turns off and
// TcpPortRandomizationWin. Read from a browser server's process, on this machine's Chromium. And passOn: a routed
// request the tower can no longer answer is let go instead of throwing after the test ended, and a read whose
// connection is reset is asked once more, a write never.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { launchedArgs, launchBrowser, passOn, passEdited } from './browser.js';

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

/** A server that resets the connection of the first request to /x, a new connection (a kept-alive one closed for idling resets a request the same way); /page is a page. */
async function resetsFirst(t) {
  const hits = { x: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === '/page') return res.end('<!doctype html><title>page</title>');
    hits.x += 1;
    if (hits.x === 1) return req.socket.destroy();
    res.end('ok');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => { server.closeAllConnections(); server.close(done); }));
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  const answered = [];
  await page.route('**/x', async (route) => {
    const response = await passOn(route);
    answered.push(response ? await response.text() : null);
    if (response) await route.fulfill({ response });
  });
  return { base: `http://127.0.0.1:${server.address().port}`, page, hits, answered };
}

test('passOn: a GET the server resets once, on a new connection, is asked once more and answered: the page does not see the reset', { timeout: 60_000 }, async (t) => {
  const { base, page, hits, answered } = await resetsFirst(t);
  const res = await page.goto(`${base}/x`, { timeout: 10_000 });
  assert.equal(await res.text(), 'ok');
  assert.deepEqual(answered, ['ok']);
  assert.equal(hits.x, 2, 'asked twice: the reset one and once more');
});

test('passOn: a POST whose connection the server resets is not asked again — the page sees it let go', { timeout: 60_000 }, async (t) => {
  const { base, page, hits, answered } = await resetsFirst(t);
  await page.goto(`${base}/page`);
  const failed = await page.evaluate(() => fetch('/x', { method: 'POST', body: 'b' }).then(() => null, (e) => String(e)));
  assert.match(failed ?? '', /Failed to fetch|TypeError/i, 'the page sees the request let go');
  assert.deepEqual(answered, [null]);
  assert.equal(hits.x, 1, 'asked once: a write is not sent twice');
});

test('passEdited: the page reads the answer as edited, one that is not JSON as it came, and an answer thrown away meanwhile is let go, not thrown after the test ended', { timeout: 60_000 }, async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/text') return res.end('not json');
    res.setHeader('content-type', 'application/json');
    res.end('{"n":1}');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => { server.closeAllConnections(); server.close(done); }));
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await (await browser.newContext()).newPage();
  const thrown = [];
  await page.route('**/api/**', async (route) => {
    // What closing the page does to an answer its handler has fetched and not read yet.
    if (route.request().url().endsWith('/gone')) {
      const fetch = route.fetch.bind(route);
      route.fetch = async (options) => { const res = await fetch(options); await res.dispose(); return res; };
    }
    await passEdited(route, (path, body) => (path === '/api/edited' ? { ...body, more: 2 } : null)).catch((err) => { thrown.push(err.message); });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const read = async (path) => (await page.goto(`${base}${path}`, { timeout: 5000 })).text();
  assert.deepEqual([JSON.parse(await read('/api/edited')), JSON.parse(await read('/api/same')), await read('/api/text')], [{ n: 1, more: 2 }, { n: 1 }, 'not json']);
  const failed = await page.goto(`${base}/api/gone`, { timeout: 5000 }).then(() => null, (err) => err.message);
  assert.deepEqual(thrown, []);
  assert.match(failed ?? '', /net::ERR_FAILED|aborted/i, 'the page sees the request let go');
});
