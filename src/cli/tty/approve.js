// The terminal's approval window (D19, D33, D41). It shows one waiting request whole: who asks, the rule
// and its reason, where, how long the session will still wait, and the command — every line numbered, long lines wrapped,
// never cut, the part that matched the rule marked, paged with the keys.
//
// What is drawn is what runs, in any terminal. The command and everything else that comes from the request is drawn
// in an exact alphabet: printable ASCII, Hangul syllables and compatibility jamo, CJK ideographs with Extension A, kana and
// the fullwidth forms U+FF01–FF60 are drawn as themselves, and every other code point — a TAB, a control, a mark, an emoji,
// a character that reorders text — as the visible escape ⟨U+XXXX⟩. Each of those has one width in every terminal (1 or
// 2), so "seen whole" never rests on a guess of how wide a character is drawn. The window's own words count every
// character outside that alphabet as two cells, the widest a terminal draws it, so no row wraps over the next.
//
// Deciding is the arming machine's (src/core/arming.js): a or d after a pause, 2.5 s, then the three digits shown. Allow
// arms only once every part of the command has been on screen — jumping to the end is not reading it. A decision belongs
// to the card it was armed on: a change of the list that moves or drops that card disarms. The window holds nothing the
// assistant wrote; what it sends is the decision, the reason, and the length of the command it showed (D41).
import { t, tOr } from '../../../web/js/i18n.js';
import { safe } from '../term.js';
import { newArming, shown, focus as focusArming, press, armDeny, away, armedState } from '../../core/arming.js';
import { fitHints } from '../cockpit/hints.js';
import { gaveBackWhy } from '../../../web/js/ledger.js';

const MARK = 'bold yellow';

/** The cells a code point of the exact alphabet takes, or 0 when it is not in the alphabet. */
function alphabet(cp) {
  if (cp >= 0x20 && cp <= 0x7e) return 1;                               // printable ASCII
  if (cp >= 0xac00 && cp <= 0xd7a3) return 2;                           // Hangul syllables
  if (cp >= 0x3131 && cp <= 0x318e && cp !== 0x3164) return 2;          // Hangul compatibility jamo, not the filler
  if ((cp >= 0x3041 && cp <= 0x3096) || (cp >= 0x309b && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) return 2;   // kana, not the combining marks
  if ((cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff)) return 2;   // CJK unified ideographs and Extension A
  if (cp >= 0xff01 && cp <= 0xff60) return 2;                           // fullwidth forms
  return 0;
}
/** The visible escape of a code point outside the alphabet: ASCII and ⟨ ⟩ (narrow everywhere), one cell per character. */
const escapeOf = (cp) => `⟨U+${cp.toString(16).toUpperCase().padStart(4, '0')}⟩`;

/** Text from the request as the window draws it: the exact alphabet as itself, everything else as ⟨U+XXXX⟩. */
export function exact(text) {
  let out = '';
  for (const c of String(text ?? '')) { const cp = c.codePointAt(0); out += alphabet(cp) ? c : escapeOf(cp); }
  return out;
}

/** Cells as the widest terminal draws them: the alphabet and ⟨ ⟩ exactly, anything else two (East Asian ambiguous drawn wide). */
function width(s) {
  let w = 0;
  for (const c of String(s)) { const cp = c.codePointAt(0); w += alphabet(cp) || (cp === 0x27e8 || cp === 0x27e9 ? 1 : 2); }
  return w;
}

/** m:ss of a duration. */
const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
/** When the hook stops waiting: the deadline the desk gives, else what the request says. */
function deadlineOf(card) {
  if (Number.isFinite(card.deadline)) return card.deadline;
  if (Number.isFinite(card.requestedAt) && Number.isFinite(card.timeoutSec)) return card.requestedAt + card.timeoutSec * 1000;
  return Number.isFinite(card.expiresAt) ? card.expiresAt : null;
}
/** Does the card hold the whole command, or only a head of it (D41)? */
const whole = (card) => typeof card?.command === 'string' && (!Number.isFinite(card.length) || card.length === card.command.length);

/**
 * The units of a text as drawn: one per code point, each saying which characters of `text` it shows. `exact`: request text,
 * in the exact alphabet; else the window's own words, made safe. An escape wider than `room` comes in pieces; only its last
 * piece counts its character as shown.
 */
function unitsOf(text, mode, room) {
  const out = [];
  let i = 0;
  for (const c of String(text)) {
    const cp = c.codePointAt(0);
    const from = i;
    i += c.length;
    const w = alphabet(cp);
    if (w) { out.push({ text: c, from, to: i, w }); continue; }
    const s = mode === 'exact' ? escapeOf(cp) : safe(c);
    const sw = width(s);
    if (sw <= room) { out.push({ text: s, from, to: i, w: sw }); continue; }
    const pieces = [...s];
    pieces.forEach((p, k) => out.push({ text: p, from, to: k === pieces.length - 1 ? i : from, w: width(p) }));
  }
  return out;
}

/**
 * Text cut into rows of at most `room` cells — after a blank where one stands in the second half of the row, so words stay
 * whole where they can; the blank stays at the end of its row, so the rows joined are the text as drawn.
 * @returns {{text:string, from:number, to:number, w:number}[][]}
 */
function wrap(text, room, mode = 'exact') {
  const rows = [];
  let row = [];
  let used = 0;
  let blank = -1;                                                   // the last blank in the row: a row may end after it
  for (const u of unitsOf(text, mode, room)) {
    if (used + u.w > room && row.length) {
      if (blank >= 0 && blank < row.length - 1 && blank >= row.length / 2) {
        const carried = row.slice(blank + 1);
        rows.push(row.slice(0, blank + 1));
        row = carried;
        used = carried.reduce((n, x) => n + x.w, 0);
      } else { rows.push(row); row = []; used = 0; }
      blank = -1;
      if (used + u.w > room && row.length) { rows.push(row); row = []; used = 0; }
    }
    if (u.text === ' ') blank = row.length;
    row.push(u); used += u.w;
  }
  rows.push(row);
  return rows;
}

/** How many times `part` occurs in `text`, overlapping ones counted (stops at 2: once is all that matters). */
function occurrences(text, part) {
  let n = 0;
  for (let at = text.indexOf(part); at >= 0 && n < 2; at = text.indexOf(part, at + 1)) n += 1;
  return n;
}

/**
 * The gutter for a command of `digits`-digit line numbers in `room` cells: `  12 │ ` (│ and ┆ counted as two cells, as a
 * terminal that draws ambiguous characters wide does), `  12|` when that leaves too little room, `|` when even that does.
 */
function gutterFor(digits, room) {
  if (room - (digits + 4) >= 10) return { first: (n) => `${String(n).padStart(digits)} │ `, more: `${' '.repeat(digits)} ┆ `, w: digits + 4 };
  if (room - (digits + 1) >= 1) return { first: (n) => `${String(n).padStart(digits)}|`, more: `${' '.repeat(digits)}:`, w: digits + 1 };
  return { first: () => '|', more: ':', w: 1 };
}

const LAYOUTS = new WeakMap();   // card → { cols, rows } : the command laid out once per width
/**
 * The command as body rows: a gutter with the line number on each line's first row and `┆` on the rows it wraps onto,
 * the text in runs of one style (the matched part marked, where it occurs once). Each row knows which characters it shows;
 * a line's last row includes its line break, so rows that were all on screen cover the whole command.
 */
function layout(card, cols) {
  const cached = LAYOUTS.get(card);
  if (cached && cached.cols === cols) return cached.rows;
  const { command } = card;
  const lines = linesOf(command);
  const digits = String(lines.length).length;
  const gutter = gutterFor(digits, cols - 1);
  const room = cols - 1 - gutter.w;
  const at = card.segment && occurrences(command, card.segment) === 1 ? command.indexOf(card.segment) : -1;
  const mark = at >= 0 && card.segment.length < command.length ? [at, at + card.segment.length] : null;
  const rows = [];
  lines.forEach(({ text: line, at: offset, end }, i) => {
    const wrapped = wrap(line, room);
    wrapped.forEach((units, k) => {
      const pieces = [['dim', k === 0 ? gutter.first(i + 1) : gutter.more]];
      for (const u of units) {
        const style = mark && offset + u.from < mark[1] && offset + u.to > mark[0] ? MARK : '';
        const last = pieces.at(-1);
        if (pieces.length > 1 && last[0] === style) last[1] += u.text; else pieces.push([style, u.text]);
      }
      const from = k === 0 ? offset : offset + (units[0]?.from ?? 0);
      rows.push({ pieces, from, to: k === wrapped.length - 1 ? end : offset + (units.at(-1)?.to ?? 0) });
    });
  });
  LAYOUTS.set(card, { cols, rows });
  return rows;
}

/**
 * The lines of a command as the page splits them (legible()): at a line feed or a CRLF — a carriage return alone stays in its
 * line and is shown as its code point. `end`: where the next line begins, its line break included.
 * @returns {{text:string, at:number, end:number}[]}
 */
function linesOf(command) {
  const out = [];
  const breaks = /\r?\n/g;
  let at = 0;
  for (let m = breaks.exec(command); m !== null; m = breaks.exec(command)) {
    out.push({ text: command.slice(at, m.index), at, end: m.index + m[0].length });
    at = m.index + m[0].length;
  }
  out.push({ text: command.slice(at), at, end: command.length });
  return out;
}

/** Text wrapped to rows of pieces in one style, cut nowhere (a header line: where, the matched part; or the status). */
function wrapped(style, text, cols, indent = '', mode = 'exact') {
  const iw = width(indent);
  return wrap(String(text), Math.max(1, cols - 1 - iw), mode).map((units, k) => [['dim', k === 0 ? indent : ' '.repeat(iw)], [style, units.map((u) => u.text).join('')]]);
}
/** The window's words in one style on at most `max` rows; what does not fit ends the last row with "…". */
function block(style, text, cols, max) {
  const rows = wrapped(style, text, cols, '', 'words');
  if (rows.length <= max) return rows;
  const rest = rows.slice(max - 1).map((r) => r[1][1]).join('');
  return [...rows.slice(0, max - 1), fitRow([[style, rest]], cols)];
}
/** One row from pieces, cut to the room (a header or footer line; never the command). Request text in it is drawn exact already. */
function fitRow(pieces, cols) {
  let room = cols - 1;
  const out = [];
  for (const [style, text] of pieces) {
    if (room <= 0) break;
    let s = safe(text);
    const w = width(s);
    if (w > room) {
      let cut = '';
      let n = 0;
      for (const c of s) { const x = width(c); if (n + x > room - 2) break; cut += c; n += x; }   // "…" counts two
      s = room >= 2 ? `${cut}…` : '';
      room = 0;
    } else room -= w;
    if (s) out.push([style, s]);
  }
  return out;
}
const rowWidth = (row) => width(row.map((p) => p[1]).join(''));

/** A decision in a word; a permission check a headless session's human did not answer here was denied (H8, the ledger's words). */
const decisionWord = (d, headless = false) => (d === 'handback' && headless ? t('flow.ap.handback.headless')
  : d === 'allow' || d === 'deny' || d === 'withdrawn' || d === 'handback' ? t(`arm.decision.${d}`) : t('arm.decision.unknown'));
/**
 * A withdrawal whose reason is the account (explicit, C7): its session's turn or process ended first (ENDED), it was
 * settled as the session went on (`elsewhere` — headless, by Claude Code before an answer: K5), or the gate stepped aside
 * (`passed`). Said in the words every surface shares (web/js/ledger.js gaveBackWhy, D46).
 */
const SETTLED_WHY = new Set(['ended', 'elsewhere', 'passed']);
/**
 * How a request was settled before this window's decision reached it — as the record on the list says it, or as the door's
 * 409 not_pending says it (K2: decision, decidedBy; stopped when a stop settled it, C4; note when it was withdrawn; headless
 * when its session is): a stop's denial as a stop, never someone's; a withdrawal by why, or — headless — as the denial
 * Claude Code makes of what nobody answered (H8); any other decision by who made it.
 * @param {{decision?:string|null, by?:string|null, stopped?:boolean, note?:string|null}} s @param {boolean} headless
 */
function settledWords(s, headless) {
  if (s.stopped === true) return t('approval.was.stopped');
  if (s.decision === 'withdrawn') {
    if (typeof s.note === 'string' && SETTLED_WHY.has(s.note)) return t('arm.settled', { why: gaveBackWhy(s.note, { headless }) });
    return t(headless ? 'arm.was.withdrawn.headless' : 'approval.was.withdrawn');
  }
  const decision = decisionWord(s.decision, headless);
  return s.by ? t('arm.elsewhere', { decision, by: exact(s.by) }) : t('arm.elsewhere.anon', { decision });
}
/** Why nothing may be decided, in a headless session's own words where they differ (explicit): past its wait, Claude Code denies it. */
const HEADLESS_REFUSAL = { expired: 'arm.why.expired.headless' };
/** The code as the window shows it: the digits typed so far ticked off. */
const codeText = (code, entered) => `${'✓'.repeat(Math.max(0, Math.min(entered, code.length)))}${code.slice(Math.max(0, entered))}`;

/**
 * One request as rows of the approval window. Pure.
 * @param {object} card the request: { id, sessionId, label?, tool, command, segment, rule, why, cwd, agentId, requestedAt,
 *   deadline?, timeoutSec?, expiresAt?, decision?, decidedBy?, note?, stopped?, grants?, kind?, again?, headless? } — or a head
 *   ({ head, length, grants? }) while the whole command is on its way. kind 'permission': Claude Code's own permission check
 *   (D91), its request as the command — named as such where a rule would be, with what its allow does; again: the gate just
 *   allowed the same call; headless: its session is `claude -p` (H8), where what is not allowed here Claude Code denies (F8)
 * @param {{offset?:number, armed?:'allow'|'deny'|null, code?:string|null, entered?:number, wait?:number, left?:number, why?:string|null,
 *   now:number, approveGrants?:boolean, index?:number, count?:number, note?:string, outcome?:object|null, gone?:boolean}} o
 *   approveGrants: the policy now, for a card that does not say what its allow does (no boolean `grants`) ·
 *   armed with no code: the code has not appeared yet (`wait` ms to go) · outcome: what became of a decision sent from here:
 *   { kind: 'sending'|'sent'|'elsewhere'|'failed', decision, by, code, why, said, stopped?, note?, headless? } — an
 *   'elsewhere' one carries what the door's 409 said of how it was settled (K2)
 * @param {{cols:number, rows:number}} size
 * @returns {{rows:Array, seenWhole:boolean, maxOffset:number, offset:number, range:{from:number,to:number}|null, body:number, bodyAt:number, total:number}}
 *   rows: each an array of [style, text] pieces for paint(), none wider than cols − 1 even where ambiguous characters are
 *   drawn wide · seenWhole: the last row of the command is on screen · range: the characters of the command on screen ·
 *   body: command rows shown, bodyAt: where they start
 */
export function renderApproval(card, { offset = 0, armed = null, code = null, entered = 0, wait = 0, left = 0, why = null, now = Date.now(), approveGrants = false, index = 0, count = 1, note = '', outcome = null, gone = false } = {}, { cols = 80, rows = 24 } = {}) {
  cols = Math.max(8, Math.floor(cols) || 8);
  rows = Math.max(3, Math.floor(rows) || 3);
  // ── the head of the window ──
  const label = exact(card.label || String(card.sessionId ?? '').slice(0, 8));
  const until = deadlineOf(card);
  const remaining = until === null ? null : until - now;
  // A headless session (claude -p, H8) has no terminal to go back to: what nobody allows here, Claude Code denies (F8). The
  // card says so, or the door's refusal of a decision does (its 409's `headless`, K2).
  const headless = card.headless === true || (outcome?.kind === 'elsewhere' && outcome.headless === true);
  const timeText = remaining === null ? '' : remaining > 0 ? t('arm.left', { t: clock(remaining) }) : t(headless ? 'arm.over.headless' : 'arm.over');
  const timeStyle = remaining !== null && remaining < 30_000 ? 'bold red' : 'dim';
  const titlePieces = [['bold yellow', `⚑ ${t('arm.title', { i: index + 1, n: Math.max(count, index + 1) })}`], ['', ` · ${label}`], ['dim', card.tool ? ` · ${exact(card.tool)}` : '']];
  // The time left stands at the right end and is never what gets cut: the title gives way to it, and where both do not fit
  // on one row the time takes rows of its own.
  const timeWidth = width(safe(timeText));
  let titleRow;
  let timeRows = [];
  if (!timeText) titleRow = fitRow(titlePieces, cols);
  else if (timeWidth + 1 + 4 <= cols - 1) {
    const title = fitRow(titlePieces, cols - timeWidth - 1);
    titleRow = [...title, ['', ' '.repeat(Math.max(1, cols - 1 - rowWidth(title) - timeWidth))], [timeStyle, safe(timeText)]];
  } else {
    titleRow = fitRow(titlePieces, cols);
    timeRows = block(timeStyle, timeText, cols, 2).map((r) => r.filter((p) => p[1] !== ''));
  }
  // Claude Code's own permission check (D91) stands where a gate request's rule would: it was not stopped by a rule.
  const permission = card.kind === 'permission';
  const reason = permission ? '' : tOr(`gate.why.${card.rule}`, '') || exact(card.why || '');
  const ruleRow = permission ? fitRow([['bold', t('arm.kind.permission')]], cols)
    : fitRow([['bold', t('arm.rule', { rule: exact(card.rule ?? '') })], ['', reason ? ` — ${reason}` : '']], cols);
  const optional = [];                                              // rows that give way first when the window is short
  // Headless: not allowed here, it is denied — the page card's words (ans.perm.headless, D46); the gate's ask the same (H8).
  if (headless) optional.push(fitRow([['yellow', t('ans.perm.headless')]], cols));
  // The same call the gate just allowed, asked again by Claude Code (H4): said before where and who.
  if (permission && card.again === true) optional.push(fitRow([['yellow', t('arm.permission.again')]], cols));
  if (card.cwd) optional.push(...wrapped('', card.cwd, cols, `${t('arm.cwd', { cwd: '' }).trimEnd()} `));
  if (card.agentId) optional.push(fitRow([['dim', `${t('approval.agent')} · ${exact(card.agentId)}`]], cols));
  const isWhole = whole(card);
  const lines = isWhole ? linesOf(card.command).length : 0;
  let partRows = [];
  if (isWhole && card.segment && card.segment.trim() !== card.command.trim()) {
    const times = occurrences(card.command, card.segment);
    partRows = times === 1 ? [fitRow([[MARK, t('arm.marked')]], cols)]
      : [fitRow([['bold', t(times > 1 ? 'arm.part.repeated' : 'arm.part')]], cols), ...wrapped(MARK, card.segment, cols, '  ')];
  }
  const divider = fitRow([['dim', `── ${isWhole ? t('arm.body', { n: card.command.length.toLocaleString('en-US'), lines }) : t('arm.waiting')} ──`]], cols);

  // ── the foot: what the keys do now ──
  const settled = card.decision ? { kind: 'elsewhere', decision: card.decision, by: card.decidedBy ?? null, stopped: card.stopped === true, note: card.note ?? null } : outcome;
  // One line that says what the keys do now — on two rows where it needs them, so the code or the reason is never cut.
  let status;
  if (settled?.kind === 'elsewhere') status = ['bold', settledWords(settled, headless)];
  else if (settled?.kind === 'sending') status = ['bold', t('arm.sending', { decision: decisionWord(settled.decision) })];
  else if (settled?.kind === 'sent') status = ['green', t('arm.sent', { decision: decisionWord(settled.decision) })];
  else if (armed && code) status = ['bold yellow', t(`arm.armed.${armed}`, { code: codeText(String(code), entered), sec: Math.max(1, Math.ceil(left / 1000)) })];
  else if (armed) status = ['bold yellow', t(`arm.wait.${armed}`, { sec: Math.max(1, Math.ceil(wait / 1000)) })];
  else if (settled?.kind === 'failed') status = ['red', t('arm.failed', { why: settled.said ?? (settled.code ? tOr(`err.code.${settled.code}`, exact(settled.why || settled.code)) : exact(settled.why || '')) })];
  else if (why) status = ['yellow', headless && Object.hasOwn(HEADLESS_REFUSAL, why) ? t(HEADLESS_REFUSAL[why]) : tOr(`arm.why.${why}`, why === 'cancelled' ? t('key.hint.cancelled') : exact(why))];
  else status = ['dim', fitHints(t('arm.keys'), cols - 1, { kept: new Set(['a', 'd', 'Esc']), measure: width })];
  const foot = [];
  if (gone) foot.push(fitRow([['yellow', t('arm.gone')]], cols));
  if (note) foot.push(fitRow([['', t('arm.note', { note: exact(note.replace(/\s+/g, ' ')) })]], cols));
  // What allow does is the request's own (`grants`, as its hook filed it and will act on it); a request that does not say
  // (a hook of an older version) is worded from the policy handed in.
  // A permission check's allow passes Claude Code's own check for this one call (answer.permissions), whatever the gate's policy.
  const grantsNow = typeof card.grants === 'boolean' ? card.grants : approveGrants === true;
  const grants = fitRow(permission ? [['yellow', t('arm.permission.allow')]] : grantsNow ? [['yellow', t('arm.grants')]] : [['dim', t('approval.restrict')]], cols);
  const statusRows = block(status[0], status[1], cols, rows >= 6 && status[0] !== 'dim' ? 2 : 1).map((r) => r.filter((p) => p[1] !== ''));

  // ── the body: the command, paged ──
  const all = isWhole ? layout(card, cols) : [];
  const total = all.length;
  // The title, the command and the status always stay. When the window is short the rest gives way, in this order: the
  // grants line, the optional rows (a headless session's line, the same call asked again, the cwd and the agent), the
  // matched-part note, the reason written, the position, the rule, the divider,
  // and last the time on rows of its own.
  const keep = { grants: 1, optional: optional.length, part: partRows.length, notes: foot.length, position: 1, rule: 1, divider: 1, time: timeRows.length };
  const framing = () => 1 + statusRows.length + Object.values(keep).reduce((a, b) => a + b, 0);
  const want = Math.min(Math.max(total, 1), 3);
  for (const k of Object.keys(keep)) if (rows - framing() < want) keep[k] = 0;
  const page = Math.max(1, Math.min(rows - framing(), Math.max(total, 1)));
  const maxOffset = Math.max(0, total - page);
  const at = Math.max(0, Math.min(Math.floor(offset) || 0, maxOffset));
  const shownRows = all.slice(at, at + page);
  const seenWhole = isWhole && at + page >= total;
  const body = isWhole ? shownRows.map((r) => r.pieces) : [fitRow([['yellow', t('arm.waiting')]], cols)];
  const position = isWhole
    ? fitRow([['dim', `${t('arm.rows', { from: at + 1, to: at + shownRows.length, total })} · `], seenWhole ? ['green', t('arm.seen')] : ['bold', t('arm.more')]], cols)
    : fitRow([['dim', '']], cols);

  const out = [titleRow, ...timeRows.slice(0, keep.time), ...(keep.rule ? [ruleRow] : []), ...optional.slice(0, keep.optional), ...partRows.slice(0, keep.part), ...(keep.divider ? [divider] : [])];
  const bodyAt = out.length;
  out.push(...body, ...(keep.position ? [position] : []), ...(keep.grants ? [grants] : []), ...foot.slice(0, keep.notes), ...statusRows);
  return {
    rows: out,
    seenWhole,
    maxOffset,
    offset: at,
    range: isWhole ? { from: shownRows[0]?.from ?? 0, to: shownRows.at(-1)?.to ?? 0 } : null,
    body: isWhole ? shownRows.length : 0,
    bodyAt,
    total,
  };
}

/** Merged [from, to) ranges of what has been on screen. */
function cover(ranges, { from, to }) {
  const all = [...ranges, [from, to]].sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const r of all) { const last = out.at(-1); if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push([...r]); }
  return out;
}
const coversAll = (ranges, length) => length === 0 || (ranges.length === 1 && ranges[0][0] <= 0 && ranges[0][1] >= length);
/** How many characters of a command of `length` the merged ranges cover. */
const covered = (ranges, length) => ranges.reduce((n, [from, to]) => n + Math.max(0, Math.min(to, length) - Math.max(from, 0)), 0);
/** Where a card stands, as the arming machine compares it: its place in the list, and whether it is whole. */
const posOf = (card, index) => (whole(card) ? index : `${index} head`);
/**
 * The card as the arming machine knows it, read now: its id, its command text (a string: a card changed in place later
 * does not change what was kept) and whether it is whole. A decision arms on these as drawn and is decided only on them.
 */
const facts = (card) => ({ cardId: card?.id ?? null, command: typeof card?.command === 'string' ? card.command : null, whole: Boolean(card) && whole(card) });

/**
 * The approval window as the cockpit drives it. The cockpit runs every key through the keymap first (step() with mode
 * 'overlay', overlay 'approval', armed: window.armed()) and hands the key and step's answer to key(); every key typed into
 * the reason editor in front of the window goes to typed(); it draws with render() after each key and on its clock. A
 * decision goes out through `onDecide(id, decision, { note, shownLength })`, which answers { ok: true } or { ok: false,
 * code, decidedBy?, decision?, stopped?, note?, headless?, message?, said? } (a 409 from the door: settled elsewhere, as it says it was — K2; `said`: why, already in the host's
 * words, with anything from outside drawn by exact() — the window shows it as it is). `repaint` clears the window and draws
 * every row of it again — not only the rows that changed — so text written onto the terminal from outside is gone; it is
 * called when a decision arms and right before one is sent.
 * @param {{now?:()=>number, rand?:()=>number, onDecide:(id:string, decision:'allow'|'deny', o:{note:string, shownLength:number})=>any,
 *   approveGrants?:boolean, onChange?:()=>void, repaint?:()=>void}} o
 */
export function createApproveOverlay({ now = Date.now, rand = Math.random, onDecide, approveGrants = false, onChange = () => {}, repaint = () => {} }) {
  let list = [];
  let index = 0;
  let m = newArming({ rand });
  let hint = null;
  let size = null;
  let page = 1;
  let maxOffset = 0;
  let opened = true;
  let gone = false;
  let reasonFor = null;          // the card the reason editor was opened for
  const offsets = new Map();     // card id → the first command row on screen
  const seen = new Map();        // card id → the ranges of the command that were on screen
  const read = new Map();        // card id → the command those ranges are of
  const notes = new Map();       // card id → the reason written for denying it
  const outcomes = new Map();    // card id → what became of a decision sent from here

  const current = () => list[index] ?? null;
  const redraw = () => { try { repaint(); } catch { /* drawing is the cockpit's; a failed redraw decides nothing */ } };
  const seenWholeOf = (card) => Boolean(card) && whole(card) && read.get(card.id) === card.command && coversAll(seen.get(card.id) ?? [], card.command.length);
  /** What the human had on screen of this card's command, as the door logs it: all of it for an allow (which arms only then), what the drawn pages covered for a deny. */
  const shownOf = (card) => (whole(card) && read.get(card.id) === card.command ? covered(seen.get(card.id) ?? [], card.command.length) : 0);
  /** Why nothing may be decided on this card now, or null. */
  function refusal(card, at, locked) {
    if (locked) return 'locked';
    if (!card) return 'nocard';
    if (!whole(card)) return 'whole';
    const o = outcomes.get(card.id);
    if (card.decision || o?.kind === 'elsewhere' || o?.kind === 'sent') return 'decided';
    if (o?.kind === 'sending') return 'busy';
    const until = deadlineOf(card);
    if (until !== null && at > until) return 'expired';
    return null;
  }
  function send(card, decision) {
    const note = decision === 'deny' ? notes.get(card.id) ?? '' : '';
    outcomes.set(card.id, { kind: 'sending', decision });
    redraw();
    const settle = (res) => {
      if (res && res.ok === false) {
        // Settled before this decision came: as the door says it was (409 not_pending, K2) — a stop's, a withdrawal's note, headless.
        outcomes.set(card.id, res.code === 'not_pending' ? { kind: 'elsewhere', decision: res.decision ?? null, by: res.decidedBy ?? null,
          stopped: res.stopped === true, note: typeof res.note === 'string' ? res.note : null, headless: res.headless === true }
          : { kind: 'failed', decision, code: typeof res.code === 'string' ? res.code : null, why: String(res.message ?? ''), said: typeof res.said === 'string' ? res.said : null });
      } else outcomes.set(card.id, { kind: 'sent', decision });
      onChange();
    };
    try {
      Promise.resolve(onDecide(card.id, decision, { note, shownLength: shownOf(card) })).then(settle, (err) => settle({ ok: false, code: err?.code ?? null, message: err?.message ?? String(err) }));
    } catch (err) { settle({ ok: false, code: err?.code ?? null, message: err?.message ?? String(err) }); }
  }
  const scrollTo = (card, to) => { offsets.set(card.id, Math.max(0, Math.min(to, maxOffset))); };

  return {
    /**
     * The waiting requests, oldest first: whole records, or heads while the whole command is fetched. The card on screen
     * stays by its id. When that card leaves the list, moves in it, or its command changes (a new object, or the same one
     * changed in place), whatever was armed is disarmed at once and the card settles again — before any key can decide,
     * whether or not a frame is drawn in between.
     */
    cards(next) {
      const before = current();
      const beforeIndex = index;
      list = (Array.isArray(next) ? next : []).filter((c) => c && typeof c.id === 'string');
      const keep = before ? list.findIndex((c) => c.id === before.id) : -1;
      if (keep >= 0) index = keep;
      else { if (before) gone = true; index = Math.min(index, Math.max(0, list.length - 1)); }
      // A request whose command changed under its id is another request: what was read of it no longer counts.
      for (const c of list) if (read.has(c.id) && read.get(c.id) !== c.command) { seen.delete(c.id); read.delete(c.id); offsets.delete(c.id); }
      for (const map of [offsets, seen, read, notes, outcomes]) for (const id of map.keys()) if (!list.some((c) => c.id === id)) map.delete(id);
      const after = current();
      const moved = !after || !before || after.id !== before.id || index !== beforeIndex || after.command !== before.command || whole(after) !== whole(before);
      // Unmoved, the card is still compared with what was drawn: a command changed in place on the same object settles again.
      m = shown(m, { ...facts(after), pos: after ? posOf(after, index) : null, at: now(), seenWhole: seenWholeOf(after), fresh: moved });
    },
    current,
    /** Is a decision armed, waiting for its code? (step() hands every key to the arming machine then.) */
    armed: () => armedState(m, now()) !== null,
    /** What the cockpit's footer may say: the card, the armed decision, its code once it may be shown, the last refusal. */
    state() {
      const a = armedState(m, now());
      return { card: current(), armed: a?.decision ?? null, code: a?.ready ? a.code : null, entered: a?.entered ?? 0, wait: a?.wait ?? 0, left: a?.left ?? 0, why: hint };
    },
    title: () => t('arm.tab', { n: list.length }),
    /** The window was opened (by `v`, at `at`): it settles again, and the key that opened it starts the quiet window. */
    open(at = now()) { opened = true; hint = null; m = press(m, { name: 'open', text: '', at }).m; },
    /** The terminal reported focus. */
    focus(inFocus, at = now()) { m = focusArming(m, inFocus, at); },
    /** A key went to the reason editor in front of the window, at `at`: a and d wait for a pause after it. */
    typed(at = now()) { m = away(m, at); },
    /**
     * One key, with what step() made of it. Returns what the cockpit must do: { close } the window, { edit: 'reason', text }
     * (open the reason editor; its keys go to typed(), its review comes back through reason()), { armed } (the code
     * appears in state() once its quiet has passed), { entered } (a digit of the code came), { decided }, { disarmed: why }
     * or { refused: why }.
     */
    key(k, out = null) {
      const at = Number.isFinite(k?.at) ? k.at : now();
      const card = current();
      const command = out?.kind === 'command' ? out.id : null;
      const r = press(m, { ...k, at }, { refuse: refusal(card, at, out?.kind === 'lock'), ...facts(card) });
      m = r.m;
      if (r.did === 'decide') {
        if (!card || card.id !== r.card) { hint = 'card'; return { refused: 'card' }; }
        hint = null;
        send(card, r.decision);
        return { decided: r.decision };
      }
      if (r.did === 'code') { hint = null; return { entered: r.entered }; }
      if (r.did === 'arm') { hint = null; gone = false; redraw(); return { armed: r.decision }; }
      if (r.did === 'disarm') { hint = r.why; return command === 'overlay.close' ? { close: true } : { disarmed: r.why }; }
      if (r.why) { hint = r.why; return { refused: r.why }; }
      if (out?.kind === 'lock') { hint = 'locked'; return {}; }
      if (!card || !command) return {};
      hint = null;
      switch (command) {
        case 'overlay.close': return { close: true };
        case 'approve.next': if (list.length) { index = (index + 1) % list.length; gone = false; } return {};
        case 'approve.prev': if (list.length) { index = (index - 1 + list.length) % list.length; gone = false; } return {};
        case 'approve.reason': reasonFor = card.id; m = away(m); return { edit: 'reason', text: notes.get(card.id) ?? '' };
        case 'scroll.down': scrollTo(card, (offsets.get(card.id) ?? 0) + 1); return {};
        case 'scroll.up': scrollTo(card, (offsets.get(card.id) ?? 0) - 1); return {};
        case 'scroll.pageDown': scrollTo(card, (offsets.get(card.id) ?? 0) + page); return {};
        case 'scroll.pageUp': scrollTo(card, (offsets.get(card.id) ?? 0) - page); return {};
        case 'scroll.top': scrollTo(card, 0); return {};
        case 'scroll.bottom': scrollTo(card, maxOffset); return {};
        default: return {};
      }
    },
    /**
     * The reason for denying came back from its editor (reviewed at `at`): kept with the card it was written for, and deny
     * armed at once — only when that card is the one on screen. Its code appears after the quiet, as for d.
     */
    reason(text, at = now()) {
      const card = current();
      const target = reasonFor;
      reasonFor = null;
      if (target !== null && list.some((c) => c.id === target)) notes.set(target, String(text ?? '').slice(0, 500));
      if (target === null || !card || card.id !== target) { m = away(m, at); hint = 'card'; return { refused: 'card' }; }
      const r = armDeny(m, { at, refuse: refusal(card, at, false), ...facts(card) });
      m = r.m;
      hint = r.why;
      if (r.did !== 'arm') return { refused: r.why };
      redraw();
      return { armed: 'deny' };
    },
    /** The window's rows at this size. Drawing tells the arming machine what is on screen. */
    render({ cols, rows }) {
      const at = now();
      const card = current();
      const fresh = opened || !size || size.cols !== cols || size.rows !== rows;
      size = { cols, rows };
      opened = false;
      if (!card) { m = shown(m, { ...facts(null), pos: null, at, seenWhole: false, fresh }); return [fitRow([['dim', t('arm.empty')]], Math.max(8, Math.floor(cols) || 8))]; }
      const a = armedState(m, at);
      const r = renderApproval(card, { offset: offsets.get(card.id) ?? 0, armed: a?.decision ?? null, code: a?.ready ? a.code : null, entered: a?.entered ?? 0, wait: a?.wait ?? 0, left: a?.left ?? 0,
        why: a ? null : hint, now: at, approveGrants, index, count: list.length, note: notes.get(card.id) ?? '', outcome: outcomes.get(card.id) ?? null, gone }, { cols, rows });
      offsets.set(card.id, r.offset);
      page = Math.max(1, r.body);
      maxOffset = r.maxOffset;
      if (r.range) {
        if (read.get(card.id) !== card.command) { seen.delete(card.id); read.set(card.id, card.command); }
        seen.set(card.id, cover(seen.get(card.id) ?? [], r.range));
      }
      // The whole command arriving in place of its head changes the card: it settles again.
      m = shown(m, { ...facts(card), pos: posOf(card, index), at, seenWhole: seenWholeOf(card), fresh });
      return r.rows;
    },
  };
}
