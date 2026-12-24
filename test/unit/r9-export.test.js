// Round 9, the export. A masked export reads exactly what an unmasked one reads and shows no piece of
// a recognised secret — also where an id, a status or a model id holds one, whatever its length (X1);
// where a subagent's id is taken from the text of its result (X2); and in what the model keeps without
// cutting it through the mask: the hook's last event, the project and the transcript's path, the keys of
// the agents map, and a token glued to a name by "_" (X3). The core takes its clock from its caller (X4), and the
// autopilot's core takes nothing from the platform or from outside src/core (rule 3).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { growth, tmpDir, fake, load } from '../helpers.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { runSnapshot } from '../../src/snapshot/snapshot.js';
import * as redaction from '../../src/core/redact.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionScore } from '../../src/core/attention.js';
import { State } from '../../src/store/state.js';

const { redact, redactDeep } = redaction;
const MASK = '‹redacted›';
const CORE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'core');

// Secrets are written with letters of which nothing else in an export holds three in a row (as in rounds
// 7 and 8): three of them in a row in a masked file are a piece of a secret.
const LETTERS = 'QXJKVYWZPB';
const PIECE = new RegExp(`[${LETTERS}]{3}`, 'g');
let seed = 20261203;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 8; };
const body = (n) => { let out = ''; while (out.length < n) out += LETTERS[rnd() % 10]; return out; };
const pieces = (data) => JSON.stringify(data).match(PIECE) ?? [];

const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
/** The data a snapshot file embeds, with the temporary directories it names taken out (their random names are letters too). */
const embedded = (html, ...dirs) => {
  const json = /window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(html)[1];
  return JSON.parse(dirs.reduce((t, d) => t.split(JSON.stringify(d).slice(1, -1)).join('<tmp>'), json));
};
/**
 * The real export of a tree, masked or not, as the data it embeds. The fleet's registry entries name made-up pids, so
 * the exports read them against a process table where none runs: two exports of one tree read the same, whatever this
 * machine runs between them.
 */
async function exported(root, redacted, home = tmpDir('centaur-home-')) {
  const out = path.join(tmpDir('centaur-out-'), 'snap.html');
  await quiet(() => runSnapshot({ root: [root], home, out, redact: redacted, days: 100_000, isAlive: () => false, procStartOf: () => null }));
  return embedded(fs.readFileSync(out, 'utf8'), root, home);
}

/** A status as a reading: the words the tower acts on, and "something else" — which text it is, is only shown. */
const KNOWN = new Set(['pending', 'in_progress', 'completed', 'failed', 'running', 'quiet', 'async_launched', 'killed', 'busy', 'idle', 'waiting']);
const word = (v) => (v == null ? null : KNOWN.has(v) ? v : 'other');

/**
 * Everything a reader takes from an export about how the work went, and nothing it only shows. A subagent is
 * found the way the page finds it: under `<session id>/<agent id>` as its row names them.
 */
function readings(data) {
  const turn = (t) => [t.n, t.state, t.human, t.wake, t.interrupted, t.stats, t.phases.length];
  const command = (c) => [c.line, c.category, c.ok, c.masked, c.mutating, c.elsewhere, c.background, c.exit, c.interrupted];
  const detail = (d) => ({
    commands: d.commands.map(command), files: d.files.map((f) => [f.reads, f.edits, f.writes, f.added, f.removed]),
    counts: d.counts, lines: d.lines, story: d.story.turns.map(turn), context: [d.context.window, d.context.pct],
  });
  const sessions = {};
  for (const s of data.overview.sessions) {
    const d = data.sessions[s.id];
    const ev = d.evidenceDetail;
    sessions[s.id] = {
      status: [s.status.state, s.status.reason, s.status.basis], evidence: s.evidence,
      attention: s.attention.map((a) => [a.code, a.level, a.n ?? null]), counts: s.counts, agents: s.agents,
      taskProgress: [s.taskProgress.done, s.taskProgress.total, s.taskProgress.active !== null],
      activity: [s.activity.tool?.cls ?? null, s.activity.task !== null], context: [s.context.window, s.context.pct],
      evidenceDetail: [ev.state, ev.checks, ev.passed, ev.editsAfter, ev.runs.map((r) => [r.category, r.outcome, r.exit, r.elsewhere])],
      tasks: d.tasks.map((t) => [word(t.status), (t.blockedBy ?? []).length]), taskLog: d.taskLog.map((e) => word(e.status)),
      background: d.background.map((b) => [word(b.status), b.endTs !== null]),
      agentRows: d.agents.map((a) => [word(a.status), a.background, a.tools, a.errors, a.hasTranscript, a.workflow !== null]),
      agentDetails: d.agents.filter((a) => a.hasTranscript).map((a) => { const x = data.agents[`${s.id}/${a.agentId}`]; return x ? detail(x) : 'missing'; }),
      badLines: d.badLines, recordErrors: d.recordErrors, ...detail(d),
    };
  }
  const lanes = data.timeline.lanes.map((l) => [l.id, l.state, l.turns.map((t) => t.state), l.errors.length, l.agents.map((a) => word(a.status))]);
  return { sessions, agents: Object.keys(data.agents).length, lanes };
}

const END = Date.now() - 2 * 3_600_000;
let made = 0;
const nextId = () => { made += 1; return `${String(made).padStart(8, '0')}-ffff-4fff-8fff-000000000000`; };
/** A session that starts with an edit; `act` adds the rest. `end`: the turn ends with a report. */
function session(act, { end = true, cwd = '/work/shop-api' } = {}) {
  const f = new FakeSession({ id: nextId(), cwd, start: END - 600_000 });
  f.prompt('Fix the bug.').tool('Edit', { file_path: `${cwd}/src/a.js`, old_string: 'a', new_string: 'b' }, { text: 'The file has been updated.' });
  act(f);
  if (end) f.end('Done.');
  return f.endAt(END);
}
/** Tool calls issued together, then their results in the order given — each call with an id of its own choosing. */
function parallel(f, calls, order = calls.map((_, i) => i)) {
  f.openMsg = null;
  for (const c of calls) f.block({ type: 'tool_use', id: c.id, name: c.name, input: c.input }, 'tool_use');
  f.openMsg = null;
  f.tick(900);
  for (const i of order) {
    const c = calls[i];
    const r = f.base('user');
    r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: c.id, content: c.error ?? c.text ?? '', is_error: c.error !== undefined }] };
    if (c.structured) r.toolUseResult = c.structured;
    f.records.push(r);
    f.tick(300);
  }
  return f;
}
const PASSED = { text: 'Tests: 12 passed' };
/** writeTree, then the ids a session's task files hold put in place (`taskIds`): a file is named by its number, not its id. */
function writeFleet(root, fleet) {
  writeTree(root, fleet);
  for (const f of fleet) {
    for (const [i, id] of (f.taskIds ?? []).entries()) {
      const file = path.join(root, 'tasks', f.id, `${i + 1}.json`);
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), id }));
    }
  }
  return root;
}

// ── X1: an id, a status or a model id that holds a secret ───────────────────────────────────────
// Every shape the masker knows that can stand in an id, and where it starts relative to the cut: d
// characters of it before the cut (negative: wholly after it, where the unmasked model cannot see it either).
const SHAPES = [
  ['npm_', () => `npm_${body(40)}`],
  ['ghp_', () => `ghp_${body(36)}`],
  ['AIza', () => `AIza${body(39)}`],
  ['JWT', () => `eyJ${body(12)}.${body(12)}.${body(12)}`],
  ['TOKEN=', () => `TOKEN=${body(16)}`],
  ['sk-ant-', () => `sk-ant-${body(24)}`],
  ['xoxb-', () => `xoxb-${body(20)}`],
];
const PLACES = [null, -6, 1, 9, 30];          // null: the whole value is shorter than the cut
/** Two values that differ only inside the secret they hold. */
function pair(cut, d, shape) {
  const lead = d === null ? 'id' : 'x'.repeat(Math.max(1, cut - d - 1));
  const tail = d === null ? '' : '-tail';
  return [`${lead}-${shape()}${tail}`, `${lead}-${shape()}${tail}`];
}
// What is read by an id or a status, and with which cut. Each builds one session from a pair.
const SCENES = [
  ['two checks at once, the second fails', 200, (a, b) => session((f) => parallel(f, [{ id: a, name: 'Bash', input: { command: 'npm test' }, ...PASSED }, { id: b, name: 'Bash', input: { command: 'npm run test:e2e' }, error: 'Exit code 1\nTests: 3 failed' }]))],
  ['two checks at once, results reversed', 200, (a, b) => session((f) => parallel(f, [{ id: a, name: 'Bash', input: { command: 'npm test' }, error: 'Exit code 1\nTests: 3 failed' }, { id: b, name: 'Bash', input: { command: 'npm run lint' }, text: 'ok' }], [1, 0]))],
  ['a question and a command at once', 200, (a, b) => session((f) => {
    f.openMsg = null;
    f.block({ type: 'tool_use', id: a, name: 'AskUserQuestion', input: { questions: [{ question: 'Deploy?' }] } }, 'tool_use');
    f.block({ type: 'tool_use', id: b, name: 'Bash', input: { command: 'git status' } }, 'tool_use');
    f.tick(900);
    const r = f.base('user');
    r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: b, content: 'clean', is_error: false }] };
    f.records.push(r);
  }, { end: false })],
  ['two task ids', 64, (a, b) => session((f) => f.tool('TaskUpdate', { taskId: a, status: 'in_progress', subject: 'first' }, { text: 'ok' }).tool('TaskUpdate', { taskId: b, status: 'completed', subject: 'second' }, { text: 'ok' }))],
  ['two statuses of one task', 64, (a, b) => session((f) => f.tool('TaskUpdate', { taskId: '1', status: a, subject: 's' }, { text: 'ok' }).tool('TaskUpdate', { taskId: '1', status: b }, { text: 'ok' }))],
  ['two statuses of a todo', 64, (a, b) => session((f) => f.tool('TodoWrite', { todos: [{ content: 'c', activeForm: 'c', status: a }] }, { text: 'ok' }).tool('TodoWrite', { todos: [{ content: 'c', activeForm: 'c', status: b }] }, { text: 'ok' }))],
  ['a created task and its update', 64, (a, b) => session((f) => f.tool('TaskCreate', { subject: 's', description: 'd' }, { text: 'Task created', structured: { task: { id: a } } }).tool('TaskUpdate', { taskId: b, status: 'in_progress' }, { text: 'ok' }))],
  ['an agent and a notice for another', 64, (a, b) => session((f) => f.tool('Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose', run_in_background: true }, { text: 'launched', structured: { agentId: a, status: 'async_launched', isAsync: true } }).notify(b))],
  ['an agent and its own notice', 64, (a) => session((f) => f.tool('Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose', run_in_background: true }, { text: 'launched', structured: { agentId: a, status: 'async_launched', isAsync: true } }).notify(a, { status: 'failed' }))],
  ['two agents\' statuses', 64, (a, b) => session((f) => f.tool('Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose' }, { text: 'done', structured: { agentId: 'a1', status: a } }).tool('Agent', { description: 'e', prompt: 'p', subagent_type: 'general-purpose' }, { text: 'done', structured: { agentId: 'a2', status: b } }))],
  ['a workflow and its notice', 64, (a, b) => session((f) => f.tool('Workflow', { script: 'x' }, { text: 'launched', structured: { status: 'async_launched', taskId: a, runId: b, taskType: 'local_workflow', workflowName: 'w' } }).notify(a))],
  ['a workflow launched twice', 64, (a, b) => session((f) => f.tool('Workflow', { script: 'x' }, { text: 'launched', structured: { status: 'async_launched', taskId: a, runId: 'r1', taskType: 'local_workflow', workflowName: 'w' } }).tool('Workflow', { script: 'y' }, { text: 'launched', structured: { status: 'async_launched', taskId: b, runId: 'r2', taskType: 'local_workflow', workflowName: 'w' } }))],
  ['a wake\'s status', 64, (a) => session((f) => { f.say('x'); f.wake('task', { taskId: 't1', status: a }); f.say('ok'); })],
  // The files are named 1.json, 2.json…; the ids are what they hold (see writeFleet).
  ['task files', 300, (a, b) => session((f) => { f.setTasks([{ subject: 's', status: 'in_progress' }, { subject: 't', status: a }, { subject: 'u', status: b }]); f.taskIds = [a, b]; f.tasks[2].blockedBy = [a, b]; })],
  ['a registry entry', 300, (a) => session((f) => f.live(a), { end: false })],
];

test('X1: ids, statuses and model ids that differ only inside a secret read in a masked export as they read unmasked, and no piece of the secret is in the file', async () => {
  const root = tmpDir('centaur-claude-');
  const fleet = [];
  for (const [, cut, scene] of SCENES) {
    for (const [, shape] of SHAPES) for (const d of PLACES) fleet.push(scene(...pair(cut, d, shape)));
  }
  // The model id: the context gauge reads "[1m]" from it, before, across or after the cut.
  for (const [, shape] of SHAPES) {
    for (const d of PLACES) {
      for (const wide of ['', '-[1m]']) {
        fleet.push(session((f) => { f.model = `claude-${pair(200, d, shape)[0]}${wide}`; f.context = 180_000; f.say('Working on it.'); }));
      }
    }
  }
  writeFleet(root, fleet);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.equal(masked.overview.sessions.length, fleet.length);
  assert.ok(pieces(plain).length > fleet.length, 'unmasked, the secrets are in the export');
  const a = readings(plain);
  const b = readings(masked);
  const differ = Object.keys(a.sessions).filter((id) => JSON.stringify(a.sessions[id]) !== JSON.stringify(b.sessions[id]));
  assert.deepEqual(differ.map((id) => [id, a.sessions[id], b.sessions[id]]), [], 'sessions that read differently once masked');
  assert.deepEqual(b, a);
  assert.deepEqual(pieces(masked), [], 'pieces of secrets in the masked export');
});

test('X1: the parallel checks of the finding: masked, the failing one is still failing', async () => {
  const root = tmpDir('centaur-claude-');
  const long = () => `toolu_${'x'.repeat(170)}-npm_${body(40)}`;
  const f = session((x) => parallel(x, [{ id: long(), name: 'Bash', input: { command: 'npm test' }, ...PASSED }, { id: long(), name: 'Bash', input: { command: 'npm run test:e2e' }, error: 'Exit code 1\nTests: 3 failed' }]));
  writeTree(root, [f]);
  const masked = await exported(root, true);
  const row = masked.overview.sessions[0];
  assert.equal(row.evidence, 'failing');
  assert.deepEqual(masked.sessions[row.id].commands.map((c) => [c.ok, c.exit]), [[true, 0], [false, 1]]);
  // Each call keeps an id of its own, and nothing of the token.
  const [one, two] = masked.sessions[row.id].commands.map((c) => c.id);
  assert.notEqual(one, two);
  assert.deepEqual(pieces(masked), []);
});

test('X1: an id is kept as written unless it could show a piece of a secret; then it is one stand-in, the same for the same value', () => {
  const { sealed, keptId } = redaction;
  const mask = (v) => redactDeep(v);
  assert.equal(sealed('toolu_01ABCdef', mask), 'toolu_01ABCdef', 'nothing recognised: as written');
  assert.equal(sealed('toolu_01ABCdef', null), 'toolu_01ABCdef', 'no mask (the live tower): as written');
  const secret = `id-npm_${body(40)}`;
  const one = sealed(secret, mask);
  assert.match(one, /^‹redacted›#[0-9a-f]{32}$/);
  assert.equal(sealed(secret, mask), one, 'the same value, the same stand-in');
  assert.notEqual(sealed(`id-npm_${body(40)}`, mask), one, 'another value, another stand-in');
  assert.equal(sealed(one, mask) === one, false, 'a value that holds the mask is not taken for a stand-in: a written "‹redacted›#…" cannot pose as another value');
  // A value cut short may end in the head of a secret that what was cut would have completed: it is never shown.
  const cut = keptId(`${'x'.repeat(190)}-npm_${body(40)}`, 200, mask);
  assert.match(cut, /^‹redacted›#[0-9a-f]{32}$/);
  assert.equal(keptId(`${'x'.repeat(250)}`, 200, mask), keptId(`${'x'.repeat(260)}`, 200, mask), 'cut alike, kept alike — as unmasked');
  assert.equal(keptId('in_progress', 64, mask), 'in_progress');
  // The stand-in's digest is SHA-256 of the UTF-16 code units, written in plain JavaScript: two lone surrogates are two values.
  for (const text of [`héllo ✓ 𝄞 ${'x'.repeat(300)}…`, 'a\ud800…', 'a\ud801…']) {
    assert.equal(sealed(text, mask), `${MASK}#${crypto.createHash('sha256').update(Buffer.from(text, 'utf16le')).digest('hex').slice(0, 32)}`);
  }
  assert.notEqual(sealed('a\ud800…', mask), sealed('a\ud801…', mask));
});

test('X1: sealing stays linear on an id of a megabyte', () => {
  const { keptId } = redaction;
  const mask = (v) => redactDeep(v);
  const make = (n) => `id-${'a'.repeat(n)}-npm_${'Q'.repeat(40)}`;
  const g = growth(make(1_000_000), make(250_000), (id) => { keptId(id, Infinity, mask); });
  assert.ok(g.ok, g.detail);
});

// ── X2: an agent's id read from its result's text ───────────────────────────────────────────────
test('X2: an agent id taken from the text of its result shows no head of a key', async () => {
  const root = tmpDir('centaur-claude-');
  const said = (text) => session((f) => f.tool('Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose', run_in_background: true }, { text, structured: { status: 'async_launched', isAsync: true } }));
  const fleet = [
    said(`Async agent launched successfully.\nagentId: AIza${body(10)}-${body(26)}`),
    said(`Async agent launched successfully.\nagentId: eyJ${body(12)}.${body(12)}.${body(12)}`),
    said(`Async agent launched successfully.\nagentId: AKIA${body(16)}`),
    said(`Async agent launched successfully.\nagentId: ghp_${body(36)}`),
    said(`-----BEGIN RSA PRIVATE KEY-----\nagentId: ${body(20)}\nMIIEowIBAAKCAQEAx9f1aB2cD3eF4gH5iJ6kL7mN8oP9q\n-----END RSA PRIVATE KEY-----`),
    said(`config: password: "agentId: ${body(20)}"`),
  ];
  // The id as Claude Code writes it, linking the row to the subagent's transcript.
  const linked = session((f) => f.agent({ type: 'general-purpose', description: 'Look', background: true, build: (sub) => sub.end('Found it.') }));
  const result = linked.records.find((r) => r.toolUseResult?.agentId);
  const { agentId } = result.toolUseResult;
  delete result.toolUseResult.agentId;
  result.message.content[0].content = `Async agent launched successfully.\nagentId: ${agentId}`;
  fleet.push(linked);
  writeTree(root, fleet);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.deepEqual(readings(masked), readings(plain));
  assert.deepEqual(pieces(masked), [], 'pieces of secrets in the masked export');
  // Unmasked — the live tower — the id is read as it always was.
  assert.equal(plain.sessions[fleet[0].id].agents[0].agentId.slice(0, 4), 'AIza');
  const row = (data) => data.sessions[data.overview.sessions.find((s) => s.id === linked.id).id].agents[0];
  assert.equal(row(plain).agentId, agentId, 'an id written as Claude Code writes it is read');
  assert.equal(row(masked).agentId, agentId);
  assert.equal(row(masked).hasTranscript, true);
});

test('X2: an agent id shown as a stand-in because of the text around it is still matched as it is written', async () => {
  const root = tmpDir('centaur-claude-');
  const launch = (f, text) => f.tool('Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose', run_in_background: true }, { text, structured: { status: 'async_launched', isAsync: true } });
  // "Bearer <token>" is masked whole: the word after "agentId: " is shown as a stand-in, and its notice still closes it.
  const bearer = session((f) => launch(f, `agentId: Bearer ${body(30)}`).notify('Bearer', { status: 'failed' }));
  // An id inside a private key block names a subagent whose transcript is there: the row still finds it.
  const keyed = session((f) => f.agent({ type: 'general-purpose', description: 'Look', background: true, build: (sub) => sub.end('Found it.') }));
  const result = keyed.records.find((r) => r.toolUseResult?.agentId);
  const id = result.toolUseResult.agentId;
  delete result.toolUseResult.agentId;
  result.message.content[0].content = `-----BEGIN RSA PRIVATE KEY-----\nagentId: ${id}\nMIIEowIBAAKCAQEAx9f1aB2cD3eF4gH5iJ6kL7mN8oP9q\n-----END RSA PRIVATE KEY-----`;
  delete keyed.agents[0].meta.toolUseId;          // found by its id alone
  // A task's number read from its result's text inside a quoted password: shown as a stand-in, updated as the number.
  const numbered = session((f) => f.tool('TaskCreate', { subject: 'Rotate it', description: 'd' }, { text: `password: "Task #${'7'.repeat(9)} ${body(12)}"` })
    .tool('TaskUpdate', { taskId: '7'.repeat(9), status: 'in_progress' }, { text: 'ok' }));
  writeTree(root, [bearer, keyed, numbered]);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.deepEqual(readings(masked), readings(plain));
  assert.deepEqual(plain.sessions[numbered.id].tasks.map((t) => [t.id, t.status]), [['7'.repeat(9), 'in_progress']]);
  assert.deepEqual(masked.sessions[numbered.id].tasks.map((t) => [t.id.slice(0, 11), t.status]), [['‹redacted›#', 'in_progress']]);
  assert.equal(plain.sessions[bearer.id].agents[0].status, 'failed');
  assert.equal(masked.sessions[bearer.id].agents[0].status, 'failed');
  assert.match(masked.sessions[bearer.id].agents[0].agentId, /^‹redacted›#/);
  assert.deepEqual(masked.sessions[keyed.id].agents.map((a) => a.hasTranscript), [true]);
  assert.deepEqual(pieces(masked), []);
});

// ── X3: what the model keeps whole, and the keys of what is exported ────────────────────────────
test('X3: the hook\'s last event is masked before it is cut', async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const state = new State(home);
  const fleet = [];
  for (const d of [1, 9, 20, 41]) {
    for (const shape of [() => `npm_${body(40)}`, () => `ghp_${body(36)}`]) {
      const f = session(() => {});
      fleet.push(f);
      state.appendEvent(f.id, { event: `${'x'.repeat(300 - d - 1)}-${shape()}`, ts: END });
    }
  }
  writeTree(root, fleet);
  const plain = await exported(root, false, home);
  const masked = await exported(root, true, home);
  assert.ok(pieces(plain).length >= fleet.length);
  assert.deepEqual(readings(masked), readings(plain));
  for (const s of masked.overview.sessions) assert.equal(masked.sessions[s.id].hook.count, 1);
  assert.deepEqual(pieces(masked), []);
});

test('X3: the project and the transcript\'s path show nothing the masked cwd hides', async () => {
  const root = tmpDir('centaur-claude-');
  const cwds = [`/work/deploy/TOKEN=${body(8)}/${body(20)}`, `/work/whsec_${body(24)}/app`, `/work/ghp_${body(36)}`, `/work/x/npm_${body(40)}/api`];
  const fleet = cwds.map((cwd) => session(() => {}, { cwd }));
  writeTree(root, fleet);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.deepEqual(readings(masked), readings(plain));
  assert.ok(pieces(plain).length > 0);
  assert.deepEqual(pieces(masked), []);
  // Where the cwd is known, what is not secret in it still names the project.
  const deploy = masked.overview.sessions.find((s) => s.id === fleet[0].id);
  assert.equal(deploy.project, `TOKEN=${MASK}`);
  assert.match(masked.sessions[deploy.id].file, new RegExp(`-work-deploy-TOKEN-${MASK}`));
  assert.equal(masked.overview.sessions.find((s) => s.id === fleet[3].id).project, 'api');
});

test('X3: an agent id that holds a token is masked alike in the agents map\'s key and in its row', async () => {
  const root = tmpDir('centaur-claude-');
  const f = session((x) => x.agent({ type: 'general-purpose', description: 'Look', build: (sub) => sub.tool('Bash', { command: 'npm test' }, PASSED).end('Found it.') }));
  const token = `ghp_${body(36)}`;
  const was = f.agents[0].agentId;
  f.agents[0].agentId = token;
  for (const r of [...f.records, ...f.agents[0].records]) {
    if (r.agentId === was) r.agentId = token;
    if (r.toolUseResult?.agentId === was) r.toolUseResult.agentId = token;
  }
  writeTree(root, [f]);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.deepEqual(readings(masked), readings(plain));
  assert.ok(pieces(plain).length > 0);
  assert.deepEqual(pieces(masked), []);
  const [row] = masked.sessions[f.id].agents;
  assert.equal(row.hasTranscript, true);
  assert.deepEqual(Object.keys(masked.agents), [`${f.id}/${row.agentId}`]);
});

test('X3: a token glued to a tool\'s name by "_" is masked in the name and in every key made from it', async () => {
  const root = tmpDir('centaur-claude-');
  const f = session((x) => x.tool(`mcp__srv__ghp_${body(36)}`, { q: 1 }, { text: 'ok' }).tool(`mcp__db__npm_${body(40)}`, { q: 2 }, { text: 'ok' }));
  writeTree(root, [f]);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.deepEqual(readings(masked), readings(plain));
  assert.ok(pieces(plain).length > 0);
  assert.deepEqual(pieces(masked), []);
  assert.deepEqual(Object.keys(masked.sessions[f.id].tools).sort(), ['Edit', `mcp__db__${MASK}`, `mcp__srv__${MASK}`]);
  const steps = masked.sessions[f.id].story.turns.flatMap((t) => t.phases.flatMap((p) => p.steps));
  assert.equal(steps.filter((s) => s.cls === 'mcp').length, 1, 'read as MCP calls, masked or not');
});

test('X3: the token rules match a token right after "_", and a key is masked as its value would be', () => {
  const cases = [
    [`mcp__srv__ghp_${'a1'.repeat(18)}`, `mcp__srv__${MASK}`],
    [`x_npm_${'a1'.repeat(20)}`, `x_${MASK}`],
    [`x_sk-ant-${'a1'.repeat(10)}`, `x_${MASK}`],
    [`x_AKIA${'A1'.repeat(8)}_y`, `x_${MASK}_y`],
    [`x_eyJ${'a1'.repeat(5)}.${'a1'.repeat(5)}.${'a1'.repeat(5)}`, `x_${MASK}`],
    [`x_xoxb-${'a1'.repeat(6)}`, `x_${MASK}`],
    [`x_AIza${'a1'.repeat(18)}`, `x_${MASK}`],
    [`x_https://me:pw12345678@h.example`, `x_https://me:${MASK}@h.example`],
  ];
  for (const [text, want] of cases) {
    assert.equal(redact(text), want, text);
    assert.equal(redact(want), want, `masking twice changes nothing: ${want}`);
  }
  // As before: inside a word the head of a token is a word.
  assert.equal(redact(`xghp_${'a1'.repeat(18)}`), `xghp_${'a1'.repeat(18)}`);
  const key = `mcp__srv__ghp_${'a1'.repeat(18)}`;
  assert.deepEqual(redactDeep({ tools: { [key]: 2, Bash: 1 }, names: [{ [key]: key }] }), { tools: { [`mcp__srv__${MASK}`]: 2, Bash: 1 }, names: [{ [`mcp__srv__${MASK}`]: `mcp__srv__${MASK}` }] });
  // "__proto__" is an ordinary key, masked or not.
  assert.deepEqual(Object.keys(redactDeep(JSON.parse('{"__proto__": 1, "a": 2}'))), ['__proto__', 'a']);
  // A short key of word characters and dashes is passed over unread: no rule changes one. The shortest token is 15 characters.
  assert.equal(redact(`xoxb-${'a1'.repeat(5)}`), `${MASK}`);
  assert.equal(redact(`xoxb-${'a1'.repeat(4)}a`), `xoxb-${'a1'.repeat(4)}a`);
  const shortest = ['sk-ant-', 'sk-', 'sk_live_', 'rk_test_', 'ghp_', 'github_pat_', 'glpat-', 'glptt-', 'whsec_', 'npm_', 'hf_', 'AIza', 'AKIA', 'xoxb-', 'xoxa-'];
  for (const head of shortest) {
    for (let n = 0; head.length + n <= 14; n += 1) {
      const key = `${head}${'A1b2C3d4E5f6G7'.slice(0, n)}`;
      assert.equal(redact(key), key, `a key of ${key.length} characters is never masked: ${key}`);
    }
  }
});

test('X3: masking keys stays linear', () => {
  const make = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`key_${i}_ghp_${'a1'.repeat(18)}`, { id: i, status: 'ok' }]));
  const large = make(40_000);
  const small = make(10_000);
  const sizes = new Map([[large, 4 * 40_000], [small, 4 * 10_000]]);
  const g = growth({ length: sizes.get(large), obj: large }, { length: sizes.get(small), obj: small }, (x) => { redactDeep(x.obj); });
  assert.ok(g.ok, g.detail);
});

// ── X4: the clock is the caller's ───────────────────────────────────────────────────────────────
test('X4: the core reads no clock of its own: status and attention take `now` from the caller, or refuse', () => {
  const s = load(fake().prompt('go').end('done'));
  assert.throws(() => inferStatus(s, {}), TypeError);
  assert.throws(() => inferStatus(s), TypeError);
  assert.throws(() => attentionScore([{ code: 'review', level: 1, since: 0 }]), TypeError);
  assert.throws(() => attentionScore([]), TypeError);
  assert.equal(inferStatus(s, { now: s.lastTs + 1000 }).state, 'your_turn');
  assert.equal(attentionScore([{ code: 'review', level: 1, since: 0 }], 60_000), 1001);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
  const files = walk(CORE);
  assert.ok(files.some((f) => f.endsWith(path.join('pilot', 'release.js'))), 'the walk reaches src/core/pilot/');
  for (const file of files) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Date\.now\s*\(|new Date\s*\(\s*\)|performance\.now/, `${path.relative(CORE, file)} reads the clock`);
});

// What a core module of the autopilot loads that it may not, as sentences; none is what it may. It reads the raw source
// text: every `from` or `import` not right after an ASCII letter or digit, `_`, `$` or `.`, then white space or none
// (line breaks too), then a quote — either quote, `export … from` too — is a load of what the quotes hold, and only a
// relative path inside src/core passes: a bare name ('crypto', 'fs') is the platform's or a package's, whatever
// path.resolve would make of it. `import` then white space or none then `(` is refused outright, as a load at run time.
// That is not how scripts/hook-closure.js reads a module (it blanks comments, strings and regular expressions first):
// here a comment or a string that reads like a load counts as one, a false alarm, and a comment between the word and
// the quote (`from /* … */ 'x'`) hides a load, a miss.
function strayLoads(file, src) {
  const name = path.relative(CORE, file);
  const out = [];
  for (const [, from] of src.matchAll(/(?<![\w$.])(?:from|import)\s*['"]([^'"]+)['"]/g)) {
    if (!/^\.{1,2}\//.test(from)) out.push(`${name} loads ${from}, which is no relative path`);
    else if (!path.resolve(path.dirname(file), from).startsWith(CORE + path.sep)) out.push(`${name} imports ${from} from outside src/core`);
  }
  if (/(?<![\w$.])import\s*\(/.test(src)) out.push(`${name} imports at run time`);
  return out;
}

test('the autopilot\'s core: its modules load nothing but a relative path inside src/core — no node: module, no bare name, no load at run time (rule 3)', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
  const files = [...walk(path.join(CORE, 'pilot')), path.join(CORE, 'partition.js'), path.join(CORE, 'refs.js')];
  assert.ok(files.some((f) => f.endsWith(path.join('pilot', 'record.js'))), 'the walk reaches src/core/pilot/record.js');
  for (const file of files) assert.deepEqual(strayLoads(file, fs.readFileSync(file, 'utf8')), []);
});

test('the autopilot\'s core: the check refuses every way a module loads another that it may not, and passes a relative path inside src/core', () => {
  const file = path.join(CORE, 'pilot', 'example.js');
  for (const src of [
    "import { createHash } from 'crypto';",
    'import fs from "node:fs";',
    "import 'node:fs';",
    "export { State } from '../../store/state.js';",
    "import {\n  createTower,\n} from '../../server/http.js'",
    "const { sha256 } = await import('../redact.js');",
  ]) assert.notDeepEqual(strayLoads(file, src), [], src);
  assert.deepEqual(strayLoads(file, "import { sha256 } from '../redact.js';\nimport { KINDS } from \"./gauge.js\";"), []);
});
