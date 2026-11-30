// Observed verification evidence: which checks actually ran, and whether code changed afterwards.
// This only reports what the transcript shows. It never judges whether the work is *correct*.

const RULES = [
  ['test', [
    /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|e2e|check)(:[\w-]+)?\b/, /\b(jest|vitest|mocha|ava|pytest|py\.test|rspec|phpunit|ctest|tox|nox)\b/,
    /\bplaywright\s+test\b/, /\bcypress\s+run\b/, /\bnode\s+(--[\w=-]+\s+)*--test\b/, /\bnode\s+\S*\btests?\b\S*/, /\bpython3?\s+-m\s+(pytest|unittest)\b/,
    /\b(go|cargo|dotnet|deno|bun|bazel|swift|mix|flutter)\s+(test|nextest)\b/, /\b(mvnw?|\.\/mvnw)\b.*\b(test|verify)\b/, /\b(gradlew?|\.\/gradlew)\b.*\b(test|check)\b/,
    /\bmake\s+(test|check)\b/,
  ]],
  ['typecheck', [/\btsc\b/, /\b(mypy|pyright)\b/, /\bcargo\s+check\b/, /\b(npm|pnpm|yarn|bun)\s+run\s+(typecheck|type-check|types)\b/]],
  ['lint', [/\b(eslint|biome|ruff|flake8|pylint|golangci-lint|stylelint|shellcheck)\b/, /\bcargo\s+clippy\b/, /\bgo\s+vet\b/, /\bprettier\b.*--check\b/, /\b(npm|pnpm|yarn|bun)\s+run\s+lint\b/, /\bmake\s+lint\b/]],
  ['build', [/\b(npm|pnpm|yarn|bun)\s+run\s+build\b/, /\b(vite|webpack|rollup|esbuild|next|nuxt)\s+build\b/, /\b(cargo|go|dotnet|docker|swift)\s+build\b/, /\bmake(\s+(build|all))?\s*$/, /\b(gradlew?|\.\/gradlew)\b.*\b(build|assemble)\b/, /\b(mvnw?|\.\/mvnw)\b.*\b(package|compile)\b/]],
  ['git', [/(^|&&|;|\|)\s*(git|gh)\s/]],
  ['install', [/\b(npm|pnpm|yarn|bun)\s+(install|ci|add|i)\b/, /\bpip3?\s+install\b/, /\buv\s+(pip|sync|add)\b/, /\bcargo\s+add\b/, /\bgo\s+get\b/, /\b(apt|apt-get|brew|dnf|winget|choco)\s+install\b/]],
];

export const VERIFYING = new Set(['test', 'typecheck', 'lint', 'build']);

/** @returns {'test'|'typecheck'|'lint'|'build'|'git'|'install'|'other'} */
export function classifyCommand(cmd) {
  const text = String(cmd ?? '');
  for (const [category, patterns] of RULES) if (patterns.some((re) => re.test(text))) return category;
  return 'other';
}

/**
 * @returns {{state:'na'|'none'|'failing'|'stale'|'verified', last:object|null, editsAfter:number, runs:object[]}}
 *  na: nothing was edited · none: edits but no check observed · failing: the latest check failed ·
 *  stale: a check passed but files were edited afterwards · verified: the latest check passed after the last edit.
 */
export function evidenceFor(session) {
  const runs = session.commands.filter((c) => VERIFYING.has(c.category) && c.ok !== null && !c.background);
  const edits = session.editLines;
  if (!edits.length) return { state: 'na', last: runs.at(-1) ?? null, editsAfter: 0, runs };
  const last = runs.at(-1) ?? null;
  if (!last) return { state: 'none', last: null, editsAfter: edits.length, runs };
  const editsAfter = edits.filter((line) => line > last.line).length;
  if (!last.ok) return { state: 'failing', last, editsAfter, runs };
  return { state: editsAfter ? 'stale' : 'verified', last, editsAfter, runs };
}
