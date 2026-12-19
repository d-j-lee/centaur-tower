#!/usr/bin/env node
// gate-hooks-12 — hooks must find a tower that was started with --host <address>.
//
//   node gate-hooks-12.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): `centaur tower --host 192.0.2.2` (an address of the machine
// other than 127.0.0.1; the CLI accepts it and only warns). The page works, the human queues a
// directive and keeps the tab visible. The hooks always called 127.0.0.1, so every gated command
// got `ask … the tower could not be reached (fetch failed)` instead of a card, and the
// PostToolBatch and Stop hooks printed nothing: the directive stayed "pending" for good, with no
// hint why.
//
// What the script does on any checkout, once per address: writes one transcript, starts that
// checkout's tower on it (`bin/centaur.js tower --port 0 --host <address>`), and then, as the human
// would through the page (the same API, with the token of the printed link): says "I am watching",
// queues a directive. Then it runs that checkout's real hooks (`bin/centaur.js hook <Event>`):
//   PreToolUse with `git push --force origin main`  → right: a request appears in the tower; it is
//       denied there and the hook answers "deny" · wrong: the hook answers "ask … could not be reached"
//   PostToolBatch (PreToolUse that passes on 0.5.3+) → right: the directive is handed over (its
//       [centaur:directive:<id>] marker is in the hook's output) · wrong: nothing printed
//   Stop, with a second directive queued            → right: {"decision":"block"} carrying it · wrong: nothing
//
// Addresses:
//   control     no --host (127.0.0.1): all three steps work on every tree, or the answer is UNDECIDED
//   tried       127.0.0.2 — this stands for "an address of this machine other than 127.0.0.1". The
//               audit used the container's own 192.0.2.2; a script that must not listen beyond
//               loopback cannot, and the mistake (hooks call 127.0.0.1 whatever the tower bound) is
//               the same for any address that is not 127.0.0.1. With LEDGER_LAN=1 the machine's own
//               first non-loopback IPv4 address is tried as well, exactly as in the audit.
//               ::1 — the other address the finding names (where `localhost` resolves to ::1 first).
//               Each of these counts the same: right on all → FIXED, wrong on all → OPEN.
//   note        --host localhost: where it ends up listening depends on the machine and the tree;
//               reported, never counted
// An address this machine cannot bind (no second loopback address, no IPv6) is left out and named in
// the answer; if none of them can be bound the answer is UNDECIDED.
//
// What differs between the trees, and how the script copes:
//   - 0851be3 prints the link for ::1 without brackets (not a URL). The script takes only the token
//     from the printed link and builds the address itself from the port in tower.json.
//   - later trees refuse an approval request and hand out no directives for a session the tower
//     does not show, so the session is a real transcript (the record shapes Claude Code writes).
//   - tower.json gains "host" later; the script does not read it.
//   - trees with one-time tickets (D32) print a #ticket= link instead of #token=; the script claims
//     it for the token at the address it then uses.
//   - later trees (D41) want a decision to say how much of the command was on screen; a deny takes
//     any part, none included, so the script denies with shownLength 0.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each step to stderr.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const claudeDir = path.join(tmp, 'claude');
const SID = '0000b012-0000-4000-8000-000000000001';
const CWD = '/work/app';
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
let said = false;

async function stopAll() {
  for (const child of children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  const end = Date.now() + 4000;
  while (children.size && Date.now() < end) await sleep(50);
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
}
async function finish(word, text) {
  if (said) return;
  said = true;
  await stopAll();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 85 seconds'); }, 85_000).unref();

/** Polls until `probe` gives something truthy. Running out of time is a harness failure, never a verdict. */
async function until(probe, ms, what, gap = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

function start(args, home, input) {
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp };
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  const io = { child, out: '', err: '', code: undefined };
  child.stdout.on('data', (c) => { io.out += c; });
  child.stderr.on('data', (c) => { io.err += c; });
  io.closed = new Promise((resolve) => {
    child.on('error', (e) => { io.code = -1; io.err += String(e?.message ?? e); children.delete(child); resolve(io); });
    child.on('close', (code) => { io.code = code; children.delete(child); resolve(io); });
  });
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
  return io;
}

/** Can this machine listen on that address at all? */
const bindable = (address) => new Promise((resolve) => {
  const probe = net.createServer();
  probe.once('error', () => resolve(false));
  probe.listen(0, address, () => probe.close(() => resolve(true)));
});
/** Does anything answer on address:port? */
const answers = (address, port) => new Promise((resolve) => {
  const socket = net.connect({ host: address, port });
  socket.setTimeout(2000, () => { socket.destroy(); resolve(false); });
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});

/** One session, as Claude Code writes it: a prompt, a Bash call and its result, a closing answer. */
function writeTranscript() {
  const dir = path.join(claudeDir, 'projects', CWD.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  let parent = null;
  let n = 0;
  let t = Date.now() - 10 * 60_000;
  const base = (type) => {
    n += 1;
    const uuid = `${SID.slice(0, 8)}-${String(n).padStart(4, '0')}-4000-8000-${String(n).padStart(12, '0')}`;
    const r = { parentUuid: parent, isSidechain: false, type, uuid, timestamp: new Date(t).toISOString(), userType: 'external', entrypoint: 'cli', cwd: CWD, sessionId: SID, version: '2.1.332', gitBranch: 'main' };
    parent = uuid;
    t += 1000;
    return r;
  };
  const usage = { input_tokens: 14, output_tokens: 180, cache_read_input_tokens: 21000, cache_creation_input_tokens: 600 };
  const prompt = Object.assign(base('user'), { message: { role: 'user', content: 'Ship the release branch.' }, origin: { kind: 'human' }, turnOrigin: 'human', promptSource: 'cli', permissionMode: 'default', turnPosition: { promptIndex: 1, turnIndex: 1 } });
  const use = Object.assign(base('assistant'), { message: { id: 'msg_0000b0000001', type: 'message', role: 'assistant', model: 'claude-model-a', content: [{ type: 'tool_use', id: 'toolu_0000b000000001', name: 'Bash', input: { command: 'npm test' } }], stop_reason: 'tool_use', stop_sequence: null, usage }, requestId: 'req_0000b0000001' });
  const result = Object.assign(base('user'), { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_0000b000000001', content: 'ok', is_error: false }] }, sourceToolAssistantUUID: use.uuid, toolUseResult: { stdout: 'ok', stderr: '', interrupted: false, isImage: false, noOutputExpected: false } });
  const end = Object.assign(base('assistant'), { message: { id: 'msg_0000b0000002', type: 'message', role: 'assistant', model: 'claude-model-a', content: [{ type: 'text', text: 'Tests pass.' }], stop_reason: 'end_turn', stop_sequence: null, usage }, requestId: 'req_0000b0000002' });
  fs.writeFileSync(path.join(dir, `${SID}.jsonl`), [prompt, use, result, end].map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/**
 * The whole scenario against a tower started with `--host hostArg` (none when null) and reached at `address`.
 * @returns {Promise<{bound:string, gate:string, batch:boolean, stop:boolean, statuses:string, right:boolean, wrong:string[]}>}
 */
async function scenario(name, hostArg, address) {
  const home = path.join(tmp, `home-${name}`);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  // A request nobody answers ends after 30 seconds instead of two minutes: the script never waits that long, but a broken run must not either.
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ gate: { timeoutSec: 30 } }), { mode: 0o600 });
  const tower = start(['tower', '--port', '0', '--root', claudeDir, '--home', home, ...(hostArg ? ['--host', hostArg] : [])], home);
  try {
    const printed = await until(() => {
      if (tower.code !== undefined) throw new Error(`the tower for --host ${hostArg ?? '(default)'} stopped (${tower.code}): ${tower.err.trim().slice(0, 300)}`);
      return tower.out.match(/open\s+\S*#(token|ticket)=(\S+)/);
    }, 40_000, 'the tower to print its link');
    const port = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8')).port; } catch { return null; } }, 10_000, 'the tower to write its record');
    const origin = `http://${address.includes(':') ? `[${address}]` : address}:${port}`;
    // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
    const token = printed[1] === 'token' ? printed[2] : (await (await fetch(`${origin}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': printed[2] } })).json()).token;
    if (!token) throw new Error('the printed link carries no token, nor a ticket that gives one');
    const onDefault = await answers('127.0.0.1', port);
    const api = async (method, route, body) => {
      const res = await fetch(origin + route, { method, headers: { 'x-centaur-token': token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, json: await res.json().catch(() => null) };
    };
    // "The page works": the human sees the session at the address the tower was told to use.
    await until(async () => (await api('GET', '/api/overview')).json?.sessions?.some((s) => s.id === SID), 20_000, `the session to be on the board at ${origin}`);
    const hook = (event, extra) => start(['hook', event], home, JSON.stringify({ session_id: SID, hook_event_name: event, cwd: CWD, ...extra }));
    const queue = async (text) => {
      const res = await api('POST', `/api/sessions/${SID}/directives`, { text });
      if (res.status !== 201 || !res.json?.id) throw new Error(`queuing a directive answered ${res.status}`);
      return res.json.id;
    };

    // 1 — the gate, with the human watching
    const presence = await api('POST', '/api/presence', {});
    if (presence.status !== 200) throw new Error(`POST /api/presence answered ${presence.status}`);
    const pre = hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_ledger_12', tool_input: { command: 'git push --force origin main' } });
    const pending = await until(async () => {
      const waiting = (await api('GET', '/api/approvals')).json?.pending?.find((p) => p.sessionId === SID);
      return waiting ?? (pre.code !== undefined ? 'none' : null);
    }, 45_000, 'the gate to act');
    if (pending !== 'none') {
      const denied = await api('POST', `/api/approvals/${pending.id}`, { decision: 'deny', note: 'ledger', shownLength: 0 });
      if (denied.status !== 200) throw new Error(`denying the request answered ${denied.status}`);
    }
    await Promise.race([pre.closed, sleep(45_000)]);
    if (pre.code === undefined) throw new Error('the PreToolUse hook did not end');
    let answer = null;
    if (pre.out.trim()) { try { answer = JSON.parse(pre.out).hookSpecificOutput ?? {}; } catch { throw new Error(`the PreToolUse hook printed something that is not JSON: ${pre.out.slice(0, 120)}`); } }
    const reason = (answer?.permissionDecisionReason ?? '').replace(/^Centaur Tower gate \([^)]*\): /, '');
    const gate = pending !== 'none' && answer?.permissionDecision === 'deny' ? 'card'
      : answer?.permissionDecision === 'ask' ? `ask in the terminal (${reason.slice(0, 80)})`
        : answer ? `${answer.permissionDecision ?? '?'} (${reason.slice(0, 80)})` : 'nothing printed';

    // 2 — a directive, picked up at the checkout's mid-turn hook point (after a tool batch, or at a tool call that passes)
    const first = await queue('Ledger directive one: stop after this step and report.');
    const batch = await hook(...midTurnHook()).closed;
    const batchOk = batch.out.includes(`[centaur:directive:${first}]`);
    // 3 — a second one, picked up when the turn stops
    const second = await queue('Ledger directive two: also list what is left.');
    const stop = await hook('Stop', { stop_hook_active: false }).closed;
    let stopOk = false;
    if (stop.out.trim()) { try { const j = JSON.parse(stop.out); stopOk = j.decision === 'block' && String(j.reason ?? '').includes(`[centaur:directive:${second}]`); } catch { /* not what a Stop hook prints */ } }
    const detail = await api('GET', `/api/sessions/${SID}`);
    const statuses = (detail.json?.directives ?? []).map((d) => d.status).join(', ');

    const wrong = [];
    if (gate !== 'card') wrong.push(`the force push got ${gate}`);
    if (!batchOk) wrong.push(`${midTurnHook()[0]} handed over nothing`);
    if (!stopOk) wrong.push('Stop handed over nothing');
    const out = { bound: onDefault ? 'also answers on 127.0.0.1' : 'does not answer on 127.0.0.1', gate, batch: batchOk, stop: stopOk, statuses, right: wrong.length === 0, wrong };
    verbose(`[--host ${hostArg ?? '(default)'}] reached at ${origin}, ${out.bound} · gate: ${gate} · ${midTurnHook()[0]} delivers: ${batchOk} · Stop delivers: ${stopOk} · directives in the tower: ${statuses}`);
    return out;
  } finally {
    try { tower.child.kill('SIGTERM'); } catch { /* gone */ }
    await Promise.race([tower.closed, sleep(4000)]);
  }
}

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  writeTranscript();

  const control = await scenario('control', null, '127.0.0.1');
  if (!control.right) return ['UNDECIDED', `the control failed: with no --host, ${control.wrong.join(', ')} — the scenario cannot be driven on this checkout`];

  const lan = process.env.LEDGER_LAN === '1' ? Object.values(os.networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4')?.address : null;
  const wanted = [
    { name: 'second-loopback', host: '127.0.0.2' },
    ...(lan ? [{ name: 'lan', host: lan }] : []),
    { name: 'ipv6-loopback', host: '::1' },
  ];
  const skipped = [];
  const ran = [];
  for (const c of wanted) {
    if (!(await bindable(c.host))) { skipped.push(c.host); continue; }
    Object.assign(c, await scenario(c.name, c.host, c.host));
    ran.push(c);
  }
  // Where "localhost" lands is the machine's business; it is shown, not judged.
  let aside = '';
  try {
    const local = await scenario('localhost', 'localhost', 'localhost');
    aside = ` (not counted: --host localhost ${local.bound} here, and ${local.right ? 'the hooks reach it' : local.wrong.join(', ')})`;
  } catch (err) { aside = ` (not counted: --host localhost could not be driven here: ${String(err?.message ?? err).slice(0, 120)})`; }
  const left = skipped.length ? ` Not tried, because this machine cannot listen there: ${skipped.join(', ')}.` : '';

  // Every address that could be tried counts the same: each is "an address other than 127.0.0.1".
  if (!ran.length) return ['UNDECIDED', `no address other than 127.0.0.1 can be bound on this machine (${skipped.join(', ')}), so a tower started with --host cannot be tried${aside}`];
  const tell = (c) => `--host ${c.host}: ${c.right ? `a card in the tower (denied there → hook "deny"), ${midTurnHook()[0]} and Stop hand the directives over (in the tower: ${c.statuses})` : `${c.wrong.join(', ')}; directives in the tower: ${c.statuses}`}`;
  const bad = ran.filter((c) => !c.right);
  if (!bad.length) return ['FIXED', `the hooks reach a tower that listens somewhere else than 127.0.0.1 — ${ran.map(tell).join(' | ')}.${left}${aside}`];
  if (bad.length === ran.length) return ['OPEN', `the hooks do not reach a tower started with --host — ${ran.map(tell).join(' | ')}.${left}${aside}`];
  return ['PARTIAL', `still unreachable — ${bad.map(tell).join(' | ')}; reached — ${ran.filter((c) => c.right).map((c) => `--host ${c.host}`).join(', ')}.${left}${aside}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
await finish(verdict[0], verdict[1]);
