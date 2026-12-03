// "연결": who holds a way into this tower — the pages and terminals let in, the links still waiting to be opened, and the
// alarms the door raised. A client can be disconnected from here. (The full sheet, with new links and rotation, comes
// with the connection panel.)
import { html, useEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, explain } from './format.js';
import { api } from './api.js';

/**
 * @param {{now:number, onClose:()=>void}} props
 */
export function ClientsSheet({ now, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const box = useRef(null);
  const load = () => api.clients().then((r) => { setData(r); setError(''); }, (e) => setError(explain(e)));
  useEffect(() => { load(); box.current?.focus(); }, []);
  const revoke = async (c) => { setError(''); try { await api.revoke(c.id); load(); } catch (e) { setError(explain(e)); } };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
  const clients = data?.clients ?? [];
  const tickets = data?.tickets ?? [];
  return html`<div class="sheet-backdrop" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section class="sheet modal clients" role="dialog" aria-modal="true" aria-label=${t('pg.clients.h')} tabindex="-1" ref=${box} onKeyDown=${onKey}>
      <header class="modal-head"><h2>${t('pg.clients.h')}</h2><button class="btn is-small" onClick=${onClose}>${t('act.close')}</button></header>
      ${error && html`<p class="form-error" role="alert">${error}</p>`}
      ${!data && !error && html`<p class="muted">${t('pg.loading')}</p>`}
      ${data && html`<table class="table"><thead><tr><th>${t('pg.clients.who')}</th><th>${t('pg.clients.kind')}</th><th class="num">${t('pg.clients.seen')}</th><th></th></tr></thead>
        <tbody>${clients.map((c) => html`<tr key=${c.id}><td translate=${false}>${c.label || c.id}${c.connected ? html` <span class="flag">${t('pg.clients.on')}</span>` : ''}</td>
          <td>${tOr(`pg.clients.kind.${c.kind}`, c.kind)}</td><td class="num muted">${c.seen ? ago(c.seen, now) : '—'}</td>
          <td><button class="linkish" onClick=${() => revoke(c)}>${t('pg.clients.revoke')}</button></td></tr>`)}
        ${!clients.length && html`<tr><td colspan="4" class="muted">${t('pg.clients.none')}</td></tr>`}</tbody></table>
        ${tickets.length > 0 && html`<p class="muted">${t('pg.clients.tickets', { n: tickets.length })}</p>`}`}
    </section>
  </div>`;
}
