// Masks credentials before text leaves the machine (snapshots, exports). Best effort, not a guarantee:
// it knows the shapes below and nothing else.
//
// Every pattern has to stay linear on hostile input (transcripts hold whatever a session read), so
// runs are bounded and nothing backtracks over a run it has already walked.

const MASK = '‹redacted›';

/** Stand-ins that say where a secret goes rather than being one: <token>, xxx, ****, $VAR, ${VAR}, %VAR%, {{var}}, … */
const isPlaceholder = (value) => /^(?:<[^<>]*>|x+|\*+|[.…]+|\$[\w({].*|%\w+%|\{\{.*\}\}|‹redacted›)$/i.test(value);

const KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
const KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/g;

/** Masks private-key blocks, opening line to closing line. One pass: an opening that is never closed ends the search. */
function maskKeyBlocks(text) {
  let out = '';
  let at = 0;
  KEY_BEGIN.lastIndex = 0;
  for (let begin = KEY_BEGIN.exec(text); begin; begin = KEY_BEGIN.exec(text)) {
    KEY_END.lastIndex = KEY_BEGIN.lastIndex;
    if (!KEY_END.exec(text)) break;
    out += text.slice(at, begin.index) + MASK;
    at = KEY_END.lastIndex;
    KEY_BEGIN.lastIndex = at;
  }
  return at ? out + text.slice(at) : text;
}

// Tokens recognisable by their own shape.
const TOKENS = [
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/g,           // Stripe secret and restricted keys
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*/g,   // GitLab
  /\bnpm_[A-Za-z0-9]{36,}/g,
  /\bhf_[A-Za-z0-9]{30,}/g,                             // Hugging Face
  /\bAIza[A-Za-z0-9_-]{35,}/g,                          // Google API key
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,
];

// Secrets recognisable by where they sit. Each keeps what is around the secret, so the text still reads.
const SLACK_WEBHOOK = /\b(hooks\.slack\.com\/services\/)[A-Za-z0-9_/-]+/g;
const BASIC_AUTH = /\b(Authorization\\*["']?\s*[:=]\s*\\*["']?Basic\s+)([A-Za-z0-9+/_-]{6,}={0,2})/gi;
// scheme://user:password@host — the password runs to the last @ before the path.
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{1,30}:\/\/[^\s:@/?#"']{0,256}:)([^\s/?#"']{1,512})(?=@)/gi;
// curl -u user:password, --user user:password. Other tools use the same flags for other things:
// a number after the colon is a uid:gid, and two slashes are the rest of a URL.
const USER_FLAG = /((?:^|[\s"'`(])(?:-u|--user)(?:\s+|=)["']?[^\s:"'@/]{1,256}:)([^\s"']{1,512})/g;
const NOT_A_PASSWORD = /^(?:\d+|\/\/.*)$/;
// key = value, key: value, "key": "value" (also with the quotes escaped, as in JSON inside a string),
// where the key names a credential. The key is matched as one whole run that starts where the run
// starts, and the lookahead keeps the engine from trying the same run again from every position.
const ASSIGNMENT = /(?<![\w-])(?=((?:[\w-]*?(?:api[_-]?key|secret|token|password|passwd|credential))[\w-]*))\1(\\*["']?\s*[:=]\s*\\*)(["']?)([^\s"']{6,})\3/gi;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;   // starts where the name starts, never mid-run

/** Masks `secret` unless it is a placeholder; `lead` and `tail` are kept. */
const masked = (whole, lead, secret, tail = '') => (isPlaceholder(secret) ? whole : `${lead}${MASK}${tail}`);

/** @param {string} text @param {{emails?:boolean}} [opts] */
export function redact(text, opts = {}) {
  if (typeof text !== 'string' || text === '') return text;
  let out = maskKeyBlocks(text);
  for (const re of TOKENS) out = out.replace(re, MASK);
  out = out.replace(SLACK_WEBHOOK, `$1${MASK}`);
  out = out.replace(BASIC_AUTH, (whole, lead, secret) => masked(whole, lead, secret));
  out = out.replace(URL_PASSWORD, (whole, lead, secret) => masked(whole, lead, secret));
  out = out.replace(USER_FLAG, (whole, lead, secret) => (NOT_A_PASSWORD.test(secret) ? whole : masked(whole, lead, secret)));
  out = out.replace(ASSIGNMENT, (whole, key, sep, quote, value) => {
    // An escaped closing quote (\") leaves its backslashes at the end of the value: they are not part of the secret.
    const escapes = quote ? /\\*$/.exec(value)[0] : '';
    return masked(whole, `${key}${sep}${quote}`, value.slice(0, value.length - escapes.length), `${escapes}${quote}`);
  });
  if (opts.emails) out = out.replace(EMAIL, '‹email›');
  return out;
}

/** Applies `redact` to every string inside a JSON-like value. */
export function redactDeep(value, opts = {}) {
  if (typeof value === 'string') return redact(value, opts);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, opts));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, opts)]));
  return value;
}
