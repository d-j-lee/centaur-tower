#!/usr/bin/env node
// product-9 — the resume command the deck copies must work where it is pasted.
//
//   node product-9.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a finished session in "/home/kim/My Projects/shop api" or in
// "D:\Work\Kim Minsu\shop-api". The deck's "Copy resume command" yields
//   cd /home/kim/My Projects/shop api && claude --resume <id>
// which bash refuses before claude starts ("cd: too many arguments"). For the Windows directory the
// same shape uses "&&" (does not parse in Windows PowerShell 5.1), leaves the path unquoted
// (Set-Location refuses it) and, in cmd, a bare "cd D:\…" does not change drive.
//
// What the script does on any checkout: writes finished sessions in such directories (with the
// checkout's own src/demo/fabricate.js), starts that checkout's tower (`bin/centaur.js tower`),
// opens each session's deck in Chromium, presses the copy button and reads the clipboard — the
// string a user would paste. Then:
//   POSIX directories    the line is RUN in bash, with a stand-in `claude` first on PATH that writes
//                        down where it was started and with what. The directories really exist.
//                        right: claude starts in the session's directory with `--resume <id>`.
//   Windows directories  no Windows shell exists here, so three readings:
//     Git Bash           the line is RUN in bash, in a directory holding one entry that is literally
//                        named like the Windows path (a backslash is an ordinary character in a
//                        Linux file name) — this shows whether bash's quoting hands `cd` the path
//                        as written. (executed)
//     PowerShell 5.1     read by the rules of its grammar: "&&"/"||" outside quotes do not parse;
//                        statements are split at ";"; an unquoted path with a blank is two
//                        arguments; '…' is literal with '' for an apostrophe; "…" expands "$" and
//                        the backtick. (by grammar, NOT executed)
//     cmd.exe            read by the rules of its grammar: commands are joined by "&" or "&&" and by
//                        nothing else (";" is an argument delimiter); `cd` changes drive only with
//                        /d and cannot go to a UNC path; only double quotes quote. (by grammar,
//                        NOT executed)
//   The two grammar readings are what this machine can offer in place of running the line; they use
//   only rules that are not in doubt. What would settle them for good: paste the copied line into
//   cmd.exe and into Windows PowerShell 5.1 on Windows, with the session's directory on another drive.
//
// Control (must hold on both trees, else UNDECIDED): a directory without any special character —
// the copied line starts claude there in bash on every tree.
//
// What differs between the trees: 0851be3 builds the line inline in web/js/deck.js; later trees
// have web/js/format.js resumeCommand() and show the line after copying; trees with a shell menu beside
// the button (`.deck-actions select.resume-shell`) copy one line per shell. The script reads none of
// that code: it takes what the copy button puts on the clipboard, which every tree does the same way
// (`.deck-actions` button → navigator.clipboard.writeText). Where there is a menu, each Windows reading
// gets the line copied with its own shell chosen (Windows PowerShell 5.1, cmd.exe, bash for Git Bash),
// as the user pasting into that shell would; where there is none, all three read the one line.
//
// Verdict: OPEN when the audit's bash case fails; PARTIAL when that is right and a named reading
// still fails; FIXED when every reading is right. A Windows reading that only the grammar decides
// is named as such in the last line.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-')));
process.env.TMPDIR = tmp;                       // Chromium's scratch profile goes under the same directory
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
let browser = null;
const WAIT = 30_000;

async function until(probe, ms, what, gap = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

async function startTower(args) {
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, TMPDIR: tmp };
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env, cwd: tmp });
  children.add(child);
  let out = ''; let err = ''; let exited = null;
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', (code) => { exited = code; children.delete(child); });
  await until(() => {
    if (exited !== null) throw new Error(`the tower exited with ${exited}: ${err.trim().slice(0, 300)}`);
    return /open\s+\S+/.test(out) && /found\s+\d+/.test(out);
  }, 30_000, 'the tower to start');
  return { child, url: /open\s+(\S+)/.exec(out)[1] };
}

const stopChild = (child) => new Promise((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
  const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
  child.once('exit', () => { clearTimeout(hard); resolve(); });
  try { child.kill('SIGTERM'); } catch { clearTimeout(hard); resolve(); }
});

async function cleanup() {
  try { await browser?.close(); } catch { /* already closed */ }
  await Promise.all([...children].map(stopChild));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

// ── the sessions ─────────────────────────────────────────────────────────────────────────────────
const sid = (n) => `e00000${String(n).padStart(2, '0')}-bbbb-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const work = path.join(tmp, 'work');
const POSIX = [
  { n: 1, key: 'control', cwd: path.join(work, 'plain', 'shop-api') },
  { n: 2, key: 'space', audit: true, cwd: path.join(work, 'My Projects', 'shop api') },
  { n: 3, key: 'apostrophe', cwd: path.join(work, "Kim's Projects", 'shop api') },
  { n: 4, key: 'dollar-amp-semicolon', cwd: path.join(work, 'cost $HOME & co', 'a;b') },
  { n: 5, key: 'backtick-quote-paren-star', cwd: path.join(work, 'back`tick "q" (x)*', 'shop api') },
  { n: 6, key: 'korean-space', cwd: path.join(work, '프로젝트 모음', '가게 api') },
];
const WINDOWS = [
  { n: 11, key: 'drive+space', audit: true, cwd: 'D:\\Work\\Kim Minsu\\shop-api' },
  { n: 12, key: 'drive, no space', audit: true, cwd: 'D:\\shop-api' },
  { n: 13, key: 'apostrophe', cwd: "C:\\Users\\O'Brien\\shop api" },
  { n: 14, key: 'dollar', cwd: 'C:\\Work\\cost $data\\shop api' },
  { n: 15, key: 'UNC', cwd: '\\\\fileserver\\share\\My Projects\\shop-api' },
];

// ── reading a line the way PowerShell 5.1 and cmd.exe do (grammar only) ──────────────────────────
/** Splits at `seps` outside quotes. `quotes` are the characters that quote in that shell. */
function splitOutside(line, seps, quotes) {
  const parts = []; const used = [];
  let cur = ''; let q = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (quotes.includes(ch)) { q = ch; cur += ch; continue; }
    const sep = seps.find((s) => line.startsWith(s, i));
    if (sep) { parts.push(cur); used.push(sep); cur = ''; i += sep.length - 1; continue; }
    cur += ch;
  }
  parts.push(cur);
  return { parts: parts.map((p) => p.trim()), used, open: q };
}

/** Where Windows PowerShell 5.1 would start claude, or why it would not. */
function readPowerShell(line, id) {
  const { parts, used, open } = splitOutside(line, ['&&', '||', ';', '\n'], ["'", '"']);
  if (open) return { ok: false, why: `a ${open} in the unquoted path opens a string that never closes (parse error, nothing runs)` };
  if (used.includes('&&') || used.includes('||')) return { ok: false, why: '"&&" is not a statement separator in Windows PowerShell 5.1 (parse error, nothing runs)' };
  if (parts.length !== 2 || parts[1] !== `claude --resume ${id}`) return { ok: false, why: `not "<cd …>; claude --resume <id>": ${JSON.stringify(parts)}` };
  const m = /^(?:cd|chdir|sl|Set-Location|pushd)\s+(?:-LiteralPath\s+)?(.*)$/i.exec(parts[0]);
  if (!m) return { ok: false, why: `the first statement does not change directory: ${parts[0]}` };
  const arg = m[1];
  if (/^'(?:[^']|'')*'$/.test(arg)) return { ok: true, dir: arg.slice(1, -1).replace(/''/g, "'") };
  if (/^"[^"]*"$/.test(arg)) {
    const body = arg.slice(1, -1);
    if (/[$`]/.test(body)) return { ok: false, why: 'between double quotes PowerShell expands "$" and the backtick: the path is not the one written' };
    return { ok: true, dir: body };
  }
  if (/\s/.test(arg)) return { ok: false, why: 'the path is not quoted: Set-Location gets it as several arguments' };
  if (/['"$`(){};,&|]/.test(arg)) return { ok: false, why: 'the path is not quoted and holds characters PowerShell reads as syntax' };
  return { ok: true, dir: arg };
}

/** Where cmd.exe would start claude, or why it would not. */
function readCmd(line, id) {
  const { parts } = splitOutside(line, ['&&', '&'], ['"']);
  if (parts.length !== 2 || parts[1] !== `claude --resume ${id}`) {
    return { ok: false, why: /;\s*claude --resume/.test(line) ? '";" does not separate commands in cmd.exe (only & and && do): the whole line goes to `cd`, and claude is never started' : `not "<cd …> & claude --resume <id>": ${JSON.stringify(parts)}` };
  }
  // pushd changes the drive as well, and for a UNC path maps a drive letter to it first.
  const push = /^pushd\s+(.*)$/i.exec(parts[0]);
  if (push) {
    const arg = push[1];
    if (arg.includes("'") && !/^"[^"]*"$/.test(arg)) return { ok: false, why: 'single quotes do not quote in cmd.exe' };
    if (!/^"[^"]*"$/.test(arg) && /\s/.test(arg)) return { ok: false, why: 'the path is not quoted: pushd gets only its first word' };
    return { ok: true, dir: /^"[^"]*"$/.test(arg) ? arg.slice(1, -1) : arg };
  }
  const m = /^(?:cd|chdir)(\s+\/d)?\s+(.*)$/i.exec(parts[0]);
  if (!m) return { ok: false, why: `the first command does not change directory: ${parts[0]}` };
  const arg = m[2];
  if (arg.includes("'")) { if (!/^"[^"]*"$/.test(arg)) return { ok: false, why: 'single quotes do not quote in cmd.exe' }; }
  const dir = /^"[^"]*"$/.test(arg) ? arg.slice(1, -1) : arg;
  if (dir.startsWith('\\\\')) return { ok: false, why: 'cmd.exe cannot make a UNC path the current directory with `cd` (it takes pushd)' };
  if (/^[A-Za-z]:/.test(dir) && !m[1]) return { ok: false, why: '`cd` without /d does not change drive in cmd.exe: claude starts in the old directory' };
  return { ok: true, dir };
}

// ── running a line in bash ───────────────────────────────────────────────────────────────────────
const binDir = path.join(tmp, 'bin');
function runInBash(line, startDir, tag) {
  const record = path.join(tmp, `ran-${tag}`);
  const res = spawnSync('bash', ['-c', line], { cwd: startDir, encoding: 'utf8', timeout: 20_000, env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}`, LEDGER_RECORD: record, HOME: tmp } });
  if (res.error) throw new Error(`bash could not be run: ${res.error.message}`);
  let started = null;
  try { const [pwd, args] = fs.readFileSync(record, 'utf8').split('\0'); started = { pwd, args }; } catch { /* claude was not started */ }
  return { status: res.status, stderr: (res.stderr ?? '').trim().split('\n')[0], started };
}

async function main() {
  // The stand-in for claude: writes down where it was started and with what.
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'claude'), '#!/bin/sh\nprintf \'%s\\0%s\' "$(pwd -P)" "$*" > "$LEDGER_RECORD"\n', { mode: 0o755 });
  for (const c of POSIX) fs.mkdirSync(c.cwd, { recursive: true });
  const gitBashDir = path.join(tmp, 'gitbash');
  if (process.platform === 'win32') throw new Error('this script models Windows shells from a POSIX machine; on Windows run the copied lines in the real shells instead');
  for (const c of WINDOWS) fs.mkdirSync(path.join(gitBashDir, c.cwd), { recursive: true });

  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  const claude = path.join(tmp, 'claude');
  const now = Date.now();
  const all = [...POSIX, ...WINDOWS];
  writeTree(claude, all.map((c) => new FakeSession({ id: sid(c.n), cwd: c.cwd, start: 0 })
    .prompt(`Case ${c.n} tidy the build script`)
    .tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 1000 })
    .end('Tidied.')
    .endAt(now - (5 + c.n) * 60_000)));

  const tower = await startTower(['tower', '--port', '0', '--root', claude, '--home', path.join(tmp, 'home')]);
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await ctx.addInitScript(() => { try { if (!localStorage.getItem('centaur.lang')) localStorage.setItem('centaur.lang', 'en'); } catch { /* storage blocked */ } });
  const page = await ctx.newPage();
  await page.goto(tower.url);
  await page.waitForSelector('[data-session], .strip', { timeout: 30_000 });

  // ── what the copy button gives for each session ────────────────────────────────────────────────
  for (const c of all) {
    const id = sid(c.n);
    await page.evaluate((x) => { location.hash = `#/s/${x}`; }, id);
    await page.waitForFunction((n) => (document.querySelector('.deck h1')?.textContent ?? '').includes(`Case ${n} `), c.n, { timeout: 30_000 });
    await page.bringToFront();
    await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))); }));   // a click in the instant a deck is first drawn can be lost at 0851be3
    const button = page.locator('.deck-actions .btn').last();
    const menu = page.locator('.deck-actions select.resume-shell');
    const copy = async (shell) => {
      if (shell && await menu.count()) await menu.selectOption(shell);
      await page.evaluate(() => navigator.clipboard.writeText(''));
      let looks = 0;
      return until(async () => {
        if (looks % 10 === 0) await button.click();              // pressed again if nothing arrived for a second
        looks += 1;
        const text = await page.evaluate(() => navigator.clipboard.readText());
        return text.includes(id) ? text : null;
      }, WAIT, `the resume command of case ${c.n}${shell ? ` for ${shell}` : ''} on the clipboard`);
    };
    // A POSIX directory is pasted into bash. A Windows one is read three ways: each with the line for that shell.
    const shells = (await menu.count()) && WINDOWS.includes(c) ? { ps: 'powershell', cmd: 'cmd', bash: 'posix' } : null;
    c.line = await copy(shells ? null : (await menu.count()) ? 'posix' : null);
    c.lines = shells ? { ps: await copy(shells.ps), cmd: await copy(shells.cmd), bash: await copy(shells.bash) } : { ps: c.line, cmd: c.line, bash: c.line };
    if (shells) c.line = c.lines.ps;
    verbose(`copied [${c.key}] ${JSON.stringify(c.cwd)}\n    -> ${shells ? Object.entries(c.lines).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n    -> ') : JSON.stringify(c.line)}`);
  }
  await browser.close(); browser = null;
  await stopChild(tower.child);

  // ── POSIX directories: run the line ────────────────────────────────────────────────────────────
  const wrong = [];                    // { audit, text }
  for (const c of POSIX) {
    const ran = runInBash(c.line, tmp, `posix-${c.n}`);
    const ok = ran.status === 0 && ran.started && ran.started.pwd === fs.realpathSync(c.cwd) && ran.started.args === `--resume ${sid(c.n)}`;
    verbose(`bash  [${c.key}] ${ok ? 'ok' : 'WRONG'} status=${ran.status} started=${JSON.stringify(ran.started)} ${ran.stderr}`);
    if (c.key === 'control') {
      if (!ok) return ['UNDECIDED', `control failed: the line copied for a directory without special characters (${JSON.stringify(c.line)}) did not start claude there in bash (status ${ran.status}, ${ran.stderr})`];
      continue;
    }
    if (!ok) wrong.push({ audit: !!c.audit, posix: true, text: `bash, directory with ${c.key}: ${JSON.stringify(c.line.replace(tmp, '<tmp>'))} -> ${ran.started ? `claude started in ${ran.started.pwd.replace(tmp, '<tmp>')}` : `claude not started (${ran.stderr || `exit ${ran.status}`})`}` });
  }

  // ── Windows directories: three readings ────────────────────────────────────────────────────────
  for (const c of WINDOWS) {
    const id = sid(c.n);
    const ps = readPowerShell(c.lines.ps, id);
    const psOk = ps.ok && ps.dir === c.cwd;
    const cmd = readCmd(c.lines.cmd, id);
    const cmdOk = cmd.ok && cmd.dir === c.cwd;
    const ran = runInBash(c.lines.bash, gitBashDir, `win-${c.n}`);
    const bashOk = ran.status === 0 && ran.started && ran.started.pwd === path.join(gitBashDir, c.cwd) && ran.started.args === `--resume ${id}`;
    verbose(`win   [${c.key}]\n    PowerShell 5.1: ${JSON.stringify(c.lines.ps)} ${psOk ? 'ok' : `WRONG — ${ps.why ?? `reads the path as ${ps.dir}`}`}\n    cmd.exe: ${JSON.stringify(c.lines.cmd)} ${cmdOk ? 'ok' : `WRONG — ${cmd.why ?? `reads the path as ${cmd.dir}`}`}\n    Git Bash (run): ${JSON.stringify(c.lines.bash)} ${bashOk ? 'ok' : `WRONG — ${ran.started ? `claude started in ${ran.started.pwd}` : `claude not started (${ran.stderr || `exit ${ran.status}`})`}`}`);
    if (!psOk) { wrong.push({ audit: !!c.audit, text: `Windows PowerShell 5.1 [by grammar], ${c.key}: ${JSON.stringify(c.lines.ps)} — ${ps.why ?? `path read as ${ps.dir}`}` }); }
    if (!cmdOk) { wrong.push({ audit: !!c.audit, cmd: true, text: `cmd.exe [by grammar], ${c.key}: ${JSON.stringify(c.lines.cmd)} — ${cmd.why ?? `path read as ${cmd.dir}`}` }); }
    if (!bashOk) wrong.push({ audit: false, text: `Git Bash [run in bash], ${c.key}: ${JSON.stringify(c.lines.bash)} — ${ran.started ? (ran.started.pwd === gitBashDir ? `cd failed (${ran.stderr.replace(/^bash: line \d+: /, '')}) and claude started where the shell already was` : `claude started in ${ran.started.pwd.replace(`${gitBashDir}/`, '')}`) : `claude not started (${ran.stderr || `exit ${ran.status}`})`}` });
  }

  // ── verdict ────────────────────────────────────────────────────────────────────────────────────
  const posixWrong = wrong.filter((w) => w.posix);
  const mainLine = POSIX.find((c) => c.key === 'space').line.replace(tmp, '<tmp>');
  const perShell = WINDOWS.some((c) => c.lines.ps !== c.lines.cmd);
  if (!wrong.length) return ['FIXED', `bash starts claude in every directory tried (space, apostrophe, $ & ;, backtick " ( ) *, Korean), run for real, e.g. ${JSON.stringify(mainLine)}; the Windows lines${perShell ? ', each copied for its shell,' : ''} read right for PowerShell 5.1 and cmd.exe by grammar and run right in bash, e.g. ${JSON.stringify(WINDOWS[0].lines.ps)} and ${JSON.stringify(WINDOWS[0].lines.cmd)}`];
  if (posixWrong.some((w) => w.audit)) return ['OPEN', `${wrong.length} reading(s) wrong — ${wrong.filter((w) => w.audit).slice(0, 3).map((w) => w.text).join(' ; ')}`];
  // Group what is left by shell, one example each, so the line stays readable.
  const kinds = [['cmd.exe', wrong.filter((w) => w.cmd)], ['PowerShell 5.1', wrong.filter((w) => /^Windows PowerShell/.test(w.text))], ['Git Bash', wrong.filter((w) => /^Git Bash/.test(w.text))], ['bash', posixWrong]].filter(([, list]) => list.length);
  const psRight = !wrong.some((w) => /^Windows PowerShell/.test(w.text));
  return ['PARTIAL', `bash is right for every POSIX directory tried (run for real, e.g. ${JSON.stringify(mainLine)})${psRight ? `, and Windows PowerShell 5.1 reads all ${WINDOWS.length} Windows lines right [by grammar]` : ''}, but ${kinds.map(([name, list]) => `${name}: ${list.length} of ${name === 'bash' ? POSIX.length - 1 : WINDOWS.length} wrong, e.g. ${list[0].text}`).join(' ;; ')}`];
}

// One last line, whatever happens. Anything that escapes main(), or a run that does not end, is a
// harness failure and reads UNDECIDED — unless main() had already reached its verdict.
let verdict = null;
let ended = false;
function finish(v) {
  if (ended) return;
  ended = true;
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${v[0]}: ${v[1]}`);
  process.exit(EXIT[v[0]]);
}
const failed = (why) => ['UNDECIDED', `the harness could not run: ${String(why?.message ?? why).split('\n')[0]}`];
const bail = (why) => finish(verdict ?? failed(why));
process.on('unhandledRejection', bail);
process.on('uncaughtException', bail);
setTimeout(() => bail('not finished after 85 seconds'), 85_000).unref();
try { verdict = await main(); } catch (err) { verdict = failed(err); }
try { await cleanup(); } catch { /* best effort */ }
finish(verdict);
