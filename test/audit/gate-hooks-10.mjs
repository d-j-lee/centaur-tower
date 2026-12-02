#!/usr/bin/env node
// gate-hooks-10 — harmless everyday commands must not be stopped.
//
//   node gate-hooks-10.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): the gate stopped commands that delete nothing worth asking
// about or that change nothing at all — `rm -rf node_modules 2>/dev/null` (the redirect was counted
// as a delete target), `rm -rf dist/*`, `rm -rf node_modules/.vite`, `rm -rf "/tmp/my test dir"`
// (the quoted path split on its space), `rm -rf /private/tmp/x`, PowerShell's `Remove-Item -Recurse
// -Force node_modules -ErrorAction SilentlyContinue`, `npm publish --dry-run`, `gh pr merge --help`,
// `helm delete --help`, `terraform plan -destroy`, `kubectl delete pod x --dry-run=client`, `git
// clean -nfd`, `redis-cli get flushall`, and text inside `cat <<'END-NOTES' …` or a CRLF heredoc.
// Each costs a card or a terminal prompt, and in a headless run with the tower up an "ask" is a
// denial: a cleanup step simply fails.
//
// What the script does on any checkout: runs that checkout's real hook (`bin/centaur.js hook
// PreToolUse`, the JSON Claude Code sends on stdin) once per command, against a state directory
// whose tower record points at a stand-in tower that nobody is watching, and reads what the hook
// prints. Here the right answer is silence: the hook prints nothing and the command runs. "asks"
// (a permissionDecision of ask) is the defect.
//   listed      the finding's 20 commands
//   variation   the same harmless shapes written otherwise: other redirections, other paths under a
//               rebuildable or temp directory, other parameters with a value, --dry-run and --help on
//               the other tools of the same rules, heredocs with other delimiters
//   note        `rm -rf "$(mktemp -d)"`, which the audit itself took back (what it expands to cannot
//               be known, asking is right), and two that 0851be3 let through and later trees may stop:
//               `rm -rf "$TMPDIR/x"` (a variable, for the same reason) and `rm -rf
//               /work/app/node_modules` (the session's own directory — the hook event says cwd is
//               /work/app — written as an absolute path). Reported, never counted
//   control     the same shapes around targets that do deserve a question (rm -rf src 2>/dev/null,
//               npm publish, kubectl delete pod x, git clean -fd …), which both trees stop — so that
//               a gate that stops nothing cannot pass — and plain `rm -rf node_modules`, which both
//               let through — if one of these goes wrong the answer is UNDECIDED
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
  ...tiered('control', 'silent', [
    ...bash('rm -rf node_modules', 'rm -rf ./node_modules', 'rm -rf node_modules && npm ci', 'git clean -n', 'ls -la', 'npm run build', 'kubectl get pods', 'cat <<\'EOF\'\nrm -rf src\nEOF'),
    ...ps('Remove-Item -Recurse -Force node_modules', 'rd /s /q node_modules'),
  ]),
  // the same shapes around something that does deserve a question
  ...tiered('control', 'asks', [
    ...bash('rm -rf src', 'rm -rf src 2>/dev/null', 'rm -rf dist/../src', 'rm -rf "/home/my test dir"', 'npm publish', 'cargo publish', 'gh pr merge 5', 'helm delete api',
      'terraform destroy', 'kubectl delete pod x', 'git clean -fd', 'redis-cli flushall'),
    ...ps('Remove-Item -Recurse -Force src -ErrorAction SilentlyContinue'),
  ]),
  ...tiered('listed', 'silent', [
    ...bash(
      'rm -rf node_modules 2>/dev/null', 'rm -rf dist 2>/dev/null || true', 'rm -rf node_modules > /dev/null 2>&1', 'rm -rf node_modules 2>&1',
      'rm -rf dist/*', 'rm -rf node_modules/.vite', 'rm -rf .next/cache', 'rm -rf "/tmp/my test dir"', 'rm -rf /private/tmp/x',
      'npm publish --dry-run', 'cargo publish --dry-run', 'gh pr merge --help', 'helm delete --help', 'terraform plan -destroy',
      'kubectl delete pod x --dry-run=client', 'git clean -nfd', 'redis-cli get flushall',
      'cat <<\'END-NOTES\'\nrm -rf src\nEND-NOTES', 'cat <<\'EOF\'\r\ngit push --force\r\nEOF\r\n',
    ),
    ...ps('Remove-Item -Recurse -Force node_modules -ErrorAction SilentlyContinue'),
  ]),
  ...tiered('note', 'silent', bash('rm -rf "$(mktemp -d)"', 'rm -rf "$TMPDIR/x"', 'rm -rf /work/app/node_modules')),
  ...tiered('variation', 'silent', [
    ...bash(
      // redirections
      'rm -rf node_modules &>/dev/null', 'rm -rf node_modules >/dev/null 2>&1 || true', 'rm -rf dist build 2>/dev/null; npm run build', 'rm -rf node_modules >> clean.log 2>&1',
      // under a rebuildable or a temp directory
      'rm -rf dist/assets', 'rm -rf coverage/lcov-report', 'rm -rf target/debug', 'rm -rf dist/*.js', 'rm -rf "dist/my folder"', 'rm -rf "/tmp/my test dir" \'/tmp/other dir\'',
      'rm -rf /tmp/my\\ test\\ dir', 'rm -rf /private/var/tmp/x',
      // dry runs
      'pnpm publish --dry-run', 'npm publish --tag beta --dry-run', 'helm uninstall api --dry-run', 'kubectl delete pod x --dry-run=server', 'terraform -chdir=infra plan -destroy',
      'git clean --dry-run -fd', 'git clean -fdn', 'git push --force --dry-run',
      // asking for help
      'npm publish --help', 'cargo publish --help', 'gh release create --help', 'kubectl delete --help', 'helm uninstall --help', 'terraform destroy -help',
      // a word that is an argument, not the command
      'redis-cli set flushall 1',
      // heredoc bodies
      'cat <<END-NOTES\nrm -rf src\nEND-NOTES', 'cat > a.txt <<EOF\r\nrm -rf src\r\nEOF\r\n',
    ),
    ...ps(
      'Remove-Item -Recurse -Force node_modules -ea 0', 'Remove-Item node_modules -Recurse -Force -ErrorAction SilentlyContinue', 'Remove-Item -Recurse -Force node_modules,dist -ErrorAction SilentlyContinue',
      'Remove-Item -Recurse -Force dist -WarningAction SilentlyContinue', 'Remove-Item -Recurse -Force node_modules\\.vite', 'Remove-Item -Recurse -Force node_modules 2>$null', 'rd /s /q node_modules 2>nul',
    ),
  ]),
];
const WORDS = {
  right: (listed, varied) => `none of the finding's ${listed} harmless commands and none of ${varied} close variations (redirections, paths under a rebuildable or temp directory, parameters with a value, --dry-run, --help, heredoc text) is stopped, while the same shapes around src, publish and delete still are`,
  wrong: (n, of, v, ofV) => `${n} of the finding's ${of} harmless commands were stopped by the hook (and ${v} of ${ofV} variations)`,
  still: 'these harmless commands are still stopped',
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
