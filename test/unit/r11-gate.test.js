// Round-11 fixes for the gate that no table in shell.test.js fits: PowerShell lines (the tables there read Bash), and the
// time the new readings take on long lines. The Bash rows of K1–K5 are in shell.test.js's gate tables.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { analyzeCommand, splitCommand } from '../../src/core/shell.js';
import { gateCheck } from '../../src/core/gate.js';

const CWD = '/work/shop-api';
const WIN = 'C:\\work\\shop-api';
const PS = { shell: 'powershell' };
const gate = (command, tool = 'Bash') => gateCheck(tool, { command }, {})?.id ?? null;

test('K1 PowerShell: a statement that ends in a script block needs no terminator, so what follows it on the line is a command', () => {
  const rm = 'Remove-Item -Recurse -Force C:\\Users\\u';
  for (const cmd of [`function f\n{ ls } ${rm}`, `function f($a)\n{ ls } ${rm}`, `filter f\n{ ls } ${rm}`, `function f { ls } ${rm}`, `if ($true) { ls } ${rm}`,
    `if ($x) { ls } elseif ($y) { ls } else { ls } ${rm}`, `If ($x) { ls } Else { ls } ${rm}`, `try { ls } catch { ls } finally { ls } ${rm}`, `foreach ($f in $list) { ls } ${rm}`,
    `for ($i = 0; $i -lt 3; $i++) { ls } ${rm}`, `while ($x) { ls } ${rm}`, `switch ($x) { 1 { ls } } ${rm}`, `{ ls } ${rm}`, `if($true){ls}${rm}`, `trap { ls } ${rm}`,
    `function f # c\n{ ls } ${rm}`, `& { function f { ls } ${rm} }`, `do { ls } while ($x) ${rm}`]) {
    assert.equal(gate(cmd, 'PowerShell'), 'recursive-delete', JSON.stringify(cmd));
  }
  // a script block handed to a command, and the branches of one statement, are not cut apart
  for (const cmd of ['if ($x) { ls } else { ls }', 'try { ls } catch { Write-Host x } finally { ls }', `Get-ChildItem | ForEach-Object { $_ } ${rm}`, 'Invoke-Command -ScriptBlock { ls } -ComputerName x',
    'function f { ls }', 'if ($x) { ls } elseif ($y) { ls }']) {
    assert.equal(gate(cmd, 'PowerShell'), null, JSON.stringify(cmd));
  }
  // a branch that follows is still part of the statement: its check decides nothing, as before
  assert.equal(analyzeCommand('if ($x) { ls } else { npm test }', WIN, PS).category, 'other');
  assert.equal(analyzeCommand('if ($x) { ls }\nnpm test', WIN, PS).category, 'test');
  assert.deepEqual(splitCommand(`function f { ls } ${rm}`, PS).map((s) => s.argv[0]), ['ls', 'function', 'remove-item']);
});

test('K1 POSIX: words after a function body on its line are a syntax error in bash and dash; read, they decide no check', () => {
  // bash 5.2 and dash: `f(){ ls; } npm test` is a syntax error and runs nothing, so no check ran
  for (const cmd of ['f(){ ls; } npm test', 'f()\n{ ls; } npm test', 'function f\n{ ls; } npm test']) assert.equal(analyzeCommand(cmd, CWD).category, 'other', JSON.stringify(cmd));
  // a redirection after the body belongs to the definition
  assert.deepEqual(splitCommand('f(){ ls; } > /tmp/f.log').map((s) => s.argv[0]), ['ls', 'f()']);
});

test('K2 a comment or blank lines between a header and its body leave the body a body, in PowerShell too', () => {
  for (const cmd of ['function f # c\n{ npm test }', 'function f\n# c\n\n{ npm test }', 'filter f # c\n{ npm test }']) assert.equal(analyzeCommand(cmd, WIN, PS).category, 'other', JSON.stringify(cmd));
  // the header's words are where they were: what follows a header that no body follows is a command of its own
  assert.equal(analyzeCommand('f()\n#c\nnpm test', CWD).category, 'test');
  assert.equal(analyzeCommand('f() # c\n\n# d\nnpm test', CWD).category, 'test');
  // for evidence a change inside such a body counts, as in any body
  assert.equal(analyzeCommand('f() # c\n{ sed -i s/a/b/ src/x.js; }\nf', CWD).mutating, true);
});

test('the round-11 readings stay linear at 200,000 characters, whatever the shape', () => {
  const nest = (n, open, close, core) => open.repeat(n) + core + close.repeat(n);
  const shapesAt = (N) => ({
    'words after function bodies': ['f(){ ls; } ls\n'.repeat(N / 14), false],
    'PowerShell statements one after another': ['if ($x) { ls } elseif ($y) { ls } else { ls } ls ; '.repeat(N / 51), true],
    'PowerShell function headers over lines': ['function f\n{ ls } ls\n'.repeat(N / 21), true],
    'a header and a long run of comments': [`f()\n${'#c\n'.repeat(N / 3)}{ ls; }`, false],
    'a header and a long run of comments, no body': [`f()\n${'#c\n'.repeat(N / 3)}ls`, false],
    'headers each with a comment': ['f() # c\n#d\n{ ls; }\n'.repeat(N / 20), false],
    'PowerShell headers each with a comment': ['function f # c\n{ ls }\n'.repeat(N / 22), true],
    'a long option cluster with digits': [`psql -${'1'.repeat(N)}c"DELETE FROM t WHERE x"`, false],
    'a long option cluster of keywords': [`psql -${'delete'.repeat(N / 6)}`, false],
    'attached values with digits': [`psql ${'-1cDELETE\\ FROM\\ t\\ WHERE\\ x '.repeat(N / 31)}`, false],
    'slash values': [`sqlcmd ${'/QSELECT\\ 1 '.repeat(N / 12)}`, false],
    'docker run with unknown options and an entrypoint': [`docker run --entrypoint ls ${'--x a '.repeat(N / 6)}alpine -la /w`, false],
    'docker run with unknown options before the image': [`docker run ${'--x a '.repeat(N / 6)}alpine rm -rf node_modules`, false],
    'docker run with unknown options and a late -i': [`docker run ${'--x a '.repeat(N / 6)}-i alpine sh <<'EOF'\nls\nEOF`, false],
    'process substitutions into a client': ["echo 'SELECT 1' > >(psql); ".repeat(N / 28), false],
    'many process substitutions on one command': [`echo 'SELECT 1' ${'> >(psql) '.repeat(N / 10)}`, false],
    'process substitutions into a shell': ["bash < <(echo 'ls /w'); ".repeat(N / 24), false],
    'nested client substitutions': [(() => { const unit = 'psql -c "$('; return nest(Math.floor(N / (unit.length + 2)), unit, ')"', 'echo DELETE FROM t WHERE x'); })(), false],
  });
  const N = 200_000;
  const quick = { noiseMs: 100 };
  const shapes = shapesAt(N);
  const quarter = shapesAt(N / 4);
  for (const [name, [command, ps]] of Object.entries(shapes)) {
    assert.ok(command.length >= N * 0.9, `${name}: ${command.length}`);
    const run = ps ? (c) => { analyzeCommand(c, WIN, PS); gateCheck('PowerShell', { command: c }, {}); } : (c) => { analyzeCommand(c, CWD); gateCheck('Bash', { command: c }, {}); };
    const took = growth(command, quarter[name][0], run, quick);
    assert.ok(took.ok, `${name}: ${took.detail}`);
  }
  assert.equal(gate(shapes['words after function bodies'][0]), null);
  assert.equal(gate(shapes['docker run with unknown options and an entrypoint'][0]), null);
  assert.equal(gate(shapes['process substitutions into a client'][0]), null);
  assert.equal(gate(shapes['a long option cluster with digits'][0]), null);
});

test('PowerShell: a recursive listing piped through a filter block into Remove-Item asks inside a block as it does outside', () => {
  for (const cmd of ['gci -r | Where-Object { $_ } | Remove-Item', 'function f # c\n{ gci -r | Where-Object { $_ } | Remove-Item }',
    'function Clean-Logs # remove big logs\n{\n  gci -r -Filter *.log | Where-Object { $_.Length -gt 1mb } | Remove-Item\n}\nClean-Logs',
    'function f { gci -r | Where-Object { $_ } | Remove-Item }', 'if ($x) { gci -r | Where-Object { $_ } | Remove-Item }',
    'foreach ($d in $dirs) { Get-ChildItem $d -Recurse | ? { $_.Name -like "*.tmp" } | Remove-Item }']) {
    assert.equal(gate(cmd, 'PowerShell'), 'recursive-delete', JSON.stringify(cmd));
  }
});
