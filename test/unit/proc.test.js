// Stopping a child with whatever it started: what Centaur does when a command it ran is out of time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stopTree } from '../../src/store/proc.js';

test('stopTree on Windows: taskkill ends the child and everything under it at once (a kill of the child alone leaves its children running)', () => {
  const calls = [];
  stopTree({ pid: 4242 }, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, run: (file, args, o) => { calls.push([file, args, o.windowsHide]); } });
  assert.deepEqual(calls, [['C:\\Windows\\System32\\taskkill.exe', ['/PID', '4242', '/T', '/F'], true]]);
});

test('stopTree on Windows: taskkill by its full path, whatever PATH holds (a PATH without System32 left a stop doing nothing)', () => {
  const files = [];
  const run = (file) => { files.push(file); return { status: 0 }; };
  stopTree({ pid: 1 }, { platform: 'win32', env: { SystemRoot: 'D:\\Win', PATH: 'C:\\only-a-fake' }, run });
  stopTree({ pid: 1 }, { platform: 'win32', env: { windir: 'E:\\WINDOWS', Path: '' }, run });
  stopTree({ pid: 1 }, { platform: 'win32', env: {}, run });
  assert.deepEqual(files, ['D:\\Win\\System32\\taskkill.exe', 'E:\\WINDOWS\\System32\\taskkill.exe', 'C:\\Windows\\System32\\taskkill.exe']);
});

test('stopTree on Windows: when taskkill cannot run at all, the child itself is still ended', () => {
  const own = [];
  stopTree({ pid: 5, kill: (s) => { own.push(s ?? 'default'); } }, { platform: 'win32', env: {}, run: () => ({ error: new Error('spawnSync taskkill.exe ENOENT') }) });
  assert.deepEqual(own, ['default']);
  const ok = [];
  stopTree({ pid: 5, kill: () => { ok.push('kill'); } }, { platform: 'win32', env: {}, run: () => ({ status: 0 }) });
  assert.deepEqual(ok, [], 'taskkill ran: nothing more to do');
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
