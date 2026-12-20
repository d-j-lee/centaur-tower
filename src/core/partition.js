// An account (칸) is one Claude config folder, the folder a `--root` names (design 811). Its id is the first 8 hex digits
// of the hash of that folder's one spelling: canonicalPath's, folded to lower case on Windows, where a folder's name has
// no case of its own (D54, D69). An account's name and kind are the desk's, not this file's. Two folders whose ids meet
// are no account at all: the caller says which two (G12).
//
// Pure: no input or output, no clock. `win` comes from the caller (the store passes `process.platform === 'win32'`);
// `hash` too, where it has its own (the default is redact.js's sha256, which gives the same digest).
import { canonicalPath } from './pathpolicy.js';
import { sha256 } from './redact.js';

/** An account id: 8 lowercase hex digits. src/store/state.js keeps a copy (ACCOUNT_ID) that must stay the same. */
export const PARTITION_ID = /^[0-9a-f]{8}$/;
/** What a person may declare an account to be. */
export const PARTITION_KINDS = Object.freeze(['personal', 'work']);
/** An account nobody has declared is taken as work: the cautious side. */
export const DEFAULT_KIND = 'work';

/**
 * A folder's one spelling: canonicalPath's `abs`, in lower case when `win`. P3 keys a project's direction on it too.
 * @param {string} p @param {{win?:boolean}} [o] @returns {string|null} null for what is not an absolute path, or one canonicalPath refuses
 */
export function pathKey(p, { win = true } = {}) {
  const c = canonicalPath(p, { win });
  if (!c.ok) return null;
  return win ? c.abs.toLowerCase() : c.abs;
}

/**
 * The account id of a config folder: the first 8 characters of `hash(pathKey(root))`.
 * @param {string} root @param {{win?:boolean, hash?:(text:string)=>string}} [o] @returns {string|null} null where pathKey is
 */
export function partitionId(root, { win = true, hash = sha256 } = {}) {
  const key = pathKey(root, { win });
  return key === null ? null : hash(key).slice(0, 8);
}

/**
 * The accounts of the config folders given, in the order given. A folder given again (in any spelling of it) is the
 * account of its first spelling; what is not a folder is none. Two folders of different spellings whose ids meet are
 * both left out, and every later one is paired in `collisions` with the first folder of that id.
 * @param {string[]} roots @param {{win?:boolean, hash?:(text:string)=>string}} [o]
 * @returns {{list:{id:string, root:string}[], collisions:[string, string][]}}
 */
export function partitionsOf(roots, { win = true, hash = sha256 } = {}) {
  const keys = new Set();
  const byId = new Map();                                       // id → { root, met }: the first folder of that id
  const collisions = [];
  for (const root of Array.isArray(roots) ? roots : []) {
    const key = pathKey(root, { win });
    if (key === null || keys.has(key)) continue;
    keys.add(key);
    const id = hash(key).slice(0, 8);
    const first = byId.get(id);
    if (!first) { byId.set(id, { root, met: false }); continue; }
    first.met = true;
    collisions.push([first.root, root]);
  }
  const list = [...byId].filter(([, f]) => !f.met).map(([id, f]) => ({ id, root: f.root }));
  return { list, collisions };
}

/**
 * The account a config folder is in: its id, only when `list` (partitionsOf's) holds that id for that same folder — a
 * folder whose id only meets a listed one's is in none.
 * @param {string} root @param {{id:string, root:string}[]} list @param {{win?:boolean, hash?:(text:string)=>string}} [o]
 * @returns {string|null}
 */
export function partitionOfRoot(root, list, { win = true, hash = sha256 } = {}) {
  const key = pathKey(root, { win });
  if (key === null || !Array.isArray(list)) return null;
  const id = hash(key).slice(0, 8);
  return list.some((p) => p?.id === id && pathKey(p.root, { win }) === key) ? id : null;
}
