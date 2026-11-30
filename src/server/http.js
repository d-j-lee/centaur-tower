// The tower's HTTP surface: a JSON API, an SSE stream and the static UI.
// It can write text into running AI sessions (directives), so every request is treated as hostile
// until proven local: loopback Host, session cookie, and same-origin + marker header for changes.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_BODY = 64 * 1024;
const MAX_DIRECTIVE = 4000;
const MAX_NORTH_STAR = 2000;
const COOKIE = 'centaur_token';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const LOCKED_PAGE = '<!doctype html><meta charset="utf-8"><title>Centaur Tower</title><body style="font:16px system-ui;margin:15vh auto;max-width:34rem;padding:0 1rem;line-height:1.6"><h1 style="font-size:1.25rem">잠겨 있습니다 · Locked</h1><p>이 관제탑은 터미널에 출력된 링크(<code>/auth?token=…</code>)로만 열립니다.<br>Open the link printed in the terminal where the tower was started.</p>';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((p) => p.trim().split('=')).filter((p) => p.length === 2));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'body too large');
    chunks.push(chunk);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'invalid JSON'); }
}

/**
 * @param {{index:import('../store/index.js').Index, state:import('../store/state.js').State, webDir:string,
 *          token:string, auth?:boolean, allowHosts?:string[]}} o
 */
export function createTower({ index, state, webDir, token, auth = true, allowHosts = [] }) {
  const streams = new Set();
  const hosts = new Set([...LOOPBACK, ...allowHosts]);
  const webRoot = path.resolve(webDir);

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
    const type = MIME[path.extname(file)] ?? 'application/octet-stream';
    send(res, 200, data, { 'content-type': type, 'content-security-policy': CSP, 'referrer-policy': 'no-referrer' });
  }

  const requireSession = (id) => { if (!index.entries.has(id)) throw new HttpError(404, 'unknown session'); return id; };

  async function api(req, res, url) {
    const seg = url.pathname.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
    const method = req.method;
    const is = (m, ...shape) => method === m && seg.length === shape.length && shape.every((s, i) => s === '*' || s === seg[i]);

    if (is('GET', 'overview')) return send(res, 200, index.overview());
    if (is('GET', 'health')) return send(res, 200, { ...index.health(), auth, clients: streams.size });
    if (is('GET', 'archive')) return send(res, 200, index.archive());
    if (is('GET', 'timeline')) {
      const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours') ?? 6) || 6));
      return send(res, 200, index.timeline(index.now() - hours * 3_600_000));
    }
    if (is('GET', 'search')) return send(res, 200, index.search(url.searchParams.get('q')));
    if (is('GET', 'approvals')) return send(res, 200, { pending: state.pendingApprovals(), decided: state.decidedApprovals(20) });
    if (is('GET', 'stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`event: hello\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return undefined;
    }
    if (is('POST', 'approvals', '*')) {
      const body = await readJson(req);
      if (body.decision !== 'allow' && body.decision !== 'deny') throw new HttpError(400, 'decision must be allow or deny');
      let done;
      try { done = state.decideApproval(seg[1], body.decision, String(body.note ?? '').slice(0, 500)); } catch (e) { throw new HttpError(409, e.message); }
      await index.touch(done.sessionId);
      broadcast('change', { ids: [done.sessionId] });
      return send(res, 200, done);
    }
    if (seg[0] !== 'sessions' || !seg[1]) throw new HttpError(404, 'not found');
    const id = requireSession(seg[1]);

    if (is('GET', 'sessions', '*')) {
      const d = await index.detail(id);
      return d ? send(res, 200, d) : send(res, 404, { error: 'unknown session' });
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
      if (text.length > MAX_DIRECTIVE) throw new HttpError(400, `directive is longer than ${MAX_DIRECTIVE} characters`);
      const d = state.queueDirective(id, text);
      await index.touch(id);
      broadcast('change', { ids: [id] });
      return send(res, 201, d);
    }
    if (is('DELETE', 'sessions', '*', 'directives', '*')) {
      const ok = state.cancelDirective(id, seg[3]);
      await index.touch(id);
      broadcast('change', { ids: [id] });
      return send(res, ok ? 200 : 404, { ok });
    }
    if (is('PUT', 'sessions', '*', 'northstar')) {
      const text = String((await readJson(req)).text ?? '').trim();
      if (!text) throw new HttpError(400, 'north star text is empty');
      if (text.length > MAX_NORTH_STAR) throw new HttpError(400, `north star is longer than ${MAX_NORTH_STAR} characters`);
      state.setNorthStar(id, text, { source: 'human' });
      await index.touch(id);
      broadcast('change', { ids: [id] });
      return send(res, 200, state.northStar(id));
    }
    throw new HttpError(404, 'not found');
  }

  async function handle(req, res) {
    const hostHeader = String(req.headers.host ?? '');
    const hostname = hostHeader.startsWith('[') ? hostHeader.slice(0, hostHeader.indexOf(']') + 1) : hostHeader.split(':')[0];
    if (!hosts.has(hostname)) throw new HttpError(403, 'host not allowed');
    const url = new URL(req.url, `http://${hostHeader}`);

    if (url.pathname === '/auth') {
      if (auth && !safeEqual(url.searchParams.get('token') ?? '', token)) throw new HttpError(403, 'bad token');
      res.writeHead(302, { location: '/', 'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`, 'cache-control': 'no-store' });
      return res.end();
    }
    const authed = !auth || safeEqual(parseCookies(req.headers.cookie)[COOKIE] ?? '', token);
    const isApi = url.pathname.startsWith('/api/');
    if (!authed) {
      if (isApi) throw new HttpError(401, 'not authenticated');
      return send(res, 401, LOCKED_PAGE, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${hostHeader}`) throw new HttpError(403, 'cross-origin request refused');
      if (req.headers['x-centaur'] !== '1') throw new HttpError(403, 'missing x-centaur header');
      if (!isApi) throw new HttpError(405, 'method not allowed');
    }
    if (isApi) return api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
    return serveStatic(res, url.pathname);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error('[centaur]', err);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'internal error' : err.message });
      else res.end();
    });
  });

  return {
    server,
    broadcast,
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
