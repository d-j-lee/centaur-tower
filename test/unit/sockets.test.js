// scripts/sockets.js: what Windows' socket table and nonpaged pool hold while the e2e suite runs, and the verdict on the
// random-port probe (CI evidence for ERR_NO_BUFFER_SPACE, docs/VERIFICATION.md). The tables here are written in the
// shape Windows prints them: `netstat -anoq` (-q adds the BOUND ports that hold a port without a connection) and
// `netsh int ipv4 show dynamicport|excludedportrange`, whose dynamic-range lines are the ones CI printed (run
// 47578625524). typeperf's CSV is the shape Microsoft documents, not yet seen on the runner.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { parseNetstat, parseDynamicRange, parseExcluded, usablePorts, summarize, Peaks, sample, report, parseTypeperf, fisherGreater, probeVerdict, probeReport, E2E_RATE } from '../../scripts/sockets.js';

const NETSTAT = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1012
  TCP    127.0.0.1:49700        0.0.0.0:0              LISTENING       4100
  TCP    127.0.0.1:49700        127.0.0.1:52001        TIME_WAIT       0
  TCP    127.0.0.1:49700        127.0.0.1:52002        TIME_WAIT       0
  TCP    127.0.0.1:52003        127.0.0.1:49700        ESTABLISHED     5200
  TCP    127.0.0.1:49700        127.0.0.1:52003        ESTABLISHED     4100
  TCP    127.0.0.1:52010        127.0.0.1:49800        TIME_WAIT       0
  TCP    0.0.0.0:52050          0.0.0.0:0              BOUND           5200
  TCP    10.1.0.4:52060         20.42.73.24:443        CLOSE_WAIT      3300
  TCP    127.0.0.1:3000         127.0.0.1:3001         TIME_WAIT       0
  TCP    [::]:135               [::]:0                 LISTENING       1012
  TCP    [::1]:52001            [::1]:49900            TIME_WAIT       0
  UDP    0.0.0.0:5353           *:*                                    2345
`;

const DYNAMIC = `
Protocol tcp Dynamic Port Range
---------------------------------
Start Port      : 49152
Number of Ports : 16384
`;

const EXCLUDED = `
Protocol tcp Port Exclusion Ranges

Start Port    End Port
----------    --------
      5357        5357
     50000       50059     *
     50060       50159
     65500       65535

* - Administered port exclusions.
`;

test('netstat -anoq: every TCP line, its family, ports, state and process; UDP and the header are not connections', () => {
  const rows = parseNetstat(NETSTAT);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows[2], { family: 4, local: 49700, remote: 52001, state: 'TIME_WAIT', pid: 0 });
  assert.deepEqual(rows[7], { family: 4, local: 52050, remote: 0, state: 'BOUND', pid: 5200 });
  assert.deepEqual(rows.at(-1), { family: 6, local: 52001, remote: 49900, state: 'TIME_WAIT', pid: 0 });
  assert.deepEqual(parseNetstat('netstat: not recognized\n'), []);
});

test('the dynamic range and the excluded ranges as netsh prints them, and how many dynamic ports are left to hand out', () => {
  const range = parseDynamicRange(DYNAMIC);
  assert.deepEqual(range, { start: 49152, count: 16384 });
  assert.equal(parseDynamicRange('The requested operation requires elevation.'), null);
  const excluded = parseExcluded(EXCLUDED);
  assert.deepEqual(excluded, [[5357, 5357], [50000, 50059], [50060, 50159], [65500, 65535]]);
  // 5357 lies below the range; the other three take 60 + 100 + 36 of its ports.
  assert.deepEqual(usablePorts(range, excluded), { start: 49152, end: 65535, count: 16384, excluded: 196, usable: 16188 });
  // Ranges that overlap are counted once.
  assert.equal(usablePorts(range, [[50000, 50100], [50050, 50200]]).excluded, 201);
});

test('one table, summed: connections by state, and the local ports of the dynamic range held, by family', () => {
  const s = summarize(parseNetstat(NETSTAT), { start: 49152, count: 16384 });
  assert.deepEqual(s.states, { LISTENING: 3, TIME_WAIT: 5, ESTABLISHED: 2, BOUND: 1, CLOSE_WAIT: 1 });
  // v4 local ports inside 49152..65535: 49700 (a listener and its server-side TIME_WAITs count once), 52003, 52010,
  // 52050, 52060. Port 3000 is outside the range; 135 too. v6: 52001.
  assert.deepEqual(s.ports, { v4: 5, v6: 1 });
  // Who holds what is not TIME_WAIT (those belong to no process once closed).
  assert.deepEqual(s.byPid, { 1012: 2, 4100: 2, 5200: 2, 3300: 1 });
});

test('the peaks over a run keep the largest count of each state and of the ports held, and when each was seen', () => {
  const peaks = new Peaks(1000);
  peaks.add(1000, { states: { TIME_WAIT: 10, BOUND: 2 }, ports: { v4: 30, v6: 0 }, byPid: { 7: 2 } }, 12);
  peaks.add(3000, { states: { TIME_WAIT: 900, BOUND: 1 }, ports: { v4: 400, v6: 1 }, byPid: { 7: 1 } }, 40);
  peaks.add(5000, { states: { TIME_WAIT: 600, BOUND: 5 }, ports: { v4: 350, v6: 0 }, byPid: { 8: 9 } }, 30);
  const j = peaks.toJSON();
  assert.equal(j.samples, 3);
  assert.deepEqual(j.max['TIME_WAIT'], { n: 900, atSec: 2 });
  assert.deepEqual(j.max['BOUND'], { n: 5, atSec: 4 });
  assert.deepEqual(j.max['ports v4'], { n: 400, atSec: 2 });
  assert.deepEqual(j.atPortsPeak.byPid, { 7: 1 });
  assert.equal(j.slowestMs, 40);
  assert.equal(j.spanSec, 4);
});

test('the sampler reads the table until it is told to stop, keeps its peaks on disk as it goes, and says it ended', async () => {
  const dir = tmpDir('centaur-sockets-');
  let t = 0;
  let calls = 0;
  const tables = [
    '  TCP    127.0.0.1:50000        127.0.0.1:50001        TIME_WAIT       0\n',
    '  TCP    127.0.0.1:50000        127.0.0.1:50001        TIME_WAIT       0\n  TCP    127.0.0.1:50000        127.0.0.1:50002        TIME_WAIT       0\n  TCP    0.0.0.0:50003          0.0.0.0:0              BOUND           9\n',
    '',
  ];
  const table = () => {
    calls += 1;
    if (calls === 3) fs.writeFileSync(path.join(dir, 'stop'), '');   // the stop arrives while the third table is read
    return tables[Math.min(calls, tables.length) - 1];
  };
  await sample({ dir, every: 1000, limitMs: 60_000, range: { start: 49152, count: 16384 }, table, names: () => ({ 9: 'chrome.exe', 10: 'node.exe' }), now: () => t, sleep: async (ms) => { t += ms; } });
  const peak = JSON.parse(fs.readFileSync(path.join(dir, 'peak.json'), 'utf8'));
  assert.equal(peak.samples, 3);
  assert.deepEqual(peak.max['TIME_WAIT'], { n: 2, atSec: 1 });
  assert.deepEqual(peak.max['BOUND'], { n: 1, atSec: 1 });
  assert.deepEqual(peak.max['ports v4'], { n: 2, atSec: 1 });
  // Who held the ports at their peak, by name, read while that process still ran.
  assert.deepEqual(peak.atPortsPeak, { atSec: 1, byPid: { 9: 1 }, names: { 9: 'chrome.exe' } });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'done.json'), 'utf8')).why, 'stopped');
  assert.equal(fs.readFileSync(path.join(dir, 'samples.tsv'), 'utf8').trim().split('\n').length, 4);   // a header and three samples
});

test('the sampler ends by itself at its limit, so a run that never stops it does not keep it past the job', async () => {
  const dir = tmpDir('centaur-sockets-');
  let t = 0;
  await sample({ dir, every: 2000, limitMs: 10_000, range: null, table: () => '', now: () => t, sleep: async (ms) => { t += ms; } });
  const done = JSON.parse(fs.readFileSync(path.join(dir, 'done.json'), 'utf8'));
  assert.equal(done.why, 'limit');
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'peak.json'), 'utf8')).samples <= 6);
});

test('a table that cannot be read is a sample that says so, not the end of the sampling', async () => {
  const dir = tmpDir('centaur-sockets-');
  let t = 0;
  let calls = 0;
  const table = () => { calls += 1; if (calls === 1) throw new Error('netstat failed'); if (calls === 2) fs.writeFileSync(path.join(dir, 'stop'), ''); return ''; };
  await sample({ dir, every: 1000, limitMs: 60_000, range: null, table, now: () => t, sleep: async (ms) => { t += ms; } });
  const peak = JSON.parse(fs.readFileSync(path.join(dir, 'peak.json'), 'utf8'));
  assert.equal(peak.samples, 1);
  assert.deepEqual(peak.errors, ['netstat failed']);
});

test('the report names the peaks against the ports there were to hand out, and says when the sampler left nothing', () => {
  const peaks = new Peaks(0);
  peaks.add(0, { states: { TIME_WAIT: 1400, BOUND: 20, ESTABLISHED: 30 }, ports: { v4: 450, v6: 2 }, byPid: { 7: 3 } }, 300);
  const text = report({ ...peaks.toJSON(), range: { start: 49152, count: 16384 } }, { start: 49152, end: 65535, count: 16384, excluded: 196, usable: 16188 }, { why: 'stopped' });
  assert.match(text, /TIME_WAIT +1400/);
  assert.match(text, /BOUND +20/);
  assert.match(text, /dynamic ports held at most: 450 \(IPv4\) of 16188 that could be handed out \(16384 in the range, 196 excluded\)/);
  assert.match(report(null, null, null), /the sampler left no peaks/);
});

test('the processes at a later ports peak keep the names read at an earlier one, and one not named yet is named when it comes', async () => {
  const dir = tmpDir('centaur-sockets-');
  let t = 0;
  let calls = 0;
  let asked = 0;
  // Second i holds ports 50001..50001+i, all process 9's; from second 6 process 11 holds one more. The ports peak rises
  // every sample, as in a ramp, faster than names are read (at most every 5 s).
  const row = (port, pid) => `  TCP    127.0.0.1:${port}        127.0.0.1:49700        ESTABLISHED     ${pid}\n`;
  const table = () => {
    const i = calls;
    calls += 1;
    if (i === 7) fs.writeFileSync(path.join(dir, 'stop'), '');
    let text = '';
    for (let p = 0; p <= i; p += 1) text += row(50001 + p, 9);
    if (i >= 6) text += row(51000, 11);
    return text;
  };
  const names = () => { asked += 1; return asked === 1 ? { 9: 'chrome.exe' } : { 9: 'chrome.exe', 11: 'node.exe' }; };
  await sample({ dir, every: 1000, limitMs: 60_000, range: { start: 49152, count: 16384 }, table, names, now: () => t, sleep: async (ms) => { t += ms; } });
  const peak = JSON.parse(fs.readFileSync(path.join(dir, 'peak.json'), 'utf8'));
  assert.deepEqual(peak.max['ports v4'], { n: 9, atSec: 7 });
  assert.deepEqual(peak.atPortsPeak, { atSec: 7, byPid: { 9: 8, 11: 1 }, names: { 9: 'chrome.exe', 11: 'node.exe' } });
  // Read once for 9 at the first peak, once more when 11 first held a port: not at every peak.
  assert.equal(asked, 2);
});

/** A ramp: at second i the table holds ports for `pidsAt(i)` (pid → how many), and the stop arrives during read `stopAt`. */
async function ramp({ pidsAt, stopAt, names }) {
  const dir = tmpDir('centaur-sockets-');
  let t = 0;
  let calls = 0;
  const askedAt = [];
  const table = () => {
    const i = calls;
    calls += 1;
    if (i === stopAt) fs.writeFileSync(path.join(dir, 'stop'), '');
    let text = '';
    for (const [pid, n] of Object.entries(pidsAt(i))) for (let k = 0; k < n; k += 1) text += `  TCP    127.0.0.1:${50001 + 1000 * Number(pid) + k}        127.0.0.1:49700        ESTABLISHED     ${pid}\n`;
    return text;
  };
  await sample({ dir, every: 1000, limitMs: 60_000, range: { start: 49152, count: 16384 }, table, names: () => { askedAt.push(t); return names(askedAt.length); }, now: () => t, sleep: async (ms) => { t += ms; } });
  return { peak: JSON.parse(fs.readFileSync(path.join(dir, 'peak.json'), 'utf8')), askedAt, done: JSON.parse(fs.readFileSync(path.join(dir, 'done.json'), 'utf8')) };
}

test('a process that first holds ports within 5 s of the last tasklist read is named when the sampler stops', async () => {
  // Process 9 from second 0; process 11 from second 2, as a new chrome.exe starts with each test file; the peak rises
  // until second 4 and the stop comes then, before tasklist may be read again.
  const { peak, askedAt, done } = await ramp({
    pidsAt: (i) => (i < 2 ? { 9: i + 1 } : { 9: i + 1, 11: i }),
    stopAt: 4,
    names: (n) => (n === 1 ? { 9: 'node.exe' } : { 9: 'node.exe', 11: 'chrome.exe' }),
  });
  assert.equal(done.why, 'stopped');
  assert.deepEqual(peak.atPortsPeak, { atSec: 4, byPid: { 9: 5, 11: 4 }, names: { 9: 'node.exe', 11: 'chrome.exe' } });
  // Once at the first peak, once when the sampler stopped: the 5 s between reads still holds while it runs.
  assert.deepEqual(askedAt, [0, 5000]);
});

test('a process tasklist cannot name is asked about at most every 5 s while it stays at the peak, and once more at the stop', async () => {
  // Process 12 holds ports at every peak, and tasklist never lists it (it ended, or tasklist cannot see it).
  const { peak, askedAt } = await ramp({ pidsAt: (i) => ({ 9: i + 1, 12: 1 }), stopAt: 8, names: () => ({ 9: 'chrome.exe' }) });
  assert.deepEqual(peak.atPortsPeak, { atSec: 8, byPid: { 9: 9, 12: 1 }, names: { 9: 'chrome.exe' } });
  assert.deepEqual(askedAt, [0, 5000, 9000]);
});

test('a name tasklist gave stays with its process when a later read no longer lists it', async () => {
  // Process 9 is named at the first peak; at second 6 process 13 joins, and when tasklist is read for it, 9 has just
  // ended (its entries were still in the table that made the peak).
  const { peak, askedAt } = await ramp({
    pidsAt: (i) => (i < 6 ? { 9: i + 1 } : { 9: i + 1, 13: 1 }),
    stopAt: 7,
    names: (n) => (n === 1 ? { 9: 'chrome.exe' } : { 13: 'node.exe' }),
  });
  assert.deepEqual(peak.atPortsPeak, { atSec: 7, byPid: { 9: 8, 13: 1 }, names: { 9: 'chrome.exe', 13: 'node.exe' } });
  assert.deepEqual(askedAt, [0, 6000]);
});

test('typeperf: the nonpaged pool in bytes from its CSV line, null when it printed no value', () => {
  const out = '\r\n"(PDH-CSV 4.0)","\\\\RUNNER\\Memory\\Pool Nonpaged Bytes"\r\n"12/05/2026 23:00:00.123","412516352.000000"\r\nExiting, please wait...\r\nThe command completed successfully.\r\n';
  assert.equal(parseTypeperf(out), 412516352);
  assert.equal(parseTypeperf('Error: No valid counters.'), null);
});

test('the sampler reads the nonpaged pool at most every ten seconds, and keeps its first, peak and last values', async () => {
  const dir = tmpDir('centaur-sockets-');
  let t = 0;
  let calls = 0;
  const reads = [];
  const table = () => { calls += 1; if (calls === 13) fs.writeFileSync(path.join(dir, 'stop'), ''); return ''; };
  // typeperf takes a second; that second is not the table's read time.
  const pool = () => { reads.push(t); t += 1000; return [300e6, 500e6, 400e6][reads.length - 1]; };
  await sample({ dir, every: 2000, limitMs: 60_000, range: null, table, pool, now: () => t, sleep: async (ms) => { t += ms; } });
  // Samples start every two seconds plus the pool's second when it is read: 0, 3, 5, 7, 9, 11, 14 ... 22 s.
  assert.deepEqual(reads, [0, 11_000, 22_000]);
  const peak = JSON.parse(fs.readFileSync(path.join(dir, 'peak.json'), 'utf8'));
  assert.deepEqual(peak.pool, { first: { n: 300e6, atSec: 0 }, max: { n: 500e6, atSec: 11 }, last: { n: 400e6, atSec: 22 } });
  assert.equal(peak.slowestMs, 0);
  const rows = fs.readFileSync(path.join(dir, 'samples.tsv'), 'utf8').replace(/\n$/, '').split('\n').map((l) => l.split('\t'));
  assert.equal(rows[0].at(-1), 'pool_mb');
  assert.deepEqual(rows.slice(1).map((r) => r.at(-1)), ['286.1', '', '', '', '', '476.8', '', '', '', '', '381.5', '', '']);
  assert.match(report(peak, null, { why: 'stopped' }), /nonpaged pool during the e2e step: first 286\.1 MB, peak 476\.8 MB at 11 s, last 381\.5 MB/);
});

/** P(X >= a) exactly, X the random arm's share of a + b failures over n1 and n2 connects (BigInt counts). */
function exactGreater(a, n1, b, n2) {
  const choose = (n, k) => { if (k < 0 || k > n) return 0n; let r = 1n; for (let i = 1n; i <= BigInt(k); i += 1n) r = (r * (BigInt(n) - BigInt(k) + i)) / i; return r; };
  const k = a + b;
  let top = 0n;
  for (let x = a; x <= Math.min(k, n1); x += 1) top += choose(n1, x) * choose(n2, k - x);
  const all = choose(n1 + n2, k);
  // Twelve significant digits of a ratio of big integers.
  return Number((top * 10n ** 12n) / all) / 1e12;
}

test('one-sided Fisher exact: the chance of at least this many failures in the random arm if both arms fail alike', () => {
  // Tables small enough to count by hand.
  assert.ok(Math.abs(fisherGreater(3, 3, 0, 3) - 1 / 20) < 1e-12);
  assert.ok(Math.abs(fisherGreater(2, 4, 1, 4) - 0.5) < 1e-12);
  // Below the mean: 1 of 3 failures where 1.5 is the mean, P(X >= 1) = 1 - P(X = 0) = 1 - 4/56.
  assert.ok(Math.abs(fisherGreater(1, 4, 2, 4) - 52 / 56) < 1e-12);
  assert.equal(fisherGreater(0, 100, 0, 100), 1);
  assert.equal(fisherGreater(0, 100, 4, 100), 1);
  // Every table of two small arms, unequal, against the exact count.
  const wrong = [];
  for (let a = 0; a <= 9; a += 1) for (let b = 0; b <= 13; b += 1) {
    const exact = exactGreater(a, 9, b, 13);
    if (Math.abs(fisherGreater(a, 9, b, 13) - exact) > 1e-9) wrong.push(`${a} of 9 against ${b} of 13: ${fisherGreater(a, 9, b, 13)}, not ${exact}`);
  }
  assert.deepEqual(wrong, []);
  // Equal arms of 36,000: 5 against 0 is the product of five halves (a little under), 7 against 0 the first below 0.01.
  const five = [0, 1, 2, 3, 4].reduce((p, i) => (p * (36000 - i)) / (72000 - i), 1);
  assert.ok(Math.abs(fisherGreater(5, 36000, 0, 36000) - five) < 1e-12);
  assert.ok(fisherGreater(6, 36000, 0, 36000) > 0.01);
  assert.ok(fisherGreater(7, 36000, 0, 36000) < 0.01);
  // 10 against 1: about the binomial tail 12/2048.
  assert.ok(Math.abs(fisherGreater(10, 36000, 1, 36000) - 12 / 2048) < 1e-4);
  // Thousands of failures in each arm do not overflow.
  const p = fisherGreater(3000, 70000, 2900, 70000);
  assert.ok(p > 0 && p < 1, String(p));
  // Far below the mean the first term of the upper tail is too small for a double; the answer is still about 1.
  assert.ok(fisherGreater(100, 71430, 5000, 71430) > 1 - 1e-9, String(fisherGreater(100, 71430, 5000, 71430)));
  assert.ok(fisherGreater(611, 71430, 1283, 71430) > 1 - 1e-9);
});

const arm = (attempts, errors = {}) => ({ attempts, first: 0, errors });
const NOBUFS = 'NoBufferSpaceAvailable (10055)';
const REFUSED = 'ConnectionRefused (10061)';

test('the probe\'s verdict follows fixed rules, on connect failures only: the option first, the controls only when they fail with WSAENOBUFS or like the random arm, H4 only on WSAENOBUFS with p < 0.01', () => {
  const v = (random, control) => probeVerdict({ random, control });
  assert.equal(v(arm(0), arm(0)).rule, 'no-connects');
  // H4: the random arm's WSAENOBUFS against the control's, p < 0.01 (7 against 0 is the least at equal arms).
  assert.equal(v(arm(36000, { [NOBUFS]: 8 }), arm(36000)).rule, 'supported');
  assert.equal(v(arm(36000, { [NOBUFS]: 12 }), arm(36000, { [NOBUFS]: 1 })).rule, 'supported');
  assert.equal(v(arm(36000, { [NOBUFS]: 5 }), arm(36000)).rule, 'inconclusive');   // p = 0.031
  // Controls that fail otherwise, where the arms differ: the random-port effect, with the control's codes beside it.
  const besides = v(arm(36000, { [NOBUFS]: 40 }), arm(36000, { 'AddressAlreadyInUse (10048)': 2 }));
  assert.equal(besides.rule, 'supported');
  assert.match(besides.text, /control.*AddressAlreadyInUse \(10048\) x2/);
  assert.equal(v(arm(71430, { [NOBUFS]: 300 }), arm(71430, { 'connect took over 5 s': 2 })).rule, 'supported');
  // One WSAENOBUFS among the control's failures is not the controls failing with it.
  assert.equal(v(arm(36000, { [NOBUFS]: 40 }), arm(36000, { [NOBUFS]: 1, [REFUSED]: 1 })).rule, 'supported');
  // H4 is about WSAENOBUFS: other failures do not carry 6 of them past p < 0.01 (6 against 0 is 0.016).
  assert.equal(v(arm(36000, { [NOBUFS]: 6, [REFUSED]: 50 }), arm(36000)).rule, 'other-error');
  // Nor do 4, however unequal the arms make p.
  assert.equal(v(arm(1000, { [NOBUFS]: 4 }), arm(1_000_000)).rule, 'inconclusive');
  // Controls that fail with WSAENOBUFS too: a random arm that still fails far more is H4, with the control's beside it.
  const strong = v(arm(71430, { [NOBUFS]: 300 }), arm(71430, { [NOBUFS]: 2 }));
  assert.equal(strong.rule, 'supported');
  assert.match(strong.text, /control's 2/);
  // When the arms do not separate, the probe says it cannot tell a common cause from the random port.
  const controls = v(arm(36000, { [NOBUFS]: 3 }), arm(36000, { [NOBUFS]: 3 }));
  assert.equal(controls.rule, 'controls');
  assert.match(controls.text, /does not separate/);
  assert.match(controls.text, /ports or buffers/);
  assert.doesNotMatch(controls.text, /says nothing about H4|not the random port/);
  const alike = v(arm(36000, { [REFUSED]: 5 }), arm(36000, { [REFUSED]: 6 }));
  assert.equal(alike.rule, 'controls');
  assert.match(alike.text, /does not separate/);
  assert.doesNotMatch(alike.text, /not the random port/);
  // Random ports fail more, but not with the e2e's error (as random ports meeting TIME_WAIT 4-tuples might).
  assert.equal(v(arm(36000, { [REFUSED]: 9, [NOBUFS]: 4 }), arm(36000)).rule, 'other-error');
  assert.equal(v(arm(71430, { [REFUSED]: 1283 }), arm(71430, { [REFUSED]: 611 })).rule, 'other-error');
  // Only connect failures count: a failed read, or a socket that could not be made, is not a failed connect.
  assert.equal(v(arm(71430, { [NOBUFS]: 300 }), arm(71430, { 'read: TimedOut (10060)': 2 })).rule, 'supported');
  assert.equal(v(arm(36000, { [NOBUFS]: 5, [`read: ${NOBUFS}`]: 9, [`socket: ${NOBUFS}`]: 9 }), arm(36000)).rule, 'inconclusive');
  // An option that could not be set: no verdict, whatever else failed.
  for (const random of [arm(71430, { 'option: InvalidArgument (10022)': 71430 }), arm(71430, { [NOBUFS]: 9, 'option: InvalidArgument (10022)': 1 })]) {
    const o = v(random, arm(71430));
    assert.equal(o.rule, 'option');
    assert.match(o.text, /^no verdict: the option could not be set/);
  }
  // A connect needs a socket: those that failed before it are not connects. An arm whose sockets all failed made none,
  // and failures only before or after the connect are no verdict, not none.
  const noSockets = v(arm(71429, { [`socket: ${NOBUFS}`]: 71429 }), arm(71429));
  assert.equal(noSockets.rule, 'no-connects');
  assert.match(noSockets.text, /71429 failed before the connect/);
  assert.equal(v(arm(71429, { [`socket: ${NOBUFS}`]: 20 }), arm(71429)).rule, 'other-stage');
  assert.equal(v(arm(71429), arm(71429, { 'read: TimedOut (10060)': 3 })).rule, 'other-stage');
  // None in either arm refutes nothing; one failure in either arm is not none.
  const none = v(arm(36000), arm(36000));
  assert.equal(none.rule, 'none');
  assert.match(none.text, /does not refute H4/);
  assert.equal(v(arm(36000), arm(36000, { [REFUSED]: 1 })).rule, 'inconclusive');
  assert.equal(v(arm(36000, { [REFUSED]: 1 }), arm(36000)).rule, 'inconclusive');
});

test('the probe\'s report: both arms\' counts by error, the Fisher p, what the e2e\'s rate expected, how it stopped, and the verdict line last', () => {
  const probe = {
    windows: '10.0.26100.0', perArm: 71429, budgetSec: 300, listeners: 251, width: 6, stoppedBy: 'target', elapsedMs: 41000,
    timeWaitBefore: 1300, timeWaitAfter: 120000, poolBefore: 300e6, poolAfter: 350e6,
    random: arm(71430, { [NOBUFS]: 9, 'read: ConnectionReset (10054)': 1 }), control: arm(71430),
  };
  assert.equal(E2E_RATE, 1.4e-4);
  const text = probeReport(probe);
  assert.match(text, /251 listeners for each arm/);
  assert.match(text, /random port .*: 9 of 71430 connects failed \(NoBufferSpaceAvailable \(10055\) x9\); besides: read: ConnectionReset \(10054\) x1/);
  assert.match(text, /control .*:\s+0 of 71430 connects failed/);
  assert.match(text, /stopped on reaching 71430 per arm/);
  assert.match(text, /expected in the random arm at the e2e's rate of 1\.4e-4 per connect: 10\.0/);
  assert.match(text, /one-sided Fisher exact p that the random arm fails more: connects 0\.00[0-9]+; WSAENOBUFS alone 0\.00[0-9]+; with 0 in the control, p < 0\.01 needs 7 or more WSAENOBUFS in the random arm/);
  assert.match(text, /nonpaged pool: 286\.1 MB before, 333\.8 MB after/);
  assert.match(text.trim().split('\n').at(-1), /^verdict: H4 supported/);
  // A run the time budget cut short says by how much.
  const short = probeReport({ ...probe, stoppedBy: 'time', random: arm(20000), control: arm(20000) });
  assert.match(short, /stopped by the time budget \(300 s\) at 20000 per arm of the 71429 aimed for.* short of the 5 failures wanted/);
  assert.match(short.trim().split('\n').at(-1), /^verdict: no failures in either arm/);
  // What a probe stopped from outside (its step's time limit, a cancel) or by an error wrote last, and the verdict on that.
  const partial = probeReport({ ...probe, stoppedBy: 'running', elapsedMs: 95000, timeWaitAfter: null, poolAfter: null });
  assert.match(partial, /did not finish: these are the counts it wrote last, 95\.0 s in/);
  assert.match(partial.trim().split('\n').at(-1), /^verdict: /);
  const failed = probeReport({ ...probe, stoppedBy: 'error: Exception calling ".ctor": An attempt was made to access a socket', random: arm(0), control: arm(0) });
  assert.match(failed, /stopped on an error: Exception calling "\.ctor": An attempt was made to access a socket/);
  assert.match(failed.trim().split('\n').at(-1), /^verdict: no verdict: an arm made no connects/);
  // Far fewer failures in the random arm: p is about 1, not 0.
  assert.match(probeReport({ ...probe, random: arm(71430, { [REFUSED]: 100 }), control: arm(71430, { [REFUSED]: 5000 }) }), /fails more: connects 1\.000/);
  assert.match(probeReport(null), /the probe left no result/);
  // A hand-summed file may hold an arm as null: the report still prints.
  assert.match(probeReport({ ...probe, random: null, control: null }), /verdict: no verdict: an arm made no connects/);
});
