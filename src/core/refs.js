// What one record of the tower calls another by: a reference, one text that says the kind of the object and then its id
// (`approval:<id>`). What cannot be written whole is no reference, and the makers give null for it: nothing is cut or
// masked, because an id that lost a piece names something else. The same object said the same way is always the same
// text, so references are compared as texts. Two things a text leaves open: a session whose account is not known may be
// one written with its account, and a pull request does not say its host.
//
// A journal line's `trigger.ref` is an id with no kind before it, or in a direction's line what the direction covers
// (`all` or `project:<key>`, src/server/routes/pilot.js), so it is not for parseRef: refOfTrigger reads it by the
// trigger's kind.
//
// Nothing calls parseRef yet. It is here because the decision journal, which these texts are for, is a hash chain: how a
// reference is spelled cannot be mended in a line already written. That one can be read back whole is therefore held by
// a test (test/unit/refs.test.js) from the start.
//
// Pure, and it loads nothing. The forms of an id and of an account belong to other modules; the copies here are held the
// same by that test.

/**
 * How surely two things are linked, the surest first. 'observed': a record says it, by an id or by its place in that
 * record. 'order': one came after the other, and no more is known. 'inferred': guessed from a text, a time or a path.
 */
export const LINK_GRADES = Object.freeze(['observed', 'order', 'inferred']);
/** The kinds of object a reference names. */
export const REF_KINDS = Object.freeze(['session', 'approval', 'directive', 'stop', 'pr']);
/** The longest text parseRef reads; every reference the makers give is shorter. */
export const REF_MAX = 280;

const ACCOUNT = /^[0-9a-f]{8}$/;   // partition.js's PARTITION_ID
const REPO = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/;
const NUMBER = /^[1-9][0-9]{0,15}$/;
const PULL_URL = /^https?:\/\/[^/?#\s]+\/([^/?#\s]+\/[^/?#\s]+)\/pull\/[1-9][0-9]*(?:[/?#]|$)/;

/** src/store/state.js's isSafeId, which src/core does not load. */
const isId = (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id) && !id.includes('..');
const idRef = (kind, id) => (isId(id) ? `${kind}:${id}` : null);

/**
 * A session: `session:<id>@<account>`, or `session:<id>` where the account is not known. One id under two config
 * folders is two sessions.
 * @param {string} id @param {string|null} [account] an account given and not of its form is no reference, not the form without one
 * @returns {string|null}
 */
export function sessionRef(id, account = null) {
  const ref = idRef('session', id);
  if (ref === null || account === null) return ref;
  return typeof account === 'string' && ACCOUNT.test(account) ? `${ref}@${account}` : null;
}
/** An approval request. @param {string} id @returns {string|null} */
export const approvalRef = (id) => idRef('approval', id);
/** A directive. @param {string} id @returns {string|null} */
export const directiveRef = (id) => idRef('directive', id);
/** A stop. @param {string} id @returns {string|null} */
export const stopRef = (id) => idRef('stop', id);

/** Whether a text is a repository as a reference names one: `owner/name`, and neither of them a dot or two. */
const isRepo = (repo) => {
  const m = typeof repo === 'string' ? REPO.exec(repo) : null;
  return m !== null && ![m[1], m[2]].some((name) => name === '.' || name === '..');
};

/**
 * A pull request: its repository, in lower case, and its number. It does not say the host.
 * @param {{repo?:string|null, number?:number|null}|null} pr repo: `owner/name` @returns {string|null}
 */
export function prRef(pr) {
  const { repo, number } = pr ?? {};
  // Matched before it is lowered: lower case turns the Kelvin sign (U+212A) into a plain k.
  return isRepo(repo) && Number.isSafeInteger(number) && number > 0 ? `pr:${repo.toLowerCase()}#${number}` : null;
}

/**
 * The repository a record of a pull request names: its `repo`, else the one in the pull request's address
 * (`https://<host>/<owner>/<name>/pull/<number>`), as written there; null when neither names one.
 * @param {{repo?:string|null, url?:string|null}} [record] @returns {string|null} `owner/name`
 */
export function repoOf({ repo, url } = {}) {
  if (isRepo(repo)) return repo;
  const m = typeof url === 'string' ? PULL_URL.exec(url) : null;
  return m && isRepo(m[1]) ? m[1] : null;
}

/**
 * A reference taken apart, or null for any text the makers do not give: what was read is made again and must be the
 * same text.
 * @param {string} text
 * @returns {{kind:'session', id:string, account:string|null} | {kind:'approval'|'directive'|'stop', id:string} | {kind:'pr', repo:string, number:number} | null}
 */
export function parseRef(text) {
  if (typeof text !== 'string' || text.length > REF_MAX) return null;
  const kind = REF_KINDS.find((k) => text.startsWith(`${k}:`));
  if (kind === undefined) return null;
  const rest = text.slice(kind.length + 1);
  if (kind === 'session') {
    const at = rest.indexOf('@');
    const [id, account] = at < 0 ? [rest, null] : [rest.slice(0, at), rest.slice(at + 1)];
    return sessionRef(id, account) === text ? { kind, id, account } : null;
  }
  if (kind === 'pr') {
    const hash = rest.indexOf('#');
    const digits = rest.slice(hash + 1);
    if (hash < 0 || !NUMBER.test(digits)) return null;
    const [repo, number] = [rest.slice(0, hash), Number(digits)];
    return prRef({ repo, number }) === text ? { kind, repo, number } : null;
  }
  return idRef(kind, rest) === text ? { kind, id: rest } : null;
}

/**
 * The reference to what a journal line's decision touched, by the kind of its trigger. A gauge's, an account's or a
 * direction's line names it elsewhere (`partition`, `choice.params`), so there is none for it.
 * @param {{kind?:string|null, sessionId?:string|null, ref?:string|null}|null} trigger the line's
 * @param {string|null} [account] the line's account, for a session's reference @returns {string|null}
 */
export function refOfTrigger(trigger, account = null) {
  switch (trigger?.kind) {
    case 'approval': return approvalRef(trigger.ref);
    case 'directive': return directiveRef(trigger.ref);
    case 'stop': return stopRef(trigger.ref);
    case 'northstar': return sessionRef(trigger.sessionId, account);
    default: return null;
  }
}
