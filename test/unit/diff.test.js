// The line diff of the workspace viewer (web/js/diff.js): what an Edit removed and added, and two writes of one file.
// It is exact where it compares, says when it did not compare (a middle over its line cap), and its work grows with
// the input, not with its square, wherever the cap or the shared start and end apply.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import fs from 'node:fs';
import { DRAW_CHARS, DRAW_ROWS, FIRST_ROWS, LINE_CHARS, LINE_COST, MARK_COST, MARKS, MATCH_COST, MAX_LINES, PAGE_CHARS, PAGE_ROWS, REBUILD_MAX, REBUILD_WORK, cutAt, diffLines, drawnDiff, drawPlan, foldRows, quietChanges, rebuild, rowWidth, splitLines, trailAsSpace, trailDrawn, trailOf, trailSpaces } from '../../web/js/diff.js';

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

// ── what the file was before each call (rebuild) ──────────────────────────────────────────────────────────────────
const write = (content, o = {}) => ({ tool: 'Write', content, edits: null, ...o });
const edit = (edits, o = {}) => ({ tool: 'Edit', content: null, edits: edits.map(([old, nw, all = false]) => ({ old, new: nw, all })), ...o });
const cell = (id, source, mode = 'replace') => ({ tool: 'NotebookEdit', content: null, edits: null, cell: { id, mode, type: null, source } });

test('rebuild: a whole write says it all; an edit changes it where its old text is found once, or everywhere for replace all', () => {
  const got = rebuild([write('a\nb\n'), edit([['b', 'c']]), edit([['a', 'x', true]]), write('z\n'), edit([['nope', 'y']]), write('w\n')]);
  assert.deepEqual(got.map((r) => r.before), [null, 'a\nb\n', 'a\nc\n', 'x\nc\n', 'z\n', null], 'an old text not found leaves it unknown until the next whole write');
  assert.ok(got.every((r) => r.tooLarge === false));
  assert.deepEqual(rebuild([write('a'), edit([['a', 'b']], { failed: true }), write('c')]).map((r) => r.before), [null, 'a', 'a'], 'a failed call changes nothing');
});

test('rebuild: a replace all whose result would pass the bound stops the rebuilding there, said on that call, and never builds the text', () => {
  const m = 9000;
  const calls = [write('a'.repeat(m)), edit([['a', 'b'.repeat(m), true]]), write('x')];
  const got = rebuild(calls);
  assert.deepEqual(got.map((r) => [r.before === null ? null : r.before.length, r.tooLarge]), [[null, false], [m, true], [null, false]]);
  // Two replace-alls in a row, each a thousand times longer: the second would pass any string the engine can hold.
  const two = rebuild([write('a'.repeat(1000)), edit([['a', 'b'.repeat(1000), true]]), edit([['b', 'c'.repeat(1000), true]]), write('x')]);
  assert.deepEqual(two.map((r) => [r.before === null ? null : r.before.length, r.tooLarge]), [[null, false], [1000, false], [1_000_000, true], [null, false]]);
  assert.ok(REBUILD_MAX >= 2 * 1024 * 1024 && REBUILD_MAX <= 8 * 1024 * 1024, `a bound of a few MB: ${REBUILD_MAX}`);
  // Under a bound given, an edit that grows the text past it stops too.
  assert.deepEqual(rebuild([write('ab'), edit([['b', 'bbbb']]), write('x')], { max: 4 }).map((r) => r.tooLarge), [false, true, false]);
});

test('rebuild: a notebook cell is not the file — it is never rebuilt through, and the next write or edit is compared with the last text known without it', () => {
  const got = rebuild([write('{"cells":[]}'), cell('c1', 'import pandas'), cell('c7', 'df.plot()'), write('{"cells":[1]}'), cell('c2', 'x'), edit([['[1]', '[2]']])]);
  assert.deepEqual(got.map((r) => r.before), [null, null, null, '{"cells":[]}', null, '{"cells":[1]}']);
  assert.deepEqual(rebuild([cell('c1', 'a'), cell('c2', 'b'), write('w')]).map((r) => r.before), [null, null, null], 'no text known: a write is shown as its own text');
});

test('growth: rebuilding and drawing stay linear in the answer\'s size, a hostile replace all included', () => {
  // What the page computes to draw an answer: the texts before each call, then each call's diff, folded.
  const draw = (unit) => {
    const m = unit.length;
    const calls = [write(unit), edit([[unit.slice(0, 1), unit, true]]), write('x'), edit([['x', unit]]), edit([[unit, `${unit}\n${unit}`]]), write(`${unit}\n`)];
    for (const { before, tooLarge } of rebuild(calls)) if (!tooLarge && before !== null) foldRows(diffLines(before, unit).rows, 3);
    for (const c of calls) if (c.edits) for (const e of c.edits) foldRows(diffLines(e.old, e.new).rows, 3);
    return m;
  };
  const g = growth('a'.repeat(20_000), 'a'.repeat(5_000), draw);
  assert.ok(g.ok, g.detail);
});

const multi = (pairs, o = {}) => ({ tool: 'MultiEdit', content: null, edits: pairs.map(([old, nw, all = false]) => ({ old, new: nw, all })), ...o });
/** 100 replace-alls that leave the text as long as it was: "b" to "c", then back. */
const swaps = () => multi(Array.from({ length: 100 }, (_, i) => (i % 2 ? ['c', 'b', true] : ['b', 'c', true])));

test('rebuild: the work of one answer has a budget — replace-alls over a text the answer multiplied stop where it runs out, said on that call, and nothing after is rebuilt', () => {
  // A few KB of answer: 2,000 "b", multiplied into 4,000,000 (under REBUILD_MAX), then three calls of 100 replace-alls
  // that keep its length. Each of those scans the whole text: three hundred passes over 4 M characters.
  const calls = [write('b'.repeat(2000)), edit([['b', 'b'.repeat(2000), true]]), swaps(), swaps(), swaps(), write('x\n')];
  assert.ok(JSON.stringify(calls).length < 25_000, 'a small answer');
  const got = rebuild(calls);
  assert.deepEqual(got.map((r) => [r.before === null ? null : r.before.length, r.tooLarge, r.tooMuch]),
    [[null, false, false], [2000, false, false], [4_000_000, false, true], [null, false, false], [null, false, false], [null, false, false]],
    'the first call past the budget says so; every call after it is shown with its own text');
  // Edits that do not use replace all, each finding a marker once in the long text: the scan and the copy are the work.
  const marks = [write(`${'b'.repeat(2000)}Z0`), edit([['b', 'b'.repeat(2000), true]]),
    ...Array.from({ length: 4 }, (_, c) => multi(Array.from({ length: 100 }, (_, i) => [`Z${c * 100 + i}`, `Z${c * 100 + i + 1}`])))];
  const m = rebuild(marks);
  assert.deepEqual(m.map((r) => r.tooMuch), [false, false, true, false, false, false]);
  assert.deepEqual(m.slice(3).map((r) => r.before), [null, null, null]);
  assert.ok(REBUILD_WORK >= 16 * REBUILD_MAX, `room for a real file's history: ${REBUILD_WORK}`);
});

test('rebuild: what counts as work — each character scanned and built, each match of a replace all, and each line of a text a write is compared with, failed or not', () => {
  // An edit of a 10-character text: scanned (10), built (10) and one match.
  const one = 10 + 10 + MATCH_COST;
  const at = (calls, work) => rebuild(calls, { work }).map((r) => r.tooMuch);
  const edits = [write('abcdefghij'), edit([['a', 'A']]), edit([['b', 'B']]), write('z')];
  assert.deepEqual(at(edits, 2 * one + 10 + LINE_COST), [false, false, false, false], 'all within the budget, the last write\'s comparison too');
  assert.deepEqual(at(edits, 2 * one + 10 + LINE_COST - 1), [false, false, false, true]);
  assert.deepEqual(at(edits, one), [false, false, true, false], 'the second edit is past it; the write after it is its own text');
  // A replace all costs a match each: ten of them.
  const ten = 'a'.repeat(10);
  assert.deepEqual(at([write(ten), edit([['a', 'b', true]])], 10 + 10 + 10 * MATCH_COST), [false, false]);
  assert.deepEqual(at([write(ten), edit([['a', 'b', true]])], 10 + 10 + 10 * MATCH_COST - 1), [false, true]);
  // A write is compared with the text before it: its characters and its lines (three here).
  const lines = 'a\nb\nc';
  assert.deepEqual(at([write(lines), write('d')], lines.length + 3 * LINE_COST), [false, false]);
  assert.deepEqual(at([write(lines), write('d')], lines.length + 3 * LINE_COST - 1), [false, true]);
  assert.equal(rebuild([write(lines), write('d')], { work: 1 })[1].before, null, 'not compared: shown as its own text');
  // A failed or cut write is drawn compared with the text before it too.
  assert.deepEqual(at([write(lines), write('d', { failed: true })], 1), [false, true]);
  assert.deepEqual(at([write(lines), write('d', { cut: true })], 1), [false, true]);
});

test('growth: an answer cannot make the page work past what its size allows — replace-alls over a text it multiplied included', () => {
  // k "b", multiplied by a replace all into k² characters, then k/8 replace-alls over the whole of it: unbounded, the
  // work would grow with k³ while the answer grows with k.
  const answer = (k) => [write('b'.repeat(k)), edit([['b', 'b'.repeat(k), true]]), ...Array.from({ length: k / 8 }, (_, i) => edit([[i % 2 ? 'c' : 'b', i % 2 ? 'b' : 'c', true]])), write('x\n')];
  const draw = (input) => {
    const calls = answer(input.length);
    for (const [k, { before }] of rebuild(calls).entries()) if (before !== null && typeof calls[k].content === 'string') foldRows(diffLines(before, calls[k].content).rows, 3);
  };
  const g = growth('k'.repeat(1024), 'k'.repeat(256), draw);
  assert.ok(g.ok, g.detail);
});

// ── what the panel draws of an answer (drawPlan) ──────────────────────────────────────────────────────────────────
/** The checker's answer: K MultiEdits of one file, each of 100 edits of 48 lines into 48 others (97 rows each). */
const swamp = (K) => Array.from({ length: K }, () => multi(Array.from({ length: 100 }, (_, i) => [`${'a\n'.repeat(48)}${i}`, `${'b\n'.repeat(48)}${i}`])));
const rowsOf = (call) => call.pieces.reduce((n, p) => n + p.shown, 0);

test('drawPlan: the first draw is DRAW_ROWS rows at most, the newest calls first; a diff past it is its count, a call with none drawn is folded', () => {
  assert.ok(DRAW_ROWS >= 1000 && DRAW_ROWS <= 4000, `about 2,000 rows: ${DRAW_ROWS}`);
  const calls = swamp(48);
  const cache = new Map();
  const plan = drawPlan(calls, rebuild(calls), { cache });
  assert.equal(plan.length, 48);
  const total = plan.reduce((n, c) => n + rowsOf(c), 0);
  assert.ok(total > 0 && total <= DRAW_ROWS, `${total} rows drawn`);
  const newest = plan.at(-1);
  assert.equal(newest.folded, false);
  assert.equal(newest.pieces[0].shown, newest.pieces[0].diff.rows.length, 'the newest call\'s first diff is drawn whole');
  const past = newest.pieces.filter((p) => p.shown === 0);
  assert.ok(past.length > 0, 'the budget ran out inside the newest call');
  assert.ok(past.every((p) => p.diff.added === 48 && p.diff.removed === 48), 'a diff past the budget keeps its count');
  assert.deepEqual(plan.slice(0, -1).map((c) => [c.folded, c.edits, c.pieces.length]), Array.from({ length: 47 }, () => [true, 100, 0]), 'every older call is one line: its number of edits');
  assert.equal(cache.size, 100, 'nothing of a folded call was compared');
  // A call with nothing to draw (an empty first write, a deleted cell) costs no rows and folds nothing. A cell's source
  // is not diffed: it is one piece of one row, its own text, and costs what it draws.
  const quiet = drawPlan([write(''), cell('d', 'gone', 'delete'), cell('c', 'x')], [{ before: null }, { before: null }, { before: null }]);
  assert.deepEqual(quiet.map((c) => [c.folded, c.pieces.length]), [[false, 0], [false, 0], [false, 1]]);
  assert.deepEqual([quiet[2].pieces[0].cell, quiet[2].pieces[0].shown, quiet[2].pieces[0].chars, quiet[2].pieces[0].diff.rows.map((r) => r.text)], [true, 1, 1, ['x']]);
});

test('drawPlan: each ask of the human adds a page of rows — a diff past the budget, a folded call, the rest of a write compared with a long text', () => {
  const calls = swamp(3);
  const keys = ['a', 'b', 'c'];
  const built = rebuild(calls);
  const first = drawPlan(calls, built, { keys });
  const past = first[2].pieces.find((p) => p.shown === 0);
  assert.equal(past.key, `c/${past.id}`);
  const asked = drawPlan(calls, built, { keys, more: new Map([[past.key, PAGE_ROWS]]) });
  assert.equal(asked[2].pieces.find((p) => p.key === past.key).shown, Math.min(past.diff.rows.length, PAGE_ROWS));
  assert.equal(first[0].folded, true);
  const opened = drawPlan(calls, built, { keys, opened: new Set(['a']) });
  assert.equal(opened[0].folded, false);
  assert.ok(rowsOf(opened[0]) > 0 && rowsOf(opened[0]) <= PAGE_ROWS, `${rowsOf(opened[0])} rows for the call opened`);
  assert.deepEqual([rowsOf(opened[2]), rowsOf(opened[1])], [rowsOf(first[2]), rowsOf(first[1])], 'what was drawn stays');
  // A whole write compared with a long text it replaced: FIRST_ROWS rows, then a page more on each ask, never all at once.
  const long = Array.from({ length: 20_000 }, (_, i) => `line ${i}`).join('\n');
  const w = [write(long), write('x\n')];
  const wk = ['w1', 'w2'];
  const p1 = drawPlan(w, rebuild(w), { keys: wk });
  const piece = p1[1].pieces[0];
  assert.deepEqual([piece.id, piece.numbered, piece.shown], ['w', true, FIRST_ROWS]);
  assert.ok(piece.diff.rows.length > 20_000);
  const p2 = drawPlan(w, rebuild(w), { keys: wk, more: new Map([[piece.key, 2 * PAGE_ROWS]]) });
  assert.equal(p2[1].pieces[0].shown, FIRST_ROWS + 2 * PAGE_ROWS);
});

test('growth: the first draw does not grow with the calls past its budget — an answer of 48 calls costs what one of 6 does', () => {
  const answers = { L: swamp(48), S: swamp(6) };
  const run = (k) => { const calls = answers[k]; drawPlan(calls, rebuild(calls)); };
  // Both inputs have one length, so growth() allows no growth beyond its slack, however many calls lie past the budget.
  const g = growth('L', 'S', run);
  assert.ok(g.ok, g.detail);
});

// ── what the panel draws counts characters, not only rows ──────────────────────────────────────────────────────────
/**
 * The checker's answer: K triples on one file — a write of n "a" and an "x", a replace all of "a" by m "b", a write of
 * "x" — so each third call is compared with one line of n·m characters the answer is a few KB of.
 */
const longLines = (K, n = 2000, m = 2000) => Array.from({ length: K }, () => [write(`${'a'.repeat(n)}x`), edit([['a', 'b'.repeat(m), true]]), write('x\n')]).flat();
/** Many long lines: a write of `lines` lines of "a", each made `m` "b" by a replace all, then a write of "x". */
const wideLines = (K, lines = 200, m = 9000) => Array.from({ length: K }, () => [write('a\n'.repeat(lines)), edit([['a', 'b'.repeat(m), true]]), write('x\n')]).flat();
/** The characters a plan draws: of each row shown, what cutAt() leaves of it at its width. */
const charsDrawn = (plan) => plan.reduce((n, c) => n + c.pieces.reduce((m, p) => m + p.chars, 0), 0);
const widest = (plan) => Math.max(0, ...plan.flatMap((c) => c.pieces.flatMap((p) => p.diff.rows.slice(0, p.shown).map((r, k) => (r.op === 'skip' ? 0 : cutAt(r.text, rowWidth(p, k)))))));

test('drawPlan: the first draw is DRAW_CHARS characters at most, and no line draws past LINE_CHARS at first — however long the lines a rebuilt text holds', () => {
  assert.ok(LINE_CHARS >= 8000 && LINE_CHARS <= 20_000, `a real line of prose is drawn whole: ${LINE_CHARS}`);
  assert.ok(DRAW_CHARS >= 20 * LINE_CHARS && DRAW_CHARS <= 1_000_000, `room for a real answer, far below what the rows allow: ${DRAW_CHARS}`);
  assert.ok(PAGE_CHARS >= LINE_CHARS && PAGE_CHARS <= DRAW_CHARS, `a page holds at least one line: ${PAGE_CHARS}`);
  // The proof: twelve lines of 4,000,001 characters, one in each third call. Drawn whole that was 48 M characters.
  const calls = longLines(12);
  assert.ok(JSON.stringify(calls).length < 60_000, 'a small answer');
  const built = rebuild(calls);
  assert.ok(built.every((b) => !b.tooMuch && !b.tooLarge), 'all within the rebuild budget: the work budget lets them through');
  const plan = drawPlan(calls, built);
  assert.ok(charsDrawn(plan) <= DRAW_CHARS, `${charsDrawn(plan)} characters drawn`);
  assert.ok(widest(plan) <= LINE_CHARS, `the longest line drawn: ${widest(plan)}`);
  const newest = plan.at(-1).pieces[0];
  const long = newest.diff.rows.findIndex((r) => r.text.length === 4_000_001);
  assert.ok(long >= 0 && long < newest.shown, 'the newest call\'s long line is drawn — its first LINE_CHARS characters');
  assert.equal(cutAt(newest.diff.rows[long].text, LINE_CHARS), LINE_CHARS);
  // Many lines of 9,000 characters each, in every diff: the rows' budget alone would draw 2,000 of them (18 M characters).
  const many = wideLines(16);
  const mp = drawPlan(many, rebuild(many));
  assert.ok(charsDrawn(mp) <= DRAW_CHARS, `${charsDrawn(mp)} characters drawn`);
  assert.ok(mp.at(-1).pieces[0].shown > 0, 'the newest call\'s diff is drawn');
  assert.ok(mp.some((c) => c.folded), 'the older calls are folded when the characters run out');
});

test('drawPlan: each ask adds PAGE_ROWS rows and PAGE_CHARS characters at most; a line asked for draws LINE_CHARS more of it, on top', () => {
  const calls = wideLines(2, 400);
  const keys = ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'];
  const built = rebuild(calls);
  const first = drawPlan(calls, built, { keys });
  const piece = first[5].pieces[0];
  assert.ok(piece.shown > 0 && piece.shown < piece.diff.rows.length, JSON.stringify([piece.shown, piece.diff.rows.length]));
  assert.ok(piece.next > 0 && piece.next <= PAGE_ROWS, `${piece.next} rows the next ask adds`);
  const nextChars = piece.diff.rows.slice(piece.shown, piece.shown + piece.next).reduce((n, r) => n + Math.min(r.text.length, LINE_CHARS), 0);
  assert.ok(nextChars <= PAGE_CHARS, `${nextChars} characters the next ask adds`);
  const asked = drawPlan(calls, built, { keys, more: new Map([[piece.key, piece.next]]) });
  assert.equal(asked[5].pieces[0].shown, piece.shown + piece.next);
  assert.ok(asked[5].pieces[0].chars - piece.chars <= PAGE_CHARS);
  // A folded call opened: a page of its own, in rows and in characters.
  const folded = first.findIndex((c) => c.folded);
  assert.ok(folded >= 0, 'an older call is folded');
  const opened = drawPlan(calls, built, { keys, opened: new Set([keys[folded]]) });
  assert.equal(opened[folded].folded, false);
  assert.ok(opened[folded].pieces.reduce((n, p) => n + p.chars, 0) <= PAGE_CHARS);
  // One line asked for: LINE_CHARS more of it, and nothing else moves.
  const one = drawPlan(longLines(1), rebuild(longLines(1)), { keys: ['x', 'y', 'z'] });
  const w = one[2].pieces[0];
  const k = w.diff.rows.findIndex((r) => r.text.length === 4_000_001);
  const wider = drawPlan(longLines(1), rebuild(longLines(1)), { keys: ['x', 'y', 'z'], wide: new Map([[w.key, new Map([[k, LINE_CHARS]])]]) });
  assert.equal(wider[2].pieces[0].chars - w.chars, LINE_CHARS);
  assert.equal(wider[2].pieces[0].shown, w.shown);
  assert.deepEqual(wider.slice(0, 2).map((c) => c.pieces.map((p) => p.chars)), one.slice(0, 2).map((c) => c.pieces.map((p) => p.chars)));
});

/** How many marks a plan draws: the hidden characters of what is drawn of each row shown, each an element of its own. */
const marksDrawn = (plan) => plan.reduce((n, c) => n + c.pieces.reduce((m, p) => m + p.diff.rows.slice(0, p.shown)
  .reduce((x, r, k) => x + (r.op === 'skip' ? 0 : (r.text.slice(0, cutAt(r.text, rowWidth(p, k))).match(new RegExp(MARKS.source, `${MARKS.flags}g`)) ?? []).length), 0), 0), 0);

test('drawPlan: a hidden character is drawn as a mark of its own, and costs the budget MARK_COST characters', () => {
  assert.ok(MARK_COST >= 16 && MARK_COST <= 128, `a mark is an element, not a character: ${MARK_COST}`);
  // Lines of 4,000,001 U+202E: each line drawn whole to LINE_CHARS was ten thousand marks; sixteen of them took seconds.
  const bidi = (K) => Array.from({ length: K }, () => [write(`${'a'.repeat(2000)}x`), edit([['a', '\u202E'.repeat(2000), true]]), write('x\n')]).flat();
  const calls = bidi(16);
  const plan = drawPlan(calls, rebuild(calls));
  assert.ok(marksDrawn(plan) * MARK_COST + charsDrawn(plan) <= DRAW_CHARS, `${marksDrawn(plan)} marks and ${charsDrawn(plan)} characters drawn`);
  assert.ok(plan.at(-1).pieces[0].shown > 0, 'the newest call\'s diff is drawn');
  // A page always holds a row, however many marks it has: the next ask is never empty while rows are left.
  const one = drawPlan(calls, rebuild(calls), { pageChars: 10 });
  assert.ok(one.every((c) => c.pieces.every((p) => p.shown === p.diff.rows.length || p.next >= 1)));
  // The marks are the ones the page draws (format.js), by the same character class.
  const format = fs.readFileSync(new URL('../../web/js/format.js', import.meta.url), 'utf8');
  assert.equal(/const HIDDEN = \/\((\[[^\]]+\])\)\//.exec(format)?.[1], MARKS.source);
});

test('drawPlan: a tag character (U+E0000–E007F) is a mark the page draws, one for its two UTF-16 units — fifty cells of them draw DRAW_CHARS at most', () => {
  for (const c of ['\u{E0000}', '\u{E0049}', '\u{E007F}']) assert.ok(MARKS.test(`a${c}b`), `U+${c.codePointAt(0).toString(16).toUpperCase()} is drawn as a mark`);
  assert.equal(`a${'\u{E0049}'.repeat(3)}b`.match(new RegExp(MARKS.source, `${MARKS.flags}g`))?.length, 3, 'one mark each, not one per surrogate');
  // 3,413 tag characters fill a call's 20 KB. Counted as the characters they are and not as marks, fifty cells of them
  // drew 200,000 marks at first.
  const calls = Array.from({ length: 50 }, (_, k) => cell(`c${k}`, '\u{E0049}'.repeat(3413)));
  const plan = drawPlan(calls, rebuild(calls));
  assert.ok(marksDrawn(plan) * MARK_COST + charsDrawn(plan) <= DRAW_CHARS, `${marksDrawn(plan)} marks and ${charsDrawn(plan)} characters drawn`);
  assert.ok(marksDrawn(plan) > 0, 'the newest cell is drawn, its tags as marks');
});

test('drawPlan: a notebook cell\'s source spends the same budget — fifty cells of hidden characters draw DRAW_CHARS at most, the newest first', () => {
  // The server cuts each call's text at 20 KB: 6,826 U+202E. Fifty of them, drawn whole, were 341,300 marks.
  const calls = Array.from({ length: 50 }, (_, k) => cell(`c${k}`, '\u202E'.repeat(6826)));
  const plan = drawPlan(calls, rebuild(calls));
  assert.ok(marksDrawn(plan) * MARK_COST + charsDrawn(plan) <= DRAW_CHARS, `${marksDrawn(plan)} marks and ${charsDrawn(plan)} characters drawn`);
  assert.equal(plan.at(-1).pieces[0].shown, 1, 'the newest cell is drawn');
  assert.ok(plan.at(-1).pieces[0].chars <= LINE_CHARS);
  assert.ok(plan[0].folded, 'the oldest is folded');
  // Asked for, a folded cell draws its source: a page of its own, a row at least.
  const opened = drawPlan(calls, rebuild(calls), { opened: new Set(['0']) });
  assert.deepEqual([opened[0].folded, opened[0].pieces[0].shown], [false, 1]);
});

test('drawPlan: a line break in a cell\'s source costs what a mark does — fifty cells of short lines draw DRAW_CHARS / MARK_COST lines at most', () => {
  // legible() draws each line of a source as an element of its own: 'a\n' × 10,000 was 5,000 elements a cell, and the
  // forty cells the characters allowed put 200,082 of them in the first draw (1.6 s of long tasks in Chromium).
  const breaksDrawn = (plan) => plan.reduce((n, c) => n + c.pieces.reduce((m, p) => m + p.diff.rows.slice(0, p.shown)
    .reduce((x, r, k) => x + (r.op === 'skip' ? 0 : (r.text.slice(0, cutAt(r.text, rowWidth(p, k))).match(/\n/g) ?? []).length), 0), 0), 0);
  for (const source of ['a\n'.repeat(10_000), '\n'.repeat(20_000)]) {
    const calls = Array.from({ length: 50 }, (_, k) => cell(`c${k}`, source));
    const plan = drawPlan(calls, rebuild(calls));
    const breaks = breaksDrawn(plan);
    assert.ok(breaks * MARK_COST + charsDrawn(plan) <= DRAW_CHARS, `${breaks} line breaks and ${charsDrawn(plan)} characters drawn`);
    assert.equal(plan.at(-1).pieces[0].shown, 1, 'the newest cell is drawn');
    assert.ok(plan[0].folded, 'the oldest is folded');
  }
});

test('cutAt: a line is cut at its width, never inside a surrogate pair', () => {
  assert.equal(cutAt('abc', 10), 3);
  assert.equal(cutAt('abcdef', 4), 4);
  assert.equal(cutAt('ab😀cd', 3), 2, 'the pair stays whole: cut before it');
  assert.equal(cutAt('ab😀cd', 4), 4);
});

test('growth: the first draw does not grow with how long the lines are — lines of 4,000,001 characters draw what lines of 40,001 do', () => {
  // The answers are compared before the clock starts (the rebuild budget bounds that): what is timed is the plan and
  // the text it draws, each row cut at its width and split at its hidden characters, as legible() splits it.
  const prepare = (n, m) => { const calls = longLines(12, n, m); const built = rebuild(calls); const cache = new Map(); drawPlan(calls, built, { cache }); return { calls, built, cache }; };
  const answers = { L: prepare(2000, 2000), S: prepare(200, 200) };
  const HIDDEN = new RegExp(`(${MARKS.source})`, MARKS.flags);
  const run = (key) => {
    const { calls, built, cache } = answers[key];
    for (const c of drawPlan(calls, built, { cache })) for (const p of c.pieces) for (const [k, r] of p.diff.rows.slice(0, p.shown).entries()) if (r.op !== 'skip') r.text.slice(0, cutAt(r.text, rowWidth(p, k))).split(HIDDEN);
  };
  const g = growth('L', 'S', run);
  assert.ok(g.ok, g.detail);
});

test('quietChanges: what differs when no line does — the line endings, the final line break — or nothing', () => {
  assert.deepEqual(quietChanges('a\r\nb\r\n', 'a\nb\n'), { eol: ['crlf', 'lf'], finalNewline: null });
  assert.deepEqual(quietChanges('a\nb', 'a\nb\n'), { eol: null, finalNewline: 'added' });
  assert.deepEqual(quietChanges('a\nb\n', 'a\nb'), { eol: null, finalNewline: 'removed' });
  assert.deepEqual(quietChanges('a\r\nb\n', 'a\nb\n'), { eol: ['mixed', 'lf'], finalNewline: null });
  assert.equal(quietChanges('a\nb\n', 'a\nb\n'), null, 'the same text: nothing changed');
  assert.deepEqual(diffLines('a\r\nb\r\n', 'a\nb\n').added + diffLines('a\nb', 'a\nb\n').removed, 0, 'the line diff sees none of it');
});

test('invisible characters: BOM, zero-width space and word joiner are marks; joiners and NBSP are not, but a pair that differs only in such characters says so', () => {
  for (const c of ['\uFEFF', '\u200B', '\u2060']) assert.ok(MARKS.test(`a${c}b`), `U+${c.codePointAt(0).toString(16)} is drawn as a mark`);
  // They join emoji and Indic and Persian letters, and pasted prose is full of no-break spaces: marking them everywhere
  // would mark ordinary text.
  for (const c of ['\u200C', '\u200D', '\u00A0']) assert.ok(!MARKS.test(`a${c}b`), `U+${c.codePointAt(0).toString(16)} is not marked`);
  const unseen = (before, after) => drawnDiff(before, after).rows.filter((r) => r.op !== 'skip').map((r) => [r.op, !!r.unseen]);
  assert.deepEqual(unseen('const a = 1;\n', '\uFEFFconst a = 1;\n'), [['-', false], ['+', true]], 'a BOM put before the line');
  assert.deepEqual(unseen('const a = 1;\n', 'const a\u200B = 1;\n'), [['-', false], ['+', true]], 'a zero-width space');
  assert.deepEqual(unseen('a b\n', 'a\u00A0b\n'), [['-', false], ['+', true]], 'a no-break space for a space');
  assert.deepEqual(unseen('ab\n', 'a\u200Db\n'), [['-', false], ['+', true]], 'a zero-width joiner');
  assert.deepEqual(unseen('x\nab\ncd\ny\n', 'x\na\u00ADb\nCD\ny\n'), [['=', false], ['-', false], ['-', false], ['+', true], ['+', false], ['=', false]], 'pairs taken in order in a change: a soft hyphen, then a real change');
  assert.deepEqual(unseen('a\n', 'b\n'), [['-', false], ['+', false]], 'a change one can see');
  assert.deepEqual(unseen('a\n', 'a \n'), [['-', false], ['+', false]], 'a trailing space is seen (drawn), not invisible');
});

test('growth: finding the lines that differ only in invisible characters stays linear — every line of a long text so changed, and one long line', () => {
  const lines = (n) => { const a = Array.from({ length: n }, (_, i) => `word ${i} word`).join('\n'); return `${a}\u0000${a.replace(/ /g, ' ')}`; };
  const long = (n) => `${'ab '.repeat(n)}\u0000${'a​b '.repeat(n)}`;
  const run = (input) => { const [a, b] = input.split('\u0000'); assert.ok(drawnDiff(a, b).rows.some((r) => r.unseen)); };
  // The long line stops at 700,000 characters. Four times that is linear work too, but the line and its copies no longer
  // fit in the processor's cache as those of the small input do: 5 to 7 times slower on an idle machine, 12 on a busy runner.
  for (const [large, small] of [[lines(4 * MAX_LINES), lines(MAX_LINES)], [long(100_000), long(25_000)]]) {
    const g = growth(large, small, run);
    assert.ok(g.ok, g.detail);
  }
});

test('trailOf: how many spaces and tabs a line ends with, found from its end', () => {
  assert.deepEqual(['', 'a', 'a ', 'a \t ', ' \t', '  x  ', 'x\t\t'].map(trailOf), [0, 0, 1, 3, 2, 2, 2]);
  assert.equal(trailOf(`${' '.repeat(5)}x${' '.repeat(3)}`), 3, 'the spaces before the last other character are not the end');
});

test('a no-break space ending a changed line is in its trailing run, drawn unlike a space and a tab (A2-2)', () => {
  // A line that differs from the one it replaces by a no-break space at its end reads differently (the space is seen),
  // so it is no `unseen` pair: the trailing run must show it, or the two rows look the same.
  assert.deepEqual(['x = 1\u00A0', 'x = 1 \u00A0\t', 'a\u00A0b', '\u00A0'].map(trailOf), [1, 3, 0, 1]);
  assert.deepEqual([' ', '\t', '\u00A0', ' \u00A0\t'].map(trailDrawn), ['·', '→', '⍽', '·⍽→']);
  const drawn = (line) => { const n = trailOf(line); return `${line.slice(0, line.length - n)}${trailDrawn(line.slice(line.length - n))}`; };
  assert.deepEqual(['x = 1', 'x = 1\u00A0', 'x = 1 '].map(drawn), ['x = 1', 'x = 1⍽', 'x = 1·'], 'each of the three drawn unlike the others');
  const rows = drawnDiff('x = 1\n', 'x = 1\u00A0\n').rows.filter((r) => r.op !== 'skip').map((r) => [r.op, r.text, !!r.unseen]);
  assert.deepEqual(rows, [['-', 'x = 1', false], ['+', 'x = 1\u00A0', false]]);
  assert.notEqual(drawn(rows[0][1]), drawn(rows[1][1]));
  const swapped = drawnDiff('x = 1 \n', 'x = 1\u00A0\n').rows.filter((r) => r.op !== 'skip').map((r) => [r.op, drawn(r.text), !!r.unseen]);
  assert.deepEqual(swapped, [['-', 'x = 1·', false], ['+', 'x = 1⍽', true]], 'a space for a no-break space: reads the same, and the mark shows which is which');
});

// The space separators a pasted text holds at a line's end: a no-break space, a narrow one (French typography), a figure
// space, an ideographic space (CJK text), an en space.
const SPACES = [['U+00A0', '\u00A0'], ['U+202F', '\u202F'], ['U+2007', '\u2007'], ['U+3000', '\u3000'], ['U+2002', '\u2002']];

for (const [code, c] of SPACES) {
  test(`${code} ending a changed line is in its trailing run, drawn ⍽ unlike a space and a tab, and named by its code point (R3-2)`, () => {
    assert.deepEqual([`x = 1${c}`, `x = 1 ${c}\t`, `a${c}b`, c].map(trailOf), [1, 3, 0, 1]);
    assert.deepEqual([c, ` ${c}\t`].map(trailDrawn), ['⍽', '·⍽→']);
    assert.deepEqual([trailAsSpace(` ${c}\t${c}`), trailSpaces(` ${c}\t${c}`)], [2, [c]], 'counted, and named once');
    const drawn = (line) => { const n = trailOf(line); return `${line.slice(0, line.length - n)}${trailDrawn(line.slice(line.length - n))}`; };
    const rows = drawnDiff('x = 1\n', `x = 1${c}\n`).rows.filter((r) => r.op !== 'skip').map((r) => [r.op, drawn(r.text), !!r.unseen]);
    assert.deepEqual(rows, [['-', 'x = 1', false], ['+', 'x = 1⍽', false]], 'the two rows are drawn unlike each other');
    const swapped = drawnDiff('x = 1 \n', `x = 1${c}\n`).rows.filter((r) => r.op !== 'skip').map((r) => [r.op, drawn(r.text), !!r.unseen]);
    assert.deepEqual(swapped, [['-', 'x = 1·', false], ['+', 'x = 1⍽', true]], 'a space swapped for it: reads the same, and the mark shows which is which');
    const inside = drawnDiff('a b\n', `a${c}b\n`).rows.filter((r) => r.op !== 'skip').map((r) => [r.op, !!r.unseen]);
    assert.deepEqual(inside, [['-', false], ['+', true]], 'inside a line it is seen as a space: the pair differs only in what nobody sees');
  });
}

test('the trailing run holds the space, the tab and every other space separator (\\p{Zs}), and nothing else; the run names each kind once, in code point order (R3-2)', () => {
  const others = [];
  for (let cp = 0; cp <= 0xFFFF; cp += 1) { const c = String.fromCharCode(cp); if (c !== ' ' && /\p{Zs}/u.test(c)) others.push(c); }
  assert.ok(others.length >= 16, `the space separators: ${others.length}`);
  for (const c of others) assert.deepEqual([trailOf(`x${c}`), trailDrawn(c)], [1, '⍽'], `U+${c.codePointAt(0).toString(16)}`);
  // A line or paragraph separator, a zero-width space, a line feed: not space separators, not in the run.
  for (const c of ['\u2028', '\u2029', '\u200B', '\uFEFF', '\n', '\r', '\u000B', '\u000C', '\u0085']) assert.equal(trailOf(`x${c}`), 0, `U+${c.codePointAt(0).toString(16)}`);
  assert.deepEqual(trailSpaces('\u3000 \u202F\t\u00A0\u202F'), ['\u00A0', '\u202F', '\u3000']);
  assert.deepEqual(trailSpaces(' \t'), []);
});

test('U+1680 OGHAM SPACE MARK, the one space separator drawn as a visible dash, is not seen as a space; every other one is drawn blank and is (R3-2)', () => {
  const unseen = (before, after) => drawnDiff(before, after).rows.filter((r) => r.op !== 'skip').map((r) => [r.op, r.text, !!r.unseen]);
  // Inside a line the dash is plain to see: the pair differs in what one sees, so no note says otherwise.
  assert.deepEqual(unseen('a b\n', 'a b\n'), [['-', 'a b', false], ['+', 'a b', false]], 'a space swapped for the dash');
  assert.deepEqual(unseen('a b\n', 'a b\n'), [['-', 'a b', false], ['+', 'a b', false]], 'a no-break space swapped for the dash');
  // At a line's end it is in the trailing run, drawn ⍽ and named by its code point (the tooltip), as every other space
  // separator is: there the dash is not drawn, so it reads as the others do. A space swapped for it reads the same (the
  // run's · and ⍽ show which is which), and so does a line ending in another space separator swapped for it: both rows
  // end in ⍽, and only the note tells them apart.
  assert.deepEqual([trailOf('x = 1 '), trailDrawn(' '), trailSpaces('  ')], [1, '⍽', [' ']]);
  assert.deepEqual(unseen('x = 1 \n', 'x = 1 \n'), [['-', 'x = 1 ', false], ['+', 'x = 1 ', true]], 'at a line\'s end: a space for it');
  for (const c of [' ', ' ', '　']) {
    const code = `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    assert.equal(unseen(`x = 1${c}\n`, 'x = 1 \n')[1][2], true, `${code} at the end, swapped for it`);
    assert.equal(unseen('x = 1 \n', `x = 1${c}\n`)[1][2], true, `it at the end, swapped for ${code}`);
  }
  // Inside a line it is drawn as the dash, also when the line ends in a space separator: only the run is drawn ⍽.
  assert.equal(unseen('a b \n', 'a b \n')[1][2], false, 'the dash before a trailing space');
  assert.equal(unseen('a b​\n', 'a b ​\n')[1][2], false, 'a format character after it: not the run, the dash is drawn');
  // Every other space separator is blank, so a line where one replaced a space reads the same: an ideographic space
  // (U+3000) too, a wider blank than a space but a blank.
  for (let cp = 0; cp <= 0xFFFF; cp += 1) {
    const c = String.fromCharCode(cp);
    if (c === ' ' || !/\p{Zs}/u.test(c)) continue;
    assert.equal(unseen('a b\n', `a${c}b\n`)[1][2], cp !== 0x1680, `U+${cp.toString(16).toUpperCase().padStart(4, '0')} inside a line`);
  }
});

test('growth: a long run of spaces that does not end the line costs in proportion to its length, not its square', () => {
  // A pattern anchored at the end tried from every start ("/[ \t]+$/") goes over the run again from each of its spaces.
  const g = growth(`${' '.repeat(40_000)}x`, `${' '.repeat(20_000)}x`, (line) => trailOf(line), { slack: 1.5 });
  assert.ok(g.ok, g.detail);
});
