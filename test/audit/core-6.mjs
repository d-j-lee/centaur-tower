// core-6 — "Edited after last check" must not appear when nothing was edited.
//
//   node core-6.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3): after an edit and a passing check, a command that changes no file was
// counted as a project change, so the strip fell from "verified" to "stale" with an `unverified` flag:
//   · any quoted `>` — the dogfooding commit
//       git add -A && git commit -q -m "…" --trailer "Co-Authored-By: Claude <noreply@anthropic.com>" --trailer "…" && git … push … 2>&1 | tail -3
//     `git commit -m "fix: map a -> b"`, `git commit -m "feat: arrow => fn"`, `node -e '…map(v => v*2)'`,
//     `jq 'select(.n > 3)'`, `awk '$3 > 100'`, `git log --format="%an <%ae>"`, `echo "${VAR:-<unset>}"`,
//     `grep -rn "=>" src/`
//   · `git checkout -b x` / `git checkout -q -b x` (a new branch where HEAD is moves no file)
//   · an Edit that failed with "String to replace not found".
//
// What this script does: one session per case in a fake config tree — Edit a.js, `npm test` passes,
// then the command (or the failed Edit) — indexed, and the overview row read: `evidence` must still
// be "verified" and the attention list must not carry `unverified`. Variations: more quoted `>` in
// other tools, `git checkout -B` / `--orphan` / `git switch -c`, a failed Write and MultiEdit, a
// failed Edit with other error texts. Controls on every tree, so that "never stale" cannot pass:
// a real redirect into the project, `git checkout main`, a successful second Edit, `git diff > x.diff`
// are all stale; a commit with a plain message and a redirect to /dev/null stay verified.
//
// Differences between the trees: none in what is driven (transcripts in, overview row out).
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

  /** What the board shows for each case {label, build(f)}: label → "evidence [attention codes]". */
  async function boardOf(cases) {
    const sessions = cases.map((c) => { const f = new Fake({ cwd: CWD }); c.build(f.prompt('작업해줘')); f.end('끝났습니다.'); return f; });
    const claude = writeTree(newDir('claude'), sessions);
    const now = () => Math.max(...sessions.map((f) => f.clock)) + 30_000;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => false, procStartOf: () => null });
    await index.scan();
    const rows = new Map(index.overview().sessions.map((r) => [r.id, r]));
    return new Map(cases.map((c, i) => { const r = rows.get(sessions[i].id); return [c.label, r ? { evidence: r.evidence, unverified: r.attention.some((a) => a.code === 'unverified') } : { evidence: 'missing', unverified: false }]; }));
  }
  const edit = (f) => f.tool('Edit', { file_path: `${CWD}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'The file has been updated.' });
  const pass = (f) => f.tool('Bash', { command: 'npm test' }, { text: '12 passing' });
  /** edit, passing test, then a shell command that succeeds */
  const then = (command) => ({ label: command.replace(/\n/g, '\\n'), build: (f) => pass(edit(f)).tool('Bash', { command }, { text: '' }) });
  /** edit, passing test, then a file tool call whose result is an error */
  const failed = (tool, input, error) => ({ label: `${tool} that failed with "${error.slice(0, 40)}"`, build: (f) => pass(edit(f)).tool(tool, input, { error }) });

  // ── controls ──────────────────────────────────────────────────────────────────────────────────
  const STALE = [then('echo hi > out.txt'), then('git checkout main'), then('git diff > changes.diff'), then("sed -i 's/a/b/' src/app.js"), { label: 'a second, successful Edit', build: (f) => edit(pass(edit(f))) }];
  const KEPT = [then('git commit -m "plain message"'), then('echo done > /dev/null'), then('git status'), { label: 'nothing after the test', build: (f) => pass(edit(f)) }];
  const ctl = await boardOf([...STALE, ...KEPT]);
  for (const c of STALE) control(ctl.get(c.label).evidence === 'stale', `after a passing test, "${c.label}" must make it stale (got ${ctl.get(c.label).evidence})`);
  for (const c of KEPT) control(ctl.get(c.label).evidence === 'verified', `after a passing test, "${c.label}" must leave it verified (got ${ctl.get(c.label).evidence})`);

  // ── the finding ───────────────────────────────────────────────────────────────────────────────
  const FINDING = [
    then('git add -A && git commit -q -m "fix: evidence counts shell changes" --trailer "Co-Authored-By: Claude <noreply@anthropic.com>" --trailer "Claude-Session: https://claude.ai/code/session_01" && git -c http.extraHeader="x" push -q origin main 2>&1 | tail -3'),
    then('git commit -q -m "fix" --trailer "Co-Authored-By: Claude <noreply@anthropic.com>"'),
    then('git commit -m "fix: map a -> b"'),
    then('git commit -m "feat: arrow => fn"'),
    then("node -e 'console.log([1,2].map(v => v*2))'"),
    then("jq 'select(.n > 3)' data.json"),
    then("awk '$3 > 100' log.txt"),
    then('git log --format="%an <%ae>" -3'),
    then('echo "${VAR:-<unset>}"'),
    then('grep -rn "=>" src/'),
    then('git checkout -b x'),
    then('git checkout -q -b x'),
    then('git checkout -b feature/y'),
    failed('Edit', { file_path: `${CWD}/a.js`, old_string: 'zzz', new_string: 'b' }, 'String to replace not found in file.\nString: zzz'),
  ];
  const VARIATIONS = [
    // a `>` (or `<`) inside quotes, in other tools
    then("git commit -m 'a > b'"), then('git commit -m "a" -m "b > c"'), then('git commit -am "fix <thing>"'), then('git tag -a v1 -m "release > all"'), then('git log --pretty=format:"%h %s <%an>"'),
    then('gh pr create --title "a -> b" --body "x > y"'), then('echo "a > b"'), then('echo "<html>"'), then("printf '%s\\n' \"x -> y\""), then('grep ">" file.txt'),
    then("python -c 'print(1 > 0)'"), then("python3 -c \"print('a' > 'b')\""), then('node -p "1 > 0"'), then("ruby -e 'puts 1 > 0'"), then("perl -e 'print 1 > 0'"), then("awk '{ if ($1 > 5) print }' f.txt"),
    then('test 3 -gt 2 && echo ">"'), then('[ "$a" \\> "$b" ] && echo y'), then('echo $((3 > 2))'), then('if [ 3 -gt 2 ]; then echo "x > y"; fi'),
    then("git commit -m \"$(cat <<'EOF'\nfix: thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nEOF\n)\""),
    then("git commit -m \"$(printf 'a\\n\\nCo-Authored-By: X <x@y.z>')\""),
    // real redirections that write nothing into the project
    then('git push 2>&1 | tail -3'), then('npm run lint > /dev/null 2>&1'), then('git diff > /tmp/x.diff'), then('curl -s -H "Accept: text/html" https://example.com > /dev/null'),
    // a new branch where HEAD is
    then('git checkout -B x'), then('git checkout --orphan new'), then('git switch -c feature/z'), then('git branch x'),
    // file tool calls that failed
    failed('Edit', { file_path: `${CWD}/a.js`, old_string: 'a', new_string: 'b' }, 'File has not been read yet. Read it first before writing to it.'),
    failed('Edit', { file_path: `${CWD}/a.js`, old_string: 'a', new_string: 'b' }, 'Found 3 matches of the string to replace, but replace_all is false.'),
    failed('Write', { file_path: `${CWD}/new.js`, content: 'x\n' }, 'File has not been read yet. Read it first before writing to it.'),
    failed('MultiEdit', { file_path: `${CWD}/a.js`, edits: [{ old_string: 'zzz', new_string: 'b' }] }, 'String to replace not found in file.'),
    failed('Edit', { file_path: `${CWD}/a.js`, old_string: 'a', new_string: 'b' }, "The user doesn't want to proceed with this tool use. The tool use was rejected."),
  ];
  const seen = await boardOf([...FINDING, ...VARIATIONS]);
  const bad = (list) => list.filter((c) => { const b = seen.get(c.label); return b.evidence !== 'verified' || b.unverified; }).map((c) => `${c.label.length > 90 ? `${c.label.slice(0, 90)}…` : c.label} → ${seen.get(c.label).evidence}${seen.get(c.label).unverified ? ' +unverified' : ''}`);
  const badFinding = bad(FINDING);
  const badVariations = bad(VARIATIONS);
  if (badFinding.length === FINDING.length) done('OPEN', `all ${FINDING.length} inputs of the finding turn a verified session stale although no file changed (and ${badVariations.length} of ${VARIATIONS.length} variations) — ${badFinding.slice(0, 4).join(' | ')} | ${badFinding.at(-1)}`);
  if (badFinding.length || badVariations.length) done('PARTIAL', `${badFinding.length} of the finding's ${FINDING.length} inputs and ${badVariations.length} of ${VARIATIONS.length} variations still lose "verified" — ${[...badFinding, ...badVariations].join(' | ')}`);
  done('FIXED', `edit → passing \`npm test\` → each of the finding's ${FINDING.length} inputs (the trailer commit, quoted ->/=>/>, jq, awk, git log format, \${VAR:-<unset>}, grep "=>", git checkout -b, a failed Edit) stays verified with no unverified flag, as do all ${VARIATIONS.length} variations; controls: a real redirect, git checkout main, sed -i and a successful Edit are stale`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
