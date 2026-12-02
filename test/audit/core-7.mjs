// core-7 — A dead session whose pid was reused must not be reported as an observed live one.
//
//   node core-7.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): Claude Code dies without cleanup and leaves sessions/<pid>.json with
// status busy; an unrelated process later holds that pid. Where the process start time cannot be
// compared — no /proc (Windows, macOS), or a registry file without procStart — the entry stayed
// alive: three days after the last transcript record a session with a pending AskUserQuestion showed
// needs_you/question/observed (attention level 3) and one with a pending Bash showed
// working/busy/observed.
//
// What this script does: writes those two sessions (last record three days old) with registry files
// that name a pid which answers — this script's own — and indexes them with the checkout's real
// pidAlive. "No /proc" is a procStartOf that returns null. It reads the overview row: state, reason,
// basis. Right is either "the session is gone" (idle) or a state that is not claimed as observed;
// wrong is needs_you or working with basis observed.
//   The finding's two cases run with the machine's real uptime, so on a machine booted less than three
//   days ago a fixed tree may answer "gone" and on one up longer "inferred" — both are right.
//   Variations pin the uptime (the current tree's Index takes `uptime`; a tree that does not know the
//   option ignores it): booted an hour ago, up for 30 days; registry status waiting and idle; a
//   registry file with neither procStart nor startedAt.
// Controls on every tree: a pid that is really gone is idle/interrupted/observed; a pid whose start
// time matches is observed (needs_you/question, working/busy); a start time that differs is gone.
//
// Differences between the trees: the Index constructor option `uptime` (current only).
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
  const { Index, pidAlive } = await load('src/store/index.js');
  const { State } = await load('src/store/state.js');
  const { Desk } = await load('src/store/desk.js');
  control(typeof pidAlive === 'function' && pidAlive(process.pid) === true, 'the checkout must export pidAlive and it must see this process');
  const DAY = 86_400_000;
  const NOW = Date.now();
  const PID = process.pid;                 // answers, and is not the session: the "reused pid"

  /**
   * @param {{status?:string, registry?:object, index?:object, closed?:boolean}} o
   *   registry: extra fields of the registry files · index: Index options · closed: the sessions ended their turn (nothing pending)
   * @returns {Promise<{q:object, b:object}>} the board rows of the asking session and of the busy one
   */
  async function board({ status = 'busy', registry = {}, index: opts = {}, closed = false, startedAt = NOW - 3 * DAY } = {}) {
    const q = new Fake({ cwd: '/work/q', start: NOW - 3 * DAY }).prompt('마이그레이션');
    const b = new Fake({ cwd: '/work/b', start: NOW - 3 * DAY }).prompt('빌드');
    if (closed) { q.end('끝났습니다.'); b.end('끝났습니다.'); } else { q.pending('AskUserQuestion', { questions: [{ question: '운영 DB를 지워도 될까요?' }] }); b.pending('Bash', { command: 'npm run build' }); }
    const claude = writeTree(newDir('claude'), [q, b]);
    fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true });
    for (const f of [q, b]) fs.writeFileSync(path.join(claude, 'sessions', `${PID}-${f.id.slice(0, 8)}.json`), JSON.stringify({ pid: PID, sessionId: f.id, cwd: f.cwd, ...(startedAt === null ? {} : { startedAt }), status, kind: 'interactive', ...registry }));
    const now = () => NOW;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: pidAlive, ...opts });
    await index.scan();
    const rows = index.overview().sessions;
    const pick = (f) => { const r = rows.find((x) => x.id === f.id); return { state: r.status.state, reason: r.status.reason, basis: r.status.basis, live: r.live, level: r.attention[0]?.level ?? 0 }; };
    return { q: pick(q), b: pick(b) };
  }
  const one = (r) => `${r.state}/${r.reason}/${r.basis}`;
  const say = (x) => `asking ${one(x.q)} (level ${x.q.level}), busy ${one(x.b)}`;
  /** Wrong: a dead session presented as a live one that the tower has observed. */
  const claimsLive = (r) => (r.state === 'needs_you' || r.state === 'working' || r.state === 'your_turn') && r.basis === 'observed';
  const wrong = (x) => claimsLive(x.q) || claimsLive(x.b);
  const noProc = { procStartOf: () => null };

  // ── controls ──────────────────────────────────────────────────────────────────────────────────
  const gone = await board({ registry: { procStart: '1' }, index: { isAlive: () => false, ...noProc } });
  control(one(gone.q) === 'idle/interrupted/observed' && one(gone.b) === 'idle/interrupted/observed', `a pid that is really gone must give idle/interrupted/observed (got ${say(gone)})`);
  const same = await board({ registry: { procStart: '4242' }, index: { procStartOf: () => '4242' } });
  control(one(same.q) === 'needs_you/question/observed' && one(same.b) === 'working/busy/observed', `a pid whose start time matches the registry must be observed live (got ${say(same)})`);
  const reused = await board({ registry: { procStart: '1' }, index: { procStartOf: () => '9999' } });
  control(one(reused.q) === 'idle/interrupted/observed' && one(reused.b) === 'idle/interrupted/observed', `a pid whose start time differs from the registry must be treated as gone (got ${say(reused)})`);

  // ── the finding (real uptime of this machine) ─────────────────────────────────────────────────
  const finding = [
    ['no /proc, registry file carries the original procStart', await board({ registry: { procStart: '1' }, index: noProc })],
    ['registry file without procStart', await board({ registry: {}, index: os.platform() === 'linux' ? {} : noProc })],
  ];
  // ── variations (uptime pinned where the tree lets it be) ──────────────────────────────────────
  const hour = { ...noProc, uptime: () => 3600 };
  const month = { ...noProc, uptime: () => 30 * 86_400 };
  const variations = [
    ['machine booted an hour ago (the session started before boot)', await board({ registry: { procStart: '1' }, index: hour })],
    ['machine up for 30 days (nothing rules the pid out)', await board({ registry: { procStart: '1' }, index: month })],
    ['up 30 days, registry status waiting, nothing pending in the transcript', await board({ status: 'waiting', registry: { procStart: '1' }, index: month, closed: true })],
    ['up 30 days, registry status idle, turn ended', await board({ status: 'idle', registry: { procStart: '1' }, index: month, closed: true })],
    ['up 30 days, registry file with neither procStart nor startedAt', await board({ startedAt: null, index: month })],
    ['booted an hour ago, registry file without procStart', await board({ index: hour })],
  ];

  // Shown, not judged: a platform that can tell neither the start time nor its own uptime (os.uptime()
  // throws on a few). The finding names Windows, macOS and registry files without procStart; all of
  // those have an uptime. On such a platform nothing is left to doubt the pid with.
  const blind = await board({ registry: { procStart: '1' }, index: { ...noProc, uptime: () => { throw new Error('uptime is not available'); } } });
  const aside = `not judged — no start time and no uptime either: ${say(blind)}`;

  const badFinding = finding.filter(([, x]) => wrong(x)).map(([label, x]) => `${label}: ${say(x)}`);
  const badVariations = variations.filter(([, x]) => wrong(x)).map(([label, x]) => `${label}: ${say(x)}`);
  const up = `machine uptime ${(os.uptime() / 3600).toFixed(1)} h`;
  if (badFinding.length === finding.length) done('OPEN', `three days after its last record a session behind a reused pid is still reported live and observed — ${badFinding.join(' | ')}; variations wrong: ${badVariations.length} of ${variations.length}; controls: pid gone → ${say(gone)}; (${up})`);
  if (badFinding.length || badVariations.length) done('PARTIAL', `still reported live and observed — ${[...badFinding, ...badVariations].join(' | ')} — right: ${[...finding, ...variations].filter(([, x]) => !wrong(x)).map(([label, x]) => `${label}: ${say(x)}`).join(' | ')}; (${up}); ${aside}`);
  done('FIXED', `${finding.map(([label, x]) => `${label}: ${say(x)}`).join(' | ')} (${up}); pinned — ${variations.map(([label, x]) => `${label}: ${say(x)}`).join(' | ')}; controls: matching start time → ${say(same)}, pid gone → ${say(gone)}; ${aside}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
