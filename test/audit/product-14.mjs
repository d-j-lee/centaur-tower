#!/usr/bin/env node
// product-14 — a failure the human needs to see must be shown: a north star that was not saved,
// a decision on an approval that had stopped waiting, a config.json that does not parse.
//
//   node product-14.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3), three symptoms:
//   (a) a session whose first prompt is longer than 2,000 characters: Edit → Save on the north
//       star does nothing — the editor is prefilled with all 3,044 characters under maxlength=2000,
//       the tower answers 400, the editor stays open and the page says nothing;
//   (b) an approval the hook withdrew a moment before the click: the tower answers 409 and the page
//       shows nothing;
//   (c) a config.json with a trailing comma: tower and hooks run on the defaults (a user's
//       gate.enabled:false is not in force), and neither the terminal nor the page says that the
//       file could not be read — only `centaur doctor` does.
//
// What the script does on any checkout: writes two finished sessions (with the checkout's own
// src/demo/fabricate.js; one has the audit's 3,044-character first prompt), starts that checkout's
// tower (`bin/centaur.js tower`) and uses the page in Chromium.
//   (a) presses Edit and Save on the long session's north star.
//       right: the save goes through (and the editor closes), or the page says why it did not
//   (b) files an approval request the way the hook does (POST /hook/approval), holds back the
//       page's board refreshes so the card is still on screen, withdraws the request the way the
//       hook does (POST /hook/approval/<id>/withdraw), then presses Allow. The tower answers 409.
//       right: the page tells the human that this click decided nothing
//   (c) starts a second tower on a state directory whose config.json is
//       `{ "gate": { "enabled": false, }, }`.
//       right: the terminal says at start that the file is not valid, and the page says it too
// Close variations: (a) a save the tower fails for another reason (a 500 put in its place) must be
// shown too, the editor must not hold more text than its own limit, and an editor that brings in
// less than the prompt must say so; (b) an approval that was decided from another tab a moment
// before the click (409 as well); (c) the file is broken while the tower runs (the page must say
// more than "the file changed"), a file cut off in the middle, and the README's extraRules example
// with a trailing comma.
//
// Controls (must hold on both trees, else UNDECIDED): a short north star saves and shows; an
// approval decided while it waits is taken (200) and its card goes; pressing Allow on the
// withdrawn one is answered 409; with a valid `{ "gate": { "enabled": false } }` /api/health says
// gate.enabled false and the page shows no warning about the file; with the broken file
// /api/health says gate.enabled true (the defaults are in force — that part is the same on every
// tree, the question is whether anybody is told); `centaur doctor` names the file as invalid.
//
// What differs between the trees: the approval card sits in the briefing at 0851be3 and in a band
// above the page later (both `[data-approval=<id>]` with `.btn.is-primary` for Allow); later trees
// hold the buttons for a moment after a card appears (aria-disabled) — the script waits for that
// and presses until the page has sent the decision; later trees refuse an approval request for a
// session the tower does not know, so the request names a real fixture session. Trees with one-time
// tickets (D32) print a #ticket= link instead of #token=: the script claims it for the token and opens
// every page on a link minted for it. Later trees read the board for the sessions they heard of
// (`/api/overview?ids=…`): the script holds that reading as well as the whole one. And they take a
// decision only with how much of the command was on screen (D41): the deny the script sends "from
// another tab" says none was, which a deny accepts.
//
// Verdict: OPEN when all three symptoms still show; PARTIAL when some do, or a variation fails;
// FIXED when none does.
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
process.env.TMPDIR = tmp;                       // Chromium's scratch profile goes under the same directory
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
let browser = null;
const WAIT = 30_000;
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, TMPDIR: tmp };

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
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv, cwd: tmp });
  children.add(child);
  const io = { out: '', err: '' };
  let exited = null;
  child.stdout.on('data', (d) => { io.out += d; });
  child.stderr.on('data', (d) => { io.err += d; });
  child.on('exit', (code) => { exited = code; children.delete(child); });
  await until(() => {
    if (exited !== null) throw new Error(`the tower exited with ${exited}: ${io.err.trim().slice(0, 300)}`);
    return /open\s+\S+/.test(io.out) && /found\s+\d+/.test(io.out);
  }, WAIT, 'the tower to start');
  await sleep(300);                                 // the rest of the start-up text is written in the same tick; this only lets the pipe drain
  const url = /open\s+(\S+)/.exec(io.out)[1];
  const base = url.split('#')[0].replace(/\/$/, '');
  let token = url.includes('#token=') ? url.split('#token=')[1] : '';
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would,
  // and gives each page a link of its own, minted with that token. On other trees every page opens the printed link.
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(url)?.[1];
  if (!token && ticket) token = (await (await fetch(`${base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token ?? '';
  if (!token) throw new Error('the printed link carries no token, nor a ticket that gives one');
  const link = async () => (!ticket ? url : (await (await fetch(`${base}/api/tickets`, { method: 'POST', headers: { 'x-centaur-token': token, 'content-type': 'application/json' }, body: '{"kind":"page"}' })).json()).link);
  const api = async (p) => { const res = await fetch(`${base}${p}`, { headers: { 'x-centaur-token': token } }); if (!res.ok) throw new Error(`GET ${p} answered ${res.status}`); return res.json(); };
  // What a hook process sends: no token, no Origin, the hook header.
  const hook = async (p, body) => { const res = await fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-centaur-hook': '1' }, body: JSON.stringify(body) }); return { status: res.status, body: await res.json().catch(() => ({})) }; };
  return { child, io, url, token, link, api, hook };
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

async function openPage(url) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  await ctx.addInitScript(() => { try { if (!localStorage.getItem('centaur.lang')) localStorage.setItem('centaur.lang', 'en'); } catch { /* storage blocked */ } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(WAIT);
  await page.goto(url);
  await page.waitForSelector('[data-session]');
  return page;
}
/** The page's reading of the board, whole or (on later trees) for the sessions it heard of: `/api/overview?ids=…`. */
const BOARD = (url) => url.pathname === '/api/overview';
const settle = (page) => page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))); }));
/** What the page is saying in its error idioms: alerts and form errors that are on screen. */
const alerts = (page, scope = 'body') => page.evaluate((sel) => [...document.querySelectorAll(`${sel} [role="alert"], ${sel} .form-error`)].filter((el) => el.getClientRects().length > 0).map((el) => el.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean), scope);
/** Notices on the page that speak about the policy file. */
const fileNotices = (page) => page.evaluate(() => [...document.querySelectorAll('.notice, .banner, [role="alert"], [role="status"], .form-error')].filter((el) => el.getClientRects().length > 0).map((el) => el.innerText.replace(/\s+/g, ' ').trim()).filter((text) => /config\.json/i.test(text)));
const saysInvalid = (text) => /not valid|invalid|cannot be (read|parsed)|could not be (read|parsed)|unparsable|problem|default/i.test(text);

const sid = (n) => `e000000${n}-bbbb-4000-8000-00000000000${n}`;
const A = sid(1);
const LONG = sid(2);
const LONG_PROMPT = `Migrate the billing service. ${'Keep every public type stable and run the suite after each module. '.repeat(45)}`;   // 3,044 characters, the audit's
const BROKEN = '{ "gate": { "enabled": false, }, }';
const VALID = '{ "gate": { "enabled": false } }';

async function main() {
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  const claude = path.join(tmp, 'claude');
  const now = Date.now();
  writeTree(claude, [
    new FakeSession({ id: A, cwd: '/work/refunds', start: 0 }).prompt('Fix the refund rounding').tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 1000 }).end('Rounding fixed.').endAt(now - 6 * 60_000),
    new FakeSession({ id: LONG, cwd: '/work/billing', start: 0 }).prompt(LONG_PROMPT).end('Done.').endAt(now - 5 * 60_000),
  ]);
  const home1 = path.join(tmp, 'home1');
  fs.mkdirSync(home1, { recursive: true });
  fs.writeFileSync(path.join(home1, 'config.json'), VALID);
  const tower = await startTower(['tower', '--port', '0', '--root', claude, '--home', home1]);
  browser = await createRequire(import.meta.url)('playwright').chromium.launch();
  const page = await openPage(await tower.link());

  const symptoms = {};
  const extra = [];
  const say = (k, wrong, text) => { symptoms[k] = { wrong, text }; verbose(`  ${wrong ? 'WRONG' : 'ok   '} (${k}) ${text}`); };
  const vary = (wrong, text) => { if (wrong) extra.push(text); verbose(`  ${wrong ? 'WRONG' : 'ok   '} [variation] ${text}`); };

  // ── control for (c): a valid file is in force and nobody is warned ─────────────────────────────
  const health0 = await tower.api('/api/health');
  if (health0.gate?.enabled !== false) return ['UNDECIDED', `control failed: with a valid config.json saying gate.enabled false, /api/health says gate.enabled ${health0.gate?.enabled}`];
  await settle(page);
  const falseAlarm = (await fileNotices(page)).filter(saysInvalid);
  if (falseAlarm.length) return ['UNDECIDED', `control failed: with a valid config.json the page already warns about it: ${JSON.stringify(falseAlarm[0].slice(0, 120))}`];

  // ── (a) the north star ─────────────────────────────────────────────────────────────────────────
  const openDeck = async (id, title) => {
    await page.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
    await page.waitForFunction((text) => (document.querySelector('.deck h1')?.textContent ?? '').includes(text), title);
    await settle(page);
  };
  const isPut = (r) => r.request().method() === 'PUT' && /\/northstar$/.test(new URL(r.url()).pathname);
  const editing = () => page.evaluate(() => !!document.querySelector('.north textarea'));
  /** Presses Save and reports what came of it: the tower's answer, whether the editor closed, what the page said. */
  const pressSave = async () => {
    const before = await alerts(page, '.north');
    const answer = page.waitForResponse(isPut, { timeout: 15_000 }).then((r) => r.status(), () => null);
    await page.locator('.north .btn.is-primary').click();
    const status = await answer;                      // null: the page sent nothing
    await settle(page);
    // The editor closing or a message appearing both come with the answer; give the page until either is there.
    const outcome = await until(async () => {
      const said = (await alerts(page, '.north')).filter((x) => !before.includes(x));
      if (said.length) return { said };
      if (!(await editing())) return { said: [] };
      return null;
    }, 4000, 'x').catch(() => ({ said: [] }));
    return { status, open: await editing(), said: outcome.said };
  };

  // control and variation on an ordinary session
  /** Opens the north-star editor and sees that it is open (a click that did not take is made again). */
  const openEditor = async () => {
    await until(async () => {
      if (await editing()) return true;
      await page.locator('.north .linkish', { hasText: /^Edit$/ }).click({ timeout: 5000 }).catch(() => {});
      await settle(page);
      return false;
    }, WAIT, 'the north-star editor to open', 50);
    await settle(page);
  };
  await openDeck(A, 'Fix the refund rounding');
  await openEditor();
  await page.fill('.north textarea', 'Keep the refund rounding exact to the cent');
  await settle(page);
  await page.route('**/api/sessions/*/northstar', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"ledger: put in place of the tower\'s answer"}' }));
  const failed = await pressSave();
  await page.unroute('**/api/sessions/*/northstar');
  if (failed.status !== 500) throw new Error(`the save that was to fail was answered ${failed.status}`);
  vary(failed.said.length === 0, `a north-star save the tower fails (500): the editor ${failed.open ? 'stays open' : 'closes'} and the page says ${failed.said.length ? JSON.stringify(failed.said[0].slice(0, 100)) : 'nothing'}`);
  if (!failed.open) { await openEditor(); await page.fill('.north textarea', 'Keep the refund rounding exact to the cent'); await settle(page); }
  const saved = await pressSave();
  const shows = await page.evaluate(() => document.querySelector('.north')?.innerText ?? '');
  if (saved.status !== 200 || saved.open || !shows.includes('Keep the refund rounding exact to the cent')) return ['UNDECIDED', `control failed: saving a short north star was answered ${saved.status}, the editor is ${saved.open ? 'still open' : 'closed'} — it saves and shows on every tree`];

  // the audit's case
  await openDeck(LONG, 'Migrate the billing service');
  await openEditor();
  const field = await page.evaluate(() => { const ta = document.querySelector('.north textarea'); return { length: ta.value.length, max: Number(ta.getAttribute('maxlength')) || null, around: document.querySelector('.north').innerText.replace(/\s+/g, ' ') }; });
  const long = await pressSave();
  const swallowed = long.status !== 200 && long.said.length === 0;
  say('a', swallowed, `long first prompt: the editor opens with ${field.length} characters (its limit: ${field.max ?? 'none'}); Save is answered ${long.status ?? 'by nothing — no request was sent'}, the editor ${long.open ? 'stays open' : 'closes'}, the page says ${long.said.length ? JSON.stringify(long.said[0].slice(0, 100)) : 'nothing'}`);
  vary(field.max !== null && field.length > field.max, `the north-star editor is prefilled with ${field.length} characters under a limit of ${field.max}`);
  // An editor that brings in less than the prompt must say so, or the human pins a cut-off goal without knowing.
  if (field.length < LONG_PROMPT.length) vary(!/longer than|only (its|the) beginning|clipped|cut off|truncat/i.test(field.around), `the editor brings in ${field.length} of the prompt's ${LONG_PROMPT.length} characters and ${/longer than|only (its|the) beginning|clipped|cut off|truncat/i.test(field.around) ? 'says so' : 'does not say so'}`);

  // ── (b) the approval that stopped waiting ──────────────────────────────────────────────────────
  await page.evaluate(() => { location.hash = '#/'; });
  await settle(page);
  const request = async (command) => until(async () => {
    const res = await tower.hook('/hook/approval', { sessionId: A, tool: 'Bash', command, segment: command, rule: 'force-push', why: 'rewrites the remote history', cwd: '/work/refunds', timeoutSec: 120 });
    if (res.status === 201 && res.body.id) return res.body.id;
    if (res.status === 200 && res.body.watching === false) return null;             // the page's presence has not arrived yet
    throw new Error(`POST /hook/approval answered ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
  }, WAIT, 'the tower to take an approval request while the page is watching', 300);
  /** Presses a button of the card until the page has sent the decision; resolves to the tower's answer. */
  const press = async (id, kind) => {
    const card = `[data-approval="${id}"]`;
    await until(async () => {
      if (await page.$(card)) return true;
      const folded = await page.$('.dock-head[aria-expanded="false"]');
      if (folded) await folded.click();
      return false;
    }, WAIT, 'the approval card to be on the page', 200);
    let sent = false;
    const onRequest = (req) => { if (req.method() === 'POST' && req.url().includes(`/api/approvals/${id}`)) sent = true; };
    page.on('request', onRequest);
    const answer = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().includes(`/api/approvals/${id}`), { timeout: WAIT }).then((r) => r.status());
    answer.catch(() => {});
    try {
      await until(async () => {
        if (sent) return true;
        const ready = await page.evaluate((sel) => { const b = document.querySelector(sel); return !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true'; }, `${card} .btn.${kind}`);
        if (ready) { await page.locator(`${card} .btn.${kind}`).click({ timeout: 5000 }).catch(() => {}); await settle(page); }
        return sent;
      }, WAIT, 'the page to send the decision', 250);
      return await answer;
    } finally { page.off('request', onRequest); }
  };

  // control: a decision on a request that is waiting
  const first = await request('git push --force origin main');
  const taken = await press(first, 'is-deny');
  if (taken !== 200) return ['UNDECIDED', `control failed: denying an approval that was waiting was answered ${taken}, expected 200 on every tree`];
  await page.waitForSelector(`[data-approval="${first}"]`, { state: 'detached' });

  // the audit's case: withdrawn under the human's hand
  const second = await request('git push --force origin release');
  await page.waitForSelector(`[data-approval="${second}"]`).catch(async () => { const folded = await page.$('.dock-head[aria-expanded="false"]'); if (folded) await folded.click(); await page.waitForSelector(`[data-approval="${second}"]`); });
  const held = [];
  await page.route(BOARD, (route) => { held.push(route); });                 // the board is not refreshed: the card stays, as it does in the moment before a refresh
  const withdrawn = await tower.hook(`/hook/approval/${second}/withdraw`, { reason: 'timeout' });
  if (withdrawn.status !== 200 || withdrawn.body.ok !== true) throw new Error(`withdrawing the approval was answered ${withdrawn.status} ${JSON.stringify(withdrawn.body)}`);
  const saidBefore = await alerts(page);
  const stale = await press(second, 'is-primary');
  if (stale !== 409) return ['UNDECIDED', `control failed: allowing a withdrawn approval was answered ${stale}, expected 409 on every tree`];
  await settle(page);
  let told = await until(async () => { const fresh = (await alerts(page)).filter((x) => !saidBefore.includes(x)); return fresh.length ? fresh : null; }, 4000, 'x').catch(() => []);
  // …and after the board has caught up, in case the message comes with the refresh
  await page.unroute(BOARD);
  for (const route of held) await route.continue().catch(() => {});
  if (!told.length) {
    await page.waitForSelector(`[data-approval="${second}"] .btn.is-primary`, { state: 'detached' }).catch(() => {});
    await settle(page);
    told = (await alerts(page)).filter((x) => !saidBefore.includes(x));
  }
  say('b', told.length === 0, `Allow pressed on an approval the hook had just withdrawn: the tower answers 409 and the page says ${told.length ? JSON.stringify(told[0].slice(0, 150)) : 'nothing — the card just goes away with the next refresh'}`);

  // variation: the other way a request stops waiting under the human's hand — it was decided elsewhere (another tab)
  for (const el of await page.$$('.approval-gone button')) await el.click().catch(() => {});      // put away what the last case left on the page, where there is something to put away
  await settle(page);
  const third = await request('git push --force origin hotfix');
  await page.waitForSelector(`[data-approval="${third}"]`).catch(async () => { const folded = await page.$('.dock-head[aria-expanded="false"]'); if (folded) await folded.click(); await page.waitForSelector(`[data-approval="${third}"]`); });
  const held2 = [];
  await page.route(BOARD, (route) => { held2.push(route); });
  // Later trees take a decision only with how much of the command was on screen (D41); a deny takes any part of it, none included.
  const elsewhere = await fetch(`${tower.url.split('#')[0].replace(/\/$/, '')}/api/approvals/${third}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-centaur-token': tower.token }, body: '{"decision":"deny","shownLength":0}' });
  if (elsewhere.status !== 200) throw new Error(`deciding the approval from elsewhere was answered ${elsewhere.status}`);
  const saidBefore2 = await alerts(page);
  const late = await press(third, 'is-primary');
  if (late !== 409) return ['UNDECIDED', `control failed: allowing an approval that was already denied elsewhere was answered ${late}, expected 409 on every tree`];
  await settle(page);
  let told2 = await until(async () => { const fresh = (await alerts(page)).filter((x) => !saidBefore2.includes(x)); return fresh.length ? fresh : null; }, 4000, 'x').catch(() => []);
  await page.unroute(BOARD);
  for (const route of held2) await route.continue().catch(() => {});
  if (!told2.length) {
    await page.waitForSelector(`[data-approval="${third}"] .btn.is-primary`, { state: 'detached' }).catch(() => {});
    await settle(page);
    told2 = (await alerts(page)).filter((x) => !saidBefore2.includes(x));
  }
  vary(told2.length === 0, `Allow pressed on an approval already denied from another tab (409): the page says ${told2.length ? JSON.stringify(told2[0].slice(0, 150)) : 'nothing'}`);

  // ── (c) the file is broken while the tower runs ────────────────────────────────────────────────
  const reloadBriefing = async (pg) => {
    const got = pg.waitForResponse((r) => /\/api\/health$/.test(new URL(r.url()).pathname) && r.status() === 200);
    await pg.goto('about:blank');
    await pg.goto(tower.url.split('#')[0]);
    await got;
    await pg.waitForSelector('[data-session]');
    await settle(pg);
  };
  fs.writeFileSync(path.join(home1, 'config.json'), BROKEN);
  const healthBroken = await tower.api('/api/health');
  if (healthBroken.gate?.enabled !== true) return ['UNDECIDED', `control failed: with the trailing comma /api/health says gate.enabled ${healthBroken.gate?.enabled} — every tree falls back to the defaults (true); this script assumed so`];
  await reloadBriefing(page);
  const whileRunning = await fileNotices(page);
  vary(!whileRunning.some(saysInvalid), `config.json broken while the tower runs (the defaults are in force): the page says ${whileRunning.length ? JSON.stringify(whileRunning.map((x) => x.slice(0, 110))) : 'nothing about the file'}`);
  await page.context().close();
  await stopChild(tower.child);

  // ── (c) the audit's case: the file is broken before the tower starts ───────────────────────────
  const startOn = async (name, text) => {
    const home = path.join(tmp, name);
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'config.json'), text);
    const t = await startTower(['tower', '--port', '0', '--root', claude, '--home', home]);
    const printed = `${t.io.out}\n${t.io.err}`.split('\n').filter((line) => /config\.json|policy/i.test(line) && saysInvalid(line)).map((line) => line.trim());
    const pg = await openPage(await t.link());
    const got = pg.waitForResponse((r) => /\/api\/health$/.test(new URL(r.url()).pathname) && r.status() === 200);
    await pg.reload();
    await got;
    await pg.waitForSelector('[data-session]');
    await settle(pg);
    const onPage = (await fileNotices(pg)).filter(saysInvalid);
    const health = await t.api('/api/health');
    await pg.context().close();
    await stopChild(t.child);
    return { home, printed, onPage, health };
  };
  const c1 = await startOn('home2', BROKEN);
  if (c1.health.gate?.enabled !== true) return ['UNDECIDED', `control failed: a tower started on the broken file reports gate.enabled ${c1.health.gate?.enabled}, expected the default (true) on every tree`];
  const doctor = spawnSync(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'doctor', '--root', claude, '--home', c1.home], { env: childEnv, cwd: tmp, encoding: 'utf8', timeout: 60_000 });
  if (!/not valid JSON|invalid/i.test(`${doctor.stdout}${doctor.stderr}`)) return ['UNDECIDED', 'control failed: `centaur doctor` does not name the broken config.json as invalid, which it does on every tree'];
  say('c', c1.printed.length === 0 || c1.onPage.length === 0, `config.json with a trailing comma (says gate.enabled false; in force: true): the terminal says ${c1.printed.length ? JSON.stringify(c1.printed[0].replace(c1.home, '<home>').slice(0, 130)) : 'nothing'}, the page says ${c1.onPage.length ? JSON.stringify(c1.onPage[0].replace(c1.home, '<home>').slice(0, 150)) : 'nothing'}`);
  for (const [name, text, what] of [
    ['home3', '{ "gate": { "enabled": false', 'cut off in the middle'],
    ['home4', '{ "gate": { "extraRules": [{ "id": "prod-deploy", "tool": "Bash", "pattern": "deploy\\\\.sh\\\\s+prod", "why": "prod" }], } }', 'the README\'s extraRules with a trailing comma'],
  ]) {
    const c = await startOn(name, text);
    vary(c.printed.length === 0 || c.onPage.length === 0, `config.json ${what}: terminal ${c.printed.length ? 'names it' : 'says nothing'}, page ${c.onPage.length ? 'names it' : 'says nothing'}`);
  }

  // ── verdict ────────────────────────────────────────────────────────────────────────────────────
  const order = ['a', 'b', 'c'];
  const wrong = order.filter((k) => symptoms[k].wrong);
  const detail = (list) => list.map((k) => `(${k}) ${symptoms[k].text}`).join(' ; ');
  if (!wrong.length && !extra.length) return ['FIXED', detail(order)];
  if (wrong.length === order.length) return ['OPEN', detail(wrong)];
  return ['PARTIAL', `${wrong.length ? `still wrong: ${detail(wrong)}` : 'the three audited symptoms are gone'}${extra.length ? ` ; variations wrong: ${extra.join(' ; ')}` : ''}`];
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
