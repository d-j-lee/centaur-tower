import os from 'node:os';
import path from 'node:path';

/** Claude Code's config root: CLAUDE_CONFIG_DIR, else ~/.claude. */
export function claudeRoot(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

/** Centaur's own state directory: CENTAUR_HOME, else ~/.centaur. */
export function centaurHome(env = process.env) {
  return env.CENTAUR_HOME || path.join(os.homedir(), '.centaur');
}
