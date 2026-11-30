#!/usr/bin/env node
// Centaur Tower command line.
import { parseArgs } from '../src/cli/args.js';

const HELP = `centaur — human-scale control tower for Claude Code sessions

Usage
  centaur tower [options]       Start the control tower on your sessions
  centaur demo [options]        Start the tower on generated demo sessions
  centaur snapshot [options]    Export the tower as one self-contained HTML file
  centaur hook <Event>          Hook entry point (called by Claude Code, reads JSON on stdin)
  centaur doctor                Check the installation and report format drift

Options (tower, demo)
  --port <n>        Port to listen on (default 7373)
  --host <addr>     Address to bind (default 127.0.0.1)
  --root <dir>      Claude config directory to watch; repeatable (default CLAUDE_CONFIG_DIR or ~/.claude)
  --home <dir>      Centaur state directory (default CENTAUR_HOME or ~/.centaur)
  --days <n>        Sessions idle longer than this stay archived until opened (default 30)
  --open            Open the browser
  --no-auth         Disable the access token (only for trusted, isolated machines)

Options (snapshot)
  --out <file>      Output file (default centaur-snapshot.html)
  --session <id>    Export a single session instead of the whole fleet
  --demo            Export the demo fleet
  --no-redact       Keep credentials-looking strings as they are
  --redact-emails   Also mask e-mail addresses
  --no-csp          Leave out the content security policy
  --fragment        Write title, style and content only, for hosts that add their own document shell
`;

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const opts = parseArgs(rest, { repeatable: ['root'], booleans: ['open', 'auth', 'demo', 'redact', 'redact-emails', 'json', 'csp', 'fragment'] });
  switch (command) {
    case 'tower': case 'demo': {
      const { runTower } = await import('../src/cli/tower.js');
      const starting = runTower({ ...opts, demo: command === 'demo' || opts.demo });
      // Closing the terminal (SIGHUP) is as ordinary a way to stop as Ctrl-C, and a signal may arrive
      // while the tower is still starting: either way it stops properly and leaves nothing behind.
      const quit = () => starting.then((app) => app.stop(), () => {}).finally(() => process.exit(0));
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, quit);
      await starting;
      break;
    }
    case 'snapshot': { const { runSnapshot } = await import('../src/snapshot/snapshot.js'); await runSnapshot(opts); break; }
    case 'hook': { const { runHook } = await import('../src/hooks/hook.js'); await runHook(rest[0]); break; }
    case 'doctor': { const { runDoctor } = await import('../src/cli/doctor.js'); process.exitCode = await runDoctor(opts); break; }
    case undefined: case 'help': case '--help': case '-h': process.stdout.write(HELP); break;
    default: process.stderr.write(`unknown command: ${command}\n\n${HELP}`); process.exitCode = 2;
  }
}

main().catch((err) => { console.error(`centaur: ${err.message}`); process.exitCode = 1; });
