// A stand-in for the tower's door that serves only the desk's route module, for the desk's own tests: it
// matches a route, checks the actor against the route's list, builds the ctx a route module is given and maps
// refusals the way src/server/http.js does. The real door (actors from tokens and credentials, Host and Origin
// checks, the route registry) is http.js; test/unit/desk-items.test.js also runs through it where it loads
// route modules.
import http from 'node:http';
import { routes } from '../src/server/routes/desk.js';
import { isSafeId } from '../src/store/state.js';
import { ReadOnlyError } from '../src/store/desk.js';

export class HttpError extends Error {
  constructor(status, message, { close = false, ...said } = {}) { super(message); this.status = status; this.close = close; this.said = said; }
}
const tooLong = (status, what, limit) => new HttpError(status, `${what} is longer than ${limit} characters`, { code: 'too_long', limit });

export const PAGE = { kind: 'page', id: 'page', label: '페이지' };
export const CONSOLE = { kind: 'console', id: 'c1', label: '관제 터미널' };
export const TERMINAL = { kind: 'terminal', id: 't1', label: '터미널 1' };
export const HOOK = { kind: 'hook', id: 'hook', label: 'hook' };

function match(pattern, pathname) {
  const want = pattern.split('/').filter(Boolean);
  const got = pathname.split('/').filter(Boolean);
  if (want.length !== got.length) return null;
  const params = {};
  for (let i = 0; i < want.length; i += 1) {
    if (want[i].startsWith(':')) {
      try { params[want[i].slice(1)] = decodeURIComponent(got[i]); } catch { return null; }
    } else if (want[i] !== got[i]) return null;
  }
  return params;
}

/**
 * @param {{desk:import('../src/store/desk.js').Desk, state:import('../src/store/state.js').State,
 *          index:{entries:Map<string,unknown>, facts?:(id:string)=>object|null, touch?:(id:string)=>Promise<void>}}} o
 */
export function deskDoor({ desk, state, index, clock = Date.now }) {
  const table = routes();
  const names = new Set();
  for (const r of table) {
    if (names.has(r.name)) throw new Error(`route name ${r.name} twice`);
    names.add(r.name);
  }
  const seen = { changed: [], broadcasts: [], logs: [] };

  async function call(method, url, { body, actor = PAGE } = {}) {
    const u = new URL(url, 'http://127.0.0.1');
    for (const r of table) {
      if (r.method !== method) continue;
      const params = match(r.path, u.pathname);
      if (!params) continue;
      if (!r.actors.includes(actor.kind)) return { status: 403, body: { error: 'not allowed', code: 'not_allowed' } };
      const ctx = {
        index, desk, state, auth: null, actor, loopback: true, now: clock, policy: () => state.config(),
        readJson: async () => {
          if (body === undefined) return {};
          if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'the body must be a JSON object');
          return JSON.parse(JSON.stringify(body));
        },
        changed: async (id) => { seen.changed.push(id); },
        broadcast: (event, data) => { seen.broadcasts.push({ event, data }); },
        requireSession: (id) => { if (!index.entries.has(id)) throw new HttpError(404, 'unknown session', { code: 'unknown_session' }); return id; },
        knownSession: async (id) => index.entries.has(id),
        isSafeId, HttpError, tooLong, log: (...line) => { seen.logs.push(line.join(' ')); },
      };
      try {
        const out = await r.run(ctx, { params, query: u.searchParams, headers: {} });
        return { status: out?.status ?? 200, body: out?.body ?? null, route: r };
      } catch (thrown) {
        const err = thrown instanceof ReadOnlyError ? new HttpError(403, thrown.message, { code: 'read_only' }) : thrown;
        if (!(err instanceof HttpError)) throw err;
        return { status: err.status, body: { error: err.message, ...err.said }, route: r };
      }
    }
    return { status: 404, body: { error: 'not found' } };
  }

  /** A real HTTP listener for the hook's own client: `/hook/*` as the hook actor. */
  function listen() {
    const server = http.createServer(async (req, res) => {
      let text = '';
      for await (const chunk of req) text += chunk;
      let parsed;
      try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = '(invalid)'; }
      const actor = req.url.startsWith('/hook/') ? HOOK : PAGE;
      let out;
      try { out = await call(req.method, req.url, { body: parsed, actor }); } catch (err) { out = { status: 500, body: { error: String(err?.message ?? err) } }; }
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
    return new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, close: () => new Promise((r) => server.close(r)) })); });
  }

  return { call, listen, table, seen };
}
