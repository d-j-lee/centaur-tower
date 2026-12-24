// What the workspace reader may open, judged from paths and names alone (D40). No disk is asked here: the store
// (src/store/workspace.js) resolves links, opens the file and judges what it opened; this module says which path a
// request may name, which names are never shown or shown masked, which directories are too broad to browse, how a
// value is masked and how a job's output is cleaned.
//
// Windows rules hold whatever the platform the tower runs on: a request is refused when the Win32 path layer would
// read it differently from how it is written — a drive or UNC or device path, a colon (an NTFS alternate data
// stream), a name ending in a dot or a space (Windows drops them, so ".env." opens ".env"), a reserved device name,
// an 8.3 short name. Every refusal is a word the page can say (`ws.why.<word>`).

import { MASK } from './redact.js';

/** The sizes the reader keeps to. */
export const LIMITS = {
  pathChars: 1024,                // a longer request is not a path anybody typed
  wholeKiB: 1024,                 // a text up to this is read whole (policy workspace.maxFileKiB)
  headKiB: 256,                   // above it, only its head
  neverBytes: 16 * 1024 * 1024,   // above this nothing is read
  slackBytes: 8 * 1024,           // read past the cut, so a secret across it is masked whole before the cut
  sniffBytes: 8 * 1024,           // a NUL in these makes a file binary
  imageBytes: 2 * 1024 * 1024,    // images up to this are sent as data: URLs
  tailBytes: 64 * 1024,           // a job's output: its last 64 KiB
  listEntries: 2000,              // a directory listing stops here
  touched: 500,                   // files a session and its subagents wrote, listed
};

// Built from code points: none of these characters stands in the source as itself.
const cp = (...codes) => String.fromCodePoint(...codes);
const span = (from, to) => `${cp(from)}-${cp(to)}`;

const WIN_DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)\s*(?:\..*)?$/i;
const WIN_BAD = new RegExp(`[<>"|?*${span(0x00, 0x1f)}]`);

/**
 * Why a path written for Windows cannot be taken as a plain relative path, or null.
 * @param {string} rel @returns {null|'unc'|'drive'|'stream'|'bad_char'|'trailing'|'device'|'short_name'}
 */
export function windowsRefusal(rel) {
  if (/^[\\/]{2}/.test(rel)) return 'unc';                // \\server\share, \\?\C:\, \\.\pipe\x, //server/share
  if (/^[A-Za-z]:/.test(rel)) return 'drive';             // C:\x, and C:x, relative to that drive's current directory
  if (rel.includes(':')) return 'stream';                 // file.txt:Zone.Identifier
  if (WIN_BAD.test(rel)) return 'bad_char';
  for (const seg of rel.split(/[\\/]/)) {
    if (seg === '' || seg === '.' || seg === '..') continue;
    if (/[ .]$/.test(seg)) return 'trailing';
    if (WIN_DEVICE.test(seg)) return 'device';
    if (/~\d/.test(seg)) return 'short_name';
  }
  return null;
}

/** A path as segments: separators either way, "" and "." dropped. */
const segmentsOf = (p) => String(p).split(/[\\/]/).filter((s) => s !== '' && s !== '.');

/** Is this a path in the Windows style — a drive letter or a UNC prefix? */
const windowsStyle = (p) => /^[A-Za-z]:([\\/]|$)/.test(p) || /^[\\/]{2}[^\\/]/.test(p);

/**
 * Resolves a path the page asked for inside a root, as text: refuses what could leave the root or be read another way
 * on Windows. The store then checks where the path really leads (links) on the disk.
 * @param {string} root an absolute directory
 * @param {string} rel the asked path, relative to the root
 * @param {{win?:boolean}} [o] win: the tower runs on Windows (unsaid: yes, the cautious side). Off Windows, a path under a
 *   POSIX root is read by POSIX rules: "aux.c" and "10:00.md" are plain names there.
 * @returns {{ok:true, abs:string, rel:string}|{ok:false, why:string}} rel: the path inside the root, "/"-separated ("" for the root)
 */
export function resolveIn(root, rel, { win = true } = {}) {
  if (typeof rel !== 'string' || rel.length > LIMITS.pathChars || typeof root !== 'string' || !root) return { ok: false, why: 'not_a_path' };
  const refused = win || windowsStyle(root) ? windowsRefusal(rel) : null;
  if (refused) return { ok: false, why: refused };
  if (/^[\\/]/.test(rel)) return { ok: false, why: 'absolute' };
  const parts = [];
  for (const seg of segmentsOf(rel)) {
    if (seg !== '..') parts.push(seg);
    else if (parts.length) parts.pop();
    else return { ok: false, why: 'traversal' };
  }
  const sep = windowsStyle(root) ? '\\' : '/';
  const base = root.length > 1 ? root.replace(/[\\/]+$/, '') : root;
  const abs = parts.length ? `${base}${base.endsWith(sep) || base === '/' ? '' : sep}${parts.join(sep)}` : base;
  return { ok: true, abs, rel: parts.join('/') };
}

/**
 * Is this a UNC or device spelling — "\\host\share\…", "//host/share/…", "\\?\UNC\…", "\\.\UNC\…", "\\?\C:\…",
 * "\\.\pipe\…" — a path the Win32 layer may open over the network (an SMB or WebDAV connection that offers the
 * user's credentials to a host the path names) or as a device? Told by the spelling alone: two separators, of either
 * kind, at the start. A path a transcript chose that is spelled so is matched as text, and handed to the disk only on a
 * share the session itself stands on (mayAskDisk()).
 * @param {unknown} p @returns {boolean}
 */
export const isNetworkPath = (p) => typeof p === 'string' && /^[\\/]{2}/.test(p);

/**
 * The server and the share a network spelling names, as one key: "\\Srv\Share\a.md", "//srv/share/a.md" and
 * "\\?\UNC\srv\share\a.md" are "\\srv\share". Null for any other path, and for a device or a server with no share.
 * @param {unknown} p @returns {string|null}
 */
export function shareOf(p) {
  if (!isNetworkPath(p)) return null;
  const [server, share] = p.replace(/^[\\/]{2}[?.][\\/]UNC(?=[\\/])/i, '').split(/[\\/]+/).filter(Boolean);
  return server && share && !/^[?.]$/.test(server) ? `\\\\${server}\\${share}`.toLowerCase() : null;
}

/**
 * May a path a transcript chose be handed to the disk, by a session that stood in the directories `stood`? A network or
 * device path (isNetworkPath()) only when one of them is on the same share of the same server, told as text: opening it
 * asks a host the session already works on. On any other, Windows would offer the user's credentials to a host the
 * transcript named. A path of this machine always.
 * @param {string} abs as canonicalPath() spells it @param {unknown[]} stood @returns {boolean}
 */
export function mayAskDisk(abs, stood) {
  if (!isNetworkPath(abs)) return true;
  const share = shareOf(abs);
  return share !== null && stood.some((dir) => shareOf(dir) === share);
}

/**
 * One spelling for an absolute path a transcript names, so that what is checked is what opens: "//x" on POSIX is "/x";
 * "\\?\C:\x" and "\\.\C:\x" are "C:\x", "\\?\UNC\srv\share" is "\\srv\share"; a drive letter is upper case, separators
 * are one kind, "." is dropped. Refused, as resolveIn() refuses them: a path the Win32 layer would read another way (a
 * stream, a trailing dot or space, a device name, another device namespace), "..", a relative path. An 8.3 short name
 * is kept as written: what it names is known only to the disk.
 * A path that starts with "//" and has no backslash is a POSIX one; with a backslash, a UNC one.
 * `win`: the tower runs on Windows (unsaid: yes, the cautious side). There every path is read by Win32's rules, a POSIX
 * one too ("/x/a.txt:s" opens a stream on the current drive). Off Windows, a POSIX path is read by POSIX rules: a colon,
 * a trailing dot or space and "aux" are plain names, and only ".." is refused. A Windows-form path keeps Win32's rules.
 * @param {string} p @param {{win?:boolean}} [o] @returns {{ok:true, abs:string}|{ok:false, why:string}}
 */
export function canonicalPath(p, { win = true } = {}) {
  if (typeof p !== 'string' || !p || p.length > LIMITS.pathChars) return { ok: false, why: 'not_a_path' };
  let s = p;
  if (/^[\\/]{2}[?.][\\/]/.test(s)) {
    const rest = s.slice(4);
    if (/^[A-Za-z]:[\\/]/.test(rest)) s = rest;
    else if (/^UNC[\\/]/i.test(rest)) s = `\\\\${rest.slice(4)}`;
    else return { ok: false, why: 'unc' };                     // \\.\pipe\x, \\?\GLOBALROOT\…, \\?\Volume{…}: a device, not a file
  }
  let head;
  let rest;
  let sep = '\\';
  if (/^[A-Za-z]:[\\/]/.test(s)) { head = `${s[0].toUpperCase()}:\\`; rest = s.slice(3); } else if (/^[\\/]{2}/.test(s) && s.includes('\\')) {
    const [server, share, ...more] = s.slice(2).split(/[\\/]/).filter((x) => x !== '');
    if (!server || !share) return { ok: false, why: 'unc' };
    const bad = windowsRefusal(`${server}\\${share}`);
    if (bad) return { ok: false, why: bad };
    head = `\\\\${server}\\${share}`;
    rest = more.join('\\');
  } else if (s.startsWith('/')) { head = '/'; sep = '/'; rest = s; } else return { ok: false, why: 'not_a_path' };
  rest = rest.replace(/^[\\/]+/, '');
  // An 8.3 short name is taken: Windows writes them in TEMP for a long user name, so a session's scratch files carry
  // them. The store judges the path again as the disk spells it (its real path, in long names).
  const bad = win || sep === '\\' ? windowsRefusal(rest) : null;
  if (bad && bad !== 'short_name') return { ok: false, why: bad };
  const segs = segmentsOf(rest);
  if (segs.includes('..')) return { ok: false, why: 'traversal' };
  if (!segs.length) return { ok: true, abs: head };
  return { ok: true, abs: `${head}${head.endsWith(sep) ? '' : sep}${segs.join(sep)}` };
}

// Folders that hold credentials, and Git's (a remote URL can carry a token; hooks are code): never entered.
const REFUSE_DIRS = /^(?:\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|gcloud|\.password-store|\.git|\.centaur)$/i;
// Keys and credential files: never shown, whatever folder they are in.
const REFUSE_NAMES = [
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:\.pub)?$/i,
  /\.(?:pem|key|p12|pfx|p8|jks|keystore|ppk|kdbx|gpg|asc)$/i,
  /^[._]?(?:netrc|git-credentials|pgpass|htpasswd)$/i,
  /^\.?credentials(?:\.json)?$/i,
  /^(?:tokens?|secrets?)\.(?:json|ya?ml|txt|env)$/i,
  /^(?:known_hosts|authorized_keys|kubeconfig|\.vault-token)$/i,
  /^ssh_host_.*_key(?:\.pub)?$/i,
  /^g?shadow-?$/i,                                // password hashes (/etc/shadow), when a session names one as written
  // Shell and REPL histories, PowerShell's included (ConsoleHost_history.txt): secrets typed on a command line. A folder
  // called "history" is a project's own.
  /^(?:\.[\w-]*history|[\w-]+_history(?:\.txt)?)$/i,
  // What a browser or a mail client keeps its saved passwords, the key that opens them and its cookies in, by the names
  // Firefox and its forks (Thunderbird, LibreWolf, Zen, Waterfox, Tor Browser) and Chromium and its forks use, and a GNOME
  // keyring: wherever the profile is — a portable copy, a non-default XDG_CONFIG_HOME, a fork the folders below miss.
  /^(?:logins(?:-backup)?\.json|key[34]\.db|signons\.sqlite|cookies\.sqlite(?:-wal|-shm|-journal)?|login data(?: for account)?(?:-journal)?|web data(?:-journal)?)$/i,
  /\.keyring$/i,
];
// Shown with every value masked: the names say what the file configures, the values are secrets. ".env*" is every name
// that starts with ".env" (.envrc, .env-production, .env_local, and an example, which can hold a value pasted by mistake),
// and a name that ends in ".env".
const MASK_ENV = [/^\.env/i, /\.env$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^\.yarnrc(?:\.yml)?$/i, /\.tfvars$/i, /^\.terraformrc$/i, /^terraform\.rc$/i];
const MASK_JSON = [/^appsettings(?:\..+)?\.json$/i, /^local\.settings\.json$/i, /^settings\.local\.json$/i, /\.tfvars\.json$/i, /\.tfstate(?:\.backup)?$/i];

/** How a masked file's values are found: 'env' (KEY=value, key: value, HCL), 'json', or null for a file that is not masked. */
export function maskKindOf(name) {
  const n = String(name ?? '');
  if (MASK_JSON.some((re) => re.test(n))) return 'json';
  if (MASK_ENV.some((re) => re.test(n))) return 'env';
  return null;
}

/**
 * The policy of a path and why: a refused folder anywhere on it, a refused name at its end, a masked name.
 * Case-insensitive: Windows and macOS file systems fold case, and ".SSH" there is ".ssh".
 * @param {string} p a path (relative to a root, or absolute), separators either way
 * @returns {{act:'refuse'|'mask'|'show', why:null|'secret'|'secret_dir'}}
 */
export function policyWhy(p) {
  const segs = segmentsOf(p);
  const name = segs.at(-1) ?? '';
  if (segs.slice(0, -1).some((s) => REFUSE_DIRS.test(s))) return { act: 'refuse', why: 'secret_dir' };
  if (REFUSE_DIRS.test(name)) return { act: 'refuse', why: 'secret_dir' };
  if (REFUSE_NAMES.some((re) => re.test(name))) return { act: 'refuse', why: 'secret' };
  if (maskKindOf(name)) return { act: 'mask', why: null };
  return { act: 'show', why: null };
}

/**
 * @param {string} name the file's name @param {string} [relPath] its path inside the root (the folders on the way count)
 * @returns {'refuse'|'mask'|'show'}
 */
export function policyOf(name, relPath) {
  return policyWhy(relPath || name).act;
}

// Listed, not walked into unless asked: big, generated, rarely what the human wants to read.
const HEAVY = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target', '.next', '.nuxt', '.cache', 'coverage', '.gradle', 'obj', '.terraform', '.turbo', 'vendor']);
export const isHeavy = (name) => HEAVY.has(String(name));

const IMAGE = /\.(?:png|jpe?g|gif|webp)$/i;
const MARKDOWN = /\.(?:md|markdown|mdx|mdown)$/i;
/** What a file is by its name: 'markdown', 'image' (PNG, JPEG, GIF, WebP — never SVG, which is shown as text) or 'text'. */
export function fileKindOf(name) {
  const n = String(name ?? '');
  return MARKDOWN.test(n) ? 'markdown' : IMAGE.test(n) ? 'image' : 'text';
}
const bytesAt = (b, at, want) => want.every((x, i) => b[at + i] === (typeof x === 'string' ? x.charCodeAt(0) : x));
const ascii = (t) => [...t];
const MAGIC = [
  ['image/png', [[0, [0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a]]]],
  ['image/jpeg', [[0, [0xff, 0xd8, 0xff]]]],
  ['image/gif', [[0, ascii('GIF87a')]]], ['image/gif', [[0, ascii('GIF89a')]]],
  ['image/webp', [[0, ascii('RIFF')], [8, ascii('WEBP')]]],
];
/** The image type a file's first bytes say (PNG, JPEG, GIF, WebP), or null: a name ending in ".png" says nothing. */
export function imageTypeOf(bytes) {
  const b = bytes ?? [];
  for (const [type, parts] of MAGIC) if (parts.every(([at, want]) => b.length >= at + want.length && bytesAt(b, at, want))) return type;
  return null;
}

// ── roots ───────────────────────────────────────────────────────────────────────────────────────
/** A directory as comparable text: "/" separators, "." and ".." resolved, no trailing "/", case folded for a Windows path. */
function norm(p) {
  const s = String(p ?? '');
  const win = windowsStyle(s);
  const unc = /^[\\/]{2}[^\\/]/.test(s);
  const parts = [];
  for (const seg of segmentsOf(s)) {
    if (seg === '..') { if (parts.length > (win && !unc ? 1 : unc ? 2 : 0)) parts.pop(); } else parts.push(seg);
  }
  const out = unc ? `//${parts.join('/')}` : win ? `${parts.join('/')}` : `/${parts.join('/')}`;
  return win ? out.toLowerCase() : out;
}
/** Is `p` the directory `dir` itself or below it? Both normalised. */
const under = (p, dir) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

// Folders whose children are the system's, not a project: browsing one of them shows the machine.
const SYSTEM = new Set(['/bin', '/boot', '/etc', '/home', '/lib', '/lib32', '/lib64', '/libx32', '/media', '/mnt', '/opt', '/run', '/sbin', '/snap', '/srv',
  '/usr', '/var', '/var/tmp', '/tmp', '/private', '/private/tmp', '/users', '/volumes', '/system', '/library', '/nix', '/root']);
const WIN_SYSTEM = /^[a-z]:\/(?:windows|program files|program files \(x86\)|programdata|users)$/;
const NEVER = ['/proc', '/sys', '/dev'];
// The browsers' profile folders, every release channel by the folder name it really uses: Chrome (Beta, Dev, Canary —
// "SxS" on Windows, "unstable" for Dev on Linux — and Chrome for Testing), Chromium, Edge (Beta, Dev, Canary — "SxS" on
// Windows), Brave. Firefox keeps every edition's profiles, Developer Edition's and Nightly's too, in its one folder.
const LINUX_BROWSERS = ['google-chrome', 'google-chrome-beta', 'google-chrome-unstable', 'google-chrome-canary', 'google-chrome-for-testing', 'chromium',
  'microsoft-edge', 'microsoft-edge-beta', 'microsoft-edge-dev', 'bravesoftware'].map((name) => ['.config', name]);
const MAC_BROWSERS = [['google', 'chrome'], ['google', 'chrome beta'], ['google', 'chrome dev'], ['google', 'chrome canary'], ['google', 'chrome for testing'], ['chromium'],
  ['microsoft edge'], ['microsoft edge beta'], ['microsoft edge dev'], ['microsoft edge canary'], ['firefox'], ['bravesoftware']].map((t) => ['library', 'application support', ...t]);
const WINDOWS_BROWSERS = [['google', 'chrome'], ['google', 'chrome beta'], ['google', 'chrome dev'], ['google', 'chrome sxs'], ['google', 'chrome for testing'], ['chromium'],
  ['microsoft', 'edge'], ['microsoft', 'edge beta'], ['microsoft', 'edge dev'], ['microsoft', 'edge sxs']].map((t) => ['appdata', 'local', ...t, 'user data']);
// The same browsers packaged for Linux: Ubuntu's Chromium is a snap; Flatpak keeps each app's settings in its own folder.
// Firefox's, in either, is a ".mozilla" folder.
const PACKAGED_BROWSERS = [['snap', 'chromium'], ['.var', 'app', 'com.google.chrome'], ['.var', 'app', 'org.chromium.chromium'], ['.var', 'app', 'com.microsoft.edge'],
  ['.var', 'app', 'org.mozilla.firefox'], ['.var', 'app', 'org.mozilla.thunderbird'], ['.var', 'app', 'io.gitlab.librewolf-community']];
// Firefox's forks and its mail client, Chromium's other forks, the keyrings and the password managers: the same kind of
// files, each in the folder it really uses on Linux, macOS and Windows. Tor Browser keeps its profile wherever it was unpacked.
const OTHER_PROFILES = [
  ['.thunderbird'], ['.librewolf'], ['.zen'], ['.waterfox'], ['torbrowser', 'data', 'browser'], ['.config', 'vivaldi'], ['.config', 'opera'], ['.local', 'share', 'keyrings'],
  ['.config', '1password'], ['.config', 'bitwarden'],
  ['library', 'thunderbird'], ...[['vivaldi'], ['com.operasoftware.opera'], ['1password'], ['bitwarden']].map((t) => ['library', 'application support', ...t]),
  ['appdata', 'roaming', 'thunderbird'], ['appdata', 'local', 'vivaldi'], ['appdata', 'roaming', 'opera software'], ['appdata', 'roaming', 'bitwarden'], ['appdata', 'local', '1password'],
];
// Folders that hold a credential — a CLI's token, a browser profile's cookies and saved passwords, a keychain — as runs of
// folder names (case folded), wherever the home they are under is.
const CREDENTIAL_TRAILS = [
  ['.config', 'gh'], ['.config', 'gcloud'], ['.mozilla'], ['.config', 'mozilla'], ['library', 'keychains'], ['appdata', 'roaming', 'github cli'], ['appdata', 'roaming', 'mozilla'],
  ['appdata', 'local', 'bravesoftware'], ...LINUX_BROWSERS, ...MAC_BROWSERS, ...WINDOWS_BROWSERS, ...PACKAGED_BROWSERS, ...OTHER_PROFILES,
];
// Folders under home that hold many programs' settings, the ones above among them: broad, as home is.
const HOME_BROAD = ['.config', '.local', '.local/share', 'library', 'library/application support', 'appdata', 'appdata/roaming', 'appdata/local', 'appdata/locallow'];

/**
 * Is `p` strictly inside one of `dirs`, judged as text: both as canonicalPath() spells them, case folded for a Windows
 * path. Never inside: a network or device spelling (of `p` or of a directory), a path canonicalPath() refuses, a root
 * ("/", "C:\\"), the directory itself. The store asks this before it touches a path a transcript chose, so that a
 * path outside the directories it trusts (an autofs "/net/host/…" that a lookup would mount) is never handed to the disk.
 * @param {string} p @param {string[]} dirs @param {{win?:boolean}} [o] @returns {boolean}
 */
export function insideDir(p, dirs, { win = true } = {}) {
  if (typeof p !== 'string' || isNetworkPath(p)) return false;
  const c = canonicalPath(p, { win });
  if (!c.ok) return false;
  const at = norm(c.abs);
  return (Array.isArray(dirs) ? dirs : []).some((dir) => {
    if (typeof dir !== 'string' || isNetworkPath(dir)) return false;
    const d = canonicalPath(dir, { win });
    if (!d.ok || !segmentsOf(d.abs.replace(/^[A-Za-z]:/, '')).length) return false;
    const home = norm(d.abs);
    return at !== home && under(at, home);
  });
}

/**
 * Is `abs` one of Claude Code's configuration directories or inside one: ~/.claude, and `claude` — the directory
 * CLAUDE_CONFIG_DIR names, or a list of them: every directory the tower reads with --root. They hold the account's
 * credentials and settings, and every session's transcript. Judged as canonicalPath() spells the path, case folded for a
 * Windows path (and ~/.claude always), as text: the store gives each directory as written and as its real path, so that
 * one reached through a link is in the list both ways (src/store/workspace.js envOf()).
 * @param {string} abs @param {{home?:string, claude?:string|string[], win?:boolean}} env
 * @returns {boolean}
 */
export function inClaudeDir(abs, { home, claude, win = true } = {}) {
  const c = canonicalPath(abs, { win });
  if (!c.ok) return false;
  const d = norm(c.abs);
  const dl = d.toLowerCase();
  if (home && under(dl, `${norm(home).toLowerCase()}/.claude`)) return true;
  const dirs = (Array.isArray(claude) ? claude : [claude ?? (home ? `${home}/.claude` : null)]).filter((x) => typeof x === 'string' && x);
  return dirs.some((x) => under(d, norm(x)));
}

/**
 * Whether a session's directory may be browsed. The directory comes from a transcript, which is untrusted: a session
 * that says its cwd is "/" or "~" does not open the machine.
 * - 'broad': a file-system root, the home directory or a directory above it, a temp root, a system folder (/etc, /usr,
 *   C:\Users …). Not browsed: only the files the session and its subagents wrote open.
 * - 'refused': inside a folder that holds credentials (a key folder, a CLI's token folder, a browser profile, a
 *   keychain) or Git's, inside ~/.claude, Claude Code's directory or Centaur's state directory, inside /proc, /sys or
 *   /dev, or not an absolute path, or a spelling the Win32 layer would read another way. Nothing opens.
 * - 'project': anything else.
 * The directory is judged as canonicalPath() spells it: "//root/.claude" is "/root/.claude", "\\?\C:\Users\me" is "C:\Users\me".
 * @param {string} dir @param {{home?:string, tmp?:string, state?:string, claude?:string|string[], win?:boolean}} env win: as canonicalPath();
 *   claude: as inClaudeDir()
 * @returns {'project'|'broad'|'refused'}
 */
export function rootKind(dir, { home, tmp, state, claude, win = true } = {}) {
  const c = canonicalPath(dir, { win });
  if (!c.ok) return 'refused';
  const s = c.abs;
  const d = norm(s);
  const segs = segmentsOf(d);
  if (segs.some((seg) => REFUSE_DIRS.test(seg))) return 'refused';
  const folded = segs.map((seg) => seg.toLowerCase());
  if (CREDENTIAL_TRAILS.some((trail) => folded.some((_, i) => trail.every((t, k) => folded[i + k] === t)))) return 'refused';
  const homeDir = home ? norm(home).toLowerCase() : null;
  const dl = d.toLowerCase();
  if (inClaudeDir(s, { home, claude })) return 'refused';
  const st = state ?? (home ? `${home}/.centaur` : null);
  if (st && under(d, norm(st))) return 'refused';
  if (!windowsStyle(s) && NEVER.some((p) => under(d, p))) return 'refused';
  const parts = segs;
  if (d === '/' || (windowsStyle(s) && parts.length <= (d.startsWith('//') ? 2 : 1))) return 'broad';   // /, C:\, \\server\share
  if (home && under(norm(home), d)) return 'broad';
  if (homeDir && HOME_BROAD.some((x) => dl === `${homeDir}/${x}`)) return 'broad';
  if (tmp && d === norm(tmp)) return 'broad';
  if (SYSTEM.has(d.toLowerCase()) || WIN_SYSTEM.test(d)) return 'broad';
  return 'project';
}

/**
 * Why a path inside a project root may not open although the root may, or null: it runs into a folder no root may be —
 * a credential folder whose run of names starts above the root ("…/Google" the root, "Chrome/…" under it), ~/.claude,
 * Claude Code's or Centaur's directory — or it is spelled so that the Win32 layer would read it another way. The store
 * asks this of every real path it opens or lists, as rootKind() asks it of a root.
 * @param {string} abs an absolute path @param {{home?:string, tmp?:string, state?:string, claude?:string|string[], win?:boolean}} env
 * @returns {null|string}
 */
export function placeRefusal(abs, env) {
  const c = canonicalPath(abs, { win: env?.win ?? true });
  if (!c.ok) return c.why;
  return rootKind(c.abs, env) === 'refused' ? 'secret_dir' : null;
}

// ── masking ─────────────────────────────────────────────────────────────────────────────────────
/** What stands where a value was: redact()'s own mask, which redact() then knows for a stand-in and leaves alone. */
const MASKED = MASK;

// KEY=value, export KEY = value, key: value, an npmrc "//host/:_authToken=…", HCL "key = value", "- key: value". The
// value may be empty ("index-servers =" over its lines).
const ENV_LINE = /^(\s*(?:export\s+)?[^\s#;=:][^=:]*[=:][ \t]*)(.*)$/;
const HEREDOC = /^<<-?\s*["']?([A-Za-z_]\w*)["']?\s*$/;
const BLOCK_SCALAR = /^[|>][-+0-9]*(?:\s+#.*)?$/;           // YAML's "key: |" and "key: >-": the value is the lines under it
// [pypi], [default], [profile dev]: a name in brackets at the start of a line. Quoted or listed ("[ \"x\" ]", "[a, b]"), or
// indented under a key, it is a YAML flow sequence or an INI value going on, and hidden.
const SECTION = /^\[[^\]"'`=,]*\]$/;
// A YAML key: "key:", "key: value", "- key: value", the key plain or quoted. Of the lines indented under a key, every
// other one is that key's value.
const YAML_KEY = /^\s*(?:-\s+)?(?:"[^"\n]*"\s*|'[^'\n]*'\s*|[^\s"'`#=:[\]{},&*!|>%@-][^=:]*):(?:\s|$)/;
const LIST_ITEM = /^\s*-(?:\s|$)/;                          // "- item", wherever it stands: YAML's sequence entry
const CLOSERS = /^[\]})]+[,;]?$/;                          // ], }, ), "},"
const BLOCK_HEAD = /^[\w.-]+(?:\s+"[^"\n]*")*\s*\{$/;       // HCL: credentials "app.terraform.io" {
const QUOTES = new Set(['"', "'", '`']);

const indentOf = (line) => line.slice(0, line.length - line.trimStart().length);
const isMasked = (value) => value === MASKED || value === `"${MASKED}"` || value === `'${MASKED}'`;

/** Where the quote that opens `s` closes, a backslash escaping the next character (but in single quotes); -1 if not on this line. */
function closingQuote(s, q, from = 1) {
  for (let i = from; i < s.length; i += 1) {
    if (s[i] === '\\' && q !== "'") { i += 1; continue; }
    if (s[i] === q) return i;
  }
  return -1;
}

/** How much a line opens brackets ([ ( { less ] ) }), outside quotes. */
function depthOf(line) {
  let d = 0;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (QUOTES.has(c)) { const end = closingQuote(line, c, i + 1); if (end === -1) break; i = end; continue; }
    if (c === '[' || c === '(' || c === '{') d += 1; else if (c === ']' || c === ')' || c === '}') d -= 1;
  }
  return d;
}

/**
 * Every value of an env-style file hidden, line by line, with the values that run over several lines followed to their end.
 * A line indented under a key or a list item (deeper than its line) is that key's or item's value going on — a YAML plain
 * scalar or flow collection, the value under a bare "-", an INI continuation — unless it is itself a YAML key; a YAML list
 * item that is not a mapping is a value wherever it stands. Either is hidden whole, whatever "=" or ":" it holds. A list
 * item at its key's own indent (YAML's compact sequence, "key:\n- a") belongs to that key, as an indented one does.
 */
function maskEnv(src) {
  const lines = src.split('\n');
  let count = 0;
  let mode = null;         // what the lines being read belong to: a heredoc, a quote, a YAML block, a list
  const open = [];         // the key and list-item lines whose value may go on under them, innermost last: { indent, item }
  const hide = (i) => { lines[i] = `${indentOf(lines[i])}${MASKED}`; };
  // A value that may go on over the lines after its own: a YAML block, a quote that does not close, an open list.
  const runsOn = (value, indent) => {
    if (BLOCK_SCALAR.test(value)) return { kind: 'block', indent };
    if (QUOTES.has(value[0]) && closingQuote(value, value[0]) === -1) return { kind: 'quote', q: value[0] };
    if (value[0] === '[' || value[0] === '(') { const depth = depthOf(value); if (depth > 0) return { kind: 'list', depth }; }
    return null;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (mode?.kind === 'heredoc') {
      if (trimmed === mode.word) mode = null; else if (trimmed) hide(i);
      continue;
    }
    if (mode?.kind === 'quote') {
      // A line of a quoted value: hidden whole; the value ends on the line where its quote closes.
      if (closingQuote(line, mode.q, 0) !== -1) mode = null;
      if (trimmed) hide(i);
      continue;
    }
    if (mode?.kind === 'block') {
      if (!trimmed) continue;
      if (indentOf(line).length > mode.indent) { hide(i); continue; }
      mode = null;                                               // back at the key's level: read the line as any other
    }
    if (mode?.kind === 'list') {
      // An item of a list: hidden whole, nested brackets included. The line that closes it is kept if it is only brackets.
      mode.depth += depthOf(line);
      if (mode.depth <= 0) { mode = null; if (CLOSERS.test(trimmed)) continue; }
      if (trimmed) { hide(i); count += 1; }
      continue;
    }
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';') || trimmed === '---' || trimmed === '...') continue;
    const indent = indentOf(line).length;
    const item = LIST_ITEM.test(line);
    // What this line is not under any more: what stands deeper; at its own indent, a key or an item before it — but a
    // list item at a key's indent is that key's value, and the key stays open.
    while (open.length && open.at(-1).indent > indent) open.pop();
    while (open.length && open.at(-1).indent === indent && (!item || open.at(-1).item)) open.pop();
    if (item) open.push({ indent, item: true });               // the lines under an item are its value
    if (CLOSERS.test(trimmed) || trimmed === '-') continue;    // brackets, or a list item whose value is on the lines under it
    if (!YAML_KEY.test(line) && open.length) {
      hide(i);
      count += 1;
      if (item) mode = runsOn(trimmed.slice(1).trim(), indent); // "- |", '- "…', "- [ …": the item's value goes on
      continue;
    }
    if ((indent === 0 && SECTION.test(trimmed)) || BLOCK_HEAD.test(trimmed)) continue;
    const m = ENV_LINE.exec(line);
    if (!m) { hide(i); count += 1; continue; }                 // a bare line — a list item, a continuation — is a value
    const value = m[2].trimEnd();
    // An object's lines are keys and values, not this key's value; "- key: …" is open already, as its item.
    if (value !== '{' && !item) open.push({ indent, item: false });
    if (!value || isMasked(value)) continue;
    const doc = HEREDOC.exec(value);
    if (doc) { mode = { kind: 'heredoc', word: doc[1] }; count += 1; continue; }
    if (BLOCK_SCALAR.test(value)) { mode = runsOn(value, indent); count += 1; continue; }
    if (value === '{') continue;                                // an object opens: its own lines are keys and values
    if (value === '[' || value === '(') { mode = { kind: 'list', depth: 1 }; continue; }
    lines[i] = `${m[1]}${MASKED}`;
    count += 1;
    mode = runsOn(value, indent);
  }
  return { text: lines.join('\n'), count };
}

const JSON_WORD = /[A-Za-z0-9_$]/;
const JSON_NUMBER = /[0-9.eE+-]/;
/** Every value of a JSON file hidden — a string that is not a key, a number, true, false — wherever it stands, arrays included. */
function maskJson(src) {
  let out = '';
  let last = 0;
  let count = 0;
  const put = (from, to) => { out += `${src.slice(last, from)}"${MASKED}"`; last = to; count += 1; };
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"' && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      const closed = src[j] === '"';
      const end = closed ? j + 1 : Math.min(j, src.length);
      let k = end;
      while (k < src.length && /\s/.test(src[k])) k += 1;
      if (!(closed && src[k] === ':') && !(closed && src.slice(i + 1, j) === MASKED)) put(i, end);       // a key is followed by ":"
      i = Math.max(end, i + 1);
      continue;
    }
    const startsWord = !JSON_WORD.test(src[i - 1] ?? '');
    if (startsWord && ((c >= '0' && c <= '9') || (c === '-' && src[i + 1] >= '0' && src[i + 1] <= '9'))) {
      let j = i + 1;
      while (j < src.length && JSON_NUMBER.test(src[j])) j += 1;
      if (!JSON_WORD.test(src[j] ?? '')) { put(i, j); i = j; continue; }
    }
    if (startsWord && (src.startsWith('true', i) || src.startsWith('false', i))) {
      const j = i + (c === 't' ? 4 : 5);
      if (!JSON_WORD.test(src[j] ?? '')) { put(i, j); i = j; continue; }
    }
    i += 1;
  }
  return { text: out + src.slice(last), count };
}

/**
 * Hides every value of a secrets file, keeping its names, comments and shape (one line out for each line in). A value
 * that runs over several lines — a quote that closes lines later, a heredoc, a YAML block, a list, the lines indented
 * under a key or a list item that are not keys themselves, a YAML list item (at its key's own indent too) — is hidden to
 * its end, and a quote or a list that never closes is hidden to the end of the text. A value that already is the mask (put
 * there by redact(), which runs first) is left and not counted.
 * @param {string} text @param {'env'|'json'} kind
 * @returns {{text:string, count:number}} count: values hidden
 */
export function maskValues(text, kind) {
  const src = String(text ?? '');
  return kind === 'json' ? maskJson(src) : maskEnv(src);
}

// The lines of a private key's armour, as redact() knows them.
const KEY_BEGIN_LINE = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;
const KEY_END_LINE = /-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;
/**
 * A text read from the middle of a file can start inside a private key: its END line with no BEGIN before it. redact()
 * needs the BEGIN line to know a key, so here the text is hidden from its start through that END line.
 * @returns {{text:string, count:number}}
 */
export function maskKeyTail(text) {
  const end = KEY_END_LINE.exec(text);
  if (!end) return { text, count: 0 };
  const begin = KEY_BEGIN_LINE.exec(text.slice(0, end.index));
  if (begin) return { text, count: 0 };
  return { text: `${MASKED}${text.slice(end.index + end[0].length)}`, count: 1 };
}

// ── a job's output ──────────────────────────────────────────────────────────────────────────────
// SGR (colours, bold): dropped. Any other escape sequence keeps its text, with its ESC shown as a mark.
const SGR = /\u001b\[[0-9;:]{0,64}m/g;
// C0 but the tab and the line feed, DEL, C1, the direction controls, the line and paragraph separators — as safe() marks them.
const CONTROL = new RegExp(`[${span(0x00, 0x08)}${span(0x0b, 0x1f)}${span(0x7f, 0x9f)}${cp(0x061c, 0x200e, 0x200f)}${span(0x202a, 0x202e)}${span(0x2066, 0x2069)}${cp(0x2028, 0x2029)}]`, 'g');
const mark = (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;

/** Output for a page: CRLF as a line break, colours dropped, every other control character shown as its code point. */
export function cleanOutput(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(SGR, '').replace(CONTROL, mark);
}
