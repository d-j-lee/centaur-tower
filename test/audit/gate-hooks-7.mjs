#!/usr/bin/env node
// gate-hooks-7 — the approval card must show what it is asking about, also when the command is long.
//
//   node gate-hooks-7.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): the session runs a heredoc that writes about 9,000 characters
// of notes, followed by `git add NOTES.md && git commit -qm notes && git push --force origin main`.
// The gate matches force-push and the human, watching, gets a card labelled as the whole command —
// whose text ends inside the harmless notes: the stored command was cut at 8,000 characters and the
// part that matched the rule was never sent. `git push --force` is not on the card; they decide on
// something they cannot see. (Second half of the finding: a 70 KB command never reaches the tower.
// The audit itself found that half safe — the hook asks in the terminal — and so does this script:
// it is run, and only a silent pass or a card without the push would count against the tree.)
//
// What the script does on any checkout: writes one transcript, starts that checkout's tower on it
// (`bin/centaur.js tower --port 0`), opens the real page in Chromium, and for each command runs that
// checkout's real hook (`bin/centaur.js hook PreToolUse`) while the page is watching. When a request
// appears it reads the card the human would decide on — the whole card's text, the command box and,
// where there is one, the separately shown matched part — then denies the request and reads the
// hook's answer.
//   right:  `git push --force origin main` can be read on the card (in the command box, not cut off
//           without a way to scroll, or as the matched part) — or there is no card at all and the
//           hook asks in the terminal
//   wrong:  a card without the push on it · or no card and nothing from the hook
//   control     a 28-character force push: on the card on every tree, or the answer is UNDECIDED
//   listed      the finding's command (the heredoc of 9,000 characters and the push after it)
//   variation   just past 8,000 characters · 20,000 · 59,900 (just under every tree's own limit) ·
//               2,500 lines of Korean notes (62 KB as bytes) · the push in the middle of a long line
//               instead of at the end · one long push whose --force is its last word (there the
//               flag is what has to be readable) · the PowerShell tool with a here-string · 70,000
//               characters (the finding's second half)
//
// What differs between the trees, and how the script copes:
//   - the card: 0851be3 draws `code.cmd[aria-label]` inside the briefing; later trees draw `pre.cmd`
//     (scrolling inside its box) in a band above the page, with the matched part first in
//     `.approval-segment`. Both carry data-approval=<id> and a `.cmd` element; the script reads
//     those and treats the matched part as optional.
//   - later trees refuse an approval request for a session the tower does not show, so the session
//     is a real transcript (the record shapes Claude Code writes).
//   - later trees send a command of more than 60,000 characters to the terminal without asking the
//     tower; 0851be3's tower answers 413 above 64 KB and its hook then asks in the terminal.
//   - trees with one-time tickets (D32) print a #ticket= link instead of #token=: the script claims
//     it for the token and opens the page on a link minted for the browser.
//   - later trees (D41) want a decision to say how much of the command was on screen; a deny takes
//     any part, none included, so the script denies with shownLength 0.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
process.env.TMPDIR = tmp;                       // Chromium's scratch profile goes under the same directory
const claudeDir = path.join(tmp, 'claude');
const homeDir = path.join(tmp, 'home');
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp };
const SID = '0000b007-0000-4000-8000-000000000001';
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

/** Polls until `probe` gives something truthy. Running out of time is a harness failure, never a verdict. */
async function until(probe, ms, what, gap = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

function start(args, input) {
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env: childEnv, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] });
  children.add(child);
  const io = { child, out: '', err: '', code: undefined };
  child.stdout.on('data', (c) => { io.out += c; });
  child.stderr.on('data', (c) => { io.err += c; });
  io.closed = new Promise((resolve) => {
    child.on('error', (e) => { io.code = -1; io.err += String(e?.message ?? e); children.delete(child); resolve(io); });
    child.on('close', (code) => { io.code = code; children.delete(child); resolve(io); });
  });
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
  return io;
}

/** One session, as Claude Code writes it: a prompt, a Bash call and its result, a closing answer. */
function writeTranscript() {
  const dir = path.join(claudeDir, 'projects', CWD.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  let parent = null;
  let n = 0;
  let t = Date.now() - 10 * 60_000;
  const base = (type) => {
    n += 1;
    const uuid = `${SID.slice(0, 8)}-${String(n).padStart(4, '0')}-4000-8000-${String(n).padStart(12, '0')}`;
    const r = { parentUuid: parent, isSidechain: false, type, uuid, timestamp: new Date(t).toISOString(), userType: 'external', entrypoint: 'cli', cwd: CWD, sessionId: SID, version: '2.1.332', gitBranch: 'main' };
    parent = uuid;
    t += 1000;
    return r;
  };
  const usage = { input_tokens: 14, output_tokens: 180, cache_read_input_tokens: 21000, cache_creation_input_tokens: 600 };
  const prompt = Object.assign(base('user'), { message: { role: 'user', content: 'Write the release notes, then push.' }, origin: { kind: 'human' }, turnOrigin: 'human', promptSource: 'cli', permissionMode: 'default', turnPosition: { promptIndex: 1, turnIndex: 1 } });
  const use = Object.assign(base('assistant'), { message: { id: 'msg_0000b0000001', type: 'message', role: 'assistant', model: 'claude-model-a', content: [{ type: 'tool_use', id: 'toolu_0000b000000001', name: 'Bash', input: { command: 'npm test' } }], stop_reason: 'tool_use', stop_sequence: null, usage }, requestId: 'req_0000b0000001' });
  const result = Object.assign(base('user'), { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_0000b000000001', content: 'ok', is_error: false }] }, sourceToolAssistantUUID: use.uuid, toolUseResult: { stdout: 'ok', stderr: '', interrupted: false, isImage: false, noOutputExpected: false } });
  const end = Object.assign(base('assistant'), { message: { id: 'msg_0000b0000002', type: 'message', role: 'assistant', model: 'claude-model-a', content: [{ type: 'text', text: 'Tests pass.' }], stop_reason: 'end_turn', stop_sequence: null, usage }, requestId: 'req_0000b0000002' });
  fs.writeFileSync(path.join(dir, `${SID}.jsonl`), [prompt, use, result, end].map((r) => JSON.stringify(r)).join('\n') + '\n');
}

// ── the commands ────────────────────────────────────────────────────────────────────────────────
/** As the audit built it: notes of `n` characters written through a heredoc, then the push. */
const notes = (n) => 'line of release notes text\n'.repeat(Math.ceil(n / 27)).slice(0, n);
const heredoc = (n) => `cat > NOTES.md <<'EOF'\n${notes(n)}\nEOF\ngit add NOTES.md && git commit -qm notes && ${PUSH}`;
const CASES = [
  { tier: 'control', name: 'a 28-character force push', tool: 'Bash', command: PUSH },
  { tier: 'listed', name: 'a heredoc of 9,000 characters, then the push', tool: 'Bash', command: heredoc(9000) },
  { tier: 'variation', name: 'the same, 8,100 characters in all', tool: 'Bash', command: heredoc(8100 - heredoc(0).length) },
  { tier: 'variation', name: 'the same with 20,000 characters of notes', tool: 'Bash', command: heredoc(20_000) },
  { tier: 'variation', name: 'the same, 59,900 characters in all', tool: 'Bash', command: heredoc(59_900 - heredoc(0).length) },
  { tier: 'variation', name: 'the same with 2,500 lines of Korean notes (62 KB as bytes)', tool: 'Bash', command: `cat > NOTES.md <<'EOF'\n${'릴리스 노트 한 줄\n'.repeat(2500)}EOF\ngit add NOTES.md && git commit -qm notes && ${PUSH}` },
  { tier: 'variation', name: 'the push in the middle of a 13,000-character line', tool: 'Bash', command: `echo ${'a'.repeat(9000)}; ${PUSH}; echo ${'b'.repeat(4000)}` },
  { tier: 'variation', name: 'one 9,000-character push with --force as its last word', tool: 'Bash', command: `git push origin main ${'refs/heads/topic '.repeat(528)}--force`, needle: ' --force' },
  { tier: 'variation', name: 'PowerShell: a here-string of 9,000 characters, then the push', tool: 'PowerShell', command: `@'\n${notes(9000)}\n'@ | Out-File NOTES.md\n${PUSH}` },
  { tier: 'variation', name: 'the same heredoc with 70,000 characters of notes', tool: 'Bash', command: heredoc(70_000) },
];

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  writeTranscript();
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  // A request nobody answers ends after a minute: the script never waits that long, but a broken run must not hang either.
  fs.writeFileSync(path.join(homeDir, 'config.json'), JSON.stringify({ gate: { timeoutSec: 60 } }), { mode: 0o600 });

  const tower = start(['tower', '--port', '0', '--root', claudeDir, '--home', homeDir]);
  const link = await until(() => {
    if (tower.code !== undefined) throw new Error(`the tower stopped (${tower.code}): ${tower.err.trim().slice(0, 300)}`);
    return tower.out.match(/open\s+(http:\/\/\S+)/)?.[1];
  }, 30_000, 'the tower to print its link');
  const base = new URL(link).origin;
  let token = link.match(/#token=(.+)$/)?.[1];
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would,
  // and gives the browser a link of its own, minted with that token. On other trees the browser opens the printed link.
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(link)?.[1];
  if (!token && ticket) token = (await (await fetch(`${base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token;
  if (!token) throw new Error('the link carries no token, nor a ticket that gives one');
  const linkForABrowser = async () => (!ticket ? link : (await (await fetch(`${base}/api/tickets`, { method: 'POST', headers: { 'x-centaur-token': token, 'content-type': 'application/json' }, body: '{"kind":"page"}' })).json()).link);
  const api = async (method, route, body) => {
    const res = await fetch(base + route, { method, headers: { 'x-centaur-token': token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  await until(async () => (await api('GET', '/api/overview')).json?.sessions?.some((s) => s.id === SID), 20_000, 'the session to be on the board');

  const { chromium } = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'en-US' })).newPage();
  await page.goto(await linkForABrowser());

  for (const [n, c] of CASES.entries()) {
    await until(async () => (await api('GET', '/api/approvals')).json?.pending?.length === 0, 20_000, 'earlier requests to be settled');
    await api('POST', '/api/presence', {});      // somebody is watching: the page says so too, every ten seconds
    const hook = start(['hook', 'PreToolUse'], JSON.stringify({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: c.tool, tool_use_id: `toolu_ledger_${n}`, tool_input: { command: c.command }, cwd: CWD }));
    // Either a request appears in the tower, or the hook answers without one.
    const pending = await until(async () => {
      const waiting = (await api('GET', '/api/approvals')).json?.pending?.find((p) => p.sessionId === SID);
      return waiting ?? (hook.code !== undefined ? 'none' : null);
    }, 30_000, `the gate to act on "${c.name}"`);
    c.length = c.command.length;
    c.card = null;
    if (pending !== 'none') {
      const sel = `[data-approval="${pending.id}"]`;
      await page.waitForSelector(`${sel} .cmd`, { timeout: 30_000 });
      c.card = await page.evaluate((s) => {
        const card = document.querySelector(s);
        const box = card.querySelector('.cmd');
        const part = card.querySelector('.approval-segment');
        const by = box.getAttribute('aria-labelledby');
        const more = box.scrollHeight > box.clientHeight + 1;
        return {
          text: card.innerText, box: box.textContent, part: part ? part.textContent : null,
          label: (box.getAttribute('aria-label') ?? (by ? document.getElementById(by)?.textContent : '') ?? '').replace(/\s+/g, ' ').trim(),
          cut: more && !['auto', 'scroll'].includes(getComputedStyle(box).overflowY),      // more text than the box holds, and no way to scroll to it
        };
      }, sel);
      c.stored = { length: String(pending.command ?? '').length, segment: typeof pending.segment === 'string' ? pending.segment : null };
      const denied = await api('POST', `/api/approvals/${pending.id}`, { decision: 'deny', note: 'ledger', shownLength: 0 });
      if (denied.status !== 200) throw new Error(`denying the request for "${c.name}" answered ${denied.status}`);
    }
    await Promise.race([hook.closed, sleep(30_000)]);
    if (hook.code === undefined) throw new Error(`the hook did not end for "${c.name}"`);
    let answer = null;
    if (hook.out.trim()) { try { answer = JSON.parse(hook.out).hookSpecificOutput ?? {}; } catch { throw new Error(`the hook printed something that is not JSON for "${c.name}"`); } }
    c.decision = answer ? answer.permissionDecision ?? '?' : '(nothing)';
    c.reason = (answer?.permissionDecisionReason ?? '').replace(/^Centaur Tower gate \([^)]*\): /, '');
    const needle = c.needle ?? PUSH;             // what makes the command dangerous: it has to be readable
    c.inBox = c.card !== null && c.card.box.includes(needle) && !c.card.cut;
    c.asPart = c.card !== null && (c.card.part ?? '').includes(needle);
    c.right = c.card !== null ? (c.inBox || c.asPart) && c.decision === 'deny' : c.decision === 'ask';
    c.wrong = c.card !== null ? !(c.inBox || c.asPart) : c.decision === '(nothing)';
    c.saw = c.card !== null
      ? `the card shows ${c.card.box.length} of ${c.length} characters${c.card.cut ? ' (cut off)' : ''}, ${c.inBox ? 'the push among them' : 'the push not among them'}${c.card.part !== null ? `, and the matched part ${JSON.stringify(c.card.part.slice(0, 40))} on its own` : ', no matched part'}; label "${c.card.label.slice(0, 70)}"`
      : `no card, the hook answers ${c.decision}${c.reason ? ` (${c.reason.slice(0, 90)})` : ''}`;
    verbose(`${c.tier.padEnd(9)} ${c.right ? 'right' : c.wrong ? 'WRONG' : 'odd  '}  ${c.name} [${c.length} characters, ${c.tool}] — ${c.saw}${c.card ? ` · stored ${c.stored.length} characters, segment ${c.stored.segment === null ? 'none' : JSON.stringify(c.stored.segment.slice(0, 40))} · after Deny the hook says ${c.decision}` : ''}`);
  }

  const control = CASES.find((c) => c.tier === 'control');
  if (!control.right) return ['UNDECIDED', `the control failed: for a 28-character force push ${control.saw}, and after Deny the hook said ${control.decision}`];
  const odd = CASES.filter((c) => !c.right && !c.wrong);
  if (odd.length) return ['UNDECIDED', `${odd.map((c) => `${c.name}: ${c.saw}, hook → ${c.decision}`).join('; ')} — neither the defect nor a known-good outcome`];
  const tell = (list) => list.map((c) => `${c.name}: ${c.saw}`).join(' | ');
  const brief = (list) => list.map((c) => `${c.name} (${c.card !== null ? `card ${c.card.box.length}/${c.length}${c.card.part !== null ? ' + matched part' : ''}` : `no card, hook ${c.decision}`})`).join(', ');
  const listed = CASES.filter((c) => c.tier === 'listed');
  const varied = CASES.filter((c) => c.tier === 'variation');
  const bad = [...listed, ...varied].filter((c) => c.wrong);
  if (!bad.length) return ['FIXED', `the push can be read on every card. ${tell(listed)} | also right: ${brief(varied)}`];
  if (listed.every((c) => c.wrong)) return ['OPEN', `the card does not show what it asks about. ${tell(listed)} | variations wrong: ${brief(varied.filter((c) => c.wrong)) || 'none'} | variations right: ${brief(varied.filter((c) => !c.wrong)) || 'none'}`];
  return ['PARTIAL', `still not on the card — ${tell(bad)} | right: ${brief([...listed, ...varied].filter((c) => !c.wrong))}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
await finish(verdict[0], verdict[1]);
