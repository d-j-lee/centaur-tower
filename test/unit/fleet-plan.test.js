// fleetPlan lays out the fleet row the cockpit draws two or three times a second and on every key (footer.js row B and
// fleetNamed, app.js redraws). Counted by the measurements it asks of its cell counter, never by milliseconds: inside one
// plan each badge is cut and measured once per name width, and the same fleet asked again with the same counter is not
// laid out again — while anything the line draws makes a new plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fleetPlan, fleetLine } from '../../web/js/words.js';
import { setLang, getLang } from '../../web/js/i18n.js';
import { cells } from '../../src/cli/term.js';

const NOW = 1_000_000_000;
const MIN = 60_000;
const STATES = ['working', 'your_turn', 'idle', 'working', 'needs_you', 'working'];

/** A fleet of `n` sessions in every state, with names longer than any badge keeps. */
function fleetOf(n) {
  const entries = [];
  for (let i = 0; i < n; i += 1) {
    const state = STATES[i % STATES.length];
    entries.push({ id: `s${i}`, state, badge: String(i + 1), label: `service-${i}-api-gateway-레거시`, basis: i % 7 === 3 ? 'inferred' : 'observed',
      unread: state === 'your_turn', since: NOW - (i + 1) * MIN, evidence: 'na' });
  }
  return { entries, counts: null };
}

/** A cell counter that counts its calls; a new one is a counter fleetPlan has never planned with. */
function counting() {
  const f = (text) => { f.calls += 1; return cells(text); };
  f.calls = 0;
  return f;
}

const plain = (plan) => plan && [plan.pieces, plan.drawn.map((e) => e.id), plan.name];

test('a plan costs as many measurements as the fleet has sessions, not their square', () => {
  // At 30 cells no layout of badges fits, so every try runs before the counts are drawn.
  const c12 = counting();
  const c48 = counting();
  fleetPlan(fleetOf(12), { now: NOW, width: 30, cells: c12 });
  fleetPlan(fleetOf(48), { now: NOW, width: 30, cells: c48 });
  assert.ok(c12.calls > 0);
  assert.ok(c48.calls <= 8 * c12.calls, `${c48.calls} measurements for 48 sessions against ${c12.calls} for 12`);
});

test('the same fleet asked again with the same counter is not laid out again, and draws its own entries', () => {
  const fleet = fleetOf(24);
  const c = counting();
  const a = fleetPlan(fleet, { now: NOW, width: 110, cells: c });
  const first = c.calls;
  assert.ok(first > 0);
  // The cockpit builds its fleet anew on every look: equal entries, not the same objects.
  const again = { ...fleet, entries: fleet.entries.map((e) => ({ ...e })) };
  const b = fleetPlan(again, { now: NOW + 5_000, width: 110, cells: c });
  assert.equal(c.calls - first, 0, 'laid out again');
  assert.deepEqual(plain(b), plain(a));
  for (const e of b.drawn) assert.ok(again.entries.includes(e), `drawn ${e.id} is not one of the entries it was given`);
  // A plan of nothing that fits is given again as such.
  const k = counting();
  assert.equal(fleetPlan(fleet, { now: NOW, width: 12, cells: k, keepActive: true }), null);
  const before = k.calls;
  assert.equal(fleetPlan(again, { now: NOW, width: 12, cells: k, keepActive: true }), null);
  assert.equal(k.calls - before, 0);
});

test('anything the line draws makes a new plan', () => {
  const lang = getLang();
  const fresh = (fleet, o) => plain(fleetPlan(fleet, { ...o, cells: (s) => cells(s) }));   // a counter never planned with
  const opts = { now: NOW, width: 110, cells: counting() };
  /**
   * The plan for `after` is laid out anew while the memo holds the plan for `before` with the same counter. Each change
   * is tried at a width where it changes what is drawn (a change that draws the same could be given either plan).
   * `from`, `to`: options of the plan before and after the change; `lang`: the language after it.
   */
  const check = (what, before, after, { from = {}, to = {}, lang: speak = null } = {}) => {
    const draw = (fleet, o, said) => { if (said) setLang(said); try { return fresh(fleet, o); } finally { setLang(lang); } };
    const at = (w) => [{ ...opts, ...from, width: w }, { ...opts, ...to, width: w }];
    const width = [opts.width, ...Array.from({ length: 300 }, (_, i) => i + 6)].find((w) => {
      const [a, b] = at(w);
      return JSON.stringify(draw(before, a)) !== JSON.stringify(draw(after, b, speak));
    });
    assert.ok(width !== undefined, `${what}: no width at which it is drawn differently`);
    const [a, b] = at(width);
    const want = draw(after, b, speak);
    fleetPlan(before, a);
    if (speak) setLang(speak);
    try { assert.deepEqual(plain(fleetPlan(after, b)), want, `${what} at ${width} cells`); } finally { setLang(lang); }
  };
  try {
    const base = fleetOf(9);
    const at = (fleet, i, change) => ({ ...fleet, entries: fleet.entries.map((e, j) => (j === i ? { ...e, ...change } : { ...e })) });
    check('a name', base, at(base, 0, { label: 'billing' }));
    check('a state', base, at(base, 0, { state: 'needs_you' }));
    check('a badge', base, at(base, 0, { badge: '42' }));
    check('an inferred state', base, at(base, 1, { basis: 'inferred' }));
    check('a report read', base, at(base, 1, { unread: false }));
    check('failing checks', base, at(base, 1, { unread: false, evidence: 'failing' }));
    // Failing checks draw the same either way; whether the report is unread decides what goes into "외 n" first.
    const failing = at(base, 1, { evidence: 'failing' });
    check('an unread report under failing checks', failing, at(failing, 1, { unread: false }));
    check('a warning', base, at(base, 0, { signal: { code: 'error_loop', level: 2, n: 3 } }));
    check('a wait that crosses a minute', base, base, { to: { now: NOW + MIN } });
    const narrow = { ...opts, width: 60 };
    assert.notDeepEqual(fresh(base, narrow), fresh(base, opts));
    fleetPlan(base, opts);
    assert.deepEqual(plain(fleetPlan(base, narrow)), fresh(base, narrow), 'the width');
    check('folded resting sessions', base, base, { to: { foldIdle: true } });
    check('only the sessions at work', base, base, { to: { keepActive: true } });
    // What the counts draw when no badge fits: the fleet's counts, else the entries' approvals, questions and queue.
    const counted = { ...base, counts: { needs_you: 1, working: 3 } };
    check('the counts', counted, { ...counted, counts: { needs_you: 7, working: 3 } });
    const asking = at(base, 4, { approvals: [{ kind: 'permission' }] });
    check('an approval that is a question', asking, at(asking, 4, { approvals: [{ kind: 'question' }] }));
    check('the queue', base, at(base, 4, { queued: 3 }));
    // The language, with nothing in a badge said in words: "외 3" and "+3 more".
    const plainFleet = { entries: base.entries.map((e) => ({ id: e.id, state: 'working', badge: e.badge, label: e.label })), counts: null };
    check('the language', plainFleet, plainFleet, { lang: lang === 'en' ? 'ko' : 'en' });
  } finally { setLang(lang); }
});

test('a caller that changes what it was given does not change the next plan', () => {
  const fleet = fleetOf(6);
  const c = counting();
  const a = fleetPlan(fleet, { now: NOW, width: 110, cells: c });
  const want = structuredClone(plain(a));
  a.pieces[0][1] = 'changed';
  a.pieces.push(['', 'more']);
  a.drawn.length = 0;
  assert.deepEqual(plain(fleetPlan(fleet, { now: NOW, width: 110, cells: c })), want);
  const line = fleetLine(fleet, { now: NOW, width: 110, cells: c });
  line.length = 0;
  assert.deepEqual(fleetLine(fleet, { now: NOW, width: 110, cells: c }), want[0]);
});
