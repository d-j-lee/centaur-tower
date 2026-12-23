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

/** A machine busy again and again: `idle` ms free, then `busy` ms at a `factor`-th of the speed, for ten minutes. */
const stretches = (idle, busy) => { const out = []; for (let t = 0; t < 600_000; t += idle + busy) out.push([t + idle, t + idle + busy]); return out; };

test('growth: linear work passes on a machine busy in stretches longer than a small run and shorter than a large one', () => {
  // 100 ms free, then 600 ms at an eighth of the speed, over and over, as when the e2e files run alongside. One small
  // run (100 ms of work) fits in a free stretch; one large run (400 ms of work) never does. Timed one run each, the best
  // small run was 100 ms and the best large run 1450 ms: 14.5x, read as growth. Timed four small runs at a time — as
  // long as one large run, for linear work — both meet the busy stretches alike.
  const m = machine({ cost: (n) => n / 100, busy: stretches(100, 600), factor: 8 });
  const g = growth(LARGE, SMALL, m.run, { now: m.now });
  assert.equal(g.ok, true, g.detail);
});

test('growth: quadratic work still reads as growth when the second look times the small input four runs at a time', () => {
  // Busy in the same stretches: the first look reads quadratic work as growth, and so does the second.
  for (const [idle, busy, factor] of [[100, 600, 8], [100, 400, 12], [20, 50, 2]]) {
    const m = machine({ cost: (n) => (n / 1000) ** 2 / 4, busy: stretches(idle, busy), factor });   // 25 ms at 10k, 400 ms at 40k
    const g = growth(LARGE, SMALL, m.run, { now: m.now });
    assert.equal(g.ok, false, `${idle}/${busy} x${factor}: ${g.detail}`);
  }
});

test('growth: the work runs once at each size, the small one first, before anything is timed — the first runs of a fresh process are not timings', () => {
  // In a fresh process the first runs of a function are not yet its compiled code: a small run timed early could take
  // three times as long as later ones, and quadratic work read as 23x against a limit of 24x. Run once at the small size
  // and then the large, the function is compiled for both before the first timing.
  const m = machine({ cost: (n) => n / 100 });
  const sizes = [];
  const marks = [];
  const g = growth(LARGE, SMALL, (input) => { sizes.push(input.length); m.run(input); }, { now: () => { marks.push(sizes.length); return m.now(); } });
  assert.equal(g.ok, true, g.detail);
  assert.deepEqual(sizes.slice(0, 2), [SMALL.length, LARGE.length]);
  assert.equal(marks[0], 2, 'the first reading of the clock comes after both');
});

let sink = 0;
test('growth: a quadratic function on this machine reads as growth', () => {
  // Real work and the real clock: each character is compared with a sixteenth of the others. Eight times the input, so
  // that quadratic work (64x) stands well clear of the limit (24x) whatever else the machine does meanwhile; at four
  // times it is 16x against 12x, and a busy machine can read 16x as 11x. The small input runs in a few milliseconds, so
  // the floor under a small run is lowered to match (noiseMs).
  const quadratic = (s) => { let x = 0; for (let i = 0; i < s.length; i += 1) for (let j = 0; j < s.length; j += 16) x += s.charCodeAt(j) ^ i; sink += x; };
  const g = growth('a'.repeat(40_000), 'a'.repeat(5_000), quadratic, { noiseMs: 8 });
  assert.equal(g.ok, false, g.detail);
});

test('growth: quadratic work is not hidden by a stretch when the machine is busy while the small input runs', () => {
  // 1600 ms against 100 ms at idle is 16x. Timed in blocks, the three small runs fell together into one busy stretch
  // (4x: 400 ms each) and 1600 against 400 read as 4x, linear. Taking turns, small runs before and after it are idle.
  const m = machine({ cost: (n) => (n / 1000) ** 2, busy: [[4_800, 6_000]], factor: 4 });
  const g = growth(LARGE, SMALL, m.run, { now: m.now });
  assert.equal(g.ok, false, g.detail);
});
