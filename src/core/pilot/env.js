// The environment a child process of the autopilot is given (D114). It has two shapes:
//
// - The allow list: for the pilot, whichever way it runs, and for an account's assist session once that account's
//   autopilot is on. It holds what the OS needs to run a program, the proxy variables, CENTAUR_HOME, that account's
//   CLAUDE_CONFIG_DIR and the credential variables declared for that account, and nothing else.
// - The subtraction: for a session the pilot makes. Such a session has to work as one a person opened does (GH_TOKEN,
//   a toolchain's variables, a company's proxy settings), so it keeps the tower's environment, less the credential and
//   provider variables nobody declared for that account, with CLAUDE_CONFIG_DIR set to that account's folder.
//
// A credential or provider variable goes only to an account a person declared it for. The tower finds them by their
// names and reads no value; the one value it reads is a declared variable's, to pass it on. When the tower's own
// environment holds one the account has not declared, the allow list refuses (pilot_env_credential) and names it. One
// tower process has one environment, so two accounts that need different values of one variable are not built for.
//
// On Windows a name has no case: a variable is matched without case, and the allow list sets it under the list's
// spelling, one spelling for each name. What spawn does when the environment it is handed holds one name in two
// spellings was not measured; the subtraction passes on the spellings the tower's environment has, less every
// spelling of CLAUDE_CONFIG_DIR and of a credential variable it drops.
//
// Pure: it imports nothing, does no input or output and reads no clock. The platform is the caller's.

/** The credential and provider variables: the three cloud providers' switches, then the tokens, the key, the profile and the gateway. */
export const CREDENTIAL_VARS = Object.freeze(['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_PROFILE', 'ANTHROPIC_BASE_URL']);
/** What the OS needs to run a program: Windows's, and every other platform's. */
export const OS_VARS = Object.freeze({
  win32: Object.freeze(['SystemRoot', 'windir', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']),
  other: Object.freeze(['HOME', 'PATH', 'TMPDIR', 'LANG']),
});
/** The proxy variables in both cases, and the extra CA certificates a company's proxy needs Node to trust. */
export const PROXY_VARS = Object.freeze(['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy', 'NODE_EXTRA_CA_CERTS']);

/** Whether two names are one variable on a platform: without case on Windows, letter for letter elsewhere. */
const sameName = (platform) => (platform === 'win32' ? (a, b) => a.toUpperCase() === b.toUpperCase() : (a, b) => a === b);
/** Whether `name` is among the declared names. */
const isDeclared = (declared, name, same) => Array.isArray(declared) && declared.some((d) => typeof d === 'string' && same(d, name));

/**
 * The credential and provider variables an environment holds, by their names alone: no value is read.
 * @param {object} env @param {{platform?:string}} [options]
 * @returns {string[]} in CREDENTIAL_VARS's spelling and order
 */
export function credentialNames(env, options) {
  const same = sameName(options?.platform);
  const keys = Object.keys(env ?? {});
  return CREDENTIAL_VARS.filter((name) => keys.some((key) => same(key, name)));
}

/**
 * The allow list for an account, or why there is none: a credential variable in `env` the account has not declared.
 * Refused, it has read no value.
 * @param {object} env the tower's environment
 * @param {{platform?:string, configDir:string, centaurHome:string, declared?:string[]}} options
 * @returns {{env:object}|{refused:'pilot_env_credential', names:string[]}}
 */
export function allowListEnv(env, options) {
  const { platform, configDir, centaurHome, declared } = options ?? {};
  const same = sameName(platform);
  const present = credentialNames(env, { platform });
  const names = present.filter((name) => !isDeclared(declared, name, same));
  if (names.length) return { refused: 'pilot_env_credential', names };
  const keys = Object.keys(env ?? {});
  const out = {};
  for (const name of [...(platform === 'win32' ? OS_VARS.win32 : OS_VARS.other), ...PROXY_VARS, ...present]) {
    if (Object.keys(out).some((taken) => same(taken, name))) continue;
    const key = keys.includes(name) ? name : keys.find((k) => same(k, name));
    if (key !== undefined) out[name] = env[key];
  }
  out.CENTAUR_HOME = centaurHome;
  out.CLAUDE_CONFIG_DIR = configDir;
  return { env: out };
}

/**
 * The subtraction for an account: every variable of `env` but the credential variables the account has not declared,
 * whose values are not read, and CLAUDE_CONFIG_DIR, which becomes `configDir`.
 * @param {object} env the tower's environment
 * @param {{platform?:string, configDir:string, declared?:string[]}} options
 * @returns {object}
 */
export function subtractEnv(env, options) {
  const { platform, configDir, declared } = options ?? {};
  const same = sameName(platform);
  const drop = [...credentialNames(env, { platform }).filter((name) => !isDeclared(declared, name, same)), 'CLAUDE_CONFIG_DIR'];
  const out = {};
  for (const key of Object.keys(env ?? {})) if (!drop.some((name) => same(key, name))) out[key] = env[key];
  out.CLAUDE_CONFIG_DIR = configDir;
  return out;
}
