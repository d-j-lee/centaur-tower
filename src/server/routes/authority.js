// The door's own routes (D31, D32): claim a one-time ticket, mint one, list the terminals, disconnect one, rotate.
// The authority itself lives in ../auth.js; these routes only carry its answers over HTTP.
import { pageLink, LAUNCHER_TICKET_MS } from '../auth.js';

/** Who claims, as the alarm names them: the address the request came from and what the client says it is. */
const peerOf = (req) => `${req.peer?.address ?? '?'} · ${req.headers['user-agent'] ?? 'no user agent'}`;

/** @returns {import('../http.js').Route[]} */
export function routes() {
  return [
    {
      // No token: the ticket in the header is the credential, once. `anonymous` is the actor of a request that holds
      // none; an Origin, when a browser sends one, must be the tower's own address (checked here and by the door).
      name: 'auth.claim', method: 'POST', path: '/api/claim', scope: 'admin', actors: ['anonymous', 'page', 'console', 'terminal'], remote: true,
      run: async (ctx, req) => {
        await ctx.readJson();       // nothing is in it; it is read (within the usual limit) so the connection can be used again
        const got = ctx.auth.claim(req.headers['x-centaur-ticket'] ?? '', { peer: peerOf(req), origin: req.headers.origin, host: req.headers.host });
        return { status: 200, body: got };
      },
    },
    {
      // A page link (the page asks for one to open in another tab or browser) or a terminal ticket (the connection
      // sheet). The ticket is shown once, to whoever asked; who minted it is the actor, never what the body says.
      // `launcher: true` asks for a page link that goes to a browser launcher's arguments, where another process may read
      // it: its ticket lives LAUNCHER_TICKET_MS, as the tower's own --open link does (D32).
      name: 'auth.mint', method: 'POST', path: '/api/tickets', scope: 'admin', actors: ['page', 'console'], remote: true,
      run: async (ctx, req) => {
        const body = await ctx.readJson();
        if (body.kind !== 'page' && body.kind !== 'terminal') throw new ctx.HttpError(400, 'kind must be page or terminal', { code: 'bad_kind' });
        if (body.launcher !== undefined && body.launcher !== true && body.launcher !== false) throw new ctx.HttpError(400, 'launcher must be true or false');
        if (body.launcher === true && body.kind !== 'page') throw new ctx.HttpError(400, 'only a page link goes to a browser launcher');
        const minted = ctx.auth.mintTicket(body.kind, { label: typeof body.label === 'string' ? body.label : '', by: ctx.actor.label, ...(body.launcher === true ? { ttlMs: LAUNCHER_TICKET_MS } : {}) });
        const link = body.kind === 'page' ? pageLink(`http://${req.headers.host}`, minted.ticket, { next: body.next }) : undefined;
        return { status: 201, body: { ...minted, link } };
      },
    },
    {
      name: 'auth.clients', method: 'GET', path: '/api/clients', scope: 'admin', actors: ['page', 'console'], remote: true,
      run: async (ctx) => ({ body: { clients: ctx.auth.clients(), tickets: ctx.auth.waitingTickets(), alarms: ctx.auth.alarms() } }),
    },
    {
      // A terminal may disconnect itself (and nobody else: the authority refuses with not_allowed).
      name: 'auth.revoke', method: 'DELETE', path: '/api/clients/:id', scope: 'admin', actors: ['page', 'console', 'terminal'], remote: true,
      run: async (ctx, req) => ({ body: ctx.auth.revoke(req.params.id, ctx.actor) }),
    },
    {
      // Everything that could act stops working: every terminal falls back, every tab of another browser locks. The caller gets the
      // new token, and so do the other tabs opened at this same address: they read the token it stores (localhost, 127.0.0.1
      // and [::1] are different addresses, each with its own storage).
      name: 'auth.rotate', method: 'POST', path: '/api/rotate', scope: 'admin', actors: ['page', 'console'], remote: true,
      run: async (ctx) => { await ctx.readJson(); return { body: { token: ctx.auth.rotate(ctx.actor) } }; },
    },
  ];
}
