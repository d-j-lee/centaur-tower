#!/usr/bin/env node
// Cross-platform test launcher: collects *.test.js under test/<suite> and hands them to `node --test`.
// (Directory/glob arguments to `node --test` behave differently across Node 20/22 and across shells.)
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const suite = process.argv[2] || 'unit';
const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const p = join(dir, name);
  return statSync(p).isDirectory() ? walk(p) : name.endsWith('.test.js') ? [p] : [];
});
// Relative to the repository, which is the child's cwd: newer Node versions read these arguments as glob
// patterns, and an absolute path through a directory named "app [v2]" matched nothing — zero tests, exit 0.
const files = walk(join(root, 'test', suite)).sort().map((f) => relative(root, f));
if (!files.length) { console.error(`no tests found in test/${suite}`); process.exit(1); }

const extra = process.argv.slice(3);
// A second, machine-readable report tells us how many tests actually ran; a run of nothing must not pass.
const own = !extra.some((a) => a.startsWith('--test-reporter'));
const tap = join(tmpdir(), `centaur-test-${process.pid}.tap`);
const reporters = own
  ? [`--test-reporter=${process.stdout.isTTY ? 'spec' : 'tap'}`, '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${tap}`]
  : [];
const res = spawnSync(process.execPath, ['--test', ...reporters, ...extra, ...files], { stdio: 'inherit', cwd: root });
let status = res.status ?? 1;
if (own) {
  let ran = null;
  try { ran = Number(/^# tests (\d+)$/m.exec(readFileSync(tap, 'utf8'))?.[1] ?? NaN); } catch { /* no report written */ }
  rmSync(tap, { force: true });
  if (status === 0 && !(ran > 0)) { console.error(`no test ran in test/${suite} (${files.length} file(s) found)`); status = 1; }
}
process.exit(status);
