#!/usr/bin/env node
// Runs the audit's reproduction scripts against a checkout, one after another.
//
//   node test/audit/run.mjs [checkout] [--json <file>] [id | group …]
//
// Each <group>-<n>.mjs in this directory reproduces one finding of the audit of commit 0851be3
// (groups: windows, security, gate-hooks, core, product). A script loads everything from the
// checkout it is given, runs the finding's own inputs and close variations of them, and prints one
// final line: FIXED (exit 0), PARTIAL (exit 3: some input is still wrong, named in the line),
// OPEN (exit 1) or UNDECIDED (exit 2: its own control failed, so it cannot say). LEDGER_VERBOSE=1
// lists every case on stderr. Every script prints OPEN on the audited commit:
//   git archive 0851be3 | tar -x -C <dir> && node test/audit/run.mjs <dir>
// Some scripts start a tower or drive Chromium (Playwright), and gate-hooks-3 needs Linux with
// `unshare` for half of its cases; none writes into the checkout. The whole set takes a few minutes.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const at = argv.indexOf('--json');
const jsonOut = at === -1 ? null : argv[at + 1];
if (at !== -1) argv.splice(at, 2);
const checkout = path.resolve(argv[0] && !/^(windows|security|gate-hooks|core|product)(-\d+)?$/.test(argv[0]) ? argv.shift() : '.');
const only = argv;
if (!fs.existsSync(path.join(checkout, 'src', 'core'))) { console.error(`${checkout} is not a checkout of this repository`); process.exit(2); }

const GROUPS = ['windows', 'security', 'gate-hooks', 'core', 'product'];
const parts = (id) => [GROUPS.indexOf(id.replace(/-\d+$/, '')), Number(/\d+$/.exec(id)[0])];
const ids = fs.readdirSync(here).filter((f) => /^(windows|security|gate-hooks|core|product)-\d+\.mjs$/.test(f)).map((f) => f.slice(0, -4))
  .filter((id) => only.length === 0 || only.some((p) => id === p || id.startsWith(`${p}-`)))
  .sort((a, b) => { const [ga, na] = parts(a); const [gb, nb] = parts(b); return ga - gb || na - nb; });
if (!ids.length) { console.error(`no script matches ${only.join(' ')}`); process.exit(2); }

const VERDICT = { 0: 'FIXED', 1: 'OPEN', 2: 'UNDECIDED', 3: 'PARTIAL' };
const run = (id) => new Promise((resolve) => {
  const started = process.hrtime.bigint();
  const child = spawn(process.execPath, [path.join(here, `${id}.mjs`), checkout], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  const timer = setTimeout(() => child.kill('SIGKILL'), 240_000);
  child.on('close', (code, signal) => {
    clearTimeout(timer);
    const last = out.trim().split('\n').pop() ?? '';
    const verdict = /^(FIXED|OPEN|PARTIAL|UNDECIDED)\b/.exec(last)?.[1] ?? null;
    const seconds = Number((process.hrtime.bigint() - started) / 1_000_000n) / 1000;
    // A verdict whose exit code says otherwise is no verdict.
    resolve({ id, verdict: verdict && VERDICT[code] === verdict ? verdict : null, exit: code, signal, line: last, seconds, stderr: verdict ? '' : err });
  });
});

const results = [];
for (const id of ids) {
  const r = await run(id);
  results.push(r);
  console.log(`${id.padEnd(14)} ${(r.verdict ?? 'NO VERDICT').padEnd(10)} ${r.seconds.toFixed(1).padStart(5)} s  ${r.line.slice(0, 160)}`);
}
const tally = {};
for (const r of results) tally[r.verdict ?? 'none'] = (tally[r.verdict ?? 'none'] ?? 0) + 1;
console.log(`\n${Object.entries(tally).map(([k, n]) => `${k} ${n}`).join(' · ')} — ${results.length} script(s) against ${checkout}`);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ checkout, tally, results }, null, 1));
process.exit(results.every((r) => r.verdict === 'FIXED') ? 0 : 1);
