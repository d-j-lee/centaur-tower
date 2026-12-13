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
