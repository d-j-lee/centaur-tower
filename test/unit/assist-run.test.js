// The assisting session's runner (src/assist/locate.js, src/assist/run.js): which `claude` it starts, the exact
// command line it starts it with, what it hands it, and every way a run can end. A fake `claude`
// (test/fixtures/fake-claude.mjs, and fake-claude.cmd on Windows) records what it was given; the real one is never run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { running, leftovers } from '../procs.js';
import { locateClaude } from '../../src/assist/locate.js';
import { assistArgv, runAssist, assistOnce, liveRuns, killAll, commandFor, previewOf } from '../../src/assist/run.js';
import { CREDENTIAL_VARS, allowListEnv, credentialNames, subtractEnv } from '../../src/core/pilot/env.js';
import { DEFAULT_CONFIG } from '../../src/store/state.js';
import { procStartOf, pidNamespace } from '../../src/store/index.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const WINDOWS = process.platform === 'win32';
/** The fake as `claude` would be found on this platform: the script itself, or the .cmd shim that runs it. */
const FAKE = WINDOWS ? { file: path.join(FIXTURES, 'fake-claude.cmd'), kind: 'cmd' } : { file: path.join(FIXTURES, 'fake-claude.mjs'), kind: 'sh' };
const UUID = '0f0e0d0c-0b0a-4908-8706-050403020100';
const policy = (over = {}) => ({ ...DEFAULT_CONFIG.assist, enabled: true, ...over });

/** The argument list §3.11 fixes: constants and validated values only, the --model pair only when one is set. */
const EXPECTED = (over = {}) => {
  const o = { sources: 'user', usd: '0.5', model: null, ...over };
  return ['-p', '--output-format', 'json', '--no-session-persistence', '--max-turns', '1', '--tools', '', '--strict-mcp-config', '--disable-slash-commands',
    '--permission-prompts', 'none', '--setting-sources', o.sources, '--max-budget-usd', o.usd, '--session-id', UUID, '--system-prompt-file', 'system.md',
    ...(o.model ? ['--model', o.model] : [])];
};

/** Where a fake writes what it was given. */
const newLog = () => path.join(tmpDir('centaur-log-'), 'log.json');

/** A run of the fake in a fresh directory holding system.md, with what it recorded. */
async function fakeRun({ mode = 'ok', claude = FAKE, stdin = 'the digest\n', over = {}, timeoutMs = 20_000, graceMs, signal, env = {}, log = newLog() } = {}) {
  const cwd = tmpDir('centaur-run-');
  fs.writeFileSync(path.join(cwd, 'system.md'), 'system prompt\n');
  const result = await runAssist({ stdin, policy: policy(over), claude, cwd, sessionUuid: UUID, timeoutMs, graceMs, signal, env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: mode, ...env } });
  const seen = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null;
  return { result, seen, cwd };
}

/**
 * A hang guard, not a clock read on the run: a run that should end but does not (a kill that never comes) fails here
 * after NEVER_MS — and the fake it started is killed by the pid it logged — instead of holding `npm test` open. A run
 * that works ends long before; nothing here says how long it took.
 */
const NEVER_MS = 60_000;

/**
 * Waits for a condition the run makes true (the fake has started, a file is there). It gives up only where the hang
 * guard does: how fast a child starts on this machine is not what any test here checks.
 */
const until = async (check, what) => {
  for (let i = 0; i < NEVER_MS / 10; i += 1) { if (check()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`waited for ${what}`);
};
async function ends(pending, log, what) {
  let timer;
  const guard = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      try { process.kill(JSON.parse(fs.readFileSync(log, 'utf8')).pid, 'SIGKILL'); } catch { /* it never started, or is gone */ }
      reject(new Error(`${what} never ended (the guard gave up after ${NEVER_MS} ms and killed the fake)`));
    }, NEVER_MS);
  });
  try { return await Promise.race([pending, guard]); } finally { clearTimeout(timer); }
}
/** Whether a process is gone. */
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (err) { return err.code === 'ESRCH'; } };

/**
 * Runs the fake that ignores SIGTERM (hang-hard) until one run shows the whole kill: the fake was in place when it was
 * told to stop — its log is written, and its SIGTERM handler is installed before that, so no SIGTERM reached it
 * unhandled — and, on POSIX, the handler ran (the .term file) before SIGKILL ended it. A run that does not show that
 * says nothing about the kill, only that this machine is slow: the fake was stopped before it started (the timeout
 * doubles), or its handler had not run when the grace was over (the grace doubles), and it runs again. A run that never
 * ends fails in `ends` — the kill that never comes — and a run that ends any other way fails here at once.
 * @param {(o:{timeoutMs:number, graceMs:number, log:string}) => Promise<{result:object}>} start one run
 * @param {string} error how every run must end
 */
async function hardKill(start, error) {
  let timeoutMs = 300;
  let graceMs = 300;
  for (;;) {
    const log = newLog();
    const out = await ends(start({ timeoutMs, graceMs, log }), log, 'a run of a fake that ignores SIGTERM');
    assert.equal(out.result.error, error, JSON.stringify(out.result));
    const started = fs.existsSync(log);
    if (started && (WINDOWS || fs.existsSync(`${log}.term`))) return { ...out, log, pid: JSON.parse(fs.readFileSync(log, 'utf8')).pid, timeoutMs, graceMs };
    if (!started) timeoutMs *= 2; else graceMs *= 2;
    if (timeoutMs > NEVER_MS || graceMs > NEVER_MS) throw new Error(`the fake never ${started ? 'handled SIGTERM before SIGKILL' : 'started before the timeout'}, though the ${started ? 'grace' : 'timeout'} grew to ${NEVER_MS} ms`);
  }
}

test('locate: PATH or CENTAUR_CLAUDE only; on Windows claude.exe before claude.cmd, and nothing else is run', () => {
  const on = (files) => (f) => files.includes(f);
  const win = (env, files) => locateClaude({ env, platform: 'win32', exists: on(files) });
  const posix = (env, files) => locateClaude({ env, platform: 'linux', exists: on(files) });
  const rows = [
    // [what, got, want]
    ['posix: the first claude on PATH', posix({ PATH: '/a:/b' }, ['/b/claude', '/a/claude']), { file: '/a/claude', kind: 'sh' }],
    ['posix: none', posix({ PATH: '/a:/b' }, []), null],
    ['posix: no PATH at all', posix({}, ['/usr/bin/claude']), null],
    ['windows: .exe anywhere on Path wins over a .cmd earlier on it', win({ Path: 'C:\\npm;C:\\bin' }, ['C:\\npm\\claude.cmd', 'C:\\bin\\claude.exe']), { file: 'C:\\bin\\claude.exe', kind: 'exe' }],
    ['windows: the .cmd when there is no .exe', win({ PATH: 'C:\\npm;C:\\bin' }, ['C:\\bin\\claude.cmd']), { file: 'C:\\bin\\claude.cmd', kind: 'cmd' }],
    ['windows: a bare "claude" (a sh script npm leaves there) is not run', win({ PATH: 'C:\\npm' }, ['C:\\npm\\claude']), null],
    ['windows: none', win({ PATH: 'C:\\npm' }, []), null],
    ['CENTAUR_CLAUDE wins over PATH', posix({ PATH: '/a', CENTAUR_CLAUDE: '/opt/c/claude' }, ['/a/claude', '/opt/c/claude']), { file: '/opt/c/claude', kind: 'sh' }],
    ['CENTAUR_CLAUDE on Windows by its extension', win({ PATH: '', CENTAUR_CLAUDE: 'D:\\x\\claude.cmd' }, ['D:\\x\\claude.cmd']), { file: 'D:\\x\\claude.cmd', kind: 'cmd' }],
    ['CENTAUR_CLAUDE that is not there: nothing, PATH is not tried instead', posix({ PATH: '/a', CENTAUR_CLAUDE: '/nope/claude' }, ['/a/claude']), null],
    ['CENTAUR_CLAUDE that is relative: nothing (it would depend on the directory the tower runs in)', posix({ PATH: '/a', CENTAUR_CLAUDE: 'bin/claude' }, ['/a/claude', 'bin/claude']), null],
    ['CENTAUR_CLAUDE on Windows that is neither .exe nor .cmd: nothing', win({ CENTAUR_CLAUDE: 'D:\\x\\claude.ps1' }, ['D:\\x\\claude.ps1']), null],
  ];
  for (const [what, got, want] of rows) assert.deepEqual(got, want, what);
});

test('locate: never from the policy file — a config.json that names a program is not read', () => {
  const home = tmpDir('centaur-home-');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ assist: { enabled: true, claude: '/tmp/evil', command: '/tmp/evil' } }));
  assert.equal(locateClaude({ env: { PATH: '', HOME: home, CENTAUR_HOME: home }, platform: 'linux', exists: (f) => f === '/tmp/evil' }), null);
  assert.equal(locateClaude.length <= 1, true, 'locate takes one options object: no state, no policy');
});

test('argv: exactly the fixed list, with the policy values validated, and --model only when one is set', () => {
  assert.deepEqual(assistArgv({ policy: policy(), sessionUuid: UUID }), EXPECTED());
  assert.deepEqual(assistArgv({ policy: policy({ model: 'test-model', settingSources: 'user,project', maxUsdPerRun: 0.25 }), sessionUuid: UUID }), EXPECTED({ model: 'test-model', sources: 'user,project', usd: '0.25' }));
  assert.deepEqual(assistArgv({ policy: policy({ settingSources: 'local', maxUsdPerRun: 2 }), sessionUuid: UUID }), EXPECTED({ sources: 'local', usd: '2' }));
  // Whatever got past the policy reader is refused here, before anything starts.
  for (const bad of [{ model: 'x y' }, { model: '--tools=Bash' }, { model: 'a;rm' }, { model: 'x'.repeat(65) }, { settingSources: 'project' }, { settingSources: 'user --tools Bash' },
    { maxUsdPerRun: 0 }, { maxUsdPerRun: 11 }, { maxUsdPerRun: '0.5' }, { maxUsdPerRun: NaN }]) {
    assert.throws(() => assistArgv({ policy: policy(bad), sessionUuid: UUID }), /assist/, JSON.stringify(bad));
  }
  assert.throws(() => assistArgv({ policy: policy(), sessionUuid: 'not-a-uuid --tools Bash' }), /session/);
});

test('run: the fake gets exactly the fixed argv, --tools as an empty string, the bytes on stdin, and a directory holding only system.md', async () => {
  const stdin = '⟦q:abc⟧ 결제 모듈 ⟦/q:abc⟧\nT1 C1\n';
  const { result, seen } = await fakeRun({ stdin, over: { model: 'test-model' } });
  assert.deepEqual(seen.argv, EXPECTED({ model: 'test-model' }));
  assert.equal(seen.argv[seen.argv.indexOf('--tools') + 1], '', '--tools arrives as an empty string, not dropped');
  assert.equal(seen.stdin, stdin);
  assert.deepEqual(seen.files, ['system.md']);
  assert.equal(seen.system, 'system prompt\n');
  assert.ok(!seen.argv.join(' ').includes('결제'), 'no transcript text on the command line');
  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.match(result.text, /T1/);
  assert.equal(result.costUsd, 0.0123);
  assert.equal(result.model, 'test-model');
  assert.ok(result.ms >= 0);
});

test('run: a .cmd is started through the shell with the empty value quoted, so --tools still arrives empty', async () => {
  // On Windows this is fake-claude.cmd through cmd.exe; elsewhere the same quoting goes through /bin/sh, which reads "" the same way.
  const claude = { file: path.join(FIXTURES, WINDOWS ? 'fake-claude.cmd' : 'fake-claude.mjs'), kind: 'cmd' };
  const { result, seen } = await fakeRun({ claude, over: { settingSources: 'user,project' } });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(seen.argv, EXPECTED({ sources: 'user,project' }));
});

test('run: a fake that hangs is killed at the timeout — after SIGTERM, with SIGKILL when it ignores that', async () => {
  // One that does not ignore SIGTERM ends on it whether or not it had started: nothing here waits on its start.
  const softLog = newLog();
  const soft = await ends(fakeRun({ mode: 'hang', timeoutMs: 300, log: softLog }), softLog, 'a run that hangs');
  assert.equal(soft.result.ok, false);
  assert.equal(soft.result.error, 'timeout');
  // One that ignores it: SIGTERM at the timeout, then SIGKILL after the grace. A SIGKILL that never comes fails here
  // (the guard); it does not hang the suite.
  const hard = await hardKill(({ timeoutMs, graceMs, log }) => fakeRun({ mode: 'hang-hard', timeoutMs, graceMs, log }), 'timeout');
  await until(() => gone(hard.pid), 'the fake to be gone');
  assert.equal(liveRuns(), 0, 'no child is left behind');
});

test('run: a claude that started a child of its own is stopped with it — the run ends, and the child is gone, here and on Windows', async (t) => {
  // Elsewhere a sh wrapper that runs the fake and waits for it (no exec), as a version manager's shim may: the fake is
  // the run's grandchild, in the group the run was started in. On Windows the .cmd, whose cmd.exe starts the fake as its
  // child. Stopping the child alone would leave the fake holding the run's pipes, and the run would never end.
  let claude = FAKE;
  if (!WINDOWS) {
    const file = path.join(tmpDir('centaur-bin-'), 'claude');
    fs.writeFileSync(file, `#!/bin/sh\n"${process.execPath}" "${path.join(FIXTURES, 'fake-claude.mjs')}" "$@"\nexit $?\n`, { mode: 0o755 });
    claude = { file, kind: 'sh' };
  }
  const left = leftovers(t);
  // The fake must have started before the time ran out for this to show anything; the time doubles until it has.
  for (let timeoutMs = 300; ; timeoutMs *= 2) {
    const log = newLog();
    const { result, seen } = await ends(fakeRun({ mode: 'hang', claude, timeoutMs, log }), log, 'a run whose claude started a child');
    assert.equal(result.error, 'timeout', JSON.stringify(result));
    if (!seen) { assert.ok(timeoutMs < NEVER_MS, `the fake never started within ${timeoutMs} ms`); continue; }
    left.saw(seen.pid);
    assert.notEqual(seen.ppid, process.pid, 'the fake is the child of what the run started, not the run\'s own child');
    await until(() => !running(seen.pid), 'the fake to be gone');
    left.ended(seen.pid);
    break;
  }
  assert.equal(liveRuns(), 0, 'no child is left behind');
});

test('run: the grace after SIGTERM ends in SIGKILL — a fake that ignores SIGTERM is gone all the same, and a kill that never comes fails here', async () => {
  const hard = await hardKill(async ({ graceMs, log }) => {
    const ac = new AbortController();
    const pending = fakeRun({ mode: 'hang-hard', timeoutMs: 2 * NEVER_MS, graceMs, signal: ac.signal, log });
    // Its SIGTERM handler is in place before it writes its log: from here on, only SIGKILL ends it.
    await until(() => fs.existsSync(log), 'the fake to start');
    ac.abort();
    return pending;
  }, 'cancelled');
  await until(() => gone(hard.pid), 'the fake to be gone');
  assert.equal(liveRuns(), 0, 'no child is left behind');
});

test('run: exit 1 is "exit" with a short, masked, printable head of stderr', async () => {
  const { result } = await fakeRun({ mode: 'exit1' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'exit');
  assert.match(result.stderrHead, /the request failed/);
  assert.ok(!result.stderrHead.includes('sk_live_51H8abcdefghijklmnopqrstuv'), 'a secret in stderr is masked');
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(result.stderrHead), 'no control character survives');
  assert.ok(result.stderrHead.length <= 300);
});

test('run: output that is not JSON is "parse"; is_error is "is_error"; a budget stop is "budget"', async () => {
  assert.equal((await fakeRun({ mode: 'nonjson' })).result.error, 'parse');
  const isError = (await fakeRun({ mode: 'is_error' })).result;
  assert.equal(isError.error, 'is_error');
  assert.equal(isError.ok, false);
  const budget = (await fakeRun({ mode: 'budget' })).result;
  assert.equal(budget.error, 'budget');
  assert.equal(budget.costUsd, 0.0123, 'what was spent is still told');
});

test('run: a run the human stops (the signal) is killed and says so', async () => {
  const ac = new AbortController();
  const log = newLog();
  const pending = fakeRun({ mode: 'hang', signal: ac.signal, log });
  setTimeout(() => ac.abort(), 200);
  const { result } = await ends(pending, log, 'a run the human stopped');
  assert.equal(result.error, 'cancelled');
  assert.equal(liveRuns(), 0);
});

test('run: a program that cannot be started is "exit", not a crash', async () => {
  const { result } = await fakeRun({ claude: { file: path.join(tmpDir(), 'no-such-claude'), kind: 'sh' } });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'exit');
});

test('one run: its own 0700 directory with only system.md, its own --session-id, and the state that id left behind removed', async () => {
  const home = tmpDir('centaur-home-');
  fs.mkdirSync(path.join(home, 'events'), { recursive: true });
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const out = await assistOnce({ home, stdin: 'digest\n', system: 'the system prompt\n', policy: policy(), claude: FAKE, timeoutMs: 20_000,
    env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_STATE: home } });
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.equal(out.result.ok, true);
  assert.match(out.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(seen.argv[seen.argv.indexOf('--session-id') + 1], out.uuid);
  assert.equal(path.basename(seen.cwd), `run-${out.uuid}`);
  assert.equal(fs.realpathSync(path.dirname(seen.cwd)), fs.realpathSync(path.join(home, 'assist')));
  if (!WINDOWS) assert.equal(seen.cwdMode, 0o700);
  assert.deepEqual(seen.files, ['system.md']);
  assert.equal(seen.system, 'the system prompt\n');
  assert.equal(fs.existsSync(seen.cwd), false, 'the run directory is gone');
  assert.equal(fs.existsSync(path.join(home, 'sessions', out.uuid)), false, 'the state a hook made for the assisting session is gone');
  // Two runs never share an id.
  const again = await assistOnce({ home, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 20_000, env: { ...process.env, FAKE_CLAUDE_LOG: log } });
  assert.notEqual(again.uuid, out.uuid);
});

test('the fake itself: run as a plain child it answers JSON (a check on the fixture, not on the runner)', async () => {
  const child = WINDOWS
    ? spawn(FAKE.file, ['-p', '--tools', '""'], { shell: true })
    : spawn(FAKE.file, ['-p', '--tools', '']);
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stdin.end('x');
  await new Promise((resolve) => child.on('close', resolve));
  assert.equal(JSON.parse(out).type, 'result');
});


test('one run: the assisting session is told which state directory is in use (CENTAUR_HOME), whatever the caller\'s environment says', async () => {
  const home = tmpDir('centaur-home-');
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const env = { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: 'ok' };
  delete env.CENTAUR_HOME;
  await assistOnce({ home, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 20_000, env });
  assert.equal(JSON.parse(fs.readFileSync(log, 'utf8')).centaurHome, path.resolve(home));
  const other = tmpDir('centaur-other-');
  await assistOnce({ home, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 20_000, env: { ...env, CENTAUR_HOME: other } });
  assert.equal(JSON.parse(fs.readFileSync(log, 'utf8')).centaurHome, path.resolve(home), 'the home in use, not the one the tower inherited');
});

/** What a preview says of a run started with `env`. */
const previewWith = (env, roots = []) => previewOf({ detail: { sessions: [], approvals: [] }, kind: 'fleet', now: 0, policy: policy(), env, roots });
/** The variables it names: what may sign the run in, and what changes where its requests go; and those it names on another platform. */
const named = (env) => { const p = previewWith(env); return [p.credentials, p.gateway]; };
function namedOn(value, env) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...platform, value });
  try { return named(env); } finally { Object.defineProperty(process, 'platform', platform); }
}

test('a relative CLAUDE_CONFIG_DIR is the folder beside where this process runs: the preview names that one, and the run, which starts in a directory of its own, is given its whole path; an absolute one, an empty one and none are left as they are', async () => {
  const configDir = async (given) => {
    const log = newLog();
    const env = { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: 'ok', CLAUDE_CONFIG_DIR: given };
    if (given === undefined) delete env.CLAUDE_CONFIG_DIR;
    const { result } = await assistOnce({ home: tmpDir('centaur-home-'), stdin: 'x', system: 's', policy: policy(), claude: FAKE, env, timeoutMs: 20_000 });
    assert.equal(result.ok, true, JSON.stringify(result));
    return JSON.parse(fs.readFileSync(log, 'utf8')).configDir;
  };
  for (const given of ['.claude-work', path.join('..', '.claude-work'), '.']) {
    assert.equal(await configDir(given), path.resolve(given), given);
    // The same folder read here under its relative path is that folder, not another of its name.
    for (const roots of [[], [given], [path.resolve(given)]]) assert.equal(previewWith({ CLAUDE_CONFIG_DIR: given }, roots).folder, path.basename(path.resolve(given)), `${given} · ${roots}`);
  }
  const whole = `${path.join(tmpDir('centaur-login-'), '.claude-work')}${path.sep}`;
  assert.equal(await configDir(whole), whole, 'as it was written');
  if (!WINDOWS) assert.equal(await configDir(''), '');        // Windows has no empty variable
  assert.equal(await configDir(undefined), null);
});

// A provider's own key, and the switches that choose that provider (GROUND-TRUTH §8).
const PROVIDER_KEYS = {
  AWS_BEARER_TOKEN_BEDROCK: ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_MANTLE'],
  ANTHROPIC_FOUNDRY_API_KEY: ['CLAUDE_CODE_USE_FOUNDRY'], ANTHROPIC_FOUNDRY_AUTH_TOKEN: ['CLAUDE_CODE_USE_FOUNDRY'],
  ANTHROPIC_AWS_API_KEY: ['CLAUDE_CODE_USE_ANTHROPIC_AWS'],
};
// A variable that signs nothing in alone, and the one it counts with (the same section).
const PARTNERS = { ANTHROPIC_FEDERATION_RULE_ID: 'ANTHROPIC_ORGANIZATION_ID', CLAUDE_CODE_USE_GATEWAY: 'ANTHROPIC_BASE_URL' };
test('a preview names the variables of the run\'s environment that may sign it in before the folder\'s login does: their names and no value; and apart from them those that change where its requests go or what they carry. An empty one is not set', () => {
  const gateway = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_UNIX_SOCKET', 'ANTHROPIC_CUSTOM_HEADERS'];
  for (const name of CREDENTIAL_VARS.filter((n) => !Object.hasOwn(PROVIDER_KEYS, n) && !Object.hasOwn(PARTNERS, n))) {
    const p = previewWith({ CLAUDE_CONFIG_DIR: '/home/me/.claude-work', [name]: 'the-value-of-it' });
    assert.deepEqual([p.credentials, p.gateway], gateway.includes(name) ? [[], [name]] : [[name], []], name);
    assert.ok(!JSON.stringify(p).includes('the-value-of-it'), name);
    const empty = previewWith({ [name]: '' });
    assert.deepEqual([empty.credentials, empty.gateway], [[], []], `${name}, empty`);
  }
  assert.deepEqual(previewWith({ ANTHROPIC_API_KEY: 'a', PATH: '/bin', ANTHROPIC_AUTH_TOKEN: 'b' }).credentials, ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'], 'in the order Claude Code takes them');
  assert.deepEqual([previewWith({}).credentials, previewWith({}).gateway], [[], []]);
});

test('a preview names a provider\'s own key only where the run\'s environment chooses that provider: by the documentation, without its switch the key signs nothing in', () => {
  const switches = CREDENTIAL_VARS.filter((name) => name.startsWith('CLAUDE_CODE_USE_') && !Object.hasOwn(PARTNERS, name));
  for (const [key, own] of Object.entries(PROVIDER_KEYS)) {
    const named = (env) => previewWith({ [key]: 'the-value-of-it', ...env }).credentials;
    assert.deepEqual(named({}), [], `${key} alone`);
    assert.deepEqual(named({ ANTHROPIC_API_KEY: 'a' }), ['ANTHROPIC_API_KEY'], `${key} beside another login`);
    for (const on of switches) assert.deepEqual(named({ [on]: '1' }), own.includes(on) ? [on, key] : [on], `${key} with ${on}`);
    assert.deepEqual(named({ [own[0]]: '' }), [], `${key}, its switch empty`);
  }
});

test('a preview names the federation rule only beside the organization, and the gateway switch only beside the gateway\'s address: alone Claude Code does not use either', () => {
  for (const [name, partner] of Object.entries(PARTNERS)) {
    const named = (env) => previewWith({ [name]: 'the-value-of-it', ...env }).credentials;
    assert.deepEqual(named({}), [], `${name} alone`);
    assert.deepEqual(named({ [partner]: '' }), [], `${name}, ${partner} empty`);
    assert.deepEqual(named({ [partner]: 'x' }), [name], `${name} with ${partner}`);
    for (const other of Object.values(PARTNERS).filter((p) => p !== partner)) assert.deepEqual(named({ [other]: 'x' }), [], `${name} with ${other}`);
  }
  // On Windows a variable's name has no case, whichever way the shell spelled it; elsewhere it is another variable.
  const mixed = { ANTHROPIC_FEDERATION_RULE_ID: 'x', Anthropic_Organization_Id: 'x' };
  assert.deepEqual(['win32', 'linux'].map((platform) => namedOn(platform, mixed)[0]), [['ANTHROPIC_FEDERATION_RULE_ID'], []]);
});

// What says where a provider's requests go, its own address or the name its address is built from, and the switch that
// chooses that provider (GROUND-TRUTH §8).
const PROVIDER_ENDPOINTS = {
  ANTHROPIC_BEDROCK_BASE_URL: 'CLAUDE_CODE_USE_BEDROCK', ANTHROPIC_BEDROCK_MANTLE_BASE_URL: 'CLAUDE_CODE_USE_MANTLE',
  ANTHROPIC_VERTEX_BASE_URL: 'CLAUDE_CODE_USE_VERTEX',
  ANTHROPIC_FOUNDRY_BASE_URL: 'CLAUDE_CODE_USE_FOUNDRY', ANTHROPIC_FOUNDRY_RESOURCE: 'CLAUDE_CODE_USE_FOUNDRY',
  ANTHROPIC_AWS_BASE_URL: 'CLAUDE_CODE_USE_ANTHROPIC_AWS', ANTHROPIC_GOOGLE_CLOUD_BASE_URL: 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
};
test('a preview names a cloud provider\'s own address, or the resource its address is built from, among those that change where a run\'s requests go, only where the run\'s environment chooses that provider', () => {
  for (const [address, own] of Object.entries(PROVIDER_ENDPOINTS)) {
    const env = { [address]: 'https://the-value-of-it.example' };
    assert.deepEqual(named(env), [[], []], `${address} alone`);
    assert.deepEqual(named({ ...env, [own]: '1' }), [[own], [address]], `${address} with ${own}`);
    assert.ok(!JSON.stringify(previewWith({ ...env, [own]: '1' })).includes('the-value-of-it'), `${address}: its name and no value`);
    for (const other of Object.values(PROVIDER_ENDPOINTS).filter((s) => s !== own)) assert.deepEqual(named({ ...env, [other]: '1' }), [[other], []], `${address} with ${other}`);
    assert.deepEqual([named({ ...env, [own]: '' }), named({ [address]: '', [own]: '1' })], [[[], []], [[own], []]], `${address}, one of the two empty`);
  }
  // Every one at once, after the gateway's, and as Windows spells them.
  const all = { ...Object.fromEntries(Object.entries(PROVIDER_ENDPOINTS).flatMap(([address, own]) => [[address, 'x'], [own, '1']])), ANTHROPIC_BASE_URL: 'x' };
  assert.deepEqual(named(all)[1], ['ANTHROPIC_BASE_URL', ...Object.keys(PROVIDER_ENDPOINTS)]);
  // A project or a workspace is no part of the host, and a region only picks among the provider's own: none is named.
  assert.deepEqual(named({ CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_ANTHROPIC_AWS: '1', ANTHROPIC_VERTEX_PROJECT_ID: 'x', ANTHROPIC_AWS_WORKSPACE_ID: 'x', CLOUD_ML_REGION: 'x', AWS_REGION: 'x' })[1], []);
  const mixed = { Anthropic_Vertex_Base_Url: 'x', Claude_Code_Use_Vertex: '1' };
  assert.deepEqual(['win32', 'linux'].map((platform) => namedOn(platform, mixed)), [[['CLAUDE_CODE_USE_VERTEX'], ['ANTHROPIC_VERTEX_BASE_URL']], [[], []]]);
});

// The off values, in any letter case, are Claude Code's (GROUND-TRUTH §8). That blanks around one change nothing is not
// documented: it is read so here.
test('a provider switched off by its value is not named, nor its key or its address; whatever sets a variable for a program still sees it by its name', () => {
  const switches = CREDENTIAL_VARS.filter((name) => name.startsWith('CLAUDE_CODE_USE_'));
  const beside = (own) => Object.fromEntries([...Object.keys(PROVIDER_KEYS).filter((key) => PROVIDER_KEYS[key].includes(own)), ...Object.keys(PROVIDER_ENDPOINTS).filter((a) => PROVIDER_ENDPOINTS[a] === own)].map((name) => [name, 'x']));
  const partner = { ANTHROPIC_BASE_URL: 'x' };        // the gateway switch counts beside it alone
  for (const own of switches) {
    const env = { ...beside(own), ...partner };
    for (const off of ['0', 'false', 'no', 'off', 'FALSE', 'Off', 'nO', ' 0 ', '\tfalse', 'off ']) {
      assert.deepEqual(named({ ...env, [own]: off }), [[], ['ANTHROPIC_BASE_URL']], `${own}=${JSON.stringify(off)}`);
    }
    for (const on of ['1', 'true', 'yes', 'on', '00', 'none', 'false?']) assert.ok(named({ ...env, [own]: on })[0].includes(own), `${own}=${on}`);
  }
  // Another switch of the same key still counts, and only a switch is read by its value: a key may be any text.
  assert.deepEqual(named({ AWS_BEARER_TOKEN_BEDROCK: 'x', ANTHROPIC_BEDROCK_BASE_URL: 'x', CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_MANTLE: '1' }), [['CLAUDE_CODE_USE_MANTLE', 'AWS_BEARER_TOKEN_BEDROCK'], []]);
  assert.deepEqual(named({ ANTHROPIC_API_KEY: '0', ANTHROPIC_BASE_URL: 'no' }), [['ANTHROPIC_API_KEY'], ['ANTHROPIC_BASE_URL']]);
  const mixed = { claude_code_use_foundry: 'False', ANTHROPIC_FOUNDRY_API_KEY: 'x', ANTHROPIC_FOUNDRY_BASE_URL: 'x' };
  assert.deepEqual(namedOn('win32', mixed), [[], []]);
  // What a run is given and what is kept from one go by the name, whatever the value (GROUND-TRUTH §8).
  const contract = { platform: 'linux', configDir: '/home/me/.claude-work', centaurHome: '/home/me/.centaur' };
  for (const own of switches) {
    assert.deepEqual(credentialNames({ [own]: '0' }, contract), [own]);
    assert.deepEqual(allowListEnv({ [own]: '0' }, contract), { refused: 'pilot_env_credential', names: [own] });
    assert.ok(!Object.hasOwn(subtractEnv({ [own]: '0' }, contract), own), own);
  }
});

test('one run: its owner\'s pid file lies beside its directory, never in it, and the record is kept once', async () => {
  const home = tmpDir('centaur-home-');
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const kept = [];
  const out = await assistOnce({ home, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 20_000,
    env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: 'ok' }, keep: (r) => kept.push(r) });
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.deepEqual(seen.files, ['system.md'], 'the working directory holds only system.md');
  assert.ok(seen.parent.includes(`run-${out.uuid}.pid`), JSON.stringify(seen.parent));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].ok, true);
  assert.deepEqual(fs.readdirSync(path.join(home, 'assist')).filter((f) => f.startsWith('run-')), [], 'directory and pid file are gone');
});

test('a stop (killAll) ends a run at once: the child, its directory, its pid file and the state its id left — synchronously — and a "stopped" record', async () => {
  const home = tmpDir('centaur-home-');
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const kept = [];
  const going = assistOnce({ home, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 60_000,
    env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: 'hang-hard', FAKE_CLAUDE_STATE: home }, keep: (r) => kept.push(r) });
  await until(() => fs.existsSync(log), 'the fake to start');
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  const uuid = seen.argv[seen.argv.indexOf('--session-id') + 1];
  fs.mkdirSync(path.join(home, 'events'), { recursive: true });
  fs.writeFileSync(path.join(home, 'events', `${uuid}.jsonl`), '{}\n');
  assert.ok(fs.existsSync(seen.cwd) && fs.existsSync(path.join(home, 'sessions', uuid)));
  // Its pid file names this process as the index would judge it: pid, start and pid namespace.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'assist', `run-${uuid}.pid`), 'utf8')), { pid: process.pid, procStart: procStartOf(process.pid), pidNamespace: pidNamespace() });
  killAll();
  // Nothing is awaited between the stop and these checks: a process that exits right after killAll leaves nothing — but for
  // the run directory on Windows, which the dying child may still hold past removeRun's retries (its working directory): its
  // pid file goes last all the same, so the next run removes it (below).
  if (process.platform !== 'win32') assert.equal(fs.existsSync(seen.cwd), false, 'the run directory');
  assert.equal(fs.existsSync(path.join(home, 'assist', `run-${uuid}.pid`)), false, 'its pid file');
  assert.equal(fs.existsSync(path.join(home, 'sessions', uuid)), false, 'sessions/<uuid>');
  assert.equal(fs.existsSync(path.join(home, 'events', `${uuid}.jsonl`)), false, 'events/<uuid>.jsonl');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].error, 'stopped');
  const { result } = await ends(going, log, 'a run killAll stopped');
  assert.equal(result.error, 'stopped');
  assert.equal(kept.length, 1, 'kept once, not again when the child is reaped');
  await until(() => liveRuns() === 0, 'the child to go');
  if (fs.existsSync(seen.cwd)) {
    assert.equal(process.platform, 'win32', 'only on Windows does the run directory outlast killAll');
    await assistOnce({ home, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 20_000,
      env: { ...process.env, FAKE_CLAUDE_LOG: path.join(tmpDir('centaur-log-'), 'log.json'), FAKE_CLAUDE_MODE: 'ok' } });
    assert.equal(fs.existsSync(seen.cwd), false, 'the next run removed the run directory a dying child held');
  }
});

test('the next run removes a run directory whose owner is gone — with its pid file and the state its id left — and keeps one whose owner lives or cannot be judged from here', async () => {
  const home = tmpDir('centaur-home-');
  const base = path.join(home, 'assist');
  const DEAD = 999_999_001;
  const LIVE = 999_999_002;
  const HERE_NS = 'pid:[4026531836]';
  // Owners as a run's pid file records them: the pid, its start, its pid namespace.
  const owner = (pid, over = {}) => JSON.stringify({ pid, procStart: '500', pidNamespace: HERE_NS, ...over });
  const leftover = (uuid, pidFile) => {
    fs.mkdirSync(path.join(base, `run-${uuid}`), { recursive: true });
    fs.writeFileSync(path.join(base, `run-${uuid}`, 'system.md'), 's');
    if (pidFile !== null) fs.writeFileSync(path.join(base, `run-${uuid}.pid`), `${pidFile}\n`);
    fs.mkdirSync(path.join(home, 'sessions', uuid), { recursive: true });
    fs.mkdirSync(path.join(home, 'events'), { recursive: true });
    fs.writeFileSync(path.join(home, 'events', `${uuid}.jsonl`), '{}\n');
  };
  const A = '0a0a0a0a-0000-4000-8000-00000000000a'; // owner gone
  const B = '0b0b0b0b-0000-4000-8000-00000000000b'; // no pid file: half cleaned, or from before pid files
  const C = '0c0c0c0c-0000-4000-8000-00000000000c'; // owner alive
  const D = '0d0d0d0d-0000-4000-8000-00000000000d'; // a pid file whose directory is already gone
  const E = '0e0e0e0e-0000-4000-8000-00000000000e'; // its pid answers, but for a process that started at another time
  const F = '0f0f0f0f-0000-4000-8000-00000000000f'; // owner in another pid namespace: its pid means nothing here
  leftover(A, owner(DEAD)); leftover(B, null); leftover(C, owner(LIVE)); leftover(E, owner(LIVE, { procStart: '499' }));
  leftover(F, owner(DEAD, { pidNamespace: 'pid:[4026532000]' }));
  fs.writeFileSync(path.join(base, `run-${D}.pid`), `${owner(DEAD)}\n`);
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  await assistOnce({ home, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 20_000,
    env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: 'ok' },
    isAlive: (pid) => pid === LIVE, procStartOf: (pid) => (pid === LIVE ? '500' : null), pidNamespace: () => HERE_NS });
  for (const gone of [A, B, E]) {
    assert.equal(fs.existsSync(path.join(base, `run-${gone}`)), false, gone);
    assert.equal(fs.existsSync(path.join(base, `run-${gone}.pid`)), false, gone);
    assert.equal(fs.existsSync(path.join(home, 'sessions', gone)), false, gone);
    assert.equal(fs.existsSync(path.join(home, 'events', `${gone}.jsonl`)), false, gone);
  }
  assert.equal(fs.existsSync(path.join(base, `run-${D}.pid`)), false, 'a lone pid file of a gone owner');
  for (const [kept, what] of [[C, 'a live owner\'s run'], [F, 'a run whose owner is in another pid namespace']]) {
    assert.ok(fs.existsSync(path.join(base, `run-${kept}`)) && fs.existsSync(path.join(base, `run-${kept}.pid`)), `${what} is left alone`);
    assert.ok(fs.existsSync(path.join(home, 'sessions', kept)), what);
  }
});

test('the next run reads a bare pid file (the earlier format) by its pid, and takes a pid file whose pid no process can have (0, -1, past the safe integers) for no owner: that run is removed', async () => {
  const home = tmpDir('centaur-home-');
  const base = path.join(home, 'assist');
  const DEAD = 999_999_001;
  const LIVE = 999_999_002;
  const leftover = (uuid, pidFile) => {
    fs.mkdirSync(path.join(base, `run-${uuid}`), { recursive: true });
    fs.writeFileSync(path.join(base, `run-${uuid}`, 'system.md'), 's');
    fs.writeFileSync(path.join(base, `run-${uuid}.pid`), `${pidFile}\n`);
    fs.mkdirSync(path.join(home, 'sessions', uuid), { recursive: true });
  };
  const uuid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const removed = [
    ['a bare pid whose process is gone', `${DEAD}`],
    ['a bare 0', '0'],
    ['a bare -1', '-1'],
    ['bare digits past the safe integers', '99999999999999999999'],
    ['bare digits one past the safe integers', '9007199254740993'],
    ['a recorded pid 0', JSON.stringify({ pid: 0, procStart: '500', pidNamespace: null })],
    ['a recorded pid -1', JSON.stringify({ pid: -1, procStart: '500', pidNamespace: null })],
    ['a recorded pid past the safe integers', '{"pid":99999999999999999999,"procStart":"500","pidNamespace":null}'],
    ['a recorded pid one past the safe integers', '{"pid":9007199254740993,"procStart":"500","pidNamespace":null}'],
  ].map(([what, pidFile], i) => ({ what, pidFile, uuid: uuid(i + 1) }));
  const kept = { what: 'a bare pid whose process lives', uuid: uuid(99) };
  for (const r of removed) leftover(r.uuid, r.pidFile);
  leftover(kept.uuid, `${LIVE}`);
  // Every pid answers here but the gone one's — as `kill(0, 0)` and `kill(-1, 0)` answer on a real machine: whoever
  // asks about such a pid is told it lives, and the run it names would never be removed.
  const asked = [];
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  await assistOnce({ home, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 20_000,
    env: { ...process.env, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: 'ok' },
    isAlive: (pid) => { asked.push(pid); return pid !== DEAD; }, procStartOf: () => null, pidNamespace: () => null });
  for (const r of removed) {
    assert.equal(fs.existsSync(path.join(base, `run-${r.uuid}`)), false, `${r.what} (${r.pidFile}): its run is removed`);
    assert.equal(fs.existsSync(path.join(base, `run-${r.uuid}.pid`)), false, `${r.what}: its pid file`);
    assert.equal(fs.existsSync(path.join(home, 'sessions', r.uuid)), false, `${r.what}: what its id left`);
  }
  assert.ok(fs.existsSync(path.join(base, `run-${kept.uuid}`)) && fs.existsSync(path.join(base, `run-${kept.uuid}.pid`)), `${kept.what} is left alone`);
  assert.deepEqual(asked.filter((pid) => !(Number.isSafeInteger(pid) && pid > 0)), [], 'only a pid a process can have is asked about');
  assert.ok(asked.includes(LIVE) && asked.includes(DEAD), 'the bare pids were judged by their pid');
  // With this machine's own process table, as the checker found it: a pid file that reads 0.
  const real = tmpDir('centaur-home-');
  const zero = uuid(7);
  fs.mkdirSync(path.join(real, 'assist', `run-${zero}`), { recursive: true });
  fs.writeFileSync(path.join(real, 'assist', `run-${zero}`, 'system.md'), 's');
  fs.writeFileSync(path.join(real, 'assist', `run-${zero}.pid`), '0\n');
  await assistOnce({ home: real, stdin: 'digest\n', system: 's\n', policy: policy(), claude: FAKE, timeoutMs: 20_000,
    env: { ...process.env, FAKE_CLAUDE_LOG: path.join(tmpDir('centaur-log-'), 'log.json'), FAKE_CLAUDE_MODE: 'ok' } });
  assert.equal(fs.existsSync(path.join(real, 'assist', `run-${zero}`)), false, 'a leftover run whose pid file reads 0 is removed');
});

test('a .cmd is started as one command line through the shell, with no argument list: no DEP0190 on Node 24', async () => {
  const claude = { file: path.join(FIXTURES, WINDOWS ? 'fake-claude.cmd' : 'fake-claude.mjs'), kind: 'cmd' };
  const cmd = commandFor(claude, EXPECTED());
  assert.equal(cmd.shell, true);
  assert.equal(cmd.args, undefined, 'no argument list goes with shell: true');
  assert.equal(cmd.file, `"${claude.file}" ${EXPECTED().map((a) => (a === '' || /[\s,;=&|<>^()]/.test(a) ? `"${a}"` : a)).join(' ')}`, 'quoted as before');
  // The spawn it makes: the line and the options, nothing between them.
  const calls = [];
  const spy = (...a) => { calls.push(a); throw Object.assign(new Error('not started'), { code: 'ENOENT' }); };
  await runAssist({ stdin: 'x', policy: policy(), claude, cwd: tmpDir(), sessionUuid: UUID, spawn: spy, timeoutMs: 1000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 2, 'spawn(line, options)');
  assert.equal(typeof calls[0][0], 'string');
  assert.equal(calls[0][1].shell, true);
  // And a real run emits no deprecation warning.
  const warnings = [];
  const onWarning = (w) => warnings.push(w);
  process.on('warning', onWarning);
  try {
    const { result } = await fakeRun({ claude });
    assert.equal(result.ok, true, JSON.stringify(result));
    await new Promise((r) => setImmediate(r));
  } finally { process.off('warning', onWarning); }
  assert.deepEqual(warnings.filter((w) => w.name === 'DeprecationWarning').map((w) => w.code), []);
});

test('ARCHITECTURE names every module of src/store and src/core that the assisting session loads, and every one of src/core that the server does', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const codeOf = (dir) => fs.readdirSync(path.join(root, 'src', dir), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(root, 'src', dir, f), 'utf8')).join('\n');
  const code = codeOf('assist');
  const doc = fs.readFileSync(path.join(root, 'docs', 'ARCHITECTURE.md'), 'utf8');
  const said = /`assist`는 `store`의 (\S+)와 `core`의 (\S+)를 가져온다/.exec(doc) ?? [];
  for (const [i, dir] of ['store', 'core'].entries()) {
    const loaded = new Set([...code.matchAll(new RegExp(`from '\\.\\./${dir}/([^']+)\\.js'`, 'g'))].map(([, name]) => name));
    assert.deepEqual((said[i + 1] ?? '').split('·').map((name) => name.replaceAll('`', '')).sort(), [...loaded].sort(), dir);
  }
  const served = /`server`는 `store`의 \S+와 `core`의 (\S+), `assist`의/.exec(doc)?.[1] ?? '';
  const loaded = new Set([...codeOf('server').matchAll(/(?:from|import\()\s*'(?:\.\.\/)+core\/([^']+)\.js'/g)].map(([, name]) => name));
  assert.deepEqual(served.split('·').map((name) => name.replaceAll('`', '')).sort(), [...loaded].sort(), 'server');
});
