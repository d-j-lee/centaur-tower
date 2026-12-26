// What stands right before a token or a command in the text of a string: the letter or digit that ends an escape (\n as
// JSON writes a line break), or a terminal's colour code, is no part of the word after it, so every rule that starts at a
// word starts there too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { redact, MASK } from '../../src/core/redact.js';

// Token-shaped fixtures are assembled from pieces, so that this file holds no contiguous token.
const glue = (...parts) => parts.join('');
const MIXED = 'Qx7Jk2Vw9Zp4Bq8Lm3Rt6Yn5Hd1Gf0Sc';
const mixed = (n) => MIXED.repeat(Math.ceil(n / MIXED.length)).slice(0, n);
const S = 'S3cr3t!x9';

/** Bare tokens: each goes whole. */
const TOKENS = {
  'Anthropic': glue('sk-', 'ant-', mixed(24)), 'sk-': glue('s', 'k-', mixed(30)), 'Stripe': glue('sk_', 'live_', mixed(20)), 'GitHub': glue('gh', 'p_', mixed(36)), 'GitHub, fine-grained': glue('github', '_pat_', mixed(40)),
  'GitLab': glue('gl', 'pat-', mixed(24)), 'GitLab trigger': glue('gl', 'ptt-', mixed(24)), 'webhook secret': glue('wh', 'sec_', mixed(32)), 'npm': glue('np', 'm_', mixed(36)), 'Hugging Face': glue('h', 'f_', mixed(34)),
  'Google API key': glue('AI', 'za', mixed(36)), 'AWS key id': glue('AK', 'IA', 'Q7JK2VWZ4BXLM3RT'), 'Slack': glue('xo', 'xb-', mixed(24)), 'JWT': glue('ey', 'J', mixed(20), '.', mixed(30), '.', mixed(20)), 'Bearer': glue('Bea', 'rer ', mixed(30)),
  'Groq': glue('gs', 'k_', mixed(52)), 'Google refresh token': glue('1/', '/0', mixed(100)), 'Databricks': glue('da', 'pi', '3f9a07c4e1b85d26'.repeat(2)), 'Telegram bot': glue('48395', '74813:A', 'A', mixed(33)), 'SendGrid': glue('S', 'G.', mixed(22), '.', mixed(43)),
};
/** Secrets known by what stands around them, and the commands that take one: ▮ is the secret. */
const PLACES = [
  glue('hooks.slack', '.com/serv', 'ices/▮'), 'Authorization: Basic ▮', 'https://me:▮@h.example/x', 'machine h.example login bob password ▮',
  'curl -u me:▮ h.local/x', 'http -a me:▮ h.local/x', 'mysql -u root -p▮ shop', 'mariadb-dump -p▮ shop', 'sshpass -p ▮ ssh h', 'docker login -u me -p ▮ r.example', 'podman login -u me -p ▮ r.example', 'vault login ▮', 'aws configure set aws_secret_access_key ▮',
  'setx DB_PASSWORD ▮', 'SetEnvironmentVariable("DB_PASSWORD","▮")', 'ConvertTo-SecureString ▮ -AsPlainText', 'sqlcmd -S db -U sa -P ▮', 'osql -P ▮', 'cmdkey /add:s /user:b /pass:▮', 'net user bob ▮ /add', 'psexec -u bob -p ▮ cmd', 'az login -u app -p ▮',
  '--token ▮', '--password "▮"', 'DB_PASSWORD=▮', 'password: ▮',
];
const secretFor = (row) => (row.startsWith('hooks') || row.includes('Basic') ? mixed(20) : row.startsWith('vault') ? 'hvsAbCd.12345678' : S);
/** Every token and every place, each right after `before`. */
function maskedAfter(before) {
  for (const [name, token] of Object.entries(TOKENS)) {
    assert.equal(redact(`cd app${before}${token} end`), `cd app${before}${MASK} end`, `${name} after ${JSON.stringify(before)}`);
  }
  for (const row of PLACES) {
    const want = `cd app${before}${row.replace('▮', MASK)} `;
    assert.equal(redact(`cd app${before}${row.replace('▮', secretFor(row))} `), want, `${row} after ${JSON.stringify(before)}`);
    assert.equal(redact(want), want, `${row}: masking twice changes nothing`);
  }
}

test('escapes: a token or a command right after an escaped line break, tab, or another escape is masked as at the start of a line', () => {
  for (const before of ['\\n', '\\r\\n', '\\n\\t', '\\t', '\\b', '\\f', '\\r']) maskedAfter(before);
  for (const before of ['\\\\n', '\\\\r\\\\n\\\\t', '\\\\\\\\n']) maskedAfter(before);       // JSON inside JSON, once and twice more
  for (const before of ['\\u000a', '\\u000A', '\\u0009', '\\\\u000a', '\\u0020', '\\x0a', '\\\\x0A']) maskedAfter(before);
  for (const before of ['\\u0026\\u0026', '\\\\u0026\\\\u0026']) maskedAfter(before);       // && as Go's JSON writes it
  // They are no blanks: what a flag has after it here is the end of a tag, not a value.
  for (const tag of ['code', 'strong', 'blockquote']) {
    const html = `\\u003c${tag}\\u003e--token\\u003c/${tag}\\u003e takes one`;
    assert.equal(redact(html), html);
  }
});

test('escapes: a token or a command right after a colour code of a terminal is masked as at the start of a word', () => {
  // grep's colours, a prompt's, 24-bit ones; the ESC as it is, and as JSON, JavaScript, bash and printf write it.
  for (const before of ['\x1b[33m', '\x1b[0;1;32m', '\x1b[m', '\x1b[01;31m\x1b[K', '\x1b[38;2;10;20;30;48;2;1;2;3m', '\x1b[33m\t', '\x1b[?25h']) maskedAfter(before);
  for (const before of ['\\u001b[33m', '\\u001B[0m', '\\\\u001b[1;31m', '\\x1b[33m', '\\e[33m', '\\033[0;33m']) maskedAfter(before);
  const text = (secret) => `\x1b[1mmysql\x1b[0m -u root \x1b[33m-p${secret}\x1b[0m && \x1b[32m--token\x1b[0m \x1b[33m${secret}\x1b[0m`;
  assert.equal(redact(text(S)).includes(S), false, redact(text(S)));
});

test('escapes: a script in the text of a JSON string, itself in the text of another, shows no password of any of its lines', () => {
  const script = ['cd app', `mysql -u root -p${S} shop`, `\tsshpass -p ${S} ssh h`, `sqlcmd -S db -U sa -P ${S}`, `net user bob ${S} /add`, `\t\tcmdkey /add:s /user:b /pass:${S}`, `curl -u me:${S} h.local/x`, `echo ${TOKENS.GitHub}`, `${TOKENS.Groq}`, `docker login -u me -p '${S}' r.example`, `deploy \\`, `\t--token ${S} \\`, `--password '${S}'`, 'exit 0'].join('\r\n');
  let text = script;
  for (let depth = 0; depth < 4; depth += 1) {
    const out = redact(text);
    assert.equal(out.includes('S3cr3t') || out.includes(mixed(20)), false, `written ${depth} times as JSON: ${out}`);
    assert.ok(out.includes('cd app') && out.includes('echo') && out.includes('r.example') && out.includes('exit 0'), out);
    text = JSON.stringify({ script: text });
  }
});

test('escapes: an address found only behind an escape is shown as an address, not as a secret', () => {
  const row = (name) => JSON.stringify({ to: `hi\n${name}, bye` });
  assert.equal(redact(row('"kim lee"@corp.example'), { emails: true }), row('‹email›'));
  assert.equal(redact(row('"kim lee"@corp.example')), row('"kim lee"@corp.example'));
});

test('escapes: a value that ends its line takes the command or the key of the next line with it, and what that one is given is masked all the same', () => {
  const lines = [
    'aws configure set aws_secret_access_key ▮', 'vault login hvs.▮', 'docker login -u me -p ▮', 'sshpass -p ▮', 'mysql -u root -p▮', 'machine h.example login bob password ▮', 'curl https://h.example -u me:▮', 'http h.local/x -a me:▮',
    'password: ▮', 'api_key = ▮', 'DB_PASSWORD=▮', '--token ▮', 'sqlcmd -S db -P ▮', 'setx DB_PASSWORD ▮', 'cmdkey /add:s /pass:▮', 'net user bob ▮', 'psexec -u bob -p ▮', 'az login -u app -p ▮', 'ConvertTo-SecureString -AsPlainText ▮', 'https://me:▮@h.example',
  ];
  for (const one of ['aws configure set aws_access_key_id ▮', ...lines]) {
    for (const two of lines) {
      const script = `${one.replace('▮', 'P1first!9')}\n${two.replace('▮', 'Q2second!7')}\r\n${two.replace('▮', 'R3third!5')}\nexit 0`;
      for (const text of [JSON.stringify({ script }), JSON.stringify(JSON.stringify([script]))]) {
        const out = redact(text);
        assert.equal(/second|third/.test(out) || (out.includes('first') && !one.includes('_id')), false, `${text}\n${out}`);
      }
    }
  }
});

test('escapes: a flag that starts a continued line of a command is read there too', () => {
  for (const command of [
    'mysql -u root \\\n\t-p▮ shop', 'curl h.local/x \\\n\t-u me:▮ -s', 'http h.local/x \\\n\t-a me:▮ -v', 'curl https://h.example/x \\\n--user me:▮ -s', 'deploy \\\n\t--token ▮ --force', 'deploy \\\n--api-key ▮ --force', 'vault login \\\n-token ▮ -no-print',
    'sshpass \\\n  -p ▮ ssh h', 'docker login -u me \\\r\n  -p ▮ r.example', 'aws configure set \\\n  aws_secret_access_key ▮ --profile x', 'sqlcmd -S db \\\n  -U sa \\\n  -P ▮ -Q x', 'sqlcmd -S db ^\r\n  -P ▮ -Q x', 'sqlcmd -S db `\n  -P ▮ -Q x',
  ]) {
    let text = command;
    for (let depth = 0; depth < 3; depth += 1) {
      assert.equal(redact(text.replace('▮', S)), text.replace('▮', MASK), text);
      text = JSON.stringify([text]);
    }
  }
});

test('escapes: the words of a command may stand apart by an escaped tab', () => {
  for (const command of ['net\tuser\tbob\t▮\t/add', 'az\tlogin\t-u\tapp\t-p\t▮\t--tenant t', 'docker\tlogin -u me -p ▮ r.example', 'sqlcmd\t-S\tdb\t-P\t▮\t-Q x', 'mysql\t-u root\t-p▮\tshop']) {
    let text = command;
    for (let depth = 0; depth < 3; depth += 1) {
      assert.equal(redact(text.replace('▮', S)), text.replace('▮', MASK), text);
      text = JSON.stringify([text]);
    }
  }
});

test('escapes: a value whose closing quote was cut off ends before the escape that ends its line, not inside it', () => {
  for (const end of ['\\n', '\\r\\n', '\\\\n', '\\u000a']) {
    const text = (secret) => `cd app${end}sqlcmd -S db -P \\"${secret}${end}next line`;
    assert.equal(redact(text(S)), text(MASK));
  }
});

test('escapes: a net user line whose password reads like a word is told by the option after it, though the next line follows in the same string', () => {
  for (const next of ['net localgroup administrators bob /add', 'echo all done']) {
    const text = (secret) => `net user bob ${secret} /add\r\n${next}`;
    assert.equal(redact(text('hunter')), text(MASK));
    assert.equal(redact(JSON.stringify({ script: text('hunter') })), JSON.stringify({ script: text(MASK) }));
    assert.equal(redact(JSON.stringify(JSON.stringify(text('hunter').replace('\r', '')))), JSON.stringify(JSON.stringify(text(MASK).replace('\r', ''))));
  }
});

test('escapes: a path of Windows is masked where it was, and a word that only ends like an escape is a word', () => {
  for (const path of ['C:\\new\\', 'C:\\tools\\', 'D:\\repo\\build\\', '\\\\srv\\share\\', 'C:\\\\new\\\\']) {
    assert.equal(redact(`${path}${TOKENS.GitHub}`), `${path}${MASK}`, path);
    assert.equal(redact(`${path}net user bob ${S} /add`), `${path}net user bob ${MASK} /add`, path);
    assert.equal(redact(`${path}sqlcmd.exe -S db -P ${S}`), `${path}sqlcmd.exe -S db -P ${MASK}`, path);
  }
  for (const before of ['n', 't', 'r', 'u000a', 'x0a', 'nn', '\\nx', '\\q', '\\u00a', '\\u000ax', '[33m', '\x1b[33mx']) {
    assert.equal(redact(`${before}${TOKENS.GitHub}`), `${before}${TOKENS.GitHub}`, JSON.stringify(before));
    assert.equal(redact(`${before}net user bob ${S} /add`), `${before}net user bob ${S} /add`, JSON.stringify(before));
    assert.equal(redact(`${before}sshpass -p ${S} ssh h`), `${before}sshpass -p ${S} ssh h`, JSON.stringify(before));
  }
});

test('escapes: hostile input stays linear — escapes again and again, alone and before every start of a word', () => {
  const rep = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
  const shapes = {};
  for (const code of ['\\n', '\\\\n', '\\r', '\\r\\', '\\u000a', '\\u000', '\\', '\\\\\\n', '^\\n', '\x1b[33m', '\x1b[', '\x1b[1;', '\\u001b[33m', '\\u001b[;', '\\e[', '\\033', '\x1b[33m\x1b[K']) shapes[`${code} on and on`] = (n) => rep(code, n);
  for (const start of ['mysql -p', 'sshpass -e ', 'docker login ', 'vault login ', 'aws configure set ', 'net user ', 'sqlcmd -S ', 'cmdkey ', 'setx ', 'psexec ', 'az login ', 'curl -u ', 'machine a.b ', '--token ', 'a://b:', 'eyJ', 'sk-', '1234567:AA', 'token', '-----BEGIN PRIVATE KEY-----']) {
    for (const code of ['\\n', '\\u000a', '\\\\\\n', '\x1b[33m', '\\u001b[33m']) shapes[`${code}${start} on and on`] = (n) => rep(`${code}${start}`, n);
    shapes[`${start}\\\\\\n\\\\\\n on and on`] = (n) => start + rep('\\\\\\n', n);
  }
  for (const before of ['', '-', ' ']) shapes[`${before}sshpass -e on and on`] = (n) => rep(`${before}sshpass -e `, n);
  shapes['a colour code with no end'] = (n) => `\x1b[${rep('1;', n)}m`;
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(60_000), make(15_000), (text) => { redact(text); });
    assert.ok(g.ok, `${JSON.stringify(name)}: ${g.detail}`);
  }
});
