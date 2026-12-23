// The oldest Node.js Centaur is tested on, and what a command a person starts says first on an older one. A module of its
// own that loads nothing: the command line asks it before it loads what it starts.

/** The oldest line CI runs, and the floor of `engines` (D59). */
export const NODE_MIN = 22;

/**
 * One line, its end included, when `version` is older than NODE_MIN; else null.
 * @param {string} [version] @returns {string|null}
 */
export function oldNodeLine(version = process.versions.node) {
  return Number(version.split('.')[0]) < NODE_MIN ? `centaur: Node.js ${version} is older than ${NODE_MIN}, the oldest one Centaur is tested on. Starting anyway.\n` : null;
}
