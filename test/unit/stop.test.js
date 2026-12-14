// A stop from the tower, as the desk keeps it (D85): armed by the human, taken by a hook at its next point (applied:
// the hook took it, not yet seen in the transcript), ended by the turn's end or by a rest the index saw, cancelled
// while armed, expired after 15 minutes. It lives in the desk's memory only (D6). And the presence the gate counts on,
// with the hidden tab that has notifications on (D90).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpDir } from '../helpers.js';
import { State } from '../../src/store/state.js';
import { Desk, DeskError } from '../../src/store/desk.js';
import { releaseFor } from '../../src/core/release.js';

const SID = 'sess-1';
const T = 1_000_000;
const MIN = 60_000;

function mk({ config = null } = {}) {
  const now = { t: T };
  const home = tmpDir('centaur-stop-');
  const state = new State(home, () => now.t);
  if (config) fs.writeFileSync(state.configFile(), JSON.stringify(config));
  const desk = new Desk({ state, clock: () => now.t });
  return { now, state, desk };
}
const PAGE = { kind: 'page', id: 'page', label: '페이지' };
const ask = (desk, sessionId = SID) => desk.requestApproval({ sessionId, tool: 'Bash', command: 'git push --force origin main', rule: 'force-push' });
const ok = () => ({ ok: true });
/** The guard as the context route asks it at a Stop, from the desk's facts. */
const guard = (desk) => { const f = desk.turnFacts(SID); const stoppedSince = desk.stoppedSince(SID); return () => releaseFor({ chain: 3, chainUsed: f.chainUsed, stoppedSince, endsOnQuestion: false, deniedSince: f.deniedSince, withdrawnSince: f.withdrawnSince, passedOnly: f.passedOnly }); };

test('armStop: one stop per session — asked again it gives back the one that is live; it is the desk\'s memory, not a file', () => {
  const { desk, state, now } = mk();
  const first = desk.armStop(SID, { by: '페이지' });
  assert.equal(first.created, true);
  assert.deepEqual(
    [first.stop.status, first.stop.sessionId, first.stop.by, first.stop.requestedAt, first.stop.appliedAt, first.stop.appliedVia, first.stop.agentHits, first.stop.endedAt, first.stop.endedBy, first.stop.seenAt],
    ['armed', SID, '페이지', T, null, null, 0, null, null, null],
  );
  now.t += 1000;
  const again = desk.armStop(SID, { by: '관제 터미널' });
  assert.deepEqual([again.created, again.stop.id, again.stop.by], [false, first.stop.id, '페이지']);
  assert.deepEqual([desk.stopState(SID), desk.stopState('other')], ['armed', null]);
  assert.equal(desk.stopOf(SID).id, first.stop.id);
  assert.ok(!JSON.stringify(state.sessionIds()).includes('stop') && !fs.readdirSync(state.home).some((f) => /stop/.test(f)), 'nothing on disk (D6)');
  const ro = new Desk({ state, readOnly: true });
  assert.throws(() => ro.armStop(SID, { by: 'x' }), /read-only/);
});

test('armStop: the session\'s waiting approval requests are denied as stopped — a field of their own, never the note — and counted as a stop, not a denial', () => {
  const { desk, now } = mk();
  const a = ask(desk);
  const other = ask(desk, 'sess-2');
  now.t += 1000;
  desk.armStop(SID, { by: '페이지' });
  const settled = desk.getApproval(a.id);
  assert.deepEqual([settled.decision, settled.stopped, settled.note, settled.decidedBy], ['deny', true, '', '페이지']);
  assert.equal(desk.getApproval(other.id).decision, null, 'another session\'s request is not touched');
  assert.deepEqual([desk.stoppedSince(SID), desk.turnFacts(SID).deniedSince], [true, false], 'a stopped settlement is a stop (C4)');
  // A human who writes "stopped" as a denial's reason has denied, not stopped.
  const { desk: d2 } = mk();
  const b = ask(d2);
  d2.decideApproval(b.id, 'deny', 'stopped');
  assert.deepEqual([d2.getApproval(b.id).stopped, d2.stoppedSince(SID), d2.turnFacts(SID).deniedSince], [undefined, false, true]);
});

test('armStop does not hold the turn-end items: a stop that is cancelled holds nothing (review: stopNotes)', () => {
  const { desk, now } = mk();
  const before = desk.queueDirective(SID, '끝나면 문서도', { when: 'turnEnd' });
  const armed = desk.armStop(SID, { by: '페이지' }).stop;
  assert.equal(desk.getDirective(SID, before.id).status, 'pending');
  now.t += 1000;
  assert.equal(desk.cancelStop(SID, armed.id, { by: '페이지' }), true);
  assert.deepEqual([desk.stopOf(SID).status, desk.stopState(SID)], ['cancelled', null]);
  const after = desk.queueDirective(SID, '그다음엔 배포 스크립트', { when: 'turnEnd' });
  assert.equal(desk.stoppedSince(SID), false);
  assert.deepEqual(desk.claim(SID, { via: 'Stop', stopActive: false, release: guard(desk) }).map((d) => d.id), [before.id], 'the next Stop hands out the first item as before');
  assert.equal(desk.getDirective(SID, after.id).status, 'pending');
});

test('stopFor: the main session\'s first hook point applies it ("the hook took it"); it is handed out again at the next point, never used up', () => {
  const { desk, now } = mk();
  const { stop } = desk.armStop(SID, { by: '페이지' });
  now.t += 5000;
  assert.deepEqual(desk.stopFor(SID, { via: 'PostToolBatch' }), { id: stop.id, scope: 'main' });
  const applied = desk.stopOf(SID);
  assert.deepEqual([applied.status, applied.appliedAt, applied.appliedVia], ['applied', T + 5000, 'PostToolBatch']);
  now.t += 1000;
  assert.deepEqual(desk.stopFor(SID, { via: 'PreToolUse' }), { id: stop.id, scope: 'main' }, 'a stop handed out is not used up: anything that took it first cannot hide it from the real hook');
  assert.deepEqual([desk.stopOf(SID).appliedAt, desk.stopOf(SID).appliedVia], [T + 5000, 'PostToolBatch'], 'applied once');
  assert.equal(desk.stopFor('other', { via: 'PreToolUse' }), null);
});

test('stopFor: a subagent\'s point stops that subagent only — counted, the session\'s stop stays armed', () => {
  const { desk } = mk();
  const { stop } = desk.armStop(SID, { by: '페이지' });
  assert.deepEqual(desk.stopFor(SID, { via: 'PostToolBatch', agentId: 'a1b2' }), { id: stop.id, scope: 'agent' });
  assert.deepEqual(desk.stopFor(SID, { via: 'PreToolUse', agentId: 'a1b2' }), { id: stop.id, scope: 'agent' });
  assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).agentHits], ['armed', 2]);
  assert.equal(desk.stoppedSince(SID), false, 'the session\'s turn has not stopped');
});

test('stopFor at a turn\'s end (Stop, StopFailure, Interrupt, UserPromptSubmit) reads only, and an unknown point gets nothing', () => {
  const { desk } = mk();
  const { stop } = desk.armStop(SID, { by: '페이지' });
  for (const via of ['Stop', 'StopFailure', 'Interrupt', 'UserPromptSubmit']) assert.deepEqual(desk.stopFor(SID, { via }), { id: stop.id, scope: 'main' }, via);
  assert.equal(desk.stopFor(SID, { via: 'SessionStart' }), null);
  assert.equal(desk.stopOf(SID).status, 'armed');
});

test('applied, the turn counts as stopped since the human last prompted: the first turn-end item waiting is held as stopped, and so is one at a later Stop until the human prompts', () => {
  const { desk, now } = mk();
  desk.notePrompt(SID, 100);
  const a = desk.queueDirective(SID, '끝나면 문서도', { when: 'turnEnd' });
  const b = desk.queueDirective(SID, '그다음엔 배포', { when: 'turnEnd' });
  desk.armStop(SID, { by: '페이지' });
  now.t += 1000;
  desk.stopFor(SID, { via: 'PreToolUse' });
  assert.deepEqual([desk.getDirective(SID, a.id).status, desk.getDirective(SID, a.id).heldWhy, desk.getDirective(SID, b.id).status], ['held', 'stopped', 'pending']);
  assert.equal(desk.stoppedSince(SID), true);
  desk.releaseDirective(SID, a.id, { rev: desk.getDirective(SID, a.id).rev });
  desk.turnEnded(SID, { via: 'Stop' });
  // A turn Claude Code starts by itself (a background agent's report) ends at a Stop before the human speaks again.
  assert.deepEqual(desk.claim(SID, { via: 'Stop', stopActive: false, release: guard(desk) }), []);
  assert.equal(desk.getDirective(SID, a.id).heldWhy, 'stopped', 'released, it stands again at the next Stop while the stop is the last word (as a denial does)');
  // The human prompts: what they said since is new.
  now.t += 1000;
  desk.notePrompt(SID, 200);
  desk.releaseDirective(SID, a.id, { rev: desk.getDirective(SID, a.id).rev });
  assert.equal(desk.stoppedSince(SID), false);
  assert.deepEqual(desk.claim(SID, { via: 'Stop', stopActive: false, release: guard(desk) }).map((d) => d.id), [a.id]);
});

test('turnEnded: each turn end ends a live stop with its own word; UserPromptSubmit ends only one a hook took', () => {
  for (const [via, endedBy] of [['Stop', 'stop'], ['StopFailure', 'stopFailure'], ['Interrupt', 'interrupt']]) {
    for (const applied of [false, true]) {
      const { desk, now } = mk();
      desk.armStop(SID, { by: '페이지' });
      if (applied) desk.stopFor(SID, { via: 'PostToolBatch' });
      now.t += 2000;
      assert.equal(desk.turnEnded(SID, { via }), true, via);
      const s = desk.stopOf(SID);
      assert.deepEqual([s.status, s.endedBy, s.endedAt, s.appliedAt === null], ['ended', endedBy, T + 2000, !applied], `${via} applied ${applied}`);
      assert.equal(desk.stopState(SID), null);
    }
  }
  // A prompt Claude Code opens by itself mid-turn (a background subagent's report) must not wipe a stop no hook took yet.
  const { desk } = mk();
  desk.armStop(SID, { by: '페이지' });
  assert.equal(desk.turnEnded(SID, { via: 'UserPromptSubmit' }), false);
  assert.equal(desk.stopState(SID), 'armed');
  desk.stopFor(SID, { via: 'PreToolUse' });
  assert.equal(desk.turnEnded(SID, { via: 'UserPromptSubmit' }), true);
  assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).endedBy], ['ended', 'prompt']);
  assert.equal(desk.turnEnded(SID, { via: 'PreToolUse' }), false, 'not a turn end');
});

test('an Esc the human pressed (Interrupt from the user) is a stopped turn too, with no stop from the tower; one from elsewhere is not', () => {
  const { desk, now } = mk();
  const a = desk.queueDirective(SID, '끝나면 문서도', { when: 'turnEnd' });
  desk.turnEnded(SID, { via: 'Interrupt', source: 'system' });
  assert.equal(desk.stoppedSince(SID), false);
  now.t += 1000;
  desk.turnEnded(SID, { via: 'Interrupt', source: 'user' });
  assert.equal(desk.stoppedSince(SID), true);
  assert.deepEqual([desk.getDirective(SID, a.id).status, desk.getDirective(SID, a.id).heldWhy], ['held', 'stopped']);
});

test('cancelStop: only while armed; once a hook took it, it is gone to the session; an unknown or finished one is not there', () => {
  const { desk } = mk();
  assert.throws(() => desk.cancelStop(SID, 'nope', {}), (err) => err instanceof DeskError && err.code === 'unknown');
  const { stop } = desk.armStop(SID, { by: '페이지' });
  assert.throws(() => desk.cancelStop(SID, 'another-id', {}), (err) => err.code === 'unknown');
  desk.stopFor(SID, { via: 'PermissionRequest' });
  assert.throws(() => desk.cancelStop(SID, stop.id, {}), (err) => err instanceof DeskError && err.code === 'already_applied');
  desk.turnEnded(SID, { via: 'Stop' });
  assert.throws(() => desk.cancelStop(SID, stop.id, {}), (err) => err.code === 'already_applied', 'ended after a hook took it: it went');
  const fresh = desk.armStop(SID, { by: '페이지' }).stop;
  assert.notEqual(fresh.id, stop.id, 'a finished stop is not the live one: a new one is armed');
  desk.cancelStop(SID, fresh.id, {});
  assert.throws(() => desk.cancelStop(SID, fresh.id, {}), (err) => err.code === 'unknown', 'cancelled already');
});

test('sweep: armed for 15 minutes with no hook point it expires; applied for 15 minutes with no turn end it ends as a timeout — neither a stopped turn', () => {
  const { desk, now } = mk();
  desk.armStop(SID, { by: '페이지' });
  now.t += 15 * MIN - 1;
  assert.deepEqual(desk.sweep(), []);
  now.t += 1;
  assert.deepEqual(desk.sweep(), [SID]);
  assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).endedAt], ['expired', now.t]);
  desk.armStop(SID, { by: '페이지' });
  now.t += 10 * MIN;
  desk.stopFor(SID, { via: 'PostToolBatch' });
  now.t += 15 * MIN - 1;
  desk.sweep();
  assert.equal(desk.stopState(SID), 'applied', 'counted from when it was applied');
  now.t += 1;
  assert.deepEqual(desk.sweep(), [SID]);
  assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).endedBy, desk.stopOf(SID).seenAt], ['ended', 'timeout', null]);
});

test('restSeen: the index saw the main turn rest — an armed stop ends (it would cut a later turn), an applied one ends seen, an ended one is marked seen (C19, review)', () => {
  const { desk, now } = mk();
  desk.armStop(SID, { by: '페이지' });
  now.t += 1000;
  assert.equal(desk.restSeen(SID), true);
  assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).endedBy, desk.stopOf(SID).seenAt], ['ended', 'rest', null], 'never reached: not a stopped turn');
  assert.equal(desk.restSeen(SID), false, 'nothing more to tell');
  assert.equal(desk.stopFor(SID, { via: 'PostToolBatch' }), null, 'a later turn\'s hook point gets nothing');
  desk.armStop(SID, { by: '페이지' });
  desk.stopFor(SID, { via: 'PreToolUse' });
  now.t += 1000;
  desk.restSeen(SID);
  assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).endedBy, desk.stopOf(SID).seenAt], ['ended', 'rest', now.t]);
  // Ended by a hook's report (a Stop), then seen at rest in the transcript.
  desk.armStop(SID, { by: '페이지' });
  desk.stopFor(SID, { via: 'PostToolBatch' });
  desk.turnEnded(SID, { via: 'Stop' });
  assert.equal(desk.stopOf(SID).seenAt, null, 'a hook\'s report is not what the transcript shows (P4)');
  now.t += 1000;
  assert.equal(desk.restSeen(SID), true);
  assert.deepEqual([desk.stopOf(SID).endedBy, desk.stopOf(SID).seenAt], ['stop', now.t]);
  assert.equal(desk.restSeen('other'), false);
});

test('the stops the desk remembers are bounded: past the limit the oldest finished ones go', () => {
  const { desk } = mk();
  for (let i = 0; i < 1200; i += 1) { const { stop } = desk.armStop(`s-${i}`, { by: 'p' }); desk.cancelStop(`s-${i}`, stop.id, {}); }
  assert.ok(desk.stops.size <= 1000, `${desk.stops.size}`);
  assert.equal(desk.stopOf('s-1199').status, 'cancelled');
});

// ── presence: the hidden tab with notifications on (D90) ───────────────────────────────────────────────────────────
test('presence: a hidden tab with notifications on does not count as watching while gate.waitForNotified is off', () => {
  const { desk, now } = mk();
  desk.markWatching(PAGE, { notified: true });
  assert.deepEqual([desk.watching(), desk.watchers(), desk.watchingAt], [false, [], 0]);
  now.t += 1000;
  desk.markWatching(PAGE);
  assert.deepEqual([desk.watching(), desk.watchers().map((w) => [w.kind, w.notified])], [true, [['page', undefined]]]);
});

test('presence: with gate.waitForNotified on, a hidden tab with notifications counts for 150 s, and watchers() lists it as such, after the tabs in view', () => {
  const { desk, now } = mk({ config: { gate: { waitForNotified: true } } });
  desk.markWatching(PAGE, { notified: true });
  desk.markWatching({ kind: 'console', id: 'c1', label: '관제 터미널' });
  assert.deepEqual(desk.watchers().map((w) => [w.kind, w.notified ?? false]), [['console', false], ['page', true]]);
  now.t += 31_000;
  assert.deepEqual([desk.watching(), desk.watchers().map((w) => [w.kind, w.notified, w.at])], [true, [['page', true, T]]], 'the console is gone; the notified tab still counts');
  now.t = T + 150_000 - 1;
  assert.equal(desk.watching(), true);
  now.t = T + 150_000;
  assert.deepEqual([desk.watching(), desk.watchers()], [false, []]);
});

test('presence: watching() reads the policy only when nothing in view beat and a notified beat is recent', () => {
  const now = { t: T };
  const state = new State(tmpDir('centaur-stop-'), () => now.t);
  let reads = 0;
  const desk = new Desk({ state, clock: () => now.t, policy: () => { reads += 1; return { gate: { waitForNotified: true } }; } });
  assert.equal(desk.watching(), false);
  desk.markWatching(PAGE);
  assert.equal(desk.watching(), true);
  assert.equal(reads, 0);
  now.t += 40_000;
  desk.markWatching(PAGE, { notified: true });
  assert.equal(desk.watching(), true);
  assert.equal(reads, 1);
  const broken = new Desk({ state, clock: () => now.t, policy: () => { throw new Error('unreadable'); } });
  broken.markWatching(PAGE, { notified: true });
  assert.equal(broken.watching(), false, 'a policy that cannot be read counts nobody');
});

test('lastGaveBack: when the session\'s last approval request went back to the terminal because nobody watched (the tower\'s clock), else null', () => {
  const { desk, now } = mk();
  assert.equal(desk.lastGaveBack(SID), null);
  desk.withdrawApproval(ask(desk).id, 'passed');
  assert.equal(desk.lastGaveBack(SID), null, 'passed: the gate stepped aside, nothing went to the terminal from the tower');
  now.t += 1000;
  desk.withdrawApproval(ask(desk).id, 'unwatched');
  assert.equal(desk.lastGaveBack(SID), T + 1000);
  now.t += 1000;
  desk.withdrawApproval(ask(desk).id, 'timeout');
  assert.equal(desk.lastGaveBack(SID), T + 1000, 'a timeout is not "nobody was watching"');
  assert.equal(desk.lastGaveBack('other'), null);
});

// ── verifier round (F1, F3, F6) ─────────────────────────────────────────────────────────────────────────────────────
test('restSeen with seen:false: the index saw the turn rest but the transcript ran on after a hook took the stop — it ends unconfirmed, and one a report ended stays unseen (F1)', () => {
  const { desk, now } = mk();
  desk.armStop(SID, { by: '페이지' });
  desk.stopFor(SID, { via: 'PreToolUse' });
  now.t += 1000;
  assert.equal(desk.restSeen(SID, { seen: false }), true);
  assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).endedBy, desk.stopOf(SID).seenAt], ['ended', 'rest', null]);
  desk.armStop(SID, { by: '페이지' });
  desk.stopFor(SID, { via: 'PostToolBatch' });
  desk.turnEnded(SID, { via: 'Stop' });
  assert.equal(desk.restSeen(SID, { seen: false }), false, 'nothing to tell');
  assert.equal(desk.stopOf(SID).seenAt, null);
  desk.armStop(SID, { by: '페이지' });
  assert.equal(desk.restSeen(SID, { seen: false }), true);
  assert.deepEqual([desk.stopOf(SID).endedBy, desk.stopOf(SID).seenAt], ['rest', null], 'armed: never reached either way');
});

test('a prompt ends an armed stop that was asked for while the session looked blocked and was not seen at work since; one seen at work stays (review 3)', () => {
  const { desk } = mk();
  desk.armStop(SID, { by: '페이지', active: false });
  assert.equal(desk.stopOf(SID).activeSeen, false);
  assert.equal(desk.turnEnded(SID, { via: 'UserPromptSubmit' }), true);
  assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).endedBy], ['ended', 'prompt']);
  desk.armStop(SID, { by: '페이지', active: false });
  assert.equal(desk.noteActive(SID), true);
  assert.equal(desk.noteActive(SID), false, 'already seen');
  assert.equal(desk.turnEnded(SID, { via: 'UserPromptSubmit' }), false);
  assert.equal(desk.stopState(SID), 'armed');
  const { desk: d2 } = mk();
  d2.armStop(SID, { by: '페이지' });
  assert.equal(d2.stopOf(SID).activeSeen, true, 'by default a stop is asked for a session at work');
});

test('turnEnded at SessionStart (a new process for the session) ends any live stop — armed or applied — as `start`, never a stopped turn (review 3)', () => {
  for (const applied of [false, true]) {
    const { desk } = mk();
    desk.armStop(SID, { by: '페이지' });
    if (applied) desk.stopFor(SID, { via: 'PostToolBatch' });
    const noted = desk.stoppedSince(SID);
    assert.equal(desk.turnEnded(SID, { via: 'SessionStart' }), true);
    assert.deepEqual([desk.stopOf(SID).status, desk.stopOf(SID).endedBy, desk.stoppedSince(SID)], ['ended', 'start', noted]);
    assert.deepEqual(desk.stopFor(SID, { via: 'SessionStart' }), null);
  }
});

test('cancelStop: a stop that denied a waiting request has gone to the session — the denial cannot be taken back (F6)', () => {
  const { desk } = mk();
  ask(desk);
  const { stop } = desk.armStop(SID, { by: '페이지' });
  assert.equal(desk.stopOf(SID).settled, 1);
  assert.throws(() => desk.cancelStop(SID, stop.id, {}), (err) => err instanceof DeskError && err.code === 'already_applied');
  assert.equal(desk.stopState(SID), 'armed');
  const { desk: d2 } = mk();
  const { stop: s2 } = d2.armStop(SID, { by: '페이지' });
  assert.equal(d2.stopOf(SID).settled, 0);
  assert.equal(d2.cancelStop(SID, s2.id, {}), true);
});
