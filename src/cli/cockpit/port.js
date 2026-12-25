// The cockpit's port (D49): one interface over the three ways a cockpit stands to the tower.
//   host      — this process runs the tower. Reads go to the in-process index and desk (the truth, not the authority);
//               every act is an HTTP request to the tower's loopback address with the console credential the tower minted
//               for this cockpit, so it passes the same door as any other actor and is attributed by it (D31).
//   attach    — a ticket was claimed for a terminal credential. Reads are /api, events /api/stream; acts as above.
//   read-only — no credential: a local read-only index (as `centaur watch`), the desk's journals re-read each tick, and
//               glance.json for a waiting approval's rule and times (D30: the request itself never leaves the tower), for
//               each session's stop (D85: it lives only in the tower) and for whether hooks find the tower. Every act is refused here with why.
// A port that holds a credential loses the act when its tower stops taking it, says why once ('gone'), and refuses every
// later act here, without asking the tower again:
//   revoked     — the tower answered 401: this credential was disconnected or the token rotated. A new one (reattach()).
//   restarted   — another tower runs for the state directory now (tower.json names another pid or port): what was claimed
//                 from the last one means nothing there. A new ticket, for the new tower.
//   unreachable — nothing answers at the tower's address. probe() asks again; when the same tower answers with this
//                 credential, the act comes back by itself.
// can.tickets says whether this connection may mint page links and terminal tickets (the console and the page may; a
// terminal may not, D32). can.brief says whether the tower's assisting session is on and its command runs there
// (/api/health assist: { enabled, reachable }); a read-only port never has it. The assisting session's preview, run and
// kept answers go through the door like any act; the 'assist' event says a run started or ended.
import http from 'node:http';
import { readGlance } from '../../store/glance.js';
import { glanceStopOf, glanceKind } from '../../core/fleet.js';

/** A refusal: from the door (`status`, `code` and the body's other fields in `extra`) or from the port itself (`why`). */
export class PortError extends Error {
  constructor(status, code, message, { why = null, extra = {} } = {}) {
    super(message);
    this.name = 'PortError';
    this.status = status;
    this.code = code;
    this.why = why;
    this.extra = extra;
  }
}

const MAX_ANSWER = 32 * 1024 * 1024;
/**
 * The connections to the tower are this module's own, never Node's global agent's: with NODE_USE_ENV_PROXY=1 that one sends
 * every request to HTTP_PROXY, and these carry a credential and what the person writes. The settings are the global agent's.
 */
const direct = new http.Agent({ keepAlive: true, scheduling: 'lifo', timeout: 5000 });
/** How long a probe of a tower that did not answer waits. */
const PROBE_MS = 3000;

/** One request to the tower. Resolves `{ status, body }`; rejects only when nothing came back. */
export function call(base, method, path, { headers = {}, body, timeoutMs = 30_000 } = {}) {
  const url = new URL(path, base);
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({
      agent: direct, host: url.hostname.replace(/^\[|\]$/g, ''), port: url.port, method, path: `${url.pathname}${url.search}`,
      headers: { accept: 'application/json', ...headers, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size <= MAX_ANSWER) chunks.push(c); });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { parsed = null; }
        resolve({ status: res.statusCode, body: parsed });
      });
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`the tower did not answer ${method} ${url.pathname} within ${Math.round(timeoutMs / 1000)} s`)));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** A small event emitter whose listeners cannot break the port. */
function events() {
  const fns = new Map();
  return {
    on(event, fn) {
      if (!fns.has(event)) fns.set(event, new Set());
      fns.get(event).add(fn);
      return () => fns.get(event)?.delete(fn);
    },
    emit(event, value) { for (const fn of [...(fns.get(event) ?? [])]) { try { fn(value); } catch { /* a listener's failure is not the port's */ } } },
  };
}

const enc = encodeURIComponent;
const session = (sid) => `/api/sessions/${enc(sid)}`;
const memoBase = (scope) => (scope === '*' ? '/api/memos' : `${session(scope)}/memos`);

/**
 * The acts, over the door, for a port that holds a credential. `send(method, path, body)` makes the request and turns
 * a refusal into a PortError.
 */
function actsOver(send) {
  return {
    decide: (aid, decision, { note = '', shownLength } = {}) => send('POST', `/api/approvals/${enc(aid)}`, { decision, note, ...(shownLength === undefined ? {} : { shownLength }) }),
    // wake: sent by waking the resting session (D93); ack: the question its waiter's Stop asked about was read (D35).
    directive: (sid, { text, when, origin, wake, ack } = {}) => send('POST', `${session(sid)}/directives`, { text, ...(when ? { when } : {}), ...(origin ? { origin } : {}),
      ...(wake === true ? { wake: true } : {}), ...(ack === true ? { ack: true } : {}) }),
    editDirective: (sid, did, { text, when, rev } = {}) => send('PATCH', `${session(sid)}/directives/${enc(did)}`, { ...(text === undefined ? {} : { text }), ...(when ? { when } : {}), ...(rev === undefined ? {} : { rev }) }),
    cancelDirective: (sid, did, rev) => send('DELETE', `${session(sid)}/directives/${enc(did)}${rev === undefined ? '' : `?rev=${enc(rev)}`}`),
    release: (sid, did, rev) => send('POST', `${session(sid)}/directives/${enc(did)}/release`, rev === undefined ? {} : { rev }),
    copied: (sid, did, rev) => send('POST', `${session(sid)}/directives/${enc(did)}/copied`, rev === undefined ? {} : { rev }),
    memo: (scope, text) => send('POST', memoBase(scope), { text }),
    editMemo: (scope, mid, { text, rev } = {}) => send('PATCH', `${memoBase(scope)}/${enc(mid)}`, { ...(text === undefined ? {} : { text }), ...(rev === undefined ? {} : { rev }) }),
    dropMemo: (scope, mid, rev) => send('DELETE', `${memoBase(scope)}/${enc(mid)}${rev === undefined ? '' : `?rev=${enc(rev)}`}`),
    pin: (sid, text) => send('PUT', `${session(sid)}/northstar`, { text }),
    confirmPin: (sid) => send('POST', `${session(sid)}/northstar/confirm`, {}),
    seen: (sid) => send('POST', `${session(sid)}/seen`, {}),
    // Stopping a turn (D85, design-truth §4.5): {stop}, or a refusal with its code.
    stop: (sid) => send('POST', `${session(sid)}/stop`, {}),
    unstop: (sid, id) => send('DELETE', `${session(sid)}/stop/${enc(id)}`),
    presence: () => send('POST', '/api/presence', {}),
    ackPolicy: () => send('POST', '/api/policy/ack', {}),
    // launcher: the link goes to a browser launcher's argv, where it may be read: its ticket lives LAUNCHER_TICKET_MS (D32).
    ticket: (kind, { label, next, launcher = false } = {}) => send('POST', '/api/tickets', { kind, ...(label ? { label } : {}), ...(next ? { next } : {}), ...(launcher ? { launcher: true } : {}) }),
    // The run a preview showed, by its sha: what the preview says is what runs (routes/assist.js). Answers { runId }.
    assist: (sid, sha) => send('POST', `${session(sid)}/assist`, { sha }),
    // A direction for an account or a project in it (the north star editor's Tab, D34): { partition, scope, project?, text,
    // rev }, rev the revision the editor was made from (0 where there was none). Answers the direction as saved.
    direction: (body) => send('PUT', '/api/autopilot/direction', body),
  };
}

/**
 * The directions over the door: every account's, with its projects and the sessions in each (GET
 * /api/autopilot/directions); null while the autopilot is off (403 pilot_off) or the tower has none of its routes.
 */
function directionsOver(d) {
  return { directions: () => d.read('/api/autopilot/directions', { missing: [403, 404] }) };
}

/**
 * The assisting session's reads over the door: a preview (a spend-scoped read: building it reads and masks the session) and
 * the answers kept for a session. A refusal is a PortError with the tower's code and the numbers it gave (`extra`).
 */
function assistOver(d) {
  return {
    assistPreview: (sid, { kind = 'brief', ask = '', lang = 'ko', memos = false } = {}) => d.read(
      `${session(sid)}/assist/preview?kind=${enc(kind)}&lang=${enc(lang)}${ask ? `&ask=${enc(ask)}` : ''}${memos ? '&memos=1' : ''}`, { missing: [] }),
    async assistList(sid) { return (await d.read(`${session(sid)}/assist`)) ?? []; },
  };
}

/**
 * The part of a port that holds a credential: the requests, the refusals, what takes the act away, and the stream.
 * @param {{base:string, headers:()=>object, stream?:boolean, only?:string[]|null, tickets?:boolean, ev:ReturnType<typeof events>,
 *   whyOf?:(kind:'down'|401)=>string}} o
 *   only: the stream's events this port passes on (null: all) · whyOf: why the act is gone when nothing answered ('down') or
 *   the tower answered 401
 */
function door({ base, headers, stream = true, only = null, tickets = false, ev, whyOf = (kind) => (kind === 401 ? 'revoked' : 'unreachable') }) {
  const can = { act: true, why: null, brief: false, tickets };
  let closed = false;
  let sse = null;
  let retry = null;

  const gone = (why, message = '') => {
    if (!can.act && can.why === why) return;
    can.act = false; can.why = why;
    ev.emit('gone', { why, message });
  };
  /** Nothing answered: the act is gone until the same tower answers again (probe()), or for good when another runs. */
  const down = (err) => {
    const message = err?.message ?? String(err);
    const why = whyOf('down');
    gone(why, message);
    return new PortError(0, why, message, { why });
  };
  /** The tower answered 401: revoked, unless the tower is another one now. */
  const refused = (message) => {
    const why = whyOf(401);
    gone(why, message);
    return new PortError(401, null, message, { why });
  };
  /** A request that acts or reads; a refusal is thrown as a PortError. */
  async function send(method, path, body) {
    if (!can.act) throw new PortError(0, can.why, `this cockpit cannot act: ${can.why}`, { why: can.why });
    let res;
    try { res = await call(base, method, path, { headers: headers(), body }); } catch (err) { throw down(err); }
    if (res.status === 401) throw refused(res.body?.error ?? 'not authenticated');
    if (res.status >= 400 || (res.body && res.body.ok === false)) {
      const { error, code, ...extra } = res.body ?? {};
      throw new PortError(res.status, typeof code === 'string' ? code : null, typeof error === 'string' ? error : `the tower answered ${res.status}`, { extra });
    }
    return res.body;
  }
  /** A read: like send(), but a read needs no act and answers null for what is not there. */
  async function read(path, { missing = [404] } = {}) {
    let res;
    try { res = await call(base, 'GET', path, { headers: headers() }); } catch (err) { throw down(err); }
    if (res.status === 401) throw refused('not authenticated');
    if (missing.includes(res.status)) return null;
    if (res.status >= 400) throw new PortError(res.status, res.body?.code ?? null, res.body?.error ?? `the tower answered ${res.status}`, { extra: res.body ?? {} });
    return res.body;
  }

  /** /api/stream, read as server-sent events; it comes back after a pause while the port is open and may act. */
  function listen() {
    if (!stream || closed || sse || !can.act) return;
    const url = new URL('/api/stream', base);
    const req = http.request({ agent: direct, host: url.hostname.replace(/^\[|\]$/g, ''), port: url.port, method: 'GET', path: url.pathname, headers: { accept: 'text/event-stream', ...headers() } }, (res) => {
      if (res.statusCode === 401) { res.resume(); sse = null; gone(whyOf(401), 'not authenticated'); return; }
      if (res.statusCode !== 200) { res.resume(); sse = null; again(); return; }
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        if (buf.length > 1024 * 1024) buf = buf.slice(-64 * 1024);
        let at;
        while ((at = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, at);
          buf = buf.slice(at + 2);
          let event = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          let value = null;
          try { value = data ? JSON.parse(data) : null; } catch { value = null; }
          if (only && !only.includes(event)) continue;
          if (event === 'change') ev.emit('change', Array.isArray(value?.ids) ? value.ids : []);
          else if (event === 'approval' || event === 'alarm' || event === 'assist') ev.emit(event, value);
        }
      });
      res.on('end', () => { sse = null; again(); });
      res.on('error', () => { sse = null; again(); });
    });
    req.on('error', () => { sse = null; again(); });
    req.end();
    sse = req;
  }
  function again() {
    if (closed || retry || !can.act) return;
    retry = setTimeout(() => { retry = null; listen(); }, 2000);
    retry.unref?.();
  }
  listen();

  function restore() { can.act = true; can.why = null; sse?.destroy(); sse = null; listen(); }
  /**
   * Asks a tower that did not answer again. Resolves true once the act is back: the same tower answered with this
   * credential. A 401, or another tower running now, makes the loss final (why becomes revoked or restarted).
   */
  async function probe() {
    if (closed) return false;
    if (can.act) return true;
    if (can.why !== 'unreachable') return false;
    let res;
    try { res = await call(base, 'GET', '/api/health', { headers: headers(), timeoutMs: PROBE_MS }); } catch (err) {
      const why = whyOf('down');
      if (why !== can.why) gone(why, err?.message ?? String(err));
      return false;
    }
    if (closed || can.why !== 'unreachable') return can.act;
    if (res.status === 401) { gone(whyOf(401), 'not authenticated'); return false; }
    if (res.status !== 200) return false;
    restore();
    return true;
  }

  /**
   * The tower's health. It also says whether this connection may call the assisting session: on (assist.enabled) and
   * reachable from here (assist.remote, for a connection that is not the tower's own machine) — can.brief.
   */
  async function health() {
    const h = await read('/api/health');
    can.brief = h?.assist?.enabled === true && h?.assist?.reachable === true;
    return h;
  }

  return {
    can, send, read, listen, restore, probe, health,
    close() { closed = true; clearTimeout(retry); sse?.destroy(); sse = null; },
  };
}

/**
 * A cockpit that hosts the tower in this process.
 * @param {{tower:object, label?:string, stream?:boolean}} o tower: what runTower() returned
 */
export function hostPort({ tower, label = 'console', stream = false }) {
  const ev = events();
  let credential = tower.auth.mintConsole(label).credential;
  const base = `http://127.0.0.1:${tower.port}`;
  // The index and the authority are in this process; a new approval request, and an assisting-session run starting or
  // ending, are told only on the tower's stream.
  const d = door({ base, headers: () => ({ 'x-centaur-client': credential }), stream, only: ['approval', 'assist'], tickets: true, ev });
  const offs = [];
  const onChange = (ids) => ev.emit('change', Array.isArray(ids) ? ids : []);
  tower.index.on('change', onChange);
  offs.push(() => tower.index.off('change', onChange));
  offs.push(tower.auth.on('alarm', (a) => ev.emit('alarm', a)));
  return {
    mode: 'host',
    get can() { return d.can; },
    base,
    async rows() {
      const o = tower.index.overview();
      return { sessions: o.sessions, approvals: o.approvals ?? [], generatedAt: o.generatedAt, account: o.account ?? null, accounts: o.accounts ?? null, fleetSince: o.fleetSince ?? null };
    },
    detail: (id) => tower.index.detail(id),
    async approval(aid) { const a = tower.desk.getApproval(aid); return a && a.decision === null ? a : null; },
    raw: (id, range) => tower.index.raw(id, range),
    async memos(scope) { return tower.desk.memos(scope); },
    ...assistOver(d),
    ...directionsOver(d),
    health: () => d.health(),
    probe: () => d.probe(),
    on: ev.on,
    act: actsOver(d.send),
    /** A new console credential, after a rotation or a revocation took the last one. */
    reattach() { credential = tower.auth.mintConsole(label).credential; d.restore(); },
    close() { d.close(); for (const off of offs.splice(0)) off(); },
  };
}

/**
 * A cockpit attached to a tower by a claimed ticket.
 * @param {{base:string, credential?:string, token?:string, kind?:string, label?:string, stream?:boolean,
 *   tower?:{pid:number, port:number}|null, find?:()=>({pid:number, port:number}|null)}} o
 *   kind 'page' (a page ticket claimed: the run token) or 'terminal' (a credential) · tower: the tower the ticket was
 *   claimed at · find: the tower alive for the state directory now (attach.js findTower) — another one means it restarted
 */
export function attachPort({ base, credential, token, kind = 'terminal', label = '', stream = true, tower = null, find = () => null }) {
  const ev = events();
  let secret = { kind, credential, token };
  const headers = () => (secret.kind === 'page' ? { 'x-centaur-token': secret.token } : { 'x-centaur-client': secret.credential });
  const whyOf = (what) => {
    let now = null;
    try { now = find(); } catch { now = null; }
    if (tower && now && (now.pid !== tower.pid || now.port !== tower.port)) return 'restarted';
    return what === 401 ? 'revoked' : 'unreachable';
  };
  const d = door({ base, headers, stream, tickets: kind === 'page', ev, whyOf });
  return {
    mode: 'attach',
    get can() { return d.can; },
    base,
    label,
    async rows() {
      const o = await d.read('/api/overview', { missing: [] });
      return { sessions: o?.sessions ?? [], approvals: o?.approvals ?? [], generatedAt: o?.generatedAt ?? null, account: o?.account ?? null, accounts: o?.accounts ?? null, fleetSince: o?.fleetSince ?? null };
    },
    detail: (id) => d.read(session(id)),
    async approval(aid) { const a = await d.read(`/api/approvals/${enc(aid)}`); return a && (a.decision === null || a.decision === undefined) ? a : null; },
    raw: (id, { from = 0, to = from, full = false, agentId = null } = {}) => d.read(`${session(id)}/raw?from=${from}&to=${to}${full ? '&full=1' : ''}${agentId ? `&agent=${enc(agentId)}` : ''}`),
    async memos(scope) { return (await d.read(memoBase(scope))) ?? []; },
    ...assistOver(d),
    ...directionsOver(d),
    health: () => d.health(),
    probe: () => d.probe(),
    on: ev.on,
    act: actsOver(d.send),
    /** A credential claimed again at the same tower (A): the act comes back, and the stream with it. */
    reattach(claimed) {
      secret = { kind: claimed.kind ?? 'terminal', credential: claimed.credential, token: claimed.token };
      d.can.tickets = secret.kind === 'page';
      d.restore();
    },
    close() { d.close(); },
  };
}

/**
 * Whether hooks find the tower a glance is of, as that tower's health says it (state.found): the glance is its word, for a
 * reader with no other way to ask. Only a fresh one is believed; a stale one, none, or one no tower wrote says nothing.
 * For what is said only (D44): the file can be planted.
 * @param {ReturnType<typeof readGlance>} glance @returns {{found:boolean}|undefined}
 */
export function foundIn(glance) {
  const tower = glance && !glance.stale ? glance.file.tower : null;
  return tower && typeof tower === 'object' && !Array.isArray(tower) ? { found: tower.found !== false } : undefined;
}

/**
 * A cockpit with no credential: what `centaur watch` reads, and nothing it could act with.
 * @param {{index:object, desk:object, state:object, home:string, now?:()=>number, isAlive?:(pid:number)=>boolean, why?:'read_only'|'unattached'}} o
 *   why: 'unattached' when a tower runs and no ticket was given (A attaches), 'read_only' when none was asked for (--frame)
 */
export function readOnlyPort({ index, desk, state, home, now = Date.now, isAlive, why = 'read_only' }) {
  const ev = events();
  const can = Object.freeze({ act: false, why, brief: false, tickets: false });
  const refuse = () => Promise.reject(new PortError(403, why, 'a read-only cockpit acts on nothing', { why }));
  const act = Object.fromEntries(['decide', 'directive', 'editDirective', 'cancelDirective', 'release', 'copied', 'memo', 'editMemo', 'dropMemo',
    'pin', 'confirmPin', 'seen', 'stop', 'unstop', 'presence', 'ackPolicy', 'ticket', 'assist', 'direction'].map((name) => [name, refuse]));
  let ticks = 0;
  const glanceNow = () => readGlance(home, { now: now(), ...(isAlive ? { isAlive } : {}) });
  /**
   * A stop lives only in the tower's memory (D85), and this desk is read-only: the tower's glance carries each session's
   * stop as the detail gives it, held here to the glance writer's rule (glanceStopOf: the file can be planted), as
   * `centaur watch` reads it. A session the glance names none for has the desk's, which is none.
   */
  const glanceStops = (glance) => {
    const stops = new Map();
    for (const s of glance?.file?.sessions ?? []) { const stop = glanceStopOf(s?.stop); if (stop) stops.set(String(s.id ?? ''), stop); }
    return stops;
  };
  /** The row's stop and stopNote from such a stop, as the index derives them from its desk's (row(): D85, D46). */
  const withStop = (row, stop) => {
    if (!stop || row.stop != null || row.stopNote != null) return row;
    const live = stop.status === 'armed' || stop.status === 'applied';
    const note = !live ? null : stop.unreached ? 'unreached' : stop.status === 'armed' && stop.agentHits > 0 ? 'agent' : null;
    return { ...row, stop: live ? stop.status : null, stopNote: note };
  };
  return {
    mode: 'read-only',
    can,
    async rows() {
      const o = index.overview();
      // A waiting request lives only in the tower (D30); the glance says which session waits, by which rule, until when, and
      // what its allow does as its hook filed it (`grants`: true or false, null when the request does not say) — and the
      // kind of a request answered from the tower, a known word only (glanceKind: the file can be planted), so row A says a
      // question or a plan is answered on the page, as the attached cockpit says it from the desk's heads (K9, D46).
      const glance = glanceNow();
      const approvals = [];
      for (const s of glance?.file?.sessions ?? []) {
        for (const a of Array.isArray(s?.approvals) ? s.approvals : []) {
          approvals.push({ id: null, sessionId: String(s.id ?? ''), rule: String(a?.rule ?? ''), requestedAt: Number.isFinite(a?.since) ? a.since : null, deadline: Number.isFinite(a?.deadline) ? a.deadline : null,
            grants: a?.grants === true || a?.grants === false ? a.grants : null, ...(glanceKind(a) ? { kind: glanceKind(a) } : {}), glance: true });
        }
      }
      const stops = glanceStops(glance);
      const sessions = stops.size ? o.sessions.map((r) => withStop(r, stops.get(r.id))) : o.sessions;
      return { sessions, approvals, generatedAt: o.generatedAt, account: o.account ?? null, accounts: o.accounts ?? null, fleetSince: o.fleetSince ?? null };
    },
    async detail(id) {
      const d = await index.detail(id);
      if (!d || d.stop) return d;
      const stop = glanceStops(glanceNow()).get(id);
      return stop ? { ...d, stop } : d;
    },
    async approval() { return null; },
    raw: (id, range) => index.raw(id, range),
    async memos(scope) { return desk.memos(scope) ?? []; },
    // No credential, no assisting session: a preview is a spend the door decides.
    assistPreview: refuse,
    async assistList() { return []; },
    // The directions are the tower's desk's alone (D112): a reader has none.
    async directions() { return null; },
    async probe() { return false; },
    async health() {
      const config = state.config();
      return { you: null, watchers: [], gate: config.gate, state: foundIn(glanceNow()), policy: { problems: state.configProblems() }, console: { presenceMinutes: config.console?.presenceMinutes ?? 2 } };
    },
    /**
     * One tick of a reader: the transcripts that changed, and the desk's journals a tower beside it rewrote (amendment 14).
     * @returns {Promise<string[]>} the sessions to look at again
     */
    async tick(ids = []) {
      ticks += 1;
      const changed = await index.scan({ hotOnly: ticks % 10 !== 0 });
      const desked = desk.reread(ids);
      const all = [...new Set([...changed, ...desked])];
      if (all.length) ev.emit('change', all);
      return all;
    },
    on: ev.on,
    act,
    close() {},
  };
}
