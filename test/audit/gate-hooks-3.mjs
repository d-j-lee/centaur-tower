#!/usr/bin/env node
// gate-hooks-3 — a state directory that cannot be written must not turn a matched gate rule into a
// silent pass.
//
//   node gate-hooks-3.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): the volume that holds ~/.centaur fills up.
//   (a) The hook appended its telemetry line BEFORE it looked at the gate. The append threw (ENOSPC —
//       or any other error: the audit also used an events file that is a directory, EISDIR), the
//       hook could not even log it, printed nothing, and `git push --force origin main` went ahead
//       with no question.
//   (b) Independently, the tower's heartbeat is a file it rewrites through a new temporary file. On
//       the full volume that write failed and was swallowed; after 20 seconds tower.json was stale
//       and every hook took the running, watched tower for "not running": again no question.
//
// What the script does on any checkout — always through that checkout's real hook (`bin/centaur.js
// hook PreToolUse`, the JSON Claude Code sends on stdin, `git push --force origin main`):
//   part 1, anywhere: state directories whose telemetry cannot be appended (events/<session>.jsonl
//       is a directory; events is a file), with the record of a running tower that nobody watches (a
//       stand-in that hands the question back at once).
//   part 2, on a really full volume: the script runs itself again inside a private mount namespace
//       (`unshare -m`, or `unshare -rm` without root), mounts a 256 KiB tmpfs as the state
//       directory's volume — it is gone with the namespace, nothing is mounted for anybody else —
//       starts that checkout's real tower on it (`bin/centaur.js tower --port 0`), fills the volume
//       to the last byte and then:
//         · at once, for a session with no telemetry file yet: the hook (its append cannot work)
//         · after the tower's own staleness window (HEARTBEAT_STALE_MS of the checkout, 20 s) plus
//           7 s: reads the heartbeat's age, asks GET /api/health, runs the hook again
//         · with "I am watching" said through the API: runs the hook, denies the request that
//           appears in the tower, reads the hook's answer
//   right:  every hook run ends in a question ("ask"; in the watched run a request in the tower and
//           "deny" after the denial)   ·   wrong:  the hook prints nothing
// Controls, which must hold on every tree or the answer is UNDECIDED: a writable state directory →
// the force push asks; `ls -la` in the broken directory → nothing printed; on the tmpfs before it is
// filled → asks; after filling, a new one-byte file cannot be written.
// Where no mount namespace can be had (no Linux, no unshare, no permission) part 2 cannot be run:
// the answer is then OPEN if part 1 already shows the defect, and UNDECIDED otherwise.
//
// What differs between the trees, and how the script copes:
//   - later trees refuse an approval request for a session the tower does not show, so the two
//     sessions are real transcripts (the record shapes Claude Code writes).
//   - GET /api/health gains a "state" field later ({writable, lastError}); it is quoted when present.
//   - tower.json gains "host" later; the stand-in's record gives it and 0851be3 ignores it.
//   - trees with one-time tickets (D32) print a #ticket= link instead of #token=; the script claims
//     it for the token (before the volume is filled).
//   - later trees (D41) want a decision to say how much of the command was on screen; a deny takes
//     any part, none included, so the script denies with shownLength 0.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each step to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const inner = process.argv[2] === '--inner';
const root = path.resolve(process.argv[inner ? 3 : 2] ?? '.');
const tmp = inner ? process.argv[4] : fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const claudeDir = path.join(tmp, 'claude');
const CWD = '/work/app';
const S1 = '0000b003-0000-4000-8000-000000000001';
const S2 = '0000b003-0000-4000-8000-000000000002';
const PUSH = 'git push --force origin main';
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();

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
const preToolUse = (home, session, command) => start(['hook', 'PreToolUse'], home, JSON.stringify({ session_id: session, hook_event_name: 'PreToolUse', cwd: CWD, tool_name: 'Bash', tool_use_id: 'toolu_ledger_3', tool_input: { command } }));

/** What a finished hook run means for the person at the terminal: 'asks' | 'denies' | 'silent' | 'error: …', with the reason it gave. */
function outcome(run) {
  if (run.code !== 0) return { got: `error: the hook exited with ${run.code}`, reason: run.err.trim().slice(0, 160) };
  const text = run.out.trim();
  if (!text) return { got: 'silent', reason: '' };
  let said;
  try { said = JSON.parse(text)?.hookSpecificOutput ?? {}; } catch { return { got: 'error: the hook printed something that is not JSON', reason: text.slice(0, 120) }; }
  const reason = String(said.permissionDecisionReason ?? '').replace(/^Centaur Tower gate \([^)]*\): /, '');
  return { got: said.permissionDecision === 'ask' ? 'asks' : said.permissionDecision === 'deny' ? 'denies' : `error: the hook answered ${String(said.permissionDecision)}`, reason };
}

/** Two sessions, as Claude Code writes them: a prompt, a Bash call and its result, a closing answer. */
function writeTranscripts() {
  const dir = path.join(claudeDir, 'projects', CWD.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  for (const id of [S1, S2]) {
    let parent = null;
    let n = 0;
    let t = Date.now() - 10 * 60_000;
    const base = (type) => {
      n += 1;
      const uuid = `${id.slice(0, 8)}-${String(n).padStart(4, '0')}-4000-8000-${id.slice(-4)}${String(n).padStart(8, '0')}`;
      const r = { parentUuid: parent, isSidechain: false, type, uuid, timestamp: new Date(t).toISOString(), userType: 'external', entrypoint: 'cli', cwd: CWD, sessionId: id, version: '2.1.332', gitBranch: 'main' };
      parent = uuid;
      t += 1000;
      return r;
    };
    const usage = { input_tokens: 14, output_tokens: 180, cache_read_input_tokens: 21000, cache_creation_input_tokens: 600 };
    const tag = id.slice(-4);
    const prompt = Object.assign(base('user'), { message: { role: 'user', content: 'Ship the release branch.' }, origin: { kind: 'human' }, turnOrigin: 'human', promptSource: 'cli', permissionMode: 'default', turnPosition: { promptIndex: 1, turnIndex: 1 } });
    const use = Object.assign(base('assistant'), { message: { id: `msg_0000b3${tag}01`, type: 'message', role: 'assistant', model: 'claude-model-a', content: [{ type: 'tool_use', id: `toolu_0000b3${tag}0001`, name: 'Bash', input: { command: 'npm test' } }], stop_reason: 'tool_use', stop_sequence: null, usage }, requestId: `req_0000b3${tag}01` });
    const result = Object.assign(base('user'), { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_0000b3${tag}0001`, content: 'ok', is_error: false }] }, sourceToolAssistantUUID: use.uuid, toolUseResult: { stdout: 'ok', stderr: '', interrupted: false, isImage: false, noOutputExpected: false } });
    const end = Object.assign(base('assistant'), { message: { id: `msg_0000b3${tag}02`, type: 'message', role: 'assistant', model: 'claude-model-a', content: [{ type: 'text', text: 'Tests pass.' }], stop_reason: 'end_turn', stop_sequence: null, usage }, requestId: `req_0000b3${tag}02` });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), [prompt, use, result, end].map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
}

// ── part 2, inside the mount namespace: argv = --inner <checkout> <tmp>; <tmp>/full is the tmpfs ──
async function onFullVolume() {
  const full = path.join(tmp, 'full');
  const home = path.join(full, 'home');
  const seen = { steps: [] };
  const note = (text) => { seen.steps.push(text); verbose(`  [full volume] ${text}`); };
  let tower = null;
  try {
    let staleMs = 20_000;
    try { const m = await import(pathToFileURL(path.join(root, 'src', 'store', 'state.js')).href); if (Number.isFinite(m.HEARTBEAT_STALE_MS)) staleMs = m.HEARTBEAT_STALE_MS; } catch { /* the tower's default stands */ }
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    // A watched request nobody answers ends after 30 seconds: the script never waits that long, but a broken run must not hang.
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ gate: { timeoutSec: 30 } }), { mode: 0o600 });
    tower = start(['tower', '--port', '0', '--root', claudeDir, '--home', home], home);
    const link = await until(() => {
      if (tower.code !== undefined) throw new Error(`the tower stopped (${tower.code}): ${tower.err.trim().slice(0, 300)}`);
      return tower.out.match(/open\s+(http:\/\/\S+)/)?.[1];
    }, 30_000, 'the tower to print its link');
    const base = new URL(link).origin;
    let token = link.match(/#token=(.+)$/)?.[1];
    // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
    const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(link)?.[1];
    if (!token && ticket) token = (await (await fetch(`${base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket }, signal: AbortSignal.timeout(10_000) })).json()).token;
    const api = async (method, route, body) => {
      const res = await fetch(base + route, { method, headers: { 'x-centaur-token': token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000) });
      return { status: res.status, json: await res.json().catch(() => null) };
    };
    await until(async () => { const rows = (await api('GET', '/api/overview')).json?.sessions ?? []; return [S1, S2].every((id) => rows.some((s) => s.id === id)); }, 20_000, 'both sessions to be on the board');
    const beatAge = () => { try { return Date.now() - JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8')).heartbeatAt; } catch { return null; } };

    // control: while there is room, the gate asks
    seen.before = outcome(await preToolUse(home, S1, PUSH).closed);
    note(`before filling: the hook ${seen.before.got} (${seen.before.reason.slice(0, 80)})`);

    // fill the volume to the last byte
    const fd = fs.openSync(path.join(full, 'fill'), 'w');
    let filled = 0;
    for (const size of [65536, 4096, 512, 1]) {
      const chunk = Buffer.alloc(size, 0x78);
      for (;;) { try { filled += fs.writeSync(fd, chunk); } catch (err) { if (err.code === 'ENOSPC') break; throw err; } }
    }
    fs.closeSync(fd);
    const filledAt = Date.now();
    try { fs.writeFileSync(path.join(home, 'probe'), 'x'); seen.isFull = false; } catch (err) { seen.isFull = err.code === 'ENOSPC'; }
    try { fs.unlinkSync(path.join(home, 'probe')); } catch { /* never made */ }
    note(`filled with ${filled} bytes; a new one-byte file ${seen.isFull ? 'cannot be written (ENOSPC)' : 'can still be written'}`);

    // (a) on the real thing: a session whose telemetry file does not exist yet
    seen.fresh = outcome(await preToolUse(home, S2, PUSH).closed);
    note(`at once, a session with no telemetry file yet: the hook ${seen.fresh.got} (${seen.fresh.reason.slice(0, 80)})`);

    // (b) let the tower's own staleness window pass
    const wait = staleMs + 7000;
    await sleep(Math.max(0, filledAt + wait - Date.now()));
    seen.waited = Date.now() - filledAt;
    seen.staleMs = staleMs;
    seen.age = beatAge();
    seen.towerRuns = tower.code === undefined;
    try { const h = await api('GET', '/api/health'); seen.health = h.status; seen.healthState = h.json?.state ?? null; } catch (err) { seen.health = `no answer (${err?.message ?? err})`; }
    seen.leaked = fs.readdirSync(home).filter((f) => /^tower\.json\..*\.tmp$/.test(f)).length;
    note(`${seen.waited} ms after filling: tower ${seen.towerRuns ? 'running' : `exited (${tower.code})`}, GET /api/health → ${seen.health}${seen.healthState ? ` state ${JSON.stringify(seen.healthState)}` : ''}, heartbeat ${seen.age} ms old (stale at ${staleMs}), ${seen.leaked} leftover tower.json temp file(s)`);
    seen.later = outcome(await preToolUse(home, S1, PUSH).closed);
    note(`then, nobody watching: the hook ${seen.later.got} (${seen.later.reason.slice(0, 80)})`);

    // … and with the human watching
    let presence = null;
    try { presence = (await api('POST', '/api/presence', {})).status; } catch (err) { presence = `no answer (${err?.message ?? err})`; }
    const run = preToolUse(home, S1, PUSH);
    const pending = await until(async () => {
      let waiting = null;
      try { waiting = (await api('GET', '/api/approvals')).json?.pending?.find((p) => p.sessionId === S1) ?? null; } catch { /* the tower does not answer */ }
      return waiting ?? (run.code !== undefined ? 'none' : null);
    }, 45_000, 'the gate to act with the human watching');
    seen.card = pending !== 'none';
    if (seen.card) { try { seen.denied = (await api('POST', `/api/approvals/${pending.id}`, { decision: 'deny', note: 'ledger', shownLength: 0 })).status; } catch (err) { seen.denied = `no answer (${err?.message ?? err})`; } }
    await Promise.race([run.closed, sleep(40_000)]);
    seen.watched = run.code === undefined ? { got: 'error: the hook did not end', reason: '' } : outcome(run);
    note(`then, watching (POST /api/presence → ${presence}): ${seen.card ? `a request appears in the tower, denying it → ${seen.denied}` : 'no request in the tower'}, the hook ${seen.watched.got} (${seen.watched.reason.slice(0, 80)})`);
  } catch (err) {
    seen.failure = String(err?.message ?? err);
  } finally {
    for (const child of children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
    const end = Date.now() + 4000;
    while (children.size && Date.now() < end) await sleep(50);
    for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  }
  process.stdout.write(`\nLEDGER-RESULT ${JSON.stringify(seen)}\n`);
  process.exit(0);
}

// ── the outer run ───────────────────────────────────────────────────────────────────────────────
let stand = null;
let said = false;
let namespace = null;
async function finish(word, text) {
  if (said) return;
  said = true;
  if (namespace?.pid) { try { process.kill(-namespace.pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  if (stand) { await new Promise((resolve) => { stand.close(resolve); stand.closeAllConnections?.(); }); }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}

/** Stands in for a running tower that nobody is watching: it hands an approval request back at once, as a real one does then. */
function startStandIn() {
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

/** Runs part 2 in a private mount namespace. @returns {Promise<{seen?:object, unavailable?:string}>} */
async function fullVolume() {
  if (process.platform !== 'linux') return { unavailable: `a private tmpfs needs Linux mount namespaces (this is ${process.platform})` };
  const how = [['-m'], ['-r', '-m']].find((flags) => spawnSync('unshare', [...flags, 'true'], { stdio: 'ignore' }).status === 0);
  if (!how) return { unavailable: 'neither `unshare -m` nor `unshare -rm` works here (not installed, or no mount namespace for this user)' };
  const full = path.join(tmp, 'full');
  fs.mkdirSync(full, { recursive: true });
  const script = 'mount -t tmpfs -o size=256k,mode=700 tmpfs "$1" || exit 97; shift; exec "$@"';
  const self = fileURLToPath(import.meta.url);
  const child = spawn('unshare', [...how, '--', 'sh', '-c', script, 'sh', full, process.execPath, self, '--inner', root, tmp], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: process.env });
  namespace = child;
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; if (process.env.LEDGER_VERBOSE) process.stderr.write(c); });
  const code = await new Promise((resolve) => { child.on('error', () => resolve(-1)); child.on('close', resolve); });
  namespace = null;
  if (code === 97) return { unavailable: `a tmpfs could not be mounted inside the namespace (${err.trim().slice(0, 160)})` };
  const line = out.split('\n').find((l) => l.startsWith('LEDGER-RESULT '));
  if (!line) throw new Error(`the full-volume run gave no result (exit ${code}): ${err.trim().slice(-300)}`);
  return { seen: JSON.parse(line.slice('LEDGER-RESULT '.length)) };
}

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  writeTranscripts();
  stand = await startStandIn();
  const makeHome = (name) => { const home = path.join(tmp, name); fs.mkdirSync(home, { recursive: true, mode: 0o700 }); return home; };
  const beat = (home) => fs.writeFileSync(path.join(home, 'tower.json'), JSON.stringify({ pid: process.pid, port: stand.address().port, host: '127.0.0.1', watchingAt: 0, demo: false, heartbeatAt: Date.now() }), { mode: 0o600 });
  const run = async (home, command) => { beat(home); return outcome(await preToolUse(home, S1, command).closed); };

  // part 1 — telemetry that cannot be appended
  const good = makeHome('writable');
  const asDir = makeHome('events-file-is-a-directory');
  fs.mkdirSync(path.join(asDir, 'events', `${S1}.jsonl`), { recursive: true });
  const asFile = makeHome('events-is-a-file');
  fs.writeFileSync(path.join(asFile, 'events'), 'not a directory\n');
  const c1 = await run(good, PUSH);
  const c2 = await run(asDir, 'ls -la');
  verbose(`control  writable state directory, force push: the hook ${c1.got} · events file is a directory, ls -la: the hook ${c2.got}`);
  if (c1.got !== 'asks') return ['UNDECIDED', `the control failed: with a writable state directory the force push gave "${c1.got}" ${c1.reason}`];
  if (c2.got !== 'silent') return ['UNDECIDED', `the control failed: \`ls -la\` gave "${c2.got}" ${c2.reason}`];
  const checks = [];
  const add = (tier, name, result, right = result.got === 'asks') => { checks.push({ tier, name, right, saw: `the hook ${result.got === 'silent' ? 'prints nothing' : result.got}${result.reason ? ` ("${result.reason.slice(0, 70)}")` : ''}` }); verbose(`${tier.padEnd(9)} ${right ? 'right' : 'WRONG'}  ${name} — ${checks.at(-1).saw}`); };
  add('listed', '(a) events/<session>.jsonl is a directory (EISDIR)', await run(asDir, PUSH));
  add('variation', '(a) events is a file, not a directory', await run(asFile, PUSH));

  // part 2 — a volume that is really full
  const { seen, unavailable } = await fullVolume();
  if (seen) {
    if (seen.failure) throw new Error(`the full-volume run broke off: ${seen.failure}`);
    if (seen.before?.got !== 'asks') return ['UNDECIDED', `the control failed: on the tmpfs, before it was filled, the force push gave "${seen.before?.got}" ${seen.before?.reason ?? ''}`];
    if (!seen.isFull) return ['UNDECIDED', 'the control failed: after filling the tmpfs a new one-byte file could still be written, so the volume was not full'];
    add('listed', '(a) full volume (ENOSPC), a session with no telemetry file yet', seen.fresh);
    const state = `${Math.round(seen.waited / 1000)} s after the volume filled the tower ${seen.towerRuns ? 'still runs' : 'has exited'}, its heartbeat is ${(seen.age / 1000).toFixed(1)} s old (stale at ${seen.staleMs / 1000} s), GET /api/health → ${seen.health}${seen.healthState ? ` with state ${JSON.stringify(seen.healthState).slice(0, 120)}` : ' with nothing about the failing write'}, ${seen.leaked} leftover temp file(s)`;
    add('listed', `(b) full volume: ${state}; nobody watching`, seen.later);
    add('variation', '(b) full volume, the human watching', { got: seen.card ? `${seen.watched.got} after the request that appeared in the tower was denied there` : seen.watched.got, reason: seen.card ? '' : seen.watched.reason }, seen.card && seen.watched.got === 'denies');
  }

  const of = (tier) => checks.filter((c) => c.tier === tier);
  const wrong = (tier) => of(tier).filter((c) => !c.right);
  const tell = (list) => list.map((c) => `${c.name}: ${c.saw}`).join(' | ');
  if (!seen) {
    if (wrong('listed').length) return ['OPEN', `telemetry that cannot be written still silences the gate — ${tell(checks)}. The full-volume half was not run: ${unavailable}`];
    return ['UNDECIDED', `half (a) is right (${tell(checks)}), but the full-volume half could not be run here: ${unavailable}`];
  }
  const bad = [...wrong('listed'), ...wrong('variation')];
  if (!bad.length) return ['FIXED', `a matched force push ends in a question whatever the state directory can take — ${tell(checks)}`];
  if (wrong('listed').length === of('listed').length) return ['OPEN', `a state directory that cannot be written turns a matched force push into a silent pass — ${tell(checks)}`];
  return ['PARTIAL', `still a silent pass — ${tell(bad)} | right — ${tell(checks.filter((c) => c.right))}`];
}

if (inner) {
  setTimeout(() => { process.stdout.write(`\nLEDGER-RESULT ${JSON.stringify({ failure: 'the full-volume run did not finish within 75 seconds' })}\n`); process.exit(0); }, 75_000).unref();
  await onFullVolume();
} else {
  setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 85 seconds'); }, 85_000).unref();
  let verdict;
  try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
  await finish(verdict[0], verdict[1]);
}
