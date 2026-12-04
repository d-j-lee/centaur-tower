// Stopping a child with whatever it started: what Centaur does when a command it ran is out of time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stopTree } from '../../src/store/proc.js';

test('stopTree on Windows: taskkill ends the child and everything under it at once (a kill of the child alone leaves its children running)', () => {
  const calls = [];
  stopTree({ pid: 4242 }, { platform: 'win32', run: (file, args, o) => { calls.push([file, args, o.windowsHide]); } });
  assert.deepEqual(calls, [['taskkill', ['/PID', '4242', '/T', '/F'], true]]);
});

test('stopTree elsewhere: the process group the child leads gets the signal, SIGKILL when hard', () => {
  const sent = [];
  const kill = (pid, signal) => { sent.push([pid, signal]); };
  stopTree({ pid: 77 }, { platform: 'linux', kill });
  stopTree({ pid: 77 }, { platform: 'darwin', hard: true, kill });
  assert.deepEqual(sent, [[-77, 'SIGTERM'], [-77, 'SIGKILL']]);
});

test('stopTree: no group to signal, the child itself; nothing started or already gone, nothing thrown', () => {
  const own = [];
  const child = { pid: 9, kill: (signal) => { own.push(signal); } };
  stopTree(child, { platform: 'linux', hard: true, kill: () => { throw Object.assign(new Error('no such process'), { code: 'ESRCH' }); } });
  assert.deepEqual(own, ['SIGKILL']);
  const none = [];
  stopTree({ pid: undefined, kill: () => none.push('kill') }, { platform: 'linux', kill: () => none.push('group') });
  stopTree({ pid: undefined }, { platform: 'win32', run: () => none.push('taskkill') });
  assert.deepEqual(none, [], 'a child that never started has no pid to stop');
  stopTree({ pid: 9, kill: () => { throw new Error('gone'); } }, { platform: 'linux', kill: () => { throw new Error('gone'); } });
  stopTree({ pid: 9 }, { platform: 'win32', run: () => { throw new Error('no taskkill'); } });
});
