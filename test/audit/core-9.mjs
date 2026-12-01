// core-9 — Without a usable registry, a session waiting for a busy foreground subagent is working.
//
//   node core-9.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): the registry cannot be used (no sessions/ directory, or the entry comes
// from another pid namespace). The parent's last record is a pending Agent call; the subagent writes
// a tool call to its own transcript every 20 s. From about +140 s the parent showed
// needs_you/maybe_blocked (inferred, level 2, "Agent: 리팩터링") although the agent row said running,
// and from about +900 s the subagent's transcript was no longer read at all (45 of 61 tool calls seen
// at +1220 s, agent shown "quiet").
//
// What this script does: writes that session, then moves an injected clock forward 20 s at a time for
// 1220 s; each step appends one tool call to the subagent transcript (mtime set to the clock) and
// runs one scan in the tower's rhythm (every tenth scan is a full one). At +60 … +1220 s it reads the
// overview row and how many of the subagent's tool calls the tower has seen. Variations: the pending
// call is named Task; two foreground agents of which only one writes; no meta file next to the
// subagent transcript; the subagent writes only every 100 s. Controls on every tree: with a usable
// registry (busy) the session is working/busy/observed and everything is read; a subagent that has
// written nothing for five minutes still reads as needs_you/maybe_blocked (silence is not activity).
//
// Differences between the trees: none in what is driven (Index options pidNamespace/isAlive, scan,
// overview, detail().agents exist in both).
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
  const CHECKPOINTS = [60, 100, 140, 200, 400, 880, 920, 1220];

  /**
   * @param {{registry:'none'|'foreign'|'usable', tool?:string, agents?:number, meta?:boolean, every?:number, silent?:boolean}} o
   *   agents: how many foreground agents the parent waits for (only the first one writes) · every: seconds between the subagent's tool calls
   * @returns {Promise<{at:Map<number,object>, seen:number, onDisk:number}>} the board at each checkpoint; subagent tool calls seen and on disk at the end
   */
  async function watch({ registry, tool = 'Agent', agents = 1, meta = true, every = 20, silent = false, nested = false }) {
    const f = new Fake({ cwd: '/work/x' }).prompt('리팩터링 해줘');
    const subs = [];
    for (let i = 0; i < agents; i += 1) f.agent({ description: i ? `조사 ${i}` : '리팩터링', running: true, tool, build: (s) => { subs.push(s); s.tool('Read', { file_path: '/work/x/a.js' }, { text: 'x' }); if (nested) s.pending('Agent', { description: '하위 조사', subagent_type: 'general-purpose', prompt: '하위 조사' }); } });
    const claude = writeTree(newDir('claude'), [f]);
    let sub = subs[0];
    let subFile = agentFileOf(claude, f, 0);
    let watched = f.agents[0].agentId;
    if (nested) {
      // The subagent has delegated in turn: from here on only its own subagent writes (next to it, linked by the tool call that started it).
      const childCall = `toolu_${f.id.slice(0, 6)}${hex(sub.toolN, 8)}`;
      watched = `a0099${f.id.slice(0, 8)}`;
      sub = new Fake({ id: f.id, cwd: f.cwd, start: sub.clock + 400, agentId: watched, n: 9000, msgN: 900, toolN: 9900 });
      sub.promptRaw('하위 조사').tool('Read', { file_path: '/work/x/a.js' }, { text: 'x' });
      subs.push(sub);
      subFile = path.join(path.dirname(subFile), `agent-${watched}.jsonl`);
      fs.writeFileSync(subFile, jsonl(sub.records));
      fs.writeFileSync(subFile.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: '하위 조사', toolUseId: childCall, spawnDepth: 2, model: sub.model }));
    }
    if (!meta) fs.rmSync(subFile.replace(/\.jsonl$/, '.meta.json'));
    if (registry !== 'none') {
      fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
      fs.writeFileSync(path.join(claude, 'sessions', '55.json'), JSON.stringify({ pid: 55, sessionId: f.id, cwd: f.cwd, startedAt: T0, status: 'busy', kind: 'interactive', pidDomain: `linux:abc:pid:[${registry === 'foreign' ? '4026539999' : '4026531836'}]` }));
    }
    const start = Math.max(...subs.map((s) => s.clock), f.clock);
    let clock = start;
    const now = () => clock;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true, procStartOf: () => null, pidNamespace: () => 'pid:[4026531836]' });
    for (const file of [...f.agents.map((_, i) => agentFileOf(claude, f, i)), subFile]) { const d = new Date(start); fs.utimesSync(file, d, d); }
    await index.scan();
    let onDisk = 1;
    const at = new Map();
    const seenNow = async () => (await index.detail(f.id)).agents.find((a) => a.agentId === watched);
    for (let sec = 20; sec <= 1220; sec += 20) {
      clock = start + sec * 1000;
      if (!silent && sec % every === 0) {
        const n = sub.records.length;
        sub.clock = clock - 1000;
        sub.tool('Read', { file_path: `/work/x/f${sec}.js` }, { text: 'x' });
        onDisk += 1;
        appendTo(subFile, sub.records, n);
        const d = new Date(clock); fs.utimesSync(subFile, d, d);
      }
      await index.scan({ hotOnly: (sec / 20) % 10 !== 0 });
      if (CHECKPOINTS.includes(sec)) {
        const row = index.overview().sessions.find((r) => r.id === f.id);
        const agent = await seenNow();
        at.set(sec, { state: row.status.state, reason: row.status.reason, basis: row.status.basis, agent: agent?.status ?? 'none', seen: agent?.tools ?? 0, onDisk });
      }
    }
    return { at, seen: at.get(1220).seen, onDisk };
  }
  const one = (b) => `${b.state}/${b.reason}`;
  const timeline = (w) => [...w.at].map(([sec, b]) => `+${sec}s ${one(b)}`).join(', ');
  /** What is wrong with a run in which the subagent kept writing. */
  function problems(w) {
    const out = [];
    const flipped = [...w.at].filter(([, b]) => b.state !== 'working');
    if (flipped.length) out.push(`reads ${one(flipped[0][1])} (${flipped[0][1].basis}, agent ${flipped[0][1].agent}) from +${flipped[0][0]} s`);
    const behind = [...w.at].filter(([, b]) => b.seen !== b.onDisk);
    if (behind.length) out.push(`subagent tool calls read ${w.seen} of ${w.onDisk} at +1220 s (behind from +${behind[0][0]} s)`);
    return out;
  }

  // ── controls ──────────────────────────────────────────────────────────────────────────────────
  const usable = await watch({ registry: 'usable' });
  control([...usable.at.values()].every((b) => b.state === 'working' && b.reason === 'busy' && b.basis === 'observed') && usable.seen === usable.onDisk && usable.onDisk === 62, `with a usable registry the session must be working/busy/observed throughout and all ${usable.onDisk} subagent tool calls read (got ${timeline(usable)}; read ${usable.seen})`);
  const silent = await watch({ registry: 'none', silent: true });
  control(silent.at.get(60).state === 'working' && silent.at.get(400).state === 'needs_you' && silent.at.get(400).reason === 'maybe_blocked', `a subagent that writes nothing must leave the parent working at +60 s and needs_you/maybe_blocked at +400 s (got ${timeline(silent)})`);

  // ── the finding ───────────────────────────────────────────────────────────────────────────────
  const finding = [
    ['no sessions/ directory', await watch({ registry: 'none' })],
    ['registry entry from another pid namespace', await watch({ registry: 'foreign' })],
  ];
  const early = finding.every(([, w]) => w.at.get(60).state === 'working' && w.at.get(100).state === 'working');
  control(early, `up to +100 s the parent must read working on every tree (got ${finding.map(([, w]) => timeline(w)).join(' / ')})`);
  const variations = [
    ['no registry, the pending call is named Task', await watch({ registry: 'none', tool: 'Task' })],
    ['no registry, two foreground agents, only one writes', await watch({ registry: 'none', agents: 2 })],
    ['no registry, the subagent transcript has no meta file', await watch({ registry: 'none', meta: false })],
    ['no registry, the subagent writes every 100 s', await watch({ registry: 'none', every: 100 })],
    ['foreign registry entry, the pending call is named Task', await watch({ registry: 'foreign', tool: 'Task' })],
  ];

  // Shown, not judged: the subagent has itself delegated, and only that second-level subagent writes.
  // Where Claude Code puts such a transcript has not been measured (GROUND-TRUTH names `spawnDepth` and
  // nothing more); here it sits beside the first, linked by the tool call in the first subagent's transcript.
  const deep = await watch({ registry: 'none', nested: true });
  const aside = `not judged (unmeasured layout) — only a second-level subagent writes: ${problems(deep).join('; ') || `working throughout, ${deep.seen} of ${deep.onDisk} read`}`;

  const bad = (list) => list.map(([label, w]) => [label, problems(w)]).filter(([, p]) => p.length).map(([label, p]) => `${label}: ${p.join('; ')}`);
  const badFinding = bad(finding);
  const badVariations = bad(variations);
  if (badFinding.length === finding.length) done('OPEN', `a parent waiting for a subagent that writes every 20 s — ${badFinding.join(' | ')}; variations wrong: ${badVariations.length} of ${variations.length}; control with a usable registry: working/busy throughout, ${usable.seen} of ${usable.onDisk} read`);
  if (badFinding.length || badVariations.length) done('PARTIAL', `still wrong — ${[...badFinding, ...badVariations].join(' | ')} — right: ${[...finding, ...variations].filter(([, w]) => !problems(w).length).map(([label]) => label).join(' | ')}; ${aside}`);
  done('FIXED', `no sessions/ directory: ${timeline(finding[0][1])}, ${finding[0][1].seen} of ${finding[0][1].onDisk} subagent tool calls read; foreign pid namespace: ${one(finding[1][1].at.get(200))} at +200 s, ${one(finding[1][1].at.get(1220))} at +1220 s, ${finding[1][1].seen} of ${finding[1][1].onDisk} read; ${variations.length} variations (Task, two agents, no meta file, a call every 100 s) stay working and fully read; a silent subagent still gives ${one(silent.at.get(400))} at +400 s; ${aside}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
