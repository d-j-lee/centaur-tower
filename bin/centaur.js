#!/usr/bin/env node
// Centaur Tower command line. Only Node's own modules are imported up front: the hook entry point must not depend on
// any module of ours it does not run (CLAUDE.md rule 4), so the rest is imported where it is used.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The signals that stop tower, demo, watch, brief and cockpit as cleanly as Ctrl-C: closing the terminal (SIGHUP), and
 * Ctrl+Break in a Windows console (SIGBREAK), which would otherwise end the process without stop() and leave the demo's
 * scratch directory, tower.json and glance.json behind. Listening to one a platform never sends costs nothing.
 */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];

const HELP = `centaur — human-scale control tower for Claude Code sessions

Usage
  centaur tower [options]       Start the control tower on your sessions
  centaur demo [options]        Start the tower on generated demo sessions
  centaur watch [options]       Follow sessions in this terminal, at the size a person can read
  centaur statusline [options]  One line for Claude Code's status line (reads the tower's glance)
  centaur glance [options]      The fleet in a dozen lines
  centaur cockpit [options]     Watch and steer your sessions from this terminal
  centaur snapshot [options]    Export the tower as one self-contained HTML file
  centaur brief <session> [options]  Ask the assisting session for a briefing (opt-in, shows what it sends first)
  centaur hook <Event>          Hook entry point (called by Claude Code, reads JSON on stdin)
  centaur doctor [options]      Check the installation and report format drift

Options (tower, demo)
  --port <n>            Port to listen on (default 7373)
  --host <addr>         Address to bind (default 127.0.0.1; 0.0.0.0 for every address of this machine)
  --allow-host <name>   A further host name requests may be addressed to, e.g. a tunnel's; repeatable
  --days <n>            Sessions idle longer than this stay archived until opened (default 30)
  --open                Open the browser
  --touch               Start the page on the touch deck (tower and demo)
  --no-auth             Disable the access token (only for trusted, isolated machines)

Options (tower, snapshot, doctor)
  --root <dir>          Claude config directory to read; repeatable (default CLAUDE_CONFIG_DIR or ~/.claude)
  --home <dir>          Centaur state directory (default CENTAUR_HOME or ~/.centaur)

Options (watch)
  --session <id>        Follow this session (an id or the start of one)
  --all                 Follow every recent session, turn by turn (default: this folder's sessions, step by step)
  --once                Print the latest turn of each and exit
  --checks <proof|all>   Checks that prove nothing are counted (proof, default) or each told (all)
  --lang <ko|en>        Language (default CENTAUR_LANG or ko)
  --no-color            No colours (also when NO_COLOR is set); --color keeps them in a pipe
  --no-bell             No terminal bell when a session needs you or hands the turn back
  --demo                Follow a generated demo session
  --root, --home, --days  As for tower

Options (statusline)
  --setup               Print the settings.json entry that runs it (nothing is written)
  --rows <1|2>          A second row: the fleet and the rate limits (default 1)
  --then <command>      Your existing status line command: its lines first, then centaur's
  --face                Put the face of the session's kind of work first (dj kit, no colour)
  --no-face             With --setup: leave the face out of the entry it prints
  --home <dir>          As for tower

Options (glance)
  --all                 Every session, idle ones too
  --json                Print the glance as JSON (the tower's glance.json)
  --plain               No colours and no links (for a code block)
  --color               Colours and links even when the output is not a terminal
  --lang <ko|en>        Language (default CENTAUR_LANG or ko)
  --root, --home, --days  As for tower, when no tower is running

Options (cockpit)
  --session <id>        Follow this session only (an id or the start of one)
  --here                Follow this folder's sessions (default: every live or recently active session)
  --all                 Follow every session the tower lists, however long idle
  --attach              Only attach to a tower already running for the state directory; never start one
  --port <n>            Port of the tower this terminal starts when none runs (default 7373)
  --away <min>          Back after this many minutes without a key: one recap of what happened (default 10; 0 off)
  --bell <needs|all|off>  Ring when a session starts to need you (needs, default), on every state change (all), or never
  --checks <proof|all>   As for watch
  --no-footer           Only the live line under the stream
  --frame               Print one frame (the stream and the footer) and exit; works without a terminal
  --demo                Steer generated demo sessions (a tower of its own, in a scratch directory)
  --lang, --no-color, --root, --home, --days  As for watch
  A ticket is never given on the command line: with a tower running, the cockpit asks for one with echo off.

Options (snapshot)
  --out <file>          Output file (default centaur-snapshot.html)
  --session <id>        Export a single session instead of the whole fleet
  --days <n>            As for tower
  --demo                Export the demo fleet
  --touch               Open the exported HTML on the touch deck
  --no-redact           Keep credentials-looking strings as they are
  --redact-emails       Also mask e-mail addresses
  --no-csp              Leave out the content security policy
  --fragment            Write title, style and content only, for hosts that add their own document shell

Options (brief)
  <session>, --session <id>  The session to brief on (an id or the start of one; default: this folder's latest)
  --kind <brief|decide|drift>  A briefing (default), a decision memo or a drift check
  --ask <text>          A question to add after the digest
  --fleet               Brief on every recent session instead of one
  --lang, --no-color, --demo, --root, --home, --days  As for watch

Options (doctor)
  --json                Print the checks as JSON
  --integrations        Also report the status line, the tab ring, the glance and the terminal colours on this machine
  --days <n>            As for tower

  --version             Print the version of this copy and do nothing else
  -h, --help            Print this help and do nothing else
`;

/**
 * A hook whose modules could not be loaded (a syntax this Node.js is too old for, a plugin half updated) still ends 0
 * and leaves the error where doctor looks: hook-errors.log in the state directory. That directory is worked out here as
 * src/store/paths.js's centaurHome() works it out, since that module may be the one that failed. As the hook's own log
 * is written (appendOwnFile in src/store/state.js): a regular file made for the owner alone, and anything else at that
 * name refused, never waited on or followed.
 */
function logHookLoadFailure(event, err) {
  try {
    const home = process.env.CENTAUR_HOME || path.join(os.homedir(), '.centaur');
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const file = path.join(home, 'hook-errors.log');
    let st = null;
    try { st = fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (st && !st.isFile()) return;
    const flag = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0);
    const name = typeof event === 'string' && /^[A-Za-z]{1,40}$/.test(event) ? event : '?';
    fs.appendFileSync(file, `${new Date().toISOString()} ${name} the hook could not load: ${err?.stack ?? err?.message ?? err}\n`, { mode: 0o600, flag });
  } catch { /* nowhere to report to */ }
}

/**
 * An output of this process for a text that ends it: help, the version, what is wrong with a command line. A reader that
 * went away (`centaur --help | head -1`) has what it wanted; it is not an error. Windows can call it EOF, and a terminal
 * that went away gives EIO, as a failing disk does: to a regular file it is the disk's. Any other failure still throws.
 */
function quietly(out) {
  const gone = (code) => {
    if (code !== 'EIO') return code === 'EPIPE' || code === 'EOF';
    try { return !fs.fstatSync(out.fd).isFile(); } catch { return true; }
  };
  out.on('error', (err) => { if (!gone(err?.code)) throw err; });
  return out;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  // The hook entry point reads nothing but the event name: whatever else is on its line, it must not fail a session.
  // Help asked for in place of an event name (Claude Code always names one) is a person at a terminal: no stdin is read.
  if (command === 'hook' && (rest[0] === '-h' || rest[0] === '--help')) { quietly(process.stdout).write(HELP); return; }
  // The wake waiter (D93): the second hook on Stop, in the background (asyncRewake). It reads the same Stop input, so it
  // must never reach the Stop hook's handler — the Stop would be handled twice (C1). It ends the process itself: 0, or 2
  // after a wake; a module that does not load ends it with 0, logged as the hook's are (CLAUDE.md rule 4).
  if (command === 'hook' && rest[0] === 'Wait') {
    let runWaiter;
    try { ({ runWaiter } = await import('../src/hooks/waiter.js')); } catch (err) { logHookLoadFailure('Wait', err); return; }
    await runWaiter(rest.slice(1));
    return;
  }
  if (command === 'hook') {
    let runHook;
    try { ({ runHook } = await import('../src/hooks/hook.js')); } catch (err) { logHookLoadFailure(rest[0], err); return; }
    await runHook(rest[0]);
    return;
  }
  const { parseArgs, UsageError, OPTIONS } = await import('../src/cli/args.js');
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') { quietly(process.stdout).write(HELP); return; }
  if (command === '--version') { const { packageVersion } = await import('../src/cli/doctor.js'); quietly(process.stdout).write(`${packageVersion() ?? 'unknown version'}\n`); return; }
  if (!Object.hasOwn(OPTIONS, command)) { quietly(process.stderr).write(`unknown command: ${command}\n\n${HELP}`); process.exitCode = 2; return; }
  // Asking for help never runs the command, wherever on the line it is asked.
  if (rest.includes('-h') || rest.includes('--help')) { quietly(process.stdout).write(HELP); return; }
  // `centaur brief <session>`: the session may come first, without its option name.
  const args = command === 'brief' && rest[0] && !rest[0].startsWith('-') ? ['--session', ...rest] : rest;
  let opts;
  try { opts = parseArgs(args, OPTIONS[command]); } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    quietly(process.stderr);
    // The status line's command line sits in settings.json, and Claude Code shows nothing of a command that fails:
    // its mistake is said in the line itself, and it exits 0. With --setup a person typed it: a usage error like any other.
    if (command === 'statusline') { const { refuseStatusline } = await import('../src/cli/statusline.js'); process.exitCode = refuseStatusline(err.message, { typed: args.includes('--setup') }); return; }
    process.stderr.write(`centaur ${command}: ${err.message} — see centaur --help\n`);
    process.exitCode = 2;
    return;
  }
  // On a Node.js older than the oldest one tested, a line of its own says so, and the command starts all the same. Not for
  // the status line, whose output Claude Code reads, nor for doctor, which has a check for it.
  if (command !== 'statusline' && command !== 'doctor') {
    const { oldNodeLine } = await import('../src/cli/node.js');
    const line = oldNodeLine();
    if (line) process.stderr.write(line);
  }
  switch (command) {
    case 'tower': case 'demo': {
      // Closing the terminal (SIGHUP) is as ordinary a way to stop as Ctrl-C, and a signal may arrive
      // while the tower is still starting. The handlers are in place before start-up creates
      // anything, and they undo whatever exists by then: either way it stops properly and leaves nothing behind.
      let stop = async () => {};
      let quitting = false;
      const quit = () => { quitting = true; stop().catch(() => {}).finally(() => process.exit(0)); };
      for (const signal of STOP_SIGNALS) process.on(signal, quit);
      const { runTower } = await import('../src/cli/tower.js');
      try { await runTower({ ...opts, demo: command === 'demo' || opts.demo, onStop: (fn) => { stop = fn; } }); } catch (err) { if (!quitting) throw err; }
      break;
    }
    case 'watch': {
      let stop = async () => {};
      // Stopping waits until the terminal has taken the last write; then the process ends by itself. Exiting at once can
      // cut that write off where a TTY is written asynchronously (Windows). Whatever still holds it is ended 2 s later.
      const quit = () => { stop().catch(() => {}).finally(() => { setTimeout(() => process.exit(), 2000).unref(); }); };
      for (const signal of STOP_SIGNALS) process.on(signal, quit);
      const { runWatch } = await import('../src/cli/watch.js');
      await runWatch({ ...opts, onStop: (fn) => { stop = fn; } });
      break;
    }
    case 'brief': {
      // The terminal is in raw mode while it asks: Ctrl+C is a key there (it cancels, or stops a run). A signal from
      // outside ends it the same way, then the process ends by itself once the terminal has taken the last write.
      let stop = async () => {};
      const quit = () => { stop().catch(() => {}).finally(() => { setTimeout(() => process.exit(), 2000).unref(); }); };
      for (const signal of STOP_SIGNALS) process.on(signal, quit);
      const { runBrief } = await import('../src/cli/brief.js');
      process.exitCode = await runBrief({ ...opts, onStop: (fn) => { stop = fn; } });
      break;
    }
    case 'cockpit': {
      let stop = async () => {};
      const quit = () => { stop().catch(() => {}).finally(() => { setTimeout(() => process.exit(), 2000).unref(); }); };
      for (const signal of STOP_SIGNALS) process.on(signal, quit);
      const { runCockpit } = await import('../src/cli/cockpit/app.js');
      try {
        const cockpit = await runCockpit({ ...opts, onStop: (fn) => { stop = fn; } });
        await cockpit.done;
        // Whatever still holds the process once the terminal is restored is ended 2 s later.
        setTimeout(() => process.exit(), 2000).unref();
      } catch (err) {
        if (!(err instanceof UsageError)) throw err;
        quietly(process.stderr).write(`centaur cockpit: ${err.message} — see centaur --help\n`);
        process.exitCode = 2;
      }
      break;
    }
    case 'snapshot': { const { runSnapshot } = await import('../src/snapshot/snapshot.js'); await runSnapshot(opts); break; }
    // Claude Code shows a status line only when it exits 0: it always does, and prints something.
    case 'statusline': {
      // Claude Code runs this every few seconds: Node's compile cache (22.1+), kept in the state directory when it is
      // there already (never made here, so its mode stays the tower's), spares compiling the same modules each time.
      try {
        const [{ default: nodeModule }, { centaurHome }, { default: fs }, { default: path }] = await Promise.all([import('node:module'), import('../src/store/paths.js'), import('node:fs'), import('node:path')]);
        const home = path.resolve(opts.home ?? centaurHome(process.env));
        if (typeof nodeModule.enableCompileCache === 'function' && fs.statSync(home).isDirectory()) nodeModule.enableCompileCache(path.join(home, 'compile-cache'));
      } catch { /* without it, only slower */ }
      const { runStatusline } = await import('../src/cli/statusline.js');
      await runStatusline(opts);
      break;
    }
    case 'glance': { const { runGlance } = await import('../src/cli/glance.js'); await runGlance(opts); break; }
    default: { const { runDoctor } = await import('../src/cli/doctor.js'); process.exitCode = await runDoctor(opts); }
  }
}

main().catch((err) => { console.error(`centaur: ${err.message}`); process.exitCode = 1; });
