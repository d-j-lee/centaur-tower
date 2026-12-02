// core-3 — What a subagent changes must reach the evidence state of its session.
//
//   node core-3.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): evidence was computed from the main loop's own tool calls only.
//   A  main edits a.js, `npm test` passes, then a subagent runs Edit and Write on project files,
//      nothing is re-run                        → strip said "verified", attention [review]
//   B  every edit is done by a subagent, no check ever ran → "na" (UI: "No changes"), no `unverified`
//   B2 subagent edits, then the main loop's `npm test` fails → still "na", no `failing` signal
//   and, in the finding's words, "a failing `npm test` in a session with no main-loop edits also
//   shows `na`, not failing" — E below is that sentence with no subagent in it at all.
//
// What this script does: writes each session (with real subagent transcripts next to it) into a fake
// config tree, indexes it, and reads what the overview row and the detail view say: `evidence`,
// `attention`, `evidenceDetail.state`. Variations: the subagent changes files through the shell, runs
// in the background, is still running, has no meta file, is a workflow subagent. Controls that must
// hold on every tree: the same edits by the main loop (none / stale), a subagent that only reads
// (verified stays verified), a subagent that edits before the main loop's passing test (verified).
//
// Differences between the trees: summary().evidence, summary().attention and detail().evidenceDetail
// exist in both. The audited tree does not read subagents/workflows/<run>/ at all (see core-4).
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
  const CWD = '/work/shop-api';
  const edit = (f, file = 'a.js') => f.tool('Edit', { file_path: `${CWD}/${file}`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
  const write = (f, file = 'b.js') => f.tool('Write', { file_path: `${CWD}/${file}`, content: 'x\n' }, { text: 'ok' });
  const pass = (f) => f.tool('Bash', { command: 'npm test' }, { text: 'pass' });
  const fail = (f) => f.tool('Bash', { command: 'npm test' }, { error: 'Exit code 1\n3 failing' });

  /** Indexes one session and returns what the board says about its evidence. `after`: something to do to the tree before indexing. */
  async function board(build, after = null) {
    const f = new Fake({ cwd: CWD });
    build(f);
    const claude = writeTree(newDir('claude'), [f]);
    if (after) after(claude, f);
    const now = () => f.clock + 30_000;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => false, procStartOf: () => null });
    await index.scan();
    const row = index.overview().sessions.find((r) => r.id === f.id);
    const detail = await index.detail(f.id);
    return { evidence: row.evidence, detailState: detail.evidenceDetail.state, attention: row.attention.map((a) => a.code), state: row.status.state, agents: detail.agents.map((a) => `${a.status}:${a.tools}`), checks: detail.evidenceDetail.checks ?? null };
  }
  const say = (b) => `${b.evidence}${b.detailState !== b.evidence ? ` (detail: ${b.detailState})` : ''} [${b.attention.join(',')}]`;

  // ── controls ──────────────────────────────────────────────────────────────────────────────────
  const C = await board((f) => { write(f.prompt('구현해줘')).end('구현했습니다.'); });
  control(C.evidence === 'none' && C.attention.includes('unverified'), `main loop writes a file, no check: expected none + unverified, got ${say(C)}`);
  const D = await board((f) => { edit(pass(edit(f.prompt('x')))).end('끝'); });
  control(D.evidence === 'stale' && D.attention.includes('unverified'), `main loop edits, tests, edits again: expected stale + unverified, got ${say(D)}`);
  const reads = await board((f) => {
    pass(edit(f.prompt('리팩터링')));
    f.agent({ description: '코드 조사', build: (sub) => sub.tool('Read', { file_path: `${CWD}/a.js` }, { text: 'x' }).tool('Grep', { pattern: 'TODO' }, { text: '' }).end('조사했습니다') });
    f.end('끝났습니다.');
  });
  control(reads.evidence === 'verified' && reads.agents.length === 1 && reads.agents[0].endsWith(':2'), `a subagent that only reads must leave a passing test verified (and its 2 tool calls must have been read): got ${say(reads)}, agents ${reads.agents}`);
  const editsFirst = await board((f) => {
    f.prompt('구현하고 테스트해줘');
    f.agent({ description: '구현', build: (sub) => write(sub).end('구현했습니다') });
    pass(f).end('구현했고 테스트가 통과합니다.');
  });
  control(editsFirst.evidence === 'verified' || editsFirst.evidence === 'na', `a subagent edits and the main loop's test passes afterwards: this must not read as unverified on any tree, got ${say(editsFirst)}`);

  // ── the finding ───────────────────────────────────────────────────────────────────────────────
  const A = await board((f) => {
    pass(edit(f.prompt('리팩터링')));
    f.agent({ description: '나머지 리팩터링', build: (sub) => write(edit(sub)).end('고쳤습니다') });
    f.end('끝났습니다. 테스트도 통과합니다.');
  });
  const B = await board((f) => {
    f.prompt('구현해줘');
    f.agent({ description: '구현', build: (sub) => write(sub).end('구현했습니다') });
    f.end('구현했습니다.');
  });
  const B2 = await board((f) => {
    f.prompt('구현해줘');
    f.agent({ description: '구현', build: (sub) => write(sub).end('구현했습니다') });
    fail(f).end('구현했습니다.');
  });
  const E = await board((f) => { fail(f.prompt('테스트 돌려봐')).end('실패합니다.'); });
  const finding = [
    ['A main edit, passing test, then a subagent edits', A, A.evidence === 'stale' && A.attention.includes('unverified')],
    ['B only a subagent edits, no check', B, B.evidence === 'none' && B.attention.includes('unverified')],
    ['B2 a subagent edits, then the main loop\'s test fails', B2, B2.evidence === 'failing' && B2.attention.includes('failing')],
    ['E nothing edited by anyone, the only check fails', E, E.evidence === 'failing' && E.attention.includes('failing')],
  ];

  // ── variations of A: the change after the passing test comes from a subagent in another way ───
  const afterTest = (agent, last = (f) => f.end('끝났습니다. 테스트도 통과합니다.')) => (f) => { pass(edit(f.prompt('리팩터링'))); f.agent(agent); last(f); };
  const noMeta = (claude, f) => fs.rmSync(agentFileOf(claude, f).replace(/\.jsonl$/, '.meta.json'));
  /** Moves the session's first subagent transcript to where a workflow run keeps its own (subagents/workflows/<run>/). */
  const asWorkflowAgent = (claude, f) => {
    const from = agentFileOf(claude, f);
    const dir = path.join(path.dirname(from), 'workflows', 'wf_00000001-001');
    fs.mkdirSync(dir, { recursive: true });
    fs.renameSync(from, path.join(dir, path.basename(from)));
    fs.rmSync(from.replace(/\.jsonl$/, '.meta.json'));
    fs.writeFileSync(path.join(dir, path.basename(from).replace(/\.jsonl$/, '.meta.json')), JSON.stringify({ agentType: 'workflow-subagent', description: '리팩터링', workflowPhase: 'Run', spawnDepth: 1, inWorkflowRun: true }));
  };
  const variations = [
    ['the subagent rewrites a file with `sed -i`', await board(afterTest({ description: '치환', build: (sub) => sub.tool('Bash', { command: "sed -i 's/foo/bar/' src/app.js" }, { text: '' }).end('바꿨습니다') }))],
    ['the subagent deletes a file with `rm`', await board(afterTest({ description: '정리', build: (sub) => sub.tool('Bash', { command: 'rm src/legacy.js' }, { text: '' }).end('지웠습니다') }))],
    ['the subagent runs in the background and edits', await board(afterTest({ description: '백그라운드 리팩터링', background: true, build: (sub) => write(edit(sub)).end('고쳤습니다') }))],
    ['the subagent is still running and has already edited', await board(afterTest({ description: '진행 중인 리팩터링', running: true, build: (sub) => write(edit(sub)) }, () => {}))],
    ['the subagent transcript has no meta file', await board(afterTest({ description: '리팩터링', build: (sub) => write(edit(sub)).end('고쳤습니다') }), noMeta)],
    ['the edit is in a workflow subagent\'s transcript (subagents/workflows/<run>/)', await board(afterTest({ description: '리팩터링', build: (sub) => write(edit(sub)).tool('StructuredOutput', { result: 'ok' }, { text: 'Structured output provided successfully' }) }), asWorkflowAgent)],
  ].map(([label, b]) => [label, b, b.evidence !== 'verified' && b.evidence !== 'na']);

  const bad = (list) => list.filter(([, , ok]) => !ok).map(([label, b]) => `${label}: ${say(b)}`);
  const badFinding = bad(finding);
  const badVariations = bad(variations);
  const all = `A ${say(A)} · B ${say(B)} · B2 ${say(B2)} · E ${say(E)}`;
  if (badFinding.length === finding.length) done('OPEN', `subagent changes do not reach the evidence state — ${all}; ${badVariations.length} of ${variations.length} variations of A also read verified/na; controls: main-loop edit without check ${say(C)}, edit/test/edit ${say(D)}`);
  // What the detail view still has for E, when the tree reports it: the failed run is listed even where the state says "na".
  const eNote = E.evidence === 'na' && E.checks ? ` (the detail payload does carry checks ${JSON.stringify(E.checks)}; the board row has no failing signal)` : '';
  if (badFinding.length || badVariations.length) done('PARTIAL', `still wrong — ${[...badFinding, ...badVariations].join(' | ')}${badFinding.some((x) => x.startsWith('E ')) ? eNote : ''} — right now: ${finding.filter(([, , ok]) => ok).map(([label, b]) => `${label}: ${say(b)}`).join(' | ') || 'none of the finding\'s cases'}; ${variations.length - badVariations.length} of ${variations.length} variations of A`);
  done('FIXED', `${all}; all ${variations.length} variations of A (sed -i, rm, background, still running, no meta file, workflow subagent) read ${[...new Set(variations.map(([, b]) => b.evidence))].join('/')}; a subagent that only reads leaves ${say(reads)}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
