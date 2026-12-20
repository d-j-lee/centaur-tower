// The input checks the human routes call, and the pilot's routes call too once there are any, so that the two doors give
// the same refusals with the same status, words and code (D111). The desk does not check what a route hands it (D31):
// the routes do, here.
// `ctx` is the one a route is given (http.js run()); its HttpError and tooLong live inside http.js, so they come with it.
import { WHEN } from '../store/desk.js';
import { ORIGINS } from '../store/notes.js';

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
/** The origins a person may give: all the desk keeps but the pilot's, which the pilot actor alone gives (D111). */
const PERSON_ORIGINS = Object.freeze(ORIGINS.filter((o) => o !== 'pilot'));
/**
 * Where an item's words came from, when the body says (no surface sends another: plain words, no code). A person who
 * says pilot is refused as before the pilot was an origin, in the same words; only the pilot actor's call takes it.
 */
export function originIn(ctx, value) {
  const known = ctx.actor?.kind === 'pilot' ? ORIGINS : PERSON_ORIGINS;
  if (value !== undefined && !known.includes(value)) throw new ctx.HttpError(400, `origin must be one of ${known.join(', ')}`);
  return value;
}
/**
 * The revision the human saw, from a body or a query string. Every change but a creation names one: a surface that
 * showed an older version of the words cannot act on the newer ones (409 stale, from the desk), and one that names
 * none is refused here (400 no_rev).
 */
export function revIn(ctx, value) {
  const rev = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isInteger(rev) || rev < 1) throw new ctx.HttpError(400, 'say which revision you saw (rev)', { code: 'no_rev' });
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
