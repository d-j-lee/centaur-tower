// What one part of the tower calls another by (src/core/refs.js): one text per object, its kind before it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LINK_GRADES, REF_KINDS, REF_MAX, sessionRef, approvalRef, directiveRef, stopRef, prRef, repoOf, parseRef, refOfTrigger } from '../../src/core/refs.js';
import { PARTITION_ID } from '../../src/core/partition.js';
import { analyzeCommand } from '../../src/core/shell.js';
import { isSafeId } from '../../src/store/state.js';
import { hookClosure, staticImports } from '../../scripts/hook-closure.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '7a1c0de5-0000-4000-8000-000000000001';

test('refs: every kind goes out as one text and comes back whole', () => {
  const table = [
    [sessionRef(SID, '0a1b2c3d'), `session:${SID}@0a1b2c3d`, { kind: 'session', id: SID, account: '0a1b2c3d' }],
    [sessionRef(SID), `session:${SID}`, { kind: 'session', id: SID, account: null }],
    [approvalRef('a1'), 'approval:a1', { kind: 'approval', id: 'a1' }],
    [directiveRef('d_2.x-3'), 'directive:d_2.x-3', { kind: 'directive', id: 'd_2.x-3' }],
    [stopRef('s1'), 'stop:s1', { kind: 'stop', id: 's1' }],
    [prRef({ repo: 'Acme/Shop.api', number: 12 }), 'pr:acme/shop.api#12', { kind: 'pr', repo: 'acme/shop.api', number: 12 }],
  ];
  for (const [made, text, parts] of table) {
    assert.equal(made, text);
    assert.deepEqual(parseRef(text), parts);
  }
  assert.deepEqual(REF_KINDS, ['session', 'approval', 'directive', 'stop', 'pr']);
  assert.deepEqual([...new Set(table.map(([, , p]) => p.kind))], REF_KINDS);
  assert.deepEqual(LINK_GRADES, ['observed', 'order', 'inferred'], 'the surest first');
  assert.ok(Object.isFrozen(REF_KINDS) && Object.isFrozen(LINK_GRADES));
});

test('refs: an id that could be read two ways, or that a person cannot see, makes no reference — the same ids the state directory refuses', () => {
  const bad = ['', 'x'.repeat(129), 'a:b', 'a@b', 'a/b', 'a#b', 'a b', 'a\n', 'a\u0000', 'a\u202eb', '가', '..', 'a..b', '.a', '-a', '_a', null, undefined, 5, {}, ['a']];
  for (const id of bad) {
    for (const make of [sessionRef, approvalRef, directiveRef, stopRef]) assert.equal(make(id), null, `${make.name} ${JSON.stringify(id)}`);
  }
  for (const id of [...bad, 'a', SID, 'x'.repeat(128), 'A.b_c-9']) assert.equal(approvalRef(id) !== null, isSafeId(id), JSON.stringify(id));
});

test('refs: a second spelling of a reference is not that reference', () => {
  const wrong = [
    'pr:Acme/shop#1', 'pr:acme/shop#01', 'pr:acme/shop#0', 'pr:acme/shop#1e3', 'pr:acme/shop#-1', 'pr:acme/shop', 'pr:acme/shop#1#2', 'pr:acme/shop#9007199254740993',
    `session:${SID}@`, `session:${SID}@0a1b2c3`, `session:${SID}@0A1B2C3D`, `session:${SID}@0a1b2c3d@0a1b2c3d`, 'session:', 'session',
    'APPROVAL:a1', 'approval:a:1', ' approval:a1', 'approval:a1 ', 'approval:a1\n', 'check:a1', 'line:0a1b2c3d/1', 'constructor:x', '__proto__:x', '', ':a1', 'a1',
    null, undefined, 5, {}, ['approval:a1'], 'approval:' + 'a'.repeat(1_000_000),
  ];
  for (const text of wrong) assert.equal(parseRef(text), null, String(text).slice(0, 80));
});

test('refs: the longest reference that can be made fits REF_MAX and reads back', () => {
  const pr = prRef({ repo: `${'o'.repeat(100)}/${'r'.repeat(100)}`, number: Number.MAX_SAFE_INTEGER });
  const session = sessionRef('x'.repeat(128), '0a1b2c3d');
  assert.equal(REF_MAX, 280);
  for (const text of [pr, session]) { assert.ok(text.length <= REF_MAX); assert.ok(parseRef(text)); }
  assert.equal(prRef({ repo: `${'o'.repeat(101)}/r`, number: 1 }), null);
});

test('refs: a pull request is its repository and number — capitals do not matter, and no repository makes no reference', () => {
  assert.equal(prRef({ repo: 'O/R', number: 2 }), prRef({ repo: 'o/r', number: 2 }));
  assert.notEqual(prRef({ repo: 'o/a', number: 2 }), prRef({ repo: 'o/b', number: 2 }));
  for (const repo of [null, undefined, '', 'shop', 'a/b/c', '../r', 'o/..', './r', 'o/.', 'o/', '/r', 'o r/x', 'o/r#1', 'o/\u212a']) assert.equal(prRef({ repo, number: 1 }), null, String(repo));
  for (const number of [0, -1, 1.5, '1', null, undefined, NaN, Infinity, 2 ** 53]) assert.equal(prRef({ repo: 'o/r', number }), null, String(number));
  assert.equal(prRef(null), null);
  assert.equal(prRef(undefined), null);
});

test('repoOf: the record\'s repository as written, else the one its pull request\'s address names, else null', () => {
  const rows = [
    [{ repo: 'Acme/Shop-API', url: 'https://github.com/other/one/pull/7' }, 'Acme/Shop-API'],
    [{ repo: null, url: 'https://github.com/Acme/Web/pull/7' }, 'Acme/Web'],
    [{ url: 'https://ghe.example.com/acme/web.js/pull/7/files?w=1' }, 'acme/web.js'],
    [{ repo: 'not a repository', url: 'https://github.com/acme/web/pull/7' }, 'acme/web'],
    [{ repo: null, url: 'https://github.com/acme/web/issues/7' }, null],
    [{ repo: null, url: 'https://gitlab.example.com/group/sub/web/-/merge_requests/7' }, null],
    [{ repo: 'a/b/c', url: null }, null],
    [{ repo: 42, url: 42 }, null],
    [{}, null],
    [undefined, null],
  ];
  for (const [given, want] of rows) assert.equal(repoOf(given), want, JSON.stringify(given));
  assert.equal(prRef({ repo: repoOf({ url: 'https://github.com/Acme/Web/pull/7' }), number: 7 }), 'pr:acme/web#7', 'prRef lowers the case, repoOf does not');
});

test('refs: a command line reads owner/name in the form repoOf does, from -R and from a pull request\'s address', () => {
  const said = (line) => { const [sent] = analyzeCommand(line, '/work/app').outbound; assert.equal(sent?.kind, 'pr_merge', line); return sent.repo ?? null; };
  const long = (n) => 'x'.repeat(n);
  const read = ['acme/web', 'Acme/Web', 'a/b', '1/2', 'acme/web.js', '.acme/.web', 'acme/...', '.../web', 'ac-me/we-b', '-acme/web-', 'ac_me/_web', `${long(100)}/${long(100)}`];
  // `_a/b/c`: three parts, the first no host's name
  const unread = [`${long(101)}/web`, `acme/${long(101)}`, 'acm\u00e9/web', 'acme/w\u00e9b', 'acme/\u212a', 'ac me/web', 'acme/we b', '', '/', 'acme/', '/web', '//', 'acme//web', 'web',
    './web', '../web', 'acme/.', 'acme/..', '_a/b/c', 'a/b/c/d', 'acme/web#1'];
  for (const name of [...read, ...unread]) {
    const want = repoOf({ repo: name });
    assert.equal(want, read.includes(name) ? name : null, name);
    assert.equal(said(`gh pr merge 1 -R "${name}"`), want, `-R ${name}`);
    assert.equal(said(`gh pr merge "https://github.com/${name}/pull/1"`), want, `the address of ${name}`);
  }
  // The one place they part: what -R names can begin with a host (gh's [HOST/]OWNER/REPO), a repository's own name cannot.
  assert.deepEqual([repoOf({ repo: 'a/b/c' }), said('gh pr merge 1 -R a/b/c')], [null, 'b/c']);
});

test('refs: one session id under two config folders is two references; an account that is given and wrong makes none', () => {
  const [a, b] = [sessionRef(SID, 'aaaaaaaa'), sessionRef(SID, 'bbbbbbbb')];
  assert.notEqual(a, b);
  assert.deepEqual([parseRef(a).account, parseRef(b).account], ['aaaaaaaa', 'bbbbbbbb']);
  for (const account of ['nope', '', '0A1B2C3D', '0a1b2c3d4', 5, {}]) assert.equal(sessionRef(SID, account), null, `not the form without an account: ${JSON.stringify(account)}`);
  for (const account of ['0a1b2c3d', 'ffffffff', '0A1B2C3D', '0a1b2c3', '0a1b2c3dd', 'g0000000', '0a1b2c3d\n']) assert.equal(sessionRef(SID, account) !== null, PARTITION_ID.test(account), JSON.stringify(account));
});

test('refs: what a decision touched, by the kind of its trigger; a kind that is named elsewhere in the line gives none', () => {
  assert.equal(refOfTrigger({ kind: 'approval', sessionId: SID, ref: 'a1' }, '0a1b2c3d'), 'approval:a1');
  assert.equal(refOfTrigger({ kind: 'directive', sessionId: SID, ref: 'd1' }, '0a1b2c3d'), 'directive:d1');
  assert.equal(refOfTrigger({ kind: 'stop', sessionId: SID, ref: 's1' }, '0a1b2c3d'), 'stop:s1');
  assert.equal(refOfTrigger({ kind: 'northstar', sessionId: SID, ref: null }, '0a1b2c3d'), `session:${SID}@0a1b2c3d`);
  assert.equal(refOfTrigger({ kind: 'northstar', sessionId: SID, ref: null }), `session:${SID}`);
  for (const trigger of [
    { kind: 'gauge', sessionId: null, ref: null }, { kind: 'partition', sessionId: null, ref: '0a1b2c3d' }, { kind: 'direction', sessionId: null, ref: 'all' }, { kind: 'direction', sessionId: null, ref: 'project:/w/shop' },
    { kind: 'stop', sessionId: SID, ref: null }, { kind: 'approval', sessionId: SID, ref: 'a b' }, { kind: 'northstar', sessionId: null, ref: 'x' },
    { kind: null, sessionId: SID, ref: 'a1' }, { kind: 'constructor', sessionId: SID, ref: 'a1' }, { kind: '__proto__', sessionId: SID, ref: 'a1' }, {}, null, undefined,
  ]) assert.equal(refOfTrigger(trigger, '0a1b2c3d'), null, JSON.stringify(trigger));
});

test('refs: the module loads nothing, and neither the hook nor the status line loads it', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src/core/refs.js'), 'utf8'), /^\s*import\b|\bimport\s*\(|\bfrom\s*['"]/m);
  assert.ok(!hookClosure(ROOT).some((f) => f.path === 'src/core/refs.js'));
  assert.ok(!staticImports(ROOT, 'src/cli/statusline.js').includes('src/core/refs.js'));
});
