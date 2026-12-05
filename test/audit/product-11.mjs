#!/usr/bin/env node
// product-11 — a tower started on "every address" must be reachable by this machine's addresses.
//
//   node product-11.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): on a remote box somebody starts `centaur tower --host 0.0.0.0`
// to reach it from their laptop. The terminal warns that it listens beyond loopback and prints only
// http://127.0.0.1:<port>/…; a browser pointed at http://<machine-ip>:<port>/ gets a bare
// 403 {"error":"host not allowed"}. A forwarding host name (a tunnel, a proxy) is refused the same
// way and there is nothing to allow it with. Only the bare machine host name works.
//
// What the script does on any checkout: starts that checkout's tower (`bin/centaur.js tower --host
// 0.0.0.0 --port 0`) and sends it requests whose Host header is what a browser on another machine
// would send.
//   wrong:  a request addressed to one of this machine's own addresses is refused; no printed link
//           leads anywhere but 127.0.0.1; a refused host is told nothing; there is no way to allow a
//           tunnel's name
//   right:  the machine's addresses are answered, a link with one of them is printed, a refusal
//           names the host and the way to allow it, and a name given with --allow-host is answered
// Close variations: the machine's IPv6 address, the API (with the token) and a state-changing
// request with that Origin, the IPv6 wildcard `--host ::`, a name allowed with its port, and —
// behind an allowed forwarding name — a state-changing request as the page sends it through a
// plain forwarder (Origin http://<name>) and through a tunnel that terminates TLS (Origin
// https://<name>): a board that can be read but not acted on is still "refused by a forwarding name".
//
// Controls (must hold on both trees, else UNDECIDED): Host 127.0.0.1 is answered 200, the machine's
// host name is answered 200 (the audit saw that it was), and an unknown host name is refused 403 —
// the DNS-rebinding defence, which a fix must not remove.
//
// Binding. The contract of these scripts is to bind 127.0.0.1 only, and this finding is about
// `--host 0.0.0.0`. So the tower is started with a small preload (written into the scratch
// directory, loaded with `node -r`) that (1) turns a listen on 0.0.0.0 or :: into a listen on
// 127.0.0.1 while address() still reports the wildcard, so the tower takes every decision exactly
// as it does on a real wildcard socket, and (2) gives the process fixed network interfaces
// (192.0.2.10, 2001:db8::10, a link-local one) and the host name "ledger-box", so the result does
// not depend on the machine it runs on. Nothing in the checkout is changed.
//
// What differs between the trees: 0851be3 has no --allow-host and accepts unknown options silently;
// later trees refuse unknown options. The script passes --allow-host to both and, where a tree
// refuses to start with it, counts that as "no way to allow a forwarding name". Trees with one-time
// tickets (D32) print a #ticket= link instead of #token=: the script claims it for the token, and gives
// the browser a ticket minted for it at the machine's address.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
process.env.TMPDIR = tmp;                       // Chromium's scratch profile goes under the same directory
let browser = null;
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();

const IP4 = '192.0.2.10';
const IP6 = '2001:db8::10';
const HOSTNAME = 'ledger-box';
const TUNNEL = 'tower.example-proxy.dev';
const PRELOAD = `
const net = require('net'); const os = require('os');
const WILD = { '0.0.0.0': 'IPv4', '::': 'IPv6' };
const listen = net.Server.prototype.listen; const address = net.Server.prototype.address;
net.Server.prototype.listen = function (...args) {
  if (typeof args[1] === 'string') {
    if (Object.hasOwn(WILD, args[1])) { this.ledgerAsked = args[1]; args[1] = '127.0.0.1'; }
    else if (args[1] !== '127.0.0.1') throw new Error('ledger: this script binds 127.0.0.1 only, not ' + args[1]);
  } else throw new Error('ledger: listen() without an address');
  return listen.apply(this, args);
};
net.Server.prototype.address = function () {
  const a = address.call(this);
  return a && this.ledgerAsked ? { ...a, address: this.ledgerAsked, family: WILD[this.ledgerAsked] } : a;
};
os.networkInterfaces = () => ({
  lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' },
       { address: '::1', netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', family: 'IPv6', mac: '00:00:00:00:00:00', internal: true, cidr: '::1/128', scopeid: 0 }],
  eth0: [{ address: '${IP4}', netmask: '255.255.255.0', family: 'IPv4', mac: '02:00:00:00:00:01', internal: false, cidr: '${IP4}/24' },
         { address: '${IP6}', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '02:00:00:00:00:01', internal: false, cidr: '${IP6}/64', scopeid: 0 },
         { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '02:00:00:00:00:01', internal: false, cidr: 'fe80::1/64', scopeid: 2 }],
});
os.hostname = () => '${HOSTNAME}';
require('module').syncBuiltinESMExports();
`;

async function until(probe, ms, what, gap = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

/** Starts the tower under the preload. Resolves to null when it exits instead of starting. */
async function startTower(args) {
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, TMPDIR: tmp };
  const child = spawn(process.execPath, ['-r', path.join(tmp, 'preload.cjs'), path.join(root, 'bin', 'centaur.js'), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env, cwd: tmp });
  children.add(child);
  let out = ''; let err = ''; let exited = null;
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', (code) => { exited = code; children.delete(child); });
  const up = await until(() => (exited !== null ? 'exited' : /open\s+\S+/.test(out) && /found\s+\d+/.test(out) ? 'up' : null), 30_000, 'the tower to start');
  if (up === 'exited') return { started: false, code: exited, err: err.trim() };
  await sleep(200);                                     // the lines after "found" (the warning) are printed in the same tick; this only lets the pipe drain
  const open = /open\s+(\S+)/.exec(out)[1];
  const port = Number((/:(\d+)\/(?:#|$)/.exec(open) ?? [])[1]);
  if (!Number.isInteger(port) || port <= 0) throw new Error(`no port in the printed link: ${open}`);
  let token = open.includes('#token=') ? open.split('#token=')[1] : '';
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would,
  // and hands the browser a ticket of its own, minted with that token. On other trees the browser is given the token.
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(open)?.[1];
  if (!token && ticket) { const r = await ask(port, `127.0.0.1:${port}`, { method: 'POST', pathname: '/api/claim', headers: { 'x-centaur-ticket': ticket } }); try { token = JSON.parse(r.text).token ?? ''; } catch { /* no token in it */ } }
  if (!token) throw new Error(`the printed link carries no token, nor a ticket that gives one: ${open}`);
  /** What follows "#" in a link for a browser: the token, or on a ticket tree a ticket minted for that browser. */
  const fragment = async () => {
    if (!ticket) return `token=${token}`;
    const r = await ask(port, `127.0.0.1:${port}`, { method: 'POST', pathname: '/api/tickets', body: '{"kind":"page"}', headers: { 'x-centaur-token': token } });
    if (r.status !== 201) throw new Error(`minting a page ticket was answered ${r.status}: ${r.text.slice(0, 120)}`);
    return `ticket=${JSON.parse(r.text).ticket}`;
  };
  return { started: true, child, out, port, token, ticket: !!ticket, fragment };
}

const stopChild = (child) => new Promise((resolve) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
  const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
  child.once('exit', () => { clearTimeout(hard); resolve(); });
  try { child.kill('SIGTERM'); } catch { clearTimeout(hard); resolve(); }
});

async function cleanup() {
  try { await browser?.close(); } catch { /* already closed */ }
  await Promise.all([...children].map(stopChild));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/** A request to the tower's socket carrying the Host a browser elsewhere would send. */
function ask(port, hostHeader, { method = 'GET', pathname = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers: { host: hostHeader, ...headers, ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.setTimeout(20_000, () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

const printedHosts = (out) => [...out.matchAll(/https?:\/\/(\[[^\]]+\]|[^\s/:]+)(?::\d+)?/g)].map((m) => m[1].toLowerCase());

async function main() {
  fs.writeFileSync(path.join(tmp, 'preload.cjs'), PRELOAD);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  const claude = path.join(tmp, 'claude');
  writeTree(claude, [new FakeSession({ id: 'e0000001-bbbb-4000-8000-000000000001', cwd: '/work/shop-api', start: 0 }).prompt('Tidy the build script').end('Tidied.').endAt(Date.now() - 5 * 60_000)]);
  const base = ['tower', '--port', '0', '--root', claude];

  const wrong = [];                    // { main, text }
  const right = [];
  const note = (ok, main, text) => { (ok ? right : wrong).push({ main, text }); verbose(`  ${ok ? 'ok   ' : 'WRONG'} ${text}`); };

  // ── run 1: the audit's command ─────────────────────────────────────────────────────────────────
  const t1 = await startTower([...base, '--home', path.join(tmp, 'home1'), '--host', '0.0.0.0']);
  if (!t1.started) throw new Error(`the tower did not start with --host 0.0.0.0 (exit ${t1.code}): ${t1.err.slice(0, 300)}`);
  verbose(t1.out.replace(/(token|ticket)=\S+/g, '$1=<t>'));
  const p = t1.port;
  // controls
  const loop = await ask(p, `127.0.0.1:${p}`);
  if (loop.status !== 200) return ['UNDECIDED', `control failed: Host 127.0.0.1:${p} answered ${loop.status}, expected 200 on every tree`];
  const named = await ask(p, `${HOSTNAME}:${p}`);
  if (named.status !== 200) return ['UNDECIDED', `control failed: the machine's host name (Host ${HOSTNAME}:${p}) answered ${named.status}, expected 200 on every tree`];
  const stranger = await ask(p, 'evil.example');
  if (stranger.status !== 403) return ['UNDECIDED', `control failed: an unknown Host (evil.example) answered ${stranger.status}, expected 403 on every tree — the DNS-rebinding defence`];
  if (!/beyond loopback/.test(t1.out)) return ['UNDECIDED', 'control failed: the tower did not print its "listening beyond loopback" warning, so it did not take --host 0.0.0.0 as a wildcard bind'];

  // the audit's case: the machine's address
  const byIp = await ask(p, `${IP4}:${p}`);
  note(byIp.status === 200, true, `GET / with Host ${IP4}:<port> (the machine's address) -> ${byIp.status}${byIp.status === 200 ? '' : ` ${byIp.text.slice(0, 120)}`}`);
  const hosts1 = printedHosts(t1.out);
  const linked = hosts1.some((h) => h === IP4 || h === `[${IP6}]` || h === HOSTNAME);
  note(linked, true, `printed links lead to ${[...new Set(hosts1)].join(', ') || 'nothing'}${linked ? '' : ' — none that another machine can open'}`);
  // variations on the machine's addresses
  const api = await ask(p, `${IP4}:${p}`, { pathname: '/api/overview', headers: { 'x-centaur-token': t1.token } });
  note(api.status === 200, false, `GET /api/overview with the token and Host ${IP4}:<port> -> ${api.status}`);
  const post = await ask(p, `${IP4}:${p}`, { method: 'POST', pathname: '/api/presence', body: '{}', headers: { 'x-centaur-token': t1.token, origin: `http://${IP4}:${p}` } });
  note(post.status === 200, false, `POST /api/presence from the page at http://${IP4}:<port> -> ${post.status}`);
  const byIp6 = await ask(p, `[${IP6}]:${p}`);
  note(byIp6.status === 200, false, `GET / with Host [${IP6}]:<port> (the machine's IPv6 address) -> ${byIp6.status}`);
  // a forwarding name nobody allowed: refused, and told what to do
  const tunnel = await ask(p, TUNNEL);
  let message = tunnel.text;
  try { message = String(JSON.parse(tunnel.text).error ?? tunnel.text); } catch { /* not JSON: judged as it is */ }
  if (tunnel.status !== 403) return ['UNDECIDED', `control failed: a forwarding name that was not allowed (Host ${TUNNEL}) answered ${tunnel.status}, expected 403 on every tree`];
  const hinted = message.includes(TUNNEL) && /--[a-z]/.test(message);
  note(hinted, false, `a refused forwarding name is told: ${JSON.stringify(message.slice(0, 160))}${hinted ? '' : ' — neither the name nor a way to allow it'}`);

  // The same thing as a person sees it: Chromium pointed at http://<machine-ip>:<port>/#token=… (#ticket=… on a ticket tree)
  // (its resolver is told that this address is the loopback socket; the Host it sends stays the address).
  // A navigation that fails on the network is this machine's doing and decides nothing; an answer does.
  const toBrowser = await t1.fragment();          // minted here, so that a failure to mint is the harness's and is not taken for the network's
  try {
    const { chromium } = createRequire(import.meta.url)('playwright');
    browser = await chromium.launch({ args: ['--no-proxy-server', `--host-resolver-rules=MAP ${IP4} 127.0.0.1`] });
    const page = await browser.newPage();
    let response = null;
    try { response = await page.goto(`http://${IP4}:${p}/#${toBrowser}`, { timeout: 30_000 }); } catch (err) { verbose(`  (browser step not run: ${String(err.message).split('\n')[0]})`); }
    if (response) {
      let board = false;
      if (response.status() === 200) board = await page.waitForSelector('[data-session], .strip', { timeout: 30_000 }).then(() => true, () => false);
      const seen = board ? 'the board with the session on it' : JSON.stringify((await page.evaluate(() => document.body?.innerText ?? '')).trim().slice(0, 80));
      note(board, true, `Chromium at http://${IP4}:<port>/#${t1.ticket ? 'ticket' : 'token'}=… shows ${seen}`);
    }
    await browser.close(); browser = null;
  } catch (err) { verbose(`  (browser step not run: ${String(err?.message ?? err).split('\n')[0]})`); }
  await stopChild(t1.child);

  // ── run 2: allowing a tunnel's name ────────────────────────────────────────────────────────────
  const t2 = await startTower([...base, '--home', path.join(tmp, 'home2'), '--host', '0.0.0.0', '--allow-host', TUNNEL]);
  if (!t2.started) note(false, false, `--allow-host ${TUNNEL}: the tower does not start (${t2.err.split('\n')[0].slice(0, 120)})`);
  else {
    const allowed = await ask(t2.port, TUNNEL);
    note(allowed.status === 200, false, `started with --allow-host ${TUNNEL}: GET / with Host ${TUNNEL} -> ${allowed.status}`);
    const still = await ask(t2.port, 'evil.example');
    if (still.status !== 403) note(false, false, `started with --allow-host ${TUNNEL}: an unrelated Host (evil.example) is answered ${still.status} — the rebinding defence is gone`);
    // The page behind that name must be usable, not only readable: what it sends when the human does
    // something (here the "somebody is watching" beat every open page sends) carries the Origin the
    // browser saw. A plain forwarder gives http://<name>; a tunnel that terminates TLS — which is
    // what tunnels do — gives https://<name>.
    const beat = (origin) => ask(t2.port, TUNNEL, { method: 'POST', pathname: '/api/presence', body: '{}', headers: { 'x-centaur-token': t2.token, origin } });
    const plain = await beat(`http://${TUNNEL}`);
    const tls = await beat(`https://${TUNNEL}`);
    note(plain.status === 200 && tls.status === 200, false, `the page behind ${TUNNEL} sends its "watching" beat: with Origin http://${TUNNEL} -> ${plain.status}, with Origin https://${TUNNEL} (a tunnel that terminates TLS) -> ${tls.status}${tls.status === 200 ? '' : ` ${tls.text.slice(0, 60)}${allowed.status === 200 ? ' — through such a tunnel the board can be read but nothing can be done on it' : ''}`}`);
    const foreign = await beat('https://evil.example');
    if (foreign.status === 200) note(false, false, `a state-changing request with Origin https://evil.example is answered 200 — the cross-origin defence is gone`);
    await stopChild(t2.child);
  }
  // a name given the way people paste one, with its port
  const t2b = await startTower([...base, '--home', path.join(tmp, 'home2b'), '--host', '0.0.0.0', '--allow-host', 'other.example-tunnel.net:8443']);
  if (!t2b.started) note(false, false, `--allow-host other.example-tunnel.net:8443: the tower does not start (${t2b.err.split('\n')[0].slice(0, 120)})`);
  else {
    const withPort = await ask(t2b.port, 'other.example-tunnel.net:8443');
    note(withPort.status === 200, false, `started with --allow-host other.example-tunnel.net:8443: GET / with Host other.example-tunnel.net:8443 -> ${withPort.status}`);
    await stopChild(t2b.child);
  }

  // ── run 3: the IPv6 wildcard ───────────────────────────────────────────────────────────────────
  const t3 = await startTower([...base, '--home', path.join(tmp, 'home3'), '--host', '::']);
  if (!t3.started) note(false, false, `--host :: : the tower does not start (${t3.err.split('\n')[0].slice(0, 120)})`);
  else {
    const a4 = await ask(t3.port, `${IP4}:${t3.port}`);
    const a6 = await ask(t3.port, `[${IP6}]:${t3.port}`);
    note(a4.status === 200 && a6.status === 200, false, `--host :: : Host ${IP4}:<port> -> ${a4.status}, Host [${IP6}]:<port> -> ${a6.status}`);
    await stopChild(t3.child);
  }

  // ── verdict ────────────────────────────────────────────────────────────────────────────────────
  const list = (items) => items.map((x) => x.text).join(' ; ');
  if (!wrong.length) return ['FIXED', list(right)];
  if (wrong.some((w) => w.main)) return ['OPEN', list(wrong)];
  return ['PARTIAL', `the machine's address is answered and a link to it is printed, but: ${list(wrong)}`];
}

// One last line, whatever happens. Anything that escapes main(), or a run that does not end, is a
// harness failure and reads UNDECIDED — unless main() had already reached its verdict.
let verdict = null;
let ended = false;
function finish(v) {
  if (ended) return;
  ended = true;
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${v[0]}: ${v[1]}`);
  process.exit(EXIT[v[0]]);
}
const failed = (why) => ['UNDECIDED', `the harness could not run: ${String(why?.message ?? why).split('\n')[0]}`];
const bail = (why) => finish(verdict ?? failed(why));
process.on('unhandledRejection', bail);
process.on('uncaughtException', bail);
setTimeout(() => bail('not finished after 85 seconds'), 85_000).unref();
try { verdict = await main(); } catch (err) { verdict = failed(err); }
try { await cleanup(); } catch { /* best effort */ }
finish(verdict);
