// The desk's routes (ARCHITECTURE: 지시, 승인 요청): everything the human leaves for their sessions — items with a
// delivery time, memos, pool drafts, the north star they pin — the approval decisions, and what a hook may collect.
// The door (http.js) names the actor; the label it gives is written into every record a route creates or settles (`by`),
// and a `by` in a body is never read.
//
// Every change to an item, memo or draft names the revision the human saw (`rev`), and `/hook/approval` records the
// deadline the hook really waits for. No handler left in http.js answers a path these answer (routes.test.js).
//
// A person's decision on a session — an approval, an item left, changed, released, copied or cancelled, a pool draft
// sent, the north star — is also a person's line in the decision journal of the account the session is in (D113),
// written once the desk took it and before the views hear of it (noteHuman: none with pilot.enabled off, or with
// authentication off). The approvals journal and the item's record stay as they are; the line names them by id and holds
// no text whole (textParam): a line that holds a text is handed over as a function, so the text's mask and hash are
// worked out only for a line that may be written.
import { DeskError, ReadOnlyError, ApprovalLimitError, CLAIM_BUDGET } from '../../store/desk.js';
import { releaseFor } from '../../core/release.js';
import { pilotRelease } from '../../core/pilot/release.js';
import { versionAtLeast } from '../../core/version.js';
import { DEFAULT_CONFIG } from '../../store/state.js';
import { HUMANS } from '../auth.js';
import { handOver } from './wake.js';
import { noteHuman } from './pilot.js';
import { textParam } from '../../core/pilot/record.js';
import { itemText, northStarText, whenOf, originIn, revIn, safeId, requireSession } from '../validate.js';

const MAX_NOTE = 500;
// An approval request: a command the card shows whole, or none (the hook asks in the terminal instead).
const MAX_COMMAND = 60_000;
const MAX_SEGMENT = 4000;
const MAX_APPROVAL_BODY = 256 * 1024;
const MAX_GATE_SEC = 600;
// The hook events that ask for context. `via` ends up in the UI, so nothing else is stored. PostToolBatch is registered by
// hooks up to 0.5.2 only, and still taken from them (D103).
const CONTEXT_EVENTS = new Set(['UserPromptSubmit', 'PostToolBatch', 'Stop', 'SessionStart', 'PreToolUse', 'PermissionRequest', 'StopFailure', 'Interrupt']);
// The points that only ask whether to stop or report a turn's end: no directive is handed out at them (the claim table).
// A main-session tool call (PreToolUse) is not one of them: the hook asks for now items there on a call that passes, as a
// 0.5.2 hook did at a tool batch's end (MID_TURN).
const NO_CLAIM = new Set(['PermissionRequest', 'StopFailure', 'Interrupt']);
/** The mid-turn points, switched by directives.midTurn: a tool call that passes (0.5.3 hooks), a tool batch's end (0.5.2). */
const MID_TURN = new Set(['PreToolUse', 'PostToolBatch']);
/**
 * A turn's end a hook reports (`ended.by`), the point it reports it at, and the words an Interrupt may add
 * (hooks.md "Interrupt", document grade): anything else ends nothing (D85, D86).
 */
const ENDED_AT = { stop: 'Stop', stopFailure: 'StopFailure', interrupt: 'Interrupt', prompt: 'UserPromptSubmit', start: 'SessionStart' };
const INTERRUPT_SOURCES = new Set(['user', 'session', 'system']);
/** The SessionStart sources that are a new process for the session (hooks.md): a compaction mid-turn is not one. */
const NEW_PROCESS = new Set(['startup', 'resume', 'clear']);
/** The first version of the hooks that reads `stop` on /hook/approval (D85): an older one reads its answer as before (D62). */
const STOP_HOOK_MIN = '0.5.0';
const MAX_AGENT_ID = 200;

/** The status each refusal of the desk is answered with. */
const STATUS = {
  not_pending: 409, not_shown: 409, shown_unknown: 409, stale: 409, already_delivered: 409, not_editable: 409, not_held: 409, not_releasable: 409,
  item_limit: 429, memo_limit: 429, pool_limit: 429, memo_too_long: 429, unknown: 404, no_rev: 400,
  // An answer's decision (D91): picks that do not fit, a note too long for its kind or holding a control character.
  bad_picks: 400, too_long: 400, bad_note: 400,
  // A wake (D93): only a now item is sent by waking.
  wake_when: 400,
};
/** An item id a wake's prompt may name (the directive marker's word, src/core/wake.js wakeIdsIn). */
const WAKE_ID = /^[A-Za-z0-9_.-]{1,64}$/;
/** The hook points of a session's main turn that come after its Stop only in a newer turn: a waiter of that Stop closes (D93). */
const NEWER_TURN = new Set(['UserPromptSubmit', 'PostToolBatch', 'SessionStart', 'PreToolUse', 'PermissionRequest', 'StopFailure', 'Interrupt']);
/** A Stop's key (src/hooks/hook.js endKeyOf, C17): 16 hex digits, or nothing. */
const END_KEY = /^[0-9a-f]{16}$/;
// Refusals of the desk that no surface provokes (the page's and the cockpit's controls do not allow them): plain words,
// no code to word. routes.test.js lists why for each, with every other refusal a route makes without a code.
export const UNCODED = new Set(['empty', 'bad_origin', 'bad_scope', 'bad_decision']);

const byOf = (ctx) => ctx.actor?.label || ctx.actor?.kind || null;

/**
 * A person's line for what they decided about an item of a session: a reversible decision, its trigger the item.
 * @param {string} id the session @param {string} ref the item's id @param {string} action
 * @param {() => {facts?:object, params?:object}} [more] the line's facts and params, asked for only where a line may be
 *   written (noteHuman)
 */
function noteItem(ctx, id, ref, action, more = () => ({})) {
  noteHuman(ctx, () => {
    const { facts = {}, params = {} } = more();
    return { sessionId: id, trigger: { kind: 'directive', ref }, action, params, facts, cls: 'reversible' };
  });
}

/** Runs a desk call and turns what the desk refuses into the answer the door sends. */
function act(ctx, run) {
  try { return run(); } catch (err) {
    if (err instanceof ReadOnlyError) throw new ctx.HttpError(403, err.message, { code: 'read_only' });
    if (!(err instanceof DeskError)) throw err;
    if (err.code === 'unknown') throw new ctx.HttpError(404, err.message, { code: 'not_editable' });
    if (UNCODED.has(err.code)) throw new ctx.HttpError(400, err.message);
    throw new ctx.HttpError(STATUS[err.code] ?? 400, err.message, { code: err.code, ...err.extra });
  }
}

/**
 * Reads the session's transcript up to now, so that the desk has seen every human prompt before it times anything
 * against the last one (Desk.notePrompt): a Stop, an approval request, a decision. What cannot be read leaves the
 * facts as last read.
 */
async function refresh(ctx, id) {
  try { await ctx.index?.touch?.(id); } catch { /* the facts as last read */ }
}

// ── items ─────────────────────────────────────────────────────────────────────────────────────────
function itemRoutes() {
  const base = '/api/sessions/:id/directives';
  const route = (name, method, path, run) => ({ name, method, path, scope: 'act', actors: HUMANS, remote: true, run });
  return [
    route('directive.create', 'POST', base, async (ctx, req) => {
      const id = ctx.requireSession(req.params.id);
      const body = await ctx.readJson();
      const text = itemText(ctx, body.text);
      safeId(ctx, id, 'receive directives');
      const when = whenOf(ctx, body.when, undefined);
      const origin = originIn(ctx, body.origin);
      // What the body did not say is the desk's default (now, typed): only what it said is passed on. The pilot's words
      // are the pilot's, said or not (originIn).
      const opts = { ...(when === undefined ? {} : { when }), ...(origin === undefined ? {} : { origin }), by: byOf(ctx) };
      // Sent by waking (D93, routes/wake.js handOver): a now item only, refused before it is made — off, not ready, a
      // question the human has not confirmed (`ack`) — and handed to the session's waiter as it is made (201: claimed, via Wake).
      if (body.wake === true) {
        if (when !== undefined && when !== 'now') throw new ctx.HttpError(400, 'only a "now" directive can be sent by waking', { code: 'wake_when' });
        const d = await handOver(ctx, id, {
          ack: body.ack === true,
          make: (ask) => {
            const made = act(ctx, () => ctx.desk.queueDirective(id, text, opts));
            return act(ctx, () => ctx.desk.authorizeWake(id, made.id, { ack: ask, by: byOf(ctx), rev: made.rev }));
          },
        });
        noteItem(ctx, id, d.id, 'wake', () => ({ facts: { when: d.when, origin: d.origin }, params: { text: textParam(text) } }));
        await ctx.changed(id);
        return { status: 201, body: d };
      }
      const d = act(ctx, () => ctx.desk.queueDirective(id, text, opts));
      noteItem(ctx, id, d.id, 'queue', () => ({ facts: { when: d.when, origin: d.origin }, params: { text: textParam(text) } }));
      await ctx.changed(id);
      return { status: 201, body: d };
    }),
    route('directive.edit', 'PATCH', `${base}/:did`, async (ctx, req) => {
      const id = ctx.requireSession(req.params.id);
      const body = await ctx.readJson();
      const text = 'text' in body ? itemText(ctx, body.text) : undefined;
      const when = whenOf(ctx, body.when, undefined);
      const origin = originIn(ctx, body.origin);
      const rev = revIn(ctx, body.rev);
      // The origin of the words sent: the desk keeps the less human of it and the item's own (it never makes it more human).
      const d = act(ctx, () => ctx.desk.editDirective(id, req.params.did, { text, when, ...(origin === undefined ? {} : { origin }), rev, by: byOf(ctx) }));
      noteItem(ctx, id, d.id, 'edit', () => ({ facts: { when: d.when, origin: d.origin }, params: { text: text === undefined ? null : textParam(text) } }));
      await ctx.changed(id);
      return { status: 200, body: d };
    }),
    // Today's answers stand (200 `{ ok: true }`, 404 `{ ok: false }` for an item no longer in the queue), with a code
    // added; an item already on its way is a 409 the screen words. The cancelled item itself comes with the next read.
    // The revision goes in the query (`?rev=`).
    route('directive.cancel', 'DELETE', `${base}/:did`, async (ctx, req) => {
      const id = ctx.requireSession(req.params.id);
      const rev = revIn(ctx, req.query.get('rev'));
      const done = act(ctx, () => ctx.desk.cancelDirective(id, req.params.did, { rev, by: byOf(ctx) }));
      if (!done) {
        const d = ctx.desk.getDirective(id, req.params.did);
        // A woken item (C25) went to the session as far as anyone can tell: refused as a delivered one is (I1).
        if (d && (d.status === 'claimed' || d.status === 'delivered' || d.status === 'woken')) throw new ctx.HttpError(409, `an item that is ${d.status} cannot be cancelled`, { code: 'already_delivered', item: d });
        return { status: 404, body: { ok: false, code: 'not_editable' } };
      }
      noteItem(ctx, id, req.params.did, 'cancel');
      await ctx.changed(id);
      return { status: 200, body: { ok: true } };
    }),
    // Back in the queue, checked again at the next turn end like any other (Desk.releaseDirective).
    route('directive.release', 'POST', `${base}/:did/release`, async (ctx, req) => {
      const id = ctx.requireSession(req.params.id);
      const rev = revIn(ctx, (await ctx.readJson()).rev);
      // Why it was held, before the release clears it: what the person saw and let go of.
      const heldWhy = ctx.desk.getDirective(id, req.params.did)?.heldWhy ?? null;
      const d = act(ctx, () => ctx.desk.releaseDirective(id, req.params.did, { rev, by: byOf(ctx) }));
      noteItem(ctx, id, d.id, 'release', () => ({ facts: { heldWhy } }));
      await ctx.changed(id);
      return { status: 200, body: d };
    }),
    route('directive.copied', 'POST', `${base}/:did/copied`, async (ctx, req) => {
      const id = ctx.requireSession(req.params.id);
      const rev = revIn(ctx, (await ctx.readJson()).rev);
      const d = act(ctx, () => ctx.desk.markCopied(id, req.params.did, { rev, by: byOf(ctx) }));
      noteItem(ctx, id, d.id, 'copy');
      await ctx.changed(id);
      return { status: 200, body: d };
    }),
  ];
}

// ── memos: per session (`/api/sessions/:id/memos`) and for every session (`/api/memos`) ────────────
function memoRoutes() {
  const out = [];
  for (const [prefix, base, scopeOf] of [
    ['memo', '/api/sessions/:id/memos', (ctx, req) => {
      const id = ctx.requireSession(req.params.id);
      safeId(ctx, id, 'keep memos');
      return id;
    }],
    ['memo.global', '/api/memos', () => '*'],
  ]) {
    const told = (ctx, scope) => ctx.broadcast('notes', { scope });
    out.push(
      { name: `${prefix}.list`, method: 'GET', path: base, scope: 'read', actors: HUMANS, remote: true, run: async (ctx, req) => ({ status: 200, body: ctx.desk.memos(scopeOf(ctx, req)) }) },
      {
        name: `${prefix}.create`, method: 'POST', path: base, scope: 'act', actors: HUMANS, remote: true,
        run: async (ctx, req) => {
          const scope = scopeOf(ctx, req);
          const body = await ctx.readJson();
          const m = act(ctx, () => ctx.desk.memo(scope, typeof body.text === 'string' ? body.text : '', { by: byOf(ctx) }));
          told(ctx, scope);
          return { status: 201, body: m };
        },
      },
      {
        name: `${prefix}.edit`, method: 'PATCH', path: `${base}/:mid`, scope: 'act', actors: HUMANS, remote: true,
        run: async (ctx, req) => {
          const scope = scopeOf(ctx, req);
          const body = await ctx.readJson();
          const text = 'text' in body ? (typeof body.text === 'string' ? body.text : '') : undefined;
          const rev = revIn(ctx, body.rev);
          const m = act(ctx, () => ctx.desk.editMemo(scope, req.params.mid, { text, rev, by: byOf(ctx) }));
          told(ctx, scope);
          return { status: 200, body: m };
        },
      },
      {
        name: `${prefix}.drop`, method: 'DELETE', path: `${base}/:mid`, scope: 'act', actors: HUMANS, remote: true,
        run: async (ctx, req) => {
          const scope = scopeOf(ctx, req);
          const rev = revIn(ctx, req.query.get('rev'));
          act(ctx, () => ctx.desk.dropMemo(scope, req.params.mid, { rev, by: byOf(ctx) }));
          told(ctx, scope);
          return { status: 200, body: { ok: true } };
        },
      },
    );
  }
  return out;
}

// ── the prompt pool ───────────────────────────────────────────────────────────────────────────────
function poolRoutes() {
  const route = (name, method, path, scope, run) => ({ name, method, path, scope, actors: HUMANS, remote: true, run });
  const told = (ctx) => ctx.broadcast('pool', {});
  return [
    route('pool.list', 'GET', '/api/pool', 'read', async (ctx) => ({ status: 200, body: ctx.desk.pool() })),
    route('pool.add', 'POST', '/api/pool', 'act', async (ctx) => {
      const body = await ctx.readJson();
      const text = itemText(ctx, body.text);
      const origin = originIn(ctx, body.origin ?? undefined) ?? 'typed';
      const p = act(ctx, () => ctx.desk.poolAdd(text, { origin, snippet: body.snippet === true, by: byOf(ctx) }));
      told(ctx);
      return { status: 201, body: p };
    }),
    route('pool.edit', 'PATCH', '/api/pool/:pid', 'act', async (ctx, req) => {
      const body = await ctx.readJson();
      const text = 'text' in body ? itemText(ctx, body.text) : undefined;
      const snippet = typeof body.snippet === 'boolean' ? body.snippet : undefined;
      const rev = revIn(ctx, body.rev);
      const p = act(ctx, () => ctx.desk.poolEdit(req.params.pid, { text, snippet, rev, by: byOf(ctx) }));
      told(ctx);
      return { status: 200, body: p };
    }),
    route('pool.drop', 'DELETE', '/api/pool/:pid', 'act', async (ctx, req) => {
      const rev = revIn(ctx, req.query.get('rev'));
      act(ctx, () => ctx.desk.poolDrop(req.params.pid, { rev, by: byOf(ctx) }));
      told(ctx);
      return { status: 200, body: { ok: true } };
    }),
    route('pool.assign', 'POST', '/api/pool/:pid/assign', 'act', async (ctx, req) => {
      const body = await ctx.readJson();
      const id = ctx.requireSession(typeof body.sessionId === 'string' ? body.sessionId : '');
      safeId(ctx, id, 'receive directives');
      const when = whenOf(ctx, body.when, 'now');
      const rev = revIn(ctx, body.rev);
      const d = act(ctx, () => ctx.desk.poolAssign(req.params.pid, id, { when, rev, by: byOf(ctx) }));
      noteItem(ctx, id, d.id, 'assign', () => ({ facts: { when: d.when, origin: d.origin }, params: { text: textParam(d.text) } }));
      told(ctx);
      await ctx.changed(id);
      return { status: 201, body: d };
    }),
  ];
}

// ── approvals ─────────────────────────────────────────────────────────────────────────────────────
function approvalRoutes() {
  return [
    {
      name: 'approval.list', method: 'GET', path: '/api/approvals', scope: 'read', actors: HUMANS, remote: true,
      run: async (ctx) => ({ status: 200, body: { pending: ctx.desk.overviewApprovals?.() ?? ctx.desk.pendingApprovals(), decided: ctx.desk.recentApprovals(20) } }),
    },
    {
      name: 'approval.get', method: 'GET', path: '/api/approvals/:aid', scope: 'read', actors: HUMANS, remote: true,
      run: async (ctx, req) => {
        const a = ctx.desk.getApproval(req.params.aid);
        if (!a) throw new ctx.HttpError(404, `approval ${req.params.aid} is not pending`, { code: 'not_pending' });
        // With the whole command, the session's north star as the card shows it beside the command (D81): never a pin the
        // human has not confirmed in this run, never a headless session's first prompt. The overview's heads stay heads (D41).
        return { status: 200, body: { ...a, northStar: ctx.index?.approvalNorthStar?.(a.sessionId) ?? null } };
      },
    },
    {
      name: 'approval.decide', method: 'POST', path: '/api/approvals/:aid', scope: 'decide', actors: HUMANS, remote: true,
      run: async (ctx, req) => {
        const body = await ctx.readJson();
        const asked = ctx.desk.getApproval(req.params.aid);
        const kind = asked?.kind ?? 'gate';
        // The gate's request takes allow or deny; an answer request (D91) its kind's own words, which the desk checks.
        if (kind === 'gate' && body.decision !== 'allow' && body.decision !== 'deny') throw new ctx.HttpError(400, 'decision must be allow or deny');
        // A decision names how much of the text was on screen: the desk takes an affirmative one only when that was all of
        // it, a refusal or a hand-back on whatever part was shown (D41, Desk.decideApproval).
        // Every actor says, the page too: a decision that does not is refused (shown_unknown). A question's answer carries
        // the picks, a permission's denial whether it also stops the turn.
        const said = {
          by: byOf(ctx), shownLength: body.shownLength === undefined ? null : body.shownLength,
          ...(kind === 'question' ? { picks: body.picks } : {}), ...(kind === 'permission' ? { interrupt: body.interrupt ?? false } : {}),
        };
        // A decision is timed against the session's last human prompt (a denial holds the turn-end items queued after
        // it): the desk sees that prompt first.
        if (asked && ctx.isSafeId(asked.sessionId)) await refresh(ctx, asked.sessionId);
        // The gate's note is cut to its length as it always was; an answer's note is the human's words to Claude, refused
        // past its kind's limit rather than cut (the desk's too_long). It goes to the desk as sent — the body's own bound
        // limits it — since the desk counts it only once its line breaks are plain: a cut here would drop a pasted CRLF
        // text's tail that fits.
        const note = kind === 'gate' ? String(body.note ?? '').slice(0, MAX_NOTE) : typeof body.note === 'string' ? body.note : '';
        const done = act(ctx, () => ctx.desk.decideApproval(req.params.aid, body.decision, note, said));
        // The person's line: the request's kind as this route read it (a gate's record has none), its rule, how long it
        // waited and how much of it was on screen. Its note is the one the decision kept, as the approval it names holds
        // it: none where the desk took none. A gate's decision is irreversible; a question's, a plan's or a permission
        // check's is the person's answer (cls human).
        noteHuman(ctx, () => ({
          sessionId: done.sessionId, trigger: { kind: 'approval', ref: done.id }, action: done.decision,
          params: { note: done.note ? textParam(done.note) : null },
          facts: { kind, rule: done.rule ?? null, shownLength: said.shownLength, waitedMs: done.decidedAt - done.requestedAt },
          cls: kind === 'gate' ? 'irreversible' : 'human',
        }));
        await ctx.changed(done.sessionId);
        return { status: 200, body: done };
      },
    },
  ];
}

// ── the north star ────────────────────────────────────────────────────────────────────────────────
// The checks come in the order the handlers they replace made them, so one input gets one refusal: the session, the body,
// the words, an id that can be kept.
function northStarRoutes() {
  const route = (name, method, path, run) => ({ name, method, path, scope: 'act', actors: HUMANS, remote: true, run });
  return [
    route('northstar.pin', 'PUT', '/api/sessions/:id/northstar', async (ctx, req) => {
      const id = requireSession(ctx, req.params.id);
      const text = northStarText(ctx, (await ctx.readJson()).text);
      safeId(ctx, id, 'be pinned');
      const pin = ctx.desk.setNorthStar(id, text, { by: byOf(ctx) });
      // The person replaces or takes back a pin as they change a gauge: reversible, as the gauge's line is.
      noteHuman(ctx, () => ({ sessionId: id, trigger: { kind: 'northstar', ref: null }, action: 'pin', params: { text: textParam(text) }, cls: 'scope', reversible: true }));
      await ctx.changed(id);
      return { status: 200, body: pin };
    }),
    // A pin that was on disk when the tower started is only shown until the human says it is theirs.
    route('northstar.confirm', 'POST', '/api/sessions/:id/northstar/confirm', async (ctx, req) => {
      const id = requireSession(ctx, req.params.id);
      await ctx.readJson();
      const pin = ctx.desk.confirmNorthStar(id, { by: byOf(ctx) });
      if (!pin) throw new ctx.HttpError(404, 'nothing is pinned for this session', { code: 'not_pinned' });
      noteHuman(ctx, { sessionId: id, trigger: { kind: 'northstar', ref: null }, action: 'confirm', cls: 'scope', reversible: true });
      await ctx.changed(id);
      return { status: 200, body: pin };
    }),
  ];
}

// ── what a hook may collect, and the approvals it files ───────────────────────────────────────────
const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
/** How the turn ended, as the hook said: `true` a question, `false` not one, anything else not known (`unknown_end`). */
const endOf = (value) => (value === true || value === false ? value : null);
/**
 * What an allow does for a request, as the hook that filed it will act on it: `true` it also skips Claude Code's own
 * permission check (gate.approveGrants when the hook read the policy), `false` it only lifts the brake, anything else not
 * known (`null`: a hook of an older version said nothing; the surfaces word it from the policy now). Words only: the
 * desk never hands it back to a hook, and it decides nothing (D6, D7).
 */
const grantsOf = (value) => (value === true || value === false ? value : null);

/**
 * The north star a hook may put into a session (D105): only a pin the human set or confirmed in this run, which
 * is theirs. Nothing else — never the session's own first request, whatever version the hook reports and wherever the
 * tower can be reached: a pin read from disk that nobody confirmed is no one's word (D6), and the first request already
 * sits in the session (and in its compaction summary). A hook of 0.5.2 or older that gets none reads its own transcript
 * head instead, until the session reloads its plugins; its policy's three northStar keys switch that off too.
 * @returns {{text:string, source:'human', confirmed:true, updatedAt:number}|null}
 */
function northStarFor(ctx, id) {
  const pin = ctx.desk.northStar(id);
  return pin?.confirmed ? pin : null;
}

/** The hook's words around a north star (src/hooks/hook.js northStarText) and the blank line after it, with room to spare. */
const STAR_FRAME = 300;
/** The room a hook of 0.5.2 or older fills from its own transcript read when the tower hands it no north star (cut to 1,500 characters). */
const OLDER_HOOK_STAR = 1500;
/**
 * The room the now items may take when a north star goes in the same context (UserPromptSubmit): the claim's budget less
 * the star and its frame. With no pin from the tower, the room an older hook's own star takes, so that its context too
 * stays under Claude Code's 10,000 characters.
 */
const budgetBeside = (star) => Math.max(0, CLAIM_BUDGET - (star ? star.text.length : OLDER_HOOK_STAR) - STAR_FRAME);

/** Whether the request says which version of the hooks sent it (src/hooks/hook.js pluginVersion). */
const reportsVersion = (headers) => typeof headers?.['x-centaur-hook-version'] === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(headers['x-centaur-hook-version']);

/**
 * Whether the hook that sent this request reads `stop` in /hook/approval's answers (D85): it says a version, and that
 * is STOP_HOOK_MIN or newer. An older one reads `{id: null}` as nobody watching — and under gate.whenUnwatched "pass"
 * steps aside — and a stop's denial as a plain denial that ends no turn (D62): it is never told to stop, and no stop is
 * taken on its behalf. Anything local can claim a version (D16): one that claims too new a version only stops its turn.
 */
export function hookKnowsStop(headers) {
  return reportsVersion(headers) && versionAtLeast(headers['x-centaur-hook-version'], STOP_HOOK_MIN) === true;
}

/**
 * The turn's end a hook reports, read as words only and taken only at the point that reports it: `{by, source}` or null.
 * An Interrupt's source is one of its listed words, else null. A SessionStart ends a turn only as a new process for the
 * session (started, resumed, cleared): anything else, a compaction among them, reports nothing.
 */
function endedOf(value, via) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || ENDED_AT[value.by] !== via) return null;
  if (via === 'SessionStart') return NEW_PROCESS.has(value.source) ? { by: value.by, source: value.source } : null;
  return { by: value.by, source: via === 'Interrupt' && INTERRUPT_SOURCES.has(value.source) ? value.source : null };
}

/** What the release guard reads about this session since the human last prompted (Desk.turnFacts, Desk.stoppedSince), as releaseFor takes it. */
function guardFacts(ctx, id, body, policy) {
  const facts = ctx.desk.turnFacts(id, { lastPromptTs: ctx.index.facts?.(id)?.lastPromptTs ?? null });
  const stoppedSince = typeof ctx.desk.stoppedSince === 'function' && ctx.desk.stoppedSince(id);
  return { chain: policy.directives?.chain, chainUsed: facts.chainUsed, stoppedSince, endsOnQuestion: endOf(body.endsOnQuestion), deniedSince: facts.deniedSince, withdrawnSince: facts.withdrawnSince, passedOnly: facts.passedOnly };
}
/** Whether a pilot's now item waits for this session (D111): only then does a mid-turn point read the guard's facts. */
const pilotWaits = (desk, id) => typeof desk.listDirectives === 'function' && desk.listDirectives(id).some((d) => d.origin === 'pilot' && d.when === 'now' && d.status === 'pending');

function hookRoutes() {
  return [{
    // What a hook may collect at one of its points, in this order (D85): (1) whether to stop — `want.control` — taken at
    // a tool call, a tool batch's end (hooks up to 0.5.2) or a permission check, only read at a turn's end; (2) the turn's
    // end it reports (`ended`), which ends a live stop; (3) the items it may hand out — now items at a tool call that
    // passes, a tool batch's end and a prompt, a turn-end item at a Stop — none of them for a subagent and none over a stop
    // that was live at this point: at a Stop the first turn-end item is held as `stopped` instead, even for a hook that
    // asked for no control (an older one), and the release guard holds for a turn stopped since the human prompted.
    // (3') a pilot's item goes only past its own guard (D111): at a Stop the release guard, mid-turn the guard less the
    // chain and the question; never at a prompt.
    name: 'hook.context', method: 'POST', path: '/hook/context', scope: 'hook', actors: ['hook'], remote: true,
    run: async (ctx, { headers } = {}) => {
      const body = await ctx.readJson();
      if (!ctx.isSafeId(body.sessionId)) throw new ctx.HttpError(400, 'invalid session id');
      const id = body.sessionId;
      const { desk } = ctx;
      // The human can only leave things for sessions the tower shows, so for any other id there is nothing to hand out —
      // nor any stop: the answer is the one it always was (no `control` is no stop to a hook).
      if (ctx.index?.entries?.has?.(id) !== true) return { status: 200, body: { directives: [], northStar: null, watching: desk.watching(), held: [] } };
      const want = body.want !== null && typeof body.want === 'object' ? body.want : {};
      const via = CONTEXT_EVENTS.has(body.via) ? body.via : 'unknown';
      const agentId = typeof body.agentId === 'string' && body.agentId && body.agentId.length <= MAX_AGENT_ID ? body.agentId : null;
      const policy = (typeof ctx.policy === 'function' ? ctx.policy() : null) ?? ctx.state.config();
      const held = [];
      let directives = [];
      const star = want.northStar ? northStarFor(ctx, id) : null;
      // (0) The human's prompt while a stop is live: if the transcript now shows the main turn at rest, the turn it was
      // asked for is over though its end never reached the tower (an Esc on a Claude Code without the Interrupt hook, a
      // lost Stop report, no Stop after continue:false). It ends as the rest the index sees ends it, with noteStop's
      // reading but not its grace (Index.restSeenNow, C19): the turn's own Stop has had its say by now. Armed, no hook took
      // it (outcome "first"); taken, the turn is seen stopped unless the session ran on past the take. Before the prompt is
      // handled, so the prompt's now items go and the new turn is not cut. At work, a prompt Claude Code opened mid-turn (or
      // input the human queued) leaves it to the turn's end the prompt reports (D85, review 3). Anything local may send
      // this (D16): it can only end a stop early, a limit lost, and "stopped" still needs the rest the transcript shows.
      let restEnded = false;
      if (via === 'UserPromptSubmit' && !agentId && typeof desk.stopState === 'function' && desk.stopState(id) !== null) {
        await refresh(ctx, id);
        if (desk.stopState(id) !== null && ctx.index?.mainAtRest?.(id) === true) restEnded = ctx.index.restSeenNow?.(id) === true;
      }
      // (1) The stop, for a hook that asks; (2) the turn's end it reports.
      const stop = want.control === true && typeof desk.stopFor === 'function' ? desk.stopFor(id, { via, agentId }) : null;
      const live = () => !agentId && typeof desk.stopState === 'function' && desk.stopState(id) !== null;
      const liveAtEnd = via === 'Stop' && live();
      const ended = endedOf(body.ended, via);
      if (ended && typeof desk.turnEnded === 'function') desk.turnEnded(id, { via, source: ended.source });
      // Live at this point: at a Stop, before the report ended it (the turn ended under it); elsewhere, after — the
      // human's next prompt that ended a stop a hook took carries the items that waited.
      const stopped = via === 'Stop' ? liveAtEnd : live();
      // The switches hold at the tower too: a hook from another version cannot get round them.
      const off = (via === 'Stop' && policy.directives?.onStop === false) || (MID_TURN.has(via) && policy.directives?.midTurn === false);
      // `want.directives`: now items (and a turn-end item at Stop); `want.turnEnd` alone: a turn-end item only.
      const wantsNow = want.directives === true && !stopped;
      const wantsTurnEnd = via === 'Stop' && (want.directives === true || want.turnEnd === true);
      if ((wantsNow || wantsTurnEnd) && !off && !agentId && !NO_CLAIM.has(via)) {
        const stopActive = body.stopActive === true || !wantsNow;
        let release;
        let guard;
        if (via === 'Stop' && stopped) release = { ok: false, why: 'stopped' };
        else if (via === 'Stop') {
          // The human's last prompt as the transcript shows it now, not as the index last polled it.
          await refresh(ctx, id);
          // Only an explicit "not a question" releases; a hook that does not say holds for `unknown_end`.
          const facts = guardFacts(ctx, id, body, policy);
          release = () => releaseFor(facts);
          guard = () => pilotRelease({ via, ...facts });
        } else if (MID_TURN.has(via) && pilotWaits(desk, id)) {
          // Mid-turn, the facts as last read: a prompt the index has not read yet only leaves an older window, which holds more, never less.
          const facts = guardFacts(ctx, id, body, policy);
          guard = () => pilotRelease({ via, ...facts });
        }
        // The items and the star share the hook's one context: the star's room comes off the items' budget.
        const budget = want.northStar ? budgetBeside(star) : undefined;
        // What cannot be written down goes to nobody and waits for the next hook point with room: the rest of the answer,
        // the star and what this point says of the turn, does not wait with it.
        try { directives = desk.claim(id, { via, stopActive, release, held, budget, guard }); } catch (err) { desk.owe(id, err); }
      }
      // Waking (D93): the main session's Stop reports its key and whether it handed a directive out — the turn goes on, and
      // a waiter of that Stop is closed whichever comes first (C17); any other hook point of the main session is a turn
      // after that Stop, whose waiter goes (review-wake 2). A UserPromptSubmit names the items its prompt's wake text carries
      // (`wakeIds`, the tower's own ids): the woken turn's own prompt (FA-N1). Anything local may send this (D16): it can
      // only close a wait, or make a wake it names read as woken (inferred).
      let wakeClosed = false;
      if (!agentId && via === 'Stop' && typeof desk.noteStopEnd === 'function') {
        wakeClosed = desk.noteStopEnd(id, {
          endKey: typeof body.endKey === 'string' && END_KEY.test(body.endKey) ? body.endKey : null, continued: directives.length > 0,
          // Whether this Stop itself followed a continuation (stop_hook_active): what tells it from a waiter's Stop of the same words.
          stopActive: typeof body.stopActive === 'boolean' ? body.stopActive : null,
        });
      } else if (!agentId && NEWER_TURN.has(via) && typeof desk.noteHookPoint === 'function') {
        const told = via === 'UserPromptSubmit' && Array.isArray(body.wakeIds) ? body.wakeIds.filter((x) => typeof x === 'string' && WAKE_ID.test(x)).slice(0, 50) : [];
        wakeClosed = desk.noteHookPoint(id, told.length ? 'Wake' : via, told);
      }
      if (directives.length || held.length || stop || ended || restEnded || wakeClosed) ctx.broadcast('change', { ids: [id] });
      return { status: 200, body: { directives, northStar: star, watching: desk.watching(), held, control: { stop } } };
    },
  }, {
    // The gate files an approval request. The record's `deadline` is the end the hook really waits for: requestedAt plus
    // the `timeoutSec` it sent (gate.timeoutSec, 1–540), never floored, so a countdown to it ends when the hook gives up.
    name: 'hook.approval', method: 'POST', path: '/hook/approval', scope: 'hook', actors: ['hook'], remote: true,
    run: async (ctx, { headers } = {}) => {
      const body = await ctx.readJson(MAX_APPROVAL_BODY);
      if (!ctx.isSafeId(body.sessionId)) throw new ctx.HttpError(400, 'invalid session id');
      // The human decides on what the card shows. A clipped command would be a different command,
      // so one that does not fit is refused and the hook asks in the terminal instead.
      if (typeof body.command === 'string' && body.command.length > MAX_COMMAND) throw ctx.tooLong(413, 'the command', MAX_COMMAND);
      if (typeof body.segment === 'string' && body.segment.length > MAX_SEGMENT) throw ctx.tooLong(413, 'the segment', MAX_SEGMENT);
      if (!(await ctx.knownSession(body.sessionId))) throw new ctx.HttpError(404, 'unknown session', { code: 'unknown_session' });
      // A withdrawal or a denial of this request is timed against the session's last human prompt: the desk sees it first.
      await refresh(ctx, body.sessionId);
      const sec = Number(body.timeoutSec);
      const request = {
        sessionId: body.sessionId, tool: str(body.tool, 200), command: str(body.command, MAX_COMMAND), segment: str(body.segment, MAX_SEGMENT), rule: str(body.rule, 100), why: str(body.why, 500),
        cwd: str(body.cwd, 1000) || null, agentId: str(body.agentId, 200) || null, timeoutSec: Number.isFinite(sec) && sec > 0 ? Math.min(MAX_GATE_SEC, Math.max(1, sec)) : DEFAULT_CONFIG.gate.timeoutSec,
        grants: grantsOf(body.grants),
        // The tool input's hash as the hook took it: what tells a permission check of the same call that follows an allow
        // here (`again`, D91). The desk keeps only a hash's form; an older hook sends none.
        inputHash: typeof body.inputHash === 'string' ? body.inputHash : null,
        // Which tool call this is about, as the hook names it. The desk keeps only an id's form, and refuses nothing for it.
        toolUseId: typeof body.toolUseId === 'string' ? body.toolUseId : null,
      };
      const { desk } = ctx;
      // A gate's request comes from a turn at work: a waiter of the session's last Stop goes (D93, review-wake 2).
      if (!request.agentId && typeof desk.noteHookPoint === 'function' && desk.noteHookPoint(body.sessionId)) ctx.broadcast('change', { ids: [body.sessionId] });
      // A stop is live: nothing is filed for the human to decide, the gate is told to stop the turn, and the stop is taken
      // here — this request is the gate's stop check (D85). Only for a hook that reads `stop`: an older one's request is
      // filed as before, for the human to decide (hookKnowsStop).
      if (typeof desk.stopState === 'function' && desk.stopState(body.sessionId) !== null && hookKnowsStop(headers)) {
        desk.stopFor(body.sessionId, { via: 'PreToolUse', agentId: request.agentId });
        ctx.broadcast('change', { ids: [body.sessionId] });
        return { status: 200, body: { id: null, watching: desk.watching(), stop: true } };
      }
      if (!desk.watching()) {
        // Nobody is looking at the tower: record that it was asked (while there is room), and hand the question back at once.
        // Under gate.whenUnwatched "pass" the hook asks nothing in the terminal: the gate steps aside to Claude Code's own
        // permission check, and the record says so. Either way it is withdrawn, and a turn-end item after it is held (D35).
        const policy = (typeof ctx.policy === 'function' ? ctx.policy() : null) ?? ctx.state.config();
        const note = policy.gate?.whenUnwatched === 'pass' ? 'passed' : 'unwatched';
        try { desk.withdrawApproval(desk.requestApproval(request).id, note); } catch (err) { if (!(err instanceof ApprovalLimitError)) throw err; }
        return { status: 200, body: { id: null, watching: false } };
      }
      let a;
      try { a = desk.requestApproval(request); } catch (err) { throw err instanceof ApprovalLimitError ? new ctx.HttpError(429, err.message, { code: 'limit' }) : err; }
      ctx.broadcast('approval', { id: a.id, sessionId: a.sessionId, grants: a.grants });
      ctx.broadcast('change', { ids: [a.sessionId] });
      return { status: 201, body: { id: a.id, watching: true, expiresAt: a.expiresAt, deadline: a.deadline } };
    },
  }];
}

/** @returns {Array<{name:string, method:string, path:string, scope:string, actors:string[], remote:boolean|string, run:Function}>} */
export function routes() {
  return [...itemRoutes(), ...memoRoutes(), ...poolRoutes(), ...approvalRoutes(), ...northStarRoutes(), ...hookRoutes()];
}
