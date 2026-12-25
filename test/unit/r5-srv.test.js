// Round 5, server side: what the last round's skeptic reproduced against the tower — redaction that
// was no longer linear and hid ordinary commands, a health report that did not recover, a hand-off
// address spent by the wrong path, options that swallowed the next option, and the seams between
// the server, the CLI, the demo fleet and the page (items S1–S11).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fake, growth, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { writeDemo } from '../../src/demo/scenarios.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createTower } from '../../src/server/http.js';
import { runTower } from '../../src/cli/tower.js';
import { runDoctor } from '../../src/cli/doctor.js';
import { parseArgs, UsageError, OPTIONS } from '../../src/cli/args.js';
import { redact } from '../../src/core/redact.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.join(ROOT, 'web');
const BIN = path.join(ROOT, 'bin', 'centaur.js');
const TOKEN = 'test-token-0123456789';
const MASK = '‹redacted›';

const one = () => [fake().prompt('결제 모듈을 리팩터링해줘').tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' }).end('끝났습니다')];

/** A tower over fabricated sessions, on a clock the test moves. `desk` picks the desk it serves. */
async function boot(t, { build = one, desk: makeDesk = (state, now) => new Desk({ state, clock: now }) } = {}) {
  const root = tmpDir('centaur-claude-');
  const sessions = build();
  writeTree(root, sessions);
  const now = () => T0 + 10 * 60_000;
  const clock = { t: 5_000_000 };
  const state = new State(tmpDir('centaur-home-'), now);
  const desk = makeDesk(state, now);
  const index = new Index({ roots: [root], state, desk, now, isAlive: () => true });
  await index.scan();
  const tower = createTower({ index, state, desk, webDir: WEB, token: TOKEN, clock: () => clock.t });
  await new Promise((resolve) => tower.server.listen(0, '127.0.0.1', resolve));
  t.after(() => tower.close());
  const base = `http://127.0.0.1:${tower.server.address().port}`;
  const api = (p, init = {}) => fetch(base + p, { ...init, headers: { 'x-centaur-token': TOKEN, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers } });
  const hook = (p, body) => fetch(base + p, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, headers: { 'x-centaur-hook': '1', ...(body ? { 'content-type': 'application/json' } : {}) } });
  const watch = () => api('/api/presence', { method: 'POST', body: '{}' });
  return { root, base, api, hook, watch, clock, state, desk, index, sessions, tower };
}
const gateRequest = (sessionId, extra = {}) => ({ sessionId, tool: 'Bash', command: 'git push -f origin main', rule: 'force-push', why: 'x', timeoutSec: 60, ...extra });
const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });
/** Runs the command line and returns how it ended. A run that does not end by itself is killed and reported as such. */
function cli(args, { cwd = tmpDir('centaur-cwd-') } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 20_000, env: { ...process.env, CENTAUR_HOME: tmpDir('centaur-home-'), CLAUDE_CONFIG_DIR: tmpDir('centaur-claude-') } });
  return { status: r.status, signal: r.signal, out: r.stdout, err: r.stderr, cwd };
}
/** Waits until `cond` holds. The bound is generous: it ends a test that will never pass, it does not time anything. */
async function waitFor(cond, ms = 10_000) {
  const end = Date.now() + ms;
  while (!(await cond())) { if (Date.now() > end) throw new Error('condition not reached'); await new Promise((r) => setTimeout(r, 20)); }
}
/** Replaces `object[name]` while `fn` runs. */
async function patched(object, name, replacement, fn) {
  const original = object[name];
  object[name] = replacement;
  try { return await fn(); } finally { object[name] = original; }
}
/** Runs `fn` and returns what it printed through console[method] instead of printing it. */
async function captured(method, fn) {
  const lines = [];
  await patched(console, method, (...args) => lines.push(args.map(String).join(' ')), fn);
  return lines;
}

// ── S1–S3: redaction ────────────────────────────────────────────────────────────────────────────
const masks = (cases) => {
  for (const [text, want] of cases) {
    assert.equal(redact(text), want);
    assert.equal(redact(want), want, `masking twice changes nothing: ${want}`);
  }
};
const keeps = (texts) => { for (const text of texts) assert.equal(redact(text), text); };
const rep = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);

test('S1: masking stays linear when stand-ins, quotes and keys are nested inside one another', () => {
  const shapes = {
    'token=${token=${…}}': (n) => `token=${rep('${token=', n)}}`,
    'token=$(token=$(…))': (n) => `token=${rep('$(token=', n)})`,
    'token={{token={{…}}}}': (n) => `token=${rep('{{token=', n)}}}`,
    'the same inside double quotes': (n) => `token="${rep('${token=', n)}}"`,
    'the same inside single quotes': (n) => `token='${rep('${token=', n)}}'`,
    'the same as JSON': (n) => `"token":"${rep('${"token":', n)}}"`,
    // Round 6 (D1): a quoted stand-in is read inside again, so every nested form is also timed in quotes.
    '$(…) inside double quotes': (n) => `token="${rep('$(token=', n)})"`,
    '$(…) inside single quotes': (n) => `token='${rep('$(token=', n)})'`,
    '{{…}} inside double quotes': (n) => `token="${rep('{{token=', n)}}}"`,
    '{{…}} inside single quotes': (n) => `token='${rep('{{token=', n)}}}'`,
    '${…} inside escaped quotes': (n) => `token=\\"${rep('${token=', n)}}\\"`,
    '$(…) as JSON': (n) => `"token": "${rep('$(\\"token\\": ', n)})"`,
    '{{…}} as JSON': (n) => `"token": "${rep('{{token: ', n)}}}"`,
    '${…} with defaults inside double quotes': (n) => `token="${rep('${token:-', n)}}"`,
    'quoted, after a flag': (n) => `--token "${rep('${--token=', n)}}"`,
    'quoted, on the line after the key': (n) => `token:\n  "${rep('${token:', n)}}"\n`,
    'the same after a flag': (n) => `--token ${rep('${--token=', n)}}`,
    'the same on the line after the key': (n) => `token:\n  ${rep('${token:', n)}}\n`,
    'member expressions holding keys': (n) => `token=${rep('a.token=', n)}`,
    'calls holding keys': (n) => `token=${rep('f(token=', n)}`,
    'keys that end a quoted string': (n) => rep('"token=" ', n),
    'keys that end an escaped quoted string': (n) => `"${rep('\\"token=\\" ', n)}"`,
    'keys that end a string inside a string of the other quote': (n) => `'${rep('"token=" ', n)}'`,
    'strings of both quotes opened and never closed': (n) => rep('\'"\\"\\\'\\\\"token=', n),
    'a word with keys in it after a closing quote': (n) => `"token="${rep('a.token=', n)}`,
    'words after closing quotes': (n) => rep('"token="abcdefgh', n),
    'quotes that never close': (n) => rep('token="${ ', n),
    'apostrophes': (n) => `${rep("don't ", n)}token='x'`,
    'keys with nothing after the colon': (n) => rep('token:\n  ', n),
    'keys whose next line is a key': (n) => rep('token:\n  token:', n),
    'long words on the line after the key': (n) => rep(`token:\n  ${'a.'.repeat(40)}\n`, n),
    'mysql commands one after another': (n) => rep('mysql -pa;', n),
    'separators before one mysql -p': (n) => `${rep('; ', n)}mysql -pSECRET`,
    'BEGIN lines without a key': (n) => rep('-----BEGIN PRIVATE KEY-----\n', n),
    'BEGIN lines followed by blank lines': (n) => rep(`-----BEGIN PRIVATE KEY-----${'\n'.repeat(50)}`, n),
    'BEGIN lines followed by headers': (n) => rep('-----BEGIN PRIVATE KEY-----\nA: b\nC: d\n', n),
  };
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(400_000), make(100_000), (text) => redact(text, { emails: true }));
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
});

// Round 6 (D1): this test used to say that nothing inside a stand-in is read, and kept the two
// literal defaults below in clear. What a stand-in holds is read again — four stand-ins deep, no further.
test('S1: what a stand-in holds is read as keys and values only a few stand-ins deep', () => {
  const nested = (depth, value) => `${'token=${'.repeat(depth)}token=${value}${'}'.repeat(depth)}`;
  keeps([nested(5, 'abc123def456'), 'token="${token:-${TOKEN_DEFAULT}}"', 'export API_TOKEN="$(vault read -field=token secret/api)"']);
  masks([
    ['token=${token=${token=abc123def456}}', `token=\${token=\${token=${MASK}}}`],
    [nested(4, 'abc123def456'), nested(4, MASK)],
    ['password=${DB_PASSWORD:-fallback-value}', `password=\${DB_PASSWORD:-${MASK}}`],
    ['token=${A}&password=hunter2hunter2', `token=${MASK}`], ['token=${A} password=hunter2hunter2', `token=\${A} password=${MASK}`],
  ]);
});

test('S2: a credential word that ends a quoted string has no value there', () => {
  keeps([
    'grep -c "token:" notes.md && git push --force origin main',
    'echo "token=" >> .env && cat .env && rm -rf build',
    'url += "&token=" + token;',
    'grep -rn "password=" config/ | head -20 && git push --force origin main',
    "grep -rn 'password=' src/ | xargs rm -f",
    'if (line.startsWith("password=")) continue;',
    "curl \"https://x/y?token=\" -H 'Accept: json'",
    'assert.ok(!url.includes("token="), url);',
    "log.info('checking password:', user.name, 'from', ip)",
    'echo "Enter password:"; read -s PW; curl -u "admin:$PW" https://x',
    'print("api_key =", key)',
    'echo "password: " && read -rs PW && git push --force',
    'echo "pass it with --password " && git push --force origin main',
    'sh -c "grep \\"token:\\" notes.md && git push --force origin main"',
    'I didn\'t find "password=" in the config, so I ran git push --force',
    'curl "https://x/y?token="$TOKEN -o out.json && rm -rf build',
    'export PASSWORD="" && ./deploy.sh --force',
    'cat <<EOF\npassword="\nEOF\nrm -rf /important',
    'the users\' "token:" lines are gone, so I ran git push --force',
    'echo "token=">>.env && rm -rf build',
    "tr -d' ' < f | grep 'password=' | xargs rm -f",
    'print(f\'password=\', pw) or os.remove(path)',
    'echo "token="abc123def456 && git push --force origin main',
  ]);
  // The string the key sits in may itself be inside a string of the other quote, or follow an apostrophe.
  keeps([
    "sh -c 'grep \"token=\" f && rm -rf x'",
    "ssh host 'grep -c \"token:\" notes.md && git push --force origin main'",
    "bash -lc \"grep 'password=' cfg && rm -rf build\"",
    "python3 -c 'import os; print(\"token=\", os.environ.get(\"T\"))' && git push --force",
    "git commit -m 'say what \"token=\" means' && git push --force",
    "jq '.[] | select(.name == \"token:\")' f && rm -rf build",
    "O'Reilly said grep \"token=\" notes && git push --force",
    "the '90s \"token=\" notes && git push --force",
  ]);
  // Quotes do not always pair up on a line — a string opened on the line before, an inch mark, an
  // apostrophe nobody would guess. A quote with a space after it opens no value either way.
  keeps([
    'echo "first line\ntoken=" > f && rm -rf build',
    'echo 5" pipe; grep "token=" f && rm -rf build',
    "ma'am, grep 'password=' src/ | xargs rm -f",
    'export PASSWORD=" " && ./deploy.sh --force',
  ]);
  // A quote that opens a value is still one, also after a string that closed earlier on the line.
  masks([
    ['echo "done" && export PASSWORD="hunter2 hunter2"', `echo "done" && export PASSWORD="${MASK}"`],
    ['curl -d \'{"password": "hunter2hunter2"}\' https://x', `curl -d '{"password": "${MASK}"}' https://x`],
    ["curl -d '{\"password\": \"hunter2 hunter2\", \"user\": \"kim\"}' https://x", `curl -d '{"password": "${MASK}", "user": "kim"}' https://x`],
    ['echo "{\\"password\\": \\"hunter2hunter2\\"}"', `echo "{\\"password\\": \\"${MASK}\\"}"`],
    ["echo 'say \"hi' && export PASSWORD=\"hunter2 hunter2\"", `echo 'say "hi' && export PASSWORD="${MASK}"`],
    ["don't share password='hunter2 hunter2' with anyone", `don't share password='${MASK}' with anyone`],
    ['rg "secret:" -l | xargs sed -i "s/secret: .*/secret: REDACTED/"', `rg "secret:" -l | xargs sed -i "s/secret: ${MASK} REDACTED/"`],
  ]);
  // Where the quote does close a string, what was masked before this rule existed still is: one
  // word that runs up to the same quote — a pair written inside a quoted sentence, or after a
  // stray quote earlier on the line.
  masks([
    ['He wrote "set password="hunter2hunter2" in .env" and left', `He wrote "set password="${MASK}" in .env" and left`],
    ["it was 5' long; password='#hunter2!x'", `it was 5' long; password='${MASK}'`],
    ['a 3.5" disk; token="abc123def456"', `a 3.5" disk; token="${MASK}"`],
    ['"say \\"password=\\"hunter2hunter2\\" now"', `"say \\"password=\\"${MASK}\\" now"`],
  ]);
});

test('S3a: a key with nothing after its colon takes a bare value from the next, indented line — never that line\'s key', () => {
  masks([
    ['password:\n  hunter2hunter2', `password:\n  ${MASK}`],
    ['db:\n  password:\n    hunter2hunter2\n  host: db', `db:\n  password:\n    ${MASK}\n  host: db`],
    ['password: \r\n\thunter2hunter2\r\nuser: app', `password: \r\n\t${MASK}\r\nuser: app`],
    ['password:\n  hunter2hunter2   # rotated in May\nuser: app', `password:\n  ${MASK}   # rotated in May\nuser: app`],
    ['secrets:\n  db_password: hunter2hunter2', `secrets:\n  db_password: ${MASK}`],
    ['secrets:\n  DB_PASSWORD=hunter2hunter2', `secrets:\n  DB_PASSWORD=${MASK}`],
    ['credentials:\n  username: admin\n  password: hunter2hunter2', `credentials:\n  username: admin\n  password: ${MASK}`],
    // Whatever else is on that line: the word is masked as it was before, and only the word.
    ['password:\n  hunter2hunter2 (the old one)\nuser: app', `password:\n  ${MASK} (the old one)\nuser: app`],
    ['password:\n  correct horse battery staple', `password:\n  ${MASK} horse battery staple`],
  ]);
  keeps([
    'secretKeyRef:\n  name: db\n  key: password', 'kind: Secret\nmetadata:\n  name: db-credentials\ntype: Opaque', 'secrets:\n  database:\n    user: app',
    'password:\nsystemctl restart app', 'export PASSWORD=\nsystemctl restart app', 'password:\n  ********', 'password:\n  <password>', 'password:\n  12345678',
    'token:\n\n  hunter2hunter2', 'password:\n  see the mail', 'api_token:\n  secure: "AbCdEf123456"',
  ]);
});

test('S3b: code under a credential key is not a credential — a call or an index, on a name or on a member chain, is left as written', () => {
  keeps([
    'token := c.Query("token")', 'password = getpass.getpass()', 'const token = req.headers["x-token"]', 'secret = os.environ["SECRET"]', 'token: tokenFromEnv(),',
    'const token = getToken();', 'password = input("Password: ")', 'token = request.headers.get("Authorization")', 'token := os.Getenv("TOKEN")', 'SECRET_KEY = os.environ["SECRET_KEY"]',
    'api_key = os.environ["API_KEY"]', 'password=os.getenv("DB_PASSWORD")', 'login(password=get_password(vault))', 'secret = require("./secret")',
    'tokenizer = AutoTokenizer.from_pretrained("bert-base-uncased")', 'password:\n  getpass.getpass()',
  ]);
  // A word of argv is not code, and neither is what a sentence or a quoted string holds.
  masks([
    ['api_key = cfg[0]', `api_key = ${MASK}`],        // round 6 (D2): was kept as code; an index by number is the shape of a secret such as P4ssword[1]
    ['vault login --token s.abcdef123456', `vault login --token ${MASK}`],
    ['cli --token=s.abcdef123456 run', `cli --token=${MASK} run`],
    ['It failed with password=hunter2hunter2.', `It failed with password=${MASK}.`],
    ['foo(password=abc123456)', `foo(password=${MASK})`],
    ['token = "abc.def(ghi)"', `token = "${MASK}"`],
    ['self.password = hunter2hunter2', `self.password = ${MASK}`],
    ['PASSWORD=Summer.2024!', `PASSWORD=${MASK}`],
  ]);
  // Dots alone do not make code: a token written with dots under a key has the shape of a property read.
  masks([
    ['SENDGRID_API_KEY=SG.abc123.def456', `SENDGRID_API_KEY=${MASK}`],
    ['VAULT_TOKEN=hvs.CAESIJabcdef', `VAULT_TOKEN=${MASK}`],
    ['X-Api-Key: abc123.def456.ghi789', `X-Api-Key: ${MASK}`],
    ['password: john.doe', `password: ${MASK}`],
    ['let secret = process.env.SECRET;', `let secret = ${MASK};`],
  ]);
});

test('S3c: -p<text> is a MySQL password only on the mysql command\'s own arguments', () => {
  keeps([
    'cp -pR a b && mysql -e "select 1"', 'ssh -p2222 host && mysqldump db', 'ssh -p2222 host && mysql -e "select 1"', 'mkdir -p/tmp/x; mysql db < x.sql', 'tar -pczf db.tgz dump | mysql db',
    'nmap -p1-65535 host || mariadb -e "select 1"', 'docker run -p3306:3306 mysql:8', 'mysql -e "select 1" && cp -pR a b', 'mysqldump db > out.sql; ssh -p2222 host', 'ssh -p2222 host\nmysql db',
    'mysql -u root -p db', 'mysql -p$MYSQL_PWD db',
  ]);
  masks([
    ['mysql -pSECRET db', `mysql -p${MASK} db`],
    ['cp -pR a b && mysql -pSECRET db', `cp -pR a b && mysql -p${MASK} db`],
    ['ssh -p2222 host mysqldump -pSECRET db > out.sql', `ssh -p2222 host mysqldump -p${MASK} db > out.sql`],
    ['mysqldump -pSECRET db | gzip > out.gz; mariadb -pOTHER1 db', `mysqldump -p${MASK} db | gzip > out.gz; mariadb -p${MASK} db`],
    ['mysql -uroot -pSECRET;ls -la', `mysql -uroot -p${MASK};ls -la`],
    ['mysql -uroot -pSECRET&&ls -la', `mysql -uroot -p${MASK}&&ls -la`],
    ["mysql -u root -p'two; words' db", `mysql -u root -p'${MASK}' db`],
    ['docker exec db \\\n  mysql -uroot -pSECRET app', `docker exec db \\\n  mysql -uroot -p${MASK} app`],
    ['/usr/bin/mysql -pSECRET', `/usr/bin/mysql -p${MASK}`],
    ['I ran (curl -u admin:hunter2), then mysql -phunter2.', `I ran (curl -u admin:${MASK}), then mysql -p${MASK}.`],
  ]);
});

test('S3d: a BEGIN line starts a private key only when key material follows it', () => {
  const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nBKcwggSjAgEAAoIBAQC7';
  keeps([
    'echo "-----BEGIN PRIVATE KEY-----" > note.txt && ls -la && cat README.md',
    'The file must start with -----BEGIN RSA PRIVATE KEY----- and end with -----END RSA PRIVATE KEY-----.',
    'grep -l -- "-----BEGIN OPENSSH PRIVATE KEY-----" ~/.ssh/* && git push --force origin main',
    '-----BEGIN PRIVATE KEY-----',
    'x -----BEGIN PRIVATE KEY----- y\nMIIE\nz',
    '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgk',
  ]);
  masks([
    [`-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\nafter`, `${MASK}\nafter`],
    [`key:\n-----BEGIN PRIVATE KEY-----\n${body} (cut off here)`, `key:\n${MASK}`],
    [`-----BEGIN PRIVATE KEY-----\r\n${body}`, MASK],
    ['{"private_key": "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\nBKcw', `{"private_key": "${MASK}`],
    ['{"k": "-----BEGIN PRIVATE KEY-----\\r\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\r\\n-----END PRIVATE KEY-----\\r\\n"}', `{"k": "${MASK}\\r\\n"}`],
    [`-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,2A1D7F0B9C3E4D5F6A7B8C9D0E1F2A3B\n\n${body}\n-----END RSA PRIVATE KEY-----`, MASK],
    [`-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG v2\nComment: test\n\nlQOYBGV0abcBCADJ3m5x\n=Ab1C`, MASK],
    [`echo "-----BEGIN PRIVATE KEY-----" > note.txt\ncat <<K\n-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\nK`, `echo "-----BEGIN PRIVATE KEY-----" > note.txt\ncat <<K\n${MASK}\nK`],
  ]);
});

// ── S4: a journal line that could not be written is written later ───────────────────────────────
const journalOf = (state) => { try { return fs.readFileSync(path.join(state.home, 'approvals.jsonl'), 'utf8'); } catch { return ''; } };
const decisions = (state) => state.readLog('approvals', 500).map((a) => [a.id, a.decision]);

test('S4: a decision the journal could not take is written on a later heartbeat, and health recovers without another approval', async (t) => {
  const root = tmpDir('centaur-claude-');
  const [session] = one();
  writeTree(root, [session]);
  const app = await runTower({ port: 0, home: tmpDir('centaur-home-'), root: [root], quiet: true, heartbeatMs: 40 });
  t.after(() => app.stop());
  const headers = { 'x-centaur-token': app.token, 'content-type': 'application/json' };
  const health = async () => (await (await fetch(`${app.base}/api/health`, { headers })).json()).state;
  const journal = path.join(app.state.home, 'approvals.jsonl');
  const a = app.desk.requestApproval(gateRequest(session.id));
  fs.mkdirSync(journal);                                   // nothing can be appended to it now
  assert.equal((await fetch(`${app.base}/api/approvals/${a.id}`, { ...post({ decision: 'deny', note: '메인 브랜치입니다', shownLength: a.command.length }), headers })).status, 200);
  const failing = await health();
  assert.equal(failing.writable, false);
  assert.match(failing.lastError, /approvals\.jsonl/);
  await new Promise((r) => setTimeout(r, 150));            // heartbeats later it still cannot be written, and health still says so
  assert.equal((await health()).writable, false);

  fs.rmdirSync(journal);                                   // there is room again; nobody decides anything
  await waitFor(async () => (await health()).writable);
  assert.deepEqual(await health(), { writable: true, lastError: null, found: true, foundError: null });
  assert.deepEqual(decisions(app.state), [[a.id, 'deny']], 'the decision is in the journal after all');
});

test('S4 desk: lines wait in the order they were decided, at most 100 of them, and a line cut short by a full volume does not swallow the next', async () => {
  const now = { t: 1_000_000 };
  const state = new State(tmpDir('centaur-home-'), () => now.t);
  const desk = new Desk({ state, clock: () => now.t });
  const decide = (on, i) => { now.t += 1; const a = on.requestApproval(gateRequest(`sess-${i}`)); on.decideApproval(a.id, i % 2 ? 'allow' : 'deny'); return a.id; };
  const first = decide(desk, 0);
  assert.deepEqual([decisions(state), state.writeHealth().writable], [[[first, 'deny']], true]);

  // A volume that fills up in the middle of a line: half of it is written, then the write fails.
  const real = fs.appendFileSync;
  let full = true;
  const torn = (file, data, ...rest) => {
    if (!full || !String(file).endsWith('approvals.jsonl')) return real(file, data, ...rest);
    real(file, String(data).slice(0, Math.floor(String(data).length / 2)), ...rest);
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
  await patched(fs, 'appendFileSync', torn, async () => {
    const second = decide(desk, 1);
    assert.equal(desk.getApproval(second).decision, 'allow', 'the decision stands');
    assert.match(state.writeHealth().lastError, /approvals\.jsonl: ENOSPC/);
    desk.flushJournal();                                   // a heartbeat while the volume is still full
    assert.equal(state.writeHealth().writable, false);
    full = false;
    const third = decide(desk, 2);                         // the next decision goes behind the one that waits
    assert.deepEqual([decisions(state), state.writeHealth()], [[[first, 'deny'], [second, 'allow'], [third, 'deny']], { writable: true, lastError: null }]);
  });

  // With nothing writable for a long time only the newest 100 wait; health says so until they are written.
  const blocked = new State(tmpDir('centaur-home-'), () => now.t);
  const busy = new Desk({ state: blocked, clock: () => now.t });
  fs.mkdirSync(path.join(blocked.home, 'approvals.jsonl'));
  const ids = Array.from({ length: 130 }, (_, i) => decide(busy, i));
  assert.equal(blocked.writeHealth().writable, false);
  fs.rmdirSync(path.join(blocked.home, 'approvals.jsonl'));
  busy.flushJournal();
  assert.deepEqual([decisions(blocked).map(([id]) => id), blocked.writeHealth()], [ids.slice(-100), { writable: true, lastError: null }]);
  busy.flushJournal();
  assert.equal(decisions(blocked).length, 100, 'nothing is written twice');

  // A desk that only shows the journals never writes them.
  const before = journalOf(blocked);
  new Desk({ state: blocked, readOnly: true }).flushJournal();
  assert.equal(journalOf(blocked), before);
});

// ── S5: only the hand-off address itself spends it ──────────────────────────────────────────────
// Since D32 the launcher gets a one-time ticket instead of /open/<nonce>: a claim in the wrong shape must not spend it either.
test('S5: a claim in the wrong shape is refused without spending the ticket', async (t) => {
  const { tower, base } = await boot(t);
  const { ticket } = tower.auth.mintTicket('page', { ttlMs: 30_000, by: 'launcher' });
  const wrongs = [
    ['the ticket with more after it', '/api/claim', { method: 'POST', headers: { 'x-centaur-ticket': `${ticket}x` } }, 401],
    ['the ticket cut short', '/api/claim', { method: 'POST', headers: { 'x-centaur-ticket': ticket.slice(0, -1) } }, 401],
    ['a path under the claim', '/api/claim/x', { method: 'POST', headers: { 'x-centaur-ticket': ticket } }, 401],
    ['the ticket in the address', `/api/claim?ticket=${ticket}`, { method: 'POST' }, 401],
    ['a GET', '/api/claim', { headers: { 'x-centaur-ticket': ticket } }, 401],
    ['from another origin', '/api/claim', { method: 'POST', headers: { 'x-centaur-ticket': ticket, origin: 'https://evil.example.com' } }, 403],
  ];
  for (const [what, p, init, status] of wrongs) assert.equal((await fetch(base + p, { redirect: 'manual', ...init })).status, status, what);
  const claim = () => fetch(`${base}/api/claim`, { method: 'POST', headers: { 'x-centaur-ticket': ticket } });
  const res = await claim();
  assert.deepEqual([res.status, (await res.json()).token], [200, TOKEN], 'the ticket still works after the wrong ones');
  assert.equal((await claim()).status, 410, 'and only once');
});

// ── S6: an option that takes a value takes one ──────────────────────────────────────────────────
test('S6 parseArgs: an option that takes a value is not given the next option, and a number is a whole number in range', () => {
  const refused = (argv, spec, said) => assert.throws(() => parseArgs(argv, spec), (err) => { assert.ok(err instanceof UsageError, String(err)); assert.equal(err.message, said); return true; });
  refused(['--home', '--no-auth'], OPTIONS.tower, 'option --home needs a value');
  refused(['--out', '--demo'], OPTIONS.snapshot, 'option --out needs a value');
  refused(['--port', '--open'], OPTIONS.tower, 'option --port needs a value');
  refused(['--root', '-x'], OPTIONS.doctor, 'option --root needs a value');
  refused(['--allow-host'], OPTIONS.demo, 'option --allow-host needs a value');
  refused(['--days', '-1'], OPTIONS.tower, 'option --days needs a value');
  for (const bad of ['70000', '65536', '7373.5', '1e3', '0x10', 'http', '', ' 80', '-1']) refused([`--port=${bad}`], OPTIONS.tower, `option --port must be a whole number from 0 to 65535, not "${bad}"`);
  refused(['--port', 'abc'], OPTIONS.demo, 'option --port must be a whole number from 0 to 65535, not "abc"');
  for (const bad of ['1.5', 'week', '', '-3', '1e2']) refused([`--days=${bad}`], OPTIONS.doctor, `option --days must be a whole number, 0 or more, not "${bad}"`);
  refused(['--days', 'x'], OPTIONS.snapshot, 'option --days must be a whole number, 0 or more, not "x"');
  // An option that takes one of a few words takes no other.
  for (const bad of ['some', '', 'ALL']) refused([`--checks=${bad}`], OPTIONS.watch, `option --checks takes proof or all, not "${bad}"`);
  refused(['--checks', 'x'], OPTIONS.cockpit, 'option --checks takes proof or all, not "x"');
  refused(['--bell', 'z'], OPTIONS.cockpit, 'option --bell takes needs, all or off, not "z"');
  for (const [option, words] of [['checks', ['proof', 'all']], ['bell', ['needs', 'all', 'off']]]) for (const word of words) assert.deepEqual(parseArgs([`--${option}`, word], OPTIONS.cockpit), { _: [], [option]: word });
  // What was accepted before still is, and comes back as it was typed.
  assert.deepEqual(parseArgs(['--port', '0', '--days', '0', '--home', 'h', '--root=-odd-name', '--host', '::'], OPTIONS.tower), { _: [], port: '0', days: '0', home: 'h', root: ['-odd-name'], host: '::' });
  assert.deepEqual(parseArgs(['--port=65535', '--days', '3650'], OPTIONS.demo), { _: [], port: '65535', days: '3650' });
  assert.deepEqual(parseArgs(['--anything', '--goes'], { booleans: ['x'] }), { _: [], anything: '--goes' }, 'without a list of values nothing is refused, as before');
});

test('S6: the command line stops with one line and exit code 2 instead of starting something else', () => {
  for (const [args, said] of [
    [['tower', '--home', '--no-auth'], 'centaur tower: option --home needs a value'],
    [['snapshot', '--out', '--demo'], 'centaur snapshot: option --out needs a value'],
    [['tower', '--port', '--open'], 'centaur tower: option --port needs a value'],
    [['tower', '--port', '70000'], 'centaur tower: option --port must be a whole number from 0 to 65535, not "70000"'],
    [['demo', '--port', 'abc'], 'centaur demo: option --port must be a whole number from 0 to 65535, not "abc"'],
    [['doctor', '--days', '1.5'], 'centaur doctor: option --days must be a whole number, 0 or more, not "1.5"'],
    [['snapshot', '--demo', '--days', 'x'], 'centaur snapshot: option --days must be a whole number, 0 or more, not "x"'],
  ]) {
    const r = cli(args);
    assert.deepEqual([r.status, r.signal, r.out], [2, null, ''], `${args.join(' ')}: ${r.err}`);
    assert.equal(r.err, `${said} — see centaur --help\n`);
    assert.deepEqual(fs.readdirSync(r.cwd), [], `${args.join(' ')} wrote nothing`);
  }
});

// ── S7: a search says when it stopped early ─────────────────────────────────────────────────────
test('S7: GET /api/search answers { hits, truncated }', async (t) => {
  const many = () => Array.from({ length: 8 }, (_, i) => { const f = fake().prompt(`환불 정책 ${i}`); for (let n = 0; n < 12; n += 1) f.say(`환불 금액을 다시 계산합니다 ${n}`); return f.end('끝'); });
  const { api, sessions } = await boot(t, { build: many });
  const found = await (await api(`/api/search?q=${encodeURIComponent('환불')}`)).json();
  assert.deepEqual([Array.isArray(found), Array.isArray(found.hits), found.truncated, found.hits.length > 0], [false, true, true, true]);
  assert.ok(sessions.some((s) => s.id === found.hits[0].id));
  assert.deepEqual(await (await api('/api/search?q=zzzz')).json(), { hits: [], truncated: false });
  assert.deepEqual(await (await api('/api/search')).json(), { hits: [], truncated: false });
});

// ── S8: doctor says how live status is known ────────────────────────────────────────────────────
test('S8: where process start times cannot be compared, doctor says live status from the registry is inferred', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [fake().prompt('x').pending('Bash', { command: 'npm test' }).live('busy')]);
  const registry = async () => JSON.parse((await captured('log', () => runDoctor({ root: [root], home: tmpDir('centaur-home-'), json: true }))).join('\n')).checks.find((c) => c.name === 'Session registry');
  // A machine without /proc (macOS, Windows): this process has no pid namespace to name and no start time to read.
  const readlink = fs.readlinkSync;
  const noProc = (file, ...rest) => { if (String(file).startsWith('/proc/')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return readlink(file, ...rest); };
  const elsewhere = await patched(fs, 'readlinkSync', noProc, registry);
  assert.equal(elsewhere.level, 'ok');
  assert.match(elsewhere.detail, /live status is inferred/);
  assert.doesNotMatch(elsewhere.detail, /is observed/);
  assert.match(elsewhere.detail, /start times cannot be compared/);
  if (fs.existsSync('/proc/self/ns/pid')) {
    const here = await registry();
    assert.match(here.detail, /live status is observed/);
    assert.doesNotMatch(here.detail, /inferred/);
  }
});

// ── S9: the demo fleet shows the new kinds of turn ──────────────────────────────────────────────
test('S9: the demo fleet has a workflow running behind a working session and a turn that a finished background task started — on the same board', async () => {
  const root = tmpDir('centaur-claude-');
  const state = new State(tmpDir('centaur-home-'), () => T0);
  const desk = new Desk({ state, clock: () => T0 });
  writeDemo(root, desk, state, T0);
  const index = new Index({ roots: [root], state, desk, now: () => T0, isAlive: () => true, procStartOf: () => null });
  await index.scan();
  const rows = index.overview().sessions;
  // The board the browser tests know: state, reason, evidence and what calls for attention, session by session.
  assert.deepEqual(rows.map((r) => [Number(r.id[0]), r.status.state, r.status.reason, r.status.basis, r.evidence, r.attention.map((a) => a.code)]), [
    [1, 'needs_you', 'question', 'observed', 'verified', ['question']],
    [6, 'needs_you', 'approval', 'observed', 'verified', ['approval']],
    [4, 'working', 'busy', 'observed', 'failing', ['error_loop']],
    [7, 'working', 'busy', 'observed', 'verified', ['context_high']],
    [2, 'working', 'busy', 'observed', 'stale', []],
    [5, 'your_turn', 'turn_done', 'observed', 'stale', ['review', 'unverified']],
    [3, 'your_turn', 'turn_done', 'observed', 'verified', ['review']],
    [9, 'idle', 'interrupted', 'observed', 'none', ['interrupted']],
    [1, 'idle', 'parked', 'observed', 'verified', []],          // 10: yesterday's long day in a worktree (phase 2, see jobs.test.js)
    [8, 'idle', 'reviewed', 'observed', 'verified', []],
  ]);
  const details = await Promise.all(rows.map((r) => index.detail(r.id)));
  const running = details.filter((d) => d.background.some((b) => b.tool === 'Workflow' && b.status === 'running'));
  assert.deepEqual(running.map((d) => d.status.state), ['working'], 'one session has a workflow run in the background, and it is a working one');
  const [run] = running[0].background;
  assert.deepEqual(running[0].agents.filter((a) => a.workflow === run.runId).map((a) => a.status).sort(), ['completed', 'running']);
  // The long day in a worktree (10) wakes on every kind of background work; jobs.test.js tells it. These are the nightly ETL and
  // the weekly report, whose subagent handed its result back.
  const woken = details.filter((d) => d.story.turns.some((turn) => turn.wake) && !d.cwd.includes('/.claude/worktrees/'));
  assert.deepEqual(woken.map((d) => [d.status.state, d.story.turns.map((turn) => turn.wake)]), [['your_turn', [null, 'task_done']], ['idle', [null, null, 'peer']]]);
  assert.match(woken[0].story.turns.at(-1).final.text, /^증분 적재로 전환했습니다/, 'the report is still the last thing it said');
  assert.deepEqual(woken[0].agents.map((a) => [a.background, a.status]), [[true, 'completed']], 'the task that reported back is there, finished');
});

// ── S10: a refusal carries a code the page can word in its own language ─────────────────────────
const refusal = async (res) => [res.status, await res.json()];

test('S10: refusals the page can meet carry a stable code next to the text', async (t) => {
  const { api, hook, watch, desk, sessions } = await boot(t);
  const id = sessions[0].id;
  assert.deepEqual(await refusal(await api(`/api/sessions/${id}/directives`, post({ text: 'x'.repeat(4001) }))), [400, { error: 'directive is longer than 4000 characters', code: 'too_long', limit: 4000 }]);
  assert.deepEqual(await refusal(await api(`/api/sessions/${id}/northstar`, { method: 'PUT', body: JSON.stringify({ text: 'x'.repeat(2001) }) })), [400, { error: 'north star is longer than 2000 characters', code: 'too_long', limit: 2000 }]);
  assert.deepEqual(await refusal(await api(`/api/sessions/${id}/northstar/confirm`, post({}))), [404, { error: 'nothing is pinned for this session', code: 'not_pinned' }]);
  for (const call of [api('/api/sessions/nobody'), api('/api/sessions/nobody/directives', post({ text: 'x' })), api('/api/sessions/nobody/raw')]) {
    assert.deepEqual(await refusal(await call), [404, { error: 'unknown session', code: 'unknown_session' }]);
  }
  await watch();
  const a = desk.requestApproval(gateRequest(id));
  assert.deepEqual(await refusal(await api(`/api/approvals/${a.id}`, post({ decision: 'deny' }))), [409, { error: 'the decision does not say how much of the command was shown', code: 'shown_unknown', length: a.command.length }], 'the page, too, says what it showed');
  assert.deepEqual(await refusal(await api(`/api/approvals/${a.id}`, post({ decision: 'allow', shownLength: 3 }))), [409, { error: 'an allow needs the whole command on screen', code: 'not_shown', length: a.command.length }]);
  assert.equal((await api(`/api/approvals/${a.id}`, post({ decision: 'deny', shownLength: a.command.length }))).status, 200);
  assert.deepEqual(await refusal(await api(`/api/approvals/${a.id}`, post({ decision: 'allow', shownLength: a.command.length }))), [409, { error: `approval ${a.id} is not pending`, code: 'not_pending', decidedBy: 'page', decision: 'deny' }]);
  assert.deepEqual(await refusal(await api('/api/approvals/never-asked', post({ decision: 'allow' }))), [409, { error: 'approval never-asked is not pending', code: 'not_pending' }]);
  for (let i = 0; i < 3; i += 1) assert.equal((await hook('/hook/approval', gateRequest(id))).status, 201);
  assert.deepEqual(await refusal(await hook('/hook/approval', gateRequest(id))), [429, { error: '3 approvals are already waiting for this session', code: 'limit' }]);
  assert.deepEqual(await refusal(await hook('/hook/approval', gateRequest('ghost'))), [404, { error: 'unknown session', code: 'unknown_session' }]);
  assert.deepEqual(await refusal(await hook('/hook/approval', gateRequest(id, { command: 'x'.repeat(60_001) }))), [413, { error: 'the command is longer than 60000 characters', code: 'too_long', limit: 60_000 }]);
  // A refusal that has no code of its own is as it was.
  assert.deepEqual(await refusal(await api(`/api/sessions/${id}/directives`, post({ text: ' ' }))), [400, { error: 'directive text is empty' }]);
});

test('S10: a tower over a desk that only shows the journals refuses to queue, pin or confirm, and says so with a code', async (t) => {
  const { api, sessions, state } = await boot(t, { desk: (st, now) => new Desk({ state: st, clock: now, readOnly: true }) });
  const id = sessions[0].id;
  const logged = await captured('error', async () => {
    for (const call of [() => api(`/api/sessions/${id}/directives`, post({ text: '테스트부터' })), () => api(`/api/sessions/${id}/northstar`, { method: 'PUT', body: JSON.stringify({ text: '목표' }) }), () => api(`/api/sessions/${id}/northstar/confirm`, post({}))]) {
      assert.deepEqual(await refusal(await call()), [403, { error: 'this desk is read-only', code: 'read_only' }]);
    }
  });
  assert.deepEqual(logged, [], 'a refusal is not logged as a failure of the tower');
  assert.deepEqual([state.read(id, 'directives'), state.read(id, 'northstar')], [null, null]);
});

// ── S11: what the header comments say about how hooks reach the desk ────────────────────────────
test('S11: the desk and the state directory say hooks reach the desk over HTTP on the address the tower bound', () => {
  for (const file of ['src/store/desk.js', 'src/store/state.js']) {
    const header = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\nimport ')[0].replace(/\n\/\/ ?/g, ' ');
    assert.doesNotMatch(header, /over loopback/, file);
    assert.ok(header.includes('over HTTP on the address the tower bound'), `${file}: ${header}`);
  }
});
