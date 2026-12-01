// Round-4 review fixes for the command reader and the gate's rule book.
// Each test reproduces a defect an independent audit demonstrated by running code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck, GATE_RULE_IDS } from '../../src/core/gate.js';

const CWD = '/work/shop-api';
const PS = { shell: 'powershell' };
const mut = (cmd, opts) => analyzeCommand(cmd, CWD, opts).mutating;
const cat = (cmd, opts) => analyzeCommand(cmd, CWD, opts).category;
const gate = (command, tool = 'Bash') => gateCheck(tool, { command }, {})?.id ?? null;
const TRAILER = 'git commit -q -m "fix: x" --trailer "Co-Authored-By: Claude <noreply@anthropic.com>" --trailer "Claude-Session: https://claude.ai/code/session_x"';

// ── K1: only a real redirection writes a file ───────────────────────────────────────────────────

test('K1 splitCommand: every segment lists its redirections, and quoted text is never one', () => {
  const redirects = (c, o) => splitCommand(c, o).filter((s) => !s.sub).map((s) => s.redirects);
  assert.deepEqual(redirects('echo hi > out.txt'), [[{ op: '>', target: 'out.txt' }]]);
  assert.deepEqual(redirects('npm test > out.log 2>&1'), [[{ op: '>', target: 'out.log' }, { op: '>&', target: '1' }]]);
  assert.deepEqual(redirects('npm test 2> err.log'), [[{ op: '>', target: 'err.log' }]]);
  assert.deepEqual(redirects('cmd >> log; cmd &> log; cmd &>> log; cmd >| log'), [[{ op: '>>', target: 'log' }], [{ op: '&>', target: 'log' }], [{ op: '&>>', target: 'log' }], [{ op: '>|', target: 'log' }]]);
  assert.deepEqual(redirects('cmd > "name with space.txt"'), [[{ op: '>', target: 'name with space.txt' }]]);
  assert.deepEqual(redirects('sort < in.txt >&2'), [[{ op: '<', target: 'in.txt' }, { op: '>&', target: '2' }]]);
  assert.deepEqual(redirects('cat <<< "hello there"'), [[{ op: '<<<', target: 'hello there' }]]);
  assert.deepEqual(redirects(TRAILER), [[]]);
  assert.deepEqual(redirects("jq '.a > 3' data.json | awk '$1 > 5'"), [[], []]);
  assert.deepEqual(redirects('Get-Content a.txt > b.txt 2>&1', PS), [[{ op: '>', target: 'b.txt' }, { op: '>&', target: '1' }]]);
  // the fields the last round gave a segment are still there
  assert.deepEqual(Object.keys(splitCommand('npm test > out.log')[0]).sort(), ['argv', 'cond', 'heredoc', 'raw', 'redirects', 'sep', 'stdin', 'sub', 'text', 'words']);
});

test('K1 a ">" inside quotes writes nothing, so it is not a file change', () => {
  for (const cmd of [TRAILER, `git add -A && ${TRAILER} && git push 2>&1 | tail -3`, 'node -e "const f = () => 1; console.log(f())"', "jq '.a > 3' data.json", "awk '$1 > 5' file.txt",
    'git log --format="%an <%ae>"', 'echo "${VAR:-<unset>}"', 'grep -rn "=>" src', 'git commit -m "fix: handle count > 0"', 'git commit -m "refactor: charge -> refund"', 'echo "a > b"',
    "node -e '[1].map(v => v*2)'", 'npm test 2>&1', 'echo warn >&2', 'npm test > /dev/null', 'npm test 2>/dev/null', 'npm test &> /dev/null', 'ls >&-', 'sort < in.txt']) {
    assert.equal(mut(cmd), false, cmd);
  }
  assert.equal(cat(`git add -A && ${TRAILER}`), 'git');
});

test('K1 a real redirection into the project is still a file change', () => {
  for (const cmd of ['echo hi > out.txt', 'npm test 2> err.log', 'cmd >> log', 'cmd &> log', 'cmd > "name with space.txt"', 'echo "a > b" > c.txt', 'cmd >| out.txt', 'cmd >& both.log', '> empty.txt',
    'echo "<noreply@anthropic.com>" > AUTHORS', '( echo hi > out.txt )']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(mut('Get-Content a.txt > b.txt', PS), true);
  assert.equal(mut('npm test > $null 2>&1', PS), false);
});

test('K1 code handed to an interpreter is a file change when it calls something that writes, not when it holds a ">"', () => {
  for (const cmd of ["node -e \"require('fs').writeFileSync('src/a.js', 'x')\"", 'node -e \'const fs=require("fs");const p="src/a.js";let s=fs.readFileSync(p,"utf8");s=s.replace(/a/g, (m) => m + 1);fs.writeFileSync(p,s)\'',
    "node --input-type=module -e \"import fs from 'node:fs'; fs.rmSync('dist', { recursive: true })\"", "python3 -c \"open('src/a.py','w').write('x')\"", "python -c \"import pathlib; pathlib.Path('a.txt').write_text('x')\"",
    "python3 -c \"import shutil; shutil.copy('a', 'b')\"", "perl -e 'open(my $f, \">\", \"a.txt\"); print $f 1'", "ruby -e 'File.write(\"a.txt\", \"x\")'", "cd web && node -e \"fs.appendFileSync('log.txt', 'x')\""]) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['node -e "const f = () => 1; console.log(f())"', "node -e \"process.stdout.write(JSON.stringify(require('./package.json')))\"", "node -p \"require('./package.json').version\"", "node -e \"console.log(require('fs').readFileSync('a.js', 'utf8').length > 3)\"",
    "python3 -c \"import json; print(json.load(open('package.json'))['version'])\"", "python -c \"import sys; sys.stdout.write(open('a.txt', 'r').read())\"", "perl -ne 'print if /a/' a.txt", 'node scripts/build.js --write', 'python -m pytest -p no:cacheprovider']) {
    assert.equal(mut(cmd), false, cmd);
  }
});

test('K1 a comparison inside (( )) or [[ ]] is not a redirection', () => {
  for (const cmd of ['if (( count > 10 )); then echo big; fi', 'echo $(( a > b ? a : b ))', '(( n >= 100 )) && echo many', '[[ "$a" > "$b" ]] && echo later', 'x=$(( total >> 2 ))']) assert.equal(mut(cmd), false, cmd);
  assert.equal(mut('(( n > 10 )) && echo many > report.txt'), true, 'what follows the arithmetic is read as before');
  assert.equal(gate('echo $(( 1 + 1 )); rm -rf src'), 'recursive-delete');
  assert.equal(gate('( (rm -rf src) )'), 'recursive-delete', 'a subshell in a subshell is still commands');
});

test('K1 git: creating a branch or recording history changes no file', () => {
  for (const cmd of ['git checkout -b feature/x', 'git checkout -B feature/x', 'git checkout -q -b feature/x', 'git switch -c feature/x', 'git switch --create feature/x', 'git checkout --orphan pages',
    'git commit -m x', 'git commit', 'git add -A', 'git push origin main', 'git tag v1.2.0', 'git fetch --all', 'git status', 'git log --oneline -5', 'git diff HEAD~1', 'git show HEAD', 'git branch -a',
    'git stash list', 'git stash show -p', 'git restore --staged src/a.js', 'git reset HEAD~1', 'git reset --soft HEAD~1', 'git rm --cached secrets.env', 'git apply --check x.diff', 'git clean -n', 'git merge-base main HEAD', 'gh pr list']) {
    assert.equal(mut(cmd), false, cmd);
  }
});

// ── K2: only scratch locations are not somebody's project ──────────────────────────────────────

test('K2 a shell write into a sibling repository, or under the home directory, is a file change', () => {
  for (const cmd of ["sed -i 's/a/b/' /work/other/x.js", 'echo x > /work/other/a.js', 'cp a.js /work/other/a.js', 'echo x > ~/notes.txt', 'rm ~/project/a.js', 'touch /home/u/p/.claude/worktrees/w1/src/a.js',
    'echo x > .claude/worktrees/w1/src/a.js', 'mv /tmp/new.js src/a.js', 'cp /tmp/new.js src/a.js', 'tee /work/other/out.log', 'npm test | tee out.log', 'truncate -s 0 /work/other/app.log', 'ln -s /tmp/x src/link']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(mut('Set-Content C:\\work\\other\\a.js x', PS), true);
  for (const cmd of ['Clear-Content src\\app.js', 'ni src\\new.js', 'mi a.js b.js', 'cpi a.js b.js', 'rni a.js b.js', 'clc src\\app.js']) assert.equal(mut(cmd, PS), true, cmd);
  assert.equal(mut('echo x > C:\\work\\other\\a.js', PS), true);
});

test('K2 a write into a temp directory, a device or Claude Code\'s own directory is not', () => {
  for (const cmd of ['echo x > /tmp/a.txt', 'rm /tmp/scratch/x', 'echo x > /var/tmp/a', 'echo x > /private/tmp/a', 'echo x > ~/.claude/notes.md', 'echo x > .claude/plans/x.md', 'echo x >> /home/u/.claude/projects/p/memory/MEMORY.md',
    'cp src/a.js /tmp/backup.js', 'cp -r src /tmp/copy/', "sed -i 's/a/b/' /tmp/x/a.js", 'sed -i -e s/a/b/ /tmp/x/a.js', "sed -i '' 's/a/b/' /tmp/x/a.js", 'perl -pi -e s/a/b/ /tmp/x/a.js', 'echo x > /dev/null', 'npm test | tee /tmp/out.log', 'npm test | tee', 'tee /dev/stderr',
    'mv /tmp/a /tmp/b', 'touch /tmp/marker', 'rm -rf /tmp/build-cache', 'ln -s /work/shop-api/src /tmp/link', "find /tmp/x -name '*.log' -delete", 'find /tmp/x -type f -exec sed -i s/a/b/ {} +']) {
    assert.equal(mut(cmd), false, cmd);
  }
  assert.equal(mut('echo x > C:\\Users\\me\\AppData\\Local\\Temp\\a.txt', PS), false);
  assert.equal(mut('npm test > NUL', PS), false);
});

test('K2 a project that itself lives in a temp directory is still a project', () => {
  assert.equal(analyzeCommand('echo x > /tmp/proj/src/a.js', '/tmp/proj').mutating, true);
  assert.equal(analyzeCommand("sed -i 's/a/b/' /tmp/proj/src/a.js", '/tmp/proj').mutating, true);
  assert.equal(analyzeCommand('echo x > /tmp/other/a.js', '/tmp/proj').mutating, false);
});

// ── K3: what is a check, what changes files ─────────────────────────────────────────────────────

test('K3 a command that lists, sets up or compiles without running is not a check', () => {
  for (const cmd of ['pytest --collect-only', 'pytest --collect-only -q', 'pytest --co', 'jest --listTests', 'cargo test --no-run', 'vitest list', 'npx vitest list', 'playwright test --list', 'tsc --init', 'tsc --showConfig', 'mypy --install-types',
    'eslint --print-config src/a.js', 'jest --showConfig', 'jest --clearCache', 'cargo nextest list', 'make -n test', 'ctest --show-only', 'pytest --fixtures', 'npm test -- --help', 'mocha --dry-run', 'dotnet test --list-tests', 'go test -list .']) {
    assert.equal(cat(cmd), 'other', cmd);
  }
  for (const [cmd, want] of Object.entries({ 'pytest -q': 'test', 'vitest run': 'test', 'vitest': 'test', 'cargo nextest run': 'test', 'cargo test': 'test', 'jest -t "the --listTests flag"': 'test', 'tsc --noEmit': 'typecheck', 'tsc -p . --listFiles': 'typecheck' })) assert.equal(cat(cmd), want, cmd);
});

test('K3 a package script or make target is a check only when its name says so', () => {
  const cases = {
    // the word alone, or with a variant after a colon
    'npm test': 'test', 'npm t': 'test', 'npm run test': 'test', 'npm run-script test': 'test', 'npm run test:unit': 'test', 'npm run test:e2e': 'test', 'pnpm test:unit': 'test', 'yarn test': 'test', 'yarn e2e': 'test', 'npm run check': 'test', 'npm run check:all': 'test', 'bun test': 'test',
    'npm run typecheck': 'typecheck', 'npm run type-check': 'typecheck', 'npm run check-types': 'typecheck', 'pnpm typecheck': 'typecheck', 'npm run lint': 'lint', 'yarn lint': 'lint', 'npm run lint:css': 'lint',
    'npm run build': 'build', 'pnpm build': 'build', 'npm run build:prod': 'build', 'bun run build': 'build',
    // … or, after a hyphen, a kind of run
    'npm run test-unit': 'test', 'npm run test-e2e': 'test', 'npm run test-ci': 'test', 'npm run lint-ci': 'lint', 'npm run build-all': 'build',
    // a different job that merely starts with the word
    'npm run check-updates': 'other', 'npm run test-seed-data': 'other', 'npm run build-storybook': 'other', 'npm run lint-staged': 'other', 'npm run testing': 'other', 'npm run contest': 'other', 'npm run pretest': 'other', 'yarn check-updates': 'other',
    'npm run': 'other', 'npm start': 'other', 'npm build': 'other', 'npm run dev': 'other', 'pnpm why test': 'other',
    'make test': 'test', 'make check': 'test', 'make test-unit': 'test', 'make lint': 'lint', 'make': 'build', 'make all': 'build', 'make build': 'build', 'make lint test': 'test', 'make -C api test': 'test', 'make test VERBOSE=1': 'test',
    'make test-seed-data': 'other', 'make clean': 'other', 'make install': 'other', 'make deploy': 'other',
  };
  for (const [cmd, want] of Object.entries(cases)) assert.equal(cat(cmd), want, cmd);
});

test('K3 a check is a check whatever stands before the tool or between it and its subcommand', () => {
  for (const cmd of ['pnpm --filter web test', 'npm --prefix web test', 'npm -w web test', 'npm --workspace web run test', 'yarn workspace web test', 'yarn workspace web run test:unit', 'pnpm -r test', 'pnpm -r run test', 'pnpm --filter web exec jest --ci',
    'make -j8 test', 'make -j 8 test', 'npm.cmd test', 'py -m pytest', 'python3.12 -m pytest -q', 'python -m unittest discover', '.\\gradlew test', '.\\mvnw.cmd verify', './gradlew :app:test', 'gradle check', 'mvn -q verify', 'node.exe --test', 'node --experimental-vm-modules --test test/',
    'timeout 60 npm test', 'env CI=1 npm test', 'npx -y vitest run', 'npx --yes jest', 'npx jest@29 --ci', './node_modules/.bin/jest', 'node node_modules/jest/bin/jest.js --ci', 'sudo -E npm test', 'time npm test', 'node scripts/test.js unit', 'node scripts/check.js',
    'cargo +nightly test', 'go test ./...', 'dotnet test', 'deno test', 'uv run pytest', 'poetry run pytest -q', './gradlew testDebugUnitTest', 'gradle integrationTest', 'yarn node --test']) {
    assert.equal(cat(cmd), 'test', cmd);
  }
  assert.equal(cat('.\\gradlew.bat test', PS), 'test');
  assert.equal(cat('& .\\node_modules\\.bin\\jest.cmd --ci', PS), 'test');
  for (const [cmd, want] of Object.entries({ 'python -m mypy src': 'typecheck', 'npx -y tsc --noEmit': 'typecheck', 'pnpm vue-tsc --noEmit': 'typecheck', './gradlew contest': 'other', 'pnpm --filter web lint': 'lint', 'yarn workspace web build': 'build', 'python -m ruff check .': 'lint', 'cargo c': 'typecheck', './gradlew assemble': 'build',
    // round 5 (R2): a node script counts only in scripts/, script/ or tools/ and by the script-name rule — a path that merely holds "test" is any program
    'node test/run.mjs': 'other', 'node src/pay.test.js': 'other',
    'node scripts/test-db-reset.js': 'other', 'node server.js': 'other', 'python -m venv .venv': 'other', 'python -c "import pytest"': 'other', 'node -e "require(\'./test\')"': 'other', './gradlew build -x test': 'build', 'mvn verify -DskipTests': 'build', 'pnpm --filter test build': 'build',
    'npm --prefix web install': 'install', 'python -m pip install pytest': 'install' })) assert.equal(cat(cmd), want, cmd);
  // the tool a package manager, python or node only starts is judged as itself — as a check and as a rewriter
  for (const [cmd, want, changes] of [['yarn tsc --noEmit', 'typecheck', false], ['pnpm vitest run', 'test', false], ['pnpm --filter web jest --ci', 'test', false], ['yarn eslint .', 'lint', false], ['yarn eslint --fix .', 'other', true],
    ['pnpm prettier --write .', 'other', true], ['pnpm prettier --check .', 'lint', false], ['pnpm --filter web exec prettier --write .', 'other', true], ['npm exec -- eslint --fix src', 'other', true], ['python -m black .', 'other', true],
    ['python -m ruff format .', 'other', true], ['python -m ruff format --check .', 'lint', false], ['python -m pytest --collect-only', 'other', false], ['node node_modules/eslint/bin/eslint.js --fix .', 'other', true],
    ['yarn make', 'other', false], ['pnpm vitest list', 'other', false], ['npm jest', 'other', false]]) {
    assert.deepEqual([cat(cmd), mut(cmd)], [want, changes], cmd);
  }
  // a check whose status decides a branch, or is turned around, still proves nothing
  for (const cmd of ['! npm test', 'if npm test; then echo y; fi', 'while ! pnpm --filter web test; do sleep 1; done', 'until timeout 60 npm test; do sleep 1; done']) assert.equal(cat(cmd), 'other', cmd);
});

test('K3 shell commands that rewrite, move or swap project files are file changes', () => {
  for (const cmd of ['sed --in-place s/a/b/ src/a.js', 'sed --in-place=.bak s/a/b/ src/a.js', 'sed -i.bak s/a/b/ src/a.js', 'sed -Ei s/a/b/ src/a.js', "sed -i '' s/a/b/ src/a.js", "find src -name '*.js' -exec sed -i s/a/b/ {} +", "find src -name '*.js' -exec sed -i s/a/b/ {} \\;",
    'git ls-files | xargs sed -i s/a/b/', 'grep -rl charge src | xargs sed -i s/charge/refund/g', 'find src -name "*.orig" -delete', 'find . -name "*.bak" -exec rm {} +', 'perl -pi -e s/a/b/ src/a.js', 'perl -i.bak -pe s/a/b/ src/a.js', 'if sed -i s/a/b/ src/a.js; then echo ok; fi',
    'git stash', 'git stash push', 'git stash -u', 'git stash push -m wip', 'git stash save wip', 'git stash pop', 'git stash apply', 'git switch main', 'git switch -', 'git checkout main', 'git checkout -- src', 'git checkout .', 'git checkout -b fix origin/main', 'git switch -c fix origin/main',
    'git rm src/a.js', 'git mv a b', 'git restore src/a.js', 'git restore .', 'git revert HEAD', 'git cherry-pick abc', 'git rebase main', 'git pull', 'git merge main', 'git reset --hard HEAD~1', 'git apply x.diff', 'git am 0001.patch', 'git clean -fd', 'git -C . checkout main',
    'gh pr checkout 12', 'patch -p1 < x.diff', 'go fmt ./...', 'gofmt -w .', 'cargo fmt', 'black .', 'gawk -i inplace 1 src/a.txt', "awk '{ print $1 > \"out.txt\" }' in.txt", "ruby -i -pe 'gsub(/a/, \"b\")' src/a.rb",
    'git bisect start', 'git bisect good', 'git submodule update --init']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ["sed -n '1,5p' src/a.js", "sed -e 's/a/b/' src/a.js", "sed 's/i/-i/' src/a.js", 'perl -ne print src/a.js', 'perl -MList::Util -e 1', "find src -name '*.js'", "find src -name '*.js' -exec grep -l foo {} +", 'git ls-files | xargs grep -l foo',
    'git stash list', 'git stash show', 'git stash drop', 'black --check .', 'cargo fmt --check', 'gofmt -l .', 'prettier .', 'gh pr view 12', 'patch --dry-run -p1 < x.diff', 'echo sed -i s/a/b/ src/a.js',
    "awk '$1 > 5 { print $2 }' in.txt", "awk '{ if ($3 > 100) print }' in.txt", 'git bisect log', 'git submodule status']) {
    assert.equal(mut(cmd), false, cmd);
  }
});

// ── K4: destructive SQL, by whatever road it reaches the client ─────────────────────────────────

test('K4 gate: destructive SQL is caught through a pipe, a heredoc, a container or another host', () => {
  for (const cmd of ['echo "DROP TABLE x" | psql', "printf 'DROP TABLE x;' | psql mydb", 'echo "drop database app" | mysql -u root', 'psql <<EOF\nDROP TABLE users;\nEOF', "psql \"$DATABASE_URL\" <<'SQL'\nDROP TABLE users;\nSQL",
    'mysql -u root <<EOF\nDROP DATABASE app;\nEOF', 'sqlite3 app.db <<EOF\ndelete from users;\nEOF', 'mongosh <<EOF\ndb.dropDatabase()\nEOF', 'redis-cli <<EOF\nFLUSHALL\nEOF', 'cat <<EOF | psql\nTRUNCATE users;\nEOF', 'psql <<< "DROP TABLE x"',
    'docker exec db psql -c "DROP TABLE x"', 'docker exec -i db psql -U postgres -c "DROP TABLE x"', 'docker compose exec db mysql -e "DROP DATABASE x"', 'docker-compose exec db psql -c "TRUNCATE users"', 'kubectl exec pod -- psql -c "DROP TABLE x"',
    'kubectl -n prod exec -it pg-0 -- psql -U postgres -c "DROP DATABASE app"', 'podman exec db psql -c "DROP TABLE x"', 'ssh host psql -c "DROP TABLE x"', "ssh db.internal 'psql -c \"DROP TABLE x\"'", 'echo "DROP TABLE x" | docker exec -i db psql',
    'docker exec db sh -c "psql -c \'DROP TABLE x\'"', 'psql -c "TRUNCATE users"', 'psql -c "TRUNCATE TABLE users"', 'mongosh --eval "db.dropDatabase()"', 'mongosh --eval "db.users.drop()"', 'redis-cli FLUSHALL', 'psql -c "DROP TABLE x" && echo done > log.txt']) {
    assert.equal(gate(cmd), 'drop-data', cmd);
  }
  assert.equal(gate('"DROP TABLE x" | psql', 'PowerShell'), 'drop-data');
  assert.equal(gateCheck('Bash', { command: 'echo "DROP TABLE x" | psql' }, {}).segment, 'psql', 'the verdict names the client that would run it');
});

test('K4 gate: SQL that deletes nothing, and destructive words that reach no client, pass', () => {
  for (const cmd of ['psql -c "DELETE FROM users WHERE id = 1"', 'echo "DROP TABLE" > notes.txt', 'git commit -m "drop table users"', 'grep -r "DROP TABLE" .', 'psql -c "select 1"', 'docker exec db psql -c "select 1"', 'cat drop.sql | psql', 'echo "select 1" | psql',
    'psql <<EOF\nselect count(*) from users;\nEOF', 'echo "DROP TABLE x" | grep TABLE', 'echo "DROP TABLE x"; psql -c "select 1"', 'docker logs db | grep -i "drop table"', 'kubectl logs mysql-0 | grep "DROP TABLE"', 'ssh host "grep -c \'DROP TABLE\' /var/log/pg.log"',
    "cat > migration.sql <<'EOF'\nDROP TABLE users;\nEOF", 'docker exec db pg_dump app', 'kubectl exec pod -- ls', 'echo "DROP TABLE x" | tee notes.txt && psql -c "select 1"']) {
    assert.equal(gate(cmd), null, cmd);
  }
});

test('K4 splitCommand: what a command line feeds to a command is kept on its segment', () => {
  const stdin = (c) => splitCommand(c).map((s) => [s.argv[0], s.stdin]);
  assert.deepEqual(stdin('psql <<EOF\nDROP TABLE users;\nEOF\necho done'), [['psql', 'DROP TABLE users;\n'], ['echo', '']]);
  assert.deepEqual(stdin("cat <<'A' <<B | psql\none\nA\ntwo\nB"), [['cat', 'one\ntwo\n'], ['psql', '']]);
  assert.deepEqual(stdin('psql <<< "select 1"'), [['psql', 'select 1']]);
  assert.deepEqual(stdin('psql <<EOF && echo ok\nselect 1;\nEOF'), [['psql', 'select 1;\n'], ['echo', '']]);
  assert.deepEqual(stdin('cat <<EOF\nnever closed'), [['cat', ''], ['never', '']], 'without a terminator there is no heredoc');
});

// ── K5: more commands that are hard to undo ─────────────────────────────────────────────────────

test('K5 gate: well-known destructive commands outside git, rm and the infrastructure tools', () => {
  const hits = {
    'recursive-delete': ['rsync -a --delete src/ dst/', 'rsync -av --delete-after build/ user@host:/srv/www/', 'rsync -a --del src/ /mnt/backup/', 'aws s3 rm s3://b --recursive', 'aws --profile prod s3 rm s3://b/logs --recursive', 'aws s3 rb s3://b --force', 'aws s3 rb s3://b',
      'aws s3 sync . s3://b --delete', 'gsutil rm -r gs://b', 'gsutil -m rm -r gs://b', 'gsutil -m rm -rf gs://b/dir', 'gcloud storage rm -r gs://b', 'gcloud storage rm --recursive gs://b/dir', 'dd if=/dev/zero of=/dev/sda', 'sudo dd if=image.iso of=/dev/disk2 bs=4M',
      'mkfs.ext4 /dev/sda1', 'sudo mkfs -t ext4 /dev/sdb1'],
    'infra-destroy': ['gcloud compute instances delete x', 'gcloud --project p compute instances delete x --zone z', 'gcloud projects delete my-project', 'gcloud storage buckets delete gs://b', 'az group delete -n x', 'az vm delete -g rg -n vm1 --yes', 'az storage blob delete-batch -s c',
      'aws ec2 terminate-instances --instance-ids i-1', 'aws cloudformation delete-stack --stack-name prod', 'aws ecr batch-delete-image --repository-name r --image-ids imageTag=v1', 'aws --region eu-west-1 rds delete-db-instance --db-instance-identifier x', 'aws s3api delete-bucket --bucket b'],
  };
  for (const [want, commands] of Object.entries(hits)) for (const cmd of commands) assert.equal(gate(cmd), want, cmd);
  assert.equal(gate('Get-ChildItem -Recurse | Remove-Item -Force', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('gci -r -Filter *.log | Where-Object { $_.Length -gt 1mb } | Remove-Item', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('Get-ChildItem .\\src -Recurse | Remove-Item -Force', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('ls -Recurse | del', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('gci -Recurse | % { Remove-Item $_.FullName }', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('Get-ChildItem -Recurse -Filter *.tmp | ForEach-Object { Remove-Item $_ -Force }', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('if ($x) {rm -r src}', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('if($x){Remove-Item -Recurse src}', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('Get-ChildItem | ForEach-Object {Remove-Item -Recurse $_}', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('$h = @{ a = 1 }; rm -r src', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('if ($x) { $h = @{ a = 1 }; git push --force }', 'PowerShell'), 'force-push');
  assert.equal(gate('Write-Output "${env:HOME}"; git push --force', 'PowerShell'), 'force-push');
});

test('K5 gate: their harmless twins pass', () => {
  for (const cmd of ['rsync -a src/ dst/', 'rsync -an --delete src/ dst/', 'rsync -a --delete --dry-run src/ dst/', 'rsync -a --delete src/ dist/', 'aws s3 ls', 'aws s3 rm s3://b/key', 'aws s3 rm s3://b --recursive --dryrun', 'aws s3 cp a s3://b/a', 'aws s3 sync . s3://b',
    'aws ec2 describe-instances', 'aws ec2 terminate-instances --instance-ids i-1 --dry-run', 'gsutil ls gs://b', 'gsutil rm gs://b/obj', 'gsutil cp a gs://b', 'gcloud storage rm gs://b/obj', 'gcloud compute instances list', 'gcloud compute instances list --filter="name~delete"',
    'gcloud logging read "protoPayload.methodName:delete"', 'az group list', 'az vm show -g rg -n delete-me', 'dd if=a of=b.img', 'dd if=/dev/sda of=backup.img', 'dd if=/dev/zero of=/dev/null count=1', 'git checkout main', 'git restore --staged a.js', 'echo mkfs.ext4 /dev/sda1',
    'ls -r | rm -f old.txt']) {
    assert.equal(gate(cmd), null, cmd);
  }
  for (const cmd of ['Get-ChildItem -Recurse', 'Get-ChildItem | Remove-Item', 'Get-ChildItem node_modules -Recurse | Remove-Item -Force', 'Get-ChildItem -Recurse | Remove-Item -WhatIf', 'Get-ChildItem -Recurse | Measure-Object; Remove-Item a.txt',
    'Get-ChildItem | ForEach-Object { Remove-Item $_ }', 'Get-ChildItem -Recurse | ForEach-Object { $_.Name }; Remove-Item a.txt', 'Get-ChildItem -Recurse | ForEach-Object { Remove-Item old.txt }', 'Get-ChildItem dist -Recurse | % { Remove-Item $_ }',
    'if ($x) {Remove-Item a.txt}', '$h = @{ a = 1 }', 'Where-Object {$_.Name -like "*.log"}']) assert.equal(gate(cmd, 'PowerShell'), null, cmd);
});

test('K5 gate: the added rules use the existing rule ids, each listed once, and say why in English', () => {
  assert.deepEqual(GATE_RULE_IDS, ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'mcp-destructive']);
  for (const command of ['rsync -a --delete src/ dst/', 'aws s3 rb s3://b', 'dd if=/dev/zero of=/dev/sda', 'mkfs.ext4 /dev/sda1', 'az group delete -n x', 'aws ec2 terminate-instances --instance-ids i-1', 'echo "DROP TABLE x" | psql']) {
    const v = gateCheck('Bash', { command }, {});
    assert.match(v.why, /^[A-Z][\x20-\x7e]+\.$/, command);
    assert.equal(gateCheck('Bash', { command }, { disable: [v.id] }), null, `${command}: switching the rule off lets it pass`);
  }
});

// ── K6: reading still takes time in proportion to the length ────────────────────────────────────

test('K6 the new readings stay linear: 200,000 characters in under 300 ms, whatever the shape', () => {
  const N = 200_000;
  const shapes = {
    'redirections with targets': 'echo x > f; '.repeat(N / 12),
    'one command with many redirections': `echo ${'> /tmp/a '.repeat(N / 9)}`,
    'quoted comparisons': `jq '${'.a > 3 '.repeat(N / 7)}' data.json`,
    'code that opens and never writes': `python3 -c "${'open(a, '.repeat(N / 8)}"`,
    'code full of calls that almost write': `node -e '${'fs.readFileSync(p).write; open(x,y,z); '.repeat(N / 39)}'`,
    'arithmetic that never closes': '(('.repeat(N / 2),
    'many arithmetic comparisons': '(( a > b )); '.repeat(N / 13),
    'a long heredoc into a database client': `psql <<EOF\n${'select 1;\n'.repeat(N / 10)}EOF`,
    'many heredocs into a database client': 'psql <<A\nselect 1;\nA\n'.repeat(N / 20),
    'many heredocs on one command': `psql ${'<<A '.repeat(N / 8)}\n${'x\nA\n'.repeat(N / 8)}`,
    'a long pipe of database clients': 'echo "drop tabl" | psql | '.repeat(N / 26),
    'a container command with many words': `docker exec db ${'psql '.repeat(N / 5)}`,
    'a long SQL argument through a container': `docker exec db psql -c "${'delete from x where 1 '.repeat(N / 22)}"`,
    'find with many -exec clauses': `find . ${'-exec sed -n p {} + '.repeat(N / 20)}`,
    'find inside find inside find': `find . ${'-exec find . '.repeat(N / 13)}`,
    'sed with many option clusters': `sed ${'-n -e p '.repeat(N / 8)}`,
    'a copy with many operands': `cp ${'/tmp/a '.repeat(N / 7)}`,
    'a windows path with many separators': `.${'\\a'.repeat(N / 2)}`,
    'many windows paths': '.\\a '.repeat(N / 4),
    'a make with many targets': `make ${'test-seed-data '.repeat(N / 15)}`,
    'a package manager with many options': `pnpm ${'--filter web '.repeat(N / 13)}test`,
    'git checkout with many operands': `git checkout -b ${'x '.repeat(N / 2)}`,
    'many branch creations': 'git checkout -b x; '.repeat(N / 19),
    'rsync with many options': `rsync ${'--delete -a '.repeat(N / 12)}src/ dst/`,
    'cloud commands': 'gcloud compute instances list; aws s3 ls; az group list; '.repeat(N / 57),
    'a cloud command with many words': `gcloud ${'compute '.repeat(N / 8)}`,
    'script blocks without spaces': '{rm}'.repeat(N / 4),
    'opening braces': '{'.repeat(N),
    'hash literals': '@{'.repeat(N / 2),
    'a recursive listing piped through many filters': `Get-ChildItem -Recurse ${'| Where-Object x '.repeat(N / 17)}| Remove-Item`,
    'conditions': 'if ! while until '.repeat(N / 17),
  };
  const timed = (run) => {
    let best = Infinity;
    for (let attempt = 0; attempt < 3 && best >= 300; attempt += 1) {   // a collector pause is not a slow algorithm
      const t0 = performance.now();
      run();
      best = Math.min(best, performance.now() - t0);
    }
    return Math.round(best);
  };
  for (const [name, command] of Object.entries(shapes)) {
    assert.ok(command.length >= N * 0.98, `${name}: ${command.length}`);
    const posix = timed(() => { analyzeCommand(command, CWD); gateCheck('Bash', { command }, {}); });
    assert.ok(posix < 300, `${name}: ${posix} ms for ${command.length} characters`);
    const windows = timed(() => { analyzeCommand(command, 'C:\\work\\app', PS); gateCheck('PowerShell', { command }, {}); });
    assert.ok(windows < 300, `${name}, read as PowerShell: ${windows} ms for ${command.length} characters`);
  }
  assert.equal(gate(`${shapes['a long heredoc into a database client'].slice(0, -3)}drop table users;\nEOF`), 'drop-data');
  assert.equal(gate(`${shapes['a recursive listing piped through many filters']} -Force`, 'PowerShell'), 'recursive-delete');
  assert.equal(mut(`${shapes['redirections with targets']}echo x > /tmp/a`), true);
  assert.equal(mut(shapes['one command with many redirections']), false);
});
