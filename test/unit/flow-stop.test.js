// The ledger's word for the human's stop of a turn and for an approval it denied (src/core/flow.js, D85). The stop's
// record is the desk's (design-truth §4.3's field names, §4.5's `unreached`), built by the stop's server; its shape is
// pinned here so that the ledger reads that shape and no other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { decisionsOf, liteOf, stopOutcome } from '../../src/core/flow.js';

const T = Date.parse('2026-11-30T09:30:00.000Z');
const stopRec = (o = {}) => ({ id: 'stp_1', sessionId: 'x', by: 'human', requestedAt: T, status: 'armed', appliedAt: null, appliedVia: null, agentHits: 0, endedAt: null, endedBy: null, unreached: false, ...o });
const working = { state: 'working', reason: 'busy', basis: 'observed', since: T };
const resting = { state: 'your_turn', reason: 'turn_done', basis: 'inferred', since: T };

test('stopOutcome: a hook taking the stop is "applied", never "stopped"; the turn stopped only once the transcript shows it over', () => {
  const rows = [
    [stopRec(), working, 'requested'],
    [stopRec({ agentHits: 2 }), working, 'agent'],
    [stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PostToolBatch' }), working, 'applied'],
    [stopRec({ status: 'applied', appliedAt: T + 1, appliedVia: 'PostToolBatch' }), resting, 'applied'],
    [stopRec({ status: 'ended', appliedAt: T + 1, endedAt: T + 2, endedBy: 'stop' }), working, 'applied'],
    [stopRec({ status: 'ended', appliedAt: T + 1, endedAt: T + 2, endedBy: 'stop' }), resting, 'stopped'],
    [stopRec({ status: 'ended', appliedAt: T + 1, endedAt: T + 2, endedBy: 'interrupt' }), resting, 'stopped'],
    [stopRec({ status: 'ended', appliedAt: T + 1, endedAt: T + 2, endedBy: 'rest' }), { ...resting, state: 'idle' }, 'stopped'],
    [stopRec({ status: 'ended', appliedAt: T + 1, endedAt: T + 2, endedBy: 'prompt' }), resting, 'unconfirmed'],
    [stopRec({ status: 'ended', appliedAt: T + 1, endedAt: T + 2, endedBy: 'timeout' }), resting, 'unconfirmed'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'timeout' }), resting, 'unconfirmed'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'stop' }), resting, 'first'],
    [stopRec({ status: 'ended', endedAt: T + 2, endedBy: 'stopFailure' }), resting, 'failed'],
    [stopRec({ status: 'ended', appliedAt: T + 1, endedAt: T + 2, endedBy: 'stopFailure' }), working, 'failed'],
    [stopRec({ status: 'cancelled', endedAt: T + 1 }), working, 'cancelled'],
    [stopRec({ status: 'expired', endedAt: T + 1 }), working, 'expired'],
    [stopRec({ status: 'paused' }), working, null],
    [null, working, null],
    ['armed', working, null],
  ];
  for (const [stop, status, want] of rows) assert.equal(stopOutcome(stop, { status }), want, JSON.stringify({ stop, status: status.state }));
  // A turn begun after the stop's end: the turn it was for is over, whatever the session is doing now.
  const ended = stopRec({ status: 'ended', appliedAt: T + 1, endedAt: T + 2, endedBy: 'stop' });
  assert.equal(stopOutcome(ended, { status: working, turns: [{ start: T - 5 }, { start: T + 3 }] }), 'stopped');
  assert.equal(stopOutcome(ended, { status: working, turns: [{ start: T - 5 }] }), 'applied');
});

test('decisionsOf: the stop is a ledger row at the time it was asked, saying what became of it, by whom and at which hook point', () => {
  const s = load(fake().prompt('go').say('작업합니다.').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다.'));
  const story = buildStory(s);
  const stop = stopRec({ status: 'ended', requestedAt: s.lastTs - 1000, appliedAt: s.lastTs - 500, appliedVia: 'PreToolUse', endedAt: s.lastTs, endedBy: 'stop' });
  const row = decisionsOf({ story, stop, status: resting }).find((d) => d.kind === 'stop');
  assert.deepEqual(row, { ts: s.lastTs - 1000, kind: 'stop', line: null, text: null, outcome: 'stopped', ref: 1, via: 'PreToolUse', by: 'human', id: 'stp_1' });
  // Still open and not reaching the session: the row says so; an ended one does not.
  const open = decisionsOf({ story, stop: stopRec({ requestedAt: s.lastTs, unreached: true }), status: working }).find((d) => d.kind === 'stop');
  assert.deepEqual([open.outcome, open.unreached], ['requested', true]);
  assert.equal(Object.hasOwn(decisionsOf({ story, stop: { ...stop, unreached: true }, status: resting }).find((d) => d.kind === 'stop'), 'unreached'), false);
  // No stop, or one of a shape not known: no row.
  for (const none of [null, undefined, stopRec({ status: 'paused' })]) assert.equal(decisionsOf({ story, stop: none, status: resting }).some((d) => d.kind === 'stop'), false);
});

test('decisionsOf: an approval a stop denied came to "stopped" with no reason of the human\'s; the human\'s own denial stays a denial', () => {
  const base = { id: 'apr_1', requestedAt: T, decidedAt: T + 1, rule: 'rm-rf', command: 'rm -rf ./build', decidedBy: 'human' };
  const [stopped] = decisionsOf({ approvalsDecided: [{ ...base, decision: 'deny', note: 'stopped', stopped: true }] });
  assert.deepEqual([stopped.kind, stopped.outcome, stopped.reason], ['approval', 'stopped', null]);
  const [denied] = decisionsOf({ approvalsDecided: [{ ...base, decision: 'deny', note: 'stopped' }] });
  assert.equal(denied.outcome, 'deny', 'a person who wrote "stopped" denied it');
  const [planted] = decisionsOf({ approvalsDecided: [{ ...base, decision: 'allow', stopped: true }] });
  assert.equal(planted.outcome, 'allow', 'only a denial is a stop\'s');
});

test('liteOf: the page reads the stop\'s row in the lite detail\'s decisions, judged by the detail\'s own status', () => {
  const s = load(fake().prompt('go').say('작업합니다.').pending('Bash', { command: 'npm test' }));
  const detail = { id: 'x', story: buildStory(s), commands: s.commands, files: [], intents: [], evidenceDetail: {}, jobs: {}, approvals: [], directives: [],
    status: working, stop: stopRec({ status: 'applied', requestedAt: s.lastTs, appliedAt: s.lastTs + 1, appliedVia: 'PostToolBatch' }) };
  const row = liteOf(detail).decisions.find((d) => d.kind === 'stop');
  assert.deepEqual([row.outcome, row.via], ['applied', 'PostToolBatch']);
  assert.equal(liteOf(detail).stop.status, 'applied', 'the record itself passes through for the deck');
});
