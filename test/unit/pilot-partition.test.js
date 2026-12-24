import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../../src/core/redact.js';
import { PARTITION_ID, PARTITION_KINDS, DEFAULT_KIND, pathKey, partitionId, partitionsOf, partitionOfRoot, accountKeyOf, folderNames } from '../../src/core/partition.js';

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

test('accountKeyOf: a config folder\'s key is its autopilot account\'s id, and a folder that has none still gets one', () => {
  for (const [root, win] of [['/home/a/.claude', false], ['C:\\Users\\A\\.claude', true]]) assert.equal(accountKeyOf(root, { win }), partitionId(root, { win }));
  assert.equal(accountKeyOf('C:\\Users\\A\\.claude', { win: true }), accountKeyOf('c:/users/a/.claude/', { win: true }));
  assert.equal(partitionId('relative/.claude', { win: false }), null);
  assert.equal(accountKeyOf('relative/.claude', { win: false }), sha256('relative/.claude').slice(0, 8));
  for (const bad of ['', null, undefined]) assert.match(accountKeyOf(bad, { win: false }), PARTITION_ID, String(bad));
});

test('folderNames: a folder is called by its last segment; two of one name are told apart by the folders above', () => {
  const names = (roots, win = false) => [...folderNames(roots, { win }).values()];
  assert.deepEqual([...folderNames(['/home/a/.claude', '/home/a/.claude-work/'], { win: false })], [['/home/a/.claude', '.claude'], ['/home/a/.claude-work/', '.claude-work']]);
  assert.deepEqual(names(['/home/a/.claude', '/home/b/.claude', '/home/c/work']), ['a/.claude', 'b/.claude', 'work']);
  assert.deepEqual(names(['/x/a/.claude', '/y/a/.claude', '/b/.claude']), ['x/a/.claude', 'y/a/.claude', 'b/.claude']);
  assert.deepEqual(names(['/.claude', '/a/.claude']), ['.claude', 'a/.claude']);
  assert.deepEqual(names(['C:\\Users\\kim\\.claude', 'D:\\work\\.Claude'], true), ['kim/.claude', 'work/.Claude'], 'on Windows a name has no case of its own');
  assert.deepEqual(names(['/home/a/.claude', '/home/a/.claude/']), ['.claude', '.claude'], 'one folder written twice is one name');
  assert.deepEqual(names(['/', '']), ['/', '']);
});
