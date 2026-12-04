// The jobs monitor's routes (D37, D55): one session's background work as src/core/jobs.js reads it, the fleet's (running and
// unknown work always, ended work since a time), and what a session did to one file (its Edit and Write calls, re-read
// from the transcript). Read only, behind the run token or a terminal credential. The jobs are the `jobs` object the
// session detail (/api/sessions/:id) serves, so they answer where it answers, beyond loopback too. A file's edits carry
// file contents: they answer beyond loopback only as the policy's workspace.remote allows, as the workspace reader's
// routes; they are off with workspace.enabled false, and refused for a path the reader does not open, with the reader's
// reasons (`why`, worded by `ws.why.<why>`). The work is the store's (Index#jobsFor, #fleetJobs, #fileEdits); these
// routes only carry its answers.
import { envOf } from '../../store/workspace.js';
import { LIMITS } from '../../core/pathpolicy.js';

const ACTORS = ['page', 'console', 'terminal'];
const JOBS = { scope: 'read', actors: ACTORS, remote: true };
const FILES = { scope: 'read-sensitive', actors: ACTORS, remote: 'workspace.remote' };

/** The session's detail, or 404 for a session the tower does not know. */
async function detailOf(ctx, req) {
  const id = ctx.requireSession(req.params.id);
  const detail = await ctx.index.detail(id);
  if (!detail) throw new ctx.HttpError(404, 'unknown session', { code: 'unknown_session' });
  return detail;
}

/** `?since=`: a time in milliseconds since the epoch, a whole number; absent or empty, the store's default. */
function sinceOf(ctx, query) {
  const raw = query.get('since');
  if (raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!/^\d{1,16}$/.test(raw) || !Number.isSafeInteger(n)) throw new ctx.HttpError(400, 'since must be a time in milliseconds', { code: 'bad_since' });
  return n;
}

/** @returns {import('../http.js').Route[]} */
export function routes() {
  return [
    {
      // The session's runs (with their phases and agents), shells and monitors, each with the basis of its status.
      name: 'jobs.session', method: 'GET', path: '/api/sessions/:id/jobs', ...JOBS,
      run: async (ctx, req) => ({ body: (await detailOf(ctx, req)).jobs ?? { runs: [], shells: [], monitors: [], counts: { running: 0, failed: 0, unknown: 0 }, restartAt: null } }),
    },
    {
      // ?since=<ms>: ended work since then (default: the last 24 hours); running and unknown work always.
      name: 'jobs.fleet', method: 'GET', path: '/api/jobs', ...JOBS,
      run: async (ctx, req) => ({ body: ctx.index.fleetJobs({ since: sinceOf(ctx, req.query) }) }),
    },
    {
      // ?path=<absolute path>: this session's Edit, MultiEdit, Write and NotebookEdit calls on that file, masked and cut.
      name: 'jobs.edits', method: 'GET', path: '/api/sessions/:id/files/edits', ...FILES,
      run: async (ctx, req) => {
        if (ctx.policy?.()?.workspace?.enabled === false) throw new ctx.HttpError(403, 'the workspace viewer is off (policy workspace.enabled)', { code: 'workspace_off' });
        const id = ctx.requireSession(req.params.id);
        const asked = req.query.get('path') ?? '';
        if (!asked || asked.length > LIMITS.pathChars) throw new ctx.HttpError(400, 'a path is needed', { code: 'path_refused', why: 'not_a_path' });
        const got = await ctx.index.fileEdits(id, asked, envOf({ state: ctx.state?.home, roots: ctx.index?.roots }));
        if (!got) throw new ctx.HttpError(404, 'unknown session', { code: 'unknown_session' });
        if (got.why) throw new ctx.HttpError(403, `this path is not opened (${got.why})`, { code: 'path_refused', why: got.why });
        return { body: got };
      },
    },
  ];
}
