// scripts/sockets.js: what Windows' socket table holds while the e2e suite runs (CI evidence for ERR_NO_BUFFER_SPACE,
// docs/VERIFICATION.md). The tables here are written in the shape Windows prints them: `netstat -anoq` (-q adds the
// BOUND ports that hold a port without a connection) and `netsh int ipv4 show dynamicport|excludedportrange`, whose
// dynamic-range lines are the ones CI printed (run 47578625524).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { parseNetstat, parseDynamicRange, parseExcluded, usablePorts, summarize, Peaks, sample, report } from '../../scripts/sockets.js';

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
