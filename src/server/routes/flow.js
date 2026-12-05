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

/** Commands a page of the Commands tab holds unless it asks for another number, and the most it may ask for (SCALE-5). */
const COMMANDS_PAGE = 200;
const COMMANDS_PAGE_MAX = 1000;
const WHOLE = /^-?\d{1,15}$/;
const lineOf = (c) => (Number.isFinite(c?.line) ? c.line : -1);

/**
 * A page of a session's commands, which are in the order of their lines: the newest `limit`; with `before`, the `limit`
 * before that line; with `after`, the first `limit` after it (what came since the page's last). The commands of one
 * record share its line and are never split between pages. `older` and `newer`: how many lie beyond either end.
 */
function commandsPage(all, { before = null, after = null, limit = COMMANDS_PAGE }) {
  let from;
  let to;
  if (after !== null) {
    from = all.findIndex((c) => lineOf(c) > after);
    if (from < 0) from = all.length;
    to = Math.min(all.length, from + limit);
    while (to > from && to < all.length && lineOf(all[to]) === lineOf(all[to - 1])) to += 1;
  } else {
    to = before === null ? all.length : all.findIndex((c) => lineOf(c) >= before);
    if (to < 0) to = all.length;
    from = Math.max(0, to - limit);
    while (from > 0 && from < to && lineOf(all[from - 1]) === lineOf(all[from])) from -= 1;
  }
  return { commands: all.slice(from, to), total: all.length, older: from, newer: all.length - to };
}

/** `?limit`, `?before`, `?after` as whole numbers, or null when none is given: the whole list then, as before. */
function pageAsked(ctx, query) {
  if (!['limit', 'before', 'after'].some((k) => query.has(k))) return null;
  const refuse = () => new ctx.HttpError(400, `a page of commands is asked for by whole numbers: limit (1–${COMMANDS_PAGE_MAX}), and before or after a line`, { code: 'bad_page' });
  const whole = (k) => {
    if (!query.has(k)) return null;
    const v = query.get(k);
    if (!WHOLE.test(v)) throw refuse();
    return Number(v);
  };
  const limit = whole('limit') ?? COMMANDS_PAGE;
  const before = whole('before');
  const after = whole('after');
  if (limit < 1 || limit > COMMANDS_PAGE_MAX || (before !== null && after !== null)) throw refuse();
  return { limit, before, after };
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
      // The whole list, as before; with ?limit, ?before=<line> or ?after=<line>, a page of it (commandsPage, SCALE-5).
      name: 'flow.commands', method: 'GET', path: '/api/sessions/:id/commands', ...READ,
      run: async (ctx, req) => {
        const page = pageAsked(ctx, req.query);
        const all = (await detailOf(ctx, req)).commands ?? [];
        return { body: page ? commandsPage(all, page) : all };
      },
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
