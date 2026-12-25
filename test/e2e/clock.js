// The page's clock in a test's hands. The buttons that decide go by the page's clock — performance.now() and a timer
// (web/js/approvals.js) — and Playwright can replace both in the page. A test of the moment they wait holds that clock
// and moves it itself: time passes there only when the test says so, and by as much as it says, so that a press "at once"
// is one on a machine that was held up for a second too.
import assert from 'node:assert/strict';

/** For a page before it is opened: it gets a clock that can be held. Until it is held it runs as any clock does. */
export const withClock = (page) => page.clock.install();
/** Stops the page's clock, a little ahead of where it was. From here on it moves only when the test moves it. */
export const holdClock = async (page) => page.clock.pauseAt(await page.evaluate(() => Date.now()) + 10_000);
/** Lets the page's clock run by itself again. */
export const runClock = (page) => page.clock.resume();
/**
 * Lets the page's time pass, `step` ms at a time, until `check` gives something there, and returns that.
 * (News from the tower reaches the screen through the page's timers: with the clock held, nothing new would be drawn.)
 */
export async function passUntil(page, what, check, arg, step = 50) {
  const end = Date.now() + 15_000;
  for (;;) {
    const got = await page.evaluate(check, arg);
    if (got !== null) return got;
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
    await page.clock.runFor(step);
    await new Promise((r) => setTimeout(r, 10));
  }
}
/** Moves the page's clock to exactly `ms` after `mark`, a time on that clock. */
export const clockTo = async (page, mark, ms) => page.clock.runFor(mark + ms - await page.evaluate(() => performance.now()));
