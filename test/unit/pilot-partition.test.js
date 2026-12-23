import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../../src/core/redact.js';
import { PARTITION_ID, PARTITION_KINDS, DEFAULT_KIND, pathKey, partitionId, partitionsOf, partitionOfRoot } from '../../src/core/partition.js';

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
