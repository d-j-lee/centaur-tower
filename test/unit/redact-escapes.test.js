// What stands right before a token or a command in the text of a string: the letter or digit that ends an escape (\n as
// JSON writes a line break), or a terminal's colour code, is no part of the word after it, so every rule that starts at a
// word starts there too. And what a quote in that text is: \" as JSON writes it, which opens and closes a value as " does.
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

test('escapes: a password in double quotes is masked in the text of a string, itself in the text of another, as it is in a line of its own', () => {
  const commands = [
    'mysql -u root -p"▮" shop', 'mariadb-dump -p"▮" shop', 'sshpass -p "▮" ssh h', 'sshpass -v -p"▮" ssh h', 'docker login -u me -p "▮" r.example', 'podman login -p"▮" r.example', 'deploy --password "▮" x', 'deploy --ACCESS-TOKEN "▮"', 'deploy --api-key "▮" -v',
    'mysql -p"▮" a && ls -p"x" | mysql -u b -p"▮"', 'docker login -p "▮" a; podman login -p "▮" b; sshpass -p "▮" ssh h; deploy --token "▮" --secret "▮"', 'cd app\nmysql -p"▮" shop\n\tdocker login -p "▮" r.example\nsshpass -p "▮" ssh h\npodman login -p "▮" r.example\ndeploy --token "▮"',
  ];
  for (const command of commands) {
    for (const secret of [S, 'two words 1', '-S3cr3t&x;9|', 'C:\\S3cr3t']) {
      let text = command.replaceAll('▮', secret);
      let want = command.replaceAll('▮', MASK);
      for (let depth = 0; depth < 4; depth += 1) {
        assert.equal(redact(text), want, `written ${depth} times as JSON`);
        assert.equal(redact(want), want, 'masking twice changes nothing');
        [text, want] = [JSON.stringify([text]), JSON.stringify([want])];
      }
    }
    // Cut off before the quote that closes the last one.
    for (const depth of [1, 2]) {
      const cut = (secret) => { let text = command.slice(0, command.lastIndexOf('▮') + 1).replaceAll('▮', secret); for (let i = 0; i < depth; i += 1) text = JSON.stringify(text).slice(0, -1); return text; };
      assert.equal(redact(cut(S)), cut(MASK), `cut off, written ${depth} times as JSON`);
    }
  }
  // One that starts like what stands after a closing quote, where a blank before the quote says that it opens.
  for (const command of ['sshpass -p "▮" ssh h', 'docker login -p "▮" r.example', 'podman login -p "▮" r.example', 'deploy --token "▮"']) assert.equal(redact(JSON.stringify(command.replace('▮', `, ${S}`))), JSON.stringify(command.replace('▮', MASK)));
  // Whatever stands before the flag; and a flag inside the value of another.
  for (const before of [' ', '\t', ' "', " '", ' `', ' (']) assert.equal(redact(`mysql${before}-p\\"${S}\\" shop`), `mysql${before}-p\\"${MASK}\\" shop`);
  assert.equal(redact(String.raw`--token \"run --secret \\\"${S}\\\" now\" end`), String.raw`--token \"${MASK}\" end`);
  assert.equal(redact('sshpass -p \\\\ ssh h'), `sshpass -p ${MASK} ssh h`, 'backslashes before no quote are a word like any other');
  assert.equal(redact(`docker login -p \\"password=\\"${S}`).includes(S), false, 'read last, so that the other rules find what they would without these');
  // As long as the backslashes before its quote.
  for (const command of ['mysql -p"▮" shop', 'sshpass -p "▮" ssh h', 'docker login -p "▮" r.example', 'podman login -p"▮" r.example']) {
    for (const [depth, secret] of ['a', 'a1b', 'a1b2c3d'].entries()) {
      let [text, want] = [command.replace('▮', secret), command.replace('▮', MASK)];
      for (let i = 0; i <= depth; i += 1) [text, want] = [JSON.stringify([text]), JSON.stringify([want])];
      assert.equal(redact(text), want);
    }
  }
});

test('escapes: a quote in the text of a string that holds a stand-in, or closes a mention of the flag, opens no password', () => {
  const kept = [
    'mysql -p"$PW" shop', 'docker login -u me -p "${PW}" r', 'podman login -p "<password>" r', 'sshpass -p "%PW%" ssh h', 'deploy --password "$PW" x', 'deploy --token "{{ token }}"',
    'Use "docker login -p" and "--password-stdin" instead.', 'say "mysql -p", then "the password"', '["podman login -p", "sshpass -p"]', 'It is "docker login -p". Then "this".', 'It is "mysql -p"\nand then "this one"', 'a "--password" flag and "a word"', 'takes "--token", or "none of them"',
  ];
  for (const row of kept) {
    let text = JSON.stringify([row]);
    for (let depth = 1; depth < 4; depth += 1) { assert.equal(redact(text), text, `written ${depth} times as JSON`); text = JSON.stringify([text]); }
  }
});

test('the login of one tool named right after another takes no password from it', () => {
  // What stands right after a -p is read as a password: here the name of the next command, whose own is masked all the same.
  for (const next of ['docker login -p ▮ r.example', 'sshpass -p ▮ ssh h', 'docker login -u me -p "▮" r.example']) {
    const out = redact(`podman login -p/${next.replace('▮', S)}`);
    assert.ok(!out.includes(S) && out.endsWith(next.slice(next.indexOf('▮')).replace('▮', MASK)), out);
  }
  assert.equal(redact(`docker login -p/podman login -p ${S} r.example`).includes(S), false);
  assert.equal(redact(`curl -u me:vault login hvs.${S}`), `curl -u me:${MASK} login ${MASK}`);
  assert.equal(redact(`podman login -p ${S} a && docker login -p ${S} b && podman login -p ${S} c`), `podman login -p ${MASK} a && docker login -p ${MASK} b && podman login -p ${MASK} c`);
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
  // A flag that takes a password, and the quotes a string writes, again and again; a flag as an option of the command before it.
  for (const command of ['-sshpass -e', 'sshpass -p', 'docker login -p', 'podman login -p', 'mysql -p', '--token']) {
    for (const quote of ['', ' \\"', ' \\"a\\"']) shapes[`${command}${quote} on and on`] = (n) => rep(`${command}${quote} `, n);
    shapes[`${command}, then a quote that never closes`] = (n) => `${command} \\"${rep('a ', n)}`;
    shapes[`${command}, then quotes on and on`] = (n) => `${command} ${rep('\\"', n)}`;
    shapes[`${command} with a longer run of backslashes each time`] = (n) => { let text = ''; for (let k = 1; text.length < n; k += 1) text += `${command} ${'\\'.repeat(k)}"a `; return text.slice(0, n); };
  }
  shapes['a colour code with no end'] = (n) => `\x1b[${rep('1;', n)}m`;
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(60_000), make(15_000), (text) => { redact(text); });
    assert.ok(g.ok, `${JSON.stringify(name)}: ${g.detail}`);
  }
});
