// Ninth verification round — the evidence reader. One transcript is read in the order it was written,
// whatever its clock says; only different transcripts are put in order by their clocks. Commands that write
// project files from the shell count as changes, as an Edit does; a build tool told to show, list or pretend checks nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const MIN = 60_000;

const F = '/work/shop-api/src/pay.js';
const edit = (f, to = 'b') => f.tool('Edit', { file_path: F, old_string: 'a', new_string: to });
const bash = (f, command, res = { text: 'ok' }) => f.tool('Bash', { command }, res);
const FAIL = { error: 'Exit code 1' };

test('E1: an edit written after a passing check is after it, however far the clock stepped back between them', () => {
  for (const back of [0, 300, 1199, 1201, 2100, 30_000, 3_600_000]) {
    const f = bash(edit(fake().prompt('go')), 'npm test');
    f.tick(-back);
    const ev = evidenceFor(load(edit(f, 'c')));
    assert.deepEqual([ev.state, ev.editsAfter, ev.passed], ['stale', 1, []], `the clock stepped back ${back} ms`);
  }
  // … and a check written after an edit is after it, the clock stepped back or not.
  for (const back of [0, 1201, 3_600_000]) {
    const f = edit(fake().prompt('go'));
    f.tick(-back);
    assert.equal(evidenceFor(load(bash(f, 'npm test'))).state, 'verified', `the clock stepped back ${back} ms`);
  }
});

test('E1: the latest run of a category is the one written last in the transcript', () => {
  // pass, then fail — the clock stepped back between them: the failure is the latest
  const f = bash(edit(fake().prompt('go')), 'npm test');
  f.tick(-5000);
  assert.deepEqual([evidenceFor(load(bash(f, 'npm test', FAIL))).state, evidenceFor(load(bash(f, 'npm test', FAIL))).checks], ['failing', { test: 'fail' }]);
  // fail, then pass: the pass is the latest
  const g = bash(edit(fake().prompt('go')), 'npm test', FAIL);
  g.tick(-5000);
  assert.equal(evidenceFor(load(bash(g, 'npm test'))).state, 'verified');
});

test('E1: one transcript by its lines, different transcripts by their clocks', () => {
  const model = (changes, runs) => ({
    changes: changes.map(([l, t]) => ({ l, t })), changeLines: changes.map(([l]) => l),
    commands: runs.map(([line, ts, ok = true]) => ({ line, ts, cmd: 'npm test', category: 'test', ok, masked: false, background: false, exit: ok ? 0 : 1, ms: 1 })),
  });
  const sub = (ts, ok, agentId) => ({ ts, cmd: 'npm test', category: 'test', ok, masked: false, background: false, exit: ok ? 0 : 1, ms: 5, ...(agentId ? { agentId } : {}) });
  const state = (changes, runs, extra) => evidenceFor(model(changes, runs), extra).state;
  // own changes [line, time] · own runs [line, time, ok] · subagents' work · expected · why
  const table = [
    [[[1, 100]], [[2, 200]], null, 'verified', 'in order on both counts'],
    [[[3, 300]], [[2, 200]], null, 'stale', 'in order on both counts'],
    [[[9, 100]], [[2, 200]], null, 'stale', 'the edit is written after the check: its earlier stamp is a clock that stepped back'],
    [[[1, 300]], [[2, 200]], null, 'verified', 'the edit is written before the check'],
    [[[1, 100], [4, 50]], [[2, 200], [3, 300]], null, 'stale', 'the last edit is written after both runs'],
    [[[1, 100]], [[2, 300, false], [3, 200, true]], null, 'verified', 'the pass is written after the failure'],
    [[[1, 100]], [[2, 300, true], [3, 200, false]], null, 'failing', 'the failure is written after the pass'],
    [[[2, 200]], [[2, 200]], null, 'verified', 'one command that changes files and then checks them'],
    [[[1, null]], [[2, null]], null, 'verified', 'no clocks at all'],
    [[[3, null]], [[2, 200]], null, 'stale'],
    // Across transcripts there are no lines to compare: the clocks decide, and what they cannot tell is not proven.
    [[[1, 100]], [[2, 200]], { changes: [150] }, 'verified'],
    [[[1, 100]], [[2, 200]], { changes: [200] }, 'stale'],
    [[[1, 100]], [[2, 200]], { changes: [250] }, 'stale'],
    [[[1, 100]], [[2, 200]], { runs: [sub(300, false)] }, 'failing'],
    [[[1, 100]], [[2, 300]], { runs: [sub(200, false)] }, 'verified', 'the subagent failed before the session passed'],
    // A subagent's transcript keeps its own order too: its later failure stamped earlier is still its latest run.
    [[[1, 100]], [[2, 200]], { runs: [sub(500, true, 'a1'), sub(400, false, 'a1')] }, 'failing', 'one subagent: pass, then fail'],
    [[[1, 100]], [[2, 200]], { runs: [sub(500, false, 'a1'), sub(400, true, 'a1')] }, 'verified', 'one subagent: fail, then pass'],
    // Two subagents are two transcripts: their clocks interleave them.
    [[[1, 100]], [[2, 200]], { runs: [sub(500, true, 'a1'), sub(400, false, 'a2')] }, 'verified', 'the pass is the later by the clocks'],
    [[[1, 100]], [[2, 200]], { runs: [sub(500, false, 'a1'), sub(400, true, 'a2')] }, 'failing', 'the failure is the later by the clocks'],
    // A subagent's run without a clock follows the one before it in its transcript; alone, it cannot be the latest.
    [[[1, 100]], [[2, 200]], { runs: [sub(500, true, 'a1'), sub(null, false, 'a1')] }, 'failing'],
    [[[1, 100]], [[2, 200]], { runs: [sub(null, false, 'a1')] }, 'verified'],
  ];
  for (const [changes, runs, extra, want, why = ''] of table) {
    assert.equal(state(changes, runs, extra), want, `${JSON.stringify([changes, runs, extra])} ${why}`);
  }
});

test('E1: through the index, a subagent that fails after it passed — its clock stepped back — is failing', async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const f = fake().prompt('fix it');
  bash(edit(f), 'npm test').agent({ type: 'general-purpose', description: 'retest', build: (sub) => { bash(sub, 'npm test'); sub.tick(-5000); return bash(sub, 'npm test', FAIL).end('1 failing'); } }).end('Done.');
  const g = fake().prompt('fix it');
  bash(edit(g), 'npm test');
  g.tick(-5000);
  edit(g, 'c').end('Done.');
  writeTree(root, [f, g]);
  const now = () => T0 + 10 * MIN;
  const state = new State(home, now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true });
  await index.scan();
  const rows = Object.fromEntries(index.overview().sessions.map((r) => [r.id, r.evidence]));
  assert.deepEqual([rows[f.id], rows[g.id]], ['failing', 'stale']);
});

test('E2: a shell command that writes a project file after a passing check makes it stale; one that only reads or pretends does not', () => {
  const after = (cmd) => evidenceFor(load(bash(bash(edit(fake().prompt('go')), 'npm test'), cmd, { text: '' }))).state;
  for (const cmd of ['rsync -a ../other/src/ ./src/', 'rsync -avz --delete vendor/ lib/', 'rsync -e ssh host:/srv/src/ src/', 'rsync -a --remove-source-files src/old/ /tmp/attic/',
    'dd if=/tmp/a of=src/pay.js', 'dd if=/dev/zero of=data.bin bs=1k count=1', 'install -m 644 /tmp/a src/pay.js', 'install -t bin /tmp/tool', 'install -Dm755 /tmp/a bin/a',
    "ed -s src/pay.js <<< $'1d\\nw'", 'ed src/pay.js < /tmp/script.ed', "ex -s src/pay.js <<< 'wq'", "vi -s /tmp/edit.vim src/pay.js", "vim -es -c '%s/a/b/' -c wq src/pay.js",
    'sponge src/pay.js < /tmp/a', 'sort -u src/list.txt | sponge src/list.txt',
    'npm version patch', 'npm version 2.0.0 --no-git-tag-version', 'npm version patch --dry-run', 'pnpm version minor', 'yarn version --new-version 1.2.3', 'yarn version patch',
    'make -t test']) {
    assert.equal(after(cmd), 'stale', cmd);
  }
  for (const cmd of ['rsync -n -a ../other/src/ ./src/', 'rsync -av --dry-run vendor/ lib/', 'rsync --list-only host:/srv/', 'rsync -a src/ /tmp/backup/', 'rsync -a src/ deploy@host:/srv/app/', 'rsync src/',
    'dd if=src/pay.js of=/dev/null', 'dd if=src/pay.js bs=1k count=1', 'install -m 644 src/a /tmp/x/a', 'install -d build/out', 'install --help', 'ed --version', 'vim --version',
    'sponge < src/pay.js', 'sponge /tmp/out.txt < src/pay.js', 'npm version', 'npm version --json', 'yarn version check']) {
    assert.equal(after(cmd), 'verified', cmd);
  }
});

test('E3: a build tool told to show, list or pretend proves nothing', () => {
  const checked = (cmd) => evidenceFor(load(bash(edit(fake().prompt('go')), cmd))).state;
  for (const cmd of ['./gradlew test -m', 'gradle test -m', 'gradle -m test', 'gradle -qm test', './gradlew test -mq', 'gradle -v test', 'gradle --status test', 'gradle --stop test',
    'mvn -v test', 'mvn -version test', 'mvn -help test', 'make -t test', 'make --touch test', 'make -kt test', 'go test -c ./...', 'go test -n ./...', 'go build -n ./...',
    'dotnet test -t', 'swift test list', 'swift test -l', 'bazel test --nobuild //...', 'bazel test --check_up_to_date //...']) {
    assert.equal(checked(cmd), 'none', cmd);
  }
  for (const cmd of ['./gradlew test', 'gradle -q test', 'gradle -Dm=1 test', 'gradle -Pmode=x test', 'gradle test -x lint', 'mvn -q test', 'mvn -V test', 'make test', 'make -k test', 'go test ./...', 'go test -cover ./...',
    'dotnet test', 'swift test', 'bazel test //...']) {
    assert.equal(checked(cmd), 'verified', cmd);
  }
});
