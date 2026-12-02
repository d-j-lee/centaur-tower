// The approval gate's rule book: which tool calls are hard to undo and deserve a human look first.
// A list of known-dangerous spellings, not a sandbox — anything not listed passes.
// Rules read a command's real words (argv), never its text: `git push "--force"` is a force push,
// `git commit -m "git push --force"` is not.
import { splitCommand, subcommand, letters, flag, operands, readsStdin, printed, bodies, braced, stepped, holds } from './shell.js';

const set = (names) => new Set(names.split(' '));
const NONE = new Set();
const REBUILDABLE = set('node_modules dist build out target coverage .cache .next .nuxt .turbo .parcel-cache __pycache__ .pytest_cache .mypy_cache .ruff_cache .venv venv tmp .tmp');
const DB_CLIENTS = set('psql mysql mariadb sqlite3 sqlcmd mongosh mongo redis-cli bq clickhouse-client duckdb');
const DB_CARRIERS = set('docker podman docker-compose kubectl ssh su');   // they run a command somewhere else: in a container, on another host, as another user
const DELETERS = set('rm remove-item ri del erase rd rmdir');            // rm, and Remove-Item with its PowerShell and cmd spellings
const CMD_BUILTINS = set('del erase rd rmdir');                            // these take /s /q switches
const LISTERS = set('get-childitem gci');
const MCP_VERBS = set('delete remove destroy drop merge force publish deploy purge truncate wipe');

/**
 * The tool, its subcommand and the words after it — whatever options came before the subcommand —
 * with what reaches the command from outside its own words: stdin (a heredoc, a here-string), piped
 * (the text of what is piped into it), feeding (the commands that pipe it), listing (the roots of a
 * recursive PowerShell listing further up its pipeline, or null), expanded (the argv words whose braces
 * the shell expands).
 */
function parse(seg, feeding, listing) {
  let piped = '';
  for (const s of feeding) piped += `${s.raw}\n${s.stdin}\n`;
  return { ...subcommand(seg.argv), seg, argv: seg.argv, raw: seg.raw, stdin: seg.stdin, piped, feeding, listing, expanded: braced(seg) };
}

const LOOP_STARTS = /^(?:for|while|until|select)\b/;
const PIPED_MAX = 32;                                                      // how many commands of a piped group or loop are read
/**
 * What the segment at `at` pipes on: that command — or, when it ends a `( … )`, a `{ … }` or a loop, the
 * commands inside it, the last 32 at most. A heredoc a command reads is part of what it pipes on.
 */
function feeders(segs, at) {
  if (at < 0) return [];
  const last = segs[at];
  let first = at;
  if (last.group) first = at - last.group + 1;
  else if (last.argv[0] === 'done') {
    for (let depth = 0, j = at; j >= 0 && j > at - PIPED_MAX; j -= 1) {
      first = j;
      if (segs[j].argv[0] === 'done') depth += 1;
      else if (LOOP_STARTS.test(segs[j].raw) && (depth -= 1) === 0) break;   // where the loop that `done` closes began
    }
  }
  return segs.slice(Math.max(first, at - PIPED_MAX + 1, 0), at + 1);
}

/** `--dry-run`, `--dry-run=client`: the tool only reports what it would do. */
const dryRun = (rest) => rest.some((w) => w === '--dry-run' || (w.startsWith('--dry-run=') && !/=(none|false|0)$/i.test(w)));
const pushes = (c) => c.name === 'git' && c.sub === 'push' && !dryRun(c.rest) && !letters(c.rest).includes('n');   // git push -n is a dry run

// The temp directories the evidence reader knows (text.js), and /private/var/tmp: POSIX ones as written, Windows ones in any case.
const TEMP_ROOT = /^\/(?:(?:private\/)?(?:var\/)?tmp|dev\/shm|(?:private\/)?var\/folders\/[^/]+\/[^/]+\/T)(?=\/|$)/;
const WINDOWS_TEMP_ROOT = /^[^/]*\/(?:[^/]+\/)*?AppData\/Local\/Temp(?=\/|$)|^[a-z]:\/Windows\/Temp(?=\/|$)/i;

/**
 * A delete target is harmless only when it names something a build can make again: after resolving
 * `.` and `..`, a path whose first component is a known rebuildable directory, or one under a temp
 * directory written out. A variable — a temp directory's too: `$TMPDIR`, `${TMPDIR:-/tmp}`, `$env:TEMP` —
 * never is: the shell that runs the line may give it a value nobody here can see (a SessionStart hook's
 * CLAUDE_ENV_FILE, `printf -v`, a nameref, IFS). Home, globs for "everything" and absolute paths elsewhere never are.
 */
function harmless(path) {
  if (/[$`~]|%[^%]+%/.test(path)) return false;                            // expands to something this reader cannot see
  const p = path.replace(/\\/g, '/');
  const drive = /^[A-Za-z]:\//.test(p) ? p.slice(0, 2) : '';
  const rooted = drive !== '' || p.startsWith('/');
  const parts = [];
  for (const part of p.slice(drive.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.length && parts.at(-1) !== '..') parts.pop();
    else if (!rooted) parts.push(part);
  }
  if (!rooted) return REBUILDABLE.has(parts[0]);
  const full = `${drive}/${parts.join('/')}`;
  const root = TEMP_ROOT.exec(full) ?? WINDOWS_TEMP_ROOT.exec(full);
  const under = root ? root[0].split('/').length - 1 : 0;                 // how many of the parts the temp directory itself takes
  return under > 0 && parts.length > under && !/^[*?]+$/.test(parts[under]);
}

const RECURSE = /^-r(e(c(u(r(se?)?)?)?)?)?$/i;                              // PowerShell accepts any prefix of -Recurse; rm takes -r and -R
const RECURSIVE = /^--r(e(c(u(r(s(i(ve?)?)?)?)?)?)?)?$/;                   // … and GNU rm any prefix of --recursive: --recu
const PS_VALUED = /^-(ea|erroraction|wa|warningaction|ev|errorvariable|include|exclude|filter|stream|credential|depth)$/i;
/** PowerShell: `-Recurse:$true` is the switch `-Recurse`; `-Recurse:$false` is the switch not given (null). */
const switchOf = (w) => { const m = /^(-\w+):\$(true|false)$/i.exec(w); return m === null ? w : /^t/i.test(m[2]) ? m[1] : null; };

/**
 * `expanded`: the argv words whose braces the shell expands (`node_modules/{,../src}` is node_modules/ and src):
 * a target written so is never harmless, whatever its first word says.
 */
function recursiveDelete({ name, argv, listing, expanded }) {
  if (name === 'find') return findDeletes(argv, expanded);
  if (name !== 'rimraf' && !DELETERS.has(name)) return false;
  let recursive = name === 'rimraf';
  let literal = false;
  let spread = false;                                                       // a target is a brace expansion
  const targets = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = literal ? argv[i] : switchOf(argv[i]);
    if (w === null) continue;
    if (literal) { targets.push(w); spread ||= expanded.has(i); }
    else if (w === '--') literal = true;
    else if (CMD_BUILTINS.has(name) && /^\/[A-Za-z?]$/.test(w)) recursive ||= /^\/s$/i.test(w);
    else if (/^-./.test(w)) {
      if (/^-whatif/i.test(w)) return false;                                // PowerShell's dry run
      if (PS_VALUED.test(w)) i += 1;
      else recursive ||= RECURSE.test(w) || RECURSIVE.test(w) || (name === 'rm' && /^-[rRfivdIPWx]+$/.test(w) && /[rR]/.test(w));   // -rf, but not -Force
    } else if (name === 'rm') { targets.push(w); spread ||= expanded.has(i); }
    else { targets.push(...w.split(',').filter(Boolean)); spread ||= expanded.has(i); }   // PowerShell: `a, b` is a list of paths
  }
  // Recursive is dangerous with or without --force. Nothing named (xargs rm -rf) means anything could be.
  if (recursive) return targets.length === 0 || spread || !targets.every(harmless);
  // `Get-ChildItem -Recurse | Remove-Item` and `… | ForEach-Object { Remove-Item $_ }` delete all the listing found, with no -Recurse of their own.
  return listing !== null && targets.every((t) => /^\$(?:_|PSItem)(?![\w])/i.test(t)) && (listing.length === 0 || !listing.every(harmless));
}

function findDeletes(argv, expanded) {
  let i = 1;
  while (i < argv.length && /^-[HLP]$/.test(argv[i])) i += 1;
  const roots = [];
  let spread = false;
  while (i < argv.length && !/^[-(!]/.test(argv[i])) { roots.push(argv[i]); spread ||= expanded.has(i); i += 1; }
  const removes = argv.some((w, k) => k >= i && (w === '-delete' || (/^-(exec|execdir|ok|okdir)$/.test(w) && /^(.*[\\/])?(rm|rmdir|unlink|shred)$/.test(argv[k + 1] ?? ''))));
  return removes && (roots.length === 0 || spread || !roots.every(harmless));
}

/** The roots of a recursive PowerShell listing (`Get-ChildItem -Recurse src` → [src], none named → []), or null when this is not one. */
function listed({ argv }, ps) {
  if (!LISTERS.has(argv[0]) && !(ps && (argv[0] === 'ls' || argv[0] === 'dir'))) return null;
  let recursive = false;
  const roots = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = switchOf(argv[i]);
    if (w === null) continue;
    if (!/^-./.test(w)) roots.push(...w.split(',').filter(Boolean));
    else if (RECURSE.test(w) || /^-depth$/i.test(w)) { recursive = true; if (!RECURSE.test(w)) i += 1; }
    else if (PS_VALUED.test(w)) i += 1;
  }
  return recursive ? roots : null;
}

/** rsync --delete removes whatever the source does not have; `-n` only reports. A rebuildable destination can be made again. */
function syncDeletes({ name, argv, expanded }) {
  if (name !== 'rsync' || !argv.some((w) => /^--del(?:ete[\w-]*)?$/.test(w)) || dryRun(argv) || letters(argv).includes('n')) return false;
  let at = argv.length - 1;                                                 // the destination: the last word that is no option
  while (at > 0 && /^-./.test(argv[at])) at -= 1;
  return at < 1 || expanded.has(at) || !harmless(argv[at]);
}

/** What an aws call does: the first plain word after the service, whatever options stand between them (`aws ec2 --region r terminate-instances`). */
const awsAction = ({ rest, valued }) => operands(rest, valued)[0] ?? '';

/** Cloud storage: a recursive remove, a bucket removal, or a sync that deletes — not the removal of one object. */
function storageDeletes({ name, sub, rest, valued }) {
  if (name === 'aws') { const action = awsAction({ rest, valued }); return sub === 's3' && !flag(rest, '--dryrun') && (action === 'rb' || (action === 'rm' && flag(rest, '--recursive')) || (action === 'sync' && flag(rest, '--delete'))); }
  if (name === 'gsutil') return sub === 'rb' || (sub === 'rm' && /[rR]/.test(letters(rest))) || (sub === 'rsync' && letters(rest).includes('d') && !letters(rest).includes('n'));
  return name === 'gcloud' && sub === 'storage' && rest[0] === 'rm' && (/[rR]/.test(letters(rest)) || flag(rest, '--recursive'));
}

/** dd onto a device node — not onto the ones that are only sinks and streams. */
const DISK = /^of=\/dev\/(?!(?:null|zero|full|stdout|stderr|tty|u?random)$|fd\/|shm\/|pts\/)/;

/** Options gcloud and az take anywhere and that take no value: like the valued ones, they may stand among the action words. */
const CLOUD_FLAGS = set('--quiet -q --verbose --debug --only-show-errors --log-http --user-output-enabled --no-user-output-enabled');
const CLOUD_READS = set('read list describe show get');
/**
 * gcloud and az name the action last in a path of plain words: `gcloud compute instances delete x`,
 * `az group delete -n x`. The tool's own options may stand among them (`gcloud compute --project p
 * instances delete x`); the first option of the action's ends the path. Read from the left, the first
 * word that is a delete or a verb that only reads decides: what follows a reading verb is its
 * argument, not an action — `gcloud logging read "delete"`.
 */
function cloudDeletes({ sub, rest, valued }) {
  const path = [sub];
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i];
    if (!/^-./.test(w)) { path.push(w); continue; }
    const eq = w.indexOf('=');
    const name = eq < 0 ? w : w.slice(0, eq);
    if (valued.has(name)) i += eq < 0 ? 1 : 0;
    else if (!CLOUD_FLAGS.has(name)) break;
  }
  const verb = path.find((w) => CLOUD_READS.has(w) || /^delete(?:-[\w-]+)?$/.test(w));
  return verb !== undefined && !CLOUD_READS.has(verb);
}

/**
 * Asking what a command would do runs nothing: `--help`, terraform's `-help` — and, for aws, the word
 * `help` after the action. Not `-h`: to some of these tools it is an option like any other (mkfs.fat -h <sectors>).
 */
const asksHelp = (c) => c.argv.some((w) => w === '--help' || w === '-help') || (c.name === 'aws' && c.rest[c.rest.indexOf(awsAction(c)) + 1] === 'help');

const DESTRUCTIVE_SQL = /\b(?:drop\s+(?:table|database|schema|collection)\b|drop\s*\(\s*\)|truncate\s+[\w"`[]|flushall\b|flushdb\b|dropDatabase\b)/i;   // TRUNCATE users, "User", `users`, [dbo].[Users]
/** DROP, TRUNCATE, or a DELETE with no WHERE anywhere in the text. A DELETE whose WHERE is elsewhere is judged statement by statement (deletesAll). */
const destroysData = (sql) => DESTRUCTIVE_SQL.test(sql) || (/\bdelete\s+from\b/i.test(sql) && !/\bwhere\b/i.test(sql));

// ── a DELETE without a WHERE of its own ─────────────────────────────────────────────────────────
// Each text a client may run is read as SQL: comments out, quoted text blanked, statement by statement. The clients do
// not agree on how — which quotes take a backslash, which comments nest, whether `#` starts one, MySQL's `/*! … */` that
// runs —, so it is read the way each of them would, and a DELETE that any reading leaves without its WHERE is asked about.

const DIALECTS = [
  { plain: true, escapes: true },                                                                                 // no quote and no comment: SQL in shell text (`"$(printf 'x;\nDELETE …')"`) is still seen …
  { plain: true, escapes: false },                                                                                // … and with `\n` left as it is: echo without -e prints it so
  { backslash: false, nested: true, hash: false, dashBlank: false, dollar: true, bracket: false, bang: false },    // PostgreSQL, DuckDB
  { backslash: true, nested: false, hash: true, dashBlank: true, dollar: false, bracket: false, bang: true },      // MySQL, MariaDB
  { backslash: false, nested: false, hash: false, dashBlank: false, dollar: false, bracket: true, bang: false },   // SQLite
  { backslash: false, nested: true, hash: false, dashBlank: false, dollar: false, bracket: true, bang: false },    // SQL Server
  { backslash: true, nested: false, hash: true, dashBlank: false, dollar: false, bracket: false, bang: false },    // BigQuery, ClickHouse
];
const DOLLAR_TAG = /\$(?:[A-Za-z_]\w*)?\$/y;

/** The SQL as a dialect runs it: each comment and each quoted string or name one blank — a quote or comment that never closes runs to the end. */
function sqlCode(sql, d) {
  if (d.plain) return d.escapes ? sql.replace(/\\[nrt]/g, ' ') : sql;     // … where echo -e or printf may make a line break of `\n`
  let out = '';
  let from = 0;                                                             // where the code not copied yet begins
  const gap = (at, to) => { out += `${sql.slice(from, at)} `; from = to; return to; };
  for (let i = 0; i < sql.length;) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "'" || c === '"' || c === '`' || (c === '[' && d.bracket)) {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      while (j < sql.length && sql[j] !== close) j += d.backslash && sql[j] === '\\' && c !== '`' && c !== '[' ? 2 : 1;
      i = gap(i, Math.min(j + 1, sql.length));
    } else if (c === '$' && d.dollar && !/\w/.test(sql[i - 1] ?? '')) {
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(sql);
      if (!tag) { i += 1; continue; }
      const end = sql.indexOf(tag[0], i + tag[0].length);
      i = gap(i, end < 0 ? sql.length : end + tag[0].length);
    } else if ((c === '-' && next === '-' && (!d.dashBlank || /^\s?$/.test(sql[i + 2] ?? ''))) || (c === '#' && d.hash)) {
      const eol = sql.indexOf('\n', i);
      i = gap(i, eol < 0 ? sql.length : eol);
    } else if (c === '/' && next === '*') {
      if (d.bang && sql[i + 2] === '!') { i = gap(i, i + 3); continue; }   // MySQL runs what such a comment holds
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql[j] === '*' && sql[j + 1] === '/') { depth -= 1; j += 2; } else if (d.nested && sql[j] === '/' && sql[j + 1] === '*') { depth += 1; j += 2; } else j += 1;
      }
      i = gap(i, j);
    } else i += 1;
  }
  return out + sql.slice(from);
}

const SQL_MARKS = /[()]|\bdelete\s+from\b|\bwhere\b/gi;
/** Does a statement hold a DELETE with no WHERE at its own level — not one inside a subquery or a CTE, not one after it closes? */
function unscoped(statement) {
  let depth = 0;
  const open = [];                                                          // the level of each DELETE still without its WHERE
  SQL_MARKS.lastIndex = 0;
  for (let m = SQL_MARKS.exec(statement); m !== null; m = SQL_MARKS.exec(statement)) {
    const w = m[0];
    if (w === '(') depth += 1;
    else if (w === ')') { if (open.at(-1) === depth) return true; depth = Math.max(0, depth - 1); }
    else if (w.length > 5) open.push(depth);                                // DELETE … FROM
    else if (open.at(-1) === depth) open.pop();                             // WHERE
  }
  return open.length > 0;
}

/** Is there, in one of these texts, read the way one of the clients reads it, a DELETE that takes every row? */
function deletesAll(texts) {
  for (const sql of texts) {
    if (!sql || !/delete/i.test(sql)) continue;
    for (const d of DIALECTS) for (const statement of sqlCode(sql, d).split(';')) if (unscoped(statement)) return true;
  }
  return false;
}

const CLUSTER_MAX = 8;                                                     // how many option letters may stand before a value written onto them
/**
 * The texts a client may run, each to be judged on its own: its whole command as written, all it is handed on stdin and
 * all that pipes into it, as text (`{ X="DELETE …"; echo "$X"; } | psql`) — and, in pieces: each of its words (a `-c` value
 * is one; one written onto its option, `-c"DELETE …"`, `-tAc…`, `--command=…`, is read without the option) and all of them
 * as one line (`bq query DELETE FROM t` joins them), the words stepped over before it (`Q="DELETE …" psql`), what it reads
 * from a file it is given with `<` (`< <(echo …)`), each heredoc or here-string it is handed, and the same of each command
 * that pipes into it, with what echo or a PowerShell string prints — and of each command read out of any of their words
 * (`cat < <(echo "…")`, `"$(printf '…')"`). For a carrier, also the words of a client command line among its words
 * (`docker run … sh -c "psql -c '…'"`).
 */
function sqlTexts(c) {
  const out = [c.raw, c.stdin, c.piped];
  const word = (w) => {
    out.push(w);
    if (!/delete/i.test(w)) return;
    const eq = w.startsWith('--') ? w.indexOf('=') : -1;
    if (eq > 0) out.push(w.slice(eq + 1));
    // `-tAcDELETE …`: which letter takes the value is the client's to say — each place after a letter is read.
    else if (/^-[A-Za-z]/.test(w)) for (let k = 2; k < w.length && k <= CLUSTER_MAX + 1 && /[A-Za-z]/.test(w[k - 1]); k += 1) out.push(w.slice(k));
  };
  const words = (argv) => { for (let i = 1; i < argv.length; i += 1) word(argv[i]); out.push(argv.slice(1).join(' ')); };
  const around = (seg) => {
    for (const w of stepped(seg)) word(w);
    for (const r of seg.redirects) if (r.op === '<') out.push(r.target);
    for (const body of bodies(seg)) out.push(body);
  };
  const piece = (seg) => { words(seg.argv); around(seg); for (const text of printed(seg)) out.push(text); };
  words(c.argv);
  around(c.seg);
  for (const t of holds(c.seg)) piece(t);
  for (const s of c.feeding) { piece(s); for (const t of holds(s)) piece(t); }
  if (!DB_CLIENTS.has(c.name)) {
    for (let i = 1; i < c.argv.length; i += 1) {
      if (!carriesClient(['', c.argv[i]])) continue;
      for (const inner of splitCommand(c.argv[i])) if (DB_CLIENTS.has(inner.argv[0])) { words(inner.argv); for (const body of bodies(inner)) out.push(body); }
    }
  }
  return out;
}
/**
 * redis-cli runs the command its command word names, after its own options: `redis-cli get flushall` reads a key.
 * A script handed to EVAL, and `--cluster call <node> <command>`, run their command further on: those are read whole, as before.
 */
const redisFlushes = (c) => /^flush(?:all|db)$/i.test(c.sub) || ((/^eval/i.test(c.sub) || c.argv.includes('--cluster')) && destroysData(c.raw));
/** `docker exec db psql …`, `ssh host 'psql …'`: is a database client among the words handed to the other side? */
const carriesClient = (argv) => argv.some((w, i) => { const first = i > 0 ? /^[^\s'"]+/.exec(w)?.[0] : ''; return Boolean(first) && DB_CLIENTS.has(first.slice(first.lastIndexOf('/') + 1).toLowerCase()); });

/** git takes a long option by any prefix that names it (`--forc`): is `name` among the words, whole or cut down to `least` characters or more? */
const longOption = (rest, name, least) => rest.some((w) => w.length >= least && w.startsWith('--') && name.startsWith(w));

function discards({ name, sub, rest }) {
  if (name !== 'git') return false;
  const f = letters(rest);
  const force = f.includes('f') || longOption(rest, '--force', 3);
  // The shortest prefix git 2.43 takes for each: reset --h is --hard, branch --d is --delete, restore --w is --worktree.
  // A prefix of --staged is not read as one: such a restore keeps asking, as it did.
  switch (sub) {
    case 'reset': return rest.some((w) => /^--ha/.test(w)) || longOption(rest, '--hard', 3);
    case 'clean': return (f.includes('f') || rest.some((w) => /^--f/.test(w))) && !f.includes('n') && !dryRun(rest);
    case 'checkout': return rest.includes('--') || rest.includes('.') || force;
    case 'switch': return force || longOption(rest, '--discard-changes', 4);
    case 'restore': return !((flag(rest, '--staged') || f.includes('S')) && !(flag(rest, '--worktree') || longOption(rest, '--worktree', 3) || f.includes('W')));
    case 'stash': return rest[0] === 'drop' || rest[0] === 'clear';
    case 'branch': return f.includes('D') || ((f.includes('d') || longOption(rest, '--delete', 3)) && force);
    default: return false;
  }
}

/**
 * tools: the commands a rule is about (a rule is only asked about those).
 * why: English — it is shown in the terminal and to the model; the interface translates by rule id.
 * An id may stand on more than one line when one reason does not fit everything it covers.
 */
const SHELL_RULES = [
  { id: 'force-push', tools: set('git'), why: 'Overwrites history on the remote.',
    // git accepts any unambiguous prefix of a long option: --m is --mirror. Some prefixes of --force git calls ambiguous
    // (--fo, which --follow-tags shares): asking about those costs a question, no more.
    test: (c) => pushes(c) && (letters(c.rest).includes('f') || c.rest.some((w) => /^--(for|mir)/.test(w)) || longOption(c.rest, '--force', 4) || longOption(c.rest, '--mirror', 3)
      || operands(c.rest).some((x) => x.startsWith('+'))) },
  { id: 'delete-remote', tools: set('git gh'), why: 'Deletes a branch, repository or release on the remote.',
    test: (c) => (pushes(c) && (longOption(c.rest, '--delete', 4) || letters(c.rest).includes('d') || operands(c.rest).some((x) => /^:[^:]/.test(x))))
      || (c.name === 'gh' && (c.sub === 'repo' || c.sub === 'release') && operands(c.rest, c.valued)[0] === 'delete')
      || (c.name === 'gh' && c.sub === 'api' && c.rest.some((w, i) => /^(-X|--method=)delete$/i.test(w) || (/^(-X|--method)$/.test(w) && /^delete$/i.test(c.rest[i + 1] ?? '')))) },
  { id: 'discard-changes', tools: set('git'), why: 'Uncommitted changes or a branch would be lost.', test: discards },
  { id: 'recursive-delete', tools: new Set([...DELETERS, 'find', 'rimraf', 'rsync', 'aws', 'gsutil', 'gcloud']), why: 'Deletes files in a way that cannot be undone.',
    test: (c) => recursiveDelete(c) || syncDeletes(c) || storageDeletes(c) },
  { id: 'recursive-delete', tools: set('dd mkfs'), why: 'Overwrites a whole disk or partition.', test: (c) => (c.name === 'dd' ? c.argv.some((w) => DISK.test(w)) : !asksHelp(c)) },
  { id: 'merge-pr', tools: set('gh'), why: 'Merges a pull request into its base branch.', test: (c) => c.name === 'gh' && c.sub === 'pr' && operands(c.rest, c.valued)[0] === 'merge' && !asksHelp(c) },
  { id: 'publish', tools: set('npm pnpm yarn cargo twine gh docker'), why: 'Publishes a package, image or release to the outside world.',
    test: (c) => !asksHelp(c) && ((((c.sub === 'publish' && ['npm', 'pnpm', 'yarn', 'cargo'].includes(c.name)) || (c.name === 'yarn' && c.sub === 'npm' && c.rest[0] === 'publish')) && !dryRun(c.rest))
      || (c.name === 'twine' && c.sub === 'upload') || (c.name === 'gh' && c.sub === 'release' && operands(c.rest, c.valued)[0] === 'create')
      || (c.name === 'docker' && (c.sub === 'push' || (c.sub === 'image' && c.rest[0] === 'push')))) },
  { id: 'infra-destroy', tools: set('terraform tofu pulumi kubectl helm docker gcloud az aws'), why: 'Deletes live infrastructure.',
    test: (c) => !asksHelp(c) && ((['terraform', 'tofu', 'pulumi'].includes(c.name) && (c.sub === 'destroy' || (c.sub !== 'plan' && flag(c.rest, '-destroy', '--destroy'))))
      || (c.name === 'kubectl' && c.sub === 'delete' && !dryRun(c.rest)) || (c.name === 'helm' && ['uninstall', 'delete', 'del', 'un'].includes(c.sub) && !dryRun(c.rest))
      || (c.name === 'docker' && (c.sub === 'system' || c.sub === 'volume') && operands(c.rest)[0] === 'prune')
      || ((c.name === 'gcloud' || c.name === 'az') && cloudDeletes(c))
      || (c.name === 'aws' && /^(?:(?:batch-)?delete-|terminate-instances$)/.test(awsAction(c)) && !dryRun(c.rest))) },
  // The statement can stand among the client's own words, in a heredoc or here-string, or come down a pipe.
  { id: 'drop-data', tools: new Set([...DB_CLIENTS, ...DB_CARRIERS]), why: 'Deletes data.',
    test: (c) => (DB_CLIENTS.has(c.name) || carriesClient(c.argv))
      && ((c.name === 'redis-cli' ? redisFlushes(c) || deletesAll([c.stdin, c.piped]) : destroysData(c.raw) || deletesAll(sqlTexts(c))) || destroysData(c.stdin) || destroysData(c.piped)) },
];
const GATED_TOOLS = new Set(SHELL_RULES.flatMap((r) => [...r.tools]));
/** The name the rules know a command by: every `mkfs.<type>` is mkfs. */
const ruleName = (name = '') => (name.startsWith('mkfs.') ? 'mkfs' : name);

// ── commands that run somewhere else ────────────────────────────────────────────────────────────
// ssh, a container's exec, su and wsl carry a command to another host, container or user. What they
// carry is read as a command line of its own, and every rule applies to it.

const CARRIERS = set('ssh su wsl docker podman docker-compose kubectl');
const MAX_CARRIES = 3;                                                     // a carrier inside a carrier inside a carrier, and no further
const SSH_TAKES = 'bcDEeFIiJLlmOopQRSWwB';                                 // ssh's short options that take a value
const INSIDE_TAKES = 'euwvpl';                                             // … and those of exec and run: -e K=V, -u user, -w dir, -v, -p, -l
const INSIDE_VALUED = set('--env --env-file --user --workdir --detach-keys --volume --publish --name --entrypoint --label --index --cap-add --cap-drop --pull');
const COMPOSE_VALUED = set('--file --project-name --project-directory --profile --env-file --ansi --parallel --progress --context --host');
const WSL_VALUED = set('-d --distribution -u --user --cd --shell-type');

/**
 * Index of the first word at or after `i` that is no option of the carrier's own. takes: its short
 * options that take a value — the rest of their word, or the next word · valued: its long ones.
 * `--` ends the options.
 */
function past(words, i, takes, valued = NONE) {
  for (; i < words.length; i += 1) {
    const w = words[i];
    if (w === '--') return i + 1;
    if (!/^-./.test(w)) return i;
    if (w[1] === '-') { if (valued.has(w)) i += 1; continue; }
    for (let k = 1; k < w.length; k += 1) if (takes.includes(w[k])) { if (k === w.length - 1) i += 1; break; }
  }
  return i;
}

/** docker compose [options] exec|run [options] <service> <command…> */
function composed(words) {
  const verb = past(words, 0, 'fpcH', COMPOSE_VALUED);
  return words[verb] === 'exec' || words[verb] === 'run' ? words.slice(past(words, verb + 1, INSIDE_TAKES, INSIDE_VALUED) + 1) : [];
}

/** A word as the other side's shell would have to be given it. What needs no quoting stays bare. */
const quoted = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, "'\\''")}'`);
/**
 * A word whose braces the shell here expands (`node_modules/{,../src}`): what reaches the other side is the words it
 * expands to, which nobody here sees. Handed on with its braces, commas and dots bare and the rest quoted, the reading
 * there sees an expansion too, and takes the word for unknown as it would here.
 */
const spreadOut = (w) => w.split(/([{},.]+)/).map((part, k) => (k % 2 ? part : part && quoted(part))).join('');

// docker run's options: the short ones that take a value, and the long ones that take one or none (podman's too). An
// option not named here may take the next word or not: both readings are kept (see images()).
const RUN_TAKES = 'acehlmpuvw';
const RUN_SWITCHES_SHORT = 'diPqt';
const RUN_VALUED = set('--add-host --annotation --arch --attach --authfile --blkio-weight --blkio-weight-device --cap-add --cap-drop --cgroup-conf --cgroup-parent --cgroupns --cgroups --chrootdirs --cidfile '
  + '--conmon-pidfile --cpu-count --cpu-percent --cpu-period --cpu-quota --cpu-rt-period --cpu-rt-runtime --cpu-shares --cpus --cpuset-cpus --cpuset-mems --creds --decryption-key --detach-keys --device '
  + '--device-cgroup-rule --device-read-bps --device-read-iops --device-write-bps --device-write-iops --dns --dns-opt --dns-option --dns-search --domainname --entrypoint --env --env-file --env-merge --expose '
  + '--gidmap --gpus --group-add --group-entry --health-cmd --health-interval --health-on-failure --health-retries --health-start-interval --health-start-period --health-timeout --hostname --hostuser --image-volume '
  + '--init-path --ip --ip6 --ipc --isolation --kernel-memory --label --label-file --link --link-local-ip --log-driver --log-opt --mac-address --memory --memory-reservation --memory-swap --memory-swappiness '
  + '--mount --name --net --net-alias --network --network-alias --oom-score-adj --os --passwd-entry --personality --pid --pidfile --pids-limit --platform --pod --pod-id-file --preserve-fds --publish --pull '
  + '--rdt-class --requires --restart --retry --retry-delay --runtime --sdnotify --seccomp-policy --secret --security-opt --shm-size --stop-signal --stop-timeout --storage-opt --subgidname --subuidname '
  + '--sysctl --systemd --timezone --tmpfs --uidmap --ulimit --umask --unsetenv --user --userns --uts --variant --volume --volume-driver --volumes-from --workdir');
const RUN_SWITCHES = set('--rm --detach --interactive --tty --init --privileged --publish-all --quiet --read-only --read-only-tmpfs --sig-proxy --no-healthcheck --oom-kill-disable --disable-content-trust '
  + '--help --replace --rmi --tls-verify --http-proxy --no-hosts --env-host --passwd --rootfs');
const MAX_IMAGES = 4;                                                      // how many places for the image are read, the first ones
/**
 * docker run [options] <image> <command…>: the places where the image may stand — the first word no option takes —,
 * the first four; and the entrypoint an option gives (`--entrypoint sh`), or undefined.
 */
function images(words) {
  const at = [];
  let entry;
  const reach = new Uint8Array(words.length + 2);                          // the places a reading of the options gets to
  reach[0] = 1;
  for (let i = 0; i < words.length && at.length < MAX_IMAGES; i += 1) {
    if (!reach[i]) continue;
    const w = words[i];
    if (w === '--') { if (i + 1 < words.length) at.push(i + 1); continue; }
    if (!/^-./.test(w)) { at.push(i); continue; }
    if (w[1] === '-') {
      const eq = w.indexOf('=');
      const name = eq < 0 ? w : w.slice(0, eq);
      if (name === '--entrypoint') entry = eq < 0 ? words[i + 1] : w.slice(eq + 1);
      if (eq < 0 && !RUN_SWITCHES.has(name)) reach[i + 2] = 1;
      if (eq >= 0 || !RUN_VALUED.has(name)) reach[i + 1] = 1;
      continue;
    }
    // a cluster of short options: the first that takes a value takes the rest of the word, or the next word
    let far = 1;
    for (let k = 1; k < w.length && w[k] !== '='; k += 1) {
      if (RUN_TAKES.includes(w[k])) { if (k === w.length - 1) far = 2; break; }
      if (!RUN_SWITCHES_SHORT.includes(w[k])) { reach[i + 2] = 1; break; }   // not known: it may take the next word, or not
    }
    reach[i + far] = 1;
  }
  return { at, entry: entry || undefined };
}
/** podman's entrypoint may be a JSON array: `--entrypoint '["sh","-c"]'`. */
function entryWords(entry) {
  if (entry.startsWith('[')) { try { const list = JSON.parse(entry); if (Array.isArray(list) && list.every((x) => typeof x === 'string')) return list; } catch { /* a name that starts with [ */ } }
  return [entry];
}

/** docker or podman `run` — or `container run`: the words after it, or null. */
const runs = (sub, rest) => (sub === 'run' ? rest : sub === 'container' && rest[0] === 'run' ? rest.slice(1) : null);

/**
 * The command lines a carrier hands over — none when it carries no command. ssh and `su -c` give
 * their words to a shell on the other side, which reads them as one line; exec and run run the words as
 * they are. How wsl hands its words on depends on where it is called from, so they are read both ways.
 * `spread`: the indexes of argv whose braces the shell here expands (braced()).
 */
function carried(argv, spread = NONE) {
  // The words a carrier runs as they are, as a command line: each quoted to stay the word it is. Every list handed here
  // is a tail of argv, which says where each word stands in it.
  const asLine = (words) => words.map((w, k) => (spread.has(argv.length - words.length + k) ? spreadOut(w) : quoted(w))).join(' ');
  const name = argv[0];
  if (name === 'ssh') return [argv.slice(past(argv, past(argv, 1, SSH_TAKES) + 1, SSH_TAKES)).join(' ')];   // options, [user@]host, more options, then the command
  if (name === 'su') {
    const at = argv.findIndex((w, i) => i > 0 && (/^-[A-Za-z]*c$/.test(w) || w === '--command' || w === '--session-command'));
    return [at > 0 ? argv[at + 1] ?? '' : argv.find((w) => w.startsWith('--command='))?.slice(10) ?? ''];
  }
  if (name === 'wsl') {
    for (let i = 1; i < argv.length; i += 1) {
      const w = argv[i];
      if (w === '-e' || w === '--exec') return [asLine(argv.slice(i + 1))];
      if (WSL_VALUED.has(w)) { i += 1; continue; }
      if (w !== '--' && /^-./.test(w)) continue;
      const words = argv.slice(w === '--' ? i + 1 : i);
      return words.some((x) => /\s/.test(x)) ? [asLine(words), words.join(' ')] : [words.join(' ')];
    }
    return [];
  }
  if (name === 'docker-compose') return [asLine(composed(argv.slice(1)))];
  const { sub, rest } = subcommand(argv);
  if (name === 'kubectl') {
    const dashes = sub === 'exec' ? rest.indexOf('--') : -1;                 // kubectl exec <pod> -- <command…>
    return dashes < 0 ? [] : [asLine(rest.slice(dashes + 1))];
  }
  if (sub === 'compose') return [asLine(composed(rest))];
  const inside = execs(sub, rest);
  if (inside) return [asLine(inside.slice(past(inside, 0, INSIDE_TAKES, INSIDE_VALUED) + 1))];   // docker exec [options] <container> <command…>
  const run = runs(sub, rest);
  if (!run) return [];
  // docker run [options] <image> [<command…>]: the command after each place the image may stand — behind the
  // entrypoint, when one is given, and as it is.
  const { at, entry } = images(run);
  const lines = [];
  for (const image of at) {
    const command = run.slice(image + 1);
    if (entry !== undefined) lines.push([entryWords(entry).map(quoted).join(' '), asLine(command)].join(' ').trim());
    if (command.length) lines.push(asLine(command));
  }
  return [...new Set(lines)];
}

/** docker or podman `exec` — or `container exec`, the same command: the words after it, or null. */
const execs = (sub, rest) => (sub === 'exec' ? rest : sub === 'container' && rest[0] === 'exec' ? rest.slice(1) : null);

// ── a script handed to a shell on its standard input ────────────────────────────────────────────
// `bash <<'EOF' … EOF`, `bash <<< '…'`, `echo '…' | sh`: what the shell reads is read like the script of `sh -c`.
// (A heredoc that begins a pipeline into a shell, `sort <<'X' | sh`, splitCommand already reads as that shell's script.)

const STDIN_SHELLS = set('sh bash zsh dash ksh ash');

// ── a script handed to a shell on another host, in a container or as another user ──────────────

/**
 * exec -i, -it, kubectl's --stdin — and the same given a value Go reads as true (`--interactive=1`, `-i=True`): the
 * command inside is given this one's stdin. A false value (=0, =f, =false) gives it none.
 */
function interactive(w) {
  const m = /^(--interactive|--stdin|-[A-Za-z]+)(?:=(.*))?$/s.exec(w);
  if (!m) return false;
  const given = m[2] === undefined || !/^(?:0|f|F|false|FALSE|False)$/.test(m[2]);
  return m[1][1] === '-' ? given : m[1].includes('i') && (m[1].endsWith('i') ? given : true);
}
/** A command line that is one shell reading its script from stdin: `bash`, `sh -s`, `sudo bash`, `sudo -s`. */
const bareShell = (line) => { const segs = splitCommand(line); return segs.length === 1 && STDIN_SHELLS.has(segs[0].argv[0]) && readsStdin(segs[0].argv); };
/**
 * Does a carrier hand what reaches its stdin to a shell on the other side, as that shell's script? ssh and wsl with no
 * command or a bare shell for one, `docker exec -i`, `podman exec -i` (or `container exec -i`) and `kubectl exec -i … --`
 * with a bare shell, `docker run -i` with one or with no command (the image's own may be a shell), `docker compose exec`
 * (stdin is always attached there) with one, su with no -c. `lines`: the command lines it carries (carried()).
 */
function runsScript(argv, lines) {
  const name = argv[0];
  const line = lines[0] ?? '';
  if (name === 'su') return line === '';
  if (name === 'ssh' || name === 'wsl') return line === '' || bareShell(line);
  if (name === 'docker-compose') return bareShell(line);
  if (name !== 'docker' && name !== 'podman' && name !== 'kubectl') return false;
  const { sub, rest } = subcommand(argv);
  if (sub === 'compose') return bareShell(line);
  const run = name === 'kubectl' ? null : runs(sub, rest);
  if (run) {
    const { at, entry } = images(run);
    const bare = at.some((image) => image === run.length - 1) && entry === undefined;   // no command: the image's own runs
    return at.length > 0 && run.slice(0, at[0]).some(interactive) && (bare || lines.some(bareShell));
  }
  const inside = name === 'kubectl' ? (sub === 'exec' ? rest : null) : execs(sub, rest);
  if (!inside) return false;
  const own = inside.slice(0, name === 'kubectl' ? Math.max(inside.indexOf('--'), 0) : past(inside, 0, INSIDE_TAKES, INSIDE_VALUED));
  return own.some(interactive) && bareShell(line);
}

/**
 * The first built-in rule a command line breaks, or null. `ps`: it is PowerShell · `off`: the rule ids
 * switched off · `hops`: how many carriers it has come through.
 */
function shellVerdict(command, ps, off, hops) {
  // The command whose output is piped into the next one, and the recursive listing further up that pipeline —
  // kept twice: for the commands of the line, and for those inside an argument.
  const feeder = [null, null];
  const listing = [null, null];
  const source = [-1, -1];                                                  // … and where what is piped on ends: a command, or the last command of a group
  const segs = splitCommand(command, { shell: ps ? 'powershell' : 'posix' });
  for (let n = 0; n < segs.length; n += 1) {
    const seg = segs[n];
    const k = seg.sub ? 1 : 0;
    const from = feeder[k];
    const piped = source[k];
    // A script block's commands are read before the command they are handed to: the pipeline that feeds that command is still the open one.
    const roots = from ? listing[k] : k === 1 && feeder[0] ? listing[0] : null;
    feeder[k] = seg.sep === '|' ? seg : null;
    listing[k] = feeder[k] ? listed(seg, ps) ?? roots : null;
    source[k] = seg.sep === '|' || seg.group ? n : -1;
    const known = ruleName(seg.argv[0]);
    if (GATED_TOOLS.has(known)) {
      const c = parse(seg, feeders(segs, piped), roots);
      for (const rule of SHELL_RULES) if (rule.tools.has(known) && !off.has(rule.id) && rule.test(c)) return { id: rule.id, why: rule.why, segment: seg.raw };
    }
    if (hops >= MAX_CARRIES || !(STDIN_SHELLS.has(known) || CARRIERS.has(known))) continue;
    // What a single command pipes in: what echo, printf or a PowerShell string prints — and, to a carrier, the heredoc that command reads.
    const single = piped >= 0 && !segs[piped].group ? segs[piped] : null;
    const fed = single ? printed(single) : [];
    if (STDIN_SHELLS.has(known) && readsStdin(seg.argv)) {
      for (const line of new Set([seg.stdin, ...fed])) {
        const inner = line ? shellVerdict(line, false, off, hops + 1) : null;
        if (inner) return inner;                                            // as for `sh -c`: the command inside is what matched
      }
    }
    if (CARRIERS.has(known)) {
      const lines = carried(seg.argv, braced(seg));
      for (const line of lines) {
        const inner = line ? shellVerdict(line, false, off, hops + 1) : null;
        if (inner) return { id: inner.id, why: inner.why, segment: seg.raw };   // the human is shown the carrier with what it carries
      }
      // A heredoc, here-string or literal it hands to a shell over there is that shell's script, read like the script of `sh -c`.
      if (!runsScript(seg.argv, lines)) continue;
      for (const script of new Set([seg.stdin, ...fed, single?.stdin ?? ''])) {
        const inner = script ? shellVerdict(script, false, off, hops + 1) : null;
        if (inner) return inner;
      }
    }
  }
  return null;
}

/** An MCP tool is judged by what it is called: `mcp__github__delete_repository` → delete, repository. */
const MCP_RULE = { id: 'mcp-destructive', why: 'The name of this tool says it deletes, merges, publishes or deploys something.',
  test: (tool) => tool.slice(tool.lastIndexOf('__') + 2).split(/[_\-.\s]+|(?<=[a-z0-9])(?=[A-Z])/).some((w) => MCP_VERBS.has(w.toLowerCase())) };

export const GATE_RULE_IDS = [...new Set(SHELL_RULES.map((r) => r.id)), MCP_RULE.id];

/**
 * Total over anything a policy file or a hook payload can hold: malformed parts are ignored, never thrown on.
 * @param {string} tool tool name (e.g. "Bash")
 * @param {object} input tool input
 * @param {{disable?:string[], extraRules?:{id:string, tool:string, pattern:string, flags?:string, why?:string}[]}} [cfg]
 * @returns {{id:string, why:string, segment:string}|null} the first rule that matches, with the exact text that matched
 */
export function gateCheck(tool, input, cfg) {
  const name = typeof tool === 'string' ? tool : '';
  const policy = cfg !== null && typeof cfg === 'object' ? cfg : {};
  const off = new Set(Array.isArray(policy.disable) ? policy.disable : typeof policy.disable === 'string' ? [policy.disable] : []);
  const shell = name === 'Bash' || name === 'PowerShell';
  const command = shell && typeof input?.command === 'string' ? input.command : '';
  if (shell) {
    const ps = name === 'PowerShell';
    const verdict = shellVerdict(command, ps, off, 0);
    if (verdict) return verdict;
  } else if (name.startsWith('mcp__') && !off.has(MCP_RULE.id) && MCP_RULE.test(name)) return { id: MCP_RULE.id, why: MCP_RULE.why, segment: name };
  for (const rule of Array.isArray(policy.extraRules) ? policy.extraRules : []) {
    try {
      if (rule === null || typeof rule !== 'object' || typeof rule.tool !== 'string' || typeof rule.pattern !== 'string' || off.has(rule.id)) continue;
      if (!new RegExp(`^(?:${rule.tool})$`).test(name)) continue;
      const text = shell ? command : JSON.stringify(input ?? {});
      if (new RegExp(rule.pattern, typeof rule.flags === 'string' ? rule.flags : '').test(text)) return { id: String(rule.id ?? ''), why: typeof rule.why === 'string' ? rule.why : '', segment: text.slice(0, 2000) };
    } catch { /* a malformed user rule is ignored rather than breaking every tool call */ }
  }
  return null;
}
