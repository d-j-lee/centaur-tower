#!/usr/bin/env node
// security-5 — `centaur tower --open` must not put the access token where every local user can
// read it: the arguments of the browser launcher, which are in the process table.
//
//   node security-5.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): on a shared machine the user runs `centaur tower --open` (or
// `demo --open`). The launcher (xdg-open / open / cmd) is started with the whole link, `#token=…`
// included, so `ps -eo args` or /proc/<pid>/cmdline (mode r--r--r--) shows the token to anyone for as
// long as the launcher — or a browser it cold-started — lives. With it they can call /api as the human.
//
// What the script does on any checkout: puts a stand-in `xdg-open` (and `open`, for macOS) first on
// PATH — a process that stays alive like a browser being started, and notes its pid — then starts
// that checkout's CLI with --open four times (three `tower`, one `demo`, each on port 0 of 127.0.0.1)
// and plays the other local user: it reads the launcher's arguments from the process table
// (/proc/<pid>/cmdline, else `ps`) and tries to get the token with nothing but what it read there.
//   tower 1  the observer is quicker than the browser: it requests whatever address the arguments hold
//   tower 2  the browser (Chromium) opens the address first — the control: the user gets in, on every
//            tree — and the observer comes afterwards
//   tower 3  nobody opens the address; the observer comes 33 seconds later
//   demo     `demo --open`: the arguments only
// A token counts as obtained when it is in the arguments, or when a request for what is in the
// arguments hands it out — and it is then tried on /api/overview.
//
// What differs between the trees: 0851be3 gives the launcher the link itself (http://…/#token=…);
// later trees give it http://…/open/<nonce>, which redirects to the link once within thirty seconds;
// trees with one-time tickets (D32) launch http://…/#ticket=…, which a POST to /api/claim turns into the
// token once (and print either another ticket link or, once the launcher holds the only ticket, the bare
// address) — there the observer claims the ticket, and the script also asks whether the browser's claim
// that comes second is refused and the tower raises an alarm (the race detected).
// The script does not assume any of them: it takes whatever http address the arguments hold.
//
//   OPEN     the token is readable in the launcher's arguments
//   PARTIAL  it is not, but the observer still gets it from what the arguments hold in some of the cases above
//   FIXED    in none of them
//   UNDECIDED on Windows (the launcher there is `cmd /c start`, which this stand-in cannot replace), or
//            when the launcher was never started / the control failed
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each step to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
process.env.TMPDIR = tmp;                       // Chromium's scratch profile and `demo`'s scratch directory go under the same directory
const binDir = path.join(tmp, 'bin');
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
const launcherPids = new Set();
let browser = null;

async function until(probe, ms, what, gap = 50) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

async function cleanup() {
  try { await Promise.race([browser?.close(), sleep(5000)]); } catch { /* already gone */ }
  for (const pid of launcherPids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const child of children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  const end = Date.now() + 4000;
  while (children.size && Date.now() < end) await sleep(50);
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
}

let said = false;
async function finish(word, text) {
  if (said) return;
  said = true;
  await cleanup();
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 80 seconds'); }, 80_000).unref();
// Nothing that goes wrong in the harness may end as anything but UNDECIDED.
process.on('uncaughtException', (err) => { finish('UNDECIDED', `the harness failed: ${err?.message ?? err}`); });
process.on('unhandledRejection', (err) => { finish('UNDECIDED', `the harness failed: ${err?.message ?? err}`); });

/** Starts `centaur <command> --open` with the stand-in launcher on PATH. */
function startTower(name, command) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const args = command === 'demo' ? ['demo', '--port', '0', '--open'] : ['tower', '--port', '0', '--root', path.join(dir, 'claude'), '--home', path.join(dir, 'home'), '--open'];
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, CENTAUR_HOME: path.join(dir, 'home'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), TMPDIR: tmp, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`, LEDGER_LAUNCH_DIR: dir };
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  const t = { name, command, dir, out: '', err: '', code: undefined };
  child.stdout.on('data', (c) => { t.out += c; });
  child.stderr.on('data', (c) => { t.err += c; });
  child.on('error', () => {});
  child.on('close', (code) => { t.code = code; children.delete(child); });
  return t;
}

/** A one-time ticket claimed as the page claims it: a POST with the ticket in a header. */
async function claim(origin, ticket) {
  try {
    const res = await fetch(`${origin}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, token: typeof body.token === 'string' ? body.token : null, code: body.code ?? null };
  } catch (err) { return { status: 0, token: null, code: String(err?.message ?? err) }; }
}
const ticketIn = (address) => /#ticket=([A-Za-z0-9_-]+)/.exec(address ?? '')?.[1] ?? null;

/** The link the tower printed, and the launcher it started — as the process table shows it. */
async function launched(t) {
  const link = await until(() => {
    if (t.code !== undefined) throw new Error(`${t.name} stopped (${t.code}): ${t.err.trim().slice(0, 300)}`);
    return t.out.match(/open\s+(http:\/\/\S+)/)?.[1];
  }, 30_000, `${t.name} to print its link`);
  let token = link.match(/#token=(.+)$/)?.[1];
  // A printed ticket is the user's own: the script claims it for the token it compares against. A tree that prints
  // the address bare under --open (the launcher holds the only ticket) gives the script no token of its own: it then
  // learns the token from whoever claims the launcher's ticket, and asks whether the arguments hold a #token= at all.
  if (!token && ticketIn(link)) token = (await claim(new URL(link).origin, ticketIn(link))).token ?? undefined;
  if (!token && !/#/.test(link)) token = null;
  else if (!token) throw new Error(`${t.name} printed a link without a token, nor a ticket that gives one`);
  const note = path.join(t.dir, 'launched.json');
  const record = await until(() => { try { return JSON.parse(fs.readFileSync(note, 'utf8')); } catch { return null; } }, 20_000, `${t.name} to start the browser launcher`).catch(() => null);
  if (!record) return { link, token, origin: new URL(link).origin, started: false };
  launcherPids.add(record.pid);
  // What any local user can read: the arguments of the running launcher.
  let table = null;
  let how = '';
  try {
    table = fs.readFileSync(`/proc/${record.pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ');
    how = `/proc/<pid>/cmdline (mode ${(fs.statSync(`/proc/${record.pid}/cmdline`).mode & 0o777).toString(8)})`;
  } catch { /* no /proc here */ }
  if (!table) {
    const ps = spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(record.pid)], { encoding: 'utf8' });
    if (ps.status === 0 && ps.stdout.trim()) { table = ps.stdout.trim(); how = 'ps -o args'; }
  }
  if (!table) { table = record.argv.join(' '); how = 'the launcher\'s own argv (no process table could be read here)'; }
  const address = table.split(/\s+/).find((word) => /^https?:\/\//.test(word)) ?? null;
  return { link, token, origin: new URL(link).origin, started: true, at: record.at, table, how, address, inArgs: token ? table.includes(token) : /#token=/.test(table) };
}

/** One request for an address, without following where it points. */
async function request(address, headers = {}) {
  try {
    const res = await fetch(address, { redirect: 'manual', headers });
    const body = await res.text();
    return { status: res.status, location: res.headers.get('location') ?? '', body };
  } catch (err) { return { status: 0, location: '', body: String(err?.message ?? err) }; }
}
/** What the observer gets out of the address in the arguments: the token, if a request for it hands one out. */
async function observe(t) {
  if (!t.address) return { status: null, token: null, works: false };
  const r = await request(t.address);
  let token = `${r.location}\n${r.body}`.match(/#token=([A-Za-z0-9_-]{16,})/)?.[1] ?? null;
  // A ticket in the arguments: the observer does what the page does with it.
  if (!token && ticketIn(t.address)) { const c = await claim(t.origin, ticketIn(t.address)); r.status = c.status; token = c.token; }
  const works = token ? (await request(`${t.origin}/api/overview`, { 'x-centaur-token': token })).status === 200 : false;
  return { status: r.status, token, works };
}

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  if (process.platform === 'win32') return ['UNDECIDED', 'on Windows the launcher is `cmd /c start "" <url>`; this script replaces xdg-open/open on PATH and cannot stand in for cmd — it needs a Windows run with a process monitor'];

  // The stand-in launcher: notes its pid and arguments, then stays, as a browser being started would.
  fs.mkdirSync(binDir, { recursive: true });
  const stub = path.join(tmp, 'launcher.cjs');
  fs.writeFileSync(stub, `const fs = require('node:fs'); const path = require('node:path');
const note = path.join(process.env.LEDGER_LAUNCH_DIR, 'launched.json');
fs.writeFileSync(note + '.tmp', JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), at: Date.now() }));
fs.renameSync(note + '.tmp', note);
setTimeout(() => {}, 70000);
`);
  for (const name of ['xdg-open', 'open']) fs.writeFileSync(path.join(binDir, name), `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n`, { mode: 0o755 });

  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  const towers = {};
  for (const name of ['quick', 'after', 'unused']) {
    const s = new FakeSession({ id: 'abababab-0000-4000-8000-000000000007', cwd: '/work/ledger', start: Date.now() - 600_000, name: 'ledger' });
    s.prompt('Run the tests.').say('Running them.').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('They pass.').endAt(Date.now() - 30_000);
    writeTree(path.join(tmp, name, 'claude'), [s]);
    towers[name] = startTower(name, 'tower');
  }
  towers.demo = startTower('demo', 'demo');
  const seen = {};
  for (const [name, t] of Object.entries(towers)) {
    seen[name] = await launched(t);
    if (!seen[name].started) return ['UNDECIDED', `\`centaur ${t.command} --open\` did not start xdg-open/open from PATH on this platform (${process.platform}), so its arguments could not be read`];
    verbose(`[${name}] launcher arguments, read from ${seen[name].how}: ${seen[name].table.replace(seen[name].token ?? /#token=[A-Za-z0-9_-]+/, seen[name].token ? '<THE TOKEN>' : '#token=<THE TOKEN>').replace(/\/open\/[A-Za-z0-9_-]+/, '/open/<nonce>')} — token in them: ${seen[name].inArgs}`);
  }
  const { quick, after, unused, demo } = seen;
  if (!quick.address || !after.address) return ['UNDECIDED', `the launcher was started without an http address: ${quick.table.slice(0, 200)}`];

  const where = `read from ${quick.how}`;
  const inArgs = Object.entries(seen).filter(([, t]) => t.inArgs).map(([name]) => (name === 'demo' ? 'demo --open' : 'tower --open'));
  // An address may be good for a short time only (thirty seconds, where it is one). A request that
  // this script was too slow to make in time would say nothing, so it is not made at all.
  const inTime = (t) => Date.now() - t.at < 20_000;
  const tooSlow = ['UNDECIDED', 'this machine took more than 20 seconds to get from starting the towers to the requests, too long to play an observer who is quick'];

  // tower 1 — the observer is quicker than the browser. (Where the arguments hold the token itself there is nothing to request.)
  let first = null; let userThen = null; let demoFirst = null;
  if (!inArgs.length) {
    if (!inTime(quick) || !inTime(demo)) return tooSlow;
    first = await observe(quick);
    // The user's browser arrives second: with a ticket it claims it as the page does.
    userThen = ticketIn(quick.address) ? await claim(quick.origin, ticketIn(quick.address)) : await request(quick.address);
    verbose(`[quick] the observer requests the address first: ${first.status}, token handed out: ${!!first.token}, works on /api: ${first.works}; the user's browser then gets ${userThen.status}`);
    demoFirst = await observe(demo);
    verbose(`[demo] demo --open: the observer requests the address first: ${demoFirst.status}, token handed out: ${!!demoFirst.token}`);
  }

  // tower 2 — the control: the browser opens what the launcher was given, and the user is in.
  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  if (!inTime(after)) return tooSlow;
  await page.goto(after.address);
  const stored = await page.waitForFunction(() => localStorage.getItem('centaur.token'), null, { timeout: 20_000 }).then((h) => h.jsonValue()).catch(() => null);
  const board = stored ? (await request(`${after.origin}/api/overview`, { 'x-centaur-token': stored })).status : 0;
  if ((after.token && stored !== after.token) || board !== 200) return ['UNDECIDED', `the control failed: a browser opening the launcher's address did not end up with the tower's token (stored ${stored ? 'another value' : 'nothing'}, /api/overview ${board})`];
  verbose(`[after] the browser opened the address and holds the token; its address bar: ${(await page.evaluate(() => location.href)).replace(/:\d+/, ':<port>')}`);

  if (inArgs.length) {
    const works = (await request(`${quick.origin}/api/overview`, { 'x-centaur-token': quick.token })).status;
    return ['OPEN', `the launcher's arguments hold the token itself (${[...new Set(inArgs)].join(' and ')}; ${where}): "xdg-open http://127.0.0.1:<port>/#token=<the live token>"; used as x-centaur-token it gets /api/overview ${works}; the launcher was still running when read`];
  }

  // tower 2 — the observer comes after the browser.
  const second = await observe(after);
  verbose(`[after] the observer requests the address after the browser used it: ${second.status}, token handed out: ${!!second.token}`);
  // tower 3 — nobody opened the address; the observer comes 33 seconds after the launcher started.
  const wait = unused.at + 33_000 - Date.now();
  if (wait > 0) await sleep(wait);
  const third = await observe(unused);
  verbose(`[unused] the observer requests the never-opened address after ${Math.round((Date.now() - unused.at) / 1000)} s: ${third.status}, token handed out: ${!!third.token}`);

  // A request that got no answer at all says nothing about what the address would have handed out.
  const silent = Object.entries({ 'the quick observer': first, 'the observer after the browser': second, 'the observer after 33 s': third, 'the demo observer': demoFirst }).filter(([, r]) => !r.status).map(([who]) => who);
  if (silent.length) return ['UNDECIDED', `no answer from the tower for ${silent.join(', ')}`];

  const shape = (quick.address ?? '').replace(/\d{2,5}(?=\/)/, '<port>').replace(/\/open\/[A-Za-z0-9_-]+/, '/open/<one-time address>').replace(/#ticket=[A-Za-z0-9_-]+/, '#ticket=<one-time ticket>');
  const handed = ticketIn(quick.address) ? 'claims the ticket and is handed the live token' : 'redirected to the link with the live token';
  const facts = `the launcher's arguments (${where}) hold ${shape}, not the token — for tower --open and demo --open alike. An observer who requests that address before the browser does: ${first.status}${first.token ? `, ${handed}${first.works ? ', which then gets /api/overview 200' : ''}; the user's browser, arriving second, gets ${userThen.status}` : ', no token'}. After the browser used it: ${second.status}${second.token ? ', token handed out' : ', no token'}. Never opened, 33 s later: ${third.status}${third.token ? ', token handed out' : ', no token'}. demo --open, requested first: ${demoFirst.status}${demoFirst.token ? ', token handed out' : ', no token'}`;
  const still = [];
  if (first.token) still.push('an observer who requests the address in the arguments before the browser does is handed the token');
  if (demoFirst.token && !first.token) still.push('demo --open: the address in the arguments hands out the token');
  if (second.token) still.push('the address still hands out the token after the browser used it');
  if (third.token) still.push('a never-opened address still hands out the token after 33 s');
  if (!still.length) return ['FIXED', `nothing in the launcher's arguments leads to the token. ${facts}`];
  if (ticketIn(quick.address) && first.token) {
    // The race is not closed on a ticket tree; what changed is that the loser is told. Ask the tower what it saw.
    const res = await fetch(`${quick.origin}/api/clients`, { headers: { 'x-centaur-token': quick.token ?? first.token } }).catch(() => null);
    const alarms = res?.ok ? (await res.json()).alarms ?? [] : [];
    const alarm = alarms.find((a) => a.what === 'ticket_used');
    const detected = userThen.status === 410 && userThen.code === 'ticket_used' && !!alarm;
    return ['PARTIAL', `still: ${still.join('; ')} — ${detected ? `but detected: the browser's claim that came second was refused (410 ticket_used) and the tower raised an alarm naming both peers (first "${alarm.first?.peer}", again "${alarm.again?.peer}")` : `and not detected (the browser's second claim got ${userThen.status} ${userThen.code ?? ''}; alarms: ${alarms.map((a) => a.what).join(', ') || 'none'})`}. ${facts}`];
  }
  return ['PARTIAL', `still: ${still.join('; ')}. ${facts}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
await finish(verdict[0], verdict[1]);
