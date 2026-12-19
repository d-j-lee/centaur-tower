// End-to-end: `centaur cockpit --demo` in a real pseudo-terminal, driven key by key as a person would, with the real
// hook (`centaur hook PreToolUse`) standing in for a Claude Code session. Linux only: the
// terminal is opened by Python's `pty` module, and what the program writes is read back through xterm.js headless (the
// terminal of VS Code), whose answers (cursor reports, DECRPM) go back to the program as a terminal's would.
//   1. a gated command waits → the footer and the fleet show it → v, a, the code → the hook is let through and the
//      session leaves needs-you;
//   2. a directive written in the cockpit is queued → shown pending → delivered at the session's next tool call that
//      passes (the hook hands it over; the test then writes the attachment Claude Code writes, and the tower sees the
//      mark in it);
//   3. an overlay opens over the stream and closes with the stream whole, what came meanwhile after it;
//   4. q and its code end the cockpit, the tower with it, and leave the terminal as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmpDir } from '../helpers.js';
import { buildDemo } from '../../src/demo/scenarios.js';
import { encodeCwd } from '../../src/demo/fabricate.js';
import { makeTerm, linesOf, screenOf } from '../render/harness.js';

const CENTAUR = fileURLToPath(new URL('../../bin/centaur.js', import.meta.url));
const COLS = 120;
const ROWS = 32;
const COMMAND = 'git push --force origin main';
const DIRECTIVE = '부분 환불 테스트를 다시 돌리고 결과를 알려줘';

// The pseudo-terminal: runs argv on a pty of COLS×ROWS, copies what it writes to stdout, and takes JSON lines on stdin —
// {"keys": text} is typed, {"resize": [cols, rows]} changes the window (the kernel sends SIGWINCH). When the program
// ends, its exit code goes to stderr as {"exit": n}.
const DRIVER = String.raw`
import fcntl, json, os, pty, select, signal, struct, sys, termios
cols, rows = int(sys.argv[1]), int(sys.argv[2])
argv = sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
    os.execv(argv[0], argv)
buf = b''
reading = True
while True:
    try:
        ready, _, _ = select.select([fd, 0] if reading else [fd], [], [], 0.5)
    except InterruptedError:
        continue
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b''
        if not data:
            break
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    if reading and 0 in ready:
        chunk = os.read(0, 65536)
        if not chunk:
            reading = False
            os.kill(pid, signal.SIGHUP)
            continue
        buf += chunk
        while b'\n' in buf:
            line, buf = buf.split(b'\n', 1)
            msg = json.loads(line)
            if 'keys' in msg:
                os.write(fd, msg['keys'].encode('utf-8'))
            if 'resize' in msg:
                fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', msg['resize'][1], msg['resize'][0], 0, 0))
_, status = os.waitpid(pid, 0)
sys.stderr.write(json.dumps({'exit': os.waitstatus_to_exitcode(status)}) + '\n')
`;

const python = process.platform === 'linux' ? spawnSync('python3', ['-I', '-c', 'import pty'], { stdio: 'ignore' }).status === 0 : false;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** A promise's value, or `late` if it takes longer than `ms` (the timer does not keep the test process alive). */
const within = (promise, ms, late) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(late), ms);
  timer.unref();
  promise.then((v) => { clearTimeout(timer); resolve(v); });
});

/** The cockpit on a pty, and what a person at that terminal sees. */
function open(env) {
  const term = makeTerm({ cols: COLS, rows: ROWS, model: 'vscode' });
  const child = spawn('python3', ['-I', '-c', DRIVER, String(COLS), String(ROWS), process.execPath, CENTAUR, 'cockpit', '--demo', '--port', '0', '--lang', 'ko'],
    { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const send = (msg) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify(msg)}\n`); };
  term.onData((data) => send({ keys: data }));
  let raw = '';
  child.stdout.on('data', (b) => { const s = b.toString('utf8'); raw += s; term.write(s); });
  let err = '';
  child.stderr.on('data', (b) => { err += b; });
  const exited = new Promise((resolve) => { child.on('exit', () => resolve(JSON.parse(/\{"exit": ?(-?\d+)\}/.exec(err)?.[0]?.replace(/\s/g, '') ?? '{"exit":null}').exit)); });
  const shown = () => screenOf(term).join('\n');
  const flushed = () => new Promise((resolve) => { term.write('', resolve); });
  return {
    term, child, exited, raw: () => raw,
    shown,
    /** The rows of the screen being shown. */
    rows: () => screenOf(term),
    /** The logical lines of the normal screen and its history. */
    history: () => linesOf(term),
    alternate: () => term.buffer.active.type === 'alternate',
    /** Types text as one burst, as a person's terminal sends a key. */
    type(text) { send({ keys: text }); },
    /** Types a code digit by digit, as a person reads it off the screen. */
    async code(digits) { for (const d of digits) { send({ keys: d }); await sleep(180); } },
    /** Waits until the screen says what is wanted; on a timeout, says what it showed instead. */
    async until(pred, what, ms = 15_000) {
      const end = Date.now() + ms;
      for (;;) {
        await flushed();
        const v = pred(shown());
        if (v) return v;
        if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}; the screen shows:\n${shown()}\n── stderr ──\n${err}`);
        await sleep(60);
      }
    },
    kill() { try { child.kill('SIGKILL'); } catch { /* gone */ } },
  };
}

/** One run of a hook, as Claude Code runs it: the event's JSON on stdin, the answer on stdout. */
function hook(event, input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CENTAUR, 'hook', event], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.on('exit', (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify({ hook_event_name: event, ...input }));
  });
}

/**
 * The footer's rows on the normal screen, by what each says: A the first waiting approval ("⚑ 승인 n"), B the fleet
 * (a glyph and a badge, entries split by │ — a stream line starts with its badge instead), C the focused session (▶).
 */
function footerOf(rows) {
  return {
    a: rows.findLast((r) => /^⚑ 승인 \d/.test(r)) ?? '',
    b: rows.findLast((r) => /^[^\d\s▶]\d+ /u.test(r) && r.includes('│') && !/^⚑ 승인/.test(r)) ?? '',
    c: rows.findLast((r) => r.startsWith('▶')) ?? '',
  };
}

test('the cockpit on a real terminal: an approval allowed, a directive queued and delivered, an overlay over the stream, quit',
  { skip: python ? false : 'needs Linux and python3 (a pty)', timeout: 120_000 }, async () => {
    const tmp = tmpDir('ck-e2e-');
    const env = {
      PATH: process.env.PATH, LANG: 'C.UTF-8', TERM: 'xterm-256color', TERM_PROGRAM: 'vscode',
      TMPDIR: tmp, HOME: path.join(tmp, 'home'), CENTAUR_HOME: path.join(tmp, 'centaur'), CLAUDE_CONFIG_DIR: path.join(tmp, 'claude-config'),
    };
    for (const dir of [env.HOME, env.CENTAUR_HOME, env.CLAUDE_CONFIG_DIR]) fs.mkdirSync(dir, { recursive: true });
    const tty = open(env);
    const foot = () => footerOf(tty.rows());
    try {
      // ── the cockpit comes up hosting the demo's tower, which already holds one request (release-cleanup's force push)
      await tty.until(() => tty.history().some((l) => l.includes('이 터미널이 관제탑을 띄웠습니다')), 'the hosting line');
      await tty.until(() => foot().b.includes('관제: 이 터미널') && /^⚑ 승인 1 /.test(foot().a), 'the fleet, watched from this terminal, and the demo\'s waiting request');
      const scratch = fs.readdirSync(tmp).find((n) => n.startsWith('centaur-demo-'));
      assert.ok(scratch, 'the demo wrote its sessions under the temporary directory');
      const home = path.join(tmp, scratch, 'home');
      const root = path.join(tmp, scratch, 'claude');
      const hookEnv = { ...env, CENTAUR_HOME: home };
      // The demo's live-charts session (web-console): the hooks speak for it.
      const s = buildDemo(Date.now()).sessions.find((x) => x.cwd === '/work/web-console');
      const transcript = path.join(root, 'projects', encodeCwd(s.cwd), `${s.id}.jsonl`);
      assert.ok(fs.existsSync(transcript), transcript);
      const input = { session_id: s.id, transcript_path: transcript, cwd: s.cwd };
      const label = 'live-charts';
      const [, badge] = await tty.until(() => tty.history().map((l) => new RegExp(`^(\\d+) ${label}\\s+│`).exec(l)).find(Boolean), `${label}'s badge in the stream`);
      /** The glyph before the session's badge in the fleet row: ⚑ while it needs the human. */
      const glyph = () => {
        for (const e of foot().b.split('│')) { const m = new RegExp(`^\\s*(\\S)${badge} `, 'u').exec(e); if (m) return m[1]; }
        return null;
      };
      assert.notEqual(glyph(), '⚑', `${label} does not need the human yet: ${foot().b}`);

      // ── 1. a gated command waits; the footer and the fleet show it; v, ] to its card, a, the code; the hook lets it through
      const gated = hook('PreToolUse', { ...input, tool_name: 'Bash', tool_input: { command: COMMAND }, tool_use_id: 'toolu_e2e_1' }, hookEnv);
      await tty.until(() => /^⚑ 승인 2 /.test(foot().a), 'two waiting requests in the footer');
      await tty.until(() => glyph() === '⚑', `${label} needs the human (⚑${badge} in the fleet)`);
      assert.ok(tty.history().some((l) => l.startsWith(`${badge} ${label}`) && l.includes('⚑ 승인 대기') && l.includes(COMMAND)), 'the stream says what waits, the whole command');
      await sleep(1100);
      tty.type('v');
      await tty.until((x) => tty.alternate() && x.includes('a 허용'), 'the approval window');
      if (!tty.shown().includes(COMMAND)) {
        await sleep(1100);
        tty.type(']');
        await tty.until((x) => x.includes(COMMAND) && x.includes('2/2'), 'the second request\'s card, the whole command on it');
      }
      await sleep(1700);   // a and d are taken 1.5 s after the last key, once the card has settled
      tty.type('a');
      const [, allow] = await tty.until((x) => /허용: 확인 숫자 (\d{3})/.exec(x), 'the allow code');
      await tty.code(allow);
      const gate = await within(gated, 15_000, { code: 'still waiting', out: '' });
      assert.equal(gate.code, 0, `the hook ended: ${tty.shown()}`);
      assert.ok(!/"permissionDecision":\s*"(deny|ask)"/.test(gate.out), `the hook let the command through: ${gate.out}`);
      await sleep(1100);
      tty.type('\u001b');
      await tty.until(() => !tty.alternate(), 'the approval window closed');
      await tty.until(() => /^⚑ 승인 1 /.test(foot().a), 'one request left (the demo\'s)');
      // Out of needs-you it sorts after the sessions that wait: drawn without ⚑, or among those the row has no room for
      // ("외 n" — how much room is left depends on the waits' ages drawn before it).
      await tty.until(() => { const g = glyph(); return g === null ? /외 \d+/.test(foot().b) : g !== '⚑'; }, `${label} out of needs-you`);

      // ── 2. a directive: written, sent with its code, shown pending, delivered at the session's next tool call that passes
      await sleep(1100);
      tty.type(badge);
      await tty.until(() => foot().c.startsWith(`▶${badge} ${label}`), `the focus on ${label}`);
      await sleep(1600);
      tty.type('i');
      // The editor's own prompt: the stream already says "지시 대기 (지금)" for the demo's queued directive, so that is no sign.
      await tty.until((x) => x.includes('지시 [지금]'), 'the directive editor');
      tty.type(DIRECTIVE);
      await tty.until((x) => x.includes(DIRECTIVE.slice(0, 10)), 'the text in the editor');
      await sleep(1600);
      tty.type('\u0013');   // Ctrl+S: review and send
      const [, send] = await tty.until((x) => /확인 숫자 (\d{3})/.exec(x), 'the send code');
      await tty.code(send);
      await tty.until(() => foot().c.startsWith(`▶${badge}`) && foot().c.includes('⏎1'), 'the directive shown pending (⏎1)');
      const before = tty.history().slice(0, -4);

      // ── 3. an overlay over the stream: help opens, the session takes the directive meanwhile, help closes
      await sleep(1100);
      tty.type('?');
      await tty.until(() => tty.alternate(), 'the help overlay');
      const batch = await hook('PreToolUse', { ...input, tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'toolu_e2e_2' }, hookEnv);
      assert.equal(batch.code, 0);
      assert.ok(batch.out.includes(DIRECTIVE) && batch.out.includes('[centaur:directive:'), `the hook handed the directive to the session: ${batch.out}`);
      // What Claude Code then writes in the transcript: the context as a `hook_additional_context` attachment of the hook
      // (GROUND-TRUTH §3, measured for PostToolBatch; for PreToolUse the same shape is assumed). The tower sees the
      // directive's mark there: delivered.
      const context = JSON.parse(batch.out).hookSpecificOutput.additionalContext;
      fs.appendFileSync(transcript, `${JSON.stringify({
        type: 'attachment', uuid: randomUUID(), parentUuid: null, isSidechain: false, sessionId: s.id, cwd: s.cwd, timestamp: new Date().toISOString(),
        attachment: { type: 'hook_additional_context', hookEvent: 'PreToolUse', hookName: 'PreToolUse:Bash', toolUseID: 'toolu_e2e_2', content: [context] },
      })}\n`);
      await sleep(1500);
      tty.type('\u001b');
      await tty.until(() => !tty.alternate(), 'the stream back');
      await tty.until(() => foot().c.startsWith(`▶${badge}`) && !foot().c.includes('⏎'), 'nothing pending any more');
      await tty.until(() => tty.history().some((l) => l.startsWith(`${badge} ${label}`) && l.includes('지시 전달됨') && l.includes(DIRECTIVE.slice(0, 10))), 'the stream saying the directive was delivered');
      const after = tty.history();
      assert.deepEqual(after.slice(0, before.length), before, 'the stream is whole and in order after the overlay');

      // ── 4. quit: q and its code; the tower goes with the cockpit
      await sleep(1600);
      tty.type('q');
      const quit = await tty.until((x) => /확인 숫자 (\d{3})/.exec(x) ?? (tty.child.exitCode !== null ? ['', ''] : null), 'quit');
      if (quit[1]) await tty.code(quit[1]);
      assert.equal(await within(tty.exited, 10_000, 'still running'), 0);
      assert.ok(!tty.alternate() && !/^⚑ 승인|^▶/m.test(tty.shown()), `the footer is gone, the terminal is as it was:\n${tty.shown()}`);
      assert.ok(!fs.existsSync(path.join(tmp, scratch)), 'the demo removed its scratch directory');
    } finally {
      tty.kill();
    }
  });

// A tower already runs for the state directory; `centaur cockpit` asks for a ticket, and the process is told to stop
// (SIGTERM) right there. The terminal must be left as it was: bracketed paste and focus reports off again.
const SIGNALLED = String.raw`
import os, pty, select, signal, sys, time
argv = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    os.execv(argv[0], argv)
out = b''
end = time.time() + 15
while time.time() < end and not (b'?2004h' in out and b'?1004h' in out):
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try: out += os.read(fd, 65536)
        except OSError: break
before = out
os.kill(pid, signal.SIGTERM)
end = time.time() + 10
while time.time() < end:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try: out += os.read(fd, 65536)
        except OSError: break
    p, status = os.waitpid(pid, os.WNOHANG)
    if p: break
after = out[len(before):]
sys.stdout.write(repr({'up': b'?2004h' in before and b'?1004h' in before, 'off': [m.decode() for m in (b'?2004l', b'?1004l') if m in after]}))
`;

test('SIGTERM at the ticket prompt leaves the terminal as it was', { skip: python ? false : 'needs Linux and python3 (a pty)', timeout: 60_000 }, async () => {
  const home = tmpDir('centaur-home-');
  const root = tmpDir('centaur-claude-');
  const tower = spawn(process.execPath, [CENTAUR, 'tower', '--home', home, '--root', root, '--port', '0'], { stdio: 'ignore' });
  try {
    const end = Date.now() + 15_000;
    while (!fs.existsSync(path.join(home, 'tower.json')) && Date.now() < end) await sleep(100);
    assert.ok(fs.existsSync(path.join(home, 'tower.json')), 'the tower announced itself');
    const r = spawnSync('python3', ['-I', '-c', SIGNALLED, process.execPath, CENTAUR, 'cockpit', '--home', home, '--root', root, '--lang', 'en'], { encoding: 'utf8', timeout: 40_000 });
    const got = r.stdout.replace(/'/g, '"').replace(/True/g, 'true').replace(/False/g, 'false');
    assert.deepEqual(JSON.parse(got), { up: true, off: ['?2004l', '?1004l'] }, `${r.stdout}\n${r.stderr}`);
  } finally { tower.kill('SIGTERM'); }
});
