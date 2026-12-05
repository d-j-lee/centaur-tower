// Stopping a child with whatever it started: what Centaur does when a command it ran is out of time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stopTree, taskkillPath } from '../../src/store/proc.js';

/** Every file is there: where taskkill is looked for is not what these tests are about. */
const anywhere = () => true;

test('stopTree on Windows: taskkill ends the child and everything under it at once (a kill of the child alone leaves its children running)', () => {
  const calls = [];
  stopTree({ pid: 4242 }, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: anywhere, run: (file, args, o) => { calls.push([file, args, o.windowsHide]); } });
  assert.deepEqual(calls, [['C:\\Windows\\System32\\taskkill.exe', ['/PID', '4242', '/T', '/F'], true]]);
});

test('stopTree on Windows: taskkill by its full path, whatever PATH holds (a PATH without System32 left a stop doing nothing)', () => {
  const files = [];
  const run = (file) => { files.push(file); return { status: 0 }; };
  stopTree({ pid: 1 }, { platform: 'win32', env: { SystemRoot: 'D:\\Win', PATH: 'C:\\only-a-fake' }, exists: anywhere, run });
  stopTree({ pid: 1 }, { platform: 'win32', env: { windir: 'E:\\WINDOWS', Path: '' }, exists: anywhere, run });
  stopTree({ pid: 1 }, { platform: 'win32', env: {}, exists: anywhere, run });
  assert.deepEqual(files, ['D:\\Win\\System32\\taskkill.exe', 'E:\\WINDOWS\\System32\\taskkill.exe', 'C:\\Windows\\System32\\taskkill.exe']);
});

test('taskkillPath: the first of SystemRoot, windir and C:\\Windows that holds System32\\taskkill.exe, or none', () => {
  const at = (...files) => (p) => files.includes(p);
  const tk = (root) => `${root}\\System32\\taskkill.exe`;
  const rows = [
    // [what, env, files there, want]
    ['SystemRoot', { SystemRoot: 'D:\\Win', windir: 'E:\\W' }, [tk('D:\\Win'), tk('E:\\W'), tk('C:\\Windows')], tk('D:\\Win')],
    ['a SystemRoot not expanded, windir', { SystemRoot: '%SystemDrive%\\Windows', windir: 'E:\\W' }, [tk('E:\\W'), tk('C:\\Windows')], tk('E:\\W')],
    ['neither holds it, C:\\Windows', { SystemRoot: 'D:\\gone', windir: 'E:\\gone' }, [tk('C:\\Windows')], tk('C:\\Windows')],
    ['whatever the case of the names', { SYSTEMROOT: 'D:\\Win', WinDir: 'E:\\W' }, [tk('E:\\W')], tk('E:\\W')],
    ['no variable, C:\\Windows', {}, [tk('C:\\Windows')], tk('C:\\Windows')],
    ['nowhere', { SystemRoot: 'D:\\Win' }, [], null],
  ];
  for (const [what, env, files, want] of rows) assert.equal(taskkillPath(env, at(...files)), want, what);
});

test('stopTree on Windows: when taskkill cannot run at all, or is nowhere, the child itself is still ended', () => {
  const own = [];
  stopTree({ pid: 5, kill: (s) => { own.push(s ?? 'default'); } }, { platform: 'win32', env: {}, exists: anywhere, run: () => ({ error: new Error('spawnSync taskkill.exe ENOENT') }) });
  assert.deepEqual(own, ['default']);
  const ran = [];
  const nowhere = [];
  stopTree({ pid: 5, kill: (s) => { nowhere.push(s ?? 'default'); } }, { platform: 'win32', env: { SystemRoot: 'D:\\gone' }, exists: () => false, run: (file) => { ran.push(file); } });
  assert.deepEqual([ran, nowhere], [[], ['default']], 'no taskkill to run: the child alone');
  const ok = [];
  stopTree({ pid: 5, kill: () => { ok.push('kill'); } }, { platform: 'win32', env: {}, exists: anywhere, run: () => ({ status: 0 }) });
  assert.deepEqual(ok, [], 'taskkill ran: nothing more to do');
});

test('stopTree on Windows: taskkill is given a time limit, and one out of time ends the child alone', () => {
  const given = [];
  stopTree({ pid: 6 }, { platform: 'win32', env: {}, exists: anywhere, run: (file, args, o) => { given.push(o.timeout); return { status: 0 }; } });
  assert.ok(given.length === 1 && Number.isFinite(given[0]) && given[0] > 0, `a bounded wait: ${given}`);
  const own = [];
  stopTree({ pid: 6, kill: (s) => { own.push(s ?? 'default'); } }, { platform: 'win32', env: {}, exists: anywhere, run: () => ({ error: Object.assign(new Error('spawnSync taskkill.exe ETIMEDOUT'), { code: 'ETIMEDOUT' }) }) });
  assert.deepEqual(own, ['default']);
});

test('stopTree on Windows: a child whose exit was seen is not stopped (its pid may be another process\'s by then)', () => {
  const ran = [];
  const own = [];
  const run = (file, args) => { ran.push(args[1]); return { status: 0 }; };
  const kill = (s) => { own.push(s ?? 'default'); };
  stopTree({ pid: 7, exitCode: 0, signalCode: null, kill }, { platform: 'win32', env: {}, exists: anywhere, run });
  stopTree({ pid: 8, exitCode: null, signalCode: 'SIGTERM', kill }, { platform: 'win32', env: {}, exists: anywhere, run });
  stopTree({ pid: 9, exitCode: null, signalCode: null, kill }, { platform: 'win32', env: {}, exists: anywhere, run });
  assert.deepEqual([ran, own], [['9'], []], 'only the child still running');
});

test('stopTree elsewhere: the group is signalled even after the child exited (what it started may still run in it)', () => {
  const sent = [];
  stopTree({ pid: 77, exitCode: 0, signalCode: null }, { platform: 'linux', hard: true, kill: (pid, signal) => { sent.push([pid, signal]); } });
  assert.deepEqual(sent, [[-77, 'SIGKILL']]);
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
