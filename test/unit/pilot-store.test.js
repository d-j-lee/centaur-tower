// The autopilot's store: the account folders in the state directory, the desk that holds each account's level and
// declaration in memory (D112), and its journal (D113).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../helpers.js';
import { State, DEFAULT_CONFIG } from '../../src/store/state.js';
import { standing } from '../../src/core/pilot/status.js';

const P = '0a1b2c3d';

test('state: an account folder is <home>/pilot/<8 hex digits>, the owner\'s alone; any other name is refused', () => {
  const state = new State(tmpDir('centaur-home-'));
  assert.equal(state.pilotDir(P), path.join(state.home, 'pilot', P));
  for (const bad of ['0A1B2C3D', '0a1b2c3', '0a1b2c3d0', '../x', '', null, undefined]) assert.throws(() => state.pilotDir(bad), /invalid account id/, String(bad));
  assert.equal(state.readPilot(P, 'state'), null);
  state.writePilot(P, 'state', { v: 1, name: '개인' });
  assert.deepEqual(state.readPilot(P, 'state'), { v: 1, name: '개인' });
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(state.home, 'pilot')).mode & 0o777, 0o700);
    assert.equal(fs.statSync(state.pilotDir(P)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(state.pilotDir(P), 'state.json')).mode & 0o777, 0o600);
  }
});

test('standing: the autopilot stands only where the policy says pilot.enabled true, and the default says false', () => {
  assert.equal(standing(DEFAULT_CONFIG), false);
  assert.equal(standing({ ...DEFAULT_CONFIG, pilot: { enabled: true } }), true);
  for (const odd of [null, undefined, {}, { pilot: null }, { pilot: { enabled: 'yes' } }, { pilot: { enabled: 1 } }]) assert.equal(standing(odd), false, JSON.stringify(odd));
});
