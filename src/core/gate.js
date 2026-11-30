// The approval gate's rule book: which tool calls are hard to undo and deserve a human look first.
// A list of known-dangerous spellings, not a sandbox — anything not listed passes.
import { splitCommand } from './shell.js';

const REBUILDABLE = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'coverage', '.cache', '.next', '.nuxt', '.turbo', '.parcel-cache', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.venv', 'venv', 'tmp', '.tmp']);
const DB_CLIENT = /^(psql|mysql|mariadb|sqlite3|sqlcmd|mongosh|mongo|redis-cli|bq|clickhouse-client|duckdb)\b/;
const DESTRUCTIVE_SQL = /\b(drop\s+(table|database|schema|collection)|truncate\s+table|delete\s+from\s+\w+\s*(;|"|'|$)|flushall|flushdb|dropDatabase)\b/i;

const shortFlags = (words) => words.filter((w) => /^-[A-Za-z]+$/.test(w)).join('').replace(/-/g, '');
const has = (words, ...names) => names.some((n) => words.includes(n) || words.some((w) => w.startsWith(`${n}=`)));
const operands = (words, skip) => words.slice(skip).filter((w) => !w.startsWith('-'));
const unquote = (s) => s.replace(/^(['"])(.*)\1$/, '$2');
const leaf = (p) => unquote(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
const scratch = (p) => /^(\/tmp\/|\/var\/tmp\/|\$TMPDIR|%TEMP%|\$env:TEMP)/i.test(unquote(p));

/** Raw operands (quotes kept) so paths and SQL can be inspected. */
const rawOperands = (seg) => seg.raw.split(/\s+/).slice(1).filter((w) => !w.startsWith('-'));

const RULES = [
  { id: 'force-push', why: '원격 이력을 덮어씁니다',
    test: (s, w) => w[0] === 'git' && w[1] === 'push' && (/f/.test(shortFlags(w)) || has(w, '--force', '--force-with-lease', '--force-if-includes', '--mirror') || operands(w, 2).some((x) => x.startsWith('+'))) },
  { id: 'delete-remote', why: '원격의 브랜치·저장소·릴리스를 지웁니다',
    test: (s, w) => (w[0] === 'git' && w[1] === 'push' && (has(w, '--delete', '-d') || operands(w, 2).some((x) => /^:[^:]/.test(x)))) || (w[0] === 'gh' && ['repo', 'release'].includes(w[1]) && w[2] === 'delete') },
  { id: 'discard-changes', why: '커밋하지 않은 변경이나 브랜치가 사라집니다',
    test: (s, w) => w[0] === 'git' && (
      (w[1] === 'reset' && has(w, '--hard')) || (w[1] === 'clean' && /f/.test(shortFlags(w))) || (w[1] === 'checkout' && (w.includes('--') || w.includes('.'))) ||
      (w[1] === 'restore' && !(has(w, '--staged', '-S') && !has(w, '--worktree', '-W'))) || (w[1] === 'stash' && ['drop', 'clear'].includes(w[2])) || (w[1] === 'branch' && /D/.test(shortFlags(w)))) },
  { id: 'recursive-delete', why: '파일을 되돌릴 수 없게 지웁니다',
    test: (s, w) => {
      const rm = w[0] === 'rm' && (/[rR]/.test(shortFlags(w)) || has(w, '--recursive')) && (/f/.test(shortFlags(w)) || has(w, '--force'));
      const ps = /^(Remove-Item|rm|ri|del|rd|rmdir)$/i.test(w[0]) && w.some((x) => /^-Recurse$/i.test(x)) ;
      const win = /^(rd|rmdir)$/i.test(w[0]) && w.some((x) => /^\/s$/i.test(x));
      if (!rm && !ps && !win) return false;
      const targets = rawOperands(s).filter((x) => !/^\/[sq]$/i.test(x));
      return targets.length === 0 || !targets.every((x) => REBUILDABLE.has(leaf(x)) || scratch(x));
    } },
  { id: 'merge-pr', why: '기본 브랜치에 병합합니다', test: (s, w) => w[0] === 'gh' && w[1] === 'pr' && w[2] === 'merge' },
  { id: 'publish', why: '패키지나 릴리스를 외부에 공개합니다',
    test: (s, w) => (['npm', 'pnpm', 'yarn', 'cargo'].includes(w[0]) && w[1] === 'publish') || (w[0] === 'twine' && w[1] === 'upload') || (w[0] === 'gh' && w[1] === 'release' && w[2] === 'create') || (w[0] === 'docker' && w[1] === 'push') },
  { id: 'infra-destroy', why: '운영 자원을 삭제합니다',
    test: (s, w) => (['terraform', 'tofu', 'pulumi'].includes(w[0]) && (w[1] === 'destroy' || has(w, '-destroy', '--destroy'))) || (w[0] === 'kubectl' && w[1] === 'delete') || (w[0] === 'helm' && ['uninstall', 'delete'].includes(w[1])) },
  { id: 'drop-data', why: '데이터를 삭제합니다', test: (s) => DB_CLIENT.test(s.text) && DESTRUCTIVE_SQL.test(s.raw) },
];

export const GATE_RULE_IDS = RULES.map((r) => r.id);

/**
 * @param {string} tool tool name (e.g. "Bash")
 * @param {object} input tool input
 * @param {{disable?:string[], extraRules?:{id:string, tool:string, pattern:string, flags?:string, why?:string}[]}} [cfg]
 * @returns {{id:string, why:string, segment:string}|null} the first rule that matches, with the exact text that matched
 */
export function gateCheck(tool, input, cfg = {}) {
  const off = new Set(cfg.disable ?? []);
  if (tool === 'Bash' || tool === 'PowerShell') {
    for (const seg of splitCommand(input?.command)) {
      for (const rule of RULES) {
        if (off.has(rule.id)) continue;
        if (rule.test(seg, seg.words)) return { id: rule.id, why: rule.why, segment: seg.raw };
      }
    }
  }
  for (const rule of cfg.extraRules ?? []) {
    if (off.has(rule.id)) continue;
    try {
      if (!new RegExp(`^(?:${rule.tool})$`).test(tool)) continue;
      const text = tool === 'Bash' || tool === 'PowerShell' ? String(input?.command ?? '') : JSON.stringify(input ?? {});
      if (new RegExp(rule.pattern, rule.flags ?? '').test(text)) return { id: rule.id, why: rule.why ?? '', segment: text.slice(0, 2000) };
    } catch { /* a malformed user rule is ignored rather than breaking every tool call */ }
  }
  return null;
}
