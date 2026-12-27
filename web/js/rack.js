// The rack: every session as one strip, grouped into four bays by what it needs from the human. A strip says its facts in
// the words every other surface says them with (./words.js, D46): the state with its basis, the signal a line tells, the
// evidence, the context.
import { html, cx, useState } from './lib.js';
import { t } from './i18n.js';
import { LOOP_SIGNALS, toldSignal, signalLabel, evidenceLabel, stateWords, contextLevelOf, sinceWords, STATE_GLYPH, STATE_STYLE, WAKE_GLYPH } from './words.js';
import { ago, legible, marked } from './format.js';
import { isSnapshot } from './api.js';
import { Icon } from './icons.js';
import { sessionHash } from './route.js';
import { deliveryOf } from './delivery.js';

const BAYS = ['needs_you', 'working', 'your_turn', 'idle'];
const BAY_LIMIT = 7;
// A report without proof behind it gets a mark on its strip. Three different facts, three different marks:
// checked before the last change · never checked · checked, but the result cannot be read.
const EVIDENCE_MARKS = ['stale', 'none', 'unclear'];

/** The evidence state of an overview row (a string) or of a session's detail (an object, as the deck has it). */
const evidenceOf = (s) => (typeof s.evidence === 'string' ? s.evidence : s.evidence?.state ?? null);

/**
 * The evidence mark a strip carries, or null: a report (your turn) without proof behind it, or failing checks its
 * now-line does not say because it tells a signal first (a failed turn: stripNow()'s `evidence`).
 */
export function evidenceMarkOf(s, line = stripNow(s)) {
  const ev = evidenceOf(s);
  if (s.status.state !== 'your_turn') return null;
  return EVIDENCE_MARKS.includes(ev) ? ev : line.evidence ?? null;
}

/**
 * One name for a session on every surface: the row's `label` — the name it was given, else its checkout, "repo
 * ⑂worktree" (src/store/index.js summary) — with the project second where the label does not already say it. A row
 * without a label (an older snapshot, the fleet jobs route) is named by its name, else its branch, else its project.
 * @param {{label?:string|null, name?:string|null, branch?:string|null, project?:string|null}} s
 * @returns {{label:string, project:string|null}}
 */
export function nameOf(s) {
  const text = (v) => (typeof v === 'string' && v ? v : '');
  const project = text(s?.project);
  const label = text(s?.label) || text(s?.name) || text(s?.branch) || project;
  return { label, project: project && !label.includes(project) ? project : null };
}

/** The same name as plain text, for a title, a notification, a list's option: "release-cleanup · mobile-app" ('' for none). */
export function nameText(s) {
  const { label, project } = nameOf(s);
  return project ? `${label} · ${project}` : label;
}

/** The session's name, its project second: "release-cleanup · mobile-app". Transcript-made words: never translated. */
export function SessionName({ s }) {
  const { label, project } = nameOf(s);
  return html`<b class="session-name" translate=${false}>${marked(label)}</b>${project && html`<span class="session-project" translate=${false}> · ${marked(project)}</span>`}`;
}

/** Who comes first for the review keys: the cockpit's order (src/core/fleet.js compare, which a unit test holds equal). */
const URGENT_ORDER = { needs_you: 0, your_turn: 1, working: 2, idle: 3 };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const urgency = (a, b) => (URGENT_ORDER[a.status?.state] ?? 4) - (URGENT_ORDER[b.status?.state] ?? 4)
  || (a.status?.state === 'your_turn' ? Number(b.unread === true) - Number(a.unread === true) : 0)
  || num(b.score) - num(a.score) || num(b.status?.since) - num(a.status?.since) || String(a.id).localeCompare(String(b.id));

/**
 * The session the review key `0` opens: the one the cockpit's `0` focuses — whoever waits for the human (the
 * loudest first), then a report not yet seen, then work, then rest. Null for an empty board.
 * @param {object[]} sessions the board's rows @returns {string|null}
 */
export function urgentOf(sessions) {
  const list = (Array.isArray(sessions) ? sessions : []).filter((s) => s && typeof s === 'object');
  return list.length ? [...list].sort(urgency)[0].id : null;
}

/**
 * The session the review key `u` opens: the next report not yet seen after `at` in the board's order, round to the first.
 * @param {object[]} sessions the board's rows, in its order @param {string|null} at the open session @returns {string|null}
 */
export function nextUnseen(sessions, at) {
  const list = Array.isArray(sessions) ? sessions : [];
  const unseen = (s) => s?.status?.state === 'your_turn' && s.unread === true;
  const from = list.findIndex((s) => s.id === at);
  return [...list.slice(from + 1), ...list.slice(0, from + 1)].find((s) => unseen(s) && s.id !== at)?.id ?? null;
}

/** A strip's state as its title and a screen reader say it, with "(추정)" when it was inferred: "쉬는 중 (추정)". */
export const stripState = (s) => stateWords(s.status.state, s.status.basis);

/** The text of pieces from ./words.js. */
const words = (pieces) => pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');

function EvidenceMark({ state }) {
  if (state === 'none') return html`<${Icon} name="unchecked" />`;
  return state === 'unclear' ? '?' : state === 'failing' ? '✕' : '△';
}

// Signals whose text is a command line: the check that fails or hides its result, the call that keeps failing or being refused.
const COMMAND_SIGNALS = ['failing', 'check_failed', 'unclear', ...LOOP_SIGNALS];

/**
 * Whether a signal's text is a command line, to be shown as it runs (legible()): a check's, a failing call's,
 * or the shell command the session waits on — which the tower writes as "<tool>: <command>".
 */
export function isCommand(s, a) {
  if (!a) return false;
  if (COMMAND_SIGNALS.includes(a.code)) return true;
  const tool = s.activity?.tool;
  return !!tool && tool.cls === 'run' && typeof a.text === 'string' && a.text === `${tool.name}: ${tool.label}`;
}

/**
 * The one line a strip shows under the intent: what the session needs or is doing right now. Its tag says a signal or
 * the evidence in the words of ./words.js: waiting on the human, what it waits for; working, calls that keep failing or
 * being refused, else the tool at work; a report, the signal every line tells (a failed turn, a stop by a usage limit with
 * the time it lifts, a check failed with nothing changed), else failing checks as the evidence says them; a turn the human
 * cut, that it was cut; one that ended with no text, that it left no report.
 * command: the text is a command line (a shell call, a check), not what someone said.
 * said: the text is what the session said last (its report, a failed turn's last words): the deck's turn pane says those
 * words, so its status line refers to them (deck.js statusRef). report: the tag is the report's own word ("보고"), not a
 * signal or a reason.
 * evidence: 'failing' where the tag tells a signal and the checks fail too: said beside it (the strip's mark, the deck).
 * @param {object} s an overview row or a session's detail @param {number} [now] the page's clock, to place a time by
 */
export function stripNow(s, now) {
  const state = s.status.state;
  const top = s.attention[0];
  const told = toldSignal({ state, reason: s.status.reason, until: s.status.until, auto: s.status.auto, signal: top });
  const tag = (a) => words(signalLabel(a.code, a.n, a.level, { until: a.until, now, auto: a.auto === true }));
  if (state === 'needs_you') return { tag: tag(told ?? top ?? { code: s.status.reason }), text: top ? top.text : '', command: isCommand(s, top) };
  if (state === 'working') {
    const loop = s.attention.find((a) => LOOP_SIGNALS.includes(a.code));
    if (loop) return { tag: tag(loop), text: loop.text, alarm: true, command: true };
    if (s.activity.tool) return { tag: t(`cls.${s.activity.tool.cls}`), text: s.activity.tool.label, command: s.activity.tool.cls === 'run' };
    return { tag: s.status.reason === 'background' ? t('reason.background') : '', text: s.activity.task || s.activity.said || '', said: !s.activity.task && !!s.activity.said };
  }
  if (state === 'your_turn') {
    if (told) {
      const a = s.attention.find((x) => x.code === told.code) ?? told;
      return { tag: tag(told), text: a.text ?? '', alarm: true, command: isCommand(s, a), said: told.code === 'turn_failed', evidence: evidenceOf(s) === 'failing' ? 'failing' : null };
    }
    if (evidenceOf(s) === 'failing') {
      const failing = s.attention.find((a) => a.code === 'failing');
      return { tag: words(evidenceLabel('failing')), text: failing?.text ?? '', alarm: true, command: isCommand(s, failing) };
    }
    // The human cut it: the last words said before the cut are no report.
    if (s.status.reason === 'interrupted') return { tag: t('reason.interrupted'), text: s.activity.said || '', said: true };
    // It left no text: that is all the line says, as the terminals' (src/cli/lines.js), and no earlier words beside it.
    if (s.status.noReport === true) return { tag: t('w.noReport'), text: '' };
    return { tag: t('reason.turn_done'), text: s.status.report ?? s.activity.said ?? '', said: true, report: true };
  }
  return { tag: t(`reason.${s.status.reason}`), text: s.activity.said || '', said: true };
}

/** stripNow()'s text as it is shown: a command line as it runs, anything else with its hidden characters marked. */
export const nowText = (line) => (line.command ? legible(line.text) : marked(line.text));

/** The fuel gauge shows its figure from this percentage; it warns at the context's level (words.js contextLevelOf). */
export const FUEL_SHOWN = 70;
const FUEL_LEVEL = ['', 'is-warn', 'is-crit'];
/** The gauge's title: the context in use, in the words every line says it with. */
export const fuelTitle = (pct) => t('sig.context_high', { n: pct });

export function Fuel({ pct, bare }) {
  return html`<span class=${cx('fuel', FUEL_LEVEL[contextLevelOf(pct)])} title=${fuelTitle(pct)}>
    ${!bare && pct >= FUEL_SHOWN && html`<span>${pct}%</span>`}
    <span class="fuel-bar"><i style=${`width:${Math.max(2, pct)}%`}></i></span>
  </span>`;
}

/**
 * Pieces from ./words.js ([style, text]) as spans: each style word a class (`is-dim`, `is-red`, `is-bold`, …) that the page
 * colours as the terminals do. The text is drawn with the marks of its hidden characters (marked()): a piece may carry a
 * session's words (a worktree's name, a branch).
 * @param {{pieces:[string,string][]|null, cls?:string}} props
 */
export function Pieces({ pieces, cls }) {
  return html`<span class=${cx('pieces', cls)}>${(pieces ?? []).map(([style, text], i) => html`<span key=${i} class=${style ? style.split(' ').filter(Boolean).map((w) => `is-${w}`).join(' ') : undefined}>${marked(text)}</span>`)}</span>`;
}

/**
 * How many things happened since the human last looked (src/core/flow.js sinceOf, the row's `since`): the automatic turns,
 * the workflow runs that ended, pushes, pull requests, compactions and stops by a usage limit — the events sinceWords()
 * counts; the files changed and the checks are said in its words, not counted here. 0 for none or no `since`.
 */
export function sinceCount(since) {
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  if (!since || typeof since !== 'object') return 0;
  const sum = (o) => (o && typeof o === 'object' ? Object.values(o).reduce((a, v) => a + n(v), 0) : 0);
  return sum(since.turns?.auto) + sum(since.runsEnded) + n(since.outbound?.push) + n(since.outbound?.pr) + n(since.compactions) + n(since.rateLimited);
}

/** A strip's count of what happened since the human last looked ("+3"), its title saying it in sinceWords' words. */
function SinceFlag({ since }) {
  const n = sinceCount(since);
  const said = n ? sinceWords(since) : null;
  if (!said) return null;
  const words = `${t('since.h')}: ${said.map((p) => p[1]).join('')}`;
  return html`<span class="flag is-since" title=${words}>${`+${n}`}<span class="sr">${words}</span></span>`;
}

/** Whether a stop request stands for the session — the row's `stop`, armed or applied (D85): the strip's ■ says it. */
export const stopStands = (s) => s?.stop === 'armed' || s?.stop === 'applied';

/**
 * The strip's ■ while a stop stands: news while it may reach the session, the alarm while the index says it does not
 * (the row's `stopNote`, D85) — its title then the deck's words for it, press Esc in its terminal — as ✎n is an alarm
 * where no hook was seen (H10). Null when no stop stands.
 * @param {object} s the row @returns {{cls:'is-hold'|'is-alarm', title:string}|null}
 */
export function stopFlag(s) {
  if (!stopStands(s)) return null;
  return s.stopNote === 'unreached' ? { cls: 'is-alarm', title: t('stop.unreached') } : { cls: 'is-hold', title: t('stop.flag') };
}

/**
 * What ✎n counts, as the delivery model reads an item (web/js/delivery.js deliveryOf `item`): one already waiting at the
 * desk, left there before a wake was asked for (no `wakeAt`). The row carries no items, and none needs to: one the human
 * sends by waking is handed to the waiter at once (src/server/routes/wake.js handOver) — it does not wait —, so a waiting
 * item never wakes the session by itself (design-wake §6.3; web/js/notes.js itemWake only offers to).
 */
const WAITING = Object.freeze({ when: 'now' });
/**
 * The strip's ✎n: its title says, with how many directives wait, when they go — the sentence every surface says
 * (web/js/delivery.js, D84) in its few words, for an item already waiting: on a session that can be woken, not by waking
 * it, as the item itself says (dl.s.noWake) —, and it is an alarm where no hook was seen from the session, so nothing it
 * holds goes anywhere (H10).
 * @param {object} s the row · @param {number} [now] @returns {{cls:'is-hold'|'is-alarm', title:string}}
 */
export function directiveFlag(s, now) {
  const dl = deliveryOf(s, 'now', { now, item: WAITING });
  return { cls: dl.alarm ? 'is-alarm' : 'is-hold', title: `${t('flag.directive', { n: s?.directivesPending ?? 0 })} · ${t(dl.short, dl.vars)}` };
}

/**
 * The strip's call: the session's name, its project under it (the wide layouts put them on one line). While a stop stands,
 * ■ leads the name on that line (C20): on the call's line above the face, in the alarm's colours while it is not reaching
 * the session (stopFlag), its title what it is.
 */
function CallName({ s }) {
  const { label, project } = nameOf(s);
  const flag = stopFlag(s);
  const stop = flag && html`<span class=${`flag ${flag.cls} is-stop`} title=${flag.title}>■<span class="sr">${flag.title}</span></span>`;
  return html`<b>${stop}${marked(label)}</b>${project && html`<span><span class="call-sep" aria-hidden="true">· </span>${marked(project)}</span>`}`;
}

/**
 * A session's face (D95), where faces are on (`faces`, main.js): a still picture of the kind of work the kit read, its
 * expression the state the strip or the deck's status line says (the alarm of its line first), its title the kind — never
 * a name. Decoration only: hidden from a screen reader, which hears the strip's state and name. It is a 28 px disc of the
 * picture's head (faces.js faceCrop: the picture drawn larger and placed in the disc, a style object, no markup): from
 * 1200 px a strip's stands in its tab's column, under the state's glyph, deck open or not; the deck's head draws it on its
 * line of facts (styles.css).
 * The place is the switch's, not the picture's: where `room` is set (faces on, the kit still coming or come) the place is
 * drawn empty until a picture stands in it, so nothing moves when one arrives — and a picture that does not load leaves
 * it empty, never the browser's broken-image box. A picture is fetched only where it is drawn (loading="lazy": a face
 * the width hides is not fetched).
 * @param {{face:object|null, cls:string, room?:boolean}} props face: faces.of()'s · room: keep the face's place
 */
export function Face({ face, cls, room = false }) {
  const [lost, setLost] = useState(null);   // the picture that did not load
  if (face && face.src !== lost) {
    const c = face.crop;
    const place = c ? { left: `${c.x}px`, top: `${c.y}px`, width: `${c.z}px`, height: `${c.z}px` } : { left: '0', top: '0', width: '100%', height: '100%' };
    // loading before src: an image starts to load once it has a source, unless it is lazy by then.
    return html`<span class=${cls} aria-hidden="true" title=${face.title} data-kind=${face.kind} data-state=${face.state}><img loading="lazy" src=${face.src} alt="" data-motion="off" draggable=${false} style=${place} onError=${() => setLost(face.src)} /></span>`;
  }
  return room ? html`<i class=${cls} aria-hidden="true"></i>` : null;
}

/** ✎n as directiveFlag() says it. */
function DirectiveFlag({ s, now }) {
  const f = directiveFlag(s, now);
  return html`<span class=${cx('flag', f.cls, 'is-directive')} title=${f.title}>✎${s.directivesPending}</span>`;
}

function Strip({ s, selected, now, faces }) {
  const state = s.status.state;
  const line = stripNow(s, now);
  const evidence = evidenceMarkOf(s, line);
  // The age is drawn twice and shown once (styles.css): from 981 px it ends the now-line's row, in its own width, after the
  // now-line; narrower, the side holds it, in the room of its widest label (D79).
  const age = ago(s.status.since, now);
  // The face's place is the switch's (D95): every strip keeps it while faces are on, whether its picture has come or not —
  // it stands in the tab's column, whatever the strip's title.
  const room = !!faces;
  const face = room ? faces.of(s, line.alarm === true) : null;
  return html`<a class=${cx('strip', `st-${state}`, state === 'needs_you' && 'is-cocked', selected && 'is-selected', s.unread && 'is-unread', room && 'has-face')}
      href=${sessionHash(s.id)} aria-current=${selected ? 'true' : undefined} data-session=${s.id}>
    <span class="strip-tab" title=${stripState(s)}><span class="strip-glyph" aria-hidden="true">${STATE_GLYPH[state] ?? '·'}</span><span class="sr">${stripState(s)}</span></span>
    <span class="strip-box strip-call" translate=${false}><${CallName} s=${s} /></span>
    <${Face} face=${face} cls="strip-face" room=${room} />
    <span class="strip-box strip-main">
      <span class="strip-intent" translate=${false}>${marked(s.title)}</span>
      <span class="strip-nowline"><span class=${cx('strip-now', line.alarm && 'is-alarm')}>${line.tag && html`<span class="tag">${line.tag}</span>`}<span translate=${false}>${nowText(line)}</span></span><span class="strip-time">${age}</span></span>
    </span>
    <span class="strip-box strip-side">
      <span class="strip-time">${age}</span>
      <span class="strip-flags">
        ${s.error && html`<span class="flag is-alarm" title=${`${t('strip.error')} — ${s.error}`}>!<span class="sr">${t('strip.error')}</span></span>`}
        ${s.directivesPending > 0 && html`<${DirectiveFlag} s=${s} now=${now} />`}
        ${evidence && html`<span class=${cx('flag', evidence === 'failing' ? 'is-alarm' : 'is-hold')} data-evidence=${evidence} title=${t(`ev.${evidence}.mark`)}><${EvidenceMark} state=${evidence} /><span class="sr">${t(`ev.${evidence}`)}</span></span>`}
        <${SinceFlag} since=${s.since} />
        <${Fuel} pct=${s.context.pct} />
      </span>
    </span>
  </a>`;
}

function Bay({ state, sessions, selectedId, now, faces }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(state !== 'idle');
  const shown = all ? sessions : sessions.slice(0, BAY_LIMIT);
  const head = html`<b>${t(`state.${state}`)}</b><span class="n">${sessions.length}</span>`;
  return html`<section class=${`bay st-${state}`} aria-label=${t(`state.${state}`)}>
    ${state === 'idle'
      ? html`<button class="bay-head" onClick=${() => setOpen(!open)} aria-expanded=${open}>${head}<span class="hint">${open ? t('bay.hide') : t('bay.show')}</span></button>`
      : html`<div class="bay-head">${head}</div>`}
    ${open && shown.map((s) => html`<${Strip} key=${s.id} s=${s} selected=${s.id === selectedId} now=${now} faces=${faces} />`)}
    ${open && !sessions.length && state !== 'idle' && html`<p class="bay-empty">${t(`bay.empty.${state}`)}</p>`}
    ${open && sessions.length > BAY_LIMIT && html`<button class="linkish" style="margin-top:6px" onClick=${() => setAll(!all)}>${all ? t('bay.less') : t('bay.more', { n: sessions.length - BAY_LIMIT })}</button>`}
  </section>`;
}

/** `<root>/projects` as the tower's own machine would write it. */
const projectsDir = (root) => `${root.replace(/[\\/]+$/, '')}${root.includes('\\') && !root.includes('/') ? '\\' : '/'}projects`;

/** Words with a command in the place of {cmd}: the command drawn as code, never the words as HTML (D100). */
function withCode(text, cmd) {
  const at = text.indexOf('{cmd}');
  return at < 0 ? text : html`${text.slice(0, at)}<code translate=${false}>${cmd}</code>${text.slice(at + '{cmd}'.length)}`;
}

/**
 * The demo command the empty rack names, as README's first steps type it in the downloaded folder (`centaur` alone is a
 * command only after `npm i -g .`), on the port after the page's: a tower serves the page there, so the demo, typed as
 * shown, starts beside it (the port before, on the last one). An address that names no port — the scheme's own, or a
 * snapshot, which no tower serves — is read as the tower's default, 7373.
 * @param {string} [port] the page's, as location.port says it
 */
export function demoCommand(port = isSnapshot ? '' : globalThis.location?.port) {
  const at = Number(port) || 7373;
  return `node bin/centaur.js demo --port ${at < 65535 ? at + 1 : at - 1}`;
}

/**
 * An empty board says why it is empty, as far as the tower knows. Where nothing is wrong (no session yet, or every one
 * archived) and faces are on, the tower's own face stands first (D96: `ToolFace`, toolface.js, loaded by main.js), at
 * rest — the screen says nothing works yet; where a projects directory is missing, a problem to fix, none. With no session
 * to show, either way, the demo's command stands last: how to look around before there is one.
 */
function Empty({ health, ToolFace = null }) {
  if (health === null) return null;      // not known yet: better nothing for a moment than the wrong reason
  const face = ToolFace && html`<${ToolFace} state="idle" cls="is-rack" />`;
  const look = withCode(t('empty.look'), demoCommand());
  const none = html`<div class="empty">${face}<h2>${t('empty.h')}</h2><p>${t('empty.p')} ${look}</p></div>`;
  if (!health) return none;
  const missing = health.roots.filter((r) => r.exists === false);
  if (missing.length) {
    return html`<div class="empty"><h2>${t('empty.noroot.h')}</h2>
      ${missing.map((r) => html`<code class="cmd" translate=${false}>${projectsDir(r.root)}</code>`)}
      <p>${t('empty.noroot.p')}</p>
      <p>${look}</p></div>`;
  }
  if (health.archived > 0) {
    return html`<div class="empty">${face}<h2>${t('empty.archived.h', { n: health.archived })}</h2><p>${t('empty.archived.p')}</p>
      ${!isSnapshot && html`<p><a href="#/archive">${t('archive.open')}</a></p>`}</div>`;
  }
  return none;
}

/** The marks a strip shows, in the words of the deck: ✎ only where a strip shows ✎n (from 561 px, D79). */
const Legend = () => html`<p class="rack-legend">
  <span class="sr">${t('legend.h')}</span>
  <span><span class="flag is-hold">△</span>${t('ev.stale')}</span>
  <span><span class="flag is-hold"><${Icon} name="unchecked" /></span>${t('ev.none')}</span>
  <span><span class="flag is-hold">?</span>${t('ev.unclear')}</span>
  <span><span class="flag is-alarm">✕</span>${t('ev.failing')}</span>
  <span class="legend-directive"><span class="flag is-hold">✎</span>${t('legend.directive')}</span>
</p>`;

/** What each bay holds, in the words of README's 용어 and GUIDE's strip table. */
const BAY_WORDS = { needs_you: 'pg.read.zone.needs_you', working: 'pg.read.zone.working', your_turn: 'pg.read.zone.your_turn', idle: 'pg.read.zone.idle' };
/** The colour of each state in a terminal (STATE_STYLE, D78), in the words GUIDE's 터미널의 색 says it with. */
const TERM_WORDS = { working: 'pg.read.term.none', needs_you: 'pg.read.term.boldYellow', your_turn: 'pg.read.term.boldGreen', idle: 'pg.read.term.dim' };

/**
 * How to read the screen (the key sheet's 화면 읽는 법, D80), for the first ten minutes: the four bays with their glyphs and
 * what each holds; a strip's marks as the legend under the rack draws them, and the one for a record that could not be
 * read; what else the first screen draws beside the words — a strip's +n, the dot before a name not yet reviewed (not the
 * working ●), the context's line along a strip's edge, the round face in a strip's tab where faces are drawn (`faces`:
 * on, and not a snapshot — D95), the glyphs of what woke a turn (✓ is not a check that passed) —;
 * what the basis words say; what 검증됨 means and does not; and the colours of the terminals, drawn with their own styles
 * (STATE_STYLE, plain yellow apart from the bold yellow of a session waiting). The words are the ones README's 용어, GUIDE
 * and the rest of the page say them with; each wake glyph with the words the flow tab gives its turn.
 */
export function ReadGuide({ faces = false } = {}) {
  const term = BAYS.flatMap((st, i) => [...(i ? [['dim', ' · ']] : []), [STATE_STYLE[st], `${STATE_GLYPH[st]} ${t(`state.${st}`)}`], ['dim', ` ${t(TERM_WORDS[st])}`]])
    .concat([['dim', ' · '], ['red', t('pg.read.term.red')], ['dim', ' · '], ['yellow', t('pg.read.term.yellow')], ['dim', ' · '], ['bold', t('pg.read.term.bold')]]);
  const wakes = Object.entries(WAKE_GLYPH).map(([kind, glyph], i) => html`${i ? ' · ' : ''}<span key=${kind}>${glyph} ${t(`turn.wake.${kind}`)}</span>`);
  return html`<section class="read-guide">
    <h3>${t('pg.read.h')}</h3>
    <dl class="key-list read-list">
      ${BAYS.map((st) => html`<dt class=${`st-${st}`}><span class="read-glyph" aria-hidden="true">${STATE_GLYPH[st]}</span></dt><dd><b>${t(`state.${st}`)}</b> ${t(BAY_WORDS[st])}</dd>`)}
      <dt><span class="flag is-hold">△</span></dt><dd>${t('ev.stale.mark')}</dd>
      <dt><span class="flag is-hold"><${Icon} name="unchecked" /></span></dt><dd>${t('ev.none.mark')}</dd>
      <dt><span class="flag is-hold">?</span></dt><dd>${t('ev.unclear.mark')}</dd>
      <dt><span class="flag is-alarm">✕</span></dt><dd>${t('ev.failing.mark')}</dd>
      <dt><span class="flag is-hold">✎</span></dt><dd>${t('pg.read.directive')}</dd>
      <dt><span class="flag is-alarm">!</span></dt><dd>${t('strip.error')} — ${t('pg.read.error')}</dd>
      <dt><span class="flag is-hold">■</span></dt><dd>${t('stop.flag')}</dd>
      <dt><span class="flag is-since">+3</span></dt><dd>${t('pg.read.since')}</dd>
      <dt><span class="read-dot" aria-hidden="true"></span></dt><dd>${t('pg.read.unread')}</dd>
      <dt><span class="read-line" aria-hidden="true"></span></dt><dd>${t('pg.read.context')}</dd>
      ${faces && html`<dt><span class="read-face" aria-hidden="true"></span></dt><dd>${t('pg.read.face')}</dd>`}
      <dt>${[WAKE_GLYPH.ci_review, WAKE_GLYPH.task_done, WAKE_GLYPH.peer].join(' ')} …</dt><dd>${t('pg.read.wake')}<br />${wakes}</dd>
      ${['observed', 'inferred'].map((b) => html`<dt>${b === 'inferred' ? t('wd.inferred') : t('basis.observed')}</dt><dd>${t(`basis.${b}.tip`)}</dd>`)}
      <dt>${t('ev.verified')}</dt><dd>${t('pg.read.verified')}</dd>
      <dt>${t('pg.read.term')}</dt><dd>${t('pg.read.term.p')}<br /><${Pieces} pieces=${term} /></dd>
    </dl>
  </section>`;
}

/**
 * @param {{sessions:object[], selectedId?:string, now:number, health:object|null, faces?:{of:Function}|null, ToolFace?:Function|null}} props
 *   faces: the board's session faces (D95), null for none · ToolFace: the tower's own face (D96), null while faces are off or it has not come
 */
export function Rack({ sessions, selectedId, now, health, faces = null, ToolFace = null }) {
  if (!sessions.length) return html`<${Empty} health=${health} ToolFace=${ToolFace} />`;
  return html`<nav aria-label=${t('rack.label')}>
    ${BAYS.map((state) => html`<${Bay} key=${state} state=${state} sessions=${sessions.filter((s) => s.status.state === state)} selectedId=${selectedId} now=${now} faces=${faces} />`)}
    <${Legend} />
  </nav>`;
}
