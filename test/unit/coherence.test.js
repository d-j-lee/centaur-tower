// One story everywhere (D46): for each fixture of test/fixtures/surfaces.js, every surface that tells where a session
// stands says the same facts as the core — the state, its basis, the evidence and the edits after it, the signal it
// tells, the context in use, how far the next compaction is, the subagents and the background jobs — or leaves one out
// for a reason listed with it (OMISSIONS, NOT_RUN). The facts are read back as labels (i18n keys and their numbers), so a
// surface built with another word for a fact, another number, or the same fact twice fails the test. Ages, the intention,
// the tool and the cost are each surface's own. The facts beside the state (BESIDE: since, the account's band, the
// session's facts, the next compaction, the hooks' log, what woke a turn) are compared as words.js's words, whole, where
// each terminal says them (compareBeside) — on a first look, on a look after it (liveLookOf), and with the account's band
// of a tree of two sessions (sharedBandOf). ⑂ names the session's worktree and ⎇ its branch wherever they are drawn
// (checkoutMarks), and a stream's head does not say again where the session is when the facts line under it does
// (headRepeats). The page's rack, deck, turn pane, head and briefing, drawn, are test/e2e/coherence.test.js's.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { FIXTURES, OMISSIONS, NOT_RUN, UPTIME, BESIDE, BESIDE_SAID, surfacesOf, sessionOf, liveLookOf, sharedBandOf, factsOf, truthOf, compare, OLD_LABELS, sessionTextOf, besideSaid, besideWant, compareBeside, checkoutMarks, headRepeats, STATES, SIGNAL_CODES } from '../fixtures/surfaces.js';
import { T0, tmpDir, endWithNoText } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { procStartOf } from '../../src/store/index.js';
import { liveOf } from '../../src/core/feed.js';
import fs from 'node:fs';
import { CONTEXT_WARN, CONTEXT_CRITICAL, contextLevel } from '../../src/core/metrics.js';
import { createSessions } from '../../src/cli/cockpit/overlays/sessions.js';
import { toldSignal, liveLine, glanceLine, contextLevelOf, signalWords, hookErrorsWords, metaWords, clockAt, hhmm } from '../../web/js/words.js';
import { t, setLang } from '../../web/js/i18n.js';

const NOW = T0 + 10 * 60_000;
/** The surfaces this test runs; the deck's omissions are the e2e's to use. */
const HERE = new Set(['liveLine', 'statusline', 'glance', 'watch', 'cockpit', 'cockpitFleet', 'rack']);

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

/** The deck's module, in Node (the same shim as the rack's). */
async function deckModule() {
  await rackModule();
  return import('../../web/js/deck.js');
}

/** What a strip says, as text: its state for a screen reader, its now-line's tag and text, its evidence mark, its fuel. */
function stripText(rack, row) {
  const line = rack.stripNow(row);
  const mark = rack.evidenceMarkOf(row);
  return [rack.stripState(row), line.tag, line.text, mark ? t(`ev.${mark}`) : '', rack.fuelTitle(row.context.pct)].filter(Boolean).join(' · ');
}

/** What each surface says, read with the session's own words masked out (`mask`). */
const said = (lines, mask = []) => Object.fromEntries(Object.entries(lines).map(([s, text]) => [s, text === null ? null : factsOf(text, { basis: s !== 'liveLine', glyph: s === 'cockpitFleet', mask })]));

/** What each terminal says beside the state (besideSaid) and what words.js says of the core's data for it (besideWant). */
function besideOf(r) {
  const got = besideSaid(r.whole);
  const want = Object.fromEntries(Object.keys(got).map((s) => [s, besideWant({ row: r.row, detail: r.detail, account: r.account, now: NOW }, s)]));
  return { got, want };
}

for (const lang of ['ko', 'en']) {
  test(`every surface says the facts the core decided, or leaves one out for a listed reason (${lang})`, { timeout: 240_000 }, async () => {
    const rack = await rackModule();
    const deck = { ...rack, ...(await deckModule()) };
    const problems = [];
    const used = new Set();
    const marked = new Set();
    for (const fixture of FIXTURES) {
      const r = await surfacesOf(fixture, { now: NOW, lang });
      setLang(lang);
      r.lines.rack = stripText(rack, r.row);
      const truth = truthOf(r.row);
      // The data every surface is built from says the row's facts: the glance entry and the snapshot's row. The glance
      // file carries no compaction (the status line and glance read only it, and say none: OMISSIONS).
      assert.deepEqual(truthOf(r.entry), { ...truth, compaction: null }, `${fixture.name}: the glance entry`);
      assert.deepEqual(truthOf(r.snapshot), truth, `${fixture.name}: the snapshot's row`);
      for (const [surface, text] of Object.entries(r.lines)) {
        const skip = NOT_RUN.find((n) => n.surfaces.includes(surface) && n.when(fixture));
        assert.equal(text === null, !!skip, `${fixture.name}: ${surface} ${skip ? 'runs where it should not' : 'did not run'}`);
      }
      const { defects, omitted } = compare(truth, said(r.lines, r.mask), { fixture, row: r.row });
      for (const d of defects) problems.push(`${fixture.name}: ${d}\n      ${Object.entries(r.lines).filter(([, v]) => v !== null).map(([k, v]) => `${k.padEnd(10)} ${v}`).join('\n      ')}`);
      for (const o of omitted) used.add(o.omission);
      // Beside the state: each terminal says words.js's words for the core's data, whole, where it says them.
      const beside = besideOf(r);
      for (const d of compareBeside(beside.want, beside.got, { row: r.row }).defects) problems.push(`${fixture.name}: ${d}\n      ${JSON.stringify(beside.got)}`);
      // ⑂ names the session's worktree and ⎇ its branch, on every terminal, the cockpit's sessions window and the deck's
      // head as the page draws it from the detail (its name, its branch, its facts).
      const head = deck.deckHead(r.detail);
      const sessions = createSessions({ sessions: () => [{ ...r.entry, row: r.row, badge: 1 }], now: () => NOW, setFocus() {}, close() {} }).render({ cols: 300, rows: 6 })
        .map((row) => (Array.isArray(row) ? row.map((p) => (Array.isArray(p) ? p[1] : p)).join('') : String(row ?? ''))).join('\n');
      const deckText = [deck.nameOf(r.detail).label, head.branch ?? '', (head.facts ?? []).map((p) => p[1]).join('')].join(' ');
      const marks = checkoutMarks({ ...r.whole, sessions, deck: deckText }, r.row, r.mask);
      for (const d of marks.defects) problems.push(`${fixture.name}: ${d}`);
      for (const k of marks.read) marked.add(k);
      // A stream's head does not say again the worktree and branch the line under it says (as the deck's facts leave out
      // the worktree its name says).
      const place = headRepeats(r.whole, r.row);
      for (const d of place.defects) problems.push(`${fixture.name}: ${d}`);
      for (const k of place.read) marked.add(k);
    }
    setLang('ko');
    assert.deepEqual(problems, [], problems.join('\n'));
    // Both marks were read where they are said: a worktree's on every terminal that names one, a branch's in the sessions
    // window and the deck's head.
    assert.deepEqual(['watch ⑂', 'cockpit ⑂', 'glance ⑂', 'statusline ⑂', 'statuslineAlone ⑂', 'sessions ⑂', 'deck ⑂', 'sessions ⎇', 'deck ⎇', 'watch under', 'cockpit under']
      .filter((k) => !marked.has(k)), [], [...marked].join(', '));
    const stale = OMISSIONS.filter((o) => HERE.has(o.surface) && !used.has(o));
    assert.deepEqual(stale.map((o) => `${o.surface} ${o.fact}`), [], 'an omission no fixture makes is not one any more');
  });
}

test('the facts beside the state are made by the fixtures on every terminal that says them, so the comparison is not vacuous (wave B)', { timeout: 240_000 }, async () => {
  const made = new Set();
  for (const lang of ['ko', 'en']) {
    for (const fixture of FIXTURES) {
      const r = await surfacesOf(fixture, { now: NOW, lang });
      setLang(lang);
      const { got, want } = besideOf(r);
      for (const [surface, facts] of Object.entries(want)) {
        for (const [fact, w] of Object.entries(facts)) if (Array.isArray(w) ? w.length : w) made.add(`${surface} ${fact}`);
        // Each way a background task ends is worded on each terminal that lists the turn its notice woke.
        for (const key of Array.isArray(facts.wake) ? facts.wake : []) if (key.startsWith('task_done')) made.add(`${surface} wake ${key}`);
        // A worktree whose branch says more than its name: metaWords says the branch beside it.
        const tree = r.row.meta?.worktree;
        if (tree?.name && tree.branch && String(facts.meta ?? '').includes(`⑂${tree.name} ${tree.branch}`)) made.add(`${surface} meta branch`);
      }
      // The band's parts on every terminal that says it: a stop, a limit with when it resets, a use nobody reported.
      for (const [part, key] of [['stop', 'acct.window.five_hour'], ['limit', 'acct.resets'], ['unknown', 'acct.unknown']]) {
        const words = t(key).split(/\{\w+\}/).filter(Boolean)[0];
        if (['cockpit', 'glance', 'statusline'].every((s) => String(got[s]?.account ?? '').includes(words))) made.add(`account ${part} ${lang}`);
      }
    }
  }
  setLang('ko');
  // Every terminal's fact beside the state as BESIDE_SAID lists it, but the cockpit's hooks' line, which a frame never
  // says (the frame's own index starts with the log as it is) and the hosted cockpit's test below reads, as it reads the
  // cockpit's recap on turning to a session; and the turns a look after the first tells (cockpitLive), which the test of
  // such a look reads and asserts are made.
  const terminals = ['watch', 'cockpit', 'cockpitFlow', 'glance', 'statusline', 'statuslineAlone'];
  const want = Object.entries(BESIDE_SAID).filter(([s]) => terminals.includes(s)).flatMap(([s, facts]) => Object.keys(facts).map((f) => `${s} ${f}`))
    .filter((k) => k !== 'cockpit hookErrors');
  const parts = ['stop', 'limit', 'unknown'].flatMap((p) => [`account ${p} ko`, `account ${p} en`]);
  // Each way a background task ends, on the h window; a failed task's and a killed one's on the latest turn a stream tells
  // (the turns a later look tells are the test of such a look's).
  const ends = [...['task_done', 'task_done.failed', 'task_done.update'].map((k) => `cockpitFlow wake ${k}`),
    ...['watch', 'cockpit'].flatMap((s) => ['task_done.failed', 'task_done.update'].map((k) => `${s} wake ${k}`)),
    ...['watch', 'cockpit', 'statuslineAlone'].map((s) => `${s} meta branch`)];
  assert.deepEqual([...want, ...parts, ...ends].filter((k) => !made.has(k)), []);
  assert.deepEqual(BESIDE.filter((f) => !Object.values(BESIDE_SAID).some((facts) => f in facts)), [], 'every fact beside the state is said somewhere');
});

test('a cockpit hosting its tower says the hooks\' log that grew and, turning to a session, what happened in it since, in words.js\'s words (wave B)', { timeout: 60_000 }, async () => {
  const at = (name) => FIXTURES.find((f) => f.name === name);
  const shown = (text) => text.replace(/\u001b\][^\u0007]*\u0007/g, '').replace(/\u001b\[[0-9;?$]*[A-Za-z]/g, '').replace(/\u0007/g, '').split(/\r|\n/).filter((l) => l.trim());
  for (const lang of ['ko', 'en']) {
    const now = Date.now();
    const root = path.join(tmpDir('centaur-coherence-'), 'claude');
    const home = tmpDir('centaur-coherence-home-');
    const away = sessionOf(at('away'), now);
    writeTree(root, [away, sessionOf(at('verified'), now)]);
    const out = new EventEmitter();
    Object.assign(out, { isTTY: true, columns: 400, rows: 40, text: '', write(x, cb) { out.text += x; if (typeof cb === 'function') setImmediate(cb); return true; } });
    const inp = new EventEmitter();
    Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
    const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp, now: () => now, tickMs: 0, lang, env: {}, uptime: UPTIME });
    try {
      await cockpit.settle();
      setLang(lang);
      const hookLines = (text) => shown(text).filter((l) => l.startsWith(t('hook.grew'))).join('\n');
      /** Compares what the cockpit said with words.js's words for the tower's rows, and returns those words. */
      const check = (got) => {
        const o = cockpit.tower.index.overview();
        const core = { row: o.sessions.find((x) => x.id === away.id), hookErrorsGrew: o.sessions.some((x) => x.hookErrorsGrew === true), now };
        const want = Object.fromEntries(Object.keys(got).map((s) => [s, besideWant(core, s)]));
        assert.deepEqual(compareBeside(want, got, { row: core.row }).defects, [], `${lang}: ${JSON.stringify(got)}`);
        return want;
      };
      // Before the log grew, no line says it.
      assert.equal(check({ cockpit: { hookErrors: hookLines(out.text) } }).cockpit.hookErrors, null);
      // The hooks log an error after the tower started: the head says it, in hookErrorsWords' words.
      fs.appendFileSync(path.join(home, 'hook-errors.log'), `${new Date(now).toISOString()} hook failed\n`);
      let before = out.text.length;
      await cockpit.tower.index.scan();
      await cockpit.refresh();
      await cockpit.refresh();
      await cockpit.settle();
      assert.notEqual(check({ cockpit: { hookErrors: hookLines(out.text.slice(before)) } }).cockpit.hookErrors, null, `${lang}: the log grew`);
      // Turning to the session that worked on: under its recap, its since in sinceWords' words.
      const badgeOf = (id) => String(cockpit.view().fleet.find((e) => e.id === id)?.badge);
      if (cockpit.view().focus === away.id) { cockpit.press({ name: 'tab', text: '', at: now }); await cockpit.settle(); }
      assert.notEqual(cockpit.view().focus, away.id, `${lang}: focus on the other session first`);
      before = out.text.length;
      cockpit.press({ name: badgeOf(away.id), text: badgeOf(away.id), at: now });
      await cockpit.settle();
      const told = shown(out.text.slice(before));
      // The recap's head ("── fx34 다시 보기 ──"), then its since under it.
      const recap = told.findIndex((l) => l.startsWith('── '));
      assert.ok(recap >= 0, told.join('\n'));
      const since = told.slice(recap + 1, recap + 2).filter((l) => l.startsWith(t('since.h'))).join('\n');
      assert.notEqual(check({ cockpitRecap: { since } }).cockpitRecap.since, null, `${lang}: the session has a since to say`);
    } finally { await cockpit.stop(); setLang('ko'); }
  }
});

test('a look after the first tells the turns nobody typed since, each folded into a line or told in full, with words.js\'s glyph and words (wave B)', { timeout: 120_000 }, async () => {
  const folded = new Set();
  const looked = new Set();
  for (const lang of ['ko', 'en']) {
    for (const fixture of FIXTURES) {
      const now = Date.now();
      const r = await liveLookOf(fixture, { now, lang });
      if (!r) continue;
      looked.add(fixture.name);
      setLang(lang);
      const got = besideSaid(r.whole);
      const want = { cockpitLive: besideWant({ row: r.row, detail: r.detail, after: r.after, now }, 'cockpitLive') };
      assert.ok(want.cockpitLive.wake.length, `${fixture.name}: a turn nobody typed after the first look`);
      assert.deepEqual(compareBeside(want, got, { row: r.row }).defects, [], `${lang} ${fixture.name}:\n${r.whole.cockpitLive}`);
      for (const x of got.cockpitLive.wake) if (x.folded) folded.add(x.key);
    }
  }
  setLang('ko');
  // Lines that fold a small turn were read, not only turns told in full: a finished task's, another session's message, a
  // monitor's event (away), a failed task's (woke-failed), one a time limit killed (woke-killed) and a subagent's result
  // (woke-handback).
  assert.deepEqual(['task_done', 'peer', 'peer.handback', 'monitor', 'task_done.failed', 'task_done.update'].filter((k) => !folded.has(k)), [], [...folded].join(', '));
  assert.deepEqual(['away', 'woke-failed', 'woke-killed', 'woke-handback'].filter((n) => !looked.has(n)), []);
});

test('in a tree of two sessions each status line\'s band speaks for its own: the stop one met, the other says as its estimate, in words.js\'s words (wave B)', async () => {
  const at = (name) => FIXTURES.find((f) => f.name === name);
  for (const lang of ['ko', 'en']) {
    const { account, sessions } = await sharedBandOf([at('rate-limited'), at('context')], { now: NOW, lang });
    setLang(lang);
    const stopped = account?.stopped?.sessionId;
    assert.ok(stopped, `${lang}: the account's band holds the stop one session met`);
    const words = {};
    for (const { fixture, row, whole } of sessions) {
      const want = { statusline: besideWant({ row, account, now: NOW }, 'statusline') };
      assert.deepEqual(compareBeside(want, besideSaid(whole), { row }).defects, [], `${lang} ${fixture.name}:\n${whole.statusline}`);
      words[row.id === stopped ? 'met' : 'other'] = want.statusline.account;
    }
    // The two bands differ by whose stop it is: the one that met it says the stop's signal, the other its estimate.
    const est = t('acct.stop.est', { at: clockAt(account.stopped.resetsAt, NOW) });
    assert.ok(words.met.startsWith(t('sig.rate_limited')) && !words.met.includes(est), `${lang}: ${words.met}`);
    assert.ok(words.other.startsWith(est), `${lang}: ${words.other}`);
  }
  setLang('ko');
});

test('two config folders: a status line\'s band speaks for its own account only, and never says the other account\'s stop', async () => {
  const at = (name) => FIXTURES.find((f) => f.name === name);
  for (const lang of ['ko', 'en']) {
    const { accounts, sessions } = await sharedBandOf([at('rate-limited'), at('context')], { now: NOW, lang, folders: ['claude', 'claude-work'] });
    setLang(lang);
    assert.deepEqual(accounts.map((a) => [a.folder, !!a.stopped]), [['claude', true], ['claude-work', false]], 'the stopped account first');
    // The band alone: the fleet beside it says each session's stop by the session's name, whichever account it is of.
    const [met, other] = sessions.map((s) => besideSaid(s.whole).statusline.account);
    assert.ok(met.includes(t('sig.rate_limited')), `${lang}: ${met}`);
    assert.ok(!other.includes(t('sig.rate_limited')) && !other.includes(t('acct.stop.est', { at: clockAt(accounts[0].stopped.resetsAt, NOW) })), `${lang}: ${other}`);
    assert.ok(other.includes(t('sl.rate5h', { n: 24 })), `${lang}: its own account's limits: ${other}`);
  }
  setLang('ko');
});

test('the live view counts what the row counts: subagents running and failed, jobs running and unknown, and a loop\'s failures', async () => {
  const seen = new Set();
  for (const fixture of FIXTURES) {
    const r = await surfacesOf(fixture, { now: NOW, lang: 'ko' });
    const want = { agents: { running: r.row.agents.running, failed: r.row.agents.failed }, jobs: { running: r.row.jobs.running, unknown: r.row.jobs.unknown } };
    assert.deepEqual({ agents: r.live.agents, jobs: r.live.jobs }, want, fixture.name);
    const top = r.row.attention.find((a) => a.code === r.live.signal?.code);
    assert.equal(r.live.signal?.n, top?.n, `${fixture.name}: the signal's count`);
    for (const [k, v] of Object.entries({ agents: want.agents.running, failed: want.agents.failed, jobs: want.jobs.running, unknown: want.jobs.unknown, loop: r.live.signal?.code === 'error_loop' ? 1 : 0 })) if (v) seen.add(k);
  }
  assert.deepEqual(['agents', 'failed', 'jobs', 'unknown', 'loop'].filter((k) => !seen.has(k)), [], 'every count is made by a fixture');
  // What makes a session work in the background is what its counts count (D-L3): a subagent gone quiet but not over too.
  for (const fixture of FIXTURES) {
    const r = await surfacesOf(fixture, { now: NOW, lang: 'ko' });
    if (r.row.status.reason !== 'background') continue;
    seen.add('background');
    assert.ok(r.row.agents.running + r.row.jobs.running > 0, `${fixture.name}: working in the background with ${JSON.stringify({ agents: r.row.agents, jobs: r.row.jobs })}`);
  }
  assert.ok(seen.has('background'), 'a fixture works in the background');
  const workflow = await surfacesOf(FIXTURES.find((f) => f.name === 'workflow'), { now: NOW, lang: 'ko' });
  assert.deepEqual([workflow.row.agents.running, workflow.row.jobs.running], [1, 1], 'one subagent and one job, as glance counts them');
  setLang('ko');
  for (const surface of ['liveLine', 'watch', 'cockpit', 'glance']) assert.match(workflow.lines[surface], /에이전트 1 · 작업 1/, surface);
  // Three failures in a row at 93 %: every live line tells the loop with its count, and the figure beside it in its
  // level's colour (not the dim figure that stood alone when the count was not carried).
  const loop = await surfacesOf(FIXTURES.find((f) => f.name === 'loop-context'), { now: NOW, lang: 'ko' });
  setLang('ko');
  const both = new RegExp(`${t('sig.error_loop', { n: 3 })}.* · ${t('sig.context_high', { n: 93 })}`);
  for (const surface of ['liveLine', 'watch', 'cockpit', 'glance', 'statusline']) assert.match(loop.lines[surface], both, surface);
  const pieces = liveLine(loop.live, NOW).filter((p) => Array.isArray(p));
  assert.deepEqual(pieces.filter((p) => p[1].startsWith(t('sig.error_loop', { n: 3 }))).map((p) => p[0]), ['red'], 'the loop, as an alarm');
  assert.deepEqual(pieces.filter((p) => p[1] === t('sig.context_high', { n: 93 })).map((p) => p[0]), ['red'], 'the figure, at its level');
});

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
    const own = await surfacesOf(at('context-unregistered'), { now: NOW, lang });
    setLang(lang);
    const defectsOf = (r, surface, text) => compare(truthOf(r.row), { [surface]: factsOf(text, { mask: r.mask }) }, { fixture: r.fixture, row: r.row }).defects;
    // As they are, they agree.
    assert.deepEqual(defectsOf(agents, 'glance', agents.lines.glance), []);
    assert.deepEqual(defectsOf(stale, 'glance', stale.lines.glance), []);
    assert.deepEqual(defectsOf(inferred, 'statusline', inferred.lines.statusline), []);
    assert.deepEqual(defectsOf(context, 'glance', context.lines.glance), []);
    // The subagents counted with the watch's old words.
    const mutated = agents.lines.glance.replace(t('wd.agents', { n: 3 }), OLD_LABELS['w.agents'][lang].replace('{n}', '3'));
    assert.notEqual(mutated, agents.lines.glance);
    assert.match(defectsOf(agents, 'glance', mutated).join('\n'), /agents as w\.agents=3/);
    // The basis with the page's old word, which the interface no longer has: a line that says it says no inference.
    const oldWord = { ko: '추론', en: 'inferred' }[lang];
    const inferredWord = inferred.lines.statusline.replace(t('wd.inferred'), oldWord);
    assert.notEqual(inferredWord, inferred.lines.statusline);
    assert.match(defectsOf(inferred, 'statusline', inferredWord).join('\n'), /basis as observed where the core says wd\.inferred/);
    // The inferred basis has one word on every surface (wd.inferred); the page keeps only its explanation.
    assert.equal(t('basis.inferred'), 'basis.inferred', `${lang}: no second word for the inferred basis`);
    // A job's too: the page and the cockpit's g window say an inferred job basis with wd.inferred (the e2e test reads both).
    assert.equal(t('job.basis.inferred'), 'job.basis.inferred', `${lang}: no second word for an inferred job basis`);
    assert.notEqual(t('basis.inferred.tip'), 'basis.inferred.tip', `${lang}: the inferred basis keeps its explanation`);
    assert.notEqual(t('basis.observed'), 'basis.observed');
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
    // A status line that says Claude Code's own figure is excused for that figure only (OMISSIONS, own), not for another.
    assert.deepEqual(defectsOf(own, 'statusline', own.lines.statusline), []);
    const third = own.lines.statusline.replace(t('sig.context_high', { n: 19 }), t('sig.context_high', { n: 50 }));
    assert.notEqual(third, own.lines.statusline);
    assert.match(defectsOf(own, 'statusline', third).join('\n'), /context as sig\.context_high=50 where the core says sig\.context_high=93/);
    // Nor for a status line that says no context at all: the omission is for Claude Code's figure said, not for none (W3 fix round 2, item D-1).
    const none = own.lines.statusline.replace(` · ${t('sig.context_high', { n: 19 })}`, '');
    assert.notEqual(none, own.lines.statusline);
    assert.match(defectsOf(own, 'statusline', none).join('\n'), /statusline does not say context \(sig\.context_high=93\)/);
  }
  setLang('ko');
});

test('a terminal that words a fact beside the state otherwise, says it twice or says it where the core has none fails the comparison (wave B)', async () => {
  const at = (name) => FIXTURES.find((f) => f.name === name);
  for (const lang of ['ko', 'en']) {
    const away = await surfacesOf(at('away'), { now: NOW, lang });
    const limited = await surfacesOf(at('rate-limited'), { now: NOW, lang });
    const context = await surfacesOf(at('context'), { now: NOW, lang });
    const failed = await surfacesOf(at('woke-failed'), { now: NOW, lang });
    const killed = await surfacesOf(at('woke-killed'), { now: NOW, lang });
    const tree = await surfacesOf(at('worktree'), { now: NOW, lang });
    setLang(lang);
    /** The defects of `r`'s terminals with one of them printing `whole` instead. */
    const defectsOf = (r, surface, whole) => {
      const got = besideSaid({ ...r.whole, [surface]: whole });
      const want = Object.fromEntries(Object.keys(got).map((s) => [s, besideWant({ row: r.row, detail: r.detail, account: r.account, now: NOW }, s)]));
      return compareBeside(want, got, { row: r.row }).defects.join('\n');
    };
    const swap = (r, surface, from, to) => {
      assert.ok(r.whole[surface].includes(from), `${lang} ${surface}: «${from}» in ${r.whole[surface]}`);
      return defectsOf(r, surface, r.whole[surface].replace(from, to));
    };
    // As they are, they agree.
    for (const r of [away, limited, context]) assert.equal(defectsOf(r, 'watch', r.whole.watch), '', `${lang} ${r.fixture.name}`);
    // The since counted in watch's own words, or said twice.
    assert.match(swap(away, 'watch', t('since.auto', { n: 3 }), `${t('since.auto', { n: 3 })}!`), /watch says since as/);
    const sinceLine = away.whole.watch.split('\n').find((l) => l.startsWith(t('since.h')));
    assert.match(swap(away, 'watch', sinceLine, `${sinceLine}\n${sinceLine}`), /watch says since twice/);
    // The pull request numbered in the cockpit's own way.
    assert.match(swap(away, 'cockpit', t('sl.pr', { n: 42 }), '#42'), /cockpit says meta as/);
    // The band with another word for an unknown use, or the head's word in the middle of a line (in English, a capital).
    assert.match(swap(away, 'glance', t('acct.unknown.head'), '?'), /glance says account as/);
    if (lang === 'en') assert.match(swap(limited, 'statusline', t('acct.unknown'), t('acct.unknown.head')), /statusline says account as/);
    // A limit's reset placed another way.
    const resets = clockAt(NOW + 2 * 3_600_000, NOW);
    assert.match(swap(context, 'statusline', t('acct.resets', { at: resets }), `until ${resets}`), /statusline says account as/);
    // The worktree Claude Code reports, in the status line's own word where no glance knows the session yet; or without the
    // branch that says more than its name.
    assert.match(swap(context, 'statuslineAlone', '⑂my-feature', `${{ ko: '워크트리', en: 'worktree' }[lang]} my-feature`), /statuslineAlone says meta as .* where words\.js says «PR #1234 .* · ⑂my-feature»/);
    assert.match(swap(tree, 'statuslineAlone', '⑂ledger feat/close-books', '⑂ledger'), /statuslineAlone says meta as .* where words\.js says «PR #1234 .* · ⑂ledger feat\/close-books»/);
    // How far the next compaction is, in row C's own words; and with another number, which the label reading catches too.
    const next = t('cmp.next', { n: 128 });
    assert.match(swap(away, 'cockpit', next, next.replace('128', '128,000')), /cockpit says compaction as/);
    const rowC = away.lines.cockpit.replace(next, t('cmp.next', { n: 129 }));
    assert.match(compare(truthOf(away.row), { cockpit: factsOf(rowC, { mask: away.mask }) }, { fixture: away.fixture, row: away.row }).defects.join('\n'), /cockpit says compaction as cmp\.next=129 where the core says cmp\.next=128/);
    // The estimate's mark is the compaction's, not an inferred state: read whole, the longer label. The row's own basis is
    // observed only where this host can tie the fixture's live pid to the session (procStartOf reads Linux's /proc); on
    // Windows and macOS it is inferred, so the real line is held to the row and a line made here holds the reading itself.
    const read = factsOf(away.lines.cockpit, { mask: away.mask });
    assert.deepEqual([read.basis, read.compaction], [truthOf(away.row).basis, { key: 'cmp.next', n: 128 }]);
    const made = factsOf(`${t('state.working')} · ${t('cmp.next', { n: 128 })}`, { mask: away.mask });
    assert.deepEqual([made.basis, made.compaction], [{ key: 'observed' }, { key: 'cmp.next', n: 128 }]);
    // A turn another session's message woke, drawn with the generic glyph in the h window; or not drawn at all.
    const peer = `✉ ${t('turn.wake.peer')}`;
    assert.match(swap(away, 'cockpitFlow', peer, `⟲ ${t('turn.wake.peer')}`), /cockpitFlow leads a turn peer woke with ⟲ where words\.js draws ✉/);
    assert.match(swap(away, 'cockpitFlow', peer, '✉'), /cockpitFlow lists the turns nobody typed as \[task_done, monitor\] where the core has \[task_done, peer, monitor\]/);
    // A turn a failed task woke, or one a time limit killed, said in the words of one that finished: in the h window, or in
    // watch's stream.
    for (const surface of ['cockpitFlow', 'watch']) {
      assert.match(swap(failed, surface, t('turn.wake.task_done.failed'), t('turn.wake.task_done')), new RegExp(`${surface} lists the turns nobody typed as \\[task_done\\] where the core has \\[task_done\\.failed\\]`));
      assert.match(swap(killed, surface, t('turn.wake.task_done.update'), t('turn.wake.task_done')), new RegExp(`${surface} lists the turns nobody typed as \\[task_done\\] where the core has \\[task_done\\.update\\]`));
    }
    // A hooks' log the tower never saw grow.
    assert.match(defectsOf(away, 'cockpit', `${hookErrorsWords(true).map((p) => p[1]).join('')}\n${away.whole.cockpit}`), /cockpit says hookErrors .* where the core says nothing/);
    // The session's facts left out.
    assert.match(swap(away, 'watch', `   ${t('sl.pr', { n: 42 })}`, ''), /watch does not say meta/);
    // Other words beside the right ones, on a line of the fact's own: at its end, or at its start.
    const metaLine = away.whole.watch.split('\n').find((l) => l.startsWith(`   ${t('sl.pr', { n: 42 })}`));
    assert.match(swap(away, 'watch', metaLine, `${metaLine} · ⑂extra`), /watch says meta as «PR #42 .*· ⑂extra» where words\.js says «PR #42 /);
    const band = away.whole.cockpit.split('\n')[0];
    assert.match(swap(away, 'cockpit', band, `≈ ${band}`), /cockpit says account as «≈ .*» where words\.js says/);
    // Among a line's other facts (the status line of a session no glance knows), the fact's words once and nothing more of
    // it: its worktree said again in the status line's old word.
    assert.match(swap(context, 'statuslineAlone', '⑂my-feature', `⑂my-feature · ${{ ko: '워크트리', en: 'worktree' }[lang]} my-feature`), /statuslineAlone says meta's «my-feature» again beside its words/);
    // Or its branch said beside them, which holds the worktree's name: the branch is the value said again.
    assert.match(swap(context, 'statuslineAlone', '⑂my-feature', '⑂my-feature (worktree-my-feature)'), /statuslineAlone says meta's «worktree-my-feature» again beside its words/);
  }
  setLang('ko');
});

test('the page\'s elements that say a fact beside the state say its words and nothing else (wave B)', () => {
  setLang('ko');
  const want = { deck: { meta: 'PR #1234 리뷰 대기 · effort high', since: '+2 턴' }, head: { account: '한도 사용률 모름' } };
  const ok = { deck: { meta: 'PR #1234 리뷰 대기 · effort high', since: `${t('since.h')} +2 턴` }, head: { account: '한도 사용률 모름' } };
  assert.deepEqual(compareBeside(want, ok).defects, []);
  // A worktree the name already says, kept beside the facts the deck shows (P2 with a pull request and an effort).
  assert.match(compareBeside(want, { ...ok, deck: { ...ok.deck, meta: '⑂ledger feat/close-books · PR #1234 리뷰 대기 · effort high' } }).defects.join('\n'), /deck says meta as «⑂ledger .*» where words\.js says «PR #1234/);
  assert.match(compareBeside(want, { ...ok, deck: { ...ok.deck, meta: 'PR #1234 리뷰 대기 · effort high · ⑂ledger' } }).defects.join('\n'), /deck says meta as/);
  // The band with a word of the page's own before it.
  assert.match(compareBeside(want, { ...ok, head: { account: `≈ ${ok.head.account}` } }).defects.join('\n'), /head says account as «≈ /);
  // Since without its head reads as other words.
  assert.match(compareBeside(want, { ...ok, deck: { ...ok.deck, since: `${t('since.h')} +2 턴 · +2 턴` } }).defects.join('\n'), /deck says since twice/);
});

test('among a line\'s other facts, a fact\'s own value is said again only where it stands whole, never inside another name (wave B)', () => {
  setLang('ko');
  const frames = { statuslineAlone: { meta: { reported: true, among: true } } };
  const words = (meta) => metaWords(meta).map((p) => (Array.isArray(p) ? p[1] : p)).join('');
  const defects = (meta, line) => compareBeside({ statuslineAlone: { meta: words(meta) } }, { statuslineAlone: { meta: line } }, { row: { meta }, frames }).defects.join('\n');
  const fix = { worktree: { name: 'fix', branch: 'feat/x' } };
  const pr = { pr: { number: 12, state: 'pending' } };
  // A worktree named "fix" on a line that starts with the checkout "checkout-fix"; pull request #12 beside issue-#1234.
  assert.equal(defects(fix, `checkout-fix · 컨텍스트 11% · ${words(fix)} · 관제탑 꺼짐`), '');
  assert.equal(defects(pr, `issue-#1234 · ${words(pr)} · 관제탑 꺼짐`), '');
  // Said again whole, whatever stands around it: the name, with its mark or none, the branch, the number.
  assert.match(defects(fix, `${words(fix)} · fix`), /statuslineAlone says meta's «fix» again/);
  assert.match(defects(fix, `${words(fix)} · ⑂fix`), /statuslineAlone says meta's «fix» again/);
  assert.match(defects(fix, `(feat/x) · ${words(fix)}`), /statuslineAlone says meta's «feat\/x» again/);
  assert.match(defects(pr, `${words(pr)} · #12`), /statuslineAlone says meta's «#12» again/);
  // At the end of a sentence or of a path: a "." or "/" with no name after it ends the name.
  assert.match(defects(fix, `${words(fix)} · 워크트리 fix.`), /statuslineAlone says meta's «fix» again/);
  assert.match(defects(pr, `${words(pr)} · PR #12.`), /statuslineAlone says meta's «#12» again/);
  assert.match(defects(fix, `${words(fix)} · fix/`), /statuslineAlone says meta's «fix» again/);
  // A "." or "/" with a name after it goes on with the name: fix.js and fix/y are other names.
  assert.equal(defects(fix, `${words(fix)} · fix.js · fix/y`), '');
  // Whatever letter or digit follows, in any script, and a dot: fix/워크트리, fix/.hidden and fix.한글 are other names.
  assert.equal(defects(fix, `${words(fix)} · fix/워크트리 · fix/.hidden · fix.한글 · fix/2`), '');
  // A dot after the "." or "/" goes on only with a letter or digit after it: an ellipsis ends the name.
  for (const end of ['...', '..', '/.']) assert.match(defects(fix, `${words(fix)} · fix${end}`), /statuslineAlone says meta's «fix» again/, end);
});

test('a stream\'s head that says again the worktree or the branch its facts line says fails, with the mark or without (wave B)', async () => {
  const tree = await surfacesOf(FIXTURES.find((f) => f.name === 'worktree'), { now: NOW, lang: 'ko' });
  setLang('ko');
  const as = headRepeats(tree.whole, tree.row);
  assert.deepEqual(as.defects, [], 'as they are');
  for (const surface of ['watch', 'cockpit']) {
    assert.ok(as.read.has(`${surface} under`), `${surface}'s facts line says the worktree`);
    const head = tree.whole[surface].split('\n').find((l) => l.startsWith('━━'));
    /** The defects with the head saying `where` between the session's name and its state. */
    const saying = (where) => headRepeats({ ...tree.whole, [surface]: tree.whole[surface].replace(head, head.replace(' · ', `  ${where} · `)) }, tree.row).defects.join('\n');
    // The head before 0b565b0: the folder and the branch, plain.
    assert.match(saying('ledger · feat/close-books'), new RegExp(`${surface} says «ledger» in its head[\\s\\S]*${surface} says «feat/close-books» in its head`));
    // With the marks the facts line and the deck's head say them with.
    assert.match(saying('⑂ledger'), new RegExp(`${surface} says «ledger» in its head`));
    assert.match(saying('⎇feat/close-books'), new RegExp(`${surface} says «feat/close-books» in its head`));
    // With punctuation against it: in brackets, before a comma or a colon, a space after the mark.
    for (const where of ['(⑂ledger)', '(ledger)', 'ledger,', '⑂ledger:', '⑂ ledger']) assert.match(saying(where), new RegExp(`${surface} says «ledger» in its head`), where);
    assert.match(saying('(feat/close-books)'), new RegExp(`${surface} says «feat/close-books» in its head`));
    // Another name that holds it is not it.
    assert.deepEqual(headRepeats({ ...tree.whole, [surface]: tree.whole[surface].replace(head, head.replace(' · ', '  ledger-old · ')) }, tree.row).defects, [], 'ledger-old');
  }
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
  const failed = { state: 'your_turn', reason: 'turn_failed', since: NOW - 60_000, evidence: 'na', signal: null, context: 12, editsAfter: 0 };
  assert.match(text(liveLine(failed, NOW)), new RegExp(t('sig.turn_failed')));
  assert.match(text(glanceLine({ ...failed, label: 'x', context: { pct: 12 }, signal: { code: 'review', level: 1 } }, NOW, { width: 300 })), new RegExp(t('sig.turn_failed')));
  const checked = { state: 'your_turn', reason: 'turn_done', since: NOW - 60_000, evidence: 'na', signal: { code: 'check_failed', level: 2, text: 'npm test' }, context: 12 };
  assert.match(text(liveLine(checked, NOW)), new RegExp(t('sig.check_failed')));
});

test('every signal the core raises has its words in both languages', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const code of SIGNAL_CODES) assert.notEqual(t(`sig.${code}`), `sig.${code}`, `${lang}: sig.${code}`);
  }
  setLang('ko');
});

test('a stop by a usage limit is told by every line that tells a signal, with the time it lifts, and a strip and a deck say it as an alarm (C1)', async () => {
  const rack = await rackModule();
  const fixture = FIXTURES.find((f) => f.name === 'rate-limited');
  for (const lang of ['ko', 'en']) {
    const r = await surfacesOf(fixture, { now: NOW, lang });
    setLang(lang);
    assert.deepEqual([r.row.status.state, r.row.status.reason, r.row.attention[0]?.code], ['your_turn', 'rate_limited', 'rate_limited']);
    const until = r.row.status.until;
    assert.equal(until, NOW + 3 * 3_600_000, 'the time it lifts, as the record says it');
    const words = signalWords({ code: 'rate_limited', until }, NOW);
    assert.ok(words.startsWith(t('sig.rate_limited')) && words.includes(hhmm(until)), words);
    for (const surface of ['liveLine', 'statusline', 'glance', 'watch', 'cockpit', 'cockpitFleet']) assert.ok(r.lines[surface]?.includes(words), `${lang} ${surface}: ${r.lines[surface]}`);
    for (const [what, x] of [['strip', r.row], ['deck', r.detail]]) {
      const line = rack.stripNow(x, NOW);
      assert.deepEqual([line.tag, line.alarm], [words, true], `${lang} ${what}: ${JSON.stringify(line)}`);
    }
  }
  setLang('ko');
});

test('a turn the human cut is said as cut wherever a finished turn\'s report is named, and never as a report', async () => {
  const rack = await rackModule();
  const cut = await surfacesOf(FIXTURES.find((f) => f.name === 'interrupted'), { now: NOW });
  assert.deepEqual([cut.row.status.state, cut.row.status.reason, cut.row.unread, cut.row.attention[0]?.code], ['your_turn', 'interrupted', true, 'review'], 'it is still to be looked at');
  for (const lang of ['ko', 'en']) {
    const r = await surfacesOf(FIXTURES.find((f) => f.name === 'interrupted'), { now: NOW, lang });
    const done = await surfacesOf(FIXTURES.find((f) => f.name === 'context-done'), { now: NOW, lang });
    setLang(lang);
    assert.ok(done.lines.cockpitFleet.endsWith(t('wd.report')), `${lang}: a report is named as one — ${done.lines.cockpitFleet}`);
    assert.ok(r.lines.cockpitFleet.endsWith(t('turn.state.interrupted')), `${lang} cockpitFleet: ${r.lines.cockpitFleet}`);
    for (const [what, x] of [['strip', r.row], ['deck', r.detail]]) {
      const line = rack.stripNow(x, NOW);
      assert.deepEqual([line.tag, line.text, line.report], [t('reason.interrupted'), '원장부터 읽습니다.', undefined], `${lang} ${what}: ${JSON.stringify(line)}`);
    }
    for (const [surface, text] of Object.entries(r.lines)) assert.ok(!text.toLowerCase().includes(t('wd.report')), `${lang} ${surface}: ${text}`);
  }
  setLang('ko');
});

test('a turn that ended with no text is said so wherever a finished turn\'s report is named, and never as a report', async () => {
  const rack = await rackModule();
  const { statusRef } = await deckModule();
  for (const lang of ['ko', 'en']) {
    const r = await surfacesOf(FIXTURES.find((f) => f.name === 'no-text'), { now: NOW, lang });
    setLang(lang);
    assert.deepEqual([r.row.status.state, r.row.status.reason, r.row.unread, r.row.attention[0]?.code, r.row.attention[0]?.level], ['your_turn', 'turn_done', true, 'review', 1], 'it is still to be looked at');
    for (const [what, x] of [['strip', r.row], ['deck', r.detail], ['snapshot', r.snapshot]]) {
      const line = rack.stripNow(x, NOW);
      assert.deepEqual([line.tag, line.text, line.report], [t('w.noReport'), '', undefined], `${lang} ${what}: ${JSON.stringify(line)}`);
      if (what === 'deck') assert.equal(statusRef(x, line), null, 'no turn\'s report to refer to');
    }
    assert.ok(r.lines.cockpitFleet.endsWith(` ${t('wd.noReport')}`), `${lang} cockpitFleet, in the few words its line has room for: ${r.lines.cockpitFleet}`);
    assert.ok(r.whole.statusline.includes(` ${t('wd.noReport')} │`), `${lang} status line, both rows: ${r.whole.statusline}`);
    const name = new RegExp(`${t('wd.report')}|${t('w.report')}`);
    for (const [surface, text] of [...Object.entries(r.lines), ...Object.entries(r.whole)]) {
      assert.ok(!name.test(String(text).replaceAll(t('w.noReport'), '').replaceAll(t('wd.noReport'), '')), `${lang} ${surface}: ${text}`);
      assert.ok(!String(text).includes('원장을 정리했습니다'), `${lang} ${surface}: the turn before's report is not what this one said — ${text}`);
    }
  }
  setLang('ko');
});

test('a report nobody has read is told on every row through the turns nobody typed after it that left none; once all of it is looked at, the last turn is said to have ended with none', async () => {
  const rack = await rackModule();
  const report = '옮겼습니다. 옛 표를 지울까요?';
  // A background task done after the report, whose turn said no more than what it was about to do. (Not one of FIXTURES:
  // the feed keeps a latest turn nobody typed that said nothing to itself, so a later look lists one fewer.)
  const fixture = {
    name: 'report-then-wakes',
    make: (s, now) => {
      s.prompt('DB 옮겨 줘').end(report).tick(1000).wake('task', { taskId: 'w1', status: 'completed' }).say('결과를 봅니다.').tool('Read', { file_path: `${s.cwd}/a.js` }, { text: 'x' });
      return endWithNoText(s).live('idle', { pid: process.pid, startedAt: now - 5000, procStart: procStartOf(process.pid) });
    },
  };
  for (const lang of ['ko', 'en']) {
    const r = await surfacesOf(fixture, { now: NOW, lang });
    const read = await surfacesOf({ ...fixture, seen: true }, { now: NOW, lang });
    setLang(lang);
    assert.deepEqual([r.row.unread, r.row.attention[0]?.code, r.row.attention[0]?.text], [true, 'review', report], lang);
    for (const [what, x] of [['strip', r.row], ['deck', r.detail], ['snapshot', r.snapshot]]) {
      const line = rack.stripNow(x, NOW);
      assert.deepEqual([line.tag, line.text, line.report], [t('reason.turn_done'), report, true], `${lang} ${what}: ${JSON.stringify(line)}`);
    }
    assert.equal(r.entry.intent, report, `${lang}: what the glance file says of it`);
    assert.ok(r.lines.cockpitFleet.endsWith(` ${t('wd.report')}`), `${lang} cockpitFleet: ${r.lines.cockpitFleet}`);
    assert.ok(r.whole.statusline.includes(` ${t('wd.report')} │`), `${lang} status line, both rows: ${r.whole.statusline}`);
    for (const surface of ['liveLine', 'statusline', 'glance', 'watch', 'cockpit', 'cockpitFleet']) assert.ok(!r.lines[surface].includes('결과를 봅니다'), `${lang} ${surface}: words said to go on are no report — ${r.lines[surface]}`);
    for (const surface of ['liveLine', 'watch', 'cockpit']) assert.ok(r.lines[surface].includes(`▸ ${report}`), `${lang} ${surface}: it says the report as the rows do — ${r.lines[surface]}`);
    // Looked at, the row is the last turn's: it left no report.
    assert.deepEqual([read.row.unread, read.row.attention, read.entry.intent], [false, [], null], lang);
    for (const surface of ['liveLine', 'watch', 'cockpit']) assert.ok(!read.lines[surface].includes('▸'), `${lang} ${surface}, looked at: no words but the turn's own — ${read.lines[surface]}`);
    for (const [what, x] of [['strip', read.row], ['deck', read.detail], ['snapshot', read.snapshot]]) {
      const line = rack.stripNow(x, NOW);
      assert.deepEqual([line.tag, line.text, line.report], [t('w.noReport'), '', undefined], `${lang} ${what}, looked at: ${JSON.stringify(line)}`);
    }
  }
  setLang('ko');
});

test('the context figure takes its level\'s colour in every state, on every surface that shows it; only the attention rule makes it a signal', async () => {
  const STYLE = ['dim', 'bold', 'red'];
  const LIVE = new Set(['working', 'needs_you']);
  const seen = new Set();
  const styled = (pieces) => pieces.filter((p) => Array.isArray(p));
  for (const fixture of FIXTURES) {
    const r = await surfacesOf(fixture, { now: NOW, lang: 'ko' });
    setLang('ko');
    const pct = r.row.context.pct;
    if (!(pct > 0)) continue;
    const level = contextLevel(pct);
    const state = r.row.status.state;
    if (level) seen.add(`${state} ${level}`);
    // Whether the context is a signal (and ranks the session) is the attention rule's: a session at work or waiting.
    const raised = r.row.attention.find((a) => a.code === 'context_high');
    assert.equal(raised?.level ?? 0, LIVE.has(state) ? level : 0, `${fixture.name}: the context signal follows the attention rule (${state}, ${pct} %)`);
    // Its figure's colour is its level's, whatever the state: the live line (watch, the cockpit's row C), glance, the
    // status line, the cockpit's sessions window.
    const surfaces = {
      liveLine: liveLine(r.live, NOW),
      glance: glanceLine(r.entry, NOW, { width: Infinity }),
      statusline: r.statusPieces,
    };
    // Where the status line says Claude Code's own figure and not the tower's (OMISSIONS, own), that figure at its level.
    const own = OMISSIONS.find((o) => o.own && o.surface === 'statusline' && o.fact === 'context' && o.when(truthOf(r.row), fixture, r.row));
    if (own) seen.add('own');
    for (const [surface, pieces] of Object.entries(surfaces)) {
      const n = surface === 'statusline' && own ? fixture.intake.usedPct : pct;
      const figure = t('sig.context_high', { n });
      const hits = styled(pieces).filter((p) => String(p[1]).includes(figure));
      assert.equal(hits.length, 1, `${fixture.name}: ${surface} says the figure once — ${JSON.stringify(pieces)}`);
      assert.equal(hits[0][0], STYLE[contextLevel(n)], `${fixture.name}: ${surface} colours ${n} % (${state}) at level ${contextLevel(n)}`);
      // Told, the figure stands in the signal's place, before the now-line ("▸ …"). A session that is neither at work nor
      // waiting has no context signal by the attention rule, so its figure keeps its place after the now-line.
      const at = (test) => pieces.findIndex((p) => test(String(Array.isArray(p) ? p[1] : p)));
      const said = at((x) => x.startsWith('▸'));
      if (!LIVE.has(state) && said >= 0) assert.ok(at((x) => x.includes(figure)) > said, `${fixture.name}: ${surface} tells the context of a session ${state} — ${JSON.stringify(pieces)}`);
    }
    const rows = createSessions({ sessions: () => [{ ...r.entry, row: r.row, badge: 1 }], now: () => NOW, setFocus() {}, close() {} }).render({ cols: 200, rows: 6 });
    const small = t('ck.ss.ctx', { n: pct });
    const hits = rows.flatMap((row) => (Array.isArray(row) ? styled(row) : [])).filter((p) => String(p[1]).includes(small));
    assert.deepEqual(hits.map((p) => [p[0], p[1].trim()]), [[STYLE[level], small]], `${fixture.name}: the sessions window colours ${pct} % (${state})`);
  }
  // Every state has a fixture over the threshold, and a finished one under the critical level.
  assert.deepEqual(['working 2', 'needs_you 2', 'your_turn 2', 'your_turn 1', 'idle 2', 'own'].filter((k) => !seen.has(k)), [], [...seen].join(', '));
});

test('the page\'s context level is the core\'s at every percentage, and the rack\'s gauge keeps no copy of the thresholds', async () => {
  for (let pct = 0; pct <= 100; pct += 0.5) assert.equal(contextLevelOf(pct), contextLevel(pct), `${pct} %`);
  for (const v of [CONTEXT_WARN - 0.01, CONTEXT_WARN, CONTEXT_CRITICAL - 0.01, CONTEXT_CRITICAL, null, undefined, NaN, '93', -1, 1e9]) assert.equal(contextLevelOf(v), contextLevel(v), String(v));
  const { FUEL_SHOWN } = await rackModule();
  assert.ok(FUEL_SHOWN < CONTEXT_WARN, 'the figure shows before the gauge warns');
  const rack = fs.readFileSync(new URL('../../web/js/rack.js', import.meta.url), 'utf8');
  assert.match(rack, /import \{[^}]*\bcontextLevelOf\b[^}]*\} from '\.\/words\.js';/);
  assert.doesNotMatch(rack, /\b(?:80|92)\b/, 'the gauge\'s thresholds are the words\' level');
});

test('the deck\'s context chip says an exact window in the interface\'s words, in Korean and English', async () => {
  const { contextOf } = await deckModule();
  const { compact } = await import('../../web/js/format.js');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    assert.notEqual(t('g.context.exact'), 'g.context.exact', `${lang}: the words exist`);
    const words = { used: compact(186_000), window: compact(200_000) };
    assert.equal(contextOf({ tokens: 186_000, window: 200_000, windowInferred: false }), t('g.context.exact', words), lang);
    assert.equal(contextOf({ tokens: 186_000, window: 200_000, windowInferred: true }), t('g.context.of', words), `${lang}: an assumed window says so`);
    assert.equal(contextOf({ tokens: null, window: 1_000_000, windowInferred: false }), t('g.context.measured', { window: compact(1_000_000) }), `${lang}: Claude Code's figure alone`);
  }
  // The two languages put the count and the window differently ("186K / 200K", "186K of 200K"), so a format deck.js
  // wrote for itself cannot pass for both (R-P15-9).
  const words = { used: compact(186_000), window: compact(200_000) };
  const said = (lang, windowInferred) => { setLang(lang); return contextOf({ tokens: 186_000, window: 200_000, windowInferred }); };
  assert.equal(said('ko', false), `${words.used} / ${words.window}`);
  assert.equal(said('en', false), `${words.used} of ${words.window}`);
  assert.equal(said('en', true), `${words.used} of ${words.window} (assumed window)`);
  setLang('ko');
  const deck = fs.readFileSync(new URL('../../web/js/deck.js', import.meta.url), 'utf8');
  assert.doesNotMatch(deck, /`\$\{compact\([^`]*\/ \$\{compact\(/, 'no format of its own beside the strings');
  assert.doesNotMatch(deck, /\$\{[^}]*(used|window|compact|tokens)[^}]*\}\s*(\/|of)\s*\$\{/, 'no count-and-window template of its own beside the strings');
});
