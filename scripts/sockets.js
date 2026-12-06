#!/usr/bin/env node
// What Windows' TCP table holds while the e2e suite runs: CI evidence for the Windows e2e attempts that failed with
// ERR_NO_BUFFER_SPACE (Winsock's WSAENOBUFS, which connect() returns when no local port can be had, and which a lack of
// buffers, nonpaged pool, also gives). `before` and `after` are used by the e2e job on Windows only
// (.github/workflows/ci.yml), `probe` by the lab that runs the random-port probe (.github/workflows/win-probe.yml); it
// decides nothing and opens no socket of its own.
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
  // Whose ports they were at the ports peak, by name, while those processes still run: tasklist when the peak has a
  // process not named yet (`throttle`: at most every 5 s while sampling), and the names already read for the rest, so a
  // later peak in a ramp keeps them.
  const nameThePeak = (t, throttle) => {
    const pids = Object.keys(peaks.atPortsPeak.byPid);
    if (pids.some((pid) => !known[pid]) && (!throttle || t - namedAt >= NAME_EVERY_MS)) {
      namedAt = t;
      try { known = { ...known, ...names() }; } catch { /* names are a courtesy */ }
    }
    const named = pids.filter((pid) => known[pid]);
    if (named.length) peaks.atPortsPeak.names = Object.fromEntries(named.map((pid) => [pid, known[pid]]));
  };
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
      if (peaks.atPortsPeak !== before) nameThePeak(t, true);
      const { TIME_WAIT = 0, ESTABLISHED = 0, BOUND = 0, LISTENING = 0, ...rest } = s.states;
      const other = Object.values(rest).reduce((a, b) => a + b, 0);
      fs.appendFileSync(tsv, `${Math.round((t - start) / 1000)}\t${TIME_WAIT}\t${ESTABLISHED}\t${BOUND}\t${LISTENING}\t${other}\t${s.ports.v4}\t${s.ports.v6}\t${Math.round(took)}\t${poolBytes == null ? '' : mb(poolBytes)}\n`);
    } catch (err) {
      peaks.error(String(err?.message ?? err));
    }
    fs.writeFileSync(path.join(dir, 'peak.json'), JSON.stringify({ ...peaks.toJSON(), range }));
    await sleep(every);
  }
  // A process that first held ports within 5 s of the last read is named now, once, whatever the 5 s say: a new
  // chrome.exe starts with every test file, and the last peak is the one the report prints.
  if (peaks.atPortsPeak) {
    nameThePeak(now(), false);
    fs.writeFileSync(path.join(dir, 'peak.json'), JSON.stringify({ ...peaks.toJSON(), range }));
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
// scripts/random-port-probe.ps1 makes loopback connects in two arms, in turn, each to listeners of its own: with
// SO_RANDOMIZE_PORT, as Chromium sets it before each connect on this Windows, and without it (the control). It writes
// each arm's connects and failures by Winsock error, the stage named for those not at the connect ('socket: ',
// 'option: ', 'read: '). Only failures at the connect count below, as the e2e's ERR_NO_BUFFER_SPACE came from one. The
// verdict comes from these rules, taken in this order, and from nothing else. An arm's connects are its attempts less
// those that failed before the connect ('socket: ', 'option: '):
//   1. the option could not be set, or an arm made no connects: no verdict;
//   2. the control failed twice or more and the probe does not separate the arms: two or more of the control's were
//      WSAENOBUFS (10055) and the Fisher p on WSAENOBUFS is 0.01 or above, or the one-sided Fisher exact p on all connect
//      failures is 0.01 or above. A common cause (ports or buffers running out, or the probe's own load) is then as
//      likely as the random port (read the port ranges and the pool);
//   3. 5 or more WSAENOBUFS in the random arm, and the Fisher p on WSAENOBUFS alone below 0.01: H4 supported, with the
//      control's failures, if any, beside it;
//   4. 5 or more failures in the random arm and p below 0.01, without rule 3's WSAENOBUFS: random ports fail more, but
//      not with the e2e's error;
//   5. no connect failed, but some failed before or after the connect: no verdict, read the codes;
//   6. no failure in either arm at any stage: this does not refute H4, since the probe's connects are not Chromium's
//      (its own non-blocking connect and loopback fast-fail);
//   7. anything else: inconclusive.

/** ERR_NO_BUFFER_SPACE per Chromium connect in the Windows e2e: 4 in 19 Node-26 attempts of about 1,550 connects each. */
export const E2E_RATE = 1.4e-4;
const WANTED = 5;                  // failures the random arm should expect at E2E_RATE (the probe aims for 10)
const ALPHA = 0.01;

const logChoose = (n, k) => { const j = Math.min(k, n - k); let s = 0; for (let i = 1; i <= j; i += 1) s += Math.log((n - j + i) / i); return s; };

/**
 * One-sided Fisher exact test: the chance that the first arm has `a` or more of the a + b failures, if failing does not
 * depend on the arm (n1 and n2 connects). 1 when there is nothing to compare. Each tail is summed from the term nearest
 * the mean outward, so that the first term is never one a double cannot hold while the sum is not small: at or above
 * the mean the upper tail, below it 1 less the lower tail.
 */
export function fisherGreater(a, n1, b, n2) {
  const k = a + b;
  const lo = Math.max(0, k - n2);
  const hi = Math.min(k, n1);
  if (!k || !n1 || !n2 || a <= lo) return 1;   // nothing to compare, or a is the least the arm can have
  if (a > hi) return 0;
  const at = (x) => Math.exp(logChoose(n1, x) + logChoose(n2, k - x) - logChoose(n1 + n2, k));
  if (a * (n1 + n2) >= k * n1) {
    let term = at(a);
    let p = 0;
    for (let x = a; x <= hi; x += 1) {
      p += term;
      term *= ((n1 - x) * (k - x)) / ((x + 1) * (n2 - k + x + 1));
    }
    return Math.min(1, p);
  }
  let term = at(a - 1);
  let below = 0;
  for (let x = a - 1; x >= lo; x -= 1) {
    below += term;
    term *= (x * (n2 - k + x)) / ((n1 - x + 1) * (k - x + 1));
  }
  return Math.max(0, Math.min(1, 1 - below));
}

const STAGE = /^(socket|option|read): /;
const entries = (arm) => Object.entries(arm?.errors ?? {});
const sum = (list) => list.reduce((s, [, n]) => s + n, 0);
const isNobufs = (key) => /\(10055\)$/.test(key);
/** Failures at the connect, by count; and those that were WSAENOBUFS. */
const connectFailures = (arm) => sum(entries(arm).filter(([key]) => !STAGE.test(key)));
const connectNobufs = (arm) => sum(entries(arm).filter(([key]) => !STAGE.test(key) && isNobufs(key)));
const optionFailures = (arm) => sum(entries(arm).filter(([key]) => key.startsWith('option: ')));
const socketFailures = (arm) => sum(entries(arm).filter(([key]) => key.startsWith('socket: ')));
const otherStageFailures = (arm) => sum(entries(arm).filter(([key]) => key.startsWith('socket: ') || key.startsWith('read: ')));
/** An arm's connects: its attempts less those that failed before the connect. */
const connectsOf = (arm) => Math.max(0, (arm?.attempts ?? 0) - socketFailures(arm) - optionFailures(arm));
const atConnect = (arm) => entries(arm).filter(([key]) => !STAGE.test(key));
const listed = (list) => list.sort((x, y) => y[1] - x[1]).map(([key, n]) => `${key} x${n}`).join(', ');
/** An arm's failures by code: those at the connect, then the others. */
const codesOf = (arm) => {
  const besides = entries(arm).filter(([key]) => STAGE.test(key));
  return (atConnect(arm).length ? ` (${listed(atConnect(arm))})` : '') + (besides.length ? `; besides: ${listed(besides)}` : '');
};
const fmtP = (p) => (p >= 0.001 ? p.toFixed(3) : p.toPrecision(2));

/** The rules above, applied: { rule, p, pNobufs, text }. */
export function probeVerdict({ random, control }) {
  const n1 = connectsOf(random);
  const n2 = connectsOf(control);
  const a = connectFailures(random);
  const b = connectFailures(control);
  const e = connectNobufs(random);
  const f = connectNobufs(control);
  const p = fisherGreater(a, n1, b, n2);
  const pNobufs = fisherGreater(e, n1, f, n2);
  const say = (rule, text) => ({ rule, p, pNobufs, text });
  const controlCodes = b ? `; the control's ${b}: ${listed(atConnect(control))}` : '';
  const option = optionFailures(random) + optionFailures(control);
  if (option) return say('option', `no verdict: the option could not be set (${option} times); read the codes`);
  if (!n1 || !n2) {
    const before = socketFailures(random) + socketFailures(control);
    return say('no-connects', `no verdict: an arm made no connects${before ? ` (${before} failed before the connect; read the codes)` : ''}`);
  }
  const randomCounts = `the random arm: ${a} failed, ${e} WSAENOBUFS, p = ${fmtP(p)} (WSAENOBUFS alone ${fmtP(pNobufs)})`;
  const notApart = 'the probe does not separate the arms: a common cause (ports or buffers running out, or the probe\'s own load) is as likely as the random port; read the port ranges and the pool';
  if (b >= 2 && f >= 2 && pNobufs >= ALPHA) return say('controls', `the control failed with WSAENOBUFS too (${f} of its ${b} failures in ${n2} connects) and ${notApart} (${randomCounts})`);
  if (b >= 2 && p >= ALPHA) return say('controls', `the control failed too (${b} of ${n2} connects) and ${notApart} (${randomCounts})${controlCodes}`);
  if (e >= WANTED && pNobufs < ALPHA) return say('supported', `H4 supported: random ports failed with WSAENOBUFS ${e} times against the control's ${f}, p = ${fmtP(pNobufs)}${controlCodes}`);
  if (a >= WANTED && p < ALPHA) return say('other-error', `random ports fail more (${a} against ${b}, p = ${fmtP(p)}), but WSAENOBUFS, the e2e's error, ${e} against ${f} (p = ${fmtP(pNobufs)}), does not: not H4 as it stands; read the codes${controlCodes}`);
  const otherStage = otherStageFailures(random) + otherStageFailures(control);
  if (a === 0 && b === 0 && otherStage) return say('other-stage', `no verdict: no connect failed, but ${otherStage} failed before or after the connect; read the codes`);
  if (a === 0 && b === 0) return say('none', 'no failures in either arm: this does not refute H4 (the probe\'s connects are not Chromium\'s)');
  return say('inconclusive', `inconclusive: ${a} against ${b} (p = ${fmtP(p)}), WSAENOBUFS ${e} against ${f} (p = ${fmtP(pNobufs)}), does not tell the arms apart`);
}

/** How the probe ended, from what it wrote: on its target, on its time budget, from outside, or on an error. */
function stoppedLine(probe, attempts) {
  const by = String(probe.stoppedBy ?? '');
  const secs = `${((probe.elapsedMs ?? 0) / 1000).toFixed(1)} s in`;
  if (by === 'target') return `stopped on reaching ${attempts} per arm (aimed for ${probe.perArm})`;
  if (by === 'time') return `stopped by the time budget (${probe.budgetSec} s) at ${attempts} per arm of the ${probe.perArm} aimed for`;
  if (by.startsWith('error')) return `stopped on an error: ${by.replace(/^error:\s*/, '')}; the counts so far, ${secs}`;
  return `did not finish: these are the counts it wrote last, ${secs} (its step was stopped from outside, by its time limit or a cancel)`;
}

/** What the probe wrote (probe.json), its counts and the verdict, the verdict last. `probe` is null when there was none. */
export function probeReport(probe) {
  if (!probe) return 'the probe left no result: it did not run, or stopped before writing it';
  const random = probe.random ?? { attempts: 0 };
  const control = probe.control ?? { attempts: 0 };
  const first = (arm) => (arm.first ? `; the first at attempt ${arm.first}` : '');
  const expected = random.attempts * E2E_RATE;
  const enough = expected < WANTED ? `, short of the ${WANTED} failures wanted` : ` (${WANTED} wanted; none at all would have had a chance of ${(100 * Math.exp(-expected)).toPrecision(2)}%)`;
  const v = probeVerdict(probe);
  const f = connectNobufs(control);
  let needed = null;
  for (let e = WANTED; e <= 200 && needed == null; e += 1) if (fisherGreater(e, random.attempts, f, control.attempts) < ALPHA) needed = e;
  const lines = [
    `random-port probe on Windows ${probe.windows ?? '?'}: bursts of ${probe.width} to ${probe.listeners} listeners for each arm in turn, the arms alternating, ${random.attempts + control.attempts} connects in ${((probe.elapsedMs ?? 0) / 1000).toFixed(1)} s`,
    `${stoppedLine(probe, random.attempts)}: expected in the random arm at the e2e's rate of ${E2E_RATE.toExponential()} per connect: ${expected.toFixed(1)}${enough}`,
    `  random port (SO_RANDOMIZE_PORT): ${connectFailures(random)} of ${random.attempts} connects failed${codesOf(random)}${first(random)}`,
    `  control (no option):            ${connectFailures(control)} of ${control.attempts} connects failed${codesOf(control)}${first(control)}`,
    `one-sided Fisher exact p that the random arm fails more: connects ${fmtP(v.p)}; WSAENOBUFS alone ${fmtP(v.pNobufs)}${needed == null ? '' : `; with ${f} in the control, p < ${ALPHA} needs ${needed} or more WSAENOBUFS in the random arm`}`,
    `TIME_WAIT: ${probe.timeWaitBefore ?? '?'} before, ${probe.timeWaitAfter ?? '?'} after`,
    `nonpaged pool: ${Number.isFinite(probe.poolBefore) ? `${mb(probe.poolBefore)} MB` : '?'} before, ${Number.isFinite(probe.poolAfter) ? `${mb(probe.poolAfter)} MB` : '?'} after`,
    'rules, in order, on connect failures only (connects = attempts less failures before the connect): 1. the option could not be set, or an arm made no connects: no verdict. 2. the control failed twice or more and the arms are not apart (p >= 0.01 on WSAENOBUFS when the control had 2 or more of them, else on all failures): a common cause is as likely as the random port. 3. random WSAENOBUFS 5 or more, p < 0.01 on WSAENOBUFS: H4 supported. 4. random failures 5 or more, p < 0.01, without 3: random ports fail more, not with the e2e\'s error. 5. failures only before or after the connect: no verdict. 6. none at any stage: does not refute H4. 7. otherwise inconclusive.',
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
