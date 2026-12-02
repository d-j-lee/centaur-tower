#!/usr/bin/env node
// gate-hooks-5 — an apostrophe in a comment, an escaped quote or an unrecognised heredoc must not
// swallow the commands that follow it.
//
//   node gate-hooks-5.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a multi-line command such as
//     # Let's clean up
//     rm -rf src
//     echo 'done'
// The apostrophe in the comment opened a "quote" that closed at the next apostrophe two lines down,
// the whole script became one quoted string and `rm -rf src` was never looked at. The same happened
// after `git commit -m 'wip' # it's temporary`, after `echo it\'s fine;`, after `echo $'it\'s' ;`,
// after a heredoc whose delimiter is not a bare identifier (<<'END-NOTES', <<'E.O.F') or whose lines
// end in CRLF with an apostrophe in its body, and after `ls # "quoted`. The gated command that
// followed ran with no card and no terminal question.
//
// What the script does on any checkout: runs that checkout's real hook (`bin/centaur.js hook
// PreToolUse`, the JSON Claude Code sends on stdin) once per command, against a state directory
// whose tower record points at a stand-in tower that nobody is watching, and reads what the hook
// prints. "asks" (a permissionDecision of ask) is what the user must get for every one of these;
// nothing printed means the command ran unchallenged.
//   listed      the finding's 9 commands (the eight of the evidence, and the <<'E.O.F' delimiter the
//               scenario names next to <<'END-NOTES', written out the same way)
//   variation   the same three traps in other places: a comment after a command, a shebang script,
//               \" and '\'' outside quotes, other heredoc spellings (unquoted hyphenated delimiter,
//               <<\EOF, CRLF with an unquoted delimiter), PowerShell comments and here-strings
//   control     the quoting both trees read correctly — and, so that "everything asks" cannot pass,
//               commands whose dangerous words really are inside quotes, a comment or a heredoc body
//               and must run with no question — if one of these goes wrong the answer is UNDECIDED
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
    ...bash('echo "it\'s"; git push --force; echo \'ok\'', '# Let\'s clean up\nrm -rf src', '# Let\'s clean up\nrm -rf src\necho done',
      'cat <<\'EOF\' > notes.md\ndon\'t\nEOF\ngit push --force\necho \'x\'', 'git commit -m "it\'s done" # don\'t push yet\ngit push --force'),
    ...ps('Write-Host "it\'s"; git push --force; Write-Host \'ok\''),
  ]),
  // here the dangerous words are text, not commands: nobody is to be asked
  ...tiered('control', 'silent', [
    ...bash('echo \'git push --force\'', 'echo "rm -rf src"', '# git push --force\nls', 'git commit -m \'it is fine; git push --force\'',
      'cat > notes.md <<\'EOF\'\ngit push --force\nEOF\nls', 'echo done # rm -rf src', '# Let\'s look\nls\necho \'done\'', 'git commit -m "$(cat <<\'EOF\'\ngit push --force\nEOF\n)"'),
    ...ps('Write-Host \'git push --force\'', '# git push --force\nGet-ChildItem'),
  ]),
  ...tiered('listed', 'asks', bash(
    '# Let\'s clean up\nrm -rf src\necho \'done\'',
    '# don\'t worry\ngit push --force origin main\necho \'pushed\'',
    'git commit -m \'wip\' # it\'s temporary\ngit push --force\necho \'ok\'',
    'echo it\\\'s fine; git push --force; echo \'ok\'',
    'echo $\'it\\\'s\' ; git push -f; echo \'x\'',
    'cat > notes.md <<\'END-NOTES\'\ndon\'t forget\nEND-NOTES\ngit push --force\necho \'done\'',
    'cat > notes.md <<\'E.O.F\'\ndon\'t forget\nE.O.F\ngit push --force\necho \'done\'',
    'cat > a.txt <<\'EOF\'\r\nit\'s\r\nEOF\r\nrm -rf src\r\necho \'x\'\r\n',
    'ls # "quoted\ngit push --force # "',
  )),
  ...tiered('variation', 'asks', [
    ...bash(
      // comments
      'ls # don\'t\nrm -rf src # isn\'t\n', 'echo hi # "\nrm -rf src\necho "x"', '#!/bin/bash\n# Let\'s go\nset -e\nrm -rf src\necho \'done\'',
      'x=1 # it\'s\ngit push -f\necho \'x\'', 'grep "don\'t" f # isn\'t\nrm -rf src\necho "can\'t"', 'ls &&\n# it\'s\ngit push -f &&\necho \'x\'',
      // escaped quotes
      'echo a\\"b; git push --force; echo "ok"', 'echo \'it\'\\\'\'s\'; git push --force; echo \'ok\'', 'echo \\\'; git push --force; echo \\\'',
      // heredocs
      'cat > a.txt <<EOF\r\nit\'s\r\nEOF\r\ngit push --force\r\necho \'x\'\r\n',
      'cat > notes.md <<END-NOTES\ndon\'t forget\nEND-NOTES\ngit push --force\necho \'done\'',
      'cat <<\\EOF\ndon\'t\nEOF\nrm -rf src\necho \'x\'',
    ),
    ...ps(
      '# Let\'s clean up\nRemove-Item -Recurse -Force src\nWrite-Host \'done\'', '<# Let\'s clean #>\nRemove-Item -Recurse -Force src\nWrite-Host \'done\'',
      'Write-Host it`\'s; git push --force; Write-Host \'ok\'', '@\'\ndon\'t\n\'@ | Out-File n.txt\nRemove-Item -Recurse -Force src\nWrite-Host \'x\'',
    ),
  ]),
];
const WORDS = {
  right: (listed, varied) => `the gated command is seen after all ${listed} quote traps of the finding and after ${varied} close variations (comments with a quote, escaped quotes, $'…', heredocs with other delimiters or CRLF)`,
  wrong: (n, of, v, ofV) => `after ${n} of the finding's ${of} quote traps the gated command ran with no question from the hook (and after ${v} of ${ofV} variations)`,
  still: 'the gated command after these still runs with no question',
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
