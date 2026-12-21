// The human stops a session's turn from the tower (D85; ARCHITECTURE: 멈춤): the stop is armed on the desk, and the
// session's next hook point that asks the tower — every one does while the tower runs, whatever the session's inbox
// says — takes it and ends the turn. A restriction, like a directive: it runs while the tower can be reached beyond
// loopback too. Whether the session has a point to stop at is read from the same words the page's button is drawn from
// (web/js/delivery.js stopOf), so the button and these refusals never disagree. A stop armed and one taken back are
// each a person's line in the decision journal of the account the session is in (D113, noteHuman).
import { DeskError, ReadOnlyError } from '../../store/desk.js';
import { stopOf } from '../../../web/js/delivery.js';
import { HUMANS } from '../auth.js';
import { noteHuman } from './pilot.js';

const byOf = (ctx) => ctx.actor?.label || ctx.actor?.kind || null;

/**
 * Why this session cannot be stopped now, as the stop button's own reading of its row says, or null when it can: no
 * hook seen from it, nothing running that a hook point would come to (resting, background work only, a usage limit
 * that waits for Enter), or a question, a plan or a prompt answered in its terminal, before which no hook point comes.
 * One its hook holds at the tower's band for the human's answer (the row's `answering`, D91) can be stopped: the hook
 * waits on the tower there, so the stop settles that request and the hook ends the turn (C4, stop.where.band).
 * The status is the index's at this moment (it may be inferred); the human can always press Esc in the terminal.
 */
function refusalOf(row) {
  const said = stopOf(row);
  if (said === null) return 'nothing_to_stop';
  if (said.can) return null;
  return said.key === 'stop.nohook' ? 'no_hook' : 'waits_terminal';
}

/** @returns {Array<object>} */
export function routes() {
  return [
    {
      name: 'session.stop', method: 'POST', path: '/api/sessions/:id/stop', scope: 'act', actors: HUMANS, remote: true,
      run: async (ctx, req) => {
        const id = ctx.requireSession(req.params.id);
        await ctx.readJson();
        // Hooks speak only for sessions whose id is a safe file name: a stop for any other could never be taken.
        if (!ctx.isSafeId(id)) throw new ctx.HttpError(400, 'this session id cannot be stopped', { code: 'unsafe_id' });
        const live = ctx.desk.stopOf(id);
        if (live && (live.status === 'armed' || live.status === 'applied')) return { status: 200, body: { stop: live } };
        // The session as its transcript shows it now, not as the index last polled it.
        try { await ctx.index?.touch?.(id); } catch { /* as last read */ }
        const row = ctx.index?.rowOf?.(id) ?? null;
        const why = refusalOf(row);
        if (why === 'no_hook') throw new ctx.HttpError(409, 'no Centaur hook has been seen from this session, so it cannot be stopped', { code: 'no_hook' });
        // A request waiting at the band is the row's `answering` (stopOf can stop it): armStop below settles it as stopped,
        // and the hook waiting on it stops the turn there (C4).
        if (why === 'waits_terminal') throw new ctx.HttpError(409, 'there is no hook point until the question or permission prompt is answered in the terminal', { code: 'waits_terminal' });
        if (why === 'nothing_to_stop') throw new ctx.HttpError(409, 'nothing runs in this session that a stop would reach', { code: 'nothing_to_stop' });
        // A session whose prompt has waited in the terminal for hours may have been killed with it on screen: then the next
        // prompt ends this stop rather than being cut by it (Desk.turnEnded, review 3). One that only looks blocked with no
        // prompt open — a long tool, quiet for minutes — is at work: a prompt mid-turn leaves the stop for its batch's end,
        // and a killed one's next turn is a new process, whose SessionStart ends the stop.
        const active = !(row?.status?.state === 'needs_you' && row.status.reason === 'maybe_blocked' && ctx.index?.dialogOpen?.(id) === true);
        let made;
        try { made = ctx.desk.armStop(id, { by: byOf(ctx), active }); } catch (err) {
          if (err instanceof ReadOnlyError) throw new ctx.HttpError(403, err.message, { code: 'read_only' });
          throw err;
        }
        // A press that found the stop armed by another one raced past the look above decided nothing new: no second line.
        if (made.created) noteHuman(ctx, { sessionId: id, trigger: { kind: 'stop', ref: made.stop.id }, action: 'stop', cls: 'reversible' });
        // The index notes the stop (its marks, a rest it sees) and every view hears of it.
        await ctx.changed(id);
        return { status: made.created ? 201 : 200, body: { stop: ctx.desk.stopOf(id) } };
      },
    },
    {
      name: 'session.unstop', method: 'DELETE', path: '/api/sessions/:id/stop/:sid', scope: 'act', actors: HUMANS, remote: true,
      run: async (ctx, req) => {
        const id = ctx.requireSession(req.params.id);
        try { ctx.desk.cancelStop(id, req.params.sid, { by: byOf(ctx) }); } catch (err) {
          if (!(err instanceof DeskError)) throw err;
          if (err.code === 'already_applied') throw new ctx.HttpError(409, err.message, { code: 'already_applied' });
          throw new ctx.HttpError(404, 'no such stop is armed: it ended, or it was taken back', { code: 'stop_unknown' });
        }
        noteHuman(ctx, { sessionId: id, trigger: { kind: 'stop', ref: req.params.sid }, action: 'unstop', cls: 'reversible' });
        await ctx.changed(id);
        return { status: 200, body: { ok: true } };
      },
    },
  ];
}
