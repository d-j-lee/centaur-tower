import test from 'node:test';
import assert from 'node:assert/strict';
import { T0, fake, load, endWithNoText } from '../helpers.js';
import { inferStatus, approvalStatus, unfinishedOf } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { contextInfo } from '../../src/core/metrics.js';
import { buildStory } from '../../src/core/story.js';
import { wakeText } from '../../src/core/wake.js';

const MIN = 60_000;
const done = () => load(fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다. 확인 부탁드립니다.'));
const running = () => load(fake().prompt('go').pending('Bash', { command: 'npm run build' }));
const at = (s, ms) => s.lastTs + ms;

test('a pending question means the human is needed, whatever else is known', () => {
  const s = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  const st = inferStatus(s, { now: at(s, 5 * MIN), registry: { alive: true, status: 'busy' } });
  assert.deepEqual([st.state, st.reason, st.basis], ['needs_you', 'question', 'observed']);
  assert.equal(inferStatus(load(fake().prompt('go').pending('ExitPlanMode', { plan: 'p' })), { now: 0 }).reason, 'plan');
});

test('the live registry is trusted over tail heuristics', () => {
  assert.deepEqual(pick(inferStatus(done(), { now: at(done(), MIN), registry: { alive: true, status: 'busy' } })), ['working', 'busy', 'observed']);
  assert.deepEqual(pick(inferStatus(running(), { now: at(running(), MIN), registry: { alive: true, status: 'waiting', waitingFor: 'permission' } })), ['needs_you', 'waiting', 'observed']);
  assert.deepEqual(pick(inferStatus(done(), { now: at(done(), MIN), registry: { alive: true, status: 'idle' } })), ['your_turn', 'turn_done', 'observed']);
});

test('a permission prompt reported by a hook means the human is needed', () => {
  const s = running();
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), hook: { permissionSince: s.lastTs + 1000 } })), ['needs_you', 'permission', 'observed']);
});

test('once the registry says the session is busy again, an old permission flag is not believed — but only if the registry moved after the prompt opened', () => {
  const s = running();
  const asked = s.lastTs + 1000;
  const st = (registry) => inferStatus(s, { now: at(s, 9 * MIN), hook: { permissionSince: asked }, registry: { alive: true, ...registry }, registryKnown: true });
  // The registry file is rewritten only when its status changes: written after the prompt, it knows the prompt was answered.
  assert.deepEqual(pick(st({ status: 'busy', updatedAt: asked + 1 })), ['working', 'busy', 'observed']);
  assert.deepEqual(pick(st({ status: 'idle', updatedAt: asked + 1 })), ['your_turn', 'turn_done', 'observed']);
  // Written before the prompt (or at the same instant, or with no time at all), "busy" is older news than the prompt.
  for (const updatedAt of [asked - 60_000, asked, undefined]) {
    assert.deepEqual(pick(st({ status: 'busy', updatedAt })), ['needs_you', 'permission', 'observed'], `busy, registry written at ${updatedAt}`);
    assert.deepEqual(pick(st({ status: 'idle', updatedAt })), ['needs_you', 'permission', 'observed'], `idle, registry written at ${updatedAt}`);
  }
  assert.equal(st({ status: 'busy', updatedAt: asked - 60_000 }).since, asked);
});

test('without a registry, a fresh open tail is working and a finished turn is yours', () => {
  const r = running();
  assert.deepEqual(pick(inferStatus(r, { now: at(r, 30_000) })), ['working', 'recent_activity', 'inferred']);
  const d = done();
  assert.deepEqual(pick(inferStatus(d, { now: at(d, 30 * MIN) })), ['your_turn', 'turn_done', 'inferred']);
});

test('a tool call that never returned is flagged as possibly blocked when liveness is unknown', () => {
  const r = running();
  assert.deepEqual(pick(inferStatus(r, { now: at(r, 20 * MIN) })), ['needs_you', 'maybe_blocked', 'inferred']);
});

test('an open tail whose process is known to be gone is an interrupted, idle session', () => {
  const r = running();
  assert.deepEqual(pick(inferStatus(r, { now: at(r, 20 * MIN), registryKnown: true, registry: null })), ['idle', 'interrupted', 'observed']);
});

test('a finished turn goes idle once reviewed with no live process, or when it is old', () => {
  const d = done();
  assert.deepEqual(pick(inferStatus(d, { now: at(d, 30 * MIN), seenTs: d.lastTs, registryKnown: true, registry: null })), ['idle', 'reviewed', 'observed']);
  assert.deepEqual(pick(inferStatus(d, { now: at(d, 30 * 60 * MIN) })), ['idle', 'parked', 'inferred']);
});

test('a session nobody asked anything is empty whatever it holds — a slash command of Claude Code\'s own, a compaction, records of the harness — and one that starts midway with a report is not', () => {
  const never = {
    '/model': fake().localCommand('model', 'Set model'), '/clear': fake().localCommand('clear'),
    '/compact': fake().compact({ trigger: 'manual' }), 'meta records': fake().meta('a skill\'s body'),
  };
  for (const [what, f] of Object.entries(never)) {
    const s = load(f);
    assert.ok(s.lastTs > 0, `${what}: its records have times`);
    for (const [where, ctx] of Object.entries({
      'a live process': { registry: { alive: true, status: 'idle' }, registryKnown: true }, 'no registry': {}, 'its process gone': { registry: null, registryKnown: true },
    })) {
      const now = at(s, MIN);
      const st = inferStatus(s, { now, ...ctx });
      assert.deepEqual([st.state, st.reason], ['idle', 'empty'], `${what}, ${where}`);
      assert.deepEqual(attentionFor(s, st, { now, seenTs: 0 }).map((a) => a.code), [], `${what}, ${where}: nothing to look at`);
    }
  }
  const midway = load(fake().startsMidway());
  assert.deepEqual(pick(inferStatus(midway, { now: at(midway, MIN), registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'turn_done', 'observed'], 'it left a report');
  const typed = load(fake().localCommand('model', 'Set model').prompt('go').end('했습니다.'));
  assert.equal(inferStatus(typed, { now: at(typed, MIN) }).reason, 'turn_done', 'asked after all');
});

test('context usage is reported against an assumed window that widens when exceeded', () => {
  const s = done();
  s.usage.context = 150_000; s.usage.contextPeak = 150_000;
  assert.deepEqual(contextInfo(s), { tokens: 150_000, window: 200_000, pct: 75, windowInferred: true });
  s.usage.contextPeak = 420_000; s.usage.context = 420_000;
  assert.deepEqual(contextInfo(s), { tokens: 420_000, window: 1_000_000, pct: 42, windowInferred: true });
});

test('attention: a question outranks everything and carries the question text', () => {
  const s = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A안과 B안 중 무엇으로 갈까요?' }] }));
  const sig = attentionFor(s, inferStatus(s, { now: at(s, MIN) }), { now: at(s, MIN) });
  assert.deepEqual([sig[0].code, sig[0].level, sig[0].text], ['question', 3, 'A안과 B안 중 무엇으로 갈까요?']);
});

test('attention: an unseen finished turn asks for review, a seen one does not', () => {
  const s = done();
  const ctx = { now: at(s, MIN) };
  const unseen = attentionFor(s, inferStatus(s, ctx), ctx);
  assert.deepEqual(unseen.map((x) => x.code), ['review']);
  assert.equal(unseen[0].text, '끝났습니다. 확인 부탁드립니다.', 'the review excerpt keeps the whole first line');
  const seen = { ...ctx, seenTs: s.lastTs };
  assert.deepEqual(attentionFor(s, inferStatus(s, seen), seen).map((x) => x.code), []);
});

test('attention: an unseen turn that ended with no text asks for review as any finished turn does, and shows no earlier words as its own', () => {
  const s = load(endWithNoText(fake().prompt('go').end('첫 턴의 보고입니다.').prompt('b').say('봅니다.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' })));
  const ctx = { now: at(s, MIN) };
  const status = inferStatus(s, ctx);
  assert.deepEqual([status.state, status.reason, status.noReport], ['your_turn', 'turn_done', true], 'the turn is still the human\'s');
  assert.deepEqual(attentionFor(s, status, ctx).map((x) => [x.code, x.level, x.text]), [['review', 1, '']]);
  assert.ok(!Object.hasOwn(inferStatus(done(), { now: at(done(), MIN) }), 'noReport'), 'a turn that left a report carries no such key');
});

/** What each step after a first prompt adds; `i` tells the texts of one order apart. */
const STEPS = {
  prompt: (f) => f.prompt('b'), say: (f, i) => f.say(`봅니다 ${i}`), tool: (f) => f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }),
  end: (f, i) => f.end(`끝났습니다 ${i}`), quiet: endWithNoText, wake: (f) => f.wake('task', { taskId: 'w1', status: 'completed' }), local: (f) => f.localCommand('cost', 'x'),
  back: (f) => f.stopFeedback('d_1', '테스트도 돌려 줘'), tasks: (f) => f.tool('TodoWrite', { todos: [{ content: 'a', status: 'in_progress' }] }, { text: 'ok' }),
  // A record that gives no stop reason: only what comes after it says whether the turn went on.
  thought: (f) => { f.openMsg = null; f.block({ type: 'thinking', thinking: '…', signature: 'sig' }, null); return f.tick(500); },
  unsaid: (f, i) => { f.openMsg = null; f.block({ type: 'text', text: `정리했습니다 ${i}` }, null); return f.tick(500); },
  failed: (f, i) => { f.openMsg = null; f.block({ type: 'text', text: `API Error: 529 ${i}` }, 'stop_sequence').isApiErrorMessage = true; f.openMsg = null; return f.tick(500); },
};
/** Every order of up to four of them. */
const ORDERS = [[]];
for (let i = 0; i < ORDERS.length; i += 1) if (ORDERS[i].length < 4) for (const n of Object.keys(STEPS)) ORDERS.push([...ORDERS[i], n]);
const ordered = (order) => { const f = fake().prompt('go'); order.forEach((n, i) => STEPS[n](f, i)); return f; };
/** The status of a session at rest by its registry entry, all of it looked at or none. */
const atRest = (s, seenTs) => inferStatus(s, { now: at(s, 1000), registry: { alive: true, status: 'idle', updatedAt: at(s, 500) }, seenTs });
/** The words a row tells as the report of a finished turn; null where it says the turn left none. */
const rowTells = (s, status) => (status.noReport === true ? null : status.report ?? s.lastText.text);

test('whether a finished turn left a report is said as the story says it, whatever came before its end', () => {
  const seen = { true: 0, false: 0 };
  for (const order of ORDERS) {
    const s = load(ordered(order));
    const status = atRest(s, s.lastTs);
    if (status.reason !== 'turn_done') continue;
    const last = buildStory(s).turns.at(-1);
    assert.equal(rowTells(s, status), last.final?.text ?? null, order.join(' '));
    seen[status.noReport === true] += 1;
    // A turn that is over by its records keeps the report it had once the next prompt opens.
    if (!unfinishedOf(s)) assert.equal(buildStory(load(ordered(order).prompt('다음'))).turns.at(-2).final?.text, last.final?.text, `${order.join(' ')}, then the next prompt`);
  }
  assert.ok(seen.true > 500 && seen.false > 500, JSON.stringify(seen));
});

/**
 * The report a session whose human has looked at nothing still has to tell, by its story: the last turn's own; else the
 * one before the turns nobody typed, back to the first, an API error passed over: that turn left none. A directive a Stop
 * hook handed over opens no turn in the story: the report there is the last thing said before it, as at any turn's end. A
 * turn the human typed ends the search.
 */
function unreadReport(order, turns) {
  const parts = [{ typed: true, steps: [] }];
  order.forEach((n, i) => { if (n === 'prompt' || n === 'wake') parts.push({ typed: n === 'prompt', steps: [] }); else if (!['quiet', 'thought', 'local'].includes(n)) parts.at(-1).steps.push([n, i]); });
  assert.equal(parts.length, turns.length, order.join(' '));
  for (let p = parts.length - 1; p >= 0; p -= 1) {
    if (turns[p].final && (p === parts.length - 1 || !turns[p].final.apiError)) return turns[p].final.text;
    const { typed, steps } = parts[p];
    for (let b = steps.length - 1; b > 0; b -= 1) {
      if (steps[b][0] !== 'back') continue;
      const before = steps.slice(0, b);
      const [name, i] = before.findLast(([n]) => n !== 'tasks') ?? [];
      const words = { say: '봅니다', unsaid: '정리했습니다', ...(before.at(-1)[0] === 'tasks' ? {} : { end: '끝났습니다' }) }[name];
      if (words) return `${words} ${i}`;
    }
    if (typed) return null;
  }
  return null;
}

test('a report nobody has looked at goes on being told through turns nobody typed that left no text; with it looked at, the turn is said to have left none', () => {
  const seen = { own: 0, earlier: 0, none: 0 };
  for (const order of ORDERS) {
    const s = load(ordered(order));
    const status = atRest(s, 0);
    if (status.reason !== 'turn_done') continue;
    const { turns } = buildStory(s);
    const told = unreadReport(order, turns);
    assert.equal(rowTells(s, status), told, order.join(' '));
    seen[turns.at(-1).final ? 'own' : told === null ? 'none' : 'earlier'] += 1;
  }
  assert.ok(seen.own > 500 && seen.earlier > 500 && seen.none > 500, JSON.stringify(seen));
});

test('words said beside a call that only keeps the task list, with nothing said after it, are the turn\'s report once the turn is over; not while its tail is open', () => {
  const said = '고쳤고 테스트도 통과합니다. 배포는 하지 않았습니다.';
  const listed = () => fake().prompt('고쳐 줘').say(said).tool('TodoWrite', { todos: [{ content: 'a', status: 'completed' }] }, { text: 'ok' });
  for (const seenTs of [0, Infinity]) {
    const over = load(endWithNoText(listed()));
    const status = atRest(over, seenTs);
    assert.deepEqual([status.reason, status.noReport, status.report], ['turn_done', undefined, undefined], `looked at up to ${seenTs}`);
    if (!seenTs) assert.equal(attentionFor(over, status, { now: at(over, 1000), seenTs })[0].text, said);
    // The model has the call's result and has not answered: words to go on, whoever says the session is idle.
    const open = load(listed());
    assert.equal(atRest(open, seenTs).noReport, true, `looked at up to ${seenTs}: the turn is not over by its records`);
  }
});

const REPORT = '옮겼습니다. 옛 표를 지울까요?';
const reported = () => fake().prompt('DB 옮겨 줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end(REPORT).tick(MIN);
/** What a row says of `f` at rest with everything up to `seenTs` looked at: the review signal's text, and `none` where the turn is said to have left no report. */
const review = (f, seenTs = 0) => {
  const s = load(f);
  const ctx = { now: at(s, 1000), registry: { alive: true, status: 'idle', updatedAt: at(s, 500) }, registryKnown: true, seenTs };
  const status = inferStatus(s, ctx);
  assert.deepEqual([status.state, status.reason], ['your_turn', 'turn_done']);
  return [status.noReport === true ? 'none' : 'report', attentionFor(s, status, ctx).find((a) => a.code === 'review')?.text];
};

test('an unread report is told on through any number of wakes that said nothing, with or without calls in them, and a tower\'s directive; not past what the human typed', () => {
  const task = (f) => f.wake('task', { taskId: 'w1', status: 'completed' });
  const read = (f) => f.tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'x' });
  // The tower's own wake (D93): the reminder that opens a turn, and one that comes while a turn is open.
  const words = wakeText([{ id: 'd_1', text: '테스트도 돌려 줘' }]);
  const joined = (f) => f.raw({ type: 'attachment', timestamp: new Date(f.clock).toISOString(), attachment: { type: 'queued_command', prompt: words, origin: { kind: 'hook' } } }).tick(100);
  const through = {
    'one background task done': (f) => endWithNoText(task(f)),
    'three of them in a row': (f) => endWithNoText(task(endWithNoText(task(endWithNoText(task(f)))))),
    'a call in it': (f) => endWithNoText(read(task(f))),
    'words said to go on, then a call': (f) => endWithNoText(read(task(f).say('결과를 봅니다.'))),
    'a schedule, then a message from elsewhere': (f) => endWithNoText(endWithNoText(f.wake('schedule')).wake('remote')),
    'a directive a Stop hook handed over': (f) => endWithNoText(read(f.stopFeedback('d_1', '테스트도 돌려 줘'))),
    'a directive, then a wake': (f) => endWithNoText(task(endWithNoText(f.stopFeedback('d_1', '테스트도 돌려 줘')))),
    'a turn the tower woke': (f) => endWithNoText(read(f.promptRaw(words))),
    'words beside a task list in a wake\'s turn, which a directive of the tower then sent on': (f) => endWithNoText(joined(STEPS.tasks(task(f).say('목록을 정리합니다.')))),
    'an API error, then a wake': (f) => endWithNoText(task(STEPS.failed(task(f), 0))),
    'a usage limit, then a wake': (f) => endWithNoText(task(task(f).rateLimited())),
    'a compaction': (f) => endWithNoText(task(f.compact())),
    'a command of Claude Code\'s own': (f) => endWithNoText(task(f.localCommand('cost', 'x'))),
  };
  for (const [what, go] of Object.entries(through)) {
    const f = go(reported());
    const s = load(f);
    const reportTs = s.events.find((ev) => ev.k === 'A').t;
    assert.deepEqual(review(f), ['report', REPORT], what);
    assert.deepEqual(review(f, reportTs - 1), ['report', REPORT], `${what}: looked at before the report came`);
    assert.deepEqual(review(f, reportTs), ['none', ''], `${what}: the report was looked at, the turns after it were not`);
    assert.deepEqual(review(f, s.lastTs), ['none', undefined], `${what}: all of it was looked at`);
  }
  const typed = {
    'a prompt': (f) => endWithNoText(f.prompt('확인만')),
    'a prompt, then a wake': (f) => endWithNoText(task(endWithNoText(f.prompt('확인만')))),
    'a message typed into the wake\'s turn': (f) => { const w = read(task(f)); const a = w.base('attachment'); a.attachment = { type: 'queued_command', prompt: '하나 더', origin: { kind: 'human' } }; w.records.push(a); return endWithNoText(w.tick(100)); },
  };
  for (const [what, go] of Object.entries(typed)) assert.deepEqual(review(go(reported())), ['none', ''], what);
});

test('what a turn said last beside a call that only keeps the task list is its report once a Stop hook hands a directive over, for that turn had ended; not where the directive joined a turn at work', () => {
  const said = '고쳤고 테스트도 통과합니다. 배포할까요?';
  const listed = (f) => STEPS.tasks(f.wake('task', { taskId: 'w1', status: 'completed' }).say(said));
  const d = [{ id: 'd_1', text: '테스트도 돌려 줘' }];
  for (const attachment of [true, false]) {
    const f = endWithNoText(endWithNoText(listed(reported())).stopFeedback(d[0].id, d[0].text, { attachment }));
    const s = load(f);
    assert.deepEqual(review(f), ['report', said], `the newest, the hand-over told in ${attachment ? 'both records' : 'the one'}`);
    assert.deepEqual(review(f, s.events.filter((ev) => ev.k === 'A')[1].t), ['none', ''], 'looked at, the one before it is not dug up');
  }
  assert.deepEqual(review(endWithNoText(listed(reported()).directivesIn(d))), ['report', REPORT], 'handed over at a tool call');
});

test('the text of an API error an earlier turn died on is no report: a wake that said nothing after it leaves the turn said to have left none; the last turn\'s own stays its status', () => {
  const task = (f) => f.wake('task', { taskId: 'w1', status: 'completed' });
  for (const [reason, die] of Object.entries({ turn_failed: (f) => STEPS.failed(f, 0), rate_limited: (f) => f.rateLimited() })) {
    const f = die(fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }));
    assert.equal(atRest(load(f), 0).reason, reason);
    assert.deepEqual(review(endWithNoText(task(f))), ['none', ''], reason);
  }
});

test('words the human cut a turn at are no report for a wake after it to leave unread; the report before them is', () => {
  const cut = (f) => f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } });
  const wake = (f) => f.wake('task', { taskId: 'w1', status: 'completed' });
  const cases = {
    'said to go on': (f) => f.say('원장부터 읽습니다.'),
    'cut as they were written': (f) => { f.openMsg = null; f.block({ type: 'text', text: '원장부터' }, null); return f.tick(500); },
  };
  for (const [what, words] of Object.entries(cases)) {
    assert.deepEqual(review(endWithNoText(wake(cut(words(fake().prompt('원장 정리해')))))), ['none', ''], what);
    assert.deepEqual(review(endWithNoText(wake(cut(words(wake(reported())))))), ['report', REPORT], `${what}, in a wake's turn after a report`);
  }
});

test('a report read past a wake is the newest one: what a later turn nobody typed did report takes its place', () => {
  const wake = (f) => f.wake('task', { taskId: 'w1', status: 'completed' });
  const f = endWithNoText(wake(wake(reported()).end('빌드가 끝났습니다.')));
  assert.deepEqual(review(f), ['report', '빌드가 끝났습니다.']);
  const s = load(f);
  const [, later] = s.events.filter((ev) => ev.k === 'A');
  assert.deepEqual(review(f, later.t), ['none', ''], 'the newest one looked at, the one before it is not dug up');
});

test('a turn whose closing text may still come is not said to have left none: what came before it, not the end, is what the records show', () => {
  const again = () => fake().prompt('go').end('첫 턴의 보고입니다.');
  const steer = (f) => { const a = f.base('attachment'); a.attachment = { type: 'queued_command', prompt: '하나 더', origin: { kind: 'human' } }; f.records.push(a); return f.tick(100); };
  const thought = (f, stop) => { f.openMsg = null; f.block({ type: 'thinking', thinking: '…', signature: 'sig' }, stop); return f.tick(100); };
  const read = (f) => f.tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  const waits = {
    'a prompt': again().prompt('b'), 'a wake': again().wake('task', { taskId: 'w1', status: 'completed' }), 'a tool result': read(again().prompt('b')), 'words said to go on': again().prompt('b').say('봅니다.'),
    'a message with no stop reason yet': thought(again().prompt('b'), null), 'a message typed after the report': steer(again()), 'a directive a Stop hook handed over': again().stopFeedback('d_1', '테스트도'),
  };
  /** When the first turn's report, which was looked at, was written: nothing earlier is left to tell. */
  const readTs = (s) => s.events.find((ev) => ev.k === 'A').t;
  for (const [what, f] of Object.entries(waits)) {
    const s = load(f);
    /** A finished turn's `noReport`, else what the session is read as. */
    const reading = (ctx) => { const status = inferStatus(s, { now: at(s, 300), seenTs: readTs(s), ...ctx }); return status.reason === 'turn_done' ? status.noReport : status.reason; };
    const idle = (updatedAt) => ({ registry: { alive: true, status: 'idle', updatedAt } });
    for (const before of [5000, 1, 0]) assert.equal(reading(idle(s.lastTs - before)), undefined, `${what}: the entry still says idle from ${before} ms before it`);
    assert.equal(reading(idle(null)), undefined, `${what}: the entry does not say since when it is idle`);
    assert.equal(reading(idle(s.lastTs + 100)), true, `${what}: idle since, the turn is over`);
    const ctx = { now: at(s, 300), ...idle(s.lastTs - 5000) };
    assert.equal(attentionFor(s, inferStatus(s, ctx), ctx)[0].text, s.lastText.text, `${what}: the words last said are shown, as they were before it`);
  }
  const alone = (what, ctx = {}) => { const s = load(waits[what]); const status = inferStatus(s, { now: at(s, 300), seenTs: readTs(s), ...ctx }); return [status.reason, status.noReport]; };
  for (const what of ['a message with no stop reason yet', 'a message typed after the report', 'a directive a Stop hook handed over']) {
    assert.deepEqual(alone(what), ['turn_done', undefined], `${what}: no registry says anything`);
    assert.deepEqual(alone(what, { registryKnown: true }), ['turn_done', true], `${what}: its process is gone, so nothing more comes`);
  }
  // Its message is finished and held no text: another record of the same message may be a moment away, and nothing in the records says so.
  const over = load(thought(again().prompt('b'), 'end_turn'));
  assert.equal(inferStatus(over, { now: at(over, 300) }).noReport, true);
  // A local command typed after a turn with no text is no message to the model: nothing answers it, and the turn stays over.
  const asked = load(thought(again().prompt('b'), 'end_turn').localCommand('cost', 'x'));
  for (const ctx of [{}, { registry: { alive: true, status: 'idle', updatedAt: asked.last.ts } }]) assert.equal(inferStatus(asked, { now: at(asked, 300), ...ctx }).noReport, true);
  // What Claude Code writes about a turn after it, later than the entry's idle, is no part of the turn.
  const f = read(again().prompt('b'));
  const ended = f.clock;
  f.tick(200).records.push({ ...f.base('system'), subtype: 'turn_duration' });
  const s = load(f);
  assert.equal(inferStatus(s, { now: at(s, 300), registry: { alive: true, status: 'idle', updatedAt: ended } }).noReport, true);
});

test('a compaction after a report leaves it the turn\'s report; after a turn with no text it makes none, nor does a transcript that starts at such an end', () => {
  const noReport = (f) => { const s = load(f); return inferStatus(s, { now: at(s, 1000) }).noReport; };
  assert.equal(noReport(fake().prompt('go').end('끝났습니다.').compact()), undefined);
  assert.equal(noReport(endWithNoText(fake().prompt('go').end('끝났습니다.').prompt('b')).compact()), true);
  assert.equal(noReport(endWithNoText(fake())), true);
});

test('attention: three failures in a row on a live session is an error loop', () => {
  const f = fake().prompt('go');
  for (let i = 0; i < 3; i += 1) f.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' });
  f.pending('Bash', { command: 'npm test' });
  const s = load(f);
  const ctx = { now: at(s, 10_000) };
  assert.ok(attentionFor(s, inferStatus(s, ctx), ctx).some((x) => x.code === 'error_loop' && x.level === 2));
});

test('attention: high context is flagged on live sessions only', () => {
  const s = running();
  s.usage.context = 170_000; s.usage.contextPeak = 170_000;
  const ctx = { now: at(s, 10_000) };
  assert.ok(attentionFor(s, inferStatus(s, ctx), ctx).some((x) => x.code === 'context_high' && x.level === 1));
  const old = { now: at(s, 40 * 60 * MIN), registryKnown: true, registry: null };
  assert.ok(!attentionFor(s, inferStatus(s, old), old).some((x) => x.code === 'context_high'));
});

test('attention: finished work with edits but no check is marked unverified', () => {
  const s = load(fake().prompt('go').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }).end('수정했습니다'));
  const ctx = { now: at(s, MIN) };
  assert.deepEqual(attentionFor(s, inferStatus(s, ctx), ctx).map((x) => x.code), ['review', 'unverified']);
});

test('a question nobody can answer any more is not waiting for you', () => {
  const s = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 20 * 24 * 60 * MIN), registryKnown: true, registry: null })), ['idle', 'interrupted', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 20 * 24 * 60 * MIN) })), ['idle', 'abandoned', 'inferred']);
});

test('an idle process is your turn even if the transcript tail looks open', () => {
  const s = running();
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 3 * 60 * MIN), registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'turn_done', 'observed']);
});

test('a finished turn with background agents still running is still working', () => {
  const s = done();
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), backgroundRunning: 1 })), ['working', 'background', 'inferred']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), backgroundRunning: 1, registryKnown: true, registry: null }))[0], 'your_turn');
});

test('a bumped file mtime does not make an old open tail look blocked', () => {
  const s = running();
  const threeDays = 3 * 24 * 60 * MIN;
  assert.deepEqual(pick(inferStatus(s, { now: at(s, threeDays), mtime: s.lastTs + threeDays - MIN })), ['idle', 'abandoned', 'inferred']);
});

test('a turn that died on an API error is flagged above an ordinary report', () => {
  const f = fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
  const s = load(f);
  const ctx = { now: at(s, MIN) };
  const st = inferStatus(s, ctx);
  assert.deepEqual(pick(st), ['your_turn', 'turn_failed', 'inferred']);
  const [top] = attentionFor(s, st, ctx);
  assert.deepEqual([top.code, top.level, top.text], ['turn_failed', 2, 'API Error: 529 Overloaded']);
});

test('attention: a failing check outranks the report that claims success', () => {
  const s = load(fake().prompt('go').tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' }).end('모든 작업을 완료했고 테스트도 통과합니다.'));
  const ctx = { now: at(s, MIN) };
  assert.deepEqual(attentionFor(s, inferStatus(s, ctx), ctx).map((x) => [x.code, x.level]), [['failing', 2], ['review', 1]]);
});

test('context: what another session of the same model used says nothing about this session\'s window', () => {
  const s = done();
  s.usage.context = 190_000; s.usage.contextPeak = 190_000;
  assert.equal(contextInfo(s).pct, 95);
  // Another session may have been given a larger window: this one, at 95% of 200k, must not read 19% of a million.
  assert.deepEqual(contextInfo(s, { modelPeak: 368_000 }), { tokens: 190_000, window: 200_000, pct: 95, windowInferred: true });
});

function pick(st) { return [st.state, st.reason, st.basis]; }

// ── stage 3: a rate limit, a request's own time, headless sessions ────────────────────────────────────────────────────────────
test('a turn the API stopped for a rate limit waits for the limit, not for the human to fix an error', () => {
  const resetsAt = Date.parse('2026-11-30T21:00:00.000Z');
  const s = load(fake().prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).rateLimited('seven_day', resetsAt));
  const st = inferStatus(s, { now: at(s, MIN) });
  assert.deepEqual(st, { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: s.lastTs, until: resetsAt });
  // An idle process says the same; the transcript says why.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'rate_limited', 'observed']);
  // Any other API error is still a failed turn; a turn that went through after the limit is an ordinary one.
  const f = fake().prompt('go');
  f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
  assert.equal(inferStatus(load(f), { now: at(load(f), MIN) }).reason, 'turn_failed');
  const later = load(fake().prompt('go').rateLimited('seven_day', resetsAt).tick(MIN).prompt('again').end('done'));
  assert.deepEqual(pick(inferStatus(later, { now: at(later, MIN) })), ['your_turn', 'turn_done', 'inferred']);
  assert.equal(inferStatus(later, { now: at(later, MIN) }).until, undefined);
});

test('a pending approval waits since the request was made, not since the main transcript last moved (CORE-1)', () => {
  const s = load(fake().prompt('go').agent({ type: 'general-purpose', description: 'work', running: true, build: (sub) => sub.say('working') }));
  const requestedAt = s.lastTs + 90 * MIN;
  const st = inferStatus(s, { now: requestedAt + 1000, approvals: 1, approvalSince: requestedAt });
  assert.deepEqual([st.state, st.reason, st.basis, st.since], ['needs_you', 'approval', 'observed', requestedAt]);
  // A caller that knows no request time keeps the transcript's.
  assert.equal(inferStatus(s, { now: requestedAt, approvals: 1 }).since, s.lastTs);
  assert.equal(inferStatus(s, { now: requestedAt, approvals: 1, approvalSince: 'soon' }).since, s.lastTs);
});

test('a claude -p session that finished and whose process is gone rests: nobody sits at it to take a turn', () => {
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().headless().prompt('run the audit').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('Audit done.'));
  assert.equal(s.headless, true);
  assert.deepEqual(inferStatus(s, { now: at(s, MIN), ...gone }), { state: 'idle', reason: 'headless_done', basis: 'observed', since: s.lastTs });
  // While its process runs, or nothing says whether it does, it is an ordinary finished turn.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'turn_done', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN) })), ['your_turn', 'turn_done', 'inferred']);
  // A hook that saw it end says so too.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), hook: { endedAt: s.lastTs } })), ['idle', 'headless_done', 'observed']);
  // Resumed at a terminal afterwards: somebody sits at it.
  const resumed = load(fake().headless().prompt('run the audit').end('Audit done.').headless(false).prompt('now fix what it found').end('Fixed.'));
  assert.deepEqual(pick(inferStatus(resumed, { now: at(resumed, MIN), ...gone })), ['your_turn', 'turn_done', 'observed']);
});

test('a headless session with a pending approval reads needs_you: what waits on the human never rests', () => {
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().headless().prompt('clean up').pending('Bash', { command: 'rm -rf ./build' }));
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), approvals: 1, approvalSince: s.lastTs, ...gone })), ['needs_you', 'approval', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), approvals: 1, approvalSince: s.lastTs, registry: { alive: true, status: 'busy' }, registryKnown: true })), ['needs_you', 'approval', 'observed']);
  // A permission prompt its live process waits on is needs_you as well.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'waiting' }, registryKnown: true })), ['needs_you', 'waiting', 'observed']);
});

test('a claude -p run that failed or hit a rate limit is not done: only a turn that finished cleanly rests', () => {
  const gone = { registryKnown: true, registry: null };
  // Ended on an API error, nobody there: the scripted run failed, and that is the human's to know.
  const f = fake().headless().prompt('nightly audit');
  f.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(f.clock).toISOString(), message: { id: 'e', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 500' }] } });
  const failed = load(f);
  assert.equal(failed.headless, true);
  assert.deepEqual(pick(inferStatus(failed, { now: at(failed, MIN), ...gone })), ['your_turn', 'turn_failed', 'observed']);
  // Stopped by a rate limit: it waits for the limit, and says until when.
  const resetsAt = T0 + 3_600_000;
  const limited = load(fake().headless().prompt('nightly audit').rateLimited('seven_day', resetsAt));
  assert.deepEqual(inferStatus(limited, { now: at(limited, MIN), ...gone }), { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: limited.lastTs, until: resetsAt });
  // After the limit lifted it is still a run that did not finish: the limit lifted, and nobody continued it (D87).
  assert.deepEqual(pick(inferStatus(limited, { now: resetsAt + MIN, ...gone })), ['your_turn', 'limit_lifted', 'observed']);
});

test('a rate limit that has lifted waits no more: the turn it stopped is the human\'s to take up — a lifted limit, not a failed turn (D87)', () => {
  const resetsAt = T0 + 3_600_000;
  const s = load(fake().prompt('go').rateLimited('seven_day', resetsAt));
  assert.equal(inferStatus(s, { now: resetsAt - 1 }).reason, 'rate_limited');
  const lifted = inferStatus(s, { now: resetsAt });
  assert.deepEqual(pick(lifted), ['your_turn', 'limit_lifted', 'inferred']);
  assert.equal(lifted.until, undefined, 'no reset time that has passed is shown');
  assert.deepEqual(pick(inferStatus(s, { now: resetsAt + 4 * 3_600_000, registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'limit_lifted', 'observed']);
  // A stop that does not say when it lifts waits until a later turn says otherwise.
  const unknown = load(fake().prompt('go').rateLimited('seven_day', Number.NaN));
  assert.equal(unknown.rateLimit.resetsAt, null);
  assert.deepEqual([inferStatus(unknown, { now: at(unknown, 4 * 3_600_000) }).reason, inferStatus(unknown, { now: at(unknown, 4 * 3_600_000) }).until], ['rate_limited', null]);
});

test('a rate-limit stop rests 12 hours after its limit lifts, not after its last record: a weekly limit days away stays the human\'s', () => {
  const H = 3_600_000;
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().prompt('go').rateLimited('seven_day', T0 + 72 * H));
  const resetsAt = s.rateLimit.resetsAt;
  const waiting = { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: s.lastTs, until: resetsAt };
  assert.deepEqual(inferStatus(s, { now: at(s, 30 * H) }), waiting);
  assert.deepEqual(inferStatus(s, { now: at(s, 30 * H), ...gone }), waiting, 'with the process gone too');
  assert.deepEqual(inferStatus(s, { now: at(s, 30 * H), hook: { endedAt: s.lastTs + 1 } }), waiting, 'and with the hook having seen it end');
  assert.deepEqual(attentionFor(s, inferStatus(s, { now: at(s, 30 * H) }), { now: at(s, 30 * H) }).map((a) => a.code), ['rate_limited', 'review']);
  // Once it has lifted it is the human's for twelve hours (a lifted limit), then it rests like any other.
  assert.deepEqual(pick(inferStatus(s, { now: resetsAt + H, ...gone })), ['your_turn', 'limit_lifted', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: resetsAt + 12 * H, ...gone })), ['idle', 'parked', 'observed']);
  // A stop that does not say when it lifts rests twelve hours after its record, as any finished turn does.
  const unknown = load(fake().prompt('go').rateLimited('seven_day', Number.NaN));
  assert.deepEqual(pick(inferStatus(unknown, { now: at(unknown, 12 * H) })), ['idle', 'parked', 'inferred']);
});

test('a rate-limit stop whose reset is further off than the longest period a limit covers (a monthly spend limit, 31 days) rests 12 hours after record + 31 days', () => {
  const H = 3_600_000;
  const D = 24 * H;
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().prompt('go').rateLimited('seven_day', T0 + 365 * D));
  const month = s.rateLimit.t + 31 * D;
  assert.equal(inferStatus(s, { now: month + 12 * H - 1, ...gone }).reason, 'rate_limited');
  assert.deepEqual(pick(inferStatus(s, { now: month + 12 * H, ...gone })), ['idle', 'parked', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 100 * D), ...gone })), ['idle', 'parked', 'observed'], 'not still the human\'s a hundred days on');
  // A reset further off than a week, within a month (a monthly spend limit's), is waited for: still the human's after a
  // week and twelve hours, a lifted limit once it lifts, at rest twelve hours after that.
  const later = load(fake().prompt('go').rateLimited('seven_day', T0 + 20 * D));
  const lifts = later.rateLimit.resetsAt;
  assert.deepEqual(inferStatus(later, { now: later.rateLimit.t + 7 * D + 12 * H, ...gone }), { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: later.lastTs, until: lifts });
  assert.deepEqual(pick(inferStatus(later, { now: lifts + H, ...gone })), ['your_turn', 'limit_lifted', 'observed']);
  assert.deepEqual(pick(inferStatus(later, { now: lifts + 12 * H, ...gone })), ['idle', 'parked', 'observed']);
});

test('the bound on a rate-limit stop\'s reset is counted from the stop, not from a later record that leaves the stop the turn\'s end', () => {
  const H = 3_600_000;
  const D = 24 * H;
  const gone = { registryKnown: true, registry: null };
  const s = load(fake().prompt('go').rateLimited('seven_day', T0 + 365 * D).tick(10 * D).prLink(42));
  assert.equal(s.last.kind, 'assistant', 'the stop is still where the turn ended');
  assert.ok(s.lastTs >= s.rateLimit.t + 10 * D, 'a later record moved the last activity on');
  const month = s.rateLimit.t + 31 * D;
  assert.equal(inferStatus(s, { now: month + 12 * H - 1, ...gone }).reason, 'rate_limited');
  assert.deepEqual(pick(inferStatus(s, { now: month + 12 * H, ...gone })), ['idle', 'parked', 'observed']);
});

// ── background work (D37) ────────────────────────────────────────────────────────────────────────────────────────────────────
test('attention: a check that failed in a session that changed nothing is check_failed — below what blocks, above the report', () => {
  const s = load(fake().prompt('테스트만 돌려봐').tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' }).end('3개가 실패합니다.'));
  const st = inferStatus(s, { now: at(s, MIN) });
  assert.deepEqual(attentionFor(s, st, { now: at(s, MIN) }).map((a) => [a.code, a.level]), [['check_failed', 2], ['review', 1]]);
  // Reviewed, it stays: the human has not acted on it yet — the report signal goes.
  assert.deepEqual(attentionFor(s, st, { now: at(s, MIN), seenTs: s.lastTs }).map((a) => a.code), ['check_failed']);
  // While the session works, nothing is told yet.
  assert.deepEqual(attentionFor(s, inferStatus(s, { now: at(s, MIN), backgroundRunning: 1 }), { now: at(s, MIN) }).map((a) => a.code), []);
});

test('delegating: a session at work only through its subagents says so — by its tail and by a busy registry — and nothing else changes (D84)', () => {
  // The main transcript waits on a foreground Agent call; its subagent is still at it.
  const s = load(fake().prompt('리뷰해줘').agent({ type: 'reviewer', description: 'review the diff', running: true, build: (sub) => sub.say('보는 중') }));
  const tail = inferStatus(s, { now: at(s, 30_000) });
  assert.deepEqual([...pick(tail), tail.delegating], ['working', 'recent_activity', 'inferred', true]);
  // Quiet in its own transcript, but its subagent wrote a moment ago: still working, still delegating.
  const quiet = inferStatus(s, { now: at(s, 10 * MIN), agentTs: at(s, 10 * MIN) - 5_000 });
  assert.deepEqual([...pick(quiet), quiet.delegating], ['working', 'recent_activity', 'inferred', true]);
  // A live registry that says busy is the better evidence of the state; what it waits on is still its subagents.
  const busy = inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'busy' } });
  assert.deepEqual([...pick(busy), busy.delegating], ['working', 'busy', 'observed', true]);
  // A shell call open beside the agent: the session is not only delegating.
  const both = load(fake().prompt('go').agent({ type: 'reviewer', description: 'review', running: true, build: (sub) => sub.say('보는 중') }).pending('Bash', { command: 'npm test' }));
  assert.equal(inferStatus(both, { now: at(both, 30_000) }).delegating, undefined);
  assert.equal(inferStatus(both, { now: at(both, MIN), registry: { alive: true, status: 'busy' } }).delegating, undefined);
  // Nothing open, or a shell call only: no flag at all, the status as it always was.
  assert.equal(Object.hasOwn(inferStatus(running(), { now: at(running(), 30_000) }), 'delegating'), false);
  assert.equal(Object.hasOwn(inferStatus(done(), { now: at(done(), MIN), registry: { alive: true, status: 'busy' } }), 'delegating'), false);
  // Its subagent quiet too, past the window: not working any more, so not delegating either.
  const stale = inferStatus(s, { now: at(s, 20 * MIN) });
  assert.deepEqual([stale.state, stale.delegating], ['needs_you', undefined]);
});

// ── an MCP server's input dialog, an interrupted turn (D86) ─────────────────────────────────────────────────────────────
// What the hooks saw comes in as the index folds it (src/store/index.js): hook.elicitSince, the oldest elicitation dialog
// still open; hook.interruptedAt, when Claude Code last reported the main turn interrupted. Built by hand here.
const H = 60 * MIN;
const mcpCall = () => load(fake().prompt('예약 잡아줘').pending('mcp__calendar__book', { title: '회의' }));

test('elicitation: an MCP server waiting on the human\'s input is needs_you · elicitation, observed since the dialog opened', () => {
  const s = mcpCall();
  const since = s.lastTs + 2000;
  const hook = { elicitSince: since };
  assert.deepEqual(inferStatus(s, { now: at(s, MIN), hook }), { state: 'needs_you', reason: 'elicitation', basis: 'observed', since });
  // With a live registry: waiting, or an entry not rewritten since the dialog opened, says nothing against it.
  for (const registry of [{ alive: true, status: 'waiting' }, { alive: true, status: 'busy', updatedAt: since - 1 }, { alive: true, status: 'idle', updatedAt: since }]) {
    assert.deepEqual(inferStatus(s, { now: at(s, MIN), hook, registry, registryKnown: true }), { state: 'needs_you', reason: 'elicitation', basis: 'observed', since }, JSON.stringify(registry));
  }
  // An entry written after it opened knows better: the dialog was answered.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), hook, registry: { alive: true, status: 'busy', updatedAt: since + 1 }, registryKnown: true })), ['working', 'busy', 'observed']);
  // It comes before a permission prompt that is open at the same time.
  assert.equal(inferStatus(s, { now: at(s, MIN), hook: { elicitSince: since, permissionSince: since - 1 } }).reason, 'elicitation');
  // Its process gone, nobody waits: the open tail is an interrupted, idle session as before.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), hook, registryKnown: true, registry: null })), ['idle', 'interrupted', 'observed']);
  // Nothing moved for the blocked threshold with no registry to say: perhaps a session killed with the dialog open.
  assert.deepEqual(pick(inferStatus(s, { now: since + 6 * H, hook })), ['needs_you', 'maybe_blocked', 'inferred']);
  // No dialog open (the index cleared it when the tool finished): as before.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), hook: { elicitSince: null } })), ['working', 'recent_activity', 'inferred']);
});

const escRecord = (f) => f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), message: { role: 'user', content: '[Request interrupted by user]' } });

test('interrupted: a turn the transcript shows interrupted (Esc) is your turn · interrupted, observed — not a report', () => {
  const s = load(escRecord(fake().prompt('리팩터해줘').say('시작합니다.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).tick(2000)));
  assert.equal(s.last.kind, 'interrupt');
  assert.deepEqual(inferStatus(s, { now: at(s, MIN) }), { state: 'your_turn', reason: 'interrupted', basis: 'observed', since: s.lastTs });
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'interrupted', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), registryKnown: true, registry: null })), ['your_turn', 'interrupted', 'observed']);
  // Seen with its process gone it is reviewed, and twelve hours on it rests, as any turn the human has seen.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, MIN), seenTs: s.lastTs, registryKnown: true, registry: null })), ['idle', 'reviewed', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 12 * H) })), ['idle', 'parked', 'inferred']);
  // A new prompt after it is a new turn.
  const again = load(escRecord(fake().prompt('리팩터해줘').tick(2000)).tick(MIN).prompt('다시 해줘').end('했습니다.'));
  assert.deepEqual(pick(inferStatus(again, { now: at(again, MIN) })), ['your_turn', 'turn_done', 'inferred']);
});

test('interrupted: an open tail that Claude Code\'s Interrupt hook reported interrupted after its last record is your turn · interrupted, observed', () => {
  const s = running();
  const interruptedAt = s.lastTs + 3000;
  const hook = { interruptedAt };
  assert.deepEqual(inferStatus(s, { now: at(s, 30_000), hook }), { state: 'your_turn', reason: 'interrupted', basis: 'observed', since: interruptedAt });
  // A registry gone idle says the same; one not rewritten since the interrupt is older news.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 30_000), hook, registry: { alive: true, status: 'idle' }, registryKnown: true })), ['your_turn', 'interrupted', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 30_000), hook, registry: { alive: true, status: 'busy', updatedAt: interruptedAt - 1 }, registryKnown: true })), ['your_turn', 'interrupted', 'observed']);
  // A registry busy since then: the next turn is under way.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 30_000), hook, registry: { alive: true, status: 'busy', updatedAt: interruptedAt + 1 }, registryKnown: true })), ['working', 'busy', 'observed']);
  // A question that was open: interrupted too.
  const q = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  assert.deepEqual(pick(inferStatus(q, { now: at(q, MIN), hook: { interruptedAt: q.lastTs + 1 } })), ['your_turn', 'interrupted', 'observed']);
  // An interrupt older than the last record is over: the session went on.
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 30_000), hook: { interruptedAt: s.lastTs - 1 } })), ['working', 'recent_activity', 'inferred']);
  // Its process gone after the report: still the cut the human made, read as that Esc recorded (D46, D86). The same open
  // tail with no report of a cut is an interrupted, idle session: a process that ended mid-turn, not an Esc.
  assert.deepEqual(inferStatus(s, { now: at(s, 30_000), hook, registryKnown: true, registry: null }), { state: 'your_turn', reason: 'interrupted', basis: 'observed', since: interruptedAt });
  assert.deepEqual(pick(inferStatus(s, { now: at(s, 30_000), registryKnown: true, registry: null })), ['idle', 'interrupted', 'observed']);
  // A finished turn is not made interrupted by a stale report.
  const d = done();
  assert.deepEqual(pick(inferStatus(d, { now: at(d, MIN), hook: { interruptedAt: d.lastTs + 1 } })), ['your_turn', 'turn_done', 'inferred']);
});

test('interrupted: a turn only the Interrupt hook reported cut rests as the same Esc in the transcript does — parked twelve hours after it (D86)', () => {
  const H12 = 12 * H;
  const s = running();
  const interruptedAt = s.lastTs + 3000;
  const hook = { interruptedAt };
  // Seven hours on (past the six after which a quiet open tail is given up on), still the human's turn, as an Esc in the
  // transcript is.
  assert.deepEqual(pick(inferStatus(s, { now: interruptedAt + 7 * H, hook })), ['your_turn', 'interrupted', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: interruptedAt + H12 - 1, hook })), ['your_turn', 'interrupted', 'observed']);
  // Twelve hours after the cut it rests, from the cut, as the transcript's Esc does from its record.
  assert.deepEqual(inferStatus(s, { now: interruptedAt + H12, hook }), { state: 'idle', reason: 'parked', basis: 'inferred', since: interruptedAt });
  assert.deepEqual(pick(inferStatus(s, { now: interruptedAt + 72 * H, hook })), ['idle', 'parked', 'inferred']);
  const esc = load(escRecord(fake().prompt('go').pending('Bash', { command: 'npm run build' }).tick(3000)));
  assert.deepEqual(pick(inferStatus(esc, { now: at(esc, 72 * H) })), ['idle', 'parked', 'inferred'], 'the same Esc recorded in the transcript');
  // A question that was open and cut: the same.
  const q = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  const qCut = q.lastTs + 1;
  assert.deepEqual(pick(inferStatus(q, { now: qCut + 7 * H, hook: { interruptedAt: qCut } })), ['your_turn', 'interrupted', 'observed']);
  assert.deepEqual(pick(inferStatus(q, { now: qCut + H12, hook: { interruptedAt: qCut } })), ['idle', 'parked', 'inferred']);
  // Its process gone: parked from the cut too, observed, as the Esc of a process known gone is; with no report of a cut
  // the open tail of a process that is gone stays interrupted, idle (a crash is not an Esc). A live registry not rewritten
  // since the cut: what it says.
  assert.deepEqual(inferStatus(s, { now: interruptedAt + 72 * H, hook, registryKnown: true, registry: null }), { state: 'idle', reason: 'parked', basis: 'observed', since: interruptedAt });
  assert.deepEqual(pick(inferStatus(s, { now: interruptedAt + 72 * H, registryKnown: true, registry: null })), ['idle', 'interrupted', 'observed']);
  assert.deepEqual(pick(inferStatus(s, { now: interruptedAt + 72 * H, hook, registry: { alive: true, status: 'busy', updatedAt: interruptedAt - 1 }, registryKnown: true })), ['your_turn', 'interrupted', 'observed']);
});

test('interrupted: a cut only the Interrupt hook reported reads as the same cut recorded in the transcript, whatever the live registry says — parked only where none says otherwise (D86, C19)', () => {
  // One cut, two sources: Claude Code's Interrupt report after the open tail's last record, and the transcript's own Esc
  // record at the same instant, which closes the tail. Both are observations of the cut, and the registry is the same in
  // both, so the evidence words come out the same too: they differ only where the sources differ, and in this table the
  // sources differ in nothing but who told of the cut.
  const tails = {
    'a pending question': (f) => f.prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }),
    'a pending Bash call': (f) => f.prompt('go').pending('Bash', { command: 'npm run build' }),
    'a pending Agent call': (f) => f.prompt('go').pending('Agent', { description: 'audit', prompt: 'audit the orders', subagent_type: 'general-purpose' }),
  };
  const contexts = {
    'no registry': () => ({}),
    'no registry, background work open': () => ({ backgroundRunning: 1 }),
    'no registry, a desk approval waiting since just before the cut': (cut) => ({ approvals: 1, approvalSince: cut - 10 }),
    'registry idle, rewritten after the cut': (cut) => ({ registry: { alive: true, status: 'idle', updatedAt: cut + 1 }, registryKnown: true }),
    'registry busy, not rewritten since the cut': (cut) => ({ registry: { alive: true, status: 'busy', updatedAt: cut - 1 }, registryKnown: true }),
    'registry waiting': (cut) => ({ registry: { alive: true, status: 'waiting', updatedAt: cut + 1 }, registryKnown: true }),
    // The process known gone after the cut: it reported its end (SessionEnd), or a registry every entry of which can be
    // checked has none for it. The Interrupt report is Claude Code's own word that the human cut the turn (D46, D86).
    'its process gone: it reported its end after the cut': (cut) => ({ hook: { endedAt: cut + 1000 } }),
    'its process gone: no registry entry where every one can be checked': () => ({ registryKnown: true, registry: null }),
    // Its end reported after the open tail's last record but stamped before the Interrupt report: two hook processes of
    // one exit stamp their own clocks, and SessionEnd may land first. A SessionEnd after the last record with no new
    // SessionStart means the process is gone, whatever the order of the two lines — so the recorded Esc reads it gone too
    // (its end at the cut), and it is told as the end after the cut is, background work open or not.
    'its process gone: it reported its end between the last record and the cut': (cut, last) => ({ hook: { endedAt: last + Math.floor((cut - last) / 2) } }),
    'its process gone between the last record and the cut, background work open': (cut, last) => ({ hook: { endedAt: last + Math.floor((cut - last) / 2) }, backgroundRunning: 1 }),
  };
  // What both read: without a registry the human's turn until twelve hours after the cut, then parked from it — unless
  // background work is still open (at work through it) or a desk approval waits (the human's, since it was asked), at any
  // age; with a live registry what it says, at any age — a busy entry older than the cut says nothing about the turn
  // going on; its process known gone, the human's turn until twelve hours after the cut, then parked from it, observed.
  const want = {
    'no registry': { 7: ['your_turn', 'interrupted', 'observed'], 13: ['idle', 'parked', 'inferred'], 72: ['idle', 'parked', 'inferred'] },
    'no registry, background work open': { 7: ['working', 'background', 'inferred'], 13: ['working', 'background', 'inferred'], 72: ['working', 'background', 'inferred'] },
    'no registry, a desk approval waiting since just before the cut': { 7: ['needs_you', 'approval', 'observed'], 13: ['needs_you', 'approval', 'observed'], 72: ['needs_you', 'approval', 'observed'] },
    'registry idle, rewritten after the cut': { 7: ['your_turn', 'interrupted', 'observed'], 13: ['your_turn', 'interrupted', 'observed'], 72: ['your_turn', 'interrupted', 'observed'] },
    'registry busy, not rewritten since the cut': { 7: ['your_turn', 'interrupted', 'observed'], 13: ['your_turn', 'interrupted', 'observed'], 72: ['your_turn', 'interrupted', 'observed'] },
    'registry waiting': { 7: ['needs_you', 'waiting', 'observed'], 13: ['needs_you', 'waiting', 'observed'], 72: ['needs_you', 'waiting', 'observed'] },
    'its process gone: it reported its end after the cut': { 7: ['your_turn', 'interrupted', 'observed'], 13: ['idle', 'parked', 'observed'], 72: ['idle', 'parked', 'observed'] },
    'its process gone: no registry entry where every one can be checked': { 7: ['your_turn', 'interrupted', 'observed'], 13: ['idle', 'parked', 'observed'], 72: ['idle', 'parked', 'observed'] },
    'its process gone: it reported its end between the last record and the cut': { 7: ['your_turn', 'interrupted', 'observed'], 13: ['idle', 'parked', 'observed'], 72: ['idle', 'parked', 'observed'] },
    'its process gone between the last record and the cut, background work open': { 7: ['your_turn', 'interrupted', 'observed'], 13: ['idle', 'parked', 'observed'], 72: ['idle', 'parked', 'observed'] },
  };
  for (const [tail, build] of Object.entries(tails)) {
    const hookOnly = load(build(fake()));
    const esc = load(escRecord(build(fake()).tick(3000)));
    assert.equal(esc.last.kind, 'interrupt');
    // The hook reports the cut at the instant the record is written, after the open tail's last record.
    const cut = esc.lastTs;
    assert.ok(cut > hookOnly.lastTs);
    for (const [name, ctxOf] of Object.entries(contexts)) {
      for (const hours of [7, 13, 72]) {
        const now = cut + hours * H;
        const ctx = ctxOf(cut, hookOnly.lastTs);
        const reported = inferStatus(hookOnly, { now, ...ctx, hook: { ...ctx.hook, interruptedAt: cut } });
        // The same cut recorded: an end reported after the open tail's last record is no older than the Esc record.
        const recorded = inferStatus(esc, { now, ...ctx, ...(ctx.hook ? { hook: { ...ctx.hook, endedAt: Math.max(ctx.hook.endedAt, cut) } } : {}) });
        const cell = `${tail}, ${name}, +${hours} h`;
        assert.deepEqual(pick(reported), pick(recorded), `${cell}: the hook-only cut against the transcript's Esc`);
        assert.equal(reported.since, recorded.since, `${cell}: the same since`);
        assert.deepEqual(pick(recorded), want[name][hours], cell);
      }
    }
  }
});

// ── after a usage limit: Claude Code waits in the open session and continues on its own (D87) ──────────────────────────
// ctx.autoContinue is what the index read of the settings (src/store/claudeSettings.js autoContinueSetting): true, false,
// or null when not known. hook.quota is Claude Code's last notice about such a wait (Notification quota_auto_resume_*).
function stopped(resetsIn, o = {}) {
  const f = fake(o);
  if (o.headless) f.headless();
  f.prompt('go').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' });
  return load(f.rateLimited('five_hour', f.clock + resetsIn));
}

test('before a usage limit lifts, a session Claude Code will continue says so (auto) — and only one it will (D87)', () => {
  const s = stopped(2 * H);
  const until = s.rateLimit.resetsAt;
  const live = { registry: { alive: true, status: 'idle' }, registryKnown: true };
  assert.deepEqual(inferStatus(s, { now: at(s, MIN), ...live, autoContinue: true }), { state: 'your_turn', reason: 'rate_limited', basis: 'observed', since: s.lastTs, until, auto: true });
  assert.equal(inferStatus(s, { now: at(s, MIN), autoContinue: true }).auto, true, 'nothing says the process is gone');
  // Not when the setting is off or not known, or the process is gone.
  for (const ctx of [{ autoContinue: false }, { autoContinue: null }, {}, { autoContinue: true, registryKnown: true, registry: null }, { autoContinue: true, hook: { endedAt: s.lastTs } }]) {
    const st = inferStatus(s, { now: at(s, MIN), ...ctx });
    assert.deepEqual([st.reason, Object.hasOwn(st, 'auto')], ['rate_limited', false], JSON.stringify(ctx));
  }
  // Nor for the cases Claude Code's documents name: a headless run, a cloud session, a limit that lifts more than a day after the stop.
  const cases = { headless: stopped(2 * H, { headless: true }), remote: stopped(2 * H, { entrypoint: 'remote' }), weekly: stopped(3 * 24 * H) };
  for (const [name, x] of Object.entries(cases)) assert.equal(Object.hasOwn(inferStatus(x, { now: at(x, MIN), autoContinue: true }), 'auto'), false, name);
  // A limit that lifts exactly a day after the stop is still waited for.
  const day = stopped(24 * H);
  assert.equal(inferStatus(day, { now: at(day, MIN), autoContinue: true }).auto, true);
  // A stop that does not say when it lifts: no time to continue at.
  const unknown = load(fake().prompt('go').rateLimited('five_hour', Number.NaN));
  assert.equal(Object.hasOwn(inferStatus(unknown, { now: at(unknown, MIN), autoContinue: true }), 'auto'), false);
});

test('after a usage limit lifts: continuing for a while where Claude Code is expected to, else a lifted limit for the human — never a failed turn (D87)', () => {
  const s = stopped(2 * H);
  const lifts = s.rateLimit.resetsAt;
  const grace = 10 * MIN;
  assert.deepEqual(inferStatus(s, { now: lifts + MIN, autoContinue: true }), { state: 'working', reason: 'resuming', basis: 'inferred', since: lifts });
  assert.deepEqual(pick(inferStatus(s, { now: lifts + grace - 1, autoContinue: true })), ['working', 'resuming', 'inferred']);
  assert.deepEqual(pick(inferStatus(s, { now: lifts + grace, autoContinue: true })), ['your_turn', 'limit_lifted', 'inferred']);
  // Where Claude Code is not expected to continue there is no grace.
  for (const ctx of [{}, { autoContinue: false }]) assert.deepEqual(pick(inferStatus(s, { now: lifts + MIN, ...ctx })), ['your_turn', 'limit_lifted', 'inferred']);
  const weekly = stopped(3 * 24 * H);
  assert.deepEqual(pick(inferStatus(weekly, { now: weekly.rateLimit.resetsAt + MIN, autoContinue: true })), ['your_turn', 'limit_lifted', 'inferred']);
  // The continued turn's records decide from then on.
  const f = fake().prompt('go');
  f.rateLimited('five_hour', f.clock + 2 * H).tick(2 * H + MIN).prompt('Continue from where you left off.').pending('Bash', { command: 'npm test' });
  const went = load(f);
  assert.deepEqual(pick(inferStatus(went, { now: at(went, 10_000), autoContinue: true })), ['working', 'recent_activity', 'inferred']);
  // A turn that ended on any other API error is still a failed turn.
  const e = fake().prompt('go');
  e.raw({ type: 'assistant', isApiErrorMessage: true, timestamp: new Date(e.clock).toISOString(), message: { id: 'err1', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529 Overloaded' }] } });
  const failed = load(e);
  assert.equal(inferStatus(failed, { now: at(failed, MIN), autoContinue: true }).reason, 'turn_failed');
});

test('Claude Code\'s notice about the wait (quota_auto_resume_*) is observed and outranks the clock (D86, D87)', () => {
  const s = stopped(2 * H);
  const lifts = s.rateLimit.resetsAt;
  const stopT = s.rateLimit.t;
  const q = (kind, ts) => ({ hook: { quota: { kind, ts } } });
  // Asleep through the reset: Claude Code waits for Enter in its terminal.
  assert.deepEqual(inferStatus(s, { now: lifts + H, autoContinue: true, ...q('stale', lifts + 40 * MIN) }), { state: 'needs_you', reason: 'quota_enter', basis: 'observed', since: lifts + 40 * MIN });
  // It continued: at work, observed, until the continued turn's records say more.
  assert.deepEqual(inferStatus(s, { now: lifts + MIN, autoContinue: true, ...q('fired', lifts + 5000) }), { state: 'working', reason: 'resuming', basis: 'observed', since: lifts + 5000 });
  // Early, with usage credits: before the reset.
  assert.deepEqual(pick(inferStatus(s, { now: lifts - H, autoContinue: true, ...q('fired', lifts - H - MIN) })), ['working', 'resuming', 'observed']);
  // It ended its wait without continuing: the human's, at once and observed, grace or not.
  assert.deepEqual(pick(inferStatus(s, { now: lifts + MIN, autoContinue: true, ...q('disabled', lifts + 1000) })), ['your_turn', 'limit_lifted', 'observed']);
  const before = inferStatus(s, { now: lifts - H, autoContinue: true, ...q('disabled', stopT + MIN) });
  assert.deepEqual([before.reason, Object.hasOwn(before, 'auto')], ['rate_limited', false], 'a wait that ended promises nothing');
  // A notice from before this stop, or of a kind not known, says nothing about it.
  assert.deepEqual(pick(inferStatus(s, { now: lifts + MIN, autoContinue: true, ...q('stale', stopT - 1) })), ['working', 'resuming', 'inferred']);
  assert.deepEqual(pick(inferStatus(s, { now: lifts + MIN, ...q('teleported', lifts + 1) })), ['your_turn', 'limit_lifted', 'inferred']);
  // No stop, no notice to read.
  const d = done();
  assert.deepEqual(pick(inferStatus(d, { now: at(d, MIN), ...q('stale', d.lastTs) })), ['your_turn', 'turn_done', 'inferred']);
});

test('a notice about the wait says nothing once the process is known gone: nothing continues and nothing waits for Enter', () => {
  const s = stopped(2 * H);
  const lifts = s.rateLimit.resetsAt;
  const gone = { registryKnown: true, registry: null };
  for (const kind of ['fired', 'stale']) assert.deepEqual(pick(inferStatus(s, { now: lifts + MIN, ...gone, hook: { quota: { kind, ts: lifts + 1 } } })), ['your_turn', 'limit_lifted', 'observed'], kind);
});

test('the attention signals read a turn only the Interrupt report says was cut as the state reads it — as the same cut recorded in the transcript (D86, G-N3): what is newer than the human saw is to review from the cut, and a call the cut ended asks nothing', () => {
  const s = running();
  const cut = s.lastTs + 3000;
  const ctx = { now: at(s, 30_000), hook: { interruptedAt: cut }, seenTs: s.lastTs + 1000 };
  const status = inferStatus(s, ctx);
  assert.deepEqual([status.state, status.reason, status.since], ['your_turn', 'interrupted', cut]);
  const codes = attentionFor(s, status, ctx).map((a) => a.code);
  assert.ok(codes.includes('review'), `seen before the cut: the cut is to review, as a recorded Esc at the cut makes it — ${codes}`);
  assert.ok(codes.includes('interrupted'), String(codes));
  assert.ok(!attentionFor(s, status, { ...ctx, seenTs: cut }).some((a) => a.code === 'review'), 'seen after the cut: nothing to review');
  // A question the cut ended is not what a session the desk holds for an approval asks.
  const q = load(fake().prompt('go').pending('AskUserQuestion', { questions: [{ question: 'A or B?' }] }));
  const qcut = q.lastTs + 2000;
  const held = attentionFor(q, approvalStatus(qcut + 1000), { now: at(q, 30_000), hook: { interruptedAt: qcut } });
  assert.equal(held[0].code, 'approval');
  assert.ok(!(held[0].text ?? '').includes('A or B?'), `the cut question is not what it asks: ${JSON.stringify(held[0])}`);
});

test('attention: a call that did not run is no failure: it neither counts in a row of them nor ends it, and is not what the loop names', () => {
  const refuse = (f, command = 'git push') => f.tool('Bash', { command }, { error: "The user doesn't want to proceed with this tool use.", denial: 'user-rejected' });
  const fail = (f) => f.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' });
  const loop = (f) => {
    const s = load(f.pending('Read', { file_path: 'a.js' }));
    const ctx = { now: at(s, 10_000) };
    const signal = attentionFor(s, inferStatus(s, ctx), ctx).find((x) => x.code === 'error_loop');
    return signal && [signal.n, signal.text];
  };
  assert.equal(loop(refuse(refuse(refuse(fake().prompt('go'))))), undefined, 'three refusals: nothing failed');
  assert.equal(loop(refuse(refuse(fail(fail(fake().prompt('go')))))), undefined, 'two failures and two refusals are two failures');
  assert.deepEqual(loop(refuse(fail(refuse(fail(fail(fake().prompt('go'))))))), [3, 'npm test'], 'three failures with refusals among and after them');
  // One a rule or a hook refused, and one Claude Code sent back unrun, did not run either.
  const unrun = fail(fail(fake().prompt('go')))
    .tool('Bash', { command: 'git push' }, { error: 'PreToolUse:Bash hook error: no' })
    .tool('Bash', { command: 'sleep 45' }, { error: '<tool_use_error>Blocked: sleep 45 followed by: npm test.</tool_use_error>' });
  assert.equal(loop(unrun), undefined);
  assert.deepEqual(loop(fail(unrun)) ?? null, [3, 'npm test']);
});
test('attention: three calls refused in a row by something other than the human are a signal of their own', () => {
  const REFUSED = {
    hook: { error: 'PreToolUse:Bash hook error: pushes are off here', denial: 'permission-rule' },
    rule: { error: 'Permission for this command was denied by a built-in Claude Code safety check, not by the user.', denial: 'permission-rule' },
    auto: { error: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Scope].', denial: 'automode-blocked' },
    // Nobody can answer (`claude -p`): the gate's ask, a permission rule's and Claude Code's own check, whose record names the
    // human's kind with the check's reason as its text.
    gate: { error: 'Centaur Tower gate (force-push): nobody is watching the tower, so confirm here.', denial: 'user-rejected' },
    ask: { error: "Claude requested permissions to use Bash, but you haven't granted it yet." },
    alone: { error: "rm in '/w/victim' needs approval.", denial: 'user-rejected' },
    sleep: { error: '<tool_use_error>Blocked: sleep 45 followed by: npm test.</tool_use_error>' },
    // The human's own: in the terminal, with a word of theirs, or in the tower (the gate's card, a permission card, a plan, a stop).
    esc: { error: "The user doesn't want to proceed with this tool use. The tool use was rejected.", denial: 'user-rejected' },
    tower: { error: 'PreToolUse:Bash hook error: Denied in Centaur Tower (force-push — Overwrites history). Reason: 새 브랜치로', denial: 'permission-rule' },
    card: { error: 'Denied in Centaur Tower by its operator.', denial: 'permission-rule' },
    // The record of a permission card's denial, or of a stop at one, was not measured: without a kind, the tower's words tell.
    cardOnly: { error: 'Denied in Centaur Tower by its operator. Reason: 새 브랜치로' },
    stopOnly: { error: 'Stopped in Centaur Tower: the operator stopped this turn.' },
    plan: { error: 'PreToolUse:ExitPlanMode hook error: [Centaur Tower] The operator did not approve this plan in the control tower.', denial: 'permission-rule' },
    stop: { error: 'PreToolUse:Bash hook error: Stopped in Centaur Tower: the operator stopped this turn.', denial: 'permission-rule' },
    // Set aside for a message that came first: nothing refused it.
    message: { error: '<tool_use_error>This call has not run, because a message for you came first.</tool_use_error>' },
    failed: { error: 'Exit code 1' },
    ok: { text: 'ok' },
  };
  /** The loop signals of a session at work whose calls ended so, in order; each call's command names how it ended. */
  const loops = (...ends) => {
    const f = fake().prompt('go');
    ends.forEach((end, i) => f.tool('Bash', { command: `${end} ${i + 1}` }, REFUSED[end]));
    const s = load(f.pending('Read', { file_path: 'a.js' }));
    const ctx = { now: at(s, 10_000) };
    return attentionFor(s, inferStatus(s, ctx), ctx).filter((x) => /_loop$/.test(x.code)).map((x) => [x.code, x.level, x.n, x.text]);
  };
  for (const by of ['hook', 'rule', 'auto', 'gate', 'ask', 'alone', 'sleep']) assert.deepEqual(loops(by, by, by), [['blocked_loop', 2, 3, `${by} 3`]], by);
  assert.deepEqual(loops('hook', 'auto', 'alone', 'rule'), [['blocked_loop', 2, 4, 'rule 4']], 'whatever refused each');
  assert.deepEqual(loops('hook', 'hook'), [], 'two are not yet a session that gets nowhere');
  for (const by of ['esc', 'tower', 'card', 'cardOnly', 'plan', 'stop', 'stopOnly', 'message']) {
    assert.deepEqual(loops(by, by, by), [], by);
    assert.deepEqual(loops('hook', 'hook', by, 'rule', by), [['blocked_loop', 2, 3, 'rule 4']], `${by} neither counts nor ends the count`);
  }
  assert.deepEqual(loops('hook', 'hook', 'ok', 'hook'), [], 'a success ends the count');
  // Beside failures: neither ends the other's count, and one of the two stands.
  assert.deepEqual(loops('hook', 'failed', 'hook', 'failed', 'hook'), [['blocked_loop', 2, 3, 'hook 5']]);
  assert.deepEqual(loops('failed', 'hook', 'failed', 'hook', 'failed', 'hook'), [['error_loop', 2, 3, 'failed 5']]);
  // The turn's own: a new prompt starts the count again, and a turn handed back says it in its report.
  const f = fake().prompt('go');
  for (let i = 0; i < 3; i += 1) f.tool('Bash', { command: 'git push' }, REFUSED.hook);
  const over = load(f.end('막혀서 못 했습니다.'));
  const later = { now: at(over, MIN) };
  assert.ok(!attentionFor(over, inferStatus(over, later), later).some((x) => x.code === 'blocked_loop'));
  const again = load(f.prompt('다시').pending('Read', { file_path: 'a.js' }));
  const next = { now: at(again, 10_000) };
  assert.ok(!attentionFor(again, inferStatus(again, next), next).some((x) => x.code === 'blocked_loop'));
});
