// An account (칸) is one Claude config folder, the folder a `--root` names. Its id is the first 8 hex digits of the hash
// of that folder's one spelling: canonicalPath's, folded to lower case on Windows, where a folder's name has no case of
// its own (D54, D69). canonicalPath splits at `\` off Windows too, so `/x/a\b` and `/x/a/b` are one spelling. An
// account's name and kind are the desk's, not this file's; this file only sets a declaration read from disk beside the
// last record of one in the journal (declarationFacts). Two folders whose ids meet are no account at all: the caller
// says which two.
//
// Pure: no input or output, no clock. `win` comes from the caller (the store passes `process.platform === 'win32'`);
// `hash` too, where it has its own: it must give what node:crypto's SHA-256 gives over the text's UTF-16LE bytes, as the
// default, redact.js's sha256, does.
import { canonicalPath } from './pathpolicy.js';
import { sha256 } from './redact.js';
import { textParam } from './pilot/record.js';

/** An account id: 8 lowercase hex digits. src/store/state.js keeps a copy (ACCOUNT_ID) that a test holds the same. */
export const PARTITION_ID = /^[0-9a-f]{8}$/;
/** What a person may declare an account to be. */
export const PARTITION_KINDS = Object.freeze(['personal', 'work']);
/** An account nobody has declared is taken as work: the cautious side. */
export const DEFAULT_KIND = 'work';

/**
 * A folder's one spelling: canonicalPath's `abs`, in lower case when `win`.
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

/** The actions of a person's line that declare an account or confirm a declaration read from disk. */
const DECLARING = Object.freeze(['declare', 'confirm_partition']);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Whether a journal line is a record of a declaration: a person's line whose action declares an account or confirms one
 * read from disk, with a seq. What declarationFacts sets beside the disk; the store looks for the last one with it.
 * @param {unknown} line @returns {boolean}
 */
export function declaring(line) {
  return line?.kind === 'human' && DECLARING.includes(line.choice?.action) && Number.isSafeInteger(line.seq);
}

/**
 * A declaration read from disk set beside the last record of one in the journal: the person's line, of those whose
 * action is `declare` or `confirm_partition`, with the largest seq. Its kind is `same` where the record's
 * `choice.params.kind` is the one on disk, else `changed`. Its name is `same` where both are none, `changed` where one
 * is, and otherwise `same` only where the record's name hash (textParam's sha) is that of the name on disk: the journal
 * holds a name's masked head, length and hash, never the name, so only hashes are compared. With no such record, or a
 * chain that broke, nothing is recorded that can be believed: both are `unrecorded`. Nothing declared on disk is
 * nothing to set beside a record: null.
 * @param {{disk:{name:string|null, declared:string|null}|null, lines:object[], broken?:boolean}} o lines: journal lines
 *   to look among (the store hands over the last record, PilotJournal#lastWhere's); broken counts only when `true`
 * @returns {{kind:'same'|'changed'|'unrecorded', name:'same'|'changed'|'unrecorded'}|null}
 */
export function declarationFacts({ disk, lines, broken = false }) {
  if ((disk?.declared ?? null) === null) return null;
  let last = null;
  for (const line of Array.isArray(lines) ? lines : []) {
    if (!declaring(line)) continue;
    if (last === null || line.seq > last.seq) last = line;
  }
  if (broken === true || last === null) return { kind: 'unrecorded', name: 'unrecorded' };
  const params = isObject(last.choice.params) ? last.choice.params : {};
  const was = isObject(params.name) ? params.name : null;
  const now = typeof disk.name === 'string' ? disk.name : null;
  let name;
  if (was === null || now === null) name = was === now ? 'same' : 'changed';
  else name = was.sha === textParam(now).sha ? 'same' : 'changed';
  return { kind: params.kind === disk.declared ? 'same' : 'changed', name };
}
