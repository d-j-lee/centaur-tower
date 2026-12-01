// The tower's HTTP surface: a JSON API and SSE stream for the human's browser, a small set of
// endpoints for hooks, and the static UI.
//
// Trust boundaries:
//   /api/*   the human. Requires the access token in a header. The tower keeps the token in this
//            process's memory and writes it nowhere in the state directory; the page keeps it in the
//            browser's origin-scoped storage (localStorage, in the browser profile) — never in a
//            cookie (cookies are shared across ports on a host). It is worthless once this run ends.
//   /hook/*  local hook processes. No token: they can only fetch what the Desk already decided to
//            hand out, or file a request for the human. They can never decide anything, they can
//            only speak for sessions the tower knows, and everything they can grow is capped.
//   static   public. The app shell contains no session data.
//   /open/*  the browser launcher. One address per `--open`, good for one GET within half a minute:
//            it redirects to the link with the token, so the token never sits in a process's arguments.
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { isSafeId } from '../store/state.js';
import { ApprovalLimitError, ReadOnlyError } from '../store/desk.js';

const MAX_BODY = 64 * 1024;
const MAX_DIRECTIVE = 4000;
const MAX_NORTH_STAR = 2000;
const MAX_WAIT_MS = 30_000;
const MAX_COMMAND = 60_000;
const MAX_SEGMENT = 4000;
// An approval request carries a whole command: 60,000 characters at up to three bytes each, plus the segment.
const MAX_APPROVAL_BODY = 256 * 1024;
const RESCAN_MS = 2000;
const HANDOFF_MS = 30_000;
// The hook events that ask for context. `via` ends up in the UI, so nothing else is stored.
const CONTEXT_EVENTS = new Set(['UserPromptSubmit', 'PostToolBatch', 'Stop', 'SessionStart']);
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.md': 'text/plain; charset=utf-8' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

class HttpError extends Error {
  /**
   * @param {{close?:boolean, code?:string, limit?:number}} [o]
   *   close: the request was not read to its end, so the connection cannot be used again
   *   code: what was refused, as a word that does not change — the page words it in its own language; `limit` goes with 'too_long'
   */
  constructor(status, message, { close = false, ...said } = {}) { super(message); this.status = status; this.close = close; this.said = said; }
}
/** A text that is longer than the tower takes. */
const tooLong = (status, what, limit) => new HttpError(status, `${what} is longer than ${limit} characters`, { code: 'too_long', limit });
const unknownSession = () => new HttpError(404, 'unknown session', { code: 'unknown_session' });

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** A host name as a Host header carries it: lower case, an IPv6 address in brackets, no port ("name:8443" is how people paste one). */
function hostName(name) {
  let host = String(name).trim().toLowerCase();
  if (!net.isIP(host)) host = host.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
  return net.isIP(host) === 6 ? `[${host}]` : host;
}

/**
 * What a refused Host is told. Someone who reached the tower by an address it was not started with
 * sees only this, so it names the address and the way to allow it — when the address is a plain
 * host name; anything else is not repeated back.
 */
function hostRefusal(hostname) {
  const plain = hostname.length <= 100 && /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$/.test(hostname);
  return plain
    ? `host not allowed: this tower does not answer to "${hostname}" — start it with --allow-host ${hostname.replace(/^\[|\]$/g, '')} to use that name`
    : 'host not allowed: this tower only answers to the names it was started with (see --allow-host)';
}

/** The request body as a JSON object. Nothing beyond `limit` bytes is ever held in memory. */
async function readJson(req, limit = MAX_BODY) {
  let size = 0;
  let chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    // Past the limit the rest is read and dropped, so the sender gets its 413 on a connection it
    // can keep — but not without end: past eight times the limit the answer is given and the line is cut.
    if (size > limit * 8) throw new HttpError(413, 'body too large', { close: true });
    if (size > limit) chunks = []; else chunks.push(chunk);
  }
  if (size > limit) throw new HttpError(413, 'body too large');
  if (!size) return {};
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'invalid JSON'); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'the body must be a JSON object');
  return body;
}

/** A label a hook sent, as a bounded string. Only the command itself is never shortened. */
const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

/**
 * @param {{index:import('../store/index.js').Index, state:import('../store/state.js').State, desk:import('../store/desk.js').Desk,
 *          webDir:string, token:string, auth?:boolean, allowHosts?:string[], clock?:()=>number}} o
 *   allowHosts: names and addresses, besides loopback, that a request's Host may carry
 *   clock: the time used for the limits below (how long a handoff address lives, how often an unknown session is looked for)
 */
export function createTower({ index, state, desk, webDir, token, auth = true, allowHosts = [], clock = Date.now }) {
  const streams = new Set();
  const hosts = new Set([...LOOPBACK, ...allowHosts.map(hostName)]);
  const webRoot = path.resolve(webDir);
  let policyBaseline = state.configHash();
  const handoffs = new Map();           // nonce → the moment it stops working

  /** An address the browser launcher can be given instead of the link: `/open/<nonce>`, answered once. */
  function openOnce() {
    const now = clock();
    for (const [nonce, until] of handoffs) if (until <= now) handoffs.delete(nonce);
    const nonce = crypto.randomBytes(24).toString('base64url');
    handoffs.set(nonce, now + HANDOFF_MS);
    return `/open/${nonce}`;
  }

  const send = (res, status, body, headers = {}) => {
    const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
    res.end(payload);
  };

  const broadcast = (event, data) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) res.write(frame);
  };
  const onChange = (ids) => broadcast('change', { ids });
  index.on('change', onChange);
  const beat = setInterval(() => broadcast('tick', { at: Date.now() }), 15_000);
  beat.unref?.();

  function serveStatic(res, pathname) {
    const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const file = path.resolve(webRoot, rel);
    if (file !== webRoot && !file.startsWith(webRoot + path.sep)) throw new HttpError(404, 'not found');
    let data;
    try { data = fs.readFileSync(file); } catch { throw new HttpError(404, 'not found'); }
    send(res, 200, data, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP, 'referrer-policy': 'no-referrer' });
  }

  const requireSession = (id) => { if (!index.entries.has(id)) throw unknownSession(); return id; };
  const changed = async (id) => { await index.touch(id); broadcast('change', { ids: [id] }); };
  let rescan = null;
  let rescannedAt = -Infinity;
  /**
   * Whether the tower knows this session. One that started a moment ago may not be indexed yet, so
   * an unknown id is worth a look at the disk — but hooks need no token, and that look reads every
   * project directory: the next one starts no sooner than RESCAN_MS after the last one ended, and
   * whoever asks in between is told "unknown".
   */
  async function knownSession(id) {
    if (index.entries.has(id)) return true;
    if (!rescan) {
      if (clock() - rescannedAt < RESCAN_MS) return false;
      rescannedAt = clock();
      rescan = (async () => {
        if (index.scanning) await index.scanning.catch(() => {});   // a scan already under way may be a partial one
        const found = await index.scan();
        if (found.length) broadcast('change', { ids: found });      // this scan saw them first; the periodic one will not report them again
      })().catch((err) => console.error('[centaur] scan failed:', err.message)).finally(() => { rescan = null; rescannedAt = clock(); });
    }
    await rescan;                                                   // those who asked while it ran share its answer
    return index.entries.has(id);
  }

  // ── /api: the human ───────────────────────────────────────────────────────────────────────────
  async function api(req, res, url, seg) {
    const method = req.method;
    const is = (m, ...shape) => method === m && seg.length === shape.length && shape.every((s, i) => s === '*' || s === seg[i]);

    if (is('GET', 'overview')) return send(res, 200, index.overview());
    if (is('GET', 'health')) {
      return send(res, 200, {
        ...index.health(), auth, clients: streams.size, watching: desk.watching(), policyChanged: state.configHash() !== policyBaseline, gate: state.config().gate,
        policy: { problems: state.configProblems() },     // where the policy in force differs from what the file's author wrote
        state: state.writeHealth(),                       // whether the heartbeat and the journals can be written
      });
    }
    if (is('GET', 'archive')) return send(res, 200, index.archive());
    if (is('GET', 'timeline')) {
      const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours') ?? 6) || 6));
      return send(res, 200, { ...index.timeline(index.now() - hours * 3_600_000), hours });
    }
    if (is('GET', 'search')) return send(res, 200, index.searchPage(url.searchParams.get('q')));     // { hits, truncated }: a list cannot say that it stopped early
    if (is('GET', 'approvals')) return send(res, 200, { pending: desk.pendingApprovals(), decided: desk.recentApprovals(20) });
    if (is('GET', 'stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`event: hello\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return undefined;
    }
    if (is('POST', 'presence')) { await readJson(req); desk.markWatching(); return send(res, 200, { ok: true }); }
    if (is('POST', 'policy', 'ack')) { await readJson(req); policyBaseline = state.configHash(); return send(res, 200, { ok: true }); }
    if (is('POST', 'approvals', '*')) {
      const body = await readJson(req);
      if (body.decision !== 'allow' && body.decision !== 'deny') throw new HttpError(400, 'decision must be allow or deny');
      let done;
      try { done = desk.decideApproval(seg[1], body.decision, String(body.note ?? '').slice(0, 500)); } catch (e) { throw new HttpError(409, e.message, { code: 'not_pending' }); }
      await changed(done.sessionId);
      return send(res, 200, done);
    }
    if (seg[0] !== 'sessions' || !seg[1]) throw new HttpError(404, 'not found');
    const id = requireSession(seg[1]);

    if (is('GET', 'sessions', '*')) {
      const d = await index.detail(id);
      if (!d) throw unknownSession();
      return send(res, 200, d);
    }
    if (is('GET', 'sessions', '*', 'agents', '*')) {
      const d = await index.detail(id, seg[3]);
      return d ? send(res, 200, d) : send(res, 404, { error: 'unknown agent' });
    }
    if (is('GET', 'sessions', '*', 'raw')) {
      const q = url.searchParams;
      const from = Math.max(0, Number(q.get('from') ?? 0) | 0);
      const to = Math.max(from, Number(q.get('to') ?? from) | 0);
      return send(res, 200, await index.raw(id, { from, to, full: q.get('full') === '1', agentId: q.get('agent') || null }));
    }
    if (is('POST', 'sessions', '*', 'seen')) { await readJson(req); index.markSeen(id); return send(res, 200, { ok: true }); }
    if (is('POST', 'sessions', '*', 'directives')) {
      const text = String((await readJson(req)).text ?? '').trim();
      if (!text) throw new HttpError(400, 'directive text is empty');
      if (text.length > MAX_DIRECTIVE) throw tooLong(400, 'directive', MAX_DIRECTIVE);
      if (!isSafeId(id)) throw new HttpError(400, 'this session id cannot receive directives');
      const d = desk.queueDirective(id, text);
      await changed(id);
      return send(res, 201, d);
    }
    if (is('DELETE', 'sessions', '*', 'directives', '*')) {
      const ok = desk.cancelDirective(id, seg[3]);
      await changed(id);
      return send(res, ok ? 200 : 404, { ok });
    }
    if (is('PUT', 'sessions', '*', 'northstar')) {
      const text = String((await readJson(req)).text ?? '').trim();
      if (!text) throw new HttpError(400, 'north star text is empty');
      if (text.length > MAX_NORTH_STAR) throw tooLong(400, 'north star', MAX_NORTH_STAR);
      if (!isSafeId(id)) throw new HttpError(400, 'this session id cannot be pinned');
      const pin = desk.setNorthStar(id, text);
      await changed(id);
      return send(res, 200, pin);
    }
    if (is('POST', 'sessions', '*', 'northstar', 'confirm')) {
      // A pin that was on disk when the tower started is only shown until the human says it is theirs.
      await readJson(req);
      const pin = desk.confirmNorthStar(id);
      if (!pin) throw new HttpError(404, 'nothing is pinned for this session', { code: 'not_pinned' });
      await changed(id);
      return send(res, 200, pin);
    }
    throw new HttpError(404, 'not found');
  }

  // ── /hook: local hook processes ───────────────────────────────────────────────────────────────
  async function hook(req, res, url, seg) {
    const is = (m, ...shape) => req.method === m && seg.length === shape.length && shape.every((s, i) => s === '*' || s === seg[i]);
    if (is('POST', 'context')) {
      const body = await readJson(req);
      if (!isSafeId(body.sessionId)) throw new HttpError(400, 'invalid session id');
      // The human can only leave things for sessions the tower shows, so for any other id there is nothing to hand out.
      if (!index.entries.has(body.sessionId)) return send(res, 200, { directives: [], northStar: null, watching: desk.watching() });
      const want = body.want ?? {};
      const directives = want.directives ? desk.claim(body.sessionId, { via: CONTEXT_EVENTS.has(body.via) ? body.via : 'unknown' }) : [];
      if (directives.length) broadcast('change', { ids: [body.sessionId] });
      // Only a pin the human set or confirmed in this run is theirs; otherwise the hook uses the session's own first prompt.
      const pin = want.northStar ? desk.northStar(body.sessionId) : null;
      return send(res, 200, { directives, northStar: pin?.confirmed ? pin : null, watching: desk.watching() });
    }
    if (is('POST', 'approval')) {
      const body = await readJson(req, MAX_APPROVAL_BODY);
      if (!isSafeId(body.sessionId)) throw new HttpError(400, 'invalid session id');
      // The human decides on what the card shows. A clipped command would be a different command,
      // so one that does not fit is refused and the hook asks in the terminal instead.
      if (typeof body.command === 'string' && body.command.length > MAX_COMMAND) throw tooLong(413, 'the command', MAX_COMMAND);
      if (typeof body.segment === 'string' && body.segment.length > MAX_SEGMENT) throw tooLong(413, 'the segment', MAX_SEGMENT);
      if (!(await knownSession(body.sessionId))) throw unknownSession();
      const request = {
        sessionId: body.sessionId, tool: str(body.tool, 200), command: str(body.command, MAX_COMMAND), segment: str(body.segment, MAX_SEGMENT), rule: str(body.rule, 100), why: str(body.why, 500),
        cwd: str(body.cwd, 1000) || null, agentId: str(body.agentId, 200) || null, timeoutSec: Math.min(600, Math.max(10, Number(body.timeoutSec) || 120)),
      };
      if (!desk.watching()) {
        // Nobody is looking at the tower: record that it was asked (while there is room), and hand the question back at once.
        try { desk.withdrawApproval(desk.requestApproval(request).id, 'unwatched'); } catch (err) { if (!(err instanceof ApprovalLimitError)) throw err; }
        return send(res, 200, { id: null, watching: false });
      }
      let a;
      try { a = desk.requestApproval(request); } catch (err) { throw err instanceof ApprovalLimitError ? new HttpError(429, err.message, { code: 'limit' }) : err; }
      broadcast('approval', { id: a.id, sessionId: a.sessionId });
      broadcast('change', { ids: [a.sessionId] });
      return send(res, 201, { id: a.id, watching: true, expiresAt: a.expiresAt });
    }
    if (is('GET', 'approval', '*')) {
      const wait = Math.min(MAX_WAIT_MS, Math.max(0, Number(url.searchParams.get('wait') ?? 0) || 0));
      const a = await desk.waitApproval(seg[1], wait);
      if (!a) throw new HttpError(404, 'unknown approval');
      return send(res, 200, { id: a.id, decision: a.decision, note: a.note });
    }
    if (is('POST', 'approval', '*', 'withdraw')) {
      const body = await readJson(req);
      const a = desk.withdrawApproval(seg[1], String(body.reason ?? '').slice(0, 80));
      if (a) broadcast('change', { ids: [a.sessionId] });
      return send(res, 200, { ok: !!a });
    }
    throw new HttpError(404, 'not found');
  }

  async function handle(req, res) {
    const hostHeader = String(req.headers.host ?? '');
    const hostname = (hostHeader.startsWith('[') ? hostHeader.slice(0, hostHeader.indexOf(']') + 1) : hostHeader.split(':')[0]).toLowerCase();
    if (!hosts.has(hostname)) throw new HttpError(403, hostRefusal(hostname));
    let url;
    let seg;
    try {
      url = new URL(req.url, `http://${hostHeader}`);
      seg = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    } catch { throw new HttpError(400, 'malformed request path'); }   // e.g. a broken percent-encoding: the sender's mistake, not ours
    const origin = req.headers.origin;

    if (seg[0] === 'hook') {
      // Browsers attach Origin to cross-site POSTs and cannot set this header without a CORS preflight we never grant.
      if (origin || req.headers['x-centaur-hook'] !== '1') throw new HttpError(403, 'hook endpoints are not available to browsers');
      return hook(req, res, url, seg.slice(1));
    }
    if (seg[0] === 'api') {
      if (auth && !safeEqual(req.headers['x-centaur-token'] ?? '', token)) throw new HttpError(401, 'not authenticated');
      if (req.method !== 'GET' && origin && origin !== `http://${hostHeader}`) throw new HttpError(403, 'cross-origin request refused');
      return api(req, res, url, seg.slice(1));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
    if (seg[0] === 'open') {
      // Only a GET uses the address up: a HEAD from a link preview must not spend it.
      if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
      // …and only a request for the address itself: /open/<nonce>/x is somebody guessing, or a mangled link.
      const exact = seg.length === 2 && url.pathname === `/open/${seg[1]}`;
      const until = exact ? handoffs.get(seg[1]) : undefined;
      if (exact) handoffs.delete(seg[1]);
      if (!(until > clock())) throw new HttpError(404, 'not found');
      res.writeHead(302, { location: auth ? `/#token=${token}` : '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
      return res.end();
    }
    return serveStatic(res, url.pathname);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((thrown) => {
      // A desk that only shows the journals takes nothing: that is a refusal, not a failure of the tower.
      const err = thrown instanceof ReadOnlyError ? new HttpError(403, thrown.message, { code: 'read_only' }) : thrown;
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error('[centaur]', err);
      if (res.headersSent) { res.end(); return; }
      const body = status === 500 ? { error: 'internal error' } : { error: err.message, ...err.said };
      if (!err.close) { send(res, status, body); return; }
      // What is left of this request will not be read. A client that kept the connection would send
      // its next request into the middle of this one, so it is told to drop it, and the socket goes
      // as soon as the answer is out.
      const { socket } = res;
      res.once('finish', () => socket?.destroy());
      send(res, status, body, { connection: 'close' });
    });
  });

  return {
    server,
    broadcast,
    openOnce,
    /** Adds a name or address a request's Host may carry — the address a `--host <name>` turned out to be, known only once listening. */
    allowHost: (name) => { hosts.add(hostName(name)); },
    clients: () => streams.size,
    close: () => new Promise((resolve) => {
      clearInterval(beat);
      index.off('change', onChange);
      for (const res of streams) res.end();
      streams.clear();
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}
