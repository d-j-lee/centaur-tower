import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../../src/core/redact.js';
import { PARTITION_ID, PARTITION_KINDS, DEFAULT_KIND, pathKey, partitionId, partitionsOf, partitionOfRoot, reachOf } from '../../src/core/partition.js';

test('partition: an account is a config folder; its id is the first 8 hex digits of the hash of the folder\'s one spelling (D114)', () => {
  const id = partitionId('/home/a/.claude', { win: false });
  assert.match(id, PARTITION_ID);
  assert.equal(id, sha256('/home/a/.claude').slice(0, 8));
  assert.deepEqual([[...PARTITION_KINDS], DEFAULT_KIND], [['personal', 'work'], 'work']);
});

test('partition: on Windows one folder however it is written — case, separators, a trailing separator, the \\\\?\\ prefix — is one account (D54, D69)', () => {
  const ids = ['C:\\Users\\A\\.claude', 'c:/users/a/.claude/', '\\\\?\\C:\\Users\\A\\.claude', 'C:\\USERS\\a\\.CLAUDE'].map((r) => partitionId(r, { win: true }));
  assert.equal(new Set(ids).size, 1);
  assert.equal(pathKey('C:\\Users\\A\\.claude', { win: true }), 'c:\\users\\a\\.claude');
});

test('partition: off Windows the case is the folder\'s own — /home/a/.claude and /home/a/.Claude are two accounts', () => {
  assert.notEqual(partitionId('/home/a/.claude', { win: false }), partitionId('/home/a/.Claude', { win: false }));
  assert.equal(partitionId('/home/a/.claude/', { win: false }), partitionId('/home/a/.claude', { win: false }));
});

test('partition: what is not an absolute folder has no account, and a root no account was made for is in none (D114)', () => {
  for (const bad of ['', 'relative/.claude', null, undefined, '/a/../b']) assert.equal(partitionId(bad, { win: false }), null, String(bad));
  const { list } = partitionsOf(['/home/a/.claude'], { win: false });
  assert.equal(partitionOfRoot('/home/a/.claude/', list, { win: false }), list[0].id);
  assert.equal(partitionOfRoot('/home/b/.claude', list, { win: false }), null);
  assert.equal(partitionOfRoot(null, list, { win: false }), null);
});

test('partition: the same folder given twice is one account; two folders whose ids meet are no account at all, and said (D114)', () => {
  assert.deepEqual(partitionsOf(['/a/.claude', '/a/.claude/'], { win: false }).list, [{ id: partitionId('/a/.claude', { win: false }), root: '/a/.claude' }]);
  const meet = () => 'f'.repeat(64);
  assert.deepEqual(partitionsOf(['/a/.claude', '/b/.claude', '/c/x'], { win: false, hash: meet }), { list: [], collisions: [['/a/.claude', '/b/.claude'], ['/a/.claude', '/c/x']] });
});

test('partition: a folder no account was made for is in none even when its id meets a listed one\'s, and a folder named again in another spelling is not said twice', () => {
  const meet = () => 'f'.repeat(64);
  const { list } = partitionsOf(['/a/.claude'], { win: false, hash: meet });
  assert.deepEqual(list, [{ id: 'ffffffff', root: '/a/.claude' }]);
  assert.equal(partitionOfRoot('/a/.claude/', list, { win: false, hash: meet }), 'ffffffff');
  assert.equal(partitionOfRoot('/b/.claude', list, { win: false, hash: meet }), null);
  assert.deepEqual(partitionsOf(['/a/.claude', '/b/.claude', '/b/.claude/'], { win: false, hash: meet }).collisions, [['/a/.claude', '/b/.claude']]);
});

test('reach: a digest whose sessions are all in the account of the run\'s own folder says nothing more — a tower over its one config folder, the default (D43)', () => {
  const { list } = partitionsOf(['/home/a/.claude'], { win: false });
  const [a] = list;
  assert.equal(reachOf({ partitions: [a.id], accounts: list, runRoot: '/home/a/.claude', win: false }), null);
  assert.equal(reachOf({ partitions: [a.id, a.id], accounts: list, runRoot: '/home/a/.claude/', win: false }), null, 'the run\'s folder in another spelling is the same folder');
  assert.equal(reachOf({ partitions: [a.id], accounts: list, runRoot: '/home/a/.claude', credentials: ['ANTHROPIC_API_KEY'], win: false }), null, 'nothing goes to another account than before');
  assert.equal(reachOf({ partitions: [], accounts: list, runRoot: '/home/b/.claude', win: false }), null, 'a digest with no session holds no account\'s');
});

test('reach: a session in another account goes through the run\'s folder\'s login: both are named, the desk\'s name or none, with the credential variables by name (D43)', () => {
  const { list } = partitionsOf(['/home/a/.claude', '/home/a/.claude-work'], { win: false });
  const [a, w] = list;
  const accounts = [{ ...a, name: null }, { ...w, name: '회사' }];
  assert.deepEqual(reachOf({ partitions: [w.id], accounts, runRoot: '/home/a/.claude', credentials: ['ANTHROPIC_API_KEY'], win: false }), {
    from: [{ id: w.id, name: '회사', root: '/home/a/.claude-work' }],
    run: { id: a.id, name: null, root: '/home/a/.claude' },
    credentials: ['ANTHROPIC_API_KEY'],
    mixed: false,
  });
  // partitionsOf's list has no names: none is made up.
  assert.deepEqual(reachOf({ partitions: [w.id], accounts: list, runRoot: '/home/a/.claude', win: false }).from, [{ id: w.id, name: null, root: '/home/a/.claude-work' }]);
});

test('reach: a fleet that bundles several accounts says so, in the tower\'s order of its accounts; a session in no account and a run folder the tower does not read are said as such (D43)', () => {
  const { list } = partitionsOf(['/x/one', '/x/two', '/x/three'], { win: false });
  const [one, two, three] = list;
  const r = reachOf({ partitions: [three.id, one.id, three.id, null], accounts: list, runRoot: '/x/one', win: false });
  assert.deepEqual(r.from.map((f) => f.id), [one.id, three.id, null], 'the accounts in the tower\'s order, each once, then the sessions in none');
  assert.equal(r.mixed, true);
  assert.deepEqual(r.from.at(-1), { id: null, name: null, root: null });
  assert.equal(r.run.id, one.id);
  // A tower given only --root folders other than its own config folder: the run's folder is in no account of its.
  const elsewhere = reachOf({ partitions: [two.id], accounts: list, runRoot: '/home/u/.claude', win: false });
  assert.deepEqual(elsewhere.run, { id: null, name: null, root: '/home/u/.claude' });
  assert.equal(elsewhere.mixed, false);
  assert.deepEqual(elsewhere.credentials, []);
  // One account alone, not the run's: the digest is that account's, and goes through another login.
  assert.deepEqual(reachOf({ partitions: [two.id, two.id], accounts: list, runRoot: '/x/one', win: false }).from, [{ id: two.id, name: null, root: '/x/two' }]);
});
