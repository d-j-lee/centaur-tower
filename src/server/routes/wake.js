// Waking a resting session (D93; off by default, D94; ARCHITECTURE: 깨우기). A resting session's Stop starts a waiter
// in the background (src/hooks/waiter.js, asyncRewake): it arms here once, then long-polls. When the human sends a now
// item by waking, the tower hands it to that waiter, which writes it to stderr and exits 2 for Claude Code to wake the
// session. The waiter's three routes take no token, like every /hook route (D16): they can arm a waiter only for a
// session the tower shows, under the desk's limits, and can only close a wait or ask for what the desk already decided
// to hand over — never decide anything. What a wake hands over is the human's, sent from /api alone, after the same
// reading of the session the composer's button is drawn from (src/core/wake.js wakeState: lesson 7). An item the human
// wakes with is a person's line in the decision journal of the account the session is in (D113, noteHuman); a new item
// sent by waking leaves its line in routes/desk.js.
import { DeskError, ReadOnlyError, WAKE_HAND_MS } from '../../store/desk.js';
import { HUMANS } from '../auth.js';
import { noteHuman } from './pilot.js';

const WAITER = /^[0-9a-f]{32}$/;
const END_KEY = /^[0-9a-f]{16}$/;
/** What a waiter may report of its own end (src/hooks/waiter.js done). */
const DONE = new Set(['deadline', 'parent_gone', 'tower_gone', 'error']);
const MAX_WAIT_MS = 30_000;
const MAX_HARD_SEC = 86_400;
// The waiter's own numbers (src/hooks/waiter.js WAKE_HARD_SEC, POLL_MS), written here rather than imported: the tower
// loads no hook module, so a hook that does not load leaves the tower and doctor working (wake-routes.test.js holds them equal).
export const WAKE_HARD_SEC = 43_500;
export const POLL_MS = 25_000;
const MAX_BACKGROUND = 1_000;
/** The status each refusal of the desk is answered with (as src/server/routes/desk.js does). */
const STATUS = { not_pending: 409, stale: 409, no_rev: 400, wake_when: 400 };

const byOf = (ctx) => ctx.actor?.label || ctx.actor?.kind || null;
const policyOf = (ctx) => (typeof ctx.policy === 'function' ? ctx.policy() : null) ?? ctx.state.config();
const wholeIn = (value, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : null);
/** The registry's word for who runs a pid, from the index: what tells a waiter whose Claude Code moved on. */
const ownerOf = (ctx) => (pid) => ctx.index?.pidOwner?.(pid) ?? null;

/** Reads the session's transcript up to now: the facts a wake is judged by are the transcript's as it stands. */
async function refresh(ctx, id) {
  try { await ctx.index?.touch?.(id); } catch { /* the facts as last read */ }
}

/** Runs a desk call and turns what the desk refuses into the answer the door sends (src/server/routes/desk.js act). */
function act(ctx, run) {
  try { return run(); } catch (err) {
    if (err instanceof ReadOnlyError) throw new ctx.HttpError(403, err.message, { code: 'read_only' });
    if (!(err instanceof DeskError)) throw err;
    if (err.code === 'unknown') throw new ctx.HttpError(404, err.message, { code: 'not_editable' });
    throw new ctx.HttpError(STATUS[err.code] ?? 400, err.message, { code: err.code, ...err.extra });
  }
}

/** Throws what the session's wake says cannot be done now (I3): off, not ready (with its why), a question not confirmed. */
function refuse(ctx, wake, ack) {
  if (!wake || wake.why === 'off') throw new ctx.HttpError(409, 'waking is off (policy wake.enabled)', { code: 'wake_off' });
  if (wake.ready !== true) throw new ctx.HttpError(409, 'this session cannot be woken right now', { code: 'wake_not_ready', why: wake.why ?? null });
  if (wake.ask && ack !== true) throw new ctx.HttpError(409, 'the last reply ended on a question, or that cannot be told: mark it read, then send', { code: 'wake_question', ask: wake.ask });
}

/**
 * Hands what the human sends by waking to the session's waiter (design-wake §6.5, review-wake 8). In this order: the
 * session is read again and its wake must allow it — off, not ready (why), a question to confirm — before anything is
 * made, so a refused text stays in the human's field and nowhere else. A wake between two polls waits for the next poll,
 * up to about two seconds, rather than be refused for falling in the gap; then the session is read again (it still rests,
 * no newer turn) and from there on nothing waits: `make` makes or marks the item (it may still refuse it: stale, a limit),
 * and the hand-over answers the poll that hangs. `make` is given what the human confirmed of the turn's end (the wake's ask).
 * @param {(ask:'question'|'unknown'|null)=>object} make
 * @returns {Promise<object>} the item as it is after the hand-over
 */
export async function handOver(ctx, id, { ack, make }) {
  const { desk } = ctx;
  await refresh(ctx, id);
  let wake = ctx.index?.wakeFor?.(id) ?? null;
  refuse(ctx, wake, ack);
  if (!desk.wakeHanging(id)) {
    const limit = desk.limits?.wakeHandMs ?? WAKE_HAND_MS;
    if (!(await desk.awaitWakePoll(id, limit))) throw new ctx.HttpError(409, 'the wake waiter is not answering', { code: 'wake_not_ready', why: 'lost' });
    await refresh(ctx, id);
    wake = ctx.index?.wakeFor?.(id) ?? null;
    refuse(ctx, wake, ack);
    if (!desk.wakeHanging(id)) throw new ctx.HttpError(409, 'the wake waiter is not answering', { code: 'wake_not_ready', why: 'lost' });
  }
  // From here to the hand-over nothing is awaited: the poll that hangs now is the one answered.
  const made = make(wake.ask ?? null);
  const turnTs = ctx.index?.wakeArmFacts?.(id)?.turnTs ?? null;
  desk.tryWake(id, { resting: true, turnTs });
  return desk.getDirective(id, made.id) ?? made;
}

/** @returns {Array<object>} */
export function routes() {
  return [
    {
      // A waiter arms, once, for the Stop it was started at (src/hooks/waiter.js). Off: told so before anything is looked
      // at, and nothing is kept (D94). A session the tower does not show yet is looked for on disk (knownSession, which
      // limits how often): a new session's first Stop comes right after its first record (review-wake 10). The session is
      // read again first, so the record the Stop ended on is the transcript's last when the waiter is armed — and a later
      // read never takes it for a newer turn (lesson 10).
      name: 'hook.wake.arm', method: 'POST', path: '/hook/wake', scope: 'hook', actors: ['hook'], remote: true,
      run: async (ctx) => {
        const body = await ctx.readJson();
        if (!ctx.isSafeId(body.sessionId)) throw new ctx.HttpError(400, 'invalid session id', { code: 'unsafe_id' });
        if (typeof body.waiter !== 'string' || !WAITER.test(body.waiter)) throw new ctx.HttpError(400, 'a waiter id is 32 hex digits', { code: 'bad_waiter' });
        const id = body.sessionId;
        const policy = policyOf(ctx);
        if (policy?.wake?.enabled !== true) return { status: 200, body: { exit: 'off' } };
        if (!(await ctx.knownSession(id))) return { status: 200, body: { exit: 'unknown_session' } };
        await refresh(ctx, id);
        const arm = {
          sessionId: id, waiter: body.waiter,
          endsOnQuestion: body.endsOnQuestion === true || body.endsOnQuestion === false ? body.endsOnQuestion : null,
          endKey: typeof body.endKey === 'string' && END_KEY.test(body.endKey) ? body.endKey : null,
          // Whether its Stop followed a continuation (stop_hook_active): what tells a continued turn's own end from the Stop
          // that continued it when both ended on the same words (C17, desk afterContinuation). Anything else: not said.
          stopActive: typeof body.stopActive === 'boolean' ? body.stopActive : null,
          background: wholeIn(body.background, 0, MAX_BACKGROUND) ?? 0,
          ppid: wholeIn(body.ppid, 1, Number.MAX_SAFE_INTEGER), pid: wholeIn(body.pid, 1, Number.MAX_SAFE_INTEGER),
          hardSec: wholeIn(body.hardSec, 1, MAX_HARD_SEC) ?? WAKE_HARD_SEC,
        };
        const r = ctx.desk.armWake(arm, { ...ctx.index.wakeArmFacts(id), policy });
        ctx.broadcast('change', { ids: [id] });
        return r.exit ? { status: 200, body: { exit: r.exit } } : { status: 201, body: { until: r.until, pollMs: POLL_MS, key: r.key } };
      },
    },
    {
      // A waiter's long poll: nothing to do yet (with its key), the directives to wake with (with its key), or how its wait
      // closed. An unknown waiter is a 404 (a restarted tower), after which it never arms again. No change is broadcast for
      // a poll: only for a close, which a view shows (review-wake 15).
      name: 'hook.wake.poll', method: 'GET', path: '/hook/wake/:waiter', scope: 'hook', actors: ['hook'], remote: true,
      run: async (ctx, req) => {
        const waiter = req.params.waiter;
        if (!WAITER.test(waiter)) throw new ctx.HttpError(400, 'a waiter id is 32 hex digits', { code: 'bad_waiter' });
        const wait = Math.min(MAX_WAIT_MS, Math.max(0, Number(req.query.get('wait') ?? 0) || 0));
        const before = ctx.desk.wakeWaiters.get(waiter)?.status;
        const answer = await ctx.desk.pollWake(waiter, wait, { policy: policyOf(ctx), owner: ownerOf(ctx) });
        if (answer === null) throw new ctx.HttpError(404, 'the tower does not know this waiter', { code: 'unknown_waiter' });
        const w = ctx.desk.wakeWaiters.get(waiter);
        if (w && w.status !== before) ctx.broadcast('change', { ids: [w.sessionId] });
        return { status: 200, body: answer };
      },
    },
    {
      // The waiter ends by itself and says why: its deadline, its session's process gone, or an exception.
      name: 'hook.wake.done', method: 'POST', path: '/hook/wake/:waiter/done', scope: 'hook', actors: ['hook'], remote: true,
      run: async (ctx, req) => {
        const waiter = req.params.waiter;
        if (!WAITER.test(waiter)) throw new ctx.HttpError(400, 'a waiter id is 32 hex digits', { code: 'bad_waiter' });
        const body = await ctx.readJson();
        if (!DONE.has(body.outcome)) throw new ctx.HttpError(400, 'a waiter ends by its deadline, its session\'s process gone, its tower gone or an error', { code: 'bad_outcome' });
        const id = ctx.desk.wakeDone(waiter, body.outcome);
        if (id) ctx.broadcast('change', { ids: [id] });
        return { status: 200, body: { ok: true } };
      },
    },
    {
      // An item already queued, sent by waking (design-wake §6.2, §6.3(1)): one queued before the session rested waits for
      // the next hook point, and the human may wake with it. Named by the revision the human saw, and only a now item that
      // is waiting (or a wake nobody could confirm); then the same wake as a new directive's.
      name: 'directive.wake', method: 'POST', path: '/api/sessions/:id/directives/:did/wake', scope: 'act', actors: HUMANS, remote: true,
      run: async (ctx, req) => {
        const id = ctx.requireSession(req.params.id);
        const body = await ctx.readJson();
        const rev = typeof body.rev === 'string' && body.rev.trim() ? Number(body.rev) : body.rev;
        if (!Number.isInteger(rev) || rev < 1) throw new ctx.HttpError(400, 'say which revision you saw (rev)', { code: 'no_rev' });
        if (!ctx.isSafeId(id)) throw new ctx.HttpError(400, 'this session id cannot be woken', { code: 'unsafe_id' });
        const did = req.params.did;
        // What the item itself refuses comes first, as an edit's would: unknown, stale, not a now item, not waiting.
        const seen = ctx.desk.getDirective(id, did);
        if (!seen) throw new ctx.HttpError(404, 'no such item', { code: 'not_editable' });
        if (seen.rev !== rev) throw new ctx.HttpError(409, 'it was changed since you saw it', { code: 'stale', item: seen });
        if (seen.when !== 'now') throw new ctx.HttpError(400, 'only a "now" item can be sent by waking', { code: 'wake_when', item: seen });
        if (seen.status !== 'pending' && seen.status !== 'unconfirmed') throw new ctx.HttpError(409, `an item that is ${seen.status} cannot be sent by waking`, { code: 'not_pending', item: seen });
        const d = await handOver(ctx, id, { ack: body.ack === true, make: (ask) => act(ctx, () => ctx.desk.authorizeWake(id, did, { ack: ask, by: byOf(ctx), rev })) });
        noteHuman(ctx, { sessionId: id, trigger: { kind: 'directive', ref: did }, action: 'wake', cls: 'reversible' });
        await ctx.changed(id);
        return { status: 200, body: d };
      },
    },
  ];
}
