// Directions: the whole and the project scopes per account, their revisions, and what a restart can say of them against
// the journal's last confirmed line (D112). The core rules first, the desk's below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { T0 } from '../helpers.js';
import { sha256 } from '../../src/core/redact.js';
import { pathKey } from '../../src/core/partition.js';
import { textParam } from '../../src/core/pilot/record.js';
import { DIRECTION_SCOPES, DIRECTION_SOURCES, MAX_DIRECTION, lineHashes, lineChanges, directionsFrom, directionParams, projectsOf, restartFacts } from '../../src/core/pilot/direction.js';

const V4 = '이번 주 결제 리팩터링을 끝낸다.\n/charge 응답은 바꾸지 않는다.\n릴리스 노트는 금요일까지.';
const K = pathKey('/work/shop-api', { win: false });
const RAW = { all: { text: V4, rev: 4, source: 'typed', at: T0, by: 'page' }, projects: { [K]: { text: '공개 타입은 바꾸지 않는다.', rev: 2, source: 'typed', at: T0, by: 'page', name: 'shop-api' } } };
const record = (scope, key, rev, text) => ({ kind: 'direction', choice: { action: 'set_direction', params: directionParams({ scope, key, rev, text }) } });

test('DIRECTION_SCOPES, DIRECTION_SOURCES, MAX_DIRECTION: all and project, typed and applied, 4000; a file\'s direction keeps either source, and a text of exactly 4000 whole', () => {
  assert.deepEqual([[...DIRECTION_SCOPES], [...DIRECTION_SOURCES], MAX_DIRECTION], [['all', 'project'], ['typed', 'applied'], 4000]);
  for (const source of DIRECTION_SOURCES) assert.equal(directionsFrom({ all: { text: 'x', rev: 1, source } }).all.source, source);
  assert.equal(directionsFrom({ all: { text: 'z'.repeat(MAX_DIRECTION), rev: 1 } }).all.text.length, MAX_DIRECTION);
});

test('lineHashes and lineChanges: a line added, a line changed, a text wholly other; the same lines in another order are no line changed', () => {
  assert.deepEqual(lineHashes('a\r\nb'), [sha256('a').slice(0, 8), sha256('b').slice(0, 8)]);
  const h = lineHashes(V4);
  assert.deepEqual([lineChanges(h, V4), lineChanges(h, `${V4}\n공개 타입은 바꾸지 않는다.`), lineChanges(h, V4.replace('금요일', '목요일')), lineChanges(h, '전혀 다른 글'),
    lineChanges(h, V4.split('\n').reverse().join('\n'))], [0, 1, 1, 3, 0]);
});

test('directionsFrom: what a file says, field by field; an entry with no text or no revision is not there, a text past 4000 is cut, a field it does not know is dropped', () => {
  assert.deepEqual(directionsFrom(RAW), { all: { ...RAW.all, appliedAt: null }, projects: { [K]: { ...RAW.projects[K], appliedAt: null } } });
  assert.deepEqual(directionsFrom(null), { all: null, projects: {} });
  for (const all of [{ text: '', rev: 1 }, { text: 'x', rev: 0 }, { text: 'x', rev: '3' }, { rev: 2 }, 'x']) assert.equal(directionsFrom({ all }).all, null, JSON.stringify(all));
  const odd = directionsFrom({ all: { text: 'y'.repeat(4100), rev: 1, source: 'robot', at: 'x', by: 7, later: true }, projects: 'x' });
  assert.deepEqual([odd.all.text.length, odd.all.source, odd.all.at, odd.all.by, 'later' in odd.all, odd.projects], [4000, 'typed', 0, null, false, {}]);
});

test('directionsFrom: a project key is a text of 1 to 1024 characters, "__proto__" as much as any; a name or a by past its length is cut, never on half a surrogate pair', () => {
  const entry = { text: 'x', rev: 1, by: 'b'.repeat(81), name: `${'n'.repeat(199)}😀` };
  const read = directionsFrom(JSON.parse(JSON.stringify({ projects: { '': entry, ['k'.repeat(1025)]: entry, ['k'.repeat(1024)]: entry, ['__proto__']: entry } })));
  assert.deepEqual(Object.keys(read.projects), ['k'.repeat(1024), '__proto__']);
  assert.equal(Object.getPrototypeOf(read.projects), Object.prototype, 'a key "__proto__" is an own key, not the map\'s prototype');
  assert.deepEqual([read.projects.__proto__.by.length, read.projects.__proto__.name], [80, 'n'.repeat(199)]);
  assert.equal(directionsFrom({ all: { text: `${'w'.repeat(MAX_DIRECTION - 1)}😀`, rev: 1 } }).all.text, 'w'.repeat(MAX_DIRECTION - 1));
});

test('directionParams: what a direction line carries — its masked head, length and hash, and a short hash per line; never the secret', () => {
  assert.deepEqual(directionParams({ scope: 'all', rev: 4, text: V4 }), { scope: 'all', key: null, rev: 4, text: textParam(V4), lines: lineHashes(V4) });
  assert.ok(!JSON.stringify(directionParams({ scope: 'all', rev: 1, text: '토큰 sk_live_51H8abcdefghijklmnopqrstuv 로 배포' })).includes('sk_live_51H8abcdefghijklmnopqrstuv'));
  const long = `${'방향 '.repeat(100)}\n마지막 줄은 일지에 글로 남지 않는다`;
  assert.ok(!JSON.stringify(directionParams({ scope: 'project', key: K, rev: 2, text: long })).includes('마지막 줄은'), 'past the head, a text is its length and hashes alone');
});

test('projectsOf: one project per start folder, in the rows\' order, then those with a direction and no session; on Windows one folder however it is cased', () => {
  const rows = [{ id: 's1', cwd: '/work/shop-api', project: 'shop-api' }, { id: 's2', cwd: '/work/shop-api/', project: 'shop-api' }, { id: 's3', cwd: '/work/web', project: 'web' }, { id: 's4', cwd: null, project: 'mem' }];
  const dir = (name) => ({ text: 'x', rev: 1, source: 'typed', at: T0, by: null, appliedAt: null, name });
  const web = pathKey('/work/web', { win: false });
  const old = pathKey('/work/old', { win: false });
  const directions = { [old]: dir('old'), [web]: dir('web') };
  assert.deepEqual(projectsOf(rows, { win: false, directions }), [
    { key: K, name: 'shop-api', sessions: ['s1', 's2'], direction: null }, { key: web, name: 'web', sessions: ['s3'], direction: directions[web] }, { key: old, name: 'old', sessions: [], direction: directions[old] },
  ]);
  const win = projectsOf([{ id: 'a', cwd: 'C:\\Work\\Shop', project: 'Shop' }, { id: 'b', cwd: 'c:\\work\\shop', project: 'shop' }], { win: true });
  assert.deepEqual(win.map((p) => [p.name, p.sessions]), [['Shop', ['a', 'b']]]);
});

test('restartFacts: nothing on disk, no banner; the last direction line of each scope matches what the disk says, or says how many lines changed, or that the journal never recorded it; a broken chain is compared with nothing', () => {
  const disk = directionsFrom(RAW);
  const both = [record('all', null, 4, V4), record('project', K, 2, '공개 타입은 바꾸지 않는다.')];
  assert.equal(restartFacts({ disk: directionsFrom(null), lines: both }), null);
  assert.deepEqual(restartFacts({ disk, lines: both }), { all: { rev: 4 }, projects: 1, matches: true, chain: false, changed: [] });
  assert.equal(restartFacts({ disk, lines: [record('all', null, 3, '옛 글'), ...both] }).matches, true, 'only the last line of a scope counts');
  assert.equal(restartFacts({ disk, lines: [...both, { kind: 'human', choice: { action: 'deny', params: {} } }] }).matches, true, 'other lines are not records');
  const edited = directionsFrom({ ...RAW, all: { ...RAW.all, text: `${V4}\n하나 더` } });
  assert.deepEqual(restartFacts({ disk: edited, lines: both }).changed, [{ scope: 'all', key: null, name: null, lines: 1 }]);
  const reordered = directionsFrom({ ...RAW, all: { ...RAW.all, text: V4.split('\n').reverse().join('\n') } });
  assert.deepEqual(restartFacts({ disk: reordered, lines: both }).changed, [{ scope: 'all', key: null, name: null, lines: 1 }], 'a changed text is at least one line');
  assert.deepEqual(restartFacts({ disk, lines: [record('all', null, 4, V4)] }).changed, [{ scope: 'project', key: K, name: 'shop-api', lines: null }]);
  assert.deepEqual(restartFacts({ disk: directionsFrom({ ...RAW, all: { ...RAW.all, rev: 9 } }), lines: both }).matches, true, 'the text decides, not the revision');
  const cut = restartFacts({ disk, lines: both, broken: true });
  assert.deepEqual([cut.matches, cut.chain], [false, true]);
  assert.deepEqual(cut.changed, [{ scope: 'all', key: null, name: null, lines: null }, { scope: 'project', key: K, name: 'shop-api', lines: null }], 'with the chain broken, no line is a record');
});

test('restartFacts: a direction line not of a direction\'s shape is no record; the projects come in the order of their keys', () => {
  const disk = directionsFrom(RAW);
  const bent = (params) => ({ kind: 'direction', choice: { action: 'set_direction', params } });
  const good = directionParams({ scope: 'all', rev: 4, text: V4 });
  for (const params of [null, { ...good, scope: 'session' }, { ...good, key: K }, { ...good, text: 'x' }, { ...good, lines: 'x' }, { ...good, lines: [1] }, { ...good, rev: 0 }]) {
    assert.deepEqual(restartFacts({ disk: { all: disk.all, projects: {} }, lines: [bent(params)] }).changed, [{ scope: 'all', key: null, name: null, lines: null }], JSON.stringify(params));
  }
  const b = pathKey('/work/b', { win: false });
  const a = pathKey('/work/a', { win: false });
  const two = directionsFrom({ projects: { [b]: { text: 'b', rev: 1, name: 'b' }, [a]: { text: 'a', rev: 1, name: 'a' } } });
  assert.deepEqual(restartFacts({ disk: two, lines: [] }), { all: null, projects: 2, matches: false, chain: false,
    changed: [{ scope: 'project', key: a, name: 'a', lines: null }, { scope: 'project', key: b, name: 'b', lines: null }] });
});
