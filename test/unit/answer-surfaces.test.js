// The page's surfaces outside the band for answering from the tower (D91), without a browser: what the composer says of a
// request waiting at the band in a headless session, the composer's policy as the deck hands it, the notification keys of a
// band request that ended, and the words of an answer request that was withdrawn — on the rail, in the band's trace (the
// rail's words, pending.js) and in the ledger — for a session whose turn or process ended before an answer (note 'ended',
// the ENDED contract) and for a headless session's request settled elsewhere. The records are shaped as the desk keeps them
// (decision 'withdrawn' with its note). The browser globals the page's modules bind to at import are stubbed.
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

const { waitingKey } = await import('../../web/js/notes.js');
const { setLang, t } = await import('../../web/js/i18n.js');

const NOW = Date.parse('2026-12-13T10:00:00Z');
const SID = 'd0000000-0000-4000-8000-000000000001';
/** A session as the lite detail or a row carries it: hooked, its status, and what else a case gives. */
const S = (state, reason, o = {}) => ({ id: SID, hooked: true, status: { state, reason, basis: 'observed', since: NOW - 60_000 }, entrypoint: 'cli', ...o });

for (const lang of ['ko', 'en']) {
  test(`a headless session's question or plan at the band: the composer names the card's own button and no terminal (${lang}, F1)`, () => {
    setLang(lang);
    for (const kind of ['question', 'plan']) {
      const key = waitingKey(S('needs_you', kind, { headless: true, answering: { id: 'x', kind } }));
      assert.equal(key, `compose.waiting.band.${kind}.headless`, kind);
      const said = t(key);
      assert.ok(said.includes(t('ans.handback.headless')), `${kind}: the card's button is quoted: ${said}`);
      assert.ok(!said.includes(t('ans.handback')), `${kind}: not a button the card does not have: ${said}`);
      assert.ok(!/terminal|터미널/i.test(said), `${kind}: a headless session has no terminal: ${said}`);
      // Not headless: the terminal's button, as before.
      assert.equal(waitingKey(S('needs_you', kind, { answering: { id: 'x', kind } })), `compose.waiting.band.${kind}`);
    }
    // A permission check's words name no button and no terminal: the same in a headless session.
    assert.equal(waitingKey(S('needs_you', 'permission', { headless: true, answering: { id: 'x', kind: 'permission' } })), 'compose.waiting.band.permission');
  });
}

test('the composer\'s line takes the answer policy the deck hands it (the tower\'s health), over the one the page last read (K8)', async () => {
  const { composeLine, answerPolicyIs } = await import('../../web/js/notes.js');
  const d = S('needs_you', 'question');
  answerPolicyIs(null);
  assert.deepEqual(composeLine(d, NOW, { answer: { questions: true, plans: false, permissions: false, timeoutSec: 120 } }), { key: 'compose.waiting.cli.on' }, 'handed on: on');
  answerPolicyIs({ questions: true });
  assert.deepEqual(composeLine(d, NOW, { answer: { questions: false } }), { key: 'compose.waiting.cli' }, 'handed off: off, whatever was read before');
  assert.deepEqual(composeLine(d, NOW, { answer: null }), { key: 'compose.waiting.cli' }, 'handed none (a tower whose health has none): as before answering');
  assert.deepEqual(composeLine(d, NOW), { key: 'compose.waiting.cli.on' }, 'handed nothing: the policy the page last read');
  answerPolicyIs(null);
});

test('a band request that ends while the session\'s need stays is not told again as new: the need was already told (K6, P8 N1)', async () => {
  const { freshNeeds } = await import('../../web/js/notify.js');
  const row = (answering) => ({ id: SID, label: '결제', attention: [{ code: 'question', level: 3 }], answering });
  const first = freshNeeds(null, [{ id: SID, label: '결제', attention: [] }]);
  // The question is held at the band from the first overview that shows it: told once, in the tower's words.
  const held = freshNeeds(first.seen, [row({ id: 'ans-q1', kind: 'question' })]);
  assert.equal(held.fresh.length, 1);
  // Answered at the band (or stopped): the row's `answering` is gone before the transcript shows the question answered.
  const ended = freshNeeds(held.seen, [row(null)]);
  assert.equal(ended.fresh.length, 0, 'the need is not new: a hidden tab\'s right notification is not replaced by a stale one');
  // The order the page already told: the question first, its band request an overview later, then the request ending.
  const asked = freshNeeds(first.seen, [row(null)]);
  const late = freshNeeds(asked.seen, [row({ id: 'ans-q2', kind: 'question' })]);
  assert.equal(late.fresh.length, 1, 'a band request that comes late is still new');
  assert.equal(freshNeeds(late.seen, [row(null)]).fresh.length, 0);
  // A new band request for a need already told is new again.
  assert.equal(freshNeeds(ended.seen, [row({ id: 'ans-q3', kind: 'question' })]).fresh.length, 1);
});

// ── an answer request withdrawn because its session's turn or process ended (note 'ended'), and headless 'elsewhere' ──

/** A decided answer request as the desk keeps it and the lite detail carries it. */
const decided = (kind, note, o = {}) => ({ id: `ans-${kind}-${note}`, sessionId: SID, kind, decision: 'withdrawn', note, decidedAt: NOW - 30_000, requestedAt: NOW - 90_000,
  head: kind === 'permission' ? 'rm -rf build' : 'Which colour?', text: kind === 'permission' ? 'rm -rf build' : 'Which colour?', ...o });
/** The contract's words for note 'ended' (ENDED). */
const ENDED_WORDS = { ko: '답보다 먼저 세션의 턴이나 프로세스가 끝났습니다', en: 'the session\'s turn or process ended before an answer' };

for (const lang of ['ko', 'en']) {
  test(`an answer request whose session's turn or process ended first: the rail, the band's trace and the ledger say so, the same in a headless session (${lang}, ENDED)`, async () => {
    setLang(lang);
    const { pendingOf, pendingWhat, gaveBackHead, gaveBackWhy } = await import('../../web/js/pending.js');
    const { ledgerOutcome, inTurnDecisions } = await import('../../web/js/flow.js');
    const { ledgerWords } = await import('../../web/js/ledger.js');
    const { decisionsOf } = await import('../../src/core/flow.js');
    for (const headless of [false, true]) {
      for (const kind of ['question', 'plan', 'permission']) {
        const tag = `${kind}${headless ? ', headless' : ''}`;
        assert.equal(gaveBackWhy('ended', { headless }), ENDED_WORDS[lang], `${tag}: the why`);
        const head = gaveBackHead({ why: 'ended', kind, headless });
        assert.equal(head, t('f.ans.unanswered.h'), `${tag}: the band's head`);
        const d = { id: SID, headless, lastTs: NOW - 60_000, approvalsDecided: [decided(kind, 'ended')] };
        const items = pendingOf(d, NOW);
        assert.equal(items.length, 1, tag);
        assert.equal(items[0].why, 'ended');
        const what = pendingWhat(items[0]);
        assert.ok(what.includes(ENDED_WORDS[lang]), `${tag}: ${what}`);
        // Never that it went back to a terminal, nor that it was denied.
        for (const not of [t('pg.pending.gaveBack', { why: '' }).replace(/[ —·]+$/, ''), t('flow.ap.withdrawn.headless'), t('pg.gaveBack.h.headless')]) assert.ok(!what.includes(not) && !head.includes(not), `${tag}: not "${not}": ${what} / ${head}`);
      }
      // The ledger: a permission check is a row of its own (a question or a plan is told by its tool call's row).
      const rows = decisionsOf({ approvalsDecided: [decided('permission', 'ended')] }).filter((x) => x.kind === 'approval');
      assert.equal(rows.length, 1);
      assert.equal(ledgerOutcome(rows[0], headless), t('f.ans.unanswered'), `ledger${headless ? ', headless' : ''}`);
      assert.equal(ledgerWords(rows[0], ledgerOutcome, headless), `${t('f.ans.unanswered')} — ${ENDED_WORDS[lang]}`);
      const row = inTurnDecisions(rows, headless);
      assert.ok(row.includes(t('f.ans.unanswered')) && !row.includes(t('flow.ap.withdrawn')) && !row.includes(t('flow.ap.withdrawn.headless')), row);
    }
  });

  test(`a headless session's request settled because the session went on (elsewhere) names no terminal and claims no denial: the rail, the trace and the ledger (${lang}, K5)`, async () => {
    setLang(lang);
    const { pendingOf, pendingWhat, gaveBackHead, gaveBackWhy } = await import('../../web/js/pending.js');
    const { ledgerOutcome } = await import('../../web/js/flow.js');
    const { ledgerWords } = await import('../../web/js/ledger.js');
    const { decisionsOf } = await import('../../src/core/flow.js');
    const why = gaveBackWhy('elsewhere', { headless: true });
    assert.equal(why, t('f.ans.elsewhere.headless'));
    assert.ok(!/terminal|터미널/i.test(why), why);
    for (const kind of ['question', 'plan', 'permission']) {
      const head = gaveBackHead({ why: 'elsewhere', kind, headless: true });
      assert.equal(head, t('pg.gaveBack.h.headlessUnanswered'), kind);
      const [item] = pendingOf({ id: SID, headless: true, lastTs: NOW - 60_000, approvalsDecided: [decided(kind, 'elsewhere')] }, NOW);
      const what = pendingWhat(item);
      assert.ok(what.includes(why) && !what.includes(t('pg.gaveBack.elsewhere')), `${kind}: ${what}`);
      assert.ok(!what.includes(t('flow.ap.withdrawn.headless')), `${kind}: no denial is claimed: ${what}`);
    }
    const [row] = decisionsOf({ approvalsDecided: [decided('permission', 'elsewhere')] }).filter((x) => x.kind === 'approval');
    assert.equal(ledgerOutcome(row, true), t('f.ans.unanswered'));
    assert.equal(ledgerWords(row, ledgerOutcome, true), `${t('f.ans.unanswered')} — ${why}`);
    // Not headless: as before — back to the terminal, answered there first.
    assert.equal(ledgerOutcome(row, false), t('flow.ap.withdrawn'));
    assert.equal(ledgerWords(row, ledgerOutcome, false), `${t('flow.ap.withdrawn')} — ${t('pg.gaveBack.elsewhere')}`);
    assert.equal(gaveBackWhy('elsewhere'), t('pg.gaveBack.elsewhere'));
    assert.equal(gaveBackHead({ why: 'elsewhere', kind: 'permission' }), t('pg.gaveBack.h.permission'));
  });
}

test('the contract\'s words for an answer request whose session ended first are the strings\' (ENDED)', () => {
  for (const lang of ['ko', 'en']) { setLang(lang); assert.equal(t('f.ans.ended'), ENDED_WORDS[lang]); }
});
