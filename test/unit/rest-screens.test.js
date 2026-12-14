// What the screens say of a resting session and of a directive handed to a wake (D93, D94, D89), as the W4 review found
// them saying it differently from one surface to the next (D46: the same computation, the same words):
//   · a closed session is reopened in one folder — where it is now (detail.resume.cwd = cwdNow) — by the page's link and
//     the cockpit's t alike, the row carrying that folder as the detail does;
//   · the rail and the deck's badge hold what the human still has in hand: an unconfirmed wake, never a woken one;
//   · the away recap counts one directive once, by the last step it was seen to take;
//   · the strip's ✎n says "right away, by waking it" only of an item that wakes the session, never of one left before the rest;
//   · a wake in flight is "waking" in the ledger as in the composer, the watch and the rail;
//   · "waking is off" is said only of a session waking would reach once turned on: one whose Claude Code is known to be
//     new enough;
//   · the cockpit's row B says where a directive goes before what it adds about waking;
//   · a read-only cockpit says why t opens nothing in its own words, not an older tower's.
// The page's modules bind to browser globals at import: those are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { awayDigest } from '../../src/core/fleet.js';
import { wakeState } from '../../src/core/wake.js';
import { WAKE_MIN_CLAUDE as CORE_WAKE_MIN, versionAtLeast } from '../../src/core/version.js';
import { runCockpit } from '../../src/cli/cockpit/app.js';
import { runTower } from '../../src/cli/tower.js';
import * as commands from '../../src/cli/cockpit/commands.js';
import { reopenLink } from '../../web/js/deeplink.js';

const noop = () => {};
const kept = new Map();
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.window.innerWidth ??= 1440;
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };

const { setLang, t } = await import('../../web/js/i18n.js');
const { pendingOf, pendingWhat, pendingTip } = await import('../../web/js/pending.js');
const { directiveFlag } = await import('../../web/js/rack.js');
const { ledgerOutcome } = await import('../../web/js/flow.js');
const { wakeNotes, directiveOutcome, WAKE_MIN_CLAUDE } = await import('../../web/js/ledger.js');
const { itemStanding } = await import('../../web/js/notes.js');

const { deliverOf, openRefusal } = commands;
/** The cockpit's reopening link (its t): one function for the confirm line and the launch. */
const reopenOf = (session) => commands.reopenOf(session);
const MIN = 60_000;
const NOW = T0 + 30 * MIN;
const said = (pieces) => pieces.map((p) => p[1]).join('');
const S = (state, reason, o = {}) => ({ id: 's1', hooked: true, alive: true, headless: false, entrypoint: 'cli', version: '2.1.346', directives: [], ...o, status: { state, reason, basis: 'observed', ...(o.status ?? {}) } });
const POLICY_ON = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
const POLICY_OFF = { wake: { enabled: false } };
const REST = { state: 'your_turn', reason: 'turn_done' };
const POLLING = { armedAt: NOW - MIN, until: NOW + 30 * MIN, lastPollAt: NOW - 5_000, endsOnQuestion: false };
const wakeOf = (o = {}) => wakeState({ policy: POLICY_ON, hooked: true, version: '2.1.346', status: REST, alive: true, now: NOW, ...o });

// ── B1: one folder for reopening a closed session — where it is now — on the page and in the cockpit ──────────────────
const LAUNCH = { local: true, platform: process.platform, handler: 'registered', off: false };
const START = '/work/shop';
const MOVED = '/work/shop/packages/web';

/** A session that started in /work/shop and moved into packages/web as it ran: its records' cwd moved. */
function movedSession(start = T0) {
  const f = fake({ start, cwd: START }).prompt('웹 패키지의 빌드를 고쳐줘');
  f.cwd = MOVED;
  f.say('웹 패키지로 옮겨 빌드를 봅니다.').tool('Read', { file_path: `${MOVED}/package.json` }, { text: '{}' }).end('빌드를 고쳤습니다.');
  return f;
}

test('B1: the row carries the folder a closed session is reopened in — where it is now, the detail\'s resume.cwd — and the cockpit\'s t builds the page\'s link from it', async () => {
  const f = movedSession();
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => NOW);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => NOW }), now: () => NOW, isAlive: () => false });
  await index.scan();
  const row = index.overview().sessions.find((r) => r.id === f.id);
  const detail = await index.detail(f.id);
  assert.equal(row.cwd, START, 'the row still names where the session started');
  assert.equal(detail.resume.cwd, MOVED, 'the detail resumes where it is now');
  assert.deepEqual(row.resume, detail.resume, 'one source: the row carries the resume the detail does');
  // The page's link (web/js/deck.js: the detail's resume.cwd) and the cockpit's (its row): the same link, in the moved folder.
  const page = reopenLink({ cwd: detail.resume?.cwd ?? detail.cwd ?? '', id: detail.id });
  assert.ok(page.url.includes(encodeURIComponent(MOVED).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)), page.url);
  const closed = { ...row, alive: false };
  assert.equal(openRefusal(closed, LAUNCH, { host: true, platform: process.platform }), null);
  assert.equal(reopenOf(closed).url, page.url, 'the cockpit\'s t opens the folder the page\'s link opens');
});

test('B1: t in a hosting cockpit on a closed session whose cwd moved hands the launcher the link in the folder it moved to, as the page\'s link and y r do', { timeout: 30_000 }, async () => {
  setLang('ko');
  const f = movedSession(Date.now() - 20 * MIN);
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const out = new EventEmitter();
  Object.assign(out, { isTTY: true, columns: 120, rows: 30, text: '' });
  out.write = (s, cb) => { out.text += s; if (typeof cb === 'function') setImmediate(cb); return true; };
  const inp = new EventEmitter();
  Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
  const c = { t: Date.now(), now: () => c.t, at(ms) { c.t += ms; return c.t; } };
  const opened = [];
  const cockpit = await runCockpit({ root: [root], home, port: 0, out, inp, now: c.now, tickMs: 0, lang: 'ko', env: {}, open: (url) => { opened.push(url); return true; } });
  try {
    await cockpit.settle();
    // Closed (its process seen gone) and the tower's computer able to open a link: laid over what the cockpit reads.
    const index = cockpit.tower.index;
    const own = index.overview.bind(index);
    index.overview = () => { const o = own(); return { ...o, sessions: o.sessions.map((r) => ({ ...r, alive: false })) }; };
    const ownHealth = cockpit.port.health.bind(cockpit.port);
    cockpit.port.health = async () => ({ ...(await ownHealth()), launch: LAUNCH });
    c.at(11_000);
    await cockpit.refresh();
    await cockpit.settle();
    const key = (name, at) => ({ name, text: name.length === 1 ? name : '', at });
    cockpit.press(key('t', c.at(2000)));
    assert.equal(cockpit.view().confirm?.id, 'session.open', cockpit.view().footer.join('\n'));
    c.at(2600);
    for (const d of cockpit.view().confirm.code) cockpit.press(key(d, c.at(120)));
    await cockpit.settle();
    const detail = await index.detail(f.id);
    assert.deepEqual(opened, [reopenLink({ cwd: detail.resume.cwd, id: f.id }).url]);
    assert.ok(opened[0].includes(encodeURIComponent('packages')), `the folder it moved to: ${opened[0]}`);
  } finally { await cockpit.stop(); }
});

// ── B2: the rail and the deck's badge hold what the human still has in hand ──────────────────────────────────────────
test('B2: the rail holds an unconfirmed wake — alarmed, the human\'s to wake again, queue again or withdraw — and never a woken one; a wake in flight is "waking"', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const d = S('your_turn', 'turn_done', { lastTs: NOW - MIN, wake: wakeOf({ waiter: POLLING }) });
    const items = [
      { id: 'u1', status: 'unconfirmed', when: 'now', via: 'Wake', text: '확인 못 한 깨움', queuedAt: NOW - 5 * MIN, claimedAt: NOW - 4 * MIN },
      { id: 'w1', status: 'woken', when: 'now', via: 'Wake', text: '깨워서 보낸 것', queuedAt: NOW - 4 * MIN, claimedAt: NOW - 3 * MIN },
      { id: 'c1', status: 'claimed', when: 'now', via: 'Wake', text: '깨우는 중인 것', queuedAt: NOW - 2 * MIN, claimedAt: NOW - MIN },
      { id: 'h1', status: 'claimed', when: 'now', via: 'PostToolBatch', text: '훅이 가져간 것', queuedAt: NOW - 2 * MIN },
    ];
    const got = pendingOf({ ...d, directives: items }, NOW);
    assert.deepEqual(got.map((x) => [x.key, x.kind]), [['d:u1', 'unconfirmed'], ['d:c1', 'waking'], ['d:h1', 'queued']], `${lang}: the woken one has gone to the session (A5)`);
    const [unconfirmed, waking, taken] = got;
    assert.equal(unconfirmed.alarm, true, `${lang}: an unconfirmed wake is an alarm, as the composer's item is`);
    assert.equal(pendingWhat(unconfirmed), t('dir.unconfirmed'));
    assert.equal(pendingTip(unconfirmed), t('nt.st.unconfirmed'), `${lang}: its whole sentence on hover, as the composer says it`);
    assert.equal(pendingWhat(waking), t('dir.waking'), `${lang}: waking, as the composer says it — never "queued"`);
    // '깨우는 중' as the watch and the composer say it; in English a lowercase word among the rail's lowercase ones
    // ('queued', 'held'), never the watch's sentence 'Waking the session'.
    assert.equal(pendingWhat(waking), lang === 'ko' ? t('f.dir.waking') : 'waking', lang);
    assert.equal(pendingTip(waking), t('nt.st.waking'));
    assert.notEqual(pendingWhat(waking), t('pg.pending.queued'));
    assert.equal(pendingWhat(taken), t('pg.pending.queued'), `${lang}: one another hook point took says what it said`);
    assert.ok(!waking.alarm && !taken.alarm);
    // The deck's badge counts the rail's items (deck.js: pendingOf(d, now).length): the unconfirmed one in, the woken one out.
    assert.equal(pendingOf({ ...d, directives: items }, NOW).length, 3);
    assert.equal(pendingOf({ ...d, directives: [items[1]] }, NOW).length, 0, `${lang}: a woken item alone: nothing caught`);
    assert.equal(pendingOf({ ...d, directives: [items[0]] }, NOW).length, 1, `${lang}: an unconfirmed item alone: one caught`);
  }
  setLang('ko');
});

test('B2: what the rail holds is what the composer holds open: the same statuses, the woken one with neither', () => {
  const d = S('your_turn', 'turn_done', { lastTs: NOW - MIN });
  for (const status of ['pending', 'claimed', 'held', 'draft', 'copied', 'unconfirmed', 'woken', 'delivered', 'cancelled', 'stale', 'undelivered']) {
    const x = { id: 'x', status, when: 'now', via: 'Wake', text: 'a', queuedAt: NOW - MIN };
    const rail = pendingOf({ ...d, directives: [x] }, NOW).length === 1;
    const open = ['pending', 'claimed', 'held', 'draft', 'copied', 'unconfirmed'].includes(status);
    assert.equal(rail, open, status);
  }
});

// ── B3: the away recap counts one directive once ─────────────────────────────────────────────────────────────────────
test('B3: the away recap counts one directive once, by the last step it was seen to take in the window — waking → woken → delivered is one delivered', () => {
  const since = 1_000;
  const b = (did, step, ts, o = {}) => ({ kind: 'directive', sid: 'x', did, step, via: 'Wake', ts, ...o });
  const one = awayDigest([b('d1', 'waking', 2_000), b('d1', 'woken', 3_000), b('d1', 'delivered', 4_000)], { since });
  assert.deepEqual([one.delivered, one.woken, one.unconfirmed], [1, 0, 0]);
  // Woken and not yet seen: woken once.
  const woke = awayDigest([b('d2', 'waking', 2_000), b('d2', 'woken', 3_000)], { since });
  assert.deepEqual([woke.delivered, woke.woken, woke.unconfirmed], [0, 1, 0]);
  // Unconfirmed, woken again by the human and delivered: one delivered, no unconfirmed left over.
  const again = awayDigest([b('d3', 'waking', 2_000), b('d3', 'unconfirmed', 3_000), b('d3', 'waking', 4_000), b('d3', 'delivered', 5_000)], { since });
  assert.deepEqual([again.delivered, again.woken, again.unconfirmed], [1, 0, 0]);
  // Held, then released and delivered: one delivered.
  const held = awayDigest([b('d4', 'held', 2_000, { via: null }), b('d4', 'delivered', 3_000, { via: 'PostToolBatch' })], { since });
  assert.deepEqual([held.delivered, held.held], [1, 0]);
  // Two directives are two; the same id in two sessions is two; a step before the window counts nothing.
  const two = awayDigest([b('d5', 'woken', 2_000), b('d6', 'delivered', 3_000), b('d5', 'woken', 2_500, { sid: 'y' }), b('d7', 'delivered', 500)], { since });
  assert.deepEqual([two.delivered, two.woken], [1, 2]);
  // A step seen before the window, the next in it: the one in the window counts.
  const across = awayDigest([b('d8', 'woken', 500), b('d8', 'delivered', 2_000)], { since });
  assert.deepEqual([across.delivered, across.woken], [1, 0]);
});

// ── B4: the strip's ✎n says it goes by waking only of an item that wakes the session ─────────────────────────────────
test('B4: on a session that can be woken, the strip\'s ✎n does not say its waiting items go right away by waking: one left before the rest does not wake it', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const ready = S('your_turn', 'turn_done', { directivesPending: 1, wake: wakeOf({ waiter: POLLING }) });
    const flag = directiveFlag(ready, NOW);
    assert.ok(!flag.title.includes(t('dl.s.wake', { min: 30 })), `${lang}: ${flag.title}`);
    // The words the waiting item itself says (web/js/notes.js itemStanding: an item left before the rest).
    const item = { id: 'x', status: 'pending', when: 'now', text: 'a', queuedAt: NOW - 5 * MIN, rev: 1 };
    assert.ok(itemStanding(ready, item, NOW).text.endsWith(t('dl.s.noWake')), `${lang}: ${itemStanding(ready, item, NOW).text}`);
    assert.deepEqual(flag, { cls: 'is-hold', title: `${t('flag.directive', { n: 1 })} · ${t('dl.s.noWake')}` }, `${lang}: the item's own words`);
    // Not ready: as before.
    const open = S('your_turn', 'turn_done', { directivesPending: 2, wake: wakeOf({ last: { outcome: 'expired' } }) });
    assert.equal(directiveFlag(open, NOW).title, `${t('flag.directive', { n: 2 })} · ${t('dl.s.prompt')}`);
    assert.equal(directiveFlag(S('working', 'busy', { directivesPending: 1 }), NOW).title, `${t('flag.directive', { n: 1 })} · ${t('dl.s.batch')}`);
    assert.equal(directiveFlag(S('working', 'busy', { directivesPending: 1, hooked: false }), NOW).cls, 'is-alarm');
  }
  setLang('ko');
});

// ── B5: a wake in flight is "waking" everywhere ──────────────────────────────────────────────────────────────────────
test('B5: the ledger says a directive a wake waiter holds is waking — the composer\'s, the watch\'s and the rail\'s word — and any other claim as it did', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const waking = { kind: 'directive', outcome: 'claimed', via: 'Wake' };
    assert.equal(ledgerOutcome(waking), t('dir.waking'), lang);
    assert.equal(directiveOutcome(waking), t('dir.waking'));
    // The same Korean word as the watch's line; in English an outcome word beside 'delivering' and 'woken (inferred)'.
    assert.equal(ledgerOutcome(waking), lang === 'ko' ? t('f.dir.waking') : 'waking', lang);
    assert.ok(itemStanding(S('your_turn', 'turn_done'), { status: 'claimed', via: 'Wake', when: 'now' }, NOW).text.includes(lang === 'ko' ? '깨우는 중' : 'waking'), 'the composer says the same word');
    assert.ok(t('f.dir.waking').toLowerCase().includes(lang === 'ko' ? '깨우는 중' : 'waking'));
    assert.equal(ledgerOutcome({ kind: 'directive', outcome: 'claimed' }), t('flow.out.claimed'), `${lang}: a hook point's claim: as before`);
    assert.equal(ledgerOutcome({ kind: 'queued', outcome: 'claimed', via: 'Wake' }), t('dir.waking'));
    assert.equal(ledgerOutcome({ kind: 'directive', outcome: 'woken', via: 'Wake' }), t('flow.out.woken'));
    assert.equal(ledgerOutcome({ kind: 'directive', outcome: 'delivered', via: 'Wake' }), t('flow.out.delivered'));
    assert.equal(ledgerOutcome({ kind: 'directive', outcome: null }), '');
  }
  setLang('ko');
});

// ── B6: "waking is off" only where waking would reach the session once on ───────────────────────────────────────────
test('B6: "waking is off" is said only of a session whose Claude Code is known to be new enough to wake — not of one too old, nor of one whose version is not known', () => {
  assert.equal(WAKE_MIN_CLAUDE, CORE_WAKE_MIN, 'the page asks for the Claude Code the core does');
  const off = (version) => wakeNotes(S('your_turn', 'turn_done', { version, wake: wakeState({ policy: POLICY_OFF, hooked: true, version, status: REST, alive: true, now: NOW }) }));
  for (const v of ['2.1.346', '2.1.345', '2.2.0', '3.0.0', '10.0.1']) assert.deepEqual(off(v), { kind: 'off', key: 'wake.why.off' }, v);
  for (const v of ['2.1.344', '2.1.330', '2.0.999', '1.9.400', null, undefined, '', '2.1', 'v2.1.346', '2.1.346-beta', '2.1.346 (Claude Code)', 2.1]) assert.equal(off(v), null, String(v));
  // The page's judgement is the core's: known to be at least the minimum (versionAtLeast === true), nothing else.
  for (const v of ['2.1.345', '2.1.344', '02.1.345', '2.1.0345', '2.1.3450', '999999999999999999999.0.0', 'x'.repeat(40)]) {
    assert.equal(off(v) !== null, versionAtLeast(v, CORE_WAKE_MIN) === true, v);
  }
  // The cockpit's row B says nothing about waking for a session too old or not known, as the composer does (D46).
  const row = (version) => ({ ...S('your_turn', 'turn_done', { version }), wake: wakeState({ policy: POLICY_OFF, hooked: true, version, status: REST, alive: true, now: NOW }) });
  setLang('ko');
  assert.equal(said(deliverOf('directive', 'now', null, { session: row('2.1.330'), now: NOW })), t('dl.now.open'));
  assert.equal(said(deliverOf('directive', 'now', null, { session: row(null), now: NOW })), t('dl.now.open'));
  assert.ok(said(deliverOf('directive', 'now', null, { session: row('2.1.346'), now: NOW })).includes(t('wake.why.off')));
});

// ── B7: row B says where a directive goes first, what it adds about waking after ────────────────────────────────────
test('B7: the cockpit\'s row B leads with where the directive goes (D84), as the page\'s line does; what it adds about waking follows', () => {
  setLang('ko');
  const entry = { id: 's1', badge: '1', label: 'api-docs' };
  const offRow = { ...S('your_turn', 'turn_done'), wake: wakeState({ policy: POLICY_OFF, hooked: true, version: '2.1.346', status: REST, alive: true, now: NOW }) };
  const off = deliverOf('directive', 'now', entry, { session: offRow, now: NOW });
  assert.equal(said(off), `▶1 api-docs · ${t('dl.now.open')} · ${t('wake.why.off')}`);
  assert.ok(said(off).slice(0, 80).includes(t('dl.now.open').slice(0, 30)), 'at 80 columns where it goes is still there');
  const cannot = deliverOf('directive', 'now', entry, { session: { ...S('your_turn', 'turn_done'), wake: wakeOf({ last: { outcome: 'expired' } }) }, now: NOW });
  assert.equal(said(cannot), `▶1 api-docs · ${t('dl.now.open')} · ${t('wake.no')}: ${t('wake.why.expired', { min: 60 })}`);
  assert.equal(cannot.at(-1)[0], 'yellow', 'why it cannot be woken keeps its warning colour');
  assert.equal(cannot[2][0], 'dim', 'the sentence in its own colour');
  const streak = deliverOf('directive', 'now', entry, { session: { ...S('your_turn', 'turn_done'), wake: wakeOf({ waiter: POLLING, streak: 7 }) }, now: NOW });
  assert.equal(said(streak), `▶1 api-docs · ${t('dl.now.wake', { min: 30 })} · ${t('wake.streak', { n: 7 })}`);
});

// ── B8: a read-only cockpit's t ──────────────────────────────────────────────────────────────────────────────────────
// A read-only cockpit hosts no tower and is attached to none: one that found a tower running and was given no ticket
// (Enter alone at the prompt), or one frame. With no tower running, `centaur cockpit` hosts one (app.js) — so its words
// say what holds in every read-only cockpit, never that no tower runs.
test('B8: a read-only cockpit\'s t says a read-only cockpit opens no terminal, and the way left — never "an older tower", in both languages', () => {
  const closed = { id: '11111111-aaaa-4bbb-8ccc-000000000001', cwd: '/work/app', status: REST, hooked: true, alive: false, headless: false, entrypoint: 'cli' };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const why = openRefusal(closed, undefined, { host: false, platform: process.platform, readOnly: true });
    assert.equal(why, t('launch.ck.readOnly'), lang);
    assert.notEqual(why, t('launch.ck.none'));
    assert.match(why, lang === 'ko' ? /읽기 전용 콕핏은 터미널을 열지 않습니다/ : /A read-only cockpit opens no terminal/);
    assert.doesNotMatch(why, lang === 'ko' ? /이전 판/ : /older version/);
    assert.match(why, /y r/, `${lang}: the way left: copy the resume command`);
    // Whatever the health says: a read-only cockpit's reader has none of a tower's.
    assert.equal(openRefusal(closed, LAUNCH, { host: false, platform: process.platform, readOnly: true }), t('launch.ck.readOnly'));
    // A cockpit with a tower that says nothing of launching still says that.
    assert.equal(openRefusal(closed, undefined, { host: true, platform: process.platform }), t('launch.ck.none'));
    assert.equal(openRefusal(null, undefined, { readOnly: true }), t('ck.noFocus'));
  }
  setLang('ko');
});

test('B8: t in a read-only cockpit (a tower runs, no ticket given) refuses in the read-only cockpit\'s words, and opens no confirm line', { timeout: 30_000 }, async () => {
  setLang('ko');
  const f = fake({ start: Date.now() - 20 * MIN, cwd: '/work/app' }).prompt('정리해줘').end('정리했습니다.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const home = tmpDir('centaur-home-');
  const tower = await runTower({ root: [root], home, port: 0, quiet: true, log: () => {} });
  try {
    const out = new EventEmitter();
    Object.assign(out, { isTTY: true, columns: 120, rows: 30, text: '' });
    out.write = (s, cb) => { out.text += s; if (typeof cb === 'function') setImmediate(cb); return true; };
    const inp = new EventEmitter();
    Object.assign(inp, { isTTY: true, setRawMode() {}, resume() {}, pause() {} });
    const c = { t: Date.now(), now: () => c.t, at(ms) { c.t += ms; return c.t; } };
    const opened = [];
    const started = runCockpit({ root: [root], home, out, inp, now: c.now, tickMs: 0, lang: 'ko', env: {}, open: (url) => { opened.push(url); return true; } });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    inp.emit('data', '\r');
    const cockpit = await started;
    try {
      await cockpit.settle();
      assert.equal(cockpit.mode, 'read-only');
      cockpit.press({ name: 't', text: 't', at: c.at(2000) });
      assert.equal(cockpit.view().confirm, null, 'no confirm line');
      assert.ok(cockpit.view().footer.some((r) => r.includes(t('launch.ck.readOnly').slice(0, 12))), cockpit.view().footer.join('\n'));
      assert.ok(!cockpit.view().footer.some((r) => r.includes(t('launch.ck.none').slice(0, 12))), cockpit.view().footer.join('\n'));
      assert.deepEqual(opened, []);
    } finally { await cockpit.stop(); }
  } finally { await tower.stop(); }
});
