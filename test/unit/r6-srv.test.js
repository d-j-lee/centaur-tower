// Round 6, server side: masking only. The last round left ordinary code and commands readable and,
// doing so, put real secrets in clear that every earlier version masked (items D1–D4). The rule
// here: where these shapes are concerned a secret in clear is the worse mistake — but the mask
// never takes more of the line than the value itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { redact } from '../../src/core/redact.js';

const MASK = '‹redacted›';
const masks = (cases) => {
  for (const [text, want] of cases) {
    assert.equal(redact(text), want);
    assert.equal(redact(want), want, `masking twice changes nothing: ${want}`);
  }
};
const keeps = (texts) => { for (const text of texts) assert.equal(redact(text), text); };
const rep = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);

// ── D1: what a stand-in holds ───────────────────────────────────────────────────────────────────
test('D1: a secret inside a quoted stand-in is masked, and the stand-in around it is left as written', () => {
  masks([
    ['TOKEN="$(curl -s https://x/login -d password=hunter2hunter2 | jq -r .token)" && git push --force', `TOKEN="$(curl -s https://x/login -d password=${MASK} | jq -r .token)" && git push --force`],
    ['export API_TOKEN="$(vault login -token-only -method=userpass password=hunter2hunter2)"', `export API_TOKEN="$(vault login -token-only -method=userpass password=${MASK})"`],
    ['DB_PASSWORD="$(PGPASSWORD=hunter2hunter2 psql -tAc \'select 1\')"', `DB_PASSWORD="$(PGPASSWORD=${MASK} psql -tAc 'select 1')"`],
    ['token: "{{ login(username=\'a\', password=\'hunter2hunter2\').token }}"', `token: "{{ login(username='a', password='${MASK}').token }}"`],
    ['ACCESS_TOKEN="$(gcloud auth print-access-token --client-secret=abcd1234efgh5678)"', `ACCESS_TOKEN="$(gcloud auth print-access-token --client-secret=${MASK})"`],
    ["SECRET_KEY='$(openssl enc -pass pass:x -k secret=hunter2hunter2)'", `SECRET_KEY='$(openssl enc -pass pass:x -k secret=${MASK})'`],
    ['api_key = "${lookup(\'vault\', \'token=hvs.CAESIJabcdef123456 path=kv/app\')}"', `api_key = "\${lookup('vault', 'token=${MASK} path=kv/app')}"`],
    // The unquoted form was read all along.
    ['TOKEN=$(curl -s https://x/login -d password=hunter2hunter2 | jq -r .token) && git push --force', `TOKEN=$(curl -s https://x/login -d password=${MASK} | jq -r .token) && git push --force`],
  ]);
});

test('D1: the literal default of a parameter expansion under a credential key is masked; the variable name stays', () => {
  masks([
    ['password=${DB_PASSWORD:-hunter2hunter2}', `password=\${DB_PASSWORD:-${MASK}}`],
    ['export PGPASSWORD="${PGPASSWORD:-S3cretDefault}"', `export PGPASSWORD="\${PGPASSWORD:-${MASK}}"`],
    ['password: ${DB_PASSWORD:-hunter2hunter2}', `password: \${DB_PASSWORD:-${MASK}}`],
    ['"password": "${DB_PASSWORD:-hunter2hunter2}"', `"password": "\${DB_PASSWORD:-${MASK}}"`],
    ['DB_PASSWORD=${DB_PASSWORD:=hunter2hunter2}', `DB_PASSWORD=\${DB_PASSWORD:=${MASK}}`],
    ['token=${token=abc123def456}', `token=\${token=${MASK}}`],
    // A stand-in inside a stand-in is read too: the default of a default, an expansion inside a substitution.
    ['--token ${DB_PASSWORD:-${FALLBACK_PASSWORD:-hunter2hunter2}}', `--token \${DB_PASSWORD:-\${FALLBACK_PASSWORD:-${MASK}}}`],
    ['export TOKEN="$(vault login -method=userpass password=${VAULT_PASSWORD:-hunter2hunter2})"', `export TOKEN="$(vault login -method=userpass password=\${VAULT_PASSWORD:-${MASK}})"`],
  ]);
  // A default that is itself a stand-in is not a secret, and a stand-in that holds no pair is as it was.
  keeps([
    'token="${token:-${TOKEN_DEFAULT}}"', 'password=${DB_PASSWORD:-$DEFAULT_PASSWORD}', 'password=${DB_PASSWORD}', '{"password": "${DB_PASSWORD}"}',
    'export API_TOKEN="$(vault read -field=token secret/api)"', 'token: ${{secrets.DEPLOY_TOKEN}}', 'secret: {{vault_secret}}', 'API_KEY=$API_KEY', 'cli --token "$TOKEN"',
    'password: "{{ lookup(\'env\', \'DB_PASSWORD\') }}"',
    // Only $(…), ${…} and {{…}} hold text of their own; the other stand-ins are passed over as before.
    'password: "<use --token mytoken123>"', 'password="$PASSWORD" = "hunter2hunter2"',
  ]);
});

// ── D2: a secret that holds ( or [ ──────────────────────────────────────────────────────────────
test('D2: a value with ( or [ in it is code only when it reads as a call or an index from its name to its end', () => {
  masks([
    ['DB_PASSWORD=Passw0rd(2024)', `DB_PASSWORD=${MASK}`],
    ['export DB_PASSWORD=Passw0rd(2024) && ./deploy.sh', `export DB_PASSWORD=${MASK} && ./deploy.sh`],
    ['password: P4ssword[1]', `password: ${MASK}`],
    ['PASSWORD=Summer[2024]!', `PASSWORD=${MASK}`],
    ['api_key=abc123(def)456', `api_key=${MASK}`],
    ['TOKEN=abc.def[ghi]jkl', `TOKEN=${MASK}`],
    ['{"password": Abcdef(1234)}', `{"password": ${MASK}}`],
    // An index by number has the shape of a secret that ends in [1].
    ['password = cfg[0]', `password = ${MASK}`],
    ['token=abc123def456[0]', `token=${MASK}`],
    // (a) the bracket is closed on its line; (b) nothing but more of the expression follows it; (c) it does not hold a number.
    ['password=hunter2(hunter2', `password=${MASK}`],
    ['secret = Tr0ub4dor(3)', `secret = ${MASK}`],
    ['password=correct(horse)battery', `password=${MASK}`],
    ['password: Winter(2025)!', `password: ${MASK}`],
    ['token = getToken()(1)', `token = ${MASK}`],
    ['password = P4ss(word)[1]', `password = ${MASK}`],
    [`password = hunter2(${'a'.repeat(300)})`, `password = ${MASK}`],      // "closed" is looked for 300 characters on, as for $( … )
  ]);
  keeps([
    'token := c.Query("token")', 'password = getpass.getpass()', 'const token = req.headers["x-token"]', 'secret = os.environ["SECRET"]', 'token: tokenFromEnv(),',
    'password = os.getenv("X")', 'key = require("./secret")', 'secret = require("./secret")',
    // What follows the closing bracket is the end of the line, a space, ; , ) — or more of the same expression.
    'const token = getToken();', 'login(password=get_password(vault))', 'token = request.headers.get("Authorization")', 'password = input("Password: ").strip()',
    'token = cache[user](scope).value', 'password = os.environ["DB"]["PASSWORD"]', 'token = sign(payload, key) or None', 'password:\n  getpass.getpass()',
    // Members are joined by "." , "->" or "::" — and a name of the chain is no key of its own.
    'let token = Config::get("token");', 'auto token = cfg->token();', 'let secret = env::var("SECRET").unwrap();', 'secret = Secret::new(value);', 'let token = Token::from(req)->value();',
  ]);
  // What the brackets of a call hold is still read.
  masks([['token = login(user, password="hunter2 hunter2")', `token = login(user, password="${MASK}")`], ['secret = Vault::open(token=abc123def456)', `secret = Vault::open(token=${MASK})`]]);
});

// ── D3: a key block whose lines do not start with the key ───────────────────────────────────────
const B1 = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj';
const B2 = 'MzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNbvJZHtCSuYEvu';

test('D3: BEGIN to END is masked when key material stands between them, whatever each line starts with', () => {
  masks([
    [`     1\t-----BEGIN RSA PRIVATE KEY-----\n     2\t${B1}\n     3\t${B2}\n     4\t-----END RSA PRIVATE KEY-----\n     5\t`, `     1\t${MASK}\n     5\t`],
    [`     1→-----BEGIN RSA PRIVATE KEY-----\n     2→${B1}\n     3→${B2}\n     4→-----END RSA PRIVATE KEY-----`, `     1→${MASK}`],
    [`id_rsa:1:-----BEGIN OPENSSH PRIVATE KEY-----\nid_rsa:2:${B1}\nid_rsa:3:-----END OPENSSH PRIVATE KEY-----`, `id_rsa:1:${MASK}`],
    [`------BEGIN PRIVATE KEY-----\n-${B1}\n-${B2}\n------END PRIVATE KEY-----\n+new`, `-${MASK}\n+new`],
    [`> -----BEGIN PRIVATE KEY-----\n> ${B1}\n> ${B2}\n> -----END PRIVATE KEY-----`, `> ${MASK}`],
    [`# -----BEGIN PRIVATE KEY-----\n# ${B1}\n# ${B2}\n# -----END PRIVATE KEY-----`, `# ${MASK}`],
    [`1: -----BEGIN PRIVATE KEY-----\n2: ${B1}\n3: ${B2}\n4: -----END PRIVATE KEY-----`, `1: ${MASK}`],
    [`const key = "-----BEGIN PRIVATE KEY-----\\n" +\n"${B1}\\n" +\n"-----END PRIVATE KEY-----\\n";`, `const key = "${MASK}\\n";`],
    [`['-----BEGIN PRIVATE KEY-----',\n'${B1}',\n'-----END PRIVATE KEY-----'].join('\\n')`, `['${MASK}'].join('\\n')`],
    [`-----BEGIN PRIVATE KEY-----<br>${B1}<br>${B2}<br>-----END PRIVATE KEY-----<br>`, `${MASK}<br>`],
    [`{"text": "{\\"key\\": \\"-----BEGIN PRIVATE KEY-----\\\\n${B1}\\\\n-----END PRIVATE KEY-----\\\\n\\"}"}`, `{"text": "{\\"key\\": \\"${MASK}\\\\n\\"}"}`],
    // Only the block: a mention of the header before it is still a mention.
    [`echo "-----BEGIN PRIVATE KEY-----" > note.txt\ncat -n key.pem\n     1\t-----BEGIN PRIVATE KEY-----\n     2\t${B1}\n     3\t-----END PRIVATE KEY-----\ndone`, `echo "-----BEGIN PRIVATE KEY-----" > note.txt\ncat -n key.pem\n     1\t${MASK}\ndone`],
    // Two blocks, each from its own BEGIN to its own END.
    [`a\n> -----BEGIN PRIVATE KEY-----\n> ${B1}\n> -----END PRIVATE KEY-----\nb\n> -----BEGIN EC PRIVATE KEY-----\n> ${B2}\n> -----END EC PRIVATE KEY-----\nc`, `a\n> ${MASK}\nb\n> ${MASK}\nc`],
  ]);
});

test('D3: a mention of the markers is not a key, and a block with no END line is read as it was', () => {
  keeps([
    'echo "-----BEGIN PRIVATE KEY-----" > note.txt && ls -la && cat README.md',
    'The file must start with -----BEGIN RSA PRIVATE KEY----- and end with -----END RSA PRIVATE KEY-----.',
    'grep -l -- "-----BEGIN OPENSSH PRIVATE KEY-----" ~/.ssh/* && git push --force origin main',
    'key = "-----BEGIN PRIVATE KEY-----\\n" + body + "\\n-----END PRIVATE KEY-----"',
    'printf \'%s\\n%s\\n%s\\n\' \'-----BEGIN PRIVATE KEY-----\' "$BODY" \'-----END PRIVATE KEY-----\'',
    // No END line: key material has to follow the BEGIN line directly, as before.
    `     1\t-----BEGIN RSA PRIVATE KEY-----\n     2\t${B1}\n     3\t${B2}`,
    '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgk',
  ]);
  masks([
    [`-----BEGIN PRIVATE KEY-----\n${B1}\n${B2}`, MASK],
    [`key:\n-----BEGIN PRIVATE KEY-----\n${B1} (cut off here)`, `key:\n${MASK}`],
    // The END line of a block that starts with its key is found however far away it is.
    [`-----BEGIN PRIVATE KEY-----\n${`${B1}\n`.repeat(400)}-----END PRIVATE KEY-----\nafter`, `${MASK}\nafter`],
  ]);
  // Past 20,000 characters the two markers are not one block.
  const far = `     1\t-----BEGIN PRIVATE KEY-----\n${`     2\t${B1}\n`.repeat(300)}     3\t-----END PRIVATE KEY-----`;
  assert.ok(far.length > 20_000);
  assert.equal(redact(far), far);
});

// ── D4: the value on the line after the key ─────────────────────────────────────────────────────
test('D4: a key takes its value from the next line only when it is the first word of its own line', () => {
  keeps([
    'if token:\n    return jsonify(ok=True)', 'if not password:\n        continue', 'with secret:\n    import os',
    'if password:\n    password = password.strip()', 'switch (kind) {\n  case token:\n    return next();\n}', 'Enter the password:\n  followed by return',
    'notes:\n  - rotate the token:\n      tomorrow morning',
  ]);
  masks([
    ['password:\n  hunter2hunter2', `password:\n  ${MASK}`],
    ['  - password:\n      hunter2hunter2', `  - password:\n      ${MASK}`],
    ['db:\n  password:\n    hunter2hunter2\n  host: db', `db:\n  password:\n    ${MASK}\n  host: db`],
    ['users:\n  - name: app\n    "password":\n      hunter2hunter2', `users:\n  - name: app\n    "password":\n      ${MASK}`],
    ["- 'api_key':\n    abcd1234efgh5678", `- 'api_key':\n    ${MASK}`],
  ]);
});

test('D4: the value on the next line may be quoted — but a quoted word that is that line\'s key is not a value', () => {
  masks([
    ['password:\n  "hunter2hunter2"', `password:\n  "${MASK}"`],
    ["password:\n  'hunter2 hunter2'\nuser: app", `password:\n  '${MASK}'\nuser: app`],
    ['"password":\n  "hunter2hunter2"', `"password":\n  "${MASK}"`],
    ['  - password:\r\n      "hunter2hunter2"\r\n', `  - password:\r\n      "${MASK}"\r\n`],
    ['secrets:\n  "db-password": "hunter2hunter2"', `secrets:\n  "db-password": "${MASK}"`],
    ['secrets:\n  "DB_PASSWORD"="hunter2hunter2"', `secrets:\n  "DB_PASSWORD"="${MASK}"`],
  ]);
  keeps(['password:\n  "<password>"', 'password:\n  "$DB_PASSWORD"', 'password:\n  "short"', 'secrets:\n  "database": "shop"', 'if token:\n    "hunter2hunter2"']);
});

// ── every new path stays linear ─────────────────────────────────────────────────────────────────
test('D1–D4: the new rules stay linear on hostile input', () => {
  const begin = '-----BEGIN PRIVATE KEY-----';
  const end = '-----END PRIVATE KEY-----';
  const shapes = {
    // D1: a stand-in is read inside
    'a quoted stand-in holding pairs': (n) => `token="$(${rep('password=abcdefgh ', n)})"`,
    'a quoted stand-in holding stand-ins': (n) => `token="$(${rep('token=${A} ', n)})"`,
    'a quoted stand-in holding quoted stand-ins': (n) => `token="$(${rep("token='${A}' ", n)})"`,
    'a stand-in holding expansions with defaults': (n) => `token=\${${rep('token:-${token:-', n)}}`,
    'the same inside quotes': (n) => `token="\${${rep('token:-${token:-', n)}}"`,
    'stand-ins one after another': (n) => rep('token=${token:-abcdefgh} ', n),
    'stand-ins nested with a pair at every level': (n) => `token=${rep('${password=a,token=', n)}}`,
    'stand-ins nested in quotes of both kinds in turn': (n) => `token="${rep('${token=\'${token="', n)}}"`,
    'substitutions holding expansions, one after another': (n) => rep('token="$(x password=${token:-${token:-${token:-${token:-abcdefgh}}}})" ', n),
    'a stand-in holding flags': (n) => `token="<${rep('--token x ', n)}>"`,
    'a stand-in holding flags with a dash after them': (n) => `token="$(${rep('--token -a=token=b ', n)})"`,
    // D2: calls and indexes are followed to their closing bracket
    'calls that close far away': (n) => `token=${rep('f(token=', n)}${')'.repeat(n / 8)}`,
    'indexes that close far away': (n) => `token=${rep('a[token:', n)}${']'.repeat(n / 8)}`,
    'calls that never close': (n) => rep('token=f(a ', n),
    'a chain of calls': (n) => `token=f${rep('(a)', n)}`,
    'a chain of calls holding keys': (n) => `token=f${rep('(token=g())', n)}`,
    'a chain of calls holding values': (n) => `token=f${rep('(token=1)', n)}`,
    'a chain of members, calls and indexes': (n) => `token=${rep('a.b(c)->d::e[f]', n)}`,
    'a chain whose members are keys': (n) => `token=a()${rep('.token', n)}`,
    'calls one after another': (n) => rep('token=f(a),', n),
    'calls inside calls, each closed': (n) => rep(`token=${'f('.repeat(30)}${')'.repeat(30)} `, n),
    'brackets of both kinds, never paired': (n) => `token=${rep('a(b[', n)}`,
    // D3: BEGIN is paired with END
    'BEGIN lines and one END far away': (n) => `${rep(`${begin}\n`, n)}${end}`,
    'BEGIN lines and END lines in turn': (n) => rep(`${begin} and ${end}\n`, n),
    'the same with key material at the very end': (n) => `${rep(`${begin} and ${end}\n`, n)}${'A'.repeat(64)}`,
    'BEGIN lines over short runs, then END': (n) => `${rep(`${begin}\n${'A'.repeat(15)}\n`, n)}${end}`,
    'many BEGIN lines before each END': (n) => rep(`${`${begin}\n`.repeat(100)}${end}\n`, n),
    'the same with key material before each END': (n) => rep(`${`${begin}\n`.repeat(100)}x ${'A'.repeat(16)}\n${end}\n`, n),
    'numbered blocks one after another': (n) => rep(`1\t${begin}\n2\t${'A'.repeat(64)}\n3\t${end}\n`, n),
    'END lines, then BEGIN lines': (n) => `${rep(`${end}\n`, n / 2)}${rep(`${begin}\n`, n / 2)}`,
    // D4: the key is the first word of its line
    'keys under deep indentation': (n) => rep(`${' '.repeat(200)}token:\n`, n),
    'one key after a very long indentation': (n) => `${' '.repeat(n)}- "token":\n  x`,
    'keys that are not the first word': (n) => rep('if token:\n    return x\n', n),
    'spaces between words, then a key': (n) => `${rep('x     ', n)}token:\n  abcdefgh`,
    'quotes opened on the line after the key': (n) => rep('token:\n  "', n),
    'quoted keys on the line after the key': (n) => rep('token:\n  "abcdefgh": ', n),
    'long quoted values on the line after the key': (n) => rep(`token:\n  "${'a '.repeat(500)}\n`, n),
  };
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(400_000), make(100_000), (text) => redact(text, { emails: true }));
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
});
