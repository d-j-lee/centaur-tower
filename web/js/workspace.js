// The session's workspace: the files it read and changed. The lite detail carries the fifty it touched most; the
// workspace reader (its own route) shows the rest and the files themselves.
import { html } from './lib.js';
import { t } from './i18n.js';
import { ago } from './format.js';

/**
 * @param {{d:object, now:number}} props d: the lite detail (files: the top fifty, filesTotal: how many there are)
 */
export function WorkspaceTab({ d, now }) {
  const files = Array.isArray(d.files) ? d.files : [];
  if (!files.length) return html`<p class="muted">${t('files.empty')}</p>`;
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return html`<div>
    <table class="table"><thead><tr><th>${t('files.path')}</th><th class="num">${t('files.reads')}</th><th class="num">${t('files.edits')}</th><th class="num">${t('files.lines')}</th><th class="num">${t('files.last')}</th></tr></thead>
      <tbody>${files.map((f) => html`<tr key=${f.path}><td class="mono" translate=${false}>${f.path}</td><td class="num">${n(f.reads) || ''}</td><td class="num">${n(f.edits) + n(f.writes) || ''}</td>
        <td class="num">${n(f.added) + n(f.removed) > 0 ? html`<span class="plus">+${n(f.added)}</span> <span class="minus">−${n(f.removed)}</span>` : ''}</td><td class="num muted">${ago(f.last, now)}</td></tr>`)}</tbody></table>
    ${d.filesTotal > files.length && html`<p class="muted">${t('pg.files.more', { n: d.filesTotal - files.length })}</p>`}
  </div>`;
}
