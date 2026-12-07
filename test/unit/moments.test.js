// The human's moments on the page that add no height to the first screen (D80), without a browser: what the briefing's
// subtitle says when the human comes back (the fleet's since, in sinceWords' words, by groups the line can drop from the
// right), and where a waiting session is answered — in its composer, in the delivery hint's place, and at the end of a
// desktop notification. The browser globals the modules bind to at import are stubbed; nothing here renders.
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

const { groupsOf, sinceWords } = await import('../../web/js/words.js');
const { briefSub } = await import('../../web/js/briefing.js');
const { waitingKey } = await import('../../web/js/notes.js');
const { notifyBody } = await import('../../web/js/notify.js');
const { setLang, t, langKeys } = await import('../../web/js/i18n.js');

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
  assert.deepEqual(groups.map(text), ['세션 3개에서', '끝난 워크플로 3 (실패 1)', '푸시 2', 'PR 1', '바뀐 파일 17', '자동 턴 3 (✓1 ⚙2)', '압축 1']);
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

test('the words of where a session is answered: in both languages, never that a directive goes after the answer', () => {
  const keys = ['cli', 'cli.if', 'remote', 'remote.if', 'other', 'other.if', 'headless', 'approval'].map((k) => `compose.waiting.${k}`);
  const { ko, en } = langKeys();
  for (const key of [...keys, 'nf.answer']) assert.ok(ko.includes(key) && en.includes(key), `${key} in both languages`);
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
  }
  setLang('ko');
  assert.equal(t('nf.answer'), '답은 그 세션에서');
});
