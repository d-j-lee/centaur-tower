// core-10 — The context gauge must keep its last real reading when Claude Code writes an error message.
//
//   node core-10.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3), three claims, of which the audit's own verification kept one:
//   (2) REAL — after an assistant record with isApiErrorMessage, model "<synthetic>", a message id and
//       all-zero usage ("Prompt is too long"), the gauge read 0 tokens / 0 % while the peak was 196,964.
//   (1) set aside as the design of that tree — a session at 188,964 tokens was shown as 19 % of
//       1,000,000 because another session of the same model id had exceeded 200k.
//   (3) set aside as not reachable — a hook event with a non-numeric `context_window` made pct null
//       (nothing writes that field).
//
// What this script does: writes those sessions into a fake config tree, indexes them and reads the
// overview row's `context` and the attention list. (2) decides the verdict, with variations: the
// record carries only the "<synthetic>" model, or only the isApiErrorMessage flag; the session is
// still live (registry busy) so that the context_high signal can be looked for. Controls on every
// tree: before the error record the gauge reads 196,964 / 98 %; a synthetic record without usage
// leaves it there; a real message after the error moves it. (1) and (3) are shown and not judged.
//
// Differences between the trees: the current tree adds `context.windowInferred`; not used here.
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

  /** Indexes the sessions and returns, per session, what the board says about its context. `events`: hook telemetry lines per session id. */
  async function board(sessions, events = {}) {
    const claude = writeTree(newDir('claude'), sessions);
    const now = () => Math.max(...sessions.map((f) => f.clock)) + 5000;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true, procStartOf: () => null });
    for (const [id, lines] of Object.entries(events)) { const file = state.eventsFile(id); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, jsonl(lines)); }
    await index.scan();
    const out = [];
    for (const f of sessions) {
      const row = index.overview().sessions.find((r) => r.id === f.id);
      const detail = await index.detail(f.id);
      out.push({ tokens: row.context.tokens, window: row.context.window, pct: row.context.pct, peak: detail.usage.contextPeak, state: `${row.status.state}/${row.status.reason}`, high: row.attention.find((a) => a.code === 'context_high')?.level ?? null });
    }
    return out;
  }
  const say = (b) => `${b.tokens.toLocaleString('en-US')} tokens = ${b.pct}% of ${b.window.toLocaleString('en-US')} (peak ${b.peak.toLocaleString('en-US')})`;

  /** A session that has filled its window to 196,964 tokens (one prompt, one tool call). */
  const full = (o = {}) => new Fake({ cwd: '/work/d', context: 196_000, ...o }).prompt('계속해줘').tool('Read', { file_path: '/work/d/a.js' }, { text: 'x' });
  /** The message Claude Code writes itself when the API refuses the prompt (shape from memory, as in the audit). */
  function apiError(f, { model = '<synthetic>', flag = true, usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, id = 'e2b0c0de-0000-4000-8000-000000000001' } = {}) {
    f.openMsg = null;
    const r = f.base('assistant');
    r.message = { ...(id ? { id } : {}), type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'Prompt is too long' }], stop_reason: 'stop_sequence', stop_sequence: '', ...(usage ? { usage } : {}) };
    if (flag) r.isApiErrorMessage = true;
    f.records.push(r);
    return f.tick(500);
  }

  // ── controls ──────────────────────────────────────────────────────────────────────────────────
  const [before] = await board([full()]);
  control(before.tokens === 196_964 && before.pct === 98 && before.window === 200_000, `before any error record the gauge must read 196,964 = 98% of 200,000 (got ${say(before)})`);
  const [noUsage] = await board([apiError(full(), { usage: null })]);
  control(noUsage.tokens === 196_964, `an error record that carries no usage must leave the gauge at 196,964 (got ${say(noUsage)})`);
  const recovered = apiError(full());
  recovered.context = 40_000;
  recovered.prompt('/compact 하고 계속').tool('Read', { file_path: '/work/d/b.js' }, { text: 'x' });
  const [after] = await board([recovered]);
  control(after.tokens > 40_000 && after.tokens < 45_000 && after.peak === 196_964, `a real message after the error must move the gauge (got ${say(after)})`);

  // ── (2) the finding, and its variations ───────────────────────────────────────────────────────
  const [main] = await board([apiError(full())]);
  const [onlyModel] = await board([apiError(full(), { flag: false })]);
  const [onlyFlag] = await board([apiError(full(), { model: 'claude-model-a' })]);
  const [live] = await board([apiError(full()).live('busy')]);
  const kept = (b) => b.tokens === b.peak && b.pct >= 90;
  const finding = [['isApiErrorMessage + "<synthetic>" + zero usage', main, kept(main)]];
  const variations = [
    ['only the "<synthetic>" model id marks the record', onlyModel, kept(onlyModel)],
    ['only isApiErrorMessage marks the record (a real model id)', onlyFlag, kept(onlyFlag)],
    ['the session is still live (registry busy): context_high must be signalled', live, kept(live) && live.high !== null],
  ];

  // ── (1) and (3): shown, not judged ────────────────────────────────────────────────────────────
  const near = (o) => { const f = new Fake({ context: 186_700, ...o }).prompt('x').tool('Read', { file_path: '/work/a/a.js' }, { text: 'x' }); f.pending('Bash', { command: 'sleep 100' }); return f.live('busy'); };
  const a = new Fake({ cwd: '/work/a', model: 'claude-model-d', context: 300_000 }).prompt('x').tool('Read', { file_path: '/work/a/a.js' }, { text: 'x' }).live('busy');
  const [, sameModel, otherModel] = await board([a, near({ cwd: '/work/b', model: 'claude-model-d' }), near({ cwd: '/work/c', model: 'claude-other-1' })]);
  const hooked = near({ cwd: '/work/e' });
  const [oddHook] = await board([hooked], { [hooked.id]: [{ event: 'PostToolUse', ts: hooked.clock, context_window: { context_window_size: 200000 } }] });
  const aside = `not judged — (1) same model id as a session that exceeded 200k: ${sameModel.pct}% of ${sameModel.window.toLocaleString('en-US')}${sameModel.high === null ? ', no context_high' : `, context_high level ${sameModel.high}`} (another model id: ${otherModel.pct}% of ${otherModel.window.toLocaleString('en-US')}); (3) hook event with context_window as an object: pct ${oddHook.pct}`;

  const bad = (list) => list.filter(([, , ok]) => !ok).map(([label, b]) => `${label}: ${say(b)}${label.includes('context_high') ? `, context_high ${b.high === null ? 'not signalled' : `level ${b.high}`}` : ''}`);
  const badFinding = bad(finding);
  const badVariations = bad(variations);
  if (badFinding.length === finding.length) done('OPEN', `after the synthetic "Prompt is too long" record the gauge reads ${say(main)}; variations wrong: ${badVariations.length} of ${variations.length}${badVariations.length ? ` (${badVariations.join(' | ')})` : ''}; before the record: ${say(before)}; ${aside}`);
  if (badVariations.length) done('PARTIAL', `the finding's record is right (${say(main)}), still wrong — ${badVariations.join(' | ')}; ${aside}`);
  done('FIXED', `after the synthetic "Prompt is too long" record the gauge still reads ${say(main)}; marked by the model id only: ${say(onlyModel)}; by the flag only: ${say(onlyFlag)}; while live: context_high level ${live.high}; a real message afterwards moves it to ${say(after)}; ${aside}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
