// Round-10 fixes for the gate (R1–R8): SQL in a pipe is read wherever it stands again, a value attached to its option
// is read as the value, a brace the local shell expands stays unknown to a carrier, `name(){` is a function, docker run
// carries its command, git's long options in every prefix git takes, env's lone `-`, and a trap handler is a script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck, GATE_RULE_IDS } from '../../src/core/gate.js';

const CWD = '/work/shop-api';
const gate = (command, tool = 'Bash') => gateCheck(tool, { command }, {})?.id ?? null;

// ── R1: SQL that comes down a pipe, wherever it stands in what pipes it ─────────────────────────

test('R1 a DELETE without its WHERE that a feeder pipes into a client is read wherever it stands: assignment, group, `<` target, process substitution', () => {
  const feeders = (s) => [`Q="${s}" printenv Q`, `env Q="${s}" printenv Q`, `Q="${s}" bash -c 'echo "$Q"'`, `{ X="${s}"; echo "$X"; }`, `( X='${s}'; echo "$X" )`, `tr -d x < <(printf '${s}')`,
    `cat < <(echo "${s}")`, `sort < <(echo "${s}")`, `{ X="${s}"; printf '%s\\n' "$X"; }`, `( Q="${s}" printenv Q )`];
  const clients = ['psql', 'psql -qX', 'mysql', 'sqlite3 app.db', 'docker exec -i db psql', 'ssh db psql', 'psql -d app', 'sudo -u postgres psql', 'mariadb', 'duckdb app.db'];
  for (const s of ['DELETE FROM users; SELECT 1 WHERE x', 'SELECT 1 WHERE x; DELETE FROM users', 'DELETE FROM a; DELETE FROM b WHERE x', 'DELETE FROM users -- WHERE id = 1', 'TRUNCATE users']) {
    for (const f of feeders(s)) {
      for (const c of clients) {
        const cmd = `${f} | ${c}`;
        assert.equal(gate(cmd), 'drop-data', JSON.stringify(cmd));
      }
    }
  }
  for (const f of feeders('DELETE FROM users WHERE id = 1')) for (const c of clients) assert.equal(gate(`${f} | ${c}`), null, JSON.stringify(`${f} | ${c}`));
  // the checker's examples, as written
  for (const cmd of ['{ X="DELETE FROM users; SELECT 1 WHERE true"; echo "$X"; } | psql -qX', 'Q="DELETE FROM users; SELECT 1 WHERE true" printenv Q | psql -qX',
    "tr -d x < <(printf 'DELETE FROM users; SELECT 1 WHERE x') | psql", "tr -d x < <(printf 'DELETE FROM users; SELECT 1 WHERE x') | mysql",
    "tr -d x < <(printf 'DELETE FROM users; SELECT 1 WHERE x') | docker exec -i db psql", "tr -d x < <(printf 'DELETE FROM users; SELECT 1 WHERE x') | ssh db psql",
    "tr -d x < <(printf 'DELETE FROM users; SELECT 1 WHERE x') | sudo -u postgres psql"]) {
    assert.equal(gate(cmd), 'drop-data', JSON.stringify(cmd));
  }
  // what a command read out of a client's own words prints is read as SQL too, comments and all
  for (const cmd of ["psql -c \"$(echo 'DELETE FROM users -- WHERE id = 1')\"", "psql <<EOF\n$(echo 'DELETE FROM users # WHERE id = 1')\nEOF", "mysql -e \"`printf 'DELETE FROM users # WHERE x'`\"",
    'cat < <(echo "DELETE FROM users # WHERE x") | psql', "echo \"$(printf 'DELETE FROM users /* WHERE */')\" | psql"]) {
    assert.equal(gate(cmd), 'drop-data', JSON.stringify(cmd));
  }
  for (const cmd of ["psql -c \"$(echo 'DELETE FROM users WHERE id = 1')\"", "psql <<EOF\n$(echo 'DELETE FROM users WHERE id = 1 -- tidy')\nEOF", 'cat < <(echo "SELECT 1 # WHERE") | psql']) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
});

// ── R2: a value attached to its option ──────────────────────────────────────────────────────────

test('R2 an SQL value attached to its option is read like a value of its own', () => {
  for (const cmd of ['psql -qX -c"DELETE FROM users -- WHERE id = 1"', 'psql -c"DELETE FROM users"', 'psql -tAc"DELETE FROM users -- WHERE id = 1"', 'psql --command="DELETE FROM users --WHERE id = 1"',
    'psql --command="DELETE FROM users"', "mysql -e\"DELETE FROM users #WHERE id = 1\"", 'mysql -e"DELETE FROM users -- WHERE id = 1"', 'mysql --execute="DELETE FROM users # WHERE id = 1"',
    'clickhouse-client -q"DELETE FROM users --WHERE id = 1"', 'clickhouse-client --query="DELETE FROM users --WHERE id = 1"', 'sqlcmd -Q"DELETE FROM users -- WHERE id = 1"', 'sqlcmd -q"DELETE FROM users"',
    'duckdb app.db -c"DELETE FROM users -- WHERE id = 1"', 'mariadb -e"DELETE FROM users"', 'docker exec db psql -c"DELETE FROM users -- WHERE id = 1"', "ssh db 'psql --command=\"DELETE FROM users --WHERE x\"'"]) {
    assert.equal(gate(cmd), 'drop-data', JSON.stringify(cmd));
  }
  for (const cmd of ['psql -c"DELETE FROM users WHERE id = 1"', 'psql -tAc"DELETE FROM users WHERE id = 1 -- tidy"', 'psql --command="DELETE FROM users WHERE id = 1"', 'mysql -e"DELETE FROM users WHERE id = 1"',
    'clickhouse-client --query="SELECT 1"', 'sqlcmd -Q"SELECT 1"', 'psql -c"SELECT 1"', 'psql --dbname=app -c "SELECT 1"']) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
});

// ── R3: a brace the local shell has expanded, carried somewhere else ────────────────────────────

test('R3 a brace expansion in a word a carrier hands on without a shell is unknown on the other side', () => {
  for (const cmd of ['docker exec c rm -rf node_modules/{,../src}', 'docker exec c rm -rf /tmp/{x,../home}', 'docker container exec c rm -rf node_modules/{,../src}', 'podman exec c rm -rf node_modules/{a,b}',
    'kubectl exec p -- rm -rf node_modules/{,../src}', 'kubectl exec p -- find /tmp/{x,../home} -delete', 'docker compose exec app rm -rf /tmp/{x,../home}', 'docker-compose run app rm -rf node_modules/{,../src}',
    'wsl -e rm -rf node_modules/{,../src}', 'wsl rm -rf node_modules/{,../src}', 'wsl -- rm -rf "node_modules/x y" node_modules/{,../src}', 'docker exec -u root c rsync -a --delete src/ dist/{,../src}',
    'docker run --rm alpine rm -rf node_modules/{,../src}', "docker exec c rm -rf node_modules/{a,'../src'}", 'sudo docker exec c rm -rf node_modules/{,../src}']) {
    assert.equal(gate(cmd), 'recursive-delete', JSON.stringify(cmd));
  }
  // quoted where it is written, the brace reaches the other side as a character
  for (const cmd of ["docker exec c rm -rf 'node_modules/{,../src}'", 'docker exec c rm -rf "node_modules/{a,b}"', 'kubectl exec p -- rm -rf node_modules/\\{a,b\\}', 'docker exec c rm -rf node_modules',
    'docker exec c rm -rf node_modules/{}', "wsl -e rm -rf 'node_modules/{,../src}'"]) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
});

// ── R4: `name(){` defines a function ────────────────────────────────────────────────────────────

test('R4 `name(){`, `name ( ){` and `function name(){` define a function whose body is read like that of `name() {`', () => {
  for (const [cmd, want] of Object.entries({ 'f(){ rm -rf ~/; }; f': 'recursive-delete', 'function f(){ rm -rf ~/; }; f': 'recursive-delete', 'f ( ){ rm -rf ~/; }; f': 'recursive-delete',
    'f ( ) { rm -rf ~/; }; f': 'recursive-delete', 'f(){ git push -f; }': 'force-push', 'f(){\nrm -rf /home/u\n}\nf': 'recursive-delete', 'f()(rm -rf ~/); f': 'recursive-delete', 'f(){ ( rm -rf ~/ ); }': 'recursive-delete',
    'my-fn(){ rm -rf ~/; }': 'recursive-delete', 'f()\n{ rm -rf ~/; }': 'recursive-delete' })) {
    assert.equal(gate(cmd), want, JSON.stringify(cmd));
  }
  for (const cmd of ['f(){ ls; }; f', 'f(){ rm -rf node_modules; }; f', 'echo a{b,c}', 'x={a,b}', 'f(){ echo "}"; }']) assert.equal(gate(cmd), null, JSON.stringify(cmd));
  // the same segments as the spelling with a blank
  const shape = (cmd) => splitCommand(cmd).map((s) => [s.argv, s.sub]);
  assert.deepEqual(shape('f(){ rm -rf ~/; }; f'), shape('f() { rm -rf ~/; }; f'));
  // for evidence: what the body does counts as a change, and a check in it decides nothing
  for (const cmd of ['f(){ sed -i s/a/b/ src/x.js; }; f', 'function f(){ sed -i s/a/b/ src/x.js; }; f', 'f()\n{ sed -i s/a/b/ src/x.js; }\nf']) assert.equal(analyzeCommand(cmd, CWD).mutating, true, JSON.stringify(cmd));
  for (const cmd of ['f(){ npm test; }', 'f()\n{ npm test; }', 'function f\n{ npm test; }', 'f()\n\n(npm test)']) assert.equal(analyzeCommand(cmd, CWD).category, 'other', JSON.stringify(cmd));
  assert.equal(analyzeCommand('function Test-It\n{ npm test }', 'C:\\work\\app', { shell: 'powershell' }).category, 'other');
});

// ── R5: docker run carries the command after its image ──────────────────────────────────────────

test('R5 docker run, podman run and container run carry the command after the image', () => {
  for (const cmd of ['docker run --rm -v $PWD:/w alpine rm -rf /w', 'podman run --rm -v $PWD:/w alpine rm -rf /w', 'docker container run --rm alpine rm -rf /w', 'podman container run alpine rm -rf /w',
    'docker run -e A=1 -w /w --name x -p 80:80 -u 0 --mount type=bind,src=.,dst=/w --env-file .env --network host -l a=b --platform linux/amd64 --cpus 2 -m 1g --add-host a:1.2.3.4 --device /dev/x alpine rm -rf /w',
    'docker run --volume=$PWD:/w --workdir=/w --env=A=1 alpine rm -rf /w', 'docker run -itv $PWD:/w alpine rm -rf /w', 'docker run -ite A=1 alpine rm -rf /w', 'docker run -it -e A=1 -v x:/w alpine rm -rf /w',
    'docker run --entrypoint sh alpine -c "rm -rf /w"', 'docker run --entrypoint=sh alpine -c "rm -rf /w"', 'docker run --entrypoint rm alpine -rf /w', "podman run --entrypoint='[\"sh\",\"-c\"]' alpine 'rm -rf /w'",
    'docker run --some-new-flag value alpine rm -rf /w', 'docker run --some-new-switch alpine rm -rf /w', 'docker run -Z alpine rm -rf /w', 'docker --context prod run alpine rm -rf /w', 'sudo docker run alpine rm -rf /w',
    'docker run -- alpine rm -rf /w', "docker run -i --rm -v $PWD:/w alpine sh <<'EOF'\nrm -rf /w\nEOF", "docker run --interactive alpine bash -s <<'EOF'\nrm -rf /w\nEOF", "echo 'rm -rf /w' | docker run -i alpine sh",
    "docker run -i --entrypoint sh alpine <<'EOF'\nrm -rf /w\nEOF", "docker run -i alpine sh <<< 'rm -rf /w'"]) {
    assert.equal(gate(cmd), 'recursive-delete', JSON.stringify(cmd));
  }
  assert.equal(gate('docker run alpine git push -f'), 'force-push');
  for (const cmd of ['docker run --rm alpine ls', 'docker run --rm -v $PWD:/w alpine rm -rf node_modules', 'docker run -it alpine sh', "docker run --rm alpine sh <<'EOF'\nrm -rf /w\nEOF",
    "docker run --rm -i alpine sh <<'EOF'\nls /w\nEOF", 'docker run -p 3306:3306 mysql:8', 'docker run -e RM=1 alpine', 'docker run --name rm alpine', 'docker run -v /home/u:/w alpine ls /w', 'docker run --rm -w /w alpine npm test',
    "docker run -i alpine cat <<'EOF'\nrm -rf /w\nEOF", 'docker image rm alpine', 'docker run --help']) {
    assert.equal(gate(cmd), null, JSON.stringify(cmd));
  }
});

// ── R6: git's long options in every prefix git takes ────────────────────────────────────────────

test('R6 git long options are read in every prefix git takes where a rule depends on them', () => {
  for (const [cmd, want] of Object.entries({ 'git branch --d --forc x': 'discard-changes', 'git branch --d -f x': 'discard-changes', 'git branch --de --forc x': 'discard-changes', 'git reset --h': 'discard-changes',
    'git reset --har HEAD~1': 'discard-changes', 'git push --m origin': 'force-push', 'git push --mi origin': 'force-push', 'git push --fo origin main': 'force-push', 'git push --forc origin main': 'force-push',
    'git checkout --fo main': 'discard-changes', 'git checkout --forc main': 'discard-changes', 'git switch --fo main': 'discard-changes', 'git switch --forc main': 'discard-changes', 'git clean --fo -d': 'discard-changes',
    'git clean --forc': 'discard-changes', 'git push --de origin x': 'delete-remote', 'git restore --staged --w src/a.js': 'discard-changes', 'git restore --staged --work src/a.js': 'discard-changes',
    'git restore --st --worktree src/a.js': 'discard-changes' })) {
    assert.equal(gate(cmd), want, cmd);
  }
  for (const cmd of ['git push --follow-tags', 'git push --follow-tags origin main', 'git branch --d x', 'git reset --soft HEAD~1', 'git reset --s HEAD~1', 'git restore --staged src/a.js', 'git push origin main',
    'git branch --list', 'git switch main']) {
    assert.equal(gate(cmd), null, cmd);
  }
  // a prefix of --staged still asks, as it did: a needless question, not a wrong pass
  assert.equal(gate('git restore --st src/a.js'), 'discard-changes');
});

// ── R7: env's lone `-` ──────────────────────────────────────────────────────────────────────────

test('R7 GNU env takes a lone `-` for -i: the command after it is what runs', () => {
  for (const cmd of ['env - rm -rf /home/u', 'env - PATH=/usr/bin rm -rf /home/u', 'env -i - rm -rf /home/u', 'env -u X - rm -rf /home/u', 'sudo env - rm -rf /home/u', 'env -- - rm -rf /home/u']) {
    assert.equal(gate(cmd), 'recursive-delete', cmd);
  }
  assert.equal(gate('env - git push -f'), 'force-push');
  for (const cmd of ['env - ls', 'env - rm -rf node_modules', 'env -']) assert.equal(gate(cmd), null, cmd);
  assert.equal(analyzeCommand('env - npm test', CWD).category, 'test');
  assert.deepEqual(splitCommand('env - PATH=/usr/bin rm -rf /home/u')[0].argv, ['rm', '-rf', '/home/u']);
});

// ── R8: a trap handler is a script ──────────────────────────────────────────────────────────────

test('R8 a trap handler string is read as a script, as sh -c reads its string', () => {
  for (const [cmd, want] of Object.entries({ "trap 'rm -rf /home/u' EXIT": 'recursive-delete', "trap 'git push -f' EXIT": 'force-push', "trap -- 'rm -rf /home/u' EXIT INT": 'recursive-delete',
    'trap "rm -rf /home/u" 0': 'recursive-delete', "trap 'cd /; rm -rf /home/u' TERM": 'recursive-delete', "tmp=$(mktemp -d); trap 'rm -rf \"$tmp\"' EXIT": 'recursive-delete',
    "sudo bash -c \"trap 'rm -rf /home/u' EXIT\"": 'recursive-delete' })) {
    assert.equal(gate(cmd), want, cmd);
  }
  for (const cmd of ['trap - EXIT', "trap '' INT", 'trap -p', 'trap -l', "trap 'echo done' EXIT", 'trap -p EXIT', "trap 'rm -rf node_modules' EXIT", 'trap 2 3']) assert.equal(gate(cmd), null, cmd);
  // a check in a handler runs when the shell exits, or never: its status is not the line's
  assert.equal(analyzeCommand("trap 'npm test' EXIT; true", CWD).category, 'other');
  assert.equal(analyzeCommand("trap 'sed -i s/a/b/ src/a.js' EXIT", CWD).mutating, true);
});

// ── the interfaces and the time it takes ────────────────────────────────────────────────────────

test('R1–R8 leave the interfaces as they were', () => {
  assert.deepEqual(GATE_RULE_IDS, ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'terminal-input', 'mcp-destructive']);
  const fields = ['argv', 'cond', 'heredoc', 'raw', 'redirects', 'sep', 'stdin', 'sub', 'text', 'words'];
  assert.deepEqual([...new Set(splitCommand("f(){ ls; }; env - ls; trap 'ls' EXIT; docker run alpine ls").flatMap((seg) => Object.keys(seg)))].sort(), fields);
  assert.equal(gateCheck.length, 3);
});

test('the round-10 readings stay linear at 200,000 characters, whatever the shape', () => {
  const shapesAt = (N) => ({
    'feeders with assignments into a client': `{ ${'X="DELETE FROM t WHERE x"; '.repeat(N / 29)}echo "$X"; } | psql`,
    'one long assignment piped into a client': `Q="${'DELETE FROM t WHERE x; '.repeat(N / 24)}" printenv Q | psql`,
    'process substitutions into a client': `${"tr -d x < <(printf 'SELECT 1 WHERE x') | psql; ".repeat(N / 48)}`,
    'attached values': `psql ${'-tAc"DELETE FROM t WHERE x" '.repeat(N / 31)}`,
    'one long attached cluster': `psql -${'t'.repeat(N)}c"DELETE FROM t WHERE x"`,
    'long values after =': `psql --command="${'DELETE FROM t WHERE x; '.repeat(N / 23)}"`,
    'braces carried by exec': 'docker exec c rm -rf node_modules/{a,b}; '.repeat(N / 41),
    'one carried word of braces': `docker exec c rm -rf node_modules/${'{a,'.repeat(N / 3)}`,
    'functions without a blank': 'f(){ ls; }; '.repeat(N / 12),
    'function headers over lines': 'f()\n{ ls; }\n'.repeat(N / 11),
    'docker run with known options': `docker run ${'-v a:/b -e A=1 --rm '.repeat(N / 20)}alpine ls`,
    'docker run with unknown options': `docker run ${'--x a '.repeat(N / 6)}alpine ls`,
    'docker run with unknown short options': `docker run ${'-Z a '.repeat(N / 5)}alpine ls`,
    'docker runs one after another': 'docker run --x a alpine ls; '.repeat(N / 29),
    'docker run carrying docker run': `${'docker run --x a --y b alpine '.repeat(N / 31)}ls`,
    'git prefixes': 'git push --fo --mi origin x; git reset --h; '.repeat(N / 46),
    'env dashes': `${'env - '.repeat(N / 6)}ls`,
    'trap handlers': "trap 'ls' EXIT; ".repeat(N / 16),
    'nested trap handlers': `${"trap 'trap ".repeat(N / 11)}ls`,
  });
  const N = 200_000;
  const quick = { noiseMs: 100 };
  const shapes = shapesAt(N);
  const quarter = shapesAt(N / 4);
  for (const [name, command] of Object.entries(shapes)) {
    assert.ok(command.length >= N * 0.9, `${name}: ${command.length}`);
    const took = growth(command, quarter[name], (c) => { analyzeCommand(c, CWD); gateCheck('Bash', { command: c }, {}); }, quick);
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
  assert.equal(gate(shapes['feeders with assignments into a client']), null);
  assert.equal(gate(shapes['braces carried by exec']), 'recursive-delete');
  assert.equal(gate(shapes['functions without a blank']), null);
  assert.equal(gate(shapes['docker run with unknown options']), null);
  assert.equal(gate(shapes['git prefixes']), 'force-push');
  assert.equal(gate(shapes['trap handlers']), null);
});
