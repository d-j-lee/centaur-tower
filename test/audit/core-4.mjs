// core-4 — Background work that is still running must not read as "your turn, turn done".
//
//   node core-4.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3):
//   (a) A session launches a Workflow (tool result `status: async_launched, taskType: local_workflow`),
//       its registry entry says idle, and the run's subagents are writing transcripts under
//       subagents/workflows/<run>/. The tower said your_turn / turn_done / observed, agents running 0.
//   (b) A background Agent issues a Bash call that takes 300 s. 30 s and 110 s in, the session is
//       working/background; 130 s and 290 s in it flipped to your_turn/turn_done with the agent "quiet"
//       (any agent silent for 120 s stopped counting). A 165 s thinking pause did the same.
//
// What this script does: writes those sessions into a fake config tree (registry entry alive and
// idle), indexes them on an injected clock and reads the overview row: status and agents.running.
// Variations: the workflow result without runId/workflowName (the shape the audit measured), a run
// whose subagents have been silent for five minutes, a run with no subagent transcript yet, no
// sessions/ registry at all, the thinking pause, an agent that Claude Code itself sent to the
// background; and the other direction — a run whose completion is
// reported as a queued command or as the wake record of the next turn must stop reading as working.
// Controls that must hold on every tree: once the
// completion notice has arrived the session is your_turn again; while the background agent wrote 30 s
// ago it is working; a session whose process is gone is not working, whatever it launched.
//
// Differences between the trees: the audited tree never reads subagents/workflows/, so agents.total
// differs; only status and agents.running are judged.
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

try {
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'src/store/index.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  const { Index } = await load('src/store/index.js');
  const { State } = await load('src/store/state.js');
  const { Desk } = await load('src/store/desk.js');
  const SEC = 1000;

  /** What the board says about session `f` at time `at`. `alive`: is its registered process there. */
  async function board(claude, f, at, alive = true) {
    const now = () => at;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => alive, procStartOf: () => null });
    await index.scan();
    const row = index.overview().sessions.find((r) => r.id === f.id);
    return { state: row.status.state, reason: row.status.reason, basis: row.status.basis, running: row.agents.running, total: row.agents.total, attention: row.attention.map((a) => a.code) };
  }
  const say = (b) => `${b.state}/${b.reason}/${b.basis}, agents running ${b.running}`;
  const working = (b) => b.state === 'working';

  // ── (a) a workflow run ────────────────────────────────────────────────────────────────────────
  const RUN = 'wf_65861765-a4d';
  const TASK = 'w39vvq74l';
  /**
   * @param {{shape?:'full'|'measured', agentsQuietFor?:number[]|null, registry?:boolean, notice?:boolean}} o
   *   agentsQuietFor: for each workflow subagent, how many seconds before the check it last wrote (it is inside a Bash call); null: no transcript yet
   * @returns {Promise<object>} the board at check time
   */
  async function workflowCase({ shape = 'full', agentsQuietFor = [0, 13, 88], registry = true, notice = false, alive = true } = {}) {
    const noticeText = `<task-notification>\n<task-id>${TASK}</task-id>\n<tool-use-id>x</tool-use-id>\n<output-file>/tmp/tasks/${TASK}.output</output-file>\n<status>completed</status>\n<summary>Workflow finished</summary>\n</task-notification>`;
    const f = new Fake({ cwd: '/work/wf' }).prompt('감사 결과를 건별로 검증해줘');
    const dir = `/root/.claude/projects/-work-wf/${f.id}`;
    const structured = { status: 'async_launched', taskId: TASK, taskType: 'local_workflow', transcriptDir: `${dir}/subagents/workflows/${RUN}`, ...(shape === 'full' ? { workflowName: 'ledger', runId: RUN, summary: 'ledger', scriptPath: `${dir}/workflows/scripts/ledger-${RUN}.js` } : {}) };
    f.tool('Workflow', { script: '// ledger' }, { text: `Workflow launched in background. Task ID: ${TASK}`, structured });
    f.end('워크플로를 띄웠습니다. 끝나면 결과를 정리하겠습니다.');
    const launched = f.clock;
    const check = launched + 400 * SEC;                 // the run has been going for a while
    // The run reports back: through the prompt queue, as a queued command, or as the record that wakes the session for its next turn.
    f.clock = check - 20 * SEC;
    if (notice === true || notice === 'queue') f.raw({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(f.clock).toISOString(), sessionId: f.id, content: noticeText });
    if (notice === 'attachment') { const r = f.base('attachment'); r.attachment = { type: 'queued_command', prompt: noticeText, origin: { kind: 'task-notification' }, commandMode: 'task-notification' }; f.records.push(r); }
    if (notice === 'wake') {
      const r = f.base('user');
      Object.assign(r, { message: { role: 'user', content: noticeText }, origin: { kind: 'task-notification', producer: 'session-task', runId: `run-${TASK}` }, rowSource: 'recorded', turnOrigin: 'task_notification', promptSource: 'system', permissionMode: 'default', queueSkipAttachments: true, turnPosition: { promptIndex: 1, turnIndex: 2 } });
      f.records.push(r);
      f.tick(900).end('워크플로가 끝났습니다. 결과를 정리했습니다.');
    }
    if (registry) f.live('idle');
    const claude = writeTree(newDir('claude'), [f]);
    (agentsQuietFor ?? []).forEach((quiet, i) => {
      const agentId = `a01${hex(i + 1, 2)}${f.id.slice(0, 8)}`;
      const sub = new Fake({ id: f.id, cwd: f.cwd, start: launched + 2 * SEC, agentId, n: 20000 + i * 400, msgN: 2000 + i * 40, toolN: 20000 + i * 400 });
      sub.promptRaw(`finding ${i + 1}`).tool('Read', { file_path: '/work/wf/audit.md' }, { text: 'x' });
      sub.clock = check - quiet * SEC;
      if (notice) sub.tool('StructuredOutput', { result: 'ok' }, { text: 'Structured output provided successfully' });
      else sub.pending('Bash', { command: 'node ledger/x.mjs /work/wf' });
      const file = path.join(claude, 'projects', encodeCwd(f.cwd), f.id, 'subagents', 'workflows', RUN, `agent-${agentId}.jsonl`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, jsonl(sub.records));
      fs.writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', isBuiltIn: true, description: `finding ${i + 1}`, workflowPhase: 'Run', spawnDepth: 1, model: sub.model, inWorkflowRun: true }));
      const d = new Date(sub.clock); fs.utimesSync(file, d, d);
    });
    return board(claude, f, check, alive);
  }

  // ── (b) a background agent inside a long tool call ────────────────────────────────────────────
  /** @param {'bash'|'thinking'|'done'} last what the background agent's transcript ends on · secondsAfter: when to look */
  async function backgroundCase(last, secondsAfter, alive = true, background = true) {
    const f = new Fake({ cwd: '/work/bg' }).prompt('백그라운드로 테스트 돌려줘');
    f.agent({ description: '긴 테스트 실행', background, build: (sub) => {
      sub.say('테스트를 돌립니다.');
      if (last === 'bash') sub.pending('Bash', { command: 'npm run e2e' });
      else if (last === 'thinking') sub.block({ type: 'thinking', thinking: '…', signature: 'sig' }, 'tool_use');
      else sub.tool('Bash', { command: 'npm run e2e' }, { text: 'pass' }).end('테스트가 통과했습니다.');
    } });
    f.end('백그라운드 에이전트를 띄웠습니다. 끝나면 알려드리겠습니다.');
    const subLast = Date.parse(f.agents[0].sub.records.at(-1).timestamp);
    const check = subLast + secondsAfter * SEC;
    if (last === 'done') f.raw({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(check - 5 * SEC).toISOString(), sessionId: f.id, content: `<task-notification>\n<task-id>${f.agents[0].agentId}</task-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n</task-notification>` });
    f.live('idle');
    const claude = writeTree(newDir('claude'), [f]);
    const d = new Date(subLast); fs.utimesSync(agentFileOf(claude, f), d, d);
    return board(claude, f, check, alive);
  }

  // Controls.
  const finished = await workflowCase({ notice: true });
  control(finished.state === 'your_turn' && finished.reason === 'turn_done', `a workflow whose completion notice has arrived must leave the session your_turn/turn_done (got ${say(finished)})`);
  const early = await backgroundCase('bash', 30);
  control(early.state === 'working' && early.reason === 'background', `30 s into the background agent's Bash call the session must be working/background (got ${say(early)})`);
  const agentDone = await backgroundCase('done', 40);
  control(agentDone.state === 'your_turn', `a background agent that finished and reported back must leave the session your_turn (got ${say(agentDone)})`);
  const gone = await backgroundCase('bash', 290, false);
  control(gone.state !== 'working', `with the session's process gone, its background agent must not keep it "working" (got ${say(gone)})`);
  const goneWf = await workflowCase({ alive: false });
  control(goneWf.state !== 'working', `with the session's process gone, its workflow run must not keep it "working" (got ${say(goneWf)})`);

  // The finding.
  const wf = await workflowCase();
  const at130 = await backgroundCase('bash', 130);
  const at290 = await backgroundCase('bash', 290);
  const finding = [
    ['(a) workflow run launched, its subagents wrote 0/13/88 s ago, registry idle', wf, working(wf) && wf.running >= 1],
    ['(b) background agent 130 s into a Bash call', at130, working(at130)],
    ['(b) background agent 290 s into a Bash call', at290, working(at290)],
  ];
  const variations = [
    ['workflow result as the audit measured it (no runId, no workflowName)', await workflowCase({ shape: 'measured' })],
    ['workflow subagents all silent for 5 minutes (inside long tool calls)', await workflowCase({ agentsQuietFor: [300, 320, 400] })],
    ['workflow launched, no subagent transcript written yet', await workflowCase({ agentsQuietFor: null })],
    ['workflow run where there is no sessions/ registry', await workflowCase({ registry: false })],
    ['background agent 110 s into the Bash call', await backgroundCase('bash', 110)],
    ['background agent in a 165 s thinking pause', await backgroundCase('thinking', 165)],
    ['background agent 20 minutes into the Bash call', await backgroundCase('bash', 1200)],
    ['agent sent to the background by Claude Code itself (the call did not ask, the result says async_launched), 30 s into the Bash call', await backgroundCase('bash', 30, true, 'auto')],
    ['the same agent 290 s into the Bash call', await backgroundCase('bash', 290, true, 'auto')],
  ].map(([label, b]) => [label, b, working(b)]);
  // The other direction: however the run reports back, the session must stop reading as working.
  for (const [label, channel] of [['workflow finished, notice only as a queued_command attachment', 'attachment'], ['workflow finished, notice only as the record that wakes the session, which then answers', 'wake']]) {
    const b = await workflowCase({ notice: channel });
    variations.push([label, b, b.state === 'your_turn']);
  }

  const bad = (list) => list.filter(([, , ok]) => !ok).map(([label, b]) => `${label}: ${say(b)}`);
  const badFinding = bad(finding);
  const badVariations = bad(variations);
  if (badFinding.length === finding.length) done('OPEN', `running background work reads as a finished turn — ${badFinding.join(' | ')}; variations wrong: ${badVariations.length} of ${variations.length}${badVariations.length ? ` (${badVariations.join(' | ')})` : ''}; control at +30 s: ${say(early)}`);
  if (badFinding.length || badVariations.length) done('PARTIAL', `still wrong — ${[...badFinding, ...badVariations].join(' | ')} — right: ${[...finding, ...variations].filter(([, , ok]) => ok).map(([label, b]) => `${label}: ${say(b)}`).join(' | ')}`);
  done('FIXED', `(a) workflow run: ${say(wf)}; (b) background agent at +130 s: ${say(at130)}, at +290 s: ${say(at290)}; variations — ${variations.map(([label, b]) => `${label}: ${b.state}/${b.reason}`).join(' | ')}; after the completion notice: ${say(finished)}; process gone: ${say(gone)}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
