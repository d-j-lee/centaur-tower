// The environment a child process of the autopilot is given (D114). It has two shapes:
//
// - The allow list: for the pilot, whichever way it runs, and for an account's assist session once that account's
//   autopilot is on. It holds what the OS needs to run a program, the proxy and TLS variables, CENTAUR_HOME, that
//   account's CLAUDE_CONFIG_DIR and the credential variables declared for that account, and nothing else.
// - The subtraction: for a session the pilot makes. Such a session has to work as one a person opened does (GH_TOKEN,
//   a toolchain's variables, a company's proxy settings), so it keeps the tower's environment, less the credential and
//   provider variables nobody declared for that account, with CLAUDE_CONFIG_DIR set to that account's folder.
//
// A credential or provider variable goes only to an account a person declared it for. These functions find them by their
// names and read no value; the one value they read is a declared variable's, to pass it on. When the tower's own
// environment holds one the account has not declared, the allow list refuses (pilot_env_credential) and names it. One
// tower process has one environment, so two accounts that need different values of one variable are not built for.
//
// On Windows a name has no case: a variable is matched without case, and the allow list sets it under the list's
// spelling, one spelling for each name. What spawn does when the environment it is handed holds one name in two
// spellings was not measured; the subtraction passes on the spellings the tower's environment has, less every
// spelling of CLAUDE_CONFIG_DIR and of a credential variable it drops.
//
// It fails closed, because it is where one account's credentials stop. With no platform, or one spelled another way
// ('windows', 'Win32', ' win32'), it would match letter for letter and miss anthropic_api_key on Windows; with no
// configDir a child would fall back to the default config folder, another account's, and with a relative one ('.',
// '~/.claude-work': spawn does not expand "~") it would land in a folder that depends on where it starts. So each throws
// a TypeError when the platform is not exactly one of Node's platform names (PLATFORMS), or when the account's folder
// or, for the allow list, CENTAUR_HOME is not an absolute path for that platform with no blank around it. An output
// holds own properties only: an own __proto__ key in the tower's environment stays a key and never becomes the
// output's prototype, whose variables spawn would pass on too.
//
// Pure: it imports nothing, does no input or output and reads no clock. The platform is the caller's.

/**
 * The credential and provider variables (GROUND-TRUTH §8): the switches that choose a provider, then the tokens, the key,
 * the profile and the folder the profiles are in, the federation rule (it signs in together with ANTHROPIC_ORGANIZATION_ID,
 * which is no credential), the gateway, the socket requests go through and the headers sent with every request, which can
 * carry a gateway's token, then a provider's or the API's own credentials: the Bedrock and Foundry keys and token, the
 * Claude Platform on AWS key, the identity token a federation exchanges and the file it is in, and the descriptors an API
 * key, an OAuth token or a gateway's token is read from. A name is here when it can choose the credential or the provider
 * a session runs with. Some are known from the executable's strings alone (GROUND-TRUTH §8 says which): a name that turns
 * out to choose nothing costs a declaration, one that is missed lets a made session pick another account's credentials.
 */
export const CREDENTIAL_VARS = Object.freeze([
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_ANTHROPIC_AWS', 'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_USE_GATEWAY_AUTH',
  'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_CONFIG_DIR', 'ANTHROPIC_FEDERATION_RULE_ID', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_UNIX_SOCKET', 'ANTHROPIC_CUSTOM_HEADERS',
  'AWS_BEARER_TOKEN_BEDROCK', 'ANTHROPIC_FOUNDRY_API_KEY', 'ANTHROPIC_FOUNDRY_AUTH_TOKEN', 'ANTHROPIC_AWS_API_KEY', 'ANTHROPIC_IDENTITY_TOKEN', 'ANTHROPIC_IDENTITY_TOKEN_FILE',
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR', 'CLAUDE_CODE_GATEWAY_TOKEN_FILE_DESCRIPTOR',
]);
/** What the OS needs to run a program: Windows's, with where Claude Code finds Git Bash there, and every other platform's. */
export const OS_VARS = Object.freeze({
  win32: Object.freeze(['SystemRoot', 'windir', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'CLAUDE_CODE_GIT_BASH_PATH']),
  other: Object.freeze(['HOME', 'PATH', 'TMPDIR', 'LANG']),
});
/**
 * The proxy variables in both cases, and the TLS material a company's proxy or gateway needs: the extra CA certificates
 * Node must trust, where Claude Code takes its CA certificates from and whether it keeps looped cross-certificates, and
 * the mTLS client certificate, its key and the key's passphrase. They belong to the machine's
 * network, not to an account, and a made session keeps them anyway; a proxy URL can hold a password just as well.
 */
export const PROXY_VARS = Object.freeze(['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'NODE_EXTRA_CA_CERTS', 'CLAUDE_CODE_CERT_STORE', 'CLAUDE_CODE_DISABLE_LOOPED_CROSS_CERT_DROP', 'CLAUDE_CODE_CLIENT_CERT', 'CLAUDE_CODE_CLIENT_KEY', 'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE']);

/** The values Node's documentation gives for process.platform, android among them. No other spelling is a platform here. */
export const PLATFORMS = Object.freeze(['aix', 'android', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos', 'win32']);

/** `value` itself when it is one of PLATFORMS, letter for letter; a TypeError otherwise. */
function platformOf(value) {
  if (typeof value !== 'string' || !PLATFORMS.includes(value)) throw new TypeError(`env: platform must be one of ${PLATFORMS.join(', ')}`);
  return value;
}
/**
 * An absolute path. On Windows a drive with its separator (C:\, C:/) or a UNC path (\\server\share, \\?\…): not a
 * path rooted on the current drive (\x, /x) nor one relative to a drive's current folder (C:x), whose folder depends on
 * where the child starts. Elsewhere a path that starts at /.
 */
const ABSOLUTE = Object.freeze({ win32: /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/])/, other: /^\// });
/** `value` itself when it is an absolute path for the platform with no blank around it; a TypeError naming `what` otherwise. */
function folderOf(value, what, platform) {
  const absolute = platform === 'win32' ? ABSOLUTE.win32 : ABSOLUTE.other;
  if (typeof value !== 'string' || value !== value.trim() || !absolute.test(value)) throw new TypeError(`env: ${what} must be an absolute path for ${platform}, with no blank around it`);
  return value;
}
/** Whether two names are one variable on a platform: without case on Windows, letter for letter elsewhere. */
const sameName = (platform) => (platform === 'win32' ? (a, b) => a.toUpperCase() === b.toUpperCase() : (a, b) => a === b);
/** Whether `name` is among the declared names. */
const isDeclared = (declared, name, same) => Array.isArray(declared) && declared.some((d) => typeof d === 'string' && same(d, name));

/**
 * The credential and provider variables an environment holds, by their names alone: no value is read.
 * @param {object} env @param {{platform:string}} options
 * @returns {string[]} in CREDENTIAL_VARS's spelling and order
 * @throws {TypeError} when the platform is not one of PLATFORMS
 */
export function credentialNames(env, options) {
  const same = sameName(platformOf(options?.platform));
  const keys = Object.keys(env ?? {});
  return CREDENTIAL_VARS.filter((name) => keys.some((key) => same(key, name)));
}

/**
 * The allow list for an account, or why there is none: a credential variable in `env` the account has not declared.
 * Refused, it has read no value. A caller passes on the plain variables a declared credential needs (a federation rule's
 * ANTHROPIC_ORGANIZATION_ID, the Foundry resource), which this does not.
 * @param {object} env the tower's environment
 * @param {{platform:string, configDir:string, centaurHome:string, declared?:string[]}} options
 * @returns {{env:object}|{refused:'pilot_env_credential', names:string[]}}
 * @throws {TypeError} when the platform is not one of PLATFORMS, or configDir or centaurHome is not an absolute path for it
 */
export function allowListEnv(env, options) {
  const platform = platformOf(options?.platform);
  const configDir = folderOf(options.configDir, 'configDir', platform);
  const centaurHome = folderOf(options.centaurHome, 'centaurHome', platform);
  const { declared } = options;
  const same = sameName(platform);
  const present = credentialNames(env, { platform });
  const names = present.filter((name) => !isDeclared(declared, name, same));
  if (names.length) return { refused: 'pilot_env_credential', names };
  const keys = Object.keys(env ?? {});
  const pairs = [];
  for (const name of [...(platform === 'win32' ? OS_VARS.win32 : OS_VARS.other), ...PROXY_VARS, ...present]) {
    if (pairs.some(([taken]) => same(taken, name))) continue;
    const key = keys.includes(name) ? name : keys.find((k) => same(k, name));
    if (key !== undefined) pairs.push([name, env[key]]);
  }
  pairs.push(['CENTAUR_HOME', centaurHome], ['CLAUDE_CONFIG_DIR', configDir]);
  return { env: Object.fromEntries(pairs) };
}

/**
 * The subtraction for an account: every variable of `env` but the credential variables the account has not declared,
 * whose values are not read, and CLAUDE_CONFIG_DIR, which becomes `configDir`.
 * @param {object} env the tower's environment
 * @param {{platform:string, configDir:string, declared?:string[]}} options
 * @returns {object}
 * @throws {TypeError} when the platform is not one of PLATFORMS, or configDir is not an absolute path for it
 */
export function subtractEnv(env, options) {
  const platform = platformOf(options?.platform);
  const configDir = folderOf(options.configDir, 'configDir', platform);
  const same = sameName(platform);
  const drop = [...credentialNames(env, { platform }).filter((name) => !isDeclared(options.declared, name, same)), 'CLAUDE_CONFIG_DIR'];
  const pairs = Object.keys(env ?? {}).filter((key) => !drop.some((name) => same(key, name))).map((key) => [key, env[key]]);
  pairs.push(['CLAUDE_CONFIG_DIR', configDir]);
  return Object.fromEntries(pairs);
}
