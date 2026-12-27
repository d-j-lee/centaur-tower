// The optional touch link (v1). Only a local, authenticated page issues the offer or requests navigation.
// "anonymous" means no Tower credentials: the peer must present the dedicated Weave key on its one socket.
const LIMIT = 8192;
const READ_MS = 3000;
const WEAVE = 'x-centaur-weave';
const pageOnly = (h) => [WEAVE, 'x-centaur-client', 'x-centaur-ticket', 'x-centaur-hook'].every((k) => h[k] === undefined);
const direct = (h) => !Object.keys(h).some((k) => ['forwarded', 'via', 'x-real-ip'].includes(k) || k.startsWith('x-forwarded-'));
const MIXED = ['origin', 'sec-fetch-site', 'x-centaur-token', 'x-centaur-client', 'x-centaur-ticket', 'x-centaur-hook'];
const PEER_PATHS = new Set(['/api/weave/pair', '/api/weave/sync', '/api/weave/leave']);
const exactHost = ({ headers, headersDistinct, socket }, name) => headersDistinct.host?.length === 1
  && (headers.host === `${name}:${socket.localPort}` || (socket.localPort === 80 && headers.host === name));

// Run before the door chooses an actor, including on the hook and claim paths. A client with a Weave key cannot
// accidentally act under an accompanying Tower credential, or reuse the paired connection for other work. HTTP/1.1
// pipelining also cannot run a second request on the socket while the first is being checked.
export function guardWeave(link, HttpError) {
  const busy = new WeakSet();
  return (req, res) => {
    const { socket, headers: h } = req;
    const bound = link.owns(socket);
    const key = h[WEAVE] !== undefined;
    if (!key && !bound && !busy.has(socket)) return;
    const peer = req.method === 'POST' && PEER_PATHS.has(req.url);
    if (busy.has(socket) || MIXED.some((k) => h[k] !== undefined) || !exactHost(req, '127.0.0.1')
      || (bound && (!peer || req.url === '/api/weave/pair'))) {
      link.drop(socket);
      throw new HttpError(403, 'use a separate connection for Weave', { code: 'not_allowed', close: true });
    }
    if (!peer) throw new HttpError(401, 'Weave link refused', { code: 'weave_refused', close: true });
    busy.add(socket);
    res.once('finish', () => busy.delete(socket));
  };
}

/** This link's address is always 127.0.0.1 and the listening port. No intermediary gets a pairing code or a view. */
export function localWeave(req) {
  const { socket, headers: h } = req;
  return socket.localAddress === '127.0.0.1' && socket.remoteAddress === '127.0.0.1'
    && (exactHost(req, '127.0.0.1') || exactHost(req, 'localhost')) && direct(h);
}

/** The page's health reports the same boundary its GET checks. Browsers do not normally send Origin for that GET. */
export function weavePage(req) {
  const h = req.headers;
  return pageOnly(h) && (h.origin === undefined ? req.method === 'GET' : h.origin === `http://${h.host}`)
    && (h['sec-fetch-site'] === undefined || h['sec-fetch-site'] === 'same-origin');
}

async function handle(ctx, op, path, peer) {
  const { link, req, allowed, read } = ctx.weave;
  const { socket, headers: h } = req;
  const invalid = () => new ctx.HttpError(400, 'invalid Weave message', { code: 'weave_invalid' });
  try {
    if (req.url !== path || h['content-encoding'] !== undefined) throw invalid();
    if (peer) {
      if (h[WEAVE] === undefined) throw new ctx.HttpError(401, 'Weave link refused', { code: 'weave_refused' });
      if (op !== 'leave' && (req.httpVersion !== '1.1' || /\bclose\b/i.test(h.connection))) throw invalid();
    } else if (!weavePage(req)) throw new ctx.HttpError(403, 'use the local Tower page', { code: 'origin_refused' });
    if (op === 'status') {
      if (h['transfer-encoding'] !== undefined || Number(h['content-length'] ?? 0) !== 0) throw invalid();
    } else if (req.headersDistinct['content-type']?.length !== 1 || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'])) throw invalid();

    const message = async () => {
      const timer = setTimeout(() => socket.destroy(), READ_MS);
      try { return await read(LIMIT); } catch (err) {
        if (err instanceof ctx.HttpError && err.status === 413) throw err;
        throw invalid();
      } finally { clearTimeout(timer); }
    };
    const body = await link.receive(op, { socket, port: socket.localPort, key: h[WEAVE], allowed, read: message });
    return { body, ...(op === 'leave' ? { headers: { connection: 'close' } } : {}) };
  } catch (err) {
    // A bad sync cannot leave old project data live. Only the original socket can retire its link.
    if (peer) link.drop(socket);
    if (err instanceof ctx.HttpError) {
      if (peer || !req.complete) err.close = true;
      throw err;
    }
    // Do not log request data, even on an internal failure.
    throw new ctx.HttpError(503, 'Weave is unavailable', { code: 'weave_unavailable', close: true });
  }
}

export function routes() {
  const route = (op, method, suffix, scope, peer = false) => {
    const path = '/api/weave' + suffix;
    return { name: 'weave.' + op, method, path, scope, actors: [peer ? 'anonymous' : 'page'], remote: false, run: (ctx) => handle(ctx, op, path, peer) };
  };
  return [
    route('status', 'GET', '', 'read-sensitive'),
    route('offer', 'POST', '/offer', 'admin'),
    route('open', 'POST', '/open', 'act'),
    route('disconnect', 'DELETE', '', 'admin'),
    route('pair', 'POST', '/pair', 'admin', true),
    route('sync', 'POST', '/sync', 'act', true),
    route('leave', 'POST', '/leave', 'act', true),
  ];
}
