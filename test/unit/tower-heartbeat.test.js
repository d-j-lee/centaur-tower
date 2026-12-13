// The heartbeat's look at tower.json before it writes it again (D92, src/cli/tower.js): hooks find the tower by that
// file alone (D16, D17), so a record some other process wrote there — a fake tower's — is raised as an alarm while the
// real tower runs, once per record, and written over. The whole record is compared with the one this tower last wrote,
// a random token of this run among it (`nonce`), so a fake that keeps the real pid and port and moves only the host is
// seen too, and a record left by a tower that died is never taken for another process's: the first beat only writes
// (review-answer issue 4).
//
// The alarm goes to the door's list as its other alarms do, through `auth.raise(entry)` — the answer server (P7a) adds
// that method in this wave; the test stands in for it on the running tower's authority, so the entry's shape is pinned
// here: { what: 'tower_file', at, pid, port, host }.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { runTower, towerFileWatch } from '../../src/cli/tower.js';

const T = Date.parse('2026-11-30T09:30:00.000Z');
const own = { pid: 4242, port: 7373, host: '127.0.0.1', watchingAt: 0, demo: false, nonce: 'n0nce-of-this-run-xxxx', heartbeatAt: T };

test('towerFileWatch: nothing before this tower wrote; its own record is no alarm; another\'s is, once per record', () => {
  const watch = towerFileWatch();
  assert.equal(watch.look({ ...own, pid: 999, heartbeatAt: T - 1000 }), null, 'the first beat only writes: a dead tower\'s record is not another process\'s');
  watch.wrote(own);
  assert.equal(watch.look(own), null);
  assert.equal(watch.look(structuredClone(own)), null, 'read back from the file, the same record');
  assert.equal(watch.look(null), null, 'no record, or a stale one, sends no hook anywhere');
  assert.deepEqual(watch.look({ ...own, pid: 999, port: 8080, heartbeatAt: T + 1 }), { what: 'tower_file', pid: 999, port: 8080, host: '127.0.0.1' });
  watch.wrote({ ...own, heartbeatAt: T + 5000 });
  assert.equal(watch.look({ ...own, pid: 999, port: 8080, heartbeatAt: T + 6000 }), null, 'the same record again: told once');
  assert.equal(watch.look({ ...own, heartbeatAt: T + 5000 }), null);
  assert.equal(watch.look({ ...own, pid: 999, port: 8080, heartbeatAt: T + 11000 }), null, 'still the same record after ours came back between');
  assert.deepEqual(watch.look({ ...own, pid: 1000, port: 8080, heartbeatAt: T + 12000 }), { what: 'tower_file', pid: 1000, port: 8080, host: '127.0.0.1' }, 'another record: told again');
});

test('towerFileWatch: the real pid and port on another loopback address is another process\'s record, and so is another run\'s token', () => {
  const watch = towerFileWatch();
  watch.wrote(own);
  assert.deepEqual(watch.look({ ...own, host: '127.0.0.2' }), { what: 'tower_file', pid: 4242, port: 7373, host: '127.0.0.2' });
  assert.deepEqual(watch.look({ ...own, nonce: 'copied-from-another-run' }), { what: 'tower_file', pid: 4242, port: 7373, host: '127.0.0.1' });
  // Whatever a record holds, the alarm carries a number or null, and an address only of the characters an address has.
  assert.deepEqual(watch.look({ pid: '1; rm -rf ~', port: 1e10, host: '\u001b]0;pwned\u0007', heartbeatAt: T }), { what: 'tower_file', pid: null, port: null, host: null });
});

test('the running tower writes its token into tower.json, writes over a record another process wrote, and raises it once (D92)', async (t) => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ cwd: '/work/x' }).prompt('go').end('끝났습니다.')]);
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: () => {} });
  t.after(() => app.stop());
  const raised = [];
  app.auth.raise = (entry) => { raised.push(entry); };       // the door's method (P7a); pinned here
  const state = new State(home);
  const read = () => JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8'));
  const first = read();
  assert.equal(first.pid, process.pid);
  assert.match(first.nonce, /^[A-Za-z0-9_-]{22,}$/, 'a random token of this run, written beside the pid and the port');
  await waitFor(() => read().heartbeatAt > first.heartbeatAt);
  assert.equal(read().nonce, first.nonce, 'one token for the run');
  assert.deepEqual(raised, [], 'its own record, beat after beat, is no alarm');

  const fakeRecord = { pid: 1, port: 9, host: '127.0.0.1', watchingAt: 0, demo: false };
  state.writeTower(fakeRecord);
  await waitFor(() => raised.length > 0 && read().pid === process.pid);
  assert.deepEqual(raised.map(({ what, pid, port, host }) => ({ what, pid, port, host })), [{ what: 'tower_file', pid: 1, port: 9, host: '127.0.0.1' }]);
  assert.ok(Number.isFinite(raised[0].at));
  assert.equal(read().nonce, first.nonce, 'written over with its own record');
  // The fake keeps writing the same record: told once.
  for (let i = 0; i < 3; i += 1) { state.writeTower(fakeRecord); await waitFor(() => read().pid === process.pid); }
  assert.equal(raised.length, 1);
});

test('a tower started over a record its predecessor left — fresh, another pid — raises nothing: the first beat only writes', async (t) => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ cwd: '/work/x' }).prompt('go').end('끝났습니다.')]);
  // A pid no process has (the tower refuses to start beside a live one): a tower that crashed a moment ago.
  new State(home).writeTower({ pid: 2 ** 22 + 12345, port: 9, host: '127.0.0.1', watchingAt: 0, demo: false });
  const raised = [];
  const app = await runTower({ home, root: [root], port: 0, quiet: true, heartbeatMs: 25, log: () => {} });
  t.after(() => app.stop());
  app.auth.raise = (entry) => { raised.push(entry); };
  const read = () => JSON.parse(fs.readFileSync(path.join(home, 'tower.json'), 'utf8'));
  const at = read().heartbeatAt;
  await waitFor(() => read().heartbeatAt > at);
  assert.equal(read().pid, process.pid);
  assert.deepEqual(raised, []);
});

/** Waits for a condition the heartbeat makes true, for up to five seconds. */
async function waitFor(ok) {
  const until = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
}
