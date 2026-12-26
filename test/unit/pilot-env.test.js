import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CREDENTIAL_VARS, OS_VARS, PROXY_VARS, PLATFORMS, credentialNames, allowListEnv, subtractEnv } from '../../src/core/pilot/env.js';

const LINUX = { HOME: '/home/a', PATH: '/usr/bin', TMPDIR: '/tmp', LANG: 'ko_KR.UTF-8', HTTPS_PROXY: 'http://proxy:3128', no_proxy: 'localhost', NODE_EXTRA_CA_CERTS: '/etc/ca.pem', GH_TOKEN: 'gho_x', EDITOR: 'vim', CLAUDE_CONFIG_DIR: '/home/a/.claude-work', CENTAUR_HOME: '/elsewhere' };
const WIN = { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', ComSpec: 'C:\\Windows\\system32\\cmd.exe', Path: 'C:\\Windows', PATHEXT: '.COM;.EXE', TEMP: 'C:\\T', TMP: 'C:\\T', USERPROFILE: 'C:\\Users\\A', APPDATA: 'C:\\Users\\A\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\A\\AppData\\Local', GH_TOKEN: 'gho_x' };
const where = { configDir: '/home/a/.claude', centaurHome: '/home/a/.centaur' };

test('env: the lists, in order and frozen — twenty-six credential and provider variables, the variables each OS needs (with where Claude Code finds Git Bash on Windows), the proxy ones with the TLS material a company\'s proxy needs, the platform names it knows', () => {
  assert.deepEqual([...CREDENTIAL_VARS], [
    'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_USE_GATEWAY_AUTH',
    'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_FEDERATION_RULE_ID', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_UNIX_SOCKET', 'ANTHROPIC_CUSTOM_HEADERS',
    'AWS_BEARER_TOKEN_BEDROCK', 'ANTHROPIC_FOUNDRY_API_KEY', 'ANTHROPIC_FOUNDRY_AUTH_TOKEN', 'ANTHROPIC_AWS_API_KEY', 'ANTHROPIC_IDENTITY_TOKEN', 'ANTHROPIC_IDENTITY_TOKEN_FILE',
    'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR', 'CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR',
  ]);
  assert.deepEqual([...OS_VARS.win32], ['SystemRoot', 'windir', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'CLAUDE_CODE_GIT_BASH_PATH']);
  assert.deepEqual([...OS_VARS.other], ['HOME', 'PATH', 'TMPDIR', 'LANG']);
  assert.deepEqual([...PROXY_VARS], ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'NODE_EXTRA_CA_CERTS', 'CLAUDE_CODE_CERT_STORE', 'CLAUDE_CODE_DISABLE_LOOPED_CROSS_CERT_DROP', 'CLAUDE_CODE_CLIENT_CERT', 'CLAUDE_CODE_CLIENT_KEY', 'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE']);
  assert.deepEqual([...PLATFORMS], ['aix', 'android', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos', 'win32']);
  for (const list of [CREDENTIAL_VARS, OS_VARS, OS_VARS.win32, OS_VARS.other, PROXY_VARS, PLATFORMS]) assert.ok(Object.isFrozen(list));
});

test('env: the allow list — the OS\'s variables, the proxy ones, CENTAUR_HOME and that account\'s CLAUDE_CONFIG_DIR, nothing else; Path is PATH on Windows (D114)', () => {
  assert.deepEqual(allowListEnv(LINUX, { platform: 'linux', ...where }), { env: { HOME: '/home/a', PATH: '/usr/bin', TMPDIR: '/tmp', LANG: 'ko_KR.UTF-8', HTTPS_PROXY: 'http://proxy:3128', no_proxy: 'localhost', NODE_EXTRA_CA_CERTS: '/etc/ca.pem', CENTAUR_HOME: '/home/a/.centaur', CLAUDE_CONFIG_DIR: '/home/a/.claude' } });
  const w = allowListEnv(WIN, { platform: 'win32', configDir: 'C:\\Users\\A\\.claude', centaurHome: 'C:\\Users\\A\\.centaur' });
  assert.deepEqual(Object.keys(w.env).sort(), ['SystemRoot', 'windir', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'CENTAUR_HOME', 'CLAUDE_CONFIG_DIR'].sort());
  assert.equal(w.env.PATH, 'C:\\Windows');
});

test('env: a credential variable in the tower\'s environment and no declaration — the account is not turned on, and the names say why (pilot_env_credential); declared, it goes to that account alone', () => {
  const env = { ...LINUX, ANTHROPIC_API_KEY: 'sk-ant-x', ANTHROPIC_BASE_URL: 'https://gw.example' };
  assert.deepEqual(allowListEnv(env, { platform: 'linux', ...where }), { refused: 'pilot_env_credential', names: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'] });
  assert.deepEqual(allowListEnv(env, { platform: 'linux', ...where, declared: ['ANTHROPIC_API_KEY'] }), { refused: 'pilot_env_credential', names: ['ANTHROPIC_BASE_URL'] });
  const both = allowListEnv(env, { platform: 'linux', ...where, declared: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'] });
  assert.deepEqual([both.env.ANTHROPIC_API_KEY, both.env.ANTHROPIC_BASE_URL], ['sk-ant-x', 'https://gw.example']);
});

test('env: on Windows a name is matched without case — anthropic_api_key is a credential variable; elsewhere it is another name', () => {
  assert.deepEqual(credentialNames({ anthropic_api_key: 'x' }, { platform: 'win32' }), ['ANTHROPIC_API_KEY']);
  assert.deepEqual(credentialNames({ anthropic_api_key: 'x' }, { platform: 'linux' }), []);
});

test('env: names only — no value is read to find them', () => {
  const env = new Proxy({ ANTHROPIC_API_KEY: 1, HOME: 1 }, { get(_, key) { throw new Error(`read ${String(key)}`); } });
  assert.deepEqual(credentialNames(env, { platform: 'linux' }), ['ANTHROPIC_API_KEY']);
});

test('env: a session the autopilot makes keeps the tower\'s environment, less the undeclared credential variables, with its account\'s CLAUDE_CONFIG_DIR (D114)', () => {
  assert.deepEqual(subtractEnv({ ...LINUX, ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_USE_BEDROCK: '1' }, { platform: 'linux', configDir: '/home/a/.claude' }), { ...LINUX, CLAUDE_CONFIG_DIR: '/home/a/.claude' });
  assert.equal(subtractEnv({ ...LINUX, CLAUDE_CODE_USE_BEDROCK: '1' }, { platform: 'linux', configDir: '/c', declared: ['CLAUDE_CODE_USE_BEDROCK'] }).CLAUDE_CODE_USE_BEDROCK, '1');
  const w = subtractEnv({ ...WIN, claude_config_dir: 'X', Anthropic_Api_Key: 'k' }, { platform: 'win32', configDir: 'C:\\c' });
  assert.deepEqual(Object.keys(w).filter((k) => /^(claude_config_dir|anthropic_api_key)$/i.test(k)), ['CLAUDE_CONFIG_DIR']);
  assert.equal(w.CLAUDE_CONFIG_DIR, 'C:\\c');
  assert.equal(w.GH_TOKEN, 'gho_x', 'a made session works as a person\'s does');
});

test('env: the value of a credential variable nobody declared is never read — the allow list refuses and the subtraction drops it by its name alone; an own __proto__ key brings none in through the output\'s prototype', () => {
  const env = new Proxy({ ...LINUX, ANTHROPIC_API_KEY: 'k', claude_code_oauth_token: 't' }, {
    get(target, key) { if (/^(anthropic_api_key|claude_code_oauth_token)$/i.test(String(key))) throw new Error(`read ${String(key)}`); return target[key]; },
  });
  assert.deepEqual(allowListEnv(env, { platform: 'win32', configDir: 'C:\\c', centaurHome: 'C:\\h' }), { refused: 'pilot_env_credential', names: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] });
  const made = subtractEnv(env, { platform: 'win32', configDir: 'C:\\c' });
  assert.deepEqual(Object.keys(made).filter((k) => /token|api_key/i.test(k)), ['GH_TOKEN']);
  const smuggled = JSON.parse('{"__proto__":{"ANTHROPIC_API_KEY":"leak"},"HOME":"/h"}');
  for (const out of [subtractEnv(smuggled, { platform: 'linux', configDir: '/c' }), allowListEnv(smuggled, { platform: 'linux', ...where }).env]) {
    assert.equal(Object.getPrototypeOf(out), Object.prototype);
    const walked = [];
    for (const key in out) walked.push(key); // what spawn walks: inherited keys too
    assert.deepEqual(walked.filter((key) => CREDENTIAL_VARS.includes(key)), [], walked.join(' '));
  }
});

test('env: a platform is required — without one, or with one that is not a name, each function throws rather than match letter for letter (a Windows caller would pass on anthropic_api_key)', () => {
  for (const platform of [undefined, null, '', 32]) {
    assert.throws(() => credentialNames({ anthropic_api_key: 'x' }, { platform }), TypeError);
    assert.throws(() => allowListEnv(LINUX, { platform, ...where }), TypeError);
    assert.throws(() => subtractEnv({ anthropic_api_key: 'x' }, { platform, configDir: '/c' }), TypeError);
  }
  assert.throws(() => credentialNames({ anthropic_api_key: 'x' }), TypeError);
  assert.throws(() => allowListEnv(LINUX, null), TypeError);
  assert.throws(() => subtractEnv(LINUX, null), TypeError);
});

test('env: the account\'s folder is required — a configDir (and, for the allow list, a centaurHome) that is missing or empty throws, so a child never falls back to another account\'s ~/.claude', () => {
  for (const bad of [undefined, null, '', 7]) {
    assert.throws(() => subtractEnv({ CLAUDE_CONFIG_DIR: '/work' }, { platform: 'linux', configDir: bad }), TypeError);
    assert.throws(() => allowListEnv(LINUX, { platform: 'linux', configDir: bad, centaurHome: '/h' }), TypeError);
    assert.throws(() => allowListEnv(LINUX, { platform: 'linux', configDir: '/c', centaurHome: bad }), TypeError);
  }
});

test('env: on Windows the list\'s own spelling wins over an earlier key in another case; elsewhere the subtraction matches letter for letter', () => {
  const w = allowListEnv({ ...WIN, https_proxy: 'http://lower:1', HTTPS_PROXY: 'http://upper:2', PATH: 'C:\\Upper' }, { platform: 'win32', configDir: 'C:\\c', centaurHome: 'C:\\h' });
  assert.deepEqual([w.env.HTTPS_PROXY, w.env.https_proxy, w.env.PATH, w.env.Path], ['http://upper:2', undefined, 'C:\\Upper', undefined]);
  const made = subtractEnv({ ...LINUX, anthropic_api_key: 'x', claude_config_dir: 'y' }, { platform: 'linux', configDir: '/c' });
  assert.deepEqual([made.anthropic_api_key, made.claude_config_dir, made.CLAUDE_CONFIG_DIR], ['x', 'y', '/c']);
});

test('env: a declaration passes credential variables only, under the list\'s spelling on Windows, and gives one spelling of each name it sets', () => {
  assert.equal(allowListEnv(LINUX, { platform: 'linux', ...where, declared: ['GH_TOKEN', 'EDITOR'] }).env.GH_TOKEN, undefined, 'declaring a name the list does not hold widens nothing');
  const w = allowListEnv({ ...WIN, anthropic_api_key: 'k', https_proxy: 'http://p:3128', HTTPS_PROXY: 'http://p:3128' }, { platform: 'win32', configDir: 'C:\\c', centaurHome: 'C:\\h', declared: ['ANTHROPIC_API_KEY'] });
  assert.deepEqual(Object.keys(w.env).filter((k) => /^(anthropic_api_key|https_proxy)$/i.test(k)).sort(), ['ANTHROPIC_API_KEY', 'HTTPS_PROXY']);
  assert.deepEqual([w.env.ANTHROPIC_API_KEY, w.env.HTTPS_PROXY], ['k', 'http://p:3128']);
});

test('env: the platform must be exactly one of Node\'s platform names — a spelling it does not know (windows, Win32, " win32", cygwin) throws rather than fall to letter-for-letter matching and pass anthropic_api_key on', () => {
  for (const platform of ['windows', 'Win32', 'WIN32', ' win32', 'win32 ', 'cygwin', 'msys', 'Linux', 'linux\n', 'constructor', '__proto__', 'toString']) {
    assert.throws(() => credentialNames({ anthropic_api_key: 'x' }, { platform }), TypeError, JSON.stringify(platform));
    assert.throws(() => allowListEnv(WIN, { platform, configDir: 'C:\\c', centaurHome: 'C:\\h' }), TypeError, JSON.stringify(platform));
    assert.throws(() => subtractEnv({ anthropic_api_key: 'x' }, { platform, configDir: 'C:\\c' }), TypeError, JSON.stringify(platform));
  }
  for (const platform of ['aix', 'android', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos']) {
    assert.deepEqual(credentialNames({ ANTHROPIC_API_KEY: 'x', anthropic_api_key: 'y' }, { platform }), ['ANTHROPIC_API_KEY'], platform);
    assert.equal(subtractEnv({}, { platform, configDir: '/c' }).CLAUDE_CONFIG_DIR, '/c', platform);
  }
});

test('env: the account\'s folder and CENTAUR_HOME are absolute paths for the platform with no blank around them — a relative path, "~" (spawn does not expand it), a path rooted on the current drive or a blank around it throws, so a child never lands in a folder nobody meant', () => {
  const posixBad = [' ', '\t', '\n', '.', 'relative/dir', '~/.claude-work', '~', ' /home/a/.claude', '/home/a/.claude ', '/home/a/.claude\n', '\u00a0/home/a', 'C:\\Users\\A\\.claude'];
  for (const bad of posixBad) {
    assert.throws(() => subtractEnv({}, { platform: 'linux', configDir: bad }), TypeError, JSON.stringify(bad));
    assert.throws(() => allowListEnv({}, { platform: 'darwin', configDir: bad, centaurHome: '/h' }), TypeError, JSON.stringify(bad));
    assert.throws(() => allowListEnv({}, { platform: 'linux', configDir: '/c', centaurHome: bad }), TypeError, JSON.stringify(bad));
  }
  const winBad = [' ', 'C:', 'C:relative', '\\Users\\A\\.claude', '/c', 'relative\\dir', '~\\.claude', ' C:\\c', 'C:\\c ', '\\\\server', '\\\\server\\', '\\\\'];
  for (const bad of winBad) {
    assert.throws(() => subtractEnv({}, { platform: 'win32', configDir: bad }), TypeError, JSON.stringify(bad));
    assert.throws(() => allowListEnv({}, { platform: 'win32', configDir: bad, centaurHome: 'C:\\h' }), TypeError, JSON.stringify(bad));
    assert.throws(() => allowListEnv({}, { platform: 'win32', configDir: 'C:\\c', centaurHome: bad }), TypeError, JSON.stringify(bad));
  }
  for (const good of ['/home/a/.claude', '/', '/home/a/my claude']) {
    assert.equal(subtractEnv({}, { platform: 'linux', configDir: good }).CLAUDE_CONFIG_DIR, good);
    assert.equal(allowListEnv({}, { platform: 'darwin', configDir: good, centaurHome: good }).env.CENTAUR_HOME, good);
  }
  for (const good of ['C:\\Users\\A\\.claude', 'c:/Users/A/.claude', 'D:\\', '\\\\server\\share\\.claude', '//server/share', '\\\\?\\C:\\claude']) {
    assert.equal(subtractEnv({}, { platform: 'win32', configDir: good }).CLAUDE_CONFIG_DIR, good);
    assert.equal(allowListEnv({}, { platform: 'win32', configDir: good, centaurHome: good }).env.CENTAUR_HOME, good);
  }
});

test('env: ANTHROPIC_CUSTOM_HEADERS is a credential variable — it can carry a gateway\'s token in a header — so it goes only to an account that declared it', () => {
  const env = { ...LINUX, ANTHROPIC_CUSTOM_HEADERS: 'x-api-key: sk-ant-WORK' };
  assert.deepEqual(credentialNames(env, { platform: 'linux' }), ['ANTHROPIC_CUSTOM_HEADERS']);
  assert.deepEqual(allowListEnv(env, { platform: 'linux', ...where }), { refused: 'pilot_env_credential', names: ['ANTHROPIC_CUSTOM_HEADERS'] });
  assert.equal(allowListEnv(env, { platform: 'linux', ...where, declared: ['ANTHROPIC_CUSTOM_HEADERS'] }).env.ANTHROPIC_CUSTOM_HEADERS, 'x-api-key: sk-ant-WORK');
  assert.equal(Object.hasOwn(subtractEnv(env, { platform: 'linux', configDir: '/c' }), 'ANTHROPIC_CUSTOM_HEADERS'), false);
  assert.deepEqual(Object.keys(subtractEnv({ ...WIN, anthropic_custom_headers: 'x' }, { platform: 'win32', configDir: 'C:\\c' })).filter((k) => /custom_headers/i.test(k)), []);
});

// Names Claude Code 2.1.358 knows and few people set by hand (GROUND-TRUTH §8 gives each one's grade): a provider's
// switch, a provider's or the API's own credential, where the profiles are, a socket for the requests. Each is found by
// its name, dropped from a made session and refused by the allow list unless the account declared it.
const MORE_CREDENTIALS = ['CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_USE_GATEWAY_AUTH', 'AWS_BEARER_TOKEN_BEDROCK', 'ANTHROPIC_FOUNDRY_API_KEY', 'ANTHROPIC_FOUNDRY_AUTH_TOKEN', 'ANTHROPIC_AWS_API_KEY', 'ANTHROPIC_IDENTITY_TOKEN', 'ANTHROPIC_IDENTITY_TOKEN_FILE', 'ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_UNIX_SOCKET', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR', 'CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR'];

for (const name of MORE_CREDENTIALS) {
  test(`env: ${name} is a credential or provider variable — seen by its name, dropped from a made session, refused by the allow list unless declared, without case on Windows`, () => {
    const env = { ...LINUX, [name]: 'v' };
    assert.deepEqual(credentialNames(env, { platform: 'linux' }), [name]);
    assert.deepEqual(credentialNames({ [name.toLowerCase()]: 'v' }, { platform: 'win32' }), [name]);
    assert.equal(Object.hasOwn(subtractEnv(env, { platform: 'linux', configDir: '/c' }), name), false);
    assert.deepEqual(Object.keys(subtractEnv({ ...WIN, [name.toLowerCase()]: 'v' }, { platform: 'win32', configDir: 'C:\\c' })).filter((k) => k.toUpperCase() === name), []);
    assert.equal(subtractEnv(env, { platform: 'linux', configDir: '/c', declared: [name] })[name], 'v');
    assert.deepEqual(allowListEnv(env, { platform: 'linux', ...where }), { refused: 'pilot_env_credential', names: [name] });
    assert.equal(allowListEnv(env, { platform: 'linux', ...where, declared: [name] }).env[name], 'v');
  });
}

test('env: the allow list keeps the mTLS client certificate, key and passphrase a company\'s proxy asks for on every platform, and where Claude Code finds Git Bash on Windows alone; none of them is a credential variable', () => {
  const tls = { NODE_EXTRA_CA_CERTS: '/etc/ca.pem', CLAUDE_CODE_CERT_STORE: 'system', CLAUDE_CODE_DISABLE_LOOPED_CROSS_CERT_DROP: '1', CLAUDE_CODE_CLIENT_CERT: '/etc/client.pem', CLAUDE_CODE_CLIENT_KEY: '/etc/client.key', CLAUDE_CODE_CLIENT_KEY_PASSPHRASE: 'p' };
  const linux = allowListEnv({ ...LINUX, ...tls, CLAUDE_CODE_GIT_BASH_PATH: '/usr/bin/bash' }, { platform: 'linux', ...where });
  assert.deepEqual(Object.keys(linux.env).sort(), ['HOME', 'PATH', 'TMPDIR', 'LANG', 'HTTPS_PROXY', 'no_proxy', ...Object.keys(tls), 'CENTAUR_HOME', 'CLAUDE_CONFIG_DIR'].sort());
  assert.deepEqual(Object.keys(tls).map((k) => linux.env[k]), Object.values(tls));
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const w = allowListEnv({ ...WIN, claude_code_client_cert: 'C:\\c.pem', CLAUDE_CODE_CLIENT_KEY: 'C:\\c.key', claude_code_git_bash_path: bash }, { platform: 'win32', configDir: 'C:\\c', centaurHome: 'C:\\h' });
  assert.deepEqual([w.env.CLAUDE_CODE_CLIENT_CERT, w.env.CLAUDE_CODE_CLIENT_KEY, w.env.CLAUDE_CODE_GIT_BASH_PATH], ['C:\\c.pem', 'C:\\c.key', bash]);
  assert.deepEqual(credentialNames({ ...tls, CLAUDE_CODE_GIT_BASH_PATH: bash }, { platform: 'win32' }), []);
  assert.deepEqual(subtractEnv({ ...LINUX, ...tls }, { platform: 'linux', configDir: '/c' }), { ...LINUX, ...tls, CLAUDE_CONFIG_DIR: '/c' }, 'a made session keeps them as a person\'s does');
});

test('env: ARCHITECTURE says which of these functions nobody calls yet, and what calls the others', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  const files = ['src', 'web/js', 'scripts', 'bin'].flatMap((dir) => fs.readdirSync(path.join(root, dir), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => path.posix.join(dir, f.split(path.sep).join('/'))));
  // A caller names the module in some import, of whatever form, and the function somewhere.
  const loads = files.map((file) => [file, read(file)]).filter(([, code]) => /(?:from|import)\s*\(?\s*['"`][^'"`]*\/env\.js['"`]/.test(code));
  const callersOf = (name) => loads.filter(([, code]) => new RegExp(`\\b${name}\\b`).test(code)).map(([file]) => file);
  const functions = { allowListEnv, credentialNames, subtractEnv };
  const lines = read('docs/ARCHITECTURE.md').split(/\r?\n/);
  const said = lines.slice(lines.indexOf('### 자식 환경') + 1).find((l) => l.includes('src/core/pilot/env.js')) ?? '';
  const uncalled = said.split(/(?<=다)[.:]/).find((s) => s.includes('부르지 않는다')) ?? '';
  const names = Object.keys(functions);
  assert.deepEqual(names.filter((n) => uncalled.includes(`\`${n}\``)), names.filter((n) => !callersOf(n).length), said);
  assert.deepEqual(callersOf('credentialNames'), ['src/assist/run.js']);
  assert.match(said, /`credentialNames`.*보좌 세션의 미리보기.*`previewOf`/);
});
