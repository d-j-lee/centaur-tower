// One story everywhere (D46): for each fixture of test/fixtures/surfaces.js, every surface that tells where a session
// stands says the same facts as the core — the state, its basis, the evidence and the edits after it, the signal it
// tells, the context in use, the subagents and the background jobs — or leaves one out for a reason listed with it
// (OMISSIONS, NOT_RUN). The facts are read back as labels (i18n keys and their numbers), so a surface built with another
// word for a fact, another number, or the same fact twice fails the test. Ages, the intention, the tool and the cost are
// each surface's own. The page's rack and deck, drawn, are test/e2e/coherence.test.js's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURES, OMISSIONS, NOT_RUN, surfacesOf, factsOf, truthOf, compare, sessionTextOf, STATES, SIGNAL_CODES } from '../fixtures/surfaces.js';
import { T0 } from '../helpers.js';
import { liveOf } from '../../src/core/feed.js';
import { CONTEXT_WARN, CONTEXT_CRITICAL } from '../../src/core/metrics.js';
import { toldSignal, liveLine, glanceLine } from '../../web/js/words.js';
import { t, setLang } from '../../web/js/i18n.js';

const NOW = T0 + 10 * 60_000;
/** The surfaces this test runs; the deck's omissions are the e2e's to use. */
const HERE = new Set(['liveLine', 'statusline', 'glance', 'watch', 'cockpit', 'rack']);

// ── the rack, in Node: its strip's words without rendering it ──────────────────────────────────────

async function rackModule() {
  const noop = () => {};
  globalThis.window ??= {
    preact: { h: noop, render: noop }, htm: { bind: () => noop },
    preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
  };
  globalThis.window.addEventListener ??= noop;
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
  globalThis.location ??= { hash: '' };
  globalThis.document ??= { addEventListener: noop };
  return import('../../web/js/rack.js');
}

/** What a strip says, as text: its state for a screen reader, its now-line's tag and text, its evidence mark, its fuel. */
function stripText(rack, row) {
  const line = rack.stripNow(row);
  const mark = rack.evidenceMarkOf(row);
  return [rack.stripState(row), line.tag, line.text, mark ? t(`ev.${mark}`) : '', rack.fuelTitle(row.context.pct)].filter(Boolean).join(' · ');
}

/** What each surface says, read with the session's own words masked out (`mask`). */
const said = (lines, mask = []) => Object.fromEntries(Object.entries(lines).map(([s, text]) => [s, text === null ? null : factsOf(text, { basis: s !== 'liveLine', mask })]));

for (const lang of ['ko', 'en']) {
  test(`every surface says the facts the core decided, or leaves one out for a listed reason (${lang})`, { timeout: 240_000 }, async () => {
    const rack = await rackModule();
    const problems = [];
    const used = new Set();
    for (const fixture of FIXTURES) {
      const r = await surfacesOf(fixture, { now: NOW, lang });
      setLang(lang);
      r.lines.rack = stripText(rack, r.row);
      const truth = truthOf(r.row);
      // The data every surface is built from says the row's facts: the glance entry and the snapshot's row.
      assert.deepEqual(truthOf(r.entry), truth, `${fixture.name}: the glance entry`);
      assert.deepEqual(truthOf(r.snapshot), truth, `${fixture.name}: the snapshot's row`);
      for (const [surface, text] of Object.entries(r.lines)) {
        const skip = NOT_RUN.find((n) => n.surfaces.includes(surface) && n.when(fixture));
        assert.equal(text === null, !!skip, `${fixture.name}: ${surface} ${skip ? 'runs where it should not' : 'did not run'}`);
      }
      const { defects, omitted } = compare(truth, said(r.lines, r.mask), { fixture, row: r.row });
      for (const d of defects) problems.push(`${fixture.name}: ${d}\n      ${Object.entries(r.lines).filter(([, v]) => v !== null).map(([k, v]) => `${k.padEnd(10)} ${v}`).join('\n      ')}`);
      for (const o of omitted) used.add(o.omission);
    }
    setLang('ko');
    assert.deepEqual(problems, [], problems.join('\n'));
    const stale = OMISSIONS.filter((o) => HERE.has(o.surface) && !used.has(o));
    assert.deepEqual(stale.map((o) => `${o.surface} ${o.fact}`), [], 'an omission no fixture makes is not one any more');
  });
}

// ── the comparator catches what it is for ──────────────────────────────────────────────────────────

test('a session\'s own words are not read as labels: its request, narration, file and question say labels, and no surface is taken to', async () => {
  const at = (name) => FIXTURES.find((f) => f.name === name);
  for (const lang of ['ko', 'en']) {
    for (const name of ['words', 'words-asked']) {
      const r = await surfacesOf(at(name), { now: NOW, lang });
      setLang(lang);
      const truth = truthOf(r.row);
      // The mask is the session's text: from the row alone (the page has no more) it is the same.
      assert.deepEqual(sessionTextOf(r.row).filter((x) => !r.mask.includes(x)), [], `${name}: the row's texts are masked`);
      // Read as they are, the lines say labels the core never decided: the fixture is not vacuous in either language.
      const bare = compare(truth, said(r.lines), { fixture: r.fixture, row: r.row }).defects;
      assert.ok(bare.some((d) => /where the core says|twice/.test(d)), `${lang} ${name}: unmasked, the session's words read as labels — ${bare.join('; ')}`);
      // Masked, they agree.
      assert.deepEqual(compare(truth, said(r.lines, r.mask), { fixture: r.fixture, row: r.row }).defects, [], `${lang} ${name}`);
    }
  }
  setLang('ko');
});

test('a surface built with another label, another number or a fact said twice fails the comparison', async () => {
  const at = (name) => FIXTURES.find((f) => f.name === name);
  for (const lang of ['ko', 'en']) {
    const agents = await surfacesOf(at('agents'), { now: NOW, lang });
    const stale = await surfacesOf(at('stale'), { now: NOW, lang });
    const inferred = await surfacesOf(at('inferred'), { now: NOW, lang });
    const context = await surfacesOf(at('context'), { now: NOW, lang });
    setLang(lang);
    const defectsOf = (r, surface, text) => compare(truthOf(r.row), { [surface]: factsOf(text, { mask: r.mask }) }, { row: r.row }).defects;
    // As they are, they agree.
    assert.deepEqual(defectsOf(agents, 'glance', agents.lines.glance), []);
    assert.deepEqual(defectsOf(stale, 'glance', stale.lines.glance), []);
    assert.deepEqual(defectsOf(inferred, 'statusline', inferred.lines.statusline), []);
    assert.deepEqual(defectsOf(context, 'glance', context.lines.glance), []);
    // The subagents counted with the watch's old words.
    const mutated = agents.lines.glance.replace(t('wd.agents', { n: 3 }), t('w.agents', { n: 3 }));
    assert.notEqual(mutated, agents.lines.glance);
    assert.match(defectsOf(agents, 'glance', mutated).join('\n'), /agents as w\.agents=3/);
    // The basis with the page's old word.
    const inferredWord = inferred.lines.statusline.replace(t('wd.inferred'), t('basis.inferred'));
    assert.match(defectsOf(inferred, 'statusline', inferredWord).join('\n'), /basis as basis\.inferred/);
    // Another number of edits after the check.
    const more = stale.lines.glance.replace(t('ev.editsAfter', { n: 2 }), t('ev.editsAfter', { n: 3 }));
    assert.match(defectsOf(stale, 'glance', more).join('\n'), /editsAfter as ev\.editsAfter=3 where the core says ev\.editsAfter=2/);
    // A fact left out with no reason given.
    const dropped = stale.lines.glance.replace(` · ${t('ev.editsAfter', { n: 2 })}`, '');
    assert.match(defectsOf(stale, 'glance', dropped).join('\n'), /does not say editsAfter/);
    // The context said twice.
    const twice = `${context.lines.glance} · ${t('sig.context_high', { n: 93 })}`;
    assert.match(defectsOf(context, 'glance', twice).join('\n'), /says context twice/);
    // A signal the core does not tell.
    const review = `${stale.lines.glance} · ${t('sig.review')}`;
    assert.match(defectsOf(stale, 'glance', review).join('\n'), /says signal as sig\.review/);
  }
  setLang('ko');
});

// ── one rule, shared ───────────────────────────────────────────────────────────────────────────────

test('the signal a line tells is the one the live view carries, for every code, level and state', () => {
  for (const state of STATES) {
    for (const code of SIGNAL_CODES) {
      for (const level of [0, 1, 2, 3]) {
        const view = { id: 's', story: { turns: [] }, status: { state, reason: 'busy' }, attention: [{ code, level, text: 'x' }] };
        assert.equal(toldSignal({ state, reason: 'busy', signal: { code, level } })?.code ?? null, liveOf(view).signal?.code ?? null, `${state} ${code} ${level}`);
      }
    }
  }
  // A turn that ended on an error is told by its reason, whatever the attention says.
  assert.equal(toldSignal({ state: 'your_turn', reason: 'turn_failed', signal: { code: 'review', level: 1 } }).code, 'turn_failed');
  assert.equal(toldSignal({ state: 'idle', reason: 'turn_failed', signal: null }), null);
});

test('a failed turn and a failed check with nothing changed are said by every line that tells a signal', () => {
  setLang('ko');
  const text = (pieces) => pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
  const failed = { state: 'your_turn', reason: 'turn_failed', since: NOW - 60_000, evidence: 'na', signal: null, context: 12, agents: 0, editsAfter: 0 };
  assert.match(text(liveLine(failed, NOW)), new RegExp(t('sig.turn_failed')));
  assert.match(text(glanceLine({ ...failed, label: 'x', context: { pct: 12 }, signal: { code: 'review', level: 1 } }, NOW, { width: 300 })), new RegExp(t('sig.turn_failed')));
  const checked = { state: 'your_turn', reason: 'turn_done', since: NOW - 60_000, evidence: 'na', signal: { code: 'check_failed', level: 2, text: 'npm test' }, context: 12, agents: 0 };
  assert.match(text(liveLine(checked, NOW)), new RegExp(t('sig.check_failed')));
});

test('the status line warns on the context where the core raises the signal, in its level\'s colour, and says the figure dim elsewhere', async () => {
  const STYLE = ['dim', 'yellow', 'red'];
  for (const name of ['working', 'context', 'context-cc', 'context-done']) {
    const r = await surfacesOf(FIXTURES.find((f) => f.name === name), { now: NOW, lang: 'ko' });
    setLang('ko');
    const raised = r.row.attention.find((a) => a.code === 'context_high');
    const figure = t('sig.context_high', { n: r.row.context.pct }).trim();
    const pieces = r.statusPieces.filter((p) => Array.isArray(p) && String(p[1]).includes(figure));
    assert.equal(pieces.length, 1, `${name}: the figure once — ${JSON.stringify(r.statusPieces)}`);
    assert.equal(pieces[0][0], STYLE[raised?.level ?? 0], `${name}: ${raised ? `the core raises context_high at level ${raised.level}` : 'the core raises no context signal'}`);
  }
  // A finished session over the threshold: the core raises nothing (the rule is for sessions that work or wait).
  const done = await surfacesOf(FIXTURES.find((f) => f.name === 'context-done'), { now: NOW });
  assert.equal(done.row.status.state, 'your_turn');
  assert.ok(done.row.context.pct >= 92);
});

test('the rack\'s fuel gauge warns at the core\'s context thresholds', async () => {
  const { FUEL } = await rackModule();
  assert.equal(FUEL.warn, CONTEXT_WARN);
  assert.equal(FUEL.crit, CONTEXT_CRITICAL);
  assert.ok(FUEL.shown < FUEL.warn, 'the figure shows before the gauge warns');
});
