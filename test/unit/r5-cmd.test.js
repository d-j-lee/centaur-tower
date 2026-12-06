// Round-5 fixes for the command reader and the gate's rule book: the regressions an independent
// skeptic proved against round 4 (R1–R7), and the gaps round 4 reported as not done (N1–N5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck, GATE_RULE_IDS } from '../../src/core/gate.js';

const CWD = '/work/shop-api';
const PS = { shell: 'powershell' };
const mut = (cmd, opts) => analyzeCommand(cmd, CWD, opts).mutating;
const cat = (cmd, opts) => analyzeCommand(cmd, CWD, opts).category;
const away = (cmd, opts) => analyzeCommand(cmd, CWD, opts).elsewhere;
const gate = (command, tool = 'Bash') => gateCheck(tool, { command }, {})?.id ?? null;

// ── R1: make ────────────────────────────────────────────────────────────────────────────────────

test('R1 make: a call that only prints, asks or lists runs nothing, however its options are clustered', () => {
  for (const cmd of ['make -v', 'make --version', 'make -qp', 'make -pn', 'make -kn test', 'make -nk test', 'make -n test', 'make --dry-run test', 'make --just-print test', 'make -q test', 'make --question test',
    'make -p', 'make --print-data-base', 'make -h', 'make --help', 'make -sn', 'make -j8 -n test', 'make -C sub -n test', 'make -f ci.mk -q test', 'make test -n', 'make -kj8 -n test']) {
    assert.equal(cat(cmd), 'other', cmd);
  }
  // a value attached to an option is a value, not more option letters
  const still = { make: 'build', 'make -j8': 'build', 'make -j 8': 'build', 'make -j': 'build', 'make -k': 'build', 'make -s': 'build', 'make -B': 'build', 'make -C sub': 'build', 'make -Csub': 'build', 'make -f ci.mk': 'build', 'make -Oline': 'build',
    'make -j8 test': 'test', 'make -k test': 'test', 'make -C sub test': 'test', 'make -kj8 test': 'test', 'make -sk test': 'test', 'make test -k': 'test', 'make -fnightly.mk test': 'test', 'make -Cnative test': 'test', 'make -I inc -ks test': 'test',
    'make --directory=sub test': 'test', 'make --directory sub lint': 'lint', 'make --jobs 4 test': 'test' };
  for (const [cmd, want] of Object.entries(still)) assert.equal(cat(cmd), want, cmd);
});

// ── R2: node scripts ────────────────────────────────────────────────────────────────────────────

test('R2 a node script is a check only in a scripts, script or tools directory and only by the script-name rule', () => {
  for (const cmd of ['node src/types.js', 'node tsc.js', 'node types.mjs', 'node lint.js', 'node build.js', 'node dist/build.js', 'node scripts/build.config.js', 'node check.js', 'node e2e.js', 'node scripts/test-db-reset.js',
    'node scripts/diff-spec.mjs', 'node scripts/ci/test.js', 'node src/scripts.js', 'node scripts/test.ts', 'node scripts/test.spec.js', 'node scripts/testing.js', 'node scripts', 'node scripts/', 'node lib/test.js', 'node server.js']) {
    assert.equal(cat(cmd), 'other', cmd);
  }
  const still = { 'node scripts/check.js': 'test', 'node scripts/test.js e2e': 'test', 'node tools/lint.mjs': 'lint', 'node script/build.cjs': 'build', 'node ./scripts/test.js unit': 'test', 'node web/scripts/typecheck.js': 'typecheck',
    'node scripts/test-unit.js': 'test', 'node --no-warnings scripts/check.js': 'test', 'node --test': 'test', 'node --test test/': 'test', 'node node_modules/jest/bin/jest.js': 'test', 'node node_modules/typescript/bin/tsc --noEmit': 'typecheck',
    'timeout 600 node scripts/test.js unit': 'test' };
  for (const [cmd, want] of Object.entries(still)) assert.equal(cat(cmd), want, cmd);
  assert.equal(cat('node scripts\\test.js unit', PS), 'test');
});

// ── R3: gradle and maven ────────────────────────────────────────────────────────────────────────

test('R3 gradle and maven: only a positional word is a task or a goal, never the value of an option', () => {
  for (const cmd of ['./gradlew dependencies --configuration testRuntimeClasspath', 'gradle dependencies', 'gradle tasks', 'gradle tasks --all', 'gradle help', 'gradle help --task test', 'gradle projects', 'gradle properties', 'gradle wrapper',
    'gradle wrapper --gradle-version 8.5', './gradlew dependencyInsight --dependency test', './gradlew -P test dependencies', './gradlew -D test dependencies', './gradlew -p test dependencies', './gradlew dependencies -x test',
    './gradlew dependencies --exclude-task check', './gradlew bootRun --args test', 'mvn -P test dependency:tree', 'mvn -pl test dependency:tree', 'mvn -f test help:effective-pom',
    'mvn -D test dependency:tree', 'mvn -s verify dependency:tree', 'mvn dependency:tree']) {
    assert.equal(cat(cmd), 'other', cmd);
  }
  const still = { './gradlew test': 'test', 'gradle check': 'test', './gradlew :app:test': 'test', './gradlew build -x test': 'build', './gradlew test --tests com.shop.PayTest': 'test', './gradlew --tests PayTest test': 'test',
    './gradlew dependencies --configuration runtimeClasspath test': 'test', './gradlew --info --stacktrace test': 'test', './gradlew --no-daemon -q check': 'test', './gradlew -Penv=ci test': 'test', './gradlew -P env=ci test': 'test',
    './gradlew --console=plain test': 'test', './gradlew clean build': 'build', './gradlew testDebugUnitTest': 'test', 'gradle integrationTest': 'test', './gradlew assemble': 'build', './gradlew --tests PayTest': 'other',
    './gradlew publish --some-plugin-option check': 'test',   // round 6 (C6): an option nobody listed as taking a value takes none
    'mvn -q verify': 'test', 'mvn test -Dtest=Foo': 'test', 'mvn -P ci verify': 'test', 'mvn -pl api -am test': 'test', 'mvn -f api/pom.xml package': 'build', 'mvn verify -DskipTests': 'build', 'mvn verify -D skipTests': 'build',
    'mvn -B --no-transfer-progress verify': 'test', 'mvn -T 4 clean install': 'build' };
  for (const [cmd, want] of Object.entries(still)) assert.equal(cat(cmd), want, cmd);
});

// ── R4: a script named for rewriting the code ───────────────────────────────────────────────────

test('R4 a package script or make target named for fixing or formatting is a file change and never a check', () => {
  for (const cmd of ['npm run lint-fix', 'npm run lint.fix', 'npm run lint:fix', 'npm run lint_fix', 'npm run fix', 'npm run format', 'npm run fmt', 'npm run prettier', 'npm run codemod', 'npm run autofix', 'npm run lint:autofix', 'npm run fix:lint',
    'npm run test:fix', 'npm run build-fix', 'npm run-script format', 'pnpm run format', 'yarn run lint-fix', 'bun run fmt', 'yarn format', 'yarn lint:fix', 'pnpm lint:fix', 'yarn workspace web format', 'npm --prefix web run format',
    'pnpm --filter web run lint-fix', 'make fmt', 'make format', 'make lint-fix', 'make fix', 'make -C api format', 'make -j8 codemod']) {
    assert.deepEqual([cat(cmd), mut(cmd)], ['other', true], cmd);
  }
  assert.deepEqual([cat('make test fmt'), mut('make test fmt')], ['test', true], 'the other target still ran');
  assert.deepEqual([cat('npm test && npm run lint-fix'), mut('npm test && npm run lint-fix')], ['test', true]);
  // … unless the name says it only checks, or the word is part of another word
  for (const [cmd, want] of Object.entries({ 'npm run format:check': 'other', 'npm run lint:check': 'lint', 'npm run prettier-check': 'other', 'npm run fmt-check': 'other', 'npm run check:format': 'test', 'make fmt-check': 'other',
    'npm run lint': 'lint', 'npm run test': 'test', 'npm run prefix': 'other', 'npm run test:fixtures': 'test', 'npm run build:formats': 'build', 'yarn lint': 'lint', 'make lint': 'lint', 'make -n fmt': 'other', 'npm run': 'other', 'npm install': 'install' })) {
    assert.deepEqual([cat(cmd), mut(cmd)], [want, cmd === 'npm install'], cmd);
  }
  // what a lint script was before this round, it still is: a word that begins with lint and goes on to say fix makes it a rewrite …
  for (const cmd of ['npm run lint:fixall', 'npm run lint -- lint-fix', 'pnpm lint lint:fix']) assert.deepEqual([cat(cmd), mut(cmd)], ['other', true], cmd);
  // … and a name that holds fix without it being a word part is no fixer
  assert.deepEqual([cat('npm run lintfix'), mut('npm run lintfix')], ['other', false]);
  // the flag that makes a linter rewrite is read as before
  assert.deepEqual([cat('npm run lint -- --fix'), mut('npm run lint -- --fix')], ['other', true]);
});

// ── R5: "((" ────────────────────────────────────────────────────────────────────────────────────

test('R5 "((" is arithmetic only when it closes with "))" and reads as arithmetic; otherwise it is two groups whose redirections count', () => {
  for (const cmd of ['((cd pkg && npm test) > out.log 2>&1)', '((echo hi > out.txt); echo x)', '((npm test) || (echo fail > status.txt))', 'echo $((echo hi) > out.txt)', '( (echo hi > out.txt) )', '((ls; echo hi) > out.txt)',
    '((echo hi > out.txt))', 'x="$((echo hi) > out.txt)"', 'cat <<EOF\n$((echo hi) > out.txt)\nEOF', '(( n > 10 )) && echo many > report.txt', '((cat a.txt b.txt > all.txt))']) {
    assert.equal(mut(cmd), true, cmd);
  }
  for (const cmd of ['if (( count > 10 )); then echo big; fi', '(( count > 10 ))', '(( i++ ))', '(( a = b + 1 ))', '((x>y)) && echo y', 'echo $(( a > b ? a : b ))', 'x=$((1<<3))', '(( n >= 100 )) && echo many', 'x=$(( total >> 2 ))',
    'if (( $(wc -l < f) > 10 )); then echo big; fi', 'for (( i = 0; i < 10; i++ )); do echo $i; done', '(( ${#files[@]} > 0 )) && echo some', 'while (( tries > 0 )); do (( tries-- )); done', '(( (a + b) * c > 10 ))',
    '(( "$a" > 5 )) && echo y', '(( $(grep -c "foo(" f) > 0 )) && echo y', 'echo "$(( used * 100 / total > 90 ))"', '(( a > b )) ; (( c < d ))', '(( n -1 > 0 ))', '(( a / b > 2 ))']) {
    assert.equal(mut(cmd), false, cmd);
  }
  assert.deepEqual(splitCommand('((echo hi > out.txt); echo x)').map((s) => [s.argv, s.redirects]), [[['echo', 'hi'], [{ op: '>', target: 'out.txt' }]], [['echo', 'x'], []]]);
  assert.equal(cat('((cd pkg && npm test) > out.log 2>&1)'), 'test');
  assert.equal(gate('((git push --force); echo x)'), 'force-push');
  assert.equal(gate('(( n > 1 )) && rm -rf src'), 'recursive-delete');
});

// ── R6: code handed to an interpreter ───────────────────────────────────────────────────────────

test('R6 code handed to an interpreter is a file change when it CALLS something that writes — a word inside a string is nothing', () => {
  const writes = [
    // node: fs calls, on anything named fs, on what require gives, or destructured
    `node -e "require('fs').rm('a', ()=>{})"`, `node -e "require('fs').writeFileSync('src/a.js', 'x')"`, `node -e "fs.rmSync('dist', { recursive: true })"`, `node -e "require('node:fs').promises.rm('a')"`,
    `node -e "const { rm } = require('fs/promises'); rm('a')"`, `node --input-type=module -e "import { writeFile } from 'node:fs/promises'; await writeFile('a.txt', 'x')"`, `node -e "import('node:fs').then((fs) => fs.mkdirSync('out'))"`,
    `node -e "fs.createWriteStream('a').write('x')"`, `node -e "fs.renameSync('a', 'b')"`, `node -e "fs.rename('a', 'b', () => {})"`, `node -e "fs.copyFileSync('a', 'b')"`, `node -e "fs.cpSync('a', 'b', { recursive: true })"`, `node -e "fs.cp('a', 'b', () => {})"`,
    `node -e "fs.unlinkSync('a')"`, `node -e "fs.unlink('a', () => {})"`, `node -e "fs.truncateSync('a')"`, `node -e "fs.symlinkSync('a', 'b')"`, `node -e "fs.rmdirSync('a')"`, `node -e "fs.mkdir('out', () => {})"`, `node -e "fs.appendFile('log.txt', 'x', () => {})"`,
    `node -e "fsp.mkdir('out')"`, `node -e "const fd = fs.openSync('a.txt', 'w'); fs.writeSync(fd, 'x')"`, `node -p "fs.writeFileSync('a', 'x')"`,
    // python: open with a write mode, os, shutil, pathlib
    `python3 -c "open('src/a.py','w').write('x')"`, `python -c "open('a.txt', mode='a')"`, `python3 -c "import os; f = open(os.path.join(d, 'a.txt'), 'w')"`, `python -c "open('a.bin', 'wb')"`, `python -c "open('a.txt', 'r+')"`, `python -c "open('a.txt', 'x')"`,
    `python -c "import json; json.dump({}, open('a.json', 'w'))"`, `python -c "import os; os.remove('a')"`, `python -c "import os; os.unlink('a')"`, `python -c "import os; os.rename('a', 'b')"`, `python -c "import os; os.replace('a', 'b')"`,
    `python -c "import os; os.mkdir('d')"`, `python -c "import os; os.makedirs('d/e', exist_ok=True)"`, `python -c "import os; os.rmdir('d')"`, `python3 -c "import shutil; shutil.copy('a', 'b')"`, `python3 -c "import shutil; shutil.rmtree('build')"`,
    `python -c "import pathlib; pathlib.Path('a.txt').write_text('x')"`, `python -c "from pathlib import Path; Path('a').write_bytes(b'x')"`, `python -c "from pathlib import Path; Path('a').unlink()"`, `python -c "from pathlib import Path; Path('a').touch()"`,
    `python -c "from pathlib import Path; Path('d').mkdir(parents=True)"`, `python -c "from pathlib import Path; Path('a').rename('b')"`, `python -c "from pathlib import Path; p = Path('a'); p.unlink()"`, `python -c "from pathlib import Path; Path('a').open('w')"`,
    // perl: open with a writing mode, and the builtins that remove, move and create
    `perl -e 'open(F,">a"); print F 1'`, `perl -e 'open(my $f, ">", "a.txt"); print $f 1'`, `perl -e 'open(my $f, ">>", "log") or die; print $f "x"'`, `perl -e 'open F, ">a"; print F 1'`, `perl -e 'open(F, "+<", "a")'`,
    `perl -e 'unlink "a.txt"'`, `perl -e 'unlink($f)'`, `perl -e 'rename "a", "b"'`, `perl -e 'mkdir "out"'`, `perl -le 'unlink glob "*.tmp"'`, 'find . -name "*.tmp" | perl -lne unlink',
    // ruby
    `ruby -e 'File.write("a.txt", "x")'`, `ruby -e 'File.open("a.txt", "w") { |f| f.puts 1 }'`, `ruby -e 'File.open("log", "a") { |f| f.puts 1 }'`, `ruby -e 'File.delete("a")'`, `ruby -e 'File.rename("a", "b")'`,
    `ruby -e 'require "fileutils"; FileUtils.rm_rf("build")'`, `ruby -e 'FileUtils.mkdir_p "out"'`, `ruby -e 'File.write "a.txt", "x"'`,
  ];
  for (const cmd of writes) assert.equal(mut(cmd), true, cmd);
  const harmless = [
    `node -e "console.log('writeFile is a function')"`, `node -e "res.write('x')"`, `node -e "process.stdout.write('x')"`, `node -e "socket.write('x')"`, `node -e "console.log('fs.rmSync(dist) would delete it')"`,
    `node -e "console.log(require('fs').readFileSync('a', 'utf8'))"`, `node -e "console.log(fs.existsSync('a'))"`, `node -p "require('./package.json').version"`, `node -e "const rm = 1; console.log(rm)"`, `node -e "user.rename('bob')"`,
    `node -e "fs.openSync('a.txt', 'r')"`, "node -e 'console.log(`unlink(1) and rm(2)`)'", `node -e "const f = () => 1; console.log(f())"`, `node -e "fs.writeSync(1, 'to stdout')"`,
    `python -c "import sys; sys.stdout.write('x')"`, `python -c "print(open('a.txt').read())"`, `python -c "print(open('a.txt', 'r').read())"`, `python -c "print(open('a.txt', 'rb').read())"`, `python3 -c "print('os.remove(x) and shutil.rmtree(y)')"`,
    `python -c "import os; print(os.path.exists('a'))"`, `python -c "import os; print(os.listdir('.'))"`, `python -c "print('w'.replace('a', 'b'))"`, `python3 -c "import json; print(json.load(open('package.json'))['version'])"`,
    `python -c "df.rename(columns={})"`, `python -c "print('open(a, \\'w\\')')"`,
    `perl -e 'print "a > b\\n"'`, `perl -e 'open(F, "<a"); print <F>'`, `perl -e 'open(my $f, "<", "a.txt"); print <$f>'`, `perl -ne 'print if $. > 3' a.txt`, `perl -e 'print "unlink me"'`, `perl -e 'open(STDERR, ">&STDOUT"); print 1'`,
    `perl -e 'my %h = (rename => 1); print $h{rename}'`, `perl -ne 'print unless /mkdir/' f`, `perl -pe 's/unlink/remove/' f`,
    `ruby -e 'puts File.read("a.txt")'`, `ruby -e 'puts "File.write(a)"'`, `ruby -e 'File.open("a.txt") { |f| puts f.read }'`, `ruby -e 'File.open("a.txt", "r") { |f| puts f.read + "a" }'`, `ruby -e '$stdout.write("x")'`,
    'node scripts/build.js --write', 'python -m pytest -p no:cacheprovider',
  ];
  for (const cmd of harmless) assert.equal(mut(cmd), false, cmd);
});

// ── R7: awk ─────────────────────────────────────────────────────────────────────────────────────

test('R7 awk: where its own redirection writes is judged like a shell redirection', () => {
  for (const cmd of [`awk '{print "err" > "/dev/stderr"}' f`, `awk '{ print $1 >> "/tmp/out.txt" }' f`, `awk '{ print > "/dev/null" }' f`, `awk '{ printf "%s\\n", $1 > "/tmp/a/b.txt" }' f`, `awk '{ print "a > b" }' f`,
    `awk '$1 > 5 { print $2 }' in.txt`, `awk '{ if ($3 > 100) print }' in.txt`, `awk '{ print "x" > "/dev/stderr"; print $1 }' f`, `awk -F'>' '{ print $2 }' f`,
    `awk '{ print $1 | "sort -u" }' f`, `awk '{ print "err" | "cat 1>&2" }' f`, `awk '{ print | "sort > /tmp/sorted.txt" }' f`, `awk '{ print ($1 || $2) }' f`, `awk '{ print ($1 || $2) > "/dev/stderr" }' f`, `awk '{ print gensub(/a|b/, "x", "g") }' f`, `awk '/a|b/ { print $1 }' f`]) {
    assert.equal(mut(cmd), false, cmd);
  }
  for (const cmd of [`awk '{ print > "out.txt" }' f`, `awk '{ print $1 > "out.txt" }' in.txt`, `awk '{ print >> "log/" $1 ".txt" }' f`, `awk '{ print > FILENAME ".bak" }' f`, `awk '{ print > $2 }' f`, `awk -v out=x.txt '{ print > out }' f`,
    `awk '{ print > "/work/other/out.txt" }' f`, `awk '{ print "x" > "/dev/stderr"; print $1 > "out.txt" }' f`, 'gawk -i inplace 1 src/a.txt',
    `awk '{ print | "sort > out.txt" }' f`, `awk '{ print | "tee out.txt" }' f`, `awk '{ print gensub(/a|b/, "x", "g") > "out.txt" }' f`, `awk '{ print ($1 || $2) > "out.txt" }' f`, `awk '{ print $1 | "sort -u" }' f > names.txt`]) {
    assert.equal(mut(cmd), true, cmd);
  }
});

// ── N1: a command carried to another host, container or user ────────────────────────────────────

test('N1 gate: the command line a carrier runs somewhere else is read by every rule', () => {
  const hits = {
    'recursive-delete': ['ssh prod "rm -rf /srv/app"', 'ssh prod rm -rf /srv/app', "ssh -i key.pem -p 2222 deploy@prod 'cd /srv && rm -rf app'", 'ssh -tt prod sudo rm -rf /srv/app', 'ssh -o StrictHostKeyChecking=no prod "rm -rf /srv/app"',
      'ssh -p2222 prod rm -rf /srv', 'ssh prod -t "rm -rf /srv/app"', 'docker exec -it app rm -rf /data', 'docker exec -u root -w /srv app rm -rf data', 'docker exec app sh -c "rm -rf /data"', 'docker -H tcp://x exec app rm -rf /data',
      'podman exec app rm -rf /data', 'docker compose exec web rm -rf /app/src', 'docker compose -f prod.yml exec -T web rm -rf /app/src', 'docker compose run --rm web rm -rf /app/src', 'docker-compose exec web rm -rf /app/src',
      'docker-compose -f prod.yml run --rm -e A=1 web rm -rf /app/src', 'kubectl exec pod -- rm -rf /data', 'kubectl -n prod exec -it pod -c app -- rm -rf /data', 'kubectl exec deploy/api -- sh -c "rm -rf /data"', 'su -c "rm -rf /srv/app"',
      "su - deploy -c 'rm -rf /srv/app'", 'sudo su -c "rm -rf /srv/app"', 'su -lc "rm -rf /srv/app" deploy', 'wsl rm -rf /mnt/c/work', 'wsl bash -c "rm -rf ~/project"', 'wsl "cd /mnt/c/work && rm -rf src"', 'wsl -d Ubuntu -- rm -rf /mnt/c/work', 'wsl -e rm -rf /mnt/c/work', 'wsl.exe --exec rm -rf /home/u/x',
      'ssh a ssh b rm -rf /srv', 'ssh host docker exec app rm -rf /data', 'cd deploy && ssh prod "rm -rf /srv/app"', "docker exec app find /data -name '*.log' -delete"],
    'force-push': ['kubectl exec pod -- git push -f', 'ssh build "cd repo && git push --force"', 'docker exec ci git push -f origin main', 'docker exec ci git push "--force"'],
    'discard-changes': ['ssh host "git reset --hard"', 'docker exec app git clean -fdx'],
    'infra-destroy': ['ssh prod terraform destroy', 'ssh host kubectl delete ns prod', 'docker exec tools gcloud compute instances delete x'],
    publish: ['docker exec app npm publish'],
    'drop-data': ['ssh db "psql -c \'DROP TABLE x\'"', 'wsl psql -c "DROP TABLE x"'],
  };
  for (const [want, commands] of Object.entries(hits)) for (const cmd of commands) assert.equal(gate(cmd), want, cmd);
  assert.equal(gate('wsl rm -rf /mnt/c/work', 'PowerShell'), 'recursive-delete');
  assert.equal(gate('ssh prod "rm -rf /srv/app"', 'PowerShell'), 'recursive-delete');
  const v = gateCheck('Bash', { command: 'cd deploy && ssh prod "rm -rf /srv/app"' }, {});
  assert.deepEqual([v.id, v.segment], ['recursive-delete', 'ssh prod "rm -rf /srv/app"'], 'the verdict shows the carrier with what it carries');
  assert.equal(gateCheck('Bash', { command: 'ssh prod "rm -rf /srv/app"' }, { disable: ['recursive-delete'] }), null, 'a rule switched off is off for carried commands too');
});

test('N1 gate: harmless carried commands, and carriers that carry nothing, pass', () => {
  for (const cmd of ['ssh host ls', 'ssh host "git status"', 'docker exec app npm test', 'docker exec app rm -rf node_modules', 'kubectl exec pod -- cat /etc/hosts', 'docker run --rm img echo hi', 'ssh -i key.pem host', 'ssh host',
    'ssh -p 22 host uptime', "ssh host 'echo \"rm -rf /\"'", 'docker exec -it app bash', 'docker compose exec web npm test', 'docker compose up -d', 'docker compose run --rm web npm test', 'docker-compose logs -f web', 'kubectl exec pod -- ls /data',
    'kubectl exec -it pod -- sh', 'kubectl get pods', 'su - deploy', 'su -c "ls /srv"', 'wsl ls -la', 'wsl --shutdown', 'wsl -l -v', 'wsl', 'ssh host "rm -rf /tmp/build-cache"', 'docker exec app git push origin main', 'ssh -L 8080:localhost:80 host -N',
    'docker exec app rm /data/file.txt', 'docker exec', 'docker exec app', 'kubectl exec', 'ssh', 'su', 'ssh host git commit -m "rm -rf everything"', 'docker exec -e MSG="git push --force" app env']) {
    assert.equal(gate(cmd), null, cmd);
  }
  assert.equal(gate('wsl ls -la', 'PowerShell'), null);
  // the evidence side stays as it was: what runs somewhere else proves nothing about this checkout and changes none of its files
  for (const cmd of ['ssh ci npm test', 'docker exec app npm test', 'kubectl exec pod -- npm test', 'wsl npm test']) assert.equal(cat(cmd), 'other', cmd);
  assert.equal(mut('docker exec -it app rm -rf /data'), false);
});

// ── N2: SQL piped out of a group or a loop ──────────────────────────────────────────────────────

test('N2 gate: the commands of a group or loop piped into a database client are read', () => {
  for (const cmd of ['{ echo "BEGIN;"; echo "DROP TABLE x;"; } | psql', 'for t in a b; do echo "DROP TABLE $t;"; done | psql', '( echo "DROP TABLE x;"; echo "COMMIT;" ) | psql mydb',
    'while read t; do echo "TRUNCATE TABLE $t;"; done < tables.txt | mysql -u root', '{ echo "BEGIN;"; echo "DROP TABLE x;"; } 2>&1 | psql', 'for t in a b; do if true; then echo "DROP TABLE $t;"; fi; done | psql', '{ echo "DROP TABLE x;"; } | docker exec -i db psql',
    '{ cat <<EOF\nDROP TABLE users;\nEOF\n} | psql', 'for a in x y; do for b in 1 2; do echo "DROP TABLE $a$b;"; done; done | psql', '{ echo "BEGIN;"; { echo "DROP TABLE x;"; }; echo "COMMIT;"; } | psql',
    '{ echo "DROP TABLE x;"; echo "COMMIT;"; } | psql', 'x=$({ echo "DROP TABLE x;"; echo "COMMIT;"; } | psql)', `{ echo "DROP TABLE x;"; ${'echo "select 1;"; '.repeat(31)}} | psql`]) {
    assert.equal(gate(cmd), 'drop-data', cmd);
  }
  assert.equal(gateCheck('Bash', { command: '{ echo "BEGIN;"; echo "DROP TABLE x;"; } | psql' }, {}).segment, 'psql');
  for (const cmd of ['{ echo "select 1"; } | psql', 'for t in a b; do echo "select count(*) from $t;"; done | psql', 'echo "DROP TABLE x" > notes.txt; { echo "select 1"; } | psql',
    'echo "DROP TABLE x"; for t in a; do echo "select 1;"; done | psql', '{ echo "DROP TABLE x;"; }; psql -c "select 1"', '{ echo "DROP TABLE x;"; } | grep TABLE', '{ echo "DROP TABLE x;"; } | tee notes.txt && psql -c "select 1"',
    '{ echo "DROP TABLE x;"; } && psql -c "select 1"', '( echo "DROP TABLE x;" ) > notes.txt; echo "select 1" | psql',
    `{ echo "DROP TABLE x;"; ${'echo "select 1;"; '.repeat(32)}} | psql`]) {
    assert.equal(gate(cmd), null, cmd);
  }
});

// ── N3: cloud CLIs — an option before the action, and asking for help ───────────────────────────

test('N3 gate: a cloud delete is caught with a global option before its action words', () => {
  const hits = {
    'infra-destroy': ['aws ec2 --region us-east-1 terminate-instances --instance-ids i-1', 'aws --profile p ec2 delete-volume --volume-id v', 'aws ec2 --profile p delete-volume --volume-id v', 'aws ec2 --no-paginate --output json delete-volume --volume-id v',
      'gcloud compute --project p instances delete x', 'gcloud compute instances --quiet delete x', 'gcloud --project p compute --quiet instances delete x', 'gcloud compute instances --format=json delete x',
      'az vm --subscription s delete -n x', 'az --subscription s vm delete -n x', 'az vm --verbose delete -n x', 'az group --output json delete -n x', 'gcloud compute instances delete "my vm"', 'gcloud compute instances delete help-desk'],
    'recursive-delete': ['aws s3 --profile prod rm s3://b --recursive', 'aws s3 --region us-east-1 rb s3://b', 'aws s3 --endpoint-url http://minio:9000 sync . s3://b --delete'],
  };
  for (const [want, commands] of Object.entries(hits)) for (const cmd of commands) assert.equal(gate(cmd), want, cmd);
  // a redirection written right behind the action is no part of the word
  for (const cmd of ['gcloud compute instances delete>log x', 'az group delete>out.txt -n x', 'gcloud compute instances delete&>log x']) assert.equal(gate(cmd), 'infra-destroy', cmd);
});

test('N3 gate: asking for help deletes nothing, and what follows a reading verb is not an action', () => {   // round 6 (C5): told by position, not by quoting
  for (const cmd of ['gcloud compute instances delete --help', 'gcloud compute instances delete x --help', 'az group delete --help', 'aws ec2 delete-volume help', 'aws ec2 terminate-instances help', 'mkfs.ext4 --help',
    'helm delete --help', 'helm uninstall api --help', 'kubectl delete --help', 'kubectl delete pod x --help', 'terraform destroy -help', 'terraform destroy --help', 'pulumi destroy --help', 'gcloud logging read "delete"',
    "gcloud logging read 'delete' --limit 5", 'az vm show -g rg -n delete-me', 'gcloud compute instances list --filter="name~delete"', 'aws ec2 --region us-east-1 describe-instances', 'aws s3 --profile prod ls', 'aws s3 --profile prod rm s3://b/key']) {
    assert.equal(gate(cmd), null, cmd);
  }
  for (const [cmd, want] of Object.entries({ 'kubectl delete ns prod': 'infra-destroy', 'helm delete api': 'infra-destroy', 'terraform destroy': 'infra-destroy', 'mkfs.ext4 /dev/sda1': 'recursive-delete',
    'aws ec2 delete-volume --volume-id help': 'infra-destroy', 'kubectl delete pod help': 'infra-destroy', 'mkfs.fat -h 2048 /dev/sdb1': 'recursive-delete', 'kubectl delete pod -h': 'infra-destroy', 'gcloud compute instances delete x': 'infra-destroy', 'az group delete -n x': 'infra-destroy' })) {
    assert.equal(gate(cmd), want, cmd);
  }
});

// ── N4: where a command writes, when the same line says so ──────────────────────────────────────

test('N4a an assignment with a literal value earlier on the line is substituted in a target or operand', () => {
  for (const cmd of ['S=/tmp/x; npm test > $S/out.log', 'OUT="/tmp/a b/log.txt"; cmd > "$OUT"', 'export LOG=/tmp/l; cmd 2> $LOG', 'S=/tmp/x; npm test > ${S}/out.log', 'A=/tmp/x; B=$A/logs; cmd > $B/out.log', 'S=/tmp/x\nnpm test > $S/out.log',
    'S=/tmp/x; rm -rf $S/cache', 'S=/tmp/x; sed -i s/a/b/ $S/a.js', 'S=/tmp/x; npm test | tee $S/log', 'S=/tmp/x; cp a.js $S/', 'S=/tmp/x && mkdir -p $S && npm test > $S/out.log 2>&1', 'S=/tmp/x; (npm test > $S/out.log)',
    'export A=/tmp/a B=/tmp/b; cmd > $A/x 2> $B/y', 'S=/tmp/x; echo "$(date)" > "$S/stamp"', 'readonly S=/tmp/x; cmd > $S/out.log', 'S=/tmp/x; export S; cmd > $S/out.log', 'eval "S=/tmp/x"; cmd > $S/out.log',
    'S=/tmp/x; if [ -f a ]; then cmd > $S/out.log; fi', 'S=/tmp/x; for f in a b; do cmd $f > $S/$f.log; done', 'for i in 1 2; do (S=/tmp/x; cmd > $S/out.log); done', 'S=/tmp/x; echo x > $S/sub/../out.log']) {
    assert.equal(mut(cmd), false, cmd);
  }
  for (const cmd of ['S=src; echo x > $S/a.js', 'S=/work/other; echo x > $S/a.js', 'S=/tmp/x cmd > $S/out.log', 'S=/tmp/x; S=$(pwd); cmd > $S/out.log', 'S=/tmp/x; (S=src; echo x > $S/a.js)', '(S=/tmp/x); cmd > $S/out.log',
    'S=/tmp/x; for S in a b; do echo x > $S/f; done', 'S=/tmp/x; read S; echo x > $S/f', 'S=/tmp/x; S+=/../../work; echo x > $S/f', 'S=$HOME/x; echo x > $S/f', 'echo x > $S/f; S=/tmp/x',
    'S=/tmp/x; unset S; echo x > $S/f', 'S=/tmp/x; declare S=src; echo x > $S/a.js', 'S=/tmp/x; local S; echo x > $S/f', 'S=/tmp/x; eval "S=src"; echo x > $S/a.js', 'if [ -n "$CI" ]; then S=/tmp/x; fi; echo x > $S/f',
    'S=src; if [ -n "$CI" ]; then S=/tmp/x; fi; echo x > $S/a.js', 'for i in 1 2; do S=/tmp/x; done; echo x > $S/f', 'S=/tmp/x/../..; echo x > $S/work/shop-api/a.js', 'S=/tmp/x; echo x > $S/../../work/shop-api/a.js',
    "S=/tmp/x; echo x > '$S/a.txt'", 'S=/tmp/x; echo x > \\$S/a.txt', 'T=src || T=/tmp/y; echo x > $T/f', 'S=/tmp/x; true || S=src; echo x > $S/a.js']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(cat('S=/tmp/x; npm test > $S/out.log'), 'test');
});

test('N4b the temp directory variables and mktemp are scratch by definition', () => {
  for (const cmd of ['cmd > $TMPDIR/x.log', 'cmd > $TMP/x', 'cmd > $TEMP/x', 'cmd > $RUNNER_TEMP/x', 'cmd > ${TMPDIR:-/tmp}/x.log', 'cmd > "${TMPDIR}/x"', 'cmd > "$(mktemp)"', 'cmd > "$(mktemp -d)/x"', 'T=$(mktemp); cmd > "$T"',
    'T="$(mktemp -d)"; cmd > "$T/out.log"; rm -rf "$T"', 'LOG=$(mktemp /tmp/log.XXXXXX); npm test > "$LOG" 2>&1', 'T=`mktemp`; cmd > $T', 'T=$(mktemp -t build.XXXX); cmd > $T', 'D=$TMPDIR/run; mkdir -p $D; cmd > $D/out.log', 'rm -rf $TMPDIR/cache',
    'npm test 2>&1 | tee $TMPDIR/test.log']) {
    assert.equal(mut(cmd), false, cmd);
  }
  for (const cmd of ['TMPDIR=build; cmd > $TMPDIR/x', 'cmd > ${TMPDIR:-.}/x', 'T=$(mktemp -p .); cmd > "$T"', 'T=$(mktemp ./tmp.XXXX); cmd > $T', 'T=$(mktemp --tmpdir=build); cmd > $T', 'cmd > "$(mktemp -p src)"', 'cmd > "$(echo out.txt)"',
    'T=$(mktemp); T=out.txt; cmd > $T', "cmd > '$TMPDIR/x'", "cmd > '$(mktemp)'", 'TMPDIR=build; T=$(mktemp); cmd > $T', 'export TMPDIR=/work/shop-api/tmp; cmd > "$(mktemp)"', 'TMPDIR=$PWD/tmp; cmd > "$(mktemp -t log.XXXX)"']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(mut('TMPDIR=/tmp/mine; cmd > "$(mktemp)"'), false, 'mktemp makes its file where the line set TMPDIR');
});

test('N4c after a cd at the top level of the line, relative targets and operands are read from that directory', () => {
  for (const cmd of ['cd /tmp/x && echo hi > out.txt', 'cd /tmp/x; echo hi > out.txt', 'cd /tmp/x\necho hi > out.txt', 'cd /tmp/x && rm -rf build && touch a b', 'cd /tmp/x && sed -i s/a/b/ a.js', 'cd /tmp && cd x && echo hi > out.txt',
    'cd /tmp/x/y && cd .. && echo hi > f', '(cd /tmp/x && echo hi > out.txt)', 'D=/tmp/x; cd "$D" && echo hi > out.txt', 'cd "$(mktemp -d)" && echo hi > out.txt', 'cd $TMPDIR/run && echo hi > out.txt', 'cd -- /tmp/x && echo hi > out.txt',
    'cd /tmp/x && npm test > out.log 2>&1', 'cd /tmp/x && { echo a; echo b; } > out.txt', "cd /tmp/x && find . -name '*.log' -delete", 'cd /tmp/x && npm test | tee test.log', 'bash -c "cd /tmp/x && echo hi > out.txt"',
    'cd .claude && echo x > notes.md', 'cd /tmp/x && echo hi > ./sub/../out.txt', 'cat a.txt | (cd /tmp/x && cat > out.txt)', 'eval "cd /tmp/x"; echo hi > out.txt', 'cd /tmp/x; { cd sub; echo hi > out.txt; }',
    'builtin cd /tmp/x && echo hi > out.txt', 'cd / && echo hi > tmp/x.txt', 'mkdir -p /tmp/x && cd /tmp/x && echo hi > out.txt']) {
    assert.equal(mut(cmd), false, cmd);
  }
  for (const cmd of ['cd ../other && echo hi > a.js', 'cd packages/api && echo hi > a.js', 'cd /tmp/x && echo hi > /work/shop-api/a.js', 'cd /tmp/x && echo hi > ../../work/shop-api/a.js', '(cd /tmp/x && echo hi > out.txt); echo hi > b.txt',
    '(cd /tmp/x); echo hi > out.txt', 'cd - && echo hi > out.txt', 'cd "$DIR" && echo hi > out.txt', 'cd /tmp/x && cd - && echo hi > out.txt', 'cd /tmp/x && cd "$OLDPWD" && echo hi > out.txt', 'cd /tmp/x || exit 1; echo hi > out.txt',
    'if [ -d /tmp/x ]; then cd /tmp/x; fi; echo hi > out.txt', 'cd /tmp/x | cat; echo hi > out.txt', 'echo "$(cd /tmp/x && pwd)" > out.txt', 'cd /tmp/x && pushd /work/shop-api && echo hi > a.js', 'cd /tmp/x & echo hi > out.txt',
    'cd /tmp/x && cd /work/shop-api && echo hi > a.js', 'cd /tmp/x && echo hi > ~/notes.txt', 'echo hi > out.txt && cd /tmp/x', 'for d in /tmp/a /tmp/b; do cd $d; echo hi > out.txt; done', 'cd /tmp/x && cd ~ && echo hi > a.js',
    'echo /tmp/x | cd /tmp/x; echo hi > out.txt', 'cd /tmp/x && eval "cd /work/shop-api" && echo hi > a.js', 'cd /tmp/x && bash -c "cd /work/shop-api && echo hi > a.js"', 'cd /tmp/x && { cd /work/shop-api; } && echo hi > a.js',
    'sudo cd /tmp/x && echo hi > out.txt', 'true || cd /tmp/x; echo hi > out.txt', "cd '$TMPDIR/x' && echo hi > out.txt", 'cd /tmp/x && sudo cd /work/shop-api; echo hi > a.js', 'cd /tmp/x extra; echo hi > out.txt']) {
    assert.equal(mut(cmd), true, cmd);
  }
  assert.equal(analyzeCommand('cd C:\\Users\\me\\AppData\\Local\\Temp\\x; echo hi > out.txt', 'C:\\work\\app', PS).mutating, false);
  assert.equal(analyzeCommand('cd C:\\work\\other; echo hi > out.txt', 'C:\\work\\app', PS).mutating, true);
  assert.equal(analyzeCommand('cd /tmp/proj/sub && echo hi > a.js', '/tmp/proj').mutating, true, 'a project that lives in a temp directory is still a project');
  assert.equal(analyzeCommand('cd /tmp/other && echo hi > a.js', '/tmp/proj').mutating, false);
  assert.equal(analyzeCommand('cd /tmp/x && echo hi > out.txt').mutating, false, 'an absolute cd needs no session directory');
});

test('N4 an assignment or a cd that may not have run tells nothing about what follows its chain', () => {
  for (const cmd of ['false && cd /tmp/x; echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x; echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x\necho hi > out.txt', 'S=src; test -n "$CI" && S=/tmp/x; echo x > $S/a.js',
    'test -n "$CI" && export S=/tmp/x; echo x > $S/a.js', 'test -d /tmp/x && cd /tmp/x && true || echo hi > out.txt', '(true) || cd /tmp/x; echo hi > out.txt', '(true) || S=/tmp/x; echo hi > $S/out.txt',
    'true || cd "$(mktemp -d)"; echo hi > out.txt', 'true || S="$(mktemp -d)"; echo hi > $S/out.txt', 'echo a | cd "$(mktemp -d)"; echo hi > out.txt', 'false && { cd /tmp/x; }; echo hi > out.txt', 'true || { S=/tmp/x; }; echo hi > $S/out.txt',
    'false && eval "cd /tmp/x"; echo hi > out.txt', 'true || eval "S=/tmp/x"; echo hi > $S/out.txt', 'test -d /tmp/x && cd /tmp/x && { echo a > one.txt; echo b > two.txt; }', 'false && { true; cd /tmp/x; }; echo hi > out.txt',
    'false && { true; S=/tmp/x; }; echo hi > $S/out.txt', 'echo a | S=/tmp/x; echo hi > $S/out.txt', 'S=/tmp/x & echo hi > $S/out.txt', 'S=src; S=/tmp/x | cat; echo hi > $S/a.js', 'false && cd /tmp/x; echo "$(echo hi > out.txt)"',
    'test -d /tmp/x &&\n  cd /tmp/x\necho hi > out.txt', 'true ||\n  cd /tmp/x\necho hi > out.txt', 'W=$(pwd) && S=/tmp/x && for f in a b; do echo $f; done; echo hi > $S/out.txt', 'test -d /tmp/x && cd /tmp/x && if [ -f a ]; then echo a; fi; echo hi > out.txt']) {
    assert.equal(mut(cmd), true, cmd);
  }
  // while the chain goes on, what it set holds: the command after `&&` runs only if the one before it did
  for (const cmd of ['mkdir -p /tmp/x && cd /tmp/x && echo hi > out.txt && echo ho > b.txt', 'test -n "$CI" && S=/tmp/x && cmd > $S/out.log', 'mkdir -p /tmp/x && cd /tmp/x && npm test 2>&1 | tee test.log', 'mkdir -p /tmp/x && cd /tmp/x && echo "$(date)" > stamp.txt',
    'W=$(pwd) && S=/tmp/x && for f in a b; do sed "s#x#$W#" $f > $S/$f; done', 'test -n "$CI" && cd /tmp/x && if [ -f a ]; then echo hi > out.txt; fi && echo ho > b.txt',
    'mkdir -p /tmp/x &&\n  cd /tmp/x &&\n  echo hi > out.txt', 'test -d /tmp/x && cd /tmp/x; cd /tmp/y; echo hi > out.txt', 'test -n "$CI" && S=src; S=/tmp/x; echo hi > $S/out.txt', 'cd /tmp/x && { echo a > one.txt; echo b > two.txt; }; echo c > three.txt']) {
    assert.equal(mut(cmd), false, cmd);
  }
  assert.equal(away('test -d /tmp/r && cd /tmp/r && npm test'), true);
  assert.equal(away('test -d /tmp/r && cd /tmp/r; npm test'), false, 'unknown is not outside');
});

test('N4d a target through any other variable stays a project change, whatever the variable is called', () => {
  for (const cmd of ['cmd > $OTHER/x.log', 'cmd > "$LOGFILE"', 'cmd > $tmpdir/x', 'cmd > $TMP_DIR/x', 'cmd > $SCRATCH/x', 'cmd > $TMPFILE', 'rm -rf "$BUILD_DIR"', 'cmd > ${OUT:-/tmp/x}', 'cmd > $HOME/x.log', 'cmd > "$(pwd)/x.log"', 'tee "$tmp"']) {
    assert.equal(mut(cmd), true, cmd);
  }
});

test('N4 analyzeCommand says whether the check ran in a directory known to be outside the session', () => {
  for (const cmd of ['cd /tmp/review/base && npm test', 'make -C ../other test', 'cd .. && npm test', '(cd /tmp/review/base && npm test)', 'npm --prefix /tmp/review/base test', 'npm --prefix=/tmp/review/base test', 'pnpm -C ../other test',
    'pnpm --dir /srv/x test', 'yarn --cwd ../other test', 'git -C /work/other status', 'cargo test --manifest-path ../other/Cargo.toml', 'pytest --rootdir /tmp/review/base', 'python -m pytest --rootdir=/tmp/x', 'cd /tmp/review/base; npm test',
    'cd /tmp/review && cd base && npm run lint', 'D=/tmp/review/base; cd $D && npm test', 'cd /tmp/review/base && make -C . test', 'timeout 600 npm --prefix /tmp/x test', 'cd "$(mktemp -d)" && npm test', 'make -C/work/other test',
    'make --directory=../other test', 'cd /tmp/review/base && npm test 2>&1 | tail -5', 'cd "$DIR" && make -C /tmp/y test', 'cd /work/shop-api-2 && npm test', 'bash -c "true"; cd /tmp/x && npx tsc --noEmit',
    'make -C /tmp/x -C sub test', 'git -C /tmp/x -C sub status']) {
    assert.equal(away(cmd), true, cmd);
  }
  for (const cmd of ['npm test', 'npm --prefix web test', 'cd packages/api && npm test', 'cd /work/shop-api && npm test', 'cd /work/shop-api/web && npm test', 'cd "$DIR" && npm test', 'cd - && npm test', 'make -C api test', 'pnpm -C web test',
    'pnpm --dir web test', 'yarn --cwd web test', 'git -C . status', 'cargo test --manifest-path crates/a/Cargo.toml', 'pytest --rootdir tests', '(cd /tmp/review/base && true); npm test', 'cd ~/proj && npm test', 'ls', 'cd /tmp/x && ls',
    'cd /tmp/review/base && npm --prefix /work/shop-api test', 'git commit -C HEAD', 'cd /tmp/x || exit 1; npm test', 'cd /tmp/x && cd - && npm test', 'cd "$DIR" && make -C sub test', 'npm test -- --prefix /tmp/x', 'cd /tmp/x & npm test',
    'echo "$(cd /tmp/x && pwd)"; npm test', 'cd packages/api && cd ../.. && npm test', 'npm test && cd /tmp/x']) {
    assert.equal(away(cmd), false, cmd);
  }
  assert.equal(analyzeCommand('cd /tmp/x && npm test').elsewhere, false, 'without a session directory nothing is known to be outside it');
  assert.equal(analyzeCommand('cd /tmp/proj/web && npm test', '/tmp/proj').elsewhere, false);
  assert.equal(analyzeCommand('cd /tmp/other && npm test', '/tmp/proj').elsewhere, true);
  assert.equal(analyzeCommand('cd C:\\work\\other; npm test', 'C:\\work\\app', PS).elsewhere, true);
  assert.equal(analyzeCommand('cd C:\\work\\app\\web; npm test', 'C:\\work\\app', PS).elsewhere, false);
  assert.equal(analyzeCommand('cd /c/work/app/web && npm test', 'C:\\work\\app').elsewhere, false);
  assert.deepEqual(Object.keys(analyzeCommand('npm test', CWD)).sort(), ['category', 'elsewhere', 'line', 'masked', 'mutating', 'outbound', 'segments']);
  assert.deepEqual(analyzeCommand('', CWD), { category: 'other', masked: false, mutating: false, elsewhere: false, segments: [], line: null, outbound: [] });
});

// ── N5: script-name variants ────────────────────────────────────────────────────────────────────

test('N5 a coverage run is a test run and a build for an environment is a build', () => {
  const cases = { 'npm run test-coverage': 'test', 'npm run test-cov': 'test', 'npm run test:coverage': 'test', 'yarn test-coverage': 'test', 'make test-coverage': 'test', 'npm run build-prod': 'build', 'npm run build-production': 'build',
    'npm run build-dev': 'build', 'npm run build-release': 'build', 'pnpm build-prod': 'build',
    'npm run test-watch': 'other', 'npm run build-storybook': 'other', 'npm run lint-coverage': 'other', 'npm run test-prod': 'other', 'npm run build-coverage': 'other', 'npm run check-updates': 'other', 'npm run test-seed-data': 'other' };
  for (const [cmd, want] of Object.entries(cases)) assert.equal(cat(cmd), want, cmd);
});

// ── the interfaces and the time it takes ────────────────────────────────────────────────────────

test('the rule ids are the same nine, and a segment keeps the fields it had', () => {
  assert.deepEqual(GATE_RULE_IDS, ['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'terminal-input', 'mcp-destructive']);
  for (const seg of splitCommand('S=/tmp/x; cd /tmp && { echo a; echo b; } | cat > $S/out.txt')) {
    for (const key of ['argv', 'cond', 'heredoc', 'raw', 'redirects', 'sep', 'stdin', 'sub', 'text', 'words']) assert.ok(key in seg, key);
  }
});

test('the new readings stay linear at 200,000 characters, whatever the shape', () => {
  const shapesAt = (N) => ({
    'nested groups that are not arithmetic': '((echo hi > out.txt); echo x); '.repeat(N / 31),
    'arithmetic full of substitutions': '(( $(wc -l < f) > 10 )); '.repeat(N / 25),
    'double parentheses that never close': '(( a > b '.repeat(N / 9),
    'one arithmetic expression with many terms': `(( ${'a + '.repeat(N / 4)}1 ))`,
    'arithmetic inside arithmetic': `${'(( 1 + '.repeat(N / 11)}${' )) '.repeat(N / 11)}`,
    'many assignments': Array.from({ length: N / 20 }, (_, k) => `V${k}=/tmp/dir${k}; `).join(''),
    'many assignments, each used by a subshell': Array.from({ length: N / 34 }, (_, k) => `V${k}=/tmp/d; (echo x > $V${k}/out); `).join(''),
    'a chain of assignments, each longer than the last': `V0=/tmp; ${Array.from({ length: N / 16 }, (_, k) => `V${k + 1}=$V${k}/x; `).join('')}`,
    'assignments that double': `A=/tmp/aaaaaaaaaaaaaaaa; ${'A=$A$A$A$A; '.repeat(N / 12)}`,
    'many directory changes': 'cd /tmp/x && cd .. && '.repeat(N / 22),
    'assignments and directory changes that hold for their chain only': 'test -d /tmp/x && S=/tmp/x && cd $S; echo x > $S/out; '.repeat(N / 54),
    'one long chain of assignments': `true && ${'S=/tmp/x && '.repeat(N / 11)}echo x > $S/out`,
    'groups that may not run': 'true && { cd /tmp/x; S=/tmp/y; }; '.repeat(N / 34),
    'a deep relative walk': `cd /tmp/x && ${'cd a/b/../c && '.repeat(N / 15)}echo hi > out.txt`,
    'targets through variables': `S=/tmp/x; ${'echo x > $S/a$TMPDIR${S}; '.repeat(N / 25)}`,
    'one target with many variables': `S=/tmp/x; echo x > ${'$S/'.repeat(N / 3)}`,
    'substitutions that look like mktemp': 'cmd > "$(mktemp -d)/x"; '.repeat(N / 24),
    'groups piped into a database client': '{ echo "select 1"; echo "select 2"; } | psql; '.repeat(N / 46),
    'loops piped into a database client': 'for t in a b; do echo "select 1"; done | psql; '.repeat(N / 47),
    'one long loop piped into a database client': `for t in a b; do ${'echo "select 1"; '.repeat(N / 17)}done | psql`,
    'loop ends without loops': 'done | psql; '.repeat(N / 13),
    'carried commands': 'ssh host ls -la; docker exec app npm test; kubectl exec pod -- cat x; '.repeat(N / 68),
    'a carrier inside a carrier inside a carrier': `${'ssh host '.repeat(N / 9)}ls`,
    'a carried command with many words': `ssh host ${'ls '.repeat(N / 3)}`,
    'a container command with many quoted words': `docker exec app sh -c ${'"a b" '.repeat(N / 6)}`,
    'a cloud command with many options': `aws ec2 ${'--region us-east-1 '.repeat(N / 19)}describe-instances`,
    'a cloud command with many flags': `gcloud compute ${'--quiet '.repeat(N / 8)}instances list`,
    'code full of strings': `node -e "${"console.log('writeFile'); ".repeat(N / 26)}"`,
    'code full of opens that read': `python3 -c "${"open(os.path.join(a, 'b'), 'r'); ".repeat(N / 33)}"`,
    'perl opens without an end': `perl -e '${'open F '.repeat(N / 7)}'`,
    'code full of quote characters': `ruby -e '${'"\\" '.repeat(N / 4)}'`,
    'an awk program full of prints': `awk '${'{ print $1 > "/dev/stderr" } '.repeat(N / 29)}' f`,
    'an awk program full of comparisons': `awk '${'$1 > 5 { print } '.repeat(N / 17)}' f`,
    'an awk program full of pipes': `awk '${'{ print $1 | "sort" } '.repeat(N / 22)}' f`,
    'an awk program full of ors': `awk '{ print ${'a || '.repeat(N / 5)}b }' f`,
    'single-quoted dollars and many variables': `echo '$x' ${'$a '.repeat(N / 3)}> $S/out`,
    'many words with a quote and a dollar': `rm ${"'a' $b ".repeat(N / 7)}`,
    'make with many option clusters': `make ${'-ks -j8 -C sub '.repeat(N / 15)}test`,
    'gradle with many options': `./gradlew ${'--configuration x '.repeat(N / 18)}test`,
    'a script with a long name': `npm run ${'lint-'.repeat(N / 5)}fix`,
  });
  const N = 200_000;
  const shapes = shapesAt(N);
  const quarter = shapesAt(N / 4);   // the same shapes at a quarter of the size
  // A shape read in under 100 ms is not measured a second time: the guard should not keep a processor busy next to the other tests for long.
  const quick = { noiseMs: 100 };
  for (const [name, command] of Object.entries(shapes)) {
    assert.ok(command.length >= N * 0.97, `${name}: ${command.length}`);
    const posix = growth(command, quarter[name], (c) => { analyzeCommand(c, CWD); gateCheck('Bash', { command: c }, {}); }, quick);
    assert.ok(posix.ok, `${name}: ${posix.detail}`);
    const windows = growth(command, quarter[name], (c) => { analyzeCommand(c, 'C:\\work\\app', PS); gateCheck('PowerShell', { command: c }, {}); }, quick);
    assert.ok(windows.ok, `${name}, read as PowerShell: ${windows.detail}`);
  }
  assert.equal(mut(shapes['nested groups that are not arithmetic']), true);
  assert.equal(mut(shapes['arithmetic full of substitutions']), false);
  assert.equal(mut(shapes['targets through variables']), false);
  assert.equal(mut(shapes['a deep relative walk']), true, 'a directory too long to follow is not followed, so the target is judged as a project path');
  assert.equal(mut(`${shapes['assignments that double']}echo x > $A/f`), true, 'nor is a value too long to follow');
  assert.equal(gate(`${shapes['a carried command with many words']}; rm -rf /srv`), 'recursive-delete');
  assert.equal(gate(`${shapes['a carrier inside a carrier inside a carrier'].slice(0, 18)}rm -rf /srv`), 'recursive-delete');
  assert.equal(gate(shapes['one long loop piped into a database client'].replace(/select 1"; done/, 'DROP TABLE x"; done')), 'drop-data');
});
