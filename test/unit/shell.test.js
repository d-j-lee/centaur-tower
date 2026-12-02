import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck } from '../../src/core/gate.js';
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

test('commands are split on shell operators but never inside quotes', () => {
  assert.deepEqual(splitCommand('cd a && git commit -m "x && y; z" | cat').map((s) => [s.words[0], s.sep]), [['cd', '&&'], ['git', '|'], ['cat', '']]);
  assert.equal(splitCommand('git commit -m "x && y"')[0].raw, 'git commit -m "x && y"');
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
  };
  for (const [cmd, want] of Object.entries(hits)) assert.equal(gate(cmd), want, cmd);
});

test('gate: look-alikes and rebuildable directories pass', () => {
  for (const cmd of ['rm -rf node_modules', 'rm -rf dist build .cache', 'rm -rf /tmp/centaur-test-1', 'grep "DROP TABLE" schema.sql', 'git push origin main', 'git push -u origin feature', 'echo "git push --force"',
    'git commit -m "rm -rf everything"', 'git restore --staged src', 'git checkout main', 'rm file.txt', 'git stash', 'kubectl get pods', 'terraform plan', "cat > notes.md <<'EOF'\ngit push --force\nEOF"]) {
    assert.equal(gate(cmd), null, cmd);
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

test('gate: the verdict carries the full matching segment, not a clipped label', () => {
  const tail = 'x'.repeat(900);
  const v = gateCheck('Bash', { command: `echo ${tail} && git push -f origin main` }, {});
  assert.equal(v.segment, 'git push -f origin main');
});
