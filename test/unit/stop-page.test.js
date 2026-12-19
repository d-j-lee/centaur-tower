// The page's side of stopping a turn (D85) and of the states the stop wave adds (D86, D87, D90), without a browser:
// what the deck's stop place shows for each stop the tower holds, the strip's ■ and ✎n, the page's keys (X stops, x still
// unfolds), what a notification says at its end, when a hidden tab tells the tower it watches, the connection sheet's
// lines on the gate, the words of the new states, a waiting composer's line and the ledger's stop. The detail's `stop`
// and the row's `stop` are taken in the shape design-truth §4.5 gives them (the routes are the server wave's). The
// browser globals the page's modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const { stopView, STOP_SHOWN_MS, STOP_CONFIRM_MS, STOP_SETTLE_MS } = await import('../../web/js/deck.js');
const { stopStands, stopFlag, directiveFlag, stripNow } = await import('../../web/js/rack.js');
const { KEYS } = await import('../../web/js/main.js');
const { notifyBody, notifyOptions, presenceOf, HIDDEN_PRESENCE_MS } = await import('../../web/js/notify.js');
const { gateFacts, awayFacts } = await import('../../web/js/clients.js');
const { toldSignal, signalWords, signalLabel, clockAt, STATE_STYLE } = await import('../../web/js/words.js');
const { waitingKey, composeLine } = await import('../../web/js/notes.js');
const { ledgerOutcome } = await import('../../web/js/flow.js');
const { stopOutcome } = await import('../../src/core/flow.js');
const { setLang, t, tOr, langKeys } = await import('../../web/js/i18n.js');
const { ago } = await import('../../web/js/format.js');
const stop = await import('../../web/js/strings/stop.js');

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const NOW = Date.parse('2026-12-13T10:00:00Z');
/** A session as the lite detail or a row carries it: hooked, its status, and what else a case gives. */
const S = (state, reason, o = {}) => ({ id: 'd0000000-0000-4000-8000-000000000001', hooked: true, status: { state, reason, basis: 'observed', since: NOW - 60_000 }, ...o });
/**
 * The detail's stop as the tower keeps it (design-truth §4.3, the server wave's desk): a record of one request — `seenAt`
 * when the index saw the main turn over after a hook took it, with no further call to the model (review-truth 2).
 */
const rec = (status, o = {}) => ({ id: 'st-1', sessionId: 'd0000000-0000-4000-8000-000000000001', by: 'page', requestedAt: NOW - 30_000, status,
  appliedAt: null, appliedVia: null, agentHits: 0, endedAt: null, endedBy: null, seenAt: null, unreached: false, ...o });

test('the deck\'s stop place: no stop held — the button stopOf() decides (D85), and nothing for a session where nothing runs', () => {
  setLang('ko');
  assert.deepEqual(stopView(S('working', 'busy'), NOW), { mark: null, button: { can: true, key: 'stop.where.working' }, stop: null });
  assert.deepEqual(stopView(S('working', 'busy', { status: { state: 'working', reason: 'recent_activity', delegating: true } }), NOW).button, { can: true, key: 'stop.where.agent' });
  assert.deepEqual(stopView(S('needs_you', 'approval'), NOW).button, { can: true, key: 'stop.where.approval' });
  assert.deepEqual(stopView(S('needs_you', 'question'), NOW).button, { can: false, key: 'stop.where.answer' }, 'a question answered in the terminal: a button switched off, its title says why');
  assert.deepEqual(stopView(S('working', 'busy', { hooked: false }), NOW).button, { can: false, key: 'stop.nohook' });
  for (const s of [S('your_turn', 'turn_done'), S('idle', 'parked'), S('working', 'background'), S('needs_you', 'quota_enter')]) {
    assert.deepEqual(stopView(s, NOW), { mark: null, button: null, stop: null }, `${s.status.state} ${s.status.reason}: no button`);
    assert.deepEqual(stopView({ ...s, hooked: false }, NOW), { mark: null, button: null, stop: null }, `${s.status.state} ${s.status.reason}, no hook seen: nothing runs to stop, so no button either`);
  }
  assert.deepEqual(stopView(null, NOW), { mark: null, button: null, stop: null });
});

test('the deck\'s stop place: a stop that stands takes the button\'s place — requested (with cancel), taken by the hook, by a subagent\'s, not reaching', () => {
  setLang('ko');
  const working = (stopRec) => S('working', 'busy', { stop: stopRec });
  assert.deepEqual(stopView(working(rec('armed')), NOW).mark, { key: 'stop.armed', alarm: false, cancel: true });
  assert.equal(stopView(working(rec('armed')), NOW).button, null, 'no second stop while one stands');
  const applied = stopView(working(rec('applied', { appliedAt: NOW - 120_000, appliedVia: 'PostToolBatch' })), NOW);
  assert.deepEqual(applied.mark, { key: 'stop.applied', vars: { via: t('f.via.PostToolBatch'), ago: ago(NOW - 120_000, NOW) }, alarm: false, cancel: false },
    'applied is what the hook took, not yet a stopped turn (review-truth 2)');
  assert.equal(stopView(working(rec('applied', { appliedAt: NOW, appliedVia: 'NotAHookPoint' })), NOW).mark.vars.via, 'NotAHookPoint', 'a hook point the page has no words for is said as it came');
  assert.deepEqual(stopView(working(rec('armed', { agentHits: 2 })), NOW).mark, { key: 'stop.applied.agent', alarm: false, cancel: false });
  // Not reaching: armed, and applied too (review-truth 2) — the alarm, with cancel where the stop can still be taken back.
  assert.deepEqual(stopView(working(rec('armed', { unreached: true })), NOW).mark, { key: 'stop.unreached', alarm: true, cancel: true });
  assert.deepEqual(stopView(working(rec('applied', { appliedAt: NOW - 1000, appliedVia: 'PreToolUse', unreached: true })), NOW).mark, { key: 'stop.unreached', alarm: true, cancel: false });
  // The row still says it rests (the index lags): what stands is what is said, never a button beside it.
  assert.equal(stopView(S('your_turn', 'turn_done', { stop: rec('armed') }), NOW).mark.key, 'stop.armed');
});

test('the deck offers to take a stop back exactly when the desk would take it back (web/js/delivery.js stopTakesBack, Desk.cancelStop: A5, D46): armed and gone nowhere — not after a subagent\'s hook took it, nor once it denied a waiting request', async () => {
  setLang('ko');
  const { stopTakesBack } = await import('../../web/js/delivery.js');
  const working = (stopRec) => S('working', 'busy', { stop: stopRec });
  const cases = [
    [rec('armed', { settled: 0 }), true, 'stop.armed'],
    [rec('armed', { unreached: true }), true, 'stop.unreached'],
    [rec('armed', { agentHits: 1 }), false, 'stop.applied.agent'],
    [rec('armed', { settled: 1 }), false, 'stop.armed'],
    [rec('armed', { unreached: true, agentHits: 1 }), false, 'stop.unreached'],
    [rec('armed', { unreached: true, settled: 2 }), false, 'stop.unreached'],
    [rec('applied', { appliedAt: NOW - 1000, appliedVia: 'PreToolUse' }), false, 'stop.applied'],
    [rec('applied', { appliedAt: NOW - 1000, appliedVia: 'PreToolUse', unreached: true }), false, 'stop.unreached'],
  ];
  for (const [r, offered, key] of cases) {
    const what = JSON.stringify({ status: r.status, agentHits: r.agentHits, settled: r.settled ?? null, unreached: r.unreached });
    assert.equal(stopTakesBack(r), offered, `the desk: ${what}`);
    const mark = stopView(working(r), NOW).mark;
    assert.deepEqual([mark?.key, mark?.cancel], [key, offered], `the deck: ${what}`);
  }
  // A stop that is over is never taken back: it has ended, ran out or was taken back already.
  for (const status of ['ended', 'expired', 'cancelled']) assert.equal(stopTakesBack(rec(status, { endedAt: NOW - 1000 })), false, status);
  assert.equal(stopTakesBack(null), false);
  assert.equal(stopTakesBack({ status: 'armed' }), false, 'a record of a shape not known here: nothing it does not show is assumed');
});

test('nothing but the deck offers to take a stop back, and it asks the one predicate: the strip\'s ■ is a flag, the cockpit\'s X asks for a stop and its decisions window only reads (D46)', () => {
  const ROOTDIR = path.join(WEB, '..');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));
  const callers = [...walk(path.join(ROOTDIR, 'web', 'js')), ...walk(path.join(ROOTDIR, 'src', 'cli'))]
    .filter((f) => /\.unstop\(/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOTDIR, f).split(path.sep).join('/'));
  assert.deepEqual(callers, ['web/js/deck.js'], 'who calls the route that takes a stop back');
  const deck = fs.readFileSync(path.join(WEB, 'js', 'deck.js'), 'utf8');
  assert.match(deck, /import \{[^}]*\bstopTakesBack\b[^}]*\} from '\.\/delivery\.js';/, 'the deck asks the shared predicate');
  assert.doesNotMatch(deck, /cancel:\s*(true|armed)\b|\.settled\b|appliedAt\s*(===|!==)\s*null/, 'and keeps no copy of it');
});

test('the deck\'s stop place: a stop that ended is said for ten minutes — stopped only where the index saw it so, else not confirmed — then the button again', () => {
  setLang('ko');
  // The detail's stop carries the index's reading of it (outcome: src/core/flow.js stopOutcome, D46).
  const withOutcome = (r) => ({ ...r, outcome: stopOutcome(r) });
  const ended = (o, s = S('working', 'busy')) => stopView({ ...s, stop: withOutcome(rec('ended', { appliedAt: NOW - 200_000, appliedVia: 'PostToolBatch', endedAt: NOW - 60_000, ...o })) }, NOW);
  // Stopped: a hook took it, the turn ended (the Stop hook's report, an interrupt, or a rest the index saw), and the index
  // saw the turn over with no further call to the model (`seenAt`).
  assert.deepEqual(ended({ endedBy: 'rest', seenAt: NOW - 60_000 }).mark, { key: 'stop.ended', vars: { ago: ago(NOW - 60_000, NOW) }, alarm: false, cancel: false },
    'the index saw the turn rest after the hook took it: the record says it');
  assert.equal(ended({ endedBy: 'stop', seenAt: NOW - 55_000 }).mark.key, 'stop.ended', 'the Stop hook reported the end, and the index then saw the turn at rest');
  assert.equal(ended({ endedBy: 'interrupt', seenAt: NOW - 55_000 }).mark.key, 'stop.ended');
  for (const by of ['stop', 'interrupt', 'rest', 'prompt', 'timeout', 'start']) {
    assert.equal(ended({ endedBy: by }).mark.key, 'stop.ended.unconfirmed', `${by}, not seen: a hook's report or a rest alone is not a stopped turn (review-truth 2)`);
  }
  // The next prompt, the clock or a new process ending it is no turn's end: the index never marks such a stop seen
  // (test/unit/stop-routes.test.js), so it stays not confirmed.
  assert.equal(ended({ endedBy: 'stopFailure' }).mark.key, 'stop.ended.failed', 'the turn it was for ended on an error');
  // No hook took it: whatever ended it — the Stop hook's report, the index seeing the turn rest — the turn ended first (review-truth 3, C19).
  for (const by of ['stop', 'rest', 'interrupt', 'prompt', 'start']) {
    assert.equal(ended({ endedBy: by, appliedAt: null, appliedVia: null }).mark.key, 'stop.ended.first', `${by}, no hook took it: the turn ended before the stop reached it`);
  }
  assert.equal(ended({ endedBy: 'rest', appliedAt: null, appliedVia: null, seenAt: NOW - 1000 }).mark.key, 'stop.ended.first', 'a rest seen is no stop seen where no hook took one');
  assert.equal(stopView({ ...S('working', 'busy'), stop: withOutcome(rec('expired', { endedAt: NOW - 5_000 })) }, NOW).mark.key, 'stop.expired');
  // A new turn runs meanwhile: the mark of the old stop and the button for this one.
  assert.deepEqual(ended({ endedBy: 'rest', seenAt: NOW - 60_000 }).button, { can: true, key: 'stop.where.working' });
  assert.equal(ended({ endedBy: 'rest', seenAt: NOW - 60_000 }, S('your_turn', 'turn_done')).button, null);
  // Ten minutes on, or a stop taken back: nothing is said of it.
  assert.equal(ended({ endedBy: 'rest', seenAt: NOW - 60_000, endedAt: NOW - STOP_SHOWN_MS - 1 }).mark, null);
  assert.equal(stopView({ ...S('working', 'busy'), stop: withOutcome(rec('cancelled', { endedAt: NOW - 1000 })) }, NOW).mark, null);
  assert.equal(STOP_SHOWN_MS, 10 * 60_000);
  assert.equal(STOP_CONFIRM_MS, 5000, 'the confirm place stays five seconds');
  assert.equal(STOP_SETTLE_MS, 800, 'its confirm takes no press for the approval cards\' moment after it opens (D19): a double click is one press');
});

test('every stop word the deck can say is in both languages, and the stop words name what the review asked: the hook took it, not a stopped turn', () => {
  for (const key of ['stop.btn', 'stop.confirm', 'stop.armed', 'stop.applied', 'stop.applied.agent', 'stop.ended', 'stop.ended.first', 'stop.ended.unconfirmed',
    'stop.ended.failed', 'stop.expired', 'stop.expired.agent', 'stop.expired.denied', 'stop.unreached', 'stop.flag', 'stop.applied.row', 'pg.key.stop', 'key.session.stop', 'ck.do.stop', 'ck.sent.stop', 'cl.away.scope',
    'cl.away.notified', 'nf.answer.unwatched', 'nf.approval', 'flow.stopped', 'flow.stopped.plain', 'flow.stop.applied', 'flow.stop.cancelled', 'flow.ap.stopped', 'flow.kind.d.stop']) {
    assert.ok(typeof stop.ko[key] === 'string' && stop.ko[key], `${key} in Korean`);
    assert.ok(typeof stop.en[key] === 'string' && stop.en[key], `${key} in English`);
  }
  assert.deepEqual(Object.keys(stop.ko).sort(), Object.keys(stop.en).sort());
  setLang('ko');
  assert.match(t('stop.applied', { via: 'x', ago: 'y' }), /받아 감/);
  assert.doesNotMatch(t('stop.applied', { via: 'x', ago: 'y' }), /멈췄/);
  setLang('en');
  assert.match(t('stop.applied', { via: 'x', ago: 'y' }), /took/);
  // A stop a subagent's hook took that then ran out says what is known: taken, and the session's own turn never reached a
  // hook point of its own — neither withdrawn (it went to the session, A5) nor a stopped session (D46).
  for (const [lang, took, not] of [['ko', /받아 (갔|감)/, /거뒀|거둠|멈췄/], ['en', /took/, /withdrawn|stopped/i]]) {
    setLang(lang);
    for (const key of ['stop.expired.agent', 'f.stop.agentExpired']) {
      assert.match(t(key), took, `${lang} ${key}`);
      assert.match(t(key), /15/, `${lang} ${key}: the fifteen minutes`);
      assert.doesNotMatch(t(key), not, `${lang} ${key}`);
    }
  }
  // So does one that denied the waiting approval request and then ran out: it denied it, and no hook point came in
  // fifteen minutes — neither withdrawn (the denial went to the hook, A5) nor a stopped turn (D46).
  for (const [lang, denied, not] of [['ko', /거부/, /거뒀|거둠|멈췄/], ['en', /denied/, /withdrawn|stopped/i]]) {
    setLang(lang);
    for (const key of ['stop.expired.denied', 'f.stop.deniedExpired']) {
      assert.match(t(key), denied, `${lang} ${key}`);
      assert.match(t(key), /15/, `${lang} ${key}: the fifteen minutes`);
      assert.doesNotMatch(t(key), not, `${lang} ${key}`);
    }
  }
  setLang('ko');
});

test('the strip: ■ while a stop stands (the row\'s armed or applied); ✎n says when a directive written now goes, and is an alarm with no hook seen (H2, H10)', () => {
  setLang('ko');
  assert.equal(stopStands({ stop: 'armed' }), true);
  assert.equal(stopStands({ stop: 'applied' }), true);
  for (const v of [null, undefined, 'ended', 'cancelled', { status: 'armed' }]) assert.equal(stopStands({ stop: v }), false, String(v));
  // The ■ is news while the stop may reach the session, and the alarm while the index says it does not (the row's
  // stopNote, D85) — its title then the deck's words: press Esc in its terminal. As ✎n is an alarm with no hook (H10).
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    assert.deepEqual(stopFlag({ stop: 'armed', stopNote: null }), { cls: 'is-hold', title: t('stop.flag') });
    assert.deepEqual(stopFlag({ stop: 'applied' }), { cls: 'is-hold', title: t('stop.flag') });
    assert.deepEqual(stopFlag({ stop: 'armed', stopNote: 'agent' }), { cls: 'is-hold', title: t('stop.flag') });
    assert.deepEqual(stopFlag({ stop: 'armed', stopNote: 'unreached' }), { cls: 'is-alarm', title: t('stop.unreached') });
    assert.deepEqual(stopFlag({ stop: 'applied', stopNote: 'unreached' }), { cls: 'is-alarm', title: t('stop.unreached') });
    assert.equal(stopFlag({ stop: null, stopNote: 'unreached' }), null, 'no stop stands: no ■');
  }
  setLang('ko');
  const hooked = directiveFlag(S('working', 'busy', { directivesPending: 2 }), NOW);
  assert.deepEqual(hooked, { cls: 'is-hold', title: `${t('flag.directive', { n: 2 })} · ${t('dl.s.point')}` });
  const bare = directiveFlag(S('working', 'busy', { hooked: false, directivesPending: 1 }), NOW);
  assert.deepEqual(bare, { cls: 'is-alarm', title: `${t('flag.directive', { n: 1 })} · ${t('dl.s.nohook')}` });
  assert.equal(directiveFlag(S('your_turn', 'turn_done', { directivesPending: 1, alive: true }), NOW).title, `${t('flag.directive', { n: 1 })} · ${t('dl.s.prompt')}`);
});

test('the page\'s keys: no key twice; X stops this turn and x still unfolds the markdown (C21); each key has words in both languages', () => {
  const keys = KEYS.map(([k]) => k);
  assert.equal(new Set(keys).size, keys.length, `a key twice: ${keys.join(' ')}`);
  const at = (k) => KEYS.find(([key]) => key === k)?.[1];
  assert.equal(at('X'), 'stop');
  assert.equal(at('x'), 'unfold');
  assert.equal(at('z'), 'fold');
  const { ko, en } = langKeys();
  for (const [, id] of KEYS) assert.ok(ko.includes(`pg.key.${id}`) && en.includes(`pg.key.${id}`), `pg.key.${id}`);
});

test('a notification\'s tail: the approval that went to the terminal because nobody watched says so (H9), a headless session has nowhere, the rest answer in the session', () => {
  setLang('ko');
  const since = NOW - 5_000;
  const row = (o = {}) => ({ id: 'd0000000-0000-4000-8000-000000000002', label: 'shop-api', status: { state: 'needs_you', reason: 'permission', since }, headless: false, ...o });
  const perm = { code: 'permission', level: 3 };
  assert.equal(notifyBody(perm, row()), `${t('sig.permission')} · ${t('nf.answer')}`);
  assert.equal(notifyBody(perm, row({ gaveBackAt: since - 3_000 })), `${t('sig.permission')} · ${t('nf.answer.unwatched')}`, 'given back 3 s before it started waiting');
  assert.equal(notifyBody(perm, row({ gaveBackAt: since + 8_000 })), `${t('sig.permission')} · ${t('nf.answer.unwatched')}`);
  assert.equal(notifyBody(perm, row({ gaveBackAt: since - 11_000 })), `${t('sig.permission')} · ${t('nf.answer')}`, 'given back long before: not this wait');
  assert.equal(notifyBody(perm, row({ gaveBackAt: null })), `${t('sig.permission')} · ${t('nf.answer')}`);
  assert.equal(notifyBody(perm, row({ gaveBackAt: since, headless: true })), `${t('sig.permission')} · ${t('nf.answer.headless')}`, 'a headless session has no terminal: its tail wins');
  assert.equal(notifyBody({ code: 'question', level: 3 }, row({ gaveBackAt: since })), `${t('sig.question')} · ${t('nf.answer')}`, 'a question is not the approval that went back');
  // An MCP input is answered where the session runs, as a question is (design-truth §5.3).
  assert.ok(notifyBody({ code: 'elicitation', level: 3 }, row()).endsWith(` · ${t('nf.answer')}`));
  assert.equal(notifyBody({ code: 'error_loop', level: 3, n: 3 }, row()), t('sig.error_loop', { n: 3 }), 'what the tower can be looked at for has no tail');
});

test('a notification of an approval while a hidden tab with notifications counts as watching (D90): decide in the tower within the gate\'s time, else the terminal', () => {
  setLang('ko');
  const row = { id: 'd0000000-0000-4000-8000-000000000003', label: 'pay-svc', name: 'pay-svc', status: { state: 'needs_you', reason: 'approval', since: NOW } };
  const appr = { code: 'approval', level: 3 };
  const gate = { enabled: true, timeoutSec: 120, waitForNotified: true };
  assert.equal(notifyBody(appr, row, { gate }), t('nf.approval', { who: 'pay-svc', s: 120 }));
  assert.match(notifyBody(appr, row, { gate }), /120/);
  assert.equal(notifyBody(appr, row, { gate: { ...gate, waitForNotified: false } }), t('sig.approval'), 'the policy off: no hidden tab waits for it, the signal\'s words alone');
  assert.equal(notifyBody(appr, row), t('sig.approval'));
  // notifyOptions keeps notifyBody's words as they are (C22).
  assert.equal(notifyOptions(appr, row, null, 'http://127.0.0.1:7373/', { gate }).body, notifyBody(appr, row, { gate }));
  assert.equal(notifyOptions({ code: 'permission', level: 3 }, { ...row, gaveBackAt: NOW }, null, 'http://127.0.0.1:7373/').body, notifyBody({ code: 'permission', level: 3 }, { ...row, gaveBackAt: NOW }));
});

test('presence (D90): a visible tab says it watches; a hidden one says nothing — unless the policy counts a hidden tab with notifications on, every 30 s', () => {
  const gate = { waitForNotified: true };
  assert.deepEqual(presenceOf({ visible: true, gate: null, notifyOn: false, now: NOW }), {});
  assert.deepEqual(presenceOf({ visible: true, gate, notifyOn: true, now: NOW }), {}, 'a visible tab is watching, notified or not');
  assert.equal(presenceOf({ visible: false, gate: null, notifyOn: true, now: NOW }), null, 'no policy known: a hidden tab says nothing');
  assert.equal(presenceOf({ visible: false, gate: { waitForNotified: false }, notifyOn: true, now: NOW }), null);
  assert.equal(presenceOf({ visible: false, gate, notifyOn: false, now: NOW }), null, 'notifications off here: nobody would be told');
  assert.deepEqual(presenceOf({ visible: false, gate, notifyOn: true, now: NOW }), { hidden: true, notify: true });
  assert.deepEqual(presenceOf({ visible: false, gate, notifyOn: true, now: NOW, lastHidden: NOW - HIDDEN_PRESENCE_MS }), { hidden: true, notify: true });
  assert.equal(presenceOf({ visible: false, gate, notifyOn: true, now: NOW, lastHidden: NOW - HIDDEN_PRESENCE_MS + 1 }), null, 'not again within 30 s');
  assert.equal(HIDDEN_PRESENCE_MS, 30_000);
});

test('the connection sheet\'s gate lines (T6, C23): what the gate sees while it is on, and what a hidden tab with notifications does while that policy is on — awayFacts as it was', () => {
  const keys = (h) => gateFacts(h).map((f) => (f.s === undefined ? f.key : `${f.key} ${f.s}`));
  const GATE = { enabled: true, timeoutSec: 120, whenUnwatched: 'ask', waitForNotified: false };
  assert.deepEqual(keys({ gate: GATE }), ['cl.away.scope']);
  assert.deepEqual(keys({ gate: { ...GATE, waitForNotified: true } }), ['cl.away.notified 120', 'cl.away.scope']);
  assert.deepEqual(keys({ gate: { ...GATE, waitForNotified: true, timeoutSec: 90 } }), ['cl.away.notified 90', 'cl.away.scope']);
  assert.deepEqual(keys({ gate: { ...GATE, enabled: false, waitForNotified: true } }), [], 'the gate off: it sees nothing and waits for nobody');
  assert.deepEqual(keys({ roots: [] }), [], 'a snapshot\'s health');
  assert.deepEqual(keys(null), []);
  assert.deepEqual(awayFacts({ gate: { ...GATE, waitForNotified: true }, directives: { chain: 1, onStop: true } }).map((f) => f.key), ['cl.away.ask', 'cl.away.chain']);
  setLang('ko');
  assert.match(t('cl.away.notified', { s: 120 }), /120초/);
  assert.match(t('cl.away.scope'), /Bash/);
  setLang('en');
  assert.match(t('cl.away.scope'), /file edits/);
  setLang('ko');
});

test('the words of the new states: an MCP input and a limit that waits for Enter are needs (yellow, told); a lifted limit is told as a failed turn was; a limit Claude Code continues after says when (D86, D87)', () => {
  setLang('ko');
  for (const code of ['elicitation', 'quota_enter']) {
    assert.deepEqual(signalLabel(code, null, undefined)[0][0], STATE_STYLE.needs_you, `${code} in the needs' colour`);
    assert.deepEqual(toldSignal({ state: 'needs_you', reason: code, signal: { code, level: 3 } }), { code, level: 3 }, `${code} is told`);
  }
  assert.deepEqual(toldSignal({ state: 'your_turn', reason: 'limit_lifted' }), { code: 'limit_lifted', level: 2 });
  assert.deepEqual(toldSignal({ state: 'your_turn', reason: 'turn_failed' }), { code: 'turn_failed', level: 2 });
  const until = NOW + 2 * 3_600_000;
  assert.deepEqual(toldSignal({ state: 'your_turn', reason: 'rate_limited', until }), { code: 'rate_limited', level: 2, until });
  assert.deepEqual(toldSignal({ state: 'your_turn', reason: 'rate_limited', until, auto: true }), { code: 'rate_limited', level: 2, until, auto: true });
  assert.deepEqual(toldSignal({ state: 'your_turn', reason: 'rate_limited', signal: { code: 'rate_limited', level: 2, until, auto: true } }), { code: 'rate_limited', level: 2, until, auto: true });
  // The lifting time as the code prints it for that now: "01:00", or "12/14 01:00" where it falls on another day than
  // NOW's in this time zone — every form it can print (the test holds in any zone, at any hour).
  const hm = clockAt(until, NOW);
  assert.match(hm, /^(?:\d{1,2}\/\d{1,2} )?\d\d:\d\d$/);
  assert.equal(signalWords({ code: 'rate_limited', until }, NOW), t('sig.rate_limited.until', { at: hm }));
  assert.equal(signalWords({ code: 'rate_limited', until, auto: true }, NOW), tOr('sig.rate_limited.auto', t('sig.rate_limited.until', { at: hm }), { at: hm }),
    'continues on its own: the auto words where they are (the states\' strings), the lifting time else');
  assert.equal(signalWords({ code: 'rate_limited', until: NOW + 30 * 3_600_000, auto: true }, NOW), signalWords({ code: 'rate_limited', until: NOW + 30 * 3_600_000 }, NOW),
    'a limit more than a day away: Claude Code does not wait for it on its own (D87)');
  assert.equal(signalLabel('rate_limited', null, 2, { until, now: NOW, auto: true })[0][1], signalWords({ code: 'rate_limited', until, auto: true }, NOW));
});

test('the strip\'s now-line passes a usage limit\'s auto on: "continues on its own" where the states\' words are and the limit lifts within a day (D87)', () => {
  setLang('ko');
  const until = NOW + 2 * 3_600_000;
  const row = (status, attention = []) => ({ id: 'd0000000-0000-4000-8000-000000000004', hooked: true, status: { basis: 'observed', since: NOW - 60_000, ...status }, attention, activity: {} });
  const want = (auto) => signalLabel('rate_limited', undefined, 2, { until, now: NOW, auto }).map((p) => (Array.isArray(p) ? p[1] : p)).join('');
  assert.equal(stripNow(row({ state: 'your_turn', reason: 'rate_limited', until, auto: true }), NOW).tag, want(true), 'the status\'s auto');
  assert.equal(stripNow(row({ state: 'your_turn', reason: 'rate_limited', until }, [{ code: 'rate_limited', level: 2, until, auto: true, text: '' }]), NOW).tag, want(true), 'the signal\'s auto');
  assert.equal(stripNow(row({ state: 'your_turn', reason: 'rate_limited', until }), NOW).tag, want(false));
  // The lifting time as the code prints it for that now, dated where it falls on another day than NOW's in this zone.
  const hm = clockAt(until, NOW);
  assert.equal(want(true), tOr('sig.rate_limited.auto', want(false), { at: hm }), 'auto\'s words where the states\' strings have them, the lifting time else');
});

test('a waiting composer\'s line: an MCP input is answered where the session runs; a limit that waits for Enter says the directive goes with that prompt', () => {
  setLang('ko');
  assert.equal(waitingKey(S('needs_you', 'elicitation', { entrypoint: 'cli' })), 'compose.waiting.cli');
  assert.equal(waitingKey(S('needs_you', 'elicitation', { entrypoint: 'cli', status: { state: 'needs_you', reason: 'elicitation', basis: 'inferred' } })), 'compose.waiting.cli.if');
  assert.equal(waitingKey(S('needs_you', 'elicitation', { headless: true })), 'compose.waiting.headless');
  assert.equal(waitingKey(S('needs_you', 'quota_enter', { entrypoint: 'cli' })), null, 'Enter is not an answer: the line on when it goes says it');
  assert.deepEqual(composeLine(S('needs_you', 'quota_enter', { entrypoint: 'cli' }), NOW), { key: 'dl.now.quotaEnter' });
  assert.equal(waitingKey(S('needs_you', 'approval')), 'compose.waiting.approval');
  assert.equal(waitingKey(S('working', 'busy')), null);
});

test('the ledger\'s stop says what became of it in the deck\'s words: "■ stopped from the tower" only for a stop the transcript showed stopping a turn', () => {
  // The entry is the flow core's (src/core/flow.js decisionsOf): `outcome` what became of the stop (stopOutcome), `via`
  // the hook point a hook took it at, `unreached` while an open stop is not reaching the session (D85, review-truth 2).
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const via = tOr('f.via.PostToolBatch', 'PostToolBatch');
    const said = (outcome, o = {}) => ledgerOutcome({ kind: 'stop', outcome, via: 'PostToolBatch', ...o });
    assert.equal(said('requested'), t('stop.armed'));
    assert.equal(said('agent'), t('stop.applied.agent'));
    assert.equal(said('applied'), t('flow.stop.applied', { via }), 'the hook took it: not yet a stopped turn');
    assert.equal(said('applied', { via: null }), t('stop.applied.row'));
    assert.equal(said('stopped'), t('flow.stopped', { via }));
    assert.equal(said('stopped', { via: null }), t('flow.stopped.plain'));
    assert.equal(said('first'), t('stop.ended.first'));
    assert.equal(said('agentFirst'), t('stop.ended.agentFirst'), 'a subagent\'s hook took it; the main turn ended without it');
    assert.notEqual(said('agentFirst'), said('first'));
    assert.equal(said('failed'), t('stop.ended.failed'));
    assert.equal(said('unconfirmed'), t('stop.ended.unconfirmed'));
    assert.equal(said('cancelled'), t('flow.stop.cancelled'));
    assert.equal(said('expired'), t('stop.expired'));
    assert.equal(said('agentExpired'), t('stop.expired.agent'), 'a subagent\'s hook took it; the session\'s own turn reached no hook point of its own in fifteen minutes');
    assert.notEqual(said('agentExpired'), said('expired'));
    assert.equal(said('deniedExpired'), t('stop.expired.denied'), 'it denied the waiting approval request; no hook point came in fifteen minutes');
    assert.notEqual(said('deniedExpired'), said('expired'));
    assert.equal(said('requested', { unreached: true }), t('stop.unreached'), 'an open stop not reaching the session: the alarm\'s words');
    assert.equal(said('applied', { unreached: true }), t('stop.unreached'));
    assert.equal(said('PostToolBatch'), '', 'an outcome of a shape not known here claims nothing');
    assert.equal(said(null), '');
    const claim = t('flow.stopped.plain');
    for (const outcome of ['requested', 'agent', 'applied', 'first', 'agentFirst', 'failed', 'unconfirmed', 'cancelled', 'expired', 'agentExpired', 'deniedExpired']) {
      assert.ok(!said(outcome).includes(claim), `${lang} ${outcome}: no claim that the tower stopped the turn`);
    }
  }
  setLang('ko');
});

test('the ledger\'s approval a stop denied says so, in words (C4, review-truth 11)', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    assert.equal(ledgerOutcome({ kind: 'approval', outcome: 'stopped' }), t('flow.ap.stopped'));
    assert.notEqual(ledgerOutcome({ kind: 'approval', outcome: 'stopped' }), 'stopped');
  }
  setLang('ko');
});

test('the stop\'s stylesheet: the strip\'s ■ and the deck\'s stop place draw with the tokens there are — an alarm\'s flag keeps its letters in --alarm-ink and its frame in --alarm', () => {
  const css = fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ head: m[1].trim(), body: m[2] }));
  const stopRules = rules.filter((r) => /\.is-stop\b|\.deck-stop/.test(r.head));
  assert.ok(stopRules.length > 0, 'the stop has rules of its own');
  for (const r of stopRules) {
    assert.doesNotMatch(r.body, /(^|;)\s*color\s*:\s*var\(--alarm\)/, `${r.head}: an alarm's letters are --alarm-ink`);
    if (/\.is-stop\b/.test(r.head)) assert.doesNotMatch(r.body, /(^|;)\s*(color|border-color|border)\s*:/, `${r.head}: the flag's colours are .flag.is-alarm's`);
  }
  const flag = rules.filter((r) => r.head.split(',').map((x) => x.trim()).includes('.flag.is-alarm'));
  assert.ok(flag.some((r) => /color\s*:\s*var\(--alarm-ink\)/.test(r.body) && /border-color\s*:\s*var\(--alarm\)/.test(r.body)), '.flag.is-alarm');
});

test('the deck says of a stop what the index made of it (the detail\'s `outcome`, src/core/flow.js stopOutcome) — the reading the ledger and the terminals say (D46)', () => {
  setLang('ko');
  const base = { appliedAt: NOW - 200_000, appliedVia: 'PostToolBatch', endedAt: NOW - 60_000 };
  const KEY = { stopped: 'stop.ended', applied: 'stop.applied', first: 'stop.ended.first', agentFirst: 'stop.ended.agentFirst', failed: 'stop.ended.failed',
    unconfirmed: 'stop.ended.unconfirmed', expired: 'stop.expired', agentExpired: 'stop.expired.agent', deniedExpired: 'stop.expired.denied' };
  const records = [
    rec('ended', { ...base, endedBy: 'stop', seenAt: NOW - 50_000 }),
    rec('ended', { ...base, endedBy: 'rest', seenAt: NOW - 60_000 }),
    rec('ended', { ...base, endedBy: 'stop', awaiting: true }),
    rec('ended', { ...base, endedBy: 'stop', awaiting: true, unreached: true }),
    rec('ended', { ...base, endedBy: 'stop' }),
    rec('ended', { ...base, endedBy: 'rest', unreached: true }),
    rec('ended', { ...base, endedBy: 'prompt' }),
    rec('ended', { ...base, endedBy: 'timeout' }),
    rec('ended', { ...base, endedBy: 'stopFailure' }),
    rec('ended', { endedAt: NOW - 60_000, endedBy: 'rest' }),
    rec('ended', { endedAt: NOW - 60_000, endedBy: 'stop', agentHits: 1 }),
    rec('ended', { endedAt: NOW - 60_000, endedBy: 'stopFailure', agentHits: 1 }),
    rec('expired', { endedAt: NOW - 5_000 }),
    rec('expired', { endedAt: NOW - 5_000, agentHits: 1 }),
    rec('expired', { endedAt: NOW - 5_000, settled: 1 }),
  ];
  assert.deepEqual(new Set(records.map(stopOutcome)), new Set(Object.keys(KEY)), 'every ended outcome is said');
  for (const r of records) {
    const outcome = stopOutcome(r);
    const mark = stopView({ ...S('your_turn', 'turn_done'), stop: { ...r, outcome } }, NOW).mark;
    assert.equal(mark?.key, KEY[outcome], JSON.stringify({ endedBy: r.endedBy, seenAt: r.seenAt ?? null, awaiting: r.awaiting ?? null, outcome }));
  }
  // The deck reads the outcome it is given, not the record a second way: a record whose outcome the index has not given claims nothing.
  assert.equal(stopView({ ...S('your_turn', 'turn_done'), stop: rec('ended', { ...base, endedBy: 'stop', seenAt: NOW - 50_000 }) }, NOW).mark, null);
});
