// One optional Weave link per running tower. All it can carry to Weave is a short-lived request to show a view
// of a project the person already picked there. Nothing here knows a session, a path, the desk or a page credential.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const OFFER_MS = 120_000;
const LIVE_MS = 6000;
const OPEN_MS = 3000;
const VIEWS = new Set(['attention', 'term', 'monitor', 'tasks', 'criteria', 'board', 'flight', 'validation']);
const ACTIVITIES = new Set(['term', 'monitor', 'tasks', 'criteria', 'board', 'flight', 'validation', 'director', 'review']);
const PHASES = new Set(['idle', 'started', 'checking', 'ready', 'busy', 'approval', 'failed', 'ending', 'held', 'unknown']);
// v1 takes only these signals and their lanes from Weave's src/core/worklist.js. It never takes their text.
const LANES = new Map([
  ...['approval', 'account', 'assignment', 'decision', 'proposal', 'criteria', 'director', 'human', 'wakeReview'].map((id) => [id, 'decide']),
  ...['failed', 'flightError', 'directorExpiry', 'directorMeter', 'directorLimit', 'quota', 'delegateFailure', 'validation', 'testError',
    'tool', 'reviewFailed', 'stale', 'blocked', 'comparison', 'testStale', 'criteriaStale', 'wakeHeld', 'wakeChanged'].map((id) => [id, 'check']),
  ...[null, 'wake', 'confirming'].map((id) => [id, 'watch']),
]);
const FIELDS = ['ref', 'rev', 'label', 'provider', 'phase', 'activity', 'signal', 'lane', 'until', 'changes', 'more',
  'tasks', 'workers', 'reserved', 'secondary'];
const exact = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
const uuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const count = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const label = (s) => typeof s === 'string' && s.length > 0 && s.length <= 64 && s === s.trim()
  && !/[\\/\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s);
const secret = () => randomBytes(32).toString('base64url');
const digest = (s) => createHash('sha256').update(s).digest();
const matches = (key, hash) => !!hash && typeof key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(key) && timingSafeEqual(digest(key), hash);
const validOpen = (b) => exact(b, ['ref', 'rev', 'view']) && uuid(b.ref) && uuid(b.rev) && VIEWS.has(b.view);
const validAck = (a) => exact(a, ['id', 'result']) && uuid(a.id) && ['requested', 'stale', 'busy'].includes(a.result);
const live = (p, now) => p.until === null || p.until > now;
const find = (projects, { ref, rev }, now) => projects.find((p) => p.ref === ref && p.rev === rev && live(p, now));

function project(p, now) {
  if (!exact(p, FIELDS) || !uuid(p.ref) || !uuid(p.rev) || !label(p.label) || !['claude', 'codex'].includes(p.provider)) return false;
  if (!ACTIVITIES.has(p.activity) || !PHASES.has(p.phase) || LANES.get(p.signal) !== p.lane || !count(p.changes, 9999) || !count(p.more, 99)) return false;
  if ((p.phase === 'approval') !== (p.signal === 'approval') || (p.signal === null && p.more !== 0)) return false;
  if (![p.tasks, p.workers, p.reserved].every(n => count(n, 9999))) return false;
  if (!Array.isArray(p.secondary) || p.secondary.length !== Math.min(p.more, 2)) return false;
  const order = ['decide', 'check', 'watch'];
  const signals = new Set([null, 'approval', p.signal]);
  let previous = order.indexOf(p.lane);
  for (const id of p.secondary) {
    const position = order.indexOf(LANES.get(id));
    if (signals.has(id) || position < previous) return false;
    signals.add(id);
    previous = position;
  }
  if (p.provider === 'codex' && p.signal === 'approval') return Number.isSafeInteger(p.until) && p.until > now && p.until <= 8640000000000000;
  return p.until === null;
}

// The first sync binds the selected list. A later sync may remove entries, never introduce or rename one. A change
// count can advance on the same revision. A new revision can also mean new underlying evidence we are not given.
function validSync(body, before, now) {
  if (!exact(body, ['projects']) && !(exact(body, ['projects', 'ack']) && validAck(body.ack))) return false;
  const list = body.projects;
  if (!Array.isArray(list) || list.length < 1 || list.length > 5) return false;
  const refs = new Set();
  for (const p of list) {
    if (!project(p, now) || refs.has(p.ref)) return false;
    refs.add(p.ref);
    if (!before.length) continue;
    const was = before.find((old) => old.ref === p.ref);
    if (!was || was.label !== p.label || was.provider !== p.provider) return false;
    if (was.rev === p.rev && FIELDS.some((k) => {
      if (k === 'secondary') return was.secondary.length !== p.secondary.length || was.secondary.some((id, i) => id !== p.secondary[i]);
      return k !== 'changes' && was[k] !== p[k];
    })) return false;
  }
  return true;
}

/** A link lives as long as its socket, its heartbeats and this run of the tower's authority. */
export function createWeave({ clock, HttpError }) {
  let offer = null;
  let link = null;
  let generation = 0;
  let timer = null;
  const clear = (responding = null) => {
    generation += 1;
    clearTimeout(timer);
    timer = null;
    offer = null;
    if (!link) return;
    const { socket, closed } = link;
    link = null;
    socket.off('close', closed);
    if (socket !== responding) socket.destroy();
  };
  const arm = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(clear, ms);
    timer.unref();
  };
  const settle = (result) => {
    link.last = { id: link.pending.id, result };
    link.pending = null;
    link.sent = false;
  };
  const sweep = (now, socket) => {
    if ((offer && (now < offer.at || now >= offer.at + OFFER_MS))
      || (link && (link.socket.destroyed || now < link.at || now >= link.at + LIVE_MS))) clear(socket);
    if (link?.pending && now >= link.pending.expires) settle(link.sent ? 'unknown' : 'stale');
  };
  const invalid = () => new HttpError(400, 'invalid Weave message', { code: 'weave_invalid' });
  const refused = () => new HttpError(401, 'Weave link refused', { code: 'weave_refused' });
  const stale = () => new HttpError(409, 'the Weave target changed', { code: 'weave_stale' });

  function sync(body, now) {
    if (!validSync(body, link.projects, now)) throw invalid();
    if (body.ack) {
      if (link.sent && link.pending?.id === body.ack.id) settle(body.ack.result);
      // An acknowledgement in flight as the deadline passed cannot turn an unknown outcome into a fresh request.
      else if (link.last?.result !== 'unknown' || link.last.id !== body.ack.id) throw invalid();
    }
    link.projects = body.projects;
    link.at = now;
    arm(LIVE_MS);
    if (link.pending && !link.sent) {
      if (!find(link.projects, link.pending, now)) settle('stale');
      else {
        link.sent = true;
        return { command: link.pending };
      }
    }
    return { command: null };
  }

  // Read the body between two checks. A live approval, a pairing offer or the page's token can expire meanwhile.
  // No await separates the second check from using the offer, delivering a command or accepting a reply.
  async function receive(op, { socket, port, key, allowed, read }) {
    const peer = op === 'pair' || op === 'sync' || op === 'leave';
    const check = (now) => {
      sweep(now, socket);
      if (!allowed() || socket.destroyed) throw new HttpError(403, 'Weave is unavailable', { code: 'weave_unavailable' });
      if (op === 'pair') { if (!matches(key, offer?.hash)) throw refused(); }
      else if (peer && (link?.socket !== socket || !matches(key, link.hash))) throw refused();
    };
    const started = clock();
    check(started);
    const before = generation;
    if (op === 'status') return {
      connected: !!link, projects: link ? link.projects.filter((p) => live(p, started)) : [],
      pending: link?.pending?.id ?? null, last: link?.last ?? null, at: link?.at ?? null,
      ...(offer ? { offerExpires: offer.at + OFFER_MS } : {}),
    };
    const body = await read();
    const now = clock();
    check(now);
    if (before !== generation || now < started || now >= started + OPEN_MS) throw peer ? refused() : stale();
    if (op !== 'sync' && op !== 'open' && !exact(body, [])) throw invalid();
    switch (op) {
      case 'offer': {
        if (link) throw new HttpError(409, 'a Weave link already exists', { code: 'weave_connected' });
        clear();
        // Pin the issuer before the first connection. Weave checks this fingerprint of the random
        // link token before sharing even the first project label, including after a restart on the port.
        const token = secret();
        const code = digest(token).toString('base64url');
        offer = { at: now, hash: digest(code), token };
        arm(OFFER_MS);
        return { code: `CT1.${port}.${code}`, expires: now + OFFER_MS };
      }
      case 'pair': {
        const { token } = offer;
        clear();
        const closed = () => { if (link?.socket === socket) clear(socket); };
        link = { socket, closed, hash: digest(token), at: now, projects: [], pending: null, sent: false, last: null };
        socket.once('close', closed);
        arm(LIVE_MS);
        return { version: 1, token };
      }
      case 'sync': return sync(body, now);
      case 'open': {
        if (!validOpen(body)) throw invalid();
        if (!link) throw new HttpError(409, 'Weave is disconnected', { code: 'weave_offline' });
        const p = find(link.projects, body, now);
        if (!p) throw stale();
        if (link.pending) throw new HttpError(409, 'one Weave request is still pending', { code: 'weave_pending' });
        const id = randomUUID();
        link.pending = { id, ref: p.ref, rev: p.rev, view: body.view, expires: Math.min(started + OPEN_MS, p.until ?? Infinity) };
        return { id };
      }
      case 'leave':
      case 'disconnect': clear(socket); return { ok: true };
      default: throw invalid();
    }
  }
  const owns = (socket) => link?.socket === socket;
  return { clear, receive, owns, drop: (socket) => { if (owns(socket)) clear(socket); } };
}
