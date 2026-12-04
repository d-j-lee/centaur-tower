// windows-8 — One transcript that cannot be opened (held by another process on Windows: stat() works,
// open() fails with EBUSY/EPERM) must cost that session only: the scan goes on to the other
// sessions, and `centaur tower`, `doctor` and `snapshot` still start on the first scan.
//
//   node windows-8.mjs <path-to-a-checkout>
//
// How the lock is made here: there is no Windows sharing violation on this machine, and root ignores
// file modes, so the failure is put where the kernel would put it — opening THAT file for reading
// fails with the chosen error code while stat() still answers. In this process that is a wrapper
// around fs.promises.open (the call the checkout's tail reader makes, in both trees); for the
// command-line runs it is a preload (`node -r …`) that wraps the read-opening calls of fs for
// files named in a lock directory.
//
// Two parts, both without waiting on a clock:
//   in process — the checkout's Index is driven scan by scan (`await index.scan()`), with a fixed `now`.
//   CLI        — `centaur tower|doctor|snapshot` on a tree whose first transcript is locked: each
//                either comes up / prints its result, or exits with the open error.
//
// Differences between the trees: the audited Index lets the open error reject scan(); the current
// one records it on the entry (overview row `error`, health `errors`). Rows are read the same way.
// The tower's printed link carries the token, or on trees with one-time tickets (D32) a ticket the
// script claims for it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '');
const bin = path.join(root, 'bin', 'centaur.js');
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
let tmp = null;
const children = new Set();
const done = (verdict, text) => {
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* nothing to do */ }
  console.log(`${verdict}: ${text}`);
  process.exit({ FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 }[verdict]);
};
const guard = setTimeout(() => done('UNDECIDED', 'the script did not finish within 80 seconds'), 80_000);

// ── the lock, in this process ───────────────────────────────────────────────────────────────────
const locked = new Map();                                    // absolute path → error code
const realOpen = fs.promises.open;
fs.promises.open = function open(file, ...rest) {
  const code = locked.get(path.resolve(String(file)));
  if (code) return Promise.reject(Object.assign(new Error(`${code}: resource busy or locked, open '${file}'`), { code, syscall: 'open', path: String(file) }));
  return realOpen.call(this, file, ...rest);
};

const PRELOAD = `
const fs = require('fs'); const path = require('path');
const dir = process.env.LEDGER_LOCKS;
const real = { existsSync: fs.existsSync };
const lockedError = (file) => {
  if (typeof file !== 'string' || !real.existsSync(path.join(dir, path.basename(file)))) return null;
  return Object.assign(new Error("EBUSY: resource busy or locked, open '" + file + "'"), { code: 'EBUSY', errno: -16, syscall: 'open', path: file });
};
for (const name of ['openSync', 'readFileSync']) { const f = fs[name]; fs[name] = function (file, ...rest) { const e = lockedError(file); if (e) throw e; return f.call(this, file, ...rest); }; }
for (const name of ['open', 'readFile']) {
  const f = fs[name]; fs[name] = function (file, ...rest) { const e = lockedError(file); if (e) { const cb = rest.at(-1); if (typeof cb === 'function') return process.nextTick(cb, e); throw e; } return f.call(this, file, ...rest); };
  const p = fs.promises[name]; fs.promises[name] = function (file, ...rest) { const e = lockedError(file); return e ? Promise.reject(e) : p.call(this, file, ...rest); };
}
const crs = fs.createReadStream; fs.createReadStream = function (file, ...rest) { const e = lockedError(file); if (e) throw e; return crs.call(this, file, ...rest); };
require('module').syncBuiltinESMExports();
`;

/** Runs the checkout's CLI under the preload until it exits. */
const run = (args, env) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['-r', path.join(tmp, 'preload.cjs'), bin, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('error', (e) => resolve({ code: -1, out, err: String(e) }));
  child.on('close', (code) => { children.delete(child); resolve({ code, out, err }); });
});

try {
  if (!process.argv[2] || !fs.existsSync(bin)) done('UNDECIDED', `not a checkout: ${root}`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  const { FakeSession, writeTree, encodeCwd } = await load('src/demo/fabricate.js');
  const { State } = await load('src/store/state.js');
  const { Desk } = await load('src/store/desk.js');
  const { Index } = await load('src/store/index.js');

  const CWD = '/work/proj';
  const A = '0000000a-aaaa-4bbb-8ccc-000000000000';           // sorts first: the scan meets it before the others
  const B = '0000000b-aaaa-4bbb-8ccc-000000000000';
  const C = '0000000c-aaaa-4bbb-8ccc-000000000000';
  const transcript = (claude, id) => path.join(claude, 'projects', encodeCwd(CWD), `${id}.jsonl`);
  let dirs = 0;
  /** A tree with two sessions in the middle of a turn (and, on request, a third with a subagent). */
  const makeTree = (start, withAgent = false) => {
    const claude = path.join(tmp, `claude-${++dirs}`);
    const home = path.join(tmp, `home-${dirs}`);
    fs.mkdirSync(home);
    const a = new FakeSession({ id: A, cwd: CWD, start }).prompt('task A').pending('Bash', { command: 'npm test' });
    const b = new FakeSession({ id: B, cwd: CWD, start }).prompt('task B').pending('Bash', { command: 'npm test' });
    const list = [a, b];
    let agentFile = null;
    if (withAgent) {
      const c = new FakeSession({ id: C, cwd: CWD, start }).prompt('task C').agent({ type: 'Explore', description: 'look around', running: true, build: (sub) => { sub.say('Looking.'); } });
      list.push(c);
      agentFile = path.join(claude, 'projects', encodeCwd(CWD), C, 'subagents', `agent-${c.agents[0].agentId}.jsonl`);
    }
    writeTree(claude, list);
    // What B writes later: the result of its tool call and the end of its turn.
    const before = b.records.length;
    const toolUse = b.records.at(-1).message.content.find((x) => x.type === 'tool_use');
    const r = b.base('user');
    r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUse.id, content: 'ok', is_error: false }] };
    b.records.push(r);
    b.tick(300).end('B is finished.');
    const bMore = `${b.records.slice(before).map((x) => JSON.stringify(x)).join('\n')}\n`;
    const aBefore = a.records.length;
    a.say('still going');
    const aMore = `${a.records.slice(aBefore).map((x) => JSON.stringify(x)).join('\n')}\n`;
    return { claude, home, clock: b.clock, aMore, bMore, agentFile };
  };
  /** The checkout's index on a tree, with a clock the script moves. */
  const makeIndex = (tree) => {
    const t = { now: tree.clock + 5000 };
    const now = () => t.now;
    const state = new State(tree.home, now);
    const index = new Index({ roots: [tree.claude], state, desk: new Desk({ state, clock: now }), now, isAlive: () => false, procStartOf: () => null, pidNamespace: () => null });
    return { index, t };
  };
  const scan = async (index) => { try { await index.scan(); return null; } catch (err) { return err?.code ?? err?.message ?? String(err); } };
  const stateOf = (index, id) => { const row = index.overview().sessions.find((s) => s.id === id); return row ? `${row.status.state}/${row.status.reason}` : 'not listed'; };
  const T0 = Date.parse('2026-11-30T09:00:00Z');

  // ── control: nothing locked ───────────────────────────────────────────────────────────────────
  {
    const tree = makeTree(T0);
    const { index } = makeIndex(tree);
    const failed = await scan(index);
    if (failed || stateOf(index, A).split('/')[0] !== 'working' || stateOf(index, B).split('/')[0] !== 'working') done('UNDECIDED', `control (nothing locked): scan ${failed ?? 'ok'}, A ${stateOf(index, A)}, B ${stateOf(index, B)}`);
    fs.appendFileSync(transcript(tree.claude, B), tree.bMore);
    const again = await scan(index);
    if (again || stateOf(index, B) !== 'your_turn/turn_done') done('UNDECIDED', `control (B finishes, nothing locked): scan ${again ?? 'ok'}, B ${stateOf(index, B)}`);
  }

  const wrong = [];
  const right = [];
  const judge = (ok, text) => { (ok ? right : wrong).push(text); return ok; };

  // ── 1. the first scan meets a locked transcript ───────────────────────────────────────────────
  let firstScanOk = true;
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    const tree = makeTree(T0);
    locked.set(transcript(tree.claude, A), code);
    const { index } = makeIndex(tree);
    const failed = await scan(index);
    const b = failed ? 'never read' : stateOf(index, B);
    const ok = judge(!failed && b.split('/')[0] === 'working', `first scan, A locked with ${code}: scan ${failed ? `rejects (${failed})` : 'completes'}, B ${b}`);
    if (code === 'EBUSY') firstScanOk = ok;
    locked.clear();
  }

  // ── 2. a running index: A becomes locked while B finishes its turn ─────────────────────────────
  let runningOk;
  {
    const tree = makeTree(T0);
    const { index, t } = makeIndex(tree);
    const first = await scan(index);
    if (first) done('UNDECIDED', `the unlocked first scan failed: ${first}`);
    locked.set(transcript(tree.claude, A), 'EBUSY');
    fs.appendFileSync(transcript(tree.claude, A), tree.aMore);
    fs.appendFileSync(transcript(tree.claude, B), tree.bMore);
    const failed = await scan(index);
    const b = stateOf(index, B);
    runningOk = judge(!failed && b === 'your_turn/turn_done', `running, A locked while B ends its turn: scan ${failed ? `rejects (${failed})` : 'completes'}, B ${b}`);
    // Control: once A can be opened again everything catches up, on every tree.
    locked.clear();
    t.now += 31_000;
    const after = await scan(index);
    if (after || stateOf(index, B) !== 'your_turn/turn_done') done('UNDECIDED', `control (A readable again): scan ${after ?? 'ok'}, B ${stateOf(index, B)}`);
    // … and A's own new line ("still going"), written while it was locked, is read then.
    const caughtUp = JSON.stringify(await index.detail(A)).includes('still going');
    judge(caughtUp, `A, readable again: its line written meanwhile is ${caughtUp ? 'read' : 'still missing'}`);
  }

  // ── 3. variation: a subagent's transcript is the locked file ──────────────────────────────────
  {
    const tree = makeTree(T0, true);
    locked.set(tree.agentFile, 'EBUSY');
    const { index } = makeIndex(tree);
    const failed = await scan(index);
    judge(!failed && stateOf(index, A).split('/')[0] === 'working' && stateOf(index, B).split('/')[0] === 'working' && stateOf(index, C) !== 'not listed',
      `first scan, a subagent transcript of C locked: scan ${failed ? `rejects (${failed})` : 'completes'}, A ${failed ? 'never read' : stateOf(index, A)}, B ${failed ? 'never read' : stateOf(index, B)}, C ${failed ? 'never read' : stateOf(index, C)}`);
    locked.clear();
  }

  // ── 4. the command line on a tree whose first transcript is locked ────────────────────────────
  fs.writeFileSync(path.join(tmp, 'preload.cjs'), PRELOAD);
  const locks = path.join(tmp, 'locks');
  fs.mkdirSync(locks);
  const tree = makeTree(Date.now() - 60_000);
  fs.writeFileSync(path.join(locks, `${A}.jsonl`), '');
  const env = { ...process.env, LEDGER_LOCKS: locks, CENTAUR_HOME: tree.home, CLAUDE_CONFIG_DIR: tree.claude, HOME: tmp, USERPROFILE: tmp };
  const crash = (r) => /^centaur: .*(EBUSY|EPERM|EACCES)/m.exec(r.err)?.[0] ?? null;

  const doctor = await run(['doctor', '--home', path.join(tmp, 'home-doctor'), '--root', tree.claude, '--json'], env);
  let doctorChecks = null;
  try { doctorChecks = JSON.parse(doctor.out).checks; } catch { /* it printed no report */ }
  judge(Array.isArray(doctorChecks) && !crash(doctor), `centaur doctor: ${Array.isArray(doctorChecks) ? `reports ${doctorChecks.length} checks (exit ${doctor.code})` : `no report, exit ${doctor.code} — ${crash(doctor) ?? doctor.err.trim().split('\n')[0]}`}`);

  const snapFile = path.join(tmp, 'snap.html');
  const snap = await run(['snapshot', '--home', path.join(tmp, 'home-snap'), '--root', tree.claude, '--out', snapFile], env);
  const snapOk = snap.code === 0 && fs.existsSync(snapFile) && fs.statSync(snapFile).size > 0;
  judge(snapOk, `centaur snapshot: ${snapOk ? 'writes the file' : `exit ${snap.code} — ${crash(snap) ?? snap.err.trim().split('\n')[0]}`}`);

  // The tower: it either prints its address or exits.
  let towerOut = '';
  let towerErr = '';
  let towerExit = null;
  const tower = spawn(process.execPath, ['-r', path.join(tmp, 'preload.cjs'), bin, 'tower', '--port', '0', '--home', tree.home, '--root', tree.claude], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(tower);
  tower.stdout.on('data', (d) => { towerOut += d; });
  tower.stderr.on('data', (d) => { towerErr += d; });
  tower.on('exit', (code) => { towerExit = code; });
  let url = null;
  for (let i = 0; i < 600 && towerExit === null && !url; i += 1) {
    url = /http:\/\/127\.0\.0\.1:(\d+)\/#(token|ticket)=([A-Za-z0-9_-]+)/.exec(towerOut);
    if (!url) await new Promise((r) => { setTimeout(r, 50); });
  }
  if (!url && towerExit === null) done('UNDECIDED', 'the tower neither started nor exited within 30 seconds');
  if (!url) judge(false, `centaur tower: does not start, exit ${towerExit} — ${crash({ err: towerErr }) ?? towerErr.trim().split('\n')[0]}`);
  else {
    // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
    const token = url[2] === 'token' ? url[3] : (await (await fetch(`http://127.0.0.1:${url[1]}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': url[3] } })).json()).token ?? '';
    const res = await fetch(`http://127.0.0.1:${url[1]}/api/overview`, { headers: { 'x-centaur-token': token } });
    const rows = res.ok ? (await res.json()).sessions : [];
    const b = rows.find((s) => s.id === B);
    const a = rows.find((s) => s.id === A);
    judge(!!b && b.status.state === 'working', `centaur tower: starts; B ${b ? `${b.status.state}/${b.status.reason}` : 'not listed'}; A ${a ? `listed${a.error ? ` with the error "${String(a.error).slice(0, 60)}"` : ''}` : 'not listed'}`);
  }

  if (!firstScanOk && !runningOk) done('OPEN', `one transcript that cannot be opened aborts the whole scan — ${wrong.join(' | ')}`);
  if (wrong.length) done('PARTIAL', `still wrong — ${wrong.join(' | ')}`);
  done('FIXED', `an unopenable transcript costs only its own session — ${right.join(' | ')}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
} finally {
  clearTimeout(guard);
}
