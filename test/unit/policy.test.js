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
    northStar: { everyPrompts: 0, onCompact: false, onResume: false },
    directives: { midTurn: true, onStop: true, chain: 1 },
    gate: { enabled: true, timeoutSec: 20, whenUnwatched: 'ask', waitForNotified: false, approveGrants: false, disable: [], extraRules: [] },
    answer: { questions: false, plans: false, permissions: false, timeoutSec: 120 },
    wake: { enabled: false, windowMinutes: 60, maxSessions: 8 },
    console: { presenceMinutes: 2 },
    workspace: { enabled: true, remote: false, maxFileKiB: 1024 },
    assist: { enabled: false, remote: false, model: '', maxUsdPerRun: 0.5, maxRunsPerHour: 6, timeoutSec: 120, settingSources: 'user' },
    glance: { write: true },
    terminal: { progress: 'auto', launch: 'auto' },
    pilot: { enabled: false },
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
    [0, 60, written.workspace, written.assist, written.glance, { ...DEFAULT_CONFIG.terminal, ...written.terminal }]);
  assert.equal(policy({ directives: { chain: 8 }, workspace: { maxFileKiB: 16384 }, assist: { settingSources: 'local', maxUsdPerRun: 10, maxRunsPerHour: 1, timeoutSec: 10 } }).configProblems().length, 0);
});

test('policy: the answering, waking, hidden-tab and terminal-opening keys are taken as written at both ends of their ranges', () => {
  // Each of these reaches further when on, so the human turns it on; nothing turns it on for them.
  for (const written of [
    { gate: { waitForNotified: true }, answer: { questions: true, plans: true, permissions: true, timeoutSec: 540 }, wake: { enabled: true, windowMinutes: 720, maxSessions: 64 }, terminal: { launch: 'off' } },
    { gate: { waitForNotified: false }, answer: { questions: false, plans: true, permissions: false, timeoutSec: 1 }, wake: { enabled: false, windowMinutes: 5, maxSessions: 1 }, terminal: { launch: 'auto' } },
  ]) {
    const state = policy(written);
    assert.deepEqual(state.configProblems(), [], JSON.stringify(written));
    const c = state.config();
    assert.equal(c.gate.waitForNotified, written.gate.waitForNotified);
    assert.deepEqual(c.answer, written.answer);
    assert.deepEqual(c.wake, written.wake);
    assert.deepEqual(c.terminal, { progress: 'auto', launch: written.terminal.launch });
    assert.deepEqual({ ...c.gate, waitForNotified: false }, DEFAULT_CONFIG.gate, 'the other gate keys keep their defaults');
  }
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
    ['gate', 'waitForNotified', 'yes'], ['gate', 'waitForNotified', 1], ['gate', 'waitForNotified', null],
    ['answer', 'questions', 'true'], ['answer', 'questions', 1], ['answer', 'plans', 'yes'], ['answer', 'plans', null], ['answer', 'permissions', 'false'], ['answer', 'permissions', 0],
    ['answer', 'timeoutSec', 0], ['answer', 'timeoutSec', 541], ['answer', 'timeoutSec', 12.5], ['answer', 'timeoutSec', '120'], ['answer', 'timeoutSec', -1], ['answer', 'timeoutSec', null],
    ['wake', 'enabled', 'yes'], ['wake', 'enabled', 1], ['wake', 'enabled', null],
    ['wake', 'windowMinutes', 4], ['wake', 'windowMinutes', 721], ['wake', 'windowMinutes', 1000], ['wake', 'windowMinutes', 60.5], ['wake', 'windowMinutes', '60'],
    ['wake', 'maxSessions', 0], ['wake', 'maxSessions', 65], ['wake', 'maxSessions', 2.5], ['wake', 'maxSessions', '8'],
    ['terminal', 'launch', 'on'], ['terminal', 'launch', 'Auto'], ['terminal', 'launch', true], ['terminal', 'launch', ['auto']], ['terminal', 'launch', ''],
    ['pilot', 'enabled', 'yes'], ['pilot', 'enabled', 1], ['pilot', 'enabled', null],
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

test('policy: a number too large for JSON to hold, which it reads as Infinity, falls back like any other out of range', () => {
  // Written as text: JSON.stringify would turn Infinity into null, a case the rows above already have.
  for (const [section, key, text] of [
    ['wake', 'maxSessions', '{"wake":{"maxSessions":1e309}}'],
    ['wake', 'windowMinutes', '{"wake":{"windowMinutes":1e309}}'],
    ['answer', 'timeoutSec', '{"answer":{"timeoutSec":1e309}}'],
    ['answer', 'timeoutSec', '{"answer":{"timeoutSec":-1e309}}'],
  ]) {
    assert.ok(!Number.isFinite(JSON.parse(text)[section][key]), `${text} is read as a number that is not finite`);
    const state = policy(text);
    assert.equal(state.config()[section][key], DEFAULT_CONFIG[section][key], text);
    const problems = state.configProblems();
    assert.equal(problems.length, 1, `${text}: ${problems.join(' | ')}`);
    assert.ok(problems[0].startsWith(`${section}.${key} must be a whole number from `), `${text}: ${problems[0]}`);
    // The message names what the file held. JSON would print null, which the file does not hold.
    const read = text.includes('-1e309') ? '-Infinity' : 'Infinity';
    assert.ok(problems[0].includes(` — read ${read} as `), `${text}: ${problems[0]}`);
  }
  // The same holds for the keys that were there before.
  assert.deepEqual(policy('{"directives":{"chain":1e309}}').configProblems(), ['directives.chain must be a whole number from 0 to 8 — read Infinity as 1']);
});

test('policy: a wrong answering, waking or terminal-opening value says what it must be and what was read instead', () => {
  const said = (value) => policy(value).configProblems();
  assert.deepEqual(said({ answer: { questions: 'true' } }), ['answer.questions must be true or false — read "true" as false']);
  assert.deepEqual(said({ answer: { timeoutSec: 541 } }), ['answer.timeoutSec must be a whole number from 1 to 540 — read 541 as 120']);
  assert.deepEqual(said({ wake: { enabled: 'yes' } }), ['wake.enabled must be true or false — read "yes" as false']);
  assert.deepEqual(said({ wake: { windowMinutes: 1000 } }), ['wake.windowMinutes must be a whole number from 5 to 720 — read 1000 as 60']);
  assert.deepEqual(said({ wake: { maxSessions: 0 } }), ['wake.maxSessions must be a whole number from 1 to 64 — read 0 as 8']);
  assert.deepEqual(said({ gate: { waitForNotified: 'on' } }), ['gate.waitForNotified must be true or false — read "on" as false']);
  assert.deepEqual(said({ terminal: { launch: 'always' } }), ['terminal.launch must be "auto" or "off" — read "always" as "auto"']);
  // Several wrong at once: each is reported, and each falls back on its own.
  const state = policy({ answer: { questions: true, plans: 'yes', timeoutSec: 0 }, wake: { enabled: true, maxSessions: 99 } });
  assert.equal(state.configProblems().length, 3, state.configProblems().join(' | '));
  assert.deepEqual(state.config().answer, { questions: true, plans: false, permissions: false, timeoutSec: 120 });
  assert.deepEqual(state.config().wake, { enabled: true, windowMinutes: 60, maxSessions: 8 });
});

test('policy: a new section that is not an object, or carries a key nobody reads, is reported and its defaults stand', () => {
  for (const section of ['console', 'workspace', 'assist', 'glance', 'terminal', 'answer', 'wake', 'pilot']) {
    const state = policy({ [section]: 'off' });
    assert.deepEqual(state.config()[section], DEFAULT_CONFIG[section], section);
    assert.match(state.configProblems()[0], new RegExp(`^${section} must be an object`));
  }
  assert.deepEqual(policy({ assist: { readCode: true } }).configProblems(), ['unknown key "assist.readCode" — nothing reads it'], 'there is no readCode');
  assert.deepEqual(policy({ directives: { chainQueue: 2 } }).configProblems(), ['unknown key "directives.chainQueue" — nothing reads it']);
  assert.deepEqual(policy({ assist: { maxBudgetUsd: 1 } }).configProblems(), ['unknown key "assist.maxBudgetUsd" — nothing reads it']);
  // There is no single answering switch, no way to let an unwatched answer pass, and no hook-time limit for the waiter.
  assert.deepEqual(policy({ answer: { freeText: true } }).configProblems(), ['unknown key "answer.freeText" — nothing reads it']);
  assert.deepEqual(policy({ answer: { enabled: true } }).configProblems(), ['unknown key "answer.enabled" — nothing reads it']);
  assert.deepEqual(policy({ answer: { whenUnwatched: 'pass' } }).configProblems(), ['unknown key "answer.whenUnwatched" — nothing reads it']);
  assert.deepEqual(policy({ wake: { x: 1 } }).configProblems(), ['unknown key "wake.x" — nothing reads it']);
  assert.deepEqual(policy({ wake: { windowMins: 30 } }).configProblems(), ['unknown key "wake.windowMins" — nothing reads it']);
  assert.deepEqual(policy({ gate: { waitForNotification: true } }).configProblems(), ['unknown key "gate.waitForNotification" — nothing reads it']);
  assert.deepEqual(policy({ terminal: { open: 'off' } }).configProblems(), ['unknown key "terminal.open" — nothing reads it']);
  // The policy holds neither the autopilot's level nor its runtime: both are the desk's, set by a person.
  assert.deepEqual(policy({ pilot: { level: 3 } }).configProblems(), ['unknown key "pilot.level" — nothing reads it'], 'the level is the desk\'s, never the policy\'s');
  assert.deepEqual(policy({ pilot: { runtime: 'b' } }).configProblems(), ['unknown key "pilot.runtime" — nothing reads it'], 'so is the runtime');
  // The unknown key is reported and the keys beside it are still read.
  const state = policy({ answer: { questions: true, freeText: true }, wake: { enabled: true, x: 1 } });
  assert.equal(state.config().answer.questions, true);
  assert.equal(state.config().wake.enabled, true);
  assert.equal(state.configProblems().length, 2);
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

test('State.stamp tells a file written again apart by its whole file id when the clock does not, as NTFS gives them', (t) => {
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
