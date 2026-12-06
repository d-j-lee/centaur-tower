// Where Claude Code keeps a plugin's files: one copy per version under `<plugins root>/cache/<marketplace>/<plugin>/
// <version>`, the plugins root being ~/.claude/plugins or the directory CLAUDE_CODE_PLUGIN_CACHE_DIR names. Each update
// moves the path, so `centaur statusline --setup` warns of an entry that runs centaur from there and doctor checks one
// that does. Pure: paths in, a verdict out.

/**
 * Where a path in Claude Code's plugin cache starts its version directory: the cache under the default root
 * (`…/plugins/cache/`, ~/.claude/plugins) or under the root CLAUDE_CODE_PLUGIN_CACHE_DIR names. `{dir}`: that directory as
 * the path writes it, null when the path stops above it; null for a path in no cache. Either separator, as a path on
 * Windows may be written; a Windows path in any letter case.
 * @param {string} p @param {string|null} [cacheRoot]
 * @returns {{dir:string|null}|null}
 */
export function inPluginCache(p, cacheRoot = null) {
  const slashed = String(p ?? '').replaceAll('\\', '/');
  let from = -1;
  const own = /\/plugins\/cache\//.exec(slashed);
  if (own) from = own.index + own[0].length;
  else if (typeof cacheRoot === 'string' && cacheRoot) {
    const prefix = `${cacheRoot.replaceAll('\\', '/').replace(/\/+$/, '')}/cache/`;
    // A Windows path (a drive letter) names the same file in any letter case.
    const fold = /^[A-Za-z]:\//.test(prefix) || /^[A-Za-z]:\//.test(slashed) ? (x) => x.toLowerCase() : (x) => x;
    if (fold(slashed).startsWith(fold(prefix))) from = prefix.length;
  }
  if (from === -1) return null;
  const parts = slashed.slice(from).split('/');
  if (parts.length < 3 || parts.slice(0, 3).some((x) => !x)) return { dir: null };
  return { dir: String(p).slice(0, from + parts.slice(0, 3).join('/').length) };
}
