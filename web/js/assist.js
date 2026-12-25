// The assisting session on the page: a separate `claude -p` with no tools, asked to read one session (the rail's card)
// or the fleet (the briefing's panel) and give the human an opinion (D43). Off until the policy turns it on. Nothing is
// sent without a click: a preview shows exactly what would go, where to and under which limits; only Send sends that.
// The answer is untrusted text from a model, framed as an opinion — never evidence —, drawn only as markdown
// (markdown.js), and moved into the prompt pool as a draft only on a click, where it waits like any other draft.
import { html, cx, useEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { count, dur, explain, legible, marked } from './format.js';
import { api, isSnapshot } from './api.js';
import { Markdown } from './markdown.js';
import { poolRefusal, useOpener } from './notes.js';

/** The longest draft the pool takes (src/store/desk.js MAX_TEXT). */
const DRAFT_MAX = 4000;
/** The longest question the routes take (src/core/digest.js ASK_MAX). */
const ASK_MAX = 2000;
const HISTORY_SHOWN = 10;
const KINDS = ['brief', 'decide', 'drift'];
/** How many ends of runs the page remembers having read the answers for. */
const HEARD_KEPT = 50;

// The ends of runs whose answers a card of their scope has read, for as long as the page lives (`<scope>/<runId>`; the
// last HEARD_KEPT). A card is drawn anew each time its deck is opened, and is handed the stream's last frame again:
// an end already read for is not news.
const heard = new Set();
/** Whether the end of this run in this scope is news: true once, the first time it is told. */
function firstHeard(scope, runId) {
  const key = `${scope}/${runId}`;
  if (heard.has(key)) return false;
  heard.add(key);
  if (heard.size > HEARD_KEPT) heard.delete(heard.values().next().value);
  return true;
}

/**
 * An answer as a pool draft: whole when it fits; otherwise cut where it no longer fits, with words at the end that say
 * so and how much was kept — never cut silently, and never in the middle of a character.
 * @returns {{text:string, clipped:boolean}}
 */
export function toDraft(text, max = DRAFT_MAX) {
  const s = String(text ?? '');
  if (s.length <= max) return { text: s, clipped: false };
  const note = (kept) => `\n\n${t('nt.as.clip', { kept: count(kept), total: count(s.length) })}`;
  let kept = Math.max(0, max - note(max).length);
  const code = s.charCodeAt(kept - 1);
  if (code >= 0xd800 && code <= 0xdbff) kept -= 1;          // a pair of UTF-16 units is one character
  return { text: s.slice(0, kept) + note(kept), clipped: true };
}

/** One answer, framed: an opinion, its cost and what it rests on. A failed run says how it ended. */
function Answer({ r, offline, onDraft, drafted }) {
  const facts = [
    r.model || t('as.model.default'),
    r.costUsd !== null && r.costUsd !== undefined ? t('as.frame.cost', { usd: Number(r.costUsd).toFixed(4) }) : t('as.frame.costNone'),
    r.ms ? dur(r.ms) : '',
    r.citations ? t('as.frame.cites', { total: r.citations.total ?? 0, missing: r.citations.missing ?? 0 }) : '',
    r.basis?.turn ? t('as.frame.basis', { turn: r.basis.turn }) : '',
    r.stale?.turns > 0 ? t('as.frame.stale', { n: r.stale.turns }) : '',
    r.fromDisk ? t('as.frame.fromDisk') : '',
    r.by ? t('nt.as.by', { by: r.by }) : '',
  ].filter(Boolean);
  return html`<article class=${cx('assist-answer', r.error && 'is-failed')} data-run=${r.runId}>
    <p class="assist-frame"><b>${t('as.frame.head')}</b> <span class="muted">${tOr(`as.kind.${r.kind}`, r.kind ?? '')}</span></p>
    ${r.text ? html`<div class="assist-text"><${Markdown} text=${r.text} clamp=${18} memoryKey=${`assist/${r.runId}`} /></div>` : ''}
    ${r.error && html`<p class="form-error">${tOr(`as.err.${r.error}`, r.error)}</p>`}
    ${r.error && r.stderrHead && html`<pre class="mono assist-stderr" translate=${false}>${legible(r.stderrHead)}</pre>`}
    <p class="muted assist-facts" translate=${false}>${facts.join(' · ')}</p>
    ${r.text && html`<div class="row"><button class="linkish assist-draft" disabled=${offline} onClick=${() => onDraft(r)}>${t('nt.as.toDraft')}</button>
      ${drafted?.runId === r.runId && html`<span class="muted assist-drafted" role="status">${t('nt.as.drafted')}${drafted.clipped ? ` ${t('nt.as.clip', { kept: count(drafted.kept), total: count(r.text.length) })}` : ''}</span>`}</div>`}
  </article>`;
}

/**
 * What a preview says it will send, in one line: its size, what was masked, its digest, the model and the limits; and
 * where to, with the configuration folder whose login it uses (`folder`), and of the variables its environment has, names
 * alone, those that may be used before that login (`credentials`) and those that change where its requests go or what they
 * carry (`gateway`). An older tower's preview has none of the three.
 */
function Facts({ p }) {
  const max = Number.isInteger(p.maxRunsPerHour) ? p.maxRunsPerHour : null;
  return html`<p class="assist-facts">${t('as.preview.facts', {
    chars: count(p.chars), masked: p.masked ?? 0, sha: String(p.sha ?? '').slice(0, 12), model: p.model || t('as.model.default'),
    usd: Number(p.maxUsd ?? 0).toFixed(2), sec: p.timeoutSec ?? '?', sources: Array.isArray(p.settingSources) ? p.settingSources.join(',') : String(p.settingSources ?? ''),
  })}</p>
    <p class="muted">${t('as.preview.none')}${max !== null ? ` · ${t('as.preview.used', { used: max - (p.runsLeft ?? max), max })}` : ''}</p>
    <p><b>${p.folder ? marked(t('as.preview.to', { folder: p.folder })) : t('as.preview.to.any')}</b></p>
    ${p.credentials?.length > 0 && html`<p>${t('as.preview.credentials', { names: p.credentials.join(', ') })}</p>`}
    ${p.gateway?.length > 0 && html`<p>${t('as.preview.gateway', { names: p.gateway.join(', ') })}</p>`}`;
}

/**
 * The assisting session's card for one session (sessionId) or the fleet (null). Its earlier answers are read only when
 * asked for — a click, `b`, or the stream saying a run of it ended —, never just because the card is drawn.
 */
function Helper({ sessionId, assisted, health, offline, opener, fleet = false }) {
  const [kind, setKind] = useState('brief');
  const [ask, setAsk] = useState('');
  const [withMemos, setWithMemos] = useState(false);
  const [phase, setPhase] = useState('idle');       // idle · previewing · shown · sending · running
  const [preview, setPreview] = useState(null);
  const [bytes, setBytes] = useState(false);
  const [mine, setMine] = useState(null);           // the run this card sent
  const [history, setHistory] = useState(null);     // null: not read yet
  const [lost, setLost] = useState(false);
  const [error, setError] = useState('');
  const [drafted, setDrafted] = useState(null);
  const box = useRef(null);
  const first = useRef(null);
  const state = useRef({});
  state.current = { phase, mine, history };
  // The runs of this card's scope whose end the stream has told (the last few): Send's answer may come after the end.
  const ended = useRef(new Set());
  const ours = (a) => !!a && (fleet ? a.sessionId === null : a.sessionId === sessionId);
  /**
   * Reads the answers again. A run this card sent and still thinks is going is over once the record holds it (a run
   * is written down before its end is announced). Not there: still going — unless its end was announced (`ended`),
   * and then the card says it cannot find it.
   */
  const load = (ended = false) => (fleet ? api.fleetList() : api.assistList(sessionId)).then((rows) => {
    const list = Array.isArray(rows) ? rows : [];
    setHistory(list);
    const { phase: was, mine: run } = state.current;
    if (was === 'running' && run) {
      if (list.some((r) => r.runId === run)) { setPhase('idle'); setLost(false); } else if (ended) setLost(true);
    }
    return list;
  }, (e) => { setError(explain(e)); setHistory((h) => h ?? []); });
  useOpener(opener, () => { (first.current ?? box.current)?.focus(); if (state.current.history === null && !isSnapshot) load(); });
  // A run of this card's scope started or ended (here, or in a terminal): its answers are read when one ended — once
  // for each end (firstHeard), not again when the card is drawn anew with the same last frame. What the page passes
  // after a gap in the stream (no run: only `gap`) is no run's news.
  useEffect(() => {
    if (!ours(assisted) || !assisted.runId || isSnapshot) return;
    if (assisted.state === 'running') { if (!state.current.mine || state.current.mine === assisted.runId) setLost(false); return; }
    ended.current.add(assisted.runId);
    if (ended.current.size > 20) ended.current.delete(ended.current.values().next().value);
    if (firstHeard(fleet ? '' : sessionId, assisted.runId)) load(assisted.runId === state.current.mine);
  }, [assisted?.runId, assisted?.state]);
  // Back after a gap in the stream: a run's end may not have been heard, so what this card shows is read again.
  useEffect(() => {
    if (!assisted?.gap || isSnapshot) return;
    if (state.current.phase === 'running' || state.current.history !== null) load();
  }, [assisted?.gap]);

  const on = health?.assist ? health.assist.enabled === true : true;
  const reachable = health?.assist ? health.assist.reachable !== false : true;
  const doPreview = async () => {
    setError(''); setPhase('previewing'); setBytes(false); setDrafted(null);
    try {
      const p = fleet ? await api.fleetPreview(ask) : await api.assistPreview(sessionId, kind, ask, { memos: withMemos });
      setPreview(p); setPhase('shown');
    } catch (e) { setError(explain(e)); setPhase('idle'); }
  };
  const send = async () => {
    if (!preview) return;
    setError(''); setPhase('sending'); setLost(false);
    try {
      const r = fleet ? await api.fleetRun(preview.sha) : await api.assistRun(sessionId, preview.sha);
      setMine(r.runId); setPreview(null); setPhase('running');
      state.current = { ...state.current, phase: 'running', mine: r.runId };
      // The end may have been heard before this answer came (`ended`, not the frame this render was drawn with,
      // which may be older): the record says.
      if (ended.current.has(r.runId)) load(true);
    } catch (e) { setError(explain(e)); setPhase('shown'); }
  };
  const toPool = async (r) => {
    setError('');
    const d = toDraft(r.text);
    try {
      await api.poolAdd(d.text, { origin: 'assistant' });
      setDrafted({ runId: r.runId, clipped: d.clipped, kept: d.clipped ? d.text.length : r.text.length });
    } catch (e) { setError(poolRefusal(e)); }
  };
  const rows = history ?? [];
  const latest = rows.find((r) => r.runId === mine) ?? rows[0] ?? null;
  const older = rows.filter((r) => r !== latest).slice(0, HISTORY_SHOWN);
  const busy = phase === 'previewing' || phase === 'sending';

  let body;
  if (isSnapshot) body = html`<p class="muted">${t('nt.as.snapshot')}</p>`;
  else if (!on) body = html`<p class="muted assist-off">${t('nt.as.off')}</p>`;
  else if (!reachable) body = html`<p class="muted assist-off">${t('nt.as.remote')}</p>`;
  else {
    body = html`
      ${!fleet && html`<label class="assist-row"><span class="muted">${t('nt.as.kind')}</span>
        <select class="assist-kind" ref=${first} value=${kind} disabled=${busy} onChange=${(e) => { setKind(e.target.value); setPreview(null); setPhase('idle'); }}>
          ${KINDS.map((k) => html`<option value=${k}>${t(`as.kind.${k}`)}</option>`)}</select></label>`}
      <textarea class="assist-ask" ref=${fleet ? first : undefined} rows="2" maxlength=${ASK_MAX} placeholder=${t('nt.as.ask')} aria-label=${t('nt.as.ask')} value=${ask}
        onInput=${(e) => { setAsk(e.target.value); if (phase === 'shown') { setPreview(null); setPhase('idle'); } }}></textarea>
      ${!fleet && html`<label class="muted assist-row"><input type="checkbox" class="assist-memos" checked=${withMemos} onChange=${(e) => { setWithMemos(e.target.checked); setPreview(null); setPhase('idle'); }} /> ${t('nt.as.memos')}</label>`}
      <div class="row"><button class="btn is-small assist-preview" disabled=${busy || offline || phase === 'running'} onClick=${doPreview}>${t('nt.as.preview')}</button>
        ${phase === 'previewing' && html`<span class="muted" role="status">${t('nt.as.previewing')}</span>`}</div>
      ${preview && (phase === 'shown' || phase === 'sending') && html`<div class="assist-preview-box">
        <p><b>${t('as.preview.title', { kind: tOr(`as.kind.${preview.kind}`, preview.kind ?? '') })}</b></p>
        <${Facts} p=${preview} />
        ${preview.claude === false && html`<p class="form-error">${t('as.cli.noClaude')}</p>`}
        <button class="linkish assist-bytes-toggle" aria-expanded=${bytes} onClick=${() => setBytes(!bytes)}>${t('nt.as.bytes', { chars: count(preview.chars) })}</button>
        ${bytes && html`<pre class="assist-bytes" translate=${false}>${legible(preview.stdin ?? '')}</pre>
          ${preview.system && html`<pre class="assist-bytes is-system" translate=${false}>${legible(preview.system)}</pre>`}`}
        <div class="row"><button class="btn is-primary assist-send" disabled=${busy || offline || preview.claude === false} onClick=${send}>${t('nt.as.send')}</button>
          <button class="btn assist-discard" disabled=${busy} onClick=${() => { setPreview(null); setPhase('idle'); }}>${t('nt.as.discard')}</button></div>
      </div>`}
      ${phase === 'running' && !lost && html`<p class="assist-running" role="status">${t('nt.as.running')}</p>`}`;
  }
  return html`<div class=${cx('assist-card', fleet && 'is-fleet')} ref=${box} tabindex="-1"
    data-assist-session=${assisted ? assisted.sessionId ?? '' : ''} data-assist-run=${assisted?.runId ?? ''} data-assist-state=${assisted?.state ?? ''}>
    ${body}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
    ${lost && html`<p class="form-error assist-lost" role="status">${t('nt.as.lost')} <button class="linkish" onClick=${() => load(true)}>${t('nt.as.reload')}</button></p>`}
    ${latest && html`<${Answer} r=${latest} offline=${offline} onDraft=${toPool} drafted=${drafted} />`}
    ${!isSnapshot && (on || rows.length > 0) && (history === null
      ? html`<button class="linkish assist-load" onClick=${() => load()}>${t('nt.as.load')}</button>`
      : older.length > 0 && html`<details class="assist-history"><summary>${t('nt.as.history')} (${older.length})</summary>
          ${older.map((r) => html`<${Answer} key=${r.runId} r=${r} offline=${offline} onDraft=${toPool} drafted=${drafted} />`)}</details>`)}
    ${history !== null && rows.length === 0 && phase !== 'running' && html`<p class="muted">${t('nt.as.none')}</p>`}
  </div>`;
}

/**
 * The rail card's body for one session.
 * @param {{d:object, now:number, assisted?:{sessionId:string|null, runId:string, state:'running'|'done'|'failed', gap?:number}|null,
 *   health?:object|null|false, offline?:boolean, opener?:{current:Function|null}}} props
 *   assisted: the last run that started or ended, as the stream said (any session's, or the fleet's: sessionId null);
 *   gap counts the times the stream came back after a gap · health: whether the assisting session is on (`assist`)
 */
export function AssistCard({ d, assisted = null, health = null, offline = false, opener = null }) {
  return html`<${Helper} key=${d.id} sessionId=${d.id} assisted=${assisted} health=${health} offline=${offline} opener=${opener} />`;
}

/**
 * The fleet-wide briefing on the board: folded to one line until the human opens it.
 * @param {{assisted?:object|null, health?:object|null|false, offline?:boolean}} props
 */
export function FleetAssist({ assisted = null, health = null, offline = false }) {
  const [open, setOpen] = useState(false);
  if (isSnapshot) return null;
  return html`<section class="sheet fleet-assist">
    <div class="section-head"><h2>${t('nt.fleet.h')}</h2>
      <button class="linkish assist-open" aria-expanded=${open} onClick=${() => setOpen(!open)}>${open ? t('bay.hide') : t('bay.show')}</button></div>
    ${open && html`<${Helper} sessionId=${null} fleet=${true} assisted=${assisted} health=${health} offline=${offline} />`}
  </section>`;
}
