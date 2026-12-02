// Round 7, server side: masking. A snapshot that says it masked credentials must not hold a readable
// piece of one: not where the tower shortened a text before masking it (G1), not in spellings it did
// not know (G2), not under a dotted or dashed key whose value is on the next line (G3, R1), not in
// the default of ${NAME-default} (G4).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fake, growth, tmpDir, T0 } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { writeDemo } from '../../src/demo/scenarios.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { createSession, ingestLine } from '../../src/core/session.js';
import { buildSnapshot, runSnapshot } from '../../src/snapshot/snapshot.js';
import { redact, redactDeep } from '../../src/core/redact.js';

const MASK = '‹redacted›';
const masks = (cases) => {
  for (const [text, want] of cases) {
    assert.equal(redact(text), want);
    assert.equal(redact(want), want, `masking twice changes nothing: ${want}`);
  }
};
const keeps = (texts) => { for (const text of texts) assert.equal(redact(text), text); };
const rep = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);

// ── G1: a cut never leaves part of a secret in an export ────────────────────────────────────────
// The random part of every planted secret is written with letters of which nothing else in an
// export holds three in a row, and its first three letters are its own: three of them in a row in
// the file are a piece of a secret, and which secret began with them is known.
const LETTERS = 'QXJKVYWZPB';
const PIECE = new RegExp(`[${LETTERS}]{3}`, 'g');
let planted = 0;
let seed = 20261201;
function body(n) {
  const id = planted++;
  let out = [100, 10, 1].map((d) => LETTERS[Math.floor(id / d) % 10]).join('');
  while (out.length < n) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; out += LETTERS[(seed >>> 8) % 10]; }
  return out;
}
const SHAPES = [
  { shape: 'npm_ token', head: 'npm_', n: 36, before: '', after: ' --quiet' },
  { shape: 'Google AIza key', head: 'AIza', n: 35, before: '', after: ' --quiet' },
  { shape: 'GitLab glpat- token', head: 'glpat-', n: 20, before: '', after: ' --quiet' },
  { shape: 'password in postgres://user:pass@host', head: '', n: 16, before: 'psql postgres://admin:', after: '@db.internal:5432/prod -c "select 1"' },
];
/** Where the random part may start so that a cut keeping `keep` characters leaves 3 to n-1 of them. */
const across = (keep, n) => Array.from({ length: n - 3 }, (_, i) => keep - n + 1 + i);
/** A text with the shape's secret whose random part starts at character `at`, and that random part. */
function place(shape, at, lead = 'step ') {
  const secret = body(shape.n);
  const pad = at - shape.head.length - shape.before.length;
  return { secret, text: `${rep(lead, pad - 1)} ${shape.before}${shape.head}${secret}${shape.after}` };
}
const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
/**
 * The data a snapshot file embeds, as text (the page's own code and fonts are left out: they are not
 * the sessions'), with the temporary directories it names taken out: their random names are letters too.
 */
const embedded = (html, ...dirs) => JSON.stringify(JSON.parse(/window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(html)[1]), (k, v) => (typeof v === 'string' ? dirs.reduce((t, d) => t.split(d).join('<tmp>'), v) : v));

const make = (id, dir, name = null) => fake({ id, cwd: `/work/${dir}`, name });

/**
 * A fleet that puts secrets of every listed shape across every cut the model makes: a step label
 * (64) and a command (600), assistant text (4,000), a title (80), an intent line (140), a north star
 * (160) — from the prompt and from a pin the human set — and the records of other files the index
 * reads and cuts at 300: a task's subject, a subagent's description, the session's name.
 */
function cutFleet(root, home) {
  const secrets = [];
  const keep = (p) => { secrets.push(p.secret); return p.text; };
  const sessions = [];
  const pins = [];
  let n = 0;
  const id = () => { n += 1; return `${String(n).padStart(8, '0')}-cccc-4ccc-8ccc-000000000000`; };
  for (const shape of SHAPES) {
    const cmd = make(id(), `cmd-${shape.head}`);
    for (const at of [...across(63, shape.n), ...across(599, shape.n)]) cmd.say('Next one.').tool('Bash', { command: keep(place(shape, at)) }, { text: 'ok' });
    for (const at of across(3999, shape.n)) cmd.say(keep(place(shape, at))).tool('Bash', { command: 'true' }, { text: '' });
    cmd.setTasks(across(299, shape.n).map((at) => ({ subject: keep(place(shape, at)), status: 'pending' })));
    cmd.workflow({ name: 'store', agents: across(299, shape.n).map((at) => ({ label: keep(place(shape, at)), build: (sub) => sub.say('ok') })), done: true });
    sessions.push(cmd.end('Done.').endAt(T0));
    const pinned = across(159, shape.n);
    const named = across(299, shape.n);
    const prompted = [...new Set([...across(79, shape.n), ...across(139, shape.n), ...across(159, shape.n)])];
    prompted.forEach((at, i) => {
      const s = make(id(), `prompt-${shape.head}`, i < named.length ? keep(place(shape, named[i])) : null);
      s.prompt(keep(place(shape, at))).end('Done.').endAt(T0);
      if (i < named.length) s.live('idle');
      if (i < pinned.length) pins.push([s.id, keep(place(shape, pinned[i]))]);
      sessions.push(s);
    });
  }
  writeTree(root, sessions);
  const state = new State(home);
  const desk = new Desk({ state });
  for (const [sid, text] of pins) desk.setNorthStar(sid, text);
  return { secrets, sessions };
}

test('G1: no piece of a secret that a cut falls in is in a masked export, wherever the cut fell', async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const { secrets } = cutFleet(root, home);
  const out = path.join(tmpDir('centaur-out-'), 'snap.html');
  await quiet(() => runSnapshot({ root: [root], home, out }));
  const masked = embedded(fs.readFileSync(out, 'utf8'), root, home);
  const pieces = masked.match(PIECE) ?? [];
  const started = secrets.filter((s) => masked.includes(s.slice(0, 3)));
  assert.equal(pieces.length, 0, `${pieces.length} pieces of secrets in the masked export; ${started.length} of the ${secrets.length} secrets can be read from their start (${started.slice(0, 3).join(', ')})`);
});

test('G1: with masking off the same export holds a piece of every one of those secrets', async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const { secrets } = cutFleet(root, home);
  const out = path.join(tmpDir('centaur-out-'), 'snap.html');
  await quiet(() => runSnapshot({ root: [root], home, out, redact: false }));
  const plain = embedded(fs.readFileSync(out, 'utf8'), root, home);
  const missing = secrets.filter((s) => !plain.includes(s.slice(0, 3)));
  assert.deepEqual(missing, [], 'every planted secret reaches the file when nothing is masked: "absent" above means masked');
});

test('G1: a raw record is masked before the drawer shortens it', async () => {
  const root = tmpDir('centaur-claude-');
  const secrets = [];
  const f = fake({ id: 'dddddddd-0000-4000-8000-000000000001' }).prompt('Store the keys.');
  for (const shape of SHAPES) {
    for (const at of across(4000, shape.n)) { const p = place(shape, at); secrets.push(p.secret); f.tool('Bash', { command: p.text }, { text: 'ok' }); }
  }
  writeTree(root, [f.end('Stored.')]);
  const open = async (mask) => {
    const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), now: () => T0 + 600_000, isAlive: () => true, mask });
    await index.scan();
    return JSON.stringify(await index.raw(f.id, { from: 0, to: f.records.length }));
  };
  const masked = await open((value) => redactDeep(value));
  assert.deepEqual(masked.match(PIECE) ?? [], []);
  const plain = await open(null);
  assert.deepEqual(secrets.filter((s) => !plain.includes(s.slice(0, 3))), [], 'unmasked, the drawer shows the start of each');
  assert.ok(masked.includes(MASK) && masked.includes('… [+'), 'the masked record is shortened as before');
});

test('G1: the demo fleet reads the same masked as unmasked — statuses, evidence and attention signals', async () => {
  const root = path.join(tmpDir('centaur-demo-'), 'claude');
  const state = new State(tmpDir('centaur-home-'));
  const desk = new Desk({ state });
  writeDemo(root, desk, state, T0);
  const read = async (mask) => {
    const index = new Index({ roots: [root], state, desk, now: () => T0, isAlive: () => true, procStartOf: () => null, mask });
    await index.scan();
    const data = await buildSnapshot(index, { redact: !!mask });
    const of = (s) => ({ id: s.id, status: [s.status.state, s.status.reason, s.status.basis], evidence: s.evidence, attention: s.attention.map((a) => [a.code, a.level]) });
    return { rows: data.overview.sessions.map(of), detail: Object.values(data.sessions).map((d) => [d.id, d.evidenceDetail.state, d.commands.map((c) => [c.category, c.ok, c.masked, c.mutating])]) };
  };
  const plain = await read(null);
  assert.ok(plain.rows.length >= 8);
  assert.deepEqual(await read((value) => redactDeep(value)), plain);
});

test('G1: masking the records of a fleet grows linearly with the fleet', () => {
  const lines = (sessions) => {
    const out = [];
    for (let i = 0; i < sessions; i += 1) {
      const f = fake().prompt(`Deploy with npm_${rep('Ab1', 36)} and psql postgres://admin:S3cretPassw0rd@db/x`);
      for (let k = 0; k < 10; k += 1) f.say('Next.').tool('Bash', { command: `curl -su admin:S3cretPass${k} https://x.example/api && TOKEN=${rep('x9', 40)} ./run.sh` }, { text: 'password: hunter2hunter2\n'.repeat(20) });
      out.push(...f.end('Done.').records.map((r) => JSON.stringify(r)));
    }
    return out;
  };
  const index = new Index({ roots: [], state: new State(tmpDir('centaur-home-')), isAlive: () => true, mask: (value) => redactDeep(value) });
  const large = lines(160);
  const small = lines(40);
  const g = growth(large, small, (input) => { const s = createSession({ id: 's', file: 'mem.jsonl', project: 'mem', mask: (value) => index.masked(value) }); input.forEach((line, i) => ingestLine(s, line, i)); });
  assert.ok(g.ok, g.detail);
});

// ── G2: spellings that were still readable ──────────────────────────────────────────────────────
test('G2: curl -u bundled with other short flags, and httpie -a / --auth, carry user:password', () => {
  masks([
    ['curl -su admin:S3cretPass99 https://x.example/api', `curl -su admin:${MASK} https://x.example/api`],
    ['curl -sSu admin:S3cretPass99 https://x.example/api', `curl -sSu admin:${MASK} https://x.example/api`],
    ['curl -sSuadmin:S3cretPass99 https://x.example/api', `curl -sSuadmin:${MASK} https://x.example/api`],
    ['curl -uadmin:S3cretPass99 https://x.example/api', `curl -uadmin:${MASK} https://x.example/api`],
    ['http -a me:S3cretPass99 https://x.example/api', `http -a me:${MASK} https://x.example/api`],
    ['http --auth me:S3cretPass99 POST https://x.example/api', `http --auth me:${MASK} POST https://x.example/api`],
    ["https --auth='me:S3cret Pass99' x.example/api", `https --auth='me:${MASK}' x.example/api`],
    ["ssh deploy@host 'http -a me:S3cretPass99 https://x.example/api'", `ssh deploy@host 'http -a me:${MASK} https://x.example/api'`],
  ]);
  keeps([
    'curl -su admin https://x.example/api', 'curl -sSu admin: https://x.example/api', 'curl -fsSL https://x.example/install.sh | sh',
    'http -a me https://x.example/api', 'http -v POST https://x.example/api name=x',
    "curl -s https://x.example/api | grep -a 'status:ok'", 'docker run -itu 1000:1000 alpine wget https://x.example/f',
    'docker run -itu node:node curlimages/curl https://x.example', 'git push -u origin main && curl https://x.example/hook',
  ]);
});

test('G2: vault login <token> — the token given as the argument', () => {
  masks([
    ['vault login hvs.CAESIabcdefghijklmnopqr', `vault login ${MASK}`],
    ['vault login s.AbCdEf123456GhIjKl789012', `vault login ${MASK}`],
    ['vault login -no-print hvs.CAESIabcdefghijklmnopqr && vault kv get secret/app', `vault login -no-print ${MASK} && vault kv get secret/app`],
    ['export VAULT_TOKEN="$(vault login -token-only hvs.CAESIabcdefghijklmnopqr)"', `export VAULT_TOKEN="$(vault login -token-only ${MASK})"`],
    ['I ran `vault login hvs.CAESIabcdefghijklmnopqr` and it worked.', `I ran \`vault login ${MASK}\` and it worked.`],
    ['vault \\\n  login -no-print \\\n  hvs.CAESIabcdefghijklmnopqr', `vault \\\n  login -no-print \\\n  ${MASK}`],
  ]);
  keeps([
    'vault login', 'vault login -method=github', 'vault login -method=userpass username=admin', 'vault login -method userpass username=admin',
    'vault login $VAULT_TOKEN', 'vault login -', 'Run vault login and paste the token when it asks.', 'after vault login succeeds, rerun the job',
  ]);
});

test('G2: aws configure set — the value of a secret key or a session token', () => {
  masks([
    ['aws configure set aws_secret_access_key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', `aws configure set aws_secret_access_key ${MASK}`],
    ['aws configure set aws_session_token FwoGZXIvYXdzEJr//////////wEaDHNhbXBsZQ --profile dev', `aws configure set aws_session_token ${MASK} --profile dev`],
    ['aws configure set profile.dev.aws_secret_access_key "wJalrXUtnFEMI/K7MDENG"', `aws configure set profile.dev.aws_secret_access_key "${MASK}"`],
    ['aws configure set \\\n  aws_secret_access_key wJalrXUtnFEMI/K7MDENG', `aws configure set \\\n  aws_secret_access_key ${MASK}`],
  ]);
  keeps([
    'aws configure set region us-east-1', 'aws configure set output json --profile dev', 'aws configure get aws_secret_access_key', 'aws configure set aws_secret_access_key "$AWS_SECRET_ACCESS_KEY"', 'aws configure list',
    'cd /srv/app && aws configure set aws_secret_access_key && echo done',
  ]);
});

test('G2: docker login -p and sshpass -p carry the password; -stdin, -f and -e carry none', () => {
  masks([
    ['docker login -u me -p D0ckerPassw0rd28 registry.example.com', `docker login -u me -p ${MASK} registry.example.com`],
    ['docker login registry.example.com -u me -p D0ckerPassw0rd28', `docker login registry.example.com -u me -p ${MASK}`],
    ["docker login -u me -p 'D0cker Passw0rd' registry.example.com", `docker login -u me -p '${MASK}' registry.example.com`],
    ['docker login -u me --password D0ckerPassw0rd28 registry.example.com', `docker login -u me --password ${MASK} registry.example.com`],
    ['sshpass -p SshP4ssw0rd27 ssh deploy@db.internal uptime', `sshpass -p ${MASK} ssh deploy@db.internal uptime`],
    ["sshpass -p 'SshP4ssw0rd!27' ssh -p 2222 deploy@db.internal uptime", `sshpass -p '${MASK}' ssh -p 2222 deploy@db.internal uptime`],
    ['sshpass -v -pSshP4ssw0rd27 scp a.txt deploy@host:/tmp', `sshpass -v -p${MASK} scp a.txt deploy@host:/tmp`],
    ['docker login \\\n  -u me \\\n  -p D0ckerPassw0rd28 \\\n  registry.example.com', `docker login \\\n  -u me \\\n  -p ${MASK} \\\n  registry.example.com`],
  ]);
  keeps([
    'docker login -u me --password-stdin registry.example.com', 'docker login registry.example.com', 'docker run -p 8080:80 nginx',
    'docker login -u me registry.example.com && docker run -p 8080:80 nginx', 'sshpass -f ~/.pw ssh deploy@host uptime',
    'sshpass -e ssh -p 2222 deploy@host uptime', 'sshpass -f pw ssh -p 2222 deploy@host', 'docker login -u me -p "$REGISTRY_PASSWORD" registry.example.com',
  ]);
});

test('G2: MYSQL_PWD=, a .netrc line, and the whsec_ and glptt- token prefixes', () => {
  masks([
    ['MYSQL_PWD=EnvPwdS3cret16 mysql -u root orders', `MYSQL_PWD=${MASK} mysql -u root orders`],
    ['export MYSQL_PWD="EnvPwd S3cret16"', `export MYSQL_PWD="${MASK}"`],
    ['machine api.example.com login deploy password S3cretzDzgrfTpb7', `machine api.example.com login deploy password ${MASK}`],
    ['echo "machine api.example.com login deploy password S3cretzDzgrfTpb7" >> ~/.netrc', `echo "machine api.example.com login deploy password ${MASK}" >> ~/.netrc`],
    ['machine git.internal password S3cretzDzgrfTpb7 login deploy', `machine git.internal password ${MASK} login deploy`],
    ['stripe listen prints whsec_mZvC4XBFB7jp6cLCUL4FKfjXBPBxKXjF', `stripe listen prints ${MASK}`],
    ['curl -X POST https://gitlab.example.com/api/v4/projects/1/trigger/pipeline # glptt-0123456789abcdef0123456789abcdef01234567', `curl -X POST https://gitlab.example.com/api/v4/projects/1/trigger/pipeline # ${MASK}`],
  ]);
  keeps([
    'MYSQL_PWD="$DB_PASS" mysql -u root orders', 'unset MYSQL_PWD', 'cd $PWD && mysql -u root -p orders', 'OLDPWD=/home/me/projects/app',
    'machine api.example.com login deploy', 'machine api.example.com login deploy password $NETRC_PASSWORD',
    'the password reset flow', 'login password is required', 'the default password is rotated weekly', 'machine learning password strength model',
    'webhook secrets start with whsec_', 'a glptt- token starts a pipeline',
  ]);
});

// ── G3 (with R1): a dotted, pathed or dashed key over a value on the next line ──────────────────
test('G3: a key that is the last part of a dotted, pathed or dashed name takes its value from the next line', () => {
  masks([
    ['db.password:\n  hunter2hunter2', `db.password:\n  ${MASK}`],
    ['spring.datasource.password:\n  hunter2hunter2', `spring.datasource.password:\n  ${MASK}`],
    ['prod-db-password:\n  hunter2hunter2', `prod-db-password:\n  ${MASK}`],
    ['  aws.secret_access_key:\n    hunter2hunter2', `  aws.secret_access_key:\n    ${MASK}`],
    ['app/db/password:\n  hunter2hunter2', `app/db/password:\n  ${MASK}`],
    ['  - spring.datasource.password:\n      "hunter2hunter2"', `  - spring.datasource.password:\n      "${MASK}"`],
    // R1: a list item with more than one space or a tab after its dash, or nested in another.
    ['-   password:\n      hunter2hunter2', `-   password:\n      ${MASK}`],
    ['-\tpassword:\n      hunter2hunter2', `-\tpassword:\n      ${MASK}`],
    ['- - password:\n      hunter2hunter2', `- - password:\n      ${MASK}`],
  ]);
  keeps([
    'Enter the password:\n    hunter2hunter2', '# password:\n    hunter2hunter2', 'if token:\n    return jsonify(ok=True)',
    'if self.token:\n    return jsonify(ok=True)', 'paths:\n  /api/v1/token:\n    post:\n      summary: issue a token',
    'db.password:\n  ${DB_PASSWORD}', 'spring.datasource.password:\n  url: jdbc:x',
  ]);
});

// ── G4: ${NAME-default} ─────────────────────────────────────────────────────────────────────────
test('G4: the default of ${NAME-default} is masked like that of ${NAME:-default}', () => {
  masks([
    ['password=${DB_PASSWORD-hunter2hunter2}', `password=\${DB_PASSWORD-${MASK}}`],
    ['export PGPASSWORD="${PGPASSWORD-S3cretDefault}"', `export PGPASSWORD="\${PGPASSWORD-${MASK}}"`],
    ['password: ${DB_PASSWORD-hunter2hunter2}', `password: \${DB_PASSWORD-${MASK}}`],
    ['password=${DB_PASSWORD:-hunter2hunter2}', `password=\${DB_PASSWORD:-${MASK}}`],
    // The default is all the braces hold after the dash: spaces and quotes as well, as the shell reads it.
    ['password="${DB_PASSWORD-hunter2 hunter2}"', `password="\${DB_PASSWORD-${MASK}}"`],
    ['echo ${password-reset-url="hunter2hunter2"}', `echo \${password-${MASK}}`],
  ]);
  keeps(['password=${DB_PASSWORD-$OTHER}', 'password=${DB_PASSWORD-}', 'password=${DB_PASSWORD}', 'password=${DB_PASSWORD-${FALLBACK}}', 'token="${TOKEN-$(cat /run/token)}"', '${max_tokens-4096}']);
  // Braces that do not close on the line hold no expansion: the dashed run is one key, as it always was.
  masks([
    ['x ${max_tokens--token => "Passw0rd(2024)case', `x \${max_tokens--token => "${MASK}`],
    [' ${client-secret = abcd1234efgh5678 and more', ` \${client-secret = ${MASK} and more`],
  ]);
});

test('G2–G4: the new rules stay linear on hostile input', () => {
  const shapes = {
    'bundled -u flags on an HTTP line': (n) => `curl ${rep('-sSu ', n)}`,
    'bundled -u flags each with a user': (n) => `curl ${rep('-su a:b ', n)}`,
    'httpie -a with no password': (n) => `http ${rep('-a me ', n)}`,
    'vault login with only flags': (n) => `vault login ${rep('-x ', n)}`,
    'vault login over and over': (n) => rep('vault login ', n),
    'aws configure set over and over': (n) => rep('aws configure set ', n),
    'aws configure set with a long name': (n) => `aws configure set ${rep('secret', n)}`,
    'docker login with many words': (n) => `docker login ${rep('-u me ', n)}`,
    'docker login over and over': (n) => rep('docker login a ', n),
    'sshpass with many flags': (n) => `sshpass ${rep('-e ', n)}`,
    'sshpass over and over': (n) => rep('sshpass -e ', n),
    'machine lines with no password': (n) => rep('machine h login l ', n),
    'machine over and over': (n) => rep('machine ', n),
    'dotted keys': (n) => `${rep('a.', n)}password:\n  hunter2hunter2`,
    'list dashes': (n) => `${rep('- ', n)}password:\n  hunter2hunter2`,
    'dashes before a key that is not first': (n) => `x ${rep('- ', n)}password:\n  hunter2hunter2`,
    'parameter defaults': (n) => rep('${DB_PASSWORD-hunter2hunter2}', n),
    'parameter names that never end': (n) => `\${${rep('password', n)}`,
    'parameter defaults that never close': (n) => rep('${DB_PASSWORD-{', n),
    'continued command words': (n) => `docker ${rep('\\\n login \\\n -u ', n)}`,
    'continued vault login flags': (n) => `vault \\\n login ${rep('-x \\\n ', n)}`,
  };
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(400_000), make(100_000), (text) => redact(text));
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
});
