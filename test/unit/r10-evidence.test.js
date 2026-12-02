// Tenth verification round — the evidence reader. make -t is a change wherever it is sent, and costs no work per target;
// an editor is a change whatever it names, since its script is not read; a check told only to list, show, touch or
// pretend checks nothing in any spelling its tool takes; and a check run through `sudo -i` ran in another directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load, growth } from '../helpers.js';
import { evidenceFor } from '../../src/core/evidence.js';

const F = '/work/shop-api/src/pay.js';
const edit = (f, to = 'b') => f.tool('Edit', { file_path: F, old_string: 'a', new_string: to });
const bash = (f, command, res = { text: 'ok' }) => f.tool('Bash', { command }, res);
/** An edit, a passing check, then the command: does the check still stand? */
const after = (cmd) => evidenceFor(load(bash(bash(edit(fake().prompt('go')), 'npm test'), cmd, { text: '' }))).state;
/** An edit, then the command as the only check: did it verify anything? */
const checked = (cmd) => evidenceFor(load(bash(edit(fake().prompt('go')), cmd))).state;

test('V1: make -t after a passing check makes it stale, wherever -C sends it and whatever it is given', () => {
  for (const cmd of ['cd /tmp/w && make -t fmt', 'make -t -C /tmp/x', 'make --touch -C /tmp/x out', 'make -kt -C /tmp/x', 'make --tou test', 'MAKEFLAGS=t make -C /tmp/x x', 'make x MAKEFLAGS=kt -C /tmp/x',
    'export MAKEFLAGS=t; make -C /tmp/x x']) {
    assert.equal(after(cmd), 'stale', cmd);
  }
  for (const cmd of ['make -nt test', 'make -C /tmp/x x', 'MAKEFLAGS=-j8 make -C /tmp/x x']) assert.equal(after(cmd), 'verified', cmd);
});

test('V1: the verifier\'s long make --touch line is read by the session reader in time linear in its length', () => {
  // 179.7 s on the previous commit for 199,899 characters, under the session's limit of 200,000 for a command it reads.
  const line = (n) => {
    const head = `cd /tmp/w && make --touch ${'x '.repeat(n / 4)}-C `;
    return head + 'd/'.repeat(Math.floor((n - head.length) / 2));
  };
  const large = line(199_900);
  const small = line(50_000);
  assert.ok(large.length < 200_000 && large.length > 199_800, String(large.length));
  const read = (cmd) => load(bash(fake().prompt('go'), cmd, { text: '' }));
  assert.deepEqual(read(large).commands.map((c) => [c.category, c.mutating]), [['other', true]]);
  const took = growth(large, small, read);
  assert.ok(took.ok, took.detail);
});

test('V2: an editor run after a passing check makes it stale, whatever file it names; one asked only for its version does not', () => {
  for (const cmd of ['vim -N -u NONE -i NONE -s /tmp/edit.vim', "vim -es -c 'e src/a.js' -c 1d -c w -c q /tmp/x.txt", 'vim -es -S /tmp/edit.ex', "ex -s -c 'e src/pay.js' -c wq /tmp/x",
    'ed -s /tmp/x.txt', 'ed < /tmp/script.ed', 'nano /tmp/x', 'emacs --batch -l /tmp/edit.el', 'gvim -f /tmp/x', 'rvim /tmp/x', 'view /tmp/x', 'nvim --headless -S /tmp/x.vim']) {
    assert.equal(after(cmd), 'stale', cmd);
  }
  for (const cmd of ['vim --version', 'vim -h', 'ed --version', 'nano --help', 'emacs --version', 'which vim']) assert.equal(after(cmd), 'verified', cmd);
});

test('V3: a check told only to list, show, touch or pretend verifies nothing', () => {
  for (const cmd of ['go test -list=. ./...', 'go test -test.list . ./...', 'mvn -vq test', 'mvn -qv test', 'make --tou test', 'make --just test', 'MAKEFLAGS=t make test', 'make test MAKEFLAGS=t', 'MAKEFLAGS=n make test',
    'make test MAKEFLAGS=q', 'bazel test --build=false //...', 'bazel test --check_up_to_date=true //...', 'bazel test --check_tests_up_to_date=1 //...', 'gradle test -x test',
    'gradle test --exclude-task=test', 'pytest --setup-only', 'pytest --fixtures-per-test', 'pytest --setup-plan', 'pytest --markers', 'pytest --cache-show', 'ruff check --show-files .', 'ruff check --show-settings a.py',
    'ruff clean', 'ruff rule F401', 'ruff version', 'ruff linter', 'ruff config', 'golangci-lint linters', 'golangci-lint help', 'golangci-lint version', 'golangci-lint config path']) {
    assert.equal(checked(cmd), 'none', cmd);
  }
  for (const cmd of ['go test ./...', 'go test -list= ./...', 'mvn -Pdev test', 'make test', "MAKEFLAGS='j8 t' make test", 'bazel test --build=true //...', 'gradle test -x lint', 'gradle integrationTest -x test',
    'gradle check -x test',   // round 11 (V7): the other verification tasks still run — a lint run
    'pytest --setup-show', 'ruff check .', 'golangci-lint run ./...']) {
    assert.equal(checked(cmd), 'verified', cmd);
  }
});

test('V4: a check run through sudo -i or --login ran in the target user\'s home directory and decides nothing', () => {
  for (const cmd of ['sudo -i npm test', 'sudo --login npm test', 'sudo -iu deploy npm test', 'sudo -i -u deploy npm test', 'cd /work/shop-api && sudo -i npm test']) {
    const ev = evidenceFor(load(bash(edit(fake().prompt('go')), cmd)));
    assert.deepEqual([ev.state, ev.runs.map((run) => run.elsewhere)], ['none', [true]], cmd);
  }
  for (const cmd of ['sudo npm test', 'sudo -u deploy npm test', 'sudo -i npm --prefix /work/shop-api test']) assert.equal(checked(cmd), 'verified', cmd);
  // … and after a passing check here, it neither proves anything nor undoes it
  assert.equal(after('sudo -i npm test'), 'verified');
});
