// What the page reads of a session on every change, and what it reads only when asked (D38): the lite detail with the
// turn index, one whole turn, the commands, the subagents and background work. The projection lives in src/core/flow.js; these routes only carry it.
import { liteOf, turnOf, INDEX_PAGE } from '../../core/flow.js';

const READ = { scope: 'read', actors: ['page', 'console', 'terminal'], remote: true };

/** The session's full detail, from the index (which keeps it), or 404 for a session the tower does not know. */
async function detailOf(ctx, req) {
  const id = ctx.requireSession(req.params.id);
  const detail = await ctx.index.detail(id);
  if (!detail) throw new ctx.HttpError(404, 'unknown session', { code: 'unknown_session' });
  return detail;
}

/**
 * What the info sheet says beyond the detail: the transcript's size on disk as the tower last read it, and what the
 * session registry says of the session's process — its pid, whether it answers (null: it cannot be checked from
 * here, or there is no entry), and whether anything ties that pid to the session (`checked`).
 */
function aboutProcess(ctx, id) {
  const reg = ctx.index.registry instanceof Map ? ctx.index.registry.get(id) : null;
  const entry = ctx.index.entries instanceof Map ? ctx.index.entries.get(id) : null;
  return {
    size: Number.isFinite(entry?.size) ? entry.size : null,
    process: reg ? { pid: reg.pid ?? null, alive: reg.alive ?? null, checked: reg.alive === true ? reg.checked !== false : false } : { pid: null, alive: null, checked: false },
  };
}

/** @returns {import('../http.js').Route[]} */
export function routes() {
  return [
    {
      // ?before=n: the page of rows for the turns numbered below n (older turns, as the reader scrolls back).
      name: 'flow.lite', method: 'GET', path: '/api/sessions/:id/lite', ...READ,
      run: async (ctx, req) => {
        const before = Number(req.query.get('before'));
        const detail = await detailOf(ctx, req);
        return { body: { ...liteOf(detail, { before: Number.isInteger(before) && before > 0 ? before : null, limit: INDEX_PAGE }), ...aboutProcess(ctx, detail.id) } };
      },
    },
    {
      name: 'flow.turn', method: 'GET', path: '/api/sessions/:id/turns/:n', ...READ,
      run: async (ctx, req) => {
        const turn = turnOf(await detailOf(ctx, req), req.params.n);
        if (!turn) throw new ctx.HttpError(404, 'no such turn in this session', { code: 'turn_unknown' });
        return { body: turn };
      },
    },
    {
      name: 'flow.commands', method: 'GET', path: '/api/sessions/:id/commands', ...READ,
      run: async (ctx, req) => ({ body: (await detailOf(ctx, req)).commands ?? [] }),
    },
    {
      // The Agents and jobs tab's rows: the subagents and the background work, and nothing else of the detail.
      name: 'flow.agents', method: 'GET', path: '/api/sessions/:id/agents', ...READ,
      run: async (ctx, req) => {
        const detail = await detailOf(ctx, req);
        return { body: { agents: Array.isArray(detail.agents) ? detail.agents : [], background: Array.isArray(detail.background) ? detail.background : [] } };
      },
    },
  ];
}
