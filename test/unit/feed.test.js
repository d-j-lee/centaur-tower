import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, endWithNoText } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { contextInfo } from '../../src/core/metrics.js';
import { newMemory, observe, liveOf, liveSignalOf } from '../../src/core/feed.js';
import { decisionsOf, liteOf, stopOutcome } from '../../src/core/flow.js';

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

test('a finished session\'s live line says what its rows say: the report nobody has read, before any words a turn nobody typed said to go on; no words where the last turn left none', () => {
  const f = fake().prompt('go').say('빌드를 확인합니다.').tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).end('끝냈습니다. 배포할까요?').tick(SEC);
  const own = liveOf(view(f));
  assert.deepEqual([own.reason, own.phase], ['turn_done', '빌드를 확인합니다.'], 'its last turn\'s own report: the end line has it');
  endWithNoText(f.wake('task', { taskId: 'w1', status: 'completed' }).say('결과를 봅니다.').tool('Read', { file_path: `${P}b.js` }, { text: 'x' }));
  const at = (seenTs) => { const { reason, phase } = liveOf(view(f, { registry: { alive: true, status: 'idle', updatedAt: load(f).lastTs + 1 }, ctx: { seenTs } })); return [reason, phase]; };
  assert.deepEqual(at(0), ['turn_done', '끝냈습니다. 배포할까요?']);
  assert.deepEqual(at(Infinity), ['turn_done', null]);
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
  const blocked = (since) => ({ code: 'blocked_loop', level: 2, since, n: 3, text: 'git push' });
  assert.deepEqual(observe(mem, at([blocked(10)])).map((b) => [b.code, b.level, b.n]), [['blocked_loop', 2, 3]], 'refused again and again is told as failing again and again is');
  assert.deepEqual(observe(mem, at([blocked(11)])), []);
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

test('a report the session was compacted after is its turn\'s end once: the next turn does not end it again, nor say it left none', () => {
  const ends = (beats) => beats.filter((b) => b.kind === 'end').map((b) => [b.turn, b.state, b.report]);
  const tasks = (f) => f.tool('TodoWrite', { todos: [{ content: 'a', status: 'pending' }] }, { text: 'ok' });
  for (const depth of ['phase', 'turn']) {
    const look = (mem, f) => observe(mem, view(f), { depth });
    const f = read(fake().prompt('go'), 'a.js').end('고쳤습니다.');
    const mem = newMemory();
    assert.deepEqual(ends(look(mem, f)), [[1, 'done', '고쳤습니다.']]);
    f.compact();
    assert.deepEqual(ends(look(mem, f)), [], 'the compaction is no end');
    f.compact().prompt('다음').end('했습니다.');
    const next = look(mem, f);
    assert.deepEqual(ends(next), [[2, 'done', '했습니다.']], `${depth}: only the new turn's`);
    // First seen after the compaction: the turn is told as ended at once, with the report it had.
    const late = newMemory();
    const g = read(fake().prompt('go'), 'a.js').end('고쳤습니다.').compact();
    assert.deepEqual(ends(look(late, g)), [[1, 'done', '고쳤습니다.']], `${depth}: at rest after the compaction`);
    g.prompt('다음');
    assert.deepEqual(look(late, g).map((b) => [b.kind, b.turn]), [['turn', 2]], `${depth}: only the new turn`);
    assert.deepEqual(look(newMemory(), g).map((b) => [b.kind, b.turn]), [['hello', undefined], ['turn', 2]], `${depth}: history to a first look at the next turn`);
    // Work after the report is the turn's too, a call that only keeps the task list among it, and so is a compaction of a
    // turn at work: with no text after it, the turn ends without a report.
    const quiet = {
      'a call after the compaction': read(fake().prompt('go').end('고쳤습니다.').compact(), 'b.js'),
      'the task list after the report': tasks(fake().prompt('go').end('고쳤습니다.')),
      'no report before the compaction': read(fake().prompt('go'), 'b.js').compact(),
    };
    for (const [what, h] of Object.entries(quiet)) {
      const on = newMemory();
      look(on, h);
      h.prompt('다음');
      assert.deepEqual(ends(look(on, h)), [[1, 'done', null]], `${depth}: ${what}`);
    }
    // With a compaction as well, the story the feed reads shows no such call: here the report is told as the end, though the
    // page, which reads the events, says the turn left none (status.js reportTold).
    const listed = { 'the task list, then a compaction': tasks(fake().prompt('go').end('고쳤습니다.')).compact(), 'a compaction, then the task list': tasks(fake().prompt('go').end('고쳤습니다.').compact()) };
    for (const [what, h] of Object.entries(listed)) {
      const v = view(h, { registry: { alive: true, status: 'idle', updatedAt: load(h).lastTs + 1 } });
      assert.equal(v.status.noReport, true, what);
      const on = newMemory();
      assert.deepEqual(ends(observe(on, v, { depth })), [[1, 'done', '고쳤습니다.']], `${depth}: ${what}`);
      h.prompt('다음');
      assert.deepEqual(ends(look(on, h)), [], `${depth}: ${what}, once`);
    }
    // Where the feed saw the call come after the report before the compaction did, it knows, as the page does: the report is
    // not told again as the end.
    for (const seen of [false, true]) {
      const on = newMemory();
      const h = fake().prompt('go').end('고쳤습니다.');
      if (seen) look(on, h);
      look(on, tasks(h));
      assert.deepEqual(ends(look(on, h.compact())), [], `${depth}: quiet alone is no end`);
      assert.deepEqual(ends(look(on, h.prompt('다음'))), [[1, 'done', null]], `${depth}: the report told ${seen ? 'as an end' : 'as a phase'} before the call`);
    }
    // Cut after the compaction: that is told, as any cut is.
    const cut = newMemory();
    const c = fake().prompt('go').end('고쳤습니다.');
    look(cut, c);
    c.compact().raw({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } });
    assert.deepEqual(ends(look(cut, c)).map((x) => x[1]), ['interrupted'], depth);
  }
});

test('a report said beside a call that only keeps the task list is told as its turn\'s end once, when the turn ends: not while the model may go on, nor again with the next prompt', () => {
  const said = '고쳤고 테스트도 통과합니다.';
  const at = (f, status) => view(f, { registry: { alive: true, status, updatedAt: load(f).lastTs + 1 } });
  for (const depth of ['phase', 'turn']) {
    const mem = newMemory();
    const f = read(fake().prompt('고쳐 줘'), 'a.js').say(said);
    /** What a look tells of these words, and of any end. */
    const look = (status) => observe(mem, at(f, status), { depth }).filter((b) => b.kind === 'end' || b.title === said).map((b) => [b.kind, b.turn, b.report ?? b.title]);
    assert.deepEqual(look('busy'), [], `${depth}: said, the call beside it not there yet`);
    f.tool('TodoWrite', { todos: [{ content: 'a', status: 'completed' }] }, { text: 'ok' });
    assert.deepEqual(look('busy'), [], `${depth}: the list kept, the turn still open`);
    assert.deepEqual([look('idle'), endWithNoText(f) && look('idle')], [[], [['end', 1, said]]], `${depth}: over`);
    assert.deepEqual(look('idle'), [], `${depth}: once`);
    f.prompt('다음');
    assert.deepEqual(look('busy'), [], `${depth}: not again with the next prompt`);
    // No registry says whether the session is at work: a message with no stop reason yet is one still being written.
    const alone = newMemory();
    const g = fake().prompt('고쳐 줘').say(said).tool('TodoWrite', { todos: [{ content: 'a', status: 'completed' }] }, { text: 'ok' });
    const ends = () => observe(alone, view(g), { depth }).filter((b) => b.kind === 'end').map((b) => b.report);
    g.openMsg = null;
    g.block({ type: 'thinking', thinking: '…', signature: 'sig' }, null);
    g.tick(20 * SEC);
    assert.deepEqual(ends(), [], `${depth}: the closing message's thought is in, its text is not`);
    g.block({ type: 'text', text: '모두 끝났습니다.' }, 'end_turn');
    assert.deepEqual(ends(), ['모두 끝났습니다.'], `${depth}: one end, the text's`);
  }
});

test('a report the session was compacted after is told by its turn\'s end alone, before the compaction; only a turn that goes on tells it as a phase', () => {
  const told = (beats) => beats.filter((b) => b.kind !== 'hello' && b.kind !== 'done').map((b) => (b.kind === 'phase' ? `${b.src} ${b.title ?? ''}`.trim() : b.kind === 'turn' ? `turn ${b.turn}` : `${b.kind} ${b.report}`));
  const busy = (f) => view(f, { registry: { alive: true, status: 'busy', updatedAt: load(f).lastTs } });
  const worked = () => read(fake().prompt('go'), 'a.js');
  const opened = (f) => { const mem = newMemory(); observe(mem, busy(f)); return mem; };
  // The report, the compaction and the next prompt all between two looks.
  const one = worked();
  let mem = opened(one);
  one.end('고쳤습니다.').compact().prompt('다음');
  assert.deepEqual(told(observe(mem, busy(one))), ['end 고쳤습니다.', 'compact', 'turn 2']);
  // Watch started after the compaction: at rest the end is told at once, handing the turn back.
  const late = worked().end('고쳤습니다.').compact();
  const first = observe(newMemory(), view(late));
  assert.deepEqual(told(first), ['turn 1', 'end 고쳤습니다.', 'compact']);
  assert.equal(first.find((b) => b.kind === 'end').yourTurn, true);
  // While the session is at work, the report waits for what comes, as a closing text does.
  for (const [what, on, want] of [
    ['the turn ends', (f) => f.prompt('다음'), ['end 고쳤습니다.', 'compact', 'turn 2']],
    ['the turn goes on', (f) => read(f, 'b.js'), ['report 고쳤습니다.', 'compact']],
  ]) {
    const f = worked();
    mem = opened(f);
    f.end('고쳤습니다.').compact();
    assert.deepEqual(told(observe(mem, busy(f))), [], what);
    on(f);
    assert.deepEqual(told(observe(mem, busy(f))), want, what);
  }
  // A turn already told as cut has no second end to tell the report: the phase does.
  const esc = (f) => f.raw({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } });
  const cut = esc(worked());
  mem = opened(cut);
  esc(cut.end('고쳤습니다.').compact());
  assert.deepEqual(told(observe(mem, view(cut))), ['report 고쳤습니다.', 'compact']);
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

test('the live line of a turn a usage limit stopped says Claude Code continues on its own where it is expected to, as the glance and the strip do (D87, D46)', async () => {
  const { liveLine, glanceLine } = await import('../../web/js/words.js');
  const { glanceOf } = await import('../../src/core/glance.js');
  const { setLang } = await import('../../web/js/i18n.js');
  setLang('en');
  try {
    const f = fake().prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
    f.rateLimited('five_hour', f.clock + 2 * HOUR);
    const v = view(f, { ctx: { autoContinue: true } });
    assert.equal(v.status.auto, true, 'the status says Claude Code continues on its own');
    const live = liveOf(v);
    assert.equal(live.auto, true, 'the live view carries it');
    // A signal the live view carries keeps when the limit lifts and the promise, as a glance entry's signal does.
    const top = v.attention.find((a) => a.code === 'rate_limited');
    assert.deepEqual(liveSignalOf(top), { code: 'rate_limited', level: top.level, text: top.text ?? '', until: top.until, auto: true });
    const said = (pieces) => pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
    const now = v.status.since + MIN;
    // The time as the code prints it: dated ("12/1 01:00") where two hours on is another day in this time zone.
    assert.match(said(liveLine(live, now)), /continues on its own at (?:\d{1,2}\/\d{1,2} )?\d\d:\d\d \(estimate\)/, said(liveLine(live, now)));
    assert.doesNotMatch(said(liveLine(live, now)), /lifts at/);
    // The glance entry of the same session says the same words.
    const entry = glanceOf({ id: v.id, label: 'shop-api', status: v.status, attention: v.attention });
    assert.match(said(glanceLine(entry, now, { width: 200 })), /continues on its own at (?:\d{1,2}\/\d{1,2} )?\d\d:\d\d \(estimate\)/);
    // Not expected to continue: the time the limit lifts, and no promise.
    const plain = liveOf(view(f));
    assert.equal(Object.hasOwn(plain, 'auto') && plain.auto === true, false);
    assert.equal(Object.hasOwn(liveSignalOf({ code: 'rate_limited', level: 2, until: 1 }), 'auto'), false);
    assert.match(said(liveLine(plain, now)), /lifts at (?:\d{1,2}\/\d{1,2} )?\d\d:\d\d/);
  } finally { setLang('ko'); }
});

test('an earlier turn that died on an API error is told as a failed turn, not as a report, when its end is first seen with the next turn open', () => {
  const ways = {
    'API Error: 529': (f, text) => { f.openMsg = null; f.block({ type: 'text', text }, 'stop_sequence').isApiErrorMessage = true; f.openMsg = null; return f.tick(500); },
    'You have hit your limit.': (f) => f.rateLimited(), '끝냈습니다.': (f, text) => f.end(text),
  };
  for (const [text, end] of Object.entries(ways)) {
    const f = read(fake().prompt('go'), 'a.js');
    const mem = newMemory();
    observe(mem, view(f));
    const ends = observe(mem, view(end(f, text).prompt('이어서'))).filter((b) => b.kind === 'end').map((b) => [b.turn, b.failed, b.report]);
    assert.deepEqual(ends, [[1, text !== '끝냈습니다.', text]]);
  }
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

test('a stop is told step by step, each once: asked, taken by the hook, and the turn stopped only once the index saw it over (D85)', () => {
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
  // Its end reported before the index has seen the turn at rest (awaiting): nothing more is said yet.
  const ended = stopRec({ status: 'ended', appliedAt: T + 5000, appliedVia: 'PostToolBatch', endedAt: T + 6000, endedBy: 'stop', awaiting: true });
  assert.deepEqual(stopBeats(observe(mem, v(ended))), []);
  // The index saw the turn over (seenAt): now it stopped, as of the turn's end.
  const over = observe(mem, v({ ...ended, awaiting: false, seenAt: T + 6500 })).find((b) => b.kind === 'stop');
  assert.deepEqual([over.step, over.ts], ['stopped', T + 6000]);
});

test('how a stop ended, as its record says it: before it reached the turn, on an error, not shown, cancelled, expired (D85)', () => {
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
  // Ended with nothing seen of the turn stopping by it — by the human's next prompt, the clock, a report the index did not
  // see followed by a rest in time — or seen to run on past it: unconfirmed.
  for (const endedBy of ['prompt', 'timeout', 'stop', 'rest']) assert.deepEqual(told(stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PreToolUse', endedAt: T + 2, endedBy })), ['unconfirmed'], endedBy);
  assert.deepEqual(told(stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PreToolUse', endedAt: T + 2, endedBy: 'rest', unreached: true })), ['unconfirmed']);
  assert.deepEqual(told(stopRec({ status: 'cancelled', endedAt: T + 1 })), ['cancelled']);
  assert.deepEqual(told(stopRec({ status: 'expired', endedAt: T + 1 })), ['expired']);
  // Seen stopped by the index, the session's status now says nothing about it: at work again, the turn still stopped.
  const g = fake().prompt('go').end('끝났습니다.').tick(MIN).prompt('다음').pending('Bash', { command: 'npm test' });
  const mem = newMemory();
  observe(mem, { ...view(g), stop: stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PreToolUse' }) });
  assert.equal(view(g).status.state, 'working');
  assert.deepEqual(stopBeats(observe(mem, { ...view(g), stop: stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PreToolUse', endedAt: T + 2, endedBy: 'interrupt', seenAt: T + 3 }) })), ['stopped']);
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

// ── what became of a stop, as the ledger (src/core/flow.js stopOutcome, decisionsOf) and the feed say it (D85) ─────────
// The stop's record is the desk's (design-truth §4.3's field names, §4.5's `unreached`), built by the stop's server; its
// shape is pinned here (stopRec) so that the ledger and the feed read that shape and no other.
const working = { state: 'working', reason: 'busy', basis: 'observed', since: T };
const resting = { state: 'your_turn', reason: 'turn_done', basis: 'inferred', since: T };

test('stopOutcome reads the record alone: a hook taking the stop is "applied"; the turn stopped only where the index saw it so (seenAt); taken and ended, it is awaited while the index may still see it', () => {
  const ended = (o) => stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PostToolBatch', endedAt: T + 2, ...o });
  const rows = [
    [stopRec(), 'requested'],
    [stopRec({ agentHits: 2 }), 'agent'],
    [stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PostToolBatch' }), 'applied'],
    [stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PostToolBatch', unreached: true }), 'applied'],
    [ended({ endedBy: 'stop', seenAt: T + 3 }), 'stopped'],
    [ended({ endedBy: 'interrupt', seenAt: T + 3 }), 'stopped'],
    [ended({ endedBy: 'rest', seenAt: T + 2 }), 'stopped'],
    [ended({ endedBy: 'stop', awaiting: true }), 'applied'],
    [ended({ endedBy: 'stop', awaiting: true, unreached: true }), 'unconfirmed'],
    [ended({ endedBy: 'stop' }), 'unconfirmed'],
    [ended({ endedBy: 'rest', unreached: true }), 'unconfirmed'],
    [ended({ endedBy: 'prompt' }), 'unconfirmed'],
    [ended({ endedBy: 'timeout' }), 'unconfirmed'],
    [ended({ endedBy: 'start' }), 'unconfirmed'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'stop' }), 'first'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'prompt' }), 'first'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'stopFailure' }), 'failed'],
    // A subagent's hook took it (it cannot be taken back, A5) and the main turn ended before its own hook did: that, not
    // "the turn ended before the stop reached it" (D46). An error is still the turn failing.
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'stop', agentHits: 1 }), 'agentFirst'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'rest', agentHits: 2 }), 'agentFirst'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'prompt', agentHits: 1 }), 'agentFirst'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'stopFailure', agentHits: 1 }), 'failed'],
    [ended({ endedBy: 'rest', seenAt: T + 2, agentHits: 1 }), 'stopped'],
    [ended({ endedBy: 'stopFailure', seenAt: T + 3 }), 'failed'],
    [stopRec({ status: 'cancelled', endedAt: T + 1 }), 'cancelled'],
    [stopRec({ status: 'expired', endedAt: T + 1 }), 'expired'],
    // A subagent's hook took it (taking it back is refused, A5), and the session's own turn reached no hook point of its
    // own in fifteen minutes: that, never "no hook point came; withdrawn" (D46).
    [stopRec({ status: 'expired', endedAt: T + 1, agentHits: 1 }), 'agentExpired'],
    [stopRec({ status: 'expired', endedAt: T + 1, agentHits: 3 }), 'agentExpired'],
    // It denied a waiting approval request when it was asked for (`settled`: that denial went to the hook, so taking it
    // back is refused, A5), and no hook point came in fifteen minutes: that, never "withdrawn" (D46). A subagent's taking
    // is said first where both happened.
    [stopRec({ status: 'expired', endedAt: T + 1, settled: 1 }), 'deniedExpired'],
    [stopRec({ status: 'expired', endedAt: T + 1, settled: 2 }), 'deniedExpired'],
    [stopRec({ status: 'expired', endedAt: T + 1, settled: 0 }), 'expired'],
    [stopRec({ status: 'expired', endedAt: T + 1, settled: 1, agentHits: 1 }), 'agentExpired'],
    [stopRec({ status: 'expired', endedAt: T + 1, settled: '1' }), 'expired'],
    [stopRec({ status: 'paused' }), null],
    [null, null],
    ['armed', null],
  ];
  for (const [stop, want] of rows) assert.equal(stopOutcome(stop), want, JSON.stringify(stop));
});

test('a stop the turn went on past is told unconfirmed, never stopped: the index says it ran on (unreached), the feed tells it (D85)', () => {
  const f = fake().prompt('go').say('작업합니다.').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('다 했습니다.');
  const mem = newMemory();
  observe(mem, { ...view(f), stop: stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PreToolUse' }) });
  const told = observe(mem, { ...view(f), stop: stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PreToolUse', endedAt: T + 9, endedBy: 'rest', unreached: true }) });
  assert.deepEqual(stopBeats(told), ['unconfirmed']);
  assert.equal(decisionsOf({ stop: stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PreToolUse', endedAt: T + 9, endedBy: 'rest', unreached: true }) }).find((d) => d.kind === 'stop').outcome, 'unconfirmed');
});

test('a stop told as stopped stays stopped: the session busy again before its next turn is read does not take it back (D85)', () => {
  const f = fake().prompt('go').say('작업합니다.').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('멈췄습니다.');
  const applied = stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PostToolBatch' });
  const ended = stopRec({ status: 'ended', appliedAt: T + 1, appliedVia: 'PostToolBatch', endedAt: T + 2, endedBy: 'stop', seenAt: T + 3 });
  const mem = newMemory();
  assert.deepEqual(stopBeats(observe(mem, { ...view(f), status: working, stop: applied })), ['applied']);
  assert.deepEqual(stopBeats(observe(mem, { ...view(f), status: resting, stop: ended })), ['stopped']);
  // The registry says busy, or a background subagent's request makes it needs you, before the next prompt is read.
  assert.deepEqual(stopBeats(observe(mem, { ...view(f), status: working, stop: ended })), []);
  assert.deepEqual(stopBeats(observe(mem, { ...view(f), status: { state: 'needs_you', reason: 'approval', basis: 'observed', since: T + 3 }, stop: ended })), []);
  assert.deepEqual(stopBeats(observe(mem, { ...view(f), status: resting, stop: ended })), [], 'told once');
});

test('decisionsOf: the stop is a ledger row at the time it was asked, saying what became of it, by whom and at which hook point', () => {
  const s = load(fake().prompt('go').say('작업합니다.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다.'));
  const story = buildStory(s);
  const stop = stopRec({ status: 'ended', requestedAt: s.lastTs - 1000, appliedAt: s.lastTs - 500, appliedVia: 'PreToolUse', endedAt: s.lastTs, endedBy: 'stop', seenAt: s.lastTs + 100 });
  const row = decisionsOf({ story, stop }).find((d) => d.kind === 'stop');
  assert.deepEqual(row, { ts: s.lastTs - 1000, kind: 'stop', line: null, text: null, outcome: 'stopped', ref: 1, refBy: 'time', via: 'PreToolUse', by: 'human', id: 'stp_1' });
  // Still open and not reaching the session: the row says so; an ended one does not.
  const open = decisionsOf({ story, stop: stopRec({ requestedAt: s.lastTs, unreached: true }) }).find((d) => d.kind === 'stop');
  assert.deepEqual([open.outcome, open.unreached], ['requested', true]);
  assert.equal(Object.hasOwn(decisionsOf({ story, stop: { ...stop, unreached: true } }).find((d) => d.kind === 'stop'), 'unreached'), false);
  // No stop, or one of a shape not known: no row.
  for (const none of [null, undefined, stopRec({ status: 'paused' })]) assert.equal(decisionsOf({ story, stop: none }).some((d) => d.kind === 'stop'), false);
});

test('decisionsOf: an approval a stop denied came to "stopped" with no reason of the human\'s; the human\'s own denial stays a denial', () => {
  const base = { id: 'apr_1', requestedAt: T, decidedAt: T + 1, rule: 'rm-rf', command: 'rm -rf ./build', decidedBy: 'human' };
  const [stopped] = decisionsOf({ approvalsDecided: [{ ...base, decision: 'deny', note: 'stopped', stopped: true }] });
  assert.deepEqual([stopped.kind, stopped.outcome, stopped.reason], ['approval', 'stopped', null]);
  const [denied] = decisionsOf({ approvalsDecided: [{ ...base, decision: 'deny', note: 'stopped' }] });
  assert.equal(denied.outcome, 'deny', 'a person who wrote "stopped" denied it');
  const [planted] = decisionsOf({ approvalsDecided: [{ ...base, decision: 'allow', stopped: true }] });
  assert.equal(planted.outcome, 'allow', 'only a denial is a stop\'s');
});

test('liteOf: the page reads the stop\'s row in the lite detail\'s decisions, from the record the detail carries', () => {
  const s = load(fake().prompt('go').say('작업합니다.').pending('Bash', { command: 'npm test' }));
  const detail = { id: 'x', story: buildStory(s), commands: s.commands, files: [], intents: [], evidenceDetail: {}, jobs: {}, approvals: [], directives: [],
    status: working, stop: stopRec({ status: 'applied', requestedAt: s.lastTs, appliedAt: s.lastTs + 1, appliedVia: 'PostToolBatch' }) };
  const row = liteOf(detail).decisions.find((d) => d.kind === 'stop');
  assert.deepEqual([row.outcome, row.via], ['applied', 'PostToolBatch']);
  assert.equal(liteOf(detail).stop.status, 'applied', 'the record itself passes through for the deck');
});

test('a promise to continue on its own, not kept: once the limit lifted with nobody continuing, the feed says so once (D87)', () => {
  const f = fake().prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
  const resetsAt = f.clock + 2 * HOUR;
  f.rateLimited('five_hour', resetsAt);
  const at = (ms) => view(f, { after: ms, ctx: { autoContinue: true } });
  const mem = newMemory();
  const end = observe(mem, at(SEC)).find((b) => b.kind === 'end');
  assert.equal(end?.auto, true);
  // Past the reset, within the grace: Claude Code is taken to be continuing — nothing to say yet.
  const grace = at(2 * HOUR + MIN);
  assert.equal(grace.status.reason, 'resuming');
  assert.deepEqual(observe(mem, grace).filter((b) => b.kind === 'signal' || b.kind === 'end'), []);
  // Past the grace and nothing continued: the promise is taken back, once.
  const lifted = at(2 * HOUR + 11 * MIN);
  assert.equal(lifted.status.reason, 'limit_lifted');
  const said = observe(mem, lifted).filter((b) => b.kind === 'signal');
  assert.deepEqual(said.map((b) => [b.code, b.level >= 2, b.needsYou]), [['limit_lifted', true, false]]);
  assert.deepEqual(observe(mem, at(2 * HOUR + 12 * MIN)).filter((b) => b.kind === 'signal'), [], 'once');
  // A limit told with no promise, or one first seen already lifted, is not told again at the lift.
  const m2 = newMemory();
  observe(m2, view(f, { after: SEC }));
  assert.deepEqual(observe(m2, view(f, { after: 2 * HOUR + 11 * MIN })).filter((b) => b.kind === 'signal'), []);
  const m3 = newMemory();
  assert.deepEqual(observe(m3, lifted).filter((b) => b.kind === 'signal'), []);
});
