// `centaur tower` and `centaur demo`: start the index, the desk, the HTTP server and the heartbeat.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Index } from '../store/index.js';
import { State } from '../store/state.js';
import { Desk } from '../store/desk.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { createTower } from '../server/http.js';
import { startPulse, writeDemo } from '../demo/scenarios.js';

export const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const HEARTBEAT_MS = 5000;

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* no browser available */ }
}

/**
 * @param {{port?:string|number, host?:string, root?:string[], home?:string, auth?:boolean, open?:boolean, days?:string|number, demo?:boolean, quiet?:boolean}} opts
 */
export async function runTower(opts = {}) {
  const port = Number(opts.port ?? 7373);
  const host = opts.host ?? '127.0.0.1';
  let roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot()];
  let home = path.resolve(opts.home ?? centaurHome());
  let isAlive;
  let stopPulse = () => {};
  let scratch = null;

  if (opts.demo) {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-demo-'));
    roots = [path.join(scratch, 'claude')];
    home = path.join(scratch, 'home');
    isAlive = () => true;
  }
  const state = new State(home);
  const desk = new Desk({ state });
  if (opts.demo) stopPulse = startPulse(roots[0], writeDemo(roots[0], desk, state).pulse);

  const index = new Index({ roots, state, desk, recentDays: Number(opts.days ?? 30), ...(isAlive ? { isAlive, procStartOf: () => null } : {}) });
  await index.scan();
  const auth = opts.auth !== false;
  // The token is never written to disk: a process that can read your files must not be able to act as you.
  const token = crypto.randomBytes(24).toString('base64url');
  const allowHosts = host === '127.0.0.1' || host === 'localhost' ? [] : [host, os.hostname()];
  const tower = createTower({ index, state, desk, webDir: WEB_DIR, token, auth, allowHosts });

  await new Promise((resolve, reject) => {
    tower.server.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new Error(`port ${port} is in use — pick another with --port`) : err));
    tower.server.listen(port, host, resolve);
  });
  const actual = tower.server.address().port;
  const base = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actual}`;
  const url = auth ? `${base}/#token=${token}` : `${base}/`;

  index.on('error', (err) => console.error('[centaur] scan failed:', err.message));
  index.start();
  const beat = () => { try { state.writeTower({ pid: process.pid, port: actual, watchingAt: desk.watchingAt, demo: !!opts.demo }); } catch { /* state dir unavailable */ } };
  beat();
  const heartbeat = setInterval(beat, HEARTBEAT_MS);
  heartbeat.unref?.();

  if (!opts.quiet) {
    const h = index.health();
    console.log(`\n  Centaur Tower${opts.demo ? ' (demo data)' : ''}\n`);
    console.log(`  open    ${url}`);
    for (const r of h.roots) console.log(`  watch   ${r.root}${r.exists ? '' : '  (no projects directory yet)'}`);
    console.log(`  state   ${home}`);
    console.log(`  found   ${h.sessions} recent session(s), ${h.archived} archived`);
    if (auth) console.log('\n  The link carries a one-time access token for this run. It is not stored anywhere.');
    if (host !== '127.0.0.1' && host !== 'localhost') console.log('\n  ! listening beyond loopback — anyone who obtains the link can steer your sessions.');
    if (!auth) console.log('\n  ! authentication is off (--no-auth).');
    console.log('');
  }
  if (opts.open) openBrowser(url);

  const stop = async () => {
    clearInterval(heartbeat); stopPulse(); index.stop(); state.clearTower();
    await tower.close();
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  };
  return { url, base, port: actual, token, index, state, desk, tower, stop };
}
