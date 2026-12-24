// The workspace reader's routes (D40): a session's directories, one folder of them, one file, a background
// job's output. Read only, behind the run token or a terminal credential, refused beyond loopback unless the policy says
// workspace.remote, and off altogether with workspace.enabled false. The rules live in src/core/pathpolicy.js and
// src/store/workspace.js; these routes only carry their answers, and say every refusal with a code the page words
// (`err.code.<code>`) and the reason (`why`, worded by `ws.why.<why>`).
import { envOf, list, outputOf, placeFiles, read, readTouched, rootsOf, tail, touched } from '../../store/workspace.js';
import { LIMITS } from '../../core/pathpolicy.js';
import { normalize } from '../../core/normalize.js';
import { HUMANS } from '../auth.js';

const READ = { scope: 'read-sensitive', actors: HUMANS, remote: 'workspace.remote' };
const MAX_KIB = 16 * 1024;

/** The policy's workspace section as this module reads it: absent (before the policy knows the keys) is on, 1 MiB. */
function settingsOf(ctx) {
  const ws = ctx.policy?.()?.workspace ?? {};
  const kib = ws.maxFileKiB;
  return { enabled: ws.enabled !== false, maxKiB: Number.isInteger(kib) && kib >= 1 ? Math.min(kib, MAX_KIB) : LIMITS.wholeKiB };
}

/** The session's detail, once the viewer is known to be on and the session known to the tower. */
async function sessionOf(ctx, req) {
  const settings = settingsOf(ctx);
  if (!settings.enabled) throw new ctx.HttpError(403, 'the workspace viewer is off (policy workspace.enabled)', { code: 'workspace_off' });
  const id = ctx.requireSession(req.params.id);
  const detail = await ctx.index.detail(id);
  if (!detail) throw new ctx.HttpError(404, 'unknown session', { code: 'unknown_session' });
  // Where rootKind() looks: this machine's home and temp, Claude Code's directories (its own and every --root the tower
  // reads), and this tower's state directory.
  return { detail, settings, env: envOf({ state: ctx.state?.home, roots: ctx.index?.roots }) };
}

/**
 * The detail with each file the session changed placed in the directory it was written from: the transcript record of
 * its last touch names that directory (read through normalize(), as every raw record is).
 */
function placed(ctx, id, detail) {
  if (typeof ctx.index.raw !== 'function') return detail;
  return placeFiles(detail, async (line) => {
    const [got] = await ctx.index.raw(id, { from: line, to: line });
    return got?.record ? normalize(got.record, line).cwd : null;
  });
}

/** A refusal of a path, as the page reads it: the code, the reason, and what is known of the file. */
function refused(ctx, got) {
  const known = { ...(Number.isFinite(got.size) ? { size: got.size } : {}), ...(Number.isFinite(got.mtime) ? { mtime: got.mtime } : {}) };
  if (got.kind === 'binary' || got.why === 'not_text') return new ctx.HttpError(415, 'not a text file', { code: 'not_text', why: 'not_text', ...known });
  if (got.why === 'too_large') return new ctx.HttpError(413, 'the file is too large to open', { code: 'too_large', why: 'too_large', ...known });
  if (got.why === 'missing') return new ctx.HttpError(404, 'no such file', { code: 'path_refused', why: 'missing' });
  return new ctx.HttpError(403, `this path is not opened (${got.why})`, { code: 'path_refused', why: got.why });
}

/** The root a request names, which must be one of the session's directories, and browsable. */
function rootOf(ctx, detail, env, query) {
  const asked = query.get('root') ?? '';
  const root = rootsOf(detail, env).find((r) => r.path === asked);
  if (!root) throw refused(ctx, { why: 'unknown_root' });
  if (root.kind !== 'project') throw refused(ctx, { why: root.why });
  return root.path;
}

/** @returns {import('../http.js').Route[]} */
export function routes() {
  return [
    {
      // Where the viewer can start: the session's directories with their kind, and the files it and its subagents changed,
      // the first LIMITS.touched of them with how many there are.
      name: 'workspace.roots', method: 'GET', path: '/api/sessions/:id/workspace', ...READ,
      run: async (ctx, req) => {
        const { detail, settings, env } = await sessionOf(ctx, req);
        const files = touched(await placed(ctx, req.params.id, detail), env, Infinity);
        return { body: { roots: rootsOf(detail, env), touched: files.slice(0, LIMITS.touched), touchedTotal: files.length, maxFileKiB: settings.maxKiB } };
      },
    },
    {
      // One folder: ?root=<one of the session's directories>&path=<inside it>.
      name: 'workspace.list', method: 'GET', path: '/api/sessions/:id/workspace/list', ...READ,
      run: async (ctx, req) => {
        const { detail, env } = await sessionOf(ctx, req);
        const root = rootOf(ctx, detail, env, req.query);
        const got = await list(root, req.query.get('path') ?? '', { env });
        if (got.why) throw refused(ctx, got);
        return { body: { root, ...got } };
      },
    },
    {
      // One file: ?root=&path=, or ?touched=<absolute path> for a file the session or a subagent of it wrote, wherever it is.
      name: 'workspace.file', method: 'GET', path: '/api/sessions/:id/workspace/file', ...READ,
      run: async (ctx, req) => {
        const { detail, settings, env } = await sessionOf(ctx, req);
        const asked = req.query.get('touched');
        const got = asked !== null
          ? await readTouched(await placed(ctx, req.params.id, detail), asked, { maxKiB: settings.maxKiB, env, stood: ctx.index.stoodIn?.(req.params.id) })
          : await read(rootOf(ctx, detail, env, req.query), req.query.get('path') ?? '', { maxKiB: settings.maxKiB, env });
        if (got.kind === 'refused' || got.kind === 'binary') throw refused(ctx, got);
        return { body: asked !== null ? { touched: asked, ...got } : got };
      },
    },
    {
      // The last 64 KiB of a background shell's output, from Claude Code's task folder of this session only.
      name: 'workspace.output', method: 'GET', path: '/api/sessions/:id/jobs/:taskId/output', ...READ,
      run: async (ctx, req) => {
        const { detail } = await sessionOf(ctx, req);
        const at = outputOf(detail, req.params.taskId);
        if (at.why) throw new ctx.HttpError(at.why === 'no_output' ? 404 : 403, `this output is not opened (${at.why})`, { code: 'output_refused', why: at.why });
        const got = await tail(at.tasksDir, req.params.taskId);
        if (got.why) throw new ctx.HttpError(got.why === 'missing' ? 404 : 403, `this output is not opened (${got.why})`, { code: 'output_refused', why: got.why });
        return { body: { taskId: req.params.taskId, ...got } };
      },
    },
  ];
}
