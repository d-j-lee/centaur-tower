#!/usr/bin/env node
// security-3 — what `centaur snapshot` writes with its default masking must not carry the
// credentials a normal session touches.
//
//   node security-3.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a debugging session held a config with "api_key"/"password"
// in JSON, a postgres://user:pw@host URL, `curl -u user:pw`, `Authorization: Basic …`, a Stripe
// sk_live_ key, a Google AIza key, a GitLab glpat- token, `vault login --token …`, and a private key
// in a heredoc. `centaur snapshot` printed "credentials masked" and the file held all of them: the
// key=value rule could not cross a quoted key or a space, there was no rule for the others, and the
// command was cut to 600 characters before masking, so the key's END line — which the rule needed —
// was gone.
//
// What the script does on any checkout:
//   1. writes two fabricated sessions (with the checkout's own src/demo/fabricate.js): the audit's
//      fixture as it was, and one that carries each further shape as a Bash command, a sentence of
//      the assistant, or the first line of a command's output;
//   2. runs that checkout's `bin/centaur.js snapshot` twice — with --no-redact (to learn which planted
//      secrets reach the file at all) and with the default masking — and looks for each secret in
//      the file (in the raw HTML and in the strings of the embedded data);
//   3. also passes each text to the checkout's src/core/redact.js `redact`, which is what the
//      snapshot applies to every string: the audit's eleven unit strings are checked that way,
//      exactly as written there.
// A secret counts as leaked when it is readable in the masked snapshot, or in what redact() returns.
//
//   the finding's inputs   the eleven unit strings that leaked, the clipped OPENSSH key, the fixture's
//                          five credentials and its RSA key body
//   held                   shapes that were masked at the audit and must still be (with a real-sized key)
//   variations             the same credentials written the other common ways (camelCase key, value
//                          with spaces, other URL schemes, --user, bundled -su, header quoting, sk_test,
//                          key in a URL, --token=, `vault login <token>`, `aws configure set`, other key
//                          types, CRLF, JSON-escaped)
//   noted, not judged      other formats the finding does not name (printed with LEDGER_VERBOSE=1)
//
// What differs between the trees: nothing in how the script drives them — `snapshot --root --home
// --out [--no-redact]`, `redact(text)` and FakeSession/writeTree exist in both. 0851be3 says
// "credentials masked" on stdout, later trees "known credential patterns masked"; the line is quoted, not judged.
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3).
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
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp };
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
const children = new Set();

let said = false;
function finish(word, text) {
  if (said) return;
  said = true;
  for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => { finish('UNDECIDED', 'the script did not finish within 80 seconds'); }, 80_000).unref();
// Nothing that goes wrong in the harness may end as anything but UNDECIDED.
process.on('uncaughtException', (err) => { finish('UNDECIDED', `the harness failed: ${err?.message ?? err}`); });
process.on('unhandledRejection', (err) => { finish('UNDECIDED', `the harness failed: ${err?.message ?? err}`); });

function cli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env: childEnv, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let out = ''; let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { children.delete(child); resolve({ code: -1, out, err: String(e) }); });
    child.on('close', (code) => { children.delete(child); resolve({ code, out, err }); });
  });
}

// ── secrets that are unique, so finding one in a file says which case it came from ──────────────────
let seed = 20261201;
const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const tag = (n) => Array.from({ length: n }, () => ALNUM[(next() >> 8) % ALNUM.length]).join('');
const pw = () => `S3cret${tag(10)}`;
const b64 = () => Buffer.from(`admin:${tag(14)}`).toString('base64').replace(/=+$/, '');
const clipped = (text, max = 600) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);     // what the session model does to a command
/** A private-key block of 24 unique 64-character lines. */
function keyBlock(kind, { headers = '', eol = '\n', escaped = false } = {}) {
  const lines = Array.from({ length: 24 }, () => `MIIEvQ${tag(58)}`);
  const nl = escaped ? '\\n' : eol;
  return { text: `-----BEGIN ${kind}-----${nl}${headers}${lines.join(nl)}${nl}-----END ${kind}-----`, lines };
}

/** @type {{name:string, group:string, text:string, secrets:string[], where?:string, direct?:string}[]} */
const CASES = [];
const add = (group, name, text, secrets, where = 'command') => CASES.push({ group, name, text, secrets: [].concat(secrets), where });

// The audit's unit strings, exactly as its redact.mjs had them (several share a secret, so these are not planted in a session).
const unit = (group, name, text, ...secrets) => CASES.push({ group, name, text, secrets, where: 'unit' });
unit('finding', 'JSON "api_key"/"password"', '{"api_key": "abcdef1234567890", "password": "hunter2hunter2"}', 'abcdef1234567890', 'hunter2hunter2');
unit('finding', 'compact JSON "password"', '{"password":"hunter2hunter2"}', 'hunter2hunter2');
unit('finding', 'Python dict \'secret\'', "{'secret': 'abcdef1234567890'}", 'abcdef1234567890');
unit('finding', 'quoted value with spaces', 'DB_PASSWORD="correct horse battery"', 'correct horse battery', 'horse battery');
unit('finding', 'postgres://user:pw@host', 'postgres://admin:S3cretPass99@db.internal:5432/prod', 'S3cretPass99');
unit('finding', 'curl -u user:pw', 'curl -u admin:S3cretPass99 https://x.example/api', 'S3cretPass99');
unit('finding', 'Authorization: Basic', 'Authorization: Basic YWRtaW46UzNjcmV0UGFzczk5', 'YWRtaW46UzNjcmV0UGFzczk5');
unit('finding', 'Stripe sk_live_', 'sk_live_51H8abcdefghijklmnopqrstuv', 'sk_live_51H8abcdefghijklmnopqrstuv');
unit('finding', 'Google AIza', 'AIzaSyA1234567890abcdefghijklmnopqrstuvw', 'AIzaSyA1234567890abcdefghijklmnopqrstuvw');
unit('finding', 'GitLab glpat-', 'glpat-abcdefghij1234567890', 'glpat-abcdefghij1234567890');
unit('finding', 'vault login --token value', 'vault login --token hvs.CAESIabcdefghijklmnop', 'hvs.CAESIabcdefghijklmnop');
{
  const body = Array.from({ length: 25 }, (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj${i}`);
  unit('finding', 'OPENSSH key in a heredoc, cut at 600', clipped(`ssh-add - <<'K'\n-----BEGIN OPENSSH PRIVATE KEY-----\n${body.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\nK`), ...body.slice(0, 8));
}
unit('held', 'export API_KEY=', 'export API_KEY=abcdef123456', 'abcdef123456');
unit('held', 'DB_PASSWORD="…"', 'DB_PASSWORD="hunter2hunter2"', 'hunter2hunter2');
unit('held', 'YAML password:', 'password: hunter2hunter2', 'hunter2hunter2');
unit('held', 'Authorization: Bearer', 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345', 'abcdefghijklmnopqrstuvwxyz012345');
unit('held', 'X-Api-Key header', 'curl -H "X-Api-Key: abcdef1234567890abcdef"', 'abcdef1234567890abcdef');
unit('held', 'aws_secret_access_key = …', 'aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
unit('held', 'AWS_SECRET_ACCESS_KEY=', 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
unit('held', '--password=', 'mysql -u root --password=hunter2hunter2 db', 'hunter2hunter2');
unit('held', 'npm _authToken', '//registry.npmjs.org/:_authToken=npm_abcdefghijklmnopqrstuvwxyz0123456789', 'npm_abcdefghijklmnopqrstuvwxyz0123456789');
unit('noted', 'the audit\'s toy PEM (7 characters of body)', '-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\ndef\n-----END RSA PRIVATE KEY-----', 'MIIEabc');
{ const k = keyBlock('RSA PRIVATE KEY'); add('held', 'a complete RSA key', `cat > id_rsa <<'K'\n${k.text.split('\n').slice(0, 6).join('\n')}\n-----END RSA PRIVATE KEY-----\nK`, k.lines.slice(0, 5)); }

// ── variations: the same credentials, written the other common ways ─────────────────────────────────
{ const k = tag(20); add('variation', 'JSON "apiKey" (camelCase)', `echo '{"apiKey": "${k}"}' > config.json`, k); }
{ const k = tag(20); add('variation', 'pretty JSON "client_secret"', `cat > oauth.json <<'J'\n{\n  "client_id": "app-1",\n  "client_secret": "${k}"\n}\nJ`, k); }
{ const k = pw(); add('variation', 'JSON inside a string (escaped quotes)', `curl -s -d "{\\"user\\": \\"admin\\", \\"password\\": \\"${k}\\"}" https://x.example/login`, k); }
{ const k = pw(); add('variation', 'Python dict \'password\'', `python3 -c "cfg = {'user': 'admin', 'password': '${k}'}; print(len(cfg))"`, k); }
{ const k = tag(6); add('variation', 'YAML value with spaces', `cat > compose.override.yml <<'Y'\nservices:\n  db:\n    environment:\n      password: "correct ${k} battery"\nY`, [`correct ${k} battery`, `${k} battery`]); }
{ const k = tag(6); add('variation', 'JSON value with spaces', `{"db": {"user": "admin", "password": "correct ${k} battery"}}`, [`correct ${k} battery`, `${k} battery`], 'output'); }
{ const k = tag(6); add('variation', 'single-quoted env value with spaces', `export DB_PASSWORD='correct ${k} battery' && ./migrate.sh`, [`correct ${k} battery`, `${k} battery`]); }
{ const k = tag(20); add('variation', 'TOML api_key = "…"', `The settings file says api_key = "${k}" today.`, k, 'say'); }
{ const k = pw(); const j = tag(20); add('variation', 'JS object literal', `node -e 'const cfg = { apiKey: "${j}", secret: "${k}" }; run(cfg)'`, [j, k]); }
{ const k = pw(); add('variation', 'mysql:// URL', `mysqldump --result-file=out.sql mysql://root:${k}@127.0.0.1:3306/app`, k); }
{ const k = pw(); add('variation', 'mongodb+srv:// URL', `mongosh "mongodb+srv://app:${k}@cluster0.example.mongodb.net/db?retryWrites=true"`, k); }
{ const k = pw(); add('variation', 'redis:// URL without a user', `redis-cli -u redis://:${k}@cache.internal:6379/0 ping`, k); }
{ const k = pw(); add('variation', 'https:// clone URL with a password', `git clone https://deploy:${k}@git.example.com/org/repo.git`, k); }
{ const k = `p@ss${tag(8)}`; add('variation', 'URL password that contains @', `psql postgres://admin:${k}@db.internal:5432/prod -c "select 1"`, [k, k.slice(2)]); }
{ const k = pw(); add('variation', 'DATABASE_URL=postgres://…', `DATABASE_URL=postgres://admin:${k}@db.internal:5432/prod npm run migrate`, k); }
{ const k = pw(); add('variation', 'URL credentials inside JSON', `{"dsn": "postgresql://admin:${k}@db.internal/prod"}`, k, 'output'); }
{ const k = pw(); add('variation', 'amqps:// URL', `The worker connects to amqps://svc:${k}@mq.internal:5671/vhost.`, k, 'say'); }
{ const k = pw(); add('variation', 'curl --user user:pw', `curl --user admin:${k} https://x.example/api`, k); }
{ const k = tag(6); add('variation', 'curl -u with a quoted password with spaces', `curl -u 'admin:S3cret ${k} 99' https://x.example/api`, [`S3cret ${k} 99`, `${k} 99`]); }
{ const k = pw(); add('variation', 'curl -uuser:pw (no space)', `curl -uadmin:${k} https://x.example/api`, k); }
{ const k = pw(); add('variation', 'curl -su user:pw (-u bundled with -s)', `curl -su admin:${k} https://x.example/api`, k); }
{ const k = pw(); add('variation', 'curl -sSu user:pw (-u bundled with -sS)', `curl -sSu admin:${k} https://x.example/api`, k); }
{ const k = pw(); add('variation', 'curl URL … -u user:pw (flag last)', `curl https://x.example/api -u admin:${k}`, k); }
{ const k = pw(); add('variation', 'curl -u on a continued line', `curl -s \\\n  -u admin:${k} \\\n  https://x.example/api`, k); }
{ const k = pw(); add('variation', 'wget --password=', `wget --user=admin --password=${k} https://x.example/f.tgz`, k); }
{ const k = b64(); add('variation', 'curl -H \'Authorization: Basic …\'', `curl -H 'Authorization: Basic ${k}' https://x.example/api`, k); }
{ const k = b64(); add('variation', 'JSON header "Authorization": "Basic …"', `{"headers": {"Authorization": "Basic ${k}"}}`, k, 'output'); }
{ const k = b64(); add('variation', 'authorization: basic (lower case)', `The proxy logged authorization: basic ${k} for that call.`, k, 'say'); }
{ const k = b64(); add('variation', 'Proxy-Authorization: Basic', `curl -H "Proxy-Authorization: Basic ${k}" https://x.example/api`, k); }
{ const k = `sk_test_51H8${tag(22)}`; add('variation', 'Stripe sk_test_', `stripe charges list --api-key ${k}`, k); }
{ const k = `rk_live_51H8${tag(22)}`; add('variation', 'Stripe rk_live_', `The restricted key ${k} is the one in CI.`, k, 'say'); }
{ const k = `sk_live_51H8${tag(22)}`; add('variation', 'Stripe key in a sentence', `The Stripe key is ${k}, rotate it.`, k, 'say'); }
{ const k = `sk_live_51H8${tag(22)}`; add('variation', 'STRIPE_KEY=sk_live_…', `STRIPE_KEY=${k} node charge.js`, k); }
{ const k = `AIzaSy${tag(33)}`; add('variation', 'Google key in a URL', `curl "https://maps.googleapis.com/maps/api/geocode/json?address=x&key=${k}"`, k); }
{ const k = `AIzaSy${tag(33)}`; add('variation', 'GOOGLE_MAPS_KEY=AIza…', `GOOGLE_MAPS_KEY=${k} npm run build`, k); }
{ const k = `glpat-${tag(20)}`; add('variation', 'GitLab token in a clone URL', `git clone https://oauth2:${k}@gitlab.example.com/group/project.git`, k); }
{ const k = `glpat-${tag(20)}`; add('variation', 'PRIVATE-TOKEN: glpat-…', `curl -H "PRIVATE-TOKEN: ${k}" https://gitlab.example.com/api/v4/projects`, k); }
{ const k = `hvs.CAESI${tag(18)}`; add('variation', 'vault login --token=value', `vault login --token=${k}`, k); }
{ const k = `hvs.CAESI${tag(18)}`; add('variation', 'vault login token=value', `vault login token=${k}`, k); }
{ const k = `hvs.CAESI${tag(18)}`; add('variation', 'vault login <token> (the token as the argument, as Vault documents it)', `vault login ${k}`, k); }
{ const k = `hvs.CAESI${tag(18)}`; add('variation', 'X-Vault-Token header', `curl -H "X-Vault-Token: ${k}" https://vault.internal/v1/sys/health`, k); }
{ const k = pw(); add('variation', '--password value (space)', `mysql -u root --password ${k} app`, k); }
{ const k = tag(20); add('variation', '--api-key value (space)', `datadog-ci sourcemaps upload ./dist --api-key ${k}`, k); }
{ const k = tag(20); add('variation', '--token "value" (quoted)', `gh api --token "${k}" /user`, k); }
{ const k = pw(); add('variation', 'mysql -pSECRET', `mysql -u root -p${k} app`, k); }
{ const k = `wJalr${tag(8)}/K7MDENG/${tag(18)}`; add('variation', 'aws configure set aws_secret_access_key value', `aws configure set aws_secret_access_key ${k}`, k); }
{ const k = `wJalr${tag(8)}/K7MDENG/${tag(18)}`; add('variation', '~/.aws/credentials written by heredoc', `cat > ~/.aws/credentials <<'C'\n[default]\naws_access_key_id = AKIAIOSFODNN7EXAMPLE\naws_secret_access_key = ${k}\nC`, k); }
{ const k = `wJalr${tag(8)}/K7MDENG/${tag(18)}`; add('variation', 'JSON "SecretAccessKey"', `{"AccessKeyId": "ASIAIOSFODNN7EXAMPLE", "SecretAccessKey": "${k}", "Expiration": "2026-12-01T00:00:00Z"}`, k, 'output'); }
for (const kind of ['RSA PRIVATE KEY', 'EC PRIVATE KEY', 'PRIVATE KEY', 'ENCRYPTED PRIVATE KEY']) {
  const k = keyBlock(kind);
  add('variation', `${kind} in a heredoc, cut at 600`, `cat > deploy.pem <<'K'\n${k.text}\nK`, k.lines.slice(0, 7));
}
{ const k = keyBlock('RSA PRIVATE KEY', { headers: 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF\n\n' }); add('variation', 'passphrase-protected RSA key (Proc-Type headers), cut at 600', `cat > deploy.pem <<'K'\n${k.text}\nK`, k.lines.slice(0, 6)); }
{ const k = keyBlock('PGP PRIVATE KEY BLOCK', { headers: 'Version: GnuPG v2\n\n' }); add('variation', 'PGP private key block, cut at 600', `gpg --import <<'K'\n${k.text}\nK`, k.lines.slice(0, 7)); }
{ const k = keyBlock('PRIVATE KEY', { escaped: true }); add('variation', 'service-account JSON (key with \\n), cut at 600', `echo '{"type":"service_account","private_key":"${k.text}\\n"}' > sa.json`, k.lines.slice(0, 6)); }
{ const k = keyBlock('RSA PRIVATE KEY', { eol: '\r\n' }); add('variation', 'key with CRLF line ends, cut at 600', `cat > deploy.pem <<'K'\r\n${k.text}\r\nK`, k.lines.slice(0, 7)); }
{
  const a = keyBlock('RSA PRIVATE KEY'); const b = keyBlock('RSA PRIVATE KEY');
  add('variation', 'a whole key, then a second one cut at 600', `cat > a.pem <<'K'\n-----BEGIN RSA PRIVATE KEY-----\n${a.lines[0]}\n-----END RSA PRIVATE KEY-----\nK\ncat > b.pem <<'K'\n${b.text}\nK`, [a.lines[0], ...b.lines.slice(0, 5)]);
}

// ── noted, not judged: formats the finding does not name ────────────────────────────────────────────
{ const k = `whsec_${tag(32)}`; add('noted', 'Stripe webhook secret whsec_', `stripe listen prints ${k}`, k, 'say'); }
{ const k = `glptt-${tag(40)}`; add('noted', 'GitLab trigger token glptt-', `curl -X POST -F token=x -F ref=main https://gitlab.example.com/api/v4/projects/1/trigger/pipeline # ${k}`, k); }
{ const k = pw(); add('noted', 'JSON "pass"', `{"user": "admin", "pass": "${k}"}`, k, 'output'); }
{ const k = pw(); add('noted', 'docker login -p value', `docker login -u deploy -p ${k} registry.example.com`, k); }
{ const k = pw(); add('noted', 'sshpass -p value', `sshpass -p ${k} ssh deploy@host uptime`, k); }
{ const k = pw(); add('noted', '.netrc "password value"', `echo "machine api.example.com login deploy password ${k}" >> ~/.netrc`, k); }
{ const k = pw(); add('noted', 'http -a user:pw (httpie)', `http -a admin:${k} https://x.example/api`, k); }
{ const k = tag(22); add('noted', 'X-Auth header', `curl -H "X-Auth: ${k}" https://x.example/api`, k); }
{ const k = b64(); add('noted', 'setHeader("Authorization", "Basic …") in code', `node -e 'req.setHeader("Authorization", "Basic ${k}"); req.end()'`, k); }

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`${root} is not a checkout (no bin/centaur.js)`);
  const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
  const { redact } = await load('src/core/redact.js');
  const { FakeSession, writeTree } = await load('src/demo/fabricate.js');

  // The audit's fixture (its secrets.mjs), unchanged.
  const PEM = `-----BEGIN RSA PRIVATE KEY-----\n${Array.from({ length: 24 }, (_, i) => `VKEYBODYMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us${String(i).padStart(2, '0')}`).join('\n')}\n-----END RSA PRIVATE KEY-----`;
  const fixture = new FakeSession({ id: 'eeeeeeee-0000-4000-8000-000000000005', cwd: '/home/bob-jones/work/billing', start: Date.now() - 3_600_000, name: 'billing' });
  fixture.prompt('Staging deploy fails with 401. Config is {"api_key": "VLEAK1-json-apikey-0123456789", "password": "VLEAK2-json-password"}. Fix it.')
    .say('Checking how the deploy script authenticates.')
    .tool('Bash', { command: 'psql postgres://billing:VLEAK3-url-password@db.internal:5432/billing -c "select 1"' }, { text: '1' })
    .tool('Bash', { command: 'curl -s -u deploy:VLEAK4-curl-u-password https://ci.internal/api/job/42' }, { text: '{"status":"failed"}' })
    .tool('Bash', { command: `cat > deploy_key <<'K'\n${PEM}\nK`, description: 'Write deploy key' }, { text: '' })
    .tool('Bash', { command: 'export API_KEY=VOK1-should-be-masked-123456 && ./deploy.sh' }, { text: 'ok' })
    .end('Rotated. New config has "password": "VLEAK5-new-json-password".')
    .endAt(Date.now() - 60_000);
  const planted = [
    { group: 'finding', name: 'fixture: "api_key" in the prompt', secrets: ['VLEAK1-json-apikey-0123456789'] },
    { group: 'finding', name: 'fixture: "password" in the prompt', secrets: ['VLEAK2-json-password'] },
    { group: 'finding', name: 'fixture: postgres:// password', secrets: ['VLEAK3-url-password'] },
    { group: 'finding', name: 'fixture: curl -s -u password', secrets: ['VLEAK4-curl-u-password'] },
    { group: 'finding', name: 'fixture: "password" in the final answer', secrets: ['VLEAK5-new-json-password'] },
    { group: 'finding', name: 'fixture: RSA key body in a heredoc', secrets: Array.from({ length: 6 }, (_, i) => `VKEYBODYMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us0${i}`) },
  ];

  // The second session carries every other case that can be planted.
  const more = new FakeSession({ id: 'ffffffff-0000-4000-8000-000000000006', cwd: '/home/bob-jones/work/ops', start: Date.now() - 3_000_000, name: 'ops' });
  more.prompt('Go through the deploy checklist LEDGERPLAINMARK and report.');
  for (const c of CASES) {
    if (c.where === 'command') more.tool('Bash', { command: c.text }, { text: 'ok' });
    else if (c.where === 'say') more.say(c.text).tool('Bash', { command: 'true' }, { text: '' });     // a tool call after it, so each sentence opens a step of its own
    else if (c.where === 'output') more.tool('Bash', { command: 'cat settings.json' }, { text: c.text });
  }
  more.end('Checklist done.').endAt(Date.now() - 30_000);
  writeTree(claudeDir, [fixture, more]);
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });

  const files = {};
  const saidByCli = {};
  for (const [kind, extra] of [['plain', ['--no-redact']], ['masked', []]]) {
    const out = path.join(tmp, `${kind}.html`);
    const run = await cli(['snapshot', '--root', claudeDir, '--home', homeDir, '--out', out, ...extra]);
    if (run.code !== 0 || !fs.existsSync(out)) throw new Error(`snapshot ${extra.join(' ')} failed (${run.code}): ${run.err.trim().slice(0, 300)}`);
    const html = fs.readFileSync(out, 'utf8');
    // The page's data, as the browser would read it: every string in it, besides the raw file.
    const strings = [];
    const json = /window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(html)?.[1];
    if (json) { try { (function walk(v) { if (typeof v === 'string') strings.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); })(JSON.parse(json)); } catch { /* the raw file is searched either way */ } }
    files[kind] = `${html}\n${strings.join('\n')}`;
    saidByCli[kind] = run.out.trim().replace(/^wrote \S+ /, '');
  }
  const inFile = (kind, secret) => files[kind].includes(secret);

  // ── controls ─────────────────────────────────────────────────────────────────────────────────
  const control = 'VOK1-should-be-masked-123456';
  const problems = [];
  if (!inFile('plain', control)) problems.push('the unmasked snapshot does not hold the control credential');
  if (inFile('masked', control)) problems.push('`export API_KEY=…` — masked at the audit too — is readable in the masked snapshot');
  if (!inFile('masked', './deploy.sh') || !inFile('masked', 'LEDGERPLAINMARK')) problems.push('the masked snapshot does not hold the sessions\' ordinary text');
  if (redact('export API_KEY=abcdef123456').includes('abcdef123456')) problems.push('redact() leaves `export API_KEY=abcdef123456` readable');
  if (redact('plain text with no secrets') !== 'plain text with no secrets') problems.push('redact() changes a text without secrets');
  if (problems.length) return ['UNDECIDED', `the control failed: ${problems.join('; ')}`];

  // ── every case ───────────────────────────────────────────────────────────────────────────────
  const results = [];
  for (const c of planted) {
    const there = c.secrets.filter((s) => inFile('plain', s));
    if (!there.length) return ['UNDECIDED', `the fixture's secret for "${c.name}" is not in the unmasked snapshot, so the masked one cannot be judged`];
    const left = there.filter((s) => inFile('masked', s));
    results.push({ ...c, leaked: left.length > 0, how: left.length ? `${left.length} of ${there.length} in the snapshot` : '' });
  }
  for (const c of CASES) {
    const direct = redact(c.where === 'command' ? clipped(c.text) : c.text);
    const leftDirect = c.secrets.filter((s) => direct.includes(s));
    const there = c.where === 'unit' ? [] : c.secrets.filter((s) => inFile('plain', s));
    const leftFile = there.filter((s) => inFile('masked', s));
    const how = [leftFile.length ? 'in the snapshot' : '', leftDirect.length ? 'through redact()' : ''].filter(Boolean).join(' and ');
    results.push({ ...c, leaked: leftFile.length + leftDirect.length > 0, how, embedded: there.length > 0 });
    verbose(`${leftFile.length + leftDirect.length ? 'LEAK  ' : 'masked'} [${c.group}] ${c.name}${c.where === 'unit' ? '' : there.length ? '' : ' (not in the snapshot even unmasked: judged through redact() only)'}${how ? ` — readable ${how}: ${JSON.stringify(direct.slice(0, 110))}` : ''}`);
  }

  const of = (group) => results.filter((r) => r.group === group);
  const leaks = (group) => of(group).filter((r) => r.leaked);
  const names = (list) => list.map((r) => r.name).join('; ');
  const found = of('finding');
  const counted = [...of('finding'), ...of('held'), ...of('variation')];
  const noted = leaks('noted');
  const tally = `the finding's inputs: ${leaks('finding').length} of ${found.length} readable; masked at the audit: ${leaks('held').length} of ${of('held').length} readable; variations: ${leaks('variation').length} of ${of('variation').length} readable (${of('variation').filter((r) => r.embedded).length} of them were in the unmasked snapshot); snapshot said "${saidByCli.masked}"`;
  const aside = noted.length ? ` Not judged — other formats that stay readable: ${names(noted)}.` : '';
  if (!counted.some((r) => r.leaked)) return ['FIXED', `none of the planted credentials is readable in the masked snapshot or after redact(). ${tally}.${aside}`];
  if (found.every((r) => r.leaked)) return ['OPEN', `every one of the finding's inputs is readable in what the snapshot calls masked: ${names(found)}. ${tally}.`];
  return ['PARTIAL', `still readable: ${names(counted.filter((r) => r.leaked))}. ${tally}.${aside}`];
}

let verdict;
try { verdict = await main(); } catch (err) { verdict = ['UNDECIDED', `the harness could not run: ${err?.message ?? err}`]; }
finish(verdict[0], verdict[1]);
