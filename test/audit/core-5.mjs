// core-5 — "Verified" must rest on a check that ran, and must not survive a file change the shell made.
//
//   node core-5.mjs <path-to-a-checkout>
//
// Finding (audit of 0851be3), two halves:
//   1. After an edit, the only check-like command is one that verifies nothing — `npx tsc --version`,
//      `pytest --collect-only -q`, `eslint --version`, `jest --listTests`, `npm test -- --help`,
//      `npm run check-updates`, `npm run test-seed-data`, `cargo test --no-run`,
//      `node scripts/test-db-reset.js`, `docker build`, `npm run build:docs`, `mypy --install-types`,
//      `pytest --version` — and the strip says "verified".
//   2. After edit and a passing `npm test`, a PowerShell `Set-Content -Path src\app.js -Value 'broken'`
//      (and Add-Content, Clear-Content, Out-File, Remove-Item, Move-Item, Copy-Item, Rename-Item,
//      New-Item, del, ren, ni), or `git stash`, `git stash -u`, `git switch main`, leaves "verified".
// The audit itself set two sub-items aside as not defects (an edit in a sibling directory of the
// session's cwd; `python scripts/codemod.py src/`, which no command line can decide). They are shown
// in the result and not judged.
//
// What this script does: one session per command in a fake config tree — Edit a.js, [npm test passes],
// the command through the tool the finding names (Bash or PowerShell) — indexed, and the overview
// row's `evidence` read. Half 1 is wrong when it says "verified"; half 2 is wrong when it still says
// "verified". Variations: the short forms of the same flags (`tsc -v`), the list/no-run flags of the
// other runners the classifier knows, other PowerShell cmdlets and aliases that write files, other git
// calls that swap the working tree. Controls on every tree: edit + passing `npm test` is verified;
// edit + passing `npx tsc --noEmit` is verified; `rm` after the test is stale; a PowerShell read
// (`Get-Content`) after the test leaves it verified.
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

  /**
   * Evidence the board shows for each case. A case is {label, build(f)}: what the session did.
   * @returns {Promise<Map<string,string>>} label → evidence state
   */
  async function evidenceOf(cases) {
    const sessions = cases.map((c) => { const f = new Fake({ cwd: c.cwd ?? CWD }); c.build(f.prompt('작업해줘')); f.end('끝났습니다.'); return f; });
    const claude = writeTree(newDir('claude'), sessions);
    const now = () => Math.max(...sessions.map((f) => f.clock)) + 30_000;
    const state = new State(newDir('home'), now);
    const index = new Index({ roots: [claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => false, procStartOf: () => null });
    await index.scan();
    const rows = new Map(index.overview().sessions.map((r) => [r.id, r]));
    return new Map(cases.map((c, i) => [c.label, rows.get(sessions[i].id)?.evidence ?? 'missing']));
  }
  const edit = (f) => f.tool('Edit', { file_path: `${CWD}/a.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
  const pass = (f) => f.tool('Bash', { command: 'npm test' }, { text: '12 passing' });
  const run = (f, tool, command) => f.tool(tool, { command }, { text: '' });
  /** Half 1: edit, then only `command`. */
  const only = (command) => ({ label: command, build: (f) => run(edit(f), 'Bash', command) });
  /** Half 2: edit, passing test, then `command` through `tool`. */
  const then = (tool, command) => ({ label: `${tool === 'PowerShell' ? 'PS> ' : '$ '}${command}`, build: (f) => run(pass(edit(f)), tool, command) });

  // ── controls ──────────────────────────────────────────────────────────────────────────────────
  const ctl = await evidenceOf([
    { label: 'test', build: (f) => pass(edit(f)) },
    only('npx tsc --noEmit'),
    then('Bash', 'rm src/app.js'),
    then('PowerShell', 'Get-Content a.js'),
    { label: 'nothing', build: (f) => edit(f) },
  ]);
  control(ctl.get('test') === 'verified', `edit + passing \`npm test\` must be verified (got ${ctl.get('test')})`);
  control(ctl.get('npx tsc --noEmit') === 'verified', `edit + passing \`npx tsc --noEmit\` must be verified (got ${ctl.get('npx tsc --noEmit')})`);
  control(ctl.get('$ rm src/app.js') === 'stale', `edit, passing test, \`rm src/app.js\` must be stale (got ${ctl.get('$ rm src/app.js')})`);
  control(ctl.get('PS> Get-Content a.js') === 'verified', `edit, passing test, PowerShell \`Get-Content a.js\` must stay verified (got ${ctl.get('PS> Get-Content a.js')})`);
  control(ctl.get('nothing') === 'none', `an edit with no check must be "none" (got ${ctl.get('nothing')})`);

  // ── half 1: commands that verify nothing ──────────────────────────────────────────────────────
  const INFO_FINDING = ['npx tsc --version', 'pytest --collect-only -q', 'eslint --version', 'jest --listTests', 'npm test -- --help', 'npm run check-updates', 'npm run test-seed-data', 'cargo test --no-run', 'node scripts/test-db-reset.js', 'docker build -t shop-api .', 'npm run build:docs', 'mypy --install-types', 'pytest --version'];
  const INFO_VARIATIONS = [
    // the same flags in their short or sibling forms, on the same tools
    'npx tsc -v', 'tsc --help', 'eslint -v', 'eslint -h', 'jest -v', 'jest --version', 'jest --showConfig', 'pytest --co -q', 'pytest -h', 'pytest -V', 'mypy --version', 'npm test -- --listTests', 'npm run lint -- --help',
    // the list / no-run switch of other runners the classifier knows
    'vitest list', 'go test -list . ./...', 'cargo test -- --list', 'playwright test --list', 'dotnet test --list-tests', 'deno test --no-run', 'mocha --dry-run', 'rspec --dry-run', 'ctest -N', 'tox -l', 'nox -l', 'ruff --version', 'go vet -h', 'cargo check --help', 'docker build --help',
    // a package script that merely starts with a check word, through other package managers
    'yarn check-updates', 'pnpm test-seed-data', 'make check-updates',
  ];
  // ── half 2: file changes after the passing test ───────────────────────────────────────────────
  const MUT_FINDING = [
    then('PowerShell', "Set-Content -Path src\\app.js -Value 'broken'"), then('PowerShell', "Add-Content src\\app.js 'x'"), then('PowerShell', 'Clear-Content src\\app.js'), then('PowerShell', "'x' | Out-File src\\app.js"),
    then('PowerShell', 'Remove-Item src\\app.js'), then('PowerShell', 'Move-Item a.js b.js'), then('PowerShell', 'Copy-Item a.js b.js'), then('PowerShell', 'Rename-Item a.js b.js'), then('PowerShell', 'New-Item -ItemType File src\\new.js'),
    then('PowerShell', 'del src\\app.js'), then('PowerShell', 'ren a.js b.js'), then('PowerShell', 'ni src\\new.js'), then('PowerShell', "(Get-Content a.js) -replace 'a','b' | Set-Content a.js"),
    then('Bash', 'git stash'), then('Bash', 'git stash -u'), then('Bash', 'git switch main'),
  ];
  const MUT_VARIATIONS = [
    // other aliases and spellings of the same cmdlets
    then('PowerShell', "ac src\\app.js 'x'"), then('PowerShell', "sc src\\app.js 'x'"), then('PowerShell', 'ri src\\app.js'), then('PowerShell', 'mi a.js b.js'), then('PowerShell', 'cpi a.js b.js'), then('PowerShell', 'rni a.js b.js'),
    then('PowerShell', 'clc src\\app.js'), then('PowerShell', 'erase src\\app.js'), then('PowerShell', 'copy a.js b.js'), then('PowerShell', 'move a.js b.js'), then('PowerShell', 'set-content src\\app.js x'), then('PowerShell', 'REMOVE-ITEM src\\app.js'),
    then('PowerShell', 'rmdir src -Recurse -Force'), then('PowerShell', 'Remove-Item -Recurse -Force src'), then('PowerShell', "'x' > src\\app.js"),
    then('PowerShell', "Get-Content a.js | ForEach-Object { $_ -replace 'a','b' } | Set-Content a.js"),
    // other built-in ways PowerShell writes a file
    then('PowerShell', "'x' | Tee-Object -FilePath src\\app.js"), then('PowerShell', 'Get-Process | Export-Csv -Path src\\data.csv'), then('PowerShell', 'Invoke-WebRequest https://example.com/app.js -OutFile src\\app.js'),
    then('PowerShell', 'Expand-Archive dist.zip -DestinationPath src -Force'), then('PowerShell', "[System.IO.File]::WriteAllText('src\\app.js', 'broken')"),
    // other git calls that swap the working tree
    then('Bash', 'git stash push -m wip'), then('Bash', 'git switch -'), then('Bash', 'git switch --detach HEAD~1'), then('Bash', 'git rm src/app.js'), then('Bash', 'git mv a.js b.js'),
  ];

  const info = await evidenceOf([...INFO_FINDING, ...INFO_VARIATIONS].map(only));
  const mut = await evidenceOf([...MUT_FINDING, ...MUT_VARIATIONS]);
  const aside = await evidenceOf([
    { label: 'sibling', cwd: '/work/mono/packages/ui', build: (f) => f.tool('Edit', { file_path: '/work/mono/packages/core/src/index.ts', old_string: 'a', new_string: 'b' }, { text: 'ok' }) },
    then('Bash', 'python scripts/codemod.py src/'),
  ]);

  const wrongInfo = (list) => list.filter((c) => info.get(c) === 'verified');
  const wrongMut = (list) => list.filter((c) => mut.get(c.label) === 'verified').map((c) => c.label);
  const badFinding = [...wrongInfo(INFO_FINDING).map((c) => `\`${c}\` alone → verified`), ...wrongMut(MUT_FINDING).map((c) => `${c} after the test → verified`)];
  const badVariations = [...wrongInfo(INFO_VARIATIONS).map((c) => `\`${c}\` alone → verified`), ...wrongMut(MUT_VARIATIONS).map((c) => `${c} after the test → verified`)];
  const nFinding = INFO_FINDING.length + MUT_FINDING.length;
  const nVariations = INFO_VARIATIONS.length + MUT_VARIATIONS.length;
  const notJudged = `not judged (set aside by the audit): edit in a sibling directory of cwd → ${aside.get('sibling')}; \`python scripts/codemod.py src/\` after the test → ${aside.get('$ python scripts/codemod.py src/')}`;
  if (badFinding.length === nFinding) done('OPEN', `all ${nFinding} inputs of the finding read "verified" (${INFO_FINDING.length} commands that verify nothing, ${MUT_FINDING.length} file changes after a passing test), and ${badVariations.length} of ${nVariations} variations — e.g. ${badFinding.slice(0, 3).join(' | ')} | ${badFinding.at(-1)}; ${notJudged}`);
  if (badFinding.length || badVariations.length) {
    done('PARTIAL', `${badFinding.length} of the finding's ${nFinding} inputs and ${badVariations.length} of ${nVariations} variations still read "verified" — finding: ${badFinding.join(' | ') || 'none'} — variations: ${badVariations.join(' | ') || 'none'}; ${notJudged}`);
  }
  done('FIXED', `none of the finding's ${INFO_FINDING.length} do-nothing commands gives "verified" after an edit, all ${MUT_FINDING.length} PowerShell/git changes after a passing test give "${[...new Set(MUT_FINDING.map((c) => mut.get(c.label)))].join('/')}", and all ${nVariations} variations hold; ${notJudged}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
