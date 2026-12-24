// The assisting session's routes (D43). Off unless the policy turns it on (assist.enabled); from this machine
// unless it says otherwise (assist.remote). A preview builds the exact bytes a run would send — a masked digest and the
// ask — and fixes how it would run (the policy values that reach its command line, and its time cap); it is kept ten
// minutes under its SHA-256, one build at a time. A run sends a preview's bytes, run as the preview showed, and nothing
// else: a policy changed since, the assisting session turned off (even if on again: any write to the policy file since),
// or the hourly cap reached make that preview stale.
// One run at a time per state directory (the run lock, which `centaur brief` takes too), so many an hour. The answer
// comes back on the stream (`assist`) and is kept masked, with what it cites and the turn it was made at, so a reader
// can tell how stale it is. Nothing here changes a session's status, evidence or signals.
// A run goes with the tower's environment, whatever config folder (`--root`) a session was found under: a preview says
// which accounts its digest holds and whose login the run goes under when that is not the sessions' own (`reach`).
import crypto from 'node:crypto';
import { locateClaude } from '../../assist/locate.js';
import { assistOnce, maskedSession, maskedFleet, previewOf, changedSince, reachFor } from '../../assist/run.js';
import { partitionsOf, partitionOfRoot } from '../../core/partition.js';
import { AssistLog, FLEET, sessionScope } from '../../store/assistlog.js';
import { citationsOf, staleTurns, ASK_MAX } from '../../core/digest.js';
import { redact, redactDeep } from '../../core/redact.js';
import { HUMANS } from '../auth.js';

/** A preview is good for this long, and only so many are kept. */
const PREVIEW_MS = 10 * 60_000;
const PREVIEWS_KEPT = 32;
const SESSION_KINDS = new Set(['brief', 'decide', 'drift']);
const byOf = (ctx) => ctx.actor?.label || ctx.actor?.kind || null;

/** @returns {import('../http.js').Route[]} */
export function routes() {
  // Per tower: the previews it showed, the one being built, the run going now, and the runs it started (the rest were
  // read from disk).
  const previews = new Map();
  let building = null;
  let running = null;
  const mine = new Set();

  const policyOf = (ctx) => ctx.policy().assist ?? {};
  const requireOn = (ctx) => {
    const policy = policyOf(ctx);
    if (policy.enabled !== true) throw new ctx.HttpError(403, 'the assisting session is off: set assist.enabled in the policy to use it', { code: 'assist_off' });
    return policy;
  };
  const prune = (now) => {
    for (const [sha, p] of previews) if (now - p.at > PREVIEW_MS) previews.delete(sha);
    while (previews.size > PREVIEWS_KEPT) previews.delete(previews.keys().next().value);
  };
  /**
   * The tower's accounts, each a config folder it reads (D114), as the autopilot's desk knows them — with the name a
   * person declared, where one was — and the account a session's root is in. A tower with no desk works them out of the
   * index's roots, with no names.
   */
  const accountsOf = (ctx) => {
    const desk = ctx.pilot?.desk;
    if (desk && typeof desk.partitions === 'function' && typeof desk.partitionFor === 'function') return { list: desk.partitions(), partitionFor: (root) => desk.partitionFor(root) };
    const win = process.platform === 'win32';
    const { list } = partitionsOf(ctx.index.roots, { win });
    return { list, partitionFor: (root) => partitionOfRoot(root, list, { win }) };
  };
  /** Where the masked index reads from: the live index's roots and process table, its clock, and the tower's accounts. */
  const sourceOf = (ctx, accounts) => ({
    roots: ctx.index.roots, state: ctx.state, desk: ctx.desk, now: ctx.index.now, isAlive: ctx.index.isAlive, procStartOf: ctx.index.procStartOf,
    pidNamespace: () => ctx.index.namespace, uptime: ctx.index.uptime, recentDays: ctx.index.recentMs / 86_400_000, partitionFor: accounts.partitionFor,
  });
  const stale = (ctx, why) => new ctx.HttpError(409, `${why}: preview again`, { code: 'stale_preview' });
  /**
   * The session a preview or a run is for, when its answers can be kept: they are kept under its id as a file name
   * (assist/session-<id>.jsonl), so for a session the tower shows under another id the answer of a run would be lost.
   */
  const keptFor = (ctx, req) => {
    const id = ctx.requireSession(req.params.id);
    if (!ctx.isSafeId(id)) throw new ctx.HttpError(400, 'this session id cannot keep the assisting session\'s answers', { code: 'unsafe_id' });
    return id;
  };
  const unreadable = (ctx, err) => new ctx.HttpError(409, err.message, { code: 'assist_unreadable' });
  /** This hour's runs, from runs.json: one that cannot be read refuses (the cap fails closed). */
  const runsNow = (ctx, log) => {
    try { return log.runsSince(ctx.now()).length; } catch (err) { if (err?.code === 'assist_unreadable') throw unreadable(ctx, err); throw err; }
  };

  /**
   * Builds a preview, one at a time per tower: a request the same as the one being built shares it, another waits for
   * none and is refused (409 assist_busy). Refused before it is built when the hourly cap is spent (429 assist_rate).
   */
  const preview = async (ctx, key, policy, stamp, build) => {
    const log = new AssistLog(ctx.state.home);
    const used = runsNow(ctx, log);
    const limit = policy.maxRunsPerHour;
    if (used >= limit) throw new ctx.HttpError(429, `no more than ${limit} runs an hour (assist.maxRunsPerHour)`, { code: 'assist_rate', limit });
    if (building && building.key !== key) throw new ctx.HttpError(409, 'another preview is being built: try again in a moment', { code: 'assist_busy' });
    if (!building) {
      const promise = (async () => {
        const { scope, sessionId, p } = await build();
        prune(ctx.now());
        previews.set(p.sha, { ...p, scope, sessionId, at: ctx.now(), stamp });
        return {
          stdin: p.stdin, chars: p.chars, masked: p.masked, sha: p.sha, model: p.run.model, maxUsd: p.run.maxUsdPerRun,
          timeoutSec: p.run.timeoutSec, settingSources: p.run.settingSources,
          kind: p.kind, lang: p.lang, system: p.system, basis: p.basis, claude: locateClaude() !== null,
          maxRunsPerHour: limit ?? null, runsLeft: Math.max(0, limit - used),
          // Only where a session is in another account than the run's folder: a tower over its own one says what it said.
          ...(p.reach ? { reach: p.reach } : {}),
        };
      })();
      building = { key, promise };
      promise.then(() => {}, () => {}).finally(() => { if (building?.promise === promise) building = null; });
    }
    return { body: { ...(await building.promise) } };
  };

  /**
   * Starts the run a preview showed, as it showed it. Refusals in this order: off (a preview made while it was on is
   * stale); a preview this tower does not hold for this scope (preview_unknown: nothing it was shown under need have
   * changed — a preview is sent once, so it may have been sent already or refused as stale; or newer ones pushed it out,
   * it expired, the tower restarted, or it was never shown here); a policy changed since
   * in what the preview fixed, or a policy file written since at all — it may have been turned off and on again, which
   * reads the same (stale); a run going (here, or from this state directory under its lock: assist_busy; a lock taken
   * in another pid namespace, which cannot be judged from here: assist_lock_elsewhere); runs.json unreadable; the
   * hourly cap reached since (stale).
   */
  const start = async (ctx, scope) => {
    const body = await ctx.readJson();
    const sha = typeof body?.sha === 'string' ? body.sha : '';
    prune(ctx.now());
    const policy = policyOf(ctx);
    const p = previews.get(sha);
    const shown = p && p.scope === scope;
    if (policy.enabled !== true) {
      if (!shown) requireOn(ctx);
      previews.delete(sha);
      throw stale(ctx, 'the assisting session was turned off (assist.enabled) after this preview');
    }
    if (!shown) throw new ctx.HttpError(409, `this tower holds no such preview to send here: a preview is sent once, and this may be one already sent or refused as stale, pushed out by ${PREVIEWS_KEPT} newer ones, older than ten minutes, or shown before the tower restarted: preview again`, { code: 'preview_unknown' });
    const changed = changedSince(p.run, policy);
    if (changed.length) { previews.delete(sha); throw stale(ctx, `the policy changed since this preview (assist.${changed.join(', assist.')})`); }
    if (ctx.state.configStamp() !== p.stamp) { previews.delete(sha); throw stale(ctx, 'the policy file changed after this preview (written, replaced, or its permissions changed; the assisting session may have been turned off and on again)'); }
    if (running) throw new ctx.HttpError(409, 'the assisting session is already running', { code: 'assist_busy' });
    const log = new AssistLog(ctx.state.home);
    let lock;
    try { lock = log.lock(ctx.now()); } catch (err) {
      // Held in another pid namespace: its own code, so a page says which file to delete and when, not "try again".
      if (err?.code === 'assist_lock_elsewhere') throw new ctx.HttpError(409, err.message, { code: 'assist_lock_elsewhere' });
      if (err?.code === 'assist_busy') throw new ctx.HttpError(409, 'the assisting session is already running from this state directory', { code: 'assist_busy' });
      throw err;
    }
    // The cap is counted and the run noted under the lock: no other process counts between the two.
    try {
      if (runsNow(ctx, log) >= policy.maxRunsPerHour) { previews.delete(sha); throw stale(ctx, `the hourly cap (assist.maxRunsPerHour, ${policy.maxRunsPerHour}) was reached after this preview`); }
      log.noteRun(ctx.now());
    } catch (err) { lock.release(); throw err; }
    previews.delete(sha);
    const runId = crypto.randomUUID();
    const at = ctx.now();
    const by = byOf(ctx);
    const { sessionId } = p;
    running = { runId, scope };
    ctx.broadcast('assist', { sessionId, runId, state: 'running' });
    // The record is kept once, however the run ends — a stop (killAll) included, synchronously — then the lock goes.
    let kept = false;
    const keep = (result) => {
      if (kept) return;
      kept = true;
      // Kept as it may be shown and sent on: masked; and checked against the markers the digest held.
      const text = redact(String(result?.text ?? ''));
      const record = {
        runId, kind: p.kind, lang: p.lang, at, model: result?.model ?? (p.run.model || null), costUsd: result?.costUsd ?? null, ms: result?.ms ?? null,
        text, error: result?.error ?? null, stderrHead: result?.stderrHead || null, citations: citationsOf(text, p.markers), basis: p.basis, sha: p.sha, by,
      };
      try { log.append(scope, record); mine.add(runId); } catch (err) { ctx.log('[centaur] the assisting session\'s answer could not be kept:', err?.message ?? err); }
      lock.release();
      if (running?.runId === runId) running = null;
      ctx.broadcast('assist', { sessionId, runId, state: result?.ok ? 'done' : 'failed' });
    };
    (async () => {
      let result;
      try {
        ({ result } = await assistOnce({ home: ctx.state.home, stdin: p.stdin, system: p.system, policy: { ...policy, ...p.run }, claude: locateClaude(), timeoutMs: p.run.timeoutSec * 1000, keep }));
      } catch (err) {
        result = { ok: false, text: '', costUsd: null, model: null, ms: null, error: 'exit', stderrHead: redact(String(err?.message ?? err)).slice(0, 300) };
      }
      keep(result);
    })().catch((err) => { if (running?.runId === runId) running = null; lock.release(); ctx.log('[centaur] the assisting session failed:', err?.message ?? err); });
    return { status: 202, body: { runId } };
  };

  const shown = (r, turnNow) => ({
    runId: r.runId, kind: r.kind ?? null, lang: r.lang ?? null, at: r.at ?? null, model: r.model ?? null, costUsd: r.costUsd ?? null, ms: r.ms ?? null,
    text: typeof r.text === 'string' ? r.text : '', citations: r.citations ?? { total: 0, missing: 0 }, basis: r.basis ?? null,
    stale: { turns: staleTurns(r.basis, turnNow) }, fromDisk: !mine.has(r.runId), error: r.error ?? null, stderrHead: r.stderrHead ?? null, by: r.by ?? null,
  });

  return [
    {
      name: 'assist.preview', method: 'GET', path: '/api/sessions/:id/assist/preview', scope: 'spend', actors: HUMANS, remote: 'assist.remote',
      run: async (ctx, req) => {
        // Taken before the policy is read: a write after it makes this preview stale, whatever it changed.
        const stamp = ctx.state.configStamp();
        const policy = requireOn(ctx);
        const id = keptFor(ctx, req);
        const kind = req.query.get('kind') || 'brief';
        if (!SESSION_KINDS.has(kind)) throw new ctx.HttpError(400, 'kind must be brief, decide or drift', { code: 'assist_kind' });
        const ask = req.query.get('ask') ?? '';
        if (ask.length > ASK_MAX) throw ctx.tooLong(400, 'the question', ASK_MAX);
        const lang = req.query.get('lang') ?? 'ko';
        const withMemos = req.query.get('memos') === '1';
        return preview(ctx, JSON.stringify([sessionScope(id), kind, lang, withMemos, ask]), policy, stamp, async () => {
          const accounts = accountsOf(ctx);
          const detail = await maskedSession({ ...sourceOf(ctx, accounts), id });
          if (!detail) throw new ctx.HttpError(404, 'unknown session', { code: 'unknown_session' });
          // The human's memos go along only when asked for, masked as the rest is.
          const memos = withMemos && typeof ctx.desk.memos === 'function' ? redactDeep(ctx.desk.memos(id) ?? [], { emails: true }) : [];
          const reach = reachFor({ detail, kind, accounts: accounts.list });
          return { scope: sessionScope(id), sessionId: id, p: previewOf({ detail, kind, ask, lang, now: ctx.now(), policy, memos, reach }) };
        });
      },
    },
    {
      name: 'assist.run', method: 'POST', path: '/api/sessions/:id/assist', scope: 'spend', actors: HUMANS, remote: 'assist.remote',
      run: async (ctx, req) => start(ctx, sessionScope(keptFor(ctx, req))),
    },
    {
      name: 'assist.list', method: 'GET', path: '/api/sessions/:id/assist', scope: 'read-sensitive', actors: HUMANS, remote: 'assist.remote',
      run: async (ctx, req) => {
        const id = ctx.requireSession(req.params.id);
        const turnNow = (await ctx.index.detail(id))?.story?.turns?.at(-1)?.n ?? null;
        return { body: new AssistLog(ctx.state.home).list(sessionScope(id)).map((r) => shown(r, turnNow)) };
      },
    },
    {
      name: 'assist.fleetPreview', method: 'GET', path: '/api/assist/fleet/preview', scope: 'spend', actors: HUMANS, remote: 'assist.remote',
      run: async (ctx, req) => {
        const stamp = ctx.state.configStamp();
        const policy = requireOn(ctx);
        const ask = req.query.get('ask') ?? '';
        if (ask.length > ASK_MAX) throw ctx.tooLong(400, 'the question', ASK_MAX);
        const lang = req.query.get('lang') ?? 'ko';
        return preview(ctx, JSON.stringify([FLEET, 'fleet', lang, false, ask]), policy, stamp, async () => {
          const accounts = accountsOf(ctx);
          const fleet = await maskedFleet(sourceOf(ctx, accounts));
          const reach = reachFor({ detail: fleet, kind: 'fleet', accounts: accounts.list });
          return { scope: FLEET, sessionId: null, p: previewOf({ detail: fleet, kind: 'fleet', ask, lang, now: ctx.now(), policy, reach }) };
        });
      },
    },
    {
      name: 'assist.fleetRun', method: 'POST', path: '/api/assist/fleet', scope: 'spend', actors: HUMANS, remote: 'assist.remote',
      run: async (ctx) => start(ctx, FLEET),
    },
    {
      name: 'assist.fleetList', method: 'GET', path: '/api/assist/fleet', scope: 'read-sensitive', actors: HUMANS, remote: 'assist.remote',
      run: async (ctx) => ({ body: new AssistLog(ctx.state.home).list(FLEET).map((r) => shown(r, null)) }),
    },
  ];
}
