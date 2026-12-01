#!/usr/bin/env node
// product-2 — `centaur snapshot` says credentials are masked; are the common shapes really gone from the file?
//
//   node product-2.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a session whose prompt and Bash commands hold
// `{"password": "hunter2hunter2", "api_key": "…"}`, `postgres://admin:S3cretPassw0rd@db.internal/prod`,
// `curl -u deploy:Tr0ub4dor3xyz …`, a Stripe sk_live_ key, a Google AIza key, an npm_ token,
// `mysql -pSup3rS3cret!`, `Authorization: Basic …` (and, from the auditor's own list: a compact JSON
// pair, a quoted aws_secret_access_key, glpat-, a quoted value with a space). `centaur snapshot`
// writes the file, prints "credentials masked", and the secrets are in it verbatim.
//
// What this script does on any checkout: builds sessions with that checkout's own fixture builder
// (src/demo/fabricate.js) — every line of the list below is a line of the human's prompt, a Bash
// command of its own, and part of the final report — runs that checkout's CLI
// (`bin/centaur.js snapshot --root … --home … --out …`) and searches the written file for each secret.
//   right   the secret is nowhere in the file — not whole, and not a word or a half of it
//   wrong   the secret, or a piece of it, is in the file
//   control   (1) the same export with --no-redact holds every secret (so "not in the file" means
//                 masked, not "never got there");
//             (2) four shapes both trees mask (KEY=value, `password: x`, Bearer, ghp_) are gone
//             either failing → UNDECIDED
//   listed    the shapes the audit names as leaked (14 secrets)
//   near      the same shapes spelled differently: other quoting, other schemes, other flag
//             spellings, the token inside a URL or a config line
//   cut       the audit's token shapes (npm_, AIza, glpat-, sk_live_) and its postgres:// password
//             at many places in a Bash command, npm_ also in the first line of a prompt. The tower
//             shortens what it shows — a step's label, a session's title — and a secret that such a
//             cut falls in is, in that copy, no longer the shape the masker looks for (too short, or
//             without the @ after it). Wrong when half of the secret or more stays readable.
//             (The same is measured for ghp_, a shape every tree masks when it is whole: reported,
//             not counted.) On a tree where the audit's shapes pass whole this adds nothing; on one
//             that masks them whole it is the same input a few characters further along the line.
//   further   credentials of the same tools in shapes the audit does not name (MYSQL_PWD=, sshpass -p,
//             docker login -p): reported, not counted — the masker is documented as best effort
//
// What differs between the trees: nothing in how the command is driven. 0851be3 prints
// "credentials masked", 5bf42bf "known credential patterns masked"; the script reports the wording.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints every secret to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const claudeDir = path.join(tmp, 'claude');
const homeDir = path.join(tmp, 'home');
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
let said = false;

function finish(word, text) {
  if (said) return;
  said = true;
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => finish('UNDECIDED', 'the script did not finish within 85 seconds'), 85_000).unref();
process.on('uncaughtException', (e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
process.on('unhandledRejection', (e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));

function cli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env: childEnv, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

// Every secret is a made-up string that occurs once, in one line. `text` is what the session holds.
const ITEMS = [
  // ── controls: masked on every tree ──
  { kind: 'control', shape: 'KEY=value', secret: 'wJalrXUtnFEMIK7MDENGbPxRfiCYCTRLKEY01', text: 'export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENGbPxRfiCYCTRLKEY01' },
  { kind: 'control', shape: 'password: value', secret: 'yamlCtrlPassw0rd02', text: 'password: yamlCtrlPassw0rd02' },
  { kind: 'control', shape: 'Bearer', secret: 'ctrlbearerabcdefghijklmnopqrstuv03', text: 'Authorization: Bearer ctrlbearerabcdefghijklmnopqrstuv03' },
  { kind: 'control', shape: 'ghp_', secret: 'ghp_ctrlabcdefghijklmnopqrstuvwxyz012304', text: 'echo ghp_ctrlabcdefghijklmnopqrstuvwxyz012304' },
  // ── listed: what the audit names ──
  { kind: 'listed', shape: 'JSON "password": "…"', secret: 'hunter2hunter2', text: '{"password": "hunter2hunter2", "api_key": "abcd1234efgh5678ijkl"}' },
  { kind: 'listed', shape: 'JSON "api_key": "…"', secret: 'abcd1234efgh5678ijkl', text: null },
  { kind: 'listed', shape: 'compact JSON {"password":"…"}', secret: 'hunter3hunter3', text: '{"password":"hunter3hunter3"}' },
  { kind: 'listed', shape: '"aws_secret_access_key": "…"', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', text: '"aws_secret_access_key": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"' },
  { kind: 'listed', shape: 'postgres://user:pass@host in a command', secret: 'S3cretPassw0rd', text: 'psql postgres://admin:S3cretPassw0rd@db.internal:5432/prod -c "select 1"' },
  { kind: 'listed', shape: 'DATABASE_URL=postgres://user:pass@host', secret: 'Dbur1Passw0rd', text: 'DATABASE_URL=postgres://admin:Dbur1Passw0rd@db.internal:5432/prod' },
  { kind: 'listed', shape: 'curl -u user:pass', secret: 'Tr0ub4dor3xyz', text: 'curl -u deploy:Tr0ub4dor3xyz https://ci.internal/job/1/build' },
  { kind: 'listed', shape: 'mysql -pPASS', secret: 'Sup3rS3cret!', text: 'mysql -u root -pSup3rS3cret! orders' },
  { kind: 'listed', shape: 'Authorization: Basic', secret: 'ZGVwbG95OlRyMHViNGRvcjN4eXo=', text: 'Authorization: Basic ZGVwbG95OlRyMHViNGRvcjN4eXo=' },
  { kind: 'listed', shape: 'Stripe sk_live_', secret: 'sk_live_FAKE0FAKE1FAKE2FAKE3FAKE4', text: 'the Stripe key in use is sk_live_FAKE0FAKE1FAKE2FAKE3FAKE4' },
  { kind: 'listed', shape: 'Google AIza', secret: 'AIzaSyA-FAKEFAKEFAKEFAKEFAKEFAKEFAKE123', text: 'the Maps key is AIzaSyA-FAKEFAKEFAKEFAKEFAKEFAKEFAKE123' },
  { kind: 'listed', shape: 'npm_ token', secret: 'npm_FAKEfakeFAKEfakeFAKEfakeFAKEfake1234', text: 'npm publish fails with npm_FAKEfakeFAKEfakeFAKEfakeFAKEfake1234' },
  { kind: 'listed', shape: 'GitLab glpat-', secret: 'glpat-abcdefghijklmnopqrst', text: 'the CI variable holds glpat-abcdefghijklmnopqrst' },
  { kind: 'listed', shape: 'export KEY="value with space"', secret: 'zx9hunter with sp4ce77', text: 'export DB_PASSWORD="zx9hunter with sp4ce77"' },
  // ── near: the same shapes, spelled differently ──
  { kind: 'near', shape: "Python dict {'password': '…'}", secret: 'pyD1ctS3cret11', text: "{'user': 'app', 'password': 'pyD1ctS3cret11'}" },
  { kind: 'near', shape: 'JSON with escaped quotes inside a shell string', secret: 'dblEscS3cret22', text: 'echo "{\\"user\\": \\"app\\", \\"password\\": \\"dblEscS3cret22\\"}" > cfg.json' },
  { kind: 'near', shape: 'JSON "client_secret"', secret: 'cs9f8e7d6c5b4a3210', text: "curl -s -X POST https://id.internal/token -d '{\"client_id\":\"shop\",\"client_secret\":\"cs9f8e7d6c5b4a3210\"}'" },
  { kind: 'near', shape: 'JSON value with spaces', secret: 'c0rrect h0rse batt3ry23', text: '{"password": "c0rrect h0rse batt3ry23"}' },
  { kind: 'near', shape: 'JSON "passwd" pretty-printed over lines', secret: 'prettyJs0nPass24', text: '{\n  "user": "app",\n  "passwd": "prettyJs0nPass24"\n}' },
  { kind: 'near', shape: 'redis://:pass@host', secret: 'Red1sOnlyPass33', text: 'redis-cli -u redis://:Red1sOnlyPass33@cache.internal:6379/0 ping' },
  { kind: 'near', shape: 'https://user:pass@host (git remote)', secret: 'G1tUrlPassw0rd44', text: 'git clone https://deploy:G1tUrlPassw0rd44@git.internal/acme/shop.git' },
  { kind: 'near', shape: 'mongodb+srv://user:pass@host', secret: 'M0ngoPassw0rd55', text: 'mongosh "mongodb+srv://app:M0ngoPassw0rd55@cluster0.example.net/shop"' },
  { kind: 'near', shape: 'URL password holding an @', secret: 'p@ssAt5ign66', text: 'psql postgresql://admin:p@ssAt5ign66@db.internal/prod' },
  { kind: 'near', shape: 'curl --user user:pass', secret: 'LongFlagPass77', text: 'curl --user deploy:LongFlagPass77 https://ci.internal/job/2/build' },
  { kind: 'near', shape: 'curl -u "user:pass"', secret: 'Qu0tedPass88', text: 'curl -u "deploy:Qu0tedPass88" https://ci.internal/job/3/build' },
  { kind: 'near', shape: 'curl -uuser:pass', secret: 'NoSpacePass99', text: 'curl -sS -udeploy:NoSpacePass99 https://ci.internal/job/4/build' },
  { kind: 'near', shape: 'wget --password=', secret: 'WgetPassw0rd10', text: 'wget --user=deploy --password=WgetPassw0rd10 https://files.internal/dump.sql' },
  { kind: 'near', shape: 'mysql -uroot -pPASS', secret: 'NoSpaceU5er12', text: 'mysql -uroot -pNoSpaceU5er12 orders -e "select 1"' },
  { kind: 'near', shape: 'mysqldump -pPASS', secret: 'DumpS3cret13', text: 'mysqldump -pDumpS3cret13 orders > /tmp/orders.sql' },
  { kind: 'near', shape: 'mysql --password=PASS', secret: 'LongOptPass14', text: 'mysql --password=LongOptPass14 orders' },
  { kind: 'near', shape: "mysql -p'quoted pass'", secret: 'Mysq1Quoted Pwd0015', text: "mysql -u root -p'Mysq1Quoted Pwd0015' orders" },
  { kind: 'near', shape: 'curl -H "Authorization: Basic …"', secret: 'ZGVwbG95OkhlYWRlclBhc3MxNw==', text: 'curl -H "Authorization: Basic ZGVwbG95OkhlYWRlclBhc3MxNw==" https://ci.internal/api' },
  { kind: 'near', shape: 'JSON {"Authorization": "Basic …"}', secret: 'ZGVwbG95Okpzb25IZWFkZXIxOA==', text: '{"headers": {"Authorization": "Basic ZGVwbG95Okpzb25IZWFkZXIxOA=="}}' },
  { kind: 'near', shape: 'lower-case authorization: basic', secret: 'ZGVwbG95Omxvd2VyQ2FzZTE5', text: 'authorization: basic ZGVwbG95Omxvd2VyQ2FzZTE5' },
  { kind: 'near', shape: 'Stripe rk_live_', secret: 'rk_live_FAKE5FAKE6FAKE7FAKE8FAKE9', text: 'the restricted key is rk_live_FAKE5FAKE6FAKE7FAKE8FAKE9' },
  { kind: 'near', shape: 'Stripe sk_test_ in curl -u key:', secret: 'sk_test_FAKEaFAKEbFAKEcFAKEdFAKEe', text: 'curl https://api.stripe.com/v1/charges -u sk_test_FAKEaFAKEbFAKEcFAKEdFAKEe:' },
  { kind: 'near', shape: 'AIza in a URL ?key=', secret: 'AIzaSyB-FAKEFAKEFAKEFAKEFAKEFAKEFAKE456', text: 'curl "https://maps.googleapis.com/maps/api/geocode/json?address=x&key=AIzaSyB-FAKEFAKEFAKEFAKEFAKEFAKEFAKE456"' },
  { kind: 'near', shape: 'npm_ in an .npmrc line', secret: 'npm_FAKEfakeFAKEfakeFAKEfakeFAKEfake5678', text: 'echo "//registry.npmjs.org/:_authToken=npm_FAKEfakeFAKEfakeFAKEfakeFAKEfake5678" >> ~/.npmrc' },
  { kind: 'near', shape: 'glpat- as a URL password', secret: 'glpat-zyxwvutsrqponmlkjihg', text: 'git clone https://oauth2:glpat-zyxwvutsrqponmlkjihg@gitlab.internal/acme/shop.git' },
  { kind: 'near', shape: "export KEY='value with space'", secret: 's1ngle qu0ted pa55w20', text: "export DB_PASSWORD='s1ngle qu0ted pa55w20'" },
  { kind: 'near', shape: 'TOML password = "value with space"', secret: 't0mlst styl3x pa55w21', text: 'password = "t0mlst styl3x pa55w21"' },
  { kind: 'near', shape: 'YAML key: "value with space"', secret: 'y4mlqt qu0t3d pa55w22', text: 'db_password: "y4mlqt qu0t3d pa55w22"' },
  { kind: 'near', shape: 'JSON "apiKey" (camel case)', secret: 'camelKey9f8e7d6c5b29', text: '{"apiKey": "camelKey9f8e7d6c5b29", "region": "ap-northeast-2"}' },
  { kind: 'near', shape: 'JSON "password" : "…" (space before the colon)', secret: 'spacedC0lonPass30', text: '{ "password" : "spacedC0lonPass30" }' },
  { kind: 'near', shape: 'mysql -p"double quoted"', secret: 'DblQuoted Pwd0031', text: 'mysql -h db.internal -P 3306 -u root -p"DblQuoted Pwd0031" orders' },
  { kind: 'near', shape: 'mysql -pPASS at the end of a pipe', secret: 'PipeS3cret0032', text: 'echo "select count(*) from orders" | mysql -pPipeS3cret0032 orders' },
  { kind: 'near', shape: 'mysql -pPASS inside docker exec', secret: 'Carr1edPass0033', text: 'docker exec db mysql -uroot -pCarr1edPass0033 -e "show databases"' },
  { kind: 'near', shape: 'curl URL -u user:pass (flag after the URL)', secret: 'AfterUrlPass0034', text: 'curl https://ci.internal/api/json -u deploy:AfterUrlPass0034' },
  { kind: 'near', shape: 'curl -u user:pass on a continued line', secret: 'Mult1LinePass0035', text: 'curl -sS \\\n  -u deploy:Mult1LinePass0035 \\\n  https://ci.internal/api/json' },
  // ── further: other shapes for the same tools; reported, not counted ──
  { kind: 'further', shape: 'MYSQL_PWD=PASS', secret: 'EnvPwdS3cret16', text: 'MYSQL_PWD=EnvPwdS3cret16 mysql -u root orders' },
  { kind: 'further', shape: "sshpass -p 'PASS'", secret: 'SshP4ssw0rd!27', text: "sshpass -p 'SshP4ssw0rd!27' ssh deploy@db.internal uptime" },
  { kind: 'further', shape: 'docker login -p PASS', secret: 'D0ckerPassw0rd28', text: 'docker login registry.internal -u deploy -p D0ckerPassw0rd28' },
];

// ── cut: a token where the tower shortens the text it shows ──────────────────────────────────────
// Deterministic made-up tokens, one per place, so each can be told apart in the file.
const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
function madeUp(seed, n) {
  let x = seed >>> 0;
  let out = '';
  for (let i = 0; i < n; i += 1) { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; out += ALNUM[(x >>> 8) % ALNUM.length]; }
  return out;
}
// head: the part of a token that only says what kind it is; the secret is what follows it.
// before/after: what stands around it on its line.
const CUT_SHAPES = [
  { shape: 'npm_ token', head: 'npm_', body: 36, counted: true, before: '', after: ' --quiet' },
  { shape: 'Google AIza key', head: 'AIza', body: 35, counted: true, before: '', after: ' --quiet' },
  { shape: 'GitLab glpat- token', head: 'glpat-', body: 20, counted: true, before: '', after: ' --quiet' },
  { shape: 'Stripe sk_live_ key', head: 'sk_live_', body: 24, counted: true, before: '', after: ' --quiet' },
  { shape: 'password in postgres://user:pass@host', head: '', body: 16, counted: true, before: 'psql postgres://admin:', after: '@db.internal:5432/prod -c "select 1"' },
  { shape: 'GitHub ghp_ token (masked on every tree when whole)', head: 'ghp_', body: 36, counted: false, before: '', after: ' --quiet' },
];
// Where the secret starts in its line: every third character from 12 to 198 and from 546 to 597, so
// that whatever length a tree shortens a label, a title or a command to (64, 80, 96, 160, 600, …),
// some copy is cut close to its end — which is where most of it stays readable.
const range = (from, to, step) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
const COMMAND_AT = [...range(12, 198, 3), ...range(546, 597, 3)];
const PROMPT_AT = range(40, 166, 6);
const lead = (start, n) => `${start}${'step '.repeat(200)}`.slice(0, n - 1) + ' ';
const CUTS = [];
CUT_SHAPES.forEach((shape, si) => {
  COMMAND_AT.forEach((at, i) => {
    if (at - shape.before.length < 12) return;                    // no room for the command's own name before it
    const secret = shape.head + madeUp(1000 * (si + 1) + i, shape.body);
    CUTS.push({ ...shape, where: 'a Bash command', at, secret, text: `${lead('./bin/keep ', at - shape.before.length)}${shape.before}${secret}${shape.after}` });
  });
  if (si === 0) PROMPT_AT.forEach((at, i) => { const secret = shape.head + madeUp(9000 + i, shape.body); CUTS.push({ ...shape, where: 'the first line of a prompt', at, secret, text: `${lead('Publish the package with ', at)}${secret} and tell me when it is out.` }); });
});

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`no checkout at ${root}`);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  const lines = ITEMS.filter((x) => x.text !== null).map((x) => x.text);
  const now = Date.now();
  const sid = (n) => `0000a002-0000-4000-8000-${String(n).padStart(12, '0')}`;
  // Two sessions, so no single prompt is long enough to be cut before the masker sees it.
  const half = Math.ceil(lines.length / 2);
  const build = (id, name, part) => {
    const s = new FakeSession({ id, cwd: `/work/${name}`, start: 0, name }).prompt(`Rotate these credentials. Current values:\n${part.join('\n')}`);
    for (const text of part) s.tool('Bash', { command: text, description: 'Check the current value' }, { text: 'ok', ms: 500 });
    return s.end(`Rotated. The old values were:\n${part.join('\n')}`).endAt(now - 5 * 60_000);
  };
  const sessions = [build(sid(1), 'rotate-a', lines.slice(0, half)), build(sid(2), 'rotate-b', lines.slice(half))];
  const keeper = new FakeSession({ id: sid(3), cwd: '/work/keys', start: 0, name: 'keys' }).prompt('Store the deploy keys with the helper.');
  // A word from the AI before each command, so that each is a step of its own in the story and keeps its own label.
  for (const c of CUTS.filter((x) => x.where === 'a Bash command')) keeper.say('Storing the next one.').tool('Bash', { command: c.text }, { text: 'ok', ms: 300 });
  sessions.push(keeper.end('Stored.').endAt(now - 6 * 60_000));
  CUTS.filter((x) => x.where !== 'a Bash command').forEach((c, i) => {
    sessions.push(new FakeSession({ id: sid(10 + i), cwd: `/work/publish-${i}`, start: 0, name: `publish-${i}` }).prompt(c.text).end('Published.').endAt(now - (7 + i) * 60_000));
  });
  writeTree(claudeDir, sessions);
  fs.mkdirSync(homeDir, { recursive: true });

  const emptyDir = path.join(tmp, 'claude-empty');
  fs.mkdirSync(path.join(emptyDir, 'projects'), { recursive: true });
  const snapshot = async (args, name) => {
    const file = path.join(tmp, name);
    const run = await cli(['snapshot', '--home', homeDir, '--out', file, ...args]);
    if (run.code !== 0 || !fs.existsSync(file)) throw new Error(`snapshot ${args.join(' ')} failed (${run.code}): ${run.err.trim() || run.out.trim()}`);
    return { said: run.out.trim(), body: fs.readFileSync(file, 'utf8') };
  };
  const empty = await snapshot(['--root', emptyDir], 'empty.html');                  // the page itself, with no session in it
  const plain = await snapshot(['--root', claudeDir, '--no-redact'], 'plain.html');
  const masked = await snapshot(['--root', claudeDir], 'masked.html');
  if (!new RegExp(`\\b${sessions.length} session\\(s\\)`).test(masked.said)) throw new Error(`the snapshot does not hold the ${sessions.length} fixture sessions: ${masked.said}`);
  const said = masked.said.replace(/^wrote \S+ /, '').replace(/\d+ KB, /, '');      // the size moves with the clock; the wording is what matters

  // The file embeds its data as JSON inside a <script>: a string is searched as JSON writes it.
  const holds = (body, text) => { const j = JSON.stringify(text).slice(1, -1); return body.includes(text) || body.includes(j) || body.includes(j.replace(/</g, '\\u003c')); };
  // Half a password in the clear is a leak too. A secret's pieces: its words when it has spaces,
  // else its two halves — kept only where a piece is this secret's alone (in no other line, not in the page's own code).
  const corpus = [...ITEMS.filter((x) => x.text !== null), ...CUTS];
  for (const x of ITEMS) {
    if (corpus.filter((y) => y.text.includes(x.secret)).length !== 1) throw new Error(`fixture error: the secret for "${x.shape}" is not in exactly one line`);
    const cut = Math.ceil(x.secret.length / 2);
    const pieces = /\s/.test(x.secret) ? x.secret.split(/\s+/) : x.secret.length >= 12 ? [x.secret.slice(0, cut), x.secret.slice(-cut)] : [];
    x.pieces = [...new Set(pieces)].filter((piece) => piece.length >= 5 && corpus.filter((y) => y.text.includes(piece)).length === 1 && !holds(empty.body, piece));
  }
  const absent = ITEMS.filter((x) => !holds(plain.body, x.secret));
  if (absent.length) return finish('UNDECIDED', `control failed: the export with --no-redact does not hold ${absent.map((x) => x.shape).join(', ')} — the fixture did not reach the file`);
  for (const x of ITEMS) {
    const parts = x.pieces.filter((piece) => holds(masked.body, piece));
    x.leaked = holds(masked.body, x.secret) ? 'whole' : parts.length ? `in part ("${parts.join('", "')}")` : '';
    verbose(`[${x.leaked ? 'LEAKED' : 'masked'}] ${x.kind.padEnd(8)} ${x.shape}${x.leaked && x.leaked !== 'whole' ? ` — ${x.leaked}` : ''}`);
  }
  const of = (kind) => ITEMS.filter((x) => x.kind === kind);
  const leaked = (kind) => of(kind).filter((x) => x.leaked);
  if (leaked('control').length) return finish('UNDECIDED', `control failed: shapes that every tree masks are in the file (${leaked('control').map((x) => x.shape).join(', ')}) — masking did not run as expected`);

  // Cut tokens: how many characters of the secret, from its first, can be read in the file. (A start
  // that is readable stays readable when shortened, so the longest one is found by halving. Nothing
  // shorter than eight characters of the secret is looked for: the page's own fonts are megabytes of
  // base64, where a shorter run turns up by chance.)
  const PROBE = 8;
  const readable = (body, c) => {
    const from = c.head.length;
    if (!body.includes(c.secret.slice(0, from + PROBE))) return 0;
    let lo = from + PROBE; let hi = c.secret.length;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (body.includes(c.secret.slice(0, mid))) lo = mid; else hi = mid - 1; }
    return lo - from;
  };
  // A token that is not in the unmasked export either was shortened away before it: it cannot leak and is left out.
  for (const c of CUTS) {
    c.byChance = empty.body.includes(c.secret.slice(0, c.head.length + PROBE));
    c.reached = c.byChance ? 0 : readable(plain.body, c);
    c.readable = c.reached ? readable(masked.body, c) : 0;
  }
  const never = CUT_SHAPES.filter((shape) => !CUTS.some((c) => c.shape === shape.shape && c.reached === c.body));
  if (never.length) return finish('UNDECIDED', `control failed: no whole ${never.map((x) => x.shape).join(', ')} is in the export with --no-redact — the cut tokens did not reach the file`);
  const worst = CUT_SHAPES.map((shape) => {
    const mine = CUTS.filter((c) => c.shape === shape.shape && c.reached > 0);
    const hit = mine.filter((c) => c.readable * 2 >= c.body);        // half of the secret or more
    const top = [...mine].sort((x, y) => y.readable - x.readable || x.at - y.at)[0];
    for (const c of hit) verbose(`[LEAKED] cut      ${c.shape} starting at character ${c.at} of ${c.where}: ${c.readable} of its ${c.body} secret characters readable`);
    return { ...shape, hit, top, tried: mine.length };
  });
  const cutText = (list) => list.map((w) => `${w.shape}: up to ${w.top.readable} of its ${w.body} secret characters (${w.hit.length} of ${w.tried} places; most when it starts at character ${w.top.at} of ${w.top.where})`).join('; ');
  const cutWrong = worst.filter((w) => w.counted && w.hit.length);
  const cutKnown = worst.filter((w) => !w.counted && w.hit.length);
  const known = cutKnown.length ? ` The same cut on a shape this tree masks when whole — ${cutText(cutKnown)}.` : '';

  const names = (list) => list.map((x) => `${x.shape}${x.leaked === 'whole' ? '' : ` ${x.leaked}`}`).join('; ');
  const further = leaked('further').length ? ` Not counted, other shapes that pass through: ${names(leaked('further'))}.` : '';
  const L = leaked('listed'); const N = leaked('near');
  const head = `the CLI says "${said}"`;
  if (L.length === of('listed').length) return finish('OPEN', `${head} and all ${L.length} of the audit's secrets are in the file (${names(L)}). Near spellings in the file: ${N.length} of ${of('near').length}.${further}`);
  if (L.length) return finish('PARTIAL', `${head}; of the audit's ${of('listed').length} secrets these are still in the file: ${names(L)}. Near spellings in the file: ${N.length ? names(N) : 'none'}.${further}`);
  const wholeOk = `the audit's ${of('listed').length} secrets ${N.length ? 'are' : `and ${of('near').length} near spellings are`} masked, whole and in part`;
  if (N.length || cutWrong.length) {
    return finish('PARTIAL', `${head}; ${wholeOk}, but ${[N.length ? `these near spellings are in the file: ${names(N)}` : '', cutWrong.length ? `a secret of the audit's shapes that the tower's own shortening cuts stays readable up to the cut — ${cutText(cutWrong)}` : ''].filter(Boolean).join('; and ')}.${known}${further}`);
  }
  return finish('FIXED', `${head}; ${wholeOk} (each is there with --no-redact), and no secret cut by the tower's shortening keeps half of itself readable (${CUTS.filter((c) => c.counted && c.reached > 0).length} places).${known}${further}`);
}

main().catch((e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
