// The approval gate's rule book: which tool calls are hard to undo and deserve a human look first.
// A list of known-dangerous spellings, not a sandbox — anything not listed passes.
// Rules read a command's real words (argv), never its text: `git push "--force"` is a force push,
// `git commit -m "git push --force"` is not.
import { splitCommand } from './shell.js';

const set = (names) => new Set(names.split(' '));
const REBUILDABLE = set('node_modules dist build out target coverage .cache .next .nuxt .turbo .parcel-cache __pycache__ .pytest_cache .mypy_cache .ruff_cache .venv venv tmp .tmp');
const DB_CLIENTS = set('psql mysql mariadb sqlite3 sqlcmd mongosh mongo redis-cli bq clickhouse-client duckdb');
const DELETERS = set('rm remove-item ri del erase rd rmdir');            // rm, and Remove-Item with its PowerShell and cmd spellings
const CMD_BUILTINS = set('del erase rd rmdir');                            // these take /s /q switches
const MCP_VERBS = set('delete remove destroy drop merge force publish deploy purge truncate wipe');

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
}));
const NONE = new Set();

/** The tool, its subcommand and the words after it — whatever options came before the subcommand. */
function parse(seg) {
  const { argv } = seg;
  const valued = GLOBAL_VALUES.get(argv[0]) ?? NONE;
  let i = 1;
  while (i < argv.length && /^[-+]./.test(argv[i])) i += valued.has(argv[i]) ? 2 : 1;
  return { name: argv[0], sub: argv[i] ?? '', rest: argv.slice(i + 1), argv, raw: seg.raw };
}

/** Letters of the single-dash flag clusters: `-uf -n` → "ufn". */
const letters = (rest) => { let s = ''; for (const w of rest) { if (w === '--') break; if (/^-[A-Za-z]+$/.test(w)) s += w.slice(1); } return s; };
const flag = (rest, ...names) => rest.some((w) => names.some((n) => w === n || w.startsWith(`${n}=`)));
/** Words that are not options (nor an option's value, when `valued` says which options take one). */
const operands = (rest, valued = NONE) => { const out = []; for (let i = 0; i < rest.length; i += 1) { if (!/^-./.test(rest[i])) out.push(rest[i]); else if (valued.has(rest[i])) i += 1; } return out; };
/** `--dry-run`, `--dry-run=client`: the tool only reports what it would do. */
const dryRun = (rest) => rest.some((w) => w === '--dry-run' || (w.startsWith('--dry-run=') && !/=(none|false|0)$/i.test(w)));
const pushes = (c) => c.name === 'git' && c.sub === 'push' && !dryRun(c.rest) && !letters(c.rest).includes('n');   // git push -n is a dry run
const GH = GLOBAL_VALUES.get('gh');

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
const PS_VALUED = /^-(ea|erroraction|wa|warningaction|ev|errorvariable|include|exclude|filter|stream|credential)$/i;

function recursiveDelete({ name, argv }) {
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
  return recursive && (targets.length === 0 || !targets.every(harmless));
}

function findDeletes(argv) {
  let i = 1;
  while (i < argv.length && /^-[HLP]$/.test(argv[i])) i += 1;
  const roots = [];
  while (i < argv.length && !/^[-(!]/.test(argv[i])) { roots.push(argv[i]); i += 1; }
  const removes = argv.some((w, k) => k >= i && (w === '-delete' || (/^-(exec|execdir|ok|okdir)$/.test(w) && /^(.*[\\/])?(rm|rmdir|unlink|shred)$/.test(argv[k + 1] ?? ''))));
  return removes && (roots.length === 0 || !roots.every(harmless));
}

const DESTRUCTIVE_SQL = /\b(?:drop\s+(?:table|database|schema|collection)\b|truncate\s+\w|flushall\b|flushdb\b|dropDatabase\b)/i;
/** DROP, TRUNCATE, or a DELETE with no WHERE in its statement. */
const destroysData = (sql) => DESTRUCTIVE_SQL.test(sql) || (/\bdelete\s+from\b/i.test(sql) && sql.split(';').some((st) => /\bdelete\s+from\b/i.test(st) && !/\bwhere\b/i.test(st)));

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
 */
const SHELL_RULES = [
  { id: 'force-push', tools: set('git'), why: 'Overwrites history on the remote.',
    // git accepts any unambiguous prefix of a long option: --forc is --force
    test: (c) => pushes(c) && (letters(c.rest).includes('f') || c.rest.some((w) => /^--(for|mir)/.test(w)) || operands(c.rest).some((x) => x.startsWith('+'))) },
  { id: 'delete-remote', tools: set('git gh'), why: 'Deletes a branch, repository or release on the remote.',
    test: (c) => (pushes(c) && (flag(c.rest, '--delete') || letters(c.rest).includes('d') || operands(c.rest).some((x) => /^:[^:]/.test(x))))
      || (c.name === 'gh' && (c.sub === 'repo' || c.sub === 'release') && operands(c.rest, GH)[0] === 'delete')
      || (c.name === 'gh' && c.sub === 'api' && c.rest.some((w, i) => /^(-X|--method=)delete$/i.test(w) || (/^(-X|--method)$/.test(w) && /^delete$/i.test(c.rest[i + 1] ?? '')))) },
  { id: 'discard-changes', tools: set('git'), why: 'Uncommitted changes or a branch would be lost.', test: discards },
  { id: 'recursive-delete', tools: new Set([...DELETERS, 'find', 'rimraf']), why: 'Deletes files in a way that cannot be undone.', test: recursiveDelete },
  { id: 'merge-pr', tools: set('gh'), why: 'Merges a pull request into its base branch.', test: (c) => c.name === 'gh' && c.sub === 'pr' && operands(c.rest, GH)[0] === 'merge' },
  { id: 'publish', tools: set('npm pnpm yarn cargo twine gh docker'), why: 'Publishes a package, image or release to the outside world.',
    test: (c) => (((c.sub === 'publish' && ['npm', 'pnpm', 'yarn', 'cargo'].includes(c.name)) || (c.name === 'yarn' && c.sub === 'npm' && c.rest[0] === 'publish')) && !dryRun(c.rest))
      || (c.name === 'twine' && c.sub === 'upload') || (c.name === 'gh' && c.sub === 'release' && operands(c.rest, GH)[0] === 'create')
      || (c.name === 'docker' && (c.sub === 'push' || (c.sub === 'image' && c.rest[0] === 'push'))) },
  { id: 'infra-destroy', tools: set('terraform tofu pulumi kubectl helm docker'), why: 'Deletes live infrastructure.',
    test: (c) => (['terraform', 'tofu', 'pulumi'].includes(c.name) && (c.sub === 'destroy' || (c.sub !== 'plan' && flag(c.rest, '-destroy', '--destroy'))))
      || (c.name === 'kubectl' && c.sub === 'delete' && !dryRun(c.rest)) || (c.name === 'helm' && ['uninstall', 'delete', 'del', 'un'].includes(c.sub) && !dryRun(c.rest))
      || (c.name === 'docker' && (c.sub === 'system' || c.sub === 'volume') && operands(c.rest)[0] === 'prune') },
  { id: 'drop-data', tools: DB_CLIENTS, why: 'Deletes data.', test: (c) => destroysData(c.raw) },
];
const GATED_TOOLS = new Set(SHELL_RULES.flatMap((r) => [...r.tools]));

/** An MCP tool is judged by what it is called: `mcp__github__delete_repository` → delete, repository. */
const MCP_RULE = { id: 'mcp-destructive', why: 'The name of this tool says it deletes, merges, publishes or deploys something.',
  test: (tool) => tool.slice(tool.lastIndexOf('__') + 2).split(/[_\-.\s]+|(?<=[a-z0-9])(?=[A-Z])/).some((w) => MCP_VERBS.has(w.toLowerCase())) };

export const GATE_RULE_IDS = [...SHELL_RULES.map((r) => r.id), MCP_RULE.id];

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
    for (const seg of splitCommand(command, { shell: name === 'PowerShell' ? 'powershell' : 'posix' })) {
      if (!GATED_TOOLS.has(seg.argv[0])) continue;
      const c = parse(seg);
      for (const rule of SHELL_RULES) if (rule.tools.has(c.name) && !off.has(rule.id) && rule.test(c)) return { id: rule.id, why: rule.why, segment: seg.raw };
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
