// The tower's HTTP surface: a JSON API and SSE stream for the human's browser and terminals, a small set of
// endpoints for hooks, and the static UI.
//
// Trust boundaries:
//   /api/*   an actor (D31): the page (the run token in `x-centaur-token`), the console of a cockpit that hosts the
//            tower, or a terminal that claimed a ticket (a credential in `x-centaur-client`). Who it is comes from
//            src/server/auth.js, in this process's memory; nothing in the state directory names anybody. The page keeps
//            its token in the browser's origin-scoped storage (localStorage, in the browser profile) — never in a
//            cookie (cookies are shared across ports on a host). All of it is worthless once this run ends.
//            POST /api/claim turns a one-time ticket into a credential (D32). Weave's pair, sync and leave take
//            their own key alone, over one loopback socket. That key has no authority on any other route.
//   /hook/*  local hook processes. No token: they can only fetch what the Desk already decided to
//            hand out, or file a request for the human. They can never decide anything, they can
//            only speak for sessions the tower knows, and everything they can grow is capped.
//   static   public. The app shell contains no session data.
//
// Routes: every module in src/server/routes declares its routes (`routes()`: method, path, scope, the kinds of actor
// that may call it, whether it may run while the tower can be reached beyond loopback). They are loaded once, in
// file-name order, and two routes for one method and path stop the tower from starting. A request no route answers
// goes to the handlers below, which predate the registry; they get the same actor and refuse the pilot (D111). A route
// under /api/pilot has the scope pilot, the pilot actor alone and remote false, and no other route lists the pilot: the
// registry refuses either at start (D111).
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isSafeId, DEFAULT_CONFIG } from '../store/state.js';
import { shownMark } from '../store/unanswered.js';
import { ReadOnlyError } from '../store/desk.js';
import { createAuth, AuthError, ownOrigin, PAGE, HOOK, ANONYMOUS } from './auth.js';
import { hookKnowsStop } from './routes/desk.js';
import { createWeave } from './weave.js';
import { guardWeave, localWeave, weavePage } from './routes/weave.js';
import { WAKE_MIN_CLAUDE } from '../core/version.js';
import { pilotStatus } from '../core/pilot/status.js';

export const ROUTES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'routes');

const MAX_BODY = 64 * 1024;
const MAX_WAIT_MS = 30_000;
const RESCAN_MS = 2000;
/** The most sessions an overview of some sessions (`?ids=`) answers for; a longer list gets the whole overview. */
const OVERVIEW_IDS_MAX = 64;
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
/** How often the tower asks again whether Claude Code's link handler is registered on this computer (D89). */
const LAUNCH_LOOK_MS = 5 * 60_000;
/** What a link handler check may say (src/store/claudeSettings.js deepLinkHandler, I5); anything else is not known. */
const HANDLER_WORDS = new Set(['registered', 'missing', 'disabled', 'unknown']);

/**
 * Runs a program as a link handler check asks (I5): the file itself, no shell, with a time limit — its exit status, or a
 * rejection when it did not start or ran out of time.
 * @returns {Promise<{status:number}>}
 */
function runFile(cmd, args = [], { timeoutMs = 2_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, shell: false }, (err) => {
      if (!err) { resolve({ status: 0 }); return; }
      if (err.killed || typeof err.code !== 'number') { reject(err); return; }
      resolve({ status: err.code });
    });
  });
}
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
async function readJson(req, limit = MAX_BODY, strict = false) {
  let size = 0;
  let chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    // Past the limit the rest is read and dropped, so the sender gets its 413 on a connection it
    // can keep — but not without end: past eight times the limit the answer is given and the line is cut.
    if (size > limit * 8 || (strict && size > limit)) throw new HttpError(413, 'body too large', { close: true, code: 'body_too_large' });
    if (size > limit) chunks = []; else chunks.push(chunk);
  }
  if (size > limit) throw new HttpError(413, 'body too large', { code: 'body_too_large' });
  if (!size && !strict) return {};
  let body;
  try {
    const bytes = Buffer.concat(chunks);
    body = JSON.parse(strict ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : bytes.toString('utf8'));
  } catch { throw new HttpError(400, 'invalid JSON'); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'the body must be a JSON object');
  return body;
}

// ── the route registry ──────────────────────────────────────────────────────────────────────────
/**
 * @typedef {{name:string, method:string, path:string, scope:string, actors:string[], remote:boolean|string,
 *   run:(ctx:object, req:{params:Record<string,string>, query:URLSearchParams, headers:object, peer:{address:string}})=>Promise<{status?:number, body?:any, headers?:object}|undefined>}} Route
 *   scope: what the route does, for the reader and the checker: read, read-sensitive, act, decide, spend, admin, hook, pilot
 *   actors: the kinds of actor that may call it: page, console, terminal; hook for a /hook route; pilot for a route under
 *     /api/pilot, and only there; anonymous for a route that takes its own ticket or key (the claim, Weave)
 *   remote: true; false (403 loopback_only while the tower can be reached beyond loopback); or a policy key such as
 *     "workspace.remote", whose value true lets it run beyond loopback too
 */
const SCOPES = new Set(['read', 'read-sensitive', 'act', 'decide', 'spend', 'admin', 'hook', 'pilot']);
const KINDS = new Set(['page', 'console', 'terminal', 'hook', 'anonymous', 'pilot']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const POLICY_KEY = /^[A-Za-z]+\.[A-Za-z]+$/;

/** The routes of every module in `dir`, in file-name order. A module exports `routes()`, which returns a list. */
export async function loadRoutes(dir = ROUTES_DIR) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.endsWith('.js')).sort(); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const out = [];
  for (const name of names) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    if (typeof mod.routes !== 'function') throw new Error(`the route module ${name} does not export routes()`);
    const list = mod.routes();
    if (!Array.isArray(list)) throw new Error(`routes() of the route module ${name} is not a list`);
    out.push(...list);
  }
  return out;
}

/**
 * Checks every route and builds the table requests are matched against.
 * @param {Route[]} list
 * @throws when a route does not say what it is, or when two answer the same method and path
 */
export function registry(list) {
  const byKey = new Map();
  const names = new Set();
  const compiled = [];
  for (const r of list) {
    const fault = (why) => new Error(`route ${r?.name || '(no name)'} (${r?.method} ${r?.path}): ${why}`);
    if (typeof r?.name !== 'string' || !r.name) throw fault('it has no name');
    if (names.has(r.name)) throw fault(`two routes have the name ${r.name}`);
    if (!METHODS.has(r.method)) throw fault(`the method must be one of ${[...METHODS].join(', ')}`);
    if (typeof r.path !== 'string' || !/^\/(api|hook)\/[^?#\s]+$/.test(r.path)) throw fault('the path must start with /api/ or /hook/');
    const parts = r.path.split('/').filter(Boolean);
    if (parts.some((p) => p === ':')) throw fault('a parameter needs a name');
    if (!SCOPES.has(r.scope)) throw fault(`the scope must be one of ${[...SCOPES].join(', ')}`);
    if (!Array.isArray(r.actors) || !r.actors.length || r.actors.some((a) => !KINDS.has(a))) throw fault(`its actors must be kinds from ${[...KINDS].join(', ')}`);
    const isHook = parts[0] === 'hook';
    const hookOnly = r.actors.length === 1 && r.actors[0] === 'hook';
    if (isHook !== (r.scope === 'hook') || isHook !== hookOnly) throw fault('a /hook route has the scope hook and the hook actor alone, and no other route has either');
    const isPilot = parts[0] === 'api' && parts[1] === 'pilot';
    const pilotOnly = r.actors.length === 1 && r.actors[0] === 'pilot';
    if (isPilot !== (r.scope === 'pilot') || isPilot !== pilotOnly || (!isPilot && r.actors.includes('pilot')) || (isPilot && r.remote !== false)) throw fault('a route under /api/pilot has the scope pilot, the pilot actor alone and remote false; no other route has the scope or the actor');
    // A parameter there would answer /api/pilot/… at run time: the pilot's paths are its routes' alone.
    if (parts[0] === 'api' && parts[1]?.startsWith(':')) throw fault('an /api route names its second segment: a parameter there would answer /api/pilot paths');
    if (!(r.remote === true || r.remote === false || (typeof r.remote === 'string' && POLICY_KEY.test(r.remote)))) throw fault('remote must be true, false or a policy key such as "workspace.remote"');
    if (typeof r.run !== 'function') throw fault('it has no run function');
    // Who may call it is settled here: run() reads this list, so nothing can add to it once the tower has started.
    Object.freeze(r.actors);
    const key = `${r.method} /${parts.map((p) => (p.startsWith(':') ? ':' : p)).join('/')}`;
    if (byKey.has(key)) throw new Error(`two routes answer ${r.method} ${r.path}: ${byKey.get(key)} and ${r.name}`);
    byKey.set(key, r.name);
    names.add(r.name);
    compiled.push({ route: r, parts: parts.map((p) => (p.startsWith(':') ? { param: p.slice(1) } : { literal: p })), rank: parts.map((p) => (p.startsWith(':') ? '1' : '0')).join('') });
  }
  // Where two routes could both match a path, a literal segment wins over a parameter in the same place.
  compiled.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  return {
    routes: compiled.map((c) => c.route),
    /** @param {string[]} segs the decoded path segments, "api" or "hook" first @returns {{route:Route, params:Record<string,string>}|null} */
    match(method, segs) {
      for (const c of compiled) {
        if (c.route.method !== method || c.parts.length !== segs.length) continue;
        const params = {};
        const fits = c.parts.every((p, i) => {
          if (p.literal !== undefined) return p.literal === segs[i];
          params[p.param] = segs[i];
          return true;
        });
        if (fits) return { route: c.route, params };
      }
      return null;
    },
  };
}

/** An address only this machine reaches: 127/8 or ::1, also written as an IPv4-mapped IPv6 address. */
const isLoopbackIp = (address) => { const a = String(address ?? '').replace(/^::ffff:/i, ''); return a === '::1' || /^127\./.test(a); };
/** An alarm repeated (a used link opened again and again) is told the 1st, 2nd, 4th, 8th… time: noise cannot drown the page. */
const worthTelling = (times) => !times || (times & (times - 1)) === 0;

/**
 * @param {{index:import('../store/index.js').Index, state:import('../store/state.js').State, desk:import('../store/desk.js').Desk,
 *          webDir:string, auth?:ReturnType<typeof createAuth>|false, token?:string, noAuth?:boolean, allowHosts?:string[],
 *          clock?:()=>number, log?:(...parts:any[])=>void, routes?:Route[], routesDir?:string, demo?:boolean}} o
 *   auth: the authority (src/server/auth.js). Without one, an authority is made around `token` (a tower built the old way)
 *   noAuth: --no-auth: every /api request is the page (`auth: false` says the same, as it used to)
 *   allowHosts: names and addresses, besides loopback, that a request's Host may carry
 *   clock: the time used for the limits below (how often an unknown session is looked for), and by an authority made here
 *   log: where the tower's own news goes (a failed scan, an internal error, an alarm): the console unless the caller has a better place
 *   routes: routes added to those of `routesDir` (tests)
 *   deepLinkHandler: whether Claude Code's link handler is registered on this computer, as
 *     src/store/claudeSettings.js deepLinkHandler({ env, platform, exists, run }) says it (I5): asked when the tower starts
 *     and every five minutes, and health carries the last answer (launch.handler, D89). Without one it is not known. The
 *     tower passes the real one (src/cli/tower.js); a test passes its own (I4).
 *   pilot: { desk, journals, loop }: the autopilot's desk and journals (src/store/pilotdesk.js openPilot) and its watch,
 *     or null: its routes then answer as if the policy were off, and health says it is off. loop is src/pilot/loop.js's,
 *     made by the tower (src/cli/tower.js): no route imports src/pilot
 *   found: () => { found, foundError }: whether hooks find this tower by its tower.json, and why not, as the tower that
 *     writes it knows (src/cli/tower.js). Without one health does not say
 */
export function createTower({ index, state, desk, webDir, token, auth, noAuth = false, allowHosts = [], clock = Date.now, log = (...parts) => console.error(...parts), routes: extra = [], routesDir = ROUTES_DIR, deepLinkHandler = null, pilot = null, found = null, demo = false }) {
  const open = noAuth === true || auth === false;
  const door = auth && typeof auth === 'object' ? auth : createAuth({ clock, ...(typeof token === 'string' && token ? { token } : {}) });
  const streams = new Map();            // res → { actor, release }
  const hosts = new Set([...LOOPBACK, ...allowHosts.map(hostName)]);
  const weave = createWeave({ clock, HttpError });
  const guardLink = guardWeave(weave, HttpError);
  const weaveLocal = (req) => !demo && !open && loopbackOnly(req) && [...hosts].every((h) => LOOPBACK.includes(h)) && localWeave(req);
  const webRoot = path.resolve(webDir);
  let policyBaseline = state.configHash();
  let table = null;
  // Requests wait for the table. A tower whose routes cannot be built does not start: runTower awaits this before listening.
  const ready = loadRoutes(routesDir).then((loaded) => { table = registry([...loaded, ...extra]); });
  ready.catch(() => {});
  // Answering on with authentication off: the routes file no answer request then (anything that reaches /api could decide
  // its own), so the person starting the tower is told both at once (D91).
  try {
    const on = state.config().answer;
    if (open && (on?.questions === true || on?.plans === true || on?.permissions === true)) {
      log('[centaur] ! answering from the tower is on (answer.*) but authentication is off (--no-auth): no question, plan or permission check is sent to the tower until it runs with authentication — anything that reaches the port could answer them');
    }
  } catch { /* an unreadable policy has its own warning */ }

  const send = (res, status, body, headers = {}) => {
    const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
    res.end(payload);
  };

  const broadcast = (event, data) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams.keys()) res.write(frame);
  };
  const onChange = (ids) => broadcast('change', { ids });
  index.on('change', onChange);
  const beat = setInterval(() => broadcast('tick', { at: Date.now() }), 15_000);
  beat.unref?.();

  // Whether Claude Code's link handler is registered on the tower's computer (D89, design-truth §8.3): the handler check
  // runs a program on Windows (reg.exe, two seconds at most), so it is asked at the start and every five minutes, never per
  // request, and health says its last answer. The handler is this computer's: a page on another one is told so (`local`).
  let launchHandler = 'unknown';
  const lookForHandler = () => {
    if (typeof deepLinkHandler !== 'function') return;
    Promise.resolve()
      .then(() => deepLinkHandler({ env: process.env, platform: process.platform, exists: (p) => { try { return fs.existsSync(p); } catch { return false; } }, run: runFile }))
      .then((word) => { launchHandler = HANDLER_WORDS.has(word) ? word : 'unknown'; }, () => { launchHandler = 'unknown'; });
  };
  lookForHandler();
  const launchTimer = typeof deepLinkHandler === 'function' ? setInterval(lookForHandler, LAUNCH_LOOK_MS) : null;
  launchTimer?.unref?.();

  /** Ends the streams of whoever `drop` names: a revoked terminal, or everybody after a rotation. They come back with what they hold now. */
  const endStreams = (drop) => {
    for (const [res, s] of [...streams]) if (drop(s.actor)) { s.release(); streams.delete(res); res.end(); }
  };
  /**
   * Why a journal that could not be read could not be, as the console says it (the alarm's `cause`): its account folder,
   * which could not be listed; its current file, not one the tower can read or larger than any it writes; or a fault
   * inside the tower, which no file in the state directory explains. None where the alarm names none.
   */
  const unreadableCause = (a) => {
    const id = a.partition || '?';
    if (a.cause === 'folder') return ` (pilot/${id}/ in the state directory, the account's folder, could not be listed)`;
    if (a.cause === 'file') return ` (pilot/${id}/journal.jsonl in the state directory: not a file the tower can read, or larger than any it writes)`;
    if (a.cause === 'fault') return ' (an error inside the tower as it read the journal, not a file in the state directory)';
    return '';
  };
  /**
   * An alarm as the tower console says it. Peers and labels were cleaned by the authority; no secret is in an alarm.
   * A link opened twice is not always theft (two tabs, or the link again from the scrollback), and when it is, the one
   * that matters is the first: it holds what the link gave. The words say both, and accuse nobody.
   */
  const said = (a) => {
    if (a.what === 'ticket_used') {
      const holds = a.kind === 'terminal' ? 'holds a terminal credential (disconnect it from the page)' : 'holds the access token';
      return `! a ${a.kind} link was opened again (first: ${a.first?.peer || '?'}; now: ${a.again?.peer || '?'}${a.times > 1 ? `; ${a.times} times` : ''}) and refused. If you opened it twice yourself, nothing more is needed. If you opened it only once, someone else had the link, and whoever opened it first ${holds}: rotate the token from the page, or stop the tower`;
    }
    if (a.what === 'ticket_limit') return `! ${a.limit} tickets were made within ten minutes (the last asked for by ${a.by || '?'}): no more are made until the oldest is ten minutes old. If that was not you, someone holds the access token: rotate it from the page, or stop the tower`;
    if (a.what === 'throttled') return `! ${a.fails} wrong tickets within a minute: tickets nobody was given are refused for a minute`;
    if (a.what === 'rotated') return `! the access token was rotated (${a.by || '?'}): every terminal${a.by === 'page' ? ', and every browser but the one that rotated it,' : ' and every tab'} has to be let in again`;
    // D92: what the tower cannot prevent, it shows. Both name what was seen and accuse nobody.
    if (a.what === 'tower_file') return `! another process (pid ${a.pid ?? '?'}, port ${a.port ?? '?'}) wrote this tower's record (tower.json): hooks may be sent to a fake tower, and while answering from the tower is on, a fake tower's answers take effect. The tower wrote its own record back`;
    if (a.what === 'foreign_answer') return `! a hook applied an answer this tower never gave (${a.kind || '?'}, session ${a.sessionId || '?'}): another process of your user may have posed as the tower. Check that session's last decision in its terminal`;
    // D113: a journal that could not be read broke before its first line, so it is told by that, not by a line, and by
    // its cause. A journal changed outside the tower while it ran is told as such, and a break in a file moved aside names
    // the file; the current file is named where it is what could not be read, or changed outside the tower.
    if (a.what === 'journal_chain' && a.why === 'outside') return `! the decision journal of account ${a.partition || '?'} was changed outside the tower while it ran, from line ${a.line ?? '?'} on${a.file ? ` (${a.file}, a file moved aside)` : ` (pilot/${a.partition || '?'}/journal.jsonl in the state directory)`}: that account is at AP 0, and its chain vouches for no line from there${a.file ? '' : '. No line is written to it until the tower starts again'}`;
    if (a.what === 'journal_chain' && a.file) return `! the decision journal of account ${a.partition || '?'} breaks at line ${a.line ?? '?'} (${a.file}, a file moved aside${a.why === 'unreadable' ? ', which could not be read' : ''}): that account is at AP 0. Someone may have changed or removed a file moved aside while no tower ran`;
    if (a.what === 'journal_chain' && a.why === 'unreadable') return `! the decision journal of account ${a.partition || '?'} could not be read${unreadableCause(a)}: that account is at AP 0. No line is written to it until the tower starts again and can read it`;
    if (a.what === 'journal_chain') return `! the decision journal of account ${a.partition || '?'} breaks at line ${a.line ?? '?'}: that account is at AP 0. Someone may have rewritten it while no tower ran; the lines after it go on from its last line as written`;
    return `! ${a.what}`;
  };
  // What the index finds that the tower did not do — a hook's answer this tower never gave (D92) — is the door's alarm.
  const onIndexAlarm = (entry) => { try { door.raise?.(entry); } catch { /* not an alarm the door raises */ } };
  index.on('alarm', onIndexAlarm);
  const offs = [
    () => index.off('alarm', onIndexAlarm),
    door.on('alarm', (a) => { if (!worthTelling(a.times)) return; broadcast('alarm', a); log(`[centaur] ${said(a)}`); }),
    door.on('revoke', (r) => endStreams((actor) => actor.kind !== 'page' && actor.id === r.id)),
    door.on('rotate', () => endStreams(() => true)),
    door.on('rotate', () => weave.clear()),
  ];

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
        const found = await index.scan();                           // after any scan under way, and a full one
        if (found.length) broadcast('change', { ids: found });      // this scan saw them first; the periodic one will not report them again
      })().catch((err) => log('[centaur] scan failed:', err.message)).finally(() => { rescan = null; rescannedAt = clock(); });
    }
    await rescan;                                                   // those who asked while it ran share its answer
    return index.entries.has(id);
  }

  // ── /api: the human, through an actor the door attached ───────────────────────────────────────
  async function api(req, res, url, seg, actor) {
    if (actor.kind === 'pilot') throw new HttpError(403, 'the pilot may not do this', { code: 'not_allowed' });
    const method = req.method;
    const is = (m, ...shape) => method === m && seg.length === shape.length && shape.every((s, i) => s === '*' || s === seg[i]);
    const by = { by: actor.label };       // what a handler writes into a record it creates or settles: the door's word, never the body's

    if (is('GET', 'overview')) {
      // ?ids=a,b: the rows of those sessions (news of them), with the requests waiting and the counts. `only` names the
      // ids asked for, so the page can tell a row that is gone. More than OVERVIEW_IDS_MAX, or none: the whole overview.
      const all = index.overview();
      const ids = [...new Set(String(url.searchParams.get('ids') ?? '').split(',').filter(Boolean))];
      if (!ids.length || ids.length > OVERVIEW_IDS_MAX) return send(res, 200, all);
      const only = new Set(ids);
      return send(res, 200, { ...all, sessions: all.sessions.filter((s) => only.has(s.id)), only: ids });
    }
    if (is('GET', 'health')) {
      const config = state.config();
      const minutes = config.console?.presenceMinutes;
      return send(res, 200, {
        ...index.health(), auth: !open, clients: streams.size, watching: desk.watching(), policyChanged: state.configHash() !== policyBaseline, gate: config.gate,
        demo: !!demo, weave: { available: actor.kind === 'page' && weaveLocal(req) && weavePage(req) },
        policy: { problems: state.configProblems() },     // where the policy in force differs from what the file's author wrote
        // Whether the heartbeat and the journals can be written, and whether hooks find this tower (its `found`).
        state: { ...state.writeHealth(), ...(typeof found === 'function' ? found() : {}) },
        you: { kind: actor.kind, id: actor.id, label: actor.label },   // who the tower takes this caller for: an attached terminal reads it
        watchers: desk.watchers?.() ?? [],                // who watches, actor by actor, where the desk keeps that
        console: { presenceMinutes: Number.isInteger(minutes) && minutes >= 0 && minutes <= 60 ? minutes : 2 },
        // Whether turn-end directives go at all (onStop: the hook asks for them at a turn end) and how many go out per
        // human prompt (the release guard's chain): what the page's composer and connection sheet say before the human
        // leaves (D80).
        directives: { chain: config.directives?.chain, onStop: config.directives?.onStop },
        // Whether the assisting session is on, and whether this caller could reach its routes (assist.remote): what a
        // page or a cockpit says about it before anyone asks for a preview.
        assist: { enabled: config.assist?.enabled === true, reachable: remoteAllowed('assist.remote', req) },
        // Which kinds the tower takes for its answer, and how long a hook waits (D91): what the connection sheet and the
        // composer say. The tower's own reading, one for every reader (D46): with authentication off it files no request
        // whatever the policy says (no_auth, routes/answer.js), so every kind is off here too — the console says why.
        answer: { questions: !open && config.answer?.questions === true, plans: !open && config.answer?.plans === true, permissions: !open && config.answer?.permissions === true, timeoutSec: config.answer?.timeoutSec ?? DEFAULT_CONFIG.answer.timeoutSec },
        // The north star in effect (D105): after a compaction, on resume, every N prompts — a goal pinned here only.
        northStar: { everyPrompts: config.northStar?.everyPrompts ?? 0, onCompact: config.northStar?.onCompact === true, onResume: config.northStar?.onResume === true },
        // Whether the hooks skip this tower because one of them waited out a request to it (src/store/unanswered.js): the mark
        // that names this tower — this process, this port — within the hour, as {at, cause}, else null. Display only: anything
        // local can write the mark (D16), and all it can do is what an unreachable tower does.
        hooks: { unanswered: shownMark(state, { pid: process.pid, port: server.address()?.port }) },
        // Waking a resting session (D93, I4): whether the policy allows it, its window and its limit, how many waiters wait
        // now, and the Claude Code it needs. Each session's own reading is its row's `wake`.
        wake: { enabled: config.wake?.enabled === true, windowMinutes: config.wake?.windowMinutes ?? 60, maxSessions: config.wake?.maxSessions ?? 8, waiting: desk.wakeWaiting?.() ?? 0, minClaude: WAKE_MIN_CLAUDE },
        // Opening a terminal by Claude Code's link (D89, I4): whether this request can only have come from this computer
        // (a link opens on the computer of the browser that follows it), the tower's platform, the link handler there,
        // and whether the policy turned it off (terminal.launch "off").
        launch: { local: loopbackOnly(req), platform: os.platform(), handler: launchHandler, off: config.terminal?.launch === 'off' },
        // The autopilot (D112, D46): the one status every surface says, the desk's alone; off, it says off and nothing more.
        // It stands by the policy read above: a request reads the policy once.
        pilot: pilot ? pilot.desk.status({ journals: pilot.journals, now: clock(), policy: config }) : pilotStatus({ enabled: false, now: clock() }),
      });
    }
    if (is('GET', 'archive')) return send(res, 200, index.archive());
    if (is('GET', 'timeline')) {
      const hours = Math.min(168, Math.max(1, Number(url.searchParams.get('hours') ?? 6) || 6));
      return send(res, 200, { ...index.timeline(index.now() - hours * 3_600_000), hours });
    }
    if (is('GET', 'search')) return send(res, 200, index.searchPage(url.searchParams.get('q')));     // { hits, truncated }: a list cannot say that it stopped early
    if (is('GET', 'stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`event: hello\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);
      // Whose stream it is: a revoked terminal's ends with it, and a rotation ends them all.
      const entry = { actor, release: door.stream(actor) };
      streams.set(res, entry);
      req.on('close', () => { entry.release(); streams.delete(res); });
      return undefined;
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
    if (is('POST', 'sessions', '*', 'seen')) {
      await readJson(req);
      // What the human has seen is kept in the session's own state, under its id as a file name.
      if (!isSafeId(id)) throw new HttpError(400, 'this session id cannot be marked seen', { code: 'unsafe_id' });
      index.markSeen(id, by);
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, 'not found');
  }

  // ── /hook: local hook processes ───────────────────────────────────────────────────────────────
  async function hook(req, res, url, seg) {
    const is = (m, ...shape) => req.method === m && seg.length === shape.length && shape.every((s, i) => s === '*' || s === seg[i]);
    if (is('GET', 'approval', '*')) {
      const wait = Math.min(MAX_WAIT_MS, Math.max(0, Number(url.searchParams.get('wait') ?? 0) || 0));
      const a = await desk.waitApproval(seg[1], wait);
      if (!a) throw new HttpError(404, 'unknown approval');
      // `stop`: a stop from the tower settled this request (a field of its own, never the note a human writes: C4) and is
      // still live. The hook that waited on it stops the turn there, and so takes the stop (D85). A stop that has ended
      // since leaves a plain denial; a hook that does not read `stop` (hookKnowsStop) hears the denial and takes nothing.
      const taken = a.stopped === true && hookKnowsStop(req.headers) && typeof desk.stopFor === 'function' ? desk.stopFor(a.sessionId, { via: 'approval', agentId: a.agentId }) : null;
      if (taken) broadcast('change', { ids: [a.sessionId] });
      // One shape for every kind (C5): the gate's answer as it was with its kind added (an older hook ignores it); an answer
      // request's with what the hook checks the decision against — the tool call and the input's hash it posted — and what
      // it builds the answer from: a question's picks, whether a permission's denial also stops the turn (D91).
      const kind = a.kind ?? 'gate';
      return send(res, 200, {
        id: a.id, decision: a.decision, note: a.note, kind, stop: !!taken,
        ...(kind === 'gate' ? {} : { toolUseId: a.toolUseId ?? null, inputHash: a.inputHash ?? null }),
        ...(kind === 'question' ? { picks: a.picks ?? null } : {}),
        ...(kind === 'permission' ? { interrupt: a.interrupt === true } : {}),
      });
    }
    if (is('POST', 'approval', '*', 'withdraw')) {
      const body = await readJson(req);
      const a = desk.withdrawApproval(seg[1], String(body.reason ?? '').slice(0, 80));
      if (a) broadcast('change', { ids: [a.sessionId] });
      return send(res, 200, { ok: !!a });
    }
    throw new HttpError(404, 'not found');
  }

  /**
   * Whether this request can only have come from this machine: the tower listens on loopback, knows no name besides
   * loopback's (a name given with --allow-host is a tunnel or a proxy, whose requests arrive through a local socket),
   * and the peer is local.
   */
  function loopbackOnly(req) {
    const bound = server.address();
    if (bound && typeof bound === 'object' && !isLoopbackIp(bound.address)) return false;
    for (const h of hosts) if (h !== 'localhost' && !isLoopbackIp(h.replace(/^\[|\]$/g, ''))) return false;
    return isLoopbackIp(req.socket.remoteAddress);
  }
  const remoteAllowed = (remote, req) => {
    if (remote === true || loopbackOnly(req)) return true;
    if (typeof remote !== 'string') return false;
    const [section, key] = remote.split('.');
    return state.config()[section]?.[key] === true;
  };

  /** Runs a registered route for the actor the door attached. */
  async function run({ route, params }, actor, req, res, url) {
    if (!route.actors.includes(actor.kind)) throw new HttpError(403, `${actor.kind === 'anonymous' ? 'a request without credentials' : `the ${actor.kind}`} may not do this (${route.name})`, { code: 'not_allowed' });
    if (!remoteAllowed(route.remote, req)) throw new HttpError(403, 'this works only while the tower can be reached from this machine alone', { code: 'loopback_only' });
    const ctx = {
      index, desk, state, auth: door, actor, loopback: loopbackOnly(req), now: () => clock(), policy: () => state.config(),
      // The autopilot's desk and journals, the tower's one set (null: its routes answer as if the policy were off).
      pilot,
      // --no-auth: anything that reaches /api acts as the page, so no request whose decision would grant anything is filed (D91).
      authOpen: open,
      readJson: (limit) => readJson(req, limit), changed, broadcast, requireSession, knownSession, isSafeId, HttpError, tooLong, log,
      // The person has seen the policy as it is now: health's policyChanged is measured from here on (routes/presence.js).
      ackPolicy: () => { policyBaseline = state.configHash(); },
    };
    if (route.name.startsWith('weave.')) ctx.weave = {
      link: weave, req, read: (limit) => readJson(req, limit, true),
      // A page token may rotate while the body is on its way. Check it again before committing.
      allowed: () => weaveLocal(req) && (actor.kind === 'anonymous' || door.who(req.headers)?.kind === 'page'),
    };
    const address = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '');
    const out = (await route.run(ctx, { params, query: url.searchParams, headers: req.headers, peer: { address } })) ?? {};
    return send(res, out.status ?? 200, out.body ?? {}, out.headers ?? {});
  }

  async function handle(req, res) {
    guardLink(req, res);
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
      await ready;
      const hit = table.match(req.method, seg);
      return hit ? run(hit, HOOK, req, res, url) : hook(req, res, url, seg.slice(1));
    }
    if (seg[0] === 'api') {
      await ready;
      const hit = table.match(req.method, seg);
      // Who asks is the door's to say, never the request's. Only a route that takes no credential runs for nobody.
      let actor = open ? PAGE : door.who(req.headers);
      if (!actor) {
        if (!hit?.route.actors.includes('anonymous')) throw new HttpError(401, 'not authenticated');
        actor = ANONYMOUS;
      }
      // A write must come from a page at the tower's own address: http://<Host>, or https://<Host> behind a TLS proxy that keeps the Host.
      if (req.method !== 'GET' && origin && !ownOrigin(origin, hostHeader)) throw new HttpError(403, 'cross-origin request refused', { code: 'origin_refused' });
      return hit ? run(hit, actor, req, res, url) : api(req, res, url, seg.slice(1), actor);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
    return serveStatic(res, url.pathname);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((thrown) => {
      // The client hung up before its whole request had come: nobody is left to answer, and the tower did nothing wrong.
      if (thrown?.code === 'ECONNRESET' && !req.complete) return;
      // A desk that only shows the journals takes nothing, and the door refuses with its own codes: refusals, not failures of the tower.
      const err = thrown instanceof ReadOnlyError ? new HttpError(403, thrown.message, { code: 'read_only' })
        : thrown instanceof AuthError ? new HttpError(thrown.status, thrown.message, { code: thrown.code })
          : thrown;
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) log('[centaur]', err);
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

  // Where this tower listens, for the desk: a hook's Answered line must name it to be one of this tower's answers (D92).
  server.on('listening', () => {
    const at = server.address();
    if (at && typeof at === 'object') desk.identify?.({ pid: process.pid, port: at.port, host: at.address });
  });

  return {
    server,
    /** Settles once the routes are loaded; rejects when they cannot be (two routes for one method and path, a broken module). */
    ready,
    broadcast,
    /** The authority this tower asks who a request speaks for. */
    auth: door,
    /** Adds a name or address a request's Host may carry — the address a `--host <name>` turned out to be, known only once listening. */
    allowHost: (name) => {
      const host = hostName(name);
      hosts.add(host);
      if (!LOOPBACK.includes(host)) weave.clear();
    },
    clients: () => streams.size,
    close: () => new Promise((resolve) => {
      clearInterval(beat);
      weave.clear();
      if (launchTimer) clearInterval(launchTimer);
      index.off('change', onChange);
      for (const off of offs) off();
      for (const [res, s] of streams) { s.release(); res.end(); }
      streams.clear();
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}
