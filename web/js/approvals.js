// Requests waiting at the gate. A session is held while one waits, so they are the one thing on
// the board with a clock running against the human: they sit in a band above the board on every
// route and at every width, and the band stays in sight while the page scrolls — never inside a
// view that may not be the one on screen.
import { html, cx, useEffect, useLayoutEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, count, explain } from './format.js';
import { api, isSnapshot } from './api.js';

// Up to this many requests are shown as cards right away where there is room; more than that, or a
// small window, starts as one bar that opens on request.
const FEW = 2;
const ROOMY = '(min-width: 981px) and (min-height: 621px)';
const NOTE_MAX = 500;      // what the tower keeps of a note

/** Why the gate stopped this: the interface's words for a built-in rule, the user's own for a rule they wrote. */
const builtInReason = (a) => tOr(`gate.why.${a.rule}`, null);
/** The exact part that matched, when it is not the whole command anyway. */
const matchedPart = (a) => (a.segment && a.segment.trim() !== a.command.trim() ? a.segment : '');
const who = (session) => (session ? `${session.project} ${session.name || session.branch || ''}`.trim() : '');

/**
 * One command waiting at the gate. The human decides on exactly what the card shows: the part that
 * matched the rule first, then the whole command — long ones scroll inside their box, with their length stated.
 * @param {{a:object, session?:object, now:number, offline?:boolean, settled?:{outcome:string|null}|null,
 *          onDecide:(id:string, decision:string, note:string)=>Promise<void>, onSettled?:(a:object)=>void, onDismiss?:(id:string)=>void}} props
 *   settled: the request stopped waiting before the human's decision arrived; the card says so instead of offering buttons
 */
export function ApprovalCard({ a, session, now, offline, settled, onDecide, onSettled, onDismiss }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scrolls, setScrolls] = useState(false);
  const box = useRef(null);
  useEffect(() => { const el = box.current; if (el) setScrolls(el.scrollHeight > el.clientHeight + 1); }, [a.command]);
  const decide = async (decision) => {
    setBusy(true); setError('');
    try { await onDecide(a.id, decision, note); } catch (e) {
      // 409: the hook stopped waiting, or another tab decided first. This click decided nothing, and the human must be told.
      if (e.status === 409 && onSettled) onSettled(a);
      else setError(t('approval.err', { why: explain(e) }));
    } finally { setBusy(false); }
  };
  const part = matchedPart(a);
  const at = part ? a.command.indexOf(part) : -1;
  const builtIn = builtInReason(a);
  const label = `approval-cmd-${a.id}`;
  return html`<div class="sheet approval st-needs_you" data-approval=${a.id}>
    <h2>${t('approval.h')}${session && html` <a class="approval-who" href=${`#/s/${a.sessionId}`} translate=${false}>${who(session)}</a>`}</h2>
    ${builtIn ? html`<p class="approval-why">${builtIn}</p>` : a.why && html`<p class="approval-why" translate=${false}>${a.why}</p>`}
    <p class="approval-meta">${t('approval.rule')} <code translate=${false}>${a.rule}</code> · ${ago(a.requestedAt, now)}${a.agentId ? ` · ${t('approval.agent')}` : ''}${a.tool && html` · <span translate=${false}>${a.tool}</span>`}${a.cwd && html` · <span class="mono" translate=${false}>${a.cwd}</span>`}</p>
    ${part && html`<div class="approval-label">${t('approval.part')}</div><code class="approval-segment" translate=${false}>${part}</code>`}
    <div class="approval-label" id=${label}>${t('approval.full', { n: count(a.command.length) })}${scrolls ? ` — ${t('approval.scroll')}` : ''}</div>
    <pre class="cmd" ref=${box} tabindex="0" role="group" aria-labelledby=${label} translate=${false}>${at < 0 ? a.command : [a.command.slice(0, at), html`<mark>${part}</mark>`, a.command.slice(at + part.length)]}</pre>
    ${settled
      ? html`<div class="approval-gone" role="alert"><p>${t('approval.gone')}${settled.outcome ? ` ${tOr(`approval.was.${settled.outcome}`, '')}` : ''}</p><button class="btn is-small" onClick=${() => onDismiss(a.id)}>${t('act.close')}</button></div>`
      : !isSnapshot && html`<div class="row">
          <button class="btn is-primary" disabled=${busy || offline} onClick=${() => decide('allow')}>${t('act.allow')}</button>
          <button class="btn is-deny" disabled=${busy || offline} onClick=${() => decide('deny')}>${t('act.deny')}</button>
          <input class="search approval-note" placeholder=${t('approval.note')} aria-label=${t('approval.note')} maxlength=${NOTE_MAX} value=${note} onInput=${(e) => setNote(e.target.value)} />
        </div>
        ${offline && html`<p class="form-error">${t('offline.held')}</p>`}
        ${error && html`<p class="form-error" role="alert">${error}</p>`}
        <p class="approval-restrict">${t('approval.restrict')}</p>`}
  </div>`;
}

/**
 * Every pending request, above the pane: a bar with the count and what the first one asks for,
 * opening to the cards — or the cards at once when they are few and the window has room.
 * @param {{approvals:object[], sessions:object[], now:number, offline:boolean, onDecide:(id:string, decision:string, note:string)=>Promise<void>}} props
 */
export function ApprovalDock({ approvals, sessions, now, offline, onDecide }) {
  const [choice, setChoice] = useState(null);     // the human's own open/closed; null until they use the bar
  const [settled, setSettled] = useState([]);     // requests that stopped waiting under the human's hand: {a, outcome}
  const band = useRef(null);
  const known = useRef(new Set());
  const none = approvals.length === 0;
  const ids = approvals.map((a) => a.id).join(' ');
  // A request that was not there a moment ago is news: a bar the human folded goes back to how it starts.
  useEffect(() => {
    const news = approvals.some((a) => !known.current.has(a.id));
    known.current = new Set(approvals.map((a) => a.id));
    if (news || none) setChoice(null);
  }, [ids]);
  const gone = settled.filter((s) => !approvals.some((a) => a.id === s.a.id));
  const shown = !none || gone.length > 0;
  // The band stays at the top of the window while the page scrolls under it. The page is told how
  // tall it is (scroll-padding), so a field the browser scrolls into view — on focus, say — stops below it, not under it.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = band.current;
    if (!el) return undefined;
    const measure = () => root.style.setProperty('--dock-h', `${Math.ceil(el.getBoundingClientRect().height) + 8}px`);
    measure();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    watch?.observe(el);
    return () => { watch?.disconnect(); root.style.removeProperty('--dock-h'); };
  }, [shown]);
  if (!shown) return null;

  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  const roomy = !window.matchMedia || window.matchMedia(ROOMY).matches;
  // (A snapshot starts folded: there the requests are a record of what was waiting, with nothing to press.)
  const open = none || (choice ?? (!isSnapshot && approvals.length <= FEW && roomy));
  const first = approvals[0];
  const onSettled = (a) => {
    setSettled((list) => [...list.filter((s) => s.a.id !== a.id), { a, outcome: null }]);
    // What became of it — withdrawn by the hook, or decided elsewhere — if the tower can still say.
    api.approvals().then((r) => {
      const outcome = (r.decided ?? []).find((d) => d.id === a.id)?.decision ?? null;
      if (outcome) setSettled((list) => list.map((s) => (s.a.id === a.id ? { ...s, outcome } : s)));
    }).catch(() => {});
  };
  const dismiss = (id) => setSettled((list) => list.filter((s) => s.a.id !== id));
  const card = (a) => html`<${ApprovalCard} key=${a.id} a=${a} session=${byId[a.sessionId]} now=${now} offline=${offline} settled=${settled.find((s) => s.a.id === a.id) ?? null}
    onDecide=${onDecide} onSettled=${onSettled} onDismiss=${dismiss} />`;
  return html`<section ref=${band} class=${cx('dock st-needs_you', open && 'is-open')} aria-label=${t('dock.label')}>
    <span class="sr" role="status">${first ? t('dock.live', { n: approvals.length }) : ''}</span>
    ${first && html`<button class="dock-head" aria-expanded=${open} onClick=${() => setChoice(!open)}>
      <b class="dock-count">${approvals.length}</b>
      <span class="dock-title">${t('dock.h')}</span>
      ${!open && html`<span class="dock-first">
        ${byId[first.sessionId] && html`<b translate=${false}>${who(byId[first.sessionId])}</b>${' '}`}
        ${builtInReason(first) ? html`<span>${builtInReason(first)}</span>${' '}` : first.why && html`<span translate=${false}>${first.why}</span>${' '}`}
        <code translate=${false}>${matchedPart(first) || first.command}</code>
        ${approvals.length > 1 && html`${' '}<span>${t('items.more', { n: approvals.length - 1 })}</span>`}
      </span>`}
      <span class="hint">${open ? t('bay.hide') : t('dock.show')}</span>
    </button>`}
    ${open && html`<div class="dock-body">
      ${approvals.map(card)}
      ${gone.map((s) => card(s.a))}
    </div>`}
  </section>`;
}
