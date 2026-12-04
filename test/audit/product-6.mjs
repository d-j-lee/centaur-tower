#!/usr/bin/env node
// product-6 — after opening the directive composer or the north-star editor, what you type must land in the field.
//
//   node product-6.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): click "Leave a directive for this session" and start typing
// "try the config first": the first key, `t`, is taken as the timeline shortcut — the deck is gone and
// nothing was typed. The same after "Edit" on the north star ("keep it small" → `k`, `t`). The
// clicked button is replaced by a textarea that never gets the focus, so keys go to the page, whose
// single-key shortcuts (`j`, `k`, `t`, `/`) all fire.
//
// What this script does on any checkout: writes four sessions with that checkout's fixture builder
// (one of them with a north star pinned on disk), starts that checkout's tower
// (`bin/centaur.js tower --port 0`), and for every case opens a session in a fresh Chromium tab,
// opens the composer or the editor the way the case says, waits until the field is on the page (not
// until it has the focus — that is what is being tested) and types with the keyboard.
//   right   the tab is still on that session and the field holds exactly what was typed
//   wrong   anything else (the address moved, or the text is not in the field)
//   control    clicking into the composer's field and typing works on every tree; with nothing open,
//              `t` does go to the timeline on every tree (so the shortcuts are live). Else UNDECIDED.
//   listed     composer by click + "try the config first" · editor by click + "keep it small" ·
//              composer by click + "just"
//   variation  composer opened with the keyboard (Enter on the button) · editor opened with the
//              keyboard · composer + "/tmp is fine, just keep track" (every shortcut key) · editor on a
//              north star that was pinned on disk · editor opened, cancelled, opened again · composer
//              in a 900px window
//   further    composer: send a directive, then type the next one without clicking (a different
//              moment than "right after opening": reported, not counted)
//
// What differs between the trees:
//   - the north star's Edit: 0851be3 and 5bf42bf draw it as the button in `.north-label`; for a pin
//     5bf42bf read from disk and has not had confirmed, it is the second button of `.north-hold`.
//     The script takes whichever is there. Fields: `.compose textarea`, `.north textarea` on both.
//   - 5bf42bf restores unsent text when a session is reopened and then does not take the focus;
//     every case here starts in a fresh tab, so nothing is being restored.
//   - trees with one-time tickets (D32) print a #ticket= link instead of #token=: the script claims
//     it for the token and opens every tab on a link minted for it.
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
const claudeDir = path.join(tmp, 'claude');
const homeDir = path.join(tmp, 'home');
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir };
const sid = (n) => `0000a006-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C, PINNED] = [sid(1), sid(2), sid(3), sid(4)];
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

async function startTower() {
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'tower', '--port', '0', '--root', claudeDir, '--home', homeDir], { env: childEnv, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let out = ''; let err = ''; let exited = null;
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', (code) => { exited = code; children.delete(child); });
  await until(() => { if (exited !== null) throw new Error(`the tower exited (${exited}): ${err.trim() || out.trim()}`); return /open\s+http\S+/.test(out) && /found\s+\d+/.test(out); }, 'the tower to start');
  const url = /open\s+(http\S+)/.exec(out)[1];
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) throw new Error(`the tower is not on 127.0.0.1: ${url}`);
  const base = url.split('#')[0];
  let token = url.split('#token=')[1] ?? '';
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would,
  // and gives each tab a link of its own, minted with that token. On other trees every tab opens the printed link.
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(url)?.[1];
  if (!token && ticket) token = (await (await fetch(`${base}api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token ?? '';
  if (!token) throw new Error('the printed link carries no token, nor a ticket that gives one');
  const link = async () => (!ticket ? url : (await (await fetch(`${base}api/tickets`, { method: 'POST', headers: { 'x-centaur-token': token, 'content-type': 'application/json' }, body: '{"kind":"page"}' })).json()).link);
  return { url, base, token, link };
}

const COMPOSER = '.compose textarea';
const EDITOR = '.north textarea';
const composeButton = (page) => page.locator('.compose-closed');
const editButton = async (page) => {
  const plain = page.locator('.north .north-label button');
  return (await plain.count()) ? plain.first() : page.locator('.north .north-hold button:not(.is-primary)').first();
};
// How a case opens its field.
const OPEN = {
  'composer by click': async (page) => { await composeButton(page).click(); return COMPOSER; },
  'composer by keyboard': async (page) => { await composeButton(page).focus(); await page.keyboard.press('Enter'); return COMPOSER; },
  'editor by click': async (page) => { await (await editButton(page)).click(); return EDITOR; },
  'editor by keyboard': async (page) => { await (await editButton(page)).focus(); await page.keyboard.press('Enter'); return EDITOR; },
  'editor, cancelled, opened again': async (page) => {
    await (await editButton(page)).click();
    await until(() => page.evaluate((sel) => !!document.querySelector(sel), EDITOR), 'the editor');
    await page.locator('.north .row .btn:not(.is-primary)').first().click();           // Cancel
    await until(() => page.evaluate((sel) => !document.querySelector(sel), EDITOR), 'the editor to close');
    await (await editButton(page)).click();
    return EDITOR;
  },
  'composer, then a click into its field': async (page) => {
    await composeButton(page).click();
    await until(() => page.evaluate((sel) => !!document.querySelector(sel), COMPOSER), 'the composer');
    await page.locator(COMPOSER).click();
    return COMPOSER;
  },
};

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`no checkout at ${root}`);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  const now = Date.now();
  const session = (id, name, ask, minutes) => new FakeSession({ id, cwd: `/work/${name}`, start: 0, name }).prompt(ask).tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 900 }).end('Done; the suite passes.').endAt(now - minutes * 60_000);
  writeTree(claudeDir, [session(A, 'alpha', 'Tidy the build script.', 200), session(B, 'bravo', 'Fix the flaky checkout test.', 210), session(C, 'charlie', 'Document the retry policy.', 220), session(PINNED, 'delta', 'Move billing to the new ledger.', 230)]);
  // A north star the human pinned in an earlier run of the tower: the desk's journal, as the tower writes it.
  const pinDir = path.join(homeDir, 'sessions', PINNED);
  fs.mkdirSync(pinDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(pinDir, 'northstar.json'), JSON.stringify({ text: 'Move billing to the new ledger without changing any invoice total.', source: 'human', updatedAt: now - 3_600_000 }), { mode: 0o600 });

  const tower = await startTower();
  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();

  async function openSession(id, width = 1440) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'en-US' });
    await context.addInitScript(() => { try { localStorage.setItem('centaur.lang', 'en'); } catch { /* defaults apply */ } });
    const page = await context.newPage();
    await page.goto(await tower.link());
    await until(() => page.evaluate(() => document.querySelectorAll('[data-session]').length >= 4), 'the board');
    await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
    await until(() => page.evaluate(() => !!document.querySelector('main.deck-pane .deck .north') && !!document.querySelector('.compose-closed, .compose textarea')), 'the session to open');
    return { context, page };
  }
  const frames = (page) => page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); })).catch(() => {});

  async function typeAfter(c) {
    const { context, page } = await openSession(c.id, c.width);
    const field = await OPEN[c.open](page);
    await until(() => page.evaluate((sel) => !!document.querySelector(sel), field), `the field of "${c.name}"`);
    const had = await page.evaluate((sel) => document.querySelector(sel).value, field);
    await page.keyboard.type(c.text, { delay: 8 });
    await frames(page);
    const got = await page.evaluate((sel) => ({ hash: location.hash, value: document.querySelector(sel)?.value ?? null, focus: document.activeElement === document.querySelector(sel) ? 'the field' : (document.activeElement?.tagName ?? 'nothing').toLowerCase() }), field);
    await context.close();
    const stayed = got.hash === `#/s/${c.id}`;
    const typed = got.value !== null && got.value !== had && (got.value === c.text || got.value === `${had}${c.text}` || got.value === `${c.text}${had}`);
    const right = stayed && typed;
    const what = right ? `"${c.text}" is in the field` : `${stayed ? 'the tab stayed on the session' : `the tab went to ${got.hash}`}; the field ${got.value === null ? 'is gone' : got.value === had ? 'got nothing' : `holds "${got.value.slice(0, 40)}"`}; the focus was on ${got.focus}`;
    verbose(`[${right ? 'right' : 'WRONG'}] ${c.name}: ${what}`);
    return { ...c, right, what };
  }

  const cases = [
    { kind: 'control', name: 'composer, clicked into, "try the config first"', id: A, open: 'composer, then a click into its field', text: 'try the config first' },
    { kind: 'listed', name: 'composer opened by click, "try the config first"', id: A, open: 'composer by click', text: 'try the config first' },
    { kind: 'listed', name: 'north-star editor opened by click, "keep it small"', id: B, open: 'editor by click', text: 'keep it small' },
    { kind: 'listed', name: 'composer opened by click, "just"', id: C, open: 'composer by click', text: 'just' },
    { kind: 'variation', name: 'composer opened with Enter, "take the smaller step first"', id: B, open: 'composer by keyboard', text: 'take the smaller step first' },
    { kind: 'variation', name: 'editor opened with Enter, "keep it tidy"', id: A, open: 'editor by keyboard', text: 'keep it tidy' },
    { kind: 'variation', name: 'composer, "/tmp is fine, just keep track"', id: C, open: 'composer by click', text: '/tmp is fine, just keep track' },
    { kind: 'variation', name: 'editor on a north star pinned on disk, "keep the totals, then tidy"', id: PINNED, open: 'editor by click', text: 'keep the totals, then tidy' },
    { kind: 'variation', name: 'editor opened, cancelled, opened again, "keep it small"', id: C, open: 'editor, cancelled, opened again', text: 'keep it small' },
    { kind: 'variation', name: 'composer in a 900px window, "try the config first"', id: A, open: 'composer by click', text: 'try the config first', width: 900 },
  ];
  const results = [];
  for (const c of cases) results.push(await typeAfter(c));

  // Control: the shortcuts are live — with nothing open, `t` leaves the session for the timeline.
  {
    const { context, page } = await openSession(A);
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press('t');
    await frames(page);
    const hash = await page.evaluate(() => location.hash);
    await context.close();
    results.push({ kind: 'control', name: 'with nothing open, `t`', right: hash === '#/timeline', what: `the tab went to ${hash}` });
    verbose(`[control] with nothing open, t → ${hash}`);
  }

  // Further: send, then type the next directive without clicking.
  let further = '';
  {
    const { context, page } = await openSession(B);
    await composeButton(page).click();
    await until(() => page.evaluate((sel) => !!document.querySelector(sel), COMPOSER), 'the composer');
    await page.locator(COMPOSER).fill('first check the config');
    await page.locator('.compose .btn.is-primary').click();
    await until(() => page.evaluate((sel) => document.querySelector(sel)?.value === '' && document.querySelectorAll('.compose .directives li').length > 0, COMPOSER), 'the directive to be queued');
    await page.keyboard.type('then run the tests', { delay: 8 });
    await frames(page);
    const got = await page.evaluate((sel) => ({ hash: location.hash, value: document.querySelector(sel)?.value ?? null }), COMPOSER);
    await context.close();
    const ok = got.hash === `#/s/${B}` && got.value === 'then run the tests';
    further = ok ? '' : ` Not counted (a different moment): after sending a directive, typing the next one without clicking ${got.hash === `#/s/${B}` ? `leaves the field ${got.value ? `with "${got.value}"` : 'empty'}` : `takes the tab to ${got.hash}`}.`;
    verbose(`[further] after Send, typing on: ${JSON.stringify(got)}`);
  }

  const failedControl = results.filter((r) => r.kind === 'control' && !r.right);
  if (failedControl.length) return finish('UNDECIDED', `a control did not behave as on every tree — ${failedControl.map((r) => `${r.name}: ${r.what}`).join(' | ')}`);
  const judged = results.filter((r) => r.kind !== 'control');
  const listed = judged.filter((r) => r.kind === 'listed');
  const wrong = judged.filter((r) => !r.right);
  const tell = (list) => list.map((r) => `${r.name} → ${r.what}`).join(' | ');
  if (!wrong.length) return finish('FIXED', `all ${judged.length} cases right: ${tell(listed)}; and ${judged.length - listed.length} variations (opened with the keyboard, every shortcut key, a pin from disk, reopened, 900px).${further}`);
  if (listed.every((r) => !r.right)) return finish('OPEN', `${tell(listed)}. Variations wrong: ${wrong.length - listed.length} of ${judged.length - listed.length}.${further}`);
  return finish('PARTIAL', `still wrong: ${tell(wrong)}. Right: ${judged.filter((r) => r.right).map((r) => r.name).join('; ')}.${further}`);
}

main().catch((e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
