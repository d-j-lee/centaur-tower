// HOOK-2, CLAUDE.md rule 4: the hook never fails a session, even when its own modules cannot be loaded — a syntax a
// Node.js is too old for, a plugin half updated. It exits 0 and leaves the error in hook-errors.log in the state
// directory, which it finds without the module that knows where that is (src/store/paths.js may be the one that failed).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SID = '55555555-aaaa-4bbb-8ccc-000000000005';
const STOP = JSON.stringify({ session_id: SID, hook_event_name: 'Stop', stop_hook_active: false });

/** A copy of the command line and its modules (and the UI, which doctor builds), with `broken` (a path under src/) made unparseable. */
function brokenCopy(broken) {
  const dir = tmpDir('centaur-broken-');
  for (const part of ['bin', 'src', 'web']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  if (broken) fs.appendFileSync(path.join(dir, broken), '\nexport const = ;\n');
  return dir;
}

const hook = (dir, env, input = STOP) => spawnSync(process.execPath, [path.join(dir, 'bin', 'centaur.js'), 'hook', 'Stop'], { input, env, encoding: 'utf8', timeout: 20_000 });
/** The environment of a hook process: this one's, with the state directory as given (or none at all). */
const envWith = (vars) => {
  const env = { ...process.env };
  delete env.CENTAUR_HOME;
  return { ...env, ...vars };
};
const entries = (file) => (fs.readFileSync(file, 'utf8').match(/^\d{4}-\d\d-\d\dT[^\n]*/gm) ?? []);

test('a module of the hook that does not load: exit 0, nothing printed, one entry in hook-errors.log', () => {
  for (const broken of ['src/core/northstar.js', 'src/hooks/hook.js', 'src/store/paths.js', 'src/store/state.js']) {
    const dir = brokenCopy(broken);
    const home = path.join(tmpDir('centaur-home-'), 'state');
    const r = hook(dir, envWith({ CENTAUR_HOME: home }));
    assert.deepEqual([r.status, r.stdout], [0, ''], `${broken}: ${r.stderr}`);
    const logged = entries(path.join(home, 'hook-errors.log'));
    assert.equal(logged.length, 1, broken);
    assert.match(logged[0], / Stop /, `${broken}: the entry names the event`);
    const again = hook(dir, envWith({ CENTAUR_HOME: home }));
    assert.equal(again.status, 0);
    assert.equal(entries(path.join(home, 'hook-errors.log')).length, 2, `${broken}: appended, not replaced`);
  }
});

test('doctor still runs when a module of the hook does not load, and reports what the hook logged', () => {
  for (const broken of ['src/hooks/hook.js', 'src/hooks/signals.js']) {
    const dir = brokenCopy(broken);
    const home = tmpDir('centaur-home-');
    assert.equal(hook(dir, envWith({ CENTAUR_HOME: home })).status, 0, broken);
    for (const extra of [[], ['--integrations']]) {
      const r = spawnSync(process.execPath, [path.join(dir, 'bin', 'centaur.js'), 'doctor', '--json', '--root', tmpDir('centaur-claude-'), '--home', home, ...extra], { env: envWith({}), encoding: 'utf8', timeout: 60_000 });
      assert.equal(r.status, 0, `${broken} ${extra}: ${r.stderr}`);
      const out = JSON.parse(r.stdout);
      const [logged] = out.checks.filter((c) => c.name === 'Hook errors');
      assert.match(logged?.detail ?? '', /^1 logged in /, `${broken} ${extra}: ${JSON.stringify(out.checks)}`);
    }
  }
});

test('the hook does not need the command line\'s other modules: a broken argument parser leaves it working', () => {
  const dir = brokenCopy('src/cli/args.js');
  const home = tmpDir('centaur-home-');
  const r = hook(dir, envWith({ CENTAUR_HOME: home }));
  assert.deepEqual([r.status, r.stdout], [0, ''], r.stderr);
  assert.equal(fs.existsSync(path.join(home, 'hook-errors.log')), false, 'nothing failed');
  assert.ok(fs.existsSync(path.join(home, 'events', `${SID}.jsonl`)), 'the hook ran: it recorded the event');
});

test('the state directory the failure is logged in is the one src/store/paths.js names, with CENTAUR_HOME and without it', () => {
  const dir = brokenCopy('src/core/northstar.js');
  const user = tmpDir('centaur-user-');
  const cases = [
    envWith({ CENTAUR_HOME: path.join(user, 'custom-state') }),
    envWith({ HOME: user, USERPROFILE: user }),
    envWith({ HOME: user, USERPROFILE: user, CENTAUR_HOME: '' }),
  ];
  for (const env of cases) {
    // Where the real module says, asked in a process with the same environment.
    const said = spawnSync(process.execPath, ['--input-type=module', '-e', `const { centaurHome } = await import(${JSON.stringify(path.join(ROOT, 'src', 'store', 'paths.js'))}); process.stdout.write(centaurHome());`], { env, encoding: 'utf8' });
    assert.equal(said.status, 0, said.stderr);
    const r = hook(dir, env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(entries(path.join(said.stdout, 'hook-errors.log')).length >= 1, true, `logged in ${said.stdout}`);
  }
  assert.ok(fs.existsSync(path.join(user, '.centaur', 'hook-errors.log')), 'without CENTAUR_HOME: ~/.centaur');
});

test('where the log should be is not a regular file: still exit 0, and nothing is waited on', async () => {
  if (process.platform === 'win32') return;
  const { execFileSync } = await import('node:child_process');
  const dir = brokenCopy('src/core/northstar.js');
  const home = tmpDir('centaur-home-');
  try { execFileSync('mkfifo', [path.join(home, 'hook-errors.log')]); } catch { return; }
  const r = hook(dir, envWith({ CENTAUR_HOME: home }));
  assert.notEqual(r.error?.code, 'ETIMEDOUT', 'it waited on a FIFO');
  assert.deepEqual([r.status, r.stdout], [0, '']);
  const link = tmpDir('centaur-home-');
  const target = path.join(link, 'elsewhere.txt');
  fs.writeFileSync(target, '');
  fs.symlinkSync(target, path.join(link, 'hook-errors.log'));
  assert.equal(hook(dir, envWith({ CENTAUR_HOME: link })).status, 0);
  assert.equal(fs.readFileSync(target, 'utf8'), '', 'a link planted at that name is not followed');
});
