// The raw-record drawer: the transcript lines behind a report, a tool call or a command, re-read
// from disk. A modal dialog — while it is open the keyboard is its own. A record is code: each of its lines
// reads in the order it is written, with every hidden character marked (legible()).
import { html, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t } from './i18n.js';
import { explain, legible } from './format.js';
import { api } from './api.js';

const FOCUSABLE = 'button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])';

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

  // A layout effect: focus and the key handler are in place with the render itself, before another key can arrive.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    close.current?.focus();
    const key = (e) => {
      if (e.key === 'Escape') {
        // Capture phase, and it stops here: Escape closes the drawer and is not also the page's "back to the board".
        e.stopPropagation(); e.preventDefault(); onClose();
      } else if (e.key === 'Tab') {
        const stops = [...panel.current.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled);
        const first = stops[0];
        const last = stops.at(-1);
        const at = document.activeElement;
        if (!panel.current.contains(at)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      // Back to the control that opened it, if that control is still on the page.
      if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
    };
  }, []);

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
