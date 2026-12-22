// The band's words for the kinds answered from the tower (D91), without a browser: what the countdown's title says comes
// when it runs out (F2), what a late decision is told of how its request was settled — by the withdrawal's note and for a
// headless session's request, as the tower's 409 carries them (F3, the ENDED and 409 contracts, C4, C5) —, what a card says
// while its whole record is on its way (V3C-2), what a headless question card says it sends (F6), the line on the now-items
// that go right after an answer (K11), and the band's name as a landmark (V3C-8). Every key from an explicit map (C7), in
// Korean and English alike. The browser globals the page's modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };

const { settledWords, clockTitle, waitKey, questionDoes, queuedLine, dockWords, goneHead, sameDecision } = await import('../../web/js/approvals.js');
const { setLang, t } = await import('../../web/js/i18n.js');

const KINDS = ['gate', 'question', 'plan', 'permission'];
const LANGS = ['ko', 'en'];
/** Whether the interface has words for `key` in the language now set (t() gives the key back when it has none). */
const has = (key) => t(key) !== key;

test('the countdown\'s title says what comes when it runs out, by kind and headless (F2): the permission prompt for a permission check and the gate, the question for a question, the plan approval for a plan — and no terminal for a headless session', () => {
  for (const lang of LANGS) {
    setLang(lang);
    assert.equal(clockTitle('gate', false), 'pg.ap.deadline', 'the gate\'s, as it always was');
    assert.equal(clockTitle('permission', false), 'pg.ap.deadline');
    assert.equal(clockTitle('question', false), 'ans.deadline.question');
    assert.equal(clockTitle('plan', false), 'ans.deadline.plan');
    for (const kind of ['question', 'plan']) assert.equal(clockTitle(kind, true), 'ans.deadline.headless', `${kind}, headless: unanswered here, Claude Code's usual way`);
    for (const kind of ['permission', 'gate']) assert.equal(clockTitle(kind, true), 'ans.deadline.headlessDenied', `${kind}, headless: a denial`);
    assert.equal(clockTitle('elicitation', false), 'pg.ap.deadline', 'a kind with no words of its own: the gate\'s');
    for (const kind of KINDS) for (const headless of [false, true]) assert.ok(has(clockTitle(kind, headless)), `${lang} ${kind} ${headless}: words`);
    const prompt = t('pg.ap.deadline');
    for (const kind of ['question', 'plan']) assert.notEqual(t(clockTitle(kind, false)), prompt, `${lang} ${kind}: not the permission prompt`);
    for (const kind of KINDS) assert.notEqual(t(clockTitle(kind, true)), prompt, `${lang} ${kind} headless: no terminal's prompt`);
  }
  setLang('en');
  assert.match(t(clockTitle('question', false)), /question/);
  assert.match(t(clockTitle('plan', false)), /plan approval/);
  assert.match(t(clockTitle('permission', true)), /denies/);
  assert.doesNotMatch(t(clockTitle('question', true)), /denies|denied/, 'a headless question is not called a denial (review-answer 8)');
});

test('a late decision is told of a withdrawal by its note (F3, the ENDED contract): answered in the terminal first, or the session\'s turn or process ended before an answer — a timeout or an error keeps the kind\'s own words', () => {
  for (const lang of LANGS) {
    setLang(lang);
    for (const kind of ['question', 'plan', 'permission']) {
      assert.equal(settledWords(kind, { outcome: 'withdrawn', note: 'elsewhere' }), t('approval.was.elsewhere'), `${lang} ${kind}: answered in the terminal first`);
      assert.equal(settledWords(kind, { outcome: 'withdrawn', note: 'ended' }), t('approval.was.ended'), `${lang} ${kind}: ended`);
      assert.equal(settledWords(kind, { outcome: 'withdrawn', note: 'ended', headless: true }), t('approval.was.ended'), `${lang} ${kind}: ended, the same words headless`);
    }
    assert.equal(settledWords('question', { outcome: 'withdrawn', note: 'timeout' }), t('approval.was.withdrawn.question'));
    assert.equal(settledWords('plan', { outcome: 'withdrawn', note: 'error' }), t('approval.was.withdrawn.plan'));
    assert.equal(settledWords('permission', { outcome: 'withdrawn', note: 'timeout' }), t('approval.was.withdrawn'));
    // An older tower's refusal names no note: as before.
    assert.equal(settledWords('question', { outcome: 'withdrawn' }), t('approval.was.withdrawn.question'));
    // The gate's requests are not settled so (the desk's settleElsewhere and the ENDED contract are for the kinds answered from the tower).
    assert.equal(settledWords('gate', { outcome: 'withdrawn', note: 'elsewhere' }), t('approval.was.withdrawn'));
    // A stop's denial is still the stop's (C4), whatever else is said.
    assert.equal(settledWords('permission', { outcome: 'deny', by: 'page', stopped: true, headless: true }), t('approval.was.stopped'));
  }
  setLang('ko');
  assert.equal(t('approval.was.ended'), '답보다 먼저 세션의 턴이나 프로세스가 끝났습니다.', 'the ENDED words (ko)');
  setLang('en');
  assert.equal(t('approval.was.ended'), 'The session\'s turn or process ended before an answer.', 'the ENDED words (en)');
});

test('a headless session\'s request is told without a terminal (F3): not answered here — a permission check, and the gate\'s ask, as a denial; "elsewhere" as Claude Code settling it; a person\'s decision as anywhere', () => {
  for (const lang of LANGS) {
    setLang(lang);
    for (const kind of ['question', 'plan']) {
      const timedOut = settledWords(kind, { outcome: 'withdrawn', note: 'timeout', headless: true });
      assert.equal(timedOut, t('approval.was.headless.unanswered'), `${lang} ${kind}`);
      assert.notEqual(timedOut, settledWords(kind, { outcome: 'withdrawn', note: 'timeout' }), `${lang} ${kind}: not "went back to … in its terminal"`);
      assert.equal(settledWords(kind, { outcome: 'handback', by: 'page', headless: true }), `${t('approval.was.headless.handback')} ${t('pg.ap.by', { by: 'page' })}`);
    }
    assert.equal(settledWords('permission', { outcome: 'withdrawn', note: 'error', headless: true }), t('approval.was.headless.denied'));
    assert.equal(settledWords('permission', { outcome: 'handback', headless: true }), t('approval.was.headless.handbackDenied'));
    assert.equal(settledWords('gate', { outcome: 'withdrawn', note: 'timeout', headless: true }), t('approval.was.headless.denied'), 'the gate\'s ask had nobody to ask');
    for (const kind of ['question', 'plan', 'permission']) {
      assert.equal(settledWords(kind, { outcome: 'withdrawn', note: 'elsewhere', headless: true }), t('approval.was.headless.elsewhere'), `${lang} ${kind}: Claude Code settled it`);
    }
    // A person's decision is said as anywhere: the session being headless changes nothing about it.
    assert.equal(settledWords('question', { outcome: 'answer', by: 'cockpit', headless: true }), `${t('approval.was.answer')} ${t('pg.ap.by', { by: 'cockpit' })}`);
    assert.equal(settledWords('permission', { outcome: 'deny', by: null, headless: true }), t('approval.was.deny'));
    // The interactive handback still names the terminal.
    assert.equal(settledWords('question', { outcome: 'handback' }), t('approval.was.handback'));
    for (const key of ['approval.was.elsewhere', 'approval.was.ended', 'approval.was.headless.elsewhere', 'approval.was.headless.unanswered', 'approval.was.headless.denied', 'approval.was.headless.handback', 'approval.was.headless.handbackDenied']) {
      assert.ok(has(key), `${lang}: ${key}`);
    }
  }
  setLang('en');
  for (const key of ['approval.was.headless.elsewhere', 'approval.was.headless.unanswered', 'approval.was.headless.denied', 'approval.was.headless.handback', 'approval.was.headless.handbackDenied']) {
    assert.doesNotMatch(t(key), /back to the terminal|in its terminal|in the terminal first/, `${key}: no terminal to go back to`);
  }
  assert.doesNotMatch(t('approval.was.headless.unanswered'), /denied/, 'a headless question or plan is not called a denial');
});

test('while its whole record is on its way, or could not be had, each kind says what works meanwhile (V3C-2): only the gate speaks of a command', () => {
  assert.deepEqual(KINDS.map((k) => [waitKey(k, false), waitKey(k, true)]), [
    ['pg.ap.loading', 'pg.ap.failed'], ['ans.wait.question', 'ans.fail.question'], ['ans.wait.plan', 'ans.fail.plan'], ['ans.wait.permission', 'ans.fail.permission'],
  ]);
  for (const lang of LANGS) {
    setLang(lang);
    const back = t('ans.handback');
    for (const kind of ['question', 'plan', 'permission']) {
      assert.ok(has(waitKey(kind, false)), `${lang} ${kind}`);
      const failed = t(waitKey(kind, true), { why: 'why', back });
      assert.ok(failed.includes(back) && failed.includes('why'), `${lang} ${kind}: names the card's own button and why: ${failed}`);
      assert.notEqual(t(waitKey(kind, false)), t('pg.ap.loading'));
    }
    // A headless card's button has its own name, and the line says it.
    assert.ok(t(waitKey('question', true), { why: 'x', back: t('ans.handback.headless') }).includes(t('ans.handback.headless')));
  }
  setLang('en');
  assert.doesNotMatch(t(waitKey('question', true), { why: 'x', back: 'B' }), /denied|command/, 'a question has no deny and no command');
  assert.doesNotMatch(t(waitKey('plan', false)), /command/);
});

test('a headless question card says what sending does without a terminal\'s question (F6); the now-items waiting for the session are said to go at the next hook point after the answer or at the turn\'s end, only when some wait (K11)', () => {
  assert.equal(questionDoes(false), 'ans.q.does');
  assert.equal(questionDoes(true), 'ans.q.does.headless');
  for (const lang of LANGS) {
    setLang(lang);
    assert.ok(has('ans.q.does.headless') && has('ans.q.queued'), lang);
    assert.notEqual(t('ans.q.does.headless'), t('ans.q.does'));
  }
  setLang('en');
  assert.doesNotMatch(t(questionDoes(true)), /terminal/);
  assert.deepEqual(queuedLine({ directivesNow: 2, directivesPending: 5 }), { key: 'ans.q.queued', n: 2 }, 'the now-items alone, never the pending count');
  for (const row of [{ directivesNow: 0, directivesPending: 3 }, { directivesPending: 3 }, null, undefined, { directivesNow: '2' }]) assert.equal(queuedLine(row), null, JSON.stringify(row));
  // The answered call carries no directive (src/hooks/hook.js answer()): they go at the next hook point after it, or at
  // the turn's end — what the compose line beside the card says (dl.now.answer.band).
  assert.equal(t('ans.q.queued', { n: 2 }), '2 directive(s) are waiting and go in at the next hook point after this answer, or at the turn\'s end.');
  setLang('ko');
  assert.equal(t('ans.q.queued', { n: 2 }), '지금 지시 2개가 기다립니다. 답한 뒤 다음 훅 지점이나 턴 끝에 갑니다.');
});

test('the band\'s name as a landmark follows what it holds (V3C-8): the gate\'s while only its requests wait, a mixed band\'s otherwise', () => {
  assert.equal(dockWords([{ id: 'g' }]).label, 'dock.label');
  assert.equal(dockWords([]).label, 'dock.label');
  for (const kind of ['question', 'plan', 'permission']) assert.equal(dockWords([{ id: 'g' }, { id: 'x', kind }]).label, 'dock.label.mixed', kind);
  for (const lang of LANGS) {
    setLang(lang);
    assert.ok(has('dock.label.mixed'), lang);
    assert.notEqual(t('dock.label.mixed'), t('dock.label'));
  }
});

test('how a card that stopped waiting begins (V3C-4, V3C-5): a press that met a settled request was not delivered; one that met its own decision was decided the same way; a card left with what was written on it says it is kept — neither of the last two says "not delivered"', () => {
  assert.deepEqual(['pressed', 'same', 'left', undefined].map(goneHead), ['approval.gone', 'ans.gone.same', 'ans.gone.left', 'approval.gone']);
  for (const lang of LANGS) {
    setLang(lang);
    const notDelivered = t('approval.gone').split(/[.。] ?/)[1];
    for (const key of ['ans.gone.same', 'ans.gone.left']) {
      assert.ok(has(key), `${lang}: ${key}`);
      assert.ok(notDelivered && !t(key).includes(notDelivered), `${lang}: ${key} never says the decision was not delivered: ${t(key)}`);
    }
  }
});

test('a 409 is decided "the same way" only for a decision that is its word alone (NF1): allow, approve, hand back — an answer\'s picks, a rejection\'s feedback, a denial\'s reason or its stopped turn are not in the 409, so a matching word there was not this decision, and the card says it was not delivered', () => {
  for (const decision of ['allow', 'approve', 'handback']) {
    assert.equal(sameDecision(decision, { decision }), true, `${decision}: the word is the whole decision`);
    assert.equal(sameDecision(decision, { decision, stopped: true }), false, `${decision}: a stop's is never the person's`);
  }
  for (const decision of ['answer', 'reject', 'deny']) assert.equal(sameDecision(decision, { decision }), false, `${decision}: what it carried is not in the 409`);
  assert.equal(sameDecision('allow', { decision: 'deny' }), false);
  assert.equal(sameDecision('allow', { decision: 'withdrawn' }), false);
  assert.equal(sameDecision('allow', null), false);
});
