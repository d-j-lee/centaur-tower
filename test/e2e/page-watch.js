// What went wrong on a page under test, kept apart from what the tests assert on. `problems` (console errors and
// uncaught page errors) is asserted empty by the tests that collect it. `requests` (failed requests, answers of 400 or
// more, and requests slower than a second) is never asserted: it is read only when a wait times out, so that the
// failure says why the page did not draw instead of only that it did not.
const SLOW_MS = 1000;

/** The path of a request, without its query: nothing from a query string reaches a test log (nor a data: URL's body). */
const where = (url) => { try { const u = new URL(url); return u.protocol === 'data:' ? 'data:' : u.pathname; } catch { return '?'; } };

/**
 * Starts recording on `page`. Call it before the page navigates.
 * @param {{ignore?: RegExp}} [options] ignore: console errors that are expected on this page and are not problems
 *   (a refused request the test makes on purpose still shows under `requests`)
 */
export function watchPage(page, { ignore = null } = {}) {
  const seen = { problems: [], requests: [] };
  page.on('console', (m) => {
    if (m.type() !== 'error' || ignore?.test(m.text())) return;
    // Chromium names a resource that failed to load only in the message's location: keep its path, so a failure
    // like Windows' ERR_NO_BUFFER_SPACE (once, 9701fed) says which request it was.
    const at = /^Failed to load resource/.test(m.text()) && m.location()?.url ? ` (${where(m.location().url)})` : '';
    seen.problems.push(`${m.text()}${at}`);
  });
  page.on('pageerror', (e) => seen.problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => seen.requests.push(`${r.method()} ${where(r.url())} failed: ${r.failure()?.errorText ?? '?'}`));
  page.on('response', (r) => { if (r.status() >= 400) seen.requests.push(`${r.request().method()} ${where(r.url())} → ${r.status()}`); });
  page.on('requestfinished', (r) => {
    const took = r.timing().responseEnd;
    if (took > SLOW_MS) seen.requests.push(`${r.method()} ${where(r.url())} took ${Math.round(took)} ms`);
  });
  return seen;
}

/**
 * waitForSelector, except that a wait that times out says what the page showed, what went wrong on it and which
 * requests failed or were slow. The timeout is the caller's (or the context's default): this never lengthens it.
 */
export async function waitOrTell(page, selector, seen, options) {
  try {
    return await page.waitForSelector(selector, options);
  } catch (err) {
    const state = await page.evaluate(() => ({
      path: location.pathname,
      readyState: document.readyState,
      text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 300),
    })).catch((e) => ({ unreadable: e.message }));
    err.message += `\n  page: ${JSON.stringify(state)}\n  problems: ${JSON.stringify(seen.problems)}\n  requests: ${JSON.stringify(seen.requests)}`;
    throw err;
  }
}
