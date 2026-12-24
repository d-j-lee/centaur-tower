// The hook's fast path (D104): every event loads only what every event needs — the state directory's reader, where
// it is, the tab ring, the rule ids and which tools go where — and the rest where it is used. The gate's rules (and the
// shell parser behind them) load only once a tower is known to be running: with none the gate answers nothing whatever
// its rules say. A module loaded on demand that fails keeps rule 4: exit 0, logged; the gate's own load failure while a
// tower runs asks, as a policy the gate cannot read does (D7).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { hookClosure, closureGaps, staticImports } from '../../scripts/hook-closure.js';
import { RULE_IDS } from '../../src/core/ruleids.js';
import { GATE_RULE_IDS, isGatedTool as gateIsGatedTool } from '../../src/core/gate.js';
import { answerKindOf as answerAnswerKindOf } from '../../src/core/answer.js';
import { answerKindOf, isGatedTool } from '../../src/core/hooktools.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '66666666-aaaa-4bbb-8ccc-0000000000e1';

/** A tree of files under a fresh directory: { 'rel/path': 'text' }. */
function tree(files) {
  const dir = tmpDir('centaur-lean-');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

test('staticImports follows a module\'s static imports and re-exports only, by the reader the closure uses', () => {
  const dir = tree({
    'src/a.js': "import fs from 'node:fs';\nimport { b } from './b.js';\nexport { c } from './c.js';\nexport async function late() { return import('./late.js'); }\n",
    'src/b.js': "import { d } from './deep/d.js';\nexport const b = 1;\n",
    'src/c.js': "export const c = 1;\n",
    'src/deep/d.js': "// once: import { x } from '../x.js';\nexport const d = 1;\n",
    'src/late.js': "import { e } from './e.js';\nexport const late = 1;\n",
    'src/e.js': "export const e = 1;\n",
  });
  assert.deepEqual(staticImports(dir, 'src/a.js'), ['src/a.js', 'src/b.js', 'src/c.js', 'src/deep/d.js']);
});

test('a hook loads up front only what every event needs', () => {
  assert.deepEqual(staticImports(ROOT, 'src/hooks/hook.js'), [
    'src/core/hooktools.js', 'src/core/ruleids.js', 'src/hooks/hook.js', 'src/hooks/signals.js', 'src/store/paths.js', 'src/store/state.js',
  ]);
});

test('the state directory\'s reader loads no rule table and no shell parser: it reads the rule ids from their own leaf, the same ids the gate has', () => {
  const loaded = staticImports(ROOT, 'src/store/state.js');
  for (const rel of ['src/core/gate.js', 'src/core/shell.js']) assert.ok(!loaded.includes(rel), rel);
  assert.deepEqual([...RULE_IDS], GATE_RULE_IDS);
  assert.ok(Object.isFrozen(RULE_IDS));
});

test('which tools the gate sees and which the tower answers are said once: the gate and the answer cards re-export the leaf\'s', () => {
  assert.equal(gateIsGatedTool, isGatedTool);
  assert.equal(answerAnswerKindOf, answerKindOf);
  for (const [name, gated, kind] of [['Bash', true, null], ['PowerShell', true, null], ['Agent', true, null], ['Workflow', true, null], ['mcp__x__y', true, null],
    ['AskUserQuestion', false, 'question'], ['ExitPlanMode', false, 'plan'], ['Read', false, null], ['bash', false, null], [null, false, null], [42, false, null]]) {
    assert.equal(isGatedTool(name), gated, String(name));
    assert.equal(answerKindOf(name), kind, String(name));
  }
});

test('the closure still holds every module the hook loads on demand, and follows them all', () => {
  const files = hookClosure(ROOT);
  const paths = files.map((f) => f.path);
  for (const rel of ['src/core/gate.js', 'src/core/shell.js', 'src/core/answer.js', 'src/core/release.js', 'src/core/wake.js', 'src/store/unanswered.js', 'src/core/hooktools.js', 'src/core/ruleids.js']) {
    assert.ok(paths.includes(rel), rel);
  }
  assert.deepEqual(closureGaps(files), []);
});

// ── as a process ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** A copy of the command line and its modules, with `broken` (a path under src/) made unparseable. */
function brokenCopy(broken) {
  const dir = tmpDir('centaur-broken-');
  for (const part of ['bin', 'src', 'web']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  if (broken) fs.appendFileSync(path.join(dir, broken), '\nexport const = ;\n');
  return dir;
}
const PUSH = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', cwd: '/work/app', tool_input: { command: 'git push --force origin main' } };
/** A module that records every module URL the process loads, into the file CENTAUR_TEST_RECORD names (Node's own module hooks). */
const RECORDER = `import { registerHooks } from 'node:module';
import fs from 'node:fs';
registerHooks({ load(url, context, next) { fs.appendFileSync(process.env.CENTAUR_TEST_RECORD, url + '\\n'); return next(url, context); } });
`;
const { registerHooks } = await import('node:module');

/**
 * Runs `centaur hook <event>` from `dir` as hooks.json does, without blocking this process (a stub tower in it must
 * answer); resolves with its exit, its output and, with `record`, the repository modules it loaded and Node's own.
 */
function hook(dir, home, input, { record = false } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, CENTAUR_HOME: home };
    const args = [path.join(dir, 'bin', 'centaur.js'), 'hook', input.hook_event_name];
    let list = null;
    if (record) {
      const rec = tmpDir('centaur-recorder-');
      fs.writeFileSync(path.join(rec, 'record.mjs'), RECORDER);
      list = path.join(rec, `loaded-${crypto.randomBytes(4).toString('hex')}.txt`);
      env.CENTAUR_TEST_RECORD = list;
      args.unshift('--import', pathToFileURL(path.join(rec, 'record.mjs')).href);
    }
    const p = spawn(process.execPath, args, { env });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (c) => { stdout += c; });
    p.stderr.on('data', (c) => { stderr += c; });
    p.on('close', (status) => {
      const root = pathToFileURL(dir).href;
      const urls = list && fs.existsSync(list) ? fs.readFileSync(list, 'utf8').trim().split('\n') : [];
      resolve({ status, stdout, stderr, loaded: urls.filter((u) => u.startsWith(`${root}/`)).map((u) => u.slice(root.length + 1)), builtins: urls.filter((u) => u.startsWith('node:')) });
    });
    p.stdin.end(JSON.stringify(input));
  });
}
const entries = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').match(/^\d{4}-\d\d-\d\dT[^\n]*/gm) ?? [] : []);
const eventLines = (home) => { try { return fs.readFileSync(path.join(home, 'events', `${SID}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };

/** A stub tower: a server that answers every request with {} at once, recorded in `home` with a fresh heartbeat. */
async function stubTower(t, home) {
  const asked = [];
  const srv = http.createServer((req, res) => { asked.push(`${req.method} ${req.url}`); req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); }); });
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  t.after(() => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }));
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'tower.json'), JSON.stringify({ pid: process.pid, port: srv.address().port, heartbeatAt: Date.now() }));
  return asked;
}

test('with no tower a gated call records its line and reads no rule: a gate module that does not load is never noticed', async () => {
  const dir = brokenCopy('src/core/gate.js');
  const home = tmpDir('centaur-home-');
  const r = await hook(dir, home, PUSH);
  assert.deepEqual([r.status, r.stdout], [0, ''], r.stderr);
  assert.deepEqual(eventLines(home).map((e) => e.event), ['PreToolUse']);
  assert.equal(fs.existsSync(path.join(home, 'hook-errors.log')), false, 'nothing failed: with no tower the gate is not asked');
});

test('with a tower, a gate module that does not load asks in the terminal — never a silent pass — and leaves one line in hook-errors.log', async (t) => {
  const dir = brokenCopy('src/core/gate.js');
  const home = tmpDir('centaur-home-');
  await stubTower(t, home);
  const r = await hook(dir, home, PUSH);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /the gate failed while checking this call/);
  const logged = entries(path.join(home, 'hook-errors.log'));
  assert.equal(logged.length, 1, logged.join('\n'));
  assert.match(logged[0], / PreToolUse /);
  assert.match(logged[0], /gate\.js/);
  // Without its rules the gate cannot say that no rule matches a call either: every call it sees asks, as with a policy it
  // cannot read and built-in rules that cannot say (the 'unreadable' verdict).
  const ls = await hook(dir, home, { ...PUSH, tool_use_id: 't2', tool_input: { command: 'ls' } });
  assert.equal(ls.status, 0, ls.stderr);
  assert.equal(JSON.parse(ls.stdout).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(entries(path.join(home, 'hook-errors.log')).length, 2, 'each failed load is logged');
});

test('as a process with no tower: a gated call, a prompt and a turn\'s end load no rule table, shell parser, answer card, release guard or wake words', { skip: typeof registerHooks !== 'function' && 'this Node.js has no module.registerHooks' }, async () => {
  const home = tmpDir('centaur-home-');
  const ONLY_WITH_A_TOWER = ['src/core/gate.js', 'src/core/shell.js', 'src/core/answer.js', 'src/core/release.js', 'src/core/wake.js', 'src/core/normalize.js', 'src/core/northstar.js', 'src/store/unanswered.js'];
  for (const input of [PUSH, { session_id: SID, hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { session_id: SID, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done?' }]) {
    const r = await hook(ROOT, home, input, { record: true });
    assert.deepEqual([r.status, r.stdout], [0, ''], `${input.hook_event_name}: ${r.stderr}`);
    assert.ok(r.loaded.includes('src/hooks/hook.js'), `the recorder saw the hook run: ${r.loaded}`);
    for (const rel of ONLY_WITH_A_TOWER) assert.ok(!r.loaded.includes(rel), `${input.hook_event_name}: ${rel} was loaded`);
  }
});

test('as a process: node:http, which a request to the tower needs, is loaded once a tower is known to run and not before', { skip: typeof registerHooks !== 'function' && 'this Node.js has no module.registerHooks' }, async (t) => {
  const alone = tmpDir('centaur-home-');
  const watched = tmpDir('centaur-home-');
  await stubTower(t, watched);
  for (const input of [PUSH, { session_id: SID, hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { session_id: SID, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done?' }]) {
    const none = await hook(ROOT, alone, input, { record: true });
    assert.ok(none.builtins.includes('node:net'), `the recorder saw Node's own modules: ${none.builtins}`);
    assert.ok(!none.builtins.includes('node:http'), `${input.hook_event_name}: node:http was loaded with no tower`);
    const asked = await hook(ROOT, watched, input, { record: true });
    assert.ok(asked.builtins.includes('node:http'), `${input.hook_event_name}: ${asked.builtins}`);
  }
});
