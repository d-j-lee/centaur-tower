// The story of a session: turn → phase → step → tool call, each level folded until asked for.
import { html, cx, useState } from './lib.js';
import { t } from './i18n.js';
import { clock, compact, dur, legible, marked } from './format.js';
import { Icon } from './icons.js';

const FOLD_OVER = 8;
const KEEP_HEAD = 3;
const KEEP_TAIL = 4;
// What can start a turn other than the human typing (src/core/normalize.js wakeKind): a PR or CI notification, a
// Monitor's event, a container restart, a background task's notice, a message from another session, a scheduled
// trigger. Anything else the tower names reads as "automatic".
const WAKES = ['ci_review', 'monitor', 'restart', 'task_done', 'peer', 'schedule', 'other'];
// What the tower puts in a wake turn's `prompt` for a reader with no words of its own (src/core/story.js).
// The interface has its own, so these are never shown; from a tower that does not send the task's
// `status` with the turn, they are also the only place that says how the task ended.
const WAKE_FALLBACK = { 'background task finished': 'completed', 'background task failed': 'failed', 'background task update': 'update', 'message from another agent': null, 'scheduled check-in': null, notification: null,
  'PR or CI event': null, 'monitor event': null, 'container restarted': null };

const isFallback = (prompt) => typeof prompt === 'string' && Object.hasOwn(WAKE_FALLBACK, prompt);
/**
 * A step of this class runs commands: its labels and its calls' details are command lines, shown as they run (legible()).
 * Everything else here came from the transcript too — the human's prompt, the AI's titles, notes and reports, the other
 * steps' labels — and is drawn with the marks of its hidden characters, in its own direction (marked()).
 */
const RUNS = 'run';

/** What started a turn nobody typed, in the interface's words — or null for a turn somebody did. */
export function wakeLabel(turn) {
  if (typeof turn.wake !== 'string' || !turn.wake) return null;
  const wake = WAKES.includes(turn.wake) ? turn.wake : 'other';
  if (wake !== 'task_done') return t(`turn.wake.${wake}`);
  const status = (typeof turn.status === 'string' && turn.status) || (isFallback(turn.prompt) && WAKE_FALLBACK[turn.prompt]) || 'completed';
  return status === 'completed' ? t('turn.wake.task_done') : status === 'failed' ? t('turn.wake.task_done.failed') : t('turn.wake.task_done.update');
}

/** A report in the AI's own words: where a turn ended — or where it said it had, and then went on. */
function Said({ text, line, onRaw }) {
  const [full, setFull] = useState(false);
  return html`<div class="report">
    <div class="report-label">${t('report.label')}
      ${onRaw && html`<button class="linkish" onClick=${() => onRaw(line, line)}>${t('act.raw')}</button>`}</div>
    <div class=${cx('report-text', !full && 'is-clamped')} translate=${false}>${marked(text)}</div>
    ${text.length > 420 && html`<button class="linkish" onClick=${() => setFull(!full)}>${full ? t('act.less') : t('act.more')}</button>`}
  </div>`;
}

function Items({ step, onRaw }) {
  return html`<div class="items">
    ${step.items.map((it) => html`<div class=${cx('item', it.err && 'is-error')}>
      <span class="item-main"><span translate=${false}><span class="mono">${marked(it.name)}</span> ${step.cls === RUNS ? legible(it.detail || it.label) : marked(it.detail || it.label)}</span>
        ${it.head && html`<span class="item-head" translate=${false}>${marked(it.head)}</span>`}
        ${!it.done && html`<span class="item-head">${it.orphan ? t('item.orphan') : t('item.running')}</span>`}
      </span>
      <span class="item-ms">${it.ms !== null && it.ms !== undefined ? dur(it.ms) : ''}</span>
      ${onRaw && html`<button class="linkish" onClick=${() => onRaw(it.l, it.rl ?? it.l)}>${t('act.raw')}</button>`}
    </div>`)}
    ${step.itemsMore > 0 && html`<div class="item"><span class="muted">${t('items.more', { n: step.itemsMore })}</span></div>`}
  </div>`;
}

function Phase({ phase, onRaw, stepsOpen = false }) {
  const [open, setOpen] = useState(stepsOpen && phase.steps?.length ? 0 : -1);
  if (phase.src === 'compact') {
    return html`<div class="phase"><span class="phase-dot" style="border-color:var(--hold)"></span>
      <div class="phase-cut">${phase.preTokens ? t('phase.compact', { n: compact(phase.preTokens) }) : t('phase.compact.plain')}</div></div>`;
  }
  // The text that closed the turn before it went on anyway (a Stop hook sent it back to work, a retry
  // got through): it is a report, not the title of a phase, and has no steps of its own.
  if (phase.src === 'report') {
    return html`<div class="phase src-report"><span class="phase-dot"></span><${Said} text=${phase.text ?? phase.title ?? ''} line=${phase.line} onRaw=${onRaw} /></div>`;
  }
  const auto = phase.steps.map((s) => `${t(`cls.${s.cls}`)} ${s.count}`).join(', ');
  return html`<div class=${cx('phase', `src-${phase.src}`, phase.errors > 0 && 'has-error')}>
    <span class="phase-dot"></span>
    <div>
      <div class=${cx('phase-title', !phase.title && 'is-auto')}>${phase.src === 'steer' && html`<span class="flag is-hold" style="margin-right:6px">${t('phase.steer')}</span>`}${phase.title ? html`<span translate=${false}>${marked(phase.title)}</span>` : auto}</div>
      ${phase.note && html`<div class="phase-note" translate=${false}>${marked(phase.note)}</div>`}
      ${phase.steps.length > 0 && html`<div class="chips">
        ${phase.steps.map((s, i) => html`<button class=${cx('chip', s.errors > 0 && 'has-error', s.open > 0 && 'is-open-call')} aria-expanded=${open === i} onClick=${() => setOpen(open === i ? -1 : i)}
            title=${`${t(`cls.${s.cls}`)} · ${dur(s.ms)}`}>
          <${Icon} name=${s.cls} /><b>${s.count}</b>
          <span class="what" translate=${false}>${s.cls === RUNS ? legible(s.labels.join(', ')) : marked(s.labels.join(', '))}${s.more > 0 ? ` +${s.more}` : ''}</span>
        </button>`)}
      </div>`}
      ${open >= 0 && phase.steps[open] && html`<${Items} step=${phase.steps[open]} onRaw=${onRaw} />`}
    </div>
  </div>`;
}

/**
 * One turn: its head, and opened, its phases and its report.
 * @param {{turn:object, defaultOpen:boolean, onRaw?:Function|null, report?:any, unfolded?:boolean, stepsOpen?:boolean}} props
 *   report: drawn in place of the turn's own report (the Flow tab shows it as markdown) · unfolded: every phase shown,
 *   none folded away · stepsOpen: each phase starts with its first step's calls open
 */
export function Turn({ turn, defaultOpen, onRaw, report, unfolded = false, stepsOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const [unfold, setUnfold] = useState(false);
  const fold = !unfold && !unfolded && turn.phases.length > FOLD_OVER;
  const head = fold ? turn.phases.slice(0, KEEP_HEAD) : turn.phases;
  const tail = fold ? turn.phases.slice(-KEEP_TAIL) : [];
  const st = turn.stats;
  const wake = wakeLabel(turn);
  const prompt = wake && isFallback(turn.prompt) ? null : turn.prompt;
  // A finished turn reads from its end: the report first, the phases that led to it after (UI-2, CHARTER P3).
  const reportFirst = !!turn.final && turn.state === 'done';
  return html`<section class=${cx('turn', open && 'is-open')} data-turn=${turn.n}>
    <button class="turn-head" onClick=${() => setOpen(!open)} aria-expanded=${open}>
      <span class="turn-n">${turn.n || '·'}</span>
      <span>
        <span class=${cx('turn-prompt', !prompt && 'is-none')}>${wake && html`<span class="turn-wake">${wake}</span>`}${prompt ? html`<span translate=${false}>${marked(prompt)}</span>` : !wake && t('turn.continued')}</span>
        <span class="turn-stats">
          <span>${clock(turn.start, true)}</span><span>${dur(turn.ms)}</span>
          ${st.tools > 0 && html`<span>${t('turn.tools', { n: st.tools })}</span>`}
          ${st.files > 0 && html`<span>${t('turn.files', { n: st.files })}</span>`}
          ${st.errors > 0 && html`<span class="bad">${t('turn.errors', { n: st.errors })}</span>`}
          ${st.thinkingMs > 20000 && html`<span>${t('turn.thinking', { t: dur(st.thinkingMs) })}</span>`}
        </span>
      </span>
      <span class="turn-state">${t(`turn.state.${turn.state}`)}</span>
    </button>
    ${open && html`<div class="turn-body">
      ${reportFirst && (report ?? html`<${Said} text=${turn.final.text} line=${turn.final.line} onRaw=${onRaw} />`)}
      ${head.map((p, i) => html`<${Phase} key=${`h${i}${stepsOpen ? 'o' : ''}`} phase=${p} onRaw=${onRaw} stepsOpen=${stepsOpen} />`)}
      ${fold && html`<div class="fold"><button class="linkish" onClick=${() => setUnfold(true)}>${t('phase.fold', { n: turn.phases.length - KEEP_HEAD - KEEP_TAIL })}</button></div>`}
      ${tail.map((p, i) => html`<${Phase} key=${`t${i}${stepsOpen ? 'o' : ''}`} phase=${p} onRaw=${onRaw} stepsOpen=${stepsOpen} />`)}
      ${turn.final && !reportFirst && (report ?? html`<${Said} text=${turn.final.text} line=${turn.final.line} onRaw=${onRaw} />`)}
    </div>`}
  </section>`;
}

/** @param {{turns:object[], onRaw?:((from:number,to:number)=>void)|null}} props onRaw: absent where raw records cannot be fetched (a snapshot) */
export function Story({ turns, onRaw }) {
  if (!turns.length) return html`<p class="muted">${t('intent.empty')}</p>`;
  const last = turns.length - 1;
  return html`<div>${turns.map((turn, i) => html`<${Turn} key=${`${turn.n}-${turn.line}`} turn=${turn} defaultOpen=${i === last} onRaw=${onRaw} />`).reverse()}</div>`;
}
