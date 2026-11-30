#!/usr/bin/env node
// Cross-platform test launcher: collects *.test.js under test/<suite> and hands them to `node --test`.
// (Directory/glob arguments to `node --test` behave differently across Node 20/22 and across shells.)
import { readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const suite = process.argv[2] || 'unit';
const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const p = join(dir, name);
  return statSync(p).isDirectory() ? walk(p) : name.endsWith('.test.js') ? [p] : [];
});
const files = walk(join(root, 'test', suite)).sort();
if (!files.length) { console.error(`no tests found in test/${suite}`); process.exit(1); }
const extra = process.argv.slice(3);
const res = spawnSync(process.execPath, ['--test', ...extra, ...files], { stdio: 'inherit', cwd: root });
process.exit(res.status ?? 1);
