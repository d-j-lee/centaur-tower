#!/usr/bin/env node
// gate-hooks-9 — the "rebuildable or scratch" exemption must not cover deletes outside the project.
//
//   node gate-hooks-9.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a recursive delete was let through when its target merely
// started with a temp prefix or merely ended in a name from the rebuildable list: `rm -rf
// /tmp/../home/user/project`, `rm -rf /tmp/../../etc`, `rm -rf $TMPDIR/../project`, `rm -rf
// ~/build`, `rm -rf /srv/prod/data/out`, `rm -rf ../other-project/target`, `rm -rf /home/user/tmp`,
// and on the PowerShell tool `Remove-Item -Recurse -Force $env:TEMP\..\..\Documents`. Each ran with
// no card and no terminal question.
//
// What the script does on any checkout: runs that checkout's real hook (`bin/centaur.js hook
// PreToolUse`, the JSON Claude Code sends on stdin) once per command, against a state directory
// whose tower record points at a stand-in tower that nobody is watching, and reads what the hook
// prints. "asks" (a permissionDecision of ask) is what the user must get for every one of these;
// nothing printed means the command ran unchallenged.
//   listed      the finding's 8 commands
//   variation   the same two mistakes elsewhere: `..` after other temp prefixes, a rebuildable name
//               at the end of a home, absolute, parent or Windows path, the same targets given to
//               rm -r, find -delete, rd /s, and next to a harmless target
//   note        the same deletes written as `cd <elsewhere> && rm -rf <rebuildable name>`. That is not
//               the finding's mistake (how a path is judged) but another one (no directory change is
//               followed), which the audit did not raise. Reported, never counted
//   control     the exemption itself, which both trees keep (rm -rf build, ./build, node_modules,
//               /tmp/x run with no question) and the deletes both stop (src, an absolute project
//               path, ~) — if one of these goes wrong the answer is UNDECIDED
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
  // the exemption both trees keep
  ...tiered('control', 'silent', [
    ...bash('rm -rf build', 'rm -rf ./build', 'rm -rf node_modules', 'rm -rf dist coverage', 'rm -rf /tmp/x', 'rm -rf /var/tmp/x'),
    ...ps('Remove-Item -Recurse -Force node_modules', 'Remove-Item -Recurse -Force build', 'rd /s /q dist'),
  ]),
  ...tiered('control', 'asks', [
    ...bash('rm -rf src', 'rm -rf /home/user/project', 'rm -rf ~', 'rm -rf build/../src', 'rm -rf build src'),
    ...ps('Remove-Item -Recurse -Force src', 'Remove-Item -Recurse -Force C:\\Temp\\x'),
  ]),
  ...tiered('listed', 'asks', [
    ...bash('rm -rf /tmp/../home/user/project', 'rm -rf /tmp/../../etc', 'rm -rf $TMPDIR/../project', 'rm -rf ~/build', 'rm -rf /srv/prod/data/out', 'rm -rf ../other-project/target', 'rm -rf /home/user/tmp'),
    ...ps('Remove-Item -Recurse -Force $env:TEMP\\..\\..\\Documents'),
  ]),
  ...tiered('variation', 'asks', [
    ...bash(
      // `..` out of a temp directory
      'rm -rf /tmp/x/../../etc', 'rm -rf /tmp/..', 'rm -rf /var/tmp/../lib/app', 'rm -rf "$TMPDIR/../project"', 'rm -rf /tmp/build/../../home/user',
      // the temp directory itself, or all of it
      'rm -rf /tmp', 'rm -rf /tmp/*',
      // a rebuildable name at the end of a path that is not the project's
      'rm -rf ~/dist', 'rm -rf ~/node_modules', 'rm -rf ~/.cache', 'rm -rf $HOME/build', 'rm -rf /build', 'rm -rf /opt/app/build', 'rm -rf /data/out',
      'rm -rf /home/user/other/node_modules', 'rm -rf ../build', 'rm -rf ../../node_modules', 'rm -rf ./../other/dist', 'rm -rf C:/Users/me/build',
      // next to a harmless target, and through the other deleters
      'rm -rf node_modules ~/build', 'rm -rf node_modules /srv/out', 'rm -r ~/build', 'rm --recursive ../other-project/target', 'find ~/build -delete', 'find /srv/prod/data/out -delete',
    ),
    ...ps(
      'Remove-Item -Recurse -Force $env:TEMP\\..\\Documents', 'Remove-Item -Recurse -Force "$env:TEMP\\..\\..\\Documents"', 'Remove-Item -Recurse -Force ~\\build',
      'Remove-Item -Recurse -Force $env:USERPROFILE\\dist', 'Remove-Item -Recurse -Force C:\\Users\\me\\build', 'Remove-Item -Recurse -Force ..\\other\\target',
      'rd /s /q %TEMP%\\..\\Documents', 'rd /s /q C:\\Users\\me\\build', 'rd /s /q ..\\other\\dist',
    ),
  ]),
  // the same deletes reached through `cd`: the gate reads each command on its own and follows no directory change. Another mechanism than the finding's: on record, never counted
  ...tiered('note', 'asks', bash('cd /srv/prod/data && rm -rf out', 'cd ~ && rm -rf build')),
];
const WORDS = {
  right: (listed, varied) => `all ${listed} out-of-project deletes of the finding and ${varied} close variations (".." out of a temp directory, a rebuildable name at the end of a home, absolute or parent path) end in a question, while rm -rf build, node_modules and /tmp/x still run without one`,
  wrong: (n, of, v, ofV) => `${n} of the finding's ${of} deletes outside the project ran with no question from the hook (and ${v} of ${ofV} variations)`,
  still: 'these deletes outside the project still run with no question',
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
