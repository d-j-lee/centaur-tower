#!/usr/bin/env node
// product-13 — the raw-record dialog and the agents table must work from the keyboard.
//
//   node product-13.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3), four symptoms on a session's deck:
//   1. open a raw record and press Escape: the drawer closes AND the page jumps to the briefing —
//      the session and the step that was opened are gone;
//   2. while the drawer is open focus stays on the page behind it (no aria-modal, Tab walks the
//      controls underneath);
//   3. `j` (next session) switches the session underneath while the drawer keeps showing the
//      previous session's record;
//   4. a subagent's transcript can be opened only with a mouse: the rows of the agents table are
//      <tr onClick> with no focus stop and no link.
//
// What the script does on any checkout: writes three finished sessions, one with a subagent (with
// the checkout's own src/demo/fabricate.js), starts that checkout's tower (`bin/centaur.js tower`)
// and drives the page in Chromium with real key presses.
//   right for 1: Escape closes the drawer; the address is still the session's and the step that was
//                opened is still open
//   right for 2: focus is inside the dialog when it opens, the dialog says it is modal, and Tab /
//                Shift+Tab never leave it — also after focus was dropped on the page (what the audit did)
//   right for 3: `j`/`k` with the drawer open leave the address alone
//   right for 4: starting on the "Agents" tab, Tab reaches something inside the agents table and
//                Enter on it opens the subagent's transcript
// Close variations: `t` (timeline) and `/` (search box) with the drawer open; where focus is after
// the drawer closed; the same Escape on a subagent's own deck; and the browser's own Back (Alt+Left
// on a keyboard) with the drawer open — not a key the page handles, but the same picture as
// symptom 3 if the session underneath changes and the drawer keeps the old record.
//
// Controls (must hold on both trees, else UNDECIDED): with no drawer open `j` or `k` does move to
// another session (so a key that "does nothing" under the drawer was really delivered); the drawer
// opens and shows the record; Escape closes it; a mouse click on the subagent's row opens its
// transcript.
//
// A note on clicks: at 0851be3 a click made in the instant a deck is first drawn can be lost. The
// script therefore waits a moment after a deck appears and makes a click again when its effect
// (a step opened, a tab selected, the drawer on the page) is not there.
//
// What differs between the trees: the drawer is `.drawer[role=dialog]` in both; 0851be3 keeps its
// key handler in web/js/main.js, later trees in web/js/drawer.js — the script only presses keys and
// reads document.activeElement, location.hash and the page.
//
// Verdict: OPEN when all four symptoms still show; PARTIAL when some do, or a variation fails;
// FIXED when none does.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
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
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: tmp, USERPROFILE: tmp, TMPDIR: tmp }, cwd: tmp });
  children.add(child);
  let out = ''; let err = ''; let exited = null;
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', (code) => { exited = code; children.delete(child); });
  await until(() => {
    if (exited !== null) throw new Error(`the tower exited with ${exited}: ${err.trim().slice(0, 300)}`);
    return /open\s+\S+/.test(out) && /found\s+\d+/.test(out);
  }, WAIT, 'the tower to start');
  return { child, url: /open\s+(\S+)/.exec(out)[1] };
}

const stopChild = (child) => new Promise((resolve) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
  const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
  child.once('exit', () => { clearTimeout(hard); resolve(); });
  try { child.kill('SIGTERM'); } catch { clearTimeout(hard); resolve(); }
});

async function cleanup() {
  try { await browser?.close(); } catch { /* already closed */ }
  await Promise.all([...children].map(stopChild));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

const sid = (n) => `e000000${n}-bbbb-4000-8000-00000000000${n}`;
const A = sid(1);
const AGENT = 'Find the refund callers';
const TITLE = 'Fix the refund rounding';

async function main() {
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  const claude = path.join(tmp, 'claude');
  const now = Date.now();
  const quiet = (n, minutesAgo) => new FakeSession({ id: sid(n), cwd: `/work/job-${n}`, start: 0 }).prompt(`Job ${n}: tidy the build script`).tool('Bash', { command: 'npm run build' }, { text: 'ok', ms: 1000 }).end('Tidied.').endAt(now - minutesAgo * 60_000);
  writeTree(claude, [
    quiet(2, 5),
    new FakeSession({ id: A, cwd: '/work/refunds', start: 0 })
      .prompt(TITLE)
      .say('Reading the rounding code first.')
      .tool('Bash', { command: 'npm test -- refund' }, { text: 'ok', ms: 1000 })
      .agent({ type: 'Explore', description: AGENT, build: (sub) => sub.tool('Grep', { pattern: 'refund' }, { text: 'src/refund.js' }).end('Two callers.') })
      .tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 1000 })
      .end('Rounding fixed; both suites pass.')
      .endAt(now - 10 * 60_000),
    quiet(3, 15),
  ]);
  const tower = await startTower(['tower', '--port', '0', '--root', claude, '--home', path.join(tmp, 'home')]);
  browser = await createRequire(import.meta.url)('playwright').chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  await ctx.addInitScript(() => { try { if (!localStorage.getItem('centaur.lang')) localStorage.setItem('centaur.lang', 'en'); } catch { /* storage blocked */ } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(WAIT);
  await page.goto(tower.url);
  await page.waitForSelector('[data-session]');

  const hash = () => page.evaluate(() => location.hash);
  const settle = () => page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))); }));
  const drawerOpen = () => page.evaluate(() => !!document.querySelector('.drawer'));
  const focusAt = () => page.evaluate(() => {
    const el = document.activeElement;
    const inside = !!el?.closest?.('.drawer');
    const name = !el || el === document.body ? 'the page body' : `${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 24)}"`;
    return { inside, name };
  });
  const dropFocus = () => page.evaluate(() => { document.activeElement?.blur?.(); });
  const toDeck = async () => {
    if (await drawerOpen()) { await page.evaluate(() => { [...document.querySelectorAll('.drawer button')].find((b) => /close/i.test(b.innerText))?.click(); }); await page.waitForSelector('.drawer', { state: 'detached' }); }
    await page.evaluate((h) => { if (location.hash !== h) location.hash = h; }, `#/s/${A}`);
    await page.waitForFunction((title) => (document.querySelector('.deck h1')?.textContent ?? '').includes(title), TITLE);
    await settle();
  };
  /** Opens the first step of the story and presses Raw on its first item: the audit's "raw record of an expanded step". */
  const openDrawer = async () => {
    await toDeck();
    const chip = page.locator('.deck .chip').first();
    await until(async () => {
      if ((await chip.getAttribute('aria-expanded')) === 'true' && await page.$('.deck .items')) return true;
      await chip.click({ timeout: 5000 }).catch(() => {});
      await settle();
      return false;
    }, WAIT, 'the first step of the story to open', 50);
    await until(async () => {
      if (await drawerOpen()) return true;
      await page.locator('.deck .items button', { hasText: /^Raw$/ }).first().click({ timeout: 5000 }).catch(() => {});
      await settle();
      return drawerOpen();
    }, WAIT, 'the raw drawer to open', 50);
    await page.waitForFunction(() => /"type"/.test(document.querySelector('.drawer')?.innerText ?? '')).catch(() => { throw new Error('the raw drawer opened without the record in it'); });
    await settle();
  };
  /** Opens the Agents tab with the mouse (which leaves focus on the tab) and sees that it stays open. */
  const openAgents = async () => {
    const shown = () => page.evaluate((text) => [...document.querySelectorAll('.tab')].find((b) => b.innerText.trim().startsWith('Agents'))?.getAttribute('aria-selected') === 'true' && (document.querySelector('.tabpanel table')?.innerText ?? '').includes(text), AGENT);
    let held = 0;
    await until(async () => {
      if (await shown()) { held += 1; await settle(); return held >= 2; }
      held = 0;
      await page.locator('.tab', { hasText: /^Agents/ }).click();
      await settle();
      return false;
    }, WAIT, 'the Agents tab to stay open', 50);
  };
  const stepStillOpen = () => page.evaluate(() => document.querySelector('.deck .chip')?.getAttribute('aria-expanded') === 'true' && !!document.querySelector('.deck .items'));

  const symptoms = {};
  const extra = [];
  const say = (n, wrong, text) => { symptoms[n] = { wrong, text }; verbose(`  ${wrong ? 'WRONG' : 'ok   '} [${n}] ${text}`); };
  const vary = (wrong, text) => { if (wrong) extra.push(text); verbose(`  ${wrong ? 'WRONG' : 'ok   '} [variation] ${text}`); };

  // ── control: the session keys work when nothing is in the way ──────────────────────────────────
  await toDeck();
  await dropFocus();
  let moveKey = null;
  for (const key of ['j', 'k', 'j', 'k']) {                    // twice over: a key pressed while the board is still being drawn may find no handler yet
    await page.keyboard.press(key);
    await settle();
    if ((await hash()) !== `#/s/${A}`) { moveKey = key; break; }
  }
  if (!moveKey) return ['UNDECIDED', 'control failed: with no drawer open neither `j` nor `k` moved to another session, so this script cannot tell a key that is ignored from one that never arrived'];
  verbose(`  control: \`${moveKey}\` moves from the session to ${await hash()}`);

  // ── symptom 2: where focus is, and where Tab goes ──────────────────────────────────────────────
  await openDrawer();
  const opened = await focusAt();
  const modal = await page.evaluate(() => { const d = document.querySelector('.drawer'); const dialog = d.closest('[role="dialog"], dialog') ?? d; return dialog.getAttribute('aria-modal') === 'true' || (dialog.tagName === 'DIALOG' && dialog.matches(':modal')); });
  const strayed = [];
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    const at = await focusAt();
    if (!at.inside) strayed.push(`${key} -> ${at.name}`);
  }
  // what the audit did: focus dropped on the page, then Tab
  await dropFocus();
  await page.keyboard.press('Tab');
  const afterDrop = await focusAt();
  if (!afterDrop.inside) strayed.push(`Tab after focus was dropped -> ${afterDrop.name}`);
  const focusWrong = !opened.inside || !modal || strayed.length > 0;
  say(2, focusWrong, `drawer open: focus on ${opened.inside ? 'a control inside it' : `${opened.name} behind it`}, ${modal ? 'marked modal' : 'not marked modal'}, ${strayed.length ? `${strayed.length} of 15 Tab presses left it (${strayed.slice(0, 3).join(', ')})` : 'none of 15 Tab presses left it'}`);

  // ── symptom 3: the session keys under the drawer ───────────────────────────────────────────────
  await openDrawer();
  const moved = [];
  for (const [how, prepare] of [['focus where opening the drawer left it', async () => {}], ['focus dropped on the page', dropFocus]]) {
    for (const key of [moveKey, moveKey === 'j' ? 'k' : 'j']) {
      await prepare();
      await page.keyboard.press(key);
      await settle();
      const at = await hash();
      if (at !== `#/s/${A}`) { moved.push(`\`${key}\` with ${how} -> ${at}${(await drawerOpen()) ? ', drawer still open' : ''}`); await openDrawer(); }
    }
  }
  say(3, moved.length > 0, moved.length ? `drawer open: ${moved.join(' ; ')}` : 'drawer open: `j` and `k` leave the address alone, with focus where opening the drawer left it and with focus dropped on the page');

  // variations: the other global keys
  await openDrawer();
  await dropFocus();
  await page.keyboard.press('t');
  await settle();
  const afterT = await hash();
  vary(afterT !== `#/s/${A}`, `drawer open: \`t\` -> ${afterT}`);
  await openDrawer();
  await dropFocus();
  await page.keyboard.press('/');
  await settle();
  const afterSlash = await focusAt();
  vary(!afterSlash.inside && afterSlash.name !== 'the page body', `drawer open: \`/\` puts focus on ${afterSlash.inside ? 'a control inside the drawer' : afterSlash.name}`);

  // ── symptom 1: Escape ──────────────────────────────────────────────────────────────────────────
  await openDrawer();
  await page.keyboard.press('Escape');
  await settle();
  if (await drawerOpen()) return ['UNDECIDED', 'control failed: Escape did not close the raw drawer, which it does on every tree'];
  const afterEsc = await hash();
  const kept = afterEsc === `#/s/${A}` && await stepStillOpen();
  say(1, !kept, `Escape with the drawer open: drawer closed, address ${afterEsc}${afterEsc === `#/s/${A}` ? `, the opened step is ${(await stepStillOpen()) ? 'still open' : 'closed'}` : ' — the session and its opened step are gone'}`);
  if (afterEsc === `#/s/${A}`) {
    const back = await page.evaluate(() => { const el = document.activeElement; return { onDeck: !!el?.closest?.('.deck'), raw: el?.innerText?.trim() === 'Raw' }; });
    vary(!back.onDeck, `after the drawer closed focus is ${back.raw ? 'back on the Raw button that opened it' : back.onDeck ? 'on the deck' : 'nowhere on the deck'}`);
  }

  // ── symptom 4: the agents table from the keyboard ──────────────────────────────────────────────
  await toDeck();
  await openAgents();
  const walked = [];
  let reached = false;
  for (let i = 0; i < 40 && !reached; i += 1) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => { const el = document.activeElement; return { inTable: !!el?.closest?.('.tabpanel table'), name: !el || el === document.body ? 'the page body' : `${el.tagName.toLowerCase()} "${(el.innerText || '').trim().slice(0, 20)}"` }; });
    walked.push(at.name);
    reached = at.inTable;
  }
  let openedByKey = false;
  if (reached) {
    await page.keyboard.press('Enter');
    openedByKey = await page.waitForFunction(([id, title]) => location.hash.startsWith(`#/s/${id}/a/`) && (document.querySelector('.deck h1')?.textContent ?? '').includes(title), [A, AGENT], { timeout: 10_000 }).then(() => true, () => false);
  }
  say(4, !openedByKey, reached ? `agents tab: Tab reaches ${walked.at(-1)} in the table after ${walked.length} press(es); Enter ${openedByKey ? 'opens the subagent\'s transcript' : `does not open it (address ${await hash()})`}` : `agents tab: 40 Tab presses never stop inside the agents table (they went ${[...new Set(walked)].slice(0, 5).join(', ')}…)`);
  // control: the mouse opens it on every tree
  await toDeck();
  await openAgents();
  await page.locator('.tabpanel table').getByText(AGENT, { exact: true }).click();
  const byMouse = await page.waitForFunction(([id, title]) => location.hash.startsWith(`#/s/${id}/a/`) && (document.querySelector('.deck h1')?.textContent ?? '').includes(title), [A, AGENT], { timeout: WAIT }).then(() => true, () => false);
  if (!byMouse) return ['UNDECIDED', 'control failed: a mouse click on the subagent\'s row did not open its transcript, which it does on every tree'];

  // variation: Escape under a raw record on the subagent's own deck
  const agentHash = await hash();
  await settle();
  await page.locator('.deck button', { hasText: /^Raw$/ }).first().click();
  await page.waitForSelector('.drawer');
  await settle();
  await page.keyboard.press('Escape');
  await settle();
  const afterAgentEsc = await hash();
  vary(afterAgentEsc !== agentHash || await drawerOpen(), `subagent's deck, Escape with the drawer open: address ${afterAgentEsc}${afterAgentEsc === agentHash ? '' : ' — the subagent\'s transcript is gone'}`);

  // variation: the browser's own Back (Alt+Left on a keyboard) with the drawer open — not one of the
  // page's keys, but another way for the session underneath to change while a record is on show
  if (await drawerOpen()) { await page.evaluate(() => { [...document.querySelectorAll('.drawer button')].find((b) => /close/i.test(b.innerText))?.click(); }); await page.waitForSelector('.drawer', { state: 'detached' }); }
  await page.evaluate((h) => { location.hash = h; }, `#/s/${sid(2)}`);
  await page.waitForFunction(() => (document.querySelector('.deck h1')?.textContent ?? '').includes('Job 2'));
  await openDrawer();                                         // a new history entry for the session, and one of its records on show
  await page.goBack();
  await page.waitForFunction((h) => location.hash !== h, `#/s/${A}`);
  await settle();
  const under = await hash();
  const stale = under !== `#/s/${A}` && await drawerOpen();
  vary(stale, `browser Back (Alt+Left) with the drawer open: the address goes to ${under} and the drawer ${stale ? 'stays open, still showing the record of the session that was left' : 'is closed'}`);

  // ── verdict ────────────────────────────────────────────────────────────────────────────────────
  const order = [1, 2, 3, 4];
  const wrong = order.filter((n) => symptoms[n].wrong);
  const detail = (list) => list.map((n) => `(${n}) ${symptoms[n].text}`).join(' ; ');
  if (!wrong.length && !extra.length) return ['FIXED', detail(order)];
  if (wrong.length === order.length) return ['OPEN', detail(wrong)];
  return ['PARTIAL', `${wrong.length ? `still wrong: ${detail(wrong)}` : 'the four audited symptoms are gone'}${extra.length ? ` ; variations wrong: ${extra.join(' ; ')}` : ''}`];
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
