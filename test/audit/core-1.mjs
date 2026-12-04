// core-1 — One transcript record with an unexpectedly typed field must not take the fleet down.
//
//   node core-1.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): a record such as AskUserQuestion with `questions` as a JSON string threw
// inside the reducer. Every scan then aborted at that session: sessions after it were never read
// again (a later session's real question never became "needs you"), the lines before the bad record
// were ingested again on every tick, /api/health stayed clean, and `centaur tower`, `centaur doctor`
// and `centaur snapshot` exited 1 on that tree.
//
// What this script does, for each of the finding's five records and for ~70 further mistyped records:
//   two sessions A and Z are indexed; A then writes a normal record and the odd one, Z asks a real
//   question ("운영 DB를 지워도 될까요?"). A user must then get: scans that complete, Z as
//   needs_you/question, A's line count equal to what is on disk (and not growing), overview, detail,
//   timeline and search answers that can be produced and serialised, and a freshly started index that
//   works too.
//   Two more variations replace a transcript by a directory (an I/O error instead of a typed field).
// Then, with the finding's own record, the real CLI: a running tower must show Z's question, a restart
// must come up, and doctor and snapshot must not crash.
//
// Differences between the trees: none in what is driven here (Index.scan/overview/detail/health, the
// CLI and GET /api/overview exist in both). The current tree adds health().recordErrors and row.error;
// they are read when present and not required. Trees with one-time tickets (D32) print a #ticket=
// link instead of #token=, which the script claims for the token.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// ── harness ─────────────────────────────────────────────────────────────────────────────────────
const root = path.resolve(process.argv[2] ?? '');
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
let tmp = null;
const cleanups = [];
const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
let finished = false;
function done(verdict, text) {
  if (finished) return;
  finished = true;
  for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* best effort */ } }
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* best effort */ }
  const line = `${verdict}: ${String(text).replace(/\s*\n\s*/g, ' ')}\n`;
  try { fs.writeSync(1, line); } catch { process.stdout.write(line); }      // written before the process ends, whatever stdout is
  process.exit(EXIT[verdict]);
}
// A harness that hangs must not read as anything but "could not tell".
setTimeout(() => done('UNDECIDED', 'the script did not finish within 80 s'), 80_000).unref();
process.on('uncaughtException', (err) => done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`));
process.on('unhandledRejection', (err) => done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`));
/** A control: something that must hold on every tree. If it does not, the script proves nothing. */
const control = (ok, what) => { if (!ok) done('UNDECIDED', `control failed — ${what}`); };
let dirN = 0;
const newDir = (prefix) => { const d = path.join(tmp, `${prefix}-${++dirN}`); fs.mkdirSync(d, { recursive: true }); return d; };

// ── transcripts as Claude Code writes them (shapes: docs/GROUND-TRUTH.md; nothing here comes from the checkout) ──
const hex = (n, len) => n.toString(16).padStart(len, '0');
const encodeCwd = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');
const T0 = Date.parse('2026-11-30T09:00:00.000Z');
let fakeN = 0;
class Fake {
  constructor(o = {}) {
    fakeN += 1;
    this.id = o.id ?? `${hex(fakeN, 8)}-aaaa-4bbb-8ccc-000000000000`;
    this.cwd = o.cwd ?? '/work/shop-api';
    this.clock = o.start ?? T0;
    this.model = o.model ?? 'claude-model-a';
    this.context = o.context ?? 21000;
    this.agentId = o.agentId ?? null;
    this.records = []; this.agents = []; this.registry = null; this.parent = null;
    this.n = o.n ?? 0; this.msgN = o.msgN ?? 0; this.toolN = o.toolN ?? 0; this.promptIndex = 0; this.openMsg = null;
  }
  tick(ms) { this.clock += ms; return this; }
  base(type) {
    this.n += 1;
    const uuid = `${this.id.slice(0, 8)}-${hex(this.n, 4)}-4000-8000-${hex(this.n, 12)}`;
    const r = { parentUuid: this.parent, isSidechain: !!this.agentId, type, uuid, timestamp: new Date(this.clock).toISOString(), userType: 'external', entrypoint: 'cli', cwd: this.cwd, sessionId: this.id, version: '2.1.332', gitBranch: 'main' };
    if (this.agentId) r.agentId = this.agentId;
    this.parent = uuid;
    return r;
  }
  /** A prompt typed by the human. */
  prompt(text) {
    this.openMsg = null; this.promptIndex += 1;
    const r = this.base('user');
    Object.assign(r, { message: { role: 'user', content: text }, origin: { kind: 'human' }, turnOrigin: 'human', promptSource: 'cli', permissionMode: 'default', turnPosition: { promptIndex: this.promptIndex, turnIndex: this.promptIndex } });
    this.records.push(r);
    return this.tick(900);
  }
  /** First record of a subagent transcript: the delegated prompt. */
  promptRaw(text) { const r = this.base('user'); r.message = { role: 'user', content: text }; this.records.push(r); return this.tick(600); }
  block(block, stop) {
    if (!this.openMsg) {
      this.msgN += 1;
      const grown = 600 + (this.msgN % 5) * 350;
      this.openMsg = { id: `msg_${this.id.slice(0, 6)}${hex(this.msgN, 6)}`, usage: { input_tokens: 14, output_tokens: 180 + (this.msgN % 7) * 95, cache_read_input_tokens: this.context, cache_creation_input_tokens: grown } };
      this.context += grown;
    }
    const m = this.openMsg;
    const r = this.base('assistant');
    r.message = { id: m.id, type: 'message', role: 'assistant', model: this.model, content: [block], stop_reason: stop, stop_sequence: null, usage: m.usage };
    r.requestId = `req_${m.id.slice(4)}`;
    this.records.push(r);
    return r;
  }
  /** Narration inside a turn (the model keeps going). */
  say(text) { this.block({ type: 'text', text }, 'tool_use'); return this.tick(700); }
  /** Final answer of a turn. */
  end(text) { this.openMsg = null; this.block({ type: 'text', text }, 'end_turn'); this.openMsg = null; return this.tick(500); }
  /** A tool_use and, unless res.pending, its tool_result. res: {text} | {error} | {pending:true}, plus {structured, ms}. */
  tool(name, input, res = {}) {
    this.toolN += 1;
    const id = `toolu_${this.id.slice(0, 6)}${hex(this.toolN, 8)}`;
    const use = this.block({ type: 'tool_use', id, name, input }, 'tool_use');
    this.openMsg = null;
    this.tick(res.ms ?? 900);
    if (res.pending) return this;
    const isError = res.error !== undefined;
    const r = this.base('user');
    r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: isError ? res.error : (res.text ?? ''), is_error: isError }] };
    r.sourceToolAssistantUUID = use.uuid;
    if (res.structured) r.toolUseResult = res.structured;
    else if (name === 'Bash') r.toolUseResult = { stdout: isError ? '' : (res.text ?? ''), stderr: isError ? res.error : '', interrupted: false, isImage: false, noOutputExpected: false };
    this.records.push(r);
    return this.tick(300);
  }
  pending(name, input) { return this.tool(name, input, { pending: true }); }
  raw(record) { this.records.push(record); return this; }
  /** An Agent call plus the subagent's own transcript. o: {description, build(sub), background?: true|'auto', running?, tool?} — tool: the call's name when it is not "Agent" */
  agent(o) {
    const agentId = `a${hex(this.agents.length + 1, 4)}${this.id.slice(0, 11).replace(/-/g, '')}`;
    const sub = new Fake({ id: this.id, cwd: o.cwd ?? this.cwd, start: this.clock + 400, model: 'claude-model-c', agentId, context: 9000, n: 5000 + this.agents.length * 1000, msgN: 500 + this.agents.length * 100, toolN: 9000 + this.agents.length * 100 });
    sub.promptRaw(o.description);
    o.build(sub);
    const toolUseId = `toolu_${this.id.slice(0, 6)}${hex(this.toolN + 1, 8)}`;
    this.agents.push({ agentId, sub, meta: { agentType: 'general-purpose', description: o.description, toolUseId, spawnDepth: 1, model: sub.model } });
    // background 'auto': Claude Code sent the agent to the background itself — the call did not ask for it, the result says so.
    const input = { description: o.description, subagent_type: 'general-purpose', prompt: o.description, ...(o.background === true ? { run_in_background: true } : {}) };
    if (o.background) this.tool('Agent', input, { text: 'Async agent launched successfully.', structured: { agentId, status: 'async_launched', isAsync: true, description: o.description } });
    else if (o.running) this.pending(o.tool ?? 'Agent', input);
    else this.tool(o.tool ?? 'Agent', input, { text: 'Agent finished.', ms: Math.max(1500, sub.clock - this.clock), structured: { agentId, status: 'completed', isAsync: false, description: o.description } });
    return this;
  }
  /** Marks the session as a live process in sessions/<pid>.json. */
  live(status = 'busy', extra = {}) { this.registry = { status, ...extra }; return this; }
}
/** A transcript line given as text (for JSON that JSON.stringify cannot write, or that is not JSON at all). */
const rawLine = (text) => ({ __rawLine: text });
const jsonl = (records) => records.map((r) => (r && r.__rawLine !== undefined ? r.__rawLine : JSON.stringify(r))).join('\n') + '\n';
const fileOf = (claude, f) => path.join(claude, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
const agentFileOf = (claude, f, i = 0) => path.join(claude, 'projects', encodeCwd(f.cwd), f.id, 'subagents', `agent-${f.agents[i].agentId}.jsonl`);
/** Writes sessions into `claude` in Claude Code's on-disk layout: projects/<cwd>/<id>.jsonl, <id>/subagents/, sessions/<pid>.json. */
function writeTree(claude, sessions) {
  let pid = 4100;
  for (const s of sessions) {
    fs.mkdirSync(path.dirname(fileOf(claude, s)), { recursive: true });
    fs.writeFileSync(fileOf(claude, s), jsonl(s.records));
    s.agents.forEach((a, i) => {
      const file = agentFileOf(claude, s, i);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, jsonl(a.sub.records));
      fs.writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(a.meta));
    });
    if (s.registry) {
      pid += 1;
      fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
      const at = Date.parse(s.records.at(-1)?.timestamp ?? '') || s.clock;
      fs.writeFileSync(path.join(claude, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: s.id, cwd: s.cwd, startedAt: Date.parse(s.records[0]?.timestamp ?? '') || at, version: '2.1.332', kind: 'interactive', entrypoint: 'cli', updatedAt: at, statusUpdatedAt: at, ...s.registry }));
    }
  }
  return claude;
}
/** Appends the records a Fake gained since `from` to its transcript, as a running session would. */
const appendTo = (file, records, from) => fs.appendFileSync(file, jsonl(records.slice(from)));
import { spawn, spawnSync } from 'node:child_process';

try {
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'src/store/index.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  const { Index } = await load('src/store/index.js');
  const { State } = await load('src/store/state.js');
  const { Desk } = await load('src/store/desk.js');
  const mkIndex = (claude, home) => { const now = () => T0 + 10 * 60_000; const state = new State(home, now); return new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true, procStartOf: () => null }); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const QUESTION = '운영 DB를 지워도 될까요?';

  // JSON nested far deeper than JSON.stringify can write: built as text and spliced into the record's line.
  const deepText = (n) => `${'{"a":'.repeat(n)}"x"${'}'.repeat(n)}`;
  const spliceDeep = (f) => f.records.push(rawLine(JSON.stringify(f.records.pop()).replace('"DEEP"', () => deepText(5000))));
  const asst = (f, change) => { const r = f.block({ type: 'text', text: 'hi' }, 'end_turn'); change(r); };
  const user = (f, fields) => { const r = f.base('user'); Object.assign(r, fields); f.records.push(r); };
  const lastToolId = (f) => `toolu_${f.id.slice(0, 6)}${hex(f.toolN, 8)}`;

  /** The five records of the finding. */
  const FINDING = {
    'AskUserQuestion.questions as a JSON string': (f) => f.pending('AskUserQuestion', { questions: '[{"question":"A?"}]' }),
    'text block with non-string text': (f) => { f.block({ type: 'text', text: 42 }, 'end_turn'); },
    'non-string message.model': (f) => asst(f, (r) => { r.message.model = { id: 'x' }; }),
    'MultiEdit.edits [null]': (f) => f.pending('MultiEdit', { file_path: '/work/aaa/a.js', edits: [null] }),
    'TodoWrite.todos [null]': (f) => f.pending('TodoWrite', { todos: [null] }),
  };
  /** Close variations: the same kind of slip in other fields. */
  const VARIATIONS = {
    'AskUserQuestion.questions [null, 3, {question:{}}]': (f) => f.pending('AskUserQuestion', { questions: [null, 3, { question: {} }] }),
    'AskUserQuestion.questions as an object': (f) => f.pending('AskUserQuestion', { questions: { question: 'A?' } }),
    'tool input a string': (f) => f.pending('Bash', 'npm test'),
    'tool input null': (f) => f.pending('Edit', null),
    'tool input an array': (f) => f.pending('Write', [1, 2]),
    'Bash.command an object': (f) => f.pending('Bash', { command: { run: 'x' } }),
    'Bash.command an array': (f) => f.pending('Bash', { command: ['npm', 'test'] }),
    'PowerShell.command a number': (f) => f.pending('PowerShell', { command: 7, description: {} }),
    'Edit.file_path a number': (f) => f.pending('Edit', { file_path: 42, old_string: 1, new_string: 2 }),
    'Edit.file_path an object': (f) => f.pending('Edit', { file_path: { p: 1 }, old_string: {}, new_string: [] }),
    'Write.content a number': (f) => f.pending('Write', { file_path: '/work/aaa/a.js', content: 42 }),
    'MultiEdit.edits a string': (f) => f.pending('MultiEdit', { file_path: '/work/aaa/a.js', edits: 'x' }),
    'MultiEdit.edits [42, "s"]': (f) => f.pending('MultiEdit', { file_path: '/work/aaa/a.js', edits: [42, 's'] }),
    'TodoWrite.todos ["a", 3, {content:{}}]': (f) => f.pending('TodoWrite', { todos: ['a', 3, { content: { x: 1 }, status: 7, activeForm: [] }] }),
    'TodoWrite.todos a string': (f) => f.pending('TodoWrite', { todos: '[]' }),
    'TaskUpdate fields as objects': (f) => f.pending('TaskUpdate', { taskId: { id: 1 }, status: { s: 1 }, subject: ['x'] }),
    'TaskCreate.subject an object': (f) => f.tool('TaskCreate', { subject: { s: 1 }, activeForm: 9 }, { text: 'Task #1 created', structured: { task: 'x' } }),
    'TaskCreate result task.id an object': (f) => f.tool('TaskCreate', { subject: 's' }, { text: 'ok', structured: { task: { id: { x: 1 } } } }),
    'Agent fields as objects': (f) => f.pending('Agent', { description: { d: 1 }, subagent_type: ['x'], prompt: 5 }),
    'Agent result agentId/status as objects': (f) => f.tool('Agent', { description: 'd' }, { text: 'ok', structured: { agentId: { a: 1 }, status: { s: 1 } } }),
    'Grep.pattern an object': (f) => f.pending('Grep', { pattern: { re: 1 }, path: 7, glob: [] }),
    'WebFetch.url a number': (f) => f.pending('WebFetch', { url: 7 }),
    'Skill.skill an object': (f) => f.pending('Skill', { skill: {}, args: [] }),
    'ExitPlanMode.plan an object': (f) => f.pending('ExitPlanMode', { plan: { steps: [] } }),
    'tool name a number': (f) => { f.block({ type: 'tool_use', id: 'toolu_x1', name: 42, input: {} }, 'tool_use'); },
    'tool name and id as objects': (f) => { f.block({ type: 'tool_use', id: { a: 1 }, name: { n: 1 }, input: {} }, 'tool_use'); },
    'tool named __proto__': (f) => f.pending('__proto__', { x: 1 }),
    'tool named constructor': (f) => f.pending('constructor', { x: 1 }),
    'tool named toString': (f) => f.pending('toString', { x: 1 }),
    'MCP tool input nested 5000 deep': (f) => { f.pending('mcp__srv__do', { deep: 'DEEP' }); spliceDeep(f); },
    'unknown tool input nested 5000 deep': (f) => { f.pending('Whatever', { deep: 'DEEP' }); spliceDeep(f); },
    'Bash.command nested 5000 deep': (f) => { f.pending('Bash', { command: 'DEEP' }); spliceDeep(f); },
    'tool_result content nested 5000 deep': (f) => { f.tool('Bash', { command: 'ls' }, { text: 'DEEP' }); spliceDeep(f); },
    'content blocks [null, 3, "s", {type:7}]': (f) => asst(f, (r) => { r.message.content = [null, 3, 's', { type: 7 }]; }),
    'assistant content a string': (f) => asst(f, (r) => { r.message.content = 'plain'; }),
    'assistant message null': (f) => asst(f, (r) => { r.message = null; }),
    'assistant message a string': (f) => asst(f, (r) => { r.message = 'x'; }),
    'usage a string': (f) => asst(f, (r) => { r.message.usage = 'lots'; }),
    'usage fields mistyped': (f) => asst(f, (r) => { r.message.usage = { input_tokens: '14', output_tokens: null, cache_read_input_tokens: {}, cache_creation_input_tokens: [] }; }),
    'message.id an object': (f) => asst(f, (r) => { r.message.id = { x: 1 }; }),
    'stop_reason an object': (f) => asst(f, (r) => { r.message.stop_reason = { x: 1 }; }),
    'thinking not a string, duration a string': (f) => { f.block({ type: 'thinking', thinking: 7 }, 'tool_use').thinkingDurationMs = '4000'; },
    'timestamp an object': (f) => asst(f, (r) => { r.timestamp = { t: 1 }; }),
    'timestamp not a date': (f) => asst(f, (r) => { r.timestamp = 'yesterday'; }),
    'cwd a number': (f) => asst(f, (r) => { r.cwd = 42; }),
    'cwd, gitBranch, version, entrypoint mistyped': (f) => asst(f, (r) => { r.cwd = { p: 1 }; r.gitBranch = { b: 1 }; r.version = [2]; r.entrypoint = 5; }),
    'user content a number': (f) => user(f, { message: { role: 'user', content: 42 }, origin: { kind: 'human' } }),
    'user content [null, {type:text, text:5}]': (f) => user(f, { message: { role: 'user', content: [null, { type: 'text', text: 5 }] }, origin: { kind: 'human' } }),
    'user message null': (f) => user(f, { message: null }),
    'user origin a string': (f) => user(f, { message: { role: 'user', content: 'hello' }, origin: 'human' }),
    'user origin.kind and turnOrigin as objects': (f) => user(f, { message: { role: 'user', content: 'hello' }, origin: { kind: { k: 1 } }, turnOrigin: { t: 1 } }),
    'user permissionMode an object': (f) => user(f, { message: { role: 'user', content: 'hello' }, origin: { kind: 'human' }, permissionMode: { m: 1 } }),
    'tool_result content a number, is_error a string, toolUseResult a string': (f) => { f.pending('Bash', { command: 'ls' }); user(f, { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: lastToolId(f), content: 42, is_error: 'yes' }] }, toolUseResult: 'done' }); },
    'tool_result id and content as objects, toolUseResult an array': (f) => { f.pending('Bash', { command: 'ls' }); user(f, { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: { x: 1 }, content: { a: 1 } }] }, toolUseResult: [1, 2] }); },
    'system subtype and content as objects': (f) => { const r = f.base('system'); r.subtype = { s: 1 }; r.content = { c: 1 }; r.level = 'error'; f.records.push(r); },
    'compact_boundary with compactMetadata a string': (f) => { const r = f.base('system'); r.subtype = 'compact_boundary'; r.compactMetadata = 'auto'; f.records.push(r); },
    'attachment a string': (f) => { const r = f.base('attachment'); r.attachment = 'x'; f.records.push(r); },
    'attachment null': (f) => { const r = f.base('attachment'); r.attachment = null; f.records.push(r); },
    'attachment.type an object': (f) => { const r = f.base('attachment'); r.attachment = { type: { t: 1 }, content: 7, hookEvent: {} }; f.records.push(r); },
    'queued_command with prompt an object': (f) => { const r = f.base('attachment'); r.attachment = { type: 'queued_command', prompt: { p: 1 }, origin: 'human' }; f.records.push(r); },
    'custom-title an object': (f) => f.raw({ type: 'custom-title', customTitle: { t: 1 }, sessionId: f.id }),
    'queue-operation content an object': (f) => f.raw({ type: 'queue-operation', operation: 'enqueue', content: { c: 1 }, sessionId: f.id }),
    'cost-state fields mistyped': (f) => f.raw({ type: 'cost-state', totalCostUSD: 'much', totalAPIDuration: {}, sessionId: f.id }),
    'type a number': (f) => f.raw({ type: 42 }),
    'type an object': (f) => f.raw({ type: { t: 'user' } }),
    'type "__proto__"': (f) => f.raw({ type: '__proto__' }),
    'type "constructor"': (f) => f.raw({ type: 'constructor' }),
    'the record is null': (f) => f.raw(null),
    'the record is an array': (f) => f.raw([1, 2, 3]),
    'the record is a number': (f) => f.raw(42),
    'the record is a string': (f) => f.raw('hello'),
  };

  /**
   * One round: what a user gets after A wrote `poison` and Z asked. `where`: 'main' puts the record in
   * A's transcript, 'subagent' in the transcript of a subagent of A. @returns {string[]} what went wrong (empty: nothing)
   */
  async function round(poison, where = 'main') {
    const a = new Fake({ id: 'aaaaaaaa-0000-4000-8000-000000000000', cwd: '/work/aaa' }).prompt('작업 A').tool('Read', { file_path: '/work/aaa/a.js' }, { text: 'x' });
    if (where === 'subagent') a.agent({ description: '조사', running: true, build: (sub) => sub.tool('Read', { file_path: '/work/aaa/c.js' }, { text: 'x' }) });
    const z = new Fake({ id: 'zzzzzzzz-0000-4000-8000-000000000000', cwd: '/work/zzz' }).prompt('작업 Z').tool('Read', { file_path: '/work/zzz/a.js' }, { text: 'x' });
    const claude = writeTree(newDir('claude'), [a, z]);
    const home = newDir('home');
    const index = mkIndex(claude, home);
    await index.scan();
    const before = index.overview().sessions.find((r) => r.id === z.id);
    control(before && before.status.state !== 'needs_you' && [...index.entries.keys()][0] === a.id, `before anything odd is written Z must be listed, not waiting, and read after A (got ${before?.status.state}, order ${[...index.entries.keys()].map((k) => k.slice(0, 3))})`);
    // A normal record and the odd one arrive in one chunk; then Z asks.
    const target = where === 'subagent' ? a.agents[0].sub : a;
    const file = where === 'subagent' ? agentFileOf(claude, a) : fileOf(claude, a);
    let n = target.records.length;
    target.tool('Read', { file_path: '/work/aaa/b.js' }, { text: 'y' });
    poison(target);
    appendTo(file, target.records, n);
    n = z.records.length;
    z.pending('AskUserQuestion', { questions: [{ question: QUESTION }] });
    appendTo(fileOf(claude, z), z.records, n);

    const wrong = [];
    const lines = [];
    const read = () => (where === 'subagent' ? index.entries.get(a.id).agents.get(a.agents[0].agentId)?.session.lines : index.entries.get(a.id).session.lines);
    for (let i = 0; i < 3; i += 1) {
      try { await index.scan(); } catch (e) { if (!wrong.length) wrong.push(`scan throws "${String(e.message).slice(0, 70)}"`); }
      lines.push(read());
    }
    if (new Set(lines).size > 1 || lines[0] !== target.records.length) wrong.push(`lines read ${lines.join('→')} for ${target.records.length} on disk`);
    try {
      const ov = index.overview();
      JSON.stringify(ov);
      const rz = ov.sessions.find((r) => r.id === z.id);
      if (!(rz?.status.state === 'needs_you' && rz.status.reason === 'question')) wrong.push(`Z shows ${rz ? `${rz.status.state}/${String(rz.status.reason).slice(0, 30)}` : 'nothing'}`);
      const bad = ov.sessions.find((r) => typeof r.status.state !== 'string' || typeof r.status.reason !== 'string');
      if (bad) wrong.push(`a row has a status that is not text (${String(bad.status.reason).slice(0, 30)})`);
      if (!ov.sessions.some((r) => r.id === a.id)) wrong.push('A is no longer listed');
    } catch (e) { wrong.push(`overview throws "${String(e.message).slice(0, 70)}"`); }
    for (const id of [a.id, z.id]) {
      try { JSON.stringify(await index.detail(id)); } catch (e) { wrong.push(`detail(${id.slice(0, 1)}) throws "${String(e.message).slice(0, 70)}"`); }
    }
    try { index.health(); } catch (e) { wrong.push(`health throws "${String(e.message).slice(0, 70)}"`); }
    try { JSON.stringify(index.timeline(0)); } catch (e) { wrong.push(`timeline throws "${String(e.message).slice(0, 70)}"`); }
    try { JSON.stringify(index.search('작업')); } catch (e) { wrong.push(`search throws "${String(e.message).slice(0, 70)}"`); }
    try {
      const again = mkIndex(claude, home);
      await again.scan();
      const rz = again.overview().sessions.find((r) => r.id === z.id);
      if (rz?.status.state !== 'needs_you') wrong.push(`after a restart Z shows ${rz?.status.state ?? 'nothing'}`);
    } catch (e) { wrong.push(`a restarted index throws "${String(e.message).slice(0, 70)}"`); }
    return wrong;
  }

  // Control: an ordinary pending question in A. Must be fine on every tree.
  const ctl = await round((f) => f.pending('AskUserQuestion', { questions: [{ question: 'ok?' }] }));
  control(ctl.length === 0, `a well-formed AskUserQuestion in A already goes wrong: ${ctl.join('; ')}`);
  const ctlSub = await round((f) => f.tool('Grep', { pattern: 'x' }, { text: 'none' }), 'subagent');
  control(ctlSub.length === 0, `a well-formed record in a subagent of A already goes wrong: ${ctlSub.join('; ')}`);

  const failedFinding = [];
  const failedVariation = [];
  for (const [name, poison] of Object.entries(FINDING)) { const w = await round(poison); if (w.length) failedFinding.push(`${name}: ${w.slice(0, 2).join(', ')}`); }
  for (const [name, poison] of Object.entries(VARIATIONS)) { const w = await round(poison); if (w.length) failedVariation.push(`${name}: ${w.slice(0, 2).join(', ')}`); }
  // The same slip in a subagent's transcript: it goes through the same reducer on another path.
  for (const name of ['AskUserQuestion.questions as a JSON string', 'MultiEdit.edits [null]']) {
    const w = await round(FINDING[name], 'subagent');
    if (w.length) failedVariation.push(`${name} in a subagent transcript: ${w.slice(0, 2).join(', ')}`);
  }

  // Not a typed field, but the same blast radius: one transcript that cannot be read at all (here it
  // is replaced by a directory, which fails with EISDIR even for root). The others must still be read,
  // and this time there is something to report.
  async function unreadable(where) {
    const a = new Fake({ id: 'aaaaaaaa-0000-4000-8000-000000000000', cwd: '/work/aaa' }).prompt('작업 A').tool('Read', { file_path: '/work/aaa/a.js' }, { text: 'x' });
    a.agent({ description: '조사', running: true, build: (sub) => sub.tool('Read', { file_path: '/work/aaa/c.js' }, { text: 'x' }) });
    const z = new Fake({ id: 'zzzzzzzz-0000-4000-8000-000000000000', cwd: '/work/zzz' }).prompt('작업 Z').tool('Read', { file_path: '/work/zzz/a.js' }, { text: 'x' });
    const claude = writeTree(newDir('claude'), [a, z]);
    const index = mkIndex(claude, newDir('home'));
    await index.scan();
    const file = where === 'subagent' ? agentFileOf(claude, a) : fileOf(claude, a);
    fs.rmSync(file); fs.mkdirSync(file);
    let armed = false;
    try { const fd = fs.openSync(file, 'r'); try { fs.readSync(fd, Buffer.alloc(8), 0, 8, 0); } finally { fs.closeSync(fd); } } catch { armed = true; }
    if (!armed) return null;                                   // this platform reads a directory without complaint: nothing to learn
    const n = z.records.length; z.pending('AskUserQuestion', { questions: [{ question: QUESTION }] }); appendTo(fileOf(claude, z), z.records, n);
    const wrong = [];
    for (let i = 0; i < 3; i += 1) { try { await index.scan(); } catch (e) { if (!wrong.length) wrong.push(`scan throws "${String(e.message).slice(0, 50)}"`); } }
    try {
      const ov = index.overview();
      const rz = ov.sessions.find((r) => r.id === z.id);
      if (!(rz?.status.state === 'needs_you' && rz.status.reason === 'question')) wrong.push(`Z shows ${rz ? `${rz.status.state}/${rz.status.reason}` : 'nothing'}`);
      const told = ov.sessions.find((r) => r.id === a.id)?.error || (index.health().errors ?? []).length > 0;
      if (!wrong.length && !told) wrong.push('nothing tells the user that A could not be read');
    } catch (e) { wrong.push(`overview throws "${String(e.message).slice(0, 50)}"`); }
    return wrong;
  }
  let ioTried = 0;
  for (const where of ['main', 'subagent']) {
    const w = await unreadable(where);
    if (w === null) continue;
    ioTried += 1;
    if (w.length) failedVariation.push(`${where} transcript of A unreadable (EISDIR): ${w.join(', ')}`);
  }

  // ── the real CLI, with the finding's own record ───────────────────────────────────────────────
  const bin = path.join(root, 'bin/centaur.js');
  const start = Date.now() - 60_000;
  const a = new Fake({ id: 'aaaaaaaa-0000-4000-8000-000000000000', cwd: '/work/aaa', start }).prompt('작업 A').tool('Read', { file_path: '/work/aaa/a.js' }, { text: 'x' });
  const z = new Fake({ id: 'zzzzzzzz-0000-4000-8000-000000000000', cwd: '/work/zzz', start }).prompt('작업 Z').tool('Read', { file_path: '/work/zzz/a.js' }, { text: 'x' });
  const claude = writeTree(newDir('claude'), [a, z]);
  const home = newDir('home');
  /** Starts `centaur tower` on port 0 and waits until it prints its address or exits. */
  async function tower() {
    const child = spawn(process.execPath, [bin, 'tower', '--root', claude, '--home', home, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const t = { child, out: '', err: '', exited: null, base: null, token: null };
    cleanups.push(() => { if (t.exited === null) child.kill('SIGKILL'); });
    child.stdout.on('data', (d) => { t.out += d; });
    child.stderr.on('data', (d) => { t.err += d; });
    child.on('exit', (code, signal) => { t.exited = code ?? signal; });
    for (let i = 0; i < 600 && t.exited === null && !t.base; i += 1) {
      const m = /(http:\/\/127\.0\.0\.1:\d+)\/#(token|ticket)=([A-Za-z0-9_-]+)/.exec(t.out);
      // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
      if (m) { t.base = m[1]; t.token = m[2] === 'token' ? m[3] : (await (await fetch(`${m[1]}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': m[3] } })).json()).token ?? null; } else await sleep(50);
    }
    t.api = async (p) => { const r = await fetch(`${t.base}/api/${p}`, { headers: { 'x-centaur-token': t.token } }); return { status: r.status, body: await r.json().catch(() => null) }; };
    t.stop = async () => { if (t.exited === null) child.kill('SIGTERM'); for (let i = 0; i < 100 && t.exited === null; i += 1) await sleep(50); if (t.exited === null) child.kill('SIGKILL'); };
    return t;
  }
  const zRow = async (t) => (await t.api('overview')).body?.sessions?.find((r) => r.id === z.id);

  // (1) A running tower: A writes the odd record, then Z asks.
  const t1 = await tower();
  control(t1.token !== null, `the tower does not start on a healthy tree (exit ${t1.exited}): ${t1.err.trim().slice(0, 160)}`);
  const healthy = await zRow(t1);
  control(healthy && healthy.status.state !== 'needs_you', `on a healthy tree the tower must list Z, not waiting (got ${healthy?.status.state})`);
  let n = a.records.length; a.clock = Date.now(); a.tool('Read', { file_path: '/work/aaa/b.js' }, { text: 'y' }); FINDING['AskUserQuestion.questions as a JSON string'](a); appendTo(fileOf(claude, a), a.records, n);
  n = z.records.length; z.clock = Date.now(); z.pending('AskUserQuestion', { questions: [{ question: QUESTION }] }); appendTo(fileOf(claude, z), z.records, n);
  // Either Z's question shows up, or the tower itself reports failed scans. Both are events, not timings.
  let live = null;
  for (let i = 0; i < 300 && live === null; i += 1) {
    const r = await zRow(t1);
    if (r?.status.state === 'needs_you' && r.status.reason === 'question') live = 'ok';
    else if ((t1.err.match(/scan failed/g) ?? []).length >= 3) live = `the running tower logs "${t1.err.trim().split('\n').at(-1).slice(0, 90)}" on every tick and still shows Z as ${r?.status.state}/${r?.status.reason}`;
    else if (t1.exited !== null) live = `the running tower exited (${t1.exited})`;
    else await sleep(100);
  }
  if (live === null) { await t1.stop(); done('UNDECIDED', `30 s after Z asked, the running tower neither showed the question nor reported a failed scan (stderr: ${t1.err.trim().slice(0, 120)})`); }
  if (live !== 'ok') failedFinding.push(`running tower: ${live}`);
  await t1.stop();

  // (2) Restarting on that tree.
  const t2 = await tower();
  if (t2.token === null) failedFinding.push(`restart: \`centaur tower\` exits ${t2.exited} with "${t2.err.trim().slice(0, 90)}"`);
  else { const r = await zRow(t2); if (r?.status.state !== 'needs_you') failedFinding.push(`restart: tower is up but Z shows ${r?.status.state}`); }
  await t2.stop();

  // (3) doctor and snapshot on that tree.
  const cli = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', timeout: 40_000 });
  const doctor = cli('doctor', '--root', claude, '--home', home);
  if (!/Sessions/.test(doctor.stdout) || /^centaur: /m.test(doctor.stderr)) failedFinding.push(`doctor: exits ${doctor.status} with "${doctor.stderr.trim().slice(0, 90)}"`);
  const snapFile = path.join(tmp, 'snapshot.html');
  const snap = cli('snapshot', '--root', claude, '--home', home, '--out', snapFile);
  if (snap.status !== 0 || !fs.existsSync(snapFile)) failedFinding.push(`snapshot: exits ${snap.status} with "${snap.stderr.trim().slice(0, 90)}"`);

  const findingInputs = Object.keys(FINDING).length + 4;          // five records, and the four CLI observations
  const variations = Object.keys(VARIATIONS).length + 2 + ioTried;
  if (failedFinding.length >= findingInputs) done('OPEN', `every input of the finding still breaks the fleet (${findingInputs} of ${findingInputs}; ${failedVariation.length} of ${variations} variations too) — ${failedFinding.join(' | ')}`);
  if (failedFinding.length || failedVariation.length) done('PARTIAL', `${failedFinding.length} of the finding's ${findingInputs} inputs and ${failedVariation.length} of ${variations} variations still go wrong — ${[...failedFinding, ...failedVariation].slice(0, 12).join(' | ')}`);
  done('FIXED', `the finding's 5 records and ${variations} variations (other mistyped fields, 2 of them in a subagent transcript, ${ioTried} with a transcript that cannot be read at all): every scan completed, Z showed needs_you/question, A's line count matched the file and did not grow, overview/detail/timeline/search/health answered, a restarted index worked; the running tower showed Z's question, a restarted \`centaur tower\` came up, doctor and snapshot ran (exit ${doctor.status}/${snap.status})`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
