import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';

// growth() is what every "does not slow down on long input" test stands on (D21), so its own behaviour is pinned here
// on a machine made of numbers: `run` moves a fake clock by what the input costs, times how busy the machine is.

const LARGE = 'x'.repeat(40_000);
const SMALL = 'x'.repeat(10_000);

/**
 * A fake machine: work costs `cost(n)` ms of the processor, and while the clock is inside one of the `busy` stretches
 * ([from, to) ms) the run gets only a `factor`-th of it, as when the test files that run alongside are working.
 */
function machine({ cost, busy = [], factor = 1 }) {
  let t = 0;
  const stretchAt = (x) => busy.find(([from, to]) => x >= from && x < to);
  return {
    now: () => t,
    run: (input) => {
      let work = cost(input.length);
      while (work > 1e-9) {
        const b = stretchAt(t);
        const f = b ? factor : 1;
        const end = b ? b[1] : Math.min(...busy.map(([from]) => from).filter((from) => from > t), Infinity);
        const can = (end - t) / f;
        if (can >= work) { t += work * f; work = 0; } else { work -= can; t = end; }
      }
    },
  };
}

test('growth: quadratic work reads as growth', () => {
  const m = machine({ cost: (n) => (n / 1000) ** 2 });   // 100 ms at 10k, 1600 ms at 40k
  const g = growth(LARGE, SMALL, m.run, { now: m.now });
  assert.equal(g.ok, false, g.detail);
});

test('growth: linear work passes', () => {
  const m = machine({ cost: (n) => n / 100 });           // 100 ms at 10k, 400 ms at 40k
  const g = growth(LARGE, SMALL, m.run, { now: m.now });
  assert.equal(g.ok, true, g.detail);
});

test('growth: a busy stretch that ends partway through the measurement is not read as growth', () => {
  // Linear work on a machine six times slower for its first 21 s, as when the test files that run alongside start a
  // burst of child processes and then finish: the best run of each size is one the stretch did not slow, so 4x stays 4x.
  const m = machine({ cost: (n) => n / 100, busy: [[0, 21_000]], factor: 6 });
  const g = growth(LARGE, SMALL, m.run, { now: m.now });
  assert.equal(g.ok, true, g.detail);
});

test('growth: quadratic work still reads as growth on a machine that is busy for part of the measurement', () => {
  const m = machine({ cost: (n) => (n / 1000) ** 2 / 4, busy: [[0, 3_000]], factor: 6 });
  const g = growth(LARGE, SMALL, m.run, { now: m.now });
  assert.equal(g.ok, false, g.detail);
});

test('growth: quadratic work is not hidden by a stretch when the machine is busy while the small input runs', () => {
  // 1600 ms against 100 ms at idle is 16x. Timed in blocks, the three small runs fell together into one busy stretch
  // (4x: 400 ms each) and 1600 against 400 read as 4x, linear. Taking turns, small runs before and after it are idle.
  const m = machine({ cost: (n) => (n / 1000) ** 2, busy: [[4_800, 6_000]], factor: 4 });
  const g = growth(LARGE, SMALL, m.run, { now: m.now });
  assert.equal(g.ok, false, g.detail);
});
