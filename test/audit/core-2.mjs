// core-2 — A session that was archived when the tower started and is resumed later must come back.
//
//   node core-2.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): with --days 30 a transcript last written 40 days ago is discovered as
// an archive stub. The human then runs `claude --resume <id>`: the same file grows, sessions/<pid>.json
// says alive/waiting, and the session asks "운영 DB를 마이그레이션해도 될까요?". However many scans
// follow, the overview keeps showing `archived: 1` and no such session; only a restarted tower shows
// the question.
//
// What this script does: builds that tree, lets an index archive the old session, resumes it, runs 25
// scans in the tower's own rhythm (every tenth is a full one) on an injected clock, and reads the
// overview. Variations: --days 1 and a session from yesterday; a resume where no registry exists (only
// the file grows); a resume where the process is back but has written nothing yet. Then the real
// `centaur tower`: the old session is resumed while it runs, together with a brand-new session file.
// New files are only found by a full scan, so once the new one is listed a full scan has happened
// since the resume — and the old one must be listed by then. No timing is assumed.
//
// Differences between the trees: none in what is driven (Index.scan/overview, `centaur tower`,
// GET /api/overview with its `archived` count exist in both). Trees with one-time tickets (D32) print
// a #ticket= link instead of #token=, which the script claims for the token.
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
import { spawn } from 'node:child_process';

try {
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'src/store/index.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  const { Index } = await load('src/store/index.js');
  const { State } = await load('src/store/state.js');
  const { Desk } = await load('src/store/desk.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const DAY = 86_400_000;
  const QUESTION = '운영 DB를 마이그레이션해도 될까요?';
  const touch = (file, ms) => { const d = new Date(ms); fs.utimesSync(file, d, d); };
  const show = (ov, id) => { const r = ov.sessions.find((x) => x.id === id); return `${r ? `${r.status.state}/${r.status.reason}` : 'not listed'}, archived ${ov.archived}`; };

  /**
   * @param {{days:number, ageDays:number, registry:boolean, writes:boolean}} o
   *   registry: the resumed process shows up in sessions/ · writes: the resumed session has written (a prompt and a pending question)
   * @returns {Promise<{before:string, after:string, restarted:string, ok:boolean}>}
   */
  async function resumeCase({ days, ageDays, registry, writes }) {
    let clock = T0 + 10 * 60_000;
    const now = () => clock;
    const old = new Fake({ cwd: '/work/old', start: T0 - ageDays * DAY }).prompt('예전 작업').end('끝');
    const cur = new Fake({ cwd: '/work/cur', start: T0 }).prompt('지금 작업').end('끝');
    const claude = writeTree(newDir('claude'), [old, cur]);
    const home = newDir('home');
    touch(fileOf(claude, old), T0 - ageDays * DAY);
    const alive = new Set();
    const mk = () => { const state = new State(home, now); return new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, recentDays: days, isAlive: (pid) => alive.has(pid), procStartOf: () => null }); };
    const index = mk();
    await index.scan();
    const before = show(index.overview(), old.id);
    control(before === 'not listed, archived 1' && index.overview().sessions.some((r) => r.id === cur.id), `a transcript ${ageDays} days old must start out archived with --days ${days} (got: ${before})`);

    // The human resumes it in a terminal.
    if (writes) {
      const n = old.records.length;
      old.clock = clock;
      old.prompt('이어서 해줘').pending('AskUserQuestion', { questions: [{ question: QUESTION }] });
      appendTo(fileOf(claude, old), old.records, n);
      touch(fileOf(claude, old), clock);
    }
    if (registry) {
      fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
      fs.writeFileSync(path.join(claude, 'sessions', '777.json'), JSON.stringify({ pid: 777, sessionId: old.id, cwd: old.cwd, startedAt: clock, status: writes ? 'waiting' : 'idle', ...(writes ? { waitingFor: 'question' } : {}), kind: 'interactive', updatedAt: clock, statusUpdatedAt: clock }));
      alive.add(777);
    }
    for (let i = 0; i < 25; i += 1) { clock += 1000; await index.scan({ hotOnly: i % 10 !== 9 }); }
    const ov = index.overview();
    const after = show(ov, old.id);
    const row = ov.sessions.find((r) => r.id === old.id);
    // Written: the question must be on the board. Not written yet: the session must at least be back on it.
    const ok = writes ? row?.status.state === 'needs_you' && row.status.reason === 'question' && ov.archived === 0 : !!row && ov.archived === 0;
    const fresh = mk();
    await fresh.scan();
    return { before, after, restarted: show(fresh.overview(), old.id), ok };
  }

  // Control (the audit's own): a tower started after the resume shows the question. Checked inside the main case.
  const main = await resumeCase({ days: 30, ageDays: 40, registry: true, writes: true });
  control(main.restarted === 'needs_you/question, archived 0', `a freshly started index must show the resumed session's question (got: ${main.restarted})`);

  const variations = [
    ['--days 1, a session from 30 hours ago, resumed with a live registry entry', await resumeCase({ days: 1, ageDays: 1.25, registry: true, writes: true })],
    ['resumed where there is no sessions/ registry: only the transcript grows', await resumeCase({ days: 30, ageDays: 40, registry: false, writes: true })],
    ['the resumed process is back (registry: alive, idle) but has written nothing yet', await resumeCase({ days: 30, ageDays: 40, registry: true, writes: false })],
  ];

  // ── the real tower ────────────────────────────────────────────────────────────────────────────
  const bin = path.join(root, 'bin/centaur.js');
  const t0 = Date.now();
  const old = new Fake({ cwd: '/work/old', start: t0 - 40 * DAY }).prompt('예전 작업').end('끝');
  const cur = new Fake({ cwd: '/work/cur', start: t0 - 60_000 }).prompt('지금 작업').end('끝');
  const claude = writeTree(newDir('claude'), [old, cur]);
  const home = newDir('home');
  touch(fileOf(claude, old), t0 - 40 * DAY);
  const child = spawn(process.execPath, [bin, 'tower', '--root', claude, '--home', home, '--port', '0', '--days', '30'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t = { out: '', err: '', exited: null, base: null, token: null };
  cleanups.push(() => { if (t.exited === null) child.kill('SIGKILL'); });
  child.stdout.on('data', (d) => { t.out += d; });
  child.stderr.on('data', (d) => { t.err += d; });
  child.on('exit', (code, signal) => { t.exited = code ?? signal; });
  for (let i = 0; i < 600 && t.exited === null && !t.base; i += 1) {
    const m = /(http:\/\/127\.0\.0\.1:\d+)\/#(token|ticket)=([A-Za-z0-9_-]+)/.exec(t.out);
    // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
    if (m) { t.base = m[1]; t.token = m[2] === 'token' ? m[3] : (await (await fetch(`${m[1]}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': m[3] } })).json()).token ?? null; } else await sleep(50);
  }
  control(t.token !== null, `the tower does not start (exit ${t.exited}): ${t.err.trim().slice(0, 160)}`);
  const overview = async () => (await (await fetch(`${t.base}/api/overview`, { headers: { 'x-centaur-token': t.token } })).json());
  const first = await overview();
  control(show(first, old.id) === 'not listed, archived 1', `the running tower must start with the old session archived (got: ${show(first, old.id)})`);
  // Resume: the transcript grows, the registry names a live process (this script's own pid stands in for claude).
  const n = old.records.length;
  old.clock = Date.now();
  old.prompt('이어서 해줘').pending('AskUserQuestion', { questions: [{ question: QUESTION }] });
  appendTo(fileOf(claude, old), old.records, n);
  fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(claude, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: old.id, cwd: old.cwd, startedAt: Date.now(), status: 'waiting', waitingFor: 'question', kind: 'interactive', updatedAt: Date.now(), statusUpdatedAt: Date.now() }));
  // …and, at the same moment, a session nobody has seen yet. Only a full scan finds it.
  const canary = new Fake({ cwd: '/work/new', start: Date.now() }).prompt('새 작업').end('끝');
  writeTree(claude, [canary]);
  let live = null;
  for (let i = 0; i < 500 && live === null; i += 1) {
    const ov = await overview();
    if (ov.sessions.some((r) => r.id === canary.id)) live = await overview();        // a full scan has passed since the resume
    else if (t.exited !== null) done('UNDECIDED', `the tower exited (${t.exited}) while it was being watched`);
    else await sleep(100);
  }
  child.kill('SIGTERM');
  for (let i = 0; i < 100 && t.exited === null; i += 1) await sleep(50);
  if (live === null) done('UNDECIDED', 'the running tower did not complete a full scan within 50 s (the new session file never appeared)');
  const liveRow = live.sessions.find((r) => r.id === old.id);
  const liveOk = liveRow?.status.state === 'needs_you' && liveRow.status.reason === 'question';

  const failedVariations = variations.filter(([, r]) => !r.ok).map(([label, r]) => `${label}: ${r.after}`);
  const mainOk = main.ok && liveOk;
  if (!main.ok && !liveOk) done('OPEN', `the resumed session never leaves the archive — after 25 scans (2 full): ${main.after}; in the running tower after a full scan: ${show(live, old.id)}; a restarted index shows ${main.restarted}; variations wrong: ${failedVariations.length} of ${variations.length}${failedVariations.length ? ` — ${failedVariations.join(' | ')}` : ''}`);
  if (!mainOk || failedVariations.length) done('PARTIAL', `${[main.ok ? null : `finding's case in-process: ${main.after}`, liveOk ? null : `finding's case in the running tower: ${show(live, old.id)}`, ...failedVariations].filter(Boolean).join(' | ')}`);
  done('FIXED', `40-day-old session archived at start (${main.before}), resumed: after 25 scans the overview shows it as ${main.after}; the running tower shows it as ${show(live, old.id)} once a full scan has passed; variations — ${variations.map(([label, r]) => `${label}: ${r.after}`).join(' | ')}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
