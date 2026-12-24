// What the page reads of a session on every change, and what it reads only when asked (D38): the lite detail with the
// turn index, one whole turn, the commands, the subagents and background work. The projection lives in src/core/flow.js; these routes only carry it.
import { liteOf, turnOf, INDEX_PAGE } from '../../core/flow.js';
import { HUMANS } from '../auth.js';

const READ = { scope: 'read', actors: HUMANS, remote: true };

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

/** Commands a page of the Commands tab holds unless it asks for another number, and the most it may ask for (D68). */
const COMMANDS_PAGE = 200;
const COMMANDS_PAGE_MAX = 1000;
const WHOLE = /^-?\d{1,15}$/;
const lineOf = (c) => (Number.isFinite(c?.line) ? c.line : -1);

/**
 * A page of a session's commands, which are in the order of their lines: the newest `limit`; with `before`, the `limit`
 * before that line; with `after`, the first `limit` after it — what came since — led by the commands at or before that
 * line that changed after it (`endedAt`, Index#commandsOf: one the page holds while it runs, which has ended since, or
 * whose launch to the background was answered since). The page merges those by their id. The commands of one record share
 * its line and are never split between pages. `older` and `newer`: how many lie beyond either end of the new ones.
 * `through`: the last line read; a page that holds the newest commands (`newer` 0) asks after it next, and hears both
 * what came and what changed.
 */
function commandsPage({ commands: all, through, endedAt }, { before = null, after = null, limit = COMMANDS_PAGE }) {
  let from;
  let to;
  let ended = [];
  if (after !== null) {
    from = all.findIndex((c) => lineOf(c) > after);
    if (from < 0) from = all.length;
    to = Math.min(all.length, from + limit);
    while (to > from && to < all.length && lineOf(all[to]) === lineOf(all[to - 1])) to += 1;
    ended = all.slice(0, from).filter((c) => (endedAt(c) ?? -1) > after);
  } else {
    to = before === null ? all.length : all.findIndex((c) => lineOf(c) >= before);
    if (to < 0) to = all.length;
    from = Math.max(0, to - limit);
    while (from > 0 && from < to && lineOf(all[from - 1]) === lineOf(all[from])) from -= 1;
  }
  return { commands: [...ended, ...all.slice(from, to)], total: all.length, older: from, newer: all.length - to, through };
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

/** A revision the index hands out (Index#revisionOf): its reading, its session model, how far it had read. */
function revisionParts(word) {
  const parts = typeof word === 'string' ? word.split('.') : [];
  if (parts.length !== 3 || !/^[0-9a-f]+$/.test(parts[0]) || !/^\d+$/.test(parts[1]) || !/^\d{1,15}$/.test(parts[2])) return null;
  return { model: `${parts[0]}.${parts[1]}`, rev: Number(parts[2]) };
}

/** The sessions whose turn rows rowStamps keeps stamps for: the last ones a lite was asked of. */
const STAMPED_SESSIONS = 32;

/**
 * Which turn rows changed at which revision, per session (D68): each lite of the newest page notes the rows that
 * differ from what the last one sent, at its revision. A page that hands back the revision of the lite it has (`since`)
 * gets only the rows noted later. One reading of a transcript is kept at a time: a revision of another (the tower
 * restarted, the transcript was read again from its start), from before the first lite of this one, or not of this index
 * at all, gets every row. Kept for the last `sessions` sessions asked of, and only for the rows on the newest page: one
 * let go is a reading begun again, so a page asking from before it gets every row.
 * @returns {((id:string, revision:string, rows:object[], since:string|null) => object[]|null) & {kept:() => {sessions:number, rows:number}}}
 */
export function rowStamps({ sessions = STAMPED_SESSIONS } = {}) {
  const kept = new Map();
  const changed = (id, revision, rows, since) => {
    const now = revisionParts(revision);
    if (!now) return null;
    let s = kept.get(id);
    kept.delete(id);
    if (!s || s.model !== now.model) s = { model: now.model, floor: now.rev, rows: new Map() };
    kept.set(id, s);
    while (kept.size > sessions) kept.delete(kept.keys().next().value);
    const here = new Set();
    for (const r of rows) {
      here.add(r.n);
      const key = JSON.stringify(r);
      if (s.rows.get(r.n)?.key !== key) s.rows.set(r.n, { key, rev: now.rev });
    }
    // A row that left the newest page is not sent from here again (an older page is whole): its stamp goes with it.
    for (const n of s.rows.keys()) if (!here.has(n)) s.rows.delete(n);
    const asked = revisionParts(since);
    if (!asked || asked.model !== now.model || asked.rev < s.floor || asked.rev > now.rev) return null;
    return rows.filter((r) => s.rows.get(r.n).rev > asked.rev);
  };
  changed.kept = () => ({ sessions: kept.size, rows: [...kept.values()].reduce((n, s) => n + s.rows.size, 0) });
  return changed;
}

/** @returns {import('../http.js').Route[]} */
export function routes() {
  const changedRows = rowStamps();
  return [
    {
      // ?before=n: the page of rows for the turns numbered below n (older turns, as the reader scrolls back).
      // ?since=<rev>: the newest page with only the rows that changed since that revision (`story.since` echoes it); the
      // page merges them by their number. Without it, or for an older page, every row.
      name: 'flow.lite', method: 'GET', path: '/api/sessions/:id/lite', ...READ,
      run: async (ctx, req) => {
        const before = Number(req.query.get('before'));
        const older = Number.isInteger(before) && before > 0 ? before : null;
        const detail = await detailOf(ctx, req);
        const lite = liteOf(detail, { before: older, limit: INDEX_PAGE });
        if (older === null && lite?.story) {
          const since = req.query.get('since');
          const rows = changedRows(detail.id, detail.rev, lite.story.index, since);
          if (rows) lite.story = { ...lite.story, index: rows, since };
        }
        return { body: { ...lite, ...aboutProcess(ctx, detail.id) } };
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
      // The whole list, as before; with ?limit, ?before=<line> or ?after=<line>, a page of it (commandsPage, D68).
      name: 'flow.commands', method: 'GET', path: '/api/sessions/:id/commands', ...READ,
      run: async (ctx, req) => {
        const page = pageAsked(ctx, req.query);
        const detail = await detailOf(ctx, req);
        // The list and the lines its commands ended at, as one reading (an index without them: the detail's, none ended).
        const read = typeof ctx.index.commandsOf === 'function' ? ctx.index.commandsOf(detail.id) : null;
        const now = read ?? { commands: detail.commands ?? [], through: -1, endedAt: () => null };
        return { body: page ? commandsPage(now, page) : now.commands };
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
