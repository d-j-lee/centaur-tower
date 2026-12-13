// Answering from the tower (D91; ARCHITECTURE: 답 요청): a hook files a question, a plan or a permission check it holds
// for the human's answer. No token, like every /hook route (D16): the hook can only file a request for a session the tower
// shows, under the desk's limits, and the decision is the human's, from /api alone. The request is also the hook's stop check
// at that point (D85), as the gate's /hook/approval is: a live stop files nothing and is taken here.
//
// The tower files nothing — the hook gives no output and the terminal asks — when the kind is off in the policy the tower
// reads (a hook of another version cannot get round the switch), when the tower runs without authentication (anything that
// reaches /api could then decide its own question: the answer would be a grant it gave itself), when nobody who can answer
// that kind watches (C6) — and then nothing is recorded either, so turning answering on holds no turn-end item of a human
// who works in the terminal (design-answer §3.5) — and for a hook older than answering (D62).
import os from 'node:os';
import { DeskError, ApprovalLimitError } from '../../store/desk.js';
import { ANSWER_KINDS, answerCard, MAX_SHOWN } from '../../core/answer.js';
import { hookKnowsStop } from './desk.js';

/** A card's text is at most MAX_SHOWN characters; its input as JSON, in UTF-8, fits in this with room for the rest. */
const MAX_ANSWER_BODY = 256 * 1024;
const MAX_GATE_SEC = 540;
const SWITCH = { question: 'questions', plan: 'plans', permission: 'permissions' };
/** The hook point a kind of answer is asked at, and so the point a stop is taken at when the request is the stop check. */
const POINT = { question: 'PreToolUse', plan: 'PreToolUse', permission: 'PermissionRequest' };
const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

/** @returns {Array<object>} */
export function routes() {
  return [{
    name: 'hook.answer', method: 'POST', path: '/hook/answer', scope: 'hook', actors: ['hook'], remote: true,
    run: async (ctx, { headers } = {}) => {
      const body = await ctx.readJson(MAX_ANSWER_BODY);
      if (!ctx.isSafeId(body.sessionId)) throw new ctx.HttpError(400, 'invalid session id', { code: 'unsafe_id' });
      const id = body.sessionId;
      const kind = body.kind;
      if (!ANSWER_KINDS.includes(kind)) throw new ctx.HttpError(400, 'an answer is for a question, a plan or a permission check', { code: 'answer_kind' });
      // A hook from before answering never asks; one that does not say it is 0.5.0 or newer is treated as one (D62).
      if (!hookKnowsStop(headers)) return { status: 200, body: { id: null, off: true } };
      // Every refusal that needs no card comes before the card is built (V3-HOOK-1): anything local can post here (D16),
      // with answering off too, and a card is read from up to MAX_SHOWN characters of input. So an unknown session, a live
      // stop, a kind that is off, a tower without authentication and nobody watching cost no card.
      if (!(await ctx.knownSession(id))) throw new ctx.HttpError(404, 'unknown session', { code: 'unknown_session' });
      // A hand-back or a denial of this request is timed against the session's last human prompt: the desk sees it first.
      try { await ctx.index?.touch?.(id); } catch { /* the facts as last read */ }
      const { desk } = ctx;
      const agentId = str(body.agentId, 200) || null;
      // A stop is live: nothing is filed, the hook is told to stop the turn, and the stop is taken here (D85).
      if (typeof desk.stopState === 'function' && desk.stopState(id) !== null) {
        desk.stopFor(id, { via: POINT[kind], agentId });
        ctx.broadcast('change', { ids: [id] });
        return { status: 200, body: { id: null, stop: true } };
      }
      const policy = (typeof ctx.policy === 'function' ? ctx.policy() : null) ?? ctx.state.config();
      if (policy.answer?.[SWITCH[kind]] !== true) return { status: 200, body: { id: null, off: true } };
      if (ctx.authOpen === true) return { status: 200, body: { id: null, why: 'no_auth' } };
      if (!desk.watchedFor(kind)) return { status: 200, body: { id: null, watching: false } };
      // The card the desk will show, rebuilt here from the input with the hook's own function: what no card shows, or an
      // input the hook hashed otherwise, files nothing (the hook then asks in the terminal).
      const where = { cwd: typeof body.cwd === 'string' ? body.cwd : null, home: os.homedir() };
      const card = answerCard(kind, body.tool, body.input, where);
      if (!card.ok && card.why === 'too_long') throw ctx.tooLong(413, 'the card', MAX_SHOWN);
      if (!card.ok) throw new ctx.HttpError(400, `no card shows this request (${card.why})`, { code: 'unshowable' });
      if (body.inputHash !== card.inputHash) throw new ctx.HttpError(400, 'the input is not the one the hook hashed', { code: 'input_mismatch' });
      const sec = Number(body.timeoutSec);
      let a;
      try {
        a = desk.requestAnswer({
          sessionId: id, kind, tool: str(body.tool, 200), toolUseId: kind === 'permission' ? null : body.toolUseId, input: body.input, ...where,
          agentId, timeoutSec: Number.isFinite(sec) && sec > 0 ? Math.min(MAX_GATE_SEC, Math.max(1, Math.trunc(sec))) : 120, inputHash: body.inputHash,
          mode: body.mode, priorMode: kind === 'plan' ? ctx.index?.priorModeOf?.(id) ?? null : null, headless: ctx.index?.headlessOf?.(id) === true,
        });
      } catch (err) {
        if (err instanceof ApprovalLimitError) throw new ctx.HttpError(429, err.message, { code: 'limit' });
        if (err instanceof DeskError) throw new ctx.HttpError(400, err.message, { code: err.code === 'too_long' ? 'too_long' : 'unshowable' });
        throw err;
      }
      // The scope as it stood at filing, read by the touch above: a move after this settles the request (S1).
      try { ctx.index?.markAnswer?.(id, a.id, agentId); } catch { /* marked at the index's first look */ }
      ctx.broadcast('approval', { id: a.id, sessionId: id, kind });
      ctx.broadcast('change', { ids: [id] });
      return { status: 201, body: { id: a.id, watching: true, deadline: a.deadline, expiresAt: a.expiresAt } };
    },
  }];
}
