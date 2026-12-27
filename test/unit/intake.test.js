// src/core/intake.js reads what Claude Code hands the status line (the only reader of that format, D44);
// src/store/intake.js keeps it as sessions/<id>/intake.json; the index shows it as the exact window and the live cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree, statusLineInput, encodeCwd } from '../../src/demo/fabricate.js';
import { intakeOf, checkIntake, intakeDue, intakeApplies, INTAKE_SCHEMA, INTAKE_SLACK_MS, INTAKE_RESTAMP_MS } from '../../src/core/intake.js';
import { glanceOf, glanceEntries } from '../../src/core/glance.js';
import { contextInfo } from '../../src/core/metrics.js';
import { digestOf } from '../../src/core/digest.js';
import { glanceLine } from '../../web/js/words.js';
import { getLang, setLang } from '../../web/js/i18n.js';
import { writeIntake, readIntake } from '../../src/store/intake.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { statusRows } from '../../src/cli/statusline.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '22222222-aaaa-4bbb-8ccc-000000000002';
const sample = (over = {}) => statusLineInput(fake({ id: SID, cwd: '/work/shop-api', version: '2.1.334' }), over);

test('intakeOf: the documented sample becomes numbers and short words', () => {
  const got = intakeOf(JSON.stringify(sample()), { at: T0 });
  assert.deepEqual(got.record, {
    schema: INTAKE_SCHEMA, at: T0, version: '2.1.334', model: 'test-model', effort: 'high',
    context: { window: 200_000, usedPct: 8 },
    cost: { usd: 0.01234, linesAdded: 156, linesRemoved: 23 },
    rate: { fiveHourPct: 23.5, fiveHourResetsAt: 1738425600_000, sevenDayPct: 41.2, sevenDayResetsAt: 1738857600_000 },
    pr: { number: 1234, url: 'https://github.com/acme/shop-api/pull/1234', state: 'pending' },
    worktree: { name: 'my-feature', branch: 'worktree-my-feature' },
    unknown: 0,
  });
  assert.deepEqual([got.sessionId, got.cwd, got.name, got.modelName, got.remote, got.unknownKeys], [SID, '/work/shop-api', 'checkout-fix', 'Test Model', false, []]);
  // The transcript path is for the status line to look at its time (intakeDue), never kept.
  assert.equal(got.transcriptPath, sample().transcript_path);
  assert.ok(!JSON.stringify(got.record).includes('.jsonl'));
  for (const bad of [5, '', 'x'.repeat(5000), 'a\0b']) assert.equal(intakeOf(sample({ transcriptPath: bad })).transcriptPath, null, String(bad).slice(0, 9));
  assert.deepEqual(intakeOf(sample()).record.context, got.record.context, 'the parsed object reads as its text does');
  assert.equal(intakeOf(sample()).record.at, null, 'no time unless the caller gives one');
});

test('intakeOf: what is missing is null, and what is not JSON or not an object is no intake', () => {
  for (const text of ['', 'not json', 'null', '[]', '42', '"text"']) assert.equal(intakeOf(text), null, text);
  const bare = intakeOf('{}', { at: T0 });
  assert.deepEqual(bare.record, {
    schema: INTAKE_SCHEMA, at: T0, version: null, model: null, effort: null, context: { window: null, usedPct: null },
    cost: { usd: null, linesAdded: null, linesRemoved: null }, rate: { fiveHourPct: null, fiveHourResetsAt: null, sevenDayPct: null, sevenDayResetsAt: null },
    pr: null, worktree: null, unknown: 0,
  });
  assert.deepEqual([bare.sessionId, bare.cwd, bare.name, bare.modelName, bare.transcriptPath], [null, null, null, null, null]);
  // Before the first response the percentages are null (documented): no number is made up.
  const early = intakeOf(sample({ context_window: { context_window_size: 200_000, used_percentage: null }, rate_limits: undefined, pr: undefined, worktree: undefined, effort: undefined }));
  assert.deepEqual([early.record.context, early.record.rate.fiveHourPct, early.record.pr, early.record.worktree, early.record.effort], [{ window: 200_000, usedPct: null }, null, null, null, null]);
});

test('intakeOf: a value of the wrong type or out of range is dropped, not guessed at', () => {
  const r = intakeOf(sample({
    version: { major: 2 }, model: 'test-model', effort: { level: 'EXTREME!!' },
    context_window: { context_window_size: -5, used_percentage: 140 },
    cost: { total_cost_usd: '0.5', total_lines_added: 1.5, total_lines_removed: -1 },
    rate_limits: { five_hour: { used_percentage: 'a lot', resets_at: 'soon' }, seven_day: [] },
    pr: { number: 'twelve', url: 42, review_state: 'merged' },
    worktree: { name: 7, branch: null },
  }), { at: T0 }).record;
  assert.deepEqual([r.version, r.model, r.effort], [null, null, null], 'model must be an object with an id');
  assert.deepEqual(r.context, { window: null, usedPct: null });
  assert.deepEqual(r.cost, { usd: null, linesAdded: null, linesRemoved: null });
  assert.deepEqual(r.rate, { fiveHourPct: null, fiveHourResetsAt: null, sevenDayPct: null, sevenDayResetsAt: null });
  assert.equal(r.pr, null, 'a pull request with neither a number nor an https link is none');
  assert.equal(r.worktree, null);
  assert.equal(intakeOf(sample({ context_window: { context_window_size: 1e12 } })).record.context.window, null, 'no window is a trillion tokens');
  assert.equal(intakeOf(sample({ session_id: 'x'.repeat(300) })).sessionId, null);
});

test('intakeOf: 10k-character strings are kept to 200, and a pull request link only when it is https', () => {
  const long = 'ㄱ'.repeat(10_000);
  const r = intakeOf(sample({ session_name: long, model: { id: long, display_name: long }, worktree: { name: long, branch: `😀${long}` } }));
  for (const s of [r.name, r.modelName, r.record.model, r.record.worktree.name, r.record.worktree.branch]) {
    assert.ok(s.length <= 200 && s.endsWith('…'), String(s.length));
    assert.ok(!/[\ud800-\udbff]…$/.test(s), 'never cut through a surrogate pair');
  }
  for (const url of ['http://github.com/acme/shop-api/pull/1', 'javascript:alert(1)', 'https://evil.example/"><script>', `https://x.example/${'a'.repeat(300)}`, 'HTTPS://ok.example/1']) {
    const pr = intakeOf(sample({ pr: { number: 1, url } })).record.pr;
    assert.equal(pr.number, 1);
    assert.equal(pr.url, url === 'HTTPS://ok.example/1' ? url : null, url.slice(0, 40));
  }
  assert.deepEqual(intakeOf(sample({ pr: { number: 7, url: 'https://gitlab.example/g/p/-/merge_requests/7', review_state: 'approved', kind: 'mr' } })).record.pr,
    { number: 7, url: 'https://gitlab.example/g/p/-/merge_requests/7', state: 'approved', kind: 'mr' });
});

test('intakeOf: keys it does not read are counted, never kept', () => {
  const got = intakeOf(sample({ brand_new: { secret: 'sk-ant-xxxx' }, cost: { total_cost_usd: 1, new_meter: 3 }, context_window: { context_window_size: 200_000, next_thing: 1 } }), { at: T0 });
  assert.deepEqual(got.unknownKeys.sort(), ['brand_new', 'context_window.next_thing', 'cost.new_meter']);
  assert.equal(got.record.unknown, 3);
  assert.ok(!JSON.stringify(got.record).includes('sk-ant'));
  // The undocumented keys read in the binary (GROUND-TRUTH §5) are known, not drift.
  assert.equal(intakeOf(sample({ scratchpad_dir: '/tmp/x', agent_id: 'a1', agent_type: 'x', remote: { session_id: 's' }, workspace: { current_dir: '/w', cloud_dir: '/c' } })).record.unknown, 0);
  assert.equal(intakeOf(sample({ remote: { session_id: 's' } })).remote, true);
});

test('checkIntake: a record read back is held to the same rules as a new one', () => {
  const r = intakeOf(sample(), { at: T0 }).record;
  assert.deepEqual(checkIntake(JSON.parse(JSON.stringify(r))), r);
  for (const bad of [null, [], 'x', { ...r, schema: 'centaur.intake/9' }, { ...r, at: 'now' }]) assert.equal(checkIntake(bad), null, JSON.stringify(bad)?.slice(0, 40));
  const tampered = checkIntake({ ...r, model: 'm'.repeat(5000), pr: { number: 3, url: 'http://x/3', state: 'evil' }, context: { window: 'big', usedPct: 900 }, unknown: -4, extra: '<script>' });
  assert.deepEqual([tampered.model.length <= 200, tampered.pr, tampered.context, tampered.unknown, 'extra' in tampered], [true, { number: 3, url: null, state: null }, { window: null, usedPct: null }, 0, false]);
});

test('intakeDue: at most once per 5 s while it changes, at once for a new window or pull request; nothing new, only once the transcript moved on past it', () => {
  const a = intakeOf(sample(), { at: T0 }).record;
  const costs = (usd, at) => ({ ...a, at, cost: { ...a.cost, usd } });
  const same = (at) => ({ ...a, at });
  assert.equal(intakeDue(null, a, T0), true);
  assert.equal(intakeDue(a, costs(0.02, T0 + 1000), T0 + 1000), false);
  assert.equal(intakeDue(a, costs(0.02, T0 + 5000), T0 + 5000), true);
  assert.equal(intakeDue(a, same(T0 + 60_000), T0 + 60_000), false, 'the same news is not written again');
  // A quiet session: its transcript last changed before the intake was written. However long the status line runs, it writes nothing.
  for (const later of [60_000, 3_600_000]) assert.equal(intakeDue(a, same(T0 + later), T0 + later, { changedAt: T0 - 300 }), false, `quiet, ${later / 1000} s on`);
  // The transcript moved on without news for the status line: written again only once the intake would otherwise go stale.
  assert.equal(intakeDue(a, same(T0 + 60_000), T0 + 60_000, { changedAt: T0 + INTAKE_RESTAMP_MS - 1 }), false, 'moved on, not far');
  assert.equal(intakeDue(a, same(T0 + 60_000), T0 + 60_000, { changedAt: T0 + INTAKE_RESTAMP_MS }), true, 'moved on past it: written again (intakeApplies)');
  assert.equal(intakeDue(a, same(T0 + 60_000), T0 + 60_000, { changedAt: T0 + 120_000 }), false, 'a transcript time in the future says nothing');
  assert.ok(INTAKE_RESTAMP_MS < INTAKE_SLACK_MS, 'a status line that runs after the transcript moves keeps its intake fresh');
  assert.equal(intakeApplies(same(T0 + 60_000), { alive: true, changedAt: T0 + 60_000 - 300, now: T0 + 60_000 }), true, 'and what it wrote again speaks for the session');
  assert.equal(intakeDue(a, { ...a, at: T0 + 1, context: { window: 1_000_000, usedPct: 2 } }, T0 + 1), true);
  assert.equal(intakeDue(a, { ...a, at: T0 + 1, pr: { ...a.pr, state: 'approved' } }, T0 + 1), true);
  assert.equal(intakeDue(a, { ...a, at: T0 + 1, pr: null }, T0 + 1), true, 'a pull request that merged');
  assert.equal(intakeDue(a, costs(0.03, T0 - 50_000), T0 - 50_000), true, 'a clock that went back is not a reason to stop');
});

test('writeIntake: written at most once per 5 s under a fake clock, atomic and private', () => {
  const home = tmpDir();
  const state = new State(home);
  const results = [];
  for (let s = 0; s <= 30; s += 1) {
    const r = intakeOf(sample({ cost: { total_cost_usd: 0.01 * (s + 1) } })).record;
    results.push([s, writeIntake(state, SID, r, { now: T0 + s * 1000 })]);
  }
  assert.deepEqual(results.filter(([, w]) => w === 'written').map(([s]) => s), [0, 5, 10, 15, 20, 25, 30]);
  assert.equal(readIntake(state, SID).cost.usd, 0.31);
  const file = path.join(home, 'sessions', SID, 'intake.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['intake.json'], 'no temporary file is left behind');
  // A new window is written at once.
  assert.equal(writeIntake(state, SID, intakeOf(sample({ cost: { total_cost_usd: 0.31 }, context_window: { context_window_size: 1_000_000, used_percentage: 3 } })).record, { now: T0 + 30_500 }), 'written');
  assert.equal(writeIntake(state, '../../etc', intakeOf(sample()).record, { now: T0 }), 'refused');
  assert.equal(writeIntake(state, SID, { not: 'a record' }, { now: T0 }), 'refused');
  fs.writeFileSync(file, '{ broken');
  assert.equal(readIntake(state, SID), null);
  assert.equal(writeIntake(state, SID, intakeOf(sample()).record, { now: T0 + 31_000 }), 'written', 'a broken file is written over');
});

/**
 * An index over one session (live unless `alive` is false) of `tokens` context tokens, with or without an intake written
 * at `at`. Its process started five minutes before its first record, as a session's starts before the human types.
 */
async function indexed({ tokens, intake = null, model, at = T0, alive = true }) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const f = fake({ id: SID, cwd: '/work/shop-api', context: tokens, ...(model ? { model } : {}) }).prompt('결제 모듈을 리팩터링해줘').say('보고합니다.').live('idle', { startedAt: T0 - 5 * 60_000 });
  writeTree(root, [f]);
  const state = new State(home);
  if (intake) writeIntake(state, SID, intake, { now: at });
  const index = new Index({ roots: [root], state, desk: new Desk({ state }), isAlive: () => alive, procStartOf: () => null, now: () => T0 + 60_000 });
  await index.scan();
  return { index, state, row: () => index.overview().sessions.find((r) => r.id === SID) };
}

test('the index: an intake window makes the context exact (150k tokens: 75 % on the 200k guess, 15 % of 1M)', async () => {
  const guess = (await indexed({ tokens: 150_000 })).row();
  assert.deepEqual([guess.context.pct, guess.context.window, guess.context.exact], [75, 200_000, false]);
  const told = await indexed({ tokens: 150_000, intake: intakeOf(sample({ context_window: { context_window_size: 1_000_000, used_percentage: 15 } })).record });
  const row = told.row();
  assert.deepEqual([row.context.pct, row.context.window, row.context.exact], [15, 1_000_000, true]);
  // Past 200k the guess already widens to 1M (src/core/metrics.js): 300k tokens read 30 % there, and 75 % of a 400k window that is reported.
  assert.deepEqual([(await indexed({ tokens: 300_000 })).row().context.pct, (await indexed({ tokens: 300_000, intake: intakeOf(sample({ context_window: { context_window_size: 400_000 } })).record })).row().context.pct], [30, 75]);
  assert.deepEqual(row.cost, { usd: 0.01234, live: true });
  assert.deepEqual(row.meta, { effort: 'high', pr: { number: 1234, url: 'https://github.com/acme/shop-api/pull/1234', state: 'pending' }, worktree: { name: 'my-feature', branch: 'worktree-my-feature' }, version: '2.1.334' });
  assert.equal(told.index.intake(SID).context.window, 1_000_000);
  assert.deepEqual(guess.cost, { usd: null, live: false });
  assert.equal(guess.meta, null);
});

test('the index: an intake speaks only for a live session and only while fresh; otherwise the transcript decides and its cost is last known', async () => {
  // The transcript's last record is at T0 + 900 ms; the status line last ran three days before (resumed elsewhere since).
  const told = intakeOf(sample({ usedPct: 10, usd: 0.5 })).record;
  // The reader's now is T0 + 60 s: an intake stamped later than that (a clock that was ahead) proves nothing.
  for (const [alive, at, live] of [[true, T0, true], [true, T0 - 3 * 86_400_000, false], [false, T0, false], [false, T0 - 3 * 86_400_000, false],
    [true, T0 + 900 - INTAKE_SLACK_MS, true], [true, T0 + 900 - INTAKE_SLACK_MS - 1, false],
    [true, T0 + 60_000, true], [true, T0 + 60_001, false], [true, T0 + 2 * 86_400_000, false]]) {
    const { index, row } = await indexed({ tokens: 180_000, intake: told, at, alive });
    const r = row();
    const g = glanceOf(r);
    const what = `alive ${alive}, written at T0 ${at >= T0 ? '+' : '−'} ${Math.abs(at - T0) / 1000} s`;
    if (live) {
      assert.deepEqual([r.context.pct, r.context.exact, r.cost, g.context, g.cost], [10, true, { usd: 0.5, live: true }, { pct: 10, window: 200_000, exact: true }, { usd: 0.5, live: true }], `${what}: the row says what Claude Code measured, as the glance does`);
    } else {
      assert.equal(index.intake(SID), null, what);
      assert.deepEqual([r.context.pct, r.context.exact, r.cost], [90, false, { usd: 0.5, live: false }], `${what}: the transcript's context, the cost as last known`);
      assert.deepEqual([g.context.pct, g.context.exact, g.cost], [90, false, { usd: 0.5, live: false }], what);
      assert.equal(r.meta.pr.number, 1234, 'what it last reported is still shown as such');
    }
  }
  const at = (ms) => ({ ...told, at: ms });
  const now = T0;
  assert.deepEqual([intakeApplies(at(T0), { alive: true, changedAt: T0, now }), intakeApplies(at(T0), { alive: false, changedAt: T0, now }), intakeApplies(null, { alive: true, changedAt: T0, now }),
    intakeApplies(at(T0 - INTAKE_SLACK_MS - 1), { alive: true, changedAt: T0, now }), intakeApplies(at(T0 - 86_400_000), { alive: true, changedAt: null, now }), intakeApplies(told, { alive: true, changedAt: T0, now })],
  [true, false, false, false, true, false]);
  // A record from the reader's future proves nothing; an assistant record from it is not held against a record; with no
  // clock of the reader's nothing can be judged.
  assert.deepEqual([intakeApplies(at(T0 + 1), { alive: true, changedAt: null, now }), intakeApplies(at(T0 - 86_400_000), { alive: true, changedAt: T0 + 1, now }),
    intakeApplies(at(T0), { alive: true, changedAt: T0 })], [false, true, false]);
});

test('while Claude Code\'s percentage speaks for a session, every surface built from its row says that one figure: the row and the detail, the attention, the digest, the glance line (D46)', async () => {
  const lang = getLang();
  setLang('ko');
  /** A working session (its Bash runs) holding `tokens`, whose status line reported `usedPct` of a 200k window just now. */
  const look = async (tokens, usedPct) => {
    const root = tmpDir('centaur-claude-');
    const home = tmpDir('centaur-home-');
    const f = fake({ id: SID, cwd: '/work/payments', context: tokens }).prompt('결제 모듈을 고쳐줘').say('결제 모듈을 고칩니다.').pending('Bash', { command: 'npm test' })
      .live('busy', { startedAt: T0 - 5 * 60_000 });
    writeTree(root, [f]);
    const said = Date.parse(f.records.at(-1).timestamp);
    const state = new State(home);
    assert.equal(writeIntake(state, SID, intakeOf(statusLineInput(f, { window: 200_000, usedPct }), { at: said + 300 }).record, { now: said + 300 }), 'written');
    const now = said + 2000;
    const index = new Index({ roots: [root], state, desk: new Desk({ state }), isAlive: () => true, procStartOf: () => null, now: () => now });
    await index.scan();
    const row = index.overview().sessions.find((r) => r.id === SID);
    const d = await index.detail(SID);
    const counted = f.records.findLast((r) => r.type === 'assistant').message.usage;
    const line = glanceLine(glanceEntries([row], [])[0], now, { width: 400 }).map((p) => p[1]).join('');
    return {
      applies: index.intake(SID) !== null, row, d, line,
      transcript: counted.input_tokens + counted.cache_read_input_tokens + counted.cache_creation_input_tokens,
      high: row.attention.filter((a) => a.code === 'context_high').map((a) => [a.level, a.n]),
      digest: digestOf(d, { now, fence: 'abcdef0123456789', lang: 'ko' }).text.split('\n').find((l) => l.startsWith('- 맥락')) ?? null,
      figures: [...line.matchAll(/컨텍스트 (\d+)%/g)].map((m) => Number(m[1])),
    };
  };
  try {
    // The transcript holds some 91 % of the window; Claude Code measured 41 %. The row says 41 and no count that reads
    // otherwise; no context signal is raised from the transcript's 91.
    const low = await look(180_000, 41);
    assert.equal(low.applies, true);
    assert.ok(Math.round((low.transcript / 200_000) * 100) >= 90, `the transcript holds ${low.transcript}`);
    assert.deepEqual(low.row.context, { tokens: null, window: 200_000, pct: 41, windowInferred: false, exact: true }, 'the row');
    assert.deepEqual(low.d.context, low.row.context, 'the detail (the page and the digest read it)');
    assert.deepEqual(low.high, [], 'no context signal from the transcript\'s count');
    assert.equal(low.digest, '- 맥락: 41% / 200000 (Claude Code가 잰 사용률)');
    assert.deepEqual(low.figures, [41], low.line);
    // The other way round: the transcript holds 11 %, Claude Code measured 91 %. The signal says 91, at its level.
    const high = await look(20_000, 91);
    assert.deepEqual([high.row.context.pct, high.row.context.tokens, high.high], [91, null, [[1, 91]]]);
    assert.ok(high.figures.length > 0 && high.figures.every((n) => n === 91), high.line);
    // Where the transcript's count is Claude Code's figure (within a point: its own rounding), the row keeps the count.
    const same = await look(81_000, 41);
    assert.ok(Math.abs((same.transcript / 200_000) * 100 - 41) < 1, `the transcript holds ${same.transcript}`);
    assert.deepEqual(same.row.context, { tokens: same.transcript, window: 200_000, pct: 41, windowInferred: false, exact: true });
    assert.equal(same.digest, `- 맥락: ${same.transcript} 토큰 / 200000 (41%)`);
    assert.deepEqual(same.figures, [41], same.line);
  } finally { setLang(lang); }
  // contextInfo decides it, for the attention and the row alike: Claude Code's percentage counts only beside the window
  // it reported, and a count more than a point off it is not shown.
  const s = (tokens) => ({ usage: { context: tokens, contextPeak: tokens }, model: 'test-model' });
  assert.deepEqual(contextInfo(s(182_000), { window: 200_000, usedPct: 41 }), { tokens: null, window: 200_000, pct: 41, windowInferred: false });
  assert.deepEqual(contextInfo(s(83_900), { window: 200_000, usedPct: 41.5 }), { tokens: 83_900, window: 200_000, pct: 42, windowInferred: false });
  assert.deepEqual(contextInfo(s(182_000), { usedPct: 41 }), { tokens: 182_000, window: 200_000, pct: 91, windowInferred: true }, 'no window reported: the transcript decides');
  assert.deepEqual(contextInfo(s(182_000), { window: 200_000, usedPct: null }), { tokens: 182_000, window: 200_000, pct: 91, windowInferred: false }, 'no percentage reported');
});

test('the index: an intake is never a hook signal, and a new one is read on the next scan', async () => {
  const { index, state, row } = await indexed({ tokens: 40_000, intake: intakeOf(sample()).record });
  assert.equal(row().hooked, false, 'the status line is not a hook');
  assert.equal(index.health().hooked, 0);
  writeIntake(state, SID, intakeOf(sample({ context_window: { context_window_size: 1_000_000, used_percentage: 4 } })).record, { now: T0 + 10_000 });
  const changed = await index.scan({ hotOnly: true });
  assert.deepEqual(changed, [SID], 'a new intake is a change the views hear of');
  assert.deepEqual([row().context.window, row().context.exact, row().hooked], [1_000_000, true, false]);
  assert.deepEqual(await index.scan({ hotOnly: true }), [], 'and only once');
});

test('a quiet status line writes nothing: run every 5 s with nothing new over a quiet transcript, the intake is written once, still speaks for the session, and the views hear of no change', async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const f = fake({ id: SID, cwd: '/work/shop-api', context: 40_000 }).prompt('결제 모듈을 리팩터링해줘').say('보고합니다.').live('idle');
  writeTree(root, [f]);
  const file = path.join(root, 'projects', encodeCwd(f.cwd), `${SID}.jsonl`);
  const touch = (ms) => fs.utimesSync(file, ms / 1000, ms / 1000);
  touch(T0 + 1000);
  const state = new State(home);
  let now = T0 + 60_000;
  const text = JSON.stringify(statusLineInput(f, { transcriptPath: file, usedPct: 20 }));
  const line = () => statusRows({ text, home, now, cols: 120 });
  line();
  const index = new Index({ roots: [root], state, desk: new Desk({ state }), isAlive: () => true, procStartOf: () => null, now: () => now });
  await index.scan();
  const writes = [];
  const changes = [];
  for (let s = 5; s <= 120; s += 5) {
    now += 5000;   // refreshInterval: 5, and nothing new to say
    const at = readIntake(state, SID).at;
    line();
    if (readIntake(state, SID).at !== at) writes.push(s);
    if ((await index.scan({ hotOnly: true })).includes(SID)) changes.push(s);
  }
  assert.deepEqual({ writes, changes }, { writes: [], changes: [] }, 'nothing written, and no change for the views to hear of');
  assert.equal(index.intake(SID)?.context.usedPct, 20, 'the intake written two minutes ago still speaks for the quiet session');
  /** What the fake writes next goes into the transcript at `now`, as Claude Code appends it. */
  const append = (make) => { f.clock = now; const from = f.records.length; make(f); for (const r of f.records.slice(from)) fs.appendFileSync(file, `${JSON.stringify(r)}\n`); touch(now); };
  // The human writes again. A prompt is no assistant message: Claude Code does not run the status line for it, and the
  // intake two minutes old still speaks for the session.
  now += 1000;
  append((x) => x.prompt('다음은 무엇을 할까?'));
  await index.scan({ hotOnly: true });
  assert.equal(index.intake(SID)?.context.usedPct, 20, 'a prompt after the quiet stretch: the intake still speaks for the session');
  // The reply comes, and Claude Code runs the status line some 300 ms after it, with nothing new to say.
  now += 2000;
  append((x) => x.say('테스트를 더 붙이겠습니다.'));
  now += 300;
  line();
  assert.equal(readIntake(state, SID).at, now, 'the same news is written again: the transcript moved on past it');
  await index.scan({ hotOnly: true });
  assert.equal(index.intake(SID)?.context.usedPct, 20, 'and it speaks for the session');
});

/**
 * A live session on a 1M window: Claude Code says 16.5 %, the transcript holds 165k tokens (83 % of the 200k window the
 * tower would guess, and a context_high). Its last assistant record called Bash, and the status line ran 300 ms after it.
 * `append` writes what the fake makes next into the transcript at the clock's time, as Claude Code appends it.
 */
async function largeWindow({ alive = true } = {}) {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const f = fake({ id: SID, cwd: '/work/shop-api', context: 165_000 }).prompt('테스트를 돌려줘').say('돌립니다.').pending('Bash', { command: 'npm test' }).live('busy');
  writeTree(root, [f]);
  const file = path.join(root, 'projects', encodeCwd(f.cwd), `${SID}.jsonl`);
  const clock = { now: Date.parse(f.records.at(-1).timestamp) };
  const touch = () => fs.utimesSync(file, clock.now / 1000, clock.now / 1000);
  touch();
  clock.now += 300;
  const state = new State(home);
  const text = JSON.stringify(statusLineInput(f, { transcriptPath: file, window: 1_000_000, usedPct: 16.5, usd: 2.5 }));
  const line = () => statusRows({ text, home, now: clock.now, cols: 120 });
  line();
  const index = new Index({ roots: [root], state, desk: new Desk({ state }), isAlive: () => alive, procStartOf: () => null, now: () => clock.now });
  await index.scan();
  const toolUseId = f.records.at(-1).message.content[0].id;
  const append = (make) => { f.clock = clock.now; const from = f.records.length; make(f); for (const r of f.records.slice(from)) fs.appendFileSync(file, `${JSON.stringify(r)}\n`); touch(); };
  const toolResult = () => append((x) => {
    const r = x.base('user');
    r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok', is_error: false }] };
    r.toolUseResult = { stdout: 'ok', stderr: '', interrupted: false, isImage: false, noOutputExpected: false };
    x.records.push(r);
  });
  const look = () => {
    const row = index.overview().sessions.find((r) => r.id === SID);
    const g = glanceOf(row);
    return { applies: index.intake(SID) !== null, context: g.context.exact ? [g.context.pct, true] : ['guess', false], live: g.cost.live, signal: g.signal?.code ?? null };
  };
  return { clock, state, line, index, append, toolResult, look };
}
/** What a glance shows while the intake speaks for the session, and once the transcript decides again. */
const SPEAKS = { applies: true, context: [17, true], live: true, signal: null };
const GUESSED = { applies: false, context: ['guess', false], live: false, signal: 'context_high' };

test('a quiet stretch of 60 s, then a tool result and then a prompt: the intake still speaks for the live session (the context exact, the cost live, no context_high), with and without the status line running in the quiet', async () => {
  for (const refresh of [true, false]) {
    const s = await largeWindow();
    assert.deepEqual(s.look(), SPEAKS, `refresh ${refresh}: at the start`);
    let writes = 0;
    for (let t = 5; t <= 60; t += 5) {   // the Bash runs on: the main transcript is quiet
      s.clock.now += 5000;
      if (refresh) { const at = readIntake(s.state, SID).at; s.line(); if (readIntake(s.state, SID).at !== at) writes += 1; }
      await s.index.scan({ hotOnly: true });
    }
    assert.deepEqual([writes, s.look()], [0, SPEAKS], `refresh ${refresh}: 60 s quiet, nothing written`);
    s.clock.now += 1000;
    s.toolResult();   // not an assistant message: Claude Code does not run the status line for it (GROUND-TRUTH §5)
    await s.index.scan({ hotOnly: true });
    assert.deepEqual(s.look(), SPEAKS, `refresh ${refresh}: the tool result is in`);
    s.clock.now += 2000;
    s.append((x) => x.prompt('다음은 무엇을 할까?'));
    await s.index.scan({ hotOnly: true });
    assert.deepEqual(s.look(), SPEAKS, `refresh ${refresh}: and a prompt after it`);
    if (refresh) {
      s.clock.now += 2000;
      s.line();
      await s.index.scan({ hotOnly: true });
      assert.deepEqual(s.look(), SPEAKS, 'and after the next refresh tick');
    }
  }
});

test('a session that goes on without a status line falls back to the transcript once an assistant record is more than the slack past its intake; a dead one at once', async () => {
  const s = await largeWindow();
  const at = readIntake(s.state, SID).at;
  // Assistant records keep coming and nothing runs the status line (resumed in an editor's panel, `claude -p`).
  s.clock.now = at + INTAKE_SLACK_MS;
  s.append((x) => x.say('계속합니다.'));
  await s.index.scan({ hotOnly: true });
  assert.deepEqual(s.look(), SPEAKS, 'an assistant record the slack after the intake');
  s.clock.now += 1;
  s.append((x) => x.say('아직 계속합니다.'));
  await s.index.scan({ hotOnly: true });
  assert.deepEqual(s.look(), GUESSED, 'one past it: the transcript decides, and the cost is the last known');
  assert.equal(s.index.lastIntake(SID).at, at, 'what the status line last wrote is kept as such');
  const dead = await largeWindow({ alive: false });
  assert.deepEqual([dead.look().applies, dead.look().context, dead.look().live], [false, ['guess', false], false], 'a dead session: the transcript at once');
});

test('a session resumed where no status line runs: an intake written before its live process started does not speak for it, before any assistant record (a prompt; /compact with or without a prompt after)', async () => {
  const DAY = 86_400_000;
  for (const kind of ['prompt', 'compact', 'compact+prompt']) {
    const root = tmpDir('centaur-claude-');
    const home = tmpDir('centaur-home-');
    const f = fake({ id: SID, cwd: '/work/shop-api', context: 40_000 }).prompt('결제 모듈을 리팩터링해줘').say('보고합니다.');
    writeTree(root, [f]);
    const file = path.join(root, 'projects', encodeCwd(f.cwd), `${SID}.jsonl`);
    const said = Date.parse(f.records.at(-1).timestamp);
    const state = new State(home);
    // Three days ago the status line ran 300 ms after the session's last assistant record: a 1M window at 85 %, $7.50.
    writeIntake(state, SID, intakeOf(statusLineInput(f, { usedPct: 85, window: 1_000_000, usd: 7.5 })).record, { now: said + 300 });
    // Today it is resumed in an editor's panel (or under `claude -p --resume`): a new process, and no status line.
    let now = said + 3 * DAY;
    f.clock = now;
    f.live('busy', { startedAt: now - 1000 });
    if (kind !== 'prompt') f.compact();
    if (kind !== 'compact') f.prompt('이어서 해줘');
    writeTree(root, [f]);
    fs.utimesSync(file, now / 1000, now / 1000);
    now += 2000;
    const index = new Index({ roots: [root], state, desk: new Desk({ state }), isAlive: () => true, procStartOf: () => null, now: () => now });
    await index.scan();
    const row = index.overview().sessions.find((r) => r.id === SID);
    const g = glanceOf(row);
    assert.deepEqual({ applies: index.intake(SID) !== null, window: g.context.window, exact: g.context.exact, cost: g.cost },
      { applies: false, window: 200_000, exact: false, cost: { usd: 7.5, live: false } }, `${kind}: the transcript decides, and the cost is the last known`);
    assert.equal(index.lastIntake(SID).at, said + 300, `${kind}: what the status line last wrote is kept as such`);
  }
});

test('intakeApplies: an intake written before the live process started does not speak for it; with no start known, or one later than now, that is not held against it', () => {
  const told = intakeOf(sample()).record;
  const at = (ms) => ({ ...told, at: ms });
  const now = T0 + 60_000;
  assert.deepEqual([
    intakeApplies(at(T0), { alive: true, liveSince: T0, now }),
    intakeApplies(at(T0 - 1), { alive: true, liveSince: T0, now }),
    intakeApplies(at(T0), { alive: true, liveSince: T0 + 1, now }),
    intakeApplies(at(T0), { alive: true, liveSince: null, now }),
    intakeApplies(at(T0), { alive: true, liveSince: 0, now }),
    intakeApplies(at(T0), { alive: true, liveSince: now + 1, now }),
    intakeApplies(at(T0 - 1), { alive: true, liveSince: T0, changedAt: null, now }),
    intakeApplies(at(T0 + 1), { alive: true, liveSince: T0, changedAt: T0 + 2, now }),
  ], [true, false, false, true, true, true, false, true]);
});

test('the intake is for display only: no hook, gate, desk or server module reads it', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));
  const readers = [];
  for (const dir of ['src/hooks', 'src/server', 'src/core']) {
    for (const f of walk(path.join(ROOT, dir))) {
      if (f.endsWith(`${path.sep}intake.js`)) continue;
      if (/intake\.js['"]/.test(fs.readFileSync(f, 'utf8'))) readers.push(path.relative(ROOT, f));
    }
  }
  for (const f of ['src/store/desk.js', 'src/store/state.js']) if (/intake/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))) readers.push(f);
  assert.deepEqual(readers, []);
});
