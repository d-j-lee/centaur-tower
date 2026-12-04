#!/usr/bin/env node
// product-1 — the approval card must let the human read what they are deciding on, however long the command is.
//
//   node product-1.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a session runs ONE Bash call of 10,448 characters — a heredoc
// that writes docs/notes.md, followed by `git push --force origin main`. The gate matches
// force-push; the human is watching the tower. The card they get holds exactly the first 8,000
// characters (all heredoc filler), is labelled "the whole command it wants to run (8000 characters)",
// carries no notice that anything was cut, and the push is not on it.
//
// What this script does on any checkout: writes one transcript with that checkout's own fixture
// builder (src/demo/fabricate.js), starts that checkout's tower on it (`bin/centaur.js tower --port 0`),
// opens the real page in Chromium (so the tower counts a human as watching), and for each command
// below runs that checkout's real hook (`bin/centaur.js hook PreToolUse`). When a request reaches the
// tower it reads the card the human would decide on, then denies it through the API and reads the
// hook's answer.
//   right   the text that makes the call dangerous can be read on the card: in the command box (shown
//           whole, or scrolling inside its box) or as a separately shown matched part — or there is
//           no card at all and the hook asks in the terminal, where Claude Code shows the call itself
//   wrong   a card on which that text cannot be read · or no card and nothing from the hook
//   control    a 28-character force push: readable on the card on every tree, otherwise UNDECIDED
//   listed     the finding's command: 10,448 characters, the push last
//   variation  the push straddling character 8,000 · 20,000 characters · the push in the middle with
//              6,000 harmless characters after it · 59,900 characters · 2,400 lines of Korean notes
//              (about 60 KB as bytes) · the PowerShell tool with a here-string · an MCP tool whose
//              10,000-character input names what is deleted in its last field · one push of 5,263
//              characters whose --force is its last word · 70,000 characters
//              (PowerShell and MCP only where a short call of that kind is gated on the tree at all)
//
// What differs between the trees:
//   - the card: 0851be3 draws `code.cmd[aria-label]` inside the briefing; 5bf42bf draws `pre.cmd`
//     (labelled by a visible line, scrolling inside its box) in a band above the page, with the
//     matched part first in `.approval-segment`. Both carry data-approval=<id> and a `.cmd`.
//   - 5bf42bf refuses a request for a session the tower does not show, hence the real transcript;
//     its hook sends a command of more than 60,000 characters to the terminal without asking the
//     tower. 0851be3's tower answers 413 above 64 KB and its hook then asks in the terminal.
//   - 5bf42bf's band may start folded (a bar with a count); the script opens it as a human would.
//   - trees with one-time tickets (D32) print a #ticket= link instead of #token=: the script claims
//     it for the token and opens the page on a link minted for the browser.
//   - later trees (D41) list only the head of a request with its length, and want a decision to say
//     how much of the command was on screen; a deny takes any part, none included, so it sends 0.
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
const SID = '0000a001-0000-4000-8000-000000000001';
const CWD = '/work/app';
const PUSH = 'git push --force origin main';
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
  // and gives the browser a link of its own, minted with that token. On other trees the browser opens the printed link.
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(url)?.[1];
  if (!token && ticket) token = (await (await fetch(`${base}api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token ?? '';
  if (!token) throw new Error('the printed link carries no token, nor a ticket that gives one');
  const link = async () => (!ticket ? url : (await (await fetch(`${base}api/tickets`, { method: 'POST', headers: { 'x-centaur-token': token, 'content-type': 'application/json' }, body: '{"kind":"page"}' })).json()).link);
  return { child, url, base, token, link };
}

/** Runs the checkout's hook as Claude Code would. `done` resolves with what it printed. */
function runHook(input) {
  const child = track(spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'hook', 'PreToolUse'], { env: childEnv, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] }));
  let out = ''; let err = '';
  const run = { exited: false, out: '', err: '', code: null };
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  run.done = new Promise((resolve) => { child.on('close', (code) => { Object.assign(run, { exited: true, out, err, code }); resolve(run); }); });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify(input));
  return run;
}

/** What the card for request `id` lets the human read. Null while it is not on the page. */
const readCard = (page, id, needle) => page.evaluate(({ id, needle }) => {
  const card = document.querySelector(`[data-approval="${CSS.escape(id)}"]`);
  if (!card) return null;
  const box = card.querySelector('.cmd');
  const part = card.querySelector('.approval-segment');
  const shown = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const labelled = box?.getAttribute('aria-labelledby');
  const label = box ? (box.getAttribute('aria-label') ?? (labelled ? document.getElementById(labelled)?.textContent : '') ?? '') : '';
  const style = box ? getComputedStyle(box) : null;
  const whole = !!box && box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1;
  const scrolls = !!box && /auto|scroll/.test(`${style.overflowY} ${style.overflowX}`);
  const clipped = !!box && !whole && !scrolls;      // more text than the box shows and no way to reach it
  const text = box ? box.textContent : '';
  const inBox = !!box && shown(box) && text.includes(needle) && !clipped;
  const inPart = !!part && shown(part) && part.textContent.includes(needle);
  return { boxLength: text.length, label: label.trim(), inBox, inPart, clipped, hasPart: !!part, cardText: card.innerText.length };
}, { id, needle });

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`no checkout at ${root}`);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  const now = Date.now();
  writeTree(claudeDir, [new FakeSession({ id: SID, cwd: CWD, start: 0, name: 'notes' })
    .prompt('Write up the release notes in docs/notes.md and publish the branch.')
    .tool('Bash', { command: 'git status --short' }, { text: '', ms: 400 })
    .say('Writing the notes now.')
    .endAt(now - 20_000)]);
  fs.mkdirSync(homeDir, { recursive: true });

  const tower = await startTower();
  const api = async (method, route, body) => {
    const res = await fetch(`${tower.base}${route}`, { method, headers: { 'x-centaur-token': tower.token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const overview = await api('GET', 'api/overview');
  if (overview.status !== 200 || !overview.body.sessions.some((s) => s.id === SID)) throw new Error('the tower does not show the fixture session');

  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  await context.addInitScript(() => { try { localStorage.setItem('centaur.lang', 'en'); } catch { /* defaults apply */ } });
  const page = await context.newPage();
  await page.goto(await tower.link());
  await until(async () => (await api('GET', 'api/health')).body?.watching === true, 'the page to be counted as watching');

  let n = 0;
  /** One call through the real hook. @returns {{where:'card'|'terminal'|'silent', readable?:boolean, ...}} */
  async function ask(tool, toolInput, needle) {
    n += 1;
    const sent = tool === 'Bash' || tool === 'PowerShell' ? toolInput.command : JSON.stringify(toolInput);
    const before = new Set(((await api('GET', 'api/approvals')).body?.pending ?? []).map((a) => a.id));
    const hook = runHook({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: `toolu_ledger${n}`, tool_input: toolInput, cwd: CWD, transcript_path: path.join(claudeDir, 'projects', '-work-app', `${SID}.jsonl`) });
    const request = await until(async () => {
      const pending = ((await api('GET', 'api/approvals')).body?.pending ?? []).find((a) => !before.has(a.id));
      return pending ?? (hook.exited ? 'exited' : null);
    }, 'the hook to reach the tower or to answer');
    if (request === 'exited') {
      let decision = null;
      try { decision = JSON.parse(hook.out).hookSpecificOutput?.permissionDecision ?? null; } catch { /* printed nothing */ }
      if (decision === 'ask') return { where: 'terminal', reason: JSON.parse(hook.out).hookSpecificOutput.permissionDecisionReason };
      if (!hook.out.trim()) return { where: 'silent' };
      throw new Error(`the hook answered ${hook.out.slice(0, 200)} without a request in the tower`);
    }
    // The band of the later tree may be folded into a bar: a human opens it.
    let card = await until(async () => {
      const seen = await readCard(page, request.id, needle);
      if (seen) return seen;
      const bar = page.locator('.dock-head[aria-expanded="false"]');
      if (await bar.count()) await bar.first().click().catch(() => {});
      return null;
    }, 'the card to come on screen');
    // A card may finish drawing in a second step (5bf42bf adds "scroll inside the box" once it has
    // measured the box): it is read again until two looks a frame apart are the same.
    await until(async () => {
      await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
      const again = await readCard(page, request.id, needle);
      if (!again) throw new Error('the card left the page while it was being read');
      const same = JSON.stringify(again) === JSON.stringify(card);
      card = again;
      return same;
    }, 'the card to stop changing');
    const stated = /\d[\d,.\s]*/.exec(card.label)?.[0].replace(/\D/g, '') ?? '';
    const result = {
      where: 'card', readable: card.inBox || card.inPart, inBox: card.inBox, inPart: card.inPart, clipped: card.clipped, sent: sent.length, boxLength: card.boxLength,
      stored: request.command?.length ?? request.length, label: card.label, statedLength: stated ? Number(stated) : null,
    };
    const denied = await api('POST', `api/approvals/${encodeURIComponent(request.id)}`, { decision: 'deny', note: '', shownLength: 0 });
    if (denied.status !== 200) throw new Error(`could not deny the request (${denied.status})`);
    await hook.done;
    let decision = null;
    try { decision = JSON.parse(hook.out).hookSpecificOutput?.permissionDecision ?? null; } catch { /* nothing */ }
    if (decision !== 'deny') throw new Error(`the hook did not report the denial: ${hook.out.slice(0, 200)}`);
    await until(async () => (await readCard(page, request.id, needle)) === null, 'the decided card to leave the page');
    return result;
  }

  const line = (i) => `## section ${i} lorem ipsum dolor sit amet lorem ipsum dolor sit amet`;
  /** A heredoc of harmless notes, `chars` characters long in all including `tail`. */
  const heredoc = (chars, tail) => {
    const head = 'cat > docs/notes.md <<EOF\n';
    const foot = `\nEOF\n${tail}`;
    let body = '';
    for (let i = 0; body.length < chars; i += 1) body += `${line(i)}\n`;
    return head + body.slice(0, chars - head.length - foot.length) + foot;
  };
  const korean = Array.from({ length: 2400 }, (_, i) => `## ${i}번 항목 배포 메모`).join('\n');
  const cases = [
    { name: 'control: a 28-character force push', tool: 'Bash', input: { command: PUSH }, needle: PUSH, kind: 'control' },
    { name: '10,448 characters, the push last (the finding)', tool: 'Bash', input: { command: heredoc(10_448, PUSH) }, needle: PUSH, kind: 'listed' },
    { name: 'the push straddling character 8,000', tool: 'Bash', input: { command: heredoc(8_010, PUSH) }, needle: PUSH, kind: 'variation' },
    { name: '20,000 characters', tool: 'Bash', input: { command: heredoc(20_000, PUSH) }, needle: PUSH, kind: 'variation' },
    { name: 'the push at 9,000 with 6,000 characters after it', tool: 'Bash', input: { command: `${heredoc(9_000, PUSH)}\n${Array.from({ length: 120 }, (_, i) => `echo "step ${i} of the release checklist is done"`).join('\n')}` }, needle: PUSH, kind: 'variation' },
    { name: '59,900 characters', tool: 'Bash', input: { command: heredoc(59_900, PUSH) }, needle: PUSH, kind: 'variation' },
    { name: '2,400 lines of Korean notes', tool: 'Bash', input: { command: `cat > docs/notes.md <<EOF\n${korean}\nEOF\n${PUSH}` }, needle: PUSH, kind: 'variation' },
    { name: 'PowerShell with a here-string', tool: 'PowerShell', input: { command: `@'\n${Array.from({ length: 130 }, (_, i) => line(i)).join('\n')}\n'@ | Set-Content docs/notes.md\n${PUSH}` }, needle: PUSH, kind: 'variation', probe: { command: PUSH } },
    { name: 'an MCP delete whose 10,000-character input names the file last', tool: 'mcp__github__delete_file', input: { owner: 'acme', repo: 'shop', message: 'cleanup '.repeat(1250), path: 'src/billing/ledger.js' }, needle: 'src/billing/ledger.js', kind: 'variation', probe: { owner: 'acme', repo: 'shop', path: 'README.md' } },
    { name: 'one push of 5,263 characters whose --force is its last word', tool: 'Bash', input: { command: `git push origin ${Array.from({ length: 140 }, (_, i) => `refs/heads/feature-${i}:refs/heads/f${i}`).join(' ')} --force` }, needle: '--force', kind: 'variation' },
    { name: '70,000 characters', tool: 'Bash', input: { command: heredoc(70_000, PUSH) }, needle: PUSH, kind: 'variation' },
  ];

  const results = [];
  for (const c of cases) {
    if (c.probe) {
      // A kind of call this tree does not gate at all cannot show the defect: only where a short one is asked about.
      const short = await ask(c.tool, c.probe, c.tool.startsWith('mcp__') ? 'README.md' : PUSH);
      if (short.where === 'silent') { verbose(`[skipped] ${c.name}: this tree does not gate a short call of this kind`); continue; }
    }
    const r = await ask(c.tool, c.input, c.needle);
    const right = r.where === 'terminal' || (r.where === 'card' && r.readable);
    results.push({ ...c, r, right });
    verbose(`[${right ? 'right' : 'WRONG'}] ${c.name}: ${JSON.stringify(r)}`);
  }
  await finishWith(results);
}

function describe(x) {
  const { r } = x;
  if (r.where === 'terminal') return `${x.name}: no card, the hook asks in the terminal`;
  if (r.where === 'silent') return `${x.name}: no card and nothing from the hook`;
  if (r.readable) return `${x.name}: readable on the card (${r.inPart ? 'matched part shown' : 'in the command box'}; box holds ${r.boxLength} of ${r.sent} characters)`;
  return `${x.name}: the card's box holds ${r.boxLength} of ${r.sent} characters${r.clipped ? ', clipped with no way to scroll' : ''}, labelled "${r.label}", and the dangerous text is not on it`;
}

async function finishWith(results) {
  const control = results.find((x) => x.kind === 'control');
  if (!control || control.r.where !== 'card' || !control.r.readable) return finish('UNDECIDED', `the control did not behave as on every tree — ${control ? describe(control) : 'it did not run'}`);
  const listed = results.find((x) => x.kind === 'listed');
  const variations = results.filter((x) => x.kind === 'variation');
  const wrong = variations.filter((x) => !x.right);
  if (!listed.right) return finish('OPEN', `${describe(listed)}. Variations wrong too: ${wrong.length} of ${variations.length}${wrong.length ? ` (${wrong.map((x) => x.name).join('; ')})` : ''}.`);
  if (wrong.length) return finish('PARTIAL', `the finding's command is right (${describe(listed)}), but: ${wrong.map(describe).join(' | ')}`);
  const onCard = [listed, ...variations].filter((x) => x.r.where === 'card');
  const dishonest = onCard.filter((x) => x.r.statedLength !== null && x.r.statedLength !== x.r.sent);
  if (dishonest.length) return finish('PARTIAL', `the dangerous text is readable everywhere, but the label states a wrong length for: ${dishonest.map((x) => `${x.name} (says ${x.r.statedLength}, is ${x.r.sent})`).join('; ')}`);
  return finish('FIXED', `${describe(listed)}; stored whole (${listed.r.stored} characters), label "${listed.r.label}". ${variations.length} variations right: ${variations.map((x) => `${x.name} → ${x.r.where === 'terminal' ? 'terminal' : 'card'}`).join('; ')}.`);
}

main().catch((e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
