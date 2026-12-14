// The rail beside a session's deck, and its first card, "걸려 있는 것": what is caught between the human and the session
// right now — prompts queued at the desk, items held and why, changes made after the last check, jobs still running,
// and requests the tower did not decide: given back to the terminal, or stepped aside from because nobody watched
// (gate.whenUnwatched "pass"). Every card folds, and the fold is remembered in this browser.
import { html, cx, store, useLayoutEffect, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, legible, marked, since } from './format.js';
import { NotesCard, PoolCard } from './notes.js';
import { AssistCard } from './assist.js';
import { deliveryOf } from './delivery.js';
import { gaveBackWhy as whyWords, unanswered, waking } from './ledger.js';

/**
 * Items the human still has in hand, as the composer holds them open (web/js/notes.js OPEN): every one the desk keeps open
 * (src/store/desk.js OPEN) but a woken one — a turn opened with it, its marker not seen yet: it has gone to the session
 * (C25), and the desk counts it with the finished ones (A5). One whose wake was not confirmed is the human's to wake
 * again, queue again or withdraw: it is never sent again by itself.
 */
const OPEN = new Set(['pending', 'claimed', 'held', 'draft', 'copied', 'unconfirmed']);
/** A caught item's kind by its status (an explicit map); one a wake waiter holds is `waking`, any other open one `queued`. */
const KIND = { held: 'held', draft: 'draft', copied: 'copied', unconfirmed: 'unconfirmed' };
/** How long a request the gate gave back stays among what is caught once the session has moved on, as in the band. */
const GIVEN_BACK_MS = 10 * 60_000;
const GAVE_BACK = new Set(['withdrawn', 'expired', 'handback']);
/** The kinds whose text is a command or a tool's input, drawn as it runs (legible()); a question's or a plan's is words. */
const AS_COMMAND = new Set(['gate', 'permission']);
/** A decided request's kind (design-answer §5.1); one that names none is the gate's (an older tower's). */
const kindOf = (a) => (typeof a?.kind === 'string' && a.kind ? a.kind : 'gate');
/** Why a request did not wait for the tower's decision: handed back to the terminal, withdrawn (its note), or expired. */
const whyOf = (a) => (a.decision === 'handback' ? 'handback' : a.decision === 'withdrawn' ? a.note : 'expired');

/**
 * What is caught, from the lite detail: pure, so the deck's badge and the card count the same things.
 * @param {object} d the lite detail
 * @param {number} now
 * @returns {Array<{kind:string, key:string, ts:number|null, text?:string, why?:string|null, n?:number, what?:string, command?:boolean,
 *   short?:string, sentence?:string, vars?:object, alarm?:boolean, headless?:boolean, of?:string}>}
 *   kind: queued · waking · unconfirmed · held · draft · copied · edits · job · gaveBack. A queued item carries when it
 *   goes in the session's state (web/js/delivery.js, D84): its few words (`short`), its sentence, and `alarm` when no hook
 *   was seen. One a wake waiter holds is waking (D93); one whose wake was not confirmed is an alarm (C25). A request
 *   given back — by the hook, or by the human's "터미널에서 답하기" (`handback`, D91) — carries its kind (`of`: gate,
 *   question, plan, permission), whether its text is a command (the gate's and a permission check's), and whether the
 *   session is headless.
 */
export function pendingOf(d, now) {
  if (!d) return [];
  const out = [];
  for (const x of Array.isArray(d.directives) ? d.directives : []) {
    if (!x || !OPEN.has(x.status)) continue;
    const kind = KIND[x.status] ?? (waking(x.status, x.via) ? 'waking' : 'queued');
    const item = { kind, key: `d:${x.id}`, ts: x.queuedAt ?? null, text: x.text, why: x.heldWhy ?? null, when: x.when };
    // A wake not confirmed waits on the human, as the composer's item says it (an alarm).
    if (kind === 'unconfirmed') item.alarm = true;
    // Still waiting (not yet taken by a hook, not kept on hold): when it goes, in the session's state.
    if (x.status === 'pending' && x.when !== 'hold') {
      const dl = deliveryOf(d, x.when, { now, item: x });
      Object.assign(item, { short: dl.short, sentence: dl.key, ...(dl.vars ? { vars: dl.vars } : {}), alarm: dl.alarm });
    }
    out.push(item);
  }
  const ev = d.evidence;
  if (ev && ev.editsAfter > 0 && ev.last) out.push({ kind: 'edits', key: 'edits', ts: ev.last.ts ?? null, n: ev.editsAfter, what: ev.last.category });
  const jobs = d.jobs ?? {};
  for (const j of [...(jobs.runs ?? []), ...(jobs.shells ?? []), ...(jobs.monitors ?? [])]) {
    if (!j || j.status !== 'running') continue;
    const command = !j.label && !!j.cmd;
    out.push({ kind: 'job', key: `j:${j.runId ?? j.taskId ?? out.length}`, ts: j.startTs ?? null, text: j.label || j.desc || j.cmd || j.taskId || '', command });
  }
  for (const a of Array.isArray(d.approvalsDecided) ? d.approvalsDecided : []) {
    if (!a || !GAVE_BACK.has(a.decision)) continue;
    // Still caught while the session has not moved since (it waits at its own prompt in the terminal), and for a while after.
    const still = (a.decidedAt ?? 0) >= (d.lastTs ?? 0) - 2000 || now - (a.decidedAt ?? 0) < GIVEN_BACK_MS;
    const of = kindOf(a);
    if (still) out.push({ kind: 'gaveBack', key: `a:${a.id}`, ts: a.decidedAt ?? null, text: a.head ?? '', why: whyOf(a), command: AS_COMMAND.has(of), of, headless: d.headless === true });
  }
  return out;
}

/**
 * Why a request went back to the terminal, or why the tower answered none, in words; never a code. In a headless session
 * (`headless`) a reason that names a terminal is said without one. The words every surface shares (web/js/ledger.js, D46):
 * a session whose turn or process ended first (note 'ended', ENDED) is said so in any session; a headless session's request
 * settled as the session went on (`elsewhere`) was settled by Claude Code, not answered in a terminal (K5).
 * @param {string|null} why @param {{headless?:boolean}} [o]
 */
export const gaveBackWhy = whyWords;

/**
 * The band's head of a request the tower did not decide, by its reason (explicit maps: no key is built). A headless
 * session (`claude -p`) has no terminal to give one back to, so its own map always wins (C10): one given back was a
 * denial — the gate's ask had nobody to ask (GROUND-TRUTH §3, measured on 2.1.337) —; one that expired (the hook never
 * withdrew it: killed mid-wait, or its withdraw failed after it gave up) ended, and whether as a denial is not known;
 * one the gate stepped aside from (`passed`: Claude Code's own rules asked or ran it) is named as not decided at the tower.
 */
const GAVE_BACK_HEAD = { passed: 'pg.passed.h' };
const HEADLESS_HEAD = { passed: 'pg.passed.h', expired: 'pg.gaveBack.h.headlessEnded', elsewhere: 'pg.gaveBack.h.headlessUnanswered' };
/**
 * A request nobody answered at the tower because its session's turn or process ended first (note 'ended', ENDED): named as
 * not answered at the tower in any session — it went back to no terminal, and it is not known to have been denied. A
 * headless session's request Claude Code settled as the session went on (`elsewhere`) takes the headless head of one not
 * answered at the tower (K5): no terminal answered it, and no denial is claimed.
 */
const UNANSWERED_HEAD = { ended: 'f.ans.unanswered.h' };
/** The head of a request answered from the tower that went back to the terminal, by its kind (D91, C10). */
const KIND_HEAD = { question: 'pg.gaveBack.h.question', plan: 'pg.gaveBack.h.plan', permission: 'pg.gaveBack.h.permission' };
/**
 * A headless session's question or plan the tower did not answer, by its kind: what Claude Code then does with it is not
 * documented (review-answer 8), so it is named as not answered at the tower — never a denial. A permission check keeps the
 * headless head: unanswered, it is a denial (GROUND-TRUTH §3).
 */
const HEADLESS_KIND_HEAD = { question: 'pg.gaveBack.h.headlessUnanswered', plan: 'pg.gaveBack.h.headlessUnanswered' };
/** The same for the rail's item of a headless session's request (one stepped aside from keeps its own words). */
const HEADLESS_ITEM = { expired: 'pg.pending.gaveBack.headlessEnded', elsewhere: 'pg.pending.gaveBack.headlessUnanswered' };
const HEADLESS_KIND_ITEM = { question: 'pg.pending.gaveBack.headlessUnanswered', plan: 'pg.pending.gaveBack.headlessUnanswered' };

/**
 * What to call a request the tower did not decide, by its reason and its kind. One the gate stepped aside from because
 * nobody watched (`passed`, gate.whenUnwatched "pass") did not go back to the terminal — Claude Code's own rules asked or
 * ran it — so it is named as not decided at the tower. In a headless session none went back to a terminal, and that wins
 * (C10) — a question or a plan as not answered at the tower, never as a denial. A question, a plan or a permission check
 * that went back is named as what it was (D91).
 * @param {string|null|{why?:string|null, kind?:string, headless?:boolean}} arg the reason, or {why, kind, headless}
 */
export const gaveBackHead = (arg) => {
  const { why = null, kind = 'gate', headless = false } = arg && typeof arg === 'object' ? arg : { why: arg };
  if (Object.hasOwn(UNANSWERED_HEAD, why ?? '')) return t(UNANSWERED_HEAD[why]);
  if (headless === true) return t(HEADLESS_HEAD[why] ?? HEADLESS_KIND_HEAD[kind] ?? 'pg.gaveBack.h.headless');
  return t(GAVE_BACK_HEAD[why] ?? KIND_HEAD[kind] ?? 'pg.gaveBack.h');
};

/** What one caught item is, in words (pendingOf()'s items): a queued one, when it goes in the session's state (D84). */
export function pendingWhat(x) {
  if (x.kind === 'held') return x.why ? tOr(`item.held.${x.why}`, t('dir.held')) : t('dir.held');
  if (x.kind === 'queued') {
    if (x.short) return t(x.short, x.vars);
    return t(x.when === 'hold' ? 'pg.item.kept' : x.when === 'turnEnd' ? 'pg.item.turnEnd' : 'pg.pending.queued');
  }
  // A wake in flight is waking, as the composer, the watch and the ledger say it (D46); one not confirmed, as the desk says it.
  if (x.kind === 'waking') return t('f.dir.waking');
  if (x.kind === 'unconfirmed') return t('dir.unconfirmed');
  if (x.kind === 'draft') return t('dir.draft');
  if (x.kind === 'copied') return t('dir.copied');
  if (x.kind === 'edits') return t('pg.pending.edits', { n: x.n, what: tOr(`ev.what.${x.what}`, x.what ?? '') });
  if (x.kind === 'job') return t('pg.pending.job');
  if (x.why === 'passed') return t('pg.pending.passed', { why: gaveBackWhy(x.why) });
  // Nobody answered it at the tower and nothing else is known to have: its session ended first (ENDED).
  if (unanswered(x.why)) return t('f.ans.unanswered.why', { why: gaveBackWhy(x.why) });
  if (x.headless === true) return t(HEADLESS_ITEM[x.why] ?? HEADLESS_KIND_ITEM[x.of] ?? 'pg.pending.gaveBack.headless', { why: gaveBackWhy(x.why, { headless: true }) });
  return t('pg.pending.gaveBack', { why: gaveBackWhy(x.why) });
}

/** The whole sentence of a wake's item on hover, as the composer's item says it (web/js/notes.js itemStanding). */
const WAKE_TIP = { waking: 'nt.st.waking', unconfirmed: 'nt.st.unconfirmed' };
/**
 * The whole sentence of a queued item, on hover: its delivery time, then where and when it goes; of a wake's item, what
 * the composer's item says of it. Null for any other.
 */
export function pendingTip(x) {
  if (Object.hasOwn(WAKE_TIP, x.kind)) return t(WAKE_TIP[x.kind]);
  if (x.kind !== 'queued' || !x.sentence) return null;
  return `${t(x.when === 'turnEnd' ? 'pg.item.turnEnd' : 'pg.pending.queued')} · ${t(x.sentence, x.vars)}`;
}

function PendingCard({ d, now }) {
  const items = pendingOf(d, now);
  if (!items.length) return html`<p class="muted">${t('pg.pending.none')}</p>`;
  return html`<ul class="pending">${items.map((x) => html`<li key=${x.key} class=${cx(`pk-${x.kind}`)} data-pending=${x.kind} title=${pendingTip(x) ?? undefined}>
    <span class=${cx('pending-what', x.alarm && 'flag is-alarm')}>${pendingWhat(x)}</span>
    ${x.text && html`<span class=${cx('pending-text', x.command && 'mono')} translate=${false}>${x.command ? legible(x.text) : marked(x.text)}</span>`}
    ${x.ts && html`<span class="muted pending-when">${x.kind === 'job' ? since(x.ts, now) : ago(x.ts, now)}</span>`}
  </li>`)}</ul>`;
}

function JobsCard({ d, now }) {
  const jobs = d.jobs ?? {};
  const c = jobs.counts ?? {};
  const running = [...(jobs.runs ?? []), ...(jobs.shells ?? []), ...(jobs.monitors ?? [])].filter((j) => j && (j.status === 'running' || j.status === 'unknown'));
  return html`<div class="jobs-card">
    <p class="jobs-counts">${t('pg.jobs.counts', { run: c.running ?? 0, failed: c.failed ?? 0, unknown: c.unknown ?? 0 })}
      ${d.agents && d.agents.total > 0 ? html` · ${t('g.agents.v', { run: d.agents.running, total: d.agents.total })}` : ''}</p>
    ${running.length > 0 && html`<ul class="pending">${running.map((j, i) => html`<li key=${j.runId ?? j.taskId ?? i}>
      <span class=${cx('pending-what', j.status === 'unknown' && 'muted')}>${tOr(`agent.${j.status}`, j.status)}</span>
      <span class=${cx('pending-text', !j.label && j.cmd && 'mono')} translate=${false}>${j.label || j.desc ? marked(j.label || j.desc) : j.cmd ? legible(j.cmd) : marked(j.taskId)}</span>
      ${j.startTs && html`<span class="muted pending-when">${since(j.startTs, now)}</span>`}</li>`)}</ul>`}
    <a class="linkish" href="#/jobs">${t('pg.jobs.all')}</a>
  </div>`;
}

const CARDS = ['pending', 'jobs', 'notes', 'assist'];
const remembered = (name) => store(`centaur.card.${name}`) !== '0';

/**
 * Keeps `--dock-edge` at the approval dock's bottom edge on screen while the rail is a drawer: below the header and any
 * banners, at the top of the window once the band sticks there, 0 with no dock. The drawer starts there (assist.css),
 * so nothing in it is ever over a request waiting at the dock. Measured again, once a frame at most, when the page or a
 * pane scrolls, the window changes size, or anything above the dock (the header, a banner, the dock itself) comes,
 * goes or changes size.
 */
function useDockEdge(on) {
  useLayoutEffect(() => {
    if (!on) return undefined;
    const root = document.documentElement;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const dock = document.querySelector('.shell > .dock');
      const edge = dock ? Math.min(window.innerHeight, Math.max(0, Math.ceil(dock.getBoundingClientRect().bottom))) : 0;
      root.style.setProperty('--dock-edge', `${edge}px`);
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const shell = document.querySelector('.shell');
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(soon) : null;
    const watch = () => {
      sizes?.disconnect();
      for (const el of [document.querySelector('.top'), ...(shell ? [...shell.children] : [])]) if (el && !el.classList.contains('layout')) sizes?.observe(el);
    };
    const kids = shell && typeof MutationObserver === 'function' ? new MutationObserver(() => { watch(); soon(); }) : null;
    kids?.observe(shell, { childList: true });
    watch();
    measure();
    document.addEventListener('scroll', soon, { capture: true, passive: true });
    window.addEventListener('resize', soon);
    return () => {
      cancelAnimationFrame(frame); sizes?.disconnect(); kids?.disconnect();
      document.removeEventListener('scroll', soon, { capture: true });
      window.removeEventListener('resize', soon);
      root.style.removeProperty('--dock-edge');
    };
  }, [on]);
}

/**
 * The rail: one card each for what is caught, the jobs, the memos and the assisting session. Docked beside the deck on
 * a wide window; a drawer over it on a narrower one (drawer: the close button, and `\` again, put it away).
 * @param {{d:object, now:number, offline:boolean, drawer:boolean, onClose:()=>void, openers:{memo:{current:any}, assist?:{current:any}}, unfold?:string|null,
 *   assisted?:{sessionId:string|null, runId:string, state:string, gap?:number}|null, health?:object|null|false,
 *   news?:{notes:{scope:string, n:number}|null, pool:number}}} props
 *   unfold: a card to open now (the key that asked for it) · assisted: the last run of the assisting session that
 *   started or ended, as the stream said (any session's, or the fleet's; gap: how often the stream came back after a
 *   gap) · health: the tower's health (whether the assisting session is on) · news: the last memo and pool frames of
 *   the stream
 */
export function Rail({ d, now, offline, drawer, onClose, openers, unfold, assisted = null, health = null, news = null }) {
  const [open, setOpen] = useState(() => Object.fromEntries(CARDS.map((name) => [name, remembered(name)])));
  useDockEdge(drawer);
  const isOpen = (name) => open[name] || unfold === name;
  const toggle = (name) => { const next = !isOpen(name); store(`centaur.card.${name}`, next ? '1' : '0'); setOpen({ ...open, [name]: next }); };
  const count = pendingOf(d, now).length;
  const card = (name, body, n = null) => html`<section class=${cx('rail-card', `card-${name}`, isOpen(name) && 'is-open')} data-card=${name}>
    <button class="rail-head" aria-expanded=${isOpen(name)} onClick=${() => toggle(name)}><b>${t(`pg.card.${name}`)}</b>${n !== null && html`<span class="n">${n}</span>`}<span class="hint">${isOpen(name) ? t('bay.hide') : t('bay.show')}</span></button>
    ${isOpen(name) && html`<div class="rail-body">${body}</div>`}
  </section>`;
  return html`<aside class=${cx('rail', drawer && 'is-drawer')} aria-label=${t('pg.rail')} role=${drawer ? 'dialog' : undefined} aria-modal=${drawer ? 'false' : undefined}>
    ${drawer && html`<div class="rail-top"><b>${t('pg.rail')}</b><button class="btn is-small" onClick=${onClose}>${t('act.close')}</button></div>`}
    ${card('pending', html`<${PendingCard} d=${d} now=${now} />`, count)}
    ${card('jobs', html`<${JobsCard} d=${d} now=${now} />`)}
    ${card('notes', html`<${NotesCard} d=${d} now=${now} offline=${offline} opener=${openers.memo} news=${news?.notes ?? null} /><${PoolCard} d=${d} offline=${offline} news=${news?.pool ?? 0} />`)}
    ${card('assist', html`<${AssistCard} d=${d} now=${now} assisted=${assisted} health=${health} offline=${offline} opener=${openers.assist} />`)}
  </aside>`;
}
