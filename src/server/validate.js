// The input checks the human routes call, and the pilot's routes call too once there are any, so that the two doors give
// the same refusals with the same status, words and code (D111). The desk keeps what its own records must hold (the
// delivery times and origins it knows, a text that is not blank, its length and count limits, the revision seen, an
// item's or a decision's state) by itself, but refuses in its own words and codes (bad_when, bad_origin, empty,
// too_long, item_limit, no_rev, stale, already_delivered…), and does not look at who may say what or whether the
// session is known (D31).
// `ctx` is the one a route is given (http.js run()); its HttpError and tooLong live inside http.js, so they come with it.
import { WHEN } from '../store/desk.js';
import { ORIGINS } from '../store/notes.js';
import { MAX_DIRECTION } from '../core/pilot/direction.js';

export const MAX_DIRECTIVE = 4000;
export const MAX_NORTH_STAR = 2000;

export function whenOf(ctx, value, fallback) {
  if (value === undefined) return fallback;
  if (!WHEN.includes(value)) throw new ctx.HttpError(400, `when must be one of ${WHEN.join(', ')}`, { code: 'bad_when' });
  return value;
}
export function itemText(ctx, value) {
  const text = String(value ?? '').trim();
  if (!text) throw new ctx.HttpError(400, 'directive text is empty');
  if (text.length > MAX_DIRECTIVE) throw ctx.tooLong(400, 'directive', MAX_DIRECTIVE);
  return text;
}
/** The words of a session's north star, trimmed. */
export function northStarText(ctx, value) {
  const text = String(value ?? '').trim();
  if (!text) throw new ctx.HttpError(400, 'north star text is empty');
  if (text.length > MAX_NORTH_STAR) throw ctx.tooLong(400, 'north star', MAX_NORTH_STAR);
  return text;
}
/** The words of an account's direction, the whole account's or a project's, trimmed. */
export function directionText(ctx, value) {
  const text = String(value ?? '').trim();
  if (!text) throw new ctx.HttpError(400, 'direction text is empty');
  if (text.length > MAX_DIRECTION) throw ctx.tooLong(400, 'direction', MAX_DIRECTION);
  return text;
}
/**
 * Whether a direction's save says it is made over a revision only shown (read from disk, confirmed by nobody), as a save
 * from an editor opened empty on it is: the desk then saves it only while that revision still is (409 direction_led).
 * True, or left out (false); anything else is refused, with no code: no surface sends it.
 */
export function shownIn(ctx, value) {
  if (value === undefined || value === false) return false;
  if (value === true) return true;
  throw new ctx.HttpError(400, 'shown is true, or left out');
}
/** The origins a person may give: all the desk keeps but the pilot's, which the pilot actor alone gives (D111). */
const PERSON_ORIGINS = Object.freeze(ORIGINS.filter((o) => o !== 'pilot'));
/**
 * Where an item's words came from. A person's body may say (no surface sends another: plain words, no code), and one
 * that says pilot is refused as before the pilot was an origin, in the same words; what it leaves out stays left out
 * (the desk's default). The pilot actor's words are the pilot's whatever its body says: left out, pilot; anything
 * else, pilot_origin — a pilot never makes its words more human (D57, D111).
 */
export function originIn(ctx, value) {
  if (ctx.actor?.kind === 'pilot') {
    if (value === undefined) return 'pilot';
    if (value !== 'pilot') throw new ctx.HttpError(400, 'the origin of the pilot\'s words is pilot', { code: 'pilot_origin' });
    return value;
  }
  if (value !== undefined && !PERSON_ORIGINS.includes(value)) throw new ctx.HttpError(400, `origin must be one of ${PERSON_ORIGINS.join(', ')}`);
  return value;
}
/**
 * The revision the human saw, from a body or a query string. Every change but a creation names one: a surface that
 * showed an older version of the words cannot act on the newer ones (409 stale, from the desk), and one that names
 * none is refused here (400 no_rev). `max`: the highest a revision of what the route acts on may be (a direction's,
 * DIRECTION_REV_MAX); one above it is none either.
 * @param {{max?:number}} [o]
 */
export function revIn(ctx, value, { max = Infinity } = {}) {
  const rev = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isInteger(rev) || rev < 1 || rev > max) throw new ctx.HttpError(400, 'say which revision you saw (rev)', { code: 'no_rev' });
  return rev;
}
/**
 * The revision the human saw of what a save replaces, from a body: 0 where there was none yet (a first save), so a
 * surface that saw nothing cannot write over what another saved meanwhile (409 stale, from the desk). Anything but a
 * whole number from 0 to `max` (as revIn takes it), also as a string, is refused in revIn's words (400 no_rev).
 * @param {{max?:number}} [o]
 */
export function seenRevIn(ctx, value, { max = Infinity } = {}) {
  const rev = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isInteger(rev) || rev < 0 || rev > max) throw new ctx.HttpError(400, 'say which revision you saw (rev)', { code: 'no_rev' });
  return rev;
}
/**
 * A session the tower shows under an id it does not use as a file name (a transcript named so): nothing can be kept
 * for it, and the page says why in its own words. `what` is what the route would do ("be pinned").
 */
export function safeId(ctx, id, what) {
  if (!ctx.isSafeId(id)) throw new ctx.HttpError(400, `this session id cannot ${what}`, { code: 'unsafe_id' });
  return id;
}
/** A session the tower knows, or 404 unknown_session. */
export function requireSession(ctx, id) {
  return ctx.requireSession(id);
}
