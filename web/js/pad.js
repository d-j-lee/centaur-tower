// A selected session remains the target until the person moves to another.
// The approvals, composer, directive queue and stop are the tower's own.
import { html, cx, useEffect, useLayoutEffect, useMemo, useRef, useState } from './lib.js';
import { api, isSnapshot } from './api.js';
import { t, tOr } from './i18n.js';
import { ago, clock, count, explain, legible, legibleText, marked } from './format.js';
import { stateWords, evidenceLabel, changesWords } from './words.js';
import { navigate, padHash, sessionHash } from './route.js';
import { Icon } from './icons.js';
import { nameText, stripNow } from './rack.js';
import { ApprovalDock, builtInReason, countdown, headWords, holdConfirms } from './approvals.js';
import { restsOn, StopPlace } from './deck.js';
import { NotesCard, PoolCard, QuickCompose, seedCompose, useDraft } from './notes.js';
import { AssistCard } from './assist.js';
import { onModalChange, useModal } from './modal.js';
import { changesSince, departedSince, checkpoint, folderOf, peersOf, needsProof, nextCall, orderedPad, recallPad, sameTarget, targetOf, watchOpen, WATCH_MS } from './pad-model.js';

function PadWatch({ online, onBeat }) {
  const [start, setStart] = useState(null);
  const [left, setLeft] = useState('');
  const beat = useRef(onBeat);
  beat.current = onBeat;
  useEffect(() => {
    if (!start) return;
    const end = () => setStart(null);
    if (!online || document.visibilityState !== 'visible') { end(); return; }
    let previous = -Infinity;
    const update = () => {
      const wall = Date.now();
      const tick = performance.now();
      if (!watchOpen(start, wall, tick) || document.visibilityState !== 'visible') { end(); return; }
      setLeft(countdown(start.wall + WATCH_MS, wall));
      if (tick - previous >= 10000) { previous = tick; beat.current(); }
    };
    update();
    const timer = setInterval(update, 1000);
    document.addEventListener('visibilitychange', end);
    window.addEventListener('pagehide', end);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', end);
      window.removeEventListener('pagehide', end);
    };
  }, [start, online]);
  return html`<button class="pad-watch" aria-pressed=${!!start} disabled=${!online} title=${t('pad.watchTip')}
    onClick=${() => { setLeft('15:00'); setStart(start ? null : { wall: Date.now(), tick: performance.now() }); }}>
    <i></i>${start ? t('pad.endWatch', { left }) : t('pad.watch')}
  </button>`;
}

function Invitation({ offline, onClose }) {
  const box = useRef(null);
  const [request, setRequest] = useState(null);
  const [shown, setShown] = useState(false);
  const [report, setReport] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  useModal(box, onClose);
  const local = location.protocol === 'http:' && location.hostname === '127.0.0.1' && !!location.port;
  useEffect(() => {
    if (!request) return;
    const update = () => {
      const at = Date.now();
      setNow(at);
      if (at >= request.expiresAt || document.hidden) { setRequest(null); setReport(t('pad.fresh')); }
    };
    const timer = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, [request]);
  const make = async () => {
    setBusy(true); setReport('');
    try {
      const made = await api.tickets('page', 'Weave', '/pad');
      if (made.link !== `${location.origin}/#ticket=${made.ticket}&next=%2Fpad` ||
          !/^[\w-]{32}$/.test(made.ticket) || !Number.isFinite(made.expiresAt)) {
        setReport(t('pad.localOnly')); return;
      }
      if (document.hidden) { setReport(t('pad.fresh')); return; }
      setShown(false);
      setNow(Date.now()); setRequest({ link: made.link, expiresAt: made.expiresAt });
    } catch (e) { setReport(explain(e)); } finally { setBusy(false); }
  };
  const copy = async () => {
    if (offline || !request || Date.now() >= request.expiresAt) return;
    try { await navigator.clipboard.writeText(request.link); setReport(t('pad.copied')); }
    catch { setReport(t('pad.manual')); }
  };
  return html`<div class="pad-shade">
    <section class="pad-invite" ref=${box} role="dialog" aria-modal="true" aria-label=${t('pad.pair')} tabindex="-1">
      <div class="pad-line"><h2>${t('pad.pair')}</h2><button class="btn" onClick=${onClose}>${t('act.close')}</button></div>
      <p>${t('pad.pairHow')}</p>
      <p class="pad-warning">${t('pad.pairScope')}</p>
      ${!local ? html`<p>${t('pad.localOnly')}</p>` : request ? html`
        <input type=${shown ? 'text' : 'password'} aria-label=${t('pad.invite')} autocomplete="off" readonly value=${request.link} onFocus=${(e) => e.currentTarget.select()} />
        <div class="pad-line"><b>${t('pad.left', { left: countdown(request.expiresAt, now) })}</b>
        <button class="btn" onClick=${() => setShown(!shown)}>${t(shown ? 'pad.hide' : 'pad.reveal')}</button>
        <button class="btn is-primary pad-copy" disabled=${offline} onClick=${copy}>${t('pad.copy')}</button></div>`
        : html`<button class="btn pad-mint" disabled=${busy || offline} onClick=${make}>${t('pad.mint')}</button>`}
      ${report && html`<p role="status">${report}</p>`}
    </section>
  </div>`;
}

const verdict = (value) => evidenceLabel(value || 'na')[0][1];

function changesOf({ row, change }) {
  if (!change) return '';
  const since = (from, to) => from + ' → ' + to;
  return [
    change.fresh && t('pad.newRow'),
    change.arrived && t('pad.arrived', { n: change.arrived }),
    change.left && t('pad.leftList', { n: change.left }),
    change.state && since(stateWords(change.state), stateWords(row.status.state, row.status.basis)),
    change.evidence && since(verdict(change.evidence), verdict(row.evidence)),
    change.edits && t('pad.edits') + ' +' + count(change.edits),
    change.tools && t('pad.tools') + ' +' + count(change.tools),
    change.pending && t('pad.pending') + (change.pending > 0 ? ' +' : ' ') + count(change.pending),
    change.recounted && t('pad.recounted'),
    change.activity && t('pad.activity'),
  ].filter(Boolean).join(' · ');
}

function Differences({ changed, departed, at, pick, reset, onClose }) {
  const box = useRef(null);
  useModal(box, onClose);
  const title = t('pad.deltaTitle', { at: clock(at, true) });
  return html`<div class="pad-shade">
    <section class="pad-invite pad-differences" ref=${box} role="dialog" aria-modal="true" aria-label=${title} tabindex="-1">
      <div class="pad-line"><h2>${title}</h2><button class="btn" onClick=${onClose}>${t('act.close')}</button></div>
      <p class="pad-muted">${t('pad.deltaHelp')}</p>
      <div class="pad-diff-rows">
        ${changed.map((x) => html`<button class="pad-diff-row" key=${x.row.id} onClick=${() => { onClose(); pick(x.row.id); }}>
          <b translate=${false}>${marked(nameText(x.row) || x.row.id)}</b> <time>${clock(x.row.lastTs)}</time>
          <span>${changesOf(x)}</span>
        </button>`)}
        ${departed.rows > 0 && html`<p class="pad-departed">${t('pad.departed', { n: count(departed.rows), requests: count(departed.requests) })}</p>`}
        ${!changed.length && !departed.rows && html`<p>${t('pad.noDelta')}</p>`}
      </div>
      <button class="btn pad-reset" onClick=${reset}>${t('pad.reset')}</button>
    </section>
  </div>`;
}

function PadRow({ item, now, selected, pick }) {
  const { row, requests } = item;
  const current = item.unlisted ? { ...headWords(requests[0]), tag: t('pad.review') } : stripNow(row, now);
  const label = nameText(row) || row.id;
  const state = row.status.state;
  return html`<button class="pad-row" data-state=${state} data-id=${row.id} aria-pressed=${selected}
    title=${legibleText(label)} onClick=${() => pick(row.id)}>
    <span class="pad-line">
      <b translate=${false}>${marked(label)}</b>
      <time>${requests.length ? countdown(requests[0].deadline, now) : ago(row.lastTs, now)}</time>
    </span>
    <span class="pad-subline"><strong>${current.tag || stateWords(state, row.status.basis)}</strong>
      <span translate=${false}>${current.command ? legible(current.text) : marked(current.text || row.intent || row.title)}</span>
    </span>
    <span class="pad-trace">
      <span class="pad-evidence" data-outcome=${row.evidence}>${item.unlisted ? t('pad.recordOnly') : verdict(row.evidence)}</span>
      ${row.counts?.files > 0 && html`<span>${t('pad.editedFiles', { n: count(row.counts.files) + (row.counts.filesAtLeast ? '+' : '') })}</span>`}
      ${row.directivesPending > 0 && html`<span>${t('pad.pending')} ${count(row.directivesPending)}</span>`}
      ${item.change && html`<i title=${changesOf(item)}>${t('pad.activity')}</i>`}
    </span>
  </button>`;
}

function CallList({ list, selected, now, pick }) {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [find, setFind] = useState(false);
  const waiting = list.filter((x) => x.waiting);
  const proof = list.filter((x) => needsProof(x.row));
  const rows = filter === 'waiting' ? waiting : filter === 'proof' ? proof : list;
  const term = query.trim().toLowerCase();
  const visible = term ? rows.filter(({ row }) => [nameText(row), row.id, row.branch, row.intent].some((s) => s?.toLowerCase().includes(term))) : rows;
  const line = useRef(null);
  useLayoutEffect(() => {
    line.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, filter]);
  const chip = (id, name, n) => html`<button aria-pressed=${filter === id} onClick=${() => setFilter(id)}>${name}<b>${count(n)}</b></button>`;
  return html`<aside class="pad-list" aria-label=${t('pad.sessions')}>
    <div class="pad-filter">
      ${chip('all', t('pad.all'), list.length)}${chip('waiting', t('pad.waiting'), waiting.length)}${chip('proof', t('pad.proof'), proof.length)}
      <button class="pad-find" aria-label=${t('nav.search')} aria-expanded=${find} onClick=${() => { setFind(!find); setQuery(''); }}><${Icon} name="explore" /></button>
    </div>
    ${find && html`<input class="pad-query" type="search" aria-label=${t('nav.search')} placeholder=${t('pad.search')} value=${query} onInput=${(e) => setQuery(e.currentTarget.value)} />`}
    <div ref=${line} class="pad-rows">
      ${visible.map((x) => html`<${PadRow} key=${x.row.id} item=${x} now=${now} selected=${selected === x.row.id} pick=${pick} />`)}
      ${!visible.length && html`<p class="pad-muted">${t('pad.emptyList')}</p>`}
    </div>
  </aside>`;
}

function checkWords(d) {
  const ev = d.evidence ?? {};
  const basis = restsOn(ev);
  const label = verdict(ev.state);
  if (!basis || !ev.editsAfter || ev.state !== 'stale') return label;
  return label + ' · ' + t(basis.counted ? 'ev.editsAfter' : 'ev.editsAfter.min', { n: ev.editsAfter });
}
// Own and delegated rows may refer to the same path. Keep their
// attribution, and use the tower's distinct count instead of adding them.
const edited = (d) => [
  ...(d.files ?? []).filter((f) => f.edits || f.writes),
  ...(d.filesByAgents ?? []).map((f) => ({ ...f, byAgent: true })),
];
const omitted = (d) => Math.max(0, (d.filesTotal ?? 0) - (d.files?.length ?? 0)) +
  Math.max(0, (d.filesByAgentsTotal ?? 0) - (d.filesByAgents?.length ?? 0));
const goalOf = (d) => d.northStarFull?.text || d.story?.last?.prompt || d.intent || d.title;
const goalLabel = (d) => d.northStarFull?.source === 'human' ? t('pad.pinnedGoal') : t('pad.goal');
const items = (d) => d.story?.index ?? [];

function runResult(r) {
  const outcome = r.outcome === 'pass' || r.outcome === 'fail' ? r.outcome : 'masked';
  return [
    t(`ev.check.${outcome}`, { what: tOr(`ev.what.${r.category}`, r.category) }),
    r.elsewhere && t('pad.other'), r.agentId && t('ev.byAgent'),
    r.ts && clock(r.ts),
    outcome !== 'masked' && !r.exitUnsaid && Number.isInteger(r.exit) && t('pad.exit', { n: r.exit }),
  ].filter(Boolean).join(' · ');
}

function Checks({ d, brief = false }) {
  const runs = d.evidence?.runs ?? [];
  const files = edited(d);
  const changes = changesWords(d.counts, d.files);
  const last = d.evidence?.restsOn ?? d.evidence?.last;
  return html`<div class="pad-proof">
    <section><h3><${Icon} name="branch" />${t('pad.changes')}<span title=${changes.tip}>${changes.text}</span></h3>
      ${files.slice(0, brief ? 3 : files.length).map((f) => html`<div class="pad-file">
        <div><code translate=${false}>${legible(f.path)}</code>
          ${f.byAgent && html`<small> ${t('wsv.touched.byAgent')}</small>`}</div>
        ${(f.added || f.removed) ? html`<small>+${count(f.added ?? 0)} −${count(f.removed ?? 0)}</small>` : null}
      </div>`)}
      ${brief && files.length > 3 && html`<small>${t('pad.moreFiles', { n: count(files.length - 3) })}</small>`}
      ${omitted(d) > 0 && html`<p class="pad-muted">${t('pg.files.more', { n: omitted(d) })}</p>`}
      ${changes.tip && !changes.lines && html`<p class="pad-muted">${changes.tip}</p>`}
      ${!files.length && changes.lines && html`<p class="pad-muted">${t(d.counts?.files ? 'pad.filesMissing' : 'pad.noFiles')}</p>`}
    </section>
    <section><h3><${Icon} name="run" />${t('pad.checks')}</h3>
      <strong class="pad-verdict" data-outcome=${d.evidence?.state}>${checkWords(d)}</strong>
      ${(brief ? last ? [last] : [] : runs).map((r) => html`<div class="pad-run">
        <code translate=${false}>${legible(r.cmd || r.check)}</code>
        <small>${runResult(r)}</small>
      </div>`)}
    </section>
  </div>`;
}

function RequestRows({ requests, now, review }) {
  return requests.map((a) => {
    const what = headWords(a);
    const why = builtInReason(a);
    return html`<button class="pad-request" key=${a.id} onClick=${() => review(a)}>
      <b>${what.label || t('pad.review')}</b>
      <span class="pad-cause">
        <span class="pad-why" translate=${why || !a.why ? undefined : false}>${why || (a.why ? legible(a.why) : t('pad.ask'))}</span>
        <span class="pad-command" translate=${false}>${what.command ? legible(what.text) : marked(what.text)}</span>
      </span>
      <time>${countdown(a.deadline, now)}</time><i aria-hidden="true">›</i>
    </button>`;
  });
}

function SameFolder({ row, list, pick, now }) {
  const peers = peersOf(row, list);
  if (!peers.length || isSnapshot) return null;
  const changed = peers.filter((x) => x.change?.edits).length;
  return html`<details class="pad-peers" key=${folderOf(row)}>
    <summary>${t('pad.peers', { n: count(peers.length) })}
      ${changed > 0 && html`<strong> · ${t('pad.peerEdits', { n: count(changed) })}</strong>`}
    </summary>
    <code translate=${false}>${legible(folderOf(row))}</code>
    <p class="pad-muted">${t('pad.peersWhy')}</p>
    ${peers.map((x) => html`<button type="button" class="pad-diff-row pad-peer" key=${x.row.id} onClick=${() => pick(x.row.id)}>
      <b translate=${false}>${marked(nameText(x.row) || x.row.id)}</b> <time>${ago(x.row.lastTs, now)}</time>
      <span translate=${false}>${marked([x.row.branch, x.row.id.slice(0, 8)].filter(Boolean).join(' · '))}</span>
      <span>${stateWords(x.row.status.state, x.row.status.basis)} · ${verdict(x.row.evidence)}</span>
      ${x.change && html`<span>${changesOf(x)}</span>`}
    </button>`)}
  </details>`;
}

function Overview({ d, item, now, review, offline, suggest, onChanged, peers }) {
  const { row, requests } = item;
  const line = stripNow(row, now);
  const goal = goalOf(d);
  const said = row.status.noReport ? '' : row.activity.said;
  const words = line.text || said || (!row.status.noReport && row.activity.task);
  const pct = row.context?.pct;
  const progress = row.taskProgress;
  const latest = items(d).at(-1);
  const note = latest?.prompt;
  const repeated = requests.some((a) => {
    const head = headWords(a).text;
    return words && head && (head.includes(words) || words.includes(head));
  });
  const guidance = { stale: 'pad.suggestStale', failing: 'pad.suggestFail', none: 'pad.suggestNone', unclear: 'pad.suggestUnclear' }[d.evidence?.state];
  return html`<div class="pad-overview">
    <${RequestRows} requests=${requests} now=${now} review=${review} />
    <div class="pad-facts">
      <span>${t('pad.turns')} <b>${count(d.story?.total ?? items(d).length)}</b></span>
      <span>${t('pad.tools')} <b>${count(d.counts?.tools ?? 0)}</b></span>
      <span>${t('pad.pending')} <b>${count(row.directivesPending ?? 0)}</b></span>
      ${progress?.total > 0 && html`<span>${t('pad.tasks')} <b>${progress.done} / ${progress.total}</b></span>`}
      ${row.agents?.total > 0 && html`<span>${t('pad.subagents')} <b>${count(row.agents.total)}</b></span>`}
      ${Number.isFinite(pct) && html`<span>${t('pad.context')} <b>${row.context.exact ? '' : '≈'}${pct}%</b></span>`}
    </div>
    <article class="pad-signal">
      <div class="pad-line"><strong>${repeated ? goalLabel(d) : line.tag || stateWords(row.status.state, row.status.basis)}</strong><time>${clock(row.lastTs, true)}</time></div>
      ${repeated ? html`<p translate=${false}>${marked(goal || note || '—')}</p>`
        : words && html`<p translate=${false}>${line.command ? legible(words) : marked(words)}</p>`}
      ${!requests.length && row.status.state === 'needs_you' && html`<div class="pad-observed">${t('pad.relayed')}</div>`}
      ${!repeated && goal && goal !== words && html`<div class="pad-goal"><b>${goalLabel(d)}</b> <span translate=${false}>${marked(goal)}</span></div>`}
      ${repeated && note && note !== goal && html`<div class="pad-goal"><b>${t('pad.lastPrompt')}</b> <span translate=${false}>${marked(note)}</span></div>`}
      ${said && said !== words && said !== goal && said !== note && html`<div class="pad-goal"><b>${t('pad.recent')}</b> <span translate=${false}>${marked(said)}</span></div>`}
      ${item.change && html`<div class="pad-shift">${changesOf(item)}</div>`}
    </article>
    <${Checks} d=${d} brief />
    ${peers}
    ${!isSnapshot && html`<div class="pad-safety">
      ${guidance && html`<button class="btn pad-suggest" onClick=${() => suggest(t(guidance))}>${t('pad.suggest')}</button>`}
      <${StopPlace} d=${d} now=${now} offline=${offline} onChanged=${onChanged} />
    </div>`}
  </div>`;
}

function Write({ d, now, offline, onChanged, health }) {
  const pane = useRef(null);
  useLayoutEffect(() => { pane.current?.querySelector('textarea')?.focus({ preventScroll: true }); }, [d.id]);
  const prompts = [
    [t('pad.status'), t('pad.askStatus')], [t('pad.plan'), t('pad.askPlan')],
    [t('pad.reproduce'), t('pad.askReproduce')], [t('pad.apply'), t('pad.askApply')],
    [t('pad.counter'), t('pad.askCounter')], [t('pad.verify'), t('pad.askVerify')],
  ];
  return html`<div ref=${pane} class="pad-write">
    <div class="pad-templates">${prompts.map(([label, text]) => html`<button class="pad-template" title=${text}
      onClick=${() => seedCompose(d.id, text)}>${label}</button>`)}</div>
    <${QuickCompose} d=${d} now=${now} offline=${offline} onChanged=${onChanged} turnEnd=${health?.directives ?? null}
      answer=${health?.answer ?? null} pad expanded />
    <div class="pad-thread">
      <b>${goalLabel(d)}</b> <span translate=${false}>${marked(goalOf(d))}</span>
      <div><b>${t('pad.checks')}</b> ${checkWords(d)} · ${t('pad.tools')} ${count(d.counts?.tools ?? 0)}</div>
    </div>
  </div>`;
}

function Handoff({ d, row, now }) {
  // The text on the clipboard must be the text the person read. Do not
  // refresh the preview from subsequent events under a resting finger.
  const create = () => {
    const what = stripNow(row, now);
    const files = edited(d).map((f) => legibleText(f.path) + (f.byAgent ? ' (' + t('wsv.touched.byAgent') + ')' : ''));
    const changes = changesWords(d.counts, d.files);
    const last = d.evidence?.restsOn ?? d.evidence?.last;
    return [
      [nameText(row), row.id, d.branch].filter(Boolean).map(legibleText).join(' · '),
      [stateWords(row.status.state, row.status.basis), clock(row.lastTs, true)].join(' · '),
      goalOf(d) && goalLabel(d) + '  ' + legibleText(goalOf(d)),
      what.text && [what.tag, legibleText(what.text)].filter(Boolean).join('  '),
      [t('pad.changes'), changes.text, files.join(' · ')].filter(Boolean).join('  '),
      omitted(d) > 0 && t('pg.files.more', { n: omitted(d) }),
      [checkWords(d), last && runResult(last), legibleText(last?.cmd || last?.check)].filter(Boolean).join('  '),
    ].filter(Boolean).join('\n');
  };
  const [draft, save] = useDraft(`${d.id}/pad.handoff`, null);
  const [initial, setInitial] = useState(() => ({ text: create(), at: d.lastTs }));
  const { text: brief, at } = draft || initial;
  const [confirm, setConfirm] = useState(false);
  const [report, setReport] = useState('');
  const box = useRef(null);
  const refresh = () => {
    if (draft && !confirm) { setConfirm(true); return; }
    save(null); setInitial({ text: create(), at: d.lastTs }); setConfirm(false); setReport('');
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(brief);
      if (box.current?.value === brief) setReport(t('pad.briefCopied'));
    } catch {
      if (box.current?.value !== brief) return;
      setReport(t('pad.manual')); box.current.select();
    }
  };
  return html`<section class="pad-handoff"><h3>${t('pad.preview')}</h3>
    <p class="pad-muted">${t('pad.briefAt', { at: clock(at, true) })} · ${t('pad.private')}</p>
    <textarea ref=${box} aria-label=${t('pad.preview')} translate=${false} value=${brief}
      onInput=${(e) => { save({ text: e.currentTarget.value, at }); setReport(''); setConfirm(false); }}></textarea>
    <div class="pad-line"><button class="btn" disabled=${!brief.trim()} onClick=${copy}>${t('pad.briefCopy')}</button>
      <span role="status">${report}</span>
      ${!confirm && html`<button class="btn" onClick=${refresh}>${t('pad.regenerate')}</button>`}</div>
    ${confirm && html`<div class="pad-line pad-warning">${t('pad.replaced')}
      <button class="btn" onClick=${() => setConfirm(false)}>${t('pad.keep')}</button>
      <button class="btn" onClick=${refresh}>${t('pad.replace')}</button></div>`}
  </section>`;
}

function History({ d }) {
  const last = [...items(d)].reverse();
  return html`<div class="pad-history"><${Checks} d=${d} />
    <h3>${t('pad.log')}</h3>
    ${last.map((item) => html`<details key=${item.n}>
      <summary><time>${clock(item.start)}</time> <b>${item.n}</b> <span translate=${false}>${marked(item.prompt || item.final?.text || '—')}</span></summary>
      ${(item.phases ?? []).map((p) => html`<p translate=${false}>${marked(p.title)}</p>`)}
      ${item.final?.text && html`<p translate=${false}>${marked(item.final.text)}</p>`}
    </details>`)}
  </div>`;
}

function Work({ item, visit, selected, detail, list, overview, health, now, offline, pick, onChanged, onDecide, news, assisted }) {
  const [page, setPage] = useState({ id: null });
  const [receipt, setReceipt] = useState(null);
  const pane = useRef(null);
  const current = page.id === selected && page.visit === visit ? page.kind : 'overview';
  const target = current === 'review' ? page.target : null;
  const held = target && (overview.approvals ?? []).find((a) => sameTarget(target, a, now));
  const row = item?.row;
  const requests = item?.requests ?? [];
  const d = detail && !detail.missing && !detail.unloaded && row && !item.unlisted ? detail : null;
  const next = nextCall(list, selected);
  const missing = !item || detail?.missing || detail?.unloaded;
  const show = (kind, a = null) => {
    if (!row) return;
    setPage({ id: row.id, kind, visit, target: targetOf(a) });
  };
  useLayoutEffect(() => {
    const body = pane.current;
    if (body) body.scrollTop = 0;
    holdConfirms();
    if (!body) return;
    // Split windows and the on-screen keyboard can shrink the pane, the
    // outer viewport, or both. Keep the field and IME selection in place.
    const viewport = window.visualViewport ?? window;
    const fit = () => {
      const input = document.activeElement;
      if (!body.contains(input) || !input.matches('textarea, input:not([type]), input[type=text]')) return;
      const box = body.getBoundingClientRect();
      const field = input.getBoundingClientRect();
      if (field.bottom > box.bottom || field.top < box.top)
        body.scrollTop += field.top - box.top - 6;
      const visible = input.getBoundingClientRect();
      const top = window.visualViewport?.offsetTop ?? 0;
      if (visible.top < top || visible.bottom > top + (window.visualViewport?.height ?? window.innerHeight))
        input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(body);
    viewport.addEventListener('resize', fit);
    return () => {
      observer.disconnect();
      viewport.removeEventListener('resize', fit);
    };
  }, [current, selected, target?.id]);
  const review = (a) => show('review', a);
  const decide = async (id, ...args) => {
    if (!sameTarget(target, held, Date.now()) || id !== held?.id || selected !== held.sessionId || offline || document.hidden)
      throw new Error(t('pad.changed'));
    await onDecide(id, ...args);
    setReceipt(id);
  };
  const key = (kind, label, icon, run, disabled = !d) => html`<button data-pad=${kind} disabled=${disabled}
    key=${kind + (kind === 'next' ? next : kind === 'review' ? requests[0]?.id : selected)} aria-pressed=${kind === 'next' ? undefined : current === kind}
    onClick=${run}><${Icon} name=${icon} /><span>${label}</span></button>`;
  const active = row ? nameText(row) : '';
  const peers = d && html`<${SameFolder} key=${row.id} row=${row} list=${list} pick=${pick} now=${now} />`;
  return html`<main class="pad-work" data-state=${row?.status.state}>
    <div class="pad-heading">
      <div>
        <h2 translate=${false}>${marked(active || selected || '—')}</h2>
        ${row && html`<div class="pad-context">
          <strong>${stateWords(row.status.state, row.status.basis)}</strong>
          <span translate=${false}>${marked([row.branch, row.model, row.id.slice(0, 8)].filter(Boolean).join(' · '))}</span>
        </div>`}
      </div>
      ${row && !item.unlisted && html`<a class="pad-detail" href=${sessionHash(row.id)}>${t('pad.full')} ↗</a>`}
    </div>
    <div class="pad-pane" ref=${pane}>
      ${item?.unlisted && current !== 'review' && html`<div class="pad-overview">
        <${RequestRows} requests=${requests} now=${now} review=${review} />
        <p class="pad-unknown pad-warning">${t('pad.unlisted')}</p>
      </div>`}
      ${!d && !item?.unlisted && current !== 'review' && html`<p class="pad-muted">${t(!list.length ? 'pad.empty' : missing ? 'pad.gone' : 'pad.loading')}</p>`}
      ${d && current === 'overview' && html`<${Overview} key=${d.id} d=${d} item=${item} now=${now} peers=${peers}
        suggest=${(text) => { seedCompose(d.id, text); show('write'); }}
        review=${review} offline=${offline} onChanged=${onChanged} />`}
      ${current === 'review' && html`<div class="pad-choice">
        ${requests.length > 1 && requests.map((a) => {
          const what = headWords(a);
          return html`<button class="btn" key=${a.id} aria-pressed=${a.id === target?.id} onClick=${() => review(a)}>
            <b>${what.label || t('pad.review')} · <bdi translate=${false}>${a.id.slice(-6)}</bdi></b>
            <span translate=${false}>${what.command ? legible(what.text) : marked(what.text)}</span>
            <time>${countdown(a.deadline, now)}</time>
          </button>`;
        })}
        ${(!held || receipt === target?.id) && html`<p role="status" class="pad-warning">${receipt && receipt === target?.id ? t('pad.recorded') : t('pad.changed')}</p>`}
      </div>`}
      <${ApprovalDock} approvals=${overview.approvals} sessions=${overview.sessions} now=${now}
        target=${target} approveGrants=${health?.gate?.approveGrants === true} offline=${offline || !held} onDecide=${decide} />
      ${d && current === 'review' && held && html`<section class="pad-related">
        <h3>${t('pad.rules')}</h3><${Checks} d=${d} brief />${peers}
      </section>`}
      ${d && current === 'write' && !isSnapshot && html`<${Write} key=${d.id} d=${d} now=${now} offline=${offline} onChanged=${onChanged} health=${health} />`}
      ${d && current === 'history' && html`<${History} key=${d.id} d=${d} />`}
      ${d && current === 'handoff' && html`<${Handoff} key=${d.id} d=${d} row=${row} now=${now} />`}
      ${d && current === 'tools' && !isSnapshot && html`<div class="pad-utils" key=${d.id}>
        <${AssistCard} d=${d} assisted=${assisted} health=${health} offline=${offline} />
        <${PoolCard} d=${d} offline=${offline} news=${news.pool} />
        <${NotesCard} d=${d} offline=${offline} now=${now} news=${news.notes} />
        <${QuickCompose} d=${d} now=${now} offline=${offline} onChanged=${onChanged} turnEnd=${health?.directives ?? null}
          answer=${health?.answer ?? null} pad />
      </div>`}
    </div>
    <nav class="pad-keys" aria-label=${t('pad.keys')}>
      ${key('overview', t('pad.overview'), 'plan', () => show('overview'), !row)}
      ${key('history', t('pad.history'), 'branch', () => show('history'))}
      ${!isSnapshot && key('tools', t('pad.ai'), 'skill', () => show('tools'))}
      ${key('handoff', t('pad.handoff'), 'delegate', () => show('handoff'))}
      ${!isSnapshot && key('write', t('pad.write'), 'edit', () => show('write'))}
      ${!isSnapshot && key('review', requests.length ? t('pad.reviewN', { n: requests.length }) : t('pad.review'),
        'unchecked', () => review(requests[0]), requests.length === 0)}
      ${key('next', t('pad.next'), 'your_turn', () => pick(next), !next)}
    </nav>
  </main>`;
}

// A touch can produce a click after the window has been hidden and shown,
// even seconds later. Only a fresh pointer press can start another pointer
// action. Keyboard and assistive clicks have no pointer type or click count.
function useTabletPress(id, live) {
  useLayoutEffect(() => {
    // Touch, pen and mouse may all have a primary pointer at once.
    let presses = new WeakMap();
    const control = (e) => e.target.closest?.('button, a, summary');
    let space = null;
    let released = null;
    const interrupt = () => { presses = new WeakMap(); space = null; };
    const unsubscribe = onModalChange(interrupt);
    const leave = () => { interrupt(); holdConfirms(); };
    // Enter acts on press. Space acts on release, and preventing its keyup
    // leaves the button visibly pressed in Chromium. Let it release, but
    // discard the native click that goes with this interrupted keyup.
    const key = (e) => {
      if ((e.key !== ' ' && e.key !== 'Enter') || e.target?.tagName !== 'BUTTON') return;
      const composing = e.isComposing || e.keyCode === 229;
      if (e.type === 'keydown') {
        if (e.repeat || document.hidden || composing) {
          e.preventDefault();
          e.stopPropagation();
        } else {
          released = null; // A fresh key need not wait for a timer.
          if (e.key === ' ') space = e.target;
        }
      } else if (e.key === ' ') {
        if (document.hidden || space !== e.target || composing) {
          released = e.target;
          setTimeout(() => { released = null; }, 0);
        }
        space = null;
      }
    };
    const start = (e) => {
      const button = control(e);
      if (button && e.isPrimary && e.button === 0 && !document.hidden) presses.set(button, e.pointerId);
    };
    const cancel = (e) => {
      const button = control(e);
      if (button && presses.get(button) === e.pointerId) presses.delete(button);
    };
    const finish = (e) => {
      const button = control(e);
      const held = e.isTrusted && released === e.target && !e.pointerType && !e.detail;
      // Older browsers can deliver a MouseEvent click without pointerId.
      const pointer = button && (e.pointerType || e.detail > 0);
      const fresh = pointer && presses.has(button) && (!e.pointerType || presses.get(button) === e.pointerId);
      if (fresh) presses.delete(button);
      if (document.hidden || held || (pointer && !fresh)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('visibilitychange', leave);
    window.addEventListener('blur', interrupt);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', key, true);
    window.addEventListener('pointerdown', start, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('click', finish, true);
    return () => {
      document.removeEventListener('visibilitychange', leave);
      unsubscribe();
      window.removeEventListener('blur', interrupt);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', key, true);
      window.removeEventListener('pointerdown', start, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('click', finish, true);
    };
  }, [id, live]); // A reconnected session needs a fresh press too.
}

// Full records reached from the tablet keep one path for a decision. The link
// and the host still count all waiting sessions, even a request without a row.
export function PadReturn({ id, live, overview, onWaiting }) {
  useTabletPress(id, live);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (isSnapshot || !overview.approvals?.length) return;
    const update = () => setNow(Date.now());
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [overview]);
  const waiting = isSnapshot ? 0 : orderedPad(overview.sessions, overview.approvals, now).filter((x) => x.waiting).length;
  useLayoutEffect(() => { onWaiting(waiting); }, [waiting]);
  return html`<a class="brand pad-return" title=${isSnapshot ? '' : t('pad.returnTip')} href=${padHash(id)}>
    ‹ ${t('pad.title')}${waiting > 0 ? ' (' + count(waiting) + ')' : ''}
  </a>`;
}

export function Pad({ route, overview, padMark, account, onWaiting, detail, health, banners, updatedAt, offline, link, onChanged, onWatch, onDecide, onClients, news, assisted, onLang, lang, view }) {
  const [now, setNow] = useState(isSnapshot ? overview.generatedAt : Date.now());
  const [visit, setVisit] = useState(0);
  const [delta, setDelta] = useState(false);
  const [invite, setInvite] = useState(false);
  const live = !isSnapshot && !offline && link === 'live' && !!health;
  const demo = health?.demo === true;
  const status = isSnapshot ? (demo ? t('pad.example') : t('live.snapshot'))
    : live ? (demo ? t('pad.demo') : t('live.on')) : offline ? t('live.off')
    : health === false ? t('pad.unknown') : t('live.connecting');
  useEffect(() => {
    if (isSnapshot) return;
    const update = () => setNow(Date.now());
    const ticker = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => { clearInterval(ticker); document.removeEventListener('visibilitychange', update); };
  }, []);
  const tick = Math.floor(now / 1000);
  const rows = useMemo(() => orderedPad(overview.sessions, isSnapshot ? [] : overview.approvals, now), [overview, tick]);
  if (!isSnapshot && !padMark.current) padMark.current = checkpoint(rows, updatedAt || now);
  const list = rows.map((x) => ({ ...x, change: changesSince(x, padMark.current) }));
  const changed = list.filter((x) => x.change);
  const departed = departedSince(list, padMark.current);
  const different = changed.length + departed.rows;
  const waiting = list.filter((x) => x.waiting).length;
  useLayoutEffect(() => { onWaiting(waiting); }, [waiting]);
  const reset = () => { padMark.current = checkpoint(rows, Date.now()); setDelta(false); };
  const selected = recallPad(route.id, list);
  useTabletPress(selected, live);
  const item = list.find((x) => x.row.id === selected);
  const pick = (id) => { if (id) { setVisit((v) => v + 1); navigate(padHash(id)); } };
  useLayoutEffect(() => {
    if (!route.id && selected) navigate(padHash(selected), true);
  }, [route.id, selected]);
  return html`<div class="pad-console">
    <header class="pad-top">
      <a href="#/" class="pad-home" title=${t('nav.board')}>Centaur <b>Tower</b></a>
      <span class=${cx('pad-state', live && 'pad-online', demo && 'pad-demo')}>${status}
        ${!isSnapshot && updatedAt > 0 && html`<time> ${clock(updatedAt)}</time>`}</span>
      ${!isSnapshot && html`<${PadWatch} online=${live} onBeat=${onWatch} />`}
      ${!isSnapshot && html`<button class="pad-delta" data-new=${different > 0 ? 'yes' : 'no'} onClick=${() => setDelta(true)}>
        ${t('pad.delta', { n: count(different) })}
      </button>`}
      <div class="pad-totals">
        <span>${t('pad.running')} <b>${count(list.filter((x) => x.row.status.state === 'working').length)}</b></span>
        <span>${t('pad.failed')} <b>${count(list.filter((x) => x.row.evidence === 'failing').length)}</b></span>
        <span>${t('pad.queue')} <b>${count(list.reduce((n, x) => n + (x.row.directivesPending ?? 0), 0))}</b></span>
      </div>
      <div class="pad-options">
        ${!isSnapshot && html`<button class="pad-pair" onClick=${() => setInvite(true)}>${t('pad.pair')}</button>
          <button class="pad-clients" onClick=${onClients}>${t('pad.clients')}</button>`}
        ${view}
        <button class="pad-lang" onClick=${onLang} lang=${lang === 'ko' ? 'en' : 'ko'} translate=${false}>${t('nav.lang')}</button>
      </div>
    </header>
    <div class="pad-notices">
      ${account && html`<details class="pad-limits"><summary>${legibleText(account.split('\n')[0])}</summary><div>${legibleText(account)}</div></details>`}
      ${banners}
    </div>
    <div class="pad-body">
      <${CallList} list=${list} selected=${selected} now=${now} pick=${pick} />
      <${Work} visit=${visit} item=${item} selected=${selected} detail=${detail} list=${list} overview=${overview} health=${health} now=${now}
        offline=${!live} pick=${pick} onChanged=${onChanged} onDecide=${onDecide} news=${news} assisted=${assisted} />
    </div>
    ${!isSnapshot && html`<footer class="pad-bottom">${t('pad.watchTip')}</footer>`}
    ${delta && html`<${Differences} changed=${changed} departed=${departed} at=${padMark.current.at} pick=${pick} reset=${reset} onClose=${() => setDelta(false)} />`}
    ${invite && html`<${Invitation} offline=${!live} onClose=${() => setInvite(false)} />`}
  </div>`;
}
