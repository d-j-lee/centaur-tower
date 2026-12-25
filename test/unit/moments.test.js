// The human's moments on the page that add no height to the first screen (D80), without a browser: what the briefing's
// subtitle says when the human comes back (the fleet's since, in sinceWords' words, by groups the line can drop from the
// right), and where a waiting session is answered — in its composer, in the delivery hint's place, and at the end of a
// desktop notification —; what the briefing says before the human leaves, only when it changes what they do, and what the
// composer says as a turn-end directive goes past the chain. The browser globals the modules bind to at import are
// stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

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

const { groupsOf, sinceWords, unfoundWords } = await import('../../web/js/words.js');
const { briefSub, awayWhy, takenOutLines } = await import('../../web/js/briefing.js');
const { waitingKey, chainNote } = await import('../../web/js/notes.js');
const { awayFacts, leavingFacts } = await import('../../web/js/clients.js');
const { notifyBody } = await import('../../web/js/notify.js');
const { setLang, t, tOr, langKeys } = await import('../../web/js/i18n.js');
const { lockedKeys } = await import('../../web/js/format.js');
const { WAKE_GLYPH } = await import('../../web/js/words.js');

const text = (pieces) => pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
/** A fleet's since (src/core/flow.js fleetSince): every count at none but those given. */
const fleet = (over = {}) => ({
  sessions: 0, turns: { human: 0, auto: { ci_review: 0, monitor: 0, restart: 0, task_done: 0, peer: 0, schedule: 0, other: 0 } }, compactions: 0,
  runsEnded: { completed: 0, failed: 0, killed: 0, lost: 0 }, filesChanged: 0, outbound: { push: 0, pr: 0 }, rateLimited: 0, ...over,
});
const busy = () => fleet({ sessions: 3, runsEnded: { completed: 2, failed: 1, killed: 0, lost: 0 }, outbound: { push: 2, pr: 1 }, filesChanged: 17,
  turns: { human: 0, auto: { ci_review: 1, monitor: 0, restart: 0, task_done: 2, peer: 0, schedule: 0, other: 0 } }, compactions: 1 });

test('groupsOf: words.js\'s words are parted at their separators only, whole groups that join back into the same words', () => {
  setLang('ko');
  const words = sinceWords(busy());
  const groups = groupsOf(words);
  assert.deepEqual(groups.map(text), ['세션 3개에서', '끝난 워크플로 3 (실패 1)', '푸시 명령 2', 'PR 1', '바뀐 파일 17', '자동 턴 3 (✓1 ⚙2)', '압축 1']);
  assert.ok(groups.every((g) => !g.some((p) => p[0] === 'dim' && p[1] === ' · ')), 'no group holds a separator');
  assert.equal(text(groups.flatMap((g, i) => (i ? [['dim', ' · '], ...g] : g))), text(words), 'joined again, they are the same words');
  assert.deepEqual(groupsOf(null), []);
  assert.deepEqual(groupsOf([]), []);
});

test('briefSub: the fleet\'s since, in sinceWords\' groups, replaces the fixed subtitle when anything happened; none says the subtitle', () => {
  setLang('ko');
  assert.deepEqual(briefSub({ fleetSince: busy() }, false), { since: groupsOf(sinceWords(busy())) });
  assert.deepEqual(briefSub({ fleetSince: busy() }, true), { since: groupsOf(sinceWords(busy())) }, 'calm or not: what happened is what the human came back for');
  assert.deepEqual(briefSub({ fleetSince: fleet() }, false), { key: 'brief.sub' }, 'nothing happened: no words that say nothing did');
  assert.deepEqual(briefSub({ fleetSince: fleet() }, true), { key: 'brief.sub.calm' });
  assert.deepEqual(briefSub({}, false), { key: 'brief.sub' }, 'an overview without the fleet\'s since (an older tower) says the subtitle');
  assert.deepEqual(briefSub({ fleetSince: fleet({ filesChanged: 4, sessions: 1 }) }, false).since.map(text), ['세션 1개에서', '바뀐 파일 4']);
  // Nothing in the queue, and something to do all the same: neither a page to work down nor an empty one to come back to.
  assert.deepEqual(briefSub({ fleetSince: fleet() }, false, false), {});
  assert.deepEqual(briefSub({ fleetSince: busy() }, false, false), { since: groupsOf(sinceWords(busy())) }, 'what happened is said there too');
});

/** A session's lite detail as the composer reads it: its state, reason and basis, where it runs, whether it is headless. */
const waiting = (reason, basis = 'observed', o = {}) => ({ status: { state: 'needs_you', reason, basis }, entrypoint: 'cli', headless: false, ...o });

test('waitingKey: a waiting session says where it is answered, by where it runs; an estimate says so first; the tower\'s own approval points up', () => {
  assert.equal(waitingKey(waiting('question')), 'compose.waiting.cli', 'a terminal session: its terminal');
  assert.equal(waitingKey(waiting('permission')), 'compose.waiting.cli');
  assert.equal(waitingKey(waiting('plan', 'observed', { entrypoint: 'remote' })), 'compose.waiting.remote', 'a cloud session: the Claude app it was opened in');
  assert.equal(waitingKey(waiting('question', 'observed', { entrypoint: 'sdk-ts' })), 'compose.waiting.other', 'an app on the SDK: where it was opened');
  assert.equal(waitingKey(waiting('question', 'observed', { entrypoint: undefined })), 'compose.waiting.other', 'not known: where it was opened');
  assert.equal(waitingKey(waiting('question', 'observed', { headless: true, entrypoint: 'sdk-cli' })), 'compose.waiting.headless', 'claude -p: nobody sits at it');
  assert.equal(waitingKey(waiting('maybe_blocked', 'inferred')), 'compose.waiting.cli.if', 'an estimate: "if it is waiting"');
  assert.equal(waitingKey(waiting('waiting', 'inferred', { entrypoint: 'remote' })), 'compose.waiting.remote.if');
  assert.equal(waitingKey(waiting('question', 'inferred', { entrypoint: 'sdk-py' })), 'compose.waiting.other.if');
  assert.equal(waitingKey(waiting('question', 'inferred', { headless: true })), 'compose.waiting.headless', 'headless: nowhere to answer, estimate or not');
  assert.equal(waitingKey(waiting('approval', 'observed', { headless: true })), 'compose.waiting.approval', 'the tower\'s own approval: the band above');
  for (const state of ['working', 'your_turn', 'idle']) assert.equal(waitingKey({ status: { state, reason: 'busy', basis: 'observed' }, entrypoint: 'cli' }), null, `${state}: the delivery hint`);
  assert.equal(waitingKey(null), null);
});

/** A session at the band or in its terminal, as the composer reads it, with answering from the tower (D91) in its row. */
const S = (state, reason, o = {}) => ({ id: 'd0000000-0000-4000-8000-000000000001', hooked: true, status: { state, reason, basis: 'observed' }, entrypoint: 'cli', ...o });

test('waitingKey: a request waiting at the band is answered there, by its kind (C8), before anything else the session waits on', () => {
  for (const kind of ['question', 'plan', 'permission']) {
    assert.equal(waitingKey(S('needs_you', kind, { answering: { id: 'x', kind } })), `compose.waiting.band.${kind}`);
    assert.equal(waitingKey(S('needs_you', 'approval', { answering: { id: 'x', kind } })), `compose.waiting.band.${kind}`, `${kind}: the band, even where the row says approval`);
    // Headless: still at the band, in words that name the card's own button and no terminal for a question or a plan (F1).
    assert.equal(waitingKey(S('needs_you', kind, { headless: true, answering: { id: 'x', kind } })), kind === 'permission' ? 'compose.waiting.band.permission' : `compose.waiting.band.${kind}.headless`,
      `${kind}, headless: still at the band`);
  }
  assert.equal(waitingKey(S('needs_you', 'question', { answering: { id: 'x', kind: 'elicitation' } })), 'compose.waiting.cli', 'a kind the band has no card for: where the session runs');
  assert.equal(waitingKey(S('needs_you', 'question', { answering: null })), 'compose.waiting.cli');
});

test('waitingKey: with answering questions on (the health\'s answer.questions), the composer no longer says the tower answers no question (C8: compose.waiting.*.on); off or unknown, as before', () => {
  const on = { answer: { questions: true, plans: false, permissions: false, timeoutSec: 120 } };
  const cases = [
    [S('needs_you', 'question'), 'compose.waiting.cli'],
    [S('needs_you', 'maybe_blocked', { status: { state: 'needs_you', reason: 'maybe_blocked', basis: 'inferred' } }), 'compose.waiting.cli.if'],
    [S('needs_you', 'plan', { entrypoint: 'remote' }), 'compose.waiting.remote'],
    [S('needs_you', 'waiting', { entrypoint: 'remote', status: { state: 'needs_you', reason: 'waiting', basis: 'inferred' } }), 'compose.waiting.remote.if'],
    [S('needs_you', 'question', { entrypoint: 'sdk-ts' }), 'compose.waiting.other'],
    [S('needs_you', 'question', { entrypoint: 'sdk-py', status: { state: 'needs_you', reason: 'question', basis: 'inferred' } }), 'compose.waiting.other.if'],
    [S('needs_you', 'question', { headless: true }), 'compose.waiting.headless'],
  ];
  for (const [d, key] of cases) {
    assert.equal(waitingKey(d), key, `${key}: as before with no policy`);
    assert.equal(waitingKey(d, { answer: { questions: false } }), key, `${key}: as before with questions off`);
    assert.equal(waitingKey(d, on), `${key}.on`, `${key}: without the tail`);
  }
  assert.equal(waitingKey(S('needs_you', 'approval'), on), 'compose.waiting.approval', 'the tower\'s own approval: the band, as before');
  assert.equal(waitingKey(S('needs_you', 'quota_enter'), on), null);
  // The .on sentences are the old ones less the tail, in both languages.
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const [, key] of cases) {
      assert.ok(!t(`${key}.on`).includes(lang === 'ko' ? '질문에 답하지 않습니다' : 'does not answer questions'), `${lang} ${key}.on: no tail`);
      assert.ok(!t(`${key}.on`).includes(lang === 'ko' ? '관제탑도' : 'the tower does not answer'), `${lang} ${key}.on`);
    }
  }
  setLang('ko');
});

test('the words of where a session is answered: in both languages, never that a directive goes after the answer', () => {
  const keys = ['cli', 'cli.if', 'remote', 'remote.if', 'other', 'other.if', 'headless', 'approval'].map((k) => `compose.waiting.${k}`);
  const { ko, en } = langKeys();
  for (const key of [...keys, 'nf.answer', 'nf.answer.headless']) assert.ok(ko.includes(key) && en.includes(key), `${key} in both languages`);
  setLang('ko');
  assert.ok(t('compose.waiting.cli').startsWith('답은 이 세션의 터미널에서 합니다'));
  assert.ok(t('compose.waiting.remote').includes('Claude 앱'));
  for (const k of ['cli.if', 'remote.if', 'other.if']) assert.ok(t(`compose.waiting.${k}`).startsWith('기다리고 있다면'), k);
  assert.ok(t('compose.waiting.approval').includes('위의 승인 띠에서'));
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const key of keys) assert.doesNotMatch(t(key), /답한 뒤|답하면 .*지시|after you answer|once you answer/i, `${lang} ${key}: a held or next-prompt directive does not go after the answer`);
  }
  setLang('ko');
});

test('notifyBody: a question, a plan, a permission or a wait for input ends with where it is answered; the tower\'s approval does not', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const code of ['question', 'plan', 'permission', 'waiting']) assert.equal(notifyBody({ code, level: 3 }), `${t(`sig.${code}`)} · ${t('nf.answer')}`, `${lang} ${code}`);
    assert.equal(notifyBody({ code: 'approval', level: 3 }), t('sig.approval'), `${lang}: the tower's own approval is decided on the page the notification opens`);
    // A headless session's need: nowhere to answer it, as its composer says (waitingKey) — not "answer it in that session".
    for (const code of ['question', 'plan', 'permission', 'waiting']) assert.equal(notifyBody({ code, level: 3 }, { headless: true }), `${t(`sig.${code}`)} · ${t('nf.answer.headless')}`, `${lang} headless ${code}`);
    assert.equal(notifyBody({ code: 'question', level: 3 }, { headless: false }), `${t('sig.question')} · ${t('nf.answer')}`);
    assert.equal(notifyBody({ code: 'approval', level: 3 }, { headless: true }), t('sig.approval'), `${lang}: a headless session's approval is decided on the page too`);
  }
  setLang('ko');
  assert.equal(t('nf.answer'), '답은 그 세션에서');
});

test('takenOutLines: what of the sessions waits for the human since a restart, counted, with a few sessions named and the number of the rest; nothing where nothing is out', () => {
  const s = (id, takenOut) => ({ id, takenOut });
  assert.deepEqual(takenOutLines([s('a'), s('b', undefined), {}]), []);
  assert.deepEqual(takenOutLines([s('a', { directives: 2, northStar: false }), s('b'), s('c', { directives: 1, northStar: true })]).map((l) => [l.key, l.n, l.named.map((x) => x.id), l.more]),
    [['brief.out.directives', 3, ['a', 'c'], 0], ['brief.out.north.one', 1, ['c'], 0]]);
  assert.deepEqual(takenOutLines([1, 2, 3, 4, 5].map((n) => s(`s${n}`, { directives: n, northStar: false }))).map((l) => [l.key, l.n, l.named.map((x) => x.id), l.more]),
    [['brief.out.directives', 15, ['s1', 's2', 's3'], 2]]);
  // The names that follow are of sessions, and the words say so: one session, or several, whatever the number of directives.
  const said = (...outs) => takenOutLines(outs.map((o, i) => s(`s${i}`, o))).map((l) => t(l.key, { n: l.n }));
  const [two, pin] = [{ directives: 2, northStar: false }, { directives: 0, northStar: true }];
  setLang('ko');
  assert.deepEqual(said(two, pin), ['재시작 뒤로 지시 2개가 세션에 가지 않고 기다립니다. 다시 넣을 세션:', '재시작 뒤로, 고정한 북극성 1개가 세션에 들어가지 않고 기다립니다. 확인할 세션:']);
  assert.deepEqual(said(two, two, pin, pin), ['재시작 뒤로 지시 4개가 세션에 가지 않고 기다립니다. 다시 넣을 세션:', '재시작 뒤로, 고정한 북극성 2개가 세션에 들어가지 않고 기다립니다. 확인할 세션:']);
  assert.equal(t('brief.out.more', { n: 2 }), '외 2개');
  setLang('en');
  assert.deepEqual(said(two, pin), ['Since a restart, 2 directive(s) wait and reach no session. Session to put them back in:', 'Since a restart, 1 pinned north star waits and reaches no session. Session to confirm it in:']);
  assert.deepEqual(said(two, two, pin, pin), ['Since a restart, 4 directive(s) wait and reach no session. Sessions to put them back in:', 'Since a restart, 2 pinned north stars wait and reach no session. Sessions to confirm them in:']);
  assert.equal(t('brief.out.more', { n: 2 }), 'and 2 more');
  setLang('ko');
});

/** A row of the overview as awayWhy reads it. */
const row = (state, headless = false) => ({ status: { state }, headless });
const GATE = { enabled: true, timeoutSec: 120, whenUnwatched: 'ask', approveGrants: false };

test('awayWhy: a line only when it changes what the human does before leaving — the headless session\'s first, one at most', () => {
  const off = { on: false, can: 'default' };
  const on = { on: true, can: 'granted' };
  // A headless session at work or waiting, and a gate that asks the terminal while nobody watches: its approvals end up denied.
  assert.equal(awayWhy({ sessions: [row('working', true)], health: { gate: GATE }, notice: on }), 'headless');
  assert.equal(awayWhy({ sessions: [row('needs_you', true)], health: { gate: GATE }, notice: on }), 'headless');
  assert.equal(awayWhy({ sessions: [row('your_turn', true), row('idle', true)], health: { gate: GATE }, notice: on }), null, 'a headless session that is done asks for nothing');
  assert.equal(awayWhy({ sessions: [row('working')], health: { gate: GATE }, notice: on }), null, 'no headless session');
  assert.equal(awayWhy({ sessions: [row('working', true)], health: { gate: { ...GATE, enabled: false } }, notice: on }), null, 'no gate, no approval');
  assert.equal(awayWhy({ sessions: [row('working', true)], health: { gate: { ...GATE, whenUnwatched: 'pass' } }, notice: on }), null, 'the gate steps aside: Claude Code\'s own permission check decides');
  assert.equal(awayWhy({ sessions: [row('working', true)], health: null, notice: on }), null, 'a policy not known is not said (P4)');
  assert.equal(awayWhy({ sessions: [row('working', true)], health: { roots: [] }, notice: on }), null, 'a snapshot\'s health has no gate');
  // Notifications off while a session waits: a line with the button that turns them on — only where that is still to be
  // decided: the browser was never asked (permission "default"), and the human has not closed the line in this browser.
  assert.equal(awayWhy({ sessions: [row('needs_you')], health: { gate: GATE }, notice: off }), 'notify');
  assert.equal(awayWhy({ sessions: [row('needs_you')], health: { gate: GATE }, notice: { on: false, can: 'granted' } }), null,
    'allowed, and turned off in this browser: the human chose that here (the connection sheet turns them on again)');
  assert.equal(awayWhy({ sessions: [row('needs_you')], health: { gate: GATE }, notice: { ...off, closed: true } }), null, 'closed in this browser: it stays closed here');
  for (const can of ['none', 'insecure', 'denied']) assert.equal(awayWhy({ sessions: [row('needs_you')], health: null, notice: { on: false, can } }), null, `${can}: the button cannot turn them on (the connection sheet says why)`);
  assert.equal(awayWhy({ sessions: [row('needs_you')], health: null, notice: on }), null);
  assert.equal(awayWhy({ sessions: [row('working'), row('your_turn')], health: null, notice: off }), null, 'nobody waits: nothing to be called for');
  assert.equal(awayWhy({ sessions: [row('needs_you')], health: null, notice: off, live: false }), null, 'a snapshot notifies nothing');
  // Both: the one line is the headless session's — which closing the notifications' line does not close.
  assert.equal(awayWhy({ sessions: [row('needs_you'), row('working', true)], health: { gate: GATE }, notice: off }), 'headless');
  assert.equal(awayWhy({ sessions: [row('working', true)], health: { gate: GATE }, notice: { ...off, closed: true } }), 'headless');
  assert.equal(awayWhy({}), null);
});

test('the briefing\'s lines before leaving fit one line: Korean 60 characters at most, English 90', () => {
  for (const key of ['brief.away.headless', 'brief.away.notify']) {
    setLang('ko');
    assert.ok(t(key) !== key && [...t(key)].length <= 60, `ko ${key}: ${t(key)}`);
    setLang('en');
    assert.ok(t(key) !== key && [...t(key)].length <= 90, `en ${key}: ${t(key)}`);
  }
  setLang('ko');
});

/** A desk item as the lite detail lists it. */
const item = (when, status, o = {}) => ({ id: `${when}-${status}-${o.claimedAt ?? ''}`, when, status, text: 'x', ...o });

test('chainNote: as a turn-end directive goes past the chain, from which one on they go after the next human prompt; off, said so', () => {
  const d = (directives, lastPromptTs = 1000) => ({ directives, lastPromptTs });
  /** The health's `directives` as a tower with turn-end delivery on (`directives.onStop`) says it. */
  const on = (chain) => ({ chain, onStop: true });
  assert.equal(chainNote(d([item('turnEnd', 'pending')]), undefined), null, 'the policy not known (an older tower, a snapshot): nothing is said');
  assert.equal(chainNote(d([item('turnEnd', 'pending')]), { chain: 1 }), null, 'whether turn-end delivery is on not known: nothing is said either');
  assert.equal(chainNote(d([]), on(1)), null, 'the first one is inside the chain');
  assert.deepEqual(chainNote(d([item('turnEnd', 'pending')]), on(1)), { key: 'compose.chain', n: 2, chain: 1 }, 'one waiting: the next is the second');
  assert.deepEqual(chainNote(d([item('turnEnd', 'held', { heldWhy: 'question' })]), on(1)), { key: 'compose.chain', n: 2, chain: 1 }, 'a held one stands first in the queue too');
  assert.deepEqual(chainNote(d([item('turnEnd', 'delivered', { claimedAt: 2000 })]), on(1)), { key: 'compose.chain', n: 2, chain: 1 }, 'one already went out since the human\'s last prompt');
  assert.equal(chainNote(d([item('turnEnd', 'delivered', { claimedAt: 500 })]), on(1)), null, 'one that went out before the last prompt is not counted');
  assert.deepEqual(chainNote(d([item('turnEnd', 'delivered', { claimedAt: 1000 })]), on(1)), { key: 'compose.chain', n: 2, chain: 1 }, 'one that went out at the very time of the last prompt is counted: the chain counts from the prompt on');
  assert.equal(chainNote(d([item('turnEnd', 'delivered', { claimedAt: 999 })]), on(1)), null, 'a moment before it, not');
  assert.equal(chainNote(d([item('turnEnd', 'pending')]), on(2)), null);
  assert.deepEqual(chainNote(d([item('turnEnd', 'pending'), item('turnEnd', 'claimed', { claimedAt: 3000 })]), on(2)), { key: 'compose.chain', n: 3, chain: 2 });
  assert.equal(chainNote(d([item('now', 'pending'), item('hold', 'pending'), item('turnEnd', 'cancelled'), item('turnEnd', 'draft'), item('turnEnd', 'copied')]), on(1)), null,
    'now and hold items, and turn-end items cancelled, drafted back or copied out, take no place in the chain');
  assert.deepEqual(chainNote(d([]), on(0)), { key: 'compose.chain.off' }, 'chain 0: turn-end directives are off and held until the policy changes');
  // directives.onStop false: the hook asks for nothing at a turn end (src/hooks/hook.js Stop), and the desk hands nothing
  // out there either, so no turn-end directive goes, whatever the chain — never "from the second on".
  for (const chain of [0, 1, 3]) {
    assert.deepEqual(chainNote(d([]), { chain, onStop: false }), { key: 'compose.chain.onStop' }, `onStop off, chain ${chain}, nothing queued`);
    assert.deepEqual(chainNote(d([item('turnEnd', 'pending')]), { chain, onStop: false }), { key: 'compose.chain.onStop' }, `onStop off, chain ${chain}, one queued`);
  }
  assert.equal(chainNote(null, on(1)), null);
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    assert.ok(t('compose.chain', { n: 2, chain: 1 }).includes('2') && t('compose.chain', { n: 2, chain: 1 }).includes('1'), lang);
    for (const key of ['compose.chain.off', 'compose.chain.onStop']) assert.ok(t(key) !== key, `${lang} ${key}`);
    assert.ok(t('compose.chain.onStop').includes('directives.onStop'), `${lang}: it names the switch`);
  }
  setLang('ko');
  assert.equal(t('compose.chain', { n: 2, chain: 1 }), '턴 끝 지시는 사람 프롬프트 하나에 1개까지 이어서 갑니다 — 2번째는 그다음 사람 프롬프트 뒤에 갑니다');
});

test('awayFacts: the connection sheet says where an approval goes while nobody watches and how turn-end directives go, as the policy in force says — never a fact the health does not carry', () => {
  const keys = (health) => awayFacts(health).map((f) => (f.n === undefined ? f.key : `${f.key} ${f.n}`));
  const dirs = (o) => ({ chain: 1, onStop: true, ...o });
  assert.deepEqual(keys({ gate: GATE, directives: dirs() }), ['cl.away.ask', 'cl.away.chain 1']);
  assert.deepEqual(keys({ gate: { ...GATE, whenUnwatched: 'pass' }, directives: dirs({ chain: 3 }) }), ['cl.away.pass', 'cl.away.chain 3']);
  assert.deepEqual(keys({ gate: { ...GATE, enabled: false }, directives: dirs({ chain: 0 }) }), ['cl.away.off', 'cl.away.chain.off']);
  assert.deepEqual(keys({ gate: GATE, directives: dirs({ onStop: false }) }), ['cl.away.ask', 'cl.away.onStop.off'], 'turn-end delivery off: none goes, whatever the chain');
  assert.deepEqual(keys({ gate: GATE, directives: dirs({ chain: 0, onStop: false }) }), ['cl.away.ask', 'cl.away.onStop.off']);
  assert.deepEqual(keys({ gate: GATE, directives: { chain: 1 } }), ['cl.away.ask'], 'whether turn-end delivery is on not known: the chain is not said');
  assert.deepEqual(keys({ roots: [] }), [], 'a snapshot\'s health: no gate, no directives');
  assert.deepEqual(keys(null), []);
  const { ko, en } = langKeys();
  for (const key of ['cl.away.ask', 'cl.away.pass', 'cl.away.off', 'cl.away.chain', 'cl.away.chain.off', 'cl.away.onStop.off']) assert.ok(ko.includes(key) && en.includes(key), `${key} in both languages`);
});

test('while hooks cannot find the tower, the page claims no approval and no directive for it: the sheet says that alone, the briefing says nothing of headless approvals, and what is said names what remains and what to look at (state.found)', () => {
  const health = { gate: GATE, directives: { chain: 1, onStop: true }, answer: { questions: true }, northStar: { onCompact: true } };
  const all = leavingFacts(health).map((f) => f.key);
  assert.deepEqual([all.includes('cl.away.ask'), all.includes('cl.away.scope'), all.includes('conn.answer'), all.includes('cl.north.on')], [true, true, true, true], 'found: every fact of the policy in force');
  assert.deepEqual(leavingFacts({ ...health, state: { writable: false, found: true } }).map((f) => f.key), all, 'a write that failed is no loss while hooks find it');
  assert.deepEqual(leavingFacts({ ...health, state: { found: false } }).map((f) => f.key), ['state.notFound', 'state.notFound.gate', 'state.notFound.left']);
  assert.deepEqual(leavingFacts({ roots: [], state: { writable: true, lastError: null } }), [], 'a snapshot\'s');
  const row = { headless: true, status: { state: 'working' } };
  assert.equal(awayWhy({ sessions: [row], health }), 'headless');
  assert.equal(awayWhy({ sessions: [row], health: { ...health, state: { found: false } } }), null, 'the gate asks nothing, so nothing is denied for want of an answer');
  for (const [lang, parts] of [['ko', [/승인 게이트/, /멈춤/, /지시/, /Claude Code 자신의 권한 확인/, /디스크 공간/, /tower\.json/]], ['en', [/approval gate/, /\bstop\b/, /directive/, /Claude Code's own permission prompts/, /disk space/, /tower\.json/]]]) {
    setLang(lang);
    const words = unfoundWords({ found: false }).map((p) => p[1]).join('');
    for (const part of parts) assert.match(words, part);
    for (const state of [{ found: true }, { writable: false }, null, undefined]) assert.equal(unfoundWords(state), null);
  }
  setLang('ko');
});

test('the locked page and the restarted one say how to make a new link once: in the words the refused links say it with, and not again under a refusal that said it', () => {
  const PHRASE = { ko: '관제탑을 띄운 터미널에서 t를 치고 Enter, 화면에 나온 page link 숫자를 치고 Enter', en: 'in the terminal running the tower, type t and Enter, then the digit it shows for a page link and Enter' };
  const times = (text, phrase) => text.split(phrase).length - 1;
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    assert.ok(t('auth.claim.used').includes(PHRASE[lang]), `${lang}: the words the refusals already say`);
    assert.ok(t('err.locked.new').includes(PHRASE[lang]), `${lang} err.locked.new: ${t('err.locked.new')}`);
    // Every 401 line of the page reads err.locked (format.js explain): the way to a new link is the locked page's alone.
    for (const key of ['err.locked', 'err.restarted']) assert.equal(times(t(key), PHRASE[lang]), 0, `${lang} ${key}: ${t(key)}`);
    for (const restarted of [false, true]) {
      for (const claim of [null, 'used', 'expired', 'evicted', 'origin', 'unknown', 'whatever']) {
        const keys = lockedKeys({ restarted, claim });
        assert.equal(keys[0], restarted ? 'err.restarted' : 'err.locked');
        assert.equal(keys.at(-1), 'err.locked.how');
        const refusal = claim ? tOr(`auth.claim.${claim}`, t('auth.claim.unknown')) : '';
        assert.equal(times([refusal, ...keys.map((k) => t(k))].join(' '), PHRASE[lang]), 1, `${lang}, ${restarted ? 'restarted' : 'locked'}, claim ${claim}: said once — ${keys.join(', ')}`);
      }
    }
  }
  setLang('ko');
});

test('while the tower does not answer, the page says both ways out: it comes back by itself if the tower answers again, and a tower started anew needs a new link', () => {
  const BACK = { ko: /다시 응답하면/, en: /answers again/ };
  const ANEW = { ko: /새로 띄웠으면 새 링크가 필요합니다/, en: /started anew, a new link is needed/ };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const key of ['offline.banner', 'offline.held']) {
      assert.match(t(key, { at: '09:00' }), BACK[lang], `${lang} ${key}: ${t(key)}`);
      assert.match(t(key, { at: '09:00' }), ANEW[lang], `${lang} ${key}: ${t(key)}`);
    }
  }
  setLang('ko');
});

test('a page whose token no longer works says what is true whichever it was — the tower restarted, or its token was rotated —, not that it restarted', () => {
  const BOTH = { ko: [/다시 시작/, /토큰이 바뀌/], en: [/restarted/, /rotated/] };
  const SAYS_RESTART = { ko: /^관제탑이 다시 시작되어/, en: /^The tower was restarted/ };
  const NEW_AT_ROTATION = { ko: /바꿀 때/, en: /rotated/ };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const cause of BOTH[lang]) assert.match(t('err.restarted'), cause, `${lang} err.restarted names both: ${t('err.restarted')}`);
    assert.doesNotMatch(t('err.restarted'), SAYS_RESTART[lang], `${lang}: not a restart said as what happened`);
    // the token is new at a start and at a rotation: the line under every locked page says both
    assert.match(t('err.locked.how'), NEW_AT_ROTATION[lang], `${lang} err.locked.how: ${t('err.locked.how')}`);
    // In a cockpit t is another key: the page names the one that opens it there.
    assert.match(t('err.locked.how'), { ko: /^관제 터미널\(cockpit\)이 띄운 관제탑이면 .* o를 /, en: /^If a cockpit started the tower, .* press o/ }[lang]);
  }
  setLang('ko');
});

test('the key sheet\'s guide to the screen: every word in both languages, 검증됨 said as what it is and is not', () => {
  const keys = ['pg.read.h', 'pg.read.zone.needs_you', 'pg.read.zone.working', 'pg.read.zone.your_turn', 'pg.read.zone.idle', 'pg.read.error',
    'pg.read.verified', 'pg.read.term', 'pg.read.term.p', 'pg.read.term.none', 'pg.read.term.boldYellow', 'pg.read.term.boldGreen', 'pg.read.term.dim',
    'pg.read.term.red', 'pg.read.term.bold', 'pg.read.term.yellow', 'pg.read.since', 'pg.read.unread', 'pg.read.context', 'pg.read.wake', 'pg.read.directive'];
  const { ko, en } = langKeys();
  for (const key of keys) assert.ok(ko.includes(key) && en.includes(key), `${key} in both languages`);
  setLang('ko');
  assert.equal(t('pg.read.h'), '화면 읽는 법');
  assert.equal(t('pg.read.verified'), '이 세션의 마지막 변경 뒤 검사가 통과했다는 뜻입니다. 코드가 옳다는 뜻은 아닙니다.');
  assert.equal(t('pg.read.zone.needs_you'), '사람이 답해야 계속할 수 있습니다.', 'GUIDE\'s words for the bay');
  // Whose change: another session's, or one made in an editor, is not seen. The evidence chip's tip says it too.
  for (const [lang, whose] of [['en', /after this session's last change/], ['ko', /이 세션의 마지막 변경 뒤/]]) {
    setLang(lang);
    for (const key of ['pg.read.verified', 'ev.tip']) assert.match(t(key), whose, `${lang} ${key}`);
  }
  // A turn that was cut or that failed is your turn too, and left no report: the guide says of the bay, and of the keys
  // that act on it, no more than holds for every session there.
  for (const [lang, bay, report] of [['en', 'Its turn ended, usually with a report.', /report/i], ['ko', '턴이 끝났습니다. 대개 보고가 있습니다.', /보고/]]) {
    setLang(lang);
    assert.equal(t('pg.read.zone.your_turn'), bay);
    for (const key of ['pg.key.unseen', 'pg.key.seen']) assert.doesNotMatch(t(key), report, `${lang} ${key}`);
  }
  setLang('ko');
});

test('the guide says what the first screen draws beside the words: ✓ and the other wake glyphs are what woke a turn — ✓ not a check that passed —, the dot before a name is not the working ●, the edge line is the context with its figure from 70 %, and plain yellow is not the bold yellow of a session waiting', () => {
  const PASSED = { ko: /통과/, en: /\bpass/i };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    // each glyph is said with the words the flow tab gives the turn it marks (words.js wakeLabel)
    for (const kind of Object.keys(WAKE_GLYPH)) assert.ok(tOr(`turn.wake.${kind}`, null), `${lang}: words for ${kind}`);
    assert.doesNotMatch(t('turn.wake.ci_review'), PASSED[lang], `${lang}: ✓'s own words do not say a check passed`);
    assert.ok(t('pg.read.wake').includes('✓') && PASSED[lang].test(t('pg.read.wake')), `${lang}: the guide says ✓ is not a pass — ${t('pg.read.wake')}`);
    assert.ok(t('pg.read.unread').includes('●') && t('pg.read.unread').includes(t('state.working')), `${lang}: the dot is told from the working ● — ${t('pg.read.unread')}`);
    for (const part of ['3px', '981–1599px', '1200–1599px', '70%']) assert.ok(t('pg.read.context').includes(part), `${lang}: the context line says ${part} — ${t('pg.read.context')}`);
    assert.ok(t('pg.read.since').startsWith(t('since.h')), `${lang}: +n in the words the strip's title says it with — ${t('pg.read.since')}`);
    assert.notEqual(t('pg.read.term.yellow'), t('pg.read.term.boldYellow'));
  }
  setLang('ko');
});
