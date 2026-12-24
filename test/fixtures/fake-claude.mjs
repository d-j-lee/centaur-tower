#!/usr/bin/env node
// A stand-in for the `claude` command line in the assisting session's tests: it records what it was given (its
// arguments, its standard input, its working directory and what is in it) and answers as `claude -p --output-format
// json` does, or fails the way FAKE_CLAUDE_MODE says. It never calls anything.
//
//   FAKE_CLAUDE_LOG    a file to write { argv, stdin, cwd, cwdMode, files, parent, system, centaurHome, configDir, pid,
//                      ppid } to, as JSON (parent: what lies beside the working directory; centaurHome, configDir:
//                      CENTAUR_HOME and CLAUDE_CONFIG_DIR as this process got them; pid: this process, for a test to tell
//                      whether it is gone; ppid: the process that started it)
//   FAKE_CLAUDE_MODE   ok (default) · exit1 · nonjson · is_error · budget · hang (waits until killed) ·
//                      hang-hard (also ignores SIGTERM, and says it did in <FAKE_CLAUDE_LOG>.term: only SIGKILL ends
//                      it; its handler is in place before the log is written)
//   FAKE_CLAUDE_TEXT   the answer in ok mode
//   FAKE_CLAUDE_STATE  a Centaur state directory: makes sessions/<--session-id>/ there, as a hook run by the
//                      assisting session would
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const mode = process.env.FAKE_CLAUDE_MODE || 'ok';
const after = (flag) => { const i = argv.indexOf(flag); return i === -1 ? null : argv[i + 1] ?? null; };
const sessionId = after('--session-id');

if (mode === 'hang-hard') {
  process.on('SIGTERM', () => { if (process.env.FAKE_CLAUDE_LOG) fs.writeFileSync(`${process.env.FAKE_CLAUDE_LOG}.term`, `${process.pid}\n`); });
}
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { stdin += chunk; });
process.stdin.on('end', () => {
  const systemFile = after('--system-prompt-file');
  let system = null;
  try { system = systemFile ? fs.readFileSync(path.resolve(systemFile), 'utf8') : null; } catch { system = null; }
  // The state a hook would leave first, then the log, whole (written aside and renamed): a test that sees the log
  // sees all of it, and the state already there.
  if (process.env.FAKE_CLAUDE_STATE && sessionId && /^[0-9a-f-]{36}$/.test(sessionId)) {
    fs.mkdirSync(path.join(process.env.FAKE_CLAUDE_STATE, 'sessions', sessionId), { recursive: true });
    fs.writeFileSync(path.join(process.env.FAKE_CLAUDE_STATE, 'sessions', sessionId, 'hook.json'), '{}');
  }
  if (process.env.FAKE_CLAUDE_LOG) {
    const files = fs.readdirSync(process.cwd()).sort();
    const parent = fs.readdirSync(path.dirname(process.cwd())).sort();
    const tmp = `${process.env.FAKE_CLAUDE_LOG}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({
      argv, stdin, cwd: process.cwd(), cwdMode: fs.statSync('.').mode & 0o777, files, parent, system, centaurHome: process.env.CENTAUR_HOME ?? null,
      configDir: process.env.CLAUDE_CONFIG_DIR ?? null, pid: process.pid, ppid: process.ppid,
    }));
    fs.renameSync(tmp, process.env.FAKE_CLAUDE_LOG);
  }
  const result = (over) => JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, duration_ms: 1200, num_turns: 1,
    result: process.env.FAKE_CLAUDE_TEXT ?? 'T1: the work started (T1). C1 passed. A next step is a guess (추론).',
    session_id: sessionId, total_cost_usd: 0.0123, permission_denials: [],
    usage: { input_tokens: 10, output_tokens: 20 }, modelUsage: { 'test-model': { inputTokens: 10, outputTokens: 20, costUSD: 0.0123 } },
    ...over,
  });
  switch (mode) {
    case 'ok': process.stdout.write(`${result({})}\n`); process.exit(0); break;
    case 'exit1':
      process.stderr.write('Error: \u001b[31mthe request failed\u001b[0m token=sk_live_51H8abcdefghijklmnopqrstuv\n');
      process.exit(1); break;
    case 'nonjson': process.stdout.write('this is not JSON\n'); process.exit(0); break;
    case 'is_error': process.stdout.write(`${result({ is_error: true, result: 'API Error: overloaded' })}\n`); process.exit(1); break;
    case 'budget': process.stdout.write(`${result({ subtype: 'error_max_budget_usd', is_error: true, result: '' })}\n`); process.exit(1); break;
    case 'hang': case 'hang-hard': setInterval(() => {}, 1000); break;
    default: process.stderr.write(`fake-claude: unknown mode ${mode}\n`); process.exit(3);
  }
});
