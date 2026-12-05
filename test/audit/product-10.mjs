#!/usr/bin/env node
// product-10 — one-line summaries must show identifiers as the session wrote them.
//
//   node product-10.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a session reports
//   "Fixed `user_id` handling in auth_service.py and __init__.py; NODE_ENV and MAX_RETRY_COUNT are unchanged."
// and the strip, the status line and the briefing show
//   "Fixed userid handling in authservice.py and init.py; NODEENV and MAXRETRYCOUNT are unchanged."
// because the one-line summary removed every "_", "*" and "`" wherever it stood. The shipped demo
// shows the same thing (test_rerun_is_idempotent, events(created_at, account_id)).
//
// What the script does on any checkout, in three layers:
//   1. calls that checkout's own headline()/excerpt() (src/core/text.js) with the audit's lines and
//      close variations of them;
//   2. writes a transcript with those lines as first prompt, narration and final report (with the
//      checkout's own src/demo/fabricate.js), starts that checkout's tower (`bin/centaur.js tower`)
//      on it and reads what the board is drawn from — GET /api/overview (title, attention text,
//      last words, intent, north-star line) and GET /api/sessions/<id> (phase titles);
//   3. starts that checkout's demo (`bin/centaur.js demo`) and looks for the two squeezed
//      identifiers the audit saw there.
//   wrong:  a summary line in which an identifier, a glob or a lone "*" lost its punctuation
//   right:  markdown decoration (**bold**, _em_, `code`) is gone and everything else is as written
//
// Control (must hold on both trees, else UNDECIDED): "**Done.** The _important_ part is `x`" becomes
// "Done. The important part is x" — a summary that stopped removing decoration altogether would
// otherwise read as fixed.
//
// Not counted, only reported with LEDGER_VERBOSE=1: text that is identifier-like AND a complete
// markdown span (`_DEBUG_`, `*_id*`). Markdown itself reads those as emphasis, so there is no
// "as written" to hold a summary to.
//
// What differs between the trees: nothing in the interfaces this script uses (headline, excerpt,
// FakeSession/writeTree, the CLI's start-up lines, /api/overview, /api/sessions/<id>), except that
// trees with one-time tickets (D32) print a #ticket= link instead of #token=, which the script claims
// for the token.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();

async function until(probe, ms, what, gap = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(gap);
  }
}

/** Starts `bin/centaur.js <args>` of the checkout and waits for its start-up lines. */
async function startCli(args) {
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, TMPDIR: tmp, CENTAUR_HOME: path.join(tmp, 'unused-home'), CLAUDE_CONFIG_DIR: path.join(tmp, 'unused-claude') };
  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env, cwd: tmp });
  children.add(child);
  let out = ''; let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  let exited = null;
  child.on('exit', (code) => { exited = code; children.delete(child); });
  await until(() => {
    if (exited !== null) throw new Error(`centaur ${args[0]} exited with ${exited}: ${err.trim().slice(0, 300)}`);
    return /open\s+\S+/.test(out) && /found\s+\d+/.test(out);
  }, 30_000, `centaur ${args[0]} to start`);
  const url = /open\s+(\S+)/.exec(out)[1];
  const base = url.split('#')[0].replace(/\/$/, '');
  let token = url.includes('#token=') ? url.split('#token=')[1] : '';
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(url)?.[1];
  if (!token && ticket) token = (await (await fetch(`${base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token ?? '';
  const get = async (p) => {
    const res = await fetch(`${base}${p}`, { headers: { 'x-centaur-token': token } });
    if (!res.ok) throw new Error(`GET ${p} answered ${res.status}`);
    return res.json();
  };
  return { child, get };
}

const stopChild = (child) => new Promise((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
  const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
  child.once('exit', () => { clearTimeout(hard); resolve(); });
  try { child.kill('SIGTERM'); } catch { clearTimeout(hard); resolve(); }
});

async function cleanup() {
  await Promise.all([...children].map(stopChild));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

// ── the lines ────────────────────────────────────────────────────────────────────────────────────
// `plain` is the line with markdown decoration removed and nothing else touched.
// audit: true → an input the audit itself ran.
const REPORT = 'Fixed `user_id` handling in auth_service.py and __init__.py; NODE_ENV and MAX_RETRY_COUNT are unchanged.';
const LINES = [
  { audit: true, text: REPORT, plain: 'Fixed user_id handling in auth_service.py and __init__.py; NODE_ENV and MAX_RETRY_COUNT are unchanged.' },
  { audit: true, text: 'Set NODE_ENV=production and MAX_RETRY_COUNT=3', plain: 'Set NODE_ENV=production and MAX_RETRY_COUNT=3' },
  { audit: true, text: 'glob src/**/*.test.js now matches', plain: 'glob src/**/*.test.js now matches' },
  { audit: true, text: 'Changed SELECT * FROM users to list columns', plain: 'Changed SELECT * FROM users to list columns' },
  { audit: true, text: '테스트(test_rerun_is_idempotent)를 추가했습니다', plain: '테스트(test_rerun_is_idempotent)를 추가했습니다' },
  { audit: true, text: 'events(created_at, account_id) 복합 인덱스를 제안합니다', plain: 'events(created_at, account_id) 복합 인덱스를 제안합니다' },
  // close variations: the same kinds of text in other positions and shapes
  { text: '__init__.py was missing from the package', plain: '__init__.py was missing from the package' },
  { text: 'Added __repr__ and __eq__ to the model', plain: 'Added __repr__ and __eq__ to the model' },
  { text: 'Moved the tests to __tests__/unit and __mocks__', plain: 'Moved the tests to __tests__/unit and __mocks__' },
  { text: 'The _private_method() helper is gone', plain: 'The _private_method() helper is gone' },
  { text: 'Renamed _id and _rev to id and rev', plain: 'Renamed _id and _rev to id and rev' },
  { text: 'f(*args, **kwargs) is forwarded unchanged', plain: 'f(*args, **kwargs) is forwarded unchanged' },
  { text: 'SELECT *, count(*) FROM orders GROUP BY user_id', plain: 'SELECT *, count(*) FROM orders GROUP BY user_id' },
  { text: 'Matched *_test.py and *_spec.py under tests/', plain: 'Matched *_test.py and *_spec.py under tests/' },
  { text: 'Removed the `rm -rf build/*` step from `make clean`', plain: 'Removed the rm -rf build/* step from make clean' },
  { text: '- Ran `npm test` on src/**/*.spec.ts: all green', plain: 'Ran npm test on src/**/*.spec.ts: all green' },
  { text: '## Summary of `user_service` changes', plain: 'Summary of user_service changes' },
  { text: '1. Updated **`MAX_RETRY_COUNT`** in config_loader.py', plain: 'Updated MAX_RETRY_COUNT in config_loader.py' },
  { text: '**결제 흐름**을 고쳤습니다: order_items 테이블', plain: '결제 흐름을 고쳤습니다: order_items 테이블' },
  { text: 'if __name__ == "__main__": guard added to run_job.py', plain: 'if __name__ == "__main__": guard added to run_job.py' },
  { text: 'a *= 2 and b *= 3 were swapped', plain: 'a *= 2 and b *= 3 were swapped' },
  { text: 'char *p, *q; were never freed in free_list()', plain: 'char *p, *q; were never freed in free_list()' },
  { text: '[__init__.py](src/pkg/__init__.py) now exports load_config', plain: '__init__.py now exports load_config' },
  { text: '*Fixed* the `created_at` column; _all_ tests pass', plain: 'Fixed the created_at column; all tests pass' },
  { text: 'Replaced 2 * (a_b + c_d) * 3 with total_sum', plain: 'Replaced 2 * (a_b + c_d) * 3 with total_sum' },
  { text: 'Changed snake_case_name -> camelCaseName in my_module/__init__.py', plain: 'Changed snake_case_name -> camelCaseName in my_module/__init__.py' },
  { text: '**Root cause:** `parse_args()` dropped *.cfg files', plain: 'Root cause: parse_args() dropped *.cfg files' },
  { text: 'C:\\Users\\kim\\*\\AppData and D:\\my_dir\\__pycache__', plain: 'C:\\Users\\kim\\*\\AppData and D:\\my_dir\\__pycache__' },
];
const CONTROL = { text: '**Done.** The _important_ part is `x`', plain: 'Done. The important part is x' };
// Identifier-like and a whole markdown span at once: reported, not counted.
// The last one is a different rule of the same function (a markdown link is replaced by its text),
// which reads an indexed call as a link — the same on 0851be3, and not what this finding is about.
const AMBIGUOUS = ['Set __DEV__ to false and _DEBUG_ to 0', 'the pattern *_id* matches user_id', 'handlers[name](event) is now called once'];

// The transcript: every summary the board draws comes from one of these four places.
const SID = 'e0000010-bbbb-4000-8000-000000000010';
const PROMPT = 'Fix `user_id` handling in auth_service.py and __init__.py, keep MAX_RETRY_COUNT';
const NARRATION = 'Looking at test_rerun_is_idempotent and events(created_at, account_id) in src/**/*.test.js first.';
const TOKENS = {
  prompt: ['user_id', 'auth_service.py', '__init__.py', 'MAX_RETRY_COUNT'],
  narration: ['test_rerun_is_idempotent', 'created_at', 'account_id', 'src/**/*.test.js'],
  report: ['user_id', 'auth_service.py', '__init__.py', 'NODE_ENV', 'MAX_RETRY_COUNT'],
};
const missing = (line, tokens) => tokens.filter((tok) => !String(line ?? '').includes(tok));

async function main() {
  const failures = [];                 // { layer, audit, what }
  const fail = (layer, audit, what) => { failures.push({ layer, audit, what }); verbose(`  WRONG [${layer}] ${what}`); };

  // ── 1. the checkout's own summary functions ────────────────────────────────────────────────────
  const text = await import(pathToFileURL(path.join(root, 'src', 'core', 'text.js')).href);
  if (typeof text.headline !== 'function' || typeof text.excerpt !== 'function') throw new Error('src/core/text.js has no headline()/excerpt()');
  for (const fn of ['headline', 'excerpt']) {
    const got = text[fn](CONTROL.text, 400);
    if (got !== CONTROL.plain) return ['UNDECIDED', `control failed: ${fn}(${JSON.stringify(CONTROL.text)}) gave ${JSON.stringify(got)}, expected ${JSON.stringify(CONTROL.plain)} on every tree`];
  }
  let direct = 0;
  for (const c of LINES) {
    for (const fn of ['headline', 'excerpt']) {
      const got = text[fn](c.text, 400);
      direct += 1;
      verbose(`${fn}: ${JSON.stringify(c.text)} -> ${JSON.stringify(got)}`);
      if (got !== c.plain) fail('function', !!c.audit, `${fn}(${JSON.stringify(c.text)}) -> ${JSON.stringify(got)}`);
    }
  }
  for (const s of AMBIGUOUS) verbose(`(not counted) headline: ${JSON.stringify(s)} -> ${JSON.stringify(text.headline(s, 400))}`);

  // ── 2. what the board is drawn from ────────────────────────────────────────────────────────────
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src', 'demo', 'fabricate.js')).href);
  const claude = path.join(tmp, 'claude');
  const now = Date.now();
  writeTree(claude, [
    new FakeSession({ id: SID, cwd: '/work/shop-api', start: 0 })
      .prompt(PROMPT)
      .say(NARRATION)
      .tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 1000 })
      .end(REPORT)
      .endAt(now - 6 * 60_000),
  ]);
  const tower = await startCli(['tower', '--port', '0', '--root', claude, '--home', path.join(tmp, 'home')]);
  const overview = await tower.get('/api/overview');
  const row = (overview.sessions ?? []).find((s) => s.id === SID);
  if (!row) throw new Error('the fixture session is not on the board');
  const detail = await tower.get(`/api/sessions/${SID}`);
  const phaseTitles = (detail.story?.turns ?? []).flatMap((turn) => (turn.phases ?? []).map((p) => p.title)).filter((x) => typeof x === 'string');
  const narrated = phaseTitles.find((title) => /^Looking at/.test(title));
  const shown = [
    ['session title (first prompt)', row.title, TOKENS.prompt],
    ['intent line', row.intent, TOKENS.prompt],
    ['north-star line', row.northStar, TOKENS.prompt],
    ['attention text (briefing)', (row.attention ?? []).map((a) => a.text).join(' | '), TOKENS.report],
    ['last words (strip, status line)', row.activity?.said, TOKENS.report],
    ['phase title (story)', narrated, TOKENS.narration],
  ];
  // The fields must exist at all, or the script is not looking at the board any more.
  for (const [where, line] of shown) if (typeof line !== 'string' || line === '') throw new Error(`the board has no ${where} for the fixture session`);
  for (const [where, line, tokens] of shown) {
    const gone = missing(line, tokens);
    verbose(`board: ${where}: ${JSON.stringify(line)}`);
    if (gone.length) fail('board', true, `${where} shows ${JSON.stringify(line)} — lost ${gone.join(', ')}`);
  }
  await stopChild(tower.child);

  // ── 3. the shipped demo ────────────────────────────────────────────────────────────────────────
  const demo = await startCli(['demo', '--port', '0']);
  const board = await demo.get('/api/overview');
  const all = [JSON.stringify(board)];
  for (const s of board.sessions ?? []) all.push(JSON.stringify(await demo.get(`/api/sessions/${s.id}`)));
  const blob = all.join('\n');
  await stopChild(demo.child);
  // The demo is only evidence while it still tells the two stories the audit read.
  const tells = blob.includes('test_rerun_is_idempotent') || blob.includes('testrerunisidempotent');
  if (tells) {
    for (const squeezed of ['testrerunisidempotent', 'createdat, accountid']) {
      if (blob.includes(squeezed)) fail('demo', true, `the demo board shows "${squeezed}"`);
    }
  } else verbose('demo: no longer mentions test_rerun_is_idempotent — nothing to compare');

  // ── verdict ────────────────────────────────────────────────────────────────────────────────────
  const boardWrong = failures.filter((f) => f.layer === 'board' || f.layer === 'demo');
  const auditWrong = failures.filter((f) => f.audit);
  const sample = failures.slice(0, 3).map((f) => f.what).join(' ; ');
  if (!failures.length) return ['FIXED', `all ${direct} headline()/excerpt() calls keep identifiers, globs and lone "*" as written; the board (title, intent, north star, attention text, last words, phase title) shows user_id, auth_service.py, __init__.py, NODE_ENV, MAX_RETRY_COUNT intact; the demo shows no squeezed identifier`];
  if (auditWrong.length) return ['OPEN', `${failures.length} summary line(s) show identifiers the session never wrote (${boardWrong.length} on the board/demo) — ${sample}`];
  return ['PARTIAL', `the audit's own lines are right, but ${failures.length} variation(s) are still damaged — ${sample}`];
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
