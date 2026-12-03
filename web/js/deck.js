// The deck: one session in full — what it was asked, where it stands, what it changed, and the
// controls for stepping in.
import { html, cx, useLayoutEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, clock, compact, count, dur, explain, legible, legibleText, resumeCommand, since } from './format.js';
import { api, isSnapshot } from './api.js';
import { Fuel, nowText, stripNow } from './rack.js';
import { Story } from './story.js';
import { sessionHash } from './route.js';

const VERIFYING = ['test', 'typecheck', 'lint', 'build'];
// The tower's own limits (MAX_NORTH_STAR, MAX_DIRECTIVE in src/server/http.js): a field never holds more than a save can carry.
const NORTH_STAR_MAX = 2000;
const DIRECTIVE_MAX = 4000;

// What the human was writing, per session, for as long as the page lives (memory only). A deck is
// drawn anew for every session opened, so a draft kept only in its components would be gone after
// one look at another session.
const drafts = new Map();
/** useState() for something of a session that must still be there when its deck is opened again. */
function useDraft(key, initial) {
  const [value, setValue] = useState(() => (drafts.has(key) ? drafts.get(key) : initial));
  return [value, (next) => { if (next === initial) drafts.delete(key); else drafts.set(key, next); setValue(next); }];
}

function NorthStar({ d, offline, onChanged }) {
  const pin = d.northStarFull;
  const [editing, setEditing] = useDraft(`${d.id}/north.open`, false);
  const [full, setFull] = useState(false);
  const [text, setText] = useDraft(`${d.id}/north.text`, '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef(null);
  const restored = useRef(editing);    // open because unsaved text was waiting here, not because of a click just now
  // Opened by the human's own click: what they type next belongs in the field, not to the page's shortcuts.
  // (A layout effect: focus moves with the render itself, before another key can arrive.) An editor that
  // comes back with its unsaved text takes no focus: opening a session is not a request to type.
  useLayoutEffect(() => { if (editing && !restored.current) field.current?.focus(); restored.current = false; }, [editing]);
  // A pin the tower read from disk at start is shown, not injected, until the human says it is theirs.
  // (A snapshot reads every pin from disk, so there the flag says nothing.)
  const unconfirmed = !isSnapshot && !!pin && pin.source === 'human' && pin.confirmed === false;
  const clipped = !!pin && pin.text.length > NORTH_STAR_MAX;
  const edit = () => { setText(pin ? pin.text.slice(0, NORTH_STAR_MAX) : ''); setError(''); setEditing(true); };
  const run = async (work) => {
    setBusy(true); setError('');
    try { await work(); onChanged(); return true; } catch (e) { setError(t('north.err', { why: explain(e) })); return false; } finally { setBusy(false); }
  };
  // Save switches itself off while saving, and the focus falls to the page with it. Refused, the text is still
  // here: so is the keyboard, unless the human has put it somewhere else meanwhile.
  const save = async () => {
    if (await run(() => api.northStar(d.id, text))) setEditing(false);
    else if (document.activeElement === document.body) field.current?.focus();
  };
  const confirm = () => run(() => api.confirmNorthStar(d.id));
  return html`<section class="sheet north">
    <div class="north-label" title=${t('deck.north.tip')}><b>${t('deck.north')}</b>
      ${pin && !unconfirmed && html`<span>${t(pin.source === 'human' ? 'deck.north.human' : 'deck.north.first')}</span>`}
      ${!isSnapshot && !editing && !unconfirmed && html`<button class="linkish" style="margin-left:auto" onClick=${edit}>${t('act.edit')}</button>`}
    </div>
    ${unconfirmed && !editing && html`<div class="north-hold" role="status"><span>${t('deck.north.unconfirmed')}</span>
      <button class="btn is-small is-primary" disabled=${busy || offline} onClick=${confirm}>${t('act.confirm')}</button><button class="btn is-small" onClick=${edit}>${t('act.edit')}</button></div>`}
    ${editing
      ? html`<textarea ref=${field} value=${text} onInput=${(e) => setText(e.target.value)} maxlength=${NORTH_STAR_MAX} aria-label=${t('deck.north')}></textarea>
          <div class="row"><button class="btn is-primary" disabled=${busy || offline || !text.trim()} onClick=${save}>${t('act.save')}</button><button class="btn" onClick=${() => { setEditing(false); setError(''); }}>${t('act.cancel')}</button>
            <span class="muted field-count">${t('north.count', { n: count(text.length), max: count(NORTH_STAR_MAX) })}${clipped ? ` · ${t('north.clipped', { max: count(NORTH_STAR_MAX) })}` : ''}</span></div>`
      : html`<p class=${cx('north-text', !full && 'is-clamped')} translate=${false}>${pin ? pin.text : '—'}</p>
          ${pin && pin.text.length > 360 && html`<button class="linkish" onClick=${() => setFull(!full)}>${full ? t('act.less') : t('act.more')}</button>`}`}
    ${offline && (editing || unconfirmed) && html`<p class="form-error">${t('offline.held')}</p>`}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
  </section>`;
}

function Report({ report, evidence, onRaw }) {
  const [full, setFull] = useState(false);
  return html`<section class="report is-top">
    <div class="report-label">${t('report.label')}
      <span class=${`ev-${evidence.state}`} title=${evidence.state === 'unclear' ? t('ev.unclear.tip') : t('ev.tip')}>${t('g.evidence')}: ${t(`ev.${evidence.state}`)}</span>
      ${onRaw && html`<button class="linkish" onClick=${() => onRaw(report.line, report.line)}>${t('act.raw')}</button>`}</div>
    <div class=${cx('report-text', !full && 'is-clamped')} translate=${false}>${report.text}</div>
    ${report.text.length > 420 && html`<button class="linkish" onClick=${() => setFull(!full)}>${full ? t('act.less') : t('act.more')}</button>`}
  </section>`;
}

// What the run a state rests on has to be, among the latest runs of each kind of check.
const RESTS_ON = {
  failing: (run) => run.outcome === 'fail',                                                    // the kind that fails
  verified: (run, ev) => run.outcome === 'pass' && (ev.passed ?? []).includes(run.category),   // a pass nothing changed after
  stale: (run) => run.outcome === 'pass',                                                      // the last pass, before the changes
  unclear: (run) => run.outcome === 'masked',                                                  // the run whose result is hidden
};

/**
 * The run the state rests on — which is not always the most recent check: lint may be what fails
 * while a build ran after it. Every kind is judged by its latest run, as the tower judges it.
 * @returns {{run:object, label:string, counted:boolean}|null}
 *   counted: the tower's count of later changes (editsAfter) is about this very run — it counts from the most recent one
 */
function restsOn(ev) {
  const runs = Array.isArray(ev.runs) ? ev.runs : [];
  const wanted = RESTS_ON[ev.state];
  const latest = new Map(runs.map((run) => [run.category, run]));
  let at = -1;
  if (wanted) runs.forEach((run, i) => { if (latest.get(run.category) === run && wanted(run, ev)) at = i; });
  if (at >= 0) return { run: runs[at], label: t(`ev.run.${ev.state}`), counted: at === runs.length - 1 };
  return ev.last ? { run: ev.last, label: t('ev.last'), counted: true } : null;
}

/**
 * Verification as what it is: the state, then every kind of check by its latest run, then the
 * run the state rests on — which command, when, and whether a subagent ran it.
 */
function Evidence({ d, now, onRaw }) {
  const ev = d.evidenceDetail;
  const checks = ev.checks ?? {};
  const passed = ev.passed ?? [];
  // A pass speaks for the work as it stands only if nothing changed after it.
  const outcome = (kind) => (checks[kind] === 'pass' && !passed.includes(kind) ? 'old' : checks[kind]);
  const kinds = VERIFYING.filter((kind) => checks[kind]);
  const basis = restsOn(ev);
  const run = basis && basis.run;
  // How many changes came after the run named. Where that is not the run the tower counted from, there were at least as many.
  const later = !basis || !(ev.editsAfter > 0) ? '' : basis.counted ? t('ev.editsAfter', { n: ev.editsAfter }) : ev.state === 'stale' ? t('ev.editsAfter.min', { n: ev.editsAfter }) : '';
  return html`<div class="gauge is-wide is-evidence" title=${ev.state === 'unclear' ? t('ev.unclear.tip') : t('ev.tip')}><dt>${t('g.evidence')}</dt>
    <dd><span class=${`ev-${ev.state}`}>${t(`ev.${ev.state}`)}</span>
      ${kinds.length > 0 && html`<small class="checks">${kinds.map((kind) => html`<span class=${`ck-${outcome(kind)}`}>${t(`ev.check.${outcome(kind)}`, { what: t(`ev.what.${kind}`) })}</span>`)}</small>`}
      ${run && html`<small class="line">${basis.label}: <span class="mono" translate=${false} title=${legibleText(run.cmd)}>${legible(run.cmd.length > 120 ? `${run.cmd.slice(0, 120)}…` : run.cmd)}</span>${run.ts ? ` · ${since(run.ts, now)}` : ''}${run.agentId
        ? html` · <a href=${sessionHash(d.id, run.agentId)}>${t('ev.byAgent')}</a>`
        : onRaw && run.line !== null && html` · <button class="linkish" onClick=${() => onRaw(run.line, run.line + 1)}>${t('act.raw')}</button>`}${later && ` · ${later}`}</small>`}
    </dd></div>`;
}

function Gauges({ d, now, onRaw }) {
  const lines = d.files.reduce((a, f) => ({ added: a.added + f.added, removed: a.removed + f.removed }), { added: 0, removed: 0 });
  const tp = d.taskProgress;
  return html`<dl class="gauges">
    <div class="gauge is-context" title=${d.context.windowInferred === true ? t('g.context.tip') : undefined}><dt>${t('g.context')}</dt><dd>${d.context.pct}% <${Fuel} pct=${d.context.pct} bare=${true} /><small>${t('g.context.of', { used: compact(d.context.tokens), window: compact(d.context.window) })}</small></dd></div>
    <${Evidence} d=${d} now=${now} onRaw=${onRaw} />
    ${tp.total > 0 && html`<div class="gauge"><dt>${t('g.tasks')}</dt><dd>${tp.done}/${tp.total}
      ${tp.total <= 12 && html`<span class="pips">${d.tasks.map((x) => html`<i class=${x.status === 'completed' ? 'done' : x.status === 'in_progress' ? 'now' : ''}></i>`)}</span>`}
      ${tp.active && html`<small translate=${false}>${tp.active}</small>`}</dd></div>`}
    <div class="gauge"><dt>${t('g.changes')}</dt><dd>${t('g.changes.v', { files: d.counts.files })}<small><span class="plus">+${lines.added}</span> <span class="minus">−${lines.removed}</span></small></dd></div>
    ${d.agents.length > 0 && html`<div class="gauge"><dt>${t('g.agents')}</dt><dd>${t('g.agents.v', { run: d.agents.filter((a) => a.status === 'running').length, total: d.agents.length })}</dd></div>`}
    ${d.cost && html`<div class="gauge" title=${t('g.cost.tip')}><dt>${t('g.cost')}</dt><dd>${`$${d.cost.usd.toFixed(2)}`}</dd></div>`}
    <div class="gauge"><dt>${t('g.errors')}</dt><dd>${d.counts.errors}<small>/ ${d.counts.tools}</small></dd></div>
  </dl>`;
}

/**
 * The resume command exactly as it is copied: the directory on one line and the command on the
 * next, as one string — so a long path does not push the session id out of sight. The Windows form
 * is said to be for the shells that read it (cmd.exe does not), next to the line and not in it.
 * A character that would reorder the text is shown as its code point; what is copied holds the character itself.
 * @param {{command:{cd:string, run:string, line:string, windows:boolean}, copied:null|'copied'|'failed', onCopy?:()=>void}} props
 */
function ResumeBox({ command, copied, onCopy }) {
  return html`<div class="resume-box">
    <code class="cmd resume" translate=${false}>${command.cd && html`<span>${legible(command.cd)}</span>`}<span>${legible(command.run)}</span></code>
    ${command.windows && html`<span class="muted resume-for">${t('resume.for')}</span>`}
    ${onCopy && html`<button class="btn is-small" onClick=${onCopy}>${t('act.copy')}</button>`}
    ${copied === 'copied' && html`<span class="muted" role="status">${t('act.copied')}</span>`}
    ${copied === 'failed' && html`<span class="form-error" role="alert">${t('resume.failed')}</span>`}
  </div>`;
}

function Compose({ d, now, offline, command, copied, onCopy, onChanged }) {
  const waiting = d.directives.some((x) => x.status === 'pending' || x.status === 'claimed');
  const [open, setOpen] = useDraft(`${d.id}/compose.open`, false);
  const [text, setText] = useDraft(`${d.id}/compose.text`, '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef(null);
  const restored = useRef(open);       // open because a draft was waiting here, not because of a click just now
  // Opened by the human's own click: what they type next belongs in the field, not to the page's shortcuts.
  // (A layout effect: focus moves with the render itself, before another key can arrive.) A composer that
  // comes back with its draft takes no focus: opening a session is not a request to type.
  useLayoutEffect(() => { if (open && !restored.current) field.current?.focus(); restored.current = false; }, [open]);
  const run = async (work) => {
    setBusy(true); setError('');
    try { await work(); onChanged(); return true; } catch (e) { setError(t('compose.err', { why: explain(e) })); return false; } finally { setBusy(false); }
  };
  // Send switches itself off while sending, and the focus falls to the page with it. Sent or refused, what the
  // human types next is a directive: the focus goes back to the field, unless they have put it somewhere else meanwhile.
  const send = async () => {
    if (await run(() => api.directive(d.id, text))) setText('');
    if (document.activeElement === document.body) field.current?.focus();
  };
  const cancel = (x) => run(() => api.cancelDirective(d.id, x.id, x.rev));
  const resting = d.status.state === 'your_turn' || d.status.state === 'idle';
  const shown = d.directives.filter((x) => x.status !== 'cancelled').slice(-5);
  if (!open && !waiting) {
    return html`<button class="sheet compose-closed" onClick=${() => setOpen(true)}><span>✎</span> ${t('compose.h')}<span class="muted"> — ${t('compose.short')}</span></button>`;
  }
  return html`<section class="sheet compose">
    <h2>${t('compose.h')}</h2>
    <p>${t('compose.p')}</p>
    ${!d.hooked && html`<p style="color:var(--hold-ink)">${t('compose.nohook')}</p>`}
    ${resting && html`<p>${t('compose.idle')}</p><${ResumeBox} command=${command} copied=${copied} onCopy=${onCopy} />`}
    <textarea ref=${field} placeholder=${t('compose.ph')} aria-label=${t('compose.h')} value=${text} maxlength=${DIRECTIVE_MAX} onInput=${(e) => setText(e.target.value)}></textarea>
    <div class="row"><button class="btn is-primary" disabled=${busy || offline || !text.trim()} onClick=${send}>${t('act.send')}</button>
      ${offline && html`<span class="form-error">${t('offline.held')}</span>`}${error && html`<span class="form-error" role="alert">${error}</span>`}</div>
    ${shown.length > 0 && html`<ul class="directives">
      ${shown.map((x) => html`<li key=${x.id}>
        <span class="when">${ago(x.queuedAt, now)}</span><span class="body" translate=${false}>${x.text}</span>
        <span class=${cx('flag', (x.status === 'pending' || x.status === 'claimed') && 'is-hold', (x.status === 'stale' || x.status === 'undelivered') && 'is-alarm')}>${t(`dir.${x.status}`, { via: x.via || '' })}</span>
        ${x.status === 'pending' && html`<button class="linkish" disabled=${busy || offline} onClick=${() => cancel(x)}>${t('act.cancel')}</button>`}
      </li>`)}
    </ul>`}
  </section>`;
}

function Files({ files, now }) {
  if (!files.length) return html`<p class="muted">${t('files.empty')}</p>`;
  return html`<table class="table"><thead><tr><th>${t('files.path')}</th><th class="num">${t('files.reads')}</th><th class="num">${t('files.edits')}</th><th class="num">${t('files.lines')}</th><th class="num">${t('files.last')}</th></tr></thead>
    <tbody>${files.map((f) => html`<tr key=${f.path}><td class="mono" translate=${false}>${f.path}</td><td class="num">${f.reads || ''}</td><td class="num">${f.edits + f.writes || ''}</td>
      <td class="num">${f.added + f.removed > 0 ? html`<span class="plus">+${f.added}</span> <span class="minus">−${f.removed}</span>` : ''}</td><td class="num muted">${ago(f.last, now)}</td></tr>`)}</tbody></table>`;
}

function Commands({ commands, onRaw }) {
  const [filter, setFilter] = useState('all');
  if (!commands.length) return html`<p class="muted">${t('cmd.empty')}</p>`;
  const verify = commands.filter((c) => VERIFYING.includes(c.category));
  const failed = commands.filter((c) => c.ok === false);
  const rows = filter === 'verify' ? verify : filter === 'failed' ? failed : commands;
  const result = (c) => (c.ok === null ? t(c.background ? 'cmd.bg' : 'cmd.running') : c.ok ? (c.masked ? t('ev.unclear') : t('cmd.ok')) : t('cmd.fail', { n: c.exit }));
  return html`<div>
    <div class="filters">${[['all', commands.length], ['verify', verify.length], ['failed', failed.length]].map(([k, n]) => html`<button class="ghost" aria-pressed=${filter === k} onClick=${() => setFilter(k)}>${t(`cmd.${k}`, { n })}</button>`)}</div>
    <table class="table"><thead><tr><th>${t('cmd.cmd')}</th><th>${t('cmd.kind')}</th><th class="num">${t('cmd.time')}</th><th>${t('cmd.result')}</th>${onRaw && html`<th></th>`}</tr></thead>
      <tbody>${rows.map((c) => html`<tr key=${c.id} class=${cx(c.ok === false && 'is-error')}>
        <td translate=${false}><span class="mono">${legible(c.cmd)}</span>${c.desc && html`<div class="muted">${c.desc}</div>`}</td>
        <td>${c.category !== 'other' ? tOr(`cat.${c.category}`, c.category) : ''}</td><td class="num muted">${dur(c.ms)}</td>
        <td class=${c.ok === false ? 'ev-failing' : c.masked && VERIFYING.includes(c.category) ? 'ev-stale' : ''}>${result(c)}</td>
        ${onRaw && html`<td><button class="linkish" onClick=${() => onRaw(c.line, c.line + 1)}>${t('act.raw')}</button></td>`}</tr>`)}</tbody></table>
  </div>`;
}

const stateClass = (status) => (status === 'running' ? 'ev-verified' : status === 'failed' ? 'ev-failing' : '');

/**
 * Subagents, and the background work that is not one. A workflow run is listed with its state and
 * has its subagents under it: no tool call of the session names those, so without the run they
 * would be a list of strangers. Background work is labelled by its name or, without one, by the label of
 * the call that started it, which may be a command: it is shown as it runs (legible()).
 */
function Agents({ d, now }) {
  const background = Array.isArray(d.background) ? d.background : [];
  const own = d.agents.filter((a) => !a.workflow);
  // Background work that is one of the subagents above is already listed there, as that subagent.
  const runs = background.filter((b) => b.runId || !own.some((a) => a.toolUseId && a.toolUseId === b.toolUseId));
  // Subagents of a run the session's own record does not announce are still shown as a run, under its id.
  const unannounced = [...new Set(d.agents.map((a) => a.workflow).filter((id) => id && !runs.some((b) => b.runId === id)))].map((runId) => ({ runId, label: runId, status: null, startTs: null }));
  if (!d.agents.length && !runs.length) return html`<p class="muted">${t('agents.empty')}</p>`;
  const row = (a) => html`<tr key=${a.toolUseId || a.agentId} class=${cx(a.status === 'failed' && 'is-error')}>
    <td translate=${false}>${a.type}${a.background ? ' ↻' : ''}</td>
    <td translate=${false}>${a.hasTranscript ? html`<a href=${sessionHash(d.id, a.agentId)}>${a.description || a.agentId}</a>` : a.description}</td>
    <td class=${stateClass(a.status)}>${tOr(`agent.${a.status}`, a.status)}</td>
    <td class="num">${a.tools}${a.errors ? html` <span class="minus">!${a.errors}</span>` : ''}</td><td class="muted" translate=${false}>${a.said || ''}</td></tr>`;
  return html`<table class="table"><thead><tr><th>${t('agents.type')}</th><th>${t('agents.what')}</th><th>${t('agents.status')}</th><th class="num">${t('agents.tools')}</th><th>${t('agents.said')}</th></tr></thead>
    ${own.length > 0 && html`<tbody>${own.map(row)}</tbody>`}
    ${[...runs, ...unannounced].map((b) => html`<tbody key=${b.runId || b.taskId} data-run=${b.runId || b.taskId}>
      <tr class="run-head"><th colspan="5" scope="rowgroup">
        <span>${b.runId ? t('run.workflow') : t('run.other')}</span> <b translate=${false}>${legible(b.label)}</b>
        ${b.status && html` <span class=${cx('run-state', stateClass(b.status))}>${tOr(`agent.${b.status}`, b.status)}</span>`}
        ${b.startTs && html` <span>${t('run.since', { t: since(b.startTs, now) })}</span>`}
      </th></tr>
      ${d.agents.filter((a) => b.runId && a.workflow === b.runId).map(row)}
    </tbody>`)}
  </table>`;
}

const Tasks = ({ tasks }) => (tasks.length
  ? html`<ul class="tasklist">${tasks.map((x) => html`<li key=${x.id} class=${x.status}><i class="box"></i><span translate=${false}>${x.status === 'in_progress' ? (x.activeForm || x.subject) : x.subject}</span></li>`)}</ul>`
  : html`<p class="muted">${t('tasks.empty')}</p>`);

const Intents = ({ intents }) => (intents.length
  ? html`<ol class="ledger">${intents.map((i) => html`<li key=${i.line}><span class="n">${i.n}</span><span class="text">${i.queued && html`<span class="flag is-hold" style="margin-right:6px">${t('phase.steer')}</span>`}<span translate=${false}>${i.text}</span></span><span class="muted">${clock(i.ts, true)}</span></li>`)}</ol>`
  : html`<p class="muted">${t('intent.empty')}</p>`);

/**
 * @param {{d:object, now:number, offline:boolean, onChanged:()=>void, onRaw:((from:number,to:number)=>void)|null}} props
 *   offline: the tower does not answer, so nothing that writes is offered · onRaw: null where raw records cannot be fetched (a snapshot)
 */
export function Deck({ d, now, offline, onChanged, onRaw }) {
  const [tab, setTab] = useState('story');
  const [copied, setCopied] = useState(null);        // null until asked · 'copied' · 'failed' (no clipboard here: the line is shown to select by hand)
  const [error, setError] = useState('');
  const line = stripNow(d);
  const state = d.status.state;
  const command = resumeCommand(d.resume);
  const copy = async () => { try { await navigator.clipboard.writeText(command.line); setCopied('copied'); } catch { setCopied('failed'); } };
  const seen = async () => { setError(''); try { await api.seen(d.id); onChanged(); } catch (e) { setError(explain(e)); } };
  // When a turn has ended, the report sits right under the intent: reviewing is comparing the two.
  const lastTurn = d.story.turns.at(-1);
  const report = state === 'your_turn' && lastTurn && lastTurn.final ? lastTurn.final : null;
  const tabs = [['story', d.story.turns.length], ['intent', d.intents.length], ['files', d.files.length], ['commands', d.commands.length], ['agents', d.agents.length], ['tasks', d.tasks.length]];
  return html`<article class=${`deck st-${state}`}>
    <a class="ghost deck-back" href="#/">${t('act.back')}</a>
    <header class="deck-head">
      <div>
        <h1 translate=${false}>${d.title}</h1>
        <div class="deck-meta"><span translate=${false}><b>${d.project}</b>${d.name ? ` / ${d.name}` : ''}</span>${d.branch && html`<span translate=${false}>${d.branch}</span>`}${d.model && html`<span translate=${false}>${d.model}</span>`}<span>${clock(d.startedAt, true)}</span>${d.hooked && html`<span>${t('flag.hook')}</span>`}</div>
      </div>
      ${!isSnapshot && html`<div class="deck-actions">
        ${d.unread && html`<button class="btn" disabled=${offline} onClick=${seen}>${t('act.seen')}</button>`}
        <button class="btn" onClick=${copy}>${t('act.copy')}</button>
      </div>`}
    </header>
    ${copied && html`<div class="resume-row"><${ResumeBox} command=${command} copied=${copied} /></div>`}
    ${error && html`<p class="form-error" role="alert">${error}</p>`}
    <div class="statusline">
      <strong>${t(`state.${state}`)}</strong>
      <span class="grow">${line.tag && html`<b>${line.tag}</b>`} <span translate=${false}>${nowText(line)}</span></span>
      <span class="basis" title=${t(`basis.${d.status.basis}.tip`)}>${t(`basis.${d.status.basis}`)}</span>
      <span class="muted">${state === 'idle' ? since(d.status.since, now) : t('deck.since', { t: ago(d.status.since, now) })}</span>
    </div>
    ${d.error && html`<div class="notice is-alarm" role="status">${t('deck.error')} <span class="mono" translate=${false}>${d.error}</span></div>`}
    ${d.recordErrors > 0 && html`<div class="notice" role="status">${t('deck.records', { n: d.recordErrors })}${d.firstError && html` <span class="mono" translate=${false}>${d.firstError}</span>`}</div>`}
    <${NorthStar} d=${d} offline=${offline} onChanged=${onChanged} />
    ${report && html`<${Report} report=${report} evidence=${d.evidenceDetail} onRaw=${onRaw} />`}
    <${Gauges} d=${d} now=${now} onRaw=${onRaw} />
    ${!isSnapshot && html`<${Compose} d=${d} now=${now} offline=${offline} command=${command} copied=${copied} onCopy=${copy} onChanged=${onChanged} />`}
    <div class="tabs" role="tablist">${tabs.map(([k, n]) => html`<button class="tab" role="tab" aria-selected=${tab === k} onClick=${() => setTab(k)}>${t(`tab.${k}`)}<span class="n">${n}</span></button>`)}</div>
    <div class="tabpanel" role="tabpanel">
      ${tab === 'story' && html`<${Story} turns=${d.story.turns} onRaw=${onRaw} />`}
      ${tab === 'intent' && html`<${Intents} intents=${d.intents} />`}
      ${tab === 'files' && html`<${Files} files=${d.files} now=${now} />`}
      ${tab === 'commands' && html`<${Commands} commands=${d.commands} onRaw=${onRaw} />`}
      ${tab === 'agents' && html`<${Agents} d=${d} now=${now} />`}
      ${tab === 'tasks' && html`<${Tasks} tasks=${d.tasks} />`}
    </div>
  </article>`;
}

export function AgentDeck({ a, parentId, onRaw }) {
  return html`<article class="deck st-working">
    <a class="ghost" href=${sessionHash(parentId)} style="display:inline-block;margin-bottom:10px">${t('agent.back')}</a>
    <header class="deck-head"><div><h1 translate=${false}>${a.title}</h1>
      <div class="deck-meta">${a.type && html`<span translate=${false}><b>${a.type}</b></span>`}${a.model && html`<span translate=${false}>${a.model}</span>`}<span>${clock(a.startedAt, true)}</span><span>${t('turn.tools', { n: a.counts.tools })}</span></div></div></header>
    <div class="tabpanel" style="margin-top:14px"><${Story} turns=${a.story.turns} onRaw=${onRaw} /></div>
  </article>`;
}
