#!/usr/bin/env node
// What Windows' TCP table holds while the e2e suite runs: CI evidence for the Windows e2e attempts that failed with
// ERR_NO_BUFFER_SPACE (Winsock's WSAENOBUFS, which connect() returns when no local port can be had, and which a lack of
// buffers, nonpaged pool, also gives). Used by the e2e job on Windows only (.github/workflows/ci.yml); it decides
// nothing and opens no socket of its own.
//
//   node scripts/sockets.js before <dir>   the dynamic and excluded port ranges and the nonpaged pool, then a sampler
//                                          in the background
//   node scripts/sockets.js after <dir>    stops the sampler, the ranges and the pool again, and the peaks it saw
//   node scripts/sockets.js probe <file>   the verdict on what scripts/random-port-probe.ps1 wrote (any platform)
//
// The sampler reads `netstat -anoq` (-q adds BOUND: ports held without a connection) every two seconds, and the
// nonpaged pool every ten, until <dir>/stop appears or 25 minutes pass, and keeps the largest count of each state, of
// the dynamic ports held and of the pool, with when.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EVERY_MS = 2000;
const LIMIT_MS = 25 * 60_000;      // below the e2e job's 30 minutes: a sampler nobody stops ends with the job anyway
const WAIT_MS = 20_000;            // how long `after` waits for the sampler to write its last sample
const POOL_EVERY_MS = 10_000;      // typeperf takes about a second, so the pool is read less often than the table
const NAME_EVERY_MS = 5000;        // tasklist at most this often; the names it gave carry to later peaks
const mb = (bytes) => (bytes / 1048576).toFixed(1);

/** The TCP lines of `netstat -ano[q]`: family, local and remote port, state, owning process. */
export function parseNetstat(text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*TCP\s+(\S+)\s+(\S+)\s+([A-Z_0-9]+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    const port = (addr) => Number(/:(\d+)$/.exec(addr)?.[1] ?? NaN);
    rows.push({ family: m[1].startsWith('[') ? 6 : 4, local: port(m[1]), remote: port(m[2]), state: m[3], pid: Number(m[4]) });
  }
  return rows;
}

/** `netsh int ipv4 show dynamicport tcp`: { start, count }, or null when it says something else. */
export function parseDynamicRange(text) {
  const start = /Start Port\s*:\s*(\d+)/i.exec(text)?.[1];
  const count = /Number of Ports\s*:\s*(\d+)/i.exec(text)?.[1];
  return start && count ? { start: Number(start), count: Number(count) } : null;
}

/** `typeperf "\\Memory\\Pool Nonpaged Bytes" -sc 1`: the bytes on its one CSV line of values, or null. */
export function parseTypeperf(text) {
  const m = /^"[^"]*","\s*(\d+(?:\.\d+)?)\s*"\s*$/m.exec(String(text));
  return m ? Math.round(Number(m[1])) : null;
}

/** `netsh int ipv4 show excludedportrange protocol=tcp`: [start, end] pairs (a trailing * marks an administered one). */
export function parseExcluded(text) {
  return [...String(text).matchAll(/^\s*(\d+)\s+(\d+)\s*\*?\s*$/gm)].map((m) => [Number(m[1]), Number(m[2])]);
}

/** How many ports of the dynamic range the excluded ranges take (overlaps once), and how many are left to hand out. */
export function usablePorts(range, excluded) {
  if (!range) return null;
  const start = range.start;
  const end = range.start + range.count - 1;
  const taken = new Set();
  for (const [a, b] of excluded) for (let p = Math.max(a, start); p <= Math.min(b, end); p += 1) taken.add(p);
  return { start, end, count: range.count, excluded: taken.size, usable: range.count - taken.size };
}

/**
 * One table, summed: connections by state; the distinct local ports inside the dynamic range, by family (a listener and
 * the server-side TIME_WAITs on its port hold one port); and per process, its entries that are not TIME_WAIT.
 */
export function summarize(rows, range) {
  const states = {};
  const ports = { 4: new Set(), 6: new Set() };
  const byPid = {};
  const inRange = (p) => !range || (p >= range.start && p < range.start + range.count);
  for (const r of rows) {
    states[r.state] = (states[r.state] ?? 0) + 1;
    if (inRange(r.local)) ports[r.family].add(r.local);
    if (r.state !== 'TIME_WAIT') byPid[r.pid] = (byPid[r.pid] ?? 0) + 1;
  }
  return { states, ports: { v4: ports[4].size, v6: ports[6].size }, byPid };
}

/** The largest of each count over a run, with when it was seen (seconds after the first sample). */
export class Peaks {
  constructor(startMs) { this.start = startMs; this.samples = 0; this.last = startMs; this.max = {}; this.slowestMs = 0; this.atPortsPeak = null; this.pool = null; this.errors = []; }

  add(t, summary, tookMs = 0) {
    this.samples += 1;
    this.last = t;
    this.slowestMs = Math.max(this.slowestMs, tookMs);
    const atSec = Math.round((t - this.start) / 1000);
    const keep = (key, n) => { if (n > (this.max[key]?.n ?? -1)) this.max[key] = { n, atSec }; };
    for (const [state, n] of Object.entries(summary.states)) keep(state, n);
    const before = this.max['ports v4']?.n ?? -1;
    keep('ports v4', summary.ports.v4);
    keep('ports v6', summary.ports.v6);
    if (summary.ports.v4 > before) {
      const top = Object.entries(summary.byPid).sort((a, b) => b[1] - a[1]).slice(0, 8);
      this.atPortsPeak = { atSec, byPid: Object.fromEntries(top) };
    }
  }

  /** The nonpaged pool, in bytes: its first, largest and last reading. */
  addPool(t, bytes) {
    const at = { n: bytes, atSec: Math.round((t - this.start) / 1000) };
    if (!this.pool) this.pool = { first: at, max: at, last: at };
    else { if (bytes > this.pool.max.n) this.pool.max = at; this.pool.last = at; }
  }

  error(message) { if (this.errors.length < 5 && !this.errors.includes(message)) this.errors.push(message); }

  toJSON() {
    return { samples: this.samples, spanSec: Math.round((this.last - this.start) / 1000), slowestMs: Math.round(this.slowestMs), max: this.max, atPortsPeak: this.atPortsPeak, pool: this.pool, errors: this.errors };
  }
}

/**
 * Reads the table every `every` ms, and the nonpaged pool (`pool`, when given) every `poolEvery` ms, until <dir>/stop
 * exists or `limitMs` passes; peak.json is rewritten after each sample (so whatever ends this process leaves the peaks
 * so far), samples.tsv gains a line, done.json says why it ended.
 */
export async function sample({ dir, every = EVERY_MS, limitMs = LIMIT_MS, range, table, names = () => ({}), pool = null, poolEvery = POOL_EVERY_MS, now = Date.now, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }) }) {
  fs.mkdirSync(dir, { recursive: true });
  const start = now();
  const peaks = new Peaks(start);
  const tsv = path.join(dir, 'samples.tsv');
  fs.writeFileSync(tsv, 'sec\tTIME_WAIT\tESTABLISHED\tBOUND\tLISTENING\tother\tports_v4\tports_v6\tread_ms\tpool_mb\n');
  let known = {};                  // pid → name, every name tasklist has given so far (a later read wins)
  let namedAt = -Infinity;
  let pooledAt = -Infinity;
  let why;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'stop'))) { why = 'stopped'; break; }
    if (now() - start >= limitMs) { why = 'limit'; break; }
    const t = now();
    let poolBytes = null;
    if (pool && t - pooledAt >= poolEvery) {
      pooledAt = t;
      try {
        poolBytes = pool();
        if (Number.isFinite(poolBytes)) peaks.addPool(t, poolBytes);
        else { poolBytes = null; peaks.error('the nonpaged pool gave no value'); }
      } catch (err) {
        peaks.error(`nonpaged pool: ${String(err?.message ?? err)}`);
      }
    }
    try {
      const reading = now();       // the table's own read time, without the pool's
      const s = summarize(parseNetstat(table()), range);
      const took = now() - reading;
      const before = peaks.atPortsPeak;
      peaks.add(t, s, took);
      // Whose ports they were, by name, while those processes still run: tasklist when the peak has a process not named
      // yet (at most every 5 s), and the names already read for the rest, so a later peak in a ramp keeps them.
      if (peaks.atPortsPeak !== before) {
        const pids = Object.keys(peaks.atPortsPeak.byPid);
        if (pids.some((pid) => !known[pid]) && t - namedAt >= NAME_EVERY_MS) {
          namedAt = t;
          try { known = { ...known, ...names() }; } catch { /* names are a courtesy */ }
        }
        const named = pids.filter((pid) => known[pid]);
        if (named.length) peaks.atPortsPeak.names = Object.fromEntries(named.map((pid) => [pid, known[pid]]));
      }
      const { TIME_WAIT = 0, ESTABLISHED = 0, BOUND = 0, LISTENING = 0, ...rest } = s.states;
      const other = Object.values(rest).reduce((a, b) => a + b, 0);
      fs.appendFileSync(tsv, `${Math.round((t - start) / 1000)}\t${TIME_WAIT}\t${ESTABLISHED}\t${BOUND}\t${LISTENING}\t${other}\t${s.ports.v4}\t${s.ports.v6}\t${Math.round(took)}\t${poolBytes == null ? '' : mb(poolBytes)}\n`);
    } catch (err) {
      peaks.error(String(err?.message ?? err));
    }
    fs.writeFileSync(path.join(dir, 'peak.json'), JSON.stringify({ ...peaks.toJSON(), range }));
    await sleep(every);
  }
  fs.writeFileSync(path.join(dir, 'done.json'), JSON.stringify({ why, at: now() }));
}

/** The peaks against the ports there were to hand out. `peak` is peak.json (null when the sampler left none). */
export function report(peak, usable, done) {
  if (!peak) return 'the sampler left no peaks: it did not run, or did not outlive the step that started it';
  const lines = [`socket table during the e2e step: ${peak.samples} samples over ${peak.spanSec} s (slowest read ${peak.slowestMs} ms)`];
  const states = Object.entries(peak.max).filter(([k]) => !k.startsWith('ports ')).sort((a, b) => b[1].n - a[1].n);
  lines.push(`  ${'state'.padEnd(12)} ${'peak'.padStart(6)}  at (s)`);
  for (const [state, { n, atSec }] of states) lines.push(`  ${state.padEnd(12)} ${String(n).padStart(6)}  ${atSec}`);
  const v4 = peak.max['ports v4'];
  const v6 = peak.max['ports v6'];
  const of = usable ? ` of ${usable.usable} that could be handed out (${usable.count} in the range, ${usable.excluded} excluded)` : ' (the range could not be read)';
  lines.push(`dynamic ports held at most: ${v4?.n ?? '?'} (IPv4)${of}, at ${v4?.atSec ?? '?'} s; IPv6: ${v6?.n ?? '?'}`);
  if (peak.atPortsPeak) {
    const who = Object.entries(peak.atPortsPeak.byPid).map(([pid, n]) => `${peak.atPortsPeak.names?.[pid] ?? 'pid'} ${pid}: ${n}`).join(', ');
    lines.push(`entries other than TIME_WAIT at that moment, by process: ${who || 'none'}`);
  }
  const pool = peak.pool;
  lines.push(pool ? `nonpaged pool during the e2e step: first ${mb(pool.first.n)} MB, peak ${mb(pool.max.n)} MB at ${pool.max.atSec} s, last ${mb(pool.last.n)} MB` : 'nonpaged pool during the e2e step: not read');
  if (peak.errors?.length) lines.push(`reads that failed: ${peak.errors.join(' | ')}`);
  lines.push(done ? `the sampler ended: ${done.why}` : `the sampler had not ended within ${WAIT_MS / 1000} s of being told to stop`);
  return lines.join('\n');
}

// ── The random-port probe's verdict ────────────────────────────────────────────────────────────────────────────────
//
// scripts/random-port-probe.ps1 makes loopback connects in two arms, in turn: with SO_RANDOMIZE_PORT, as Chromium sets
// it before each connect on this Windows, and without it (the control). It writes each arm's connects and failures by
// Winsock error. The verdict comes from these rules, taken in this order, and from nothing else:
//   1. the control arm failed twice or more: ports or buffers (nonpaged pool) ran out, which says nothing about H4
//      (read the port ranges, the sampler's peaks and the pool);
//   2. the random arm failed 5 times or more, the one-sided Fisher exact p that it fails more than the control is below
//      0.01, the control failed at most once, and 5 or more of the random arm's failures were WSAENOBUFS (10055), the
//      e2e's error: H4 supported;
//   3. as 2, with fewer than 5 WSAENOBUFS: random ports fail more, but not with the e2e's error;
//   4. no failure in either arm: this does not refute H4, since the probe's connects are not Chromium's (its own
//      non-blocking connect and loopback fast-fail);
//   5. anything else: inconclusive.

/** ERR_NO_BUFFER_SPACE per Chromium connect in the Windows e2e: 4 in 19 Node-26 attempts of about 1,550 connects each. */
export const E2E_RATE = 1.4e-4;
const WANTED = 5;                  // failures the random arm should expect at E2E_RATE (the probe aims for 10)
const ALPHA = 0.01;

const logChoose = (n, k) => { const j = Math.min(k, n - k); let s = 0; for (let i = 1; i <= j; i += 1) s += Math.log((n - j + i) / i); return s; };

/**
 * One-sided Fisher exact test: the chance that the first arm has `a` or more of the a + b failures, if failing does not
 * depend on the arm (n1 and n2 connects). 1 when there is nothing to compare.
 */
export function fisherGreater(a, n1, b, n2) {
  const k = a + b;
  if (!k || !n1 || !n2 || a <= Math.max(0, k - n2)) return 1;   // nothing to compare, or a is the least the arm can have
  let term = Math.exp(logChoose(n1, a) + logChoose(n2, k - a) - logChoose(n1 + n2, k));
  let p = 0;
  for (let x = a; x <= Math.min(k, n1); x += 1) {
    p += term;
    term *= ((n1 - x) * (k - x)) / ((x + 1) * (n2 - k + x + 1));
  }
  return Math.min(1, p);
}

const failuresOf = (arm) => Object.values(arm?.errors ?? {}).reduce((s, n) => s + n, 0);
const nobufsOf = (arm) => Object.entries(arm?.errors ?? {}).filter(([key]) => /\(10055\)$/.test(key)).reduce((s, [, n]) => s + n, 0);
const fmtP = (p) => (p >= 0.001 ? p.toFixed(3) : p.toPrecision(2));

/** The rules above, applied: { rule, p, text }. */
export function probeVerdict({ random, control }) {
  const n1 = random?.attempts ?? 0;
  const n2 = control?.attempts ?? 0;
  const a = failuresOf(random);
  const b = failuresOf(control);
  const e = nobufsOf(random);
  const p = fisherGreater(a, n1, b, n2);
  const say = (rule, text) => ({ rule, p, text });
  if (!n1 || !n2) return say('no-connects', 'no verdict: an arm made no connects');
  if (b >= 2) return say('controls', `the controls failed too (${b} of ${n2}): ports or buffers (nonpaged pool) ran out, which says nothing about H4; read the port ranges, the sampler's peaks and the pool`);
  if (a >= WANTED && p < ALPHA) {
    if (e >= WANTED) return say('supported', `H4 supported: random ports failed ${a} times (${e} WSAENOBUFS) against the control's ${b}, p = ${fmtP(p)}`);
    return say('other-error', `random ports fail more (${a} against ${b}, p = ${fmtP(p)}), but only ${e} with WSAENOBUFS, the e2e's error: not H4 as it stands; read the codes`);
  }
  if (a === 0 && b === 0) return say('none', 'no failures in either arm: this does not refute H4 (the probe\'s connects are not Chromium\'s)');
  return say('inconclusive', `inconclusive: ${a} against ${b} (p = ${fmtP(p)}) does not tell the arms apart`);
}

/** What the probe wrote (probe.json), its counts and the verdict, the verdict last. `probe` is null when there was none. */
export function probeReport(probe) {
  if (!probe) return 'the probe left no result: it did not run, or stopped before writing it';
  const { random = { attempts: 0 }, control = { attempts: 0 } } = probe;
  const codes = (arm) => {
    const list = Object.entries(arm.errors ?? {}).sort((x, y) => y[1] - x[1]);
    return (list.length ? ` (${list.map(([key, n]) => `${key} x${n}`).join(', ')})` : '') + (arm.first ? `; the first at connect ${arm.first}` : '');
  };
  const expected = random.attempts * E2E_RATE;
  const stopped = probe.stoppedBy === 'time'
    ? `stopped by the time budget (${probe.budgetSec} s) at ${random.attempts} per arm of the ${probe.perArm} aimed for`
    : `stopped on reaching ${random.attempts} per arm (aimed for ${probe.perArm})`;
  const enough = expected < WANTED ? `, short of the ${WANTED} failures wanted` : ` (${WANTED} wanted; none at all would have had a chance of ${(100 * Math.exp(-expected)).toPrecision(2)}%)`;
  const v = probeVerdict(probe);
  const b = failuresOf(control);
  let needed = null;
  for (let a = Math.max(WANTED, b); a <= 200 && needed == null; a += 1) if (fisherGreater(a, random.attempts, b, control.attempts) < ALPHA) needed = a;
  const lines = [
    `random-port probe on Windows ${probe.windows ?? '?'}: bursts of ${probe.width} to ${probe.listeners} listeners in turn, the arms alternating, ${random.attempts + control.attempts} connects in ${((probe.elapsedMs ?? 0) / 1000).toFixed(1)} s`,
    `${stopped}: expected in the random arm at the e2e's rate of ${E2E_RATE.toExponential()} per connect: ${expected.toFixed(1)}${enough}`,
    `  random port (SO_RANDOMIZE_PORT): ${failuresOf(random)} of ${random.attempts} failed${codes(random)}`,
    `  control (no option):            ${b} of ${control.attempts} failed${codes(control)}`,
    `one-sided Fisher exact p (random arm fails more): ${fmtP(v.p)}${needed == null ? '' : `; with ${b} control failures, p < ${ALPHA} needs ${needed} or more in the random arm`}`,
    `TIME_WAIT: ${probe.timeWaitBefore ?? '?'} before, ${probe.timeWaitAfter ?? '?'} after`,
    `nonpaged pool: ${Number.isFinite(probe.poolBefore) ? `${mb(probe.poolBefore)} MB` : '?'} before, ${Number.isFinite(probe.poolAfter) ? `${mb(probe.poolAfter)} MB` : '?'} after`,
    'rules, in order: 1. the control failed twice or more: ports or buffers ran out, not H4. 2. random 5 or more, p < 0.01, control at most 1, 5 or more WSAENOBUFS: H4 supported. 3. as 2 with fewer WSAENOBUFS: random ports fail more, not with the e2e\'s error. 4. none in either arm: does not refute H4. 5. otherwise inconclusive.',
    `verdict: ${v.text}`,
  ];
  return lines.join('\n');
}

// ── Windows ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: exit ${r.status} ${String(r.stderr || r.stdout).trim().slice(0, 200)}`);
  return r.stdout;
};
const tryRun = (cmd, args) => { try { return run(cmd, args); } catch (err) { return `(${err.message})`; } };

/** The process names by pid, from tasklist. */
function processNames() {
  const out = {};
  for (const m of run('tasklist', ['/FO', 'CSV', '/NH']).matchAll(/^"([^"]*)","(\d+)"/gm)) out[m[2]] = m[1];
  return out;
}

/** The nonpaged pool in bytes: one sample from typeperf (about a second); null when it printed no value. */
function poolBytes() {
  return parseTypeperf(run('typeperf', ['\\Memory\\Pool Nonpaged Bytes', '-sc', '1']));
}

/** Prints the nonpaged pool beside the physical memory: buffers running out, the other cause of WSAENOBUFS. */
function printPool(label) {
  let text;
  try { const bytes = poolBytes(); text = bytes == null ? 'typeperf gave no value' : `${mb(bytes)} MB`; } catch (err) { text = `(${err.message})`; }
  console.log(`nonpaged pool ${label}: ${text}, of ${mb(os.totalmem())} MB physical memory`);
}

/** Prints the ranges (and the TIME_WAIT delay if one is set) and returns what can be handed out, IPv4. */
function ranges(label) {
  console.log(`── port ranges ${label} ──`);
  let usable = null;
  for (const family of ['ipv4', 'ipv6']) {
    const dynamic = tryRun('netsh', ['int', family, 'show', 'dynamicport', 'tcp']);
    const excludedText = tryRun('netsh', ['int', family, 'show', 'excludedportrange', 'protocol=tcp']);
    console.log(dynamic.trim());
    console.log(excludedText.trim());
    const u = usablePorts(parseDynamicRange(dynamic), parseExcluded(excludedText));
    console.log(u ? `${family}: ${u.count} dynamic ports from ${u.start}, ${u.excluded} of them excluded, ${u.usable} to hand out` : `${family}: the dynamic range could not be read`);
    if (family === 'ipv4') usable = u;
  }
  const delay = tryRun('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters', '/v', 'TcpTimedWaitDelay']);
  const set = /TcpTimedWaitDelay\s+REG_DWORD\s+(0x[0-9a-f]+)/i.exec(delay);
  console.log(`TcpTimedWaitDelay: ${set ? `${Number(set[1])} s` : 'not set (the default applies)'}`);
  return usable;
}

async function main([command, dir]) {
  if (command === 'probe') {
    let probe = null;
    try { probe = JSON.parse(fs.readFileSync(dir, 'utf8').replace(/^\uFEFF/, '')); } catch { /* the probe left nothing to read */ }
    console.log(probeReport(probe));
    return;
  }
  if (process.platform !== 'win32') { console.log('scripts/sockets.js reads Windows\' socket table; nothing to do here'); return; }
  if (!dir) throw new Error('usage: node scripts/sockets.js before|after|sample <dir>, or probe <file>');
  fs.mkdirSync(dir, { recursive: true });
  if (command === 'before') {
    const usable = ranges('before the e2e step');
    printPool('before the e2e step');
    fs.writeFileSync(path.join(dir, 'range.json'), JSON.stringify(usable));
    for (const f of ['stop', 'done.json', 'peak.json']) fs.rmSync(path.join(dir, f), { force: true });
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'sample', dir], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    console.log(`sampler started (pid ${child.pid}), every ${EVERY_MS / 1000} s, into ${dir}`);
  } else if (command === 'sample') {
    let range = null;
    try { range = JSON.parse(fs.readFileSync(path.join(dir, 'range.json'), 'utf8')); } catch { /* counted over every port */ }
    await sample({ dir, range: range && { start: range.start, count: range.count }, table: () => run('netstat', ['-anoq']), names: processNames, pool: poolBytes });
  } else if (command === 'after') {
    fs.writeFileSync(path.join(dir, 'stop'), '');
    const until = Date.now() + WAIT_MS;
    while (!fs.existsSync(path.join(dir, 'done.json')) && Date.now() < until) await new Promise((r) => { setTimeout(r, 250); });
    const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
    const usable = ranges('after the e2e step');
    printPool('after the e2e step');
    console.log('── peaks ──');
    console.log(report(read('peak.json'), usable, read('done.json')));
    try {
      const rows = fs.readFileSync(path.join(dir, 'samples.tsv'), 'utf8').trim().split('\n');
      const step = Math.max(1, Math.ceil((rows.length - 1) / 60));
      console.log('── samples (every', step === 1 ? 'one' : `${step}th`, 'of them) ──');
      console.log([rows[0], ...rows.slice(1).filter((_, i) => i % step === 0)].join('\n'));
    } catch { /* no samples */ }
  } else {
    throw new Error(`unknown command "${command}"`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => { console.error(`sockets: ${err.message}`); process.exitCode = 1; });
}
