import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, endWithNoText } from '../helpers.js';
import { buildStory, wakeKeyOf } from '../../src/core/story.js';
import { wakeText, WAKE_HEADER, isWakeText } from '../../src/core/wake.js';
import { createSession, ingestLine } from '../../src/core/session.js';

const P = '/work/shop-api/';

test('each human prompt opens a turn and the closing answer is its report, not a phase', () => {
  const f = fake().prompt('리팩터링해줘').say('코드를 살펴보겠습니다').tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).end('리팩터링을 마쳤습니다.')
    .prompt('테스트도 추가해줘').tool('Write', { file_path: `${P}a.test.js`, content: 'x' }).end('추가했습니다.');
  const { turns } = buildStory(load(f));
  assert.equal(turns.length, 2);
  assert.deepEqual(turns.map((t) => [t.n, t.prompt, t.final.text, t.state]), [[1, '리팩터링해줘', '리팩터링을 마쳤습니다.', 'done'], [2, '테스트도 추가해줘', '추가했습니다.', 'done']]);
  assert.equal(turns[0].phases.length, 1);
});

test('narration titles the phase that follows it and same-kind tools collapse into one step', () => {
  const f = fake().prompt('go')
    .say('**결제 흐름**을 먼저 파악하겠습니다. 그 다음 수정합니다.')
    .tool('Read', { file_path: `${P}src/pay.js` }, { text: 'x' }).tool('Grep', { pattern: 'charge' }, { text: 'x' }).tool('Read', { file_path: `${P}src/refund.js` }, { text: 'x' })
    .say('이제 수정합니다')
    .tool('Edit', { file_path: `${P}src/pay.js`, old_string: 'a', new_string: 'b' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' })
    .end('끝');
  const [turn] = buildStory(load(f)).turns;
  assert.deepEqual(turn.phases.map((p) => [p.title, p.src]), [['결제 흐름을 먼저 파악하겠습니다.', 'narration'], ['이제 수정합니다', 'narration']]);
  assert.deepEqual(turn.phases[0].steps.map((s) => [s.cls, s.count]), [['explore', 3]]);
  assert.deepEqual(turn.phases[0].steps[0].labels, ['pay.js', 'charge', 'refund.js']);
  assert.deepEqual(turn.phases[1].steps.map((s) => [s.cls, s.count, s.errors]), [['edit', 1, 0], ['run', 1, 1]]);
  assert.deepEqual([turn.stats.tools, turn.stats.errors, turn.stats.edits], [5, 1, 1]);
});

test('a task moving to in_progress names the phase and bookkeeping tools add no steps', () => {
  const f = fake().prompt('go')
    .tool('TaskCreate', { subject: '파서 작성', description: 'd', activeForm: '파서 작성 중' }, { text: 'Task #1 created successfully' })
    .tool('TaskUpdate', { taskId: '1', status: 'in_progress' }, { text: 'Updated task #1 status' })
    .say('파서부터 시작합니다')
    .tool('Write', { file_path: `${P}parser.js`, content: 'x' })
    .tool('TaskUpdate', { taskId: '1', status: 'completed' }, { text: 'Updated task #1 status' })
    .end('끝');
  const [turn] = buildStory(load(f)).turns;
  assert.equal(turn.phases.length, 1);
  assert.deepEqual([turn.phases[0].title, turn.phases[0].src, turn.phases[0].note], ['파서 작성 중', 'task', '파서부터 시작합니다']);
  assert.deepEqual(turn.phases[0].steps.map((s) => s.cls), ['edit']);
});

test('tools without any narration fall into one untitled phase', () => {
  const f = fake().prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).tool('Bash', { command: 'ls' }, { text: 'x' }).end('끝');
  const [turn] = buildStory(load(f)).turns;
  assert.deepEqual(turn.phases.map((p) => [p.title, p.src, p.steps.length]), [[null, 'auto', 2]]);
});

test('words said beside a call that only keeps the task list are the last turn\'s report once it is over, as they are after the next prompt; not while it is open, nor where the human cut it', () => {
  const said = '고쳤고 테스트도 통과합니다.';
  const listed = () => fake().prompt('go').say(said).tool('TodoWrite', { todos: [{ content: 'a', status: 'completed' }] }, { text: 'ok' });
  const lastOf = (f) => { const t = buildStory(load(f)).turns[0]; return [t.state, t.final?.text ?? null, t.phases.map((p) => [p.src, p.title])]; };
  assert.deepEqual(lastOf(listed()), ['open', null, [['narration', said]]], 'the call\'s result not answered yet');
  assert.deepEqual(lastOf(endWithNoText(listed())), ['done', said, []], 'the turn over');
  assert.deepEqual(lastOf(endWithNoText(listed()).prompt('다음')), ['done', said, []], 'the next prompt in');
  const read = () => fake().prompt('go').say(said).tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
  assert.equal(lastOf(endWithNoText(read()))[1], null, 'any other call: the words are its intention');
  const cut = listed().raw({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } });
  assert.deepEqual(lastOf(cut), ['interrupted', null, [['narration', said]]], 'cut before the model went on: words said to go on');
});

test('the last turn is open while a tool is running and waiting when a question is pending', () => {
  const open = buildStory(load(fake().prompt('go').say('빌드합니다').pending('Bash', { command: 'npm run build' }))).turns[0];
  assert.equal(open.state, 'open');
  assert.equal(open.final, null);
  const waiting = buildStory(load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A안과 B안 중?' }] }))).turns[0];
  assert.equal(waiting.state, 'waiting');
});

test('compaction leaves a marker phase and an interrupt marks the turn', () => {
  const f = fake().prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).compact({ preTokens: 170000 }).tool('Read', { file_path: `${P}b.js` }, { text: 'x' });
  f.raw({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } });
  f.prompt('다시').end('ok');
  const { turns } = buildStory(load(f));
  assert.deepEqual(turns[0].phases.map((p) => p.src), ['auto', 'compact', 'auto']);
  assert.equal(turns[0].phases[1].preTokens, 170000);
  assert.equal(turns[0].state, 'interrupted');
});

test('activity before any human prompt lands in a continuation turn', () => {
  const f = fake();
  f.tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).end('이어서 진행했습니다');
  const { turns } = buildStory(load(f));
  assert.deepEqual([turns.length, turns[0].n, turns[0].prompt], [1, 0, null]);
});

test('a subagent transcript is one turn opened by its brief', () => {
  const parent = fake().prompt('go').agent({ type: 'Explore', description: '탐색', prompt: '결제 코드를 찾아라', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }).end('찾음') });
  const sub = fake({ id: parent.id, agentId: parent.agents[0].agentId });
  sub.records = parent.agents[0].records;
  const { turns } = buildStory(load(sub));
  assert.deepEqual([turns.length, turns[0].prompt, turns[0].final.text], [1, '결제 코드를 찾아라', '찾음']);
});

test('each step lists its tool calls so a person can drill down without another request', () => {
  const f = fake().prompt('go').tool('Read', { file_path: `${P}a.js` }, { text: 'x' }).tool('Read', { file_path: `${P}b.js` }, { error: 'File does not exist.' }).end('끝');
  const [step] = buildStory(load(f)).turns[0].phases[0].steps;
  assert.deepEqual(step.items.map((i) => [i.name, i.label, i.err, i.l]), [['Read', 'a.js', false, 1], ['Read', 'b.js', true, 3]]);
  assert.equal(step.items[1].head, 'File does not exist.');
});

test('a task update issued alongside other tools still titles the phase those tools belong to', () => {
  const f = fake().prompt('go').tool('TaskCreate', { subject: '파서 작성', description: 'd', activeForm: '파서 작성 중' }, { text: 'Task #1 created successfully' });
  // Parallel calls: both tool_use records are written before either result.
  const a = f.toolId(); const b = f.toolId();
  f.block({ type: 'tool_use', id: a, name: 'TaskUpdate', input: { taskId: '1', status: 'in_progress' } }, 'tool_use');
  f.block({ type: 'tool_use', id: b, name: 'Write', input: { file_path: `${P}parser.js`, content: 'x' } }, 'tool_use');
  for (const id of [b, a]) { const r = f.base('user'); r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }; f.records.push(r); }
  f.openMsg = null;
  f.end('끝');
  const [turn] = buildStory(load(f)).turns;
  assert.deepEqual(turn.phases.map((p) => [p.title, p.src, p.steps.map((s) => s.cls)]), [['파서 작성 중', 'task', ['edit']]]);
});

test('a message typed mid-turn shows up inside the turn it interrupted', () => {
  const f = fake().prompt('importer를 만들어줘').tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: 'CSV만 지원하면 돼', origin: { kind: 'human' } } });
  f.tool('Write', { file_path: `${P}importer.js`, content: 'x' }).end('끝');
  const { turns } = buildStory(load(f));
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].phases.map((p) => [p.src, p.title]), [['auto', null], ['steer', 'CSV만 지원하면 돼']]);
});

// A turn-end prompt the human queued reaches the session through a Stop hook: the transcript holds a
// `hook_blocking_error` attachment and an isMeta user record "Stop hook feedback: …" carrying the marker
// (GROUND-TRUTH §2/§3, the judge's chain run). session.js hands story one event per continuation (contract C1):
// { k: 'D', l, t, hook, directives: [{ id, text }] }.
const continued = (directives, hook = 'Stop') => {
  const f = fake().prompt('결제 모듈을 고쳐줘').say('고칩니다.').tool('Edit', { file_path: `${P}pay.js`, old_string: 'a', new_string: 'b' }).end('ALPHA');
  const head = f.records.length;
  f.say('반올림을 바꿉니다.').tool('Edit', { file_path: `${P}ledger.js`, old_string: 'a', new_string: 'b' }).end('BRAVO');
  const s = createSession({ id: f.id, file: 'mem.jsonl', project: 'mem' });
  f.records.forEach((r, i) => {
    if (i === head) s.events.push({ k: 'D', l: head - 0.5, t: s.lastTs, hook, directives });
    ingestLine(s, JSON.stringify(r), i);
  });
  return buildStory(s);
};

test('a directive delivered at a turn end opens a phase in the human\'s words inside the turn it continued', () => {
  const { turns } = continued([{ id: 'd1', text: '반올림은 원 단위 버림으로 해\n세금은 따로' }]);
  assert.equal(turns.length, 1, 'still the turn the human opened');
  const [turn] = turns;
  // As after a steer, what the model says next is its answer to the human's words: the phase's note, its work under it.
  assert.deepEqual(turn.phases.map((p) => [p.src, p.title, p.note]), [['narration', '고칩니다.', null], ['report', 'ALPHA', null], ['directive', '반올림은 원 단위 버림으로 해', '반올림을 바꿉니다.']]);
  assert.deepEqual([turn.phases[2].text, turn.phases[2].directives, turn.phases[2].hook, turn.phases[2].steps.map((st) => st.cls)], ['반올림은 원 단위 버림으로 해\n세금은 따로', ['d1'], 'Stop', ['edit']]);
  assert.equal(turn.final.text, 'BRAVO');
});

test('a directive a Stop hook handed over files what the turn said last as its report, words beside a call that only keeps the task list too, for that turn had ended; one that joined a turn at work files none', () => {
  const said = '고쳤고 테스트도 통과합니다.';
  const listed = () => fake().prompt('go').say(said).tool('TodoWrite', { todos: [{ content: 'a', status: 'completed' }] }, { text: 'ok' });
  const d = [{ id: 'd_1', text: '문서도 고쳐줘' }];
  const phases = (f) => { const { turns } = buildStory(load(f)); return [turns.length, turns[0].final, turns[0].phases.map((p) => [p.src, p.title, p.text])]; };
  const handed = ['directive', '문서도 고쳐줘', '문서도 고쳐줘'];
  assert.deepEqual(phases(endWithNoText(endWithNoText(listed()).stopFeedback(d[0].id, d[0].text))), [1, null, [['report', said, said], handed]]);
  assert.deepEqual(phases(endWithNoText(listed().directivesIn(d))), [1, null, [handed]]);
});

test('a continuation that hands over two directives opens a phase for each, in order; the answer belongs to the last', () => {
  const { turns: [turn] } = continued([{ id: 'd1', text: '[centaur:directive:d1] 테스트도 같이 돌려줘' }, { id: 'd2', text: '문서도 고쳐줘\n README만' }]);
  assert.deepEqual(turn.phases.slice(2).map((p) => [p.src, p.title, p.text, p.directives, p.note]), [
    ['directive', '테스트도 같이 돌려줘', '테스트도 같이 돌려줘', ['d1'], null],
    ['directive', '문서도 고쳐줘', '문서도 고쳐줘\n README만', ['d2'], '반올림을 바꿉니다.'],
  ]);
  // A continuation that names no directive still keeps the earlier report a report.
  const { turns: [bare] } = continued([]);
  assert.deepEqual(bare.phases.map((p) => p.src), ['narration', 'report', 'narration']);
});

test('a steer keeps the human\'s whole text beside its title', () => {
  const f = fake().prompt('importer를 만들어줘').tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: 'CSV만 지원하면 돼.\n엑셀은 나중에', origin: { kind: 'human' } } });
  const steer = buildStory(load(f)).turns[0].phases.find((p) => p.src === 'steer');
  assert.deepEqual([steer.title, steer.text], ['CSV만 지원하면 돼.', 'CSV만 지원하면 돼.\n엑셀은 나중에']);
});

test('an edit step carries the directory the session was in for its calls, past the items it keeps; a step whose calls were in two has none (R-P12-16)', () => {
  const f = fake({ cwd: '/work/shop' }).prompt('고쳐').say('고칩니다.');
  for (let i = 0; i < 45; i += 1) f.tool('Edit', { file_path: `/work/shop/src/f${i}.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
  f.tool('Bash', { command: 'npm test' }, { text: 'ok' });
  f.cwd = '/work/shop/pkg';
  f.say('옮겼습니다.');
  f.tool('Write', { file_path: '/work/shop/pkg/y.js', content: 'x' }, { text: 'ok' });
  f.say('하나 더.');
  f.tool('Edit', { file_path: '/work/shop/pkg/z.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
  f.cwd = '/work/other';
  f.tool('Edit', { file_path: '/work/other/w.js', old_string: 'a', new_string: 'b' }, { text: 'ok' });
  f.end('끝.');
  const steps = buildStory(load(f)).turns[0].phases.flatMap((p) => p.steps);
  const edits = steps.filter((s) => s.cls === 'edit');
  assert.deepEqual(edits.map((s) => [s.count, s.items.length, s.itemsMore, s.cwd]), [[45, 40, 5, '/work/shop'], [1, 1, 0, '/work/shop/pkg'], [2, 2, 0, null]]);
  assert.deepEqual(edits[2].items.map((i) => i.cwd), ['/work/shop/pkg', '/work/other'], 'each kept item still has its own');
  assert.ok(steps.filter((s) => s.cls !== 'edit').every((s) => !Object.hasOwn(s, 'cwd')), 'only an edit step carries one');
});

test('the items of the tools a human answers carry their tool call\'s id, so the ledger ties a question or a plan to the tower\'s answer (D91); no other item does', () => {
  const f = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' })
    .tool('AskUserQuestion', { questions: [{ question: 'A or B?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }, { text: 'A' })
    .tool('Bash', { command: 'npm test' }, { text: 'ok' })
    .pending('ExitPlanMode', { plan: '1. do it' });
  const uses = f.records.flatMap((r) => r.message?.content ?? []).filter((b) => b?.type === 'tool_use');
  const items = buildStory(load(f)).turns.flatMap((t) => t.phases.flatMap((p) => p.steps.flatMap((st) => st.items)));
  const byName = Object.fromEntries(items.map((it) => [it.name, it]));
  assert.equal(byName.AskUserQuestion.id, uses.find((b) => b.name === 'AskUserQuestion').id);
  assert.equal(byName.ExitPlanMode.id, uses.find((b) => b.name === 'ExitPlanMode').id, 'a plan still waiting too');
  for (const name of ['Read', 'Bash']) assert.equal(Object.hasOwn(byName[name], 'id'), false, `${name}: no id, so a session without questions keeps its bytes`);
});

// ── a turn the tower woke (D93) ─────────────────────────────────────────────────────────────────────────────────────
// A wake waiter hands Claude the human's directives as a system reminder that begins with WAKE_HEADER (src/core/wake.js
// wakeText). Which record carries it into the transcript has not been measured (design-wake §1.2): these fixtures put it
// in a plain user record with no origin, which normalize reads as a prompt — an assumption (추정), not a measured form.
// The story knows it by its words alone (W4 seam I6: the canonical record's text begins with WAKE_HEADER) and tells it as
// a turn the tower woke (wake 'tower'), never as the human's prompt (design-wake §6.3(3)): each directive it carries is a
// phase in the human's words, as a Stop hook's are.
const woke = (items, ack = null) => wakeText(items, ack);

test('a wake\'s reminder opens a turn the tower woke, not a human prompt; each directive it hands over is a phase in the human\'s words', () => {
  const f = fake().prompt('결제 모듈을 고쳐줘').say('고칩니다.').tool('Edit', { file_path: `${P}pay.js`, old_string: 'a', new_string: 'b' }).end('ALPHA');
  f.promptRaw(woke([{ id: 'd1', text: '반올림은 원 단위 버림으로 해\n세금은 따로' }, { id: 'd2', text: '테스트도 돌려줘' }], 'question'));
  f.say('반올림을 바꿉니다.').tool('Edit', { file_path: `${P}ledger.js`, old_string: 'a', new_string: 'b' }).end('BRAVO');
  const { turns } = buildStory(load(f));
  assert.equal(turns.length, 2, 'the wake starts a turn of its own, as any wake does');
  const [, wake] = turns;
  assert.deepEqual([wake.human, wake.wake, wake.prompt, wake.slash], [false, 'tower', 'woken by the tower', false]);
  assert.ok(!String(wake.prompt).includes(WAKE_HEADER), 'the frame is never the turn\'s words');
  assert.deepEqual(wake.phases.map((p) => [p.src, p.title, p.text, p.directives, p.hook]), [
    ['directive', '반올림은 원 단위 버림으로 해', '반올림은 원 단위 버림으로 해\n세금은 따로', ['d1'], 'Wake'],
    ['directive', '테스트도 돌려줘', '테스트도 돌려줘', ['d2'], 'Wake'],
  ]);
  // What the model says next answers the last of them, as after a Stop hook's directives.
  assert.equal(wake.phases[1].note, '반올림을 바꿉니다.');
  assert.equal(wake.final.text, 'BRAVO');
  assert.equal(wakeKeyOf(wake), 'tower');
});

test('a wake longer than the text a prompt keeps still hands over every directive it carried, each in full (WAKE_BUDGET past TEXT_KEEP)', () => {
  const long = '가'.repeat(3_600);
  const f = fake().prompt('go').end('ALPHA');
  f.promptRaw(woke([{ id: 'd1', text: long }, { id: 'd2', text: '테스트도 돌려줘' }]));
  f.end('BRAVO');
  const { turns } = buildStory(load(f));
  assert.deepEqual(turns[1].phases.map((p) => p.directives), [['d1'], ['d2']]);
  assert.equal(turns[1].phases[0].text, long);
  assert.equal(turns[1].phases[1].text, '테스트도 돌려줘');
});

test('a wake\'s reminder is known by its first words only: a human prompt that quotes the header is the human\'s, and a wake with no directive is still the tower\'s turn', () => {
  const f = fake().prompt('go').end('ALPHA')
    .prompt(`이 문구가 뭐야? ${WAKE_HEADER}this session had finished`).end('BRAVO')
    .promptRaw(`${WAKE_HEADER}this session had finished its turn and was waiting for input.`).end('CHARLIE');
  const { turns } = buildStory(load(f));
  assert.deepEqual(turns.map((t) => [t.human, t.wake]), [[true, null], [true, null], [false, 'tower']]);
  assert.deepEqual(turns[2].phases.map((p) => p.src), [], 'no marker: no directive phase, and no stand-in for one');
});

test('a wake\'s reminder that arrives while a turn runs is filed in that turn, in the human\'s words: it opens nothing', () => {
  const f = fake().prompt('importer를 만들어줘').tool('Read', { file_path: `${P}a.js` }, { text: 'x' });
  f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: woke([{ id: 'd9', text: 'CSV만 지원하면 돼' }]), origin: { kind: 'hook' } } });
  f.tool('Write', { file_path: `${P}importer.js`, content: 'x' }).end('끝');
  const { turns } = buildStory(load(f));
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].phases.map((p) => [p.src, p.title, p.directives ?? null]), [['auto', null, null], ['directive', 'CSV만 지원하면 돼', ['d9']]]);
});

test('a wake event the session model names \'tower\' keeps that kind: it is not any notification\'s (other)', () => {
  const f = fake().prompt('go').end('ALPHA');
  const s = load(f);
  s.events.push({ k: 'W', l: 99, t: s.lastTs, wake: 'tower', status: null });
  const { turns } = buildStory(s);
  assert.deepEqual([turns[1].wake, turns[1].human, turns[1].prompt], ['tower', false, 'woken by the tower']);
  assert.equal(wakeKeyOf({ wake: 'tower' }), 'tower');
  assert.equal(wakeKeyOf({ wake: 'nobody-knows' }), 'other');
});

test('isWakeText: a text that begins with WAKE_HEADER, and nothing else', () => {
  assert.equal(isWakeText(woke([{ id: 'd1', text: 'x' }])), true);
  assert.equal(isWakeText(`${WAKE_HEADER}`), true);
  for (const x of [` ${WAKE_HEADER}x`, `\n${WAKE_HEADER}x`, '[Centaur Tower] The human left this for you.', 'go', '', null, undefined, 42, {}]) assert.equal(isWakeText(x), false, JSON.stringify(x));
});

test('a wake\'s directive ends where a framing paragraph of the tower\'s begins: what follows it is the tower speaking, not the human', () => {
  const tail = '\n\n[Centaur Tower] Reminder of what this session is for (pinned):\n\n결제 모듈 정리\n\nCheck that the current work still serves it.';
  const f = fake().prompt('go').end('ALPHA');
  f.promptRaw(`${woke([{ id: 'd1', text: '첫 지시' }, { id: 'd2', text: '둘째 지시\n둘째 줄' }])}${tail}`).end('BRAVO');
  const { turns } = buildStory(load(f));
  assert.deepEqual(turns[1].phases.map((p) => [p.directives, p.text]), [[['d1'], '첫 지시'], [['d2'], '둘째 지시\n둘째 줄']]);
  assert.ok(turns[1].phases.every((p) => !String(p.text).includes('[Centaur Tower]')), 'no phase holds the tower\'s words');
  // A paragraph of the tower's between two directives ends the first one only.
  const g = fake().prompt('go').end('ALPHA');
  g.promptRaw(`${WAKE_HEADER}x\n\n[centaur:directive:d3]\n셋째\n\n[Centaur Tower] 관제탑의 말\n\n[centaur:directive:d4]\n넷째`).end('BRAVO');
  assert.deepEqual(buildStory(load(g)).turns[1].phases.map((p) => [p.directives, p.text]), [[['d3'], '셋째'], [['d4'], '넷째']]);
});

test('a denied call is no error of its turn, phase or step; its item keeps the error and says it was denied', () => {
  const no = { error: "The user doesn't want to proceed with this tool use.", denial: 'user-rejected' };
  const [turn] = buildStory(load(fake().prompt('go').tool('Bash', { command: 'git push' }, no).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' }).tool('mcp__x__send', {}, no).end('끝'))).turns;
  assert.deepEqual([turn.stats.tools, turn.stats.errors, turn.phases.map((p) => p.errors)], [3, 1, [1]]);
  const items = turn.phases[0].steps.flatMap((s) => s.items);
  assert.deepEqual(items.map((it) => [it.name, it.err, it.denied ?? null]), [['Bash', true, true], ['Bash', true, null], ['mcp__x__send', true, true]]);
  assert.ok(!('denied' in items[1]));
  assert.deepEqual(turn.phases[0].steps.map((s) => s.errors), [1, 0], 'the step of the failed test, and the step of the denied call alone');
});

test('a denied Agent call is a tool call of its turn, but no subagent of it', () => {
  const no = { error: "The user doesn't want to proceed with this tool use.", denial: 'user-rejected' };
  const call = { description: 'a', subagent_type: 'Explore', prompt: 'x' };
  const [denied, both, failed] = buildStory(load(fake().prompt('go').tool('Agent', call, no).end('끝')
    .prompt('again').tool('Agent', call, no).tool('Agent', call, { text: 'done' }).end('끝')
    .prompt('once more').tool('Agent', call, { error: "Agent type 'Explore' not found" }).end('끝'))).turns;
  assert.deepEqual([denied, both, failed].map((t) => [t.stats.tools, t.stats.agents]), [[1, 0], [2, 1], [1, 1]]);
});

test('a turn and the words inside it carry the line they were heard at; a final text says it is a limit\'s or an API error\'s', () => {
  const f = fake().prompt('고쳐줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).directivesIn([{ id: 'd1', text: 'README도' }], 'Read').say('네.').rateLimited();
  const [turn] = buildStory(load(f)).turns;
  assert.deepEqual([turn.heard, turn.phases.find((p) => p.src === 'directive').heard, turn.final.limited, turn.final.apiError], [1, 4, true, true]);
  const g = fake().prompt('고쳐줘').end('됐습니다.');
  assert.deepEqual(Object.keys(buildStory(load(g)).turns[0].final), ['line', 'text']);
  assert.ok(!Object.hasOwn(buildStory(load(fake().prompt('고쳐줘'))).turns[0], 'heard'), 'not read yet');
});

test('a message to another session and a workflow run are tool calls of their turn, but no subagent of it: only Agent and Task start one', () => {
  const agents = (name, input) => buildStory(load(fake().prompt('go').tool(name, input, { text: 'ok' }).end('끝'))).turns.map((t) => [t.stats.tools, t.stats.agents]);
  for (const [name, input, n] of [
    ['SendMessage', { to: 'review', message: 'x' }, 0],
    ['Workflow', { script: 'x' }, 0],
    ['Agent', { description: 'a', subagent_type: 'Explore', prompt: 'x' }, 1],
    ['Task', { description: 'a', subagent_type: 'Explore', prompt: 'x' }, 1],
  ]) assert.deepEqual(agents(name, input), [[1, n]], name);
});
