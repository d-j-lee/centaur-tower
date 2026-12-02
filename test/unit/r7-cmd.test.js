// Round-7 fixes for the command reader and the gate's rule book (K1–K9): the spellings the ledger's
// scripts still showed — PowerShell writes nobody saw, flags that check nothing, launchers, heredoc
// delimiters, a script handed to a shell on stdin, temp directories, and questions nobody needs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck, GATE_RULE_IDS } from '../../src/core/gate.js';

const CWD = '/work/shop-api';
const WIN = 'C:\\work\\app';
const PS = { shell: 'powershell' };
const mut = (cmd) => analyzeCommand(cmd, CWD).mutating;
const cat = (cmd) => analyzeCommand(cmd, CWD).category;
const psMut = (cmd) => analyzeCommand(cmd, WIN, PS).mutating;
const psCat = (cmd) => analyzeCommand(cmd, WIN, PS).category;
const gate = (command, tool = 'Bash') => gateCheck(tool, { command }, {})?.id ?? null;
const psGate = (command) => gate(command, 'PowerShell');
// The hook's own environment, where the temp variables have values: a bare `$TMPDIR/x` is believed only then (round 8, Q1).
const TEMPS = { TMPDIR: '/tmp', TMP: '/tmp', TEMP: '/tmp', RUNNER_TEMP: '/tmp' };
const inTemp = (command, tool = 'Bash') => gateCheck(tool, { command }, {}, TEMPS)?.id ?? null;

// ── K1: PowerShell commands that write ──────────────────────────────────────────────────────────

test('K1 PowerShell: aliases, cmdlets made to write a file, downloads, archives, .NET calls and robocopy change the project', () => {
  for (const cmd of ['ac src\\pay.js "x"', 'rmdir src -Recurse -Force', 'cmd /c rmdir /s /q src', '"x" | Tee-Object -FilePath src\\pay.js', '"x" | tee -FilePath src\\pay.js', '"x" | Tee-Object src\\pay.js',
    'Get-Process | Export-Csv src\\data.csv', 'Get-Process | Export-Csv -Path src\\data.csv', 'Get-Process | epcsv src\\data.csv', 'Get-Process | Export-Clixml src\\data.xml',
    'Invoke-WebRequest https://x -OutFile src\\pay.js', 'iwr https://x -OutFile src\\pay.js', 'Invoke-RestMethod https://x -OutFile src\\data.json', 'irm https://x -OutFile src\\data.json',
    'curl https://x -OutFile src\\pay.js', 'wget https://x -OutFile src\\pay.js', 'Invoke-WebRequest -Uri https://x -OutFile:src\\pay.js',
    'Expand-Archive dist.zip -DestinationPath src', 'Expand-Archive dist.zip -DestinationPath src -Force', 'Expand-Archive dist.zip src', 'Expand-Archive -Path dist.zip', 'Expand-Archive dist.zip',
    '[System.IO.File]::WriteAllText("src\\pay.js", "x")', '[IO.File]::WriteAllText("src\\pay.js", "x")', '[IO.File]::WriteAllLines("src\\a.txt", $lines)', '[IO.File]::WriteAllBytes(\'src\\a.bin\', $b)',
    '[IO.File]::AppendAllText("src\\a.js", "x")', '[IO.File]::AppendAllLines("src\\a.txt", $l)', '[System.IO.File]::Delete("src\\a.js")', '[IO.File]::Move("src\\a.js", "src\\b.js")', '[IO.File]::Copy("..\\o\\a.js", "src\\a.js")',
    '[IO.File]::Move("src\\a.js", "$env:TEMP\\a.js")', '[io.file]::writealltext($path, "x")', '$null = [IO.File]::WriteAllText("src\\a.js", "x")', 'if ($x) { [IO.File]::Delete("src\\a.js") }',
    'robocopy ..\\other src /E', 'robocopy ..\\other src *.js /MIR', 'sc src\\pay.js "x"', "sc src\\app.js 'x'", 'sc.exe src\\pay.js "x"', 'sc \\\\host query']) {
    assert.equal(psMut(cmd), true, cmd);
  }
  // reading forms, sc.exe's own verbs, and targets that are scratch by the rules that already exist
  for (const cmd of ['Get-Content src\\pay.js', 'Tee-Object -Variable v', '"x" | Tee-Object -Variable v', '"x" | tee -Variable v', 'Invoke-WebRequest https://x', 'iwr https://x -UseBasicParsing', 'Invoke-RestMethod https://x/api', 'Expand-Archive -?',
    'sc query wuauserv', 'sc.exe queryex wuauserv', 'sc stop svc', 'sc config svc start= auto', 'sc qc svc', 'SC START svc', 'sc delete svc',
    '"x" | Tee-Object -FilePath $env:TEMP\\a.txt', '"x" | Tee-Object $env:TEMP\\a.txt', 'Get-Process | Export-Csv $env:TEMP\\data.csv', 'Get-Process | Export-Clixml -Path $env:TEMP\\p.xml', 'Invoke-WebRequest https://x -OutFile $env:TEMP\\x.zip',
    'Expand-Archive dist.zip -DestinationPath $env:TEMP\\x', 'Expand-Archive $env:TEMP\\d.zip $env:TEMP\\x -Force', 'robocopy src $env:TEMP\\bak /E', 'rmdir $env:TEMP\\x -Recurse', '[IO.File]::WriteAllText("$env:TEMP\\x.txt", "y")',
    "[IO.File]::Delete('C:\\Users\\me\\AppData\\Local\\Temp\\x')", '[IO.File]::Copy("src\\a.js", "$env:TEMP\\a.js")', '[IO.File]::ReadAllText("src\\a.js")', '$t = [IO.File]::ReadAllLines("src\\a.js")', 'Write-Host "[IO.File]::Delete(\'src\\a.js\')"',
    'Write-Host "Tee-Object -FilePath src\\a.js"', 'Get-ChildItem src -Recurse']) {
    assert.equal(psMut(cmd), false, cmd);
  }
  // rmdir from a POSIX shell is judged like rm: by where it points
  for (const [cmd, want] of Object.entries({ 'rmdir src/empty': true, 'rmdir -p a/b/c': true, 'rmdir /tmp/x': false, 'rmdir "$TMPDIR/x"': false, 'cmd /c rmdir /s /q src': true })) assert.equal(mut(cmd), want, cmd);
});

// ── K2: forms that check nothing ────────────────────────────────────────────────────────────────

test('K2 a version or a list printed by one tool is no check — per tool, so verbose runs stay checks', () => {
  for (const cmd of ['npx tsc -v', 'tsc -v', 'eslint -v', 'npx eslint -v', 'jest -v', 'npx jest -v', 'yarn jest -v', 'ctest -N', 'ctest --show-only', 'ctest -R pay -N', 'tox -l', 'tox --listenvs', 'tox -a', 'tox --listenvs-all', 'nox -l', 'nox --list']) {
    assert.equal(cat(cmd), 'other', cmd);
  }
  for (const [cmd, want] of Object.entries({ 'pytest -v': 'test', 'go test -v ./...': 'test', 'ctest -V': 'test', 'ctest': 'test', 'tox': 'test', 'tox -e py311': 'test', 'nox': 'test', 'nox -s tests': 'test',
    'jest --ci': 'test', 'npx tsc --noEmit': 'typecheck', 'eslint .': 'lint', 'npm test -- -v': 'test' })) {
    assert.equal(cat(cmd), want, cmd);
  }
});

// ── K3: PowerShell spellings the gate does not read ─────────────────────────────────────────────

test('K3 a switch given an explicit value is that switch, or none', () => {
  for (const cmd of ['Remove-Item -Path src -Recurse:$true -Force', 'Remove-Item -Recurse:$true src', 'Remove-Item src -Force -Recurse:$true', 'Remove-Item src -Recurse:$true -Force', 'Remove-Item src -r:$true', 'ri src -Recurse:$TRUE -Force:$true',
    'Remove-Item -Recurse src -WhatIf:$false', 'Get-ChildItem src -Recurse:$true | Remove-Item -Force']) {
    assert.equal(psGate(cmd), 'recursive-delete', cmd);
  }
  for (const cmd of ['Remove-Item -Recurse:$false src', 'Remove-Item src -Recurse:$false -Force', 'Remove-Item -Recurse:$true node_modules', 'Remove-Item -Recurse src -WhatIf:$true', 'Get-ChildItem src -Recurse:$false | Remove-Item -Force']) {
    assert.equal(psGate(cmd), null, cmd);
  }
});

test('K3 PowerShell: what stands behind "$name =" is the command, for the gate and for evidence', () => {
  for (const [cmd, want] of Object.entries({ '$out = git push --force origin main 2>&1': 'force-push', '$out = git push --force origin main': 'force-push', '$r = git reset --hard HEAD~5': 'discard-changes',
    '$result = Remove-Item -Recurse -Force src': 'recursive-delete', '$null = kubectl delete ns prod': 'infra-destroy', '$out=git push -f': 'force-push', '$script:out = git push -f': 'force-push', '${out} = git push -f': 'force-push',
    '$x += npm publish': 'publish', '$out = cmd /c "rd /s /q src"': 'recursive-delete' })) {
    assert.equal(psGate(cmd), want, cmd);
  }
  for (const cmd of ['$out = git push origin main', '$x = "git push --force"', "$x = 'Remove-Item -Recurse -Force src'", '$x = 5', '$x = $y', '$x = @(1, 2)', '$out = git status']) assert.equal(psGate(cmd), null, cmd);
  assert.equal(psCat('$out = npm test'), 'test');
  assert.equal(psCat('$out = npm test 2>&1'), 'test');
  assert.equal(psMut('$x = Set-Content src\\a.js "x"'), true);
  for (const cmd of ['$x = "rm"', '$x = "del"', "$x = 'copy'", '$x = Get-Content src\\a.js', '$p = "src\\a.js"']) assert.equal(psMut(cmd), false, cmd);
  // the name it assigns is still unknown afterwards
  assert.equal(psMut('$env:TEMP = Get-Location; echo hi > $env:TEMP\\a.js'), true);
});

test('K3 cmd //c, as Git Bash calls cmd, is read like cmd /c', () => {
  assert.equal(gate('cmd //c "rd /s /q src"'), 'recursive-delete');
  assert.equal(gate('cmd //C "del /s /q src"'), 'recursive-delete');
  assert.equal(gate('cmd //c "dir src"'), null);
  assert.equal(mut('cmd //c "del src\\\\pay.js"'), true);
});

// ── K4: a heredoc delimiter is any word ─────────────────────────────────────────────────────────

test('K4 a heredoc ends at the line that is its delimiter, whatever word that is', () => {
  for (const cmd of ["cat <<'END-NOTES'\nrm -rf src\nEND-NOTES", 'cat <<END-NOTES\nrm -rf src\nEND-NOTES', "cat <<'E.O.F'\ngit push --force\nE.O.F", 'cat <<\\EOF\nrm -rf src\nEOF', "cat <<-'END-NOTES'\n\trm -rf src\n\tEND-NOTES",
    'cat <<"a b"\nrm -rf src\na b', "cat > notes.md <<'END-NOTES'\ngit push --force\nEND-NOTES\nls"]) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
  for (const [cmd, want] of Object.entries({ "cat > notes.md <<'END-NOTES'\ndon't forget\nEND-NOTES\ngit push --force\necho 'done'": 'force-push', "cat > notes.md <<'E.O.F'\ndon't forget\nE.O.F\ngit push --force\necho 'done'": 'force-push',
    "cat > notes.md <<END-NOTES\ndon't forget\nEND-NOTES\ngit push --force\necho 'done'": 'force-push', "cat <<\\EOF\ndon't\nEOF\nrm -rf src\necho 'x'": 'recursive-delete', "cat <<-'END-NOTES'\n\tdon't\n\tEND-NOTES\ngit push -f\necho 'x'": 'force-push' })) {
    assert.equal(gate(cmd), want, JSON.stringify(cmd));
  }
  // a << that is no heredoc is read as before: no line is the delimiter, or it is arithmetic or a here-string
  assert.equal(gate('cat <<END-NOTES\nrm -rf src'), 'recursive-delete');
  assert.equal(gate('echo $((1 << 2)) && rm -rf src'), 'recursive-delete');
  assert.equal(gate("cat <<< 'x'\nrm -rf src"), 'recursive-delete');
  // what the body is for evidence: text, and a script when an interpreter reads it
  assert.equal(cat("cat > notes.md <<'END-NOTES'\nnpm test\nEND-NOTES"), 'other');
  assert.equal(mut("python - <<'END-PY'\nprint(1)\nEND-PY"), true);
  assert.deepEqual(splitCommand("cat <<'E.O.F' > a\nx\nE.O.F\nls").map((s) => [s.argv[0], s.stdin]), [['cat', 'x\n'], ['ls', '']]);
});

// ── K5: TRUNCATE with a quoted table name ───────────────────────────────────────────────────────

test('K5 TRUNCATE of a quoted or bracketed table drops data', () => {
  for (const cmd of ['psql -c \'TRUNCATE "User" CASCADE\'', "mysql -e 'TRUNCATE `users`'", 'sqlcmd -Q "TRUNCATE [dbo].[Users]"', 'psql -c "TRUNCATE ONLY users"', 'echo \'TRUNCATE "User"\' | psql']) assert.equal(gate(cmd), 'drop-data', cmd);
  for (const cmd of ["psql -c \"SELECT 'truncate'\"", 'psql -c "SELECT truncate_at FROM t"', 'echo \'TRUNCATE "User"\'']) assert.equal(gate(cmd), null, cmd);
});

// ── K6: launchers ───────────────────────────────────────────────────────────────────────────────

test('K6 stdbuf, ionice, setsid, xvfb-run, cross-env and aws-vault exec run the command behind them', () => {
  for (const [cmd, want] of Object.entries({ 'stdbuf -oL git push -f': 'force-push', 'stdbuf -o L git push -f': 'force-push', 'stdbuf --output=L -eL git push -f': 'force-push', 'stdbuf -oL terraform destroy -auto-approve': 'infra-destroy',
    'ionice -c2 -n7 rm -rf src': 'recursive-delete', 'ionice -c 3 git push -f': 'force-push', 'ionice -c3 rm -rf src': 'recursive-delete', 'setsid git push -f': 'force-push', 'setsid -w -f git push -f': 'force-push',
    'xvfb-run -a rm -rf src': 'recursive-delete', 'xvfb-run -a -s "-screen 0 1024x768x24" git push -f': 'force-push', 'cross-env NODE_ENV=production npm publish': 'publish', 'cross-env A=1 B=2 git push -f': 'force-push',
    'aws-vault exec prod -- terraform destroy': 'infra-destroy', 'aws-vault exec prod terraform destroy': 'infra-destroy', 'aws-vault exec --duration 1h prod -- terraform destroy': 'infra-destroy',
    'pulumi --cwd infra destroy --yes': 'infra-destroy', 'pulumi -C infra destroy': 'infra-destroy', 'pulumi --cwd=infra destroy': 'infra-destroy' })) {
    assert.equal(gate(cmd), want, cmd);
  }
  for (const cmd of ['pulumi --cwd infra preview', 'pulumi -C infra up', 'stdbuf -oL npm test', 'aws-vault exec prod -- aws s3 ls', 'cross-env CI=1 npm test', 'timeout 60 -- git push -f']) assert.equal(gate(cmd), null, cmd);
  for (const cmd of ['xvfb-run -a npm test', 'xvfb-run -a npx playwright test', 'stdbuf -oL npm test', 'cross-env CI=1 npm test', 'ionice -c3 npm test', 'setsid npm test', 'aws-vault exec dev -- npm test', 'stdbuf -i0 -oL -eL npm test']) {
    assert.equal(cat(cmd), 'test', cmd);
  }
  assert.equal(mut('stdbuf -oL sed -i s/a/b/ src/a.js'), true);
});

// ── K7: a script handed to a shell on its standard input ────────────────────────────────────────

test('K7 the script a shell reads from stdin is read like the script of sh -c', () => {
  for (const [cmd, want] of Object.entries({ "bash <<'EOF'\ngit push --force\nEOF": 'force-push', 'sh <<EOF\nrm -rf src\nEOF': 'recursive-delete', "bash -s <<'EOF'\ngit push --force\nEOF": 'force-push', "bash <<< 'git push --force'": 'force-push',
    "echo 'git push --force' | bash": 'force-push', "printf '%s\\n' 'rm -rf src' | sh": 'recursive-delete', "zsh <<'EOF'\ngit push -f\nEOF": 'force-push', "dash <<< 'rm -rf src'": 'recursive-delete', "ksh <<'EOF'\nrm -rf src\nEOF": 'recursive-delete',
    "bash -euo pipefail <<'EOF'\nset -x\ngit push -f\nEOF": 'force-push', 'echo git push --force | bash': 'force-push', "printf 'git status\\ngit push -f\\n' | sh": 'force-push', "printf '%s\\n' 'echo hi' 'git push -f' | bash -s": 'force-push',
    "echo 'git push -f' | sudo bash": 'force-push', "ssh prod 'bash <<EOF\nrm -rf /srv/app\nEOF'": 'recursive-delete', "bash <<'EOF'\nbash <<< 'git push -f'\nEOF": 'force-push' })) {
    assert.equal(gate(cmd), want, JSON.stringify(cmd));
  }
  // a heredoc given to anything else, a shell that runs a file or -c, and a harmless script
  for (const cmd of ["cat <<'EOF'\ngit push --force\nEOF", "tee notes.md <<'EOF'\nrm -rf src\nEOF", "python <<'EOF'\nimport os\nEOF", "psql <<'EOF'\nrm -rf src\nEOF", "bash script.sh <<'EOF'\ngit push --force\nEOF",
    "bash -c 'ls' <<'EOF'\ngit push --force\nEOF", "bash <<'EOF'\ngit status\nEOF", "echo 'git status' | bash", "echo 'git push --force' | cat", "echo 'git push --force' | bash deploy.sh", "printf '%s\\n' 'rm -rf src' > notes.txt"]) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
});

// ── K8: temp directories ────────────────────────────────────────────────────────────────────────

test('K8 a recursive delete inside a temp directory needs no question; the variable alone, a look-alike or a reassigned name does', () => {
  for (const cmd of ['rm -rf /private/tmp/x', 'rm -rf /private/var/tmp/x', 'rm -rf "$TMPDIR/x"', 'rm -rf $TMPDIR/build-cache', 'rm -rf ${TMPDIR}/x', 'rm -rf "$TMP/x" "$TEMP/y"', 'rm -rf $RUNNER_TEMP/cache', 'rm -rf $TMPDIR/a $TMPDIR/b',
    'rm -rf /var/tmp/x', 'rm -rf /tmp/x', 'find $TMPDIR/x -delete', 'rm -rf /dev/shm/x', 'rm -rf /var/folders/ab/cd/T/x', 'rm -rf /c/Users/me/AppData/Local/Temp/x']) {
    assert.equal(inTemp(cmd), null, cmd);
  }
  for (const cmd of ['Remove-Item -Recurse -Force C:\\Users\\me\\AppData\\Local\\Temp\\x', 'Remove-Item -Recurse -Force $env:TEMP\\x', 'Remove-Item -Recurse -Force ${env:TEMP}\\x', 'Remove-Item -Recurse -Force $ENV:Tmp/x', 'rd /s /q C:\\Windows\\Temp\\x', 'Remove-Item -Recurse -Force "$env:TEMP\\my dir"', 'Remove-Item -Recurse -Force D:\\Profiles\\me\\AppData\\Local\\Temp\\x']) {
    assert.equal(inTemp(cmd, 'PowerShell'), null, cmd);
  }
  for (const cmd of ['rm -rf $TMPDIR', 'rm -rf "$TMPDIR"', 'rm -rf $TMPDIR/', 'rm -rf $TMPDIR/../x', 'rm -rf $TMPDIR/*', 'rm -rf /srv/tmp-data/x', 'rm -rf /tmp', 'rm -rf /private/tmp', 'rm -rf $TMPDIRX/a', 'rm -rf $TMPDIR/$x', 'rm -rf /TMP/x', 'rm -rf /c/Users/me/AppData/Local/Temp', "rm -rf '$TMPDIR/x'", 'rm -rf \\$TMPDIR/x',
    'TMPDIR=src; rm -rf "$TMPDIR/x"', 'export TMPDIR=.; rm -rf $TMPDIR/x', 'TMPDIR=. rm -rf $TMPDIR/x', 'read TMPDIR; rm -rf $TMPDIR/x', 'for TMPDIR in src; do rm -rf $TMPDIR/x; done', ': ${TMPDIR:=src}; rm -rf $TMPDIR/x', 'cd /tmp && rm -rf x']) {
    assert.equal(inTemp(cmd), 'recursive-delete', `${cmd}: asked even where the hook's environment gives every temp name a value`);
  }
  for (const cmd of ['Remove-Item -Recurse -Force $env:TEMPLATES\\x', 'Remove-Item -Recurse -Force C:\\Templates\\x', 'Remove-Item -Recurse -Force $env:TEMP', 'Remove-Item -Recurse -Force $TMPDIR\\x', 'Remove-Item -Recurse -Force $TEMP\\x',
    '$env:TEMP = "src"; Remove-Item -Recurse -Force $env:TEMP\\x', 'Set-Item env:TEMP src; Remove-Item -Recurse -Force $env:TEMP\\x', 'Remove-Item -Recurse -Force C:\\Users\\me\\AppData\\Local\\Temp', 'Remove-Item -Recurse -Force $env:TEMP\\..\\x']) {
    assert.equal(inTemp(cmd, 'PowerShell'), 'recursive-delete', cmd);
  }
});

// ── K9: questions nobody needs ──────────────────────────────────────────────────────────────────

test('K9 asking for help publishes and merges nothing; flushall is redis-cli\'s command only where its command word stands', () => {
  for (const cmd of ['gh pr merge --help', 'npm publish --help', 'cargo publish --help', 'gh release create --help', 'pnpm publish --help', 'docker push --help', 'redis-cli get flushall', 'redis-cli set flushall 1', 'redis-cli -h db get flushall', 'redis-cli keys flushdb']) {
    assert.equal(gate(cmd), null, cmd);
  }
  for (const [cmd, want] of Object.entries({ 'gh pr merge 5': 'merge-pr', 'npm publish': 'publish', 'gh release create v1': 'publish', 'redis-cli flushall': 'drop-data', 'redis-cli -h db flushall': 'drop-data', 'redis-cli -n 2 FLUSHDB': 'drop-data',
    'redis-cli -h db -p 6380 -a pw flushall async': 'drop-data', 'echo flushall | redis-cli': 'drop-data', 'redis-cli <<< FLUSHALL': 'drop-data', 'redis-cli EVAL "return redis.call(\'flushall\')" 0': 'drop-data', 'docker exec cache redis-cli flushall': 'drop-data' })) {
    assert.equal(gate(cmd), want, cmd);
  }
});

// ── the interfaces and the time it takes ────────────────────────────────────────────────────────

test('K1–K9 leave the interfaces as they were', () => {
  assert.deepEqual(GATE_RULE_IDS, ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'mcp-destructive']);
  assert.deepEqual(Object.keys(analyzeCommand('$out = npm test', WIN, PS)).sort(), ['category', 'elsewhere', 'masked', 'mutating', 'segments']);
  const fields = ['argv', 'cond', 'heredoc', 'raw', 'redirects', 'sep', 'stdin', 'sub', 'text', 'words'];
  assert.deepEqual([...new Set(splitCommand('$out = git push -f; [IO.File]::Delete("a")', PS).flatMap((seg) => Object.keys(seg)))].sort(), fields);
  assert.deepEqual(splitCommand('$out = git push -f 2>&1', PS).map((s) => [s.raw, s.argv]), [['$out = git push -f 2>&1', ['git', 'push', '-f']]]);
  const v = gateCheck('Bash', { command: "bash <<'EOF'\ngit push --force\nEOF" }, {});
  assert.deepEqual([v.id, v.why, v.segment], ['force-push', 'Overwrites history on the remote.', 'git push --force'], 'as for sh -c, the command inside is what matched');
});

test('the round-7 readings stay linear at 200,000 characters, whatever the shape', () => {
  const shapesAt = (N) => ({
    'temp deletes on one line': 'rm -rf "$TMPDIR/x"; '.repeat(N / 20),
    'temp deletes after an assignment of the name': `TMPDIR=src; ${'rm -rf $TMPDIR/x; '.repeat(N / 18)}`,
    'heredocs with dashed delimiters': "cat <<'END-NOTES'\nx\nEND-NOTES\n".repeat(N / 28),
    'heredocs whose delimiter never comes': 'cat <<E.O.F-X\n'.repeat(N / 14),
    'lines of blanks between heredocs': `cat <<'E.O.F'\n${`a${' '.repeat(197)}b\n`.repeat(N / 200)}E.O.F`,
    'scripts handed to shells on stdin': "bash <<'EOF'\ngit status\nEOF\n".repeat(N / 27),
    'one shell given a long script': `bash <<'EOF'\n${'git status\n'.repeat(N / 11)}EOF`,
    'literals piped into shells': "echo 'git status' | bash; ".repeat(N / 27),
    'one long literal piped into a shell': `printf '%s\\n' ${"'git status' ".repeat(N / 13)}| sh`,
    'nested shells on stdin': "bash <<< 'bash <<< \"ls\"'; ".repeat(N / 26),
    'launchers': 'stdbuf -oL ionice -c3 setsid xvfb-run -a cross-env A=1 aws-vault exec p -- npm test; '.repeat(N / 85),
    'redis-cli with many options': `redis-cli ${'-h db '.repeat(N / 6)}get flushall`,
    'help after many words': `npm publish ${'x '.repeat(N / 2)}--help`,
  });
  const psShapesAt = (N) => ({
    'PowerShell assignments of commands': '$out = git status 2>&1; '.repeat(N / 24),
    'one assignment with a long command': `$out = git ${'status '.repeat(N / 7)}`,
    'switches with explicit values': `Remove-Item src ${'-Force:$true '.repeat(N / 13)}`,
    '.NET file calls': '[IO.File]::WriteAllText("$env:TEMP\\x", "y"); '.repeat(N / 43),
    'one .NET call with a long argument': `[IO.File]::Delete("${'a'.repeat(N)}")`,
    'writing cmdlets': 'Get-Process | Export-Csv $env:TEMP\\a.csv; iwr https://x -OutFile $env:TEMP\\b; robocopy a $env:TEMP\\c /E; '.repeat(N / 98),
    'temp deletes through the environment': 'Remove-Item -Recurse -Force $env:TEMP\\x; '.repeat(N / 42),
  });
  const N = 200_000;
  const quick = { noiseMs: 100 };
  const measure = (at, run) => {
    const shapes = at(N);
    const quarter = at(N / 4);
    for (const [name, command] of Object.entries(shapes)) {
      assert.ok(command.length >= N * 0.95, `${name}: ${command.length}`);
      const took = growth(command, quarter[name], run, quick);
      assert.ok(took.ok, `${name}: ${took.detail}`);
    }
    return shapes;
  };
  // with the hook's environment handed in, so that the temp deletes take the believed path all the way
  const posix = measure(shapesAt, (c) => { analyzeCommand(c, CWD); gateCheck('Bash', { command: c }, {}, TEMPS); });
  const windows = measure(psShapesAt, (c) => { analyzeCommand(c, WIN, PS); gateCheck('PowerShell', { command: c }, {}, TEMPS); });
  assert.equal(inTemp(posix['temp deletes on one line']), null);
  assert.equal(inTemp(posix['temp deletes after an assignment of the name']), 'recursive-delete');
  assert.equal(gate(posix['heredocs with dashed delimiters']), null);
  assert.equal(gate(posix['launchers']), null);
  assert.equal(gate(posix['redis-cli with many options']), null);
  assert.equal(psGate(windows['PowerShell assignments of commands']), null);
  assert.equal(psMut(windows['.NET file calls']), false);
  assert.equal(inTemp(windows['temp deletes through the environment'], 'PowerShell'), null);
});
