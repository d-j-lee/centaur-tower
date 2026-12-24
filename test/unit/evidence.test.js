import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, tmpDir, T0 } from '../helpers.js';
import { evidenceFor, fileKeyOf, wholePath } from '../../src/core/evidence.js';
import { turnIndex } from '../../src/core/flow.js';
import { buildStory } from '../../src/core/story.js';
import { redact } from '../../src/core/redact.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const F = '/work/shop-api/a.js';
const edit = (f) => f.tool('Edit', { file_path: F, old_string: 'a', new_string: 'b' });

test('a check whose exit status was hidden behind a pipe proves nothing either way', () => {
  const piped = edit(fake().prompt('go')).tool('Bash', { command: 'npm test 2>&1 | tail -20' }, { text: '3 failing' });
  assert.equal(evidenceFor(load(piped)).state, 'unclear');
});

test('text that merely mentions a test command is not a check', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: "cat > notes.md <<'EOF'\nnpm test\nEOF" }, { text: '' }).tool('Bash', { command: 'git commit -qm "make npm test pass"' }, { text: '' });
  assert.equal(evidenceFor(load(f)).state, 'none');
});

test('a file rewritten from the shell after a passing check makes it stale', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).tool('Bash', { command: "sed -i 's/a/b/' src/pay.js" }, { text: '' });
  const ev = evidenceFor(load(f));
  assert.deepEqual([ev.state, ev.editsAfter], ['stale', 1]);
});

test('files written outside the project (scratch notes, temp scripts) do not make a check stale', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).tool('Write', { file_path: '/tmp/scratch/notes.md', content: 'x' });
  assert.equal(evidenceFor(load(f)).state, 'verified');
  assert.equal(evidenceFor(load(fake().prompt('go').tool('Write', { file_path: '/tmp/scratch/notes.md', content: 'x' }))).state, 'na');
});

test('changes made only from the shell still count as changes', () => {
  const f = fake().prompt('go').tool('Bash', { command: "cat > src/a.js <<'EOF'\nx\nEOF" }, { text: '' });
  assert.equal(evidenceFor(load(f)).state, 'none');
});

test('no edits means verification is not applicable', () => {
  assert.equal(evidenceFor(load(fake().prompt('go').tool('Bash', { command: 'npm test' }, { text: 'ok' }))).state, 'na');
});

test('edits with no observed check are unverified', () => {
  const ev = evidenceFor(load(edit(fake().prompt('go'))));
  assert.deepEqual([ev.state, ev.editsAfter], ['none', 1]);
});

test('a passing check after the last edit verifies; an edit after it makes it stale', () => {
  const ok = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  assert.equal(evidenceFor(load(ok)).state, 'verified');
  const ev = evidenceFor(load(edit(ok)));
  assert.deepEqual([ev.state, ev.editsAfter], ['stale', 1]);
});

test('a failing latest check is failing, and a still-running one is ignored', () => {
  const failing = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' });
  assert.equal(evidenceFor(load(failing)).state, 'failing');
  const running = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).pending('Bash', { command: 'npm test' });
  assert.equal(evidenceFor(load(running)).state, 'verified');
});

test('a run carries the line its check was typed on (checkLine), from the session\'s command and from a subagent\'s run; anything else is null (FEED-1)', () => {
  const s = load(edit(fake().prompt('go')).tool('Bash', { command: "cat > N.md <<'EOF'\nnpm test\nEOF\nnpm test" }, { error: 'Exit code 1' }));
  assert.deepEqual(s.commands.map((c) => c.checkLine), [3], 'session.js records analyzeCommand\'s `line`: the check, not the heredoc line');
  const extra = { runs: [
    { ts: 1, cmd: 'x\nnpm run lint', check: 'npm run lint', category: 'lint', ok: true, masked: false, background: false, agentId: 'a1', checkLine: 1 },
    { ts: 2, cmd: 'npm run build', check: 'npm run build', category: 'build', ok: true, masked: false, background: false, agentId: 'a1', checkLine: '0' },
  ] };
  const ev = evidenceFor(s, extra);
  assert.deepEqual(ev.runs.map((r) => [r.category, r.checkLine]), [['lint', 1], ['build', null], ['test', 3]]);
  assert.equal(evidenceFor(load(edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }))).runs[0].checkLine, 0);
  const none = load(edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }));
  delete none.commands[0].checkLine;
  assert.equal(evidenceFor(none).runs[0].checkLine, null, 'a command that records none');
});

// A call denied before it ran (GROUND-TRUTH §2 "돌지 않은 호출"): the human rejected it, a PreToolUse hook (the tower's
// own gate) denied it, or auto mode blocked it. Its error result is no exit status, so it proves nothing either way.
const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
const DENIALS = {
  user: { error: REJECTED, denial: 'user-rejected' },
  hook: { error: 'PreToolUse:Bash hook error: [Centaur Tower] force-push — Overwrites history on the remote.' },
  auto: { error: 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: x', denial: 'automode-blocked' },
  headless: { error: 'Centaur Tower gate (force-push — Overwrites history on the remote.): nobody is watching the tower, so confirm here.' },
  ungranted: { error: "Claude requested permissions to use Bash, but you haven't granted it yet." },
  message: { error: '<tool_use_error>This call has not run, because a message for you came first.</tool_use_error>' },
  sleep: { error: '<tool_use_error>Blocked: sleep 45 followed by: npm test.</tool_use_error>' },
  worktree: { error: 'This agent is isolated in the worktree /w/a1, but this command changes files outside it.' },
};
const bash = (f, command, res = { text: 'ok' }) => f.tool('Bash', { command }, res);

test('a check denied before it ran proves nothing: the state stays what the checks that ran made it', () => {
  for (const [kind, denied] of Object.entries(DENIALS)) {
    // a failing test, a passing lint, then a denied re-run of the test behind a pipe: still failing, not verified by lint
    const f1 = bash(bash(bash(edit(fake().prompt('go')), 'npm test', { error: 'Exit code 1\n1 failing' }), 'npm run lint'), 'npm test 2>&1 | tail -5', denied);
    const ev1 = evidenceFor(load(f1));
    assert.deepEqual([ev1.state, ev1.checks], ['failing', { test: 'fail', lint: 'pass' }], kind);
    // a pass, an edit, then a denied test: changed after its check, not a failure
    const ev2 = evidenceFor(load(bash(edit(bash(edit(fake().prompt('go')), 'npm test')), 'npm test', denied)));
    assert.deepEqual([ev2.state, ev2.checks, ev2.editsAfter], ['stale', { test: 'pass' }, 1], kind);
    // a failure, then a denied `npm test || true`: still failing, not hidden as unclear
    assert.equal(evidenceFor(load(bash(bash(edit(fake().prompt('go')), 'npm test', { error: 'Exit code 1' }), 'npm test || true', denied))).state, 'failing', kind);
    // a denied run is listed nowhere: not in runs, not the last run
    assert.deepEqual(ev2.runs.map((r) => r.cmd), ['npm test'], kind);
  }
});

test('a test chained before a push the gate denied did not run: the passing test before it still stands', () => {
  const f = bash(bash(edit(fake().prompt('ship')), 'npm test'), 'npm test && git push --force origin main', DENIALS.hook);
  const s = load(f);
  assert.deepEqual(s.commands.map((c) => [c.category, c.denied]), [['test', false], ['test', true]], 'the fixture is a denied test');
  const ev = evidenceFor(s);
  assert.deepEqual([ev.state, ev.checks, ev.restsOn?.cmd], ['verified', { test: 'pass' }, 'npm test']);
});

test('a subagent\'s run denied before it ran proves nothing either (evidenceFor\'s extra runs)', () => {
  const s = load(bash(bash(edit(fake().prompt('go')), 'npm test', { error: 'Exit code 1' }), 'npm run lint'));
  const denied = { ts: s.lastTs + 1, cmd: 'npm test 2>&1 | tail -5', check: 'npm test', category: 'test', ok: false, masked: true, background: false, exit: 1, agentId: 'a1', denied: true };
  assert.equal(evidenceFor(s, { runs: [denied] }).state, 'failing');
  assert.equal(evidenceFor(s, { runs: [{ ...denied, denied: false }] }).state, 'verified', 'the same run that ran hides the failure: the field is what tells them apart');
});

test('a subagent\'s check denied before it ran leaves the session\'s state to the checks that ran (the index carries `denied`)', async () => {
  const sub = (cmd) => ({ type: 'general-purpose', description: 'run tests', build: (a) => (cmd ? bash(a, cmd, DENIALS.user) : a).end('done') });
  const failing = (cmd) => bash(bash(edit(fake().prompt('fix it')), 'npm test', { error: 'Exit code 1' }), 'npm run lint').agent(sub(cmd)).end('Done.');
  const passing = (cmd) => bash(edit(fake().prompt('fix it')), 'npm test').agent(sub(cmd)).end('Done.');
  const fs = [failing(null), failing('npm test 2>&1 | tail -5'), passing(null), passing('npm test')];
  const root = tmpDir('centaur-claude-');
  writeTree(root, fs);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true });
  await index.scan();
  const rows = Object.fromEntries(index.overview().sessions.map((r) => [r.id, r.evidence]));
  assert.deepEqual(fs.map((f) => rows[f.id]), ['failing', 'failing', 'verified', 'verified']);
});

test('a check whose line ends in a command whose exit 1 is not recorded as an error is no pass when no error is recorded; a recorded error is a failure', () => {
  const ENDS = ['grep x y', 'egrep x y', 'fgrep x y', 'rg x', 'find . -name x', 'diff a b', 'test -f out', '[ -f out ]', 'git diff --stat', 'git grep x'];
  const after = (cmd, res) => { const s = load(bash(edit(fake().prompt('go')), cmd, res)); return { ev: evidenceFor(s), c: s.commands.at(-1) }; };
  for (const cmd of ENDS.flatMap((end) => [`npm test && ${end}`, `set -o pipefail; npm test 2>&1 | ${end}`])) {
    const quiet = after(cmd, { text: '1 failing' });
    assert.deepEqual([quiet.ev.state, quiet.ev.checks, quiet.c.ok, quiet.c.masked, quiet.ev.unclearRun?.cmd], ['unclear', { test: 'masked' }, true, true, cmd], cmd);
    const failed = after(cmd, { error: 'Exit code 2\n1 failing' });
    assert.deepEqual([failed.ev.state, failed.ev.checks, failed.c.exit, failed.c.masked], ['failing', { test: 'fail' }, 2, false], cmd);
  }
  for (const cmd of ['npm test && echo done', 'npm test && npm run build', 'npm test && git diff && ls']) assert.equal(after(cmd, { text: 'ok' }).ev.state, 'verified', cmd);
  // A call with no result yet says nothing of itself; one denied is denied, not hidden.
  const open = load(edit(fake().prompt('go')).pending('Bash', { command: 'npm test && git diff' })).commands[0];
  assert.deepEqual([open.ok, open.masked], [null, false]);
  assert.deepEqual([after('npm test && git diff', DENIALS.user).c.denied, after('npm test && git diff', DENIALS.user).c.masked], [true, false]);
});

test('a subagent\'s check with such an end does not verify the session either', async () => {
  const f = edit(fake().prompt('fix it')).agent({ type: 'general-purpose', description: 'run tests', build: (a) => bash(a, 'npm test && git diff --stat', { text: '1 failing' }).end('done') }).end('Done.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true });
  await index.scan();
  assert.equal(index.overview().sessions[0].evidence, 'unclear');
});

test('a subagent\'s check that is in the background proves nothing, whether the call asked for it or Claude Code moved it there', async () => {
  const sub = (how) => ({ type: 'general-purpose', description: 'run tests', build: (a) => { if (how) a.background('npm test', { taskId: 'bsub00001', ...how }).shellDone('bsub00001', { exit: how.exit ?? 0 }); else bash(a, 'npm test'); a.end('done'); } });
  const fs = [null, {}, { moved: true, printed: 'ok 1 - a' }, { moved: true, exit: 1 }].map((how) => edit(fake().prompt('fix it')).agent(sub(how)).end('Done.'));
  const root = tmpDir('centaur-claude-');
  writeTree(root, fs);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true });
  await index.scan();
  const rows = Object.fromEntries(index.overview().sessions.map((r) => [r.id, r.evidence]));
  assert.deepEqual(fs.map((f) => rows[f.id]), ['verified', 'none', 'none', 'none'], 'the first ran in the foreground');
});

test('a check cut off before its end is no pass, though its result is not marked an error: the state stays what the checks that ran to the end made it', async () => {
  const cut = { text: '12 passing so far', interrupted: true };
  const alone = evidenceFor(load(bash(edit(fake().prompt('go')), 'npm test', cut)));
  assert.deepEqual([alone.state, alone.runs.length], ['none', 0]);
  assert.equal(evidenceFor(load(bash(bash(edit(fake().prompt('go')), 'npm test', { error: 'Exit code 1' }), 'npm test', cut))).state, 'failing', 'a failure before it still stands');
  assert.equal(evidenceFor(load(bash(bash(edit(fake().prompt('go')), 'npm test'), 'npm test', cut))).state, 'verified', 'so does a pass');
  assert.equal(evidenceFor(load(bash(edit(fake().prompt('go')), 'npm test', { error: 'Command was aborted', interrupted: true }))).state, 'failing', 'marked an error, it is the failure it always was');
  // The turn's row and the report's line under it say the same: no outcome for the one cut off, a failure for the one marked so.
  const checks = (res) => { const s = load(bash(edit(fake().prompt('go')), 'npm test', res).end('Done.')); return turnIndex(buildStory(s), { commands: s.commands })[0].checks; };
  assert.deepEqual([checks(cut), checks({ error: 'Command was aborted', interrupted: true }), checks({ text: '12 passing' })], [[], [{ cat: 'test', outcome: 'fail' }], [{ cat: 'test', outcome: 'pass' }]]);
  // a subagent's too: the index carries the word
  const f = edit(fake().prompt('fix it')).agent({ type: 'general-purpose', description: 'run tests', build: (a) => bash(a, 'npm test', cut).end('done') }).end('Done.');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const now = () => T0 + 10 * 60_000;
  const state = new State(tmpDir('centaur-home-'), now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true });
  await index.scan();
  assert.equal(index.overview().sessions[0].evidence, 'none');
});

test('redaction masks credentials but keeps the surrounding text readable', () => {
  const out = redact('key sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF and ghp_abcdefghijklmnopqrstuvwxyz0123456789 then API_KEY="s3cr3t-value-123" ok');
  assert.ok(!out.includes('AAAABBBBCCCC') && !out.includes('abcdefghijklmnopqrstuvwxyz') && !out.includes('s3cr3t-value-123'));
  assert.ok(out.startsWith('key ') && out.endsWith(' ok') && out.includes('API_KEY='));
  assert.equal(redact('plain text with no secrets'), 'plain text with no secrets');
});

test('redaction can also mask e-mail addresses on request', () => {
  assert.equal(redact('mail me@example.com now'), 'mail me@example.com now');
  assert.equal(redact('mail me@example.com now', { emails: true }), 'mail ‹email› now');
});

test('fileKeyOf: one key for one file — a drive written the Git Bash, Cygwin and WSL way, either case, relative; a POSIX path keeps its case', () => {
  const win = 'C:\\Repo';
  for (const p of ['C:\\Repo\\src\\A.ts', 'c:/repo/src/a.ts', '/c/Repo/src/a.ts', '/cygdrive/c/repo/src/A.ts', '/mnt/c/Repo/src/A.ts', 'src\\A.ts', 'src/lib/../a.ts']) {
    assert.equal(fileKeyOf(p, win), 'c:/repo/src/a.ts', p);
  }
  assert.equal(fileKeyOf('C:\\Repo\\A.ts'), 'c:/repo/a.ts', 'a drive path needs no directory');
  assert.equal(fileKeyOf('\\\\Host\\Share\\A.ts', win), '//host/share/a.ts', 'a share');
  for (const p of ['/c/Repo/A.ts', '/c/Repo/lib/../A.ts']) assert.equal(fileKeyOf(p, '/work'), '/c/Repo/A.ts', `from a POSIX directory "/c" is a folder: ${p}`);
  assert.equal(fileKeyOf('/work/Shop/A.js', '/work/Shop'), '/work/Shop/A.js');
  assert.notEqual(fileKeyOf('/work/Shop/a.js', '/work/Shop'), fileKeyOf('/work/Shop/A.js', '/work/Shop'));
  assert.equal(fileKeyOf('src/a.js', '/work/shop/'), '/work/shop/src/a.js');
  assert.equal(fileKeyOf('src/a.js'), 'src/a.js', 'no directory known: as written');
  for (const p of ['', null, undefined, 7, {}]) assert.equal(fileKeyOf(p, win), null);
});

test('wholePath: the path a key is made of, its case as written; a share keeps both its slashes where dots and empty segments are resolved', () => {
  assert.equal(wholePath('/c/Repo/src/../A.ts', 'C:\\Repo'), 'c:/Repo/A.ts');
  assert.equal(wholePath('..\\B\\A.ts', '\\\\Host\\Share\\Repo'), '//Host/Share/B/A.ts');
  assert.equal(wholePath('/work//shop/./A.js'), '/work/shop/A.js');
  assert.equal(wholePath('//work/shop/A.js', '/work/shop'), '/work/shop/A.js', 'from a POSIX directory "//" is the root');
  assert.equal(wholePath('A.js', '/'), '/A.js');
  assert.equal(wholePath(''), null);
});

test('wholePath: a share is its server and its name, which ".." does not climb past; its long form is the share, and a drive\'s is the drive; another device path keeps its head', () => {
  for (const [p, whole] of [
    ['\\\\Host\\Share\\..\\..\\Other\\x\\A.ts', '//Host/Share/Other/x/A.ts'], ['\\\\Host\\Share\\a\\..\\..\\A.ts', '//Host/Share/A.ts'], ['\\\\Host\\Share', '//Host/Share'],
    ['\\\\?\\UNC\\Host\\Share\\a\\..\\A.ts', '//Host/Share/A.ts'], ['\\\\.\\unc\\Host\\Share\\A.ts', '//Host/Share/A.ts'],
    ['\\\\?\\C:\\Repo\\a\\..\\A.ts', 'C:/Repo/A.ts'], ['\\\\.\\C:\\Repo\\A.ts', 'C:/Repo/A.ts'],
    ['\\\\.\\pipe\\x', '//./pipe/x'], ['\\\\?\\GLOBALROOT\\Device\\x', '//?/GLOBALROOT/Device/x'],
  ]) for (const cwd of [null, 'C:\\Repo', '\\\\Host\\Share\\Repo']) assert.equal(wholePath(p, cwd), whole, `${p} from ${cwd}`);
  assert.equal(wholePath('..\\..\\..\\..\\A.ts', '\\\\Host\\Share\\Repo\\src'), '//Host/Share/A.ts', 'a relative path does not climb past it either');
});

test('wholePath: a path under a home directory is one whatever directory it was written from, and is left as it is written', () => {
  for (const cwd of ['/work', 'C:\\Repo', '\\\\Host\\Share', null]) {
    for (const [p, whole] of [['~/x.md', '~/x.md'], ['~user/x.md', '~user/x.md'], ['~/a/../x.md', '~/x.md'], ['~\\x.md', '~/x.md']]) assert.equal(wholePath(p, cwd), whole, `${p} from ${cwd}`);
  }
  assert.equal(wholePath('./~x', '/work'), '/work/~x', 'a name in this directory that begins with "~"');
  assert.equal(wholePath('a/~x', '/work'), '/work/a/~x');
  assert.deepEqual([fileKeyOf('~/A.md', '/work'), fileKeyOf('~/A.md', 'C:\\Repo'), fileKeyOf('~/A.md')], ['~/A.md', '~/a.md', '~/A.md'], 'its case counts as it does where the session stood');
});
