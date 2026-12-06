// README shows what `centaur watch --demo --once --no-color` prints. The sample is the demo's output with only the
// clock free: the demo dates its sessions from the moment it writes them, so the HH:MM at the start of a line moves,
// and the waits and the time at work on the last two lines (⚑, ●) are measured against the clock when the lines are
// drawn, so they grow with however long the run took. Every other character, the durations inside the turn too, is what
// the command prints. A change to the demo or to watch's words fails here until the README block is copied again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'bin', 'centaur.js');
const INTRO = '`watch --demo --once --no-color`로 본 모습이다.';

/** The fenced block that follows the sentence introducing the sample, as lines. */
function readmeSample() {
  const lines = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes(INTRO));
  assert.ok(at >= 0, `README has no line with ${INTRO}`);
  const open = lines.findIndex((l, i) => i > at && l.startsWith('```'));
  const close = lines.findIndex((l, i) => i > open && l.startsWith('```'));
  assert.ok(open > at && close > open, 'README has no fenced block after the sample\'s sentence');
  return lines.slice(open + 1, close);
}

const clockFree = (lines) => lines.map((l) => l.replace(/^\d{2}:\d{2}(?= )/, 'HH:MM')
  .replace(/^([⚑●] .*)$/u, (line) => line.replace(/\d+(?=[분초])/gu, 'N')));

test('README\'s watch --demo --once sample is what the command prints, clock times aside', () => {
  const res = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color', '--lang', 'ko'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  assert.equal(res.status, 0, res.stderr);
  const printed = res.stdout.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  assert.deepEqual(clockFree(readmeSample()), clockFree(printed));
});
