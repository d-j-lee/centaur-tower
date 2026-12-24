// Files that hold what a person wrote and that a start could not read (src/store/kept.js): read again while another
// program holds them, and never written over — put aside whole first. The module, then the desk's own files with it:
// memos, the prompt pool, directives and the pinned north star.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { T0, tmpDir, fake } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { Kept } from '../../src/store/kept.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { runTower } from '../../src/cli/tower.js';

const SID = '11111111-2222-4333-8444-555555555555';
/** The files put aside beside `file`, whole paths, in order. */
const asideOf = (file) => fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith(`${path.basename(file)}.kept-`)).sort().map((n) => path.join(path.dirname(file), n));
/** Opening `file` fails with `code`, `times` times; returns how often it was asked. */
function hold(t, file, times = Infinity, code = 'EBUSY') {
  const real = fs.openSync;
  let asked = 0;
  t.mock.method(fs, 'openSync', (f, ...rest) => {
    if (f === file && asked < times) { asked += 1; throw Object.assign(new Error(`${code}: ${f}`), { code }); }
    return real(f, ...rest);
  });
  return () => asked;
}

test('kept: a file not there is null and not unread; one that reads is its value; one held for a moment is read once it is free', (t) => {
  const file = path.join(tmpDir('centaur-kept-'), 'a.json');
  const kept = new Kept();
  assert.deepEqual([kept.read(file), kept.unread()], [null, []]);
  fs.writeFileSync(file, '{"a":1}');
  assert.deepEqual([kept.read(file), kept.unread()], [{ a: 1 }, []]);
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    const asked = hold(t, file, 2, code);
    assert.deepEqual([kept.read(file), kept.unread(), asked()], [{ a: 1 }, [], 2], code);
    t.mock.restoreAll();
  }
});

test('kept: a file that stays held, an I/O error, a cut text, a value of another shape and a file past the limit are unread, each with why; read again and well, no longer', (t) => {
  const file = path.join(tmpDir('centaur-kept-'), 'a.json');
  const why = (text, opts, code) => {
    fs.writeFileSync(file, text);
    if (code) hold(t, file, Infinity, code);
    const kept = new Kept();
    const value = kept.read(file, opts);
    t.mock.restoreAll();
    assert.equal(value, null);
    return kept.unread().map((u) => [u.file === file, u.why]);
  };
  assert.deepEqual(why('[]', {}, 'EBUSY'), [[true, 'unreadable']]);
  assert.deepEqual(why('[]', {}, 'EIO'), [[true, 'unreadable']]);
  assert.deepEqual(why('[{"a":'), [[true, 'unreadable']]);
  assert.deepEqual(why(''), [[true, 'unreadable']]);
  assert.deepEqual(why('{}', { shape: Array.isArray }), [[true, 'unreadable']]);
  assert.deepEqual(why(JSON.stringify('x'.repeat(100)), { max: 50 }), [[true, 'too_big']]);
  const kept = new Kept();
  fs.writeFileSync(file, '[');
  kept.read(file);
  fs.writeFileSync(file, '[]');
  assert.deepEqual([kept.read(file), kept.unread()], [[], []]);
});

test('kept: a path through a plain file holds nothing: not there, and not unread', () => {
  const home = tmpDir('centaur-kept-');
  fs.writeFileSync(path.join(home, 'readme.txt'), 'x');
  const kept = new Kept();
  assert.deepEqual([kept.read(path.join(home, 'readme.txt', 'notes.json')), kept.unread()], [null, []]);
});

test('kept: a value taken only in part is given, and unread in part: the next write puts the whole file aside', () => {
  const file = path.join(tmpDir('centaur-kept-'), 'a.json');
  fs.writeFileSync(file, '[1,"둘"]');
  const kept = new Kept();
  assert.deepEqual(kept.read(file, { whole: (v) => v.every(Number.isInteger) }), [1, '둘']);
  assert.deepEqual([kept.unread(), kept.knows(file)], [[{ file, why: 'partly' }], false]);
  kept.write(file, T0, () => fs.writeFileSync(file, '[1]'));
  assert.deepEqual([fs.readFileSync(file, 'utf8'), asideOf(file).map((f) => fs.readFileSync(f, 'utf8')), kept.unread()], ['[1]', ['[1,"둘"]'], []]);
});

test('kept: all the files of one start wait a second at most together, so a state directory nobody can read does not hold the start; a reader that only shows waits for none', (t) => {
  const dir = tmpDir('centaur-kept-');
  const files = Array.from({ length: 40 }, (_, i) => path.join(dir, `${i}.json`));
  for (const f of files) fs.writeFileSync(f, '[]');
  const real = fs.openSync;
  t.mock.method(fs, 'openSync', (f, ...rest) => { if (files.includes(f)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return real(f, ...rest); });
  let waited = 0;
  t.mock.method(Atomics, 'wait', (a, i, v, ms) => { waited += ms; return 'timed-out'; });
  const kept = new Kept();
  for (const f of files) kept.read(f);
  assert.ok(waited > 0 && waited <= 1000, `${waited} ms`);
  assert.equal(kept.unread().length, 40);
  waited = 0;
  const shows = new Kept({ waitMs: 0 });
  shows.read(files[0]);
  assert.deepEqual([waited, shows.unread().length], [0, 1]);
});

test('kept: putAside moves an unread file beside itself, whole, once, and does nothing for any other; a name taken is not written over, and a file gone meanwhile is nothing to keep', () => {
  const file = path.join(tmpDir('centaur-kept-'), 'a.json');
  const kept = new Kept();
  fs.writeFileSync(file, '{"fine":true}');
  kept.read(file);
  kept.putAside(file, T0);
  assert.deepEqual(asideOf(file), [], 'a file that was read stays where it is');
  for (const text of ['{one', '{two', '{three']) { fs.writeFileSync(file, text); kept.read(file); kept.putAside(file, T0); kept.putAside(file, T0); }
  const stamp = new Date(T0).toISOString().replace(/\D/g, '').slice(0, 14);
  assert.deepEqual(asideOf(file).map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')]), [[`a.json.kept-${stamp}`, '{one'], [`a.json.kept-${stamp}-2`, '{two'], [`a.json.kept-${stamp}-3`, '{three']]);
  fs.writeFileSync(file, '{four'); kept.read(file); fs.unlinkSync(file);
  kept.putAside(file, T0);
  assert.deepEqual([kept.unread(), asideOf(file).length], [[], 3]);
});

test('kept: write puts an unread file aside and then writes; where the write fails the old file is back in its place, unread as before, and the failure is thrown', (t) => {
  const file = path.join(tmpDir('centaur-kept-'), 'a.json');
  const full = () => { throw Object.assign(new Error('ENOSPC: no room'), { code: 'ENOSPC' }); };
  fs.writeFileSync(file, '{cut');
  const kept = new Kept();
  kept.read(file);
  assert.throws(() => kept.write(file, T0, full), /ENOSPC/);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), asideOf(file), kept.unread()], ['{cut', [], [{ file, why: 'unreadable' }]]);
  kept.write(file, T0, () => fs.writeFileSync(file, '[1]'));
  assert.deepEqual([fs.readFileSync(file, 'utf8'), asideOf(file).map((f) => fs.readFileSync(f, 'utf8')), kept.unread()], ['[1]', ['{cut'], []]);
  // Something stands at the name by now, or the way back fails too: the old file stays aside, whole.
  fs.writeFileSync(file, '{two'); kept.read(file);
  assert.throws(() => kept.write(file, T0 + 1000, () => { fs.writeFileSync(file, 'new'); full(); }), /ENOSPC/);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), asideOf(file).map((f) => fs.readFileSync(f, 'utf8'))], ['new', ['{cut', '{two']]);
  fs.writeFileSync(file, '{three'); kept.read(file);
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => { if (to === file) throw Object.assign(new Error('EBUSY: held'), { code: 'EBUSY' }); return real(from, to); });
  assert.throws(() => kept.write(file, T0 + 2000, full), /ENOSPC/, 'the write\'s own failure, not the way back\'s');
  assert.deepEqual([fs.existsSync(file), asideOf(file).map((f) => fs.readFileSync(f, 'utf8'))], [false, ['{cut', '{two', '{three']]);
});

test('kept: a file held only for a moment is put aside all the same: the write a person waits for is not refused', (t) => {
  const file = path.join(tmpDir('centaur-kept-'), 'a.json');
  fs.writeFileSync(file, '{cut');
  const kept = new Kept();
  kept.read(file);
  const real = fs.renameSync;
  let asked = 0;
  t.mock.method(fs, 'renameSync', (from, to) => { if (from === file && asked < 2) { asked += 1; throw Object.assign(new Error('EBUSY: held'), { code: 'EBUSY' }); } return real(from, to); });
  kept.write(file, T0, () => fs.writeFileSync(file, '[]'));
  assert.deepEqual([asked, asideOf(file).length, fs.readFileSync(file, 'utf8')], [2, 1, '[]']);
});

test('kept: a file this desk never looked at is put aside like one it could not read; one it looked for and did not find, or wrote itself, is its own', () => {
  const dir = tmpDir('centaur-kept-');
  const [never, absent] = ['never.json', 'absent.json'].map((n) => path.join(dir, n));
  const kept = new Kept();
  fs.writeFileSync(never, 'somebody wrote this');
  kept.write(never, T0, () => fs.writeFileSync(never, '1'));
  assert.deepEqual(asideOf(never).map((f) => fs.readFileSync(f, 'utf8')), ['somebody wrote this']);
  kept.write(never, T0, () => fs.writeFileSync(never, '2'));
  assert.equal(asideOf(never).length, 1, 'its own from then on');
  kept.read(absent);
  fs.writeFileSync(absent, 'planted');
  kept.write(absent, T0, () => fs.writeFileSync(absent, '1'));
  kept.write(path.join(dir, 'new', 'none.json'), T0, () => {});
  assert.deepEqual([asideOf(absent), kept.unread()], [[], []]);
});

test('kept: a folder of sessions that is not there holds none; one held for a moment is listed once it is free; one that stays unlisted is said, by its own name', (t) => {
  const state = new State(tmpDir('centaur-home-'));
  const dir = path.join(state.home, 'sessions');
  const kept = new Kept();
  assert.deepEqual([kept.sessionIds(state), kept.unread()], [[], []]);
  fs.mkdirSync(path.join(dir, SID), { recursive: true });
  fs.mkdirSync(path.join(dir, '..odd'));
  assert.deepEqual([kept.sessionIds(state), kept.unread()], [[SID], []]);
  let asked = 0;
  const real = fs.readdirSync;
  const holdList = (times) => { asked = 0; t.mock.method(fs, 'readdirSync', (d, ...rest) => { if (d === dir && asked < times) { asked += 1; throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); } return real(d, ...rest); }); };
  holdList(2);
  assert.deepEqual([kept.sessionIds(state), kept.unread(), asked], [[SID], [], 2]);
  t.mock.restoreAll();
  holdList(Infinity);
  assert.deepEqual([kept.sessionIds(state), kept.unread()], [[], [{ file: dir, why: 'unlisted' }]]);
  t.mock.restoreAll();
  assert.deepEqual([kept.sessionIds(state), kept.unread()], [[SID], []]);
});

test('kept: where the move fails the file stays, the failure is thrown, and the file is still unread', (t) => {
  const file = path.join(tmpDir('centaur-kept-'), 'a.json');
  fs.writeFileSync(file, '{cut');
  const kept = new Kept();
  kept.read(file);
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('EBUSY: held'), { code: 'EBUSY' }); });
  assert.throws(() => kept.putAside(file, T0), /EBUSY/);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), kept.unread().length], ['{cut', 1]);
});

// ── the desk's own files ──
const KINDS = {
  'a memo for every session': { file: (s) => path.join(s.home, 'notes.json'), add: (d, text) => d.memo('*', text), texts: (d) => d.memos('*').map((m) => m.text) },
  'a memo of a session': { file: (s) => path.join(s.sessionDir(SID), 'notes.json'), add: (d, text) => d.memo(SID, text), texts: (d) => d.memos(SID).map((m) => m.text) },
  'a draft of the pool': { file: (s) => path.join(s.home, 'pool.json'), add: (d, text) => d.poolAdd(text), texts: (d) => d.pool().map((p) => p.text) },
  'a directive': { file: (s) => path.join(s.sessionDir(SID), 'directives.json'), add: (d, text) => d.queueDirective(SID, text), texts: (d) => d.listDirectives(SID).map((x) => x.text) },
  'a north star': { file: (s) => path.join(s.sessionDir(SID), 'northstar.json'), add: (d, text) => d.setNorthStar(SID, text), texts: (d) => [d.northStar(SID)?.text].filter(Boolean) },
};
const made = (kind) => {
  const state = new State(tmpDir('centaur-home-'));
  const first = new Desk({ state, clock: () => T0 });
  first.takeOwnership();
  kind.add(first, '먼저 쓴 글');
  return { state, file: kind.file(state), start: (o = {}) => new Desk({ state, clock: () => T0 + 1000, ...o }) };
};

for (const [what, kind] of Object.entries(KINDS)) {
  test(`desk: ${what} whose file is held for a moment at the start is there as if nothing happened`, (t) => {
    const { file, start } = made(kind);
    hold(t, file, 2);
    const d = start();
    t.mock.restoreAll();
    d.takeOwnership();
    assert.deepEqual([kind.texts(d), d.unread(), asideOf(file)], [['먼저 쓴 글'], [], []]);
  });

  test(`desk: ${what} whose file could not be read at the start is never written over — a start moves nothing, and the next one a person writes puts the old file aside whole`, (t) => {
    const { state, file, start } = made(kind);
    const before = fs.readFileSync(file, 'utf8');
    hold(t, file);
    const d = start();
    t.mock.restoreAll();
    d.takeOwnership();
    assert.deepEqual([kind.texts(d), d.unread().map((u) => u.file), fs.readFileSync(file, 'utf8'), asideOf(file)], [[], [file], before, []], 'left as it is until something is written');
    kind.add(d, '나중 글');
    assert.deepEqual(asideOf(file).map((f) => fs.readFileSync(f, 'utf8')), [before]);
    assert.deepEqual(kind.texts(new Desk({ state, clock: () => T0 + 2000 })), ['나중 글']);
  });

  test(`desk: ${what} is refused, and nothing on disk changes, where the unread file cannot be put aside`, (t) => {
    const { file, start } = made(kind);
    fs.writeFileSync(file, '[{"text":"먼저 쓴');
    const d = start();
    d.takeOwnership();
    const real = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => { if (from === file) throw Object.assign(new Error('EBUSY: held'), { code: 'EBUSY' }); return real(from, to); });
    assert.throws(() => kind.add(d, '나중 글'), /EBUSY/);
    t.mock.restoreAll();
    assert.deepEqual([kind.texts(d), fs.readFileSync(file, 'utf8')], [[], '[{"text":"먼저 쓴']);
  });
}

for (const [what, kind] of Object.entries(KINDS).filter(([w]) => w !== 'a north star')) {
  test(`desk: ${what} the tower cannot take, or not whole, beside others it can: the others are shown, the start says so, and the first write puts the whole file aside`, () => {
    for (const [how, change] of Object.entries({
      'no id': (x) => [{ ...x, id: undefined, text: '읽을 수 없는 글' }, x],
      'a text longer than any': (x) => [{ ...x, id: 'long', text: '긴'.repeat(70_000) }, x],
      'a bare text': (x) => ['맨 글', x],
      'a text that is a list': (x) => [{ ...x, id: 'listed', text: ['글', '글'] }, x],
      'more than are kept': (x) => [...Array.from({ length: 250 }, (_, i) => ({ ...x, id: `n${i}`, text: `글 ${i}` })), x],
    })) {
      const { file, start } = made(kind);
      const before = JSON.stringify(change(JSON.parse(fs.readFileSync(file, 'utf8'))[0]));
      fs.writeFileSync(file, before);
      const d = start();
      assert.deepEqual([kind.texts(d).at(-1), d.unread()], ['먼저 쓴 글', [{ file, why: 'partly' }]], how);
      if (how === 'more than are kept') continue;          // the list is full: it takes no more
      d.takeOwnership();
      kind.add(d, '나중 글');
      assert.deepEqual(asideOf(file).map((f) => fs.readFileSync(f, 'utf8')), [before], how);
      const again = start();
      assert.deepEqual([kind.texts(again).slice(-2), again.unread().map((u) => u.file)], [['먼저 쓴 글', '나중 글'], []], how);
    }
    const { file, start } = made(kind);
    fs.writeFileSync(file, JSON.stringify([null, { id: 'empty' }, { id: 'blank', text: '' }, ...JSON.parse(fs.readFileSync(file, 'utf8'))]));
    assert.deepEqual(start().unread(), [], 'an entry with no words loses none');
  });
}

test('desk: a north star longer than any is shown cut, said, and put aside whole before another is written or it is confirmed', () => {
  for (const write of [(d) => d.confirmNorthStar(SID), (d) => d.setNorthStar(SID, '나중 글')]) {
    const { file, start } = made(KINDS['a north star']);
    const long = JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), text: `${'긴'.repeat(4000)}끝의 말` });
    fs.writeFileSync(file, long);
    const d = start();
    assert.deepEqual([d.northStar(SID).text.length, d.unread()], [4000, [{ file, why: 'partly' }]]);
    d.takeOwnership();
    write(d);
    assert.deepEqual([asideOf(file).map((f) => fs.readFileSync(f, 'utf8')), start().unread()], [[long], []]);
  }
  const { file, start } = made(KINDS['a north star']);
  fs.writeFileSync(file, JSON.stringify({ text: '긴'.repeat(4000) }));
  assert.deepEqual(start().unread(), [], 'as long as one may be');
});

test('desk: more finished directives than are kept, under the most a list may hold, are put aside whole when the start trims them', () => {
  const { file, start } = made(KINDS['a directive']);
  const [one] = JSON.parse(fs.readFileSync(file, 'utf8'));
  const done = (n) => Array.from({ length: n }, (_, i) => ({ ...one, id: `d${i}`, text: `끝난 지시 ${i}`, status: 'delivered' }));
  const before = JSON.stringify([...done(51), one]);
  fs.writeFileSync(file, before);
  const d = start();
  assert.deepEqual(d.unread(), [{ file, why: 'partly' }]);
  d.takeOwnership();
  assert.deepEqual([asideOf(file).map((f) => fs.readFileSync(f, 'utf8')), start().unread()], [[before], []]);
});

test('desk: lists as full as the tower itself fills them, each text as long as it may be, are read whole at every start: nothing is said and nothing moves', () => {
  const state = new State(tmpDir('centaur-home-'));
  const start = (at) => { const d = new Desk({ state, clock: () => at }); d.takeOwnership(); return d; };
  const first = start(T0);
  const fill = (add) => { let n = 0; for (; n < 1000; n += 1) { try { add(n); } catch (err) { if (/limit|full/.test(err.code)) break; throw err; } } return n; };
  const text = (n, most) => `${n} `.padEnd(most, '긴');
  assert.deepEqual([
    fill((n) => first.memo('*', text(n, n ? 10 : 20_000))), fill((n) => first.memo(SID, text(n, n ? 10 : 20_000))), fill((n) => first.poolAdd(text(n, n ? 10 : 4000))),
  ], [200, 50, 200]);
  for (let i = 0; i < 60; i += 1) { const d = first.queueDirective(SID, text(i, i ? 10 : 4000)); first.cancelDirective(SID, d.id); }
  assert.equal(fill((n) => first.queueDirective(SID, text(n, n ? 10 : 4000))), 50);
  first.setNorthStar(SID, text(0, 4000));
  assert.equal(first.listDirectives(SID).length, 100);
  for (let i = 1; i < 4; i += 1) assert.deepEqual(start(T0 + i * 1000).unread(), [], `start ${i}`);
  assert.deepEqual([state.home, state.sessionDir(SID)].flatMap((dir) => fs.readdirSync(dir)).filter((f) => f.includes('.kept-')), []);
});

for (const [what, kind] of Object.entries(KINDS)) {
  test(`desk: ${what} that could not be written leaves the unread file where it was, and the next start still says so`, (t) => {
    // The temporary file gets no room, or its rename onto the name is refused: the two ways a write fails (state.js writeAtomic).
    for (const how of ['room', 'rename']) {
      const { file, start } = made(kind);
      fs.writeFileSync(file, '[{"text":"먼저 쓴');
      const d = start();
      d.takeOwnership();
      const real = { writeFileSync: fs.writeFileSync, renameSync: fs.renameSync };
      const isTmp = (f) => typeof f === 'string' && f.startsWith(`${file}.`) && f.endsWith('.tmp');
      if (how === 'room') t.mock.method(fs, 'writeFileSync', (f, ...rest) => { if (isTmp(f)) throw Object.assign(new Error('ENOSPC: no room'), { code: 'ENOSPC' }); return real.writeFileSync(f, ...rest); });
      else t.mock.method(fs, 'renameSync', (from, to) => { if (isTmp(from)) throw Object.assign(new Error('EPERM: refused'), { code: 'EPERM' }); return real.renameSync(from, to); });
      assert.throws(() => kind.add(d, '나중 글'), how === 'room' ? /ENOSPC/ : /EPERM/);
      t.mock.restoreAll();
      assert.deepEqual([fs.readFileSync(file, 'utf8'), asideOf(file), kind.texts(d)], ['[{"text":"먼저 쓴', [], []], how);
      assert.deepEqual(start().unread().map((u) => u.file), [file], how);
      kind.add(d, '나중 글');
      assert.deepEqual([kind.texts(d), asideOf(file).length], [['나중 글'], 1], how);
    }
  });
}

test('desk: a directive refused for want of room a moment leaves the unread journal alone, though a write would work again at once', (t) => {
  const { file, start } = made(KINDS['a directive']);
  fs.writeFileSync(file, '[{"text":"먼저 쓴');
  const d = start();
  const real = fs.writeFileSync;
  let failed = 0;
  t.mock.method(fs, 'writeFileSync', (f, ...rest) => { if (!failed && typeof f === 'string' && f.startsWith(`${file}.`) && f.endsWith('.tmp')) { failed += 1; throw Object.assign(new Error('ENOSPC: no room'), { code: 'ENOSPC' }); } return real(f, ...rest); });
  assert.throws(() => d.queueDirective(SID, '나중 글'), /ENOSPC/);
  t.mock.restoreAll();
  assert.deepEqual([failed, fs.readFileSync(file, 'utf8'), asideOf(file), start().unread().map((u) => u.file)], [1, '[{"text":"먼저 쓴', [], [file]]);
});

test('desk: a directive for a session with no safe name is refused before anything is held of it', () => {
  const d = new Desk({ state: new State(tmpDir('centaur-home-')), clock: () => T0 });
  assert.throws(() => d.queueDirective('../x', '글'));
  assert.deepEqual([...d.directives.keys()], []);
  d.takeOwnership();
});

for (const [what, kind] of Object.entries(KINDS).filter(([, k]) => k.file(new State('/x')).includes(SID))) {
  test(`desk: ${what} is not written over where the sessions could not be listed at the start: what was there is kept beside, and the start says which folder`, (t) => {
    const { state, file, start } = made(kind);
    const before = fs.readFileSync(file, 'utf8');
    const dir = path.join(state.home, 'sessions');
    const real = fs.readdirSync;
    t.mock.method(fs, 'readdirSync', (d, ...rest) => { if (d === dir) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(d, ...rest); });
    const d = start();
    t.mock.restoreAll();
    d.takeOwnership();
    assert.deepEqual([kind.texts(d), d.unread(), fs.readFileSync(file, 'utf8')], [[], [{ file: dir, why: 'unlisted' }], before]);
    kind.add(d, '나중 글');
    assert.deepEqual([kind.texts(d), asideOf(file).map((f) => fs.readFileSync(f, 'utf8'))], [['나중 글'], [before]]);
  });
}

test('desk: a list with entries of which none is one of the tower\'s, and a pin that is no pin, are unread; an empty list and one with a single good entry are read', () => {
  const good = Object.fromEntries(Object.entries(KINDS).map(([what, kind]) => { const m = made(kind); return [what, { ...m, kind, value: JSON.parse(fs.readFileSync(m.file, 'utf8')) }]; }));
  for (const [what, { file, start, value }] of Object.entries(good)) {
    const list = Array.isArray(value);
    const unread = (v) => { fs.writeFileSync(file, JSON.stringify(v)); return start().unread().map((u) => u.file); };
    for (const odd of list ? [[{}], [1, 'x'], [{ id: 'a' }]] : [[], {}, { text: '' }, { text: 3 }]) assert.deepEqual(unread(odd), [file], `${what}: ${JSON.stringify(odd)}`);
    for (const fine of list ? [[], value, [{}, ...value]] : [value]) assert.deepEqual(unread(fine), [], `${what}: ${JSON.stringify(fine)}`);
  }
});

test('desk: one that only shows keeps what it showed while a file is held, says nothing changed, and reads it once it is free; it waits for none', (t) => {
  let waited = 0;
  t.mock.method(Atomics, 'wait', (a, i, v, ms) => { waited += ms; return 'timed-out'; });
  const { state, file, start } = made(KINDS['a directive']);
  const pin = path.join(path.dirname(file), 'northstar.json');
  const writer = start(); writer.takeOwnership(); writer.setNorthStar(SID, '첫 핀');
  const d = start({ readOnly: true });
  const shown = () => [d.listDirectives(SID).map((x) => x.text), d.northStar(SID)?.text];
  assert.deepEqual(shown(), [['먼저 쓴 글'], '첫 핀']);
  writer.queueDirective(SID, '둘째 글');
  const real = fs.openSync;
  let held = [file];
  t.mock.method(fs, 'openSync', (f, ...rest) => { if (held.includes(f)) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return real(f, ...rest); });
  assert.deepEqual([d.reread(), d.reread([SID]), shown()], [[], [], [['먼저 쓴 글'], '첫 핀']], 'held: what it showed stays, and nothing is said to have changed');
  writer.setNorthStar(SID, '둘째 핀');
  assert.deepEqual([d.reread(), shown()], [[SID], [['먼저 쓴 글'], '둘째 핀']], 'the other file is read all the same');
  held = [];
  assert.deepEqual([d.reread(), shown(), d.reread(), waited], [[SID], [['먼저 쓴 글', '둘째 글'], '둘째 핀'], [], 0]);
  held = [file, pin];
  assert.deepEqual([start({ readOnly: true }).unread().length, waited], [2, 0]);
  const log = path.join(state.home, 'approvals.jsonl');
  held = [];
  fs.writeFileSync(log, `${JSON.stringify({ id: 'a-1', sessionId: SID, tool: 'Bash', command: 'git push', rule: 'force-push', decision: 'deny', decidedAt: 1 })}\n`);
  assert.deepEqual([d.reread(), [...d.approvals.keys()]], [[SID], ['a-1']]);
  held = [log];
  fs.appendFileSync(log, `${JSON.stringify({ id: 'a-2', sessionId: SID, tool: 'Bash', command: 'git push', rule: 'force-push', decision: 'deny', decidedAt: 2 })}\n`);
  assert.deepEqual([d.reread(), [...d.approvals.keys()]], [[], ['a-1']], 'the decisions it showed stay while their file is held');
  held = [];
  assert.deepEqual([d.reread(), [...d.approvals.keys()], d.reread()], [[SID], ['a-1', 'a-2'], []]);
});

test('desk: one that only shows reads the files again when they change and says none is unread any more; it moves nothing', () => {
  const kind = KINDS['a directive'];
  const { file, start } = made(kind);
  const whole = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, whole.slice(0, -5));
  const d = start({ readOnly: true });
  assert.deepEqual([kind.texts(d), d.unread().length], [[], 1]);
  fs.writeFileSync(file, whole);
  d.reread();
  assert.deepEqual([kind.texts(d), d.unread(), asideOf(file)], [['먼저 쓴 글'], [], []]);
});

test('desk: one that only shows drops what it showed of an unread file once that file is gone', () => {
  const kind = KINDS['a directive'];
  const { file, start } = made(kind);
  const d = start({ readOnly: true });
  fs.writeFileSync(file, '[{"text":"먼저 쓴');
  d.reread();
  assert.deepEqual([kind.texts(d), d.unread().length], [['먼저 쓴 글'], 1]);
  fs.rmSync(file);
  assert.deepEqual([d.reread(), kind.texts(d), d.unread()], [[SID], [], []]);
});

test('tower: a journal it could not read is said once in its terminal, by its path in the state directory; none, nothing is said', async (t) => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('결제 모듈을 고쳐줘').end('끝')]);
  const start = async (home) => {
    const logged = [];
    const app = await runTower({ root: [root], home, port: 0, quiet: true, log: (...a) => logged.push(a.join(' ')) });
    t.after(() => app.stop());
    return logged.filter((l) => l.includes('.kept-'));
  };
  const whole = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(whole, 'notes.json'), '[]');
  assert.deepEqual(await start(whole), []);
  const cut = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(cut, 'notes.json'), '[{"id":"a","text":"먼저 쓴');
  const said = await start(cut);
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0], /^\[centaur\] ! notes\.json in the state directory could not be read, .* as notes\.json\.kept-<time>$/);
  const part = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(part, 'notes.json'), '[{"text":"이름 없는 글"},{"id":"a","text":"먼저 쓴 글"}]');
  const some = await start(part);
  assert.equal(some.length, 1, some.join('\n'));
  assert.match(some[0], /^\[centaur\] ! notes\.json in the state directory was read only in part: .* are shown\. .* as notes\.json\.kept-<time>$/);
  const unlisted = tmpDir('centaur-home-');
  const dir = path.join(unlisted, 'sessions');
  const real = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (d, ...rest) => { if (d === dir) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return real(d, ...rest); });
  const folder = await start(unlisted);
  assert.equal(folder.length, 1, folder.join('\n'));
  assert.match(folder[0], /^\[centaur\] ! sessions in the state directory could not be listed: no session's directives, north star or memos .* as <its name>\.kept-<time>$/);
});

// ── a start that cannot write what it takes over ──
const [ONE, TWO] = ['aaaaaaaa-2222-4333-8444-555555555555', 'bbbbbbbb-2222-4333-8444-555555555555'];
/** Every rename onto one of `files` fails, as over a file another program keeps open; returns how often it was asked. */
function locked(t, files) {
  const real = fs.renameSync;
  let asked = 0;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (files.includes(to)) { asked += 1; throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM' }); }
    return real(from, to);
  });
  return () => asked;
}
/** A state directory in which each of `ids` has a directive waiting, and the file it lies in. */
function waiting(ids) {
  const state = new State(tmpDir('centaur-home-'));
  const before = new Desk({ state, clock: () => T0 });
  before.takeOwnership();
  for (const id of ids) before.queueDirective(id, `기다리는 지시 ${id.slice(0, 4)}`);
  const file = (id) => path.join(state.sessionDir(id), 'directives.json');
  return { state, file, onDisk: (id) => JSON.parse(fs.readFileSync(file(id), 'utf8')).map((d) => d.status) };
}

test('desk: a session whose directives cannot be written at the start keeps no other from being taken over; its own wait as drafts all the same, the failure stands in the write health, and the file is written once it can be', (t) => {
  const { state, file, onDisk } = waiting([ONE, TWO]);
  locked(t, [file(ONE)]);
  const d = new Desk({ state, clock: () => T0 + 1000 });
  d.takeOwnership();
  assert.deepEqual([onDisk(ONE), onDisk(TWO)], [['pending'], ['draft']]);
  for (const id of [ONE, TWO]) {
    assert.deepEqual(d.listDirectives(id).map((x) => [x.status, x.fromDisk]), [['draft', true]]);
    assert.deepEqual(d.claim(id, { via: 'UserPromptSubmit', release: () => true }), [], 'nothing from before goes out');
  }
  const said = () => [state.writeHealth().writable, state.writeHealth().lastError.startsWith(`sessions/${ONE}/directives.json: EPERM`)];
  assert.deepEqual(said(), [false, true]);
  d.own(1);
  assert.deepEqual([onDisk(ONE), said()], [['pending'], [false, true]], 'still held at the next beat');
  t.mock.restoreAll();
  d.own(1);
  assert.deepEqual([onDisk(ONE), state.writeHealth()], [['draft'], { writable: true, lastError: null }]);
});

test('desk: what a person does with the directives of such a session writes the file, and ends the failure', (t) => {
  const { state, file, onDisk } = waiting([ONE]);
  locked(t, [file(ONE)]);
  const d = new Desk({ state, clock: () => T0 + 1000 });
  d.takeOwnership();
  assert.throws(() => d.queueDirective(ONE, '새 지시'), /EPERM/, 'refused while the file is held, as any write a person makes');
  t.mock.restoreAll();
  d.queueDirective(ONE, '새 지시');
  assert.deepEqual([onDisk(ONE), state.writeHealth()], [['draft', 'pending'], { writable: true, lastError: null }]);
});

test('desk: many sessions whose files are held do not hold the start: it leaves the rest to the beats, which reach every file that can be written', (t) => {
  const ids = Array.from({ length: 12 }, (_, i) => `${String(i).padStart(8, '0')}-2222-4333-8444-555555555555`);
  const { state, file, onDisk } = waiting(ids);
  const held = ids.slice(0, 7);
  const asked = locked(t, held.map(file));
  const d = new Desk({ state, clock: () => T0 + 1000 });
  d.takeOwnership();
  const tries = asked() / 5;             // writeAtomic asks a held file five times, 0.2 s together
  assert.equal(tries, 5);
  assert.deepEqual(d.listDirectives(ids[11]).map((x) => x.status), ['draft'], 'held back in memory, written or not');
  for (let beat = 1; beat <= 3; beat += 1) { d.own(1); assert.equal(asked() / 5, tries + beat, 'a beat asks for one held file'); }
  assert.deepEqual(ids.slice(7).map((id) => onDisk(id)[0]), Array(5).fill('draft'));
  t.mock.restoreAll();
  d.own(1);
  assert.deepEqual([ids.map((id) => onDisk(id)[0]), state.writeHealth()], [Array(12).fill('draft'), { writable: true, lastError: null }]);
});

test('desk: a decision on an approval does not wait for a file that is held since the start', (t) => {
  const { state, file } = waiting([ONE]);
  const asked = locked(t, [file(ONE)]);
  const d = new Desk({ state, clock: () => T0 + 1000 });
  d.takeOwnership();
  const before = asked();
  const { id } = d.requestApproval({ sessionId: TWO, tool: 'Bash', command: 'git push --force', rule: 'force-push', timeoutSec: 60 });
  assert.equal(d.decideApproval(id, 'deny').decision, 'deny');
  assert.equal(asked(), before, 'the hook that waits has its answer at once: the held file is asked for at a beat');
  assert.match(state.writeHealth().lastError, new RegExp(`^sessions/${ONE}/directives\\.json: EPERM`), 'and stands in the write health until then');
});

test('the tower starts although one session\'s directives cannot be written, says so in its health, and hands nothing of it to a hook', async (t) => {
  const { state, file, onDisk } = waiting([ONE, TWO]);
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake({ sessionId: ONE }).prompt('시작'), fake({ sessionId: TWO }).prompt('시작')]);
  locked(t, [file(ONE)]);
  const app = await runTower({ port: 0, home: state.home, root: [root], quiet: true, heartbeatMs: 40, log: () => {} });
  t.after(() => app.stop());
  const health = async () => (await (await fetch(`${app.base}/api/health`, { headers: { 'x-centaur-token': app.token } })).json()).state;
  const told = await health();
  assert.deepEqual([told.writable, told.lastError.includes(`sessions/${ONE}/directives.json`)], [false, true], told.lastError);
  const given = await fetch(`${app.base}/hook/context`, { method: 'POST', headers: { 'x-centaur-hook': '1', 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: ONE, event: 'UserPromptSubmit' }) });
  assert.deepEqual([given.status, (await given.text()).includes('기다리는 지시')], [200, false]);
  t.mock.restoreAll();
  for (let i = 0; i < 100 && onDisk(ONE)[0] !== 'draft'; i += 1) await new Promise((resolve) => { setTimeout(resolve, 40); });
  assert.deepEqual([onDisk(ONE), await health()], [['draft'], { writable: true, lastError: null, found: true, foundError: null }], 'written at a beat');
});
