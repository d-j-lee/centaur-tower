// The workspace reader's rules that need no disk (src/core/pathpolicy.js): which paths a request may name, which
// names are never shown or shown masked, which directories are too broad to browse, how values are masked and how a
// job's output is cleaned. Unless told the tower is not on Windows (`win: false`, which the store passes off Windows),
// the functions apply Windows' rules, so the same table runs on Linux and on the Windows runner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { growth } from '../helpers.js';
import { canonicalPath, cleanOutput, imageTypeOf, inClaudeDir, insideDir, isNetworkPath, maskKeyTail, maskValues, maskKindOf, mayAskDisk, placeRefusal, policyOf, policyWhy, resolveIn, rootKind, shareOf, windowsRefusal, fileKindOf, isHeavy } from '../../src/core/pathpolicy.js';
import { MASK } from '../../src/core/redact.js';

const ROOT = '/work/shop-api';

// ── resolveIn: the viewers explorer's table, and more ─────────────────────────────────────────────
const TABLE = [
  // [asked, ok (abs) | why]
  ['README.md', '/work/shop-api/README.md'],
  ['docs/a.md', '/work/shop-api/docs/a.md'],
  ['docs/../README.md', '/work/shop-api/README.md'],          // a ".." that stays inside is resolved
  ['docs\\a.md', '/work/shop-api/docs/a.md'],                 // a backslash is a separator wherever the page runs
  ['./docs//a.md', '/work/shop-api/docs/a.md'],
  ['', '/work/shop-api'],
  ['.', '/work/shop-api'],
  ['../outside/secret.txt', 'traversal'],
  ['docs/../../outside', 'traversal'],
  ['..\\..\\Windows\\win.ini', 'traversal'],
  ['/etc/passwd', 'absolute'],
  ['\\etc\\passwd', 'absolute'],
  ['C:/Windows/win.ini', 'drive'],
  ['C:x', 'drive'],
  ['d:\\x', 'drive'],
  ['\\\\server\\share\\x', 'unc'],
  ['//server/share/x', 'unc'],
  ['\\\\?\\C:\\x', 'unc'],
  ['\\\\.\\pipe\\x', 'unc'],
  ['README.md:stream', 'stream'],
  ['file.txt:Zone.Identifier', 'stream'],
  ['a|b', 'bad_char'],
  ['a<b', 'bad_char'],
  ['what?.md', 'bad_char'],
  ['a\u0000b', 'bad_char'],
  ['a\nb', 'bad_char'],
  ['.env.', 'trailing'],
  ['docs/a.md ', 'trailing'],
  ['docs./a.md', 'trailing'],
  ['nul.txt', 'device'],
  ['CON', 'device'],
  ['a/LPT1.log', 'device'],
  ['COM¹', 'device'],
  ['conin$', 'device'],
  ['PROGRA~1/x', 'short_name'],
  ['docs/READ~12.MD', 'short_name'],
  ['x'.repeat(1100), 'not_a_path'],
];

test('resolveIn: the path table — traversal, absolute, drive, UNC, \\\\?\\, ADS, trailing dot or space, device names, 8.3', () => {
  for (const [asked, want] of TABLE) {
    const got = resolveIn(ROOT, asked);
    if (want.startsWith('/')) assert.deepEqual(got, { ok: true, abs: want, rel: want.slice(ROOT.length + 1) }, JSON.stringify(asked));
    else assert.deepEqual(got, { ok: false, why: want }, JSON.stringify(asked));
  }
  assert.deepEqual(resolveIn(ROOT, 42), { ok: false, why: 'not_a_path' });
  assert.deepEqual(resolveIn(ROOT, null), { ok: false, why: 'not_a_path' });
});

test('resolveIn: a Windows root joins with backslashes and folds nothing it does not need to', () => {
  assert.deepEqual(resolveIn('C:\\work\\shop-api', 'docs/a.md'), { ok: true, abs: 'C:\\work\\shop-api\\docs\\a.md', rel: 'docs/a.md' });
  assert.deepEqual(resolveIn('C:\\work\\shop-api\\', 'a.md'), { ok: true, abs: 'C:\\work\\shop-api\\a.md', rel: 'a.md' });
  assert.deepEqual(resolveIn('\\\\server\\share\\proj', 'a.md'), { ok: true, abs: '\\\\server\\share\\proj\\a.md', rel: 'a.md' });
  assert.deepEqual(resolveIn('C:\\work', '..\\x'), { ok: false, why: 'traversal' });
  assert.deepEqual(resolveIn('/', 'etc/passwd'), { ok: true, abs: '/etc/passwd', rel: 'etc/passwd' });
});

test('windowsRefusal: case-insensitive device names, with an extension or a space before it', () => {
  for (const name of ['con', 'Con.txt', 'PRN', 'aux.log', 'NUL', 'com0', 'COM9.dat', 'lpt3', 'LPT¹', 'CONOUT$', 'con .txt']) assert.equal(windowsRefusal(name), 'device', name);
  for (const name of ['console.log', 'conf', 'nullable.ts', 'com10', 'auxiliary.md', 'docs/CONTRIBUTING.md']) assert.equal(windowsRefusal(name), null, name);
});

// ── policy ──────────────────────────────────────────────────────────────────────────────────────
test('policyOf: keys and credential files are refused, env-style files masked, the rest shown — case folded', () => {
  const cases = [
    ['id_rsa', 'refuse'], ['ID_RSA', 'refuse'], ['id_ed25519.pub', 'refuse'], ['id_ecdsa_sk', 'refuse'],
    ['secrets/server.pem', 'refuse'], ['tls/site.KEY', 'refuse'], ['cert.p12', 'refuse'], ['store.jks', 'refuse'], ['putty.ppk', 'refuse'], ['vault.kdbx', 'refuse'],
    ['.netrc', 'refuse'], ['_netrc', 'refuse'], ['.git-credentials', 'refuse'], ['.pgpass', 'refuse'], ['.htpasswd', 'refuse'],
    ['credentials', 'refuse'], ['credentials.json', 'refuse'], ['.credentials.json', 'refuse'], ['notes/token.json', 'refuse'], ['secrets.yaml', 'refuse'], ['secret.txt', 'refuse'],
    ['known_hosts', 'refuse'], ['authorized_keys', 'refuse'], ['ssh_host_ed25519_key', 'refuse'], ['.vault-token', 'refuse'], ['kubeconfig', 'refuse'],
    ['/etc/shadow', 'refuse'], ['/etc/gshadow-', 'refuse'], ['/root/.bash_history', 'refuse'], ['.zsh_history', 'refuse'], ['.python_history', 'refuse'], ['.psql_history', 'refuse'], ['.history', 'refuse'],
    ['AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine/ConsoleHost_history.txt', 'refuse'],
    ['docs/history.md', 'show'], ['shadow.ts', 'show'], ['src/history/index.js', 'show'], ['src/history', 'show'], ['HISTORY.md', 'show'],
    ['x/.AWS/credentials', 'refuse'], ['x/.aws/config', 'refuse'], ['.ssh/config', 'refuse'], ['a/.git/HEAD', 'refuse'], ['.git/config', 'refuse'], ['.gnupg/pubring.kbx', 'refuse'],
    ['.azure/x', 'refuse'], ['.kube/config', 'refuse'], ['.docker/config.json', 'refuse'], ['gcloud/x.json', 'refuse'], ['.password-store/a.gpg', 'refuse'], ['.centaur/tower.json', 'refuse'],
    ['.git', 'refuse'], ['.ssh', 'refuse'],
    ['.env', 'mask'], ['.ENV', 'mask'], ['.env.local', 'mask'], ['.env.production', 'mask'], ['config/.npmrc', 'mask'], ['.pypirc', 'mask'], ['.yarnrc.yml', 'mask'],
    ['infra/prod.tfvars', 'mask'], ['x.tfvars.json', 'mask'], ['terraform.tfstate', 'mask'], ['terraform.tfstate.backup', 'mask'], ['.terraformrc', 'mask'],
    ['appsettings.json', 'mask'], ['appsettings.Development.json', 'mask'], ['local.settings.json', 'mask'], ['.claude/settings.local.json', 'mask'],
    // ".env*" is every name that starts with ".env" — direnv's, dashes and underscores, an example (which can hold a real
    // value pasted by mistake), even one named like an image — and a name that ends in ".env".
    ['.envrc', 'mask'], ['.env-production', 'mask'], ['.env_local', 'mask'], ['.env.example', 'mask'], ['.env.sample', 'mask'], ['.env.png', 'mask'],
    ['prod.env', 'mask'], ['config/app.ENV', 'mask'], ['environment.md', 'show'], ['env.md', 'show'], ['src/env.ts', 'show'],
    ['README.md', 'show'], ['src/keyboard.js', 'show'], ['docs/tokens.md', 'show'], ['package.json', 'show'], ['.claude/settings.json', 'show'], ['.github/workflows/ci.yml', 'show'],
    ['public.crt', 'show'], ['identity.md', 'show'], ['gitconfig.md', 'show'],
  ];
  for (const [p, want] of cases) assert.equal(policyOf(p.split('/').at(-1), p), want, p);
});

test('policyWhy: says why — a name, or a folder on the way', () => {
  assert.deepEqual(policyWhy('id_rsa'), { act: 'refuse', why: 'secret' });
  assert.deepEqual(policyWhy('deploy/.ssh/notes.md'), { act: 'refuse', why: 'secret_dir' });
  assert.deepEqual(policyWhy('C:\\Users\\me\\.aws\\config'), { act: 'refuse', why: 'secret_dir' });
  assert.deepEqual(policyWhy('.env'), { act: 'mask', why: null });
  assert.deepEqual(policyWhy('docs/a.md'), { act: 'show', why: null });
  assert.equal(maskKindOf('appsettings.Production.json'), 'json');
  assert.equal(maskKindOf('terraform.tfstate'), 'json');
  assert.equal(maskKindOf('.env.local'), 'env');
  assert.equal(maskKindOf('README.md'), null);
});

test('fileKindOf and isHeavy', () => {
  assert.equal(fileKindOf('docs/A.md'), 'markdown');
  assert.equal(fileKindOf('notes.MARKDOWN'), 'markdown');
  assert.equal(fileKindOf('pic.PNG'), 'image');
  assert.equal(fileKindOf('logo.svg'), 'text');            // SVG is shown as text, never drawn
  assert.equal(fileKindOf('main.ts'), 'text');
  assert.ok(isHeavy('node_modules'));
  assert.ok(isHeavy('.venv'));
  assert.ok(!isHeavy('src'));
  assert.ok(!isHeavy('bin'), 'a bin/ folder is often source (bin/centaur.js)');
});

// ── roots ───────────────────────────────────────────────────────────────────────────────────────
test('rootKind: /, home or above, the temp root and the system folders (/etc, /usr …) are broad; inside a key folder, ~/.claude or the state directory is refused', () => {
  const env = { home: '/home/user', tmp: '/tmp', state: '/home/user/.centaur', claude: '/home/user/.claude' };
  const cases = [
    ['/', 'broad'], ['/home', 'broad'], ['/home/user', 'broad'], ['/home/user/', 'broad'], ['/tmp', 'broad'], ['/var/tmp', 'broad'], ['/etc', 'broad'], ['/usr', 'broad'],
    ['/home/user/.ssh', 'refused'], ['/home/user/.ssh/keys', 'refused'], ['/work/app/.git', 'refused'], ['/work/app/.git/hooks', 'refused'], ['/home/user/.aws', 'refused'],
    ['/home/user/.claude', 'refused'], ['/home/user/.claude/projects/x', 'refused'], ['/home/user/.centaur', 'refused'], ['/home/user/.centaur/sessions', 'refused'],
    ['/proc', 'refused'], ['/proc/self', 'refused'], ['/sys/kernel', 'refused'], ['/dev/shm', 'refused'],
    ['/home/user/centaur-tower', 'project'], ['/app', 'project'], ['/opt/shop', 'project'], ['/var/www/site', 'project'], ['/etc/nginx', 'project'], ['/opt', 'broad'], ['/var', 'broad'], ['/home/user/centaur-tower/.claude/worktrees/p7', 'project'], ['/tmp/claude-0/x', 'project'], ['/work/shop-api', 'project'], ['/home/user/.claude-tools', 'project'],
    ['relative/dir', 'refused'], ['', 'refused'], [null, 'refused'],
  ];
  for (const [dir, want] of cases) assert.equal(rootKind(dir, env), want, String(dir));
  // Under a state directory or a Claude directory moved elsewhere.
  assert.equal(rootKind('/srv/centaur/x', { ...env, state: '/srv/centaur' }), 'refused');
  assert.equal(rootKind('/srv/claude-config/projects', { ...env, claude: '/srv/claude-config' }), 'refused');
});

test('rootKind: Windows paths, case folded', () => {
  const env = { home: 'C:\\Users\\Me', tmp: 'C:\\Users\\Me\\AppData\\Local\\Temp', state: 'C:\\Users\\Me\\.centaur', claude: 'C:\\Users\\Me\\.claude' };
  assert.equal(rootKind('C:\\', env), 'broad');
  assert.equal(rootKind('c:/', env), 'broad');
  assert.equal(rootKind('C:\\Users', env), 'broad');
  assert.equal(rootKind('c:\\users\\me', env), 'broad');
  assert.equal(rootKind('C:\\Windows', env), 'broad');
  assert.equal(rootKind('C:\\Users\\Me\\AppData\\Local\\Temp', env), 'broad');
  assert.equal(rootKind('C:\\Users\\Me\\.SSH', env), 'refused');
  assert.equal(rootKind('C:\\Users\\Me\\.Claude\\projects', env), 'refused');
  assert.equal(rootKind('C:\\Users\\Me\\work\\shop-api', env), 'project');
  assert.equal(rootKind('D:\\src\\app', env), 'project');
  assert.equal(rootKind('D:\\myapp', env), 'project');
  assert.equal(rootKind('C:\\Program Files', env), 'broad');
  assert.equal(rootKind('C:\\ProgramData', env), 'broad');
  assert.equal(rootKind('\\\\server\\share', env), 'broad');
  assert.equal(rootKind('\\\\server\\share\\proj', env), 'project');
});

test('rootKind: the credential folders under a home are refused, and the folders that hold them are broad', () => {
  // Claude Code's directory moved elsewhere (CLAUDE_CONFIG_DIR): ~/.claude is still refused.
  const env = { home: '/home/u', tmp: '/tmp', state: '/home/u/.centaur', claude: '/srv/claude' };
  for (const dir of ['/home/u/.ssh', '/home/u/.gnupg', '/home/u/.aws', '/home/u/.azure', '/home/u/.kube', '/home/u/.docker', '/home/u/.config/gh', '/home/u/.config/GH',
    '/home/u/.config/gcloud/configurations', '/home/u/.config/google-chrome/Default', '/home/u/.config/chromium', '/home/u/.config/microsoft-edge', '/home/u/.config/BraveSoftware',
    '/home/u/.mozilla/firefox/x.default', '/home/u/.claude', '/home/u/.claude/projects', '/home/other/.config/gh',
    '/Users/u/Library/Keychains', '/Users/u/Library/Application Support/Google/Chrome/Default', '/Users/u/Library/Application Support/Firefox/Profiles',
    '/Users/u/Library/Application Support/Microsoft Edge']) assert.equal(rootKind(dir, env), 'refused', dir);
  for (const dir of ['/home/u/.config', '/home/u/.local', '/home/u/.local/share']) assert.equal(rootKind(dir, env), 'broad', dir);
  for (const dir of ['/home/u/.config/nvim', '/home/u/.claude-tools', '/home/u/src/gh']) assert.equal(rootKind(dir, env), 'project', dir);
  assert.equal(rootKind('/Users/u/Library', { ...env, home: '/Users/u' }), 'broad');
  const win = { home: 'C:\\Users\\u', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp' };
  for (const dir of ['C:\\Users\\u\\AppData\\Roaming\\GitHub CLI', 'C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data', 'C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data\\Default',
    'C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge\\User Data', 'C:\\Users\\u\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles', 'c:\\users\\u\\appdata\\roaming\\github cli',
    'C:\\Users\\u\\.claude']) assert.equal(rootKind(dir, win), 'refused', dir);
  for (const dir of ['C:\\Users\\u\\AppData', 'C:\\Users\\u\\AppData\\Roaming', 'C:\\Users\\u\\AppData\\Local']) assert.equal(rootKind(dir, win), 'broad', dir);
});

test('rootKind and placeRefusal: every release channel of Chrome, Chromium and Edge, and Firefox\'s Developer Edition and Nightly profiles, by their real folder names', () => {
  const linux = { home: '/home/u', tmp: '/tmp' };
  for (const dir of ['/home/u/.config/google-chrome-beta', '/home/u/.config/google-chrome-unstable', '/home/u/.config/google-chrome-canary', '/home/u/.config/google-chrome-for-testing', '/home/u/.config/chromium/Default',
    '/home/u/.config/microsoft-edge-beta', '/home/u/.config/microsoft-edge-dev/Default', '/home/u/snap/chromium/common/chromium/Default',
    '/home/u/.var/app/com.google.Chrome/config/google-chrome', '/home/u/.var/app/org.chromium.Chromium/config/chromium', '/home/u/.var/app/com.microsoft.Edge/config/microsoft-edge',
    '/home/u/.mozilla/firefox/abcd1234.dev-edition-default', '/home/u/.mozilla/firefox/abcd1234.default-nightly']) assert.equal(rootKind(dir, linux), 'refused', dir);
  const mac = { home: '/Users/u', tmp: '/private/tmp' };
  const support = '/Users/u/Library/Application Support';
  for (const dir of ['Google/Chrome Beta', 'Google/Chrome Dev', 'Google/Chrome Canary/Default', 'Google/Chrome for Testing', 'Chromium', 'Microsoft Edge Beta', 'Microsoft Edge Dev', 'Microsoft Edge Canary/Default',
    'Firefox/Profiles/abcd1234.dev-edition-default', 'Firefox/Profiles/abcd1234.default-nightly']) assert.equal(rootKind(`${support}/${dir}`, mac), 'refused', dir);
  const win = { home: 'C:\\Users\\u', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp' };
  const local = 'C:\\Users\\u\\AppData\\Local';
  for (const dir of ['Google\\Chrome Beta\\User Data', 'Google\\Chrome Dev\\User Data', 'Google\\Chrome SxS\\User Data\\Default', 'Google\\Chrome for Testing\\User Data', 'Chromium\\User Data',
    'Microsoft\\Edge Beta\\User Data', 'Microsoft\\Edge Dev\\User Data', 'Microsoft\\Edge SxS\\User Data\\Default']) assert.equal(rootKind(`${local}\\${dir}`, win), 'refused', dir);
  for (const dir of ['C:\\Users\\u\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\abcd1234.dev-edition-default', 'C:\\Users\\u\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\abcd1234.default-nightly']) {
    assert.equal(rootKind(dir, win), 'refused', dir);
  }
  // Through a root one folder above the channel's folder.
  assert.equal(placeRefusal(`${support}/Google/Chrome Canary/Default/Preferences`, mac), 'secret_dir');
  assert.equal(placeRefusal(`${support}/Google/Chrome Beta/Default/Cookies`, mac), 'secret_dir');
  assert.equal(placeRefusal(`${local}\\Google\\Chrome SxS\\User Data\\Local State`, win), 'secret_dir');
  assert.equal(placeRefusal(`${local}\\Microsoft\\Edge Beta\\User Data\\Default\\Login Data`, win), 'secret_dir');
  assert.equal(placeRefusal('/home/u/snap/chromium/common/chromium/Default/Cookies', linux), 'secret_dir');
  // The programs themselves, and names that only start like a channel's, are not profiles.
  assert.equal(placeRefusal(`${local}\\Google\\Chrome Beta\\Application\\chrome.exe`, win), null);
  assert.equal(rootKind(`${support}/Google/Chrome Remote Desktop`, mac), 'project');
  for (const dir of ['/home/u/.config/google-chrome-themes', '/home/u/src/chrome-beta', '/home/u/snap/chromium-ffmpeg']) assert.equal(rootKind(dir, linux), 'project', dir);
});

test('rootKind and placeRefusal: Firefox 147+ on Linux keeps its profiles under ~/.config/mozilla (XDG) when there is no ~/.mozilla/firefox, the Flatpak build in its own app folder', () => {
  const linux = { home: '/home/u', tmp: '/tmp' };
  for (const dir of ['/home/u/.config/mozilla', '/home/u/.config/mozilla/firefox', '/home/u/.config/mozilla/firefox/abcd1234.dev-edition-default',
    '/home/u/.config/mozilla/firefox/efgh5678.default-nightly', '/home/u/.var/app/org.mozilla.firefox/config/mozilla/firefox/x.default-release',
    '/home/u/snap/firefox/common/.config/mozilla/firefox/x.default']) assert.equal(rootKind(dir, linux), 'refused', dir);
  // through a root one folder above
  assert.equal(placeRefusal('/home/u/.config/mozilla/firefox/abcd1234.default-release/logins.json', linux), 'secret_dir');
  assert.equal(placeRefusal('/home/u/.var/app/org.mozilla.firefox/config/mozilla/firefox/x/key4.db', linux), 'secret_dir');
  for (const dir of ['/home/u/src/mozilla', '/home/u/.config/mozillavpn', '/home/u/.var/app/org.mozilla.Thunderbird2']) assert.equal(rootKind(dir, linux), 'project', dir);
});

test('placeRefusal: a path under a project root that runs into a credential folder, wherever the folder\'s trail starts', () => {
  const env = { home: '/Users/u', tmp: '/tmp', state: '/Users/u/.centaur', claude: '/Users/u/.claude' };
  assert.equal(rootKind('/Users/u/Library/Application Support/Google', env), 'project');
  assert.equal(placeRefusal('/Users/u/Library/Application Support/Google/Chrome/Default/Preferences', env), 'secret_dir');
  assert.equal(placeRefusal('/Users/u/Library/Application Support/Google/Drive/notes.txt', env), null);
  const win = { home: 'C:\\Users\\u', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp' };
  assert.equal(placeRefusal('C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge\\User Data\\Local State', win), 'secret_dir');
  assert.equal(placeRefusal('C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge\\Application\\x.txt', win), null);
  assert.equal(placeRefusal('/srv/app/.claude-x/a', env), null);
  assert.equal(placeRefusal('/srv/app/a.txt:x', env), 'stream');
});

test('rootKind: another spelling of a path is judged as the path it opens — //, \\\\?\\, \\\\.\\, trailing dots and streams refused, an 8.3 name left to the disk', () => {
  const env = { home: '/root', tmp: '/tmp', claude: '/root/.claude' };
  assert.equal(rootKind('//root/.claude', env), 'refused');
  assert.equal(rootKind('///root/.claude/', env), 'refused');
  assert.equal(rootKind('//proc/1', env), 'refused');
  assert.equal(rootKind('//root', env), 'broad');
  const win = { home: 'C:\\Users\\me', tmp: 'C:\\Users\\me\\AppData\\Local\\Temp' };
  assert.equal(rootKind('\\\\?\\C:\\Users\\me', win), 'broad');
  assert.equal(rootKind('\\\\.\\C:\\Users\\me\\.ssh', win), 'refused');
  assert.equal(rootKind('\\\\?\\UNC\\server\\share\\proj', win), 'project');
  assert.equal(rootKind('\\\\.\\pipe\\x', win), 'refused');
  // An 8.3 name says nothing until the disk is asked: the store judges the real path, where it is ".claude".
  assert.equal(rootKind('C:\\Users\\me\\CLAUDE~1', win), 'project');
  assert.equal(rootKind('C:\\Users\\me\\.claude.', win), 'refused');
  assert.equal(rootKind('C:\\Users\\me\\proj::$DATA', win), 'refused');
});

test('a tower on Linux or macOS reads a POSIX path by POSIX rules: a colon, a trailing dot and a DOS device name are plain names there', () => {
  // `win: false` is what the store passes off Windows. Unsaid, the rules are Windows' (the cautious side), so the tables
  // above hold on every OS; a Windows-form path keeps Windows' rules wherever the tower runs.
  const posix = { home: '/home/u', tmp: '/tmp', claude: '/home/u/.claude', win: false };
  for (const p of ['/srv/runs/2024-01-01T10:00:00', '/proj/aux.c', '/home/u/src/con', '/proj/.env.', '/proj/notes ', '/proj/a?b*c', '/proj/a.txt:x']) {
    assert.deepEqual(canonicalPath(p, { win: false }), { ok: true, abs: p }, p);
    assert.equal(placeRefusal(p, posix), null, p);
  }
  assert.equal(rootKind('/srv/runs/2024-01-01T10:00:00', posix), 'project');
  assert.equal(rootKind('/home/u/src/aux', posix), 'project');
  assert.deepEqual(canonicalPath('//a//b/./c', { win: false }), { ok: true, abs: '/a/b/c' });
  assert.deepEqual(canonicalPath('/a/../b', { win: false }), { ok: false, why: 'traversal' });
  assert.equal(placeRefusal('/home/u/.ssh/con', posix), 'secret_dir', 'a key folder is refused whatever the names in it');
  assert.equal(rootKind('/home/u/.claude/projects', posix), 'refused');
  assert.deepEqual(resolveIn('/work/shop-api', 'aux.c', { win: false }), { ok: true, abs: '/work/shop-api/aux.c', rel: 'aux.c' });
  assert.deepEqual(resolveIn('/work/shop-api', 'runs/10:00:00.md', { win: false }), { ok: true, abs: '/work/shop-api/runs/10:00:00.md', rel: 'runs/10:00:00.md' });
  assert.deepEqual(resolveIn('/work/shop-api', '../x', { win: false }), { ok: false, why: 'traversal' });
  assert.deepEqual(resolveIn('/work/shop-api', '/etc/passwd', { win: false }), { ok: false, why: 'absolute' });
  // Windows-form paths and roots keep Windows' rules.
  assert.deepEqual(canonicalPath('C:\\proj\\nul', { win: false }), { ok: false, why: 'device' });
  assert.deepEqual(canonicalPath('C:\\proj\\.env::$DATA', { win: false }), { ok: false, why: 'stream' });
  assert.deepEqual(resolveIn('C:\\work', 'nul', { win: false }), { ok: false, why: 'device' });
  // A tower on Windows reads "/proj/a.txt:x" as a stream of a file on the current drive: refused there.
  assert.equal(placeRefusal('/proj/a.txt:x', { ...posix, win: true }), 'stream');
  assert.equal(placeRefusal('/proj/a.txt:x', { home: '/home/u' }), 'stream', 'unsaid is Windows');
  assert.deepEqual(resolveIn('/work/shop-api', 'aux.c'), { ok: false, why: 'device' }, 'unsaid is Windows');
});

test('canonicalPath: one spelling for an absolute path, or why there is none', () => {
  const cases = [
    ['/a/b', '/a/b'], ['//a/b', '/a/b'], ['///a//b/./c/', '/a/b/c'], ['/', '/'],
    ['C:\\proj\\x.md', 'C:\\proj\\x.md'], ['c:/proj/x.md', 'C:\\proj\\x.md'], ['C:\\proj\\\\x.md', 'C:\\proj\\x.md'],
    ['\\\\?\\C:\\Users\\me\\.claude\\x', 'C:\\Users\\me\\.claude\\x'], ['\\\\.\\C:\\x', 'C:\\x'], ['\\\\?\\c:/x', 'C:\\x'],
    ['\\\\?\\UNC\\srv\\share\\x', '\\\\srv\\share\\x'], ['\\\\srv\\share\\x', '\\\\srv\\share\\x'],
    ['\\\\.\\pipe\\x', 'unc'], ['\\\\?\\GLOBALROOT\\Device\\x', 'unc'], ['\\\\?\\Volume{1}\\x', 'unc'], ['\\\\srv', 'unc'],
    ['C:\\proj\\.env::$DATA', 'stream'], ['C:\\proj\\.git.\\config', 'trailing'], ['C:\\proj\\.env ', 'trailing'], ['/proj/.env.', 'trailing'],
    ['C:\\Users\\u\\SSH~1\\config', 'C:\\Users\\u\\SSH~1\\config'], ['C:\\proj\\nul', 'device'], ['/a/../b', 'traversal'],
    ['src/a.ts', 'not_a_path'], ['C:x', 'not_a_path'], ['', 'not_a_path'], [null, 'not_a_path'], [`/${'a'.repeat(2000)}`, 'not_a_path'],
  ];
  for (const [p, want] of cases) {
    const got = canonicalPath(p);
    assert.deepEqual(got, want.startsWith('/') || /^[A-Z]:|^\\\\/.test(want) ? { ok: true, abs: want } : { ok: false, why: want }, String(p));
  }
});

test('imageTypeOf: an image by its first bytes, never by its name', () => {
  const hex = (h) => Buffer.from(h, 'hex');
  assert.equal(imageTypeOf(hex('89504e470d0a1a0a0000000d')), 'image/png');
  assert.equal(imageTypeOf(hex('ffd8ffe000104a464946')), 'image/jpeg');
  assert.equal(imageTypeOf(Buffer.from('GIF89a....')), 'image/gif');
  assert.equal(imageTypeOf(Buffer.from('GIF87a....')), 'image/gif');
  assert.equal(imageTypeOf(Buffer.concat([Buffer.from('RIFF'), hex('00000000'), Buffer.from('WEBPVP8 ')])), 'image/webp');
  assert.equal(imageTypeOf(Buffer.from('RIFF\0\0\0\0WAVEfmt ')), null);
  assert.equal(imageTypeOf(Buffer.from('-----BEGIN RSA PRIVATE KEY-----\n')), null);
  assert.equal(imageTypeOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(imageTypeOf(hex('8950')), null);
  assert.equal(imageTypeOf(Buffer.alloc(0)), null);
});

test('maskKeyTail: a text that starts inside a private key is hidden through its END line', () => {
  const body = 'MIIEowIBAAKCAQEAx7\nb3BlbnNzaC1rZXktdjE=\n';
  assert.deepEqual(maskKeyTail(`${body}-----END RSA PRIVATE KEY-----\nnext\n`), { text: `${MASK}\nnext\n`, count: 1 });
  assert.deepEqual(maskKeyTail(`${body}-----END PRIVATE KEY-----`), { text: MASK, count: 1 });
  // A whole key is redact()'s: left as it is. So is a text with no END.
  const whole = `log\n-----BEGIN OPENSSH PRIVATE KEY-----\n${body}-----END OPENSSH PRIVATE KEY-----\n`;
  assert.deepEqual(maskKeyTail(whole), { text: whole, count: 0 });
  assert.deepEqual(maskKeyTail('just a log\n'), { text: 'just a log\n', count: 0 });
  const g = growth(`-----END ${'A'.repeat(400_000)}\n`, `-----END ${'A'.repeat(100_000)}\n`, maskKeyTail);
  assert.ok(g.ok, g.detail);
  const many = growth('-----END x\n'.repeat(40_000), '-----END x\n'.repeat(10_000), maskKeyTail);
  assert.ok(many.ok, many.detail);
});

// ── masking ─────────────────────────────────────────────────────────────────────────────────────
test('maskValues(env): every value hidden, names and comments kept — export, spaces, colons, npmrc and HCL', () => {
  const text = [
    '# database', 'DB_HOST=localhost', 'export DB_PASSWORD = "hunter2"', 'EMPTY=', 'API_KEY: abc123', '; ini comment', '[pypi]', 'password = s3cret',
    '//registry.npmjs.org/:_authToken=npm_abcdefghijklmnopqrstuvwxyz0123456789', 'tags = {', '  owner = "me"', '}',
    'cert = <<EOF', 'line one of a secret', 'EOF', 'after = 1',
  ].join('\n');
  const { text: out, count } = maskValues(text, 'env');
  const lines = out.split('\n');
  assert.equal(lines[0], '# database');
  assert.equal(lines[1], 'DB_HOST=‹redacted›');
  assert.equal(lines[2], 'export DB_PASSWORD = ‹redacted›');
  assert.equal(lines[3], 'EMPTY=');
  assert.equal(lines[4], 'API_KEY: ‹redacted›');
  assert.equal(lines[5], '; ini comment');
  assert.equal(lines[6], '[pypi]');
  assert.equal(lines[7], 'password = ‹redacted›');
  assert.ok(!out.includes('npm_abc'), out);
  assert.equal(lines[9], 'tags = {');
  assert.equal(lines[10], '  owner = ‹redacted›');
  assert.equal(lines[13], '‹redacted›');           // inside a heredoc
  assert.equal(lines[14], 'EOF');
  assert.equal(lines[15], 'after = ‹redacted›');
  assert.ok(!/hunter2|abc123|s3cret|secret/.test(out));
  assert.equal(count, 8);
  assert.equal(out.split('\n').length, text.split('\n').length);
});

test('maskValues(json): every scalar under a key hidden, the shape kept — minified too', () => {
  const text = '{\n  "ConnectionStrings": {\n    "Main": "Server=x;Password=p@ss;"\n  },\n  "Port": 5432,\n  "Debug": true,\n  "Note": null,\n  "Esc": "a\\"b"\n}';
  const { text: out, count } = maskValues(text, 'json');
  assert.ok(!out.includes('p@ss') && !out.includes('5432') && !out.includes('a\\"b'), out);
  assert.match(out, /"Main": "‹redacted›"/);
  assert.match(out, /"Note": null/);
  assert.equal(count, 4);
  const mini = maskValues('{"a":"1","b":{"c":"2"}}', 'json');
  assert.equal(mini.text, '{"a":"‹redacted›","b":{"c":"‹redacted›"}}');
  assert.equal(mini.count, 2);
});

test('maskValues(env): a value over several lines is hidden whole — quoted, a key, a list, a YAML block, bare lines', () => {
  const KEY = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEogIBAAKCAQEA4W1pAbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefghij', 'kLmNoPqRsTuVwXyZ0123456789+/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKL', '-----END RSA PRIVATE KEY-----'];
  const cases = [
    // [what, text, words that must not be shown, values]
    ['a key in a double-quoted value', `APP=demo\nGITHUB_APP_PRIVATE_KEY="${KEY.join('\n')}"\nOTHER=1\n`, ['MIIEog', 'kLmNoP', 'END RSA', 'demo'], 3],
    ['single quotes', "SERVICE_ACCOUNT='{\n  \"private_key\": \"k\",\n  \"client_secret\" \"s3cr3t\"\n}'\nDB_PASSWORD=x\n", ['s3cr3t', 'private_key'], 2],
    ['double quotes, an escaped quote inside', 'MSG="hello \\" there\nsecond-line-secret-abc123\n"\nNEXT=after\n', ['second-line', 'hello', 'after'], 2],
    ['a quote never closed: to the end', 'A=1\nKEY="abc\nmore-secret\nstill-secret', ['abc', 'more-secret', 'still-secret'], 2],
    ['an HCL list', 'region = "eu-west-1"\napi_keys = [\n  "live-secret-one",\n  "live-secret-two",\n  ["nested-secret"],\n]\nafter = "x"\n', ['live-secret', 'nested-secret', 'eu-west'], 5],
    ['a list opened with its first item', 'keys = ["first-secret",\n  "second-secret"]\n', ['first-secret', 'second-secret'], 2],
    ['a YAML block scalar', 'npmScopes:\n  corp:\n    npmAuthToken: |\n      npm-secret-on-its-own-line\n      and-a-second-line\n    npmAlwaysAuth: true\n', ['npm-secret', 'second-line', 'true'], 2],
    ['YAML list items and a bare continuation', 'tokens:\n  - tok-one-secret\n  - tok-two-secret\nindex-servers =\n    private-index\n', ['tok-one', 'tok-two', 'private-index'], 3],
  ];
  for (const [what, text, hidden, values] of cases) {
    const { text: out, count } = maskValues(text, 'env');
    for (const word of hidden) assert.ok(!out.includes(word), `${what}: "${word}" shown in ${JSON.stringify(out)}`);
    assert.equal(count, values, `${what}: ${JSON.stringify(out)}`);
    assert.equal(out.split('\n').length, text.split('\n').length, `${what}: the shape is kept`);
  }
  // Names, comments, sections and closing brackets stay: the file still says what it configures.
  const kept = maskValues('# c\n[pypi]\nkeys = [\n  "x",\n]\nnpmScopes:\n  corp:\n    url: y\n', 'env').text;
  assert.equal(kept, '# c\n[pypi]\nkeys = [\n  ‹redacted›\n]\nnpmScopes:\n  corp:\n    url: ‹redacted›\n');
  // What redact() already put in a value is not counted again.
  assert.deepEqual(maskValues('A=‹redacted›\nB="‹redacted›"\n', 'env'), { text: 'A=‹redacted›\nB="‹redacted›"\n', count: 0 });
});

test('maskValues(env): a value on its own line under its key, or a list item, is hidden whole even with "=" or ":" in it', () => {
  const cases = [
    // [what, text, words that must not be shown, the masked text]
    ['a YAML plain scalar under "key:", base64 with its padding', 'npmScopes:\n  corp:\n    npmAuthIdent:\n      ZGVwbG95OnMzY3IzdC1wYXNzd29yZA==\n    npmAlwaysAuth: true\n',
      ['ZGVwbG95', 'true'], 'npmScopes:\n  corp:\n    npmAuthIdent:\n      ‹redacted›\n    npmAlwaysAuth: ‹redacted›\n'],
    ['a line that ends in "="', 'npmAuthIdent:\n  dXNlcjpwYXNzd29yZC1zZWNyZXQ=\n', ['dXNlcjpw'], 'npmAuthIdent:\n  ‹redacted›\n'],
    ['YAML list items with padding', 'deploy_tokens:\n  - c2VjcmV0LXRva2VuLW9uZQ==\n  - c2VjcmV0LXRva2VuLXR3bw==\n', ['c2VjcmV0'], 'deploy_tokens:\n  ‹redacted›\n  ‹redacted›\n'],
    ['list items at the key\'s own indent', 'tokens:\n- c2VjcmV0LXRva2VuLW9uZQ==\n- user:pass-secret\nnext: 1\n', ['c2VjcmV0', 'user', 'pass-secret'], 'tokens:\n‹redacted›\n‹redacted›\nnext: ‹redacted›\n'],
    ['a list item that is a URL with a password', 'mirrors:\n  - https://deploy:glpat-abcdef1234567890@gitlab.example.com/x.git\n', ['deploy', 'glpat', 'gitlab'], 'mirrors:\n  ‹redacted›\n'],
    ['a list item that is KEY=value', 'environment:\n  - API_KEY=sk-live-0123456789\n', ['API_KEY', 'sk-live'], 'environment:\n  ‹redacted›\n'],
    ['a flow sequence on the next line', 'flow:\n  [ "live-secret-flow" ]\n', ['live-secret'], 'flow:\n  ‹redacted›\n'],
    ['a flow sequence at the key\'s indent', 'flow:\n[ "live-secret-flow" ]\n', ['live-secret'], 'flow:\n‹redacted›\n'],
    ['a flow mapping on the next line', 'creds:\n  { user: me, pass: hunter2 }\n', ['hunter2', 'user'], 'creds:\n  ‹redacted›\n'],
    ['a plain scalar that runs on from the key\'s line', 'token: abc\n  def=ghi:jkl\nnext: 2\n', ['abc', 'def', 'ghi'], 'token: ‹redacted›\n  ‹redacted›\nnext: ‹redacted›\n'],
    ['an INI value continued on lines with "="', '[distutils]\nindex-servers =\n    corp=https://u:p4ss@pypi.corp\n', ['corp', 'p4ss'], '[distutils]\nindex-servers =\n    ‹redacted›\n'],
  ];
  for (const [what, text, hidden, want] of cases) {
    const { text: out, count } = maskValues(text, 'env');
    for (const word of hidden) assert.ok(!out.includes(word), `${what}: "${word}" shown in ${JSON.stringify(out)}`);
    assert.equal(out, want, what);
    assert.ok(count >= 1, what);
  }
  // Under a key, a line that is itself a YAML key keeps its name: nested mappings, and a list of mappings.
  assert.equal(maskValues('servers:\n  - name: alpha\n    token: xyz\n  -\n    port: 1\n', 'env').text, 'servers:\n  - name: ‹redacted›\n    token: ‹redacted›\n  -\n    port: ‹redacted›\n');
  assert.equal(maskValues('db:\n  "pass word": x\n  \'k\': y\n', 'env').text, 'db:\n  "pass word": ‹redacted›\n  \'k\': ‹redacted›\n');
  // An INI section is a name in brackets at the start of a line; HCL objects and lists keep their names.
  assert.equal(maskValues('[pypi]\nusername = __token__\n[testpypi]\n', 'env').text, '[pypi]\nusername = ‹redacted›\n[testpypi]\n');
  assert.equal(maskValues('tags = {\n  owner = "me"\n  team  = "x"\n}\n', 'env').text, 'tags = {\n  owner = ‹redacted›\n  team  = ‹redacted›\n}\n');
  // A key with no value, then a key at its own indent: nothing under it, nothing hidden.
  assert.deepEqual(maskValues('EMPTY=\nNEXT=1\n', 'env'), { text: 'EMPTY=\nNEXT=‹redacted›\n', count: 1 });
  const lines = (n) => Array.from({ length: n }, (_, i) => `${' '.repeat(i % 7)}k${i}:${i % 3 ? '' : ' v'}\n${' '.repeat(i % 5)}- x=${i}`).join('\n');
  const g = growth(lines(40_000), lines(10_000), (s) => maskValues(s, 'env'));
  assert.ok(g.ok, g.detail);
  const wide = (n) => `a:\n  ${'b '.repeat(n)}\n${' '.repeat(n)}c\n  - ${' '.repeat(n)}x`;
  const w = growth(wide(400_000), wide(100_000), (s) => maskValues(s, 'env'));
  assert.ok(w.ok, w.detail);
});

test('maskValues(env): a YAML compact sequence — items at the key\'s own indent — is that key\'s value, and an item\'s value under it is hidden whole', () => {
  const cases = [
    // [what, text, words that must not be shown, the masked text]
    ['a bare "-" at the key\'s indent, base64 under it', 'deploy_tokens:\n-\n  c2VjcmV0LXRva2VuLW9uZQ==\n', ['c2VjcmV0'], 'deploy_tokens:\n-\n  ‹redacted›\n'],
    ['a bare "-" at the key\'s indent, KEY=value under it', 'environment:\n-\n  API_KEY=sk-live-0123456789abcdef\n', ['API_KEY', 'sk-live'], 'environment:\n-\n  ‹redacted›\n'],
    ['a compact item running on to the next line', 'npmAuthTokens:\n- first-half-of-the-token\n  dXNlcjpwYXNzd29yZC1zZWNyZXQ=\n', ['first-half', 'dXNlcjpw'], 'npmAuthTokens:\n‹redacted›\n  ‹redacted›\n'],
    ['control: the same items indented under the key', 'deploy_tokens:\n  -\n    c2VjcmV0LXRva2VuLW9uZQ==\n', ['c2VjcmV0'], 'deploy_tokens:\n  -\n    ‹redacted›\n'],
    ['several items, each running on, then the next key', 'tokens:\n- part-a\n  part-b=\n  part-c:d\n-\n  part-e=\n  part-f=\nnext: 1\n', ['part-'],
      'tokens:\n‹redacted›\n  ‹redacted›\n  ‹redacted›\n-\n  ‹redacted›\n  ‹redacted›\nnext: ‹redacted›\n'],
    ['a list with no key above it', '- first-half\n  c2VjcmV0LXRva2VuLW9uZQ==\n-\n  API_KEY=sk-live-0123\n', ['first-half', 'c2VjcmV0', 'API_KEY', 'sk-live'], '‹redacted›\n  ‹redacted›\n-\n  ‹redacted›\n'],
    ['a compact list inside a compact list of mappings', 'groups:\n- name: a\n  tokens:\n  - t1-part=\n    t1-rest=\n  -\n    t2=\n- name: b\n', ['t1-', 't2'],
      'groups:\n- name: ‹redacted›\n  tokens:\n  ‹redacted›\n    ‹redacted›\n  -\n    ‹redacted›\n- name: ‹redacted›\n'],
    ['block scalar items', 'keys:\n- |\n  user: secret-one\n  other: secret-two\n- >-\n  folded: secret-three\nnext: 1\n', ['user', 'other', 'folded', 'secret-'],
      'keys:\n‹redacted›\n  ‹redacted›\n  ‹redacted›\n‹redacted›\n  ‹redacted›\nnext: ‹redacted›\n'],
    ['a quoted item over two lines', 'keys:\n- "first-half\n  second: half"\nnext: 1\n', ['first-half', 'second', 'half'], 'keys:\n‹redacted›\n  ‹redacted›\nnext: ‹redacted›\n'],
    ['a flow item over two lines', 'keys:\n- [ part-a,\n    part-b: c ]\nnext: 1\n', ['part-'], 'keys:\n‹redacted›\n    ‹redacted›\nnext: ‹redacted›\n'],
  ];
  for (const [what, text, hidden, want] of cases) {
    const { text: out, count } = maskValues(text, 'env');
    for (const word of hidden) assert.ok(!out.includes(word), `${what}: "${word}" shown in ${JSON.stringify(out)}`);
    assert.equal(out, want, what);
    assert.ok(count >= 1, what);
  }
  // A list of mappings in the compact form keeps its keys' names, as the indented form does; the key after the list is
  // read as a key.
  assert.equal(maskValues('servers:\n- name: alpha\n  token: xyz\n-\n  port: 1\nafter: 2\n', 'env').text,
    'servers:\n- name: ‹redacted›\n  token: ‹redacted›\n-\n  port: ‹redacted›\nafter: ‹redacted›\n');
  const compact = (n) => Array.from({ length: n }, (_, i) => `k${i}:\n-\n  v${i}=\n- a${i}\n${' '.repeat(i % 40)}- b=${i}\n${' '.repeat(i % 40 + 2)}c=${i}`).join('\n');
  const g = growth(compact(40_000), compact(10_000), (s) => maskValues(s, 'env'));
  assert.ok(g.ok, g.detail);
  // Items nested ever deeper, then one at the top that ends them all, over and over.
  const deep = (n) => `${Array.from({ length: n }, (_, i) => `${' '.repeat(i % 200)}- k${i}:`).join('\n')}\n${'- x\n'.repeat(n)}`;
  const d = growth(deep(40_000), deep(10_000), (s) => maskValues(s, 'env'));
  assert.ok(d.ok, d.detail);
});

test('maskValues(json): every value hidden — strings and numbers in arrays too — keys and shape kept', () => {
  const text = '{"AllowedKeys": ["k-111111", "k-222222"], "Jwt": {"Key": "abcdef", "Ports": [1, 2]}, "Note": null, "On": false, "Nested": [{"a": ["deep-secret"]}]}';
  const { text: out, count } = maskValues(text, 'json');
  for (const word of ['k-111111', 'k-222222', 'abcdef', 'deep-secret', 'false', '1, 2']) assert.ok(!out.includes(word), `${word} in ${out}`);
  for (const key of ['"AllowedKeys":', '"Jwt":', '"Key":', '"Ports":', '"Note": null', '"Nested":', '"a":']) assert.ok(out.includes(key), `${key} kept in ${out}`);
  assert.equal(count, 7);
  const pretty = maskValues(JSON.stringify({ apiKeys: ['s3cr3t-value-one', 's3cr3t-value-two'], db: { password: 'hunter2hunter2' } }, null, 2), 'json');
  assert.ok(!/s3cr3t|hunter2/.test(pretty.text), pretty.text);
  assert.equal(pretty.count, 3);
  assert.deepEqual(maskValues('{"a": "‹redacted›"}', 'json'), { text: '{"a": "‹redacted›"}', count: 0 });
});

test('maskValues: growth stays linear on hostile input', () => {
  const build = (n) => 'A="'.repeat(n) + '\n' + '"k":"\\'.repeat(n) + '\nA' + ' '.repeat(n) + '\n' + '"' + 'x'.repeat(n) + '\n' + '"k" '.repeat(n);
  for (const kind of ['env', 'json']) {
    const g = growth(build(200_000), build(50_000), (s) => maskValues(s, kind));
    assert.ok(g.ok, `${kind}: ${g.detail}`);
    const lines = (n) => Array.from({ length: n }, (_, i) => `KEY_${i}="value ${i}"`).join('\n');
    const h = growth(lines(80_000), lines(20_000), (s) => maskValues(s, kind));
    assert.ok(h.ok, `${kind} lines: ${h.detail}`);
  }
  // Multi-line values: a long YAML block, a quote with escaped quotes over many lines, a list that never closes.
  const multi = (n) => `C: |\n${'    v\n'.repeat(n / 12)}A="${'x\\"'.repeat(n / 8)}\n${'l\n'.repeat(n / 4)}"\nB = [\n${'  "i",\n'.repeat(n / 16)}${'['.repeat(n / 8)}\n`;
  const m = growth(multi(400_000), multi(100_000), (s) => maskValues(s, 'env'));
  assert.ok(m.ok, `multi-line: ${m.detail}`);
  const arrays = (n) => `[${'["a", 1, true, '.repeat(n / 16)}${']'.repeat(n / 16)}`;
  const j = growth(arrays(400_000), arrays(100_000), (s) => maskValues(s, 'json'));
  assert.ok(j.ok, `json arrays: ${j.detail}`);
});

// ── job output ──────────────────────────────────────────────────────────────────────────────────
test('cleanOutput: colours dropped, every other control marked, line breaks kept', () => {
  const ESC = String.fromCharCode(27);
  const raw = `${ESC}[31mFAIL${ESC}[0m test/a.js\r\n${ESC}]0;title${String.fromCharCode(7)}ok\rprogress\n\t tab ${String.fromCodePoint(0x202e)}evil${String.fromCharCode(0x85)}`;
  const out = cleanOutput(raw);
  assert.equal(out, 'FAIL test/a.js\n⟨U+001B⟩]0;title⟨U+0007⟩ok⟨U+000D⟩progress\n\t tab ⟨U+202E⟩evil⟨U+0085⟩');
  assert.ok(!out.includes(ESC));
  const g = growth(`${ESC}[1;31mx`.repeat(200_000), `${ESC}[1;31mx`.repeat(50_000), cleanOutput);
  assert.ok(g.ok, g.detail);
});

test('the files a browser, a mail client or a keyring keeps credentials in are refused by name wherever they are, and their other folders as folders', () => {
  // Wherever the profile is (a portable copy, a non-default XDG_CONFIG_HOME, a fork this list does not know), these names
  // are the saved passwords, the key that opens them, the cookies, a GNOME keyring.
  for (const name of ['logins.json', 'logins-backup.json', 'key4.db', 'key3.db', 'signons.sqlite', 'cookies.sqlite', 'cookies.sqlite-wal', 'Login Data', 'Login Data For Account',
    'Web Data', 'login.keyring', 'Default_keyring.keyring']) {
    assert.deepEqual(policyWhy(`/work/portable/profile/${name}`), { act: 'refuse', why: 'secret' }, name);
    assert.equal(policyOf(name.toUpperCase()), 'refuse', `${name}, case folded`);
  }
  // A project's own files that only share a word are shown.
  for (const name of ['cookies.js', 'cookies.md', 'login.json', 'keys.db', 'web-data.json', 'logins.ts']) assert.equal(policyOf(name), 'show', name);
  const linux = { home: '/home/u', tmp: '/tmp', win: false };
  for (const dir of ['/home/u/.thunderbird/x.default-release', '/home/u/.var/app/org.mozilla.Thunderbird/.thunderbird/x.default', '/home/u/.librewolf/x.default',
    '/home/u/.var/app/io.gitlab.librewolf-community/.librewolf', '/home/u/.zen/x.Default', '/home/u/.waterfox/x.default', '/home/u/.config/vivaldi/Default',
    '/home/u/.config/opera', '/home/u/.local/share/keyrings', '/home/u/.config/1Password', '/home/u/.config/Bitwarden',
    '/home/u/tor-browser/Browser/TorBrowser/Data/Browser/profile.default']) assert.equal(rootKind(dir, linux), 'refused', dir);
  const mac = { home: '/Users/u', tmp: '/private/tmp', win: false };
  const support = '/Users/u/Library/Application Support';
  for (const dir of [`${support}/Vivaldi/Default`, `${support}/com.operasoftware.Opera`, `${support}/1Password`, `${support}/Bitwarden`, '/Users/u/Library/Thunderbird/Profiles/x.default']) {
    assert.equal(rootKind(dir, mac), 'refused', dir);
  }
  const win = { home: 'C:\\Users\\u', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp' };
  for (const dir of ['C:\\Users\\u\\AppData\\Roaming\\Thunderbird\\Profiles\\x.default', 'C:\\Users\\u\\AppData\\Local\\Vivaldi\\User Data', 'C:\\Users\\u\\AppData\\Roaming\\Opera Software\\Opera Stable',
    'C:\\Users\\u\\AppData\\Roaming\\Bitwarden', 'C:\\Users\\u\\AppData\\Local\\1Password']) assert.equal(rootKind(dir, win), 'refused', dir);
  // A project that only shares a word is a project.
  for (const dir of ['/work/opera-tickets', '/work/vivaldi-site', '/home/u/src/thunderbird-addon']) assert.equal(rootKind(dir, linux), 'project', dir);
});

test('isNetworkPath: a UNC or device spelling, every way Windows writes one, is told by its spelling alone', () => {
  for (const p of ['\\\\host\\share\\README.md', '//host/share/README.md', '\\\\?\\UNC\\host\\share\\README.md', '\\\\.\\UNC\\host\\share\\README.md',
    '//?/UNC/host/share/x', '\\\\?\\C:\\proj\\README.md', '\\\\.\\C:\\proj\\README.md', '\\\\.\\pipe\\x', '\\\\?\\GLOBALROOT\\Device\\x', '\\/host/share', '/\\host\\share']) {
    assert.equal(isNetworkPath(p), true, p);
  }
  for (const p of ['C:\\proj\\README.md', 'c:/proj/README.md', '/work/README.md', 'README.md', 'docs\\a.md', '', null, undefined, 42]) assert.equal(isNetworkPath(p), false, String(p));
});

test('shareOf: one key for a server and a share, however it is written; a device or a server alone has none', () => {
  for (const p of ['\\\\srv\\share', '\\\\SRV\\Share\\a.md', '//srv/share/a.md', '\\/srv\\share\\', '\\\\?\\UNC\\srv\\share\\a.md', '//?/unc/srv/share', '\\\\.\\UNC\\srv\\share\\a.md']) {
    assert.equal(shareOf(p), '\\\\srv\\share', p);
  }
  for (const p of ['\\\\srv', '\\\\?\\UNC\\srv', '\\\\?\\C:\\a.md', '\\\\.\\pipe\\x', '\\\\?\\Volume{1}\\a.md', 'C:\\srv\\share', '/srv/share/a.md', 'srv\\share', '', null, 42]) assert.equal(shareOf(p), null, String(p));
});

test('mayAskDisk: a path of this machine always; a share only where a directory of the session is on it; a device never', () => {
  const NOTES = '\\\\srv\\share\\notes.md';
  const TABLE = [
    // [path, directories the session stood in, asked]
    ['C:\\work\\a.md', [], true],
    ['/work/a.md', [], true],
    [NOTES, [], false],
    [NOTES, ['C:\\work', '/work', null], false],
    [NOTES, ['C:\\work', '\\\\SRV\\Share\\app'], true],
    [NOTES, ['//srv/share'], true],
    [NOTES, ['\\\\?\\UNC\\srv\\share\\app'], true],
    [NOTES, ['\\\\srv\\other', '\\\\srv\\share2', '\\\\srv2\\share', '\\\\srv'], false],      // a prefix is not the share
    ['\\\\.\\pipe\\x', ['\\\\.\\pipe\\x'], false],
  ];
  for (const [p, stood, asked] of TABLE) assert.equal(mayAskDisk(p, stood), asked, `${p} from ${JSON.stringify(stood)}`);
});

test('insideDir: strictly inside one of the directories, as text — POSIX, Windows spellings, a network path', () => {
  const T = ['/tmp', '/private/tmp'];
  const W = ['C:\\Users\\me\\AppData\\Local\\Temp'];
  const TABLE = [
    // [path, dirs, win, inside]
    ['/tmp/claude-0/-work/s1/tasks/b1.output', T, false, true],
    ['/private/tmp/claude-0/-work/s1/tasks/b1.output', T, false, true],
    ['/tmp/./claude-0/tasks/b1.output', T, false, true],
    ['/tmp', T, false, false],                                        // the directory itself is not inside it
    ['/tmp/', T, false, false],
    ['/tmpx/claude-0/tasks/b1.output', T, false, false],              // a prefix is not a parent
    ['/tmp/../etc/tasks/b1.output', T, false, false],                 // a way out is refused, not resolved
    ['/net/evil.example/exports/claude-0/tasks/b1.output', T, false, false],  // autofs: a host's share, mounted on asking
    ['/var/folders/x/T/claude-0/tasks/b1.output', T, false, false],
    ['//tmp/claude-0/tasks/b1.output', T, false, false],              // a network spelling, even of the same place
    ['/TMP/claude-0/tasks/b1.output', T, false, false],               // POSIX case is kept
    ['tmp/claude-0/tasks/b1.output', T, false, false],                // relative
    ['/tmp/claude-0/tasks/b1.output', ['/'], false, false],           // a root holds everything: never a temp directory
    ['/tmp/claude-0/tasks/b1.output', [], false, false],
    ['/tmp/claude-0/tasks/b1.output', ['', null, 'tmp'], false, false],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\claude\\s1\\tasks\\b1.output', W, true, true],
    ['c:/users/ME/appdata/local/temp/claude/s1/tasks/b1.output', W, true, true],   // Windows folds case and either separator
    ['C:\\Users\\me\\AppData\\Local\\Temp', W, true, false],
    ['C:\\Users\\me\\AppData\\Local\\TempX\\tasks\\b1.output', W, true, false],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\..\\x\\tasks\\b1.output', W, true, false],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\s1\\tasks\\b1.output:x', W, true, false],  // a stream
    ['\\\\?\\C:\\Users\\me\\AppData\\Local\\Temp\\s1\\tasks\\b1.output', W, true, false],  // a device spelling
    ['\\\\evil\\share\\Temp\\tasks\\b1.output', ['\\\\evil\\share'], true, false],          // a share is never a temp directory here
    ['D:\\Temp\\tasks\\b1.output', W, true, false],
    ['C:\\Temp\\tasks\\b1.output', ['C:\\'], true, false],
  ];
  for (const [p, dirs, win, want] of TABLE) assert.equal(insideDir(p, dirs, { win }), want, `${p} in ${dirs}`);
  for (const p of [null, undefined, 42, '', {}]) assert.equal(insideDir(p, T, { win: false }), false, String(p));
});

test('inClaudeDir and rootKind: every Claude configuration directory the tower reads is refused, as ~/.claude is', () => {
  const env = { home: '/home/u', tmp: '/tmp', win: false, claude: ['/home/u/.claude', '/data/claude-alt', '/srv/claude-b'] };
  for (const p of ['/home/u/.claude/settings.json', '/data/claude-alt/settings.json', '/data/claude-alt/projects/x/y.jsonl', '/srv/claude-b']) assert.equal(inClaudeDir(p, env), true, p);
  for (const p of ['/data/claude-alternative/x', '/data/other/settings.json', '/home/u/work/.claude-notes']) assert.equal(inClaudeDir(p, env), false, p);
  assert.equal(rootKind('/data/claude-alt', env), 'refused');
  assert.equal(rootKind('/data/claude-alt/plugins', env), 'refused');
  assert.equal(placeRefusal('/data/claude-alt/settings.json', env), 'secret_dir');
  // One directory given as a string, as before; ~/.claude is refused whatever is given.
  assert.equal(rootKind('/data/claude-alt', { ...env, claude: '/data/claude-alt' }), 'refused');
  assert.equal(inClaudeDir('/home/u/.claude/x', { home: '/home/u', claude: '/data/claude-alt' }), true);
  const win = { home: 'C:\\Users\\u', tmp: 'C:\\Users\\u\\AppData\\Local\\Temp', claude: ['D:\\Claude\\Alt'] };
  assert.equal(inClaudeDir('d:\\claude\\alt\\settings.json', win), true, 'case folded on Windows');
  assert.equal(rootKind('D:\\Claude\\Alt\\projects', win), 'refused');
});
