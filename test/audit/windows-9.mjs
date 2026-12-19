// windows-9 — `centaur tower --host localhost` where the system resolves "localhost" to an address
// other than 127.0.0.1 first (Windows: ::1). The hooks must still find the tower: a queued directive
// is delivered, and a gate request is shown in the tower and its decision relayed.
//
//   node windows-9.mjs <path-to-a-checkout>
//
// The resolver order of Windows is stood in for: the tower process is started with a preload
// (`node -r …`) whose dns.lookup answers "localhost" with a second loopback address — ::1 when this
// machine has IPv6 loopback, otherwise 127.0.0.2 (all of 127/8 is loopback on Linux). Everything
// else is the checkout's own command line: `centaur tower --host localhost --port 0`, then
// `centaur hook PostToolBatch` (on 0.5.3 and later, a `centaur hook PreToolUse` the gate lets pass: the checkout's own
// mid-turn point, read from its hooks.json) and `centaur hook PreToolUse` as Claude Code would start them.
// The human's side (queue a directive, be "watching", deny the request) goes through the tower's
// HTTP API at whatever address it listens on, with the Host a browser on the printed link sends.
//
// Differences between the trees: the audited tower.json records only the port and its hooks always
// call 127.0.0.1; the current one also records the address. The script reads only the port from it.
// Trees with one-time tickets (D32) print a #ticket= link instead of #token=; the script claims it
// for the token at the address the tower listens on. Later trees (D41) also want a decision to say how
// much of the command was on screen; a deny takes any part, none included, so the script sends 0.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '');
const bin = path.join(root, 'bin', 'centaur.js');
/**
 * The checkout's own mid-turn hook point for directives, as its hooks.json registers it: the end of a tool batch on
 * checkouts that register PostToolBatch (up to 0.5.2), else a tool call the gate lets pass (0.5.3 on).
 */
const midTurnHook = () => {
  let events = [];
  try { events = Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf8')).hooks ?? {}); } catch { /* read as a checkout without it */ }
  return events.includes('PostToolBatch') || !events.length
    ? ['PostToolBatch', { tool_calls: [{ tool_use_id: 'toolu_ledger_mid', tool_name: 'Bash' }] }]
    : ['PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_ledger_mid', tool_input: { command: 'npm test' } }];
};
let tmp = null;
const children = new Set();
const done = (verdict, text) => {
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* nothing to do */ }
  console.log(`${verdict}: ${text}`);
  process.exit({ FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 }[verdict]);
};
const guard = setTimeout(() => done('UNDECIDED', 'the script did not finish within 85 seconds'), 85_000);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const PRELOAD = `
const dns = require('dns');
const real = dns.lookup;
dns.lookup = function (name, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  if (String(name).toLowerCase() !== 'localhost') return real.call(this, name, opts, cb);
  const address = process.env.LEDGER_LOCALHOST; const family = address.includes(':') ? 6 : 4;
  process.nextTick(() => (opts && opts.all ? cb(null, [{ address, family }]) : cb(null, address, family)));
};
require('module').syncBuiltinESMExports();
`;

const canBind = (address) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(0, address, () => s.close(() => resolve(true)));
});
const accepts = (address, port) => new Promise((resolve) => {
  const s = net.connect({ host: address, port });
  s.setTimeout(5000, () => { s.destroy(); resolve(false); });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});
/** A request to the tower's API at `address`, addressed the way a browser on http://localhost:<port> addresses it. */
const api = (address, port, token, method, route, body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const req = http.request({ host: address, port, method, path: `/api/${route}`, timeout: 10_000,
    headers: { host: `localhost:${port}`, 'x-centaur-token': token, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; });
    res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
  });
  req.on('timeout', () => req.destroy(new Error('the tower did not answer')));
  req.on('error', reject);
  req.end(data);
});
/** A one-time ticket (D32) claimed for the token at `address`, the way the page on the printed link claims it. */
const claim = (address, port, ticket) => new Promise((resolve, reject) => {
  const req = http.request({ host: address, port, method: 'POST', path: '/api/claim', timeout: 10_000, headers: { host: `localhost:${port}`, 'x-centaur-ticket': ticket } }, (res) => {
    let text = '';
    res.on('data', (d) => { text += d; });
    res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve(json?.token ?? null); });
  });
  req.on('timeout', () => req.destroy(new Error('the tower did not answer')));
  req.on('error', reject);
  req.end();
});

try {
  if (!process.argv[2] || !fs.existsSync(bin)) done('UNDECIDED', `not a checkout: ${root}`);
  const standIn = (await canBind('::1')) ? '::1' : (await canBind('127.0.0.2')) ? '127.0.0.2' : null;
  if (!standIn) done('UNDECIDED', 'this machine has neither ::1 nor 127.0.0.2 to stand in for where Windows resolves "localhost"');
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  fs.writeFileSync(path.join(tmp, 'preload.cjs'), PRELOAD);
  const claude = path.join(tmp, 'claude');
  const SID = '22222222-aaaa-4bbb-8ccc-000000000000';
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  writeTree(claude, [new FakeSession({ id: SID, cwd: '/work/proj', start: Date.now() - 60_000 }).prompt('go').pending('Bash', { command: 'npm test' })]);

  let trials = 0;
  /**
   * One tower, started with `towerArgs`; then what the hooks get out of it.
   * @returns {Promise<{listening:string[], delivered:boolean, decision:string, why:string}>}
   */
  const trial = async (towerArgs, resolver) => {
    const home = path.join(tmp, `home-${++trials}`);
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ gate: { timeoutSec: 20 } }));
    const env = { ...process.env, CENTAUR_HOME: home, CLAUDE_CONFIG_DIR: claude, HOME: tmp, USERPROFILE: tmp, ...(resolver ? { LEDGER_LOCALHOST: resolver } : {}) };
    const tower = spawn(process.execPath, [...(resolver ? ['-r', path.join(tmp, 'preload.cjs')] : []), bin, 'tower', '--port', '0', '--home', home, '--root', claude, ...towerArgs], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(tower);
    let out = '';
    let exit = null;
    tower.stdout.on('data', (d) => { out += d; });
    tower.stderr.on('data', (d) => { out += d; });
    tower.on('exit', (code) => { exit = code; children.delete(tower); });
    const stop = async () => { if (exit === null) { tower.kill('SIGTERM'); for (let i = 0; i < 100 && exit === null; i += 1) await sleep(50); if (exit === null) tower.kill('SIGKILL'); } };
    try {
      let port = null;
      let token = null;
      let ticket = null;
      for (let i = 0; i < 600 && exit === null && !(port && (token || ticket)); i += 1) {
        token = /#token=([A-Za-z0-9_-]+)/.exec(out)?.[1] ?? null;
        ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(out)?.[1] ?? null;
        try { port = JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8')).port ?? null; } catch { port = null; }
        if (!(port && (token || ticket))) await sleep(50);
      }
      if (!(port && (token || ticket))) throw new Error(`the tower did not start (exit ${exit}): ${out.trim().split('\n').slice(-2).join(' ')}`);
      const listening = [];
      for (const address of new Set(['127.0.0.1', standIn])) if (await accepts(address, port)) listening.push(address);
      if (!listening.length) throw new Error(`the tower listens on neither 127.0.0.1 nor ${standIn}`);
      const at = listening[0];
      // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
      if (!token) token = await claim(at, port, ticket);
      if (!token) throw new Error('the printed link carries no token, nor a ticket that gives one');
      const hookEnv = { ...process.env, CENTAUR_HOME: home, HOME: tmp, USERPROFILE: tmp };
      const hook = (event, extra) => new Promise((resolve) => {
        const child = spawn(process.execPath, [bin, 'hook', event], { env: hookEnv, stdio: ['pipe', 'pipe', 'pipe'] });
        children.add(child);
        const result = { out: '', closed: false };
        child.stdout.on('data', (d) => { result.out += d; });
        child.on('close', () => { children.delete(child); result.closed = true; resolve(result); });
        child.stdin.end(JSON.stringify({ session_id: SID, hook_event_name: event, cwd: '/work/proj', ...extra }));
        hook.last = result;
      });

      // The human leaves a directive; the next hook of the session has to bring it.
      const mark = `stop and report (ledger ${trials})`;
      const queued = await api(at, port, token, 'POST', `sessions/${SID}/directives`, { text: mark });
      if (queued.status !== 201) throw new Error(`queueing a directive answered ${queued.status}`);
      const batch = await hook(...midTurnHook());
      const delivered = batch.out.includes(mark);

      // The human is watching; a gated call has to wait for them, and their "deny" has to come back.
      const present = await api(at, port, token, 'POST', 'presence', {});
      if (present.status !== 200) throw new Error(`presence answered ${present.status}`);
      const pending = hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'git push --force origin main' } });
      const running = hook.last;
      let denied = false;
      for (let i = 0; i < 300 && !running.closed && !denied; i += 1) {     // ends as soon as the request shows up or the hook has answered
        const list = await api(at, port, token, 'GET', 'approvals');
        const request = list.json?.pending?.[0];
        if (request) { await api(at, port, token, 'POST', `approvals/${request.id}`, { decision: 'deny', note: 'no', shownLength: 0 }); denied = true; } else await sleep(100);
      }
      const answer = await pending;
      let decision = 'nothing';
      let why = '';
      try { const o = JSON.parse(answer.out).hookSpecificOutput; decision = o?.permissionDecision ?? 'other'; why = String(o?.permissionDecisionReason ?? ''); } catch { /* printed nothing */ }
      return { listening, delivered, decision, why: /could not be reached/.test(why) ? 'the tower could not be reached' : /nobody is watching/.test(why) ? 'nobody is watching' : why.slice(0, 80) };
    } finally { await stop(); }
  };
  const ok = (r) => r.delivered && r.decision === 'deny';
  const show = (r) => `listens on ${r.listening.join(' and ')}; directive ${r.delivered ? 'delivered' : 'not delivered'}; gate request → ${r.decision}${r.decision === 'deny' ? ' (the human\'s decision, relayed)' : r.why ? ` ("${r.why}")` : ''}`;

  // Control: the default address, no stand-in resolver. Hooks and tower meet on every tree.
  const control = await trial([], null);
  if (!ok(control)) done('UNDECIDED', `control (default --host) failed: ${show(control)}`);

  const wrong = [];
  const right = [];
  const run = async (label, args, resolver) => { const r = await trial(args, resolver); (ok(r) ? right : wrong).push(`${label}: ${show(r)}`); return ok(r); };
  const main = await run(`--host localhost, "localhost" resolving to ${standIn} first`, ['--host', 'localhost'], standIn);
  // Close variations: another spelling of the name, and an address given outright that is not 127.0.0.1.
  await run(`--host LOCALHOST, resolving to ${standIn} first`, ['--host', 'LOCALHOST'], standIn);
  await run(`--host ${standIn}`, ['--host', standIn], null);

  if (!main) done('OPEN', `the tower listens where no hook looks — ${wrong.join(' | ')}`);
  if (wrong.length) done('PARTIAL', `--host localhost is right now; still wrong — ${wrong.join(' | ')}`);
  done('FIXED', `hooks reach the tower however "localhost" resolves — ${right.join(' | ')}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
} finally {
  clearTimeout(guard);
}
