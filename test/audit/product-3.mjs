#!/usr/bin/env node
// product-3 — when the tower stops or restarts, does an open page say so, stop offering dead controls, and recover?
//
//   node product-3.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): every restart mints a new token, so this is the daily path.
//   - Tower stopped: the only change is a small "Disconnected" pill; the board still offers an
//     Allow/Deny card, and Allow does nothing and says nothing; clicking a strip shows "This session
//     could not be found."
//   - Tower restarted: the page stays Disconnected for good and never says it is locked.
//   - Pasting the newly printed link into the same tab changes nothing; only a manual reload works.
//   - A tab on the "Locked" screen stays locked after the printed link is opened in that tab.
//   - On a 390px phone the pill is hidden, so there is no signal at all.
//   - The Korean UI shows the browser's raw English error string.
//
// What this script does on any checkout: writes three sessions with that checkout's fixture builder,
// starts that checkout's tower (`bin/centaur.js tower --port 0`), opens the real page in Chromium
// three times (1440px English on the board · 390px English · 1440px Korean on a session with a
// directive typed), files one approval request through the real hook, then stops the tower with
// SIGTERM, looks, starts it again on the same port and state directory (so: a new token), and looks again.
// Nothing is judged by wording: "says something" means text a sighted reader can get to that was
// nowhere on the page before (the pill itself left out; a screen-reader-only status does not
// count), and "not found" is whatever that checkout's page shows for a session id that does not exist.
//   A  stopped: the page offers Allow — pressing it (or finding it switched off) comes with words     [right: new words]
//   B  stopped: opening a session never opened before                                                  [wrong: the "not found" page]
//   C  stopped: opening the session that was open a minute ago (variation)                             [wrong: the "not found" page]
//   D  stopped, 390px: any words at all about it, within the window                                    [right: new words in view]
//   E  stopped, Korean: sending the typed directive                                                    [wrong: a new line without one Korean letter]
//   F  restarted: the page, having been answered 401 by the new tower, says so                         [right: new words]
//   G  restarted: the same on the Korean page with a session open, and at 390px (variation)            [right: new words]
//   H  restarted: the new link pasted into the same tab                                                [right: live board, token out of the address]
//   I  a tab on the locked screen, then the printed link in that tab                                   [right: live board]
//   J  the new link pasted into the Korean tab, whose address is a session's (variation)               [right: live board]
//   control  before the stop the board is live with strips and the card; "not found" is shown for an
//            unknown id; at the end a fresh tab with the new link shows the board. Any failing → UNDECIDED
//
// What differs between the trees:
//   - 0851be3 draws the approval card inside the briefing, 5bf42bf in a band above the page (which
//     may start folded: the script opens it). Both use [data-approval] and .btn.is-primary for Allow.
//   - 5bf42bf has a hashchange handler in boot.js and a locked screen for a page whose token the
//     tower no longer knows; 0851be3 has neither. The script only looks at what ends up on screen.
//   - `.live.is-off` (the pill's "off" state, also when hidden by CSS) exists on both and is used
//     only to know that the page has noticed the stop.
//   - trees with one-time tickets (D32) print a #ticket= link instead of #token=: the script claims
//     it for the token, and wherever a tab is given "the printed link" it is given a link minted for
//     it with that token (a ticket opens the page once).
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints every step to stderr.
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
const sid = (n) => `0000a003-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C] = [sid(1), sid(2), sid(3)];
const UNKNOWN = '0000dead-0000-4000-8000-00000000dead';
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
    await sleep(60);
  }
}
/** The same, for something a tree with the defect never does: gives null when the time is up. */
async function within(probe, ms) {
  const end = Date.now() + ms;
  for (;;) {
    let got = null;
    try { got = await probe(); } catch { /* the page is between two documents */ }
    if (got) return got;
    if (Date.now() > end) return null;
    await sleep(80);
  }
}

function track(child) {
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

async function startTower(port) {
  const child = track(spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'tower', '--port', String(port), '--root', claudeDir, '--home', homeDir], { env: childEnv, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] }));
  let out = ''; let err = ''; let exited = null;
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('exit', (code) => { exited = code; });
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
  return { child, url, base, token, link, port: Number(new URL(url).port) };
}
const stopTower = (tower) => new Promise((resolve) => { if (tower.child.exitCode !== null || tower.child.signalCode) return resolve(); tower.child.on('exit', resolve); tower.child.kill('SIGTERM'); });

function runHook(input) {
  const child = track(spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'hook', 'PreToolUse'], { env: childEnv, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] }));
  const run = { exited: false, out: '' };
  child.stdout.on('data', (d) => { run.out += d; });
  child.stderr.on('data', () => {});
  run.done = new Promise((resolve) => { child.on('close', () => { run.exited = true; resolve(run); }); });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(input));
  return run;
}

// ── what is on the page ─────────────────────────────────────────────────────────────────────────
// Every piece of text on the page or inside `scope` (numbers blanked, the connection pill left out,
// at least six letters). how: 'all' — whatever is in the document · 'drawn' — what a sighted reader
// can get to (not display:none, not cut down to nothing by a box it sits in: a screen-reader-only
// status is not "said") · 'window' — what is drawn inside the window right now.
const texts = (page, how = 'all', scope = 'body') => page.evaluate(({ how, scope }) => {
  const out = [];
  const from = document.querySelector(scope);
  if (!from) return out;
  const clips = (el) => { const s = getComputedStyle(el); return s.overflowX !== 'visible' || s.overflowY !== 'visible' || s.clipPath !== 'none'; };
  const walker = document.createTreeWalker(from, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.trim().replace(/\s+/g, ' ').replace(/\d+/g, '#');
    if ((text.match(/\p{L}/gu) ?? []).length < 6) continue;
    const el = node.parentElement;
    if (!el || el.closest('.live, script, style, noscript')) continue;
    if (how === 'all') { out.push(text); continue; }
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    let { left, top, right, bottom } = range.getBoundingClientRect();
    if (how === 'window') { left = Math.max(left, 0); top = Math.max(top, 0); right = Math.min(right, innerWidth); bottom = Math.min(bottom, innerHeight); }
    for (let box = el; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {   // body's overflow is the window's own scrolling
      if (!clips(box)) continue;
      const r = box.getBoundingClientRect();
      left = Math.max(left, r.left); top = Math.max(top, r.top); right = Math.min(right, r.right); bottom = Math.min(bottom, r.bottom);
    }
    if (right - left > 2 && bottom - top > 2) out.push(text);
  }
  return out;
}, { how, scope });
// The product's name alone says nothing (and a page drawn anew may hold it as one piece instead of two).
const added = (before, after) => [...new Set(after.filter((l) => !before.includes(l) && l !== 'Centaur Tower'))].sort((x, y) => y.length - x.length);
const quote = (list, n = 2) => list.slice(0, n).map((x) => `"${x.slice(0, 130)}"`).join(' + ');
const noticedStop = (page) => until(() => page.evaluate(() => !!document.querySelector('.live.is-off')), 'the page to notice that the tower stopped');
const paneText = (page) => page.evaluate(() => (document.querySelector('main.deck-pane')?.innerText ?? '').trim().replace(/\s+/g, ' '));
const settledPane = (page) => until(() => page.evaluate(() => !!document.querySelector('main.deck-pane .empty, main.deck-pane .deck')), 'the pane to show something');
const boardIsLive = (page) => page.evaluate(() => !!document.querySelector('.live') && !document.querySelector('.live.is-off') && document.querySelectorAll('[data-session]').length > 0 && !/token=/.test(location.hash));

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`no checkout at ${root}`);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  const now = Date.now();
  const session = (id, name, ask) => new FakeSession({ id, cwd: `/work/${name}`, start: 0, name })
    .prompt(ask).tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 900 }).end('Done; the suite passes.').endAt(now - 210 * 60_000);
  writeTree(claudeDir, [session(A, 'alpha', 'Tidy the build script.'), session(B, 'bravo', 'Publish the release branch.'), session(C, 'charlie', 'Fix the flaky checkout test.')]);
  fs.mkdirSync(homeDir, { recursive: true });

  let tower = await startTower(0);
  const { port } = tower;
  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
  const open = async (lang, width, height) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: lang === 'ko' ? 'ko-KR' : 'en-US' });
    await context.addInitScript((l) => { try { localStorage.setItem('centaur.lang', l); } catch { /* defaults apply */ } }, lang);
    const page = await context.newPage();
    const answers = [];                         // every answer the page gets from the tower's API
    page.on('response', (res) => { if (new URL(res.url()).pathname.startsWith('/api/')) answers.push(res.status()); });
    return { context, page, answers };
  };
  const strips = (page) => until(() => page.evaluate(() => document.querySelectorAll('[data-session]').length >= 3 && !!document.querySelector('.live') && !document.querySelector('.live.is-off')), 'the board to be live');

  // ── before the stop ──
  const desk = await open('en', 1440, 900);
  await desk.page.goto(await tower.link());
  await strips(desk.page);
  const phone = await open('en', 390, 800);
  await phone.page.goto(await tower.link());
  await strips(phone.page);
  const korean = await open('ko', 1440, 900);
  await korean.page.goto(await tower.link());
  await strips(korean.page);

  // What this checkout shows for a session that does not exist.
  await desk.page.evaluate((id) => { location.hash = `#/s/${id}`; }, UNKNOWN);
  await until(() => desk.page.evaluate(() => !!document.querySelector('main.deck-pane .empty')), 'the page for an unknown session');
  const notFound = await paneText(desk.page);
  if (!notFound) throw new Error('the page for an unknown session is empty');
  // The session that "was open a minute ago".
  await desk.page.evaluate((id) => { location.hash = `#/s/${id}`; }, A);
  await until(() => desk.page.evaluate(() => !!document.querySelector('main.deck-pane .deck')), 'the deck of session A');
  await desk.page.evaluate(() => { location.hash = '#/'; });
  await until(() => desk.page.evaluate(() => !!document.querySelector('main.deck-pane .brief')), 'the briefing');

  // Korean page: a session open, a directive typed and not yet sent.
  await korean.page.evaluate((id) => { location.hash = `#/s/${id}`; }, A);
  await until(() => korean.page.evaluate(() => !!document.querySelector('.compose-closed, .compose textarea')), 'the composer on the Korean page');
  if (await korean.page.locator('.compose-closed').count()) await korean.page.locator('.compose-closed').click();
  await korean.page.locator('.compose textarea').fill('설정 파일부터 확인해 주세요');

  // One request waiting at the gate, filed by the real hook while the pages watch.
  const api = async (method, route, body) => {
    const res = await fetch(`${tower.base}${route}`, { method, headers: { 'x-centaur-token': tower.token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  await until(async () => (await api('GET', 'api/health')).body?.watching === true, 'the pages to be counted as watching');
  const hook = runHook({ session_id: B, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_ledger3', tool_input: { command: 'git push --force origin main' }, cwd: '/work/bravo' });
  const allow = desk.page.locator('[data-approval] .btn.is-primary').first();
  await until(async () => {
    if (hook.exited) throw new Error(`the hook answered before a card was shown: ${hook.out.slice(0, 160)}`);
    if (await allow.count()) return true;
    const bar = desk.page.locator('.dock-head[aria-expanded="false"]');
    if (await bar.count()) await bar.first().click().catch(() => {});
    return false;
  }, 'the approval card on the board');
  await sleep(1200);                             // past the moment a freshly drawn card ignores presses (5bf42bf: 800 ms)
  const before = { desk: await texts(desk.page), phone: await texts(phone.page), korean: await texts(korean.page) };
  verbose(`before the stop: desk ${before.desk.length} pieces of text, phone ${before.phone.length}, korean ${before.korean.length}; "not found" reads: ${notFound}`);

  // ── the tower stops ──
  await stopTower(tower);
  await Promise.all([noticedStop(desk.page), noticedStop(phone.page), noticedStop(korean.page)]);
  const results = [];
  const note = (id, right, what, kind = 'listed') => { results.push({ id, right, what, kind }); verbose(`[${right ? 'right' : 'WRONG'}] ${id}: ${what}`); };

  // A: the Allow button of a request the dead tower can no longer take.
  if (!(await allow.count())) throw new Error('the approval card left the page when the tower stopped');
  const allowOff = await allow.isDisabled();
  if (!allowOff) await allow.click();
  const afterAllow = await within(async () => { const fresh = added(before.desk, await texts(desk.page, 'drawn')); return fresh.length ? fresh : null; }, 2500);
  note('A', !!afterAllow, afterAllow ? `Allow is ${allowOff ? 'switched off' : 'pressable'} and the page says: ${quote(afterAllow)}` : `Allow is ${allowOff ? 'switched off' : 'pressable'}, ${allowOff ? '' : 'pressing it changes nothing, '}and not a word on the page is new`);

  // B, C: opening a session while the tower is down.
  for (const [id, target, label, kind] of [['B', C, 'a session never opened', 'listed'], ['C', A, 'the session that was open before', 'variation']]) {
    await desk.page.evaluate(() => { location.hash = '#/'; });
    await until(() => desk.page.evaluate(() => !!document.querySelector('main.deck-pane .brief')), 'the briefing');
    await desk.page.locator(`[data-session="${target}"]`).click();
    await settledPane(desk.page);
    const shown = await paneText(desk.page);
    note(id, shown !== notFound, `${label} → ${shown === notFound ? `the "not found" page ("${notFound}")` : `"${shown.replace(/\d+/g, '#').slice(0, 90)}"`}`, kind);
  }

  // D: the phone.
  const phoneFresh = added(before.phone, await texts(phone.page, 'drawn'));
  const phoneSeen = added(before.phone, await texts(phone.page, 'window'));
  note('D', phoneSeen.length > 0, phoneSeen.length ? `at 390px the window shows: ${quote(phoneSeen, 1)}` : `at 390px nothing in the window is new${phoneFresh.length ? ' (new text exists only outside it)' : ''}; the pill is ${await phone.page.evaluate(() => getComputedStyle(document.querySelector('.live')).display === 'none' ? 'hidden' : 'shown')}`);

  // E: the Korean page, sending what was typed.
  const send = korean.page.locator('.compose .btn.is-primary').first();
  const sendOff = await send.isDisabled();
  if (!sendOff) await send.click();
  const composeFresh = await within(async () => { const fresh = added(before.korean, await texts(korean.page, 'drawn', '.compose')); return fresh.length ? fresh : null; }, 4000) ?? [];
  // Short lines too: the browser's own message is three words.
  const raw = await korean.page.evaluate(() => (document.querySelector('.compose')?.innerText ?? '').split('\n').map((l) => l.trim()).filter((l) => /^[\x20-\x7e]{8,}$/.test(l) && /[A-Za-z]{4}/.test(l) && /fetch|network|load failed/i.test(l)));
  note('E', raw.length === 0, raw.length ? `Send is pressable and the Korean page then shows "${raw[0]}"` : `Send is ${sendOff ? 'switched off' : 'pressable'}; the composer says ${composeFresh.length ? quote(composeFresh, 1) : 'nothing new'} and shows no raw browser error`);
  await hook.done;

  // ── the tower comes back: same port, same state directory, a new token ──
  const mark = { desk: desk.answers.length, phone: phone.answers.length, korean: korean.answers.length };
  const down = { desk: await texts(desk.page), phone: await texts(phone.page), korean: await texts(korean.page) };
  const old = tower;
  tower = await startTower(port);
  if (tower.token === old.token) throw new Error('the restarted tower has the same token');
  const refused = (p, from) => until(() => p.answers.slice(from).includes(401), 'the page to be answered 401 by the restarted tower', 30_000);
  const says = async (p, was, how = 'drawn') => within(async () => { const fresh = added(was, await texts(p.page, how)); return fresh.length ? fresh : null; }, 4000);

  // F: the desktop page.
  await refused(desk, mark.desk);
  const deskSays = await says(desk, down.desk);
  note('F', !!deskSays, deskSays ? `after the restart the page says: ${quote(deskSays)}` : `the restarted tower has answered the page 401, and nothing on it changes: the pill reads "${await desk.page.evaluate(() => document.querySelector('.live')?.innerText.trim())}"`);

  // G: the same with a session open in Korean, and on the phone.
  await refused(korean, mark.korean);
  const koreanSays = await says(korean, down.korean);
  await refused(phone, mark.phone);
  const phoneLocked = await says(phone, down.phone, 'window');
  note('G', !!koreanSays && !!phoneLocked, `Korean page with a session open: ${koreanSays ? quote(koreanSays, 1) : 'nothing new'}; 390px: ${phoneLocked ? quote(phoneLocked, 1) : 'nothing new in the window'}`, 'variation');

  // H: the new link, pasted into the tab that is already open.
  await desk.page.goto(await tower.link()).catch(() => {});
  const revived = await within(() => boardIsLive(desk.page), 5000);
  const tab = await within(() => desk.page.evaluate(() => ({ hash: location.hash.replace(/token=.*/, 'token=<still there>'), token: localStorage.getItem('centaur.token') })), 3000);
  note('H', !!revived, revived ? 'the tab takes the new link: live board, token gone from the address' : `the tab ignores the new link: address ${tab?.hash}, it ${tab?.token === tower.token ? 'stored the new token but did not start over' : 'still holds the old token'}`);

  // J: the same on the Korean tab, whose address is a session's (variation).
  await korean.page.goto(await tower.link()).catch(() => {});
  const revivedDeep = await within(() => boardIsLive(korean.page), 5000);
  note('J', !!revivedDeep, revivedDeep ? 'a tab that had a session open takes the new link too' : `a tab that had a session open ignores the new link (address ${await korean.page.evaluate(() => location.hash.replace(/token=.*/, 'token=<still there>')).catch(() => '?')})`, 'variation');

  // I: a tab that starts on the locked screen.
  const cold = await open('en', 1440, 900);
  await cold.page.goto(tower.base);
  await until(() => cold.answers.includes(401), 'the tab without a token to be refused');
  const lockedText = await within(async () => { const s = await texts(cold.page, 'drawn'); return s.length ? s : null; }, 5000);
  if (!lockedText) throw new Error('a tab without a token shows no message at all');
  await cold.page.goto(await tower.link()).catch(() => {});
  const unlocked = await within(() => boardIsLive(cold.page), 5000);
  note('I', !!unlocked, unlocked ? `the locked tab (${quote(added([], lockedText), 1)}) opens the board when given the printed link` : `the tab stays on ${quote(added([], lockedText), 1)} after the printed link is opened in it`);

  // Control: a fresh tab with the new link works on every tree.
  const fresh = await open('en', 1440, 900);
  await fresh.page.goto(await tower.link());
  await strips(fresh.page);

  const wrong = results.filter((r) => !r.right);
  const listedWrong = wrong.filter((r) => r.kind === 'listed');
  const listed = results.filter((r) => r.kind === 'listed');
  const tell = (list) => list.map((r) => `${r.id}) ${r.what}`).join(' | ');
  if (!wrong.length) return finish('FIXED', `all ${results.length} checks right. ${tell(results)}`);
  if (listedWrong.length === listed.length) return finish('OPEN', `all ${listed.length} of the finding's cases go wrong (and ${wrong.length - listedWrong.length} of ${results.length - listed.length} variations). ${tell(wrong)}`);
  return finish('PARTIAL', `${wrong.length} of ${results.length} still wrong: ${tell(wrong)} — right: ${results.filter((r) => r.right).map((r) => r.id).join(', ')}`);
}

main().catch((e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
