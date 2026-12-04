// The two list panes: search results and archived sessions.
import { html, useEffect, useState } from './lib.js';
import { t } from './i18n.js';
import { clock, day, explain, legible, marked, since } from './format.js';
import { api } from './api.js';
import { sessionHash } from './route.js';

// A hit in a tool call (kind "U") is in the call's label and input: a command, a path, a pattern — shown as it
// runs (legible()). A hit in what someone wrote keeps the direction it is written in, with every hidden character marked.
const hitText = (h) => (h.kind === 'U' ? legible(h.excerpt) : marked(h.excerpt));

/** A query the tower answers with nothing by rule: a single ASCII character. One Korean syllable is already a word. */
const tooShort = (q) => q.length < 2 && !/[^\x00-\x7f]/.test(q);

export function SearchResults({ q }) {
  const [found, setFound] = useState(null);
  const [error, setError] = useState('');
  const short = tooShort(q);
  useEffect(() => {
    setFound(null); setError('');
    if (short) return undefined;
    let on = true;
    api.search(q).then((r) => on && setFound(r)).catch((e) => on && setError(t('search.err', { why: explain(e) })));
    return () => { on = false; };
  }, [q]);
  if (short) return html`<div><h1 class="pane-h">${t('search.short.h', { q })}</h1><p class="muted">${t('search.short')}</p></div>`;
  if (error) return html`<div><h1 class="pane-h">${t('search.short.h', { q })}</h1><p class="form-error" role="alert">${error}</p></div>`;
  if (!found) return null;
  const { hits, truncated } = found;
  return html`<div><h1 class="pane-h">${t('search.h', { q, n: hits.length })}</h1>
    ${hits.length
      // A hit inside a subagent's transcript opens that subagent: the parent's deck does not hold the line.
      ? html`<div class="results">${hits.map((h) => html`<a class="result" href=${sessionHash(h.id, h.agentId)}>
          <small><span translate=${false}><b>${marked(h.project)}</b> · ${marked(h.title)}</span> · ${clock(h.ts, true)}${h.agentId && html` · <span class="flag">${t('search.agent')}</span>`}</small><span translate=${false}>${hitText(h)}</span></a>`)}</div>`
      : html`<p class="muted">${t('search.none')}</p>`}
    ${truncated && hits.length > 0 && html`<p class="muted results-more">${t('search.more')}</p>`}
  </div>`;
}

const kilobytes = (bytes) => `${Math.max(1, Math.round((bytes ?? 0) / 1024)).toLocaleString('en-US')} KB`;

/**
 * Sessions older than the tower's --days: off the board until opened. The tower has not read
 * them, so all it knows is where each one is and when it last moved. A row's title and project
 * are the session's own words: their hidden characters are marked (marked()).
 */
export function ArchiveView({ now }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let on = true;
    api.archive().then((r) => on && setRows(Array.isArray(r) ? r : [])).catch((e) => on && setError(t('archive.err', { why: explain(e) })));
    return () => { on = false; };
  }, []);
  return html`<div class="archive"><h1 class="pane-h">${t('archive.h')}</h1><p class="muted">${t('archive.p')}</p>
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
    ${rows && !rows.length && html`<p class="muted">${t('archive.empty')}</p>`}
    ${rows && rows.length > 0 && html`<table class="table"><thead><tr><th>${t('archive.session')}</th><th>${t('archive.project')}</th><th class="num">${t('archive.last')}</th><th class="num">${t('archive.size')}</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr key=${r.id}>
        <td><a class="mono" href=${sessionHash(r.id)} translate=${false}>${marked(r.title || r.id.slice(0, 8))}</a></td><td translate=${false}>${marked(r.project)}</td>
        <td class="num muted">${day(r.mtime)} · ${since(r.mtime, now)}</td><td class="num muted">${kilobytes(r.size)}</td></tr>`)}</tbody></table>`}
  </div>`;
}
