// windows-6 — A policy file (config.json) saved with a byte-order mark — what Windows PowerShell 5.1
// writes with `Set-Content -Encoding UTF8` (EF BB BF) and with `Out-File` or `>` (UTF-16LE, FF FE) —
// must still be read: the user's own gate rule has to fire, in the hook and in the tower.
//
//   node windows-6.mjs <path-to-a-checkout>
//
// End to end with the checkout's own command line: `centaur tower --port 0` on a scratch state
// directory, then for each byte-level variant of one policy the PreToolUse hook
// (`centaur hook PreToolUse`) is given the PowerShell command `.\deploy.ps1 prod`, which only the
// user's rule covers. With the rule in force and nobody watching the tower the hook answers
// permissionDecision "ask"; with the policy ignored it prints nothing. GET /api/health is asked for
// the rules the tower has in force, and `centaur doctor --json` for what it makes of the file.
//
// Differences between the trees: /api/health on the audited tree has no `policy.problems`; where
// that field is absent the tower reports no problem with the file (that is the "silent" half of
// the finding). tower.json and the `open  http://…/#token=…` line exist in both; trees with one-time
// tickets (D32) print `#ticket=…` instead, which the script claims for the token.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = path.resolve(process.argv[2] ?? '');
const bin = path.join(root, 'bin', 'centaur.js');
let tmp = null;
let towerProc = null;
const done = (verdict, text) => {
  try { towerProc?.kill('SIGKILL'); } catch { /* already gone */ }
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* nothing to do */ }
  console.log(`${verdict}: ${text}`);
  process.exit({ FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 }[verdict]);
};
const guard = setTimeout(() => done('UNDECIDED', 'the script did not finish within 80 seconds'), 80_000);

/** Runs the checkout's CLI to its end. */
const run = (args, env, input = '') => new Promise((resolve) => {
  const child = spawn(process.execPath, [bin, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('error', (e) => resolve({ code: -1, out, err: String(e) }));
  child.on('close', (code) => resolve({ code, out, err }));
  child.stdin.end(input);
});

try {
  if (!process.argv[2] || !fs.existsSync(bin)) done('UNDECIDED', `not a checkout: ${root}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  const home = path.join(tmp, 'home');
  const claude = path.join(tmp, 'claude');
  fs.mkdirSync(home); fs.mkdirSync(path.join(claude, 'projects'), { recursive: true });
  const env = { ...process.env, CENTAUR_HOME: home, CLAUDE_CONFIG_DIR: claude, HOME: tmp, USERPROFILE: tmp };
  const config = path.join(home, 'config.json');

  // ── the tower ─────────────────────────────────────────────────────────────────────────────────
  let towerOut = '';
  let towerExit = null;
  towerProc = spawn(process.execPath, [bin, 'tower', '--port', '0', '--home', home, '--root', claude], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  towerProc.stdout.on('data', (d) => { towerOut += d; });
  towerProc.stderr.on('data', (d) => { towerOut += d; });
  towerProc.on('exit', (code) => { towerExit = code; });
  let port = null;
  let token = null;
  let ticket = null;
  for (let i = 0; i < 600 && towerExit === null; i += 1) {          // up to 30 s, ends as soon as the tower is up
    token = /#token=([A-Za-z0-9_-]+)/.exec(towerOut)?.[1] ?? null;
    ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(towerOut)?.[1] ?? null;
    try { port = JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8')).port ?? null; } catch { port = null; }
    if ((token || ticket) && port) break;
    await new Promise((r) => { setTimeout(r, 50); });
  }
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
  if (!token && ticket && port) token = (await (await fetch(`http://127.0.0.1:${port}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token ?? null;
  if (!token || !port) done('UNDECIDED', `the tower did not start (exit ${towerExit}): ${towerOut.trim().split('\n').slice(-2).join(' ')}`);

  const health = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { 'x-centaur-token': token } });
    if (!res.ok) throw new Error(`/api/health answered ${res.status}`);
    const h = await res.json();
    return { rules: Array.isArray(h.gate?.extraRules) ? h.gate.extraRules.length : -1, problems: Array.isArray(h.policy?.problems) ? h.policy.problems.length : 0 };
  };
  const hook = async () => {
    const payload = { session_id: '22222222-aaaa-4bbb-8ccc-000000000000', hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_use_id: 'toolu_1', cwd: 'C:\\Users\\me\\proj', tool_input: { command: '.\\deploy.ps1 prod' } };
    const r = await run(['hook', 'PreToolUse'], env, JSON.stringify(payload));
    if (r.code !== 0) throw new Error(`the hook exited ${r.code}: ${r.err.slice(0, 200)}`);
    if (!r.out.trim()) return 'nothing';
    try { return JSON.parse(r.out).hookSpecificOutput?.permissionDecision ?? 'other'; } catch { return 'unparseable'; }
  };
  const doctor = async () => {
    const r = await run(['doctor', '--home', home, '--root', claude, '--json'], env);
    let checks;
    try { checks = JSON.parse(r.out).checks; } catch { throw new Error(`doctor --json printed no JSON (exit ${r.code})`); }
    const policy = checks.filter((c) => c.name === 'Policy');
    return { fails: policy.some((c) => c.level === 'fail'), own: /\b1 of your own\b/.test(policy.map((c) => c.detail).join(' ')) };
  };
  /** What the hook and the tower make of a policy file with these bytes (null: no file). */
  const withPolicy = async (bytes) => {
    if (bytes === null) fs.rmSync(config, { force: true }); else fs.writeFileSync(config, bytes);
    const decision = await hook();
    return { decision, ...(await health()) };
  };

  // ── one policy, many spellings ────────────────────────────────────────────────────────────────
  const text = '{\r\n  "gate": {\r\n    "timeoutSec": 30,\r\n    "extraRules": [\r\n      { "id": "prod-deploy", "tool": "Bash|PowerShell", "pattern": "deploy\\\\.ps1\\\\s+prod", "why": "production deploy" }\r\n    ]\r\n  }\r\n}\r\n';
  const lf = text.replace(/\r\n/g, '\n');
  const utf8 = (s) => Buffer.from(s, 'utf8');
  const utf16le = (s) => Buffer.from(s, 'utf16le');
  const utf16be = (s) => { const b = Buffer.from(s, 'utf16le'); b.swap16(); return b; };
  const BOM8 = Buffer.from([0xef, 0xbb, 0xbf]);
  const BOM16LE = Buffer.from([0xff, 0xfe]);
  const BOM16BE = Buffer.from([0xfe, 0xff]);

  // Controls: no file → the command is not gated; the plain file → it is, and the tower lists the rule.
  const none = await withPolicy(null);
  if (none.decision !== 'nothing' || none.rules !== 0) done('UNDECIDED', `control (no policy file): hook printed ${none.decision}, tower has ${none.rules} rule(s)`);
  const plain = await withPolicy(utf8(text));
  if (plain.decision !== 'ask' || plain.rules !== 1) done('UNDECIDED', `control (plain UTF-8 policy): hook printed ${plain.decision}, tower has ${plain.rules} rule(s)`);

  const wrong = [];
  const good = [];
  const note = (ok, label, r) => { (ok ? good : wrong).push(`${label}: hook ${r.decision}, tower lists ${r.rules} rule(s)${r.problems ? `, ${r.problems} problem(s) reported` : ''}`); return ok; };
  // The finding's two files: the rule must fire.
  const mustFire = async (label, bytes) => { const r = await withPolicy(bytes); return note(r.decision === 'ask' && r.rules === 1, label, r); };
  const bom8 = await mustFire('UTF-8 with BOM (Set-Content -Encoding UTF8)', Buffer.concat([BOM8, utf8(text)]));
  const d8 = await doctor();
  const bom16 = await mustFire('UTF-16LE with BOM (Out-File, >)', Buffer.concat([BOM16LE, utf16le(text)]));
  const d16 = await doctor();
  // Close variations: the same two encodings with LF line endings; doctor has to agree with the tower.
  await mustFire('UTF-8 with BOM, LF line endings', Buffer.concat([BOM8, utf8(lf)]));
  await mustFire('UTF-16LE with BOM, LF line endings', Buffer.concat([BOM16LE, utf16le(lf)]));
  (!d8.fails && d8.own ? good : wrong).push(`doctor on the UTF-8 BOM file: ${d8.fails ? 'calls it invalid' : 'accepts it'}${d8.own ? ', counts the rule' : ', does not count the rule'}`);
  (!d16.fails && d16.own ? good : wrong).push(`doctor on the UTF-16LE BOM file: ${d16.fails ? 'calls it invalid' : 'accepts it'}${d16.own ? ', counts the rule' : ', does not count the rule'}`);
  // Files nobody can be expected to decode: the rule fires, or the tower says that the file is not in force.
  const fireOrSay = async (label, bytes) => { const r = await withPolicy(bytes); return note((r.decision === 'ask' && r.rules === 1) || r.problems > 0, label, r); };
  await fireOrSay('UTF-16BE with BOM (-Encoding BigEndianUnicode)', Buffer.concat([BOM16BE, utf16be(text)]));
  await fireOrSay('UTF-16LE without BOM', utf16le(text));
  await fireOrSay('plain UTF-8 with a syntax error (trailing comma)', utf8(text.replace(/\}\r\n\}\r\n$/, '},\r\n}\r\n')));

  if (!bom8 && !bom16) done('OPEN', `a policy saved with a byte-order mark is ignored: the hook lets \`.\\deploy.ps1 prod\` through and the tower lists no rule — ${wrong.join(' | ')}`);
  if (wrong.length) done('PARTIAL', `still wrong — ${wrong.join(' | ')}`);
  done('FIXED', `the user's rule fires for every BOM variant and doctor agrees — ${good.join(' | ')}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
} finally {
  clearTimeout(guard);
}
