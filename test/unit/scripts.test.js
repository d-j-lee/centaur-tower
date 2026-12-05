import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A throwaway checkout that holds only the launcher and one test. */
function miniCheckout(dirName, testBody) {
  const root = path.join(tmpDir(), dirName);
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'test', 'unit'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'scripts', 'test.js'), path.join(root, 'scripts', 'test.js'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  if (testBody != null) fs.writeFileSync(path.join(root, 'test', 'unit', 'one.test.js'), testBody);
  return root;
}
// Node skips a nested `node --test` when NODE_TEST_CONTEXT is set (this file itself runs under one), so the launcher gets a clean environment.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
const launch = (root) => spawnSync(process.execPath, [path.join(root, 'scripts', 'test.js'), 'unit'], { encoding: 'utf8', cwd: root, env });
const PASSING = "import test from 'node:test';\ntest('one', () => {});\n";

test('the test launcher runs the tests when the checkout path contains glob characters', () => {
  // `node --test` reads its arguments as glob patterns on newer Node versions, so an absolute path through "[x]" matched nothing.
  for (const name of ['plain', 'with [brackets]', 'star*and{brace}']) {
    if (process.platform === 'win32' && name.includes('*')) continue;   // not a legal Windows file name
    const r = launch(miniCheckout(name, PASSING));
    assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^# pass 1$/m, name);
  }
});

test('the test launcher fails when it finds no test file', () => {
  const none = launch(miniCheckout('empty', null));
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /no tests found/);
});

test('the test launcher reports a failing test through its exit status', () => {
  const r = launch(miniCheckout('red', "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('one', () => assert.equal(1, 2));\n"));
  assert.notEqual(r.status, 0);
});

test('the Windows kit says the waits it uses, and asks for the narrower window it can measure', async () => {
  const src = fs.readFileSync(path.join(repo, 'test', 'measure', 'windows-kit.mjs'), 'utf8');
  const { ko, en } = await import('../../web/js/strings/tty.js');
  for (const [id, wait] of [['tty.kit.skip', 'KEY_WAIT_MS'], ['tty.kit.focus', 'FOCUS_WAIT_MS']]) {
    for (const strings of [ko, en]) assert.ok(strings[id].includes('{s}') && !/\d/.test(strings[id]), `${id}: ${strings[id]}`);
    assert.ok(src.includes(`t('${id}', { s: ${wait} / 1000 })`), `${id} is told ${wait}`);
    assert.match(src, new RegExp(`collect\\(${wait},`), `${wait} is the wait`);
  }
  // only a narrower window tells the cursorRow rule; a wider one is recorded as not measured
  assert.match(src, /W >= width\) rule = 'not measured/);
  assert.match(ko['tty.kit.resize'], /줄이/);
  assert.match(en['tty.kit.resize'], /narrower/);
});
