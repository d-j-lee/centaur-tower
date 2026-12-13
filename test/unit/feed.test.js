import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { contextInfo } from '../../src/core/metrics.js';
import { newMemory, observe, liveOf } from '../../src/core/feed.js';

const P = '/work/shop-api/';
const SEC = 1000;

/** What the index hands the feed for one session, built from the same core functions. */
function view(f, { after = SEC, registry = null, ctx = {} } = {}) {
  const s = load(f);
  const now = s.lastTs + after;
  const status = inferStatus(s, { now, registry, ...ctx });
  const evidence = evidenceFor(s);
  return {
    id: s.id, title: '결제 버그', project: 'shop-api', branch: 'main', northStar: null,
    status, attention: attentionFor(s, status, { now, evidence }), story: buildStory(s), evidence,
    activity: { tool: null, task: null }, context: contextInfo(s),
  };
}
const kinds = (beats) => beats.map((b) => b.kind);
const read = (f, name) => f.tool('Read', { file_path: `${P}${name}` }, { text: 'x' });

test('a finished turn seen for the first time reads as prompt, intentions, checks and the report', () => {
  const f = fake().prompt('결제 버그 고쳐줘')
    .say('결제 흐름을 먼저 파악하겠습니다.');
  read(f, 'src/pay.js').tool('Grep', { pattern: 'charge' }, { text: 'x' })
    .say('이제 수정합니다.')
    .tool('Edit', { file_path: `${P}src/pay.js`, old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test' }, { text: '12 passing' })
    .end('수정했고 테스트가 통과합니다.');
  const beats = observe(newMemory(), view(f));
  assert.deepEqual(kinds(beats), ['hello', 'turn', 'phase', 'done', 'phase', 'check', 'done', 'end']);
  const [, turn, first, done] = beats;
  assert.deepEqual([turn.prompt, turn.human], ['결제 버그 고쳐줘', true]);
  assert.equal(first.title, '결제 흐름을 먼저 파악하겠습니다.');
  assert.deepEqual(done.steps.map((s) => [s.cls, s.count]), [['explore', 2]]);
  const check = beats[5];
  assert.deepEqual([check.category, check.outcome, check.cmd], ['test', 'pass', 'npm test']);
  const end = beats.at(-1);
  assert.deepEqual([end.report, end.yourTurn, end.evidence.state], ['수정했고 테스트가 통과합니다.', true, 'verified']);
});

test('the feed says each thing once, as it happens', () => {
  const mem = newMemory();
  const f = fake().prompt('go').say('코드를 살펴보겠습니다.');
  read(f, 'a.js');
  assert.deepEqual(kinds(observe(mem, view(f))), ['hello', 'turn', 'phase']);
  assert.deepEqual(observe(mem, view(f)), []);
  read(f, 'b.js');
  assert.deepEqual(observe(mem, view(f)), [], 'another tool of the same intention is not news');
  f.say('수정합니다.').tool('Edit', { file_path: `${P}a.js`, old_string: 'a', new_string: 'b' });
  assert.deepEqual(kinds(observe(mem, view(f))), ['done', 'phase']);
  f.end('끝났습니다.');
  assert.deepEqual(kinds(observe(mem, view(f))), ['done', 'end']);
  assert.deepEqual(observe(mem, view(f)), []);
  f.prompt('테스트도 돌려줘');
  assert.deepEqual(kinds(observe(mem, view(f))), ['turn']);
});

test('an intention is not announced until work starts under it: an empty phase can still be renamed', () => {
  const mem = newMemory();
  const f = fake().prompt('go').say('먼저 파서를 작성합니다.');
  assert.deepEqual(kinds(observe(mem, view(f))), ['hello', 'turn']);
  f.tool('Write', { file_path: `${P}parser.js`, content: 'x' });
  const beats = observe(mem, view(f));
  assert.deepEqual(kinds(beats), ['phase']);
  assert.equal(beats[0].title, '먼저 파서를 작성합니다.');
});

test('a message typed while the model works is the human speaking, shown at once', () => {
  const mem = newMemory();
  const f = fake().prompt('CSV 내보내기 만들어줘');
  read(f, 'a.js');
  observe(mem, view(f));
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: 'CSV만 지원하면 돼', origin: { kind: 'human' } } });
  const beats = observe(mem, view(f));
  // The work before it said nothing about itself: it is summed up, then the human's words follow.
  assert.deepEqual(beats.map((b) => [b.kind, b.src ?? null, b.title]), [['done', null, null], ['phase', 'steer', 'CSV만 지원하면 돼']]);
});

test('a session waiting on the human is announced once per wait', () => {
  const mem = newMemory();
  const f = fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A로 갈까요, B로 갈까요?' }] });
  const beats = observe(mem, view(f));
  const signal = beats.find((b) => b.kind === 'signal');
  assert.deepEqual([signal.code, signal.level], ['question', 3]);
  assert.deepEqual(observe(mem, view(f, { after: 60 * SEC })), []);
});

test('the first look at a long turn keeps its last intentions and says how many it left out', () => {
  const f = fake().prompt('전부 정리해줘');
  for (let i = 1; i <= 9; i += 1) read(f.say(`${i}번째 묶음을 정리합니다.`), `f${i}.js`);
  f.end('정리를 마쳤습니다.');
  const beats = observe(newMemory(), view(f));
  const skipped = beats.find((b) => b.kind === 'skipped');
  assert.equal(skipped.n, 3);
  assert.deepEqual(beats.filter((b) => b.kind === 'phase').map((b) => b.title), [4, 5, 6, 7, 8, 9].map((i) => `${i}번째 묶음을 정리합니다.`));
  assert.equal(beats.at(-1).kind, 'end');
});

test('the first look starts at the latest turn: earlier turns are history, not news', () => {
  const f = fake().prompt('첫 요청').end('첫 보고.').prompt('둘째 요청');
  read(f.say('살펴봅니다.'), 'a.js');
  const beats = observe(newMemory(), view(f));
  assert.deepEqual(beats.filter((b) => b.kind === 'turn').map((b) => b.prompt), ['둘째 요청']);
  assert.ok(!beats.some((b) => b.kind === 'end'));
});

test('at turn depth only turns, calls for the human and reports are told: the report carries the checks', () => {
  const f = fake().prompt('고쳐줘').say('수정합니다.')
    .tool('Edit', { file_path: `${P}a.js`, old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n1 failing' })
    .tool('Bash', { command: 'npm run lint' }, { text: 'ok' })
    .end('테스트 하나가 실패합니다.');
  const beats = observe(newMemory(), view(f), { depth: 'turn' });
  assert.deepEqual(kinds(beats), ['hello', 'turn', 'end']);
  assert.equal(beats.at(-1).evidence.state, 'failing');
});

test('what the live line shows: where the session stands and what it is doing now', () => {
  const f = fake().prompt('go').say('빌드를 확인합니다.').pending('Bash', { command: 'npm run build' });
  const v = view(f, { registry: { alive: true, status: 'busy' } });
  v.activity = { tool: { name: 'Bash', cls: 'run', label: 'npm run build', since: 0 }, task: null };
  const live = liveOf(v);
  assert.deepEqual([live.state, live.phase, live.tool.label], ['working', '빌드를 확인합니다.', 'npm run build']);
});

test('a check that passed is named by its own command; one that hid its result by the line it was typed on, not the first line', () => {
  const f = fake().prompt('go').say('고칩니다.')
    .tool('Edit', { file_path: `${P}a.js`, old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: "python3 - <<'PY'\nprint(1)\nPY\ncd /work/shop-api && npm test 2>&1 | tail -5" }, { text: 'ok' })
    .tool('Bash', { command: 'git status && npx tsc --noEmit' }, { text: '' })
    .end('끝.');
  // A hidden result is told only when every check is asked for (by default it is counted in its phase: feed2.test.js).
  const checks = observe(newMemory(), view(f), { checks: 'all' }).filter((b) => b.kind === 'check');
  assert.deepEqual(checks.map((c) => [c.cmd, c.outcome]), [['cd /work/shop-api && npm test 2>&1 | tail -5', 'masked'], ['npx tsc --noEmit', 'pass']]);
});

test('a warning that stays is told once: a new record does not make it news again, a higher level does', () => {
  const f = fake().prompt('go').say('돌립니다.');
  read(f, 'a.js');
  const v = view(f, { registry: { alive: true, status: 'busy' } });
  const at = (attention) => ({ ...v, attention });
  const mem = newMemory();
  observe(mem, at([]));
  const ctx = (since, level, n) => ({ code: 'context_high', level, since, n, text: '' });
  const loop = (since) => ({ code: 'error_loop', level: 2, since, n: 3, text: 'npm test' });
  assert.deepEqual(kinds(observe(mem, at([loop(1), ctx(1, 1, 85)]))), ['signal', 'signal']);
  assert.deepEqual(observe(mem, at([loop(2), ctx(2, 1, 86)])), [], 'the same warnings, a record later');
  assert.deepEqual(observe(mem, at([loop(3), ctx(3, 2, 93)])).map((b) => [b.code, b.level]), [['context_high', 2]]);
  assert.deepEqual(observe(mem, at([])), []);
  assert.deepEqual(observe(mem, at([loop(9)])).map((b) => b.code), ['error_loop'], 'gone and back is a new episode');
});

test('a failed or hidden check shows the line it was typed in: which part failed is not known', () => {
  const f = fake().prompt('go').say('고칩니다.')
    .tool('Edit', { file_path: `${P}a.js`, old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npx tsc --noEmit && npm test' }, { error: 'Exit code 2\nsrc/a.ts(1,1): error TS2304' })
    .end('타입 오류가 있습니다.');
  const beats = observe(newMemory(), view(f));
  const check = beats.find((b) => b.kind === 'check');
  assert.deepEqual([check.cmd, check.outcome], ['npx tsc --noEmit && npm test', 'fail']);
  assert.equal(beats.at(-1).evidence.last.cmd, 'npx tsc --noEmit && npm test');
});

test('a failed check is named by the line its own command starts on, not by a heredoc line that mentions it (FEED-1)', () => {
  const f = fake().prompt('go').say('고칩니다.')
    .tool('Edit', { file_path: `${P}a.js`, old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: "cat > NOTES.md <<'EOF'\nBefore merging: npm test must be green\nEOF\nnpm test" }, { error: 'Exit code 1\n1 failing' })
    .end('테스트가 실패합니다.');
  const beats = observe(newMemory(), view(f));
  const check = beats.find((b) => b.kind === 'check');
  assert.deepEqual([check.cmd, check.more, check.outcome], ['npm test', true, 'fail']);
  assert.equal(beats.at(-1).evidence.last.cmd, 'npm test');
});

test('the feed names the line the evidence carries (run.checkLine); only a run that carries none is read for it', () => {
  const f = fake().prompt('go').say('고칩니다.')
    .tool('Edit', { file_path: `${P}a.js`, old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'set -e\ncd web && npm test -- --ci && npm run lint' }, { error: 'Exit code 1' })
    .end('실패합니다.');
  const v = view(f);
  const told = (checkLine) => {
    const runs = v.evidence.runs.map((r) => ({ ...r, checkLine }));
    return observe(newMemory(), { ...v, evidence: { ...v.evidence, runs, last: runs.at(-1) } }).find((b) => b.kind === 'check').cmd;
  };
  assert.equal(told(0), 'set -e', 'the carried line, as carried');
  assert.equal(told(9), 'npm test -- --ci', 'a line the kept command does not reach: the check\'s own command');
  assert.equal(told(null), 'cd web && npm test -- --ci && npm run lint', 'none carried: shell.js reads the command for it');
});

test('a turn is over when it closes with a report, not when the session merely went quiet', () => {
  const f = fake().prompt('go').say('설정을 확인합니다.');
  read(f, 'a.js');
  const mem = newMemory();
  observe(mem, view(f));
  // three minutes of thinking, no registry to say so: the status reads idle, the turn has no report yet
  assert.ok(!observe(mem, view(f, { after: 3 * 60 * SEC })).some((b) => b.kind === 'end'));
  // a registry that still says idle while the next prompt is already written
  f.end('확인했습니다.').prompt('둘째 요청');
  const beats = observe(mem, view(f, { registry: { alive: true, status: 'idle' } }));
  assert.deepEqual(kinds(beats), ['done', 'end', 'turn']);
  assert.equal(beats[1].report, '확인했습니다.');
});

test('a turn that ended without a closing text is told as ended once', () => {
  const f = fake().prompt('go');
  read(f, 'a.js');
  const mem = newMemory();
  const quiet = observe(mem, view(f, { after: 3 * 60 * SEC }));
  f.prompt('다음');
  const next = observe(mem, view(f));
  assert.equal([...quiet, ...next].filter((b) => b.kind === 'end').length, 1);
  f.say('봅니다.');
  read(f, 'b.js');
  assert.ok(!observe(mem, view(f)).some((b) => b.kind === 'end'));
});

// ── what 0.5.0 adds to the feed: the states of D86–D87, the stop of D85, a headless session's denials (H8) ───────────
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

test('a turn a usage limit stopped ends saying whether Claude Code will continue at the reset (auto), and once it lifted with nobody continuing, that the limit lifted — not that it failed (D87)', () => {
  const f = fake().prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
  f.rateLimited('five_hour', f.clock + 2 * HOUR);
  const auto = observe(newMemory(), view(f, { ctx: { autoContinue: true } })).at(-1);
  assert.deepEqual([auto.kind, auto.failed, auto.auto, typeof auto.until], ['end', false, true, 'number']);
  const plain = observe(newMemory(), view(f)).at(-1);
  assert.equal(Object.hasOwn(plain, 'auto'), false);
  const lifted = observe(newMemory(), view(f, { after: 3 * HOUR })).at(-1);
  assert.deepEqual([lifted.kind, lifted.failed, lifted.lifted, Object.hasOwn(lifted, 'until')], ['end', false, true, false]);
  // A turn that ended on another API error is still the failed one.
  const e = fake().prompt('go');
  e.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(e.clock).toISOString(), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
  const failed = observe(newMemory(), view(e)).at(-1);
  assert.deepEqual([failed.failed, Object.hasOwn(failed, 'lifted')], [true, false]);
});

test('a wake turn whose limit lifted with nobody continuing is told in full, as a failed one is: never folded into a line', () => {
  const mem = newMemory();
  const f = fake().prompt('go').end('끝났습니다.');
  observe(mem, view(f));
  f.tick(MIN).wake('remote');
  f.rateLimited('five_hour', f.clock + HOUR);
  const beats = observe(mem, view(f, { after: 2 * HOUR }));
  assert.equal(beats.some((b) => b.kind === 'wake'), false, kinds(beats).join(' '));
  assert.ok(beats.some((b) => b.kind === 'end' && b.lifted === true), kinds(beats).join(' '));
});

test('an MCP input dialog and a lifted limit waiting for Enter are calls for the human, told as needs you (D86, D87)', () => {
  for (const code of ['elicitation', 'quota_enter']) {
    const f = fake().prompt('go').end('…');
    const v = { ...view(f), status: { state: 'needs_you', reason: code, basis: 'observed', since: 1 }, attention: [{ code, level: 3, since: 1, text: '' }] };
    const signal = observe(newMemory(), v).find((b) => b.kind === 'signal');
    assert.deepEqual([signal?.code, signal?.needsYou], [code, true], code);
  }
});

const T = Date.parse('2026-11-30T09:30:00.000Z');
/**
 * The record of a stop as the desk keeps it and the index's detail carries it (design-truth §4.3, its field names, and
 * §4.5's `unreached`): built by the stop's server, pinned here so that the feed reads that shape and no other.
 */
const stopRec = (o = {}) => ({ id: 'stp_1', sessionId: 'x', by: 'human', requestedAt: T, status: 'armed', appliedAt: null, appliedVia: null, agentHits: 0, endedAt: null, endedBy: null, unreached: false, ...o });
const stopBeats = (beats) => beats.filter((b) => b.kind === 'stop').map((b) => b.step);

test('a stop is told step by step, each once: asked, taken by the hook, and the turn seen stopped only when the transcript shows it over (D85)', () => {
  const mem = newMemory();
  const f = fake().prompt('go').say('작업합니다.').pending('Bash', { command: 'npm test' });
  const v = (stop, extra = {}) => ({ ...view(f), stop, ...extra });
  const first = observe(mem, v(stopRec()));
  assert.deepEqual(stopBeats(first), ['requested']);
  const asked = first.find((b) => b.kind === 'stop');
  assert.deepEqual([asked.id, asked.ts, asked.by], ['stp_1', T, 'human']);
  assert.deepEqual(stopBeats(observe(mem, v(stopRec()))), [], 'once');
  // A subagent took it: the session's turn is not stopped yet.
  assert.deepEqual(stopBeats(observe(mem, v(stopRec({ agentHits: 1 })))), ['agent']);
  const taken = observe(mem, v(stopRec({ status: 'applied', appliedAt: T + 5000, appliedVia: 'PostToolBatch', agentHits: 1 }))).find((b) => b.kind === 'stop');
  assert.deepEqual([taken.step, taken.via, taken.ts], ['applied', 'PostToolBatch', T + 5000]);
  // Its end reported while the transcript still shows the session at work: nothing more is said yet.
  const ended = stopRec({ status: 'ended', appliedAt: T + 5000, appliedVia: 'PostToolBatch', endedAt: T + 6000, endedBy: 'stop' });
  assert.deepEqual(stopBeats(observe(mem, v(ended))), []);
  // The transcript shows the turn over: now it stopped.
  const over = observe(mem, v(ended, { status: { state: 'your_turn', reason: 'turn_done', basis: 'inferred', since: T + 6000 } })).find((b) => b.kind === 'stop');
  assert.deepEqual([over.step, over.ts], ['stopped', T + 6000]);
});

test('how a stop ended, as the record and the transcript say it: before it reached the turn, on an error, not shown, cancelled, expired (D85)', () => {
  const f = fake().prompt('go').end('끝났습니다.');
  const rest = { status: { state: 'your_turn', reason: 'turn_done', basis: 'inferred', since: T } };
  const told = (stop, extra = rest) => {
    const mem = newMemory();
    observe(mem, { ...view(f), ...extra, stop: stopRec() });
    return stopBeats(observe(mem, { ...view(f), ...extra, stop }));
  };
  assert.deepEqual(told(stopRec({ status: 'ended', endedAt: T + 1, endedBy: 'stop' })), ['first']);
  assert.deepEqual(told(stopRec({ status: 'ended', endedAt: T + 1, endedBy: 'rest' })), ['first']);
  assert.deepEqual(told(stopRec({ status: 'ended', endedAt: T + 1, endedBy: 'stopFailure' })), ['failed']);
  assert.deepEqual(told(stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PreToolUse', endedAt: T + 2, endedBy: 'stopFailure' })), ['failed']);
  // Ended by the human's next prompt or by the clock: nothing showed the turn stopped by it.
  for (const endedBy of ['prompt', 'timeout']) assert.deepEqual(told(stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PreToolUse', endedAt: T + 2, endedBy })), ['unconfirmed'], endedBy);
  assert.deepEqual(told(stopRec({ status: 'cancelled', endedAt: T + 1 })), ['cancelled']);
  assert.deepEqual(told(stopRec({ status: 'expired', endedAt: T + 1 })), ['expired']);
  // A new turn after the stop ended: the turn it was for is over.
  const g = fake().prompt('go').end('끝났습니다.').tick(MIN).prompt('다음').pending('Bash', { command: 'npm test' });
  const mem = newMemory();
  observe(mem, { ...view(g), stop: stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PreToolUse' }) });
  const late = Date.parse(g.records.at(-1).timestamp) - 10 * SEC;
  assert.deepEqual(stopBeats(observe(mem, { ...view(g), stop: stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PreToolUse', endedAt: late - MIN, endedBy: 'interrupt' }) })), ['stopped']);
});

test('a stop that does not reach the session is told as an alarm once; one already over when the feed first looks is history (D85)', () => {
  const f = fake().prompt('go').say('작업합니다.').pending('Bash', { command: 'npm test' });
  const mem = newMemory();
  observe(mem, { ...view(f), stop: stopRec() });
  assert.deepEqual(stopBeats(observe(mem, { ...view(f), stop: stopRec({ unreached: true }) })), ['unreached']);
  assert.deepEqual(stopBeats(observe(mem, { ...view(f), stop: stopRec({ unreached: true }) })), []);
  // A taken stop can stop reaching too (the hook took it, then said nothing more).
  assert.deepEqual(stopBeats(observe(mem, { ...view(f), stop: stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PreToolUse', unreached: true }) })), ['applied']);
  // First look: an open stop is told, an ended one is not; no stop, or one of a status not known, says nothing.
  assert.deepEqual(stopBeats(observe(newMemory(), { ...view(f), stop: stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PreToolUse' }) })), ['applied']);
  assert.deepEqual(stopBeats(observe(newMemory(), { ...view(f), stop: stopRec({ status: 'cancelled', endedAt: T + 1 }) })), []);
  assert.deepEqual(stopBeats(observe(newMemory(), { ...view(f), stop: null })), []);
  assert.deepEqual(stopBeats(observe(newMemory(), { ...view(f), stop: stopRec({ status: 'paused' }) })), []);
  // A new stop after an old one is told from its own start.
  const m2 = newMemory();
  observe(m2, { ...view(f), stop: stopRec({ status: 'cancelled', endedAt: T + 1 }) });
  assert.deepEqual(stopBeats(observe(m2, { ...view(f), stop: stopRec({ id: 'stp_2', requestedAt: T + MIN }) })), ['requested']);
});

test('an approval a stop denied is its own step, never the human\'s denial; a headless session\'s requests say they are (D85, H8)', () => {
  const f = fake().prompt('go').say('작업합니다.').pending('Bash', { command: 'rm -rf ./build' });
  const req = { id: 'apr_1', decision: null, requestedAt: T, rule: 'rm-rf', command: 'rm -rf ./build' };
  const mem = newMemory();
  observe(mem, { ...view(f), approvals: [req] });
  const stopped = observe(mem, { ...view(f), approvals: [], approvalsDecided: [{ ...req, decision: 'deny', note: 'stopped', stopped: true, decidedAt: T + 1, decidedBy: 'human' }] }).find((b) => b.kind === 'approval');
  assert.deepEqual([stopped.step, stopped.reason], ['stopped', null]);
  // The human's own denial whose words happen to be "stopped" is a denial.
  const m2 = newMemory();
  observe(m2, { ...view(f), approvals: [req] });
  assert.equal(observe(m2, { ...view(f), approvals: [], approvalsDecided: [{ ...req, decision: 'deny', note: 'stopped', decidedAt: T + 1 }] }).find((b) => b.kind === 'approval').step, 'denied');
  // A headless session's request, handed back, carries that it is headless.
  const m3 = newMemory();
  observe(m3, { ...view(f), headless: true, approvals: [req] });
  const back = observe(m3, { ...view(f), headless: true, approvals: [], approvalsDecided: [{ ...req, decision: 'withdrawn', note: 'unwatched', decidedAt: T + 1 }] }).find((b) => b.kind === 'approval');
  assert.deepEqual([back.step, back.headless], ['withdrawn', true]);
  const m4 = newMemory();
  observe(m4, { ...view(f), approvals: [req] });
  assert.equal(Object.hasOwn(observe(m4, { ...view(f), approvals: [], approvalsDecided: [{ ...req, decision: 'withdrawn', note: 'unwatched', decidedAt: T + 1 }] }).find((b) => b.kind === 'approval'), 'headless'), false);
});
