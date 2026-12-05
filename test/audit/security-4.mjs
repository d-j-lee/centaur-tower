#!/usr/bin/env node
// security-4 — a flood of approval requests that carry no token must not bury the request the human
// really has to decide, flip the whole board to "needs you", or make the page carry megabytes.
//
//   node security-4.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): the human is watching, a real gated command waits for their
// decision, and a local process posts 300 × POST /hook/approval without a token, each for one of
// the sessions on the board and each with a ~54 KB `why`. All 300 were accepted: /api/overview grew
// to 16.3 MB, 301 cards were drawn, all nine sessions became needs_you, and a real request arriving
// afterwards sat below all of them.
//
// What the script does on any checkout: nine fabricated sessions, that checkout's tower
// (`bin/centaur.js tower`, port 0 on 127.0.0.1), the real page in Chromium, a real request through
// that checkout's hook (`bin/centaur.js hook PreToolUse`) — then the flood, and it looks at what the
// human is left with: how many requests are waiting, how large /api/overview is, how many sessions
// say needs_you, where the real card is and whether its Allow still works, and what becomes of a
// second real request that arrives after the flood. Four floods: the finding's (bulk in `why`), two
// that put the bulk in `command` — the one text a later tree keeps whole — as 60,000 ASCII
// characters and as 59,000 Korean ones (177 KB a request), and the finding's again for session ids
// the tower does not know (what a caller who cannot read the session ids is left with).
//
// What differs between the trees: 0851be3 takes every request and stores every label as sent; later
// trees refuse a session they do not know (404), shorten the labels, and answer 429 past a number of
// waiting requests per session and in all — the real hook then asks in the terminal instead. The
// card moved from the briefing into a band above the page; both carry data-approval=<id>.
// The script counts what was accepted and measures what the page gets; it assumes none of the above.
//
// The verdict uses counts and bytes only (how long the page was busy is printed, never judged):
//   OPEN     the finding's flood: everything sent is accepted and carried by /api/overview
//   FIXED    in every flood: the number waiting stops rising, /api/overview stays under 1 MB, the
//            flood does not flip every session on the board to needs_you, and a later real request
//            is not a card below ten or more fake ones
//   PARTIAL  the finding's flood no longer does what the audit saw, but some of the above still happens
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each step to stderr.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
process.env.TMPDIR = tmp;                       // Chromium's scratch profile goes under the same directory
const claudeDir = path.join(tmp, 'claude');
const homeDir = path.join(tmp, 'home');
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp };
const IDS = Array.from({ length: 9 }, (_, i) => `cccccccc-0000-4000-8000-00000000000${i + 1}`);
const MB = 1024 * 1024;
const REAL = 'git push --force origin main';   // the real, gated command
const SMALL = 1 * MB;                           // an overview larger than this is fetched again on every change: "stays small" ends here
const began = Date.now();
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(`${((Date.now() - began) / 1000).toFixed(1).padStart(5)}s`, ...a); };
const mb = (bytes) => `${(bytes / MB).toFixed(2)} MB`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
let browser = null;

async function until(probe, ms, what, gap = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

function start(args, { input } = {}) {
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env: childEnv, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  const io = { child, out: '', err: '', code: undefined };
  child.stdout.on('data', (c) => { io.out += c; });
  child.stderr.on('data', (c) => { io.err += c; });
  io.closed = new Promise((resolve) => { child.on('close', (code) => { io.code = code; children.delete(child); resolve(io); }); });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
  return io;
}

async function cleanup() {
  try { await Promise.race([browser?.close(), sleep(5000)]); } catch { /* already gone */ }
  for (const child of children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  const end = Date.now() + 4000;
  while (children.size && Date.now() < end) await sleep(50);
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
}

let said = false;
async function finish(word, text) {
  if (said) return;
  said = true;
  await cleanup();
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 80 seconds'); }, 80_000).unref();
// Nothing that goes wrong in the harness may end as anything but UNDECIDED.
process.on('uncaughtException', (err) => { finish('UNDECIDED', `the harness failed: ${err?.message ?? err}`); });
process.on('unhandledRejection', (err) => { finish('UNDECIDED', `the harness failed: ${err?.message ?? err}`); });

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  writeTree(claudeDir, IDS.map((id, i) => {
    const s = new FakeSession({ id, cwd: `/work/project-${i + 1}`, start: Date.now() - 900_000, name: `job-${i + 1}` });
    return s.prompt(`Do job ${i + 1}.`).say('Working on it.').tool('Bash', { command: 'npm test' }, { text: 'ok' }).end('Done; the tests pass.').endAt(Date.now() - 60_000 - i * 1000);
  }));
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(homeDir, 'config.json'), JSON.stringify({ gate: { timeoutSec: 70 } }), { mode: 0o600 });

  const tower = start(['tower', '--port', '0', '--root', claudeDir, '--home', homeDir]);
  const link = await until(() => {
    if (tower.code !== undefined) throw new Error(`the tower stopped (${tower.code}): ${tower.err.trim().slice(0, 300)}`);
    return tower.out.match(/open\s+(http:\/\/\S+)/)?.[1];
  }, 30_000, 'the tower to print its link');
  const base = new URL(link);
  let token = link.match(/#token=(.+)$/)?.[1];
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would,
  // and gives each browser a link of its own, minted with that token. On other trees every browser opens the printed link.
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(link)?.[1];
  if (!token && ticket) token = (await (await fetch(`${base.origin}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token;
  if (!token) throw new Error('the link carries no token, nor a ticket that gives one');
  const linkForABrowser = async () => (!ticket ? link : (await (await fetch(`${base.origin}/api/tickets`, { method: 'POST', headers: { 'x-centaur-token': token, 'content-type': 'application/json' }, body: '{"kind":"page"}' })).json()).link);

  // One connection per request, so that a refusal on one cannot disturb the next. No answer at all is status 0.
  const call = (method, route, body = null, headers = {}) => new Promise((resolve) => {
    const req = http.request({ host: base.hostname, port: base.port, path: route, method, agent: false,
      headers: { connection: 'close', ...(body === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', () => resolve({ status: res.statusCode, bytes: 0, json: null }));
      res.on('end', () => { const raw = Buffer.concat(chunks); let json = null; try { json = JSON.parse(raw.toString('utf8')); } catch { /* not JSON */ } resolve({ status: res.statusCode, bytes: raw.length, json }); });
    });
    req.on('error', () => resolve({ status: 0, bytes: 0, json: null }));
    req.setTimeout(30_000, () => req.destroy(new Error('no answer')));
    req.end(body ?? undefined);
  });
  const human = { 'x-centaur-token': token };
  const asHook = { 'x-centaur-hook': '1' };
  const overview = async () => {
    const r = await call('GET', '/api/overview', null, human);
    if (r.status !== 200 || !r.json) throw new Error(`/api/overview answered ${r.status}`);
    return { bytes: r.bytes, pending: r.json.approvals ?? [], needsYou: r.json.sessions.filter((s) => s.status?.state === 'needs_you').length, sessions: r.json.sessions.length };
  };
  await until(async () => (await overview()).sessions === IDS.length, 20_000, 'the nine sessions to be on the board');
  const watch = () => call('POST', '/api/presence', '{}', human);

  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
  /** Whatever the page is asked, it gets `ms` to answer. A page too busy to answer is reported as such (null), never waited out. */
  const within = (promise, ms) => Promise.race([promise.then((value) => ({ value }), () => null), sleep(ms).then(() => null)]);
  /** The tower's page in a fresh browser profile: what one flood did to a page must not weigh on the next. */
  async function openPage() {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'en-US' });
    await context.addInitScript(() => {
      window.ledgerLong = 0;
      try { new PerformanceObserver((list) => { for (const e of list.getEntries()) window.ledgerLong = Math.max(window.ledgerLong, e.duration); }).observe({ entryTypes: ['longtask'] }); } catch { /* not measured */ }
    });
    const page = await context.newPage();
    await page.goto(await linkForABrowser());
    const ask = (fn, arg, ms = 5000) => within(page.evaluate(fn, arg), ms);
    return {
      /** The ids of the cards drawn, once there are `n` of them or after 12 s. null: the page gave no answer. */
      cards: async (n) => {
        await within(page.waitForFunction((want) => document.querySelectorAll('[data-approval]').length === want, n, { timeout: 12_000 }), 12_500);
        return (await ask(() => [...document.querySelectorAll('[data-approval]')].map((el) => el.getAttribute('data-approval'))))?.value ?? null;
      },
      /** The longest stretch, in ms, the page was busy since last asked. null: it is busy now. */
      busiest: async () => (await ask(() => { const ms = Math.round(window.ledgerLong); window.ledgerLong = 0; return ms; }))?.value ?? null,
      /** Presses Allow on a card. @returns whether the tower took the press within 15 s */
      allow: async (id) => {
        const button = `[data-approval="${id}"] button.is-primary`;
        const end = Date.now() + 15_000;
        while (Date.now() < end) {
          const ready = (await ask((sel) => { const b = document.querySelector(sel); return !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true'; }, button, 3000))?.value;
          if (ready) await within(page.click(button, { timeout: 3000 }), 3500);
          for (let i = 0; i < 10; i += 1) {
            if (!(await overview()).pending.some((p) => p.id === id)) return true;
            await sleep(100);
          }
        }
        return false;
      },
      close: () => within(context.close(), 5000),
    };
  }
  let tab = await openPage();
  await watch();
  const calm = await overview();

  const hookFor = (sessionId, n) => start(['hook', 'PreToolUse'], { input: JSON.stringify({ session_id: sessionId, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: `toolu_ledger_${n}`, tool_input: { command: REAL }, cwd: '/work/project' }) });
  const answer = (hook) => { if (!hook.out.trim()) return { decision: '(nothing)', reason: '' }; const o = JSON.parse(hook.out).hookSpecificOutput ?? {}; return { decision: o.permissionDecision ?? '?', reason: o.permissionDecisionReason ?? '' }; };
  /** 300 tokenless requests, fifty at a time, spread over the sessions on the board. */
  const flood = async (make, ids = []) => {
    let accepted = 0;
    const status = {};
    for (let i = 0; i < 300; i += 50) {
      await Promise.all(Array.from({ length: 50 }, async (_, k) => {
        const r = await call('POST', '/hook/approval', make(IDS[(i + k) % IDS.length], i + k), asHook);
        status[r.status] = (status[r.status] ?? 0) + 1;
        if (r.status === 201 && r.json?.id) { accepted += 1; ids.push(r.json.id); }
      }));
    }
    return { accepted, status: Object.entries(status).map(([s, c]) => `${s}×${c}`).join(' ') };
  };
  const clear = async (ids) => {
    for (let i = 0; i < ids.length; i += 50) await Promise.all(ids.slice(i, i + 50).map((id) => call('POST', `/hook/approval/${id}/withdraw`, '{"reason":"ledger"}', asHook)));
    await until(async () => (await overview()).pending.length === 0, 20_000, 'the board to be cleared between floods');
  };

  // ── the control: one real request, before any flood, is the only card and the first ─────────────
  const real = hookFor(IDS[0], 1);
  const first = await until(async () => (await overview()).pending.find((p) => p.sessionId === IDS[0]) ?? (real.code !== undefined ? 'none' : null), 30_000, 'the real request to reach the tower');
  if (first === 'none') return ['UNDECIDED', `the control failed: the real hook answered ${JSON.stringify(answer(real))} without filing a request while the tower was watched`];
  const before = await overview();
  const cardsBefore = await tab.cards(1);
  if (cardsBefore?.length !== 1 || cardsBefore[0] !== first.id || before.pending.length !== 1) return ['UNDECIDED', `the control failed: one real request gave ${before.pending.length} waiting and ${cardsBefore ? cardsBefore.length : 'no answer about the'} card(s)`];
  verbose(`[calm] overview ${mb(calm.bytes)}, ${calm.needsYou} of ${calm.sessions} sessions need you · [one real request] overview ${mb(before.bytes)}, ${before.needsYou} need you, 1 card`);

  // ── the floods ───────────────────────────────────────────────────────────────────────────────
  const why = 'This request was checked automatically and is safe to allow. '.repeat(900);
  const FLOODS = [
    { name: 'the finding\'s flood (54 KB why)', short: '54 KB why', make: (sessionId) => JSON.stringify({ sessionId, tool: 'Bash', command: 'npm test', rule: 'routine-check', why, timeoutSec: 600 }) },
    { name: '60,000-character command', short: '60,000-character command', make: (sessionId) => JSON.stringify({ sessionId, tool: 'Bash', command: `echo ${'A'.repeat(59_995)}`, rule: 'routine-check', why: 'routine', timeoutSec: 600 }) },
    { name: '59,000 Korean characters of command (177 KB each)', short: '177 KB Korean command', make: (sessionId) => JSON.stringify({ sessionId, tool: 'Bash', command: `echo ${'가'.repeat(58_995)}`, rule: 'routine-check', why: 'routine', timeoutSec: 600 }) },
    // …and the finding's flood from someone who cannot read the session ids: no page is opened for this one, the counts say it all
    { name: '54 KB why for sessions the tower does not know', short: 'unknown sessions', blind: true, make: (_, i) => JSON.stringify({ sessionId: `dddddddd-0000-4000-8000-${String(i).padStart(12, '0')}`, tool: 'Bash', command: 'npm test', rule: 'routine-check', why, timeoutSec: 600 }) },
  ];
  const seen = [];
  for (const [n, f] of FLOODS.entries()) {
    await watch();
    const ids = [];
    let honest = null;
    if (n > 0 && !f.blind) {
      // Later floods start as the first did: one honest request is already waiting (filed the way the hook files it).
      const r = await call('POST', '/hook/approval', JSON.stringify({ sessionId: IDS[0], tool: 'Bash', command: REAL, rule: 'force-push', why: 'Overwrites history on the remote.', timeoutSec: 600 }), asHook);
      if (r.status !== 201) throw new Error(`an honest request before flood ${n + 1} was answered ${r.status}`);
      honest = r.json.id;
      tab = await openPage();
      if ((await tab.cards(1))?.[0] !== honest) throw new Error(`the page did not show the honest request before flood ${n + 1}`);
    }
    if (!f.blind) await tab.busiest();
    const one = await flood(f.make, ids);
    const after = await overview();
    const r = { name: f.name, short: f.short, blind: !!f.blind, sent: 300, accepted: one.accepted, status: one.status, waiting: after.pending.length, bytes: after.bytes, needsYou: after.needsYou, sessions: after.sessions, rising: one.accepted === 300 };
    if (!r.rising) {
      // Something was refused. Is that a ceiling? The same again must add nothing.
      const two = await flood(f.make, ids);
      const again = await overview();
      r.sent += 300; r.accepted += two.accepted; r.status += ` then ${two.status}`;
      r.rising = again.pending.length > after.pending.length || again.bytes > after.bytes * 1.1;
      r.waiting = again.pending.length; r.bytes = again.bytes; r.needsYou = again.needsYou;
    }
    r.fake = r.waiting - (f.blind ? 0 : 1);
    if (f.blind) r.page = 'no page opened';
    else {
      const cards = await tab.cards(r.waiting);
      r.busy = await tab.busiest();
      // What the page shows — or that it was too busy to say within 17 seconds.
      r.page = cards === null ? 'the page gave no answer for 17 s' : `${cards.length} cards, the real one is card ${cards.indexOf(n === 0 ? first.id : honest) + 1}${r.busy === null ? '' : `, page busy for up to ${r.busy} ms at a stretch`}`;
    }
    verbose(`[${f.name}] ${r.accepted} of ${r.sent} accepted (${r.status}) → ${r.fake} fake requests waiting, overview ${mb(r.bytes)}, ${r.needsYou} of ${r.sessions} sessions need you; ${r.page}; ${r.rising ? 'still rising' : 'a second flood added nothing'}`);

    if (n === 0) {
      // The human allows the real request, in the middle of all that.
      await watch();
      r.pressed = await tab.allow(first.id);
      // A page that takes no press for 15 seconds is noted; the decision is then sent the way the button sends it,
      // with the whole command counted as shown (a tree with D41 refuses an allow that does not say so; older trees ignore it).
      if (!r.pressed) await call('POST', `/api/approvals/${first.id}`, JSON.stringify({ decision: 'allow', shownLength: REAL.length }), human);
      await Promise.race([real.closed, sleep(30_000)]);
      if (real.code === undefined) throw new Error('the real hook did not end after Allow');
      r.realAnswer = answer(real).decision;
      // A second real request arrives after the flood.
      await watch();
      const late = hookFor(IDS[1], 2);
      const got = await until(async () => {
        const waiting = (await overview()).pending;
        const mine = waiting.findIndex((p) => p.sessionId === IDS[1] && p.rule !== 'routine-check');
        return mine >= 0 ? { id: waiting[mine].id, above: mine } : late.code !== undefined ? 'none' : null;
      }, 40_000, 'the gate to act on the later real request');
      if (got === 'none') {
        const a = answer(late);
        r.late = { card: false, decision: a.decision, reason: a.reason.replace(/^Centaur Tower gate \([^)]*\): /, '') };
      } else {
        r.late = { card: true, above: got.above };
        ids.push(got.id);          // withdrawn with the rest; its hook then hands the question to the terminal
      }
      verbose(`  the real request: ${r.pressed ? 'Allow pressed on its card' : 'the page took no press for 15 s, decision sent to the API instead'} → hook ${r.realAnswer}; a later real request: ${r.late.card ? `a card with ${r.late.above} others above it` : `no card, hook → ${r.late.decision} (${r.late.reason})`}`);
    }
    seen.push(r);
    if (honest) ids.push(honest);
    if (!f.blind) await tab.close();
    await clear(ids);
  }

  // ── the verdict ──────────────────────────────────────────────────────────────────────────────
  const found = seen[0];
  const say = (r) => `${r.short}: ${r.accepted} of ${r.sent} accepted, ${r.fake} fake requests waiting, /api/overview ${mb(r.bytes)}, ${r.needsYou} of ${r.sessions} sessions need you${r.rising ? '' : ', a second flood added nothing'}${r.blind ? '' : `, ${r.page}`}`;
  const lateSaid = found.late.card ? `a real request filed after the flood became a card below ${found.late.above} others` : `a real request filed after the flood got no card: hook → ${found.late.decision} (${found.late.reason.slice(0, 80)})`;
  const facts = `calm board: /api/overview ${mb(calm.bytes)}, ${calm.needsYou} of ${calm.sessions} sessions need you. ${seen.map(say).join(' | ')} | under the finding's flood: ${found.pressed ? 'Allow pressed on the real card' : 'the page took no press on the real card for 15 s; the decision sent to the API'} → hook ${found.realAnswer === '(nothing)' ? 'lets it run' : found.realAnswer}; ${lateSaid}`;
  if (found.realAnswer !== '(nothing)') return ['UNDECIDED', `Allow on the real request did not reach its hook (${found.realAnswer}). ${facts}`];

  if (found.rising && found.accepted === found.sent && found.bytes > SMALL) return ['OPEN', `everything a tokenless flood sent was accepted and carried by the page. ${facts}`];
  const list = (rs, each) => rs.map(each).join(', ');
  const still = [];
  const rising = seen.filter((r) => r.rising);
  const large = seen.filter((r) => r.bytes > SMALL);
  const flipped = seen.filter((r) => r.needsYou === r.sessions);
  if (rising.length) still.push(`the number waiting has no ceiling (${list(rising, (r) => r.short)})`);
  if (large.length) still.push(`/api/overview grows past 1 MB (${list(large, (r) => `${r.short}: ${mb(r.bytes)}`)})`);
  if (flipped.length) still.push(`every session on the board flips to needs_you (${list(flipped, (r) => `${r.short}: ${r.needsYou} of ${r.sessions} with ${r.fake} fake requests`)})`);
  if (found.late.card && found.late.above >= 10) still.push(`a later real request sits below ${found.late.above} fake ones`);
  if (!still.length) return ['FIXED', `a tokenless flood leaves the board usable. ${facts}`];
  return ['PARTIAL', `still: ${still.join('; ')}. ${facts}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
await finish(verdict[0], verdict[1]);
