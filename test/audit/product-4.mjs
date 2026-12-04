#!/usr/bin/env node
// product-4 — a request waiting at the gate must be in sight wherever the human is looking, and leave a trace.
//
//   node product-4.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): the tower in a 900px window (half a screen, next to the
// terminal), the human reading session A. Session B hits the gate. The hook is told a human is
// watching and waits; on the page nothing changes — no card, no banner, the rack and the tally are
// hidden at that width — only the tab title counts up. After the timeout (120 s by default) the
// question falls back to the terminal, and afterwards neither the briefing nor B's deck shows that
// a request came and was withdrawn.
//
// What this script does on any checkout: writes three sessions with that checkout's fixture builder,
// starts that checkout's tower (`bin/centaur.js tower --port 0`), and for every case opens the real
// page in a fresh Chromium tab at the given size and view, then runs that checkout's real hook
// (`bin/centaur.js hook PreToolUse`, `git reset --hard origin/main`) for session B. It never waits
// for the timeout: while the request is pending it looks at the window, then answers the request the
// way a human could from there — or, when the page offers nothing, through the API to release the hook.
// Nothing is judged by wording: "in sight" means text that was nowhere on the page before the
// request and is now drawn inside the window (a screen-reader-only status does not count).
//   right   new words about the request are inside the window while the hook is held, and following
//           them (the card itself, a bar that opens to it, or the session's strip) reaches Deny
//   wrong   the hook is held (told "watching") and the window shows nothing new, or no way to answer
//   control    1440px on the board, and 1440px on session A (the rack shows B): in sight on every tree
//   listed     900×800 on session A · and "afterwards": the hook's time runs out (the script files the
//              withdrawal the hook files at that moment), then the briefing and B's deck are read for
//              anything that was not there before the request. Right when either holds a new word.
//              (Reported with it, not judged: what the board shows once Claude Code's own permission
//              prompt follows in the terminal, sent here as the PermissionRequest and Notification
//              hook events. That shows the session; it does not say the tower asked and gave up.)
//   variation  980×800 (the edge of the narrow layout) · 390×800 · 900×800 scrolled to the end of the
//              session · 900×800 on the timeline · 900×800 on search results · 900×500 on session A
//              (on 0851be3 the timeline and search views keep the rack, so those two are right there)
//
// What differs between the trees:
//   - 0851be3 draws the approval card only inside the briefing and inside the requesting session's
//     own deck; 5bf42bf draws a band above the page on every view, folded into a bar on a small
//     window. The script reads the window, and to answer tries in turn: a card, a folded bar, B's strip.
//   - 5bf42bf's Deny ignores presses for a moment after its card is drawn (aria-disabled); the script
//     waits for that to pass, as a human would.
//   - /hook/approval/<id>/withdraw is the same on both.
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
const sid = (n) => `0000a004-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C] = [sid(1), sid(2), sid(3)];
const COMMAND = 'git reset --hard origin/main';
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
    const got = await probe();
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

async function startTower() {
  const child = track(spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'tower', '--port', '0', '--root', claudeDir, '--home', homeDir], { env: childEnv, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] }));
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
  return { child, url, base, token, link };
}

function runHook(input) {
  const child = track(spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'hook', input.hook_event_name], { env: childEnv, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] }));
  const run = { exited: false, out: '' };
  child.stdout.on('data', (d) => { run.out += d; });
  child.stderr.on('data', () => {});
  run.done = new Promise((resolve) => { child.on('close', () => { run.exited = true; resolve(run); }); });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(input));
  return run;
}
const decisionOf = (run) => { try { return JSON.parse(run.out).hookSpecificOutput?.permissionDecision ?? null; } catch { return run.out.trim() ? 'unreadable' : 'none'; } };

// ── what is on the page ─────────────────────────────────────────────────────────────────────────
// Every piece of text on the page (numbers blanked, the connection pill left out, at least six
// letters) — all of it, or only what is really drawn inside the window: not scrolled out of it, not
// cut away by a box it sits in, not hidden for sighted readers (a screen-reader-only status is not "in sight").
const texts = (page, onlyInView) => page.evaluate((inWindow) => {
  const out = [];
  const clips = (el) => { const s = getComputedStyle(el); return s.overflowX !== 'visible' || s.overflowY !== 'visible' || s.clipPath !== 'none'; };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.trim().replace(/\s+/g, ' ').replace(/\d+/g, '#');
    if ((text.match(/\p{L}/gu) ?? []).length < 6) continue;
    const el = node.parentElement;
    if (!el || el.closest('.live, script, style, noscript')) continue;
    if (!inWindow) { out.push(text); continue; }
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    let { left, top, right, bottom } = range.getBoundingClientRect();
    left = Math.max(left, 0); top = Math.max(top, 0); right = Math.min(right, innerWidth); bottom = Math.min(bottom, innerHeight);
    for (let box = el; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {   // body's overflow is the window's own scrolling
      if (!clips(box)) continue;
      const r = box.getBoundingClientRect();
      left = Math.max(left, r.left); top = Math.max(top, r.top); right = Math.min(right, r.right); bottom = Math.min(bottom, r.bottom);
    }
    if (right - left > 2 && bottom - top > 2) out.push(text);
  }
  return out;
}, onlyInView === true);
const added = (before, after) => [...new Set(after.filter((l) => !before.includes(l)))];

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`no checkout at ${root}`);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  const now = Date.now();
  const long = new FakeSession({ id: A, cwd: '/work/alpha', start: 0, name: 'alpha' });
  for (let i = 1; i <= 8; i += 1) {
    long.prompt(`Step ${i}: move the next module of the billing suite over and keep its public types as they are.`)
      .say(`Reading module ${i} before touching it.`).tool('Read', { file_path: `/work/alpha/src/module${i}.js` }, { text: 'export const x = 1;', ms: 300 })
      .tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 900 }).end(`Module ${i} is moved and the suite passes.`);
  }
  const short = (id, name, ask) => new FakeSession({ id, cwd: `/work/${name}`, start: 0, name }).prompt(ask).tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 900 }).end('Done; the suite passes.');
  writeTree(claudeDir, [long.endAt(now - 200 * 60_000), short(B, 'bravo', 'Bring the branch back in line with main.').endAt(now - 210 * 60_000), short(C, 'charlie', 'Fix the flaky checkout test.').endAt(now - 220 * 60_000)]);
  fs.mkdirSync(homeDir, { recursive: true });

  const tower = await startTower();
  const api = async (method, route, body, hookCall = false) => {
    const res = await fetch(`${tower.base}${route}`, { method, headers: { ...(hookCall ? { 'x-centaur-hook': '1' } : { 'x-centaur-token': tower.token }), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const pendingIds = async () => ((await api('GET', 'api/approvals')).body?.pending ?? []).map((a) => a.id);
  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();

  /** A fresh tab at this size, on this view, with the board live. */
  async function openAt({ width, height, hash, ready, scrollEnd }) {
    const context = await browser.newContext({ viewport: { width, height }, locale: 'en-US' });
    await context.addInitScript(() => { try { localStorage.setItem('centaur.lang', 'en'); } catch { /* defaults apply */ } });
    const page = await context.newPage();
    const overviews = [];
    page.on('response', (res) => { if (new URL(res.url()).pathname === '/api/overview' && res.status() === 200) overviews.push(Date.now()); });
    await page.goto(await tower.link());
    await until(() => page.evaluate(() => !!document.querySelector('.live') && !document.querySelector('.live.is-off') && !!document.querySelector('main.deck-pane')), 'the page to be live');
    await page.evaluate((h) => { location.hash = h; }, hash);
    await until(() => page.evaluate((sel) => !!document.querySelector(sel), ready), `the view ${hash}`);
    if (scrollEnd) await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await until(async () => (await api('GET', 'api/health')).body?.watching === true, 'the page to be counted as watching');
    return { context, page, overviews };
  }
  const fileRequest = async (n) => {
    const had = new Set(await pendingIds());
    const hook = runHook({ session_id: B, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: `toolu_ledger4_${n}`, tool_input: { command: COMMAND }, cwd: '/work/bravo' });
    const id = await until(async () => { const fresh = (await pendingIds()).find((x) => !had.has(x)); if (!fresh && hook.exited) throw new Error(`the hook answered without a request in the tower: ${hook.out.slice(0, 160)}`); return fresh; }, 'the request to reach the tower');
    return { hook, id };
  };
  /** Answers the request from what the page offers. @returns how, or null when the page offers nothing */
  async function denyFromPage(page, id, hook) {
    const card = page.locator(`[data-approval="${id}"]`);
    let how = 'the card in the window';
    if (!(await card.count())) {
      const bar = page.locator('.dock-head[aria-expanded="false"]');
      const strip = page.locator(`[data-session="${B}"]`);
      if (await bar.count() && await bar.first().isVisible()) { await bar.first().click(); how = 'the bar above the page, which opens to the card'; }
      else if (await strip.count() && await strip.first().isVisible()) { await strip.first().click(); how = "B's strip in the rack, then the card in its deck"; }
      else return null;
      if (!(await within(async () => (await card.count()) > 0, 5000))) return null;
    }
    const deny = card.locator('.btn.is-deny');
    if (!(await deny.count())) return null;
    await until(async () => {
      if (hook.exited) return true;
      if ((await deny.getAttribute('aria-disabled').catch(() => null)) !== 'true' && !(await deny.isDisabled().catch(() => true))) await deny.click({ timeout: 2000 }).catch(() => {});
      return within(async () => hook.exited, 600);
    }, 'the Deny button to take the press');
    return how;
  }

  let n = 0;
  async function watchCase(c) {
    n += 1;
    const tab = await openAt(c);
    const before = await texts(tab.page);          // everything on the page, in the window or not: only words that are new count
    const mark = Date.now();
    const { hook, id } = await fileRequest(n);
    await until(() => tab.overviews.some((at) => at >= mark), 'the page to re-read the board after the request');
    // On a tree that shows the request, its words come with that reading of the board or the next.
    const seen = await within(async () => { const hits = added(before, await texts(tab.page, true)); return hits.length ? hits : null; }, 3000);
    const health = (await api('GET', 'api/health')).body;
    const held = !hook.exited && (await pendingIds()).includes(id) && health?.watching === true;
    if (!held) throw new Error(`${c.name}: the hook is not being held (exited ${hook.exited}, watching ${health?.watching})`);
    const how = seen ? await denyFromPage(tab.page, id, hook) : null;
    if (!how) { const r = await api('POST', `api/approvals/${encodeURIComponent(id)}`, { decision: 'deny', note: '', shownLength: 0 }); if (r.status !== 200) throw new Error(`could not release the hook (${r.status})`); }
    await hook.done;
    if (decisionOf(hook) !== 'deny') throw new Error(`${c.name}: the hook did not report the denial: ${hook.out.slice(0, 160)}`);
    const title = await tab.page.title();
    await tab.context.close();
    const right = !!seen && !!how;
    const what = seen ? `new in the window: ${seen.slice(0, 3).map((x) => `"${x.slice(0, 70)}"`).join(', ')}; ${how ? `answered through ${how}` : 'but nothing in the window leads to Deny'}` : `the hook is held (the tower says a human is watching) and the window shows nothing new`;
    verbose(`[${right ? 'right' : 'WRONG'}] ${c.name}: ${what} (title was "${title}")`);
    return { ...c, right, what };
  }

  const deck = { hash: `#/s/${A}`, ready: 'main.deck-pane .deck' };
  const cases = [
    { kind: 'control', name: '1440×900 on the board', width: 1440, height: 900, hash: '#/', ready: 'main.deck-pane .brief' },
    { kind: 'control', name: '1440×900 on session A', width: 1440, height: 900, ...deck },
    { kind: 'listed', name: '900×800 on session A', width: 900, height: 800, ...deck },
    { kind: 'variation', name: '980×800 on session A', width: 980, height: 800, ...deck },
    { kind: 'variation', name: '390×800 on session A', width: 390, height: 800, ...deck },
    { kind: 'variation', name: '900×800 at the end of session A', width: 900, height: 800, ...deck, scrollEnd: true },
    { kind: 'variation', name: '900×800 on the timeline', width: 900, height: 800, hash: '#/timeline', ready: 'main.deck-pane > *' },
    { kind: 'variation', name: '900×800 on search results', width: 900, height: 800, hash: '#/search/suite', ready: 'main.deck-pane h1' },
    { kind: 'variation', name: '900×500 on session A', width: 900, height: 500, ...deck },
  ];
  const results = [];
  for (const c of cases) results.push(await watchCase(c));

  // ── afterwards: the hook's time ran out ──
  const tab = await openAt({ width: 900, height: 800, ...deck });
  const go = async (hash, ready) => { await tab.page.evaluate((h) => { location.hash = h; }, hash); await until(() => tab.page.evaluate((sel) => !!document.querySelector(sel), ready), `the view ${hash}`); return texts(tab.page); };
  const baseline = { brief: await go('#/', 'main.deck-pane .brief'), deck: await go(`#/s/${B}`, 'main.deck-pane .deck') };
  await go(deck.hash, deck.ready);
  const mark = Date.now();
  const { hook, id } = await fileRequest('after');
  await until(() => tab.overviews.some((at) => at >= mark), 'the page to re-read the board after the request');
  const gone = Date.now();
  const withdrawn = await api('POST', `hook/approval/${encodeURIComponent(id)}/withdraw`, { reason: 'timeout' }, true);
  if (withdrawn.status !== 200 || withdrawn.body?.ok !== true) throw new Error(`the withdrawal was not taken (${withdrawn.status})`);
  await hook.done;
  if (decisionOf(hook) !== 'ask') throw new Error(`after the withdrawal the hook answered ${hook.out.slice(0, 160)}`);
  const journal = ((await api('GET', 'api/approvals')).body?.decided ?? []).find((a) => a.id === id);
  if (journal?.decision !== 'withdrawn') throw new Error('the tower does not record the request as withdrawn');
  await until(() => tab.overviews.some((at) => at >= gone), 'the page to re-read the board after the withdrawal');
  const trace = [];
  for (const [where, hash, ready, was] of [['the briefing', '#/', 'main.deck-pane .brief', baseline.brief], ["B's deck", `#/s/${B}`, 'main.deck-pane .deck', baseline.deck]]) {
    await go(hash, ready);
    const fresh = await within(async () => { const lines = added(was, await texts(tab.page)); return lines.length ? lines : null; }, 2500);
    if (fresh) trace.push(`${where}: ${fresh.slice(0, 3).map((x) => `"${x.slice(0, 80)}"`).join(', ')}`);
  }
  // What Claude Code does next is its own permission prompt in the terminal, which two hook events
  // announce. Reported with the result: it shows the session, not that the tower had asked and given up.
  await runHook({ session_id: B, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'toolu_ledger4_after', tool_input: { command: COMMAND }, cwd: '/work/bravo' }).done;
  await runHook({ session_id: B, hook_event_name: 'Notification', notification_type: 'permission_prompt', cwd: '/work/bravo' }).done;
  const prompted = await within(() => tab.page.evaluate((id) => !!document.querySelector(`[data-session="${id}"].st-needs_you`), B), 8000);
  await tab.context.close();
  const then = prompted ? " (once the terminal's own permission prompt follows, the board does show B as waiting for you — for that prompt)" : '';
  const after = { kind: 'listed', name: 'afterwards', right: trace.length > 0, what: trace.length ? `the pages say something new — ${trace.join('; ')}` : `the request is withdrawn (the tower's own list says so) and neither the briefing nor B's deck holds a word that was not there before it${then}` };
  verbose(`[${after.right ? 'right' : 'WRONG'}] afterwards: ${after.what}`);
  results.push(after);

  const failedControl = results.filter((r) => r.kind === 'control' && !r.right);
  if (failedControl.length) return finish('UNDECIDED', `a control did not behave as on every tree — ${failedControl.map((r) => `${r.name}: ${r.what}`).join(' | ')}`);
  const judged = results.filter((r) => r.kind !== 'control');
  const listed = judged.filter((r) => r.kind === 'listed');
  const wrong = judged.filter((r) => !r.right);
  const tell = (list) => list.map((r) => `${r.name} — ${r.what}`).join(' | ');
  if (!wrong.length) return finish('FIXED', `${tell(listed)}. All ${judged.length - listed.length} variations right as well.`);
  if (listed.every((r) => !r.right)) return finish('OPEN', `${tell(listed)}. Variations wrong: ${wrong.length - listed.length} of ${judged.length - listed.length}.`);
  return finish('PARTIAL', `still wrong: ${tell(wrong)}. Right: ${tell(judged.filter((r) => r.right))}`);
}

main().catch((e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
