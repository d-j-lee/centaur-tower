// `centaur tower` and `centaur demo`: start the index, the desk, the HTTP server and the heartbeat.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Index, pidAlive } from '../store/index.js';
import { State } from '../store/state.js';
import { Desk } from '../store/desk.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { createTower } from '../server/http.js';
import { startPulse, writeDemo } from '../demo/scenarios.js';

export const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const HEARTBEAT_MS = 5000;
const WILDCARDS = { '0.0.0.0': '127.0.0.1', '::': '::1' };     // "every address" → the one a local process reaches it by
const isLoopback = (address) => address === '::1' || address.startsWith('127.');
const inUrl = (address) => (address.includes(':') ? `[${address}]` : address);

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* no browser available */ }
}

/** The addresses other machines reach this one by. Link-local IPv6 is left out: a browser cannot be pointed at it. */
function outsideAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter((a) => a && !a.internal && !/^fe80:/i.test(a.address)).map((a) => a.address);
}

/**
 * Two towers on one state directory would each rewrite the other's journals and answer each
 * other's hooks, so the second one does not start. Another --home is another tower: no conflict.
 */
function refuseSecondTower(state) {
  const other = state.towerAlive();
  if (!other || other.pid === process.pid || !Number.isInteger(other.pid) || other.pid <= 0 || !pidAlive(other.pid)) return;
  throw new Error(`a tower is already running for this state directory on port ${other.port} (pid ${other.pid}) — stop it first, or give this one its own --home`);
}

/**
 * Starts a tower. Until it is listening it changes nothing a running tower relies on, and a start
 * that fails — or is stopped half-way — undoes what it began (the demo's scratch directory included).
 * @param {{port?:string|number, host?:string, allowHost?:string[], root?:string[], home?:string, auth?:boolean, open?:boolean, days?:string|number, demo?:boolean, quiet?:boolean,
 *          launch?:(url:string)=>void, onStop?:(stop:()=>Promise<void>)=>void, heartbeatMs?:number}} opts
 *   allowHost: further names a request's Host may carry (a tunnel, a proxy)
 *   launch: what `open` hands the address to, instead of the system's browser launcher
 *   onStop: called before anything is created, with the function that undoes whatever exists by the time it is called
 */
export async function runTower(opts = {}) {
  const port = Number(opts.port ?? 7373);
  // "localhost" is a name, and on Windows it resolves to ::1 first: the tower would listen where no hook looks.
  const host = !opts.host || String(opts.host).toLowerCase() === 'localhost' ? '127.0.0.1' : String(opts.host);
  let roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot()];
  let home = path.resolve(opts.home ?? centaurHome());
  let isAlive;
  let stopPulse = () => {};
  let scratch = null;
  let state = null;
  let index = null;
  let tower = null;
  let heartbeat = null;
  let announced = false;
  let stopped = false;

  const stop = async () => {
    stopped = true;
    clearInterval(heartbeat); stopPulse(); index?.stop();
    if (announced) state.clearTower();          // tower.json is only ours to remove once we wrote it
    await tower?.close();
    // A start that is stopped half-way may still have a transcript open; on Windows that can hold the directory for a moment.
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  };
  // A signal does not wait for start-up to finish: whoever handles it has the way out from the first moment.
  opts.onStop?.(stop);
  const stillWanted = () => { if (stopped) throw new Error('stopped'); };

  try {
    if (opts.demo) {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-demo-'));
      roots = [path.join(scratch, 'claude')];
      home = path.join(scratch, 'home');
      isAlive = () => true;
    }
    state = new State(home);
    refuseSecondTower(state);
    state.assertUsable();
    const desk = new Desk({ state });
    if (opts.demo) stopPulse = startPulse(roots[0], writeDemo(roots[0], desk, state).pulse);

    index = new Index({ roots, state, desk, recentDays: Number(opts.days ?? 30), ...(isAlive ? { isAlive, procStartOf: () => null } : {}) });
    await index.scan();
    stillWanted();
    const auth = opts.auth !== false;
    // The token is never written to disk: a process that can read your files must not be able to act as you.
    const token = crypto.randomBytes(24).toString('base64url');
    // Requests are answered only under a name the tower knows itself by (the defence against DNS
    // rebinding). On "every address" those are this machine's addresses; a name a tunnel or a proxy
    // adds has to be given.
    const wide = Object.hasOwn(WILDCARDS, host);
    const outside = wide ? outsideAddresses() : [];
    const allowHosts = [...(wide ? outside : [host]), ...(isLoopback(host) ? [] : [os.hostname()]), ...(opts.allowHost ?? [])];
    tower = createTower({ index, state, desk, webDir: WEB_DIR, token, auth, allowHosts });

    await new Promise((resolve, reject) => {
      tower.server.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new Error(`port ${port} is in use — pick another with --port`) : err));
      tower.server.listen(port, host, resolve);
    });
    stillWanted();
    const bound = tower.server.address();
    const actual = bound.port;
    const reach = WILDCARDS[bound.address] ?? bound.address;      // where hooks, and a browser on this machine, find it
    tower.allowHost(reach);                                       // hooks address it by this, whatever name --host gave
    const link = (address) => `http://${inUrl(address)}:${actual}${auth ? `/#token=${token}` : '/'}`;
    const base = `http://${inUrl(reach)}:${actual}`;
    const url = link(reach);

    // Listening: from here on this is the tower for this state directory, and the journals are its to write.
    desk.takeOwnership();
    index.on('error', (err) => console.error('[centaur] scan failed:', err.message));
    index.start();
    // The address goes into the record because hooks have nothing else to find the tower by.
    const beat = () => {
      try { state.writeTower({ pid: process.pid, port: actual, host: reach, watchingAt: desk.watchingAt, demo: !!opts.demo }); } catch { /* remembered by the state: /api/health shows it */ }
      desk.flushJournal();      // what the approvals journal could not take earlier is tried again
    };
    announced = true;
    beat();
    heartbeat = setInterval(beat, opts.heartbeatMs ?? HEARTBEAT_MS);
    heartbeat.unref?.();

    if (!opts.quiet) {
      const h = index.health();
      console.log(`\n  Centaur Tower${opts.demo ? ' (demo data)' : ''}\n`);
      console.log(`  open    ${url}`);
      for (const address of outside.slice(0, 4)) console.log(`  also    ${link(address)}`);
      for (const r of h.roots) console.log(`  watch   ${r.root}${r.exists ? '' : '  (no projects directory yet)'}`);
      console.log(`  state   ${home}`);
      console.log(`  found   ${h.sessions} recent session(s), ${h.archived} archived`);
      if (auth) console.log('\n  The link carries the access token for this run. The tower never writes it to disk; your browser remembers it for this address.');
      // The policy in force is not the one in the file: say so where the person starting the tower looks.
      const problems = state.configProblems();
      if (problems.length) console.log(`\n${problems.map((problem) => `  ! policy: ${problem}`).join('\n')}`);
      if (!isLoopback(reach) || wide) console.log(`\n  ! listening beyond loopback — anyone who can reach port ${actual} and has the link can read your transcripts and steer your sessions.`);
      if (!auth) console.log('\n  ! authentication is off (--no-auth).');
      console.log('');
    }
    // The launcher's arguments are in the process table for anyone to read, so it gets an address
    // that works once instead of the link itself.
    if (opts.open) (opts.launch ?? openBrowser)(`${base}${tower.openOnce()}`);
    return { url, base, port: actual, host: reach, token, index, state, desk, tower, stop };
  } catch (err) {
    const halted = stopped;
    await stop().catch(() => {});
    throw halted ? new Error('the tower was stopped while it was starting') : err;
  }
}
