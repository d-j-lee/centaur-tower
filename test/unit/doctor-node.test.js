// doctor's Node.js check: the oldest line it accepts is the oldest one CI runs (D59).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import { runDoctor } from '../../src/cli/doctor.js';

const nodeCheck = async (nodeVersion) => {
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  try {
    await runDoctor({ root: [tmpDir('centaur-claude-')], home: tmpDir('centaur-home-'), json: true }, { nodeVersion });
  } finally {
    console.log = log;
  }
  return JSON.parse(lines.join('\n')).checks.find((c) => c.name === 'Node.js');
};

test('doctor accepts the Node lines CI runs, 22 and 26, and the ones between', async () => {
  for (const v of ['22.0.0', '22.23.5', '24.11.1', '26.14.0']) {
    const check = await nodeCheck(v);
    assert.equal(check.level, 'ok', v);
    assert.equal(check.detail, v);
  }
});

test('doctor fails Node 20, whose support has ended, and says which version is needed', async () => {
  for (const v of ['20.20.2', '18.20.8']) {
    const check = await nodeCheck(v);
    assert.equal(check.level, 'fail', v);
    assert.match(check.detail, new RegExp(`^${v.replace(/\./g, '\\.')} — version 22 or newer is required$`));
  }
});
