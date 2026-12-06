// `centaur statusline` and `centaur glance`, written into xterm.js headless at the widths of the user's panes and with
// the width rules of the terminals they use (VS Code, Windows Terminal): no line may wrap, and the terminal must show
// what an infinitely wide one would — Hangul, emoji, a family emoji joined by ZWJ, colours and OSC 8 links included.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { makeTerm, linesOf, idealOf, wrapsOf } from './harness.js';
import { fake, tmpDir, T0 } from '../helpers.js';
import { statusLineInput } from '../../src/demo/fabricate.js';
import { runStatusline } from '../../src/cli/statusline.js';
import { runGlance } from '../../src/cli/glance.js';
import { writeGlance, GLANCE_SCHEMA } from '../../src/store/glance.js';
import { State } from '../../src/store/state.js';
import { setLang } from '../../web/js/i18n.js';

const NOW = T0 + 1000;
const SID = '44444444-aaaa-4bbb-8ccc-000000000004';
const entry = (o = {}) => ({
  id: SID, label: '결제-서비스-🛒-리팩터링-프로젝트', title: null, state: 'working', basis: 'observed', reason: 'busy', since: T0 - 60_000, signal: null,
  intent: '🧪 테스트를 돌리고 🚀 배포 전 점검을 마칩니다 — 원장 반올림 규칙 포함 😀😀😀', tool: { name: 'mcp__깃허브__풀리퀘스트_만들기', since: T0 - 4000 },
  evidence: 'stale', editsAfter: 2, context: { pct: 41, window: 200_000, exact: false }, agents: { running: 1, failed: 0 }, jobs: { running: 0, unknown: 0 },
  approvals: [], queued: 0, memos: 0, cost: { usd: null, live: false }, mode: null, unread: false, score: 0, rank: 1, badge: 1, ...o,
});
const SESSIONS = [
  entry({ id: '55555555-aaaa-4bbb-8ccc-000000000005', label: '모바일-앱-👩‍👩‍👧-가족', state: 'needs_you', reason: 'approval', since: T0 - 18_000, signal: { code: 'approval', level: 3 }, intent: null, tool: null, evidence: 'na',
    approvals: [{ rule: 'force-push-to-a-very-long-protected-branch-name', since: T0 - 18_000, deadline: T0 + 43_000 }], badge: 2 }),
  entry(),
  entry({ id: '66666666-aaaa-4bbb-8ccc-000000000006', label: '문서', state: 'your_turn', reason: 'done', unread: true, since: T0 - 300_000, intent: null, tool: null, evidence: 'verified', badge: 3 }),
  entry({ id: '77777777-aaaa-4bbb-8ccc-000000000007', label: 'infra ☁️ 🖥 플랫폼', state: 'idle', reason: 'done', since: T0 - 3600_000, intent: null, tool: null, evidence: 'na', badge: 4 }),
];
const FILE = {
  schema: GLANCE_SCHEMA, at: T0, writer: { pid: process.pid, kind: 'tower' }, tower: { watching: true, gate: 'on' },
  fleet: { needs_you: 1, working: 1, your_turn: 1, idle: 1, approvals: 1, queued: 0 }, rate: { fiveHourPct: 91.5, sevenDayPct: 76.2 }, sessions: SESSIONS,
};

/** What a program printed, as a terminal of `cols` columns of a model shows it. `indent`: Claude Code's own padding. */
async function shown(stream, { cols, model, indent = '' }) {
  const term = makeTerm({ cols, rows: 30, model, convertEol: true });
  const text = stream.split('\n').map((l) => (l ? indent + l : l)).join('\n');
  await new Promise((resolve) => { term.write(text, resolve); });
  const r = { lines: linesOf(term), ideal: idealOf(text), wraps: wrapsOf(term) };
  term.dispose();
  return r;
}

async function statusline(home, cols, { rows = 2, lang = 'ko' } = {}) {
  let out = '';
  // Limits whose windows reset after NOW: one already reset is not said (D64).
  const rateLimits = { five_hour: { used_percentage: 23.5, resets_at: (T0 + 2 * 3600_000) / 1000 }, seven_day: { used_percentage: 41.2, resets_at: (T0 + 3 * 86_400_000) / 1000 } };
  const stdin = Readable.from([Buffer.from(JSON.stringify(statusLineInput(fake({ id: SID, cwd: '/work/결제-서비스' }), { rate_limits: rateLimits })))]);
  await runStatusline({ rows, home }, { stdin, out: { write: (s) => { out += s; } }, env: { COLUMNS: String(cols), CENTAUR_LANG: lang }, now: () => NOW });
  return out;
}

async function glance(home, cols, opts = {}) {
  let out = '';
  await runGlance({ home, color: true, ...opts }, { out: { write: (s) => { out += s; }, isTTY: true, columns: cols }, env: { CENTAUR_LANG: 'ko' }, now: () => NOW });
  return out;
}

test.after(() => setLang('ko'));

for (const model of ['vscode', 'wt']) {
  for (const cols of [40, 60, 80, 120]) {
    test(`statusline, ${model} ${cols}: two rows under Claude Code's prompt, nothing wraps`, async () => {
      const home = tmpDir('centaur-home-');
      writeGlance(home, FILE, { now: T0 });
      for (const lang of ['ko', 'en']) {
        const stream = await statusline(home, cols, { lang });
        assert.equal(stream.split('\n').filter(Boolean).length, 2, stream);
        const r = await shown(stream, { cols, model, indent: '  ' });
        assert.equal(r.wraps, 0, `${lang}: ${JSON.stringify(r.lines)}`);
        assert.deepEqual(r.lines, r.ideal);
      }
      // No glance, no tower: the line says so, and still fits.
      const bare = await shown(await statusline(tmpDir('centaur-home-'), cols), { cols, model, indent: '  ' });
      assert.equal(bare.wraps, 0);
      assert.ok(bare.lines[0].includes('관제탑 꺼짐'), JSON.stringify(bare.lines));
      assert.equal(bare.lines.filter((l) => l.includes('5시간')).length, 1, 'the limits once, on the second row');
    });

    test(`centaur glance, ${model} ${cols}: one line a session with colours and links, nothing wraps`, async () => {
      const home = tmpDir('centaur-home-');
      writeGlance(home, FILE, { now: T0 });
      new State(home, () => T0).writeTower({ pid: process.pid, port: 7373, host: '127.0.0.1', watchingAt: T0 }, T0);
      for (const all of [false, true]) {
        const stream = await glance(home, cols, { all });
        assert.ok(stream.includes('\u001b]8;;http://127.0.0.1:7373/#/s/'), 'linked');
        const r = await shown(stream, { cols, model });
        assert.equal(r.wraps, 0, JSON.stringify(r.lines));
        assert.deepEqual(r.lines, r.ideal);
        // The header, the account's band, the sessions, the idle count, where the deck is.
        assert.equal(r.lines.length, all ? 1 + 1 + 4 + 1 : 1 + 1 + 3 + 1 + 1, JSON.stringify(r.lines));
      }
    });
  }
}
