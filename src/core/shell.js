// Reads a shell command line the way a careful reviewer would: what actually runs (not what is
// merely quoted or fed through a heredoc), whether a check's exit status survives to the end, and
// whether the command changes project files. Heuristic by nature — it errs toward "not proven".
import { relPath } from './text.js';

const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;
const QUOTED = /"(?:\\.|[^"\\])*"|'[^']*'/g;
const OPERATORS = /(\|\||&&|;|\n|\|(?!\|)|&(?!&))/;
const PREFIXES = /^(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S*|sudo|time|nice|command|exec|npx|bunx|pnpm\s+(?:exec|dlx)|yarn\s+(?:exec|dlx)|uv\s+run|poetry\s+run)\s+)+/;

/**
 * Splits a command line into simple commands. Quoted text never splits and heredoc bodies are dropped.
 * @returns {{raw:string, text:string, words:string[], sep:string, heredoc:boolean}[]}
 *   raw: original text of the segment · text: quotes replaced by a placeholder, launcher prefixes removed
 */
export function splitCommand(command) {
  const quotes = [];
  let hadHeredoc = false;
  const flat = String(command ?? '')
    .replace(HEREDOC, (m) => { hadHeredoc = true; return m.slice(0, m.indexOf('\n')).replace(/<<-?\s*(['"]?)[A-Za-z_][A-Za-z0-9_]*\1/, ' \u0001HEREDOC '); })
    .replace(QUOTED, (m) => { quotes.push(m); return `\u0000${quotes.length - 1}\u0000`; })
    .replace(/\\\n/g, ' ')
    .replace(/(\d?)>&(\d|-)/g, '$1\u0002$2')
    .replace(/&>/g, '\u0003');
  const restore = (s) => s.replace(/\u0002/g, '>&').replace(/\u0003/g, '&>').replace(/\u0001HEREDOC/g, '<<EOF').replace(/\u0000(\d+)\u0000/g, (_, i) => quotes[Number(i)]);
  const parts = flat.split(OPERATORS);
  const out = [];
  for (let i = 0; i < parts.length; i += 2) {
    const piece = parts[i].trim();
    const sep = (parts[i + 1] ?? '').replace('\n', ';');
    if (!piece) { if (out.length && sep) out.at(-1).sep = out.at(-1).sep || sep; continue; }
    const plain = piece.replace(/\u0002/g, '>&').replace(/\u0003/g, '&>');
    const text = plain.replace(/\u0000\d+\u0000/g, '""').replace(/\u0001HEREDOC/g, '').replace(PREFIXES, '').trim();
    out.push({ raw: restore(piece), text, words: text.split(/\s+/).filter(Boolean), sep, heredoc: hadHeredoc && piece.includes('\u0001HEREDOC') });
  }
  return out;
}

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

function categoryOf(text) {
  for (const [category, patterns] of CATEGORY_RULES) if (patterns.some((re) => re.test(text))) return category;
  return 'other';
}

const MUTATORS = [
  /^sed\b.*\s-[a-zA-Z]*i/, /^perl\b.*\s-[a-zA-Z]*i/, /^(mv|cp|rm|touch|patch|truncate|ln)\b/, /^tee\b/,
  /^git\s+(checkout|restore|reset|apply|am|merge|rebase|pull|cherry-pick|revert|clean)\b/, /^git\s+stash\s+(pop|apply)\b/,
  /^(npm|pnpm|yarn|bun)\s+(install|ci|add|i|remove|uninstall|update|upgrade)\b/, /^(prettier|eslint|biome|ruff|black|gofmt|rustfmt)\b.*(--write|--fix|\s-w\b|\bformat\b)/, /^(black|gofmt\s+-w|rustfmt|cargo\s+fmt)\b/,
];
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
  const targets = [];
  for (const m of seg.raw.matchAll(REDIRECT)) { if (seg.raw[m.index - 1] !== '2' || !/^\s*&?\d?$/.test(m[1])) targets.push(m[1]); }
  const redirects = targets.filter((x) => !/^&?\d$/.test(unquote(x)));
  if (redirects.some((x) => !outsideProject(x, cwd))) return true;
  if (seg.heredoc && INTERPRETERS.test(seg.text)) return true;
  if (!MUTATORS.some((re) => re.test(seg.text))) return false;
  const operands = seg.raw.split(/\s+/).slice(1).filter((w) => !w.startsWith('-')).map(unquote);
  const paths = operands.filter((w) => /^(\/|[A-Za-z]:[\\/]|~)/.test(w));
  // File tools pointed only at absolute paths outside the project (scratch dirs) are not project changes.
  return !(/^(mv|cp|rm|touch|truncate|ln|tee|sed|perl)\b/.test(seg.text) && operands.length > 0 && paths.length === operands.filter((w) => !/^s?[/|#]/.test(w) || w.startsWith('/')).length && paths.every((x) => outsideProject(x, cwd)));
}

/**
 * @param {string} command @param {string} [cwd] session working directory, used to ignore scratch writes
 * @returns {{category:string, masked:boolean, mutating:boolean, segments:object[]}}
 *   masked: a check ran but its exit status is not the command's exit status (pipe, `|| true`, `;`, `&`)
 */
export function analyzeCommand(command, cwd = '') {
  const segments = splitCommand(command);
  let category = 'other';
  let at = -1;
  segments.forEach((seg, i) => {
    const c = categoryOf(seg.text);
    if (RANK.indexOf(c) < RANK.indexOf(category)) { category = c; at = i; }
  });
  let masked = false;
  if (VERIFYING.has(category)) {
    const pipefail = segments.slice(0, at).some((s) => /^set\s+(-[a-z]*o\s+pipefail|-o\s+pipefail)/.test(s.text));
    masked = segments.slice(at, -1).some((s) => (s.sep === '|' ? !pipefail : s.sep !== '&&')) || segments.at(-1).sep === '&';
  }
  return { category, masked, mutating: segments.some((s) => mutates(s, cwd)), segments };
}
