// Data layer. In server mode it talks to the tower API; in snapshot mode it reads the data that
// was embedded into the page, so the same UI works as a single offline HTML file.
const SNAP = window.__CENTAUR_SNAPSHOT__ || null;

export const isSnapshot = !!SNAP;
export const snapshotMeta = SNAP ? SNAP.meta : null;

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function request(method, path, body) {
  const init = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') { init.headers['x-centaur'] = '1'; init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body ?? {}); }
  let res;
  try { res = await fetch(path, init); } catch (e) { throw new ApiError(0, e.message); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || res.statusText);
  return data;
}

const snap = (value) => (value === undefined ? Promise.reject(new ApiError(404, 'not in snapshot')) : Promise.resolve(value));
const enc = encodeURIComponent;

export const api = {
  overview: () => (SNAP ? snap(SNAP.overview) : request('GET', 'api/overview')),
  health: () => (SNAP ? snap(SNAP.health) : request('GET', 'api/health')),
  timeline: (hours) => (SNAP ? snap(SNAP.timeline) : request('GET', `api/timeline?hours=${hours}`)),
  session: (id) => (SNAP ? snap(SNAP.sessions[id]) : request('GET', `api/sessions/${enc(id)}`)),
  agent: (id, agentId) => (SNAP ? snap(SNAP.agents[`${id}/${agentId}`]) : request('GET', `api/sessions/${enc(id)}/agents/${enc(agentId)}`)),
  raw: (id, from, to, agentId) => (SNAP ? snap(undefined) : request('GET', `api/sessions/${enc(id)}/raw?from=${from}&to=${to}${agentId ? `&agent=${enc(agentId)}` : ''}`)),
  search: (q) => (SNAP ? snap([]) : request('GET', `api/search?q=${enc(q)}`)),
  seen: (id) => request('POST', `api/sessions/${enc(id)}/seen`),
  directive: (id, text) => request('POST', `api/sessions/${enc(id)}/directives`, { text }),
  cancelDirective: (id, directiveId) => request('DELETE', `api/sessions/${enc(id)}/directives/${enc(directiveId)}`),
  northStar: (id, text) => request('PUT', `api/sessions/${enc(id)}/northstar`, { text }),
  decide: (approvalId, decision, note) => request('POST', `api/approvals/${enc(approvalId)}`, { decision, note }),
};

/**
 * Subscribes to server-sent change events.
 * @param {(event:{type:string, ids?:string[]}) => void} onEvent
 * @param {(online:boolean) => void} onState
 * @returns {() => void} unsubscribe
 */
export function subscribe(onEvent, onState) {
  if (SNAP || typeof EventSource === 'undefined') return () => {};
  const es = new EventSource('api/stream');
  es.addEventListener('hello', () => onState(true));
  es.addEventListener('change', (e) => onEvent({ type: 'change', ids: JSON.parse(e.data).ids }));
  es.addEventListener('tick', () => onEvent({ type: 'tick' }));
  es.onerror = () => onState(false);
  return () => es.close();
}
