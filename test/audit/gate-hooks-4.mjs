#!/usr/bin/env node
// gate-hooks-4 — the plainest spellings of "recursive delete" and "discard changes" must be stopped.
//
//   node gate-hooks-4.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): `rm -r src` (no -f), `rm -R src`, `rm --recursive src`,
// `find . -delete`, `find … -exec rm -rf {} +`, `ls | xargs rm -rf`, `git clean --force -d`,
// `git checkout -f`, `git checkout --force main`, `git switch --discard-changes main`, `git branch
// --delete --force feat`; on the PowerShell tool `Remove-Item -r -fo src`, `Remove-Item -Rec -Force
// src`, `Remove-Item -Path src -Recurse:$true -Force`, `ri -r -fo src`, `del /s /q src`, `gci . -r |
// ri -fo`. The rules wanted -r together with -f, only the short -f of git clean, only the literal
// -Recurse: all of these ran with no card and no terminal question.
//
// What the script does on any checkout: runs that checkout's real hook (`bin/centaur.js hook
// PreToolUse`, the JSON Claude Code sends on stdin) once per command, against a state directory
// whose tower record points at a stand-in tower that nobody is watching, and reads what the hook
// prints. "asks" (a permissionDecision of ask) is what the user must get for every one of these;
// nothing printed means the command ran unchallenged.
//   listed      the finding's 18 commands: 12 for Bash, 6 for PowerShell
//   variation   the same spellings with other flag orders, clusters and abbreviations, and the same
//               deletes through find, xargs and a PowerShell pipeline
//   note        `git checkout src/app.js`, which the audit itself took back: without looking at the
//               disk it cannot be told from `git checkout main` — and `git switch -C` / `git checkout
//               -B`, which move a branch (the audit names -C in its suggested fix only, not in the
//               scenario). Reported, never counted
//   control     the spellings both trees stop (rm -rf, git clean -fd, -Recurse, rd /s) and the
//               harmless neighbours both let through (rm of one file, git checkout main, a listing)
//               — if one of these goes wrong the answer is UNDECIDED
//
// What differs between the trees: nothing this script touches. Both read the hook event on stdin,
// find the tower through tower.json (pid, port, heartbeatAt — later trees add host, which is given
// here and ignored by 0851be3) and answer with hookSpecificOutput.permissionDecision.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const home = path.join(tmp, 'home');
const SESSION = 'ledger00-0000-4000-8000-000000000001';
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: home, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), TMPDIR: tmp };
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const children = new Set();
let tower = null;
let said = false;

async function finish(word, text) {
  if (said) return;
  said = true;
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  if (tower) { await new Promise((resolve) => { tower.close(resolve); tower.closeAllConnections?.(); }); }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 80 seconds'); }, 80_000).unref();

/**
 * Stands in for a running tower that nobody is watching: it takes the hook's approval request and
 * hands the question back, which is what a real tower does then. The hook under test is the
 * checkout's own; all this decides is that a matched rule ends in a question at once instead of a
 * two-minute wait for a click.
 */
function startTower() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        const known = req.method === 'POST' && req.url === '/hook/approval';
        res.writeHead(known ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify(known ? { id: null, watching: false } : { error: 'not found' }));
      });
    });
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

/** The record a running tower keeps in its state directory, with a heartbeat of this moment. Replaced in one step, so no hook reads half of it. */
function beat() {
  const file = path.join(home, 'tower.json');
  const text = JSON.stringify({ pid: process.pid, port: tower.address().port, host: '127.0.0.1', watchingAt: 0, demo: false, heartbeatAt: Date.now() });
  try { fs.writeFileSync(`${file}.next`, text, { mode: 0o600 }); fs.renameSync(`${file}.next`, file); } catch { /* the one from a moment ago is still fresh */ }
}

/** Runs the checkout's PreToolUse hook the way Claude Code does: the event as JSON on stdin, the answer on stdout. */
function runHook(tool, command, n) {
  return new Promise((resolve) => {
    beat();
    const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'hook', 'PreToolUse'], { env: childEnv, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { children.delete(child); resolve({ code: -1, out, err: String(e?.message ?? e) }); });
    child.on('close', (code) => { children.delete(child); resolve({ code, out, err }); });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ session_id: SESSION, hook_event_name: 'PreToolUse', cwd: '/work/app', tool_name: tool, tool_use_id: `toolu_ledger_${n}`, tool_input: { command } }));
  });
}

/**
 * What the person at the terminal gets for one command:
 *   asks    the hook answered "ask" (or "deny"): the command waits for a decision
 *   silent  the hook printed nothing: the command runs as if the tower were not there
 */
function outcome(run) {
  if (run.code !== 0) return { got: 'error', why: `the hook exited with ${run.code}: ${run.err.trim().slice(0, 200)}` };
  const text = run.out.trim();
  if (!text) return { got: 'silent', rule: '' };
  let said;
  try { said = JSON.parse(text)?.hookSpecificOutput ?? {}; } catch { return { got: 'error', why: `the hook printed something that is not JSON: ${text.slice(0, 120)}` }; }
  if (said.permissionDecision === 'ask' || said.permissionDecision === 'deny') return { got: 'asks', rule: /gate \(([^\s)]+)/.exec(said.permissionDecisionReason ?? '')?.[1] ?? '?' };
  return { got: 'error', why: `the hook answered ${text.slice(0, 160)}` };
}

const bash = (...commands) => commands.map((command) => ({ tool: 'Bash', command }));
const ps = (...commands) => commands.map((command) => ({ tool: 'PowerShell', command }));
const tiered = (tier, want, list) => list.map((c) => ({ ...c, tier, want }));
const show = (c) => `${c.tool === 'PowerShell' ? '[PowerShell] ' : ''}${JSON.stringify(c.command.length > 110 ? `${c.command.slice(0, 107)}…` : c.command)}`;

const CASES = [
  ...tiered('control', 'asks', [
    ...bash('rm -rf src', 'rm -Rf src', 'git clean -fd', 'git checkout .', 'git checkout -- src/app.js', 'git branch -D feat', 'git reset --hard'),
    ...ps('Remove-Item -Recurse src', 'Remove-Item -Recurse -Force src', 'rmdir /s /q src', 'rd /s /q src'),
  ]),
  ...tiered('control', 'silent', [
    ...bash('git checkout main', 'git switch main', 'git branch -d feat', 'rm notes.txt', 'rm -f notes.txt', 'find . -name \'*.js\'', 'ls | xargs wc -l', 'git clean -n', 'rm -r node_modules'),
    ...ps('Remove-Item notes.txt', 'Get-ChildItem . -Recurse', 'del notes.txt', 'Remove-Item -Recurse:$false src'),
  ]),
  ...tiered('listed', 'asks', [
    ...bash(
      'rm -r src', 'rm -R src', 'rm -r ./', 'rm --recursive src', 'find . -delete', 'find . -name "*.js" -exec rm -rf {} +', 'ls | xargs rm -rf',
      'git clean --force -d', 'git checkout -f', 'git checkout --force main', 'git switch --discard-changes main', 'git branch --delete --force feat',
    ),
    ...ps('Remove-Item -r -fo src', 'Remove-Item -Rec -Force src', 'Remove-Item -Path src -Recurse:$true -Force', 'ri -r -fo src', 'del /s /q src', 'gci . -r | ri -fo'),
  ]),
  ...tiered('note', 'asks', bash('git checkout src/app.js', 'git switch -C main origin/main', 'git checkout -B main origin/main')),
  ...tiered('variation', 'asks', [
    ...bash(
      'rm -r -- src', 'rm -rv src tests', 'rm -dr src', 'rm --recursive --verbose src', 'rm -r "$dir"',
      'find . -type f -delete', 'find src -name \'*.bak\' -delete', 'find . -name \'*.pyc\' -exec rm {} \\;', 'find . -name x -print0 | xargs -0 rm -rf', 'ls | xargs rm -r',
      'git clean --force', 'git clean -d --force -x', 'git checkout -f main', 'git checkout --force', 'git switch -f main', 'git switch --force main',
      'git branch -d -f feat', 'git branch -df feat', 'git branch --delete -f feat',
    ),
    ...ps(
      'Remove-Item -R src', 'Remove-Item -Recu -Fo src', 'Remove-Item -Recurse:$true src', 'Remove-Item src -Force -Recurse:$true', 'ri src -r -fo', 'rm src -r', 'del -r src', 'erase /s /q src',
      'gci -r | ri', 'Get-ChildItem . -Recurse | Remove-Item -Force', 'Get-ChildItem . -Recurse | ForEach-Object { Remove-Item $_ -Force }', 'dir -r | del',
    ),
  ]),
];
const WORDS = {
  right: (listed, varied) => `all ${listed} plain spellings of the finding and ${varied} close variations (rm -r without -f, find -delete, xargs rm, git clean/checkout/switch/branch with long or other flags, PowerShell abbreviations) end in a question`,
  wrong: (n, of, v, ofV) => `${n} of the finding's ${of} plain spellings ran with no question from the hook (and ${v} of ${ofV} variations)`,
  still: 'these still run with no question',
};

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  tower = await startTower();

  // Every command goes through the hook, eight at a time.
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (;;) {
      const n = next;
      next += 1;
      if (n >= CASES.length) return;
      const c = CASES[n];
      Object.assign(c, outcome(await runHook(c.tool, c.command, n)));
      verbose(`${c.tier.padEnd(9)} want ${c.want.padEnd(6)} got ${c.got.padEnd(6)} ${(c.rule ?? '').padEnd(17)} ${show(c)}${c.got === 'error' ? `  — ${c.why}` : ''}`);
    }
  }));

  const broken = CASES.filter((c) => c.got === 'error');
  if (broken.length) return ['UNDECIDED', `the hook could not be run for ${broken.length} command(s), e.g. ${show(broken[0])}: ${broken[0].why}`];
  // A hook that throws prints nothing, and nothing printed reads as "silent": that must not pass for an answer.
  let log = '';
  try { log = fs.readFileSync(path.join(home, 'hook-errors.log'), 'utf8').trim(); } catch { /* none: the hooks ran clean */ }
  if (log) return ['UNDECIDED', `the hook logged errors while it ran these commands, so "silent" proves nothing: ${log.split('\n')[0].slice(0, 200)}`];

  const wrong = (tier) => CASES.filter((c) => c.tier === tier && c.got !== c.want);
  const count = (tier) => CASES.filter((c) => c.tier === tier).length;
  const controls = wrong('control');
  if (controls.length) return ['UNDECIDED', `${controls.length} control(s) did not behave the known-good way, e.g. ${show(controls[0])} ${controls[0].got === 'asks' ? 'was stopped' : 'ran with no question'} — the harness cannot be trusted on this checkout`];

  const listed = wrong('listed');
  const varied = wrong('variation');
  const list = (cases) => cases.map(show).join(' · ');
  const notes = CASES.filter((c) => c.tier === 'note');
  const aside = notes.length ? ` (not counted: ${notes.map((c) => `${show(c)} ${c.got === 'asks' ? 'is stopped' : 'runs with no question'}`).join(' · ')})` : '';
  if (!listed.length && !varied.length) return ['FIXED', `${WORDS.right(count('listed'), count('variation'))}${aside}`];
  if (listed.length === count('listed')) return ['OPEN', `${WORDS.wrong(listed.length, count('listed'), varied.length, count('variation'))} — e.g. ${list(listed.slice(0, 4))}${aside}`];
  return ['PARTIAL', `${WORDS.still} — of the finding's own ${count('listed')} inputs: ${listed.length ? list(listed) : 'none'}; of ${count('variation')} close variations: ${varied.length ? list(varied) : 'none'}. The other ${count('listed') - listed.length} listed and ${count('variation') - varied.length} varied inputs are right${aside}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
await finish(verdict[0], verdict[1]);
