// src/store/glance.js: the display-only file that carries the fleet's glance out of the tower (D44).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir, T0 } from '../helpers.js';
import { writeGlance, readGlance, removeGlance, glancePath, GLANCE_SCHEMA, ACCOUNTS_MAX, FOLDERS_MAX } from '../../src/store/glance.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const alive = () => true;
const fileAt = (at, sessions = []) => ({
  schema: GLANCE_SCHEMA, at, writer: { pid: 4242, kind: 'tower' }, tower: { watching: true, gate: 'on' },
  fleet: { needs_you: 1, working: 0, your_turn: 0, idle: 0, approvals: 1, queued: 0 }, rate: null, sessions,
});
const session = (id) => ({ id, label: 'shop-api', state: 'needs_you', basis: 'observed', reason: 'approval', since: T0, signal: { code: 'approval', level: 3 },
  intent: null, tool: null, evidence: 'na', editsAfter: 0, context: { pct: 12, window: 200_000, exact: false }, agents: { running: 0, failed: 0 },
  jobs: { running: 0, unknown: 0 }, approvals: [{ rule: 'force-push', since: T0, deadline: T0 + 120_000 }], queued: 0, memos: 0, cost: { usd: null, live: false }, mode: null, rank: 1 });

test('the glance is written whole and read back as written, private to its owner', () => {
  const home = tmpDir();
  const file = fileAt(T0, [session('s1')]);
  assert.equal(writeGlance(home, file, { now: T0 }), 'written');
  const got = readGlance(home, { now: T0 + 1000, isAlive: alive });
  assert.deepEqual(got.file, file);
  assert.equal(got.stale, false);
  assert.ok(got.age >= 0 && got.age <= 1000, String(got.age));
  assert.deepEqual(fs.readdirSync(home), ['glance.json'], 'no temporary file is left behind');
  if (process.platform !== 'win32') assert.equal(fs.statSync(glancePath(home)).mode & 0o777, 0o600);
  // at most 200 sessions are written, and read
  writeGlance(home, fileAt(T0, Array.from({ length: 250 }, (_, i) => session(`s${i}`))), { now: T0 });
  assert.equal(readGlance(home, { now: T0, isAlive: alive }).file.sessions.length, 200);
});

test('a glance over 256 KB drops its last sessions until it fits; a file over 256 KB is not read', () => {
  const home = tmpDir();
  const big = fileAt(T0, Array.from({ length: 200 }, (_, i) => ({ ...session(`s${i}`), intent: 'x'.repeat(1500) })));
  assert.ok(JSON.stringify(big).length > 300_000);
  assert.equal(writeGlance(home, big, { now: T0 }), 'written');
  const size = fs.statSync(glancePath(home)).size;
  assert.ok(size <= 256 * 1024, String(size));
  const got = readGlance(home, { now: T0, isAlive: alive });
  // The fleet comes in order (fleetOf: who waits first), so what is dropped is its tail.
  assert.ok(got.file.sessions.length > 100 && got.file.sessions.length < 200, String(got.file.sessions.length));
  assert.deepEqual(got.file.sessions.map((e) => e.id), big.sessions.slice(0, got.file.sessions.length).map((e) => e.id));
  assert.deepEqual(got.file.fleet, big.fleet, 'the counts still count every session');
  // One more session would not have fitted.
  const one = Buffer.byteLength(JSON.stringify(big.sessions[got.file.sessions.length])) + 1;
  assert.ok(size + one > 256 * 1024, `${size} + ${one}`);
  // Only a frame that is too large by itself is refused.
  assert.equal(writeGlance(tmpDir(), { ...big, tower: { note: 'y'.repeat(300_000) } }, { now: T0 }), 'too_large');
  fs.writeFileSync(glancePath(home), JSON.stringify(big));
  assert.equal(readGlance(home, { now: T0, isAlive: alive }), null);
});

test('sessions at their clips in Hangul: the 200-session cap and the byte cap agree, and the glance is still there', () => {
  const home = tmpDir();
  const ko = (n) => '가나다라마바사아자차'.repeat(Math.ceil(n / 10)).slice(0, n);
  const full = fileAt(T0, Array.from({ length: 200 }, (_, i) => ({ ...session(`s${i}`), label: ko(80), title: ko(80), intent: ko(120) })));
  assert.ok(Buffer.byteLength(JSON.stringify(full)) > 256 * 1024);
  assert.equal(writeGlance(home, full, { now: T0 }), 'written');
  assert.ok(readGlance(home, { now: T0, isAlive: alive }).file.sessions.length > 0);
});

test('a malformed glance reads as no glance', () => {
  const home = tmpDir();
  for (const text of ['{', 'null', '[]', JSON.stringify({ ...fileAt(T0), schema: 'centaur.glance/9' }), JSON.stringify({ ...fileAt(T0), at: 'soon' }),
    JSON.stringify({ ...fileAt(T0), writer: null }), JSON.stringify({ ...fileAt(T0), sessions: 'many' })]) {
    fs.writeFileSync(glancePath(home), text);
    assert.equal(readGlance(home, { now: T0, isAlive: alive }), null, text.slice(0, 40));
  }
  assert.equal(readGlance(tmpDir(), { now: T0, isAlive: alive }), null, 'no file');
});

test('an old glance is stale after 15 s and gone after 60 s, or as soon as its writer is', () => {
  const home = tmpDir();
  writeGlance(home, fileAt(T0), { now: T0 });
  assert.equal(readGlance(home, { now: T0 + 20_000, isAlive: alive }).stale, true);
  assert.equal(readGlance(home, { now: T0 + 70_000, isAlive: alive }), null);
  assert.equal(readGlance(home, { now: T0 + 1000, isAlive: () => false }), null, 'a dead writer');
  // A time from the future (a planted file, a clock that was ahead) proves nothing about freshness: stale at once,
  // and its age is the file's own time, so it is gone 60 s after that like any other.
  const future = tmpDir();
  fs.writeFileSync(glancePath(future), JSON.stringify(fileAt(T0 + 365 * 86_400_000)));
  const old = new Date(T0 - 3_600_000);
  fs.utimesSync(glancePath(future), old, old);
  for (const later of [0, 70_000, 3_600_000]) assert.equal(readGlance(future, { now: T0 + later, isAlive: alive }), null, `+${later}`);
  fs.utimesSync(glancePath(future), new Date(T0), new Date(T0));
  const ahead = readGlance(future, { now: T0 + 1000, isAlive: alive });
  assert.deepEqual([ahead?.stale, ahead?.age], [true, 1000]);
  assert.equal(readGlance(future, { now: T0 + 70_000, isAlive: alive }), null);
  // A file whose own time is in the future as well has no time to go by: no glance.
  fs.utimesSync(glancePath(future), new Date(T0 + 86_400_000), new Date(T0 + 86_400_000));
  assert.equal(readGlance(future, { now: T0, isAlive: alive }), null);
  removeGlance(home);
  assert.ok(!fs.existsSync(glancePath(home)));
  removeGlance(home);
});

test('nothing is written while nothing changes, yet the file stays fresh for its readers', () => {
  const home = tmpDir();
  const results = [];
  results.push(writeGlance(home, fileAt(T0, [session('s1')]), { now: T0 }));
  for (let tick = 1; tick <= 100; tick += 1) results.push(writeGlance(home, fileAt(T0 + tick * 1000, [session('s1')]), { now: T0 + tick * 1000 }));
  assert.deepEqual([results[0], results.slice(1).filter((r) => r === 'written').length], ['written', 0]);
  const got = readGlance(home, { now: T0 + 101_000, isAlive: alive });
  assert.equal(got.file.at, T0, 'the content is the first one written');
  assert.equal(got.stale, false, 'kept fresh without writing it again');
  assert.equal(writeGlance(home, fileAt(T0 + 102_000, [session('s2')]), { now: T0 + 102_000 }), 'written', 'a change is written');
});

test('the glance is for display only: no hook, gate, desk, server or core module reads it', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []));
  const readers = [];
  for (const dir of ['src/hooks', 'src/core', 'src/server', 'src/store']) {
    for (const f of walk(path.join(ROOT, dir))) {
      if (f.endsWith(`${path.sep}glance.js`) && f.includes(`${path.sep}store${path.sep}`)) continue;
      if (/from\s+['"][^'"]*store\/glance\.js['"]|from\s+['"]\.\/glance\.js['"]/.test(fs.readFileSync(f, 'utf8'))) readers.push(path.relative(ROOT, f));
    }
  }
  assert.deepEqual(readers, []);
});

test('the folders of a glance: read back as written, the first 64, and what is no path a reader can compare is left out; a glance that names none has none', () => {
  const home = tmpDir();
  const read = (folders) => { writeGlance(home, { ...fileAt(T0, [session('s1')]), folders }, { now: T0 }); return readGlance(home, { now: T0, isAlive: alive }).file; };
  assert.deepEqual(read(['/home/dj/.claude', 'C:\\Users\\dj\\.claude-work']).folders, ['/home/dj/.claude', 'C:\\Users\\dj\\.claude-work']);
  assert.equal(FOLDERS_MAX, 64);
  assert.equal(read(Array.from({ length: 70 }, (_, i) => `/r${i}`)).folders.length, 64);
  assert.deepEqual(read([null, 7, '', {}, `/${'x'.repeat(4096)}`, '/a']).folders, ['/a']);
  assert.deepEqual(read([null]).folders, [], 'folders that name nothing are no older tower\'s glance');
  for (const none of [undefined, {}, 'x', null]) assert.ok(!('folders' in read(none)), JSON.stringify(none));
});

test('the accounts of a glance: read back as written, at most 16, and an item no reader can draw is left out', () => {
  const home = tmpDir();
  const account = (id, over = {}) => ({ id, folder: '.claude', name: null, kind: null, stopped: null, intake: null, ...over });
  const stopped = { type: 'five_hour', resetsAt: T0 + 3600_000, sessionId: 's1', observedAt: T0 };
  const good = [account('0a1b2c3d', { folder: '.claude-work', name: '회사 일', kind: 'work', stopped }), account('11111111', { kind: 'personal', intake: { fiveHourPct: 12, at: T0 } })];
  const read = (accounts) => { writeGlance(home, { ...fileAt(T0, [session('s1')]), accounts }, { now: T0 }); return readGlance(home, { now: T0, isAlive: alive }).file; };
  assert.deepEqual(read(good).accounts, good);
  assert.equal(ACCOUNTS_MAX, 16);
  assert.equal(read(Array.from({ length: 20 }, (_, i) => account(`000000${10 + i}`))).accounts.length, 16);
  const bad = [null, 'x', [], account('nothex00'), account('0a1b2c3'), account('22222222', { folder: '' }), account('33333333', { folder: 7 })];
  assert.deepEqual(read([...bad, good[0]]).accounts, [good[0]]);
  assert.deepEqual(read([account('44444444', { folder: 'f'.repeat(300), name: 'n'.repeat(300), kind: 'boss', stopped: { type: 'x' }, intake: 'much' })]).accounts,
    [account('44444444', { folder: `${'f'.repeat(79)}…`, name: `${'n'.repeat(79)}…` })], 'names cut; an unknown kind, a stop with no time and a report that is no object are none');
  for (const none of [bad, [], {}, 'x', null]) assert.ok(!('accounts' in read(none)), JSON.stringify(none)?.slice(0, 40));
});
