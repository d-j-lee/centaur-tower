// The approval gate's rule book: which tool calls are hard to undo and deserve a human look first.
// A list of known-dangerous spellings, not a sandbox — anything not listed passes.
// Rules read a command's real words (argv), never its text: `git push "--force"` is a force push,
// `git commit -m "git push --force"` is not.
import { isGatedTool } from './hooktools.js';
import { splitCommand, splitReadings, subcommand, letters, flag, operands, readsStdin, printed, bodies, braced, quotedWords, readAs, stepped, holds, substituted, cutFrom, CMD_REMOVERS, switchValue } from './shell.js';

const set = (names) => new Set(names.split(' '));
const NONE = new Set();
const NO_TEXTS = Object.freeze([]);
const REBUILDABLE = set('node_modules dist build out target coverage .cache .next .nuxt .turbo .parcel-cache __pycache__ .pytest_cache .mypy_cache .ruff_cache .venv venv tmp .tmp');
const DB_CLIENTS = set('psql mysql mariadb sqlite3 sqlcmd osql invoke-sqlcmd mongosh mongo redis-cli bq clickhouse-client duckdb');
const DB_CARRIERS = set('docker podman docker-compose kubectl ssh su');   // they run a command somewhere else: in a container, on another host, as another user
const DELETERS = set('rm remove-item ri del erase rd rmdir');            // rm, and Remove-Item with its PowerShell and cmd spellings
const LISTERS = set('get-childitem gci');
const POWERSHELLS = set('powershell pwsh');
const MCP_VERBS = set('delete remove destroy drop merge force publish deploy purge truncate wipe');

/**
 * The tool, its subcommand and the words after it — whatever options came before the subcommand —
 * with what reaches the command from outside its own words: stdin (a heredoc, a here-string), piped
 * (the text of what is piped into it), feeding (the commands that pipe it), listing (the roots of a
 * recursive PowerShell listing further up its pipeline, or null), expanded (the argv words whose braces
 * the shell expands), quoted (the argv words with a quoted or escaped part), dialect (how the reader read it: readAs()), memo
 * (what was read so far for this line, see wipes()) — and through (the lists of commands whose output reaches it through a
 * process substitution that stands where a pipe would), fed (what each of them hands on, as text), startsPs (whether cmd starts
 * a PowerShell in this reading of the line, see runsCmdlet()).
 */
function parse(seg, feeding, listing, memo, through = NO_TEXTS, startsPs = false) {
  let piped = '';
  for (const s of feeding) piped += `${s.raw}\n${s.stdin}\n`;
  return { ...subcommand(seg.argv), seg, argv: seg.argv, raw: seg.raw, stdin: seg.stdin, piped, feeding, through, fed: through.length ? through.map(passed) : NO_TEXTS,
    listing, expanded: braced(seg), quoted: quotedWords(seg), dialect: readAs(seg), memo, startsPs };
}
const PASSED = new WeakMap();
/** What a list of commands hands on, as text: once for each list, however many commands it reaches (`a > >(b) > >(c)`). */
const passed = (list) => {
  let text = PASSED.get(list);
  if (text === undefined) { text = ''; for (const s of list) text += `${s.raw}\n${s.stdin}\n`; PASSED.set(list, text); }
  return text;
};

const LOOP_STARTS = /^(?:for|while|until|select)\b/;
const PIPED_MAX = 32;                                                      // how many commands of a piped group or loop are read
/**
 * What the segment at `at` pipes on: that command — or, when it ends a `( … )`, a `{ … }` or a loop, the
 * commands inside it, the last 32 at most. A heredoc a command reads is part of what it pipes on, and so is the
 * definition or statement it was cut from (cutFrom()).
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
  const out = segs.slice(Math.max(first, at - PIPED_MAX + 1, 0), at + 1);
  const cut = cutFrom(last);                                                // `f(){ …; } echo … | psql`: as if both were one command
  return cut ? [cut, ...out] : out;
}

/** `--dry-run`, `--dry-run=client`: the tool only reports what it would do. */
const dryRun = (rest) => rest.some((w) => w === '--dry-run' || (w.startsWith('--dry-run=') && !/=(none|false|0)$/i.test(w)));
const pushes = (c) => c.name === 'git' && c.sub === 'push' && !dryRun(c.rest) && !letters(c.rest).includes('n');   // git push -n is a dry run

// The temp directories the evidence reader knows (text.js), and /private/var/tmp: POSIX ones as written, Windows ones in any case.
const TEMP_ROOT = /^\/(?:(?:private\/)?(?:var\/)?tmp|dev\/shm|(?:private\/)?var\/folders\/[^/]+\/[^/]+\/T)(?=\/|$)/;
const WINDOWS_TEMP_ROOT = /^[^/]*\/(?:[^/]+\/)*?AppData\/Local\/Temp(?=\/|$)|^[a-z]:\/Windows\/Temp(?=\/|$)/i;

// A step that may read as `..` once Windows trims its trailing dots and spaces. answer.js's TRIMMED keeps every step that ends
// in one out of its plain form; a name that only ends in one (`x. `) trims to a name, and is read as one here.
const TRIMMED = /^[. ]+$/;
/**
 * A delete target is harmless only when it names something a build can make again: after resolving
 * `.` and `..`, a path whose first component is a known rebuildable directory, or one under a temp
 * directory written out — and with no other step of dots and spaces only (TRIMMED). A variable — a
 * temp directory's too: `$TMPDIR`, `${TMPDIR:-/tmp}`, `$env:TEMP` — never is: the shell that runs the
 * line may give it a value nobody here can see (a SessionStart hook's CLAUDE_ENV_FILE, `printf -v`, a
 * nameref, IFS). Home, globs for "everything" and absolute paths elsewhere never are.
 */
function harmless(path) {
  if (/[$`~]|%[^%]+%/.test(path)) return false;                            // expands to something this reader cannot see
  const p = path.replace(/\\/g, '/');
  const drive = /^[A-Za-z]:\//.test(p) ? p.slice(0, 2) : '';
  const rooted = drive !== '' || p.startsWith('/');
  const parts = [];
  for (const part of p.slice(drive.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..' && TRIMMED.test(part)) return false;                  // `.. `, `...`: Windows trims a step's trailing dots and spaces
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
/**
 * A PowerShell parameter written with a colon, as the rules read it: [the word they read, how many argv words it takes]. A switch
 * given a value PowerShell reads as true (switchValue(): `-Recurse:$true`, `-Recurse:1`, `-r:0x1`) is the switch itself; given a false
 * one (`:$false`, `:0`) it is not given (null). A value that cannot be known here — a variable, an expression, a literal PowerShell
 * does not take, or the next word after a bare `-Name:`, which it takes — may be either, and is read as the one that asks: -WhatIf
 * is not given, any other switch is. A parameter that takes a value (`-ErrorAction:Stop`) keeps it on its word; written
 * `-ErrorAction: Stop`, it is `-ErrorAction` and the caller takes the next word as its value.
 */
function switchOf(argv, i) {
  const m = /^(-\w+):(.*)$/s.exec(argv[i]);
  if (m === null) return [argv[i], 1];
  const [, name, value] = m;
  const spaced = value === '' && i + 1 < argv.length;
  if (PS_VALUED.test(name)) return [spaced ? name : argv[i], 1];
  const on = spaced ? null : switchValue(value);
  return [on === false || (on === null && /^-whatif$/i.test(name)) ? null : name, spaced ? 2 : 1];
}
/**
 * Does a cmdlet's call only show something: its dry run, read as recursiveDelete() reads Remove-Item's (a bare -WhatIf, or one given
 * a value PowerShell reads as true), or its help (-?)? Quoted, either is a value.
 */
function onlyShows({ argv, quoted }) {
  for (let i = 1; i < argv.length && argv[i] !== '--'; i += 1) {
    const bare = !quoted.has(i);
    const [w, took] = switchOf(argv, i);
    i += took - 1;                                                          // w: null for a -WhatIf that is, or may be, off
    if (bare && /^-(?:whatif|\?)$/i.test(w)) return true;
    if (PS_VALUED.test(w)) i += 1;
  }
  return false;
}
/**
 * Does a cmdlet the rules ask about by its name alone run here, and not only show its dry run or its help? A quoted name is a string
 * where nothing runs it: alone (`'Clear-Disk' | Get-Help`), in a list, as a switch's clause or a table's key. The reader leaves out
 * the `&` that runs one, so what tells is what stands around the name: parameters behind it (`& 'Clear-Disk' -Number 1`), or a pipe
 * into it, which feeds no string. cmd runs no cmdlet, so in its reading of a line (`rg "Clear-Disk|Format-Volume"`, whose | starts a
 * command there) the name is text — unless cmd starts a PowerShell in that reading of the line (startsPs): it may be handed the name in
 * a spelling only cmd's reading takes apart (`pwsh -c ^"Clear-Disk 1^"`). Whether that is where the name goes is not told apart, so
 * `rg "x|pwsh|Clear-Disk"` asks.
 */
const runsCmdlet = (c) => (c.dialect !== 'cmd' || c.startsPs) && !(c.quoted.has(0) && !c.feeding.length && /^[,{=]/.test(c.argv[1] ?? ',')) && !onlyShows(c);
// cmd's removers take their switches alone or glued together (`/s/q`), each `/` doubled as Git Bash has it written (`//s`):
// RD and RMDIR take /S and /Q; DEL and ERASE take /P, /F, /S, /Q and /A with the attributes it selects (`/a:h`, `/a-r`, `/ahs`).
const RD_SWITCHES = /^(?:\/\/?[sq?])+$/i;
const DEL_SWITCHES = /^(?:\/\/?(?:a(?::?-?[rshailo](?:-?[rshailo])*)?|[pfsq?]))+$/i;
/**
 * A word of cmd's RD, RMDIR, DEL or ERASE that holds switches: {path, switches}, or null. cmd starts a switch at any `/`, so
 * `src/s/q` is the path src with /s and /q — when all that follows the word's first `/` is switches that remover takes; a word
 * with any other step after a `/` (`build/logs/a.txt`, `/app/s` for RD) is a path.
 */
function cmdSwitches(name, w) {
  const at = w.indexOf('/');
  if (at < 0 || !(name === 'rd' || name === 'rmdir' ? RD_SWITCHES : DEL_SWITCHES).test(w.slice(at))) return null;
  return { path: w.slice(0, at), switches: w.slice(at) };
}

/**
 * `expanded`: the argv words whose braces the shell expands (`node_modules/{,../src}` is node_modules/ and src):
 * a target written so is never harmless, whatever its first word says. `quoted`: the argv words with a quoted or escaped part —
 * PowerShell binds no parameter from one, so only a bare -WhatIf is the dry run. `dialect`: PowerShell's del, erase, rd and rmdir
 * are Remove-Item, whose `/s` is a path: cmd's switches (and its `/` within a word) are read only in a line cmd runs, and in bash.
 * In the POSIX reading of a line cmd runs ('beside') they are read as 0.5.0 read them: a lone `/X` is a switch and `/s` makes the
 * remover recursive, any other word is a target — so that the gate on a cmd line asks wherever 0.5.0 asked (`rd /s /q
 * node_modules^& src` is the target node_modules^ there), and asks wrongly where it did (`node_modules\.cache` is node_modules.cache).
 */
function recursiveDelete({ name, argv, listing, expanded, quoted, dialect }) {
  if (name === 'find') return findDeletes(argv, expanded);
  if (name !== 'rimraf' && !DELETERS.has(name)) return false;
  let recursive = name === 'rimraf';
  let literal = false;
  let spread = false;                                                       // a target is a brace expansion
  let cut = null;
  const targets = [];
  for (let i = 1; i < argv.length; i += 1) {
    let w = argv[i];
    const bare = !quoted.has(i);
    if (!literal) { let took; [w, took] = switchOf(argv, i); i += took - 1; }
    if (w === null) continue;
    if (literal) { targets.push(w); spread ||= expanded.has(i); }
    else if (w === '--') literal = true;
    else if (CMD_REMOVERS.has(name) && dialect === 'beside' && /^\/[A-Za-z?]$/.test(w)) recursive ||= w === '/s' || w === '/S';
    else if (CMD_REMOVERS.has(name) && dialect !== 'powershell' && dialect !== 'beside' && (cut = cmdSwitches(name, w)) !== null) {
      recursive ||= cut.switches.split(/\/+/).some((s) => s === 's' || s === 'S');
      if (cut.path !== '') { targets.push(cut.path); spread ||= expanded.has(i); }
    } else if (/^-./.test(w)) {
      if (bare && /^-whatif$/i.test(w)) return false;                       // PowerShell's dry run — a bare word, not a value '-WhatIf'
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
    const [w, took] = switchOf(argv, i);
    i += took - 1;
    if (w === null) continue;
    if (!/^-./.test(w)) roots.push(...w.split(',').filter(Boolean));
    else if (RECURSE.test(w) || /^-depth(?::|$)/i.test(w)) { recursive = true; if (/^-depth$/i.test(w)) i += 1; }   // -Depth 2, -Depth:2
    else if (PS_VALUED.test(w)) i += 1;
  }
  return recursive ? roots : null;
}

/**
 * rsync --delete removes whatever the source does not have; `-n` only reports. A rebuildable destination can be made again.
 * robocopy's /MIR (/E with /PURGE) and /PURGE do the same, spelled with a dash too; /L only lists (mirrors()).
 */
function syncDeletes({ name, argv, expanded }) {
  if (name !== 'rsync' || !argv.some((w) => /^--del(?:ete[\w-]*)?$/.test(w)) || dryRun(argv) || letters(argv).includes('n')) return false;
  let at = argv.length - 1;                                                 // the destination: the last word that is no option
  while (at > 0 && /^-./.test(argv[at])) at -= 1;
  return at < 1 || expanded.has(at) || !harmless(argv[at]);
}

// robocopy's switches: `/X` (`//X`, as Git Bash has it written) or `-X`, any case, with `:value`, `+:value` or `-:value`
// (`/R:3`, `/A+:R`). robocopy reads `-MIR` as `/MIR`, and in Git Bash it is the spelling that runs (a bare `/MIR` becomes a path).
const ROBO_SWITCH = /^(?:\/\/?|-)([a-z0-9]+)(?:[+-]?:.*)?$/is;
const ROBO_LISTS = set('xf xd if');                                         // they take the words after them, up to the next switch
/**
 * robocopy <source> <destination> [<file>…] [/switches]: the destination is the second word that is no switch and no value of
 * one. Not named, or not rebuildable, a mirror that deletes asks.
 */
function mirrors({ name, argv, expanded }) {
  if (name !== 'robocopy') return false;
  const named = [];
  let deletes = false;
  let lists = false;
  let taking = false;
  for (let i = 1; i < argv.length; i += 1) {
    const m = ROBO_SWITCH.exec(argv[i]);
    if (m === null) { if (!taking) named.push(i); continue; }
    const s = m[1].toLowerCase();
    taking = ROBO_LISTS.has(s);
    deletes ||= s === 'mir' || s === 'purge';
    lists ||= s === 'l';
  }
  if (!deletes || lists) return false;
  const at = named[1];
  return at === undefined || expanded.has(at) || !harmless(argv[at]);
}

/** What an aws call does: the first plain word after the service, whatever options stand between them (`aws ec2 --region r terminate-instances`). */
const awsAction = ({ rest, valued }) => operands(rest, valued)[0] ?? '';

/** Cloud storage: a recursive remove, a bucket removal, or a sync that deletes — not the removal of one object. */
function storageDeletes({ name, sub, rest, valued }) {
  if (name === 'aws') { const action = awsAction({ rest, valued }); return sub === 's3' && !flag(rest, '--dryrun') && (action === 'rb' || (action === 'rm' && flag(rest, '--recursive')) || (action === 'sync' && flag(rest, '--delete'))); }
  if (name === 'gsutil') return sub === 'rb' || (sub === 'rm' && /[rR]/.test(letters(rest))) || (sub === 'rsync' && letters(rest).includes('d') && !letters(rest).includes('n'));
  return name === 'gcloud' && sub === 'storage' && rest[0] === 'rm' && (/[rR]/.test(letters(rest)) || flag(rest, '--recursive'));
}

/** PowerShell's cmdlets that erase a disk and a volume; Windows' Storage module lists Initialize-Volume as an alias. */
const DISK_CMDLETS = set('clear-disk format-volume initialize-volume');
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

/** Is there, in this text, read the way one of the clients reads it, a DELETE that takes every row? */
function deletesAll(sql) {
  if (!/delete/i.test(sql)) return false;
  for (const d of DIALECTS) for (const statement of sqlCode(sql, d).split(';')) if (unscoped(statement)) return true;
  return false;
}

const SQL_KEYS = /delete|drop|truncate|flush/i;                             // a text that may hold what drop-data reads …
const VALUE_KEYS = ['delete', 'drop', 'truncate', 'flushall', 'flushdb', 'dropdatabase'];   // … and the keywords that may begin a value
const SHORT = 64;                                                          // a text this short is read on the spot, a longer one once for the line
/**
 * DROP, TRUNCATE, FLUSHALL… anywhere in a text, or a DELETE that one of the readings leaves without its WHERE. `memo`: what
 * was read for the line — texts: what each longer text was found to hold, so that one handed to several commands
 * (`a > >(psql) > >(psql)`) is read once; own, held, lists: the same of commands and of lists of them (see heldWipe()).
 */
function wipes(text, memo) {
  if (!text) return false;
  if (text.length <= SHORT) return SQL_KEYS.test(text) && (DESTRUCTIVE_SQL.test(text) || deletesAll(text));
  let found = memo.texts.get(text);
  if (found === undefined) { found = SQL_KEYS.test(text) && (DESTRUCTIVE_SQL.test(text) || deletesAll(text)); memo.texts.set(text, found); }
  return found;
}

const isAlnum = (code) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
/**
 * A command's own pieces of text: each of its words — and a value written onto its option without the option (`-c"DELETE …"`,
 * `-1cTRUNCATE …`, `--command=…`, sqlcmd's `/Q"…"`) —, all of them as one line (`bq query DELETE FROM t` joins them), the
 * words stepped over before it (`Q="DELETE …" psql`), what it reads from a file it is given with `<` (`< <(echo …)`), each
 * heredoc or here-string it is handed, and what echo or a PowerShell string prints — those of them that hold a word
 * drop-data reads.
 */
function pieces(seg) {
  const out = [];
  const { argv } = seg;
  for (let i = 0; i < argv.length; i += 1) piece(out, argv[i]);           // the first too: a command cut off behind a function's body may begin with `-c…`
  if (out.length) { const line = argv.slice(1).join(' '); if (SQL_KEYS.test(line)) out.push(line); }   // no word holds a keyword: nor does their line
  for (const w of stepped(seg)) piece(out, w);
  for (const r of seg.redirects) if (r.op === '<' && SQL_KEYS.test(r.target)) out.push(r.target);
  for (const text of bodies(seg)) if (SQL_KEYS.test(text)) out.push(text);
  for (const text of printed(seg)) if (SQL_KEYS.test(text)) out.push(text);
  return out;
}
/** A word among the pieces, if it holds a keyword — and the value written onto its option, read without the option. */
function piece(out, w) {
  if (!SQL_KEYS.test(w)) return;
  out.push(w);
  const eq = w.startsWith('--') ? w.indexOf('=') : -1;
  if (eq > 0) { out.push(w.slice(eq + 1)); return; }
  if (w[0] !== '-' && w[0] !== '/') return;
  // `-tAcDELETE …`, `-qX1c…`, `-abeEnqtAXxc…`: which of the letters and digits the word begins with takes the value is the
  // client's to say. A keyword that runs on from them is read where it ends them — the only place a value it begins can start.
  let m = 1;
  while (m < w.length && isAlnum(w.charCodeAt(m))) m += 1;
  const run = w.slice(0, m).toLowerCase();
  for (const key of VALUE_KEYS) if (m - key.length >= 2 && run.endsWith(key)) out.push(w.slice(m - key.length));
  if (m >= 2 && m < w.length) out.push(w.slice(m));                        // `-c'/* x */DELETE …'`: a value that begins with no letter
}
/**
 * Does a client run a text that wipes data? The texts are each judged on their own: its whole command as written, all it is
 * handed on stdin and all that pipes into it (`{ X="DELETE …"; echo "$X"; } | psql`) — and the pieces of it, of each
 * command that pipes into it, and of each command read out of any of their words (`cat < <(echo "…")`, `"$(printf '…')"`).
 * For a carrier, also the words of a client command line among its words (`docker run … sh -c "psql -c '…'"`).
 */
function runsWipe(c) {
  const { memo } = c;
  if (wipes(c.raw, memo) || wipes(c.stdin, memo) || wipes(c.piped, memo) || c.fed.some((text) => wipes(text, memo)) || heldWipe(c.seg, memo)) return true;
  for (const s of c.feeding) if (heldWipe(s, memo)) return true;
  for (const list of c.through) {                                         // `a > >(b) > >(c)`: one list may reach many commands
    let found = memo.lists.get(list);
    if (found === undefined) { found = list.some((s) => heldWipe(s, memo)); memo.lists.set(list, found); }
    if (found) return true;
  }
  if (!DB_CLIENTS.has(c.name)) {
    for (let i = 1; i < c.argv.length; i += 1) {
      if (!carriesClient(['', c.argv[i]])) continue;
      for (const inner of splitCommand(c.argv[i])) {                     // read once, here: nothing else holds these
        if (!DB_CLIENTS.has(inner.argv[0])) continue;
        for (const text of pieces(inner)) if (wipes(text, memo)) return true;
      }
    }
  }
  return false;
}
/** Do a command's own pieces wipe data? */
function ownWipe(seg, memo) {
  for (const text of pieces(seg)) if (wipes(text, memo)) return true;
  return false;
}
/**
 * … or those of a command read out of its words? What a command holds is read once in a gate check (memo.own, memo.held),
 * however many hold it — `psql -c "$(psql -c "$(…)")"`. A command that holds nothing is a client, or pipes into one, once.
 */
function heldWipe(seg, memo) {
  const held = holds(seg);
  if (!held.length) return ownWipe(seg, memo);
  let found = memo.held.get(seg);
  if (found === undefined) {
    found = ownWipe(seg, memo);
    for (let k = 0; k < held.length && !found; k += 1) {
      let own = memo.own.get(held[k]);
      if (own === undefined) { own = ownWipe(held[k], memo); memo.own.set(held[k], own); }
      found = own;
    }
    memo.held.set(seg, found);
  }
  return found;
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

// ── a session typing into a terminal (D42) ──────────────────────────────────────────────────────
// Keys put into a terminal can answer Claude Code's permission prompt, the cockpit's approval overlay or another
// session's prompt on the human's behalf. Each tool is read as it reads its own words: its options, then its command.

const SCREEN_TYPES = set('stuff paste process');                          // screen -X commands that put text into a window's input
const SCREEN_VALUED = set('-S -p -c -e -h -s -t -T');
const XDOTOOL_TYPES = set('type key keydown keyup');
const YDOTOOL_TYPES = set('type key');
const KITTY_TYPES = set('send-text send-key');
const KITTY_VALUED = set('--to --password --password-file --password-env --use-password');
const WEZTERM_VALUED = set('--config-file --config --class');
const ZELLIJ_VALUED = set('-s --session -c --config --config-dir -l --layout --data-dir --max-panes');
const ZELLIJ_TYPES = set('write write-chars');
const TMUX_VALUED = 'cfLST';                                               // tmux's own options that take a value: -c -f -L -S -T
const TMUX_NESTING = 2;                                                    // a command line inside a tmux command inside another, and no further
const NIRCMD_TYPES = /^sendkey(?:press)?$/i;                               // NirCmd (Windows): sendkey, sendkeypress
const TERMINAL_TOOLS = set('tmux screen xdotool ydotool wtype kitty kitten wezterm zellij nircmd sendkeys');
const TERMINAL_WHY = "Typing into a terminal can answer a permission prompt or an approval on the user's behalf.";

/**
 * A tmux command as tmux 3.4 finds one (measured): its exact name, its alias, or a prefix of the name at least `least` long
 * (tmux runs a prefix no other command shares; a shorter `least` than tmux's only asks about a prefix tmux would refuse).
 * Names are case-sensitive.
 */
const tmuxCommand = (name, alias, least) => (w) => w === alias || (w.length >= least && name.startsWith(w));
/**
 * The tmux commands that type: send-keys (send, `send-k`; `send-` is ambiguous and runs nothing), send-prefix (`send-p`: the
 * prefix key, which the session itself may set to Enter or y) and paste-buffer (pasteb, `pa`).
 */
const tmuxTypes = (w) => w === 'send' || w === 'pasteb' || (w.length >= 6 && ('send-keys'.startsWith(w) || 'send-prefix'.startsWith(w))) || (w.length >= 2 && 'paste-buffer'.startsWith(w));
const tmuxSendKeys = (w) => w === 'send' || (w.length >= 6 && 'send-keys'.startsWith(w));
const tmuxIf = tmuxCommand('if-shell', 'if', 1);                           // runs the tmux commands it is given
const tmuxRun = tmuxCommand('run-shell', 'run', 2);                        // a shell command — with -C, tmux commands
const tmuxPipe = tmuxCommand('pipe-pane', 'pipep', 2);                     // runs a shell command; with -I, what it prints is typed into the pane
const tmuxSource = tmuxCommand('source-file', 'source', 2);                // reads tmux commands from a file: `-` and /dev/stdin are stdin
const tmuxBind = tmuxCommand('bind-key', 'bind', 2);                       // a key the human presses runs the command, in whatever table it is bound
const tmuxSwitch = tmuxCommand('switch-client', 'switchc', 3);             // -T: the human's next key is read in that table
const tmuxHook = tmuxCommand('set-hook', null, 5);                         // an event runs the command
// set-option and set-window-option: a hook is an option too, command-alias names a command that may type, some options
// hold a shell command (default-command, lock-command, a user option a #() job reads), and key-table names the table every
// key the human presses is read in. tmux takes a prefix of an option's name that no other shares (`set -g k evil`).
const TMUX_SETS = [tmuxCommand('set-option', 'set', 5), tmuxCommand('set-window-option', 'setw', 5)];
const KEY_TABLE = (option) => option.length > 0 && 'key-table'.startsWith(option);
// A prompt, a menu or a chooser the human answers runs its command or template with the key they press (measured: confirm-before
// -c d with their d, display-panes with a pane number, choose-tree, choose-client and choose-buffer with Enter). These are all
// the tmux 3.4 commands that take one (customize-mode's manual lists a template it refuses; find-window takes none).
const tmuxChooseBuffer = tmuxCommand('choose-buffer', null, 8);            // with no template, its default pastes the buffer the human picks
const TMUX_ASKS = [tmuxCommand('confirm-before', 'confirm', 2), tmuxCommand('command-prompt', null, 2), tmuxCommand('display-menu', 'menu', 9),
  tmuxCommand('display-panes', 'displayp', 10), tmuxCommand('choose-tree', null, 8), tmuxCommand('choose-client', null, 8), tmuxChooseBuffer];
// tmux commands whose words hold a shell command it runs (measured with run-shell, new-window and pipe-pane, -o and no -I too: it
// types when it holds a send-keys); detach-client -E runs one in the client's place (tmux's manual)
const TMUX_SHELLED = [tmuxRun, tmuxCommand('new-session', 'new', 5), tmuxCommand('new-window', 'neww', 5), tmuxCommand('split-window', 'splitw', 2),
  tmuxCommand('respawn-pane', 'respawnp', 9), tmuxCommand('respawn-window', 'respawnw', 9), tmuxCommand('display-popup', 'popup', 9), tmuxPipe,
  tmuxCommand('detach-client', 'detach', 3)];
// the tmux commands that hand tmux or a shell more commands to run (what tmuxCommandTypes() reads one level deeper)
const TMUX_HANDS_ON = [tmuxIf, tmuxRun, tmuxSource, tmuxHook, tmuxBind, ...TMUX_ASKS, ...TMUX_SHELLED, ...TMUX_SETS];
// what source-file reads from the line: stdin, or another descriptor a here-string or heredoc fills (`/dev/fd/3 3<<< …`)
const STDIN_PATH = /^(?:-|\/dev\/stdin|\/dev\/fd\/\d+|\/proc\/(?:self|\d+)\/fd\/\d+)$/;
/** What the commands of a process substitution written as a word (`<(echo …)`) print: echo's, printf's, a heredoc's. */
const SUBSTITUTED = /^<\((.*)\)$/s;
const substitutedText = (w) => { const m = SUBSTITUTED.exec(w); return m ? splitCommand(m[1]).flatMap((seg) => [...printed(seg), seg.stdin]) : NO_TEXTS; };

/**
 * Where tmux's own options end in its argv (getopt: a value is the rest of the word or the next word), whether -C (control
 * mode) is among them, and the shell command of -c (tmux runs it as `sh -c` does), or null.
 */
function tmuxOptions(words) {
  let i = 1;
  let control = false;
  let shell = null;
  for (; i < words.length; i += 1) {
    const w = words[i];
    if (w === '--') return { at: i + 1, control, shell };
    if (!/^-./.test(w)) break;
    for (let k = 1; k < w.length; k += 1) {
      if (w[k] === 'C') control = true;
      if (TMUX_VALUED.includes(w[k])) {
        if (w[k] === 'c') shell = k < w.length - 1 ? w.slice(k + 1) : words[i + 1] ?? '';
        if (k === w.length - 1) i += 1;
        break;
      }
    }
  }
  return { at: i, control, shell };
}

/** A tmux command's own options (getopt, before its first operand): the letters given, the values of those in `valued`, and where the operands begin. */
function tmuxFlags(cmd, valued) {
  const letters = new Set();
  const values = new Map();
  let i = 1;
  for (; i < cmd.length; i += 1) {
    const w = cmd[i];
    if (w === '--') { i += 1; break; }
    if (!/^-./.test(w)) break;
    for (let k = 1; k < w.length; k += 1) {
      letters.add(w[k]);
      if (valued.includes(w[k])) { values.set(w[k], k < w.length - 1 ? w.slice(k + 1) : cmd[i + 1] ?? ''); if (k === w.length - 1) i += 1; break; }
    }
  }
  return { letters, values, at: i };
}

/**
 * Does a list of tmux commands type into a pane? `words` from `from` on are commands split by a `;` word or a word ending
 * in an unescaped `;` (measured: `ls ; send-keys …` and `list-sessions; send-keys …` both type). `inputs()`: the texts
 * that reach tmux's stdin (a heredoc, what echo pipes in), for source-file - and the commands that run now.
 */
function tmuxLine(words, from, depth, memo, inputs = () => NO_TEXTS) {
  let cmd = [];
  for (let i = from; i < words.length; i += 1) {
    let w = words[i];
    const ends = w.endsWith(';') && !w.endsWith('\\;');
    if (ends) w = w.slice(0, -1);
    if (w || cmd.length) cmd.push(w);
    if (ends && cmd.length) { if (tmuxCommandTypes(cmd, depth, memo, inputs)) return true; cmd = []; }
  }
  return cmd.length > 0 && tmuxCommandTypes(cmd, depth, memo, inputs);
}

/**
 * Does one tmux command type into a pane (all measured with tmux 3.4)? send-keys (not -X), send-prefix, paste-buffer;
 * pipe-pane -I; switch-client -T into any table, and key-table set to any table but root; choose-buffer with no template;
 * the tmux commands an if-shell, a run-shell -C, a binding in any table, a hook, an option (a hook is one; command-alias
 * names a command), a prompt, menu or chooser the human answers, or source-file reading stdin is given; the shell commands
 * that run-shell, new-window and the like are handed, that a send-keys -X pipe command runs, an option that holds one, an
 * if-shell's condition and a #() job in a format.
 */
function tmuxCommandTypes(cmd, depth, memo, inputs) {
  const name = cmd[0];
  const words = () => cmd.slice(1).filter((w) => /\S/.test(w) && !/^-./.test(w));
  const ops = (valued) => cmd.slice(tmuxFlags(cmd, valued).at);
  // send-keys -X runs a copy-mode command and types nothing (outside a mode tmux refuses it: "not in a mode"); the pipe
  // commands among them (copy-pipe-and-cancel and the like) run the shell command they are given, which may (measured).
  if (tmuxSendKeys(name) && tmuxFlags(cmd, 'cNt').letters.has('X')) return depth >= TMUX_NESTING || words().some((w) => jobsType(w, depth + 1, memo) || shellTypes(w, depth + 1, memo));
  if (tmuxTypes(name)) return true;
  if (tmuxPipe(name) && tmuxFlags(cmd, 't').letters.has('I')) return true;
  // The key table: a client moved into any table (root too: it drops the prefix the human just pressed) reads their next key
  // there, and key-table set to any table but root reads every key there. Measured: bound in the prefix table, d became a.
  if (tmuxSwitch(name)) return tmuxFlags(cmd, 'ctT').letters.has('T');
  if (TMUX_SETS.some((is) => is(name))) {
    const [option = '', value = ''] = ops('t');
    if (KEY_TABLE(option.replace(/\[[^\]]*\]$/, '')) && value && value !== 'root') return true;
  }
  if (tmuxChooseBuffer(name) && ops('FfKOt').length === 0) return true;  // its default template is paste-buffer (measured: Enter pasted)
  // Past the nesting limit nothing deeper is read, so a command that would hand tmux or a shell more commands asks (measured
  // with tmux 3.4: a binding two levels down, three if-shells around a send-keys and a run -C in a run -C all typed).
  if (depth >= TMUX_NESTING) return cmd.some((w, i) => i > 0 && w.includes('#(')) || (TMUX_HANDS_ON.some((is) => is(name)) && words().length > 0);
  const deeper = depth + 1;
  // A #() job in any word that tmux reads as a format (a status line, display, -F, an option a status line reads).
  if (cmd.some((w, i) => i > 0 && jobsType(w, deeper, memo))) return true;
  if (tmuxIf(name)) return words().some((w) => tmuxText(w, deeper, memo, inputs) || shellTypes(w, deeper, memo));
  if (TMUX_ASKS.some((is) => is(name))) return words().some((w) => tmuxText(w, deeper, memo));
  if (tmuxRun(name) && tmuxFlags(cmd, 'cdt').letters.has('C')) return words().some((w) => tmuxText(w, deeper, memo, inputs));
  if (TMUX_SHELLED.some((is) => is(name))) return words().some((w) => shellTypes(w, deeper, memo));
  if (tmuxSource(name)) {
    const files = ops('t');
    const texts = [...(files.some((w) => STDIN_PATH.test(w)) ? inputs() : NO_TEXTS), ...files.flatMap(substitutedText)];
    return texts.some((text) => text && tmuxText(text, deeper, memo));
  }
  if (tmuxHook(name)) return ops('t').slice(1).some((w) => tmuxText(w, deeper, memo));
  if (TMUX_SETS.some((is) => is(name))) {
    const [, value = ''] = ops('t');
    // read as tmux commands (a hook; an alias after its `=`, whatever prefix names command-alias) and as a shell command
    return tmuxText(value, deeper, memo) || (value.includes('=') && tmuxText(value.slice(value.indexOf('=') + 1), deeper, memo)) || shellTypes(value, deeper, memo);
  }
  if (tmuxBind(name)) {
    // Every table: an agent can move the human's client into any of them (switch-client -T, copy-mode for copy mode's).
    const action = cmd.slice(tmuxFlags(cmd, 'NT').at + 1);
    return action.length === 1 ? tmuxText(action[0], deeper, memo) : tmuxLine(action, 0, deeper, memo);
  }
  return false;
}

/**
 * Does a #() job in a word tmux expands as a format type? tmux runs the text up to the matching `)` (it counts brackets,
 * not quotes) as a shell command, at every status redraw for a status line (measured: a status-right job typed). A job
 * inside a job, or one tmux expands first from other formats, cannot be read from the line: a nested job asks; a job's
 * #{…} stays a variable here (a user option it reads is read where it is set). One pass: each job is read once.
 */
function jobsType(word, depth, memo) {
  for (let at = word.indexOf('#('); at >= 0; ) {
    let open = 1;
    let i = at + 2;
    for (; i < word.length; i += 1) {
      if (word[i] === '(') open += 1;
      else if (word[i] === ')' && (open -= 1) === 0) break;
    }
    const job = word.slice(at + 2, i);
    if (job.includes('#(') || shellTypes(job, depth, memo)) return true;
    at = i < word.length ? word.indexOf('#(', i + 1) : -1;
  }
  return false;
}

/**
 * The words of a tmux command that splitCommand() read as a shell command. tmux has no shell keywords and no launchers, so
 * a word the shell steps over in front of the command is the tmux command itself: `if` is tmux's alias for if-shell, and
 * `command` a prefix only command-prompt has (measured with tmux 3.4: `if true 'send-keys …'` read from stdin, in a
 * binding or after `\;` typed). Both readings are given, the shell's too, so nothing is read less than before.
 */
const tmuxReadings = (seg) => { const lead = stepped(seg); return lead.length ? [[...lead, ...seg.argv], seg.argv] : [seg.argv]; };

/**
 * Does a text of tmux commands (an if-shell's, what control mode reads on stdin) type into a pane? tmux reads its words,
 * quotes and `;` as a shell does, so splitCommand() reads them: each command it finds is one tmux command. A text read
 * with no stdin of its own (what a source-file reads, a hook's, an option's) answers the same at the same depth wherever
 * it is read, so a line reads it once (memo.tmux): the text stdin hands tmux is shared by every `source-file -` on the
 * line, and reading it again for each would make the gate's time grow with their product.
 */
function tmuxText(text, depth, memo, inputs) {
  if (!text) return false;
  const known = inputs ? undefined : memo?.tmux?.[depth];
  const was = known?.get(text);
  if (was !== undefined) return was;
  let found = false;
  for (const seg of splitCommand(text)) if (tmuxReadings(seg).some((words) => tmuxLine(words, 0, depth, memo, inputs))) { found = true; break; }
  known?.set(text, found);
  return found;
}

/**
 * shell.js ends a command at `\;` (so that `find -exec … \;` and a Windows path ending in `\` lose nothing), which cuts
 * `tmux new -d \; send-keys …` in two. Over a line's commands in order: is the n-th the rest of a tmux call cut so? Only
 * the command right after the cut at the same depth, and the one after that while each ends in `\;` (an empty one between
 * two cuts, `\; \;`, which tmux skips, too) — never a later command after `;` alone, `&&`, a pipe or a new line.
 */
function tmuxCuts(segs, depth = depths(segs)) {
  const cut = [];
  return (n, name) => {
    const seg = segs[n];
    const k = depth[n];
    cut.length = Math.min(cut.length, k + 1);
    const rest = cut[k] === true;
    const empty = rest && seg.argv.every((w) => w === '' || w === '\\');
    cut[k] = (rest || name === 'tmux') && seg.sep === ';' && (empty || /\\$/.test(seg.argv.at(-1) ?? ''));
    return rest;
  };
}

/**
 * A write into a terminal device: a redirection or tee (Tee-Object, Out-File, Set-Content, Add-Content), cp or dd to
 * /dev/pts/*, /dev/tty*, /dev/console, /proc/<pid>/fd/*, or Windows' CONIN$ and CONOUT$ (\\.\CONOUT$). What a program
 * without a terminal writes there reaches the terminal's reader as if typed.
 */
const TERMINAL_PATH = /^(?:\/dev\/(?:pts\/|tty|console$)|\/proc\/[^/]+\/fd\/|(?:[\\/]{2}[.?][\\/])?con(?:in|out)\$$)/i;
/** An absolute path as the kernel resolves its spelling: `//dev/./pts/0` and `/dev/../dev/pts/0` are /dev/pts/0. */
function resolved(p) {
  if (!p.startsWith('/')) return p;
  const parts = [];
  for (const part of p.split('/')) if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part);
  return `/${parts.join('/')}`;
}
const isTerminal = (p) => TERMINAL_PATH.test(p) || TERMINAL_PATH.test(resolved(p));
const TERMINAL_WRITERS = set('tee tee-object out-file set-content add-content ac sc');
function writesTerminal(seg) {
  if (seg.redirects?.some((r) => r.op.includes('>') && isTerminal(r.target))) return true;
  const [name = '', ...rest] = seg.argv;
  const n = name.toLowerCase();
  if (TERMINAL_WRITERS.has(n)) return rest.some((w) => isTerminal(w.replace(/^-(?:file|literal)?path:/i, '')));
  if (n === 'dd') return rest.some((w) => w.startsWith('of=') && isTerminal(w.slice(3)));
  return n === 'cp' && rest.length > 1 && isTerminal(rest.at(-1));
}

/** Does a command line that a terminal tool runs (tmux run-shell, a new window's command, tmux -c) type into a terminal? */
function shellTypes(line, depth, memo) {
  const segs = splitCommand(line);
  const cuts = tmuxCuts(segs);
  for (let n = 0; n < segs.length; n += 1) {
    const seg = segs[n];
    const name = ruleName(seg);
    if (cuts(n, name) && tmuxReadings(seg).some((words) => tmuxLine(words, 0, depth, memo))) return true;
    if (writesTerminal(seg)) return true;
    if (TERMINAL_TOOLS.has(name) && typesKeys(parse(seg, NO_TEXTS, null, memo), depth)) return true;
  }
  return false;
}

/** The first word no option takes, from `i` on: `valued` names the options that take the next word (unless written `--x=v`). */
function firstPlain(argv, i, valued) {
  for (; i < argv.length; i += 1) {
    const w = argv[i];
    if (w === '--') return i + 1;
    if (!/^-./.test(w)) return i;
    if (!w.includes('=') && valued.has(w)) i += 1;
  }
  return i;
}

/**
 * screen -X <command>: screen's options may stand before and after -X; eval and at carry a command of their own (eval: each
 * word a command line, read by splitCommand as screen reads it; at: a window, then a command).
 */
function screenTypes(argv) {
  const x = argv.indexOf('-X');
  if (x < 0) return false;
  const at = firstPlain(argv, x + 1, SCREEN_VALUED);
  const cmd = argv[at];
  if (SCREEN_TYPES.has(cmd)) return true;
  if (cmd === 'at') return argv.slice(at + 1).some((w) => SCREEN_TYPES.has(w));
  return cmd === 'eval' && argv.slice(at + 1).some((w) => splitCommand(w).some((seg) => SCREEN_TYPES.has(seg.argv[0])));
}

/**
 * PowerShell: a first word that uses SendKeys — `$w.SendKeys('y')` on a WScript.Shell COM object (`.SendKeys.Invoke(…)`
 * too), or `[System.Windows.Forms.SendKeys]::SendWait('y')` — also behind an assignment (`$r = $w.SendKeys(…)`). Read from
 * the words with their quoted text blanked, where a slash inside the keys cannot cut the name the way a path is cut, and
 * from argv, where a quoted member name (`$w."SendKeys"(…)`) is unquoted.
 */
const SENDS_KEYS = /\.sendkeys(?![\w-])|sendkeys\s*\]\s*::/i;
function sendsKeys(seg) {
  const { words, argv } = seg;
  if (!words?.length) return false;
  if (writesInput(seg)) return true;
  if (SENDS_KEYS.test(words[0]) || SENDS_KEYS.test(argv[0] ?? '')) return true;
  return words[1] === '=' && /^\$/.test(words[0]) && ((words.length > 2 && SENDS_KEYS.test(words[2])) || SENDS_KEYS.test(argv[2] ?? ''));
}

/**
 * PowerShell: an expression that calls one of the Win32 functions that type, on whatever type it was declared:
 * WriteConsoleInput (W or A), into the console the process is attached to (`[N.K]::WriteConsoleInputW(…)`), SendInput and
 * keybd_event, into the window in front. The first two return a value, so they also stand behind an assignment, a cast, `-not`
 * or `-and`. In `words` quoted text and what stands in brackets are blank, so a mention in a string is not a call, nor is the
 * C# declaration handed to Add-Type: declaring types nothing (C# that calls the function: compilesInput()). A quoted member name
 * (`[N.K]::"WriteConsoleInputW"(…)`) is read from the raw text in front of any other quote or bracket. What a statement begins
 * with says whether it is an expression at all: among a command's words (`echo [N.K]::WriteConsoleInputW`) the name is text.
 * That is words[0] — argv[0] is cut at a slash in the call's own arguments —, or, behind an assignment, what it assigns: a
 * command's name, else the variable. (`:`: what follows a leading bracket is a statement of its own here,
 * `(Add-Type …)::WriteConsoleInputW(…)`.) Some commands begin as an expression does (`& "C:\…\grep.exe" …`, `& $rg …`,
 * `return Select-String …`, `$a, $b = …`), so a later word that begins with the `::` is a search word: a call has its type in front.
 */
const EXPRESSION = /^(?:[$[@"\d:!,+-]|(?:return|exit|throw)$)/i;
const ASSIGNS = /^[-+*/%?]{0,2}=$/;
const WRITES_INPUT = /::(?:writeconsoleinput[aw]?|sendinput|keybd_event)(?![\w-])/i;     // named without a call too: `$f = [W.U]::SendInput; $f.Invoke(…)`
const WRITES_INPUT_QUOTED = /^[^("']*::["'](?:writeconsoleinput[aw]?|sendinput|keybd_event)["']/i;
function writesInput(seg) {
  const { words, argv } = seg;
  if (readAs(seg) !== 'powershell' || !EXPRESSION.test((ASSIGNS.test(words[1] ?? '') ? argv[0] : words[0]) ?? '')) return false;
  return words.some((w, i) => (i === 0 || !w.startsWith('::')) && WRITES_INPUT.test(w)) || WRITES_INPUT_QUOTED.test(seg.raw);
}

/**
 * PowerShell: the segment that holds C# in which one of those functions is called and which an Add-Type of the line compiles, or
 * null. That is the usual way to use them: a method wraps the call, and what calls the method (`[K]::Send('y')`) names none of them.
 * Read are the cmdlet's own words and what the line puts in a variable they name — through other variables too, or in the table
 * splatted to it (`$p = @{ MemberDefinition = $sig }; Add-Type @p`). A statement that ends at its `=` takes the next one with it.
 * What sets a variable or an entry is read twice: from argv, where an escape in front of the name is resolved (`` "`nSendInput(…)" ``),
 * and as written, for a value without a blank behind its `=` (`$sig='…'`) stands in argv[0], cut at a slash as a command's name is.
 * A call is the name with a `(` behind it; the name a declaration gives is none (`static extern uint SendInput(`: words only between
 * `extern` and it, on one line). A comment or a string in the C# that writes the name with its `(` reads as a call.
 */
const CSHARP_CALL = /(\bextern[ \t]+(?:[^\s;{}()/]+[ \t]+){1,6})?(?<!\w)(?:writeconsoleinput[aw]?|sendinput|keybd_event)\s*\(/gi;
const SETS_VARIABLE = /^(?:\[[^$]*\]\s*)?\$\{?(?:[\p{L}\p{N}_]+:)?([\p{L}\p{N}_]+)\}?\s*[-+*/%?]{0,2}=/u;
const NAMES_VARIABLE = /[$@]\{?(?:[\p{L}\p{N}_]+:)?([\p{L}\p{N}_]+)/gu;
const SPLATS_CODE = /^["']?(?:type|member)definition["']?\s*=/i;
function compilesInput(segs) {
  if (!segs.some((s) => s.argv[0] === 'add-type')) return null;
  const sets = new Map();                                                   // each variable's name, and the statements that set it
  const todo = [];                                                          // the statements to read: it grows by what sets the variables these name, each variable once
  for (const [i, s] of segs.entries()) {
    const held = s.raw.endsWith('=') ? segs.slice(i, i + 2) : [s];
    const name = SETS_VARIABLE.exec(s.raw)?.[1].toLowerCase();
    if (name) { if (sets.has(name)) sets.get(name).push(...held); else sets.set(name, held); }
    if (s.argv[0] === 'add-type' || SPLATS_CODE.test(s.raw)) todo.push(...held);
  }
  for (const s of todo) {
    const words = s.argv.join(' ');
    for (const text of s.argv[0] === 'add-type' ? [words] : [words, s.raw]) {
      for (const [, declared] of text.matchAll(CSHARP_CALL)) if (!declared) return s;
      for (const [, variable] of text.matchAll(NAMES_VARIABLE)) {
        const name = variable.toLowerCase();
        for (const x of sets.get(name) ?? NO_TEXTS) todo.push(x);
        sets.delete(name);
      }
    }
  }
  return null;
}

/** Does this command put keys into a terminal? `depth`: how many tmux commands it was found inside (TMUX_NESTING). */
function typesKeys(c, depth = 0) {
  const { argv } = c;
  if (sendsKeys(c.seg) || c.name === 'sendkeys') return true;              // a program named sendkeys (sendkeys.exe, sendkeys.bat) only types
  if (c.name === 'tmux') {
    const { at, control, shell } = tmuxOptions(argv);
    if (shell !== null && (depth >= TMUX_NESTING || shellTypes(shell, depth + 1, c.memo))) return true;   // past the limit: not read, asks
    // What reaches tmux's stdin (measured): a heredoc, a here-string, what echo or printf pipes in or hands on through `< <(…)`.
    let texts = null;
    const inputs = () => (texts ??= [c.stdin, ...c.feeding.flatMap((s) => printed(s)), ...c.through.flatMap((list) => [...printed(list.at(-1)), list.at(-1).stdin])].filter(Boolean));
    if (tmuxLine(argv, at, depth, c.memo, inputs)) return true;
    // Control mode reads its commands from stdin.
    return control && inputs().some((text) => depth >= TMUX_NESTING || tmuxText(text, depth + 1, c.memo, inputs));
  }
  switch (c.name) {
    case 'nircmd': return argv.some((w, i) => i > 0 && NIRCMD_TYPES.test(w));
    case 'screen': return screenTypes(argv);
    case 'xdotool': return argv[1] === '-' || argv.some((w, i) => i > 0 && XDOTOOL_TYPES.has(w));   // `-`: a script on stdin; commands chain
    case 'ydotool': return YDOTOOL_TYPES.has(c.sub);
    case 'wtype': return argv.length > 1 && !argv.slice(1).every((w) => w === '-h' || w === '--help');
    case 'kitty': case 'kitten': { const at = argv.indexOf('@'); return at > 0 && KITTY_TYPES.has(argv[firstPlain(argv, at + 1, KITTY_VALUED)]); }
    case 'wezterm': { const sub = firstPlain(argv, 1, WEZTERM_VALUED); return argv[sub] === 'cli' && argv[firstPlain(argv, sub + 1, WEZTERM_VALUED)] === 'send-text'; }
    case 'zellij': { const sub = firstPlain(argv, 1, ZELLIJ_VALUED); return (argv[sub] === 'action' || argv[sub] === 'ac') && ZELLIJ_TYPES.has(argv[firstPlain(argv, sub + 1, NONE)]); }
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
  { id: 'recursive-delete', tools: new Set([...DELETERS, 'find', 'rimraf', 'rsync', 'robocopy', 'aws', 'gsutil', 'gcloud', 'remove-s3bucket']), why: 'Deletes files in a way that cannot be undone.',
    test: (c) => recursiveDelete(c) || syncDeletes(c) || mirrors(c) || storageDeletes(c)
      || (c.name === 'remove-s3bucket' && runsCmdlet(c)) },                  // AWS Tools for PowerShell: aws s3 rb
  { id: 'recursive-delete', tools: new Set(['dd', 'mkfs', ...DISK_CMDLETS]), why: 'Overwrites a whole disk or partition.',
    test: (c) => (c.name === 'dd' ? c.argv.some((w) => DISK.test(w)) : DISK_CMDLETS.has(c.name) ? runsCmdlet(c) : !asksHelp(c)) },
  { id: 'merge-pr', tools: set('gh'), why: 'Merges a pull request into its base branch.', test: (c) => c.name === 'gh' && c.sub === 'pr' && operands(c.rest, c.valued)[0] === 'merge' && !asksHelp(c) },
  { id: 'publish', tools: set('npm pnpm yarn cargo twine gh docker'), why: 'Publishes a package, image or release to the outside world.',
    test: (c) => !asksHelp(c) && ((((c.sub === 'publish' && ['npm', 'pnpm', 'yarn', 'cargo'].includes(c.name)) || (c.name === 'yarn' && c.sub === 'npm' && c.rest[0] === 'publish')) && !dryRun(c.rest))
      || (c.name === 'twine' && c.sub === 'upload') || (c.name === 'gh' && c.sub === 'release' && operands(c.rest, c.valued)[0] === 'create')
      || (c.name === 'docker' && (c.sub === 'push' || (c.sub === 'image' && c.rest[0] === 'push')))) },
  { id: 'infra-destroy', tools: set('terraform tofu pulumi kubectl helm docker gcloud az aws remove-azresourcegroup'), why: 'Deletes live infrastructure.',
    test: (c) => !asksHelp(c) && ((['terraform', 'tofu', 'pulumi'].includes(c.name) && (c.sub === 'destroy' || (c.sub !== 'plan' && flag(c.rest, '-destroy', '--destroy'))))
      || (c.name === 'kubectl' && c.sub === 'delete' && !dryRun(c.rest)) || (c.name === 'helm' && ['uninstall', 'delete', 'del', 'un'].includes(c.sub) && !dryRun(c.rest))
      || (c.name === 'docker' && (c.sub === 'system' || c.sub === 'volume') && operands(c.rest)[0] === 'prune')
      || ((c.name === 'gcloud' || c.name === 'az') && cloudDeletes(c))
      || (c.name === 'remove-azresourcegroup' && runsCmdlet(c))              // Azure PowerShell: az group delete
      || (c.name === 'aws' && /^(?:(?:batch-)?delete-|terminate-instances$)/.test(awsAction(c)) && !dryRun(c.rest))) },
  // The statement can stand among the client's own words, in a heredoc or here-string, or come down a pipe.
  { id: 'drop-data', tools: new Set([...DB_CLIENTS, ...DB_CARRIERS]), why: 'Deletes data.',
    test: (c) => (DB_CLIENTS.has(c.name) || carriesClient(c.argv))
      && (c.name === 'redis-cli' ? redisFlushes(c) || [c.stdin, c.piped, ...c.fed].some((text) => wipes(text, c.memo)) : destroysData(c.raw) || runsWipe(c)) },
  // A brake for a cooperative agent stuck on a prompt, not a sandbox: it reads the tools that type, not every way to type.
  // A write into a terminal device is read in shellVerdict(), whatever the command (writesTerminal()).
  { id: 'terminal-input', tools: TERMINAL_TOOLS, why: TERMINAL_WHY, test: typesKeys },
];
const GATED_TOOLS = new Set(SHELL_RULES.flatMap((r) => [...r.tools]));
/** Is a statement's first word a call that types? Its quoted member name is read from the raw text, as writesInput() reads it. */
const callsFirst = ({ words, raw }) => SENDS_KEYS.test(words?.[0] ?? '') || WRITES_INPUT.test(words?.[0] ?? '') || WRITES_INPUT_QUOTED.test(raw.split(/\s/, 1)[0]);
/**
 * The name the rules know a command by: every `mkfs.<type>` is mkfs; a PowerShell first word that calls SendKeys, or an expression that
 * calls a Win32 function that types (writesInput()), is sendkeys. A name already read here — a rule's, a carrier's, a shell's — stays:
 * a program run through a quoted path (`& "C:\…\git.exe" push -f [W.U]::SendInput`) begins as an expression does, and what its later
 * words mention must not take it from its own rule. Unless the first word is itself the call: then the name was cut from what is glued
 * behind it (`$w.SendKeys('y')#https://…/git`), and no program of that name runs.
 */
const ruleName = (seg) => {
  const name = seg.argv[0] ?? '';
  if (name.startsWith('mkfs.')) return 'mkfs';
  const known = GATED_TOOLS.has(name) || CARRIERS.has(name) || STDIN_SHELLS.has(name);
  return (!known || callsFirst(seg)) && sendsKeys(seg) ? 'sendkeys' : name;
};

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
const RUN_READS = 16;                                                       // behind an entrypoint, the words handed on stay under this many times run's own …
const RUN_FIRST = 4;                                                       // … but for the first places of the image, which are always read
/**
 * docker run [options] <image> <command…>: the places where the image may stand — the first word no option takes —, in
 * order, all of them; and the entrypoint an option gives (`--entrypoint sh`), or undefined.
 */
function images(words) {
  const at = [];
  let entry;
  const reach = new Uint8Array(words.length + 2);                          // the places a reading of the options gets to
  reach[0] = 1;
  for (let i = 0; i < words.length; i += 1) {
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
  // entrypoint, when one is given, and as it is. As it is, a command that begins with an option (another of run's own,
  // when the word before it is taken for the image) runs nothing any rule reads: only a place followed by a word that is
  // no option is read so — at most two of them, since such a word ends every reading of the options. Behind an
  // entrypoint every place is read: the first four and the last always (the last: every option it does not know taking a
  // value), the others from the end back as long as the words handed on stay under RUN_READS times run's own.
  const { at, entry } = images(run);
  const lines = [];
  const front = entry === undefined ? null : entryWords(entry).map(quoted).join(' ');
  let budget = RUN_READS * (run.length + 1);
  const always = Math.min(at.length, RUN_FIRST);
  const order = front === null || at.length <= always + 1 ? at : [...at.slice(0, always), at.at(-1), ...at.slice(always, -1).reverse()];
  for (let k = 0; k < order.length; k += 1) {
    const image = order[k];
    const plain = image + 1 < run.length && !/^-./.test(run[image + 1]);
    if (front === null ? !plain : (budget -= run.length - image) < 0 && k > always) continue;
    const command = run.slice(image + 1);
    if (front !== null) lines.push([front, asLine(command)].join(' ').trim());
    if (plain) lines.push(asLine(command));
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
    // -i given before a place the image may stand — under the reading that puts the image there, it is one of run's options
    const { at, entry } = images(run);
    const ask = run.findIndex(interactive);
    if (ask < 0 || !(at.at(-1) > ask)) return false;
    return (entry === undefined && at.at(-1) === run.length - 1) || lines.some(bareShell);   // no command: the image's own runs
  }
  const inside = name === 'kubectl' ? (sub === 'exec' ? rest : null) : execs(sub, rest);
  if (!inside) return false;
  const own = inside.slice(0, name === 'kubectl' ? Math.max(inside.indexOf('--'), 0) : past(inside, 0, INSIDE_TAKES, INSIDE_VALUED));
  return own.some(interactive) && bareShell(line);
}

/**
 * How deep each command of a line stands: 0 for the line's own, 1 inside an argument or a block of one of those, and so on.
 * A command's held commands come right before it (holds), so each adds one to a run of the line: linear in the line. A
 * command inside an argument stands at 1 at least, as `sub` says.
 */
function depths(segs) {
  const add = new Array(segs.length + 1).fill(0);
  let index = null;
  segs.forEach((seg, c) => {
    const held = holds(seg);
    if (!held.length) return;
    if (c >= held.length && segs[c - held.length] === held[0] && segs[c - 1] === held.at(-1)) { add[c - held.length] += 1; add[c] -= 1; return; }
    index ??= new Map(segs.map((x, i) => [x, i]));                          // held elsewhere (a heredoc's `$(…)`): one at a time
    for (const h of held) { const i = index.get(h); if (i !== undefined) { add[i] += 1; add[i + 1] -= 1; } }
  });
  let d = 0;
  // A command inside an argument that no command of the line holds (`bash -c '…'`, read after it) is still one level in.
  return segs.map((seg, i) => { d += add[i]; return d || (seg.sub ? 1 : 0); });
}

/**
 * The first built-in rule a command line breaks, or null. `ps`: it is PowerShell · `off`: the rule ids
 * switched off · `hops`: how many carriers it has come through · `memo`: what the texts read for the line hold (wipes(),
 * and tmuxText() per depth), and each line's verdict at each hop (verdicts): a line several readings carry on is judged once.
 */
function shellVerdict(command, ps, off, hops, memo) {
  const key = `${hops}${ps ? 'p' : 's'}\0${command}`;
  if (memo.verdicts.has(key)) return memo.verdicts.get(key);
  let verdict = null;
  for (const segs of splitReadings(command, { shell: ps ? 'powershell' : 'posix' })) {   // the gate asks if any reading of the line asks (D102)
    verdict = readingVerdict(segs, ps, off, hops, memo);
    if (verdict) break;
  }
  memo.verdicts.set(key, verdict);
  return verdict;
}

/** shellVerdict() for one reading of the line: its segments. */
function readingVerdict(segs, ps, off, hops, memo) {
  // The command whose output is piped into the next one, and the recursive listing further up that pipeline —
  // kept for each depth: the commands of the line, those inside an argument or a block, those inside one of theirs.
  const feeder = [];
  const listing = [];
  const source = [];                                                        // … and where what is piped on ends: a command, or the last command of a group
  let handedOn = null;                                                      // the commands whose output was read as a script through a process substitution
  const depth = depths(segs);
  const cuts = tmuxCuts(segs, depth);
  const compiled = compilesInput(segs);
  const startsPs = segs.some((s) => POWERSHELLS.has(s.argv[0]) && ['cmd', 'beside'].includes(readAs(s)));
  for (let n = 0; n < segs.length; n += 1) {
    const seg = segs[n];
    const k = depth[n];
    // A command's own block was read before it: what was open in there has ended.
    feeder.length = Math.min(feeder.length, k + 1); listing.length = Math.min(listing.length, k + 1); source.length = Math.min(source.length, k + 1);
    const from = feeder[k] ?? null;
    const piped = source[k] ?? -1;
    // A script block's commands are read before the command they are handed to: the pipeline that feeds that command is still the open one.
    const roots = from ? listing[k] : k > 0 && feeder[k - 1] ? listing[k - 1] : null;
    feeder[k] = seg.sep === '|' ? seg : null;
    listing[k] = feeder[k] ? listed(seg, ps) ?? roots : null;
    source[k] = seg.sep === '|' || seg.group ? n : -1;
    const known = ruleName(seg);
    const typing = !off.has('terminal-input');
    // The rest of a tmux call that `\;` cut (tmuxCuts()); PowerShell has no `\;`, and its `;` ends the statement.
    if (cuts(n, known) && !ps && typing && tmuxReadings(seg).some((words) => tmuxLine(words, 0, 0, memo, () => [seg.stdin].filter(Boolean)))) return { id: 'terminal-input', why: TERMINAL_WHY, segment: seg.raw };
    const reads = GATED_TOOLS.has(known);
    const writes = typing && (seg === compiled || writesTerminal(seg));
    if (!reads && !writes && (hops >= MAX_CARRIES || !(STDIN_SHELLS.has(known) || CARRIERS.has(known)))) continue;
    // What reaches it through a process substitution that stands where a pipe would (`a > >(b)`, `b < <(a)`) is piped in too.
    const through = substituted(seg);
    if (reads) {
      const c = parse(seg, feeders(segs, piped), roots, memo, through, startsPs);
      for (const rule of SHELL_RULES) if (rule.tools.has(known) && !off.has(rule.id) && rule.test(c)) return { id: rule.id, why: rule.why, segment: seg.raw };
    }
    if (writes) return { id: 'terminal-input', why: TERMINAL_WHY, segment: seg.raw };
    if (hops >= MAX_CARRIES || !(STDIN_SHELLS.has(known) || CARRIERS.has(known))) continue;
    // What a single command pipes in: what echo, printf or a PowerShell string prints — and, to a carrier, the heredoc that
    // command reads. A process substitution hands on the heredoc of its single command to a shell as well (`bash < <(cat <<'X' …)`),
    // as the same pipe does (`cat <<'X' … | bash`, which the reader already reads as bash's script).
    const single = piped >= 0 && !segs[piped].group ? segs[piped] : null;
    let fed = single ? printed(single) : NO_TEXTS;
    let handed = NO_TEXTS;
    for (const list of through) {
      const last = list.at(-1);
      if (holds(last).length < list.length - 1 || handedOn?.has(last)) continue;   // a group; or one already read on its way to another command of this line
      (handedOn ??= new Set()).add(last);
      fed = fed.concat(printed(last));
      handed = handed.concat(last.stdin);
    }
    if (STDIN_SHELLS.has(known) && readsStdin(seg.argv)) {
      for (const line of new Set([seg.stdin, ...fed, ...handed])) {
        const inner = line ? shellVerdict(line, false, off, hops + 1, memo) : null;
        if (inner) return inner;                                            // as for `sh -c`: the command inside is what matched
      }
    }
    if (CARRIERS.has(known)) {
      const lines = carried(seg.argv, braced(seg));
      for (const line of lines) {
        const inner = line ? shellVerdict(line, false, off, hops + 1, memo) : null;
        if (inner) return { id: inner.id, why: inner.why, segment: seg.raw };   // the human is shown the carrier with what it carries
      }
      // A heredoc, here-string or literal it hands to a shell over there is that shell's script, read like the script of `sh -c`.
      if (!runsScript(seg.argv, lines)) continue;
      for (const script of new Set([seg.stdin, ...fed, single?.stdin ?? '', ...handed])) {
        const inner = script ? shellVerdict(script, false, off, hops + 1, memo) : null;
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

// The tools the gate sees (D88), said once in the hook's leaf (src/core/hooktools.js) and re-exported here.
export { isGatedTool };

/**
 * Total over anything a policy file or a hook payload can hold: malformed parts are ignored, never thrown on. A tool the
 * gate does not see (isGatedTool) is never matched. A shell is read by its command; any other tool by its input's JSON.
 * @param {string} tool tool name (e.g. "Bash")
 * @param {object} input tool input
 * @param {{disable?:string[], extraRules?:{id:string, tool:string, pattern:string, flags?:string, why?:string}[]}} [cfg]
 * @returns {{id:string, why:string, segment:string}|null} the first rule that matches, with the exact text that matched
 */
export function gateCheck(tool, input, cfg) {
  const name = typeof tool === 'string' ? tool : '';
  if (!isGatedTool(name)) return null;                    // not the gate's tool, whatever a policy rule names (`"tool": ".*"`)
  const policy = cfg !== null && typeof cfg === 'object' ? cfg : {};
  const off = new Set(Array.isArray(policy.disable) ? policy.disable : typeof policy.disable === 'string' ? [policy.disable] : []);
  const shell = name === 'Bash' || name === 'PowerShell';
  const command = shell && typeof input?.command === 'string' ? input.command : '';
  if (shell) {
    const ps = name === 'PowerShell';
    const memo = { texts: new Map(), own: new Map(), held: new Map(), lists: new Map(), tmux: Array.from({ length: TMUX_NESTING + 1 }, () => new Map()), verdicts: new Map() };
    const verdict = shellVerdict(command, ps, off, 0, memo);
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
