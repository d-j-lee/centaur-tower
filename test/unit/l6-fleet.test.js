// Wave B, lane L6: the fleet row's cut order (UI-11). Names are tried at 14 and then 10 cells; then the idle sessions fold
// into a count; then the least urgent sessions go into "외 n" (never one that waits for the human); names narrow to 8 and
// 6 cells only after that, and an unread report goes into "외 n" only once even 6-cell names leave it no room. One function in words.js, so the status line's second row and the cockpit's row B follow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fleetLine } from '../../web/js/words.js';
import { cells, paint } from '../../src/cli/term.js';
import { setLang } from '../../web/js/i18n.js';

const NOW = Date.parse('2026-12-05T15:28:00Z');
const fleet = (entries) => ({ entries });
const e = (badge, label, state, o = {}) => ({ id: String(badge), badge, label, state, since: NOW - 60_000, ...o });

/** The sketch's fleet: two that wait for the human, a report, three at work, two at rest. */
const SKETCH = [
  e(1, 'refund-api', 'needs_you', { since: NOW - 7 * 60_000 }),
  e(2, 'release-cleanup', 'needs_you', { since: NOW - 3 * 60_000 }),
  e(3, 'docs-site', 'your_turn', { unread: true }),
  e(4, 'shop-api', 'working'),
  e(5, 'mobile-app', 'working'),
  e(6, 'infrastructure', 'working'),
  e(7, 'data-pipeline', 'idle'),
  e(8, 'notes', 'idle'),
];

test('UI-11: names keep 10 cells and the least urgent sessions go into "외 n" before any name is cut to 6', () => {
  setLang('ko');
  // 119 cells (a 120-column status line's second row): every session by a name of up to 10 cells, the idle ones folded.
  assert.equal(paint(fleetLine(fleet(SKETCH), { now: NOW, width: 119, cells })), '⚑1 refund-api 7분 │ ⚑2 release-c… 3분 │ ◆3 docs-site 보고 │ ●4 shop-api │ ●5 mobile-app │ ●6 infrastru… │ ○ 2');
  // A row a little narrower: the least urgent working session goes, the names stay as they were.
  const line = paint(fleetLine(fleet(SKETCH), { now: NOW, width: 108, cells }));
  assert.ok(cells(line) <= 108, line);
  assert.equal(line, '⚑1 refund-api 7분 │ ⚑2 release-c… 3분 │ ◆3 docs-site 보고 │ ●4 shop-api │ ●5 mobile-app │ 외 1 │ ○ 2');
  // At 80 columns (a cockpit row B of 79): still 10-cell names, more of the rest in "외 n".
  assert.equal(paint(fleetLine(fleet(SKETCH), { now: NOW, width: 79, cells })), '⚑1 refund-api 7분 │ ⚑2 release-c… 3분 │ ◆3 docs-site 보고 │ 외 3 │ ○ 2');
  // Never a 6-cell name while one of 10 fits with fewer sessions shown.
  assert.doesNotMatch(line, /refun…|relea…/);
});

test('UI-11: the order of the cuts, at every width from wide to narrow', () => {
  setLang('ko');
  const seen = [];
  for (let width = 200; width >= 20; width -= 1) {
    const line = paint(fleetLine(fleet(SKETCH), { now: NOW, width, cells }));
    assert.ok(cells(line) <= width, `${width}: ${line}`);
    // A session that waits for the human keeps its badge until only the counts are left.
    if (!/^⚑ ?\d/.test(line) || line.includes('│')) {
      assert.ok(line.includes('⚑1 ') && line.includes('⚑2 '), `${width}: ${line}`);
    }
    if (seen.at(-1) !== line) seen.push(line);
  }
  const step = (re) => seen.findIndex((l) => re.test(l));
  const whole = step(/release-clean… /);
  const ten = step(/release-c… /);
  const folded = step(/○ 2$/);
  const hidden = step(/외 \d/);
  const eight = step(/release… /);
  const six = step(/relea… /);
  assert.ok(whole === 0, seen[0]);
  assert.ok(whole < ten && ten <= folded && folded <= hidden && hidden < eight && eight < six, JSON.stringify({ whole, ten, folded, hidden, eight, six, seen }, null, 1));
  // Hidden before narrowed: every line with an 8-cell name has hidden every session at work. An unread report waits for
  // the human's reading: it keeps its badge while any name, however short, leaves room for it.
  for (const l of seen.filter((x) => /release… /.test(x))) assert.doesNotMatch(l, /●4|●5|●6/, l);
  const report = seen.findLastIndex((l) => /◆3 /.test(l));
  assert.ok(report >= six && /relea… /.test(seen[report]), `the report goes into "외 n" only after names of 6 cells: ${seen[report]}`);
});

test('UI-11: a fleet that is all waiting for the human narrows its names, never hides one, and ends in the counts', () => {
  setLang('ko');
  const all = [1, 2, 3, 4].map((n) => e(n, `waiting-session-${n}`, 'needs_you'));
  for (let width = 120; width >= 10; width -= 1) {
    const line = paint(fleetLine(fleet(all), { now: NOW, width, cells }));
    assert.ok(cells(line) <= width, `${width}: ${line}`);
    assert.doesNotMatch(line, /외 \d/, `${width}: ${line}`);
  }
  assert.equal(paint(fleetLine(fleet(all), { now: NOW, width: 12, cells })), '⚑ 4');
});

test('UI-11: in English, and with Korean names, the same order', () => {
  setLang('en');
  const line = paint(fleetLine(fleet(SKETCH), { now: NOW, width: 119, cells }));
  assert.equal(line, '⚑1 refund-api 7m │ ⚑2 release-c… 3m │ ◆3 docs-site report │ ●4 shop-api │ ●5 mobile-app │ ●6 infrastru… │ ○ 2');
  setLang('ko');
  const korean = SKETCH.map((x, i) => ({ ...x, label: ['환불-서비스', '배포-정리-작업', '문서-사이트', '상점-API', '모바일-앱', '인프라', '데이터', '메모'][i] }));
  for (const width of [80, 100, 120]) {
    const l = paint(fleetLine(fleet(korean), { now: NOW, width: width - 1, cells }));
    assert.ok(cells(l) <= width - 1, `${width}: ${l}`);
    assert.ok(l.startsWith('⚑1 환불-'), `${width}: ${l}`);
    assert.ok(l.includes('│ ⚑2 배포-'), `${width}: ${l}`);
  }
});

test('UI-11: unread reports keep their badges at shorter names before any goes into "외 n" (the cockpit\'s row B at 120 columns)', () => {
  setLang('ko');
  const report = { unread: true, basis: 'inferred' };
  const reports = [
    e(1, '데이터-파이프라인-정리', 'your_turn', report), e(2, '인프라-테라폼-모듈', 'your_turn', report), e(3, '결제-서비스-리팩터링', 'your_turn', report),
    ...[4, 5, 6, 7, 8].map((n) => e(n, `쉬는-세션-${n}`, 'idle')),
  ];
  // Row B of a cockpit 120 columns wide or a little narrower, beside who watches.
  for (const width of [86, 80, 74]) {
    const line = paint(fleetLine(fleet(reports), { now: NOW, width, cells }));
    assert.ok(cells(line) <= width, line);
    assert.match(line, /^◆1 .* │ ◆2 .* │ ◆3 .* │ ○ 5$/, `${width}: ${line}`);
  }
});
