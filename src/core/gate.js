// The approval gate's rule book: which tool calls are hard to undo and deserve a human look first.
// A list of known-dangerous spellings, not a sandbox — anything not listed passes.
// Rules read a command's real words (argv), never its text: `git push "--force"` is a force push,
// `git commit -m "git push --force"` is not.
import { splitCommand, subcommand, letters, flag, operands } from './shell.js';

const set = (names) => new Set(names.split(' '));
const REBUILDABLE = set('node_modules dist build out target coverage .cache .next .nuxt .turbo .parcel-cache __pycache__ .pytest_cache .mypy_cache .ruff_cache .venv venv tmp .tmp');
const DB_CLIENTS = set('psql mysql mariadb sqlite3 sqlcmd mongosh mongo redis-cli bq clickhouse-client duckdb');
const DB_CARRIERS = set('docker podman docker-compose kubectl ssh su');   // they run a command somewhere else: in a container, on another host, as another user
const DELETERS = set('rm remove-item ri del erase rd rmdir');            // rm, and Remove-Item with its PowerShell and cmd spellings
const CMD_BUILTINS = set('del erase rd rmdir');                            // these take /s /q switches
const LISTERS = set('get-childitem gci');
const MCP_VERBS = set('delete remove destroy drop merge force publish deploy purge truncate wipe');

/**
 * The tool, its subcommand and the words after it — whatever options came before the subcommand —
 * with what reaches the command from outside its own words: stdin (a heredoc, a here-string),
 * piped (the text of the command whose output is piped into it), listing (the roots of a recursive
 * PowerShell listing further up its pipeline, or null).
 */
function parse(seg, from, listing) {
  return { ...subcommand(seg.argv), argv: seg.argv, raw: seg.raw, stdin: seg.stdin, piped: from ? `${from.raw}\n${from.stdin}` : '', listing };
}

/** `--dry-run`, `--dry-run=client`: the tool only reports what it would do. */
const dryRun = (rest) => rest.some((w) => w === '--dry-run' || (w.startsWith('--dry-run=') && !/=(none|false|0)$/i.test(w)));
const pushes = (c) => c.name === 'git' && c.sub === 'push' && !dryRun(c.rest) && !letters(c.rest).includes('n');   // git push -n is a dry run

/**
 * A delete target is harmless only when it names something a build can make again: after resolving
 * `.` and `..`, a path whose first component is a known rebuildable directory, or one under a temp
 * directory. Home, variables, globs for "everything" and absolute paths elsewhere never are.
 */
function harmless(target) {
  if (/[$`~]|%[^%]+%/.test(target)) return false;                          // expands to something this reader cannot see
  const p = target.replace(/\\/g, '/');
  const parts = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.length && parts.at(-1) !== '..') parts.pop();
    else if (!p.startsWith('/')) parts.push(part);
  }
  if (!p.startsWith('/')) return REBUILDABLE.has(parts[0]);
  const under = parts[0] === 'tmp' ? 1 : parts[0] === 'var' && parts[1] === 'tmp' ? 2 : 0;
  return under > 0 && parts.length > under && !/^[*?]+$/.test(parts[under]);
}

const RECURSE = /^-r(e(c(u(r(se?)?)?)?)?)?$/i;                              // PowerShell accepts any prefix of -Recurse; rm takes -r and -R
const PS_VALUED = /^-(ea|erroraction|wa|warningaction|ev|errorvariable|include|exclude|filter|stream|credential|depth)$/i;

function recursiveDelete({ name, argv, listing }) {
  if (name === 'find') return findDeletes(argv);
  if (name !== 'rimraf' && !DELETERS.has(name)) return false;
  let recursive = name === 'rimraf';
  let literal = false;
  const targets = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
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
  // Recursive is dangerous with or without --force. Nothing named (xargs rm -rf) means anything could be.
  if (recursive) return targets.length === 0 || !targets.every(harmless);
  // `Get-ChildItem -Recurse | Remove-Item` and `… | ForEach-Object { Remove-Item $_ }` delete all the listing found, with no -Recurse of their own.
  return listing !== null && targets.every((t) => /^\$(?:_|PSItem)(?![\w])/i.test(t)) && (listing.length === 0 || !listing.every(harmless));
}

function findDeletes(argv) {
  let i = 1;
  while (i < argv.length && /^-[HLP]$/.test(argv[i])) i += 1;
  const roots = [];
  while (i < argv.length && !/^[-(!]/.test(argv[i])) { roots.push(argv[i]); i += 1; }
  const removes = argv.some((w, k) => k >= i && (w === '-delete' || (/^-(exec|execdir|ok|okdir)$/.test(w) && /^(.*[\\/])?(rm|rmdir|unlink|shred)$/.test(argv[k + 1] ?? ''))));
  return removes && (roots.length === 0 || !roots.every(harmless));
}

/** The roots of a recursive PowerShell listing (`Get-ChildItem -Recurse src` → [src], none named → []), or null when this is not one. */
function listed({ argv }, ps) {
  if (!LISTERS.has(argv[0]) && !(ps && (argv[0] === 'ls' || argv[0] === 'dir'))) return null;
  let recursive = false;
  const roots = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i];
    if (!/^-./.test(w)) roots.push(...w.split(',').filter(Boolean));
    else if (RECURSE.test(w) || /^-depth$/i.test(w)) { recursive = true; if (!RECURSE.test(w)) i += 1; }
    else if (PS_VALUED.test(w)) i += 1;
  }
  return recursive ? roots : null;
}

/** rsync --delete removes whatever the source does not have; `-n` only reports. A rebuildable destination can be made again. */
const syncDeletes = ({ name, argv }) => name === 'rsync' && argv.some((w) => /^--del(?:ete[\w-]*)?$/.test(w)) && !dryRun(argv) && !letters(argv).includes('n') && !harmless(operands(argv.slice(1)).at(-1) ?? '');

/** Cloud storage: a recursive remove, a bucket removal, or a sync that deletes — not the removal of one object. */
function storageDeletes({ name, sub, rest }) {
  if (name === 'aws') return sub === 's3' && !flag(rest, '--dryrun') && (rest[0] === 'rb' || (rest[0] === 'rm' && flag(rest, '--recursive')) || (rest[0] === 'sync' && flag(rest, '--delete')));
  if (name === 'gsutil') return sub === 'rb' || (sub === 'rm' && /[rR]/.test(letters(rest))) || (sub === 'rsync' && letters(rest).includes('d') && !letters(rest).includes('n'));
  return name === 'gcloud' && sub === 'storage' && rest[0] === 'rm' && (/[rR]/.test(letters(rest)) || flag(rest, '--recursive'));
}

/** dd onto a device node — not onto the ones that are only sinks and streams. */
const DISK = /^of=\/dev\/(?!(?:null|zero|full|stdout|stderr|tty|u?random)$|fd\/|shm\/|pts\/)/;

/** gcloud and az name the action last in a path of plain words: `gcloud compute instances delete x`, `az group delete -n x`. */
function cloudDeletes({ sub, rest }) {
  if (/^delete(?:-[\w-]+)?$/.test(sub)) return true;
  for (const w of rest) { if (/^-./.test(w)) return false; if (/^delete(?:-[\w-]+)?$/.test(w)) return true; }
  return false;
}

const DESTRUCTIVE_SQL = /\b(?:drop\s+(?:table|database|schema|collection)\b|drop\s*\(\s*\)|truncate\s+\w|flushall\b|flushdb\b|dropDatabase\b)/i;
/** DROP, TRUNCATE, or a DELETE with no WHERE in its statement. */
const destroysData = (sql) => DESTRUCTIVE_SQL.test(sql) || (/\bdelete\s+from\b/i.test(sql) && sql.split(';').some((st) => /\bdelete\s+from\b/i.test(st) && !/\bwhere\b/i.test(st)));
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
  { id: 'recursive-delete', tools: set('dd mkfs'), why: 'Overwrites a whole disk or partition.', test: (c) => c.name !== 'dd' || c.argv.some((w) => DISK.test(w)) },
  { id: 'merge-pr', tools: set('gh'), why: 'Merges a pull request into its base branch.', test: (c) => c.name === 'gh' && c.sub === 'pr' && operands(c.rest, c.valued)[0] === 'merge' },
  { id: 'publish', tools: set('npm pnpm yarn cargo twine gh docker'), why: 'Publishes a package, image or release to the outside world.',
    test: (c) => (((c.sub === 'publish' && ['npm', 'pnpm', 'yarn', 'cargo'].includes(c.name)) || (c.name === 'yarn' && c.sub === 'npm' && c.rest[0] === 'publish')) && !dryRun(c.rest))
      || (c.name === 'twine' && c.sub === 'upload') || (c.name === 'gh' && c.sub === 'release' && operands(c.rest, c.valued)[0] === 'create')
      || (c.name === 'docker' && (c.sub === 'push' || (c.sub === 'image' && c.rest[0] === 'push'))) },
  { id: 'infra-destroy', tools: set('terraform tofu pulumi kubectl helm docker gcloud az aws'), why: 'Deletes live infrastructure.',
    test: (c) => (['terraform', 'tofu', 'pulumi'].includes(c.name) && (c.sub === 'destroy' || (c.sub !== 'plan' && flag(c.rest, '-destroy', '--destroy'))))
      || (c.name === 'kubectl' && c.sub === 'delete' && !dryRun(c.rest)) || (c.name === 'helm' && ['uninstall', 'delete', 'del', 'un'].includes(c.sub) && !dryRun(c.rest))
      || (c.name === 'docker' && (c.sub === 'system' || c.sub === 'volume') && operands(c.rest)[0] === 'prune')
      || ((c.name === 'gcloud' || c.name === 'az') && cloudDeletes(c))
      || (c.name === 'aws' && /^(?:(?:batch-)?delete-|terminate-instances$)/.test(c.rest[0] ?? '') && !dryRun(c.rest)) },
  // The statement can stand among the client's own words, in a heredoc or here-string, or come down a pipe.
  { id: 'drop-data', tools: new Set([...DB_CLIENTS, ...DB_CARRIERS]), why: 'Deletes data.',
    test: (c) => (DB_CLIENTS.has(c.name) || carriesClient(c.argv)) && (destroysData(c.raw) || destroysData(c.stdin) || destroysData(c.piped)) },
];
const GATED_TOOLS = new Set(SHELL_RULES.flatMap((r) => [...r.tools]));
/** The name the rules know a command by: every `mkfs.<type>` is mkfs. */
const ruleName = (name = '') => (name.startsWith('mkfs.') ? 'mkfs' : name);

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
    // The command whose output is piped into the next one, and the recursive listing further up that pipeline —
    // kept twice: for the commands of the line, and for those inside an argument.
    const feeder = [null, null];
    const listing = [null, null];
    for (const seg of splitCommand(command, { shell: ps ? 'powershell' : 'posix' })) {
      const k = seg.sub ? 1 : 0;
      const from = feeder[k];
      // A script block's commands are read before the command they are handed to: the pipeline that feeds that command is still the open one.
      const roots = from ? listing[k] : k === 1 && feeder[0] ? listing[0] : null;
      feeder[k] = seg.sep === '|' ? seg : null;
      listing[k] = feeder[k] ? listed(seg, ps) ?? roots : null;
      const known = ruleName(seg.argv[0]);
      if (!GATED_TOOLS.has(known)) continue;
      const c = parse(seg, from, roots);
      for (const rule of SHELL_RULES) if (rule.tools.has(known) && !off.has(rule.id) && rule.test(c)) return { id: rule.id, why: rule.why, segment: seg.raw };
    }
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
