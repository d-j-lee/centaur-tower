// A script a person runs is started by whatever path leads to it: through a symbolic link, or a Windows junction, to the
// folder it is in, too. Node loads it by its real path, so a script that compares that with the path as typed takes
// itself for imported, does nothing and exits 0. scripts/started.js is the one place that tells.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Each with arguments that read and start nothing (no claude is looked for), and what it says to them.
const SCRIPTS = [
  ['test/measure/count-relations.mjs', ['--help'], 0, /^Counts how far your Claude Code sessions really meet/],
  ['test/measure/compare-trees.mjs', ['--help'], 0, /^\S/],
  ['test/measure/perf-kit.mjs', ['--help'], 0, /^The speed kit/],
  ['test/measure/live-claude.mjs', ['--help'], 0, /^\S/],
  ['scripts/install-smoke.js', [], 2, /^install-smoke: /],
  ['scripts/sockets.js', ['probe'], 0, /^\S/],
  ['scripts/dj-sync.js', ['--help'], 0, /^Usage: node scripts\/dj-sync\.js/],
];

test('a script started through a link to the checkout says what it says when started by its own path', (t) => {
  const base = tmpDir('centaur-started-');
  const link = path.join(base, 'checkout');
  try { fs.symlinkSync(ROOT, link, 'junction'); } catch (err) { t.skip(`no link can be made here (${err.code})`); return; }
  t.after(() => fs.unlinkSync(link));                        // it leads to this checkout: gone before its folder is deleted
  // Nothing of this machine's is in reach of it: a home, a config folder, a state folder and a temp folder of its own.
  const env = { ...process.env, HOME: base, USERPROFILE: base, CENTAUR_HOME: path.join(base, 'state'), CLAUDE_CONFIG_DIR: path.join(base, 'claude'), TMPDIR: base, TEMP: base, TMP: base };
  const run = (root, [file, args]) => { const r = spawnSync(process.execPath, [path.join(root, file), ...args], { encoding: 'utf8', env }); return { status: r.status, said: `${r.stdout}${r.stderr}` }; };
  for (const script of SCRIPTS) {
    const [file, , status, says] = script;
    const own = run(ROOT, script);
    assert.equal(own.status, status, `${file}: ${own.said}`);
    assert.match(own.said, says, file);
    assert.deepEqual(run(link, script), own, `${file} through the link`);
  }
});

test('one place tells a script that was started from one that is imported: no other reads the path node was started with', () => {
  const files = ['scripts', 'test/measure'].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => /\.m?js$/.test(f)).map((f) => `${dir}/${f}`));
  assert.deepEqual(files.filter((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').includes('process.argv[1]')), ['scripts/started.js']);
});
