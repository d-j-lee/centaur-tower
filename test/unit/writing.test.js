// The writing page without a browser: what a field holds once its words went out (web/js/notes.js afterSent), what a
// seed puts into a composer that is not on screen (seedCompose, read back as the next composer drawn reads it: useDraft)
// and what the composer says of a field over the limit (overBy), and the rotation sheet's words (web/js/strings/notes.js).
// The browser globals the modules bind to at import are stubbed (useState gives back its initial value); nothing here
// renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: (v) => [typeof v === 'function' ? v() : v, noop], useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { afterSent, overBy, seedCompose, useDraft } = await import('../../web/js/notes.js');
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

test('a seed into a composer not on screen keeps the typed words and the seeded words whole, past a directive\'s length too (R3-4)', () => {
  const id = 'r3-4-off-screen';
  const field = (k, none) => useDraft(`${id}/compose.${k}`, none)[0];
  // An edit saved left the field over the limit (B2-4): 3,990 characters, then the human's own last words.
  const typed = `${'가'.repeat(3990)}\n\n그리고 마지막 단계의 로그까지 꼭 확인해줘`;
  useDraft(`${id}/compose.text`, '')[1](typed);
  assert.ok(typed.length > 4000);
  seedCompose(id, 'MEMO-SEED', 'memo');
  assert.equal(field('text', ''), `${typed}\n\nMEMO-SEED`, 'the typed words and the memo, both whole');
  assert.equal(field('origin', 'typed'), 'memo');
  assert.equal(field('open', false), true);
  // A seed longer than a directive by itself goes in whole too, after what the field holds.
  const long = 'p'.repeat(4100);
  seedCompose(id, long, 'pool');
  assert.equal(field('text', ''), `${typed}\n\nMEMO-SEED\n\n${long}`);
  // Into an empty field: the seed alone, whole.
  seedCompose('r3-4-empty', long, 'assistant');
  assert.equal(useDraft('r3-4-empty/compose.text', '')[0], long);
});

test('the composer says by how many characters its field is over a directive\'s limit, in the desk\'s measure (trimmed, UTF-16 units), and says nothing within it (R3-4)', () => {
  assert.equal(overBy(''), 0);
  assert.equal(overBy('a'.repeat(4000)), 0, 'at the limit: nothing to say');
  assert.equal(overBy('a'.repeat(4001)), 1);
  assert.equal(overBy('가'.repeat(4015)), 15);
  assert.equal(overBy(`${'a'.repeat(3999)}😀`), 1, 'UTF-16 units, as the desk counts (String.length)');
  // The desk measures the words it would keep: what the route trims (src/server/routes/desk.js itemText) is not counted.
  assert.equal(overBy(`\n  ${'a'.repeat(4000)}\n\n`), 0, 'blank lines and spaces around the words: the desk takes it');
  assert.equal(overBy(` ${'a'.repeat(4002)} `), 2);
  // The words name both numbers, ko and en, and the one that refuses as the interface names it elsewhere (the tower).
  for (const words of [ko['nt.compose.over'], en['nt.compose.over']]) {
    assert.match(words, /\{over\}/);
    assert.match(words, /\{limit\}/);
    assert.doesNotMatch(words, /데스크|desk/, words);
  }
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
