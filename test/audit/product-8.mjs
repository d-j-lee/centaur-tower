#!/usr/bin/env node
// product-8 — an empty board must say why it is empty, and sessions older than --days must be reachable from the page.
//
//   node product-8.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): someone returns after five weeks. The board says "No sessions
// yet / Start Claude Code and its strip appears here", the footer says "0 session(s) · 1 archived",
// and there is not one link or button: the session opens only if you already know its id and type
// #/s/<id>. With --root (or CLAUDE_CONFIG_DIR) pointing at a directory that does not exist, the page
// says the same thing plus "Watching <path>"; the "(no projects directory yet)" hint is only in the
// terminal.
//
// What this script does on any checkout: builds config directories with that checkout's fixture
// builder (file times set back as needed), starts that checkout's tower on each
// (`bin/centaur.js tower --port 0 --root … --home …`), opens the real page in Chromium and reads the
// two panes. Nothing is judged by wording: a page "says why" when it holds text that the page of a
// truly empty config directory does not hold (paths and numbers blanked), and "reachable" means that
// following the links the panes offer ends on the old session's deck, with its title on screen.
//   control    a config directory with an empty projects/ gives the plain empty board with no way
//              in; one with a fresh session gives a strip — on every tree. The terminal's
//              "found N recent, M archived" must match each fixture. Else UNDECIDED.
//   listed     one session, 40 days old [says why + reachable] · --root at a directory that does not
//              exist [says why]
//   variation  three old sessions · a 3-day-old session under --days 1 · CLAUDE_CONFIG_DIR (no --root)
//              at a missing directory · --root at a directory that exists but has no projects/ ·
//              one fresh + one old session [reachable] · two roots, one fresh and one missing
//              [the page says something a one-root page does not]
//
// What differs between the trees:
//   - 0851be3 has GET /api/archive but no page for it; 5bf42bf adds an #/archive view, links to it
//     from the empty board and from the footer, and marks a root without projects/. The script
//     follows whatever links are there, so a tree that listed the old sessions in place would pass too.
//   - both print "watch <root>" and "found N recent session(s), M archived" at start.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints every case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
process.env.TMPDIR = tmp; process.env.TEMP = tmp; process.env.TMP = tmp;   // Chromium's scratch profile lands under the same directory
const baseEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp };
const sid = (n) => `0000a008-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 24 * 3_600_000;
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
let browser = null;
let said = false;

async function finish(word, text) {
  if (said) return;
  said = true;
  try { await browser?.close(); } catch { /* already gone */ }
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

/** Polls until `probe` gives something truthy. Running out of time is a harness failure, never a verdict. */
async function until(probe, what, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
async function within(probe, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) return null;
    await sleep(60);
  }
}

let towers = 0;
/** Starts the checkout's tower with these options. @returns {{url, said, stop}} said: what it printed about roots and sessions */
async function startTower(options, env = {}) {
  towers += 1;
  const home = path.join(tmp, `home-${towers}`);
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'tower', '--port', '0', '--home', home, ...options], { env: { ...baseEnv, CENTAUR_HOME: home, CLAUDE_CONFIG_DIR: path.join(tmp, 'unused-config'), ...env }, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let out = ''; let err = ''; let exited = null;
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const gone = new Promise((resolve) => { child.on('exit', (code) => { exited = code; children.delete(child); resolve(); }); });
  await until(() => { if (exited !== null) throw new Error(`the tower exited (${exited}): ${err.trim() || out.trim()}`); return /open\s+http\S+/.test(out) && /found\s+\d+/.test(out); }, 'the tower to start');
  const url = /open\s+(http\S+)/.exec(out)[1];
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error(`the tower is not on 127.0.0.1: ${url}`);
  const found = /found\s+(\d+) recent session\(s\), (\d+) archived/.exec(out);
  return { url, recent: found ? Number(found[1]) : null, archived: found ? Number(found[2]) : null, terminal: out.split('\n').filter((l) => /watch|found/.test(l)).map((l) => l.trim().replace(/\s+/g, ' ').split(tmp).join('<scratch>')).join(' / '), stop: () => { child.kill('SIGTERM'); return gone; } };
}

// The text of the two panes that a sighted reader can get to — paths and numbers blanked, pieces of at least six letters.
const paneTexts = (page, scratch) => page.evaluate((scratchDir) => {
  const out = [];
  for (const pane of document.querySelectorAll('.rack-pane, main.deck-pane')) {
    const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) continue;
      const text = node.nodeValue.split(scratchDir).join('').replace(/[\\/][\w.\\/-]+/g, ' ').replace(/\d+/g, '#').trim().replace(/\s+/g, ' ');
      if ((text.match(/\p{L}/gu) ?? []).length >= 6) out.push(text);
    }
  }
  return out;
}, scratch);
const added = (before, after) => [...new Set(after.filter((l) => !before.includes(l)))].sort((x, y) => y.length - x.length);
const quote = (list, n = 2) => list.slice(0, n).map((x) => `"${x.slice(0, 110)}"`).join(' + ');

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`no checkout at ${root}`);
  const { FakeSession, writeTree, encodeCwd } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  const now = Date.now();
  const made = [];
  /** A session that last moved `days` ago: its records and its file's time both say so. */
  const session = (n, name, title, days) => ({ id: sid(n), name, title, days, fake: new FakeSession({ id: sid(n), cwd: `/work/${name}`, start: 0, name }).prompt(title).tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 900 }).end('Finished.').endAt(now - days * DAY - 60_000) });
  const config = (dir, sessions) => {
    const at = path.join(tmp, dir);
    writeTree(at, sessions.map((s) => s.fake));
    fs.mkdirSync(path.join(at, 'projects'), { recursive: true });
    for (const s of sessions) { const file = path.join(at, 'projects', encodeCwd(`/work/${s.name}`), `${s.id}.jsonl`); const t = new Date(now - s.days * DAY - 60_000); fs.utimesSync(file, t, t); }
    made.push(at);
    return at;
  };
  const old = session(1, 'old-project', 'An old piece of work from last month.', 40);
  const fresh = session(2, 'fresh-project', 'Tidy the build script today.', 0);
  const trio = [session(3, 'legacy-a', 'Legacy work on the importer.', 45), session(4, 'legacy-b', 'Legacy work on the exporter.', 50), session(5, 'legacy-c', 'Legacy work on the scheduler.', 60)];
  const recentish = session(6, 'three-days', 'Something from three days ago.', 3);
  const mixedOld = session(7, 'mixed-old', 'The older half of a mixed board.', 40);
  const mixedNew = session(8, 'mixed-new', 'The newer half of a mixed board.', 0);
  const dirs = {
    empty: config('cfg-empty', []), fresh: config('cfg-fresh', [fresh]), old: config('cfg-old', [old]), trio: config('cfg-trio', trio),
    recentish: config('cfg-recentish', [recentish]), mixed: config('cfg-mixed', [mixedOld, mixedNew]),
    missing: path.join(tmp, 'cfg-no-such-dir'), missingEnv: path.join(tmp, 'cfg-no-such-dir-env'), bare: path.join(tmp, 'cfg-without-projects'),
  };
  fs.mkdirSync(dirs.bare);

  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  await context.addInitScript(() => { try { localStorage.setItem('centaur.lang', 'en'); } catch { /* defaults apply */ } });

  /** Opens the board of a tower started with `options` and reads it. `use` gets the page while the tower is up. */
  async function board(name, options, expect, use, env) {
    const tower = await startTower(options, env);
    if (tower.recent !== expect.recent || tower.archived !== expect.archived) throw new Error(`${name}: the fixture is not what was meant — the tower says "${tower.terminal}"`);
    const page = await context.newPage();
    await page.goto(tower.url);
    // The footer of the briefing appears once the page knows where the tower looks: the panes are complete then.
    await until(() => page.evaluate(() => !!document.querySelector('main.deck-pane .health') && (document.querySelector('.rack-pane')?.innerText.trim().length ?? 0) > 0), `the board of "${name}"`);
    const texts = await paneTexts(page, tmp);
    const strips = await page.evaluate(() => [...document.querySelectorAll('[data-session]')].map((el) => el.dataset.session));
    const extra = use ? await use(page) : null;
    await page.close();
    await tower.stop();
    verbose(`[board] ${name}: terminal "${tower.terminal}" · ${strips.length} strip(s) · ${texts.length} pieces of text`);
    return { texts, strips, extra, terminal: tower.terminal };
  }
  /** Follows what the panes offer until the deck of session `s` is on screen. @returns the route taken, or null */
  async function reach(page, s, known = []) {
    const hrefs = await page.evaluate(() => [...document.querySelectorAll('.rack-pane a[href^="#/"], main.deck-pane a[href^="#/"]')].filter((a) => a.getClientRects().length > 0).map((a) => a.getAttribute('href')));
    const direct = hrefs.find((h) => h === `#/s/${s.id}`);
    const onward = hrefs.filter((h) => !h.startsWith('#/s/') && h !== '#/' && !known.includes(h));
    const controls = await page.evaluate(() => document.querySelectorAll('.rack-pane a, .rack-pane button, main.deck-pane a, main.deck-pane button').length);
    if (!direct && !onward.length) return { route: null, controls };
    let route = direct ? 'a link to the session' : `the link to ${onward[0]}`;
    await page.locator(`.rack-pane a[href="${direct ?? onward[0]}"], main.deck-pane a[href="${direct ?? onward[0]}"]`).first().click();
    if (!direct) {
      const listed = await within(() => page.evaluate((id) => !!document.querySelector(`main.deck-pane a[href="#/s/${id}"]`), s.id), 6000);
      if (!listed) return { route: null, controls, deadEnd: onward[0] };
      await page.locator(`main.deck-pane a[href="#/s/${s.id}"]`).first().click();
      route += ', then the session in the list there';
    }
    const opened = await within(() => page.evaluate((title) => (document.querySelector('main.deck-pane .deck h1')?.textContent ?? '').includes(title), s.title), 8000);
    return { route: opened ? route : null, controls, deadEnd: opened ? null : 'the session did not open' };
  }

  // ── controls ──
  const empty = await board('an empty projects/', ['--root', dirs.empty], { recent: 0, archived: 0 }, (page) => reach(page, old));
  if (empty.strips.length || empty.extra.route) return finish('UNDECIDED', 'control failed: the board of an empty config directory is not empty');
  const one = await board('a fresh session', ['--root', dirs.fresh], { recent: 1, archived: 0 });
  if (one.strips.length !== 1 || one.strips[0] !== fresh.id) return finish('UNDECIDED', `control failed: a fresh session does not give one strip (${one.strips.length})`);
  verbose(`[control] the plain empty board reads: ${quote(empty.texts, 4)}`);

  const results = [];
  const note = (kind, name, right, what) => { results.push({ kind, name, right, what }); verbose(`[${right ? 'right' : 'WRONG'}] ${name}: ${what}`); };

  // Old sessions only: does the board say why it is empty, and is the session reachable?
  const oldOnly = async (kind, name, options, expect, target) => {
    const b = await board(name, options, expect, (page) => reach(page, target));
    const says = added(empty.texts, b.texts);
    const right = says.length > 0 && !!b.extra.route && b.strips.length === 0;
    note(kind, name, right, `${says.length ? `the board says ${quote(says)}` : `the board reads exactly like one that never had a session (${quote(b.texts, 2)})`}; ${b.extra.route ? `the session opens through ${b.extra.route}` : `nothing in the panes leads to it (${b.extra.controls} links or buttons${b.extra.deadEnd ? `; ${b.extra.deadEnd} is a dead end` : ''})`}`);
  };
  await oldOnly('listed', 'one session, 40 days old', ['--root', dirs.old], { recent: 0, archived: 1 }, old);

  // A root that is not there.
  const noRoot = async (kind, name, options, env) => {
    const b = await board(name, options, { recent: 0, archived: 0 }, null, env);
    const says = added(empty.texts, b.texts);
    note(kind, name, says.length > 0, says.length ? `the board says ${quote(says)}` : `the board reads exactly like one whose directory exists and is empty (${quote(b.texts, 2)}); only the terminal says "${b.terminal}"`);
  };
  await noRoot('listed', '--root at a directory that does not exist', ['--root', dirs.missing]);

  await oldOnly('variation', 'three old sessions', ['--root', dirs.trio], { recent: 0, archived: 3 }, trio[1]);
  await oldOnly('variation', 'a 3-day-old session under --days 1', ['--root', dirs.recentish, '--days', '1'], { recent: 0, archived: 1 }, recentish);
  await noRoot('variation', 'CLAUDE_CONFIG_DIR at a missing directory', [], { CLAUDE_CONFIG_DIR: dirs.missingEnv });
  await noRoot('variation', '--root at a directory without projects/', ['--root', dirs.bare]);

  // A board that is not empty, with an old session beside the fresh one.
  {
    const b = await board('one fresh and one old session', ['--root', dirs.mixed], { recent: 1, archived: 1 }, (page) => reach(page, mixedOld, [`#/s/${mixedNew.id}`]));
    note('variation', 'one fresh and one old session', !!b.extra.route, b.extra.route ? `the old session opens through ${b.extra.route}` : `the board shows the fresh one and counts the other; nothing in the panes leads to it${b.extra.deadEnd ? ` (${b.extra.deadEnd} is a dead end)` : ''}`);
  }
  // Two roots, one of them missing: the page of a one-root tower is the measure.
  {
    const b = await board('two roots, one missing', ['--root', dirs.fresh, '--root', dirs.missing], { recent: 1, archived: 0 });
    const says = added(one.texts, b.texts);
    note('variation', 'two roots, one fresh and one missing', says.length > 0, says.length ? `the board says ${quote(says)}` : 'the board reads exactly like the one-root board; the missing root is only listed as watched');
  }

  const listed = results.filter((r) => r.kind === 'listed');
  const wrong = results.filter((r) => !r.right);
  const tell = (list) => list.map((r) => `${r.name} — ${r.what}`).join(' | ');
  if (!wrong.length) return finish('FIXED', `${tell(listed)}. All ${results.length - listed.length} variations right as well (${results.filter((r) => r.kind === 'variation').map((r) => r.name).join('; ')}).`);
  if (listed.every((r) => !r.right)) return finish('OPEN', `${tell(listed)}. Variations wrong: ${wrong.length - listed.length} of ${results.length - listed.length}.`);
  return finish('PARTIAL', `still wrong: ${tell(wrong)}. Right: ${results.filter((r) => r.right).map((r) => r.name).join('; ')}.`);
}

main().catch((e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
