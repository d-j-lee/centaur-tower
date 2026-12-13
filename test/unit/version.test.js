// Claude Code versions as a registry entry or a transcript record writes them, compared against the two versions a
// feature needs: Interrupt hooks (2.1.335) and the waiter's asyncRewake wake (2.1.345). Pure: no `claude --version`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { versionParts, compareVersions, versionAtLeast, INTERRUPT_MIN_CLAUDE, WAKE_MIN_CLAUDE } from '../../src/core/version.js';

test('the two thresholds are named, and each reads as a version', () => {
  assert.equal(INTERRUPT_MIN_CLAUDE, '2.1.335');
  assert.equal(WAKE_MIN_CLAUDE, '2.1.345');
  assert.deepEqual(versionParts(INTERRUPT_MIN_CLAUDE), [2, 1, 335]);
  assert.deepEqual(versionParts(WAKE_MIN_CLAUDE), [2, 1, 345]);
});

test('versionParts reads major.minor.patch as written by Claude Code; any other form is not known (null)', () => {
  const table = [
    // [input, parts]
    ['2.1.345', [2, 1, 345]],
    ['2.1.332', [2, 1, 332]],
    ['0.0.0', [0, 0, 0]],
    ['10.20.300', [10, 20, 300]],
    // Not known: empty, too few or too many parts, words, a suffix or prefix of any kind, spaces, odd numbers.
    ['', null],
    ['2.1', null],
    ['2', null],
    ['2.1.345.1', null],
    ['abc', null],
    ['2.1.x', null],
    ['2.1.345-beta', null],
    ['2.1.345-beta.1', null],
    ['2.1.345+build', null],
    ['2.1.346 (Claude Code)', null],
    ['v2.1.345', null],
    [' 2.1.345', null],
    ['2.1.345 ', null],
    ['2.1.345\n', null],
    ['2..345', null],
    ['2.1.-1', null],
    ['02.1.345', null],
    ['2.01.345', null],
    ['2.1.0345', null],
    ['2.1.99999999999999999999', null],
    ['２.１.３４５', null],
    [`${'1'.repeat(100_000)}.1.1`, null],   // longer than any version: not read at all
    // The length alone decides these: every number in them is a safe integer. 32 characters are read, 33 are not.
    ['1234567890123.1234567890123.1234', [1234567890123, 1234567890123, 1234]],
    ['1234567890123.1234567890123.12345', null],
    ['9007199254740991.9007199254740991.1', null],
    // Not a string at all.
    [null, null],
    [undefined, null],
    [2.1, null],
    [21345, null],
    [['2', '1', '345'], null],
    [{ major: 2 }, null],
    [true, null],
  ];
  for (const [input, parts] of table) assert.deepEqual(versionParts(input), parts, JSON.stringify(input) ?? String(input));
});

test('compareVersions orders by major, then minor, then patch, as numbers; either side not known is null', () => {
  const table = [
    // [a, b, order]
    ['2.1.345', '2.1.345', 0],
    ['2.1.346', '2.1.345', 1],
    ['2.1.344', '2.1.345', -1],
    ['2.1.1000', '2.1.999', 1],            // numbers, not text: '1000' < '999' as text
    ['2.2.0', '2.1.999', 1],
    ['3.0.0', '2.99.999', 1],
    ['1.99.999', '2.0.0', -1],
    ['2.10.0', '2.9.0', 1],
    ['2.1.345-beta', '2.1.345', null],
    ['2.1.345', '', null],
    [null, '2.1.345', null],
    ['abc', 'abc', null],                  // not known is not equal to itself
  ];
  for (const [a, b, order] of table) assert.equal(compareVersions(a, b), order, `${a} vs ${b}`);
});

test('versionAtLeast answers true, false, or null when either version is not known — never a guess', () => {
  const table = [
    // [version, min, answer]
    ['2.1.335', INTERRUPT_MIN_CLAUDE, true],
    ['2.1.334', INTERRUPT_MIN_CLAUDE, false],
    ['2.1.332', INTERRUPT_MIN_CLAUDE, false],
    ['2.1.346', INTERRUPT_MIN_CLAUDE, true],
    ['2.1.345', WAKE_MIN_CLAUDE, true],
    ['2.1.344', WAKE_MIN_CLAUDE, false],
    ['2.1.340', WAKE_MIN_CLAUDE, false],
    ['2.1.346', WAKE_MIN_CLAUDE, true],
    ['2.2.0', WAKE_MIN_CLAUDE, true],
    ['3.0.0', WAKE_MIN_CLAUDE, true],
    ['1.9.999', WAKE_MIN_CLAUDE, false],
    // Not known: the version, or the threshold.
    ['', WAKE_MIN_CLAUDE, null],
    ['2.1', WAKE_MIN_CLAUDE, null],
    ['abc', WAKE_MIN_CLAUDE, null],
    ['2.1.346-beta', WAKE_MIN_CLAUDE, null],
    ['2.1.346 (Claude Code)', WAKE_MIN_CLAUDE, null],
    [null, WAKE_MIN_CLAUDE, null],
    [undefined, INTERRUPT_MIN_CLAUDE, null],
    ['2.1.346', '', null],
    ['2.1.346', undefined, null],
  ];
  for (const [v, min, answer] of table) assert.equal(versionAtLeast(v, min), answer, `${JSON.stringify(v)} ≥ ${JSON.stringify(min)}`);
});
