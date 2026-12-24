// "연결": who holds a way into this tower (D31, D32). This tab — what the tower calls it, who watches now, its
// notifications, and what happens while nobody watches (D80), answering from the tower among it (D91) —; the terminals let in, each with its own "끊기"; the links and tickets still waiting; the alarms the
// door raised; and what this tower reads (D100: where it looks, how many sessions it holds and hooks it has seen, whether
// a record kind is new to it — always so, said here rather than on the briefing). From here a terminal ticket is made (shown this once, with a countdown and a copy button: closing the
// sheet forgets it), and "모두 끊고 새 토큰" — behind a confirmation — cuts off other browsers and every terminal while
// this tab, and the other tabs opened at this same address (which read the token it stores; localhost, 127.0.0.1 and
// [::1] are different addresses), go on with the new token.
import { html, store, useEffect, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, explain } from './format.js';
import { accountLabel } from './words.js';
import { api } from './api.js';
import { NotifyToggle } from './notify.js';
import { useModal } from './modal.js';

const ALARMS_SHOWN = 10;

/**
 * The alarms of answering from the tower (D92), each with its own words and the facts it carries, picked from explicit maps
 * (no key is built from an alarm): another process's pid and port for a tower file it wrote (`tower_file`), and for an
 * answer the tower did not give (`foreign_answer`) the request's kind — a question, a plan or a permission check, never the
 * client kind the door's alarms carry in `kind`: the answer server's foreign_answer names it in `kind` too, read here by its
 * `what` (src/server/auth.js raise). A kind not known claims none. The sentences are the door's own (auth.alarm.*, D92).
 * And a decision journal whose chain broke (`journal_chain`, D113): the account and the line, or, for one that could not be
 * read at all, the account and why (its folder, its current file, a fault inside the tower: UNREADABLE) — it broke
 * before its first line; lines found while the tower ran that it did not write
 * (`outside`); a break in a file moved aside, that file too.
 */
const ANSWER_ALARM = { tower_file: 'auth.alarm.tower_file', foreign_answer: 'auth.alarm.foreign_answer' };
const ANSWER_KIND = { question: 'ans.kind.question', plan: 'ans.kind.plan', permission: 'ans.kind.permission' };
/** Why a journal could not be read (the alarm's `cause`), in the sentence that says it; one not known says none. */
const UNREADABLE = { folder: 'auth.alarm.journal_unreadable_folder', file: 'auth.alarm.journal_unreadable_file', fault: 'auth.alarm.journal_unreadable_fault' };
const fact = (v) => (Number.isInteger(v) ? String(v) : '?');
/**
 * A broken journal's alarm: the cockpit says it with the same keys and facts (src/cli/cockpit/app.js alarmText, D46). The
 * account as every surface names it (words.js accountLabel, among the accounts the health lists, `parts`): its id is
 * in no other words of the page. One the health does not list (not read yet) by its id.
 */
function chainWords(a, parts) {
  const list = Array.isArray(parts) ? parts : [];
  const part = list.find((p) => p?.id === a.partition) ?? null;
  const partition = part ? accountLabel(part, list) : typeof a.partition === 'string' ? a.partition : '?';
  const moved = typeof a.file === 'string' && a.file !== '';
  if (a.why === 'outside') return moved ? t('auth.alarm.journal_outside_moved', { partition, line: fact(a.line), file: a.file }) : t('auth.alarm.journal_outside', { partition, line: fact(a.line) });
  if (moved) return t('auth.alarm.journal_moved', { partition, line: fact(a.line), file: a.file });
  if (a.why === 'unreadable') return t(Object.hasOwn(UNREADABLE, a.cause ?? '') ? UNREADABLE[a.cause] : 'auth.alarm.journal_unreadable', { partition });
  return t('auth.alarm.journal_chain', { partition, line: fact(a.line) });
}

/**
 * An alarm the tower raised, in the interface's words — the page's banner and the connection sheet say it alike (main.js
 * imports it). The door's (a link opened twice, too many tickets, the token rotated) as before; answering's by ANSWER_ALARM;
 * a broken journal's naming its account among `parts`, the accounts the health lists (chainWords).
 * @param {object} a @param {object[]|null} [parts] the health's pilot.parts
 */
export function alarmWords(a, parts = null) {
  if (a?.what === 'journal_chain') return chainWords(a, parts);
  if (Object.hasOwn(ANSWER_ALARM, a?.what ?? '')) {
    const kind = Object.hasOwn(ANSWER_KIND, a.kind ?? '') ? t(ANSWER_KIND[a.kind]) : '?';
    return t(ANSWER_ALARM[a.what], { pid: fact(a.pid), port: fact(a.port), kind });
  }
  const kind = tOr(`pg.alarm.kind.${a.kind}`, t('pg.alarm.kind.other'));
  const n = a.what === 'ticket_limit' ? a.limit : a.what === 'throttled' ? a.fails : a.times;
  return tOr(`auth.alarm.${a.what}`, t('pg.alarm.other'), { kind, first: a.first?.peer || '?', again: a.again?.peer || '?', n: n ?? '?', by: a.by || '?' });
}

/** The page's alarm banners at once, besides the broken journals' (one per account, and accounts are few). */
const BANNERS_MAX = 3;
/**
 * Which banner an alarm takes: one per kind of alarm and client kind — a newer one puts the older away — and one per
 * account for a broken decision journal (D113), which carries no kind: every broken account keeps a banner of its own.
 */
const bannerOf = (a) => (a?.what === 'journal_chain' ? `journal_chain:${typeof a.partition === 'string' ? a.partition : ''}` : `${a?.what}:${a?.kind ?? ''}`);
/**
 * The page's banners once an alarm is heard (main.js): it takes its banner's place, with a key of its own made from the
 * time it was heard (`at`). Of the others the last BANNERS_MAX stay; no broken journal's is pushed out by them.
 * @param {object[]} list @param {object} a the alarm as the stream gave it @param {number} at @returns {object[]}
 */
export function heardAlarm(list, a, at) {
  const slot = bannerOf(a);
  const next = [...list.filter((x) => bannerOf(x) !== slot), { ...a, key: `${slot}:${at}` }];
  const others = new Set(next.filter((x) => x.what !== 'journal_chain').slice(-BANNERS_MAX));
  return next.filter((x) => x.what === 'journal_chain' || others.has(x));
}
/**
 * The banners to show now: a broken journal's only while health says the autopilot is on (D112) — put away while it is
 * off, and back once it is on again, unless the person closed it.
 * @param {object[]} list @param {object|null} health @returns {object[]}
 */
export function alarmsShown(list, health) {
  return list.filter((a) => a.what !== 'journal_chain' || health?.pilot?.enabled === true);
}

/** "m:ss" until a moment. */
const left = (until, now) => { const s = Math.max(0, Math.round((until - now) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** The ticket just made: shown once, counting down to when it is gone. */
function Ticket({ minted }) {
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState('');
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const gone = now >= minted.expiresAt;
  const copy = async () => {
    try { await navigator.clipboard.writeText(minted.ticket); setCopied('copied'); } catch { setCopied('failed'); }
  };
  return html`<div class="cl-ticket" role="status">
    <p><b>${t('auth.ticket.terminal')}</b>${minted.label ? html` · <span translate=${false}>${minted.label}</span>` : ''}</p>
    ${gone ? html`<p class="form-error">${t('cl.ticket.gone')}</p>` : html`<div class="row">
      <code class="cmd" translate=${false}>${minted.ticket}</code>
      <button class="btn is-small cl-copy" onClick=${copy}>${t('cl.ticket.copy')}</button>
      ${copied === 'copied' && html`<span class="muted">${t('cl.ticket.copied')}</span>`}
      ${copied === 'failed' && html`<span class="form-error">${t('nt.copy.failed')}</span>`}
    </div>
    <p class="muted"><span class="cl-left">${t('cl.ticket.left', { left: left(minted.expiresAt, now) })}</span> · ${t('cl.ticket.once')}</p>
    <p class="muted">${t('cl.mint.how')}</p>`}
  </div>`;
}

/**
 * What happens while nobody watches, as the policy in force says it (D80): where an approval request goes — the
 * terminal, which a headless session cannot answer, so there it ends up denied; Claude Code's own check when the gate
 * steps aside; nowhere when the gate is off — and how turn-end directives go: none while turn-end delivery is off
 * (`directives.onStop` false), else how far they chain. The briefing says a line of it only when it changes what the
 * human does. A fact the health does not carry is not said (a snapshot's carries neither).
 * @param {{gate?:object, directives?:{chain?:number, onStop?:boolean}}|null} health
 * @returns {Array<{key:string, n?:number}>}
 */
export function awayFacts(health) {
  const gate = health?.gate;
  const dirs = health?.directives;
  const out = [];
  if (gate) out.push({ key: gate.enabled !== true ? 'cl.away.off' : gate.whenUnwatched === 'pass' ? 'cl.away.pass' : 'cl.away.ask' });
  if (dirs?.onStop === false) out.push({ key: 'cl.away.onStop.off' });
  else if (dirs?.onStop === true && Number.isInteger(dirs.chain)) out.push(dirs.chain === 0 ? { key: 'cl.away.chain.off' } : { key: 'cl.away.chain', n: dirs.chain });
  return out;
}

/**
 * What the gate does beside where a request goes, each a line only where it changes what the human does (D80, C23): while
 * a hidden tab with notifications counts as watching (`gate.waitForNotified`, D90), that a request then waits in the tower
 * for the gate's time and notifies — and, if nobody comes, that the session waits that long before its terminal asks —;
 * and, while the gate is on, which tools it sees and which it does not (D88: file edits and web requests are Claude Code's
 * permission mode's). Nothing while the gate is off, or with no gate in the health (a snapshot's).
 * @param {{gate?:{enabled?:boolean, waitForNotified?:boolean, timeoutSec?:number}}|null} health
 * @returns {Array<{key:string, s?:number}>}
 */
export function gateFacts(health) {
  const gate = health?.gate;
  if (!gate || gate.enabled !== true) return [];
  const out = [];
  if (gate.waitForNotified === true && Number.isFinite(gate.timeoutSec)) out.push({ key: 'cl.away.notified', s: gate.timeoutSec });
  out.push({ key: 'cl.away.scope' });
  return out;
}

/**
 * Answering from the tower (D91), a line only while any kind is on (C23, D80): which kinds the tower answers, and — while
 * questions or plans are on — that they come to the tower only while someone watches this page (or a hidden tab with
 * notifications, under gate.waitForNotified: C6); with only a terminal watching, or nobody, the terminal asks them.
 * Permission checks come as approvals do, whoever watches (the gate's lines say where they go then). Nothing while all
 * are off or the health carries no answer policy (a tower before it, a snapshot).
 * @param {{gate?:{waitForNotified?:boolean}, answer?:{questions?:boolean, plans?:boolean, permissions?:boolean}}|null} health
 * @returns {Array<{key:string, q?:string, p?:string, r?:string}>}
 */
export function answerFacts(health) {
  const a = health?.answer;
  if (!a || typeof a !== 'object') return [];
  const on = (v) => t(v === true ? 'conn.on' : 'conn.off');
  if (a.questions !== true && a.plans !== true && a.permissions !== true) return [];
  const out = [{ key: 'conn.answer', q: on(a.questions), p: on(a.plans), r: on(a.permissions) }];
  if (a.questions === true || a.plans === true) out.push({ key: health?.gate?.waitForNotified === true ? 'cl.away.answer.notified' : 'cl.away.answer' });
  return out;
}

/**
 * The north-star policy in force (0.5.3, owner decision 4: every switch that touches session quality visible), always one
 * line: off, or the points at which a goal pinned in the tower goes into a session — only a pin, never the first request.
 * Nothing when the health carries no north-star policy (an older tower, a snapshot).
 * @param {{northStar?:{everyPrompts?:number, onCompact?:boolean, onResume?:boolean}}|null} health
 * @returns {Array<{key:string, when?:string}>}
 */
export function northStarFacts(health) {
  const ns = health?.northStar;
  if (!ns || typeof ns !== 'object') return [];
  const when = [
    ns.onCompact === true && t('w.north.compact'),
    ns.onResume === true && t('w.north.resume'),
    Number.isInteger(ns.everyPrompts) && ns.everyPrompts > 0 && t('cl.north.every', { n: ns.everyPrompts }),
  ].filter(Boolean);
  return [when.length ? { key: 'cl.north.on', when: when.join(' · ') } : { key: 'cl.north.off' }];
}

/**
 * All of those facts, for the connection sheet. While hooks cannot find the tower (health.state.found) none of them holds,
 * for no request comes here and nothing goes out: that alone is said.
 * @param {object|null} health @returns {Array<{key:string}>}
 */
export function leavingFacts(health) {
  if (health?.state?.found === false) return [{ key: 'state.notFound' }, { key: 'state.notFound.gate' }, { key: 'state.notFound.left' }];
  return [...awayFacts(health), ...gateFacts(health), ...answerFacts(health), ...northStarFacts(health)];
}

/** Those facts, always, in the connection sheet. */
function AwayFacts({ health }) {
  return html`<div class="cl-away">${leavingFacts(health).map((f) => html`<p key=${f.key}>${t(f.key, f)}</p>`)}</div>`;
}

/**
 * What this tower reads, always (D100): each directory it watches (and whether it is there), its sessions and those
 * archived, the sessions where hooks were seen, and the format drift — none, or the record kinds it does not know. The
 * briefing says a line of it only when the human has something to do about it. Nothing before the health has come.
 * @param {{health:object|null}} props
 */
function Reads({ health }) {
  if (!health) return null;
  const roots = Array.isArray(health.roots) ? health.roots : [];
  const drift = Object.keys(health.drift ?? {});
  return html`<div class="cl-reads">
    ${roots.map((r) => html`<p key=${r.root}>${t('health.watch')} <span class="mono" translate=${false}>${r.root}</span>${r.exists === false && html` <span class="form-error">— ${t('health.noroot')}</span>`}</p>`)}
    <p>${t('health.sessions', { n: health.sessions, a: health.archived })} · ${t('health.hooks', { n: health.hooked })}</p>
    <p>${drift.length ? t('health.drift', { kinds: drift.join(', ') }) : t('health.nodrift')}</p>
  </div>`;
}

/**
 * @param {{now:number, onClose:()=>void}} props
 */
export function ClientsSheet({ now, onClose }) {
  const [data, setData] = useState(null);
  const [health, setHealth] = useState(null);
  const [error, setError] = useState('');
  const [label, setLabel] = useState('');
  const [minted, setMinted] = useState(null);
  const [asking, setAsking] = useState(false);       // the rotation's confirmation is open
  const [rotated, setRotated] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const load = () => {
    api.clients().then((r) => { setData(r); setError(''); }, (e) => setError(explain(e)));
    api.health().then(setHealth, () => {});
  };
  useEffect(() => { load(); }, []);
  useModal(box, onClose);
  const run = async (work) => {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(explain(e)); } finally {
      setBusy(false); load();
      // The button switched itself off while it worked and the focus fell to the page: it comes back to the sheet,
      // so that Escape still closes it.
      if (document.activeElement === document.body) box.current?.focus();
    }
  };
  const revoke = (c) => run(() => api.revoke(c.id));
  const mint = () => run(async () => {
    const r = await api.tickets('terminal', label.trim());
    setMinted({ ticket: r.ticket, label: r.label ?? label.trim(), expiresAt: r.expiresAt });
    setLabel('');
  });
  const rotate = () => run(() => api.rotate().then((r) => {
    // First of all, before anything else can ask the tower: this tab's own requests go with the new token.
    store('centaur.token', r.token);
    setRotated(true); setAsking(false); setMinted(null);
  }));
  const clients = data?.clients ?? [];
  const tickets = data?.tickets ?? [];
  const alarms = (data?.alarms ?? []).slice(-ALARMS_SHOWN).reverse();
  const watchers = Array.isArray(health?.watchers) ? health.watchers : [];
  return html`<div class="sheet-backdrop" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section class="sheet modal clients" role="dialog" aria-modal="true" aria-label=${t('pg.clients.h')} tabindex="-1" ref=${box}>
      <header class="modal-head"><h2>${t('pg.clients.h')}</h2><button class="btn is-small" onClick=${onClose}>${t('act.close')}</button></header>
      ${error && html`<p class="form-error" role="alert">${error}</p>`}

      <div class="cl-tab">
        <h3>${t('cl.tab.h')}</h3>
        ${health?.you && html`<p>${t('cl.tab.you', { label: health.you.label || health.you.kind })} <span class="muted">(${tOr(`pg.clients.kind.${health.you.kind}`, health.you.kind)})</span></p>`}
        ${health && html`<p class="muted">${watchers.length ? t('cl.tab.watchers', { list: watchers.map((w) => `${w.label || tOr(`pg.clients.kind.${w.kind}`, w.kind)} ${ago(w.at, now)}`).join(', ') }) : t('cl.tab.nobody')}</p>`}
        <h3>${t('nf.h')}</h3>
        <${NotifyToggle} />
        <h3>${t('cl.away.h')}</h3>
        <${AwayFacts} health=${health} />
      </div>

      <h3>${t('cl.terms.h')}</h3>
      ${!data && !error && html`<p class="muted">${t('pg.loading')}</p>`}
      ${data && html`<table class="table"><thead><tr><th>${t('pg.clients.who')}</th><th>${t('pg.clients.kind')}</th><th class="num">${t('pg.clients.seen')}</th><th></th></tr></thead>
        <tbody>${clients.map((c) => html`<tr key=${c.id} data-client=${c.id}><td translate=${false}>${c.label || c.id}${c.connected ? html` <span class="flag">${t('pg.clients.on')}</span>` : ''}</td>
          <td>${tOr(`pg.clients.kind.${c.kind}`, c.kind)}</td><td class="num muted">${c.seen ? ago(c.seen, now) : '—'}</td>
          <td><button class="linkish cl-revoke" disabled=${busy} onClick=${() => revoke(c)}>${t('pg.clients.revoke')}</button></td></tr>`)}
        ${!clients.length && html`<tr><td colspan="4" class="muted">${t('pg.clients.none')}</td></tr>`}</tbody></table>
        ${tickets.length > 0 && html`<p class="muted">${t('pg.clients.tickets', { n: tickets.length })}</p>`}`}
      <div class="row cl-mint-row">
        <input class="cl-label" type="text" maxlength="60" placeholder=${t('cl.mint.label')} aria-label=${t('cl.mint.label')} value=${label} onInput=${(e) => setLabel(e.target.value)} />
        <button class="btn is-small cl-mint" disabled=${busy} onClick=${mint}>${t('cl.mint')}</button>
      </div>
      ${minted && html`<${Ticket} key=${minted.ticket} minted=${minted} />`}

      <h3>${t('cl.alarms.h')}</h3>
      ${alarms.length ? html`<ul class="cl-alarms">${alarms.map((a, i) => html`<li key=${i}>${alarmWords(a, health?.pilot?.parts)}</li>`)}</ul>` : html`<p class="muted">${t('cl.alarms.none')}</p>`}

      <h3>${t('cl.health.h')}</h3>
      <${Reads} health=${health} />

      <div class="cl-rotate-box">
        ${rotated ? html`<p class="cl-rotated" role="status">${t('cl.rotate.done')}</p>`
          : asking ? html`<p>${t('cl.rotate.p')}</p><div class="row"><button class="btn is-deny cl-rotate-yes" disabled=${busy} onClick=${rotate}>${t('cl.rotate.confirm')}</button>
              <button class="btn" disabled=${busy} onClick=${() => setAsking(false)}>${t('act.cancel')}</button></div>`
          : html`<button class="btn cl-rotate" disabled=${busy} onClick=${() => setAsking(true)}>${t('cl.rotate')}</button>`}
      </div>
    </section>
  </div>`;
}
