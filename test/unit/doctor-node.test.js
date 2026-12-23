// doctor's Node.js check: the oldest line it accepts is the oldest one CI runs (D59).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpDir } from '../helpers.js';
import fs from 'node:fs';
import { runDoctor, NODE_MIN } from '../../src/cli/doctor.js';

const checksOf = async (io = {}) => {
  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.map(String).join(' '));
  try {
    await runDoctor({ root: [tmpDir('centaur-claude-')], home: tmpDir('centaur-home-'), json: true }, io);
  } finally {
    console.log = log;
  }
  return JSON.parse(lines.join('\n')).checks;
};
const nodeCheck = async (nodeVersion) => (await checksOf({ nodeVersion })).find((c) => c.name === 'Node.js');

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

// The floor is one number in four places (D59). A line that says another version drifts unseen: README said 20 after
// the floor became 22.
test('the oldest Node line is one number: engines, doctor, the CI matrix and the README agree', () => {
  const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  assert.equal(JSON.parse(read('package.json')).engines.node, `>=${NODE_MIN}`);
  assert.equal(JSON.parse(read('package-lock.json')).packages[''].engines.node, `>=${NODE_MIN}`);
  const matrices = [...read('.github/workflows/ci.yml').matchAll(/^\s*node:\s*(\[[\d,\s]+\])\s*$/gm)].map((m) => JSON.parse(m[1]));
  assert.ok(matrices.length >= 2, 'the check and render matrices');
  for (const m of matrices) assert.equal(Math.min(...m), NODE_MIN, `matrix ${JSON.stringify(m)}`);
  const said = [...read('README.md').matchAll(/Node (\d+) (?:이상|or newer)/g)].map((m) => Number(m[1]));
  assert.ok(said.length >= 2, 'the README names the floor in both languages');
  assert.deepEqual([...new Set(said)], [NODE_MIN]);
});

test('doctor: its first line is Centaur\'s own version, which a report asks for, and how the commands it names are typed here', async () => {
  const [first] = await checksOf();
  const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.deepEqual([first.level, first.name], ['ok', 'Centaur Tower']);
  assert.ok(first.detail.startsWith(`${version} — `), first.detail);
  assert.match(first.detail, /`centaur …` below is `node bin\/centaur\.js …` in this folder, unless `npm i -g \.` put it on the PATH/);
});
