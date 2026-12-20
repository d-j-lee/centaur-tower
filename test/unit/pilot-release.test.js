// src/core/pilot/release.js: whether a pilot item (origin `pilot`, D111) may go out at this hook point.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pilotRelease, PILOT_POINTS } from '../../src/core/pilot/release.js';
import { releaseFor } from '../../src/core/release.js';

const clear = { stoppedSince: false, deniedSince: false, withdrawnSince: false, passedOnly: false };

test('pilotRelease: mid-turn it holds after a stop, a denial or a withdrawal since the human prompted, and asks nothing of the chain or the question (D111)', () => {
  for (const via of ['PreToolUse', 'PostToolBatch']) {
    assert.deepEqual(pilotRelease({ via, ...clear, chain: 0, chainUsed: 9 }), { ok: true }, `${via}: the chain and the question are a turn end's`);
    assert.deepEqual(pilotRelease({ via, ...clear, stoppedSince: true, deniedSince: true }), { ok: false, why: 'stopped' });
    assert.deepEqual(pilotRelease({ via, ...clear, deniedSince: true }), { ok: false, why: 'denied' });
    assert.deepEqual(pilotRelease({ via, ...clear, withdrawnSince: true }), { ok: false, why: 'withdrawn' });
    assert.deepEqual(pilotRelease({ via, ...clear, withdrawnSince: true, passedOnly: true }), { ok: false, why: 'passed' });
    assert.deepEqual(pilotRelease({ via }), { ok: false, why: 'denied' }, `${via}: facts not known hold`);
  }
});

test('pilotRelease: at a Stop it is the D35 guard itself', () => {
  const cases = [{}, { chain: 1, chainUsed: 0, ...clear, endsOnQuestion: false }, { chain: 1, chainUsed: 1, ...clear, endsOnQuestion: false },
    { chain: 1, chainUsed: 0, ...clear, endsOnQuestion: true }, { chain: 2, chainUsed: 0, ...clear }, { chain: 2, chainUsed: 0, ...clear, endsOnQuestion: false, withdrawnSince: true, passedOnly: true }];
  for (const facts of cases) assert.deepEqual(pilotRelease({ via: 'Stop', ...facts }), releaseFor(facts), JSON.stringify(facts));
});

test('pilotRelease: anywhere else a pilot item does not go — a prompt, a session start, a wake, a point it does not know', () => {
  assert.deepEqual([...PILOT_POINTS], ['PreToolUse', 'PostToolBatch', 'Stop']);
  assert.ok(Object.isFrozen(PILOT_POINTS));
  for (const via of ['UserPromptSubmit', 'SessionStart', 'Wake', 'unknown', undefined]) assert.deepEqual(pilotRelease({ via, chain: 1, chainUsed: 0, ...clear, endsOnQuestion: false }), { ok: false, why: 'off' }, String(via));
});
