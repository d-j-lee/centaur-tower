// Wave B, lane L6: how a terminal lays out the shared words of wave B (web/js/words.js sinceWords, accountWords, metaWords,
// compactionWords): their groups, parted by one separator piece, are dropped from the right on a row that has no room
// (the order is the words' own), or wrapped whole onto more lines in the stream. A group is never re-worded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupsOf, fitGroups, wrapGroups } from '../../src/cli/groups.js';
import { cells, paint } from '../../src/cli/term.js';
import { sinceWords, accountWords } from '../../web/js/words.js';
import { setLang } from '../../web/js/i18n.js';

const SEP = ['dim', ' · '];

test('groupsOf parts the words at their separator piece only', () => {
  assert.deepEqual(groupsOf([['', 'a'], SEP, ['red', 'b'], ['dim', ' (x)'], SEP, ['', 'c']]), [[['', 'a']], [['red', 'b'], ['dim', ' (x)']], [['', 'c']]]);
  assert.deepEqual(groupsOf(null), []);
  assert.deepEqual(groupsOf([['dim', ', '], ['', 'x']]), [[['dim', ', '], ['', 'x']]], 'another dim piece is not a separator');
});

test('fitGroups keeps whole groups from the left; the first alone is cut to the row', () => {
  const words = [['', '바뀐 파일 3'], SEP, ['', '자동 턴 2 (⚙2)'], SEP, ['', '압축 1']];
  assert.equal(paint(fitGroups(words, 100)), '바뀐 파일 3 · 자동 턴 2 (⚙2) · 압축 1');
  const twenty = paint(fitGroups(words, 30));
  assert.equal(twenty, '바뀐 파일 3 · 자동 턴 2 (⚙2)');
  assert.equal(paint(fitGroups(words, 14)), '바뀐 파일 3');
  const cut = paint(fitGroups(words, 8));
  assert.ok(cells(cut) <= 8 && cut.endsWith('…'), cut);
  assert.deepEqual(fitGroups(null, 10), []);
  assert.deepEqual(fitGroups(words, 8, { whole: true }), [], 'whole: nothing rather than part of a group');
  assert.equal(paint(fitGroups(words, 14, { whole: true })), '바뀐 파일 3');
});

test('wrapGroups puts whole groups on each line, Korean double-width text counted as the terminal draws it', () => {
  setLang('ko');
  const since = sinceWords({ checks: { before: 'verified', now: 'stale' }, rateLimited: 1, runsEnded: { completed: 2, failed: 1, lost: 1, killed: 0 },
    outbound: { push: 2, pr: 1 }, filesChanged: 14, turns: { human: 0, auto: { ci_review: 1, task_done: 3, peer: 1 } }, compactions: 2 });
  for (const width of [40, 60, 79, 99, 119]) {
    const lines = wrapGroups(since, width, { first: [['bold', '마지막으로 본 뒤'], SEP] });
    for (const l of lines) assert.ok(cells(paint(l)) <= width, `${width}: ${paint(l)} (${cells(paint(l))})`);
    // Nothing dropped, nothing re-worded: the lines read back as the words.
    const back = lines.map((l) => paint(l)).join(' ').replace(/\s+/g, ' ');
    for (const g of groupsOf(since)) assert.ok(back.includes(paint(g)), `${width}: ${paint(g)} in ${back}`);
    assert.ok(paint(lines[0]).startsWith('마지막으로 본 뒤'), paint(lines[0]));
    assert.ok(!paint(lines[0]).endsWith(' · '), 'a head alone on its line has no separator after it');
  }
  assert.equal(wrapGroups(since, 200).length, 1);
  assert.ok(wrapGroups(since, 40).length > 2);
  setLang('en');
  const band = accountWords({ stopped: { type: 'five_hour', resetsAt: Date.parse('2026-12-05T14:20:00') + 0, sessionId: 'b' }, intake: { fiveHourPct: 80, sevenDayPct: 12 } }, Date.parse('2026-12-05T13:00:00'), { sessionId: 'a' });
  for (const width of [30, 50, 80]) for (const l of wrapGroups(band, width)) assert.ok(cells(paint(l)) <= width, paint(l));
  setLang('ko');
});
