// The control queue's rows (web/js/queue.js): sessions of one account stopped together by one usage limit are one row,
// which opens to the rows as they were; every other session keeps its own row, in the order of 0.6.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FOLD_NEAR_MS, foldWords, queueRows } from '../../web/js/queue.js';
import { setLang } from '../../web/js/i18n.js';

process.env.TZ = 'UTC';
const NOW = Date.parse('2026-12-23T11:00:00Z');
const LIFTS = Date.parse('2026-12-23T14:00:00Z');
const row = (id, attention, over = {}) => ({ id, label: id, status: { state: 'your_turn' }, attention, rateLimit: null, ...over });
/** A session its account's usage limit stopped, `since` minutes ago. */
const stopped = (id, { until = LIFTS, type = 'five_hour', account = 'bbbbbbbb', since = 12, more = {} } = {}) => row(id, [{ code: 'rate_limited', level: 2, since: NOW - since * 60_000, until, ...more }], { account, rateLimit: { type, resetsAt: until } });
const brief = (rows) => rows.map((r) => (r.fold ? r.members.map((m) => m.s.id) : r.s.id));
test.after(() => setLang('ko'));

test('queueRows: sessions of one account stopped by one limit that lifts within a minute are one row', () => {
  assert.equal(FOLD_NEAR_MS, 60_000);
  const rows = queueRows([stopped('api', { since: 12 }), stopped('web', { since: 5, until: LIFTS + 30_000 }), stopped('infra', { since: 9, until: LIFTS + 60_000 })]);
  assert.equal(rows.length, 1);
  const { members, ...fold } = rows[0];
  assert.deepEqual(fold, { fold: true, key: `limit:bbbbbbbb:five_hour:${LIFTS}`, account: 'bbbbbbbb', type: 'five_hour', until: LIFTS + 60_000, since: NOW - 12 * 60_000, auto: false, level: 2 });
  assert.deepEqual(members.map((m) => [m.s.id, m.a.code]), [['api', 'rate_limited'], ['infra', 'rate_limited'], ['web', 'rate_limited']], 'the longest stopped first, as the rows stood');
});

test('queueRows: another account, another limit, a minute apart, an unknown time or an unknown limit is not folded', () => {
  const a = stopped('a');
  for (const [why, b] of Object.entries({
    'another account': stopped('b', { account: 'aaaaaaaa' }),
    'another limit': stopped('b', { type: 'seven_day' }),
    'more than a minute later': stopped('b', { until: LIFTS + 60_001 }),
    'no time': stopped('b', { until: null }),
    'no limit kind': stopped('b', { type: null }),
    'a lifted limit': row('b', [{ code: 'limit_lifted', level: 2, since: NOW }], { account: 'bbbbbbbb', rateLimit: { type: 'five_hour', resetsAt: LIFTS } }),
  })) assert.deepEqual(brief(queueRows([a, b])).sort(), ['a', 'b'], why);
  for (const unknown of [{ until: null }, { type: null }]) assert.equal(queueRows([stopped('a', unknown), stopped('b', unknown)]).length, 2, `two of ${JSON.stringify(unknown)}`);
  // A chain of near times is not one stop: each group is held to its first.
  assert.deepEqual(brief(queueRows([stopped('x', { since: 3 }), stopped('y', { until: LIFTS + 50_000, since: 2 }), stopped('z', { until: LIFTS + 100_000, since: 1 })])), [['x', 'y'], 'z']);
  // Whichever of two the board lists first, the other is held to the one that lifts first.
  assert.deepEqual(brief(queueRows([stopped('later', { until: LIFTS + 10 * 60_000, since: 12 }), stopped('earlier', { since: 5 })])), ['later', 'earlier'], 'ten minutes apart');
  // One account: its rows name none, and fold as well.
  assert.deepEqual(brief(queueRows([stopped('a', { account: undefined }), stopped('b', { account: undefined })])), [['a', 'b']]);
});

test('queueRows: a session with something more urgent keeps its own row, and a row alone is the one of 0.6.0', () => {
  const urgent = row('ask', [{ code: 'permission', level: 3, since: NOW - 1000 }, { code: 'rate_limited', level: 2, since: NOW, until: LIFTS }], { account: 'bbbbbbbb', rateLimit: { type: 'five_hour', resetsAt: LIFTS } });
  const report = row('docs', [{ code: 'review', level: 1, since: NOW - 60 * 60_000 }]);
  const old = row('old', [{ code: 'failing', level: 2, since: NOW - 20 * 60_000 }]);
  const none = [row('quiet', []), row('info', [{ code: 'unverified', level: 0 }]), row('gate', [{ code: 'approval', level: 3, since: NOW }])];
  const rows = queueRows([report, stopped('api', { since: 12 }), ...none, urgent, stopped('web', { since: 5 }), old]);
  assert.deepEqual(brief(rows), ['ask', 'old', ['api', 'web'], 'docs'], 'by level, then the one waiting longest');
  assert.deepEqual(rows[1], { fold: false, key: 'oldfailing', s: old, a: old.attention[0], level: 2, since: NOW - 20 * 60_000 });
  const alone = stopped('api');
  assert.deepEqual(queueRows([alone]), [{ fold: false, key: 'apirate_limited', s: alone, a: alone.attention[0], level: 2, since: NOW - 12 * 60_000 }]);
  // The gate's request is on the dock, not in the queue: the session's next signal is.
  assert.equal(queueRows([row('both', [{ code: 'approval', level: 3, since: NOW }, { code: 'failing', level: 2, since: NOW }])])[0].a.code, 'failing');
  assert.deepEqual(queueRows([]), []);
});

test('foldWords: how many, which, until when, and whose limit it is, in Korean and English', () => {
  const accounts = [{ id: 'bbbbbbbb', folder: '.claude-work', name: null, kind: null }, { id: 'aaaaaaaa', folder: '.claude', name: null, kind: null }];
  const said = (ids, o = {}, list = accounts) => foldWords(queueRows(ids.map((id, i) => stopped(id, { since: 12 - i, ...o })))[0], list, NOW);
  assert.deepEqual(said(['api', 'web', 'infra']), { count: '세션 3개', names: 'api · web · infra', what: '사용 한도로 멈춤 · 14:00에 풀림', where: '.claude-work · 5시간 한도' });
  assert.equal(said(['api', 'web'], {}, null).where, '5시간 한도', 'one account is not named');
  const five = said(['a', 'b', 'c', 'd', 'e'], { type: 'seven_day' });
  assert.deepEqual([five.count, five.names, five.where], ['세션 5개', 'a · b · c · 외 2', '.claude-work · 7일 한도']);
  setLang('en');
  assert.deepEqual(said(['api', 'web', 'infra']), { count: '3 sessions', names: 'api · web · infra', what: 'Stopped by a usage limit · lifts at 14:00', where: '.claude-work · 5-hour limit' });
  setLang('ko');
  // Claude Code goes on by itself: said of the row only when it is so of every session in it.
  const auto = { more: { auto: true } };
  assert.equal(said(['a', 'b'], auto).what, '사용 한도로 멈춤 · 14:00에 스스로 이어 감(추정)');
  assert.equal(foldWords(queueRows([stopped('a', auto), stopped('b')])[0], accounts, NOW).what, '사용 한도로 멈춤 · 14:00에 풀림');
  assert.equal(said(['a', 'b'], { type: 'monthly' }).where, '.claude-work', 'a limit the page has no word for');
});
