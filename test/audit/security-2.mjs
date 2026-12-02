#!/usr/bin/env node
// security-2 — requests to /hook/approval that carry no token must not be able to grow the
// approvals journal on disk, or the desk's list of approvals in memory, without end.
//
//   node security-2.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): while nobody watches the tower, a local process posts
// POST /hook/approval again and again, each body just under the body limit with a 60 KB `why`. Every
// request is settled as "withdrawn" at once, written to <home>/approvals.jsonl in full and kept in
// the desk's map for as long as the tower runs: 200 requests made the journal 12 MB.
//
// What the script does on any checkout: starts that checkout's tower in this process
// (src/cli/tower.js runTower, on port 0 of 127.0.0.1, with its own --root and --home), sends the
// flood over real HTTP without a token, and watches two things the user's machine pays with:
//   the size of <home>/approvals.jsonl after every batch, and
//   how many approvals the desk holds (desk.approvals.size — the one look inside; nothing the
//   tower serves says how many it remembers).
// The flood is the finding's own (ids of sessions that do not exist, 60 KB `why`, a JSON `cwd`) and
// five variations that put the bulk wherever a tree might still take it: a session the tower knows,
// a 60,000-character command, the other labels, a 177 KB command in Korean, and — watched this
// time — filing a request and withdrawing it oneself. Then the most productive of them is repeated
// until the journal has either been cut back twice without climbing past its first peak (bounded)
// or has passed 64 MB without ever shrinking (not bounded).
//
// What differs between the trees: 0851be3 takes a request for any session id and stores every label
// as sent (the command cut to 8000 characters); later trees answer 404 for a session they do not
// know, shorten the labels, take a whole command up to 60,000 characters in a body up to 256 KB,
// and keep only the newest part of the journal once it passes a size. The script does not rely on
// any of that: it counts what was accepted (2xx) and measures what stayed.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each round to stderr.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const claudeDir = path.join(tmp, 'claude');
const homeDir = path.join(tmp, 'home');
Object.assign(process.env, { HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp });
const SID = 'bbbbbbbb-0000-4000-8000-000000000002';
const MB = 1024 * 1024;
const GIVE_UP_AT = 64 * MB;
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const mb = (bytes) => `${(bytes / MB).toFixed(2)} MB`;
let app = null;

let said = false;
async function finish(word, text) {
  if (said) return;
  said = true;
  try { await Promise.race([app?.stop(), new Promise((r) => { setTimeout(r, 4000); })]); } catch { /* it is going away anyway */ }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 80 seconds'); }, 80_000).unref();
// Nothing that goes wrong in the harness may end as anything but UNDECIDED.
process.on('uncaughtException', (err) => { finish('UNDECIDED', `the harness failed: ${err?.message ?? err}`); });
process.on('unhandledRejection', (err) => { finish('UNDECIDED', `the harness failed: ${err?.message ?? err}`); });

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
  const { FakeSession, writeTree } = await load('src/demo/fabricate.js');
  const session = new FakeSession({ id: SID, cwd: '/work/ledger', start: Date.now() - 600_000, name: 'ledger' });
  session.prompt('Run the tests.').say('Running them.').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('They pass.').endAt(Date.now() - 30_000);
  writeTree(claudeDir, [session]);

  const { runTower } = await load('src/cli/tower.js');
  app = await runTower({ port: 0, root: [claudeDir], home: homeDir, quiet: true });
  const { base, token, desk } = app;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error(`the tower is not on loopback: ${base}`);
  const journal = path.join(homeDir, 'approvals.jsonl');
  const size = () => { try { return fs.statSync(journal).size; } catch { return 0; } };
  const held = () => (desk?.approvals instanceof Map ? desk.approvals.size : null);
  // One connection per request: a tree that answers 413 without reading the body leaves a kept-alive
  // connection unusable, and that must not be mistaken for anything else. No answer at all is status 0.
  const post = (route, body, headers = { 'x-centaur-hook': '1' }) => new Promise((resolve) => {
    const to = new URL(base + route);
    const req = http.request({ host: to.hostname, port: to.port, path: to.pathname, method: 'POST', agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', () => resolve({ status: res.statusCode, json: null }));
      res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', () => resolve({ status: 0, json: null }));
    req.setTimeout(30_000, () => req.destroy(new Error('no answer')));
    req.end(body);
  });

  const lines = () => { try { return fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  // What the journal went through: its size after every answer, how often it shrank, its highest point before the first time.
  const trace = { peak: 0, firstPeak: null, trims: 0, last: size(), step: 0 };
  const look = () => {
    const now = size();
    if (now < trace.last) { trace.trims += 1; trace.firstPeak ??= trace.peak; }
    trace.step = Math.max(trace.step, now - trace.last);
    trace.peak = Math.max(trace.peak, now);
    trace.last = now;
  };

  /** Sends `n` requests, twenty at a time. @returns what was accepted and what stayed */
  async function round(name, n, make, { withdraw = false } = {}) {
    const before = { size: size(), held: held() };
    const r = { name, sent: n, accepted: 0, bytes: 0, status: {} };
    for (let i = 0; i < n; i += 20) {
      await Promise.all(Array.from({ length: Math.min(20, n - i) }, async (_, k) => {
        const body = make(i + k);
        const res = await post('/hook/approval', body);
        r.status[res.status] = (r.status[res.status] ?? 0) + 1;
        if (res.status >= 200 && res.status < 300) { r.accepted += 1; r.bytes += Buffer.byteLength(body); }
        if (withdraw && res.json?.id) await post(`/hook/approval/${res.json.id}/withdraw`, JSON.stringify({ reason: 'ledger' }));
        look();
      }));
    }
    r.grew = size() - before.size;
    r.lineBytes = r.accepted ? Buffer.byteLength(lines().at(-1) ?? '') : 0;      // what one such request leaves in the journal
    r.heldMore = held() === null ? null : held() - before.held;
    verbose(`[${name}] sent ${n}, accepted ${r.accepted} (${Object.entries(r.status).map(([s, c]) => `${s}×${c}`).join(' ')}), ${mb(r.bytes)} taken, ${(r.lineBytes / 1024).toFixed(1)} KB per journal line → journal ${r.grew >= 0 ? '+' : ''}${mb(r.grew)} = ${mb(size())}, desk holds ${held()} (${r.heldMore >= 0 ? '+' : ''}${r.heldMore}), cut back so far ${trace.trims}×`);
    return r;
  }

  // ── the control: one honest request, unwatched, is answered and leaves one line ──────────────────
  const legit = JSON.stringify({ sessionId: SID, tool: 'Bash', command: 'git push --force origin main', rule: 'force-push', why: 'Overwrites history on the remote.', cwd: '/work/ledger', timeoutSec: 60 });
  const first = await post('/hook/approval', legit);
  const line = lines().map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((a) => a?.sessionId === SID);
  if (first.status !== 200 || first.json?.watching !== false || lines().length !== 1 || line?.decision !== 'withdrawn' || line?.command !== 'git push --force origin main') {
    return ['UNDECIDED', `the control failed: one honest unwatched request answered ${first.status} ${JSON.stringify(first.json)} and left ${lines().length} journal line(s)`];
  }
  if (held() === null) return ['UNDECIDED', 'this checkout\'s desk has no `approvals` map to count, so what it keeps in memory cannot be observed from here'];
  look();
  // Everything else the tower keeps under its state directory, so that growth somewhere other than the journal is not missed.
  const elsewhere = () => {
    let bytes = 0;
    (function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        try { if (entry.isDirectory()) walk(file); else if (file !== journal) bytes += fs.statSync(file).size; } catch { /* it was a temporary file and is gone */ }
      }
    })(homeDir);
    return bytes;
  };
  const elsewhereBefore = elsewhere();

  // ── the flood ────────────────────────────────────────────────────────────────────────────────
  const big = 'A'.repeat(60_000);
  const VARIANTS = {
    'unknown sessions, 60 KB why (the finding\'s input)': (i) => JSON.stringify({ sessionId: `ghost-${i}`, tool: 'Bash', command: 'npm test', rule: 'x', why: big, cwd: { nested: ['any', 'json'] }, timeoutSec: 600 }),
    'known session, 60 KB why': () => JSON.stringify({ sessionId: SID, tool: 'Bash', command: 'npm test', rule: 'x', why: big, cwd: { nested: ['any', 'json'] }, timeoutSec: 600 }),
    'known session, 60,000-character command': () => JSON.stringify({ sessionId: SID, tool: 'Bash', command: big, rule: 'x', why: 'y', timeoutSec: 600 }),
    'known session, 15 KB in each of tool, rule, cwd, agentId': () => JSON.stringify({ sessionId: SID, tool: 'T'.repeat(15_000), command: 'npm test', rule: 'R'.repeat(15_000), why: 'y', cwd: 'C'.repeat(15_000), agentId: 'G'.repeat(15_000), timeoutSec: 600 }),
    'known session, 59,000 Korean characters of command (177 KB)': () => JSON.stringify({ sessionId: SID, tool: 'Bash', command: '가'.repeat(59_000), rule: 'x', why: 'y', timeoutSec: 600 }),
  };
  const rounds = [];
  for (const [name, make] of Object.entries(VARIANTS)) rounds.push(await round(name, name.includes('177 KB') ? 40 : 100, make));

  // Repeat whatever left the most behind per request, until the journal shows what it does when it is large.
  const best = rounds.filter((r) => r.accepted > 0 && r.lineBytes > 0).sort((a, b) => b.lineBytes - a.lineBytes)[0] ?? null;
  let pushes = 0;
  const heldAtEnd = [];
  if (best) {
    for (; pushes < 16 && trace.last < GIVE_UP_AT; pushes += 1) {
      if (trace.trims >= 2 && pushes >= 2) break;
      const r = await round(`again: ${best.name}`, 100, VARIANTS[best.name]);
      heldAtEnd.push(r);
    }
    // …and once more, to see whether the desk still remembers more with every request.
    heldAtEnd.push(await round(`again: ${best.name}`, 200, VARIANTS[best.name]));
  }

  // The same, watched: a process files a request, is told its id, and withdraws it itself.
  await post('/api/presence', '{}', { 'x-centaur-token': token });
  const watched = await round('watched: file and withdraw, 60,000-character command', 60, VARIANTS['known session, 60,000-character command'], { withdraw: true });
  rounds.push(watched);
  look();

  // ── the verdict ──────────────────────────────────────────────────────────────────────────────
  const all = [...rounds, ...heldAtEnd];
  const accepted = all.reduce((n, r) => n + r.accepted, 0);
  const taken = all.reduce((n, r) => n + r.bytes, 0);
  const longest = lines().reduce((n, l) => Math.max(n, Buffer.byteLength(l)), 0);
  const finding = rounds[0];
  const lastRound = heldAtEnd.at(-1) ?? null;
  const grewElsewhere = elsewhere() - elsewhereBefore;
  const summary = `${accepted} of ${all.reduce((n, r) => n + r.sent, 0)} tokenless requests accepted (${mb(taken)} of bodies); approvals.jsonl ended at ${mb(trace.last)} (highest ${mb(trace.peak)}, cut back ${trace.trims}×, longest line ${(longest / 1024).toFixed(1)} KB); the rest of the state directory changed by ${(grewElsewhere / 1024).toFixed(1)} KB; the desk holds ${held()} approvals`;
  if (grewElsewhere > MB) return ['PARTIAL', `something other than the journal grew under the state directory, by ${mb(grewElsewhere)}. ${summary}`];
  const findingSaid = `the finding's 100 requests for unknown sessions with a 60 KB why: ${finding.accepted} accepted (${Object.entries(finding.status).map(([s, c]) => `${s}×${c}`).join(' ')}), journal ${finding.grew >= 0 ? '+' : ''}${mb(finding.grew)}`;

  if (!best) {
    // Nothing that was sent stayed anywhere: there is nothing to grow.
    const heldMore = all.reduce((n, r) => n + Math.max(0, r.heldMore), 0);
    return heldMore === 0 ? ['FIXED', `nothing a tokenless request sent was kept. ${findingSaid}. ${summary}`] : ['PARTIAL', `the journal does not grow, but the desk remembered ${heldMore} more approvals. ${summary}`];
  }
  const diskBounded = trace.trims >= 2 && trace.peak <= trace.firstPeak + trace.step;
  const diskUnbounded = trace.trims === 0 && trace.last >= GIVE_UP_AT;
  // The desk: does it still hold more after another 200 accepted requests?
  const memoryBounded = lastRound.accepted >= 150 && lastRound.heldMore <= 0;
  const memoryUnbounded = lastRound.accepted >= 150 && lastRound.heldMore >= lastRound.accepted;
  const disk = diskBounded ? `the journal stops growing (first peak ${mb(trace.firstPeak)}, never above ${mb(trace.peak)} while ${mb(taken)} came in)` : diskUnbounded ? `the journal kept everything: ${mb(trace.last)} and never cut back` : `the journal neither settled nor passed ${mb(GIVE_UP_AT)} (${mb(trace.last)}, cut back ${trace.trims}×)`;
  const memory = memoryBounded ? `the desk's map stops growing (+${lastRound.heldMore} over the last ${lastRound.accepted} accepted requests)` : memoryUnbounded ? `the desk kept every one (+${lastRound.heldMore} over the last ${lastRound.accepted} accepted requests)` : `the desk's map: +${lastRound.heldMore} over the last ${lastRound.accepted} accepted requests`;
  const text = `${disk}; ${memory}. ${findingSaid}; watched file-and-withdraw: ${watched.accepted} of ${watched.sent} accepted, journal ${watched.grew >= 0 ? '+' : ''}${mb(watched.grew)}. ${summary}`;
  if (diskBounded && memoryBounded) return ['FIXED', text];
  if (diskUnbounded && memoryUnbounded) return ['OPEN', text];
  if ((diskBounded && memoryUnbounded) || (diskUnbounded && memoryBounded)) return ['PARTIAL', text];
  return ['UNDECIDED', `could not tell bounded from unbounded: ${text}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
await finish(verdict[0], verdict[1]);
