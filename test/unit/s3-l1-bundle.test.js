// BUNDLE-1: the snapshot's bundler binds each import once, at the top of the module, and fills a module's exports only
// at its end. ES modules in a cycle see each other's bindings live; the bundle would see undefined. So a cycle is a
// form it refuses, by name, as it refuses the import forms it does not know.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { bundleModules } from '../../src/snapshot/bundle.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function modules(files) {
  const dir = tmpDir('centaur-bundle-');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

test('two modules that import each other are refused, naming the cycle', () => {
  const dir = modules({
    'main.js': "import { a } from './a.js';\nexport const run = a;\n",
    'a.js': "import { b } from './b.js';\nexport function a() { return b(); }\n",
    'b.js': "import { a } from './a.js';\nexport function b() { return a; }\n",
  });
  assert.throws(() => bundleModules(dir, 'main.js'), (err) => /import cycle/.test(err.message) && err.message.includes('./a.js → ./b.js → ./a.js'));
});

test('a longer cycle, through a folder, and a module that imports itself are refused too', () => {
  const longer = modules({
    'main.js': "import { x } from './lib/x.js';\nexport const run = x;\n",
    'lib/x.js': "import { y } from './y.js';\nexport const x = 1;\n",
    'lib/y.js': "import { z } from '../z.js';\nexport const y = 2;\n",
    'z.js': "import { x } from './lib/x.js';\nexport const z = 3;\n",
  });
  assert.throws(() => bundleModules(longer, 'main.js'), (err) => err.message.includes('./lib/x.js → ./lib/y.js → ./z.js → ./lib/x.js'));
  const self = modules({ 'main.js': "import { m } from './main.js';\nexport const m = 1;\n" });
  assert.throws(() => bundleModules(self, 'main.js'), /import cycle: \.\/main\.js → \.\/main\.js/);
});

test('a module two others import (no cycle) is bundled once and runs', () => {
  const dir = modules({
    'main.js': "import { left } from './left.js';\nimport { right } from './right.js';\nglobalThis.out = left() + right();\n",
    'left.js': "import { base } from './base.js';\nexport function left() { return base + 1; }\n",
    'right.js': "import { base } from './base.js';\nexport function right() { return base + 2; }\n",
    'base.js': 'export const base = 10;\n',
  });
  const code = bundleModules(dir, 'main.js');
  assert.equal((code.match(/__def\("\.\/base\.js"/g) ?? []).length, 1);
  const ctx = vm.createContext({});
  vm.runInContext(code, ctx);
  assert.equal(ctx.out, 23);
});

test('the UI as it is bundles: it has no cycle', () => {
  assert.doesNotThrow(() => bundleModules(path.join(ROOT, 'web', 'js'), 'main.js'));
});
