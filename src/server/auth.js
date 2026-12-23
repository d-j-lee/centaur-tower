// Who may act on the tower, held in this process's memory only (D32). Nothing here is written to disk, printed, put
// on a command line or in an environment variable; a restart forgets all of it.
//
//   run token    24 random bytes, made at start. The page holds it (in `localStorage`, D8's stated cost) and sends it
//                as `x-centaur-token`. It is never printed: links carry tickets.
//   ticket       24 random bytes, one use, ten minutes (thirty seconds for the browser launcher), at most 8 waiting.
//                Minted by the tower at start or by an actor that already holds authority (the page, the console).
//                `page` tickets are claimed for the run token, `terminal` tickets for a credential of their own.
//                A second claim of a used ticket is refused and raises an alarm: the link was opened twice. A spent
//                ticket (used, retired by the waiting cap, expired) is remembered by its hash for ten minutes, and
//                minting stops before that memory would have to forget one.
//   credential   24 random bytes for a terminal (claimed with a ticket) or for the console (minted in process by the
//                cockpit that hosts the tower), sent as `x-centaur-client`. Only its SHA-256 is kept; each one is
//                labelled, listed and revocable; at most 16.
//
// The clock and the randomness are passed in, so tests decide every expiry and every collision.
import crypto from 'node:crypto';

export const TICKET_MS = 10 * 60_000;
export const LAUNCHER_TICKET_MS = 30_000;
export const MAX_WAITING = 8;
export const MAX_CLIENTS = 16;
/**
 * Tickets remembered at once: those waiting and those spent within the last REMEMBER_MS. A spent one is never forgotten
 * early, so that a reuse is always told apart from a guess: at this many, minting answers 429 ticket_limit instead.
 */
export const MAX_TICKETS = 512;
/** How long a spent ticket (used, retired, expired) is remembered after it was spent: as long as a ticket can live. */
export const REMEMBER_MS = TICKET_MS;
export const MAX_ALARMS = 50;
/**
 * The alarms raised from outside the door (raise), and the fields each keeps (D92): another process wrote the tower's
 * record (`tower_file`, the heartbeat), a hook applied an answer this tower never gave (`foreign_answer`, the index), a
 * decision journal whose hash chain broke (`journal_chain`, the tower, D113: the account, the line it broke at and why —
 * `unreadable` when the file could not be read at all, which is line 0, with why it could not be (`cause`: `folder`,
 * `file` or `fault`); `outside` for lines found while the tower ran that it did not write — and the file moved aside the
 * break is in, if it is in one).
 */
const RAISED = {
  tower_file: { pid: 'int', port: 'int', host: 'text' },
  foreign_answer: { sessionId: 'text', kind: 'kind', outcome: 'word', id: 'text' },
  journal_chain: { partition: 'text', line: 'int', why: 'word', file: 'text', cause: 'word' },
};
const ANSWER_KIND = new Set(['question', 'plan', 'permission']);
/** Wrong claims: this many within the window, and claims of tickets nobody minted answer 429 for `blockMs`. */
export const THROTTLE = Object.freeze({ fails: 20, windowMs: 60_000, blockMs: 60_000 });
const SECRET_BYTES = 24;
const SECRET = /^[A-Za-z0-9_-]{32}$/;
const MAX_LABEL = 40;
const MAX_PEER = 120;

/** The actors that hold no credential of their own. A route lists the kinds that may call it. */
export const PAGE = Object.freeze({ kind: 'page', id: 'page', label: 'page' });
export const HOOK = Object.freeze({ kind: 'hook', id: 'hook', label: 'hook' });
export const ANONYMOUS = Object.freeze({ kind: 'anonymous', id: 'anonymous', label: 'anonymous' });
/** The kinds of actor that are a person: what a human route lists (D31, D111). */
export const HUMANS = Object.freeze(['page', 'console', 'terminal']);

/** A refusal with the status the door answers and a code the page words (CLAUDE.md rule 10). */
export class AuthError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

// Characters that would steer a terminal or reorder a line: C0, DEL, C1, zero-width and direction controls, line and
// paragraph separators, the byte-order mark. A label is shown in the page, the cockpit and the tower console.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
/** A label or a peer as text for a screen: no control or direction characters, one line, at most `max` characters. */
export function cleanLabel(value, max = MAX_LABEL) {
  if (typeof value !== 'string') return '';
  const line = value.replace(/[\t\n\v\f\r\u0085\u2028\u2029]/g, ' ').replace(UNSAFE, '').replace(/\s+/g, ' ').trim();
  return [...line].slice(0, max).join('').trim();
}

/**
 * An in-app address a link may open at, as the page writes it in its own address bar: "/s/<id escaped>", "/timeline".
 * Nothing that leaves the page: no scheme, no second slash in front, no character `encodeURIComponent` would escape.
 */
export const IN_APP = /^\/(?!\/)[A-Za-z0-9/_.~%!'()*-]{0,500}$/;
/** The link that opens the page with a ticket; `next` is the in-app address it lands on. */
export function pageLink(base, ticket, { next } = {}) {
  const at = typeof next === 'string' && IN_APP.test(next) ? `&next=${encodeURIComponent(next)}` : '';
  return `${base}/#ticket=${ticket}${at}`;
}

const sha = (text) => crypto.createHash('sha256').update(String(text)).digest();

/**
 * Whether a browser's Origin is this tower's own address: the exact Host the request carried, over http or over https
 * (a TLS proxy in front that keeps the Host serves the same name and port). Anything else is another site.
 */
export function ownOrigin(origin, host) {
  return typeof origin === 'string' && typeof host === 'string' && !!host && (origin === `http://${host}` || origin === `https://${host}`);
}

/**
 * @param {{clock?:()=>number, random?:(n:number)=>Buffer, token?:string, shown?:((alarm:object)=>boolean)|null}} [o]
 *   token: the run token to use (a tower built the old way, with a `token` argument); otherwise one is made
 *   shown: whether an alarm is reported now, asked of each at every alarms(): one it says no to is kept, and reported
 *     again once it says yes (a broken decision journal while the autopilot is off, src/cli/tower.js). One that throws
 *     is reported: no alarm is lost to the question
 */
export function createAuth({ clock = Date.now, random = (n) => crypto.randomBytes(n), token: given, shown = null } = {}) {
  // sha256(ticket) hex → { kind, label, by, at, until, used: null | { at, peer }, reused: alarm | null, how?, spentAt? }
  const waiting = new Map();        // claimable, oldest first: at most MAX_WAITING
  const spent = new Map();          // used, retired or expired, in the order spent: kept REMEMBER_MS after spentAt
  const clients = new Map();        // id → { id, kind, label, by, at, seen, hash, streams }
  const alarms = [];
  const listeners = { alarm: new Set(), revoke: new Set(), rotate: new Set() };
  let fails = [];
  let blockedUntil = -Infinity;
  let nth = 0;
  let token = null;
  let limitTold = false;

  /** A fresh secret that equals no live one. Randomness that keeps repeating itself is refused, not trusted. */
  const fresh = (bytes = SECRET_BYTES) => {
    for (let i = 0; i < 8; i += 1) {
      const value = Buffer.from(random(bytes)).toString('base64url');
      const key = sha(value).toString('hex');
      const clash = value === token || waiting.has(key) || spent.has(key) || [...clients.values()].some((c) => c.hash.toString('hex') === key) || [...clients.keys()].includes(value);
      if (!clash && value.length >= Math.ceil((bytes * 4) / 3)) return value;
    }
    throw new Error('the random source keeps repeating itself: no secret can be made');
  };
  token = typeof given === 'string' && given ? given : fresh();

  const emit = (event, value) => { for (const fn of [...listeners[event]]) { try { fn(value); } catch { /* a listener's failure is not the door's */ } } };
  const alarm = (entry) => {
    alarms.push(entry);
    if (alarms.length > MAX_ALARMS) alarms.splice(0, alarms.length - MAX_ALARMS);
    emit('alarm', { ...entry });
  };
  /** A ticket stops being claimable: it was used, retired by the waiting cap, or expired. Its hash is remembered. */
  const spend = (key, t, how, now) => { waiting.delete(key); t.how = how; t.spentAt = now; spent.set(key, t); };
  /**
   * Brings the tables up to `now`: waiting tickets past their time are spent as expired, and spent ones older than
   * REMEMBER_MS are forgotten (from the front: they are in the order spent, so the work is what is forgotten).
   */
  const sweep = (now) => {
    for (const [key, t] of waiting) if (t.until <= now) spend(key, t, 'expired', now);
    for (const [key, t] of spent) { if (t.spentAt + REMEMBER_MS > now) break; spent.delete(key); }
  };
  const waitingList = (now) => { sweep(now); return [...waiting.values()]; };
  const failed = (now) => {
    if (now < blockedUntil) return;
    fails = fails.filter((at) => now - at < THROTTLE.windowMs);
    fails.push(now);
    if (fails.length >= THROTTLE.fails) {
      blockedUntil = now + THROTTLE.blockMs;
      fails = [];
      alarm({ what: 'throttled', at: now, until: blockedUntil, fails: THROTTLE.fails });
    }
  };
  const full = () => clients.size >= MAX_CLIENTS;
  const fullError = () => new AuthError(429, `${MAX_CLIENTS} terminals are already connected — disconnect one first`, 'client_limit');
  const addClient = (kind, label, by, now) => {
    const credential = fresh();
    const id = fresh(6);
    nth += 1;
    clients.set(id, { id, kind, label: cleanLabel(label) || `${kind} ${nth}`, by: cleanLabel(by), at: now, seen: now, hash: sha(credential), streams: 0 });
    return { id, credential, label: clients.get(id).label };
  };

  const api = {
    /**
     * Who a request speaks for, from its headers: the page (the run token), a terminal or the console (a credential),
     * or nobody (null). Both secrets are compared as digests of one length, and every stored credential is compared.
     */
    who(headers = {}) {
      const tok = headers['x-centaur-token'];
      if (typeof tok === 'string' && tok && crypto.timingSafeEqual(sha(tok), sha(token))) return PAGE;
      const cred = headers['x-centaur-client'];
      if (typeof cred !== 'string' || !cred || cred.length > 256) return null;
      const digest = sha(cred);
      let found = null;
      for (const c of clients.values()) if (crypto.timingSafeEqual(digest, c.hash)) found = c;
      if (!found) return null;
      found.seen = clock();
      return { kind: found.kind, id: found.id, label: found.label };
    },

    /**
     * @param {'page'|'terminal'} kind
     * @param {{label?:string, ttlMs?:number, by?:string}} [o] label: what a terminal will be listed as; by: who minted it
     * @returns {{ticket:string, kind:string, label:string, expiresAt:number}}
     */
    mintTicket(kind, { label = '', ttlMs = TICKET_MS, by = '' } = {}) {
      if (kind !== 'page' && kind !== 'terminal') throw new AuthError(400, 'a ticket is for a page or a terminal', 'bad_kind');
      if (kind === 'terminal' && full()) throw fullError();
      const now = clock();
      sweep(now);
      // Forgetting a spent ticket early would let a reuse pass for a guess, with no alarm: minting stops instead, until
      // the oldest is ten minutes spent. Only a holder of the token or a console can mint this fast.
      if (waiting.size + spent.size >= MAX_TICKETS) {
        if (!limitTold) { limitTold = true; alarm({ what: 'ticket_limit', at: now, limit: MAX_TICKETS, by: cleanLabel(by) }); }
        throw new AuthError(429, `${MAX_TICKETS} tickets were made within ten minutes — wait a few minutes`, 'ticket_limit');
      }
      limitTold = false;
      // At most MAX_WAITING wait: the oldest gives way (and says so when claimed), so asking for a new link always works.
      for (const [key, t] of waiting) { if (waiting.size < MAX_WAITING) break; spend(key, t, 'evicted', now); }
      const ticket = fresh();
      const life = Math.min(TICKET_MS, Math.max(1000, Number(ttlMs) || TICKET_MS));
      waiting.set(sha(ticket).toString('hex'), { kind, label: cleanLabel(label), by: cleanLabel(by), at: now, until: now + life, used: null, reused: null });
      return { ticket, kind, label: cleanLabel(label), expiresAt: now + life };
    },

    /**
     * Turns a ticket into what it was minted for. Unknown → 401 ticket_unknown (429 throttled after 20 wrong claims in
     * a minute); expired → 410 ticket_expired; retired by the waiting cap → 410 ticket_evicted; used → 410 ticket_used
     * and an alarm naming both peers. A live ticket is honoured even while guessing is throttled: a guesser cannot jam
     * the human's own link.
     * @param {{peer?:string, origin?:string, host?:string}} [o] peer: who claims, as text (address · user agent)
     */
    claim(ticket, { peer = '', origin, host } = {}) {
      if (origin && host && !ownOrigin(origin, host)) throw new AuthError(403, 'cross-origin request refused', 'origin_refused');
      const now = clock();
      sweep(now);
      const who = cleanLabel(peer, MAX_PEER);
      const key = typeof ticket === 'string' && SECRET.test(ticket) ? sha(ticket).toString('hex') : null;
      const t = key ? waiting.get(key) ?? spent.get(key) : undefined;
      if (t?.used) {
        failed(now);
        if (t.reused) { t.reused.again = { at: now, peer: who }; t.reused.times += 1; emit('alarm', { ...t.reused }); }
        else {
          t.reused = { what: 'ticket_used', at: now, kind: t.kind, label: t.label, first: { ...t.used }, again: { at: now, peer: who }, times: 1 };
          alarm(t.reused);
        }
        throw new AuthError(410, 'this link was already used — get a new one from the tower', 'ticket_used');
      }
      if (t?.how === 'evicted') { failed(now); throw new AuthError(410, `${MAX_WAITING} newer links were asked for after this one, so it was retired — get a new one from the tower`, 'ticket_evicted'); }
      if (t?.how) { failed(now); throw new AuthError(410, 'this link has expired — get a new one from the tower', 'ticket_expired'); }
      if (!t) {
        const throttled = now < blockedUntil;
        failed(now);
        if (throttled) throw new AuthError(429, 'too many wrong tickets — wait a minute', 'throttled');
        throw new AuthError(401, 'this ticket is not one the tower gave out', 'ticket_unknown');
      }
      if (t.kind === 'terminal' && full()) throw fullError();
      t.used = { at: now, peer: who };
      spend(key, t, 'used', now);
      if (t.kind === 'page') return { kind: 'page', token };
      const made = addClient('terminal', t.label, t.by, now);
      return { kind: 'terminal', ...made };
    },

    /** The credential of the cockpit that hosts the tower: it acts over loopback HTTP like any other actor (D31). */
    mintConsole(label = 'console') {
      if (full()) throw fullError();
      return { kind: 'console', ...addClient('console', label, 'tower', clock()) };
    },

    /** The credentials, without them: who, since when, last seen, whether a stream is open. */
    clients: () => [...clients.values()].map((c) => ({ id: c.id, kind: c.kind, label: c.label, by: c.by, at: c.at, seen: c.seen, connected: c.streams > 0 })),
    /** The tickets still waiting, without them. */
    waitingTickets: () => waitingList(clock()).map((t) => ({ kind: t.kind, label: t.label, by: t.by, at: t.at, expiresAt: t.until })),
    waiting: () => waitingList(clock()).length,
    /** How many tickets are remembered (waiting, used, retired, expired): at most MAX_TICKETS. */
    size: () => { sweep(clock()); return waiting.size + spent.size; },

    /** A terminal may revoke only itself. @returns {{id, kind, label}} */
    revoke(id, actor) {
      if (actor?.kind === 'terminal' && actor.id !== id) throw new AuthError(403, 'a terminal can only disconnect itself', 'not_allowed');
      const c = clients.get(id);
      if (!c) throw new AuthError(404, 'no such terminal', 'client_unknown');
      clients.delete(id);
      const out = { id, kind: c.kind, label: c.label };
      emit('revoke', { ...out, by: actor?.label ?? '' });
      return out;
    },

    /** A new run token; every credential and every waiting ticket stops working. @returns the new token, for the caller only */
    rotate(actor) {
      const now = clock();
      token = fresh();
      clients.clear();
      for (const [key, t] of waiting) spend(key, t, 'expired', now);
      alarm({ what: 'rotated', at: now, by: actor?.label ?? '' });
      emit('rotate', { at: now });
      return token;
    },

    alarms: () => alarms.filter((a) => { try { return typeof shown !== 'function' || shown({ ...a }) !== false; } catch { return true; } }).map((a) => ({ ...a })),

    /**
     * An alarm the door did not see happen, raised by what did (D92): one of RAISED, with only its own fields, each a whole
     * number, a known word or a label as cleanLabel makes it — nothing a writer of tower.json or of telemetry could make
     * the page or the console print otherwise. Kept with the door's own, and heard the same way (`alarm`).
     * @param {{what:string}} entry @returns {object} the alarm as raised
     * @throws when `what` is not one the door raises
     */
    raise(entry = {}) {
      const fields = RAISED[entry?.what];
      if (!fields || !Object.hasOwn(RAISED, entry.what)) throw new Error(`the door raises no alarm "${String(entry?.what).slice(0, 40)}"`);
      const out = { what: entry.what, at: clock() };
      for (const [key, type] of Object.entries(fields)) {
        const v = entry[key];
        if (type === 'int') out[key] = Number.isInteger(v) ? v : null;
        else if (type === 'kind') out[key] = ANSWER_KIND.has(v) ? v : null;
        else if (type === 'word') out[key] = typeof v === 'string' && /^[a-z_]{1,20}$/.test(v) ? v : null;
        else out[key] = cleanLabel(v, 128) || null;
      }
      alarm(out);
      return { ...out };
    },

    /** Counts an open stream for a credential (`connected` in the list). @returns the function that ends it */
    stream(actor) {
      const c = clients.get(actor?.id);
      if (!c || c.kind !== actor.kind) return () => {};
      c.streams += 1;
      let open = true;
      return () => { if (open) { open = false; c.streams = Math.max(0, c.streams - 1); } };
    },

    /** @param {'alarm'|'revoke'|'rotate'} event @returns {() => void} off */
    on(event, fn) { listeners[event].add(fn); return () => listeners[event].delete(fn); },
  };
  // The run token is readable in this process, but it is not a field: printing or serialising the authority shows nothing.
  Object.defineProperty(api, 'token', { get: () => token, enumerable: false });
  return api;
}
