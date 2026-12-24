// `centaur brief` (src/cli/brief.js): only at a terminal, only with assist.enabled, never more than the hourly cap;
// it shows what it would send, sends only on the confirm code typed by a person, and frames what comes back as an
// opinion. Driven here through stand-in terminal streams and a clock the test moves; the fake `claude` answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fake, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { runBrief } from '../../src/cli/brief.js';
import { OPTIONS } from '../../src/cli/args.js';
import { liveRuns } from '../../src/assist/run.js';
import { AssistLog, sessionScope } from '../../src/store/assistlog.js';
import { CREDENTIAL_VARS } from '../../src/core/pilot/env.js';
import { CONFIRM_QUIET_MS } from '../../src/core/keymap.js';
import { previewRows, answerRows, sectionsOf, metaOf } from '../../src/cli/brief.js';
import { cells } from '../../src/cli/term.js';
// The page card says a duration with format.js dur(), which loads the DOM's lib.js and cannot load here; words.js dur()
// rounds the same way into the same i18n words (t.lt1s, t.s, t.ms, t.hm), and the literal words are checked below too.
import { dur as pageDur } from '../../web/js/words.js';
import { State } from '../../src/store/state.js';
import { setLang, t } from '../../web/js/i18n.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, '..', 'fixtures', process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.mjs');

/**
 * A terminal the test types into and reads: raw-mode input, an output that keeps everything written. `gone()` makes it
 * a terminal that went away: every write after it fails (EIO), as the reads do.
 */
function terminal({ tty = true } = {}) {
  const inp = new PassThrough();
  inp.isTTY = tty;
  inp.setRawMode = () => inp;
  let text = '';
  let dead = false;
  const eio = () => Object.assign(new Error('write EIO'), { code: 'EIO' });
  const out = new Writable({ write(chunk, _enc, cb) { if (dead) { cb(eio()); return; } text += chunk.toString(); cb(); } });
  out.isTTY = tty; out.columns = 100; out.rows = 30;
  const clock = { t: T0 };
  const gone = () => { dead = true; inp.emit('error', Object.assign(new Error('read EIO'), { code: 'EIO' })); };
  return { inp, out, err: out, now: () => clock.t, clock, gone, text: () => text, plain: () => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '') };
}
const until = async (check, what) => {
  for (let i = 0; i < 600; i += 1) { if (check()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`waited for ${what}`);
};
/** Types one key, a moment after the last one (a key that follows another within a few milliseconds is a burst, and refused). */
const key = async (term, data) => { term.clock.t += 300; term.inp.write(data); await new Promise((r) => setTimeout(r, 30)); };
/** Waits for the confirm code, then types it. */
async function confirm(term) {
  term.clock.t += CONFIRM_QUIET_MS + 100;
  await until(() => /\[\s*([2-9]{3})\s*\]/.test(term.plain()), 'the confirm code');
  const code = /\[\s*([2-9]{3})\s*\]/.exec(term.plain())[1];
  for (const d of code) await key(term, d);
}
function home({ enabled = true, runs = [], assist = {} } = {}) {
  const dir = tmpDir('centaur-home-');
  policy(dir, { enabled, ...assist });
  if (runs.length) { fs.mkdirSync(path.join(dir, 'assist'), { recursive: true }); fs.writeFileSync(path.join(dir, 'assist', 'runs.json'), JSON.stringify({ runs })); }
  return dir;
}
const policy = (dir, assist) => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ assist }));
/**
 * Gives the test a temp folder of its own (TMPDIR, TEMP, TMP) until it ends, so the --demo scratch made in it is this
 * run's alone. @returns {() => string[]} the --demo scratch directories in it now
 */
function ownTmp(t) {
  const dir = tmpDir('centaur-tmp-');
  const saved = Object.fromEntries(['TMPDIR', 'TEMP', 'TMP'].map((k) => [k, process.env[k]]));
  for (const k of Object.keys(saved)) process.env[k] = dir;
  t.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  assert.equal(os.tmpdir(), dir);
  return () => fs.readdirSync(dir).filter((n) => n.startsWith('centaur-brief-'));
}
const ASSISTLOG = pathToFileURL(path.join(HERE, '..', '..', 'src', 'store', 'assistlog.js')).href;
/** Another process that takes the run lock of `dir` and holds it until it is killed. */
async function holder(dir) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { AssistLog } = await import(${JSON.stringify(ASSISTLOG)});
    new AssistLog(${JSON.stringify(dir)}).lock(Date.now());
    process.stdout.write('held\\n');
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', (c) => reject(new Error(`holder exited ${c}`))); });
  return child;
}
function claudeRoot() {
  const root = tmpDir('centaur-claude-');
  const s = fake({ cwd: '/work/shop-api' }).prompt('결제 모듈을 고쳐줘').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('고쳤습니다');
  writeTree(root, [s]);
  return { root, id: s.id };
}
/** This process's environment less the credential variables of the shell the tests run in, which a preview would name. */
const envWith = (over = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !CREDENTIAL_VARS.includes(k.toUpperCase()))), CENTAUR_CLAUDE: FAKE, FAKE_CLAUDE_MODE: 'ok', ...over });
/** Whether this machine lets the test make a symbolic link: Windows asks for a privilege or Developer Mode. */
const LINKS = (() => {
  const dir = tmpDir('centaur-link-');
  try { fs.symlinkSync(path.join(dir, 'to'), path.join(dir, 'from')); return true; } catch (err) { if (process.platform === 'win32') return false; throw err; }
})();

test('brief refuses without a terminal, and has no --yes', async () => {
  const term = terminal({ tty: false });
  const code = await runBrief({ demo: true, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith(), lang: 'en' });
  assert.equal(code, 2);
  assert.match(term.plain(), /terminal/i);
  assert.ok(!OPTIONS.brief.booleans.includes('yes') && !OPTIONS.brief.values.includes('yes'));
});

test('brief refuses without assist.enabled, and says how to turn it on', async () => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const code = await runBrief({ session: id, root: [root], home: home({ enabled: false }), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith(), lang: 'en' });
  assert.equal(code, 2);
  assert.match(term.plain(), /assist\.enabled/);
});

test('brief refuses over the hourly cap', async () => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const runs = Array.from({ length: 6 }, (_, i) => T0 - 60_000 * (i + 1));
  const code = await runBrief({ session: id, root: [root], home: home({ runs }), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith(), lang: 'en' });
  assert.equal(code, 2);
  assert.match(term.plain(), /6/);
});

test('brief --demo: shows what it sends, sends on the code, and prints a framed opinion; the cap and its count are the real state directory\'s', async () => {
  const term = terminal();
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const real = home();
  const done = runBrief({ demo: true, home: real, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log }), lang: 'ko' });
  await until(() => term.plain().includes('도구 없음 · 기록 남기지 않음'), 'the preview');
  const shown = term.plain();
  assert.match(shown, /sha [0-9a-f]{12}/);
  assert.match(shown, /가림 \d+/);
  await confirm(term);
  assert.equal(await done, 0);
  const out = term.plain();
  assert.match(out, /조언 · 모델 의견 — 증거가 아닙니다/);
  assert.match(out, /추정/);
  assert.match(out, /T1/);
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.equal(seen.argv[seen.argv.indexOf('--tools') + 1], '');
  assert.equal(liveRuns(), 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(real, 'assist', 'runs.json'), 'utf8')).runs.length, 1, 'the run counts against the real hourly cap');
  assert.equal(seen.centaurHome, path.resolve(real), 'the assisting session is told the state directory in use');
  assert.equal(fs.existsSync(path.join(real, 'assist', 'run.lock')), false);
});

test('brief --demo honours the real state directory: off there is off, and its hourly cap holds', async () => {
  const off = terminal();
  const real = home({ enabled: false });
  assert.equal(await runBrief({ demo: true, home: real, inp: off.inp, out: off.out, err: off.err, now: off.now, env: envWith(), lang: 'en' }), 2);
  assert.match(off.plain(), /assist\.enabled/);
  assert.ok(off.plain().includes(path.join(real, 'config.json')), 'it names the policy file to change');
  const full = terminal();
  const runs = Array.from({ length: 6 }, (_, i) => T0 - 60_000 * (i + 1));
  assert.equal(await runBrief({ demo: true, home: home({ runs }), inp: full.inp, out: full.out, err: full.err, now: full.now, env: envWith(), lang: 'en' }), 2);
  assert.match(full.plain(), /6/);
});

test('brief: the assisting session is told the state directory in use (--home), whatever the environment says', async () => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const h = home();
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const done = runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log, CENTAUR_HOME: tmpDir('centaur-other-') }), lang: 'en' });
  await until(() => term.plain().includes('no tools'), 'the preview');
  assert.match(term.plain(), /settings user\b/, 'the setting sources it runs with are shown');
  await confirm(term);
  assert.equal(await done, 0);
  assert.equal(JSON.parse(fs.readFileSync(log, 'utf8')).centaurHome, path.resolve(h));
  assert.equal(new AssistLog(h).list(sessionScope(id)).length, 1);
});

test('brief: in the pager, Esc and Ctrl+C end without sending; q goes back to the confirm', async () => {
  for (const end of ['\u001b', '\u0003']) {
    const term = terminal();
    const { root, id } = claudeRoot();
    const log = path.join(tmpDir('centaur-log-'), 'log.json');
    const done = runBrief({ session: id, root: [root], home: home(), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log }), lang: 'ko' });
    await until(() => term.plain().includes('도구 없음'), 'the preview');
    await key(term, 'v');
    await until(() => term.plain().includes('## 상태'), 'the digest page');
    await key(term, end);
    assert.equal(await done, 1, JSON.stringify(end));
    assert.equal(fs.existsSync(log), false, 'nothing was sent');
    assert.match(term.plain(), /보내지 않고 끝냈습니다/);
  }
  const term = terminal();
  const { root, id } = claudeRoot();
  const done = runBrief({ session: id, root: [root], home: home(), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith(), lang: 'ko' });
  await until(() => term.plain().includes('도구 없음'), 'the preview');
  await key(term, 'v');
  await until(() => term.plain().includes('## 상태'), 'the digest page');
  await key(term, 'q');
  await confirm(term);
  assert.equal(await done, 0, 'back at the confirm, the code sends');
});

test('brief: v pages the digest, Esc cancels and nothing is sent', async () => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const done = runBrief({ session: id.slice(0, 8), root: [root], home: home(), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log }), lang: 'ko' });
  await until(() => term.plain().includes('도구 없음'), 'the preview');
  await key(term, 'v');
  await until(() => term.plain().includes('## 상태'), 'the digest page');
  await key(term, 'q');
  await key(term, '\u001b');
  assert.equal(await done, 1);
  assert.equal(fs.existsSync(log), false, 'nothing was sent');
});

test('brief: Ctrl+C during a run kills it', async () => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const done = runBrief({ session: id, root: [root], home: home(), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_MODE: 'hang' }), lang: 'en' });
  await until(() => term.plain().includes('no tools'), 'the preview');
  await confirm(term);
  await until(() => liveRuns() === 1, 'the run to start');
  await key(term, '\u0003');
  assert.equal(await done, 1);
  assert.equal(liveRuns(), 0);
  assert.match(term.plain(), /stopped/i);
});

test('centaur brief <session>: the session may come first, and the command is in the help', () => {
  const BIN = path.join(HERE, '..', '..', 'bin', 'centaur.js');
  const env = { ...process.env, CENTAUR_HOME: tmpDir(), CLAUDE_CONFIG_DIR: tmpDir(), CENTAUR_LANG: 'en' };
  // Without a terminal it is refused for that, not for the word: the word became --session.
  const r = spawnSync(process.execPath, [BIN, 'brief', 'abc123', '--kind', 'decide'], { env, encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /centaur brief: .*terminal/i);
  assert.doesNotMatch(r.stderr, /unexpected argument/);
  const two = spawnSync(process.execPath, [BIN, 'brief', 'abc', 'def'], { env, encoding: 'utf8' });
  assert.equal(two.status, 2);
  assert.match(two.stderr, /unexpected argument "def"/, 'only the first word may stand for --session');
  const help = spawnSync(process.execPath, [BIN, '--help'], { env, encoding: 'utf8' });
  assert.match(help.stdout, /^ {2}centaur brief <session> \[options\] {2}Ask the assisting session for a briefing \(opt-in, shows what it sends first\)$/m);
});

// ── what is checked again when the code is typed ───────────────────────────────────────────────────────────

test('brief re-checks when the code is typed: a policy changed since the preview, the assisting session turned off (or off and on again), the policy file changed in any way, or the cap reached send nothing', async () => {
  const runs = Array.from({ length: 6 }, (_, i) => T0 - 60_000 * (i + 1));
  const cases = [
    ['changed', (h) => policy(h, { enabled: true, maxUsdPerRun: 2 }), /assist\.maxUsdPerRun/],
    ['changed', (h) => policy(h, { enabled: true, model: 'other-model' }), /assist\.model/],
    ['off', (h) => policy(h, { enabled: false }), /assist\.enabled/],
    // Off and on again: the policy reads as it did at the preview, but it was written since (each write seconds apart).
    ['off and on', (h) => { const at = Date.now() / 1000; for (const [enabled, s] of [[false, 5], [true, 10]]) { policy(h, { enabled }); fs.utimesSync(path.join(h, 'config.json'), at + s, at + s); } }, /policy file .* changed after the preview/],
    ['cap', (h) => { fs.mkdirSync(path.join(h, 'assist'), { recursive: true }); fs.writeFileSync(path.join(h, 'assist', 'runs.json'), JSON.stringify({ runs })); }, /6/],
  ];
  // Only its permissions changed, not a byte: refused all the same, in words that do not claim a write. (chmod on Windows
  // only flips the read-only flag.)
  if (process.platform !== 'win32') cases.push(['permissions', (h) => fs.chmodSync(path.join(h, 'config.json'), 0o600), /changed after the preview \(written, replaced, or its permissions changed\)/]);
  for (const [what, change, says] of cases) {
    const term = terminal();
    const { root, id } = claudeRoot();
    const h = home();
    const log = path.join(tmpDir('centaur-log-'), 'log.json');
    const done = runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log }), lang: 'en' });
    await until(() => term.plain().includes('no tools'), 'the preview');
    change(h);
    await confirm(term);
    assert.equal(await done, 2, what);
    assert.match(term.plain(), says, what);
    assert.equal(fs.existsSync(log), false, `${what}: nothing was sent`);
    assert.equal(fs.existsSync(path.join(h, 'assist', 'run.lock')), false, `${what}: the lock was let go`);
    if (what !== 'cap') assert.equal(fs.existsSync(path.join(h, 'assist', 'runs.json')), false, `${what}: nothing was counted`);
    assert.ok(term.text().includes('\u001b[?2004l'), `${what}: the terminal is given back`);
  }
});

test('brief: a policy file that is a symbolic link, pointed at an "off" file after the preview and back again, sends nothing', { skip: !LINKS && 'symbolic links need a privilege (or Developer Mode) on Windows' }, async () => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const h = tmpDir('centaur-home-');
  const dot = tmpDir('centaur-dotfiles-');
  const onFile = path.join(dot, 'assist-on.json');
  const offFile = path.join(dot, 'assist-off.json');
  fs.writeFileSync(onFile, JSON.stringify({ assist: { enabled: true } }));
  fs.writeFileSync(offFile, JSON.stringify({ assist: { enabled: false } }));
  const link = path.join(h, 'config.json');
  const point = (to) => { fs.rmSync(link, { force: true }); fs.symlinkSync(to, link); };
  point(onFile);
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const done = runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log }), lang: 'en' });
  await until(() => term.plain().includes('no tools'), 'the preview');
  point(offFile);
  point(onFile);
  await confirm(term);
  assert.equal(await done, 2);
  assert.match(term.plain(), /policy file .* changed after the preview/);
  assert.equal(fs.existsSync(log), false, 'nothing was sent');
  assert.equal(fs.existsSync(path.join(h, 'assist', 'runs.json')), false, 'nothing was counted');
});

test('brief: a run already going from this state directory (another process holds the lock) is refused in words', async (t) => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const h = home();
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const child = await holder(h);
  t.after(() => child.kill('SIGKILL'));
  const done = runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log }), lang: 'en' });
  await until(() => term.plain().includes('no tools'), 'the preview');
  await confirm(term);
  assert.equal(await done, 2);
  assert.match(term.plain(), /already running/i);
  assert.equal(fs.existsSync(log), false);
  assert.equal(fs.existsSync(path.join(h, 'assist', 'runs.json')), false, 'nothing was counted');
});

test('brief: a run lock taken in another pid namespace is held — refused in words that name the file and doctor', async () => {
  for (const [lang, words] of [['en', /another pid namespace/], ['ko', /pid 네임스페이스/]]) {
    const term = terminal();
    const { root, id } = claudeRoot();
    const h = home();
    const log = path.join(tmpDir('centaur-log-'), 'log.json');
    // Its pid is gone from here, which says nothing about a process in another namespace (a container, the host).
    const file = path.join(h, 'assist', 'run.lock');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '0']).pid, token: 'x', at: T0, procStart: '1', pidNamespace: 'pid:[1]' }));
    const done = runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log }), lang });
    await until(() => term.plain().includes(lang === 'en' ? 'no tools' : '도구 없음'), 'the preview');
    await confirm(term);
    assert.equal(await done, 2);
    // Read as one line: the terminal wraps the words at its width.
    const said = term.plain().replace(/\s+/g, ' ');
    assert.match(said, words);
    assert.ok(term.plain().replace(/\s+/g, '').includes(file.replace(/\s+/g, '')), `${lang}: names the file`);
    assert.match(said, /centaur doctor/);
    assert.equal(fs.existsSync(log), false, `${lang}: nothing was sent`);
    assert.ok(fs.existsSync(file), `${lang}: the lock is left where it is`);
    assert.equal(fs.existsSync(path.join(h, 'assist', 'runs.json')), false, `${lang}: nothing was counted`);
  }
});

test('brief: runs.json that cannot be read refuses before anything, naming the file', async () => {
  for (const plant of [(f) => fs.writeFileSync(f, '{"runs": ['), (f) => fs.mkdirSync(f)]) {
    const term = terminal();
    const { root, id } = claudeRoot();
    const h = home();
    fs.mkdirSync(path.join(h, 'assist'));
    const file = path.join(h, 'assist', 'runs.json');
    plant(file);
    assert.equal(await runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith(), lang: 'en' }), 2);
    assert.ok(term.plain().includes(file), term.plain());
  }
});

// ── a send that fails, a stop, a terminal that goes away ───────────────────────────────────────────────────

test('brief: anything that fails at send ends it cleanly — words, the terminal given back, the --demo scratch removed, exit 1', async (t) => {
  const scratches = ownTmp(t);
  for (const demo of [false, true]) {
    const term = terminal();
    const { root, id } = claudeRoot();
    const h = home();
    const log = path.join(tmpDir('centaur-log-'), 'log.json');
    const where = demo ? { demo: true } : { session: id, root: [root] };
    const done = runBrief({ ...where, home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log }), lang: 'en' });
    await until(() => term.plain().includes('no tools'), 'the preview');
    assert.equal(scratches().length, demo ? 1 : 0);
    fs.writeFileSync(path.join(h, 'assist'), 'not a directory');
    await confirm(term);
    assert.equal(await done, 1, `demo ${demo}`);
    assert.match(term.plain(), /could not send/i);
    assert.ok(term.text().includes('\u001b[?2004l'), 'the terminal is given back');
    assert.equal(fs.existsSync(log), false, 'nothing was sent');
    assert.deepEqual(scratches(), [], 'no scratch left');
  }
});

test('brief: a stop (a signal) during a run removes what it made at once, keeps a "stopped" record and lets go of the lock', async () => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const h = home();
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  let stop = null;
  const done = runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: 'hang-hard' }), lang: 'en', onStop: (fn) => { stop = fn; } });
  await until(() => term.plain().includes('no tools'), 'the preview');
  await confirm(term);
  await until(() => fs.existsSync(log), 'the run to start');
  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.ok(fs.existsSync(seen.cwd));
  const stopping = stop();
  // Synchronously, before the stop is awaited.
  assert.equal(fs.existsSync(seen.cwd), false, 'the run directory is gone');
  assert.equal(fs.existsSync(path.join(h, 'assist', 'run.lock')), false, 'the lock is let go');
  assert.deepEqual(new AssistLog(h).list(sessionScope(id)).map((r) => r.error), ['stopped']);
  await stopping;
  assert.equal(await done, 1);
  await until(() => liveRuns() === 0, 'the child to go');
  assert.deepEqual(fs.readdirSync(path.join(h, 'assist')).filter((n) => n.startsWith('run-')), []);
});

test('brief: a terminal that went away (EIO) while it asks does not crash it; the --demo scratch is removed', async (t) => {
  const scratches = ownTmp(t);
  const term = terminal();
  let stop = null;
  const done = runBrief({ demo: true, home: home(), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith(), lang: 'en', onStop: (fn) => { stop = fn; } });
  await until(() => term.plain().includes('no tools'), 'the preview');
  assert.equal(scratches().length, 1, 'the demo made its scratch here');
  term.gone();
  await new Promise((r) => setTimeout(r, 50));
  await stop();
  assert.equal(await done, 1);
  assert.deepEqual(scratches(), [], 'no scratch left');
});

/** The rows of a renderer as the terminal shows them without colour; the terminal's lines, each after its last \r. */
const plainRows = (rows) => rows.map((r) => r.pieces.map((p) => p[1]).join(''));
const linesOf = (text) => text.split('\n').map((l) => l.slice(l.lastIndexOf('\r') + 1));
/** Where `block` stands in `lines` as consecutive lines, or -1. */
const findBlock = (lines, block) => lines.findIndex((_, i) => block.every((b, j) => lines[i + j] === b));

test('brief draws what it sends and what came back with the brief window\'s renderer: previewRows, then answerRows with every section open (R-P12-7)', async () => {
  for (const [mode, text] of [['ok', 'T1: 일이 시작됐다 [T1]\n\n## 위험\n- 테스트가 빠짐 [T1]\n- 롤백 없음\n## 다음\n- 테스트 먼저'], ['exit1', null]]) {
    const term = terminal();
    const { root, id } = claudeRoot();
    const h = home();
    const log = path.join(tmpDir('centaur-log-'), 'log.json');
    const done = runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_MODE: mode, CLAUDE_CONFIG_DIR: root, ...(text ? { FAKE_CLAUDE_TEXT: text } : {}) }), lang: 'ko' });
    await until(() => term.plain().includes('도구 없음'), 'the preview');
    await confirm(term);
    assert.equal(await done, mode === 'ok' ? 0 : 1, mode);
    setLang('ko');
    const lines = linesOf(term.plain());
    const kept = new AssistLog(h).list(sessionScope(id))[0];
    const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
    const policy = new State(h).config().assist;
    // What it sends: the window's preview rows, with the session's project and id under the title.
    const preview = plainRows(previewRows({
      kind: 'brief', basis: kept.basis, chars: seen.stdin.length, masked: Number(/가림 (\d+)/.exec(term.plain())[1]), sha: kept.sha, model: policy.model,
      maxUsd: policy.maxUsdPerRun, timeoutSec: policy.timeoutSec, settingSources: policy.settingSources, maxRunsPerHour: policy.maxRunsPerHour, runsLeft: policy.maxRunsPerHour,
      folder: path.basename(root),
    }, { cols: 100 }));
    const at = findBlock(lines, preview.slice(0, 1));
    assert.ok(at >= 0, `${mode}: the preview's title\n${lines.join('\n')}`);
    assert.match(lines[at + 1], new RegExp(`${id}`), `${mode}: the session under the title`);
    assert.deepEqual(lines.slice(at + 2, at + 1 + preview.length), preview.slice(1), `${mode}: the rest of the preview, row for row`);
    // What came back: the window's answer rows, every section open, ending the output.
    const answer = plainRows(answerRows(kept, { cols: 100, open: new Set(sectionsOf(kept.text).map((_, i) => i)) }));
    const tail = lines.filter((l) => l !== '');
    assert.deepEqual(tail.slice(-answer.length), answer, `${mode}: the answer, row for row\n${lines.join('\n')}`);
    if (mode === 'ok') assert.ok(answer.some((r) => r.includes('▾ 위험')) && answer.some((r) => r.includes('롤백 없음')), 'every section is shown open');
    else assert.ok(answer.some((r) => r.includes('claude가 답 없이 끝났습니다')), 'a failure is said inside the frame');
  }
});

test('brief from a shell whose CLAUDE_CONFIG_DIR is another account\'s folder: it reads that folder alone, names it before it sends, and starts claude with it — the fleet briefing too', async () => {
  const base = tmpDir('centaur-two-');
  const work = path.join(base, '.claude-work');
  const s = fake({ cwd: '/work/acme' }).prompt('WORKMARK 회사 계획을 정리해줘').end('끝');
  writeTree(work, [s]);
  writeTree(path.join(base, '.claude'), [fake({ cwd: '/work/diary' }).prompt('PERSONALMARK 일기 앱을 고쳐줘').end('끝')]);
  for (const [of, lang, said] of [
    [{ session: s.id }, 'ko', '보내는 곳: Claude Code가 쓰는 계정과 API(설정 폴더 .claude-work)'],
    [{ fleet: true }, 'en', 'Sent to: the account and API Claude Code uses (configuration folder .claude-work)'],
  ]) {
    const term = terminal();
    const log = path.join(tmpDir('centaur-log-'), 'log.json');
    const done = runBrief({ ...of, home: home(), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log, CLAUDE_CONFIG_DIR: work }), lang });
    await until(() => term.plain().includes('sha '), 'the preview');
    const shown = term.plain();
    await confirm(term);
    assert.equal(await done, 0);
    assert.ok(shown.includes(said), `${said}\n${shown}`);
    const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
    assert.equal(seen.configDir, work);
    assert.deepEqual(['WORKMARK', 'PERSONALMARK'].map((m) => seen.stdin.includes(m)), [true, false]);
  }
});

test('brief that reads two folders of one last name (--root twice) calls the one whose login it uses by the folder above it too', async () => {
  const base = tmpDir('centaur-two-');
  const roots = ['personal', 'work'].map((name) => path.join(base, name, '.claude'));
  roots.forEach((root, i) => writeTree(root, [fake({ cwd: `/work/p${i}` }).prompt('고쳐줘').end('끝')]));
  for (const [i, name] of [[0, 'personal/.claude'], [1, 'work/.claude']]) {
    const term = terminal();
    const done = runBrief({ fleet: true, root: roots, home: home(), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ CLAUDE_CONFIG_DIR: roots[i] }), lang: 'ko' });
    await until(() => term.plain().includes('sha '), 'the preview');
    await key(term, '\u001b');
    assert.equal(await done, 1);
    assert.ok(term.plain().includes(`보내는 곳: Claude Code가 쓰는 계정과 API(설정 폴더 ${name})`), term.plain());
  }
});

test('brief from a shell that has credential variables set says so under where it sends, by their names, before it sends', async () => {
  const { root, id } = claudeRoot();
  for (const [lang, to, said, gateway] of [
    ['ko', '보내는 곳: Claude Code가 쓰는 계정과 API(설정 폴더 .claude-work)', '이 실행이 받는 환경 변수 ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY이(가) 그 폴더의 로그인보다 먼저 쓰일 수 있음',
      '이 실행이 받는 환경 변수 ANTHROPIC_BASE_URL, ANTHROPIC_CUSTOM_HEADERS이(가) 요청이 가는 주소나 요청의 헤더를 바꿀 수 있음'],
    ['en', 'Sent to: the account and API Claude Code uses (configuration folder .claude-work)', 'The run\'s environment has ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY, which may be used before that folder\'s login',
      'The run\'s environment has ANTHROPIC_BASE_URL, ANTHROPIC_CUSTOM_HEADERS, which may change the address its requests go to or the headers they carry'],
  ]) {
    const shownWith = async (over) => {
      const term = terminal();
      const done = runBrief({ session: id, root: [root], home: home(), inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ CLAUDE_CONFIG_DIR: '/home/me/.claude-work', ...over }), lang });
      await until(() => term.plain().includes('sha '), 'the preview');
      await key(term, '\u001b');
      assert.equal(await done, 1);
      return linesOf(term.plain());
    };
    const lines = await shownWith({ ANTHROPIC_API_KEY: 'the-value-of-it', ANTHROPIC_AUTH_TOKEN: 'the-other-value' });
    const at = lines.findIndex((l) => l.startsWith(to));
    assert.ok(at >= 0, lines.join('\n'));
    // The sentence is a row of its own right after where it sends, wrapped where the terminal is narrower than it.
    assert.equal(lines.slice(at).join(' ').split(said).length, 2, lines.join('\n'));
    assert.ok(!lines.join('\n').includes('the-value-of-it') && !lines.join('\n').includes('the-other-value'));
    // A gateway's address and headers are no login: a sentence of their own says what they change, and no value of theirs.
    const through = (await shownWith({ ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_CUSTOM_HEADERS: 'X-Team: the-value-of-it' })).join(' ');
    assert.equal(through.split(gateway).length, 2, through);
    assert.doesNotMatch(through, /그 폴더의 로그인|that folder's login|127\.0\.0\.1|the-value-of-it/);
    assert.doesNotMatch((await shownWith({ ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: '' })).join(' '), /이 실행이 받는|The run's environment/, 'none set: nothing is said');
  }
  setLang('ko');
});

test('a preview that names no configuration folder (an older tower\'s) says where it goes without one', () => {
  for (const [lang, bare, named] of [
    ['ko', '보내는 곳: Claude Code가 쓰는 계정과 API', '보내는 곳: Claude Code가 쓰는 계정과 API(설정 폴더 .claude)'],
    ['en', 'Sent to: the account and API Claude Code uses', 'Sent to: the account and API Claude Code uses (configuration folder .claude)'],
  ]) {
    setLang(lang);
    const p = { kind: 'brief', chars: 10, masked: 0, sha: 'ab', maxUsd: 0.5, timeoutSec: 120, settingSources: 'user' };
    const rows = (over) => plainRows(previewRows({ ...p, ...over }, { cols: 120 }));
    assert.ok(rows({}).includes(bare), rows({}).join('\n'));
    assert.ok(rows({ folder: '.claude' }).includes(named), rows({ folder: '.claude' }).join('\n'));
  }
  setLang('ko');
});

test('an answer\'s facts say how long it took and who sent it in the words the page card uses (E-L4)', () => {
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const ms of [29, 499, 500, 4200, 61_000, 3_700_000]) {
        const facts = metaOf({ model: 'm', costUsd: 0.0123, ms, by: 'terminal', citations: { total: 2, missing: 0 }, basis: { turn: 1 } });
        assert.ok(facts.includes(pageDur(ms)), `${lang} ${ms}: ${JSON.stringify(facts)} says ${pageDur(ms)}, as the page does`);
        assert.ok(!facts.some((f) => /^\d+\.\ds$/.test(f)), `${lang} ${ms}: no seconds of the terminal's own: ${JSON.stringify(facts)}`);
        assert.equal(facts.at(-1), t('nt.as.by', { by: 'terminal' }), `${lang}: the sender last, as on the page`);
      }
      assert.ok(metaOf({ ms: 29 }).includes(lang === 'ko' ? '1초 미만' : '<1s'), `${lang}: below one second is the page's word`);
      // What the page leaves out, the terminal leaves out: no time it does not have, no sender it was not told.
      const none = metaOf({ model: 'm', costUsd: null });
      assert.ok(!none.some((f) => /\ds$|초$|미만/.test(f)), JSON.stringify(none));
      assert.ok(!none.includes(t('nt.as.by', { by: '' })), JSON.stringify(none));
    }
  } finally { setLang('ko'); }
});

test('the answer is printed in the terminal\'s own alphabet by `centaur brief` and in the steady one by the window (C-L4)', () => {
  const r = { model: 'm', costUsd: 0.01, ms: 1500, by: 'terminal', citations: { total: 0, missing: 0 }, text: 'สวัสดี مرحبا 🙂 한글\n\n## ภาษาไทย\n- ข้อ [T1]' };
  const open = new Set([0, 1]);
  const cli = plainRows(answerRows(r, { cols: 100, open, even: false })).join('\n');
  for (const word of ['สวัสดี', 'مرحبا', '🙂', '한글', 'ภาษาไทย', 'ข้อ']) assert.ok(cli.includes(word), `the CLI keeps ${word}:\n${cli}`);
  assert.doesNotMatch(cli, /⟨U\+0E|⟨U\+06/);
  const win = plainRows(answerRows(r, { cols: 100, open })).join('\n');
  assert.match(win, /⟨U\+0E2A⟩/, 'the window draws what it can measure: steady()');
  assert.match(win, /⟨U\+0645⟩/);
  // a control character is still never printed as itself
  const ctl = plainRows(answerRows({ ...r, text: 'a\u001b[2Jb ‮ c' }, { cols: 100, open, even: false })).join('\n');
  assert.doesNotMatch(ctl, /[\u001b‮]/);
  assert.match(ctl, /⟨U\+001B⟩\[2Jb ⟨U\+202E⟩ c/);
});

test('`centaur brief` prints a Thai or Arabic answer as written, and names its time and sender as the page card does (C-L4, E-L4)', async () => {
  const term = terminal();
  const { root, id } = claudeRoot();
  const h = home();
  const log = path.join(tmpDir('centaur-log-'), 'log.json');
  const text = 'สวัสดี ครับ [T1]\n\n## ข้อเสี่ยง\n- مرحبا بالعالم [T1]';
  const done = runBrief({ session: id, root: [root], home: h, inp: term.inp, out: term.out, err: term.err, now: term.now, env: envWith({ FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_TEXT: text }), lang: 'ko' });
  await until(() => term.plain().includes('도구 없음'), 'the preview');
  await confirm(term);
  assert.equal(await done, 0);
  setLang('ko');
  const out = term.plain();
  for (const word of ['สวัสดี ครับ', 'ข้อเสี่ยง', 'مرحبا بالعالم']) assert.ok(out.includes(word), `${word} as written:\n${out}`);
  assert.doesNotMatch(out, /⟨U\+0E|⟨U\+06/);
  const kept = new AssistLog(h).list(sessionScope(id))[0];
  const meta = linesOf(out).filter((l) => l.startsWith('└─ ')).join(' ') || assert.fail(out);   // the facts, wrapped under their lead
  assert.ok(meta.includes(pageDur(kept.ms)), `${meta} says ${pageDur(kept.ms)}`);
  assert.doesNotMatch(meta, /\d\.\ds/);
  assert.ok(meta.includes('보낸 이: terminal'), meta);
});

test('the facts under an answer wrap between facts, never inside one: "보낸 이: terminal" stays whole at every width', () => {
  setLang('ko');
  const kept = { model: 'test-model', costUsd: 0.0123, ms: 1500, citations: { total: 1, missing: 0 }, basis: { turn: 1 }, by: 'terminal', text: 'x' };
  const facts = metaOf(kept);
  for (let cols = 20; cols <= 90; cols += 1) {
    const lines = plainRows(answerRows(kept, { cols })).filter((l) => l.startsWith('└─ ')).map((l) => l.slice(3));
    for (const fact of facts) {
      if ([...fact].reduce((n, ch) => n + cells(ch), 0) > Math.max(8, cols - 1) - 3) continue;   // wider than its line (cells, as drawn): wrapped inside, as any text is
      assert.ok(lines.some((l) => l.includes(fact)), `cols ${cols}: "${fact}" whole in ${JSON.stringify(lines)}`);
    }
  }
});
