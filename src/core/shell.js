// Reads a shell command line the way a careful reviewer would: what actually runs (not what is
// merely quoted, commented out or fed through a heredoc), whether a check's exit status survives to
// the end, and whether the command changes project files. Heuristic by nature — it errs toward
// "not proven" for evidence and toward "ask" for the gate.
import { isScratchPath, relPath } from './text.js';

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
const WINDOWS_ROOT = /^(?:\.\.?|[A-Za-z]:)$/;            // what a Windows path has before its first backslash
const PATH_PART = /[\p{L}\p{N}_.]/u;                     // … and what a name after that backslash starts with

/**
 * Splits a command line into simple commands. Quoted text never splits; comments are dropped; a heredoc
 * body is no command, only what its command reads; the commands inside `( )`, `{ }` and after
 * `then`/`do`/`else` are segments of their own.
 * @param {string} command
 * @param {{shell?:'posix'|'powershell'}} [opts] PowerShell reads `\` as a path separator and `` ` `` as the escape
 * @returns {{raw:string, text:string, words:string[], argv:string[], cond:boolean, redirects:{op:string, target:string}[], stdin:string, sep:string, heredoc:boolean, sub:boolean}[]}
 *   raw: the simple command as written · text: quotes blanked to "", launcher prefixes removed ·
 *   argv: its real words — quoting removed, launchers and redirections skipped, the command name
 *   reduced to a lower-case base name without .exe/.cmd/.bat · cond: its exit status is consumed by
 *   `!`, `if`, `elif`, `while` or `until` · redirects: its real redirections in order — op without the
 *   descriptor digit (`>`, `>>`, `>&`, `&>`, `>|`, `<`, `<<<`), target with quoting removed · stdin: the
 *   text the command line itself feeds it (heredoc bodies, here-strings) · sep: the operator that follows ·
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
  const pending = [];              // heredocs whose bodies start at the next newline: {word, expands, seg, body} — the body goes to seg once both are known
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
      else if (src[j] === '$' && src[j + 1] === '(' && level < MAX_DEPTH) { i = j + 2; list(')', true, level + 1, !ps && src[i] === '('); j = i - 1; }
      else if (src[j] === '`') { const close = backticks(j); if (close >= 0) j = close; }
    }
    limit = outer;
  };

  /**
   * Reads commands up to `closer`. `sub`: they run inside an argument of another command.
   * `math`: this is the inside of `(( … ))` or `$(( … ))`, where `<` and `>` compare and redirect nothing.
   */
  const list = (closer, sub, level, math = false) => {
    let start = -1;                // where the simple command being read began; -1 while nothing of it was seen
    let end = 0;
    let text = '';
    let args = [];
    let word = '';
    let open = false;              // a word is being read (it may still be empty: "")
    let bare = true;               // … and nothing in it was quoted or escaped so far
    let path = false;              // … and it is a Windows path: its backslashes separate, they do not escape
    let heredoc = false;
    let skip = '';                 // the redirection operator whose target the next word is: a target is not an argument
    let redirects = null;          // the command's redirections, once it has one
    let fed = '';                  // here-strings: text the command line hands to the command
    let docs = null;               // the heredocs this command opens; their bodies are found at the next newline
    let braces = 0;                // PowerShell: `${name}` and `@{ … }` opened and not closed yet

    const begin = () => { if (start < 0) start = i; };
    const plain = (s) => { begin(); text += s; word += s; open = true; i += s.length; end = i; };
    const opaque = (blank, value, to) => { begin(); text += blank; word += value; open = true; bare = false; i = to; end = to; };
    const endWord = () => {
      if (!open) return;
      if (skip) { (redirects ??= []).push({ op: skip, target: word }); if (skip === '<<<') fed += word; skip = ''; }
      else if (bare && !args.length && KEYWORDS.has(word)) { start = -1; text = ''; }   // the command starts after the keyword
      else args.push(word);
      word = ''; open = false; bare = true; path = false;
    };
    const flush = (sep) => {
      endWord();
      if (start >= 0) {
        const seg = segment(src.slice(start, end), text, args, sep, heredoc, sub, redirects ?? [], fed);
        if (docs) for (const doc of docs) { if (doc.body === null) doc.seg = seg; else seg.stdin += doc.body; }
        out.push(seg);
        const handed = hops < MAX_HOPS ? inline(seg.argv) : null;
        if (handed) read(handed.src, handed.ps, hops + 1, true, out);
      } else if (sep && out.length && !out.at(-1).sep) out.at(-1).sep = sep;            // `( a ) && b`: the operator belongs to what came before
      start = -1; text = ''; args = []; heredoc = false; skip = ''; redirects = null; fed = ''; docs = null;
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
          const body = src.slice(at + 1, t);                                   // not a command, but what its command will read
          if (doc.seg) doc.seg.stdin += body; else doc.body = body;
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
          { const to = i + (src[i + 2] === '>' ? 3 : 2); skip = src.slice(i, to); text += skip; i = to; end = to; }
          break;
        case '|':
          if (next === '|') { flush('||'); i += 2; } else { flush('|'); i += next === '&' ? 2 : 1; }
          break;
        case '<':
          if (!ps && !math && next === '<' && src[i + 2] !== '<') {            // <<< is a here-string: the next line is a command again
            HEREDOC_WORD.lastIndex = i + 2;
            const m = HEREDOC_WORD.exec(src);
            if (m && terminator(m[2], HEREDOC_WORD.lastIndex) >= 0) {
              const doc = { word: m[2], expands: m[1] === '', seg: null, body: null };
              endWord(); begin(); heredoc = true; text += ' '; pending.push(doc); (docs ??= []).push(doc); i = HEREDOC_WORD.lastIndex; end = i;
              break;
            }
          }
          // falls through
        case '>': {
          if (next === '(' || math) { plain(c); break; }                       // <(cmd) and >(cmd): the `(` reads the command
          if (open && bare && /^\d+$/.test(word)) { word = ''; open = false; } else endWord();   // 2> — the digit names a descriptor
          begin();
          let to = i + 1;
          while (src[to] === '<' || src[to] === '>') to += 1;
          if (src[to] === '&' || (c === '>' && src[to] === '|')) to += 1;
          skip = src.slice(i, to); text += skip; i = to; end = to;
          break;
        }
        case '(': {
          // `((` opens arithmetic and a parenthesis inside arithmetic groups; `$(` inside it is a command again.
          const inner = !ps && (next === '(' || (math && src[i - 1] !== '$'));
          if (level >= MAX_DEPTH) plain(c);
          else if (start < 0) { i += 1; list(')', sub, level + 1, inner); }    // a subshell: its commands are commands of this list
          else { const from = i; i += 1; list(')', true, level + 1, inner); opaque('()', src.slice(from, i), i); }
          break;
        }
        case ')':
          flush(''); i += 1;
          if (closer === ')') return;
          break;
        case '{': {
          // POSIX: {} {a,b} ${x} are words, and a group needs a blank after its brace. PowerShell: a script block
          // needs none — `if ($x) {rm -r src}` — and only ${name} and @{ … } are something else.
          const literal = ps ? src[i - 1] === '$' || src[i - 1] === '@' : open || !(next === undefined || /\s/.test(next));
          if (literal || level >= MAX_DEPTH) { if (ps) braces += 1; plain(c); }
          else if (start < 0) { i += 1; list('}', sub, level + 1); }
          else { const from = i; i += 1; list('}', true, level + 1); opaque('{}', src.slice(from, i), i); }   // a script block handed to a command
          break;
        }
        case '}':
          if (braces > 0) { braces -= 1; plain(c); break; }
          if ((ps && closer === '}') || (!open && (next === undefined || /[\s;&|)]/.test(next)))) {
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
              else if (src[j] === '$' && src[j + 1] === '(' && level < MAX_DEPTH) { i = j + 2; list(')', true, level + 1, !ps && src[i] === '('); j = i; }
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
          // .\gradlew and C:\tools\x.exe are Windows paths whichever shell reads them: nobody escapes a letter there.
          else if ((path || (open && bare && WINDOWS_ROOT.test(word))) && PATH_PART.test(next)) { path = true; plain(c); }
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

function segment(raw, plain, args, sep, heredoc, sub, redirects, stdin) {
  // The reader writes every blank as one space, so a text without a space is a single word with no prefix to strip.
  const text = plain.includes(' ') ? plain.trimEnd().replace(PREFIXES, '').trim() : plain;
  const words = text.includes(' ') ? text.split(' ').filter(Boolean) : text ? [text] : [];
  const { argv, cond } = launch(args);
  return { raw, text, words, argv, cond, redirects, stdin, sep, heredoc, sub };
}

// ── argv ────────────────────────────────────────────────────────────────────────────────────────

const set = (names) => new Set(names.split(' '));
const NONE = new Set();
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

/**
 * The command a word list really runs: assignments and launchers (`sudo`, `xargs`, `npx`, …) stepped over.
 * cond: a `!`, `if`, `elif`, `while` or `until` stood before it, so its exit status decides something and is not reported.
 */
function launch(args) {
  let i = 0;
  let name = '';
  let cond = false;
  while (i < args.length) {
    const w = args[i];
    if (CONDITIONS.has(w)) { cond = true; i += 1; continue; }
    if (ASSIGNMENT.test(w)) { i += 1; continue; }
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
  if (i >= args.length) return { argv: [], cond };                           // nothing but assignments, or a launcher with nothing to launch
  const argv = args.slice(i);
  argv[0] = name;
  return { argv, cond };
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
  gsutil: set('-o -h -i -u'),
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
 *  · that word and, after a hyphen, a kind of run — test-unit, test-e2e, lint-ci, build-all.
 * Any other hyphenated name is a different job that merely starts with the word (check-updates,
 * test-seed-data, build-storybook, lint-staged) and its exit status says nothing about the code.
 */
const SCRIPT_KINDS = new Map(Object.entries({ test: 'test', e2e: 'test', check: 'test', typecheck: 'typecheck', 'type-check': 'typecheck', 'check-types': 'typecheck', types: 'typecheck', tsc: 'typecheck', lint: 'lint', build: 'build' }));
const RUN_KINDS = set('unit integration e2e ci all');
function scriptKind(name) {
  const whole = SCRIPT_KINDS.get(name);
  if (whole) return whole;
  const colon = name.indexOf(':');
  if (colon >= 0) return SCRIPT_KINDS.get(name.slice(0, colon)) ?? 'other';
  const hyphen = name.lastIndexOf('-');
  return hyphen > 0 && RUN_KINDS.has(name.slice(hyphen + 1)) ? SCRIPT_KINDS.get(name.slice(0, hyphen)) ?? 'other' : 'other';
}

const PM_INSTALLS = set('install ci add i');
const PM_CHANGES = set('install ci add i remove uninstall update upgrade');
const PM_RUNS = set('run run-script');
const PM_EXECS = set('exec dlx x');
/** Tools that live in node_modules/.bin — and node itself —, which pnpm, yarn and bun start by their bare name: `yarn tsc`, `pnpm vitest run`. */
const NODE_BINS = set('jest vitest mocha ava playwright cypress tsc vue-tsc eslint biome prettier stylelint vite webpack rollup esbuild next nuxt node');
/** What a package manager is asked to do, with `yarn workspace <name>` stepped over. */
const pmCall = (c) => (c.name === 'yarn' && c.sub === 'workspace' ? { sub: c.rest[1] ?? '', rest: c.rest.slice(2) } : c);

function packageManager(c) {
  const { sub, rest } = pmCall(c);
  if (PM_INSTALLS.has(sub)) return 'install';
  if (PM_RUNS.has(sub)) return scriptKind(operands(rest, c.valued)[0] ?? '');
  if (c.name !== 'npm') return scriptKind(sub);                              // pnpm, yarn and bun run a script by its bare name
  return sub === 'test' || sub === 't' || sub === 'tst' ? 'test' : 'other';  // npm only `test` and its short forms
}

const NODE_VALUED = set('-r --require --import --loader --experimental-loader -C --conditions --env-file --test-reporter --test-reporter-destination --test-name-pattern --test-skip-pattern --test-concurrency --test-shard --watch-path --inspect-port --title --input-type --stack-trace-limit');
const NODE_INLINE = set('-e --eval -p --print -c --check -i --interactive -');
const TEST_NAMES = set('test tests __tests__ spec specs e2e');

/** How node is called: with a verdict of its own (`--test`, `--run <script>`, inline code), or on a script file at argv[at]. */
function nodeCall(argv) {
  let i = 1;
  for (; i < argv.length && argv[i].startsWith('-'); i += NODE_VALUED.has(argv[i]) ? 2 : 1) {
    if (argv[i] === '--test') return { kind: 'test' };
    if (argv[i] === '--run') return { kind: scriptKind(argv[i + 1] ?? '') };   // a package script, without npm
    if (NODE_INLINE.has(argv[i])) return { kind: 'other' };
  }
  const dirs = (argv[i] ?? '').split(/[\\/]/);
  return { dirs, stem: dirs.pop().replace(/\.[cm]?[jt]sx?$/, ''), at: i };
}

/** `node --test`, or a script whose path says it is the project's check: scripts/test.js, test/run.mjs, src/pay.test.js. */
function nodeScript({ argv }) {
  const call = nodeCall(argv);
  if (call.kind) return call.kind;
  if (call.dirs.some((dir) => TEST_NAMES.has(dir))) return 'test';
  for (const piece of call.stem.split('.')) {
    if (TEST_NAMES.has(piece)) return 'test';
    const named = scriptKind(piece);
    if (named !== 'other') return named;
  }
  return 'other';
}

/** Index of the module a python call runs with -m; -1 when it runs a file, inline code or nothing. */
function pythonModuleAt(argv) {
  for (let i = 1; i < argv.length && argv[i].startsWith('-'); i += argv[i] === '-W' || argv[i] === '-X' ? 2 : 1) {
    if (argv[i] === '-m') return i + 1 < argv.length ? i + 1 : -1;
    if (argv[i] === '-c' || argv[i] === '-') return -1;
  }
  return -1;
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
function maven({ argv }) {
  const goals = argv.filter((w, i) => i > 0 && !w.startsWith('-'));
  const skipped = argv.some((w) => /^-D(skipTests|maven\.test\.skip)(=true)?$/.test(w));
  if (!skipped && goals.some((g) => MAVEN_TESTS.has(g))) return 'test';
  return goals.some((g) => MAVEN_BUILDS.has(g)) ? 'build' : 'other';
}

function gradle({ argv }) {
  let best = 'other';
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (w === '-x' || w === '--exclude-task') i += 1;                          // the task named next is left out
    else if (!w.startsWith('-')) {
      const task = w.slice(w.lastIndexOf(':') + 1);                           // :app:test, testDebugUnitTest, integrationTest
      best = better(best, /^(?:test|check)$|^test[A-Z]|Test$/.test(task) ? 'test' : task === 'build' || task === 'assemble' ? 'build' : 'other');
    }
  }
  return best;
}

const MAKE_VALUED = set('-C -f -I -o -W -l --directory --file --makefile --include-dir --old-file --assume-old --what-if --new-file --assume-new');
const MAKE_DRY = set('-n --dry-run --just-print --recon -q --question -p --print-data-base');
function make({ argv }) {
  let best = 'other';
  let targets = 0;
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (MAKE_DRY.has(w)) return 'other';
    if (MAKE_VALUED.has(w) || ((w === '-j' || w === '--jobs') && /^\d+$/.test(argv[i + 1] ?? ''))) i += 1;
    else if (!w.startsWith('-') && !ASSIGNMENT.test(w)) { targets += 1; best = better(best, w === 'all' ? 'build' : scriptKind(w)); }
  }
  return targets ? best : 'build';                                           // bare `make` builds the default target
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
define('go', bySub({ test: 'test', vet: 'lint', build: 'build', get: 'install' }));
define('cargo', (c) => (c.sub === 'nextest' ? (c.rest[0] === 'list' ? 'other' : 'test') : CARGO.get(c.sub) ?? 'other'));
define('dotnet swift', bySub({ test: 'test', build: 'build' }));
define('bazel mix flutter', bySub({ test: 'test' }));
define('deno', bySub({ test: 'test', check: 'typecheck', lint: 'lint' }));
define('mvn', maven);
define('gradle', gradle);
define('make', make);
define('tsc vue-tsc mypy pyright', 'typecheck');
define('eslint biome ruff flake8 pylint golangci-lint stylelint shellcheck', 'lint');
define('prettier', (c) => (c.argv.some((w) => PRETTIER_CHECKS.has(w)) ? 'lint' : 'other'));
define('vite webpack rollup esbuild next nuxt docker', bySub({ build: 'build' }));
define('git gh', 'git');
define('pip', bySub({ install: 'install' }));
define('uv', bySub({ pip: 'install', sync: 'install', add: 'install' }));
define('apt apt-get brew dnf winget choco', bySub({ install: 'install' }));

/** The category of a tool call — of words resolve() has been through. */
function kind(argv) {
  if (!argv.length) return 'other';
  const rule = KINDS.get(toolName(argv[0]));
  if (rule === undefined || typeof rule === 'string') return rule ?? 'other';
  return rule({ ...subcommand(argv), argv });
}

const INFO_FLAGS = set('--version --help -h -? /?');
/** Flags that make a checker list, show its configuration, set itself up or compile and stop: nothing ran, nothing is proven. */
const NO_RUN_FLAGS = set('--collect-only --collectonly --co --fixtures --markers --setup-plan --listTests --list-tests --showConfig --listFilesOnly --clearCache --init --install-types --print-config --no-run --list -list --show-only --dry-run --dry');
const V_IS_VERBOSE = set('ctest mvn gradle');            // elsewhere -V prints the version and stops
/** `words`: everything on the command, so that `npm test -- --help` counts; `tool`: the one that would read -V. */
function stops(words, tool) {
  const version = !V_IS_VERBOSE.has(toolName(tool));
  return words.some((w) => INFO_FLAGS.has(w) || NO_RUN_FLAGS.has(w) || (version && w === '-V'));
}

const REWRITE_FLAG = /^--(?:fix|write|apply|apply-unsafe|unsafe-fixes)(?:=|$)/;
/** A linter told to rewrite what it finds, or a formatter: it changes the code instead of checking it. */
function rewrites(argv) {
  if (argv.some((w) => REWRITE_FLAG.test(w))) return true;
  const tool = toolName(argv[0]);
  if (tool === 'ruff' || tool === 'biome') return subcommand(argv).sub === 'format' && !flag(argv, '--check', '--diff');
  return KINDS.get(tool) === packageManager && argv.some((w) => /^lint[\w:.-]*fix/.test(w));       // npm run lint:fix
}

function categoryOf(seg) {
  if (seg.cond) return 'other';                          // `! npm test`, `if npm test; then …`: the status decides a branch, it is not reported
  const argv = resolve(seg.argv);
  const category = kind(argv);
  if (!VERIFYING.has(category)) return category;
  // Printing a version or a list of tests checks nothing, and neither does a tool that rewrites the code.
  if (stops(seg.argv, argv[0])) return 'other';
  return category === 'lint' && rewrites(argv) ? 'other' : category;
}

// ── what a command changes ──────────────────────────────────────────────────────────────────────
// A file change is one that can undo what a check proved. Only scratch locations are exempt — the
// same rule Edit and Write follow: a temp directory or Claude Code's own directory, never a sibling repository.

const DEVICE = /^(?:\/dev\/(?:null|zero|stdout|stderr|tty|fd\/\d+)|nul|\$null)$/i;
const scratch = (p, cwd) => DEVICE.test(p) || isScratchPath(relPath(p, cwd));
/** The files a command names to write. None named (xargs or find hands them over) could be any. */
const touches = (paths, cwd) => paths.length === 0 || paths.some((p) => !scratch(p, cwd));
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
function findChanges(argv, cwd, depth) {
  let i = 1;
  while (i < argv.length && /^-[HLP]$/.test(argv[i])) i += 1;
  const roots = [];
  for (; i < argv.length && !/^[-(!]/.test(argv[i]); i += 1) roots.push(argv[i]);
  // What {} stands for is a path under a root: one outside every scratch location, if any root is.
  const found = roots.find((root) => !scratch(root, cwd)) ?? roots[0] ?? '.';
  for (; i < argv.length; i += 1) {
    if (argv[i] === '-delete') { if (!scratch(found, cwd)) return true; continue; }
    if (!FIND_RUNS.has(argv[i])) continue;
    let end = i + 1;
    while (end < argv.length && argv[end] !== ';' && argv[end] !== '+' && argv[end] !== '\\') end += 1;
    if (depth < MAX_HOPS && changes(launch(argv.slice(i + 1, end).map((w) => (w === '{}' ? found : w))).argv, cwd, depth + 1)) return true;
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

/** Tools that write, move or delete files, and when a call of theirs does: (argv, cwd, depth) → boolean. */
const CHANGERS = new Map();
const changer = (names, rule) => { for (const name of names.split(' ')) CHANGERS.set(name, rule); };
const everyOperand = (valued) => (argv, cwd) => touches(operands(argv.slice(1), valued), cwd);
const inPlace = (takes) => (argv, cwd) => { const files = editedInPlace(argv, takes); return files !== null && touches(files, cwd); };
changer('sed', inPlace('ef'));
changer('perl', inPlace('eEMmIFxVDC'));
changer('ruby', inPlace('eEIrFxCK'));
// gawk -i inplace — or a program that redirects its own output: '{ print > "out.txt" }' writes, '$1 > 5' compares
changer('awk', (argv) => argv.some((w, i) => i > 0 && (w === '-iinplace' || w === '--include=inplace' || ((w === '-i' || w === '--include') && argv[i + 1] === 'inplace') || /\bprintf?\b[^;}\n]{0,200}>/.test(w))));
changer('rm', everyOperand(NONE));
changer('touch', everyOperand(set('-d -r -t --date --reference')));
changer('truncate', everyOperand(set('-s -r --size --reference')));
changer('mv', everyOperand(set('-S --suffix')));                             // what it moves away is changed as much as where it lands
changer('cp ln', (argv, cwd) => touches(destination(argv), cwd));
changer('tee', (argv, cwd) => operands(argv.slice(1)).some((p) => !scratch(p, cwd)));              // with no file it only copies to stdout
changer('patch', (argv) => !argv.includes('--dry-run'));
changer('find', findChanges);
changer('git', gitChanges);
changer('gh', (argv) => { const c = subcommand(argv); return c.sub === 'pr' && operands(c.rest, c.valued)[0] === 'checkout'; });
changer('npm pnpm yarn bun', (argv) => PM_CHANGES.has(pmCall(subcommand(argv)).sub));
changer('prettier', (argv) => argv.includes('--write') || argv.includes('-w'));
changer('black rustfmt', (argv) => !flag(argv, '--check', '--diff', '--version', '--help'));
changer('gofmt', (argv) => letters(argv).includes('w'));
changer('cargo go', (argv) => subcommand(argv).sub === 'fmt' && !argv.includes('--check'));
// PowerShell cmdlets and cmd built-ins that write, move or delete files (their names are case-insensitive).
changer('set-content add-content clear-content out-file new-item remove-item move-item copy-item rename-item del erase move copy ren rd ri ni mi cpi rni clc', () => true);
const INTERPRETERS = set('python node ruby perl bash sh pwsh powershell');

/**
 * Code handed to an interpreter as an argument (`node -e`, `python -c`, `perl -e`) is not read as a
 * program, only searched for the calls that write, move or delete a file: most one-liners print
 * something and change nothing. Where it writes is not looked for — a write counts as a change.
 */
const CODE_RUNNERS = set('python node ruby perl');
const CODE_FLAG = /^(?:--eval|--print|-[A-Za-z]*[eEcp])$/;
const WRITES_FILES = /\b(?:writeFile|appendFile|createWriteStream|copyFile|cpSync|renameSync|unlink|rmSync|rmdirSync|truncateSync|write_text|write_bytes|shutil\.|fs\.(?:rename|rm|cp|truncate)\(|os\.(?:remove|rename|replace|unlink|truncate)|File\.(?:write|delete|rename)|FileUtils\.)|(?<!std(?:out|err))\.write\(|\bopen\([^)]{0,200},\s*['"](?:[rwax+bt]*[wax+][bt]?|>>?)['"]/;

function changes(words, cwd, depth) {
  const argv = resolve(words);
  if (!argv.length) return false;
  const tool = toolName(argv[0]);
  if (CHANGERS.get(tool)?.(argv, cwd, depth)) return true;
  if (CODE_RUNNERS.has(tool) && argv.some((w, i) => i > 1 && CODE_FLAG.test(argv[i - 1]) && WRITES_FILES.test(w))) return true;
  return KINDS.has(tool) && kind(argv) === 'lint' && rewrites(argv);         // eslint --fix, ruff format, npm run lint -- --fix
}

function mutates(seg, cwd) {
  const { argv } = seg;
  // Only a real redirection writes: a `>` inside quotes is none of the segment's redirections, and inside [[ … ]] it compares.
  if (argv[0] !== '[[' && seg.redirects.some((r) => writes(r) && !scratch(r.target, cwd))) return true;
  if (!argv.length) return false;
  if (seg.heredoc && INTERPRETERS.has(toolName(argv[0]))) return true;       // a script fed to an interpreter can write anything
  return changes(argv, cwd, 0);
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
