// Third verification round — the session model, what the human is told about status and
// verification, and the live index. Each test is a defect an independent verifier proved by running code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, load, tmpDir, T0 } from '../helpers.js';
import { writeTree, encodeCwd } from '../../src/demo/fabricate.js';
import { normalize } from '../../src/core/normalize.js';
import { apply, createSession, ingestLine, sessionTitle } from '../../src/core/session.js';
import { KNOWN_TOOLS, describeTool, filePathOf, toolClass } from '../../src/core/tools.js';
import { buildStory } from '../../src/core/story.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { contextInfo } from '../../src/core/metrics.js';
import { Tail } from '../../src/store/tail.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const MIN = 60_000;
const F = '/work/shop-api/a.js';
const edit = (f, file = F) => f.tool('Edit', { file_path: file, old_string: 'a', new_string: 'b' });
const pick = (st) => [st.state, st.reason, st.basis];
const iso = (i) => new Date(T0 + i * 1000).toISOString();
// A summary, not the input: what a human decides on is the exception — a plan is kept up to 20,000 characters and a
// question with up to 8 options for each of up to 8 questions, 300 characters a part (D37).
const DETAIL_MAX = { ExitPlanMode: 20_000, AskUserQuestion: 8 * (64 + 302 + 8 * 610 + 12) + 12 };
const detailMax = (name) => (Object.hasOwn(DETAIL_MAX, name) ? DETAIL_MAX[name] : 700);
const blank = () => createSession({ id: 's', file: 'mem.jsonl', project: 'mem' });

function tree(build) {
  const root = tmpDir('centaur-claude-');
  const sessions = build();
  writeTree(root, sessions);
  return { root, sessions, home: tmpDir('centaur-home-') };
}
const mkIndex = ({ root, home }, extra = {}) => {
  const now = extra.now ?? (() => T0 + 10 * MIN);
  const state = new State(home, now);
  return new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true, ...extra });
};
const transcriptOf = (t, f) => path.join(t.root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);

// ── C1: one malformed tool input must not take the tower down ──────────────────────────────────
// JSON *texts* of values nobody expects in a transcript. Text, not values, because 1e400 (which
// parses to Infinity) and thousands of levels of nesting only exist as text.
const BIG = JSON.stringify('x'.repeat(1 << 20));
const HOSTILE = '{"toString":1,"valueOf":2,"__proto__":{"length":3},"constructor":null,"length":-1,"hasOwnProperty":"no","map":7,"trim":8,"type":"text","text":{"toString":0}}';
const DEEP = `${'['.repeat(6000)}${']'.repeat(6000)}`;
const DEEP_OBJECT = `${'{"a":'.repeat(6000)}1${'}'.repeat(6000)}`;
const ODD = [
  'null', 'true', 'false', '0', '-1', '1.5', '1e21', '1e400', '-1e400', '""', '" "', '"x"', '"a\\nb\\n"', '"/tmp/x"', '"C:\\\\Users\\\\me\\\\x.js"',
  '"한글 🙂"', '"\\ud800"', '"__proto__"', '"toString"', BIG, '[]', '{}', '[null]', '[[]]', '[1,"a",null,{}]', '{"a":1}', HOSTILE, `[${HOSTILE},null,3,"s"]`,
  DEEP, DEEP_OBJECT, `{"nested":{"deeper":[${HOSTILE},"y"]}}`,
];
const FIELDS = ['file_path', 'notebook_path', 'path', 'content', 'edits', 'old_string', 'new_string', 'command', 'description', 'run_in_background', 'pattern', 'glob',
  'url', 'query', 'prompt', 'subagent_type', 'skill', 'args', 'todos', 'subject', 'activeForm', 'taskId', 'status', 'questions', 'question', 'plan'];

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A few hundred tool inputs: every odd value as the whole input, odd values in every known field, random combinations, and a megabyte in every field at once. */
function oddInputs(seed) {
  const next = rng(seed);
  const pickOne = (list) => list[Math.floor(next() * list.length)];
  const small = ODD.filter((v) => v !== BIG);
  const out = [...ODD];
  for (const f of FIELDS) for (let i = 0; i < 5; i += 1) out.push(`{"${f}":${pickOne(small)}}`);
  for (let i = 0; i < 120; i += 1) {
    const n = 2 + Math.floor(next() * 4);
    out.push(`{${Array.from({ length: n }, () => `"${pickOne(FIELDS)}":${pickOne(small)}`).join(',')}}`);
  }
  const megabyte = JSON.parse(BIG);
  return [...out.map((text) => JSON.parse(text)), Object.fromEntries(FIELDS.map((f) => [f, megabyte])), { todos: [{ content: megabyte, activeForm: megabyte, status: megabyte }], edits: [{ old_string: megabyte, new_string: megabyte }], questions: [{ question: megabyte }] }];
}
const ODD_NAMES = ['mcp__srv__tool', 'mcp__', 'SomethingNew', 'toString', 'constructor', '__proto__', 'hasOwnProperty', ''];
const CLASSES = ['explore', 'edit', 'run', 'delegate', 'plan', 'ask', 'skill', 'mcp', 'other'];

test('describeTool, toolClass and filePathOf answer for any input and never throw', () => {
  const inputs = oddInputs(1);
  assert.ok(inputs.length >= 250 && KNOWN_TOOLS.length >= 25, `${inputs.length} inputs × ${KNOWN_TOOLS.length} tools`);
  for (const name of [...KNOWN_TOOLS, ...ODD_NAMES]) {
    assert.ok(CLASSES.includes(toolClass(name)), `toolClass(${JSON.stringify(name)}) → ${String(toolClass(name))}`);
    inputs.forEach((input, i) => {
      let d;
      assert.doesNotThrow(() => { d = describeTool(name, input, '/work/shop-api'); }, `describeTool(${name}, input #${i})`);
      assert.deepEqual([typeof d.label, typeof d.detail], ['string', 'string'], `describeTool(${name}, input #${i})`);
      assert.ok(d.label.length <= 200 && d.detail.length <= detailMax(name), `describeTool(${name}, input #${i}) keeps a summary, not the input`);
      let p;
      assert.doesNotThrow(() => { p = filePathOf(input); }, `filePathOf(input #${i})`);
      assert.ok(p === null || (typeof p === 'string' && p !== ''), `filePathOf(input #${i}) → ${typeof p}`);
    });
  }
  for (const name of ODD.map((text) => JSON.parse(text))) {
    assert.ok(CLASSES.includes(toolClass(name)));
    const d = describeTool(name, { command: 'ls' }, name);
    assert.deepEqual([typeof d.label, typeof d.detail], ['string', 'string']);
  }
  assert.deepEqual([typeof describeTool('Bash').label, typeof describeTool('Read', null, null).detail], ['string', 'string']);
});

/** Everything a view sends to the UI, computed and serialised. */
function views(s) {
  const now = T0 + 60 * MIN;
  const status = inferStatus(s, { now });
  return JSON.stringify([buildStory(s), status, attentionFor(s, status, { now }), evidenceFor(s), contextInfo(s), sessionTitle(s),
    [...s.files.values()], s.commands, s.tasks, s.taskLog, s.agents, s.tools, s.intents, s.drift, s.titles, s.cost]);
}

test('the reducer digests any tool input for every known tool, and the views still render', () => {
  const inputs = oddInputs(7);
  for (const name of [...KNOWN_TOOLS, ...ODD_NAMES]) {
    const s = blank();
    let line = 0;
    const feed = (raw) => { assert.doesNotThrow(() => apply(s, normalize(raw, line)), `${name}: record ${line}`); line += 1; };
    feed({ type: 'user', timestamp: iso(0), cwd: '/work/shop-api', message: { role: 'user', content: 'go' }, origin: { kind: 'human' } });
    inputs.forEach((input, i) => {
      feed({ type: 'assistant', timestamp: iso(i), message: { id: `m${i}`, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${i}`, name, input }] } });
      // Two out of three calls get a result; the tool's structured result is as odd as its input.
      if (i % 3 !== 2) feed({ type: 'user', timestamp: iso(i), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: i % 3 ? 'Exit code 2\nboom' : 'Task #7 created. agentId: abc123', is_error: i % 3 === 1 }] }, toolUseResult: input });
    });
    const calls = s.events.filter((ev) => ev.k === 'U');
    assert.equal(calls.length, inputs.length, name);
    for (const ev of calls) {
      assert.deepEqual([typeof ev.name, typeof ev.cls, typeof ev.label, typeof ev.detail, typeof ev.head], ['string', 'string', 'string', 'string', 'string'], `${name}: line ${ev.l}`);
      assert.ok(ev.label.length <= 200 && ev.detail.length <= detailMax(name), `${name}: line ${ev.l} keeps a summary`);
    }
    for (const t of s.tasks) assert.deepEqual([typeof t.id, typeof t.subject, typeof t.status, t.subject.length <= 400], ['string', 'string', 'string', true], `${name}: task`);
    for (const c of s.commands) assert.deepEqual([typeof c.cmd, typeof c.desc, typeof c.category, typeof c.masked, typeof c.mutating], ['string', 'string', 'string', 'boolean', 'boolean'], `${name}: command`);
    for (const a of s.agents) assert.deepEqual([typeof a.type, typeof a.description, typeof a.status, a.agentId === null || typeof a.agentId === 'string'], ['string', 'string', 'string', true], `${name}: agent`);
    for (const [key, f] of s.files) assert.ok(typeof key === 'string' && key.length <= 1100 && Number.isFinite(f.added + f.removed), `${name}: file ledger`);
    for (const c of s.changes) assert.ok(Number.isInteger(c.l) && Number.isFinite(c.t), `${name}: change`);
    assert.doesNotThrow(() => views(s), `${name}: views`);
  }
});

test('normalize and the reducer accept any record shape', () => {
  const RECORDS = [
    (v) => v,
    (v) => `{"type":${v}}`,
    (v) => `{"type":"user","timestamp":${v},"uuid":${v},"cwd":${v},"gitBranch":${v},"version":${v},"entrypoint":${v},"isSidechain":${v},"message":{"role":"user","content":"hi"}}`,
    (v) => `{"type":"user","message":${v}}`,
    (v) => `{"type":"user","message":{"content":${v}}}`,
    (v) => `{"type":"user","message":{"content":[${v},{"type":"text","text":${v}},{"type":"tool_result","tool_use_id":${v},"content":${v},"is_error":${v}}]},"toolUseResult":${v}}`,
    (v) => `{"type":"user","message":{"content":"go"},"origin":${v},"permissionMode":${v}}`,
    (v) => `{"type":"user","message":{"content":"go"},"origin":{"kind":${v}},"isMeta":${v}}`,
    (v) => `{"type":"user","message":{"content":"summary"},"isCompactSummary":${v}}`,
    (v) => `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"known","content":[${v},{"type":"text","text":${v}}]}]},"toolUseResult":{"interrupted":${v},"agentId":${v},"status":${v},"task":${v}}}`,
    (v) => `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"known","content":"ok"}]},"toolUseResult":{"task":{"id":${v}}}}`,
    (v) => `{"type":"assistant","message":${v}}`,
    (v) => `{"type":"assistant","timestamp":${v},"thinkingDurationMs":${v},"isApiErrorMessage":${v},"message":{"id":${v},"model":${v},"stop_reason":${v},"content":${v},"usage":${v}}}`,
    (v) => `{"type":"assistant","message":{"id":"m","content":[${v},{"type":${v}},{"type":"text","text":${v}},{"type":"thinking","thinking":${v}},{"type":"tool_use","id":${v},"name":${v},"input":${v}}],"usage":{"input_tokens":${v},"output_tokens":${v},"cache_read_input_tokens":${v},"cache_creation_input_tokens":${v}}}}`,
    (v) => `{"type":"system","subtype":${v},"content":${v},"level":"error"}`,
    (v) => `{"type":"system","subtype":"api_error","content":${v},"level":${v}}`,
    (v) => `{"type":"system","subtype":"compact_boundary","compactMetadata":${v}}`,
    (v) => `{"type":"system","subtype":"compact_boundary","compactMetadata":{"trigger":${v},"preTokens":${v}}}`,
    (v) => `{"type":"attachment","attachment":${v}}`,
    (v) => `{"type":"attachment","attachment":{"type":${v},"hookEvent":${v},"content":${v}}}`,
    (v) => `{"type":"attachment","attachment":{"type":"hook_additional_context","hookEvent":${v},"content":${v},"blockingError":${v}}}`,
    (v) => `{"type":"attachment","timestamp":${v},"attachment":{"type":"queued_command","prompt":${v},"origin":${v},"timestamp":${v}}}`,
    (v) => `{"type":"attachment","attachment":{"type":"queued_command","prompt":"steer","origin":{"kind":"human"},"timestamp":${v}}}`,
    (v) => `{"type":"cost-state","totalCostUSD":${v},"totalAPIDuration":${v},"totalToolDuration":${v},"totalLinesAdded":${v},"totalLinesRemoved":${v}}`,
    (v) => `{"type":"custom-title","customTitle":${v}}`,
    (v) => `{"type":"ai-title","aiTitle":${v}}`,
    (v) => `{"type":"summary","summary":${v}}`,
    (v) => `{"type":"queue-operation","operation":${v},"content":${v}}`,
    (v) => `{"type":"queue-operation","operation":"enqueue","content":${v}}`,
  ];
  const s = blank();
  let line = 0;
  const feed = (raw, what) => {
    let rec;
    assert.doesNotThrow(() => { rec = normalize(raw, line); }, `normalize: ${what}`);
    assert.ok(typeof rec.kind === 'string' && (rec.ts === null || Number.isFinite(rec.ts)) && (rec.cwd === null || typeof rec.cwd === 'string'), `normalize: ${what} → kind ${String(rec.kind)}, ts ${String(rec.ts)}`);
    assert.doesNotThrow(() => apply(s, rec), `apply: ${what}`);
    line += 1;
  };
  RECORDS.forEach((template, t) => ODD.forEach((v, i) => {
    // Results addressed to "known" land on a real pending call, so the structured-result paths run too.
    const tool = ['Agent', 'TaskCreate', 'Bash', 'AskUserQuestion'][(t + i) % 4];
    feed({ type: 'assistant', timestamp: iso(line), message: { id: `k${line}`, content: [{ type: 'tool_use', id: 'known', name: tool, input: {} }] } }, 'a pending call');
    feed(JSON.parse(template(v)), `record shape #${t} with odd value #${i}`);
  }));
  assert.ok(Number.isFinite(s.usage.input + s.usage.output + s.usage.cacheRead + s.usage.cacheCreate + s.usage.context), 'token counts stay numbers');
  assert.ok(s.lastTs === null || Number.isFinite(s.lastTs));
  assert.doesNotThrow(() => views(s));
});

test('names that collide with Object.prototype are ordinary tool and record names', () => {
  assert.deepEqual(['toString', 'constructor', '__proto__', 'valueOf'].map(toolClass), ['other', 'other', 'other', 'other']);
  const f = fake().prompt('go').tool('constructor', { q: 1 }, { text: 'ok' }).tool('__proto__', { q: 1 }, { text: 'ok' }).tool('__proto__', { q: 1 }, { text: 'ok' })
    .raw({ type: 'constructor' }).raw({ type: '__proto__' }).raw({ type: 'toString' }).raw({ type: 'attachment', attachment: { type: '__proto__' } })
    .pending('toString', {});
  const s = load(f);
  assert.equal(s.errors, 0);
  assert.deepEqual(Object.entries(s.tools).sort(), [['__proto__', 2], ['constructor', 1], ['toString', 1]]);
  assert.deepEqual(Object.entries(s.drift.unknown).sort(), [['__proto__', 1], ['constructor', 1], ['toString', 1]]);
  assert.deepEqual(Object.entries(s.drift.attachments), [['__proto__', 1]]);
  // A pending tool that merely shares a name with a built-in property is not a question to the human.
  const st = inferStatus(s, { now: s.lastTs + 1000 });
  assert.deepEqual(pick(st), ['working', 'recent_activity', 'inferred']);
  assert.equal(buildStory(s).turns[0].state, 'open');
  assert.deepEqual(attentionFor(s, inferStatus(s, { now: s.lastTs + 20 * MIN }), {}).map((a) => a.code), ['maybe_blocked']);
});

test('a question whose "questions" is not a list is still a question — and nothing throws', () => {
  const f = fake().prompt('pick').pending('AskUserQuestion', { questions: 'A or B?' });
  let s;
  assert.doesNotThrow(() => { s = load(f); });
  assert.equal(s.errors, 0);
  const asking = [...s.pending.values()][0];
  assert.deepEqual([asking.name, asking.cls, asking.label], ['AskUserQuestion', 'ask', 'A or B?']);
  assert.deepEqual(pick(inferStatus(s, { now: s.lastTs + MIN })), ['needs_you', 'question', 'observed']);
  assert.equal(describeTool('AskUserQuestion', { questions: [null, { question: 'Which chart library?' }, { question: 'Dark mode?' }] }).detail, 'Which chart library? / Dark mode?');
});

test('ingestLine never throws: a record the reducer cannot digest is counted and the next one is applied', () => {
  const f = fake().prompt('go').tool('Read', { file_path: F }, { text: 'x' }).tool('Read', { file_path: '/work/shop-api/b.js' }, { text: 'y' }).end('done');
  const s = blank();
  assert.deepEqual([s.errors, s.firstError], [0, null]);
  // Stand-in for any bug in the reducer: registering the first tool call blows up, once.
  const set = s.pending.set.bind(s.pending);
  let armed = true;
  s.pending.set = (...args) => { if (armed) { armed = false; throw new Error('reducer bug'); } return set(...args); };
  f.records.forEach((r, i) => assert.doesNotThrow(() => ingestLine(s, JSON.stringify(r), i), `line ${i}`));
  assert.deepEqual([s.errors, s.firstError, s.lines, s.badLines], [1, 'reducer bug', f.records.length, 0]);
  assert.equal(s.files.get('b.js').reads, 1, 'records after the bad one are still applied');
  assert.equal(s.last.stop, 'end_turn');
  for (const notText of [undefined, null, 42, {}]) assert.equal(ingestLine(s, notText, 99), false);
  assert.equal(s.errors, 1);
});

test('text that used to stall the parser is read without backtracking', () => {
  const user = (content) => normalize({ type: 'user', message: { role: 'user', content } }, 0);
  const spaces = ' '.repeat(200_000);
  assert.equal(user(`<command-name>${spaces}`).command, undefined);
  assert.deepEqual([user(`<command-name>${spaces}/review${spaces}</command-name><command-args>${spaces}src/pay${spaces}</command-args>`).text, user('<command-name>/model</command-name>').command], ['/review src/pay', '/model']);
  assert.equal(user(`${'<command-name>'.repeat(50_000)}/x</command-name>${'<command-args>'.repeat(50_000)}`).command, '/x');
  const queued = (content) => normalize({ type: 'queue-operation', operation: 'enqueue', content }, 0);
  assert.equal(queued('<task-notification>'.repeat(50_000)).kind, 'aux');
  assert.equal(queued(`<task-notification>${'<task-id>a b</task-id>'.repeat(50_000)}`).kind, 'aux');
  const notice = queued(`<task-notification>\n<task-id>a17</task-id>\n<status>x y</status><status> completed </status>\n</task-notification>`);
  assert.deepEqual([notice.kind, notice.taskId, notice.status], ['task_notice', 'a17', 'completed']);
  // A megabyte of unterminated heredocs: too long to analyse, so the cautious answer — not a check, may change files.
  const s = load(fake().prompt('go').tool('Bash', { command: 'npm test\n' + '<<EOF\n'.repeat(170_000) }, { text: '' }));
  assert.deepEqual([s.commands[0].category, s.commands[0].masked, s.commands[0].mutating, s.commands[0].cmd.length <= 600], ['other', false, true, true]);
});

test('tail: a consumer that throws does not make the reader lose its place', async () => {
  const file = path.join(tmpDir(), 't.jsonl');
  fs.writeFileSync(file, '{"n":0}\n{"n":1}\n{"n":2}\n');
  const tail = new Tail(file);
  const seen = [];
  const onLine = (text, n) => { seen.push(n); if (n === 1) throw new Error('consumer bug'); };
  await assert.rejects(tail.readNew(onLine), /consumer bug/);
  assert.deepEqual(seen, [0, 1, 2], 'the lines after the failing one were still delivered');
  assert.equal(await tail.readNew(onLine), 0, 'nothing is delivered twice');
  fs.appendFileSync(file, '{"n":3}\n');
  await tail.readNew(onLine);
  assert.deepEqual(seen, [0, 1, 2, 3]);
  assert.deepEqual(await tail.readRange(1, 3), [[1, '{"n":1}'], [2, '{"n":2}'], [3, '{"n":3}']]);
});

test('tail: re-reading a range never returns more than the file still holds', async () => {
  const file = path.join(tmpDir(), 't.jsonl');
  fs.writeFileSync(file, '{"n":0}\n{"n":1}\n{"n":2}\n');
  const tail = new Tail(file);
  await tail.readNew(() => {});
  for (const [from, to] of [[NaN, NaN], [undefined, undefined], [5, 9], [2, 1], [-4, -1], [0.5, 1.5]]) assert.ok(Array.isArray(await tail.readRange(from, to)), `readRange(${from}, ${to})`);
  assert.deepEqual(await tail.readRange(NaN, 0), [[0, '{"n":0}']]);
  fs.writeFileSync(file, '{"n":0}\n{"n"');                      // rewritten shorter behind the reader's back
  assert.deepEqual(await tail.readRange(0, 2), [[0, '{"n":0}'], [1, '{"n"']], 'only bytes that were actually read');
});

test('index: one session that cannot be refreshed does not hide the others', async () => {
  const good = fake({ cwd: '/work/good' }).prompt('잘 되는 세션').end('끝');
  const bad = fake({ cwd: '/work/bad' }).prompt('깨지는 세션').tool('Read', { file_path: '/work/bad/a.js' }, { text: 'x' }).end('끝');
  const t = tree(() => [good, bad]);
  const index = mkIndex(t);
  const refreshEntry = index.refreshEntry.bind(index);
  let broken = true;
  index.refreshEntry = async (e) => { if (broken && e.id === bad.id) throw new Error('disk on fire'); return refreshEntry(e); };

  await assert.doesNotReject(index.scan());
  let o = index.overview();
  assert.deepEqual(o.sessions.map((r) => [r.id, r.error]).sort(), [[good.id, null], [bad.id, 'disk on fire']].sort(), 'the broken session is listed, with its error');
  assert.equal(o.errors, 1);
  assert.equal(o.sessions.find((r) => r.id === good.id).title, '잘 되는 세션');
  assert.deepEqual(index.health().errors, [{ id: bad.id, message: 'disk on fire' }]);
  assert.equal((await index.detail(bad.id)).error, 'disk on fire');

  broken = false;
  assert.ok((await index.scan()).includes(bad.id), 'recovering is a visible change');
  o = index.overview();
  assert.deepEqual([o.errors, index.health().errors, o.sessions.find((r) => r.id === bad.id).title], [0, [], '깨지는 세션']);

  // What was parsed before the failure stays on screen.
  broken = true;
  fs.appendFileSync(transcriptOf(t, bad), `${JSON.stringify({ type: 'user', timestamp: new Date(bad.clock + 5000).toISOString(), message: { role: 'user', content: '추가 요청' }, origin: { kind: 'human' } })}\n`);
  await assert.doesNotReject(index.scan());
  const row = index.overview().sessions.find((r) => r.id === bad.id);
  assert.deepEqual([row.error, row.title, row.counts.prompts, row.counts.tools], ['disk on fire', '깨지는 세션', 1, 1]);
  await assert.doesNotReject(index.touch(bad.id));
});

test('index: a record the reducer could not digest is counted in health, and the scan goes on', async () => {
  const f = fake().prompt('go').tool('Read', { file_path: F }, { text: 'x' });
  const other = fake({ cwd: '/work/other' }).prompt('other').end('끝');
  const t = tree(() => [f, other]);
  const index = mkIndex(t);
  await index.scan();
  assert.deepEqual([index.health().recordErrors, index.health().errors], [0, []]);
  index.entries.get(f.id).session.pending.set = () => { throw new Error('reducer bug'); };
  const more = fake({ id: f.id }).tool('Read', { file_path: '/work/shop-api/b.js' }).tool('Read', { file_path: '/work/shop-api/c.js' });
  fs.appendFileSync(transcriptOf(t, f), more.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  assert.deepEqual(await index.scan(), [f.id]);
  assert.deepEqual([index.health().recordErrors, index.health().errors, index.overview().sessions.length], [2, [], 2]);
});

test('index: a subagent transcript that cannot be read is reported on its own session only', { skip: process.platform === 'win32' }, async () => {
  const f = fake().prompt('go').agent({ type: 'Explore', description: '탐색', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }).end('찾음') }).end('끝');
  const other = fake({ cwd: '/work/other' }).prompt('other').end('끝');
  const t = tree(() => [f, other]);
  fs.mkdirSync(path.join(t.root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', 'agent-zzz.jsonl'));   // a directory where a transcript should be
  const index = mkIndex(t);
  index.state.appendEvent(f.id, { event: 'Stop' });
  await assert.doesNotReject(index.scan());
  const o = index.overview();
  assert.equal(o.sessions.length, 2);
  const row = o.sessions.find((r) => r.id === f.id);
  assert.match(row.error, /EISDIR/);
  assert.deepEqual([row.agents.total, row.hooked, o.errors], [2, true, 1], 'the readable subagent and the hook signal are still there');
  assert.equal(o.sessions.find((r) => r.id === other.id).error, null);
});

test('index: garbage in the registry, a task file or a subagent meta file is one unusable entry, not a failed scan', async () => {
  const f = fake().prompt('go').agent({ type: 'Explore', description: '탐색', build: (a) => a.tool('Grep', { pattern: 'x' }, { text: 'y' }).end('찾음') })
    .pending('Bash', { command: 'npm test' }).live('busy').setTasks([{ subject: '조사', status: 'in_progress' }, { subject: '수정' }]);
  const t = tree(() => [f]);
  fs.writeFileSync(path.join(t.root, 'projects', encodeCwd(f.cwd), f.id, 'subagents', `agent-${f.agents[0].agentId}.meta.json`), `{"agentType":${HOSTILE},"description":${HOSTILE},"toolUseId":${HOSTILE},"model":${HOSTILE}}`);
  const sessions = path.join(t.root, 'sessions');
  const odd = JSON.parse(HOSTILE);
  fs.writeFileSync(path.join(sessions, '1.json'), JSON.stringify({ sessionId: f.id, pid: odd, pidDomain: odd, procStart: odd, status: odd, startedAt: odd, statusUpdatedAt: odd }));
  fs.writeFileSync(path.join(sessions, '2.json'), `{"sessionId":${HOSTILE},"pid":1}`);
  fs.writeFileSync(path.join(sessions, '3.json'), '[1,2,3]');
  fs.writeFileSync(path.join(t.root, 'tasks', f.id, '1.json'), `{"id":${HOSTILE},"subject":${HOSTILE},"status":${HOSTILE},"activeForm":${HOSTILE},"blockedBy":${HOSTILE}}`);
  fs.writeFileSync(path.join(t.root, 'tasks', f.id, '3.json'), '"not a task"');
  const index = mkIndex(t, { isAlive: (pid) => typeof pid === 'number', procStartOf: () => '1' });
  await assert.doesNotReject(index.scan());
  const d = await index.detail(f.id);
  assert.deepEqual(pick(d.status), ['working', 'busy', 'observed'], 'the well-formed registry entry is still believed');
  assert.deepEqual(d.tasks.map((x) => [x.id, x.subject, x.status, x.activeForm, x.blockedBy]), [['', '', 'pending', null, []], ['2', '수정', 'pending', '수정', []]], 'a task file is a task with readable fields, or not a task');
  assert.deepEqual(d.agents.map((a) => [a.type, a.description, a.status, a.model, a.tools]), [['Explore', '탐색', 'completed', 'claude-model-c', 1]], 'what the meta file could not say comes from the transcripts');
  assert.doesNotThrow(() => JSON.stringify(d));
});

test('index: garbage in the hook spool or in the seen marker does not reach the fleet view', async () => {
  const f = fake().prompt('go').tool('Read', { file_path: F }, { text: 'x' }).end('끝');
  const other = fake({ cwd: '/work/other' }).prompt('other').end('끝');
  const t = tree(() => [f, other]);
  const index = mkIndex(t);
  index.state.appendEvent(f.id, { event: 'Stop' });
  fs.appendFileSync(index.state.eventsFile(f.id), [`{"event":"SessionEnd","ts":${HOSTILE},"context_window":${HOSTILE},"agent_id":${HOSTILE}}`, 'null', '5', `{"event":"PermissionRequest","ts":${HOSTILE},"tool_name":${HOSTILE}}`, `{"event":"Stop","context_window":"big"}`].join('\n') + '\n');
  index.state.write(f.id, 'seen', { ts: JSON.parse(HOSTILE) });
  await assert.doesNotReject(index.scan());
  let o;
  assert.doesNotThrow(() => { o = index.overview(); });
  assert.deepEqual(o.sessions.map((r) => [r.id, r.error, r.status.state, r.context.window]).sort(), [[f.id, null, 'your_turn', 200_000], [other.id, null, 'your_turn', 200_000]].sort());
  assert.doesNotThrow(() => JSON.stringify([o, index.timeline(0), index.health()]));
  assert.doesNotThrow(() => index.markSeen(f.id));
});

test('index: a session that cannot be summarised is listed with the reason instead of emptying the fleet view', async () => {
  const good = fake({ cwd: '/work/good' }).prompt('잘 되는 세션').end('끝');
  const bad = fake({ cwd: '/work/bad' }).prompt('요약이 깨지는 세션').end('끝');
  const t = tree(() => [good, bad]);
  const index = mkIndex(t);
  await index.scan();
  index.entries.get(bad.id).session.pending = null;               // stand-in for a model no view expected
  let o;
  assert.doesNotThrow(() => { o = index.overview(); });
  const rows = Object.fromEntries(o.sessions.map((r) => [r.id, r]));
  assert.deepEqual([rows[good.id].title, rows[good.id].error, o.errors], ['잘 되는 세션', null, 1]);
  assert.deepEqual([typeof rows[bad.id].error, rows[bad.id].status.state, rows[bad.id].id], ['string', 'idle', bad.id]);
  assert.deepEqual(index.timeline(0).lanes.map((l) => l.id), [good.id]);
});

// ── C2: "verified" only when it is ──────────────────────────────────────────────────────────────
test('evidence: a pass in one category does not hide a failure in another', () => {
  const f = edit(fake().prompt('fix it')).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' }).tool('Bash', { command: 'npx eslint .' }, { text: 'clean' }).end('All done, everything passes.');
  const s = load(f);
  const ev = evidenceFor(s);
  assert.deepEqual(Object.keys(ev).sort(), ['checks', 'editsAfter', 'last', 'passed', 'restsOn', 'runs', 'state', 'unclearRun']);
  assert.deepEqual([ev.state, ev.checks, ev.passed, ev.editsAfter], ['failing', { test: 'fail', lint: 'pass' }, ['lint'], 0]);
  assert.deepEqual([ev.last.cmd, ev.last.category, ev.last.outcome, ev.last.line, ev.last.ts], ['npx eslint .', 'lint', 'pass', s.commands[1].line, s.commands[1].ts], '`last` is still the most recent run');
  const ctx = { now: s.lastTs + MIN };
  const failing = attentionFor(s, inferStatus(s, ctx), ctx).find((a) => a.code === 'failing');
  assert.deepEqual([failing.level, failing.text], [2, 'npm test'], 'the signal names the check that fails, not the last one that ran');
  const built = edit(fake().prompt('fix it')).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' }).tool('Bash', { command: 'npm run build' }, { text: 'built' });
  assert.equal(evidenceFor(load(built)).state, 'failing');
});

test('evidence: each category is judged by its latest run', () => {
  const state = (f) => { const ev = evidenceFor(load(f)); return [ev.state, ev.checks, ev.passed]; };
  const bash = (f, command, res = { text: 'ok' }) => f.tool('Bash', { command }, res);
  const fail = { error: 'Exit code 1' };
  const start = () => edit(fake().prompt('go'));
  assert.deepEqual(state(bash(edit(bash(start(), 'npm test', fail)), 'npm test')), ['verified', { test: 'pass' }, ['test']], 'fixed and re-run');
  assert.deepEqual(state(edit(bash(start(), 'npm test', fail))), ['failing', { test: 'fail' }, []], 'a fix that was never re-run is still failing');
  assert.deepEqual(state(bash(edit(bash(bash(start(), 'npm test'), 'npx eslint .')), 'npx eslint .')), ['verified', { test: 'pass', lint: 'pass' }, ['lint']], 'only lint was re-run after the last change, and `passed` says so');
  assert.deepEqual(state(edit(bash(bash(start(), 'npm test'), 'npx tsc --noEmit'))), ['stale', { test: 'pass', typecheck: 'pass' }, []], 'checks passed only before the last change');
  assert.deepEqual(state(bash(edit(bash(start(), 'npm test')), 'npm test 2>&1 | tail -5')), ['unclear', { test: 'masked' }, []], 'run again after the change, but masked');
  assert.deepEqual(state(bash(bash(edit(bash(start(), 'npm test')), 'npx eslint . | cat'), 'npm run build')), ['verified', { test: 'pass', lint: 'masked', build: 'pass' }, ['build']]);
  assert.deepEqual(state(edit(bash(start(), 'npm test | tail -5'))), ['stale', { test: 'masked' }, []], 'a masked run before the last change says nothing about it');
  assert.deepEqual(state(bash(bash(fake().prompt('go'), 'npm test', fail), 'npx eslint .')), ['na', { test: 'fail', lint: 'pass' }, ['lint']], 'nothing changed: not applicable');
  assert.deepEqual(state(start()), ['none', {}, []]);
});

test('evidence: changes and checks made by subagents count, ordered by time', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  const s = load(f);
  const ran = s.commands[0].ts;
  assert.equal(evidenceFor(s).state, 'verified');
  assert.deepEqual([evidenceFor(s, {}).state, evidenceFor(s, { changes: [], runs: [] }).state, evidenceFor(s, null).state], ['verified', 'verified', 'verified']);
  const after = evidenceFor(s, { changes: [ran + 5000], runs: [] });
  assert.deepEqual([after.state, after.editsAfter, after.passed], ['stale', 1, []], 'a subagent edited after the check');
  assert.equal(evidenceFor(s, { changes: [ran - 500] }).state, 'verified', 'a subagent edit before the check was covered by it');
  assert.deepEqual([evidenceFor(s, { changes: [ran] }).state, evidenceFor(s, { changes: [null] }).state, evidenceFor(s, { changes: ['soon'] }).state], ['stale', 'stale', 'stale'], 'when the clocks cannot tell, it is not proven');

  const run = (ts, extra = {}) => ({ ts, cmd: 'npm test', category: 'test', ok: true, masked: false, background: false, exit: 0, ms: 900, ...extra });
  const rerun = evidenceFor(s, { changes: [ran + 5000], runs: [run(ran + 9000)] });
  assert.deepEqual([rerun.state, rerun.passed, rerun.last.line, rerun.last.ts, rerun.runs.length], ['verified', ['test'], null, ran + 9000, 2], 'the subagent ran the tests after its own edit');
  assert.equal(evidenceFor(s, { runs: [run(ran + 9000, { ok: false, exit: 1 })] }).state, 'failing');
  assert.equal(evidenceFor(s, { changes: [ran + 5000], runs: [run(ran + 9000, { masked: true })] }).state, 'unclear');
  assert.equal(evidenceFor(s, { changes: [ran + 5000], runs: [run(ran + 9000, { background: true }), run(ran + 9000, { ok: null }), run(ran + 9000, { category: 'git' })] }).state, 'stale', 'unfinished, background and non-check commands prove nothing');
  assert.equal(evidenceFor(s, { changes: [ran + 5000], runs: [run(ran + 2000)] }).state, 'stale', 'a subagent check before the last change');
  assert.equal(evidenceFor(s, { runs: [run(null)] }).state, 'verified', 'a run without a clock neither helps nor hides the one that has it');
  const none = load(fake().prompt('go'));
  assert.deepEqual([evidenceFor(none).state, evidenceFor(none, { changes: [T0] }).state, evidenceFor(none, { changes: [T0], runs: [run(T0 + 1)] }).state], ['na', 'none', 'verified']);
  for (const odd of ODD.map((text) => JSON.parse(text))) assert.doesNotThrow(() => evidenceFor(s, odd) && evidenceFor(s, { changes: odd, runs: odd }) && evidenceFor(s, { changes: [odd], runs: [odd, { ...run(ran), cmd: odd, ts: odd }] }));
});

test('evidence: one transcript is ordered by its lines; time orders a change against a run only across transcripts', () => {
  const model = (changes, runs) => ({
    changes: changes.map(([l, t]) => ({ l, t })), changeLines: changes.map(([l]) => l),
    commands: runs.map(([line, ts, ok = true]) => ({ line, ts, cmd: 'npm test', category: 'test', ok, masked: false, background: false, exit: ok ? 0 : 1, ms: 1 })),
  });
  const state = (changes, runs, extra) => evidenceFor(model(changes, runs), extra).state;
  // change [line, time] · run [line, time] · expected
  assert.equal(state([[1, 100]], [[2, 200]]), 'verified');
  assert.equal(state([[3, 300]], [[2, 200]]), 'stale');
  assert.equal(state([[9, 100]], [[2, 200]]), 'stale', 'one transcript: its lines, not its clock');
  assert.equal(state([[1, 300]], [[2, 200]]), 'verified', 'one transcript: its lines, not its clock');
  assert.equal(state([[1, 200]], [[2, 200]]), 'verified', 'the same instant: the transcript\'s own order');
  assert.equal(state([[3, 200]], [[2, 200]]), 'stale');
  assert.equal(state([[2, 200]], [[2, 200]]), 'verified', 'one command that changes files and then checks them');
  assert.equal(state([[1, null]], [[2, null]]), 'verified', 'no clocks at all: line order');
  assert.equal(state([[3, null]], [[2, 200]]), 'stale');
  // The latest run of a category is the one written last, too.
  assert.equal(state([[1, 100]], [[2, 300, false], [3, 200, true]]), 'verified');
  assert.equal(state([[1, 100]], [[2, 200, false], [3, null, true]]), 'verified', 'a run without a clock keeps its place in the transcript');
  // Across transcripts there are no lines to fall back on.
  assert.equal(state([[1, 100]], [[2, 200]], { changes: [150] }), 'verified');
  assert.equal(state([[1, 100]], [[2, 200]], { changes: [200] }), 'stale');
  assert.equal(state([[1, 100]], [[2, 200]], { changes: [250] }), 'stale');
  // A model built before changes carried their time is read by line.
  assert.equal(evidenceFor({ commands: model([], [[2, 200]]).commands, changeLines: [1] }).state, 'verified');
  assert.equal(evidenceFor({ commands: model([], [[2, 200]]).commands, changeLines: [3] }).state, 'stale');
});

test('session: every change is kept with its line and its time; a record without a clock inherits the last one', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: "sed -i 's/a/b/' src/pay.js" }, { text: '' });
  f.raw({ type: 'assistant', message: { id: 'm-no-clock', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu-no-clock', name: 'Write', input: { file_path: '/work/shop-api/b.js', content: 'x' } }] } });
  const s = load(f);
  const stamped = f.records.filter((r) => r.type === 'assistant').map((r) => Date.parse(r.timestamp));
  // An Edit or Write also names the file it changed; a shell command does not.
  assert.deepEqual(s.changes, [{ l: 1, t: stamped[0], p: '/work/shop-api/a.js', added: 1, removed: 1, write: false, open: false }, { l: 3, t: stamped[1] }, { l: 5, t: s.lastTs, p: '/work/shop-api/b.js', added: 1, removed: 0, write: true, open: true }]);
  assert.deepEqual(s.changeLines, [1, 3, 5]);
  assert.deepEqual(load(fake().prompt('go')).changes, []);
});

test('evidence: only scratch locations are not project changes — a sibling repository is one', () => {
  const after = (file, cwd = '/work/shop-api') => evidenceFor(load(edit(edit(fake({ cwd }).prompt('go'), `${cwd}/a.js`).tool('Bash', { command: 'npm test' }, { text: 'ok' }), file))).state;
  const projectChanges = ['/work/shop-web/src/app.js', '/home/me/notes.md', '~/notes.md', '/etc/hosts', 'src/relative.js', '/work/shop-api/tmp/x.js', '/var/data/x', '/tmpfoo/x',
    'D:\\work\\other\\x.js', '/work/shop-api/.claude/worktrees/feat/src/a.js', '/work/shop-api/.claudette/x', 'C:\\Users\\me\\AppData\\Local\\Temporary\\x'];
  for (const file of projectChanges) assert.equal(after(file), 'stale', file);
  const scratch = ['/tmp/x.txt', '/tmp/a/b/c.js', '/var/tmp/x', '/private/tmp/x', 'C:\\Users\\me\\AppData\\Local\\Temp\\x.txt', 'c:/users/me/appdata/local/temp/claude/x.txt',
    '/home/me/.claude/plans/plan.md', '/work/shop-api/.claude/settings.local.json', '.claude/skills/x/SKILL.md', '/work/shop-api/.claude/worktrees/feat/.claude/settings.json'];
  for (const file of scratch) assert.equal(after(file), 'verified', file);
  // "Scratch" is judged from where the session is: a project that lives under /tmp or in a worktree is still a project.
  assert.equal(after('/tmp/proj/src/b.js', '/tmp/proj'), 'stale');
  assert.equal(after('/work/shop-api/.claude/worktrees/feat/src/b.js', '/work/shop-api/.claude/worktrees/feat'), 'stale');
  assert.equal(after('C:\\Users\\me\\AppData\\Local\\Temp\\proj\\b.js', 'C:\\Users\\me\\AppData\\Local\\Temp\\proj'), 'stale');
});

test('session: the working directory is followed as it moves; the project keeps its first one', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'cd ../shop-web && npm test' }, { text: 'ok' });
  f.cwd = '/work/shop-web';
  edit(f, '/work/shop-web/src/app.js').tool('Read', { file_path: '/work/shop-api/README.md' }, { text: 'x' }).end('Done.');
  const s = load(f);
  assert.deepEqual([s.cwd, s.cwdNow], ['/work/shop-api', '/work/shop-web']);
  assert.deepEqual([...s.files.keys()], ['a.js', 'src/app.js', '/work/shop-api/README.md'], 'ledger paths are relative to where the session was at the time');
  assert.deepEqual(s.events.filter((ev) => ev.k === 'U').map((ev) => ev.detail).slice(2), ['src/app.js', '/work/shop-api/README.md']);
  assert.deepEqual([evidenceFor(s).state, evidenceFor(s).editsAfter], ['none', 2], 'the test ran behind "cd ../shop-web &&", outside the tree the session was in at the time: it is listed and decides nothing');
  assert.deepEqual(evidenceFor(s).runs.map((run) => [run.cmd, run.elsewhere]), [['cd ../shop-web && npm test', true]]);
  const fresh = load(fake().prompt('go'));
  assert.deepEqual([fresh.cwd, fresh.cwdNow], ['/work/shop-api', '/work/shop-api']);
  assert.deepEqual([blank().cwd, blank().cwdNow], [null, null]);
  // An inline sidechain record (older versions) does not move the main session.
  const side = fake().prompt('go');
  side.raw({ type: 'assistant', isSidechain: true, cwd: '/elsewhere', timestamp: new Date(side.clock).toISOString(), message: { id: 'side', content: [{ type: 'text', text: 'x' }] } });
  assert.equal(load(side).cwdNow, '/work/shop-api');
});

test('index: what a subagent changed or checked reaches the evidence of its session', async () => {
  const rewrite = fake().prompt('fix it');
  edit(rewrite).tool('Bash', { command: 'npm test' }, { text: 'ok' })
    .agent({ type: 'general-purpose', description: 'rewrite module', build: (sub) => sub.tool('Write', { file_path: F, content: 'broken' }).end('rewrote') }).end('Done.');
  const checked = fake({ cwd: '/work/checked' }).prompt('fix it')
    .agent({ type: 'general-purpose', description: 'fix and test', build: (sub) => sub.tool('Write', { file_path: '/work/checked/a.js', content: 'fixed' }).tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('fixed') }).end('Done.');
  const broke = fake({ cwd: '/work/broke' }).prompt('fix it');
  edit(broke, '/work/broke/a.js').tool('Bash', { command: 'npx eslint .' }, { text: 'clean' })
    .agent({ type: 'general-purpose', description: 'run tests', build: (sub) => sub.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' }).end('2 failing') }).end('Done.');
  const t = tree(() => [rewrite, checked, broke]);
  const index = mkIndex(t);
  await index.scan();
  const rows = Object.fromEntries(index.overview().sessions.map((r) => [r.id, r]));
  assert.deepEqual([rows[rewrite.id].evidence, rows[checked.id].evidence, rows[broke.id].evidence], ['stale', 'verified', 'failing']);
  assert.deepEqual(rows[rewrite.id].attention.map((a) => [a.code, a.n ?? null]), [['review', null], ['unverified', 1]]);
  assert.deepEqual(rows[broke.id].attention.map((a) => [a.code, a.text]).slice(0, 1), [['failing', 'npm test']]);
  const d = await index.detail(rewrite.id);
  assert.deepEqual([d.evidenceDetail.state, d.evidenceDetail.editsAfter, d.evidenceDetail.checks, d.evidenceDetail.passed], ['stale', 1, { test: 'pass' }, []]);
  const c = (await index.detail(checked.id)).evidenceDetail;
  assert.deepEqual([c.state, c.passed, c.last.cmd, c.last.line, c.last.agentId], ['verified', ['test'], 'npm test', null, checked.agents[0].agentId]);
});

// ── C3: "needs you" must not be missed ──────────────────────────────────────────────────────────
test('status: a registry entry that has not moved since a permission prompt opened does not answer it', () => {
  const s = load(fake().prompt('go').pending('Bash', { command: 'rm -rf dist && npm run build' }));
  const asked = s.lastTs + 1000;
  const st = (registry, hook = { permissionSince: asked }) => inferStatus(s, { now: s.lastTs + 10 * MIN, hook, registry: { alive: true, ...registry }, registryKnown: true });
  const waiting = ['needs_you', 'permission', 'observed'];
  // status · registry updatedAt · expected
  const table = [
    ['busy', asked - 5000, waiting],
    ['busy', asked, waiting],
    ['busy', undefined, waiting],
    ['busy', null, waiting],
    ['busy', asked + 1, ['working', 'busy', 'observed']],
    ['idle', asked - 5000, waiting],
    ['idle', asked, waiting],
    ['idle', asked + 1, ['your_turn', 'turn_done', 'observed']],
    ['waiting', asked - 5000, waiting],
    ['waiting', asked + 1, waiting],
  ];
  for (const [status, updatedAt, expected] of table) assert.deepEqual(pick(st({ status, updatedAt })), expected, `${status}, registry updated ${updatedAt === undefined || updatedAt === null ? 'never' : updatedAt - asked} ms after the prompt`);
  assert.equal(st({ status: 'busy', updatedAt: asked - 5000 }).since, asked, 'waiting since the prompt opened');
  // Without an open prompt the registry is believed as before.
  assert.deepEqual(pick(st({ status: 'busy', updatedAt: 1 }, { permissionSince: null })), ['working', 'busy', 'observed']);
  assert.deepEqual(pick(st({ status: 'idle', updatedAt: 1 }, null)), ['your_turn', 'turn_done', 'observed']);
  assert.deepEqual(pick(st({ status: 'waiting', updatedAt: 1 }, null)), ['needs_you', 'waiting', 'observed']);
});

test('index: the registry timestamp decides between a busy flag and an open permission prompt', async () => {
  const f = fake().prompt('go').pending('Bash', { command: 'git push' }).live('busy');
  const t = tree(() => [f]);
  const index = mkIndex(t, { now: () => f.clock + 5 * MIN });
  index.state.appendEvent(f.id, { event: 'PermissionRequest', tool_name: 'Bash', ts: f.clock + 500 });
  await index.scan();
  const row = () => index.overview().sessions[0];
  assert.deepEqual(pick(row().status), ['needs_you', 'permission', 'observed'], 'the registry was last written before the prompt opened');
  assert.deepEqual([row().attention[0].code, row().attention[0].level], ['permission', 3]);
  const file = path.join(t.root, 'sessions', fs.readdirSync(path.join(t.root, 'sessions'))[0]);
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...reg, statusUpdatedAt: f.clock + 2000, updatedAt: f.clock + 2000 }));
  assert.deepEqual(await index.scan(), [f.id], 'the registry moving on is a visible change');
  assert.deepEqual(pick(row().status), ['working', 'busy', 'observed'], 'rewritten after the prompt: it was answered');
});

// ── C4 ──────────────────────────────────────────────────────────────────────────────────────────
test('index: sessions with no events or no timestamps do not break raw, search or timeline', async () => {
  const root = tmpDir('centaur-claude-');
  const dir = path.join(root, 'projects', '-work-odd');
  fs.mkdirSync(dir, { recursive: true });
  const write = (id, lines) => fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + (lines.length ? '\n' : ''));
  write('empty', []);
  write('blank', ['', '   ', 'not json']);
  write('unknown-only', [{ type: 'quantum-flux' }]);
  write('no-clock', [
    { type: 'user', message: { role: 'user', content: 'hello there' } },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Exit code 1', is_error: true }] } },
    { type: 'system', subtype: 'compact_boundary' },
    { type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 't2', name: 'Agent', input: {} }] } },
    `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t3","name":"mcp__x__y","input":${DEEP}}]}}`,
  ]);
  const index = mkIndex({ root, home: tmpDir('centaur-home-') });
  await index.scan();
  const ids = ['empty', 'blank', 'unknown-only', 'no-clock', 'no-such-session'];
  for (const since of [0, -1, T0, NaN, undefined, null, 'yesterday']) {
    const tl = index.timeline(since);
    assert.ok(Number.isFinite(tl.since) && Array.isArray(tl.lanes), `timeline(${since})`);
    assert.doesNotThrow(() => JSON.stringify(tl));
  }
  assert.deepEqual(index.timeline(0).lanes.map((l) => [l.id, l.firstTs, l.lastTs, l.turns.length]).sort(), [['blank', null, null, 0], ['empty', null, null, 0], ['no-clock', null, null, 1], ['unknown-only', null, null, 0]]);
  assert.deepEqual(index.search('hello').map((h) => [h.id, h.line, h.ts, h.kind]), [['no-clock', 0, null, 'P']]);
  for (const q of ['npm', 'zzzz', '', ' ', null, undefined, 42, {}, JSON.parse(HOSTILE)]) assert.ok(Array.isArray(index.search(q)), `search(${JSON.stringify(q)})`);
  for (const id of ids) {
    for (const range of [undefined, {}, { from: 0, to: 5 }, { from: NaN, to: NaN }, { from: -3, to: -1 }, { from: 2 }, { to: 1 }, { from: 1.5, to: 2.5 }, { from: '1', to: null }, { agentId: 'nobody' }, { from: 0, to: 9, full: true }]) {
      let rows;
      await assert.doesNotReject(async () => { rows = await index.raw(id, range); }, `raw(${id}, ${JSON.stringify(range)})`);
      assert.ok(Array.isArray(rows));
      assert.doesNotThrow(() => JSON.stringify(rows), `raw(${id}, ${JSON.stringify(range)}) can be sent`);
    }
    await assert.doesNotReject(index.detail(id), `detail(${id})`);
  }
  assert.deepEqual((await index.raw('no-clock', { from: 0, to: 2 })).map((r) => [r.line, r.record.type]), [[0, 'user'], [1, 'assistant'], [2, 'user']]);
  assert.equal((await index.raw('no-clock', { from: 5, to: 5 })).length, 1, 'a record nested too deeply to print is still answered');
  fs.rmSync(path.join(dir, 'no-clock.jsonl'));
  assert.deepEqual(await index.raw('no-clock', { from: 0, to: 2 }), [], 'the transcript vanished after it was indexed');
});

test('index: the resume hint points at the directory the session is in now', async () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'cd ../shop-web' }, { text: '' });
  f.cwd = '/work/shop-web';
  edit(f, '/work/shop-web/src/app.js').end('Done.');
  const stay = fake({ cwd: '/work/stay' }).prompt('go').end('Done.');
  const t = tree(() => [f, stay]);
  const index = mkIndex(t);
  await index.scan();
  const d = await index.detail(f.id);
  assert.deepEqual(d.resume, { command: `claude --resume ${f.id}`, cwd: '/work/shop-web' });
  assert.deepEqual([d.project, d.cwd, d.files.map((x) => x.path).sort()], ['shop-api', '/work/shop-api', ['a.js', 'src/app.js']]);
  assert.deepEqual((await index.detail(stay.id)).resume, { command: `claude --resume ${stay.id}`, cwd: '/work/stay' });
});
