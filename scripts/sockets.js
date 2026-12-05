#!/usr/bin/env node
// What Windows' TCP table holds while the e2e suite runs: CI evidence for the pages that failed to load a stylesheet
// with ERR_NO_BUFFER_SPACE (Winsock's WSAENOBUFS, which connect() also returns when no local port can be had). Used by
// the e2e job on Windows only (.github/workflows/ci.yml); it decides nothing and opens no socket of its own.
//
//   node scripts/sockets.js before <dir>   the dynamic and excluded port ranges, then a sampler in the background
//   node scripts/sockets.js after <dir>    stops the sampler, the ranges again, and the peaks it saw
//
// The sampler reads `netstat -anoq` (-q adds BOUND: ports held without a connection) every two seconds until <dir>/stop
// appears or 25 minutes pass, and keeps the largest count of each state and of the dynamic ports held, with when.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EVERY_MS = 2000;
const LIMIT_MS = 25 * 60_000;      // below the e2e job's 30 minutes: a sampler nobody stops ends with the job anyway
const WAIT_MS = 20_000;            // how long `after` waits for the sampler to write its last sample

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
  constructor(startMs) { this.start = startMs; this.samples = 0; this.last = startMs; this.max = {}; this.slowestMs = 0; this.atPortsPeak = null; this.errors = []; }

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

  error(message) { if (this.errors.length < 5 && !this.errors.includes(message)) this.errors.push(message); }

  toJSON() {
    return { samples: this.samples, spanSec: Math.round((this.last - this.start) / 1000), slowestMs: Math.round(this.slowestMs), max: this.max, atPortsPeak: this.atPortsPeak, errors: this.errors };
  }
}

/**
 * Reads the table every `every` ms until <dir>/stop exists or `limitMs` passes; peak.json is rewritten after each
 * sample (so whatever ends this process leaves the peaks so far), samples.tsv gains a line, done.json says why it ended.
 */
export async function sample({ dir, every = EVERY_MS, limitMs = LIMIT_MS, range, table, names = () => ({}), now = Date.now, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }) }) {
  fs.mkdirSync(dir, { recursive: true });
  const start = now();
  const peaks = new Peaks(start);
  const tsv = path.join(dir, 'samples.tsv');
  fs.writeFileSync(tsv, 'sec\tTIME_WAIT\tESTABLISHED\tBOUND\tLISTENING\tother\tports_v4\tports_v6\tread_ms\n');
  let named = -Infinity;
  let why;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'stop'))) { why = 'stopped'; break; }
    if (now() - start >= limitMs) { why = 'limit'; break; }
    const t = now();
    try {
      const s = summarize(parseNetstat(table()), range);
      const took = now() - t;
      const before = peaks.atPortsPeak;
      peaks.add(t, s, took);
      // Whose ports they were, by name, while those processes still run (at most every 5 s).
      if (peaks.atPortsPeak !== before && Object.keys(peaks.atPortsPeak.byPid).length && t - named >= 5000) {
        named = t;
        try { const map = names(); peaks.atPortsPeak.names = Object.fromEntries(Object.keys(peaks.atPortsPeak.byPid).filter((pid) => map[pid]).map((pid) => [pid, map[pid]])); } catch { /* names are a courtesy */ }
      }
      const { TIME_WAIT = 0, ESTABLISHED = 0, BOUND = 0, LISTENING = 0, ...rest } = s.states;
      const other = Object.values(rest).reduce((a, b) => a + b, 0);
      fs.appendFileSync(tsv, `${Math.round((t - start) / 1000)}\t${TIME_WAIT}\t${ESTABLISHED}\t${BOUND}\t${LISTENING}\t${other}\t${s.ports.v4}\t${s.ports.v6}\t${Math.round(took)}\n`);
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
  if (peak.errors?.length) lines.push(`reads that failed: ${peak.errors.join(' | ')}`);
  lines.push(done ? `the sampler ended: ${done.why}` : `the sampler had not ended within ${WAIT_MS / 1000} s of being told to stop`);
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
  if (process.platform !== 'win32') { console.log('scripts/sockets.js reads Windows\' socket table; nothing to do here'); return; }
  if (!dir) throw new Error('usage: node scripts/sockets.js before|after|sample <dir>');
  fs.mkdirSync(dir, { recursive: true });
  if (command === 'before') {
    const usable = ranges('before the e2e step');
    fs.writeFileSync(path.join(dir, 'range.json'), JSON.stringify(usable));
    for (const f of ['stop', 'done.json', 'peak.json']) fs.rmSync(path.join(dir, f), { force: true });
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'sample', dir], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    console.log(`sampler started (pid ${child.pid}), every ${EVERY_MS / 1000} s, into ${dir}`);
  } else if (command === 'sample') {
    let range = null;
    try { range = JSON.parse(fs.readFileSync(path.join(dir, 'range.json'), 'utf8')); } catch { /* counted over every port */ }
    await sample({ dir, range: range && { start: range.start, count: range.count }, table: () => run('netstat', ['-anoq']), names: processNames });
  } else if (command === 'after') {
    fs.writeFileSync(path.join(dir, 'stop'), '');
    const until = Date.now() + WAIT_MS;
    while (!fs.existsSync(path.join(dir, 'done.json')) && Date.now() < until) await new Promise((r) => { setTimeout(r, 250); });
    const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
    const usable = ranges('after the e2e step');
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
