// B0, the shared words of wave B (D46): what the surfaces say of the facts waves A computed — what happened since the human
// last looked (sinceOf), the account's band (accountBand), a session's key metadata (metaOf), the distance to the next
// compaction (contextInfo's compaction), a hooks' error log that grew — and the glyph of each wake kind and the word of a
// job's basis. Pieces or short texts, never HTML; in Korean and in English; short enough for an 80-column row.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sinceWords, accountWords, metaWords, compactionWords, hookErrorsWords, WAKE_GLYPH, wakeGlyph, wakeLabel, isWakePrompt, jobBasisWord, rateStyle,
  signalWords, changesWords,
} from '../../web/js/words.js';
import { t, setLang } from '../../web/js/i18n.js';
import { paint, cells } from '../../src/cli/term.js';
import { fake, load } from '../helpers.js';
import { sinceOf, sinceBaseline, fleetSince } from '../../src/core/flow.js';
import { accountBand } from '../../src/core/fleet.js';
import { contextInfo } from '../../src/core/metrics.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
// Local wall-clock times, so the clock words (hhmm, clockAt) read the same in every time zone.
const NOW = new Date(2026, 11, 5, 9, 0).getTime();
const AT_1420 = new Date(2026, 11, 5, 14, 20).getTime();
const DEC8 = new Date(2026, 11, 8, 9, 0).getTime();

const AUTO0 = { ci_review: 0, monitor: 0, restart: 0, task_done: 0, peer: 0, other: 0 };
/** sinceOf's shape with nothing in it (flow.js newCounts), the checks as they stood and stand. */
const quiet = (checks = { before: 'verified', now: 'verified' }) => ({
  from: NOW - HOUR, turns: { human: 0, auto: { ...AUTO0 } }, compactions: 0, runsEnded: { completed: 0, failed: 0, killed: 0, lost: 0 },
  checks, filesChanged: 0, outbound: { push: 0, pr: 0 }, rateLimited: 0,
});
/** A stretch away with something of every kind. */
const busy = () => ({
  ...quiet({ before: 'verified', now: 'failing' }),
  turns: { human: 0, auto: { ...AUTO0, ci_review: 1, task_done: 3, peer: 1 } }, compactions: 1,
  runsEnded: { completed: 1, failed: 1, killed: 0, lost: 1 }, filesChanged: 4, outbound: { push: 2, pr: 1 }, rateLimited: 1,
});

/** Runs `fn` in each language and gives back what it painted, by language. */
function inBoth(fn) {
  const out = {};
  for (const lang of ['ko', 'en']) { setLang(lang); out[lang] = fn(lang); }
  setLang('ko');
  return out;
}
const text = (pieces) => (pieces === null ? null : paint(pieces));
/** Every piece is a [style, text] pair of strings: what term.js paint() draws and a page maps to a class. */
function assertPieces(pieces, what) {
  assert.ok(Array.isArray(pieces) && pieces.length > 0, `${what}: pieces`);
  for (const p of pieces) {
    assert.ok(Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && typeof p[1] === 'string', `${what}: ${JSON.stringify(p)} is a [style, text] pair`);
    assert.doesNotMatch(p[1], /[\r\n]/, `${what}: one line`);
  }
}
const styleOf = (pieces, words) => pieces.find((p) => p[1] === words)?.[0];

// ── since ─────────────────────────────────────────────────────────────────────────────────────────

test('sinceWords: counts only, alarms first, in both languages — checks then and now, a rate-limit stop, workflows ended by how, pushes, PRs, files, automatic turns by what woke them, compactions', () => {
  const said = inBoth(() => text(sinceWords(busy())));
  assert.equal(said.ko, '검증됨 → 실패 중 · 사용 한도 멈춤 1 · 끝난 워크플로 3 (실패 1, 잃음 1) · 푸시 명령 2 · PR 1 · 바뀐 파일 4 · 자동 턴 5 (✓1 ⚙3 ✉1) · 압축 1');
  assert.equal(said.en, 'Verified → Failing · usage-limit stops 1 · workflows ended 3 (failed 1, lost 1) · push commands 2 · PRs 1 · files changed 4 · auto turns 5 (✓1 ⚙3 ✉1) · compactions 1');
  const pieces = sinceWords(busy());
  assertPieces(pieces, 'since');
  // The state the checks reached in the evidence's colour; what they were, dim. A failure and a loss stand out.
  assert.equal(styleOf(pieces, '실패 중'), 'red');
  assert.equal(styleOf(pieces, '검증됨'), 'dim');
  assert.equal(styleOf(pieces, '실패 1'), 'red');
  assert.equal(styleOf(pieces, '잃음 1'), 'yellow');
  assert.equal(styleOf(pieces, '사용 한도 멈춤 1'), 'yellow');
  // Groups are parted by the one separator piece, so a surface can lay them out (drop from the right) without re-wording.
  assert.equal(pieces.filter((p) => p[0] === 'dim' && p[1] === ' · ').length, 7);
});

test('sinceWords: an empty since says nothing (null), not "nothing happened" — and the human\'s turns are never said (D65)', () => {
  for (const x of [null, undefined, {}, 'x', 3, quiet(), quiet({ before: null, now: 'failing' }), { ...quiet(), turns: { human: 4, auto: AUTO0 } }]) {
    assert.equal(sinceWords(x), null, JSON.stringify(x));
  }
  const withHuman = { ...busy(), turns: { human: 2, auto: { ...AUTO0, task_done: 1 } } };
  const said = inBoth(() => text(sinceWords(withHuman)));
  assert.doesNotMatch(said.ko, /사람/);
  assert.doesNotMatch(said.en, /human/i);
  assert.match(said.ko, /자동 턴 1 \(⚙1\)/);
});

test('sinceWords: partial shapes — a missing group is a zero, checks only when both are known and differ, completed runs without a breakdown', () => {
  const said = inBoth(() => [
    text(sinceWords({ compactions: 2 })),
    text(sinceWords({ filesChanged: 1, checks: { before: 'na', now: 'stale' } })),
    text(sinceWords({ runsEnded: { completed: 2 } })),
    text(sinceWords({ runsEnded: { killed: 1 }, outbound: { pr: 3 } })),
    text(sinceWords({ turns: { auto: { other: 1, someday: 2 } } })),
    text(sinceWords({ checks: { before: 'failing', now: 'verified' } })),
    text(sinceWords({ filesChanged: -1, compactions: Number.NaN, rateLimited: '1', outbound: { push: Infinity } })),
  ]);
  assert.deepEqual(said.ko, [
    '압축 2',
    '변경 없음 → 수정 후 미검증 · 바뀐 파일 1',
    '끝난 워크플로 2',
    '끝난 워크플로 1 (중단 1) · PR 3',
    // A kind the words do not know is counted as the generic one (other).
    '자동 턴 3 (⟲3)',
    '실패 중 → 검증됨',
    null,
  ]);
  assert.deepEqual(said.en.slice(0, 4), ['compactions 2', 'No changes → Unchecked edits · files changed 1', 'workflows ended 2', 'workflows ended 1 (stopped 1) · PRs 3']);
  assert.equal(styleOf(sinceWords({ checks: { before: 'failing', now: 'verified' } }), '검증됨'), 'green');
});

test('sinceWords: the fleet\'s since (fleetSince) says in how many sessions, first; it has no checks', () => {
  const fleet = fleetSince([{ since: busy() }, { since: { ...quiet(), filesChanged: 2 } }, { since: quiet() }]);
  const said = inBoth(() => text(sinceWords(fleet)));
  assert.equal(said.ko, '세션 2개에서 · 사용 한도 멈춤 1 · 끝난 워크플로 3 (실패 1, 잃음 1) · 푸시 명령 2 · PR 1 · 바뀐 파일 6 · 자동 턴 5 (✓1 ⚙3 ✉1) · 압축 1');
  assert.equal(said.en, 'in 2 session(s) · usage-limit stops 1 · workflows ended 3 (failed 1, lost 1) · push commands 2 · PRs 1 · files changed 6 · auto turns 5 (✓1 ⚙3 ✉1) · compactions 1');
  assert.equal(sinceWords(fleetSince([{ since: quiet() }])), null, 'a fleet where nothing happened says nothing');
});

test('sinceWords: over what sinceOf computes for a real session — the field contract\'s shape, word for word', () => {
  const f = fake().prompt('결제 고쳐줘').tool('Edit', { file_path: '/work/shop-api/pay.js', old_string: 'a', new_string: 'b' }).tool('Bash', { command: 'npm test' }, { text: '12 passing' }).end('고쳤습니다.');
  const seenAt = f.clock + MIN;
  f.tick(HOUR).wake('task', { taskId: 'b1' }).tool('Edit', { file_path: '/work/shop-api/pay.js', old_string: 'a', new_string: 'b' }).end('다시 고쳤습니다.');
  f.compact({ preTokens: 368_000 });
  const s = load(f);
  s.events.filter((e) => e.k === 'W').forEach((e) => { e.wake = 'task_done'; });
  const since = sinceOf(s, sinceBaseline(seenAt, s));
  const said = inBoth(() => text(sinceWords(since)));
  assert.equal(said.ko, '검증됨 → 수정 후 미검증 · 바뀐 파일 1 · 자동 턴 1 (⚙1) · 압축 1');
  assert.equal(said.en, 'Verified → Unchecked edits · files changed 1 · auto turns 1 (⚙1) · compactions 1');
});

test('since.h: the one head every surface puts before the since words, in both languages — it starts a line, so English starts it with a capital', () => {
  const said = inBoth(() => t('since.h'));
  assert.deepEqual(said, { ko: '마지막으로 본 뒤', en: 'Since you last looked' });
});

// ── the account's band ────────────────────────────────────────────────────────────────────────────

/** accountBand's shape: a seven-day stop session aaaa met, and the status line's report of both windows. */
const band = (extra = {}) => ({
  stopped: { type: 'seven_day', resetsAt: DEC8, sessionId: 'aaaa', observedAt: NOW - HOUR },
  intake: { fiveHourPct: 41.4, fiveHourResetsAt: AT_1420, sevenDayPct: 100, sevenDayResetsAt: DEC8, at: NOW - MIN },
  ...extra,
});

test('accountWords: the stop as the signal says it for the session that met it, (추정)/(est.) for any other; then the limits with when they reset', () => {
  const mine = inBoth(() => text(accountWords(band(), NOW, { sessionId: 'aaaa' })));
  assert.equal(mine.ko, '사용 한도로 멈춤 · 12/8 09:00에 풀림 · 7일 한도 · 5시간 41% 14:20 초기화 · 7일 100% 12/8 09:00 초기화');
  assert.equal(mine.en, 'Stopped by a usage limit · lifts at 12/8 09:00 · 7-day limit · 5h 41% resets 14:20 · 7d 100% resets 12/8 09:00');
  // One word everywhere: the session that met the stop says it in the signal's own words.
  const sig = inBoth(() => signalWords({ code: 'rate_limited', until: DEC8 }, NOW));
  assert.ok(mine.ko.startsWith(sig.ko) && mine.en.startsWith(sig.en));
  const other = inBoth(() => text(accountWords(band(), NOW, { sessionId: 'bbbb' })));
  assert.equal(other.ko, '사용 한도로 멈춤 · 12/8 09:00에 풀림 (추정) · 7일 한도 · 5시간 41% 14:20 초기화 · 7일 100% 12/8 09:00 초기화');
  assert.equal(other.en, 'Stopped by a usage limit · lifts at 12/8 09:00 (est.) · 7-day limit · 5h 41% resets 14:20 · 7d 100% resets 12/8 09:00');
  // The account's own band (no session named: the fleet's head) speaks as the session that met it did.
  assert.equal(inBoth(() => text(accountWords(band(), NOW))).ko, mine.ko);
  const pieces = accountWords(band(), NOW, { sessionId: 'aaaa' });
  assertPieces(pieces, 'account');
  assert.equal(pieces[0][0], 'red', 'the stop in the colour its signal takes (level 2)');
  assert.equal(accountWords(band(), NOW, { sessionId: 'bbbb' })[0][0], 'yellow', 'a reading of it, not an observation');
  assert.equal(styleOf(pieces, '5시간 41%'), 'dim');
  assert.equal(styleOf(pieces, '7일 100%'), 'red');
});

test('accountWords: limits unknown when no status line reported them ("모름"/"unknown"); a window or a stop whose time has passed is not said', () => {
  const unknown = inBoth(() => [null, undefined, {}, { stopped: null, intake: null }, { intake: { fiveHourPct: null, sevenDayPct: null } }].map((a) => text(accountWords(a, NOW))));
  assert.deepEqual(unknown.ko, Array(5).fill('한도 사용률 모름'));
  assert.deepEqual(unknown.en, Array(5).fill('limit use unknown'), 'a band said after other words (the status line\'s fleet) goes on in lower case');
  assert.deepEqual(accountWords(null, NOW), [['dim', '한도 사용률 모름']]);
  // The band was computed a while ago: what has lifted since is not said as still ahead (D64).
  const later = inBoth(() => text(accountWords(band(), AT_1420 + MIN, { sessionId: 'aaaa' })));
  assert.equal(later.ko, '사용 한도로 멈춤 · 12/8 09:00에 풀림 · 7일 한도 · 7일 100% 12/8 09:00 초기화');
  const lifted = inBoth(() => text(accountWords(band(), DEC8, { sessionId: 'aaaa' })));
  assert.equal(lifted.ko, '한도 사용률 모름');
  // A window without a reset time (accountRate keeps it while the report is fresh), a stop of a kind the words do not name.
  const partial = inBoth(() => text(accountWords({ stopped: { type: 'spend_limit', resetsAt: AT_1420, sessionId: 'aaaa', observedAt: null }, intake: { fiveHourPct: 77.6, fiveHourResetsAt: null, sevenDayPct: null, sevenDayResetsAt: null, at: NOW } }, NOW, { sessionId: 'aaaa' })));
  assert.equal(partial.ko, '사용 한도로 멈춤 · 14:20에 풀림 · 5시간 78%');
  assert.equal(partial.en, 'Stopped by a usage limit · lifts at 14:20 · 5h 78%');
  // Only a stop, no report of the limits: the stop and that the limits' use is not known.
  const stopOnly = inBoth(() => text(accountWords({ ...band(), intake: null }, NOW, { sessionId: 'bbbb' })));
  assert.equal(stopOnly.ko, '사용 한도로 멈춤 · 12/8 09:00에 풀림 (추정) · 7일 한도 · 한도 사용률 모름');
});

test('accountWords: a band that starts a line (head) starts with a capital in English, its first group only — "limit use unknown" after a stop stays lower case', () => {
  const head = inBoth(() => text(accountWords(null, NOW, { head: true })));
  assert.deepEqual(head, { ko: '한도 사용률 모름', en: 'Limit use unknown' });
  const after = inBoth(() => text(accountWords({ ...band(), intake: null }, NOW, { sessionId: 'bbbb', head: true })));
  assert.equal(after.ko, '사용 한도로 멈춤 · 12/8 09:00에 풀림 (추정) · 7일 한도 · 한도 사용률 모름');
  assert.equal(after.en, 'Stopped by a usage limit · lifts at 12/8 09:00 (est.) · 7-day limit · limit use unknown');
  // The limits known: head changes nothing.
  assert.deepEqual(inBoth(() => text(accountWords(band(), NOW, { sessionId: 'aaaa', head: true }))), inBoth(() => text(accountWords(band(), NOW, { sessionId: 'aaaa' }))));
});

test('accountWords: over what accountBand computes', () => {
  const sessions = [
    { id: 'aaaa', rateLimit: { type: 'five_hour', status: 'rejected', resetsAt: AT_1420, t: NOW - MIN }, intake: null },
    { id: 'bbbb', rateLimit: null, intake: { at: NOW - MIN, rate: { fiveHourPct: 80, fiveHourResetsAt: AT_1420, sevenDayPct: 12, sevenDayResetsAt: DEC8 } } },
  ];
  const said = inBoth(() => text(accountWords(accountBand(sessions, NOW), NOW, { sessionId: 'bbbb' })));
  assert.equal(said.ko, '사용 한도로 멈춤 · 14:20에 풀림 (추정) · 5시간 한도 · 5시간 80% 14:20 초기화 · 7일 12% 12/8 09:00 초기화');
  assert.equal(said.en, 'Stopped by a usage limit · lifts at 14:20 (est.) · 5-hour limit · 5h 80% resets 14:20 · 7d 12% resets 12/8 09:00');
});

test('rateStyle: a limit in use is dim, yellow from 75 %, red from 90 % (the status line\'s colours)', () => {
  assert.deepEqual([0, 74.9, 75, 89.9, 90, 100, null, Number.NaN].map(rateStyle), ['dim', 'dim', 'yellow', 'yellow', 'red', 'red', 'dim', 'dim']);
});

// ── a session's key metadata ──────────────────────────────────────────────────────────────────────

test('metaWords: the pull request, the worktree with its branch, the effort, the Claude Code version — in that order', () => {
  const meta = { effort: 'xhigh', pr: { number: 42, url: 'https://github.com/o/r/pull/42', state: 'pending' }, worktree: { name: 'settlement', branch: 'feat/settle' }, version: '2.1.337', prs: [{ number: 7, url: 'https://github.com/o/r/pull/7', repo: 'o/r', t: NOW }] };
  const said = inBoth(() => text(metaWords(meta)));
  assert.equal(said.ko, 'PR #42 리뷰 대기 · ⑂settlement feat/settle · effort xhigh · Claude Code 2.1.337');
  assert.equal(said.en, 'PR #42 review pending · ⑂settlement feat/settle · effort xhigh · Claude Code 2.1.337');
  assertPieces(metaWords(meta), 'meta');
});

test('metaWords: meta may be null and prs absent; the PR is the status line\'s, else the newest the transcript linked', () => {
  for (const x of [null, undefined, {}, { effort: null, pr: null, worktree: null, version: null }, { prs: [] }, { pr: { number: 0 } }, { worktree: {} }]) assert.equal(metaWords(x), null, JSON.stringify(x));
  const said = inBoth(() => [
    text(metaWords({ effort: null, pr: null, worktree: null, version: null, prs: [{ number: 3, t: NOW - HOUR }, { number: 9, t: NOW }, { number: 5, t: NOW - MIN }] })),
    text(metaWords({ prs: [{ number: 3 }, { number: 4 }] })),
    text(metaWords({ version: '2.1.337' })),
    text(metaWords({ worktree: { name: 'same', branch: 'same' } })),
    // Claude Code names a worktree's branch after it (worktree-<name>): the branch is said only when it says more.
    text(metaWords({ worktree: { name: 'release-cleanup', branch: 'worktree-release-cleanup' } })),
    text(metaWords({ worktree: { name: null, branch: 'feat/x' } })),
    text(metaWords({ effort: 'medium', pr: { number: 12, url: null, state: null } })),
  ]);
  assert.deepEqual(said.ko, ['PR #9', 'PR #4', 'Claude Code 2.1.337', '⑂same', '⑂release-cleanup', '⑂feat/x', 'PR #12 · effort medium']);
  assert.deepEqual(said.en, said.ko);
});

// ── the next compaction ───────────────────────────────────────────────────────────────────────────

test('compactionWords: the distance to the next compaction, (추정)/(est.) inside its words, and how often it compacts', () => {
  const c = { ceiling: 368_000, basis: 'history', distance: 123_456, count: 4, lastAt: NOW - HOUR, cadenceMs: 40 * MIN };
  const said = inBoth(() => text(compactionWords(c)));
  assert.equal(said.ko, '다음 압축까지 123k (추정) · 40분마다 압축');
  assert.equal(said.en, 'next compaction in 123k (est.) · compacts every 40m');
  assertPieces(compactionWords(c), 'compaction');
  // At the ceiling or past it: near. Without a cadence: the distance alone.
  const near = inBoth(() => [text(compactionWords({ ...c, distance: 0 })), text(compactionWords({ ...c, distance: 999, cadenceMs: null }))]);
  assert.deepEqual(near.ko, ['곧 압축 (추정) · 40분마다 압축', '곧 압축 (추정)']);
  assert.deepEqual(near.en, ['compaction near (est.) · compacts every 40m', 'compaction near (est.)']);
  assert.equal(compactionWords({ ...c, distance: 0 })[0][0], 'yellow');
  assert.equal(text(compactionWords({ ...c, cadenceMs: null })), '다음 압축까지 123k (추정)');
});

test('compactionWords: nothing when the ceiling or the distance is not known', () => {
  for (const x of [null, undefined, {}, { ceiling: null, distance: null, count: 1 }, { ceiling: 368_000, distance: null, cadenceMs: MIN }, { ceiling: null, distance: 5 }]) {
    assert.equal(compactionWords(x), null, JSON.stringify(x));
  }
});

test('compactionWords: over what contextInfo computes from a session\'s compactions', () => {
  const s = load(fake().prompt('go').end('ok'));
  s.usage.context = 250_000;
  s.compactions = [
    { t: NOW - 3 * HOUR, preTokens: 360_000, postTokens: 30_000, trigger: 'auto' },
    { t: NOW - 2 * HOUR, preTokens: 370_000, postTokens: 30_000, trigger: 'auto' },
    { t: NOW - HOUR, preTokens: 368_000, postTokens: 30_000, trigger: 'auto' },
  ];
  s.autocompactAt = null;
  const { compaction } = contextInfo(s);
  assert.equal(compaction.distance, 118_000);
  const said = inBoth(() => text(compactionWords(compaction)));
  assert.equal(said.ko, '다음 압축까지 118k (추정) · 1시간마다 압축');
  assert.equal(said.en, 'next compaction in 118k (est.) · compacts every 1h');
});

// ── the hooks' error log ──────────────────────────────────────────────────────────────────────────

test('hookErrorsWords: one short line that the hooks\' error log grew since the tower started, pointing at centaur doctor; nothing otherwise', () => {
  const said = inBoth(() => text(hookErrorsWords(true)));
  assert.equal(said.ko, '⚠ 관제탑이 시작한 뒤 훅 오류 기록이 늘었습니다 · centaur doctor');
  assert.equal(said.en, '⚠ The hooks\' error log grew since the tower started · centaur doctor');
  const pieces = hookErrorsWords(true);
  assertPieces(pieces, 'hook errors');
  assert.equal(pieces[0][0], 'yellow');
  assert.deepEqual(pieces.at(-1), ['bold', 'centaur doctor'], 'the command as a piece of its own, never translated');
  for (const x of [false, undefined, null, 0, 'true']) assert.equal(hookErrorsWords(x), null, String(x));
});

// ── wake glyphs ───────────────────────────────────────────────────────────────────────────────────

test('WAKE_GLYPH: one glyph per wake kind, ci_review, monitor and restart their own, each one terminal cell wide and none an emoji', () => {
  assert.deepEqual(Object.keys(WAKE_GLYPH), ['ci_review', 'monitor', 'restart', 'task_done', 'peer', 'schedule', 'other']);
  const glyphs = Object.values(WAKE_GLYPH);
  assert.equal(new Set(glyphs).size, glyphs.length, 'every kind its own glyph');
  for (const [kind, g] of Object.entries(WAKE_GLYPH)) {
    assert.equal([...g].length, 1, `${kind}: one character`);
    assert.equal(cells(g), 1, `${kind}: one cell (${g})`);
    assert.doesNotMatch(g, /\p{Emoji_Presentation}/u, `${kind}: drawn as text, not as a coloured emoji (${g})`);
  }
  // The page's flow list keeps the glyphs it had for these (web/js/flow.js kindIcon).
  assert.deepEqual([WAKE_GLYPH.task_done, WAKE_GLYPH.peer, WAKE_GLYPH.other], ['⚙', '✉', '⟲']);
  // A PR or CI notice is a check mark (U+2713, text, not the ✔ emoji): ⎇ already names a branch (the sessions window).
  assert.equal(WAKE_GLYPH.ci_review, '\u2713');
  assert.notEqual(WAKE_GLYPH.ci_review, '⎇');
  assert.equal(Object.isFrozen(WAKE_GLYPH), true);
  assert.equal(wakeGlyph('monitor'), WAKE_GLYPH.monitor);
  for (const x of ['something-new', undefined, null, 'toString', '__proto__']) assert.equal(wakeGlyph(x), WAKE_GLYPH.other, String(x));
});

test('wakeLabel: the words of what woke a turn nobody typed, one place for every surface — a background task by how it ended, from its status, else from the tower\'s stand-in prompt (D46)', () => {
  const turns = [
    { wake: 'task_done', status: 'completed' }, { wake: 'task_done', status: 'failed' }, { wake: 'task_done', status: 'killed' },
    // A turn that carries no status: the stand-in prompt the tower wrote for it says how the task ended (src/core/story.js).
    { wake: 'task_done', prompt: 'background task failed' }, { wake: 'task_done', prompt: 'background task update' }, { wake: 'task_done', prompt: 'background task finished' },
    { wake: 'task_done' },
    // The status speaks before the prompt; a prompt that is not a stand-in says nothing of the task.
    { wake: 'task_done', status: 'completed', prompt: 'background task failed' }, { wake: 'task_done', prompt: 'failed' },
    { wake: 'peer', status: 'failed' }, { wake: 'peer', status: 'handback' }, { wake: 'peer', prompt: 'a subagent handed back its report' }, { wake: 'peer', prompt: 'message from another agent' }, { wake: 'monitor' }, { wake: 'ci_review' }, { wake: 'restart' }, { wake: 'schedule' }, { wake: 'other' },
    // A kind these words do not know is other's; a turn somebody typed has none.
    { wake: 'something-new' }, { wake: 'toString' }, { wake: null, prompt: 'background task failed' }, { wake: '' }, {},
  ];
  const said = inBoth(() => turns.map(wakeLabel));
  assert.deepEqual(said.ko, [
    '백그라운드 작업이 끝나 이어진 턴', '백그라운드 작업이 실패해 이어진 턴', '백그라운드 작업의 알림으로 이어진 턴',
    '백그라운드 작업이 실패해 이어진 턴', '백그라운드 작업의 알림으로 이어진 턴', '백그라운드 작업이 끝나 이어진 턴',
    '백그라운드 작업이 끝나 이어진 턴',
    '백그라운드 작업이 끝나 이어진 턴', '백그라운드 작업이 끝나 이어진 턴',
    '다른 에이전트나 세션이 보낸 메시지로 시작된 턴', '서브에이전트의 결과를 받아 이어진 턴', '서브에이전트의 결과를 받아 이어진 턴', '다른 에이전트나 세션이 보낸 메시지로 시작된 턴',
    '모니터가 본 사건으로 시작된 턴', 'PR·CI 알림으로 시작된 턴', '컨테이너가 다시 시작되어 이어진 턴', '예약된 확인으로 시작된 턴', '자동으로 시작된 턴',
    '자동으로 시작된 턴', '자동으로 시작된 턴', null, null, null,
  ]);
  assert.deepEqual(said.en.slice(0, 3), ['Started when a background task finished', 'Started when a background task failed', 'Started by an update from a background task']);
  assert.deepEqual(said.en.slice(9, 13), ['Started by a message from another agent or session', 'Started when a subagent handed back its result', 'Started when a subagent handed back its result', 'Started by a message from another agent or session']);
  // The stand-ins are the tower's, never shown beside the interface's own words; a person's text is not one.
  for (const p of ['background task finished', 'background task failed', 'background task update', 'message from another agent', 'a subagent handed back its report', 'scheduled check-in', 'notification', 'PR or CI event', 'monitor event', 'container restarted']) {
    assert.equal(isWakePrompt(p), true, p);
  }
  for (const p of ['빌드 돌려 둬', 'toString', '__proto__', '', null, undefined, 42]) assert.equal(isWakePrompt(p), false, String(p));
});

// ── a job's basis (TaskStop) ──────────────────────────────────────────────────────────────────────

test('jobBasisWord: a notice basis is the transcript — true for a task notice and for the session\'s own TaskStop, never "완료 알림"', () => {
  const said = inBoth(() => ['notice', 'transcript', 'record', 'restart', 'journal', 'inferred', 'odd', '', null].map(jobBasisWord));
  assert.deepEqual(said.ko, ['대화 기록', '대화 기록', '실행 기록', '재시작 알림', '일지 (추정)', '(추정)', 'odd (추정)', '', '']);
  assert.deepEqual(said.en, ['transcript', 'transcript', 'run record', 'restart notice', 'journal (inferred)', '(inferred)', 'odd (inferred)', '', '']);
  const tip = inBoth(() => t('basis.transcript.tip'));
  assert.match(tip.ko, /TaskStop/);
  assert.match(tip.en, /TaskStop/);
  assert.match(tip.ko, /알림/);
  assert.match(tip.en, /notice/);
});

// ── width ─────────────────────────────────────────────────────────────────────────────────────────

test('the shared words fit an 80-column row: each group of since, the account band and the metadata with large numbers, and the whole of the rest', () => {
  const big = {
    turns: { human: 0, auto: { ci_review: 999, monitor: 999, restart: 99, task_done: 999, peer: 99, other: 99 } }, compactions: 99,
    runsEnded: { completed: 999, failed: 999, killed: 99, lost: 99 }, checks: { before: 'unclear', now: 'stale' }, filesChanged: 9999, outbound: { push: 999, pr: 99 }, rateLimited: 99, sessions: 999,
  };
  /** The groups a surface lays out: the pieces between two separator pieces. */
  const groups = (pieces) => {
    const out = [[]];
    for (const p of pieces) { if (p[0] === 'dim' && p[1] === ' · ') out.push([]); else out.at(-1).push(p); }
    return out.map((g) => g.map((p) => p[1]).join(''));
  };
  const long = { stopped: { type: 'seven_day', resetsAt: DEC8, sessionId: 'x', observedAt: NOW }, intake: { fiveHourPct: 100, fiveHourResetsAt: DEC8, sevenDayPct: 100, sevenDayResetsAt: DEC8, at: NOW } };
  const meta = { effort: 'xhigh', pr: { number: 99999, state: 'changes_requested' }, worktree: { name: 'release-cleanup', branch: 'chore/tidy-the-release-notes' }, version: '2.1.337' };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const g of [...groups(sinceWords(big)), ...groups(accountWords(long, NOW, { sessionId: 'y' })), ...groups(metaWords(meta))]) assert.ok(cells(g) <= 60, `${lang}: "${g}" is ${cells(g)} cells`);
    const whole = [
      metaWords({ effort: 'xhigh', pr: { number: 42, state: 'pending' }, worktree: { name: 'settlement', branch: 'worktree-settlement' }, version: '2.1.337' }),
      compactionWords({ ceiling: 1_000_000, distance: 999_499, cadenceMs: 23 * HOUR }),
      hookErrorsWords(true),
    ];
    for (const pieces of whole) assert.ok(cells(paint(pieces)) <= 80, `${lang}: "${paint(pieces)}" is ${cells(paint(pieces))} cells`);
  }
  setLang('ko');
});

test('sinceWords: the files changed are a floor where a shell command changed files too; with no file named, nothing is said of files', () => {
  const said = inBoth(() => [
    text(sinceWords({ filesChanged: 3, filesAtLeast: true })),
    text(sinceWords(fleetSince([{ since: { ...quiet(), filesChanged: 2, filesAtLeast: true } }, { since: { ...quiet(), filesChanged: 1 } }]))),
    text(sinceWords({ filesChanged: 0, filesAtLeast: true })),
  ]);
  assert.deepEqual(said.ko, ['바뀐 파일 3개 이상', '세션 2개에서 · 바뀐 파일 3개 이상', null]);
  assert.deepEqual(said.en, ['files changed at least 3', 'in 2 session(s) · files changed at least 3', null]);
});

test('changesWords: the deck\'s changes: how many files, a floor, or in a few words that only shell commands changed some — then with no lines, and the title says the whole sentence', () => {
  const edited = [{ path: '/tmp/a.md', edits: 0, writes: 1 }];
  const read = [{ path: 'a.js', reads: 2, edits: 0, writes: 0 }];
  const counts = (files, filesAtLeast) => ({ files, filesAtLeast, added: 12, removed: 3 });
  const said = inBoth(() => [changesWords(counts(2, false), []), changesWords(counts(2, true), []), changesWords(counts(0, true), read), changesWords(counts(0, true), edited), changesWords({ files: 0, filesAtLeast: false, added: 0, removed: 0 }, edited), changesWords(undefined, undefined)]);
  const lines = { added: 12, removed: 3 };
  const none = { added: 0, removed: 0 };
  const tip = { ko: '셸 명령이 바꾼 파일은 세지 않습니다', en: 'Files changed by shell commands are not counted' };
  const whole = {
    ko: ['파일을 바꾸는 셸 명령만(바뀐 파일은 모름)', '프로젝트 파일은 셸 명령으로만 바꿈(어느 파일인지 모름)'],
    en: ['only shell commands that change files (which files is not known)', 'project files changed only by shell commands (which files is not known)'],
  };
  const tips = (lang) => [null, tip[lang], ...whole[lang].map((s) => `${s} · ${tip[lang]}`), null, null];
  const rows = (lang, ...texts) => texts.map((x, i) => ({ text: x, tip: tips(lang)[i], lines: [lines, lines, null, null, none, none][i] }));
  assert.deepEqual(said.ko, rows('ko', '파일 2개', '파일 2개 이상', '셸 명령만(파일 모름)', '프로젝트는 셸 명령만(파일 모름)', '파일 0개', '파일 0개'));
  assert.deepEqual(said.en, rows('en', '2 file(s)', 'at least 2 file(s)', 'shell only (files unknown)', 'project: shell only (files unknown)', '0 file(s)', '0 file(s)'));
});

test('changesWords: a tower that sends no line counts (0.6.0) has them summed over the files it sends; the numbers a tower sends win, a 0 among them', () => {
  const files = [{ path: 'a.js', edits: 2, writes: 0, added: 12, removed: 3 }, { path: 'b.js', edits: 1, writes: 0, added: 5, removed: 0 }, { path: 'c.js', reads: 1 }];
  const linesOf = (counts, list) => changesWords(counts, list).lines;
  assert.deepEqual(linesOf({ files: 2 }, files), { added: 17, removed: 3 });
  assert.deepEqual(linesOf({ files: 2, filesAtLeast: true }, files), { added: 17, removed: 3 });
  assert.deepEqual(linesOf({ files: 2, added: 40, removed: 0 }, files), { added: 40, removed: 0 });
  assert.deepEqual(linesOf({ files: 0, added: 0, removed: 0 }, files), { added: 0, removed: 0 });
  assert.deepEqual([linesOf({ files: 2 }, null), linesOf({ files: 2 }, [null, {}])], [{ added: 0, removed: 0 }, { added: 0, removed: 0 }], 'nothing to sum');
});
