// Routing that does not depend on the address bar. The hash is kept in step when the host allows
// it (so links can be shared and Back works), but navigation itself is in-memory: some hosts that
// embed a snapshot do not deliver hash changes to the page.
const listeners = new Set();
let current = parse(location.hash);

export function parse(hash) {
  const parts = String(hash ?? '').replace(/^#\/?/, '').split('/').map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  if (parts[0] === 's' && parts[1]) return { view: 'session', id: parts[1], agentId: parts[2] === 'a' ? parts[3] : null, hash: `#/${parts.join('/')}` };
  if (parts[0] === 'touch') return { view: 'touch', hash: '#/touch' };
  if (parts[0] === 'timeline') return { view: 'timeline', hash: '#/timeline' };
  if (parts[0] === 'archive') return { view: 'archive', hash: '#/archive' };
  if (parts[0] === 'jobs') return { view: 'jobs', hash: '#/jobs' };
  if (parts[0] === 'search' && parts[1]) return { view: 'search', q: parts.slice(1).join('/'), hash: `#/${parts.join('/')}` };
  return { view: 'home', hash: '#/' };
}

export function currentRoute() { return current; }

/**
 * The in-app address of a session, or of one of its subagents. An id is a file name and may hold any character:
 * written escaped, it reads back as itself — "a%41b" stays "a%41b", and a tab is not dropped by the browser.
 */
export function sessionHash(id, agentId) {
  return `#/s/${encodeURIComponent(id)}${agentId ? `/a/${encodeURIComponent(agentId)}` : ''}`;
}

/** Goes to an in-app address such as "#/s/<id>" or "#/timeline". */
export function navigate(hash) {
  const next = parse(hash);
  if (next.hash === current.hash) return;
  current = next;
  try { if (location.hash !== hash) history.pushState(null, '', hash); } catch { /* the host does not allow it: stay in memory */ }
  for (const fn of listeners) fn(current);
}

/** @param {(route:object) => void} fn @returns {() => void} unsubscribe */
export function onRoute(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const fromAddress = () => {
  const next = parse(location.hash);
  if (next.hash !== current.hash) { current = next; for (const fn of listeners) fn(current); }
};
window.addEventListener('hashchange', fromAddress);
window.addEventListener('popstate', fromAddress);

// Every in-app link is an ordinary <a href="#/…">; clicks are routed here so they work without the hash.
document.addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest ? event.target.closest('a[href^="#/"]') : null;
  if (!link) return;
  event.preventDefault();
  navigate(link.getAttribute('href'));
});
