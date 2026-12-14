#!/usr/bin/env node
// The harness of the install job (.github/workflows/ci.yml), which walks the README's path from a ZIP on a Windows
// runner. It runs a program, or a status line command the way Claude Code runs one, and prints what came back as one line
// of JSON in ASCII alone (\uXXXX for every other character): no console code page and no shell's decoding stands between
// the bytes a program wrote and the PowerShell step that checks them. It decides nothing; the step does. It runs only
// what it is given, and never the claude CLI (D60).
//
//   node scripts/install-smoke.js capture <program> [args...]
//       {code, out, err}: the exit code (-1 when it did not run, ran out of time or ended without one) and what it
//       wrote. A .cmd (npm's centaur.cmd) runs through cmd.exe, as PowerShell runs one, when every word is one cmd.exe
//       takes as it is.
//   node scripts/install-smoke.js setup <program> [args...]
//       capture's, and `command`: the statusLine.command of the settings.json entry the program (statusline --setup)
//       printed, or null when it printed none that parses
//   node scripts/install-smoke.js statusline <bash|powershell|pwsh> <file>
//       runs the command in <file> the way Claude Code runs a status line on Windows (GROUND-TRUTH §5): in Git Bash with
//       -c, or in Windows PowerShell 5.1 or PowerShell 7 with -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command,
//       with a status line's JSON on stdin naming the session SESSION_NAME; {code, out, err}. Elsewhere only bash.
//
// A wrong command line prints its usage to stderr, nothing to stdout, and ends 2.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The session the status line's JSON names: Korean letters, which must come back through each shell unchanged. */
export const SESSION_NAME = 'smoke-\uC7A5\uBD80';
const TIMEOUT_MS = 60_000;
const USAGE = 'usage: install-smoke.js capture <program> [args...] | setup <program> [args...] | statusline <bash|powershell|pwsh> <file>';

/** A value as JSON in printable ASCII alone: every other UTF-16 unit as \uXXXX (JSON already escapes the controls). */
export const ascii = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * The statusLine.command of the settings.json entry `statusline --setup` printed: the block it indents by two spaces,
 * from a line `  {` to the next `  }`. Null when there is none that parses into an entry with a command.
 */
export function snippetCommand(text) {
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== '  {') continue;
    const end = lines.indexOf('  }', i + 1);
    if (end < 0) return null;
    try {
      const command = JSON.parse(lines.slice(i, end + 1).map((l) => l.slice(2)).join('\n'))?.statusLine?.command;
      if (typeof command === 'string') return command;
    } catch { /* not the entry */ }
    i = end;
  }
  return null;
}

const PS_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command'];
/** Where Claude Code finds each shell on Windows first (GROUND-TRUTH §5), as on windows-latest. */
const WINDOWS_SHELLS = {
  bash: ['C:\\Program Files\\Git\\bin\\bash.exe', ['-c']],
  powershell: ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', PS_ARGS],
  pwsh: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', PS_ARGS],
};

/**
 * The program and the arguments before the command that Claude Code runs a status line with, for `how`. Throws for a
 * shell that is not one of those, or (off Windows) for anything but bash, which is there to test the harness with.
 * @returns {[string, string[]]}
 */
export function claudeShell(how, platform = process.platform) {
  if (platform === 'win32' && Object.hasOwn(WINDOWS_SHELLS, how)) return WINDOWS_SHELLS[how];
  if (platform !== 'win32' && how === 'bash') return ['bash', ['-c']];
  throw new Error(`no ${how} to run a status line in here`);
}

/** The status line's JSON on stdin, as Claude Code gives it, with the session named SESSION_NAME. */
export const statusInput = (cwd = process.cwd()) => JSON.stringify({
  session_id: 'smoke-0001', session_name: SESSION_NAME, cwd, model: { id: 'smoke', display_name: 'SmokeModel' },
  workspace: { current_dir: cwd }, cost: { total_cost_usd: 0.42 }, context_window: { context_window_size: 200000, used_percentage: 12 },
});

/**
 * Runs a program to its end (or `timeout` ms): {code, out, err}, its output decoded as UTF-8. The code is -1 when it did
 * not run, ran out of time or ended without an exit code: never a 0 the step would take as passing. `platform` is the
 * one whose rule for a .cmd applies (a test's).
 */
export function run(program, args, { input, env = process.env, timeout = TIMEOUT_MS, platform = process.platform } = {}) {
  let r;
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(program)) {
    // cmd.exe reads the line itself: only words it takes as they are.
    const words = [program, ...args];
    const odd = words.find((w) => !/^[\w.:\\/=-]+$/.test(w));
    if (odd !== undefined) return { code: -1, out: '', err: `not run: cmd.exe would read ${JSON.stringify(odd)} its own way` };
    r = spawnSync(words.join(' '), { shell: true, input, env, timeout, windowsHide: true, maxBuffer: 16 << 20 });
  } else {
    r = spawnSync(program, args, { input, env, timeout, windowsHide: true, maxBuffer: 16 << 20 });
  }
  const out = r.stdout ? r.stdout.toString('utf8') : '';
  const err = `${r.error ? `${r.error.code === 'ETIMEDOUT' ? `ran out of ${timeout / 1000} s` : r.error.message}\n` : ''}${r.stderr ? r.stderr.toString('utf8') : ''}`;
  return { code: typeof r.status === 'number' && !r.error ? r.status : -1, out, err: err.slice(0, 4000) };
}

function main(argv) {
  const [what, ...rest] = argv;
  if ((what === 'capture' || what === 'setup') && rest.length) {
    const r = run(rest[0], rest.slice(1));
    return what === 'setup' ? { ...r, command: snippetCommand(r.out) } : r;
  }
  if (what === 'statusline' && rest.length === 2) {
    const [shell, before] = claudeShell(rest[0]);
    const command = fs.readFileSync(rest[1], 'utf8').trim();
    if (!command) throw new Error(`${rest[1]} holds no command`);
    return run(shell, [...before, command], { input: statusInput(), env: { ...process.env, NO_COLOR: '1', CENTAUR_LANG: 'ko', COLUMNS: '120' } });
  }
  throw new Error('');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(`${ascii(main(process.argv.slice(2)))}\n`);
  } catch (err) {
    process.stderr.write(`install-smoke: ${err.message ? `${err.message}; ` : ''}${USAGE}\n`);
    process.exitCode = 2;
  }
}
