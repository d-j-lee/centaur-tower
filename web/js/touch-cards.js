// A card always answers two different questions: what is this session for, and what needs a look now?
import { html } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, clock, dur, marked, legible } from './format.js';
import { stripState, stripNow, nameText, nowText, Fuel, stopFlag, directiveFlag } from './rack.js';
import { changesWords, contextLevelOf, signalWords } from './words.js';
import { kindOf, KIND_WORD } from './approvals.js';
import { Icon } from './touch-icons.js';
import { PROMPTS, nudgeOf } from './touch-model.js';

export const titleOf = c => c.project?.label || nameText(c.row) || c.row?.id || t('touch.untitled');
export const inkOf = c => c.unreached ? 'alarm' : c.lane === 'decide' ? 'hold' : c.lane === 'check' ? 'alarm' : c.report ? 'land' : c.working ? 'air' : 'park';
export const remaining = (until, now) => t('touch.due', { s: dur(Math.max(0, until - now)) });

const requestName = a => {
  const kind = kindOf(a);
  return kind && kind !== 'gate' ? t(KIND_WORD[kind]) : t('touch.permission');
};
const askHead = a => a.head || tOr(`gate.why.${a.rule}`, a.why) || a.tool || '';
const taskName = s => s.northStar || s.title || s.intent || s.activity?.task || t('touch.untitled');
const state = c => c.expired ? t('touch.elapsed') : c.project ? phase(c.project) : stripState(c.row);
const phase = p => t(`touch.phase.${p.phase}`);
const activity = p => t(`touch.key.${p.activity}`);
const signal = p => p.signal ? t(`touch.signal.${p.signal}`) : activity(p);

function priority(c, now) {
  const { row: s, project: p } = c;
  if (p) return { tag: signal(p), text: p.signal ? activity(p) : phase(p), count: p.more, local: true };
  if (c.unreached) return { tag: '!', text: t('stop.unreached.row'), count: c.asks.length, local: true };
  if (c.expired) return { tag: t('touch.elapsed'), text: t('touch.checkSource'), local: true };
  const a = c.asks[0];
  if (a) return { tag: requestName(a), text: askHead(a), command: kindOf(a) === 'gate', count: c.asks.length - 1 };
  if (s.error) return { tag: t('strip.error'), text: String(s.error) };
  const line = stripNow(s, now);
  // Keep the activity and its own verb together. Previous failures belong in the facts.
  const tag = line.tag || stripState(s);
  return { ...line, tag, count: Math.max(0, c.attention.length - 1) };
}

const provider = p => p.provider === 'codex' ? 'Codex' : 'Claude';

// Use spare height for the reason or the current task. Never invent a file count from a missing one.
function clue(c, line) {
  const { row: s, asks } = c;
  if (!s) return null;
  const a = asks[0];
  const reason = a && tOr(`gate.why.${a.rule}`, a.why);
  const hint = [reason, s.taskProgress?.active, s.activity?.task].find(v => v && v !== taskName(s) && v !== line.text);
  if (hint) return marked(hint);
  return s.counts?.files > 0 || s.counts?.filesAtLeast ? changesWords(s.counts).text : null;
}

function Facts({ card: c, now, delta }) {
  const { row: s, project: p } = c;
  const pct = s?.context?.pct;
  const files = (s?.counts?.files > 0 || s?.counts?.filesAtLeast) && changesWords(s.counts);
  return html`<span class="touch-facts">
    <span class="touch-values">
      ${delta && html`<b class="touch-delta">${t(`touch.delta.${delta}`)}</b>`}
      ${p ? html`<span>${t('touch.changes', { n: p.changes })}</span>
        <span>${t('touch.key.tasks')} ${p.tasks}</span>
        <span>${t('touch.workers', { n: p.workers })}</span>
        <span>${t('touch.reserved', { n: p.reserved })}</span>` : html`
        ${s.evidence && html`<span data-evidence=${s.evidence}>${tOr(`ev.${s.evidence}`, '')}</span>`}
        ${s.agents?.failed > 0 && html`<span data-evidence="failing">${t('touch.failed', { n: s.agents.failed })}</span>`}
        ${s.directivesPending > 0 && html`<span data-evidence=${c.unsent ? 'failing' : undefined} title=${directiveFlag(s, now).title}>
          ${c.unsent ? '! ' : ''}${t('touch.pendingNotes', { n: s.directivesPending })}</span>`}
        ${!delta && html`<span>${ago(s.lastTs, now)}</span>`}
        ${s.taskProgress?.total > 0 && html`<span>${t('touch.key.tasks')} ${s.taskProgress.done}/${s.taskProgress.total}</span>`}
        ${s.agents?.running > 0 && html`<span>${t('touch.agents', { n: s.agents.running })}</span>`}
        ${files && html`<span class="touch-files" title=${files.tip}>${files.text}</span>`}
        ${files?.lines && (files.lines.added || files.lines.removed) ? html`<span class="touch-files">+${files.lines.added} −${files.lines.removed}</span>` : null}
      `}
    </span>
    ${Number.isFinite(pct) && html`<span class="touch-context" data-level=${contextLevelOf(pct)}>${t('touch.context')} ${s.context.exact ? '' : '≈'}${pct}%
      <${Fuel} bare=${true} pct=${pct} /></span>`}
  </span>`;
}

export function badgeOf(name, c, next) {
  if (name === 'next' && next) return t('touch.nextHint', { n: String(next).padStart(2, '0') });
  if (!c) return '';
  const tasks = c.row?.taskProgress;
  const files = c.row?.counts;
  if (name === 'tasks' && tasks?.total > 0) return `${tasks.done}/${tasks.total}`;
  if (name === 'tasks' && c.project?.tasks > 0) return String(c.project.tasks);
  if (name === 'workspace' && files?.files > 0) return String(files.files) + (files.filesAtLeast ? '+' : '');
  if (name === 'jobs') {
    const running = (c.row?.agents?.running ?? 0) + (c.row?.jobs?.running ?? 0);
    if (running) return String(running);
  }
  if (name === 'attention' && c.project?.signal) return String(c.project.more + 1);
  return '';
}

const otherSignals = p => p.secondary.map(id => t(`touch.signal.${id}`)).join(' · ');

// The selection has its own reading space. Never fetch a detail or mark a report as read just to fill it.
export function Brief({ card: c, now, nudge }) {
  if (!c) return html`<div class="touch-brief"></div>`;
  const { row: s, project: p } = c;
  const line = priority(c, now);
  const a = c.asks?.[0];
  const why = a && tOr(`gate.why.${a.rule}`, a.why);
  const extra = p ? otherSignals(p) : [
    why, s.taskProgress?.active, s.intent !== taskName(s) && s.intent, s.activity?.said,
  ].find(v => v && v !== line.text && v !== taskName(s));
  const stats = p ? [phase(p), t('touch.changes', { n: p.changes }), t('touch.key.tasks') + ' ' + p.tasks,
    t('touch.workers', { n: p.workers }), t('touch.reserved', { n: p.reserved })]
    : [s.evidence && tOr(`ev.${s.evidence}`, ''), s.agents?.failed > 0 && t('touch.failed', { n: s.agents.failed }),
       s.editsAfter > 0 && t('touch.editsAfter', { n: s.editsAfter }),
       s.counts?.errors > 0 && t('touch.errors', { n: s.counts.errors }),
       s.counts && t('touch.prompts', { n: s.counts.prompts }), s.counts && t('touch.tools', { n: s.counts.tools })];
  return html`<div class="touch-brief" data-ink=${inkOf(c)}>
    <div class="touch-meta">
      <span translate=${false}>${p ? `Weave · ${provider(p)}` : marked([s.model, s.branch].filter(Boolean).join(' · '))}</span>
      ${nudge && html`<b>${t('touch.suggestion', { key: t(`touch.key.${nudge}`) })}</b>`}
    </div>
    <div class="touch-current"><strong>${line.tag}</strong>
      <span translate=${line.local ? undefined : false}>${line.text && nowText(line)}</span></div>
    <div class="touch-secondary">
      ${extra && html`<b>${p ? t('touch.issues', { n: p.more }) : why === extra ? t('touch.important')
        : s.taskProgress?.active === extra ? t('touch.key.tasks') : s.intent === extra ? t('touch.intent') : t('touch.history')}</b>`}
      ${extra && html`<span translate=${p ? undefined : false}>${marked(extra)}</span>`}
    </div>
    <div class="touch-stats">${stats.filter(Boolean).join(' · ')}</div>
  </div>`;
}

// Sparse pages have room to read beyond the current signal. These are already in the overview.
function Evidence({ card: c, line, now }) {
  const { row: s, project: p } = c;
  const a = c.asks?.[0];
  const candidates = p ? [
    ...p.secondary.map(id => [t('touch.important'), t(`touch.signal.${id}`)]),
    [phase(p), t('touch.codeHint')],
  ] : [
    [t('touch.important'), a && tOr(`gate.why.${a.rule}`, a.why)],
    ...c.asks.slice(c.unreached ? 0 : 1, 4).map(q => [t('touch.dueAt', { at: clock(q.deadline, true) }), askHead(q), q]),
    [t('touch.key.tasks'), s.taskProgress?.active],
    [t('touch.intent'), s.intent],
    [t('touch.history'), s.activity?.said],
    ...c.attention.filter(x => !['approval', 'permission', 'plan', 'question'].includes(x.code))
      .map(x => [signalWords(x, now), x.text]),
    [t('touch.ident'), [s.model, s.branch].filter(Boolean).join(' · ')],
  ];
  const seen = new Set([s && taskName(s), line.text]);
  const items = [];
  for (const [label, text, request] of candidates) {
    // Identical commands may have different deadlines and decisions. Only deduplicate free text.
    if (!request && (!text || seen.has(text))) continue;
    seen.add(text);
    const id = request ? 'request:' + request.id : 'note:' + text;
    const body = request && kindOf(request) === 'gate' ? legible(text) : marked(text);
    items.push(html`<span key=${id}><b data-due=${request && 'true'}>${label}</b> <span translate=${p ? undefined : false}>
      ${request && t('touch.another', { kind: requestName(request) })}${request && text && ' · '}${body}
    </span></span>`);
    if (items.length === 4) break;
  }
  // Only the fixed AI bank is previewed. Its numbers and text come from the same slots as the draft.
  const key = nudgeOf(c);
  return html`<span class="touch-evidence">${items}
    ${key && html`<small class="touch-cue" aria-hidden="true"><span>
      <strong>${t('touch.cue', { n: PROMPTS.indexOf(key) + 1, key: t(`touch.key.${key}`) })}</strong>
      ${t(`touch.text.${key}`)}
    </span></small>`}
  </span>`;
}

export function Card({ card: c, number, pinned, selected, now, actions, delta, expanded }) {
  const { row: s, project: p } = c;
  const line = priority(c, now);
  const hint = p ? otherSignals(p) : clue(c, line);
  const stop = stopFlag(s);
  return html`<button type="button" class="touch-card" data-ink=${inkOf(c)} aria-pressed=${String(selected)} ...${actions}>
    <span class="touch-label">
      <span class="touch-number">${String(number).padStart(2, '0')}</span>
      ${p && html`<span class="touch-origin">W</span>`}
      ${stop && html`<span title=${stop.title} aria-label=${stop.title}>■</span>`}
      <b translate=${false}>${p ? `Weave · ${provider(p)}` : marked(titleOf(c))}</b>
      ${pinned && html`<${Icon} name="pin" /><span class="sr">${t('touch.pins')}</span>`}
      <strong>${c.until ? remaining(c.until, now) : state(c)}</strong>
    </span>
    <span class="touch-topic">
      <span class="touch-goal">
        ${s?.takenOut?.northStar && html`<small>${t('touch.tentative')} · </small>`}
        <span translate=${false}>${marked(p ? p.label : taskName(s))}</span>
      </span>
      ${expanded && html`<${Evidence} card=${c} line=${line} now=${now} />`}
      ${hint && html`<span class="touch-clue" translate=${false}>${hint}</span>`}
    </span>
    <span class="touch-signal">
      <strong>${line.tag}</strong>
      ${line.count > 0 && html`<span class="touch-more">+${line.count}</span>`}
      ${line.text && html`<span class="touch-message" translate=${line.local ? undefined : false}>${nowText(line)}</span>`}
    </span>
    <${Facts} card=${c} now=${now} delta=${delta} />
  </button>`;
}

export function Details({ card: c, number, now, disabled, onView }) {
  if (!c) return html`<p role="status">${t('touch.gone')}</p>`;
  const { row: s, project: p } = c;
  const line = priority(c, now);
  const goal = s ? taskName(s) : p.label;
  const changes = changesWords(s?.counts);
  return html`<div class="touch-details" data-ink=${inkOf(c)}>
    <h3 translate=${false}>${String(number).padStart(2, '0')} · ${marked(titleOf(c))}</h3>
    <${Facts} card=${c} now=${now} />
    <h4>${t('touch.goal')}${s?.takenOut?.northStar && ` · ${t('touch.tentative')}`}</h4>
    <p translate=${false}>${marked(goal)}</p>
    ${s?.intent && s.intent !== goal && html`<h4>${t('touch.intent')}</h4><p translate=${false}>${marked(s.intent)}</p>`}
    <h4>${t('touch.important')} · ${state(c)}</h4>
    ${p && html`<p>${signal(p)}${p.signal && ` · ${activity(p)}`} ${p.until && remaining(p.until, now)}
      ${p.more > 0 && t('touch.issues', { n: p.more })}</p>`}
    ${p && html`<p>${otherSignals(p)}</p><p>${t('touch.codeHint')}</p>`}
    ${stopFlag(s) && html`<p>${t(c.unreached ? 'stop.unreached' : s.stop === 'armed' ? 'stop.armed' : 'stop.applied.row')}</p>`}
    ${s?.directivesPending > 0 && html`<p>${directiveFlag(s, now).title}</p>`}
    ${c.asks?.map(a => html`<div key=${a.id}><b>${requestName(a)} · ${clock(a.deadline, true)} · ${remaining(a.deadline, now)}</b>
      <p translate=${false}>${legible(askHead(a))}</p>
      ${a.why && html`<p translate=${false}>${marked(a.why)}</p>`}</div>`)}
    ${c.asks?.length > 0 && html`<p>${t('touch.limited')}</p>`}
    ${s && !c.unreached && !c.asks.length && html`<p><b>${line.tag}</b> <span translate=${line.local ? undefined : false}>${nowText(line)}</span></p>`}
    ${s?.error && c.asks.length > 0 && html`<p>${t('strip.error')} <span translate=${false}>${marked(s.error)}</span></p>`}
    ${c.attention?.filter(a => (!c.expired || a.code !== 'approval') && (!c.asks.length || !['approval', 'permission', 'question', 'plan'].includes(a.code))
        && (!a.text || a.text !== line.text) && signalWords(a, now) !== line.tag).map(a => html`<p>${signalWords(a, now)} <span translate=${false}>${legible(a.text)}</span></p>`)}
    ${s?.counts && html`<p title=${changes.tip}>${changes.text}${changes.lines ? ` · +${changes.lines.added} / −${changes.lines.removed}` : ''}</p>`}
    ${(s?.jobs?.running > 0 || s?.jobs?.failed > 0 || s?.jobs?.unknown > 0) &&
      html`<p>${t('touch.jobs', s.jobs)}</p>`}
    <h4>${t('touch.ident')}</h4>
    <p translate=${false}>${p ? `Weave · ${provider(p)}` : 'Tower'} · ${legible(p?.ref ?? s.id)}${s?.branch && html` · ${legible(s.branch)}`}</p>
    <button class="touch-primary" disabled=${disabled} onClick=${onView}>${p ? t('touch.key.attention') : t('touch.read')}</button>
  </div>`;
}
