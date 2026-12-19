// A kept piece is a copy of its own (D_NEW_memory, test/unit/retain.test.js measures the memory): the copy keeps every
// UTF-16 code unit it was given, a lone surrogate that a cut leaves included, so nothing that reads a kept piece reads
// anything different from what it read before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { own, clip, firstLine, nthLine } from '../../src/core/text.js';

test('own() gives the same code units back, a lone surrogate and the empty text included', () => {
  assert.equal(own(''), '');
  assert.equal(own('ab\uD83D'), 'ab\uD83D');
  assert.equal(own('\uDE00x'), '\uDE00x');
  assert.equal(own('한글 😀 mixed\u0000end'), '한글 😀 mixed\u0000end');
  assert.equal(own('\uFEFFbom'), '\uFEFFbom');
});

test('clip cuts where it cut before: a cut through an emoji keeps its first half', () => {
  assert.equal(clip(`${'a'.repeat(158)}😀x`, 160), `${'a'.repeat(158)}\uD83D…`);
  assert.equal(clip('short', 160), 'short');
  assert.equal(clip(42, 160), '42');
  assert.equal(clip({ toString: 1 }, 160), '');
  assert.equal(firstLine('\n\n  first line  \nsecond'), 'first line');
  assert.equal(nthLine('a\n  b  \nc', 1), 'b');
});
