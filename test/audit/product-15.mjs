#!/usr/bin/env node
// product-15 — what README, ARCHITECTURE, the interface text and the skills say must be what the code does.
//
//   node product-15.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3), five statements the code contradicted:
//   1. "the token is not stored anywhere / not in cookies or on disk / is not written to disk"
//      (README, ARCHITECTURE, the tower's start-up text, the name of an e2e test) — while the token
//      is in the browser's profile on disk after the browser has closed and the tower has stopped;
//      and "it is erased from the address bar at once" — while a link opened in a tab that already
//      shows the tower leaves the token in the address bar;
//   2. the verification tooltip says only Edit/Write edits are counted — while a `sed -i` after a
//      passing test turns the session to "edited after last check";
//   3. README says △ marks files changed after the last check — while the strip shows the same △
//      when no check ever ran;
//   4. the English interface shows Korean gate reasons on the approval card and in the terminal
//      prompt, and the Korean interface shows raw English error strings;
//   5. the handoff skill ends a session by writing HANDOFF.md into the project, which flips a
//      verified session to "edited after last check", and says nothing of it; working-legibly says
//      every "[Centaur Tower]" text was left by the human operator, while the goal reminder is
//      written by the hook itself, even with no tower running.
//
// What the script does on any checkout: for each statement it first finds out what the code DOES —
// by running that checkout's hooks (`bin/centaur.js hook …`), its tower (`bin/centaur.js tower`)
// and its page in Chromium — and then reads what the checkout SAYS: its README.md,
// docs/ARCHITECTURE.md, skills/*/SKILL.md, test/e2e/tower.test.js, the tower's start-up text, and
// the tooltip and messages on the page itself. A statement is wrong only when both hold: the
// behaviour is still what the audit saw AND the text still says otherwise. So a fix on either side
// — the text or the code — reads as right.
//
// How a statement in a file is recognised: by the audit's own phrases and close forms of them
// (the patterns are next to each check below). A sentence reworded into something else that is
// still untrue would not be caught here; that takes a reader.
//
// Controls (must hold on both trees, else UNDECIDED): the fixture sessions get the evidence states
// they were built for (verified / none); the strip of the "edited after last check" session shows
// △ (the selector reads marks); the tower's own state directory does not hold the token; the gate
// hook asks in the terminal when nobody watches and reports "deny" after Deny is pressed on its
// card; the Korean page really is in Korean; the files read for statements exist.
//
// What differs between the trees: the approval card sits in the briefing at 0851be3 and in a band
// above the page later (both `[data-approval]`); later trees hold its buttons for a moment
// (aria-disabled), and refuse approval requests for sessions the tower does not know — the hook is
// run for a real fixture session. A directive that could not be sent is said in the send button's row
// up to be0fa8f and in a row of its own under it from 22d4c2e on; the script reads all the composer's rows.
//
// Verdict: OPEN when all five statements are still contradicted; PARTIAL when some are; FIXED when none is.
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
process.env.TMPDIR = tmp;                       // Chromium's scratch files go under the same directory
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
const browsers = new Set();
const WAIT = 30_000;
const HANGUL = /[가-힣]/;

async function until(probe, ms, what, gap = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

/** Runs `bin/centaur.js <args>` of the checkout. `done` resolves when it exits. */
function start(args, { input = null, env = {} } = {}) {
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HOME: tmp, USERPROFILE: tmp, TMPDIR: tmp, ...env }, cwd: tmp });
  children.add(child);
  const io = { out: '', err: '', code: null };
  child.stdout.on('data', (d) => { io.out += d; });
  child.stderr.on('data', (d) => { io.err += d; });
  const done = new Promise((resolve) => { child.on('exit', (code) => { io.code = code; children.delete(child); resolve(io); }); });
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
  return { child, io, done };
}

const stopChild = (child) => new Promise((resolve) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
  const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
  child.once('exit', () => { clearTimeout(hard); resolve(); });
  try { child.kill('SIGTERM'); } catch { clearTimeout(hard); resolve(); }
});

async function cleanup() {
  for (const b of browsers) { try { await b.close(); } catch { /* already closed */ } }
  await Promise.all([...children].map(stopChild));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

const settle = (page) => page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))); }));
const readFile = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
/** Lines of a file of the checkout that match, as "file:line “text”". */
function linesSaying(rel, pattern, not = null) {
  return readFile(rel).split('\n').map((text, i) => ({ text, n: i + 1 })).filter((l) => pattern.test(l.text) && !(not && not.test(l.text))).map((l) => `${rel}:${l.n} “${(pattern.exec(l.text)?.[0] ?? l.text).trim().slice(0, 90)}”`);
}
function filesHolding(dir, needle) {
  const found = [];
  const forms = [Buffer.from(needle, 'latin1'), Buffer.from(needle, 'utf16le')];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { try { const bytes = fs.readFileSync(p); if (forms.some((f) => bytes.includes(f))) found.push(path.relative(dir, p)); } catch { /* unreadable: not evidence either way */ } }
    }
  };
  try { walk(dir); } catch { /* no such directory */ }
  return found;
}

const sid = (n) => `e000000${n}-bbbb-4000-8000-00000000000${n}`;
const STALE = sid(1); const NONE = sid(2); const HANDOFF = sid(3); const VERIFIED = sid(4);

async function main() {
  for (const rel of ['README.md', 'docs/ARCHITECTURE.md', 'skills/handoff/SKILL.md', 'skills/working-legibly/SKILL.md', 'web/js/i18n.js']) if (!fs.existsSync(path.join(root, rel))) throw new Error(`${rel} is not in this checkout`);
  const { FakeSession, writeTree, encodeCwd } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  const claude = path.join(tmp, 'claude');
  const now = Date.now();
  const make = (n, title, build) => { const f = new FakeSession({ id: sid(n), cwd: `/work/p${n}`, start: 0 }).prompt(title); build(f); return f.end('Done.').endAt(now - (4 + n) * 60_000); };
  const edit = (f, n) => f.tool('Edit', { file_path: `/work/p${n}/src/a.js`, old_string: 'a', new_string: 'b' });
  const test = (f) => f.tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 1000 });
  writeTree(claude, [
    make(1, 'Stale case: fix the parser', (f) => { edit(f, 1); test(f); f.tool('Bash', { command: "sed -i 's/a/b/' src/a.js" }, { text: '' }); }),
    make(2, 'None case: write the file', (f) => { f.tool('Write', { file_path: '/work/p2/src/a.js', content: 'x' }); }),
    make(3, 'Handoff case: fix and hand off', (f) => { edit(f, 3); test(f); f.tool('Write', { file_path: '/work/p3/HANDOFF.md', content: '# Handoff\n' }); }),
    make(4, 'Verified case: fix it', (f) => { edit(f, 4); test(f); }),
  ]);
  const transcript = (n) => path.join(claude, 'projects', encodeCwd(`/work/p${n}`), `${sid(n)}.jsonl`);
  const hookInput = (n, event, more) => JSON.stringify({ session_id: sid(n), transcript_path: transcript(n), cwd: `/work/p${n}`, hook_event_name: event, ...more });

  const items = {};                    // 1..5 → { wrong:string[], right:string[] }
  for (const n of [1, 2, 3, 4, 5]) items[n] = { wrong: [], right: [] };
  const note = (n, wrong, text) => { items[n][wrong ? 'wrong' : 'right'].push(text); verbose(`  ${wrong ? 'WRONG' : 'ok   '} [${n}] ${text}`); };

  // ── 5b: who writes "[Centaur Tower]" text when no tower runs ───────────────────────────────────
  const lone = await start(['hook', 'SessionStart'], { env: { CENTAUR_HOME: path.join(tmp, 'home-none') }, input: hookInput(1, 'SessionStart', { source: 'compact' }) }).done;
  let reminder = '';
  try { reminder = JSON.parse(lone.out).hookSpecificOutput?.additionalContext ?? ''; } catch { /* no output */ }
  const hookWrites = reminder.includes('[Centaur Tower]') && reminder.includes('Stale case: fix the parser');
  const saysHuman = linesSaying('skills/working-legibly/SKILL.md', /\[Centaur Tower\]`?[^.\n]*(?:was|were|is|are) (?:left|written|typed|sent) by the (?:human|operator|user)[^.\n]*/i);
  note(5, hookWrites && saysHuman.length > 0, `with no tower running the hook itself ${hookWrites ? 'writes a "[Centaur Tower]" goal reminder from the first prompt' : 'writes no "[Centaur Tower]" text'}; working-legibly ${saysHuman.length ? `says ${saysHuman[0]}` : 'does not say that all such text was left by the human'}`);

  // ── the tower ──────────────────────────────────────────────────────────────────────────────────
  const home = path.join(tmp, 'home');
  const tower = start(['tower', '--port', '0', '--root', claude, '--home', home]);
  await until(() => { if (tower.io.code !== null) throw new Error(`the tower exited with ${tower.io.code}: ${tower.io.err.trim().slice(0, 300)}`); return /open\s+\S+/.test(tower.io.out) && /found\s+\d+/.test(tower.io.out); }, WAIT, 'the tower to start');
  await sleep(300);                                 // the rest of the start-up text is written in the same tick; this only lets the pipe drain
  const url = /open\s+(\S+)/.exec(tower.io.out)[1];
  const base = url.split('#')[0].replace(/\/$/, '');
  let token = url.split('#token=')[1] ?? '';
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(url)?.[1];
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would,
  // and gives each browser a link of its own, minted with that token. On other trees every browser opens the printed link.
  if (!token && ticket) token = (await (await fetch(`${base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token ?? '';
  if (!token) throw new Error('the printed link carries no token, nor a ticket that gives one');
  const linkForABrowser = async () => (!ticket ? url : (await (await fetch(`${base}/api/tickets`, { method: 'POST', headers: { 'x-centaur-token': token, 'content-type': 'application/json' }, body: '{"kind":"page"}' })).json()).link);
  const api = async (p) => { const res = await fetch(`${base}${p}`, { headers: { 'x-centaur-token': token } }); return { status: res.status, text: await res.text() }; };
  const board = JSON.parse((await api('/api/overview')).text);
  const evidence = Object.fromEntries(board.sessions.map((s) => [s.id, s.evidence]));
  if (evidence[VERIFIED] !== 'verified' || evidence[NONE] !== 'none') return ['UNDECIDED', `control failed: the fixture sessions read ${JSON.stringify(evidence)} — expected "verified" for edit → passing test and "none" for a write with no check`];
  verbose(`  evidence: sed -i after a passing test -> ${evidence[STALE]}; HANDOFF.md after a passing test -> ${evidence[HANDOFF]}`);

  // ── 4a (terminal): the gate's reason when nobody is watching ───────────────────────────────────
  const gateInput = (n) => hookInput(1, 'PreToolUse', { tool_name: 'Bash', tool_use_id: `toolu_ledger_${n}`, tool_input: { command: 'git push --force origin main' } });
  const unwatched = await start(['hook', 'PreToolUse'], { env: { CENTAUR_HOME: home }, input: gateInput(1) }).done;
  let asked = null;
  try { asked = JSON.parse(unwatched.out).hookSpecificOutput; } catch { /* no output */ }
  if (asked?.permissionDecision !== 'ask') return ['UNDECIDED', `control failed: with the tower running and nobody watching, the gate hook answered ${unwatched.out.trim().slice(0, 160) || 'nothing'} for a force push — it asks in the terminal on every tree`];
  note(4, HANGUL.test(asked.permissionDecisionReason), `terminal prompt of the gate: ${JSON.stringify(asked.permissionDecisionReason.slice(0, 110))}`);
  // variation: the other built-in rules, each through the same hook (a command this tree does not gate is passed over)
  const others = [['Bash', { command: 'git checkout -- .' }], ['Bash', { command: 'rm -rf build' }], ['Bash', { command: 'npm publish' }], ['Bash', { command: 'gh pr merge 12 --squash' }], ['Bash', { command: 'terraform destroy -auto-approve' }],
    ['Bash', { command: 'psql -c "DROP TABLE orders"' }], ['Bash', { command: 'git push origin --delete release' }], ['mcp__github__delete_repository', { owner: 'acme', repo: 'shop' }]];
  const korean = [];
  let gatedCount = 0;
  for (const [i, [tool, toolInput]] of others.entries()) {
    const r = await start(['hook', 'PreToolUse'], { env: { CENTAUR_HOME: home }, input: hookInput(1, 'PreToolUse', { tool_name: tool, tool_use_id: `toolu_ledger_o${i}`, tool_input: toolInput }) }).done;
    let reason = null;
    try { reason = JSON.parse(r.out).hookSpecificOutput?.permissionDecisionReason ?? null; } catch { /* not gated: no output */ }
    if (reason === null) continue;
    gatedCount += 1;
    if (HANGUL.test(reason)) korean.push(reason.slice(0, 80));
  }
  note(4, korean.length > 0, `terminal prompts of ${gatedCount} more gated calls: ${korean.length ? `${korean.length} carry Korean, e.g. ${JSON.stringify(korean[0])}` : 'none carries Korean'}`);

  // ── the page in English, in a browser profile that stays on disk ───────────────────────────────
  const { chromium } = createRequire(import.meta.url)('playwright');
  const profile = path.join(tmp, 'profile');
  const en = await chromium.launchPersistentContext(profile, { viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  browsers.add(en);
  await en.addInitScript(() => { try { if (!localStorage.getItem('centaur.lang')) localStorage.setItem('centaur.lang', 'en'); } catch { /* storage blocked */ } });
  const page = en.pages()[0] ?? await en.newPage();
  page.setDefaultTimeout(WAIT);
  await page.goto(await linkForABrowser());
  await page.waitForSelector('[data-session]');
  await settle(page);

  // 3: the marks on the strips
  const mark = (id) => page.evaluate((x) => { const el = document.querySelector(`[data-session="${x}"] .strip-flags .flag.is-hold`); return el ? { text: el.textContent, title: el.getAttribute('title') ?? '' } : null; }, id);
  const staleMark = await mark(STALE);
  const noneMark = await mark(NONE);
  if (evidence[STALE] === 'stale' && !staleMark?.text.includes('△')) return ['UNDECIDED', `control failed: the strip of the session edited after its last check shows ${JSON.stringify(staleMark)} — every tree marks it △`];
  // README's reference sections moved to docs/GUIDE.md (D75): both are read, whichever the checkout has.
  const readmeTriangle = ['README.md', 'docs/GUIDE.md'].filter((rel) => fs.existsSync(path.join(root, rel))).flatMap((rel) => linesSaying(rel, /△는[^.\n]*/, /검사가\s*(?:한 번도\s*|전혀\s*)?(?:없|돌지 않|실행되지 않|관측되지 않)/));
  const noneShowsTriangle = !!noneMark?.text.includes('△');
  note(3, noneShowsTriangle && readmeTriangle.length > 0, `a session whose files changed and where no check ever ran is marked ${noneShowsTriangle ? '△, the same as "edited after last check"' : `with a mark of its own (${JSON.stringify((noneMark?.title ?? '').slice(0, 60))}), not △`}; README says ${readmeTriangle[0] ?? 'nothing that limits △ to "after the last check"'}`);

  // 2: the tooltip, against what the evidence engine does with a shell edit
  const tooltip = async (pg, id, title, probe) => {
    await pg.evaluate((h) => { location.hash = h; }, `#/s/${id}`);
    await pg.waitForFunction((text) => (document.querySelector('.deck h1')?.textContent ?? '').includes(text), title);
    await settle(pg);
    return pg.evaluate((needle) => [...document.querySelectorAll('[title]')].map((el) => el.getAttribute('title')).find((x) => x.includes(needle)) ?? null, probe);
  };
  const shellCounts = evidence[STALE] === 'stale';
  const tipEn = await tooltip(page, STALE, 'Stale case', 'Verified means');
  if (!tipEn) throw new Error('the verification tooltip was not found on the English page');
  const onlyEn = /only edits made with the Edit\/Write tools/i.test(tipEn);
  note(2, shellCounts && onlyEn, `a \`sed -i\` after a passing test ${shellCounts ? 'turns the session to "edited after last check"' : `leaves the session "${evidence[STALE]}"`}; the English tooltip ends ${JSON.stringify(tipEn.slice(-105))}`);

  // 1c: the printed link opened in the tab that already shows the tower
  await page.evaluate(() => { location.hash = '#/'; });
  await settle(page);
  await page.evaluate((t) => { location.hash = `#token=${t}`; }, token);
  const cleared = await until(async () => { try { return !(await page.evaluate(() => location.href)).includes('token='); } catch { return false; } }, 4000, 'x').catch(() => false);
  await page.waitForSelector('[data-session]');
  await settle(page);
  const saysErased = linesSaying('docs/ARCHITECTURE.md', /주소창에서도 즉시 지운다/);
  note(1, !cleared && saysErased.length > 0, `the link opened in a tab already showing the tower: the token ${cleared ? 'leaves the address bar' : 'stays in the address bar'}${saysErased.length ? `; ${saysErased[0]}` : ''}`);

  // 4a (card): the gate's reason on the English card, through the real hook
  await page.evaluate(() => { location.hash = '#/'; });
  await until(async () => JSON.parse((await api('/api/health')).text).watching === true, WAIT, 'the tower to see the page watching', 300);
  const gated = start(['hook', 'PreToolUse'], { env: { CENTAUR_HOME: home }, input: gateInput(2) });
  await until(async () => {
    if (gated.io.code !== null) throw new Error(`the gate hook ended before its card appeared: ${gated.io.out.trim().slice(0, 160)}`);
    if (await page.$('[data-approval]')) return true;
    const folded = await page.$('.dock-head[aria-expanded="false"]');
    if (folded) await folded.click();
    return false;
  }, WAIT, 'the approval card of the gate hook', 200);
  await settle(page);
  const cardWords = await page.evaluate(() => {
    const card = document.querySelector('[data-approval]').cloneNode(true);
    for (const el of card.querySelectorAll('.cmd, .approval-segment, input')) el.remove();
    return card.textContent.replace(/\s+/g, ' ').trim();
  });
  note(4, HANGUL.test(cardWords), `English page, approval card of a force push reads ${JSON.stringify(cardWords.slice(0, 120))}`);
  await until(async () => {
    if (gated.io.code !== null) return true;
    const ready = await page.evaluate(() => { const b = document.querySelector('[data-approval] .btn.is-deny'); return !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true'; });
    if (ready) { await page.locator('[data-approval] .btn.is-deny').first().click({ timeout: 5000 }).catch(() => {}); await sleep(400); }
    return gated.io.code !== null;
  }, WAIT, 'the gate hook to get the decision', 250);
  let decided = null;
  try { decided = JSON.parse(gated.io.out).hookSpecificOutput; } catch { /* no output */ }
  if (decided?.permissionDecision !== 'deny') return ['UNDECIDED', `control failed: after Deny was pressed on its card the gate hook answered ${gated.io.out.trim().slice(0, 160) || 'nothing'}`];
  await en.close(); browsers.delete(en);

  // ── the page in Korean ─────────────────────────────────────────────────────────────────────────
  const browser = await chromium.launch();
  browsers.add(browser);
  const koCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR' });
  await koCtx.addInitScript(() => { try { localStorage.setItem('centaur.lang', 'ko'); } catch { /* storage blocked */ } });
  const ko = await koCtx.newPage();
  ko.setDefaultTimeout(WAIT);
  await ko.goto(await linkForABrowser());
  await ko.waitForSelector('[data-session]');
  if (!HANGUL.test(await ko.evaluate(() => document.querySelector('header')?.innerText ?? ''))) return ['UNDECIDED', 'control failed: the page asked for in Korean is not in Korean'];
  const tipKo = await tooltip(ko, STALE, 'Stale case', '검증됨은');
  if (!tipKo) throw new Error('the verification tooltip was not found on the Korean page');
  const onlyKo = /Edit\/Write 도구로 한 수정만/.test(tipKo);
  note(2, shellCounts && onlyKo, `the Korean tooltip ends ${JSON.stringify(tipKo.slice(-70))}`);

  // 4b: an error on the Korean page — the tower not reachable, and the tower's own refusal
  const refusal = await api(`/api/sessions/${sid(9)}`);       // what this checkout's tower says for a session it does not know
  if (refusal.status !== 404) throw new Error(`asking for an unknown session was answered ${refusal.status}`);
  const sendFails = async (how, handler) => {
    await ko.evaluate((h) => { location.hash = h; }, '#/');
    await ko.evaluate((h) => { location.hash = h; }, `#/s/${VERIFIED}`);
    await ko.waitForFunction(() => (document.querySelector('.deck h1')?.textContent ?? '').includes('Verified case'));
    await settle(ko);
    await until(async () => {
      if (await ko.$('.compose textarea')) return true;
      await ko.locator('.compose-closed').click({ timeout: 5000 }).catch(() => {});
      await settle(ko);
      return false;
    }, WAIT, 'the directive composer to open', 50);
    await ko.fill('.compose textarea', 'Run the suite once more before you stop');
    await settle(ko);
    await ko.route('**/api/sessions/*/directives', handler);
    // The composer's rows, in order: the send button's row and, on later trees, a row of its own under it for what
    // could not be sent. null when there is no composer.
    const rows = () => ko.evaluate(() => {
      const all = [...document.querySelectorAll('.compose .row')];
      return all.length ? all.map((r) => r.innerText).join(' ').replace(/\s+/g, ' ').trim() : null;
    });
    const quiet = await rows();
    await ko.locator('.compose .row .btn.is-primary').click();
    const message = await until(async () => {
      // the whole page counts: a tower that answers "locked" or "gone" is said outside the composer
      const row = await rows();
      if (row === null) return (await ko.evaluate(() => document.querySelector('.shell, .empty, #app')?.innerText.replace(/\s+/g, ' ').trim() ?? '')).slice(0, 160) || null;
      return row !== quiet && row.length > quiet.length ? row.slice(quiet.length).trim() : null;
    }, 15_000, `the Korean page to say that sending failed (${how})`);
    await ko.unroute('**/api/sessions/*/directives');
    return message;
  };
  const offlineMsg = await sendFails('tower unreachable', (route) => route.abort('connectionrefused'));
  note(4, !HANGUL.test(offlineMsg), `Korean page, a directive that cannot reach the tower: ${JSON.stringify(offlineMsg.slice(0, 90))}`);
  const refusedMsg = await sendFails('refused', (route) => route.fulfill({ status: refusal.status, contentType: 'application/json', body: refusal.text }));
  note(4, !HANGUL.test(refusedMsg), `Korean page, a directive the tower refuses with its "unknown session" answer: ${JSON.stringify(refusedMsg.slice(0, 90))}`);
  // variation: another failure the Korean page reports — a north star the tower could not save
  await ko.evaluate((h) => { location.hash = h; }, '#/');
  await ko.evaluate((h) => { location.hash = h; }, `#/s/${NONE}`);
  await ko.waitForFunction(() => (document.querySelector('.deck h1')?.textContent ?? '').includes('None case'));
  await settle(ko);
  await until(async () => {
    if (await ko.$('.north textarea')) return true;
    await ko.locator('.north .north-label .linkish').click({ timeout: 5000 }).catch(() => {});
    await settle(ko);
    return false;
  }, WAIT, 'the north-star editor to open', 50);
  await ko.fill('.north textarea', 'Write the file and nothing else');
  await settle(ko);
  await ko.route('**/api/sessions/*/northstar', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"internal error"}' }));
  await ko.locator('.north .btn.is-primary').click();
  const northMsg = await until(async () => (await ko.evaluate(() => [...document.querySelectorAll('.north [role="alert"], .north .form-error')].map((el) => el.innerText.trim()).filter(Boolean)[0] ?? null)), 4000, 'x').catch(() => null);
  await ko.unroute('**/api/sessions/*/northstar');
  if (northMsg === null) verbose('  (the Korean page says nothing when a north star cannot be saved — that silence is the subject of product-14, not a matter of language)');
  else note(4, !HANGUL.test(northMsg), `Korean page, a north star the tower fails to save: ${JSON.stringify(northMsg.slice(0, 90))}`);
  await browser.close(); browsers.delete(browser);
  await stopChild(tower.child);

  // ── 1: where the token is once the browser has closed and the tower has stopped ────────────────
  const inState = filesHolding(home, token);
  if (inState.length) return ['UNDECIDED', `control failed: the tower's own state directory holds the token (${inState[0]}) — no tree writes it there`];
  const inProfile = filesHolding(profile, token);
  const onDisk = inProfile.length > 0;
  const notStored = /토큰[^.\n|]*(?:어디에도 저장되지 않|디스크에는 없|디스크에 쓰지 않|디스크에 남지 않)[^.\n|]*/;
  const towerIsSubject = /관제탑(?:은|이)\s[^.\n|]*토큰/;                    // "the tower does not write it" is a true sentence
  // The same statement in the other documents: the audit named README and ARCHITECTURE, and DECISIONS D8
  // ("토큰은 메모리와 출처 단위 저장소에만 — 쿠키도 디스크도 쓰지 않는다") says it too. Counted with the rest, marked as further.
  const elsewhere = /쿠키도 디스크도 쓰지 않는다/;
  const otherDocs = fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md') && f !== 'ARCHITECTURE.md' && f !== 'GUIDE.md').sort().map((f) => `docs/${f}`);
  const claims = [
    ...linesSaying('README.md', notStored, towerIsSubject),
    ...(fs.existsSync(path.join(root, 'docs/GUIDE.md')) ? linesSaying('docs/GUIDE.md', notStored, towerIsSubject) : []),   // README's reference half (D75)
    ...linesSaying('docs/ARCHITECTURE.md', notStored, towerIsSubject),
    ...otherDocs.flatMap((rel) => [...linesSaying(rel, notStored, towerIsSubject), ...linesSaying(rel, elsewhere)]).map((x) => `${x} (further, not named by the audit)`),
    ...(/not stored anywhere|token is (?:not|never) (?:stored|written)/i.test(tower.io.out) ? [`start-up text “${(/[^\n]*(?:not stored anywhere|token is (?:not|never) (?:stored|written))[^\n]*/i.exec(tower.io.out)?.[0] ?? '').trim()}”`] : []),
    ...(fs.existsSync(path.join(root, 'test/e2e/tower.test.js')) ? linesSaying('test/e2e/tower.test.js', /test\('[^']*token[^']*never written to disk[^']*'/) : []),
  ];
  note(1, onDisk && claims.length > 0, `after the browser closed and the tower stopped the token ${onDisk ? `is on disk in the browser profile (${inProfile[0]})` : 'is in no file of the browser profile'}; ${claims.length ? `still said: ${claims.join(' · ')}` : 'no text says it is stored nowhere or not on disk'}`);

  // ── 5a: the handoff skill and what writing HANDOFF.md does ─────────────────────────────────────
  const skill = readFile('skills/handoff/SKILL.md');
  const tellsToWrite = /HANDOFF\.md`?\s+in the project root/i.test(skill);
  // The label the page gives that state was "Edited after last check"; it is "Unchecked edits" since b40ada1, and the
  // skill says "writing it is a change". Either wording tells the effect.
  const saysEffect = /edited after (?:the |its )?last check|unchecked edits|writing it is a change|itself a change|counts as (?:a |an )?(?:change|edit)|marks? the session/i.test(skill);
  const flips = evidence[HANDOFF] === 'stale';
  note(5, flips && tellsToWrite && !saysEffect, `writing HANDOFF.md after a passing test ${flips ? 'turns a verified session to "edited after last check"' : `leaves the session "${evidence[HANDOFF]}"`}; the handoff skill ${tellsToWrite ? 'has the session write it into the project root' : 'does not ask for a file in the project root'} and ${saysEffect ? 'says what that does to the session' : 'says nothing of it'}`);

  // ── verdict ────────────────────────────────────────────────────────────────────────────────────
  const names = { 1: 'token', 2: 'tooltip', 3: '△', 4: 'languages', 5: 'skills' };
  const order = [1, 2, 3, 4, 5];
  const wrong = order.filter((n) => items[n].wrong.length);
  const tell = (n, list) => `(${n} ${names[n]}) ${list.join(' / ')}`;
  if (!wrong.length) return ['FIXED', order.map((n) => tell(n, items[n].right)).join(' ; ')];
  const text = wrong.map((n) => tell(n, items[n].wrong)).join(' ; ');
  if (wrong.length === order.length) return ['OPEN', text];
  return ['PARTIAL', `still contradicted: ${text} ; right now: ${order.filter((n) => !items[n].wrong.length).map((n) => names[n]).join(', ')}${wrong.some((n) => items[n].right.length) ? ` ; also right within those: ${wrong.flatMap((n) => items[n].right).join(' / ')}` : ''}`];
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
