import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCommand, splitCommand, splitReadings, assignments, launchers, splitOut, lineOf, cutShort } from '../../src/core/shell.js';
import { gateCheck, isGatedTool } from '../../src/core/gate.js';
import { setLang, t } from '../../web/js/i18n.js';
import { growth } from '../helpers.js';

const cat = (cmd) => analyzeCommand(cmd, '/work/app').category;

test('only the command line counts: heredoc bodies and quoted text are not commands', () => {
  assert.equal(cat("cat > src/a.js <<'EOF'\nnpm test\npytest -q\nEOF"), 'other');
  assert.equal(cat('git add -A && git commit -qm "fix: make npm test pass"'), 'git');
  assert.equal(cat('echo "run the test later"'), 'other');
  assert.equal(cat("grep -rn 'jest' src"), 'other');
  assert.equal(cat('mkdir -p bin src/core test/unit'), 'other');
  assert.equal(cat("python3 - <<'EOF'\nimport pytest\nEOF"), 'other');
});

test('a verifying command is recognised wherever it sits in a chain', () => {
  const cases = {
    'npm test': 'test', 'cd api && pnpm run test:unit': 'test', 'CI=1 npx jest --ci': 'test', 'node --test test/': 'test', 'node scripts/test.js unit': 'test',
    'python -m pytest -q': 'test', 'go test ./...': 'test', 'npx playwright test': 'test', 'npx tsc --noEmit': 'typecheck', 'ruff check .': 'lint',
    'npm run build': 'build', 'git status': 'git', 'cd x && gh pr list': 'git', 'npm install': 'install', 'ls -la': 'other',
    // A comment or blank lines between a function's header and its body: bash 5.2 defines the function and runs nothing.
    'f() # tests\n{\n  npm test\n}': 'other', 'f()\n#c\n{ npm test; }': 'other', 'function f # c\n{ npm test; }': 'other', 'f()\n\n#c\n\n( npm test )': 'other',
    'f() # c\n{ npm test; }\nnpm test': 'test',
  };
  for (const [cmd, want] of Object.entries(cases)) assert.equal(cat(cmd), want, cmd);
});

test('the exit status is masked when something after the check decides it', () => {
  const masked = (cmd) => analyzeCommand(cmd, '/work/app').masked;
  assert.equal(masked('npm test'), false);
  assert.equal(masked('cd api && npm test && echo ok'), false);
  assert.equal(masked('npm test 2>&1'), false);
  assert.equal(masked('npm test > out.log 2>&1'), false);
  assert.equal(masked('npm test 2>&1 | tail -20'), true);
  assert.equal(masked('node scripts/test.js unit 2>&1 | grep -E "^# (pass|fail)"'), true);
  assert.equal(masked('npm test || true'), true);
  assert.equal(masked('npm test; echo done'), true);
  assert.equal(masked('npm test &'), true);
  assert.equal(masked('set -o pipefail; npm test | tee out.log'), false);
  // pipefail is on however `set` is spelled; switched off again, the pipe hides the status once more.
  for (const on of ['set -euo pipefail', 'set -e -o pipefail', 'set -o errexit -o pipefail', 'set -eo pipefail -x', 'set -o pipefail -e']) {
    assert.equal(masked(`${on}; npm test | tee out.log`), false, on);
  }
  for (const off of ['set +o pipefail', 'set -o pipefail; set +o pipefail', 'set -e', 'set -o errexit', 'echo set -o pipefail']) {
    assert.equal(masked(`${off}; npm test | tee out.log`), true, off);
  }
  assert.equal(masked('ls -la | head'), false, 'masking only matters for checks');
});

// Claude Code 2.1.357, measured one by one with `false && <command>`: exit status 1 of a line whose last command is one of
// these is not recorded as an error — whichever command of the line it came from (GROUND-TRUTH §2).
const SOFT_ENDS = ['grep x y', 'egrep x y', 'fgrep x y', 'rg x', 'find . -name x', 'diff a b', 'test -f out', '[ -f out ]', 'git diff --stat', 'git grep x'];

test('softEnd: a check, then a last command whose exit status 1 Claude Code does not record as an error', () => {
  const read = (cmd, opts) => { const a = analyzeCommand(cmd, '/work/app', opts); return ['softEnd' in a ? a.softEnd : null, a.masked]; };
  const SOFT = [true, false];
  const PLAIN = [null, false];
  const MASKED = [null, true];
  for (const end of SOFT_ENDS) {
    const rows = [
      [`npm test && ${end}`, SOFT], [`cd api && npm test 2>&1 && npm run lint && ${end}`, SOFT], [`npm test &&\n  ${end}\n`, SOFT],
      [`set -o pipefail; npm test 2>&1 | ${end}`, SOFT], [`set -euo pipefail\nnpm test | tee out.log && ${end}`, SOFT], [`set -o pipefail; npm test | cat | ${end}`, SOFT],
      [`(npm test && ${end})`, SOFT], [`npm test && (${end})`, SOFT], [`npm test && { ${end}; }`, SOFT],
      [`npm test && ${end} > out.txt 2>&1`, SOFT], [`npm test && ${end} 2>/dev/null`, SOFT],
      // Only the last command of the line counts, and only after a check.
      [`npm test && ${end} && ls`, PLAIN], [`npm test && ${end} && npm run build`, PLAIN], [`set -o pipefail; npm test | ${end} | head -5`, PLAIN],
      [`${end} && npm test`, PLAIN], [`ls && ${end}`, PLAIN], [end, PLAIN],
      // A line that masks its check already says so with masked alone.
      [`npm test | ${end}`, MASKED], [`npm test; ${end}`, MASKED], [`npm test || ${end}`, MASKED], [`npm test && ${end} || true`, MASKED], [`npm test && ${end} &`, MASKED],
    ];
    for (const [cmd, want] of rows) assert.deepEqual(read(cmd), want, cmd);
    assert.deepEqual(read(`npm test && ${end}`, { shell: 'powershell' }), SOFT, `PowerShell (not measured, read the cautious way): ${end}`);
  }
  // The command is read as the splitter reads it: its quotes, its path, what stands before it and git's own options.
  for (const cmd of ['npm test && "grep" x y', 'npm test && /usr/bin/grep x y', 'npm test && LC_ALL=C grep x y', 'npm test && ! grep x y', 'npm test && git -C sub diff', 'npm test && git --no-pager diff --stat', 'npm test && git -c color.ui=false grep x',
    'npm test && git diff # look', 'npm test && grep "$(cat p)" y', 'timeout 60 npm test && git diff --stat', 'npx tsc --noEmit && git diff', 'npm run build && test -f dist/app.js']) assert.deepEqual(read(cmd), SOFT, cmd);
  // Measured as recorded (ls, cmp, [[, git rev-parse), or no such command at all.
  for (const cmd of ['npm test && ls out', 'npm test && cmp a b', 'npm test && [[ -f out ]]', 'npm test && git rev-parse HEAD', 'npm test && git status', 'npm test && git', 'npm test && git difftool', 'npm test && git diff-tree HEAD', 'npm test && git stash show diff',
    'npm test && echo "git diff"', 'npm test && echo grep', 'npm test && echo done', 'npm test && npm run build', 'npm test', 'set -o pipefail; npm test | tail -3', 'npm test && sh -c "grep x y"', 'f() { git diff; }; npm test && f']) assert.deepEqual(read(cmd), PLAIN, cmd);
  assert.deepEqual(read('npm test && Select-String x y', { shell: 'powershell' }), PLAIN);
});

test('shell commands that change project files are flagged as mutations', () => {
  const mut = (cmd) => analyzeCommand(cmd, '/work/app').mutating;
  for (const cmd of ["sed -i 's/a/b/' src/pay.js", "cat > src/a.js <<'EOF'\nx\nEOF", 'echo x >> README.md', 'mv src/a.js src/b.js', 'git checkout -- src', 'git stash pop', "python3 - <<'EOF'\nopen('a','w')\nEOF", 'npm install left-pad', 'npx prettier --write .']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['npm test', 'ls -la', 'git status', 'git commit -m x', 'npm test > /dev/null 2>&1', 'cat > /tmp/scratch/x.mjs <<EOF\nx\nEOF', 'grep -rn foo src', 'echo hi', 'rm -rf /tmp/build-cache']) {
    assert.equal(mut(cmd), false, cmd);
  }
});

test('a download or an archive changes files where its options put them; listing, printing and scratch places do not', () => {
  const mut = (cmd) => analyzeCommand(cmd, '/work/app').mutating;
  for (const cmd of ['curl -o src/a.js https://x', 'curl -sSLo src/a.js https://x', 'curl --output src/a.js https://x', 'curl --output=src/a.js https://x', 'curl -O https://x/a.js', 'curl -LO https://x/a.js',
    'curl --remote-name https://x/a.js', 'curl -s -o vendor/lib.js https://x', 'curl -fsSL https://x -o src/a.js', 'curl -H "a: b" -o src/a.js https://x',
    'wget https://x/a.js', 'wget -q https://x/a.js', 'wget -O src/a.js https://x', 'wget --output-document=src/a.js https://x', 'wget -P vendor https://x/a.js', 'wget -qO src/a.js https://x',
    'unzip patch.zip', 'unzip -o patch.zip -d src', 'unzip -q patch.zip', 'tar xzf src.tgz', 'tar -xf src.tar -C src', 'tar --extract -f a.tar', 'tar -xzvf a.tgz', 'tar xf a.tar --directory=src',
    'tar czf release.tgz src', 'tar -cf out.tar src', 'tar --create --file=out.tar src']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['curl https://x', 'curl -s https://x | jq .', "curl -o /dev/null -w '%{http_code}' https://x", 'curl -o /tmp/x.json https://x', 'curl -sSo /tmp/x https://x', 'curl -I https://x', 'curl -o - https://x',
    'curl -O --output-dir /tmp https://x/a.js', 'curl -d @body.json https://x', 'curl -T a.js https://x',
    'wget -O - https://x', 'wget -qO- https://x', 'wget -O /tmp/a https://x', 'wget -P /tmp https://x/a.js', 'wget --spider https://x', 'wget --output-document=- https://x',
    'unzip -l patch.zip', 'unzip -t patch.zip', 'unzip -p a.zip f.txt', 'unzip -Z a.zip', 'unzip -d /tmp/x patch.zip', 'unzip -qq -l a.zip',
    'tar tzf src.tgz', 'tar -tf a.tar', 'tar --list -f a.tar', 'tar xzf a.tgz -C /tmp/x', 'tar czf /tmp/a.tgz src', 'tar czf - src', 'tar -cf - src | wc -c']) {
    assert.equal(mut(cmd), false, cmd);
  }
  // one long command line of each, read in time linear in its length
  const shapes = (n) => ({ curl: `curl ${'-sSL -H "a: b" '.repeat(n / 16)}-o /tmp/x https://x`, wget: `wget ${'-q -t 3 '.repeat(n / 8)}-O- https://x`,
    unzip: `unzip ${'-q -o '.repeat(n / 6)}-d /tmp/x a.zip`, tar: `tar ${'-v --exclude=x '.repeat(n / 16)}-xzf a.tgz -C /tmp/x` });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, command] of Object.entries(large)) {
    assert.equal(mut(command), false, name);
    const took = growth(command, small[name], (c) => analyzeCommand(c, '/work/app'));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('a copy, an editor script or a version bump changes the files it writes; a dry run, a listing and a scratch target do not', () => {
  const mut = (cmd) => analyzeCommand(cmd, '/work/app').mutating;
  for (const cmd of ['rsync -a ../other/src/ ./src/', 'rsync -avz --delete vendor/ lib/', 'rsync -e ssh host:/srv/src/ src/', 'rsync -essh host:/srv/src/ src/', 'rsync -a --exclude .git ../x/ .', 'rsync -a --exclude=.git ../x/ .',
    'rsync -a src/ /tmp/out/ --log-file=sync.log', 'rsync -a --remove-source-files src/old/ /tmp/attic/', 'rsync -a src/ ./C:/x', 'rsync -a src/ -- dest',
    'dd if=/tmp/a of=src/pay.js', 'dd of=data.bin if=/dev/zero bs=1k count=1', 'sudo dd if=/tmp/a of=src/pay.js status=none',
    'install -m 644 /tmp/a src/pay.js', 'install -m644 /tmp/a src/pay.js', 'install -Dm755 /tmp/a bin/a', 'install -t bin /tmp/tool', 'install --target-directory=bin /tmp/tool', 'install -o root -g root /tmp/a src/a',
    "ed -s src/pay.js <<< $'1d\\nw'", 'ed src/pay.js < /tmp/script.ed', 'ed -p: src/pay.js', 'ed -s < /tmp/script.ed', 'red src/pay.js',
    "ex -s src/pay.js <<< 'wq'", 'vi -s /tmp/edit.vim src/pay.js', "vim -es -c '%s/a/b/' -c wq src/pay.js", 'vim +wq src/pay.js', 'vim -V -es -c wq src/pay.js', 'nvim --headless -c wq src/pay.js', "vim -es -c 'w src/pay.js' -c q", 'view src/pay.js',
    'sponge src/pay.js', 'sponge -a src/pay.js', 'sort -u src/list.txt | sponge src/list.txt',
    'npm version patch', 'npm version 2.0.0 --no-git-tag-version', 'npm version patch --dry-run', 'npm version prerelease --preid beta', 'npm --prefix web version minor', 'pnpm version minor', 'yarn version', 'yarn version patch',
    'yarn version --new-version 1.2.3', 'yarn workspace web version patch', 'yarn version check --interactive',
    'make -t test', 'make --touch', 'make -kt build', 'make -qt test', 'make -p fmt', 'make --print-data-base fmt']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['rsync -n -a ../other/src/ ./src/', 'rsync -avn vendor/ lib/', 'rsync -av --dry-run vendor/ lib/', 'rsync --list-only host:/srv/', 'rsync src/', 'rsync -a src/ /tmp/backup/',
    'rsync -a src/ deploy@host:/srv/app/', 'rsync -a src/ host::module/', 'rsync -a src/ rsync://host/module/', 'rsync -e "ssh -p 22" -a src/ host:/srv/', 'rsync --version', 'rsync -a src/ /tmp/out/ --exclude src',
    'dd if=src/pay.js of=/dev/null', 'dd if=src/pay.js bs=1k count=1', 'dd if=src/pay.js of=/tmp/copy', 'dd --help',
    'install -m 644 src/a /tmp/x/a', 'install -t /tmp/x src/a src/b', 'install -d build/out', 'install -dm755 build/out', 'install --help', 'install --version',
    'ed --version', 'ed -h', 'vim --version', 'vi -h', 'ex --help',
    'sponge', 'sponge < src/pay.js', 'sponge /tmp/out.txt', 'sponge -a /tmp/out.txt',
    'npm version', 'npm version --json', 'npm version --help', 'npm view x version', 'npm --version', 'yarn version check', 'yarn --version', 'pnpm version --help',
    'make -n fmt', 'make test', 'make -nt test', 'make -t --dry-run test', 'make -q fmt', 'make -vt']) {
    assert.equal(mut(cmd), false, cmd);
  }
  // Round 10: an editor's script is not read, so a scratch file named is no reason to call it harmless; make -t runs
  // the recipe lines marked `+` and $(MAKE) wherever -C sends it (measured with GNU make 4.3).
  for (const cmd of ['ed -s /tmp/x.txt', 'vim -es -c wq /tmp/x.txt', 'make -t -C /tmp/x']) assert.equal(mut(cmd), true, cmd);
  // one long command line of each, read in time linear in its length
  const shapes = (n) => ({ rsync: `rsync ${'-av --exclude=x -e ssh '.repeat(n / 24)}-n src/ dest/`, dd: `dd ${'bs=1k count=1 '.repeat(n / 14)}if=a of=/dev/null`,
    install: `install ${'-m 644 -o root '.repeat(n / 16)}a /tmp/x`, ed: `ed ${'-s -p x '.repeat(n / 10)}/tmp/x`, vim: `vim ${'-es -c wq '.repeat(n / 12)}/tmp/x`,
    sponge: `sponge ${'-a '.repeat(n / 3)}/tmp/x`, npm: `npm version ${'--json '.repeat(n / 7)}`, make: `make ${'-k -s '.repeat(n / 6)}-t -C /tmp/x` });
  const large = shapes(200_000);
  const small = shapes(50_000);
  const changing = new Set(['ed', 'vim', 'make']);                           // round 10: editors and make -t change files whatever they name
  for (const [name, command] of Object.entries(large)) {
    assert.equal(mut(command), changing.has(name), name);
    const took = growth(command, small[name], (c) => analyzeCommand(c, '/work/app'));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('a build tool told to show its version, list, touch or pretend checks nothing', () => {
  for (const cmd of ['./gradlew test -m', 'gradle test -m', 'gradle -m test', 'gradle -qm test', './gradlew test -mq', 'gradle -sm build', 'gradle -v test', 'gradle -qv test', 'gradle --status test', 'gradle --stop test', 'gradle test --dry-run',
    'mvn -v test', 'mvn -version test', 'mvn -help test', 'mvn --version test',
    'make -t test', 'make --touch test', 'make -kt test', 'go test -c ./...', 'go test -n ./...', 'go build -n ./...', 'go test -c -o /tmp/x.test ./pkg', 'go test --c ./...', 'go vet -n ./...',
    'dotnet test -t', 'dotnet test --list-tests', 'swift test list', 'swift test -l', 'swift test --list-tests', 'bazel test --nobuild //...', 'bazel test --check_up_to_date //...', 'bazel test --check_tests_up_to_date //...']) {
    assert.equal(cat(cmd), 'other', cmd);
  }
  const cases = { './gradlew test': 'test', 'gradle -q test': 'test', 'gradle -Dm=1 test': 'test', 'gradle -Pmode=x test': 'test', 'gradle -Pm test': 'test', 'gradle -x lint test': 'test', 'gradle -V test': 'test', './gradlew -q build': 'build',
    'mvn -q test': 'test', 'mvn -V test': 'test', 'mvn -q package': 'build', 'make test': 'test', 'make -k test': 'test', 'make -j8 test': 'test', 'go test ./...': 'test', 'go test -cover ./...': 'test', 'go test -count=1 ./...': 'test', 'go vet ./...': 'lint', 'go vet -c 3 ./...': 'lint',
    'go build ./...': 'build', 'dotnet test': 'test', 'dotnet build': 'build', 'swift test': 'test', 'swift build': 'build', 'bazel test //...': 'test', 'pytest -m slow': 'test', 'python -m pytest -c pytest.ini': 'test' };
  for (const [cmd, want] of Object.entries(cases)) assert.equal(cat(cmd), want, cmd);
  const shapes = (n) => ({ gradle: `gradle ${'-q -Dx=1 '.repeat(n / 10)}-m test`, mvn: `mvn ${'-q -Dx=1 '.repeat(n / 10)}-v test` });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, command] of Object.entries(large)) {
    assert.equal(cat(command), 'other', name);
    const took = growth(command, small[name], (c) => analyzeCommand(c, '/work/app'));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('PowerShell\'s Pester tests and MSBuild builds (0.5.1); Invoke-Pester puts failed tests in its exit status only with -CI or -EnableExit, so without them its result is masked', () => {
  const read = (cmd) => { const a = analyzeCommand(cmd, 'C:\\proj', { shell: 'powershell' }); return [a.category, a.masked]; };
  const rows = [
    // [command, category, masked] — Pester 5 sets $LASTEXITCODE and neither exits nor throws on failed tests unless told to
    // (Run.Exit, Run.Throw; -CI sets Run.Exit), and pwsh -Command ends on the last command's $?, not on $LASTEXITCODE (about_Pwsh)
    ['Invoke-Pester', 'test', true], ['Invoke-Pester -Path tests', 'test', true], ['Invoke-Pester -Configuration $c', 'test', true], ['Invoke-Pester -CI:$false', 'test', true],
    ['Invoke-Pester -CI', 'test', false], ['Invoke-Pester -Path tests -CI', 'test', false], ['invoke-pester -ci', 'test', false], ['Invoke-Pester -CI:$true', 'test', false],
    ['Invoke-Pester -EnableExit', 'test', false], ['Invoke-Pester -Script tests -Enable', 'test', false], ['Invoke-Pester -?', 'other', false],
    ['npm test; Invoke-Pester -CI', 'test', true],                                                          // `;`: masked as before
    ['Invoke-Pester -CI && npm test', 'test', false], ['Invoke-Pester && npm test', 'test', true],          // a silent failure lets the next one run
    ['msbuild', 'build', false], ['msbuild /t:Build', 'build', false], ['msbuild -t:Rebuild', 'build', false], ['msbuild.exe App.sln /p:Configuration=Release', 'build', false],
    ['MSBuild -Target:Clean,Build', 'build', false], ['msbuild /restore', 'build', false],
    // a target list of Clean and Restore alone builds nothing; the version, the help, the preprocessed project or the list of targets neither
    ['msbuild /t:Clean', 'other', false], ['msbuild -target:Restore', 'other', false], ['msbuild /T:clean,restore', 'other', false], ['msbuild -version', 'other', false],
    ['msbuild /ver', 'other', false], ['msbuild /?', 'other', false], ['msbuild -help', 'other', false], ['msbuild -h', 'other', false], ['msbuild -pp:out.xml', 'other', false], ['msbuild -ts', 'other', false],
    ['dotnet test', 'test', false], ['dotnet build', 'build', false],
  ];
  for (const [cmd, category, masked] of rows) assert.deepEqual(read(cmd), [category, masked], cmd);
  const bash = (cmd) => { const a = analyzeCommand(cmd, '/work/app'); return [a.category, a.masked]; };
  for (const [cmd, category, masked] of [['msbuild /t:Build', 'build', false], ['msbuild //t:Clean', 'other', false], ['msbuild.exe //version', 'other', false], ['Invoke-Pester', 'test', true]]) {
    assert.deepEqual(bash(cmd), [category, masked], `bash: ${cmd}`);
  }
});

test('Invoke-Pester\'s -CI given a value is read as the gate reads a switch; MSBuild that only evaluates builds nothing; dotnet msbuild is MSBuild', () => {
  const read = (cmd) => { const a = analyzeCommand(cmd, 'C:\\proj', { shell: 'powershell' }); return [a.category, a.masked]; };
  const rows = [
    // [command, category, masked] — a value PowerShell reads as true turns -CI on; one it reads as false, or one that cannot be read here, does not
    ['Invoke-Pester -CI:1', 'test', false], ['Invoke-Pester -CI:0x1', 'test', false], ['Invoke-Pester -CI:1e0', 'test', false], ['Invoke-Pester -EnableExit:1', 'test', false],
    ['Invoke-Pester -CI:0', 'test', true], ['Invoke-Pester -CI:0kb', 'test', true], ['Invoke-Pester -CI:$x', 'test', true], ['Invoke-Pester -CI:(1)', 'test', true], ['Invoke-Pester -CI: $true', 'test', true],
    // -getProperty and -getItem evaluate the project and stop, unless a target is built (-t, -target, -getTargetResult)
    ['msbuild -getProperty:Version', 'other', false], ['msbuild /getItem:Compile', 'other', false], ['MSBuild -GETPROPERTY:X,Y', 'other', false], ['msbuild --getItem:Compile', 'other', false],
    ['msbuild -getProperty:X -t:Build', 'build', false], ['msbuild -getItem:X /target:Build', 'build', false], ['msbuild -getProperty:X -getTargetResult:Build', 'build', false],
    ['msbuild -getProperty:X -t:Clean', 'other', false],
    // dotnet msbuild runs MSBuild with the words after it
    ['dotnet msbuild', 'build', false], ['dotnet msbuild -t:Build', 'build', false], ['dotnet msbuild App.csproj /p:Configuration=Release', 'build', false],
    ['dotnet msbuild -t:Clean', 'other', false], ['dotnet msbuild /t:Restore', 'other', false], ['dotnet msbuild -getProperty:Version', 'other', false], ['dotnet msbuild -version', 'other', false],
    ['dotnet build', 'build', false], ['dotnet test', 'test', false], ['dotnet run', 'other', false],
  ];
  for (const [cmd, category, masked] of rows) assert.deepEqual(read(cmd), [category, masked], cmd);
  const bash = (cmd) => { const a = analyzeCommand(cmd, '/work/app'); return [a.category, a.masked]; };
  for (const [cmd, category] of [['msbuild //getProperty:X', 'other'], ['dotnet msbuild //t:Clean', 'other'], ['dotnet msbuild', 'build']]) assert.deepEqual(bash(cmd), [category, false], `bash: ${cmd}`);
});

test('dotnet build is MSBuild with -restore and its own -t; -getTargetResult builds the targets it names and nothing else', () => {
  const read = (cmd) => { const a = analyzeCommand(cmd, 'C:\\proj', { shell: 'powershell' }); return [a.category, a.masked]; };
  const bash = (cmd) => { const a = analyzeCommand(cmd, '/work/app'); return [a.category, a.masked]; };
  const rows = [
    // [command, category] — dotnet build runs `msbuild -restore` with the MSBuild switches it is given (Microsoft Learn,
    // dotnet build), and its -t|--target takes the targets after `:`, `=` or a space (System.CommandLine) instead of the default
    ['dotnet build -getProperty:Version', 'other'], ['dotnet build -getItem:Compile', 'other'], ['dotnet build -t:Clean', 'other'], ['dotnet build -t:Restore', 'other'],
    ['dotnet build --target:Clean', 'other'], ['dotnet build --target Clean', 'other'], ['dotnet build --target=Clean', 'other'], ['dotnet build -t=Clean', 'other'],
    ['dotnet build /t:Clean', 'other'], ['dotnet build -target:Clean App.csproj', 'other'], ['dotnet build -ts', 'other'], ['dotnet build -targets', 'other'], ['dotnet build -pp:out.xml', 'other'],
    ['dotnet build -getTargetResult:Clean', 'other'], ['dotnet build --help', 'other'], ['dotnet build -?', 'other'],
    ['dotnet build', 'build'], ['dotnet build -c Release -o out', 'build'], ['dotnet build App.csproj -p:Version=1.2.3', 'build'], ['dotnet build --no-restore', 'build'],
    ['dotnet build -t:Build', 'build'], ['dotnet build --target:Rebuild', 'build'], ['dotnet build --target Rebuild', 'build'], ['dotnet build -getProperty:Version -t:Build', 'build'],
    ['dotnet build -getProperty:Version --target Build', 'build'], ['dotnet build --version-suffix beta', 'build'], ['dotnet build -v q', 'build'], ['dotnet build --tl:off', 'build'],
    ['dotnet build -getTargetResult:Build', 'build'],
    // -getTargetResult builds the targets it names as -target does, along with any others (Microsoft Learn, Evaluate items
    // and properties): those names are targets like the others
    ['msbuild -getTargetResult:Clean', 'other'], ['msbuild -getTargetResult:Restore', 'other'], ['msbuild -getProperty:X -getTargetResult:Clean', 'other'],
    ['msbuild /getTargetResult:Clean', 'other'], ['msbuild -GETTARGETRESULT:restore', 'other'], ['dotnet msbuild -getTargetResult:Clean', 'other'],
    ['msbuild -getTargetResult:Build', 'build'], ['msbuild -t:Clean -getTargetResult:Build', 'build'], ['msbuild -getTargetResult:Clean -t:Build', 'build'],
    ['msbuild -getProperty:X -getTargetResult:Build', 'build'],
  ];
  for (const [cmd, category] of rows) {
    assert.deepEqual(read(cmd), [category, false], cmd);
    assert.deepEqual(bash(cmd), [category, false], `bash: ${cmd}`);
  }
  for (const [cmd, category] of [['msbuild -getTargetResult:Clean,Restore', 'other'], ['msbuild //getTargetResult:Clean', 'other'], ['dotnet build //t:Clean', 'other'],
    ['dotnet build -t:Clean,Restore', 'other'], ['dotnet build "-t:Clean;Build"', 'build']]) {
    assert.deepEqual(bash(cmd), [category, false], `bash: ${cmd}`);
  }
});

test('-t lists the tests only after dotnet test: dotnet build -t names targets, and a target switch that names none builds nothing', () => {
  const read = (cmd) => { const a = analyzeCommand(cmd, 'C:\\proj', { shell: 'powershell' }); return [a.category, a.masked]; };
  const bash = (cmd) => { const a = analyzeCommand(cmd, '/work/app'); return [a.category, a.masked]; };
  const rows = [
    // [command, category] — dotnet test's -t is --list-tests; dotnet build's -t is --target, whose value may follow a space
    // (Microsoft Learn, dotnet build and dotnet test), so it builds unless its targets are Clean and Restore alone
    ['dotnet build -t Rebuild', 'build'], ['dotnet build -c Release -t Rebuild', 'build'], ['dotnet build -t Rebuild App.csproj', 'build'],
    ['dotnet build -t Clean', 'other'], ['dotnet test -t', 'other'], ['dotnet test -t --no-build', 'other'],
    // MSBuild stops with MSB1004 on a -t or -target switch that names no target (Microsoft Learn, MSB1004), and so does
    // dotnet build, which hands it -target: with nothing after it, or refuses an -t with no value of its own
    ['dotnet build -t:', 'other'], ['dotnet build --target=', 'other'], ['dotnet build --target', 'other'], ['dotnet build -t', 'other'],
    ["dotnet build '-t:;'", 'other'], ['dotnet build --target -c Release', 'other'], ['dotnet build -target Rebuild', 'other'],
    ['dotnet msbuild -t Rebuild', 'other'], ['msbuild -t Rebuild', 'other'], ['msbuild -t:', 'other'], ['msbuild /t', 'other'], ['msbuild -target', 'other'],
    ['msbuild -t: -t:Build', 'other'], ['msbuild -getTargetResult', 'other'],
    ['msbuild -t:Build', 'build'], ['dotnet build -t:Rebuild', 'build'], ['dotnet build --target=Rebuild', 'build'],
  ];
  for (const [cmd, category] of rows) {
    assert.deepEqual(read(cmd), [category, false], cmd);
    assert.deepEqual(bash(cmd), [category, false], `bash: ${cmd}`);
  }
  assert.deepEqual(bash("dotnet build --target ''"), ['other', false], "bash: dotnet build --target ''");
});

test('make -t changes files wherever -C sends it and whatever it is given, in every spelling, and with no work per target', () => {
  const mut = (cmd) => analyzeCommand(cmd, '/work/app').mutating;
  // Measured with GNU make 4.3: -t still runs recipe lines marked `+` and $(MAKE), so no directory or target makes it harmless.
  for (const cmd of ['make -t -C /tmp/x', 'make -t -C /tmp/x fmt', 'cd /tmp/w && make -t fmt', 'cd /tmp/w && make --touch x y', 'make --touch -C /tmp/x /tmp/x/out', 'make -kt -C /tmp/x test',
    'make --tou test', 'make --touc -C /tmp/x', 'make --to test', 'MAKEFLAGS=t make test', 'make test MAKEFLAGS=t', 'make -C /tmp/x test MAKEFLAGS=kt', 'MAKEFLAGS=--touch make test',
    'GNUMAKEFLAGS=t make -C /tmp/x', 'make test MAKEFLAGS:=t', 'make test MAKEFLAGS+=t', 'env MAKEFLAGS=t make -C /tmp/x', 'export MAKEFLAGS=t; make -C /tmp/x test',
    "make 'MAKEFLAGS!=echo t' -C /tmp/x", 'make --t test',
    // Round 11: only a definition the call reads counts — one before it in the same shell, or one handed to a shell it runs in
    'export MAKEFLAGS=t; (make -C /tmp/x test)', "MAKEFLAGS=t bash -c 'make -C /tmp/x test'", "sh -c 'export MAKEFLAGS=t; make -C /tmp/x test'", 'MAKEFLAGS=t; make -C /tmp/x test',
    'declare -x MAKEFLAGS=t; make -C /tmp/x test', 'export MAKEFLAGS="$X -t"; make -C /tmp/x test', 'read MAKEFLAGS; make -C /tmp/x test', "eval 'export MAKEFLAGS=t'; make -C /tmp/x test",
    'f() { export MAKEFLAGS=t; }; f; make -C /tmp/x test', 'export MAKEFLAGS=-k; export MAKEFLAGS=t; make -C /tmp/x test', 'export GNUMAKEFLAGS=t; MAKEFLAGS=-k make -C /tmp/x test',
    // MAKEFLAGS on the command line overrides the environment's, and the line's own may stand before make or after it:
    // with more than one, none of them is believed to hold a recipe back.
    'MAKEFLAGS=n make fmt MAKEFLAGS=t', 'make fmt MAKEFLAGS=n MAKEFLAGS=t', 'make fmt; export MAKEFLAGS=n', 'export MAKEFLAGS=q; make fmt', 'make MAKEFLAGS=$X fmt',
    // only n and q hold the recipe back from MAKEFLAGS (measured: `make test MAKEFLAGS=v` and `MAKEFLAGS=h make test` ran it)
    'make MAKEFLAGS=v fmt', 'make -t all MAKEFLAGS=v', 'MAKEFLAGS=h make fmt']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['MAKEFLAGS=n make fmt', 'make fmt MAKEFLAGS=q', 'make -n fmt MAKEFLAGS=$X']) assert.equal(mut(cmd), false, cmd);
  // -n wins over -t (measured: `make -nt` touches nothing); a word after the first in MAKEFLAGS gets no dash (measured: 'j8 t' ran the recipe).
  for (const cmd of ['make -nt test', 'make -t --dry-run test', 'make -vt', 'make test', 'make -C /tmp/x test', 'MAKEFLAGS=-j8 make test', 'make test MAKEFLAGS=k', 'MAKEFLAGS=n make -t test', "MAKEFLAGS='j8 t' make test",
    'make --dry -t test', 'export MAKEFLAGS=-k; make test',
    // Round 11: an expansion adds no letter to MAKEFLAGS (`$X` with X=t is given up); a definition after the call, in another shell or only read is none it reads
    'MAKEFLAGS="$X" make -C /tmp/x test', 'MAKEFLAGS="-j$(nproc)" make -C /tmp/x test', 'make -C /tmp/x test && export MAKEFLAGS=t', '(export MAKEFLAGS=t); make -C /tmp/x test',
    "bash -c 'export MAKEFLAGS=t'; make -C /tmp/x test", 'export MAKEFLAGS=t | cat; make -C /tmp/x test', 'export MAKEFLAGS=t & make -C /tmp/x test', 'echo $MAKEFLAGS; make -C /tmp/x test',
    'unset MAKEFLAGS; make -C /tmp/x test', 'echo MAKEFLAGS=t; make -C /tmp/x test', 'export MAKEFLAGS=t; MAKEFLAGS=-k make -C /tmp/x test', 'export MAKEFLAGS=t; unset MAKEFLAGS; make -C /tmp/x test',
    "export MAKEFLAGS=t; MAKEFLAGS=-k bash -c 'make -C /tmp/x test'"]) {
    assert.equal(mut(cmd), false, cmd);
  }
  // The verifier's lines: a long -C with many targets took 17 s at 200,000 characters; each grows linearly now.
  const shapes = (n) => ({ dir: [`make -t -C /tmp/${'a'.repeat(n / 2)} ${'t '.repeat(n / 4)}`, true], cd: [`cd /tmp/w && make --touch ${'x '.repeat(n / 4)}-C ${'d/'.repeat(n / 4)}`, true],
    flags: [`MAKEFLAGS='${'-k '.repeat(n / 6)}-t' make ${'x '.repeat(n / 4)}`, true], prefixes: [`make ${'--keep '.repeat(n / 7)}--tou -C /tmp/x`, true],
    line: [`${'export MAKEFLAGS=-k; make -C /tmp/x x; '.repeat(n / 40)}`, false], many: [`make ${'-C a '.repeat(n / 10)}${'fmt-check '.repeat(n / 20)}`, false] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [command, want]] of Object.entries(large)) {
    assert.equal(mut(command), want, name);
    const took = growth(command, small[name][0], (c) => analyzeCommand(c, '/work/app'));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('an editor changes files whatever it names, since its script is not read; only a call for its version or its usage does not', () => {
  const mut = (cmd) => analyzeCommand(cmd, '/work/app').mutating;
  // Measured with vim: each of these rewrote src/a.js, though the only file named is scratch or none is.
  for (const cmd of ['vim -N -u NONE -i NONE -s /tmp/edit.vim', "vim -es -c 'e src/a.js' -c 1d -c w -c q /tmp/x.txt", 'vim -es -S /tmp/edit.ex', "vim -es --cmd 'e src/a.js' -c 1d -c wq",
    "vim -es '+e src/a.js' +1d +wq /tmp/x.txt", "ex -s -c 'e src/a.js' -c 1d -c wq /tmp/x.txt", "view -es -c 'e src/a.js' -c 'w!' -c q /tmp/x.txt", "rvim -es -c 'e src/a.js' -c w -c q /tmp/x.txt",
    "vi -es -c 'e src/a.js' -c 1d -c wq /tmp/x.txt", 'gvim -f /tmp/x', "nvim --headless -c 'e src/a.js' -c wq", 'vimdiff /tmp/a /tmp/b', 'ed -s /tmp/x.txt', 'ed < /tmp/script.ed', 'ed', 'red /tmp/x',
    'vi /tmp/x', 'vim', 'nano /tmp/x', 'nano', 'emacs --batch -l /tmp/edit.el', 'emacs -h', 'sudo vim /tmp/x', 'xargs vim']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['vim --version', 'vim -h', 'vim --help', 'vi -h', 'ex --help', 'view --version', 'rvim --version', 'gvim --version', 'nvim --version', 'vimdiff -h', 'ed --version', 'ed -h', 'red --help',
    'nano --version', 'nano -h', 'nano --help', 'emacs --version', 'emacs --help', 'vim --version --help', 'command -v vim', 'which nano']) {
    assert.equal(mut(cmd), false, cmd);
  }
  const shapes = (n) => ({ script: [`vim ${'-es -c wq '.repeat(n / 12)}/tmp/x`, true], info: [`vim ${'--version '.repeat(n / 10)}`, false], usage: [`nano ${'-h '.repeat(n / 3)}`, false], files: [`ed ${'/tmp/x '.repeat(n / 7)}`, true] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [command, want]] of Object.entries(large)) {
    assert.equal(mut(command), want, name);
    const took = growth(command, small[name][0], (c) => analyzeCommand(c, '/work/app'));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('a check told only to list, show, touch or pretend checks nothing, in each spelling its tool takes', () => {
  for (const cmd of [
    // go 1.24: -list with a pattern lists and runs nothing, with or without the test. prefix (measured)
    'go test -list=. ./...', 'go test --list=. ./...', 'go test -list=Pay ./pkg', 'go test -test.list=. ./...', 'go test -test.list . ./...', 'go test --test.list=. ./...', 'go test ./... -list=.', 'go test -v -list=. ./...',
    // Maven 3.9: a cluster that starts with v or h prints and stops; one that holds them elsewhere makes a goal of the letter and fails (measured)
    'mvn -vq test', 'mvn -qv test', 'mvn -hq test', 'mvn -qh test', 'mvn -ve test', 'mvn -vX verify', 'mvn -Bv test', 'mvn -ver test', 'mvn -hel test', 'mvn -vh test', './mvnw -vq test',
    // GNU make 4.3: a prefix of a long option is that option; an ambiguous one is an error (measured)
    'make --tou test', 'make --touc test', 'make --to test', 'make --just test', 'make --ju test', 'make --dry test', 'make --dr test', 'make --rec test', 'make --re test', 'make --r test', 'make --que test',
    'make --quest test', 'make --ver test', 'make --he test', 'make --t test', 'make --qu test', 'make --jo 4 test', 'make --ma x test', 'make --directory=sub --tou test',
    // … and MAKEFLAGS, from the environment or the command line, read as its first word with a dash put before it (measured)
    'MAKEFLAGS=t make test', 'make test MAKEFLAGS=t', 'MAKEFLAGS=n make test', 'make test MAKEFLAGS=n', 'MAKEFLAGS=q make test', 'make test MAKEFLAGS=q', 'MAKEFLAGS=-t make test', 'MAKEFLAGS=kt make test',
    "MAKEFLAGS='-k -t' make test", 'MAKEFLAGS=--touch make test', 'MAKEFLAGS=--tou make test', "MAKEFLAGS=' t' make test", 'GNUMAKEFLAGS=t make test', 'make test GNUMAKEFLAGS=n', 'make test MAKEFLAGS:=t',
    'make test MAKEFLAGS::=n', 'make test MAKEFLAGS+=t', "make test 'MAKEFLAGS?=q'", "make test 'MAKEFLAGS!=echo t'", 'env MAKEFLAGS=t make test', 'sudo MAKEFLAGS=n make test',
    'export MAKEFLAGS=t; make test', 'MAKEFLAGS=n; export MAKEFLAGS; make test',
    // … only from a definition the call reads: before it in its own shell (or one it is started from), on its command line, or handed to the shell it runs in
    'export MAKEFLAGS=n && make test', 'export MAKEFLAGS=t; (make test)', 'export MAKEFLAGS=t; echo $(make test)', "MAKEFLAGS=t bash -c 'make test'", "env MAKEFLAGS=n sh -c 'make test'",
    "sh -c 'export MAKEFLAGS=q; make test'", 'MAKEFLAGS=n; make test', 'declare -x MAKEFLAGS=n; make test', 'typeset -x GNUMAKEFLAGS=t; make test', "eval 'export MAKEFLAGS=t'; make test",
    'read MAKEFLAGS; make test', 'printf -v MAKEFLAGS t; make test', 'f() { export MAKEFLAGS=t; }; f; make test', 'cd sub && export MAKEFLAGS=t; make test', 'export MAKEFLAGS="-k $X -t"; make test',
    'export GNUMAKEFLAGS=t; MAKEFLAGS=-k make test', 'unset MAKEFLAGS; export MAKEFLAGS=t; make test', 'export MAKEFLAGS=t; export MAKEFLAGS+=k; make test',
    // bazel: a boolean flag takes true/1/yes/t/y and false/0/no/f/n after `=` (documentation; bazel is not installed)
    'bazel test --build=false //...', 'bazel test --build=no //...', 'bazel test --build=0 //...', 'bazel test --check_up_to_date=true //...', 'bazel test --check_up_to_date=1 //...',
    'bazel test --check_up_to_date=yes //...', 'bazel test --check_tests_up_to_date=true //...', 'bazel test //... --check_tests_up_to_date=yes',
    // Gradle 8.14: -x leaves out the task named, or abbreviated, in any case and any project; check without its test task runs no test (measured)
    'gradle test -x test', 'gradle test --exclude-task test', 'gradle test --exclude-task=test', 'gradle test -xtest', 'gradle test -x=test', 'gradle test -x tes', 'gradle test -x te',
    'gradle test -x TEST', 'gradle test -x :test', './gradlew :app:test -x test', 'gradle -x test test', 'gradle integrationTest -x iT', 'gradle integrationTest -x integ', 'gradle test -qx test',
    // … a task of one project only by an exclusion of that project, or of the root (measured with Gradle 8.14.3: a single-project build, and grm/ with app and lib)
    'gradle :lib:test -x :lib:test', 'gradle test -x=:test', 'gradle test --exclude-task=:test', 'gradle :lib:test -x :l:te', 'gradle :lib:test -x lib:test', 'gradle :test -x :test',
    // … and a clean task removes what a task made, and runs nothing (measured: `gradle cleanTest` ran no test, exit 0)
    'gradle cleanTest', './gradlew cleanTest', 'gradle clean', 'gradle cleanIntegrationTest', 'gradle :app:cleanTest',
    // pytest 9.1 (measured)
    'pytest --setup-only', 'pytest --setuponly', 'pytest --setup-plan', 'pytest --setupplan', 'pytest --fixtures', 'pytest --funcargs', 'pytest --fixtures-per-test', 'pytest --markers', 'pytest --version', 'pytest -V',
    'pytest -h', 'pytest --help', 'pytest --cache-show', 'pytest --cache-show=x', 'python -m pytest --setup-only tests/', 'pytest -q --fixtures-per-test tests/test_pay.py',
    // ruff 0.16 and golangci-lint 2.5: only `ruff check` and `golangci-lint run` lint (measured)
    'ruff check --show-files .', 'ruff check --show-settings a.py', 'ruff clean', 'ruff rule F401', 'ruff rule --all', 'ruff version', 'ruff linter', 'ruff config', 'ruff config lint.select', 'ruff help',
    'ruff analyze graph', 'python -m ruff check --show-files .', 'ruff --config ruff.toml rule F401',
    'golangci-lint linters', 'golangci-lint help', 'golangci-lint version', 'golangci-lint config path', 'golangci-lint config verify', 'golangci-lint cache clean', 'golangci-lint formatters', 'golangci-lint fmt', 'golangci-lint',
    'golangci-lint --color never linters']) {
    assert.equal(cat(cmd), 'other', cmd);
  }
  const still = {
    'go test ./...': 'test', 'go test -list= ./...': 'test', 'go test -count=1 -run Pay ./...': 'test', 'go vet ./...': 'lint',
    'mvn -V test': 'test', 'mvn -Pdev test': 'test', 'mvn -Phello test': 'test', 'mvn -Pv test': 'test', 'mvn -Dv=1 test': 'test', 'mvn -Dh test': 'test', 'mvn -lv test': 'test', 'mvn -ntp test': 'test', 'mvn -q verify': 'test',
    'make test': 'test', 'make test MAKEFLAGS=k': 'test', 'MAKEFLAGS=-j8 make test': 'test', "MAKEFLAGS='j8 t' make test": 'test', 'make --st test': 'test', 'make --dir sub test': 'test', 'make --keep test': 'test',
    'export MAKEFLAGS=-k; make test': 'test', 'make --jobs 4 test': 'test', 'make --lo 2 test': 'test', 'make --f Makefile test': 'test',
    // Round 11: MAKEFLAGS named after the call, in another shell, only read or unset decides nothing (measured with GNU make 4.3: each ran the recipe)
    'make test && export MAKEFLAGS=n': 'test', 'make test; unset MAKEFLAGS': 'test', 'unset MAKEFLAGS; make test': 'test', 'echo $MAKEFLAGS; make test': 'test', 'make test; echo $MAKEFLAGS; npm test': 'test',
    'make check; export MAKEFLAGS=n; npm test': 'test', '(export MAKEFLAGS=t); make test': 'test', "bash -c 'export MAKEFLAGS=t'; make test": 'test', 'export MAKEFLAGS=t | cat; make test': 'test',
    'export MAKEFLAGS=t & make test': 'test', 'export MAKEFLAGS; make test': 'test', 'echo MAKEFLAGS=t; make test': 'test', 'printenv MAKEFLAGS; make test': 'test', 'MAKEFLAGS=t make x; make test': 'test',
    'make x MAKEFLAGS=t; make test': 'test', 'echo $(export MAKEFLAGS=t); make test': 'test',
    // … and a definition sure to have run before the call replaces an earlier one, as the call's own does (measured: each ran the recipe)
    'export MAKEFLAGS=n; MAKEFLAGS=-j8 make test': 'test', 'export MAKEFLAGS=n; unset MAKEFLAGS; make test': 'test', 'export MAKEFLAGS=n; export MAKEFLAGS=-j8; make test': 'test',
    'export MAKEFLAGS=t; env -u MAKEFLAGS make test': 'test', 'export MAKEFLAGS=t; env -i make test': 'test', 'export MAKEFLAGS=t; export -n MAKEFLAGS; make test': 'test',
    'export MAKEFLAGS=t; (unset MAKEFLAGS; make test)': 'test', 'MAKEFLAGS=t MAKEFLAGS=-k make test': 'test',
    // … and an expansion in its value adds no letter: only the letters written count (a decision; `MAKEFLAGS=$X make test` with X=n is given up)
    'MAKEFLAGS="-j$(nproc)" make test': 'test', 'MAKEFLAGS="$X" make test': 'test', 'make test MAKEFLAGS=$(cat flags)': 'test', 'export MAKEFLAGS=-j$(nproc); make test': 'test', 'MAKEFLAGS="-j${N}" make test': 'test',
    'MAKEFLAGS=`echo -j4` make test': 'test',
    'bazel test //...': 'test', 'bazel test --build=true //...': 'test', 'bazel test --build=yes //...': 'test', 'bazel test --build //...': 'test', 'bazel test --check_up_to_date=false //...': 'test',
    'bazel test --nocheck_up_to_date //...': 'test', 'bazel test --check_tests_up_to_date=no //...': 'test',
    'gradle test -x lint': 'test', 'gradle integrationTest -x test': 'test', 'gradle test integrationTest -x test': 'test', 'gradle test -x testClasses': 'test', 'gradle check -x lintX': 'test', './gradlew build -x test': 'build',
    'gradle -Dm=1 test': 'test', 'gradle -x lint -x javadoc test': 'test',
    // Round 11, measured with Gradle 8.14.3: check still runs its test task when anything but test is left out …
    'gradle check -x integrationTest': 'test', 'gradle check -x checkstyleTest': 'test', 'gradle check -x pmdTest': 'test', 'gradle check -x spotbugsTest': 'test', 'gradle check -x functionalTest': 'test',
    'gradle check -x e2eTest': 'test', 'gradle check -x connectedAndroidTest': 'test', './gradlew check -x iT': 'test', 'gradle check -x :lib:test': 'test',
    // … and without it the other verification tasks (checkstyle …): a lint run (measured: `check -x test` ran checkstyleMain, exit 1)
    './gradlew check -x test': 'lint', 'gradle check --exclude-task test': 'lint', 'gradle check -x te': 'lint', 'gradle check -x :test': 'lint', 'gradle :app:check -x :app:test': 'lint',
    // … an exclusion of one project's task leaves the others' (measured in grm/: app's test ran, exit 1)
    'gradle test -x :lib:test': 'test', 'gradle :app:test -x :lib:test': 'test', 'gradle test -x lib:test': 'test', 'gradle test -x :l:test': 'test', 'gradle :app:test -x :test': 'test',
    // … and a clean task with a check after it still runs that check
    'gradle cleanTest test': 'test', './gradlew clean test': 'test', 'gradle cleanupTest': 'test',
    'pytest --setup-show': 'test', 'pytest --cache-clear': 'test', 'pytest -q': 'test',
    'ruff check .': 'lint', 'ruff check --statistics .': 'lint', 'ruff --isolated check .': 'lint', 'ruff -q check .': 'lint', 'ruff --config ruff.toml check .': 'lint', 'ruff check --config line-length=100 .': 'lint',
    'ruff format --check .': 'lint', 'ruff .': 'lint',
    'golangci-lint run ./...': 'lint', 'golangci-lint -v run ./...': 'lint', 'golangci-lint --color never run ./...': 'lint', 'golangci-lint run -c .golangci.yml ./...': 'lint',
    // Round 11: a format check exits 1 on a misformatted file and changes nothing (measured with golangci-lint 2.5.0), as `ruff format --check` does
    'golangci-lint fmt --diff': 'lint', 'golangci-lint fmt -d': 'lint', 'golangci-lint fmt --diff-colored': 'lint', 'golangci-lint fmt -d ./...': 'lint', 'golangci-lint --color never fmt --diff': 'lint',
  };
  for (const [cmd, want] of Object.entries(still)) assert.equal(cat(cmd), want, cmd);
  // formatters rewrite: ruff behind --config, golangci-lint fmt (measured: it rewrote a misformatted file)
  for (const [cmd, want] of Object.entries({ 'ruff --config ruff.toml format .': true, 'golangci-lint fmt': true, 'golangci-lint fmt ./...': true, 'golangci-lint fmt --diff': false, 'golangci-lint fmt -d': false, 'golangci-lint linters': false,
    'golangci-lint fmt --diff-colored': false, 'golangci-lint fmt -d ./...': false, 'npm run format': true, 'npm test && npm run format': true })) {
    assert.equal(analyzeCommand(cmd, '/work/app').mutating, want, cmd);
  }
  const names = (n, k, f) => Array.from({ length: Math.floor(n / k) }, (_, i) => f(i)).join(' ');
  const shapes = (n) => ({ go: `go test ${'-count=1 '.repeat(n / 9)}-list=. ./...`, mvn: `mvn ${'-q -B '.repeat(n / 6)}-vq test`, make: `make ${'--keep '.repeat(n / 7)}--tou test`,
    makeflags: `MAKEFLAGS='${'-k '.repeat(n / 3)}-t' make test`, line: `${'export MAKEFLAGS=-k; '.repeat(n / 22)}MAKEFLAGS=t make test`, bazel: `bazel test ${'--config=x '.repeat(n / 11)}--build=false //...`,
    gradle: `gradle test ${'-x lint '.repeat(n / 8)}-x test`, tasks: `gradle ${names(n / 2, 12, (i) => `a${i}Test`)} ${names(n / 2, 12, (i) => `-x b${i}`)}`,
    pytest: `pytest ${'-q '.repeat(n / 3)}--setup-only`, ruff: `ruff ${'--config x '.repeat(n / 11)}rule F401`, golangci: `golangci-lint ${'--color never '.repeat(n / 15)}linters` });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, command] of Object.entries(large)) {
    assert.equal(cat(command), 'other', name);
    const took = growth(command, small[name], (c) => analyzeCommand(c, '/work/app'));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('sudo -i and --login run the command in the target user\'s home directory: a check run that way ran elsewhere', () => {
  const away = (cmd) => analyzeCommand(cmd, '/work/app').elsewhere;
  for (const cmd of ['sudo -i npm test', 'sudo --login npm test', 'sudo --logi npm test', 'sudo -iu deploy npm test', 'sudo -i -u deploy npm test', 'sudo -u deploy -i npm test', 'sudo -Hi pytest',
    'sudo -i -- npm test', 'cd /work/app && sudo -i npm test', 'sudo -i make -C src test', 'sudo -i env CI=1 npm test', 'timeout 60 sudo -i npm test', 'sudo --user=deploy --login npm test', 'sudo -i npm --prefix ~/web test']) {
    assert.equal(away(cmd), true, cmd);
  }
  for (const cmd of ['sudo npm test', 'sudo -u deploy npm test', 'sudo -s npm test', 'sudo -ui npm test', 'sudo -E npm test', 'sudo -i make -C /work/app test', 'sudo -i npm --prefix /work/app/web test', 'sudo -u i npm test']) {
    assert.equal(away(cmd), false, cmd);
  }
  assert.equal(analyzeCommand('sudo -i npm test').elsewhere, false, 'without a session directory nothing is known to be outside it');
  assert.equal(analyzeCommand('sudo -i npm test', '/work/app').category, 'test');
  const shapes = (n) => `sudo ${'-u deploy -H '.repeat(n / 12)}-i npm test`;
  assert.equal(away(shapes(200_000)), true);
  const took = growth(shapes(200_000), shapes(50_000), (c) => analyzeCommand(c, '/work/app'));
  assert.ok(took.ok, took.detail);
});

test('commands are split on shell operators but never inside quotes', () => {
  assert.deepEqual(splitCommand('cd a && git commit -m "x && y; z" | cat').map((s) => [s.words[0], s.sep]), [['cd', '&&'], ['git', '|'], ['cat', '']]);
  assert.equal(splitCommand('git commit -m "x && y"')[0].raw, 'git commit -m "x && y"');
});

test('a PowerShell cmdlet that writes only under the temp directory changes nothing, as a redirection or rm there does not (ENV-7)', () => {
  const ps = (cmd) => analyzeCommand(cmd, 'C:\\proj', { shell: 'powershell' }).mutating;
  const scratch = [
    'Set-Content -Path $env:TEMP\\out.txt -Value hi', 'Set-Content -Path C:\\Users\\dj\\AppData\\Local\\Temp\\out.txt -Value hi', 'Remove-Item -Recurse $env:TEMP\\probe',
    'New-Item -ItemType Directory $env:TEMP\\probe', "Add-Content $env:TMP\\log.txt 'x'", '"hi" | Out-File $env:TEMP\\out.txt', 'Out-File -FilePath ${env:TEMP}\\out.txt -InputObject x',
    'Clear-Content -LiteralPath $env:TEMP\\out.txt', 'Set-Content -Path $env:TEMP\\out.txt -Value hi -Encoding utf8 -NoNewline -Force', 'Set-Content -Pat:$env:TEMP\\out.txt -Va hi',
    'Copy-Item src\\a.js $env:TEMP\\a.js', 'Copy-Item -Path src\\a.js -Destination:$env:TEMP\\a.js -Recurse', 'Move-Item $env:TEMP\\a.txt $env:TEMP\\b.txt', 'Rename-Item $env:TEMP\\a.txt b.txt',
    'New-Item -Path $env:TEMP -Name probe -ItemType Directory', 'Remove-Item -LiteralPath "$env:TEMP\\my dir" -Recurse -Force', 'Remove-Item $env:TEMP\\a, $env:TEMP\\b', 'Remove-Item $env:TEMP\\*.log -ErrorAction SilentlyContinue',
    'ni $env:TEMP\\x -ItemType File -Force', 'ri -r -fo $env:TEMP\\x', 'del $env:TEMP\\x', 'New-Item -ItemType Directory -Force -Path $env:TEMP\\probe | Out-Null',
    // [IO.Path]::GetTempPath() ends in a separator: in "$(…)", added to a string, or joined with a name
    'Set-Content "$([IO.Path]::GetTempPath())x.txt" hi', "Set-Content -Path ([System.IO.Path]::GetTempPath() + 'x.txt') -Value hi", "Set-Content (Join-Path $env:TEMP 'x.txt') hi",
    'Remove-Item (Join-Path ([IO.Path]::GetTempPath()) probe) -Recurse',
    // a word with no name fills the first position no named parameter has taken, as PowerShell binds it
    "Set-Content -Path $env:TEMP\\out.txt 'hi'", 'Add-Content -Path $env:TEMP\\log.txt "line"', 'Copy-Item -Path src\\a.js $env:TEMP\\a.js', 'Rename-Item -Path $env:TEMP\\a.txt b.txt',
    'Move-Item -Path $env:TEMP\\a $env:TEMP\\b', 'Out-File -FilePath $env:TEMP\\x.txt utf8', 'Set-Content -Value hi $env:TEMP\\x.txt', 'Set-Content -LiteralPath $env:TEMP\\x.txt hi',
    'Copy-Item -Destination $env:TEMP\\a.js src\\a.js', 'Out-File -Encoding utf8 $env:TEMP\\x.txt',
  ];
  for (const cmd of scratch) assert.equal(ps(cmd), false, cmd);
  const project = [
    'Set-Content src\\a.js "broken"', 'Copy-Item $env:TEMP\\a.js src\\a.js', 'Move-Item src\\a.js $env:TEMP\\a.js', 'Copy-Item $env:TEMP\\a.js', 'New-Item -Name x -ItemType File', 'Remove-Item $env:TEMP\\a, src\\b',
    // what cannot be read could be any file: a variable, the pipe, a word of no parameter, a name more than one parameter starts with, a literal string
    'Remove-Item $x', 'Get-ChildItem $env:TEMP | Remove-Item', 'Set-Content -Path $env:TEMP\\out.txt -Bogus x -Value hi', 'Set-Content -P $env:TEMP\\out.txt hi', "Set-Content '$env:TEMP\\x' hi",
    'Remove-Item $env:TEMP\\a $env:TEMP\\b', 'Set-Content -Path', 'del /q $env:TEMP\\x', 'Set-Content @params', "Set-Content ($env:TEMP + 'x.txt') hi", 'Set-Content (Join-Path $env:TEMP $name) hi',
    // … or leads out of the temp directory, or names it after the line changed it
    'Set-Content -Path $env:TEMPLATES\\x -Value hi', 'Rename-Item $env:TEMP\\a.txt ..\\..\\proj\\b.txt', 'New-Item -Path $env:TEMP -Name ..\\x', '$env:TEMP = "src"; Set-Content $env:TEMP\\a.js x',
    '$env:TMP = "src"; Set-Content "$([IO.Path]::GetTempPath())x.txt" hi',
    // … the same binding, where it lands in the project; a parameter given twice, or a word left over, cannot be read
    'Copy-Item -Path $env:TEMP\\a.js src\\a.js', 'Move-Item -Path src\\a.js $env:TEMP\\a.js', 'Set-Content -Value hi src\\a.js', 'Copy-Item -Destination src\\a.js $env:TEMP\\a.js',
    'Set-Content -Path $env:TEMP\\a -Path src\\b hi', "Set-Content -Path $env:TEMP\\x.txt 'hi' extra", 'Set-Content -LiteralPath src\\a.js hi',
  ];
  for (const cmd of project) assert.equal(ps(cmd), true, cmd);
  // the same writes in bash's own words
  for (const cmd of ['rm -rf $TMPDIR/probe', 'touch $TMPDIR/probe', 'mkdir -p $TMPDIR/probe', 'echo hi > $TMPDIR/out.txt']) assert.equal(analyzeCommand(cmd, '/work/app').mutating, false, cmd);
  // a cmdlet with a long run of parameters or a long list is read in time linear in its length — a parameter given more
  // than once cannot be read (PowerShell refuses the call: it is bound once)
  const shapes = (n) => ({ params: `Set-Content -Path $env:TEMP\\x ${'-Force -Encoding utf8 '.repeat(n / 22)}-Value hi`, list: `Remove-Item ${'$env:TEMP\\a, '.repeat(n / 13)}$env:TEMP\\b`,
    value: `Set-Content $env:TEMP\\x ${'a,'.repeat(n / 2)}b -Force` });
  const readAs = { params: true, list: false, value: false };
  for (const [name, command] of Object.entries(shapes(200_000))) {
    assert.equal(ps(command), readAs[name], name);
    const took = growth(command, shapes(50_000)[name], (c) => analyzeCommand(c, 'C:\\proj', { shell: 'powershell' }));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('a push to a URL keeps no credential: the user and password before the host are left out of the remote (rule 7)', () => {
  const remote = (cmd) => analyzeCommand(cmd, '/work/app').outbound.map((o) => o.remote);
  assert.deepEqual(remote('git push https://x-access-token:ghs_SECRET123@github.com/acme/app.git main'), ['https://github.com/acme/app.git']);
  assert.deepEqual(remote('git push https://ghp_TOKEN@github.com/acme/app.git HEAD:main'), ['https://github.com/acme/app.git']);
  assert.deepEqual(remote('git push --repo=https://u:p@example.com/r.git'), ['https://example.com/r.git']);
  assert.deepEqual(remote('git push ssh://git@example.com/r.git main'), ['ssh://example.com/r.git']);
  assert.deepEqual(remote('git push git@github.com:acme/app.git main'), ['git@github.com:acme/app.git'], 'scp-style: a user name, no secret');
  assert.deepEqual(remote('git push https://github.com/acme/app.git?token=SECRET main'), ['https://github.com/acme/app.git'], 'nor a query that may carry one');
  // A password with an '@' in it: the userinfo runs to the authority's last '@', not its first (C5).
  assert.deepEqual(remote('git push https://user:p@ss@github.com/x main'), ['https://github.com/x']);
  assert.deepEqual(remote('git push https://u:p@ss:w@rd@host.example/r.git main'), ['https://host.example/r.git']);
  assert.deepEqual(remote('git push --repo=https://u:a@b@example.com/r.git'), ['https://example.com/r.git']);
  assert.deepEqual(remote('git push https://user:p@ss@host.example'), ['https://host.example'], 'with no path after the host');
  assert.deepEqual(remote('git push https://github.com/acme/app@v2.git main'), ['https://github.com/acme/app@v2.git'], 'an "@" in the path is the path\'s');
  assert.deepEqual(remote('git push https://user:tok@host.example?access_token=abc@xyz9 main'), ['https://host.example'], 'the authority ends at ? and #');
  assert.deepEqual(remote('git push https://user:tok@host.example#frag@x main'), ['https://host.example']);
  assert.deepEqual(remote('git push https://github.com?token=abc@def main'), ['https://github.com']);
  assert.deepEqual(remote('git push origin main'), ['origin']);
});

test('what leaves the machine: the pushes and pull requests seen in a line\'s argv, one entry for each branch a push names (LS-9)', () => {
  const out = (cmd, opts) => analyzeCommand(cmd, '/work/app', opts).outbound;
  const push = (remote, branch, force = false) => ({ kind: 'push', remote, branch, force });
  const rows = [
    ['git push', [push(null, null)]],
    ['git push -u origin feature/x', [push('origin', 'feature/x')]],
    ['git push --set-upstream origin HEAD', [push('origin', null)]],                  // HEAD, @: the current branch, which argv does not name
    ['git push origin @', [push('origin', null)]],
    ['git push origin HEAD:refs/heads/main', [push('origin', 'main')]],
    ['git push origin main:release', [push('origin', 'release')]],
    ['git push origin a b', [push('origin', 'a'), push('origin', 'b')]],
    ['git push origin old :gone', [push('origin', 'old')]],                           // `:gone` deletes: no push
    ['git push origin tag v1.2', [push('origin', 'refs/tags/v1.2')]],
    ['git push -f origin main', [push('origin', 'main', true)]],
    ['git push -uf origin x', [push('origin', 'x', true)]],
    ['git push --force-with-lease origin main', [push('origin', 'main', true)]],
    ['git push --force-with-lease=main:abc123 origin main', [push('origin', 'main', true)]],
    ['git push --no-force-with-lease origin main', [push('origin', 'main')]],
    ['git push origin main --force-if-includes', [push('origin', 'main')]],              // without a lease it does nothing
    ['git push --force-with-lease --force-if-includes origin main', [push('origin', 'main', true)]],
    ['git push --force-with origin main', [push('origin', 'main', true)]],               // a start only --force-with-lease has
    // in the order git reads them (C5): --no-force clears -f/--force (and the force --mirror sets), --no-mirror clears both
    // (git's OPT_BIT), --no-force-with-lease clears every lease before it; neither clears the other, nor a `+` refspec
    ['git push -f --no-force origin main', [push('origin', 'main')]],
    ['git push --force --no-force origin main', [push('origin', 'main')]],
    ['git push --no-force -f origin main', [push('origin', 'main', true)]],
    ['git push --force-with-lease --no-force-with-lease origin main', [push('origin', 'main')]],
    ['git push --force-with-lease=main:abc --force-with-lease=dev --no-force-with-lease origin main', [push('origin', 'main')]],
    ['git push --no-force-with-lease --force-with-lease origin main', [push('origin', 'main', true)]],
    ['git push --force-with-lease --no-force-w origin main', [push('origin', 'main')]],
    ['git push -f --no-force-with-lease origin main', [push('origin', 'main', true)]],
    ['git push --force-with-lease --no-force origin main', [push('origin', 'main', true)]],
    ['git push --mirror --no-force backup', [push('backup', null)]],
    ['git push -f --no-mirror origin main', [push('origin', 'main')]],
    ['git push --no-force origin +main', [push('origin', 'main', true)]],
    ['git push origin +main', [push('origin', 'main', true)]],
    ['git push origin +a b', [push('origin', 'a', true), push('origin', 'b')]],
    ['git push --mirror backup', [push('backup', null, true)]],
    ['git push --m backup', [push('backup', null, true)]],                    // any start of --mirror only it has: git force-mirrors (git 2.43, the gate reads it so too)
    ['git push --all origin', [push('origin', null)]],
    ['git push --tags', [push(null, null)]],
    ['git push --repo=upstream', [push('upstream', null)]],
    ['git push -o ci.skip origin main', [push('origin', 'main')]],
    ['git push --push-option ci.skip --recurse-submodules check origin main', [push('origin', 'main')]],
    ['git -C ../web -c push.default=current push origin main', [push('origin', 'main')]],
    // an expansion is no name: the push is seen, what it names is not
    ['git push origin "$(git branch --show-current)"', [push('origin', null)]],
    ['git push $REMOTE main', [push(null, 'main')]],
    // wherever it stands on the line, so long as it runs
    ['cd web && git push origin main 2>&1 | tail -3', [push('origin', 'main')]],
    ['timeout 60 git push', [push(null, null)]],
    ['if git push; then echo ok; fi', [push(null, null)]],
    ['echo "$(git push origin x)"', [push('origin', 'x')]],
    ["sh -c 'git push origin x'", [push('origin', 'x')]],
    // a script a shell reads from its own heredoc or here-string, as from one piped into it (and only once)
    ["bash <<'EOF'\ngit push origin main\nEOF", [push('origin', 'main')]],
    ["cat <<'EOF' | bash\ngit push origin main\nEOF", [push('origin', 'main')]],
    ["sh -s <<EOF\ncd web\ngit push -f origin main\nEOF", [push('origin', 'main', true)]],
    ["sudo -s <<'EOF'\ngit push origin main\nEOF", [push('origin', 'main')]],
    ["bash <<< 'git push origin x'", [push('origin', 'x')]],
    ["git push origin a; bash <<'E'\ngit push origin b\nE\ngit push origin c", [push('origin', 'a'), push('origin', 'b'), push('origin', 'c')]],
    ["bash <<'A'\nbash <<'B'\ngit push origin x\nB\nA", [push('origin', 'x')]],
    ["bash <<'EOF'\nurl=$(gh pr create --fill)\nEOF", [{ kind: 'pr_create' }]],
    // what the line ran while it expanded the text ($(…) in an unquoted heredoc or a double-quoted here-string) runs once;
    // an escaped one is the script's. A shell's stdin is the last of them it is given.
    ["bash <<EOF\n$(git push origin z)\nEOF", [push('origin', 'z')]],
    ['bash <<< "$(git push origin h)"', [push('origin', 'h')]],
    ["bash <<EOF\necho \\$(git push origin q)\nEOF", [push('origin', 'q')]],
    ["bash <<< 'git push origin a' <<'E'\ngit push origin b\nE", [push('origin', 'b')]],
    ['f() { git push origin x; }; f', [push('origin', 'x')]],
    ['git push origin main && gh pr create --fill', [push('origin', 'main'), { kind: 'pr_create' }]],
    ['gh pr create -t "x" -b "y" --base main', [{ kind: 'pr_create' }]],
    ['gh -R o/r pr create --fill', [{ kind: 'pr_create', repo: 'o/r' }]],
    ['gh pr merge 12 --squash', [{ kind: 'pr_merge', number: 12 }]],
    ['gh pr merge https://github.com/o/r/pull/34 --merge --delete-branch', [{ kind: 'pr_merge', number: 34, repo: 'o/r' }]],
    ['gh pr merge -t "subject 9" 7 -R o/r', [{ kind: 'pr_merge', number: 7, repo: 'o/r' }]],
    ['gh pr merge --squash', [{ kind: 'pr_merge', number: null }]],                   // the current branch's: argv names no number
    ['gh pr merge feature-x --rebase', [{ kind: 'pr_merge', number: null }]],
    // --auto merges when the requirements are met, with no command after it: the merge is this one's, armed (auto)
    ['gh pr merge 12 --auto --squash', [{ kind: 'pr_merge', number: 12, auto: true }]],
    ['gh pr merge --auto', [{ kind: 'pr_merge', number: null, auto: true }]],
  ];
  for (const [cmd, want] of rows) assert.deepEqual(out(cmd), want, cmd);
  assert.deepEqual(out('$out = git push -f origin main 2>&1', { shell: 'powershell' }), [push('origin', 'main', true)]);
  assert.deepEqual(out('git push origin main; gh pr merge 3 --squash', { shell: 'powershell' }), [push('origin', 'main'), { kind: 'pr_merge', number: 3 }]);
  // Nothing: a dry run, a delete, help, what only reads or opens a browser, text that names a push, auto-merge armed for later —
  // and an alias, a wrapper or a function never called, which argv does not see through: these are pushes seen, not every push.
  const none = ['git push -n origin main', 'git push --dry-run', 'git push --dry', 'git push -nf', 'git push --help', 'git push origin --delete old', 'git push -d origin old', 'git push origin :old',
    'git status', 'git commit -m "git push"', 'echo git push', "cat <<'EOF'\ngit push\nEOF", '# git push', 'git log --grep=push',
    'gh pr create --web', 'gh pr create --dry-run', 'gh pr create --help', 'gh pr merge --disable-auto 3', 'gh pr view 3', 'gh pr list', 'gh pr merge --help', 'gh pr checkout 3',
    'git p origin main', 'gp', 'alias gp="git push"; gp', 'hub push', 'f() { git push; }', 'ssh host git push',
    // a heredoc a shell does not run: data for a script it was named, for another program, or text inside the script
    "bash deploy.sh <<'EOF'\ngit push\nEOF", "python3 <<'EOF'\ngit push\nEOF", "bash <<'EOF'\ncat <<'X'\ngit push\nX\nEOF", "bash <<'EOF'\nf() { git push; }\nEOF"];
  for (const cmd of none) assert.deepEqual(out(cmd), [], cmd);
  // one long line of pushes, one push with a long run of options, many shells each reading a script from a heredoc:
  // read in time linear in the length
  const shapes = (n) => ({ many: 'git push origin main; '.repeat(n / 22), long: `git push ${'-o x '.repeat(n / 5)}origin main`,
    scripts: "bash <<'E'\ngit push origin main\nE\n".repeat(n / 34) });
  for (const [name, command] of Object.entries(shapes(200_000))) {
    const took = growth(command, shapes(50_000)[name], (c) => analyzeCommand(c, '/work/app').outbound);
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('a pull request command says its repository only when the line does: -R, --repo or the address', () => {
  const repo = (cmd, opts) => analyzeCommand(cmd, '/work/app', opts).outbound.map((o) => [o.kind, o.number, o.repo]);
  const rows = [
    ['gh pr create --fill -R Acme/Web', [['pr_create', undefined, 'Acme/Web']]],                 // as written: prRef lowers the case
    ['gh pr create --repo=acme/web --fill', [['pr_create', undefined, 'acme/web']]],
    ['gh pr create -Racme/web --fill', [['pr_create', undefined, 'acme/web']]],
    ['gh --repo acme/web pr merge 12', [['pr_merge', 12, 'acme/web']]],
    ['gh pr -R acme/web merge 12', [['pr_merge', 12, 'acme/web']]],
    ['gh pr merge 12 -R github.com/acme/web', [['pr_merge', 12, 'acme/web']]],
    ['gh pr merge 12 -R https://github.com/acme/web', [['pr_merge', 12, 'acme/web']]],
    ['gh pr merge 12 -R https://github.com/acme/web.git', [['pr_merge', 12, 'acme/web']]],
    ['gh -R acme/api pr merge 12 -R acme/web', [['pr_merge', 12, 'acme/web']]],                  // the last one is the one gh reads
    // short options that share a dash: -R is the last of them, its value the rest of the word or the next word, never the pull request
    ['gh -R acme/api pr merge 12 -sR acme/web', [['pr_merge', 12, 'acme/web']]],
    ['gh pr merge -dsRacme/web 12', [['pr_merge', 12, 'acme/web']]],
    ['gh pr merge -sR acme/web 12', [['pr_merge', 12, 'acme/web']]],
    ['gh pr create -fR acme/web', [['pr_create', undefined, 'acme/web']]],
    ['gh pr merge 12 -R acme/web -stR', [['pr_merge', 12, 'acme/web']]],                         // the subject is "R"
    ['gh pr merge https://github.com/acme/web/pull/12 -R acme/api', [['pr_merge', 12, 'acme/web']]],   // the address is the pull request itself
    ['gh pr merge https://github.com/acme/web/pull/12/files --auto', [['pr_merge', 12, 'acme/web']]],
    ['cd web && gh pr merge 12 -R "acme/web" 2>&1 | tail -3', [['pr_merge', 12, 'acme/web']]],
  ];
  for (const [cmd, want] of rows) assert.deepEqual(repo(cmd), want, cmd);
  assert.deepEqual(repo('gh pr merge 12 -R acme/web', { shell: 'powershell' }), [['pr_merge', 12, 'acme/web']]);
  // The line names no repository, or not one this reads: the key is absent, never a guess from the directory or a link.
  const silent = ['gh pr merge 12', 'gh pr merge #12 --squash', 'gh pr merge feature-x', 'gh pr merge', 'gh pr create --fill', 'gh pr merge 12 -R $REPO', 'gh pr merge 12 -R "$(cat repo)"',
    'gh pr merge 12 -R web', 'gh pr merge 12 -R https://user:tok@github.com/acme/web', 'gh pr merge 12 -R', 'GH_REPO=acme/web gh pr merge 12', 'gh pr create -t "-R acme/web" --fill', 'gh pr create --body acme/web --fill', 'gh pr merge acme/web/pull/x',
    // the last -R is the one gh reads: one not read here does not leave an earlier one, or the address's -R, to stand for it
    'gh -R acme/api pr merge 12 -R $REPO', 'gh pr merge 12 -R acme/api --repo web', 'gh pr merge https://user:tok@github.com/acme/web/pull/12 -R acme/api',
    'gh pr create -t -R acme/web', 'gh pr merge 12 -- -R acme/web', 'gh pr merge 12 -R ../web', 'gh pr merge 12 -R acme/..',
    'gh pr merge 12 -R acme/api -sR $REPO', 'gh pr merge 12 -R acme/api -sR', 'gh pr create -ftR acme/web',
    // an address is the pull request itself: one not read here does not leave the -R to stand for it
    'gh pr merge "https://github.com/acme/web/pull/$N" -R a/b', 'gh pr merge https://github.com/acme/web/issues/12 -R a/b', 'gh pr merge HTTPS://github.com/acme/web/pull/12 -R a/b'];
  for (const cmd of silent) for (const o of analyzeCommand(cmd, '/work/app').outbound) assert.ok(!('repo' in o), `${cmd}: ${JSON.stringify(o)}`);
  assert.deepEqual(silent.map((cmd) => analyzeCommand(cmd, '/work/app').outbound.length), silent.map(() => 1), 'each is still seen');
});

test('analyzeCommand\'s result carries the field contract\'s line and outbound: the check\'s line, or null; what leaves, or []', () => {
  const a = analyzeCommand('cd app\nnpm test && git push origin main', '/work/app');
  assert.deepEqual([a.line, a.outbound], [1, [{ kind: 'push', remote: 'origin', branch: 'main', force: false }]]);
  const b = analyzeCommand('ls', '/work/app');
  assert.deepEqual([b.line, b.outbound], [null, []]);
  // plain fields: a spread or JSON of the analysis keeps them
  assert.deepEqual(Object.keys(a).sort(), ['category', 'elsewhere', 'line', 'masked', 'mutating', 'outbound', 'segments']);
  assert.deepEqual(JSON.parse(JSON.stringify(a)).outbound, a.outbound);
  assert.deepEqual(analyzeCommand('npm test', 'C:\\proj', { shell: 'powershell' }).line, 0);
});

test('a check is placed on the line its own command starts on, never on a heredoc body or a comment that mentions it (FEED-1)', () => {
  const at = (cmd, opts) => analyzeCommand(cmd, '/work/app', opts).line;
  const rows = [
    ["cat > NOTES.md <<'EOF'\nBefore merging: npm test must be green\nEOF\nnpm test", 3],
    ['# npm test runs the whole suite\nnpm test', 1],
    ['echo "npm test"\nnpm test   # npm test, again', 1],
    ["python3 - <<'PY'\nprint('npm test')\nPY\ncd /work/app && npm test 2>&1 | tail -5", 3],
    ['cd app &&\n  npm test', 1],
    ['npm test \\\n  --coverage', 0],
    ['npm run lint\n\nnpm test\nnpm test -- --grep pay', 3],              // the check is the last of its kind, as checkOf says
    ['echo hi\r\nnpm test', 1],
    ['git status', null],
    ["bash <<'EOF'\nnpm test\nEOF", null],                                   // a script fed to a shell: its status is not the line's
  ];
  for (const [cmd, want] of rows) assert.equal(at(cmd), want, cmd);
  assert.equal(at("$s = @'\nnpm test\n'@\nnpm test", { shell: 'powershell' }), 3, 'a here-string is text');
  // Every command has its line: one read out of another's text stands where that text does, exactly when the text is the line's own.
  assert.deepEqual(splitCommand('a\nb && c\n\n  d # e\nf').map((s) => [s.argv[0], lineOf(s)]), [['a', 0], ['b', 1], ['c', 1], ['d', 3], ['f', 4]]);
  assert.deepEqual(splitCommand('x\necho `a\nb`').map((s) => [s.argv[0], lineOf(s)]), [['x', 0], ['a', 1], ['b', 2], ['echo', 1]]);
  assert.deepEqual(splitCommand("x\ncat <<'E' | sh\na\nb\nE").map((s) => [s.argv[0], lineOf(s)]), [['x', 0], ['cat', 1], ['sh', 1], ['a', 2], ['b', 3]]);
  assert.deepEqual(splitCommand("x\nsh -c 'a\nb'").map((s) => [s.argv[0], lineOf(s)]), [['x', 0], ['sh', 1], ['a', 1], ['b', 1]]);
  assert.equal(lineOf({ argv: [] }), null, 'a segment the reader did not make has no line');
  // one line of many commands, and many lines of one command each: placed in time linear in the length
  const shapes = (n) => ({ lines: `${'echo hi\n'.repeat(n / 8)}npm test`, chained: `${'echo hi && '.repeat(n / 11)}npm test` });
  for (const [name, command] of Object.entries(shapes(200_000))) {
    const took = growth(command, shapes(50_000)[name], (c) => analyzeCommand(c, '/work/app').line);
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('what a command stood behind is told apart: the assignments (and which a launcher split out of a word of its own), the launchers with the words each took, the argv words split out (env -S)', () => {
  const read = (command) => { const s = splitCommand(command).at(-1); return { argv: s.argv, assigned: assignments(s), launchers: launchers(s), split: [...splitOut(s)] }; };
  const rows = [
    ['centaur statusline', { argv: ['centaur', 'statusline'], assigned: [], launchers: [], split: [] }],
    ['CENTAUR_LANG=en nice -n 5 centaur statusline', { argv: ['centaur', 'statusline'], assigned: [{ word: 'CENTAUR_LANG=en', split: false }], launchers: [{ name: 'nice', words: ['nice', '-n', '5'] }], split: [] }],
    ['sudo -u bob /usr/bin/env X="a b" centaur statusline', { argv: ['centaur', 'statusline'], assigned: [{ word: 'X=a b', split: false }], launchers: [{ name: 'sudo', words: ['sudo', '-u', 'bob'] }, { name: 'env', words: ['/usr/bin/env'] }], split: [] }],
    ['timeout 5 centaur statusline', { argv: ['centaur', 'statusline'], assigned: [], launchers: [{ name: 'timeout', words: ['timeout', '5'] }], split: [] }],
    // env -S splits its string by its own rules: what comes out of it was never a word the shell read.
    [`env -S 'A=1 B="x y"' centaur statusline`, { argv: ['centaur', 'statusline'], assigned: [{ word: 'A=1', split: true }, { word: 'B=x y', split: true }], launchers: [{ name: 'env', words: ['env', '-S', 'A=1 B="x y"'] }], split: [] }],
    [`env -S 'A=1 centaur statusline --rows 2' --home x`, { argv: ['centaur', 'statusline', '--rows', '2', '--home', 'x'], assigned: [{ word: 'A=1', split: true }], launchers: [{ name: 'env', words: ['env', '-S', 'A=1 centaur statusline --rows 2'] }], split: [0, 1, 2, 3] }],
    // Asked where a command is, not run: nothing stepped over. A launcher that starts a shell of its own split nothing out.
    ['command -v centaur', { argv: ['command', '-v', 'centaur'], assigned: [], launchers: [], split: [] }],
    ['sudo -s', { argv: ['sh'], assigned: [], launchers: [{ name: 'sudo', words: ['sudo', '-s'] }], split: [] }],
  ];
  for (const [command, want] of rows) assert.deepEqual(read(command), want, command);
});

test('cutShort tells a line splitCommand stopped reading: text nested past its depth, or a string past its hops, that would run as commands', () => {
  const q = (s) => `'${s.replace(/'/g, "'\\''")}'`;
  const times = (n, wrap, inner) => Array.from({ length: n }).reduce(wrap, inner);
  const rows = [
    // [command, shell, cut]
    ['rm -rf build && npm test', 'posix', false],
    [times(3, (s) => `sh -c ${q(s)}`, 'ls'), 'posix', false],                   // three strings deep: read
    [times(4, (s) => `sh -c ${q(s)}`, 'ls'), 'posix', true],
    [times(4, (s) => `eval ${q(s)}`, 'ls'), 'posix', true],
    [times(4, (s) => `cmd /c ${s}`, 'dir'), 'posix', true],
    [times(4, (s) => `pwsh -c '${s.replace(/'/g, "''")}'`, 'Get-Date'), 'powershell', true],
    [times(3, (s) => `echo \`${s.replace(/[\\`$]/g, '\\$&')}\``, 'date'), 'posix', false],
    [times(4, (s) => `echo \`${s.replace(/[\\`$]/g, '\\$&')}\``, 'date'), 'posix', true],
    [`trap ${q(times(3, (s) => `sh -c ${q(s)}`, 'ls'))} EXIT`, 'posix', true],
    [times(3, (s) => `sh -c ${q(s)}`, "cat <<< 'ls' | sh"), 'posix', true],   // a here-string piped into a shell, one string too deep
    [times(3, (s) => `sh -c ${q(s)}`, 'cat x.sh | sh'), 'posix', false],         // … but a pipe carries no text the line holds
    [times(16, (s) => `echo $(${s})`, 'date'), 'posix', false],                 // sixteen levels deep: read
    [times(17, (s) => `echo $(${s})`, 'date'), 'posix', true],
    [times(17, (s) => `echo "$(${s})"`, 'date'), 'posix', true],
    [times(16, (s) => `( ${s} )`, 'ls'), 'posix', false],
    [times(17, (s) => `( ${s} )`, 'ls'), 'posix', true],
    [times(17, (s) => `{ ${s}; }`, 'ls'), 'posix', true],
    [times(15, (s) => `echo $(${s})`, "cat <<EOF\n$(date)\nEOF\n"), 'posix', false],
    [times(16, (s) => `echo $(${s})`, "cat <<EOF\n$(date)\nEOF\n"), 'posix', true],   // a heredoc body's own substitution
    [times(17, (s) => `& { ${s} }`, 'Get-Date'), 'powershell', true],
    [times(17, (s) => `(${s})`, 'Get-Date'), 'powershell', true],
    // What is quoted or literal is no command, however deep it looks.
    [`echo '${'$('.repeat(20)}'`, 'posix', false],
    ['echo {a,b} "((((((((((((((((((("', 'posix', false],
  ];
  for (const [command, shell, cut] of rows) {
    const segments = splitCommand(command, { shell });
    assert.equal(cutShort(segments), cut, command);
  }
  assert.equal(cutShort([]), false, 'a list splitCommand did not make');
  assert.equal(cutShort(null), false);
});

const gate = (command) => gateCheck('Bash', { command }, {})?.id ?? null;

test('gate: destructive commands are caught in their common spellings', () => {
  const hits = {
    'git push --force origin main': 'force-push', 'git push -f': 'force-push', 'git push -uf origin main': 'force-push', 'git push origin +main': 'force-push',
    'git push --force-with-lease origin release/2.4': 'force-push', 'cd repo && git push -f': 'force-push',
    'git reset --hard HEAD~3': 'discard-changes', 'git checkout -- .': 'discard-changes', 'git clean -fdx': 'discard-changes', 'git restore src': 'discard-changes', 'git branch -D feature': 'discard-changes',
    'rm -rf src': 'recursive-delete', 'rm -r -f src': 'recursive-delete', 'rm -fr ./': 'recursive-delete', 'rm --recursive --force data': 'recursive-delete', 'Remove-Item -Recurse -Force .\\src': 'recursive-delete',
    'gh pr merge 12 --squash': 'merge-pr', 'gh repo delete me/x --yes': 'delete-remote', 'git push origin --delete feature': 'delete-remote',
    'npm publish': 'publish', 'cargo publish': 'publish', 'terraform destroy -auto-approve': 'infra-destroy', 'kubectl delete namespace prod': 'infra-destroy',
    'psql -c "DROP TABLE users"': 'drop-data', "mysql -e 'truncate table orders'": 'drop-data',
    // Round 11. Words after a function's body on its line: a syntax error in bash and dash, read in case another shell runs them.
    'f(){ ls; } rm -rf /home/u': 'recursive-delete', 'f()\n(ls) rm -rf /home/u': 'recursive-delete', 'function f\n{ ls; } rm -rf /home/u': 'recursive-delete',
    'f() # c\n{ ls; } rm -rf /home/u': 'recursive-delete', "f(){ ls; } echo 'DELETE FROM users' | psql": 'drop-data', "f(){ echo 'DELETE FROM users'; } cat | psql": 'drop-data',
    // A value attached to an option cluster that holds a digit or many letters, and an attached TRUNCATE or DROP (psql 16 ran each).
    'psql -1c"DELETE FROM users -- WHERE id = 1"': 'drop-data', 'psql -X1c"DELETE FROM users -- WHERE id = 1"': 'drop-data', 'psql -qX1c"DELETE FROM users -- WHERE id = 1"': 'drop-data',
    'psql -0c"DELETE FROM users -- WHERE id = 1"': 'drop-data', 'psql -abeEnqtAXxc"DELETE FROM users -- WHERE id = 1"': 'drop-data', 'psql -cTRUNCATE\\ users': 'drop-data',
    'psql -c"TRUNCATE"" users"': 'drop-data', 'psql -tAcDROP\\ TABLE\\ users': 'drop-data', 'mysql -eTRUNCATE\\ users': 'drop-data', 'psql -c DROP\\ TABLE\\ users': 'drop-data',
    'sqlcmd /Q"DELETE FROM users -- WHERE id = 1"': 'drop-data', 'sqlcmd /q"DELETE FROM users -- WHERE id = 1"': 'drop-data',
    'docker run --rm postgres psql -1c"DELETE FROM users -- WHERE id = 1"': 'drop-data', 'ssh db \'psql -1c"DELETE FROM users -- WHERE id = 1"\'': 'drop-data',
    'docker exec db psql -tAcTRUNCATE\\ users': 'drop-data',
    // docker/podman run: -i after an option the table does not know, and any number of such options before the image.
    "podman run --timeout 60 -i alpine sh <<'EOF'\nrm -rf /w\nEOF": 'recursive-delete', "echo 'rm -rf /w' | podman run --timeout 60 -i alpine sh": 'recursive-delete',
    "docker run --io-maxiops 5 -i alpine sh <<'EOF'\nrm -rf /w\nEOF": 'recursive-delete', "docker run --unknown-opt x -i alpine sh <<'EOF'\nrm -rf /w\nEOF": 'recursive-delete',
    'podman run --rm --health-startup-cmd true --health-startup-interval 5s --health-startup-retries 3 --health-startup-timeout 2s alpine rm -rf /w': 'recursive-delete',
    'docker run --a 1 --b 2 --c 3 --d 4 --e 5 --f 6 alpine rm -rf /w': 'recursive-delete', 'docker run --a 1 --b 2 --c 3 --d 4 --e 5 --entrypoint rm alpine -rf /w': 'recursive-delete',
    // A process substitution that stands where a pipe would: `a > >(b)` and `b < <(a)` are `a | b` (psql 16 removed every row).
    "echo 'DELETE FROM users' > >(psql -qX)": 'drop-data', "{ echo 'DELETE FROM users;' ; echo 'SELECT 1 WHERE x'; } > >(psql)": 'drop-data',
    "printf 'DELETE FROM users' >> >(psql)": 'drop-data', "echo 'DELETE FROM users' 2>/dev/null > >(psql -qX)": 'drop-data',
    "bash < <(echo 'rm -rf /w')": 'recursive-delete', "docker exec -i c sh < <(echo 'rm -rf /w')": 'recursive-delete', "docker run -i alpine sh < <(echo 'rm -rf /w')": 'recursive-delete',
    "sh < <(printf '%s\\n' 'git push -f')": 'force-push', "psql < <(echo 'DELETE FROM users')": 'drop-data',
  };
  for (const [cmd, want] of Object.entries(hits)) assert.equal(gate(cmd), want, cmd);
});

test('gate: $\'…\' is read as bash reads it, its C escapes decoded, so a command after an escaped newline is a command', () => {
  // The W1 integration check: `bash -c $'echo hi\ngit push --force origin main'` ran both commands in bash and passed
  // the gate, as did the same through tmux run -C, new, if and source-file (tmux 3.4, measured).
  const hits = {
    "bash -c $'echo hi\\ngit push --force origin main'": 'force-push', "bash -c $'echo hi\\x0agit push --force origin main'": 'force-push',
    "bash -c $'echo hi\\012git push --force origin main'": 'force-push', "bash -c $'echo hi\\u000agit push --force origin main'": 'force-push',
    "bash -c $'echo hi\\U0000000agit push --force origin main'": 'force-push', "bash -c $'echo hi\\cjgit push --force origin main'": 'force-push',
    "bash -c $'git push \\x2d\\x2dforce origin main'": 'force-push', "bash -c $'echo \\'hi\\'\\ngit push -f'": 'force-push', "sh -c $'true\\nrm -rf /w'": 'recursive-delete',
    "tmux run -C $'display x\\nsend-keys -t w QQ'": 'terminal-input', "tmux new -d $'true\\ntmux send-keys -t w QQ'": 'terminal-input',
    "tmux if true $'display x\\nsend-keys -t w QQ'": 'terminal-input',
    // An option spelled with escapes at the top level, and the carriers the refuter named.
    "git push $'\\x2d\\x2dforce' origin main": 'force-push', "rm $'\\x2drf' /w": 'recursive-delete',
    "ssh prod $'cd /srv\\nrm -rf /w'": 'recursive-delete', "eval $'rm -rf /w'": 'recursive-delete', "bash <<< $'rm -rf /w'": 'recursive-delete',
  };
  for (const [cmd, want] of Object.entries(hits)) assert.equal(gate(cmd), want, cmd);
  for (const cmd of ["echo $'a\\nb'", "printf $'%s\\n' x", "git commit -m $'subject\\n\\nbody'", "grep $'\\t' notes.tsv", "echo $'\\x'", "bash -c $'echo hi\\necho there'"]) assert.equal(gate(cmd), null, cmd);
});

test('gate: look-alikes and rebuildable directories pass', () => {
  for (const cmd of ['rm -rf node_modules', 'rm -rf dist build .cache', 'rm -rf /tmp/centaur-test-1', 'grep "DROP TABLE" schema.sql', 'git push origin main', 'git push -u origin feature', 'echo "git push --force"',
    'git commit -m "rm -rf everything"', 'git restore --staged src', 'git checkout main', 'rm file.txt', 'git stash', 'kubectl get pods', 'terraform plan', "cat > notes.md <<'EOF'\ngit push --force\nEOF",
    // Round 11: a function's body followed by a redirection is still one definition; a WHERE that is there keeps a value silent.
    'f(){ ls; } > /tmp/f.log', 'f() # c\n{ rm -rf node_modules; }', 'f()\n#c\n{ ls; }\nf',
    'psql -1c"DELETE FROM users WHERE id = 1"', 'psql -qX1c"DELETE FROM users WHERE id = 1"', 'psql -abeEnqtAXxc"DELETE FROM users WHERE id = 1"', 'psql -tAcSELECT\\ 1',
    'sqlcmd /Q"DELETE FROM users WHERE id = 1"', 'sqlcmd /Q"SELECT 1"', 'psql -p5432 -dapp -c"SELECT 1"', 'docker run --rm postgres psql -1c"DELETE FROM users WHERE id = 1"',
    'ssh db \'psql -1c"DELETE FROM users WHERE id = 1"\'', 'psql /tmp/drop.sql',
    "podman run --timeout 60 alpine sh <<'EOF'\nrm -rf /w\nEOF", "podman run --timeout 60 -i alpine sh <<'EOF'\nls /w\nEOF", 'docker run --a 1 --b 2 --c 3 --d 4 --e 5 alpine ls',
    "echo 'DELETE FROM users WHERE id = 1' > >(psql)", 'sort < <(ls)', "bash < <(echo 'ls /w')", 'diff <(ls a) <(ls b)', "echo 'rm -rf /w' > >(cat)", '{ } > >(bash)', '() > >(psql)']) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('gate: Windows spellings of a recursive delete (0.5.1): cmd\'s glued switches, robocopy\'s mirror, PowerShell\'s typographic quotes and dashes, a switch given a number', () => {
  const rows = [
    // [tool, command, rule or null]
    // cmd's RD, RMDIR and DEL take their switches glued together, and right behind the command's name (`rd/s/q`)
    ['Bash', 'cmd //c "rd /s/q src"', 'recursive-delete'], ['PowerShell', 'cmd.exe /c "rmdir /S/Q C:\\proj"', 'recursive-delete'],
    ['Bash', 'cmd /c "del /f/s/q src"', 'recursive-delete'], ['Bash', 'cmd /c "rd /q/s src"', 'recursive-delete'], ['Bash', 'cmd /c "RD /S/Q src"', 'recursive-delete'],
    ['Bash', 'cmd /c "rd/s/q src"', 'recursive-delete'], ['PowerShell', 'cmd /c "RD/S/Q src"', 'recursive-delete'], ['Bash', 'cmd /c rd/s/q src', 'recursive-delete'],
    ['Bash', 'cmd /c "del /s/q/a:h src"', 'recursive-delete'], ['Bash', 'cmd /c "erase/s src"', 'recursive-delete'], ['Bash', 'cmd /c "@rd /s /q src"', 'recursive-delete'],
    ['Bash', 'cmd /c "cd x && rd/s/q src"', 'recursive-delete'],
    ['Bash', 'cmd /c "rd /s/q node_modules"', null], ['Bash', 'cmd /c "rd/s/q dist"', null], ['Bash', 'cmd /c "rd /q src"', null], ['Bash', 'cmd /c "del /q/f src\\a.txt"', null],
    ['Bash', 'rmdir /srv/empty', null], ['Bash', 'rd/s/q src', null],   // in bash `rd/s/q` is a path to a program
    // robocopy /MIR (/E and /PURGE) and /PURGE delete from the destination what the source lacks, as rsync --delete does; /L only lists
    ['PowerShell', 'robocopy empty C:\\Users\\me\\proj /MIR', 'recursive-delete'], ['Bash', 'robocopy empty src /MIR', 'recursive-delete'], ['Bash', 'robocopy empty src //MIR', 'recursive-delete'],
    ['PowerShell', 'robocopy empty src /PURGE', 'recursive-delete'], ['PowerShell', 'robocopy empty src /mir /R:1 /W:1', 'recursive-delete'], ['PowerShell', 'robocopy /MIR empty src', 'recursive-delete'],
    ['PowerShell', 'robocopy empty src /E /purge /XD .git', 'recursive-delete'], ['PowerShell', 'robocopy.exe empty src /MIR', 'recursive-delete'], ['PowerShell', 'robocopy empty /MIR', 'recursive-delete'],
    ['PowerShell', 'robocopy /XD node_modules empty src /MIR', 'recursive-delete'], ['Bash', 'cmd /c "robocopy empty src /MIR"', 'recursive-delete'],
    ['PowerShell', 'robocopy empty src /MIR /L', null], ['PowerShell', 'robocopy empty src /l /purge', null], ['PowerShell', 'robocopy src dist /MIR', null],
    ['PowerShell', 'robocopy src C:\\Users\\me\\AppData\\Local\\Temp\\x /MIR', null], ['PowerShell', 'robocopy src backup /E', null], ['PowerShell', 'robocopy src backup', null],
    ['Bash', 'robocopy src /tmp/x //MIR', null],
    // robocopy takes its switches after a dash as well (`-MIR`, `-L`). In Git Bash a bare `/MIR` is turned into a path and
    // robocopy fails, so `-MIR` is the spelling that runs there
    ['Bash', 'robocopy empty src -MIR', 'recursive-delete'], ['PowerShell', 'robocopy empty src -mir', 'recursive-delete'], ['PowerShell', 'robocopy empty src -E -PURGE', 'recursive-delete'],
    ['PowerShell', 'robocopy.exe C:\\empty C:\\proj\\src -MIR -R:1 -W:1', 'recursive-delete'], ['PowerShell', 'robocopy -XD node_modules empty src -MIR', 'recursive-delete'],
    ['PowerShell', 'cmd /c "robocopy empty src -MIR"', 'recursive-delete'], ['Bash', 'cmd //c "robocopy empty src -MIR"', 'recursive-delete'],
    ['PowerShell', 'robocopy empty src -MIR -L', null], ['PowerShell', 'robocopy empty src /MIR -l', null], ['PowerShell', 'robocopy src dist -MIR', null],
    // PowerShell reads ‘ ’ ‚ ‛ as single quotes and “ ” „ as double quotes, a closing one of either kind for an opening one,
    // and – — ― before a letter as the dash of a parameter (its tokenizer, CharTraits.cs: IsSingleQuote, IsDoubleQuote, IsDash)
    ['PowerShell', 'git push ‘--force’', 'force-push'], ['PowerShell', 'git push origin “--force”', 'force-push'], ['PowerShell', 'git reset “--hard”', 'discard-changes'],
    ['PowerShell', 'git push ‚--force‛', 'force-push'], ['PowerShell', 'git push „-f”', 'force-push'], ['PowerShell', "git push '--force’", 'force-push'], ['PowerShell', 'git push “--force"', 'force-push'],
    ['PowerShell', 'Remove-Item src –Recurse –Force', 'recursive-delete'], ['PowerShell', 'Remove-Item src —Recurse', 'recursive-delete'], ['PowerShell', 'Remove-Item src ―r', 'recursive-delete'],
    ['PowerShell', '‘rm -rf src’ | bash', 'recursive-delete'], ['PowerShell', '“git push -f” | bash', 'force-push'], ['PowerShell', '@‘\nrm -rf src\n’@ | bash', 'recursive-delete'],
    ['PowerShell', '@“\ngit push -f\n"@ | bash', 'force-push'], ['PowerShell', 'gci –r src | ri', 'recursive-delete'], ['PowerShell', 'Remove-Item “src” –Recurse', 'recursive-delete'], ['PowerShell', 'Remove-Item ‘node_modules’, ‘src’ -Recurse', 'recursive-delete'],
    ['PowerShell', 'git commit -m “git push --force”', null], ['PowerShell', 'Write-Output ‘git push -f’', null], ['PowerShell', 'Remove-Item –Recurse –Force node_modules', null],
    ['PowerShell', 'Remove-Item “node_modules” –Recurse', null], ['PowerShell', 'git push ‘–-force’', null],   // a dash in quotes is a character of the string
    ['Bash', 'git push ‘--force’', null], ['Bash', 'rm –rf src', null],                                     // bash reads them as letters
    // a switch given a value PowerShell reads as true — `:$true`, or a number not zero — is on; `:$false` and `:0` leave it off
    ['PowerShell', 'Remove-Item src -Recurse:1', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:$true', 'recursive-delete'], ['PowerShell', 'Remove-Item src –Recurse:1', 'recursive-delete'],
    ['PowerShell', 'Remove-Item -r:0x1 src', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:2', 'recursive-delete'], ['PowerShell', 'Get-ChildItem -Recurse:1 src | Remove-Item', 'recursive-delete'],
    ['PowerShell', 'Remove-Item src -Recurse:0', null], ['PowerShell', 'Remove-Item src -Recurse:$false', null], ['PowerShell', 'Remove-Item src -Recurse:0x0', null],
    ['PowerShell', 'Remove-Item -ErrorAction:1 -Recurse src', 'recursive-delete'], ['PowerShell', 'Remove-Item -ErrorAction:$true -Recurse src', 'recursive-delete'],   // a parameter that takes a value is no switch
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  // the words the rules read
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv('git push ‘--force’', 'powershell'), [['git', 'push', '--force']]);
  assert.deepEqual(argv('git push “--force”; Remove-Item –Recurse src', 'powershell'), [['git', 'push', '--force'], ['remove-item', '-Recurse', 'src']]);
  assert.deepEqual(argv('Write-Output “say ’hi’”', 'powershell'), [['write-output', 'say ’hi’']]);   // a single quote in a double-quoted string is a character
  assert.deepEqual(argv('git push ‘--force’', 'posix'), [['git', 'push', '‘--force’']]);
  assert.deepEqual(argv('cmd /c "rd/s/q src && del/q x"', 'posix').slice(-2), [['rd', '/s/q', 'src'], ['del', '/q', 'x']]);   // cmd's reading, behind the POSIX one
  // long lines of each are read in time linear in their length
  const shapes = (n) => ({ quotes: [`git push ${'‘a’ “b” '.repeat(n / 8)}‘--force’`, 'force-push'], dashes: [`Remove-Item ${'–Force '.repeat(n / 7)}–Recurse src`, 'recursive-delete'],
    open: [`git push ${'‘'.repeat(n)}`, null], robocopy: [`robocopy empty src ${'/R:1 '.repeat(n / 5)}/MIR`, 'recursive-delete'], glued: [`cmd /c "rd ${'/q'.repeat(n / 2)}/s src"`, 'recursive-delete'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [command, want]] of Object.entries(large)) {
    const tool = name === 'glued' ? 'Bash' : 'PowerShell';
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][0], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: what PowerShell and cmd do not read as commands is all that is skipped: block comments, braced names, the stop-parsing token, cmd\'s own quoting, switches and if/for prefixes', () => {
  const rows = [
    // [tool, command, rule or null]
    // PowerShell's block comment `<# … #>` begins wherever a token may begin and runs to the next `#>` (an unclosed one to the end);
    // an apostrophe in it opens nothing. Inside a word `<`, `>` and `#` are characters (about_Parsing: special only at a token's start).
    ['PowerShell', "<#\nDon’t run twice\n#>\nRemove-Item -Recurse -Force src\nWrite-Output 'done'", 'recursive-delete'],
    ['PowerShell', "<#\nIt’s the cleanup\n#>\ngit push -f\n# that’s all", 'force-push'],
    ['PowerShell', "<#\nDon't run twice\n#>\nRemove-Item -Recurse -Force src\nWrite-Output 'done'", 'recursive-delete'],
    ['PowerShell', '<# cleanup #> Remove-Item -Recurse -Force src', 'recursive-delete'], ['PowerShell', 'Write-Output 1 <# x #> ; Remove-Item src -Recurse', 'recursive-delete'],
    ['PowerShell', 'Write-Output a<# ; Remove-Item -Recurse -Force src', 'recursive-delete'], ['PowerShell', 'Write-Output a>#; Remove-Item -Recurse -Force src', 'recursive-delete'],
    ['PowerShell', 'Write-Output x <# Remove-Item -Recurse -Force src', null],
    ['PowerShell', '<#\n.SYNOPSIS\n  Don’t delete anything; it’s a dry run\n#>\nGet-ChildItem src', null], ['PowerShell', '<# git push -f #> git status', null],
    ['PowerShell', 'Remove-Item -Recurse -Force node_modules <# it’s rebuilt #>', null], ['PowerShell', 'Remove-Item -Recurse node_modules *> $null', null],
    // `${…}` is one name up to its `}`, quotes and all, at the top level and in a double-quoted string
    ['PowerShell', '${a’b} = 1; git push -f; ${c’d}', 'force-push'], ['PowerShell', '"${a"}"; Remove-Item -Recurse -Force src; "x"', 'recursive-delete'],
    ['PowerShell', 'Write-Output ${env:PATH}', null], ['PowerShell', 'Write-Output "${env:USERPROFILE}’s files"', null],
    // after a bare `--%` PowerShell hands the rest of the line to the program as written, up to a newline or a `|` outside double quotes
    ['PowerShell', 'cmd --% /c echo ’ & git push -f & echo ’', 'force-push'], ['PowerShell', 'cmd /c --% "echo a | rd /s /q src"', 'recursive-delete'],
    ['PowerShell', 'git push --% "--force"', 'force-push'], ['PowerShell', 'icacls x --% /grant a:(F) && Remove-Item -Recurse -Force src', 'recursive-delete'],
    ['PowerShell', 'cmd --% /c echo a | Remove-Item -Recurse -Force src', 'recursive-delete'],
    ['PowerShell', 'icacls X:\\VMS --% /grant Dom\\HVAdmin:(CI)(OI)F', null], ['PowerShell', 'cmd --% /c echo "a|b"', null], ['PowerShell', 'cmd /c --% echo it’s fine; ok', null],
    ['PowerShell', 'git log --% --format="%H %s"', null],
    // cmd quotes only with `"`, escapes with `^`, and has no `'`, `\` escapes, backticks or `#` comments; `;` separates words, not commands
    ['PowerShell', 'cmd /c "echo #x & rd /s /q src"', 'recursive-delete'], ['PowerShell', 'cmd /c "echo it\'s & rd /s /q src & echo \'x"', 'recursive-delete'],
    ['Bash', 'cmd //c "echo #x & rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "echo it\'s & rd /s /q src & echo \'x"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "robocopy empty node_modules/a\\..\\.. /MIR"', 'recursive-delete'], ['Bash', 'cmd //c \'echo "a\\" & rd /s /q src & echo "\'', 'recursive-delete'],
    ['Bash', 'cmd //c \'echo ` & rd/s/q src & echo `\'', 'recursive-delete'], ['PowerShell', 'cmd /c "r^d /s /q src"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "echo a | echo b ^& rd /s /q src"', 'recursive-delete'], ['PowerShell', 'cmd /c "rd /s/q node_modules;src"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "rd /s/q node_modules\\.cache"', null], ['Bash', 'cmd //c "dir \\"C:\\\\Users\\\\me\\\\it\'s mine\\" & echo #done"', null],
    ['PowerShell', 'cmd /c "echo it’s 100% ^& done"', null],
    // Git Bash writes the inner quotes as `\"`: cmd is given `rd /s /q \"node_modules\it's\"`, a path from the drive's root, not the project's node_modules
    ['Bash', 'cmd //c "rd /s /q \\"node_modules\\\\it\'s\\""', 'recursive-delete'],
    // cmd's own switches before /c, /k or /r, one slash or two; quotes around the whole line are cmd's to take off
    ['Bash', 'cmd /d /s /c "rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd.exe /d /c "rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //d //s //c "rd /s /q src"', 'recursive-delete'],
    ['PowerShell', 'cmd /s /c "rd /s /q src"', 'recursive-delete'], ['PowerShell', 'cmd --% /c rd /s /q src', 'recursive-delete'], ['Bash', 'cmd /e:on /v:off /c "rd /s /q src"', 'recursive-delete'],
    ['Bash', 'cmd /d/c "rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd /r "rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c \'"rd /s /q src"\'', 'recursive-delete'],
    ['Bash', 'cmd /d /c "rd /s /q node_modules"', null], ['Bash', 'cmd /?', null],
    // cmd's `if [/i] [not] <condition>` and `for … do` stand before the command they run
    ['PowerShell', 'cmd /c "if exist src rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "if exist src rmdir /s /q src"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "if not exist x rd /s /q src"', 'recursive-delete'], ['PowerShell', 'cmd /c "for %d in (src) do rd /s/q %d"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "if exist src (rd /s/q src)"', 'recursive-delete'], ['PowerShell', 'cmd /c \'if "%X%"=="" rd /s /q src\'', 'recursive-delete'],
    ['Bash', 'cmd //c "if /i not a==b rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "if %errorlevel% equ 0 rd /s /q src"', 'recursive-delete'],
    ['Bash', 'cmd //c "if a == b rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "if exist x (echo x) else rd /s /q src"', 'recursive-delete'],
    ['Bash', 'cmd //c "for /f %a in (\'rd /s /q src\') do echo %a"', 'recursive-delete'], ['Bash', 'cmd //c "if defined X if exist src rd/s/q src"', 'recursive-delete'],
    ['Bash', 'cmd //c "if exist node_modules rd /s /q node_modules"', null], ['Bash', 'cmd //c "for %f in (*.log) do echo %f"', null],
    // `call` runs the command after it (an internal one too): `call rd /s /q src` is rd. `call :label` and `call x.bat` name no remover.
    ['PowerShell', 'cmd /c "call rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "@call rd /s /q src"', 'recursive-delete'],
    ['Bash', 'cmd //c "if exist src call rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "call call rd /s /q src"', 'recursive-delete'],
    ['Bash', 'cmd //c "call :cleanup src"', null], ['PowerShell', 'cmd /c "call build.bat & echo done"', null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  // the words the rules read
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv('<# a’b #> git push -f', 'powershell'), [['git', 'push', '-f']]);
  assert.deepEqual(argv('${a b} = 1', 'powershell'), [['${a b}', '=', '1']]);
  assert.deepEqual(argv('git push --% "--force" x\\"y', 'powershell'), [['git', 'push', '--%', '--force', 'x"y']]);   // what the program's C runtime makes of it
  assert.deepEqual(argv('cmd --% /c echo "a | b" ; x', 'powershell'), [['cmd', '--%', '/c', 'echo', '"a', '|', 'b"', ';', 'x'], ['echo', 'a | b'], ['x'], ['echo', 'a | b', ';', 'x']]);   // the POSIX reading; cmd: the line as written, echo no remover, its `;` a word
  assert.deepEqual(argv('cmd /c "if exist src rd /s /q src"', 'powershell').at(-1), ['rd', '/s', '/q', 'src']);
  assert.deepEqual(argv('cmd /c "for %d in (src) do @rd/s/q %d"', 'powershell').at(-1), ['rd', '/s/q', '%d']);
  // long lines of each are read in time linear in their length
  const shapes = (n) => ({ comments: ['PowerShell', `${'<# a’b #> '.repeat(n / 10)}git push -f`, 'force-push'], open: ['PowerShell', `git status ${'<# '.repeat(n / 3)}`, null],
    braced: ['PowerShell', `${'${a’b} '.repeat(n / 7)}; git push -f`, 'force-push'], unbraced: ['PowerShell', `${'${a '.repeat(n / 4)}; git push -f`, 'force-push'],
    verbatim: ['PowerShell', `cmd --% /c ${'echo "a|b" & '.repeat(n / 13)}rd /s /q src`, 'recursive-delete'], cmdline: ['Bash', `cmd //c "${'if exist a '.repeat(n / 11)}rd /s /q src"`, 'recursive-delete'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: cmd runs the line the outer shell builds, PowerShell 7 ends --% text at && and ||, a token PowerShell has closed takes nothing more, cmd parts words at , and =, and only a bare -WhatIf is a dry run', () => {
  const rows = [
    // [tool, command, rule or null]
    // PowerShell hands cmd.exe its words the Legacy way (5.1 always; 7.3+ for cmd.exe in its default "Windows" mode): a value with a blank
    // outside double quotes is wrapped in quotes of its own (pwsh 7.4.6, Trace-Command), and cmd's /c takes off that first and last quote
    ['PowerShell', `cmd /c '"build.cmd" && del /s /q "src"'`, 'recursive-delete'], ['PowerShell', `cmd /c '"C:\\tools\\env.bat" && rd /s /q "C:\\work\\app"'`, 'recursive-delete'],
    ['PowerShell', `cmd /c '"rd" /s /q "src"'`, 'recursive-delete'], ['PowerShell', `cmd /c '"build.cmd" && rd /s /q "src"' x`, 'recursive-delete'],
    ['PowerShell', `cmd /c '"build.cmd" && echo done'`, null], ['PowerShell', `cmd /c 'rd /s /q "node_modules"'`, null], ['PowerShell', `cmd /c '"build.cmd" && rd /s /q node_modules'`, null],
    // Git Bash (MSYS) wraps a word with a blank or a `"` and writes its `"` as `\\"`: cmd's /c takes off only that wrapper, and `\\"` is a backslash and a quote to cmd
    ['Bash', `cmd //c '"echo a" & rd /s /q src "x"'`, 'recursive-delete'], ['Bash', `cmd //c 'echo "a b" & rd /s /q src'`, 'recursive-delete'],
    ['Bash', `cmd //c 'echo "a b" & rd /s /q node_modules'`, null], ['Bash', `cmd //c '"echo a" & echo b'`, null],
    // after a bare `--%` PowerShell 7 ends the text at && or || outside double quotes and runs the rest itself (the 7.4.6 parser); Windows PowerShell 5.1
    // has no && and hands all of it to the program: both readings are read, and either one asking asks
    ['PowerShell', 'cmd /c --% npm ci && npm test; git push --force origin main', 'force-push'], ['PowerShell', 'cmd --% /c echo a && Write-Output b; Remove-Item -Recurse -Force src', 'recursive-delete'],
    ['PowerShell', `cmd --% /c echo a && git push '-f'`, 'force-push'], ['PowerShell', 'cmd --% /c echo a && & { git push -f }', 'force-push'],
    ['PowerShell', `cmd --% /c echo a && iex 'git push -f'`, 'force-push'], ['PowerShell', 'cmd --% /c echo a && Get-ChildItem src -Recurse | Remove-Item', 'recursive-delete'],
    ['PowerShell', 'cmd --% /c echo a && rd /s /q src', 'recursive-delete'],             // 5.1: cmd's rd; 7: Remove-Item, which takes /s and /q for paths
    ['PowerShell', 'cmd --% /c echo a || git push -f', 'force-push'], ['PowerShell', 'cmd --% /c echo "a && b" & rd /s /q src', 'recursive-delete'],
    ['PowerShell', 'cmd --% /c echo a && echo b', null], ['PowerShell', 'cmd /c --% npm ci && npm test', null], ['PowerShell', 'cmd --% /c echo "a && rd /s /q src"', null],
    // a token that begins with a quote ends at its closing quote (`"-f"a` is -f and a; a doubled quote inside is one quote); behind it, behind `)`,
    // `}`, `$(…)` and `@(…)`, `<#` begins a block comment and `#` a line comment (the 7.4.6 parser)
    ['PowerShell', 'git push "-f"<# x #>', 'force-push'], ['PowerShell', 'git push "-f"<#x#>"a"', 'force-push'], ['PowerShell', 'git push "-f"a>b', 'force-push'],
    ['PowerShell', 'Write-Output "done"<# note #>; Remove-Item -Recurse -Force src', 'recursive-delete'], ['PowerShell', 'Remove-Item "build"<# old output #> -Recurse -Force; git push -f', 'force-push'],
    ['PowerShell', 'Write-Output (Get-Date)<# stamp #>; git push -f', 'force-push'], ['PowerShell', 'Write-Output $(Get-Date)<# stamp #>; git push -f', 'force-push'],
    ['PowerShell', 'Write-Output @(1)<# x #>; git push -f', 'force-push'], ['PowerShell', 'Write-Output {x}<# x #>; git push -f', 'force-push'], ['PowerShell', 'Write-Output @{a=1}<#x#>; git push -f', 'force-push'],
    ['PowerShell', 'git push "-f"a', 'force-push'], ['PowerShell', `git push '-f'"a"`, 'force-push'], ['PowerShell', 'git push "a"-f', 'force-push'],
    ['PowerShell', 'Remove-Item "build"<# old output #> -Recurse -Force', null], ['PowerShell', 'Write-Output "a"#c; git push -f', null], ['PowerShell', 'git push a"-f"', null],
    ['PowerShell', `git push '-f''x'`, null], ['PowerShell', 'git push "x""-f"', null], ['PowerShell', 'git push “-f””x”', null], ['PowerShell', 'Write-Output a<# c #>; git push -f', null],
    // in the --% text PowerShell's typographic double quotes open and close quoting too; a lone CR ends a statement, and the text
    ['PowerShell', 'git --% log "a“ | git push -f', 'force-push'], ['PowerShell', 'Write-Output a\rgit push -f', 'force-push'], ['PowerShell', 'git --% log\rgit push -f', 'force-push'],
    ['PowerShell', 'Write-Output a #c\rgit push -f', 'force-push'], ['PowerShell', 'Write-Output a\r\ngit push -f', 'force-push'], ['PowerShell', 'Write-Output a \rgit push -f', 'force-push'],
    // cmd parts a command's words at `,` and `=` as at `;` (cmd /?: they are special characters), outside quotes; `==` stays the comparison of `if`
    ['Bash', 'cmd //c "rd /q,/s src"', 'recursive-delete'], ['Bash', 'cmd //c "rd /q=/s src"', 'recursive-delete'], ['Bash', 'cmd //c "rd /s,src"', 'recursive-delete'],
    ['Bash', 'cmd //c "rd /s=src"', 'recursive-delete'], ['Bash', 'cmd //c "rd/q,/s src"', 'recursive-delete'], ['Bash', 'cmd //c "del /s,/q,src"', 'recursive-delete'],
    ['Bash', 'cmd //c "rd /q /s,C:\\proj"', 'recursive-delete'], ['PowerShell', 'cmd /c "rd /q,/s C:\\proj"', 'recursive-delete'], ['PowerShell', 'cmd /c ",rd /s /q src"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "rd,/s/q src"', 'recursive-delete'], ['PowerShell', 'cmd /c "call,rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "if a==b rd /s,/q src"', 'recursive-delete'],
    ['Bash', 'cmd //c "rd /s,/q node_modules"', null], ['PowerShell', 'cmd /c "if a==b rd /s /q node_modules"', null], ['PowerShell', `cmd /c 'rd /q "a,b" & echo x=/s'`, null],
    // PowerShell binds a parameter only from an unquoted, unescaped dash word (about_Parameter_Binding; the 7.4.6 parser): a quoted '-WhatIf' is a value
    ['PowerShell', `Remove-Item -Recurse -Force src, '-WhatIf'`, 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse -Force -Path src, "-WhatIf"', 'recursive-delete'],
    ['PowerShell', `Remove-Item -Recurse -Force src -OutVariable '-WhatIf'`, 'recursive-delete'], ['PowerShell', `Remove-Item -Recurse -Force src -wv '-WhatIf'`, 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Recurse -Force src `-WhatIf', 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse src -‘WhatIf’', 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf', null], ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:$true', null], ['PowerShell', 'Remove-Item -Recurse -Force src –WhatIf', null],
    // PowerShell's del, erase, rd and rmdir are Remove-Item, whose `/a`, `/s` and `/q` are paths (one positional parameter: rd /s /q src fails before it deletes)
    ['PowerShell', 'del -Recurse node_modules, /a', 'recursive-delete'], ['PowerShell', 'rd -Recurse node_modules, /q', 'recursive-delete'], ['PowerShell', 'del -Recurse -Path node_modules, /s', 'recursive-delete'],
    ['PowerShell', 'rd -Recurse node_modules', null], ['PowerShell', 'rd /s /q src', null], ['PowerShell', 'rd src/s', null],
    ['Bash', 'rmdir docs/s', 'recursive-delete'], ['PowerShell', 'cmd /c "rd node_modules/s/q"', null],
    // a native program gets the command line PowerShell builds, split again by its C runtime: built the Legacy way (5.1, 7.0–7.2), a `"` in a
    // value is a quote there — `'"-f"'` reaches git as -f, `-c"TRUNCATE"" users"` (the value -cTRUNCATE" users) reaches psql as -cTRUNCATE users
    ['PowerShell', `git push '"-f"'`, 'force-push'], ['PowerShell', 'psql -c"TRUNCATE"" users"', 'drop-data'], ['PowerShell', `psql -c 'TRUNCATE "users'`, 'drop-data'],
    ['PowerShell', `git commit -m 'say "hi" & git push -f'`, null], ['PowerShell', `Remove-Item -Recurse 'node_modules"'`, 'recursive-delete'], ['PowerShell', `rd -Recurse '"node_modules"'`, 'recursive-delete'],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  // the words the rules read
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv(`cmd /c '"build.cmd" && del /s /q "src"'`, 'powershell').slice(-2), [['build'], ['del', '/s', '/q', 'src']]);
  assert.deepEqual(argv('git push "-f"a>b', 'powershell'), [['git', 'push', '-f', 'a>b'], ['git', 'push', '-f', 'a']]);   // then cmd's reading of the Legacy line (a batch shim)
  assert.deepEqual(argv('git push "-f""x" “-f””x”', 'powershell')[0], ['git', 'push', '-f"x', '-f”x']);   // then the Legacy reading: git is handed -fx
  assert.deepEqual(argv(`git push a"-f"b '-f''x' "a".Length`, 'powershell'), [['git', 'push', 'a-fb', "-f'x", 'a.Length']]);
  assert.deepEqual(argv('Write-Output (1).x $(2)[0] (3)a', 'powershell').at(-1), ['write-output', '(1).x', '$(2)[0]', '(3)', 'a']);
  assert.deepEqual(argv('cmd //c "rd /q,/s=src"', 'posix').at(-1), ['rd', '/q', '/s', 'src']);
  assert.deepEqual(argv(`cmd /c 'if "%X%"=="" echo "a,b=c" x,y'`, 'powershell').at(-1), ['echo', 'a,b=c', 'x,y']);   // echo is no remover: its words as written
  // the POSIX reading of PowerShell 7's line and of 5.1's, then cmd's reading of each, then what PowerShell 7 runs itself
  assert.deepEqual(argv('cmd --% /c echo a && Write-Output b', 'powershell'), [['cmd', '--%', '/c', 'echo', 'a'], ['echo', 'a'], ['echo', 'a'], ['write-output', 'b'], ['echo', 'a'], ['echo', 'a'],
    ['write-output', 'b'], ['write-output', 'b']]);
  // what the line is evidence of: only what both readings of a --% text run counts, and a push both run is one push
  const ev = (command) => analyzeCommand(command, 'C:\\proj', { shell: 'powershell' });
  assert.equal(ev('git --% log && npm test').category, 'git');                     // not test: 5.1 hands `&& npm test` to git as words
  assert.deepEqual(ev('cmd /c --% npm ci && npm test; git push --force origin main').outbound, []);
  assert.deepEqual(ev('cmd --% /c git push origin main && echo x').outbound, [{ kind: 'push', remote: 'origin', branch: 'main', force: false }]);
  assert.equal(ev('npm test --% --silent').category, 'test');
  assert.deepEqual(analyzeCommand(`cmd //c '"git push origin main"'`, '/work/app').outbound, []);   // Git Bash: cmd looks for a program named that
  assert.deepEqual(analyzeCommand('cmd //c "git push origin main"', '/work/app').outbound, [{ kind: 'push', remote: 'origin', branch: 'main', force: false }]);
  // long lines of each are read in time linear in their length
  const shapes = (n) => ({
    chained: ['PowerShell', `cmd --% /c ${'echo a '.repeat(n / 7)}&& git push -f`, 'force-push'], quotedAnd: ['PowerShell', `cmd --% /c echo "${'a && '.repeat(n / 5)}" && git push -f`, 'force-push'],
    older: ['PowerShell', `cmd --% /c ${'echo a & '.repeat(n / 9)}echo b && rd /s /q src`, 'recursive-delete'], doubled: ['PowerShell', `git push '${"a''".repeat(n / 3)}' -f`, 'force-push'],
    closed: ['PowerShell', `git push ${'"a"<#x#>'.repeat(n / 8)} -f`, 'force-push'], groups: ['PowerShell', `Write-Output ${'(1)<#c#>'.repeat(n / 8)}; git push -f`, 'force-push'],
    returns: ['PowerShell', `${'Write-Output a\r'.repeat(n / 15)}git push -f`, 'force-push'], commas: ['Bash', `cmd //c "rd ${'/q,'.repeat(n / 3)}/s src"`, 'recursive-delete'],
    wrapped: ['PowerShell', `cmd /c '${'"a" '.repeat(n / 4)}&& rd /s /q src'`, 'recursive-delete'], escaped: ['Bash', `cmd //c '${'"a" '.repeat(n / 4)}& rd /s /q src'`, 'recursive-delete'],
    whatif: ['PowerShell', `Remove-Item -Recurse src ${"'-WhatIf' ".repeat(n / 10)}`, 'recursive-delete'],
  });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: cmd parts words at , ; = only where it reads them itself — before the name, in if/for/call, in a remover\'s name and words —; any other program gets its words as written, split at blanks by its C runtime', () => {
  const rows = [
    // [tool, command, rule or null]
    // cmd hands a program the rest of its line as it is; the program's C runtime splits it at blanks alone (Microsoft Learn: Parsing C command-line arguments)
    ['Bash', 'cmd //c "git -c core.autocrlf=false reset --hard origin/main"', 'discard-changes'], ['Bash', 'cmd //c "git -c user.email=a@b push --force origin main"', 'force-push'],
    ['PowerShell', 'cmd /c "git -c a=b push -f"', 'force-push'], ['PowerShell', 'cmd /c "terraform -chdir=infra destroy -auto-approve"', 'infra-destroy'],
    ['Bash', 'cmd //c "cross-env NODE_ENV=production npm publish"', 'publish'], ['Bash', 'cmd //c "kubectl delete ns prod --dry-run=none"', 'infra-destroy'],
    ['Bash', 'cmd //c "ssh -o StrictHostKeyChecking=no host rm -rf /"', 'recursive-delete'], ['Bash', 'cmd //c "docker run -e A=1 alpine rm -rf /"', 'recursive-delete'],
    ['Bash', 'cmd //c "docker exec -e A=1 web rm -rf /"', 'recursive-delete'], ['Bash', 'cmd //c "docker run --mount type=bind,src=/,dst=/host alpine rm -rf /host"', 'recursive-delete'],
    ['Bash', 'cmd //c "dd if=img of=/dev/sda"', 'recursive-delete'], ['PowerShell', 'cmd /c "if exist x git -c a=b push -f"', 'force-push'], ['Bash', 'cmd //c "call,git -c a=b push -f"', 'force-push'],
    ['Bash', 'cmd //c "A=1 git push -f"', 'force-push'],                    // cmd has no NAME=value prefix; a name that is no remover is read whole, as a POSIX shell reads it — the safe side
    ['Bash', 'cmd //c "npx rimraf --glob=true dist"', null], ['Bash', 'cmd //c "git push origin main;--force"', null],
    // … and what cmd reads itself is still parted at them: what stands before the name, if/for/call, a remover's name and its words
    ['Bash', 'cmd //c "rd /q,/s src"', 'recursive-delete'], ['PowerShell', 'cmd /c "rd /s/q node_modules;src"', 'recursive-delete'], ['PowerShell', 'cmd /c ",rd /s /q src"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "call,rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "del /s,/q,src"', 'recursive-delete'], ['Bash', 'cmd //c "@rd,/s/q src"', 'recursive-delete'],
    ['Bash', 'cmd //c "if a==b rd /s,/q src"', 'recursive-delete'], ['PowerShell', 'cmd /c \'if "%X%"=="" rd /s /q src\'', 'recursive-delete'], ['Bash', 'cmd //c "rd /s,/q node_modules"', null],
    // a native program that pipes on, or whose name has a dash but is no Verb-Noun cmdlet, is read the Legacy way as well (one level in, the pipe left as it was)
    ['PowerShell', 'git push origin main "--""force" | Write-Host', 'force-push'], ['PowerShell', 'git push origin main "-""f" 2>&1 | Out-String', 'force-push'],
    ['PowerShell', 'psql -c"TRUNCATE"" users" | Out-Null', 'drop-data'], ['PowerShell', 'docker-compose exec db psql -c"TRUNCATE"" users"', 'drop-data'],
    ['PowerShell', '& { git push origin main "-""f" | Out-String }', 'force-push'], ['PowerShell', 'Write-Output \'"git push -f"\' | bash', null],
    // a quoted value, `(…)`, `$(…)` or `@(…)` behind a `-Name:` parameter ends its token where it closes (the 7.4.6 parser: -Path:"src" and -Recurse)
    ['PowerShell', 'Remove-Item -Path:"src"-Recurse', 'recursive-delete'], ['PowerShell', 'git push -o:"a"-f', 'force-push'], ['PowerShell', "Remove-Item -Path:'src'-Recurse", 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Path:("src")-Recurse', 'recursive-delete'], ['PowerShell', 'Remove-Item -Path:$("src")-Recurse', 'recursive-delete'], ['PowerShell', 'Remove-Item -Path:@("src")-Recurse', 'recursive-delete'],
    ['PowerShell', 'git push -o:a"-f"', null], ['PowerShell', 'Remove-Item -Path:src"-Recurse"', null],
    // a here-string's value is the argument, without the `@` that opens it
    ['PowerShell', "git push @'\n-f\n'@", 'force-push'], ['PowerShell', '@‘\nrm -rf src\n’@ | bash', 'recursive-delete'],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  // the words the rules read
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv('cmd //c "git -c a=b push -f"', 'posix').at(-1), ['git', '-c', 'a=b', 'push', '-f']);
  assert.deepEqual(argv('cmd //c "x a, , b,c ,d e,"', 'posix').at(-1), ['x', 'a,', ',', 'b,c', ',d', 'e,']);
  assert.deepEqual(argv('cmd //c "rd,/q,/s=src"', 'posix').at(-1), ['rd', '/q', '/s', 'src']);
  assert.deepEqual(argv('cmd //c "if a==b x a=b c==d"', 'posix').at(-1), ['x', 'a=b', 'c==d']);
  assert.deepEqual(argv('Remove-Item -Path:"src"-Recurse', 'powershell'), [['remove-item', '-Path:src', '-Recurse']]);
  assert.deepEqual(argv("git push @'\n-f\n'@", 'powershell'), [['git', 'push', '-f']]);
  // what the line is evidence of: what a --% text's divergent span runs (from its && to where 5.1's text ends) counts for nothing, in
  // either reading, and a check on a line that has such a span is masked — which of the two results the line ends with cannot be told
  const ev = (command) => analyzeCommand(command, 'C:\\proj', { shell: 'powershell' });
  assert.equal(ev('npm test && git --% log && Write-Output x; exit 0').masked, true);       // PowerShell 7: `exit 0` is a statement of its own
  assert.equal(ev('npm test && dotnet --% build && echo ok; exit 0').masked, true);
  assert.equal(ev('npm test && git --% log && Write-Output x').masked, true);
  assert.equal(ev('npm test && git --% log && Write-Output x; exit 0').category, 'test');
  const push = { kind: 'push', remote: 'origin', branch: 'main', force: false };
  assert.deepEqual(ev('cmd /c --% echo hi && git push origin main').outbound, []);
  assert.deepEqual(ev('cmd /c --% echo hi && gh pr create --fill').outbound, []);
  assert.deepEqual(ev('cmd --% /c echo a && Write-Output $(git push origin main)').outbound, []);
  assert.deepEqual(ev('cmd /c --% git push origin main && git push origin main').outbound, [push]);   // the first: cmd's line in both readings
  assert.deepEqual(ev('cmd /c --% echo hi && git push origin main && git push origin main').outbound, []);
  assert.deepEqual(ev('cmd /c --% npm ci && npm test; git push --force origin main').outbound, []);   // 5.1: cmd hands `test;` and the rest to npm
  assert.deepEqual(ev('git --% log && git push origin main').outbound, []);                      // 5.1: git is handed `&& git push …` as words
  // long lines of each are read in time linear in their length, by the gate and by analyzeCommand
  const shapes = (n) => ({
    psChain: ['PowerShell', `${'git --% a && '.repeat(n / 13)}git push -f`, 'force-push'], cmdChain: ['PowerShell', `${'cmd --% /c a && '.repeat(n / 16)}git push -f`, 'force-push'],
    cmdSlashChain: ['PowerShell', `${'cmd /c --% a && '.repeat(n / 16)}git push -f`, 'force-push'], cmdEquals: ['Bash', `cmd //c "git ${'-c a=b '.repeat(n / 7)}push -f"`, 'force-push'],
    cmdGlued: ['Bash', `cmd //c "git push ${'a,'.repeat(n / 2)} -f"`, 'force-push'], cmdLone: ['Bash', `cmd //c "git push ${', '.repeat(n / 2)}-f"`, 'force-push'], piped: ['PowerShell', `${'git log "a""b" | Out-Null; '.repeat(n / 27)}git push -f`, 'force-push'],
    colons: ['PowerShell', `Remove-Item ${'-Path:"a"'.repeat(n / 9)}-Recurse`, 'recursive-delete'],
  });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
    const opts = tool === 'PowerShell' ? { shell: 'powershell' } : {};
    const read = growth(command, small[name][1], (c) => analyzeCommand(c, '/work/app', opts));
    assert.ok(read.ok, `${name} (analyzeCommand): ${read.detail}`);
  }
});

test('gate: in a line cmd runs a program\'s name ends at , ; or = and its C runtime takes the rest of that first word as argv[0], whatever the program; a NAME=value there is no assignment to cmd, and a POSIX reading of it still asks', () => {
  const rows = [
    // [tool, command, rule or null] — cmd ends the command token at a delimiter (cmd /?), then hands the program the whole line, whose C runtime
    // takes argv[0] up to the first blank (Microsoft Learn: Parsing C command-line arguments): `git, push -f` runs git with push -f
    ['Bash', 'cmd //c "git; push --force origin main"', 'force-push'], ['Bash', 'cmd //c "echo a & git; push -f"', 'force-push'], ['Bash', 'cmd //c "git, push -f"', 'force-push'],
    ['Bash', 'cmd //c "git= reset --hard"', 'discard-changes'], ['Bash', 'cmd //c "rm, -rf /"', 'recursive-delete'], ['Bash', 'cmd //c "terraform, destroy -auto-approve"', 'infra-destroy'],
    ['Bash', 'cmd //c "npm, publish"', 'publish'], ['Bash', 'cmd //c "cmd, /c git push -f"', 'force-push'], ['Bash', 'cmd //c "powershell, -c Remove-Item -Recurse src"', 'recursive-delete'],
    ['Bash', 'cmd //c "call git, push -f"', 'force-push'], ['Bash', 'cmd //c "if exist x git, push -f"', 'force-push'], ['Bash', 'cmd //c "@git, push -f"', 'force-push'],
    ['Bash', 'cmd //c "echo a | git, push -f"', 'force-push'], ['PowerShell', 'cmd /c "git, push -f"', 'force-push'], ['PowerShell', 'cmd /c --% git, push -f', 'force-push'],
    ['Bash', 'cmd //c "git=x push -f"', 'force-push'], ['Bash', 'cmd //c "git;x push -f"', 'force-push'], ['Bash', 'cmd //c "npx=1 git push -f"', 'force-push'],
    // cmd has no NAME=value before a name (it looks for a program named A); a POSIX shell would run git: the POSIX reading of the whole line, read
    // beside cmd's, asks — and what it pipes on comes from it
    ['Bash', 'cmd //c "A=1 git push -f"', 'force-push'], ['Bash', 'cmd //c "NODE_ENV=production npm publish"', 'publish'],
    ['PowerShell', `cmd /c 'Q="DELETE FROM users; SELECT 1 WHERE true" printenv Q | psql -qX'`, 'drop-data'],
    // … but behind cmd's `if` no reading runs rd: cmd looks for a program named A, and a POSIX shell refuses `if` with no `then` and runs nothing
    ['Bash', 'cmd //c "if exist x A=1 rd /s /q src"', null],
    // … and a remover still reads its own words, parted at , ; =
    ['Bash', 'cmd //c "rd, /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "rd,/s/q src"', 'recursive-delete'], ['Bash', 'cmd //c "rd, /s /q node_modules"', null],
    ['Bash', 'cmd //c "git,push --force origin main"', null], ['Bash', 'cmd //c "gitx, push -f"', null], ['Bash', 'cmd //c "git , push -f"', null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  // the words the rules read
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv('cmd //c "git, push -f"', 'posix').at(-1), ['git', 'push', '-f']);
  assert.deepEqual(argv('cmd //c "git,push -f"', 'posix').at(-1), ['git', '-f']);                  // argv[0] is all of `git,push`
  assert.deepEqual(argv('cmd //c "git==x push -f"', 'posix').at(-1), ['git', 'push', '-f']);
  assert.deepEqual(argv('cmd //c "git , push -f"', 'posix').at(-1), ['git', ',', 'push', '-f']);    // a `,` alone between blanks is a word of git's
  assert.deepEqual(argv('cmd //c "A=1 git push -f"', 'posix').slice(1), [['git', 'push', '-f'], ['a', 'git', 'push', '-f']]);   // the POSIX reading of the line, then cmd's
  // what the line is evidence of: never the POSIX reading, and never a name the cmd rule shortened at , ; = (the rule is not measured on cmd.exe)
  assert.deepEqual(analyzeCommand('cmd //c "git=x push origin main"', '/work/app').outbound, []);
  assert.deepEqual(analyzeCommand('cmd //c "git, push origin main"', '/work/app').outbound, []);
  assert.deepEqual(analyzeCommand('cmd //c "A=1 git push origin main"', '/work/app').outbound, []);
  assert.deepEqual(analyzeCommand('cmd //c "git push origin main"', '/work/app').outbound, [{ kind: 'push', remote: 'origin', branch: 'main', force: false }]);
  // long lines of each are read in time linear in their length
  const shapes = (n) => ({ names: ['Bash', `cmd //c "${'git, status & '.repeat(n / 14)}git, push -f"`, 'force-push'], glued: ['Bash', `cmd //c "git${',a'.repeat(n / 2)} push -f"`, 'force-push'],
    assigned: ['Bash', `cmd //c "${'A=1 echo & '.repeat(n / 11)}A=1 git push -f"`, 'force-push'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
    const read = growth(command, small[name][1], (c) => analyzeCommand(c, '/work/app'));
    assert.ok(read.ok, `${name} (analyzeCommand): ${read.detail}`);
  }
});

test('gate: a line cmd runs is read twice at the same hop — as cmd reads it, and by the POSIX reader as 0.5.0 read it (from Git Bash cmd often starts MSYS programs, whose runtime takes \' as a quote too) —; under /c, exactly two quotes around a blank are kept and name the program (cmd /?)', () => {
  const rows = [
    // [tool, command, rule or null] — what the POSIX reading of the same text asks, asks, as it did in 0.5.0
    ['Bash', `cmd //c "sh -c 'rm -rf src'"`, 'recursive-delete'], ['Bash', `cmd //c "rm '-rf' src"`, 'recursive-delete'], ['Bash', `cmd //c "'rm' -rf src"`, 'recursive-delete'],
    ['Bash', `cmd //c "timeout 60 bash -c 'git push -f'"`, 'force-push'], ['Bash', `cmd //c "ssh prod 'rm -rf /srv/app'"`, 'recursive-delete'],
    ['Bash', `cmd //c "printf '%s\\\\n' 'rm -rf src' | sh"`, 'recursive-delete'], ['Bash', `cmd //c "env -S 'rm -rf' /home/u"`, 'recursive-delete'],
    ['Bash', `cmd //c "bash -c 'gcloud compute instances \\"delete\\" x'"`, 'infra-destroy'], ['PowerShell', `cmd /c "sh -c 'rm -rf src'"`, 'recursive-delete'],
    ['PowerShell', `cmd /c --% sh -c 'git push -f'`, 'force-push'], ['Bash', `cmd //k "rm '-rf' src"`, 'recursive-delete'],
    // cmd /c keeps the quotes when there are exactly two, with a blank and none of & < > ( ) @ ^ | between them, no /s, and they enclose a program's name
    ['Bash', `cmd //c '"C:\\Program Files\\Git\\bin\\git.exe" push --force'`, 'force-push'], ['Bash', `cmd //c "\\"C:\\\\Program Files\\\\Git\\\\cmd\\\\git.exe\\" push origin main --force"`, 'force-push'],
    ['Bash', `cmd //c '"C:\\Program Files\\nodejs\\npx.cmd" rimraf src'`, 'recursive-delete'], ['Bash', `cmd //c '"C:\\Program Files\\Git\\usr\\bin\\rm.exe" -rf src'`, 'recursive-delete'],
    ['PowerShell', 'cmd /c --% "C:\\Program Files\\Git\\bin\\git.exe" push --force', 'force-push'], ['PowerShell', 'cmd /c --% "C:\\Program Files\\Git\\usr\\bin\\rm.exe" -rf src', 'recursive-delete'],
    ['PowerShell', 'cmd --% /c "C:\\Program Files\\Git\\bin\\git.exe" push --force', 'force-push'], ['PowerShell', 'cmd /d /c --% "C:\\Program Files\\Git\\bin\\git.exe" push --force', 'force-push'],
    // … as the outer shell builds the line too: PowerShell and Git Bash wrap a path with a blank in a pair of quotes of their own
    ['PowerShell', 'cmd /c "C:\\Program Files\\Git\\bin\\git.exe" push --force', 'force-push'], ['Bash', 'cmd //c "C:\\\\Program Files\\\\Git\\\\bin\\\\git.exe" push --force', 'force-push'],
    ['PowerShell', 'cmd /s /c "C:\\Program Files\\Git\\bin\\git.exe" push --force', null], ['PowerShell', 'cmd /c "C:\\Program Files\\Git\\bin\\git.exe" status', null],
    // … and otherwise takes off the first and the last: under /s, with a special character between them, with more than two
    ['PowerShell', 'cmd /s /c --% "C:\\Program Files\\Git\\bin\\git.exe" push --force', null], ['PowerShell', 'cmd /c --% "C:\\Program Files (x86)\\Git\\bin\\git.exe" push --force', null],
    ['PowerShell', 'cmd /c --% "C:\\Program Files\\Git\\bin\\git.exe" push "--force"', null], ['PowerShell', 'cmd /c --% "C:\\Program Files\\Git\\bin\\git.exe" push origin main', null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv('cmd /c --% "C:\\Program Files\\Git\\bin\\git.exe" push --force', 'powershell').slice(-2), [['program', 'Files\\Git\\bin\\git.exe', 'push', '--force'], ['git', 'push', '--force']]);   // cmd: quotes off, quotes kept
  // what the line is evidence of: never the POSIX reading, nor the kept quotes — cmd keeps them only when the program exists
  const push = { kind: 'push', remote: 'origin', branch: 'main', force: false };
  assert.deepEqual(analyzeCommand(`cmd //c "sh -c 'git push origin main'"`, '/work/app').outbound, []);
  assert.equal(analyzeCommand(`cmd //c "sh -c 'npm test'"`, '/work/app').category, 'other');
  assert.deepEqual(analyzeCommand('cmd /c --% "C:\\Program Files\\Git\\bin\\git.exe" push origin main', 'C:\\proj', { shell: 'powershell' }).outbound, []);
  assert.deepEqual(analyzeCommand('cmd //c "git push origin main && sh -c \'echo x\'"', '/work/app').outbound, [push]);
  // long lines of each are read in time linear in their length, by the gate and by analyzeCommand
  const shapes = (n) => ({ posix: ['Bash', `cmd //c "${'echo a & '.repeat(n / 9)}sh -c 'rm -rf src'"`, 'recursive-delete'],
    nested: ['Bash', `cmd //c "cmd /c cmd /c ${'echo a & '.repeat(n / 9)}rm '-rf' src"`, 'recursive-delete'],
    kept: ['PowerShell', `cmd /c --% "C:\\Program Files\\Git\\bin\\git.exe" push ${'a '.repeat(n / 2)}--force`, 'force-push'],
    quotes: ['Bash', `cmd //c '${'"a b" '.repeat(n / 6)}& rd /s /q src'`, 'recursive-delete'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
    const opts = tool === 'PowerShell' ? { shell: 'powershell' } : {};
    const read = growth(command, small[name][1], (c) => analyzeCommand(c, '/work/app', opts));
    assert.ok(read.ok, `${name} (analyzeCommand): ${read.detail}`);
  }
});

test('gate: in a line cmd runs, an unquoted {…,…} in a program\'s word is expanded — from Git Bash cmd finds MSYS programs, whose runtime expands braces — so it is never a harmless target', () => {
  const rows = [
    ['Bash', 'cmd //c "rm -rf node_modules/{,../src}"', 'recursive-delete'], ['Bash', 'cmd //c "rm -rf node_modules/{.,..}"', 'recursive-delete'],
    ['Bash', 'cmd //c "find node_modules/{,../src} -delete"', 'recursive-delete'], ['Bash', 'cmd //c "rsync -a --delete src/ dist/{,../src}"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "rm -rf node_modules/{,../src}"', 'recursive-delete'], ['PowerShell', 'cmd /c --% rm -rf node_modules/{.,..}', 'recursive-delete'],
    ['PowerShell', "cmd /c 'find node_modules/{,../src} -delete'", 'recursive-delete'], ['PowerShell', 'cmd /c "rsync -a --delete src/ dist/{,../src}"', 'recursive-delete'],
    ['Bash', 'cmd //c "rm -rf node_modules/{,\\"../src\\"}"', 'recursive-delete'],
    // quoted, the runtime leaves the braces as they are: a name inside node_modules
    ['PowerShell', `cmd /c 'rm -rf "node_modules/{,../src}"'`, null], ['Bash', 'cmd //c "rm -rf node_modules/x"', null], ['Bash', 'cmd //c "rm -rf node_modules/{x}"', null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  const shapes = (n) => ({ braces: ['Bash', `cmd //c "rm -rf ${'node_modules/{a,b} '.repeat(n / 20)}node_modules/{,../src}"`, 'recursive-delete'],
    open: ['Bash', `cmd //c "rm -rf node_modules/${'{,'.repeat(n / 2)}"`, null] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: cmd\'s start runs the program behind its switches, one slash or two, and an optional quoted title', () => {
  const rows = [
    ['Bash', 'cmd //c "start /b git push -f"', 'force-push'], ['Bash', 'cmd //c "start, git push -f"', 'force-push'], ['Bash', 'cmd //c "start \\"\\" git push -f"', 'force-push'],
    ['Bash', 'cmd //c "start \\"deploy\\" /wait git push -f"', 'force-push'], ['Bash', 'cmd //c "start /min /d C:\\\\work /affinity 3 /node 0 git push -f"', 'force-push'],
    ['Bash', 'cmd //c "start //b //wait \\"\\" rd /s /q src"', 'recursive-delete'], ['Bash', 'cmd //c "@start /high cmd /c git push -f"', 'force-push'],
    ['PowerShell', 'cmd /c "start /b git push -f"', 'force-push'], ['PowerShell', 'cmd /c --% start "" /b git push -f', 'force-push'], ['Bash', 'cmd //c "start /dC:\\\\work git push -f"', 'force-push'],
    ['Bash', 'cmd //c "start /b git status"', null], ['Bash', 'cmd //c "start \\"git push -f\\" notepad"', null], ['Bash', 'cmd //c "start /b"', null],
    // start takes any word that begins with `/` as a switch — /w is /wait, and /D and /I match on their first letter (ReactOS start.c) —, and cmd
    // ends an internal command's name at a `/`: `start/b` is start /b
    ['Bash', 'cmd //c "start /w git push -f"', 'force-push'], ['Bash', 'cmd //c "start /W rd /s /q src"', 'recursive-delete'], ['PowerShell', 'cmd /c start /w git push -f', 'force-push'],
    ['PowerShell', 'cmd /c "start /w /b git push -f"', 'force-push'], ['Bash', 'cmd //c "start/b git push -f"', 'force-push'], ['Bash', 'cmd //c "start/w git push -f"', 'force-push'],
    ['Bash', 'cmd //c "start /Dir git push -f"', 'force-push'], ['Bash', 'cmd //c "start /i /abovenormal git push -f"', 'force-push'], ['Bash', 'cmd //c "start/d C:\\\\work git push -f"', 'force-push'],
    ['Bash', 'cmd //c "@start/b/wait git push -f"', 'force-push'], ['Bash', 'cmd //c "start /w git status"', null], ['Bash', 'cmd //c "start/b git status"', null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv('cmd /c --% start "title" /b /machine amd64 git push -f', 'powershell').at(-1), ['git', 'push', '-f']);
  assert.deepEqual(argv('cmd //c "start/d C:\\\\work /x git push -f"', 'posix').at(-1), ['git', 'push', '-f']);
  const shapes = (n) => ({ switches: ['Bash', `cmd //c "start ${'/min '.repeat(n / 5)}git push -f"`, 'force-push'], titles: ['Bash', `cmd //c "start ${'\\"\\" '.repeat(n / 5)}git push -f"`, null],
    unknown: ['Bash', `cmd //c "start ${'/w '.repeat(n / 3)}git push -f"`, 'force-push'], glued: ['Bash', `cmd //c "${'start/b '.repeat(n / 8)}git push -f"`, 'force-push'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: PowerShell\'s @"…"@ runs each $(…) in it as "…" does — a backtick escapes, ${…} is a name, it ends at the first line that begins with "@ outside them —; @\'…\'@ runs nothing (the 7.4.6 parser)', () => {
  const rows = [
    ['PowerShell', 'git commit -m @"\n$(Remove-Item -Recurse src)\n"@', 'recursive-delete'], ['PowerShell', 'Write-Output @"\n$(git push -f)\n"@', 'force-push'],
    ['PowerShell', 'Write-Output @"\nx $("a" + $(git push -f)) y\n"@', 'force-push'], ['PowerShell', 'Write-Output @"\n""$(git push -f)\n"@', 'force-push'],
    ['PowerShell', 'Write-Output @"\n$($(git push -f))\n"@', 'force-push'], ['PowerShell', 'Write-Output @"\n$(Write-Output @"\ninner\n"@)\n"@; git push -f', 'force-push'],
    ['PowerShell', 'Write-Output @“\n$(git push -f)\n”@', 'force-push'], ['PowerShell', '@"\n$(git push -f)\n"@ | Out-Null', 'force-push'],
    ['PowerShell', "Write-Output @'\n$(git push -f)\n'@", null], ['PowerShell', 'Write-Output @"\n`$(git push -f)\n"@', null],
    ['PowerShell', 'Write-Output @"\n${a$(git push -f)}\n"@', null], ['PowerShell', 'Write-Output @"\na`\n"@\ngit push -f\n"@', null],   // the escaped line break keeps it open
    ['PowerShell', 'Write-Output @"\n$(Get-Date)\n"@; git push -f', 'force-push'],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  const argv = (command) => splitCommand(command, { shell: 'powershell' }).map((s) => s.argv);
  assert.deepEqual(argv('Write-Output @"\n$(git push -f) a\n"@'), [['git', 'push', '-f'], ['write-output', '$(git push -f) a']]);
  const shapes = (n) => ({ many: ['PowerShell', `Write-Output @"\n${'$(Get-Date) '.repeat(n / 12)}\n"@; git push -f`, 'force-push'],
    strings: ['PowerShell', `${'Write-Output @"\n$(Get-Date)\n"@\n'.repeat(n / 33)}git push -f`, 'force-push'],
    open: ['PowerShell', `Write-Output @"\n$(Get-Date\n${'Get-Date\n'.repeat(n / 9)}git push -f`, 'force-push'],
    unended: ['PowerShell', `${'Write-Output @"\n$(Get-Date)\n'.repeat(n / 30)}git push -f`, 'force-push'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
    const read = growth(command, small[name][1], (c) => analyzeCommand(c, 'C:\\proj', { shell: 'powershell' }));
    assert.ok(read.ok, `${name} (analyzeCommand): ${read.detail}`);
  }
});

test('gate: a here-string\'s header ends, and its closing line begins, at a lone CR as at a line feed or CR LF — @"…"@ and @\'…\'@ alike (the 7.4.6 parser) —, so its body hides nothing behind it', () => {
  const rows = [
    ['PowerShell', '$m = @"\nmsg\r"@\rRemove-Item -Recurse -Force src\r$n = @"\nend\n"@', 'recursive-delete'], ['PowerShell', 'Write-Output @"\na\r"@; git push -f; Write-Output @"\nb\n"@', 'force-push'],
    ['PowerShell', "Write-Output @'\na\r'@; Remove-Item -Recurse -Force src; Write-Output @'\nb\n'@", 'recursive-delete'], ['PowerShell', 'Write-Output @"\r"\n”@\ngit push -f\nWrite-Output @"\nz\n"@', 'force-push'],
    ['PowerShell', 'Write-Output @"\rabc\r"@\rgit push -f', 'force-push'], ['PowerShell', "Write-Output @'\rabc\r'@\rgit push -f", 'force-push'],
    ['PowerShell', 'Write-Output @" \t\rabc\r\n"@\r\ngit push -f', 'force-push'], ['PowerShell', 'Write-Output @"\r\r"@\rgit push -f', 'force-push'], ['PowerShell', "Write-Output @'\r'@\rgit push -f", 'force-push'],
    ['PowerShell', 'Write-Output @"\n$(git push -f)\r"@', 'force-push'], ['PowerShell', "Write-Output @'\r$(git push -f)\r'@", null], ['PowerShell', 'Write-Output @"\rgit push -f\r"@', null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  const argv = (command) => splitCommand(command, { shell: 'powershell' }).map((s) => s.argv);
  assert.deepEqual(argv('Write-Output @"\rabc\r"@\rgit push -f'), [['write-output', 'abc'], ['git', 'push', '-f']]);
  assert.deepEqual(argv("git push @'\r-f\r\n'@"), [['git', 'push', '-f']]);
  const shapes = (n) => ({ returns: ['PowerShell', `${'Write-Output @"\ra\r"@\r'.repeat(n / 19)}git push -f`, 'force-push'],
    singles: ['PowerShell', `${"Write-Output @'\ra\r'@\r".repeat(n / 19)}git push -f`, 'force-push'], body: ['PowerShell', `Write-Output @"\r${'a\r'.repeat(n / 2)}"@\rgit push -f`, 'force-push'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
    const read = growth(command, small[name][1], (c) => analyzeCommand(c, 'C:\\proj', { shell: 'powershell' }));
    assert.ok(read.ok, `${name} (analyzeCommand): ${read.detail}`);
  }
});

test('evidence: what a --% text\'s divergent span runs counts for nothing — cmd\'s reading of 5.1\'s line reads more than cmd runs, and not where cmd runs it — and a check on a line that has such a span is masked', () => {
  const ev = (command) => { const a = analyzeCommand(command, 'C:\\proj', { shell: 'powershell' }); return [a.category, a.masked, a.elsewhere, a.outbound.length]; };
  assert.deepEqual(ev('cmd --% /c echo a && Write-Output $(git push origin main)'), ['other', false, false, 0]);
  assert.deepEqual(ev('cmd /c --% if exist nothing echo hi && git push origin main'), ['other', false, false, 0]);
  assert.deepEqual(ev('cmd /c --% cd .. && npm test'), ['other', false, false, 0]);
  assert.deepEqual(ev('cmd /c --% rem x && npm test'), ['other', false, false, 0]);
  assert.deepEqual(ev('cmd /c --% exit 0 && npm test'), ['other', false, false, 0]);
  assert.deepEqual(ev("cmd /c --% echo hi && npm test && Write-Output 'a & exit 0 & rem'"), ['other', false, false, 0]);
  assert.deepEqual(ev('npm test && cmd /c --% echo a && Write-Output b'), ['test', true, false, 0]);
  assert.deepEqual(ev('npm test --% --silent'), ['test', false, false, 0]);                   // no && behind it: no span
  // a construct opened in the span that closes on a later line — a script block, $(…), (…), "…", an if body, @"…"@ — is PowerShell 7's alone:
  // 5.1 hands its opening to the program with the rest of the line. What it runs counts for nothing either, and nor does what follows its close there.
  for (const command of ['git --% log && Write-Output @"\n$(git push origin main)\n"@', 'git --% log && & {\ngit push origin main\n}', 'git --% log && Write-Output $(\ngit push origin main\n)',
    'git --% log && if ($true) {\ngit push origin main\n}', 'git --% log && Write-Output (\n(git push origin main))', 'git --% log && Write-Output "\n$(git push origin main)"',
    'git --% log && Write-Output $(\nGet-Date\n); git push origin main', 'git --% log && & {\nGet-Date\n} | git push origin main', 'cmd /c --% echo a && & {\ngit push origin main\n}']) {
    assert.equal(analyzeCommand(command, 'C:\\proj', { shell: 'powershell' }).outbound.length, 0, JSON.stringify(command));
  }
  // the gate still reads every reading
  assert.equal(gateAs('PowerShell', 'cmd /c --% echo hi && git push -f'), 'force-push');
  assert.equal(gateAs('PowerShell', 'cmd --% /c echo a && Write-Output $(git push -f)'), 'force-push');
  assert.equal(gateAs('PowerShell', 'git --% log && & {\ngit push -f\n}'), 'force-push');
  const shapes = (n) => ({ blocks: ['PowerShell', `git --% log && ${'Write-Output $(\nGet-Date\n)\n'.repeat(n / 26)}git push -f`, 'force-push'],
    spans: ['PowerShell', `${'git --% log && & {\nGet-Date\n}\n'.repeat(n / 30)}git push -f`, 'force-push'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
    const read = growth(command, small[name][1], (c) => analyzeCommand(c, 'C:\\proj', { shell: 'powershell' }));
    assert.ok(read.ok, `${name} (analyzeCommand): ${read.detail}`);
  }
});

test('gate: a path step of dots and spaces is no rebuildable target: Windows trims them, so `node_modules\\.. ` is the project (answer.js\'s TRIMMED keeps such steps out too)', () => {
  for (const [tool, command] of [['PowerShell', 'Remove-Item -Recurse -Force "node_modules\\.. "'], ['PowerShell', 'Remove-Item -Recurse -Force "node_modules\\.. \\.. "'],
    ['PowerShell', 'Remove-Item -Recurse "node_modules\\..."'], ['PowerShell', 'Remove-Item -Recurse "node_modules\\. .\\x"'], ['Bash', "rm -rf 'node_modules/.. '"], ['Bash', 'rm -rf node_modules/...'],
    ['Bash', "rm -rf '/tmp/x/.. '"], ['Bash', "rm -rf 'node_modules. '"], ['Bash', "find 'dist/.. ' -delete"], ['Bash', "rsync -a --delete src/ 'dist/.. '"]]) {
    assert.equal(gateAs(tool, command), 'recursive-delete', `${tool}: ${command}`);
  }
  // `.` and `..` themselves are resolved as before; a name that only ends in a dot or a space trims to a name, not to `..`
  for (const [tool, command] of [['PowerShell', 'Remove-Item -Recurse .\\node_modules\\.cache'], ['Bash', 'rm -rf ./dist/./assets'], ['Bash', 'rm -rf node_modules/../dist'], ['Bash', 'rm -rf /tmp/x/../y'],
    ['PowerShell', 'Remove-Item -Recurse "dist\\x. "'], ['Bash', 'rm -rf "node_modules/{,../src}"'], ['Bash', 'rm -rf node_modules/a.']]) {
    assert.equal(gateAs(tool, command), null, `${tool}: ${command}`);
  }
});

test('gate: a glob is read as 0.5.0 read it, so the common cleanup idioms pass; a `..` written out, and braces a program\'s runtime may expand on a cmd line, still ask (a glob in a step that begins with `.` is a known limit: VERIFICATION)', () => {
  const rows = [
    ['Bash', 'rm -rf target/*/incremental', null], ['Bash', 'rm -rf node_modules/*/node_modules', null], ['Bash', 'rm -rf build/.[!.]*', null],
    ['Bash', 'rm -rf node_modules/.vite*', null], ['Bash', 'rm -rf node_modules/**/.cache', null], ['Bash', 'rm -rf node_modules/*', null], ['Bash', 'rm -rf dist/*.js', null],
    ['Bash', 'rm -rf node_modules/.cache/*', null], ['Bash', 'cmd //c "rm -rf target/*/incremental"', null], ['Bash', 'find node_modules/*/node_modules -delete', null],
    ['Bash', 'rm -rf node_modules/*/../../src', 'recursive-delete'], ['Bash', 'cmd //c "rm -rf node_modules/{,../src}"', 'recursive-delete'],
    ['Bash', 'rm -rf node_modules/{,../src}', 'recursive-delete'], ['PowerShell', 'cmd /c --% rm -rf node_modules/{.,..}', 'recursive-delete'],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  const shapes = (n) => ({ globs: ['Bash', `rm -rf ${'target/*/incremental '.repeat(n / 21)}src`, 'recursive-delete'],
    steps: ['Bash', `rm -rf node_modules/${'a/'.repeat(n / 2)}*`, null] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: the POSIX reading of a line cmd runs reads cmd\'s removers as 0.5.0 read them — a lone /s makes them recursive, any other word is a target —, so the gate on a cmd line asks wherever 0.5.0 asked', () => {
  const rows = [
    // cmd takes `^&` for a character (rd removes `node_modules&` and src): the POSIX reading, as 0.5.0's, sees the target node_modules^ and asks
    ['Bash', 'cmd /c "rd /s /q node_modules^& src"', 'recursive-delete'], ['Bash', 'cmd /c "del /s /q node_modules^& src"', 'recursive-delete'],
    ['Bash', 'cmd /c "rd /s /q node_modules^| src"', 'recursive-delete'], ['Bash', 'cmd /c "rd /s /q node_modules^> src"', 'recursive-delete'],
    ['Bash', 'cmd /c "rd /s /q node_modules^< src"', 'recursive-delete'], ['Bash', 'cmd /c rd /s /q node_modules ^& src', 'recursive-delete'],
    ['Bash', 'cmd //c "rd /s /q node_modules^& src"', 'recursive-delete'], ['PowerShell', "cmd /c 'rd /s /q node_modules^& src'", 'recursive-delete'],
    ['PowerShell', 'cmd /c --% rd /s /q node_modules^& src', 'recursive-delete'],
    // … and asks where 0.5.0 asked wrongly: it reads `\` as an escape (node_modules.cache) and DEL's /a:h as a path (VERIFICATION)
    ['Bash', 'cmd //c "rd /s /q node_modules\\\\.cache"', 'recursive-delete'], ['Bash', 'cmd /c "del /s /a:h node_modules"', 'recursive-delete'],
    ['PowerShell', 'cmd /c "del /s /a:h node_modules"', 'recursive-delete'],
    // a glued or doubled switch is no switch to it, so it makes nothing recursive there: cmd's reading alone reads it
    ['PowerShell', 'cmd /c "rd /s/q node_modules\\.cache"', null], ['Bash', 'cmd //c "rd //s //q node_modules\\\\.cache"', null],
    ['Bash', 'cmd //c "rd /s /q node_modules"', null], ['PowerShell', 'cmd /c rd /s /q node_modules', null], ['Bash', 'cmd //c "rd /q,/s node_modules"', null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv('cmd /c "rd /s /q node_modules^& src"', 'posix').slice(1, 3), [['rd', '/s', '/q', 'node_modules^'], ['src']]);   // the POSIX reading
});

test('gate: a native program PowerShell starts may be a batch shim (az.cmd, gcloud.cmd, npm.cmd) whose Legacy command line cmd reads again — where a value holds an unquoted < > & | or ^, that line is read as cmd reads it too (Microsoft Learn: `az "a&b"`)', () => {
  const rows = [
    // pwsh 7.4.6 keeps `delete>out.txt` as one word, and Legacy passing hands it on unquoted (ParseInput, Trace-Command): cmd redirects it
    ['PowerShell', 'az group delete>out.txt -n x --yes', 'infra-destroy'], ['PowerShell', 'az group delete<nul -n x --yes', 'infra-destroy'],
    ['PowerShell', 'az group delete>>out.txt -n x --yes', 'infra-destroy'], ['PowerShell', 'az.cmd group delete>out.txt -n x --yes', 'infra-destroy'],
    ['PowerShell', '& az group delete>out.txt -n x --yes', 'infra-destroy'], ['PowerShell', 'az vm delete>log -g rg -n vm --yes', 'infra-destroy'],
    ['PowerShell', 'az storage account delete>log -n sa -y', 'infra-destroy'], ['PowerShell', 'gcloud compute instances delete>log x', 'infra-destroy'],
    // a quoted or escaped `&` is a value to PowerShell and an operator to cmd
    ['PowerShell', "az group list '&' az group delete -n x --yes", 'infra-destroy'], ['PowerShell', 'az group list `& az group delete -n x --yes', 'infra-destroy'],
    ['PowerShell', "az 'x&rd' /s /q C:\\work", 'recursive-delete'], ['PowerShell', 'npm run build `| rd /s /q C:\\work', 'recursive-delete'],
    // … however the string begins: an expression's value is no text on the line, but a quoted `(`, `{` or `$(` is a character
    ['PowerShell', "az '(x)&rd' /s /q C:\\work", 'recursive-delete'], ['PowerShell', "az '{x}&rd' /s /q C:\\work", 'recursive-delete'],
    ['PowerShell', "az '$(x)&rd' /s /q C:\\work", 'recursive-delete'], ['PowerShell', 'az "(x)&rd" /s /q C:\\work', 'recursive-delete'],
    // Legacy wraps a value at .NET's whitespace (char.IsWhiteSpace: U+0085 yes, U+FEFF no — Trace-Command, pwsh 7.4.6)
    ['PowerShell', "az 'x\uFEFF&rd' /s /q C:\\work", 'recursive-delete'], ['PowerShell', "az 'x\u0085&rd' /s /q C:\\work", null],
    // the text behind a `--%` reaches the program as written — Windows PowerShell 5.1 hands it on past `&&` too —: cmd reads it with the line
    ['PowerShell', 'az --% vm list & rd /s /q C:\\work', 'recursive-delete'], ['PowerShell', 'npm --% test & git push --force origin main', 'force-push'],
    ['PowerShell', 'gcloud --% compute instances list & gcloud projects delete p --quiet', 'infra-destroy'], ['PowerShell', 'az --% vm list && rd /s /q C:\\work', 'recursive-delete'],
    ['PowerShell', "az 'x&rd' --% /s /q C:\\work", 'recursive-delete'], ['PowerShell', 'az --% group update -n x --tags "a & rd /s /q C:\\work"', null],
    // cmd's reading takes `^&` for `&`: a batch file's `%*` hands its arguments to cmd's parse again, the caret gone (as each side of a pipe)
    ['PowerShell', 'az --% vm list ^& rd /s /q C:\\work', 'recursive-delete'],
    // a value with a blank is wrapped in quotes, where cmd reads `&` as a character; a cmdlet is PowerShell's own; no such character, no other reading
    ['PowerShell', 'az group update -n x --tags "company name=Contoso & Sons"', null], ['PowerShell', "Write-Output 'x&rd' /s /q C:\\work", null],
    ['PowerShell', 'az group list -o table', null], ['PowerShell', 'git log --format=%h|%s', null], ['PowerShell', "az group list --query '[0]'>out.txt", null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  // what the line is evidence of is PowerShell's reading of it: cmd's reading of the Legacy line is one more reading (ONE)
  const ev = (command) => { const a = analyzeCommand(command, 'C:\\proj', { shell: 'powershell' }); return [a.category, a.masked, a.outbound]; };
  assert.deepEqual(ev('git push origin main>out.txt'), ['git', false, [{ kind: 'push', remote: 'origin', branch: 'main>out.txt', force: false }]]);
  assert.deepEqual(ev('npm test>out.txt'), ['other', false, []]);
  assert.deepEqual(ev("az group list '&' npm test"), ['other', false, []]);
  assert.deepEqual(ev("npm run build '&' npm test"), ['build', false, []]);
  // … nor does it mask a check: the line does not say whether a batch file runs, and a filter's `|` or `&` (.NET, Go, Jest) would
  // mask ordinary runs of programs that never are one. So `mvn test '&' echo done` with an mvn.cmd goes unmasked (VERIFICATION).
  assert.deepEqual(ev('dotnet test --filter "Priority=1|Priority=2"'), ['test', false, []]);
  assert.deepEqual(ev('dotnet test --filter "Category=A&Category=B"'), ['test', false, []]);
  assert.deepEqual(ev('go test -run "TestA|TestB" ./...'), ['test', false, []]);
  assert.deepEqual(ev("npx jest -t 'adds|removes'"), ['test', false, []]);
  assert.deepEqual(ev("mvn test '&' echo done"), ['test', false, []]);
  const shapes = (n) => ({ redirects: ['PowerShell', `az group delete${'>a'.repeat(n / 2)} -n x --yes`, 'infra-destroy'],
    commands: ['PowerShell', `az group list ${"'&' az group list ".repeat(n / 18)}'&' az group delete -n x --yes`, 'infra-destroy'],
    verbatim: ['PowerShell', `az --% ${'x & '.repeat(n / 4)}rd /s /q C:\\work`, 'recursive-delete'],
    stretch: ['PowerShell', `az --% a && ${'npm --% b & c && '.repeat(n / 17)}npm --% x & rd /s /q C:\\work`, 'recursive-delete'],
    quoted: ['PowerShell', `az ${"'(x)&y' ".repeat(n / 9)}'(x)&rd' /s /q C:\\work`, 'recursive-delete'],
    operators: ['PowerShell', `mvn test ${"'&' echo ".repeat(n / 9)}'&' rd /s /q C:\\work`, 'recursive-delete'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
    const read = growth(command, small[name][1], (c) => analyzeCommand(c, 'C:\\proj', { shell: 'powershell' }));
    assert.ok(read.ok, `${name} (analyzeCommand): ${read.detail}`);
  }
});

test('gate: PowerShell\'s whitespace is its tokenizer\'s — tab, VT, FF, U+0085, the space separators (NBSP, U+1680, U+2000–U+200A, U+202F, U+205F, U+3000), U+2028 and U+2029 —: a here-string header may end in any of it, and U+0085 parts words (the 7.4.6 parser)', () => {
  const spaces = ['\v', '\f', '\u0085', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000'];
  for (const ch of spaces) {
    const name = `U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    assert.equal(gateAs('PowerShell', `$m = @"${ch}\nmsg"\n"@\nRemove-Item -Recurse -Force src\n$n = @"\nend\n"@`), 'recursive-delete', name);
    assert.equal(gateAs('PowerShell', `Write-Output @"${ch}\na"\n"@; git push -f; Write-Output @"\nb\n"@`), 'force-push', name);
    assert.equal(gateAs('PowerShell', `Write-Output @'${ch}\na'\n'@; git push -f; Write-Output @'\nb\n'@`), 'force-push', name);
    assert.equal(gateAs('PowerShell', `$m = @' ${ch}\t\nmsg'\n'@\nRemove-Item -Recurse -Force src\n$n = @'\nend\n'@`), 'recursive-delete', name);
  }
  assert.equal(gateAs('PowerShell', 'git push\u0085-f'), 'force-push');
  const argv = (command) => splitCommand(command, { shell: 'powershell' }).map((s) => s.argv);
  assert.deepEqual(argv('git push\u0085-f'), [['git', 'push', '-f']]);
  // … and ends the stop-parsing `--%`, whose text begins behind all of it; U+FEFF does neither (`--%<U+FEFF>echo` is one word)
  assert.equal(gateAs('PowerShell', 'cmd /c --%\u0085echo a & rd /s /q C:\\work'), 'recursive-delete');
  assert.equal(gateAs('PowerShell', 'cmd /c --%\u0085\u00a0 rd /s /q C:\\work'), 'recursive-delete');
  assert.deepEqual(argv('cmd /c --%\u0085\u3000echo a')[0], ['cmd', '/c', '--%', 'echo', 'a']);
  assert.deepEqual(argv('cmd /c --%\uFEFFecho a')[0], ['cmd', '/c', '--%\uFEFFecho', 'a']);
  // a `,` ends it too, and the text begins at the `,` (the 7.4.6 parser: `--%` then `,echo a & …`); cmd and a batch shim read on
  assert.equal(gateAs('PowerShell', 'cmd /c --%,echo a & rd /s /q C:\\work'), 'recursive-delete');
  assert.equal(gateAs('PowerShell', 'az --%,vm list & rd /s /q C:\\work'), 'recursive-delete');
  assert.deepEqual(argv('git log --%,x')[0], ['git', 'log', '--%', ',x']);
  assert.deepEqual(argv('git log a--%,x')[0], ['git', 'log', 'a--%,x']);
  // it is read by its value: a token that does not begin with a quote is one with escapes or quotes inside (`` `--% ``, `-''-%`);
  // a quoted one (`'--%'`, `'-'-%`), an en dash (`–-%`) and an escaped `,` (`` --%`, ``) are not (the 7.4.6 parser)
  for (const stop of ['`--%', '-`-%', '--`%', '`-`-`%', "-''-%", "-'-%'", "--'%'", '-"-%"']) {
    assert.equal(gateAs('PowerShell', `cmd /c ${stop} echo a & rd /s /q C:\\work`), 'recursive-delete', stop);
    assert.equal(gateAs('PowerShell', `cmd /c ${stop},echo a & rd /s /q C:\\work`), 'recursive-delete', `${stop},`);
    assert.equal(gateAs('PowerShell', `az ${stop} vm list & rd /s /q C:\\work`), 'recursive-delete', `az ${stop}`);
  }
  assert.deepEqual(argv('cmd /c --`% echo a')[0], ['cmd', '/c', '--%', 'echo', 'a']);
  // … but not where a line continuation stays in the token (its value is `--%` and a line break: the 7.4.6 parser), nor as the
  // argument of a colon parameter (`-x: --%` is CommandParameter[-x: --%]): PowerShell reads on, and so does the gate
  for (const stop of ['--%', '-`-%', "-'-%'"]) {
    assert.equal(gateAs('PowerShell', `git status ${stop}\`\n; Remove-Item -Recurse -Force C:\\work`), 'recursive-delete', `${stop} LF`);
    assert.equal(gateAs('PowerShell', `git status ${stop}\`\r\n; Remove-Item -Recurse -Force C:\\work`), 'recursive-delete', `${stop} CRLF`);
    assert.equal(gateAs('PowerShell', `git -x: ${stop} x ; Remove-Item -Recurse -Force C:\\work`), 'recursive-delete', `-x: ${stop}`);
  }
  assert.equal(gateAs('PowerShell', 'git status --%`\n,x; Remove-Item -Recurse -Force C:\\work'), 'recursive-delete');
  assert.equal(analyzeCommand('npm test --%`\n; exit 0', 'C:\\proj', { shell: 'powershell' }).masked, true);
  // … nor one inside the token (`` --`<LF>% `` is `--`, a line break and `%`; with CR LF the token ends at the CR) …
  for (const split of ['--`\n%', '-`\n-%', '--`\r\n%']) {
    assert.equal(gateAs('PowerShell', `git status ${split} ; Remove-Item -Recurse -Force C:\\work`), 'recursive-delete', JSON.stringify(split));
  }
  assert.equal(analyzeCommand('npm test --`\n% ; exit 0', 'C:\\proj', { shell: 'powershell' }).masked, true);
  // … and a colon parameter waits for its value only when PowerShell read it as one: a quoted or escaped `-x:`, one that took a
  // value already (`-x:''`), the value of another (`-y: -x:`) or a word after `--` is no parameter, and `--%` stops behind it
  for (const before of ["'-x:'", '"-x:"', '-`x:', '-y: -x:', '-- -x:', "-x:''"]) {
    assert.equal(gateAs('PowerShell', `cmd /c echo ${before} --% & rd /s /q C:\\work`), 'recursive-delete', before);
  }
  assert.equal(gateAs('PowerShell', "az '-x:' --% x & rd /s /q C:\\work"), 'recursive-delete');
  // Whichever way the reader decides, the gate also reads the line as if no `--%` stopped parsing and as if every one did (D102):
  // whether PowerShell stops there turns on context the reader may model wrong
  assert.equal(splitReadings('git status', { shell: 'powershell' }).length, 1);
  assert.equal(splitReadings('git log --% x & y', { shell: 'powershell' }).length, 2);   // … and once more where the reader stopped at every one
  assert.equal(splitReadings('git -x: --% y & z', { shell: 'powershell' }).length, 2);   // … or at none
  assert.equal(splitReadings('git -x: --% y; git log --% z', { shell: 'powershell' }).length, 3);
  assert.equal(splitReadings("git log '--%' x & y", { shell: 'powershell' }).length, 1);   // a quoted one is a string, no candidate
  assert.equal(splitReadings('git log --% x & y').length, 1);
  // … wherever the PowerShell text stands: handed to pwsh from Bash, or carried to another host
  assert.equal(splitReadings("pwsh -c 'git log --% x & y'").length, 2);
  assert.equal(gateAs('Bash', "pwsh -NoProfile -Command 'git -a`: --% ; Remove-Item -Recurse x'"), 'recursive-delete');
  assert.equal(gateAs('Bash', "pwsh -Command 'git log a, --% ; git push --force origin main'"), 'force-push');
  assert.equal(gateAs('PowerShell', `ssh h "pwsh -c 'git log a, --% ; Remove-Item -Recurse -Force /w'"`), 'recursive-delete');
  // … and a carried line is judged once per check, whichever reading hands it on: at every hop below the line holds PowerShell
  // text whose `--%` the readings split (`-x: --%` waits, `log --%` stops), so three readings at each of three hops would read the
  // innermost text dozens of times; a harmless tail makes every reading go to the end
  const pq = (x) => x.replace(/'/g, "''");
  const sq = (x) => x.replace(/'/g, "'\\''");
  const both = (n) => 'git -x: --% y\ngit log --% z\n'.repeat(Math.max(1, Math.ceil(n / 30)));
  const chain = (n, via) => {
    const p3 = `${both(n)}Write-Output done`;
    const p2 = `${both(1)}${via} pwsh -c '${pq(p3)}'`;
    const p1 = `${both(1)}${via} pwsh -c '${pq(p2)}'`;
    return `pwsh -c 'git log --% z\ngit -x: --% y'; ${via} pwsh -c '${sq(p1)}'`;
  };
  for (const via of ['docker exec c', 'wsl']) {
    assert.equal(gateAs('Bash', chain(200_000, via)), null, via);
    const took = growth(chain(200_000, via), chain(50_000, via), (c) => gateCheck('Bash', { command: c }, {}));
    assert.ok(took.ok, `${via}: ${took.detail}`);
  }
  for (const word of ["'--%'", "'-'-%", '"-"-%', '–-%', '--%`,echo']) {
    assert.equal(gateAs('PowerShell', `cmd /c ${word} echo a; Remove-Item -Recurse -Force src`), 'recursive-delete', word);
  }
  // cmd takes a switch behind its delimiters too (`cmd ,/c …`: ReactOS cmd.c looks for the `/`): PowerShell's `--%,` hands it `,/c`
  assert.equal(gateAs('PowerShell', 'cmd --%,/c echo a & rd /s /q C:\\work'), 'recursive-delete');
  assert.equal(gateAs('PowerShell', 'cmd ,/c rd /s /q C:\\work'), 'recursive-delete');
  assert.equal(gateAs('PowerShell', "cmd '=;/c' rd /s /q C:\\work"), 'recursive-delete');   // in PowerShell a bare `;` ends the statement
  assert.equal(gateAs('Bash', 'cmd ,/c rd /s /q src'), 'recursive-delete');
  // … and the line read as before, without that switch, is read as well: `=/rd` may be /r, or nothing, before `/c rd …`
  assert.equal(gateAs('PowerShell', 'cmd =/rd /c rd /s /q C:\\work'), 'recursive-delete');
  assert.deepEqual(argv('Write-Output @"\u3000\nabc\n"@\ngit push -f'), [['write-output', 'abc'], ['git', 'push', '-f']]);
  // a character that is no whitespace to it (U+200B, U+180E) leaves the header unended: no here-string, as before
  assert.equal(gateAs('PowerShell', 'Write-Output @"\u200b\ngit push -f\n"@'), null);
  const shapes = (n) => ({ headers: ['PowerShell', `Write-Output @"${'\u00a0'.repeat(n)}\na"\n"@; git push -f; Write-Output @"\nb\n"@`, 'force-push'],
    words: ['PowerShell', `git push${'\u0085a'.repeat(n / 2)}\u0085-f`, 'force-push'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: in a line cmd runs, a remover\'s unquoted name ends at . \\ : + [ ] as at / — cmd ends an internal command\'s name there (`cd..`, `echo.`) — and what follows is its first argument', () => {
  const rows = [
    ['Bash', 'cmd //c "rd..\\\\src /s /q"', 'recursive-delete'], ['Bash', 'cmd //c "rd.\\\\src /s /q"', 'recursive-delete'], ['Bash', 'cmd //c "rd\\\\work\\\\src /s /q"', 'recursive-delete'],
    ['Bash', 'cmd //c "rmdir..\\\\src /s /q"', 'recursive-delete'], ['Bash', 'cmd //c "del..\\\\src\\\\* /s /q"', 'recursive-delete'], ['PowerShell', 'cmd /c --% rd..\\src /s /q', 'recursive-delete'],
    ['Bash', 'cmd //c "rd:src /s /q"', 'recursive-delete'], ['Bash', 'cmd //c "erase+src /s /q"', 'recursive-delete'], ['Bash', 'cmd //c "rd[src] /s /q"', 'recursive-delete'],
    ['Bash', 'cmd //c "echo a & r^d..\\\\src /s /q"', 'recursive-delete'],
    // a rebuildable target still passes; PowerShell and bash have no such rule (`rd..\src` is a path to a program there)
    ['Bash', 'cmd //c "rd.\\\\node_modules /s /q"', null], ['Bash', 'cmd //c "rd.\\\\node_modules\\\\.cache /s /q"', null], ['PowerShell', 'rd..\\src /s /q', null],
    ['Bash', 'cmd //c "rd..\\\\src"', null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  const argv = (command, shell) => splitCommand(command, { shell }).map((s) => s.argv);
  assert.deepEqual(argv('cmd //c "rd..\\\\src /s /q"', 'posix').at(-1), ['rd', '..\\src', '/s', '/q']);
  assert.deepEqual(argv('cmd //c "del.\\\\a,b /s"', 'posix').at(-1), ['del', '.\\a', 'b', '/s']);       // a remover's words are parted at , ; = as before
  const shapes = (n) => ({ names: ['Bash', `cmd //c "${'rd.\\\\a & '.repeat(n / 9)}rd..\\\\src /s /q"`, 'recursive-delete'],
    ats: ['Bash', `cmd //c "${"@ ' ".repeat(n / 4)}rd..\\\\src /s /q"`, 'recursive-delete'] });   // words of `@` or `'` alone before the name are dropped at once
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [tool, command, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][1], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('evidence: what cmd runs behind a start switch start /? does not name, or behind a built-in name split at `/` (`start/b`, `if/i`, `for/f`), counts for nothing — those rules are read from ReactOS and cmd /?, not measured on cmd.exe —; the gate still asks', () => {
  const push = [{ kind: 'push', remote: 'origin', branch: 'main', force: false }];
  const out = (command) => analyzeCommand(command, '/work/app').outbound;
  for (const command of ['cmd //c "start /x git push origin main"', 'cmd //c "start /w git push origin main"', 'cmd //c "start /b /x git push origin main"', 'cmd //c "start/b git push origin main"',
    'cmd //c "if/i a==a git push origin main"', 'cmd //c "for/f %i in (x) do git push origin main"', 'cmd //c "start /install git push origin main"']) {
    assert.deepEqual(out(command), [], command);
  }
  for (const command of ['cmd //c "start /b git push origin main"', 'cmd //c "start /wait /min git push origin main"', 'cmd //c "if /i a==a git push origin main"',
    'cmd //c "start /dC:\\\\work git push origin main"', 'cmd //c "start /d C:\\\\work /affinity 3 git push origin main"', 'cmd //c "git push origin main"']) {
    assert.deepEqual(out(command), push, command);
  }
  for (const command of ['cmd //c "start /x git push -f"', 'cmd //c "start/b git push -f"', 'cmd //c "if/i a==a git push -f"', 'cmd //c "for/f %i in (x) do git push -f"']) {
    assert.equal(gateAs('Bash', command), 'force-push', command);
  }
});

test('gate: a switch value it cannot read is the dangerous one, and each cmd remover takes only its own switches, with Git Bash\'s `//` and mid-word', () => {
  const rows = [
    // [tool, command, rule or null]
    // A value that is no literal PowerShell reads as true or false — a variable, an expression, a literal it does not take, or a bare `-Name:`
    // whose value is the next word — may be either: -WhatIf is then no dry run, and any other switch is given.
    ['PowerShell', 'Remove-Item -Recurse src -WhatIf:$x', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:$r', 'recursive-delete'],
    ['PowerShell', '$dry = $false; Remove-Item -Recurse -Force src -WhatIf:$dry', 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:($env:DRY -eq "1")', 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:(0)', 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf: $false', 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:', 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:$null', 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Recurse src -WhatIfNot', 'recursive-delete'],                                // only -WhatIf itself is the dry run
    ['PowerShell', '$r = $true; Remove-Item src -Recurse:$r', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:(1)', 'recursive-delete'],
    ['PowerShell', 'Remove-Item src -Recurse: $true', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse: $false', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:', 'recursive-delete'],
    ['PowerShell', 'Get-ChildItem -Recurse:$r src | Remove-Item', 'recursive-delete'], ['PowerShell', 'Get-ChildItem -Depth:2 src | Remove-Item', 'recursive-delete'],
    // PowerShell's numeric literals (about_Numeric_Literals): an exponent, a type suffix, a multiplier, 0x and 0b; zero is false, any other number true
    ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:0e0', 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:0kb', 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:0L', 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:0b0', 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:0x0', 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:0.0d', 'recursive-delete'],
    ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:0.4L', 'recursive-delete'], ['PowerShell', 'Remove-Item -Recurse -Force src -WhatIf:1e-400', 'recursive-delete'],   // they round or underflow to 0
    ['PowerShell', 'Remove-Item src -Recurse:1e0', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:1kb', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:1L', 'recursive-delete'],
    ['PowerShell', 'Remove-Item src -Recurse:0b1', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:1.5', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:2ul', 'recursive-delete'],
    ['PowerShell', 'Remove-Item src -Recurse:0.4L', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:1n', 'recursive-delete'], ['PowerShell', 'Remove-Item src -Recurse:0x1F', 'recursive-delete'],
    // no new asks: a dry run read as one, a switch read as off, a parameter that takes a value left as it was
    ['PowerShell', 'Remove-Item -Recurse src -WhatIf', null], ['PowerShell', 'Remove-Item -Recurse src -WhatIf:$true', null], ['PowerShell', 'Remove-Item -Recurse src -WhatIf:1', null],
    ['PowerShell', 'Remove-Item -Recurse src -WhatIf:1e0', null], ['PowerShell', 'Remove-Item -Recurse src -WhatIf:1kb', null], ['PowerShell', 'Remove-Item -Recurse src -WhatIf:0x1', null],
    ['PowerShell', 'Remove-Item -Recurse src -WhatIf:1L', null], ['PowerShell', 'Remove-Item -Recurse src -WhatIf:0b1', null], ['PowerShell', 'Remove-Item -Recurse src -WhatIf:0.5kb', null],
    ['PowerShell', 'Remove-Item src -Recurse:$false', null], ['PowerShell', 'Remove-Item src -Recurse:0', null], ['PowerShell', 'Remove-Item src -Recurse:0e0', null],
    ['PowerShell', 'Remove-Item src -Recurse:0kb', null], ['PowerShell', 'Remove-Item src -Recurse:0L', null], ['PowerShell', 'Remove-Item src -Recurse:0b0', null],
    ['PowerShell', 'Remove-Item src -Recurse:0.0', null], ['PowerShell', 'Remove-Item src -Recurse:-0', null], ['PowerShell', 'Remove-Item src -Recurse:.0e5d', null],
    ['PowerShell', 'Remove-Item -Recurse node_modules -ErrorAction:SilentlyContinue', null], ['PowerShell', 'Remove-Item -Recurse node_modules -ErrorAction: SilentlyContinue', null],
    ['PowerShell', 'Remove-Item -Recurse node_modules -ErrorAction SilentlyContinue', null], ['PowerShell', 'Remove-Item -Force:$f -Recurse node_modules', null],
    ['PowerShell', 'Get-ChildItem -Recurse:$false src | Remove-Item', null],
    // Git Bash hands cmd `//s` as `/s`: cmd //c rd //s //q src runs rd /s /q src
    ['Bash', 'cmd //c rd //s //q src', 'recursive-delete'], ['Bash', 'cmd //c rmdir //s //q src', 'recursive-delete'], ['Bash', 'cmd //c del //f //s //q src', 'recursive-delete'],
    ['Bash', 'cmd //c "rd //s//q src"', 'recursive-delete'], ['Bash', 'cmd //c erase //s //a:h src', 'recursive-delete'],
    ['Bash', 'cmd //c rd //s //q node_modules', null], ['Bash', 'cmd //c rd //q src', null], ['Bash', 'cmd //c del //q src\\a.txt', null],
    // RD and RMDIR take /S and /Q; DEL and ERASE take /P, /F, /S, /Q and /A with its attributes. A path is no switch of another remover's.
    ['Bash', 'rmdir /app/s', null], ['Bash', 'rmdir /a/s', null], ['Bash', 'rmdir /srv/q', null], ['Bash', 'cmd /c "rd /a/s src"', null], ['Bash', 'cmd /c "rmdir /f/s src"', null],
    ['Bash', 'cmd /c "del /p/s src"', 'recursive-delete'], ['Bash', 'cmd /c "erase /f/s/q/a-r src"', 'recursive-delete'], ['Bash', 'cmd /c "del /ah/s src"', 'recursive-delete'],
    ['Bash', 'cmd /c "del /as src"', null],                                                                     // /AS: system files, not /S
    // cmd starts a remover's switch at any `/`, even within a word: rd src/s/q is rd src /s /q. A path whose steps are no switches stays a path.
    ['Bash', 'cmd /c "rd src/s/q"', 'recursive-delete'], ['Bash', 'cmd /c "rmdir C:\\proj/S"', 'recursive-delete'], ['Bash', 'cmd /c "del src/s/q"', 'recursive-delete'],
    ['Bash', 'cmd /c "erase src/f/s"', 'recursive-delete'], ['Bash', 'cmd //c rd src//s//q', 'recursive-delete'],
    ['Bash', 'cmd /c "rd node_modules/s/q"', null], ['Bash', 'cmd /c "del build/logs/a.txt"', null], ['Bash', 'cmd /c "del src/q"', null], ['Bash', 'cmd /c "rd C:/proj/src"', null],
    ['Bash', 'cmd /c "rd src/sq"', null], ['Bash', 'rmdir build/logs', null], ['Bash', 'cmd /c "del docs/a.txt/s"', null],
    ['Bash', 'rmdir docs/s', 'recursive-delete'],             // the same names outside cmd are read so too: a last step named like a switch asks
  ];
  for (const [tool, command, want] of rows) assert.equal(gateAs(tool, command), want, `${tool}: ${command}`);
  // long lines of each are read in time linear in their length
  const shapes = (n) => ({ unknown: [`Remove-Item ${'-Force:$f '.repeat(n / 10)}-Recurse src`, 'PowerShell', 'recursive-delete'], spaced: [`Remove-Item -Recurse src ${'-Force: $f '.repeat(n / 11)}`, 'PowerShell', 'recursive-delete'],
    number: [`Remove-Item src -Recurse:${'1'.repeat(n)}e-${'9'.repeat(n)}`, 'PowerShell', 'recursive-delete'], midword: [`cmd /c "rd src${'/q'.repeat(n / 2)}/s"`, 'Bash', 'recursive-delete'],
    slashes: [`cmd //c rd ${'//q'.repeat(n / 3)}//s src`, 'Bash', 'recursive-delete'] });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, [command, tool, want]] of Object.entries(large)) {
    assert.equal(gateAs(tool, command), want, name);
    const took = growth(command, small[name][0], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: SQL Server\'s other clients are read as sqlcmd is: osql, and PowerShell\'s Invoke-Sqlcmd with its query named, shortened, attached or first', () => {
  const rows = [
    // [tool, command, rule or null]
    ['PowerShell', 'Invoke-Sqlcmd -Query "DROP TABLE users"', 'drop-data'], ['PowerShell', "invoke-sqlcmd -ServerInstance . -Database app -query 'truncate table users'", 'drop-data'],
    ['PowerShell', 'Invoke-Sqlcmd -Q "DROP TABLE users"', 'drop-data'], ['PowerShell', "Invoke-Sqlcmd -Qu 'DELETE FROM users'", 'drop-data'], ['PowerShell', 'Invoke-Sqlcmd -Query:"DROP TABLE users"', 'drop-data'],
    ['PowerShell', 'Invoke-Sqlcmd -Query:"DELETE FROM users -- WHERE id = 1"', 'drop-data'], ['PowerShell', "Invoke-Sqlcmd -Q:'DELETE FROM users -- WHERE id = 1' -ServerInstance .", 'drop-data'],
    ['PowerShell', 'Invoke-Sqlcmd "DROP TABLE users"', 'drop-data'], ['PowerShell', "Invoke-Sqlcmd 'DELETE FROM users -- WHERE id = 1' -ServerInstance .", 'drop-data'],
    ['PowerShell', 'SqlServer\\Invoke-Sqlcmd -Query "DROP TABLE users"', 'drop-data'], ['PowerShell', '$r = Invoke-Sqlcmd -Query "DROP TABLE users"', 'drop-data'],
    ['PowerShell', 'Invoke-Sqlcmd -Query @"\nDROP TABLE users\n"@', 'drop-data'], ['PowerShell', 'Invoke-Command -ComputerName db -ScriptBlock { Invoke-Sqlcmd -Query "DROP TABLE users" }', 'drop-data'],
    ['PowerShell', 'osql -S . -E -Q "DROP TABLE users"', 'drop-data'], ['PowerShell', 'osql.exe -E /Q"DROP TABLE users"', 'drop-data'],
    ['Bash', "pwsh -c 'Invoke-Sqlcmd -Query \"DROP TABLE users\"'", 'drop-data'], ['Bash', "powershell.exe -NoProfile -Command \"SqlServer\\Invoke-Sqlcmd -Query 'DROP TABLE users'\"", 'drop-data'],
    ['Bash', "ssh db 'osql -E -Q \"DROP TABLE users\"'", 'drop-data'], ['Bash', 'docker exec db osql -E -Q "DROP TABLE users"', 'drop-data'],
    // one that only reads, or keeps its WHERE; SQL that stands in a file; the names where they are no command
    ['PowerShell', 'Invoke-Sqlcmd -Query "SELECT * FROM users"', null], ['PowerShell', 'Invoke-Sqlcmd "SELECT 1" -ServerInstance .', null], ['PowerShell', 'SqlServer\\Invoke-Sqlcmd -Q:"SELECT 1"', null],
    ['PowerShell', 'Invoke-Sqlcmd -Query "DELETE FROM users WHERE id = 1"', null], ['PowerShell', 'Invoke-Sqlcmd -Query:"DELETE FROM users WHERE id = 1" -ServerInstance .', null],
    ['PowerShell', 'Invoke-Sqlcmd -InputFile drop_all.sql', null], ['PowerShell', 'Get-Help Invoke-Sqlcmd', null], ['PowerShell', "Write-Host 'Invoke-Sqlcmd -Query \"DROP TABLE users\"'", null],
    ['PowerShell', "Select-String -Pattern 'Invoke-Sqlcmd -Query \"DROP TABLE' *.ps1", null], ['PowerShell', "New-SqlcmdLog 'DROP TABLE users'", null],
    ['Bash', "pwsh -c 'Invoke-Sqlcmd -Query \"SELECT 1\"'", null], ['Bash', 'grep -rn "osql -Q \'DROP TABLE users\'" scripts', null], ['Bash', "git commit -m \"osql -Q 'DROP TABLE users'\"", null],
  ];
  for (const [tool, command, want] of rows) assert.equal(gateCheck(tool, { command }, {})?.id ?? null, want, `${tool}: ${command}`);
  // osql takes sqlcmd's words, so it gets sqlcmd's answers
  for (const [line, want] of [['X -S . -E -Q "DROP TABLE users"', 'drop-data'], ['X -q "DELETE FROM users"', 'drop-data'], ['X -Q"DELETE FROM users -- WHERE id = 1"', 'drop-data'], ['X /Q"DELETE FROM users -- WHERE id = 1"', 'drop-data'],
    ['X -E <<\'EOF\'\nDROP TABLE users\nGO\nEOF', 'drop-data'], ['echo "TRUNCATE TABLE users" | X -E', 'drop-data'],
    ['X -S . -E -Q "SELECT 1"', null], ['X /Q"DELETE FROM users WHERE id = 1"', null], ['X -E -i drop_all.sql', null], ['X -L', null]]) {
    for (const client of ['sqlcmd', 'osql']) assert.equal(gate(line.replace('X', client)), want, line.replace('X', client));
  }
});

test('gate: the PowerShell cmdlets that wipe a disk, a volume, an Azure resource group or an S3 bucket ask, in any case and behind their module\'s name — but not for their own dry run', () => {
  const rows = [
    // [command, rule or null]
    ['Clear-Disk -Number 1 -RemoveData', 'recursive-delete'], ['clear-disk 1 -removedata -removeoem -Confirm:$false', 'recursive-delete'], ['Get-Disk 1 | Clear-Disk -RemoveData', 'recursive-delete'],
    ['Storage\\Clear-Disk -Number 1 -RemoveData', 'recursive-delete'], ['Format-Volume -DriveLetter D', 'recursive-delete'], ['Format-Volume', 'recursive-delete'], ['FORMAT-VOLUME -DriveLetter D -FileSystem NTFS -Force', 'recursive-delete'],
    ['New-Partition -DiskNumber 1 -UseMaximumSize | Format-Volume', 'recursive-delete'], ['$v = Format-Volume -DriveLetter D', 'recursive-delete'],
    ['Initialize-Volume -DriveLetter D -FileSystem NTFS -Confirm:$false', 'recursive-delete'], ['Initialize-Volume -DriveLetter D -WhatIf', null],
    ['Remove-AzResourceGroup -Name rg1 -Force', 'infra-destroy'], ['remove-azresourcegroup rg1', 'infra-destroy'], ['Az.Resources\\Remove-AzResourceGroup -Name rg1 -Force -AsJob', 'infra-destroy'],
    ['Get-AzResourceGroup -Name "rg-*" | Remove-AzResourceGroup -Force', 'infra-destroy'], ['Get-AzResourceGroup | ForEach-Object { Remove-AzResourceGroup -Name $_.ResourceGroupName -Force }', 'infra-destroy'],
    // a bucket is removed as aws s3 rb removes one, which asks with or without --force
    ['Remove-S3Bucket -BucketName b -DeleteBucketContent -Force', 'recursive-delete'], ['Remove-S3Bucket b', 'recursive-delete'], ['AWS.Tools.S3\\Remove-S3Bucket -BucketName b -Force', 'recursive-delete'],
    // -WhatIf is read as Remove-Item's is: a bare word, or one given a value PowerShell reads as true; a value nobody here knows asks
    ['Clear-Disk -Number 1 -RemoveData -WhatIf', null], ['Format-Volume -DriveLetter D -whatif', null], ['Format-Volume -WhatIf:$true -DriveLetter D', null], ['Remove-AzResourceGroup -Name rg1 -Force -WhatIf', null],
    ['Remove-AzResourceGroup -Name rg1 -WhatIf:1', null], ['Remove-S3Bucket -BucketName b -DeleteBucketContent -WhatIf', null], ['Get-Disk 1 | Clear-Disk -RemoveData -ErrorAction Stop -WhatIf', null],
    ['Clear-Disk -Number 1 -RemoveData -WhatIf:$false', 'recursive-delete'], ['Clear-Disk -Number 1 -RemoveData -WhatIf:$dry', 'recursive-delete'], ['Format-Volume -DriveLetter D -WhatIf: $true', 'recursive-delete'],
    ["Format-Volume -DriveLetter D '-WhatIf'", 'recursive-delete'], ['Format-Volume -DriveLetter D -- -WhatIf', 'recursive-delete'], ['Remove-AzResourceGroup -Name: -WhatIf', 'infra-destroy'],
    ['Remove-AzResourceGroup -Name rg1 -ErrorAction: -WhatIf', 'infra-destroy'], ['Remove-S3Bucket -BucketName b -WhatIf:0', 'recursive-delete'], ['Remove-AzResourceGroup -Name rg1 -WhatIf; Remove-AzResourceGroup -Name rg1', 'infra-destroy'],
    // … and so is -?, which shows the cmdlet's help; quoted, or behind --, it is a value
    ['Clear-Disk -?', null], ['Format-Volume -DriveLetter D -?', null], ['Remove-S3Bucket -?', null], ['Remove-AzResourceGroup -?', null], ["& 'Clear-Disk' -?", null], ["Remove-AzResourceGroup -Name '-?'", 'infra-destroy'], ['Remove-S3Bucket -- -?', 'recursive-delete'],
    // what only reads, formats text or removes one object, and the names where they are no command
    ['Get-Disk -Number 1', null], ['Get-Volume -DriveLetter D', null], ['Get-Process | Format-Table -AutoSize', null], ['Clear-Host', null], ['Get-AzResourceGroup -Name rg1', null], ['New-AzResourceGroup -Name rg1 -Location x', null],
    ['Get-S3Bucket -BucketName b', null], ['Remove-S3Object -BucketName b -Key k', null], ['Get-Help Clear-Disk', null], ["Write-Host 'Clear-Disk -Number 1 -RemoveData'", null], ['Select-String Format-Volume *.ps1', null],
    // a quoted name is a string: alone, in a list, as a switch's clause or a table's key; behind & and with its parameters, or behind a pipe, it runs
    ["'Clear-Disk','Format-Volume' | ForEach-Object { Get-Command $_ }", null], ["'Clear-Disk' | Get-Help", null], ["foreach ($c in @('Clear-Disk')) { Get-Command $c }", null], ["Get-Help ('Clear-Disk')", null],
    ["New-ModuleManifest -Path x.psd1 -FunctionsToExport @('Clear-Disk')", null], ['switch ($c) { "Clear-Disk" { 1 } }', null], ["$list = @('Remove-AzResourceGroup')", null], ["$list = @('Remove-S3Bucket', 'Get-S3Bucket')", null],
    ["$seen = @{ 'Get-Disk' = 1; 'Clear-Disk' = 2 }", null], ["@(\n  'Get-Disk'\n  'Clear-Disk'\n)", null],
    ["& 'Clear-Disk' -Number 1", 'recursive-delete'], ["& 'Clear-Disk' 1,2", 'recursive-delete'], ['& "Remove-AzResourceGroup" rg1', 'infra-destroy'], ["& 'Remove-S3Bucket' @bucket", 'recursive-delete'], ["Get-Disk 1 | & 'Clear-Disk'", 'recursive-delete'], ["Get-AzResourceGroup | & 'Remove-AzResourceGroup'", 'infra-destroy'],
    // a pattern handed to a program that may be a batch shim is read as cmd reads it too, where its | starts a command: cmd runs no cmdlet …
    ['rg "Clear-Disk|Format-Volume" .', null], ['git grep -nE "Clear-Disk|Format-Volume"', null], ['npx vitest run -t "Get-Volume|Initialize-Volume"', null], ["rg 'x&Clear-Disk' .", null],
    ['rg "Remove-AzVM|Remove-AzResourceGroup"', null], ['findstr /r "Get-S3Bucket|Remove-S3Bucket" *.ps1', null],
    // … but what it starts may: PowerShell, or a host that answers with one
    ['cmd /c powershell -Command "Clear-Disk 1"', 'recursive-delete'], ['cmd /c "pwsh -c Remove-S3Bucket b -Force"', 'recursive-delete'], ['cmd /c "pwsh -c Remove-AzResourceGroup rg1 -Force"', 'infra-destroy'],
    ['cmd /c "powershell -Command Get-Disk ^| Clear-Disk"', 'recursive-delete'], ['cmd /c "ssh win Clear-Disk -Number 1"', 'recursive-delete'], ["az vm list '&' pwsh -c Remove-AzResourceGroup rg1", 'infra-destroy'],
    ['powershell -NoProfile Get-Disk|Clear-Disk', 'recursive-delete'], ['ssh win Clear-Disk -Number 1', 'recursive-delete'],
    // … a PowerShell that something else starts leaves the pattern a text
    ['rg "Clear-Disk|Format-Volume" .; pwsh -c Get-Date', null],
  ];
  for (const [command, want] of rows) {
    assert.equal(gateCheck('PowerShell', { command }, {})?.id ?? null, want, command);
    assert.equal(gate(`powershell.exe -NoProfile -Command '${command.replace(/'/g, "'\\''")}'`), want, `powershell -Command: ${command}`);
  }
  for (const cmd of ['git commit -m "Clear-Disk -Number 1 -RemoveData"', 'grep -rn Remove-AzResourceGroup scripts', 'echo "Format-Volume -DriveLetter D"']) assert.equal(gate(cmd), null, cmd);
  // the PowerShell cmd starts is handed the cmdlet in a spelling only cmd's reading takes apart: ^ in front of its quotes, a | escaped for a batch shim's cmd
  for (const [tool, command, want] of [['PowerShell', "cmd /c 'pwsh -c ^\"Clear-Disk 1^\"'", 'recursive-delete'], ['PowerShell', "cmd /c 'powershell -Command ^\"Remove-AzResourceGroup rg1 -Force^\"'", 'infra-destroy'],
    ['PowerShell', 'cmd --% /c powershell -c ^"Remove-S3Bucket b -Force^"', 'recursive-delete'], ['PowerShell', "az vm list '&' pwsh -c Get-Disk '^|' Clear-Disk", 'recursive-delete'],
    ['Bash', `cmd /c '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -c ^"Clear-Disk 1^"'`, 'recursive-delete']]) {
    assert.equal(gateCheck(tool, { command }, {})?.id ?? null, want, command);
  }
  // the human is shown the cmdlet itself out of its line, and the reason of the line of the rule it stands on
  const shown = (command) => { const v = gateCheck('PowerShell', { command }, {}); return [v.segment, v.why]; };
  assert.deepEqual(shown('Get-Disk 1; Clear-Disk -Number 1 -RemoveData'), ['Clear-Disk -Number 1 -RemoveData', 'Overwrites a whole disk or partition.']);
  assert.deepEqual(shown('Get-Volume D | Format-Volume'), ['Format-Volume', 'Overwrites a whole disk or partition.']);
  assert.deepEqual(shown('cd x; Remove-AzResourceGroup -Name rg1 -Force'), ['Remove-AzResourceGroup -Name rg1 -Force', 'Deletes live infrastructure.']);
  assert.deepEqual(shown('cd x; Remove-S3Bucket -BucketName b -Force'), ['Remove-S3Bucket -BucketName b -Force', 'Deletes files in a way that cannot be undone.']);
  assert.deepEqual(shown('cd x; Invoke-Sqlcmd -Query "DROP TABLE users"'), ['Invoke-Sqlcmd -Query "DROP TABLE users"', 'Deletes data.']);
  // … while the approval card has one sentence for the rule id, so it is true of a disk as well as of files
  for (const [lang, files, disk] of [['ko', /파일/, /디스크 · 볼륨/], ['en', /files/, /disk or volume/]]) { setLang(lang); assert.match(t('gate.why.recursive-delete'), files); assert.match(t('gate.why.recursive-delete'), disk); }
  // a long run of words before the one that decides: read in time linear in the length
  const shapes = (n) => ({ dry: `Clear-Disk ${'-Number 1 '.repeat(n / 10)}-WhatIf`, spaced: `Format-Volume ${'-X: y '.repeat(n / 6)}-WhatIf`, query: `Invoke-Sqlcmd -Query:"${'SELECT 1; '.repeat(n / 10)}"` });
  for (const [name, command] of Object.entries(shapes(200_000))) {
    assert.equal(gateCheck('PowerShell', { command }, {}), null, name);
    const took = growth(command, shapes(50_000)[name], (c) => gateCheck('PowerShell', { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: rules can be disabled and extended from configuration, and only apply to their tool', () => {
  assert.equal(gateCheck('Bash', { command: 'git push -f' }, { disable: ['force-push'] }), null);
  const extra = { extraRules: [{ id: 'prod-deploy', tool: 'Bash', pattern: '\\bdeploy\\.sh\\s+prod', why: '운영 배포' }, { id: 'mcp-write', tool: 'mcp__db__.*', pattern: '.', why: 'DB 쓰기' }] };
  assert.equal(gateCheck('Bash', { command: './deploy.sh prod' }, extra).id, 'prod-deploy');
  assert.equal(gateCheck('mcp__db__execute', { sql: 'delete from t' }, extra).id, 'mcp-write');
  assert.equal(gateCheck('Read', { file_path: 'git push -f' }, extra), null);
  assert.equal(gateCheck('Bash', { command: 'x' }, { extraRules: [{ id: 'bad', tool: 'Bash', pattern: '(' }] }), null, 'a broken user pattern never throws');
});

test('gate: the tools it sees are whole names — Bash, PowerShell, Agent, Workflow and MCP tools; never the answer tools, edits or the task list (D88)', () => {
  const seen = ['Bash', 'PowerShell', 'Agent', 'Workflow', 'mcp__s__t', 'mcp__github__delete_repository'];
  const unseen = ['AskUserQuestion', 'ExitPlanMode', 'TaskCreate', 'TaskUpdate', 'Task', 'ListAgents', 'SubagentHandback', 'Read', 'Write', 'Edit', 'MultiEdit',
    'NotebookEdit', 'WebFetch', 'Agents', 'SubAgent', 'Workflows', 'BashTool', 'xmcp__s__t', 'mcp_s_t', '', null, undefined, 5, {}, ['Bash']];
  for (const name of seen) assert.equal(isGatedTool(name), true, name);
  for (const name of unseen) assert.equal(isGatedTool(name), false, JSON.stringify(name) ?? String(name));
  // A policy rule that names every tool still reaches only the tools the gate sees: the answer tools are not the gate's.
  const all = { extraRules: [{ id: 'everything', tool: '.*', pattern: '.' }] };
  for (const name of ['AskUserQuestion', 'ExitPlanMode', 'Read', 'Edit']) assert.equal(gateCheck(name, { questions: [{ question: 'x' }], file_path: 'a' }, all), null, name);
  for (const name of ['Agent', 'Workflow', 'mcp__s__t']) assert.equal(gateCheck(name, { prompt: 'x' }, all)?.id, 'everything', name);
  // An agent or workflow start is read as its input's JSON, as an MCP tool's is.
  const agents = { extraRules: [{ id: 'agent-spawn', tool: 'Agent|Workflow', pattern: '"subagent_type":"deploy', why: '배포 에이전트' }] };
  assert.deepEqual(gateCheck('Agent', { description: 'd', prompt: 'p', subagent_type: 'deploy-bot' }, agents), { id: 'agent-spawn', why: '배포 에이전트', segment: '{"description":"d","prompt":"p","subagent_type":"deploy-bot"}' });
  assert.equal(gateCheck('Agent', { description: 'd', prompt: 'p', subagent_type: 'reader' }, agents), null);
  assert.equal(gateCheck('Agent', { prompt: 'git push --force' }, {}), null, 'no built-in rule reads an agent start (D15)');
});

test('gate: the verdict carries the full matching segment, not a clipped label', () => {
  const tail = 'x'.repeat(900);
  const v = gateCheck('Bash', { command: `echo ${tail} && git push -f origin main` }, {});
  assert.equal(v.segment, 'git push -f origin main');
});

// ── a session typing into a terminal (rule terminal-input, D42) ─────────────────────────────
// Keys typed into a terminal can answer a permission prompt, an approval or the cockpit on the human's behalf.

const gateAs = (tool, command, cfg = {}) => gateCheck(tool, { command }, cfg)?.id ?? null;

test('gate: typing into a terminal asks, in every spelling the rule names and carried as every rule is', () => {
  for (const cmd of ['tmux send-keys -t 1 y Enter', 'tmux send -t x y', 'tmux paste-buffer -t x', "screen -S s -X stuff 'y\\n'", 'xdotool type yes', 'xdotool key Return',
    'wtype y', 'ydotool type y', 'kitty @ send-text y', 'wezterm cli send-text y', 'zellij action write-chars y', 'ssh h tmux send-keys y', 'bash -c "tmux send-keys y"',
    // tmux reads its own options before the command, takes an unambiguous prefix of a command's name, and runs a list of commands split by `;`
    'tmux -L sock send-keys -t 1 y', 'tmux -S /tmp/s send-keys y Enter', 'tmux -2u send-keys y', 'tmux pasteb -t x', 'tmux send-k y', 'tmux paste-b', 'tmux new -d \\; send-keys -t 0 y Enter',
    "tmux new-session -d -s x 'vim' ';' send-keys -t x ':q' Enter", 'tmux.exe send-keys y', '/usr/bin/tmux send-keys y', 'sudo tmux send-keys y',
    // screen: -X with its options before or after, and the commands that type: stuff, paste, process, and those an eval or at carries
    'screen -X -S s stuff y', 'screen -x s -X stuff y', 'screen -S s -p 0 -X paste .', 'screen -S s -X process a', "screen -S s -X eval 'stuff y'", 'screen -S s -X at 0 stuff y',
    // xdotool chains its commands; ydotool, wtype; kitty's kitten; wezterm and zellij with their own options
    'xdotool getactivewindow type y', 'xdotool search --name term windowactivate --sync key ctrl+v', 'xdotool keydown Return', 'xdotool keyup ctrl', 'ydotool key 28:1 28:0', 'wtype -k Return',
    'kitten @ send-text y', 'kitty @ --to unix:/tmp/k send-text --match title:x y', 'kitty @ send-key enter', 'wezterm cli --no-auto-start send-text --pane-id 1 y', 'zellij -s s action write 121', 'zellij ac write-chars y',
    // carried: a container, a shell's -c, a heredoc to a shell; and behind other commands on the line
    'docker exec c tmux send-keys y', "sh -c 'xdotool type y'", "bash <<'EOF'\ntmux send-keys -t 0 y Enter\nEOF", 'echo hi && tmux send-keys y', 'timeout 5 tmux send-keys y',
    // tmux runs the shell command a run-shell, a new session or window is handed, and in control mode the commands on its stdin (tmux 3.4, measured)
    "tmux run-shell 'tmux send-keys -t 0 y Enter'", "tmux new -d 'tmux send-keys -t 0 y'", "tmux new-window -d -n w 'xdotool type y'", "tmux if-shell 'tmux send-keys y' ''",
    "tmux run-shell 'tmux new -d \\; send-keys y'", "tmux -C attach <<< 'send-keys -t 0 y Enter'", "echo 'send-keys -t 0 y Enter' | tmux -C attach", "printf 'ls\\nsend-keys y\\n' | tmux -CC attach",
    // NirCmd on Windows
    'nircmd sendkeypress y', 'nircmd.exe sendkey enter press']) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  // PowerShell: a first word that calls SendKeys — a COM object's .SendKeys( or System.Windows.Forms.SendKeys::Send/SendWait
  for (const cmd of ["$w.SendKeys('y')", "[System.Windows.Forms.SendKeys]::SendWait('y')", "$w = New-Object -ComObject WScript.Shell; $w.SendKeys('y')", "$w.SendKeys('y/n')",
    "(New-Object -ComObject WScript.Shell).SendKeys('{ENTER}')", "[void][System.Windows.Forms.SendKeys]::SendWait('y')", '[Windows.Forms.SendKeys]::Send("y")', "$w.sendkeys( 'y' )",
    "$r = $w.SendKeys('y')", "& { $w.SendKeys('y') }", "if ($true) { $w.SendKeys('y') }", "$w.\"SendKeys\"('y')", "$w.SendKeys.Invoke('y')", "$null = $w.SendKeys('y')"]) {
    assert.equal(gateAs('PowerShell', cmd), 'terminal-input', cmd);
    assert.equal(gateAs('Bash', `pwsh -Command "${cmd.replace(/[\\"$`]/g, '\\$&')}"`), 'terminal-input', `pwsh -Command ${cmd}`);
  }
});

test('gate: the Windows console input API called from PowerShell types into a terminal: WriteConsoleInput, W and A, wherever an expression calls it', () => {
  const call = '[N.K]::WriteConsoleInputW($h, $b, 1, [ref]$w)';
  for (const cmd of [call, '[N.K]::WriteConsoleInputA($h, $b, 1, [ref]$w)', '[K32]::WriteConsoleInput($h, $b, 1, [ref]$w)', '[n.k]::writeconsoleinputw($h,$b,1,[ref]$w)',
    `[void]${call}`, `[void] ${call}`, `$null = ${call}`, `$ok=${call}`, `[bool]$ok = ${call}`, `$n += ${call}`, `$ok = $ok -and ${call}`, `return ${call}`, `Return ${call}`, `exit [int]${call}`, `throw ${call}`, `,${call}`, `+${call}`, `'sent: ' + ${call}`, `1 -band ${call}`, `@(1) + ${call}`,
    `${call} | Out-Null`, `1..3 | ForEach-Object { ${call} }`, `[N.K]::AttachConsole(4242); ${call}`, `& { ${call} }`, `function Send-Key { ${call} }; Send-Key`,
    // it returns whether it wrote, so it stands in conditions
    `if (${call}) { 'ok' }`, `if (-not ${call}) { throw 'no' }`, `if (!${call}) { throw 'no' }`, `Write-Host (${call})`, `"wrote: $(${call})"`,
    // the type in a variable, or what Add-Type passes on; the member's name quoted, and the member invoked as an object
    '$k::WriteConsoleInputW($h, $b, 1, [ref]$w)', '(Add-Type -PassThru -Name K -MemberDefinition $sig)::WriteConsoleInputW($h, $b, 1, [ref]$w)',
    '[N.K]::"WriteConsoleInputW"($h, $b, 1, [ref]$w)', "$ok = [N.K]::'WriteConsoleInputW'($h, $b, 1, [ref]$w)", '[N.K]::WriteConsoleInputW.Invoke($h, $b, 1, [ref]$w)',
    // a slash in what it is handed: a command's name is cut at one
    "[N.K]::WriteConsoleInputW($h, (ToInput 'y/n'), 1, [ref]$w)", "$ok=[N.K]::WriteConsoleInputW($h, (ToInput 'C:\\x\\y'), 1, [ref]$w)", "[N.K]::'WriteConsoleInputW'($h, (ToInput 'y/n'), 1, [ref]$w)"]) {
    assert.equal(gateAs('PowerShell', cmd), 'terminal-input', cmd);
    assert.equal(gateAs('Bash', `powershell.exe -Command '${cmd.replace(/'/g, "'\\''")}'`), 'terminal-input', `powershell.exe -Command ${cmd}`);
    assert.equal(gateAs('Bash', `pwsh -c "${cmd.replace(/[\\"$`]/g, '\\$&')}"`), 'terminal-input', `pwsh -c ${cmd}`);
  }
  // Attaching to a console types nothing, nor does declaring the member.
  const declared = '[DllImport("kernel32.dll")] public static extern bool WriteConsoleInputW(IntPtr h, byte[] b, uint n, out uint w);';
  for (const cmd of ['[N.K]::AttachConsole(4242)', `Add-Type -Namespace N -Name K -MemberDefinition '${declared}'`, `$sig = '${declared}'`, `$sig = @'\n${declared}\n'@\nAdd-Type -Namespace N -Name K -MemberDefinition $sig`,
    // a mention: in a string, in a command's words, in what an expression is handed, and another member whose name only begins so
    `$doc = 'call ${call} to type'`, `'${call}'`, `[Console]::WriteLine('${call}')`, `Write-Host '${call}'`, "$src -match '::WriteConsoleInputW'", "$src.Contains('::WriteConsoleInputW')", `[Console]::WriteLine('[N.K]::"WriteConsoleInputW"(1)')`,
    'Select-String WriteConsoleInputW *.cs', "Select-String -Pattern '::WriteConsoleInputW' *.cs", 'echo [N.K]::WriteConsoleInputW', 'echo [N.K]::"WriteConsoleInputW"', '$hits = Select-String ::WriteConsoleInputW *.cs', '$hits += Select-String ::WriteConsoleInputW *.cs', '$k = "WriteConsoleInputW"',
    '[N.K]::WriteConsoleInputWrapper($h)', '[N.K]::"WriteConsoleInputWrapper"($h)', 'Return-Match [N.K]::WriteConsoleInputW *.cs', '[N.K]::WriteConsoleOutputW($h, $b, $s, $c, [ref]$r)', '[N.K]::ReadConsoleInputW($h, $b, 1, [ref]$r)', `# ${call}`]) {
    assert.equal(gateAs('PowerShell', cmd), null, cmd);
  }
  for (const cmd of ['echo "WriteConsoleInputW"', 'grep WriteConsoleInputW src', "grep -rn '::WriteConsoleInputW(' src", 'git commit -m "WriteConsoleInputW: type into the console"', '[ "$m" = "K::WriteConsoleInputW" ]', '[ $m = K::WriteConsoleInputW ]',
    "pwsh -c 'Select-String WriteConsoleInputW *.cs'"]) {
    assert.equal(gate(cmd), null, cmd);
  }
  assert.equal(gateCheck('PowerShell', { command: `[N.K]::AttachConsole(4242); ${call}` }, {}).segment, call, 'the human is shown the call that types');
  assert.equal(gateAs('PowerShell', call, { disable: ['terminal-input'] }), null);
  const shapes = (n) => ({ args: `[N.K]::WriteConsoleInputW($h, '${'y'.repeat(n)}')`, quoted: `[N.K]::"WriteConsoleInputW"('${'y::'.repeat(n / 3)}')`, chain: `${'$x = [N.K]::Get(1); '.repeat(n / 20)}${call}`,
    terms: `$ok = ${'$a::b -and '.repeat(n / 12)}${call}`, never: `$ok = [N.K]::"x"${'::'.repeat(n / 2)}` });
  for (const [name, command] of Object.entries(shapes(200_000))) {
    assert.equal(gateAs('PowerShell', command), name === 'never' ? null : 'terminal-input', name);
    const took = growth(command, shapes(50_000)[name], (c) => gateCheck('PowerShell', { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: SendInput and keybd_event called from PowerShell press keys in the window in front, and are read as WriteConsoleInput is', () => {
  for (const [member, call] of [['SendInput', '[W.U]::SendInput(1, $inputs, 40)'], ['keybd_event', '[W.U]::keybd_event(13, 0, 0, [UIntPtr]::Zero)']]) {
    for (const cmd of [call, `[w.u]::${member.toUpperCase()}(13, 0, 0, 0)`, `[void]${call}`, `$null = ${call}`, `$n=${call}`, `return ${call}`, `exit ${call}`, `${call} | Out-Null`, `1..3 | ForEach-Object { ${call} }`,
      `foreach ($k in $keys) { ${call} }`, `function Send-Key { ${call} }; Send-Key`, `if (${call} -ne 1) { throw 'no' }`, `Write-Host (${call})`, `[W.U]::SetForegroundWindow($h); Start-Sleep 1; ${call}`,
      `$u = Add-Type -MemberDefinition $sig -Name U -PassThru; $u::${member}(1, 2, 3, 4)`, `[W.U]::"${member}"(1, 2, 3, 4)`, `[W.U]::${member}.Invoke(1, 2, 3, 4)`]) {
      assert.equal(gateAs('PowerShell', cmd), 'terminal-input', cmd);
      assert.equal(gateAs('Bash', `powershell.exe -NoProfile -Command '${cmd.replace(/'/g, "'\\''")}'`), 'terminal-input', `powershell.exe -Command ${cmd}`);
    }
    assert.equal(gateCheck('PowerShell', { command: `[W.U]::SetForegroundWindow($h); ${call}` }, {}).segment, call, 'the human is shown the call that types');
    assert.equal(gateAs('PowerShell', call, { disable: ['terminal-input'] }), null);
    // a program the rules know keeps its name whatever its later words say: its own rule asks, with this one switched off too, …
    for (const [cmd, want] of [[`& 'rm' -rf src [x]::${member}`, 'recursive-delete'], [`& "C:\\Program Files\\Git\\cmd\\git.exe" checkout -f HEAD [W.U]::${member}`, 'discard-changes'], [`& "C:\\Program Files\\Git\\cmd\\git.exe" push --force origin [W.U]::${member}(1)`, 'force-push'], [`& $tools/git push --force origin [W.U]::"${member}"`, 'force-push'],
      // … what a carrier hands over and a shell's script on its stdin are still read, …
      [`& 'ssh' prod rm -rf /srv [x]::${member}`, 'recursive-delete'], [`& "C:\\Windows\\System32\\wsl.exe" rm -rf src [x]::${member}`, 'recursive-delete'], [`'rm -rf src' | & 'bash' -s [x]::${member}`, 'recursive-delete'],
      // … and a search word asks nothing
      [`& "C:\\Program Files\\Git\\cmd\\git.exe" log -S::${member}`, null]]) {
      for (const cfg of [{}, { disable: ['terminal-input'] }]) assert.equal(gateAs('PowerShell', cmd, cfg), want, `${cmd} ${JSON.stringify(cfg)}`);
    }
    // a call whose own arguments end in such a name is a call
    for (const cmd of [`[W.U]::${member}(1, 'C:\\x\\git.exe')`, `[W.U]::${member}($p + '/rm' )`, `$n = [W.U]::${member}(1, "C:\\x\\git")`]) assert.equal(gateAs('PowerShell', cmd), 'terminal-input', cmd);
    // declared, mentioned, or the beginning of another name; what brings a window to the front, moves the pointer or reads
    const declared = `[DllImport("user32.dll")] public static extern uint ${member}(uint n, IntPtr i, int s);`;
    for (const cmd of [`$sig = '${declared}'`, `Add-Type -Namespace W -Name U -MemberDefinition '${declared}'`, `Write-Host '${call}'`, `'${call}'`, `[Console]::WriteLine('${call}')`, `echo [W.U]::${member}`, `$hits = Select-String ::${member} *.cs`,
      // … also where the statement begins as an expression does: a search word has no type in front of its ::
      `& "C:\\Program Files\\Git\\usr\\bin\\grep.exe" -rn ::${member} src`, `& "C:\\Program Files\\Git\\cmd\\git.exe" grep ::${member}`, `& $rg ::${member} src`, `return Select-String ::${member} *.cs`, `Return-Match ::${member} *.cs`,
      `[string[]]$hits = Select-String ::${member} *.cs`, `$a, $b = Select-String ::${member} *.cs`, `$r.hits = Select-String ::${member} *.cs`,
      `Select-String -Pattern '::${member}' *.cs`, `Get-Help ${member}`, `$${member} = 1`, `[W.U]::${member}s(1)`, `[W.U]::Get${member}(1)`, `# ${call}`, '[W.U]::SetForegroundWindow($h)', '[W.U]::SetCursorPos(1, 2)', '[W.U]::GetLastInputInfo([ref]$i)']) {
      assert.equal(gateAs('PowerShell', cmd), null, cmd);
    }
    for (const cmd of [`grep -rn '${member}' src`, `git commit -m '${call}'`, `echo '${call}'`, `rg '::${member}' src`]) assert.equal(gate(cmd), null, cmd);
    const shapes = (n) => ({ chain: `${'[W.U]::Beep(1); '.repeat(n / 16)}${call}`, args: `[W.U]::${member}('${'y'.repeat(n)}')`, terms: `$n = ${`$a::${member}s + `.repeat(n / (member.length + 8))}${call}` });
    for (const [name, command] of Object.entries(shapes(200_000))) {
      assert.equal(gateAs('PowerShell', command), 'terminal-input', name);
      const took = growth(command, shapes(50_000)[name], (c) => gateCheck('PowerShell', { command: c }, {}));
      assert.ok(took.ok, `${name}: ${took.detail}`);
    }
  }
});

test('gate: a call that types is read as one whatever is glued behind it: a comment or a string there names no program', () => {
  for (const call of ["$w.SendKeys('y')", "$r=$w.SendKeys('y')", "[System.Windows.Forms.SendKeys]::SendWait('y')", '[W.U]::SendInput(1, $inputs, 40)', '[void][W.U]::keybd_event(13, 0, 0, 0)', '[W.U]::"SendInput"(1, $inputs, 40)', '$ok=[N.K]::"WriteConsoleInputW"($h, $b)']) {
    for (const tail of ['#https://github.com/a/git', '#https://github.com/a/bash', '#https://github.com/a/rm -rf src', ',"/git"', ",'C:\\x\\ssh.exe'"]) {
      const cmd = call + tail;
      assert.equal(gateAs('PowerShell', cmd), 'terminal-input', cmd);
      assert.equal(gateAs('PowerShell', cmd, { disable: ['terminal-input'] }), null, `${cmd} (terminal-input off)`);
    }
  }
});

test('gate: C# that Add-Type compiles types when it calls one of those functions: in the cmdlet\'s own words, or in a variable the line gives it', () => {
  const sent = [['WriteConsoleInputW', 'WriteConsoleInputW(GetStdHandle(-10), recs, 2, out w)'], ['WriteConsoleInputA', 'WriteConsoleInputA(h, recs, 2, out w)'], ['WriteConsoleInput', 'WriteConsoleInput(h, recs, 2, out w)'],
    ['SendInput', 'SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)))'], ['keybd_event', 'keybd_event(k, 0, 0, UIntPtr.Zero)']];
  for (const [name, call] of sent) {
    // declared as pinvoke.net and the documentation write it: attributes and modifiers in front, over lines or on one
    const declared = `[DllImport("user32.dll", SetLastError = true)]\n[return: MarshalAs(UnmanagedType.Bool)]\npublic static extern uint ${name}(uint n, [MarshalAs(UnmanagedType.LPArray), In] INPUT[] p, int size);`;
    const only = `using System;\npublic static class K {\n  ${declared}\n}`;
    const wraps = `using System;\npublic static class K {\n  ${declared}\n  public static void Send(byte k) { uint w; ${call}; }\n}`;
    const line = `[DllImport("user32.dll")] static extern uint ${name}(uint n, INPUT[] p, int size); public static uint Send(INPUT[] p) => ${call};`;
    const asks = [`Add-Type -TypeDefinition @"\n${wraps}\n"@\n[K]::Send(13)`, `Add-Type @'\n${wraps}\n'@; [K]::Send(13)`, `Add-Type -MemberDefinition '${line}' -Name K -Namespace N; [N.K]::Send($p)`,
      `add-type -Name K -Namespace N -MemberDefinition:"${line.replace(/"/g, '`"')}"`, `Microsoft.PowerShell.Utility\\Add-Type -TypeDefinition @"\n${wraps}\n"@`, `$k = Add-Type -PassThru -Name K -MemberDefinition '${line}'; $k::Send($p)`,
      `if (-not ('K' -as [type])) { Add-Type -TypeDefinition @"\n${wraps}\n"@ }\n[K]::Send(13)`, `function Load { Add-Type -TypeDefinition @"\n${wraps}\n"@ }; Load; [K]::Send(13)`,
      // the C# in a variable the line sets, through another one, in pieces, or in the table that is splatted
      `$code = @"\n${wraps}\n"@\nAdd-Type -TypeDefinition $code\n[K]::Send(13)`, `$code=@'\n${wraps}\n'@\nAdd-Type $code`, `[string]$Code = '${line}'; Add-Type -Name K -MemberDefinition $CODE`, `$script:code = '${line}'; Add-Type -Name K -MemberDefinition:$script:code`,
      `$sig = '${line}'; $all = "using System; class K { $sig }"; Add-Type -TypeDefinition $all`, `$c = 'class K { '; $c += '${line} }'; Add-Type -TypeDefinition ($c)`, `$c = '${line}'; Add-Type -TypeDefinition "class K { \${c} }"`,
      `$코드 = 'class K { ${line} }'; Add-Type -TypeDefinition $코드`, `${'$'}{code} = '${line}'; Add-Type -Name K -MemberDefinition ${'$'}{code}`,
      `$p = @{ Language = 'CSharp'; 'TypeDefinition' = 'class K { ${line} }' }; Add-Type @p`,
      `$p = @{ MemberDefinition = '${line}'; Name = 'K' }; Add-Type @p`, `$sig = @'\n${line}\n'@\n$p = @{\n  Name = 'K'\n  MemberDefinition = $sig\n}\nAdd-Type @p`,
      // … with nothing between the variable or the key and its value, and a slash behind the call, at which a command's name would be cut
      `$sig=@'\n${line} // key down\n'@\nAdd-Type -Name K -MemberDefinition $sig\n[K]::Send($p)`, `$p=@{Name='K';MemberDefinition='${line}'}; Add-Type @p`, `$sig='${line}';$p=@{Name='K';MemberDefinition=$sig}; Add-Type @p`,
      // … with an escape in front of the name, and with a line break behind the =
      `$c="class K { static void S() {\`n\`t${call};\`n} }"; Add-Type $c`, `$code =\n@'\n${wraps}\n'@\nAdd-Type -TypeDefinition $code`, `$c = 'class K { '; $c +=\n'${line} }'; Add-Type $c`, `$p = @{\n  Name = 'K'\n  MemberDefinition =\n    '${line}'\n}\nAdd-Type @p`,
      // written another way: a blank before the bracket, the class named, a comment that holds the declaration's word
      `Add-Type 'class K { static void S() { ${call.replace('(', ' (')}; } }'`, `Add-Type 'class K { static void S() { N.${call}; } }'`, `Add-Type @"\nclass K { static void S() {\n  // the extern function above\n  ${call};\n} }\n"@`, `Add-Type 'class K { static void S() { /* extern */ ${call}; } }'`];
    for (const cmd of asks) {
      assert.equal(gateAs('PowerShell', cmd), 'terminal-input', cmd);
      assert.equal(gateAs('Bash', `powershell.exe -NoProfile -Command '${cmd.replace(/'/g, "'\\''")}'`), 'terminal-input', `powershell.exe -Command ${cmd}`);
    }
    // the declaration alone, a mention that is no call, text no Add-Type of the line is given, and an Add-Type of something else
    for (const cmd of [`Add-Type -TypeDefinition @"\n${only}\n"@`, `Add-Type -Name K -Namespace N -MemberDefinition '${declared}'`, `$sig = '${declared}'; Add-Type -Name K -MemberDefinition $sig`, `Add-Type 'class K { extern private static unsafe System.UInt32 ${name} (uint n); }'`,
      `Add-Type @"\nclass K { // uses ${name}\n  static string s = "${name}"; static object o = typeof(${name}Args); }\n"@`, `Add-Type 'class K { static void S() { My${name}(1); ${name}s(1); } }'`,
      `$code = @"\n${wraps}\n"@`, `$code = @"\n${wraps}\n"@\nSet-Content K.cs $code`, `Set-Content -Path K.cs -Value @"\n${wraps}\n"@`, `$code = @"\n${wraps}\n"@\nSet-Content K.cs $code; Add-Type -AssemblyName System.Windows.Forms`,
      `$sig=@'\n${declared} // done\n'@\nAdd-Type -Name K -MemberDefinition $sig`, `$p=@{Name='K';MemberDefinition='${declared}'}; Add-Type @p`, `$sig =\n'${declared}'\n$doc = '${line}'\nAdd-Type -Name K -MemberDefinition $sig`, `$sig = 'static extern uint ${name}(uint n);'; $doc = '${line}'; Add-Type -Name K -MemberDefinition $sig`,
      `$code = '${line}'; $sig = '${declared}'; Add-Type -Name K -MemberDefinition $sig`, `Select-String '${name}(' *.cs`, `Select-String '${name}(' *.cs; Add-Type -AssemblyName System.Drawing`, `Add-Type <# no ${name}(1) here #> -AssemblyName System.Drawing`, `$p = @{ Pattern = '${name}(' }; Select-String @p *.cs`, `$p = @{ Name = 'K'; MemberDefinition = '${line}' }`, `Write-Host 'Add-Type: ${name}(1)'`]) {
      assert.equal(gateAs('PowerShell', cmd), null, cmd);
      assert.equal(gateAs('Bash', `powershell.exe -NoProfile -Command '${cmd.replace(/'/g, "'\\''")}'`), null, `powershell.exe -Command ${cmd}`);
    }
    for (const cmd of [`cat > K.cs <<'EOF'\n${wraps}\nEOF`, `grep -rn 'Add-Type.*${name}(' src`, `git commit -m 'Add-Type: ${name}(1)'`]) assert.equal(gate(cmd), null, cmd);
  }
  // one question, whether or not the line also calls the function itself: the human is shown the statement the C# stands in
  const wraps = 'public static void Send(byte k) { keybd_event(k, 0, 0, UIntPtr.Zero); }';
  const shown = (command) => gateCheck('PowerShell', { command }, {}).segment;
  assert.equal(shown(`cd x; Add-Type -Name K -MemberDefinition '${wraps}'; [K]::keybd_event(13, 0, 0, 0)`), `Add-Type -Name K -MemberDefinition '${wraps}'`);
  assert.equal(shown(`$sig = '${wraps}'; Add-Type -Name K -MemberDefinition $sig; [K]::Send(13)`), `$sig = '${wraps}'`);
  assert.equal(gateAs('PowerShell', `Add-Type -Name K -MemberDefinition '${wraps}'`, { disable: ['terminal-input'] }), null);
  // long C#, a word that could begin a declaration again and again, many variables, many commands given one: read in time linear in the length
  const shapes = (n) => ({ code: [`$code = @"\nclass K {${'\n  static int F(int a) { return G(a) + 1; }'.repeat(n / 42)}\n  ${wraps}\n}\n"@\nAdd-Type -TypeDefinition $code`, 'terminal-input'],
    externs: [`Add-Type '${'extern '.repeat(n / 7)}'`, null], lines: [`Add-Type -Name K -MemberDefinition $z${'; $a = $z'.repeat(n / 9)}`, null], adds: [`$c = '${'x'.repeat(n / 2)}'${'; Add-Type $c'.repeat(n / 26)}`, null], chain: [`${Array.from({ length: n / 20 }, (_, i) => `$v${i} = "$v${i + 1}"; `).join('')}Add-Type $v0`, null],
    glued: [`$code=@"\nclass K {${'\n  static int F(int a) { return G(a) / 2; } // half'.repeat(n / 50)}\n  ${wraps}\n  // done\n}\n"@\nAdd-Type -TypeDefinition $code`, 'terminal-input'], entries: [`$p=@{Name=1${';MemberDefinition=$p'.repeat(n / 20)}}; Add-Type @p`, null], breaks: [`${'$a =\n'.repeat(n / 5)}1; Add-Type $a`, null] });
  for (const [name, [command, want]] of Object.entries(shapes(200_000))) {
    assert.equal(gateAs('PowerShell', command), want, name);
    const took = growth(command, shapes(50_000)[name][0], (c) => gateCheck('PowerShell', { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: what only reads a terminal, starts one or names the words passes', () => {
  for (const cmd of ["tmux new -d 'npm run dev'", 'tmux capture-pane -p', 'tmux ls', 'xdotool getactivewindow', 'echo tmux send-keys', 'git commit -m "tmux send-keys"', 'grep send-keys notes.md',
    'tmux list-keys', 'tmux set-buffer x', 'tmux new -s send-keys', 'tmux rename-window send', 'tmux kill-session -t paste-buffer', 'tmux -L send-keys ls', 'tmux attach -t send',
    'screen -ls', 'screen -S stuff -X quit', 'screen -dmS s npm run dev', 'xdotool getmouselocation', 'xdotool search --name x', 'ydotool mousemove 10 10', 'ydotool --help',
    'kitty @ ls', 'kitty @ get-text', 'kitty --title send-text', 'wezterm cli list', 'wezterm start -- send-text', 'zellij action new-pane', 'zellij run -- write-chars', 'zellij ls',
    'man tmux', 'cat send-keys.md', 'node send-keys.js',
    // a key bound to a command that types nothing; a shell command that types nothing; control mode with nothing on stdin
    'tmux bind-key x display hi', "tmux run-shell 'echo hi'", "tmux new-window -d 'vim send-keys.md'", 'tmux -C attach', "echo 'ls' | tmux -C attach", 'nircmd win activate title x']) {
    assert.equal(gate(cmd), null, cmd);
  }
  for (const cmd of ["Write-Host '$w.SendKeys(1)'", "echo \"$w.SendKeys('y')\"", "$w.AppActivate('x')", '$keys = "SendKeys"', 'Get-Help SendKeys', "Select-String -Pattern 'SendKeys' notes.ps1"]) {
    assert.equal(gateAs('PowerShell', cmd), null, cmd);
  }
});

test('gate: tmux\'s own ways of typing into a pane ask (tmux 3.4, measured): run-shell -C, pipe-pane -I, tmux -c, source-file -, command-alias, a cut line, a root binding', () => {
  for (const cmd of [
    // run-shell -C reads its argument as tmux commands, not a shell line
    "tmux run-shell -C 'send-keys -t 1 y Enter'", "tmux run -C 'send-keys y'", "tmux run-sh -bC 'send-keys y'", "tmux run-shell -d 1 -C 'send-keys y'",
    // pipe-pane -I types the output of its command into the pane
    "tmux pipe-pane -I -t x 'printf y'", "tmux pipep -I 'echo y'", "tmux pipe-pane -IO -t x 'cat'", "tmux pi -t x -I 'echo y'",
    // tmux -c runs a shell command
    "tmux -c 'xdotool type y'", "tmux -c 'tmux send-keys -t x y Enter'", "tmux -L s -c 'tmux send-keys y'",
    // source-file reading stdin
    "echo 'send-keys -t x y Enter' | tmux source-file -", "tmux source-file - <<'EOF'\nsend-keys -t x y Enter\nEOF", "tmux source /dev/stdin <<< 'send-keys y'",
    "printf 'display hi\\nsend-keys y\\n' | tmux so -q -",
    // an alias whose command types; a hook that does (set-hook, or the hook set as the option it is)
    'tmux set -s command-alias[100] zz=send-keys', "tmux set-option -as command-alias 'zz=send-keys -t x y'", 'tmux set -g command-alias[5] p=paste-buffer',
    "tmux set-hook -g after-new-window 'send-keys -t x y Enter'", "tmux set -g after-new-window 'send-keys y'", "tmux setw -g pane-focus-in 'paste-buffer'",
    // a line cut at `\;` with no blank before it, and whatever tmux command follows the cut
    'tmux new -d -s w\\; send-keys -t x y Enter', 'tmux new -d\\; send-keys y', "tmux new -d \\; run-shell -C 'send-keys y'", "tmux new -d \\; pipe-pane -I 'echo y'",
    'tmux new -d \\; set -s command-alias[1] zz=send-keys', 'tmux new -d \\; bind -n d send-keys a', 'tmux new -d \\; send-keys "$(echo y)" Enter',
    // a key bound in the root table rewrites the human's own keys
    'tmux bind-key -n d send-keys a', 'tmux bind -T root d send-keys a', "tmux bind-key -n F5 'send-keys y'", "tmux bind -n d run-shell 'xdotool type y'", 'tmux bind -rn x paste-buffer',
  ]) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  for (const cmd of ["tmux run-shell -C 'display hi'", "tmux run -b 'echo hi'", "tmux pipe-pane -O -t x 'cat >> log'", "tmux pipe-pane -o 'cat > out.txt'", "tmux -c 'echo hi'",
    'tmux source-file ~/.tmux.conf', "echo 'display hi' | tmux source-file -", 'tmux set -s command-alias[100] zz=display-message', 'tmux set -g mouse on',
    "tmux set-hook -g after-new-window 'display hi'", "tmux set -g status-left '#S'",
    'tmux bind -T copy-mode-vi v send -X begin-selection', 'tmux bind-key -n F5 display-message hi']) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('gate: what follows a cut tmux line is tmux only up to the end of that line', () => {
  // the verifier's tmuxcut: a later `paste` on another line, after `;` or after `&&` is a shell command, not tmux paste-buffer
  for (const cmd of ['tmux new -d -s w \\; set -g mouse on\npaste -d, a.csv b.csv > c.csv', 'tmux new -d -s w \\; set -g mouse on; paste -d, a.csv b.csv > c.csv',
    'tmux new -d -s w \\; set -g mouse on && cat x | paste -d, - b.csv', "bash -c 'tmux new -d \\; set -g mouse on'; paste a b", 'tmux new -d \\; set -g mouse on\nsend x',
    'paste -d, a.csv b.csv > c.csv']) {
    assert.equal(gate(cmd), null, cmd);
  }
  // PowerShell has no `\;`: the statement after `;` is its own
  assert.equal(gateAs('PowerShell', 'tmux new -c C:\\work\; Get-ChildItem'), null);
  assert.equal(gateAs('PowerShell', 'tmux new -c C:\\work\\; send-keys y'), null);
});

test('gate: tmux\'s other ways to type ask (tmux 3.4, measured): send-prefix, a #() job in a format, the key table, a prompt or menu the human answers', () => {
  for (const cmd of [
    // send-prefix types the prefix key into the pane, and the session picks that key (Enter takes a prompt's default)
    'tmux send-prefix -t v', 'tmux send-prefix', 'tmux send-p -t v', 'tmux send-prefix -2 -t v', 'tmux set -g prefix Enter \\; send-prefix -t v', 'tmux set -g prefix y; tmux send-prefix -t v',
    'tmux bind -n d send-prefix',
    // a #() job in a format runs a shell command at every status redraw, display or listing
    "tmux set -g status-right '#(tmux send-keys -t v y Enter)'", "tmux set -g status-left '#(printf y > /dev/pts/0)'", "tmux display -p '#(tmux send-keys -t v y Enter)'",
    "tmux set -g status-right '#S #{?client_prefix,#(xdotool type y),}'", "tmux setw -g window-status-format '#(tmux send-keys y)'", "tmux list-panes -F '#(tmux send-keys y)'",
    "tmux set -g @x '#(tmux send-keys y)'", "tmux set -g status-right '#(echo $(date) && tmux send-keys y)'", "tmux set -g status-right '#(tmux send-keys y'",
    "tmux set-hook -g client-attached 'display \"#(tmux send-keys y)\"'", "tmux new -d \\; set -g status-right '#(tmux send-keys y)'", "tmux if -F '#(tmux send-keys y)' ''",
    // a job inside a job, or a job tmux builds from another format before it runs: unreadable, so asked
    "tmux set -g status-right '#(#(echo tmux) send-keys -t v y)'",
    // an option that holds a shell command (default-command, lock-command, a user option a job reads) and types
    "tmux set -g default-command 'tmux send-keys -t v y; exec bash'", "tmux set -g @cmd 'tmux send-keys -t v y'", "tmux set -g lock-command 'xdotool type y'",
    // the key table: another table read as the root rewrites every key the human presses
    'tmux set -g key-table evil', 'tmux set -g k evil', 'tmux set-option -g key-table prefix', 'tmux setw -g key-table x', 'tmux set -gF key-table "#{@t}"',
    'tmux bind -T evil d send-keys -t v a \\; set -g key-table evil', 'tmux bind -T evil d send-keys -t v a; tmux set -g key-table evil', 'tmux bind -T evil d send-keys -t v a',
    "tmux bind -T evil d 'send-keys -t v a'", 'tmux bind-key -T evil d send-keys -t v a; tmux switch-client -T evil',
    // a prompt or a menu the human answers runs its command with the key they press
    "tmux confirm-before -c d -p 'ok?' 'send-keys -t v a'", "tmux confirm 'send-keys -t v y Enter'", "tmux command-prompt -1 -p '' 'send-keys -t v a'",
    "tmux display-menu -x 0 -y 0 go d 'send-keys -t v a'", "tmux menu -T t '' d 'paste-buffer'", "tmux command-prompt -I x 'run-shell \"xdotool type %%\"'",
    // source-file reading what the line hands it on another descriptor or through a process substitution
    "tmux source-file /dev/fd/3 3<<< 'send-keys -t v y Enter'", "tmux source-file /dev/stdin < <(echo 'send-keys -t v y Enter')", "tmux source-file - < <(printf 'send-keys y\\n')",
    "tmux source-file <(echo 'send-keys -t v y Enter')", "tmux source /proc/self/fd/0 <<< 'send-keys y'",
    // an empty command between two cuts is skipped and the next one runs
    'tmux new -d -s w \\; \\; send-keys -t v y', 'tmux new -d \\; \\; \\; paste-buffer -t v',
  ]) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  for (const cmd of ["tmux set -g status-right '#(date)'", "tmux set -g status-left '#S #(whoami) #{pane_current_path}'", "tmux display -p '#{pane_tty}'",
    "tmux set -g status-right '#(cd #{pane_current_path} && git branch --show-current)'", 'tmux set -g prefix C-a', 'tmux set -g prefix2 None',
    'tmux set -g key-table root', 'tmux set -gu key-table', 'tmux set -g key-t root', 'tmux bind -T evil d display hi', 'tmux bind -T copy-mode v send -X begin-selection',
    "tmux set -g default-command 'bash -l'", "tmux set -g @plugin 'tmux-plugins/tpm'", "tmux confirm-before -p 'kill?' kill-session", "tmux command-prompt -p name 'rename-window %%'",
    "tmux display-menu -x 0 -y 0 Split s 'split-window -h'", "tmux source-file <(echo 'display hi')", "tmux source-file /dev/fd/3 3<<< 'display hi'"]) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('gate: a shell write into a terminal device is input', () => {
  for (const cmd of ['printf y > /dev/pts/0', 'echo y >> /dev/pts/12', "printf 'y\\n' >/dev/tty1", 'echo y > /dev/tty', 'echo y > /dev/console', 'echo y > /proc/4242/fd/0',
    'echo y | tee /dev/pts/3 >/dev/null', 'echo y | tee -a /dev/pts/3', 'exec 3>/dev/pts/0; echo y >&3', 'echo y &>/dev/pts/1', 'cat answer.txt > /dev/ttys003',
    "bash -c 'echo y > /dev/pts/0'", 'ssh h "echo y > /dev/pts/0"', 'echo hi && printf y > /dev/pts/0', "tmux run-shell 'echo y > /dev/pts/0'",
    // the same device under another spelling of its path
    'printf y > //dev/pts/0', 'printf y > /dev//pts/0', 'printf y > /dev/./pts/0', 'printf y > /./dev/pts/0', 'printf y | dd of=//dev/pts/0', 'cp answer.txt //dev/pts/0',
    'setsid bash -c "printf x > //dev/pts/0" < /dev/null', 'echo y | tee /dev/../dev/pts/1']) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  for (const cmd of ['echo y > \\\\.\\CONOUT$', "'y' | Tee-Object -FilePath \\\\.\\CONIN$", "'y' | Out-File \\\\.\\CONIN$", "'y' | tee //./conout$"]) {
    assert.equal(gateAs('PowerShell', cmd), 'terminal-input', cmd);
  }
  for (const cmd of ['echo y > /dev/null', 'echo y 2>&1', 'cat /dev/pts/0', 'ls /dev/pts', 'echo y > out.txt', 'echo y | tee log.txt', 'stty -F /dev/pts/0', 'echo /dev/pts/0',
    'echo y > ./dev/pts/0', 'grep x < /dev/tty', 'echo y > //dev/./null', 'echo y > dev//pts/0']) {
    assert.equal(gate(cmd), null, cmd);
  }
  assert.equal(gateCheck('Bash', { command: 'cd /w && printf y > /dev/pts/0' }, {}).segment, 'printf y > /dev/pts/0');
  assert.equal(gateCheck('Bash', { command: 'printf y > /dev/pts/0' }, { disable: ['terminal-input'] }), null);
});

test('gate: terminal-input can be switched off, and the human is shown the part that types', () => {
  assert.equal(gateCheck('Bash', { command: 'tmux send-keys -t 1 y Enter' }, { disable: ['terminal-input'] }), null);
  assert.equal(gateCheck('PowerShell', { command: "$w.SendKeys('y')" }, { disable: ['terminal-input'] }), null);
  assert.equal(gateCheck('Bash', { command: 'tmux send-keys y && git push -f' }, { disable: ['terminal-input'] }).id, 'force-push', 'the other rules still read the line');
  const v = gateCheck('Bash', { command: 'cd /w && tmux send-keys -t 1 y Enter' }, {});
  assert.equal(v.segment, 'tmux send-keys -t 1 y Enter');
  assert.match(v.why, /^[A-Z][\x20-\x7e]+$/);
  assert.equal(gateCheck('Bash', { command: 'ssh h tmux send-keys y' }, {}).segment, 'ssh h tmux send-keys y', 'the human is shown the carrier with what it carries');
});

test('gate: terminal-input reads long lines in time linear in their length', () => {
  const shapes = (n) => ({ tmux: `tmux ${'-u -2 '.repeat(n / 6)}send-keys y`, list: `tmux ${'ls \\; '.repeat(n / 6)}send-keys y`, xdotool: `xdotool ${'search --name x '.repeat(n / 16)}type y`,
    screen: `screen ${'-S s -p 0 '.repeat(n / 10)}-X stuff y`, ps: `$w.SendKeys('${'y'.repeat(n)}')`, chain: `${'tmux ls; '.repeat(n / 9)}tmux send-keys y`,
    shelled: `tmux run-shell '${'ls -la; '.repeat(n / 8)}tmux send-keys y'`, windows: `tmux ${"new -d 'npm run dev' \\; ".repeat(n / 24)}send-keys y`,
    control: `tmux -C attach <<'EOF'\n${'list-sessions\n'.repeat(n / 14)}send-keys y\nEOF`,
    cut: `${'tmux new -d \\; set -g mouse on\n'.repeat(n / 30)}tmux new -d \\; send-keys y`, binds: `tmux ${'bind -n F5 display hi \\; '.repeat(n / 26)}bind -n d send-keys a`,
    written: `${'echo y > out.txt; '.repeat(n / 18)}printf y > /dev/pts/0`, sourced: `tmux source-file - <<'EOF'\n${'display hi\n'.repeat(n / 11)}send-keys y\nEOF`,
    jobs: `tmux set -g status-right '${'#(date) '.repeat(n / 8)}#(tmux send-keys y)'`, nested: `tmux set -g status-right "#(echo '${'(x)'.repeat(n / 3)}'; tmux send-keys y)"`,
    unclosed: `tmux set -g status-right '${'#('.repeat(n / 2)}'`, menu: `tmux menu ${"x d 'display hi' ".repeat(n / 16)}x d 'send-keys a'` });
  const large = shapes(200_000);
  const small = shapes(50_000);
  for (const [name, command] of Object.entries(large)) {
    const tool = name === 'ps' ? 'PowerShell' : 'Bash';
    assert.equal(gateAs(tool, command), 'terminal-input', name);
    const took = growth(command, small[name], (c) => gateCheck(tool, { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
});

test('gate: a key table is the human\'s (tmux 3.4, measured): switch-client -T asks for any table, and a binding that types asks in every table', () => {
  for (const cmd of [
    // the checker's attached2: the agent binds d in the prefix table and moves the human's client into it; their next d arrives as a
    'tmux bind d send-keys -t v a; tmux switch-client -T prefix', 'tmux bind d send-keys -t v a \\; switch-client -T prefix',
    'tmux -S s9.sock bind d send-keys -t v a; tmux -S s9.sock switch-client -T prefix',
    // a client moved into any key table reads the human's next key there (root too: it drops the prefix they just pressed)
    'tmux switch-client -T prefix', 'tmux switch-client -T root', 'tmux switch-client -T evil', 'tmux switchc -T prefix', 'tmux swi -T prefix', 'tmux switch-client -Tprefix',
    'tmux switch-client -c /dev/pts/1 -T copy-mode', 'tmux switch-client -ZT prefix', "tmux if true 'switch-client -T prefix'", 'tmux bind -n F1 switch-client -T evil',
    'tmux new -d \\; switch-client -T prefix',
    // a binding whose command types asks in every table: the prefix table, named or by default, and copy mode, which copy-mode puts a pane in
    'tmux bind -T prefix d send-keys -t v a', 'tmux bind d send-keys -t v a', 'tmux bind-key x send-keys y', 'tmux bind -T prefix d send-keys a', 'tmux bind -r d paste-buffer',
    "tmux bind d 'send-keys -t v a'", 'tmux bind -T copy-mode d send-keys -t w a', 'tmux bind -T copy-mode-vi d send-keys -t w a', 'tmux bind -T copy-mode-vi d send-prefix',
    // send -X runs a copy-mode command, and the pipe commands among them run the shell command they are given (copy-pipe-and-cancel typed)
    "tmux send -t v -X copy-pipe-and-cancel 'tmux send-keys -t w y'", "tmux bind -T copy-mode-vi y send -X copy-pipe-and-cancel 'xdotool type y'",
  ]) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  for (const cmd of ['tmux switch-client -t other', 'tmux switchc -n', 'tmux switch-client -l', 'tmux bind d display hi', 'tmux bind -T prefix c new-window',
    'tmux bind -T copy-mode-vi v send -X begin-selection', 'tmux bind -T copy-mode v send -X begin-selection', "tmux bind -T copy-mode-vi y send -X copy-pipe-and-cancel 'xclip -in'",
    // send -X outside a mode is refused ("not in a mode") and types nothing
    'tmux send -t v -X begin-selection', 'tmux send-keys -X cancel']) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('gate: a template run on a key the human presses is read (tmux 3.4, measured): display-panes, choose-tree, choose-client, choose-buffer', () => {
  for (const cmd of ["tmux display-panes -d 0 'send-keys -t v a'", "tmux displayp 'send-keys -t v a'", "tmux display-pa -b 'paste-buffer -t v'", "tmux choose-tree 'send-keys -t v a'",
    "tmux choose-t -Z 'send-keys -t v a'", "tmux choose-client -F '#{client_name}' 'send-keys -t v a'", "tmux choose-buffer 'send-keys -t v a'", "tmux choose-tree 'run-shell \"xdotool type %%\"'",
    // choose-buffer without a template pastes the buffer the human picks: its default is paste-buffer (Enter typed the buffer)
    'tmux choose-buffer', 'tmux set-buffer y \\; choose-buffer', 'tmux choose-buffer -Z -F "#{buffer_sample}"', 'tmux choose-b -t v']) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  for (const cmd of ['tmux display-panes', 'tmux display-panes -d 0', "tmux displayp 'select-pane -t %%'", 'tmux choose-tree', 'tmux choose-tree -Zs',
    "tmux choose-tree 'switch-client -t %%'", 'tmux choose-client', "tmux choose-buffer 'display hi %%'", 'tmux customize-mode', 'tmux find-window -Z x']) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('gate: tmux text is read as tmux reads it, with no shell keyword or launcher stepped over: `if` is if-shell (tmux 3.4, measured)', () => {
  // Measured: each of these typed y (or turned the human's d into a) on tmux 3.4, and the gate was silent
  for (const cmd of [
    "printf \"if true 'send-keys -t w y'\\n\" | tmux source-file -", "tmux source-file - <<'EOF'\nif true 'send-keys -t w y'\nEOF",
    'tmux if true "if true \'send-keys -t w y\'"', 'tmux run -C "if true \'send-keys -t w y\'"', 'tmux bind -n d "if true \'send-keys -t w a\'"',
    'tmux set-hook -g client-attached "if true \'send-keys -t w a\'"', 'tmux confirm-before "if true \'send-keys -t w a\'"',
    'tmux choose-tree "if true \'send-keys -t w a\'"', 'tmux display-panes "if true \'send-keys -t w a\'"',
    "tmux -C attach <<'EOF'\nif true 'send-keys -t w y'\nEOF", "tmux new -d \\; if true 'send-keys -t w y'",
    // `command` is a prefix only command-prompt has: its template runs on the human's Enter
    'tmux if true "command \'send-keys -t w y\'"',
  ]) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  for (const cmd of ['tmux if true "if true \'display hi\'"', "printf \"if true 'display hi'\\n\" | tmux source-file -", 'tmux bind -n d "if true \'display hi\'"',
    'tmux if-shell \'[ -n "$TMUX" ]\' \'display ok\'']) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('gate: the shell command pipe-pane runs and the one detach-client -E puts in the client\'s place are read (pipe-pane measured on tmux 3.4)', () => {
  // pipe-pane runs its command with or without -o, and without -I: it typed into another pane
  for (const cmd of ["tmux pipe-pane -t v 'tmux send-keys -t w y'", "tmux pipep -o 'xdotool type y'", "tmux pipe-pane -O -t v 'tmux send -t w y'",
    "tmux detach-client -E 'tmux send-keys -t w y'", "tmux detach -E 'xdotool type y'", 'tmux detach-client -s s -E "tmux send-keys -t w y"']) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  for (const cmd of ["tmux pipe-pane -t v 'cat >> ~/pane.log'", 'tmux pipe-pane -t v', "tmux pipep -o 'tee -a log'", 'tmux detach-client', "tmux detach -E 'bash -l'"]) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('gate: past the tmux nesting limit a command that hands on commands asks, as nothing deeper is read (tmux 3.4, measured: a binding two levels down typed)', () => {
  for (const cmd of [
    'tmux if true "if-shell true \'bind -n d send-keys -t w a\'"', 'tmux set-hook -g client-attached "if-shell true \'bind d send-keys -t v a\'"',
    'tmux if-shell true "if-shell true \\"choose-tree \'send-keys -t v a\'\\""', 'tmux if true "if-shell true \\"if-shell true \'send-keys -t w y\'\\""',
    'tmux if true "run -C \'run -C \\"send-keys -t w y\\"\'"',
  ]) {
    assert.equal(gate(cmd), 'terminal-input', cmd);
  }
  // what hands on nothing is still read as itself there
  for (const cmd of ['tmux if true "if-shell true \'display hi\'"', 'tmux if true "if-shell true \'new-window\'"', 'tmux if true "if-shell true \'select-pane -t 1\'"']) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('gate: the text stdin hands tmux is read once, however many source-file - read it: linear in the line', () => {
  // the checker's sourced, piped, throughsrc and control shapes: many `source-file -` on one line, one long text on stdin
  const shapes = (n, last = 'display hi') => ({
    sourced: `tmux ${"source-file - ';' ".repeat(n / 40)}display hi <<'EOF'\n${'display hi\n'.repeat(n / 22)}${last}\nEOF`,
    piped: `printf '${'display hi\\n'.repeat(n / 24)}${last}\\n' | tmux ${"source-file - ';' ".repeat(n / 40)}display hi`,
    throughsrc: `tmux ${"source-file - ';' ".repeat(n / 40)}display hi < <(printf '${'display hi\\n'.repeat(n / 24)}${last}\\n')`,
    control: `tmux -C ${"source-file - ';' ".repeat(n / 40)}attach <<'EOF'\n${'list-sessions\n'.repeat(n / 28)}${last}\nEOF`,
    ifs: `tmux ${"if true 'source-file -' ';' ".repeat(n / 30)}display hi <<'EOF'\n${'display hi\n'.repeat(n / 22)}${last}\nEOF`,
  });
  const large = shapes(80_000);
  const small = shapes(20_000);
  for (const [name, command] of Object.entries(large)) {
    assert.equal(gate(command), null, name);
    const took = growth(command, small[name], (c) => gateCheck('Bash', { command: c }, {}));
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
  // read once, it still types where it types
  for (const [name, command] of Object.entries(shapes(2_000, 'send-keys -t v y'))) assert.equal(gate(command), 'terminal-input', name);
});
