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
import { runDoctor, claudeCodeCheck, transcriptVersions } from '../../src/cli/doctor.js';
import { Index } from '../../src/store/index.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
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

// ── answering from the tower (D91, D92) ─────────────────────────────────────────────────────────────────────────────
// The policy line says which kinds are answered at the tower — only when one is: with every kind off it reads as it did
// (D80) — and a line under it warns when the newest session started under hooks that never answer (older than 0.5.0).
// The Answers check compares the answers the hooks say they applied (their `Answered` telemetry, design-answer §3.6) with
// the decisions in the approvals journal: an applied answer no decision matches was not this tower's (D92). Telemetry is
// anyone's to write (D16): shown, never a failure.

/** doctor over an empty config tree and a state directory holding the policy, telemetry and journal given. */
async function doctorWith({ config = null, events = {}, journal = [] } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, []);
  const home = tmpDir('centaur-home-');
  if (config) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  for (const [sid, lines] of Object.entries(events)) {
    fs.mkdirSync(path.join(home, 'events'), { recursive: true });
    fs.writeFileSync(path.join(home, 'events', `${sid}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  }
  if (journal.length) fs.writeFileSync(path.join(home, 'approvals.jsonl'), journal.map((l) => `${JSON.stringify(l)}\n`).join(''));
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  let code;
  try { code = await runDoctor({ root: [root], home, json: true }); } finally { console.log = log; }
  const { checks } = JSON.parse(lines.join('\n'));
  return { code, checks, named: (name) => checks.filter((c) => c.name === name) };
}
const started = (v, ts = now - HOUR) => ({ ts, event: 'SessionStart', ...(v === undefined ? {} : { v }) });
const answered = (outcome, id = 'ans_1', o = {}) => ({ ts: now - MIN, event: 'Answered', of: 'PermissionRequest', kind: 'permission', id, outcome, towerPid: 4242, towerPort: 7373, ...o });

test('doctor\'s policy line reads as it did while every kind of answering is off, and names the kinds that are on', async () => {
  const off = await doctorWith();
  const [policy] = off.named('Policy');
  assert.match(policy.detail, /approval only lifts the brake$/);
  assert.doesNotMatch(policy.detail, /answer/i);
  assert.deepEqual(off.named('Answers'), [], 'nothing to compare and nothing on: no line');
  const on = await doctorWith({ config: { answer: { questions: true, permissions: true, timeoutSec: 90 } } });
  assert.equal(on.code, 0);
  assert.match(on.named('Policy')[0].detail, /; answering from the tower: questions on · plans off · permission checks on \(the hooks wait up to 90 s\)$/);
});

test('doctor warns when answering is on and the newest session started under hooks that do not answer — never when they do', async () => {
  const config = { answer: { plans: true } };
  const old = await doctorWith({ config, events: { s1: [started('0.5.0', now - 2 * HOUR)], s2: [started('0.4.0')] } });
  const warned = old.named('Policy').filter((c) => c.level === 'warn');
  assert.equal(warned.length, 1, JSON.stringify(old.named('Policy')));
  assert.match(warned[0].detail, /answering is on, but the newest session started under hooks of 0\.4\.0, which do not answer from the tower/);
  assert.equal(old.code, 0, 'a warning, never a failure');
  const none = await doctorWith({ config, events: { s1: [started(undefined)] } });
  assert.match(none.named('Policy').find((c) => c.level === 'warn').detail, /hooks of no version/);
  const fresh = await doctorWith({ config, events: { s1: [started('0.5.0')] } });
  assert.deepEqual(fresh.named('Policy').filter((c) => c.level === 'warn'), []);
  // Off, an old hook answers nothing anyway: nothing to say.
  assert.deepEqual((await doctorWith({ events: { s1: [started('0.4.0')] } })).named('Policy').filter((c) => c.level === 'warn'), []);
});

test('doctor\'s Answers check: an answer a hook applied that no decision in the approvals journal matches is warned (D92)', async () => {
  const unmatched = await doctorWith({ events: { 'sess-a': [started('0.5.0'), answered('allow', 'ans_1'), answered('unwatched', null), answered('timeout', 'ans_2')] } });
  const [check] = unmatched.named('Answers');
  assert.equal(check.level, 'warn');
  assert.match(check.detail, /^1 answer a hook applied in recent telemetry matches no decision in the approvals journal \(session sess-a\)/);
  assert.equal(unmatched.code, 0);
  const matched = await doctorWith({ events: { 'sess-a': [answered('allow', 'ans_1')] }, journal: [{ id: 'ans_1', sessionId: 'sess-a', kind: 'permission', decision: 'allow', decidedAt: now - MIN }] });
  assert.deepEqual(matched.named('Answers').map((c) => [c.level, c.detail]), [['ok', '1 answer a hook applied in recent telemetry, each matching a decision in the approvals journal']]);
  const otherDecision = await doctorWith({ events: { 'sess-a': [answered('allow', 'ans_1')] }, journal: [{ id: 'ans_1', kind: 'permission', decision: 'deny' }] });
  assert.equal(otherDecision.named('Answers')[0].level, 'warn', 'the journal\'s decision is not the one the hook applied');
  const two = await doctorWith({ events: { 'sess-a': [answered('allow', 'ans_1')], 'sess-b': [answered('approve', 'ans_7', { kind: 'plan', of: 'PreToolUse' })] } });
  assert.match(two.named('Answers')[0].detail, /^2 answers a hook applied .* \(sessions sess-a, sess-b\)/);
  // On, with none applied yet: said so.
  const quiet = await doctorWith({ config: { answer: { questions: true } } });
  assert.deepEqual(quiet.named('Answers').map((c) => [c.level, c.detail]), [['ok', 'no answer a hook applied in recent telemetry']]);
  // A line torn mid-write, or of a shape not known, is passed over.
  const torn = await doctorWith({ events: { 'sess-a': [answered('allow', 7), { event: 'Answered', outcome: 'allow' }] } });
  assert.equal(torn.named('Answers')[0].level, 'warn', 'an applied answer with no request id matches nothing');
});

test('doctor\'s Answers check judges only what the journal still covers: a genuine answer whose decision was trimmed away is not called a forgery, a recent unmatched one still is (V3-HOOK-2, S4)', async () => {
  // A real desk files and decides a permission check, and the hook's Answered line is written as hook.js note() writes it.
  // Then long gate decisions push the journal past its 4 MB: State.appendLog keeps its newest half, and the decision goes.
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ answer: { permissions: true } }));
  const clock = { t: now - 2 * HOUR };
  const state = new State(home, () => clock.t);
  const desk = new Desk({ state, clock: () => clock.t });
  const a = desk.requestAnswer({ sessionId: 'sess-a', kind: 'permission', tool: 'Bash', input: { command: 'npm test' }, cwd: '/work/app', home: '/home/me', timeoutSec: 60 });
  desk.decideApproval(a.id, 'allow', '', { shownLength: a.length, by: 'page' });
  clock.t += 1000;
  const line = (id) => state.appendEvent('sess-a', { event: 'Answered', of: 'PermissionRequest', kind: 'permission', id, outcome: 'allow', towerPid: 4242, towerPort: 7373, towerHost: '127.0.0.1', towerNonce: null });
  line(a.id);
  const doctorAt = async () => {
    const root = tmpDir('centaur-claude-');
    writeTree(root, []);
    const out = [];
    const log = console.log;
    console.log = (...args) => out.push(args.map(String).join(' '));
    try { await runDoctor({ root: [root], home, json: true }); } finally { console.log = log; }
    return JSON.parse(out.join('\n')).checks.filter((c) => c.name === 'Answers');
  };
  assert.deepEqual((await doctorAt()).map((c) => c.level), ['ok'], 'matched while the journal holds the decision');
  for (let i = 0; i < 80; i += 1) {
    clock.t += 1000;
    const g = desk.requestApproval({ sessionId: 'sess-b', tool: 'Bash', command: `cat > f${i} <<'EOF'\n${'x'.repeat(59_000)}\nEOF`, rule: 'r', timeoutSec: 60 });
    desk.decideApproval(g.id, 'deny', '', { shownLength: 0 });
  }
  const kept = state.readLog('approvals', Number.MAX_SAFE_INTEGER);
  assert.equal(kept.some((r) => r.id === a.id), false, 'the journal was trimmed past the answer\'s decision');
  const trimmed = await doctorAt();
  assert.deepEqual(trimmed.map((c) => c.level), ['ok'], JSON.stringify(trimmed));
  assert.match(trimmed[0].detail, /^1 answer a hook applied in recent telemetry, which is older than the oldest decision the approvals journal still holds: it cannot be checked/);
  assert.doesNotMatch(trimmed[0].detail, /posed as the tower|alarm/);
  // A line newer than the journal's oldest decision that matches none of them is still warned — and no alarm is claimed.
  clock.t += 1000;
  line('never-filed');
  const forged = await doctorAt();
  assert.equal(forged[0].level, 'warn', JSON.stringify(forged));
  assert.match(forged[0].detail, /^1 answer a hook applied in recent telemetry matches no decision in the approvals journal \(session sess-a\) — another process may have posed as the tower/);
  assert.match(forged[0].detail, /1 answer .*cannot be checked/, 'the trimmed one is still counted as such');
  assert.doesNotMatch(forged[0].detail, /raises this as an alarm/);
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

// ── waking a resting session (D93, D94) ─────────────────────────────────────────────────────────────────────────────
// Off — the default (D94) — doctor says nothing of waking: its checks are the ones it gave before. On, one line says what
// waking does and whether the newest Claude Code can (2.1.345, src/core/version.js; docs, not measured): the tower wakes
// no session of an older version, nor one whose version it does not know. Whether the waiter is registered is read from
// what the hooks wrote — the newest session start's hooks version (0.5.0 and newer start a waiter, as the Hook version line
// reads it, D62) or a waiter's own telemetry (`Wait`) — never from this checkout's hooks.json, which always has it. Nothing
// runs `claude`. Warnings at most: never a failure.

/** doctor over a fabricated config tree and a state directory holding the policy and telemetry given. */
async function doctorWake({ sessions = [], config = null, events = {}, registry = [] } = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  for (const [i, entry] of registry.entries()) {
    fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(root, 'sessions', `${9000 + i}.json`), JSON.stringify({ pid: 9000 + i, sessionId: `reg-${i}`, cwd: '/work/x', ...entry }));
  }
  const home = tmpDir('centaur-home-');
  if (config) fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  for (const [sid, lines] of Object.entries(events)) {
    fs.mkdirSync(path.join(home, 'events'), { recursive: true });
    fs.writeFileSync(path.join(home, 'events', `${sid}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  }
  const out = [];
  const log = console.log;
  console.log = (...args) => out.push(args.map(String).join(' '));
  let code;
  try { code = await runDoctor({ root: [root], home, json: true }); } finally { console.log = log; }
  const { checks } = JSON.parse(out.join('\n'));
  return { code, checks, wake: checks.filter((c) => c.name === 'Wake'), root, home };
}
const WAKE_ON = { wake: { enabled: true, windowMinutes: 45, maxSessions: 5 } };
const waited = (phase = 'armed', ts = now - MIN) => ({ ts, event: 'Wait', phase });

test('doctor says nothing of waking while it is off — the default and an explicit off: its checks are the ones it gave before (D94)', async () => {
  const sessions = [session('2.1.346', HOUR)];
  const events = { s1: [started('0.4.0')] };
  const plain = await doctorWake({ sessions, events });
  const off = await doctorWake({ sessions, events, config: { wake: { enabled: false, windowMinutes: 45 } } });
  for (const run of [plain, off]) {
    assert.deepEqual(run.wake, []);
    assert.equal(run.code, 0);
    assert.ok(!run.checks.some((c) => /wak/i.test(c.name) || /wake (is )?on|waiter/i.test(c.detail)), JSON.stringify(run.checks));
  }
  // The same checks, word for word, whatever else the policy file says about waking while it is off. Each run has its
  // own temporary directories: they are taken out by their own spelling, which differs by platform (C:\…\Temp on Windows).
  const strip = (run) => run.checks.map((c) => [c.level, c.name, c.detail.split(run.root).join('<root>').split(run.home).join('<home>')]);
  assert.deepEqual(strip(off).filter(([, name]) => name !== 'Policy'), strip(plain).filter(([, name]) => name !== 'Policy'));
});

test('doctor\'s wake line, on: what waking does in the policy\'s numbers, and the newest Claude Code that can — never running claude', async () => {
  const { code, wake } = await doctorWake({ sessions: [session('2.1.346', HOUR)], config: WAKE_ON, events: { s1: [started('0.5.0')] } });
  assert.equal(code, 0);
  assert.equal(wake.length, 1, JSON.stringify(wake));
  assert.equal(wake[0].level, 'ok');
  assert.match(wake[0].detail, /^on — a resting session can be woken from the tower for up to 45 min after its turn ends, up to 5 sessions at once \(Claude Code 2\.1\.346, newest seen; 2\.1\.345 or newer, docs\)$/);
});

test('doctor warns when waking is on and the newest Claude Code is older than 2.1.345, or names no version: the tower wakes neither', async () => {
  const old = await doctorWake({ sessions: [session('2.1.340', HOUR)], config: WAKE_ON, events: { s1: [started('0.5.0')] } });
  assert.deepEqual(old.wake.map((c) => c.level), ['warn']);
  assert.match(old.wake[0].detail, /^on, but Claude Code 2\.1\.340 \(newest seen: the transcript written last\) is older than 2\.1\.345, which waking needs \(docs\): the tower wakes no session of an older version — update Claude Code$/);
  assert.equal(old.code, 0, 'a warning, never a failure');
  // A registry entry speaks for the Claude Code running now, as the Claude Code line reads it.
  const reg = await doctorWake({ sessions: [session('2.1.346', HOUR)], config: WAKE_ON, registry: [{ version: '2.1.344', startedAt: now }], events: { s1: [started('0.5.0')] } });
  assert.match(reg.wake[0].detail, /^on, but Claude Code 2\.1\.344 \(newest seen: a session registry entry\) is older than 2\.1\.345/);
  const none = await doctorWake({ config: WAKE_ON, events: { s1: [started('0.5.0')] } });
  assert.deepEqual(none.wake.map((c) => c.level), ['warn']);
  assert.match(none.wake[0].detail, /^on, but no session has said which Claude Code version wrote it: the tower wakes only a session it knows to run 2\.1\.345 or newer \(docs\)$/);
  const odd = await doctorWake({ config: WAKE_ON, registry: [{ version: '2.1.346-beta', startedAt: now }], events: { s1: [started('0.5.0')] } });
  assert.match(odd.wake[0].detail, /^on, but Claude Code 2\.1\.346-beta \(newest seen: a session registry entry\) is not a version form known here: the tower wakes only a session it knows to run 2\.1\.345 or newer \(docs\)$/);
});

test('doctor warns when waking is on and the newest session started under hooks that start no waiter — unless a waiter\'s telemetry says one ran', async () => {
  const sessions = [session('2.1.346', HOUR)];
  const old = await doctorWake({ sessions, config: WAKE_ON, events: { s1: [started('0.5.0', now - 2 * HOUR)], s2: [started('0.4.0')] } });
  assert.deepEqual(old.wake.map((c) => c.level), ['ok', 'warn'], JSON.stringify(old.wake));
  assert.match(old.wake[1].detail, /^on, but the newest session started under hooks of 0\.4\.0, which start no wake waiter when a turn ends \(0\.5\.0 and newer do\) — update the plugin/);
  const unnamed = await doctorWake({ sessions, config: WAKE_ON, events: { s1: [started(undefined)] } });
  assert.match(unnamed.wake[1].detail, /hooks of no version, which start no wake waiter/);
  // A waiter that wrote its line lately proves the hook is there, whatever version the starts name.
  for (const phase of ['armed', 'closed', 'woke']) {
    const ran = await doctorWake({ sessions, config: WAKE_ON, events: { s1: [started('0.4.0')], s2: [waited(phase)] } });
    assert.deepEqual(ran.wake.map((c) => c.level), ['ok'], `${phase}: ${JSON.stringify(ran.wake)}`);
  }
  // No session start seen at all: nothing to judge the hooks by (the Hooks line already says no hook signal was seen).
  const quiet = await doctorWake({ sessions, config: WAKE_ON });
  assert.deepEqual(quiet.wake.map((c) => c.level), ['ok']);
  // A line torn mid-write, or another event that only names Wait, is not a waiter's.
  const torn = await doctorWake({ sessions, config: WAKE_ON, events: { s1: [started('0.4.0'), { ts: now, event: 'PostToolBatch', note: 'Wait' }] } });
  assert.deepEqual(torn.wake.map((c) => c.level), ['ok', 'warn']);
});

test('claudeCodeCheck: the two thresholds — the Interrupt hook from 2.1.335, waking from 2.1.345 — at each side of each (C12)', () => {
  const at = (v) => claudeCodeCheck([{ version: v, at: 1, from: 'transcript' }]);
  assert.equal(at('2.1.334').level, 'warn');
  assert.match(at('2.1.334').detail, /older than 2\.1\.335: the Interrupt hook/);
  assert.equal(at('2.1.335').level, 'ok');
  assert.match(at('2.1.335').detail, /the Interrupt hook \(2\.1\.335\+\) runs; waking a resting session needs 2\.1\.345 or newer/);
  assert.match(at('2.1.344').detail, /waking a resting session needs 2\.1\.345 or newer/);
  assert.equal(at('2.1.345').level, 'ok');
  assert.match(at('2.1.345').detail, /the Interrupt hook \(2\.1\.335\+\) and waking a resting session \(2\.1\.345\+\)/);
  assert.match(at('2.2.0').detail, /and waking a resting session \(2\.1\.345\+\)/, 'compared as numbers, not as text');
  assert.match(at('2.1.1000').detail, /and waking a resting session/);
});

test('transcriptVersions: the version each recent transcript wrote, not the one its row says runs now (a live registry entry\'s): doctor labels it the transcript\'s', async () => {
  const f = fake({ version: '2.1.340' }).prompt('go').end('done').live('idle', { version: '2.1.346' });
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), isAlive: () => true });
  await index.scan();
  assert.equal(index.overview().sessions[0].version, '2.1.346', 'the row: what runs');
  assert.deepEqual(transcriptVersions(index).map((v) => [v.version, v.from]), [['2.1.340', 'transcript']]);
});
