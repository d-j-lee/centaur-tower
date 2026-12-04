// The writing page without a browser: what a field holds once its words went out (web/js/notes.js afterSent), and the
// rotation sheet's words (web/js/strings/notes.js). The browser globals the modules bind to at import are stubbed;
// nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { afterSent } = await import('../../web/js/notes.js');
const { ko, en } = await import('../../web/js/strings/notes.js');

test('afterSent, a new directive: only the words sent leave the field; what came after them stays, as human as what was put in meanwhile', () => {
  assert.deepEqual(afterSent({ text: '테스트를 돌려줘', origin: 'typed' }, '테스트를 돌려줘', 'typed', null), { text: '', origin: 'typed' });
  assert.deepEqual(afterSent({ text: '테스트를 돌려줘 그리고 린트도', origin: 'typed' }, '테스트를 돌려줘', 'typed', null), { text: ' 그리고 린트도', origin: 'typed' });
  assert.deepEqual(afterSent({ text: 'ok\n\nASSISTANT: x', origin: 'assistant' }, 'ok', 'assistant', null), { text: '\n\nASSISTANT: x', origin: 'assistant' });
  assert.equal(afterSent({ text: '다르게 고친 글', origin: 'typed' }, '테스트를 돌려줘', 'typed', null), null, 'a field changed some other way is left as it is');
});

test('afterSent, an edit saved: what the field held before comes back, with what came in meanwhile after it (B4, B7)', () => {
  const stash = { text: '쓰던 글', origin: 'typed' };
  assert.deepEqual(afterSent({ text: '첫 항목 고침', origin: 'typed' }, '첫 항목 고침', 'typed', stash), stash, 'nothing came meanwhile: the stash as it was');
  assert.deepEqual(afterSent({ text: '첫 항목 고침 그리고 이것도', origin: 'typed' }, '첫 항목 고침', 'typed', stash), { text: '쓰던 글\n\n그리고 이것도', origin: 'typed' }, 'typed meanwhile (B4)');
  assert.deepEqual(afterSent({ text: '고친 항목\n\nMEMO WORDS', origin: 'memo' }, '고친 항목', 'memo', stash), { text: '쓰던 글\n\nMEMO WORDS', origin: 'memo' }, 'a memo put in meanwhile keeps its origin (B7)');
  assert.deepEqual(afterSent({ text: '고친 항목\n\nMEMO WORDS', origin: 'memo' }, '고친 항목', 'memo', { text: '', origin: 'typed' }), { text: 'MEMO WORDS', origin: 'memo' }, 'an empty stash: only what came meanwhile');
  // A field changed some other way during the save: kept whole after the stash, as human as the field was.
  assert.deepEqual(afterSent({ text: '전혀 다른 글', origin: 'assistant' }, '고친 항목', 'typed', stash), { text: '쓰던 글\n\n전혀 다른 글', origin: 'assistant' });
  // Never cut, past a directive's length too: every word stays in the field, and the desk's refusal says it is too long
  // when it is sent (B2-4).
  const long = afterSent({ text: `x${'y'.repeat(3990)}`, origin: 'typed' }, 'x', 'typed', { text: 'z'.repeat(100), origin: 'typed' });
  assert.equal(long.text, `${'z'.repeat(100)}\n\n${'y'.repeat(3990)}`);
  const other = afterSent({ text: 'w'.repeat(3000), origin: 'memo' }, '고친 항목', 'typed', { text: 'v'.repeat(3000), origin: 'typed' });
  assert.deepEqual(other, { text: `${'v'.repeat(3000)}\n\n${'w'.repeat(3000)}`, origin: 'memo' }, 'a field changed some other way: kept whole');
});

test('the rotation sheet says the tabs at this same address go on with the new token, not the tabs of a browser profile (B-L7)', () => {
  // The rotated token is kept per address (the page's origin: localhost, 127.0.0.1 and [::1] are three), not per profile.
  for (const key of ['cl.rotate.p', 'cl.rotate.done']) {
    assert.match(ko[key], /같은 주소로 연 다른 탭/, `ko ${key}`);
    assert.doesNotMatch(ko[key], /프로필/, `ko ${key}`);
    assert.match(en[key], /tabs at this same address/, `en ${key}`);
    assert.doesNotMatch(en[key], /profile/, `en ${key}`);
  }
  // A tab of the same browser at another address is cut off like another browser: the sheet says so before the click.
  assert.match(ko['cl.rotate.p'], /localhost/);
  assert.match(en['cl.rotate.p'], /localhost/);
});
