// The input checks the human routes and the pilot's routes share (src/server/validate.js, D31, D111): one set of
// refusals for both doors, with the same status, words and code. The desk does not check; the routes do, through these.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../desk-door.js';
import { isSafeId } from '../../src/store/state.js';
import { ROUTES_DIR } from '../../src/server/http.js';
import { MAX_DIRECTIVE, MAX_NORTH_STAR, itemText, northStarText, whenOf, originIn, revIn, safeId, requireSession } from '../../src/server/validate.js';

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
test('originIn: undefined passes as it is; an origin it does not know is refused without a code', () => {
  assert.equal(originIn(ctx, undefined), undefined);
  assert.equal(originIn(ctx, 'assistant'), 'assistant');
  const r = refusal(() => originIn(ctx, 'robot'));
  assert.deepEqual([r[0], r[2]], [400, null]);
  assert.match(r[1], /^origin must be one of typed, pool, memo, assistant/);
});
test('originIn: pilot is an origin', () => assert.equal(originIn(ctx, 'pilot'), 'pilot'));
test('safeId and requireSession: an unsafe id is unsafe_id in the route\'s words; an unknown session is unknown_session', () => {
  assert.equal(safeId(ctx, 'sess-1', 'be pinned'), 'sess-1');
  assert.deepEqual(refusal(() => safeId(ctx, 'odd id', 'be pinned')), [400, 'this session id cannot be pinned', 'unsafe_id', null]);
  assert.equal(requireSession(ctx, 'sess-1'), 'sess-1');
  assert.deepEqual(refusal(() => requireSession(ctx, 'nobody')), [404, 'unknown session', 'unknown_session', null]);
});
test('no route module keeps a validator of its own: the human routes and the pilot\'s call the same ones (D31, D111)', () => {
  for (const name of fs.readdirSync(ROUTES_DIR).filter((n) => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(ROUTES_DIR, name), 'utf8');
    for (const fn of ['itemText', 'northStarText', 'whenOf', 'originIn', 'revIn', 'safeId', 'unsafeId']) assert.doesNotMatch(src, new RegExp(`function ${fn}\\(|const ${fn} =`), `${name} ${fn}`);
  }
});
