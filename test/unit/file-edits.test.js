// What this session did to one file (Index#fileEdits), the fleet's background work (Index#fleetJobs), and the routes
// that carry them (src/server/routes/jobs.js). The edits are re-read from the transcript, each line under a byte cap,
// through normalize(); masked whole before they are cut; matched to the file the human asked about by where the session
// stood when it wrote them, by Windows' spelling of a path, and through a link; refused for a path the workspace viewer
// does not open.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, load, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { MASK } from '../../src/core/redact.js';
import { routes } from '../../src/server/routes/jobs.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const KB = 1024;
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789AB';

async function indexOf(sessions, now, extra = {}) {
  const root = tmpDir('centaur-claude-');
  writeTree(root, sessions);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true, ...extra });
  await index.scan();
  return index;
}
/** Where rootKind() measures from, as the route gives it: this machine's directories, none of them holding the files here. */
const ENV = (over = {}) => ({ home: '/nonexistent-home', tmp: '/nonexistent-tmp', state: '/nonexistent-home/.centaur', claude: '/nonexistent-home/.claude', win: false, ...over });
const brief = (c) => [c.tool, c.turn, c.failed, c.agentId ? 'agent' : 'main'];

// ── the calls, in order, with their turns ─────────────────────────────────────────────────────────────────────────
test('fileEdits returns every Edit and Write of the file in order, each with its turn, failed ones marked, a subagent\'s too', async () => {
  const proj = path.join(tmpDir('centaur-edits-'), 'proj');
  const spec = `${proj}/docs/spec.md`;
  const f = fake({ cwd: proj })
    .prompt('스펙을 써줘')
    .tool('Write', { file_path: spec, content: '# Spec\n\none\n' })
    .tool('Edit', { file_path: `${proj}/src/other.ts`, old_string: 'a', new_string: 'b' })
    .end('썼습니다.')
    .prompt('고쳐줘')
    .tool('Edit', { file_path: 'docs/spec.md', old_string: 'one', new_string: 'two' })
    .tool('Edit', { file_path: spec, old_string: 'nope', new_string: 'x' }, { error: 'String to replace not found in file.' })
    .end('고쳤습니다.')
    .prompt('다시 다듬어줘')
    .tool('MultiEdit', { file_path: `${proj}/docs/./spec.md`, edits: [{ old_string: 'two', new_string: 'three' }, { old_string: '# Spec', new_string: '# Spec v2', replace_all: true }] })
    .agent({ type: 'general-purpose', description: '검토', build: (a) => a.tool('Edit', { file_path: spec, old_string: 'three', new_string: 'four' }) })
    .end('끝났습니다.');
  const index = await indexOf([f], f.clock);
  const got = await index.fileEdits(f.id, spec, ENV());
  assert.equal(got.path, path.normalize(spec), 'the file as canonicalPath spells it: on Windows, its own separators');
  assert.deepEqual(got.calls.map(brief), [['Write', 1, false, 'main'], ['Edit', 2, false, 'main'], ['Edit', 2, true, 'main'], ['MultiEdit', 3, false, 'main'], ['Edit', 3, false, 'agent']]);
  assert.deepEqual(got.calls.map((c) => ('turnBy' in c ? c.turnBy : 'line')), ['line', 'line', 'line', 'line', 'time'], 'the subagent\'s call is in the turn that ran at its time, and says so');
  assert.deepEqual([got.total, got.earlier], [5, 0]);
  const [write, edit, failed, multi, sub] = got.calls;
  assert.deepEqual([write.content, write.edits], ['# Spec\n\none\n', null]);
  assert.deepEqual(edit.edits, [{ old: 'one', new: 'two', all: false }]);
  assert.deepEqual(failed.edits, [{ old: 'nope', new: 'x', all: false }], 'a failed edit is shown as what was asked, marked failed');
  assert.deepEqual(multi.edits, [{ old: 'two', new: 'three', all: false }, { old: '# Spec', new: '# Spec v2', all: true }]);
  assert.deepEqual(sub.edits, [{ old: 'three', new: 'four', all: false }]);
  assert.equal(sub.agent, '검토');
  assert.ok(got.calls.every((c, i) => Number.isInteger(c.line) && Number.isFinite(c.ts) && (i === 0 || c.ts >= got.calls[i - 1].ts) && c.cut === false && c.why === null));
  assert.deepEqual((await index.fileEdits(f.id, `${proj}/src/other.ts`, ENV())).calls.map((c) => c.edits[0].new), ['b']);
  assert.deepEqual((await index.fileEdits(f.id, `${proj}/docs/never.md`, ENV())).calls, [], 'a file the session never wrote: no calls');
  assert.equal(await index.fileEdits('ffffffff-0000-4000-8000-000000000000', spec, ENV()), null, 'a session the tower does not know');
});

test('a relative path is the file where the session stood when it wrote it, not where it stands now', async () => {
  const f = fake({ cwd: '/work/a' }).prompt('메모').tool('Write', { file_path: 'notes.md', content: 'in a\n' });
  f.cwd = '/work/b';
  f.tool('Write', { file_path: 'notes.md', content: 'in b\n' }).tool('Edit', { file_path: '../a/notes.md', old_string: 'in a', new_string: 'still a' }).end('끝');
  const index = await indexOf([f], f.clock);
  assert.deepEqual((await index.fileEdits(f.id, '/work/a/notes.md', ENV())).calls.map((c) => c.content ?? c.edits[0].new), ['in a\n', 'still a']);
  assert.deepEqual((await index.fileEdits(f.id, '/work/b/notes.md', ENV())).calls.map((c) => c.content), ['in b\n']);
});

test('on Windows a path is one file however it is spelled: case, slashes either way, a Git Bash drive, relative to the cwd then', async () => {
  const f = fake({ cwd: 'C:\\Users\\me\\proj' }).prompt('고쳐줘')
    .tool('Write', { file_path: 'C:\\Users\\me\\proj\\src\\App.ts', content: 'v1\n' })
    .tool('Edit', { file_path: 'c:/users/me/proj/src/app.ts', old_string: 'v1', new_string: 'v2' })
    .tool('Edit', { file_path: 'src\\App.ts', old_string: 'v2', new_string: 'v3' })
    .tool('Edit', { file_path: '/c/Users/me/proj/src/App.ts', old_string: 'v3', new_string: 'v4' })
    .tool('Edit', { file_path: 'C:\\Users\\me\\proj\\src\\App.tsx', old_string: 'x', new_string: 'y' })
    .end('끝');
  const index = await indexOf([f], f.clock);
  const got = await index.fileEdits(f.id, 'C:\\Users\\Me\\Proj\\SRC\\app.ts', ENV({ win: true }));
  assert.deepEqual(got.calls.map((c) => c.content ?? c.edits[0].new), ['v1\n', 'v2', 'v3', 'v4']);
  assert.deepEqual((await index.fileEdits(f.id, 'C:/Users/me/proj/src/App.ts', ENV({ win: true }))).calls.length, 4, 'asked with forward slashes');
});

test('a file under "~" is asked for as it was written, from whatever directory: it is in no directory the session stood in, and refused as the same path of this home is', async () => {
  const f = fake({ cwd: '/work/a' }).prompt('메모').tool('Write', { file_path: '~/a.md', content: 'one\n' }).tool('Edit', { file_path: '/work/a/a.md', old_string: 'x', new_string: 'y' });
  f.cwd = '/work/b';
  f.tool('Edit', { file_path: '~/docs/../a.md', old_string: 'one', new_string: 'two' }).tool('Edit', { file_path: '~/A.md', old_string: 'a', new_string: 'b' })
    .tool('Edit', { file_path: '~/.claude/plan.md', old_string: 'a', new_string: 'b' }).tool('Edit', { file_path: '~/.ssh/config', old_string: 'a', new_string: 'b' }).end('끝');
  const index = await indexOf([f], f.clock);
  const texts = async (asked) => { const got = await index.fileEdits(f.id, asked, ENV()); return got.why ?? got.calls.map((c) => c.content ?? c.edits[0].new); };
  assert.deepEqual(await texts('~/a.md'), ['one\n', 'two']);
  assert.equal((await index.fileEdits(f.id, '~/a.md', ENV())).path, '~/a.md');
  assert.deepEqual([await texts('/work/a/~/a.md'), await texts('/work/b/~/a.md'), await texts('/nonexistent-home/a.md')], [[], [], []], 'the text says no directory it is in');
  assert.deepEqual([await texts('~/.claude/plan.md'), await texts('~/.ssh/config'), await texts('~/../etc/passwd')], ['secret_dir', 'secret_dir', 'traversal']);
  // A session on a drive: the case of its letters tells no two files apart.
  const w = fake({ cwd: 'C:\\Repo' }).prompt('메모').tool('Write', { file_path: '~/Notes.md', content: 'one\n' }).tool('Edit', { file_path: '~\\notes.md', old_string: 'one', new_string: 'two' }).end('끝');
  const on = await indexOf([w], w.clock);
  const win = ENV({ win: true, home: 'C:\\Users\\me', claude: 'C:\\Users\\me\\.claude', state: 'C:\\Users\\me\\.centaur', tmp: 'C:\\Temp' });
  assert.deepEqual((await on.fileEdits(w.id, '~/NOTES.md', win)).calls.map((c) => c.content ?? c.edits[0].new), ['one\n', 'two']);
});

test('a file in a folder whose name begins with "~" is found by its whole path, and not taken for the one under the home directory that is written the same', async () => {
  const edit = (f, file_path, new_string) => f.tool('Edit', { file_path, old_string: 'a', new_string });
  const asked = async (index, f, p, env) => { const got = await index.fileEdits(f.id, p, env); return got.why ?? [got.calls.map((c) => c.edits[0].new), got.total, got.earlier]; };
  const f = fake({ cwd: '/work/a' }).prompt('메모');
  for (const [file, text] of [['/work/a/~/a.md', 'folder'], ['~/a.md', 'home'], ['/work/a/~x/b.md', 'folder x'], ['~x/b.md', 'home of x']]) edit(f, file, text);
  f.agent({ type: 'general-purpose', description: '메모', build: (a) => edit(a, '/work/a/~/a.md', 'agent') }).end('끝');
  const index = await indexOf([f], f.clock);
  assert.deepEqual(await asked(index, f, '/work/a/~/a.md', ENV()), [['folder', 'agent'], 2, 0]);
  assert.deepEqual(await asked(index, f, '~/a.md', ENV()), [['home'], 1, 0]);
  assert.deepEqual(await asked(index, f, '/work/a/~x/b.md', ENV()), [['folder x'], 1, 0]);
  const w = edit(edit(fake({ cwd: 'C:\\Repo' }).prompt('메모'), 'C:\\Repo\\~\\Notes.md', 'folder'), '~/Notes.md', 'home').end('끝');
  const win = ENV({ win: true, home: 'C:\\Users\\me', claude: 'C:\\Users\\me\\.claude', state: 'C:\\Users\\me\\.centaur', tmp: 'C:\\Temp' });
  assert.deepEqual(await asked(await indexOf([w], w.clock), w, 'C:\\Repo\\~\\notes.md', win), [['folder'], 1, 0]);
});

test('a file written through a link to its folder is the file the link leads to', async (t) => {
  const base = tmpDir('centaur-edits-');
  fs.mkdirSync(path.join(base, 'real'));
  fs.writeFileSync(path.join(base, 'real', 'spec.md'), '# Spec\n');
  try { fs.symlinkSync(path.join(base, 'real'), path.join(base, 'link'), 'dir'); } catch { t.skip('this machine cannot make a symbolic link'); return; }
  const f = fake({ cwd: path.join(base, 'link') }).prompt('써줘').tool('Edit', { file_path: 'spec.md', old_string: '# Spec', new_string: '# Spec v2' }).end('끝');
  const index = await indexOf([f], f.clock);
  assert.deepEqual((await index.fileEdits(f.id, path.join(base, 'real', 'spec.md'), ENV())).calls.map((c) => c.edits[0].new), ['# Spec v2']);
});

// ── masked, then cut ──────────────────────────────────────────────────────────────────────────────────────────────
test('the values of a secrets file and every credential shape are masked; a long call is cut to 20 KB after it is masked', async () => {
  const proj = '/work/shop';
  const long = `${'x'.repeat(20 * KB - 12)} ${TOKEN} ${'y'.repeat(30 * KB)}`;
  const f = fake({ cwd: proj }).prompt('설정')
    .tool('Edit', { file_path: `${proj}/.env`, old_string: 'DB_PASSWORD=old-one', new_string: 'DB_PASSWORD=hunter2\nAPI_KEY=abc123' })
    .tool('Write', { file_path: `${proj}/notes.md`, content: long })
    .tool('Edit', { file_path: `${proj}/notes.md`, old_string: `token ${TOKEN}`, new_string: 'token gone' })
    .end('끝');
  const index = await indexOf([f], f.clock);
  const env = await index.fileEdits(f.id, `${proj}/.env`, ENV());
  const [e] = env.calls[0].edits;
  assert.ok(!/hunter2|abc123|old-one/.test(JSON.stringify(env)), JSON.stringify(e));
  assert.ok(e.new.includes('DB_PASSWORD=') && e.new.includes(MASK));
  assert.ok(env.calls[0].masked.values + env.calls[0].masked.patterns >= 3, JSON.stringify(env.calls[0].masked));
  const notes = await index.fileEdits(f.id, `${proj}/notes.md`, ENV());
  const [write, edit] = notes.calls;
  assert.equal(write.cut, true);
  assert.ok(Buffer.byteLength(write.content) <= 20 * KB, `${Buffer.byteLength(write.content)} bytes`);
  assert.ok(!write.content.includes('ghp_'), 'a token across the cut is masked whole, not cut into a piece the masker no longer knows');
  assert.ok(write.bytes > 50 * KB, 'the size before the cut is said');
  assert.ok(!edit.edits[0].old.includes(TOKEN) && edit.edits[0].old.includes(MASK) && edit.masked.patterns >= 1);
});

test('the values of a secrets file a link leads to are masked however the file was asked for: by its whole path, or under "~" as it was written', async (t) => {
  const home = tmpDir('centaur-home-');
  const docs = path.join(home, 'docs');
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, 'prod.env'), 'ZED=hunter2hunter2\n');
  try { fs.symlinkSync(path.join(docs, 'prod.env'), path.join(docs, 'notes.txt'), 'file'); } catch { t.skip('this machine cannot make a symbolic link'); return; }
  const whole = path.join(docs, 'notes.txt');
  const f = fake({ cwd: '/work/shop' }).prompt('메모')
    .tool('Write', { file_path: whole, content: 'ZED=hunter2hunter2\n' }).tool('Write', { file_path: '~/docs/notes.txt', content: 'ZED=hunter2hunter2\n' }).end('끝');
  const index = await indexOf([f], f.clock);
  const shown = async (asked) => (await index.fileEdits(f.id, asked, ENV({ home }))).calls.map((c) => [c.line, c.content, c.masked]);
  const [byPath, byHome] = [await shown(whole), await shown('~/docs/notes.txt')];
  const masked = [`ZED=${MASK}\n`, { values: 1, patterns: 0 }];
  assert.deepEqual([byPath, byHome].map((calls) => calls.map(([, ...rest]) => rest)), [[masked], [masked]]);
  assert.notEqual(byPath[0][0], byHome[0][0], 'each finds the call that wrote it as it was asked');
});

test('at most the newest 50 calls are read, and how many came before them is said', async () => {
  const f = fake({ cwd: '/work/many' }).prompt('반복');
  for (let i = 0; i < 60; i += 1) f.tool('Edit', { file_path: '/work/many/log.txt', old_string: `v${i}`, new_string: `v${i + 1}` });
  f.end('끝');
  const index = await indexOf([f], f.clock);
  const got = await index.fileEdits(f.id, '/work/many/log.txt', ENV());
  assert.deepEqual([got.calls.length, got.total, got.earlier], [50, 60, 10]);
  assert.deepEqual([got.calls[0].edits[0].new, got.calls.at(-1).edits[0].new], ['v11', 'v60']);
});

test('a transcript line over the byte cap is not read: its call is listed as too large, with its size', async () => {
  const f = fake({ cwd: '/work/big' }).prompt('크게')
    .tool('Write', { file_path: '/work/big/data.json', content: 'z'.repeat(3 * KB * KB) })
    .tool('Edit', { file_path: '/work/big/data.json', old_string: 'zz', new_string: 'zy' })
    .end('끝');
  const index = await indexOf([f], f.clock);
  const got = await index.fileEdits(f.id, '/work/big/data.json', ENV());
  assert.deepEqual(got.calls.map((c) => [c.tool, c.why, c.content ?? null]), [['Write', 'too_large', null], ['Edit', null, null]]);
  assert.ok(got.calls[0].bytes > 3 * KB * KB);
  assert.deepEqual(got.calls[1].edits, [{ old: 'zz', new: 'zy', all: false }]);
});

// ── what is not opened ────────────────────────────────────────────────────────────────────────────────────────────
test('a key, a credential folder, Claude Code\'s own directory and a path that is no absolute path are refused as the viewer refuses them', async () => {
  const proj = '/work/keys';
  const home = '/home/someone';
  const f = fake({ cwd: proj }).prompt('키')
    .tool('Write', { file_path: `${proj}/id_rsa`, content: 'KEY' })
    .tool('Write', { file_path: `${proj}/.ssh/config`, content: 'Host x' })
    .tool('Write', { file_path: `${home}/.claude/settings.json`, content: '{}' })
    .end('끝');
  const index = await indexOf([f], f.clock);
  const why = async (p, env = ENV()) => (await index.fileEdits(f.id, p, env))?.why ?? null;
  assert.equal(await why(`${proj}/id_rsa`), 'secret');
  assert.equal(await why(`${proj}/.ssh/config`), 'secret_dir');
  assert.equal(await why(`${home}/.claude/settings.json`, ENV({ home, claude: `${home}/.claude` })), 'secret_dir');
  assert.equal(await why('src/a.ts'), 'not_a_path');
  assert.equal(await why(`/work/${'x'.repeat(2000)}`), 'not_a_path');
  assert.equal(await why(`${proj}/../keys/id_rsa`), 'traversal');
});

test('a NotebookEdit is an edit of one cell: its cell, its mode and its own text, never the whole file', async () => {
  const nb = '/work/nb/analysis.ipynb';
  const f = fake({ cwd: '/work/nb' }).prompt('노트북 고쳐줘')
    .tool('NotebookEdit', { notebook_path: nb, cell_id: 'c1', new_source: 'import pandas as pd\ndf = pd.read_csv("a.csv")' })
    .tool('NotebookEdit', { notebook_path: nb, cell_id: 'c7', new_source: 'df.plot()', cell_type: 'code', edit_mode: 'insert' })
    .tool('NotebookEdit', { notebook_path: nb, cell_id: 'c3', new_source: '', edit_mode: 'delete' })
    .end('끝');
  const index = await indexOf([f], f.clock);
  const got = await index.fileEdits(f.id, nb, ENV());
  assert.deepEqual(got.calls.map((c) => [c.tool, c.content, c.edits, c.cell]), [
    ['NotebookEdit', null, null, { id: 'c1', mode: 'replace', type: null, source: 'import pandas as pd\ndf = pd.read_csv("a.csv")' }],
    ['NotebookEdit', null, null, { id: 'c7', mode: 'insert', type: 'code', source: 'df.plot()' }],
    ['NotebookEdit', null, null, { id: 'c3', mode: 'delete', type: null, source: '' }],
  ]);
});

test('/files/edits: one reading per (session, path) at a time — a second identical request shares the first one\'s answer', async () => {
  const f = fake({ cwd: '/work/one' }).prompt('써줘').tool('Write', { file_path: '/work/one/a.md', content: 'a\n' }).end('끝');
  const index = await indexOf([f], f.clock);
  const [a, b] = await Promise.all([index.fileEdits(f.id, '/work/one/a.md', ENV()), index.fileEdits(f.id, '/work/one/a.md', ENV())]);
  assert.equal(a, b, 'the same answer, read once');
  const other = await index.fileEdits(f.id, '/work/one/b.md', ENV());
  assert.notEqual(other, a);
  const again = await index.fileEdits(f.id, '/work/one/a.md', ENV());
  assert.notEqual(again, a, 'once the first is answered, the next request reads again');
  assert.deepEqual(again.calls.map((c) => c.content), ['a\n']);
});

test('a shell command that changes project files between two calls on the file is counted on the later call', async () => {
  const p = '/work/sh/f.txt';
  const f = fake({ cwd: '/work/sh' }).prompt('고쳐줘')
    .tool('Write', { file_path: p, content: 'foo\n' })
    .tool('Bash', { command: 'git status' }, { text: '' })
    .tool('Write', { file_path: p, content: 'foo2\n' })
    .tool('Bash', { command: 'sed -i s/foo/bar/ f.txt' }, { text: '' })
    .tool('Bash', { command: 'npm run format' }, { text: '' })
    .tool('Write', { file_path: p, content: 'bar3\n' })
    .tool('Bash', { command: 'rm -rf build' }, { text: '' })
    .end('끝');
  const index = await indexOf([f], f.clock);
  const got = await index.fileEdits(f.id, p, ENV());
  assert.deepEqual(got.calls.map((c) => c.shellsBefore), [0, 0, 2], 'git status changes nothing; sed -i and a format script may; a command after the last call is not between two');
});

test('a shell command the human or a hook denied never ran and is not counted; one that ran and failed is', async () => {
  const p = '/work/sh/f.txt';
  const sed = { command: 'sed -i s/foo/bar/ f.txt' };
  // The checker's case: a denial in the body alone, a Bash result object as the fake writes it.
  const human = fake({ cwd: '/work/sh' }).prompt('고쳐줘')
    .tool('Write', { file_path: p, content: 'foo\n' })
    .tool('Bash', sed, { error: "The user doesn't want to proceed with this tool use. The tool use was rejected." })
    .tool('Write', { file_path: p, content: 'foo2\n' })
    .end('끝');
  // The measured shapes: the record's denial kind, and a PreToolUse hook's deny.
  const kinds = fake({ cwd: '/work/sh' }).prompt('고쳐줘')
    .tool('Write', { file_path: p, content: 'foo\n' })
    .tool('Bash', sed, { error: 'Permission for this command was denied by a built-in Claude Code safety check, not by the user.', denial: 'permission-rule' })
    .tool('Bash', sed, { error: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: x', denial: 'automode-blocked' })
    .tool('Bash', sed, { error: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).", denial: 'user-rejected' })
    .tool('Bash', sed, { error: 'PreToolUse:Bash hook error: [Centaur Tower] sed -i on a project file' })
    .tool('Write', { file_path: p, content: 'foo2\n' })
    .end('끝');
  const failed = fake({ cwd: '/work/sh' }).prompt('고쳐줘')
    .tool('Write', { file_path: p, content: 'foo\n' })
    .tool('Bash', sed, { error: 'Exit code 1\nsed: -e expression #1, char 9: unterminated `s\' command' })
    .tool('Write', { file_path: p, content: 'foo2\n' })
    .end('끝');
  for (const [f, want] of [[human, [0, 0]], [kinds, [0, 0]], [failed, [0, 1]]]) {
    const index = await indexOf([f], f.clock);
    const got = await index.fileEdits(f.id, p, ENV());
    assert.deepEqual(got.calls.map((c) => c.shellsBefore), want);
  }
});

test('a path a transcript spelled as a network or device path is matched as text: never handed to realpath or any other file-system call', async (t) => {
  const f = fake({ cwd: 'C:\\proj' }).prompt('fix the readme')
    .tool('Edit', { file_path: 'C:\\proj\\README.md', old_string: 'a', new_string: 'b' })
    .tool('Edit', { file_path: '\\\\attacker.example\\share\\README.md', old_string: 'x', new_string: 'y' }, { error: 'The user doesn\'t want to proceed with this tool use.' })
    .tool('Write', { file_path: '//attacker2.example/share/README.md', content: 'z' }, { error: 'denied' })
    .tool('Write', { file_path: '\\\\?\\UNC\\attacker3.example\\share\\README.md', content: 'z' }, { error: 'denied' })
    .tool('Write', { file_path: '\\\\.\\UNC\\attacker4.example\\share\\README.md', content: 'z' }, { error: 'denied' })
    .tool('Write', { file_path: '\\\\?\\D:\\elsewhere\\README.md', content: 'z' }, { error: 'denied' })
    .end('done');
  const index = await indexOf([f], f.clock);
  const asked = [];
  const real = fs.promises.realpath;
  t.after(() => { fs.promises.realpath = real; });
  fs.promises.realpath = async (p) => {
    asked.push(String(p));
    if (/^C:\\proj\\README\.md$/i.test(String(p))) return 'C:\\proj\\README.md';
    const e = new Error(`ENOENT ${p}`); e.code = 'ENOENT'; throw e;
  };
  const env = ENV({ win: true, home: 'C:\\Users\\u', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp', state: 'C:\\Users\\u\\.centaur', claude: 'C:\\Users\\u\\.claude' });
  const got = await index.fileEdits(f.id, 'C:\\proj\\README.md', env);
  assert.deepEqual(got.calls.map((c) => [c.tool, c.failed]), [['Edit', false]], 'only the local file\'s call');
  assert.ok(asked.length >= 1 && asked.every((p) => !/^[\\/]{2}/.test(p) && !/attacker|elsewhere/.test(p)), JSON.stringify(asked));
  // Opened by the same spelling, a candidate is still the file: matched as text, and the asked path is not handed over either.
  asked.length = 0;
  const unc = await index.fileEdits(f.id, '\\\\?\\UNC\\attacker3.example\\share\\README.md', env);
  assert.deepEqual(unc.calls.map((c) => c.tool), ['Write']);
  assert.deepEqual(asked, []);
});

// The transcript chose these paths: an Edit or Write the session was told to make (a prompt injection), even one the
// human refused. Each has the asked file's name. A lookup on any of them could mount or reach a host: Linux autofs's
// /net (-hosts), AFS's dynamic cells, a share mounted on demand under /mnt or macOS's /Network/Servers, a drive letter
// that is a network drive. None of them is where the session stood, so each is matched as text, never looked up.
const FAR_SPELLINGS = [
  { spelling: '/net/evil.example/export/README.md', win: false },
  { spelling: '/afs/evil.example/README.md', win: false },
  { spelling: '/mnt/smb-evil/README.md', win: false },
  { spelling: '/Network/Servers/evil.example/README.md', win: false },
  { spelling: '/evil/share/README.md', win: false },
  { spelling: 'X:\\evil13\\README.md', win: true },
  { spelling: 'z:/evil14/README.md', win: true },
  { spelling: '/mnt/x/evil15/README.md', win: true, asked: 'X:\\evil15\\README.md' },   // WSL's spelling of a drive
];

test('a same-named path the transcript chose outside the directories the session stood in is never handed to the disk: automount and drive spellings', async (t) => {
  const proj = path.join(fs.realpathSync(tmpDir('centaur-edits-')), 'proj');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'README.md'), '# a\n');
  const posix = fake({ cwd: proj }).prompt('fix the readme').tool('Edit', { file_path: path.join(proj, 'README.md'), old_string: 'a', new_string: 'b' });
  for (const { spelling } of FAR_SPELLINGS.filter((x) => !x.win)) posix.tool('Write', { file_path: spelling, content: 'z' }, { error: "The user doesn't want to proceed with this tool use." });
  posix.end('done');
  const win = fake({ cwd: 'C:\\proj' }).prompt('fix the readme').tool('Edit', { file_path: 'C:\\proj\\README.md', old_string: 'a', new_string: 'b' });
  for (const { spelling } of FAR_SPELLINGS.filter((x) => x.win)) win.tool('Write', { file_path: spelling, content: 'z' }, { error: 'denied' });
  win.end('done');
  const index = await indexOf([posix, win], Math.max(posix.clock, win.clock));
  const asked = [];
  for (const name of ['lstat', 'realpath', 'stat', 'open', 'access', 'readlink']) {
    const was = fs.promises[name];
    t.mock.method(fs.promises, name, function (p, ...rest) {
      asked.push(`${name} ${String(p)}`);
      // The Windows session's own file, as a Windows disk would answer for it.
      if (name === 'realpath' && /^C:\\proj\\README\.md$/i.test(String(p))) return Promise.resolve('C:\\proj\\README.md');
      return was.call(this, p, ...rest);
    });
  }
  const got = await index.fileEdits(posix.id, path.join(proj, 'README.md'), ENV());
  assert.deepEqual(got.calls.map((c) => [c.tool, c.failed]), [['Edit', false]], 'only the local file\'s call');
  const env = ENV({ win: true, home: 'C:\\Users\\u', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp', state: 'C:\\Users\\u\\.centaur', claude: 'C:\\Users\\u\\.claude' });
  const gotWin = await index.fileEdits(win.id, 'C:\\proj\\README.md', env);
  assert.deepEqual(gotWin.calls.map((c) => [c.tool, c.failed]), [['Edit', false]], 'only the local file\'s call, on Windows');
  assert.deepEqual(asked.filter((p) => /evil/.test(p)), [], 'no file-system call on a path the transcript chose outside where the session stood');
  // Asked by its own spelling, each is still found: matched as text.
  for (const { spelling, win: w, asked: as = spelling } of FAR_SPELLINGS) {
    const s = w ? win : posix;
    const one = await index.fileEdits(s.id, as, w ? env : ENV());
    assert.deepEqual(one.calls.map((c) => c.tool), ['Write'], spelling);
  }
});

// ── a network share: the disk is asked only where the session stands ──────────────────────────────────────────────
/** The hosts of the tests below. A folder Claude Code names after a directory ("--srv9-work-app") is not one: no separator before it. */
const SHARE_HOST = /[\\/]srv90?[\\/]/i;
/** Every file-system call that names one of those hosts, written down and answered "no such file": none of these tests reaches a network. */
function watchShares(t) {
  const asked = [];
  const gone = (name, p) => { asked.push(`${name} ${p}`); return Object.assign(new Error(`ENOENT: no such file, ${name} '${p}'`), { code: 'ENOENT' }); };
  for (const name of ['lstat', 'realpath', 'stat', 'open', 'access', 'readlink', 'readFile', 'readdir', 'opendir']) {
    const was = fs.promises[name];
    t.mock.method(fs.promises, name, function (p, ...rest) { return SHARE_HOST.test(String(p)) ? Promise.reject(gone(name, p)) : was.call(this, p, ...rest); });
  }
  for (const name of ['lstatSync', 'realpathSync', 'statSync', 'openSync', 'accessSync', 'readlinkSync', 'readFileSync', 'readdirSync', 'opendirSync', 'watch', 'watchFile']) {
    const was = fs[name];
    t.mock.method(fs, name, function (p, ...rest) { if (SHARE_HOST.test(String(p))) throw gone(name, p); return was.call(this, p, ...rest); });
  }
  return asked;
}
/** Windows' rules and folders, on whatever system the test runs. */
const WIN_ENV = ENV({ win: true, home: 'C:\\Users\\u', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp', state: 'C:\\Users\\u\\.centaur', claude: 'C:\\Users\\u\\.claude' });
const NOTES = '\\\\srv9\\share\\docs\\notes.md';
const editOn = (file_path) => ({ file_path, old_string: 'a', new_string: 'b' });
/** One session that changed NOTES, by what it did and where it stood. */
const onShare = (cwd, act) => act(fake({ cwd }).prompt('go')).end('done');
const byAgent = (f, act) => f.agent({ type: 'general-purpose', description: 'notes', build: (a) => { act(a); a.end('ok'); } });

test('a file on a network share the session does not stand on is listed, and neither route hands it to the disk', async (t) => {
  const { placeFiles, readTouched, touched } = await import('../../src/store/workspace.js');
  const { routes: wsRoutes } = await import('../../src/server/routes/workspace.js');
  const asked = watchShares(t);
  const away = {
    'an edit': onShare('C:\\work\\app', (f) => f.tool('Edit', editOn(NOTES))),
    'an edit, slashes': onShare('C:\\work\\app', (f) => f.tool('Edit', editOn('//srv9/share/docs/notes.md'))),
    'an edit, \\\\?\\UNC': onShare('C:\\work\\app', (f) => f.tool('Edit', editOn('\\\\?\\UNC\\srv9\\share\\docs\\notes.md'))),
    'a write that waits for its permission': fake({ cwd: 'C:\\work\\app' }).prompt('go').pending('Write', { file_path: NOTES, content: 'x' }),
    'a subagent\'s edit': onShare('C:\\work\\app', (f) => byAgent(f, (a) => a.tool('Edit', editOn(NOTES)))),
    'another share of the same server': onShare('\\\\srv9\\home\\app', (f) => f.tool('Edit', editOn(NOTES))),
    'the same share of another server': onShare('\\\\srv90\\share\\app', (f) => f.tool('Edit', editOn(NOTES))),
  };
  const index = await indexOf(Object.values(away), Math.max(...Object.values(away).map((f) => f.clock)));
  const ctx = { ...ctxFor(), index, state: { home: '/nonexistent-state' }, requireSession: (id) => id };
  const file = wsRoutes().find((r) => r.name === 'workspace.file');
  for (const [name, f] of Object.entries(away)) {
    const detail = await placeFiles(await index.detail(f.id), () => null);
    assert.deepEqual(touched(detail, WIN_ENV).map((r) => r.path), [NOTES], `${name}: listed`);
    const got = await readTouched(detail, NOTES, { env: WIN_ENV, stood: index.stoodIn(f.id) });
    assert.deepEqual([got.kind, got.why, asked], ['refused', 'unc', []], name);
    const edits = await index.fileEdits(f.id, NOTES, WIN_ENV);
    assert.deepEqual([edits.why, edits.path], [undefined, NOTES], `${name}: the calls are asked of the record, not refused`);
    // The routes, as the page calls them, by this system's own rules.
    await assert.rejects(file.run(ctx, { params: { id: f.id }, query: new URLSearchParams({ touched: NOTES }), headers: {} }), (err) => err.status === 403 && err.said.why === 'unc', name);
    assert.equal((await call('jobs.edits', ctx, { id: f.id }, { path: NOTES })).status, 200, name);
    assert.deepEqual(asked, [], `${name}: no file-system call names the host`);
  }
});

test('a file on the share a session stands on is looked up on the disk as before: its own folder, a worktree, a subagent\'s folder, the case folded', async (t) => {
  const { placeFiles, readTouched } = await import('../../src/store/workspace.js');
  const { routes: wsRoutes } = await import('../../src/server/routes/workspace.js');
  const asked = watchShares(t);
  const moved = fake({ cwd: 'C:\\work\\app' }).prompt('go').tool('Edit', editOn('C:\\work\\app\\a.md'));
  moved.cwd = '\\\\srv9\\share\\app\\.claude\\worktrees\\w';
  moved.tool('Edit', editOn(NOTES));
  moved.cwd = 'C:\\work\\app';
  const here = {
    'where it started': onShare('\\\\srv9\\share\\app', (f) => f.tool('Edit', editOn(NOTES))),
    'in another case': onShare('\\\\SRV9\\Share\\app', (f) => f.tool('Edit', editOn(NOTES))),
    'as \\\\?\\UNC': onShare('\\\\?\\UNC\\srv9\\share\\app', (f) => f.tool('Edit', editOn(NOTES))),
    'where it once was': moved.end('done'),
    'where a subagent stood': onShare('C:\\work\\app', (f) => byAgent(f, (a) => { a.cwd = '\\\\srv9\\share\\app'; a.tool('Edit', editOn(NOTES)); })),
  };
  const index = await indexOf(Object.values(here), Math.max(...Object.values(here).map((f) => f.clock)));
  const ctx = { ...ctxFor(), index, state: { home: '/nonexistent-state' }, requireSession: (id) => id };
  const file = wsRoutes().find((r) => r.name === 'workspace.file');
  for (const [name, f] of Object.entries(here)) {
    asked.length = 0;
    const got = await readTouched(await placeFiles(await index.detail(f.id), () => null), NOTES, { env: WIN_ENV, stood: index.stoodIn(f.id) });
    assert.deepEqual([got.kind, got.why], ['refused', 'missing'], `${name}: the disk was asked, and has no such file here`);
    assert.ok(asked.length > 0, name);
    asked.length = 0;
    // The route, as the page calls it, by this system's own rules: it too is told of every directory the session and its subagents stood in.
    await assert.rejects(file.run(ctx, { params: { id: f.id }, query: new URLSearchParams({ touched: NOTES }), headers: {} }), (err) => err.status === 404 && err.said.why === 'missing', `${name}: the route`);
    assert.ok(asked.length > 0, `${name}: the route`);
    asked.length = 0;
    await index.fileEdits(f.id, NOTES, WIN_ENV);
    assert.deepEqual(asked, [`realpath ${NOTES}`], `${name}: the edits look for a link on the way`);
  }
});

/** What the workspace list and the edits say of the files a session changed: a line for each row, with how many calls its path finds. */
async function rowsAndCalls(f, env) {
  const { placeFiles, touched } = await import('../../src/store/workspace.js');
  const index = await indexOf([f], f.clock);
  const detail = await placeFiles(await index.detail(f.id), () => null);
  const rows = [];
  for (const r of touched(detail, env)) {
    const got = await index.fileEdits(f.id, r.path, env);
    rows.push(`${r.path} · ${r.edits} · ${got.why ?? got.calls.length}${r.scratch ? ' scratch' : ''}${r.outside ? ' outside' : ''}`);
  }
  return { rows, count: detail.counts.files };
}

test('the calls on a file of a network share are found by the path the list shows, however each was spelled: the session\'s own and a subagent\'s, from a drive and from another share', async (t) => {
  watchShares(t);
  const LONG = '\\\\?\\UNC\\srv9\\share\\docs\\notes.md';
  const SPELLED = [NOTES, '//srv9/share/docs/notes.md', LONG, '\\\\.\\UNC\\srv9\\share\\docs\\notes.md', '\\\\srv9\\share\\docs\\old\\..\\notes.md', '\\\\srv9\\share\\docs\\\\notes.md'];
  for (const cwd of ['C:\\work\\app', '\\\\srv9\\home\\app', '\\\\srv9\\share\\app']) {
    const where = cwd === '\\\\srv9\\share\\app' ? 'the same share' : 'elsewhere';
    for (const p of SPELLED) {
      assert.deepEqual(await rowsAndCalls(onShare(cwd, (f) => f.tool('Edit', editOn(p))), WIN_ENV), { rows: [`${NOTES} · 1 · 1 outside`], count: 1 }, `${p} from ${cwd}, ${where}`);
      assert.deepEqual(await rowsAndCalls(onShare(cwd, (f) => byAgent(f, (a) => a.tool('Edit', editOn(p)))), WIN_ENV), { rows: [`${NOTES} · 1 · 1 outside`], count: 1 }, `a subagent's ${p} from ${cwd}, ${where}`);
    }
    const all = onShare(cwd, (f) => { for (const p of SPELLED) f.tool('Edit', editOn(p)); return f; });
    assert.deepEqual(await rowsAndCalls(all, WIN_ENV), { rows: [`${NOTES} · ${SPELLED.length} · ${SPELLED.length} outside`], count: 1 }, `one file, one row, from ${cwd}`);
  }
  // The controls: a file in the session's own directory on the share, one on another drive, and "//" under a POSIX directory, which is "/".
  assert.deepEqual(await rowsAndCalls(onShare('\\\\srv9\\share\\app', (f) => f.tool('Edit', editOn('\\\\srv9\\share\\app\\a.md')).tool('Edit', editOn('b.md'))), WIN_ENV),
    { rows: ['\\\\srv9\\share\\app\\b.md · 1 · 1', '\\\\srv9\\share\\app\\a.md · 1 · 1'], count: 2 });
  assert.deepEqual(await rowsAndCalls(onShare('C:\\work\\app', (f) => f.tool('Edit', editOn('D:\\docs\\a.md')).tool('Edit', editOn('/d/docs/a.md'))), WIN_ENV), { rows: ['D:\\docs\\a.md · 2 · 2 outside'], count: 1 });
  assert.deepEqual(await rowsAndCalls(onShare('/work/app', (f) => f.tool('Edit', editOn('//work/app/a.md')).tool('Edit', editOn('/work/docs/b.md')).tool('Edit', editOn('//work/docs/b.md'))), ENV()),
    { rows: ['/work/docs/b.md · 2 · 2 outside', '/work/app/a.md · 1 · 1'], count: 2 });
});

test('one file of the project is one row, and neither scratch nor outside: a ".." or a doubled separator in the path, on a share and on a drive; a scratch file on a share keeps its address', async (t) => {
  watchShares(t);
  const PROJECTS = [
    ['\\\\srv9\\share\\proj', '\\\\srv9\\share\\proj\\a.js', ['\\\\srv9\\share\\proj\\src\\..\\a.js', '//srv9/share/proj/src/../a.js', '\\\\srv9\\share\\proj\\\\a.js', '\\\\srv9\\share\\\\proj\\a.js'], WIN_ENV],
    ['C:\\Users\\me\\app', 'C:\\Users\\me\\app\\src\\b.js', ['C:\\Users\\me\\app\\\\src\\b.js', 'C:\\Users\\me\\\\app\\src\\b.js', 'C:\\Users\\me\\app\\lib\\..\\src\\b.js', '\\\\?\\C:\\Users\\me\\app\\src\\b.js'], WIN_ENV],
    // The directory as a device path, and a share in another case: the file is the session's own, a project that lives in ~/.claude too.
    ['\\\\?\\C:\\Users\\me\\.claude\\skills\\x', 'C:\\Users\\me\\.claude\\skills\\x\\a.js', ['C:/Users/me/.claude/skills/x/a.js', '\\\\?\\C:\\Users\\me\\.claude\\skills\\x\\a.js'], WIN_ENV],
    ['\\\\Srv9\\Share\\proj', '\\\\srv9\\share\\proj\\a.js', ['//srv9/share/proj/a.js', '\\\\?\\UNC\\srv9\\share\\proj\\a.js'], WIN_ENV],
    ['/work/app', '/work/app/src/b.js', ['/work/app//src/b.js', '/work//app/src/b.js', '/work/app/lib/../src/b.js', '//work/app/lib/../src/b.js'], ENV()],
  ];
  for (const [cwd, file, spelled, env] of PROJECTS) {
    for (const p of spelled) {
      const both = (f) => f.tool('Edit', editOn(file)).tool('Edit', editOn(p));
      assert.deepEqual(await rowsAndCalls(onShare(cwd, both), env), { rows: [`${file} · 2 · 2`], count: 1 }, p);
      assert.deepEqual(await rowsAndCalls(onShare(cwd, (f) => byAgent(f, both)), env), { rows: [`${file} · 2 · 2`], count: 1 }, `a subagent's ${p}`);
    }
  }
  // Not counted, and listed under the address it has: "//srv9/share/…", as the model keeps it, is no folder of this machine.
  assert.deepEqual(await rowsAndCalls(onShare('C:\\work\\app', (f) => f.tool('Write', { file_path: '\\\\srv9\\share\\.claude\\notes.md', content: 'x' })), WIN_ENV),
    { rows: ['\\\\srv9\\share\\.claude\\notes.md · 0 · 1 scratch outside'], count: 0 });
  // A project that lives in a scratch folder of a share: a file reached by ".." is the project's still.
  assert.deepEqual(await rowsAndCalls(onShare('\\\\srv9\\share\\.claude\\skills\\x', (f) => f.tool('Edit', editOn('\\\\srv9\\share\\.claude\\skills\\x\\lib\\..\\a.md'))), WIN_ENV),
    { rows: ['\\\\srv9\\share\\.claude\\skills\\x\\a.md · 1 · 1'], count: 1 });
});

test('an edit makes a check before it old wherever its file is the project\'s: the directory the session stands in is read as the path is, and only a drive or a share folds the case', () => {
  const skill = 'C:\\Users\\u\\.claude\\skills\\x';
  for (const [cwd, written, kept] of [
    [skill, `${skill}\\a.js`, 'C:/Users/u/.claude/skills/x/a.js'],
    [`\\\\?\\${skill}`, `${skill}\\a.js`, 'C:/Users/u/.claude/skills/x/a.js'],
    [`\\\\?\\${skill}`, `\\\\?\\${skill}\\a.js`, 'C:/Users/u/.claude/skills/x/a.js'],
    [`${skill}\\lib\\..`, `${skill}\\a.js`, 'C:/Users/u/.claude/skills/x/a.js'],
    ['\\\\Srv9\\Share\\.claude\\skills\\x', '\\\\srv9\\share\\.claude\\skills\\x\\a.js', '//srv9/share/.claude/skills/x/a.js'],
    ['/home/u/.claude/skills/x', '/home/u/.claude/skills/x/a.js', '/home/u/.claude/skills/x/a.js'],
    ['/home/u/.claude/skills/x', '/home/u/.claude/skills/X/a.js', null],          // another folder there: a scratch file
    [skill, 'C:\\Users\\u\\.claude\\skills\\y\\a.js', null],
    ['/work/app', '//tmp/x.md', null],                                           // "/tmp/x.md" from a POSIX directory
    ['/work/app', 'src/a.js', 'src/a.js'],                                       // placed by the directory of the change's line, not here
    ['C:\\work\\app', 'src\\a.js', 'src/a.js'],
  ]) {
    const s = load(fake({ cwd }).prompt('go').tool('Edit', editOn('first.js')).tool('Bash', { command: 'npm test' }, { text: '1 passing' }).tool('Edit', editOn(written)));
    assert.deepEqual([s.changes.slice(1).map((c) => c.p), evidenceFor(s).state], kept === null ? [[], 'verified'] : [[kept], 'stale'], `${written} from ${cwd}`);
  }
  // Both the directory it started in and the one it is in now are its own.
  for (const [from, to] of [[`\\\\?\\${skill}`, 'C:\\work\\app'], ['C:\\work\\app', `\\\\?\\${skill}`]]) {
    const f = fake({ cwd: from }).prompt('go');
    f.cwd = to;
    assert.equal(load(f.tool('Edit', editOn(`${skill}\\a.js`))).changes.length, 1, `from ${from} to ${to}`);
  }
});

test('a shell command is read from the same directory an edit is: one written as a device path is the drive it names', () => {
  const skill = 'C:\\Users\\u\\.claude\\skills\\x';
  for (const cwd of [skill, `\\\\?\\${skill}`, `\\\\.\\${skill}`]) {
    const after = (command, text = '') => evidenceFor(load(fake({ cwd }).prompt('go').tool('Edit', { file_path: `${skill}\\a.js`, old_string: 'a', new_string: 'b' })
      .tool('Bash', { command: 'npm test' }, { text: '1 passing' }).tool('Bash', { command }, { text }))).state;
    assert.equal(after("echo x > 'C:/Users/u/.claude/skills/x/a.js'"), 'stale', `the project's own file, from ${cwd}`);
    assert.equal(after("echo x > 'C:/Users/u/.claude/skills/y/a.js'"), 'verified', `another folder of .claude, from ${cwd}`);
    const f = fake({ cwd }).prompt('go').tool('Edit', { file_path: `${skill}\\a.js`, old_string: 'a', new_string: 'b' });
    assert.equal(evidenceFor(load(f.tool('Bash', { command: "cd 'C:/Users/u/.claude/skills/x' && npm test" }, { text: '1 passing' }))).state, 'verified', `a check in the project, from ${cwd}`);
  }
});

test('every Claude configuration directory the tower reads with --root is refused as secret_dir by the edits and by the workspace reader, as ~/.claude is', async () => {
  const { routes: wsRoutes } = await import('../../src/server/routes/workspace.js');
  const root = fs.realpathSync(tmpDir('centaur-claude-alt-'));
  const proj = path.join(fs.realpathSync(tmpDir('centaur-proj-')), 'proj');
  fs.mkdirSync(proj, { recursive: true });
  const cfg = path.join(root, 'settings.json');
  const body = '{ "env": { "MY_PLAIN_PASS": "PLAINCFG42" } }';
  const f = fake({ cwd: proj }).prompt('설정').tool('Write', { file_path: cfg, content: body }).tool('Write', { file_path: path.join(proj, 'a.md'), content: '# a\n' }).end('끝');
  writeTree(root, [f]);
  fs.writeFileSync(cfg, body);
  fs.writeFileSync(path.join(proj, 'a.md'), '# a\n');
  const now = f.clock;
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  assert.notEqual(path.resolve(process.env.CLAUDE_CONFIG_DIR || '/nonexistent'), root, 'CLAUDE_CONFIG_DIR does not name the --root directory');
  const ctx = { ...ctxFor(), index, state: { home: state.home }, requireSession: (id) => id };
  const edits = await call('jobs.edits', ctx, { id: f.id }, { path: cfg });
  assert.deepEqual([edits.status, edits.body.code, edits.body.why], [403, 'path_refused', 'secret_dir'], JSON.stringify(edits.body));
  assert.ok(!JSON.stringify(edits.body).includes('PLAINCFG42'));
  const run = async (name, query) => {
    const route = wsRoutes().find((r) => r.name === name);
    try { return { status: 200, body: (await route.run(ctx, { params: { id: f.id }, query: new URLSearchParams(query), headers: {} })).body }; } catch (err) { return { status: err.status, body: { ...err.said } }; }
  };
  const read = await run('workspace.file', { touched: cfg });
  assert.deepEqual([read.status, read.body.why], [403, 'secret_dir'], JSON.stringify(read.body));
  // The project's own file is read and its edits served, as before.
  assert.equal((await run('workspace.file', { touched: path.join(proj, 'a.md') })).status, 200);
  assert.equal((await call('jobs.edits', ctx, { id: f.id }, { path: path.join(proj, 'a.md') })).status, 200);
});

test('a Claude configuration directory reached through a link is refused under its real path too: a symlinked --root, a symlinked ~/.claude', async (t) => {
  const { routes: wsRoutes } = await import('../../src/server/routes/workspace.js');
  const { envOf } = await import('../../src/store/workspace.js');
  // A dotfiles setup: the directory the tower is given is a link to where the files really are.
  const real = path.join(fs.realpathSync(tmpDir('centaur-dotfiles-')), 'claude');
  fs.mkdirSync(real);
  const link = path.join(fs.realpathSync(tmpDir('centaur-cfg-')), 'cfg-link');
  try { fs.symlinkSync(real, link, 'dir'); } catch { t.skip('this machine cannot make a symbolic link'); return; }
  const proj = path.join(fs.realpathSync(tmpDir('centaur-proj-')), 'proj');
  fs.mkdirSync(proj, { recursive: true });
  const cfg = path.join(real, 'settings.json');
  const body = '{ "env": { "MY_PLAIN_PASS": "PLAINCFG42" } }';
  const f = fake({ cwd: proj }).prompt('설정').tool('Write', { file_path: cfg, content: body }).tool('Write', { file_path: path.join(proj, 'a.md'), content: '# a\n' }).end('끝');
  writeTree(link, [f]);
  fs.writeFileSync(cfg, body);
  fs.writeFileSync(path.join(proj, 'a.md'), '# a\n');
  const now = f.clock;
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [link], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  assert.ok(index.entries.has(f.id), 'the session is read through the link');
  const ctx = { ...ctxFor(), index, state: { home: state.home }, requireSession: (id) => id };
  const run = async (name, query) => {
    const route = wsRoutes().find((r) => r.name === name);
    try { return { status: 200, body: (await route.run(ctx, { params: { id: f.id }, query: new URLSearchParams(query), headers: {} })).body }; } catch (err) { return { status: err.status, body: { ...err.said } }; }
  };
  for (const asked of [cfg, path.join(link, 'settings.json')]) {
    const edits = await call('jobs.edits', ctx, { id: f.id }, { path: asked });
    assert.deepEqual([edits.status, edits.body.code, edits.body.why], [403, 'path_refused', 'secret_dir'], `${asked} ${JSON.stringify(edits.body)}`);
    assert.ok(!JSON.stringify(edits.body).includes('PLAINCFG42'));
  }
  const read = await run('workspace.file', { touched: cfg });
  assert.deepEqual([read.status, read.body.why], [403, 'secret_dir'], JSON.stringify(read.body));
  assert.equal((await run('workspace.file', { touched: path.join(proj, 'a.md') })).status, 200, 'the project\'s own file still reads');
  // ~/.claude itself a link, while CLAUDE_CONFIG_DIR names another directory: its real directory is Claude Code's too.
  const home = fs.realpathSync(tmpDir('centaur-home-'));
  const dot = path.join(fs.realpathSync(tmpDir('centaur-dotfiles-')), 'dot-claude');
  fs.mkdirSync(dot);
  fs.symlinkSync(dot, path.join(home, '.claude'), 'dir');
  const env = envOf({ home, claude: '/nonexistent-config', win: false });
  assert.ok(env.claude.includes('/nonexistent-config') && env.claude.includes(dot), JSON.stringify(env.claude));
  const g = fake({ cwd: proj }).prompt('설정').tool('Write', { file_path: path.join(dot, 'settings.json'), content: body }).end('끝');
  const other = await indexOf([g], g.clock);
  fs.writeFileSync(path.join(dot, 'settings.json'), body);
  assert.equal((await other.fileEdits(g.id, path.join(dot, 'settings.json'), { home, tmp: '/nonexistent-tmp', state: '/nonexistent-home/.centaur', claude: '/nonexistent-config', win: false }))?.why, 'secret_dir');
});

// ── the fleet ─────────────────────────────────────────────────────────────────────────────────────────────────────
test('fleetJobs lists running and unknown work always, and ended work since `since` (by default the last 24 hours)', async () => {
  const live = fake({ cwd: '/work/live' }).prompt('돌려줘').background('npm run e2e', { desc: 'e2e', taskId: 'blive0001' }).end('돌리는 중').live('busy');
  const lost = fake({ cwd: '/work/lost' }).prompt('돌려줘').background('npm run lint', { desc: 'lint', taskId: 'blost0001' }).end('돌리는 중');
  const old = fake({ cwd: '/work/old' }).prompt('돌려줘')
    .background('npm test', { desc: '오래된 테스트', taskId: 'bcold0001' }).tick(MIN).shellDone('bcold0001', { exit: 1 })
    .tick(28 * HOUR).background('npm run e2e', { desc: '최근 e2e', taskId: 'bwarm0001' }).tick(MIN).shellDone('bwarm0001', { exit: 0 }).end('끝');
  const now = Math.max(live.clock, lost.clock, old.clock) + 2 * HOUR;
  const index = await indexOf([live, lost, old], now);
  const jobs = (got) => Object.fromEntries(got.sessions.map((s) => [s.id, s.shells.map((x) => [x.taskId, x.status, x.basis, x.exit])]));
  const byDefault = index.fleetJobs();
  assert.equal(byDefault.since, now - 24 * HOUR);
  assert.deepEqual(jobs(byDefault), {
    [live.id]: [['blive0001', 'running', 'inferred', null]],
    [lost.id]: [['blost0001', 'unknown', 'inferred', null]],
    [old.id]: [['bwarm0001', 'completed', 'notice', 0]],
  });
  assert.deepEqual(jobs(index.fleetJobs({ since: now - 48 * HOUR }))[old.id], [['bcold0001', 'failed', 'notice', 1], ['bwarm0001', 'completed', 'notice', 0]]);
  const row = byDefault.sessions.find((s) => s.id === old.id);
  assert.deepEqual([row.project, typeof row.title, row.counts], ['old', 'string', { running: 0, failed: 1, unknown: 0 }], 'the counts are the board\'s, over all of the session\'s work');
  assert.ok(!('outputPath' in row.shells[0]), 'where the output lies is the output route\'s to know');
  assert.equal(byDefault.sessions[0].id, live.id, 'running work first');
});

test('fleetJobs: the cap of a kind applies to ended work only — a running and an unknown shell launched before 55 ended ones are listed', async () => {
  const f = fake({ cwd: '/work/many' }).prompt('돌려줘').background('npm run dev', { desc: 'dev server', taskId: 'bdev00001' });
  for (let i = 0; i < 55; i += 1) {
    const id = `bt${String(i).padStart(7, '0')}`;
    f.tick(MIN).background(`npm test -- ${i}`, { desc: `t${i}`, taskId: id }).tick(MIN).shellDone(id, { exit: 0 });
  }
  f.end('끝').live('busy');
  const quiet = fake({ cwd: '/work/quiet' }).prompt('돌려줘').background('npm run lint', { desc: 'lint', taskId: 'blint0001' });
  for (let i = 0; i < 52; i += 1) {
    const id = `bq${String(i).padStart(7, '0')}`;
    quiet.tick(MIN).background(`npm test -- ${i}`, { desc: `q${i}`, taskId: id }).tick(MIN).shellDone(id, { exit: 0 });
  }
  quiet.end('끝');
  const now = Math.max(f.clock, quiet.clock) + MIN;
  const index = await indexOf([f, quiet], now);
  const fleet = index.fleetJobs();
  const busy = fleet.sessions.find((s) => s.id === f.id);
  assert.deepEqual(busy.shells.filter((x) => x.status === 'running').map((x) => x.taskId), ['bdev00001'], 'the running dev server is listed');
  assert.equal(busy.shells.filter((x) => x.status !== 'running').length, 50, 'the newest 50 ended shells');
  assert.deepEqual(busy.more, { runs: 0, shells: 5, monitors: 0 }, 'only ended shells that were dropped are counted as older');
  assert.equal(busy.running, true, 'a session with a running job is a running session');
  assert.equal(fleet.sessions[0].id, f.id, 'and sorts first');
  const lost = fleet.sessions.find((s) => s.id === quiet.id);
  assert.deepEqual(lost.shells.filter((x) => x.status === 'unknown').map((x) => x.taskId), ['blint0001'], 'unknown work is listed whatever the cap');
  assert.deepEqual([lost.shells.length, lost.more.shells], [51, 2]);
});

test('the lite detail carries what the Jobs tab reloads on: a running monitor\'s event count and last event time, an open shell\'s status', async () => {
  const { liteOf } = await import('../../src/core/flow.js');
  const f = fake({ cwd: '/work/mon' }).prompt('지켜봐줘').monitor('배포 로그', { taskId: 'bmon00001' }).end('지켜보는 중').live('busy');
  f.tick(MIN).monitorEvent('bmon00001', 'deploy started').tick(MIN).monitorEvent('bmon00001', 'deploy 50%');
  f.background('npm run dev', { desc: 'dev', taskId: 'bdev00002' });
  const index = await indexOf([f], f.clock + MIN);
  const lite = liteOf(await index.detail(f.id));
  const m = lite.jobs.monitors.find((x) => x.taskId === 'bmon00001');
  assert.deepEqual([m.status, m.events, typeof m.lastEventTs], ['running', 2, 'number']);
  assert.deepEqual(lite.jobs.shells.map((x) => [x.taskId, x.status, x.exit]), [['bdev00002', 'running', null]]);
  assert.ok(!('lastEvent' in m), 'not the event\'s text: the tab reads that from its own route');
});

test('the lite detail carries an open shell\'s output size as the disk says it now; a network or device output path is never asked', async (t) => {
  const { liteOf } = await import('../../src/core/flow.js');
  const root = tmpDir('centaur-claude-');
  const f = fake({ cwd: '/work/dev', tmp: path.join(root, 'tmp') }).prompt('서버를 띄워줘')
    .background('npm run dev', { desc: 'dev', taskId: 'bdev00003', output: 'ready\n' })
    .background('npm run lint', { desc: 'lint', taskId: 'blint0003', output: 'ok\n' }).tick(MIN).shellDone('blint0003', { exit: 0 })
    .end('띄웠습니다').live('busy');
  // The same session's shell, written where only a network or device path leads.
  const far = fake({ cwd: '/work/far', tmp: '\\\\evil\\share' }).prompt('돌려줘').background('npm run dev', { desc: 'far', taskId: 'bfar00001' }).end('돌립니다');
  const far2 = fake({ cwd: '/work/far2', tmp: '//evil/share' }).prompt('돌려줘').background('npm run dev', { desc: 'far', taskId: 'bfar00002' }).end('돌립니다');
  writeTree(root, [f, far, far2]);
  const now = f.clock + MIN;
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  const out = f.shells.find((x) => x.taskId === 'bdev00003').outputPath;
  const sized = async () => liteOf(await index.detail(f.id)).jobs.shells.map((x) => [x.taskId, x.status, x.outputBytes]);
  assert.deepEqual(await sized(), [['bdev00003', 'running', 6]], 'an open shell, with its output\'s size; an ended one is not in the heads');
  fs.appendFileSync(out, 'GET / 200\n');
  assert.deepEqual(await sized(), [['bdev00003', 'running', 16]], 'the output grew with nothing new in the transcript: the size says so');
  assert.equal((await index.detail(f.id)).jobs.shells.find((x) => x.taskId === 'bdev00003').outputBytes, 16, 'the jobs route carries it too');
  // A path spelled as a network share or a device is matched as text, never handed to the disk.
  const asked = [];
  for (const name of ['lstat', 'realpath', 'stat', 'open']) {
    const was = fs.promises[name];
    t.mock.method(fs.promises, name, function (p, ...rest) { asked.push(String(p)); return was.call(this, p, ...rest); });
  }
  for (const s of [far, far2]) {
    const heads = liteOf(await index.detail(s.id)).jobs.shells;
    assert.deepEqual(heads.map((x) => x.outputBytes), [null], s.tmp);
  }
  assert.deepEqual(asked.filter((p) => /evil/.test(p)), [], 'no file-system call on a path the transcript spelled as a share');
});

test('an open shell\'s output outside the temp directory is never sized: no file-system call on it, not even on an autofs path', async (t) => {
  const { liteOf } = await import('../../src/core/flow.js');
  const root = tmpDir('centaur-claude-');
  // The checker's case: an autofs-style path that a lookup would mount; and a path on this disk outside the temp directory.
  const net = fake({ cwd: '/work/dev', tmp: '/net/evil.example/exports' }).prompt('서버를 띄워줘').background('npm run dev', { desc: 'dev', taskId: 'bdev00009' }).end('띄웠습니다').live('busy');
  const home = fake({ cwd: '/work/dev2', tmp: '/var/lib/elsewhere' }).prompt('서버를 띄워줘').background('npm run dev', { desc: 'dev', taskId: 'bdev00010' }).end('띄웠습니다').live('busy');
  writeTree(root, [net, home]);
  const now = net.clock + MIN;
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  const asked = [];
  for (const name of ['lstat', 'realpath', 'stat', 'open', 'access', 'readlink']) {
    const was = fs.promises[name];
    t.mock.method(fs.promises, name, function (p, ...rest) { asked.push(String(p)); return was.call(this, p, ...rest); });
  }
  for (const f of [net, home]) {
    const d = await index.detail(f.id);
    assert.equal(typeof d.jobs.shells[0].outputPath, 'string', 'the path is still said');
    assert.deepEqual(liteOf(d).jobs.shells.map((x) => [x.taskId, x.status, x.outputBytes]), [[f.shells[0].taskId, 'running', null]]);
  }
  assert.deepEqual(asked.filter((p) => p.startsWith('/net') || p.startsWith('/var/lib/elsewhere')), [], 'no file-system call on a path outside the temp directory');
});

// ── the routes ────────────────────────────────────────────────────────────────────────────────────────────────────
class FakeHttpError extends Error {
  constructor(status, message, { close, ...said } = {}) { super(message); this.status = status; this.said = said; }
}
const SID = '0000cccc-1111-4222-8333-444455556666';
function ctxFor({ policy = {}, edits = { path: '/w/a.md', calls: [], total: 0, earlier: 0 }, fleet = { since: 0, now: 0, sessions: [] } } = {}) {
  const asked = [];
  return {
    asked,
    index: {
      detail: async (id) => (id === SID ? { id: SID, jobs: { runs: [], shells: [{ taskId: 'b1' }], monitors: [], counts: { running: 0, failed: 0, unknown: 0 }, restartAt: null } } : null),
      fileEdits: async (id, p, env) => { asked.push(['edits', id, p, typeof env?.home]); return id === SID ? edits : null; },
      fleetJobs: (o) => { asked.push(['fleet', o?.since]); return fleet; },
    },
    state: { home: '/nonexistent-state' }, policy: () => policy, HttpError: FakeHttpError, actor: { kind: 'page', id: 'page', label: '페이지' },
    requireSession: (id) => { if (id !== SID) throw new FakeHttpError(404, 'unknown session', { code: 'unknown_session' }); return id; },
  };
}
async function call(name, ctx, params, query = {}) {
  const route = routes().find((r) => r.name === name);
  try { return { status: 200, ...(await route.run(ctx, { params, query: new URLSearchParams(query), headers: {} })) }; } catch (err) {
    assert.ok(err instanceof FakeHttpError, `${name} threw ${err.stack}`);
    return { status: err.status, body: { error: err.message, ...err.said } };
  }
}

test('the jobs routes: the jobs as the session detail serves them (beyond loopback too); a file\'s edits only as workspace.remote allows', () => {
  // /api/sessions/:id serves the same jobs object beyond loopback, so its two readings follow its rule; the edits carry
  // file contents, which the workspace reader's rule keeps.
  assert.deepEqual(routes().map((r) => [r.name, r.method, r.path, r.scope, r.remote, [...r.actors].sort().join(',')]), [
    ['jobs.session', 'GET', '/api/sessions/:id/jobs', 'read', true, 'console,page,terminal'],
    ['jobs.fleet', 'GET', '/api/jobs', 'read', true, 'console,page,terminal'],
    ['jobs.edits', 'GET', '/api/sessions/:id/files/edits', 'read-sensitive', 'workspace.remote', 'console,page,terminal'],
  ]);
});

test('a session\'s jobs, the fleet\'s since a time, and a file\'s edits, each refusal with a code the page words', async () => {
  const ctx = ctxFor();
  assert.deepEqual((await call('jobs.session', ctx, { id: SID })).body.shells, [{ taskId: 'b1' }]);
  assert.equal((await call('jobs.session', ctx, { id: 'nope' })).body.code, 'unknown_session');
  assert.equal((await call('jobs.fleet', ctx, {})).status, 200);
  await call('jobs.fleet', ctx, {}, { since: '1700000000000' });
  assert.deepEqual(ctx.asked.filter((a) => a[0] === 'fleet'), [['fleet', undefined], ['fleet', 1700000000000]]);
  for (const bad of ['soon', '-5', '1e400', '1.5']) {
    const r = await call('jobs.fleet', ctx, {}, { since: bad });
    assert.deepEqual([r.status, r.body.code], [400, 'bad_since'], bad);
  }
  const ok = await call('jobs.edits', ctx, { id: SID }, { path: '/w/a.md' });
  assert.deepEqual([ok.status, ok.body.path], [200, '/w/a.md']);
  assert.deepEqual(ctx.asked.find((a) => a[0] === 'edits'), ['edits', SID, '/w/a.md', 'string'], 'the store is given where rootKind() measures from');
  assert.deepEqual(Object.values(await call('jobs.edits', ctx, { id: SID }, {})).slice(0, 1), [400]);
  assert.deepEqual((await call('jobs.edits', ctx, { id: SID }, {})).body.code, 'path_refused');
  assert.deepEqual((await call('jobs.edits', ctx, { id: 'nope' }, { path: '/w/a.md' })).body.code, 'unknown_session');
  const refused = await call('jobs.edits', ctxFor({ edits: { why: 'secret' } }), { id: SID }, { path: '/w/id_rsa' });
  assert.deepEqual([refused.status, refused.body.code, refused.body.why], [403, 'path_refused', 'secret']);
  const off = await call('jobs.edits', ctxFor({ policy: { workspace: { enabled: false } } }), { id: SID }, { path: '/w/a.md' });
  assert.deepEqual([off.status, off.body.code], [403, 'workspace_off']);
  const { t, setLang, getLang } = await import('../../web/js/i18n.js');
  const was = getLang();
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const code of ['bad_since', 'path_refused', 'workspace_off', 'unknown_session']) assert.notEqual(t(`err.code.${code}`), `err.code.${code}`, `${lang} ${code}`);
  }
  setLang(was);
});

test('the lite detail counts the edit and write calls on all of the session\'s files: one on a file below the top fifty moves it, the list does not', async () => {
  const { liteOf } = await import('../../src/core/flow.js');
  const session = (lowEdits) => {
    const f = fake({ cwd: '/work/many' }).prompt('많이 고쳐줘').tool('Write', { file_path: '/work/many/low.txt', content: 'low\n' });
    for (let i = 0; i < 51; i += 1) for (let k = 0; k < 3; k += 1) f.tool('Write', { file_path: `/work/many/f${i}.txt`, content: `${k}\n` });
    for (let k = 0; k < lowEdits; k += 1) f.tool('Edit', { file_path: '/work/many/low.txt', old_string: 'low', new_string: `low${k}` });
    return f.end('고쳤습니다');
  };
  const [before, after] = [session(0), session(1)];
  const index = await indexOf([before, after], after.clock + MIN);
  const [a, b] = [liteOf(await index.detail(before.id)), liteOf(await index.detail(after.id))];
  assert.deepEqual([a.files.length, a.filesTotal, a.files.some((x) => x.path.endsWith('low.txt'))], [50, 52, false], 'low.txt is below the top fifty');
  assert.deepEqual([a.fileCalls, b.fileCalls], [1 + 51 * 3, 1 + 51 * 3 + 1]);
  const rows = (lite) => lite.files.map((x) => [x.path, x.edits, x.writes]);
  assert.deepEqual(rows(b), rows(a), 'the list the page compares is the same: the count is what moves');
});

test('the lite detail counts each file once: one the session read or changed and a subagent changed, one written another way, one past the fiftieth row; two files of one relative name are two', async () => {
  const { liteOf } = await import('../../src/core/flow.js');
  const said = async (f) => {
    const { files, filesTotal, filesByAgentsTotal, filesDistinct } = liteOf(await (await indexOf([f], f.clock + MIN)).detail(f.id));
    return { rows: files.length, filesTotal, filesByAgentsTotal, filesDistinct };
  };
  const change = (p) => ({ file_path: p, old_string: 'a', new_string: 'b' });
  const agent = (f, paths) => f.agent({ type: 'general-purpose', description: 'x', build: (sub) => { for (const p of paths) sub.tool('Edit', change(p)); sub.end('ok'); } });
  const R = '/work/shop';
  const both = fake({ cwd: R }).prompt('고쳐줘').tool('Edit', change(`${R}/a.js`)).tool('Read', { file_path: `${R}/b.js` }, { text: 'x' });
  assert.deepEqual(await said(agent(both, [`${R}/a.js`, `${R}/b.js`]).end('ok')), { rows: 2, filesTotal: 2, filesByAgentsTotal: 2, filesDistinct: 2 });
  // Read from the root, the subagent's edit of it from the package the session moved to; and the package's file of the same relative name.
  const moved = fake({ cwd: R }).prompt('고쳐줘').tool('Read', { file_path: `${R}/src/a.js` }, { text: 'x' });
  moved.cwd = `${R}/pkg`;
  assert.deepEqual(await said(agent(moved.say('패키지로'), ['../src/a.js', `${R}/pkg/src/a.js`]).end('ok')), { rows: 1, filesTotal: 1, filesByAgentsTotal: 2, filesDistinct: 2 });
  // Edited in both places: one row of the session's own list, and two files, as the count of changed files has them.
  const twice = fake({ cwd: R }).prompt('고쳐줘').tool('Edit', change(`${R}/src/a.js`));
  twice.cwd = `${R}/pkg`;
  assert.deepEqual(await said(twice.tool('Edit', change(`${R}/pkg/src/a.js`)).end('ok')), { rows: 1, filesTotal: 1, filesByAgentsTotal: 0, filesDistinct: 2 });
  // On a drive, one file however its case and its separators are written.
  const drive = fake({ cwd: 'C:\\work\\shop' }).prompt('고쳐줘').tool('Read', { file_path: 'C:\\work\\shop\\src\\A.js' }, { text: 'x' });
  assert.deepEqual(await said(agent(drive, ['c:/Work/Shop/src/a.js', '/c/work/shop/src/a.js']).end('ok')), { rows: 1, filesTotal: 1, filesByAgentsTotal: 1, filesDistinct: 1 });
  // The lists are cut to fifty rows each; the count is not.
  const many = fake({ cwd: R }).prompt('고쳐줘');
  const names = Array.from({ length: 60 }, (_, i) => `${R}/f${i}.js`);
  for (const p of names) many.tool('Read', { file_path: p }, { text: 'x' });
  assert.deepEqual(await said(agent(many, names).end('ok')), { rows: 50, filesTotal: 60, filesByAgentsTotal: 60, filesDistinct: 60 });
  assert.equal('filesDistinct' in liteOf({ files: [], filesByAgents: [] }), false, 'a detail that carries no such count: the page says what it can');
});

test('the lite detail\'s count of edit and write calls moves on one whose result is an error too: the edits panel of a file below the top fifty lists it (A2-3)', async () => {
  const { liteOf } = await import('../../src/core/flow.js');
  const session = (extra) => {
    const f = fake({ cwd: '/work/many' }).prompt('많이 고쳐줘').tool('Write', { file_path: '/work/many/low.txt', content: 'low\n' });
    for (let i = 0; i < 51; i += 1) for (let k = 0; k < 3; k += 1) f.tool('Write', { file_path: `/work/many/f${i}.txt`, content: `${k}\n` });
    if (extra === 'failed') f.tool('Edit', { file_path: '/work/many/low.txt', old_string: 'nope', new_string: 'x' }, { error: 'String to replace not found in file.' });
    if (extra === 'failed write') f.tool('Write', { file_path: '/work/many/new.txt', content: 'x\n' }, { error: 'EACCES: permission denied' });
    return f.end('고쳤습니다');
  };
  const [before, failed, failedNew] = [session(null), session('failed'), session('failed write')];
  const index = await indexOf([before, failed, failedNew], Math.max(failed.clock, failedNew.clock) + MIN);
  const [a, b, c] = await Promise.all([before, failed, failedNew].map(async (s) => liteOf(await index.detail(s.id))));
  // The Viewer reads the open file again when this key moves (web/js/workspace.js).
  const key = (d) => JSON.stringify([d.filesTotal ?? 0, d.fileCalls ?? 0, d.fileSettled ?? 0, (d.files ?? []).map((f) => [f.path, f.edits ?? 0, f.writes ?? 0, f.last ?? null])]);
  assert.deepEqual([a.files.some((x) => x.path.endsWith('low.txt')), b.files.some((x) => x.path.endsWith('low.txt'))], [false, false], 'low.txt is below the top fifty');
  assert.deepEqual([a.fileCalls, b.fileCalls, c.fileCalls], [1 + 51 * 3, 1 + 51 * 3 + 1, 1 + 51 * 3 + 1], 'a failed call is a call');
  assert.notEqual(key(b), key(a), 'a failed edit of an open file below the top fifty moves the key');
  assert.notEqual(key(c), key(a), 'so does a failed write of a file the session had not touched (it is not in its files)');
  const env = { home: '/nonexistent-home', tmp: '/nonexistent-tmp', state: '/nonexistent-home/.centaur', claude: '/nonexistent-home/.claude', win: false };
  const listed = await index.fileEdits(failed.id, '/work/many/low.txt', env);
  assert.deepEqual(listed.calls.map((x) => [x.tool, !!x.failed]), [['Write', false], ['Edit', true]], 'the panel lists the failed call');
});

test('the Viewer\'s key moves when an edit call is made and again when its result comes, failed, refused or done, however the two are split across scans — for an open file below the top fifty and one in it (R3-1)', async () => {
  const { liteOf } = await import('../../src/core/flow.js');
  // The Viewer reads the open file again when this key moves (web/js/workspace.js): the same parts, in the same order.
  const key = (d) => JSON.stringify([d.filesTotal ?? 0, d.fileCalls ?? 0, d.fileSettled ?? 0, (d.files ?? []).map((f) => [f.path, f.edits ?? 0, f.writes ?? 0, f.last ?? null])]);
  const f = fake({ cwd: '/work/many' }).prompt('많이 고쳐줘').tool('Write', { file_path: '/work/many/low.txt', content: 'low\n' });
  for (let i = 0; i < 51; i += 1) for (let k = 0; k < 3; k += 1) f.tool('Write', { file_path: `/work/many/f${i}.txt`, content: `${k}\n` });
  f.end('고쳤습니다').prompt('또');
  let now = f.clock + MIN;
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => now }), now: () => now, isAlive: () => true });
  await index.scan();
  const scan = async () => { now = f.clock + 1000; writeTree(root, [f]); await index.scan(); return liteOf(await index.detail(f.id)); };
  // The result of the session's last call, in a record of its own: an error (refused by the human, or failed), or done.
  const answer = ({ error = null, denied = false } = {}) => {
    const use = [...f.records].reverse().find((r) => r.message?.content?.some?.((b) => b.type === 'tool_use'));
    const id = use.message.content.find((b) => b.type === 'tool_use').id;
    f.tick(30_000);
    const r = f.base('user');
    r.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: error ?? 'The file has been updated.', is_error: error !== null }] };
    r.sourceToolAssistantUUID = use.uuid;
    if (denied) { r.toolDenialKind = 'user-rejected'; r.toolUseResult = 'User rejected tool use'; }
    f.records.push(r);
  };
  const REFUSED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
  const panel = async (file) => (await index.fileEdits(f.id, file, ENV())).calls.map((c) => (c.failed ? 'failed' : c.pending ? 'pending' : 'done')).at(-1);
  let last = liteOf(await index.detail(f.id));
  assert.equal(last.files.some((x) => x.path.endsWith('low.txt')), false, 'low.txt is below the top fifty');
  assert.equal(last.files.some((x) => /(^|\/)f7\.txt$/.test(x.path)), true, 'f7.txt is in it');
  const moved = [];
  const step = async (what, file, shown) => {
    const d = await scan();
    moved.push([what, key(d) !== key(last), await panel(file)]);
    // Each part only grows: no part can take back what another added.
    assert.ok(d.fileCalls >= last.fileCalls && (d.fileSettled ?? 0) >= (last.fileSettled ?? 0), `${what}: the parts only grow`);
    assert.equal(await panel(file), shown, what);
    last = d;
  };
  const cases = [
    ['below, refused', '/work/many/low.txt', { error: REFUSED, denied: true }, 'failed'],
    ['below, failed', '/work/many/low.txt', { error: 'String to replace not found in file.' }, 'failed'],
    ['below, done', '/work/many/low.txt', {}, 'done'],
    ['in the top fifty, done', '/work/many/f7.txt', {}, 'done'],
    ['in the top fifty, failed', '/work/many/f7.txt', { error: 'String to replace not found in file.' }, 'failed'],
  ];
  for (const [what, file, result, shown] of cases) {
    f.pending('Edit', { file_path: file, old_string: '0', new_string: 'x' });
    await step(`${what}: the call`, file, 'pending');
    answer(result);
    await step(`${what}: its result`, file, shown);
  }
  // A call and its result in one scan.
  f.tool('Edit', { file_path: '/work/many/low.txt', old_string: 'low', new_string: 'x' }, { text: 'The file has been updated.' });
  await step('below, call and result in one scan', '/work/many/low.txt', 'done');
  assert.deepEqual(moved.filter(([, m]) => !m), [], 'every call and every result moves the key');
});
