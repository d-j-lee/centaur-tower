// What the page does with the human's notes and the assisting session's answers, without a browser: which needs are new
// enough to notify (web/js/notify.js), how an answer becomes a draft no longer than an item (web/js/assist.js), and
// the words that ask for a check again on its own (web/js/notes.js). The browser globals the modules bind to at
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

test('recheckText: the check is named legibly and briefly, and the ask is to run it on its own; the words beside it name both causes', () => {
  setLang('en');
  assert.equal(t('nt.recheck.btn'), 'Run the check alone again');
  assert.equal(recheckText('npm test && git diff'), 'The record does not say whether the check `npm test && git diff` passed. Run it again on its own, with no other command or pipe after it (with -CI for Pester), and say from its exit status whether it passed.');
  assert.equal(t('ev.unclear.tip'), 'A check ran, but the record alone does not say whether it passed: something after it decided the line\'s exit status (a pipe without pipefail, `||`, `;`, `&`, a trap that exits, a setsid that does not wait), or the line ends in a command such as grep or git diff, where Claude Code does not record exit code 1 as an error.');
  setLang('ko');
  assert.equal(t('nt.recheck.btn'), '검사만 따로 다시 돌리기');
  assert.equal(recheckText('npm test 2>&1 | tail -5'), '검사 명령 `npm test 2>&1 | tail -5`이 통과했는지 기록만으로는 알 수 없습니다. 뒤에 다른 명령이나 파이프를 붙이지 말고 검사만 다시 돌려(Pester라면 -CI를 붙여), 그 종료 코드로 통과 여부를 알려 주세요.');
  assert.equal(t('ev.unclear.tip'), '검사는 돌았지만 기록만으로는 통과했는지 알 수 없습니다. 뒤의 무언가가 줄의 종료 코드를 정했거나(pipefail 없는 파이프, `||`, `;`, `&`, 끝날 때 종료하는 trap, 기다리지 않는 setsid), 줄이 grep이나 git diff 같은 명령으로 끝나 Claude Code가 종료 코드 1을 오류로 적지 않습니다.');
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

test('originAfter and poolOrigin: the pilot is the least human origin the page knows, as on the desk (D111)', () => {
  assert.equal(originAfter('ok', 'assistant', 'pilot'), 'pilot');
  assert.equal(originAfter('from the pilot', 'pilot', 'assistant'), 'pilot');
  assert.equal(originAfter('from the pilot', 'pilot', 'typed'), 'pilot');
  assert.equal(poolOrigin({ origin: 'pilot' }), 'pilot');
});

test('hiddenIn: the hidden characters the marks show, each once, in order; a line break is not one of them', () => {
  assert.deepEqual(hiddenIn('run \u202egit\u202c and \u202e again'), ['U+202E', 'U+202C']);
  assert.deepEqual(hiddenIn('a\r\nb\nc'), [], 'CRLF and LF are line breaks');
  assert.deepEqual(hiddenIn('a\rb\u2066c\u2069\u200f'), ['U+000D', 'U+2066', 'U+2069', 'U+200F'], 'a carriage return alone ends a paragraph');
  assert.deepEqual(hiddenIn(null), []);
});

test('restsOn: an unclear state rests on the run the tower names (unclearRun), the one "검사만 따로 다시 돌리기" asks for — not one that ran in another tree', () => {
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
  assert.equal(closedWords(S('working', 'busy'), NOW), '지금 보내면 다음 훅 지점에');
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

// ── waking a resting session (D93, D94) and opening one in a terminal (D89): the page says what the tower judged ──
const { WAKE_WHY, WAKE_STREAK_WARN: CORE_STREAK_WARN, wakeState, resting: coreResting } = await import('../../src/core/wake.js');
const { WAKE_WHY_WORDS, WAKE_STREAK_WARN, wakeNotes, wakeRefusal } = await import('../../web/js/ledger.js');
const { tOr } = await import('../../web/js/i18n.js');

/**
 * A row's `wake` exactly as the index will give it (I2: src/core/wake.js wakeState, unchanged — assumed until P9a puts it on
 * the rows): a hooked session of 2.1.346 resting with its process alive, the policy on, unless `o` says otherwise.
 */
const WAKE_POLICY = { wake: { enabled: true, windowMinutes: 60, maxSessions: 8 } };
const wakeOf = (o = {}) => wakeState({ policy: WAKE_POLICY, hooked: true, version: '2.1.346', status: { state: 'your_turn', reason: 'turn_done' }, alive: true, now: NOW, ...o });
const POLLING = { armedAt: NOW - 60_000, until: NOW + 30 * 60_000, lastPollAt: NOW - 5_000, endsOnQuestion: false };

test('every reason wakeState gives has its words, in both languages, by an explicit map — the 16 of WAKE_WHY, unknown_claude, stopping and handed too', () => {
  assert.deepEqual(Object.keys(WAKE_WHY_WORDS).sort(), [...WAKE_WHY].sort(), 'the map covers WAKE_WHY exactly');
  assert.equal(WAKE_WHY.length, 16);
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const [why, key] of Object.entries(WAKE_WHY_WORDS)) {
      assert.match(key, /^wake\.why\.[a-z_]+$/);
      assert.notEqual(tOr(key, null), null, `${lang}: ${key}`);
    }
    // The words fill what the reason carries: the version, the window, the cap — never a brace left.
    assert.match(t(WAKE_WHY_WORDS.old_claude, { v: '2.1.300' }), /2\.1\.300/);
    assert.match(t(WAKE_WHY_WORDS.expired, { min: 45 }), /45/);
    assert.match(t(WAKE_WHY_WORDS.evicted, { n: 8 }), /8/);
    for (const key of Object.values(WAKE_WHY_WORDS)) assert.doesNotMatch(t(key, { v: '2.1.300', min: 45, n: 8 }), /[{}]/, `${lang}: ${key}`);
  }
  setLang('ko');
  // not_armed does not blame an older plugin or a later tower alone: a waiter arms once, and the tower makes a new key each time (W1 P4b).
  assert.match(t('wake.why.not_armed'), /한 번만/);
  setLang('en');
  try { assert.match(t('wake.why.not_armed'), /once/); } finally { setLang('ko'); }
  assert.equal(WAKE_STREAK_WARN, CORE_STREAK_WARN, 'the page warns from the same count as the core');
});

test('handed: the words say the session waits for the turn it woke, and that it can be woken again once that turn ends (W4-WAKE-3, S1)', () => {
  setLang('ko');
  assert.equal(t(WAKE_WHY_WORDS.handed), '깨운 턴을 기다리는 중 — 그 턴이 끝나면 다시 깨울 수 있습니다');
  setLang('en');
  try { assert.equal(t(WAKE_WHY_WORDS.handed), 'waiting for the turn it woke — it can be woken again once that turn ends'); } finally { setLang('ko'); }
  // The composer says it from the row's wake, as any other reason.
  assert.deepEqual(wakeNotes(S('your_turn', 'turn_done', { wake: wakeOf({ last: { outcome: 'handed' } }) })), { kind: 'no', key: 'wake.why.handed' });
});

test('wakeRefusal words a refusal by its why only when its code is wake_not_ready: no other code\'s why is a wake reason (M15)', () => {
  setLang('en');
  try {
    assert.equal(wakeRefusal('wake_not_ready', 'lost', null), t('wake.why.lost'));
    assert.equal(wakeRefusal('wake_not_ready', 'handed', null), t('wake.why.handed'));
    for (const code of ['wake_question', 'wake_off', 'not_pending', 'stale', null, undefined]) assert.equal(wakeRefusal(code, 'lost', null), null, String(code));
    assert.equal(wakeRefusal('wake_not_ready', 'no-such-why', null), null);
    assert.equal(wakeRefusal('wake_not_ready', null, null), null);
  } finally { setLang('ko'); }
});

test('wakeNotes: what the composer adds about waking — said from the row\'s wake, never judged again (D46); no line is added (D80)', () => {
  const S2 = (status, o = {}) => S(...status, o);
  const rest = ['your_turn', 'turn_done'];
  // Ready: the line itself says it (dl.now.wake); only a long streak adds its words.
  assert.equal(wakeNotes(S2(rest, { wake: wakeOf({ waiter: POLLING }) })), null);
  assert.equal(wakeNotes(S2(rest, { wake: wakeOf({ waiter: POLLING, streak: WAKE_STREAK_WARN - 1 }) })), null);
  assert.deepEqual(wakeNotes(S2(rest, { wake: wakeOf({ waiter: POLLING, streak: WAKE_STREAK_WARN }) })), { kind: 'streak', key: 'wake.streak', vars: { n: WAKE_STREAK_WARN } });
  // Off: said only where waking would reach once on — a hooked session resting with its process alive, not headless, its
  // Claude Code known to be new enough (rest-screens.test.js holds the versions).
  const off = (status, o = {}) => wakeNotes(S2(status, { version: '2.1.346', ...o, wake: wakeOf({ policy: { wake: { enabled: false } }, status: { state: status[0], reason: status[1] }, alive: o.alive ?? true }) }));
  assert.deepEqual(off(rest), { kind: 'off', key: 'wake.why.off' });
  assert.deepEqual(off(['idle', 'parked']), { kind: 'off', key: 'wake.why.off' }, 'an old rest too');
  assert.deepEqual(off(['working', 'background']), { kind: 'off', key: 'wake.why.off' }, 'background work only: a rest a wake may end');
  assert.deepEqual(off(rest, { entrypoint: 'remote' }), { kind: 'off', key: 'wake.why.off' }, 'the Claude app\'s session is woken as any other');
  assert.equal(off(['working', 'busy']), null, 'a working session: nothing about waking');
  assert.equal(off(['needs_you', 'question']), null, 'one that waits on the human: nothing');
  assert.equal(off(rest, { alive: false }), null, 'a closed session: nothing');
  assert.equal(off(rest, { alive: null }), null, 'not known whether it lives: nothing');
  assert.equal(off(['idle', 'headless_done'], { headless: true }), null, 'headless: nothing');
  assert.equal(off(rest, { headless: true }), null);
  assert.equal(off(rest, { hooked: false }), null, 'no hook seen: compose.nohook already says that nothing goes');
  // The off note agrees with the core on what a rest is.
  for (const status of [['your_turn', 'turn_done'], ['your_turn', 'interrupted'], ['your_turn', 'rate_limited'], ['idle', 'reviewed'], ['idle', 'parked'], ['idle', 'headless_done'], ['working', 'background'], ['working', 'busy'], ['needs_you', 'approval']]) {
    assert.equal(off(status) !== null, coreResting({ state: status[0], reason: status[1] }), status.join('·'));
  }
  // Not ready for a reason: "cannot be woken", the reason by its explicit map, with what it carries.
  assert.deepEqual(wakeNotes(S2(rest, { wake: wakeOf({ last: { outcome: 'expired' } }) })), { kind: 'no', key: 'wake.why.expired', vars: { min: 60 } });
  assert.deepEqual(wakeNotes(S2(rest, { wake: wakeOf({ last: { outcome: 'evicted' } }) })), { kind: 'no', key: 'wake.why.evicted', vars: { n: 8 } });
  assert.deepEqual(wakeNotes(S2(rest, { wake: wakeOf({ version: '2.1.300' }) })), { kind: 'no', key: 'wake.why.old_claude', vars: { v: '2.1.300' } });
  assert.deepEqual(wakeNotes(S2(rest, { wake: wakeOf({ version: null }) })), { kind: 'no', key: 'wake.why.unknown_claude' });
  assert.deepEqual(wakeNotes(S2(rest, { wake: wakeOf({ stopping: true }) })), { kind: 'no', key: 'wake.why.stopping' });
  assert.deepEqual(wakeNotes(S2(rest, { wake: wakeOf() })), { kind: 'no', key: 'wake.why.not_armed' });
  assert.deepEqual(wakeNotes(S2(['your_turn', 'interrupted'], { wake: wakeOf({ status: { state: 'your_turn', reason: 'interrupted' } }) })), { kind: 'no', key: 'wake.why.interrupted' });
  // No reason given (working, closed): the screen says why itself. No wake at all (a snapshot, an older tower): nothing.
  assert.equal(wakeNotes(S2(['working', 'busy'], { wake: wakeOf({ status: { state: 'working', reason: 'busy' } }) })), null);
  assert.equal(wakeNotes(S2(rest, { wake: wakeOf({ alive: false }) })), null);
  assert.equal(wakeNotes(S2(rest)), null);
  assert.equal(wakeNotes(S2(rest, { wake: { ready: false, why: 'a_word_not_known' } })), null, 'a reason this version does not know claims nothing');
  assert.equal(wakeNotes(null), null);
});

test('an item handed to a wake: waking, woken (inferred — never "delivered", P4), delivered once the transcript shows it, unconfirmed for the human to act on', async () => {
  const { itemStanding } = await import('../../web/js/notes.js');
  setLang('ko');
  const d = S('your_turn', 'turn_done', { wake: wakeOf({ waiter: POLLING }) });
  const item = (o) => ({ id: 'x', status: 'claimed', when: 'now', via: 'Wake', queuedAt: NOW - 60_000, rev: 2, text: 'a', ...o });
  assert.deepEqual(itemStanding(d, item(), NOW), { text: t('nt.st.waking') });
  assert.deepEqual(itemStanding(d, item({ status: 'woken' }), NOW), { text: t('nt.st.woken') });
  assert.doesNotMatch(itemStanding(d, item({ status: 'woken' }), NOW).text, new RegExp(t('nt.st.delivered', { via: '' }).slice(0, 3)), 'woken does not read as delivered');
  assert.deepEqual(itemStanding(d, item({ status: 'unconfirmed' }), NOW), { text: t('nt.st.unconfirmed'), alarm: true });
  assert.equal(itemStanding(d, item({ status: 'delivered' }), NOW).text, t('nt.st.delivered', { via: tOr('f.via.Wake', '—') }), 'delivered by waking: seen in the transcript, as any delivery');
  // A claimed item another hook point took still says so.
  assert.equal(itemStanding(d, item({ via: 'PostToolBatch' }), NOW).text, t('nt.st.claimed', { via: t('f.via.PostToolBatch') }));
});

test('itemWake: the wake an item offers — only what the tower would take (the session ready: lesson 7), with the question read where it must be', async () => {
  const { itemWake } = await import('../../web/js/notes.js');
  const ready = S('your_turn', 'turn_done', { wake: wakeOf({ waiter: POLLING }) });
  const asks = S('your_turn', 'turn_done', { wake: wakeOf({ waiter: { ...POLLING, endsOnQuestion: true } }) });
  const unknown = S('your_turn', 'turn_done', { wake: wakeOf({ waiter: { ...POLLING, endsOnQuestion: null } }) });
  const not = S('your_turn', 'turn_done', { wake: wakeOf({ last: { outcome: 'expired' } }) });
  const item = (o) => ({ id: 'x', status: 'pending', when: 'now', queuedAt: NOW - 60_000, rev: 2, text: 'a', ...o });
  // A now item left before this rest began does not wake the session by itself (design-wake §6.3): it offers to.
  assert.deepEqual(itemWake(ready, item()), { label: 'item.wake', ack: false });
  assert.deepEqual(itemWake(asks, item()), { label: 'item.wake.ack.question', ack: true });
  assert.deepEqual(itemWake(unknown, item()), { label: 'item.wake.ack.unknown', ack: true });
  assert.equal(itemWake(not, item()), null, 'not ready: the tower would refuse (wake_not_ready)');
  assert.equal(itemWake(ready, item({ when: 'turnEnd' })), null, 'only a now item is sent by waking (wake_when)');
  assert.equal(itemWake(ready, item({ when: 'hold' })), null);
  assert.equal(itemWake(ready, item({ wakeAt: NOW - 1000 })), null, 'one already sent by waking');
  assert.equal(itemWake(ready, item({ status: 'held' })), null);
  assert.equal(itemWake(ready, item({ status: 'claimed', via: 'Wake' })), null);
  assert.equal(itemWake(ready, item({ status: 'woken' })), null);
  assert.equal(itemWake({ ...ready, hooked: false }, item()), null);
  assert.equal(itemWake(S('your_turn', 'turn_done'), item()), null, 'no wake on the row: an older tower');
  // Unconfirmed: woken again only by the human, and only while the session can be woken.
  assert.deepEqual(itemWake(ready, item({ status: 'unconfirmed' })), { label: 'item.wake.again', ack: false });
  assert.deepEqual(itemWake(asks, item({ status: 'unconfirmed' })), { label: 'item.wake.ack.question', ack: true });
  assert.equal(itemWake(not, item({ status: 'unconfirmed' })), null);
});

test('refusalWords: a wake the tower would not take now is said by the reason it gave (I3, lesson 8) — with the row\'s figure, or as the tower\'s code where a figure is not carried', async () => {
  const { refusalWords } = await import('../../web/js/notes.js');
  const { explain } = await import('../../web/js/format.js');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const notReady = (why) => Object.assign(new Error('this session cannot be woken right now'), { status: 409, code: 'wake_not_ready', why });
    const ready = S('your_turn', 'turn_done', { wake: wakeOf({ waiter: POLLING }) });
    // A stop armed meanwhile (C19), a waiter that stopped answering, one let go: each its own words, not a list of guesses.
    assert.equal(refusalWords(notReady('stopping'), ready), t('wake.why.stopping'), lang);
    assert.equal(refusalWords(notReady('lost'), ready), t('wake.why.lost'));
    assert.equal(refusalWords(notReady('not_armed'), ready), t('wake.why.not_armed'));
    assert.notEqual(refusalWords(notReady('stopping'), ready), explain(notReady('stopping')));
    // A reason whose words carry a figure: the row's, where the row says the same reason; else the tower's code.
    const expired = S('your_turn', 'turn_done', { wake: wakeOf({ last: { outcome: 'expired' } }) });
    assert.equal(refusalWords(notReady('expired'), expired), t('wake.why.expired', { min: 60 }));
    assert.equal(refusalWords(notReady('expired'), ready), explain(notReady('expired')), 'no window carried: not said with a hole in it');
    // Anything else: as before.
    assert.equal(refusalWords(notReady('a_word_from_later'), ready), explain(notReady('a_word_from_later')));
    assert.equal(refusalWords(notReady(null), ready), explain(notReady(null)));
    const other = Object.assign(new Error('x'), { status: 409, code: 'wake_question', ask: 'question' });
    assert.equal(refusalWords(other, ready), explain(other));
    assert.equal(refusalWords(Object.assign(new Error('gone'), { status: 0 }), null), t('err.unreachable'));
  }
  setLang('ko');
});

test('the pool\'s new-session folders: the fleet\'s folders, each once, the most recent first, at most twelve; a link or why none (D89)', async () => {
  const { poolFolders, newSessionLink } = await import('../../web/js/notes.js');
  const row = (n, cwd, lastTs) => ({ id: `s${n}`, cwd, lastTs });
  const fleet = [row(1, '/work/a', 10), row(2, '/work/b', 30), row(3, '/work/a', 50), row(4, '', 60), row(5, null, 70), row(6, 'relative/x', 80)];
  assert.deepEqual(poolFolders(fleet), ['/work/a', '/work/b'], 'the newest first, each once; a folder no link can carry (empty, relative) left out');
  assert.equal(poolFolders(Array.from({ length: 30 }, (_, i) => row(i, `/w/${i}`, i))).length, 12);
  assert.deepEqual(poolFolders(null), []);
  setLang('ko');
  const ok = newSessionLink('/work/a', '테스트를 고쳐줘');
  assert.ok(ok.url.startsWith('claude-cli://open?cwd=%2Fwork%2Fa&q='), JSON.stringify(ok));
  assert.deepEqual(newSessionLink('/work/a', '   '), { key: 'launch.q.empty' });
  assert.deepEqual(newSessionLink('relative/x', 'go'), { key: 'launch.cwd.relative' });
  assert.deepEqual(newSessionLink(`/${'a'.repeat(3000)}`, 'go'), { key: 'launch.cwd.long' });
  const long = newSessionLink('/work/a', '가'.repeat(400));
  assert.equal(long.key, 'launch.over');
  assert.ok(Number.isInteger(long.vars.over) && long.vars.over > 0, JSON.stringify(long));
  assert.doesNotMatch(t(long.key, long.vars), /[{}]/);
});

test('poolChoice: what the pool\'s "보낼 세션" pick names — a session, a folder offered for a new session, or nothing once that folder is no longer offered (lesson 7)', async () => {
  const { poolChoice } = await import('../../web/js/notes.js');
  const folders = ['/work/a', '/work/b'];
  assert.deepEqual(poolChoice('11111111-aaaa-4bbb-8ccc-000000000001', folders), { value: '11111111-aaaa-4bbb-8ccc-000000000001', session: '11111111-aaaa-4bbb-8ccc-000000000001', folder: null });
  assert.deepEqual(poolChoice('cwd:/work/a', folders), { value: 'cwd:/work/a', session: null, folder: '/work/a' });
  assert.deepEqual(poolChoice('cwd:/work/a', []), { value: '', session: null, folder: null }, 'the offer went (the switch off, the handler gone): nothing picked');
  assert.deepEqual(poolChoice('cwd:/work/c', folders), { value: '', session: null, folder: null });
  for (const none of ['', undefined, null]) assert.deepEqual(poolChoice(none, folders), { value: '', session: null, folder: null });
});

test('reopenOffer: a closed session\'s deck offers the link only with the switch on and the tower\'s leave — else why, as one short word, or nothing (D80)', async () => {
  const { reopenOffer } = await import('../../web/js/deck.js');
  const LAUNCH = { local: true, platform: 'linux', handler: 'registered', off: false };
  const closed = { ...S('your_turn', 'turn_done', { alive: false }), id: '11111111-aaaa-4bbb-8ccc-000000000001', cwd: '/work/app' };
  const on = { sameComputer: true, platform: 'linux' };
  const offer = reopenOffer(closed, LAUNCH, on);
  assert.equal(offer.url, 'claude-cli://open?cwd=%2Fwork%2Fapp&q=%2Fresume%2011111111-aaaa-4bbb-8ccc-000000000001');
  assert.equal(offer.doubt, false);
  assert.equal(reopenOffer(closed, { ...LAUNCH, handler: 'unknown' }, on).doubt, true, 'a handler not known: the link, said with doubt');
  assert.equal(reopenOffer(closed, LAUNCH, { platform: 'linux' }), null, 'the switch off (the default): nothing at all');
  assert.equal(reopenOffer(closed, undefined, on), null, 'a tower that says nothing of launching (a snapshot, an older one): nothing');
  assert.equal(reopenOffer({ ...closed, alive: true }, LAUNCH, on), null, 'its terminal is open: the composer says to type there');
  assert.deepEqual(reopenOffer(closed, { ...LAUNCH, off: true }, on), { no: 'launch.why.off' }, 'the switch was on: why the link went');
  // The policy off for a viewer who never turned the switch on — or cannot, the popover has none then: nothing, as any
  // switch off (D80); every closed session saying "cannot open" to every viewer is noise.
  assert.equal(reopenOffer(closed, { ...LAUNCH, off: true }, { platform: 'linux' }), null);
  assert.equal(reopenOffer(closed, { ...LAUNCH, off: true, local: false }, { platform: 'linux' }), null, 'a phone over ssh -L too');
  assert.deepEqual(reopenOffer(closed, { ...LAUNCH, local: false }, on), { no: 'launch.why.remote' });
  assert.deepEqual(reopenOffer(closed, LAUNCH, { sameComputer: true, platform: 'win32' }), { no: 'launch.why.remote' });
  assert.deepEqual(reopenOffer(closed, { ...LAUNCH, handler: 'missing' }, on), { no: 'launch.why.missing' });
  assert.deepEqual(reopenOffer(closed, { ...LAUNCH, handler: 'disabled' }, on), { no: 'launch.why.disabled' });
  assert.deepEqual(reopenOffer({ ...closed, headless: true }, LAUNCH, on), { no: 'launch.why.headless' });
  assert.deepEqual(reopenOffer({ ...closed, entrypoint: 'remote' }, LAUNCH, on), { no: 'launch.why.app' });
  assert.deepEqual(reopenOffer({ ...closed, cwd: '\\\\srv\\share' }, LAUNCH, on), { no: 'launch.cwd.unc' });
  assert.deepEqual(reopenOffer({ ...closed, resume: { cwd: '/work/kept' } }, LAUNCH, on).url.includes('%2Fwork%2Fkept'), true, 'the resume folder the detail names');
});

test('holdForReopen: the clipboard is written in the click itself, before anything is awaited; the words become a held item marked copied, and leave the field', async () => {
  const { seedCompose, holdForReopen } = await import('../../web/js/notes.js');
  const id = 'reopen-1';
  const order = [];
  const calls = [];
  // Node has a navigator of its own (a getter): put the page's in its place for this test, and give it back after.
  const navWas = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNav = (value) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  setNav({ clipboard: { writeText: (text) => { order.push(['clipboard', text]); return Promise.resolve(); } } });
  const was = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    order.push(['fetch', url]);
    calls.push([init.method, url, JSON.parse(init.body ?? '{}')]);
    const item = { id: 'h1', rev: 1, status: 'pending', when: 'hold' };
    return { ok: true, status: 200, json: async () => item };
  };
  try {
    seedCompose(id, '배포 전 확인 사항을 넣어줘');
    const done = holdForReopen(id);
    assert.deepEqual(order[0], ['clipboard', '배포 전 확인 사항을 넣어줘'], 'written first, before anything is awaited: the protocol dialog takes the focus next');
    assert.equal(await done, 'copied');
    assert.deepEqual(calls, [
      ['POST', `api/sessions/${id}/directives`, { text: '배포 전 확인 사항을 넣어줘', when: 'hold' }],
      ['POST', `api/sessions/${id}/directives/h1/copied`, { rev: 1 }],
    ]);
    assert.equal(await holdForReopen(id), 'none', 'the field is empty now: nothing more is held');
    // The clipboard refused: the words are still held (the human copies them later), not marked copied.
    seedCompose(id, '두 번째');
    setNav({ clipboard: { writeText: () => Promise.reject(new Error('not focused')) } });
    calls.length = 0;
    assert.equal(await holdForReopen(id), 'unclipped');
    assert.deepEqual(calls.map(([m, u]) => [m, u]), [['POST', `api/sessions/${id}/directives`]]);
  } finally {
    globalThis.fetch = was;
    if (navWas) Object.defineProperty(globalThis, 'navigator', navWas); else delete globalThis.navigator;
  }
});
