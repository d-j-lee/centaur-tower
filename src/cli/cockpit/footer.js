// The cockpit's footer: the rows under the stream, from the fleet core (src/core/fleet.js) and the interface's
// words (web/js/words.js). Pure: a model in, rows of pieces out; the screen (src/cli/tty/screen.js) draws them.
//   A — the first waiting approval, while one waits: who asks, the rule, the head of the command, the countdown to the
//       hook's deadline. A read-only cockpit only knows the rule and the times (glance.json, D30) and says where it is decided.
//       Claude Code's own permission check is one of them (D91); questions and plans waiting are counted, as answered on
//       the tower's page.
//   B — the fleet (badges, glyphs, ages, tags) and who watches — nobody, and where an approval goes then by the gate policy;
//       a cockpit that cannot act says why here, and how to get the act back, and one whose tower no hook finds says that.
//       While an editor is open: when what is written would be delivered.
//   C — the focused session's live line (and a stop that stands for it, D85), or the editor, a confirm line, the lock line, a hint.
//   D — key hints, only from FOOTER_HINT_ROWS rows: it gives way first.
// Every row is drawn as the screen draws it, in the steady alphabet (term.js steady()), and cut one cell short of the window:
// a row is measured after steady(), so a control character from a transcript (shown as ⟨U+001B⟩) is counted at the width it
// is drawn, never as nothing. The command head goes through exact() as the approval window draws it.
import { t, tOr } from '../../../web/js/i18n.js';
import { liveLine, fleetLine, fleetPlan, stateLabel, stateWords, signalWords, toldSignal, compactionWords, dur, oneLine, STATE_STYLE } from '../../../web/js/words.js';
import { aside, cells, steady, fit, cutPiece, whole } from '../term.js';
import { exact } from '../tty/approve.js';
import { fitHints, FOOTER_HINTS } from './hints.js';
import { approvalStatus } from '../../core/status.js';
import { needsYouSignal } from '../../core/attention.js';
import { liveSignalOf } from '../../core/feed.js';

/** Row D (key hints) shows only in a window at least this tall. */
export const FOOTER_HINT_ROWS = 28;
/** A label on the live row keeps at most this share of the row. */
const LABEL_SHARE = 3;

/** Cells of a text as the screen draws it. */
const drawn = (text) => cells(steady(String(text ?? '')));
const textOf = (p) => (Array.isArray(p) ? p[1] : p) ?? '';
const styleOf = (p) => (Array.isArray(p) ? p[0] : '') ?? '';
const widthOf = (pieces) => pieces.reduce((n, p) => n + drawn(textOf(p)), 0);

/** A piece's link target (term.js link()), when it has one. */
const urlOf = (p) => (Array.isArray(p) && typeof p[2] === 'string' && p[2] ? p[2] : null);
/** The piece as drawn: its style, its text, and its link when it has one (a cut text still opens what it names). */
const piece = (p, text) => (urlOf(p) ? [styleOf(p), text, urlOf(p)] : [styleOf(p), text]);

/**
 * Pieces in the steady alphabet, cut to `max` cells with "…" in the piece that does not fit. What is returned is what the
 * screen will draw, measured as it draws it. A piece's link (`[style, text, url]`) stays with it, and one made by
 * aside() ends where paint() ends it (term.js cutPiece()).
 */
export function clip(pieces, max) {
  const out = [];
  let used = 0;
  for (const p of pieces ?? []) {
    if (used >= max) break;
    const text = steady(String(textOf(p)));
    if (!text) continue;
    const w = cells(text);
    if (used + w <= max) { out.push(piece(p, text)); used += w; continue; }
    const cut = cutPiece(p, fit(text, max - used));
    if (cut) out.push(piece(p, cut));
    break;
  }
  return out;
}

/**
 * A row with a part on the left that gives way (cut first) and one on the right kept whole when it can be, set against the
 * row's right edge. When the right part alone does not fit, both are cut from the left.
 */
function split(left, right, max, { gap = 2 } = {}) {
  const r = clip(right, max);
  const rw = widthOf(r);
  if (!rw) return clip(left, max);
  const room = max - rw - gap;
  if (room < 4) return clip([...left, ['', ' '], ...right], max);
  const l = clip(left, room);
  const pad = Math.max(gap, max - rw - widthOf(l));
  return [...l, ['', ' '.repeat(pad)], ...r];
}

/** "▶3 shop-api " — the focused session's badge and label, the label kept to a share of the row. */
function head(entry, max, mark = '▶') {
  const name = fit(steady(String(entry?.label ?? '')), Math.max(4, Math.floor(max / LABEL_SHARE)));
  return [['bold', `${mark}${entry?.badge ?? ''} `], ['bold', name], ' '];
}

/** The deadline an approval's hook waits for, from what the record says. */
function deadlineOf(a) {
  if (Number.isFinite(a?.deadline)) return a.deadline;
  if (Number.isFinite(a?.requestedAt) && Number.isFinite(a?.timeoutSec)) return a.requestedAt + a.timeoutSec * 1000;
  return Number.isFinite(a?.expiresAt) ? a.expiresAt : null;
}

/**
 * The requests the approval window takes — the gate's and Claude Code's own permission check —, and the questions and
 * plans it does not: those are answered on the tower's page (D91, design-answer §7). A request that names no kind is the
 * gate's (an older tower's).
 */
const ON_PAGE = new Set(['question', 'plan']);
const onPage = (a) => ON_PAGE.has(a?.kind);

/** Row A's end while questions or plans wait: how many, and that they are answered on the page. */
const pageNote = (n) => (n > 0 ? [['dim', ' · '], ['yellow', t('ck.answer.page', { n })]] : []);

/**
 * Row A: the first waiting request the window takes, with the count of questions and plans waiting on the page; only
 * that count when none the window takes waits.
 */
function approvalRow(m, max, now) {
  const all = m.approvals ?? [];
  const list = all.filter((a) => !onPage(a));
  const page = all.length - list.length;
  if (!list.length) return clip([['bold yellow', t('ck.answer.page', { n: page })]], max);
  const a = list[0];
  const entry = (m.fleet?.entries ?? []).find((e) => e.id === a.sessionId) ?? null;
  const left = [['bold yellow', `${t('arm.tab', { n: list.length })}  `]];
  if (entry) left.push(['', `${entry.badge ?? ''} `], [STATE_STYLE[entry.state] ?? '', entry.label ?? '']);
  else if (a.sessionId) left.push(['dim', String(a.sessionId).slice(0, 8)]);
  const command = typeof a.command === 'string' ? a.command : typeof a.head === 'string' ? a.head : '';
  if (a.rule) left.push(['dim', ' · '], ['yellow', String(a.rule)]);
  // Claude Code's own permission check (D91) names no rule: what it is stands where a rule would, in both cockpits — the
  // read-only one, which has no head of it from the glance, and the attached one, which shows its head after (K9, D46).
  else if (a.kind === 'permission') left.push(['dim', ' · '], ['yellow', t('arm.kind.permission')]);
  if (command) {
    const [first, more] = oneLine(command, { max: 300 });
    left.push(['dim', ' · '], ['', exact(textOf(first))]);
    if (more) left.push(['dim', textOf(more)]);
  }
  const until = deadlineOf(a);
  const leftMs = until === null ? null : until - now;
  const clock = leftMs === null ? '' : leftMs > 0 ? t('arm.left', { t: dur(leftMs) }) : t('arm.over');
  const right = [];
  if (a.glance || !m.can?.act) right.push(['dim', a.glance ? t('ck.footer.atTower') : t('ck.footer.look')]);
  else right.push(['dim', t('ck.footer.look')]);
  if (clock) right.push(['dim', ' · '], [leftMs > 0 ? 'yellow' : 'red', clock]);
  right.push(...pageNote(page));
  return split(left, right, max);
}

/** Who watches the tower now, in the program's words: this terminal, the page, other terminals by their labels. */
function watchersOf(m) {
  const you = m.you ?? null;
  const names = [];
  for (const w of m.watchers ?? []) {
    let name;
    if (you && w.kind === you.kind && (w.id === you.id || (w.label && w.label === you.label))) name = t('ck.watch.you');
    else if (w.kind === 'page') name = t('ck.watch.page');
    else name = String(w.label ?? w.kind ?? '');
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Nobody watching, and where an approval request goes then, as the gate policy in force says it — the meaning the page's
 * "when you step away" says (web/js/clients.js awayFacts, D46): the terminal under whenUnwatched "ask", Claude Code's own
 * permission check under "pass", no request at all with the gate off. A policy the model was not given: no claim.
 */
function nobodyWords(gate) {
  if (!gate || typeof gate !== 'object') return t('ck.watch.none');
  if (gate.enabled !== true) return t('ck.watch.none.off');
  return gate.whenUnwatched === 'pass' ? t('ck.watch.none.pass') : t('ck.watch.none.ask');
}

/**
 * What row B says on its right: why this cockpit lost the act and how to get it back; else that hooks cannot find the
 * tower, whoever watches (nothing comes to them then) — before a cockpit that only reads says so, for A finds no tower to
 * attach to meanwhile —; else who watches.
 */
function bannerOf(m) {
  const why = m.can?.act ? null : m.can?.why ?? 'read_only';
  if (why && !(m.unfound && (why === 'read_only' || why === 'unattached'))) return [['bold yellow', tOr(`ck.why.${why}.short`, t('ck.why.read_only.short'))]];
  if (m.unfound) return [['bold red', t('state.notFound')]];
  const names = watchersOf(m);
  if (!names.length) return [['dim', nobodyWords(m.gate)]];
  return [['dim', `${t('ck.watch.by')} `], ['', names.join('·')]];
}

/** Row B's right side, and the room it leaves the fleet. */
function fleetRoom(m, max) {
  const right = bannerOf(m);
  const rw = Math.min(widthOf(clip(right, max)), max);
  return { right, room: Math.max(1, max - rw - 2) };
}

/** Row B: the fleet, and who watches (or why not). */
function fleetRow(m, max, now) {
  const { right, room } = fleetRoom(m, max);
  const entries = m.fleet?.entries ?? [];
  if (!entries.length) return clip(right, max);
  const line = fleetLine(m.fleet, { now, width: room, cells: drawn });
  return split(line, right, max);
}

/**
 * The ids of the sessions row B names by their badge and name at this width (fleetPlan), as footerRows draws it; none
 * while the editor's delivery row stands in its place. A narrow window's line that leads with a badge alone leans on it
 * (app.js tagOf).
 * @returns {Set<string>}
 */
export function fleetNamed(given, { cols, now }) {
  const m = waitingOf(given);
  if (m.deliver && m.line?.kind === 'editor') return new Set();
  const max = Math.max(1, Math.floor(Number(cols) || 80) - 1);
  const { room } = fleetRoom(m, max);
  return new Set(fleetPlan(m.fleet ?? {}, { now, width: room, cells: drawn }).drawn.map((e) => e.id));
}

/** The context's words as every line says them ("컨텍스트 41%"), whatever its number: where a line says the context. */
function contextWords() {
  const [before, after = ''] = t('sig.context_high', { n: '\u0000' }).split('\u0000').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`));
  return new RegExp(`^${before}\\d+${after}`);
}

/**
 * A live line with how far the next compaction is (compactionWords, D66: an estimate, marked in its words) right after
 * the context's figure: beside it, never instead of it — a line that does not say the context says neither. Each part of
 * it is whole or not there: no narrow row says the estimate without its mark.
 * @param {any[]} pieces a live line (words.js liveLine) @param {object|null} compaction the row's context.compaction
 */
export function besideContext(pieces, compaction) {
  const words = compactionWords(compaction);
  if (!words) return pieces;
  const said = contextWords();
  const at = pieces.findIndex((p) => Array.isArray(p) && said.test(String(p[1] ?? '')));
  return at < 0 ? pieces : [...pieces.slice(0, at + 1), ['dim', ' · '], ...words.map(([style, text]) => whole(style, text)), ...pieces.slice(at + 1)];
}

/** A state as stateLabel() draws it, in one piece: a row with no room for its words and, for a guess, their grade keeps the glyph alone. */
const statePiece = (state, basis) => aside(STATE_STYLE[state], stateLabel(state, basis).map(textOf).join(''), stateWords(state, basis));

/**
 * A session's live line as row C and the watch's last row draw it: its state, as everywhere a state is drawn, an inferred
 * one saying so; what liveLine() says after it; how far the next compaction is (besideContext). No narrow row says a
 * guess of it without its grade: the state, the last words of the signal's name ("14:20에 스스로 이어 감(추정)",
 * "응답 없음(추정)") and the estimate are each whole or not there.
 * @param {object} live src/core/feed.js liveOf() @param {string|null} basis the state's
 * @param {object|null} compaction the row's context.compaction @param {number} now
 */
export function liveWords(live, basis, compaction, now) {
  const told = toldSignal(live);
  const name = told ? signalWords(told, now) : '';
  const after = liveLine(live, now).slice(1).flatMap((p) => (name && Array.isArray(p) && textOf(p).startsWith(name)
    ? [aside(styleOf(p), name, name.slice(name.lastIndexOf(' · ') + 1)), [styleOf(p), textOf(p).slice(name.length)]] : [p]));
  return besideContext([statePiece(live.state, basis), ...after], compaction);
}

/** What row C says of a stop that stands for the focused session (the tower's row: armed or applied, D85): an explicit map. */
const STOP_ROW = { armed: 'stop.armed', applied: 'stop.applied.row' };

/**
 * Row C's words for the stop that stands, with their style: what only the index knows comes first (the row's `stopNote`)
 * — not reaching the session, the alarm, armed or taken: a short form of the deck's words (stop.unreached.row, as
 * stop.applied.row stands beside stop.applied) that keeps what to do — Esc in its terminal — and leaves the session's
 * name and state room at 80 columns, the deck and the strip's title keeping the whole sentence; taken by a subagent's
 * hook only, that — else the row's own word. Asked for or taken is news, not an alarm, as the deck and the terminal's
 * stop lines say it (D85, D46). Null when no stop stands.
 * @param {string|null} stop the row's stop · @param {string|null} note the row's stopNote
 * @returns {[string, string]|null}
 */
function stopWords(stop, note) {
  if (!Object.hasOwn(STOP_ROW, stop ?? '')) return null;
  if (note === 'unreached') return ['bold red', t('stop.unreached.row')];
  if (note === 'agent' && stop === 'armed') return ['bold yellow', t('stop.applied.agent')];
  return ['bold yellow', t(STOP_ROW[stop])];
}

/**
 * Row C, when nothing else takes it: the focused session's live line (liveWords). A stop that stands for it is said after
 * it, kept whole where the row has room (the live line gives way first), as the queued count is.
 */
function liveRow(m, max, now) {
  const entries = m.fleet?.entries ?? [];
  const entry = entries.find((e) => e.id === m.focus) ?? null;
  if (!entry) return clip([['dim', entries.length ? t('ck.noFocus') : t('ck.noSessions')]], max);
  const said = stopWords(m.stop, m.stopNote ?? null);
  const stop = said ? [['dim', ' · '], said] : [];
  const queued = [...(Number.isFinite(m.queued) && m.queued > 0 ? [['dim', ' · '], ['cyan', `⏎${m.queued}`]] : []), ...stop];
  const pieces = m.live ? liveWords(m.live, entry.basis, m.compaction ?? null, now) : [statePiece(entry.state, entry.basis)];
  const suffix = clip(queued, Math.max(0, max - 8));
  const room = Math.max(1, max - widthOf(suffix));
  return [...clip([...head(entry, room), ...pieces], room), ...suffix];
}

/** The fewest cells of a quoted text a narrow confirm line keeps before its guiding words give way. */
const QUOTE_MIN = 12;
/**
 * A confirm line: what it does, then its code once it may be typed, or how long until then. The code and the time are
 * never cut. `what` is a string, cut to the room they leave; or, from a window that quotes a text, its parts
 * `{ lead, quote, keep, more, tail }` (overlays/queue.js asking()), and then the quoted text is what gives way: where the
 * whole quote does not fit, the guiding words without a number go first ("type it to go ahead", "any other key
 * cancels"); the note after the tail's " — " (all of the tail, where it starts with one) goes only where not even
 * QUOTE_MIN cells of the quote would fit; the quote is cut to the room left, so it shows some of the text wherever there
 * is room for any. Where not even "…" of it fits beside the rest, the line count the quote closes with (`more`, the end of
 * `keep`: "외 2줄") is left out whole — never cut — and the quote's closing mark stays. So what the key does (`lead`,
 * `tail`) stays, and the line count with it wherever the row has room for both.
 */
function confirmRow(line, max) {
  const HOLE = '\u0000';
  const sec = (ms) => Math.max(1, Math.ceil(Math.max(0, ms) / 1000));
  const text = line.ready
    ? `${t('key.confirm', { what: HOLE, code: line.code, sec: sec(line.left) })}${line.entered ? ` · ${line.entered}/${String(line.code).length}` : ''}`
    : t('key.confirm.wait', { what: HOLE, sec: sec(line.wait) });
  const [before, whole = ''] = text.split(HOLE);
  const style = line.ready ? 'bold yellow' : 'dim';
  const w = line.what;
  if (!w || typeof w !== 'object') {
    const what = fit(steady(String(w ?? '')), Math.max(0, max - drawn(before) - drawn(whole)));
    return clip([['bold', before], ['bold', what], [style, whole]], max);
  }
  const [lead, quote, more] = [w.lead, w.quote, w.more].map((x) => String(x ?? ''));
  let keep = String(w.keep ?? '');
  let tail = String(w.tail ?? '');
  const segs = whole.split(' · ');
  const after = () => segs.join(' · ');
  const need = (q) => drawn(before) + drawn(after()) + drawn(lead) + q + drawn(keep) + drawn(tail);
  for (let i = segs.length - 1; i > 0 && need(drawn(quote)) > max; i -= 1) if (!/\d/.test(segs[i])) segs.splice(i, 1);
  // The note is what follows the tail's " — ", in any language: en's release tail is the note alone (" — looked at …").
  const note = tail.indexOf(' — ');
  if (need(Math.min(drawn(quote), QUOTE_MIN)) > max && note !== -1) tail = tail.slice(0, note);
  const room = Math.max(0, max - drawn(before) - drawn(after()));
  if (more && keep.endsWith(more) && drawn(lead) + 1 + drawn(keep) + drawn(tail) > room) keep = keep.slice(0, keep.length - more.length);
  const shown = fit(steady(quote), Math.max(1, room - drawn(lead) - drawn(keep) - drawn(tail)));
  return clip([['bold', before], ...clip([['bold', lead], ['bold', shown], ['bold', keep], ['bold', tail]], room), [style, after()]], max);
}

/** Row C as the open line says. */
function lineRow(m, max, now) {
  const line = m.line;
  if (!line) return liveRow(m, max, now);
  switch (line.kind) {
    case 'editor': return clip(line.pieces ?? [], max);
    case 'confirm': return confirmRow(line, max);
    case 'lock': return clip([['bold red', t('lock.line')]], max);
    case 'hint': return clip([['yellow', String(line.text ?? '')]], max);
    case 'menu': return clip(line.pieces ?? [], max);
    default: return liveRow(m, max, now);
  }
}

/**
 * One story per frame: a session an approval waits for is waiting on the human, whatever its last records say. Rows B and
 * C say so, as row A does — never "working" beside it — from the earliest request of that session, in the core's words for
 * it: the status the core gives a session its desk holds a request for (approvalStatus) and the signal it raises for a
 * session in that state (needsYouSignal, as the live view carries it), so a line tells it as it tells the tower's own. One
 * that already says it waits on the human with a signal a line tells keeps its own words (how long, and why); one that
 * says it waits with none keeps how long, and tells the approval.
 * @param {object} m the footer's model
 * @returns {object} the model with those sessions' entries and live view said so
 */
export function waitingOf(m) {
  const since = new Map();
  for (const a of m.approvals ?? []) {
    if (!a?.sessionId) continue;
    const at = Number.isFinite(a.requestedAt) ? a.requestedAt : null;
    const was = since.get(a.sessionId);
    since.set(a.sessionId, was === undefined || was === null ? at : at === null ? was : Math.min(was, at));
  }
  if (!since.size) return m;
  const when = (id, fallback) => since.get(id) ?? fallback;
  const told = (x) => x?.state === 'needs_you';
  const entries = (m.fleet?.entries ?? []).map((e) => {
    if (!since.has(e.id) || told(e)) return e;
    const status = approvalStatus(when(e.id, e.since));
    const signal = needsYouSignal(status);
    return { ...e, state: status.state, basis: status.basis, reason: status.reason, since: status.since, signal: { code: signal.code, level: signal.level } };
  });
  let live = m.live;
  if (live && since.has(m.focus) && !(told(live) && toldSignal(live))) {
    const status = approvalStatus(told(live) ? live.since : when(m.focus, live.since));
    live = { ...live, state: status.state, since: status.since, signal: liveSignalOf(needsYouSignal(status)) };
  }
  return { ...m, fleet: { ...m.fleet, entries }, live };
}

/** Row C alone, at this width: what the cockpit's line says (an overlay draws it as its last row). */
export function lineOf(m, { cols, now }) {
  return lineRow(waitingOf(m), Math.max(1, Math.floor(Number(cols) || 80) - 1), now);
}

/** Row D: the keys that do the most, for the mode the cockpit is in, by whole items (hints.js FOOTER_HINTS says what gives way). */
function hintRow(m, max) {
  const why = m.can?.why;
  // In an editor whose Tab moves the scope (a direction's, and the north star's while the autopilot is on) Tab says so. The
  // field a ticket is typed in is one line: Enter hands it over, and nothing typed there stays.
  const key = m.line?.kind === 'editor' ? (m.ticket ? 'ck.hints.ticket' : m.scopeKeys ? 'ck.hints.edit.scope' : 'ck.hints.edit') : m.can?.act ? 'ck.hints'
    : why === 'read_only' ? 'ck.hints.readOnly' : why === 'unattached' ? 'ck.hints.unattached' : 'ck.hints.revoked';
  return clip([['dim', fitHints(t(key), max, FOOTER_HINTS)]], max);
}

/**
 * The footer's rows, top to bottom.
 * @param {{fleet:object, focus:string|null, approvals:object[], live:object|null, queued:number, watchers:object[], you:object|null,
 *   gate?:{enabled?:boolean, whenUnwatched?:string}|null, unfound?:boolean, can:{act:boolean, why:string|null}, line:null|{kind:string},
 *   deliver:Array|null, stop?:'armed'|'applied'|null, stopNote?:'unreached'|'agent'|null, scopeKeys?:boolean, ticket?:boolean}} m gate: the gate policy in force (the
 *   tower's health), for what row B says while nobody watches · unfound: hooks cannot find the tower (its health's
 *   state.found) · stop: the stop the tower's row says stands for the focused
 *   session · stopNote: what only the index knows of it, from the same row (not reaching the session, taken by a subagent only)
 *   · scopeKeys: the open editor's Tab moves the direction's scope, and row D says so · ticket: the open editor takes a ticket
 * @param {{cols:number, rows:number, now:number}} size
 * @returns {Array<Array<[string,string]>>}
 */
export function footerRows(given, { cols, rows, now }) {
  const m = waitingOf(given);
  const max = Math.max(1, Math.floor(Number(cols) || 80) - 1);
  const out = [];
  if ((m.approvals ?? []).length) out.push(approvalRow(m, max, now));
  out.push(m.deliver && m.line?.kind === 'editor' ? clip(m.deliver, max) : fleetRow(m, max, now));
  out.push(lineRow(m, max, now));
  if ((Number(rows) || 0) >= FOOTER_HINT_ROWS) out.push(hintRow(m, max));
  return out;
}
