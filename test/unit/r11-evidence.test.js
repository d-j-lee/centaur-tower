// Eleventh verification round — the evidence reader. A check that really ran and failed is never read as no check, so an
// earlier pass cannot stand behind it: gradle's check keeps its test task unless `test` itself is left out, and an
// exclusion of one project's task leaves the others'; MAKEFLAGS counts only where the make call reads it; golangci-lint's
// format check is a lint run. A check started in another directory (env -C, sudo -D) ran elsewhere; a trap that can exit
// hides the status; and a file a command changes after its own check makes that check stale.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, growth, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import * as shell from '../../src/core/shell.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

const F = '/work/shop-api/src/pay.js';
const CWD = '/work/app';
const FAIL = { error: 'Exit code 1' };
const edit = (f, to = 'b') => f.tool('Edit', { file_path: F, old_string: 'a', new_string: to });
const bash = (f, command, res = { text: 'ok' }) => f.tool('Bash', { command }, res);
const ps = (f, command, res = { text: 'ok' }) => f.tool('PowerShell', { command }, res);
/** An edit, then each [command, result] in turn: the state the session reads. */
const steps = (...runs) => evidenceFor(load(runs.reduce((f, [cmd, res]) => bash(f, cmd, res), edit(fake().prompt('go'))))).state;
const { analyzeCommand } = shell;
const read = (cmd, opts) => analyzeCommand(cmd, CWD, opts);

test('V5–V7, V15: a gradle run that ran a check and failed is failing, whatever it left out; one that ran none proves nothing', () => {
  // Measured with Gradle 8.14.3 (single-project build: check depends on test, integrationTest, checkstyleTest, … and checkstyleMain).
  for (const cmd of ['gradle check -x integrationTest', 'gradle check -x checkstyleTest', 'gradle check -x pmdTest', 'gradle check -x spotbugsTest', 'gradle check -x functionalTest', 'gradle check -x e2eTest',
    'gradle check -x connectedAndroidTest', './gradlew check -x test', 'gradle test -x :lib:test', 'gradle :app:test -x :lib:test', 'gradle cleanTest test']) {
    assert.equal(steps(['npm test', {}], [cmd, FAIL]), 'failing', cmd);
    assert.equal(steps(['./gradlew build -x test', {}], [cmd, FAIL]), 'failing', cmd);
  }
  // … and one that ran no check, failing or passing, leaves the state to the checks that did run
  for (const cmd of ['gradle :lib:test -x :lib:test', 'gradle test -x test', 'gradle test -x :test', 'gradle test -x=:test', 'gradle cleanTest', 'gradle :lib:test -x :l:te']) {
    assert.equal(steps([cmd, {}]), 'none', cmd);
    assert.equal(steps(['npm test', {}], [cmd, FAIL]), 'verified', cmd);
  }
});

test('V8, V9: a make check is read whatever the line does with MAKEFLAGS after it, beside it or in another shell', () => {
  for (const cmd of ['make test && export MAKEFLAGS=n', 'unset MAKEFLAGS; make test', 'echo $MAKEFLAGS; make test', 'MAKEFLAGS="-j$(nproc)" make test', '(export MAKEFLAGS=t); make test']) {
    assert.equal(steps(['make test', {}], [cmd, FAIL]), 'failing', cmd);
    assert.equal(steps([cmd, {}]), 'verified', cmd);
  }
  // … a check whose status a later command hides is masked: it proves nothing either way, and no earlier pass stands behind it
  for (const cmd of ['make test; unset MAKEFLAGS', 'make test; echo $MAKEFLAGS; npm test']) {
    assert.equal(steps(['make test', {}], [cmd, FAIL]), 'unclear', cmd);
    assert.equal(steps([cmd, {}]), 'unclear', cmd);
  }
  // round 10's readings stay: a definition the call reads stops the check
  // (make -t touches its targets: a change after the pass)
  for (const [cmd, behind] of [['export MAKEFLAGS=t; make test', 'stale'], ['MAKEFLAGS=n make test', 'verified'], ['make test MAKEFLAGS=q', 'verified'], ["MAKEFLAGS=t bash -c 'make test'", 'stale']]) {
    assert.equal(steps([cmd, {}]), 'none', cmd);
    assert.equal(steps(['make test', {}], [cmd, FAIL]), behind, cmd);
  }
  // PowerShell sets the environment of the session: what it says before make, make reads
  assert.equal(read('$env:MAKEFLAGS = "t"; make test', { shell: 'powershell' }).category, 'other');
  assert.equal(read("$env:MAKEFLAGS = '-j4'; make test", { shell: 'powershell' }).category, 'test');
  assert.equal(read('make test; $env:MAKEFLAGS = "n"', { shell: 'powershell' }).category, 'test');
  assert.equal(read('$env:MAKEFLAGS = $flags; make test', { shell: 'powershell' }).category, 'other');
  assert.equal(read('echo $env:MAKEFLAGS; make test', { shell: 'powershell' }).category, 'test');
});

test('V10: golangci-lint fmt told to show a diff is a format check, and its failure counts', () => {
  // measured with golangci-lint 2.5.0: exit 1 on a misformatted file, which it leaves as it was
  for (const cmd of ['golangci-lint fmt --diff', 'golangci-lint fmt -d', 'golangci-lint fmt --diff-colored']) {
    assert.equal(steps(['npm test', {}], [cmd, FAIL]), 'failing', cmd);
    assert.equal(steps([cmd, {}]), 'verified', cmd);
  }
  assert.equal(steps(['npm test', {}], ['golangci-lint fmt', {}]), 'stale', 'without a diff it rewrites the files');
});

test('V11: a check env -C or sudo -D starts in another directory ran there, as after `cd <dir> &&`', () => {
  const away = (cmd) => read(cmd).elsewhere;
  for (const cmd of ['env -C ../other - python3 -m pytest -q', 'env -C ../other npm test', 'env --chdir=../other npm test', 'env --chdir ../other npm test', 'env -C../other npm test', 'env -iC ../other npm test',
    'env -u CI -C ../other npm test', 'env -C ../other -- npm test', 'env --ch=../other npm test', 'CI=1 env -C /work/other npm test', 'nohup env -C ../other npm test', '/usr/bin/env -C ../other npm test',
    'sudo -D /work/other npm test', 'sudo --chdir=/work/other npm test', 'sudo -u deploy -D /work/other npm test', 'sudo -D/work/other npm test', 'sudo env -C ../other npm test', 'env -C /work npm --prefix other test',
    'cd src && env -C ../../other npm test', 'env -C sub make -C ../../other test']) {
    assert.equal(away(cmd), true, cmd);
  }
  for (const cmd of ['env -C . npm test', 'env -C sub npm test', 'env -C /work/app/sub npm test', 'cd /tmp && env -C /work/app npm test', 'env -C $DIR npm test', 'sudo -D /work/app npm test', 'env -C ../other true; npm test',
    'env CI=1 npm test', 'env -C ../other make -C /work/app test', 'cd ../other && env -C /work/app npm test']) {
    assert.equal(away(cmd), false, cmd);
  }
  assert.equal(analyzeCommand('env -C ../other npm test').elsewhere, false, 'without a session directory nothing is known to be outside it');
  // A line ran elsewhere only when every check of its category did: one that ran here may have set its status.
  for (const [cmd, want] of Object.entries({ 'make -C ../other test && npm test': false, 'env -C ../other npm test && npm test': false, 'cd ../other && npm test; cd /work/app && npm test': false,
    'make -C ../other test && make -C ../x test': true, 'make -C ../other test && env -C ../other npm test': true, 'make -C ../other test && npm run lint': true, 'make -C /tmp/x test; export MAKEFLAGS=t; npm test': false })) {
    assert.equal(away(cmd), want, cmd);
  }
  assert.equal(steps(['npm test', {}], ['make -C /tmp/x test && npm test', FAIL]), 'failing');
  // … and through the session reader: it decides nothing, and its failure does not undo an earlier pass here
  const ev = evidenceFor(load(bash(edit(fake().prompt('go')), 'env -C ../other - python3 -m pytest -q')));
  assert.deepEqual([ev.state, ev.runs.map((run) => run.elsewhere)], ['none', [true]]);
  assert.equal(steps(['npm test', {}], ['env -C ../other npm test', FAIL]), 'verified');
  // the directory env -C names is where what it runs writes: judged there
  for (const [cmd, want] of Object.entries({ 'cd /tmp && env -C /work/app sed -i s/a/b/ x.js': true, 'env -C /tmp sed -i s/a/b/ x.js': false, "cd /tmp && env -C /work/app sh -c 'echo hi > a.js'": true, "env -C /tmp sh -c 'echo hi > a.js'": false })) {
    assert.equal(read(cmd).mutating, want, cmd);
  }
});

test('V12: in PowerShell a filter is a function: calling it runs its body, and a check after a call that left the tree ran elsewhere', () => {
  const PS = { shell: 'powershell' };
  const away = (cmd) => analyzeCommand(cmd, 'C:\\work\\app', PS).elsewhere;
  for (const cmd of ['filter F\n{ cd C:\\x }\nF\nnpm test', 'filter F { cd C:\\x }\nF\nnpm test', 'function F\n{ cd C:\\x }\nF\nnpm test', 'function F { cd C:\\x }; F; npm test', 'filter global:F { cd C:\\x }; F; npm test']) {
    assert.equal(away(cmd), true, cmd);
  }
  for (const cmd of ['filter F\n{ cd C:\\x }\nnpm test', 'filter F { cd C:\\x }; npm test', 'function F { cd C:\\work\\app\\sub }; F; npm test', 'filter F { cd C:\\x }; if ($a) { F }; npm test', 'filter F { cd C:\\x }; F; cd C:\\work\\app; npm test']) {
    assert.equal(away(cmd), false, cmd);
  }
  // … and POSIX functions the same way
  for (const [cmd, want] of Object.entries({ 'f() { cd /tmp/other; }; f; npm test': true, 'f() { cd /tmp/other; }; npm test': false, 'f() { cd /tmp/other; }; f && npm test': true, 'f() { cd /tmp/other; }; f || true; npm test': false,
    'f() { cd /tmp/other; }; (f); npm test': false, 'cd /work/app; f() { cd /tmp/other; }; f; cd /work/app; npm test': false, 'f () { cd /tmp/other; }; npm test': false,
    'f() ( cd /tmp/other ); f; npm test': false })) {
    assert.equal(read(cmd).elsewhere, want, cmd);
  }
  // a definition calls nothing, however it is spelled; a function that was not called still leaves the line read both ways
  for (const cmd of ['f () { cd /tmp; }\nls | tee x', 'f ( ) { cd /tmp; }; ls | tee x', 'f() { cd /tmp; }; ls | tee x']) assert.equal(read(cmd).mutating, true, cmd);
  assert.equal(read('f() { cd /tmp; }; f; rm -rf build').mutating, false, 'called, it went to /tmp: build there is scratch');
  const ev = evidenceFor(load(ps(edit(fake().prompt('go')), 'filter F\n{ cd C:\\x }\nF\nnpm test')));
  assert.equal(ev.runs.length, 1);
});

test('V13: a trap handler that can exit replaces the line\'s exit status: the check before it is masked', () => {
  const masked = (cmd) => read(cmd).masked;
  // measured with bash 5.2.21: `trap 'exit 0' EXIT; pytest -q` exits 0 when pytest fails
  for (const cmd of ["trap 'exit 0' EXIT; pytest -q", "trap 'exit 0' ERR; npm test", 'trap "exit 0" 0; npm test', "trap 'cleanup' EXIT; npm test", "cleanup() { rm -f x; exit 0; }; trap cleanup EXIT; npm test", "function cleanup { exit 0; }; trap cleanup EXIT; npm test",
    "trap 'eval \"$ON_EXIT\"' EXIT; npm test", "trap 'rm -f /tmp/x; exit 0' EXIT; npm test", "trap -- 'exit 0' EXIT; npm test", "trap 'rm -f x; exit $?' EXIT; npm test", "trap 'exec true' EXIT; npm test", "trap 'source ./after.sh' EXIT; npm test",
    "trap 'exit 0' DEBUG; npm test", "trap 'exit 0' INT TERM EXIT; npm test", "set -e; trap 'exit 0' ERR; npm test && echo ok", "trap 'return 0' RETURN; npm test", "builtin trap 'exit 0' EXIT; npm test",
    "(trap 'exit 0' EXIT; npm test)", "trap 'rc=$?; rm -f x; rc=0; exit 1' EXIT; npm test", "trap 'rc=$?; rc=0; exit $rc' EXIT; npm test", "trap 'logout' EXIT; npm test", "trap '. ./x.sh' EXIT; npm test"]) {
    assert.equal(masked(cmd), true, cmd);
  }
  for (const cmd of ["trap 'rm -f /tmp/x' EXIT; npm test", "trap 'rm -rf \"$tmp\"' EXIT; npm test", "trap 'kill $pid' EXIT; npm test", "trap 'docker rm -f db' EXIT; npm test", "trap - EXIT; npm test", "trap '' INT; npm test",
    "trap -p; npm test", 'trap; npm test', "trap 'echo done' EXIT; npm test", "trap 'popd' EXIT; npm test", "trap '/usr/local/bin/cleanup' EXIT; npm test", "trap 'bash -c \"exit 0\"' EXIT; npm test", "npm test && trap 'exit 0' EXIT",
    "trap 'rm -f /tmp/x' EXIT; trap 'echo hi' ERR; npm test", "echo \"trap 'exit 0' EXIT\"; npm test",
    // a handler that is a function of the line is read through its body (measured with bash 5.2.21: `cleanup() { rm -f /tmp/x; }; trap cleanup EXIT; false` exits 1)
    "cleanup() { rm -f x; }; trap cleanup EXIT; npm test", "cleanup() { rm -rf \"$tmp\"; echo done >&2; }; trap cleanup EXIT; npm test", "trap cleanup EXIT; cleanup() { rm -f x; }; npm test",
    // a bare exit, `exit $?` first and `exit $rc` after `rc=$?` keep the status the shell had (measured: each exits 1 after `false`)
    "trap 'rm -f /tmp/x; exit' EXIT; npm test", "trap 'exit $?' EXIT; npm test", "trap 'rc=$?; rm -f x; exit $rc' EXIT; npm test", "trap 'rc=\"$?\"; rm -f x; exit \"${rc}\"' EXIT; npm test"]) {
    assert.equal(masked(cmd), false, cmd);
  }
  // … so a failure it hid is no pass
  assert.equal(steps(["trap 'exit 0' EXIT; pytest -q", {}]), 'unclear');
  assert.equal(steps(["trap 'rm -f /tmp/x' EXIT; pytest -q", {}]), 'verified');
});

test('V14: a file a command changes after its own check makes that check stale; one it changes before stays checked', () => {
  const after = (cmd, opts) => shell.changedAfter?.(read(cmd, opts));
  for (const cmd of ['npm test && sed -i s/a/b/ src/x.js', 'npm test; prettier --write .', 'npm test && npm run format', 'npm test && npx prettier --write .', 'go test ./... && gofmt -w .', 'npm test && git stash',
    'npm test && npm install left-pad', 'npm test || sed -i s/a/b/ src/x.js', 'npm test && echo x > src/x.js', 'npm test && bash -c "sed -i s/a/b/ src/x.js"', 'npm test && echo $(sed -i s/a/b/ src/x.js)', 'npm test; sed -i s/a/b/ src/x.js &',
    'npm test && npm run lint -- --fix', 'npm run lint && npm test && sed -i s/a/b/ src/x.js', 'npm test && sed -i s/a/b/ src/x.js && npm run lint', 'f() { sed -i s/a/b/ src/x.js; }; npm test; f',
    'set -o pipefail; npm test | tee out.log; sed -i s/a/b/ src/x.js', 'npm test\nprettier --write .']) {
    assert.equal(after(cmd), true, cmd);
  }
  for (const cmd of ['sed -i s/a/b/ src/x.js && npm test', 'prettier --write . && npm test', 'npm run format && npm test', 'npm test && sed -i s/a/b/ src/x.js && npm test', 'npm test > test.log 2>&1', 'set -o pipefail; npm test | tee out.log',
    'npm test && sed -i s/a/b/ /tmp/x.js', 'npm test && git commit -am x', 'npm test && echo ok', 'sed -i s/a/b/ src/x.js', 'npm test', 'npm test $(sed -i s/a/b/ src/x.js)', 'ls && sed -i s/a/b/ src/x.js',
    'npm test && cat src/x.js', 'npm test; cd /tmp && rm -rf build']) {
    assert.equal(after(cmd), false, cmd);
  }
  assert.equal(after('npm test; Set-Content src\\x.js 1', { shell: 'powershell' }), true);
  // through the session reader
  for (const cmd of ['npm test && sed -i s/a/b/ src/x.js', 'npm test; prettier --write .', 'npm test && npm run format']) assert.equal(steps([cmd, {}]), 'stale', cmd);
  for (const cmd of ['sed -i s/a/b/ src/x.js && npm test', 'npx prettier --write . && npm test', 'npm test && sed -i s/a/b/ src/x.js && npm test']) assert.equal(steps([cmd, {}]), 'verified', cmd);
  // a later check stands after it again, and a failing run is still failing
  assert.equal(steps(['npm test && sed -i s/a/b/ src/x.js', {}], ['npm test', {}]), 'verified');
  assert.equal(steps(['npm test && sed -i s/a/b/ src/x.js', FAIL]), 'failing');
  // the change keeps its own command's place in the transcript: a check issued after it is after it
  const s = load(bash(bash(edit(fake().prompt('go')), 'npm test && sed -i s/a/b/ src/x.js'), 'npm run lint'));
  assert.deepEqual([evidenceFor(s).state, evidenceFor(s).passed], ['verified', ['lint']]);
  assert.ok(s.changes.at(-1).l > s.commands[0].line && s.changes.at(-1).l < s.commands[1].line, JSON.stringify(s.changes));
});

test('V14: a subagent\'s command that changes files after its own check leaves it stale, placed by its clock', async () => {
  const MIN = 60_000;
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const f = fake().prompt('fix it');
  edit(f).agent({ type: 'general-purpose', description: 'check and format', build: (sub) => bash(sub, 'npm test && npm run format', { text: 'ok', ms: 30_000 }).end('done') }).end('Done.');
  const g = fake().prompt('fix it');
  edit(g).agent({ type: 'general-purpose', description: 'format and check', build: (sub) => bash(sub, 'npm run format && npm test', { text: 'ok', ms: 30_000 }).end('done') }).end('Done.');
  writeTree(root, [f, g]);
  const now = () => T0 + 10 * MIN;
  const state = new State(home, now);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: now }), now, isAlive: () => true });
  await index.scan();
  const rows = Object.fromEntries(index.overview().sessions.map((r) => [r.id, r.evidence]));
  assert.deepEqual([rows[f.id], rows[g.id]], ['stale', 'verified']);
});

test('round 11: every new reading stays linear on long lines of its shape', () => {
  const n4 = (n, k) => Math.floor(n / k);
  const shapes = (n) => ({
    // MAKEFLAGS read in run order, shell by shell
    shells: [`${'(export MAKEFLAGS=t; make -C /tmp/x x); '.repeat(n4(n, 41))}make test`, 'test'],
    handed: [`${"bash -c 'export MAKEFLAGS=t'; ".repeat(n4(n, 31))}make test`, 'test'],
    defs: [`${'export MAKEFLAGS=-k; unset MAKEFLAGS; echo $MAKEFLAGS; '.repeat(n4(n, 55))}make test`, 'test'],
    makes: [`export MAKEFLAGS=t; ${'make test; '.repeat(n4(n, 11))}`, 'other'],
    value: [`MAKEFLAGS="${'-j$(nproc) '.repeat(n4(n, 11))}" make test`, 'test'],
    nested: [`MAKEFLAGS="${'$('.repeat(n4(n, 4))}${')'.repeat(n4(n, 4))}" make test`, 'test'],
    replaces: [`${'export MAKEFLAGS=n; MAKEFLAGS=-k make test; env -u MAKEFLAGS make x; '.repeat(n4(n, 70))}make test`, 'test'],
    elsewhere: [`${'make -C ../o test && '.repeat(n4(n, 21))}npm test`, 'test'],
    // gradle exclusions with project paths
    paths: [`gradle ${':a'.repeat(n4(n, 4))}:test -x ${':a'.repeat(n4(n, 4))}:test`, 'other'],
    // (beyond 4,096 comparisons every check is taken as left out, as in round 10)
    projects: [`gradle ${Array.from({ length: n4(n, 24) }, (_, i) => `:p${i}:test`).join(' ')} ${Array.from({ length: n4(n, 24) }, (_, i) => `-x :q${i}:test`).join(' ')}`, 'other'],
    cleans: [`gradle ${'cleanTest '.repeat(n4(n, 10))}`, 'other'],
    // env -C, sudo -D and function calls that move a check
    chdirs: [`env ${'-C a '.repeat(n4(n, 6))}npm test`, 'test'],
    sudo: [`sudo ${'-D /tmp/a '.repeat(n4(n, 10))}npm test`, 'test'],
    calls: [`${'f() { cd /tmp/x; }; f; '.repeat(n4(n, 23))}npm test`, 'test'],
    // trap handlers
    traps: [`${"trap 'rm -f /tmp/x' EXIT; ".repeat(n4(n, 26))}npm test`, 'test'],
    handler: [`trap '${'rm -f /tmp/x; '.repeat(n4(n, 14))}exit 0' EXIT; npm test`, 'test'],
    // writers after the check
    writers: [`npm test && ${'sed -i s/a/b/ /tmp/x; '.repeat(n4(n, 22))}sed -i s/a/b/ src/x.js`, 'test'],
    checks: [`${'npm test && sed -i s/a/b/ src/x.js; '.repeat(n4(n, 36))}npm test`, 'test'],
    pipes: [`set -o pipefail; npm test${' | tee /tmp/x'.repeat(n4(n, 13))}; sed -i s/a/b/ src/x.js`, 'test'],
  });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [command, want]] of Object.entries(large)) {
    assert.equal(read(command).category, want, name);
    const took = growth(command, small[name][0], (c) => analyzeCommand(c, CWD));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
  // … and through the session reader, a long line whose writer stands after its check
  const line = (k) => `npm test && ${'sed -i s/a/b/ /tmp/x; '.repeat(k)}sed -i s/a/b/ src/x.js`;
  const session = (cmd) => load(bash(edit(fake().prompt('go')), cmd));
  assert.equal(evidenceFor(session(line(9_000))).state, 'stale');
  const took = growth(line(9_000), line(2_250), session);
  assert.ok(took.ok, took.detail);
});

test('a function called many times costs its body once, not once per call', () => {
  // A body that assigns many names, called many times: the names it leaves unknown are set once, and again only when assigned since.
  const line = (names, calls) => `f() { ${Array.from({ length: names }, (_, i) => `v${i}=1`).join('; ')}; }; ${'f; '.repeat(calls)}npm test`;
  assert.equal(read(line(3, 3)).category, 'test');
  const took = growth(line(8_000, 40_000), line(2_000, 10_000), (c) => analyzeCommand(c, CWD));
  assert.ok(took.ok, took.detail);
  // … and with an assignment between the calls, each call resets only what was assigned since
  const mixed = (names, calls) => `f() { ${Array.from({ length: names }, (_, i) => `v${i}=1`).join('; ')}; }; ${'f; x=1; '.repeat(calls)}npm test`;
  const again = growth(mixed(8_000, 20_000), mixed(2_000, 5_000), (c) => analyzeCommand(c, CWD));
  assert.ok(again.ok, again.detail);
});

test('a trap handler that is a function of the line keeps the status when its body only returns', () => {
  // measured with bash 5.2.21: `c() { rm -f /nonexistent; return 0; }; trap c EXIT; false` exits 1 — return leaves the function, not the shell
  assert.equal(read('c() { rm -f x; return 0; }; trap c EXIT; npm test').masked, false);
  assert.equal(read('c() { rm -f x; exit 0; }; trap c EXIT; npm test').masked, true);
});

test('many traps naming one function read its body once', () => {
  const line = (body, traps) => `c() { ${'rm -f /tmp/x; '.repeat(body)}}; ${'trap c EXIT; '.repeat(traps)}npm test`;
  assert.equal(read(line(2, 2)).masked, false);
  const took = growth(line(1_000, 8_000), line(250, 2_000), (c) => analyzeCommand(c, CWD));
  assert.ok(took.ok, took.detail);
});
