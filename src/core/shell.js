// Reads a shell command line the way a careful reviewer would: what actually runs (not what is
// merely quoted, commented out or fed through a heredoc), whether a check's exit status survives to
// the end, and whether the command changes project files. Heuristic by nature — it errs toward
// "not proven" for evidence and toward "ask" for the gate.
import { relPath } from './text.js';

const PREFIXES = /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S*|sudo|time|nice|command|exec|npx|bunx|pnpm\s+(?:exec|dlx)|yarn\s+(?:exec|dlx)|uv\s+run|poetry\s+run)\s+)+/;

// ── the reader ──────────────────────────────────────────────────────────────────────────────────
// Left to right, each character looked at a bounded number of times (a quote that never closes is
// searched for once, not once per quote), so the time grows with the length of the command and nothing else.

const MAX_DEPTH = 16;                                    // nesting followed into ( ) and { }; deeper text stays opaque
const MAX_HOPS = 3;                                      // command lines read out of a string: `…`, sh -c "…", eval "…"
const PLAIN = /[^\s;&|()<>'"`\\#{}$]+/y;                 // a run with nothing to decide in it
const BLANK = /[^\S\n]+/y;
const HEREDOC_WORD = /-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/y;
const HEREDOC_END = /^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t\r]*$/;
const HERE_STRING = /[ \t\r]*\n/y;                       // PowerShell: @" … "@ opens at the end of a line
const KEYWORDS = new Set(['then', 'else', 'do']);        // at command position: what follows is a command of its own

/**
 * Splits a command line into simple commands. Quoted text never splits; heredoc bodies and comments
 * are dropped; the commands inside `( )`, `{ }` and after `then`/`do`/`else` are segments of their own.
 * @param {string} command
 * @param {{shell?:'posix'|'powershell'}} [opts] PowerShell reads `\` as a path separator and `` ` `` as the escape
 * @returns {{raw:string, text:string, words:string[], argv:string[], sep:string, heredoc:boolean, sub:boolean}[]}
 *   raw: the simple command as written · text: quotes blanked to "", launcher prefixes removed ·
 *   argv: its real words — quoting removed, launchers and redirections skipped, the command name
 *   reduced to a lower-case base name without .exe/.cmd/.bat · sep: the operator that follows ·
 *   sub: it runs inside an argument of another command (`$(…)`, backticks, a script block, `sh -c "…"`)
 */
export function splitCommand(command, opts = {}) {
  const out = [];
  read(String(command ?? ''), opts?.shell === 'powershell', 0, false, out);
  return out;
}

function read(src, ps, hops, nested, out) {
  const n = src.length;
  const escape = ps ? '`' : '\\';
  const dead = new Set();          // quote characters already known to have no partner ahead: scanned for once, not once each
  const pending = [];              // heredocs whose bodies start at the next newline: {word, expands}
  let ends = null;                 // delimiter → offsets of the lines that consist of it, built on first use
  let quoting = 0;                 // double-quoted strings whose end is being looked for, one inside another
  let limit = n;                   // where reading stops: the end, or the end of the heredoc body being looked into
  let i = 0;

  /** Offset of the first line after `from` that is just the delimiter, or -1: only then is `<<WORD` a heredoc. */
  const terminator = (delim, from) => {
    if (!ends) {
      ends = new Map();
      for (let s = 0; s <= n;) {
        let e = src.indexOf('\n', s);
        if (e < 0) e = n;
        const m = e - s <= 200 ? HEREDOC_END.exec(src.slice(s, e)) : null;
        if (m) { if (ends.has(m[1])) ends.get(m[1]).push(s); else ends.set(m[1], [s]); }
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
  const backticks = (at) => {
    const close = dead.has('`') ? -1 : closing(at + 1, '`', '\\');
    if (close < 0) { dead.add('`'); return -1; }
    // Inside backticks the shell first takes the backslash off \` \$ and \\ — that is how they nest.
    if (hops < MAX_HOPS) read(src.slice(at + 1, close).replace(/\\([\\`$])/g, '$1'), ps, hops + 1, true, out);
    return close;
  };
  /** What the shell still runs while it expands an unquoted heredoc body: $(…) and `…`. Nothing else in it is a command. */
  const expansions = (from, to, level) => {
    const outer = limit;
    limit = to;
    for (let j = from; j < to; j += 1) {
      if (src[j] === '\\') j += 1;
      else if (src[j] === '$' && src[j + 1] === '(' && level < MAX_DEPTH) { i = j + 2; list(')', true, level + 1); j = i - 1; }
      else if (src[j] === '`') { const close = backticks(j); if (close >= 0) j = close; }
    }
    limit = outer;
  };

  /** Reads commands up to `closer`. `sub`: they run inside an argument of another command. */
  const list = (closer, sub, level) => {
    let start = -1;                // where the simple command being read began; -1 while nothing of it was seen
    let end = 0;
    let text = '';
    let args = [];
    let word = '';
    let open = false;              // a word is being read (it may still be empty: "")
    let bare = true;               // … and nothing in it was quoted or escaped so far
    let heredoc = false;
    let skip = false;              // the next word is the target of a redirection, not an argument

    const begin = () => { if (start < 0) start = i; };
    const plain = (s) => { begin(); text += s; word += s; open = true; i += s.length; end = i; };
    const opaque = (blank, value, to) => { begin(); text += blank; word += value; open = true; bare = false; i = to; end = to; };
    const endWord = () => {
      if (!open) return;
      if (skip) skip = false;
      else if (bare && !args.length && KEYWORDS.has(word)) { start = -1; text = ''; }   // the command starts after the keyword
      else args.push(word);
      word = ''; open = false; bare = true;
    };
    const flush = (sep) => {
      endWord();
      if (start >= 0) {
        const seg = segment(src.slice(start, end), text, args, sep, heredoc, sub);
        out.push(seg);
        const handed = hops < MAX_HOPS ? inline(seg.argv) : null;
        if (handed) read(handed.src, handed.ps, hops + 1, true, out);
      } else if (sep && out.length && !out.at(-1).sep) out.at(-1).sep = sep;            // `( a ) && b`: the operator belongs to what came before
      start = -1; text = ''; args = []; heredoc = false; skip = false;
    };

    while (i < limit) {
      PLAIN.lastIndex = i;
      const run = PLAIN.exec(src);
      if (run) { plain(run[0]); continue; }
      const c = src[i];
      const next = src[i + 1];
      if (c === '\n') {
        flush(';');
        const newline = i;
        let at = i;
        for (const doc of pending.splice(0)) {                                 // heredoc bodies start here and are text, not commands
          const t = terminator(doc.word, at);
          if (t < 0) continue;
          if (doc.expands) expansions(at + 1, t, level);
          const eol = src.indexOf('\n', t);
          at = eol < 0 ? n : eol;
        }
        i = at > newline ? at : newline + 1;
        continue;
      }
      BLANK.lastIndex = i;
      if (BLANK.test(src)) { endWord(); if (start >= 0) text += ' '; i = BLANK.lastIndex; continue; }
      switch (c) {
        case ';': flush(';'); i += 1; break;
        case '&':
          if (next === '&') { flush('&&'); i += 2; break; }
          if (next !== '>') { flush('&'); i += 1; break; }
          endWord(); begin();                                                  // &> and &>> redirect, they do not background
          { const to = i + (src[i + 2] === '>' ? 3 : 2); text += src.slice(i, to); i = to; end = to; skip = true; }
          break;
        case '|':
          if (next === '|') { flush('||'); i += 2; } else { flush('|'); i += next === '&' ? 2 : 1; }
          break;
        case '<':
          if (!ps && next === '<' && src[i + 2] !== '<') {                     // <<< is a here-string: the next line is a command again
            HEREDOC_WORD.lastIndex = i + 2;
            const m = HEREDOC_WORD.exec(src);
            if (m && terminator(m[2], HEREDOC_WORD.lastIndex) >= 0) {
              endWord(); begin(); heredoc = true; text += ' '; pending.push({ word: m[2], expands: m[1] === '' }); i = HEREDOC_WORD.lastIndex; end = i;
              break;
            }
          }
          // falls through
        case '>': {
          if (next === '(') { plain(c); break; }                               // <(cmd) and >(cmd): the `(` reads the command
          if (open && bare && /^\d+$/.test(word)) { word = ''; open = false; } else endWord();   // 2> — the digit names a descriptor
          begin();
          let to = i + 1;
          while (src[to] === '<' || src[to] === '>') to += 1;
          if (src[to] === '&' || (c === '>' && src[to] === '|')) to += 1;
          text += src.slice(i, to); i = to; end = to; skip = true;
          break;
        }
        case '(':
          if (level >= MAX_DEPTH) plain(c);
          else if (start < 0) { i += 1; list(')', sub, level + 1); }           // a subshell: its commands are commands of this list
          else { const from = i; i += 1; list(')', true, level + 1); opaque('()', src.slice(from, i), i); }
          break;
        case ')':
          flush(''); i += 1;
          if (closer === ')') return;
          break;
        case '{':
          if (open || level >= MAX_DEPTH || !(next === undefined || /\s/.test(next))) plain(c);      // {} {a,b} ${x} are words
          else if (start < 0) { i += 1; list('}', sub, level + 1); }
          else { const from = i; i += 1; list('}', true, level + 1); opaque('{}', src.slice(from, i), i); }   // a script block handed to a command
          break;
        case '}':
          if (!open && (next === undefined || /[\s;&|)]/.test(next))) {
            if (closer === '}') { flush(''); i += 1; return; }
            if (start < 0) { i += 1; break; }
          }
          plain(c);
          break;
        case '"': case "'": {
          if (ps && src[i - 1] === '@' && !dead.has(`@${c}`)) {
            HERE_STRING.lastIndex = i + 1;
            if (HERE_STRING.test(src)) {
              const close = src.indexOf(`\n${c}@`, HERE_STRING.lastIndex - 1);
              if (close >= 0) { opaque('""', src.slice(HERE_STRING.lastIndex, Math.max(HERE_STRING.lastIndex, close)), close + 3); break; }
              dead.add(`@${c}`);
            }
          }
          let close = -1;
          if (c === "'") close = dead.has(c) ? -1 : src.indexOf(c, i + 1);
          else if (!dead.has(c)) {
            // Inside double quotes `$(…)` and backticks still run commands, with quotes and heredocs of their own:
            // git commit -m "$(cat <<'EOF' … EOF)" is one string, and its body is never read as commands.
            const at = i;
            const kept = [out.length, pending.length];
            let j = i + 1;
            quoting += 1;
            while (j < n && src[j] !== c) {
              if (src[j] === escape) j += 2;
              else if (src[j] === '$' && src[j + 1] === '(' && level < MAX_DEPTH) { i = j + 2; list(')', true, level + 1); j = i; }
              else if (src[j] === '`') { const to = backticks(j); j = to < 0 ? j + 1 : to + 1; }
              else j += 1;
            }
            quoting -= 1;
            if (j < n) { i = at; close = j; }
            // No end in sight. The string this one sits in cannot end either: unwind to the outermost, which starts over once.
            else if (quoting > 0) { dead.add(c); i = n; break; }
            else { out.length = kept[0]; pending.length = kept[1]; i = at; }
          }
          // An unbalanced quote hides nothing: it is read as a character and the rest is still commands.
          if (close < 0) { dead.add(c); plain(c); break; }
          let value = src.slice(i + 1, close);
          if (c === '"' && value.includes(escape)) value = ps ? value.replace(/`([\s\S])/g, '$1') : value.replace(/\\([\\"$`\n])/g, (m, ch) => (ch === '\n' ? '' : ch));
          opaque('""', value, close + 1);
          break;
        }
        case '$':
          if (!ps && next === "'" && !dead.has("$'")) {                        // $'…' is a quote that takes backslash escapes
            const close = closing(i + 2, "'", '\\');
            if (close >= 0) { opaque('$""', src.slice(i + 2, close).replace(/\\(['"\\])/g, '$1'), close + 1); break; }
            dead.add("$'");
          }
          plain(c);
          break;
        case '`': {
          if (ps) {                                                            // PowerShell's escape character
            if (next === '\n' || (next === '\r' && src[i + 2] === '\n')) { if (start >= 0) text += ' '; i += next === '\n' ? 2 : 3; }
            else if (next === undefined) plain(c);
            else { begin(); text += c + next; word += next; open = true; bare = false; i += 2; end = i; }
            break;
          }
          const close = backticks(i);
          if (close < 0) plain(c); else opaque('``', src.slice(i, close + 1), close + 1);
          break;
        }
        case '\\':
          // `\;` still ends the command: `find … -exec … \;` loses nothing by it, and a Windows path
          // that ends in a backslash must not swallow the command after it.
          if (ps || next === undefined || next === ';') plain(c);
          else if (next === '\n' || (next === '\r' && src[i + 2] === '\n')) { if (start >= 0) text += ' '; i += next === '\n' ? 2 : 3; }
          else { begin(); text += c + next; word += next; open = true; bare = false; i += 2; end = i; }
          break;
        case '#':
          if (open) plain(c);
          else { const eol = src.indexOf('\n', i); i = eol < 0 ? n : eol; }     // a comment runs to the end of its line and no further
          break;
        default: plain(c);
      }
    }
    flush('');
  };

  list(null, nested, 0);
}

function segment(raw, plain, args, sep, heredoc, sub) {
  // The reader writes every blank as one space, so a text without a space is a single word with no prefix to strip.
  const text = plain.includes(' ') ? plain.trimEnd().replace(PREFIXES, '').trim() : plain;
  const words = text.includes(' ') ? text.split(' ').filter(Boolean) : text ? [text] : [];
  return { raw, text, words, argv: launch(args), sep, heredoc, sub };
}

// ── argv ────────────────────────────────────────────────────────────────────────────────────────

const set = (names) => new Set(names.split(' '));
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const CONDITIONS = set('! if elif while until');         // the command they test still runs: `if git push -f; then …`
/** Words that run the command that follows them. valued: their options that take a value · skip: positional words of their own. */
const LAUNCHERS = new Map(Object.entries({
  sudo: { valued: set('-u -g -h -p -C -D -R -r -t -T -U --user --group --host --prompt --chdir --role --type --other-user --close-from --command-timeout') },
  doas: { valued: set('-u -C') },
  command: { lookup: set('-v -V') },
  builtin: {}, exec: { valued: set('-a') }, time: { valued: set('-f -o --format --output') }, nice: { valued: set('-n --adjustment') }, nohup: {}, busybox: {},
  env: { valued: set('-u --unset -C --chdir -S --split-string') },
  timeout: { valued: set('-s --signal -k --kill-after'), skip: 1 },
  npx: { valued: set('-p --package') }, bunx: {},
  xargs: { valued: set('-n -I -L -P -d -E -s -a --max-args --max-procs --max-lines --max-chars --delimiter --arg-file --eof') },
  pnpm: { then: set('exec dlx') }, yarn: { then: set('exec dlx') }, uv: { then: set('run') }, poetry: { then: set('run') },
}));
const SHELLS = set('bash sh zsh dash ksh ash');
const POWERSHELLS = set('pwsh powershell');
const EVALS = set('iex invoke-expression');

/** `/usr/bin/Git.EXE` → `git`. Lower case always: only names Windows and macOS already treat as the same change. */
function commandName(word) {
  const base = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1);
  return (base.at(-4) === '.' ? base.replace(/\.(exe|cmd|bat)$/i, '') : base).toLowerCase();
}

/** The command a word list really runs: assignments and launchers (`sudo`, `xargs`, `npx`, …) stepped over. */
function launch(args) {
  let i = 0;
  let name = '';
  while (i < args.length) {
    const w = args[i];
    if (CONDITIONS.has(w) || ASSIGNMENT.test(w)) { i += 1; continue; }
    name = commandName(w);
    const spec = LAUNCHERS.get(name);
    if (!spec) break;
    let j = i + 1;
    if (spec.then) { if (!spec.then.has(args[j])) break; j += 1; }
    let lookup = false;
    while (j < args.length && args[j].length > 1 && args[j].startsWith('-')) {
      if (args[j] === '--') { j += 1; break; }
      if (spec.lookup?.has(args[j])) { lookup = true; break; }                 // `command -v x` asks where x is; it does not run it
      j += spec.valued?.has(args[j]) ? 2 : 1;
    }
    if (lookup) break;
    i = j + (spec.skip ?? 0);
  }
  if (i >= args.length) return [];                                           // nothing but assignments, or a launcher with nothing to launch
  const argv = args.slice(i);
  argv[0] = name;
  return argv;
}

/** A command line handed over as a string (`bash -c "…"`, `eval "…"`, `cmd /c …`, `pwsh -Command "…"`), if this is one. */
function inline(argv) {
  const name = argv[0];
  if (name === 'eval') return { src: argv.slice(1).join(' '), ps: false };
  if (EVALS.has(name)) return { src: argv.slice(1).join(' '), ps: true };
  if (name === 'cmd') return /^\/[ck]$/i.test(argv[1] ?? '') ? { src: argv.slice(2).join(' '), ps: false } : null;
  if (SHELLS.has(name)) { const k = argv.findIndex((w, j) => j > 0 && /^-[A-Za-z]*c$/.test(w)); return k > 0 && k + 1 < argv.length ? { src: argv[k + 1], ps: false } : null; }
  if (POWERSHELLS.has(name)) { const k = argv.findIndex((w, j) => j > 0 && /^-c(o(m(m(a(nd?)?)?)?)?)?$/i.test(w)); return k > 0 ? { src: argv.slice(k + 1).join(' '), ps: true } : null; }
  return null;
}

// ── what a command is ───────────────────────────────────────────────────────────────────────────

const CATEGORY_RULES = [
  ['test', [
    /^(npm|pnpm|yarn|bun)\s+(run\s+)?(test|e2e|check)(:[\w-]+)?\b/, /^(jest|vitest|mocha|ava|pytest|py\.test|rspec|phpunit|ctest|tox|nox)\b/,
    /^playwright\s+test\b/, /^cypress\s+run\b/, /^node\s+(--[\w=-]+\s+)*--test\b/, /^node\s+\S*\b(tests?|spec)\b\S*/, /^python3?\s+-m\s+(pytest|unittest)\b/,
    /^(go|cargo|dotnet|deno|bun|bazel|swift|mix|flutter)\s+(test|nextest)\b/, /^(mvnw?|\.\/mvnw)\b.*\b(test|verify)\b/, /^(gradlew?|\.\/gradlew)\b.*\b(test|check)\b/,
    /^make\s+(test|check)\b/,
  ]],
  ['typecheck', [/^tsc\b/, /^(mypy|pyright)\b/, /^cargo\s+check\b/, /^(npm|pnpm|yarn|bun)\s+run\s+(typecheck|type-check|types)\b/]],
  ['lint', [/^(eslint|biome|ruff|flake8|pylint|golangci-lint|stylelint|shellcheck)\b/, /^cargo\s+clippy\b/, /^go\s+vet\b/, /^prettier\b.*--check\b/, /^(npm|pnpm|yarn|bun)\s+run\s+lint\b/, /^make\s+lint\b/]],
  ['build', [/^(npm|pnpm|yarn|bun)\s+run\s+build\b/, /^(vite|webpack|rollup|esbuild|next|nuxt)\s+build\b/, /^(cargo|go|dotnet|docker|swift)\s+build\b/, /^make(\s+(build|all))?$/, /^(gradlew?|\.\/gradlew)\b.*\b(build|assemble)\b/, /^(mvnw?|\.\/mvnw)\b.*\b(package|compile)\b/]],
  ['git', [/^(git|gh)\b/]],
  ['install', [/^(npm|pnpm|yarn|bun)\s+(install|ci|add|i)\b/, /^pip3?\s+install\b/, /^uv\s+(pip|sync|add)\b/, /^cargo\s+add\b/, /^go\s+get\b/, /^(apt|apt-get|brew|dnf|winget|choco)\s+install\b/]],
];
const RANK = ['test', 'typecheck', 'lint', 'build', 'git', 'install', 'other'];
export const VERIFYING = new Set(['test', 'typecheck', 'lint', 'build']);

/** What a rule's pattern has to begin with: `^(a|b)\b…` → `a|b`, `^make\s+…` → `make`. Empty when that cannot be told. */
function head(re) {
  const s = re.source;
  if (s[0] !== '^' || s.startsWith('^(?')) return '';
  if (s[1] === '(') return s.slice(2, s.indexOf(')'));
  const letters = /^[A-Za-z-]*/.exec(s.slice(1))[0];
  return /^[?*{]/.test(s.slice(1 + letters.length)) ? letters.slice(0, -1) : letters;
}
/** One test that rules out the commands no rule below knows, so a long chain of them costs one look each. */
const startsLike = (patterns) => new RegExp(`^(?:${patterns.map(head).join('|')})`, 'i');

const INFO_FLAGS = new Set(['--version', '--help', '-h', '-?', '/?']);
const V_IS_VERBOSE = /^(ctest|mvnw?|\.\/mvnw|gradlew?|\.\/gradlew)\b/;       // elsewhere -V prints the version and stops
/** A linter told to rewrite what it finds, or a formatter: it changes the code instead of checking it. */
const rewrites = (text) => /\s--(fix|write|apply|apply-unsafe|unsafe-fixes)(?=[\s=]|$)/.test(text)
  || (/^(ruff|biome)\s+format\b/.test(text) && !/\s--(check|diff)\b/.test(text))
  || /^(npm|pnpm|yarn|bun)\s+run\s+lint\S*fix/.test(text);

const CATEGORISED = startsLike(CATEGORY_RULES.flatMap(([, patterns]) => patterns));

function categoryOf(seg) {
  const { text } = seg;
  if (!CATEGORISED.test(text)) return 'other';
  for (const [category, patterns] of CATEGORY_RULES) {
    if (!patterns.some((re) => re.test(text))) continue;
    if (!VERIFYING.has(category)) return category;
    // Printing a version or a help text checks nothing, and neither does a tool that rewrites the code.
    if (seg.words.some((w) => INFO_FLAGS.has(w) || (w === '-V' && !V_IS_VERBOSE.test(text)))) return 'other';
    return category === 'lint' && rewrites(text) ? 'other' : category;
  }
  return 'other';
}

const MUTATORS = [
  /^sed\b.*\s-[a-zA-Z]*i/, /^perl\b.*\s-[a-zA-Z]*i/, /^(mv|cp|rm|touch|patch|truncate|ln)\b/, /^tee\b/,
  /^git\s+(checkout|restore|reset|apply|am|merge|rebase|pull|cherry-pick|revert|clean)\b/, /^git\s+stash\s+(pop|apply)\b/,
  /^(npm|pnpm|yarn|bun)\s+(install|ci|add|i|remove|uninstall|update|upgrade)\b/, /^(prettier|eslint|biome|ruff|black|gofmt|rustfmt)\b.*(--write|--fix|\s-w\b|\bformat\b)/, /^(black|gofmt\s+-w|rustfmt|cargo\s+fmt)\b/,
  // PowerShell cmdlets and cmd built-ins that write, move or delete files (their names are case-insensitive).
  /^(set-content|add-content|out-file|new-item|remove-item|move-item|copy-item|rename-item|del|erase|move|copy|ren|rd|ri)(?=\s|$)/i,
];
const LINTERS = CATEGORY_RULES.find(([category]) => category === 'lint')[1];
const MAY_MUTATE = startsLike([...MUTATORS, ...LINTERS]);
const INTERPRETERS = /^(python3?|node|ruby|perl|bash|sh|pwsh|powershell)\b/;
const REDIRECT = />>?\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g;

const unquote = (s) => s.replace(/^(['"])(.*)\1$/, '$2');
function outsideProject(target, cwd) {
  const p = unquote(target);
  if (p === '/dev/null' || p.startsWith('&') || /^\d$/.test(p)) return true;
  if (!/^(\/|[A-Za-z]:[\\/]|~)/.test(p)) return false;                 // relative → inside the project
  if (p.startsWith('~')) return true;
  return relPath(p, cwd) === p.replace(/\\/g, '/');                     // absolute and not under cwd
}

function mutates(seg, cwd) {
  if (seg.raw.includes('>')) {
    const targets = [];
    for (const m of seg.raw.matchAll(REDIRECT)) { if (seg.raw[m.index - 1] !== '2' || !/^\s*&?\d?$/.test(m[1])) targets.push(m[1]); }
    const redirects = targets.filter((x) => !/^&?\d$/.test(unquote(x)));
    if (redirects.some((x) => !outsideProject(x, cwd))) return true;
  }
  if (seg.heredoc && INTERPRETERS.test(seg.text)) return true;
  if (!MAY_MUTATE.test(seg.text)) return false;
  if (LINTERS.some((re) => re.test(seg.text)) && rewrites(seg.text)) return true;
  if (!MUTATORS.some((re) => re.test(seg.text))) return false;
  const operands = seg.raw.split(/\s+/).slice(1).filter((w) => !w.startsWith('-')).map(unquote);
  const paths = operands.filter((w) => /^(\/|[A-Za-z]:[\\/]|~)/.test(w));
  // File tools pointed only at absolute paths outside the project (scratch dirs) are not project changes.
  return !(/^(mv|cp|rm|touch|truncate|ln|tee|sed|perl)\b/.test(seg.text) && operands.length > 0 && paths.length === operands.filter((w) => !/^s?[/|#]/.test(w) || w.startsWith('/')).length && paths.every((x) => outsideProject(x, cwd)));
}

/**
 * @param {string} command @param {string} [cwd] session working directory, used to ignore scratch writes
 * @param {{shell?:'posix'|'powershell'}} [opts] passed to splitCommand
 * @returns {{category:string, masked:boolean, mutating:boolean, segments:object[]}}
 *   masked: a check ran but its exit status is not the command's exit status (pipe, `|| true`, `;`, `&`, a branch)
 */
export function analyzeCommand(command, cwd = '', opts = {}) {
  const segments = splitCommand(command, opts);
  // What runs inside an argument (`echo $(npm test)`, a function body) is not what the command's exit status reports.
  const top = segments.filter((s) => !s.sub);
  let category = 'other';
  let at = -1;
  top.forEach((seg, i) => {
    const c = categoryOf(seg);
    if (RANK.indexOf(c) < RANK.indexOf(category)) { category = c; at = i; }
  });
  let masked = false;
  if (VERIFYING.has(category)) {
    const pipefail = top.slice(0, at).some((s) => /^set\s+(-[a-z]*o\s+pipefail|-o\s+pipefail)/.test(s.text));
    masked = top.slice(at, -1).some((s) => (s.sep === '|' ? !pipefail : s.sep !== '&&')) || top.at(-1).sep === '&';
  }
  return { category, masked, mutating: segments.some((s) => mutates(s, cwd)), segments };
}
