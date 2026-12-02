// Ninth verification round — the evidence reader. Commands that write project files from the shell count as
// changes, as an Edit does; a build tool told to show, list or pretend checks nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { evidenceFor } from '../../src/core/evidence.js';

const F = '/work/shop-api/src/pay.js';
const edit = (f, to = 'b') => f.tool('Edit', { file_path: F, old_string: 'a', new_string: to });
const bash = (f, command, res = { text: 'ok' }) => f.tool('Bash', { command }, res);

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
