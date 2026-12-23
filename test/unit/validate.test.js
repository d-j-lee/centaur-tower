// The input checks the human routes call, and the pilot's routes will once there are any (src/server/validate.js, D31,
// D111): one set of refusals for both doors, with the same status, words and code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../desk-door.js';
import { isSafeId } from '../../src/store/state.js';
import { ROUTES_DIR } from '../../src/server/http.js';
import { HUMANS } from '../../src/server/auth.js';
import { MAX_DIRECTIVE, MAX_NORTH_STAR, itemText, northStarText, directionText, shownIn, whenOf, originIn, revIn, seenRevIn, safeId, requireSession } from '../../src/server/validate.js';

const ctx = {
  HttpError, isSafeId,
  tooLong: (status, what, limit) => new HttpError(status, `${what} is longer than ${limit} characters`, { code: 'too_long', limit }),
  requireSession: (id) => { if (id !== 'sess-1') throw new HttpError(404, 'unknown session', { code: 'unknown_session' }); return id; },
};
const refusal = (fn) => { try { fn(); } catch (err) { return [err.status, err.message, err.said?.code ?? null, err.said?.limit ?? null]; } return null; };

test('itemText: trimmed; a blank text is refused without a code; past 4000 characters it is too_long with its limit', () => {
  assert.equal(MAX_DIRECTIVE, 4000);
  assert.equal(itemText(ctx, '  테스트부터 \n'), '테스트부터');
  for (const blank of ['   ', undefined, null]) assert.deepEqual(refusal(() => itemText(ctx, blank)), [400, 'directive text is empty', null, null]);
  assert.equal(itemText(ctx, 'x'.repeat(4000)).length, 4000);
  assert.deepEqual(refusal(() => itemText(ctx, 'x'.repeat(4001))), [400, 'directive is longer than 4000 characters', 'too_long', 4000]);
});
test('northStarText: trimmed; a blank text is refused without a code; past 2000 characters it is too_long with its limit', () => {
  assert.equal(MAX_NORTH_STAR, 2000);
  assert.equal(northStarText(ctx, ' API 호환 유지 '), 'API 호환 유지');
  assert.deepEqual(refusal(() => northStarText(ctx, '  ')), [400, 'north star text is empty', null, null]);
  assert.equal(northStarText(ctx, 'x'.repeat(2000)).length, 2000);
  assert.deepEqual(refusal(() => northStarText(ctx, 'x'.repeat(2001))), [400, 'north star is longer than 2000 characters', 'too_long', 2000]);
});
test('directionText: trimmed; a blank text is refused without a code; past 4000 characters it is too_long with its limit', () => {
  assert.equal(directionText(ctx, '  이번 주 결제 리팩터링 \n'), '이번 주 결제 리팩터링');
  assert.deepEqual(refusal(() => directionText(ctx, ' ')), [400, 'direction text is empty', null, null]);
  assert.equal(directionText(ctx, 'x'.repeat(4000)).length, 4000);
  assert.deepEqual(refusal(() => directionText(ctx, 'x'.repeat(4001))), [400, 'direction is longer than 4000 characters', 'too_long', 4000]);
});
test('shownIn: whether a direction\'s save says it is made over a revision only shown — true, or left out (false); anything else is refused without a code', () => {
  assert.deepEqual([shownIn(ctx, true), shownIn(ctx, undefined), shownIn(ctx, false)], [true, false, false]);
  for (const bad of ['true', 1, null, {}, 'yes']) assert.deepEqual(refusal(() => shownIn(ctx, bad)), [400, 'shown is true, or left out', null, null], String(bad));
});
test('whenOf: undefined is the fallback; anything but now, turnEnd or hold is bad_when', () => {
  assert.equal(whenOf(ctx, undefined, 'now'), 'now');
  assert.equal(whenOf(ctx, undefined, undefined), undefined);
  for (const w of ['now', 'turnEnd', 'hold']) assert.equal(whenOf(ctx, w, 'now'), w);
  assert.deepEqual(refusal(() => whenOf(ctx, 'later', 'now')), [400, 'when must be one of now, turnEnd, hold', 'bad_when', null]);
});
test('revIn: a whole number of 1 or more, also as a string; anything else is no_rev', () => {
  assert.equal(revIn(ctx, '3'), 3);
  assert.equal(revIn(ctx, 7), 7);
  for (const bad of [0, -1, 1.5, '', ' ', 'x', undefined, null]) assert.deepEqual(refusal(() => revIn(ctx, bad)), [400, 'say which revision you saw (rev)', 'no_rev', null], String(bad));
});
test('seenRevIn: the revision the human saw, 0 when there was none; anything else is no_rev', () => {
  assert.deepEqual([seenRevIn(ctx, 0), seenRevIn(ctx, '0'), seenRevIn(ctx, 4)], [0, 0, 4]);
  for (const bad of [-1, 1.5, '', ' ', 'x', undefined, null]) assert.deepEqual(refusal(() => seenRevIn(ctx, bad)), [400, 'say which revision you saw (rev)', 'no_rev', null], String(bad));
});
test('revIn and seenRevIn: given a most (`max`), a revision above it is no_rev in the same words; at it, it is taken; without one there is none', () => {
  const max = 2 ** 31 - 1;
  assert.deepEqual([revIn(ctx, max, { max }), seenRevIn(ctx, String(max), { max }), seenRevIn(ctx, 0, { max }), revIn(ctx, max + 1), seenRevIn(ctx, Number.MAX_SAFE_INTEGER)], [max, max, 0, max + 1, Number.MAX_SAFE_INTEGER]);
  for (const fn of [revIn, seenRevIn]) {
    for (const bad of [max + 1, String(max + 1), Number.MAX_SAFE_INTEGER, 2 ** 53]) assert.deepEqual(refusal(() => fn(ctx, bad, { max })), [400, 'say which revision you saw (rev)', 'no_rev', null], `${fn.name} ${bad}`);
  }
});
// What 0.5.3 said to an origin a person's route did not take (862d271 routes/desk.js): a person is answered so still.
const PERSON_ORIGINS = 'origin must be one of typed, pool, memo, assistant';
const as = (kind) => ({ ...ctx, actor: { kind, id: kind, label: kind } });
test('originIn: undefined passes as it is; an origin it does not know is refused without a code, in 0.5.3\'s words for a person', () => {
  for (const kind of HUMANS) {
    assert.equal(originIn(as(kind), undefined), undefined);
    assert.equal(originIn(as(kind), 'assistant'), 'assistant');
    for (const bad of ['robot', null]) assert.deepEqual(refusal(() => originIn(as(kind), bad)), [400, PERSON_ORIGINS, null, null], `${kind} ${bad}`);
  }
});
test('originIn: only the pilot actor gives the origin pilot; a person who sends it is refused as in 0.5.3, in the same words and without a code (D111)', () => {
  for (const kind of HUMANS) assert.deepEqual(refusal(() => originIn(as(kind), 'pilot')), [400, PERSON_ORIGINS, null, null], kind);
  assert.deepEqual(refusal(() => originIn(ctx, 'pilot')), [400, PERSON_ORIGINS, null, null], 'a ctx that names no actor is not the pilot');
});
test('originIn: the pilot actor\'s words have the origin pilot alone — left out it is pilot, any other is refused as pilot_origin: a pilot never makes its words more human (D57, D111)', () => {
  assert.equal(originIn(as('pilot'), 'pilot'), 'pilot');
  assert.equal(originIn(as('pilot'), undefined), 'pilot');
  for (const other of ['typed', 'pool', 'memo', 'assistant', 'robot', null]) {
    assert.deepEqual(refusal(() => originIn(as('pilot'), other)), [400, 'the origin of the pilot\'s words is pilot', 'pilot_origin', null], String(other));
  }
});
test('safeId and requireSession: an unsafe id is unsafe_id in the route\'s words; an unknown session is unknown_session', () => {
  assert.equal(safeId(ctx, 'sess-1', 'be pinned'), 'sess-1');
  assert.deepEqual(refusal(() => safeId(ctx, 'odd id', 'be pinned')), [400, 'this session id cannot be pinned', 'unsafe_id', null]);
  assert.equal(requireSession(ctx, 'sess-1'), 'sess-1');
  assert.deepEqual(refusal(() => requireSession(ctx, 'nobody')), [404, 'unknown session', 'unknown_session', null]);
});
test('no route module keeps a validator of its own: the human routes and the pilot\'s call the same ones (D31, D111)', () => {
  for (const name of fs.readdirSync(ROUTES_DIR).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(ROUTES_DIR, name), 'utf8');
    for (const fn of ['itemText', 'northStarText', 'directionText', 'whenOf', 'originIn', 'revIn', 'seenRevIn', 'safeId', 'unsafeId']) assert.doesNotMatch(src, new RegExp(`function ${fn}\\(|const ${fn} =`), `${name} ${fn}`);
  }
});
