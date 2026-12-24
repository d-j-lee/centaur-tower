// How every e2e file launches Chromium, and the only file under test/e2e that loads Playwright. On Windows it turns
// TcpPortRandomizationWin off: with it, Chromium sets SO_RANDOMIZE_PORT before each connect, and on the Windows runner
// that option made loopback connects fail with WSAENOBUFS, which we take to be the cause, or a cause, of the e2e's
// ERR_NO_BUFFER_SPACE (docs/VERIFICATION.md, 흔들린 테스트; D71). Chromium keeps only the last --disable-features switch,
// and Playwright sends its own, so the feature joins Playwright's list in one switch and Playwright's is left out.
// The tests' console checks stay as they are: this turns a suspected cause off, it does not hide the error.
// passOn(route) is how a route handler asks the tower for the answer it edits, without throwing once the tower is gone
// and asking a read once more when the tower resets the connection it went out on;
// bodyOf(res) reads that answer's body, without throwing once the page is gone;
// passEdited(route, edit) does both and answers the page with the edited body.
import { createRequire } from 'node:module';

const DISABLE = '--disable-features=';
const PORTS = 'TcpPortRandomizationWin';
const featuresOf = (arg) => arg.slice(DISABLE.length).split(',').filter(Boolean);

/**
 * The launch options on `platform`: the caller's, and on Windows one --disable-features switch that holds
 * Playwright's features (from `defaults`, the switches Playwright passes on its own), the caller's and PORTS, with
 * Playwright's switch added to ignoreDefaultArgs. Elsewhere the caller's options, untouched.
 * @param {object} [options] chromium.launch options
 * @param {{platform?:string, defaults?:string[]}} [o]
 */
export function launchOptions(options = {}, { platform = process.platform, defaults = [] } = {}) {
  if (platform !== 'win32') return { ...options };
  const theirs = defaults.filter((a) => a.startsWith(DISABLE));
  const args = options.args ?? [];
  const features = [...new Set([...theirs.flatMap(featuresOf), ...args.filter((a) => a.startsWith(DISABLE)).flatMap(featuresOf), PORTS])];
  const ignore = options.ignoreDefaultArgs === true ? true : [...(Array.isArray(options.ignoreDefaultArgs) ? options.ignoreDefaultArgs : []), ...theirs];
  return { ...options, ignoreDefaultArgs: ignore, args: [`${DISABLE}${features.join(',')}`, ...args.filter((a) => !a.startsWith(DISABLE))] };
}

let defaults = null;
/** The switches Playwright passes to Chromium on its own, read once per process from a browser server it starts. */
function playwrightDefaults(chromium) {
  defaults ??= (async () => {
    const server = await chromium.launchServer();
    try { return [...server.process().spawnargs]; } finally { await server.close(); }
  })();
  return defaults;
}

/**
 * The command line Chromium is started with for these options: for a test that checks the switches themselves.
 * @param {object} [options] @param {{platform?:string}} [o]
 */
export async function launchedArgs(options = {}, { platform = process.platform } = {}) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const opts = launchOptions(options, { platform, defaults: platform === 'win32' ? await playwrightDefaults(chromium) : [] });
  const server = await chromium.launchServer(opts);
  try { return [...server.process().spawnargs]; } finally { await server.close(); }
}

/** chromium.launch with launchOptions. `platform` is for tests that check another platform's switches. */
export async function launchBrowser(options = {}, { platform = process.platform } = {}) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  return chromium.launch(launchOptions(options, { platform, defaults: platform === 'win32' ? await playwrightDefaults(chromium) : [] }));
}

/** The methods passOn asks once more after a reset: they read and change nothing. */
const RETRIED = new Set(['GET', 'HEAD']);

/**
 * The tower's answer to a routed request, or null when route.fetch() failed and the request has been let go (aborted).
 * A test's t.after hooks run in the order they were registered, so its tower stops before its page closes; a poll the
 * page makes in between reaches a route handler whose route.fetch() is refused, and that rejection, after the test
 * ended, failed a Windows run (docs/VERIFICATION.md, 흔들린 테스트). Any failure is let go, not only that one: a tower
 * that drops a connection or answers too late mid-test also gives null, and the page sees its request fail
 * (net::ERR_FAILED), which a test that asserts its page's problems reports. A 5xx is an answer, not a failure. A
 * handler that edits the tower's answer takes it from here and returns when it is null, and reads its body with bodyOf.
 * One reset is asked again, for a GET or HEAD only (RETRIED): route.fetch() sends on a connection it keeps alive, and
 * when the tower closes that connection for idling (Node's keep-alive timeout) just as the request goes out, the tower
 * resets it (read ECONNRESET) without having read the request. Chromium asks such a request again on a new connection,
 * so a page never sees it; route.fetch() does not unless asked (maxRetries, ECONNRESET only), and the page saw
 * net::ERR_FAILED (docs/VERIFICATION.md, 흔들린 테스트). A write is not sent twice: its reset is let go like any failure.
 * The retry does not tell a kept-alive connection from a new one: a reset on a new connection, which Chromium would not
 * ask again, is asked again here too. So a test whose requests go through passOn does not see a tower that drops one
 * GET once; it still sees one that drops it twice, that breaks off in the body, or that drops a write.
 * @param {import('playwright').Route} route
 * @returns {Promise<import('playwright').APIResponse|null>}
 */
export async function passOn(route) {
  const again = RETRIED.has(route.request().method()) ? { maxRetries: 1 } : undefined;
  try { return await route.fetch(again); } catch { await route.abort().catch(() => {}); return null; }
}


/**
 * The JSON body of an answer passOn() gave, or null once it cannot be read — and then the request is let go (aborted), as
 * passOn lets one go: a test that ended closes its page while a route handler still reads an answer it fetched
 * (Playwright: "Response has been disposed"), and that rejection, after the test ended, failed the test file. Mid-test, a
 * body that is not JSON fails the page's request (net::ERR_FAILED), which a test that asserts its page's problems
 * reports, instead of leaving it waiting. A handler returns when it is null.
 * @param {import('playwright').APIResponse} res @param {import('playwright').Route} route
 * @returns {Promise<any|null>}
 */
export async function bodyOf(res, route) {
  try { return await res.json(); } catch { await route.abort().catch(() => {}); return null; }
}

/**
 * Answers a routed request with the tower's answer as `edit(path, body)` makes of its JSON body (null: as it was); an
 * answer that is not JSON goes on as it came. The body is read before anything is answered, and one that can no longer be
 * read is let go (aborted), for the reason bodyOf gives: handing such an answer on as it is throws the same way.
 * @param {import('playwright').Route} route @param {(path:string, body:any) => any|null} edit
 */
export async function passEdited(route, edit) {
  const response = await passOn(route);
  if (!response) return;
  let body;
  try { body = await response.body(); } catch { await route.abort().catch(() => {}); return; }
  let json;
  try { json = JSON.parse(body.toString('utf8')); } catch { await route.fulfill({ response, body }); return; }
  await route.fulfill({ response, json: edit(new URL(route.request().url()).pathname, json) ?? json });
}
