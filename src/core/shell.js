// Reads a shell command line the way a careful reviewer would: what actually runs (not what is
// merely quoted, commented out or fed through a heredoc), whether a check's exit status survives to
// the end, and whether the command changes project files. Heuristic by nature — it errs toward
// "not proven" for evidence and toward "ask" for the gate.
import { isScratchPath, own, relPath } from './text.js';

const PREFIXES = /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S*|sudo|time|nice|command|exec|npx|bunx|pnpm\s+(?:exec|dlx)|yarn\s+(?:exec|dlx)|uv\s+run|poetry\s+run)\s+)+/;

// ── the reader ──────────────────────────────────────────────────────────────────────────────────
// Left to right, each character looked at a bounded number of times (a quote that never closes is
// searched for once, not once per quote), so the time grows with the length of the command and nothing else.

const MAX_DEPTH = 16;                                    // nesting followed into ( ) and { }; deeper text stays opaque
const MAX_HOPS = 3;                                      // command lines read out of a string: `…`, sh -c "…", eval "…"
const PLAIN = /[^\s;&|()<>'"`\\#{}$]+/y;                 // a run with nothing to decide in it
// PowerShell's whitespace (its tokenizer, and the 7.4.6 parser: ParseInput): tab, VT, FF, space, U+0085, NBSP and the other space
// separators (U+1680, U+2000–U+200A, U+202F, U+205F, U+3000), U+2028 and U+2029 — not JavaScript's \s, which leaves out U+0085 and
// takes U+FEFF. It parts tokens and may end a here-string's header; a CR or a line feed ends the line.
const PS_SPACE = '\\t\\v\\f \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
// PowerShell reads ‘ ’ ‚ ‛ as single quotes and “ ” „ as double quotes, a closing one of either kind for an opening one, and
// – — ― as the dash that begins a parameter when a letter, `_` or `?` follows (its tokenizer: CharTraits.cs IsSingleQuote,
// IsDoubleQuote, IsDash; tokenizer.cs NextToken). A cmdlet binds such a parameter by its name; a native program is handed
// it as written, so reading the dash as `-` asks about an option the program may not take — the safe side.
const PS_PLAIN = new RegExp(`[^\\r\\n${PS_SPACE};&|()<>'"\`\\\\#{}$\\u2018-\\u201e]+`, 'y');
const PS_SINGLES = /['\u2018-\u201b]/g;
const PS_SINGLE = /['\u2018-\u201b]/;
const PS_SINGLE_PAIR = /['\u2018-\u201b](['\u2018-\u201b])/g;                  // in '…' two in a row are one, the second
const PS_DOUBLES = new Set(['"', '\u201c', '\u201d', '\u201e']);
const PS_DOUBLE_ESCAPE = /`([\s\S])|["\u201c-\u201e](["\u201c-\u201e])/g;       // in "…" a backtick escape, or two double quotes in a row (the second)
const PS_HERE_END = /[\r\n]['\u2018-\u201b]@/g;                              // where @'…'@ ends, behind a line feed or a lone CR (an @"…"@ is read through: read())
const PS_DASHED = /^[\u2013-\u2015][\p{L}_?]/u;
// PowerShell: inside a word `<`, `>` and `#` are characters (about_Parsing: they are special only where a token begins) —
// but for the stream of a redirection, `2>`, `*>`: a word that is nothing else.
const PS_STREAM = /^(?:\d+|\*)$/;
// PowerShell's `--%` ends its token at its whitespace (PS_SPACE: U+0085 does, U+FEFF does not — the 7.4.6 parser), a line break or one
// of these (CharTraits: ForceStartNewToken); a quote, `<`, `>` or `#` goes on with it.
const PS_TOKEN_ENDS = new RegExp(`[\\r\\n${PS_SPACE};&|(){},]`);
// .NET's char.IsWhiteSpace — PowerShell's whitespace and the line breaks —, where PowerShell's Legacy passing wraps a value (legacyArg).
const NET_SPACE = new RegExp(`[\\r\\n${PS_SPACE}]`);
// PowerShell: a parameter token that ends in a colon (`-Path:`): a quoted value, `(…)`, `$(…)` or `@(…)` right behind it is a token of its
// own, which ends where it closes — `-Path:"src"-Recurse` is -Path:src and -Recurse (the 7.4.6 parser).
const PS_COLON = /^-[\p{L}_?][^:]*:$/u;
/**
 * Is `w`, a bare word that began with a dash, such a token — or, with `sigil`, one with the `$` or `@` of `$(…)`, `@(…)` or a
 * here-string behind it? The reader asks only while a dashed word is bare, at most once for each word: a long one costs nothing.
 */
const colonParam = (w, sigil) => { const end = sigil && (w.endsWith('$') || w.endsWith('@')) ? w.length - 1 : w.length; return w[end - 1] === ':' && PS_COLON.test(end === w.length ? w : w.slice(0, end)); };
// … and a here-string begins `@'` or `@"` at the end of its line
const PS_HERE_START = new RegExp(`^@['"\\u2018-\\u201e][${PS_SPACE}]*[\\r\\n]`);
// The line `cmd /c` runs: cmd quotes only with `"` and escapes with `^`; `'`, `\`, `` ` ``, `$`, `#`, `{` and `}` are
// characters to it, and `;`, `,` and `=` separate the words cmd reads itself, not commands (cmd /?: they are among its special
// characters) — but for the `==` of `if`, which stays a word of its own. The reader parts every word at them and keeps what it
// parted (gaps): cmdName joins the words again where cmd hands them to a program as they are written (cmdWords).
const CMD_PLAIN = /[^\s;,=&|()<>"^]+/y;
const BLANK = /[^\S\n]+/y;
const PS_BLANK = new RegExp(`[${PS_SPACE}]+`, 'y');      // PowerShell: a CR ends a statement as a line break does (its tokenizer, and the 7.4.6 parser)
const PS_LINE_END = /[\r\n]/g;
// A heredoc's delimiter is any word — quoted ('END-NOTES', "a b"), escaped (\EOF) or bare (E.O.F) — and its body ends at the line that is that word.
const HEREDOC_WORD = /-?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([^\s;&|()<>'"`]+))/y;
const HEREDOC_END = /^[ \t]*(\S(?:.*\S)?)?[ \t\r]*$/;   // the line without its blanks at either end — greedy, so that a line of blanks costs no more than its length
const HERE_STRING = new RegExp(`[${PS_SPACE}]*(?:\\r\\n?|\\n)`, 'y');   // PowerShell: @" … "@ opens at the end of a line — a line feed, CR LF or a lone CR (the 7.4.6 parser)
const KEYWORDS = new Set(['then', 'else', 'do']);        // at command position: what follows is a command of its own
const WINDOWS_ROOT = /^(?:\.\.?|[A-Za-z]:)$/;            // what a Windows path has before its first backslash
const PATH_PART = /[\p{L}\p{N}_.]/u;                     // … and what a name after that backslash starts with
const WORD_CHAR = /\w/;
const PS_ESCAPES = { 0: '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };   // PowerShell, in "…": `n is a line break
/** bash's $'…': the C escapes it decodes (bash 5). An escape it does not know stays as written, backslash and all. */
const C_ESCAPES = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
const C_ESCAPE = /\\(?:([0-7]{1,3})|x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|c([\s\S])|([\s\S]))/g;
/**
 * The inside of $'…' as bash runs it: `\n`, `\x0a`, `\012`, `\u000a` and `\cj` are each a line break, so
 * `bash -c $'a\nb'` is two commands. A NUL (`\0`) ends the string in bash; here it is kept with what follows, which
 * reads more than bash runs, never less.
 */
function ansiC(text) {
  return text.replace(C_ESCAPE, (m, oct, hex, u, wide, ctl, ch) => {
    if (oct !== undefined) return String.fromCharCode(parseInt(oct, 8) & 0xff);
    if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16));
    if (u !== undefined || wide !== undefined) { const cp = parseInt(u ?? wide, 16); return cp <= 0x10ffff ? String.fromCodePoint(cp) : m; }
    if (ctl !== undefined) return String.fromCharCode(ctl.charCodeAt(0) & 0x1f);
    return C_ESCAPES[ch] ?? m;
  });
}
// The header of a function definition — `name()`, `name ( )`, `function name`, `function name()` —, after which its body
// may follow with no blank (`f(){ …; }`) or on a later line; in PowerShell `function name` or `function name($a)`.
const HEADER = /^(?:function\s+[^\s=$(){}'"`\\;&|<>]+(?:\s*\(\s*\))?|[^\s=$(){}'"`\\;&|<>]+\s*\(\s*\))\s*$/;
const PS_HEADER = /^(?:function|filter)\s+[^\s(){}'"`;&|<>]+(?:\s*\([^()]*\))?\s*$/i;
/**
 * Behind such a header, at the line break `from`: where its body opens — `{`, or `(` in a POSIX shell — when nothing but
 * blanks, line breaks and comments stand before it (bash 5.2: `f() # c⏎{ …; }` defines f and runs nothing); -1 otherwise.
 */
function bodyAt(src, from, ps) {
  for (let j = from; j < src.length; j += 1) {
    const c = src[j];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') continue;
    if (c !== '#') return c === '{' || (c === '(' && !ps) ? j : -1;
    j = src.indexOf('\n', j);
    if (j < 0) return -1;
  }
  return -1;
}
// PowerShell's statements that end in a script block (or, for do … while, a condition): another statement may follow on
// the same line with no `;` (`if ($x) { … } Remove-Item …`) — unless the word goes on with the same statement.
const PS_STATEMENT = /^(?:function|filter|workflow|configuration|if|elseif|else|foreach|for|while|until|do|switch|try|catch|finally|trap|class|enum|data)(?![\w-])/i;
const CONTINUES = /(?:else|elseif|catch|finally|while|until)(?![\w-])/iy;
const TRAILER = /(?:^|[\s}])(?:while|until)\s*$/i;           // `do { … } while (…)`, `Do { … } Until (…)`: the condition ends the statement
// … and what leads to a statement's own block: `if (…) {`, `catch [X] {`, `else {`, `function f {`, `class C : B {`
const BLOCK_LEAD = /(?:[)\]]|(?:^|[\s}])(?:else|try|finally|do|trap|catch|data)|(?:^|\s)(?:function|filter|workflow|configuration|class|enum)\s+[^\s(){}]+(?:\s*\([^()]*\))?(?:\s*:\s*[^\s(){}]+)?)\s*$/i;
const ENDS_WORDLESS = ';&|)}\n\r#<>({,=';              // what may stand behind a body or a block without beginning a command
const PIPED_MAX = 32;                                    // how much of a group is taken for what it prints (as the gate reads a piped group)
const AHEAD = 4096;                                      // how far past the redirections behind a body the reader looks for a word
/**
 * Past the blanks and the redirections that stand at `from` (`> log`, `2>&1`, `<<EOF`, `> >(tee x)`): where what comes next
 * begins — a word, an operator, a line break, the end. -1 when that lies more than AHEAD characters away.
 */
function wordAfter(src, from) {
  const stop = from + AHEAD;
  let j = from;
  for (;;) {
    while (src[j] === ' ' || src[j] === '\t') j += 1;
    let k = j;
    while (src[k] >= '0' && src[k] <= '9') k += 1;                       // 2> log
    if (src[k] === '&' && src[k + 1] === '>') k += 1;                     // &> log
    if (src[k] !== '<' && src[k] !== '>') return j;
    while (src[k] === '<' || src[k] === '>') k += 1;
    if (src[k] === '&' || src[k] === '|') k += 1;                         // >&2, >|
    while (src[k] === ' ' || src[k] === '\t') k += 1;
    let depth = 0;                                                         // its target: one word, quotes and parentheses kept together
    for (let quote = ''; k < src.length; k += 1) {
      if (k > stop) return -1;
      const c = src[k];
      if (c === '\\') k += 1;
      else if (quote) { if (c === quote) quote = ''; }
      else if (c === "'" || c === '"') quote = c;
      else if (c === '(') depth += 1;
      else if (c === ')' && depth > 0) depth -= 1;
      else if (depth === 0 && ' \t\n;&|<>)'.includes(c)) break;
    }
    if (k > stop) return -1;
    j = k;
  }
}

/** Is all of the command that began at `start` a function's header, so that what opens at `i` is its body (POSIX)? `headed`: the reader came to its body over lines. */
const defining = (src, start, i, headed) => headed || (i - start < 200 && HEADER.test(src.slice(start, i)));
/**
 * A function's body (POSIX) or a statement's script block (PowerShell) has just closed, before `i`. Does the command end
 * there, a command of its own beginning after it on the line? In PowerShell such a statement needs no terminator
 * (`if ($x) { … } Remove-Item …`) — but only a block the statement's own words lead to ends it (after `)`, `]`, a keyword
 * or a name it defines), of a parenthesis only the condition of `do { … } while (…)`, and never before a word that goes
 * on with the same statement (else, elseif, catch, finally, while, until). In a POSIX shell a redirection may follow a
 * body (`f(){ …; } > log`), a word may not: bash and dash refuse the line and run none of it — the words are read as a
 * command of their own all the same, one that reports nothing. `fn`: it was a function's body · `at`: where it opened ·
 * the rest: the command's start, the operator before it, the group just before it, whether its header ran over lines.
 */
function cutHere(src, ps, i, fn, at, start, prev, group, leapt) {
  if (ps) {
    if (prev === '|' || !PS_STATEMENT.test(src.slice(start, start + 16))) return false;
    const lead = src.slice(Math.max(start, at - 120), at);
    if (src[at] === '(' ? !TRAILER.test(lead) || (group < 0 && !/^do\b/i.test(src.slice(start, start + 3))) : !leapt && !BLOCK_LEAD.test(lead)) return false;   // `do { … }` stood before
  } else if (!fn) return false;
  const j = wordAfter(src, i);
  if (j < 0) return true;                                                  // too far to tell: what follows is read as a command too
  const c = src[j];
  if (c === undefined || ENDS_WORDLESS.includes(c)) return false;
  if (ps) { CONTINUES.lastIndex = j; return !CONTINUES.test(src); }
  return true;
}

/**
 * Splits a command line into simple commands. Quoted text never splits; comments are dropped; a heredoc
 * body is no command, only what its command reads — unless a shell at the end of the pipeline it begins
 * runs it as its script (`sort <<'X' | sh`); the commands inside `( )`, `{ }` and after
 * `then`/`do`/`else` are segments of their own.
 * @param {string} command
 * @param {{shell?:'posix'|'powershell'}} [opts] PowerShell reads `\` as a path separator and `` ` `` as the escape
 * @returns {{raw:string, text:string, words:string[], argv:string[], cond:boolean, redirects:{op:string, target:string}[], stdin:string, sep:string, heredoc:boolean, sub:boolean, group?:number}[]}
 *   raw: the simple command as written · text: quotes blanked to "", launcher prefixes removed ·
 *   argv: its real words — quoting removed, launchers and redirections skipped, the command name
 *   reduced to a lower-case base name without .exe/.cmd/.bat · cond: its exit status is consumed by
 *   `!`, `if`, `elif`, `while` or `until` — or there is none to report: it follows a function's body on its line, a line
 *   bash and dash refuse · redirects: its real redirections in order — op without the
 *   descriptor digit (`>`, `>>`, `>&`, `&>`, `>|`, `<`, `<<<`), target with quoting removed · stdin: the
 *   text the command line itself feeds it (heredoc bodies, here-strings) · sep: the operator that follows ·
 *   sub: it runs inside an argument of another command (`$(…)`, backticks, a script block, `sh -c "…"`) or a script piped into a shell ·
 *   group: only on the last segment of a `( … )` or `{ … }` whose output is piped on — how many
 *   segments, that one included, the group holds (`{ a; b; } | c` → 2 on b)
 */
export function splitCommand(command, opts = {}) {
  const out = [];
  const was = { ...STOPS };
  STOPS.mode = opts?.stop ?? ''; STOPS.seen = 0; STOPS.stopped = 0;
  try {
    read(String(command ?? ''), opts?.shell === 'powershell', 0, false, out, { up: null, at: null }, null);
  } finally {
    if (STOPS.seen) SAW_STOP.set(out, { seen: STOPS.seen, stopped: STOPS.stopped });
    Object.assign(STOPS, was);
  }
  return out;
}

// How a splitCommand call reads a word whose value is `--%` (splitReadings), and how many such words it met and stopped at.
const STOPS = { mode: '', seen: 0, stopped: 0 };
const SAW_STOP = new WeakMap();
/**
 * The readings of a line the gate checks: splitCommand's, and — for a line whose PowerShell text holds a word whose value is `--%` —
 * the line read as if no such word stopped parsing and as if every one did (D102). Whether PowerShell stops there turns on
 * context the reader may model wrong (a colon parameter waiting for its value, a line continuation inside the token, a quoted
 * word); the gate asks if any reading asks. What the line is evidence of is read once, by the reader's own decision.
 */
export function splitReadings(command, opts = {}) {
  const main = splitCommand(command, opts);
  const met = SAW_STOP.get(main);                                           // PowerShell's words only, nested ones too (`pwsh -c '…'` from Bash, a carrier)
  if (!met) return [main];
  const readings = [main];
  if (met.stopped > 0) readings.push(splitCommand(command, { ...opts, stop: 'never' }));             // … unless it is that reading already
  if (met.stopped < met.seen) readings.push(splitCommand(command, { ...opts, stop: 'always' }));
  return readings;
}

// The lists splitCommand made where read() stopped at MAX_DEPTH or MAX_HOPS (see cutShort).
const CUT = new WeakSet();
/**
 * Whether splitCommand left part of the line unread that would run as commands: nesting past MAX_DEPTH (`( )`, `{ }`, `$( )`,
 * a script block) or a string past MAX_HOPS (backticks, `sh -c`, `eval`, `cmd /c`, `pwsh -Command`, a trap's handler, a
 * script piped into a shell). Those stay words, so the segments do not hold every command the line runs.
 * @param {unknown} segments what splitCommand returned
 */
export const cutShort = (segments) => CUT.has(segments);

/**
 * For every `(` and every opening `"` the offset of what closes it (0: nothing does), in one pass.
 * Inside single quotes nothing opens; inside double quotes only `$(` does.
 */
function closers(src) {
  const close = new Int32Array(src.length);
  const open = [];                 // what is open: a `(` by its offset, a `"` by the complement of its offset
  let lone = false;                // a `'` was already looked for and has no partner
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    const quoted = open.length > 0 && open.at(-1) < 0;
    if (c === '\\') i += 1;
    else if (c === '"') { if (quoted) close[~open.pop()] = i; else open.push(~i); }
    else if (quoted) { if (c === '$' && src[i + 1] === '(') { i += 1; open.push(i); } }
    else if (c === "'") { const end = lone ? -1 : src.indexOf("'", i + 1); if (end < 0) lone = true; else i = end; }
    else if (c === '(') open.push(i);
    else if (c === ')' && open.length) close[open.pop()] = i;
  }
  return close;
}

/**
 * Is the `((` at `at` arithmetic? As bash decides it — the parenthesis that closes the second `(` has
 * another right behind it — and only when what stands between reads as arithmetic: two bare words
 * side by side (`cd pkg`, `echo hi`) are a command, and then these are two groups, one in the other.
 * `closes`: closers(src).
 */
function arithmetic(src, closes, at) {
  const to = closes[at + 1];
  if (to <= 0 || src[to + 1] !== ')') return false;
  let word = false;                // the token before the blank ended like an operand
  let fresh = true;                // nothing of the next token was read yet
  let last = false;                // the token being read ends like an operand so far
  for (let j = at + 2; j < to; j += 1) {
    const c = src[j];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { if (!fresh) { word = last; fresh = true; } continue; }
    let operand = WORD_CHAR.test(c);
    let starts = operand || c === '$';
    const next = src[j + 1];
    // Quoted text and substitutions stand for one operand, whatever is in them.
    if (c === '"' && closes[j] > j && closes[j] < to) { j = closes[j]; operand = true; starts = true; }
    else if (c === "'" || c === '`') { const end = src.indexOf(c, j + 1); if (end > 0 && end < to) { j = end; operand = true; starts = true; } }
    else if (c === '$' && next === '(' && closes[j + 1] > j && closes[j + 1] < to) { j = closes[j + 1]; operand = true; }
    else if (c === '$' && next === '{') { const end = src.indexOf('}', j); if (end > 0 && end < to) { j = end; operand = true; } }
    else if ((c === '.' || c === '/' || c === '~') && fresh && next !== undefined && /[\w./~]/.test(next)) starts = true;   // ./run, /etc/hosts
    if (fresh && word && starts) return false;
    fresh = false;
    last = operand;
  }
  return true;
}

/**
 * `shell`: the shell these commands run in — {up, at}: a subshell, a substitution and a handed-over
 * command line have one of their own, inside the one (up) that started them; `at` is left null for
 * whoever follows where the shells go. `notes`: what the reader keeps for that — shells: the shell of
 * each segment, in step with `out` · pre: the operator that stands before each segment in its list
 * ('' for the first) · sets: for a segment that is nothing but assignments (`S=/tmp/x`), its words ·
 * ends: for the last segment before a `;`, `||` or `&` that stands behind a `( … )` or `{ … }`, the
 * shell whose chain ends there · back: for the first segment of a list sent to the background, the
 * shell of each such list and its last segment, the innermost first · lost: how many segments there
 * were when the line first did what nobody follows from its text — arithmetic as a command, the
 * body of a function (Infinity: it never does) · detached: the segments a launcher runs without waiting
 * for them — or null: then nothing is kept, and no shell is told from another. `first`: the operator
 * before the first command, when the line is handed over to the shell that hands it (`a && eval "…"`).
 * `base`: the line of the command string `src` starts on · `fixed`: `src` is text the shell put together (a string handed to
 * `sh -c`, a here-string piped into a shell), whose line breaks are not the command string's: all of it stands on `base`.
 * `cmd`: `src` is the line `cmd /c` runs, read as cmd reads it — only `"` quotes, `^` escapes, `;` separates words (CMD_PLAIN),
 * no heredoc and no arithmetic — and each command's name as cmd reads it (cmdName); the operators and groups are the POSIX reader's.
 * `beside`: `src` is such a line read by the POSIX reader, beside cmd's reading of it (readAs() 'beside').
 */
function read(src, ps, hops, nested, out, shell, notes, first = '', base = 0, fixed = false, cmd = false, beside = false) {
  const n = src.length;
  const escape = ps ? '`' : '\\';
  const runs = ps ? PS_PLAIN : cmd ? CMD_PLAIN : PLAIN;
  const dead = new Set();          // quote characters already known to have no partner ahead: scanned for once, not once each
  const pending = [];              // heredocs whose bodies start at the next newline: {word, expands, seg, body, script} — the body goes to seg once both are known; script: the shell that runs it, if one does
  let ends = null;                 // delimiter → offsets of the lines that consist of it, built on first use
  let closes = null;               // closers(src), built the first time a `((` has to be judged
  let quoting = 0;                 // double-quoted strings whose end is being looked for, one inside another
  let limit = n;                   // where reading stops: the end, or the end of the heredoc body being looked into
  let breaks = null;               // the offsets of src's line breaks, found the first time a command's line is asked for
  let only = null;                 // PowerShell: the stretch of a --% text that only PowerShell 7 runs as commands, [from, to) — see verbatim()
  let past = -1;                   // … and where the line ends that a construct begun in it closes on, when that is a later one (claimed())
  let legacy = null;               // PowerShell: for each offset, outside double quotes and inside, where Windows PowerShell 5.1 ends a --% text begun there
  let i = 0;

  /**
   * A command or a group that began at `begun` in the divergent span (`only`) is PowerShell 7's alone, and so is all it read, from
   * the segment at `from` on (ONE). One that ran onto a later line — a script block, `$(…)`, `(…)`, `"…"`, an if body, `@"…"@`
   * opened there — is a construct only PowerShell 7 has: 5.1 hands its opening to the program with the rest of the line. What
   * follows its close on that line is then PowerShell 7's too.
   */
  const claimed = (begun, from) => {
    if (!only || begun < only.from || begun >= Math.max(only.to, past)) return;
    for (let k = from; k < out.length; k += 1) ONE.add(out[k]);
    if (i > only.to && i > past) { PS_LINE_END.lastIndex = i; past = PS_LINE_END.exec(src)?.index ?? n; }
  };

  /** Where Windows PowerShell 5.1 ends the --% text that begins at `from`: at a line break, or a `|` outside double quotes. Found for all offsets in one pass, the first time. */
  const legacyEnd = (from) => {
    if (!legacy) {
      legacy = new Int32Array(2 * n + 2);
      legacy[2 * n] = n; legacy[2 * n + 1] = n;
      for (let p = n - 1; p >= 0; p -= 1) {
        const ch = src[p];
        const out = 2 * p;
        if (ch === '\n' || ch === '\r') { legacy[out] = p; legacy[out + 1] = p; }
        else if (PS_DOUBLES.has(ch)) { legacy[out] = legacy[out + 3]; legacy[out + 1] = legacy[out + 2]; }
        else { legacy[out] = ch === '|' ? p : legacy[out + 2]; legacy[out + 1] = legacy[out + 3]; }
      }
    }
    return legacy[2 * from];
  };

  /** The line of the command string the text at `offset` stands on: one binary search once the breaks are known. */
  const lineAt = (offset) => {
    if (fixed) return base;
    if (!breaks) { breaks = []; for (let j = src.indexOf('\n'); j >= 0; j = src.indexOf('\n', j + 1)) breaks.push(j); }
    let lo = 0;
    let hi = breaks.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (breaks[mid] < offset) lo = mid + 1; else hi = mid; }
    return base + lo;
  };

  /** Offset of the first line after `from` that is just the delimiter, or -1: only then is `<<WORD` a heredoc. */
  const terminator = (delim, from) => {
    if (!ends) {
      ends = new Map();
      for (let s = 0; s <= n;) {
        let e = src.indexOf('\n', s);
        if (e < 0) e = n;
        const m = e - s <= 200 ? HEREDOC_END.exec(src.slice(s, e)) : null;
        if (m?.[1]) { if (ends.has(m[1])) ends.get(m[1]).push(s); else ends.set(m[1], [s]); }
        s = e + 1;
      }
    }
    const at = ends.get(delim);
    if (!at) return -1;
    let lo = 0;
    let hi = at.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (at[mid] > from) hi = mid; else lo = mid + 1; }
    return lo < at.length ? at[lo] : -1;
  };
  const closing = (from, quote, esc) => {
    for (let j = from; j < n; j += 1) { if (src[j] === esc) j += 1; else if (src[j] === quote) return j; }
    return -1;
  };
  /** `…` opening at `at`: reads the command inside it; returns where it closes, or -1 when it never does. */
  const backticks = (at, within) => {
    const close = dead.has('`') ? -1 : closing(at + 1, '`', '\\');
    if (close < 0) { dead.add('`'); return -1; }
    // Inside backticks the shell first takes the backslash off \` \$ and \\ — that is how they nest. No line break goes with it.
    if (hops < MAX_HOPS) read(src.slice(at + 1, close).replace(/\\([\\`$])/g, '$1'), ps, hops + 1, true, out, notes ? { up: within, at: null } : within, notes, '', lineAt(at + 1), fixed);
    else CUT.add(out);
    return close;
  };
  /** What the shell still runs while it expands an unquoted heredoc body: $(…) and `…`. Nothing else in it is a command. */
  const expansions = (from, to, level, within) => {
    const outer = limit;
    limit = to;
    for (let j = from; j < to; j += 1) {
      if (src[j] === '\\') j += 1;
      else if (src[j] === '$' && src[j + 1] === '(' && level < MAX_DEPTH) { i = j + 2; list(')', true, level + 1, !ps && src[i] === '(' && arithmetic(src, closes ??= closers(src), j + 1), notes ? { up: within, at: null } : within, ''); j = i - 1; }
      else if (src[j] === '$' && src[j + 1] === '(') CUT.add(out);
      else if (src[j] === '`') { const close = backticks(j, within); if (close >= 0) j = close; }
    }
    limit = outer;
  };

  /**
   * Reads commands up to `closer`. `sub`: they run inside an argument of another command.
   * `math`: this is the inside of `(( … ))` or `$(( … ))`, where `<` and `>` compare and redirect nothing.
   * `own`: the shell they run in. `before`: the operator that stands before the list — '' unless it is a
   * `{ … }` or a handed-over line in a chain: those run in the same shell, and only if the chain gets to them.
   */
  const list = (closer, sub, level, math, own, before) => {
    let start = -1;                // where the simple command being read began; -1 while nothing of it was seen
    let end = 0;
    let text = '';
    let args = [];
    let word = '';
    // … and, for a word the shell may brace-expand (POSIX): curly — where the reading of it for that starts, the character
    // before its first unquoted `{` (-1 while it has none) · spans, quoted — where each quoted or escaped part from there on
    // stands, [from, to) by twos, the first `quoted` of them (the array is kept from word to word) · tail — where the last
    // quoted or escaped part ended, so that the character before that `{` is known to be quoted or not.
    let curly = -1;
    let spans = null;
    let quoted = 0;
    let tail = -1;
    let braced = null;             // the arguments whose unquoted braces the shell expands (`node_modules/{,../src}`), by index
    let quotes = null;             // the arguments that hold a quoted or escaped part, by index
    let exprs = null;              // PowerShell: the arguments that began with `(…)`, `$(…)`, `@(…)`, `{…}`, `@{…}` or `${…}`, by index — their value is no text on the line
    let feds = null;               // the here-strings of the command, one by one
    let open = false;              // a word is being read (it may still be empty: "")
    let began = false;             // … and it began with one of those
    let bare = true;               // … and nothing in it was quoted or escaped so far
    let path = false;              // … and it is a Windows path: its backslashes separate, they do not escape
    let whole = false;             // … and it is one quoted string and nothing else: PowerShell ends that token at its closing quote
    let dashed = false;            // … and it began with a dash (PowerShell: it may be a parameter, `-Path:`)
    let heredoc = false;
    let skip = '';                 // the redirection operator whose target the next word is: a target is not an argument
    let redirects = null;          // the command's redirections, once it has one
    let fed = '';                  // here-strings: text the command line hands to the command
    let docs = null;               // the heredocs this command opens; their bodies are found at the next newline
    let braces = 0;                // PowerShell: `${name}` and `@{ … }` opened and not closed yet
    let hashes = null;             // … and, for each `@{` that began its token, how many were open before it: the token ends at its `}`
    let group = -1;                // how many segments there were before the `( … )` or `{ … }` that has just closed; -1 once anything else was read
    let prev = before;             // the operator before the command being read
    let lead = null;               // the command the pipeline being read began with, and the heredocs it opens
    let leads = null;
    let since = out.length;        // how many segments there were when the list of `&&` and `||` being read began
    const outer = [];              // … and when each list began that a loop or a branch, still open, is a command of
    let opened = out.length;       // … and when the command being read began: what is read after that, it holds in its words (`$(…)`, `<(…)`)
    let mine = null;               // the first segment this list flushed itself: the head of what it runs
    let note = -1;                 // where the comment that ends the line being read begins, when one does
    // What few commands have, kept apart (null for the rest): leapt — the command is the header of a function (or, in
    // PowerShell, a filter) whose body stands on a later line, behind blank lines and comments; headed — the same, for a
    // header body() counts · split — the definition or statement it stands behind on its line, cut off from it · sinks — the
    // heads of the commands that read its output through `> >(…)` · sources — the segments of each `< <(…)` it reads, [from, to) by twos.
    let more = null;
    let contd = false;             // PowerShell: a line continuation stood inside the word — it stays in the token's value
    let awaits = false;            // PowerShell: the argument before is a bare `-Name:` that has not taken its value yet
    let dashdash = false;          // PowerShell: a bare `--` stood before — what follows it is no parameter
    let stopped = -1;              // PowerShell: where in args the `--%` stands that stopped parsing (verbatim)
    let ended = null;              // cmd: the arguments that end in a quoted part (`"%X%"==""` holds its right side, empty as it is), by index
    let gaps = null;               // cmd: for each argument, what stood between it and the one before — its `,`, `;` and `=`, and a space for each blank —, and behind the last
    let between = '';              // cmd: … what has stood since the last argument ended
    let skels = null;              // cmd: each argument as a program's runtime still reads it, each quoted part one \0 — where its braces may expand (cmdWords)
    let skel = '';                 // … that of the word being read
    let leds = null;               // cmd: the arguments that begin with a `"`, by index — start takes the first such as its title
    let led = false;               // … the word being read began with one

    const begin = () => { if (start < 0) start = i; };
    /** What opens here behind `name()` or `function name` is the body of a function: it runs when the function is called, with what holds then. */
    const body = () => { if (notes && (more?.headed || (i - start < 200 && (ps ? FUNCTION : DEFINES).test(src.slice(start, i))))) notes.lost = Math.min(notes.lost, out.length); };   // a header is short: a long command is not looked through
    const plain = (s) => {
      begin();
      if (ps && !open && PS_DASHED.test(s)) s = `-${s.slice(1)}`;              // PowerShell: `–Recurse` is the parameter -Recurse
      if (!open) dashed = s[0] === '-';
      if (cmd) skel += s;
      text += s; word += s; open = true; whole = false; i += s.length; end = i;
    };
    /** A quoted or escaped part: the shell reads nothing in it — and, for a word with an unquoted brace, where it stands. */
    const opaque = (blank, value, to) => {
      begin(); text += blank; whole = !open;
      if (!ps) { tail = word.length + value.length; if (curly >= 0) { (spans ??= [])[quoted] = word.length; spans[quoted + 1] = tail; quoted += 2; } }
      if (cmd) skel += '\0';
      word += value; open = true; bare = false; i = to; end = to;
    };
    const endWord = () => {
      if (!open) return;
      if (skip) { (redirects ??= []).push({ op: skip, target: word }); if (skip === '<<<') { fed += word; (feds ??= []).push(word); } skip = ''; if (cmd) between = ' '; }
      else if (bare && !args.length && KEYWORDS.has(word)) { start = -1; text = ''; }   // the command starts after the keyword
      else {
        if (curly >= 0 && expands(skeleton(word, curly, spans, quoted))) (braced ??= new Set()).add(args.length);
        if (cmd) {
          if (tail === word.length) (ended ??= new Set()).add(args.length);
          (gaps ??= [])[args.length] = between; between = ''; (skels ??= [])[args.length] = skel;
          if (led) (leds ??= new Set()).add(args.length);
        }
        if (!bare) (quotes ??= new Set()).add(args.length);
        if (began) (exprs ??= new Set()).add(args.length);
        if (ps) {                                                            // a colon parameter waits for the next argument (`-x: v`), but not as a value itself
          const param = bare && dashed && !dashdash && !awaits && colonParam(word, false);
          if (bare && word === '--' && !awaits) dashdash = true;
          awaits = param;
        }
        args.push(word);
      }
      word = ''; curly = -1; quoted = 0; tail = -1; open = false; bare = true; path = false; whole = false; dashed = false; skel = ''; led = false; began = false; contd = false;
    };
    /**
     * PowerShell: a token that began with a quoted string, `(…)`, `$(…)`, `@(…)`, `{…}` or `@{…}` ends where that closes — `"-f"a` is -f
     * and a, and a `<#`, `#` or `>` right behind it begins a comment or a redirection (the 7.4.6 parser) — unless `.`, `[` or `::` goes on
     * with it (`"a".Length`, `(Get-Item x).FullName`, `'a'[0]`).
     */
    const closed = () => { if (!/^(?:[.[]|::)/.test(src.slice(i, i + 2))) endWord(); };
    /**
     * PowerShell, behind a bare `--%` (PowerShell 3+, about_Parsing): the rest of the line goes to the program as written, up to a
     * line break (a CR too) or a `|` outside double quotes — its typographic ones as well — (`cmd /c --% echo "a|b"` prints "a|b");
     * `;` ends nothing there. PowerShell 7 also ends it at `&&` or `||` outside double quotes and runs what follows as its own
     * commands (the 7.4.6 parser); Windows PowerShell 5.1 has neither operator and hands that too to the program. Both are read:
     * the words end where PowerShell 7 ends them and what follows is read as commands, which only PowerShell 7 runs up to where
     * 5.1's text ends (`only`, one stretch however many --% texts it holds: the line's divergent span, notes.diverges); a line cmd runs
     * is also read whole, as 5.1 hands it (more.verbatim, read in flush) — once for a stretch: a `cmd --%` inside a text 5.1 already
     * hands on is no command under 5.1.
     * `--%` stays one of the words (a program is not handed it: cmdLine passes over it). cmd reads that text itself (cmdLine, then
     * this reader in cmd's way): its words are the text split at blanks. Any other program gets the words its C runtime makes of
     * it (programWords) — and, as it may be a batch shim, the text as written (more.shim, read in flush): 5.1's whole text, or PowerShell
     * 7's for a command that stands in a stretch 5.1 already hands on. The text begins behind all the whitespace that follows `--%`
     * (the 7.4.6 parser). Each text is looked through once: PowerShell 7's to its end, 5.1's end from legacyEnd.
     */
    // PowerShell reads the stop-parsing token by its value: a token that does not begin with a quote is one with escapes or quotes
    // inside (`` `--% ``, `-''-%`); `'--%'` is a string (the 7.4.6 parser) — and so is `'-'-%`, which ends at its closing quote.
    // A line continuation stays in the token (`` --%`<LF> ``, `` --`<LF>% `` are no stop), and the argument of a colon parameter
    // that waits for its value is that value (`-x: --%`). splitReadings may ask for a reading where none or every one stops.
    const stops = () => {
      if (!ps || word !== '--%' || !args.length || skip || !(i >= n || PS_TOKEN_ENDS.test(src[i]))) return false;
      STOPS.seen += 1;
      const stop = STOPS.mode ? STOPS.mode === 'always' : !whole && !contd && end === i && !awaits;
      if (stop) STOPS.stopped += 1;
      return stop;
    };
    const verbatim = () => {
      const toCmd = args.some((w) => commandName(w) === 'cmd');
      endWord();
      stopped = args.length - 1;
      PS_BLANK.lastIndex = i;
      if (PS_BLANK.test(src)) i = PS_BLANK.lastIndex;
      let stop = i;                // where PowerShell 7 ends the text: a line break, or a | or the first && outside double quotes (a || is a | already)
      let inside = false;
      for (; stop < n; stop += 1) {
        const ch = src[stop];
        if (ch === '\n' || ch === '\r') break;
        if (PS_DOUBLES.has(ch)) inside = !inside;
        else if (!inside && (ch === '|' || (ch === '&' && src[stop + 1] === '&'))) break;
      }
      const rest = src.slice(i, stop).trimEnd();
      const raw = rest.split(/\s+/).filter(Boolean);
      const words = toCmd ? raw : programWords(rest);
      for (const w of words) args.push(w);
      if (raw.length) { text += ` ${raw.join(' ')}`; end = i + rest.length; }
      (more ??= {}).shim = only && i < only.to ? rest : src.slice(i, legacyEnd(i)).trimEnd();
      if (src[stop] === '&') {
        const to = legacyEnd(i);
        if (only && stop < only.to) only.to = Math.max(only.to, to);           // inside a stretch 5.1 hands on already
        else {
          if (toCmd) (more ??= {}).verbatim = { count: words.length, whole: src.slice(i, to).split(/\s+/).filter(Boolean) };
          only = { from: stop, to };
          if (notes) notes.diverges = true;
        }
      }
      i = stop;
    };
    const flush = (sep) => {
      endWord();
      // `{ a; b; } | c`, `( a; b ) 2>&1 | c`: the last segment says how many the piped group holds.
      const piped = sep === '|' && group >= 0 && (start < 0 || !args.length);
      if (start >= 0) {
        const raw = src.slice(start, end);
        let shortened = false;     // cmd: the program's name is a first word cmd ended at a `,`, `;` or `=` (cmdWords)
        let unsure = false;        // … or the command stands behind a start switch start /? does not name, or a name cmd ended at a `/` (cmdName)
        if (cmd) { (gaps ??= [])[args.length] = between; ({ args, braced, quotes, shortened, unsure } = cmdName(args, braced, quotes, { ended, gaps, skels, leds })); }
        const words = ps && raw[0] === '$' ? behind(raw, args) : args;
        const by = args.length - words.length;
        if (quotes && words !== args) quotes = new Set([...quotes].filter((k) => k >= by).map((k) => k - by));
        if (exprs && words !== args) exprs = new Set([...exprs].filter((k) => k >= by).map((k) => k - by));
        const seg = segment(raw, text, words, sep, heredoc, sub, redirects ?? [], fed, notes, { ps, cmd, beside, braced, feds, quotes, exprs, stop: stopped >= 0 ? stopped - by : -1 });
        LINES.set(seg, lineAt(start));
        // Those rules are read from cmd /? and ReactOS, not measured on cmd.exe: what such a command runs is read, and claimed by no reading (ONE).
        if (shortened || unsure) ONE.add(seg);
        if (more?.split) { seen(seg).after = more.split; if (!ps) seg.cond = true; }
        if (out.length > opened) seen(seg).holds = out.slice(opened);
        if (docs) for (const doc of docs) { if (doc.body === null) doc.seg = seg; else feed(seg, doc.body); }
        // `a > >(b)` and `b < <(a)` stand where `a | b` would: what a prints reaches b. Behind a group (`{ …; } > >(b)`) that is what all of it prints.
        const sinks = more?.sinks;
        const sources = more?.sources;
        if (sinks) { const from = args.length || group < 0 ? [seg] : out.slice(Math.max(group, opened - PIPED_MAX), opened); if (from.length) for (const head of sinks) (seen(head).fed ??= []).push(from); }   // `{ } > >(b)`: nothing
        if (sources) for (let k = 0; k < sources.length; k += 2) (seen(seg).fed ??= []).push(out.slice(Math.max(sources[k], sources[k + 1] - PIPED_MAX), sources[k + 1]));
        out.push(seg);
        mine ??= seg;
        if (notes) {
          notes.shells.push(own); notes.pre.push(prev);
          if (!seg.argv.length && args.length && args.every((w) => ASSIGNMENT.test(w))) notes.sets.set(seg, args);
          // A loop or a branch is one command of the list it stands in, whatever `;` it holds: behind its end that list goes on from where it began.
          if (OPENS.test(seg.raw)) { outer.push(since); since = out.length - 1; } else if (outer.length && CLOSES.has(seg.argv[0])) since = outer.pop();
        }
        if (piped) seg.group = out.length - group;
        // A heredoc or here-string the pipeline began with reaches the command at its end (`sort <<'X' | sh`): a shell
        // that reads its script from stdin runs it here, as it would run the script of `sh -c`.
        const head = prev === '|' && lead ? lead : seg;
        if (head === seg) { lead = seg; leads = docs; }
        else if (sep !== '|' && !ps && SHELLS.has(seg.argv[0]) && readsStdin(seg.argv)) {
          if (hops >= MAX_HOPS) { if (head.stdin || leads) CUT.add(out); }
          else {
            const script = notes ? { up: own, at: null } : own;
            if (leads) for (const doc of leads) doc.script = script;             // a body still to come is read where it is found
            if (head.stdin) read(head.stdin, false, hops + 1, true, out, script, notes, '', LINES.get(head), true);
          }
        }
        const handed = inline(seg.argv, ps, stopAt(seg));
        if (handed && hops >= MAX_HOPS) CUT.add(out);
        else if (handed && !handed.cmd) read(handed.src, handed.ps, hops + 1, true, out, notes && !handed.same ? { up: own, at: null } : own, notes, handed.same ? prev : '', LINES.get(seg), true);
        else if (handed) {
          // The lines cmd may be given: the likeliest (src), and as another host builds it or with its quotes kept (cmdLine), as Windows
          // PowerShell 5.1 hands it all of a --% text (verbatim). Each is read as cmd reads it — and, before that and at the same hop, by the
          // POSIX reader, as 0.5.0 read cmd's line (whose text is read too: legacy): from Git Bash cmd often starts MSYS programs, whose
          // runtime takes `'` as a quote as well, and another host may hand the line to a POSIX shell. So the gate asks wherever 0.5.0
          // asked and wherever any reading asks; what the line is evidence of is cmd's reading of the likeliest line alone (ONE).
          const lines = [handed.src, ...handed.alts];
          const whole = more?.verbatim && cmdLine([...seg.argv.slice(0, seg.argv.length - more.verbatim.count), ...more.verbatim.whole], ps, stopAt(seg));
          if (whole) for (const line of whole) if (!lines.includes(line)) lines.push(line);
          const texts = handed.legacy === null ? [] : [handed.legacy];
          for (const line of lines) if (!texts.includes(line)) texts.push(line);
          const take = (text, asCmd, one) => {
            const was = out.length;
            read(text, false, hops + 1, true, out, notes ? { up: own, at: null } : own, notes, '', LINES.get(seg), true, asCmd, !asCmd);
            if (one) for (let k = was; k < out.length; k += 1) ONE.add(out[k]);
          };
          for (const text of texts) take(text, false, true);
          lines.forEach((line, k) => take(line, true, k > 0));
        }
        // PowerShell hands a native program a command line its C runtime splits again (programWords). Windows PowerShell 5.1 and
        // PowerShell 7.0–7.2 build it the Legacy way (legacyArg), where a `"` of a value is a quote again: `'"-f"'` reaches git as -f.
        // That reading is read too (ONE) where it differs — not for what PowerShell runs itself (a cmdlet or function, Verb-Noun with
        // an approved verb, or an alias of one, a statement), nor for cmd (cmdLine builds its line); a script block or an expression is
        // no text the program is handed. The command holds what that reading runs, one level in, so that a pipe it stands at the head
        // of still runs from it to the next command. 7.3+ hands most programs their values as they are.
        // A native program may also be a batch shim (az.cmd, gcloud.cmd, npm.cmd) — a name says nothing about that —, whose command
        // line cmd reads again (Microsoft Learn, "Considerations for running the Azure CLI in a PowerShell scripting language"): there a
        // `<`, `>`, `&`, `|` or `^` the Legacy line holds outside its quotes is cmd's (`az group delete>out.txt` redirects, `az 'a&b'`
        // runs b). That line is the name, the values before a `--%` as Legacy writes them — but for an expression's, which is no text
        // on the line (exprs) — and the text behind it as written (more.shim): where a value or that text holds one, the line is read as
        // cmd reads it too, at the same hop (ONE), held like the other. Whether a check's status reaches the end is not read there:
        // the line does not say whether a batch file runs, and a filter's `|` (`dotnet test --filter "A|B"`) would mask ordinary runs.
        const name = seg.argv[0] ?? '';
        if (ps && !cmd && hops < MAX_HOPS && !PS_OWN.has(name) && !/^[?%]$/.test(name) && !verbNoun(name) && !PS_STATEMENT.test(name)) {
          const stop = stopAt(seg);                                            // the words behind a `--%` are the program's already
          const values = stop > 0 ? seg.argv.slice(1, stop) : seg.argv.slice(1);
          const other = (text, asCmd, beside = false) => {
            const was = out.length;
            read(text, false, hops + 1, true, out, notes ? { up: own, at: null } : own, notes, '', LINES.get(seg), true, asCmd, beside);
            const held = seen(seg).holds;
            for (let k = was; k < out.length; k += 1) { ONE.add(out[k]); held.push(out[k]); }
          };
          const exprs = SEEN.get(seg)?.exprs ?? NONE;
          const texts = exprs.size ? values.filter((w, k) => !exprs.has(k + 1)) : values;
          if (texts.some((w) => w.includes('"'))) {
            const words = programWords(values.map(legacyArg).join(' '));
            if (words.length !== values.length || words.some((w, k) => w !== values[k])) other([name, ...words, ...(stop > 0 ? seg.argv.slice(stop) : [])].map((w) => `'${w.replace(/'/g, "'\\''")}'`).join(' '), false);
          }
          const shim = more?.shim ?? '';
          if (texts.some((w) => CMD_META.test(w)) || CMD_META.test(shim)) {
            const line = (shim ? [...texts.map(legacyArg), shim] : texts.map(legacyArg)).join(' ');
            if (bareMeta(line)) {
              if (shim) other(`"${name}" ${line}`, false, true);             // a line with a --% text is read beside as well, as every line `cmd --%` is given
              other(`"${name}" ${line}`, true);
            }
          }
        }
        // What only PowerShell 7 runs — the divergent span of a --% text, from its && to where 5.1's text ends — is claimed by no reading:
        // 5.1's cmd runs that text too, but what cmd's reading of it holds says neither where cmd runs it nor whether it gets that far.
        claimed(start, opened);
      } else if (sep && out.length) {
        const last = out.at(-1);
        if (!last.sep) last.sep = sep;                                                 // `( a ) && b`: the operator belongs to what came before
        if (piped && out.length > group) last.group = out.length - group;
        if (notes && group >= 0 && out.length > group && sep !== '&&' && sep !== '|') notes.ends.set(last, own);   // `a && ( b ); c`: behind b a chain of this shell ends
      }
      // The operator before the next command — a line break after `&&` leaves it `&&`. In a list that runs only if a
      // chain gets to it, a command after `;` may not have run either: it is told like one after `||`.
      if (sep && (start >= 0 || group >= 0)) {
        prev = (sep === ';' || sep === '&') && (before === '&&' || before === '||') ? '||' : sep;
        if (sep !== '|') lead = null;                                                   // … and the pipeline has ended
      }
      // `;` and `&` end a list of `&&` and `||` — and `&` sends all of it to the background, not only its last command.
      if ((sep === ';' || sep === '&') && (start >= 0 || group >= 0)) {
        if (sep === '&' && notes && out.length > since) { const lists = notes.back.get(out[since]); if (lists) lists.push(own, out.at(-1)); else notes.back.set(out[since], [own, out.at(-1)]); }
        since = out.length;
      }
      start = -1; text = ''; args = []; awaits = false; dashdash = false; stopped = -1; heredoc = false; skip = ''; redirects = null; fed = ''; feds = null; braced = null; quotes = null; exprs = null; ended = null; gaps = null; between = ''; skels = null; leds = null; docs = null; group = -1;
      more = null;
      opened = out.length;
    };

    while (i < limit) {
      if (stops()) { verbatim(); continue; }                                 // a `--%` that an escape or a quote ended (`` --`% ``, `--'%'`)
      runs.lastIndex = i;
      const run = runs.exec(src);
      if (run) {
        // PowerShell ends `--%` at a `,` too (PS_TOKEN_ENDS), where its text begins (`--%,echo a & …`, `` `--%,echo a & … ``)
        const need = 3 - word.length;
        const cut = ps && !whole && need > 0 && '--%'.startsWith(word) && run[0][need] === ',' && run[0].startsWith('--%'.slice(word.length));
        plain(cut ? run[0].slice(0, need) : run[0]);
        if (stops()) verbatim();
        continue;
      }
      const c = src[i];
      const next = src[i + 1];
      if (ps && c === '\r' && next === '\n') { i += 1; continue; }          // PowerShell: CR LF is one line break, and a lone CR is one too
      const nl = c === '\n' || (ps && c === '\r');
      // `name()` or `function name` may have its body on a later line, behind blank lines and comments: those are blanks
      // then, and the reader goes straight to the body — so that a long run of them is read once.
      if (nl && start >= 0 && !skip && !pending.length) {
        const cut = note > start ? note : i;                                   // the header, without a comment that ends its line
        const to = cut - start < 200 && (ps ? PS_HEADER : HEADER).test(src.slice(start, cut)) ? bodyAt(src, i, ps) : -1;
        if (to >= 0) { endWord(); text += ' '; (more ??= {}).headed = (ps ? FUNCTION : DEFINES).test(src.slice(start, cut)); more.leapt = true; note = -1; i = to; continue; }
      }
      if (nl) {
        note = -1;
        flush(';');
        const newline = i;
        const had = out.length;
        let at = i;
        for (const doc of pending.splice(0)) {                                 // heredoc bodies start here and are text, not commands
          const t = terminator(doc.word, at);
          if (t < 0) continue;
          const was = out.length;
          if (doc.expands) expansions(at + 1, t, level, own);
          if (doc.seg && out.length > was) { const held = seen(doc.seg).holds; for (let k = was; k < out.length; k += 1) held.push(out[k]); }   // `$(…)` in its body: its command holds that too
          const body = src.slice(at + 1, t);                                   // not a command, but what its command will read
          if (doc.seg) feed(doc.seg, body); else doc.body = body;
          if (doc.script) read(body, false, hops + 1, true, out, doc.script, notes, '', lineAt(at + 1), fixed);   // … unless a shell at the end of its pipeline runs it
          const eol = src.indexOf('\n', t);
          at = eol < 0 ? n : eol;
        }
        if (since === had) since = out.length;                                 // a script read here is no command of the list that follows
        opened = out.length;                                                   // … nor anything the next command holds
        i = at > newline ? at : newline + 1;
        continue;
      }
      const blank = ps ? PS_BLANK : BLANK;
      blank.lastIndex = i;
      if (blank.test(src)) { endWord(); if (start >= 0) text += ' '; if (cmd) between += ' '; i = blank.lastIndex; continue; }
      switch (c) {
        case ';':
          if (cmd) { endWord(); if (start >= 0) text += ' '; between += c; } else flush(';');
          i += 1;
          break;
        case ',': case '=': {                                                  // only cmd's words stop at them (CMD_PLAIN)
          if (!cmd) { plain(c); break; }
          let to = i;
          while (src[to] === '=') to += 1;
          endWord();
          if (start >= 0) text += ' ';
          if (to - i >= 2) { plain(src.slice(i, to)); endWord(); } else { between += c; i += 1; }   // `a==b`: the `==` of `if` is a word of its own
          break;
        }
        case '&':
          if (next === '&') { flush('&&'); i += 2; break; }
          if (next !== '>' || cmd) { flush('&'); i += 1; break; }
          endWord(); begin();                                                  // &> and &>> redirect, they do not background
          { const to = i + (src[i + 2] === '>' ? 3 : 2); skip = src.slice(i, to); text += skip; i = to; end = to; }
          break;
        case '|':
          if (next === '|') { flush('||'); i += 2; } else { flush('|'); i += next === '&' ? 2 : 1; }
          break;
        case '<':
          if (ps && !open && next === '#') {                                     // PowerShell's block comment: to the next `#>` (an unclosed one to the end), a blank
            const close = dead.has('<#') ? -1 : src.indexOf('#>', i + 2);
            if (close < 0) dead.add('<#');
            if (start >= 0) text += ' ';
            i = close < 0 ? n : close + 2;
            break;
          }
          if (!ps && !cmd && !math && next === '<' && src[i + 2] !== '<') {            // <<< is a here-string: the next line is a command again
            HEREDOC_WORD.lastIndex = i + 2;
            const m = HEREDOC_WORD.exec(src);
            const word = m ? m[1] ?? m[2] ?? m[4] : '';
            if (m && terminator(word, HEREDOC_WORD.lastIndex) >= 0) {
              const doc = { word, expands: m[3] === '', seg: null, body: null };   // a quoted or escaped delimiter: the body is taken as it is
              endWord(); begin(); heredoc = true; text += ' '; pending.push(doc); (docs ??= []).push(doc); i = HEREDOC_WORD.lastIndex; end = i;
              break;
            }
          }
          // falls through
        case '>': {
          if (next === '(' || math) { plain(c); break; }                       // <(cmd) and >(cmd): the `(` reads the command
          // 2> — the digit names a descriptor (PowerShell: `*>` all of them). A long PowerShell word is none, and is not tested:
          // a word that grows by a character at each `>` (below) would be flattened to be tested, once per character.
          const stream = open && bare && (ps ? word.length < 10 && PS_STREAM.test(word) : /^\d+$/.test(word));
          // PowerShell: inside a word a character — but `>` behind a quoted string begins a token of its own (`"a">b`)
          if (ps && open && (c === '<' || !(stream || whole))) { plain(c); break; }
          if (stream) { word = ''; skel = ''; open = false; } else endWord();
          begin();
          let to = i + 1;
          while (src[to] === '<' || src[to] === '>') to += 1;
          if (src[to] === '&' || (c === '>' && src[to] === '|')) to += 1;
          skip = src.slice(i, to); text += skip; i = to; end = to;
          break;
        }
        case '(': {
          if (level >= MAX_DEPTH) { CUT.add(out); plain(c); break; }
          // `case x in (x) cmd;; esac`: a pattern may open with a parenthesis of its own, read as if it were not there.
          if (!ps && start >= 0 && args[0] === 'case' && (open ? args.length === 2 && bare && word === 'in' : args.length === 3 && args[2] === 'in')) { endWord(); i += 1; break; }
          // A parenthesis inside arithmetic groups, and `((` may open arithmetic; `$(` inside arithmetic is a command again.
          const inner = !ps && !cmd && (math && src[i - 1] !== '$' ? true : next === '(' && arithmetic(src, closes ??= closers(src), i));
          const inside = notes ? { up: own, at: null } : own;
          // (( n++ )), if (( … )), for (( … )): arithmetic that is a command assigns in this shell, and nobody follows what.
          if (notes && inner && !math && src[i - 1] !== '$') notes.lost = Math.min(notes.lost, out.length);
          if (start < 0) { const count = out.length; const at = i; i += 1; list(')', sub, level + 1, inner, inside, ''); group = count; opened = out.length; claimed(at, count); }   // a subshell: its commands are commands of this list
          else {
            // `a > >(b)`, `b < <(a)`: a process substitution that is the target of a redirection stands where a pipe would.
            const into = !ps && skip !== '' && open && bare && (word === '>' ? skip.includes('>') : word === '<' && skip === '<');
            const lead = ps && (!open || (bare && (word === '$' || word === '@' || (dashed && colonParam(word, true)))));   // PowerShell: `(…)`, `$(…)`, `@(…)` began the token, or is the value of a `-Name:`
            if (ps && (!open || (bare && (word === '$' || word === '@')))) began = true;
            const from = i;
            const fn = !ps && defining(src, start, i, more?.headed);
            body();
            const was = out.length;
            i += 1;
            const head = list(')', true, level + 1, inner, inside, '');
            opaque('()', src.slice(from, i), i);
            if (lead) closed();
            if (into && out.length > was) { if (word[0] === '>') ((more ??= {}).sinks ??= []).push(head ?? out[was]); else ((more ??= {}).sources ??= []).push(was, out.length); }
            if (cutHere(src, ps, i, fn && !/^\(\s*\)$/.test(src.slice(from, i)), from, start, prev, group, more?.leapt)) { flush(';'); more = { split: out.at(-1) }; }   // `function f()`: an empty pair is the header's
          }
          break;
        }
        case ')':
          flush(''); i += 1;
          if (closer === ')') return mine;
          break;
        case '{': {
          // POSIX: {} {a,b} ${x} are words, and a group needs a blank after its brace — but right behind a function's
          // `name()` none is needed before it: `f(){ …; }`. PowerShell: a script block needs none — `if ($x) {rm -r src}`
          // — and only ${name} and @{ … } are something else.
          const header = !ps && open && src[i - 1] === ')' && i - start < 200 && HEADER.test(src.slice(start, i));
          const literal = ps ? src[i - 1] === '$' || src[i - 1] === '@' : (open && !header) || !(next === undefined || /\s/.test(next));
          if (literal || level >= MAX_DEPTH) {
            if (!literal) CUT.add(out);
            if (ps && bare && (!open || word === '@' || word === '$')) began = true;          // `@{ … }`, `${` with no end, or a script block read no further
            if (ps) { if (literal && src[i - 1] === '@' && bare && word === '@') (hashes ??= []).push(braces); braces += 1; }   // `@{ … }` began the token
            else if (curly < 0) {
              curly = Math.max(word.length - 1, 0);
              if (word.length && tail === word.length) { (spans ??= [])[quoted] = curly; spans[quoted + 1] = curly + 1; quoted += 2; }   // `"$"{a,b}`: the character before it is quoted
            }
            plain(c);
          }
          else if (start < 0) { const count = out.length; const at = i; i += 1; list('}', sub, level + 1, false, own, prev); group = count; opened = out.length; claimed(at, count); }   // a group runs in the shell it stands in
          else {                                                               // a script block handed to a command, a function's body
            if (header) endWord();
            const lead = ps && !open;                                          // PowerShell: the script block began the token, which ends at its `}`
            if (lead) began = true;
            const from = i;
            const fn = !ps && defining(src, start, i, more?.headed);
            body();
            i += 1;
            list('}', true, level + 1, false, notes ? { up: own, at: null } : own, '');
            opaque('{}', src.slice(from, i), i);
            if (lead) closed();
            if (cutHere(src, ps, i, fn, from, start, prev, group, more?.leapt)) { flush(';'); more = { split: out.at(-1) }; }
          }
          break;
        }
        case '}':
          if (braces > 0) { braces -= 1; plain(c); if (hashes?.at(-1) === braces) { hashes.pop(); closed(); } break; }
          if ((ps && closer === '}') || (!open && (next === undefined || /[\s;&|)]/.test(next)))) {
            if (closer === '}') { flush(''); i += 1; return mine; }
            if (start < 0) { i += 1; break; }
          }
          plain(c);
          break;
        case '"': case "'": case '\u2018': case '\u2019': case '\u201a': case '\u201b': case '\u201c': case '\u201d': case '\u201e': {
          // q: the kind of quote — PowerShell's typographic ones are its single and double quotes (PS_PLAIN); a POSIX shell
          // reads them as letters, and PLAIN takes them before they get here.
          if (cmd) {                                                           // cmd: to the next `"`, with nothing in it read — no escape, no substitution
            const close = dead.has(c) ? -1 : src.indexOf(c, i + 1);
            if (close < 0) { dead.add(c); plain(c); } else { if (!open) led = true; opaque('""', src.slice(i + 1, close), close + 1); }
            break;
          }
          const q = c === "'" || c === '"' ? c : c <= '\u201b' ? "'" : '"';
          // PowerShell: the string began the token, or is the value of a `-Name:` — then the token ends where it closes (closed())
          const lead = ps && (!open || (bare && ((dashed && colonParam(word, false)) || (src[i - 1] === '@' && (word === '@' || (dashed && colonParam(word, true)))))));
          const ends = () => { if (lead) closed(); };
          if (ps && src[i - 1] === '@' && !dead.has(`@${q}`)) {
            HERE_STRING.lastIndex = i + 1;
            if (HERE_STRING.test(src)) {
              const from = HERE_STRING.lastIndex;
              let close = -1;
              if (q === "'") { PS_HERE_END.lastIndex = from - 1; close = PS_HERE_END.exec(src)?.index ?? -1; }   // @'…'@: the first line that begins with '@
              else {
                // @"…"@ runs each $(…) in it, as "…" does: a backtick escapes the next character (a line break too), `${…}` is a name, and it
                // ends at the first line — behind a line feed or a lone CR — that begins with "@ outside them (the 7.4.6 parser); one inside a
                // $(…) is a here-string of its own.
                const at = i;
                const kept = [out.length, pending.length];
                quoting += 1;
                for (let j = from - 1; j < n;) {
                  const ch = src[j];
                  if ((ch === '\n' || ch === '\r') && PS_DOUBLES.has(src[j + 1]) && src[j + 2] === '@') { close = j; break; }
                  if (ch === escape) j += 2;
                  else if (ch === '$' && src[j + 1] === '{' && !dead.has('${')) { const to = closing(j + 2, '}', '`'); if (to < 0) { dead.add('${'); j += 1; } else j = to + 1; }
                  else if (ch === '$' && src[j + 1] === '(' && level < MAX_DEPTH) { i = j + 2; list(')', true, level + 1, false, notes ? { up: own, at: null } : own, ''); j = i; }
                  else if (ch === '$' && src[j + 1] === '(') { CUT.add(out); j += 1; }
                  else j += 1;
                }
                quoting -= 1;
                i = at;
                if (close < 0 && quoting > 0) { dead.add(`@${q}`); i = n; break; }   // the string this one sits in cannot end either
                if (close < 0) { out.length = kept[0]; if (notes) { notes.shells.length = kept[0]; notes.pre.length = kept[0]; if (notes.lost > kept[0]) notes.lost = Infinity; } pending.length = kept[1]; }
              }
              if (close >= 0) {
                if (lead && word.endsWith('@')) word = word.slice(0, -1);      // the argument is the here-string's value, without the `@` that opens it
                const value = src.slice(from, Math.max(from, src[close] === '\n' && src[close - 1] === '\r' ? close - 1 : close));   // the line break before its end is not its value
                opaque('""', q === '"' ? value.replace(/`([\s\S])/g, (m, ch) => PS_ESCAPES[ch] ?? ch) : value, close + 3);   // @"…"@ takes escapes, @'…'@ none
                ends();
                break;
              }
              dead.add(`@${q}`);                                               // no end: `@` and a string of the other kind
            }
          }
          let close = -1;
          if (q === "'") {
            if (dead.has(q)) close = -1;
            else if (ps) {                                                     // PowerShell: two single quotes in a row are one quote of the string
              for (let j = i + 1; ; j = close + 2) { PS_SINGLES.lastIndex = j; close = PS_SINGLES.exec(src)?.index ?? -1; if (close < 0 || !PS_SINGLE.test(src[close + 1] ?? '')) break; }
            } else close = src.indexOf(c, i + 1);
          } else if (!dead.has(q)) {
            // Inside double quotes `$(…)` and backticks still run commands, with quotes and heredocs of their own:
            // git commit -m "$(cat <<'EOF' … EOF)" is one string, and its body is never read as commands.
            const at = i;
            const kept = [out.length, pending.length];
            let j = i + 1;
            quoting += 1;
            while (j < n && (ps ? !PS_DOUBLES.has(src[j]) || PS_DOUBLES.has(src[j + 1]) : src[j] !== c)) {
              if (src[j] === escape || (ps && PS_DOUBLES.has(src[j]))) j += 2;   // PowerShell: two double quotes in a row are one quote of the string
              else if (ps && src[j] === '$' && src[j + 1] === '{' && !dead.has('${')) { const to = closing(j + 2, '}', '`'); if (to < 0) { dead.add('${'); j += 1; } else j = to + 1; }   // `${…}`: a name, quotes and all
              else if (src[j] === '$' && src[j + 1] === '(' && level < MAX_DEPTH) { i = j + 2; list(')', true, level + 1, !ps && src[i] === '(' && arithmetic(src, closes ??= closers(src), j + 1), notes ? { up: own, at: null } : own, ''); j = i; }
              else if (src[j] === '$' && src[j + 1] === '(') { CUT.add(out); j += 1; }
              else if (src[j] === '`') { const to = backticks(j, own); j = to < 0 ? j + 1 : to + 1; }
              else j += 1;
            }
            quoting -= 1;
            if (j < n) { i = at; close = j; }
            // No end in sight. The string this one sits in cannot end either: unwind to the outermost, which starts over once.
            else if (quoting > 0) { dead.add(q); i = n; break; }
            else { out.length = kept[0]; if (notes) { notes.shells.length = kept[0]; notes.pre.length = kept[0]; if (notes.lost > kept[0]) notes.lost = Infinity; } pending.length = kept[1]; i = at; }
          }
          // An unbalanced quote hides nothing: it is read as a character and the rest is still commands.
          if (close < 0) { dead.add(q); plain(c); break; }
          let value = src.slice(i + 1, close);
          if (ps) value = q === '"' ? value.replace(PS_DOUBLE_ESCAPE, (m, ch, dq) => (ch === undefined ? dq : PS_ESCAPES[ch] ?? ch)) : value.replace(PS_SINGLE_PAIR, '$1');
          else if (q === '"' && value.includes(escape)) value = value.replace(/\\([\\"$`\n])/g, (m, ch) => (ch === '\n' ? '' : ch));
          opaque('""', value, close + 1);
          ends();
          break;
        }
        case '$':
          if (ps && next === '{' && !dead.has('${')) {                         // PowerShell: `${…}` is one name up to its `}`, whatever stands in it (a backtick escapes)
            const close = closing(i + 2, '}', '`');
            if (close >= 0) { if (!open) began = true; begin(); const name = src.slice(i, close + 1); text += name.replace(/\s+/g, ' '); word += name; open = true; whole = false; i = close + 1; end = i; break; }
            dead.add('${');
          }
          if (!ps && next === "'" && !dead.has("$'")) {                        // $'…' is a quote that takes backslash escapes
            const close = closing(i + 2, "'", '\\');
            if (close >= 0) { opaque('$""', ansiC(src.slice(i + 2, close)), close + 1); break; }
            dead.add("$'");
          }
          plain(c);
          break;
        case '`': {
          if (ps) {                                                            // PowerShell's escape character
            if (next === '\n' || (next === '\r' && src[i + 2] === '\n')) { if (start >= 0) text += ' '; if (open) contd = true; i += next === '\n' ? 2 : 3; }
            else if (next === undefined) plain(c);
            else { begin(); text += c + next; word += next; open = true; bare = false; whole = false; i += 2; end = i; }
            break;
          }
          const close = backticks(i, own);
          if (close < 0) plain(c); else opaque('``', src.slice(i, close + 1), close + 1);
          break;
        }
        case '\\':
          // `\;` still ends the command: `find … -exec … \;` loses nothing by it, and a Windows path
          // that ends in a backslash must not swallow the command after it.
          if (ps || next === undefined || next === ';') plain(c);
          else if (next === '\n' || (next === '\r' && src[i + 2] === '\n')) { if (start >= 0) text += ' '; i += next === '\n' ? 2 : 3; }
          // .\gradlew and C:\tools\x.exe are Windows paths whichever shell reads them: nobody escapes a letter there.
          else if ((path || (open && bare && WINDOWS_ROOT.test(word))) && PATH_PART.test(next)) { path = true; plain(c); }
          else {
            begin(); text += c + next;
            tail = word.length + 1;
            if (curly >= 0) { (spans ??= [])[quoted] = word.length; spans[quoted + 1] = tail; quoted += 2; }
            word += next; open = true; bare = false; i += 2; end = i;
          }
          break;
        case '^':                                                              // cmd's escape (only cmd's words stop at it)
          // Before a blank, an operator or the end it is dropped and what follows keeps its meaning: each side of a pipe is read
          // again by a cmd of its own, which takes `^&` for `&`. Before anything else it makes that character a plain one.
          if (next === undefined || /[\s;&|<>()]/.test(next)) i += 1;
          else { begin(); text += c + next; tail = word.length + 1; word += next; skel += next; open = true; bare = false; i += 2; end = i; }   // a program's runtime sees the character
          break;
        case '#':
          if (open) plain(c);
          else {                                                               // a comment runs to the end of its line and no further
            let eol = -1;
            if (ps) { PS_LINE_END.lastIndex = i; eol = PS_LINE_END.exec(src)?.index ?? -1; } else eol = src.indexOf('\n', i);
            note = i; i = eol < 0 ? n : eol;
          }
          break;
        default: plain(c);
      }
    }
    flush('');
    return mine;
  };

  list(null, nested, 0, false, shell, first);
}

/**
 * PowerShell: `$out = git push -f` runs git push — the words of the command behind an assignment. An
 * expression there (a string, a number, a variable, `(…)`, `@(…)`, `[type]…`) runs none: the words stay as they are.
 */
function behind(raw, args) {
  const m = PS_SET.exec(raw);
  if (!m || !/^[ \t]*[A-Za-z_.\\/]/.test(raw.slice(m[0].length))) return args;
  let head = m[0].replace(/\s+/g, '');                  // `$out`, `=` — as one word or two, and `$out=git` is one word with the command's name
  let k = 0;
  while (head && k < args.length && args[k] && head.startsWith(args[k])) { head = head.slice(args[k].length); k += 1; }
  const rest = args.slice(k);
  if (head) { if (!rest[0]?.startsWith(head)) return args; rest[0] = rest[0].slice(head.length); }
  return rest;
}

/**
 * `notes`: the reader's notes for analyzeCommand, or null — a segment whose command a launcher runs without waiting for it goes into notes.detached.
 * `more`: what the reader saw that the segment's fields do not hold — ps: PowerShell · cmd: a line cmd runs, read as cmd reads
 * it · braced: the arguments whose braces the shell expands · feds: the here-strings one by one · quotes: the arguments that hold
 * a quoted or escaped part · exprs: PowerShell's arguments that began with an expression (`(…)`, `$(…)`, `@(…)`, `{…}`, `@{…}`, `${…}`).
 * Kept apart for the gate (see bodies(), braced(), printed(), quotedWords(), readAs()) and for the Legacy reading (flush).
 */
function segment(raw, plain, args, sep, heredoc, sub, redirects, stdin, notes, more) {
  // The reader writes every blank as one space, so a text without a space is a single word with no prefix to strip.
  const text = plain.includes(' ') ? plain.trimEnd().replace(PREFIXES, '').trim() : plain;
  const words = text.includes(' ') ? text.split(' ').filter(Boolean) : text ? [text] : [];
  const { argv, cond, detached, from, assigns, ran, split } = launch(args);
  const seg = { raw, text, words, argv, cond, redirects, stdin, sep, heredoc, sub };
  if (assigns.length) seen(seg).assigned = assigns;
  if (ran.length) seen(seg).launchers = ran;
  if (split.size) seen(seg).split = split;
  if (detached && notes) notes.detached.add(seg);
  if (more.feds) for (const body of more.feds) seen(seg).bodies.push(body);
  const head = argv.length ? from[0] : args.length;                        // where the command itself stands in args (-1: split out of one of them)
  if (head !== 0) seen(seg).stepped = head > 0 ? args.slice(0, head) : args;
  if (more.braced) {
    const marks = new Set();
    for (let k = 1; k < from.length; k += 1) if (more.braced.has(from[k])) marks.add(k);
    if (marks.size) seen(seg).braced = marks;
  }
  if (more.quotes) {
    const marks = new Set();
    for (let k = 0; k < from.length; k += 1) if (more.quotes.has(from[k])) marks.add(k);
    if (marks.size) seen(seg).quoted = marks;
  }
  if (more.exprs) {
    const marks = new Set();
    for (let k = 0; k < from.length; k += 1) if (more.exprs.has(from[k])) marks.add(k);
    if (marks.size) seen(seg).exprs = marks;
  }
  if (more.stop >= 0) { const k = from.indexOf(more.stop); if (k > 0) seen(seg).stop = k; }
  if (more.cmd) READ_AS.set(seg, 'cmd'); else if (more.ps) READ_AS.set(seg, 'powershell'); else if (more.beside) READ_AS.set(seg, 'beside');
  // PowerShell: a string standing alone in a pipeline (`'…' | bash`, a here-string, whose value has no `@` left) is what it hands on, one line for each item.
  if (more.ps && /^@?['"\u2018-\u201e]/.test(raw)) {
    const said = [];
    args.forEach((w, k) => { const v = k === 0 && raw[0] === '@' && !PS_HERE_START.test(raw) ? w.slice(1) : w; said.push(v.replace(/,$/, '')); if (v.includes(',')) for (const part of v.split(',')) said.push(part); });
    seen(seg).said = said;
  }
  return seg;
}

/** The line of the command string each segment starts on (see lineOf). */
const LINES = new WeakMap();
/**
 * The line (from 0) of the command string a segment starts on — a heredoc body or a comment above it is a line of its own,
 * a line continued with `\` is the line it began on. One read out of the line's own text (backticks, a heredoc a shell runs)
 * stands where it is written; one read out of text the shell put together (`sh -c "…"`, a here-string a shell reads), on the
 * line of the command that hands it over. null for a segment splitCommand did not make.
 */
export const lineOf = (seg) => LINES.get(seg) ?? null;

// What the reader saw of a segment beyond its fields — kept apart, so that a segment has the same fields for everyone who reads it.
const SEEN = new WeakMap();
const seen = (seg) => { let s = SEEN.get(seg); if (!s) { s = { bodies: [], braced: NONE, quoted: NONE, exprs: NONE, said: null, stepped: [], assigned: NO_LISTS, launchers: NO_LISTS, split: NONE, holds: [], fed: null, after: null }; SEEN.set(seg, s); } return s; };
/** A heredoc body reaches its command: in its stdin, and as a body of its own. */
const feed = (seg, body) => { seg.stdin += body; seen(seg).bodies.push(body); };
/** The heredoc bodies and here-strings a command is handed, each on its own (its stdin is all of them run together). */
export const bodies = (seg) => SEEN.get(seg)?.bodies ?? (seg?.stdin ? [seg.stdin] : []);
/** The indexes of the argv words whose unquoted braces the shell expands into other words: `node_modules/{,../src}`. */
export const braced = (seg) => SEEN.get(seg)?.braced ?? NONE;
/**
 * The indexes of the argv words that hold a quoted or escaped part (`'-WhatIf'`, `` `-WhatIf ``, `-‘WhatIf’`). PowerShell binds a
 * parameter only from a dash word with neither (about_Parameter_Binding; the 7.4.6 parser): such a word is a value.
 */
export const quotedWords = (seg) => SEEN.get(seg)?.quoted ?? NONE;
const READ_AS = new WeakMap();
/**
 * How the reader read a segment: 'cmd' — out of a line `cmd /c` runs, as cmd reads it —, 'beside' — out of such a line, by the
 * POSIX reader, beside cmd's reading —, 'powershell', or 'posix'. PowerShell's del, erase, rd and rmdir are Remove-Item, which
 * takes no cmd switch: there `/s` is a path.
 */
export const readAs = (seg) => READ_AS.get(seg) ?? 'posix';
/**
 * The segments only one reading of the line runs, or that no reading can claim: a cmd line another host would build otherwise
 * than the likeliest one, or with the quotes /c may keep (cmdLine), the POSIX reading of every line cmd is given (flush), a command
 * whose name cmd's rule ended at a `,`, `;` or `=` (cmdWords), the divergent span of a --% text — what only PowerShell 7 runs as
 * commands, and all that a construct opened in it reads (claimed()) — and the whole text Windows PowerShell 5.1 hands to cmd
 * (verbatim), the words a native program's C runtime makes of the line PowerShell's Legacy passing builds, and that line as a batch shim's cmd
 * reads it — with a --% text, by the POSIX reader as well (flush). The gate reads them all and
 * asks if any asks; what the line is evidence of — the checks it ran, what it sent — leaves them out (analyzeCommand), so that it
 * never claims what one reading alone runs. What one changes still counts as a change, and whether a check is masked is read over
 * every reading but a batch shim's cmd reading (flush says why) — and a line with a divergent span masks its check (analyzeCommand).
 */
const ONE = new WeakSet();
/** Where in argv the PowerShell `--%` stands that stopped parsing, or -1: the words after it are the program's as written. A `--%` that did not stop (`'--%'`, `-x: --%`) is a word like any other. */
const stopAt = (seg) => SEEN.get(seg)?.stop ?? -1;
/** The words written before the command that argv leaves out — assignments, launchers and their options (`Q=… sudo -u x`) —, quoting removed. */
export const stepped = (seg) => SEEN.get(seg)?.stepped ?? [];
/**
 * The assignments written before the command, in order, quoting removed (`X=1 env -S 'Y=2' …`) — split: a launcher split it
 * out of a word of its own (env -S), by its own rules: it was never a word the shell read.
 */
export const assignments = (seg) => SEEN.get(seg)?.assigned ?? NO_LISTS;
/** The launchers stepped over before the command, in order: each its name and the words it took — itself, its options and their values, quoting removed. */
export const launchers = (seg) => SEEN.get(seg)?.launchers ?? NO_LISTS;
/** The indexes of the argv words a launcher split out of a word of its own (`env -S 'centaur statusline --rows 2'`): the shell never read them as words. */
export const splitOut = (seg) => SEEN.get(seg)?.split ?? NONE;
/** The commands read out of a command's own words — `$(…)`, backticks, `<(…)`, a script block, a function's body, the `$(…)` of its heredoc, the Legacy reading of a native PowerShell command's line (read()) —, in the order read. */
export const holds = (seg) => SEEN.get(seg)?.holds ?? NO_SEGMENTS;
const NO_SEGMENTS = Object.freeze([]);
/**
 * What reaches a command's stdin through a process substitution that stands where a pipe would — `a > >(b)` and `b < <(a)`
 * are `a | b` —, one list for each: the commands whose output it is (a group's: the last 32 of them), the last one last.
 */
export const substituted = (seg) => SEEN.get(seg)?.fed ?? NO_LISTS;
const NO_LISTS = Object.freeze([]);
/**
 * The function definition (POSIX) or the statement ending in a script block (PowerShell) a command stood behind on its line,
 * with no operator between them (`f(){ …; } rm …`, `if ($x) { … } Remove-Item …`): the command was read on its own, and what
 * it pipes on is read with what that held, as when both were one command.
 */
export const cutFrom = (seg) => SEEN.get(seg)?.after ?? null;
/**
 * A word as the shell itself still reads it, from `start` on, each quoted or escaped part (`spans`: [from, to) by twos, the
 * first `count` of them) one \0. Before its first unquoted `{` nothing in it bears on a brace expansion but the character
 * right before that `{`, where the reading starts.
 */
function skeleton(word, start, spans, count) {
  let s = '';
  let at = start;
  for (let k = 0; k < count; k += 2) { s += `${word.slice(at, spans[k])}\0`; at = spans[k + 1]; }
  return s + word.slice(at);
}

/**
 * May a word, as the shell still reads it (`skel`: each quoted or escaped part one \0), hold a brace expansion — an unquoted
 * `{`, then an unquoted `,` or `..`, then an unquoted `}`? Wider than bash: a `}` that closes a brace with no comma in it
 * yet does not end the search (`{a}1,}` is `a}1` and ``), so no nesting is matched. `${…}` is a parameter, and expands nothing.
 */
function expands(skel) {
  let state = 0;                   // 0: no `{` yet · 1: a `{` that may open an expansion · 2: … and a `,` or `..` after it
  let param = 0;                   // `${` opened and not closed yet
  for (let k = 0; k < skel.length; k += 1) {
    const c = skel[k];
    if (c === '{') { if (skel[k - 1] === '$') param += 1; else if (state === 0) state = 1; }
    else if (c === '}') { if (param > 0) param -= 1; else if (state === 2) return true; }
    else if (state === 1 && param === 0 && (c === ',' || (c === '.' && skel[k + 1] === '.'))) state = 2;
  }
  return false;
}

/**
 * What echo, printf or PowerShell's Write-Output hand down a pipe — or a PowerShell string standing alone in it —, as the
 * lines a shell would read: `printf '%s\n' a b` prints its arguments, `printf 'a\nb'` its format. Nothing for anything else.
 */
export function printed(seg) {
  const said = SEEN.get(seg)?.said;
  if (said) return [said.join('\n'), said.join(' ')].map((text) => text.replace(/\\n/g, '\n'));
  const { argv } = seg;
  let from = 1;
  if (argv[0] === 'echo') while (/^-[neE]+$/.test(argv[from] ?? '')) from += 1;
  else if (argv[0] === 'printf') from = argv.length > 2 ? 2 : 1;
  else if (argv[0] !== 'write-output' && argv[0] !== 'write') return [];      // PowerShell's Write-Output, and its alias
  const words = argv.slice(from);
  return [words.join('\n'), words.join(' ')].map((text) => text.replace(/\\n/g, '\n'));
}

// ── argv ────────────────────────────────────────────────────────────────────────────────────────

const set = (names) => new Set(names.split(' '));
const NONE = new Set();
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const CONDITIONS = set('! if elif while until');         // the command they test still runs: `if git push -f; then …`
/**
 * Words that run the command that follows them. valued: their options that take a value — alone, after others in one word
 * (`-iu root`), or with the value in the same word (`-uroot`) · skip: positional words of their own · dashes: a `--` may stand
 * after those · waits: the option that makes it wait for the command — without one, it may leave the command running and
 * exit 0 at once · shell: the options that start a shell when no command follows, which then reads its script from stdin ·
 * splits: the options whose value is split into words that come first (`env -S 'rm -rf x'`) · dash: a lone `-` after the
 * options is one more option (`env - rm …`).
 */
const LAUNCHERS = new Map(Object.entries({
  sudo: { valued: set('-u -g -h -p -C -D -R -r -t -T -U --user --group --host --prompt --chdir --role --type --other-user --close-from --command-timeout'), shell: set('-s -i --shell --login') },
  doas: { valued: set('-u -C'), shell: set('-s') },
  command: { lookup: set('-v -V') },
  builtin: {}, exec: { valued: set('-a') }, time: { valued: set('-f -o --format --output') }, nice: { valued: set('-n --adjustment') }, nohup: {}, busybox: {},
  coproc: { waits: /(?!)/ },                                                // bash runs the command beside the shell and never waits for it
  env: { valued: set('-u --unset -C --chdir -S --split-string'), splits: set('-S --split-string'), dash: true },   // GNU env: a lone `-` after the options is -i
  timeout: { valued: set('-s --signal -k --kill-after'), skip: 1 },
  npx: { valued: set('-p --package') }, bunx: {},
  xargs: { valued: set('-n -I -L -P -d -E -s -a --max-args --max-procs --max-lines --max-chars --delimiter --arg-file --eof') },
  pnpm: { then: set('exec dlx') }, yarn: { then: set('exec dlx') }, uv: { then: set('run') }, poetry: { then: set('run') },
  stdbuf: { valued: set('-i -o -e --input --output --error') }, ionice: { valued: set('-c -n -p -P -u --class --classdata --pid --pgid --uid') }, setsid: { waits: /^(?:-[A-Za-z]*w[A-Za-z]*|--w(?:a(?:it?)?)?)$/ },
  'xvfb-run': { valued: set('-e -f -n -p -s -w --error-file --auth-file --server-num --xauth-protocol --server-args --wait') }, 'cross-env': {},
  'aws-vault': { then: set('exec'), valued: set('-d --duration -t --mfa-token --region --prompt'), skip: 1, dashes: true },   // aws-vault exec <profile> [--] <command>
}));
const SHELLS = set('bash sh zsh dash ksh ash');
const POWERSHELLS = set('pwsh powershell');
const EVALS = set('iex invoke-expression');
/** What PowerShell runs itself, whose words are never a native command line: its aliases that hand on a line or remove, and the POSIX builtins its lines are not. */
const PS_OWN = set('iex cmd trap eval del erase rd rmdir ri rm echo write cd sl gci ls dir cat type gc sc ac');
/** PowerShell's approved verbs (Get-Verb, PowerShell 7.4.6: 100 of them). A cmdlet or function is named Verb-Noun with one; `docker-compose` is a program. */
const PS_VERBS = set('add approve assert backup block build checkpoint clear close compare complete compress confirm connect convert convertfrom convertto copy debug deny deploy disable disconnect dismount edit enable enter exit expand export find format get grant group hide import initialize install invoke join limit lock measure merge mount move new open optimize out ping pop protect publish push read receive redo register remove rename repair request reset resize resolve restart restore resume revoke save search select send set show skip split start step stop submit suspend switch sync test trace unblock undo uninstall unlock unprotect unpublish unregister update use wait watch write');
const verbNoun = (name) => { const dash = name.indexOf('-'); return dash > 0 && dash < name.length - 1 && PS_VERBS.has(name.slice(0, dash)); };
/** cmd's built-in removers. They take their switches glued together (`/s/q`), and right behind the name (`rd/s/q`). */
export const CMD_REMOVERS = set('del erase rd rmdir');
// Where cmd ends an internal command's name, besides a blank, `,`, `;` and `=` (cmd /?, and what `cd..`, `cd\` and `echo.` do)
const CMD_NAME_ENDS = /[/.\\:+[\]]/;

const CMD_TESTS = set('exist errorlevel defined cmdextversion');      // `if exist X`, `if errorlevel 1`: the test and one word
const CMD_COMPARES = set('equ neq lss leq gtr geq');
const CMD_DO = /^(?:[\s\S]*\))?do$/i;                                 // `for … in (…) do`, also with no blank before `do`

/**
 * Behind cmd's `if` at `k`: `[/i] [not]` and a condition — `exist X`, `errorlevel N`, `defined V`, `cmdextversion N`, `A==B`
 * (in one word or three), `A equ B` —; where the command it runs begins, or -1 when the condition is none of those.
 * `ended`: the indexes of the words that end in a quoted part, so that `"%X%"==""` is known to hold its right side.
 */
function cmdCondition(args, k, ended) {
  let j = k;
  for (let m = 0; m < 2; m += 1) if (/^(?:\/i|not)$/i.test(args[j] ?? '')) j += 1;
  const w = args[j];
  if (w === undefined) return -1;
  if (CMD_TESTS.has(w.toLowerCase())) return j + 2;
  const e = w.includes('==') ? j : args[j + 1]?.startsWith('==') ? j + 1 : -1;
  if (e >= 0) return args[e].endsWith('==') && !ended?.has(e) ? e + 2 : e + 1;
  return CMD_COMPARES.has(args[j + 1]?.toLowerCase()) ? j + 3 : -1;
}

// cmd's start (start /?, Microsoft Learn; ReactOS start.c): every word before the program that begins with a `/` is one of its switches
// — /w is /wait, /D and /I match on their first letter (`/Dir` is /D with the path ir) —, one slash or two; /d, /node, /affinity and
// /machine written alone take the next word
const START_VALUED = /^\/\/?(?:d|node|affinity|machine)$/i;
// … and those start /? names: the rest (`/w`, `/x`, `/install`) are read from ReactOS's start.c alone, not measured on cmd.exe
const START_NAMED = /^\/\/?(?:d.*|i|min|max|separate|shared|low|normal|high|realtime|abovenormal|belownormal|node|affinity|wait|b|machine)$/is;
/**
 * Behind cmd's `start` at `from`: {at, unsure} — where the program it runs stands, past its switches and its title — the first word
 * that begins with a `"` (`leds`), before or among the switches —, or -1 when it names none (`start /b` opens a cmd of its own);
 * unsure: it stands behind a switch start /? does not name.
 */
function started(args, from, leds) {
  let titled = false;
  let unsure = false;
  for (let j = from; j < args.length; j += 1) {
    const w = args[j];
    const led = leds?.has(j) ?? false;
    if (!led && START_VALUED.test(w)) { j += 1; continue; }
    if (!titled && led) { titled = true; continue; }
    if (!led && w[0] === '/') { unsure ||= !START_NAMED.test(w); continue; }
    return { at: j, unsure };
  }
  return { at: -1, unsure };
}

/**
 * A command's words as cmd reads its name (`cmd /c …`). `if [/i] [not] <condition>` and `for … in (…) do` stand before the
 * command they run (and `if … (…) else` before the one that runs otherwise), and `call` and `start` (its switches and title too)
 * before the one they run — cmd ends such a name at a `/` too: `start/b`, `if/i`, `for/f` —; an `@` before the name only keeps it
 * from being echoed; a
 * `'` or a backtick before it is the quote of `for /f … in ('…')`, whose text is a command; a caret left in it is one a side of a
 * pipe takes off when it reads its words again; and a built-in remover's name ends where cmd ends an internal command's name, at
 * `/`, `.`, `\`, `:`, `+`, `[` or `]` (`cd..`, `cd\`, `echo.`), what follows being its first word — `rd/s/q src` is `rd /s/q src`,
 * `rd..\src` is `rd ..\src` (that rule beyond `/` is read from cmd's documented behaviour, not measured on cmd.exe). `braced`,
 * `quotes`: argument indexes, moved with the words. In bash and PowerShell `rd/s/q` and `rd..\src` are paths to a program, and
 * nothing is split. `marks`: what the reader kept of the words (read()) — ended: the indexes of the words that end
 * in a quoted part (see cmdCondition) · gaps: what it parted them at · skels: each as a program's runtime reads it · leds: those
 * that begin with a `"`. `,`, `;` and `=` part only the words cmd reads itself — those before the name, and a remover's name and
 * words —; any other name is cmd's up to its first `,`, `;` or `=`, and its words are as written (cmdWords). shortened: the name
 * was ended so (cmdWords). unsure: the command stands behind a start switch start /? does not name (`start /x`, `start /w`), or
 * behind a built-in name cmd ended at a `/` (`start/b`, `if/i`, `for/f`) — rules read from ReactOS and cmd /?, not measured.
 */
function cmdName(args, braced, quotes, marks) {
  const { ended, gaps, skels, leds } = marks;
  let k = 0;
  let unsure = false;              // the command stands behind a start switch start /? does not name, or a name cmd ended at a `/`
  for (;;) {
    const word = args[k]?.replace(/^@+/, '').toLowerCase();
    const slash = word === undefined ? -1 : word.indexOf('/');
    const head = slash > 0 ? word.slice(0, slash) : word;
    const glued = slash > 0 ? word.slice(slash) : '';                     // `start/b`: what stands behind the name's `/`, a switch of its own
    let to = -1;
    if (head === 'if' && (glued === '' || /^\/\/?i$/.test(glued))) {
      to = cmdCondition(args, k + 1, ended);
      if (to >= 0 && args[to]?.[0] === '(' && args[to + 1]?.toLowerCase() === 'else') to += 2;
    } else if (head === 'for' && (glued === '' || /^\/\/?[dlrf]$/.test(glued))) {
      for (let j = k + 1; j < args.length; j += 1) if (CMD_DO.test(args[j])) { to = j + 1; break; }
    } else if (head === 'call' && glued === '' && k + 1 < args.length) to = k + 1;  // `call rd /s /q src` runs rd: call runs an internal command too
    else if (head === 'start') {
      const at = started(args, k + 1 + (START_VALUED.test(`/${glued.slice(glued.lastIndexOf('/') + 1)}`) ? 1 : 0), leds);
      to = at.at;
      unsure ||= at.unsure;
    }
    if (to < 0) break;
    unsure ||= glued !== '';
    k = to;
  }
  let shortened = false;
  if (gaps) {
    let j = k;
    while (j < args.length - 1 && args[j].replace(/^[@'`]+/, '').replace(/\^/g, '') === '') j += 1;   // `@ rd …`
    const name = args[j]?.replace(/^[@'`]+/, '').replace(/\^/g, '').split(CMD_NAME_ENDS)[0].toLowerCase();
    if (name !== undefined && !CMD_REMOVERS.has(name)) ({ args, braced, quotes, shortened } = cmdWords(args, gaps, j, braced, quotes, skels));
  }
  // the indexes moved with the words: `by` words fewer in front, or one more behind the name (index 0 stays the name's)
  const move = (set, by) => set && new Set([...set].filter((j) => j + by >= 0).map((j) => (j > 0 || by < 0 ? j + by : j)));
  const shift = (by) => ({ braced: move(braced, by), quotes: move(quotes, by), shortened, unsure });
  if (k > 0) { args = args.slice(k); ({ braced, quotes } = shift(-k)); }
  let at = 0;                      // `@ rd …`: the words of `@` alone before the name, dropped at once
  while (at < args.length - 1 && args[at] !== '' && args[at].replace(/^[@'`]+/, '').replace(/\^/g, '') === '') at += 1;
  if (at > 0) { args = args.slice(at); ({ braced, quotes } = shift(-at)); k += at; }
  const first = args[0];
  if (first === undefined) return { args, braced, quotes, shortened, unsure };
  const bare = first.replace(/^[@'`]+/, '').replace(/\^/g, '');
  // a remover's name ends where cmd ends an internal command's name — at `/`, `.`, `\`, `:`, `+`, `[` or `]` (`rd/s/q src`,
  // `rd..\src`) —, and what follows is its first word; unless the word began with a `"` (a quoted name names a program)
  const cut = leds?.has(k) ? -1 : bare.search(CMD_NAME_ENDS);
  if (cut > 0 && CMD_REMOVERS.has(bare.slice(0, cut).toLowerCase())) return { args: [bare.slice(0, cut), bare.slice(cut), ...args.slice(1)], ...shift(1) };
  if (bare === first) return { args, braced, quotes, shortened, unsure };
  if (bare !== '') return { args: [bare, ...args.slice(1)], braced, quotes, shortened, unsure };
  return { args: args.slice(1), ...shift(-1) };   // `@`
}

/**
 * cmd ends a program's name at its first `,`, `;` or `=` (cmd /?: they delimit, as a blank does) and hands the program the rest of
 * its line as it is written, whose C runtime splits it at blanks alone (Microsoft Learn, Parsing C command-line arguments) and
 * takes all of the first word as argv[0], which names nothing: `git, push -f` and `git=x push -f` run git with push -f. From `from`
 * on, the name is the word's first piece and the words after its first blank are the pieces the reader parted at `,`, `;` and `=`
 * joined again with what stood between them (gaps, see read()) — a `,` alone between blanks is a word of its own. What stood
 * before the name is cmd's and is dropped. `braced`, `quotes`: argument indexes, a joined word marked if any of its pieces was, the
 * name's dropped pieces not at all. `skels` (read()): a joined word whose unquoted braces may expand — `{`, then `,` or `..`, then
 * `}` (expands) — is braced: from Git Bash cmd finds MSYS programs, whose runtime expands them. shortened: the name's first word
 * held more than the name (that rule is read from cmd /?, not measured on cmd.exe).
 */
function cmdWords(args, gaps, from, braced, quotes, skels) {
  const join = (pieces) => {
    const out = pieces.slice(0, from);
    const at = [];                 // for each piece from `from` on, the index of the word it ends up in (-1: the rest of the name's first word)
    let naming = true;             // still in the name's first word
    for (let k = from; k <= pieces.length; k += 1) {
      const parts = k === from ? [''] : (gaps[k] ?? ' ').split(' ');
      const word = pieces[k];      // undefined behind the last: what stood there is all there is
      if (parts.length > 1) naming = false;
      if (out.length > from) out[out.length - 1] += parts[0];
      else if (parts[0] !== '') out.push(parts[0]);
      for (let m = 1; m < parts.length - (word === undefined ? 0 : 1); m += 1) if (parts[m] !== '') out.push(parts[m]);
      if (word === undefined) break;
      if (parts.length > 1 || out.length === from) out.push(parts.at(-1) + word);
      else out[out.length - 1] += word;
      at[k] = naming && k > from ? -1 : out.length - 1;
    }
    return { out, at };
  };
  const { out, at } = join(args);
  const shortened = out[from] !== args[from];
  out[from] = args[from];
  const move = (marks) => marks && new Set([...marks].map((j) => (j < from ? j : at[j])).filter((j) => j >= 0));
  let spread = move(braced);
  if (skels && args.some((w, k) => k > from && w.includes('{'))) {
    const words = join(skels).out;
    for (let k = from + 1; k < words.length; k += 1) if (words[k].includes('{') && expands(words[k])) (spread ??= new Set()).add(k);
  }
  return { args: out, braced: spread, quotes: move(quotes), shortened };
}

/** `/usr/bin/Git.EXE` → `git`. Lower case always: only names Windows and macOS already treat as the same change. */
function commandName(word) {
  const base = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1);
  return (base.at(-4) === '.' ? base.replace(/\.(exe|cmd|bat)$/i, '') : base).toLowerCase();
}

/**
 * The command a word list really runs: assignments and launchers (`sudo`, `xargs`, `npx`, …) stepped over.
 * cond: a `!`, `if`, `elif`, `while` or `until` stood before it, so its exit status decides something and is not reported ·
 * detached: a launcher that does not wait for it stood before it (`setsid` without -w), so its exit status may not be the line's ·
 * from: for each argv word, its index in args (-1: a launcher split it out of one, as env -S does) · assigns: the assignments
 * stepped over, each {word, split} (split: out of a launcher's word) · ran: the launchers stepped over, each {name, words}
 * (the words it took) · split: the indexes of the argv words a launcher split out of one of its own.
 * A launcher that starts a shell and is given no command (`sudo -s`, `sudo -i`) runs `sh`, which reads its script from stdin.
 */
function launch(args) {
  // The words still to read, the next one last, so that what a launcher splits out of a word goes back in front — and where each stands in args.
  const words = [];
  const from = [];
  for (let k = args.length - 1; k >= 0; k -= 1) { words.push(args[k]); from.push(k); }
  let name = '';
  let cond = false;
  let detached = false;
  let shell = false;
  const assigns = [];
  const ran = [];
  while (words.length) {
    const w = words.at(-1);
    if (CONDITIONS.has(w)) { cond = true; words.pop(); from.pop(); continue; }
    if (ASSIGNMENT.test(w)) { assigns.push({ word: w, split: from.at(-1) < 0 }); words.pop(); from.pop(); continue; }
    name = commandName(w);
    const spec = LAUNCHERS.get(name);
    if (!spec || (spec.then && !spec.then.has(words.at(-2)))) break;
    const taken = [];                                                      // what this launcher has read, to put back if it runs nothing
    const take = () => { taken.push(from.pop()); taken.push(words.pop()); return taken.at(-1); };
    take();
    if (spec.then) take();
    let lookup = false;
    let waits = false;
    shell = false;
    while (words.length && words.at(-1).length > 1 && words.at(-1).startsWith('-')) {
      const o = take();
      if (o === '--') break;
      if (spec.lookup?.has(o)) { lookup = true; break; }                    // `command -v x` asks where x is; it does not run it
      waits ||= spec.waits?.test(o) ?? false;
      let opt = o;
      let value;
      const eq = o.startsWith('--') ? o.indexOf('=') : -1;
      if (eq > 0) { opt = o.slice(0, eq); if (spec.valued?.has(opt)) value = o.slice(eq + 1); }
      else if (spec.valued?.has(o)) value = words.length ? take() : undefined;
      else if (o[1] !== '-') {
        // a cluster of short options: the first that takes a value takes the rest of the word, or the next word
        for (let k = 1; k < o.length && /[A-Za-z0-9]/.test(o[k]); k += 1) {
          const letter = `-${o[k]}`;
          if (spec.valued?.has(letter)) { opt = letter; value = k + 1 < o.length ? o.slice(k + 1) : words.length ? take() : undefined; break; }
          shell ||= spec.shell?.has(letter) ?? false;
        }
      }
      shell ||= spec.shell?.has(opt) ?? false;
      if (value !== undefined && spec.splits?.has(opt)) {
        const split = splitString(value);
        for (let k = split.length - 1; k >= 0; k -= 1) { words.push(split[k]); from.push(-1); }
      }
    }
    if (lookup) { while (taken.length) { words.push(taken.pop()); from.push(taken.pop()); } break; }
    if (spec.dash && words.at(-1) === '-') take();
    detached ||= spec.waits !== undefined && !waits;
    for (let k = 0; k < (spec.skip ?? 0) && words.length; k += 1) take();
    if (spec.dashes && words.at(-1) === '--') take();
    ran.push({ name, words: taken.filter((_, k) => k % 2 === 1) });
  }
  // nothing but assignments, or a launcher with nothing to launch — unless it starts a shell (`sh`, which no word split out)
  if (!words.length) return { argv: shell ? ['sh'] : [], cond, detached, from: shell ? [-1] : [], assigns, ran, split: NONE };
  const argv = words.reverse();
  argv[0] = name;
  from.reverse();
  const split = from.includes(-1) ? new Set(from.flatMap((f, k) => (f < 0 ? [k] : []))) : NONE;
  return { argv, cond, detached, from, assigns, ran, split };
}

const SPLIT_BLANK = new Set([' ', '\t', '\n', '\r', '\f', '\v']);
const SPLIT_ESCAPES = { f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
/**
 * The words GNU env -S makes of its string: split at blanks and at `\_`; '…' taken as it is but for \' and \\; in "…" and
 * outside quotes `\_` (a blank inside "…"), \f \n \r \t \v and an escaped character; `\c`, or a `#` that begins a word, ends
 * the string. `${NAME}` is kept as it is written — a word with a `$` in it is never a harmless target.
 */
function splitString(value) {
  const out = [];
  let word = null;
  const end = () => { if (word !== null) { out.push(word); word = null; } };
  for (let k = 0; k < value.length; k += 1) {
    const c = value[k];
    if (SPLIT_BLANK.has(c)) { end(); continue; }
    if (c === '#' && word === null) break;
    if (c === "'") {
      let part = '';
      for (k += 1; k < value.length && value[k] !== "'"; k += 1) part += value[k] === '\\' && (value[k + 1] === "'" || value[k + 1] === '\\') ? value[k += 1] : value[k];
      word = (word ?? '') + part;
    } else if (c === '"') {
      let part = '';
      for (k += 1; k < value.length && value[k] !== '"'; k += 1) {
        if (value[k] !== '\\' || k + 1 >= value.length) { part += value[k]; continue; }
        const e = value[k += 1];
        part += e === '_' ? ' ' : SPLIT_ESCAPES[e] ?? e;
      }
      word = (word ?? '') + part;
    } else if (c === '\\' && k + 1 < value.length) {
      const e = value[k += 1];
      if (e === '_') end();
      else if (e === 'c') break;
      else word = (word ?? '') + (SPLIT_ESCAPES[e] ?? e);
    } else word = (word ?? '') + c;
  }
  end();
  return out;
}

/** A shell given no script of its own reads one from stdin: `bash`, `sh -s`, `bash -euo pipefail`, `bash -` — not `bash deploy.sh`, not `bash -c '…'`. */
export function readsStdin(argv) {
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (w === '--' || w === '-') return i + 1 >= argv.length;               // `-` ends the options as `--` does
    if (w === '--rcfile' || w === '--init-file') { i += 1; continue; }
    if (w.startsWith('--')) continue;
    if (!/^[-+][A-Za-z]+$/.test(w)) return false;                           // the file its script is in
    if (w.includes('c')) return false;
    if (w[0] === '-' && w.includes('s')) return true;                       // -s: the script comes from stdin, whatever words follow
    if (/[oO]$/.test(w)) i += 1;                                            // -o pipefail, -euo pipefail, -O extglob
  }
  return true;
}

/**
 * A command line handed over as a string (`bash -c "…"`, `eval "…"`, `cmd /c …`, `pwsh -Command "…"`, a trap's handler),
 * if this is one. same: it runs in the shell that hands it over, where it stands. `ps`: the line is PowerShell. alts: the other
 * lines cmd may run (cmdLine), read as well · legacy: the words behind a bare /c or /k joined, the text 0.5.0 handed the POSIX
 * reader as cmd's line (null where that text would begin with PowerShell's --%, whose text cmdLine already hands on as written).
 */
function inline(argv, ps, stop = -1) {
  const name = argv[0];
  if (name === 'eval') return { src: argv.slice(1).join(' '), ps: false, same: true };
  if (name === 'trap') return ps ? null : handler(argv);
  if (EVALS.has(name)) return { src: argv.slice(1).join(' '), ps: true, same: true };
  if (name === 'cmd') {
    const lines = cmdLine(argv, ps, stop);
    if (lines === null) return null;
    const legacy = /^\/\/?[ck]$/i.test(argv[1] ?? '') && !(ps && stop >= 0) ? argv.slice(2).join(' ') : null;
    return { src: lines[0], ps: false, cmd: true, alts: lines.slice(1), legacy };
  }
  if (SHELLS.has(name)) { const k = argv.findIndex((w, j) => j > 0 && /^-[A-Za-z]*c$/.test(w)); return k > 0 && k + 1 < argv.length ? { src: argv[k + 1], ps: false } : null; }
  if (POWERSHELLS.has(name)) { const k = argv.findIndex((w, j) => j > 0 && /^-c(o(m(m(a(nd?)?)?)?)?)?$/i.test(w)); return k > 0 ? { src: argv.slice(k + 1).join(' '), ps: true } : null; }
  return null;
}

/**
 * The lines `cmd` may run, the first the likeliest: what follows its /c, /k or /r, its other switches before it stepped over (/d,
 * /q, /s, /a, /u, /e:on, /v:off, /f:on, /t:0a, …) — with one slash or two (Git Bash calls it `cmd //c`), glued (`/d/c`) or not,
 * and text glued to the switch (`/crd`) the line's start —, or null when there is no such switch. cmd is not handed its words but
 * the command line the shell that starts it builds of them, and its /c takes off the first and the last `"` of a line that
 * begins with one — but for a line whose quotes it keeps (cmd /?: no /s, exactly two quotes, a blank and none of & < > ( ) @ ^ |
 * between them, and the text they enclose a program's name, which nobody here can tell): such a line is also read with its
 * quotes kept (kept()). PowerShell builds it the Legacy way (Windows PowerShell 5.1 always, PowerShell 7.3+ for cmd.exe in
 * its default "Windows" mode — about_Preference_Variables): a value with a blank outside double quotes is wrapped in quotes
 * (legacyArg), and the text after its `--%` is handed as it is written — `ps`: PowerShell started it, and its first `--%` is
 * PowerShell's, not cmd's. Git Bash (MSYS) wraps a word that holds a blank or a `"` and writes each `"` in it as `\"` (msysArg),
 * so that /c takes off only its own quotes; a Bash line is also read with its words handed over as they are, as another host
 * may hand them (and as asks where Git Bash's line would run nothing: `cmd //c '"rd /s /q src"'`).
 */
function cmdLine(argv, ps, at = -1) {
  const stop = ps ? at : -1;
  const words = stop > 0 ? [...argv.slice(0, stop), ...argv.slice(stop + 1)] : argv;
  const asWritten = stop > 0 ? stop : words.length;                       // the words from here on are text PowerShell hands over as written
  // cmd also takes a switch behind its delimiters (`cmd ,/c …`: ReactOS cmd.c looks for the `/` in the line), and whether a word
  // that holds one is a switch to cmd.exe was not measured: the line read without that is read too (D102: `cmd =/rd /c rd …`).
  const scan = (delimited) => {
    let strips = false;                                                    // a /s stood before: /c takes the quotes off whatever they enclose
    for (let k = 1; k < words.length; k += 1) {
      const w = words[k];
      const lead = delimited ? /^[,;=]*/.exec(w)[0].length : 0;
      for (let j = w[lead] === '/' ? lead : -1; j >= 0;) {
        j += w[j + 1] === '/' ? 2 : 1;
        if (/^[ckr]$/i.test(w[j] ?? '')) {
          const built = (wrap) => [w.slice(j + 1), ...words.slice(k + 1).map((x, m) => (k + 1 + m < asWritten ? wrap(x) : x))].join(' ');
          const lines = [];
          for (const line of ps ? [built(legacyArg)] : [built(msysArg), built((x) => x)]) {
            lines.push(unquoted(line));
            if (!strips && kept(line)) lines.push(line.trimStart());
          }
          return lines;
        }
        if ((w[j] === 's' || w[j] === 'S') && (j + 1 === w.length || w[j + 1] === '/')) strips = true;
        j = w.indexOf('/', j);
      }
    }
    return [];
  };
  const lines = [...new Set([...scan(true), ...scan(false)])];
  return lines.length ? lines : null;
}

/** cmd's /c: a line that begins with `"` loses that quote and its last one. */
function unquoted(text) {
  const line = text.trimStart();
  if (line[0] !== '"') return line;
  const last = line.lastIndexOf('"');
  return last > 0 ? line.slice(1, last) + line.slice(last + 1) : line.slice(1);
}

/**
 * Whether /c may keep the quotes of a line that begins with one (cmd /?): it holds exactly two, with a blank and none of
 * & < > ( ) @ ^ | between them — and words behind them: a program named alone is given nothing to do.
 */
function kept(line) {
  const open = line.search(/\S/);
  if (line[open] !== '"') return false;
  const close = line.indexOf('"', open + 1);
  if (close < 0 || line.indexOf('"', close + 1) >= 0 || !/\S/.test(line.slice(close + 1))) return false;
  const between = line.slice(open + 1, close);
  return /\s/.test(between) && !/[&<>()@^|]/.test(between);
}

/**
 * One word as PowerShell's Legacy passing writes it on a native command line (NativeCommandParameterBinder; pwsh 7.4.6,
 * Trace-Command): wrapped in double quotes when it holds .NET's whitespace outside them (NET_SPACE: U+0085 is, U+FEFF is not) —
 * a `"` right after a backslash does not count —, a run of backslashes at its end doubled then; an empty word adds nothing.
 */
function legacyArg(w) {
  let count = 0;
  for (let k = 0; k < w.length; k += 1) {
    if (w[k] === '"' && w[k - 1] !== '\\') count += 1;
    else if (count % 2 === 0 && NET_SPACE.test(w[k])) return `"${w.replace(/\\+$/, (m) => m + m)}"`;
  }
  return w;
}

const CMD_META = /[<>&|^]/;
/** Whether a command line holds a `<`, `>`, `&`, `|` or `^` outside its double quotes, where cmd reads it as its own (each `"` opens or closes). */
function bareMeta(line) {
  let inside = false;
  for (let k = 0; k < line.length; k += 1) {
    if (line[k] === '"') inside = !inside;
    else if (!inside && CMD_META.test(line[k])) return true;
  }
  return false;
}

/** One word as Git Bash's runtime (MSYS, Cygwin's spawn) writes it on a Windows command line: wrapped when empty or holding a blank or a `"`, each `"` written `\"` and the backslashes before it or before the end doubled. */
function msysArg(w) {
  if (w !== '' && !/[ \t\n\r"]/.test(w)) return w;
  return `"${w.replace(/(\\*)("|$)/g, (m, slashes, quote) => slashes + slashes + (quote ? '\\"' : ''))}"`;
}

/**
 * The words a Windows program's C runtime makes of its command line (CommandLineToArgvW, as the text behind PowerShell's `--%`
 * reaches it): blanks outside double quotes split; `"` opens and closes quoting, and `""` inside it is a `"`; 2n backslashes
 * before a `"` are n and the quote does its work, 2n+1 are n and a `"`; other backslashes are themselves.
 */
function programWords(line) {
  const out = [];
  let word = null;
  let inside = false;
  for (let k = 0; k < line.length; k += 1) {
    const c = line[k];
    if (c === '\\') {
      let j = k;
      while (line[j] === '\\') j += 1;
      const count = j - k;
      word = (word ?? '') + '\\'.repeat(line[j] === '"' ? count >> 1 : count);
      if (line[j] === '"' && count % 2 === 1) { word += '"'; k = j; } else k = j - 1;
    } else if (c === '"') {
      word ??= '';
      if (inside && line[k + 1] === '"') { word += '"'; k += 1; } else inside = !inside;
    } else if (!inside && (c === ' ' || c === '\t')) {
      if (word !== null) { out.push(word); word = null; }
    } else word = (word ?? '') + c;
  }
  if (word !== null) out.push(word);
  return out;
}

/**
 * `trap 'rm -rf "$tmp"' EXIT`: the handler runs later, in this shell, when the signal comes or the shell exits — read like
 * the string of `sh -c`, in a shell of its own. Nothing is set by `trap -p`/`-l` (they print), by a single operand (it
 * names a signal to reset), by `-` (reset) or by a first operand that is a number (POSIX: every operand is a signal to reset).
 */
function handler(argv) {
  if (/^-[lpP]+$/.test(argv[1] ?? '')) return null;
  const k = argv[1] === '--' ? 2 : 1;
  const action = argv[k];
  if (action === undefined || k + 1 >= argv.length || action === '-' || /^\d+$/.test(action)) return null;
  return { src: action, ps: false };
}

/** Options that may stand between a tool and its subcommand and take the next word as their value. */
const GLOBAL_VALUES = new Map(Object.entries({
  git: set('-C -c --git-dir --work-tree --namespace --super-prefix --config-env'),
  kubectl: set('-n --namespace --context --kubeconfig --cluster --user -s --server --token --as --as-group --as-uid --certificate-authority --client-certificate --client-key --request-timeout --cache-dir --tls-server-name -v --v'),
  helm: set('-n --namespace --kube-context --kubeconfig --kube-apiserver --kube-as-user --kube-as-group --kube-ca-file --kube-token --kube-tls-server-name --registry-config --repository-cache --repository-config --burst-limit --qps'),
  gh: set('-R --repo'),
  docker: set('-H --host -c --context --config -l --log-level --tlscacert --tlscert --tlskey'),
  npm: set('--registry --prefix --userconfig --globalconfig --cache --workspace -w --loglevel --tag --otp --access'),
  pnpm: set('--registry --prefix --filter -F -C --dir --workspace-dir --loglevel --tag --otp --access'),
  yarn: set('--cwd --registry'),
  cargo: set('--config -C --color -Z --manifest-path'),
  aws: set('--profile --region --endpoint-url --output --query --color --ca-bundle --cli-read-timeout --cli-connect-timeout --cli-binary-format'),
  gcloud: set('--project --account --configuration --format --verbosity --impersonate-service-account --billing-project --flags-file'),
  az: set('--subscription --output -o --query'),
  gsutil: set('-o -h -i -u'),
  pulumi: set('--cwd -C'),
  'redis-cli': set('-h -p -t -s -a -u -r -i -n -X -d -D --user --pass --sni --cacert --cacertdir --tls-ciphers --tls-ciphersuites --cert --key --show-pushes --lru-test --rdb --functions-rdb --pipe-timeout --memkeys-samples --keystats-samples --pattern --count --quoted-pattern --cursor --top --intrinsic-latency --eval --cluster'),
}));

/**
 * The tool, its subcommand and the words after it — whatever options came before the subcommand:
 * `pnpm --filter web test` → pnpm, test. valued: the tool's options that take the next word as their value.
 * @param {string[]} argv @returns {{name:string, sub:string, rest:string[], valued:Set<string>}}
 */
export function subcommand(argv) {
  const valued = GLOBAL_VALUES.get(argv[0]) ?? NONE;
  let i = 1;
  while (i < argv.length && /^[-+]./.test(argv[i])) i += valued.has(argv[i]) ? 2 : 1;
  return { name: argv[0] ?? '', sub: argv[i] ?? '', rest: argv.slice(i + 1), valued };
}

/** Letters of the single-dash flag clusters: `-uf -n` → "ufn". */
export const letters = (rest) => { let s = ''; for (const w of rest) { if (w === '--') break; if (/^-[A-Za-z]+$/.test(w)) s += w.slice(1); } return s; };
/** Is one of these options among the words, alone or as `--name=value`? */
export const flag = (rest, ...names) => rest.some((w) => names.some((n) => w === n || w.startsWith(`${n}=`)));
/** Words that are not options (nor an option's value, when `valued` says which options take one). */
export const operands = (rest, valued = NONE) => { const out = []; for (let i = 0; i < rest.length; i += 1) { if (!/^-./.test(rest[i])) out.push(rest[i]); else if (valued.has(rest[i])) i += 1; } return out; };

const ALIASES = new Map(Object.entries({ python3: 'python', py: 'python', pypy: 'python', pypy3: 'python', pip3: 'pip', 'py.test': 'pytest', nodejs: 'node', mvnw: 'mvn', gradlew: 'gradle', gmake: 'make', gawk: 'awk' }));
/** The tool behind a command name: `jest@29` → jest, `python3.12` → python, `gradlew` → gradle. */
function toolName(name) {
  const at = name.indexOf('@', 1);
  const bare = at > 0 ? name.slice(0, at) : name;
  return ALIASES.get(bare) ?? (bare.startsWith('python') && /^python[\d.]+$/.test(bare) ? 'python' : bare);
}

// ── what a command is ───────────────────────────────────────────────────────────────────────────
// Decided from argv — the tool that really runs, after `timeout 60`, `env CI=1`, `npx -y` and the
// tool's own options (`pnpm --filter web test`) — never from the text of the line.

const RANK = ['test', 'typecheck', 'lint', 'build', 'git', 'install', 'other'];
export const VERIFYING = new Set(['test', 'typecheck', 'lint', 'build']);
const better = (a, b) => (RANK.indexOf(a) <= RANK.indexOf(b) ? a : b);

/**
 * A package script or a make target is a check when its name says so, and only then:
 *  · a known word on its own — test, e2e, check, typecheck, lint, build;
 *  · that word and a variant after a colon, npm's own way to say "the same job, narrower" — test:unit, build:prod;
 *  · that word and, after a hyphen, a kind of run — test-unit, test-e2e, lint-ci, build-all — or a
 *    variant of that one job: test-coverage, build-prod.
 * Any other hyphenated name is a different job that merely starts with the word (check-updates,
 * test-seed-data, build-storybook, lint-staged) and its exit status says nothing about the code.
 * A name that says the script rewrites the code is never a check: see fixes().
 */
const SCRIPT_KINDS = new Map(Object.entries({ test: 'test', e2e: 'test', check: 'test', typecheck: 'typecheck', 'type-check': 'typecheck', 'check-types': 'typecheck', types: 'typecheck', tsc: 'typecheck', lint: 'lint', build: 'build' }));
const RUN_KINDS = set('unit integration e2e ci all');
const VARIANTS = new Map(Object.entries({ test: set('coverage cov'), build: set('prod production dev release') }));
function scriptKind(name) {
  if (fixes(name)) return 'other';
  const whole = SCRIPT_KINDS.get(name);
  if (whole) return whole;
  const colon = name.indexOf(':');
  if (colon >= 0) return SCRIPT_KINDS.get(name.slice(0, colon)) ?? 'other';
  const hyphen = name.lastIndexOf('-');
  if (hyphen <= 0) return 'other';
  const word = name.slice(0, hyphen);
  const run = name.slice(hyphen + 1);
  return RUN_KINDS.has(run) || VARIANTS.get(word)?.has(run) ? SCRIPT_KINDS.get(word) ?? 'other' : 'other';
}

const FIXERS = set('fix format fmt prettier codemod autofix');
const NAME_PARTS = /[:\-_.]/;
/**
 * Is a package script or a make target named for rewriting the code — lint-fix, lint:fix, format, fmt,
 * codemod? Running it changes files, whatever it exits with. A name that also says `check`
 * (format:check, prettier-check) only reports.
 */
function fixes(name) {
  const parts = name.split(NAME_PARTS);
  return !parts.includes('check') && parts.some((part) => FIXERS.has(part));
}

const PM_INSTALLS = set('install ci add i');
const PM_CHANGES = set('install ci add i remove uninstall update upgrade');
const PM_RUNS = set('run run-script');
const PM_EXECS = set('exec dlx x');
/** Tools that live in node_modules/.bin — and node itself —, which pnpm, yarn and bun start by their bare name: `yarn tsc`, `pnpm vitest run`. */
const NODE_BINS = set('jest vitest mocha ava playwright cypress tsc vue-tsc eslint biome prettier stylelint vite webpack rollup esbuild next nuxt node');
/** What a package manager is asked to do, with `yarn workspace <name>` stepped over. */
const pmCall = (c) => (c.name === 'yarn' && c.sub === 'workspace' ? { sub: c.rest[1] ?? '', rest: c.rest.slice(2) } : c);
/** The package script a call runs, '' when it runs none: `npm run x` — and the bare `x` that pnpm, yarn and bun take for a script. */
function scriptName(c) {
  const { sub, rest } = pmCall(c);
  return PM_RUNS.has(sub) ? operands(rest, c.valued)[0] ?? '' : c.name === 'npm' ? '' : sub;
}

function packageManager(c) {
  const { sub } = pmCall(c);
  if (PM_INSTALLS.has(sub)) return 'install';
  if (c.name === 'npm' && !PM_RUNS.has(sub)) return sub === 'test' || sub === 't' || sub === 'tst' ? 'test' : 'other';   // npm only `test` and its short forms
  return scriptKind(scriptName(c));
}

const NODE_VALUED = set('-r --require --import --loader --experimental-loader -C --conditions --env-file --test-reporter --test-reporter-destination --test-name-pattern --test-skip-pattern --test-concurrency --test-shard --watch-path --inspect-port --title --input-type --stack-trace-limit');
const NODE_INLINE = set('-e --eval -p --print -c --check -i --interactive -');
const SCRIPT_DIRS = set('scripts script tools');

/** How node is called: with a verdict of its own (`--test`, `--run <script>`, inline code), or on a script file at argv[at]. */
function nodeCall(argv) {
  let i = 1;
  for (; i < argv.length && argv[i].startsWith('-'); i += NODE_VALUED.has(argv[i]) ? 2 : 1) {
    if (argv[i] === '--test') return { kind: 'test' };
    if (argv[i] === '--run') return { kind: scriptKind(argv[i + 1] ?? '') };   // a package script, without npm
    if (NODE_INLINE.has(argv[i])) return { kind: 'other' };
  }
  const dirs = (argv[i] ?? '').split(/[\\/]/);
  const file = dirs.pop();
  return { dirs, file, stem: file.replace(/\.[cm]?[jt]sx?$/, ''), at: i };
}

/**
 * `node --test` — or a script that is the project's own check, which only its place and its name can
 * say: directly in scripts/, script/ or tools/, and named as a package script would be (scripts/test.js,
 * tools/lint.mjs). A file that merely has such a word in its name or path (src/types.js, build.config.js)
 * is any program.
 */
function nodeScript({ argv }) {
  const call = nodeCall(argv);
  if (call.kind) return call.kind;
  return SCRIPT_DIRS.has(call.dirs.at(-1)) ? scriptKind(call.file.replace(/\.[cm]?js$/, '')) : 'other';
}

/** Index of the module a python call runs with -m; -1 when it runs a file, inline code or nothing. */
function pythonModuleAt(argv) {
  for (let i = 1; i < argv.length && argv[i].startsWith('-'); i += argv[i] === '-W' || argv[i] === '-X' ? 2 : 1) {
    if (argv[i] === '-m') return i + 1 < argv.length ? i + 1 : -1;
    if (argv[i] === '-c' || argv[i] === '-') return -1;
  }
  return -1;
}

const NODE_CODE = set('-e --eval -p --print -pe');
/**
 * Where node or python takes its program from in its own words: the code it is handed (`{ code }`: node's -e, --eval, -p,
 * --print or -pe, also `--eval=…`; python's -c, also behind other letters, `-Ic`, or glued, `-c'…'`), or stdin (`{ stdin: true }`:
 * `python -`, `node` given no script — also behind an option that reads none, `node --version`, which is not told apart: what
 * its heredoc holds is read all the same) — or null: it runs a file or a module, or it is neither. Read up to the script, whose
 * words are its own arguments (`node -e … x`: x is an argument too).
 */
export function programOf(argv) {
  const tool = toolName(argv[0] ?? '');
  if (tool !== 'node' && tool !== 'python') return null;
  let i = 1;
  for (; i < argv.length && argv[i].length > 1 && argv[i].startsWith('-'); i += 1) {
    const w = argv[i];
    if (w === '--') { i += 1; break; }
    if (tool === 'node') {
      const eq = w.startsWith('--') ? w.indexOf('=') : -1;
      if (NODE_CODE.has(eq > 0 ? w.slice(0, eq) : w)) return { code: eq > 0 ? w.slice(eq + 1) : argv[i + 1] ?? '' };
      if (NODE_VALUED.has(w)) i += 1;
      continue;
    }
    if (w.startsWith('--')) { if (w === '--check-hash-based-pycs') i += 1; continue; }
    // python's short options run together: -c takes the rest of the word or the next one, as -W and -X do; -m ends them with a module
    for (let k = 1; k < w.length; k += 1) {
      if (w[k] === 'c') return { code: k + 1 < w.length ? w.slice(k + 1) : argv[i + 1] ?? '' };
      if (w[k] === 'm') return null;
      if (w[k] === 'W' || w[k] === 'X') { if (k + 1 === w.length) i += 1; break; }
    }
  }
  return i >= argv.length || argv[i] === '-' ? { stdin: true } : null;
}

/** Tools that only start another tool, and the words of the tool a call of theirs starts (null when it does something else). */
const STARTERS = new Map();
const starter = (names, inner) => { for (const name of names.split(' ')) STARTERS.set(name, inner); };
// pnpm --filter web exec jest --ci · npm exec -- jest · yarn tsc --noEmit
starter('npm pnpm yarn bun', (argv) => {
  const c = subcommand(argv);
  const { sub, rest } = pmCall(c);
  if (PM_EXECS.has(sub)) return launch(rest[0] === '--' ? rest.slice(1) : rest).argv;
  return c.name !== 'npm' && NODE_BINS.has(toolName(sub)) ? [sub, ...rest] : null;
});
// python -m pytest -q · py -m mypy src (unittest has no name of its own: python stays the tool)
starter('python', (argv) => { const m = pythonModuleAt(argv); return m > 0 && argv[m] !== 'unittest' ? argv.slice(m) : null; });
// node node_modules/jest/bin/jest.js --ci: the runner, started by hand
starter('node', (argv) => { const call = nodeCall(argv); return call.dirs?.includes('node_modules') && NODE_BINS.has(call.stem) ? [call.stem, ...argv.slice(call.at + 1)] : null; });

/** The words of the tool that does the work: `python -m pytest -q` → pytest -q, `pnpm --filter web exec jest` → jest. */
function resolve(argv) {
  let real = argv;
  for (let hop = 0; hop < MAX_HOPS && real.length; hop += 1) {
    const inner = STARTERS.get(toolName(real[0]))?.(real);
    if (!inner?.length) break;
    real = inner;
  }
  return real;
}

const MAVEN_TESTS = set('test verify integration-test');
const MAVEN_BUILDS = set('compile package verify install');
/** Maven options whose value is the next word: a profile, a module or a file named `test` is no goal. */
const MAVEN_VALUED = set('-f --file -pl --projects -P --activate-profiles -s --settings -gs --global-settings -t --toolchains -gt --global-toolchains -T --threads -l --log-file -rf --resume-from -b --builder -D --define --color');
const MAVEN_SKIPS = /^(?:skipTests|maven\.test\.skip)(?:=true)?$/;
/**
 * Maven 3.9 reads `-vq` as -v and the word `q`: a word of letters whose first letter is an option of its own is that
 * option and the rest (measured: `-vq`, `-ve`, `-hq` print and stop; `-qv`, `-Bv` make a goal of the letter and fail).
 * So a cluster that holds v or h checks nothing — unless its first letter takes a value (`-Pdev`, `-Dhttp…`, `-sh`).
 */
const MAVEN_VALUE_LETTERS = 'DPfslbtT';
const MAVEN_SHOWS = /^-[A-Za-z]*[vh]/;
function maven({ argv }) {
  const goals = [];
  let skipped = false;
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (!w.startsWith('-')) goals.push(w);
    else if (MAVEN_VALUED.has(w)) { i += 1; skipped ||= (w === '-D' || w === '--define') && MAVEN_SKIPS.test(argv[i] ?? ''); }
    else if (/^-[A-Za-z]+$/.test(w) && !MAVEN_VALUE_LETTERS.includes(w[1]) && MAVEN_SHOWS.test(w)) return 'other';
    else skipped ||= w.startsWith('-D') && MAVEN_SKIPS.test(w.slice(2));
  }
  if (!skipped && goals.some((g) => MAVEN_TESTS.has(g))) return 'test';
  return goals.some((g) => MAVEN_BUILDS.has(g)) ? 'build' : 'other';
}

/**
 * Gradle options whose value is the next word (-P and -D only when nothing is attached to them); `-x` names a task that
 * is left out. The second line: those of gradle's own tasks (`test --tests x`, `dependencies --configuration x`,
 * `help --task x`). Any other option takes no value: the word after it is a task.
 */
const GRADLE_VALUED = set('-x --exclude-task -p --project-dir -b --build-file -c --settings-file -g --gradle-user-home -I --init-script -P --project-prop -D --system-prop --console --warning-mode --max-workers --priority --include-build --project-cache-dir --dependency-verification --write-verification-metadata --update-locks --configuration-cache-problems '
  + '--tests --configuration --dependency --variant --task --group --property --args --gradle-version --distribution-type --gradle-distribution-url --gradle-distribution-sha256-sum --network-timeout --type --dsl --test-framework --project-name --package --java-version');
/**
 * Gradle's short options that take a value, attached or as the next word; the others can stand together in one word.
 * `-m` (--dry-run) and `-v` (--version) run no task, wherever they stand in such a word before a letter that takes a value
 * (`-qm`, `-mq`; not `-Dm=1`, whose m is the value of -D). Nor do --status and --stop, which only talk to the daemons.
 */
const GRADLE_SHORT_VALUED = set('b c D F g I M P p x');
const GRADLE_NO_RUN = set('--status --stop');
const GRADLE_TESTS = /^(?:test|check)$|^test[A-Z]|Test$/;
const GRADLE_CLEANS = /^clean(?![a-z])/;                  // clean, cleanTest: the rule that deletes what a task made — it runs none (measured: `gradle cleanTest` ran no test, exit 0)
const CAMEL = /(?=[A-Z0-9])/;
/**
 * Does the name `name` stand for `task` — a task's name, or a project's? Gradle takes it in any case and abbreviated
 * (`te`, `TEST`, `iT` for integrationTest; `l` for the project lib) — measured with Gradle 8.14. Read wider than Gradle
 * does (it prefers a task of exactly that name): what may stand for it does. One too long to be a name is taken to.
 */
function leavesOut(name, task) {
  if (name === '') return false;
  if (name.length > 200 || task.length > 200) return true;
  if (task.toLowerCase().startsWith(name.toLowerCase())) return true;
  const want = name.split(CAMEL);
  const have = task.split(CAMEL);
  return want.length <= have.length && want.every((part, k) => have[k].toLowerCase().startsWith(part.toLowerCase()));
}
/**
 * A task as gradle is given it: its name, and the path of its project — null when it has none, '' for the root (`:test`).
 * `test` names the task in every project, `:lib:test` and `lib:test` (from the root) only lib's.
 */
function gradleTask(word) {
  const w = word.startsWith('=') ? word.slice(1) : word;                     // -x=:test (measured: it leaves :test out)
  const k = w.lastIndexOf(':');
  return { path: k < 0 ? null : w.slice(w[0] === ':' ? 1 : 0, Math.max(k, 0)), name: w.slice(k + 1) };
}
/** Do the project paths of an exclusion and of a task name the same project? Each part may be abbreviated, as a task's name may. */
function sameProject(left, task) {
  if (left.length > 200 || task.length > 200) return true;
  const want = left === '' ? [] : left.split(':');
  const have = task === '' ? [] : task.split(':');
  return want.length === have.length && want.every((part, k) => leavesOut(part, have[k]));
}
/**
 * Does the exclusion `left` leave out the task `task` (both from gradleTask)? A name with no project leaves the task out in
 * every project; one with a project only that project's (measured in a multi-project build: `test -x :lib:test` ran app's
 * test, exit 1). A task with no project runs in every project, so only an exclusion of every project's — or of the root's,
 * read as the build's only project (measured in a single-project build: `test -x :test` ran no test) — leaves it all out.
 */
function excludes(left, task) {
  if (!leavesOut(left.name, task.name)) return false;
  if (left.path === null) return true;
  return task.path === null ? left.path === '' : sameProject(left.path, task.path);
}
const GRADLE_PAIRS = 4096;                                // a task against a left-out name: compared this often at most; beyond, every check is taken as left out
/**
 * The category of a gradle call: its tasks, less those -x or --exclude-task leaves out (`gradle test -x test` runs no
 * test). `check` is a test run because it runs `test`, whatever else is left out (measured: `check -x integrationTest`,
 * `-x checkstyleTest` … still ran test); with test itself left out it runs the other verification tasks — checkstyle,
 * pmd and the like —, a lint run (measured: `check -x test` ran checkstyleMain and failed with it, exit 1).
 */
function gradle({ argv }) {
  const tasks = new Map();
  const out = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (!w.startsWith('-')) { if (!tasks.has(w)) tasks.set(w, gradleTask(w)); }   // :app:test, testDebugUnitTest, integrationTest
    else if (w === '-x' || w === '--exclude-task') out.push(argv[(i += 1)] ?? '');
    else if (w.startsWith('--exclude-task=')) out.push(w.slice(15));
    else if (GRADLE_VALUED.has(w)) i += 1;
    else if (GRADLE_NO_RUN.has(w)) return 'other';
    else if (w.startsWith('-x')) out.push(w.slice(2));                       // -xtest, -x=test (measured: both leave test out)
    else if (/^-[A-Za-z]+$/.test(w)) {
      let runs = true;
      i += cluster(argv, i, GRADLE_SHORT_VALUED, (c, v) => { if (c === 'x') out.push(v); }, (c) => { if (c === 'm' || c === 'v') runs = false; });
      if (!runs) return 'other';
    }
  }
  const left = [...new Set(out)].map(gradleTask);
  let budget = GRADLE_PAIRS;
  /** Is the task left out? */
  const gone = (task) => left.some((name) => {
    budget -= 1;
    return budget < 0 || excludes(name, task);
  });
  let best = 'other';
  for (const task of tasks.values()) {
    const { name } = task;
    let kind = GRADLE_CLEANS.test(name) ? 'other' : GRADLE_TESTS.test(name) ? 'test' : name === 'build' || name === 'assemble' ? 'build' : 'other';
    if (kind === 'other' || better(best, kind) === best) continue;          // nothing it could add
    if (left.length && gone(task)) continue;
    // check without its own test task: the project's, or every project's when it names none
    if (name === 'check' && left.length && gone({ path: task.path, name: 'test' })) kind = 'lint';
    best = better(best, kind);
  }
  return best;
}

/**
 * GNU make's long options (4.3, and 4.4's): the short option each stands for — or a name of its own where it has none —
 * and whether it takes a value: 1 always, 2 only after `=` (and, for -j and -l, a number in the next word). getopt takes
 * a prefix for the option it begins (`--tou` is --touch, `--re` --recon) and refuses one that begins options standing
 * for different letters (`--t`: touch or trace; `--qu`: question or quiet) — measured with GNU make 4.3.
 */
const MAKE_LONG = new Map(Object.entries({
  'always-make': ['B', 0], 'assume-new': ['W', 1], 'assume-old': ['o', 1], 'check-symlink-times': ['L', 0], debug: ['d', 2], directory: ['C', 1], 'dry-run': ['n', 0],
  'environment-overrides': ['e', 0], eval: ['E', 1], file: ['f', 1], help: ['h', 0], 'ignore-errors': ['i', 0], 'include-dir': ['I', 1], jobs: ['j', 2],
  'jobserver-auth': ['jobserver-auth', 1], 'jobserver-fds': ['jobserver-fds', 1], 'jobserver-style': ['jobserver-style', 1], 'just-print': ['n', 0], 'keep-going': ['k', 0],
  'load-average': ['l', 2], makefile: ['f', 1], 'max-load': ['l', 2], 'new-file': ['W', 1], 'no-builtin-rules': ['r', 0], 'no-builtin-variables': ['R', 0], 'no-keep-going': ['S', 0],
  'no-print-directory': ['no-print-directory', 0], 'no-silent': ['no-silent', 0], 'old-file': ['o', 1], 'output-sync': ['O', 2], 'print-data-base': ['p', 0], 'print-directory': ['w', 0],
  question: ['q', 0], quiet: ['s', 0], recon: ['n', 0], shuffle: ['shuffle', 2], silent: ['s', 0], stop: ['S', 0], 'sync-mutex': ['sync-mutex', 1], touch: ['t', 0], trace: ['trace', 0],
  version: ['v', 0], 'warn-undefined-variables': ['warn-undefined-variables', 0], 'what-if': ['W', 1],
}));
const MAKE_NAMES = [...MAKE_LONG.keys()];
/** The long option a `--name` stands for: [letter, takes] — or null when it begins none, or the letters it may be when it begins several. */
function makeLong(name) {
  const exact = MAKE_LONG.get(name);
  if (exact || name === '') return exact ?? null;
  let found = null;
  let letters = '';
  for (const full of MAKE_NAMES) {
    if (!full.startsWith(name)) continue;
    const [c, takes] = MAKE_LONG.get(full);
    if (found === null) found = [c, takes];
    else if (found[0] !== c || found[1] !== takes) found[2] = true;
    if (c.length === 1) letters += c;
  }
  return found?.[2] ? { ambiguous: letters } : found;
}
/** What a letter of make's does to a call: n, q, p, v, h and t stop a check from being read in it (see makeCall). */
function makeLetter(call, c) {
  if (!'nqpvht'.includes(c)) return;
  call.stops = true;
  call.pretends ||= c === 'n' || c === 'v' || c === 'h';
  call.dry ||= c === 'n';
  call.asks ||= c === 'q';
  call.touch ||= c === 't';
}
/** A definition of the flags make reads from its environment or its command line: `MAKEFLAGS=t`, `MAKEFLAGS:=t`, `GNUMAKEFLAGS+=n`. */
const MAKE_FLAGS_SET = /^(?:GNU)?MAKEFLAGS(\+|:{1,3}|\?|!)?=/;
/**
 * What the MAKEFLAGS definitions a call may read say together; count: how many there are; names: which variables they
 * set — 1 MAKEFLAGS, 2 GNUMAKEFLAGS (make reads both).
 */
const noFlags = () => ({ stops: false, pretends: false, dry: false, asks: false, touch: false, count: 0, names: 0 });
const both = (a, b) => ({ stops: a.stops || b.stops, pretends: a.pretends || b.pretends, asks: a.asks || b.asks, touch: a.touch || b.touch, count: a.count + b.count, names: a.names | b.names });
const flagsName = (word) => (word.startsWith('GNU') ? 2 : 1);
/** A definition of the same variables as all of `env`'s replaces them; one of another adds to them. */
const replaced = (env, def) => (env && env.names & ~def.names ? both(env, def) : def);
/**
 * Reads make's options in words[from…] into `call`. env: they come from MAKEFLAGS, where a plain word is no target and
 * -C sends make nowhere (it is ignored there). A cluster of short options is read letter by letter up to the first that
 * takes a value — the value is the rest of the word, or the next word: `-kn` is a dry run, `-fnightly.mk` is not.
 */
function makeOptions(words, from, call, env) {
  for (let i = from; i < words.length; i += 1) {
    const w = words[i];
    if (w.length < 2 || w[0] !== '-') {
      if (env) continue;
      const set = MAKE_FLAGS_SET.exec(w);
      if (set) addFlags(w.slice(set[0].length), set[1] === '!', call.flags ??= noFlags(), false, flagsName(w));   // a variable of the command line, which make reads as it reads its environment
      else if (!ASSIGNMENT.test(w)) call.targets.push(w);
      continue;
    }
    if (w[1] === '-') {
      const eq = w.indexOf('=');
      const long = makeLong((eq < 0 ? w : w.slice(0, eq)).slice(2));
      if (long === null) continue;                                         // no option of make's: it stops with an error, and runs nothing
      if (long.ambiguous !== undefined) { call.stops = true; call.touch ||= long.ambiguous.includes('t'); continue; }   // … as it does for a prefix that begins several
      const [c, takes] = long;
      makeLetter(call, c);
      if (takes === 1 && eq < 0) { const value = words[i += 1]; if (c === 'C' && !env) call.dir = further(call.dir, value); }
      else if (takes === 1 && c === 'C' && !env) call.dir = further(call.dir, w.slice(eq + 1));
      else if (takes === 2 && eq < 0 && (c === 'j' || c === 'l') && /^[\d.]+$/.test(words[i + 1] ?? '')) i += 1;
      continue;
    }
    for (let k = 1; k < w.length; k += 1) {
      const c = w[k];
      if ('nqpvht'.includes(c)) makeLetter(call, c);
      else if ('CfIoWE'.includes(c)) { const value = k < w.length - 1 ? w.slice(k + 1) : words[i += 1]; if (c === 'C' && !env) call.dir = further(call.dir, value); break; }
      else if (c === 'j' || c === 'l' || c === 'O') { if (k === w.length - 1 && c !== 'O' && /^[\d.]+$/.test(words[i + 1] ?? '')) i += 1; break; }   // -j8, -j 8, -Oline: what follows the letter is its value
    }
  }
}
/**
 * The letters written in a value, its expansions taken out — `$X`, `${X}`, `$(…)`, `$((…))` and `` `…` `` add none:
 * `-j$(nproc)` is `-j`. A decision (DECISIONS): a cooperative agent does not hide a dry run in a variable, so
 * `MAKEFLAGS=$X make test` with X=n is given up for `MAKEFLAGS="-j$(nproc)" make test`, which is common.
 */
function unexpanded(value) {
  if (!UNTOLD.test(value)) return value;
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const c = value[i];
    if (c === '`') { const end = value.indexOf('`', i + 1); i = end < 0 ? value.length : end; continue; }
    if (c !== '$') { out += c; continue; }
    const next = value[i + 1];
    if (next === '(' || next === '{') {                                     // to the bracket that closes it
      const close = next === '(' ? ')' : '}';
      let depth = 0;
      for (i += 1; i < value.length; i += 1) {
        if (value[i] === next) depth += 1;
        else if (value[i] === close && (depth -= 1) === 0) break;
      }
    } else if (next !== undefined && /[\w@*#?$!-]/.test(next)) {           // $X, $1, $@, $$ …
      i += 1;
      if (/\w/.test(next)) while (i + 1 < value.length && /\w/.test(value[i + 1])) i += 1;
    } else out += c;
  }
  return out;
}
/**
 * Adds one MAKEFLAGS definition to `into`. make reads its value (measured with GNU make 4.3) as words split at blanks, the
 * first given a dash when it has none and is no variable: `t` is -t, `kt` -k -t, `j8 t` only -j8. Only the letters written
 * count (see unexpanded). `!=` (`command`) takes a command's output, which could hold any flag: no check can be read in
 * the call, and it could touch. Of what holds a recipe back, only n and q do there in both places (measured: v stops
 * make from the environment, not from the command line; h is ignored in both). `line`: the definition was made by
 * another command of the line, so only what it could add counts, never that it holds a recipe back.
 */
function addFlags(value, command, into, line = false, name = 1) {
  into.count += 1;
  into.names |= name;
  const flags = noFlags();
  if (command) { flags.stops = true; flags.touch = true; }
  else {
    const words = unexpanded(value).trim().split(/[ \t]+/);
    if (words[0] && words[0][0] !== '-' && !words[0].includes('=')) words[0] = `-${words[0]}`;
    makeOptions(words, 0, flags, true);
  }
  into.stops ||= flags.stops;
  into.touch ||= flags.touch;
  if (!line) { into.pretends ||= flags.dry; into.asks ||= flags.asks; }
}
/**
 * What a make call asks for. stops: no check can be read from it — it prints, asks or lists (-n, -q, -p, -v, -h), or
 * touches the targets instead of running their recipes (-t) · pretends: it does nothing at all (-n, -v, -h) · asks: it
 * runs no recipe (-q) · touch: it creates or touches the targets (-t; measured: -q does not stop it, -n does; -p prints
 * its data base and then runs as usual) · targets · dir: where -C sends it. `env`: the MAKEFLAGS of its environment
 * (makeEnvOf). A definition of MAKEFLAGS on the command line overrides the environment's, and a later one an earlier:
 * so a dry run or a question that MAKEFLAGS asks for holds only when it is the one definition the call can read.
 */
function makeCall(argv, env = null) {
  const call = { stops: false, pretends: false, dry: false, asks: false, touch: false, targets: [], dir: undefined, flags: null };
  makeOptions(argv, 1, call, false);
  const flags = call.flags && env ? both(call.flags, env) : call.flags ?? env;
  if (flags) {
    call.stops ||= flags.stops;
    call.touch ||= flags.touch;
    if (flags.count === 1) { call.pretends ||= flags.pretends; call.asks ||= flags.asks; }
  }
  return call;
}

/**
 * The MAKEFLAGS a make call finds in its environment: the definitions written before it (`MAKEFLAGS=t make test`,
 * `env MAKEFLAGS=t make`), and what the rest of the line set before it (`line`, from makeEnvs(); null when nothing did) —
 * unless the call's own words replace that (`export MAKEFLAGS=n; MAKEFLAGS=-j8 make test` reads -j8; measured: the
 * recipe ran) or take it away (`env -u MAKEFLAGS make`, `env -i make`).
 */
function makeEnvOf(seg, line) {
  const env = prefixFlags(seg, false);
  if (!line) return env;
  const kept = line.names & ~dropped(seg);
  if (!kept) return env;
  return env ? (kept & ~env.names ? both(env, line) : env) : line;
}
/**
 * The MAKEFLAGS definitions among the words written before a command — `MAKEFLAGS=t make`, `sudo MAKEFLAGS=n sh -c …` —,
 * or null. A later one replaces an earlier one of the same variable (`MAKEFLAGS=t MAKEFLAGS=-k make`: -k), `+=` adds to
 * it. `line`: see addFlags.
 */
function prefixFlags(seg, line) {
  let env = null;
  for (const w of stepped(seg)) {
    const set = MAKE_FLAGS_SET.exec(w);
    if (!set) continue;
    const def = noFlags();
    addFlags(w.slice(set[0].length), set[1] === '!', def, line, flagsName(w));
    env = set[1] === '+' && env ? both(env, def) : replaced(env, def);
  }
  return env;
}
/** The variables (names, as in noFlags) a launcher before the command takes out of its environment: `env -u MAKEFLAGS`, and all of them with `env -i` or `env -`. */
function dropped(seg) {
  let names = 0;
  const words = stepped(seg);
  for (let i = 0; i < words.length; i += 1) {
    if (commandName(words[i]) !== 'env') continue;
    for (i += 1; i < words.length && words[i][0] === '-' && words[i] !== '--'; i += 1) {
      const w = words[i];
      if (w === '-' || w === '--ignore-environment') { names |= 3; continue; }
      if (w === '--unset' || w.startsWith('--unset=')) { const v = w.includes('=') ? w.slice(8) : words[(i += 1)] ?? ''; if (/^(?:GNU)?MAKEFLAGS$/.test(v)) names |= flagsName(v); continue; }
      if (w === '--chdir' || w === '--split-string') { i += 1; continue; }
      if (w[1] === '-') continue;
      for (let k = 1; k < w.length; k += 1) {                                // -i, and -u/-C/-S with the rest of the word or the next one as their value
        if (w[k] === 'i') { names |= 3; continue; }
        if (!'uCS'.includes(w[k])) continue;
        const v = k < w.length - 1 ? w.slice(k + 1) : words[(i += 1)] ?? '';
        if (w[k] === 'u' && /^(?:GNU)?MAKEFLAGS$/.test(v)) names |= flagsName(v);
        break;
      }
    }
    i -= 1;
  }
  return names;
}
const NAMES_MAKEFLAGS = /makeflags/i;
const isMake = (seg) => toolName(resolve(seg.argv)[0] ?? '') === 'make';
/** POSIX: a word that names MAKEFLAGS for a builtin that assigns it a value of its own — `read MAKEFLAGS`, `printf -v MAKEFLAGS`, `declare -n R=MAKEFLAGS`. */
const NAMES_FLAGS = /^(?:-v)?(?:GNU)?MAKEFLAGS(?:$|\+?=)|=(?:GNU)?MAKEFLAGS$/;
const ASSIGNS_BY_NAME = set('read printf mapfile readarray getopts let');
/** PowerShell: what sets the environment variable (`$env:MAKEFLAGS = …`, `Set-Item env:MAKEFLAGS …`, [Environment]::SetEnvironmentVariable) — not what only reads it. */
const PS_SETS_FLAGS = /\$\{?env:(?:gnu)?makeflags\}?\s*(?:,|(?:[-+*/%]|\?\?)?=(?!=))|(?<![$\w{])env:\\?(?:gnu)?makeflags(?!\w)|SetEnvironmentVariable/i;
/** … and the one form whose value is read: `$env:MAKEFLAGS = 't'`, a plain word or a string with no expansion in it. */
const PS_FLAGS_VALUE = /^\$\{?env:(?:gnu)?makeflags\}?\s*\+?=\s*(?:'([^']*)'|"([^"`$]*)"|([^\s'"`$;|&(){}]+))\s*$/i;
/**
 * What a command other than make does to MAKEFLAGS in the shell it runs in, read as another command's definition (see
 * addFlags): `MAKEFLAGS=t`, `export MAKEFLAGS=t`, `declare -x MAKEFLAGS=t`, PowerShell's `$env:MAKEFLAGS = 't'` — env, and
 * whether it replaces what the variable held (`=`) or adds to it (`+=`) —, or `unset MAKEFLAGS` and `export -n MAKEFLAGS`
 * (clears: the variables make no longer finds). One that sets it to a value not written here (`read MAKEFLAGS`,
 * `$env:MAKEFLAGS = $f`) could set any flag. Null when it does none of that: `echo $MAKEFLAGS`, `export MAKEFLAGS` and
 * `echo MAKEFLAGS=t` define nothing.
 */
function setsFlags(seg, ps) {
  if (ps) {
    if (!PS_SETS_FLAGS.test(seg.raw)) return null;
    const m = PS_FLAGS_VALUE.exec(seg.raw);
    const env = noFlags();
    addFlags(m ? m[1] ?? m[2] ?? m[3] : '', !m, env, true, /\$\{?env:gnu/i.test(seg.raw) ? 2 : 1);
    return { env, replaces: m !== null && !/^\S+\s*\+=/.test(seg.raw), clears: 0 };
  }
  const { argv } = seg;
  if (!argv.length) {                                                       // MAKEFLAGS=t, alone: it sets the shell's own
    const env = prefixFlags(seg, true);
    return env && { env, replaces: !stepped(seg).some((w) => /^(?:GNU)?MAKEFLAGS\+=/.test(w)), clears: 0 };
  }
  if (argv[0] === 'unset' || (argv[0] === 'export' && argv.includes('-n'))) {
    let clears = 0;
    if (!argv.includes('-f')) for (const w of argv.slice(1)) if (/^(?:GNU)?MAKEFLAGS$/.test(w)) clears |= flagsName(w);
    return clears ? { env: null, replaces: false, clears } : null;
  }
  let env = null;
  let replaces = true;
  if (DECLARES.has(argv[0])) {
    for (let i = 1; i < argv.length; i += 1) {
      const w = argv[i];
      const set = MAKE_FLAGS_SET.exec(w);
      const def = noFlags();
      if (set) addFlags(w.slice(set[0].length), false, def, true, flagsName(w));
      else if (NAMES_FLAGS.test(w) && w.includes('=')) { addFlags('', true, def, true); replaces = false; }   // declare -n R=MAKEFLAGS: R stands for it from then on
      else continue;
      if (set?.[1] === '+') replaces = false;
      env = replaced(env, def);
    }
  } else if (ASSIGNS_BY_NAME.has(argv[0]) && argv.some((w, i) => NAMES_FLAGS.test(w) && (argv[0] !== 'printf' || w.startsWith('-v') || argv[i - 1] === '-v'))) {
    env = noFlags();
    addFlags('', true, env, true);
    replaces = false;
  }
  return env && { env, replaces, clears: 0 };
}
/**
 * What MAKEFLAGS each make call of the line reads, besides its own words (makeEnvOf adds the definitions written before
 * it): what the commands before it in run order set in its own shell — or in a shell it was started from — and what a
 * command that starts a shell handed to it (`MAKEFLAGS=t bash -c 'make test'`). A definition after the call, in another
 * shell (a subshell, a pipeline, the background, `bash -c` of its own) or in a command that only reads the name says
 * nothing to it (measured with GNU make 4.3: `make test && export MAKEFLAGS=n`, `make test; unset MAKEFLAGS`, `echo
 * $MAKEFLAGS; make test` each ran the recipe). A definition sure to have run — not after `&&` or `||`, not a condition,
 * not in a branch or a loop — replaces what came before it, and `unset` takes it away; any other adds to it, as what may
 * hold. One made in a function's body (`bodies`) holds for every call after it, wherever the function is called; and in
 * PowerShell one holds for every call after it, as the environment of the process. Null when the line names no MAKEFLAGS.
 */
function makeEnvs(command, segments, notes, ps, bodies) {
  if (!NAMES_MAKEFLAGS.test(command)) return null;
  const own = new Map();                                                    // shell → what was set in it, with what it found
  const nests = new Map();                                                  // shell → how many branches and loops are open in it
  const envs = new Map();
  let floating = null;
  const found = (shell) => { for (let s = shell; s; s = s.up) { const env = own.get(s); if (env !== undefined) return env.count ? env : null; } return null; };
  const kept = [];                                                          // a list sent to the background: what its shell had before it
  for (let k = 0; k < segments.length; k += 1) {
    const seg = segments[k];
    const shell = notes.shells[k];
    const backs = notes.back.get(seg);
    if (backs) for (let j = backs.length - 2; j >= 0; j -= 2) kept.push({ shell: backs[j], had: own.has(backs[j]), env: own.get(backs[j]), last: backs[j + 1] });
    if (isMake(seg)) {
      const env = found(shell);
      const all = env && floating ? both(env, floating) : env ?? floating;
      if (all) envs.set(seg, all);
    } else if (NAMES_MAKEFLAGS.test(seg.raw) && seg.sep !== '|' && notes.pre[k] !== '|') {   // a pipeline runs each command in a subshell
      const set = setsFlags(seg, ps);
      const was = found(shell);
      const sure = (notes.pre[k] === '' || notes.pre[k] === ';') && !seg.cond && !nests.get(shell);
      if (set?.env && (ps || bodies.has(seg))) floating = floating ? both(floating, set.env) : set.env;
      else if (set?.env) own.set(shell, sure && set.replaces ? replaced(was, set.env) : was ? both(was, set.env) : set.env);
      else if (set && sure && (!was || !(was.names & ~set.clears))) own.set(shell, noFlags());
      // A shell, or a handed line, started with MAKEFLAGS before it: what it runs finds it. eval runs it in this shell.
      const handed = !ps && seg.argv.length ? prefixFlags(seg, true) : null;
      if (handed && (inline(seg.argv, ps, stopAt(seg)) || (SHELLS.has(seg.argv[0]) && readsStdin(seg.argv)))) {
        const next = notes.shells[k + 1];
        const there = next && (next === shell || next.up === shell) ? found(next) : undefined;
        if (there !== undefined) own.set(next, next === shell ? (there ? both(there, handed) : handed) : replaced(there, handed));
      }
    }
    if (OPENS.test(seg.raw)) nests.set(shell, (nests.get(shell) ?? 0) + 1);
    else if (CLOSES.has(seg.argv[0]) && nests.get(shell)) nests.set(shell, nests.get(shell) - 1);
    while (kept.at(-1)?.last === seg) { const back = kept.pop(); if (back.had) own.set(back.shell, back.env); else own.delete(back.shell); }
  }
  return envs;
}

function make({ argv, env }) {
  const call = makeCall(argv, env);
  if (call.stops) return 'other';
  let best = 'other';
  for (const target of call.targets) best = better(best, target === 'all' ? 'build' : scriptKind(target));
  return call.targets.length ? best : 'build';                               // bare `make` builds the default target
}

const CARGO = new Map(Object.entries({ test: 'test', t: 'test', check: 'typecheck', c: 'typecheck', clippy: 'lint', build: 'build', b: 'build', add: 'install' }));
const PRETTIER_CHECKS = set('--check -c --list-different -l');

/** What a tool is: a category, or a function of its call — {name, sub, rest, valued, argv} — that says. */
const KINDS = new Map();
const define = (names, rule) => { for (const name of names.split(' ')) KINDS.set(name, rule); };
const bySub = (table) => { const subs = new Map(Object.entries(table)); return (c) => subs.get(c.sub) ?? 'other'; };
define('npm pnpm yarn bun', packageManager);
define('jest mocha ava pytest rspec phpunit ctest nox', 'test');
define('vitest tox', (c) => (c.sub === 'list' || c.sub === 'init' || c.sub === 'config' ? 'other' : 'test'));
define('playwright', bySub({ test: 'test' }));
define('cypress', bySub({ run: 'test' }));
define('node', nodeScript);
define('python', (c) => (c.argv[pythonModuleAt(c.argv)] === 'unittest' ? 'test' : 'other'));
// go test, vet and build print their commands and run none with -n; go test -c compiles the tests and runs none.
const GO_TRUE = '(?:=(?:1|t|T|true|TRUE|True))?$';
const GO_PRINTS = new RegExp(`^--?n${GO_TRUE}`);
const GO_COMPILES = new RegExp(`^--?c${GO_TRUE}`);
// go test -list with a pattern lists the tests and runs none, with or without the test. prefix (measured with go 1.24;
// an empty pattern, `-list=`, runs them). `-list` and `--list` as words of their own are in NO_RUN_FLAGS.
const GO_LISTS = /^--?(?:test\.)?list(?:=.|$)/;
const GO_KINDS = new Map(Object.entries({ test: 'test', vet: 'lint', build: 'build' }));
define('go', (c) => {
  if (c.sub === 'get') return 'install';
  const kind = GO_KINDS.get(c.sub) ?? 'other';
  if (kind === 'other' || c.rest.some((w) => GO_PRINTS.test(w))) return 'other';
  return kind === 'test' && c.rest.some((w) => GO_COMPILES.test(w) || GO_LISTS.test(w)) ? 'other' : kind;
});
define('cargo', (c) => (c.sub === 'nextest' ? (c.rest[0] === 'list' ? 'other' : 'test') : CARGO.get(c.sub) ?? 'other'));
// PowerShell's Pester tests (whether its exit status says how they went: reported()).
define('invoke-pester', 'test');
// MSBuild builds the targets it is told to (-t:, /t:, -target:, any case, `,` or `;` between them; `//t:` as Git Bash has it
// written) or the project's default ones: Clean and Restore alone build nothing, and neither do its version, its help, the
// preprocessed project (-pp) or the list of targets (-ts). -getTargetResult builds the targets it reports on as -target does,
// along with any others, so its names join the list. -getProperty and -getItem write out values after evaluating the
// project and build nothing, unless a target is built as well. A target switch that names no target — no `:`, or nothing but
// separators after it — is a switch missing the value it requires, and MSBuild stops on it before anything is built (for -t
// and -target, MSB1004: Microsoft Learn; -getTargetResult, which takes target names the same way, is read alike: not run here).
const MSBUILD_TARGETS = /^(?:--?|\/\/?)(?:t(?:arget)?|gettargetresult)(?::(.*))?$/is;
const MSBUILD_NO_BUILD = set('clean restore');
const MSBUILD_STOPS = /^(?:--?|\/\/?)(?:ver(?:sion)?|h(?:elp)?|\?|pp|preprocess|ts|targets)(?::.*)?$/is;
const MSBUILD_EVALUATES = /^(?:--?|\/\/?)get(?:property|item)(?::.*)?$/is;
/** What MSBuild does with these words (its own, after the name, after `dotnet msbuild` or after `dotnet build`). */
function msbuild(words) {
  if (words.some((w) => MSBUILD_STOPS.test(w))) return 'other';
  if (words.some((w) => MSBUILD_EVALUATES.test(w)) && !words.some((w) => MSBUILD_TARGETS.test(w))) return 'other';
  const lists = words.flatMap((w) => { const m = MSBUILD_TARGETS.exec(w); return m ? [(m[1] ?? '').split(/[,;]/).filter(Boolean)] : []; });
  if (lists.some((names) => !names.length)) return 'other';
  const targets = lists.flat();
  return targets.length && targets.every((t) => MSBUILD_NO_BUILD.has(t.toLowerCase())) ? 'other' : 'build';
}
define('msbuild', (c) => msbuild(c.argv.slice(1)));
// dotnet build is `dotnet msbuild -restore` and hands MSBuild the switches it does not read itself (Microsoft Learn, dotnet
// build). Its own -t|--target takes the targets after `:`, `=` or a space (System.CommandLine) and passes them on as -target;
// with no value — nothing after it, or an option next — it is refused, read here as the -target: that names none.
const DOTNET_TARGET = /^(?:-t|--target)(?:[:=](.*))?$/s;
function dotnetBuild(rest) {
  const words = [];
  for (let i = 0; i < rest.length; i += 1) {
    const m = DOTNET_TARGET.exec(rest[i]);
    if (m === null) words.push(rest[i]);
    else if (m[1] !== undefined) words.push(`-target:${m[1]}`);
    else words.push(`-target:${rest[i + 1] === undefined || rest[i + 1].startsWith('-') ? '' : rest[(i += 1)]}`);
  }
  return msbuild(words);
}
// dotnet test's -t is its --list-tests (Microsoft Learn, dotnet test with VSTest): it lists the tests and runs none. After build it is --target.
define('dotnet', (c) => (c.sub === 'msbuild' ? msbuild(c.rest) : c.sub === 'build' ? dotnetBuild(c.rest) : c.sub === 'test' ? (c.rest.includes('-t') ? 'other' : 'test') : 'other'));
define('swift', (c) => (c.sub === 'test' ? (c.rest[0] === 'list' ? 'other' : 'test') : c.sub === 'build' ? 'build' : 'other'));   // swift test list: the names only
define('bazel mix flutter', bySub({ test: 'test' }));
define('deno', bySub({ test: 'test', check: 'typecheck', lint: 'lint' }));
define('mvn', maven);
define('gradle', gradle);
define('make', make);
define('tsc vue-tsc mypy pyright', 'typecheck');
define('eslint biome flake8 pylint stylelint shellcheck', 'lint');
/**
 * ruff lints with `check` (and `format --check`; see rewrites()) — not when it only lists the files or shows the
 * settings — and with no subcommand at all in older versions (`ruff .`); rule, config, linter, clean, version, help,
 * analyze and server lint nothing (measured with ruff 0.16). Its global --config takes the next word.
 */
const RUFF_NO_LINT = set('rule config linter clean version help analyze server generate-shell-completion');
function ruffCall(argv) {
  let i = 1;
  while (i < argv.length && argv[i].startsWith('-')) i += argv[i] === '--config' ? 2 : 1;
  return { sub: argv[i] ?? '', rest: argv.slice(i + 1) };
}
define('ruff', (c) => {
  const { sub, rest } = ruffCall(c.argv);
  return RUFF_NO_LINT.has(sub) || (sub === 'check' && flag(rest, '--show-files', '--show-settings')) ? 'other' : 'lint';
});
/**
 * golangci-lint lints with `run`, and checks the format with `fmt` told to show a diff (-d, --diff, --diff-colored: it
 * exits 1 on a misformatted file and leaves it as it was), as `ruff format --check` does. linters, formatters, help,
 * version, config, cache, completion, custom, migrate and fmt without a diff do not, nor does a bare call, which prints
 * its usage (measured with golangci-lint 2.5). Its global --color takes the next word.
 */
const GOLANGCI_VALUED = set('--color --cpu-profile-path --mem-profile-path --trace-path');
function golangciCall(argv) {
  let i = 1;
  while (i < argv.length && argv[i].startsWith('-')) i += GOLANGCI_VALUED.has(argv[i]) ? 2 : 1;
  return { sub: argv[i] ?? '', rest: argv.slice(i + 1) };
}
/** golangci-lint fmt told to show what it would change instead of changing it: -d, --diff or --diff-colored (--stdin prints the file). */
const golangciDiff = (rest) => flag(rest, '--diff', '--diff-colored') || letters(rest).includes('d');
define('golangci-lint', (c) => {
  const { sub, rest } = golangciCall(c.argv);
  return sub === 'run' || (sub === 'fmt' && golangciDiff(rest) && !flag(rest, '--stdin')) ? 'lint' : 'other';
});
define('prettier', (c) => (c.argv.some((w) => PRETTIER_CHECKS.has(w)) ? 'lint' : 'other'));
define('vite webpack rollup esbuild next nuxt docker', bySub({ build: 'build' }));
define('git gh', 'git');
define('pip', bySub({ install: 'install' }));
define('uv', bySub({ pip: 'install', sync: 'install', add: 'install' }));
define('apt apt-get brew dnf winget choco', bySub({ install: 'install' }));

/**
 * Does a check's exit status say how it went? Pester's Invoke-Pester sets $LASTEXITCODE to the number of failed tests and exits
 * or throws on them only when told to: -CI (which sets Run.Exit), -EnableExit (any start only it has), or a configuration's
 * Run.Exit or Run.Throw, which is not read here. Otherwise the line's exit status is not the tests': pwsh -Command ends on the
 * last command's $?, not on $LASTEXITCODE (about_Pwsh). A switch given a value is on only when switchValue() knows it is true.
 */
function reported(seg) {
  const argv = resolve(seg.argv);
  if (toolName(argv[0] ?? '') !== 'invoke-pester') return true;
  return argv.some((w) => {
    const m = /^-([a-z]+)(?::(.*))?$/is.exec(w);
    const name = m?.[1].toLowerCase();
    return (name === 'ci' || (name?.length >= 2 && 'enableexit'.startsWith(name))) && (m[2] === undefined || switchValue(m[2]) === true);
  });
}

// Commands whose exit status 1 may mean "nothing found" or "different". Claude Code records no error for a line that exits 1 and
// ends in one of them, or in `git diff` or `git grep` — whichever command of the line the 1 came from (GROUND-TRUTH §2).
const SOFT_ENDS = set('grep egrep fgrep rg find diff test [');
const SOFT_GIT = set('diff grep');
const endsSoftly = ({ argv }) => SOFT_ENDS.has(argv[0]) || (argv[0] === 'git' && SOFT_GIT.has(subcommand(argv).sub));

// PowerShell's numeric literals (about_Numeric_Literals): decimal, 0x or 0b digits; a fraction and an exponent; a type suffix
// (y uy s us l ul u n d); a multiplier (kb mb gb tb pb); any case.
const PS_NUMBER = /^[+-]?(?:0x([0-9a-f]+)|0b([01]+)|(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?)(?:[lsynd]|u[lsy]?)?(kb|mb|gb|tb|pb)?$/i;
/**
 * The value PowerShell gives a switch written `-Name:value`, read from a literal: true for `$true` and a number not zero, false for
 * `$false` and a zero, null when it cannot be known here — a variable, an expression, a literal it does not take, nothing at all.
 * PowerShell binds a switch only to a Boolean or a number ("Boolean parameters accept only Boolean values and numbers"), whatever
 * gives it; a malformed number is a parse error or a bare string, which it refuses. A number with a fraction or an exponent is known
 * to be true only from 1 up: the long suffix makes 1.2345e-5L the integer 0, and 1e-400 is 0 as a double (about_Numeric_Literals).
 */
export function switchValue(value) {
  if (/^\$true$/i.test(value)) return true;
  if (/^\$false$/i.test(value)) return false;
  const m = PS_NUMBER.exec(value);
  if (m === null) return null;
  if (/^[0.]*$/.test(m[1] ?? m[2] ?? m[3])) return false;
  if (m[3] === undefined || (!m[3].includes('.') && m[4] === undefined)) return true;
  const times = m[5] ? 1024 ** ' kmgtp'.indexOf(m[5][0].toLowerCase()) : 1;
  return Math.abs(Number(m[3] + (m[4] ?? ''))) * times >= 1 ? true : null;
}

/** The category of a tool call — of words resolve() has been through. `env`: what its environment says to make (makeEnvOf). */
function kind(argv, env = null) {
  if (!argv.length) return 'other';
  const rule = KINDS.get(toolName(argv[0]));
  if (rule === undefined || typeof rule === 'string') return rule ?? 'other';
  return rule({ ...subcommand(argv), argv, env });
}

const INFO_FLAGS = set('--version --help -h -? /?');
/** Flags that make a checker list, show its configuration, set itself up or compile and stop: nothing ran, nothing is proven. */
const NO_RUN_FLAGS = set('--collect-only --collectonly --co --fixtures --markers --setup-plan --listTests --list-tests --showConfig --listFilesOnly --clearCache --init --install-types --print-config --no-run --list -list --show-only --dry-run --dry');
const V_IS_VERBOSE = set('ctest mvn gradle');            // elsewhere -V prints the version and stops
/** Short flags that print and stop for one tool only: `tsc -v` is its version, `pytest -v` a verbose run. */
const OWN_STOPS = new Map(Object.entries({
  tsc: set('-v'), eslint: set('-v'), jest: set('-v'), ctest: set('-N'), tox: set('-l -a --listenvs --listenvs-all'), nox: set('-l'),
  mvn: set('-v -version -help'),                                    // the version or the usage, whatever goals follow
  swift: set('-l'),                                                 // --list-tests (dotnet test's -t: the dotnet rule)
  bazel: set('--nobuild --check_up_to_date --check_tests_up_to_date'),   // stops after the analysis, or only asks what is up to date
  // pytest 9.1, measured: each sets up, lists or shows, and runs no test (--cache-show takes a value after `=`)
  pytest: set('--setup-only --setuponly --setup-plan --setupplan --fixtures --funcargs --fixtures-per-test --markers --cache-show'),
}));
/**
 * The same for a boolean of bazel's written with a value: true, 1, yes, t or y, and false, 0, no, f or n, in any case —
 * anything else is an error. `--build=false` builds nothing; `--check_up_to_date=true` only asks.
 */
const BAZEL_TRUE = /^(?:true|1|yes|t|y)$/i;
const BAZEL_FALSE = /^(?:false|0|no|f|n)$/i;
const BAZEL_STOPS = /^--(?:(build)|check_(?:tests_)?up_to_date)=(.*)$/s;
function bazelStops(w) {
  const m = BAZEL_STOPS.exec(w);
  return m !== null && (m[1] ? !BAZEL_TRUE.test(m[2]) : !BAZEL_FALSE.test(m[2]));
}
/** `words`: everything on the command, so that `npm test -- --help` counts; `tool`: the one that would read -V. */
function stops(words, tool) {
  const name = toolName(tool);
  const version = !V_IS_VERBOSE.has(name);
  const own = OWN_STOPS.get(name) ?? NONE;
  const bazel = name === 'bazel';
  // A tool's own long option may carry its value after `=` (`--cache-show=x`) — bazel's booleans say there whether they hold.
  const owns = (w) => own.has(w) || (!bazel && w.startsWith('--') && w.includes('=') && own.has(w.slice(0, w.indexOf('='))));
  return words.some((w) => INFO_FLAGS.has(w) || NO_RUN_FLAGS.has(w) || (version && w === '-V') || owns(w) || (bazel && bazelStops(w)));
}

const REWRITE_FLAG = /^--(?:fix|write|apply|apply-unsafe|unsafe-fixes)(?:=|$)/;
/** A linter told to rewrite what it finds, or a formatter: it changes the code instead of checking it. */
function rewrites(argv) {
  if (argv.some((w) => REWRITE_FLAG.test(w))) return true;
  const tool = toolName(argv[0]);
  if (tool === 'ruff' || tool === 'biome') return (tool === 'ruff' ? ruffCall(argv) : subcommand(argv)).sub === 'format' && !flag(argv, '--check', '--diff');
  return KINDS.get(tool) === packageManager && argv.some((w) => /^lint[\w:.-]*fix/.test(w));       // npm run lint:fixall
}

/** `line`: what the commands before this one set MAKEFLAGS to, from makeEnvs(). */
function categoryOf(seg, line = null) {
  if (seg.cond) return 'other';                          // `! npm test`, `if npm test; then …`: the status decides a branch, it is not reported
  const argv = resolve(seg.argv);
  const category = kind(argv, toolName(argv[0] ?? '') === 'make' ? makeEnvOf(seg, line) : null);
  if (!VERIFYING.has(category)) return category;
  // Printing a version or a list of tests checks nothing, and neither does a tool that rewrites the code.
  if (stops(seg.argv, argv[0])) return 'other';
  return category === 'lint' && rewrites(argv) ? 'other' : category;
}

// ── where a command runs ────────────────────────────────────────────────────────────────────────
// Only what the same command line states, and nothing more: a variable it gave a literal value, the
// directory a `cd` at the top level took it to, mktemp and the temp directory variables. Whatever
// is not stated stays as written, and is judged as a path of the project. Once the line does
// something this reader does not follow (see forgets), every command is judged as written as well.
// A place (`at`) is {cwd, dir, vars, up, nest, of, now, held}: cwd the session's directory · dir where
// the line has gone — '' nowhere yet, null somewhere nobody can tell · vars what was assigned
// there, name → value, null for a value that cannot be followed · up the place it started from ·
// nest how many `if`s and loops are open in it · of the shell it belongs to · now {raw, read,
// literal, ps}, one for all places: the command being read, as written; whether it writes a `$` in
// single quotes or behind a backslash — such a `$` may be a character, so none of its words is
// filled in; the command that was last looked at for that; and whether the line is PowerShell ·
// held: what a command after `&&` set — {dir, names} — which is known only as long as its chain
// goes on (see settle).

const TEMP_VARS = set('TMPDIR TMP TEMP RUNNER_TEMP');
// PowerShell names the temp directory through the environment only: $TEMP is a variable like any other, $env:TEMP is not.
const PS_TEMP = /\$(?:env:(te?mp|tmpdir)(?!\w)|\{env:(te?mp|tmpdir)\})/gi;
/** PowerShell: the variable a command assigns — `$name = …`, `$script:name += …`. Its value is not read. */
const PS_SET = /^\$\{?(?:\w+:)?(\w+)\}?\s*(?:[-+*/%]|\?\?)?=(?!=)/;
/** … and what a command does to one of those names other than read it: `$env:TEMP = …`, `[string]$env:TEMP = …`, `$env:TMP, $x = …`, `Set-Item env:TEMP …`. */
const PS_TEMP_SET = /\$\{?env:(te?mp|tmpdir)\}?\s*(?:,|(?:[-+*/%]|\?\?)?=(?!=))|(?<![$\w{])env:\\?(te?mp|tmpdir)(?!\w)/gi;
/** The names a PowerShell command makes unknown, as expand() looks them up. */
function psSets(raw) {
  const names = raw[0] === '$' ? PS_SET.exec(raw)?.slice(1) ?? [] : [];
  if (raw.includes(':')) for (const m of raw.matchAll(PS_TEMP_SET)) names.push(`env:${(m[1] ?? m[2]).toUpperCase()}`);
  return names;
}
const TEMP = '/tmp';                                     // stands for the temp directory, wherever it really is
const FOLLOWED = 1024;                                   // a value or a directory longer than this is not followed
const ROOTED = /^(?:[\\/~]|[A-Za-z]:(?:[\\/]|$))/;
const VARIABLE = /\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?::?-([^{}]*))?\})/g;
const MKTEMP = /\$\(\s*mktemp((?:\s+[^\s()`$'"|;&<>]+)*)\s*\)|`\s*mktemp((?:\s+[^\s()`$'"|;&<>]+)*)\s*`/g;
const UNTOLD = /[$`]/;                                   // an expansion is left: the value is not known
const LITERAL_DOLLAR = /'[^']*\$|\\\$/;                  // '$S' and \$S name no variable

/** What the line assigned to a name: its value, null when that cannot be followed, undefined when the line never did. */
function assigned(at, name) {
  for (let place = at; place; place = place.up) {
    const value = place.vars?.get(name);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** What `mktemp` with these words makes: a file in the temp directory `tmp`, its template — or undefined when an option puts it somewhere else. */
function made(words, tmp) {
  let template = '';
  let temp = false;
  for (const w of words.split(/\s+/)) {
    if (w === '') continue;
    if (w.startsWith('-p') || w.startsWith('--tmpdir=')) return undefined;
    if (w[0] !== '-') template = w; else if (w === '--tmpdir' || (w[1] !== '-' && w.includes('t'))) temp = true;
  }
  return template === '' ? `${tmp}/mktemp` : temp ? `${tmp}/${template}` : template;
}

// PowerShell's other spellings of a path in the temp directory, as one word holds them: [IO.Path]::GetTempPath() — which
// ends in a separator — bare or in "$(…)"; a temp directory added to a string, ([IO.Path]::GetTempPath() + 'x.txt'); or
// joined to a name, (Join-Path $env:TEMP x.txt). A string with anything to expand in it is not followed.
const PS_ROOT = String.raw`\$env:(?:te?mp|tmpdir)(?!\w)|\$\{env:(?:te?mp|tmpdir)\}|\[(?:System\.)?IO\.Path\]::GetTempPath\(\)`;
const PS_STRING = String.raw`'([^'$\x60]*)'|"([^"$\x60]*)"`;
const PS_SUM = new RegExp(String.raw`^\(\s*(${PS_ROOT})\s*\+\s*(?:${PS_STRING})\s*\)$`, 'i');
const PS_JOIN = new RegExp(String.raw`^\(\s*Join-Path\s+(?:-Path\s+)?(?:(${PS_ROOT})|\(\s*(${PS_ROOT})\s*\))\s+(?:-ChildPath\s+)?(?:${PS_STRING}|([^\s()'"$\x60]+))\s*\)$`, 'i');
const PS_TEMP_CALL = /\$\(\s*(\[(?:System\.)?IO\.Path\]::GetTempPath\(\))\s*\)/gi;
const PS_GET_TEMP = /\[(?:System\.)?IO\.Path\]::GetTempPath\(\)/gi;
const PS_TEMP_NAMES = ['env:TMP', 'env:TEMP', 'env:TMPDIR'];           // what GetTempPath() reads, on Windows and elsewhere
/** A PowerShell word with those spellings put in the temp directory's own words — GetTempPath() only while the line has set none of what it reads. */
function psTempWord(word, at) {
  let w = word.includes('$(') ? word.replace(PS_TEMP_CALL, '$1') : word;
  if (w[0] === '(') {
    let m = PS_SUM.exec(w);
    if (m) w = m[1] + (m[2] ?? m[3]);
    else if ((m = PS_JOIN.exec(w))) w = `${m[1] ?? m[2]}\\${m[3] ?? m[4] ?? m[5]}`;
  }
  if (!/gettemppath/i.test(w) || PS_TEMP_NAMES.some((name) => assigned(at, name) !== undefined)) return w;
  return w.replace(PS_GET_TEMP, `${TEMP}/`);
}

/** A word with what the line states put in: the variables it assigned, mktemp, the temp directory variables. Anything else stays as written. */
function expand(word, at) {
  const { now } = at;
  if (!UNTOLD.test(word) && !(now.ps && word.includes('::'))) return word;
  if (now.read !== now.raw) { now.read = now.raw; now.literal = LITERAL_DOLLAR.test(now.raw); }   // looked at once for each command
  if (now.literal) return word;
  // mktemp makes its file in TMPDIR: where the line set that, the file is there — and nowhere anyone can tell when what it set cannot be followed.
  const temp = word.replace(MKTEMP, (whole, a, b) => { const tmp = assigned(at, 'TMPDIR'); return (tmp === null ? undefined : made(a ?? b ?? '', tmp ?? TEMP)) ?? whole; });
  const told = (now.ps ? psTempWord(temp, at).replace(PS_TEMP, (whole, a, b) => (assigned(at, `env:${(a ?? b).toUpperCase()}`) === undefined ? TEMP : whole)) : temp).replace(VARIABLE, (whole, plain, braced, fallback) => {
    const name = plain ?? braced;
    const value = assigned(at, name);
    if (value !== undefined) return value ?? whole;
    return TEMP_VARS.has(name) && !now.ps ? fallback ?? TEMP : whole;    // ${TMPDIR:-.}: unset, it is the fallback — so the fallback is what is judged
  });
  return told.length > FOLLOWED ? word : told;
}

/** `to` as seen from the directory `from`, with `.` and `..` taken out; a rooted path stays where it is. */
function seenFrom(from, to) {
  const path = (from && !ROOTED.test(to) ? `${from}/${to}` : to).replace(/\\/g, '/');
  const root = /^(?:(?:[A-Za-z]:)?\/+|~[^/]*\/?|[A-Za-z]:)/.exec(path)?.[0] ?? '';
  const parts = [];
  for (const part of path.slice(root.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.length && parts.at(-1) !== '..') parts.pop();
    else if (!root.endsWith('/') || root[0] === '~') parts.push(part);       // above the root there is nothing; above anything else there is
  }
  return root.replace(/\/{2,}$/, '/') + parts.join('/');
}

/** A directory option given twice adds up: `make -C a -C b` works in a/b. */
const further = (dir, next) => (dir === undefined || next === undefined || ROOTED.test(next) ? next : `${dir}/${next}`);

/** Where a shell stands: in its own place, or — while it has assigned nothing and gone nowhere — in that of the shell that started it. */
const placeOf = (shell) => shell.at ?? (shell.at = placeOf(shell.up));
/** … and its own place, to write into: what a subshell assigns and where it goes ends with it. */
function ownPlace(shell) {
  const at = placeOf(shell);
  if (at.of !== shell) shell.at = { cwd: at.cwd, dir: at.dir, vars: null, up: at, nest: 0, of: shell, now: at.now };
  return shell.at;
}

const OPENS = /^(?:if|for|while|until|case|select)\b/;   // … what follows may run, or not, or many times
const CLOSES = set('fi done esac');
const LEAVES = set('pushd popd chdir set-location sl push-location pop-location');   // they change the directory in ways this reader does not follow
const DECLARES = set('export readonly declare local typeset');
/** The commands follow() has something to do for — besides a segment of assignments, and one that is a condition: `if`, `while` and `until` are none of a segment's words, they show as cond. */
const FOLLOWS = new Set(['for', 'read', 'unset', 'case', 'select', 'cd', ...DECLARES, ...CLOSES, ...LEAVES]);

/**
 * Commands that change a variable or the directory in a way this reader does not follow: a sourced file, a
 * function — which does what it does whenever it is called —, a trap, the builtins that assign by a name of
 * their own, an array element. From the first of them on, what the line states — before it or after — is
 * not enough to call a write scratch or a check elsewhere: see analyzeCommand. (`env -C dir cmd` moves cmd
 * alone, and is followed: see chdirs.)
 */
const FORGETS = set('. source let read getopts mapfile readarray trap function');
// How a command that defines a function begins: in PowerShell `function` or `filter` — a filter is a function whose body
// is its process block (about_Functions); a workflow is not, it runs in Windows Workflow Foundation —, …
const FUNCTION = /^(?:function|filter)\s/i;
const DEFINES = /^(?:function\s|[^\s=$]+\s*\(\s*\))/;    // … and in a POSIX shell, where `name()` and `name(){` do it too
const ARRAY_SET = /^[A-Za-z_]\w*\[[^=]*\]\+?=/;          // S[0]=src: for the shell S is its first element
const NAMEREF = /^-[A-Za-z]*n/;                          // declare -n R=S: R is another name for S from then on
function forgets(seg, ps) {
  const { argv, words } = seg;
  const name = argv[0];
  if (name === undefined) return false;
  if (FORGETS.has(name) || ARRAY_SET.test(words[0] ?? '')) return true;
  if (name === 'printf') return (argv[1] ?? '').startsWith('-v');
  if (DECLARES.has(name)) return argv.some((w, i) => i > 0 && (ARRAY_SET.test(w) || (name !== 'export' && name !== 'readonly' && NAMEREF.test(w))));
  // PowerShell has a `select` and a `name()` of its own: Select-Object, and a method call — and a filter is a function.
  return ps ? FUNCTION.test(seg.raw) : name === 'select' || DEFINES.test(seg.raw);
}

/**
 * The functions a line defines — `name()`, `function name` and, in PowerShell, `function` or `filter` —: each defining
 * command with the name it defines, how its body changes the shell it is called in, and the commands its body holds.
 * A body in `( … )` runs in a subshell, and changes nothing where it is called.
 */
const POSIX_FUNCTION = /^(?:function\s+([^\s=$(){}'"`\\;&|<>]+)(?:\s*\(\s*\))?|([^\s=$(){}'"`\\;&|<>]+)\s*\(\s*\))\s*/;
const PS_FUNCTION = /^(?:function|filter)\s+(?:(?:global|script|local|private):)?([^\s(){}'"`;&|<>]+)/i;
function definitions(segments, ps) {
  let names = null;
  const bodies = new Set();
  for (const seg of segments) {
    const m = (ps ? PS_FUNCTION : POSIX_FUNCTION).exec(seg.raw);
    if (!m) continue;
    const body = holds(seg);
    if (!body.length) continue;
    (names ??= new Map()).set(seg, { name: (m[1] ?? m[2]).toLowerCase(), subshell: !ps && seg.raw[m[0].length] === '(', size: body.length, text: seg.raw.slice(m[0].length) });
    for (const inner of body) bodies.add(inner);
  }
  return { names, bodies };
}

/**
 * What calling a function does to the shell it is called in, read from its body once that has been followed (the body
 * stands before its definition, in its own shell): where the body went — `dir`, undefined when it went nowhere; `from`:
 * the directory the body was read from, and `rooted`: whether it went to a directory written out in full, so that it gets
 * there from wherever it is called —, the names it assigned, and whether it changes files.
 */
function called(def, k, segments, notes, wrote) {
  const first = k - def.size;
  const inner = notes.shells[first];
  const body = placeOf(inner);
  const fn = { dir: undefined, from: body.dir, rooted: false, names: [], writes: false };
  for (let j = first; j < k; j += 1) fn.writes ||= wrote[j] === 1;
  if (def.subshell || body.of !== inner) return fn;
  fn.from = body.up?.dir;
  if (body.dir !== fn.from) fn.dir = body.dir;
  if (body.vars) fn.names = [...body.vars.keys()];
  for (let j = first; j < k; j += 1) {
    if (notes.shells[j] !== inner) continue;
    const { argv } = segments[j];
    if (argv[0] === 'cd') { const to = operands(argv.slice(1)); fn.rooted = to.length === 1 && ROOTED.test(to[0]) && !UNTOLD.test(to[0]) && to[0][0] !== '~'; }
    else if (LEAVES.has(argv[0])) fn.rooted = false;
  }
  return fn;
}

/**
 * A shell's variables, with the order they were assigned in. A function called again resets only what was assigned
 * since its last call: a body that assigns a thousand names, called a thousand times, must not cost a million.
 */
class Vars extends Map {
  log = [];
  set(key, value) { this.log.push(key); return super.set(key, value); }
}

/**
 * A call of a function the line defined: what its body did happens here — the directory it went to, the names it
 * assigned, now unknown — as a `cd` would (see follow). A body that went to a directory written out in full gets there
 * from wherever it is called, and the line says so as written too (`written`): a call in the line's own shell, sure to run.
 */
function call(seg, fn, shell, pre, written, main) {
  if (seg.sep === '|' || seg.sep === '&') return;                          // in a pipeline or the background it changes nothing here
  const at = ownPlace(shell);
  if (fn.dir !== undefined) {
    const unsure = seg.cond || at.nest > 0 || pre === '||' || pre === '|' || seg.sep === '||';
    const dir = unsure || fn.dir === null || (at.dir !== fn.from && !fn.rooted) ? null : fn.dir;
    at.dir = dir;
    if (pre === '&&') (at.held ??= { dir: false, names: [] }).dir = true;
    if (dir !== null && fn.rooted && shell === main && pre !== '&&') written.dir = dir;
  }
  if (fn.names.length) {
    const vars = at.vars ??= new Vars();
    const since = vars instanceof Vars ? fn.applied?.get(vars) : undefined;
    const names = since === undefined ? fn.names : vars.log.slice(since).filter((name) => (fn.own ??= new Set(fn.names)).has(name));
    for (const name of names) vars.set(name, null);
    if (vars instanceof Vars) (fn.applied ??= new WeakMap()).set(vars, vars.log.length);
  }
}

const CD = /^(?:(?:builtin|command)\s+)?cd(?:\s|$)/;     // `sudo cd x`, `xargs cd` change nothing in this shell
/**
 * After a command: what it assigned and where it went, for the commands that follow it in the same
 * shell. `sets`: its words when it is nothing but assignments · `pre`: the operator that stands before
 * it in its list.
 */
function follow(seg, sets, shell, pre) {
  const name = seg.argv[0];
  // After `||`, as a condition, in a branch or a loop nobody can say whether the command ran; in a pipeline or the background it runs in a process of its own.
  const unsure = (at) => seg.cond || at.nest > 0 || pre === '||' || pre === '|' || seg.sep === '|' || seg.sep === '&';
  // After `&&` it ran only if the chain got to it: what it sets is known while that chain goes on, and no longer.
  const hold = (at) => (pre === '&&' ? at.held ??= { dir: false, names: [] } : null);
  const words = sets ?? (DECLARES.has(name) ? operands(seg.argv.slice(1)) : null);
  if (words) {
    const at = ownPlace(shell);
    const vars = at.vars ??= new Vars();
    for (const w of words) {
      const eq = w.indexOf('=');
      if (eq < 0) { if (name !== 'export' && name !== 'readonly') vars.set(w, null); continue; }   // `local S` starts S afresh; `export S` leaves it as it is
      const plus = w[eq - 1] === '+';                    // S+=x appends to what nobody followed
      const key = w.slice(0, plus ? eq - 1 : eq);
      const value = plus || unsure(at) ? null : expand(w.slice(eq + 1), at);
      vars.set(key, value === null || UNTOLD.test(value) || value.length > FOLLOWED ? null : value);
      hold(at)?.names.push(key);
    }
  } else if (name === 'for' && seg.argv[1]) (ownPlace(shell).vars ??= new Vars()).set(seg.argv[1], null);   // the loop gives it a value on every round
  else if (name === 'read' || name === 'unset') { const at = ownPlace(shell); for (const w of operands(seg.argv.slice(1))) (at.vars ??= new Vars()).set(w, null); }
  if (OPENS.test(seg.raw)) ownPlace(shell).nest += 1;
  else if (CLOSES.has(name)) { const at = placeOf(shell); if (at.of === shell && at.nest > 0) at.nest -= 1; }
  if (name === 'cd' && seg.sep !== '|' && seg.sep !== '&') {                // in a pipeline or the background it changes nothing here
    const at = ownPlace(shell);
    const named = operands(seg.argv.slice(1));
    const to = expand(named[0] ?? '~', at);
    // When it may not have run — also before `||` — the directory is unknown from here on; `cd -`, a variable and a second operand say nothing either.
    const lost = unsure(at) || seg.sep === '||' || named.length > 1 || !CD.test(seg.raw) || to === '-' || UNTOLD.test(to) || (at.dir === null && !ROOTED.test(to));
    const dir = lost ? null : seenFrom(at.dir || at.cwd, to);
    at.dir = dir === null || dir.length > FOLLOWED ? null : dir;
    const held = hold(at);
    if (held) held.dir = true;
  } else if (LEAVES.has(name)) ownPlace(shell).dir = null;
}

/** The chain has ended, or turned to its other branch: whether the commands after its `&&` ran, nobody can say from here on. */
function settle(at) {
  if (at.held.dir) at.dir = null;
  for (const name of at.held.names) at.vars.set(name, null);
  at.held = null;
}

/** The directory option of the tools that have one: where the tool works, whatever directory the shell is in. */
const WORKDIR = new Map(Object.entries({ git: set('-C'), npm: set('--prefix'), pnpm: set('-C --dir'), yarn: set('--cwd'), cargo: set('--manifest-path'), pytest: set('--rootdir') }));
function toolDir(argv) {
  if (!argv.length) return undefined;
  const tool = toolName(argv[0]);
  if (tool === 'make') return makeCall(argv).dir;
  const names = WORKDIR.get(tool);
  if (!names) return undefined;
  const globals = tool === 'git' ? GLOBAL_VALUES.get(tool) : null;           // git reads -C before the subcommand only: `git commit -C HEAD` is something else
  let dir;
  for (let i = 1; i < argv.length && argv[i] !== '--'; i += 1) {
    const w = argv[i];
    const eq = w.indexOf('=');
    if (names.has(w)) dir = further(dir, argv[i += 1]);
    else if (eq > 0 && names.has(w.slice(0, eq))) dir = further(dir, w.slice(eq + 1));
    else if (globals && !w.startsWith('-')) break;
    else if (globals?.has(w)) i += 1;
  }
  return dir !== undefined && tool === 'cargo' ? dir.replace(/[\\/]?[^\\/]*$/, '') || '.' : dir;   // the directory of Cargo.toml
}

/**
 * Was the command started by `sudo -i` or `sudo --login` (`-iu deploy`, `-u deploy -i`, `--logi`)? Then a login shell runs
 * it in the target user's home directory (measured: `cd /tmp && sudo -i pwd` prints /root), wherever the line was.
 */
const SUDO_LOGIN = /^--lo(?:g(?:in?)?)?$/;              // getopt takes a prefix; `--lo` is ambiguous (--login-class) and runs nothing
function loginShell(seg) {
  const words = stepped(seg);
  const valued = LAUNCHERS.get('sudo').valued;
  for (let i = 0; i < words.length; i += 1) {
    if (commandName(words[i]) !== 'sudo') continue;
    for (i += 1; i < words.length && words[i].length > 1 && words[i][0] === '-' && words[i] !== '--'; i += 1) {
      const w = words[i];
      if (w[1] === '-') { if (SUDO_LOGIN.test(w)) return true; if (!w.includes('=') && valued.has(w)) i += 1; continue; }
      for (let k = 1; k < w.length; k += 1) {
        if (w[k] === 'i') return true;
        if (valued.has(`-${w[k]}`)) { if (k === w.length - 1) i += 1; break; }   // the rest of the word, or the next one, is its value
      }
    }
    i -= 1;                                                                   // the word that ended sudo's options may start another launcher
  }
  return false;
}

/**
 * The directories GNU env's -C (--chdir) and sudo's -D (--chdir) send the command they start to, in the order written —
 * or null when none does. `env -C ../other npm test` runs npm in ../other, as `cd ../other && npm test` would (measured:
 * `env -C ../other - python3 -m pytest -q` ran the other tree's tests). getopt takes a prefix of a long option: env's
 * `--c` is --chdir, sudo's `--ch` is ambiguous (--chroot) and only `--chd` is.
 */
const CHDIRS = new Map(Object.entries({ env: ['C', /^--c(?:h(?:d(?:ir?)?)?)?$/], sudo: ['D', /^--chd(?:ir?)?$/] }));
function chdirs(seg) {
  const words = stepped(seg);
  let out = null;
  for (let i = 0; i < words.length; i += 1) {
    const name = commandName(words[i]);
    const spec = CHDIRS.get(name);
    if (!spec) continue;
    const [letter, long] = spec;
    const valued = LAUNCHERS.get(name).valued;
    for (i += 1; i < words.length && words[i].length > 1 && words[i][0] === '-' && words[i] !== '--'; i += 1) {
      const w = words[i];
      if (w[1] === '-') {
        const eq = w.indexOf('=');
        if (long.test(eq < 0 ? w : w.slice(0, eq))) { const to = eq < 0 ? words[(i += 1)] : w.slice(eq + 1); if (to !== undefined) (out ??= []).push(to); }
        else if (eq < 0 && valued.has(w)) i += 1;
        continue;
      }
      for (let k = 1; k < w.length; k += 1) {
        if (!valued.has(`-${w[k]}`)) continue;
        const to = k < w.length - 1 ? w.slice(k + 1) : words[(i += 1)];       // the rest of the word, or the next one, is its value
        if (w[k] === letter && to !== undefined) (out ??= []).push(to);
        break;
      }
    }
    i -= 1;                                                                   // the word that ended its options may start another launcher
  }
  return out;
}
/** The place a command runs in: the shell's, or where env -C and sudo -D send it from there (null: nobody can tell where). */
function moved(seg, at) {
  const dirs = chdirs(seg);
  if (dirs === null) return at;
  let { dir } = at;
  for (const to of dirs) {
    const told = expand(to, at);
    const next = UNTOLD.test(told) || (dir === null && !ROOTED.test(told)) ? null : seenFrom(dir || at.cwd, told);
    dir = next === null || next.length > FOLLOWED ? null : next;
  }
  return { cwd: at.cwd, dir, vars: null, up: at, nest: at.nest, of: null, now: at.now, held: null };
}

/** Does this command run in a directory known to lie outside the session's? Unknown is not outside. */
function ranElsewhere(seg, at) {
  if (!at.cwd) return false;
  const told = toolDir(seg.argv) ?? toolDir(resolve(seg.argv));
  // From the home directory of sudo -i only a directory written out in full leads back: anything else is elsewhere.
  if (loginShell(seg)) {
    const to = told === undefined ? '' : expand(told, at);
    if (UNTOLD.test(to) || !/^(?:[A-Za-z]:)?\//.test(to)) return true;
    const probe = `${seenFrom('', to)}/.`;
    return relPath(probe, at.cwd) === probe;
  }
  let dir = at.dir;
  if (told !== undefined) {
    const to = expand(told, at);
    dir = UNTOLD.test(to) || (dir === null && !ROOTED.test(to)) ? null : seenFrom(dir || at.cwd, to);
  }
  if (!dir || !/^(?:[A-Za-z]:)?\//.test(dir)) return false;                   // nowhere stated, unknown, or under a home directory nobody named
  const probe = `${dir}/.`;
  return relPath(probe, at.cwd) === probe;                                   // relPath gives a path outside the cwd back as it was
}

// ── what a command changes ──────────────────────────────────────────────────────────────────────
// A file change is one that can undo what a check proved. Only scratch locations are exempt — the
// same rule Edit and Write follow: a temp directory or Claude Code's own directory, never a sibling repository.

const DEVICE = /^(?:\/dev\/(?:null|zero|stdout|stderr|tty|fd\/\d+)|nul|\$null)$/i;
/** Is this target or operand a device or a scratch file — read where the line puts it: its variables filled in, a relative path taken from the directory the line went to? */
function scratch(path, at) {
  const told = expand(path, at);
  if (DEVICE.test(told)) return true;
  const left = UNTOLD.test(told);                        // part of it is still unknown
  // What the line itself put together is read with its `.` and `..` taken out; a path written out in full is judged as written.
  const where = at.dir && !ROOTED.test(told) && !UNTOLD.test(told[0] ?? '') ? seenFrom(at.dir, told) : told !== path && !left ? seenFrom('', told) : told;
  return isScratchPath(relPath(where, at.cwd));
}
/** The files a command names to write. None named (xargs or find hands them over) could be any. */
const touches = (paths, at) => paths.length === 0 || paths.some((p) => !scratch(p, at));
/** `2>&1` and `>&-` move a descriptor; every other `>` writes its target. */
const writes = (r) => r.op.includes('>') && !(r.op.endsWith('&') && /^(?:\d+|-)$/.test(r.target));

/**
 * sed, perl and ruby: the files edited in place, or null when nothing says "in place". `takes`: the option
 * letters whose value follows them — a cluster is read up to the first of those, so `-ne` is not `-i`.
 */
function editedInPlace(argv, takes) {
  let inPlace = false;
  let program = false;               // the program came with -e or -f, so every operand is a file
  const files = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (w === '--') { files.push(...argv.slice(i + 1)); break; }
    if (w.length < 2 || w[0] !== '-') files.push(w);
    else if (w[1] === '-') {
      if (w === '--in-place' || w.startsWith('--in-place=')) inPlace = true;
      else if (w === '--expression' || w === '--file') { program = true; i += 1; }
      else if (w.startsWith('--expression=') || w.startsWith('--file=')) program = true;
    } else {
      for (let k = 1; k < w.length; k += 1) {
        if (w[k] === 'i') { inPlace = true; if (w === '-i' && argv[i + 1] === '') i += 1; break; }   // what follows -i is the backup suffix; BSD takes it as a word of its own, often ''
        if (!takes.includes(w[k])) continue;
        if (/[efE]/.test(w[k])) program = true;
        if (k === w.length - 1) i += 1;
        break;
      }
    }
  }
  if (!inPlace) return null;
  return program ? files : files.slice(1);
}

const INTO = set('-t --target-directory');
/** cp and ln write one place: the last operand, or the directory `-t` names. */
function destination(argv) {
  const rest = argv.slice(1);
  const k = rest.findIndex((w) => INTO.has(w) || w.startsWith('--target-directory='));
  if (k >= 0) return [rest[k].includes('=') ? rest[k].slice(rest[k].indexOf('=') + 1) : rest[k + 1] ?? ''];
  const named = operands(rest, set('-S --suffix'));
  return named.length > 1 ? [named.at(-1)] : [];                             // `ln -s ../x` links into the current directory
}

const FIND_RUNS = set('-exec -execdir -ok -okdir');
function findChanges(argv, at, depth) {
  let i = 1;
  while (i < argv.length && /^-[HLP]$/.test(argv[i])) i += 1;
  const roots = [];
  for (; i < argv.length && !/^[-(!]/.test(argv[i]); i += 1) roots.push(argv[i]);
  // What {} stands for is a path under a root: one outside every scratch location, if any root is.
  const found = roots.find((root) => !scratch(root, at)) ?? roots[0] ?? '.';
  for (; i < argv.length; i += 1) {
    if (argv[i] === '-delete') { if (!scratch(found, at)) return true; continue; }
    if (!FIND_RUNS.has(argv[i])) continue;
    let end = i + 1;
    while (end < argv.length && argv[end] !== ';' && argv[end] !== '+' && argv[end] !== '\\') end += 1;
    if (depth < MAX_HOPS && changes(launch(argv.slice(i + 1, end).map((w) => (w === '{}' ? found : w))).argv, at, depth + 1)) return true;
    i = end;
  }
  return false;
}

const STASH_MOVES = set('push save pop apply branch');
const BISECT_MOVES = set('start good bad new old skip reset replay run');
/** Does this git call change files in the working tree? Recording, staging, publishing and creating a branch where HEAD is do not. */
function gitChanges(argv) {
  const { sub, rest } = subcommand(argv);
  const f = letters(rest);
  switch (sub) {
    case 'checkout': case 'switch': {
      // A new branch where HEAD is moves no file; a start point, or any existing branch, brings another tree.
      const creates = sub === 'checkout' ? /[bB]/.test(f) || flag(rest, '--orphan') : /[cC]/.test(f) || flag(rest, '--create', '--force-create', '--orphan');
      return operands(rest).length > (creates ? 1 : 0) || f.includes('f') || flag(rest, '--force', '--discard-changes');
    }
    case 'restore': return !((flag(rest, '--staged') || f.includes('S')) && !(flag(rest, '--worktree') || f.includes('W')));
    case 'reset': return rest.some((w) => /^--(?:ha|me|k)/.test(w));          // --hard, --merge, --keep; the others move HEAD and the index only
    case 'stash': return rest[0] === undefined || rest[0].startsWith('-') || STASH_MOVES.has(rest[0]);
    case 'apply': return !flag(rest, '--check', '--stat', '--numstat', '--summary', '--cached');
    case 'clean': return (f.includes('f') || rest.some((w) => /^--f/.test(w))) && !f.includes('n') && !flag(rest, '--dry-run');
    case 'rm': return !f.includes('n') && !flag(rest, '--cached', '--dry-run');
    case 'mv': return !f.includes('n') && !flag(rest, '--dry-run');
    case 'am': case 'merge': case 'rebase': case 'pull': case 'cherry-pick': case 'revert': return true;
    case 'bisect': return BISECT_MOVES.has(rest[0]);                         // every step checks another commit out
    case 'submodule': return operands(rest)[0] === 'update';
    default: return false;
  }
}

/** The same code with what stands inside its string literals blanked — every offset kept —, so that a word in a string is no call. `quotes`: what a string starts and ends with in that language. */
function blanked(code, quotes = '"\'`') {
  let out = '';
  let from = 0;
  for (let i = 0; i < code.length; i += 1) {
    const c = code[i];
    if (c === '\\') { i += 1; continue; }
    if (!quotes.includes(c)) continue;
    let end = i + 1;
    while (end < code.length && code[end] !== c) end += code[end] === '\\' ? 2 : 1;
    if (end >= code.length) break;                       // it never closes: the rest is left as written
    out += code.slice(from, i + 1) + ' '.repeat(end - i - 1);
    from = end;
    i = end;
  }
  return from ? out + code.slice(from) : code;
}

/** A command line met inside another command — what awk pipes its output into: does a command of it change files? */
function lineChanges(line, at, depth) {
  if (depth >= MAX_HOPS) return true;                    // too deep to read: it could
  const segs = [];
  read(line, false, 0, true, segs, { up: null, at: null }, null);
  return segs.some((seg) => mutates(seg, at, depth + 1));
}

/**
 * awk sends its own output where the program says: '{ print > "out.txt" }' writes a file, '{ print |
 * "sort > out.txt" }' runs a command, '$1 > 5' compares. The file is judged like the target of a shell
 * redirection, the command like a command line. A file name that is not one string is put together
 * when the program runs — it could be any file. A `|` counts only before a string: elsewhere it is
 * an `||` or part of a pattern (/a|b/).
 */
const AWK_OUT = /\bprintf?\b(?:[^;}\n>|]|\|(?![ \t]*")){0,200}?(>>?|\|&?(?=[ \t]*"))[ \t]*/g;
function awkWrites(program, at, depth) {
  if (!program.includes('>') && !program.includes('|')) return false;
  const bare = blanked(program, '"');
  for (const m of bare.matchAll(AWK_OUT)) {
    const open = m.index + m[0].length;
    const close = bare[open] === '"' ? bare.indexOf('"', open + 1) : -1;
    if (close < 0 || !/^[ \t]*(?:[;})\n#]|$)/.test(bare.slice(close + 1, close + 40))) return true;
    const target = program.slice(open + 1, close);
    if (m[1][0] === '|' ? lineChanges(target, at, depth) : !scratch(target, at)) return true;
  }
  return false;
}

/** Tools that write, move or delete files, and when a call of theirs does: (argv, at, depth) → boolean — `at`: the place the command runs in. */
const CHANGERS = new Map();
const changer = (names, rule) => { for (const name of names.split(' ')) CHANGERS.set(name, rule); };
const everyOperand = (valued) => (argv, at) => touches(operands(argv.slice(1), valued), at);
const inPlace = (takes) => (argv, at) => { const files = editedInPlace(argv, takes); return files !== null && touches(files, at); };
changer('sed', inPlace('ef'));
changer('perl', inPlace('eEMmIFxVDC'));
changer('ruby', inPlace('eEIrFxCK'));
// gawk -i inplace — or a program that sends its own output into a file or a command
changer('awk', (argv, at, depth) => argv.some((w, i) => i > 0 && (w === '-iinplace' || w === '--include=inplace' || ((w === '-i' || w === '--include') && argv[i + 1] === 'inplace') || awkWrites(w, at, depth))));
changer('rm rmdir', everyOperand(NONE));
changer('touch', everyOperand(set('-d -r -t --date --reference')));
changer('truncate', everyOperand(set('-s -r --size --reference')));
changer('mv', everyOperand(set('-S --suffix')));                             // what it moves away is changed as much as where it lands
changer('cp ln', (argv, at) => touches(destination(argv), at));
// With no file it only copies to stdout. PowerShell's tee is Tee-Object, which fills a variable instead of a file with -Variable.
changer('tee tee-object', (argv, at) => !argv.some((w) => /^-va/i.test(w)) && operands(argv.slice(1)).some((p) => !scratch(p, at)));
changer('patch', (argv) => !argv.includes('--dry-run'));
changer('find', findChanges);
changer('git', gitChanges);
changer('gh', (argv) => { const c = subcommand(argv); return c.sub === 'pr' && operands(c.rest, c.valued)[0] === 'checkout'; });
/**
 * `npm version <new>` rewrites package.json and its lock (measured: --dry-run does not stop it); given no version it
 * only prints them. `yarn version` with no version asks for one and writes it; `yarn version check` only checks.
 */
const VERSION_VALUED = set('--preid -m --message');
function bumpsVersion(name, rest) {
  if (flag(rest, '--help') || rest.includes('-h')) return false;
  const named = operands(rest, VERSION_VALUED);
  if (name !== 'yarn') return named.length > 0;
  return named[0] !== 'check' || flag(rest, '--interactive') || rest.includes('-i');
}
// npm install, npm version 1.2.0 — or a script named for rewriting the code: npm run lint-fix, yarn format
changer('npm pnpm yarn bun', (argv) => {
  const c = subcommand(argv);
  const call = pmCall(c);
  return PM_CHANGES.has(call.sub) || (call.sub === 'version' && c.name !== 'bun' && bumpsVersion(c.name, call.rest)) || fixes(scriptName(c));
});
// make fmt (with -p too, which runs as usual once it has printed) — and make -t in any spelling, wherever -C sends it and
// whatever it is given: it touches its targets, and still runs the recipe lines marked `+` and $(MAKE), which may write
// anywhere (measured with GNU make 4.3). Nothing is looked up per target.
changer('make', (argv, at, depth, env) => {
  const call = makeCall(argv, env);
  if (call.pretends) return false;
  return call.touch || (!call.asks && call.targets.some(fixes));
});
changer('prettier', (argv) => argv.includes('--write') || argv.includes('-w'));
changer('black rustfmt', (argv) => !flag(argv, '--check', '--diff', '--version', '--help'));
changer('gofmt', (argv) => letters(argv).includes('w'));
changer('cargo go', (argv) => subcommand(argv).sub === 'fmt' && !argv.includes('--check'));
// golangci-lint fmt rewrites the files (measured with 2.5) unless -d, --diff, --diff-colored or --stdin; migrate rewrites its configuration.
changer('golangci-lint', (argv) => {
  const { sub, rest } = golangciCall(argv);
  return sub === 'migrate' || (sub === 'fmt' && !golangciDiff(rest) && !flag(rest, '--stdin'));
});
/**
 * PowerShell's cmdlets that write, move or delete files — and cmd's built-ins of the same names, which are their aliases in
 * PowerShell — judged by what their parameters name, as a redirection is by its target: nothing is changed when everything
 * they write lies in a scratch place (`Set-Content $env:TEMP\x …`). Each parameter is one of: write — a path written, deleted
 * or moved away · read — a path only read · into — where a copy or a move lands (the current directory when none is named) ·
 * name — New-Item's -Name, joined to its -Path · newname — Rename-Item's -NewName, beside its -Path · value — any other that
 * takes a value · switch — one that takes none. `at`: the parameters the words with no name fill, in order.
 */
const PS_COMMON = 'verbose:switch:vb debug:switch:db erroraction:value:ea warningaction:value:wa informationaction:value:infa progressaction:value:proga '
  + 'errorvariable:value:ev warningvariable:value:wv informationvariable:value:iv outvariable:value:ov outbuffer:value:ob pipelinevariable:value:pv '
  + 'whatif:switch:wi confirm:switch:cf usetransaction:switch:usetx';
const PS_PATHS = 'path:write literalpath:write:pspath,lp';
const PS_ITEMS = 'filter:value include:value exclude:value force:switch credential:value';
function psCmdlet(params, at) {
  const roles = new Map();
  const aliases = new Map();
  for (const entry of `${params} ${PS_COMMON}`.split(' ')) {
    const [name, role, also = ''] = entry.split(':');
    roles.set(name, role);
    for (const alias of also.split(',')) if (alias) aliases.set(alias, name);
  }
  return { roles, aliases, names: [...roles.keys()], at };
}
const PS_WRITERS = new Map(Object.entries({
  content: psCmdlet(`${PS_PATHS} ${PS_ITEMS} value:value passthru:switch nonewline:switch encoding:value asbytestream:switch stream:value`, ['path', 'value']),
  clear: psCmdlet(`${PS_PATHS} ${PS_ITEMS} stream:value`, ['path']),
  out: psCmdlet('filepath:write:path literalpath:write:pspath,lp encoding:value append:switch force:switch noclobber:switch width:value nonewline:switch inputobject:value', ['filepath', 'encoding']),
  new: psCmdlet('path:write name:name itemtype:value:type value:value:target force:switch credential:value', ['path']),
  remove: psCmdlet(`${PS_PATHS} ${PS_ITEMS} recurse:switch stream:value`, ['path']),
  copy: psCmdlet(`path:read literalpath:read:pspath,lp destination:into ${PS_ITEMS} container:switch recurse:switch passthru:switch fromsession:value tosession:value`, ['path', 'destination']),
  move: psCmdlet(`${PS_PATHS} destination:into ${PS_ITEMS} passthru:switch`, ['path', 'destination']),
  rename: psCmdlet(`${PS_PATHS} newname:newname force:switch passthru:switch credential:value`, ['path', 'newname']),
}));
/** The parameter a `-Name` word names, as PowerShell takes it: case aside, the whole name, an alias, or a start only one name has. null: none or more than one. */
function psParam(cmdlet, word) {
  const key = word.slice(1).toLowerCase();
  if (cmdlet.roles.has(key)) return key;
  if (cmdlet.aliases.has(key)) return cmdlet.aliases.get(key);
  let hit = null;
  for (const name of cmdlet.names) {
    if (!name.startsWith(key)) continue;
    if (hit !== null) return null;
    hit = name;
  }
  return hit;
}
const PS_NAMED = /^-[A-Za-z][\w-]*(?::|$)/;
/**
 * What a call of the cmdlet names, by role: {write, read, into, name, newname} lists — a list given as `a, b` or `a,b` in
 * its parts. Bound as PowerShell binds them: the named parameters first, then each word with no name fills the first
 * position none of them took (`Set-Content -Path x 'hi'`: 'hi' is the -Value) — -LiteralPath takes the path's position, as
 * it stands in for -Path. null when a word cannot be read: a parameter it does not have (or one more than one of its
 * names starts with), one given twice, a word no position takes, a value missing at the end, `--%`.
 */
function psNamed(argv, cmdlet) {
  const got = { write: [], read: [], into: [], name: [], newname: [] };
  const bound = new Set();
  const loose = [];                  // the words with no name, each as its list: they fill what the named ones left
  let named = true;                  // `--` ends the named parameters: what follows fills positions
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    let name = null;
    let first = w;
    if (w === '--%') return null;
    if (named && w === '--') { named = false; continue; }
    if (named && PS_NAMED.test(w)) {
      const colon = w.indexOf(':');
      name = psParam(cmdlet, colon < 0 ? w : w.slice(0, colon));
      if (name === null || bound.has(name)) return null;
      bound.add(name);
      if (name === 'literalpath') bound.add(cmdlet.at[0]);
      if (cmdlet.roles.get(name) === 'switch') continue;                // `-Force`, `-Recurse:$false`
      if (colon >= 0) first = w.slice(colon + 1);
      else if (i + 1 < argv.length) { i += 1; first = argv[i]; } else return null;
    }
    const parts = [];
    for (let part = first; ; i += 1, part = argv[i]) {
      for (const item of part.split(',')) if (item !== '') parts.push(item);
      if (!part.endsWith(',') || i + 1 >= argv.length) break;          // `a, b`: the list goes on in the next word
    }
    if (name === null) loose.push(parts);
    else gather(got[cmdlet.roles.get(name)], parts);
  }
  let slot = 0;
  for (const parts of loose) {
    while (slot < cmdlet.at.length && bound.has(cmdlet.at[slot])) slot += 1;
    const name = cmdlet.at[slot];
    if (name === undefined) return null;
    slot += 1;
    gather(got[cmdlet.roles.get(name)], parts);
  }
  return got;
}
/** The parts of a value onto the list of its role — none for a role that names no path. */
const gather = (list, parts) => { if (list) for (const part of parts) list.push(part); };
/** `name` beside or under `path`, as PowerShell puts them together: a name written out in full stands alone. */
const joined = (path, name) => (ROOTED.test(name) ? name : `${path}/${name}`);
const psWrites = (kind) => (argv, at) => {
  const got = psNamed(argv, PS_WRITERS.get(kind));
  if (got === null) return true;
  const here = got.into.length ? got.into : ['.'];                     // a copy or a move with no destination lands where the line is
  let paths;
  switch (kind) {
    case 'new': paths = got.name.length ? (got.write.length ? got.write : ['.']).flatMap((p) => got.name.map((n) => joined(p, n))) : got.write; break;
    case 'copy': paths = here; break;
    case 'move': paths = got.write.length ? [...got.write, ...here] : []; break;
    case 'rename': paths = got.newname.length === 1 ? [...got.write, ...got.write.map((p) => joined(p, `../${got.newname[0]}`))] : []; break;
    default: paths = got.write;
  }
  return touches(paths, at);                                           // none named: it came down the pipe, and could be any file
};
const setsContent = psWrites('content');
changer('set-content add-content ac', setsContent);
changer('clear-content clc', psWrites('clear'));
changer('out-file', psWrites('out'));
changer('new-item ni', psWrites('new'));
changer('remove-item ri del erase rd', psWrites('remove'));
changer('copy-item cpi copy', psWrites('copy'));
changer('move-item mi move', psWrites('move'));
changer('rename-item rni ren', psWrites('rename'));
// sc is Set-Content in Windows PowerShell 5.1 and sc.exe in PowerShell 7: a change unless it is given one of sc.exe's own verbs.
const SC_VERBS = set('query queryex start pause interrogate continue stop config description failure failureflag sidtype privs managedaccount qc qdescription qfailure qfailureflag qsidtype qprivs qtriggerinfo qpreferrednode qmanagedaccount qprotection quserservice delete create control sdshow sdset showsid triggerinfo preferrednode getdisplayname getkeyname enumdepend boot lock querylock');
changer('sc', (argv, at) => !SC_VERBS.has((argv[1] ?? '').toLowerCase()) && setsContent(argv, at));
changer('export-csv epcsv export-clixml', everyOperand(NONE));
/** PowerShell: the value of the first parameter whose name matches — `-OutFile x` or `-OutFile:x` —; null when it has none, undefined when it is not given. */
function param(argv, name) {
  for (let i = 1; i < argv.length; i += 1) {
    const m = name.exec(argv[i]);
    if (m) return m[1] ?? argv[i + 1] ?? null;
  }
  return undefined;
}
const OUT_FILE = /^-outf[a-z]*(?::(.*))?$/i;
const DESTINATION = /^-des[a-z]*(?::(.*))?$/i;
// A download is written where -OutFile says; without it the answer is only printed. Windows PowerShell's curl and wget are Invoke-WebRequest.
const psDownload = (argv, at) => { const file = param(argv, OUT_FILE); return file !== undefined && !scratch(file ?? '', at); };
changer('invoke-webrequest iwr invoke-restmethod irm', psDownload);
/** `dir` and `path` put together as the tool does: a path written out in full stands alone. */
const under = (dir, path) => (dir === '.' || /^(?:[\/~]|[A-Za-z]:[\/])/.test(path) ? path : `${dir.replace(/[\/]+$/, '')}/${path}`);
/**
 * Short options read as a cluster up to the first that takes a value (`-sSLo file`, `-qO-`): calls `took(letter, value)`
 * for it, or `flag(letter)` for each before it, and returns how many words were used.
 */
function cluster(argv, i, valued, took, flag = () => {}) {
  const w = argv[i];
  for (let k = 1; k < w.length; k += 1) {
    if (!valued.has(w[k])) { flag(w[k]); continue; }
    if (k + 1 < w.length) { took(w[k], w.slice(k + 1)); return 0; }
    took(w[k], argv[i + 1] ?? '');
    return 1;
  }
  return 0;
}
// curl writes where -o says, and into the current directory (or --output-dir) under the remote name with -O; else it prints.
const CURL_VALUED = set('d D e E F H K m o P Q r T u U w x X y Y z b c C t A');
function curlWrites(argv, at) {
  const outs = [];
  let remote = false;
  let dir = '.';
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    const long = /^--(output|output-dir)(?:=(.*))?$/s.exec(w);
    if (long) {
      const value = long[2] ?? argv[(i += 1)] ?? '';
      if (long[1] === 'output') outs.push(value); else dir = value;
    } else if (w === '--remote-name' || w === '--remote-name-all') remote = true;
    else if (/^-[^-]/.test(w)) i += cluster(argv, i, CURL_VALUED, (c, v) => { if (c === 'o') outs.push(v); }, (c) => { if (c === 'O') remote = true; });
  }
  const files = outs.filter((p) => p !== '-').map((p) => under(dir, p));
  if (remote) files.push(dir);
  return files.some((p) => !scratch(p, at));
}
// wget writes a file unless -O - sends it to stdout or --spider only checks: where -O says, else into -P's directory, else here.
const WGET_VALUED = set('O o a P e i t T w U Q l A R D I X B');
function wgetWrites(argv, at) {
  let out = null;
  let dir = '.';
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (w === '--spider') return false;
    const long = /^--(output-document|directory-prefix)(?:=(.*))?$/s.exec(w);
    if (long) {
      const value = long[2] ?? argv[(i += 1)] ?? '';
      if (long[1] === 'output-document') out = value; else dir = value;
    } else if (/^-[^-]/.test(w)) i += cluster(argv, i, WGET_VALUED, (c, v) => { if (c === 'O') out = v; else if (c === 'P') dir = v; });
  }
  return out !== '-' && !scratch(out ?? dir, at);
}
changer('curl', (argv, at) => psDownload(argv, at) || curlWrites(argv, at));
changer('wget', (argv, at) => psDownload(argv, at) || wgetWrites(argv, at));
// unzip unpacks here, or where -d says; listing, testing, printing to stdout and zipinfo write nothing.
changer('unzip', (argv, at) => {
  let dir = '.';
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (!/^-[A-Za-z]+$/.test(w)) continue;
    if (/[ltvpzZ]/.test(w.slice(1, w.includes('d') ? w.indexOf('d') : undefined))) return false;
    i += cluster(argv, i, set('d'), (c, v) => { dir = v; });
  }
  return !scratch(dir, at);
});
// tar: extracting writes here, or where -C says; creating, appending or updating writes the archive -f names (not `-`, stdout).
const TAR_VALUED = set('f C b F g H I K L N T V X');
const TAR_LONG_MODES = { extract: 'x', get: 'x', create: 'c', list: 't', append: 'r', update: 'u', diff: 'd', compare: 'd', concatenate: 'A', catenate: 'A' };
function tarWrites(argv, at) {
  let mode = null;
  let file = null;
  let dir = '.';
  const took = (c, v) => { if (c === 'f') file = v; else if (c === 'C') dir = v; };
  const flag = (c) => { if ('cxtrudA'.includes(c)) mode ??= c; };
  let i = 1;
  if (/^[A-Za-z]+$/.test(argv[1] ?? '')) {                                     // the old style: `tar xzf a.tgz`, its values in the letters' order
    i = 2;
    for (const c of argv[1]) { flag(c); if (TAR_VALUED.has(c)) took(c, argv[i++] ?? ''); }
  }
  for (; i < argv.length; i += 1) {
    const w = argv[i];
    const long = /^--([a-z-]+)(?:=(.*))?$/s.exec(w);
    if (long) {
      if (Object.hasOwn(TAR_LONG_MODES, long[1])) mode ??= TAR_LONG_MODES[long[1]];
      else if (long[1] === 'file' || long[1] === 'directory') took(long[1] === 'file' ? 'f' : 'C', long[2] ?? argv[(i += 1)] ?? '');
    } else if (/^-[A-Za-z]+$/.test(w)) i += cluster(argv, i, TAR_VALUED, took, flag);
  }
  if (mode === 'x') return !scratch(dir, at);
  return 'cruA'.includes(mode ?? '-') && file !== null && file !== '-' && !scratch(file, at);
}
changer('tar gtar bsdtar', tarWrites);
/**
 * rsync writes its destination — the last of two or more operands — and, with --remove-source-files, takes the
 * sources away; --log-file and the batch options write the file they name. A destination on another host
 * (`host:path`, `host::module`, `rsync://`) is not this tree. One operand only lists, as -n, --dry-run and
 * --list-only only show (what they log is still written).
 */
const RSYNC_VALUED = set('e f B T M @');
const RSYNC_LONG_VALUED = set('rsh rsync-path filter exclude include exclude-from include-from files-from compare-dest copy-dest link-dest backup-dir suffix chmod chown usermap groupmap copy-as '
  + 'timeout contimeout block-size max-delete max-size min-size max-alloc partial-dir temp-dir modify-window compress-choice zc compress-level zl skip-compress checksum-choice cc '
  + 'address port sockopts outbuf remote-option out-format log-file log-file-format password-file early-input bwlimit stop-after stop-at write-batch only-write-batch read-batch '
  + 'protocol iconv checksum-seed info debug stderr');
const RSYNC_WRITES = set('log-file write-batch only-write-batch');
const REMOTE = /^(?:rsync:\/\/|[^/\\]{2,}:)/;                   // host:path, user@host:path, host::module — a slash before the colon makes it a local path
function rsyncWrites(argv, at) {
  const named = [];
  const logs = [];
  let shows = false;
  let removes = false;
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (w === '--') { named.push(...argv.slice(i + 1)); break; }
    const long = /^--([A-Za-z0-9-]+)(?:=(.*))?$/s.exec(w);
    if (long) {
      const name = long[1];
      if (name === 'dry-run' || name === 'list-only') shows = true;
      else if (name === 'remove-source-files' || name === 'remove-sent-files') removes = true;
      else if (RSYNC_LONG_VALUED.has(name)) {
        const value = long[2] ?? argv[(i += 1)] ?? '';
        if (RSYNC_WRITES.has(name)) logs.push(value);
      }
    } else if (/^-[^-]/.test(w)) i += cluster(argv, i, RSYNC_VALUED, () => {}, (c) => { if (c === 'n') shows = true; });
    else named.push(w);
  }
  const local = (p) => !REMOTE.test(p);
  const targets = shows || named.length < 2 ? logs : [named.at(-1), ...(removes ? named.slice(0, -1) : []), ...logs];
  return targets.filter(local).some((p) => !scratch(p, at));
}
changer('rsync', rsyncWrites);
// dd writes the file of= names; without one it writes to stdout.
changer('dd', (argv, at) => argv.some((w, i) => i > 0 && w.startsWith('of=') && !scratch(w.slice(3), at)));
/**
 * install copies to its last operand, or into the directory -t names. With -d it only makes directories, as mkdir
 * does — which counts as no change.
 */
const INSTALL_VALUED = set('g m o S t');
const INSTALL_LONG_VALUED = set('group mode owner suffix target-directory');
function installWrites(argv, at) {
  const named = [];
  let into = null;
  let dirs = false;
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (w === '--') { named.push(...argv.slice(i + 1)); break; }
    const long = /^--([A-Za-z-]+)(?:=(.*))?$/s.exec(w);
    if (long) {
      if (long[1] === 'help' || long[1] === 'version') return false;
      if (long[1] === 'directory') dirs = true;
      else if (INSTALL_LONG_VALUED.has(long[1])) { const value = long[2] ?? argv[(i += 1)] ?? ''; if (long[1] === 'target-directory') into = value; }
    } else if (/^-[^-]/.test(w)) i += cluster(argv, i, INSTALL_VALUED, (c, v) => { if (c === 't') into = v; }, (c) => { if (c === 'd') dirs = true; });
    else named.push(w);
  }
  if (dirs) return false;
  const targets = into !== null ? [into] : named.length > 1 ? [named.at(-1)] : [];
  return targets.some((p) => !scratch(p, at));
}
changer('install', installWrites);
/**
 * An editor writes whatever its script, or its user, tells it to — a script given with -s, -S, -c, +cmd or --cmd, or read
 * from stdin (ed, ex -s, vim -es) —, and that is not read here: whatever files it names, scratch or none, it is a change
 * (measured with vim: `vim -s /tmp/edit.vim` and `vim -es -c 'e src/a.js' -c 1d -c w -c q /tmp/x.txt` rewrote src/a.js).
 * Only a call that asks for nothing but its version or its usage writes nothing. Emacs takes `-h` for no help.
 */
const EDITOR_INFO = set('--version -h --help');
const EMACS_INFO = set('--version --help');
const editing = (info) => (argv) => argv.length < 2 || !argv.every((w, i) => i === 0 || info.has(w));
changer('ed red ex vi vim nvim view vimdiff gvim rvim nano vim.basic vim.tiny vim.nox rview gview gvimdiff evim eview', editing(EDITOR_INFO));
changer('emacs', editing(EMACS_INFO));
// sponge soaks up its input and then writes the file it names (-a appends to it); with none it writes to stdout.
changer('sponge', (argv, at) => operands(argv.slice(1)).some((p) => !scratch(p, at)));
// An archive is unpacked where -DestinationPath, or the second plain word, says — with neither, into the current directory.
changer('expand-archive', (argv, at) => {
  const into = param(argv, DESTINATION);
  if (into !== undefined) return !scratch(into ?? '', at);
  const named = operands(argv.slice(1));
  return named.length > 0 && !scratch(named[1] ?? '.', at);
});
// robocopy <source> <destination> [<file>…] [/options]: it writes the destination.
changer('robocopy', (argv, at) => { const named = argv.slice(1).filter((w) => !w.startsWith('/')); return named.length > 1 && !scratch(named[1], at); });

/**
 * PowerShell: .NET's own file calls — `[System.IO.File]::WriteAllText("src\a.js", …)`. The first argument is the
 * file they write or delete; Copy writes its second, Move changes both. An argument that is not a plain
 * string or word could be any file.
 */
const DOTNET_FILE = /\[(?:System\.)?IO\.File\]::(?:(WriteAll(?:Text|Lines|Bytes)|AppendAll(?:Text|Lines)|Delete)|(Copy)|Move)\(/gi;
const DOTNET_ARG = /\s*(?:"([^"]*)"|'([^']*)'|([^\s,()'"]+))\s*([,)])/y;
function dotnetWrites(seg, at) {
  if (!/IO\.File\]::/i.test(seg.text)) return false;   // the text has its strings blanked: a call written inside one runs nothing
  for (const m of seg.raw.matchAll(DOTNET_FILE)) {
    const args = [];
    DOTNET_ARG.lastIndex = m.index + m[0].length;
    for (let k = 0; k < 2; k += 1) {
      const a = DOTNET_ARG.exec(seg.raw);
      args.push(a ? a[1] ?? a[2] ?? a[3] : null);
      if (!a || a[4] === ')') break;
    }
    const paths = m[1] ? args.slice(0, 1) : m[2] ? args.slice(1, 2) : args;
    if (paths.length === 0 || paths.some((p) => p === null || !scratch(p, at))) return true;
  }
  return false;
}
const INTERPRETERS = set('python node ruby perl bash sh pwsh powershell');

/**
 * Code handed to an interpreter as an argument (`node -e`, `python -c`, `perl -e`) is not read as a
 * program, only searched for the CALLS that write, move or delete a file: most one-liners print
 * something and change nothing. It is searched with its strings blanked, so a word inside a string is
 * nothing; a bare `.write(` is no sign either (res.write, sys.stdout.write) — a file is written
 * through a handle, and it is opening that handle for writing that counts. Where the code writes
 * is not looked for: a write counts as a change.
 */
const CODE_RUNNERS = set('python node ruby perl');
const CODE_FLAG = /^(?:--eval|--print|-[A-Za-z]*[eEcp])$/;
const WRITE_MODE = /^[rwaxbts+]*[wax+][bts+]*$/;          // 'w', 'ab', 'r+', 'wx' — not 'r', 'rb'
const OPEN_FLAGS = /\bO_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b|\b(?:File|IO)::(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)\b/;
const QUOTED = /(['"])((?:(?!\1)[^\\]|\\.)*)\1/g;

/**
 * Does a call that opens a file open it for writing? `args`: what stands between its parentheses (or up
 * to the end of its statement), as written — the mode is in a string. `first`: the mode may be the first
 * argument (`path.open('w')`); otherwise the first is the file's name, whatever it looks like.
 */
function opensToWrite(args, first) {
  if (OPEN_FLAGS.test(args)) return true;
  for (const m of args.matchAll(QUOTED)) {
    if (!WRITE_MODE.test(m[2])) continue;
    if (first || /(?:,|\bmode\s*[:=])\s*$/.test(args.slice(Math.max(0, m.index - 40), m.index))) return true;
  }
  return false;
}

/** What follows a call's name at `from`: between its parentheses, or — written without them — up to the end of its statement. Never more than 200 characters. */
function argsAt(bare, code, from) {
  const stop = Math.min(bare.length, from + 200);
  let i = from;
  while (i < stop && (bare[i] === ' ' || bare[i] === '\t')) i += 1;
  let depth = 0;
  let end = i;
  for (; end < stop; end += 1) {
    const c = bare[end];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') { depth -= 1; if (depth <= 0) break; }
    else if ((c === ';' || c === '\n') && depth === 0) break;
  }
  return code.slice(bare[i] === '(' ? i + 1 : i, end);
}

/**
 * Per language: calls — what writes, moves or deletes whenever it is called · taken — calls whose names
 * are common words, which count only where the code shows (from) where they come from · opens —
 * calls that open a file, which write when their mode says so · first — of those, the ones whose
 * mode may be the first argument · mode — for perl, how a writing mode starts.
 */
const NODE_FS = '(?:write|append|copy)File|createWriteStream|mkdtemp|unlink|rmdir|symlink|rm|cp|mkdir|rename|truncate';
const WRITERS = {
  node: {
    // The names nothing but fs has are a write wherever they are called; rm, cp, mkdir, rename and truncate need fs before them …
    calls: new RegExp(`(?<![\\w$])(?:(?:write|append|copy)File(?:Sync)?|createWriteStream|mkdtemp(?:Sync)?|(?:unlink|rmdir|symlink|rm|cp|mkdir|rename|truncate)Sync|unlink|rmdir|symlink)\\s*\\(|(?:\\bfs\\w*|\\b\\w+Fs|\\bpromises|\\))\\s*\\.\\s*(?:${NODE_FS})\\s*\\(`),
    // … or to have been taken out of it: const { rm } = require('fs/promises')
    taken: new RegExp(`(?<![\\w$.])(?:${NODE_FS})\\s*\\(`),
    from: /['"](?:node:)?fs(?:\/promises)?['"]/,
    opens: /(?<![\w$])openSync\s*\(|(?:\bfs\w*|\b\w+Fs|\bpromises|\))\s*\.\s*open\s*\(/g,
  },
  python: {
    calls: /\bos\s*\.\s*(?:remove|unlink|rename|renames|replace|mkdir|makedirs|rmdir|removedirs|truncate|symlink|link)\s*\(|\bshutil\s*\.\s*\w+\s*\(|\.\s*write_(?:text|bytes)\s*\(/,
    // pathlib's own verbs are common words: they count where the code names Path
    taken: /\.\s*(?:unlink|touch|mkdir|rmdir|rename|symlink_to|hardlink_to)\s*\(/,
    from: /\bPath\b|\bpathlib\b/,
    opens: /(?<![\w.])open\s*\(|\.\s*open\s*\(/g,
    first: /^\./,
  },
  perl: {
    // the builtin called, with or without parentheses — not the word in a pattern (/mkdir/) or as a hash key
    calls: /(?<![\w$@%&.>:{/#-])(?:unlink|rename|mkdir|rmdir)\b(?=\s*(?:[(;}]|$)|\s+[$@"'\w<])/,
    opens: /(?<![\w$@%&.>:{-])(?:sys)?open\b/g,
    mode: /['"]\s*(?:>>?|\+[<>])(?!&)/,                  // open(F, ">a"), open(my $f, ">>", $path) — not ">&STDOUT", which copies a descriptor
  },
  ruby: {
    calls: /\b(?:File|IO)\s*\.\s*(?:write|binwrite|delete|unlink|rename|truncate|symlink|link)\b|\bFileUtils\s*(?:\.|::)\s*\w|\bDir\s*\.\s*(?:mkdir|rmdir|unlink|delete)\b/,
    opens: /\b(?:File|IO)\s*\.\s*(?:open|new)\b|(?<![\w.])open\s*\(/g,
  },
};

function codeWrites(tool, code) {
  const rules = WRITERS[tool];
  const bare = blanked(code);
  if (rules.calls.test(bare)) return true;
  if (rules.taken && rules.from.test(code) && rules.taken.test(bare)) return true;
  for (const m of bare.matchAll(rules.opens)) {
    const args = argsAt(bare, code, m.index + m[0].length - (m[0].endsWith('(') ? 1 : 0));
    if (rules.mode ? rules.mode.test(args) || OPEN_FLAGS.test(args) : opensToWrite(args, rules.first?.test(m[0]) ?? false)) return true;
  }
  return false;
}

/** `env`: what the command's environment says to make (makeEnvOf). */
function changes(words, at, depth, env = null) {
  const argv = resolve(words);
  if (!argv.length) return false;
  const tool = toolName(argv[0]);
  if (CHANGERS.get(tool)?.(argv, at, depth, env)) return true;
  if (CODE_RUNNERS.has(tool) && argv.some((w, i) => i > 1 && CODE_FLAG.test(argv[i - 1]) && codeWrites(tool, w))) return true;
  return KINDS.has(tool) && kind(argv) === 'lint' && rewrites(argv);         // eslint --fix, ruff format, npm run lint -- --fix
}

/** `line`: what the commands before this one set MAKEFLAGS to, from makeEnvs(). */
function mutates(seg, at, depth = 0, line = null) {
  const { argv } = seg;
  // Only a real redirection writes: a `>` inside quotes is none of the segment's redirections, and inside [[ … ]] it compares.
  if (seg.redirects.length && argv[0] !== '[[' && seg.redirects.some((r) => writes(r) && !scratch(r.target, at))) return true;
  if (seg.text.includes('::') && dotnetWrites(seg, at)) return true;
  if (!argv.length) return false;
  if (seg.heredoc && INTERPRETERS.has(toolName(argv[0]))) return true;       // a script fed to an interpreter can write anything
  return changes(argv, at, depth, makeEnvOf(seg, line));
}

/** Whether pipefail is on after `set …` (argv), given whether it was before: `-o pipefail`, `-euo pipefail`, `+o pipefail`. */
function pipefailAfter(argv, on) {
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (w === '--') break;
    if (!/^[-+][a-zA-Z]+$/.test(w)) continue;
    if (w.includes('o') && argv[i + 1] !== undefined) {
      i += 1;
      if (argv[i] === 'pipefail') on = w[0] === '-';
    }
  }
  return on;
}

/**
 * May a trap's handler replace the exit status of the shell it is set in? It does when it exits (`exit`, `logout`,
 * `return`), replaces the shell (`exec`), or runs what is not read here: eval, a sourced file, a function — any command
 * not known to be a program of its own (measured with bash 5.2.21: `trap 'exit 0' EXIT; pytest -q` exits 0 when pytest
 * fails). What runs in a shell of its own (`bash -c "exit 0"`, `$(exit 0)`) exits only that shell.
 */
const HANDLER_EXITS = set('exit logout return eval source . exec trap');
const PROGRAMS = set('echo printf true false : kill pkill killall wait sleep cd popd pushd set unset shopt tput stty jobs disown umount sync rmdir unlink mkdir cat ls date pg_ctl tmux');
const STATUS_KEPT = /^\$(?:\?|\{\?\})$/;
function exits(handlerSrc, bodies = null, depth = 0, memo = null) {
  let kept = null;                                                            // the name the handler's first command saved $? in: `rc=$?`
  const segs = splitCommand(handlerSrc);
  segs.forEach((seg, k) => {
    if (seg.argv.length && !DECLARES.has(seg.argv[0]) && seg.argv[0] !== 'read') return;
    for (const w of seg.argv.length ? seg.argv.slice(1) : stepped(seg)) {
      const set = /^([A-Za-z_]\w*)=(.*)$/s.exec(w);
      if (set && k === 0 && !seg.argv.length && STATUS_KEPT.test(set[2])) kept = set[1];
      else if ((set?.[1] ?? w) === kept) kept = null;                       // assigned again: it holds something else now
    }
  });
  for (const [k, seg] of segs.entries()) {
    if (seg.sub) continue;
    if (stepped(seg).some((w) => commandName(w) === 'exec')) return true;
    const name = seg.argv[0];
    if (name === undefined) continue;                                         // assignments
    // A bare `exit` keeps the status the shell had before the handler ran, and so does `exit $?` first or `exit $rc` after `rc=$?` (measured with bash 5.2.21 and dash).
    if (name === 'exit' && seg.argv.length <= 2) {
      const code = seg.argv[1];
      if (code === undefined || (k === 0 && STATUS_KEPT.test(code)) || (kept !== null && (code === `$${kept}` || code === `\${${kept}}`))) continue;
    }
    if (name === 'return' && depth > 0) continue;                             // in a function's body it leaves the function, not the shell
    if (HANDLER_EXITS.has(name)) return true;
    const tool = toolName(name);
    if (PROGRAMS.has(name) || KINDS.has(tool) || CHANGERS.has(tool) || SHELLS.has(name) || POWERSHELLS.has(name) || seg.words.some((w) => /[\\/]/.test(w) && commandName(w) === name)) continue;
    // A function the line defines is read through its body (measured with bash 5.2.21: `cleanup() { rm -f x; }; trap cleanup EXIT; false` exits 1).
    const body = bodies?.get(name.toLowerCase());
    if (body !== undefined && depth < 3) {
      // Each body is read once however many traps name it.
      let ends = memo?.get(body);
      if (ends === undefined) { ends = exits(body, bodies, depth + 1, memo); memo?.set(body, ends); }
      if (ends) return true;
      continue;
    }
    return true;                                                              // a function defined elsewhere, perhaps: what it does is not read here
  }
  return false;
}
/**
 * Does a trap set before the check (`check`, a segment) carry a handler that may replace the line's exit status?
 * `functions`: what definitions() found. A handler that calls a function of the line is read through its body, wherever
 * on the line it is defined: the handler runs when the shell exits, after every definition. A body in `( … )` exits only its subshell.
 */
function trapped(segments, check, functions) {
  let bodies = null;
  const memo = new Map();
  for (const def of functions?.names?.values() ?? []) {
    const text = def.text.trim();
    (bodies ??= new Map()).set(def.name, def.subshell ? '' : text.startsWith('{') && text.endsWith('}') ? text.slice(1, -1) : text);
  }
  for (const seg of segments) {
    if (seg === check) return false;
    if (seg.argv[0] !== 'trap') continue;
    const set = handler(seg.argv);
    if (set && exits(set.src, bodies, 0, memo)) return true;
  }
  return false;
}

/** Changes written after the check of the line they stand in: see changedAfter. */
const AFTER = new WeakSet();
/**
 * Does the line change project files after the check it is read as (its category's last run in run order, with what is
 * piped from it, which runs beside it)? Then that check proved nothing about the files as they are left: the session
 * places the change after the command (`npm test && prettier --write .`), where an Edit after it would stand. A change
 * before the check — or in its own redirection — is checked by it. `analysis`: what analyzeCommand returned.
 */
export const changedAfter = (analysis) => AFTER.has(analysis);
/** The check's own command, as written: the last command of the line's category (`npm test 2>&1` in `cd app && npm test 2>&1 | tail`). */
const CHECKED = new WeakMap();
export const checkOf = (analysis) => CHECKED.get(analysis)?.raw ?? null;

// ── what leaves the machine ─────────────────────────────────────────────────────────────────────
// Read from argv alone, as the gate's rules are: `git push` in its forms, `gh pr create`, `gh pr merge`. These are the
// pushes seen, not every push: an alias (`git p`, a shell alias, `hub push`), a script, or a function the line defines and
// never calls is not seen through. What they are is analyzeCommand's `outbound`.

const PUSH_VALUED = set('--repo --receive-pack --exec -o --push-option --recurse-submodules');
const NAMED = (word) => (word === undefined || word === '' || UNTOLD.test(word) ? null : word);
/** The remote branch a refspec's destination names: refs/heads/ taken off; null for HEAD, @ and what is not read. */
const branchOf = (dst) => { const name = NAMED(dst); return name === null || name === 'HEAD' || name === '@' ? null : name.startsWith('refs/heads/') ? name.slice(11) : name; };
/**
 * A remote URL without what may carry a credential: what comes before its host (`https://user:token@host/…`: up to the
 * last '@' before the first '/' after the scheme, as a password may hold an '@') and its query (`…?token=…`). What
 * leaves the machine is shown and counted, never its secrets (CLAUDE.md rule 7). An scp-style `git@host:path` names a
 * user only and is left as it is.
 */
const withoutCredential = (remote) => {
  if (remote === null || !/^[A-Za-z][\w+.-]*:\/\//.test(remote)) return remote;
  return remote.replace(/^([A-Za-z][\w+.-]*:\/\/)[^/?#]*@/, '$1').replace(/[?#].*$/, '');      // the authority ends at /, ? or #
};
/**
 * git push, from its argv (subcommand's rest): the pushes, or null when it pushes nothing. git takes a long option by
 * any start of it only it has, and reads the options in order: what forces is what is left set at the end. -f/--force
 * and --mirror set one flag, which --no-force clears and --no-mirror clears with the mirror (git's OPT_BIT);
 * --force-with-lease is a lease of its own, which --no-force-with-lease clears with every lease before it. A `+` on a
 * refspec forces that refspec whatever the options say.
 */
function pushes(rest) {
  let forced = false;
  let lease = false;
  let repo;
  const words = [];
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i];
    if (w === '--') { words.push(...rest.slice(i + 1)); break; }
    if (w.length < 2 || w[0] !== '-') { words.push(w); continue; }
    if (w[1] === '-') {
      const eq = w.indexOf('=');
      const name = eq < 0 ? w : w.slice(0, eq);
      if (name === '--help' || (name.length >= 3 && ('--dry-run'.startsWith(name) || '--delete'.startsWith(name)))) return null;
      // --force-if-includes only tightens a lease: alone it forces nothing (`--force-i…` starts no other option)
      if (name.startsWith('--force-') && !name.startsWith('--force-i')) lease = true;
      else if (name === '--for' || name === '--forc' || name === '--force' || (name.length >= 3 && '--mirror'.startsWith(name))) forced = true;
      else if (name === '--no-force' || (name.length >= 6 && '--no-mirror'.startsWith(name))) forced = false;
      else if (name.startsWith('--no-force-w') && '--no-force-with-lease'.startsWith(name)) lease = false;
      if (name === '--repo') repo = eq < 0 ? rest[i + 1] : w.slice(eq + 1);
      if (eq < 0 && PUSH_VALUED.has(name)) i += 1;
      continue;
    }
    for (let k = 1; k < w.length; k += 1) {                                 // -uf, -nv, -o value, -ovalue
      const c = w[k];
      if (c === 'n' || c === 'd' || c === 'h') return null;
      if (c === 'f') forced = true;
      if (c === 'o') { if (k === w.length - 1) i += 1; break; }
    }
  }
  const force = forced || lease;
  const remote = withoutCredential(NAMED(words[0] ?? repo));
  const refs = [];
  for (let k = 1; k < words.length; k += 1) refs.push(words[k] === 'tag' && k + 1 < words.length ? `refs/tags/${words[(k += 1)]}` : words[k]);
  if (!refs.length) return [{ kind: 'push', remote, branch: null, force }];
  const out = [];
  for (const ref of refs) {
    const plus = ref[0] === '+';
    const spec = plus ? ref.slice(1) : ref;
    const colon = spec.lastIndexOf(':');
    if (colon === 0) continue;                                               // `:old` deletes the remote branch
    out.push({ kind: 'push', remote, branch: branchOf(colon < 0 ? spec : spec.slice(colon + 1)), force: force || plus });
  }
  return out.length ? out : null;
}
const PR_VALUED = {
  create: set('-t --title -b --body -F --body-file -B --base -H --head -a --assignee -l --label -m --milestone -p --project -r --reviewer -T --template --recover -R --repo'),
  merge: set('-b --body -F --body-file -t --subject -A --author-email --match-head-commit -R --repo'),
};
const PR_NUMBER = /^#?(\d+)$|\/pull\/(\d+)(?:[/?#]|$)/;
// The two below read `owner/name` in the same form as src/core/refs.js's isRepo, a copy: the hooks load this file and not
// that one (scripts/hook-closure.js). A test runs the same names through both (test/unit/refs.test.js).
/** A pull request's address, its `owner/name` read. One that holds a user or a password is not read. */
const PR_ADDRESS = /^https?:\/\/[^/?#\s@]+\/((?!\.\.?\/)[\w.-]{1,100}\/(?!\.\.?\/)[\w.-]{1,100})\/pull\/\d+(?:[/?#]|$)/;
/** What -R names, its `owner/name` read: `owner/name`, `host/owner/name` or `https://host/owner/name`, less a `.git` at the end. */
const REPO_GIVEN = /^(?:(?:https?:\/\/)?[A-Za-z0-9][A-Za-z0-9.-]*(?::\d+)?\/)?((?!\.\.?\/)[\w.-]{1,100}\/(?!\.\.?$)[\w.-]{1,100})$/;
/** The repository one of the two reads in a word, a copy of its own (D109: the session model keeps it, never the command); null when none. */
const repoIn = (form, word) => { const m = form.exec(word); return m ? own(m[1]) : null; };
/**
 * A gh command's words as gh reads them. `repo`: the value of the last -R or --repo, as written; undefined when none of
 * them is one. `named`: the words that are neither an option nor an option's value. Short options can share a dash, up to
 * the first that takes a value (`-sR acme/web`, `-sRacme/web`): in `-t -R` and `-tR` the R is a title.
 */
function readGh(words, valued) {
  let repo;
  const named = [];
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (w === '--') return { repo, named: named.concat(words.slice(i + 1)) };
    if (w.length < 2 || w[0] !== '-') { named.push(w); continue; }
    if (w[1] === '-') {
      if (w.startsWith('--repo=')) repo = w.slice(7);
      else if (valued.has(w)) { i += 1; if (w === '--repo') repo = words[i] ?? ''; }
      continue;
    }
    for (let k = 1; k < w.length; k += 1) {
      if (!valued.has(`-${w[k]}`)) continue;
      const value = k === w.length - 1 ? words[(i += 1)] ?? '' : w.slice(k + 1);
      if (w[k] === 'R') repo = value;
      break;
    }
  }
  return { repo, named };
}
/**
 * gh pr create and gh pr merge, from argv: what they send, or null. The repository is said only when the words say it: a
 * pull request's address before -R, and of several -R the last, which is the one gh reads. One that is not read here
 * (`…/pull/$N`, `-R $REPO`) leaves the command without a repository, never with that of a -R or of an earlier -R.
 */
function pullRequest(argv) {
  const c = subcommand(argv);
  if (c.sub !== 'pr') return null;
  let i = 0;
  while (i < c.rest.length && /^-./.test(c.rest[i])) i += c.valued.has(c.rest[i]) ? 2 : 1;
  const verb = c.rest[i];
  const rest = c.rest.slice(i + 1);
  if ((verb !== 'create' && verb !== 'merge') || flag(rest, '--help') || rest.includes('-h')) return null;
  const before = argv.slice(1, argv.length - rest.length - 1);              // `gh -R o/r pr merge 7`
  const read = readGh(rest, PR_VALUED[verb]);
  const option = (read.repo ?? readGh(before, c.valued).repo ?? '').replace(/\.git$/, '');
  const given = repoIn(REPO_GIVEN, option);
  if (verb === 'create') return flag(rest, '--web', '--dry-run') || letters(rest).includes('w') ? null : [{ kind: 'pr_create', ...(given ? { repo: given } : {}) }];
  if (flag(rest, '--disable-auto')) return null;                            // disarms a merge armed before: sends nothing
  const word = read.named[0] ?? '';
  const named = NAMED(word) ?? '';
  const m = PR_NUMBER.exec(named);
  const merge = { kind: 'pr_merge', number: m ? Number(m[1] ?? m[2]) : null };
  const repo = m?.[2] || /^https?:\/\//i.test(word) ? repoIn(PR_ADDRESS, named) : given;
  if (repo) merge.repo = repo;
  if (flag(rest, '--auto')) merge.auto = true;
  return [merge];
}
/** The outbound actions of a line's segments; the bodies of functions the line defines and never calls run nothing. */
function outbound(segments, functions, ps, hops = 0) {
  let idle = null;
  if (functions.names) {
    const calls = new Set();
    for (const seg of segments) if (seg.argv.length && !functions.names.has(seg)) calls.add(seg.argv[0]);
    for (const [def, fn] of functions.names) if (!calls.has(fn.name)) for (const inner of holds(def)) (idle ??= new Set()).add(inner);
  }
  const out = [];
  for (const seg of segments) {
    const name = seg.argv[0];
    if (idle?.has(seg) || ONE.has(seg)) continue;                          // what only one reading of the line runs is not claimed
    if (name === 'git' || name === 'gh') {
      const c = name === 'git' ? subcommand(seg.argv) : null;
      const sent = c ? (c.sub === 'push' ? pushes(c.rest) : null) : pullRequest(seg.argv);
      if (sent) for (const one of sent) out.push(one);
    } else if (!ps && hops < MAX_HOPS && seg.stdin && SHELLS.has(name) && readsStdin(seg.argv)) {
      for (const one of scriptSends(seg, hops)) out.push(one);
    }
  }
  return out;
}
/**
 * What a shell sends that reads its script from a heredoc or here-string of its own (`bash <<'EOF' … EOF`, `sh -s <<< '…'`):
 * the last one given, which is its stdin, read as the script of `sh -c` is — one piped in was read with the line already.
 * What the line ran while it expanded that text (`$(…)` in an unquoted heredoc, which the command holds) is not counted twice.
 */
function scriptSends(seg, hops) {
  const script = splitCommand(bodies(seg).at(-1) ?? '');
  let ran = null;
  for (const held of holds(seg)) (ran ??= new Map()).set(held.raw, (ran.get(held.raw) ?? 0) + 1);
  const runs = ran ? script.filter((s) => { const n = s.sub ? ran.get(s.raw) : 0; if (n) ran.set(s.raw, n - 1); return !n; }) : script;
  return outbound(runs, definitions(script, false), false, hops + 1);
}

/**
 * @param {string} command @param {string} [cwd] session working directory, used to ignore scratch writes
 * @param {{shell?:'posix'|'powershell'}} [opts] passed to splitCommand
 * @returns {{category:string, masked:boolean, softEnd?:true, mutating:boolean, elsewhere:boolean, segments:object[], line:number|null,
 *   outbound:({kind:'push', remote:string|null, branch:string|null, force:boolean}|{kind:'pr_create', repo?:string}|{kind:'pr_merge', number:number|null, repo?:string, auto?:true})[]}}
 *   masked: a check ran but its exit status is not the command's exit status (pipe, `|| true`, `;`, `&`, a branch, setsid without -w),
 *   or its own exit status does not say how it went (Invoke-Pester without -CI or -EnableExit: reported()) ·
 *   softEnd: the check's exit status is the line's (not masked), but the line's last command is one after which Claude Code
 *   does not record exit status 1 as an error (endsSoftly): that no error is recorded does not say the check passed, a
 *   recorded error does say it failed. Which it was only the result tells (session.js); the key is there only when true ·
 *   elsewhere: the commands of the line's category all run in a directory the line itself puts outside cwd — by a
 *   `cd`, by env -C or sudo -D, or by the tool's own option (`make -C ../other test`); false when one runs inside, or
 *   nobody can tell (`make -C ../other test && npm test`: npm's status is the line's, and it ran here) ·
 *   line: the line (from 0) of the command string the check's own command (checkOf) starts on (lineOf) — where a person
 *   finds the check they are told about, never a heredoc body or a comment that only mentions it; null when the line ran no check ·
 *   outbound: what the line sends off the machine, in the order its commands were read — every command that runs, wherever
 *   it stands (in a chain, a condition, `$(…)`, `sh -c "…"`, a script a shell reads from its stdin, a function the line
 *   calls); [] when nothing:
 *   {kind: 'push', remote, branch, force} — one for each branch a push names. remote: as written, less a URL's user and password (withoutCredential); null when argv names none
 *   or only an expansion · branch: the remote branch it updates (`src:dst` → dst, refs/heads/ taken off; `tag v1` →
 *   refs/tags/v1), null when argv names none (the current branch, by git's default; every branch or tag with --all,
 *   --mirror or --tags) or names it in a way not read here (HEAD, @, an expansion) · force: -f, --force, --force-with-lease,
 *   --mirror, or `+` on the refspec (--force-if-includes alone forces nothing), unless a later --no-force or --no-mirror
 *   (for -f, --force and --mirror) or --no-force-with-lease (for the leases) clears it. A dry run, a delete (`--delete`, `:branch`)
 *   and help send nothing.
 *   {kind: 'pr_create', repo?} — `gh pr create`, but not --web (a browser creates it, if anyone does) or --dry-run.
 *   {kind: 'pr_merge', number, repo?} — `gh pr merge`; number: from `12`, `#12` or a …/pull/12 URL, null when argv names none
 *   (the current branch's) or a branch. auto: true with --auto — GitHub merges it once its requirements are met, with no
 *   command after this one; --disable-auto disarms such a merge and sends nothing.
 *   repo, of both: `owner/name` as written, and the key only when argv says it — -R, --repo, or the address of the pull
 *   request to merge, which goes before them. Of several -R, before or after `create` and `merge`, the last. Not read, so
 *   without the key: an expansion, a name alone, an address with a user in it; and nothing is looked up for it (the
 *   directory, GH_REPO, `gh repo set-default`).
 *   line and outbound are fields like the others: a spread or JSON of the result keeps them.
 */
export function analyzeCommand(command, cwd = '', opts = {}) {
  const line = String(command ?? '');
  const ps = opts?.shell === 'powershell';
  const segments = [];
  const shell = { up: null, at: null };
  const notes = { shells: [], pre: [], sets: new Map(), ends: new Map(), back: new Map(), lost: Infinity, detached: new Set(), diverges: false };
  read(line, ps, 0, false, segments, shell, notes);
  // What runs inside an argument (`echo $(npm test)`, a function body) is not what the command's exit status reports. What one
  // reading alone runs is no check and no push (ONE) — but whether a check's status reaches the end is read over every reading:
  // if any masks it, it is masked (`npm test && git --% log && x; exit 0`: in PowerShell 7 `exit 0` is a statement of its own).
  // A line with a divergent span (a --% text PowerShell 7 ends at && and 5.1 hands on whole) masks its check: which of the two
  // lines ran, and so what its exit status says, cannot be told.
  const every = segments.filter((s) => !s.sub);
  const top = every.filter((s) => !ONE.has(s));
  const functions = definitions(segments, ps);
  const makeflags = makeEnvs(line, segments, notes, ps, functions.bodies);   // what each make call reads in MAKEFLAGS from the commands before it
  const flagsOf = (seg) => makeflags?.get(seg) ?? null;
  let category = 'other';
  let at = -1;
  let last = -1;                   // the last command of that category: what it checked stands until a change after it
  const kinds = top.map((seg) => categoryOf(seg, flagsOf(seg)));
  kinds.forEach((c, i) => {
    if (RANK.indexOf(c) < RANK.indexOf(category)) { category = c; at = i; last = i; } else if (c === category) last = i;
  });
  let masked = false;
  let softEnd = false;
  let after = Infinity;            // a change made by the command at this index of segments, or a later one, stands after the check
  let checked = -1;                // the last check itself, before what it is piped into
  if (VERIFYING.has(category)) {
    const pipefail = top.slice(0, at).reduce((on, s) => (s.argv[0] === 'set' ? pipefailAfter(s.argv, on) : on), false);
    const from = top.length === every.length ? at : every.indexOf(top[at]);
    // A setsid that does not wait may exit 0 at once and leave the check running, as `&` would; a trap's handler may exit with a status of its own.
    masked = every.slice(from, -1).some((s) => (s.sep === '|' ? !pipefail : s.sep !== '&&')) || every.at(-1).sep === '&' || notes.detached.has(top[at]) || (!ps && trapped(segments, top[at], functions))
      || top.some((s, i) => kinds[i] === category && !reported(s))                // a check of the line's kind whose failure its exit status does not carry
      || notes.diverges;
    softEnd = !masked && endsSoftly(every.at(-1));
    checked = last;
    while (top[last].sep === '|' && last + 1 < top.length) last += 1;      // what the check is piped into runs beside it
    after = segments.indexOf(top[last]) + 1;
  }
  // Each command is judged where the line has taken it by then: in its own shell, with that shell's variables and directory.
  const now = { raw: '', read: null, literal: false, ps };
  shell.at = { cwd, dir: '', vars: null, up: null, nest: 0, of: shell, now };
  // … and, once the line has done something nobody can follow from its text, as it is written as well: with no
  // directory, no variable and — as for a `$` that may be a character — no word filled in.
  const written = { cwd, dir: null, vars: null, up: null, nest: 0, of: null, now: { raw: '', read: '', literal: true } };
  let lost = notes.lost;           // the first command that is judged both ways
  // The checks of the line's category: where each ran, as each is reached (see ranElsewhere).
  const checks = at < 0 ? null : new Set(top.filter((seg, i) => kinds[i] === category));
  let unplaced = checks?.size ?? 0;       // … how many of them are still to be reached
  let mutating = false;
  let elsewhere = false;
  let late = false;                // a change stands after the check
  const assigns = notes.sets.size > 0;
  const closed = notes.ends.size > 0;
  const sent = notes.back.size > 0;
  const lists = [];                // the background lists being read, the innermost last
  // Functions: what each one's body does where it is called (see called), kept in the shell that defines it.
  const wrote = functions.names ? new Uint8Array(segments.length) : null;
  const fns = functions.names ? new Map() : null;
  const fnOf = (from, name) => { for (let s = from; s; s = s.up) { const fn = fns.get(s)?.get(name); if (fn) return fn; } return undefined; };
  /** A chain of this shell has ended — unless a loop or a branch is still open in it, which is a link of the chain. */
  const ended = (of) => { const at = of.at; if (at?.held && at.of === of && at.nest === 0) settle(at); };
  for (let k = 0; k < segments.length && !(mutating && !unplaced && (late || after === Infinity) && !fns); k += 1) {
    const seg = segments[k];
    const own = notes.shells[k];
    if (k < lost && forgets(seg, now.ps)) lost = k;
    // A list sent to the background runs in a subshell. It is followed like any other, but what it assigns is kept
    // apart — on top of what was assigned before — until it ends.
    const backs = sent ? notes.back.get(seg) : undefined;
    if (backs) {
      for (let j = backs.length - 2; j >= 0; j -= 2) {
        const at = ownPlace(backs[j]);
        lists.push({ at, dir: at.dir, last: backs[j + 1] });
        at.up = { vars: at.vars, up: at.up };
        at.vars = at.held ? new Vars() : null;                               // settle() writes there
      }
    }
    const here = placeOf(own);
    now.raw = seg.raw;
    // env -C and sudo -D start the command somewhere else: it is judged there (see moved).
    const place = moved(seg, here);
    const twice = k >= lost || functions.bodies.has(seg);                   // … judged both ways: a function's body runs wherever it is called
    const as = twice ? moved(seg, written) : null;
    // A write is scratch, and a check ran elsewhere, when the line says so — and, from the first command nobody can follow past, the command as it is written says so too.
    const counted = !mutating || k >= after || wrote !== null;              // … looked at once a change is known only where it may stand after the check
    const writes = counted && (mutates(seg, place, 0, flagsOf(seg)) || (twice && mutates(seg, as, 0, flagsOf(seg))));
    mutating ||= writes;
    if (writes && k >= after) late = true;
    if (writes && wrote && functions.bodies.has(seg)) wrote[k] = 1;
    if (checks?.has(seg)) { elsewhere = (elsewhere || unplaced === checks.size) && ranElsewhere(seg, place) && (k < lost || ranElsewhere(seg, as)); unplaced -= 1; }
    // A shell started by env -C or sudo -D (`env -C ../other sh -c 'npm test'`): what it runs starts there.
    if (place !== here && (inline(seg.argv, ps, stopAt(seg)) || (SHELLS.has(seg.argv[0]) && readsStdin(seg.argv)))) {
      const next = notes.shells[k + 1];
      if (next && next.up === own && next.at === null) next.at = { cwd, dir: place.dir, vars: null, up: here, nest: 0, of: next, now };
    }
    const sets = assigns ? notes.sets.get(seg) : undefined;
    if (sets || seg.cond || FOLLOWS.has(seg.argv[0])) follow(seg, sets, own, notes.pre[k]);
    // A function: its definition says what a call of it will do; a call does it.
    if (fns) {
      const def = functions.names.get(seg);
      if (def) { let defs = fns.get(own); if (!defs) fns.set(own, defs = new Map()); defs.set(def.name, called(def, k, segments, notes, wrote)); }
      const fn = !def && seg.argv.length ? fnOf(own, seg.argv[0]) : undefined;   // `f () { …; }` names f, and calls nothing
      if (fn) {
        call(seg, fn, own, notes.pre[k], written, shell);
        if (fn.writes && k >= after) late = true;
      }
    }
    // PowerShell: `$name = …` gives the name a value nobody reads here — in a script block as much as outside it.
    if (now.ps) for (const name of psSets(seg.raw)) for (let place = here; place; place = place.up) (place.vars ??= new Vars()).set(name, null);
    // The list has ended, and nothing it set holds for what follows: what it assigned is unknown from here on, and so
    // is the directory if the list went anywhere — as after any assignment in the background.
    while (lists.at(-1)?.last === seg) {
      const { at, dir } = lists.pop();
      const set = at.vars;
      at.vars = at.up.vars;
      at.up = at.up.up;
      if (set) for (const name of set.keys()) (at.vars ??= new Vars()).set(name, null);
      if (at.dir !== dir) at.dir = null;
    }
    if (seg.sep !== '&&' && seg.sep !== '|') ended(own);                   // a pipeline, a loop and a branch are one link of the chain
    const around = closed ? notes.ends.get(seg) : undefined;                // … and so is a subshell: what stands behind it ends the chain
    if (around) ended(around);
  }
  const result = { category, masked, ...(softEnd ? { softEnd } : {}), mutating, elsewhere, segments, line: checked >= 0 ? lineOf(top[checked]) : null, outbound: outbound(segments, functions, ps) };
  if (late) AFTER.add(result);
  if (checked >= 0) CHECKED.set(result, top[checked]);
  return result;
}
