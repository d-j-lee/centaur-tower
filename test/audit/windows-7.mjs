// windows-7 — "Copy resume command" must put a line on the clipboard that the user's shell accepts:
// with the directory quoted, and — for a Windows directory — in a form the stock Windows shells take.
//
//   node windows-7.mjs <path-to-a-checkout>
//
// What is driven: the checkout's own tower (`centaur tower --port 0`) on fabricated sessions whose
// working directories are the finding's (D:\Users\Kim Minsu\OneDrive - Contoso\shop-api, a path
// without spaces, a POSIX path with a space) and close variations. Chromium opens each session and
// clicks "Copy resume command"; the text handed to navigator.clipboard.writeText is what is judged.
//
// How each shell is judged on this (Linux) machine:
//   bash, sh        — a POSIX directory really exists; the line is run with a stand-in `claude`
//                     on PATH that records its directory and arguments.
//   Git Bash        — bash here parses the line with `cd` and `claude` replaced by functions that
//                     record their arguments (the Windows directory itself does not exist here).
//   PowerShell 5.1/7, cmd.exe — NOT RUN: there is no Windows here. The line is read by a small model
//                     of each shell's documented syntax (PowerShell: `;` and newline separate
//                     statements, `&&` only from version 7, '…' is literal with '' for an apostrophe,
//                     "…" expands $ and backtick, [ ] in a path is a wildcard unless -LiteralPath;
//                     cmd: `&`/`&&` and newline separate commands, `;` does not, `cd` changes drive
//                     only with /d, `pushd` always).
// Cases marked "reported" (a UNC path, a drive root, a path with brackets) are shown in the final
// line and do not decide the verdict.
//
// Differences between the trees: the audited tree builds the line inline in the deck; a later one
// has a helper and shows the line in a box after copying; trees with a shell menu beside the button
// (`select.resume-shell`) copy one line per shell. The button and the clipboard call are the same, so
// the script drives them all the same way; where there is a menu, each shell is judged on the line
// copied with that shell chosen, as the user pasting into it would copy it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '');
const bin = path.join(root, 'bin', 'centaur.js');
let tmp = null;
let towerProc = null;
let browser = null;
const done = async (verdict, text) => {
  try { await browser?.close(); } catch { /* already closed */ }
  try { towerProc?.kill('SIGKILL'); } catch { /* already gone */ }
  try { if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* nothing to do */ }
  console.log(`${verdict}: ${text}`);
  process.exit({ FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 }[verdict]);
};
const guard = setTimeout(() => { done('UNDECIDED', 'the script did not finish within 80 seconds'); }, 80_000);

// ── shell models (see the header: PowerShell and cmd.exe are read, not run) ─────────────────────
const PS_SPECIAL = { 0: '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
/** The statements PowerShell makes of a pasted text: each a list of words {text, expands}. */
function powershellStatements(text, version) {
  const statements = [];
  let words = [];
  let cur = null;
  const word = () => (cur ??= { text: '', expands: false });
  const endWord = () => { if (cur) { words.push(cur); cur = null; } };
  const endStatement = () => { endWord(); if (words.length) statements.push(words); words = []; };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "'") {
      word();
      for (i += 1; ; i += 1) {
        if (i >= text.length) return { error: 'a string is never closed' };
        if (text[i] === "'") { if (text[i + 1] === "'") { cur.text += "'"; i += 1; continue; } break; }
        cur.text += text[i];
      }
    } else if (c === '"') {
      word();
      for (i += 1; ; i += 1) {
        if (i >= text.length) return { error: 'a string is never closed' };
        const d = text[i];
        if (d === '`') { i += 1; cur.text += PS_SPECIAL[text[i]] ?? text[i] ?? ''; continue; }
        if (d === '"') { if (text[i + 1] === '"') { cur.text += '"'; i += 1; continue; } break; }
        if (d === '$' && /[A-Za-z_({?$^:]/.test(text[i + 1] ?? '')) cur.expands = true;
        cur.text += d;
      }
    } else if (c === ';' || c === '\n') endStatement();
    else if (c === '\r' || c === ' ' || c === '\t') endWord();
    else if ((c === '&' || c === '|') && text[i + 1] === c) {
      if (version < 7) return { error: `"${c}${c}" is a parse error before PowerShell 7` };
      i += 1; endStatement();
    } else if (c === '`') { i += 1; word().text += PS_SPECIAL[text[i]] ?? text[i] ?? ''; }
    else if ('&|(){}<>'.includes(c)) return { error: `an unquoted "${c}" is an operator to PowerShell` };
    else { if (c === '$') word().expands = true; word().text += c; }
  }
  endStatement();
  return { statements };
}
const PS_CD = new Set(['cd', 'chdir', 'sl', 'set-location', 'pushd', 'push-location']);
/** null when the text, pasted into that PowerShell, changes to `cwd` and then runs `claude --resume <id>`; otherwise why not. */
function powershellFlaw(text, cwd, id, version) {
  const read = powershellStatements(text, version);
  if (read.error) return read.error;
  const at = read.statements.findIndex((s) => PS_CD.has(s[0].text.toLowerCase()));
  if (at < 0) return 'no change of directory';
  const args = read.statements[at].slice(1).filter((w) => !/^-(?:literalpath|path)$/i.test(w.text));
  if (args.length !== 1) return `the directory is read as ${args.length} arguments`;
  if (args[0].expands) return 'the directory is expanded ($ or a variable) instead of taken as written';
  if (args[0].text !== cwd) return `the directory is read as ${JSON.stringify(args[0].text)}`;
  const literal = read.statements[at].some((w) => /^-literalpath$/i.test(w.text));
  if (!literal && /[[\]]/.test(cwd)) return 'PowerShell reads [ ] in a path as a wildcard pattern unless it is given with -LiteralPath';
  const runs = read.statements.slice(at + 1).some((s) => s.map((w) => w.text).join(' ') === `claude --resume ${id}`);
  return runs ? null : 'claude --resume is not a statement of its own after the change of directory';
}
/** The commands cmd.exe makes of a pasted text. */
function cmdCommands(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      if (c === '"') { quoted = !quoted; cur += c; }
      else if (!quoted && c === '^') { i += 1; cur += line[i] ?? ''; }
      else if (!quoted && (c === '&' || c === '|')) { if (line[i + 1] === c) i += 1; out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    out.push(cur.trim());
  }
  return out.filter(Boolean);
}
/** null when the text, pasted into cmd.exe on another drive, changes to `cwd` and then runs `claude --resume <id>`; otherwise why not. */
function cmdFlaw(text, cwd, id) {
  const commands = cmdCommands(text);
  const unc = cwd.startsWith('\\\\');
  const strip = (s) => s.trim().replace(/^"(.*)"$/, '$1');
  const at = commands.findIndex((c) => {
    const cd = /^(?:cd|chdir)\s+\/d\s+(.*)$/i.exec(c);
    const pushd = /^pushd\s+(.*)$/i.exec(c);
    return (cd && !unc && strip(cd[1]) === cwd) || (pushd && strip(pushd[1]) === cwd);
  });
  if (at < 0) {
    const first = commands.find((c) => /^(?:cd|chdir|pushd)\b/i.test(c)) ?? '';
    if (/;/.test(first.replace(/"[^"]*"/g, ''))) return '";" does not separate commands in cmd.exe, so everything after cd is its argument and claude never runs';
    if (/^(?:cd|chdir)\b/i.test(first) && !/\s\/d\s/i.test(first)) return 'cd without /d does not change drive';
    return 'no change of directory that cmd.exe accepts';
  }
  return commands.slice(at + 1).includes(`claude --resume ${id}`) ? null : 'claude --resume is not a command of its own after the change of directory';
}

try {
  if (!process.argv[2] || !fs.existsSync(bin)) await done('UNDECIDED', `not a checkout: ${root}`);
  if (spawnSync('bash', ['-c', 'exit 0']).status !== 0) await done('UNDECIDED', 'bash is not available on this machine');
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
  const real = fs.realpathSync(tmp);
  const home = path.join(tmp, 'home');
  const claude = path.join(tmp, 'claude');
  const stub = path.join(tmp, 'bin');
  for (const dir of [home, claude, stub]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(stub, 'claude'), '#!/bin/sh\npwd -P > "$LEDGER_OUT"\nprintf \'%s\\n\' "$@" >> "$LEDGER_OUT"\n', { mode: 0o755 });

  const cases = [
    { role: 'control', kind: 'posix', label: 'plain POSIX path', cwd: path.join(real, 'posix', 'plain') },
    { role: 'finding', kind: 'windows', label: 'D:\\ path with spaces', cwd: 'D:\\Users\\Kim Minsu\\OneDrive - Contoso\\shop-api' },
    { role: 'finding', kind: 'windows', label: 'C:\\ path without spaces', cwd: 'C:\\Users\\me\\proj' },
    { role: 'finding', kind: 'posix', label: 'POSIX path with a space', cwd: path.join(real, 'posix', 'my proj') },
    { role: 'close', kind: 'windows', label: 'Windows path with an apostrophe', cwd: "D:\\Users\\O'Brien\\my proj" },
    { role: 'close', kind: 'windows', label: 'Windows path with $ and parentheses', cwd: 'C:\\Users\\me\\$work\\proj (x86)' },
    { role: 'close', kind: 'windows', label: 'Windows path with &', cwd: 'C:\\dev\\R&D\\shop-api' },
    { role: 'close', kind: 'posix', label: 'POSIX path with an apostrophe', cwd: path.join(real, 'posix', "it's here") },
    { role: 'close', kind: 'posix', label: 'POSIX path with $ " & ;', cwd: path.join(real, 'posix', 'a $b "c" & d; e') },
    { role: 'reported', kind: 'windows', label: 'UNC path', cwd: '\\\\fileserver\\share\\Kim Minsu\\shop-api' },
    { role: 'reported', kind: 'windows', label: 'drive root', cwd: 'D:\\' },
    { role: 'reported', kind: 'windows', label: 'path with [brackets]', cwd: 'D:\\[work]\\centaur-tower' },
  ];
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  const start = Date.now() - 120_000;
  const sessions = cases.map((c, i) => {
    c.id = `${String(i + 1).padStart(8, '0')}-aaaa-4bbb-8ccc-000000000000`;
    if (c.kind === 'posix') fs.mkdirSync(c.cwd, { recursive: true });
    return new FakeSession({ id: c.id, cwd: c.cwd, start }).prompt('go').end('done');
  });
  writeTree(claude, sessions);

  // ── the tower and the browser ─────────────────────────────────────────────────────────────────
  const env = { ...process.env, CENTAUR_HOME: home, CLAUDE_CONFIG_DIR: claude, HOME: tmp, USERPROFILE: tmp };
  let towerOut = '';
  let towerExit = null;
  towerProc = spawn(process.execPath, [bin, 'tower', '--port', '0', '--home', home, '--root', claude], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  towerProc.stdout.on('data', (d) => { towerOut += d; });
  towerProc.stderr.on('data', (d) => { towerOut += d; });
  towerProc.on('exit', (code) => { towerExit = code; });
  let url = null;
  for (let i = 0; i < 600 && towerExit === null && !url; i += 1) {
    // A tree with one-time tickets (D32) prints a #ticket= link, which the page claims for the token itself.
    url = /(http:\/\/127\.0\.0\.1:\d+\/#(?:token|ticket)=[A-Za-z0-9_-]+)/.exec(towerOut)?.[1] ?? null;
    if (!url) await new Promise((r) => { setTimeout(r, 50); });
  }
  if (!url) await done('UNDECIDED', `the tower did not start (exit ${towerExit}): ${towerOut.trim().split('\n').slice(-2).join(' ')}`);

  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'en-US' });
  await context.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied.push(String(text)); } } });
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForSelector('[data-session]', { timeout: 30_000 });
  /** What the copy button gives for this session, with `shell` chosen first where the deck has a shell menu. */
  const copyFor = async (c, shell) => {
    // The deck of the session asked for is the one whose copied line names that session.
    const deadline = Date.now() + 20_000;
    let line = null;
    while (line === null && Date.now() < deadline) {
      const button = page.locator('article.deck button', { hasText: 'Copy resume command' }).first();
      const menu = page.locator('article.deck select.resume-shell').first();
      if (await button.count()) {
        if (shell && await menu.count()) await menu.selectOption(shell, { timeout: 5_000 }).catch(() => {});
        await page.evaluate(() => { window.__copied = []; });
        await button.click({ timeout: 5_000 }).catch(() => {});
        const copied = await page.evaluate(() => window.__copied.splice(0));
        line = copied.find((text) => text.includes(c.id)) ?? null;
      }
      if (line === null) await page.waitForTimeout(100);
    }
    if (line === null) await done('UNDECIDED', `no resume command could be copied for the session in ${c.cwd}${shell ? ` (for ${shell})` : ''}`);
    return line;
  };
  // The shell each judged reading pastes into, as the menu names it.
  const MENU = { 'Windows PowerShell 5.1': 'powershell', 'PowerShell 7': 'pwsh', 'Git Bash': 'posix', 'cmd.exe': 'cmd', bash: 'posix', sh: 'posix' };
  for (const c of cases) {
    await page.evaluate((hash) => { window.__copied = []; location.hash = hash; }, `#/s/${c.id}`);
    const shells = c.kind === 'posix' ? ['bash', 'sh'] : ['Windows PowerShell 5.1', 'PowerShell 7', 'Git Bash', 'cmd.exe'];
    c.line = await copyFor(c, null);
    // Asked once the session's own deck is drawn (its line was just copied).
    const hasMenu = await page.locator('article.deck select.resume-shell').count().catch(() => 0);
    c.lines = {};
    for (const shell of shells) c.lines[shell] = hasMenu ? await copyFor(c, MENU[shell]) : c.line;
    if (hasMenu) c.line = c.lines[shells[0]];
  }

  // ── judging ───────────────────────────────────────────────────────────────────────────────────
  /** Runs the line for real: null when the stand-in claude ran in `cwd` with `--resume <id>`. */
  const runFlaw = (shell, c) => {
    const out = path.join(tmp, `ran-${shell}-${c.id}`);
    const r = spawnSync(shell, ['-c', c.lines[shell]], { cwd: tmp, env: { PATH: `${stub}:${process.env.PATH}`, LEDGER_OUT: out, HOME: tmp }, encoding: 'utf8', timeout: 15_000 });
    let got = null;
    try { got = fs.readFileSync(out, 'utf8'); } catch { /* claude never ran */ }
    if (got === `${c.cwd}\n--resume\n${c.id}\n`) return null;
    return got === null ? `claude never ran (${(r.stderr || '').trim().split('\n')[0] || `exit ${r.status}`})` : `claude ran in ${JSON.stringify(got.split('\n')[0])}`;
  };
  /** How bash reads the line: null when cd gets the directory as one argument and claude gets --resume <id>. */
  const gitBashFlaw = (c) => {
    const file = path.join(tmp, `line-${c.id}`);
    const out = path.join(tmp, `read-${c.id}`);
    fs.writeFileSync(file, `${c.lines['Git Bash']}\n`);
    const script = 'cd() { { printf "cd"; printf "\\037%s" "$@"; printf "\\n"; } >> "$LEDGER_OUT"; }; claude() { { printf "claude"; printf "\\037%s" "$@"; printf "\\n"; } >> "$LEDGER_OUT"; }; . "$1"';
    spawnSync('bash', ['-c', script, 'bash', file], { cwd: tmp, env: { PATH: process.env.PATH, LEDGER_OUT: out, HOME: tmp }, encoding: 'utf8', timeout: 15_000 });
    let got = '';
    try { got = fs.readFileSync(out, 'utf8'); } catch { /* neither ran */ }
    if (got === `cd\x1f${c.cwd}\nclaude\x1f--resume\x1f${c.id}\n`) return null;
    const cd = got.split('\n').find((l) => l.startsWith('cd'));
    return cd ? `cd gets ${JSON.stringify(cd.split('\x1f').slice(1))}` : 'the line does not parse';
  };
  const flaws = (c) => (c.kind === 'posix'
    ? { bash: runFlaw('bash', c), sh: runFlaw('sh', c) }
    : { 'Windows PowerShell 5.1': powershellFlaw(c.lines['Windows PowerShell 5.1'], c.cwd, c.id, 5), 'PowerShell 7': powershellFlaw(c.lines['PowerShell 7'], c.cwd, c.id, 7), 'Git Bash': gitBashFlaw(c), 'cmd.exe': cmdFlaw(c.lines['cmd.exe'], c.cwd, c.id) });
  for (const c of cases) c.flaws = flaws(c);
  // LEDGER_VERBOSE=1 lists every copied line and how each shell fared, on stderr.
  if (process.env.LEDGER_VERBOSE) for (const c of cases) console.error(`${c.role.padEnd(8)} ${c.label}\n${Object.entries(c.flaws).map(([shell, flaw]) => `         ${shell}: ${JSON.stringify(c.lines[shell])} ${flaw ?? 'ok'}`).join('\n')}`);

  const control = cases.find((c) => c.role === 'control');
  if (control.flaws.bash || control.flaws.sh) await done('UNDECIDED', `control failed: the line for a plain path (${control.line}) does not resume in bash/sh here — ${control.flaws.bash ?? control.flaws.sh}`);

  const main = cases[1];
  const failing = (c) => Object.entries(c.flaws).filter(([, flaw]) => flaw);
  const counted = cases.filter((c) => c.role === 'finding' || c.role === 'close');
  const wrong = counted.flatMap((c) => failing(c).map(([shell, flaw]) => ({ c, shell, flaw })));
  const aside = cases.filter((c) => c.role === 'reported').flatMap((c) => failing(c).map(([shell, flaw]) => `${c.label} in ${shell}: ${flaw}`));
  const asideText = aside.length ? ` (not counted — ${aside.join('; ')})` : '';
  const byShell = new Map();
  for (const w of wrong) byShell.set(w.shell, [...(byShell.get(w.shell) ?? []), w]);
  const wrongText = [...byShell].map(([shell, list]) => `${shell}: ${list.length === counted.filter((c) => shell in c.flaws).length ? 'every path' : list.map((w) => w.c.label).join(', ')} — ${list[0].flaw}`).join(' | ');
  const shown = `copied for ${main.cwd}: ${JSON.stringify(main.line)}`;
  const judged = 'PowerShell and cmd.exe judged by their syntax rules, not run; Git Bash parsed by bash here; POSIX lines run';
  if (failing(main).length === Object.keys(main.flaws).length) await done('OPEN', `${shown} — fails in every Windows shell; ${wrongText} [${judged}]`);
  if (wrong.length) await done('PARTIAL', `${shown} — still failing: ${wrongText}${asideText} [${judged}]`);
  await done('FIXED', `${shown} — accepted by Windows PowerShell 5.1, PowerShell 7, cmd.exe and Git Bash; POSIX paths with spaces and quotes resume in bash and sh${asideText} [${judged}]`);
} catch (err) {
  await done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
} finally {
  clearTimeout(guard);
}
