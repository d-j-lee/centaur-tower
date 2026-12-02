// The approval gate's rule book: which tool calls are hard to undo and deserve a human look first.
// A list of known-dangerous spellings, not a sandbox — anything not listed passes.
// Rules read a command's real words (argv), never its text: `git push "--force"` is a force push,
// `git commit -m "git push --force"` is not.
import { splitCommand, subcommand, letters, flag, operands, readsStdin } from './shell.js';

const set = (names) => new Set(names.split(' '));
const NONE = new Set();
const NO_TEMPS = new Map();                                                // no temp directory variable is believed (see believed)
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
 * (the text of what is piped into it), listing (the roots of a recursive PowerShell listing further up
 * its pipeline, or null).
 */
function parse(seg, piped, listing, temps) {
  return { ...subcommand(seg.argv), argv: seg.argv, raw: seg.raw, stdin: seg.stdin, piped, listing, temps: LITERAL_DOLLAR.test(seg.raw) ? NO_TEMPS : temps };
}

const LOOP_STARTS = /^(?:for|while|until|select)\b/;
const PIPED_MAX = 32;                                                      // how many commands of a piped group or loop are read
/**
 * The text of what the segment at `at` pipes on: that command — or, when it ends a `( … )`, a `{ … }`
 * or a loop, the commands inside it, the last 32 at most. A heredoc a command reads is part of its text.
 */
function pipedText(segs, at) {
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
  let text = '';
  for (let j = Math.max(first, at - PIPED_MAX + 1, 0); j <= at; j += 1) text += `${segs[j].raw}\n${segs[j].stdin}\n`;
  return text;
}

/** `--dry-run`, `--dry-run=client`: the tool only reports what it would do. */
const dryRun = (rest) => rest.some((w) => w === '--dry-run' || (w.startsWith('--dry-run=') && !/=(none|false|0)$/i.test(w)));
const pushes = (c) => c.name === 'git' && c.sub === 'push' && !dryRun(c.rest) && !letters(c.rest).includes('n');   // git push -n is a dry run

// The temp directories the evidence reader knows (text.js), and /private/var/tmp: POSIX ones as written, Windows ones in any case.
const TEMP_ROOT = /^\/(?:(?:private\/)?(?:var\/)?tmp|dev\/shm|(?:private\/)?var\/folders\/[^/]+\/[^/]+\/T)(?=\/|$)/;
const WINDOWS_TEMP_ROOT = /^[^/]*\/(?:[^/]+\/)*?AppData\/Local\/Temp(?=\/|$)|^[a-z]:\/Windows\/Temp(?=\/|$)/i;
// $TMPDIR/…, ${TMPDIR}/…, $env:TEMP\… — and the POSIX ${TMPDIR:-fallback}/… and ${TMPDIR:?…}/…
const TEMP_VARIABLE = /^\$(?:\{(?:((?:env:)?\w+)|(\w+)(?::-([^{}]*)|:\?[^{}]*))\}|((?:env:)?\w+))(?=[\\/])/i;

/**
 * A delete target is harmless only when it names something a build can make again: after resolving
 * `.` and `..`, a path whose first component is a known rebuildable directory, or one under a temp
 * directory — written out, or through a temp variable the line only reads (`temps`, see believed).
 * Such a variable written bare counts only when it has a value where the line runs: unset, `$TMPDIR/x`
 * is `/x`. `${TMPDIR:?}/x` never runs unset, and `${TMPDIR:-/tmp}/x` is harmless when its fallback is.
 * Home, other variables, globs for "everything" and absolute paths elsewhere never are.
 */
function harmless(target, temps = NO_TEMPS) {
  const v = temps.size ? TEMP_VARIABLE.exec(target) : null;
  let path = target;
  if (v) {
    const name = v[1] ?? v[2] ?? v[4];
    const key = /^env:/i.test(name) ? `env:${name.slice(4).toUpperCase()}` : name;
    const rest = target.slice(v[0].length);
    if (v[2] ? temps.has(key) && (v[3] === undefined || harmless(`${v[3]}${rest}`)) : temps.get(key) === true) path = `/tmp${rest}`;
  }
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

const POSIX_TEMPS = ['TMPDIR', 'TMP', 'TEMP', 'RUNNER_TEMP'].map((name) => [name, new RegExp(`(?<!\\w)${name}(?!\\w)`, 'g'), new RegExp(`\\$(?:\\{${name}(?::[-?][^{}]*)?\\}|${name}(?!\\w))[\\\\/]`, 'g')]);
const PS_TEMPS = ['TEMP', 'TMP', 'TMPDIR'].map((name) => [`env:${name}`, new RegExp(`(?<!\\w)${name}(?!\\w)`, 'gi'), new RegExp(`\\$(?:\\{env:${name}\\}|env:${name}(?!\\w))[\\\\/]`, 'gi')]);
/**
 * The temp directory variables a command line only reads, and only as the start of a path (`$TMPDIR/x`, `${TMPDIR:-/tmp}/x`,
 * PowerShell's `$env:TEMP\x`). A name the line mentions in any other way — `TMPDIR=src`, `export TMPDIR`, `$env:TEMP = …` —
 * may be given another value on it.
 */
function onlyRead(line, ps) {
  const names = new Set();
  for (const [name, any, read] of ps ? PS_TEMPS : POSIX_TEMPS) {
    const all = line.match(any)?.length ?? 0;
    if (all > 0 && all === (line.match(read)?.length ?? 0)) names.add(name);
  }
  return names;
}
/**
 * The temp directory variables a recursive delete may go through: those the whole line — what it carries and the scripts
 * it hands to shells included — only reads, name → whether `env`, the environment of the hook, where the line runs, gives
 * that name a value. Without one nothing is known to have a value.
 */
function believed(line, ps, env) {
  const temps = new Map();
  for (const name of onlyRead(line, ps)) {
    const value = env !== null && typeof env === 'object' ? env[name.replace(/^env:/, '')] : undefined;
    temps.set(name, usable(value, ps));
  }
  return temps;
}
/**
 * A value a bare temp variable may stand for: an absolute directory below the root, with no `..` and nothing a shell
 * would expand. POSIX shells split an unquoted value at blanks, so there it has none; PowerShell does not split.
 */
function usable(value, ps) {
  if (typeof value !== 'string' || /[*?[\]$`%]/.test(value) || (!ps && /\s/.test(value))) return false;
  const p = value.replace(/\\/g, '/');
  const root = /^(?:[A-Za-z]:)?\//.exec(p);
  const parts = root ? p.slice(root[0].length).split('/').filter((part) => part !== '' && part !== '.') : [];
  return parts.length > 0 && !parts.includes('..');
}
/**
 * A temp variable is believed only on a line — and in a script a shell is handed — where nothing can give it a value
 * unseen: no `.`, `source` or `eval` anywhere (a loop or a function runs what follows before what is written earlier),
 * no temp name as a word of its own however it is quoted (`export TMP\DIR=src`), no declaration of a name this reader
 * cannot see (`export $(cat .env)`), and no script for the other kind of shell, which spells variables its own way.
 */
function vouched(segs, ps) {
  for (const { argv } of segs) {
    const name = argv[0] ?? '';
    if (SOURCES.has(name) || (ps ? STDIN_SHELLS : POWERSHELLS).has(name)) return false;
    if (argv.some((w) => (ps ? PS_TEMP_WORD : TEMP_WORD).test(w))) return false;
    if (DECLARES.has(name) && argv.slice(1).some((w) => !w.startsWith('-') && !NAME_WORD.test(w))) return false;
    if (name === 'printf' && argv.includes('-v') && !NAME_WORD.test(argv[argv.indexOf('-v') + 1] ?? '')) return false;
  }
  return true;
}
/** In a script handed to a shell the line starts — sudo, env -i or anything else may stand between them — the hook's environment vouches for nothing: only `${TMPDIR:-/tmp}` and `${TMPDIR:?}` are believed there. */
const inScript = (temps) => new Map([...temps.keys()].map((name) => [name, false]));
const SOURCES = set('. source eval');
const DECLARES = set('export declare typeset local readonly read mapfile readarray getopts unset');
const POWERSHELLS = set('pwsh powershell');
const TEMP_WORD = /^(?:TMPDIR|TMP|TEMP|RUNNER_TEMP)(?:\[[^\]]*\])?(?:\+?=|$)/;
const PS_TEMP_WORD = /^\$?env:[\\/]?(?:TEMP|TMP|TMPDIR)$/i;
const NAME_WORD = /^[A-Za-z_]\w*(?:\[[^\]]*\])?(?:\+?=[\s\S]*)?$/;
const LITERAL_DOLLAR = /'[^']*\$|[\\`]\$/;                                 // '$TMPDIR/x' and \$TMPDIR name no variable

const RECURSE = /^-r(e(c(u(r(se?)?)?)?)?)?$/i;                              // PowerShell accepts any prefix of -Recurse; rm takes -r and -R
const PS_VALUED = /^-(ea|erroraction|wa|warningaction|ev|errorvariable|include|exclude|filter|stream|credential|depth)$/i;
/** PowerShell: `-Recurse:$true` is the switch `-Recurse`; `-Recurse:$false` is the switch not given (null). */
const switchOf = (w) => { const m = /^(-\w+):\$(true|false)$/i.exec(w); return m === null ? w : /^t/i.test(m[2]) ? m[1] : null; };

function recursiveDelete({ name, argv, listing, temps }) {
  if (name === 'find') return findDeletes(argv, temps);
  if (name !== 'rimraf' && !DELETERS.has(name)) return false;
  let recursive = name === 'rimraf';
  let literal = false;
  const targets = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = literal ? argv[i] : switchOf(argv[i]);
    if (w === null) continue;
    if (literal) targets.push(w);
    else if (w === '--') literal = true;
    else if (CMD_BUILTINS.has(name) && /^\/[A-Za-z?]$/.test(w)) recursive ||= /^\/s$/i.test(w);
    else if (/^-./.test(w)) {
      if (/^-whatif/i.test(w)) return false;                                // PowerShell's dry run
      if (PS_VALUED.test(w)) i += 1;
      else recursive ||= RECURSE.test(w) || w === '--recursive' || (name === 'rm' && /^-[rRfivdIPWx]+$/.test(w) && /[rR]/.test(w));   // -rf, but not -Force
    } else if (name === 'rm') targets.push(w);
    else targets.push(...w.split(',').filter(Boolean));                     // PowerShell: `a, b` is a list of paths
  }
  const safe = (t) => harmless(t, temps);
  // Recursive is dangerous with or without --force. Nothing named (xargs rm -rf) means anything could be.
  if (recursive) return targets.length === 0 || !targets.every(safe);
  // `Get-ChildItem -Recurse | Remove-Item` and `… | ForEach-Object { Remove-Item $_ }` delete all the listing found, with no -Recurse of their own.
  return listing !== null && targets.every((t) => /^\$(?:_|PSItem)(?![\w])/i.test(t)) && (listing.length === 0 || !listing.every(safe));
}

function findDeletes(argv, temps) {
  let i = 1;
  while (i < argv.length && /^-[HLP]$/.test(argv[i])) i += 1;
  const roots = [];
  while (i < argv.length && !/^[-(!]/.test(argv[i])) { roots.push(argv[i]); i += 1; }
  const removes = argv.some((w, k) => k >= i && (w === '-delete' || (/^-(exec|execdir|ok|okdir)$/.test(w) && /^(.*[\\/])?(rm|rmdir|unlink|shred)$/.test(argv[k + 1] ?? ''))));
  return removes && (roots.length === 0 || !roots.every((t) => harmless(t, temps)));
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
const syncDeletes = ({ name, argv, temps }) => name === 'rsync' && argv.some((w) => /^--del(?:ete[\w-]*)?$/.test(w)) && !dryRun(argv) && !letters(argv).includes('n') && !harmless(operands(argv.slice(1)).at(-1) ?? '', temps);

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
/** DROP, TRUNCATE, or a DELETE with no WHERE in its statement. */
const destroysData = (sql) => DESTRUCTIVE_SQL.test(sql) || (/\bdelete\s+from\b/i.test(sql) && sql.split(';').some((st) => /\bdelete\s+from\b/i.test(st) && !/\bwhere\b/i.test(st)));
/**
 * redis-cli runs the command its command word names, after its own options: `redis-cli get flushall` reads a key.
 * A script handed to EVAL, and `--cluster call <node> <command>`, run their command further on: those are read whole, as before.
 */
const redisFlushes = (c) => /^flush(?:all|db)$/i.test(c.sub) || ((/^eval/i.test(c.sub) || c.argv.includes('--cluster')) && destroysData(c.raw));
/** `docker exec db psql …`, `ssh host 'psql …'`: is a database client among the words handed to the other side? */
const carriesClient = (argv) => argv.some((w, i) => { const first = i > 0 ? /^[^\s'"]+/.exec(w)?.[0] : ''; return Boolean(first) && DB_CLIENTS.has(first.slice(first.lastIndexOf('/') + 1).toLowerCase()); });

function discards({ name, sub, rest }) {
  if (name !== 'git') return false;
  const f = letters(rest);
  switch (sub) {
    case 'reset': return rest.some((w) => /^--ha/.test(w));
    case 'clean': return (f.includes('f') || rest.some((w) => /^--f/.test(w))) && !f.includes('n') && !dryRun(rest);
    case 'checkout': return rest.includes('--') || rest.includes('.') || f.includes('f') || flag(rest, '--force');
    case 'switch': return f.includes('f') || flag(rest, '--force', '--discard-changes');
    case 'restore': return !((flag(rest, '--staged') || f.includes('S')) && !(flag(rest, '--worktree') || f.includes('W')));
    case 'stash': return rest[0] === 'drop' || rest[0] === 'clear';
    case 'branch': return f.includes('D') || ((f.includes('d') || flag(rest, '--delete')) && (f.includes('f') || flag(rest, '--force')));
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
    // git accepts any unambiguous prefix of a long option: --forc is --force
    test: (c) => pushes(c) && (letters(c.rest).includes('f') || c.rest.some((w) => /^--(for|mir)/.test(w)) || operands(c.rest).some((x) => x.startsWith('+'))) },
  { id: 'delete-remote', tools: set('git gh'), why: 'Deletes a branch, repository or release on the remote.',
    test: (c) => (pushes(c) && (flag(c.rest, '--delete') || letters(c.rest).includes('d') || operands(c.rest).some((x) => /^:[^:]/.test(x))))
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
    test: (c) => (DB_CLIENTS.has(c.name) || carriesClient(c.argv)) && ((c.name === 'redis-cli' ? redisFlushes(c) : destroysData(c.raw)) || destroysData(c.stdin) || destroysData(c.piped)) },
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

/** The words a carrier runs as they are, as a command line: each quoted to stay the word it is. */
const asLine = (words) => words.map(quoted).join(' ');

/**
 * The command lines a carrier hands over — none when it carries no command. ssh and `su -c` give
 * their words to a shell on the other side, which reads them as one line; exec runs the words as they
 * are. How wsl hands its words on depends on where it is called from, so they are read both ways.
 */
function carried(argv) {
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
  return sub === 'exec' ? [asLine(rest.slice(past(rest, 0, INSIDE_TAKES, INSIDE_VALUED) + 1))] : [];   // docker exec [options] <container> <command…>
}

// ── a script handed to a shell on its standard input ────────────────────────────────────────────
// `bash <<'EOF' … EOF`, `bash <<< '…'`, `echo '…' | sh`: what the shell reads is read like the script of `sh -c`.
// (A heredoc that begins a pipeline into a shell, `sort <<'X' | sh`, splitCommand already reads as that shell's script.)

const STDIN_SHELLS = set('sh bash zsh dash ksh ash');
/** What echo or printf hands down a pipe, as the lines a shell would read: `printf '%s\n' a b` prints its arguments, `printf 'a\nb'` its format. */
function printed(argv) {
  let words = argv.slice(1);
  if (argv[0] === 'echo') while (/^-[neE]+$/.test(words[0] ?? '')) words = words.slice(1);
  else if (argv[0] === 'printf') words = words.length > 1 ? words.slice(1) : words;
  else return [];
  return [words.join('\n'), words.join(' ')].map((text) => text.replace(/\\n/g, '\n'));
}

// ── a script handed to a shell on another host, in a container or as another user ──────────────

const INTERACTIVE = /^(?:-[A-Za-z]*i[A-Za-z]*|--interactive(?:=true)?|--stdin(?:=true)?)$/;   // exec -i, -it, kubectl's --stdin: the command inside is given this one's stdin
/** A command line that is one shell reading its script from stdin: `bash`, `sh -s`, `sudo bash`. */
const bareShell = (line) => { const segs = splitCommand(line); return segs.length === 1 && STDIN_SHELLS.has(segs[0].argv[0]) && readsStdin(segs[0].argv); };
/**
 * Does a carrier hand what reaches its stdin to a shell on the other side, as that shell's script? ssh with no command or
 * a bare shell for one, `docker exec -i`, `podman exec -i` and `kubectl exec -i … --` with a bare shell, su with no -c.
 * `line`: the command line it carries (carried()).
 */
function runsScript(argv, line) {
  const name = argv[0];
  if (name === 'su') return line === '';
  if (name === 'ssh') return line === '' || bareShell(line);
  if (name !== 'docker' && name !== 'podman' && name !== 'kubectl') return false;
  const { sub, rest } = subcommand(argv);
  const own = rest.slice(0, name === 'kubectl' ? Math.max(rest.indexOf('--'), 0) : past(rest, 0, INSIDE_TAKES, INSIDE_VALUED));
  return sub === 'exec' && own.some((w) => INTERACTIVE.test(w)) && bareShell(line);
}

/**
 * The first built-in rule a command line breaks, or null. `ps`: it is PowerShell · `off`: the rule ids
 * switched off · `hops`: how many carriers it has come through · `temps`: the temp directory variables
 * believed where it runs (see believed).
 */
function shellVerdict(command, ps, off, hops, temps) {
  // The command whose output is piped into the next one, and the recursive listing further up that pipeline —
  // kept twice: for the commands of the line, and for those inside an argument.
  const feeder = [null, null];
  const listing = [null, null];
  const source = [-1, -1];                                                  // … and where what is piped on ends: a command, or the last command of a group
  const segs = splitCommand(command, { shell: ps ? 'powershell' : 'posix' });
  if (temps.size && !vouched(segs, ps)) temps = NO_TEMPS;
  const scripted = temps.size ? inScript(temps) : NO_TEMPS;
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
      const c = parse(seg, piped < 0 ? '' : pipedText(segs, piped), roots, seg.sub ? scripted : temps);
      for (const rule of SHELL_RULES) if (rule.tools.has(known) && !off.has(rule.id) && rule.test(c)) return { id: rule.id, why: rule.why, segment: seg.raw };
    }
    if (hops < MAX_CARRIES && STDIN_SHELLS.has(known) && readsStdin(seg.argv)) {
      const fed = piped >= 0 && !segs[piped].group ? printed(segs[piped].argv) : [];
      for (const line of new Set([seg.stdin, ...fed])) {
        const inner = line ? shellVerdict(line, false, off, hops + 1, scripted) : null;
        if (inner) return inner;                                            // as for `sh -c`: the command inside is what matched
      }
    }
    if (hops < MAX_CARRIES && CARRIERS.has(known)) {
      // On another host, in a container or as another user the temp variables have values of their own: none is believed there.
      const lines = carried(seg.argv);
      for (const line of lines) {
        const inner = line ? shellVerdict(line, false, off, hops + 1, NO_TEMPS) : null;
        if (inner) return { id: inner.id, why: inner.why, segment: seg.raw };   // the human is shown the carrier with what it carries
      }
      // A heredoc or here-string it hands to a shell over there is that shell's script, read like the script of `sh -c`.
      const inner = seg.stdin && runsScript(seg.argv, lines[0] ?? '') ? shellVerdict(seg.stdin, false, off, hops + 1, NO_TEMPS) : null;
      if (inner) return inner;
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
 * @param {Record<string, string|undefined>} [hookEnv] the environment of the hook process, where the command runs: a
 *   recursive delete through a bare `$TMPDIR/…` (TMP, TEMP, RUNNER_TEMP; PowerShell `$env:TEMP\…`) is let pass only when
 *   it gives that name a value. Left out, none has one.
 * @returns {{id:string, why:string, segment:string}|null} the first rule that matches, with the exact text that matched
 */
export function gateCheck(tool, input, cfg, hookEnv) {
  const name = typeof tool === 'string' ? tool : '';
  const policy = cfg !== null && typeof cfg === 'object' ? cfg : {};
  const off = new Set(Array.isArray(policy.disable) ? policy.disable : typeof policy.disable === 'string' ? [policy.disable] : []);
  const shell = name === 'Bash' || name === 'PowerShell';
  const command = shell && typeof input?.command === 'string' ? input.command : '';
  if (shell) {
    const ps = name === 'PowerShell';
    const verdict = shellVerdict(command, ps, off, 0, believed(command, ps, hookEnv));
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
