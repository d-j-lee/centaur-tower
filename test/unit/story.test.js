import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';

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
