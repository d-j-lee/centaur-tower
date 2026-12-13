// What the page does with the human's notes and the assisting session's answers, without a browser: which needs are new
// enough to notify (web/js/notify.js), how an answer becomes a draft no longer than an item (web/js/assist.js), and
// the words that ask for a check again without a pipe (web/js/notes.js). The browser globals the modules bind to at
// import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, growth, load } from '../helpers.js';

const noop = () => {};
const kept = new Map();
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)) };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { freshNeeds, notify, notifyAvailability, setNotify } = await import('../../web/js/notify.js');
const { toDraft } = await import('../../web/js/assist.js');
const { originAfter, poolOrigin, recheckText } = await import('../../web/js/notes.js');
const { hiddenIn } = await import('../../web/js/format.js');
const { restsOn } = await import('../../web/js/deck.js');
const { evidenceFor } = await import('../../src/core/evidence.js');
const { liteOf } = await import('../../src/core/flow.js');
const { setLang, t } = await import('../../web/js/i18n.js');

const row = (id, ...codes) => ({ id, project: 'shop-api', name: id, attention: codes.map(([code, level]) => ({ code, level })) });

test('freshNeeds: the first board only says what already waits; a level-3 signal that starts later is new once', () => {
  const first = freshNeeds(null, [row('a', ['approval', 3])]);
  assert.deepEqual(first.fresh, [], 'what waited when the page opened is not news');
  const second = freshNeeds(first.seen, [row('a', ['approval', 3]), row('b', ['question', 3], ['context', 2])]);
  assert.deepEqual(second.fresh.map(({ s, a }) => `${s.id}:${a.code}`), ['b:question'], 'only the new level-3 signal; a level-2 one is not told');
  const third = freshNeeds(second.seen, [row('a', ['approval', 3]), row('b', ['question', 3])]);
  assert.deepEqual(third.fresh, [], 'still waiting is not new');
  const gone = freshNeeds(third.seen, [row('a', ['approval', 3])]);
  const back = freshNeeds(gone.seen, [row('a', ['approval', 3]), row('b', ['question', 3])]);
  assert.deepEqual(back.fresh.map(({ s }) => s.id), ['b'], 'a need that went and came back is new again');
  assert.deepEqual(freshNeeds(back.seen, null).fresh, [], 'no board, nothing new');
});

test('freshNeeds: a large board costs time in proportion to its size', () => {
  const board = (n) => Array.from({ length: n }, (_, i) => row(`s${i}`, ['approval', 3], ['question', 3], ['context', 2]));
  const small = board(2_000);
  const large = board(8_000);
  const run = (sessions) => { const { seen } = freshNeeds(null, sessions); freshNeeds(seen, sessions); };
  const g = growth(large, small, run);
  assert.ok(g.ok, g.detail);
});

test('notify: told only when the human turned it on, the browser allows it and the tab is hidden; the words are the name and the signal', async () => {
  setLang('ko');
  const shown = [];
  let asked = 0;
  globalThis.window.isSecureContext = true;
  globalThis.window.focus = noop;
  globalThis.window.Notification = class {
    static permission = 'default';
    static async requestPermission() { asked += 1; globalThis.window.Notification.permission = 'granted'; return 'granted'; }
    constructor(title, o) { shown.push({ title, ...o }); }
  };
  globalThis.document.visibilityState = 'hidden';
  const fresh = [{ s: { id: 'a', project: 'shop-api', name: 'fix-ledger' }, a: { code: 'approval', level: 3 } }];

  assert.equal(notify(fresh), 0, 'off until the human turns it on');
  assert.equal(asked, 0, 'nothing asks the browser but the toggle');
  assert.equal(await setNotify(true), 'granted');
  assert.equal(asked, 1);
  globalThis.document.visibilityState = 'visible';
  assert.equal(notify(fresh), 0, 'a tab in view is not notified');
  globalThis.document.visibilityState = 'hidden';
  assert.equal(notify(fresh), 1);
  assert.deepEqual(shown, [{ title: 'fix-ledger · shop-api · Centaur Tower', body: '승인 대기', tag: 'centaur:a' }]);
  // The session's one name (UI-7): its label, the project second only where the label does not say it.
  shown.length = 0;
  assert.equal(notify([{ s: { id: 'b', project: 'shop-api', label: 'shop-api ⑂settlement', name: null, branch: 'feat/settlement-export' }, a: { code: 'approval', level: 3 } }]), 1);
  assert.equal(shown[0].title, 'shop-api ⑂settlement · Centaur Tower');
  // A need only the session can take ends with where it is answered (notifyBody, D80) — and a headless session's, as its
  // composer says, with there being nowhere to: a constant tail per case, never words of the session.
  shown.length = 0;
  assert.equal(notify([{ s: { id: 'c', project: 'shop-api', name: 'ask-chart', headless: false }, a: { code: 'question', level: 3 } }]), 1);
  assert.equal(shown[0].body, '질문 · 답은 그 세션에서');
  shown.length = 0;
  assert.equal(notify([{ s: { id: 'd', project: 'shop-api', name: 'nightly', headless: true }, a: { code: 'question', level: 3 } }]), 1);
  assert.equal(shown[0].body, '질문 · 헤드리스 세션이라 답할 자리가 없음');
  shown.length = 0;
  assert.equal(notify([{ s: { id: 'd', project: 'shop-api', name: 'nightly', headless: true }, a: { code: 'approval', level: 3 } }]), 1);
  assert.equal(shown[0].body, '승인 대기', 'the tower\'s own approval is decided on the page the notification opens, headless or not');

  assert.equal(await setNotify(false), 'granted');
  assert.equal(notify(fresh), 0, 'turned off');
  globalThis.window.isSecureContext = false;
  assert.equal(notifyAvailability(), 'insecure');
  assert.equal(await setNotify(true), 'insecure');
  assert.equal(notify(fresh), 0, 'not where the browser does not allow it');
  globalThis.window.isSecureContext = true;
  delete globalThis.window.Notification;
  assert.equal(notifyAvailability(), 'none');
});

test('toDraft: an answer longer than an item is cut, says so, and never splits a character', () => {
  setLang('ko');
  assert.deepEqual(toDraft('짧은 답'), { text: '짧은 답', clipped: false });
  const long = toDraft('가'.repeat(5000));
  assert.equal(long.clipped, true);
  assert.ok(long.text.length <= 4000, `${long.text.length}`);
  assert.match(long.text, /4,000자를 넘어 여기까지만 옮겼습니다\(5,000자 가운데 [\d,]+자\)/);
  // An astral character across the cut: kept whole or left out, never half.
  for (let pad = 0; pad < 4; pad += 1) {
    const cut = toDraft(`${'a'.repeat(3900 + pad)}${'😀'.repeat(200)}`);
    const body = cut.text.slice(0, cut.text.indexOf('\n\n'));
    assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])/.test(body), false, `pad ${pad}: no lone high surrogate`);
    assert.ok(cut.text.length <= 4000);
  }
  setLang('en');
  assert.match(toDraft('x'.repeat(4500)).text, /4,000/);
  setLang('ko');
});

test('a draft\'s origin reads after "This draft:" as where its words came from, without naming the draft again', () => {
  try {
    for (const [lang, draft] of [['ko', /초안/g], ['en', /draft/gi]]) {
      setLang(lang);
      for (const origin of ['pool', 'memo', 'assistant']) {
        const line = t('nt.draft.from', { from: t(`item.origin.${origin}`) });
        assert.equal(line.match(draft)?.length, 1, `${lang} ${origin}: ${line}`);
      }
    }
  } finally { setLang('ko'); }
});

test('recheckText: the check is named legibly and briefly, and the ask is to run it without a pipe', () => {
  setLang('ko');
  const words = recheckText('npm test 2>&1 | tail -5');
  assert.match(words, /`npm test 2>&1 \| tail -5`/);
  assert.match(words, /파이프 없이/);
  const hidden = recheckText(`npm test ‮| tail`);
  assert.equal(hidden.includes('‮'), false, 'a direction control is shown as a mark, not obeyed');
  assert.ok(recheckText('x'.repeat(5000)).length < 600, 'a long command is cut to a line\'s worth');
});

test('originAfter: a field\'s words are as human as their least human source; an empty field takes the new words\' own', () => {
  assert.equal(originAfter('', 'typed', 'assistant'), 'assistant', 'into an empty field: the draft\'s own');
  assert.equal(originAfter('  \n', 'pool', 'typed'), 'typed', 'a field of blanks holds nothing');
  assert.equal(originAfter('ok', 'typed', 'assistant'), 'assistant', 'typed words with the assistant\'s after them');
  assert.equal(originAfter('ok', 'typed', 'pool'), 'pool');
  assert.equal(originAfter('ok', 'typed', 'memo'), 'memo');
  assert.equal(originAfter('from a memo', 'memo', 'typed'), 'memo', 'typing more never makes the words more human');
  assert.equal(originAfter('from a memo', 'memo', 'assistant'), 'assistant');
  assert.equal(originAfter('from the assistant', 'assistant', 'pool'), 'assistant');
  assert.equal(originAfter('from a memo', 'memo', 'pool'), 'memo', 'an equal one leaves it as it was');
  assert.equal(originAfter('x', 'typed', 'something-else'), 'something-else', 'an origin it does not know counts as the least human');
});

test('poolOrigin: a pool draft carries its own origin into a field, as the desk gives it to a session', () => {
  assert.equal(poolOrigin({ origin: 'assistant' }), 'assistant');
  assert.equal(poolOrigin({ origin: 'memo' }), 'memo');
  assert.equal(poolOrigin({ origin: 'typed' }), 'pool');
  assert.equal(poolOrigin({}), 'pool');
});

test('hiddenIn: the hidden characters the marks show, each once, in order; a line break is not one of them', () => {
  assert.deepEqual(hiddenIn('run \u202egit\u202c and \u202e again'), ['U+202E', 'U+202C']);
  assert.deepEqual(hiddenIn('a\r\nb\nc'), [], 'CRLF and LF are line breaks');
  assert.deepEqual(hiddenIn('a\rb\u2066c\u2069\u200f'), ['U+000D', 'U+2066', 'U+2069', 'U+200F'], 'a carriage return alone ends a paragraph');
  assert.deepEqual(hiddenIn(null), []);
});

test('restsOn: an unclear state rests on the run the tower names (unclearRun), the one "파이프 없이 다시 검사" asks for — not one that ran in another tree', () => {
  setLang('ko');
  const s = fake().prompt('고쳐줘').tool('Edit', { file_path: '/work/shop-api/src/pay.js', old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test 2>&1 | tail -5' }, { stdout: 'ok' })
    .tool('Bash', { command: 'cd ../other && npm test | tail -3' }, { stdout: 'ok' }).say('고쳤습니다.');
  const lite = liteOf({ story: { turns: [] }, evidenceDetail: evidenceFor(load(s)) });
  assert.equal(lite.evidence.state, 'unclear');
  const basis = restsOn(lite.evidence);
  assert.equal(basis?.run?.cmd, lite.evidence.unclearRun?.cmd, 'the gauge and the recheck name the same run');
  assert.equal(basis.run.cmd, 'npm test 2>&1 | tail -5');
  assert.equal(basis.counted, true, 'the tower counts the later changes from that very run');
  // A snapshot hands the gauge the full evidence (evidenceDetail), not the lite one: it names the same run, the same way.
  const full = restsOn(evidenceFor(load(s)));
  assert.deepEqual([full?.run?.cmd, full?.label], [basis.run.cmd, basis.label], 'the snapshot\'s gauge says what the live page says');
  assert.equal(full.label, t('ev.run.unclear'));
  // A detail that names no run (an older tower): the most recent deciding run, as for any state without one.
  const bare = { ...lite.evidence, unclearRun: null };
  assert.equal(restsOn(bare)?.run?.cmd, lite.evidence.last.cmd);
});

// What the page says of where a directive goes, from web/js/delivery.js (D84): the composer's first line and its closed
// words, the items under it, the rail. A session as the tower's row or lite detail carries it.
const NOW = Date.parse('2026-12-13T09:00:00.000Z');
const S = (state, reason, o = {}) => ({ id: 's1', hooked: true, alive: true, headless: false, entrypoint: 'cli', directives: [], ...o, status: { state, reason, basis: 'observed', ...(o.status ?? {}) } });

test('the composer\'s first line: where a waiting session is answered, else when a directive goes — and, with no hook seen, the general rule (compose.nohook says the rest)', async () => {
  const { composeLine, closedWords } = await import('../../web/js/notes.js');
  setLang('ko');
  assert.deepEqual(composeLine(S('working', 'busy'), NOW), { key: 'dl.now.working' });
  assert.deepEqual(composeLine(S('working', 'recent_activity', { status: { delegating: true } }), NOW), { key: 'dl.now.agent' });
  assert.deepEqual(composeLine(S('needs_you', 'question'), NOW), { key: 'compose.waiting.cli' }, 'a question: where it is answered, as before');
  assert.deepEqual(composeLine(S('needs_you', 'approval'), NOW), { key: 'compose.waiting.approval' });
  assert.deepEqual(composeLine(S('your_turn', 'turn_done'), NOW), { key: 'dl.now.open' }, 'resting with its terminal open');
  assert.deepEqual(composeLine(S('your_turn', 'turn_done', { alive: false }), NOW), { key: 'dl.now.closed' });
  assert.deepEqual(composeLine(S('idle', 'headless_done', { headless: true, alive: false }), NOW), { key: 'dl.now.headless' });
  assert.deepEqual(composeLine(S('working', 'busy', { hooked: false }), NOW), { key: 'compose.p' });
  assert.deepEqual(composeLine(S('your_turn', 'turn_done', { wake: { ready: true, until: NOW + 4 * 60_000, ask: null } }), NOW), { key: 'dl.now.wake', vars: { min: 4 } });
  // Closed, it is one line: when a directive sent now would go, in few words.
  assert.equal(closedWords(S('your_turn', 'turn_done'), NOW), t('compose.short', { short: t('dl.s.prompt') }));
  assert.equal(closedWords(S('working', 'busy'), NOW), '지금 보내면 다음 도구 묶음에');
  assert.equal(closedWords(S('needs_you', 'question'), NOW), '지금 보내면 답한 뒤');
  assert.equal(closedWords(S('working', 'busy', { hooked: false }), NOW), '지금 보내면 훅이 없어 가지 않음');
  setLang('en');
  try { assert.equal(closedWords(S('your_turn', 'turn_done', { alive: false }), NOW), 'sent now: when the session is reopened'); } finally { setLang('ko'); }
});

test('an item under the composer says when it goes, in the session\'s state: waiting on the next prompt, a reopening, an answer — and an unseen hook as an alarm', async () => {
  const { itemStanding } = await import('../../web/js/notes.js');
  setLang('ko');
  const item = (o) => ({ id: 'x', status: 'pending', when: 'now', queuedAt: NOW - 60_000, rev: 1, text: 'a', ...o });
  assert.deepEqual(itemStanding(S('your_turn', 'turn_done'), item(), NOW), { text: '⧗ 대기 중 · 다음 프롬프트와 함께', title: t('dl.now.open'), alarm: false });
  assert.deepEqual(itemStanding(S('working', 'busy'), item({ when: 'turnEnd' }), NOW), { text: '⧗ 대기 중 · 이 턴이 끝나면', title: t('dl.turnEnd.working'), alarm: false });
  assert.deepEqual(itemStanding(S('your_turn', 'turn_done'), item({ when: 'turnEnd' }), NOW).text, '⧗ 대기 중 · 다음 턴이 끝나면', 'a turn already over: the next one');
  assert.equal(itemStanding(S('your_turn', 'turn_done'), item({ queuedAt: NOW - 25 * 60_000 }), NOW).text, '⧗ 대기 중 · 다음 프롬프트와 함께 · 25분째 기다림');
  assert.deepEqual(itemStanding(S('working', 'busy', { hooked: false }), item(), NOW).alarm, true);
  assert.equal(itemStanding(S('working', 'busy'), item({ when: 'hold' }), NOW).text, t('nt.st.hold'), 'on hold: as it always said');
  assert.equal(itemStanding(S('working', 'busy'), item({ status: 'held', heldWhy: 'question' }), NOW).text, t('item.held.question'));
  assert.equal(itemStanding(S('working', 'busy'), item({ status: 'delivered', via: 'PostToolBatch' }), NOW).text, t('nt.st.delivered', { via: t('f.via.PostToolBatch') }));
});

test('the rail: a queued item says when it goes in the same few words, its sentence on hover; a held one and one kept as they were', async () => {
  const { pendingOf, pendingWhat, pendingTip } = await import('../../web/js/pending.js');
  setLang('ko');
  const d = (o) => ({ ...S('your_turn', 'turn_done'), lastTs: NOW - 60_000, ...o });
  const items = (o, directives) => pendingOf(d({ ...o, directives }), NOW);
  const [now, later, kept] = items({}, [{ id: 'a', status: 'pending', when: 'now', text: 'x', queuedAt: 1 }, { id: 'b', status: 'pending', when: 'turnEnd', text: 'y', queuedAt: 2 }, { id: 'c', status: 'pending', when: 'hold', text: 'z', queuedAt: 3 }]);
  assert.deepEqual([pendingWhat(now), pendingWhat(later), pendingWhat(kept)], [t('dl.s.prompt'), t('dl.s.nextTurn'), t('pg.item.kept')]);
  assert.equal(pendingTip(now), `${t('pg.pending.queued')} · ${t('dl.now.open')}`);
  assert.equal(pendingTip(later), `${t('pg.item.turnEnd')} · ${t('dl.turnEnd.resting')}`);
  assert.equal(pendingTip(kept), null);
  assert.deepEqual([now.alarm, Boolean(kept.alarm)], [false, false], "a kept one is no alarm: it goes nowhere by design");
  const [nohook] = items({ hooked: false }, [{ id: 'a', status: 'pending', when: 'now', text: 'x', queuedAt: 1 }]);
  assert.deepEqual([pendingWhat(nohook), nohook.alarm], [t('dl.s.nohook'), true], 'no hook seen: said, as an alarm');
  const [asking] = pendingOf({ ...S('needs_you', 'question'), lastTs: NOW, directives: [{ id: 'a', status: 'pending', when: 'now', text: 'x', queuedAt: 1 }] }, NOW);
  assert.equal(pendingWhat(asking), t('dl.s.answer'));
  // One a hook has taken is on its way: not when it would go, but waiting to be seen in the transcript, as it said before.
  const [taken, takenLater] = items({}, [{ id: 'a', status: 'claimed', when: 'now', text: 'x', queuedAt: 1 }, { id: 'b', status: 'claimed', when: 'turnEnd', text: 'y', queuedAt: 2 }]);
  assert.deepEqual([pendingWhat(taken), pendingWhat(takenLater), pendingTip(taken)], [t('pg.pending.queued'), t('pg.item.turnEnd'), null]);
});

test('a headless session\'s request the gate gave back was a denial — no terminal asked: the rail, the band\'s head, the ledger say so; one stepped aside from keeps its words', async () => {
  const { pendingOf, pendingWhat, gaveBackHead, gaveBackWhy } = await import('../../web/js/pending.js');
  const { gaveBackOf } = await import('../../web/js/approvals.js');
  const { ledgerOutcome } = await import('../../web/js/flow.js');
  setLang('ko');
  const decided = [{ id: 'a1', decision: 'withdrawn', note: 'unwatched', decidedAt: NOW - 1000, head: 'rm -rf build' }, { id: 'a2', decision: 'withdrawn', note: 'passed', decidedAt: NOW - 500, head: 'git push -f' }];
  const headless = { ...S('idle', 'headless_done', { headless: true, alive: false }), lastTs: NOW - 2000, approvalsDecided: decided };
  const [unwatched, passed] = pendingOf(headless, NOW);
  assert.equal(pendingWhat(unwatched), t('pg.pending.gaveBack.headless', { why: gaveBackWhy('unwatched') }));
  assert.equal(pendingWhat(passed), t('pg.pending.passed', { why: gaveBackWhy('passed') }), 'stepped aside: Claude Code\'s own rules ran it, not a denial of ours');
  const [expired] = pendingOf({ ...headless, approvalsDecided: [{ id: 'a3', decision: 'expired', note: '', decidedAt: NOW - 800, head: 'make' }] }, NOW);
  assert.equal(pendingWhat(expired), t('pg.pending.gaveBack.headlessEnded', { why: gaveBackWhy('expired') }), 'expired in a headless session: never "back to the terminal"');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const why of ['unwatched', 'timeout', 'error', 'expired', null]) {
      assert.notEqual(gaveBackHead({ why, headless: true }), t('pg.gaveBack.h'), `${lang} ${why}: a headless session has no terminal to give it back to`);
    }
  }
  setLang('ko');
  const [plain] = pendingOf({ ...headless, headless: false }, NOW);
  assert.equal(pendingWhat(plain), t('pg.pending.gaveBack', { why: gaveBackWhy('unwatched') }), 'a session with a terminal: given back to it, as before');
  // The band's head: an explicit map, headless first; the old one-word call still answers as before.
  assert.equal(gaveBackHead({ why: 'unwatched', headless: true }), t('pg.gaveBack.h.headless'));
  assert.equal(gaveBackHead({ why: 'timeout', kind: 'gate', headless: true }), t('pg.gaveBack.h.headless'));
  assert.equal(gaveBackHead({ why: 'passed', headless: true }), t('pg.passed.h'));
  // Expired (the hook never withdrew it: a hook killed mid-wait, a withdraw that failed after the hook gave up): headless
  // still wins — no terminal to give it back to — but whether it was a denial is not known, so it is not called one (C10).
  assert.equal(gaveBackHead({ why: 'expired', headless: true }), t('pg.gaveBack.h.headlessEnded'));
  assert.equal(gaveBackHead({ why: 'expired', headless: false }), t('pg.gaveBack.h'), 'a session with a terminal: as before');
  assert.equal(gaveBackHead({ why: 'unwatched', headless: false }), t('pg.gaveBack.h'));
  assert.deepEqual([gaveBackHead('passed'), gaveBackHead('unwatched'), gaveBackHead(null)], [t('pg.passed.h'), t('pg.gaveBack.h'), t('pg.gaveBack.h')]);
  // The band gets the session's headlessness with each trace it shows.
  assert.deepEqual(gaveBackOf(headless, NOW).map((x) => [x.id, x.headless]), [['a2', true]]);
  assert.deepEqual(gaveBackOf({ ...headless, headless: false }, NOW).map((x) => x.headless), [false]);
  // The ledger.
  assert.equal(ledgerOutcome({ kind: 'approval', outcome: 'withdrawn' }, true), t('flow.ap.withdrawn.headless'));
  assert.equal(ledgerOutcome({ kind: 'approval', outcome: 'withdrawn' }, false), t('flow.ap.withdrawn'));
  assert.equal(ledgerOutcome({ kind: 'approval', outcome: 'passed' }, true), t('flow.ap.passed'));
  assert.equal(ledgerOutcome({ kind: 'approval', outcome: 'allow' }, true), t('flow.ap.allow'));
});

test('what moves an item, and the head of each delivery time\'s group, say where it would go in this session\'s state (D84) — moving it never wakes the session', async () => {
  const { whenTip } = await import('../../web/js/notes.js');
  setLang('ko');
  assert.equal(whenTip(S('needs_you', 'question'), 'now', NOW), t('dl.now.answer'), 'a question: after the answer, not "at the next hook point"');
  assert.equal(whenTip(S('needs_you', 'question'), 'turnEnd', NOW), t('dl.turnEnd.answer'));
  assert.equal(whenTip(S('your_turn', 'turn_done'), 'turnEnd', NOW), t('dl.turnEnd.resting'), 'resting: the next turn\'s end, not the next prompt');
  assert.equal(whenTip(S('your_turn', 'turn_done'), 'now', NOW), t('dl.now.open'));
  assert.equal(whenTip(S('working', 'busy'), 'hold', NOW), t('dl.hold'));
  assert.equal(whenTip(S('working', 'busy', { hooked: false }), 'now', NOW), t('dl.nohook'));
  const wakes = S('your_turn', 'turn_done', { wake: { ready: true, until: NOW + 5 * 60_000, ask: null } });
  assert.equal(whenTip(wakes, 'now', NOW), t('dl.now.noWake'), 'an item moved to now does not wake the session');
});
