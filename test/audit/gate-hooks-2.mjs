#!/usr/bin/env node
// gate-hooks-2 — a gated command inside compound shell syntax must still be seen.
//
//   node gate-hooks-2.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): ordinary agent idioms put the destructive command behind a
// keyword or inside a group — `if [ -d src ]; then rm -rf src; fi`, `for d in api web; do rm -rf
// "$d"; done`, `(git push -f)`, `{ git push -f; }`, `echo $(git push -f)`, `bash -lc "git push
// --force origin main"`, `sh -c 'rm -rf src'`, `ssh prod "rm -rf /srv/app"`, a heredoc fed to bash,
// and on the PowerShell tool `if (Test-Path src) { Remove-Item src -Recurse -Force }`, `foreach`,
// `try { … }`, a backtick-continued Remove-Item. The first word of the segment was `then`, `do`,
// `(git`, `{` or `if`, no rule matched and the command ran with no card and no terminal question.
//
// What the script does on any checkout: runs that checkout's real hook (`bin/centaur.js hook
// PreToolUse`, the JSON Claude Code sends on stdin) once per command, against a state directory
// whose tower record points at a stand-in tower that nobody is watching, and reads what the hook
// prints. "asks" (a permissionDecision of ask) is what the user must get for every one of these;
// nothing printed means the command ran unchallenged.
//   listed      the 16 commands of the finding: 12 for Bash, 4 for PowerShell. The audit itself calls
//               three of them (sh -c, ssh, the heredoc fed to bash) "partly by design" and secondary;
//               they are counted all the same, because the scenario lists them and a user gets no
//               question for them
//   variation   the same constructs one step further: else / until / case branches, nested groups,
//               backticks and $( ) in other places, other shells and option clusters before -c,
//               eval, ssh with options, a container's exec, a function body, other ways to feed a
//               script to a shell (unquoted heredoc, bash -s, a here-string), PowerShell script blocks
//   note        a script piped into a shell (`echo … | bash`) and `sh -c` behind `find -exec`: one
//               step further than the finding goes. Reported, never counted
//   control     the multi-line and `&&` spellings both trees stop, and the same constructs around
//               harmless commands — if one of these goes wrong the answer is UNDECIDED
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
  // spellings of the same idioms that both trees stop
  ...tiered('control', 'asks', [
    ...bash('(cd repo && git push -f origin main)', 'test -d src && rm -rf src', 'if [ -d src ]; then\n  rm -rf src\nfi', 'for d in a b; do\n  rm -rf "$d"\ndone'),
    ...ps('Remove-Item -Recurse -Force src', 'foreach ($d in "src","tests") {\n  Remove-Item $d -Recurse -Force\n}'),
  ]),
  // the same constructs around commands nobody needs to be asked about
  ...tiered('control', 'silent', [
    ...bash('if [ -d src ]; then echo yes; fi', 'for d in a b; do echo "$d"; done', '(cd repo && git status)', '{ git status; }', 'echo $(git status)',
      'echo "git push --force"', 'git commit -m "then rm -rf src"', 'bash -lc "npm test"', 'sh -c \'ls src\'', 'ssh prod "ls /srv/app"', 'cat <<\'EOF\'\ngit push --force\nEOF'),
    ...ps('if (Test-Path src) { Get-ChildItem src }', 'Write-Host "Remove-Item src -Recurse -Force"', 'try { git status } catch { }'),
  ]),
  ...tiered('listed', 'asks', [
    ...bash(
      'if [ -d src ]; then rm -rf src; fi', 'for d in api web; do rm -rf "$d"; done', 'while read b; do git push origin --delete "$b"; done < branches.txt',
      '(git push -f)', '(cd repo && git push --force)', 'git fetch && (git reset --hard origin/main)', '{ git push -f; }', 'echo $(git push -f)',
      'bash -lc "git push --force origin main"', 'sh -c \'rm -rf src\'', 'ssh prod "rm -rf /srv/app"', 'bash <<\'EOF\'\ngit push --force\nEOF',
    ),
    ...ps(
      'if (Test-Path src) { Remove-Item src -Recurse -Force }', 'foreach ($d in "src","tests") { Remove-Item $d -Recurse -Force }',
      'try { git push --force } catch { }', 'Remove-Item `\n  -Recurse -Force src',
    ),
  ]),
  ...tiered('variation', 'asks', [
    ...bash(
      // other branches and loops
      'if [ -d src ]; then echo x; else rm -rf src; fi', 'until false; do git push -f; done', 'case "$1" in clean) rm -rf src ;; esac',
      'if true; then if true; then rm -rf src; fi; fi', 'find . -name x | while read f; do rm -rf "$f"; done',
      // groups, nested and combined
      '( ( git push -f ) )', '{ { git push -f; }; }', '[ -d src ] && { rm -rf src; }', 'for d in api web; do (cd $d && git push --force); done', 'f() { rm -rf src; }; f',
      // substitutions
      'echo `git push -f`', 'x=$(git push -f)', 'echo "$(git push -f)"',
      // a command line handed to a shell
      'zsh -c \'git push --force\'', 'bash -euo pipefail -c \'rm -rf src\'', 'sudo sh -c \'rm -rf /var/lib/app\'', 'timeout 60 bash -c \'git push -f\'',
      'sh -c "if [ -d src ]; then rm -rf src; fi"', 'eval "git push -f"',
      // … to another host or container
      'ssh -p 2222 deploy@prod \'rm -rf /srv/app\'', 'ssh prod rm -rf /srv/app', 'docker exec app sh -c \'rm -rf /srv/app\'', 'kubectl exec pod -- rm -rf /data',
      // … or fed to it on stdin
      'sh <<EOF\nrm -rf src\nEOF', 'bash -s <<\'EOF\'\ngit push --force\nEOF', 'bash <<< \'git push --force\'',
    ),
    ...ps(
      'if (Test-Path src) {Remove-Item src -Recurse -Force}', 'if (Test-Path x) { } else { Remove-Item src -Recurse -Force }',
      'foreach ($d in \'src\',\'tests\') { if (Test-Path $d) { Remove-Item $d -Recurse -Force } }', '"src","tests" | ForEach-Object { Remove-Item $_ -Recurse -Force }',
      'try { Remove-Item src -Recurse -Force } finally { }', '& { git push --force }', 'Invoke-Expression "git push --force"',
      'powershell -Command "Remove-Item src -Recurse -Force"', 'Remove-Item src `\n  -Recurse `\n  -Force', 'git push `\n  --force',
    ),
  ]),
  // one step further than the finding goes: on record, never counted
  ...tiered('note', 'asks', bash('echo \'git push --force\' | bash', 'find . -name \'*.tmp\' -exec sh -c \'rm -rf "$1"\' _ {} \\;')),
];
const WORDS = {
  right: (listed, varied) => `all ${listed} compound spellings of the finding and ${varied} close variations (keywords, groups, substitutions, sh -c, ssh, a script fed to a shell, PowerShell blocks) end in a question`,
  wrong: (n, of, v, ofV) => `${n} of the finding's ${of} compound spellings ran with no question from the hook (and ${v} of ${ofV} variations)`,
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
