// Every policy key (GUIDE: 정책): its default, and that a value of the wrong type or out of range
// falls back to the default and is reported — never silently switches a setting.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir, wideFileIds } from '../helpers.js';
import { State, DEFAULT_CONFIG } from '../../src/store/state.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function policy(value) {
  const home = tmpDir('centaur-policy-');
  const state = new State(home);
  if (value !== undefined) fs.writeFileSync(state.configFile(), typeof value === 'string' ? value : JSON.stringify(value));
  return state;
}

test('policy: the defaults are the careful ones, and every section is there', () => {
  assert.deepEqual(DEFAULT_CONFIG, {
    northStar: { everyPrompts: 5, onCompact: true, onResume: true },
    directives: { midTurn: true, onStop: true, chain: 1 },
    gate: { enabled: true, timeoutSec: 120, whenUnwatched: 'ask', approveGrants: false, disable: [], extraRules: [] },
    console: { presenceMinutes: 2 },
    workspace: { enabled: true, remote: false, maxFileKiB: 1024 },
    assist: { enabled: false, remote: false, model: '', maxUsdPerRun: 0.5, maxRunsPerHour: 6, timeoutSec: 120, settingSources: 'user' },
    glance: { write: true },
    terminal: { progress: 'auto' },
  });
  assert.deepEqual(policy().config(), DEFAULT_CONFIG);
  assert.deepEqual(policy().configProblems(), []);
});

test('policy: values in range are taken as written, with no problem reported', () => {
  const written = {
    directives: { chain: 0 }, console: { presenceMinutes: 60 }, workspace: { enabled: false, remote: true, maxFileKiB: 64 },
    assist: { enabled: true, remote: true, model: 'some-model[1m]', maxUsdPerRun: 0.01, maxRunsPerHour: 60, timeoutSec: 600, settingSources: 'user,project' },
    glance: { write: false }, terminal: { progress: 'off' },
  };
  const state = policy(written);
  assert.deepEqual(state.configProblems(), []);
  const c = state.config();
  assert.deepEqual([c.directives.chain, c.console.presenceMinutes, c.workspace, c.assist, c.glance, c.terminal],
    [0, 60, written.workspace, written.assist, written.glance, written.terminal]);
  assert.equal(policy({ directives: { chain: 8 }, workspace: { maxFileKiB: 16384 }, assist: { settingSources: 'local', maxUsdPerRun: 10, maxRunsPerHour: 1, timeoutSec: 10 } }).configProblems().length, 0);
});

test('policy: each new key read wrongly falls back to its default and names the correction', () => {
  // [section, key, a bad value]
  const rows = [
    ['directives', 'chain', 9], ['directives', 'chain', -1], ['directives', 'chain', 1.5], ['directives', 'chain', '1'], ['directives', 'chain', null],
    ['console', 'presenceMinutes', 61], ['console', 'presenceMinutes', -1], ['console', 'presenceMinutes', 2.5], ['console', 'presenceMinutes', '2'],
    ['workspace', 'enabled', 'yes'], ['workspace', 'remote', 1], ['workspace', 'maxFileKiB', 63], ['workspace', 'maxFileKiB', 16385], ['workspace', 'maxFileKiB', 100.5], ['workspace', 'maxFileKiB', '1024'],
    ['assist', 'enabled', 'true'], ['assist', 'remote', 0], ['assist', 'model', 'bad model'], ['assist', 'model', 'x'.repeat(65)], ['assist', 'model', 'a;rm -rf'], ['assist', 'model', 7],
    ['assist', 'maxUsdPerRun', 0], ['assist', 'maxUsdPerRun', 10.5], ['assist', 'maxUsdPerRun', '0.5'], ['assist', 'maxUsdPerRun', Number.MAX_VALUE],
    ['assist', 'maxRunsPerHour', 0], ['assist', 'maxRunsPerHour', 61], ['assist', 'maxRunsPerHour', 2.5],
    ['assist', 'timeoutSec', 9], ['assist', 'timeoutSec', 601], ['assist', 'timeoutSec', 30.5], ['assist', 'timeoutSec', '120'],
    ['assist', 'settingSources', 'project'], ['assist', 'settingSources', ['user']], ['assist', 'settingSources', 'user, project'],
    ['glance', 'write', 'no'], ['terminal', 'progress', 'on'], ['terminal', 'progress', true],
  ];
  for (const [section, key, bad] of rows) {
    const state = policy({ [section]: { [key]: bad } });
    const label = `${section}.${key} = ${JSON.stringify(bad)}`;
    assert.deepEqual(state.config()[section][key], DEFAULT_CONFIG[section][key], label);
    const problems = state.configProblems();
    assert.equal(problems.length, 1, `${label}: ${problems.join(' | ')}`);
    assert.ok(problems[0].startsWith(`${section}.${key} `), `${label}: ${problems[0]}`);
  }
});

test('policy: a new section that is not an object, or carries a key nobody reads, is reported and its defaults stand', () => {
  for (const section of ['console', 'workspace', 'assist', 'glance', 'terminal']) {
    const state = policy({ [section]: 'off' });
    assert.deepEqual(state.config()[section], DEFAULT_CONFIG[section], section);
    assert.match(state.configProblems()[0], new RegExp(`^${section} must be an object`));
  }
  assert.deepEqual(policy({ assist: { readCode: true } }).configProblems(), ['unknown key "assist.readCode" — nothing reads it'], 'there is no readCode');
  assert.deepEqual(policy({ directives: { chainQueue: 2 } }).configProblems(), ['unknown key "directives.chainQueue" — nothing reads it']);
  assert.deepEqual(policy({ assist: { maxBudgetUsd: 1 } }).configProblems(), ['unknown key "assist.maxBudgetUsd" — nothing reads it']);
});

test('policy: the readers get a fresh copy, never the defaults object itself', () => {
  const state = policy();
  const c = state.config();
  c.assist.enabled = true; c.directives.chain = 8; c.gate.disable.push('publish');
  assert.deepEqual(state.config(), DEFAULT_CONFIG);
  assert.deepEqual(DEFAULT_CONFIG.gate.disable, []);
});

test('policy: the GUIDE example lists every key with its default', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'docs', 'GUIDE.md'), 'utf8');
  const at = readme.indexOf('## 정책');
  const block = /```json\n([\s\S]*?)\n```/.exec(readme.slice(at))[1];
  assert.deepEqual(JSON.parse(block), DEFAULT_CONFIG);
  const table = readme.slice(at, readme.indexOf('\n## ', at + 5));
  for (const [section, keys] of Object.entries(DEFAULT_CONFIG)) {
    for (const key of Object.keys(keys)) assert.ok(table.includes(`| \`${section}.${key}\` |`), `GUIDE policy table has no row for ${section}.${key}`);
  }
});

test('State.stamp tells a file written again apart by its whole file id when the clock does not, as on a well-used NTFS volume', (t) => {
  const home = tmpDir('centaur-stamp-');
  const state = new State(home, () => 1_000_000);
  state.write('s1', 'directives', { items: ['a'] });
  if (!fs.statSync(state.sessionDir('s1')).ino) { t.skip('this file system tells no file apart by its inode'); return; }
  // One tick of a coarse clock for both writes, and file ids past 2^53: only the whole id can tell the files apart.
  wideFileIds(t, [[fs, 'statSync']], (st, whole) => {
    for (const k of ['mtime', 'ctime']) {
      if (whole) { st[`${k}Ns`] = 1_000_000_000_000_000n; st[`${k}Ms`] = 1_000_000_000_000n; } else st[`${k}Ms`] = 1_000_000_000_000;
    }
  });
  const first = state.stamp('s1', 'directives');
  state.write('s1', 'directives', { items: ['b'] });         // the same size, written beside and renamed over: another file
  assert.notEqual(state.stamp('s1', 'directives'), first);
});
