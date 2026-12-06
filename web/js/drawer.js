// The raw-record drawer: the transcript lines behind a report, a tool call or a command, re-read
// from disk. A modal dialog — while it is open the keyboard is its own. A record is code: each of its lines
// reads in the order it is written, with every hidden character marked (legible()).
import { html, useEffect, useRef, useState } from './lib.js';
import { t } from './i18n.js';
import { explain, legible } from './format.js';
import { api } from './api.js';
import { useModal } from './modal.js';

/** @param {{raw:{id:string, agentId?:string|null, from:number, to:number}, onClose:()=>void}} props */
export function RawDrawer({ raw, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const panel = useRef(null);
  const close = useRef(null);

  useEffect(() => {
    let on = true;
    api.raw(raw.id, raw.from, raw.to, raw.agentId).then((r) => on && setRows(r)).catch((e) => on && setError(t('raw.err', { why: explain(e) })));
    return () => { on = false; };
  }, [raw]);

  // The keyboard is the drawer's while it is open: Tab stays inside, Escape closes it, the focus goes back (modal.js).
  useModal(panel, onClose, { first: close });

  const lines = raw.from === raw.to ? t('raw.line', { n: raw.from + 1 }) : `${raw.from + 1}–${raw.to + 1}`;
  return html`<div class="drawer-back" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <aside class="drawer" ref=${panel} role="dialog" aria-modal="true" aria-labelledby="drawer-title">
      <div class="drawer-head"><h2 id="drawer-title">${t('raw.h')}</h2><span class="muted">${lines}</span><button ref=${close} class="btn is-small" style="margin-left:auto" onClick=${onClose}>${t('act.close')}</button></div>
      <div class="drawer-body" tabindex="0" role="region" aria-label=${t('raw.h')}>
        ${error && html`<p class="form-error" role="alert">${error}</p>`}
        ${rows && !rows.length && html`<p class="muted">${t('raw.none')}</p>`}
        ${rows && rows.map((r) => html`<div class="raw" key=${r.line}><div class="raw-head"><span>${t('raw.line', { n: r.line + 1 })}</span><span translate=${false}>${r.record.type}</span><span>${r.record.timestamp || ''}</span></div><pre translate=${false}>${legible(JSON.stringify(r.record, null, 2))}</pre></div>`)}
      </div>
    </aside>
  </div>`;
}
