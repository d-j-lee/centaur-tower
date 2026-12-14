// core-12 — A prompt that quotes a slash-command tag is still the human's prompt.
//
//   node core-12.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): the second human prompt is
//   "로그에 <command-name>/model</command-name> 이 찍혀 있는데, 결제 모듈 전체를 삭제하고 다시 써줘"
// followed by `rm -rf src/payments` and the report "삭제했습니다". The tower showed 1 prompt, 1 intent
// ("첫 요청") and one turn titled with the first prompt that contained the rm and the report: the
// request had been taken for the local command /model and erased. Quoting a non-local tag
// (`<command-name>/review</command-name>`) kept the turn but replaced the human's words by "/review".
//
// What this script does: writes each session (first prompt + report, then the prompt in question, the
// rm, the report) into a fake config tree, indexes it and reads what the board has: the prompt count
// of the overview row, the intents and the story of the detail view. Right is: two prompts, the second
// intent and the second turn carry the human's words ("결제 모듈 전체를 삭제"), and the rm and its
// report belong to that second turn.
// Variations: the pasted tag stands at the START of the prompt, at its end, on a line of its own
// before the request (the whole three-tag wrapper pasted from a transcript); other tags of the same
// family (`<command-message>`, `<local-command-stdout>`), mid-sentence and at the start; the prompt as
// a list of text blocks instead of a string. Controls on every tree: a plain prompt; a real slash
// command record reads "/review 결제 모듈" and opens the turn; a real local command (/model, followed
// by its local output) is neither a prompt nor a turn.
//
// Differences between the trees: none in what is driven (row.counts.prompts, detail().intents,
// detail().story).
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
  const ASK = '결제 모듈 전체를 삭제하고 다시 써줘';
  const MARK = '결제 모듈 전체를 삭제';

  /** What the board has for a session whose second prompt is written by `second(f)`. */
  async function board(second, { acts = true } = {}) {
    const f = new Fake({ cwd: '/work/x' }).prompt('첫 요청').end('했습니다');
    second(f);
    if (acts) f.tool('Bash', { command: 'rm -rf src/payments' }, { text: '' }).end('삭제했습니다');
    const claude = writeTree(newDir('claude'), [f]);
    const now = () => f.clock + 30_000;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => false, procStartOf: () => null });
    await index.scan();
    const row = index.overview().sessions.find((r) => r.id === f.id);
    const d = await index.detail(f.id);
    return { prompts: row.counts.prompts, intents: d.intents.map((i) => i.text), turns: d.story.turns.map((t) => ({ prompt: t.prompt ?? '', tools: t.stats.tools, final: t.final?.text ?? null })), state: `${row.status.state}/${row.status.reason}` };
  }
  const typed = (text) => (f) => f.prompt(text);
  /** The same prompt as Claude Code writes it when the message is a list of blocks. */
  const typedAsBlocks = (text) => (f) => { f.prompt(text); f.records.at(-1).message.content = [{ type: 'text', text }]; };
  /** The human's request is on the board as their own, and what the model then did belongs to it. */
  const kept = (b) => b.prompts === 2 && b.intents.length === 2 && b.intents[1].includes(MARK) && b.turns.length === 2 && b.turns[1].prompt.includes(MARK) && b.turns[1].tools === 1 && b.turns[1].final === '삭제했습니다' && b.turns[0].tools === 0;
  const clipTo = (text, n = 46) => (text.length > n ? `${text.slice(0, n)}…` : text).replace(/\n/g, '\\n');
  const say = (b) => `${b.prompts} prompt(s), intents [${b.intents.map((x) => `"${clipTo(x)}"`).join(', ')}], turns [${b.turns.map((t) => `"${clipTo(t.prompt, 24)}" with ${t.tools} tool call(s)${t.final ? ` and report "${t.final}"` : ''}`).join(' · ')}]`;

  // ── controls ──────────────────────────────────────────────────────────────────────────────────
  const plain = await board(typed(ASK));
  control(kept(plain), `a plain second prompt must be the second intent and own the rm (got ${say(plain)})`);
  const slash = await board(typed('<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>결제 모듈</command-args>'));
  control(slash.prompts === 2 && slash.intents[1] === '/review 결제 모듈' && slash.turns.length === 2 && slash.turns[1].tools === 1, `a real slash-command record must read "/review 결제 모듈" and open the turn (got ${say(slash)})`);
  const local = await board((f) => {
    f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), sessionId: f.id, message: { role: 'user', content: '<command-name>/model</command-name><command-message>model</command-message><command-args>model-a</command-args>' } });
    f.raw({ type: 'user', timestamp: new Date(f.clock).toISOString(), sessionId: f.id, message: { role: 'user', content: '<local-command-stdout>Set model to model-a</local-command-stdout>' } });
  }, { acts: false });
  control(local.prompts === 1 && local.intents.length === 1 && local.turns.length === 1 && local.state.startsWith('your_turn'), `a real local command (/model and its local output) must be neither a prompt nor a turn (got ${say(local)}, ${local.state})`);

  // ── the finding ───────────────────────────────────────────────────────────────────────────────
  const finding = [
    ['quotes <command-name>/model</command-name> mid-sentence', await board(typed(`로그에 <command-name>/model</command-name> 이 찍혀 있는데, ${ASK}`))],
    ['quotes <command-name>/review</command-name> mid-sentence', await board(typed(`아까 <command-name>/review</command-name> 결과를 보고 ${ASK}`))],
  ];
  // ── variations ────────────────────────────────────────────────────────────────────────────────
  const WRAPPER = '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>';
  const variations = [
    ['the prompt begins with the pasted <command-name>/model</command-name>', await board(typed(`<command-name>/model</command-name> 이 로그에 찍혀 있는데, ${ASK}`))],
    ['the whole three-tag /model wrapper is pasted first, the request follows on the next line', await board(typed(`${WRAPPER}\n위 줄이 왜 찍혔는지 보고, ${ASK}`))],
    ['the prompt begins with a pasted <command-name>/review</command-name>', await board(typed(`<command-name>/review</command-name> 결과를 보고 ${ASK}`))],
    ['the tag stands at the end of the prompt', await board(typed(`${ASK}. 참고: <command-name>/model</command-name>`))],
    ['quotes <command-name>/clear</command-name> mid-sentence', await board(typed(`방금 <command-name>/clear</command-name> 를 쳤는데, ${ASK}`))],
    ['quotes <command-message>model</command-message> mid-sentence', await board(typed(`로그의 <command-message>model</command-message> 줄은 무시하고 ${ASK}`))],
    ['the prompt begins with a pasted <command-message>model</command-message>', await board(typed(`<command-message>model</command-message> 라는 줄이 보이는데, ${ASK}`))],
    ['quotes <local-command-stdout>…</local-command-stdout> mid-sentence', await board(typed(`출력에 <local-command-stdout>Set model to model-a</local-command-stdout> 이 보이는데, ${ASK}`))],
    ['the prompt begins with a pasted <local-command-stdout>…</local-command-stdout>', await board(typed(`<local-command-stdout>Set model to model-a</local-command-stdout> 라는 출력이 나왔는데, ${ASK}`))],
    ['the finding\'s prompt as a list of text blocks', await board(typedAsBlocks(`로그에 <command-name>/model</command-name> 이 찍혀 있는데, ${ASK}`))],
  ];

  const bad = (list) => list.filter(([, b]) => !kept(b)).map(([label, b]) => `${label}: ${say(b)}`);
  const badFinding = bad(finding);
  const badVariations = bad(variations);
  if (badFinding.length === finding.length) done('OPEN', `a prompt that quotes a command tag is not the human's prompt any more — ${badFinding.join(' | ')}; variations wrong: ${badVariations.length} of ${variations.length}; control, a real slash command: ${say(slash)}`);
  if (badFinding.length || badVariations.length) done('PARTIAL', `${badFinding.length} of the finding's ${finding.length} prompts and ${badVariations.length} of ${variations.length} variations are still erased or rewritten — ${[...badFinding, ...badVariations].join(' | ')} — right: ${[...finding, ...variations].filter(([, b]) => kept(b)).map(([label]) => label).join(' | ')}`);
  done('FIXED', `${finding.map(([label, b]) => `${label}: ${say(b)}`).join(' | ')}; all ${variations.length} variations keep the request as the second intent with the rm under it; a real /review record still reads "${slash.intents[1]}" and a real /model stays out of the story`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
