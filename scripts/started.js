// Tells a script that node was started with from one that another module imports. The scripts a person runs (scripts/ and
// test/measure/) export what their tests read, and do their work only when they are the one started.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The file at a path, by its real path; null when no file is there. */
const realFile = (p) => { try { return fs.statSync(p).isFile() ? fs.realpathSync(p) : null; } catch { return null; } };

/**
 * Whether the module at `url` (its import.meta.url) is the script that was started, by whatever path. Node loads a script
 * by its real path, so the two real paths are compared: one started through a symbolic link or a Windows junction is typed
 * by another. So is one typed without its .js, which Node completes even when a folder has that name.
 * @param {string} url @param {string|undefined} [typed] the script's path as node was given it @returns {boolean}
 */
export function startedItself(url, typed = process.argv[1]) {
  const file = typed ? realFile(typed) ?? realFile(`${typed}.js`) : null;
  return file !== null && file === realFile(fileURLToPath(url));
}
