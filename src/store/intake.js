// The intake on disk: sessions/<id>/intake.json in the state directory, written by `centaur statusline` and read by the
// index (src/core/intake.js says what it holds). For display only, like the glance (D44): no hook, gate or delivery
// path reads it, and nothing in it is the human's word.
import { checkIntake, intakeDue } from '../core/intake.js';
import { isSafeId } from './state.js';

export const INTAKE_FILE = 'intake';

/**
 * The intake last written for a session, checked, or null.
 * @param {import('./state.js').State} state @param {string} sessionId
 */
export function readIntake(state, sessionId) {
  if (!isSafeId(sessionId)) return null;
  try { return checkIntake(state.read(sessionId, INTAKE_FILE)); } catch { return null; }
}

/**
 * Writes a session's intake when it is due (intakeDue): at most once per 5 s while it changes, at once when the
 * context window or the pull request did, and with nothing new only once the transcript moved on past it. Atomic and
 * private to its owner (State.write).
 * @param {import('./state.js').State} state @param {string} sessionId @param {object} record intakeOf().record
 * @param {{now:number, changedAt?:number|null}} opts changedAt: when the session's transcript last changed, if known
 * @returns {'written'|'same'|'refused'} refused: not a session id that is safe as a file name, or not a record
 */
export function writeIntake(state, sessionId, record, { now, changedAt = null }) {
  if (!isSafeId(sessionId)) return 'refused';
  const next = checkIntake({ ...record, at: now });
  if (!next) return 'refused';
  if (!intakeDue(readIntake(state, sessionId), next, now, { changedAt })) return 'same';
  state.write(sessionId, INTAKE_FILE, next);
  return 'written';
}
