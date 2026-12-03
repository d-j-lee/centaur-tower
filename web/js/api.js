// Data layer. In server mode it talks to the tower API; in snapshot mode it reads the data that
// was embedded into the page, so the same UI works as a single offline HTML file.
import { store } from './lib.js';

const SNAP = window.__CENTAUR_SNAPSHOT__ || null;

export const isSnapshot = !!SNAP;
export const snapshotMeta = SNAP ? SNAP.meta : null;

export class ApiError extends Error {
  /** @param {{code?:string, limit?:number}} [said] what else the tower's answer carried: a code for the refusal, and the limit it is about */
  constructor(status, message, said) {
    super(message);
    this.status = status;
    this.code = typeof said?.code === 'string' ? said.code : null;
    this.limit = typeof said?.limit === 'number' ? said.limit : null;
  }
}

const authHeaders = () => { const token = store('centaur.token'); return token ? { 'x-centaur-token': token } : {}; };

/** The writes a human started that have neither been answered nor failed, each with what had the focus as it began. */
const writing = new Set();

/** The controls that started the writes still out: what had the focus as each began. */
export const writesOutFrom = () => [...writing].map((w) => w.from);

/**
 * @param {boolean} [byHuman] a write the human started: from now until it is answered or fails, it belongs to
 *   what has the focus now (taken before anything is awaited, in the task of the click or key that started it)
 * @throws {ApiError} status 0 when the tower gave no answer at all
 */
async function request(method, path, body, byHuman = false) {
  const write = byHuman ? { from: document.activeElement } : null;
  if (write) writing.add(write);
  try {
    const init = { method, headers: authHeaders() };
    if (method !== 'GET') { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body ?? {}); }
    let res;
    try { res = await fetch(path, init); } catch (e) { throw new ApiError(0, e.message); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error || res.statusText, data);
    return data;
  } finally {
    if (write) writing.delete(write);
  }
}
/**
 * A write the human started with a click or a key on a control that switches itself off while the write is out
 * (Send, Cancel, Save, Confirm, Allow, Deny): the focus falls from it, and the keys typed meanwhile were meant
 * for it. Seen and Acknowledge stay on, with the focus on them, so their writes are plain requests and leave
 * the keys to the page. (Never a write the page makes by itself, such as presence.)
 */
const byHand = (method, path, body) => request(method, path, body, true);

const snap = (value) => (value === undefined ? Promise.reject(new ApiError(404, 'not in snapshot')) : Promise.resolve(value));
const enc = encodeURIComponent;
/** The tower answers a search with a list of hits, or with { hits, truncated } when it can say that it stopped early. */
const searchResult = (r) => (Array.isArray(r) ? { hits: r, truncated: false } : { hits: Array.isArray(r?.hits) ? r.hits : [], truncated: r?.truncated === true });

export const api = {
  overview: () => (SNAP ? snap(SNAP.overview) : request('GET', 'api/overview')),
  health: () => (SNAP ? snap(SNAP.health) : request('GET', 'api/health')),
  timeline: (hours) => (SNAP ? snap(SNAP.timeline) : request('GET', `api/timeline?hours=${hours}`)),
  archive: () => (SNAP ? snap([]) : request('GET', 'api/archive')),
  session: (id) => (SNAP ? snap(SNAP.sessions[id]) : request('GET', `api/sessions/${enc(id)}`)),
  agent: (id, agentId) => (SNAP ? snap(SNAP.agents[`${id}/${agentId}`]) : request('GET', `api/sessions/${enc(id)}/agents/${enc(agentId)}`)),
  raw: (id, from, to, agentId) => (SNAP ? snap(undefined) : request('GET',`api/sessions/${enc(id)}/raw?from=${from}&to=${to}${agentId ? `&agent=${enc(agentId)}` : ''}`)),
  search: (q) => (SNAP ? snap([]) : request('GET', `api/search?q=${enc(q)}`)).then(searchResult),
  seen: (id) => request('POST', `api/sessions/${enc(id)}/seen`),
  directive: (id, text) => byHand('POST', `api/sessions/${enc(id)}/directives`, { text }),
  // A cancel names the revision the page showed (`?rev=`): the desk refuses one for words that changed since.
  cancelDirective: (id, directiveId, rev) => byHand('DELETE', `api/sessions/${enc(id)}/directives/${enc(directiveId)}${rev === undefined ? '' : `?rev=${enc(String(rev))}`}`),
  northStar: (id, text) => byHand('PUT', `api/sessions/${enc(id)}/northstar`, { text }),
  confirmNorthStar: (id) => byHand('POST', `api/sessions/${enc(id)}/northstar/confirm`),
  approvals: () => request('GET', 'api/approvals'),
  decide: (approvalId, decision, note) => byHand('POST', `api/approvals/${enc(approvalId)}`, { decision, note }),
  presence: () => request('POST', 'api/presence'),
  ackPolicy: () => request('POST', 'api/policy/ack'),
};

/**
 * Subscribes to server-sent events. Uses fetch rather than EventSource so the access token can
 * travel in a header; reconnects with a short back-off.
 * @param {(event:{type:string, ids?:string[]}) => void} onEvent
 * @param {(link:'live'|'down'|'locked') => void} onLink
 *   live: the stream is open · down: the tower does not answer, and is asked again ·
 *   locked: the tower answers but does not know this page's token. A restarted tower has a new
 *   one, so asking again cannot help and the stream stops.
 * @returns {() => void} unsubscribe
 */
export function subscribe(onEvent, onLink) {
  if (SNAP) return () => {};
  let stopped = false;
  let controller = null;
  const run = async () => {
    while (!stopped) {
      controller = new AbortController();
      try {
        const res = await fetch('api/stream', { headers: authHeaders(), signal: controller.signal });
        if (!res.ok || !res.body) throw new ApiError(res.status, 'stream refused');
        onLink('live');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let cut;
          while ((cut = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
            const type = /^event: (.+)$/m.exec(frame)?.[1];
            const data = /^data: (.+)$/m.exec(frame)?.[1];
            if (type === 'change' || type === 'approval') onEvent({ type, ...JSON.parse(data) });
            else if (type === 'tick') onEvent({ type: 'tick' });
          }
        }
      } catch (e) {
        if (stopped) return;
        if (e instanceof ApiError && e.status === 401) { onLink('locked'); return; }
      }
      onLink('down');
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
  };
  run();
  return () => { stopped = true; controller?.abort(); };
}
