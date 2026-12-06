// GUIDE shows what `centaur watch --demo --once --no-color` prints. The sample is the demo's output with only the
// clock free: the demo dates its sessions from the moment it writes them, so the HH:MM at the start of a line moves, and
// the waits and the time at work on the last two lines (⚑, ●) are measured against the clock when the lines are drawn,
// so they grow with however long the run took. Only the numbers of those durations are free: their units stay in the
// compared text ("⏱분 ⏱초"), a number written with a leading zero ("07분") is not one number there, and the numbers,
// read as seconds, are held to GUIDE's: never less, and more by at most the
// run's own length, rounded up to whole seconds (the demo dates those sessions whole minutes back, so a wait said in
// minutes moves only after a minute of run time). Every other character, the durations inside the turn too, is what the
// command prints. A change to the demo or to watch's words fails here until the GUIDE block is copied again, with one
// allowance: a demo change that adds no more than the run's length to a wait on the last two lines passes. A run slow
// enough to carry a wait into the next unit (the approval's "0초" past a minute) fails as a change of words.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'bin', 'centaur.js');
const INTRO = '`watch --demo --once --no-color`로 본 모습이다.';

/** The fenced block that follows the sentence introducing the sample, as lines. */
function readmeSample() {
  const lines = fs.readFileSync(path.join(ROOT, 'docs', 'GUIDE.md'), 'utf8').split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes(INTRO));
  assert.ok(at >= 0, `GUIDE has no line with ${INTRO}`);
  const open = lines.findIndex((l, i) => i > at && l.startsWith('```'));
  const close = lines.findIndex((l, i) => i > open && l.startsWith('```'));
  assert.ok(open > at && close > open, 'GUIDE has no fenced block after the sample\'s sentence');
  return lines.slice(open + 1, close);
}

const UNIT = { 일: 86_400, 시간: 3600, 분: 60, 초: 1 };
const DURATION = /\d+(?:일|시간|분|초)(?: \d+(?:일|시간|분|초))*/gu;

/**
 * A line with its clock time as HH:MM and, on the last two lines (⚑, ●), each duration's numbers as ⏱ ("7분" → "⏱분",
 * "5분 13초" → "⏱분 ⏱초", but "07분" → "⏱⏱분"); `seconds` holds those durations in the order they come.
 */
function clockFree(line) {
  const text = line.replace(/^\d{2}:\d{2}(?= )/, 'HH:MM');
  if (!/^[⚑●] /u.test(text)) return { text, seconds: [] };
  const seconds = [];
  const masked = text.replace(DURATION, (run) => {
    seconds.push([...run.matchAll(/(\d+)(일|시간|분|초)/gu)].reduce((s, [, n, unit]) => s + Number(n) * UNIT[unit], 0));
    return run.replace(/[1-9]\d*|0/gu, '⏱');
  });
  return { text: masked, seconds };
}

test('GUIDE\'s watch --demo --once sample is what the command prints, its clock aside: the waits on the last two lines only grow, by no more than the run took', () => {
  const started = performance.now();
  const res = spawnSync(process.execPath, [CLI, 'watch', '--demo', '--once', '--no-color', '--lang', 'ko'], { encoding: 'utf8', cwd: ROOT, timeout: 60_000 });
  const ran = Math.ceil((performance.now() - started) / 1000);
  assert.equal(res.status, 0, res.stderr);
  const printed = res.stdout.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').map(clockFree);
  const readme = readmeSample().map(clockFree);
  assert.deepEqual(printed.map((l) => l.text), readme.map((l) => l.text));
  readme.forEach((line, i) => line.seconds.forEach((want, j) => {
    const got = printed[i].seconds[j];
    assert.ok(got >= want && got <= want + ran, `line ${i + 1}, duration ${j + 1}: ${got} s printed where GUIDE says ${want} s, and the run took at most ${ran} s`);
  }));
});
