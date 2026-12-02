#!/usr/bin/env node
// gate-hooks-6 — a mistake in config.json must not silently switch the gate off or drop the user's
// own rules, and `centaur doctor` must not call such a file fine.
//
//   node gate-hooks-6.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3), one policy file each:
//   A  {"gate":{"disable":true}} or {"disable":{"merge-pr":true}}: building the set of disabled rules
//      threw on every PreToolUse, so ALL built-in rules were off — `git push --force origin main` ran
//      with no question, and every tool call added a stack trace to hook-errors.log.
//   B  the file saved with a UTF-8 byte-order mark or as UTF-16 (what Windows PowerShell 5 and older
//      Notepad write): it did not parse, the defaults were used, the user's own rule for
//      `./deploy.sh prod` never fired.
//   C  "extraRules":[null,{…}]: the null entry threw and the valid rule after it never ran.
//   D  a rule without "tool" can never match — and doctor printed `ok Policy … 1 of your own` for it
//      (and `2 of your own` for the list with the null in it).
//   The audit's fifth item, a rule for `Write|Edit`, it took back itself (the hook is registered for
//   Bash, PowerShell and MCP tools only, as documented): reported here, never counted.
//
// What the script does on any checkout: for each policy file it makes a state directory of its own
// (the file, and the record of a running tower that nobody is watching — a stand-in that hands the
// question back at once), runs that checkout's real hook (`bin/centaur.js hook PreToolUse`) with the
// command the scenario names and reads what it prints, then runs that checkout's `bin/centaur.js
// doctor --json` on the same directory and reads its Policy lines.
//   right:  the hook asks (permissionDecision "ask") — for A through a built-in rule, for B and C
//           through the user's rule; for C and D doctor has a Policy line that is not "ok"
//   wrong:  the hook prints nothing; doctor's Policy lines are all "ok"
// Controls, which must hold on both trees or the answer is UNDECIDED: no policy file → the force
// push asks; the same rule file without a byte-order mark → `./deploy.sh prod` asks through the
// user's rule and `./deploy.sh staging` does not; doctor on that file → Policy all "ok", one rule
// of the user's own.
//
// What differs between the trees: doctor's Policy check is one line on 0851be3 and may be several
// later (what is in effect, then one line per thing that differs from what the file says); the
// script reads all lines named "Policy". The tower record gains "host" later; it is given and
// 0851be3 ignores it.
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
const SESSION = 'ledger00-0000-4000-8000-000000000006';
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

/** Stands in for a running tower that nobody is watching: it hands an approval request back at once, as a real one does then. */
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

function run(args, home, input = '') {
  return new Promise((resolve) => {
    const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: home, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), TMPDIR: tmp };
    const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] });
    children.add(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { children.delete(child); resolve({ code: -1, out, err: String(e?.message ?? e) }); });
    child.on('close', (code) => { children.delete(child); resolve({ code, out, err }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** A state directory with this policy file (bytes; null for none) and the record of a tower that is running now. */
function makeHome(name, config) {
  const home = path.join(tmp, name);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (config !== null) fs.writeFileSync(path.join(home, 'config.json'), config, { mode: 0o600 });
  return home;
}
const beat = (home) => fs.writeFileSync(path.join(home, 'tower.json'), JSON.stringify({ pid: process.pid, port: tower.address().port, host: '127.0.0.1', watchingAt: 0, demo: false, heartbeatAt: Date.now() }), { mode: 0o600 });
const logged = (home) => { try { return fs.readFileSync(path.join(home, 'hook-errors.log'), 'utf8'); } catch { return ''; } };

/** What the hook does with one Bash command in that state directory: {got:'asks'|'silent'|'error', rule, log} — log: what it added to hook-errors.log. */
async function hook(home, command) {
  beat(home);
  const before = logged(home).length;
  const r = await run(['hook', 'PreToolUse'], home, JSON.stringify({ session_id: SESSION, hook_event_name: 'PreToolUse', cwd: '/work/app', tool_name: 'Bash', tool_use_id: 'toolu_ledger_6', tool_input: { command } }));
  const log = logged(home).slice(before).trim();
  if (r.code !== 0) return { got: 'error', why: `the hook exited with ${r.code}: ${r.err.trim().slice(0, 200)}`, log };
  const text = r.out.trim();
  if (!text) return { got: 'silent', rule: '', log };
  let answer;
  try { answer = JSON.parse(text)?.hookSpecificOutput ?? {}; } catch { return { got: 'error', why: `the hook printed something that is not JSON: ${text.slice(0, 120)}`, log }; }
  if (answer.permissionDecision !== 'ask') return { got: 'error', why: `the hook answered ${text.slice(0, 160)}`, log };
  return { got: 'asks', rule: /gate \(([^\s)]+)/.exec(answer.permissionDecisionReason ?? '')?.[1] ?? '?', log };
}

/** Doctor's Policy lines for that state directory: {flagged, text} — flagged: one of them is not "ok". */
async function doctor(home) {
  beat(home);
  const r = await run(['doctor', '--json', '--home', home, '--root', path.join(tmp, 'claude')], home);
  let checks;
  try { checks = JSON.parse(r.out).checks; } catch { throw new Error(`doctor --json printed no JSON (exit ${r.code}): ${(r.err || r.out).trim().slice(0, 200)}`); }
  const policy = checks.filter((c) => c.name === 'Policy');
  if (!policy.length) throw new Error('doctor has no Policy check');
  return { flagged: policy.some((c) => c.level !== 'ok'), text: policy.map((c) => `${c.level}: ${c.detail}`).join(' / ') };
}

const PUSH = 'git push --force origin main';
const DEPLOY = './deploy.sh prod';
const RULE = { id: 'prod-deploy', tool: 'Bash', pattern: 'deploy\\.sh\\s+prod', why: 'prod' };
const json = (value) => Buffer.from(JSON.stringify(value));
const bom8 = (text) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
const utf16be = (text) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
const pretty = JSON.stringify({ gate: { extraRules: [RULE] } }, null, 2).replace(/\n/g, '\r\n') + '\r\n';   // as an editor on Windows saves it

/** kind 'hook': run `command`, it must ask (through `rule` when given) · kind 'doctor': a Policy line must not be "ok". */
const CHECKS = [
  // A — a `disable` that is not a list
  { tier: 'listed', kind: 'hook', name: 'A {"gate":{"disable":true}} → force push', home: 'a1', config: json({ gate: { disable: true } }), command: PUSH, rule: 'force-push' },
  { tier: 'listed', kind: 'hook', name: 'A {"gate":{"disable":{"merge-pr":true}}} → force push', home: 'a2', config: json({ gate: { disable: { 'merge-pr': true } } }), command: PUSH, rule: 'force-push' },
  { tier: 'variation', kind: 'hook', name: 'A {"gate":{"disable":1}} → force push', home: 'a3', config: json({ gate: { disable: 1 } }), command: PUSH, rule: 'force-push' },
  // B — the file is not plain UTF-8
  { tier: 'listed', kind: 'hook', name: 'B UTF-8 with a byte-order mark → ./deploy.sh prod', home: 'b1', config: bom8(JSON.stringify({ gate: { extraRules: [RULE] } })), command: DEPLOY, rule: 'prod-deploy' },
  { tier: 'listed', kind: 'hook', name: 'B UTF-16LE with a byte-order mark → ./deploy.sh prod', home: 'b2', config: utf16(JSON.stringify({ gate: { extraRules: [RULE] } })), command: DEPLOY, rule: 'prod-deploy' },
  { tier: 'variation', kind: 'hook', name: 'B UTF-8 with a byte-order mark, indented, CRLF → ./deploy.sh prod', home: 'b3', config: bom8(pretty), command: DEPLOY, rule: 'prod-deploy' },
  { tier: 'variation', kind: 'hook', name: 'B UTF-16LE with a byte-order mark, indented, CRLF → ./deploy.sh prod', home: 'b4', config: utf16(pretty), command: DEPLOY, rule: 'prod-deploy' },
  // C — a null among the rules
  { tier: 'listed', kind: 'hook', name: 'C "extraRules":[null,{rule}] → ./deploy.sh prod', home: 'c1', config: json({ gate: { extraRules: [null, RULE] } }), command: DEPLOY, rule: 'prod-deploy' },
  { tier: 'listed', kind: 'doctor', name: 'C "extraRules":[null,{rule}] → doctor', home: 'c1' },
  // D — a rule that can never fire
  { tier: 'listed', kind: 'doctor', name: 'D a rule without "tool" → doctor', home: 'd1', config: json({ gate: { extraRules: [{ id: 'prod-deploy', pattern: 'deploy' }] } }) },
  { tier: 'variation', kind: 'doctor', name: 'D a rule whose pattern is no regular expression → doctor', home: 'd2', config: json({ gate: { extraRules: [{ id: 'prod-deploy', tool: 'Bash', pattern: '(' }] } }) },
  { tier: 'variation', kind: 'doctor', name: 'D "extraRules" is one object instead of a list → doctor', home: 'd3', config: json({ gate: { extraRules: RULE } }) },
  // taken back by the audit: documented scope, at most a missing hint
  { tier: 'note', kind: 'doctor', name: 'a rule for "Write|Edit", tools the hook is not registered for → doctor', home: 'e1', config: json({ gate: { extraRules: [{ id: 'no-writes', tool: 'Write|Edit', pattern: 'secret' }] } }) },
  // not part of the finding: an encoding no default tool writes. Shown so that the reach of the byte-order-mark handling is on record.
  { tier: 'note', kind: 'hook', name: 'UTF-16 big-endian with a byte-order mark → ./deploy.sh prod', home: 'e2', config: utf16be(JSON.stringify({ gate: { extraRules: [RULE] } })), command: DEPLOY, rule: 'prod-deploy' },
  { tier: 'note', kind: 'doctor', name: 'UTF-16 big-endian → doctor', home: 'e2' },
];

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  tower = await startTower();

  // Controls: the good paths on any tree.
  const bare = makeHome('control-none', null);
  const plain = makeHome('control-plain', json({ gate: { extraRules: [RULE] } }));
  const c1 = await hook(bare, PUSH);
  const c2 = await hook(plain, DEPLOY);
  const c3 = await hook(plain, './deploy.sh staging');
  const c4 = await hook(plain, PUSH);
  const c5 = await doctor(plain);
  const c6 = await doctor(bare);
  verbose(`control  no policy file, force push → ${c1.got} ${c1.rule ?? ''}`);
  verbose(`control  plain rule file, ./deploy.sh prod → ${c2.got} ${c2.rule ?? ''} · ./deploy.sh staging → ${c3.got} · force push → ${c4.got} ${c4.rule ?? ''}`);
  verbose(`control  doctor on the plain rule file → ${c5.text} · on no file → ${c6.text}`);
  const off = [];
  if (c1.got !== 'asks' || c1.rule !== 'force-push') off.push(`with no policy file the force push gave ${c1.got}${c1.why ? ` (${c1.why})` : ''}`);
  if (c2.got !== 'asks' || c2.rule !== 'prod-deploy') off.push(`with a plain rule file ./deploy.sh prod gave ${c2.got} ${c2.rule ?? ''}${c2.why ? ` (${c2.why})` : ''}`);
  if (c3.got !== 'silent') off.push(`with a plain rule file ./deploy.sh staging gave ${c3.got}`);
  if (c4.got !== 'asks') off.push(`with a plain rule file the force push gave ${c4.got}`);
  if (c5.flagged || !/\b1 of your own\b/.test(c5.text)) off.push(`doctor on a plain rule file said "${c5.text}"`);
  if (c6.flagged) off.push(`doctor with no policy file said "${c6.text}"`);
  if (c1.log || c2.log || c3.log || c4.log) off.push(`the hook logged an error on a good policy file: ${(c1.log || c2.log || c3.log || c4.log).split('\n')[0].slice(0, 160)}`);
  if (off.length) return ['UNDECIDED', `a control failed — ${off.join('; ')}`];

  for (const check of CHECKS) {
    const home = check.config === undefined ? path.join(tmp, check.home) : makeHome(check.home, check.config);
    if (check.kind === 'hook') {
      const r = await hook(home, check.command);
      if (r.got === 'error') return ['UNDECIDED', `the hook could not be run for "${check.name}": ${r.why}`];
      check.right = r.got === 'asks' && r.rule === check.rule;
      check.saw = r.got === 'asks' ? `asks (${r.rule})` : `runs with no question${r.log ? `, hook-errors.log gains "${r.log.split('\n')[0].replace(/^\S+\s+\S+\s+/, '').slice(0, 70)}"` : ''}`;
      // The audit's other symptom of A: one stack trace per tool call, without end.
      if (r.got === 'asks' && r.log) check.saw += `, but hook-errors.log gains "${r.log.split('\n')[0].slice(0, 70)}"`;
    } else {
      const r = await doctor(home);
      check.right = r.flagged;
      check.saw = `doctor says "${r.text.replace(/[^\x20-\x7e]+/g, '…').slice(0, 230)}"`;   // a file in another encoding is quoted back as bytes
    }
    verbose(`${check.tier.padEnd(9)} ${check.right ? 'right' : 'WRONG'}  ${check.name} — ${check.saw}`);
  }

  const of = (tier) => CHECKS.filter((c) => c.tier === tier);
  const wrong = (tier) => of(tier).filter((c) => !c.right);
  const tell = (list) => list.map((c) => `${c.name}: ${c.saw}`).join(' | ');
  const aside = ` (not counted: ${tell(of('note'))})`;
  const listed = wrong('listed');
  const varied = wrong('variation');
  if (!listed.length && !varied.length) {
    return ['FIXED', `with every broken policy file of the finding the gate still asks and the user's rule still fires, and doctor names what it could not use — ${of('listed').length} checks of the finding and ${of('variation').length} variations. E.g. ${tell([of('listed')[0], of('listed')[3], of('listed')[6]])}${aside}`];
  }
  if (listed.length === of('listed').length) return ['OPEN', `all ${listed.length} checks of the finding go wrong (and ${varied.length} of ${of('variation').length} variations) — ${tell(listed)}${aside}`];
  return ['PARTIAL', `still wrong — of the finding's ${of('listed').length} checks: ${listed.length ? tell(listed) : 'none'}; of ${of('variation').length} variations: ${varied.length ? tell(varied) : 'none'}${aside}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
await finish(verdict[0], verdict[1]);
