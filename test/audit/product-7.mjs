#!/usr/bin/env node
// product-7 — asking a subcommand for help must print help and do nothing else; a mistyped option must not be ignored.
//
//   node product-7.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a first-time user types `centaur snapshot -h`: a snapshot of
// every session is written to ./centaur-snapshot.html and the command exits 0. `centaur tower -h`
// starts the tower. `centaur demo --help` fails with "--help needs a value". `centaur demo --prot 7415`
// ignores the typo and listens on the default port.
//
// What this script does on any checkout: runs that checkout's CLI (`bin/centaur.js …`) in an empty
// working directory of its own, with HOME, CLAUDE_CONFIG_DIR and CENTAUR_HOME pointing into the
// script's scratch directory (one fixture session), and looks at what each command line did: its
// exit code, its output, whether a file appeared in the working directory, whether a tower started.
// A command line that could start a tower always carries `--port 0`, so that a tree which does start
// one binds a free port on 127.0.0.1 and nothing fixed; a started tower is stopped at once.
//   help lines    right: exits 0, prints the usage text (the same text `centaur --help` prints),
//                 writes no file, starts no tower
//   typo lines    right: exits non-zero, names the offending word on stderr, writes no file, starts no tower
//   control   `centaur --help` prints usage and exits 0; `snapshot --demo --out <file>` writes that
//             file and exits 0; `snapshot --out` (no value) is refused — on every tree. Else UNDECIDED.
//   listed    snapshot -h · tower -h · demo --help · demo --prot 7415 (run as `demo --prot 7415 --port 0`:
//             the typo is the same, the tower it starts on a tree that ignores it is on a free port)
//   variation snapshot --help · doctor -h · doctor --help · tower --port 0 --help (help last) ·
//             snapshot --out x.html -h · snapshot --demo --otu x.html (a mistyped --out) ·
//             snapshot --demo out.html (a stray word where --out was meant) · doctor --jsno x ·
//             tower --port 0 --hots 127.0.0.1 · snapshot -x
//   also      the checkout's own argument parser is asked what `--prot 7425` means for the port
//             (reported with the result; on 0851be3 it is "port 7373, typo dropped")
//
// What differs between the trees:
//   - 0851be3 has one parser call for every command and no list of known options; 5bf42bf exports
//     OPTIONS per command and a UsageError. The script only runs the CLI and reads the outcome; the
//     parser is imported for the one "also" line, with whatever signature the tree has.
//   - 0851be3's `demo --help` consumes the next word as the value of --help, which is why every
//     tower/demo line here has `--port 0` BEFORE the help flag or the typo.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints every command to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const claudeDir = path.join(tmp, 'claude');
const homeDir = path.join(tmp, 'home');
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
let said = false;

async function finish(word, text) {
  if (said) return;
  said = true;
  for (const child of children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  const end = Date.now() + 4000;
  while (children.size && Date.now() < end) await sleep(50);
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 85 seconds'); }, 85_000).unref();
process.on('uncaughtException', (e) => { finish('UNDECIDED', `harness failure: ${e?.message ?? e}`); });
process.on('unhandledRejection', (e) => { finish('UNDECIDED', `harness failure: ${e?.message ?? e}`); });

let n = 0;
/**
 * Runs one command line in a fresh, empty working directory. A tower that starts is seen by the
 * "open http://…" line it prints and is stopped; a command that ends by itself is waited for.
 * @returns {{code:number|null, out:string, err:string, files:string[], tower:string|null}}
 */
function run(args) {
  n += 1;
  const cwd = path.join(tmp, `cwd-${n}`);
  fs.mkdirSync(cwd);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env: childEnv, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let out = ''; let err = ''; let tower = null;
    const limit = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`\`centaur ${args.join(' ')}\` neither ended nor started a tower within 20 s`)); }, 20_000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = /open\s+(http:\/\/\S+)/.exec(out);
      if (m && !tower) { tower = m[1].replace(/:\d+\/.*/, ':<a free port>'); child.kill('SIGTERM'); }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(limit);
      children.delete(child);
      resolve({ code: tower ? null : code, out, err, files: fs.readdirSync(cwd), tower });
    });
  });
}

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`no checkout at ${root}`);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  writeTree(claudeDir, [new FakeSession({ id: '0000a007-0000-4000-8000-000000000001', cwd: '/work/app', start: Date.now() - 3_600_000, name: 'app' }).prompt('Tidy the build script.').tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 800 }).end('Done.')]);
  fs.mkdirSync(homeDir, { recursive: true });

  // ── controls ──
  const top = await run(['--help']);
  const usage = top.out;
  const isUsage = (text) => /Usage/.test(text) && /centaur snapshot/.test(text) && /centaur tower/.test(text);
  if (top.code !== 0 || !isUsage(usage)) return finish('UNDECIDED', `control failed: \`centaur --help\` did not print the usage text (exit ${top.code})`);
  const outFile = path.join(tmp, 'control.html');
  const works = await run(['snapshot', '--demo', '--out', outFile]);
  if (works.code !== 0 || !fs.existsSync(outFile) || works.files.length) return finish('UNDECIDED', `control failed: \`snapshot --demo --out <file>\` did not just write that file (exit ${works.code}; ${(works.err || works.out).trim().slice(0, 160)})`);
  const noValue = await run(['snapshot', '--out']);
  if (noValue.code === 0 || noValue.files.length) return finish('UNDECIDED', `control failed: \`snapshot --out\` without a value was not refused (exit ${noValue.code})`);

  // ── the command lines ──
  const lines = [
    { kind: 'listed', want: 'help', args: ['snapshot', '-h'] },
    { kind: 'listed', want: 'help', args: ['tower', '--port', '0', '-h'], shown: 'tower -h' },
    { kind: 'listed', want: 'help', args: ['demo', '--port', '0', '--help'], shown: 'demo --help' },
    { kind: 'listed', want: 'refusal', word: '--prot', args: ['demo', '--port', '0', '--prot', '7415'], shown: 'demo --prot 7415' },
    { kind: 'variation', want: 'help', args: ['snapshot', '--help'] },
    { kind: 'variation', want: 'help', args: ['doctor', '-h'] },
    { kind: 'variation', want: 'help', args: ['doctor', '--help'] },
    { kind: 'variation', want: 'help', args: ['tower', '--port', '0', '--root', claudeDir, '--help'], shown: 'tower --root <dir> --help' },
    { kind: 'variation', want: 'help', args: ['snapshot', '--out', 'x.html', '-h'] },
    { kind: 'variation', want: 'refusal', word: '--otu', args: ['snapshot', '--demo', '--otu', 'x.html'] },
    { kind: 'variation', want: 'refusal', word: 'out.html', args: ['snapshot', '--demo', 'out.html'] },
    { kind: 'variation', want: 'refusal', word: '--jsno', args: ['doctor', '--jsno', 'x'] },
    { kind: 'variation', want: 'refusal', word: '--hots', args: ['tower', '--port', '0', '--hots', '127.0.0.1'], shown: 'tower --hots 127.0.0.1' },
    { kind: 'variation', want: 'refusal', word: '-x', args: ['snapshot', '-x'] },
  ];
  for (const line of lines) {
    const r = await run(line.args);
    const name = `\`centaur ${line.shown ?? line.args.join(' ')}\``;
    const did = [];
    if (r.tower) did.push(`started a tower (${r.tower})`);
    if (r.files.length) did.push(`wrote ${r.files.join(', ')} into the working directory`);
    const ranAnyway = line.args[0] === 'doctor' && /Node\.js/.test(r.out) && !isUsage(r.out);
    if (ranAnyway) did.push('ran the checks');
    const complaint = r.err.trim().split('\n')[0] ?? '';
    if (line.want === 'help') {
      line.right = r.code === 0 && isUsage(r.out) && !did.length;
      line.what = line.right ? 'printed the usage text, exit 0, did nothing else'
        : did.length ? `${did.join(' and ')}${r.code === null ? '' : `, exit ${r.code}`}${isUsage(r.out) ? '' : ', no usage text'}`
          : `exit ${r.code}${complaint ? `: "${complaint.slice(0, 90)}"` : ''}${isUsage(r.out) ? '' : ', no usage text'}`;
    } else {
      const named = r.err.includes(line.word);
      line.right = r.code !== null && r.code !== 0 && named && !did.length;
      line.what = line.right ? `refused, exit ${r.code}: "${complaint.slice(0, 90)}"`
        : did.length ? `${did.join(' and ')}${r.code === null ? '' : `, exit ${r.code}`} — "${line.word}" was dropped without a word`
          : `exit ${r.code}${complaint ? `: "${complaint.slice(0, 90)}"` : ''}${named ? '' : ` — "${line.word}" is not named`}`;
    }
    line.name = name;
    verbose(`[${line.right ? 'right' : 'WRONG'}] ${name}: ${line.what}`);
  }

  // Also: what the checkout's own parser makes of the finding's typo, for the port the tower would use.
  let parsed = '';
  try {
    const mod = await import(pathToFileURL(path.join(root, 'src/cli/args.js')).href);
    const spec = mod.OPTIONS?.demo ?? { repeatable: ['root'], booleans: ['open', 'auth', 'demo', 'redact', 'redact-emails', 'json', 'csp', 'fragment'] };
    try { const o = mod.parseArgs(['--prot', '7425'], spec); parsed = ` The parser reads \`--prot 7425\` as ${JSON.stringify(o)}: the tower would listen on ${Number(o.port ?? 7373)}.`; } catch (e) { parsed = ` The parser refuses \`--prot 7425\`: "${e.message}".`; }
  } catch (e) { parsed = ` (The parser could not be loaded: ${e.message}.)`; }

  const listed = lines.filter((l) => l.kind === 'listed');
  const wrong = lines.filter((l) => !l.right);
  const tell = (list) => list.map((l) => `${l.name} ${l.what}`).join(' | ');
  if (!wrong.length) return finish('FIXED', `all ${lines.length} command lines right. ${tell(listed)}; variations: ${lines.filter((l) => l.kind === 'variation').map((l) => `${l.name} ${l.want === 'help' ? 'help' : 'refused'}`).join(', ')}.${parsed}`);
  if (listed.every((l) => !l.right)) return finish('OPEN', `${tell(listed)}. Variations wrong: ${wrong.length - listed.length} of ${lines.length - listed.length}${wrong.length > listed.length ? ` (${tell(wrong.filter((l) => l.kind === 'variation'))})` : ''}.${parsed}`);
  return finish('PARTIAL', `still wrong: ${tell(wrong)}. Right: ${lines.filter((l) => l.right).map((l) => l.name).join(', ')}.${parsed}`);
}

main().catch((e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
