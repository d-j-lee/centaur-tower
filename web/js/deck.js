// The deck: one session in full — what it was asked, where it stands, what it changed, and the
// controls for stepping in.
import { html, cx, useEffect, useState } from './lib.js';
import { t } from './i18n.js';
import { ago, clock, compact, dur } from './format.js';
import { api, isSnapshot } from './api.js';
import { Fuel, stripNow } from './rack.js';
import { Story } from './story.js';
import { ApprovalCard } from './briefing.js';
import { navigate } from './route.js';

const VERIFYING = ['test', 'typecheck', 'lint', 'build'];

function NorthStar({ d, onChanged }) {
  const pin = d.northStarFull;
  const [editing, setEditing] = useState(false);
  const [full, setFull] = useState(false);
  const [text, setText] = useState('');
  const save = async () => { await api.northStar(d.id, text); setEditing(false); onChanged(); };
  return html`<section class="sheet north">
    <div class="north-label" title=${t('deck.north.tip')}><b>${t('deck.north')}</b>
      ${pin && html`<span>${t(pin.source === 'human' ? 'deck.north.human' : 'deck.north.first')}</span>`}
      ${!isSnapshot && !editing && html`<button class="linkish" style="margin-left:auto" onClick=${() => { setText(pin ? pin.text : ''); setEditing(true); }}>${t('act.edit')}</button>`}
    </div>
    ${editing
      ? html`<textarea value=${text} onInput=${(e) => setText(e.target.value)} maxlength="2000"></textarea>
          <div class="row"><button class="btn is-primary" disabled=${!text.trim()} onClick=${save}>${t('act.save')}</button><button class="btn" onClick=${() => setEditing(false)}>${t('act.cancel')}</button></div>`
      : html`<p class=${cx('north-text', !full && 'is-clamped')}>${pin ? pin.text : '—'}</p>
          ${pin && pin.text.length > 360 && html`<button class="linkish" onClick=${() => setFull(!full)}>${full ? t('act.less') : t('act.more')}</button>`}`}
  </section>`;
}

function Report({ report, evidence, onRaw }) {
  const [full, setFull] = useState(false);
  return html`<section class="report is-top">
    <div class="report-label">${t('report.label')}
      <span class=${`ev-${evidence.state}`} title=${evidence.state === 'unclear' ? t('ev.unclear.tip') : t('ev.tip')}>${t('g.evidence')}: ${t(`ev.${evidence.state}`)}</span>
      ${onRaw && html`<button class="linkish" onClick=${() => onRaw(report.line, report.line)}>${t('act.raw')}</button>`}</div>
    <div class=${cx('report-text', !full && 'is-clamped')}>${report.text}</div>
    ${report.text.length > 420 && html`<button class="linkish" onClick=${() => setFull(!full)}>${full ? t('act.less') : t('act.more')}</button>`}
  </section>`;
}

function Gauges({ d }) {
  const ev = d.evidenceDetail;
  const lines = d.files.reduce((a, f) => ({ added: a.added + f.added, removed: a.removed + f.removed }), { added: 0, removed: 0 });
  const tp = d.taskProgress;
  return html`<dl class="gauges">
    <div class="gauge"><dt>${t('g.context')}</dt><dd>${d.context.pct}% <${Fuel} pct=${d.context.pct} bare=${true} /><small>${t('g.context.of', { used: compact(d.context.tokens), window: compact(d.context.window) })}</small></dd></div>
    <div class="gauge" title=${ev.state === 'unclear' ? t('ev.unclear.tip') : t('ev.tip')}><dt>${t('g.evidence')}</dt><dd class=${`ev-${ev.state}`}>${t(`ev.${ev.state}`)}
      ${ev.last && html`<small>${t('ev.last')}: <span class="mono">${ev.last.cmd.slice(0, 40)}</span>${ev.editsAfter > 0 ? ` · ${t('ev.editsAfter', { n: ev.editsAfter })}` : ''}</small>`}</dd></div>
    ${tp.total > 0 && html`<div class="gauge"><dt>${t('g.tasks')}</dt><dd>${tp.done}/${tp.total}
      ${tp.total <= 12 && html`<span class="pips">${d.tasks.map((x) => html`<i class=${x.status === 'completed' ? 'done' : x.status === 'in_progress' ? 'now' : ''}></i>`)}</span>`}
      ${tp.active && html`<small>${tp.active}</small>`}</dd></div>`}
    <div class="gauge"><dt>${t('g.changes')}</dt><dd>${t('g.changes.v', { files: d.counts.files })}<small><span class="plus">+${lines.added}</span> <span class="minus">−${lines.removed}</span></small></dd></div>
    ${d.agents.length > 0 && html`<div class="gauge"><dt>${t('g.agents')}</dt><dd>${t('g.agents.v', { run: d.agents.filter((a) => a.status === 'running').length, total: d.agents.length })}</dd></div>`}
    ${d.cost && html`<div class="gauge" title=${t('g.cost.tip')}><dt>${t('g.cost')}</dt><dd>${`$${d.cost.usd.toFixed(2)}`}</dd></div>`}
    <div class="gauge"><dt>${t('g.errors')}</dt><dd>${d.counts.errors}<small>/ ${d.counts.tools}</small></dd></div>
  </dl>`;
}

function Compose({ d, now, onChanged }) {
  const waiting = d.directives.some((x) => x.status === 'pending' || x.status === 'claimed');
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async () => {
    setBusy(true); setError('');
    try { await api.directive(d.id, text); setText(''); onChanged(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const cancel = async (id) => { await api.cancelDirective(d.id, id); onChanged(); };
  const resting = d.status.state === 'your_turn' || d.status.state === 'idle';
  const shown = d.directives.filter((x) => x.status !== 'cancelled').slice(-5);
  if (!open && !waiting) {
    return html`<button class="sheet compose-closed" onClick=${() => setOpen(true)}><span>✎</span> ${t('compose.h')}<span class="muted"> — ${t('compose.short')}</span></button>`;
  }
  return html`<section class="sheet compose">
    <h2>${t('compose.h')}</h2>
    <p>${t('compose.p')}</p>
    ${!d.hooked && html`<p style="color:var(--hold-ink)">${t('compose.nohook')}</p>`}
    ${resting && html`<p>${t('compose.idle')}</p><code class="cmd" style="margin-top:6px">${d.resume.cwd ? `cd ${d.resume.cwd} && ` : ''}${d.resume.command}</code>`}
    <textarea placeholder=${t('compose.ph')} value=${text} maxlength="4000" onInput=${(e) => setText(e.target.value)}></textarea>
    <div class="row"><button class="btn is-primary" disabled=${busy || !text.trim()} onClick=${send}>${t('act.send')}</button>${error && html`<span style="color:var(--alarm)">${error}</span>`}</div>
    ${shown.length > 0 && html`<ul class="directives">
      ${shown.map((x) => html`<li key=${x.id}>
        <span class="when">${ago(x.queuedAt, now)}</span><span class="body">${x.text}</span>
        <span class=${cx('flag', (x.status === 'pending' || x.status === 'claimed') && 'is-hold', (x.status === 'stale' || x.status === 'undelivered') && 'is-alarm')}>${t(`dir.${x.status}`, { via: x.via || '' })}</span>
        ${x.status === 'pending' && html`<button class="linkish" onClick=${() => cancel(x.id)}>${t('act.cancel')}</button>`}
      </li>`)}
    </ul>`}
  </section>`;
}

function Files({ files, now }) {
  if (!files.length) return html`<p class="muted">${t('files.empty')}</p>`;
  return html`<table class="table"><thead><tr><th>${t('files.path')}</th><th class="num">${t('files.reads')}</th><th class="num">${t('files.edits')}</th><th class="num">${t('files.lines')}</th><th class="num">${t('files.last')}</th></tr></thead>
    <tbody>${files.map((f) => html`<tr key=${f.path}><td class="mono">${f.path}</td><td class="num">${f.reads || ''}</td><td class="num">${f.edits + f.writes || ''}</td>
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
    <table class="table"><thead><tr><th>${t('cmd.cmd')}</th><th>${t('cmd.kind')}</th><th class="num">${t('cmd.time')}</th><th>${t('cmd.result')}</th><th></th></tr></thead>
      <tbody>${rows.map((c) => html`<tr key=${c.id} class=${cx(c.ok === false && 'is-error')}>
        <td><span class="mono">${c.cmd}</span>${c.desc && html`<div class="muted">${c.desc}</div>`}</td>
        <td>${c.category !== 'other' ? t(`cat.${c.category}`) : ''}</td><td class="num muted">${dur(c.ms)}</td>
        <td class=${c.ok === false ? 'ev-failing' : c.masked && VERIFYING.includes(c.category) ? 'ev-stale' : ''}>${result(c)}</td>
        <td>${onRaw && html`<button class="linkish" onClick=${() => onRaw(c.line, c.line + 1)}>${t('act.raw')}</button>`}</td></tr>`)}</tbody></table>
  </div>`;
}

function Agents({ d }) {
  if (!d.agents.length) return html`<p class="muted">${t('agents.empty')}</p>`;
  return html`<table class="table"><thead><tr><th>${t('agents.type')}</th><th>${t('agents.what')}</th><th>${t('agents.status')}</th><th class="num">${t('agents.tools')}</th><th>${t('agents.said')}</th></tr></thead>
    <tbody>${d.agents.map((a) => html`<tr key=${a.toolUseId || a.agentId} class=${cx(a.hasTranscript && 'clickable', a.status === 'failed' && 'is-error')} onClick=${() => { if (a.hasTranscript) navigate(`#/s/${d.id}/a/${a.agentId}`); }}>
      <td>${a.type}${a.background ? ' ↻' : ''}</td><td>${a.description}</td>
      <td class=${a.status === 'running' ? 'ev-verified' : a.status === 'failed' ? 'ev-failing' : ''}>${t(`agent.${a.status}`)}</td>
      <td class="num">${a.tools}${a.errors ? html` <span class="minus">!${a.errors}</span>` : ''}</td><td class="muted">${a.said || ''}</td></tr>`)}</tbody></table>`;
}

const Tasks = ({ tasks }) => (tasks.length
  ? html`<ul class="tasklist">${tasks.map((x) => html`<li key=${x.id} class=${x.status}><i class="box"></i><span>${x.status === 'in_progress' ? (x.activeForm || x.subject) : x.subject}</span></li>`)}</ul>`
  : html`<p class="muted">${t('tasks.empty')}</p>`);

const Intents = ({ intents }) => (intents.length
  ? html`<ol class="ledger">${intents.map((i) => html`<li key=${i.line}><span class="n">${i.n}</span><span class="text">${i.queued && html`<span class="flag is-hold" style="margin-right:6px">${t('phase.steer')}</span>`}${i.text}</span><span class="muted">${clock(i.ts, true)}</span></li>`)}</ol>`
  : html`<p class="muted">${t('intent.empty')}</p>`);

export function Deck({ d, now, onChanged, onRaw, onDecide }) {
  const [tab, setTab] = useState('story');
  useEffect(() => { setTab('story'); }, [d.id]);
  const [copied, setCopied] = useState(false);
  const line = stripNow(d);
  const state = d.status.state;
  const copy = async () => { try { await navigator.clipboard.writeText(`${d.resume.cwd ? `cd ${d.resume.cwd} && ` : ''}${d.resume.command}`); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable */ } };
  const seen = async () => { await api.seen(d.id); onChanged(); };
  // When a turn has ended, the report sits right under the intent: reviewing is comparing the two.
  const lastTurn = d.story.turns.at(-1);
  const report = state === 'your_turn' && lastTurn && lastTurn.final ? lastTurn.final : null;
  const tabs = [['story', d.story.turns.length], ['intent', d.intents.length], ['files', d.files.length], ['commands', d.commands.length], ['agents', d.agents.length], ['tasks', d.tasks.length]];
  return html`<article class=${`deck st-${state}`}>
    <a class="ghost deck-back" href="#/">${t('act.back')}</a>
    <header class="deck-head">
      <div>
        <h1>${d.title}</h1>
        <div class="deck-meta"><span><b>${d.project}</b>${d.name ? ` / ${d.name}` : ''}</span>${d.branch && html`<span>${d.branch}</span>`}${d.model && html`<span>${d.model}</span>`}<span>${clock(d.startedAt, true)}</span>${d.hooked && html`<span>${t('flag.hook')}</span>`}</div>
      </div>
      ${!isSnapshot && html`<div class="deck-actions">
        ${d.unread && html`<button class="btn" onClick=${seen}>${t('act.seen')}</button>`}
        <button class="btn" onClick=${copy}>${copied ? t('act.copied') : t('act.copy')}</button>
      </div>`}
    </header>
    <div class="statusline">
      <strong>${t(`state.${state}`)}</strong>
      <span class="grow">${line.tag && html`<b>${line.tag}</b>`} ${line.text}</span>
      <span class="basis" title=${t(`basis.${d.status.basis}.tip`)}>${t(`basis.${d.status.basis}`)}</span>
      <span class="muted">${state === 'idle' ? t('deck.ago', { t: ago(d.status.since, now) }) : t('deck.since', { t: ago(d.status.since, now) })}</span>
    </div>
    ${d.approvals.map((a) => html`<${ApprovalCard} key=${a.id} a=${a} now=${now} onDecide=${onDecide} />`)}
    <${NorthStar} d=${d} onChanged=${onChanged} />
    ${report && html`<${Report} report=${report} evidence=${d.evidenceDetail} onRaw=${onRaw} />`}
    <${Gauges} d=${d} />
    ${!isSnapshot && html`<${Compose} d=${d} now=${now} onChanged=${onChanged} />`}
    <div class="tabs" role="tablist">${tabs.map(([k, n]) => html`<button class="tab" role="tab" aria-selected=${tab === k} onClick=${() => setTab(k)}>${t(`tab.${k}`)}<span class="n">${n}</span></button>`)}</div>
    <div class="tabpanel" role="tabpanel">
      ${tab === 'story' && html`<${Story} turns=${d.story.turns} onRaw=${onRaw} />`}
      ${tab === 'intent' && html`<${Intents} intents=${d.intents} />`}
      ${tab === 'files' && html`<${Files} files=${d.files} now=${now} />`}
      ${tab === 'commands' && html`<${Commands} commands=${d.commands} onRaw=${onRaw} />`}
      ${tab === 'agents' && html`<${Agents} d=${d} />`}
      ${tab === 'tasks' && html`<${Tasks} tasks=${d.tasks} />`}
    </div>
  </article>`;
}

export function AgentDeck({ a, parentId, onRaw }) {
  return html`<article class="deck st-working">
    <a class="ghost" href=${`#/s/${parentId}`} style="display:inline-block;margin-bottom:10px">${t('agent.back')}</a>
    <header class="deck-head"><div><h1>${a.title}</h1>
      <div class="deck-meta">${a.type && html`<span><b>${a.type}</b></span>`}${a.model && html`<span>${a.model}</span>`}<span>${clock(a.startedAt, true)}</span><span>${t('turn.tools', { n: a.counts.tools })}</span></div></div></header>
    <div class="tabpanel" style="margin-top:14px"><${Story} turns=${a.story.turns} onRaw=${onRaw} /></div>
  </article>`;
}
