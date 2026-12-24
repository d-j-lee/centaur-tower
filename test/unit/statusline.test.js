// `centaur statusline`: one line under Claude Code's prompt, from Claude Code's stdin and the tower's glance.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, growth, T0 } from '../helpers.js';
import { running, pidIn, leftovers } from '../procs.js';
import { statusLineInput } from '../../src/demo/fabricate.js';
import { statusRows, runStatusline, shellFor, runThen, refuseStatusline, factParts } from '../../src/cli/statusline.js';
import { setupSnippet, setupText, quoteFor, centaurOnPath, STATUS_REFRESH_SEC } from '../../src/cli/statussetup.js';
import { paint, cells, strip, steady, HIDDEN_MARK } from '../../src/cli/term.js';
import { setLang, t } from '../../web/js/i18n.js';
import { accountWords, fleetLine, fleetPlan, STATE_GLYPH } from '../../web/js/words.js';
import { groupsOf } from '../../src/cli/groups.js';
import { writeGlance, readGlance, GLANCE_SCHEMA } from '../../src/store/glance.js';
import { readIntake } from '../../src/store/intake.js';
import { State } from '../../src/store/state.js';
import { parseArgs, OPTIONS } from '../../src/cli/args.js';
import { termFaces } from '../../src/cli/termface.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '44444444-aaaa-4bbb-8ccc-000000000004';
const OTHER = '55555555-aaaa-4bbb-8ccc-000000000005';
const STRANGER = '66666666-aaaa-4bbb-8ccc-000000000006';
const NOW = T0 + 1000;
const entry = (o = {}) => ({
  id: SID, label: 'shop-api', title: null, state: 'working', basis: 'observed', reason: 'busy', since: T0 - 60_000, signal: null,
  intent: '원장 반올림 규칙을 맞춥니다', tool: { name: 'Edit', since: T0 - 4000 }, evidence: 'stale', editsAfter: 2,
  context: { pct: 41, window: 200_000, exact: false }, agents: { running: 1, failed: 0 }, jobs: { running: 0, unknown: 0 }, approvals: [],
  queued: 0, memos: 0, cost: { usd: null, live: false }, mode: null, unread: false, score: 0, rank: 1, badge: 1, ...o,
});
const other = entry({ id: OTHER, label: 'mobile-app', state: 'needs_you', reason: 'permission', since: T0 - 90_000, signal: { code: 'permission', level: 3 }, intent: null, tool: null, evidence: 'na', badge: 2 });
const waiting = entry({ state: 'needs_you', reason: 'approval', since: T0 - 18_000, signal: { code: 'approval', level: 3 }, tool: null, evidence: 'na', agents: { running: 0, failed: 0 }, approvals: [{ rule: 'force-push', since: T0 - 18_000, deadline: T0 + 43_000 }] });
const glanceFile = (sessions, over = {}) => ({
  schema: GLANCE_SCHEMA, at: T0, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' },
  fleet: { needs_you: sessions.filter((e) => e.state === 'needs_you').length, working: sessions.filter((e) => e.state === 'working').length, your_turn: 0, idle: 0, approvals: 0, queued: 0 },
  rate: { fiveHourPct: 23.5, sevenDayPct: 41.2 }, sessions, ...over,
});
/** A state directory holding this glance (none: no glance). */
const homeWith = (sessions) => { const home = tmpDir('centaur-home-'); if (sessions) writeGlance(home, glanceFile(sessions), { now: T0 }); return home; };
/** The same, written now, for a command that reads the real clock: every time in it moved to now. */
const homeNow = (sessions) => {
  const home = tmpDir('centaur-home-');
  const shift = Date.now() - T0;
  const moved = sessions.map((e) => ({ ...e, since: e.since + shift, tool: e.tool && { ...e.tool, since: e.tool.since + shift }, approvals: e.approvals.map((a) => ({ ...a, since: a.since + shift, deadline: a.deadline + shift })) }));
  writeGlance(home, glanceFile(moved, { at: Date.now() }), { now: Date.now() });
  return home;
};
/** The limits Claude Code reported to this session: windows that reset after the tests' clock (a window already reset is not said, D64). */
const RATE = { fiveHourPct: 23.5, fiveHourResetsAt: T0 + 2 * 3600_000, sevenDayPct: 41.2, sevenDayResetsAt: T0 + 3 * 86_400_000 };
const RATE_LIMITS = { five_hour: { used_percentage: 23.5, resets_at: RATE.fiveHourResetsAt / 1000 }, seven_day: { used_percentage: 41.2, resets_at: RATE.sevenDayResetsAt / 1000 } };
const stdin = (over = {}) => JSON.stringify(statusLineInput(fake({ id: SID, cwd: '/work/shop-api' }), { rate_limits: RATE_LIMITS, ...over }));
/** The account's band as the second row says it for this session (accountWords), in the language set. */
const band = (account = { stopped: null, intake: RATE }, now = NOW) => paint(accountWords(account, now, { sessionId: SID }));
/** The line as text, without colours. */
const line = (o) => statusRows({ text: stdin(), now: NOW, write: false, ...o }).rows.map((r) => paint(r));
const widthOf = (pieces) => pieces.reduce((n, p) => n + cells(Array.isArray(p) ? p[1] : p), 0);

test.afterEach(() => setLang('ko'));

test('this session from the glance, with Claude Code\'s own context and cost: the exact text in Korean and English', () => {
  const home = homeWith([other, entry()]);
  setLang('ko');
  assert.deepEqual(line({ home, cols: 124 }), ['● shop-api · 작업 중 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit 5초 · 수정 후 미검증 · 이후 수정 2건 · 컨텍스트 8%']);
  assert.deepEqual(line({ home, cols: 124, rows: 2 })[1], `⚑2 mobile-app 1분 │ ●1 shop-api │ ${band()}`);
  setLang('en');
  assert.deepEqual(line({ home, cols: 124 }), ['● shop-api · Working · ▸ 원장 반올림 규칙을 맞춥니다 · Edit 5s · Unchecked edits · 2 edit(s) since · Context 8%']);
  assert.deepEqual(line({ home, cols: 124, rows: 2 })[1], `⚑2 mobile-app 1m │ ●1 shop-api │ ${band()}`);
});

/**
 * Eight sessions with Korean names — two waiting on the human, an unread report, three at work, two at rest — in a glance;
 * or the first `n` of them. `stopped`: the account's usage-limit stop. `fiveHourOnly`: Claude Code and the glance know only
 * the 5-hour limit, so the band is the full band without its 7-day group.
 */
function eightSessions(n = 8, { stopped = null, fiveHourOnly = false } = {}) {
  const e = (badge, label, state, o = {}) => entry({ id: `0000000${badge}-0000-4000-8000-00000000000${badge}`, badge, label, state, since: T0 - 60_000, signal: null, tool: null, ...o });
  const fleet = [
    e(1, '환불-서비스-API', 'needs_you', { since: T0 - 7 * 60_000, signal: { code: 'question', level: 3 } }),
    e(2, '배포-정리-작업', 'needs_you', { since: T0 - 3 * 60_000, signal: { code: 'permission', level: 3 } }),
    e(3, '문서-사이트', 'your_turn', { unread: true }),
    e(4, '상점-API', 'working'), e(5, '모바일-앱', 'working'), e(6, '인프라-테라폼', 'working'),
    e(7, '데이터', 'idle'), e(8, '메모', 'idle'),
  ].slice(0, n);
  const counts = { needs_you: 0, working: 0, your_turn: 0, idle: 0, approvals: 0, queued: 0 };
  for (const s of fleet) counts[s.state] += 1;
  const rate = fiveHourOnly ? { fiveHourPct: RATE.fiveHourPct, fiveHourResetsAt: RATE.fiveHourResetsAt } : RATE;
  const home = tmpDir('centaur-home-');
  writeGlance(home, glanceFile(fleet, { fleet: counts, rate, account: { stopped } }), { now: T0 });
  const limits = fiveHourOnly ? { five_hour: RATE_LIMITS.five_hour } : RATE_LIMITS;
  const text = JSON.stringify(statusLineInput(fake({ id: fleet[Math.min(3, n - 1)].id, cwd: '/work/상점-API' }), { rate_limits: limits }));
  return { fleet, home, text, rate };
}

/** The cells of a session's name on a fleet row, "…" included: 0 when the row does not draw it by its badge. */
function nameCells(row, e) {
  const at = row.indexOf(`${STATE_GLYPH[e.state]}${e.badge} `);
  if (at < 0) return 0;
  const after = row.slice(at + `${STATE_GLYPH[e.state]}${e.badge} `.length);
  const chars = [...e.label];
  let n = 0;
  while (n < chars.length && after.startsWith(chars.slice(0, n + 1).join(''))) n += 1;
  const shown = chars.slice(0, n).join('');
  return cells(after.slice(shown.length).startsWith('…') ? `${shown}…` : shown);
}

test('--rows 2: the band gives up its groups from the right, down to its first, before the fleet leaves a session out — an unread report keeps its badge at 100 and 120 columns', () => {
  const { home, text } = eightSessions();
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const full = band({ stopped: null, intake: RATE }).split(' · ');
    for (const cols of [100, 120, 140]) {
      const second = paint(statusRows({ text, home, now: NOW, cols, rows: 2, write: false }).rows[1]);
      assert.ok(cells(second) <= cols - 4, `${lang} ${cols}: ${second}`);
      assert.match(second, /◆3 /, `${lang} ${cols}: the unread report keeps its badge — ${second}`);
      const said = second.split(' │ ').at(-1).split(' · ');
      assert.deepEqual(said, full.slice(0, said.length), `${lang} ${cols}: the band's groups from the left — ${second}`);
      // A group of the band is said only while every session at work shows by its badge.
      if (said.length > 1) assert.doesNotMatch(second, /외 \d|\+\d more/, `${lang} ${cols}: ${second}`);
    }
  }
});

/** The cells the fleet takes with every session at work named in full or at 14 cells, the resting ones folded into "○ n". */
function wholeCells(fleet) {
  const active = fleet.filter((e) => e.state !== 'idle');
  const idle = fleet.length - active.length;
  return widthOf(fleetLine({ entries: active, counts: {} }, { now: NOW, width: 1000, cells })) + (idle ? 3 + cells(`○ ${idle}`) : 0);
}
/** The fewest cells in which the fleet draws every session at work by its badge (fleetPlan keepActive: names of 6 cells). */
function narrowestCells(fleet) {
  for (let width = 1; width <= 400; width += 1) {
    const plan = fleetPlan({ entries: fleet, counts: {} }, { now: NOW, width, cells, keepActive: true });
    if (plan) return widthOf(plan.pieces);
  }
  throw new Error('no width draws every session at work');
}
/** The band's first `k` groups, as pieces. */
const firstGroups = (pieces, k) => groupsOf(pieces).slice(0, k).flatMap((g, i) => (i ? [['dim', ' · '], ...g] : g));
/** The columns whose second row holds a fleet of `fleet` cells, its bar and these band pieces, the line's margin included. */
const colsFor = (fleet, pieces) => fleet + 3 + widthOf(pieces) + 4;
/** Every session at work named in full or at 14 cells, and none hidden. */
function assertWhole(second, fleet, at) {
  assert.doesNotMatch(second, /외 \d|\+\d more/, `${at}: ${second}`);
  for (const e of fleet.filter((x) => x.state !== 'idle')) assert.equal(nameCells(second, e), Math.min(14, cells(e.label)), `${at}: ${e.label} — ${second}`);
}

test('--rows 2: a group the band gives up goes to no resting session\'s name, and one is kept beside the sessions at work at their widest names with the resting ones folded', () => {
  const { fleet, home, text } = eightSessions();
  const row = (cols) => paint(statusRows({ text, home, now: NOW, cols, rows: 2, write: false }).rows[1]);
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const pieces = accountWords({ stopped: null, intake: RATE }, NOW, { sessionId: fleet[3].id });
    const full = paint(pieces).split(' · ');
    assert.equal(full.length, 2, full.join(' · '));
    // Where both groups fit beside every name in full or at 14 cells only with the resting sessions folded, the band keeps
    // both; a column less, the 7-day group gives way to those names, and the resting sessions stay folded in its room.
    const cols = colsFor(wholeCells(fleet), pieces);
    for (const [c, said] of [[cols, full], [cols - 1, full.slice(0, 1)], [cols - 12, full.slice(0, 1)]]) {
      const second = row(c);
      assert.ok(cells(second) <= c - 4, `${lang} ${c}: ${second}`);
      assert.deepEqual(second.split(' │ ').at(-1).split(' · '), said, `${lang} ${c}: ${second}`);
      assertWhole(second, fleet, `${lang} ${c}`);
      assert.ok(!/│ ○7 |│ ○8 /.test(second), `${lang} ${c}: the resting sessions stay folded — ${second}`);
      assert.match(second, /○ 2 │/, `${lang} ${c}: ${second}`);
    }
    // Not even at the narrowest names: the band keeps its first group, and the fleet lays itself out in what is left.
    const second = row(120);
    assert.ok(cells(second) <= 116, `${lang} 120: ${second}`);
    assert.deepEqual(second.split(' │ ').at(-1).split(' · '), full.slice(0, 1), `${lang} 120: ${second}`);
    assert.match(second, /○ 2 │/, `${lang} 120: ${second}`);
  }
});

test('--rows 2: the band keeps its 7-day group only when it costs no session at work any of its name — 4, 5 and 8 sessions at 80 to 160 columns, against the row with only the 5-hour limit', () => {
  for (const n of [4, 5, 8]) {
    const { fleet, home, text } = eightSessions(n);
    const only5h = eightSessions(n, { fiveHourOnly: true });
    const active = fleet.filter((e) => e.state !== 'idle');
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      const full = band({ stopped: null, intake: RATE }).split(' · ');
      for (let cols = 80; cols <= 160; cols += 5) {
        const at = `${n} sessions, ${lang} ${cols}`;
        const second = paint(statusRows({ text, home, now: NOW, cols, rows: 2, write: false }).rows[1]);
        const without = paint(statusRows({ text: only5h.text, home: only5h.home, now: NOW, cols, rows: 2, write: false }).rows[1]);
        assert.ok(without.endsWith(` │ ${full[0]}`), `${at}: the reference row says the 5-hour limit alone — ${without}`);
        assert.ok(cells(second) <= cols - 4, `${at}: ${second}`);
        const said = second.split(' │ ').at(-1).split(' · ');
        assert.deepEqual(said, full.slice(0, said.length), `${at}: the band's groups from the left — ${second}`);
        if (n === 8 && said.length < full.length) assert.ok(!/│ ○7 |│ ○8 /.test(second), `${at}: the room the 7-day group freed goes to no resting session's name — ${second}`);
        if (said.length < 2) continue;
        // Beside the 7-day group every session at work is named, none narrower than with the 5-hour limit alone.
        assert.doesNotMatch(second, /외 \d|\+\d more/, `${at}: ${second}`);
        const reference = active.every((e) => nameCells(without, e) > 0);
        for (const e of active) {
          assert.ok(nameCells(second, e) > 0, `${at}: ${e.badge} — ${second}`);
          if (reference) assert.ok(nameCells(second, e) >= nameCells(without, e), `${at}: ${e.label} is cut for the 7-day group\n  ${second}\n  ${without}`);
        }
      }
    }
  }
  // The rows the review measured (four sessions at 120 columns, five at 130): a column short of both groups beside the
  // whole names, where the 7-day group would fit beside names cut to 6 cells, the names stay whole beside the 5-hour limit.
  for (const n of [4, 5]) {
    const { fleet, home, text } = eightSessions(n);
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      const pieces = accountWords({ stopped: null, intake: RATE }, NOW, { sessionId: fleet[3].id });
      const cols = colsFor(wholeCells(fleet), pieces) - 1;
      assert.ok(colsFor(narrowestCells(fleet), pieces) <= cols, `${n} sessions, ${lang}: the 7-day group would fit beside 6-cell names at ${cols}`);
      const second = paint(statusRows({ text, home, now: NOW, cols, rows: 2, write: false }).rows[1]);
      assertWhole(second, fleet, `${n} sessions, ${lang} ${cols}`);
      assert.ok(second.endsWith(` │ ${paint(firstGroups(pieces, 1))}`), `${n} sessions, ${lang} ${cols}: ${second}`);
    }
  }
});

test('--rows 2: a usage-limit stop\'s groups give way to the names of the sessions at work too — eight sessions, each group after the stop\'s own', () => {
  const stopped = { type: 'five_hour', resetsAt: T0 + 3600_000, sessionId: '00000001-0000-4000-8000-000000000001', observedAt: T0 - 60_000 };
  const { fleet, home, text } = eightSessions(8, { stopped });
  const only5h = eightSessions(8, { stopped, fiveHourOnly: true });
  const active = fleet.filter((e) => e.state !== 'idle');
  const row = (cols, f = { home, text }) => paint(statusRows({ text: f.text, home: f.home, now: NOW, cols, rows: 2, write: false }).rows[1]);
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const pieces = accountWords({ stopped, intake: RATE }, NOW, { sessionId: fleet[3].id });
    const groups = groupsOf(pieces).length;
    assert.equal(groups, 4, paint(pieces));
    const whole = wholeCells(fleet);
    // At the columns where the first k groups fit beside every name in full or at 14 cells, the band says k groups; a
    // column less, its k-th gives way to those names (each could have stayed beside names cut to 10 cells or less).
    for (let k = 2; k <= groups; k += 1) {
      const cols = colsFor(whole, firstGroups(pieces, k));
      for (const [c, said] of [[cols, firstGroups(pieces, k)], [cols - 1, firstGroups(pieces, k - 1)]]) {
        const second = row(c);
        assert.ok(cells(second) <= c - 4, `${lang} ${c}: ${second}`);
        assert.ok(second.endsWith(` │ ${paint(said)}`), `${lang} ${c} (${k} groups): ${second}`);
        assertWhole(second, fleet, `${lang} ${c}`);
        assert.match(second, /○ 2 │/, `${lang} ${c}: ${second}`);
      }
    }
    // With the 7-day limit said, no session at work is cut for it.
    for (let cols = 150; cols <= 240; cols += 5) {
      const second = row(cols);
      const without = row(cols, only5h);
      assert.ok(cells(second) <= cols - 4, `${lang} ${cols}: ${second}`);
      if (!second.endsWith(` │ ${paint(pieces)}`) || !active.every((e) => nameCells(without, e) > 0)) continue;
      for (const e of active) assert.ok(nameCells(second, e) >= nameCells(without, e), `${lang} ${cols}: ${e.label}\n  ${second}\n  ${without}`);
    }
  }
});

test('--rows 2: the account band beside the fleet — a stop this session met as observed, one another session met marked (추정), each limit with when it resets (accountWords, D64)', () => {
  const stopFor = (sessionId) => ({ type: 'five_hour', resetsAt: T0 + 3600_000, sessionId, observedAt: T0 - 60_000 });
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const [met, marked] of [[SID, false], [OTHER, true]]) {
      const home = tmpDir('centaur-home-');
      writeGlance(home, glanceFile([other, entry()], { account: { stopped: stopFor(met) } }), { now: T0 });
      const second = line({ home, cols: 200, rows: 2 })[1];
      const want = band({ stopped: stopFor(met), intake: RATE });
      assert.ok(second.endsWith(` │ ${want}`), `${lang} ${met}: ${second}`);
      assert.equal(/\(추정\)|\(est\.\)/.test(want), marked, want);
    }
    // Narrow, the band's groups go from the right, whole, and the band goes before the fleet has less than 40 cells.
    const home = tmpDir('centaur-home-');
    writeGlance(home, glanceFile([other, entry()], { account: { stopped: stopFor(OTHER) } }), { now: T0 });
    const full = band({ stopped: stopFor(OTHER), intake: RATE }).split(' · ');
    for (let cols = 30; cols <= 200; cols += 1) {
      const second = line({ home, cols, rows: 2 })[1];
      assert.ok(cells(second) <= cols - 4, `${lang} ${cols}: ${second}`);
      const [fleet, ...rest] = second.split(' │ ');
      const said = rest.length > 2 ? rest.slice(2).join(' │ ') : '';
      if (said) {
        const groups = said.split(' · ');
        assert.deepEqual(groups, full.slice(0, groups.length), `${lang} ${cols}: a prefix of the band's groups — ${second}`);
        assert.ok(cells(second) - cells(said) - 3 >= 40 || cols - 4 - cells(said) - 3 >= 40, `${lang} ${cols}: the fleet keeps 40 cells — ${second}`);
      }
      assert.ok(fleet.includes('⚑'), `${lang} ${cols}: ${second}`);
    }
  }
  // A window that has reset, and no other report: their use is not known.
  setLang('ko');
  const home = homeWith([other, entry()]);
  const later = statusRows({ text: stdin(), home, now: T0 + 4 * 86_400_000, cols: 124, rows: 2, write: false }).rows.map((r) => paint(r));
  assert.ok(later.at(-1).endsWith('한도 사용률 모름'), later.join('\n'));
  // In English it goes on after the fleet in lower case, and starts a row of its own with a capital: a glance as fresh as
  // the clock, with sessions and with none.
  setLang('en');
  const fresh = (sessions) => {
    const h = tmpDir('centaur-home-');
    writeGlance(h, glanceFile(sessions, { at: T0 + 4 * 86_400_000, rate: null }), { now: T0 + 4 * 86_400_000 });
    return statusRows({ text: stdin(), home: h, now: T0 + 4 * 86_400_000 + 1000, cols: 124, rows: 2, write: false }).rows.map((r) => paint(r));
  };
  const en = fresh([other, entry()]);
  assert.ok(en.at(-1).endsWith(' │ limit use unknown'), en.join('\n'));
  const alone = fresh([]);
  assert.equal(alone.at(-1), 'Limit use unknown', alone.join('\n'));
  setLang('ko');
  // Nor does the first row say a 5-hour use whose window has reset.
  const reset = statusRows({ text: stdin(), home: homeWith(null), now: T0 + 4 * 86_400_000, cols: 124, write: false }).rows.map((r) => paint(r));
  assert.doesNotMatch(reset[0], /5시간/, reset[0]);
  assert.match(line({ home: homeWith(null), cols: 124 })[0], / · 5시간 24% · /, 'before it resets, it is said');
});

test('--rows 2 with several accounts: the line speaks for its own session\'s account — no other account\'s stop, no other\'s limits', () => {
  const stop = { type: 'five_hour', resetsAt: T0 + 3600_000, sessionId: OTHER, observedAt: T0 - 60_000 };
  const used = { fiveHourPct: 5, fiveHourResetsAt: T0 + 7200_000, sevenDayPct: 9, sevenDayResetsAt: T0 + 86_400_000, at: T0 };
  const accounts = [{ id: 'bbbbbbbb', folder: '.claude-work', name: null, kind: null, stopped: stop, intake: null }, { id: 'aaaaaaaa', folder: '.claude', name: null, kind: null, stopped: null, intake: used }];
  const second = (sessions, o = {}) => { const home = tmpDir('centaur-home-'); writeGlance(home, glanceFile(sessions, { rate: null, account: { stopped: stop }, accounts }), { now: T0 }); return line({ home, cols: 200, rows: 2, ...o })[1]; };
  const none = stdin({ rate_limits: undefined });
  const work = { ...other, account: 'bbbbbbbb' };
  // The session of the account that did not stop: its own report, else its account's; never the other's stop, which 0.6.0 marked (추정).
  const mine = [work, entry({ account: 'aaaaaaaa' })];
  assert.ok(second(mine).endsWith(` │ ${band()}`), second(mine));
  assert.ok(second(mine, { text: none }).endsWith(` │ ${band({ stopped: null, intake: used })}`));
  // A session of the stopped account that did not meet the limit itself: its account's stop, marked; the limit is not said twice.
  const said = second([work, entry({ account: 'bbbbbbbb' })], { text: stdin({ rate_limits: { five_hour: { used_percentage: 100, resets_at: stop.resetsAt / 1000 } } }) });
  assert.match(said, / │ 사용 한도로 멈춤 · .*에 풀림 \(추정\) · 5시간 한도$/);
  // A session the tower does not know, and one whose account the glance does not carry: its own limits, no stop.
  for (const sessions of [[work], [work, entry({ account: 'cccccccc' })], [work, entry()]]) assert.ok(second(sessions).endsWith(` │ ${band()}`), second(sessions));
  assert.ok(second([work], { text: none }).endsWith(' │ 한도 사용률 모름'));
});

test('--rows 2 with one account: a session the tower has not read has the account\'s band only when its transcript is in a folder the tower reads; any other has its own report and no stop', () => {
  const stop = { type: 'five_hour', resetsAt: T0 + 3600_000, sessionId: OTHER, observedAt: T0 - 60_000 };
  const used = { fiveHourPct: 96, fiveHourResetsAt: stop.resetsAt, sevenDayPct: 62, sevenDayResetsAt: T0 + 86_400_000, at: T0 };
  const second = ({ folders, at, sessions = [other], own = false }) => {
    const home = tmpDir('centaur-home-');
    writeGlance(home, glanceFile(sessions, { rate: used, account: { stopped: stop }, ...(folders === undefined ? {} : { folders }) }), { now: T0 });
    const text = stdin({ ...(own ? {} : { rate_limits: undefined }), ...(at === undefined ? {} : at === null ? { transcript_path: undefined } : { transcriptPath: at }) });
    return line({ home, cols: 200, rows: 2, text })[1];
  };
  const theirs = ` │ ${band({ stopped: stop, intake: used })}`;
  assert.match(theirs, /사용 한도로 멈춤.*\(추정\).*96%/);
  const work = ['/home/dj/.claude-work'];
  const file = `/projects/-work-shop-api/${SID}.jsonl`;
  // The tower was started for one folder of two: a session of the other says nothing of that account's, for as long as it runs so.
  for (const at of [`/home/dj/.claude${file}`, `/home/dj/.claude-work2${file}`, `/home/dj/.Claude-Work${file}`, '/home/dj/.claude-work', `/x/home/dj/.claude-work${file}`]) {
    assert.ok(second({ folders: work, at }).endsWith(' │ 한도 사용률 모름'), `${at}: ${second({ folders: work, at })}`);
    assert.ok(second({ folders: work, at, own: true }).endsWith(` │ ${band()}`), at);
  }
  assert.ok(second({ folders: ['/home/dj/.claude'], at: `/home/dj/.claude-work${file}` }).endsWith(' │ 한도 사용률 모름'), 'a folder is a whole segment');
  // A new session of a folder the tower reads, not read yet.
  for (const folders of [work, ['/home/dj/.claude', ...work], ['/home/dj/.claude-work/'], ['/']]) assert.ok(second({ folders, at: `/home/dj/.claude-work${file}` }).endsWith(theirs), JSON.stringify(folders));
  // A drive's path and a share's have no case and either separator.
  for (const [folder, at] of [
    ['C:\\Users\\DJ\\.claude-work', 'c:\\users\\dj\\.claude-work\\projects\\-work\\s.jsonl'], ['C:\\Users\\DJ\\.claude-work', 'C:/Users/dj/.claude-work/projects/-work/s.jsonl'],
    ['\\\\nas\\Home\\.claude-work', '//NAS/home/.claude-work/projects/-work/s.jsonl'],
  ]) assert.ok(second({ folders: [folder], at }).endsWith(theirs), `${folder} · ${at}`);
  assert.ok(second({ folders: ['C:\\Users\\DJ\\.claude-work'], at: 'C:\\Users\\DJ\\.claude\\projects\\-work\\s.jsonl' }).endsWith(' │ 한도 사용률 모름'));
  // As before: a session the glance lists, wherever its transcript is; an older tower's glance; an input that names no transcript.
  assert.ok(second({ folders: work, at: `/home/dj/.claude${file}`, sessions: [other, entry()] }).endsWith(theirs));
  assert.ok(second({ at: `/home/dj/.claude${file}` }).endsWith(theirs));
  assert.ok(second({ folders: work, at: null }).endsWith(theirs));
});

test('a tower approval waiting for this session takes the intention\'s place, and the most urgent other session follows when there is room', () => {
  const home = homeWith([waiting, other]);
  setLang('ko');
  assert.deepEqual(line({ home, cols: 124 }), ['⚑ shop-api · 나를 기다림 19초 · ⚑ 관제탑 승인 대기 · force-push · 0:42 · 컨텍스트 8% · $0.01 (실시간)']);
  assert.deepEqual(line({ home, cols: 160 }), ['⚑ shop-api · 나를 기다림 19초 · ⚑ 관제탑 승인 대기 · force-push · 0:42 · 컨텍스트 8% · $0.01 (실시간) │ ⚑ mobile-app 권한 요청 1분']);
  assert.deepEqual(line({ home, cols: 44 }), ['⚑ 나를 기다림 19초 · ⚑ force-push · 0:42']);
  assert.deepEqual(line({ home, cols: 30 }), ['⚑ force-push · 0:42'], 'narrow: the approval is the last thing to go');
  setLang('en');
  assert.deepEqual(line({ home, cols: 124 }), ['⚑ shop-api · Needs you 19s · ⚑ Tower approval waiting · force-push · 0:42 · Context 8% · $0.01 (live)']);
});

test('Claude Code\'s own percentage known: the line shows one context figure, its own', () => {
  setLang('ko');
  const home = homeWith([entry({ signal: { code: 'context_high', level: 2, n: 88 }, evidence: 'na' })]);
  for (const cols of [80, 124, 200]) {
    const text = statusRows({ text: stdin({ usedPct: 91 }), home, now: NOW, cols, write: false }).rows.map((r) => paint(r))[0];
    assert.equal(text.split('컨텍스트').length - 1, 1, `${cols}: ${text}`);
    assert.ok(text.includes('컨텍스트 91%') && !text.includes('88%'), `${cols}: ${text}`);
  }
  assert.equal(line({ home: homeWith([entry({ signal: { code: 'context_high', level: 2, n: 88 }, evidence: 'na' })]), cols: 200 })[0].split('컨텍스트').length - 1, 1, 'and with 8 % from Claude Code');
  // Without Claude Code's percentage the tower's figure stands, once.
  const theirs = statusRows({ text: stdin({ context_window: undefined }), home, now: NOW, cols: 200, write: false }).rows.map((r) => paint(r))[0];
  assert.ok(theirs.includes('컨텍스트 88%') && theirs.split('컨텍스트').length - 1 <= 2, theirs);
});

test('Claude Code\'s percentage gives the context warning its level by the attention rule\'s thresholds, whether or not the tower raised one; below them there is none; a louder signal of the tower\'s keeps its place', () => {
  setLang('ko');
  // The tower guessed a 200k window and raised context_high at 88 % (level 2) or 81 % (level 1), or saw 40 % of a 1M
  // window and raised nothing; Claude Code knows the real figure.
  const towers = [
    { signal: { code: 'context_high', level: 2, n: 88 } },
    { signal: { code: 'context_high', level: 1, n: 81 } },
    { signal: null, context: { pct: 40, window: 1_000_000, exact: false } },
  ];
  const pieces = (home, usedPct) => statusRows({ text: stdin({ usedPct }), home, now: NOW, cols: 200, rows: 1, write: false }).rows[0];
  const context = (home, usedPct) => pieces(home, usedPct).filter((p) => Array.isArray(p) && /컨텍스트/.test(p[1]));
  for (const tower of towers) {
    const home = homeWith([entry({ ...tower, evidence: 'na' })]);
    assert.deepEqual([12, 79, 80, 85, 91, 92, 95, 99].map((pct) => [pct, context(home, pct)]), [
      [12, [['dim', '컨텍스트 12%']]],
      [79, [['dim', '컨텍스트 79%']]],
      [80, [['bold', '컨텍스트 80%']]],
      [85, [['bold', '컨텍스트 85%']]],
      [91, [['bold', '컨텍스트 91%']]],
      [92, [['red', '컨텍스트 92%']]],
      [95, [['red', '컨텍스트 95%']]],
      [99, [['red', '컨텍스트 99%']]],
    ], tower.signal ? `the tower's ${tower.signal.n} % at level ${tower.signal.level}` : 'no signal from the tower');
  }
  // The line shows one signal, the loudest: one of the tower's at least as loud as the warning keeps its place, and the
  // figure is said once, in its level's colour (as everywhere). A waiting approval takes every signal's place.
  const loop = homeWith([entry({ signal: { code: 'error_loop', level: 2, n: 3 }, evidence: 'na' })]);
  for (const [pct, style] of [[85, 'bold'], [95, 'red']]) {
    const got = pieces(loop, pct);
    assert.deepEqual([got.some((p) => Array.isArray(p) && p[1] === '잇달아 실패 3회'), context(loop, pct)], [true, [[style, `컨텍스트 ${pct}%`]]], `${pct} % beside a failure loop`);
  }
  const asked = homeWith([entry({ ...waiting, signal: null, evidence: 'na' })]);
  assert.deepEqual(context(asked, 95), [['red', '컨텍스트 95%']], 'beside a waiting approval');
  // A session whose turn has ended raises no signal (the attention rule), and its figure keeps its level's colour: the
  // human reads this line before typing the next prompt, when /compact is decided.
  for (const state of ['your_turn', 'idle']) {
    const done = homeWith([entry({ state, reason: state === 'idle' ? 'parked' : 'turn_done', signal: null, evidence: 'na', tool: null })]);
    assert.deepEqual([79, 85, 95].map((pct) => context(done, pct)), [[['dim', '컨텍스트 79%']], [['bold', '컨텍스트 85%']], [['red', '컨텍스트 95%']]], state);
  }
  // The same thresholds raise the tower's own signal: one source (src/core/metrics.js).
  const attention = fs.readFileSync(path.join(ROOT, 'src', 'core', 'attention.js'), 'utf8');
  const statusline = fs.readFileSync(path.join(ROOT, 'src', 'cli', 'statusline.js'), 'utf8');
  for (const [name, text] of [['attention.js', attention], ['statusline.js', statusline]]) {
    assert.match(text, /import \{[^}]*\bcontextLevel\b[^}]*\} from '(?:\.\/|\.\.\/core\/)metrics\.js';/, `${name} imports the level`);
  }
  assert.doesNotMatch(attention, /\b(?:80|92)\b/, 'and the attention rule keeps no copy of them');
});

test('another session waiting on a tower approval outranks this session\'s optional pieces, never its state words or its own approval', () => {
  setLang('ko');
  const towerWait = entry({ id: OTHER, label: 'mobile-app', state: 'needs_you', reason: 'approval', since: T0 - 42_000, signal: { code: 'approval', level: 3 }, intent: null, tool: null, evidence: 'na', agents: { running: 0, failed: 0 }, approvals: [{ rule: 'force-push', since: T0 - 42_000, deadline: null }], badge: 2 });
  const home = homeWith([towerWait, entry()]);
  assert.deepEqual(line({ home, cols: 80 }), ['● shop-api · 작업 중 · ▸ 원장 반올림 … │ ⚑ mobile-app 관제탑 승인 대기 43초']);
  assert.deepEqual(line({ home, cols: 120 }), ['● shop-api · 작업 중 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit 5초 │ ⚑ mobile-app 관제탑 승인 대기 43초']);
  for (let cols = 200; cols >= 16; cols -= 1) {
    const text = line({ home, cols })[0];
    assert.ok(cells(text) <= cols - 4, `${cols}: ${text}`);
    if (cols >= 24) assert.ok(text.includes('작업 중'), `${cols}: the state's words (${text})`);
    if (text.includes('mobile-app')) assert.ok(text.includes('· 작업 중'), `${cols}: never at the cost of the state's words (${text})`);
    if (cols >= 60) assert.ok(text.includes('│ ⚑ mobile-app 관제탑 승인 대기'), `${cols}: ${text}`);
  }
  // This session's own approval stays whole, its rule and countdown with it; the other one comes only beside it.
  const both = homeWith([waiting, towerWait]);
  for (let cols = 200; cols >= 16; cols -= 1) {
    const text = line({ home: both, cols })[0];
    assert.ok(cells(text) <= cols - 4, `${cols}: ${text}`);
    if (text.includes('mobile-app')) assert.ok(text.includes('나를 기다림') && text.includes('force-push · 0:42'), `${cols}: ${text}`);
    if (cols >= 26) assert.ok(text.includes('force-push') && text.includes('0:42'), `${cols}: ${text}`);
  }
  assert.deepEqual(line({ home: both, cols: 80 }), ['⚑ shop-api · 나를 기다림 19초 · ⚑ 관제탑 승인 대기 · force-push · 0:42']);
  assert.deepEqual(line({ home: both, cols: 120 }), ['⚑ shop-api · 나를 기다림 19초 · ⚑ 관제탑 승인 대기 · force-push · 0:42 │ ⚑ mobile-app 관제탑 승인 대기 43초']);
  // A permission prompt in Claude Code is not the tower's: it comes only when the whole line has room, as before.
  assert.deepEqual(line({ home: homeWith([other, entry()]), cols: 120 }), line({ home: homeWith([entry()]), cols: 120 }));
});

test('the two rows tell another session\'s finished turn in the same words: its alarm, else failing checks, else an unread report (W3 fix round 1, item D-12)', () => {
  const shapes = [
    [{ reason: 'turn_failed', evidence: 'failing' }, { ko: '오류로 턴이 끝남', en: 'Turn ended on an error' }],
    [{ reason: 'turn_done', signal: { code: 'check_failed', level: 2 }, evidence: 'failing' }, { ko: '검사 실패 · 변경 없음', en: 'Check failed · nothing changed' }],
    [{ reason: 'turn_done', evidence: 'failing' }, { ko: '실패 중', en: 'Failing' }],
    [{ reason: 'turn_done', evidence: 'na' }, { ko: '보고', en: 'report' }],
    [{ reason: 'interrupted', evidence: 'na' }, { ko: '중단됨', en: 'interrupted' }],
  ];
  for (const [shape, words] of shapes) {
    const done = entry({ id: OTHER, label: 'mobile-app', state: 'your_turn', since: T0 - 60_000, signal: null, intent: null, tool: null, unread: true, badge: 2, ...shape });
    const home = homeWith([done, entry()]);
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      const [first, second] = line({ home, cols: 200, rows: 2 });
      assert.ok(first.endsWith(`│ ◆ mobile-app ${words[lang]}`), `${lang} ${shape.reason}/${shape.evidence}: row 1 — ${first}`);
      assert.ok(second.startsWith(`◆2 mobile-app ${words[lang]} │`), `${lang} ${shape.reason}/${shape.evidence}: row 2 — ${second}`);
    }
  }
});

test('--rows 2 never hides the session that needs the human: where its badge would fold into "외 n", the fleet\'s counts stand instead (D-L4)', () => {
  const at = (o) => entry({ intent: null, tool: null, evidence: 'na', agents: null, ...o });
  const fleet = [
    at({ id: 'a1', label: 'billing', state: 'needs_you', reason: 'question', signal: { code: 'question', level: 3 }, badge: 2 }),
    at({ id: 'a2', label: 'search', state: 'working', badge: 3 }), at({ id: 'a3', label: 'deploy', state: 'working', badge: 4 }),
    at({ id: 'a4', label: 'mobile', state: 'your_turn', unread: true, badge: 5 }), at({ id: 'a5', label: 'docs', state: 'your_turn', unread: true, badge: 6 }),
    at({ id: 'a6', label: 'old', state: 'idle', badge: 7 }), entry(),
  ];
  const home = tmpDir('centaur-home-');
  writeGlance(home, glanceFile(fleet, { fleet: { needs_you: 1, working: 3, your_turn: 2, idle: 1, approvals: 0, queued: 0 } }), { now: T0 });
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (let cols = 10; cols <= 60; cols += 1) {
      const second = line({ home, cols, rows: 2 })[1];
      assert.ok(cells(second) <= Math.max(10, cols - 4), `${lang} ${cols}: ${second}`);
      assert.ok(second.includes('⚑'), `${lang} ${cols}: the session that needs the human is there — ${second}`);
      assert.doesNotMatch(second, /^(외 \d|\+\d+ more)/, `${lang} ${cols}: every active session folded — ${second}`);
    }
  }
});

test('a glance with sessions and no `fleet` counts (another writer, another version): the counts are made from its sessions, on both rows (W3 fix round 2, item D-2)', () => {
  const at = (o) => entry({ intent: null, tool: null, evidence: 'na', agents: null, ...o });
  const fleet = [
    at({ id: 'a1', label: 'billing', state: 'needs_you', reason: 'question', signal: { code: 'question', level: 3 }, badge: 2 }),
    at({ id: 'a2', label: 'search', state: 'working', badge: 3 }), at({ id: 'a3', label: 'deploy', state: 'working', badge: 4 }),
    at({ id: 'a4', label: 'mobile', state: 'your_turn', unread: true, badge: 5 }), at({ id: 'a5', label: 'docs', state: 'your_turn', unread: true, badge: 6 }),
    at({ id: 'a6', label: 'old', state: 'idle', badge: 7 }), entry(),
  ];
  const counted = tmpDir('centaur-home-');
  writeGlance(counted, glanceFile(fleet, { fleet: { needs_you: 1, working: 3, your_turn: 2, idle: 1, approvals: 0, queued: 0 } }), { now: T0 });
  const bare = tmpDir('centaur-home-');
  writeGlance(bare, glanceFile(fleet, { fleet: undefined }), { now: T0 });
  assert.equal(readGlance(bare, { now: NOW }).file.fleet, undefined, 'the glance has no counts');
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (let cols = 10; cols <= 60; cols += 1) {
      const second = line({ home: bare, cols, rows: 2 })[1];
      assert.equal(second, line({ home: counted, cols, rows: 2 })[1], `${lang} ${cols}: the row the counts would give`);
      assert.ok(second?.includes('⚑'), `${lang} ${cols}: the session that needs the human is there — ${second}`);
    }
    // A session the tower does not know yet: its facts beside the fleet's counts, not "no sessions".
    const stranger = statusRows({ text: stdin({ session_id: STRANGER }), home: bare, now: NOW, cols: 124, write: false }).rows.map((r) => paint(r));
    assert.deepEqual(stranger, statusRows({ text: stdin({ session_id: STRANGER }), home: counted, now: NOW, cols: 124, write: false }).rows.map((r) => paint(r)), lang);
    assert.match(stranger[0], /⚑ 1/, `${lang}: ${stranger[0]}`);
  }
});

test('two sessions that need the human and have no badge number are two sessions: a fold into "외 n" takes neither (W3 fix round 2, item D-3)', () => {
  // Badges run 1–9 and stay with their sessions (fleet.js): nine older sessions hold them, two newer ones need the human.
  const at = (o) => entry({ intent: null, tool: null, evidence: 'na', agents: null, ...o });
  const fleet = [
    at({ id: 'n1', label: 'billing', state: 'needs_you', reason: 'question', signal: { code: 'question', level: 3 }, badge: null }),
    at({ id: 'n2', label: 'search', state: 'needs_you', reason: 'question', signal: { code: 'question', level: 3 }, badge: null }),
    ...[2, 3, 4, 5, 6, 7, 8, 9].map((b) => at({ id: `w${b}`, label: `work${b}`, state: 'working', badge: b })), entry(),
  ];
  const home = tmpDir('centaur-home-');
  writeGlance(home, glanceFile(fleet), { now: T0 });
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const more = new RegExp(t('fleet.more', { n: 0 }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('0', '\\d+'));
    for (let cols = 10; cols <= 100; cols += 1) {
      const second = line({ home, cols, rows: 2 })[1];
      if (more.test(second)) assert.equal(second.match(/⚑/g)?.length, 2, `${lang} ${cols}: both sessions that need the human keep a badge beside the fold — ${second}`);
      else assert.ok(second.includes('⚑'), `${lang} ${cols}: ${second}`);
    }
  }
});

test('a session named like a badge is not taken for one: working has no colour (D78), so a badge\'s head is told by where it stands', () => {
  // A name in no colour that reads like a badge ("⚑2 ") stands after a badge; were it taken for one, the next session's
  // badge would be matched against it and the session that needs the human would be counted as left out.
  const at = (o) => entry({ intent: null, tool: null, evidence: 'na', agents: null, ...o });
  // No limit known: the band is one group, so the row is the fleet's own (fleetRow), which reads back its badges.
  const home = tmpDir('centaur-home-');
  writeGlance(home, glanceFile([at({ id: 'w1', label: '⚑2 ', state: 'working', badge: 1 }),
    at({ id: 'n2', label: 'billing', state: 'needs_you', reason: 'question', signal: { code: 'question', level: 3 }, badge: 2 })], { rate: null }), { now: T0 });
  setLang('ko');
  const second = statusRows({ text: stdin({ rate_limits: null }), home, now: NOW, cols: 200, rows: 2, write: false }).rows.map((r) => paint(r))[1];
  assert.ok(second.startsWith('●1 ⚑2  │ ⚑2 billing'), second);
});

test('a glance with entries that are not sessions: they are dropped, and both rows still print', () => {
  const home = tmpDir('centaur-home-');
  const sleeper = { pid: process.pid, kind: 'tower' };
  fs.writeFileSync(path.join(home, 'glance.json'), JSON.stringify({ ...glanceFile([]), at: NOW, writer: sleeper, sessions: [null, entry(), 5, 'x', [], { id: 7 }, { label: 'no id', state: 'idle' }, other] }));
  const g = readGlance(home, { now: NOW });
  assert.deepEqual(g.file.sessions.map((e) => e.id), [SID, OTHER]);
  setLang('ko');
  const rows = statusRows({ text: stdin(), home, now: NOW, cols: 124, rows: 2, write: false }).rows.map((r) => paint(r));
  assert.equal(rows.length, 2, JSON.stringify(rows));
  assert.ok(rows[0].startsWith('● shop-api · 작업 중'), rows[0]);
  assert.ok(rows[1].includes('mobile-app'), rows[1]);
});

test('never wider than COLUMNS − 4, at 40, 80 and 120 columns, with Hangul and emoji', () => {
  const wide = { label: '결제-서비스-🛒-리팩터링-프로젝트', intent: '🧪 테스트를 돌리고 🚀 배포 전 점검을 마칩니다 — 원장 반올림 규칙 포함 😀😀😀', tool: { name: 'mcp__깃허브__풀리퀘스트_만들기', since: T0 } };
  const fleets = [
    [entry(wide)], [entry({ ...wide, ...waiting, label: wide.label })], [entry(wide), { ...other, label: '모바일-앱-👩‍👩‍👧-가족' }],
    [entry({ ...wide, state: 'idle' })], [entry({ ...wide, state: 'your_turn', unread: true })], null,
  ];
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const sessions of fleets) {
      const home = homeWith(sessions);
      for (const cols of [40, 80, 120]) {
        for (const text of [stdin(), stdin({ session_name: '세션-이름-🧭-'.repeat(8) }), '']) {
          const { rows } = statusRows({ text, home, now: NOW, cols, rows: 2, write: false });
          for (const r of rows) {
            assert.ok(widthOf(r) <= cols - 4, `${lang} ${cols}: ${widthOf(r)} ${paint(r)}`);
            assert.ok(cells(paint(r)) <= cols - 4);
          }
          assert.ok(rows[0].length > 0, 'never an empty line');
        }
      }
    }
  }
});

test('narrowing drops pieces from the right, and never the state or a waiting approval', () => {
  setLang('ko');
  // The line's pieces from left to right: what goes, goes from the right end (the intention is cut before it goes).
  const leftToRight = ['▸', 'Edit', '수정 후 미검증', '이후 수정', '컨텍스트', '에이전트', '실시간', 'mobile-app'];
  const home = homeWith([entry(), other]);
  let before = Infinity;
  for (let cols = 220; cols >= 16; cols -= 1) {
    const text = line({ home, cols })[0];
    assert.ok(text.startsWith('● '), `${cols}: the state's glyph (${text})`);
    if (cols >= 24) assert.ok(text.includes('작업 중'), `${cols}: the state's words (${text})`);
    const kept = leftToRight.filter((w) => text.includes(w));
    assert.deepEqual(kept, leftToRight.slice(0, kept.length), `${cols}: ${text}`);
    assert.ok(kept.length <= before, `${cols}: a piece came back (${text})`);
    before = kept.length;
  }
  assert.equal(before, 0, 'at 16 columns only the state is left');
  const approval = homeWith([waiting, other]);
  for (let cols = 160; cols >= 16; cols -= 1) {
    const text = line({ home: approval, cols })[0];
    assert.ok(text.includes('0:42') && text.startsWith('⚑'), `${cols}: the approval's countdown (${text})`);
    if (cols >= 26) assert.ok(text.includes('force-push'), `${cols}: its rule (${text})`);
  }
});

test('a hostile intent and label are printed marked, never as control characters: each one cell, never its code point, which the status line has no room for', () => {
  const evil = entry({ label: 'shop\u001b]0;owned\u0007', intent: 'ok\u001b]0;pwned\u0007 \u202eevil\u202c\rnext\u001b[2J', tool: { name: 'Bash\u001b[31m', since: T0 } });
  const home = homeWith([evil]);
  for (const cols of [40, 80, 200]) {
    const { rows } = statusRows({ text: stdin({ session_name: 'x\u001b]8;;http://evil\u001b\\' }), home, now: NOW, cols, write: false });
    for (const color of [false, true]) {
      const out = paint(rows[0], { color, cols: cols - 4 });
      const raw = out.replace(/\u001b\[[0-9;]*m/g, '');
      assert.ok(!/[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u202a-\u202e]/.test(raw), `${cols}: ${JSON.stringify(out)}`);
      assert.ok(!raw.includes('⟨U+'), `${cols}: ${raw}`);
      // At 200 columns the label and the intent are there whole: each control character one mark, where it stood.
      const M = HIDDEN_MARK;
      if (cols === 200) assert.ok(raw.includes(`shop${M}]0;owned${M}`) && raw.includes(`ok${M}]0;pwned${M} ${M}evil${M}${M}next${M}[2J`), raw);
    }
  }
});

test('hidden characters in a session\'s name — a zero-width space, a word joiner, a BOM, tag characters — are one mark each on the status line, in a cell of its own that every terminal draws alike; the context and the cost keep their place beside it as with a plain name (the page and the terminal name each by its code point)', () => {
  setLang('ko');
  assert.equal(cells(HIDDEN_MARK), 1);
  assert.equal(steady(HIDDEN_MARK), HIDDEN_MARK, 'drawn in the steady alphabet');
  const none = homeWith(null);
  const tags = String.fromCodePoint(0xe0048, 0xe0049);
  const row = (name, cols) => line({ home: none, cols, text: stdin({ session_name: name }) })[0];
  for (const cols of [80, 60]) {
    const hidden = row(`probe\u200b${tags}name`, cols);
    const plain = row('probeXXXname', cols);
    assert.equal(hidden, plain.replace('probeXXXname', `probe${HIDDEN_MARK.repeat(3)}name`), `${cols}: the same pieces as a plain name of its length`);
    assert.ok(hidden.includes('컨텍스트 8%'), `${cols}: ${hidden}`);
    assert.ok(!hidden.includes('⟨U+') && !/[\u200b\u2060\ufeff\u{e0000}-\u{e007f}]/u.test(hidden), hidden);
  }
  assert.ok(row(`probe\u200b${tags}name`, 80).includes('$0.01'), 'the cost too, at 80 columns');
  assert.equal(row('a\u2060b\ufeffc', 80).split(' · ')[0], `a${HIDDEN_MARK}b${HIDDEN_MARK}c`);
  // England's flag, drawn with tags, is drawn as it is.
  const england = String.fromCodePoint(0x1f3f4, 0xe0067, 0xe0062, 0xe0065, 0xe006e, 0xe0067, 0xe007f);
  assert.equal(row(`go ${england}`, 80).split(' · ')[0], `go ${england}`);
  // A pull request's review state that has no words of its own (none comes through the intake, which keeps only the
  // states it has words for) would be said as written: each hidden character in it one mark too.
  const facts = (state) => paint(factParts({ context: {}, cost: {}, rate: {}, pr: { number: 1234, url: null, state }, worktree: null }).flatMap((p) => p.pieces));
  assert.equal(facts(`odd\u200b${tags}state`), `PR #1234 odd${HIDDEN_MARK.repeat(3)}state`);
  assert.equal(facts('pending'), 'PR #1234 리뷰 대기');
});

test('no glance: Claude Code\'s facts and that the tower and the gate are off; a tower without a glance says so', () => {
  setLang('ko');
  const none = homeWith(null);
  assert.deepEqual(line({ home: none, cols: 124, rows: 2 }), ['checkout-fix · 컨텍스트 8% · $0.01 · PR #1234 리뷰 대기 · ⑂my-feature · 관제탑 꺼짐 · 게이트 꺼짐', band()], 'with a second row the limits are on it, once');
  assert.deepEqual(line({ home: none, cols: 58 }), ['checkout-fix · 컨텍스트 8% · 관제탑 꺼짐 · 게이트 꺼짐']);
  assert.deepEqual(line({ home: none, cols: 44 }), ['checkout-fix · 관제탑 꺼짐 · 게이트 꺼짐']);
  assert.deepEqual(line({ home: none, cols: 36 }), ['che… · 관제탑 꺼짐 · 게이트 꺼짐'], 'the name is cut before the tower\'s words go');
  assert.deepEqual(line({ home: none, cols: 30 }), ['관제탑 꺼짐 · 게이트 꺼짐']);
  setLang('en');
  assert.deepEqual(line({ home: none, cols: 124 }), ['checkout-fix · Context 8% · $0.01 · 5h 24% · PR #1234 review pending · ⑂my-feature · tower off · gate off']);
  setLang('ko');
  new State(none).writeTower({ pid: process.pid, port: 7373 }, NOW);
  assert.deepEqual(line({ home: none, cols: 124 }), ['checkout-fix · 컨텍스트 8% · $0.01 · 5시간 24% · PR #1234 리뷰 대기 · 관제탑 켜짐 · 한눈 파일 없음 (glance.write)']);
  // Nothing on stdin at all (a person trying it in a terminal): still a line.
  assert.deepEqual(statusRows({ text: '', home: homeWith(null), now: NOW, write: false }).rows.map((r) => paint(r)), ['관제탑 꺼짐 · 게이트 꺼짐']);
  // Claude Code's figure takes its level's colour here too, whatever the tower knows of the session.
  const figure = (usedPct) => statusRows({ text: stdin({ usedPct }), home: homeWith(null), now: NOW, cols: 124, write: false }).rows[0].filter((p) => Array.isArray(p) && /컨텍스트/.test(p[1]));
  assert.deepEqual([8, 85, 93].map(figure), [[['dim', '컨텍스트 8%']], [['bold', '컨텍스트 85%']], [['red', '컨텍스트 93%']]]);
});

test('a stale glance is dimmed and says how old it is; a session the tower does not know yet gets its facts and the fleet', () => {
  setLang('ko');
  const home = homeWith([other, entry()]);
  const { rows } = statusRows({ text: stdin(), home, now: T0 + 21_000, cols: 124, write: false });
  assert.equal(paint(rows[0]), '● shop-api · 작업 중 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit 25초 · 수정 후 미검증 · 이후 수정 2건 · 21초 전 정보');
  assert.ok(rows[0].every((p) => p[0] === 'dim'), 'every piece dimmed');
  assert.equal(statusRows({ text: stdin(), home, now: T0 + 61_000, cols: 124, write: false }).rows.map((r) => paint(r))[0], 'checkout-fix · 컨텍스트 8% · $0.01 · 5시간 24% · PR #1234 리뷰 대기 · ⑂my-feature · 관제탑 꺼짐 · 게이트 꺼짐', 'gone after 60 s');
  const stranger = homeWith([other]);
  // Another session's piece comes after the line only where the whole line leaves room for it (the worktree said as every
  // surface says it, words.js metaWords: "⑂my-feature", eleven cells).
  assert.deepEqual(line({ home: stranger, cols: 116 }), ['checkout-fix · 컨텍스트 8% · $0.01 · 5시간 24% · PR #1234 리뷰 대기 · ⑂my-feature · ⚑ 1']);
  assert.deepEqual(line({ home: stranger, cols: 132 }), ['checkout-fix · 컨텍스트 8% · $0.01 · 5시간 24% · PR #1234 리뷰 대기 · ⑂my-feature · ⚑ 1 │ ⚑ mobile-app 권한 요청 1분']);
});

test('the context figure takes its level\'s colour whatever the state, except on a glance 15–60 s old: then the whole line is dim, Claude Code\'s own figure included (R-P15-10)', () => {
  setLang('ko');
  const home = homeWith([entry({ state: 'your_turn', reason: 'turn_done', intent: null, tool: null, evidence: 'na', editsAfter: 0, agents: { running: 0, failed: 0 } })]);
  const figure = (age) => statusRows({ text: stdin({ usedPct: 95 }), home, now: T0 + age, cols: 124, write: false }).rows[0].filter((p) => Array.isArray(p) && /컨텍스트 95%/.test(p[1]));
  assert.deepEqual(figure(1000), [['red', '컨텍스트 95%']], 'fresh: red, though the turn is over');
  assert.deepEqual(figure(20_000), [['dim', '컨텍스트 95%']], '15–60 s: dim with the rest of the line');
  assert.deepEqual(figure(61_000), [['red', '컨텍스트 95%']], 'past 60 s there is no glance, and Claude Code\'s figure has its colour again');
});

test('the status line writes the intake, at most once per 5 s, and reads no transcript (growth: 40 MB against 10 KB)', async (t) => {
  const home = homeWith([entry()]);
  const dir = tmpDir();
  const large = path.join(dir, 'large.jsonl');
  const small = path.join(dir, 'small.jsonl');
  const fd = fs.openSync(large, 'w');
  const chunk = Buffer.alloc(1024 * 1024, '{"type":"user","message":{"content":"x"}}\n');
  for (let i = 0; i < 40; i += 1) fs.writeSync(fd, chunk);
  fs.closeSync(fd);
  fs.writeFileSync(small, chunk.subarray(0, 10 * 1024));
  const run = (text) => statusRows({ text, home, now: NOW, cols: 120 });
  const g = growth(stdin({ transcriptPath: large }), stdin({ transcriptPath: small }), run);
  assert.ok(g.ok, g.detail);
  if (process.platform !== 'win32') {
    // A FIFO at transcript_path: opening it would wait for ever.
    const fifo = path.join(dir, 'fifo.jsonl');
    if (spawnSync('mkfifo', [fifo]).status === 0) assert.ok(run(stdin({ transcriptPath: fifo })).rows[0].length);
    else t.diagnostic('mkfifo is not available');
  }
  const state = new State(home);
  const written = [];
  for (let s = 0; s <= 12; s += 1) {
    statusRows({ text: stdin({ usd: 0.1 * (s + 1) }), home, now: T0 + 100_000 + s * 1000, cols: 120 });
    written.push(readIntake(state, SID)?.at);
  }
  assert.deepEqual([...new Set(written)], [T0 + 100_000, T0 + 105_000, T0 + 110_000]);
});

/** Runs the command in this process: stdin from a string, the output collected. `--then` waits `thenMs` (default: long, so a cold shell decides nothing). */
async function run(opts, text, env = {}, { thenMs = LONG_MS } = {}) {
  let out = '';
  await runStatusline(opts, { stdin: Readable.from([Buffer.from(text)]), out: { write: (s) => { out += s; } }, env: { ...process.env, NO_COLOR: '1', COLUMNS: '124', CENTAUR_LANG: 'ko', ...env }, thenTimeoutMs: thenMs });
  return out;
}
/** Long enough for any shell to start: a wait that decides nothing about speed. */
const LONG_MS = 30_000;

test('--then: the existing status line first, its lines as it wrote them, and ours when it fails or hangs past its time', async () => {
  const home = homeNow([entry()]);
  const ours = '● shop-api · 작업 중 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit';
  const node = (code) => `node -e "${code}"`;
  const both = await run({ home, then: node("console.log('  theirs 1  '); console.log(''); console.log('theirs 2')") }, stdin());
  const lines = both.split('\n');
  assert.deepEqual(lines.slice(0, 3), ['  theirs 1  ', '', 'theirs 2'], 'its lines unchanged, blank ones and spaces kept');
  assert.ok(lines[3].startsWith(ours), lines[3]);
  // It is given the same stdin.
  const echoed = await run({ home, then: node("let s='';process.stdin.on('data',(c)=>s+=c).on('end',()=>console.log(JSON.parse(s).session_id))") }, stdin());
  assert.equal(echoed.split('\n')[0], SID);
  const failed = await run({ home, then: node("console.log('half');process.exit(3)") }, stdin());
  assert.ok(failed.startsWith(ours) && !failed.includes('half'), failed);
  // One that never ends is given up on when its time is up (injected: no shell's start-up decides it).
  const hung = await run({ home, then: node('setInterval(()=>{},1000)') }, stdin(), {}, { thenMs: 200 });
  assert.ok(hung.startsWith(ours), hung);
  const missing = await run({ home, then: 'definitely-not-a-command-xyz' }, stdin());
  assert.ok(missing.startsWith(ours), missing);
  assert.deepEqual(await runThen(node('process.exit(0)'), '', { timeoutMs: LONG_MS }), []);
});

test('--then: a line that hangs is stopped with whatever it started — the node its shell forked — here and on Windows', async (t) => {
  // Two commands, so the shell forks the node and waits for it: bash and zsh run a lone command in their own place
  // (exec), and the node would then be the child itself, which stopping the child alone also ends. On Windows Git Bash
  // has its launcher above bash, and PowerShell starts the node as its child: a grandchild either way. Left running, the
  // node would hold the pipes it was given — the test runner's among them.
  const spawned = [];
  const traced = (file, args, o) => { const c = spawn(file, args, o); spawned.push(c.pid); return c; };
  const left = leftovers(t);
  // The node must have started before the time ran out for this to show anything; the time doubles until it has (how
  // fast a shell starts here is not what is checked).
  for (let timeoutMs = 250; ; timeoutMs *= 2) {
    const pidFile = path.join(tmpDir(), 'pid').replace(/\\/g, '/');
    left.file(pidFile);
    const lines = await runThen(`node -e "require('fs').writeFileSync('${pidFile}', String(process.pid)); setInterval(() => {}, 1000)"; exit 0`, '', { timeoutMs, spawn: traced });
    assert.deepEqual(lines, []);
    const pid = pidIn(pidFile);
    if (pid === null) { assert.ok(timeoutMs < LONG_MS, `the node never started within ${timeoutMs} ms`); continue; }
    left.saw(pid);
    assert.ok(!spawned.includes(pid), `the node (pid ${pid}) is the shell's child, not the one runThen started (${spawned.join(', ')})`);
    for (let i = 0; i < 200 && running(pid); i += 1) await new Promise((r) => setTimeout(r, 100));
    assert.equal(running(pid), false, `the node the line's shell forked (pid ${pid}) still runs`);
    left.ended(pid);
    break;
  }
});

test('--then on Windows: the time running out stops the tree through taskkill, not the shell alone', async () => {
  // A child that never exits, on a platform this machine may not be: what runThen does when its time is up.
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const child = Object.assign(new EventEmitter(), { pid: 4242, stdout: new PassThrough(), stdin: new PassThrough(), killed: [], kill(s) { this.killed.push(s ?? 'default'); }, unref() {} });
  const stopped = [];
  const lines = await runThen('their-line', 'x', {
    platform: 'win32', timeoutMs: 20, exists: () => false,
    spawn: () => child, stop: (c, o) => { stopped.push([c.pid, o.platform, o.hard]); },
  });
  assert.deepEqual(lines, []);
  assert.deepEqual(stopped, [[4242, 'win32', true]]);
  assert.deepEqual(child.killed, [], 'not child.kill(): on Windows that ends the shell and leaves what it started');
});

test('--then: a line whose exit was seen is never stopped, even when its time runs out while its output drains', async () => {
  // It exits 0 within its time, and something it left running holds its stdout: the time runs out during the wait for
  // that output. Stopping it then would run taskkill /T on a pid Windows may have given to another process by now.
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  for (const platform of ['win32', 'linux']) {
    const child = Object.assign(new EventEmitter(), { pid: 4242, exitCode: null, signalCode: null, stdout: new PassThrough(), stdin: new PassThrough(), killed: [], kill(s) { this.killed.push(s ?? 'default'); }, unref() {} });
    const stopped = [];
    const lines = await runThen('their-line', 'x', {
      platform, timeoutMs: 1, exists: () => false,
      spawn: () => { process.nextTick(() => { child.stdout.write('theirs\n'); child.exitCode = 0; child.emit('exit', 0, null); }); return child; },
      stop: (c) => { stopped.push(c.pid); },
    });
    assert.deepEqual([stopped, child.killed], [[], []], `${platform}: nothing is stopped once its exit was seen`);
    assert.deepEqual(lines, ['theirs'], `${platform}: it exited 0 in its time, so what it printed is shown`);
  }
});

test('--then: with no time injected, the existing status line has the 1 s GUIDE promises, and ours goes out without what it would print later', async () => {
  const home = homeNow([entry()]);
  const ours = '● shop-api · 작업 중 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit';
  // The time runStatusline gives the existing line when no time is injected.
  const given = [];
  let out = '';
  await runStatusline({ home, then: 'their-line' }, {
    stdin: Readable.from([Buffer.from(stdin())]), out: { write: (s) => { out += s; } }, env: { ...process.env, NO_COLOR: '1', COLUMNS: '124', CENTAUR_LANG: 'ko' },
    runThen: (command, input, o) => { given.push([command, JSON.parse(input).session_id, o.timeoutMs]); return Promise.resolve(['theirs']); },
  });
  assert.deepEqual(given, [['their-line', SID, 1000]], 'GUIDE: the existing line must finish within 1 s');
  assert.ok(out.startsWith(`theirs\n${ours}`), out);
  // The real one under that time: what it would print 5 s on never comes, and ours is printed. Nothing is timed here: a slow
  // machine only makes the late line later.
  const late = await run({ home, then: 'node -e "setTimeout(()=>console.log(\'late\'),5000)"' }, stdin(), {}, { thenMs: null });
  assert.ok(late.startsWith(ours) && !late.includes('late'), late);
});

test('--then: its exit decides, not the end of its output (something it left running holds that), and what it printed passes unchanged', { skip: process.platform === 'win32' }, async (t) => {
  const dir = tmpDir();
  const pidFile = path.join(dir, 'pid');
  // The job is left running by design; it does not outlive the test.
  leftovers(t).file(pidFile);
  // sh does not wait for a job it put in the background: it exits at once, and the job keeps stdout open past the time allowed.
  const printed = await runThen(`echo first; sleep 60 & echo $! > '${pidFile}'; echo second`, '', { timeoutMs: 10_000 });
  assert.deepEqual(printed, ['first', 'second']);
  assert.deepEqual(await runThen("printf '\\033[31mred\\033[0m  \\n\\n  b  \\n'", '', { timeoutMs: LONG_MS }), ['\u001b[31mred\u001b[0m  ', '', '  b  ']);
  assert.deepEqual(await runThen("printf 'a\\r\\nb\\r\\n'", '', { timeoutMs: LONG_MS }), ['a\r', 'b'], 'only the last line break goes');
  assert.deepEqual(await runThen("printf 'no newline'", '', { timeoutMs: LONG_MS }), ['no newline']);
});

test('the command always prints a line and leaves the exit code alone, whatever stdin holds', async () => {
  const home = homeWith(null);
  for (const text of ['', 'not json', '[]', '{"session_id":"../../etc"}', '{"session_id":5}', 'x'.repeat(2 * 1024 * 1024)]) {
    const out = await run({ home }, text);
    assert.ok(out.trim().length > 0 && out.endsWith('\n'), JSON.stringify(text.slice(0, 20)));
  }
  assert.deepEqual(fs.readdirSync(home).filter((n) => n !== 'sessions'), [], 'nothing written for an unsafe id');
});

test('the real command: stdin fed by Node, a C:/ transcript path, COLUMNS honoured, exit 0', async () => {
  const home = homeNow([waiting]);
  const text = stdin({ transcriptPath: 'C:/Users/me/.claude/projects/C--work-shop-api/44444444.jsonl' });
  const r = await new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'statusline', '--home', home], { env: { ...process.env, COLUMNS: '60', NO_COLOR: '1', CENTAUR_LANG: 'en' } });
    let out = '';
    p.stdout.on('data', (c) => { out += c; });
    p.on('close', (status) => resolve({ status, out }));
    p.stdin.end(text);
  });
  assert.equal(r.status, 0);
  const lines = r.out.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.ok(cells(lines[0]) <= 56, lines[0]);
  assert.ok(lines[0].includes('force-push') && /\d:\d\d/.test(lines[0]), lines[0]);
  assert.equal(readIntake(new State(home), SID).context.window, 200_000, 'the intake was kept');
});

test('centaur statusline into a pipe whose reader went away ends quietly: the line, --setup, and what a wrong option says', { timeout: 30_000 }, async () => {
  for (const args of [[], ['--setup'], ['--nope']]) {
    const [home, user] = [tmpDir('centaur-home-'), tmpDir('centaur-user-')];
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'statusline', '--home', home, ...args], { env: { ...process.env, HOME: user, USERPROFILE: user, CLAUDE_CONFIG_DIR: path.join(user, '.claude') } });
    child.stdout.destroy();
    let err = '';
    child.stderr.on('data', (b) => { err += b; });
    child.stdin.on('error', () => { /* it reads none of it */ });
    child.stdin.end('{}');
    const code = await new Promise((resolve) => { child.on('close', resolve); });
    assert.deepEqual({ code, err }, { code: 0, err: '' }, args[0] ?? 'the line');
  }
});

test('--setup: the settings.json entry for each shell, with forward slashes and refreshInterval 10', () => {
  setLang('en');
  assert.equal(STATUS_REFRESH_SEC, 10);
  const CACHED = 'C:\\Users\\me\\.claude\\plugins\\cache\\centaur\\centaur\\0.5.1\\bin\\centaur.js';
  const CACHED_POSIX = '/home/me/.claude/plugins/cache/centaur/centaur/0.5.1/bin/centaur.js';
  const table = [
    // platform, bin, onPath, existing → command, the warnings' keys (none when left out)
    ['linux', '/home/me/centaur/bin/centaur.js', false, null, 'node /home/me/centaur/bin/centaur.js statusline'],
    ['darwin', '/Users/me/My Tools [x]/centaur/bin/centaur.js', false, null, "node '/Users/me/My Tools [x]/centaur/bin/centaur.js' statusline"],
    ['win32', 'C:\\Users\\me\\My Tools [x]\\centaur\\bin\\centaur.js', false, null, "node 'C:/Users/me/My Tools [x]/centaur/bin/centaur.js' statusline"],
    ['win32', "C:\\Users\\O'Brien\\centaur\\bin\\centaur.js", false, null, 'node "C:/Users/O\'Brien/centaur/bin/centaur.js" statusline'],
    ['linux', '/opt/centaur/bin/centaur.js', true, null, 'centaur statusline'],
    ['linux', '/opt/centaur/bin/centaur.js', true, '~/.claude/statusline.sh', "centaur statusline --then '~/.claude/statusline.sh'"],
    ['win32', 'C:\\c\\bin\\centaur.js', false, 'powershell -NoProfile -File C:/Users/me/line.ps1', "node C:/c/bin/centaur.js statusline --then 'powershell -NoProfile -File C:/Users/me/line.ps1'"],
    ['darwin', '/opt/centaur/bin/centaur.js', true, null, 'centaur statusline'],
    // On Windows `centaur` on the PATH is npm's shim: without Git Bash, Claude Code runs the line in PowerShell, where
    // that is centaur.ps1, which an execution policy set by Group Policy refuses — node runs centaur.js itself instead.
    ['win32', 'C:\\c\\bin\\centaur.js', true, null, 'node C:/c/bin/centaur.js statusline'],
    ['win32', 'C:\\Program Files\\c\\bin\\centaur.js', true, '~/line.sh', "node 'C:/Program Files/c/bin/centaur.js' statusline --then '~/line.sh'"],
    // A path in Claude Code's plugin cache moves with each update. Without centaur on the PATH, the PATH install is the
    // way to a path that stays; on Windows with centaur already there, `centaur.cmd statusline --setup` names the folder
    // npm installed from (npm's link leads node there), so that is what to run instead — not the install already done.
    ['linux', CACHED_POSIX, false, null, `node ${CACHED_POSIX} statusline`, ['sl.setup.pluginCache']],
    ['linux', CACHED_POSIX, true, null, 'centaur statusline'],
    ['win32', CACHED, false, null, `node ${CACHED.replace(/\\/g, '/')} statusline`, ['sl.setup.pluginCache']],
    ['win32', CACHED, 'centaur.cmd', null, `node ${CACHED.replace(/\\/g, '/')} statusline`, ['sl.setup.pluginCacheOnPath']],
    ['win32', CACHED, 'centaur', null, `node ${CACHED.replace(/\\/g, '/')} statusline`, ['sl.setup.pluginCacheOnPathBare']],
  ];
  for (const [platform, binPath, onPath, existing, command, warned = []] of table) {
    const got = setupSnippet({ platform, binPath, onPath, existing });
    assert.equal(got.command, command, `${platform} ${binPath}`);
    assert.deepEqual(got.warnings, warned.map((key) => t(key)), `${platform} ${binPath} onPath ${onPath}: the warnings`);
    assert.deepEqual(JSON.parse(got.json), { statusLine: { type: 'command', command, refreshInterval: STATUS_REFRESH_SEC } });
    assert.ok(!got.command.includes('\\'), 'forward slashes only');
  }
  // That warning names the command to run, not the install already done, in each language: centaur.cmd, which Windows
  // PowerShell 5.1 and PowerShell 7 run under a Restricted policy, where `centaur` is npm's centaur.ps1 and is refused
  // (the CI's install job runs both).
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const [said] = setupSnippet({ platform: 'win32', binPath: CACHED, onPath: 'centaur.cmd' }).warnings;
    assert.match(said, /`centaur\.cmd statusline --setup`/, `${lang}: ${said}`);
    assert.doesNotMatch(said, /`centaur statusline/, `${lang}: ${said}`);
    assert.doesNotMatch(said, /npm i -g/, `${lang}: ${said}`);
  }
  setLang('en');
  const refused = setupSnippet({ platform: 'linux', binPath: "/home/me/it's $HOME/centaur.js" });
  assert.deepEqual([refused.command, refused.json, refused.warnings.length], [null, null, 1]);
  assert.match(setupSnippet({ platform: 'linux', binPath: '/home/me/.claude/plugins/cache/centaur/1.0/bin/centaur.js' }).warnings[0], /plugin cache/);
  assert.match(setupSnippet({ platform: 'linux', binPath: '/x/centaur.js', existing: 'echo "$USER\'s line"' }).warnings[0], /--then/);
  // The plugins root CLAUDE_CODE_PLUGIN_CACHE_DIR names keeps its cache there: a path in it moves with each update too.
  for (const [platform, cacheRoot, binPath] of [['linux', '/srv/cc-plugins', '/srv/cc-plugins/cache/centaur/centaur/0.3.0/bin/centaur.js'],
    ['linux', '/srv/cc-plugins/', '/srv/cc-plugins/cache/centaur/centaur/0.3.0/bin/centaur.js'],
    ['win32', 'D:\\CC\\plugins', 'd:\\cc\\plugins\\cache\\centaur\\centaur\\0.3.0\\bin\\centaur.js']]) {
    const got = setupSnippet({ platform, binPath, cacheRoot });
    assert.ok(got.command, `${binPath} is quoted`);
    assert.equal(got.warnings.length, 1, `${binPath}: ${got.warnings}`);
    assert.match(got.warnings[0], /plugin cache/);
  }
  assert.deepEqual(setupSnippet({ platform: 'linux', binPath: '/srv/other/bin/centaur.js', cacheRoot: '/srv/cc-plugins' }).warnings, [], 'outside it: no warning');
  // A Windows snippet reads alike in Git Bash and PowerShell, or is not printed: a typographic quote in the path (ENV-10).
  const typographic = setupSnippet({ platform: 'win32', binPath: 'C:\\Users\\O\u2019Neil\\centaur\\bin\\centaur.js' });
  assert.deepEqual([typographic.command, typographic.json], [null, null]);
  assert.match(typographic.warnings[0], /cannot be quoted|quote/i, typographic.warnings[0]);
  // On Windows the entry names centaur.js even with centaur on the PATH (npm's link leads node to the same folder), so
  // installing it there changes nothing: the folder is to be moved.
  assert.doesNotMatch(typographic.warnings[0], /npm/, typographic.warnings[0]);
  assert.match(typographic.warnings[0], /move the folder/, typographic.warnings[0]);
  assert.match(setupSnippet({ platform: 'linux', binPath: "/home/me/it's $HOME/centaur.js" }).warnings[0], /npm i -g \./, 'elsewhere the PATH still helps');
  assert.ok(setupSnippet({ platform: 'linux', binPath: '/home/O\u2019Neil/centaur/bin/centaur.js' }).command, 'bash alone reads it');
  // So is an existing line kept with --then, and a value carried from centaur's own entry.
  assert.equal(setupSnippet({ platform: 'win32', binPath: 'C:\\c\\bin\\centaur.js', existing: 'node C:/Users/O\u2018Neil/line.js' }).kept, false);
});

// The PATH's centaur is named as it is there: centaur.cmd, which runs where PowerShell blocks npm's centaur.ps1, when any
// folder has it, else `centaur`, the name every other shim answers to — a centaur.exe, npm's centaur.ps1 or its sh script
// for Git Bash — so the warning never names a file the PATH does not have.
test('--setup names the centaur the PATH has: centaur.cmd when a folder has it, else centaur, and the warning says that one', () => {
  const folders = (sets) => sets.map((names) => { const d = tmpDir('centaur-path-'); for (const n of names) fs.writeFileSync(path.join(d, n), ''); return d; });
  const rows = [
    // [platform, the files in each PATH folder in turn, the name]
    ['win32', [['centaur', 'centaur.cmd', 'centaur.ps1']], 'centaur.cmd'],          // npm's three shims
    ['win32', [['centaur.exe']], 'centaur'], ['win32', [['centaur']], 'centaur'], ['win32', [['centaur.ps1']], 'centaur'],
    ['win32', [['centaur.exe'], ['centaur.cmd']], 'centaur.cmd'], ['win32', [['centaur.cmd'], ['centaur.exe']], 'centaur.cmd'],
    ['win32', [['other.cmd'], []], null], ['win32', [], null],
    ['linux', [['centaur']], 'centaur'], ['linux', [['centaur.cmd', 'centaur.exe', 'centaur.ps1']], null], ['darwin', [[], ['centaur']], 'centaur'],
  ];
  for (const [platform, sets, name] of rows) assert.equal(centaurOnPath({ PATH: folders(sets).join(path.delimiter) }, platform), name, `${platform} ${JSON.stringify(sets)}`);
  // A folder named centaur.cmd is no command; Path is how Windows spells the variable.
  const odd = tmpDir('centaur-path-');
  fs.mkdirSync(path.join(odd, 'centaur.cmd'));
  fs.writeFileSync(path.join(odd, 'centaur.exe'), '');
  assert.equal(centaurOnPath({ PATH: odd }, 'win32'), 'centaur');
  assert.equal(centaurOnPath({ Path: folders([['centaur.cmd']])[0] }, 'win32'), 'centaur.cmd');
  const CACHED = 'C:\\Users\\me\\.claude\\plugins\\cache\\centaur\\centaur\\0.5.1\\bin\\centaur.js';
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const said = (onPath) => setupText({ platform: 'win32', onPath, binPath: CACHED, found: [] });
    assert.match(said('centaur.cmd'), /`centaur\.cmd statusline --setup`/, `${lang}: centaur.cmd`);
    const bare = said('centaur');
    assert.match(bare, /`centaur statusline --setup`/, `${lang}: ${bare}`);
    assert.doesNotMatch(bare, /centaur\.cmd|PowerShell[^.]*(?:막아도|blocks)/, `${lang}: ${bare}`);
    assert.match(said(null), new RegExp(t('sl.setup.pluginCache').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${lang}: off the PATH`);
  }
  setLang('en');
});

test('--setup names the user\'s settings file as the platform writes it, and says to add only the key to a file that already has settings, in each language', async () => {
  const said = {
    en: { merge: /If the file already holds settings, do not paste this whole: put only the "statusLine" key and its value inside the file's outer braces, with a comma after the entry before it; an existing "statusLine" is replaced by this one\./, add: 'Add this to ' },
    ko: { merge: /그 파일에 이미 설정이 있으면 이것을 통째로 붙이지 말고 "statusLine" 키와 그 값만 파일의 바깥 중괄호 안에 넣으세요\. 앞 항목 뒤에 쉼표를 찍고, 이미 있는 "statusLine"은 이것으로 바꿉니다\./, add: '이것을 ' },
  };
  for (const lang of ['en', 'ko']) {
    setLang(lang);
    // Windows PowerShell does not expand ~ for notepad and other programs: the folder is named as README and GUIDE name it.
    const win = setupText({ platform: 'win32', onPath: true, found: [] });
    assert.ok(win.includes(`${said[lang].add}%USERPROFILE%\\.claude\\settings.json`), `${lang}: ${win}`);
    assert.ok(!win.includes('~/.claude/settings.json'), `${lang}: ${win}`);
    assert.match(win, said[lang].merge, `${lang}: ${win}`);
    const linux = setupText({ platform: 'linux', onPath: true, found: [] });
    assert.ok(linux.includes(`${said[lang].add}~/.claude/settings.json`), `${lang}: ${linux}`);
    assert.match(linux, said[lang].merge, `${lang}: ${linux}`);
    // A file that already sets the line has settings in it: the same.
    assert.match(setupText({ platform: 'linux', onPath: true, found: [{ scope: 'user', file: '/home/me/.claude/settings.json', command: '~/line.sh', ours: false }] }), said[lang].merge);
    // No entry printed (the path cannot be quoted): nothing to merge.
    assert.doesNotMatch(setupText({ platform: 'linux', binPath: "/home/me/it's $HOME/centaur.js", found: [] }), said[lang].merge);
  }
  // Run as the command is, on Windows with centaur on the PATH (npm's shims) and no CLAUDE_CONFIG_DIR: the entry runs
  // centaur.js with node, and the file is named under %USERPROFILE%.
  const bin = tmpDir('centaur-npm-');
  for (const shim of ['centaur', 'centaur.cmd', 'centaur.ps1']) fs.writeFileSync(path.join(bin, shim), '');
  let out = '';
  await runStatusline({ setup: true }, { platform: 'win32', out: { write: (s) => { out += s; } }, env: { PATH: bin, CENTAUR_LANG: 'en' }, read: () => null, list: () => [] });
  const command = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)).statusLine.command;
  assert.match(command, /^node .*centaur\.js'? statusline$/, command);
  assert.ok(out.includes('Add this to %USERPROFILE%\\.claude\\settings.json'), out);
});

test('--setup says a path in the cache CLAUDE_CODE_PLUGIN_CACHE_DIR names moves with each update, as one under ~/.claude/plugins does', () => {
  setLang('en');
  const binPath = '/srv/cc-plugins/cache/centaur/centaur/0.3.0/bin/centaur.js';
  assert.match(setupText({ platform: 'linux', found: [], binPath, cacheRoot: '/srv/cc-plugins' }), /! This path is inside Claude Code's plugin cache/);
  assert.doesNotMatch(setupText({ platform: 'linux', found: [], binPath }), /plugin cache/, 'without the variable it is a path like any other');
});

test('--setup wraps the status line in effect and says where to put the entry so that it takes effect', () => {
  setLang('en');
  const at = (scope, file, command, ours = false) => ({ scope, file, command, ours });
  const local = at('local', '/work/app/.claude/settings.local.json', '~/.claude/local-line.sh');
  const user = at('user', '/home/me/.claude/settings.json', '~/.claude/user-line.sh');
  const text = setupText({ platform: 'linux', onPath: true, found: [local, user] });
  assert.match(text, /centaur statusline --then '~\/\.claude\/local-line\.sh'/, 'the one in effect is kept, not the first one found');
  assert.ok(!text.includes('user-line.sh'), text);
  assert.match(text, /Put this in \/work\/app\/\.claude\/settings\.local\.json, which sets the status line in effect/);
  // centaur's own, shadowed by a file of higher precedence.
  const shadowed = setupText({ platform: 'linux', onPath: true, found: [local, at('user', user.file, 'centaur statusline', true)] });
  assert.match(shadowed, /\/home\/me\/\.claude\/settings\.json runs centaur statusline, but \/work\/app\/\.claude\/settings\.local\.json sets the status line in effect/);
  // In effect already.
  assert.match(setupText({ platform: 'linux', onPath: true, found: [at('project', '/work/app/.claude/settings.json', 'centaur statusline', true), user] }), /\/work\/app\/\.claude\/settings\.json already runs centaur statusline, the status line in effect/);
  // Managed settings: no file of the user's takes effect over them, and that is said first (the next test has the rest).
  const org = setupText({ platform: 'linux', onPath: true, found: [at('managed', '/etc/claude-code/managed-settings.json', '/opt/org/line.sh'), user] });
  assert.match(org, /^\n {2}Managed settings \(\/etc\/claude-code\/managed-settings\.json\) decide the status line in effect/);
  // Nothing set anywhere.
  assert.match(setupText({ platform: 'linux', onPath: true, found: [] }), /Add this to ~\/\.claude\/settings\.json/);
});

test('--setup says the status line in use is kept with --then only when the entry it prints carries it, in each language', () => {
  const at = (scope, file, command, ours = false) => ({ scope, file, command, ours });
  const user = (command) => at('user', '/home/me/.claude/settings.json', command);
  for (const [lang, kept, byHand] of [['en', /is kept with --then/, /add --then "<your command>"/], ['ko', /--then으로 남습니다/, /--then "<쓰던 명령>"을 직접 붙이세요/]]) {
    setLang(lang);
    // A command that can be quoted: the entry wraps it, and the sentence says so.
    const wrapped = setupText({ platform: 'linux', onPath: true, found: [user('~/.claude/line.sh')] });
    assert.match(wrapped, /"command": "centaur statusline --then '~\/\.claude\/line\.sh'"/, `${lang}: ${wrapped}`);
    assert.match(wrapped, kept, `${lang}: ${wrapped}`);
    assert.doesNotMatch(wrapped, byHand, `${lang}: ${wrapped}`);
    // One that cannot (`echo "it's"`): the entry has no --then, so the line is not said to be kept; the warning says
    // to add it by hand.
    const bare = setupText({ platform: 'linux', onPath: true, found: [user('echo "it\'s"')] });
    assert.match(bare, /"command": "centaur statusline",/, `${lang}: ${bare}`);
    assert.doesNotMatch(bare, kept, `${lang}: ${bare}`);
    assert.match(bare, byHand, `${lang}: ${bare}`);
    // Nor when no entry can be printed at all (centaur's own path cannot be quoted).
    const none = setupText({ platform: 'linux', binPath: "/home/me/it's $HOME/centaur.js", found: [user('~/.claude/line.sh')] });
    assert.doesNotMatch(none, /"command"/, `${lang}: ${none}`);
    assert.doesNotMatch(none, kept, `${lang}: ${none}`);
  }
});

test('--setup: centaur\'s entry already in effect with a line it runs first (--then) — the entry printed keeps that line, or says to add it by hand', () => {
  const file = '/home/me/.claude/settings.json';
  const ours = (command) => ({ scope: 'user', file, command, ours: true });
  // Re-run after the checkout moved: the old path in effect, the new one printed.
  const setup = (command) => setupText({ platform: 'linux', binPath: '/new/place/bin/centaur.js', found: [ours(command)] });
  const entry = (text) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).statusLine.command;
  for (const [lang, keptThen, byHand] of [['en', /The line .*settings\.json runs first with --then is kept/, /add --then "<your command>"/], ['ko', /--then으로 먼저 도는 줄은 이 항목에도 남습니다/, /--then "<쓰던 명령>"을 직접 붙이세요/]]) {
    setLang(lang);
    const rows = [
      // [the command in effect, the command printed]
      ["node /old/place/bin/centaur.js statusline --then '~/.claude/line.sh'", "node /new/place/bin/centaur.js statusline --then '~/.claude/line.sh'"],
      ['centaur statusline --then "echo hi; date" --rows 2', "node /new/place/bin/centaur.js statusline --rows 2 --then 'echo hi; date'"],
      ["node '/old/My Tools/centaur.js' statusline --then=/opt/line.sh", 'node /new/place/bin/centaur.js statusline --then /opt/line.sh'],
    ];
    for (const [inEffect, printed] of rows) {
      const text = setup(inEffect);
      assert.equal(entry(text), printed, `${lang}: ${inEffect}`);
      assert.match(text, keptThen, `${lang}: ${text}`);
      assert.doesNotMatch(text, byHand, `${lang}: ${text}`);
    }
    // None to keep: the entry has no --then, and nothing is said about one.
    const plain = setup('node /old/place/bin/centaur.js statusline');
    assert.equal(entry(plain), 'node /new/place/bin/centaur.js statusline');
    assert.doesNotMatch(plain, keptThen);
    assert.doesNotMatch(plain, byHand);
    // One the entry cannot carry (it cannot be quoted, or not read at all): the entry goes without it, and says so.
    for (const unkept of [`centaur statusline --then 'echo "$USER'"'"'s line"'`, 'centaur statusline --then', `env -S 'centaur statusline --then /opt/line.sh'`]) {
      const text = setup(unkept);
      assert.equal(entry(text), 'node /new/place/bin/centaur.js statusline', `${lang}: ${unkept}`);
      assert.doesNotMatch(text, keptThen, `${lang}: ${text}`);
      assert.match(text, byHand, `${lang}: ${unkept}\n${text}`);
    }
  }
});

test('--setup: what centaur\'s entry in effect gives the line besides --then — the variables set before it, --rows, --home — is in the entry printed too, or named as left out', () => {
  const file = '/home/me/.claude/settings.json';
  const ours = (command) => ({ scope: 'user', file, command, ours: true });
  const setup = (command) => setupText({ platform: 'linux', binPath: '/new/place/bin/centaur.js', found: [ours(command)] });
  const entry = (text) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).statusLine.command;
  const re = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const said = {
    en: {
      keptThen: /The line .*settings\.json runs first with --then is kept/, left: (what) => new RegExp(`Some of what the entry in ${re(file)} gives centaur could not be carried into this one \\(${re(what)}\\): add it to this command yourself to keep it`), anyLeft: /could not be carried/,
      around: (what) => new RegExp(`Besides centaur, the entry in ${re(file)} runs commands this one does not \\(${re(what)}\\): if centaur needs what they do, add them to this command yourself`), anyAround: /runs commands this one does not/,
    },
    ko: {
      keptThen: /--then으로 먼저 도는 줄은 이 항목에도 남습니다/, left: (what) => new RegExp(`${re(file)}의 항목이 centaur에 주던 것 가운데 이 항목으로 옮기지 못한 것이 있습니다\\(${re(what)}\\): 그것을 남기려면 이 명령에 직접 붙이세요`), anyLeft: /옮기지 못한 것이 있습니다/,
      around: (what) => new RegExp(`${re(file)}의 항목은 centaur 말고도 이 항목이 돌리지 않는 명령을 돌립니다\\(${re(what)}\\): centaur에 그것들이 하는 일이 필요하면 이 명령에 직접 붙이세요`), anyAround: /이 항목이 돌리지 않는 명령을 돌립니다/,
    },
  };
  const NEW = 'node /new/place/bin/centaur.js statusline';
  const rows = [
    // [the command in effect, the command printed, what is named as left out, the commands around centaur named (null: nothing)]
    ["centaur statusline --rows 2 --then '~/.claude/line.sh'", `${NEW} --rows 2 --then '~/.claude/line.sh'`, null, null],
    ["centaur statusline --home /srv/centaur --then '~/.claude/line.sh'", `${NEW} --home /srv/centaur --then '~/.claude/line.sh'`, null, null],
    ["CENTAUR_LANG=en centaur statusline --then '~/.claude/line.sh'", `CENTAUR_LANG=en ${NEW} --then '~/.claude/line.sh'`, null, null],
    ['env CENTAUR_LANG=en NO_COLOR= centaur statusline --rows=2', `CENTAUR_LANG=en NO_COLOR='' ${NEW} --rows 2`, null, null],
    [`CENTAUR_HOME='/srv/my centaur' node '/old/My Tools/centaur.js' statusline --home "/srv/other place" --rows 1`, `CENTAUR_HOME='/srv/my centaur' ${NEW} --rows 1 --home '/srv/other place'`, null, null],
    ['centaur statusline --home=-odd', `${NEW} --home=-odd`, null, null],
    // A ~ inside a word, not at its start (nor after a : in a variable), is not one the shell replaces.
    ['X=a~b centaur statusline --home a~b', `X='a~b' ${NEW} --home 'a~b'`, null, null],
    // What the shell made of a word depends on quoting the words read no longer show ($, `, a leading ~, a ~ after a : in a
    // variable); bash's +=; a value that cannot be quoted; options centaur refuses (its line said so).
    ['centaur statusline --home "$HOME/centaur" --then x', `${NEW} --then x`, '--home', null],
    ['centaur statusline --home ~/centaur --rows 2', `${NEW} --rows 2`, '--home', null],
    ['CENTAUR_HOME=$HOME/c CENTAUR_LANG=en centaur statusline', `CENTAUR_LANG=en ${NEW}`, 'CENTAUR_HOME=…', null],
    ['PATH=/usr/bin:~/bin centaur statusline --rows 2', `${NEW} --rows 2`, 'PATH=…', null],
    ['PATH+=:/opt/bin centaur statusline', NEW, 'PATH+=…', null],
    ['X="it\'s \\"q\\"" centaur statusline --rows 2', `${NEW} --rows 2`, 'X=…', null],
    ['centaur statusline --rows 3 --home /srv/c', NEW, '--rows, --home', null],
    ['centaur statusline --bogus', NEW, '--bogus', null],
    ['centaur statusline --home "$(pwd)/state"', NEW, '--home', null],
    // What env -S splits out of its string is split by env's rules, not read by the shell: none of it is carried.
    [`env -S 'CENTAUR_LANG=en centaur statusline --rows 2'`, NEW, 'CENTAUR_LANG=…, --rows', 'env'],
    [`env -S 'CENTAUR_LANG=en NO_COLOR=1' centaur statusline --rows 2`, `${NEW} --rows 2`, 'CENTAUR_LANG=…, NO_COLOR=…', 'env'],
    [`env -S 'centaur statusline' --rows 2`, `${NEW} --rows 2`, null, 'env'],
    // The commands around centaur's own: a shell it runs in (and the variables set before that), a command before it or
    // after it, a launcher — but not an env that only sets the variables after it, which are carried.
    ['bash -c "CENTAUR_LANG=en centaur statusline --rows 2"', `CENTAUR_LANG=en ${NEW} --rows 2`, null, 'bash'],
    [`CENTAUR_LANG=en sh -c 'centaur statusline --rows 2'`, `${NEW} --rows 2`, null, 'CENTAUR_LANG=… sh'],
    ['export CENTAUR_LANG=en; centaur statusline --rows 2', `${NEW} --rows 2`, null, 'export'],
    ['cd /srv && centaur statusline --home ./state', `${NEW} --home ./state`, null, 'cd'],
    ['sudo -u bob timeout 5 centaur statusline | head -1', NEW, null, 'sudo, timeout, head'],
    ['env -i CENTAUR_LANG=en centaur statusline', `CENTAUR_LANG=en ${NEW}`, null, 'env'],
    // No command runs centaur's status line as the words read (its file said it runs one): the options seen are named.
    ['my-centaur statusline --rows 2 --home /srv/c', NEW, '--rows, --home', null],
  ];
  for (const lang of ['en', 'ko']) {
    setLang(lang);
    const s = said[lang];
    for (const [inEffect, printed, left, around] of rows) {
      const text = setup(inEffect);
      assert.equal(entry(text), printed, `${lang}: ${inEffect}`);
      if (left) assert.match(text, s.left(left), `${lang}: ${inEffect}\n${text}`);
      else assert.doesNotMatch(text, s.anyLeft, `${lang}: ${inEffect}\n${text}`);
      if (around) assert.match(text, s.around(around), `${lang}: ${inEffect}\n${text}`);
      else assert.doesNotMatch(text, s.anyAround, `${lang}: ${inEffect}\n${text}`);
      if (printed.includes('--then')) assert.match(text, s.keptThen, `${lang}: ${text}`);
    }
  }
  // Under managed settings, the entry offered to whoever manages them carries the same.
  setLang('en');
  const managed = setupText({ platform: 'linux', binPath: '/new/place/bin/centaur.js', found: [{ scope: 'managed', file: '/etc/claude-code/managed-settings.json', command: 'CENTAUR_LANG=en centaur statusline --rows 2', ours: true }] });
  assert.equal(entry(managed), `CENTAUR_LANG=en ${NEW} --rows 2`, managed);
});

test('--setup on Windows: centaur\'s entry keeps its options quoted as both shells read them; variables set before it are said to need Git Bash', () => {
  const file = 'C:\\Users\\me\\.claude\\settings.json';
  const ours = (command) => ({ scope: 'user', file, command, ours: true });
  const setup = (command) => setupText({ platform: 'win32', binPath: 'C:\\new\\bin\\centaur.js', found: [ours(command)] });
  const entry = (text) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).statusLine.command;
  const said = {
    en: { alike: /this one reads alike in both/, vars: /The variables set before centaur \(CENTAUR_LANG, NO_COLOR\), as in the entry this replaces, are read by Git Bash only: under PowerShell this command does not run/ },
    ko: { alike: /이 명령은 둘 다 똑같이 읽습니다/, vars: /바꾸려는 항목처럼 centaur 앞에 둔 변수\(CENTAUR_LANG, NO_COLOR\)는 Git Bash만 읽습니다: PowerShell에서는 이 명령이 돌지 않습니다/ },
  };
  for (const lang of ['en', 'ko']) {
    setLang(lang);
    const s = said[lang];
    const plain = setup('node "C:\\old\\bin\\centaur.js" statusline --rows 2 --home "C:\\Users\\me\\centaur state" --then "C:\\Users\\me\\line.cmd"');
    assert.equal(entry(plain), "node C:/new/bin/centaur.js statusline --rows 2 --home 'C:\\Users\\me\\centaur state' --then 'C:\\Users\\me\\line.cmd'", plain);
    assert.match(plain, s.alike, `${lang}: ${plain}`);
    assert.doesNotMatch(plain, s.vars, `${lang}: ${plain}`);
    const vars = setup('CENTAUR_LANG=en NO_COLOR=1 node "C:\\old\\bin\\centaur.js" statusline --rows 2');
    assert.equal(entry(vars), 'CENTAUR_LANG=en NO_COLOR=1 node C:/new/bin/centaur.js statusline --rows 2', vars);
    assert.match(vars, s.vars, `${lang}: ${vars}`);
    assert.doesNotMatch(vars, s.alike, `${lang}: ${vars}`);
  }
});

test('--setup: what the shell gives centaur from the entry printed is what it gave from the one in effect', { skip: process.platform === 'win32' && 'the entries are run with /bin/sh' }, () => {
  setLang('en');
  const dir = tmpDir('centaur-setup-');
  // Both entries run a stand-in for centaur that prints what it was given.
  const printer = "console.log(JSON.stringify({ argv: process.argv.slice(2), env: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(CENTAUR_|G2_)/.test(k)).sort()) }))";
  const old = path.join(dir, 'old', 'centaur.js');
  const now = path.join(dir, 'new place', 'centaur.js');
  for (const f of [old, now]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, printer); }
  const run = (command) => {
    const r = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(r.status, 0, `${command}\n${r.stderr}`);
    const got = JSON.parse(r.stdout);
    assert.equal(got.argv[0], 'statusline', command);
    return { options: parseArgs(got.argv.slice(1), OPTIONS.statusline), env: got.env };
  };
  for (const inEffect of [
    `CENTAUR_LANG=en G2_X='a b' node ${old} statusline --rows 2 --home '/srv/my place' --then 'echo "hi"; date'`,
    `env G2_Q="it's" node ${old} statusline --then="printf '%s' x" --rows=1 --home "/a'b"`,
    `G2_E= node '${old}' statusline --home '/srv/[x] *'`,
  ]) {
    const text = setupText({ platform: 'linux', binPath: now, found: [{ scope: 'user', file: '/home/me/.claude/settings.json', command: inEffect, ours: true }] });
    const printed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).statusLine.command;
    assert.doesNotMatch(text, /could not be carried|cannot be quoted/, text);
    assert.deepEqual(run(printed), run(inEffect), `${inEffect}\n→ ${printed}`);
  }
});

test('--setup under managed settings: it says they decide, and neither that a line is kept nor that an entry of the user\'s would take effect', () => {
  const at = (scope, file, command, ours = false) => ({ scope, file, command, ours });
  const managed = '/etc/claude-code/managed-settings.json';
  const user = at('user', '/home/me/.claude/settings.json', '~/.claude/user-line.sh');
  const said = {
    en: { decides: /Managed settings \(\/etc\/claude-code\/managed-settings\.json\) decide the status line in effect, and no settings file of yours takes effect over them/, admin: /Whoever manages them can put this entry in \/etc\/claude-code\/managed-settings\.json/, kept: /is kept with --then|is kept in this entry/, yours: /Add this to|Put this in/ },
    ko: { decides: /효력이 있는 상태 줄은 관리 설정\(\/etc\/claude-code\/managed-settings\.json\)이 정하고/, admin: /그 설정을 관리하는 사람이 이 항목을 \/etc\/claude-code\/managed-settings\.json에 넣을 수 있습니다/, kept: /--then으로 남습니다|이 항목에도 남습니다/, yours: /이것을 ~\/\.claude|이것을 넣으세요/ },
  };
  for (const lang of ['en', 'ko']) {
    setLang(lang);
    const s = said[lang];
    for (const found of [[at('managed', managed, '/opt/org/line.sh'), user], [at('managed', managed, "centaur statusline --then '/opt/org/line.sh'", true), user]]) {
      const text = setupText({ platform: 'linux', onPath: true, found });
      assert.match(text, s.decides, `${lang}: ${text}`);
      assert.match(text, s.admin, `${lang}: ${text}`);
      assert.match(text, /"command": "centaur statusline --then \/opt\/org\/line\.sh"/, `${lang}: the entry for them keeps their line: ${text}`);
      assert.doesNotMatch(text, s.kept, `${lang}: ${text}`);
      assert.doesNotMatch(text, s.yours, `${lang}: ${text}`);
      assert.ok(!text.includes('user-line.sh'), text);
    }
    // No entry can be printed (centaur's path cannot be quoted): that they decide is still said, and nothing is offered.
    const none = setupText({ platform: 'linux', binPath: "/home/me/it's $HOME/centaur.js", found: [at('managed', managed, '/opt/org/line.sh')] });
    assert.match(none, s.decides, `${lang}: ${none}`);
    assert.doesNotMatch(none, s.admin, `${lang}: ${none}`);
  }
});

test('quoteFor: bash, PowerShell and cmd, for spaces, brackets and quotes — and what bash makes of it', () => {
  const table = [
    ['/plain/path.js', '/plain/path.js', '/plain/path.js', '/plain/path.js'],
    ['/My Tools [x]/a.js', "'/My Tools [x]/a.js'", "'/My Tools [x]/a.js'", '"/My Tools [x]/a.js"'],
    ["/O'Brien/a.js", '"/O\'Brien/a.js"', "'/O''Brien/a.js'", '"/O\'Brien/a.js"'],
    ['/100%/a.js', "'/100%/a.js'", "'/100%/a.js'", null],
    ['/$HOME/a.js', "'/$HOME/a.js'", "'/$HOME/a.js'", '"/$HOME/a.js"'],
    ["/it's $x/a.js", null, "'/it''s $x/a.js'", '"/it\'s $x/a.js"'],
    ['/a"b/c.js', "'/a\"b/c.js'", "'/a\"b/c.js'", null],
    ['/line\nbreak', null, null, null],
    // PowerShell takes the typographic single quotes for ' (ENV-10): inside its quotes each is doubled, as ' is.
    ['/O‘Neil/a.js', "'/O‘Neil/a.js'", "'/O‘‘Neil/a.js'", '"/O‘Neil/a.js"'],
    ['/it’s/a.js', "'/it’s/a.js'", "'/it’’s/a.js'", '"/it’s/a.js"'],
    ['/a‚b‛c/a.js', "'/a‚b‛c/a.js'", "'/a‚‚b‛‛c/a.js'", '"/a‚b‛c/a.js"'],
    ['/“q”„/a.js', "'/“q”„/a.js'", "'/“q”„/a.js'", '"/“q”„/a.js"'],
  ];
  for (const [word, bash, pwsh, cmd] of table) {
    assert.deepEqual([quoteFor('bash', word), quoteFor('pwsh', word), quoteFor('cmd', word)], [bash, pwsh, cmd], JSON.stringify(word));
    if (bash && process.platform !== 'win32') {
      const r = spawnSync('/bin/sh', ['-c', `printf '%s' ${bash}`], { encoding: 'utf8' });
      assert.equal(r.stdout, word, `sh reads ${bash} back`);
    }
  }
  // A word that must read alike in Git Bash and PowerShell (a Windows snippet): one with a typographic quote cannot be,
  // since PowerShell ends a quote at ‘ ’ ‚ ‛ and a double quote at “ ” „ that bash keeps as letters.
  for (const q of ['‘', '’', '‚', '‛', '“', '”', '„']) {
    assert.equal(quoteFor('bash', `/My${q}Tools/a.js`, { pwsh: true }), null, `U+${q.codePointAt(0).toString(16)}`);
    assert.equal(quoteFor('bash', `/My Tools/O'Brien${q}/a.js`, { pwsh: true }), null);
  }
  assert.equal(quoteFor('bash', '/My Tools/a.js', { pwsh: true }), "'/My Tools/a.js'", 'without one, as for bash alone');
  assert.deepEqual(shellFor('linux', { SHELL: '/usr/bin/fish' }), ['/bin/sh', ['-c']]);
  assert.deepEqual(shellFor('linux', { SHELL: '/bin/bash' }), ['/bin/bash', ['-c']]);
});

test('shellFor on Windows: Git Bash as Claude Code finds it (CLAUDE_CODE_GIT_BASH_PATH, the install folders, beside git on the PATH), else PowerShell', () => {
  const on = (...files) => (p) => files.includes(p);
  const PF = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const PF86 = 'C:\\Program Files (x86)\\Git\\bin\\bash.exe';
  const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const WINPS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];
  const table = [
    // env, files that exist → the shell
    [{ CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Tools\\Git\\bin\\bash.exe' }, ['D:\\Tools\\Git\\bin\\bash.exe', PF], ['D:\\Tools\\Git\\bin\\bash.exe', ['-c']]],
    [{ CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Tools\\Git\\bin\\bash.exe' }, [PF], [PF, ['-c']], 'set, but not there: found as if unset'],
    [{ CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Tools\\zsh.exe' }, ['D:\\Tools\\zsh.exe', WINPS], [WINPS, PS_ARGS], 'not bash or sh: ignored'],
    [{ CLAUDE_CODE_GIT_BASH_PATH: 'bash.exe' }, ['bash.exe', WINPS], [WINPS, PS_ARGS], 'not an absolute path: ignored'],
    [{}, [PF, PF86], [PF, ['-c']]],
    [{}, [PF86], [PF86, ['-c']]],
    [{ Path: 'C:\\Windows;D:\\Apps\\Git\\cmd' }, ['D:\\Apps\\Git\\cmd\\git.exe', 'D:\\Apps\\Git\\bin\\bash.exe'], ['D:\\Apps\\Git\\bin\\bash.exe', ['-c']], 'beside git on the PATH'],
    [{ PATH: 'D:\\Apps\\Git\\cmd' }, ['D:\\Apps\\Git\\cmd\\git.exe', WINPS], [WINPS, PS_ARGS], 'git without its bash'],
    [{ SHELL: '/usr/bin/bash' }, ['/usr/bin/bash', WINPS], [WINPS, PS_ARGS], 'a POSIX SHELL means nothing to Windows'],
    [{ SHELL: 'C:/Program Files/Git/usr/bin/bash.exe' }, ['C:/Program Files/Git/usr/bin/bash.exe', WINPS], [WINPS, PS_ARGS], 'nor does a SHELL Claude Code does not read'],
    [{}, [PWSH, WINPS], [PWSH, PS_ARGS], 'PowerShell 7 before Windows PowerShell'],
    [{ CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY: '1' }, [WINPS], [WINPS, ['-NoProfile', '-NonInteractive', '-Command']]],
    [{}, [], ['powershell.exe', PS_ARGS], 'none found where it is looked for: the one on the PATH'],
  ];
  for (const [env, files, want, why] of table) {
    assert.deepEqual(shellFor('win32', env, on(...files)), want, why ?? JSON.stringify(env));
  }
});

test('the status line keeps Node\'s compile cache in a state directory that is there already, and never makes one for it', () => {
  const home = path.join(tmpDir('centaur-parent-'), 'home');
  const run = () => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'statusline', '--home', home], { encoding: 'utf8', input: stdin(), env: { ...process.env, NO_COLOR: '1', COLUMNS: '120' }, timeout: 20_000 });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.existsSync(path.join(home, 'compile-cache')), false, 'no cache where there was no state directory');
  if (fs.existsSync(home) && process.platform !== 'win32') assert.equal(fs.statSync(home).mode & 0o777, 0o700, 'the state directory is made by the store, private');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout.split('\n').length, 2, 'one line, as ever');
  const nodeModule = createRequire(import.meta.url)('node:module');
  assert.equal(fs.existsSync(path.join(home, 'compile-cache')), typeof nodeModule.enableCompileCache === 'function', 'kept where Node can keep it');
});

test('the command line knows the command and its options: help, and a wrong option said in one line with exit 0 (nothing read for it)', () => {
  const help = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), '--help'], { encoding: 'utf8' }).stdout;
  assert.match(help, /^ {2}centaur statusline \[options\] {2}One line for Claude Code's status line \(reads the tower's glance\)$/m);
  // A typo in settings.json must not blank the status line: Claude Code shows nothing for a non-zero exit, and no stderr.
  for (const args of [['--rows', '3'], ['--row', '2'], ['--bogus'], ['--rows'], ['--then'], ['stray']]) {
    for (const lang of ['ko', 'en']) {
      const bad = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), 'statusline', ...args], { encoding: 'utf8', input: stdin(), env: { ...process.env, CENTAUR_LANG: lang, NO_COLOR: '1', COLUMNS: '200' }, timeout: 20_000 });
      assert.equal(bad.status, 0, `${args.join(' ')}: ${bad.stderr}`);
      const lines = bad.stdout.split('\n');
      assert.deepEqual([lines.length, lines[1]], [2, ''], `one line: ${JSON.stringify(bad.stdout)}`);
      assert.match(lines[0], lang === 'ko' ? /^centaur 상태 줄: settings\.json의 명령에 틀린 옵션이 있습니다 — .*(--rows|--row|--bogus|--then|stray)/ : /^centaur status line: the command in settings\.json has a wrong option — .*(--rows|--row|--bogus|--then|stray)/, lines[0]);
    }
  }
});

test('--setup carries the --rows and --home typed with it, over what an entry of its own gave', async () => {
  const claude = tmpDir('centaur-claude-');
  const user = path.join(claude, 'settings.json');
  const run = async (opts, settings = {}) => {
    let out = '';
    await runStatusline({ setup: true, ...opts }, {
      out: { write: (s) => { out += s; } }, env: { CLAUDE_CONFIG_DIR: claude, PATH: '', CENTAUR_LANG: 'en' },
      read: (file) => settings[file] ?? null, list: () => [],
    });
    return strip(out);
  };
  const home = path.resolve('/srv/ct').replace(/\\/g, '/');
  const typed = await run({ rows: '2', home: '/srv/ct' });
  assert.match(typed, new RegExp(`statusline --rows 2 --home '?${home.replace(/[/.]/g, '\\$&')}'?"`), typed);
  assert.ok(typed.includes(`Add this to ${user} `), typed);
  const own = { [user]: { statusLine: { type: 'command', command: 'centaur statusline --rows 1 --home /a' } } };
  const over = await run({ rows: '2' }, own);
  assert.match(over, / statusline --rows 2 --home \/a"/, over);
  assert.match(await run({}, own), / statusline --rows 1 --home \/a"/, 'nothing typed: the entry\'s own');
  // A --then typed with --setup is not put in the entry (the entry keeps the line in effect with --then of its own):
  // one line says so, and the entry is the one printed without it.
  const then = await run({ then: 'ccline --short' }, own);
  assert.ok(!then.includes('ccline'), `the typed command is not in the entry: ${then}`);
  assert.match(then, / statusline --rows 1 --home \/a"/, then);
  assert.equal(then.split('! The --then given with --setup is not put in this entry').length - 1, 1, `one line says it is not carried: ${then}`);
  assert.doesNotMatch(await run({}, own), /! .*--then/, 'nothing typed: nothing said');
});

test('--setup prints the entry for the status line in effect, read through the files it is given, and changes nothing', async () => {
  const claude = tmpDir('centaur-claude-');
  const user = path.join(claude, 'settings.json');
  const asked = [];
  const run = async (settings) => {
    let out = '';
    await runStatusline({ setup: true }, {
      out: { write: (s) => { out += s; } }, env: { CLAUDE_CONFIG_DIR: claude, PATH: '', CENTAUR_LANG: 'en' },
      read: (file) => { asked.push(file); return settings[file] ?? null; }, list: (dir) => { asked.push(dir); return []; },
    });
    return out;
  };
  const none = await run({});
  assert.match(none, /"refreshInterval": 10/);
  assert.ok(none.includes(`Add this to ${user} (or .claude/settings.json in a project)`), `the user file is where CLAUDE_CONFIG_DIR puts it: ${none}`);
  assert.match(none, /Nothing was changed/);
  assert.ok(!strip(none).includes('\\\\'), 'no backslashes in the snippet');
  // The user's own status line, as the files given say: kept with --then, in the file that sets it.
  const theirs = await run({ [user]: { statusLine: { type: 'command', command: '~/.claude/line.sh' } } });
  assert.ok(theirs.includes(`Put this in ${user}, which sets the status line in effect`), theirs);
  assert.match(theirs, /statusline --then '~\/\.claude\/line\.sh'/);
  assert.match(theirs, /Nothing was changed/);
  assert.ok(asked.includes(user) && asked.some((f) => f.endsWith('managed-settings.json')) && asked.some((f) => f.endsWith('managed-settings.d')), asked.join(', '));
  assert.deepEqual(fs.readdirSync(claude), [], 'nothing written');
});

test('--setup speaks as the rest of the status line does: Korean by default and under CENTAUR_LANG=ko, English under en; the entry pasted is the same in both', async () => {
  const claude = tmpDir('centaur-claude-');
  const user = path.join(claude, 'settings.json');
  const settings = { [user]: { statusLine: { type: 'command', command: '~/.claude/line.sh' } } };
  const run = async (env) => {
    let out = '';
    await runStatusline({ setup: true }, { out: { write: (s) => { out += s; } }, env: { CLAUDE_CONFIG_DIR: claude, PATH: '', ...env }, read: (file) => settings[file] ?? null, list: () => [] });
    return out;
  };
  /** The settings.json entry as printed (the lines from "{" to "}"), and every other line that says something. */
  const parts = (text) => {
    const lines = text.split('\n');
    const from = lines.indexOf('  {');
    const to = lines.indexOf('  }', from);
    return { entry: from >= 0 && to > from ? lines.slice(from, to + 1).join('\n') : null, words: [...lines.slice(0, Math.max(0, from)), ...lines.slice(to + 1)].filter((l) => l.trim()) };
  };
  const hangul = /[\uac00-\ud7a3]/;
  const ko = await run({ CENTAUR_LANG: 'ko' });
  const en = await run({ CENTAUR_LANG: 'en' });
  assert.equal(await run({}), ko, 'Korean is the default, as for the line itself');
  const [k, e] = [parts(ko), parts(en)];
  assert.ok(k.entry && e.entry, ko);
  assert.equal(k.entry, e.entry, 'the entry is not translated');
  assert.ok(JSON.parse(k.entry).statusLine.command.endsWith(" statusline --then '~/.claude/line.sh'"), k.entry);
  assert.ok(k.words.length >= 3 && k.words.every((l) => hangul.test(l)), `every sentence in Korean:\n${ko}`);
  assert.ok(e.words.length === k.words.length && !hangul.test(en), `every sentence in English:\n${en}`);
  assert.ok(k.words.some((l) => l.includes(user)) && e.words.some((l) => l.includes(user)), 'the file named in both');
  // The warnings too, and the Windows note: in the language set.
  const at = (scope, file, command) => ({ scope, file, command, ours: false });
  const cache = 'C:\\Users\\me\\.claude\\plugins\\cache\\centaur\\1.0\\bin\\centaur.js';
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const warned = parts(setupText({ platform: 'win32', found: [at('managed', '/etc/claude-code/managed-settings.json', 'echo "$USER\'s line"')], binPath: cache }));
    const unquotable = setupSnippet({ platform: 'linux', binPath: "/home/me/it's $HOME/centaur.js" }).warnings;
    const said = [...warned.words, ...unquotable];
    // The plugin cache and the command that cannot be quoted are warned of; that managed settings decide is said first.
    assert.ok(warned.words.filter((l) => l.startsWith('  ! ')).length === 2 && warned.words[0].includes('/etc/claude-code/managed-settings.json') && unquotable.length === 1, said.join('\n'));
    assert.ok(said.every((l) => hangul.test(l) === (lang === 'ko')), `${lang}:\n${said.join('\n')}`);
    assert.ok(unquotable[0].includes("/home/me/it's $HOME/centaur.js"), unquotable[0]);
    // Installing names the clone: a bare `npm i -g` installs whatever folder it is typed in, and centaur is not on npm.
    const install = said.filter((l) => l.includes('npm'));
    assert.ok(install.length === 2 && install.every((l) => l.includes('npm i -g .') && !/npm i -g\)/.test(l)), install.join('\n'));
  }
  assert.deepEqual(fs.readdirSync(claude), [], 'nothing written');
});

test('a wrong option typed with the setup is the typer\'s mistake: a usage error on stderr with exit 2, not blamed on settings.json; in settings.json it is still said in the line, exit 0', () => {
  const said = (typed) => {
    const out = []; const err = [];
    const code = refuseStatusline('option --rows must be a whole number from 0 to 2, not "3"', { typed, out: { write: (x) => out.push(x) }, err: { write: (x) => err.push(x) }, env: { NO_COLOR: '1', CENTAUR_LANG: 'en', COLUMNS: '200' } });
    return { code, out: out.join(''), err: err.join('') };
  };
  const typed = said(true);
  assert.equal(typed.code, 2);
  assert.match(typed.err, /^centaur statusline: option --rows .* — see centaur --help\n$/);
  assert.equal(typed.out, '');
  const inLine = said(false);
  assert.equal(inLine.code, 0);
  assert.match(inLine.out, /the command in settings\.json has a wrong option/);
  assert.equal(inLine.err, '');
});

// ── --face (D99) ───────────────────────────────────────────────────────────────────────────────────
const DUDEO = 'ᕦ(ᵒᴥᵒ)ᕤ';
/** The face of a character as termFaces gives it: dudeo's, and none for any other. */
const dudeoOnly = (character) => (character === 'dudeo' ? DUDEO : null);
const faced = (o = {}) => entry({ face: { kind: 'build', character: 'dudeo' }, ...o });

test('--face: this session\'s face first, in no colour (D78), then the line in the room the face leaves; the second row as it was', () => {
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const home = homeWith([other, faced()]);
    const at = (cols, face = null, rows = 1) => statusRows({ text: stdin(), home, now: NOW, cols, rows, write: false, face }).rows;
    const [first, second] = at(200, dudeoOnly, 2);
    assert.deepEqual(first.slice(0, 2), [['', DUDEO], ['', ' ']], `${lang}: the face and one space, neither coloured`);
    assert.deepEqual(first.slice(2), at(200)[0], `${lang}: then the line as it is without the face`);
    assert.deepEqual(second, at(200, null, 2)[1], `${lang}: the second row has no face`);
    // The face and its space come off the room first (8 cells here): the rest is the line as it is in that much less room.
    for (const cols of [60, 80, 124]) {
      const row = at(cols, dudeoOnly)[0];
      assert.deepEqual(row.slice(2), at(cols - cells(DUDEO) - 1)[0], `${lang} ${cols}`);
      assert.ok(widthOf(row) <= cols - 4, `${lang} ${cols}: ${paint(row)}`);
    }
  }
});

test('--face: with fewer than 40 cells left beside it the face goes whole, and the line is the one without it (D70: decoration first)', () => {
  setLang('ko');
  const home = homeWith([faced()]);
  const at = (cols, face = null) => statusRows({ text: stdin(), home, now: NOW, cols, write: false, face }).rows[0];
  // COLUMNS less the 4 cells of Claude Code's margin, less the face and its space: 40 is enough, 39 is not.
  const edge = 4 + cells(DUDEO) + 1 + 40;
  assert.deepEqual(at(edge, dudeoOnly).slice(0, 2), [['', DUDEO], ['', ' ']]);
  assert.deepEqual(at(edge - 1, dudeoOnly), at(edge - 1), 'one cell less: no face, the line as it is');
  assert.deepEqual(at(30, dudeoOnly), at(30));
});

test('--face: no face for a session whose entry has none, a character with no face, a face function that throws — and a planted id picks nothing', () => {
  setLang('ko');
  const base = (home) => statusRows({ text: stdin(), home, now: NOW, cols: 124, write: false }).rows;
  const withFace = (home, face) => statusRows({ text: stdin(), home, now: NOW, cols: 124, write: false, face }).rows;
  const plain = homeWith([entry()]);
  assert.deepEqual(withFace(plain, dudeoOnly), base(plain), 'an entry with no face');
  const home = homeWith([faced()]);
  assert.deepEqual(withFace(home, () => null), base(home), 'a character with no face');
  assert.deepEqual(withFace(home, () => { throw new Error('broken'); }), base(home), 'a face function that throws');
  assert.deepEqual(withFace(home, null), base(home), 'no --face');
  // The glance can be planted (D44): a face that is not two ids is none, and an id only picks among dj's faces.
  for (const face of [{ kind: 'build', character: '__proto__' }, { kind: 'build', character: 'toString' }, 'dudeo', { character: 'dudeo' }]) {
    const planted = homeWith([entry({ face })]);
    assert.deepEqual(withFace(planted, termFaces()), base(planted), JSON.stringify(face));
  }
  // A session the tower does not know: no character, no face.
  const stranger = homeWith([other]);
  assert.deepEqual(withFace(stranger, dudeoOnly), base(stranger));
});

test('--face on a stale glance: the face is dimmed with the rest of the line', () => {
  setLang('ko');
  const home = homeWith([faced()]);
  const { rows } = statusRows({ text: stdin(), home, now: T0 + 21_000, cols: 124, write: false, face: dudeoOnly });
  assert.deepEqual(rows[0].slice(0, 2), [['dim', DUDEO], ['dim', ' ']]);
  assert.ok(rows[0].every((p) => p[0] === 'dim'), 'every piece dimmed');
});

test('--face, the command: the face of this session\'s character from web/dj/terminal/faces.json; without --face nothing more is read', async () => {
  const home = homeNow([faced()]);
  const want = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/dj/terminal/faces.json'), 'utf8')).faces.dudeo.face;
  const on = await run({ home, face: true }, stdin(), { COLUMNS: '200' });
  assert.ok(on.startsWith(`${want} ● shop-api`), on);
  const off = await run({ home }, stdin(), { COLUMNS: '200' });
  assert.ok(off.startsWith('● shop-api'), off);
  assert.equal(on, `${want} ${off}`);
  assert.deepEqual(parseArgs(['--face'], OPTIONS.statusline), { _: [], face: true });
  const help = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'centaur.js'), '--help'], { encoding: 'utf8' }).stdout;
  const options = help.slice(help.indexOf('Options (statusline)'), help.indexOf('Options (glance)'));
  assert.match(options, /^ {2}--face {16}Put the face of the session's kind of work first \(dj kit, no colour\)$/m);
});

test('the entry printed for the settings carries --face: typed with it, or kept from centaur\'s entry in effect', async () => {
  const file = '/home/me/.claude/settings.json';
  const NEW = 'node /new/place/bin/centaur.js statusline';
  const entryOf = (text) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).statusLine.command;
  const printed = (found, given = null) => entryOf(setupText({ platform: 'linux', binPath: '/new/place/bin/centaur.js', found, given }));
  const ours = (command) => [{ scope: 'user', file, command, ours: true }];
  assert.equal(printed([], { face: true }), `${NEW} --face`);
  assert.equal(printed([], { face: false }), NEW);
  assert.equal(printed(ours('centaur statusline --rows 2 --face --then x')), `${NEW} --rows 2 --face --then x`);
  assert.equal(printed(ours('centaur statusline --face')), `${NEW} --face`);
  assert.equal(printed(ours('centaur statusline --rows 2'), { face: true }), `${NEW} --rows 2 --face`);
  assert.equal(printed(ours('centaur statusline --no-face')), NEW);
  assert.equal(printed([{ scope: 'user', file, command: '~/.claude/my-line.sh', ours: false }], { face: true }), `${NEW} --face --then '~/.claude/my-line.sh'`);
  // --no-face typed with --setup takes the face out of an entry that had it, as a typed --rows replaces the entry's.
  assert.equal(printed(ours('centaur statusline --face'), { face: false }), NEW);
  assert.equal(printed(ours('centaur statusline --rows 2 --face --then x'), { face: false }), `${NEW} --rows 2 --then x`);
  assert.equal(printed(ours('centaur statusline --rows 2'), { face: false }), `${NEW} --rows 2`);
  // Through the command, the setup reading the settings it is given.
  const claude = tmpDir('centaur-claude-');
  const setup = async (opts, command = null) => {
    let out = '';
    const read = (f) => (command && f === path.join(claude, 'settings.json') ? { statusLine: { type: 'command', command } } : null);
    await runStatusline({ setup: true, ...opts }, { out: { write: (s) => { out += s; } }, env: { CLAUDE_CONFIG_DIR: claude, PATH: '', CENTAUR_LANG: 'en' }, read, list: () => [] });
    return strip(out);
  };
  assert.match(await setup({ face: true }), / statusline --face"/);
  assert.match(await setup({}, 'centaur statusline --face'), / statusline --face"/, 'kept from the entry in effect');
  assert.match(await setup(parseArgs(['--no-face'], OPTIONS.statusline), 'centaur statusline --face'), / statusline"/, '--no-face takes it out');
});

test('--setup names a --face it could not carry: an entry whose words run no centaur status line it can read', () => {
  setLang('en');
  const file = '/home/me/.claude/settings.json';
  const NEW = 'node /new/place/bin/centaur.js statusline';
  const text = (command) => setupText({ platform: 'linux', binPath: '/new/place/bin/centaur.js', found: [{ scope: 'user', file, command, ours: true }] });
  const entryOf = (t) => JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)).statusLine.command;
  for (const [command, left] of [['my-centaur statusline --face', '--face'], ['my-centaur statusline --rows 2 --face', '--rows, --face'], ['centaur statusline --face --bogus', '--face, --bogus']]) {
    const said = text(command);
    assert.equal(entryOf(said), NEW, command);
    assert.ok(said.includes(`Some of what the entry in ${file} gives centaur could not be carried into this one (${left})`), `${command}\n${said}`);
  }
});

test('--setup does not name as left behind what was typed with it: the printed entry already says what was asked', () => {
  setLang('en');
  const file = '/home/me/.claude/settings.json';
  const text = (command, given) => setupText({ platform: 'linux', binPath: '/new/place/bin/centaur.js', found: [{ scope: 'user', file, command, ours: true }], given });
  const entryOf = (t) => JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)).statusLine.command;
  const leftOf = (t) => /could not be carried into this one \(([^)]*)\)/.exec(t)?.[1] ?? null;
  const NEW = 'node /new/place/bin/centaur.js statusline';
  // [entry in effect (unreadable, or read), typed with --setup, the entry printed, what the warning still names]
  for (const [command, given, entry, left] of [
    ['my-centaur statusline --face', { face: false }, NEW, null],
    ['my-centaur statusline --face', { face: true }, `${NEW} --face`, null],
    ['my-centaur statusline --rows 2', { rows: '1' }, `${NEW} --rows 1`, null],
    ['my-centaur statusline --rows 2 --face', { rows: '1' }, `${NEW} --rows 1`, '--face'],
    ['my-centaur statusline --home /x --face', { home: '/y', face: false }, `${NEW} --home /y`, null],
    ['centaur statusline --home "$HOME/x"', { home: '/y' }, `${NEW} --home /y`, null],
    ['centaur statusline --home "$HOME/x"', null, NEW, '--home'],
    ['centaur statusline --no-face --bogus', { face: true }, `${NEW} --face`, '--bogus'],
  ]) {
    const said = text(command, given);
    assert.equal(entryOf(said), entry, `${command} ${JSON.stringify(given)}`);
    assert.equal(leftOf(said), left, `${command} ${JSON.stringify(given)}\n${said}`);
  }
});

test('--setup says how often the entry in effect re-runs, when that is not what the snippet writes (10 s)', () => {
  const file = '/home/me/.claude/settings.json';
  const at = (o) => ({ file, scope: 'user', command: 'centaur statusline', ours: true, ...o });
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const said = (found) => setupText({ platform: 'linux', onPath: true, found });
    assert.ok(said([at({ refreshInterval: 5 })]).includes(t('sl.setup.refresh', { n: 5, m: 10 })), `${lang}: a 0.5.2 entry re-runs every 5 s`);
    assert.ok(said([at({ refreshInterval: 2, ours: false, command: '~/line.sh' })]).includes(t('sl.setup.refresh', { n: 2, m: 10 })), `${lang}: another line's entry too`);
    assert.ok(said([at({ refreshInterval: null })]).includes(t('sl.setup.refreshEvents', { m: 10 })), `${lang}: an entry that re-runs on Claude Code's events only`);
    for (const quiet of [[at({ refreshInterval: 10 })], []]) {
      const text = said(quiet);
      assert.ok(!text.includes(t('sl.setup.refresh', { n: 10, m: 10 })) && !text.includes(t('sl.setup.refreshEvents', { m: 10 })), `${lang}: nothing to say for ${JSON.stringify(quiet)}`);
    }
  }
  setLang('ko');
});
