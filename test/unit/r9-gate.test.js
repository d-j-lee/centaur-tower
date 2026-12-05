// Round-9 fixes for the gate (G1–G6): no temp directory variable is believed, a brace expansion in a delete
// target is never harmless, `container exec` and every true spelling of -i are read, scripts handed to a shell
// on stdin in more spellings are read, rm and its launchers in more spellings are read, and a DELETE is judged
// statement by statement, with comments taken out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck, GATE_RULE_IDS } from '../../src/core/gate.js';

const CWD = '/work/shop-api';
const gate = (command, tool = 'Bash') => gateCheck(tool, { command }, {})?.id ?? null;
const psGate = (command) => gate(command, 'PowerShell');
const TEMPS = { TMPDIR: '/tmp', TMP: '/tmp', TEMP: '/tmp', RUNNER_TEMP: '/tmp' };

// ── G1: no temp directory variable is believed ──────────────────────────────────────────────────

test('G1 a recursive delete through a temp directory variable asks, in every spelling and whatever the environment', () => {
  // A SessionStart hook can give the Bash tool's shell a TMPDIR the hook process never sees (CLAUDE_ENV_FILE), and a
  // line can set or split the value in ways a reader cannot follow (printf -v, read -a, namerefs, trap, IFS).
  for (const cmd of ['rm -rf $TMPDIR/x', 'rm -rf "$TMPDIR/x"', 'rm -rf ${TMPDIR}/x', 'rm -rf ${TMPDIR:-/tmp}/x', 'rm -rf "${TMPDIR:-/tmp}/x"', 'rm -rf ${TMPDIR:?}/x', 'rm -rf "${TMPDIR:?unset}/x"',
    'rm -rf $TMP/x', 'rm -rf "$TEMP/y"', 'rm -rf $RUNNER_TEMP/cache', 'rm -rf ${RUNNER_TEMP:-/tmp}/cache', 'find $TMPDIR/x -delete', 'find "${TMPDIR:-/tmp}/x" -delete', 'sudo rm -rf "$TMPDIR/x"', 'env -i rm -rf $TMPDIR/x',
    "sudo sh -c 'rm -rf ${TMPDIR:-/tmp}/x'", "cat <<'EOF' | bash\nrm -rf ${TMPDIR:-/tmp}/x\nEOF", 'rsync -a --delete src/ $TMPDIR/x', 'printf -vTMPDIR ""; rm -rf $TMPDIR/home', 'IFS=t; rm -rf ${TMPDIR:-/tmp}/home',
    'read -aTMPDIR <<< ""; rm -rf "$TMPDIR/home"', 'declare -n r=TMP""DIR; r=; rm -rf $TMPDIR/home', "trap 'export TMP\"\"DIR=' DEBUG; rm -rf $TMPDIR/home", 'S=source; $S ./env.sh; rm -rf $TMPDIR/home']) {
    assert.equal(gate(cmd), 'recursive-delete', cmd);
    assert.equal(gateCheck('Bash', { command: cmd }, {}, TEMPS)?.id, 'recursive-delete', `${cmd}: a fourth argument changes nothing`);
  }
  for (const cmd of ['Remove-Item -Recurse -Force $env:TEMP\\x', 'Remove-Item -Recurse -Force ${env:TEMP}\\x', 'Remove-Item -Recurse -Force $ENV:Tmp/x', 'Remove-Item -Recurse -Force "$env:TEMP\\my dir"',
    'Remove-Item -Recurse -Force $env:TMPDIR\\x', 'Get-ChildItem $env:TEMP\\x -Recurse | Remove-Item -Force', 'Remove-Item env:TEM*; Remove-Item -Recurse -Force $env:TEMP\\Windows', 'iex $setup; Remove-Item -Recurse -Force $env:TEMP\\x']) {
    assert.equal(psGate(cmd), 'recursive-delete', cmd);
  }
  assert.equal(gateCheck.length, 3, 'gateCheck(tool, input, cfg): the hook hands over no environment');
});

test('G1 literal temp paths and rebuildable directories pass exactly as before', () => {
  for (const cmd of ['rm -rf /tmp/x', 'rm -rf /var/tmp/build', 'rm -rf /private/tmp/x', 'rm -rf /private/var/tmp/x', 'rm -rf /dev/shm/x', 'rm -rf /var/folders/ab/cd/T/x', 'rm -rf /c/Users/me/AppData/Local/Temp/x',
    'find /tmp/x -delete', 'rm -rf node_modules', 'rm -rf dist build .next', 'rm -rf ./node_modules/.cache', 'rsync -a --delete src/ dist/', "rm -rf '/tmp/x'", 'rm -rf "/tmp/my dir"', 'rm -rf "node_modules/{,../src}"']) {
    assert.equal(gate(cmd), null, cmd);
  }
  for (const cmd of ['Remove-Item -Recurse -Force C:\\Users\\me\\AppData\\Local\\Temp\\x', 'rd /s /q C:\\Windows\\Temp\\x', 'Remove-Item -Recurse -Force D:\\Profiles\\me\\AppData\\Local\\Temp\\x', 'Remove-Item -Recurse node_modules']) {
    assert.equal(psGate(cmd), null, cmd);
  }
});

// ── G2: a brace expansion in a delete target ────────────────────────────────────────────────────

test('G2 an unquoted brace expansion in a recursive-delete, find -delete or rsync --delete target asks', () => {
  for (const cmd of ['rm -rf node_modules/{,../src}', 'rm -rf dist/{a,../../..}/x', 'rm -rf /tmp/{x,../home}', 'rm -rf node_modules/{a..z}', 'rm -rf dist/{1..3}', 'rm -rf {node_modules,src}', 'rm -rf node_modules/{a,b}',
    'rm -rf /tmp/x{,/../../home}', 'rm -rf "dist"/{a,..}', 'rm -rf node_modules/{,{,../src}}', 'rm -rf -- dist/{,../src}', 'sudo rm -rf node_modules/{,../src}', 'find node_modules/{,../src} -delete', 'find /tmp/{x,../home} -delete',
    'rsync -a --delete src/ dist/{,../src}', 'sh -c "rm -rf node_modules/{,../src}"', "bash <<'EOF'\nrm -rf node_modules/{,../src}\nEOF", "ssh host 'rm -rf /tmp/{x,../home}'", 'rm -rf node_modules/{${x},../src}']) {
    assert.equal(gate(cmd), 'recursive-delete', cmd);
  }
  // quoted or escaped, a brace is a character like any other; and a brace with nothing to expand stays one
  for (const cmd of ['rm -rf "node_modules/{,../src}"', "rm -rf 'dist/{a,../../..}/x'", 'rm -rf node_modules/\\{,../src\\}', 'rm -rf node_modules/{a,b\\}', "rm -rf node_modules/'{a,b}'", 'rm -rf node_modules/{a",../src"}',
    'rm -rf node_modules/{}', 'rm -rf node_modules/{a}', 'rm -rf /tmp/x{}', 'find node_modules -name "*.map" -exec rm -rf {} +', 'rm -r node_modules/.cache/{}']) {
    assert.equal(gate(cmd), null, cmd);
  }
  // the brace does not change what the evidence reader sees
  assert.deepEqual(splitCommand('rm -rf node_modules/{,../src}')[0].argv, ['rm', '-rf', 'node_modules/{,../src}']);
});

// ── G3: container exec, and every true spelling of -i ───────────────────────────────────────────

test('G3 docker and podman `container exec` carry their command; -i given as a true value, and compose exec, hand the body over', () => {
  for (const cmd of ['docker container exec app rm -rf /data', 'podman container exec app rm -rf /data', 'docker container exec -u root app sh -c "rm -rf /data"', 'docker --context prod container exec app git push -f',
    "docker container exec -i app sh <<'EOF'\nrm -rf /data\nEOF", "podman container exec --interactive app sh <<'EOF'\nrm -rf /data\nEOF"]) {
    assert.notEqual(gate(cmd), null, cmd);
  }
  for (const spelling of ['--interactive=1', '--interactive=t', '--interactive=T', '--interactive=true', '--interactive=TRUE', '--interactive=True', '-i=true', '-i=1', '-i']) {
    for (const cmd of [`docker exec ${spelling} app sh <<'EOF'\nrm -rf /data\nEOF`, `docker container exec ${spelling} app sh <<'EOF'\nrm -rf /data\nEOF`, `podman exec ${spelling} app bash -s <<'EOF'\nrm -rf /data\nEOF`]) {
      assert.equal(gate(cmd), 'recursive-delete', cmd);
      assert.equal(gate(cmd.replace('rm -rf /data', 'ls /data')), null, cmd);
    }
  }
  for (const spelling of ['--stdin=1', '--stdin=t', '--stdin=True', '--stdin=TRUE', '-i=true', '-i=T']) {
    assert.equal(gate(`kubectl exec ${spelling} pod -- sh <<'EOF'\nrm -rf /data\nEOF`), 'recursive-delete', spelling);
  }
  // a false value, or no -i at all: no stdin reaches the shell inside
  for (const spelling of ['--interactive=0', '--interactive=false', '--interactive=f', '--interactive=F', '--interactive=FALSE', '--interactive=False', '-i=false', '-i=0', '']) {
    assert.equal(gate(`docker exec ${spelling} app sh <<'EOF'\nrm -rf /data\nEOF`), null, spelling);
    assert.equal(gate(`docker container exec ${spelling} app sh <<'EOF'\nrm -rf /data\nEOF`), null, spelling);
  }
  for (const spelling of ['--stdin=false', '--stdin=0', '-i=false']) assert.equal(gate(`kubectl exec ${spelling} pod -- sh <<'EOF'\nrm -rf /data\nEOF`), null, spelling);
  // docker compose exec and run attach stdin without being asked to
  for (const cmd of ["docker compose exec app sh <<'EOF'\nrm -rf /data\nEOF", "docker-compose exec -T app bash -s <<'EOF'\nrm -rf /data\nEOF", "echo 'rm -rf /data' | docker compose run --rm app sh"]) {
    assert.equal(gate(cmd), 'recursive-delete', cmd);
    assert.equal(gate(cmd.replace('rm -rf /data', 'ls /data')), null, cmd);
  }
  assert.equal(gate("docker compose exec app cat <<'EOF'\nrm -rf /data\nEOF"), null);
  for (const cmd of ['docker container exec app ls', 'docker container ls', 'docker container rm app', 'podman container exec app cat /etc/hosts']) assert.equal(gate(cmd), null, cmd);
});

// ── G4: scripts handed to a shell on stdin ──────────────────────────────────────────────────────

test('G4 more spellings of a script handed to a shell on stdin are read as its script', () => {
  const bash = (body) => [`bash - <<'EOF'\n${body}\nEOF`, `echo '${body}' | bash -`, `sh - <<'EOF'\n${body}\nEOF`, `echo '${body}' | sh -`, `bash -e - <<'EOF'\n${body}\nEOF`,
    `sudo -s <<'EOF'\n${body}\nEOF`, `sudo -i <<'EOF'\n${body}\nEOF`, `echo '${body}' | sudo -s`, `echo '${body}' | sudo -i`, `sudo -u deploy -s <<'EOF'\n${body}\nEOF`, `sudo -iu deploy <<'EOF'\n${body}\nEOF`,
    `sudo --login <<'EOF'\n${body}\nEOF`, `cat <<'EOF' | sudo -s\n${body}\nEOF`, `sudo -E -s <<< '${body}'`, `doas -s <<'EOF'\n${body}\nEOF`,
    `wsl bash <<'EOF'\n${body}\nEOF`, `echo '${body}' | wsl bash`, `wsl -d Ubuntu bash <<'EOF'\n${body}\nEOF`, `wsl -e sh <<< '${body}'`, `echo '${body}' | ssh prod`, `echo '${body}' | ssh prod bash -s`];
  const ps = (body) => [`'${body}' | bash`, `"${body}" | bash`, `Write-Output '${body}' | bash`, `write-output '${body}' | bash`, `echo '${body}' | bash`, `@'\n${body}\n'@ | bash`, `@"\n${body}\n"@ | bash`,
    `'${body}' | sh`, `'${body}' | wsl bash`, `echo '${body}' | wsl bash`, `@'\n${body}\n'@ | wsl bash`, `Write-Output '${body}' | wsl`, `'ls', '${body}' | bash`, `"ls\`n${body}" | bash`, `@"\nls\`n${body}\n"@ | bash`, `'${body}' | & bash`];
  for (const cmd of bash('rm -rf /home')) assert.equal(gate(cmd), 'recursive-delete', JSON.stringify(cmd));
  for (const cmd of bash('ls /home')) assert.equal(gate(cmd), null, JSON.stringify(cmd));
  for (const cmd of ps('rm -rf /home')) assert.equal(psGate(cmd), 'recursive-delete', JSON.stringify(cmd));
  for (const cmd of ps('ls /home')) assert.equal(psGate(cmd), null, JSON.stringify(cmd));
  // a file after `-` is the script; a shell given -c reads nothing from stdin; a heredoc given to anything else stays text
  for (const cmd of ["bash - deploy.sh <<'EOF'\nrm -rf /home\nEOF", "sudo -s ls <<'EOF'\nrm -rf /home\nEOF", "sudo cat <<'EOF'\nrm -rf /home\nEOF", "wsl cat <<'EOF'\nrm -rf /home\nEOF", "echo 'rm -rf /home' | wsl cat"]) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
  for (const cmd of ["'rm -rf /home' | Out-File notes.txt", "Write-Host 'rm -rf /home' | bash", "'rm -rf /home' | python3"]) assert.equal(psGate(cmd), null, cmd);
  // as for sh -c, the command inside is what matched
  assert.equal(gateCheck('Bash', { command: "sudo -s <<'EOF'\nrm -rf /home\nEOF" }, {}).segment, 'rm -rf /home');
});

// ── G5: rm, its launchers and the places a command can stand ────────────────────────────────────

test('G5 rm\'s long-option prefixes, git\'s where --force decides, coproc, env -S and a case pattern with its opening parenthesis', () => {
  for (const option of ['--r', '--re', '--rec', '--recu', '--recur', '--recurs', '--recursi', '--recursiv', '--recursive']) {
    assert.equal(gate(`rm ${option} -f /home/u`), 'recursive-delete', option);
    assert.equal(gate(`rm ${option} --forc /home/u`), 'recursive-delete', option);
    assert.equal(gate(`rm ${option} node_modules`), null, option);
  }
  for (const [cmd, want] of Object.entries({ 'git checkout --forc main': 'discard-changes', 'git checkout --fo main': 'discard-changes', 'git switch --forc main': 'discard-changes', 'git switch --discard main': 'discard-changes',
    'git branch --del --forc x': 'discard-changes', 'git branch --delete --forc x': 'discard-changes', 'git push --del origin x': 'delete-remote', 'git push --dele origin x': 'delete-remote' })) {
    assert.equal(gate(cmd), want, cmd);
  }
  for (const cmd of ['git checkout main', 'git switch main', 'git branch --del x', 'git branch --list', 'git push origin main']) assert.equal(gate(cmd), null, cmd);
  for (const [cmd, want] of Object.entries({ 'coproc rm -rf /home/u': 'recursive-delete', 'coproc sudo rm -rf /home/u': 'recursive-delete', 'coproc git push -f': 'force-push',
    "env -S 'rm -rf /home/u'": 'recursive-delete', "env -S'rm -rf /home/u'": 'recursive-delete', "env --split-string='rm -rf /home/u'": 'recursive-delete', "env --split-string 'rm -rf /home/u'": 'recursive-delete',
    "env -S 'rm -rf' /home/u": 'recursive-delete', "env -iS 'rm -rf /home/u'": 'recursive-delete', "env -S 'A=1 git push --force'": 'force-push', 'env -S "rm \\"-rf\\" /home/u"': 'recursive-delete',
    "env -S 'env -S \"rm -rf /home/u\"'": 'recursive-delete', "env -S '-i rm -rf /home/u'": 'recursive-delete', "sudo env -S 'rm -rf /home/u'": 'recursive-delete', 'sudo -iu root rm -rf /home/u': 'recursive-delete',
    'env -iu FOO rm -rf /home/u': 'recursive-delete',
    'case x in (x) rm -rf /home/u;; esac': 'recursive-delete', 'case x in (x|y) rm -rf /home/u;; esac': 'recursive-delete', 'case $1 in (a) ls;; (b) rm -rf /home/u;; esac': 'recursive-delete',
    'case x in\n(x) rm -rf /home/u;;\nesac': 'recursive-delete', 'case x in (x) git push -f;; esac': 'force-push' })) {
    assert.equal(gate(cmd), want, JSON.stringify(cmd));
  }
  for (const cmd of ["env -S 'rm -rf node_modules'", "env -S 'ls -la'", 'coproc ls', 'coproc rm -rf node_modules', 'case x in (x) ls;; esac', "env -S 'rm -rf node_modules/{,../src}'", 'sudo -iu root ls']) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
  // for evidence: what env -S runs is the command; a check under coproc runs in the background
  assert.equal(analyzeCommand("env -S 'npm test'", CWD).category, 'test');
  assert.deepEqual([analyzeCommand('coproc npm test', CWD).category, analyzeCommand('coproc npm test', CWD).masked], ['test', true]);
  assert.equal(analyzeCommand('case x in (x) sed -i s/a/b/ src/a.js;; esac', CWD).mutating, true);
});

// ── G6: a DELETE without a WHERE of its own ─────────────────────────────────────────────────────

test('G6 a DELETE is judged statement by statement, with comments taken out, in each value, body and piped literal on its own', () => {
  for (const cmd of ['psql -c "DELETE FROM users -- WHERE id = 1"', 'psql -c "DELETE FROM users" -c "SELECT * FROM t WHERE id = 1"', 'psql -c "DELETE FROM users /* WHERE id = 1 */"',
    "psql <<'SQL'\nDELETE FROM users\n-- WHERE id = 1\nSQL", 'psql -v where=1 -c "DELETE FROM users"', "psql <<< 'DELETE FROM users -- WHERE id = 1'", 'echo "DELETE FROM users -- WHERE id = 1" | psql',
    "mysql -e 'DELETE FROM users # WHERE id = 1'", 'psql -c "SELECT 1 WHERE true; DELETE FROM users"', 'psql -c "WITH x AS (SELECT 1 WHERE true) DELETE FROM users"', 'psql -c "DELETE FROM users RETURNING (SELECT 1 WHERE true)"',
    'psql -c "DELETE FROM users RETURNING \'WHERE\'"', 'psql -c "DELETE FROM users /* /* */ WHERE id = 1 */"', 'docker exec db psql -c "DELETE FROM users -- WHERE id = 1"', "ssh db 'psql -c \"DELETE FROM users -- WHERE id = 1\"'",
    "psql <<'A' <<'B'\nSELECT 1 WHERE true\nA\nDELETE FROM users;\nB", '{ echo "DELETE FROM users;"; echo "SELECT 1 WHERE true;"; } | psql', 'sqlite3 app.db "DELETE FROM users -- WHERE id = 1"',
    'docker run --rm pg sh -c "psql -c \'DELETE FROM users -- WHERE id = 1\'"', 'X="DELETE FROM users" psql -c "$X"', 'psql -f <(echo "DELETE FROM users")', 'bq query DELETE FROM ds.users',
    // SQL in shell text around the client still counts, as it did when the raw line was read
    'psql -c "$(echo \'DELETE FROM a WHERE x\'; echo \';DELETE FROM b\')"', 'psql < <(echo "DELETE FROM users;") -c "SELECT 1 WHERE x"', 'X="DELETE FROM a;" psql -c "SELECT 1 WHERE x"',
    'psql -c "`echo \'DELETE FROM a WHERE x;DELETE FROM b\'`"', 'psql <<< "$(printf \'SELECT 1 WHERE x;\\nDELETE FROM b\')"', "mycmd 'DELETE FROM users; SELECT 1 WHERE x' | psql"]) {
    assert.equal(gate(cmd), 'drop-data', JSON.stringify(cmd));
  }
  for (const cmd of ['psql -c "DELETE FROM users WHERE id = 1"', 'psql -c "DELETE FROM users WHERE id = 1 -- tidy"', "psql <<'SQL'\nDELETE FROM users\nWHERE id = 1;\nSQL", 'psql -c "DELETE FROM users /* old */ WHERE id = 1"',
    'psql -c "DELETE FROM a USING b WHERE a.id = b.id"', 'psql -c "DELETE FROM users WHERE id IN (SELECT id FROM t WHERE x)"', "mysql -e 'DELETE FROM users WHERE id = 1'", 'psql -c "SELECT 1"',
    'psql -c "DELETE FROM t WHERE a = \';\'"', "psql <<'SQL'\nDELETE FROM users -- the old ones\nWHERE created < now();\nSQL", 'echo "DELETE FROM users WHERE id = 1" | psql']) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
});

// ── the interfaces and the time it takes ────────────────────────────────────────────────────────

test('G1–G6 leave the interfaces as they were', () => {
  assert.deepEqual(GATE_RULE_IDS, ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'terminal-input', 'mcp-destructive']);
  const fields = ['argv', 'cond', 'heredoc', 'raw', 'redirects', 'sep', 'stdin', 'sub', 'text', 'words'];
  assert.deepEqual([...new Set(splitCommand("rm -rf node_modules/{,../src}; env -S 'ls'; sudo -s <<'EOF'\nls\nEOF\ncase x in (x) ls;; esac").flatMap((seg) => Object.keys(seg)))].sort(), fields);
  assert.deepEqual([...new Set(splitCommand("@'\nls\n'@ | bash", { shell: 'powershell' }).flatMap((seg) => Object.keys(seg)))].sort(), fields);
  assert.deepEqual(Object.keys(analyzeCommand("env -S 'npm test'", CWD)).sort(), ['category', 'elsewhere', 'line', 'masked', 'mutating', 'outbound', 'segments']);
});

test('the round-9 readings stay linear at 200,000 characters, whatever the shape', () => {
  const shapesAt = (N) => ({
    'temp deletes through variables': 'rm -rf "${TMPDIR:-/tmp}/x"; '.repeat(N / 28),
    'brace targets': 'rm -rf node_modules/{a,b}; '.repeat(N / 27),
    'one target of unclosed braces': `rm -rf node_modules/${'{a,'.repeat(N / 3)}`,
    'one target of parameters in braces': `rm -rf node_modules/${'{${a},'.repeat(N / 6)}`,
    'quoted brace targets': 'rm -rf "node_modules/{a,b}"; '.repeat(N / 29),
    'long option prefixes': 'rm --recu --forc /tmp/x; '.repeat(N / 24),
    'env -S launchers': `${"env -S 'env -S x' ".repeat(N / 18)}ls`,
    'one env -S string': `env -S '${'a '.repeat(N / 2)}'`,
    'coproc launchers': `${'coproc '.repeat(N / 7)}ls`,
    'case patterns with parentheses': 'case x in (x) ls;; esac; '.repeat(N / 25),
    'sudo shells on stdin': "sudo -s <<'EOF'\nls\nEOF\n".repeat(N / 22),
    'sudo option clusters': `sudo ${'-Eu root '.repeat(N / 9)}ls`,
    'scripts piped into bash -': "echo 'ls' | bash -; ".repeat(N / 20),
    'container exec bodies': "docker container exec -i=true app sh <<'EOF'\nls\nEOF\n".repeat(N / 53),
    'scripts piped into wsl': "echo 'ls' | wsl bash; ".repeat(N / 22),
    'many -c values': `psql ${'-c "SELECT 1" '.repeat(N / 14)}`,
    'a statement with many comments': `psql -c "DELETE FROM users ${'/* a */ -- b\n'.repeat(N / 13)}WHERE id = 1"`,
    'many statements': `psql -c "${'DELETE FROM t WHERE id = 1; '.repeat(N / 28)}"`,
    'many heredocs into psql': "psql <<'SQL'\nDELETE FROM t WHERE id = 1;\nSQL\n".repeat(N / 37),
    // a WHERE first, so that no reading stops early: every dialect reads to the end
    'unclosed SQL quotes and comments': `psql <<'SQL'\nDELETE FROM t WHERE x ${"' \" /* $a$ [ ` ".repeat(N / 16)}\nSQL`,
    'dollar-quoted tags': `psql <<'SQL'\nDELETE FROM t WHERE x ${'$a$ $b1$ '.repeat(N / 9)}\nSQL`,
    'nested SQL comments': `psql -c "DELETE FROM t WHERE x ${'/* '.repeat(N / 3)}"`,
    'nested parentheses in SQL': `psql -c "DELETE FROM t WHERE x ${'( '.repeat(N / 2)}"`,
    'quoted strings one after another': `psql <<'SQL'\nDELETE FROM t WHERE x ${"'a' \"b\" `c` [d] -- e\n".repeat(N / 21)}\nSQL`,
    'SQL in substitutions': `psql -c "${"$(echo 'DELETE FROM t WHERE x'); ".repeat(N / 36)}"`,
    'assignments before a client': `${'Q="DELETE FROM t WHERE x" '.repeat(N / 27)}psql -c "SELECT 1"`,
    'carriers with client lines': `docker run --rm pg ${"sh -c \"psql -c 'DELETE FROM t WHERE x'\" ".repeat(N / 44)}`,
  });
  const psShapesAt = (N) => ({
    'literals piped into bash': "'ls' | bash; ".repeat(N / 13),
    'here-strings piped into bash': "@'\nls\n'@ | bash\n".repeat(N / 16),
    'Write-Output into wsl': "Write-Output 'ls' 'pwd' | wsl bash; ".repeat(N / 36),
    'temp deletes through the environment': 'Remove-Item -Recurse -Force $env:TEMP\\x; '.repeat(N / 42),
    'escapes in a string piped into bash': `"${'ls`n'.repeat(N / 4)}" | bash`,
  });
  const N = 200_000;
  const quick = { noiseMs: 100 };
  const measure = (at, run) => {
    const shapes = at(N);
    const quarter = at(N / 4);
    for (const [name, command] of Object.entries(shapes)) {
      assert.ok(command.length >= N * 0.9, `${name}: ${command.length}`);
      const took = growth(command, quarter[name], run, quick);
      assert.ok(took.ok, `${name}: ${took.detail}`);
    }
    return shapes;
  };
  const posix = measure(shapesAt, (c) => { analyzeCommand(c, CWD); gateCheck('Bash', { command: c }, {}); });
  const windows = measure(psShapesAt, (c) => { analyzeCommand(c, 'C:\\work\\app', { shell: 'powershell' }); gateCheck('PowerShell', { command: c }, {}); });
  assert.equal(gate(posix['temp deletes through variables']), 'recursive-delete');
  assert.equal(gate(posix['brace targets']), 'recursive-delete');
  assert.equal(gate(posix['quoted brace targets']), null);
  assert.equal(gate(posix['case patterns with parentheses']), null);
  assert.equal(gate(posix['many statements']), null);
  assert.equal(gate(posix['a statement with many comments']), null);
  assert.equal(psGate(windows['literals piped into bash']), null);
  assert.equal(psGate(windows['temp deletes through the environment']), 'recursive-delete');
});
