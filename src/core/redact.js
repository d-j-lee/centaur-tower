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
 * Private-key blocks, opening line to closing line. A block with no closing line was cut off inside
 * the key (command bodies are clipped before they get here): the rest of the text is key.
 * @returns {Array<[number, number]>} see spansOf
 */
function keyBlocks(text) {
  const found = [];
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
    if (!end) { found.push([begin.index, text.length]); break; }
    from = end.index + end[0].length;
    found.push([begin.index, from]);
  }
  return found;
}

/**
 * The parts of `text` a rule masks: for each match of `re`, what `pick` takes of it (the whole match unless
 * told otherwise; nothing when it returns null) — as [from, to) pairs, in text order and apart.
 * @param {RegExp} re a global pattern @param {string} text @param {(m:RegExpMatchArray)=>([number, number]|null)} [pick]
 * @returns {Array<[number, number]>}
 */
function spansOf(re, text, pick = (m) => [m.index, m.index + m[0].length]) {
  const found = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === '') re.lastIndex += 1;       // as replace() does: an empty match moves on
    const span = pick(m);
    if (span) found.push(span);
  }
  return found;
}
/** Where `secret` stands when it starts `lead` characters into the match `m`: nothing when it is a placeholder. */
const secretAt = (m, lead, secret) => (isPlaceholder(secret) ? null : [m.index + lead, m.index + lead + secret.length]);
/** The same for a secret that is the end of an unquoted word: the punctuation after it is not part of it. */
const wordAt = (m, lead, word) => {
  const secret = withoutTrailingPunctuation(word);
  return secret ? secretAt(m, lead, secret) : null;
};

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
  // A JWT. A run that begins like one is taken whole, and is one when the two other parts follow it: looked for from
  // every eyJ in it, a run of them would take time with the square of its length.
  /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})?/g,
  /(?<![A-Za-z0-9])Bearer\s+[A-Za-z0-9._~+/-]{19,}[A-Za-z0-9_~+/-]=*/g,   // ends on a token character: the full stop after it is the sentence's
];

// More tokens whose head says what they are: [head, what follows it]. A head alone, or with less after it than a token
// has, is a mention of one ("starts with gsk_") or a name (pypi-publish, r8_mapping), so what follows is as long as the
// issuer or the public rule sets say, or a little less, and holds a dash or "_" only where the token does.
const HEADED = [
  [String.raw`ya29\.(?:[A-Za-z0-9_-]{1,4}\.)?`, String.raw`[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)*`],     // Google access token; a service account's: ya29.c.…
  ['GOCSPX-', '[A-Za-z0-9_-]{20,}'],                                  // Google OAuth client secret
  ['pypi-', 'AgE[A-Za-z0-9_-]{50,}'],                                 // PyPI and TestPyPI: AgE is how the macaroon in it begins
  ['gsk_', '[A-Za-z0-9]{40,}'],                                       // Groq
  ['xai-', '[A-Za-z0-9_]{60,}'],
  ['pplx-', '[A-Za-z0-9]{40,}'],                                      // Perplexity
  ['r8_', '[A-Za-z0-9]{37}(?![A-Za-z0-9])'],                          // Replicate; exactly so many: r8_ and a hash is a name
  ['dckr_[po]at_', '[A-Za-z0-9_-]{27,}'],                             // Docker
  [String.raw`hv[sbr]\.`, '[A-Za-z0-9_-]{24,}'],                      // Vault: service, batch, recovery
  ['ntn_', '[A-Za-z0-9]{40,}'],                                       // Notion
  ['figd_', '[A-Za-z0-9_-]{36,}'],                                    // Figma
  ['sntry[su]_', '[A-Za-z0-9+/=_-]{40,}'],                            // Sentry
  ['lin_api_', '[A-Za-z0-9]{40,}'],                                   // Linear
  ['shp(?:at|ca|pa|ss)_', '[A-Fa-f0-9]{32,}'],                        // Shopify
  ['sq0(?:atp|csp)-', '[A-Za-z0-9_-]{22,}'],                          // Square; sq0idp- is an application's id
  ['glsa_', '[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}'],                        // Grafana service account
  ['sbp_', '[a-z0-9]{40,}'],                                          // Supabase
  ['vc[piark]_', '[A-Za-z0-9_-]{56}(?![A-Za-z0-9_-])'],               // Vercel; exactly so many: vcr_ begins names of recorded tests
  [String.raw`dp\.(?:pt|ct|st|sa|scim|audit)\.(?:[a-z0-9_-]{2,35}\.)?`, '[A-Za-z0-9]{40,}'],                  // Doppler; a service token names its config
  ['NRAK-', '[A-Z0-9]{27,}'],                                         // New Relic
  ['AGE-SECRET-KEY-(?:PQ-)?', '1[A-Z0-9]{58,}'],
  ['xapp-', String.raw`\d-[A-Za-z0-9]+-\d+-[A-Za-z0-9]{20,}`],        // Slack app-level token
  [String.raw`SG\.`, String.raw`[A-Za-z0-9_-]{20,24}\.[A-Za-z0-9_-]{39,50}(?![A-Za-z0-9_-])`],                // SendGrid
];
// The same with no "_", "-" or "." at the end of the head.
const HEADED_BARE = [
  ['1//0', '[A-Za-z0-9_-]{40,}'],                                     // Google refresh token
  ['dapi', String.raw`[a-f0-9]{32}(?:-\d+)?(?![A-Za-z0-9])`],         // Databricks
  ['ATATT3', '[A-Za-z0-9_=-]{60,}'],                                  // Atlassian
  ['ASIA', '(?!PACIFIC)[0-9A-Z]{16}(?![A-Za-z0-9])'],                 // AWS temporary key id; ASIAPACIFICSOUTHEAST is as long
];
// Telegram's is <bot id>:AA…, and its API is called at /bot<token>/.
const TELEGRAM = String.raw`(?<=(?<![A-Za-z0-9])(?:bot)?)\d{6,16}:AA[A-Za-z0-9_-]{32,33}(?![A-Za-z0-9_-])`;
const heads = (rows) => rows.map(([head]) => head).join('|');
const HEADED_TOKEN = new RegExp(`(?<![A-Za-z0-9])(?:${[...HEADED, ...HEADED_BARE].map(([head, tail]) => head + tail).join('|')})|${TELEGRAM}`, 'g');
// Tried at every character, so many heads cost as much as a quarter of all the other rules. Whether one of them stands
// in the text at all, with a long run after it, is asked first: a text without one is not read.
const HEAD_HINT = new RegExp(`[_.-](?=[A-Za-z0-9+/=_-]{16})(?<=${heads(HEADED)})|(?:${heads(HEADED_BARE)}|:AA)(?=[A-Za-z0-9=_-]{16})`);

// Secrets recognisable by where they sit. Each keeps what is around the secret, so the text still reads.
// They start as the tokens do: after anything but a letter or a digit.
const SLACK_WEBHOOK = /(?<![A-Za-z0-9])(hooks\.slack\.com\/services\/)[A-Za-z0-9_/-]+/g;
const BASIC_AUTH = /(?<![A-Za-z0-9])(Authorization\\*["']?\s*[:=]\s*\\*["']?Basic\s+)([A-Za-z0-9+/_-]{6,}={0,2})/gi;
// scheme://user:password@host — the password runs to the last @ before the path. The match starts at "://" and looks back
// for the scheme: started at every letter that could begin one, this rule took a quarter of the time of all of them.
const URL_PASSWORD = /(:\/\/(?<=(?<![A-Za-z0-9])[a-z][a-z0-9+.-]{1,30}:\/\/)[^\s:@/?#"']{0,256}:)([^\s/?#"']{1,512})(?=@)/gi;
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
// A quote glued to a flag closes a string that only names the command ("… sqlcmd -P" && …) when a blank, closing
// punctuation, an operator or nothing comes after it, the end of a sentence and the quotes around it aside.
const noClosingQuote = (after) => `(?!\\\\*["'](?:[.!?]|\\\\*["'\`])*(?:${after}))`;
// The quote before a password, or the same as the text of a string writes it: \" in JSON, with more backslashes when that
// string stands in another. Such a one is none when it closes a mention of the flag; a line of that text ends in an escape.
const QUOTE = `["']`;
const ANY_QUOTE = `${QUOTE}|(?:(?<=[ \\t])|${noClosingQuote('[\\s,;:)\\]}&|<>]|\\\\+[nrt]|$')})\\\\+["']`;
// mysql -pSECRET: the password sits against the flag (-p followed by a space asks for it instead).
// Other commands write other things that way (cp -pR, ssh -p2222, mkdir -p/tmp/x), so the flag is a
// password only among the arguments of the mysql command itself: after its name, before the next
// && || ; or | — not anywhere on a line that also mentions mysql.
const MYSQL_LINE = /\b(?:mysql(?:dump|admin|import|check|sh)?|mariadb(?:-dump|-admin|-import|-check)?)\b/;
// One walk along the line: (1) what ends a simple command, (2) the name of a mysql command, or -p:
// (3) the flag, then (4) a quote, (5) what it holds and (6) its end — or (7) a bare word.
const mysqlArgv = (quote) => new RegExp(`(&&|\\|\\|?|;)|(${MYSQL_LINE.source})|((?:^|[\\s"'\`(])-p)(?:(${quote})([^"'\\n]{1,512})(\\4|$)|([^\\s"';|&]{1,512}))`, 'gm');
// Between the words of these commands: blanks, or a backslash that goes on in the next line.
const GAP = '(?:[ \\t]|\\\\\\r?\\n)+';
// sshpass -p <password> among its own options, before the command it runs (whose -p is that
// command's: ssh -p 2222); and the -p of docker login and podman login, wherever it stands among the login's words.
// sshpass -f and -e, and docker login --password-stdin, hold none.
const loginPassword = (tool, quote) => new RegExp(`(\\b(?:sshpass(?:${GAP}-[^\\sp]\\S*){0,16}|(?:${tool})${GAP}login(?:${GAP}[^\\s;&|]{1,512}){0,16}?)${GAP}-p[ \\t]*)(?:(${quote})([^"'\\n]{1,512})(\\2|$)|([^\\s"'\`;|&]{1,512}))`, 'g');
// vault login <token>: the first word after the command's flags. A word without a digit or a dot is
// prose ("after vault login succeeds"); the other auth methods take key=value pairs, read as keys.
const VAULT_LOGIN = new RegExp(`(\\bvault${GAP}login(?:${GAP}-\\S*)*${GAP}["']?)([^\\s"'\`=-][^\\s"'\`=]*)(?=["'\`\\s]|$)`, 'g');
// aws configure set <name> <value>: the value, when the name is that of a secret key or a token.
const AWS_SET = new RegExp(`(\\baws${GAP}configure${GAP}set${GAP}([\\w.-]+)${GAP}["']?)([^\\s"'\`;&|]+)`, 'g');
const FLAG_HINT = /-[A-Za-z]*[uap]|\b(?:vault|aws)\b/;

/** user:password after a flag (USER_PASSWORD), quoted or not. */
const userPassword = (m) => {
  const [, lead, quote, quotedUser, quotedSecret, , user, word] = m;
  if (quote) return secretAt(m, lead.length + quote.length + quotedUser.length, quotedSecret);
  return NOT_A_PASSWORD.test(word) ? null : wordAt(m, lead.length + user.length, word);
};
/** A password after -p, quoted or not: groups lead, quote, quoted secret, close, word, from the group `first` on. */
const flagPassword = (m, first = 1) => {
  const [lead, quote, quotedSecret, , word] = m.slice(first);
  return quote ? secretAt(m, lead.length + quote.length, quotedSecret) : wordAt(m, lead.length, word);
};
/** The -p of the mysql commands. @param {RegExp} argv see mysqlArgv */
const mysqlPasswords = (argv) => ({
  on: MYSQL_LINE,
  spans: (line) => {
    let mysql = false;        // the simple command being read has named a mysql command
    return spansOf(argv, line, (m) => {
      const [, separator, command] = m;
      if (separator || command) { mysql = !separator; return null; }
      return mysql ? flagPassword(m, 3) : null;
    });
  },
});

const LOGIN_PASSWORD = loginPassword('docker', QUOTE);
/**
 * The flag rules, in the order they are read along a line (see FLAGS); `on`: only on a line it matches.
 * @typedef {{on?:RegExp, spans:(line:string)=>Array<[number, number]>}} FlagRule
 * @type {FlagRule[]}
 */
const FLAG_RULES = [
  { on: HTTP_LINE, spans: (line) => spansOf(USER_FLAG, line, userPassword) },
  { on: HTTPIE_LINE, spans: (line) => spansOf(AUTH_FLAG, line, userPassword) },
  { spans: (line) => spansOf(LOGIN_PASSWORD, line, flagPassword) },
  {
    spans: (line) => spansOf(VAULT_LOGIN, line, (m) => {
      const token = withoutTrailingPunctuation(m[2]);
      return token.length >= MIN_SECRET && /[\d.]/.test(token) ? secretAt(m, m[1].length, token) : null;
    }),
  },
  { spans: (line) => spansOf(AWS_SET, line, (m) => (/secret|token/i.test(m[2]) ? wordAt(m, m[1].length, m[3]) : null)) },
  mysqlPasswords(mysqlArgv(QUOTE)),
];
const ANY_LOGIN_PASSWORD = loginPassword('docker|podman', ANY_QUOTE);
/**
 * The -p of these commands once more, podman's too and with the quotes of a string's text: read last (see LAST).
 * @type {FlagRule[]}
 */
const LAST_FLAG_RULES = [
  {
    // What stands in a password's place is read on, for it may name the next command: "podman login -p/docker login -p …".
    spans: (line) => merged(spansOf(ANY_LOGIN_PASSWORD, line, (m) => { ANY_LOGIN_PASSWORD.lastIndex = m.index + m[1].length; return flagPassword(m); })),
  },
  mysqlPasswords(mysqlArgv(ANY_QUOTE)),
];
const LAST_FLAG_HINT = /[\s"'`(]-p/;

/**
 * The logical lines of a text, as [from, to) pairs without their line breaks — a line that ends in a
 * backslash goes on in the next one, the way a long command is written.
 */
function logicalLines(text) {
  const lines = [];
  let start = 0;
  for (let from = 0; ;) {
    const nl = text.indexOf('\n', from);
    if (nl === -1) break;
    from = nl + 1;
    if (text[nl - 1] === '\\' || (text[nl - 1] === '\r' && text[nl - 2] === '\\')) continue;
    lines.push([start, nl]);
    start = from;
  }
  lines.push([start, text.length]);
  return lines;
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
const ESCAPED_FLAG_GAP = /[ \t]+()(\\+)(["'])/y;
const ESCAPED_FLAG_HINT = /[ \t]\\+["'](?<=(?:api[_-]?key|secret|token|password|passwd|credentials?)[ \t]+\\+["'])/i;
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
 * into backslashes of its own. `limit`: how far the text is read for that quote; it is what is returned when none stands before it.
 */
function quotedEnd(text, from, quote, depth, limit = text.length) {
  for (let i = from; i < limit; i += 1) {
    const ch = text[i];
    if (ch === '\n') return i;
    if (ch !== quote) continue;
    let slashes = 0;
    while (i - slashes > from && text[i - slashes - 1] === '\\') slashes += 1;
    const extra = slashes - depth;
    if (extra <= 0) return i - slashes;
    if (extra % (depth + 1) === 0 && (extra / (depth + 1)) % 2 === 0) return i - depth;
  }
  return limit;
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
 * @param {RegExp} [flagGap] what stands between a flag and its value
 * @returns {{from:number, to:number, standIn?:boolean}|null} standIn: a placeholder, or the names code starts with — left as it is
 */
function valueAfter(text, key, at, closes, inner, flagGap = FLAG_GAP) {
  const start = at - key.length;
  const name = text.startsWith('${', start - 2) ? PARAM_NAME.exec(key)?.[0] : undefined;
  const brace = name && CREDENTIAL_NAME.test(name) && !COUNTER_KEY.test(name) ? closing(text, start - 1) : -1;
  let sep;
  if (brace !== -1) { DEFAULT_DASH.lastIndex = at = start + name.length; sep = DEFAULT_DASH.exec(text); }
  else { SEPARATOR.lastIndex = at; sep = SEPARATOR.exec(text); }
  const flag = !sep;
  if (flag) {
    if (!VALUE_FLAG.test(key)) return null;
    flagGap.lastIndex = at;
    sep = flagGap.exec(text);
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

/** The values under credential keys. @returns {Array<[number, number]>} see spansOf */
function keyedValues(text) {
  const found = [];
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
    if (!value.standIn) found.push([value.from, value.to]);
  }
  return found;
}

/** What a flag has in quotes as the text of a string writes them (--token \"…\"): read last, see LAST. */
function escapedFlagValues(text) {
  const closes = quoteTracker(text);
  return spansOf(KEY, text, (m) => {
    if (!testAt(ESCAPED_FLAG_GAP, text, KEY.lastIndex)) return null;
    const value = valueAfter(text, m[1], KEY.lastIndex, closes, false, ESCAPED_FLAG_GAP);
    if (!value) return null;
    KEY.lastIndex = value.to;
    return value.standIn ? null : [value.from, value.to];
  });
}

// A mail address, and whatever has its shape (user@host.tld: an SSH remote, a deploy target), masked all the same.
// - The name: letters, marks and digits of any script and every other character RFC 5322 lets a name hold (. _ % + -
//   and ' # = ! & * / ? ^ ` { | } ~ $: a VERP or SRS address, bounce+kim.lee=corp.com@lists…, is a name too), starting
//   where such a run starts with a letter, a mark, a digit or . _ % + - and never mid-run (a run is walked once): a
//   quote, a code span's backtick or a brace written before an address is not taken for its name. Before %40 the name
//   is what encodeURIComponent leaves of one, those and ' ! * ~: a URL's = and & are not part of it (?email=kim%40…).
//   Or a quoted name ("kim lee", its quotes escaped as inside JSON too), at most 64 characters between the quotes,
//   like any run here bounded, with a letter or a digit among them, and its opening quote not right after a letter, a
//   digit or a backslash: so it never reaches across JSON's ":" or "," ({"k":"@app.route"}).
// - The @: @, URL-encoded %40, fullwidth ＠ (U+FF20) or small ﹫ (U+FE6B).
// - The domain: a bracketed IPv4 or IPv6 address, or labels of letters, marks, digits and - (an empty one too: a typo
//   such as corp..example still names someone), each ended by a dot — . or, as an IME writes it, the fullwidth ．
//   (U+FF0E), the ideographic 。 (U+3002) or the halfwidth ｡ (U+FF61) — that end in a top-level domain: after ., punycode
//   (xn--…) or two letters or more; after one of the others, punycode too, or 2 to 63 Latin letters (ASCII, or fullwidth
//   Ａ–Ｚ and ａ–ｚ), for 。 ends a sentence in Chinese and Japanese, and an @ or ＠ in their prose (a name and a
//   department, a price, a time and a place) followed by it is no address. An ASCII one ends where Hangul, Han or kana
//   start: a Korean particle or a Japanese or Chinese word written right after the address is not part of it. A label
//   with no letter at the end (lodash@4.17.21) and a host with no dot (root@localhost) are not an address. Letters of
//   any script glued before an address are taken for its name.
// - Name characters right after an address start the next name: that address is masked with it, so no name is left
//   in clear where two are written together. So is an @ and a domain right after it, where the first domain took the
//   letters of the next name (a@회사.한국kim@corp.com).
// Each name is walked once: it is tried only where a character a name starts with stands, not after one through the
// characters a name holds but does not start with, so a run of those is passed over a character at a time.
const MAIL_START = String.raw`[\p{L}\p{M}\p{N}._%+-]`;
const MAIL_MORE = String.raw`['#=!&*/?^\u0060{|}~$]`;
const MAIL_NAME = String.raw`[\p{L}\p{M}\p{N}._%+'#=!&*/?^\u0060{|}~$-]`;
const MAIL_URL_MORE = String.raw`['!*~]`;
const MAIL_URL_NAME = String.raw`[\p{L}\p{M}\p{N}._%+'!*~-]`;
const MAIL_AT = String.raw`(?:@|%40|＠|﹫)`;
const MAIL_DOT = String.raw`[.．。｡]`;
const MAIL_TOP = String.raw`(?:[Xx][Nn]--[A-Za-z\d-]+|[A-Za-z]{2,}(?=[\p{sc=Hangul}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])|[\p{L}\p{M}]{2,})`;
/** The top-level domain after a fullwidth, ideographic or halfwidth dot: punycode as after ., or Latin letters alone, ASCII or fullwidth. */
const MAIL_WIDE_TOP = String.raw`(?:[Xx][Nn]--[A-Za-z\d-]+|[A-Za-zＡ-Ｚａ-ｚ]{2,63})`;
const MAIL_DOMAIN = String.raw`(?:\[(?:\d{1,3}(?:\.\d{1,3}){3}|[Ii][Pp][Vv]6:[\dA-Fa-f:.]{2,45})\]|(?:[\p{L}\p{M}\p{N}-]*${MAIL_DOT})+(?:(?<=\.)${MAIL_TOP}|(?<=[．。｡])${MAIL_WIDE_TOP}))`;
const MAIL_QUOTED = String.raw`(?<![\p{L}\p{M}\p{N}\\])\\?"(?=[^"\\\r\n]{0,63}[\p{L}\p{N}])[^"\\\r\n]{1,64}\\?"`;
/** A name: where one starts (not after another's characters), then its characters, then the @ it is written before. */
const mailName = (more, chars, at) => String.raw`(?=${MAIL_START})(?<!${MAIL_START}${more}*)${MAIL_START}${chars}*${at}`;
// Built the first time mail is masked: its classes of every script take milliseconds to build, and the hook, which loads
// this module for sha256 alone, would pay them on every call.
let email = null;
const emailRule = () => (email ??= new RegExp(String.raw`(?:${MAIL_QUOTED}${MAIL_AT}|${mailName(MAIL_MORE, MAIL_NAME, '(?:@|＠|﹫)')}|${mailName(MAIL_URL_MORE, MAIL_URL_NAME, '%40')})${MAIL_DOMAIN}(?:${MAIL_NAME}*${MAIL_AT}${MAIL_DOMAIN})*`, 'gu'));
// Every word of any script may start a name, so the rule reads prose several times slower than the ASCII one did. A text
// with no @ in any of its spellings holds no address: it is not read at all.
const mayHoldMail = (text) => text.includes('@') || text.includes('%40') || text.includes('＠') || text.includes('﹫');
export const EMAIL_MASK = '‹email›';

// ── passwords the commands of Windows take ──────────────────────────────────────────────────────
// Each pattern runs from the name of the command through its own options to where the value starts; the value is read
// from there. A command is followed as far as its own options go, so the -p of a program it starts is that program's.
// Between two words: blanks, or what carries a line on — \ in a Unix shell, ^ in cmd, ` in PowerShell.
const NEXT = '(?:[ \\t]|[\\\\^`]\\r?\\n)+';
const ARG = `(?:[^\\s"'\`;|&]|"[^"\\n]*"|'[^'\\n]*')+`;
const EXE = `(?:\\.exe)?\\\\*["']?`;                  // the rest of a command's name, and the quote after a path with a space in it
const OPEN_QUOTE = /\\*["']/y;
// An apostrophe inside an unquoted word is one of its characters (O'Brien2026!). One that closes a string around the
// command is not: after it stands a blank, another quote, what ends a command or nothing, closing punctuation aside.
const APOSTROPHE = `'(?![)\\]},.:]*(?:[\\s\`;|&<>]|\\\\*"|$)|[)\\]},.:]+')`;
const BARE_ARG = new RegExp(`(?:\\^.|[^\\s"'\`;|&<>]|${APOSTROPHE})*`, 'y');      // ^ writes the next character as it is in cmd
const SETX_VALUE = new RegExp(`(?:[^\\s"'\`]|${APOSTROPHE})*`, 'y');
const NO_CLOSING_QUOTE = noClosingQuote('[\\s,;:)\\]}&|<>]|$');
/** What a sentence has after a flag in place of a password: a word with no Latin letter or digit ("-P 값을 준다"), a sign ("-P:"). */
const notTyped = (word) => !/[A-Za-z0-9]/.test(word) && (word.length < MIN_SECRET || /[^\x00-\x7f]/.test(word));
/** What stands in for a password here: a placeholder, or a variable of the environment as PowerShell writes it. */
const standsIn = (word) => isPlaceholder(word) || /^\$env:\w+$/i.test(word);
const WORD_AFTER = /[ \t]+[A-Za-z]/y;
/** A word of a sentence or a number of one, not a password: no digit or sign in it, digits with separators (and a counter after them: 1,200명에서), or an address. */
const proseWord = (word) => /^[^\d!@#$%^&*+=?~|\\_]*$/.test(word) || (/^[\d.,:%+$-]+[가-힣]*$/.test(word) && /[^\d가-힣]/.test(word)) || /^\w+:\/\//.test(word);
// What stands after "net user NAME" may be a word of a sentence although it holds a digit. It is one when no option of the
// command follows and it is the name of a file (accounts_2026.csv로) — or a plain name in a sentence that goes on: a Hangul
// particle is glued to it (Windows11에서) or a word follows, and the word in the account's place is the sentence's as well
// (on, 명령이). Everything else is masked: the same name after an account, at the end of a line, or before an option.
const FILE_NAME = /^[\w가-힣./\\:-]+\.(?:txt|[ct]sv|log|md|json|xml|html?|ya?ml|toml|ini|conf|cfg|env|reg|ps1|bat|cmd|vbs|sh|py|[cm]?[jt]sx?|cs|go|java|sql|xlsx?|docx?|pdf|zip|exe|msi)[가-힣]*$/i;
const PLAIN_NAME = /^[\w./\\:-]+[가-힣]*$/;
const SENTENCE_BEFORE = /^(?:in|on|at|to|of|by|for|from|with|and|or|as|is|was)$|(?:[을를은는이가에의로와과도]|대신|[가-힣]:)$/i;
const SENTENCE_AFTER = /[.,;:)]*[ \t]+[A-Za-z가-힣]/y;
const nameInSentence = (word, before, text, to) => FILE_NAME.test(word) || (SENTENCE_BEFORE.test(before) && PLAIN_NAME.test(word) && (/[가-힣]$/.test(word) || testAt(SENTENCE_AFTER, text, to)));
const testAt = (re, text, at) => { re.lastIndex = at; return re.test(text); };

/**
 * Where the string that `open` (a quote, with its backslashes inside JSON) opened before `from` ends. Written twice a
 * quote belongs to it ('it''s'), and so does a double quote after a backtick, in PowerShell, and the apostrophe a shell
 * joins two strings in single quotes with ('it'\''s', 'it'"'"'s'). Every command of a line may open a string that runs on
 * to the end of it, so each is followed only so far: a longer one ends at REST, and takes the rest of its line.
 */
const MAX_STRING = 1024;
const REST = Infinity;
const JOINT = /\\+''|\\*"'\\*"'/y;                    // what stands between the quote that ends the first and the second string
function stringEnd(text, from, open) {
  const quote = open.at(-1);
  const limit = Math.min(text.length, from + MAX_STRING);
  const next = (at) => { const end = quotedEnd(text, at, quote, open.length - 1, limit); return end === limit && limit < text.length ? REST : end; };
  let to = next(from);
  while (to < text.length && text[to] !== '\n') {
    OPEN_QUOTE.lastIndex = to;
    const close = OPEN_QUOTE.exec(text)[0];
    const after = to + close.length;
    let on = -1;            // where the string goes on, when this quote belongs to it
    if (quote === '"' && text[to - 1] === '`') on = after;
    else if (text.startsWith(close, after)) on = after + close.length;
    else if (quote === "'" && testAt(JOINT, text, after)) on = JOINT.lastIndex;
    if (on === -1) return to;
    const further = next(on);
    if (further === text.length || text[further] === '\n') return to;      // no quote after this one closes the string: it does
    to = further;
  }
  return to;
}
/** The argument at `from`: [from, to, whether it stands in quotes]. The quotes may be escaped, as inside JSON. */
function argument(text, from) {
  OPEN_QUOTE.lastIndex = from;
  const open = OPEN_QUOTE.exec(text)?.[0];
  if (open) return [from + open.length, stringEnd(text, from + open.length, open), true];
  BARE_ARG.lastIndex = from;
  return [from, from + withoutTrailingPunctuation(BARE_ARG.exec(text)[0]).length, false];
}
/** A password given at `from`; `last`: no word follows it but the command's own options, so one that does is a sentence's. */
function givenPassword(text, from, last = true) {
  const [start, to, inQuotes] = argument(text, from);
  if (to === REST) return [start, to];
  const word = text.slice(start, to);
  if (word === '' || standsIn(word)) return null;
  if (!inQuotes && (word.startsWith('-') || FLAG_NOUN.test(word) || notTyped(word) || (last && /^[a-z]+$/.test(word) && testAt(WORD_AFTER, text, to)))) return null;
  return [start, to];
}
/** The value at `from` that a command gives a name, by the judgement a value after NAME= gets. */
function givenValue(text, name, from) {
  if (!CREDENTIAL_NAME.test(name) || COUNTER_KEY.test(name)) return null;
  const [start, to, inQuotes] = argument(text, from);
  if (inQuotes) {
    if (/[ \t]/.test(text[start] ?? '')) return null;      // as in quoted()
    return to === REST || (to - start >= MIN_SECRET && !standsIn(text.slice(start, to))) ? [start, to] : null;
  }
  SETX_VALUE.lastIndex = from;
  const value = withoutTrailingPunctuation(SETX_VALUE.exec(text)[0]);
  return value.length < MIN_SECRET || standsIn(value) || NOT_A_VALUE.test(value) || FLAG_NOUN.test(value) ? null : [from, from + value.length];
}
const TRAILING = /[.,;)\]}]*/y;
/**
 * The password `given` when `after` matches where it ends. An unquoted one was cut before the punctuation that a sentence has
 * after a word, and it may end in just that: when only the end of the whole word is followed so, the password is the whole word.
 */
function followedBy(after, text, given) {
  if (testAt(after, text, given[1])) return given;
  TRAILING.lastIndex = given[1];
  TRAILING.test(text);
  const end = TRAILING.lastIndex;
  return testAt(after, text, end) ? [given[0], end] : null;
}
const SWITCHED_ON = '(?::\\\\*\\$true)?';                // -Force:$true is -Force
const AS_PLAIN_TEXT = new RegExp(`\\\\*["']?(?:${NEXT}-Force${SWITCHED_ON})?${NEXT}-AsPlainText`, 'iy');
/** The options that end a net user command: no word of a sentence comes after them. */
const SWITCHES = new RegExp(`(?:${NEXT}/${ARG})+(?![^\\s"'\`;|&])(?!${NEXT}[A-Za-z])`, 'y');

/**
 * The name of a command, a pattern from there up to where the value starts, and what of the text is the value there.
 * Git Bash makes a path of an argument that begins with one slash, so there a switch is written with two (//P, //pass:).
 * That spelling has a row of its own, and every row of a command is read: one that has the switch in both loses neither value.
 * @type {Array<[string, RegExp, (text:string, from:number, m:RegExpMatchArray)=>([number, number]|null)]>}
 */
const WINDOWS = [
  // setx [/s host /u user /p password] [/m] NAME value
  ['setx', new RegExp(`(?<![\\w-])setx${EXE}(?:${NEXT}(?://?|-)(?:m|[sup]${NEXT}${ARG})){0,4}${NEXT}\\\\*["']?([^\\s"'\\\\]+)\\\\*["']?${NEXT}`, 'iy'), (text, from, m) => givenValue(text, m[1], from)],
  // [Environment]::SetEnvironmentVariable("NAME", "value"): what stands there without quotes is code
  ['SetEnvironmentVariable', /SetEnvironmentVariable\(\s*\\*["']([^\s"'\\]+)\\*["']\s*,\s*(?=\\*["'])/iy, (text, from, m) => givenValue(text, m[1], from)],
  // ConvertTo-SecureString "value" -AsPlainText: without that switch the string is an encrypted one
  ['ConvertTo-SecureString', new RegExp(`ConvertTo-SecureString((?:${NEXT}-(?:AsPlainText|Force)${SWITCHED_ON}){0,2})${NEXT}(?:-String(?::|${NEXT}))?`, 'iy'), (text, from, m) => {
    const given = /[$(@[]/.test(text[from] ?? '') ? null : givenPassword(text, from);
    return given && (given[1] === REST || /plain/i.test(m[1]) ? given : followedBy(AS_PLAIN_TEXT, text, given));
  }],
  // sqlcmd and osql -P: their -p is another option. An option takes one word, -v also NAME=value after NAME=value.
  ...[`-P${NO_CLOSING_QUOTE}(?:${NEXT})?|/P${NEXT}`, `//P${NEXT}`].map((flag) => ['sqlcmd|osql', new RegExp(`(?<![\\w-])(?:[Ss][Qq][Ll][Cc][Mm][Dd]|[Oo][Ss][Qq][Ll])(?:\\.[Ee][Xx][Ee])?\\\\*["']?(?:${NEXT}(?:[/-]${ARG}(?:${NEXT}(?![/-]|\\w+=)${ARG})?|\\w+=${ARG})){0,24}?${NEXT}(?:${flag})`, 'y'), (text, from) => givenPassword(text, from)]),
  // cmdkey /pass:value, and the whole of it in quotes: "/pass:value"
  ...['/', '(?://|-)'].map((slash) => ['cmdkey', new RegExp(`(?<![\\w-])cmdkey${EXE}(?:${NEXT}${ARG}){0,8}?${NEXT}(?:(\\\\*["'])${slash}pass:|${slash}pass:${NO_CLOSING_QUOTE})`, 'iy'), (text, from, m) => {
    if (!m[1]) return givenPassword(text, from);
    const to = stringEnd(text, from, m[1]);
    return to === from || (to !== REST && standsIn(text.slice(from, to))) ? null : [from, to];
  }]),
  // net user NAME value [/options], or the value after them: from the name on, an option ends at a quote that closes the
  // string around the command. The words are those of a sentence as well ("net user growth was strong"): one that
  // could stand in it is a password only when the command's options, and no more words, come after it.
  [String.raw`net(?:\.exe)?[\s"'^\u0060\\]+user`, new RegExp(`(?<![\\w.-])net${EXE}${NEXT}user(?:${NEXT}/${ARG}){0,8}${NEXT}(?![/<>])(${ARG})(?:${NEXT}/(?:\\w+:\\\\*"[^"\\n]*"|[^\\s"'\`;|&]+)){0,8}${NEXT}(?![/<>])`, 'iy'), (text, from, m) => {
    const given = givenPassword(text, from, false);
    if (!given || given[0] !== from) return given;          // nothing there, or in quotes
    const word = text.slice(...given);
    return followedBy(SWITCHES, text, given) ?? (word.length < MIN_SECRET || proseWord(word) || nameInSentence(word, m[1], text, given[1]) ? null : given);
  }],
  // PsExec [\\host | @file] [its options] -p value program …
  ['psexec', new RegExp(`(?<![\\w-])psexec(?:64)?${EXE}(?:${NEXT}(?:(?=\\\\*["']?(?:\\\\\\\\|@))${ARG}|[/-](?:[uwrnag]${NEXT}(?![/-])${ARG}|i(?!\\S)(?:${NEXT}\\d+(?!\\S))?|(?![uwrnagip](?!\\S))${ARG}))){0,16}${NEXT}[/-]p${NEXT}`, 'iy'), (text, from) => givenPassword(text, from, false)],
  [String.raw`az(?:\.cmd)?[\s^\u0060\\]+login`, new RegExp(`(?<![\\w.-])az(?:\\.cmd)?${NEXT}login(?:${NEXT}-${ARG}(?:${NEXT}(?!-)${ARG})?){0,16}?${NEXT}(?:-p${NO_CLOSING_QUOTE}(?:${NEXT})?|--password(?:=${NO_CLOSING_QUOTE}|${NEXT}))`, 'y'), (text, from) => givenPassword(text, from)],
];
// The names are looked for together, in one walk over the text, and a pattern is read only where its command stands.
const COMMANDS = [...new Set(WINDOWS.map(([name]) => name))];
const COMMAND = new RegExp(COMMANDS.map((name) => `(${name})`).join('|'), 'gi');
const COMMAND_HINT = new RegExp(COMMAND.source, 'i');
const LINE_END = /\n/g;
/** The passwords given to the commands of Windows. @returns {Array<[number, number]>} see spansOf */
function windowsPasswords(text) {
  const found = [];
  for (const named of text.matchAll(COMMAND)) {
    const command = COMMANDS[named.findIndex((name, i) => i > 0 && name !== undefined) - 1];
    for (const [name, pattern, read] of WINDOWS) {
      if (name !== command) continue;
      pattern.lastIndex = named.index;
      const m = pattern.exec(text);
      const span = m && read(text, pattern.lastIndex, m);
      if (span) found.push(span);
    }
  }
  found.sort((x, y) => x[0] - y[0]);
  const lineEnd = following(LINE_END, text);
  for (const span of found) if (span[1] === REST) span[1] = lineEnd(span[0])?.index ?? text.length;
  return merged(found);
}

// ── reading the rules together ──────────────────────────────────────────────────────────────────
// The rules are read one after another, each on the text the ones before it left: what a rule finds in a
// text already masked is masked as well. But a token may start after "_" or "-", so a short token can lie
// inside a longer credential whose own rule comes later (Bearer abc_sk-…, a JWT whose payload holds
// -ghp_…): masked first, it leaves too little of the longer one for that rule, and the head and the tail
// of the longer one would be shown. So once anything is masked, every rule is also read on the text as
// written, and the text is shown with every part that either reading masks replaced: no rule's match on the
// text as written keeps a piece, and nothing the reading one after another masks is shown.

/**
 * A text in parts as masking leaves it: a piece of the text it came from as it was (cut: false), or what
 * stands for one (cut: true; email: it is the email stand-in). [o, e) is the range of that text the part is
 * or stands for: both halves of a stand-in cut in two stand for all of it.
 * @typedef {{s:string, o:number, e:number, cut:boolean, email?:boolean}} Part
 */
/** @param {Part} part @param {number} k */
function split(part, k) {
  const { s, o, e, cut, email } = part;
  return cut ? [{ s: s.slice(0, k), o, e, cut, email }, { s: s.slice(k), o, e, cut, email }] : [{ s: s.slice(0, k), o, e: o + k, cut }, { s: s.slice(k), o: o + k, e, cut }];
}
/**
 * The parts with each edit made. An edit [from, to, insert] puts `insert` in place of [from, to) of the text
 * the parts spell; edits come in text order and apart. One walk over parts and edits.
 * @param {Part[]} parts @param {Array<[number, number, string]>} edits @returns {Part[]}
 */
function splice(parts, edits) {
  const out = [];
  let i = 0;
  let part = parts[0];
  let at = 0;               // where `part` starts in the text
  const next = () => { at += part.s.length; i += 1; part = parts[i]; };
  for (const [from, to, insert] of edits) {
    while (part && at + part.s.length <= from) { out.push(part); next(); }
    if (part && at < from) { const [head, rest] = split(part, from - at); out.push(head); part = rest; at = from; }
    const o = part ? part.o : (out.at(-1)?.e ?? 0);
    let e = o;
    while (part && at + part.s.length <= to) { e = Math.max(e, part.e); next(); }
    if (part && at < to) { const [head, rest] = split(part, to - at); e = Math.max(e, head.e); part = rest; at = to; }
    out.push({ s: insert, o, e, cut: true, email: insert === EMAIL_MASK });
  }
  while (part) { out.push(part); next(); }
  return out;
}
const spell = (parts) => parts.map((p) => p.s).join('');
/** Each run of stand-ins next to one another, as one edit of the text the parts came from: [from, to, what stands there]. */
function standIns(parts) {
  const edits = [];
  let run = null;
  for (const p of parts) {
    if (!p.cut) { run = null; continue; }
    if (run) { run[0] = Math.min(run[0], p.o); run[1] = Math.max(run[1], p.e); run[2] += p.s; } else { run = [p.o, p.e, p.s]; edits.push(run); }
  }
  return edits;
}

/**
 * A step of the masking. `read`: the edits it makes to the text as the steps before it left it. `every`: what
 * each of its rules finds in the text as written ([from, to), and true for an email). `hint`: matches every text the
 * step finds something in. It is asked once, of the text as written: a stand-in begins and ends with a character no hint
 * matches (‹ ›), so masking makes no text a hint matches out of one it does not. `single`: one rule, which finds the same
 * in the same text either way.
 * @typedef {{read:(text:string)=>Array<[number, number, string]>, every:(text:string)=>Array<[number, number, boolean?]>, hint?:RegExp, single?:boolean}} Step
 */
/** @param {(text:string)=>Array<[number, number]>} rule @returns {Step} */
const step = (rule) => ({ read: (text) => rule(text).map(([from, to]) => [from, to, MASK]), every: rule, single: true });

/**
 * The flags, line by line. Read one after another, each flag rule reads the line as the ones before it left it;
 * read on the text as written, each reads the line as written.
 * @param {FlagRule[]} rules @returns {Step}
 */
const flags = (rules) => ({
  read(text) {
    if (!FLAG_HINT.test(text)) return [];
    const edits = [];
    for (const [start, end] of logicalLines(text)) {
      let line = text.slice(start, end);
      let parts = null;
      for (const rule of rules) {
        if (rule.on && !rule.on.test(line)) continue;
        const found = rule.spans(line);
        if (!found.length) continue;
        parts = splice(parts ?? [{ s: line, o: 0, e: line.length, cut: false }], found.map(([from, to]) => [from, to, MASK]));
        line = spell(parts);
      }
      if (parts) for (const [from, to, insert] of standIns(parts)) edits.push([start + from, start + to, insert]);
    }
    return edits;
  },
  every(text) {
    if (!FLAG_HINT.test(text)) return [];
    const found = [];
    for (const [start, end] of logicalLines(text)) {
      const line = text.slice(start, end);
      for (const rule of rules) {
        if (!rule.on || rule.on.test(line)) for (const [from, to] of rule.spans(line)) found.push([start + from, start + to]);
      }
    }
    return found;
  },
});

/** @type {Step[]} */
const FIRST = [
  step(keyBlocks),
  ...TOKENS.map((re) => step((text) => spansOf(re, text, (m) => (m.length > 1 && m[1] === undefined ? null : [m.index, m.index + m[0].length])))),
  step((text) => spansOf(SLACK_WEBHOOK, text, (m) => [m.index + m[1].length, m.index + m[0].length])),
  step((text) => spansOf(BASIC_AUTH, text, (m) => secretAt(m, m[1].length, m[2]))),
  step((text) => spansOf(URL_PASSWORD, text, (m) => secretAt(m, m[1].length, m[2]))),
  step((text) => spansOf(NETRC, text, (m) => wordAt(m, m[1].length, m[2]))),
  flags(FLAG_RULES),
  step(keyedValues),
];
/** @type {Step} */
const EMAILS = {
  read: (text) => (mayHoldMail(text) ? spansOf(emailRule(), text).map(([from, to]) => [from, to, EMAIL_MASK]) : []),
  every: (text) => (mayHoldMail(text) ? spansOf(emailRule(), text).map(([from, to]) => [from, to, true]) : []),
};
/**
 * Read after everything above, emails too: a rule placed among those would change the text the ones after it read, and
 * a match that only that text holds could be gone. Placed here, what the others mask stays masked.
 * @type {Step[]}
 */
const LAST = [
  { ...step((text) => spansOf(HEADED_TOKEN, text)), hint: HEAD_HINT },
  { ...step(windowsPasswords), hint: COMMAND_HINT },
  { ...flags(LAST_FLAG_RULES), hint: LAST_FLAG_HINT },
  { ...step(escapedFlagValues), hint: ESCAPED_FLAG_HINT },
];
const STEPS = [...FIRST, ...LAST];
const STEPS_WITH_EMAILS = [...FIRST, EMAILS, ...LAST];

// ── the lines of a string ───────────────────────────────────────────────────────────────────────
// In the text of a string (JSON, source code) a line starts right after an escape: \n as JSON writes a line break, \t,
// \u000a, \x0a, with more backslashes when that string stands in another. The letter or digit an escape ends in is glued
// to the word after it (\nghp_…, \ndocker login), and so is the letter that ends a terminal's colour code (ESC[33m, its ESC
// as it is or written out); no rule starts inside a word. So a text with one of these in it is read once more with each
// written as the blanks or the line break it stands for, as long as it was: what is found there stands at the same place
// of the text as written, and is masked as well. That reading only adds to the others: in a path (C:\new\…) it takes a few
// letters for escapes, which may mask more and never less.
const COLOUR = String.raw`(?:\x1b|(?<!\\)\\+(?:u001[Bb]|x1[Bb]|e|0?33))\[[\d;:?]*[A-Za-z]`;
const CODE = new RegExp(String.raw`${COLOUR}|(?<!\\)\\+(?:(?:r\\+)?n|[bfrt]|u([\dA-Fa-f]{4})|x([\dA-Fa-f]{2}))`, 'g');
/** @param {string} code an escape or a colour code @returns {string} what it stands for, as long as the code */
function spelled(code, wide, narrow, at, text) {
  if (code.includes('[')) return ' '.repeat(code.length);
  const hex = wide ?? narrow;
  const char = hex ? String.fromCharCode(parseInt(hex, 16)) : code.endsWith('n') ? '\n' : ' ';
  if (char === '\n') {
    // A line that goes on in the next one: its own backslash is written twice, and so makes three of every one the escape has.
    if (code.search(/[^\\]/) % 3 === 0) return '\\\n'.padStart(code.length);
    if (/[\^`]/.test(text[at - 1] ?? '')) return '\n'.padEnd(code.length);
  }
  if (/\s/.test(char)) return char.padStart(code.length);
  return code.slice(0, -1) + char;      // any other character: blanks before it would part the words around it
}

/** What the steps find in a text read that way. @param {(text:string)=>Step[]} reading the steps a text is read by */
function inStrings(text, reading) {
  const found = [];
  const plain = text.replace(CODE, spelled);
  if (plain === text) return found;
  for (const { every } of reading(plain)) {
    for (let [from, to, email] of every(plain)) {
      while (to > from && plain[to - 1] === ' ' && text[to - 1] !== ' ') to -= 1;      // a value ends before an escape, not inside it
      if (to > from) found.push([from, to, email]);
    }
  }
  return found;
}

/** Ranges [from, to, email] in order, overlapping and touching ones made one; email only when all of them were. */
function merged(ranges) {
  const out = [];
  for (const [o, e, email] of [...ranges].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    const last = out.at(-1);
    if (last && o <= last[1]) { last[1] = Math.max(last[1], e); last[2] = last[2] && email === true; } else out.push([o, e, email === true]);
  }
  return out;
}
const covered = (runs) => runs.reduce((n, [o, e]) => n + e - o, 0);

/** @param {string} text @param {{emails?:boolean}} [opts] */
export function redact(text, opts = {}) {
  if (typeof text !== 'string' || text === '') return text;
  // V8 gives a pattern only so much room to go back over what it has matched, and throws where a run of millions of
  // characters takes more. What could not be read is masked whole: nothing of it is shown, and no text throws.
  try { return maskedBy(text, opts.emails ? STEPS_WITH_EMAILS : STEPS); } catch { return MASK; }
}

/** `text` as the steps leave it. @param {string} text @param {Step[]} all */
function maskedBy(text, all) {
  const reading = (written) => all.filter(({ hint }) => !hint || hint.test(written));
  const steps = reading(text);
  let parts = null;
  let out = text;
  let first = -1;           // the first step that masked anything: it and those before it read the text as written
  let seen = null;          // what it found there, unless it reads on in what it leaves (the flags)
  for (let k = 0; k < steps.length; k += 1) {
    const edits = steps[k].read(out);
    if (!edits.length) continue;
    if (first === -1) { first = k; if (steps[k].single) seen = edits; }
    parts = splice(parts ?? [{ s: text, o: 0, e: text.length, cut: false }], edits);
    out = spell(parts);
  }
  const found = inStrings(text, reading);
  // Where no rule finds anything, the text is as written, as before: a value is changed by masking exactly when it
  // was, and sealed() asks no more than that.
  if (first === -1 && !found.length) return text;
  // The steps before `first` found nothing in the text as written. `first` is read again unless it is one rule: the flags read
  // a line one rule after another. Where the text as written adds nothing, the reading one after another is shown as it is.
  const masked = (parts ?? []).filter((p) => p.cut && p.e > p.o).map((p) => [p.o, p.e, p.email]);
  if (first !== -1) for (let k = first; k < steps.length; k += 1) for (const span of (k === first && seen) || steps[k].every(text)) if (span[1] > span[0]) found.push(span);
  // Backslashes alone before a quote are how a string writes that quote (-p \"…\"): a rule that takes them for the word there masks nothing by it.
  const holds = ([o, e]) => !/^\\+$/.test(text.slice(o, e)) || !/["']/.test(text[e] ?? '');
  const before = merged(masked);
  const after = merged([...masked, ...found].filter(holds));
  if (masked.every(holds) && covered(after) === covered(before)) return out;
  let shown = '';
  let at = 0;
  for (const [o, e, email] of after) { shown += text.slice(at, o) + (email ? EMAIL_MASK : MASK); at = e; }
  return shown + text.slice(at);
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
