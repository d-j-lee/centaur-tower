// The speed kit a person runs on their own PC (test/measure/perf-kit.mjs): what it reads of the plugins' manifests, of
// `claude --debug-file` logs and of processes, what it prints, and that a run leaves nothing behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { growth, tmpDir } from '../helpers.js';
import {
  parseArgs, manifestsOf, hooksOf, casesOf, manifestLine, INPUTS, matcherAccepts, statsOf, parseDebugLine, centaurKind, centaurVersion,
  summarizeDebug, debugTable, roleOf, aggregateSamples, PS_SAMPLER, pasteBlock, machineOf, KIT, shapeOf, summaryOf, treeOf, loadSetup,
  scratchEnv, logName, commitOf, MARK_OPEN, MARK_CLOSE, defenderState,
} from '../measure/perf-kit.mjs';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AT = '2026-12-20T01:00:00.000Z';
const C = (ev) => `node \${CLAUDE_PLUGIN_ROOT}/bin/centaur.js hook ${ev}`;
const CACHE = (v, ev) => `node C:\\Users\\hong\\.claude\\plugins\\cache\\centaur-tower\\centaur\\${v}\\bin\\centaur.js hook ${ev}`;

// ── the debug log's `Hooks:` lines (hooks.md "Debug hooks", GROUND-TRUTH §3) ──────────────────────────

test('the documented example line reads as the docs describe it', () => {
  const r = parseDebugLine(`${AT} [DEBUG] Hooks: PostToolUse:Write [.claude/hooks/log-write.sh] finished with status 0 (31ms)`);
  assert.deepEqual({ ...r, ts: undefined }, { ts: undefined, event: 'PostToolUse', match: 'Write', command: '.claude/hooks/log-write.sh', source: '', outcome: 'finished', status: 0, ms: 31 });
});

test('every documented way a run ends is read, with or without a duration', () => {
  const end = (tail) => parseDebugLine(`${AT} [DEBUG] Hooks: Stop [${C('Stop')}] ${tail}`);
  assert.deepEqual([end('timed out after 10000ms').outcome, end('timed out after 10000ms').ms], ['timed_out', 10000]);
  assert.equal(end('cancelled').outcome, 'cancelled');
  assert.equal(end('moved to the background (12ms)').outcome, 'background');
  assert.equal(end('failed to start').outcome, 'failed_to_start');
  assert.deepEqual([end('completed with status 0').outcome, end('completed with status 0').ms], ['completed', null]);
  assert.equal(end('finished with status 2 (40ms)').status, 2);
});

test('a CRLF line, a plugin note and a command with brackets still read; another shape is counted, not lost', () => {
  const r = parseDebugLine(`${AT} [DEBUG] Hooks: PreToolUse:Bash [node "C:\\a [b]\\centaur.js" hook PreToolUse] (plugin centaur@centaur-tower) finished with status 0 (284ms)\r`);
  assert.equal(r.command, 'node "C:\\a [b]\\centaur.js" hook PreToolUse');
  assert.equal(r.source, '(plugin centaur@centaur-tower)');
  assert.equal(r.ms, 284);
  assert.deepEqual(parseDebugLine(`${AT} [DEBUG] Hooks: a shape nobody wrote down`), { unparsed: true });
  assert.equal(parseDebugLine(`${AT} [DEBUG] "Hook PostToolUse:Write (PostToolUse) success:\\nhook-ran"`), null);
});

test("Centaur's hooks are told apart by the command, in both spellings of its path, and the waiter by its kind", () => {
  assert.equal(centaurKind(C('PreToolUse')), 'PreToolUse');
  assert.equal(centaurKind(`${CACHE('0.5.3', 'Wait')} --hard 43500`), 'Wait');
  assert.equal(centaurKind('~/bin/guard.sh'), null);
  // An exec-form line whose bracket holds the program alone is still Centaur's when the plugin part names it.
  assert.equal(centaurKind('node', '(plugin centaur@centaur-tower)'), 'other');
});

test('of the path a hook ran from, only the version segment of the plugin cache is kept', () => {
  assert.equal(centaurVersion(CACHE('0.5.3', 'Wait')), '0.5.3');
  assert.equal(centaurVersion('node /home/u/.claude/plugins/cache/centaur-tower/centaur/0.5.2/bin/centaur.js hook Stop'), '0.5.2');
  assert.equal(centaurVersion(C('Stop')), null);
  assert.equal(centaurVersion('node /src/centaur-tower/bin/centaur.js hook Stop'), null);
});

const LOG = [
  `${AT} [DEBUG] Hooks: SessionStart:startup [${C('SessionStart')}] finished with status 0 (300ms)`,
  '2026-12-20T01:01:00.000Z [DEBUG] Hooks: UserPromptSubmit [' + C('UserPromptSubmit') + '] finished with status 0 (200ms)',
  '2026-12-20T01:01:03.000Z [DEBUG] Hooks: PreToolUse:mcp__acme__drop_table [' + C('PreToolUse') + '] finished with status 0 (100ms)',
  '2026-12-20T01:01:03.000Z [DEBUG] Hooks: PreToolUse:Bash [/home/hong/bin/guard.sh --token s3cr3t] finished with status 0 (40ms)',
  // Stop and the waiter end together: the waiter moved to the background, and does not block in any of its lines.
  '2026-12-20T01:01:09.000Z [DEBUG] Hooks: Stop [' + C('Stop') + '] finished with status 0 (300ms)',
  '2026-12-20T01:01:09.000Z [DEBUG] Hooks: Stop [node /x/centaur.js hook Wait] moved to the background (5ms)',
  '2026-12-20T01:09:09.000Z [DEBUG] Hooks: Stop [node /x/centaur.js hook Wait] finished with status 0 (480000ms)',
  '2026-12-20T01:10:00.000Z [DEBUG] Hooks: UserPromptSubmit [' + C('UserPromptSubmit') + '] finished with status 0 (200ms)',
  // two PreToolUse runs that overlap (parallel tool calls): the union counts their 150 ms once
  '2026-12-20T01:10:01.000Z [DEBUG] Hooks: PreToolUse:Bash [' + C('PreToolUse') + '] finished with status 0 (150ms)',
  '2026-12-20T01:10:01.000Z [DEBUG] Hooks: PreToolUse:Bash [' + C('PreToolUse') + '] finished with status 0 (150ms)',
];

test('a summary splits turns at Centaur prompts, counts parallel runs once in the union, and leaves background runs out', () => {
  const s = summarizeDebug(LOG, { name: 'on.txt' });
  assert.equal(s.turns, 2);
  assert.equal(s.beforeFirstPrompt, 300);
  // turn 1: 200 + 100 + 300 (no overlap); turn 2: 200 + 150 + 150, of which the two PreToolUse overlap: union 350
  assert.deepEqual([s.turnSum.median, s.turnUnion.median], [500, 350]);
  assert.equal(s.turnUnion.max, 600);
  assert.equal(s.turnSum.max, 600);
  assert.equal(summarizeDebug(LOG.slice(7), {}).turnUnion.median, 350);
  const wait = s.rows.find((r) => r.event === 'Stop (Wait)');
  assert.deepEqual([wait.runs, wait.total], [2, 0]);
});

test('Centaur rows are split by the version the plugin cache ran, and print that version alone', () => {
  const lines = [
    `${AT} [DEBUG] Hooks: PreToolUse:Bash [${CACHE('0.5.2', 'PreToolUse')}] finished with status 0 (300ms)`,
    `${AT} [DEBUG] Hooks: PreToolUse:Bash [${CACHE('0.5.3', 'PreToolUse')}] finished with status 0 (200ms)`,
    `${AT} [DEBUG] Hooks: PostToolBatch [${CACHE('0.5.2', 'PostToolBatch')}] finished with status 0 (250ms)`,
  ];
  const s = summarizeDebug(lines, { name: 'mixed.txt' });
  assert.deepEqual(s.rows.map((r) => `${r.source} ${r.event}`).sort(), ['centaur 0.5.2 PostToolBatch', 'centaur 0.5.2 PreToolUse:Bash', 'centaur 0.5.3 PreToolUse:Bash']);
  const text = debugTable([s]);
  assert.match(text, /\| centaur 0\.5\.2 \| PostToolBatch \|/);
  for (const secret of ['hong', 'Users', 'cache', 'centaur.js']) assert.ok(!text.includes(secret), secret);
});

test('a hook that ran ten seconds or more is counted apart: a gated command may have waited for a human', () => {
  const s = summarizeDebug([`${AT} [DEBUG] Hooks: PreToolUse:Bash [${C('PreToolUse')}] finished with status 0 (15000ms)`, `${AT} [DEBUG] Hooks: PreToolUse:Bash [${C('PreToolUse')}] finished with status 0 (150ms)`], { name: 'x' });
  assert.equal(s.rows[0].long, 1);
  assert.match(debugTable([s]), /≥10 s/);
});

test('what a summary prints names no path, no command of another hook and no MCP server or tool', () => {
  const text = debugTable([summarizeDebug(LOG, { name: 'on.txt' })]);
  for (const secret of ['hong', 'guard', 's3cr3t', 'acme', 'drop_table', '/x/', 'CLAUDE_PLUGIN_ROOT']) assert.ok(!text.includes(secret), secret);
  assert.match(text, /PreToolUse:mcp__…/);
  assert.match(text, /\| other \| PreToolUse \|/);
});

test('a log without hook lines says which Claude Code writes them; one without Centaur says the plugin did not run', () => {
  assert.match(debugTable([summarizeDebug([`${AT} [DEBUG] started`], { name: 'old.txt' })]), /older than 2\.1\.296/);
  const off = debugTable([summarizeDebug([LOG[3]], { name: 'off.txt' })]);
  assert.match(off, /no Centaur hook ran/i);
});

test('a log file is named by its file name only, and only when that name is plain', () => {
  assert.equal(logName(path.join('C:', 'Users', 'hong', 'centaur-on.txt'), 0), 'centaur-on.txt');
  assert.equal(logName('/tmp/a b/c d.txt', 1), 'log 2');
  assert.equal(logName('/tmp/x/한글.txt', 2), 'log 3');
});

test('summarizing grows linearly with the log', () => {
  const big = Array.from({ length: 40_000 }, (_, i) => LOG[i % LOG.length]);
  const took = growth(big, big.slice(0, 10_000), (lines) => summarizeDebug(lines));
  assert.ok(took.ok, took.detail);
});

test('a line the kit cannot place is shown as its shape, with every word of the session masked', () => {
  const shape = shapeOf(`${AT} [DEBUG] Hooks: PreToolUse:Bash {/home/hong/secret.sh} newly finished somehow (31ms)`);
  assert.equal(shape, 'Hooks: PreToolUse:Bash {/a/a/a.a} a finished a (0ms)');
  const s = summarizeDebug([`${AT} [DEBUG] Hooks: odd one`], { name: 'x' });
  assert.deepEqual([s.unparsed, s.shapes], [1, ['Hooks: a a']]);
});

// ── what the plugins register ────────────────────────────────────────────────────────────────────

test('the kit measures every command hook every plugin of the marketplace registers, each with an input of its own', () => {
  const manifests = manifestsOf(repo);
  const hooks = hooksOf(manifests);
  const events = new Set();
  for (const m of manifests) for (const [event, groups] of Object.entries(m.hooks)) for (const g of groups) for (const h of g.hooks) if (h.type === 'command') events.add(event);
  assert.ok(events.size > 0);
  for (const e of events) assert.ok(INPUTS[e], `no stdin sample for ${e}: add one to INPUTS, or the kit runs it on the common keys alone`);
  const labels = casesOf(hooks).map((c) => c.label);
  for (const h of hooks) assert.ok(labels.some((l) => l.startsWith(`hook ${h.event}`)), `${h.event} (${h.kind}) is not measured`);
  for (const c of casesOf(hooks)) assert.ok(!c.args.some((a) => a.includes('${CLAUDE_PLUGIN_ROOT}')), 'the plugin root is filled in');
  assert.equal(new Set(labels).size, labels.length, 'one label per case');
});

test('every "hook <Kind>" any manifest in the repository names is measured, whatever layout declares it', () => {
  const kinds = new Set();
  // A command hook handler anywhere in any JSON file: {type: 'command', args: [..., 'hook', '<Kind>', ...]}.
  const handlers = (v) => {
    if (Array.isArray(v)) { v.forEach(handlers); return; }
    if (!v || typeof v !== 'object') return;
    if (v.type === 'command' && Array.isArray(v.args) && v.args.includes('hook')) kinds.add(v.args[v.args.indexOf('hook') + 1]);
    Object.values(v).forEach(handlers);
  };
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'test', 'worktrees', 'vendor'].includes(d.name)) continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (d.name.endsWith('.json')) { try { handlers(JSON.parse(fs.readFileSync(p, 'utf8'))); } catch { /* not JSON */ } }
    }
  };
  walk(repo);
  assert.ok(kinds.size > 0);
  const measured = new Set(hooksOf(manifestsOf(repo)).map((h) => h.kind));
  for (const k of kinds) assert.ok(measured.has(k), `hook ${k} is declared but the kit does not read where`);
});

test('handlers that differ only in `--if <name>` collapse into one case, and the inputs follow each group\'s matcher', () => {
  const names = Array.from({ length: 117 }, (_, i) => `n${i}`);
  const manifests = [{
    plugin: 'centaur', root: '/r', hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: names.map((n, i) => ({ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'PreToolUse', ...(i % 2 ? ['--if', n] : [`--if=${n}`])], if: `Bash(${n} *)` })) },
        { matcher: '^mcp__', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'PreToolUse'] }] },
      ],
      Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'Stop'] }] }],
    },
  }];
  const hooks = hooksOf(manifests);
  const bash = hooks.find((h) => h.matcher === 'Bash');
  assert.deepEqual([bash.handlers, bash.ifs], [117, 117]);
  const cases = casesOf(hooks);
  assert.ok(cases.length <= 20, `${cases.length} cases`);
  const pre = cases.filter((c) => c.label.startsWith('hook PreToolUse')).map((c) => c.label);
  assert.equal(pre.length, 3);
  assert.ok(pre.some((l) => /^hook PreToolUse, Bash, no rule .*117 handlers/.test(l)), pre.join(' | '));
  // A Bash-only group gets no MCP input, and an MCP-only group gets no Bash input: calls Claude Code never makes.
  assert.equal(pre.filter((l) => l.includes('mcp__')).length, 1);
  assert.match(manifestLine(hooks), /117 with "if"/);
});

test('a matcher is read the way Claude Code reads one: a list of names, or a regular expression', () => {
  assert.equal(matcherAccepts('Bash', 'Bash'), true);
  assert.equal(matcherAccepts('Bash', 'mcp__x__y'), false);
  assert.equal(matcherAccepts('Edit|Write', 'Write'), true);
  assert.equal(matcherAccepts('^(?:Bash|PowerShell)$|^mcp__', 'mcp__github__list'), true);
  assert.equal(matcherAccepts('^(?:Bash|PowerShell)$|^mcp__', 'Write'), false);
  assert.equal(matcherAccepts(undefined, 'x'), true);
  assert.equal(matcherAccepts('', 'x'), true);
  assert.equal(matcherAccepts('*', 'x'), true);
  assert.equal(matcherAccepts('idle_prompt|permission_prompt', undefined), true);
});

test('with a tower only the hooks that ask it, and none that runs in the background, are timed again', () => {
  const hooks = [
    { plugin: 'centaur', event: 'Notification', kind: 'Notification', command: 'node', args: ['x', 'hook', 'Notification'], async: true, handlers: 1 },
    { plugin: 'centaur', event: 'Stop', kind: 'Stop', command: 'node', args: ['x', 'hook', 'Stop'], handlers: 1 },
  ];
  assert.deepEqual(casesOf(hooks, { mode: 'tower' }).map((c) => c.label), ['hook Stop · tower']);
  assert.deepEqual(casesOf(hooks, { mode: 'tower', tag: 'tree 0.5.2' }).map((c) => c.label), ['[tree 0.5.2] hook Stop · tower']);
});

test('the auto PreCompact sample sends custom_instructions null, as Claude Code does', () => {
  const sample = INPUTS.PreCompact.find((s) => s.name === 'auto');
  assert.equal(sample.make({ transcript: 't', cwd: 'c' }).custom_instructions, null);
});

// ── an older release beside this one (--tree) ────────────────────────────────────────────────────

function fixtureTree(version, { statussetup = false } = {}) {
  const dir = tmpDir('perf-kit-tree-');
  fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'hooks'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'src', 'cli'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'centaur-tower', version }));
  fs.writeFileSync(path.join(dir, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'centaur-tower', plugins: [{ name: 'centaur', source: './' }] }));
  fs.writeFileSync(path.join(dir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolBatch: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'PostToolBatch'] }] }] } }));
  fs.writeFileSync(path.join(dir, 'bin', 'centaur.js'), '');
  fs.writeFileSync(path.join(dir, 'src', 'cli', 'statusline.js'), "export const setupSnippet = () => ({ from: 'statusline' }); export const shellFor = () => ['sh', ['-c']];\n");
  if (statussetup) fs.writeFileSync(path.join(dir, 'src', 'cli', 'statussetup.js'), "export const setupSnippet = () => ({ from: 'statussetup' }); export const shellFor = () => ['sh', ['-c']];\n");
  return dir;
}

test('an older release unzipped beside this one is read for its own hooks, under its version', () => {
  const dir = fixtureTree('0.5.2');
  const t = treeOf(dir);
  assert.equal(t.problem, null);
  assert.equal(t.version, '0.5.2');
  const cases = casesOf(t.hooks, { tag: `tree ${t.version}` });
  assert.deepEqual(cases.map((c) => c.label), ['[tree 0.5.2] hook PostToolBatch, 2 calls']);
  assert.ok(cases[0].args[0].startsWith(dir), 'its own plugin root');
  assert.match(treeOf(tmpDir('perf-kit-empty-')).problem, /not a centaur-tower folder/);
});

test("the status line's setup comes from statussetup.js when the tree has it, else from statusline.js", async () => {
  assert.equal((await loadSetup(fixtureTree('0.5.2'))).setupSnippet().from, 'statusline');
  assert.equal((await loadSetup(fixtureTree('0.5.3', { statussetup: true }))).setupSnippet().from, 'statussetup');
  const own = await loadSetup(repo);
  assert.equal(typeof own.setupSnippet, 'function');
  assert.equal(typeof own.shellFor, 'function');
});

// ── numbers, arguments, the paste block, processes ───────────────────────────────────────────────

test('the first run is the cold one, apart; the median and p90 are over the rest', () => {
  assert.deepEqual(statsOf([900, 10, 20, 30, 40]), { n: 4, first: 900, median: 20, p90: 40, max: 40 });
  assert.equal(statsOf([5, 7], { coldFirst: false }).median, 5);
  assert.equal(statsOf([]).n, 0);
});

test('wrong arguments are refused before anything runs', () => {
  for (const argv of [['--parse-debug'], ['--runs', '0'], ['--sample', '2'], ['--what'], ['--only'], ['--tree'], ['--tree', '--hung']]) assert.ok(parseArgs(argv).problem, argv.join(' '));
  assert.deepEqual(parseArgs(['--parse-debug', 'a.txt', 'b.txt', '--json']).files, ['a.txt', 'b.txt']);
  assert.equal(parseArgs(['--tree', 'old']).tree, 'old');
  assert.equal(parseArgs([]).problem, null);
});

test('the paste block carries the kit and the machine, and no home, user or temp folder', () => {
  const text = pasteBlock({ kit: KIT, title: 't', version: '0.5.3', commit: 'abc1234', machine: machineOf(), body: '| a |' });
  assert.ok(text.startsWith(MARK_OPEN));
  assert.ok(text.endsWith(MARK_CLOSE));
  assert.match(text, /centaur\.perf-kit\/1/);
  for (const p of [os.homedir(), os.tmpdir(), os.userInfo().username, os.hostname()].filter((x) => x && x.length > 2)) assert.ok(!text.includes(p), p);
});

test('every child is given a home, app data, state, Claude config and temp folder of the scratch folder', () => {
  const scratch = path.join('/scratch');                         // '\\scratch' on Windows: compare in the platform's own form
  const dirs = Object.fromEntries(['home', 'appdata', 'local', 'tmp', 'claude', 'work'].map((k) => [k, path.join(scratch, k)]));
  const env = scratchEnv(dirs, path.join(scratch, 'state'));
  for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP', 'CLAUDE_CONFIG_DIR', 'CENTAUR_HOME']) assert.ok(env[k]?.startsWith(scratch), k);
  for (const k of Object.keys(env)) assert.ok(!/TOKEN|KEY|SECRET|ANTHROPIC/i.test(k), k);
});

test('the Defender query is a child like the others: it runs in the scratch environment, and only on Windows', () => {
  const scratch = path.join('/scratch');
  const dirs = Object.fromEntries(['home', 'appdata', 'local', 'tmp', 'claude', 'work'].map((k) => [k, path.join(scratch, k)]));
  const env = scratchEnv(dirs, path.join(scratch, 'state'));
  const calls = [];
  const run = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { stdout: 'False\r\n' }; };
  // Windows PowerShell expands its user folders from %USERPROFILE%: run with the human's, it writes AppData there.
  assert.equal(defenderState({ env, platform: 'win32', run }), 'on');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.env, env, 'the scratch environment, not the parent\'s');
  assert.equal(defenderState({ env, platform: 'linux', run }), null);
  assert.equal(calls.length, 1, 'nothing runs off Windows');
});

test('a Defender query that gives no answer on Windows says so in the report rather than leaving the line out (verify3 F4)', () => {
  const env = {};
  // Timed out (spawnSync gives an error and no output), no such command, or a word PowerShell did not print as asked.
  for (const r of [{ error: new Error('ETIMEDOUT'), stdout: '' }, { stdout: '', stderr: 'Get-MpPreference : not recognized' }, { stdout: 'Nope\r\n' }]) {
    assert.equal(defenderState({ env, platform: 'win32', run: () => r }), 'not read (PowerShell gave no answer in 5 s from the scratch environment)', JSON.stringify(r));
  }
  assert.equal(defenderState({ env, platform: 'win32', run: () => { throw new Error('spawn EPERM'); } }), 'not read (PowerShell gave no answer in 5 s from the scratch environment)');
  assert.equal(defenderState({ env, platform: 'win32', run: () => ({ stdout: 'True' }) }), 'off');
});

test("the commit is read from the checkout's .git, a worktree's too, and is null for a ZIP", () => {
  // Checkouts built here, so the test passes in a folder that is not one (a ZIP or Release folder, README's way to get it).
  const A = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const B = 'b1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const C = 'c1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const loose = tmpDir('perf-kit-git-');
  write(path.join(loose, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(loose, '.git', 'refs', 'heads', 'main'), `${A}\n`);
  assert.equal(commitOf(loose), A.slice(0, 7), 'a branch\'s loose ref');
  const packed = tmpDir('perf-kit-git-');
  write(path.join(packed, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(packed, '.git', 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted\n${B} refs/heads/main\n`);
  assert.equal(commitOf(packed), B.slice(0, 7), 'a packed ref');
  const detached = tmpDir('perf-kit-git-');
  write(path.join(detached, '.git', 'HEAD'), `${C}\n`);
  assert.equal(commitOf(detached), C.slice(0, 7), 'a detached HEAD');
  // A worktree: .git is a file naming its git dir, whose commondir leads to the main .git where the branch's ref is.
  const tree = tmpDir('perf-kit-worktree-');
  const own = path.join(loose, '.git', 'worktrees', 'w');
  write(path.join(own, 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(own, 'commondir'), '../..\n');
  write(path.join(tree, '.git'), `gitdir: ${own}\n`);
  assert.equal(commitOf(tree), A.slice(0, 7), 'a worktree\'s');
  assert.equal(commitOf(tmpDir('perf-kit-zip-')), null);
});

test('a process is kept as its role alone', () => {
  assert.equal(roleOf('node.exe', 'node C:\\Users\\hong\\centaur\\bin\\centaur.js tower --port 7373'), 'centaur tower');
  assert.equal(roleOf('node.exe', '"C:\\Program Files\\nodejs\\node.exe" C:/u/centaur/bin/centaur.js hook PreToolUse'), 'centaur hook PreToolUse');
  assert.equal(roleOf('claude.exe', ''), 'Claude Code');
  assert.equal(roleOf('MsMpEng.exe', null), 'Defender (MsMpEng)');
  assert.equal(roleOf('chrome.exe', 'x'), null);
  const agg = aggregateSamples([
    { t: 0, procs: [{ pid: 1, name: 'node.exe', cmd: 'node centaur.js watch', cpuMs: 0, ws: 300 * 1048576, priv: 0 }] },
    { t: 1000, procs: [{ pid: 1, name: 'node.exe', cmd: 'node centaur.js watch', cpuMs: 50, ws: 320 * 1048576, priv: 0 }] },
  ]);
  assert.deepEqual(agg, [{ role: 'centaur watch', processes: 1, cpuAvg: 5, cpuMax: 5, wsMaxMb: 320, privMaxMb: 0 }]);
  assert.ok(!JSON.stringify(agg).includes('centaur.js'));
});

test('the Windows sampler runs on Windows PowerShell 5.1: none of the newer operators or members', () => {
  const ps = PS_SAMPLER(10);
  assert.match(ps, /\$PID/);
  for (const newer of ['TickCount64', '??', '?.', ' && ', ' || ', '-Parallel', 'ForEach-Object -Parallel', '-AsHashtable']) assert.ok(!ps.includes(newer), newer);
});

test('the Windows sampler writes UTF-8 without a byte order mark, set before its first line: the kit reads its output as UTF-8', () => {
  // Windows PowerShell 5.1 writes stdout in the console's code page. In cp932 or Big5 a character's second byte can be
  // 0x5C (a backslash), and a command line holding one (C:\Users\表\…) is a JSON line the kit cannot parse and drops.
  const ps = PS_SAMPLER(10);
  const set = ps.indexOf('[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false');
  assert.ok(set >= 0, ps);
  assert.ok(set < ps.indexOf('[Console]::Out.WriteLine'), 'before the first line it writes');
  assert.ok(set < ps.indexOf('for ('), 'once, before the loop');
});

test('the summary counts only the hooks a turn waits for: none that runs in the background', () => {
  const hooks = [
    { event: 'UserPromptSubmit', kind: 'UserPromptSubmit' }, { event: 'Stop', kind: 'Stop' },
    { event: 'Stop', kind: 'Wait', asyncRewake: true }, { event: 'Notification', kind: 'Notification', async: true },
  ];
  const rows = [
    { label: 'node -e 0 (start floor)', median: 120 }, { label: 'hook UserPromptSubmit', median: 200 }, { label: 'hook Stop', median: 190 },
    { label: 'hook Stop (Wait) [asyncRewake]', median: 900 }, { label: 'hook PreToolUse, Bash, no rule', median: 180 },
    { label: 'hook Stop · tower', median: 999 }, { label: 'status line, as Claude Code starts it (bash.exe), tower off', median: 520 },
    { label: '[tree 0.5.2] hook UserPromptSubmit', median: 400 }, { label: '[tree 0.5.2] hook Stop', median: 300 },
  ];
  const text = summaryOf(rows, hooks, null);
  assert.match(text, /Node starts in 120 ms/);
  assert.match(text, /Every turn waits for 2 hook run\(s\): 390 ms/);
  assert.match(text, /PreToolUse hook waits 180 ms/);
  assert.match(text, /status line costs 520 ms a run; --setup asks for one only after a message/);
  assert.match(summaryOf(rows, hooks, 5), /every 5 s/);
  assert.match(summaryOf(rows, hooks, null, { tag: 'tree 0.5.2' }), /Every turn waits for 2 hook run\(s\): 700 ms/);
});

// ── the comparison session with the plugin off ───────────────────────────────────────────────────

test('plugins-off.json turns off this marketplace\'s plugin for one session and nothing else', () => {
  const market = JSON.parse(fs.readFileSync(path.join(repo, '.claude-plugin', 'marketplace.json'), 'utf8'));
  const off = JSON.parse(fs.readFileSync(path.join(repo, 'test', 'measure', 'plugins-off.json'), 'utf8'));
  assert.deepEqual(Object.keys(off), ['enabledPlugins']);
  assert.deepEqual(off.enabledPlugins, Object.fromEntries(market.plugins.map((p) => [`${p.name}@${market.name}`, false])));
});

// ── the whole run leaves nothing behind ──────────────────────────────────────────────────────────

test('a short run measures this release and an older tree, prints the block, and leaves nothing in the folders it was given', { timeout: 120_000 }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-kit-test-'));
  try {
    const d = Object.fromEntries(['tmp', 'home', 'ch', 'cc'].map((k) => [k, path.join(root, k)]));
    for (const p of Object.values(d)) fs.mkdirSync(p);
    const env = { ...process.env, TMPDIR: d.tmp, TEMP: d.tmp, TMP: d.tmp, HOME: d.home, USERPROFILE: d.home, CENTAUR_HOME: d.ch, CLAUDE_CONFIG_DIR: d.cc };
    const version = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
    const r = spawnSync(process.execPath, [path.join(repo, 'test', 'measure', 'perf-kit.mjs'), '--runs', '1', '--no-tower', '--tree', repo, '--only', 'floor|PreToolUse, Bash, no rule|status line'], { env, encoding: 'utf8', timeout: 110_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /----- paste from here -----[\s\S]*node -e 0[\s\S]*hook PreToolUse, Bash, no rule[\s\S]*status line[\s\S]*----- to here -----/);
    assert.ok(r.stdout.includes(`[tree ${version}] hook PreToolUse, Bash, no rule`), r.stdout);
    const block = r.stdout.slice(r.stdout.indexOf(MARK_OPEN));
    for (const p of [repo, root, os.homedir(), os.userInfo().username].filter((x) => x && x.length > 2)) assert.ok(!block.includes(p), `the block names ${p}`);
    for (const p of Object.values(d)) assert.deepEqual(fs.readdirSync(p), [], `${path.basename(p)} is left empty`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
