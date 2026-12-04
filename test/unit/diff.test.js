// The line diff of the workspace viewer (web/js/diff.js): what an Edit removed and added, and two writes of one file.
// It is exact where it compares, says when it did not compare (a middle over its line cap), and its work grows with
// the input, not with its square, wherever the cap or the shared start and end apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { MAX_LINES, diffLines, foldRows, splitLines } from '../../web/js/diff.js';

const ops = (d) => d.rows.map((r) => `${r.op}${r.text}`);
/** Applies a diff's rows: what the new side reads, and what the old side read. */
const sides = (d) => ({ before: d.rows.filter((r) => r.op !== '+').map((r) => r.text), after: d.rows.filter((r) => r.op !== '-').map((r) => r.text) });

test('lines are split at \\n and \\r\\n, and a last line break makes no empty last line', () => {
  assert.deepEqual(splitLines(''), []);
  assert.deepEqual(splitLines('a'), ['a']);
  assert.deepEqual(splitLines('a\n'), ['a']);
  assert.deepEqual(splitLines('a\r\nb\n\n'), ['a', 'b', '']);
  assert.deepEqual(splitLines(null), []);
});

test('an edit is the lines removed then the lines added, between the lines both sides keep, numbered on each side', () => {
  const d = diffLines('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n');
  assert.deepEqual(ops(d), ['=a', '-b', '+B', '=c', '=d', '+e']);
  assert.deepEqual([d.added, d.removed, d.capped], [2, 1, false]);
  assert.deepEqual(d.rows.map((r) => [r.a, r.b]), [[1, 1], [2, null], [null, 2], [3, 3], [4, 4], [null, 5]]);
});

test('the kept lines are a longest common subsequence: nothing kept is shown as removed and added again', () => {
  const before = 'x\na\nb\nc\ny\nd\n';
  const after = 'a\nq\nb\nc\nd\nz\n';
  const d = diffLines(before, after);
  assert.deepEqual(sides(d), { before: splitLines(before), after: splitLines(after) }, 'each side reads back whole and in order');
  assert.equal(d.rows.filter((r) => r.op === '=').length, 4, 'a, b, c, d are kept');
  assert.deepEqual([d.added, d.removed], [2, 2]);
});

test('an empty side is all added or all removed; equal texts are all kept', () => {
  assert.deepEqual(ops(diffLines('', 'one\ntwo')), ['+one', '+two']);
  assert.deepEqual(ops(diffLines('one\ntwo\n', '')), ['-one', '-two']);
  const same = diffLines('p\nq\n', 'p\nq');
  assert.deepEqual([ops(same), same.added, same.removed], [['=p', '=q'], 0, 0]);
});

test('a middle over the line cap is not compared line by line: removed, then added, and the answer says so', () => {
  const before = ['head', ...Array.from({ length: 12 }, (_, i) => `old ${i}`), 'tail'].join('\n');
  const after = ['head', ...Array.from({ length: 12 }, (_, i) => (i % 2 ? `old ${i}` : `new ${i}`)), 'tail'].join('\n');
  const capped = diffLines(before, after, { max: 10 });
  assert.equal(capped.capped, true);
  assert.deepEqual([capped.removed, capped.added], [11, 11], 'the whole middle (the shared last line set aside), both ways');
  assert.deepEqual(sides(capped), { before: splitLines(before), after: splitLines(after) });
  const exact = diffLines(before, after, { max: 12 });
  assert.equal(exact.capped, false);
  assert.deepEqual([exact.removed, exact.added], [6, 6], 'under the cap, only the lines that changed');
  assert.ok(MAX_LINES >= 1000, 'the page compares a long edit line by line');
});

test('folding keeps each change with three lines of context, and says how many kept lines each fold hides', () => {
  const before = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n');
  const after = before.replace('l3\n', 'L3\n').replace('l20\n', 'L20\n');
  const rows = foldRows(diffLines(before, after).rows, 3);
  const shown = rows.map((r) => (r.op === 'skip' ? `…${r.n}` : `${r.op}${r.text}`));
  assert.deepEqual(shown, ['=l0', '=l1', '=l2', '-l3', '+L3', '=l4', '=l5', '=l6', '…10', '=l17', '=l18', '=l19', '-l20', '+L20', '=l21', '=l22', '=l23', '…6']);
  assert.deepEqual(foldRows(diffLines('a\nb', 'a\nb').rows).map((r) => r.op), ['=', '='], 'nothing changed: nothing folded');
});

test('growth: a long file with one line changed in the middle costs in proportion to its length', () => {
  const file = (n) => Array.from({ length: n }, (_, i) => `const line${i} = ${i};`).join('\n');
  const pair = (n) => { const a = file(n); return `${a}\u0000${a.replace(`line${n >> 1} =`, `changed${n >> 1} =`)}`; };
  const run = (input) => { const [a, b] = input.split('\u0000'); diffLines(a, b); };
  const r = growth(pair(160_000), pair(40_000), run);
  assert.ok(r.ok, r.detail);
});

test('growth: past the line cap the work stays linear — two unlike texts, four times as long, cost about four times as much', () => {
  const text = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} ${i} ${i % 7}`).join('\n');
  const pair = (n) => `${text(n, 'old')}\u0000${text(n, 'new')}`;
  const run = (input) => { const [a, b] = input.split('\u0000'); const d = diffLines(a, b); assert.equal(d.capped, true); };
  const r = growth(pair(16 * MAX_LINES), pair(4 * MAX_LINES), run);
  assert.ok(r.ok, r.detail);
});
