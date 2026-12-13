// doctor's "Claude Code" line (C12): which Claude Code wrote here lately, read from the session registry and the
// transcripts' own `version` — never by running `claude` — against the two versions 0.5.0 needs (src/core/version.js):
// the Interrupt hook (2.1.335) and waking a resting session (2.1.345). Docs, not measured. A warning at most: never a
// failure of doctor's exit code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { runDoctor, claudeCodeCheck } from '../../src/cli/doctor.js';
import { INTERRUPT_MIN_CLAUDE, WAKE_MIN_CLAUDE } from '../../src/core/version.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** doctor over a fabricated config tree: its exit code and its "Claude Code" check. */
async function doctorOn(sessions, { registry = [] } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  for (const [i, entry] of registry.entries()) {
    fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(root, 'sessions', `${9000 + i}.json`), typeof entry === 'string' ? entry : JSON.stringify({ pid: 9000 + i, sessionId: `reg-${i}`, cwd: '/work/x', ...entry }));
  }
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  let code;
  try { code = await runDoctor({ root: [root], home: tmpDir('centaur-home-'), json: true }); } finally { console.log = log; }
  return { code, check: JSON.parse(lines.join('\n')).checks.find((c) => c.name === 'Claude Code') };
}
const now = Date.now();
const session = (version, endsAgo, o = {}) => fake({ cwd: `/work/${version}`, version, start: now - endsAgo - MIN, ...o }).prompt('go').end('끝났습니다.');

test('doctor names the Claude Code that wrote the newest transcript and what 0.5.0 needs of it, without running claude', async () => {
  const { code, check } = await doctorOn([session('2.1.346', 3 * HOUR), session('2.1.340', HOUR)]);
  assert.equal(code, 0);
  assert.equal(check.level, 'ok');
  assert.match(check.detail, /^2\.1\.340 \(newest seen: the transcript written last\)/);
  assert.match(check.detail, new RegExp(`waking a resting session needs ${WAKE_MIN_CLAUDE.replace(/\./g, '\\.')} or newer`));
  const fresh = await doctorOn([session('2.1.346', HOUR)]);
  assert.equal(fresh.check.level, 'ok');
  assert.match(fresh.check.detail, /^2\.1\.346 .*Interrupt hook \(2\.1\.335\+\) and waking a resting session \(2\.1\.345\+\)/);
});

test('doctor warns when the newest Claude Code is older than the Interrupt hook it registers — a warning, never a failure', async () => {
  const { code, check } = await doctorOn([session('2.1.330', HOUR)]);
  assert.equal(code, 0, 'doctor\'s exit code stays its own');
  assert.equal(check.level, 'warn');
  assert.match(check.detail, new RegExp(`older than ${INTERRUPT_MIN_CLAUDE.replace(/\./g, '\\.')}`));
});

test('a registry entry speaks for the Claude Code running now: the newest one started outranks the transcripts', async () => {
  const { check } = await doctorOn([session('2.1.330', 5 * MIN)], { registry: [
    { version: '2.1.340', startedAt: now - 3 * HOUR },
    { version: '2.1.346', startedAt: now - HOUR },
    'torn mid-write {',
    { version: 7, startedAt: now },
  ] });
  assert.equal(check.level, 'ok');
  assert.match(check.detail, /^2\.1\.346 \(newest seen: a session registry entry\)/);
});

test('doctor says so when no session has named its version, and shows a planted one as data, marked', async () => {
  const none = await doctorOn([]);
  assert.equal(none.check.level, 'info');
  assert.match(none.check.detail, /no session has said which version wrote it/);
  const planted = await doctorOn([], { registry: [{ version: '9.9\u001b]0;pwned\u0007', startedAt: now }] });
  assert.equal(planted.check.level, 'info');
  assert.ok(!/[\u0000-\u001f\u007f]/.test(planted.check.detail), JSON.stringify(planted.check.detail));
  assert.match(planted.check.detail, /not a version form known here/);
});

test('claudeCodeCheck: the newest registry entry first, else the transcript written last; versions as src/core/version.js reads them', () => {
  const reg = (version, at) => ({ version, at, from: 'registry' });
  const tx = (version, at) => ({ version, at, from: 'transcript' });
  assert.equal(claudeCodeCheck([tx('2.1.346', 5), reg('2.1.330', 1)]).level, 'warn', 'a registry entry outranks a transcript');
  assert.equal(claudeCodeCheck([tx('2.1.330', 9), tx('2.1.346', 5)]).level, 'warn', 'the transcript written last');
  assert.equal(claudeCodeCheck([tx(null, 9), tx('2.1.346', 5)]).level, 'ok', 'one that names no version is passed over');
  assert.equal(claudeCodeCheck([reg('2.1.334', 1)]).level, 'warn');
  assert.equal(claudeCodeCheck([reg(INTERRUPT_MIN_CLAUDE, 1)]).level, 'ok');
  assert.equal(claudeCodeCheck([]).level, 'info');
  assert.equal(claudeCodeCheck([reg('2.1', 1)]).level, 'info');
});
