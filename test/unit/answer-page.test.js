// The page's side of answering from the tower (D91, D92), without a browser: the band's four kinds of card and what they
// say — how a request that stopped waiting was settled, by kind and by a stop (C4, C10; W2 words F9), the picks a question
// card sends, the head of the band and of a folded first request —, what is caught on the rail, where the composer says a
// waiting session is answered (C8), the connection sheet's line on answering (C23), the alarms of a tower file another
// process wrote and of an answer the tower did not give (D92), the notification of a request waiting at the band (C6,
// C22), the ledger's permission checks and answers given at the tower, and the decision the page sends. The server's
// shapes — a head's and a whole record's `kind`, `text`, `questions`, the rows' `answering`, the health's `answer`, the
// alarms' fields — are taken as design-answer §5 names them (the server package of this wave builds them). The browser
// globals the page's modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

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

const { settledWords, kindOf, dockWords, picksOf, notShownKey, wholeOf, headWords } = await import('../../web/js/approvals.js');
const { pendingOf, pendingWhat, gaveBackHead, gaveBackWhy } = await import('../../web/js/pending.js');
const { waitingKey, composeLine, answerPolicyIs } = await import('../../web/js/notes.js');
const { alarmWords, answerFacts } = await import('../../web/js/clients.js');
const { notifyBody, notifyOptions, freshNeeds } = await import('../../web/js/notify.js');
const { ledgerOutcome, kindWord, inTurnDecisions } = await import('../../web/js/flow.js');
const { api } = await import('../../web/js/api.js');
const { setLang, t } = await import('../../web/js/i18n.js');
const answer = await import('../../web/js/strings/answer.js');
const notes = await import('../../web/js/strings/notes.js');

const NOW = Date.parse('2026-12-13T10:00:00Z');
const SID = 'd0000000-0000-4000-8000-000000000001';
/** A session as the lite detail or a row carries it: hooked, its status, and what else a case gives. */
const S = (state, reason, o = {}) => ({ id: SID, hooked: true, status: { state, reason, basis: 'observed', since: NOW - 60_000 }, entrypoint: 'cli', ...o });
const QUESTIONS = [
  { question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red' }, { label: 'Blue', description: 'the sea' }] },
  { question: 'Which checks?', header: 'Checks', multiSelect: true, options: [{ label: 'lint' }, { label: 'test' }, { label: 'build' }] },
];

// ── the band ─────────────────────────────────────────────────────────────────────────────────────

test('a request\'s kind: question, plan and permission as the tower names them; a gate request and an older tower\'s head (no kind) are the gate', () => {
  for (const k of ['question', 'plan', 'permission', 'gate']) assert.equal(kindOf({ kind: k }), k);
  assert.equal(kindOf({}), 'gate', 'an older tower names none: its requests are the gate\'s');
  assert.equal(kindOf({ kind: 'elicitation' }), null, 'a kind this page does not know is none of the four: it is not drawn as a card that decides');
  assert.equal(kindOf(null), null);
});

test('how a request that stopped waiting was settled, by its kind (C10): every outcome from an explicit map, a stop\'s denial said as a stop with no "by" (C4, W2 words F9)', () => {
  setLang('ko');
  const by = (s) => `${s}`;
  // The gate, as before.
  assert.equal(settledWords('gate', { outcome: 'deny', by: 'cockpit' }), `${t('approval.was.deny')} ${t('pg.ap.by', { by: 'cockpit' })}`);
  assert.equal(settledWords('gate', { outcome: 'allow', by: null }), t('approval.was.allow'));
  assert.equal(settledWords('gate', { outcome: 'withdrawn', by: null }), t('approval.was.withdrawn'));
  assert.equal(settledWords('gate', { outcome: 'expired', by: null }), '', 'an outcome with no words says nothing more');
  assert.equal(settledWords('gate', { outcome: null, by: null }), '');
  // A stop denied it (armStop: deny, stopped): the stop's words, never a person's denial.
  for (const kind of ['gate', 'question', 'plan', 'permission']) {
    const said = settledWords(kind, { outcome: 'deny', by: 'page', stopped: true });
    assert.equal(said, t('approval.was.stopped'), `${kind}: a stop's denial`);
    assert.ok(!said.includes(t('approval.was.deny')) && !said.includes(by('page')), `${kind}: neither "denied" nor who asked for the stop`);
  }
  // The new kinds, each its own words.
  assert.equal(settledWords('question', { outcome: 'answer', by: 'page' }), `${t('approval.was.answer')} ${t('pg.ap.by', { by: 'page' })}`);
  assert.equal(settledWords('question', { outcome: 'handback', by: null }), t('approval.was.handback'));
  assert.equal(settledWords('question', { outcome: 'withdrawn', by: null }), t('approval.was.withdrawn.question'));
  assert.equal(settledWords('plan', { outcome: 'approve', by: null }), t('approval.was.approve'));
  assert.equal(settledWords('plan', { outcome: 'reject', by: null }), t('approval.was.reject'));
  assert.equal(settledWords('plan', { outcome: 'withdrawn', by: null }), t('approval.was.withdrawn.plan'));
  assert.equal(settledWords('permission', { outcome: 'allow', by: null }), t('approval.was.allow'));
  assert.equal(settledWords('permission', { outcome: 'deny', by: null }), t('approval.was.deny'));
  assert.equal(settledWords('permission', { outcome: 'withdrawn', by: null }), t('approval.was.withdrawn'), 'a permission check goes back to the terminal\'s permission prompt, as the gate\'s does');
  assert.equal(settledWords('question', { outcome: 'allow', by: null }), '', 'an outcome a kind does not have says nothing');
  assert.notEqual(t('approval.was.withdrawn.question'), t('approval.was.withdrawn'), 'a question does not go back to a permission prompt');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    assert.ok(!/{by}|{kind}/.test(t('approval.was.stopped')), `${lang}: the stop's words name nobody`);
  }
  setLang('ko');
});

test('an allow on less than the whole is refused in the words of its kind (err.code.not_shown by an explicit map, C10)', () => {
  assert.equal(notShownKey('gate'), 'err.code.not_shown');
  assert.equal(notShownKey('question'), 'err.code.not_shown.question');
  assert.equal(notShownKey('plan'), 'err.code.not_shown.plan');
  assert.equal(notShownKey('permission'), 'err.code.not_shown.permission');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const words = ['question', 'plan', 'permission'].map((k) => t(notShownKey(k)));
    assert.equal(new Set([...words, t('err.code.not_shown')]).size, 4, `${lang}: four sentences`);
  }
  setLang('ko');
});

test('the head of the band: the gate\'s words while only the gate waits; with any new kind, the words for a mixed band', () => {
  // (The band's name as a landmark, `label`, follows the same rule: test/unit/band-words.test.js, V3C-8.)
  const head = (approvals) => { const { title, live } = dockWords(approvals); return { title, live }; };
  assert.deepEqual(head([{ id: 'a' }, { id: 'b', kind: 'gate' }]), { title: 'dock.h', live: 'dock.live' });
  assert.deepEqual(head([{ id: 'a' }, { id: 'b', kind: 'question' }]), { title: 'dock.h.mixed', live: 'dock.live.mixed' });
  assert.deepEqual(head([{ id: 'b', kind: 'permission' }]), { title: 'dock.h.mixed', live: 'dock.live.mixed' });
  assert.deepEqual(head([]), { title: 'dock.h', live: 'dock.live' });
});

test('a folded band\'s first request: a question by its card\'s title and its head, a plan by its title, a permission check by its tool and head (drawn as a command), the gate as before', () => {
  setLang('ko');
  assert.deepEqual(headWords({ kind: 'question', head: '[Colour] Which colour?' }), { label: t('ans.q.h'), text: '[Colour] Which colour?', command: false });
  assert.deepEqual(headWords({ kind: 'plan', head: '# Plan\nstep 1' }), { label: t('ans.plan.h'), text: '# Plan\nstep 1', command: false });
  assert.deepEqual(headWords({ kind: 'permission', tool: 'Write', head: '{"file_path":"/x"}' }), { label: 'Write', text: '{"file_path":"/x"}', command: true });
  assert.deepEqual(headWords({ head: 'git push --force' }), { label: null, text: 'git push --force', command: true });
});

test('a whole record is one of its kind: a command for the gate, the text for a plan or a permission check, the questions and their text for a question', () => {
  assert.ok(wholeOf({ command: 'ls' }, 'gate'));
  assert.ok(!wholeOf({ text: 'ls' }, 'gate'));
  assert.ok(wholeOf({ text: 'x' }, 'permission'));
  assert.ok(wholeOf({ text: '# plan' }, 'plan'));
  assert.ok(!wholeOf({ command: 'x' }, 'plan'), 'a plan is never drawn from a command field');
  assert.ok(wholeOf({ text: 'q', questions: QUESTIONS }, 'question'));
  assert.ok(!wholeOf({ text: 'q' }, 'question'), 'no questions: nothing to choose from');
  assert.ok(!wholeOf(null, 'gate'));
});

test('a question card\'s picks: none until every question is answered; one choice for a single question, any for a multiple one; options in their own order, whatever order they were pressed; the other text trimmed, and an empty one no answer', () => {
  const choice = (options, other = null) => ({ options, other });
  assert.equal(picksOf(QUESTIONS, []), null, 'nothing chosen');
  assert.equal(picksOf(QUESTIONS, [choice([1])]), null, 'the second question has no answer yet');
  assert.deepEqual(picksOf(QUESTIONS, [choice([1]), choice([2, 0])]), [{ options: [1], other: null }, { options: [0, 2], other: null }]);
  assert.deepEqual(picksOf(QUESTIONS, [choice([], '  green '), choice([0], ' e2e ')]), [{ options: [], other: 'green' }, { options: [0], other: 'e2e' }]);
  assert.equal(picksOf(QUESTIONS, [choice([], '   '), choice([0])]), null, 'an other chosen with nothing written is no answer');
  assert.equal(picksOf(QUESTIONS, [choice([0], 'and this'), choice([0])]), null, 'a single question takes one answer: a label or the other text, not both');
  assert.equal(picksOf(QUESTIONS, [choice([0, 1]), choice([0])]), null, 'nor two labels');
  assert.equal(picksOf(QUESTIONS, [choice([5]), choice([0])]), null, 'an option that is not there is no answer');
  assert.equal(picksOf(QUESTIONS, [choice([0]), choice([], 'x'.repeat(2001))]), null, 'an other text past 2,000 characters is not sent');
  assert.equal(picksOf([], []), null, 'no questions, nothing to send');
});

// ── the rail and the trace ───────────────────────────────────────────────────────────────────────

test('what went back to the terminal is named by its kind (C10): a question, a plan, a permission check; headless wins with its denial (H8); the gate\'s words as before', () => {
  setLang('ko');
  assert.equal(gaveBackHead({ why: 'timeout', kind: 'question' }), t('pg.gaveBack.h.question'));
  assert.equal(gaveBackHead({ why: 'handback', kind: 'plan' }), t('pg.gaveBack.h.plan'));
  assert.equal(gaveBackHead({ why: 'elsewhere', kind: 'permission' }), t('pg.gaveBack.h.permission'));
  assert.equal(gaveBackHead({ why: 'timeout', kind: 'gate' }), t('pg.gaveBack.h'));
  assert.equal(gaveBackHead({ why: 'timeout' }), t('pg.gaveBack.h'), 'no kind: the gate\'s');
  assert.equal(gaveBackHead({ why: 'passed', kind: 'gate' }), t('pg.passed.h'));
  assert.equal(gaveBackHead('timeout'), t('pg.gaveBack.h'), 'the old call, a reason alone');
  assert.equal(gaveBackHead({ why: 'handback', kind: 'permission', headless: true }), t('pg.gaveBack.h.headless'), 'a permission check, headless: no terminal to go back to, and unanswered it is a denial (GROUND-TRUTH §3)');
  assert.equal(gaveBackWhy('handback'), t('pg.gaveBack.handback'));
  assert.equal(gaveBackWhy('elsewhere'), t('pg.gaveBack.elsewhere'));
});

test('headless, a request not answered at the tower never says it went back to a terminal, and a question or a plan is never called a denial (undocumented, review-answer 8): the band\'s trace, the rail\'s item and the ledger in one voice', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const back = [t('pg.gaveBack.handback'), t('pg.gaveBack.h'), t('pg.gaveBack.h.question'), t('pg.gaveBack.h.plan'), t('pg.gaveBack.h.permission'), t('flow.ap.handback'), t('pg.pending.gaveBack', { why: '' }).split(' — ')[0]];
    const denial = [t('pg.gaveBack.h.headless'), t('pg.pending.gaveBack.headless', { why: '' }).split(' — ')[0], t('flow.ap.withdrawn.headless')];
    for (const kind of ['question', 'plan', 'permission']) {
      for (const why of ['handback', 'timeout', 'unwatched']) {
        // The band's trace: its head and its reason, as GaveBack draws them.
        const trace = `${gaveBackHead({ why, kind, headless: true })} · ${gaveBackWhy(why, { headless: true })}`;
        // The rail's item, as pendingOf gives it for a headless session.
        const d = { id: SID, lastTs: NOW - 1000, headless: true, directives: [], approvalsDecided: [{ id: `${kind}-${why}`, kind, decision: why === 'handback' ? 'handback' : 'withdrawn', note: why === 'handback' ? '' : why, head: 'x', decidedAt: NOW - 500 }] };
        const [item] = pendingOf(d, NOW).filter((x) => x.kind === 'gaveBack');
        const rail = pendingWhat(item);
        for (const said of [trace, rail]) {
          for (const w of back) assert.ok(!said.includes(w), `${lang} ${kind} ${why}: "${said}" says it went back to a terminal ("${w}")`);
          if (kind !== 'permission') for (const w of denial) assert.ok(!said.includes(w), `${lang} ${kind} ${why}: "${said}" calls a ${kind} a denial ("${w}")`);
        }
        if (kind === 'permission') assert.ok(trace.startsWith(t('pg.gaveBack.h.headless')), `${lang} ${why}: a permission check unanswered headless was a denial: ${trace}`);
      }
    }
    // Sent back by the human: the reason says they did not answer here, in the trace and on the rail.
    assert.equal(gaveBackWhy('handback', { headless: true }), t('pg.gaveBack.handback.headless'));
    assert.notEqual(t('pg.gaveBack.handback.headless'), t('pg.gaveBack.handback'));
    // The ledger: a permission check not answered here, in a headless session, was denied — not sent to a terminal.
    const perm = { kind: 'approval', apKind: 'permission', outcome: 'handback', text: 'x' };
    assert.equal(ledgerOutcome(perm, true), t('flow.ap.handback.headless'));
    assert.equal(ledgerOutcome(perm, false), t('flow.ap.handback'), 'with a terminal, as before');
    for (const w of back) assert.ok(!ledgerOutcome(perm, true).includes(w), `${lang}: ${ledgerOutcome(perm, true)}`);
  }
  // The gate's headless words as before.
  setLang('ko');
  assert.equal(gaveBackHead({ why: 'timeout', kind: 'gate', headless: true }), t('pg.gaveBack.h.headless'));
  assert.equal(gaveBackHead({ why: 'expired', kind: 'question', headless: true }), t('pg.gaveBack.h.headlessEnded'));
  assert.equal(gaveBackWhy('timeout', { headless: true }), gaveBackWhy('timeout'), 'a reason that is not the human\'s hand-back reads the same');
});

test('the rail\'s "걸려 있는 것" counts a request handed back to the terminal as one given back; only a command or a permission check is drawn as a command — a question or a plan is words', () => {
  setLang('ko');
  const d = { id: SID, lastTs: NOW - 1000, headless: false, directives: [], approvalsDecided: [
    // The gate's decided head names no kind, as the index carries it (src/store/index.js decidedHead).
    { id: 'g1', decision: 'withdrawn', note: 'timeout', head: 'git push', decidedAt: NOW - 5000 },
    { id: 'q1', kind: 'question', decision: 'handback', note: '', head: '[Colour] Which colour?', decidedAt: NOW - 4000 },
    { id: 'p1', kind: 'plan', decision: 'withdrawn', note: 'elsewhere', head: '# Plan', decidedAt: NOW - 3000 },
    { id: 'r1', kind: 'permission', decision: 'expired', note: '', head: '{"file_path":"/x"}', decidedAt: NOW - 2000 },
    { id: 'q2', kind: 'question', decision: 'answer', note: '', head: '[x] y', decidedAt: NOW - 1000 },
    { id: 'o1', decision: 'allow', note: '', head: 'ls', decidedAt: NOW - 1000 },
  ] };
  const items = pendingOf(d, NOW).filter((x) => x.kind === 'gaveBack');
  assert.deepEqual(items.map((x) => [x.key, x.why, x.command, x.of]), [
    ['a:g1', 'timeout', true, 'gate'], ['a:q1', 'handback', false, 'question'], ['a:p1', 'elsewhere', false, 'plan'], ['a:r1', 'expired', true, 'permission'],
  ], 'answered and allowed are not caught; the rest by their kind');
  assert.equal(pendingWhat(items[1]), t('pg.pending.gaveBack', { why: t('pg.gaveBack.handback') }));
  // An older tower's decided requests (no kind) read as the gate's, as before.
  const old = pendingOf({ ...d, approvalsDecided: [{ id: 'z', decision: 'withdrawn', note: 'timeout', head: 'rm -rf x', decidedAt: NOW - 1000 }] }, NOW);
  assert.deepEqual(old.map((x) => [x.kind, x.command, x.of]), [['gaveBack', true, 'gate']]);
});

// ── the composer's line ──────────────────────────────────────────────────────────────────────────

test('the composer\'s line takes the answer policy the page last read: set once from the tower\'s health, the deck draws it without being handed it', () => {
  const d = S('needs_you', 'question');
  answerPolicyIs(null);
  assert.deepEqual(composeLine(d, NOW), { key: 'compose.waiting.cli' });
  answerPolicyIs({ questions: true, plans: false, permissions: false, timeoutSec: 120 });
  assert.deepEqual(composeLine(d, NOW), { key: 'compose.waiting.cli.on' });
  assert.deepEqual(composeLine(S('needs_you', 'question', { answering: { id: 'a', kind: 'question' } }), NOW), { key: 'compose.waiting.band.question' });
  answerPolicyIs({ questions: false });
  assert.deepEqual(composeLine(d, NOW), { key: 'compose.waiting.cli' });
  answerPolicyIs(null);
});

// ── the connection sheet and the alarms ──────────────────────────────────────────────────────────

test('the connection sheet says answering from the tower in one line only while any kind is on (C23, D80), and that questions and plans come to the tower only while the page is watched', () => {
  setLang('ko');
  assert.deepEqual(answerFacts(null), []);
  assert.deepEqual(answerFacts({ answer: { questions: false, plans: false, permissions: false, timeoutSec: 120 } }), [], 'all off: nothing changes, nothing said');
  assert.deepEqual(answerFacts({ gate: { enabled: true }, answer: { questions: true, plans: false, permissions: false, timeoutSec: 120 } }), [
    { key: 'conn.answer', q: t('conn.on'), p: t('conn.off'), r: t('conn.off') }, { key: 'cl.away.answer' },
  ]);
  assert.deepEqual(answerFacts({ gate: { enabled: true, waitForNotified: true }, answer: { questions: false, plans: true, permissions: true, timeoutSec: 120 } }), [
    { key: 'conn.answer', q: t('conn.off'), p: t('conn.on'), r: t('conn.on') }, { key: 'cl.away.answer.notified' },
  ], 'a hidden tab with notifications counts for questions and plans too (C6)');
  assert.deepEqual(answerFacts({ answer: { questions: false, plans: false, permissions: true, timeoutSec: 120 } }), [
    { key: 'conn.answer', q: t('conn.off'), p: t('conn.off'), r: t('conn.on') },
  ], 'permission checks only: they come as approvals do, whoever watches');
  const line = t('conn.answer', answerFacts({ answer: { questions: true, plans: false, permissions: false, timeoutSec: 120 } })[0]);
  assert.ok(!/{[qpr]}/.test(line), line);
});

test('the alarms of answering (D92) say their facts: another process\'s pid and port for a tower file it wrote, the kind of an answer the tower did not give — from explicit maps; the door\'s alarms as before', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const file = alarmWords({ what: 'tower_file', pid: 4242, port: 51234, at: NOW });
    assert.ok(file.includes('4242') && file.includes('51234'), `${lang}: ${file}`);
    assert.ok(!/{\w+}/.test(file), `${lang}: every placeholder filled: ${file}`);
    for (const kind of ['question', 'plan', 'permission']) {
      const said = alarmWords({ what: 'foreign_answer', sessionId: SID, kind, at: NOW });
      assert.ok(said.includes(t(`ans.kind.${kind}`)), `${lang} ${kind}: ${said}`);
      assert.ok(!said.includes(t('pg.alarm.kind.other')) && !/{\w+}/.test(said), `${lang} ${kind}: never a client's kind, never a placeholder: ${said}`);
    }
    const unknown = alarmWords({ what: 'foreign_answer', kind: 'nonsense' });
    assert.ok(!/{\w+}/.test(unknown) && !unknown.includes('nonsense'), `${lang}: a kind not known claims none: ${unknown}`);
    assert.equal(alarmWords({ what: 'rotated', by: 'page' }), t('auth.alarm.rotated', { by: 'page' }), `${lang}: the door's own as before`);
    assert.equal(alarmWords({ what: 'ticket_used', kind: 'page', first: { peer: 'a' }, again: { peer: 'b' }, times: 2 }),
      t('auth.alarm.ticket_used', { kind: t('pg.alarm.kind.page'), first: 'a', again: 'b', n: 2, by: '?' }));
    assert.equal(alarmWords({ what: 'something_new' }), t('pg.alarm.other'));
  }
  setLang('ko');
});

// ── the notification ─────────────────────────────────────────────────────────────────────────────

test('a request waiting at the band is notified as waiting in the tower, with how long it waits there (nf.answer.request, C6); options keep the words (C22); a need not at the band keeps its tail', () => {
  setLang('ko');
  const answerOn = { questions: true, plans: true, permissions: true, timeoutSec: 90 };
  for (const kind of ['question', 'plan', 'permission']) {
    const s = { id: SID, label: '결제', answering: { id: 'r', kind }, status: { since: NOW } };
    const body = notifyBody({ code: kind }, s, { answer: answerOn });
    assert.equal(body, t('nf.answer.request', { who: '결제', what: t(`ans.kind.${kind}`), s: 90 }), kind);
    assert.equal(notifyOptions({ code: kind }, s, null, 'http://127.0.0.1:1/', { answer: answerOn }).body, body, `${kind}: the options say the body's words`);
    assert.equal(notifyBody({ code: 'approval' }, s, { answer: answerOn }), body, `${kind}: a row that says approval while the band holds the request`);
  }
  // Not at the band: where it is answered, as before.
  assert.equal(notifyBody({ code: 'question' }, { id: SID, answering: null }, { answer: answerOn }), `${t('sig.question')} · ${t('nf.answer')}`);
  // At the band but no time known (a health without answer): the signal's words, no tail that could be untrue.
  assert.equal(notifyBody({ code: 'question' }, { id: SID, answering: { id: 'r', kind: 'question' } }, {}), t('sig.question'));
  assert.ok(!/{\w+}/.test(t('nf.answer.request', { who: 'x', what: 'y', s: 1 })));
});

test('a question whose band request reaches the board an overview after the question itself is told again, in the tower\'s words (C6): the request at the band is part of what is new; with answering off, as before', () => {
  setLang('ko');
  const answerOn = { questions: true, plans: true, permissions: true, timeoutSec: 120 };
  const row = (answering) => ({ id: SID, label: '결제', attention: [{ code: 'question', level: 3 }], ...(answering === undefined ? {} : { answering }) });
  const first = freshNeeds(null, [{ id: SID, label: '결제', attention: [] }]);
  // The transcript shows the question first; the desk's record of the request at the band comes one overview later.
  const asked = freshNeeds(first.seen, [row(null)]);
  assert.equal(asked.fresh.length, 1);
  assert.equal(notifyBody(asked.fresh[0].a, asked.fresh[0].s, { answer: answerOn }), `${t('sig.question')} · ${t('nf.answer')}`);
  const held = freshNeeds(asked.seen, [row({ id: 'ans-q1', kind: 'question' })]);
  assert.equal(held.fresh.length, 1, 'the request at the band is new: told again (the same tag replaces the older notification)');
  assert.equal(notifyBody(held.fresh[0].a, held.fresh[0].s, { answer: answerOn }), t('nf.answer.request', { who: '결제', what: t('ans.kind.question'), s: 120 }));
  assert.equal(freshNeeds(held.seen, [row({ id: 'ans-q1', kind: 'question' })]).fresh.length, 0, 'once');
  // Answering off: no row carries `answering`, and a need is new once, as before.
  const off = freshNeeds(freshNeeds(first.seen, [row(undefined)]).seen, [row(undefined)]);
  assert.equal(off.fresh.length, 0);
  assert.deepEqual([...freshNeeds(null, [row(undefined)]).seen], [`${SID}:question`], 'the key of a need with nothing at the band, as it was');
});

// ── the ledger ───────────────────────────────────────────────────────────────────────────────────

test('the ledger: a permission check is named as one, with its outcome — allowed, denied or sent back to the terminal; a question or a plan decided at the tower says so (via tower, the flow core\'s mark); everything else as before', () => {
  setLang('ko');
  const perm = (outcome) => ({ kind: 'approval', apKind: 'permission', outcome, text: 'x' });
  assert.equal(kindWord(perm('allow')), t('flow.kind.d.permission'));
  assert.equal(kindWord({ kind: 'approval', outcome: 'allow' }), t('flow.kind.d.approval'));
  assert.equal(kindWord({ kind: 'question' }), t('flow.kind.d.question'));
  assert.equal(ledgerOutcome(perm('allow')), t('flow.ap.allow'));
  assert.equal(ledgerOutcome(perm('deny')), t('flow.ap.deny'));
  assert.equal(ledgerOutcome(perm('handback')), t('flow.ap.handback'));
  assert.equal(ledgerOutcome({ kind: 'question', outcome: 'answered', via: 'tower' }), t('flow.ap.answer'));
  assert.equal(ledgerOutcome({ kind: 'plan', outcome: 'approved', via: 'tower' }), t('flow.ap.approve'));
  assert.equal(ledgerOutcome({ kind: 'plan', outcome: 'rejected', via: 'tower' }), t('flow.ap.reject'));
  assert.equal(ledgerOutcome({ kind: 'question', outcome: 'answered' }), t('flow.out.answered'), 'answered in the terminal: as before');
  for (const [lang, failed, notRun] of [['en', 'failed', 'did not run'], ['ko', '실패함', '실행되지 않음']]) {
    setLang(lang);
    for (const kind of ['question', 'plan']) for (const via of [undefined, 'tower']) {
      assert.equal(ledgerOutcome({ kind, outcome: 'failed', via }), failed, 'the call failed by itself: nobody refused it');
      assert.equal(ledgerOutcome({ kind, outcome: 'notRun', via }), notRun, 'the call was sent back unrun');
    }
  }
  assert.match(inTurnDecisions([{ kind: 'question', outcome: 'failed', text: 'x' }]), /실패함/);
  assert.equal(ledgerOutcome({ kind: 'question', outcome: 'open', via: 'tower' }), t('flow.out.open'), 'an outcome the tower did not give keeps the transcript\'s words');
  assert.equal(inTurnDecisions([perm('handback')]), `${t('flow.kind.d.permission')} · ${t('flow.ap.handback')}`);
});

// ── what the page sends ──────────────────────────────────────────────────────────────────────────

test('a decision goes to the tower as before, with a question\'s picks and a permission denial\'s interrupt only where given', async () => {
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({}) }; };
  globalThis.document.activeElement = null;
  await api.decide('a1', 'allow', '', 12);
  await api.decide('a2', 'answer', '', 40, { picks: [{ options: [1], other: null }] });
  await api.decide('a3', 'deny', 'no', 9, { interrupt: true });
  await api.decide('a4', 'deny', 'no', 9, { interrupt: false });
  assert.deepEqual(sent.map((x) => [x.url, x.body]), [
    ['api/approvals/a1', { decision: 'allow', note: '', shownLength: 12 }],
    ['api/approvals/a2', { decision: 'answer', note: '', shownLength: 40, picks: [{ options: [1], other: null }] }],
    ['api/approvals/a3', { decision: 'deny', note: 'no', shownLength: 9, interrupt: true }],
    ['api/approvals/a4', { decision: 'deny', note: 'no', shownLength: 9 }],
  ]);
});

test('a refusal that says a stop settled the request carries it (ApiError.stopped)', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 409, statusText: 'Conflict', json: async () => ({ error: 'not pending', code: 'not_pending', decision: 'deny', decidedBy: 'page', stopped: true }) });
  await assert.rejects(api.decide('a1', 'allow', '', 1), (e) => e.status === 409 && e.code === 'not_pending' && e.decision === 'deny' && e.stopped === true);
  globalThis.fetch = async () => ({ ok: false, status: 409, statusText: 'Conflict', json: async () => ({ error: 'not pending', code: 'not_pending', decision: 'deny', decidedBy: 'page' }) });
  await assert.rejects(api.decide('a1', 'allow', '', 1), (e) => e.stopped === false);
});

// ── the words ────────────────────────────────────────────────────────────────────────────────────

test('the answer strings mirror Korean in English key for key, and every placeholder of a sentence is in both', () => {
  for (const mod of [answer, notes]) {
    assert.deepEqual(Object.keys(mod.en).sort(), Object.keys(mod.ko).sort());
    const holes = (v) => [...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const k of Object.keys(mod.ko)) assert.deepEqual(holes(mod.en[k]), holes(mod.ko[k]), k);
  }
});
