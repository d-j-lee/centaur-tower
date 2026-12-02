// core-8 — The report that ends a turn must stay a report when the session is woken up again.
//
//   node core-8.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): turns started by task notifications, peer messages or scheduled
// triggers were not turns in the story. With one human prompt followed by wake-ups that each end in
// an end_turn report, the report of one wake-up became the TITLE of the phase holding the next
// wake-up's tool calls ("PR을 올렸습니다. CI 결과를 기다립니다." above a later ReadNotifications call;
// "방금 온 알림은 중복이라 조치할 내용이 없습니다." above a later `gh pr checks`), and a report followed by
// another report disappeared altogether ("CI가 실패했습니다. 단위 테스트 3건이 깨졌고…").
// The audit accepted one long turn per human prompt as the documented design; the mislabelled phases
// and the lost report are the defect.
//
// What this script does: writes that session (one prompt, three wake-ups, four end_turn reports) into
// a fake config tree, indexes it and reads the story of the detail view. Each report must be in the
// story, and none may be the title or the note of a phase that holds tool calls. The wake records are
// written in two shapes: as the audit's script wrote them (`origin.kind` only) and as the current
// tree's ground truth describes them (`turnOrigin`, `promptSource: "system"` …). Variations: a Stop
// hook that sends the session back to work after its report (no wake record at all), narration
// between the wake-up and its tools, a task set in progress right after a report, a compaction right
// after a report. Controls on every tree: with two human prompts each report is its turn's final
// report, and a narration said before a tool call does title that call's phase.
//
// Differences between the trees: detail().story exists in both. The current tree gives a wake-up a
// turn of its own (`turn.wake`) and files a mid-turn report as a phase with src "report"; neither is
// required here — only where the reports end up.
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

  const R1 = 'PR을 올렸습니다. CI 결과를 기다립니다.';
  const R2 = 'CI가 실패했습니다. 단위 테스트 3건이 깨졌고 아직 고치지 않았습니다.';
  const R3 = '방금 온 알림은 중복이라 조치할 내용이 없습니다.';
  const R4 = 'CI가 통과했습니다.';
  const NOTICE = '<task-notification>\n<task-type>queued-remote-notifications</task-type>\n<status>pending</status>\n<summary>1 unread notification</summary>\n</task-notification>';
  /** The user-role record that wakes an idle session. shape 'audit': origin.kind only · 'measured': with turnOrigin and the fields around it. */
  function wake(f, kind, shape) {
    f.openMsg = null;
    const r = f.base('user');
    const text = kind === 'peer' ? '[Subagent hand-back] 조사를 마쳤습니다.' : NOTICE;
    Object.assign(r, { message: { role: 'user', content: text }, origin: { kind: kind === 'peer' ? 'peer' : 'task-notification' } });
    if (shape === 'measured') {
      const turn = { promptSource: 'system', permissionMode: 'default', queueSkipAttachments: true, turnPosition: { promptIndex: 1, turnIndex: f.n } };
      if (kind === 'peer') Object.assign(r, { isMeta: true, origin: { kind: 'peer', from: 'a0001peer', senderTaskId: 'a0001peer', body: text, name: 'general-purpose' }, queueSkipSlashCommands: true, turnOrigin: 'peer', ...turn });
      else Object.assign(r, { rowSource: 'harness', turnOrigin: 'task_notification', ...turn });
    }
    f.records.push(r);
    return f.tick(500);
  }

  /** The story the detail view shows for a session built by `build`. */
  async function storyOf(build) {
    const f = new Fake({ cwd: '/work/x' });
    build(f);
    const claude = writeTree(newDir('claude'), [f]);
    const now = () => f.clock + 30_000;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => false, procStartOf: () => null });
    await index.scan();
    return (await index.detail(f.id)).story;
  }
  const toolsOf = (phase) => (phase.steps ?? []).flatMap((s) => (s.items ?? []).map((i) => i.name));
  const head = (text) => text.slice(0, text.indexOf('.') + 1 || 12);
  /** Where each report ended up. @returns {string[]} what is wrong */
  function misfiled(story, reports) {
    const wrong = [];
    const all = JSON.stringify(story);
    for (const text of reports) {
      const mark = head(text);
      if (!all.includes(mark)) { wrong.push(`"${mark}" is not in the story at all`); continue; }
      for (const turn of story.turns) {
        for (const phase of turn.phases) {
          const tools = toolsOf(phase);
          if (!tools.length) continue;
          if ((phase.title ?? '').includes(mark)) wrong.push(`"${mark}" is the title of the phase holding ${tools.join(', ')}`);
          else if ((phase.note ?? '').includes(mark)) wrong.push(`"${mark}" is the note of the phase holding ${tools.join(', ')}`);
        }
      }
    }
    return wrong;
  }
  const shapeOf = (story) => `${story.turns.length} turn(s), phases ${story.turns.map((t) => `[${t.phases.map((p) => `${p.src}${toolsOf(p).length ? `:${toolsOf(p).join('+')}` : ''}`).join(' ')}]`).join(' ')}`;

  // ── controls ──────────────────────────────────────────────────────────────────────────────────
  const plain = await storyOf((f) => {
    f.prompt('PR 올려줘').say('PR을 만듭니다.').tool('Bash', { command: 'gh pr create --fill' }, { text: 'https://x/pr/1' }).end(R1);
    f.prompt('CI 확인해줘').tool('Bash', { command: 'gh pr checks 1' }, { text: 'all green' }).end(R4);
  });
  control(plain.turns.length === 2 && plain.turns[0].final?.text === R1 && plain.turns[1].final?.text === R4 && misfiled(plain, [R1, R4]).length === 0, `with two human prompts each report must be its turn's final report (got ${shapeOf(plain)}, finals ${plain.turns.map((t) => t.final?.text)})`);
  const titled = plain.turns[0].phases.find((p) => toolsOf(p).includes('Bash'));
  control((titled?.title ?? '').includes('PR을 만듭니다'), `a narration said before a tool call must title that call's phase (got "${titled?.title}")`);

  // ── the finding ───────────────────────────────────────────────────────────────────────────────
  const scenario = (shape) => (f) => {
    f.prompt('PR 올리고 CI 지켜봐줘');
    f.say('PR을 만듭니다.').tool('Bash', { command: 'gh pr create --fill' }, { text: 'https://x/pr/1' });
    f.end(R1);
    wake(f.tick(600_000), 'task', shape).tool('ReadNotifications', {}, { text: 'CI failed: unit tests' });
    f.end(R2);
    wake(f.tick(600_000), 'task', shape);
    f.end(R3);                                               // nothing but the wake record between R2 and R3
    wake(f.tick(600_000), 'peer', shape).tool('Bash', { command: 'gh pr checks 1' }, { text: 'all green' });
    f.end(R4);
  };
  const asAudit = await storyOf(scenario('audit'));
  const asMeasured = await storyOf(scenario('measured'));
  const finding = [
    ['wake records as the audit wrote them (origin.kind only)', asAudit, misfiled(asAudit, [R1, R2, R3, R4])],
    ['wake records with turnOrigin (the shape the current tree documents)', asMeasured, misfiled(asMeasured, [R1, R2, R3, R4])],
  ];

  // ── variations ────────────────────────────────────────────────────────────────────────────────
  const hookBack = await storyOf((f) => {
    f.prompt('README 고쳐줘').tool('Edit', { file_path: '/work/x/README.md', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end(R1);
    // A Stop hook blocks the stop: the reason arrives as an attachment and an injected user record, and the session works on.
    const a = f.base('attachment'); a.attachment = { type: 'hook_blocking_error', hookEvent: 'Stop', hookName: 'Stop', blockingError: { blockingError: 'CHANGELOG도 갱신해줘', command: 'node' } }; f.records.push(a);
    const m = f.base('user'); Object.assign(m, { message: { role: 'user', content: [{ type: 'text', text: 'Stop hook feedback:\nCHANGELOG도 갱신해줘' }] }, isMeta: true }); f.records.push(m);
    f.tick(900).tool('Edit', { file_path: '/work/x/CHANGELOG.md', old_string: 'a', new_string: 'b' }, { text: 'ok' }).end(R4);
  });
  const narrated = await storyOf((f) => {
    f.prompt('PR 올리고 CI 지켜봐줘').tool('Bash', { command: 'gh pr create --fill' }, { text: 'https://x/pr/1' }).end(R2);
    wake(f.tick(600_000), 'task', 'audit').say('알림을 확인합니다.').tool('ReadNotifications', {}, { text: 'CI passed' });
    f.end(R4);
  });
  const taskAfter = await storyOf((f) => {
    f.prompt('PR 올리고 CI 지켜봐줘').tool('Bash', { command: 'gh pr create --fill' }, { text: 'https://x/pr/1' }).end(R1);
    wake(f.tick(600_000), 'task', 'audit').tool('TaskUpdate', { taskId: '1', status: 'in_progress', subject: 'CI 실패 원인 찾기' }, { text: 'Updated task #1' }).tool('Bash', { command: 'gh run view --log-failed' }, { text: 'x' });
    f.end(R4);
  });
  const compacted = await storyOf((f) => {
    f.prompt('PR 올리고 CI 지켜봐줘').tool('Bash', { command: 'gh pr create --fill' }, { text: 'https://x/pr/1' }).end(R1);
    const c = f.base('system'); Object.assign(c, { subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 150000 } }); f.records.push(c);
    const s = f.base('user'); Object.assign(s, { message: { role: 'user', content: 'Summary of the earlier conversation.' }, isCompactSummary: true }); f.records.push(s);
    wake(f.tick(600_000), 'task', 'audit').tool('Bash', { command: 'gh pr checks 1' }, { text: 'all green' });
    f.end(R4);
  });
  const variations = [
    ['a Stop hook sends the session back to work after its report (no wake record)', hookBack, misfiled(hookBack, [R1, R4])],
    ['the woken session narrates before its tool call', narrated, misfiled(narrated, [R2, R4])],
    ['the woken session sets a task in progress, then works', taskAfter, misfiled(taskAfter, [R1, R4])],
    ['a compaction falls between the report and the wake-up', compacted, misfiled(compacted, [R1, R4])],
  ];

  const bad = (list) => list.filter(([, , wrong]) => wrong.length).map(([label, , wrong]) => `${label}: ${[...new Set(wrong)].join('; ')}`);
  const badFinding = bad(finding);
  const badVariations = bad(variations);
  if (badFinding.length === finding.length) done('OPEN', `reports of woken turns are mislabelled or lost — ${badFinding.join(' | ')}; story: ${shapeOf(asAudit)}; variations wrong: ${badVariations.length} of ${variations.length}${badVariations.length ? ` (${badVariations.join(' | ')})` : ''}`);
  if (badFinding.length || badVariations.length) done('PARTIAL', `still wrong — ${[...badFinding, ...badVariations].join(' | ')} — right: ${[...finding, ...variations].filter(([, , wrong]) => !wrong.length).map(([label]) => label).join(' | ')}`);
  done('FIXED', `all four reports are in the story and none titles or annotates a phase with tool calls — audit-shaped wake records: ${shapeOf(asAudit)}; with turnOrigin: ${shapeOf(asMeasured)}; the ${variations.length} variations (Stop-hook continuation, narration after the wake-up, task set in progress, compaction) hold too`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
