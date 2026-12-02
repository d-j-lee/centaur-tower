// Masks credentials before text leaves the machine (snapshots, exports). Best effort, not a guarantee:
// it knows the shapes below and nothing else.
//
// Every pattern has to stay linear on hostile input (transcripts hold whatever a session read), so
// runs are bounded and nothing backtracks over a run it has already walked.
import { clip } from './text.js';

/** What stands where a secret was. */
export const MASK = '‹redacted›';
const MIN_SECRET = 6;       // under a credential key, anything shorter is taken for a word ("token: see docs")

/**
 * Stand-ins that say where a secret goes rather than being one — exactly these and nothing wider:
 * $NAME, ${…}, $(…), %NAME%, {{…}}, <plain words>, runs of x or *, "...", and the mask itself.
 * A value that merely starts like one ($ecret!Pass#1, <Tr0ub4dor&3>) is a value.
 */
const PLACEHOLDER = /^(?:\$[A-Za-z_]\w*|\$\{.*\}|\$\(.*\)|%\w+%|\{\{.*\}\}|<[\p{L}\p{N} _.-]*>|x+|\*+|\.{3}|…|‹redacted›)$/iu;
const isPlaceholder = (value) => PLACEHOLDER.test(value);
const HOLDER = /\$[({]|\{\{/y;                        // the stand-ins that hold text of their own
const MAX_STAND_IN_DEPTH = 4;                         // "$(… ${A:-${B:-…}})" is three; nobody writes more by hand

const KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_END = /-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/g;
// What follows the BEGIN line of a real block: line breaks (also spelled \n, as inside JSON), at
// most a few "Name: value" armour headers, then base64. Anything else makes the line a mention of
// one — in a sentence, in a grep — and masking from there would hide whatever comes after it.
const KEY_MATERIAL = /(?:\s|\\[rn])*(?:[A-Za-z][A-Za-z0-9-]{0,30}: [^\r\n\\]{0,200}(?:\r?\n|(?:\\r)?\\n)(?:\s|\\[rn])*){0,6}[A-Za-z0-9+/=]{16}/y;

// The lines of a block do not always start with the key: `cat -n` numbers them, a diff or a quote
// puts a sign in front, source builds the block string by string. So a BEGIN and the END that
// follows it are one block as well when key material stands anywhere between the two. A sentence
// that names both markers has none; and further apart than a key is long they are two mentions.
const KEY_RUN = /[A-Za-z0-9+/=]{16}/g;
const KEY_REACH = 20_000;

/**
 * Where `re` next matches at or after a position. Positions are asked in text order and one match
 * answers every position before it, so the text is walked once however many are asked.
 * @returns {(from:number)=>RegExpExecArray|null}
 */
function following(re, text) {
  let found = { index: -1 };        // the match found last; null when there are no more
  return (from) => {
    if (found && found.index < from) { re.lastIndex = from; found = re.exec(text); }
    return found;
  };
}

/**
 * Masks private-key blocks, opening line to closing line. A block with no closing line was cut off
 * inside the key (command bodies are clipped before they get here): the rest of the text is key.
 */
function maskKeyBlocks(text) {
  let out = '';
  let at = 0;
  const nextBegin = following(KEY_BEGIN, text);
  const nextEnd = following(KEY_END, text);
  const nextRun = following(KEY_RUN, text);
  const before = (match, end) => match !== null && match.index < end.index;
  for (let from = 0, begin = nextBegin(from); begin; begin = nextBegin(from)) {
    from = begin.index + begin[0].length;
    const end = nextEnd(from);
    KEY_MATERIAL.lastIndex = from;
    // The END belongs to the BEGIN nearest to it: a header named before the block is still a mention.
    if (!KEY_MATERIAL.test(text) && !(end && end.index - from <= KEY_REACH && before(nextRun(from), end) && !before(nextBegin(from), end))) continue;
    out += text.slice(at, begin.index) + MASK;
    if (!end) return out;
    at = from = end.index + end[0].length;
  }
  return at ? out + text.slice(at) : text;
}

// Tokens recognisable by their own shape. A token starts where no letter or digit stands before it —
// not at a word boundary: "_" is a word character, and a name glues a token on with it (mcp__srv__ghp_…).
const TOKENS = [
  /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{16,}/g,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9])[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/g,           // Stripe secret and restricted keys
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{30,}/g,
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{30,}/g,
  /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*/g,   // GitLab
  /(?<![A-Za-z0-9])glptt-[A-Za-z0-9_-]{20,}/g,                        // GitLab pipeline trigger
  /(?<![A-Za-z0-9])whsec_[A-Za-z0-9+/]{20,}={0,2}/g,                  // webhook signing secret (Stripe, Svix)
  /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36,}/g,
  /(?<![A-Za-z0-9])hf_[A-Za-z0-9]{30,}/g,                             // Hugging Face
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{35,}/g,                          // Google API key
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])Bearer\s+[A-Za-z0-9._~+/-]{19,}[A-Za-z0-9_~+/-]=*/g,   // ends on a token character: the full stop after it is the sentence's
];

// Secrets recognisable by where they sit. Each keeps what is around the secret, so the text still reads.
// They start as the tokens do: after anything but a letter or a digit.
const SLACK_WEBHOOK = /(?<![A-Za-z0-9])(hooks\.slack\.com\/services\/)[A-Za-z0-9_/-]+/g;
const BASIC_AUTH = /(?<![A-Za-z0-9])(Authorization\\*["']?\s*[:=]\s*\\*["']?Basic\s+)([A-Za-z0-9+/_-]{6,}={0,2})/gi;
// scheme://user:password@host — the password runs to the last @ before the path.
const URL_PASSWORD = /(?<![A-Za-z0-9])([a-z][a-z0-9+.-]{1,30}:\/\/[^\s:@/?#"']{0,256}:)([^\s/?#"']{1,512})(?=@)/gi;
// A .netrc entry written on one line: machine <host>, then login, account or port, then password
// <password>. The host has a dot in it, or a login follows it: "machine learning password strength" is prose.
const NETRC = /(\bmachine[ \t]+(?:[^\s.]*\.\S*|\S+(?=[ \t]+(?:login|account|port)[ \t]))(?:[ \t]+(?:login|account|port)[ \t]+\S+)*[ \t]+password[ \t]+["']?)([^\s"'`]+)/g;

// ── flags that only mean a credential next to a certain command ─────────────────────────────────
// curl -u user:password, --user user:password, quoted or not, with or without the space, the u
// alone or last of a bundle of curl's switches that take no argument (-sSu; in docker's -itu the t
// would take the u). Other tools use the same flags for other things (docker --user
// www-data:www-data, sudo -u, git push -u), so a line is read this way only when it also speaks HTTP.
// httpie writes the same pair after -a or --auth — read only where httpie is the command.
const HTTP_LINE = /\b(?:curl|wget|https?|httpie)\b|:\/\//i;
const USER_PASSWORD = `(?:(["'])([^\\s:"'/][^:"'\\n]{0,255}:)([^"'\\n]{1,512})(\\2|$)|([^\\s:"'/]{1,256}:)([^\\s"']{1,512}))`;
const USER_FLAG = new RegExp(`((?:^|[\\s"'\`(])(?:--user(?:[ \\t]+|=)|-[0-9#aBfgGiIjJklLMnNOpqRsSvVZ]*u[ \\t]*))${USER_PASSWORD}`, 'gm');
const HTTPIE_LINE = /(?:^|[\s;&|(`"'])(?:https?|httpie)[ \t]/;
const AUTH_FLAG = new RegExp(`((?:^|[\\s"'\`(])(?:--auth(?:[ \\t]+|=)|-a[ \\t]*))${USER_PASSWORD}`, 'gm');
const NOT_A_PASSWORD = /^(?:\d+|\/\/.*)$/;            // a uid:gid pair; the rest of a URL
// mysql -pSECRET: the password sits against the flag (-p followed by a space asks for it instead).
// Other commands write other things that way (cp -pR, ssh -p2222, mkdir -p/tmp/x), so the flag is a
// password only among the arguments of the mysql command itself: after its name, before the next
// && || ; or | — not anywhere on a line that also mentions mysql.
const MYSQL_LINE = /\b(?:mysql(?:dump|admin|import|check|sh)?|mariadb(?:-dump|-admin|-import|-check)?)\b/;
// One walk along the line: (1) what ends a simple command, (2) the name of a mysql command, or -p:
// (3) the flag, then (4) a quote, (5) what it holds and (6) its end — or (7) a bare word.
const MYSQL_ARGV = new RegExp(`(&&|\\|\\|?|;)|(${MYSQL_LINE.source})|((?:^|[\\s"'\`(])-p)(?:(["'])([^"'\\n]{1,512})(\\4|$)|([^\\s"';|&]{1,512}))`, 'gm');
// Between the words of these commands: blanks, or a backslash that goes on in the next line.
const GAP = '(?:[ \\t]|\\\\\\r?\\n)+';
// sshpass -p <password> among its own options, before the command it runs (whose -p is that
// command's: ssh -p 2222); and the -p of docker login, wherever it stands among the login's words.
// sshpass -f and -e, and docker login --password-stdin, hold none.
const LOGIN_PASSWORD = new RegExp(`(\\b(?:sshpass(?:${GAP}-[^\\sp]\\S*)*|docker${GAP}login(?:${GAP}[^\\s;&|]{1,512}){0,16}?)${GAP}-p[ \\t]*)(?:(["'])([^"'\\n]{1,512})(\\2|$)|([^\\s"'\`;|&]{1,512}))`, 'g');
// vault login <token>: the first word after the command's flags. A word without a digit or a dot is
// prose ("after vault login succeeds"); the other auth methods take key=value pairs, read as keys.
const VAULT_LOGIN = new RegExp(`(\\bvault${GAP}login(?:${GAP}-\\S*)*${GAP}["']?)([^\\s"'\`=-][^\\s"'\`=]*)(?=["'\`\\s]|$)`, 'g');
// aws configure set <name> <value>: the value, when the name is that of a secret key or a token.
const AWS_SET = new RegExp(`(\\baws${GAP}configure${GAP}set${GAP}([\\w.-]+)${GAP}["']?)([^\\s"'\`;&|]+)`, 'g');
const FLAG_HINT = /-[A-Za-z]*[uap]|\b(?:vault|aws)\b/;

/** Masks `secret` unless it is a placeholder; `lead` and `tail` are kept. */
const masked = (whole, lead, secret, tail = '') => (isPlaceholder(secret) ? whole : `${lead}${MASK}${tail}`);
/** The same for a secret that is the end of an unquoted word: the punctuation after it is not part of it. */
const maskedWord = (whole, lead, word) => {
  const secret = withoutTrailingPunctuation(word);
  return secret ? masked(whole, lead, secret, word.slice(secret.length)) : whole;
};
/** user:password after a flag (USER_PASSWORD), quoted or not. */
const maskedPair = (whole, lead, quote, quotedUser, quotedSecret, close, user, word) => {
  if (quote) return masked(whole, `${lead}${quote}${quotedUser}`, quotedSecret, close);
  return NOT_A_PASSWORD.test(word) ? whole : maskedWord(whole, `${lead}${user}`, word);
};

function maskCommandFlags(line) {
  let out = line;
  if (HTTP_LINE.test(out)) out = out.replace(USER_FLAG, maskedPair);
  if (HTTPIE_LINE.test(out)) out = out.replace(AUTH_FLAG, maskedPair);
  out = out.replace(LOGIN_PASSWORD, (whole, lead, quote, quotedSecret, close, word) => (quote ? masked(whole, `${lead}${quote}`, quotedSecret, close) : maskedWord(whole, lead, word)));
  out = out.replace(VAULT_LOGIN, (whole, lead, word) => {
    const token = withoutTrailingPunctuation(word);
    return token.length >= MIN_SECRET && /[\d.]/.test(token) ? masked(whole, lead, token, word.slice(token.length)) : whole;
  });
  out = out.replace(AWS_SET, (whole, lead, name, word) => (/secret|token/i.test(name) ? maskedWord(whole, lead, word) : whole));
  if (MYSQL_LINE.test(out)) {
    let mysql = false;        // the simple command being read has named a mysql command
    out = out.replace(MYSQL_ARGV, (whole, separator, command, lead, quote, quotedSecret, close, word) => {
      if (separator || command) { mysql = !separator; return whole; }
      if (!mysql) return whole;
      return quote ? masked(whole, `${lead}${quote}`, quotedSecret, close) : maskedWord(whole, lead, word);
    });
  }
  return out;
}

/**
 * Runs `fn` over every logical line — a line that ends in a backslash goes on in the next one, the
 * way a long command is written — and puts the text back together.
 */
function perLine(text, fn) {
  let out = '';
  let start = 0;
  for (let from = 0; ;) {
    const nl = text.indexOf('\n', from);
    if (nl === -1) break;
    from = nl + 1;
    if (text[nl - 1] === '\\' || (text[nl - 1] === '\r' && text[nl - 2] === '\\')) continue;
    out += `${fn(text.slice(start, nl))}\n`;
    start = from;
  }
  return out + fn(text.slice(start));
}

// ── a value under a key that names a credential ─────────────────────────────────────────────────
// The key is one whole run of word characters and dashes that holds one of these words. The
// lookahead takes the run in one step from where it starts, so the engine never tries it again
// from every position inside it.
const CREDENTIAL = 'api[_-]?key|secret|token|password|passwd|credential|mysql_pwd';
const KEY = new RegExp(`(?<![\\w-])(?=((?:[\\w-]*?(?:${CREDENTIAL}))[\\w-]*))\\1`, 'gi');
const COUNTER_KEY = /tokens$/i;                       // max_tokens, input_tokens: how many, not which
// key = value, key: value, "key": "value" — also with the quotes escaped, as in JSON inside a string.
// Only spaces around the separator: a key followed by a line break has its value somewhere else —
// unless nothing follows a colon and the next line is further in (YAML's `key:` over its value):
// then the first word there, quoted or not, is read as the value, unless that word is a key or an
// assignment itself, or that line starts with a credential pair or flag of its own (`password = …`,
// `--token …`), which its own rule reads. Only a key that is the first word of its own line is written that way —
// after indentation, list dashes, a quote, and the path of a dotted or pathed name it ends
// (spring.datasource.password:). `if token:` is a line of code, and so is the one under it.
const SEPARATOR = /\\*["']?[ \t]*(:=|=>|[:=])[ \t]*(\\*)(["']?)/y;
const NEXT_LINE = /\r?\n[ \t]+(["']?)/y;
const FIRST_WORD = /(?<=^[ \t]*(?:-[ \t]+)*["']?[\w./-]*)/my;
// ${NAME-default}: a parameter's name holds no dash. When a key right after "${" is such a name and
// a dash, and the braces close on the line, the dash opens the default, as ":-" does. (The empty
// groups stand for the separator's escapes and quote.)
const PARAM_NAME = /^\w+(?=-)/;
const CREDENTIAL_NAME = new RegExp(CREDENTIAL, 'i');
const DEFAULT_DASH = /(-)()()/y;
const ASSIGNMENT = /^[\w.-]+=[^=]/;
const KEY_HERE = new RegExp(KEY.source, 'iy');

/** Does a credential pair (a key and a separator) or a credential flag start at `from`? */
function pairAt(text, from) {
  KEY_HERE.lastIndex = from;
  const key = KEY_HERE.exec(text)?.[1];
  if (!key || COUNTER_KEY.test(key)) return false;
  SEPARATOR.lastIndex = from + key.length;
  return VALUE_FLAG.test(key) || SEPARATOR.test(text);
}
// Code that produces a value is not one: a call or an index, on a name or on a member chain —
// getToken(), c.Query("token"), os.environ["TOKEN"], cfg->token(), Config::get("token"). A chain
// that is neither called nor indexed (options.token) cannot be told from a token written with dots
// (SG.xxxx.yyyy), so that stays a value. And a secret may hold brackets (Passw0rd(2024),
// Summer[2024]!), so a value is code only when it reads as code from its name to its end: see codeChain.
const NAME = /[A-Za-z_]\w*/y;
const MEMBER = /(?:\.|->|::)[A-Za-z_]\w*/y;
const ARGUMENT = /["'A-Za-z_$]/;                      // how what a call or an index holds begins: a string, a name — not a number
const AFTER_CODE = /[\s;,)]/;
// --key value: a flag takes the next word. (The two empty groups stand for the separator's sign and escapes.)
// Only a flag named for the credential itself: what follows --password-file, --secret-id or
// --password-stdin is a path, a name, or the next argument.
const FLAG_GAP = /[ \t]+()()(["']?)/y;
const VALUE_FLAG = /^-.*(?:api[_-]?key|secret|token|password|passwd|credentials?)$/i;
const BARE_VALUE = /[^\s"'`]*/y;
/** Words that stand where a value would be without being one: literals, and the type names of typed code. */
const NOT_A_VALUE = /^(?:true|false|null|nil|none|undefined|string|number|boolean)$/i;
/** A number as JSON writes it. Longer runs of digits are identifiers, and those can be secrets. */
const JSON_NUMBER = /^-?\d{1,15}(?:\.\d{1,15})?(?:e[+-]?\d{1,3})?$/i;
/** What prose puts after a flag when it talks about the flag itself ("pass the --token flag"). */
const FLAG_NOUN = /^(?:flags?|options?|arguments?|parameters?|switch|values?|settings?|variables?)$/i;
const CLOSERS = [[')', '('], [']', '['], ['}', '{'], ['>', '<']];

const count = (text, ch) => { let n = 0; for (let i = text.indexOf(ch); i !== -1; i = text.indexOf(ch, i + 1)) n += 1; return n; };

/** An unquoted value without the punctuation that follows it in a sentence or a call: , ; . and brackets opened before it. */
function withoutTrailingPunctuation(run) {
  const spare = Object.fromEntries(CLOSERS.map(([close, open]) => [close, count(run, close) - count(run, open)]));
  let end = run.length;
  for (; end > 0; end -= 1) {
    const ch = run[end - 1];
    if (ch === ',' || ch === ';' || ch === '.') continue;
    if (!(spare[ch] > 0)) break;
    spare[ch] -= 1;
  }
  return run.slice(0, end);
}

/** A command substitution standing where the value would be: $( … ) closed on the same line, not far away. */
function isSubstitution(text, from) {
  if (!text.startsWith('$(', from)) return false;
  const limit = Math.min(text.length, from + 300);
  for (let i = from + 1, depth = 0; i < limit && text[i] !== '\n'; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') { depth -= 1; if (depth === 0) return true; }
  }
  return false;
}

/** Where the (, [ or { at `from` is closed: on the same line and not far away, as for a substitution. -1 when it is not. */
function closing(text, from) {
  const open = text[from];
  const close = open === '(' ? ')' : open === '[' ? ']' : '}';
  const limit = Math.min(text.length, from + 300);
  for (let i = from, depth = 0; i < limit && text[i] !== '\n'; i += 1) {
    if (text[i] === open) depth += 1;
    else if (text[i] === close) { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

/**
 * Where the name or member chain at `from` ends, when the value there is code; 0 when it is not.
 * Code is such a chain, then a call or an index that is closed and holds nothing or something that
 * begins like an argument, then only more members, calls and indexes — up to the end of the line,
 * a space, or ; , ). Each bracket is followed once, so a chain is walked once however long it is.
 */
function codeChain(text, from) {
  NAME.lastIndex = from;
  if (!NAME.test(text)) return 0;
  let chain = 0;            // where the first bracket opens
  let i = NAME.lastIndex;
  for (;;) {
    if (text[i] === '(' || text[i] === '[') {
      const close = closing(text, i);
      if (close === -1 || (close > i + 1 && !ARGUMENT.test(text[i + 1]))) return 0;
      chain ||= i;
      i = close + 1;
      continue;
    }
    MEMBER.lastIndex = i;
    if (!MEMBER.test(text)) break;
    i = MEMBER.lastIndex;
  }
  return chain && (i === text.length || AFTER_CODE.test(text[i])) ? chain : 0;
}

/**
 * Where a quoted value stops: before its closing quote, or at the end of the line when the text
 * was cut off before one. `depth` is how many backslashes escaped the opening quote (JSON inside a
 * string): a quote written with more than that belongs to the value, unless the extra ones pair up
 * into backslashes of its own.
 */
function quotedEnd(text, from, quote, depth) {
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n') return i;
    if (ch !== quote) continue;
    let slashes = 0;
    while (i - slashes > from && text[i - slashes - 1] === '\\') slashes += 1;
    const extra = slashes - depth;
    if (extra <= 0) return i - slashes;
    if (extra % (depth + 1) === 0 && (extra / (depth + 1)) % 2 === 0) return i - depth;
  }
  return text.length;
}

const MAX_QUOTE_DEPTH = 8;
const CONTRACTION = /(?:[tsmd]|re|ll|ve)(?!\w)/y;       // don't, it's, I'm, we'd, you're, we'll, I've
/**
 * An apostrophe in a word of prose opens no string: don't, it's, I've, the users' tokens. A quote
 * right after a single letter does: -p'…', f'…'.
 */
function isApostrophe(text, i) {
  const before = text.slice(Math.max(0, i - 3), i);
  if (!/[A-Za-z]{2}$|(?<![A-Za-z])I$/.test(before)) return false;
  CONTRACTION.lastIndex = i + 1;
  return CONTRACTION.test(text) || (/[A-Za-z]{2}s$/.test(before) && !/\w/.test(text[i + 1] ?? ''));
}

/**
 * Follows the quoted strings of each line, to tell a quote that opens a value from the one that
 * closes the string a key sits in. Strings nest by the other quote ('a "b" c') and by escaping
 * ("a \"b\" c"): a quote closes the string that the same character, written with as many
 * backslashes, opened — and with it whatever was opened inside. Questions come in text order, so
 * the text is walked once however many are asked.
 * @returns {(pos:number, quote:string, depth:number)=>boolean} whether the quote at `pos` closes a string
 */
function quoteTracker(text) {
  const open = [];          // the strings open at the cursor, outermost first: [quote character, backslashes before it]
  let cursor = 0;
  let slashes = 0;          // backslashes directly before the cursor
  // At most one string per quote character and depth is open at a time, so this list stays short.
  const opened = (quote, depth) => open.findIndex(([q, d]) => q === quote && d === depth);
  return (pos, quote, depth) => {
    for (; cursor < pos; cursor += 1) {
      const ch = text[cursor];
      if (ch === '\\') { slashes += 1; continue; }
      if (ch === '\n') open.length = 0;
      else if ((ch === '"' || ch === "'") && slashes < MAX_QUOTE_DEPTH) {
        const at = opened(ch, slashes);
        if (at !== -1) open.length = at;
        else if (!(ch === "'" && slashes === 0 && isApostrophe(text, cursor))) open.push([ch, slashes]);
      }
      slashes = 0;
    }
    return cursor === pos && opened(quote, depth) !== -1;
  };
}

/** The quoted value that opens at `from`, when it is long enough to be one. `depth`: see quotedEnd. */
function quoted(text, from, quote, depth) {
  // The strings of a line do not always pair up (one opened on the line before, an inch mark):
  // a quote with a space after it opens no value, whatever was counted before it.
  if (text[from] === ' ' || text[from] === '\t') return null;
  const to = quotedEnd(text, from, quote, depth);
  const value = text.slice(from, to);
  return value.length >= MIN_SECRET ? { from, to, standIn: isPlaceholder(value) } : null;
}

/**
 * The value that follows the key ending at `at`, when the text holds one.
 * @param {(pos:number, quote:string, depth:number)=>boolean} closes see quoteTracker
 * @param {boolean} inner the key stands inside a stand-in that is being read
 * @returns {{from:number, to:number, standIn?:boolean}|null} standIn: a placeholder, or the names code starts with — left as it is
 */
function valueAfter(text, key, at, closes, inner) {
  const start = at - key.length;
  const name = text.startsWith('${', start - 2) ? PARAM_NAME.exec(key)?.[0] : undefined;
  const brace = name && CREDENTIAL_NAME.test(name) && !COUNTER_KEY.test(name) ? closing(text, start - 1) : -1;
  let sep;
  if (brace !== -1) { DEFAULT_DASH.lastIndex = at = start + name.length; sep = DEFAULT_DASH.exec(text); }
  else { SEPARATOR.lastIndex = at; sep = SEPARATOR.exec(text); }
  const flag = !sep;
  if (flag) {
    if (!VALUE_FLAG.test(key)) return null;
    FLAG_GAP.lastIndex = at;
    sep = FLAG_GAP.exec(text);
    if (!sep) return null;
  }
  const [, sign, escapes, quote] = sep;
  let from = at + sep[0].length;
  if (quote && closes(from - 1, quote, escapes.length)) {
    // `grep "token:" notes.md`: this quote ends the string the key sits in. The key has no value
    // there, and reading on to the next quote would swallow the rest of the line. All that is
    // still read is what was read before values could hold spaces: one word that runs up to the
    // same quote — `password="…"` written inside a sentence that is itself in quotes.
    BARE_VALUE.lastIndex = from;
    const word = BARE_VALUE.exec(text)[0];
    if (word.length < MIN_SECRET || text[from + word.length] !== quote) return null;
    let length = word.length;
    while (length > 0 && word[length - 1] === '\\') length -= 1;      // the backslashes of an escaped closing quote
    return length ? { from, to: from + length, standIn: isPlaceholder(word.slice(0, length)) } : null;
  }
  if (quote) return quoted(text, from, quote, escapes.length);
  // `token => token.id` is a function, not a pair; only a quoted value makes "=>" an assignment.
  if (sign === '=>' || isSubstitution(text, from)) return null;
  // ${NAME:-default}: inside a stand-in the dash is the expansion's, and the default starts after it.
  if (inner && sign === ':' && text[from] === '-') from += 1;
  let below = false;
  if (sign === ':') {
    NEXT_LINE.lastIndex = from;
    const gap = NEXT_LINE.exec(text);
    FIRST_WORD.lastIndex = at - key.length;
    if (gap && FIRST_WORD.test(text)) {
      below = true;
      from += gap[0].length;
      if (gap[1]) {
        // A quoted word with a separator after it is that line's own key, as a bare one is below.
        const value = quoted(text, from, gap[1], 0);
        SEPARATOR.lastIndex = value ? value.to : from;
        return value && !SEPARATOR.test(text) ? value : null;
      }
    }
  }
  // A flag's value is a word of argv, never an expression.
  if (!key.startsWith('-')) {
    // The names of the chain are no keys of their own (Secret::new(value)); what its brackets hold is read on.
    const chain = codeChain(text, from);
    if (chain) return { from, to: chain, standIn: true };
  }
  BARE_VALUE.lastIndex = from;
  // ${NAME-default}: the default is all the braces hold after the dash, spaces and quotes as well.
  const run = brace === -1 ? BARE_VALUE.exec(text)[0] : text.slice(from, brace);
  if (below && (run.endsWith(':') || ASSIGNMENT.test(run) || pairAt(text, from))) return null;
  if (flag && run.startsWith('-')) return null;
  const whole = isPlaceholder(run);
  const value = whole ? run : withoutTrailingPunctuation(run);
  const to = from + value.length;
  if (whole || isPlaceholder(value)) return { from, to, standIn: true };
  if (value.length < MIN_SECRET || NOT_A_VALUE.test(value)) return null;
  // After a colon a bare number is data (a count, a limit); after "=" it may as well be a PIN.
  if (flag ? FLAG_NOUN.test(value) : sign === ':' && JSON_NUMBER.test(value)) return null;
  return { from, to };
}

function maskKeyedValues(text) {
  let out = '';
  let at = 0;
  const reading = [];       // where the stand-ins that are being read end, outermost first
  const closes = quoteTracker(text);
  KEY.lastIndex = 0;
  for (let m = KEY.exec(text); m; m = KEY.exec(text)) {
    if (COUNTER_KEY.test(m[1])) continue;
    while (reading.length && reading.at(-1) <= m.index) reading.pop();
    const value = valueAfter(text, m[1], KEY.lastIndex, closes, reading.length > 0);
    if (!value) continue;
    // A stand-in is left as it is, but what $(…), ${…} and {{…}} hold is read like the text around
    // them: a command substitution may carry a pair of its own ("$(curl -d password=… )"), an
    // expansion a literal default (${DB_PASSWORD:-…}). Only so deep: past that a stand-in is passed
    // over whole, or ${TOKEN:-${TOKEN:-…}} would be walked again from every key it holds.
    HOLDER.lastIndex = value.from;
    if (value.standIn && reading.length < MAX_STAND_IN_DEPTH && HOLDER.test(text)) { reading.push(value.to); continue; }
    // Nothing inside any other value is read as another key and value.
    KEY.lastIndex = value.to;
    if (value.standIn) continue;
    out += text.slice(at, value.from) + MASK;
    at = value.to;
  }
  return at ? out + text.slice(at) : text;
}

const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;   // starts where the name starts, never mid-run

/** @param {string} text @param {{emails?:boolean}} [opts] */
export function redact(text, opts = {}) {
  if (typeof text !== 'string' || text === '') return text;
  let out = maskKeyBlocks(text);
  for (const re of TOKENS) out = out.replace(re, MASK);
  out = out.replace(SLACK_WEBHOOK, `$1${MASK}`);
  out = out.replace(BASIC_AUTH, (whole, lead, secret) => masked(whole, lead, secret));
  out = out.replace(URL_PASSWORD, (whole, lead, secret) => masked(whole, lead, secret));
  out = out.replace(NETRC, maskedWord);
  if (FLAG_HINT.test(out)) out = perLine(out, maskCommandFlags);
  out = maskKeyedValues(out);
  if (opts.emails) out = out.replace(EMAIL, '‹email›');
  return out;
}

/**
 * A key no rule can change: a short run of word characters and dashes. Every key rule needs a separator
 * or a blank after the key, and the shortest token this side of a blank is 15 characters (xoxb-…).
 */
const PLAIN_KEY = /^[\w-]{0,14}$/;

/**
 * Applies `redact` to every string inside a JSON-like value — to the keys of its objects as well: a
 * tally of tool names, a map of ids, is keyed by what it counts, and a key is masked as the same text
 * would be as a value. Keys repeat (every record has an "id"), so each is masked once per call.
 */
export function redactDeep(value, opts = {}) {
  if (typeof value === 'string') return redact(value, opts);
  if (value === null || typeof value !== 'object') return value;
  const keys = new Map();
  const key = (k) => {
    if (PLAIN_KEY.test(k)) return k;
    let out = keys.get(k);
    if (out === undefined) { out = redact(k, opts); keys.set(k, out); }
    return out;
  };
  const walk = (v) => {
    if (typeof v === 'string') return redact(v, opts);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [key(k), walk(x)]));
    return v;
  };
  return walk(value);
}

// ── ids, statuses and model ids in a masked export ──────────────────────────────────────────────
// The model reads by these: a tool call finds its result by its id, a task its update, an agent its
// notice, and the context gauge reads the model id. Masked where it stands, two values that differ only
// inside a secret become one, and the export reads another session; cut before it is masked, a value
// shows the head of a secret. So one that could show a piece of a secret is replaced whole, by a stand-in
// made from all of it.

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const rotr = (x, n) => (x >>> n) | (x << (32 - n));

/**
 * SHA-256 of a text's UTF-16 code units, little-endian, in hex — written out here, so that the core
 * takes nothing from the platform. Code units, not UTF-8: a lone surrogate is a character of its own
 * here, where UTF-8 would turn every one of them into the same replacement character.
 */
export function sha256(text) {
  const n = text.length * 2;
  const words = new Uint32Array((((n + 8) >> 6) + 1) * 16);
  for (let i = 0; i < n; i += 1) {
    const unit = text.charCodeAt(i >> 1);
    words[i >> 2] |= ((i & 1) ? unit >>> 8 : unit & 0xff) << (24 - (i & 3) * 8);
  }
  words[n >> 2] |= 0x80 << (24 - (n & 3) * 8);
  words[words.length - 2] = Math.floor(n / 0x20000000);
  words[words.length - 1] = (n * 8) >>> 0;
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let at = 0; at < words.length; at += 16) {
    for (let t = 0; t < 16; t += 1) w[t] = words[at + t];
    for (let t = 16; t < 64; t += 1) {
      const x = w[t - 15];
      const y = w[t - 2];
      w[t] = w[t - 16] + (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) + w[t - 7] + (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10));
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let t = 0; t < 64; t += 1) {
      const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += k;
  }
  return [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
}

/** The stand-in for a value: the mask, then 128 bits of the value's digest — the same value, the same stand-in. */
export const sealOf = (text) => `${MASK}#${sha256(text).slice(0, 32)}`;

/**
 * An id, a status or a model id as a masked export keeps it. `text` is the value as the unmasked model
 * keeps it — cut where it cuts. It stays as it is unless it could show a piece of a secret: `mask`
 * recognises something in it, it holds the mask, or it was cut (it ends in "…": what was cut off decides
 * whether its last characters begin a secret, and what is left no longer says). Then it is sealOf(text).
 * Both the choice and the stand-in depend on the kept text alone, so two values are equal masked exactly
 * when they are equal unmasked: every match of a call to its result, of a task to its update, of an
 * agent to its notice reads the same. A value that holds the mask is never kept as written, so none can
 * pose as the stand-in of another. Without a mask (the live tower) nothing changes.
 * @param {string} text @param {((value:any)=>any)|null} mask
 */
export function sealed(text, mask) {
  if (!mask || typeof text !== 'string' || text === '') return text;
  return text.endsWith('…') || text.includes(MASK) || recognises(mask, text) ? sealOf(text) : text;
}

// The same ids come back again and again — a call's id in its result, the model id in every reply — so what a mask
// makes of each is asked once. Kept per mask, and gone with it.
const ASKED = new WeakMap();
function recognises(mask, text) {
  let asked = ASKED.get(mask);
  if (!asked) { asked = new Map(); ASKED.set(mask, asked); }
  let found = asked.get(text);
  if (found === undefined) { found = mask(text) !== text; asked.set(text, found); }
  return found;
}

/** sealed() of a text cut to `max`, as the model cuts it. */
export const keptId = (text, max, mask) => sealed(clip(text, max), mask);
