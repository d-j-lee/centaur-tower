// The briefing: what needs the human, most urgent first — shown when no session is selected.
// (Requests waiting at the gate are not listed here: they sit above the pane, on every route.)
import { html, cx, useState } from './lib.js';
import { t } from './i18n.js';
import { ago, legible, legibleText, marked } from './format.js';
import { isSnapshot } from './api.js';
import { Lanes, spanHours } from './timeline.js';
import { Pieces, SessionName, isCommand, nameText } from './rack.js';
import { groupsOf, hookErrorsWords, signalWords, sinceWords } from './words.js';
import { foldWords, queueRows } from './queue.js';
import { sessionHash } from './route.js';
import { PoolBoard } from './notes.js';
import { FleetAssist } from './assist.js';
import { DirectionCard, partLabel } from './pilot.js';
import { closeNotifyLine, notifyLineClosed, notifyState, setNotify } from './notify.js';

function headline(sessions) {
  const count = (state) => sessions.filter((s) => s.status.state === state).length;
  const needs = count('needs_you');
  if (needs) return t('brief.h.needs', { n: needs });
  // A turn that was cut, ended on an error or with no text, or was stopped by a usage limit left no report.
  const unread = sessions.filter((s) => s.unread);
  if (unread.length) return t(unread.every((s) => s.status.reason === 'turn_done' && s.status.noReport !== true) ? 'brief.h.turn' : 'brief.h.look', { n: unread.length });
  const working = count('working');
  if (working) return t('brief.h.work', { n: working });
  return t('brief.h.calm');
}

/**
 * The tower's own face on the briefing (D96), or null: only where nothing waits for the human (`calm`: nothing in the queue,
 * no approval and nothing to put back, takenOutLines) and the board has sessions (an empty one draws the face in the
 * rack), its expression taken from the headline's own branch — the fleet at work, or at rest. A session waiting for the
 * human or a report not yet reviewed is what the headline says then: no face. Nor while the subtitle's place holds what
 * happened since the human last looked (`since`): that line drops whole groups where it lacks room (D80), and a face
 * beside it would take some.
 * @param {{sessions?:object[], calm?:boolean, since?:boolean}} o
 * @returns {'working'|'idle'|null}
 */
export function briefToolFace({ sessions = [], calm = false, since = false } = {}) {
  if (!calm || since || !sessions.length) return null;
  if (sessions.some((s) => s?.status?.state === 'needs_you') || sessions.some((s) => s?.unread)) return null;
  return sessions.some((s) => s?.status?.state === 'working') ? 'working' : 'idle';
}

/**
 * The briefing's subtitle: what happened across the fleet since the human last looked at each session (the overview's
 * fleetSince, in sinceWords' words and groups: what the cockpit opens with, D46, D65) when anything did; else the fixed
 * words that say how the page reads. Calm or not, what happened is what a human coming back asks first. With no queue to
 * read and something to put back all the same, neither of the fixed words is true: none is said.
 * @param {{fleetSince?:object|null}} overview @param {boolean} calm nothing waits for the human
 * @param {boolean} [queued] something waits in the queue or at the gate
 * @returns {{since:any[][]}|{key:string}|{}}
 */
export function briefSub(overview, calm, queued = !calm) {
  const since = groupsOf(sinceWords(overview?.fleetSince ?? null));
  if (since.length) return { since };
  return calm ? { key: 'brief.sub.calm' } : queued ? { key: 'brief.sub' } : {};
}

/**
 * The fleet's since in the subtitle's place, on its one line: its head and first group, then each group after its
 * separator. A group the line has no room for wraps out of sight (styles.css .brief-since), so the line drops whole
 * groups from the right and never re-words one (D70); the first is cut short only when it alone is wider than the line.
 * Its title and a screen reader say all of it.
 */
function SinceLine({ groups }) {
  const words = groups.map((g) => g.map((p) => p[1]).join('')).join(' · ');
  return html`<p class="brief-sub brief-since" title=${`${t('since.h')}: ${words}`}>
    <span class="since-first"><b class="brief-since-h">${t('since.h')}</b> <${Pieces} pieces=${groups[0]} /></span>
    ${groups.slice(1).map((g, i) => html`<span key=${i} class="since-more"><${Pieces} pieces=${[['dim', ' · '], ...g]} /></span>`)}
  </p>`;
}

/**
 * The one line the briefing says before the human leaves, and only when it changes what they do (D80): 'headless' — a
 * headless session is at work or waits while the gate, with nobody watching, asks the terminal (`whenUnwatched: "ask"`),
 * which a headless session cannot answer, so its approvals end up denied; not while hooks cannot find the tower, whose gate
 * then asks nothing —, else 'notify' — a session waits for the
 * human while notifications are off and still to be decided in this browser: never asked for (permission "default", a
 * browser's first state), and the line not closed here (`closed`). Allowed and turned off, the human chose that here;
 * blocked, unsupported or not a secure context, the button could not turn them on: the connection sheet says those.
 * Else null. A policy the page does not know (no health, a snapshot's) says nothing (P4); a snapshot notifies nobody
 * (`live`). The connection sheet says the same facts always.
 * @param {{sessions?:object[], health?:object|null, notice?:{on:boolean, can:string, closed?:boolean}, live?:boolean}} o
 *   notice: notifyState(), and whether the line was closed in this browser
 * @returns {'headless'|'notify'|null}
 */
export function awayWhy({ sessions = [], health = null, notice = { on: true, can: 'none' }, live = true } = {}) {
  const at = (s, states) => states.includes(s?.status?.state);
  const gate = health?.gate;
  if (gate?.enabled === true && health.state?.found !== false && gate.whenUnwatched === 'ask' && sessions.some((s) => s?.headless === true && at(s, ['working', 'needs_you']))) return 'headless';
  if (live && notice?.can === 'default' && notice.on !== true && notice.closed !== true && sessions.some((s) => at(s, ['needs_you']))) return 'notify';
  return null;
}

/**
 * That line: its words, and for notifications the button that turns them on (the browser asks on this click) and the
 * one that closes the line in this browser.
 */
function AwayLine({ why, onNotify, onClose }) {
  if (why === 'headless') return html`<p class="brief-away" role="status">${t('brief.away.headless')}</p>`;
  return html`<p class="brief-away" role="status">${t('brief.away.notify')} <button class="linkish brief-away-on" onClick=${onNotify}>${t('nf.on')}</button><button class="linkish brief-away-close" onClick=${onClose}>${t('act.close')}</button></p>`;
}

/** How many sessions a line of takenOutLines names; the number of the rest follows them. */
const OUT_NAMED = 3;
/**
 * What waits for the human since a restart of the tower, the last one or one before it (D6; the rows' `takenOut`): the
 * directives, then the north stars, each counted over the board, with the first few sessions it is of (`key`: its words, of
 * one session or of several). The restart changed what goes to those sessions, and only the human puts it back, so it is said until then.
 * @param {object[]} sessions @returns {{key:string, n:number, named:object[], more:number}[]}
 */
export function takenOutLines(sessions) {
  return [['brief.out.directives', 'brief.out.directives.one', (o) => o.directives], ['brief.out.north', 'brief.out.north.one', (o) => (o.northStar ? 1 : 0)]].flatMap(([key, one, count]) => {
    const of = sessions.filter((s) => s.takenOut && count(s.takenOut) > 0);
    return of.length ? [{ key: of.length === 1 ? one : key, n: of.reduce((n, s) => n + count(s.takenOut), 0), named: of.slice(0, OUT_NAMED), more: Math.max(0, of.length - OUT_NAMED) }] : [];
  });
}
function TakenOut({ lines }) {
  if (!lines.length) return null;
  return html`<div class="notice brief-out" role="status">${lines.map((l) => html`<p key=${l.key}>${t(l.key, { n: l.n })} ${
    l.named.map((s, i) => html`${i > 0 && ', '}<a key=${s.id} href=${sessionHash(s.id)} translate=${false}>${marked(nameText(s))}</a>`)}${l.more > 0 && ` ${t('brief.out.more', { n: l.more })}`}</p>`)}</div>`;
}

/** Things about the tower itself that change what the human can rely on. */
function Notices({ health, sessions, offline, onAckPolicy }) {
  // The hooks' error log grew since the tower started (every row says it alike: it is the tower's, not a session's).
  const hook = hookErrorsWords(sessions.some((s) => s.hookErrorsGrew === true));
  const hookLine = hook && html`<div class="notice is-hook-errors" role="status">${hook.map(([style, text]) => (style === 'bold' ? html`<code translate=${false}>${text}</code>` : html`<${Pieces} pieces=${[[style, text]]} />`))}</div>`;
  if (!health) return hookLine || null;
  const problems = Array.isArray(health.policy?.problems) ? health.policy.problems : [];
  return html`${hookLine}
    ${health.state?.writable === false && html`<div class="notice is-alarm" role="status">${t('state.unwritable')}${health.state.lastError && html` <span class="mono" translate=${false}>${health.state.lastError}</span>`}</div>`}
    ${problems.length > 0 && html`<div class="notice" role="status">${t('policy.problems')}<ul>${problems.map((p) => html`<li translate=${false}>${p}</li>`)}</ul></div>`}
    ${health.policyChanged && html`<div class="notice" role="status">${t('policy.changed')} <button class="linkish" disabled=${offline} onClick=${onAckPolicy}>${t('policy.ack')}</button></div>`}`;
}

/**
 * What about the tower's reading the human has to act on (D100), only then: a projects directory that is not there, record
 * kinds the tower does not know (format drift), sessions it could not read and records it could not interpret, and the
 * sessions archived away from the board with the way to them (not in a snapshot, which has no archive to open). What is
 * always so — where it looks, how many sessions and hooks — is the connection sheet's (clients.js). Null when none.
 */
function Health({ health, sessions }) {
  const drift = Object.keys(health.drift ?? {});
  const errors = Array.isArray(health.errors) ? health.errors : [];
  const missing = (Array.isArray(health.roots) ? health.roots : []).filter((r) => r.exists === false);
  const archived = health.archived > 0 && !isSnapshot;
  if (!missing.length && !drift.length && !errors.length && !(health.recordErrors > 0) && !archived) return null;
  // The session's own words, with their hidden characters marked (marked()), as the rack names it.
  const name = (id) => { const s = sessions.find((x) => x.id === id); return marked(s ? nameText(s) : id.slice(0, 8)); };
  return html`<div class="health">
    ${missing.map((r) => html`<div>${t('health.watch')} <b class="mono" translate=${false}>${r.root}</b> <span class="health-bad">— ${t('health.noroot')}</span></div>`)}
    ${drift.length > 0 && html`<div>${t('health.drift', { kinds: drift.join(', ') })}</div>`}
    ${errors.length > 0 && html`<div class="health-bad">${t('health.errors', { n: errors.length })}
      <ul>${errors.map((e) => html`<li><a href=${sessionHash(e.id)} translate=${false}>${name(e.id)}</a> — <span class="mono" translate=${false}>${e.message}</span></li>`)}</ul></div>`}
    ${health.recordErrors > 0 && html`<div class="health-bad">${t('health.records', { n: health.recordErrors })}</div>`}
    ${archived && html`<div>${t('health.archived', { a: health.archived })} · <a href="#/archive">${t('archive.open')}</a></div>`}
  </div>`;
}

/** One session of the queue: who, what it needs and for how long, and the way in. `member`: it stands under the folded row it is of. */
function QueueItem({ s, a, now, member = false }) {
  // What is to be looked at of a turn the human cut is the cut, and of one that ended with no text, its end: no report arrived.
  const none = a.code !== 'review' ? null : s.status.reason === 'interrupted' ? 'reason.interrupted' : s.status.noReport === true ? 'w.noReport' : null;
  const tag = none ? t(none) : signalWords(a, now);
  return html`<div class=${`queue-item st-${s.status.state} lv-${a.level}${member ? ' is-member' : ''}`}>
      <i></i>
      <div class="queue-body">
        <div class="queue-who" translate=${false}><${SessionName} s=${s} /><span class="queue-title">${marked(s.title)}</span></div>
        <div class="queue-what"><span class="tag">${tag}</span><span translate=${false}>${isCommand(s, a) ? legible(a.text || '') : marked(a.text || '')}</span></div>
      </div>
      <div class="queue-act"><span class="queue-age">${ago(a.since, now)}</span><a class="btn" href=${sessionHash(s.id)} aria-label=${`${t('act.open')} ${legibleText(nameText(s))}`}>${t('act.open')}</a></div>
    </div>`;
}

/** The sessions one usage limit stopped, on one row (queue.js); its button opens it to their own rows, on this page only. */
function QueueFold({ row, accounts, now }) {
  const [open, setOpen] = useState(false);
  const said = foldWords(row, accounts, now);
  return html`<div class=${`queue-item is-fold st-your_turn lv-${row.level}`}>
      <i></i>
      <div class="queue-body">
        <div class="queue-who"><b>${said.count}</b><span class="queue-title" translate=${false}>${marked(said.names)}</span></div>
        <div class="queue-what"><span class="tag">${said.what}</span><span translate=${false}>${marked(said.where)}</span></div>
      </div>
      <div class="queue-act"><span class="queue-age">${ago(row.since, now)}</span><button class="btn" aria-expanded=${open} onClick=${() => setOpen(!open)}>${open ? t('bay.hide') : t('bay.show')}</button></div>
    </div>
    ${open && row.members.map(({ s, a }) => html`<${QueueItem} key=${s.id} s=${s} a=${a} now=${now} member=${true} />`)}`;
}

/**
 * @param {{overview:object, health:object|null|false, timeline:object|null, now:number, offline:boolean, onAckPolicy:()=>void,
 *   news?:{pool:number}, assisted?:object|null, ToolFace?:Function|null, directions?:{partitions:object[]}|null,
 *   directionsLost?:boolean, openDirection?:string|null, onDirections?:(ask?:() => Promise<unknown>) => Promise<unknown>,
 *   onDirectionOpened?:() => void}} props news: how many pool frames the stream
 *   carried (the pool reads itself again) · assisted: the last run of the assisting session that started or ended (the
 *   fleet's has no session) · ToolFace: the tower's own face (D96, toolface.js), null while faces are off or it has not come ·
 *   directions: every account's directions (GET /api/autopilot/directions), none while the autopilot is off ·
 *   directionsLost: their last read failed (main.js loadDirections): the cards say so, as last read, or that line alone
 *   stands where they would, with none read yet ·
 *   openDirection: the account whose direction card is to be opened · onDirections: runs a card's write of the
 *   directions and has them read again (pilot.js DirectionCard onChanged) · onDirectionOpened: that card opened, so
 *   that the caller takes openDirection back (pilot.js DirectionCard onOpened)
 */
export function Briefing({ overview, health, timeline, now, offline, onAckPolicy, news = null, assisted = null, ToolFace = null, directions = null, directionsLost = false, openDirection = null, onDirections, onDirectionOpened = null }) {
  const sessions = overview.sessions;
  const rows = queueRows(sessions);
  const queued = rows.length > 0 || overview.approvals.length > 0;
  const takenOut = takenOutLines(sessions);
  const calm = !queued && !takenOut.length;
  const span = spanHours(timeline);
  const sub = briefSub(overview, calm, queued);
  // Read as the briefing is drawn (this browser's choice and what it allows); the button draws it again once they are on.
  // Closed, the line goes now even where storage is refused, and stays closed in this browser where it is kept.
  const [, turnedOn] = useState(0);
  const [closedNow, closeNow] = useState(false);
  const away = awayWhy({ sessions, health, notice: { ...notifyState(), closed: closedNow || notifyLineClosed() }, live: !isSnapshot });
  const notifyOn = async () => { await setNotify(true); turnedOn((n) => n + 1); };
  const notifyClose = () => { closeNotifyLine(); closeNow(true); };
  const face = ToolFace ? briefToolFace({ sessions, calm, since: !!sub.since }) : null;
  // While the autopilot is on, a direction card for each account stands where the fleet briefing card stood — with no
  // session too —, and that card right under them (D80). Its numbers are the overview's plan for the account.
  const parts = health?.pilot?.enabled === true && Array.isArray(directions?.partitions) ? directions.partitions : null;
  const lost = health?.pilot?.enabled === true && directionsLost === true;
  const planFor = (id) => (overview.plan && typeof overview.plan === 'object' && Object.hasOwn(overview.plan, id) ? overview.plan[id] : null);
  const head = html`<h1>${headline(sessions)}</h1>
    ${sub.since ? html`<${SinceLine} groups=${sub.since} />` : sub.key && html`<p class="brief-sub">${t(sub.key)}</p>`}`;
  return html`<div class="brief">
    ${face ? html`<div class=${cx('brief-head', 'has-face')}><${ToolFace} state=${face} cls="is-brief" /><div>${head}</div></div>` : head}
    ${away && html`<${AwayLine} why=${away} onNotify=${notifyOn} onClose=${notifyClose} />`}
    <${TakenOut} lines=${takenOut} />
    <${Notices} health=${health} sessions=${sessions} offline=${offline} onAckPolicy=${onAckPolicy} />
    ${rows.length > 0 && html`<div class="queue">
      ${rows.map((row) => (row.fold ? html`<${QueueFold} key=${row.key} row=${row} accounts=${overview.accounts} now=${now} />` : html`<${QueueItem} key=${row.key} s=${row.s} a=${row.a} now=${now} />`))}
    </div>`}
    <${PoolBoard} sessions=${sessions} offline=${offline} news=${news?.pool ?? 0} />
    ${parts && parts.map((p) => html`<${DirectionCard} key=${p.id} part=${p} plan=${planFor(p.id)} sessions=${sessions} many=${parts.length > 1} label=${partLabel(p, parts)} open=${openDirection === p.id} offline=${offline} lost=${lost} onChanged=${onDirections} onOpened=${onDirectionOpened} />`)}
    ${!parts && lost && html`<section class="sheet ap-dir"><p class="muted ap-dir-lost" role="status">${t('ap.dir.lost')}</p></section>`}
    ${sessions.length > 0 && html`<${FleetAssist} assisted=${assisted} health=${health} offline=${offline} />`}
    ${sessions.length > 0 && html`<div class="section-head"><h2>${span ? t('brief.timeline', { h: span }) : t('brief.timeline.any')}</h2><span class="muted">${t('brief.timeline.sub')}</span></div>
      <${Lanes} data=${timeline} limit=${8} sessions=${sessions} />`}
    ${health && html`<${Health} health=${health} sessions=${sessions} />`}
  </div>`;
}
