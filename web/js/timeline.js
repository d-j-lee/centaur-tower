// Fleet timeline: one lane per session on a shared clock, so "who was doing what, when" is one glance. For a person who
// turned pilot.enabled on, and never in a snapshot (it carries no journal), its head switches between that activity and
// the decisions of an account's journal (D113): the whole journal from the newest, the people's decisions each with what
// they wrote as the line keeps it (a masked head) and, for words the person sent but did not type, where they came from,
// its situation, its impact and what was seen, under a band that counts them by action with N over the range it names —
// never a percentage, and only here: a count beside a recommendation would push people to follow it. A line's words are
// what decisionLine says, picked by explicit maps — an action ACTION_WORD, a class CLASS_WORD, an origin ORIGIN_WORD —,
// never built from data; an action or class not in them is said as the line has it, in plain text, an origin not in
// them not at all. A refusal of a read is told to the caller (onRefused: one as off makes the page read the health
// again). Someone's words (a session's name, an account's, what a person wrote) are text only (CLAUDE.md rule 8).
import { html, cx, useEffect, useState } from './lib.js';
import { t } from './i18n.js';
import { clock, explain, legibleText, marked, monthDay } from './format.js';
import { api, isSnapshot } from './api.js';
import { sessionHash } from './route.js';
import { SessionName } from './rack.js';

const HOUR = 3_600_000;
const RANGES = [1, 6, 24, 72];
/** The timeline's two views, while the autopilot is on: the sessions' activity first. */
const VIEWS = [['activity', 'ap.dec.activity'], ['decisions', 'ap.dec.decisions']];
/** A journal line's action (choice.action: what the person's door wrote it as, src/server/routes), in words. */
const ACTION_WORD = {
  allow: 'ap.act.allow', deny: 'ap.act.deny', answer: 'ap.act.answer', handback: 'ap.act.handback', approve: 'ap.act.approve', reject: 'ap.act.reject',
  queue: 'ap.act.queue', edit: 'ap.act.edit', cancel: 'ap.act.cancel', release: 'ap.act.release', copy: 'ap.act.copy', wake: 'ap.act.wake', assign: 'ap.act.assign',
  stop: 'ap.act.stop', unstop: 'ap.act.unstop', pin: 'ap.act.pin', confirm: 'ap.act.confirm',
  off: 'ap.act.off', set: 'ap.act.set', declare: 'ap.act.declare', confirm_partition: 'ap.act.confirm_partition',
  set_direction: 'ap.act.set_direction', confirm_direction: 'ap.act.confirm_direction',
};
/** A journal line's class (situation.gauge.cls: how far its decision reaches), in words. */
const CLASS_WORD = { irreversible: 'ap.class.irreversible', scope: 'ap.class.scope', human: 'ap.class.human', reversible: 'ap.class.reversible' };
/**
 * Where the words a line quotes came from when the person did not type them (situation.facts.origin, as
 * src/server/routes/desk.js writes it for a directive sent, woken, edited or assigned from the pool), in the words the
 * deck says an item's origin with: an assisting session's draft, a memo's, the pool's, the autopilot's. Words typed have none.
 */
const ORIGIN_WORD = { pool: 'item.origin.pool', memo: 'item.origin.memo', assistant: 'item.origin.assistant', pilot: 'item.origin.pilot' };

/** `map[key]` where `key` is the map's own, else undefined: a word never comes from a prototype. */
const own = (map, key) => (typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined);
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** An action in words: its word where ACTION_WORD has one, else as the line has it. */
const actionText = (action) => { const key = own(ACTION_WORD, action); return key ? t(key) : String(action ?? ''); };
/**
 * A direction's scope as a decision names it, from the line's own ref ('all' or 'project:<folder>', as the tower writes
 * a person's direction line): "전체", or "프로젝트 <name>" — the name the direction card gives the project (`projects`,
 * the account's in the directions read: from the folder's sessions, or the name its direction kept on disk where no
 * session is left), else the name the board gives the folder's sessions (a row's `project`, as the tower names a
 * project by its first row), else the folder, as the card names a project with no name. Null for a line of no direction.
 */
const scopeLabel = (line, sessions, projects) => {
  if (line?.trigger?.kind !== 'direction') return null;
  const ref = typeof line.trigger.ref === 'string' ? line.trigger.ref : '';
  if (ref === 'all') return t('ap.dir.scope.all');
  if (!ref.startsWith('project:')) return null;
  const key = ref.slice('project:'.length);
  const card = Array.isArray(projects) ? projects.find((p) => p?.key === key) : undefined;
  if (typeof card?.name === 'string' && card.name) return t('ap.dir.scope.project', { name: card.name });
  const folder = (cwd) => (typeof cwd === 'string' ? cwd.replace(/[\\/]+$/, '') : null);
  const row = Array.isArray(sessions) ? sessions.find((s) => { const f = folder(s?.cwd); return f !== null && (f === key || f.toLowerCase() === key); }) : undefined;
  return t('ap.dir.scope.project', { name: typeof row?.project === 'string' && row.project ? row.project : key });
};
/**
 * The folder a direction's line of one project names (its ref 'project:<folder>'), for the scope's title: two projects
 * of one name — one on the board, one kept only on disk — read the same, and are told apart by it. Null for 전체 and for
 * a line of no direction.
 */
const scopeFolder = (line) => {
  const ref = line?.trigger?.kind === 'direction' && typeof line.trigger.ref === 'string' ? line.trigger.ref : '';
  return ref.startsWith('project:') ? ref.slice('project:'.length) : null;
};
/** A session as a decision names it: the board row's label, else its id's first 8 characters; none for no session. */
const sessionLabel = (id, sessions) => {
  if (typeof id !== 'string') return '';
  const row = Array.isArray(sessions) ? sessions.find((s) => s?.id === id) : undefined;
  return typeof row?.label === 'string' && row.label ? row.label : id.slice(0, 8);
};

/**
 * How many hours a timeline answer covers: what the tower says it used, or else the span of the data.
 * @param {{hours?:number, since?:number, now?:number}|null} data
 * @returns {number|null} null while nothing has been loaded
 */
export function spanHours(data) {
  if (!data) return null;
  if (Number.isFinite(data.hours)) return data.hours;
  return Number.isFinite(data.since) && Number.isFinite(data.now) ? Math.max(1, Math.round((data.now - data.since) / HOUR)) : null;
}

function Lane({ lane, row, since, now }) {
  const span = now - since;
  const x = (ts) => `${Math.max(0, Math.min(100, ((ts - since) / span) * 100))}%`;
  const w = (a, b) => `${Math.max(0.3, ((Math.min(b, now) - Math.max(a, since)) / span) * 100)}%`;
  // A lane names its session as every surface does (the board row's label, the project second; a lane whose session
  // the board does not list, by its project and name) in someone's own words; its title is a first prompt, which may be
  // a command typed there: every hidden character in them is marked.
  return html`<a class=${`lane st-${lane.state}`} href=${sessionHash(lane.id)} title=${lane.title ? legibleText(lane.title) : lane.title} translate=${false}>
    <span class="lane-name"><${SessionName} s=${row ?? { project: lane.project, name: lane.name }} /></span>
    <span class="lane-track">
      ${lane.turns.filter((u) => u.end >= since && u.start !== null).map((u) => html`<i class=${cx('lane-bar', u.state === 'open' && 'is-open')} style=${`left:${x(u.start)};width:${w(u.start, u.state === 'open' && lane.state === 'working' ? now : u.end)}`}></i>`)}
      ${lane.compactions.filter((ts) => ts >= since).map((ts) => html`<i class="lane-cut" style=${`left:${x(ts)}`}></i>`)}
      ${lane.errors.filter((ts) => ts >= since).map((ts) => html`<i class="lane-err" style=${`left:${x(ts)}`}></i>`)}
      ${lane.prompts.filter((ts) => ts >= since).map((ts) => html`<i class="lane-mark" style=${`left:${x(ts)}`}></i>`)}
    </span>
  </a>`;
}

export function Lanes({ data, limit, sessions = [] }) {
  if (!data || !data.lanes.length) return html`<p class="muted">${t('tl.empty')}</p>`;
  const { since, now } = data;
  const lanes = limit ? data.lanes.slice(0, limit) : data.lanes;
  // From a day up the same time of day comes round again, so a tick without its date says nothing.
  const dated = now - since >= 24 * HOUR;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => since + (now - since) * f);
  return html`<div class="lanes">
    ${lanes.map((lane) => html`<${Lane} key=${lane.id} lane=${lane} row=${sessions.find((s) => s.id === lane.id)} since=${since} now=${now} />`)}
    <div class="lane-axis"><div></div><div>${ticks.map((ts) => html`<span class="tick">${dated && html`<span>${monthDay(ts)}</span>`}<span>${clock(ts)}</span></span>`)}</div></div>
  </div>
  <div class="legend">
    <span><i class="lane-bar" style="position:static;width:18px;height:8px;background:var(--pencil)"></i>${t('tl.legend.turn')}</span>
    <span><i class="lane-mark" style="position:static;height:12px"></i>${t('tl.legend.prompt')}</span>
    <span><i class="lane-err" style="position:static;margin:0 5px 0 2px"></i>${t('tl.legend.error')}</span>
    <span><i class="lane-cut" style="position:static;height:12px"></i>${t('tl.legend.compact')}</span>
  </div>`;
}

/**
 * The journal lines the decisions view lists: people's only when `who` is 'human', one session's, one action's — in the
 * order given (the journal's, newest first).
 * @param {object[]} lines @param {{who?:string, sessionId?:string|null, action?:string|null}} [o] @returns {object[]}
 */
export function decisionRows(lines, { who = 'all', sessionId = null, action = null } = {}) {
  return (Array.isArray(lines) ? lines : []).filter((line) => (who !== 'human' || line?.actor?.kind === 'human')
    && (sessionId === null || line?.trigger?.sessionId === sessionId)
    && (action === null || line?.choice?.action === action));
}

/**
 * What one line of the decisions view says, as keys and values: who decided (a person's line; the pilot's come with the
 * pilot), the session — none for a line taken in none (an off, a level, an account's declaration), whose cell stays
 * empty —, a direction's scope (scopeLabel: the same words written in two scopes are two lines told apart; null for
 * any other line) and a project's folder for its title (scopeFolder: two projects of one name are told apart), the action's and the class's words (null for one the maps do not have: the line says it as it is), what the
 * person wrote as the line keeps it — the masked head of a directive's or a pin's text, an answer's note, an account's
 * name (src/core/pilot/record.js textParam), never a text kept whole; none for a line that keeps none —, where those
 * words came from when the person did not type them (ORIGIN_WORD: the person sent them, but an assisting session, a
 * memo, the pool or the autopilot wrote them; none for words typed or a line that says no origin), the rule that
 * asked, how many seconds it waited (rounded up), whether someone watched, and what was seen: no recommendation (the
 * words of a line where one was shown come with the pilot's lines).
 * @param {object} line a journal line (src/core/pilot/record.js) @param {object[]} [sessions] the board's rows
 * @param {{key:string, name:string|null}[]} [projects] the account's projects in the directions read (scopeLabel)
 * @returns {{who:string|null, session:string, scope:string|null, folder:string|null, action:string|null, text:string|null, origin:string|null, cls:string|null, rule:string|null, waited:number|null, watching:boolean, seen:string}}
 */
export function decisionLine(line, sessions = [], projects = []) {
  const facts = isMap(line?.situation?.facts) ? line.situation.facts : {};
  const ms = facts.waitedMs;
  const params = isMap(line?.choice?.params) ? line.choice.params : {};
  const wrote = params.text ?? params.note ?? params.name;
  const text = isMap(wrote) && typeof wrote.head === 'string' && wrote.head !== '' ? wrote.head : null;
  return {
    who: line?.actor?.kind === 'human' ? 'ap.dec.human' : null,
    session: sessionLabel(line?.trigger?.sessionId, sessions),
    scope: scopeLabel(line, sessions, projects),
    folder: scopeFolder(line),
    action: own(ACTION_WORD, line?.choice?.action) ?? null,
    text,
    origin: text === null ? null : own(ORIGIN_WORD, facts.origin) ?? null,
    cls: own(CLASS_WORD, line?.situation?.gauge?.cls) ?? null,
    rule: typeof facts.rule === 'string' ? facts.rule : null,
    waited: Number.isFinite(ms) && ms >= 0 ? Math.ceil(ms / 1000) : null,
    watching: facts.watching === true,
    seen: line?.seen?.recommendation ? '' : 'ap.dec.seen.none',
  };
}

/** A line's place in its journal as the tower names it ('c<first seq>:<i>' in the current file, '<n>:<i>' in a file moved aside), read back. */
const placeOf = (place) => {
  const m = typeof place === 'string' ? /^(c?-?\d+):(\d+)$/.exec(place) : null;
  return m ? { file: m[1], index: Number(m[2]) } : null;
};
/** Whether the line at place `a` comes right after the one at `b` in the same file. */
const rightAfter = (a, b) => { const x = placeOf(a); const y = placeOf(b); return !!x && !!y && x.file === y.file && x.index === y.index + 1; };

/**
 * A newest page of an account's journal read again, onto what was shown: the pages read further back with [더 보기] stay
 * below it where it reaches them — by where each line is in the journal (its place), not its seq, so no line twice and
 * none missing —, and so do where they end and where they go on from (next). Past a gap (more new lines than a page
 * holds), for another account, where the journal fits the page, or where the chain's break moved since what was shown
 * was read (brokenPlace: their marks may no longer hold), the newest page alone. The band is the newest page's.
 * @param {{partition:string, lines:object[], more:boolean, brokenPlace?:string|null}|null} shown
 * @param {{partition:string, lines:object[], more:boolean, brokenPlace?:string|null}} page
 */
export function newestOnto(shown, page) {
  if (!shown || shown.partition !== page?.partition || !page.more || !page.lines?.length || !shown.lines?.length) return page;
  if ((shown.brokenPlace ?? null) !== (page.brokenPlace ?? null)) return page;
  const top = shown.lines[0].place;
  const at = typeof top === 'string' ? page.lines.findIndex((l) => l.place === top) : -1;
  if (at !== -1) return { ...page, lines: [...page.lines.slice(0, at), ...shown.lines], more: shown.more, next: shown.next ?? null };
  if (!rightAfter(page.lines.at(-1).place, top)) return page;
  return { ...page, lines: [...page.lines, ...shown.lines], more: shown.more, next: shown.next ?? null };
}

/**
 * The band over the decisions: the hours it was read for — one hour in the singular —, the people's decisions counted
 * (N), and the counts by action, most first (then by action), a count that is no number left out. None before a tally.
 * @param {{human?:number, byAction?:Record<string, number>}|null} tally @param {number} hours @returns {string|null}
 */
export function decisionBand(tally, hours) {
  if (!isMap(tally)) return null;
  const counts = Object.entries(isMap(tally.byAction) ? tally.byAction : {}).filter(([, n]) => Number.isFinite(n))
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0));
  const named = hours === 1 ? t('ap.dec.window.one') : t('ap.dec.window', { h: hours });
  return [named, t('ap.dec.n', { n: Number.isFinite(tally.human) ? tally.human : 0 }), ...counts.map(([a, n]) => `${actionText(a)} ${n}`)].join(' · ');
}

/**
 * Whether nothing was read of a journal whose chain broke (brokenPlace): one that could not be read, whose file is gone,
 * or whose first line is none. What it held is not known, so neither that no decision is there nor a count is said of it.
 * @param {{lines:object[], brokenPlace?:string|null}|null} read @returns {boolean}
 */
export const unreadJournal = (read) => read?.lines?.length === 0 && (read.brokenPlace ?? null) !== null;

/**
 * What the list says when it lists nothing: that no decision is recorded only where no line was read — and, where the
 * journal is an `unread` one (unreadJournal), that it could not be read —; where lines were read and the choices (people,
 * a session, a kind) hide every one, that none of them matches. Null while it lists one.
 * @param {object[]} lines what was read @param {object[]} rows what the choices leave of it @param {boolean} [unread]
 * @returns {string|null}
 */
export function emptyNote(lines, rows, unread = false) {
  if (rows.length > 0) return null;
  if (lines.length > 0) return 'ap.dec.filtered';
  return unread ? 'ap.journal.unreadable' : 'ap.dec.empty';
}

/**
 * A page read further back from `after`, onto what was shown — only while `after` is still where what was shown goes
 * on from (nextBefore), of the same account, read under the same break of its chain (brokenPlace): otherwise what was
 * shown, as it is. The band stays the newest page's; the page's `next` is where the one after it goes on from.
 * @param {{partition:string, lines:object[], more:boolean, next?:string|null, brokenPlace?:string|null}|null} shown
 * @param {{partition:string, lines:object[], more:boolean, next?:string|null, brokenPlace?:string|null}} page
 * @param {string} after
 */
export function olderOnto(shown, page, after) {
  if (!shown || shown.partition !== page?.partition || nextBefore(shown) !== after) return shown;
  if ((shown.brokenPlace ?? null) !== (page.brokenPlace ?? null)) return shown;
  return { ...shown, lines: [...shown.lines, ...page.lines], more: page.more, next: page.next ?? null };
}

/**
 * The `before` [더 보기] asks with: where the tower said the next page goes on from (`next`, a place in the journal —
 * below the files moved aside it read, where a page that reads only a few of them brought few lines or none), else the
 * place of the oldest line shown. Never a seq: a line out of seq order would skip lines or show them twice.
 * @param {{lines?:object[], next?:string|null}|null} shown @returns {string|null}
 */
export function nextBefore(shown) {
  if (typeof shown?.next === 'string') return shown.next;
  const place = shown?.lines?.at(-1)?.place;
  return typeof place === 'string' ? place : null;
}

/**
 * Whether the chain does not vouch for a line (D113), by where the line is in its journal and never by the seq it
 * carries: one the tower marks `after` — at or after the place its chain broke (a line after a break, one the tower
 * found it did not write, a line after one that was put in, the tower's own lines after it; every line of a journal
 * that could not be read) —, one it marks `below`, whose seq is below where its file starts, and one whose seq is below
 * 1, where no journal starts.
 * @param {{seq?:number, below?:boolean, after?:boolean}} line @returns {boolean}
 */
export function unvouched(line) {
  if (!Number.isInteger(line?.seq)) return false;
  return line.after === true || line.below === true || line.seq < 1;
}

/**
 * One decision: when, who, the session (an empty cell for none), what — a direction's, with its scope —, and what the person wrote, quoted — where the
 * person did not type it, a small mark before the quote says where it came from —; under it its situation, impact and
 * what was seen. A line the chain does not vouch for (unvouched) says so.
 */
function DecisionLine({ line, sessions, projects }) {
  const said = decisionLine(line, sessions, projects);
  const at = typeof line?.at === 'number' ? line.at : null;
  const today = at !== null && new Date(at).toDateString() === new Date().toDateString();
  const cls = said.cls ? t(said.cls) : typeof line?.situation?.gauge?.cls === 'string' ? line.situation.gauge.cls : '';
  const touched = Array.isArray(line?.impact?.sessions) ? line.impact.sessions.length : 0;
  const situation = [said.rule, said.waited !== null && t('ap.dec.waited', { s: said.waited }), said.watching && t('ap.dec.watching')].filter((x) => typeof x === 'string' && x !== '');
  const impact = [cls, touched > 0 && t('ap.dec.sessions', { n: touched })].filter((x) => typeof x === 'string' && x !== '');
  return html`<li class="dec-line">
    <div>
      <span class="muted">${at === null ? '' : clock(at, !today)}</span>
      ${said.who && html`<span>${t(said.who)}</span>`}
      <span class="dec-session" translate=${false} title=${said.session ? legibleText(said.session) : undefined}>${said.session ? marked(said.session) : null}</span>
      <b>${said.action ? t(said.action) : actionText(line?.choice?.action)}</b>
      ${said.scope && html`<span class="dec-scope" translate=${false} title=${legibleText(said.folder ?? said.scope)}>${marked(said.scope)}</span>`}
      ${said.text && said.origin && html`<span class="dec-origin">${t(said.origin)}</span>`}
      ${said.text && html`<span class="dec-text" translate=${false} title=${legibleText(said.text)}>'${marked(said.text)}'</span>`}
      ${unvouched(line) && html`<span class="form-error" title=${t('ap.dec.unvouched.why')}>${t('ap.dec.unvouched')}</span>`}
    </div>
    <p class="dec-meta">
      ${situation.length > 0 && html`<span>${t('ap.dec.situation')} ${situation.join(' · ')}</span>`}
      ${impact.length > 0 && html`<span>${t('ap.dec.impact')} ${impact.join(' · ')}</span>`}
      ${said.seen && html`<span>${t('ap.dec.seen')} ${t(said.seen)}</span>`}
    </p>
  </li>`;
}

/**
 * The decisions of an account's journal: a choice of account where there are two or more; the band of the people's
 * decisions of the last hours by action, with N, named by the hours it was read for — the range alone scopes it —;
 * [전부 | 사람], a session and an action to look at; the lines, the whole journal a page at a time from the newest,
 * [더 보기] reading on from the oldest shown. A line written (or a chain found broken) moves the account's head in the
 * health: the newest page is read again, the pages read further back kept below it (newestOnto).
 * @param {{status:object, sessions?:object[], directions?:object|null, hours?:number, onRefused?:(e:Error) => void}} props
 *   status: the health's `pilot` (on) · sessions: the board's rows · directions: the directions the page read (main.js),
 *   whose projects name a direction's scope as the card does · hours: the timeline's range, which the band counts ·
 *   onRefused: told of a read the tower refused, besides the words said here
 */
export function Decisions({ status, sessions = [], directions = null, hours = 24, onRefused = null }) {
  const parts = Array.isArray(status?.parts) ? status.parts : [];
  const [picked, setPicked] = useState(null);
  const part = parts.find((p) => p?.id === picked) ?? parts[0] ?? null;
  const pid = part?.id ?? null;
  // The head, the break and where it is: a line written, or a break found or moved, reads the newest page again.
  const head = part ? `${part.head8 ?? ''}/${part.brokenAt ?? ''}/${part.brokenPlace ?? ''}` : '';
  const [read, setRead] = useState(null);         // what was read: {partition, lines, more, next, brokenPlace, tally, hours}, hours: the band's
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [who, setWho] = useState('all');
  const [sessionId, setSessionId] = useState(null);
  const [action, setAction] = useState(null);
  useEffect(() => {
    if (pid === null) return undefined;
    let on = true;
    api.autopilotJournal({ partition: pid, hours }).then((d) => { if (on) { setRead((r) => ({ ...newestOnto(r, d), hours })); setError(''); } })
      .catch((e) => { if (on) { setError(t('tl.err', { why: explain(e) })); onRefused?.(e); } });
    return () => { on = false; };
  }, [pid, hours, head]);
  if (pid === null) return html`<p class="muted">${t('ap.dec.noPart')}</p>`;
  const shown = read && read.partition === pid && Array.isArray(read.lines) ? read : null;
  const lines = shown ? shown.lines : [];
  // What there is to look at among the lines read: a choice that is not there (another account's) looks at everything.
  const ids = [...new Set(lines.map((l) => l?.trigger?.sessionId).filter((x) => typeof x === 'string'))];
  const actions = [...new Set(lines.map((l) => l?.choice?.action).filter((x) => typeof x === 'string'))];
  const sid = ids.includes(sessionId) ? sessionId : null;
  const act = actions.includes(action) ? action : null;
  const rows = decisionRows(lines, { who, sessionId: sid, action: act });
  const projects = (Array.isArray(directions?.partitions) ? directions.partitions : []).find((p) => p?.id === pid)?.projects ?? [];
  // Named by the hours this tally was read for: a range just picked names the band once its own tally has come. A journal
  // that could not be read has no band: a count of nothing read would say that nobody decided anything.
  const unread = unreadJournal(shown);
  const band = unread ? null : decisionBand(shown?.tally ?? null, shown?.hours);
  const note = emptyNote(lines, rows, unread);
  // Reads on from where what is shown goes on from: the tower's next, else the oldest line shown (nextBefore, olderOnto).
  // Where the chain's break has moved since what is shown was read, its marks may no longer hold: the newest page is
  // read again instead, alone.
  const more = async () => {
    const after = nextBefore(shown);
    if (after === null || busy) return;
    setBusy(true);
    try {
      const d = await api.autopilotJournal({ partition: pid, hours, before: after });
      if ((d?.brokenPlace ?? null) === (shown.brokenPlace ?? null)) setRead((r) => olderOnto(r, d, after));
      else {
        const top = await api.autopilotJournal({ partition: pid, hours });
        setRead({ ...top, hours });
      }
      setError('');
    } catch (e) { setError(t('tl.err', { why: explain(e) })); onRefused?.(e); } finally { setBusy(false); }
  };
  const alert = error && html`<p class="form-error" role="alert">${error}</p>`;
  return html`<div>
    ${parts.length > 1 && html`<p class="dec-tools"><label>${t('ap.parts')} <select name="dec-part" value=${pid} onChange=${(e) => setPicked(e.target.value)}>${parts.map((p) => html`<option key=${p.id} value=${p.id} translate=${false}>${legibleText(p.name ?? p.root)}</option>`)}</select></label></p>`}
    ${band && html`<p class="dec-band">${band}</p>`}
    <div class="dec-tools">
      <span>${[['all', 'ap.dec.all'], ['human', 'ap.dec.human']].map(([w, key]) => html`<button class="ghost" aria-pressed=${who === w} onClick=${() => setWho(w)}>${t(key)}</button>`)}</span>
      <label>${t('ap.dec.session')} <select name="dec-session" value=${sid ?? ''} onChange=${(e) => setSessionId(e.target.value || null)}><option value="">${t('ap.dec.any')}</option>${ids.map((id) => html`<option key=${id} value=${id} translate=${false}>${legibleText(sessionLabel(id, sessions))}</option>`)}</select></label>
      <label>${t('ap.dec.kind')} <select name="dec-kind" value=${act ?? ''} onChange=${(e) => setAction(e.target.value || null)}><option value="">${t('ap.dec.any')}</option>${actions.map((a) => html`<option key=${a} value=${a}>${actionText(a)}</option>`)}</select></label>
    </div>
    ${!shown ? alert || html`<p class="muted">${t('pg.loading')}</p>`
      : html`${note === null ? html`<ol class="dec-lines">${rows.map((line, i) => html`<${DecisionLine} key=${line?.place ?? i} line=${line} sessions=${sessions} projects=${projects} />`)}</ol>` : html`<p class="muted">${t(note)}</p>`}
        ${alert}
        ${shown.more && html`<p class="dec-tools"><button class="ghost" disabled=${busy} onClick=${more}>${t('ap.dec.more')}</button></p>`}`}
  </div>`;
}

/**
 * The timeline: the sessions' activity, and for a person who turned pilot.enabled on, the decisions beside it.
 * @param {{stamp:number, sessions:object[], health:object|null, directions?:object|null, onRefused?:(e:Error) => void}} props
 *   directions: the directions the page read, for the decisions (Decisions) · onRefused: told of a read of a journal the
 *   tower refused (main.js: one as off reads the health again, and the decisions give way)
 */
export function TimelineView({ stamp, sessions, health, directions = null, onRefused = null }) {
  const [hours, setHours] = useState(6);
  const [view, setView] = useState('activity');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  // The decisions are the other view only while pilot.enabled is on, and never in a snapshot: off, the timeline is the
  // activity alone, as it was, and reads no journal.
  const pilot = !isSnapshot && health?.pilot?.enabled === true ? health.pilot : null;
  const deciding = pilot !== null && view === 'decisions';
  // A refresh that fails keeps the lanes already drawn. A first load that fails has none to keep, and
  // says that it failed: "no session was active" would be a statement about the fleet, and nothing is known about it.
  useEffect(() => {
    if (deciding) return undefined;
    let on = true;
    api.timeline(hours).then((d) => { if (on) { setData(d); setError(''); } }).catch((e) => on && setError(t('tl.err', { why: explain(e) })));
    return () => { on = false; };
  }, [hours, stamp, deciding]);
  const span = spanHours(data);
  return html`<div>
    <div class=${cx('section-head', pilot && 'has-views')} style="margin-top:0"><h1 class="pane-h">${t('tl.h')}</h1>
      ${pilot && html`<span class="tl-views">${VIEWS.map(([v, key]) => html`<button class="ghost" aria-pressed=${view === v} onClick=${() => setView(v)}>${t(key)}</button>`)}</span>`}
      ${isSnapshot
        // A snapshot holds the one range it was exported with: there is nothing to switch to.
        ? html`<span class="muted">${span ? t('brief.timeline', { h: span }) : ''}</span>`
        : html`<span class="tl-ranges">${RANGES.map((h) => html`<button class="ghost" aria-pressed=${hours === h} onClick=${() => setHours(h)}>${t('tl.range', { h })}</button>`)}</span>`}
    </div>
    ${deciding ? html`<${Decisions} status=${pilot} sessions=${sessions} directions=${directions} hours=${hours} onRefused=${onRefused} />`
      : error && !data ? html`<p class="form-error" role="alert">${error}</p>` : html`<${Lanes} data=${data} sessions=${sessions} />`}
  </div>`;
}
