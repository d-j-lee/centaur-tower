#!/usr/bin/env node
// gate-hooks-11 — what the tower says about verification ("verified", "stale", "failing", "no
// checks") must follow what the commands of the session really did.
//
//   node gate-hooks-11.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3) — four ways the command reader made the evidence state wrong:
//   (a) after an edit, a command that checks nothing exits 0 — `npx tsc --version`, `npm test
//       --help`, `npx eslint --version`, `pytest --collect-only -q`, `tsc --init`, `jest
//       --listTests`, `cargo test --no-run`, `ruff --version` — and the session shows "verified";
//   (b) tests pass, then the tree is rewritten in bulk — `grep -rl charge src | xargs sed -i …`,
//       `find src -name '*.js' -exec sed -i … {} +`, `sed --in-place …`, `git stash`, `git switch
//       other-branch`, `git rm`, `git mv` — and the state stays "verified";
//   (c) tests pass, then the real check is run behind an option or a wrapper and FAILS — `pnpm
//       --filter api test`, `make -j4 test`, `timeout 120 npm test`, `npm --prefix api test`, `env
//       CI=1 npm test`, `npx -y vitest run`, `npm -w api test`, `yarn workspace api test`, `pnpm -r
//       test` — the failure is not recorded and the earlier pass still reads "verified";
//   (d) tests pass, then a command that changes nothing has a `>` inside quotes — `grep -rn "=>"
//       src`, `git commit -m "refactor: charge -> refund"`, `echo "a > b"`, `git log
//       --format="%an <%ae>"` — it is read as a redirect into the project and the state flips to "stale".
//
// What the script does on any checkout: writes one Claude Code transcript per case (an Edit, then
// the Bash calls of the case with their results — the record shapes Claude Code writes, the same
// bytes for every checkout), starts that checkout's tower on them (`bin/centaur.js tower --port 0`)
// and reads each session's evidence state from GET /api/overview, the value the board shows.
//   right:  (a) "none" · (b) "stale" · (c) "failing" · (d) "verified"
//   listed      the 29 commands of the finding's evidence
//   variation   the same four mistakes with their neighbours: the short and other spellings of
//               "print and stop" flags, other in-place editors and tree-changing git calls, other
//               options and launchers before a check, other quoted `>` and `<`
//   note        things the audit itself left as limits of any reader (a codemod script, a check
//               inside `docker compose run`) and launchers neither tree knows (stdbuf, xvfb-run,
//               cross-env). Reported, never counted
//   control     the plain cases both trees get right — edit + passing test → verified, failing test
//               → failing, a later edit or `sed -i` → stale, `grep -rn foo src` and a plain commit
//               keep verified, an edit alone → none — and, for each group, a neighbour that must NOT
//               change the state (a real check after the edit, a git call that moves no file, a
//               passing wrapped check, a real redirect into the project). If one of these goes
//               wrong the answer is UNDECIDED.
//
// What differs between the trees: GET /api/overview answers {sessions:[{id, evidence, …}]} on both.
// Nothing else is used, except that trees with one-time tickets (D32) print a #ticket= link instead
// of #token=, which the script claims for the token.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints each case to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const claudeDir = path.join(tmp, 'claude');
const homeDir = path.join(tmp, 'home');
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp };
const CWD = '/work/app';
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const children = new Set();
let said = false;

async function finish(word, text) {
  if (said) return;
  said = true;
  for (const child of children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  const end = Date.now() + 4000;
  while (children.size && Date.now() < end) await sleep(50);
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 80 seconds'); }, 80_000).unref();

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

// ── transcripts, as Claude Code writes them ─────────────────────────────────────────────────────
const hex = (n, len) => n.toString(16).padStart(len, '0');

/** One session: a prompt, an Edit, then the Bash calls of `steps` ([command, 'ok'|'fail']) with their results. */
function transcript(id, steps, clock) {
  const records = [];
  let parent = null;
  let n = 0;
  let t = clock;
  const base = (type) => {
    n += 1;
    const uuid = `${id.slice(0, 8)}-${hex(n, 4)}-4000-8000-${hex(n, 12)}`;
    const r = { parentUuid: parent, isSidechain: false, type, uuid, timestamp: new Date(t).toISOString(), userType: 'external', entrypoint: 'cli', cwd: CWD, sessionId: id, version: '2.1.332', gitBranch: 'main' };
    parent = uuid;
    t += 1000;
    return r;
  };
  const tool = (k, name, input, content, isError) => {
    const toolId = `toolu_${id.slice(0, 6)}${hex(k, 8)}`;
    const use = base('assistant');
    use.message = { id: `msg_${id.slice(0, 6)}${hex(k, 6)}`, type: 'message', role: 'assistant', model: 'claude-model-a', content: [{ type: 'tool_use', id: toolId, name, input }], stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 14, output_tokens: 180, cache_read_input_tokens: 21000, cache_creation_input_tokens: 600 } };
    use.requestId = `req_${id.slice(0, 6)}${hex(k, 6)}`;
    records.push(use);
    const res = base('user');
    res.message = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content, is_error: isError }] };
    res.sourceToolAssistantUUID = use.uuid;
    if (name === 'Bash') res.toolUseResult = { stdout: isError ? '' : content, stderr: isError ? content : '', interrupted: false, isImage: false, noOutputExpected: false };
    records.push(res);
  };
  const prompt = base('user');
  Object.assign(prompt, { message: { role: 'user', content: 'Fix the rounding bug in the payment module.' }, origin: { kind: 'human' }, turnOrigin: 'human', promptSource: 'cli', permissionMode: 'default', turnPosition: { promptIndex: 1, turnIndex: 1 } });
  records.push(prompt);
  let k = 0;
  for (const step of steps) {
    k += 1;
    if (step === 'edit') tool(k, 'Edit', { file_path: `${CWD}/src/pay.js`, old_string: 'a', new_string: 'b' }, 'The file has been updated.', false);
    else tool(k, 'Bash', { command: step[0] }, step[1] === 'fail' ? 'Exit code 1\n3 failing' : 'ok', step[1] === 'fail');
  }
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

// ── the cases ───────────────────────────────────────────────────────────────────────────────────
const SHAPES = {
  lone: (c) => ['edit', [c, 'ok']],                              // (a) the command is the only thing after the edit
  after: (c) => ['edit', ['npm test', 'ok'], [c, 'ok']],         // (b) (d) the command follows a passing test
  fails: (c) => ['edit', ['npm test', 'ok'], [c, 'fail']],       // (c) the command follows a passing test and fails
};
const cases = [];
const add = (tier, group, shape, want, commands) => { for (const command of commands) cases.push({ tier, group, want, command, steps: SHAPES[shape](command) }); };
const control = (name, want, steps) => cases.push({ tier: 'control', group: '-', want, command: name, steps });

control('edit, npm test passes', 'verified', ['edit', ['npm test', 'ok']]);
control('edit, npm test fails', 'failing', ['edit', ['npm test', 'fail']]);
control('edit, npm test passes, edit', 'stale', ['edit', ['npm test', 'ok'], 'edit']);
control('edit alone', 'none', ['edit']);
control("edit, npm test passes, sed -i 's/a/b/' src/x.js", 'stale', SHAPES.after("sed -i 's/a/b/' src/x.js"));
control('edit, npm test passes, grep -rn foo src', 'verified', SHAPES.after('grep -rn foo src'));
control('edit, npm test passes, git add -A && git commit -m "fix: x"', 'verified', SHAPES.after('git add -A && git commit -m "fix: x"'));
// a neighbour of each group that must not change the state
control('edit, npx tsc --noEmit passes', 'verified', SHAPES.lone('npx tsc --noEmit'));
control('edit, npm test passes, git stash list', 'verified', SHAPES.after('git stash list'));
control("edit, npm test passes, sed 's/a/b/' src/x.js (no -i)", 'verified', SHAPES.after("sed 's/a/b/' src/x.js"));
control('edit, npm test passes, CI=1 npm test fails', 'failing', SHAPES.fails('CI=1 npm test'));
control('edit, npm test passes, cd api && npm test fails', 'failing', SHAPES.fails('cd api && npm test'));
control('edit, npm test passes, echo x > src/gen.js', 'stale', SHAPES.after('echo x > src/gen.js'));
control('edit, npm test passes, ls 2>/dev/null', 'verified', SHAPES.after('ls 2>/dev/null'));

add('listed', 'a', 'lone', 'none', ['npx tsc --version', 'npm test --help', 'npx eslint --version', 'pytest --collect-only -q', 'tsc --init', 'jest --listTests', 'cargo test --no-run', 'ruff --version']);
add('listed', 'b', 'after', 'stale', ["grep -rl charge src | xargs sed -i 's/charge/refund/g'", "find src -name '*.js' -exec sed -i 's/a/b/' {} +", "sed --in-place 's/a/b/' src/x.js", 'git stash', 'git switch other-branch', 'git rm src/x.js', 'git mv src/a.js src/b.js']);
add('listed', 'c', 'fails', 'failing', ['pnpm --filter api test', 'make -j4 test', 'timeout 120 npm test', 'npm --prefix api test', 'env CI=1 npm test', 'npx -y vitest run', 'npm -w api test', 'yarn workspace api test', 'pnpm -r test']);
add('listed', 'd', 'after', 'verified', ['grep -rn "=>" src', 'git add -A && git commit -m "refactor: charge -> refund"', 'git commit -m "fix: handle count > 0"', 'echo "a > b"', 'git log --format="%an <%ae>"']);

add('variation', 'a', 'lone', 'none', ['npx tsc -v', 'npx eslint -v', 'jest -v', 'eslint --help', 'jest --version', 'pytest --version', 'mypy --version', 'npx vitest --version', 'tsc --showConfig', 'pytest --co -q',
  'npm test -- --listTests', 'cargo test -- --list', 'playwright test --list', 'mvn test -DskipTests', 'npm run lint -- --help']);
add('variation', 'b', 'after', 'stale', ["rg -l charge src | xargs sed -i 's/charge/refund/g'", "find . -name '*.py' | xargs perl -pi -e 's/a/b/'", "find src -name '*.js' | xargs -n1 sed -i 's/a/b/'", "xargs sed -i 's/a/b/' < files.txt",
  "find src -name '*.tmp' -delete", 'git stash push', 'git stash -u', 'git switch -', 'git switch -c new origin/main', 'git rm -r src/old', 'npx eslint --fix src', 'npm run lint:fix', 'ruff format src']);
add('variation', 'c', 'fails', 'failing', ['pnpm --filter=api test', 'pnpm -F api test', 'pnpm --recursive test', 'make -C api test', 'make -j 4 test', 'time make -j8 check', 'timeout -k 5 120 npm test', 'timeout 60 pytest -q',
  'npm --prefix=api test', 'npm --workspace api test', 'yarn --cwd api test', 'env -i CI=1 npm test', 'CI=true pnpm --filter api test', 'npx --yes vitest run', 'sudo -u ci npm test', 'nohup npm test', './node_modules/.bin/jest', 'yarn jest', 'pnpm vitest run']);
add('variation', 'd', 'after', 'verified', ["grep -rn 'a > b' src", 'git commit -m "feat: a >> b"', "git commit -m 'a > b'", 'git commit -m "fix: <Foo> renders"', "awk '$1 > 5' data.txt", 'node -e "console.log(1 > 0)"',
  "jq '.[] | select(.n > 3)' data.json", '[[ $a > $b ]] && echo bigger', 'gh pr create --title "a -> b" --body "x > y"', 'git commit -m "$(cat <<\'EOF\'\nfix: a -> b\n\nCo-Authored-By: X <x@y.z>\nEOF\n)"']);

add('note', 'b', 'after', 'stale', ['node scripts/codemod.js src']);
add('note', 'c', 'fails', 'failing', ['docker compose run app npm test', 'stdbuf -oL npm test', 'xvfb-run -a npx playwright test', 'cross-env CI=1 npm test']);

const GROUPS = {
  a: 'a command that checks nothing reads as a check',
  b: 'a bulk rewrite after the test is not seen',
  c: 'a failing check behind an option or a wrapper is not recorded',
  d: 'a ">" inside quotes reads as a write into the project',
};

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  const project = path.join(claudeDir, 'projects', CWD.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const start = Date.now() - 20 * 60_000;
  cases.forEach((c, i) => {
    c.id = `0000b011-${hex(i + 1, 4)}-4000-8000-${hex(i + 1, 12)}`;
    fs.writeFileSync(path.join(project, `${c.id}.jsonl`), transcript(c.id, c.steps, start + i * 1000));
  });

  const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), 'tower', '--port', '0', '--root', claudeDir, '--home', homeDir], { env: childEnv, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  const io = { out: '', err: '', code: undefined };
  child.stdout.on('data', (d) => { io.out += d; });
  child.stderr.on('data', (d) => { io.err += d; });
  child.on('error', (e) => { io.code = -1; io.err += String(e?.message ?? e); children.delete(child); });
  child.on('close', (code) => { io.code = code; children.delete(child); });
  const link = await until(() => {
    if (io.code !== undefined) throw new Error(`the tower stopped (${io.code}): ${io.err.trim().slice(0, 300)}`);
    return io.out.match(/open\s+(http:\/\/\S+)/)?.[1];
  }, 40_000, 'the tower to print its link');
  let token = link.match(/#token=(.+)$/)?.[1];
  // A tree whose printed link carries a one-time ticket (D32): the script claims it for the token, as the page would.
  const ticket = /#ticket=([A-Za-z0-9_-]+)/.exec(link)?.[1];
  if (!token && ticket) token = (await (await fetch(`${new URL(link).origin}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } })).json()).token;
  if (!token) throw new Error('the link carries no token, nor a ticket that gives one');
  const states = await until(async () => {
    const res = await fetch(`${new URL(link).origin}/api/overview`, { headers: { 'x-centaur-token': token } });
    if (!res.ok) throw new Error(`GET /api/overview answered ${res.status}`);
    const rows = (await res.json()).sessions;
    if (!Array.isArray(rows)) throw new Error('GET /api/overview has no list of sessions');
    const byId = new Map(rows.map((r) => [r.id, r.evidence]));
    return cases.every((c) => typeof byId.get(c.id) === 'string') ? byId : null;
  }, 30_000, `all ${cases.length} sessions to be on the board`, 250);

  for (const c of cases) {
    c.got = states.get(c.id);
    verbose(`${c.tier.padEnd(9)} ${c.group} want ${c.want.padEnd(8)} got ${c.got.padEnd(8)} ${c.got === c.want ? '     ' : 'WRONG'} ${JSON.stringify(c.command)}`);
  }
  const wrong = (tier, group) => cases.filter((c) => c.tier === tier && c.got !== c.want && (!group || c.group === group));
  const count = (tier, group) => cases.filter((c) => c.tier === tier && (!group || c.group === group)).length;
  const show = (c) => `${JSON.stringify(c.command.length > 90 ? `${c.command.slice(0, 87)}…` : c.command)} → ${c.got}`;
  const controls = wrong('control');
  if (controls.length) return ['UNDECIDED', `${controls.length} control(s) did not give the known-good state, e.g. "${controls[0].command}" gave "${controls[0].got}" instead of "${controls[0].want}" — the transcripts are not read as intended on this checkout`];

  const notes = cases.filter((c) => c.tier === 'note');
  const aside = ` (not counted: ${notes.map(show).join(' · ')})`;
  const listed = wrong('listed');
  const varied = wrong('variation');
  const perGroup = (tier) => Object.keys(GROUPS).map((g) => `(${g}) ${count(tier, g) - wrong(tier, g).length}/${count(tier, g)}`).join(' ');
  if (!listed.length && !varied.length) return ['FIXED', `all ${count('listed')} cases of the finding and ${count('variation')} close variations show the right state: (a) none, (b) stale, (c) failing, (d) verified${aside}`];
  if (Object.keys(GROUPS).every((g) => wrong('listed', g).length === count('listed', g))) {
    return ['OPEN', `all ${listed.length} cases of the finding show the wrong state (and ${varied.length} of ${count('variation')} variations) — ${Object.keys(GROUPS).map((g) => `(${g}) ${GROUPS[g]}: ${show(wrong('listed', g)[0])}`).join(' | ')}${aside}`];
  }
  const by = (list) => Object.keys(GROUPS).filter((g) => list.some((c) => c.group === g)).map((g) => `(${g}) want ${list.find((c) => c.group === g).want}: ${list.filter((c) => c.group === g).map(show).join(' · ')}`).join(' | ');
  return ['PARTIAL', `still the wrong state — of the finding's own ${count('listed')} cases: ${listed.length ? by(listed) : 'none'}; of ${count('variation')} close variations: ${varied.length ? by(varied) : 'none'}. Right: listed ${perGroup('listed')}, variations ${perGroup('variation')}${aside}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
await finish(verdict[0], verdict[1]);
