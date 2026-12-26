// The tower's words for where a session stands, said once for every surface: the refined terminal and the cockpit,
// the status line, `centaur glance` and the page (D46). What a surface says is computed in src/core; how it is said is
// here. Each function returns pieces — [style, text] or plain text — the shape src/cli/term.js paint() draws and a page
// maps to classes. A style is one of the program's (bold, dim, red, …) and never comes from a transcript; the text may,
// so every surface still makes it safe (paint(), htm text) where it draws it.
// Imports only ./i18n.js, in the forms the snapshot bundler knows (D10).
import { t, tOr, getLang } from './i18n.js';
import { graphemesOf } from './graphemes.js';

// A state's colour is the page's (D78): working has none (the page's blue, --air, is 2.38:1 as ANSI blue on Windows
// Terminal's default scheme, and bold blue would make the commonest state the loudest), needs you is the page's amber,
// your turn its green (--land), at rest dim. A piece that carries a state's glyph is drawn in that state's style only,
// and a tag or a warning takes no state's colour (test/unit/colours.test.js holds the table).
export const STATE_STYLE = { working: '', needs_you: 'bold yellow', your_turn: 'bold green', idle: 'dim' };
export const STATE_GLYPH = { working: '●', needs_you: '⚑', your_turn: '◆', idle: '○' };
export const EVIDENCE_STYLE = { verified: 'green', failing: 'red', stale: 'yellow', none: 'yellow', unclear: 'yellow', na: 'dim' };
/**
 * A signal's colour by its level: 0 information, 1 a warning (bold, as the page writes a context near its end: no state's
 * colour), 2 the alarm, 3 the human is needed (needs you's).
 */
const SIGNAL_STYLE = ['dim', 'bold', 'red', 'bold yellow'];
/**
 * The colours a session's tag is drawn in where several sessions share a stream (watch, the cockpit): none a state's or
 * the alarm's. Cyan, which no state has, and bold, how a session's name is drawn elsewhere, so two neighbours differ and
 * both read on every default scheme (magenta, 2.44:1 on Windows Terminal's default, does not).
 */
export const TAG_STYLES = ['cyan', 'bold'];
// An MCP server's input (elicitation, D86) and a lifted limit that waits for Enter in its terminal (quota_enter, D87) wait
// for the human as a question does.
const NEEDS_YOU = new Set(['question', 'plan', 'permission', 'approval', 'waiting', 'maybe_blocked', 'elicitation', 'quota_enter']);
/** The furthest a usage limit may lift for Claude Code still to continue after it by itself (its interactive-mode documents, D87). */
const AUTO_WAIT_MS = 24 * 3_600_000;

/** "38초", "2분 10초", "1시간 4분" — as the interface says it. A string, used inside pieces. */
export function dur(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 1) return t('t.lt1s');
  if (s < 60) return t('t.s', { n: s });
  if (s < 3600) return t('t.ms', { m: Math.floor(s / 60), s: s % 60 });
  return t('t.hm', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}

/** How long ago, roughly: "40초", "26분", "3시간", "2일". A string. */
export function ago(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return t('t.s', { n: s });
  if (s < 3600) return t('t.m', { n: Math.floor(s / 60) });
  if (s < 86400) return t('t.h', { n: Math.floor(s / 3600) });
  return t('t.d', { n: Math.floor(s / 86400) });
}

/** Local wall-clock time of a record: "14:02". A string, five cells wide either way. */
export function hhmm(ts) {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '     ';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * A time ahead as a clock says it: "14:20" on the day of `now`, "12/8 14:20" on another day or with no `now` to place it
 * by (a weekly limit lifts days later). A string; '' for no time.
 */
export function clockAt(ts, now) {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';                       // beyond what a Date holds (±8.64e15 ms): no time, not "NaN"
  const today = typeof now === 'number' && Number.isFinite(now) && new Date(now).toDateString() === d.toDateString();
  return today ? hhmm(ts) : `${d.getMonth() + 1}/${d.getDate()} ${hhmm(ts)}`;
}

/** A countdown to a deadline: "1:48", "0:05"; "0:00" once it has passed. A string. */
export function left(ms) {
  const s = Math.max(0, Math.ceil((typeof ms === 'number' && Number.isFinite(ms) ? ms : 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A person's text on one line: its first non-empty line, then "↵+n" for the n lines after it. A line break is
 * never shown as ⟨U+000A⟩. Only "\n" (or "\r\n") breaks a line: a lone CR, U+2028 and the other controls stay in
 * the text, for the surface to mark (term.js safe(), the page's legible()).
 * @param {unknown} text @param {{max?:number, style?:string}} [opts] max: characters kept of the first line
 * @returns {[string,string][]}
 */
export function oneLine(text, { max = 400, style = '' } = {}) {
  const lines = String(text ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim() !== '');
  if (at === -1) return [[style, '']];
  // Only spaces and tabs are trimmed: String.trim() would also drop a line or paragraph separator, which is marked instead.
  const chars = [...lines[at].replace(/^[ \t]+|[ \t]+$/g, '')];
  const first = chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join('')}…` : chars.join('');
  const more = lines.slice(at + 1).filter((l) => l.trim() !== '').length;
  return more ? [[style, first], ['dim', ` ↵+${more}`]] : [[style, first]];
}

/** "● 작업 중", "⚑ 나를 기다림 (추정)": the state, and whether it was inferred rather than observed (P4). */
export function stateLabel(state, basis) {
  const pieces = [[STATE_STYLE[state] ?? '', `${STATE_GLYPH[state] ?? '·'} ${tOr(`state.${state}`, state)}`]];
  if (basis === 'inferred') pieces.push(['dim', ` ${t('wd.inferred')}`]);
  return pieces;
}

/**
 * The context's level, as src/core/metrics.js contextLevel() gives it (test/unit/coherence.test.js holds the two equal at
 * every percentage): 0 below 80 %, 1 from it, 2 from 92 %. It is the colour of the context's figure wherever a surface
 * shows it, in every state. Whether the context is also a signal, and ranks the session, is the attention rule's: only a
 * session at work or waiting on the human raises one.
 */
export const contextLevelOf = (pct) => (typeof pct !== 'number' || !(pct >= 80) ? 0 : pct >= 92 ? 2 : 1);
const CONTEXT_STYLE = ['dim', 'bold', 'red'];
/** The colour of a context figure: its level's. */
export const contextStyle = (pct) => CONTEXT_STYLE[contextLevelOf(pct)];
/** "컨텍스트 93%", in its level's colour. */
export const contextLabel = (pct) => [[contextStyle(pct), t('sig.context_high', { n: pct })]];

/** "수정 후 미검증 · 이후 수정 2건": the evidence state in the words of src/core/evidence.js, and nothing stronger. */
export function evidenceLabel(state, editsAfter = 0) {
  const pieces = [[EVIDENCE_STYLE[state] ?? '', tOr(`ev.${state}`, String(state ?? ''))]];
  if ((state === 'stale' || state === 'none') && editsAfter > 0) pieces.push(['dim', ` · ${t('ev.editsAfter', { n: editsAfter })}`]);
  return pieces;
}

/** The state in plain words, as stateLabel() says it without its glyph: "작업 중 (추정)". For a title or a screen reader. */
export function stateWords(state, basis) {
  const word = tOr(`state.${state}`, String(state ?? ''));
  return basis === 'inferred' ? `${word} ${t('wd.inferred')}` : word;
}

/** The signals of a session at work that gets nowhere, each with its count: calls that fail, or are refused, in a row. */
export const LOOP_SIGNALS = ['error_loop', 'blocked_loop'];
/** The signals a line tells: the ones that need the human, and the alarms (src/core/feed.js TOLD_SIGNALS says the same). */
const TOLD = new Set([...NEEDS_YOU, ...LOOP_SIGNALS, 'context_high', 'check_failed']);

/**
 * The one signal every line about a session tells, or null: a turn that failed, whose usage limit lifted with no prompt
 * since (`limit_lifted`, told as a failed turn was: D87), or that a usage limit stopped (its reason says so, whatever else
 * is raised: `rate_limited` with the time it lifts, from its signal, else the status's `until`, and `auto` where Claude
 * Code continues by itself after it — the signal's or the status's), else the session's top signal when it is one of
 * TOLD at level 2 or more. A review, an unverified report, a failing check are the evidence's to say (evidenceLabel), and
 * a context below CONTEXT_CRITICAL is the context figure's.
 * @param {{state?:string, reason?:string|null, until?:number|null, auto?:boolean, signal?:{code:string, level:number, n?:number, text?:string, until?:number, auto?:boolean}|null}} s
 *   a glance entry, a live view (src/core/feed.js liveOf), or a row's status with its top attention as `signal`
 */
export function toldSignal({ state, reason, until, auto, signal } = {}) {
  if (state === 'your_turn' && (reason === 'turn_failed' || reason === 'limit_lifted')) return { code: reason, level: 2 };
  if (state === 'your_turn' && reason === 'rate_limited') {
    const own = signal?.code === 'rate_limited';
    const at = own && Number.isFinite(signal.until) ? signal.until : Number.isFinite(until) ? until : null;
    return (own && signal.auto === true) || auto === true ? { code: 'rate_limited', level: 2, until: at, auto: true } : { code: 'rate_limited', level: 2, until: at };
  }
  if (signal && typeof signal === 'object' && signal.level >= 2 && TOLD.has(signal.code)) return signal;
  return null;
}

/**
 * A signal's name with what it carries, as every surface names it (a line, a strip, the briefing): its count ("연속 실패
 * 3회"); for a stop by a usage limit, the time it lifts when that is known ("사용 한도로 멈춤 · 14:20에 풀림"), placed by
 * `now` (clockAt) — and where Claude Code continues by itself then (`auto`, D87), that it does, an estimate: not for a
 * limit more than a day away, which its documents say it does not wait for (as web/js/delivery.js says the same session).
 * A string.
 * @param {{code:string, n?:number|null, until?:number|null, auto?:boolean}} sig @param {number} [now]
 */
export function signalWords(sig, now) {
  const code = sig?.code;
  const at = code === 'rate_limited' ? clockAt(sig.until, now) : '';
  if (at) {
    const lifts = t('sig.rate_limited.until', { at });
    const alone = sig.auto === true && typeof now === 'number' && Number.isFinite(now) && sig.until - now <= AUTO_WAIT_MS;
    return alone ? tOr('sig.rate_limited.auto', lifts, { at }) : lifts;
  }
  return tOr(`sig.${code}`, String(code ?? ''), { n: sig?.n ?? '' });
}

/**
 * "연속 실패 3회", "질문": a signal's name (signalWords). `level` picks the colour: 3 blocked on the human … 0 for
 * information. `until` and `now`: when a stop by a usage limit lifts, and the time to place it by; `auto`: Claude Code
 * continues by itself then.
 */
export function signalLabel(code, n, level, { until = null, now, auto = false } = {}) {
  const style = typeof level === 'number' ? SIGNAL_STYLE[Math.max(0, Math.min(3, level))] : NEEDS_YOU.has(code) ? STATE_STYLE.needs_you : SIGNAL_STYLE[1];
  return [[style, signalWords({ code, n, until, auto }, now)]];
}

/**
 * The told signal's name, or '' when its words count something (연속 실패 {n}회) and the count is not known: a line says
 * the signal with its number or not at all. The context signal's number is the context in use; a stop by a usage limit
 * says when it lifts, placed by `now`.
 */
function toldWords(told, contextPct, now) {
  const n = told.code === 'context_high' ? (Number.isFinite(told.n) ? told.n : contextPct) : told.n;
  if (!Number.isFinite(n) && tOr(`sig.${told.code}`, '').includes('{n}')) return '';
  return signalWords({ ...told, n }, now);
}

/** The told signal's colour: its level's; the context's, its figure's level (contextStyle), as wherever it is shown. */
function toldStyle(told, contextPct) {
  if (told.code === 'context_high') return contextStyle(Number.isFinite(told.n) ? told.n : contextPct);
  return SIGNAL_STYLE[Math.max(0, Math.min(3, told.level))];
}

/**
 * The subagents and the background jobs, as every line counts them: "에이전트 1 실패 1", "작업 1 상태 모름 2" — each
 * with its count, a failure in red, a job whose run is unknown in yellow; nothing for a kind with none. Glance's and the
 * live line's words, said once here.
 * @param {{agents?:{running?:number, failed?:number}|null, jobs?:{running?:number, unknown?:number}|null}} x
 * @returns {[string,string][][]} one group of pieces per kind
 */
function countGroups({ agents, jobs } = {}) {
  const out = [];
  if (agents?.running || agents?.failed) {
    const p = [['dim', t('wd.agents', { n: agents.running ?? 0 })]];
    if (agents.failed) p.push(['red', ` ${t('wd.agentsFailed', { n: agents.failed })}`]);
    out.push(p);
  }
  if (jobs?.running || jobs?.unknown) {
    const p = [['dim', t('wd.jobs', { n: jobs.running ?? 0 })]];
    if (jobs.unknown) p.push(['yellow', ` ${t('wd.jobsUnknown', { n: jobs.unknown })}`]);
    out.push(p);
  }
  return out;
}

/**
 * The live line for one session: "● 작업 중 3분 12초 · ▸ 빌드를 확인합니다 · Bash npm run build 12초 · 수정 후 미검증 · 이후
 * 수정 2건 · 컨텍스트 64% · 에이전트 1 · 작업 1". The signal it tells is toldSignal()'s, in every state, with what it is
 * about after a dash (a loop with its count); the evidence, the context, the subagents (running, failed) and the jobs
 * (running, unknown) are said in glanceLine()'s words, the context once: as the signal when the signal is the context's.
 * The context's figure is in its level's colour wherever it stands (contextLabel).
 * @param {object} live src/core/feed.js liveOf()
 */
export function liveLine(live, now) {
  const pieces = [[STATE_STYLE[live.state] ?? '', `${STATE_GLYPH[live.state] ?? '·'} ${tOr(`state.${live.state}`, live.state)}`]];
  // Working: how long the turn has run. Otherwise: how long it has been so, roughly.
  const took = live.state === 'working' ? (typeof live.turnStart === 'number' ? dur(now - live.turnStart) : '') : (typeof live.since === 'number' ? ago(now - live.since) : '');
  if (took) pieces.push(['dim', ` ${took}`]);
  const told = toldSignal(live);
  const words = told ? toldWords(told, live.context, now) : '';
  if (words) pieces.push(' · ', [NEEDS_YOU.has(told.code) ? 'yellow' : toldStyle(told, live.context), `${words}${told.text ? ` — ${told.text}` : ''}`]);
  if (live.phase && live.state !== 'idle') pieces.push(['dim', ' · '], `▸ ${live.phase}`);
  if (live.tool && live.state === 'working') {
    const running = typeof live.tool.since === 'number' && live.tool.since > 0 ? dur(now - live.tool.since) : '';
    pieces.push(['dim', ' · '], `${live.tool.name} ${live.tool.label ?? ''}`.trim(), ['dim', running ? ` ${running}` : '']);
  }
  if (live.evidence && live.evidence !== 'na') pieces.push(['dim', ' · '], ...evidenceLabel(live.evidence, live.editsAfter));
  if (!(words && told.code === 'context_high') && typeof live.context === 'number' && live.context > 0) pieces.push(['dim', ' · '], ...contextLabel(live.context));
  for (const group of countGroups(live)) pieces.push(['dim', ' · '], ...group);
  return pieces;
}

// ── width ─────────────────────────────────────────────────────────────────────────────────────────
// A surface that knows its terminal passes its own cell counter (src/cli/term.js cells). Without one, every
// character beyond ASCII counts two cells: a line laid out with it can come out short, never too wide.
const roughCells = (text) => { let n = 0; for (const ch of String(text)) n += ch.codePointAt(0) < 0x7f ? 1 : 2; return n; };
const textOf = (piece) => (Array.isArray(piece) ? piece[1] : piece) ?? '';
const widthOf = (pieces, cells) => pieces.reduce((n, p) => n + cells(String(textOf(p))), 0);
/** Where a text may be cut without parting what is drawn as one character (an emoji and its selector or joiner, jamo). */
function ends(text) {
  const out = [];
  let at = 0;
  for (const g of graphemesOf(text)) { at += g.length; out.push(at); }
  return out;
}
/**
 * The text cut to `max` cells with "…", by the given counter (which may count the "…" itself as two). What is kept is
 * measured whole: a counter may draw a character wider for what follows it (an emoji's selector, term.js cells).
 */
function cut(text, max, cells) {
  const s = String(text);
  if (cells(s) <= max) return s;
  if (cells('…') > max) return '';
  const at = ends(s);
  // The longest prefix that fits with its "…": a prefix never takes fewer cells than a shorter one.
  let lo = 0;
  let hi = at.length - 1;
  let keep = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cells(`${s.slice(0, at[mid])}…`) <= max) { keep = at[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return `${s.slice(0, keep)}…`;
}

/** Pieces cut to `max` cells, the last one that does not fit ending in "…": the guarantee under every layout here. */
function clipPieces(pieces, max, cells) {
  const out = [];
  let used = 0;
  for (const p of pieces) {
    const text = String(textOf(p));
    const w = cells(text);
    if (used + w <= max) { out.push(p); used += w; continue; }
    const left = max - used;
    if (left > 0) out.push(Array.isArray(p) ? [p[0], cut(text, left, cells)] : cut(text, left, cells));
    break;
  }
  return out;
}

/**
 * Lays out segments in order, dropping them from the right until the rest fits. A segment marked `keep` is never
 * dropped here (the state, a waiting approval); one marked `shrink` is cut to the room left before it is dropped.
 * What is kept may still be too wide: the caller decides how that shortens.
 * @param {{pieces:any[], keep?:boolean, shrink?:boolean}[]} segments
 */
function layout(segments, width, cells, sep = [['dim', ' · ']]) {
  const join = (list) => list.flatMap((s, i) => (i ? [...(s.glue ?? sep), ...s.pieces] : s.pieces));
  let list = segments.filter((s) => s && s.pieces.length);
  while (widthOf(join(list), cells) > width) {
    const at = list.findLastIndex((s) => !s.keep);
    if (at === -1) break;
    const s = list[at];
    if (s.shrink) {
      const rest = widthOf(join(list.filter((x) => x !== s)), cells) + widthOf(s.glue ?? sep, cells);
      const room = width - rest;
      const text = s.pieces.map(textOf).join('');
      if (room >= 8) { list = list.map((x) => (x === s ? { ...x, shrink: false, pieces: [[Array.isArray(s.pieces[0]) ? s.pieces[0][0] : '', cut(text, room, cells)]] } : x)); continue; }
    }
    list = list.filter((x) => x !== s);
  }
  return join(list);
}

/** Before the pieces after the state go, a label is cut to this share of the line, but not below LABEL_FLOOR cells. */
const LABEL_SHARE = 3;
const LABEL_FLOOR = 8;
/** A label or a rule is not cut below this many cells (with its "…"): shorter, it says nothing; it goes instead. */
const CUT_MIN = 3;

/**
 * What a glance entry's waiting request is called (D91, K9): a question, a plan or Claude Code's own permission check waiting
 * at the tower's band by its kind (the glance's `kind`, a known word), the gate's as the tower's approval. An explicit map.
 */
const WAITING_WORD = { question: 'wd.answer.question', plan: 'wd.answer.plan', permission: 'wd.answer.permission' };
export const waitingWord = (a) => t(a && Object.hasOwn(WAITING_WORD, a.kind ?? '') ? WAITING_WORD[a.kind] : 'wd.approval');

/**
 * One session in one line, for the status line and `centaur glance`: "● shop-api · 작업 중 7분 · ▸ 원장 반올림 규칙을 맞춥니다 ·
 * Edit 4초 · 실패 중 · 컨텍스트 41% · 에이전트 1". A tower approval waiting for this session takes the intention's place.
 * Never wider than `width`, by the given counter. Narrow, in this order: the label is cut to a third of the line (not
 * below LABEL_FLOOR cells); then pieces go from the right (the intention is cut before it goes), and the label takes
 * back any room they leave. When the state and the approval alone are too wide, each of their parts is kept if it fits
 * beside every part ranked above it, highest first: the approval's countdown, its rule (cut before it goes), the
 * state's words with their "(추정)" (never one without the other), the approval's words, the state's age. The label
 * comes last, down to nothing: it takes the room the rest leaves, up to its whole. With neither its words nor the label
 * left, a waiting approval's ⚑ stands for a session that needs the human.
 * @param {object} entry a GlanceEntry (src/core/fleet.js glanceOf)
 * @param {number} now
 * @param {{width?:number, cells?:(text:string)=>number}} [opts]
 */
export function glanceLine(entry, now, { width = 80, cells = roughCells } = {}) {
  const e = entry ?? {};
  const room = Math.max(1, width);
  const style = STATE_STYLE[e.state] ?? '';
  const glyph = STATE_GLYPH[e.state] ?? '·';
  const word = tOr(`state.${e.state}`, String(e.state ?? ''));
  const since = e.state === 'working' ? null : e.since;
  const age = typeof since === 'number' ? ago(now - since) : '';
  const approval = (e.approvals ?? [])[0];
  const clock = !approval ? '' : typeof approval.deadline === 'number' ? left(approval.deadline - now) : typeof approval.since === 'number' ? ago(now - approval.since) : '';
  const whole = String(e.label ?? '');
  /** What is still shown of the parts that are never dropped whole while there is room. */
  const kept = { label: whole, age: !!age, word: true, head: true, rule: approval ? String(approval.rule ?? '') : '' };
  /** The label's piece in the line last laid out, to give it back the room left over. */
  let labelPiece = null;

  const stateSegment = () => {
    labelPiece = kept.label ? ['bold', kept.label] : null;
    if (!kept.word) {
      if (labelPiece) return { keep: true, pieces: [[style, `${glyph} `], labelPiece] };
      // With its words and the label gone, a waiting approval's ⚑ says the state (needs you) by itself.
      if (approval && e.state === 'needs_you') return null;
      return { keep: true, pieces: [[style, glyph]] };
    }
    const pieces = labelPiece ? [[style, `${glyph} `], labelPiece, ['dim', ' · '], [style, word]] : [[style, `${glyph} `], [style, word]];
    if (e.basis === 'inferred') pieces.push(['dim', ` ${t('wd.inferred')}`]);
    if (kept.age) pieces.push(['dim', ` ${age}`]);
    return { keep: true, pieces };
  };
  const approvalSegment = () => {
    if (!approval) return null;
    const pieces = [['bold yellow', kept.head ? `⚑ ${waitingWord(approval)}` : '⚑']];
    if (kept.rule) pieces.push(['yellow', `${kept.head ? ' · ' : ' '}${kept.rule}`]);
    if (clock) pieces.push(['dim', `${kept.head || kept.rule ? ' · ' : ' '}${clock}`]);
    return { keep: true, pieces };
  };
  const optional = [];
  // The signal every line tells (toldSignal), unless a waiting approval takes its place; else a context warning (the
  // context signal at either level), which is the context figure said first. The context is said once: here, or further
  // on; either way in its level's colour (contextLabel).
  const first = approval ? null : toldSignal(e) ?? (e.signal?.code === 'context_high' && e.signal.level >= 1 ? e.signal : null);
  const firstText = first ? toldWords(first, e.context?.pct, now) : '';
  if (firstText) optional.push({ pieces: [[toldStyle(first, e.context?.pct), firstText]] });
  if (!approval && e.intent && e.state !== 'idle') optional.push({ shrink: true, pieces: [['', `▸ ${e.intent}`]] });
  if (e.tool && e.state === 'working') optional.push({ pieces: [['', e.tool.name ?? ''], ['dim', typeof e.tool.since === 'number' ? ` ${dur(now - e.tool.since)}` : '']] });
  if (e.evidence && e.evidence !== 'na') optional.push({ pieces: evidenceLabel(e.evidence, e.editsAfter) });
  if (!(firstText && first.code === 'context_high') && typeof e.context?.pct === 'number' && e.context.pct > 0) optional.push({ pieces: contextLabel(e.context.pct) });
  for (const pieces of countGroups(e)) optional.push({ pieces });
  if (e.queued) optional.push({ pieces: [['cyan', t('wd.queued', { n: e.queued })]] });
  if (e.memos) optional.push({ pieces: [['dim', t('wd.memos', { n: e.memos })]] });
  if (typeof e.cost?.usd === 'number' && e.cost.usd > 0) optional.push({ pieces: [['dim', t(e.cost.live ? 'wd.costLive' : 'wd.cost', { usd: e.cost.usd.toFixed(2) })]] });

  const keptSegments = () => [stateSegment(), approvalSegment()].filter(Boolean);
  const fits = (pieces) => widthOf(pieces, cells) <= room;
  let line = layout([...keptSegments(), ...optional], Infinity, cells);
  if (fits(line)) return line;
  // The label, to its share of the line, before anything the line says about the session goes.
  const share = Math.max(LABEL_FLOOR, Math.floor(room / LABEL_SHARE));
  if (cells(whole) > share) kept.label = cut(whole, share, cells);
  line = layout([...keptSegments(), ...optional], room, cells);
  if (fits(line)) {
    // What the pieces that went leave over is the label's again.
    const spare = room - widthOf(line, cells);
    if (spare <= 0 || !labelPiece || kept.label === whole) return line;
    const piece = labelPiece;
    const grown = cut(whole, cells(kept.label) + spare, cells);
    return line.map((p) => (p === piece ? ['bold', grown] : p));
  }
  // Only the state and the approval are left. Each part is kept when it fits beside every part ranked above it: the
  // approval's countdown, then its rule (cut before it goes), the state's words with their "(추정)", the approval's words,
  // the state's age. The label comes last: it takes the room the rest leaves, up to its whole, or goes.
  const relayout = () => { line = layout(keptSegments(), room, cells); return fits(line); };
  Object.assign(kept, { label: '', age: false, word: false, head: false });
  if (!relayout()) {
    const to = cells(kept.rule) - (widthOf(line, cells) - room);
    kept.rule = to >= CUT_MIN ? cut(kept.rule, to, cells) : '';
    return relayout() ? line : clipPieces(line, room, cells);
  }
  const keep = (part) => { kept[part] = true; if (!relayout()) { kept[part] = false; relayout(); } };
  keep('word');
  if (approval) keep('head');
  if (kept.word && age) keep('age');
  if (whole) {
    kept.label = whole;
    if (!relayout()) {
      const to = cells(whole) - (widthOf(line, cells) - room);
      kept.label = to >= CUT_MIN ? cut(whole, to, cells) : '';
      relayout();
    }
  }
  return fits(line) ? line : clipPieces(line, room, cells);
}

/**
 * A fleet entry's short tag in the fleet line: how long it has waited for the human; for a finished turn the alarm every
 * line tells of it (toldSignal: "오류로 턴이 끝남", "검사 실패 · 변경 없음"), else failing checks in the evidence's word,
 * else "보고" while its report is unread ("중단됨" where the human cut the turn, "보고 없이 끝났습니다" where it left no
 * text); a warning ⚠ on a working one. A working session's `since` is only its last record, so it gets no age.
 */
function fleetTag(e, now) {
  if (e.state === 'your_turn') {
    const told = toldSignal(e);
    const words = told && !NEEDS_YOU.has(told.code) ? toldWords(told, e.context?.pct, now) : '';
    if (words) return [[toldStyle(told, e.context?.pct), ` ${words}`]];
    if (e.evidence === 'failing') return [['', ' '], ...evidenceLabel('failing')];
    return e.unread ? [[STATE_STYLE.your_turn, ` ${t(e.reason === 'interrupted' ? 'turn.state.interrupted' : e.noReport === true ? 'w.noReport' : 'wd.report')}`]] : [];
  }
  if (e.signal && e.signal.level >= 2 && !NEEDS_YOU.has(e.signal.code)) return [['red', ` ⚠${LOOP_SIGNALS.includes(e.signal.code) && e.signal.n ? e.signal.n : ''}`]];
  if (e.state === 'needs_you' && typeof e.since === 'number') return [['dim', ` ${ago(now - e.since)}`]];
  return [];
}

/**
 * Which counts a narrow fleet line keeps longest: the sessions that wait for the human and the approvals, then the questions
 * and plans at the band (K9), then work.
 */
const COUNT_RANK = { needs_you: 6, approvals: 5, asks: 4.5, working: 4, your_turn: 3, queued: 2, idle: 1 };
/** The kinds of a waiting request a fleet line counts apart from the approvals: a question and a plan (K9). */
const ASK_KINDS = new Set(['question', 'plan']);

/**
 * The fleet's counts in one line: "⚑ 1 · ● 3 · ◆ 1 · ○ 2 · 승인 1 · 대기열 2". Narrow, it shortens instead of vanishing:
 * first without separators ("⚑1 ●3 ◆1 ○2 승인 1 대기열 2"), then the least pressing counts go — idle, queued, your turn,
 * working — until the ones that wait for the human are left; and they are cut, never dropped.
 */
function countsLine(counts, room, cells) {
  const items = [];
  for (const s of ['needs_you', 'working', 'your_turn', 'idle']) {
    if (counts[s]) items.push({ rank: COUNT_RANK[s], full: [STATE_STYLE[s], `${STATE_GLYPH[s]} ${counts[s]}`], short: [STATE_STYLE[s], `${STATE_GLYPH[s]}${counts[s]}`] });
  }
  // The questions and plans at the band, answered on the tower's page, are the part of `approvals` counted apart (src/core/fleet.js
  // waitsOf, K9, N2): the approvals said are the rest.
  const asks = Number.isInteger(counts.asks) && counts.asks > 0 ? counts.asks : 0;
  const approvals = Math.max(0, (counts.approvals ?? 0) - asks);
  if (approvals) { const p = ['bold yellow', t('fleet.approvals', { n: approvals })]; items.push({ rank: COUNT_RANK.approvals, full: p, short: p }); }
  if (asks) { const p = ['bold yellow', t('fleet.asks', { n: asks })]; items.push({ rank: COUNT_RANK.asks, full: p, short: p }); }
  if (counts.queued) { const p = ['cyan', t('fleet.queued', { n: counts.queued })]; items.push({ rank: COUNT_RANK.queued, full: p, short: p }); }
  const join = (list, key, sep) => list.flatMap((it, i) => (i ? [sep, it[key]] : [it[key]]));
  const full = join(items, 'full', ['dim', ' · ']);
  if (widthOf(full, cells) <= room) return full;
  let list = items;
  let line = join(list, 'short', ' ');
  while (list.length > 1 && widthOf(line, cells) > room) {
    const least = list.reduce((a, b) => (b.rank < a.rank ? b : a));
    list = list.filter((it) => it !== least);
    line = join(list, 'short', ' ');
  }
  return widthOf(line, cells) <= room ? line : clipPieces(line, room, cells);
}

/**
 * The fleet in one line. Given fleetOf()'s result, one badge per session — "⚑2 mobile-app 1분 │ ●1 shop-api 7분 │
 * ◆3 web-console 보고 │ ○5 docs" — narrowing names, then folding idle sessions into a count, then the last sessions
 * into "외 n", and when even that is too wide, the counts. Given counts only: "⚑ 1 · ● 3 · ◆ 1 · ○ 2 · 승인 1 · 대기열 2",
 * shortened to fit (countsLine). Never wider than `width`, and never empty while there is a session to count.
 * @param {{entries?:object[], counts?:object}|object} fleet fleetOf()'s result, a result with `counts` and no entries
 *   (chimeOf()'s), or the counts themselves
 * @param {{now?:number, width?:number, cells?:(text:string)=>number}} [opts]
 */
export function fleetLine(fleet, opts = {}) {
  return fleetPlan(fleet, opts).pieces;
}

/**
 * fleetLine's line, and the sessions it draws by their badge and name (`drawn`, in its order): the others are in "외 n"
 * or "○ n", or only counted. A row beside it that gives up its own words for the fleet (the status line's account band)
 * and a line that leads with a badge alone (the cockpit below 100 columns) read who is named here.
 * `name`: the cells each name it draws is cut to (0 when it draws none).
 * `keepActive`: only a line that draws every session not at rest by its badge, with the widest names that fit — 14 cells,
 * the resting ones by name when they fit too, else folded into "○ n"; then 10 cells the same way; then 8 and 6 cells,
 * folded — or null when none fits: for a row that gives up its own words only for the names of the sessions at work.
 * `foldIdle`: the resting sessions are always folded into "○ n", so no room goes to their names.
 * @returns {{pieces:any[], drawn:object[], name:number}|null} pieces and `drawn` of the caller's own: changing them changes
 *   no later plan
 */
export function fleetPlan(fleet, opts = {}) {
  if (!Array.isArray(fleet?.entries)) return planFleet(fleet, opts);
  const { now = 0, width = 80, cells = roughCells, keepActive = false, foldIdle = false } = opts;
  const entries = fleet.entries;
  const facts = entries.map((e) => badgeFacts(e, now));
  const key = planKey(fleet, facts, [width, keepActive, foldIdle]);
  if (key === null) return planFleet(fleet, opts, facts);
  if (lastPlan?.cells !== cells || lastPlan.key !== key) {
    const plan = planFleet(fleet, opts, facts);
    const at = new Map(entries.map((e, i) => [e, i]));
    lastPlan = { cells, key, plan: plan && { pieces: copyPieces(plan.pieces), drawn: plan.drawn.map((e) => at.get(e)), name: plan.name } };
  }
  const kept = lastPlan.plan;
  return kept && { pieces: copyPieces(kept.pieces), drawn: kept.drawn.map((i) => entries[i]), name: kept.name };
}

// The cockpit asks for the same plan two or three times a second and on every key (row B, the names it draws, a
// redraw): the last plan is given again for as long as everything it is drawn from is the same, for the same counter
// (`cells`). Its key is what the line draws — each badge's facts as drawn, the state and unread turn that decide what
// folds and what hides, the approvals and queue the counts draw, the fleet's counts, the language, the width — so a
// change in anything drawn makes a new plan.
let lastPlan = null;
const copyPieces = (pieces) => pieces.map((p) => (Array.isArray(p) ? p.slice() : p));
// A number JSON cannot say (Infinity, NaN) or a bigint is said as text: two of them never read as one, nor as null.
const keyValue = (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? `#${v}` : typeof v === 'bigint' ? `#${v}n` : v);
const COUNT_KEYS = ['needs_you', 'working', 'your_turn', 'idle', 'approvals', 'asks', 'queued'];
/** The key of a plan, or null when what it is drawn from cannot be told apart as text (then no plan is kept). */
function planKey(fleet, facts, rest) {
  const counts = fleet.counts;
  try {
    return JSON.stringify([getLang(), rest, counts === null || counts === undefined ? null : COUNT_KEYS.map((k) => counts[k]), fleet.entries.map((e, i) => {
      const list = Array.isArray(e.approvals) ? e.approvals : [];
      return [e.state, e.state === 'your_turn' && e.unread === true, facts[i], list.length, list.filter((a) => ASK_KINDS.has(a?.kind)).length,
        typeof e.queued === 'number' && e.queued > 0 ? e.queued : 0];
    })], keyValue);
  } catch { return null; }
}

/**
 * What a session's badge draws, whatever room it gets: its glyph and number, its name before it is cut, and what follows
 * the name. A state the tower inferred says so, as every line about the session does: "●1 shop-api (추정)".
 */
function badgeFacts(e, now) {
  return { head: [STATE_STYLE[e.state] ?? '', `${STATE_GLYPH[e.state] ?? '·'}${e.badge ?? ''} `], label: String(e.label ?? ''),
    tail: [...(e.basis === 'inferred' ? [['dim', ` ${t('wd.inferred')}`]] : []), ...fleetTag(e, now)] };
}

/** fleetPlan's layout, without the memo. `given`: the entries' badgeFacts, when the caller has them. */
function planFleet(fleet, { now = 0, width = 80, cells = roughCells, keepActive = false, foldIdle = false } = {}, given = null) {
  const room = Math.max(1, width);
  if (!Array.isArray(fleet?.entries)) return { pieces: countsLine(fleet?.counts && typeof fleet.counts === 'object' ? fleet.counts : fleet ?? {}, room, cells), drawn: [], name: 0 };
  const bar = [['dim', ' │ ']];
  const barWidth = widthOf(bar, cells);
  const all = fleet.entries;
  // The search below lays the same badges out many times: each is cut and measured once for each name width it is tried at.
  const badges = new Map(all.map((e, i) => [e, { facts: given?.[i] ?? badgeFacts(e, now), byName: new Map() }]));
  const badge = (e, name) => {
    const b = badges.get(e);
    let made = b.byName.get(name);
    if (!made) {
      const pieces = [b.facts.head, ['', cut(b.facts.label, name, cells)], ...b.facts.tail];
      made = { pieces, w: widthOf(pieces, cells) };
      b.byName.set(name, made);
    }
    return made;
  };
  const active = all.filter((e) => e.state !== 'idle');
  const idle = all.length - active.length;
  // The sessions that may go into "외 n", the least urgent first: those at work or at rest with nothing to read, then the
  // unread turns (◆: a report, or a turn that was cut), which wait for the human's reading. One that waits for the human (needs_you) is never
  // hidden: the counts come before that.
  const report = (e) => e.state === 'your_turn' && e.unread === true;
  const rest = active.filter((e) => e.state !== 'needs_you' && !report(e));
  const hideable = [...active.filter(report), ...rest];
  /**
   * Every session by name, or the idle ones as one "○ n"; the last `hidden` hideable ones as "외 n" — when it fits in the
   * room: its width is the sum of its parts' (each badge measured once), and its pieces are put together only then.
   */
  const fitting = (name, fold, hidden = 0) => {
    const gone = new Set(hideable.slice(hideable.length - hidden));
    const drawn = fold ? active.filter((e) => !gone.has(e)) : all;
    const parts = drawn.map((e) => badge(e, name));
    if (hidden) { const pieces = [['dim', t('fleet.more', { n: hidden })]]; parts.push({ pieces, w: widthOf(pieces, cells) }); }
    if (fold && idle) { const pieces = [[STATE_STYLE.idle, `${STATE_GLYPH.idle} ${idle}`]]; parts.push({ pieces, w: widthOf(pieces, cells) }); }
    const w = parts.reduce((n, p) => n + p.w, 0) + Math.max(0, parts.length - 1) * barWidth;
    if (!(w <= room)) return null;
    return { pieces: parts.flatMap((p, i) => (i ? [...bar, ...p.pieces] : p.pieces)), drawn, name };
  };
  // Names at 14 cells, then 10; then the idle sessions folded into a count; then the least urgent sessions into "외 n",
  // one at a time; only then names of 8 and of 6 cells, each again from every session to as many hidden as may be.
  // An unread turn goes into "외 n" only once no name, however short, leaves room for it. With `foldIdle` the resting
  // sessions are folded from the first. `keepActive` folds them before the names of the sessions at work narrow.
  const tries = foldIdle ? [[14, true, 0]] : keepActive ? [[14, false, 0], [14, true, 0], [10, false, 0]] : [[14, false, 0], [10, false, 0]];
  if (keepActive) {
    for (const name of [10, 8, 6]) tries.push([name, true, 0]);
    for (const [name, fold] of tries) {
      const plan = fitting(name, fold);
      if (plan) return plan;
    }
    return null;
  }
  for (const name of [10, 8, 6]) for (let hidden = 0; hidden <= rest.length; hidden += 1) tries.push([name, true, hidden]);
  for (let hidden = rest.length + 1; hidden <= hideable.length; hidden += 1) for (const name of [10, 8, 6]) tries.push([name, true, hidden]);
  for (const [name, fold, hidden] of tries) {
    const plan = fitting(name, fold, hidden);
    if (plan) return plan;
  }
  // Not even one badge fits: the counts, which shorten instead of vanishing.
  const counts = { needs_you: 0, working: 0, your_turn: 0, idle: 0, approvals: 0, queued: 0, asks: 0 };
  for (const e of all) {
    if (Object.hasOwn(counts, e.state)) counts[e.state] += 1;
    // A question or a plan at the band (its glance kind) is the part of the approvals counted apart, as fleetOf counts it (K9, N2).
    const list = Array.isArray(e.approvals) ? e.approvals : [];
    counts.approvals += list.length;
    counts.asks += list.filter((a) => ASK_KINDS.has(a?.kind)).length;
    counts.queued += typeof e.queued === 'number' && e.queued > 0 ? e.queued : 0;
  }
  return { pieces: countsLine(fleet.counts ?? counts, room, cells), drawn: [], name: 0 };
}

/**
 * What a push or a pull request in the decision ledger came to, in words (src/core/flow.js decisionsOf): where a push
 * command sends to, whether it forces, how many times it ran in that turn; whether a pull request's opening or merge was
 * asked for, or Claude Code linked it (`linked`: it is open), and its number, with its repository before it where the
 * ledger holds more than one (`showRepo`); and of either, last, that the call that held its command was cut off (`cut`).
 * One place for the page's ledger and the cockpit's `d` window (D46). Any other kind is not this function's: ''.
 */
export function outboundWords(x) {
  const cut = x?.cut === true ? t('flow.came.cut') : '';
  if (x?.kind === 'push') {
    return [x.remote ? t('flow.push.to', { remote: x.remote }) : '', x.force ? t('flow.push.force') : '', Number.isSafeInteger(x.n) && x.n > 1 ? t('flow.push.times', { n: x.n }) : '', cut]
      .filter(Boolean).join(' · ');
  }
  if (x?.kind === 'pr') {
    const which = `${x.showRepo && x.repo ? x.repo : ''}${Number.isSafeInteger(x.number) ? `#${x.number}` : ''}`;
    const said = x.outcome === 'opened' && x.linked !== true ? t('flow.pr.create') : tOr(`flow.pr.${x.outcome}`, '');
    return [[said, which].filter(Boolean).join(' '), cut].filter(Boolean).join(' · ');
  }
  return '';
}

// ── what the surfaces say beside the state (wave B, D46) ───────────────────────────────────────────
// Each function below returns pieces in the order a narrow line should keep them, its groups parted by the one separator
// piece ['dim', ' · '], so a surface that has no room drops groups from the right and never re-words one; or null when it
// has nothing to say. Counts read "<what> {n}"; an estimate carries its mark inside its words (strings/info.js).
/** The separator piece, a new one each time: a surface may keep pieces it was given by their identity. */
const sep = () => ['dim', ' · '];
/** A count worth saying: a finite number above zero. */
const counted = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const joined = (groups) => groups.filter((g) => g.length).flatMap((g, i) => (i ? [sep(), ...g] : g));
/**
 * The groups of the words below: what lies between their separator pieces, in order. A terminal row (src/cli/groups.js)
 * or a line of the page that has no room keeps whole groups from the left and drops the rest.
 * @param {any[]|null} pieces @returns {any[][]}
 */
export function groupsOf(pieces) {
  const out = [[]];
  for (const p of Array.isArray(pieces) ? pieces : []) { if (Array.isArray(p) && p[0] === 'dim' && p[1] === ' · ') out.push([]); else out.at(-1).push(p); }
  return out.filter((g) => g.length);
}

/**
 * The glyph of a turn nobody typed, by what woke it (src/core/normalize.js wakeKind, ARCHITECTURE 가벼운 상세): the same on
 * the page's flow list and every terminal. Each is one terminal cell and drawn as text, not as a coloured emoji.
 */
export const WAKE_GLYPH = Object.freeze({ ci_review: '✓', monitor: '◎', restart: '↻', task_done: '⚙', peer: '✉', schedule: '◷', other: '⟲' });
/**
 * A turn the tower woke: its wake waiter handed the resting session the human's directives (D93; src/core/normalize.js
 * knows the wake's record by its words, isWakeText). Kept beside WAKE_GLYPH, whose kinds are those a transcript's own wake records name
 * and which the reading guide lists: a turn of this kind comes only once waking is on (D94), so with it off no surface
 * draws or lists anything more.
 */
const TOWER_WAKE = Object.freeze({ tower: '⇢' });
/** A wake kind's glyph; the generic one (other's) for a kind these words do not know. */
export const wakeGlyph = (kind) => (typeof kind !== 'string' ? WAKE_GLYPH.other : Object.hasOwn(WAKE_GLYPH, kind) ? WAKE_GLYPH[kind] : Object.hasOwn(TOWER_WAKE, kind) ? TOWER_WAKE[kind] : WAKE_GLYPH.other);

/**
 * What the tower puts in a wake turn's `prompt` for a reader with no words of its own (src/core/story.js WAKE_LABELS), and
 * what it says beyond the kind, as the turn's `status` does: for a background task's, how the task ended; for a peer's
 * message, that it is a subagent's result handed back. The interface has its own words, so these are never shown; for a
 * turn that carries no `status`, they are also the only place that says so.
 */
const WAKE_PROMPTS = Object.freeze({
  'background task finished': 'completed', 'background task failed': 'failed', 'background task update': 'update', 'message from another agent': null, 'a subagent handed back its report': 'handback',
  'scheduled check-in': null, notification: null, 'PR or CI event': null, 'monitor event': null, 'container restarted': null, 'woken by the tower': null,
});
/** Whether a turn's prompt is the tower's stand-in for a turn nobody typed (WAKE_PROMPTS): a surface shows its own words instead. */
export const isWakePrompt = (prompt) => typeof prompt === 'string' && Object.hasOwn(WAKE_PROMPTS, prompt);

/**
 * What started a turn nobody typed, in the interface's words, the same on the page's story and flow list, the stream of
 * watch and the cockpit (a turn told in full, and a small one folded into a line) and the cockpit's `h` window (D46): by
 * what woke it (WAKE_GLYPH's kinds; any other is other's), a background task's by how it ended, and a peer's message by
 * whether it is a subagent's result handed back — its `status` (a turn, an index row, a beat), else the stand-in prompt the
 * tower wrote for it (WAKE_PROMPTS), else a task that finished and a message like any other. Null for a turn somebody typed
 * (no `wake`).
 * @param {{wake?:string|null, status?:string|null, prompt?:string|null}} turn
 * @returns {string|null}
 */
export function wakeLabel(turn) {
  if (typeof turn?.wake !== 'string' || !turn.wake) return null;
  // A turn the tower woke (TOWER_WAKE): its own words, never a notification's (turn.wake.other).
  if (turn.wake === 'tower') return t('turn.wake.tower');
  const wake = Object.hasOwn(WAKE_GLYPH, turn.wake) ? turn.wake : 'other';
  if (wake !== 'task_done' && wake !== 'peer') return t(`turn.wake.${wake}`);
  const status = (typeof turn.status === 'string' && turn.status) || (isWakePrompt(turn.prompt) && WAKE_PROMPTS[turn.prompt]) || 'completed';
  if (wake === 'peer') return status === 'handback' ? t('turn.wake.peer.handback') : t('turn.wake.peer');
  return status === 'completed' ? t('turn.wake.task_done') : status === 'failed' ? t('turn.wake.task_done.failed') : t('turn.wake.task_done.update');
}

/**
 * What stands for the words of a turn that has none to show and does not say what woke it: the human's own prompt held no
 * text (an image alone); with no prompt of theirs, the work goes on from an earlier conversation.
 * @param {{human?:boolean}} turn
 */
export const wordlessLabel = (turn) => t(turn?.human === true ? 'turn.noText' : 'turn.continued');
/** A ledger entry's own words (src/core/flow.js decisionsOf); a prompt that held none says so. '' for any other without words. */
export const entryText = (x) => x?.text || (x?.kind === 'prompt' ? wordlessLabel({ human: true }) : '');

/**
 * What happened since the human last looked (src/core/flow.js sinceOf, one row's; or fleetSince, the fleet's, which says in
 * how many sessions first), in counts and in this order: the checks as they stood and stand when the two differ (the state
 * now in the evidence's colour), a stop by a usage limit, the workflow runs that ended (the failed, the lost and the
 * stopped among them), pushes, pull requests, the files changed ("이상" where a shell command changed files too; with no
 * file named, nothing of files), the automatic turns by what woke them (WAKE_GLYPH and a count each; a kind these words
 * do not know counts as other), compactions. The human's turns are never said: from the one baseline they are always none
 * (D65). A missing or malformed count is none. Null when nothing happened — not words that say nothing did.
 * @param {object|null} since
 * @returns {[string,string][]|null}
 */
export function sinceWords(since) {
  if (!since || typeof since !== 'object') return null;
  const groups = [];
  if (counted(since.sessions)) groups.push([['', t('since.sessions', { n: since.sessions })]]);
  const { before, now } = since.checks ?? {};
  if (typeof before === 'string' && typeof now === 'string' && before !== now) {
    groups.push([['dim', tOr(`ev.${before}`, before)], ['dim', ' → '], [EVIDENCE_STYLE[now] ?? '', tOr(`ev.${now}`, now)]]);
  }
  if (counted(since.rateLimited)) groups.push([['yellow', t('since.rateLimited', { n: since.rateLimited })]]);
  const runs = since.runsEnded ?? {};
  const ended = ['completed', 'failed', 'lost', 'killed'].reduce((n, k) => n + counted(runs[k]), 0);
  if (ended) {
    const how = [['failed', 'red'], ['lost', 'yellow'], ['killed', 'dim']].filter(([k]) => counted(runs[k]))
      .flatMap(([k, style], i) => [...(i ? [['dim', ', ']] : []), [style, t(`since.runs.${k}`, { n: runs[k] })]]);
    groups.push([['', t('since.runs', { n: ended })], ...(how.length ? [['dim', ' ('], ...how, ['dim', ')']] : [])]);
  }
  if (counted(since.outbound?.push)) groups.push([['', t('since.push', { n: since.outbound.push })]]);
  if (counted(since.outbound?.pr)) groups.push([['', t('since.pr', { n: since.outbound.pr })]]);
  if (counted(since.filesChanged)) groups.push([['', since.filesAtLeast === true ? t('since.files.min', { n: since.filesChanged }) : t('since.files', { n: since.filesChanged })]]);
  const auto = since.turns?.auto && typeof since.turns.auto === 'object' ? since.turns.auto : {};
  // The tower's own wakes (TOWER_WAKE) are counted under their glyph, after the transcript's kinds.
  const byKind = new Map([...Object.keys(WAKE_GLYPH), ...Object.keys(TOWER_WAKE)].map((k) => [k, 0]));
  for (const [k, n] of Object.entries(auto)) {
    const kind = Object.hasOwn(WAKE_GLYPH, k) || Object.hasOwn(TOWER_WAKE, k) ? k : 'other';
    byKind.set(kind, byKind.get(kind) + counted(n));
  }
  const woke = [...byKind].filter(([, n]) => n);
  if (woke.length) {
    const total = woke.reduce((sum, [, n]) => sum + n, 0);
    groups.push([['', t('since.auto', { n: total })], ['dim', ` (${woke.map(([k, n]) => `${wakeGlyph(k)}${n}`).join(' ')})`]]);
  }
  if (counted(since.compactions)) groups.push([['', t('since.compactions', { n: since.compactions })]]);
  return groups.length ? joined(groups) : null;
}

/** The colour of a limit's use, as the status line gives it: red from 90 %, yellow from 75 %, else dim. */
export const rateStyle = (pct) => (typeof pct !== 'number' || !(pct >= 75) ? 'dim' : pct >= 90 ? 'red' : 'yellow');

/** Whether a time is still ahead of `now` (any time is, of no `now`). */
const aheadOf = (ts, now) => typeof ts === 'number' && Number.isFinite(ts) && !(typeof now === 'number' && ts <= now);
/** The account's stop by a usage limit whose time to lift is still ahead of `now`; else null. */
const stopAhead = (account, now) => (account?.stopped && aheadOf(account.stopped.resetsAt, now) ? account.stopped : null);

/** How far apart two times to lift may be and still be one limit's: each reader of it rounds the time in its own way. */
export const SAME_LIFT_MS = 60_000;

/**
 * The account's band (src/core/fleet.js accountBand, D44, D64): first a stop by a usage limit whose time to lift is still
 * ahead of `now` — in the words of the signal (signalWords) for the session that met it and for the account's own band (no
 * `sessionId`), with its mark (추정) for any other session, which shares the account's limits but did not say so itself —
 * and the limit it met; then each limit the status line reported with when it resets, placed by `now` (clockAt). A window
 * or a stop whose time has passed is not said (D64). With no limit reported, that their use is not known — unless told
 * not to (`unknown: false`, the page's head, D100): a band that then knows neither a stop nor a limit is no words at all.
 * Where there are several accounts (`several`), the window of the limit that stopped it, lifting at the same time
 * (SAME_LIFT_MS), is not said again after the stop; it still counts as known.
 * @param {{stopped?:{type?:string|null, resetsAt?:number, sessionId?:string}|null, intake?:object|null}|null} account
 * @param {number} now @param {{sessionId?:string|null, head?:boolean, unknown?:boolean, several?:boolean}} [o] sessionId: the session the
 *   band is shown for · head: the band starts a line, so its first group is said as a line's head (acct.unknown.head: with
 *   a capital in English) · unknown: false leaves a band that knows nothing empty (a stop known still says the rest as before)
 * @returns {[string,string][]}
 */
export function accountWords(account, now, { sessionId = null, head = false, unknown = true, several = false } = {}) {
  const groups = [];
  const stop = stopAhead(account, now);
  if (stop) {
    const met = sessionId === null || sessionId === undefined || sessionId === stop.sessionId;
    groups.push(met ? [[SIGNAL_STYLE[2], signalWords({ code: 'rate_limited', until: stop.resetsAt }, now)]] : [['yellow', t('acct.stop.est', { at: clockAt(stop.resetsAt, now) })]]);
    const limit = typeof stop.type === 'string' ? tOr(`acct.window.${stop.type}`, '') : '';
    if (limit) groups.push([['dim', limit]]);
  }
  const intake = account?.intake;
  let limits = 0;
  for (const [pct, resets, key, type] of [[intake?.fiveHourPct, intake?.fiveHourResetsAt, 'sl.rate5h', 'five_hour'], [intake?.sevenDayPct, intake?.sevenDayResetsAt, 'sl.rate7d', 'seven_day']]) {
    if (typeof pct !== 'number' || !Number.isFinite(pct)) continue;
    const timed = typeof resets === 'number' && Number.isFinite(resets);
    if (several && timed && stop?.type === type && Math.abs(resets - stop.resetsAt) <= SAME_LIFT_MS) { limits += 1; continue; }
    if (timed && !aheadOf(resets, now)) continue;
    groups.push([[rateStyle(pct), t(key, { n: Math.round(pct) })], ...(timed ? [['dim', ` ${t('acct.resets', { at: clockAt(resets, now) })}`]] : [])]);
    limits += 1;
  }
  if (!limits && !unknown && !groups.length) return [];
  if (!limits) groups.push([['dim', t(head && !groups.length ? 'acct.unknown.head' : 'acct.unknown')]]);
  return joined(groups);
}

/**
 * What an account of the overview's `accounts` is called where there are several (src/store/index.js accounts()): the name
 * a person gave it, else the word of the kind they confirmed, else what its config folder is called. Two accounts of one
 * word are told apart by their folders: "회사 (.claude-work)". Not accountLabel, which calls an account nobody declared by
 * the kind the autopilot takes it as.
 * @param {{id?:string, folder?:string, name?:string|null, kind?:string|null}|null} acc
 * @param {object[]|null} [accounts] the accounts it is listed with @returns {string} '' for none
 */
export function accountNameOf(acc, accounts = null) {
  const text = (v) => (typeof v === 'string' ? v : '');
  const given = (a) => text(a?.name) || (typeof a?.kind === 'string' && Object.hasOwn(ACCOUNT_KIND, a.kind) ? t(ACCOUNT_KIND[a.kind]) : '');
  const word = given(acc);
  const folder = text(acc?.folder);
  if (!word) return folder;
  const twin = Array.isArray(accounts) && accounts.some((a) => a && a.id !== acc.id && (given(a) || text(a.folder)) === word);
  return twin && folder ? t('ap.part.folder', { name: word, folder }) : word;
}

/** The most used of an account's windows still running at `now`, in percent; -1 when none is known. */
const mostUsed = (account, now) => Math.max(-1, ...[[account?.intake?.fiveHourPct, account?.intake?.fiveHourResetsAt], [account?.intake?.sevenDayPct, account?.intake?.sevenDayResetsAt]]
  .filter(([pct, resets]) => typeof pct === 'number' && Number.isFinite(pct) && (typeof resets !== 'number' || aheadOf(resets, now))).map(([pct]) => pct));

/**
 * The bands of the accounts, a line each (the overview's or the glance's `accounts`): "이름: " and the account's band. The
 * stopped accounts first, the one that lifts first at the head, then by the most used window — the order of
 * src/core/fleet.js accountBands, made again by the `now` the lines are drawn at, for a stop may have lifted since. An
 * account nothing is known of has no line; when none is known, one line with no name says so. With no `accounts` (one
 * account) it is accountWords' one line for `account`, and none of the options but `unknown` changes it.
 * @param {object|null} account the overview's `account` @param {object[]|null|undefined} accounts @param {number} now
 * @param {{unknown?:boolean, others?:boolean|'count', nameMax?:number, cells?:(text:string)=>number}} [o] unknown: false
 *   leaves out the line that says nothing is known · others: after the first line's stop, the other stopped accounts, for a
 *   surface that draws that line alone — one by its name and time, more by their number; 'count': for one with less room,
 *   the line's own stop in fewer words, also when no other account is stopped, and one other by its number too · nameMax: the
 *   cells a name may take
 * @returns {[string,string,string?][][]} a piece said in fewer words has its whole words third (bandHead's title)
 */
export function accountLines(account, accounts, now, { unknown = true, others = false, nameMax = Infinity, cells = roughCells } = {}) {
  const list = Array.isArray(accounts) ? accounts.filter((a) => a && typeof a === 'object') : [];
  const alone = (band) => [accountWords(band, now, { head: true, unknown })].filter((line) => line.length);
  if (!list.length) return alone(account);
  const lifts = (a) => stopAhead(a, now)?.resetsAt ?? Number.MAX_VALUE;
  const sorted = [...list].sort((a, b) => lifts(a) - lifts(b) || mostUsed(b, now) - mostUsed(a, now));
  const lines = sorted.map((a) => ({ a, band: accountWords(a, now, { head: true, unknown: false, several: true }) })).filter(({ band }) => band.length)
    .map(({ a, band }) => [['dim name', cut(accountNameOf(a, list), nameMax, cells)], ['dim', ': '], ...band]);
  if (!lines.length) return alone(null);
  const stops = others ? sorted.map((a) => stopAhead(a, now)).filter(Boolean) : [];
  const line = lines[0];
  // The stop beside a name: its fewer words leave the name the room, whether one account is stopped or more.
  if (stops.length && others === 'count') line[2] = [line[2][0], t('acct.stop.short', { at: clockAt(stops[0].resetsAt, now) }), line[2][1]];
  if (stops.length > 1) {
    const more = stops.length - 1;
    // The sentence on either side of the name, whose place '\0' holds: the name is a piece of its own, which a head may cut.
    const [before, after] = t('acct.also', { name: '\0', at: clockAt(stops[1].resetsAt, now) }).split('\0');
    // Beside the stop, the separator in the piece's own text: one group with it, so a head that drops groups never drops it.
    const said = more > 1 ? [['red also', ` · ${t('acct.also.n', { n: more })}`]]
      : [['red also', ` · ${before}`], ['red also name', cut(accountNameOf(sorted[1], list), nameMax, cells)], ['red also', after]];
    line.splice(3, 0, ...(others === 'count' ? [['red also', ` · ${t('acct.also.short', { n: more })}`, said.map((p) => p[1]).join('')]] : said));
  }
  return lines;
}

/**
 * What the page's head draws of accountLines, of which it has room for the first: `kept`, from its start to the last
 * warning (red or yellow) of its first group that has one, which is never dropped — none when nothing warns; `rest`, the
 * groups after it, dropped whole from the right (D70), each with the separator before it, the tail of the group the
 * warning ends mid-way (" 14:20 초기화") one of its own; and `title`, every line whole, also of what the head says in fewer
 * words. When a second account is stopped too (`both`), nothing is left to drop: its words take that room, and the title
 * has the rest.
 * @param {[string,string,string?][][]} lines
 * @returns {{kept:[string,string,string?][], rest:[string,string][][], title:string, both:boolean}}
 */
export function bandHead(lines) {
  const first = lines[0] ?? [];
  const has = (piece, word) => String(piece[0]).split(' ').includes(word);
  const isSep = (piece) => piece[0] === 'dim' && piece[1] === ' · ';
  let end = 0;                                                    // where what is kept ends: 0 when nothing warns
  for (let i = 0; i < first.length && !(end && isSep(first[i])); i += 1) if (has(first[i], 'red') || has(first[i], 'yellow')) end = i + 1;
  const both = first.some((p) => has(p, 'also'));
  const rest = [];
  for (const p of both ? [] : first.slice(end)) { if (!rest.length || isSep(p)) rest.push([p]); else rest.at(-1).push(p); }
  return { kept: first.slice(0, end), rest, title: lines.map((line) => line.map((p) => p[2] ?? p[1]).join('')).join('\n'), both };
}

/**
 * The facts beside a session's state (src/store/index.js metaOf): the pull request — the status line's, with its review
 * state, else the newest the transcript linked (`prs`, which may be absent) — the worktree (⑂name, and its branch when it
 * says more than the name: Claude Code names it worktree-<name>), the effort its last response ran at, the Claude Code that
 * wrote it. Null when none is known.
 * @param {{effort?:string|null, pr?:{number?:number, state?:string|null}|null, worktree?:{name?:string|null, branch?:string|null}|null,
 *   version?:string|null, prs?:{number?:number, t?:number}[]}|null} meta
 * @returns {[string,string][]|null}
 */
export function metaWords(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const groups = [];
  const isPr = (p) => !!p && typeof p === 'object' && Number.isSafeInteger(p.number) && p.number > 0;
  // The newest link by its time; links without one are in the order Claude Code wrote them, so the last is the newest.
  let newest = null;
  for (const p of Array.isArray(meta.prs) ? meta.prs : []) {
    if (!isPr(p)) continue;
    if (!newest || !(Number.isFinite(newest.t) && Number.isFinite(p.t) && p.t < newest.t)) newest = p;
  }
  const pr = isPr(meta.pr) ? meta.pr : newest;
  if (pr) {
    const state = pr === meta.pr && typeof pr.state === 'string' && pr.state ? tOr(`sl.pr.${pr.state}`, pr.state) : '';
    groups.push([['', t('sl.pr', { n: pr.number })], ...(state ? [['dim', ` ${state}`]] : [])]);
  }
  const text = (v) => (typeof v === 'string' && v ? v : '');
  const name = text(meta.worktree?.name);
  const branch = text(meta.worktree?.branch);
  if (name || branch) groups.push([['', `⑂${name || branch}`], ...(name && branch && !branch.includes(name) ? [['dim', ` ${branch}`]] : [])]);
  if (text(meta.effort)) groups.push([['dim', t('meta.effort', { e: meta.effort })]]);
  if (text(meta.version)) groups.push([['dim', t('meta.version', { v: meta.version })]]);
  return groups.length ? joined(groups) : null;
}

/**
 * A session's branch where a surface names it with a mark of its own (the cockpit's sessions window, the deck's head):
 * after ⎇ — ⑂ names a worktree on every surface (metaWords, a row's label), never a branch. Null for none.
 * @param {string|null|undefined} branch
 * @returns {string|null}
 */
export function branchWords(branch) {
  return typeof branch === 'string' && branch ? `⎇ ${branch}` : null;
}

/**
 * How far the next compaction is (src/core/metrics.js contextInfo's `compaction`, D66), read from the session's own
 * history and so an estimate, marked inside its words: the tokens left to the ceiling in thousands, "near" under a
 * thousand; then how often it has compacted. Beside the context's figure, never instead of it. Null when the ceiling or
 * the distance is not known.
 * @param {{ceiling?:number|null, distance?:number|null, cadenceMs?:number|null}|null} compaction
 * @returns {[string,string][]|null}
 */
export function compactionWords(compaction) {
  const c = compaction && typeof compaction === 'object' ? compaction : {};
  const known = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!known(c.ceiling) || !known(c.distance)) return null;
  const groups = [c.distance < 1000 ? [['yellow', t('cmp.near')]] : [['dim', t('cmp.next', { n: Math.round(c.distance / 1000) })]]];
  if (counted(c.cadenceMs)) groups.push([['dim', t('cmp.every', { t: ago(c.cadenceMs) })]]);
  return joined(groups);
}

/**
 * One short line when the hooks' error log grew since the tower started (src/store/index.js hookErrorsGrew; a reader
 * without a tower: since it started), pointing at the command that says what the log holds. Null otherwise.
 * @param {boolean} grew
 * @returns {[string,string][]|null}
 */
export function hookErrorsWords(grew) {
  return grew === true ? [['yellow', t('hook.grew')], sep(), ['bold', 'centaur doctor']] : null;
}

/**
 * That hooks cannot find this tower — its tower.json could not be written (health.state.found, src/cli/tower.js) —, what
 * that means and what to look at, in groups: the page, the cockpit's stream and `centaur glance` say it alike. Null while
 * they find it, and where nothing says whether they do (a snapshot, a cockpit that only reads beside no fresh glance).
 * @param {{found?:boolean}|null|undefined} state @returns {[string,string][]|null}
 */
export function unfoundWords(state) {
  if (state?.found !== false) return null;
  return [['bold red', t('state.notFound')], sep(), ['', t('state.notFound.gate')], sep(), ['', t('state.notFound.left')], sep(), ['', t('state.notFound.look')]];
}

/** The bases of a job's status that are observations (src/core/jobs.js observedBasis, P4), and a subagent's transcript. */
const OBSERVED_JOB_BASES = new Set(['record', 'notice', 'restart', 'transcript']);

/**
 * How a job's status is known, in one word for every surface: the source's for an observation — `notice` and a subagent's
 * `transcript` are both what the session's transcript says (a task notice, or the session's own TaskStop, which keeps the
 * basis `notice`: so not "completion notice") — "(추정)" for an inference, and a source that is a reading with "(추정)"
 * beside it. '' for none.
 * @param {string|null} basis
 */
export function jobBasisWord(basis) {
  if (!basis) return '';
  if (basis === 'inferred') return t('wd.inferred');
  const word = basis === 'notice' || basis === 'transcript' ? t('basis.transcript') : tOr(`job.basis.${basis}`, String(basis));
  return OBSERVED_JOB_BASES.has(basis) ? word : `${word} ${t('wd.inferred')}`;
}

/** The name of each autopilot level, AP 0 … AP 4: the key that says it, picked by this map and never built from data. */
export const LEVEL_WORD = Object.freeze({ 0: 'ap.level.0', 1: 'ap.level.1', 2: 'ap.level.2', 3: 'ap.level.3', 4: 'ap.level.4' });

/**
 * The autopilot's chip, in one place for every surface (src/core/pilot/status.js pilotStatus, D46). Off, nothing: no
 * chip. On, "AP" and the accounts' levels — "AP 3·2" for two accounts at 3 and 2 —, and on the widest windows (`wide`)
 * a single level's name after it. Where the tower lowered an account without anyone asking (set by the tower, for a
 * reason other than its restart) the chip is in the attention style; otherwise it has no style, for the chip borrows no
 * state's colour (D78).
 * @param {{enabled?:boolean, parts?:{by?:string, why?:string}[], levels?:number[]}|null} status
 * @param {{wide?:boolean}} [o]
 * @returns {[string,string][]}
 */
export function pilotWords(status, { wide = false } = {}) {
  if (status?.enabled !== true) return [];
  const levels = Array.isArray(status.levels) && status.levels.length > 0 ? status.levels : [0];
  const parts = Array.isArray(status.parts) ? status.parts : [];
  const name = wide && levels.length === 1 && Object.hasOwn(LEVEL_WORD, levels[0]) ? ` ${t(LEVEL_WORD[levels[0]])}` : '';
  const unasked = parts.some((p) => p?.by === 'tower' && p.why !== 'restart');
  return [[unasked ? 'yellow' : '', `AP ${levels.join('·')}${name}`]];
}

/** An account's kind in words, picked by this map (the page's account rows and sheet too): one nobody declared reads as work. */
export const ACCOUNT_KIND = Object.freeze({ personal: 'ap.part.personal', work: 'ap.part.work' });
/** An account by its name, else by its kind's word. */
const accountName = (part) => (typeof part?.name === 'string' && part.name !== '' ? part.name
  : t(typeof part?.kind === 'string' && Object.hasOwn(ACCOUNT_KIND, part.kind) ? ACCOUNT_KIND[part.kind] : ACCOUNT_KIND.work));
/** The last segment of a folder's path, at either separator; none for none. */
const lastSegment = (root) => (typeof root === 'string' ? root.split(/[\\/]+/).filter(Boolean).at(-1) ?? null : null);

/**
 * An account as every surface names it (D46: the page's direction cards and restart banner, the cockpit's direction
 * editor): by its name, else by its kind's word (work for one nobody declared) — and, where another account of `parts`
 * would be named the same (two nobody declared both read "회사"), its folder's last segment after it: "회사 (.claude-work)".
 * @param {{id?:string, name?:string|null, kind?:string, root?:string}} part
 * @param {object[]|null} [parts] the accounts listed with it @returns {string}
 */
export function accountLabel(part, parts = null) {
  const label = accountName(part);
  const twin = Array.isArray(parts) && parts.some((p) => p && p !== part && p.id !== part?.id && accountName(p) === label);
  const folder = twin ? lastSegment(part?.root) : null;
  return folder ? t('ap.part.folder', { name: label, folder }) : label;
}

/**
 * The columns of an account's decision-free skeleton (src/core/pilot/plan.js PLAN_BUCKETS), each with the key that says
 * it: picked by this map, never built from data. The page does not import the core's list; this is its order too.
 */
export const PLAN_WORD = Object.freeze({ done: 'ap.plan.done', working: 'ap.plan.working', waiting: 'ap.plan.waiting' });

/**
 * An account's skeleton in numbers, "끝남 3 · 진행 2 · 기다림 1": how many sessions are in each column of `part` (the
 * overview's plan for the account; none, or a column that is no list, counts 0). Resting sessions are not in it.
 * @param {{done?:object[], working?:object[], waiting?:object[]}|null} part @returns {[string,string][]}
 */
export function planWords(part) {
  const n = (list) => (Array.isArray(list) ? list.length : 0);
  return Object.entries(PLAN_WORD).flatMap(([bucket, key], i) => [...(i > 0 ? [['dim', ' · ']] : []), ['', t(key, { n: n(part?.[bucket]) })]]);
}

/**
 * A letter that is about one token by itself: Hangul (its jamo, compatibility jamo and syllables), Kana and Han — in the
 * Basic Multilingual Plane only, as these ranges are: a Han letter past U+FFFF (Extension B on) is another character.
 */
const ONE_TOKEN = /[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/u;

/**
 * About how many tokens a text is, without a tokenizer: a Hangul, Kana or Han letter one each, every other character a
 * quarter, the sum rounded up. A character is a code point — an emoji or a letter past U+FFFF is one, not the two UTF-16
 * units it is written in. What a direction costs every decision it is read for, roughly.
 * @param {string} text @returns {number}
 */
export function tokenEstimate(text) {
  let one = 0;
  let other = 0;
  for (const c of String(text ?? '')) { if (ONE_TOKEN.test(c)) one += 1; else other += 1; }
  return one + Math.ceil(other / 4);
}

/**
 * The word for a turn's state, as its key. A turn with no report is in progress, or waits for an answer, only while its
 * session is not at rest: at rest it was stopped where the operator's stop was asked for in it (by time, as the ledger
 * places a stop: src/core/flow.js turnAtTime), whatever became of its terminal since, interrupted where the session's
 * status says so, and otherwise the page cannot tell how it ended, and says nothing.
 * @param {{state:string, start?:number|null}} turn (src/core/story.js) @param {{status?:object, stop?:object|null}|null} [d] its session, where the turn is that session's last
 * @returns {string|null} a key, or null: no word
 */
export function turnStateKey(turn, d = null) {
  const ended = turn.state !== 'open' && turn.state !== 'waiting';
  if (ended || (d?.status?.state !== 'your_turn' && d?.status?.state !== 'idle')) return `turn.state.${turn.state}`;
  if (d.stop?.outcome === 'stopped' && Number.isFinite(turn.start) && d.stop.requestedAt >= turn.start) return 'turn.state.stopped';
  return d.status.reason === 'interrupted' ? 'turn.state.interrupted' : null;
}

/** Lines added or removed over some files. */
const sumOver = (files, key) => (Array.isArray(files) ? files : []).reduce((n, f) => n + (Number.isFinite(f?.[key]) ? f[key] : 0), 0);

/**
 * What the deck says a session changed: how many files it and its subagents changed, a floor ("이상") where a shell
 * command that changes files ran too, since such a command names none of them. Where only such commands changed files, the
 * number is not known and there are no lines to count — said of the project's files alone where the session's edit tools
 * did change some (all of them scratch, or the number would not be 0). The chip says that in a few words, to leave the
 * first screen its height, and its title says the whole sentence.
 * @param {{files?:number, filesAtLeast?:boolean, added?:number, removed?:number}|undefined} counts the row's or the detail's
 * @param {{edits?:number, writes?:number, added?:number, removed?:number}[]} [files] the files the session touched, as the
 *   detail lists them; its lines are theirs where the counts have none (a 0.6.0 tower's)
 * @returns {{text:string, tip:string|null, lines:{added:number, removed:number}|null}} tip: what the number leaves out,
 *   after the whole sentence where the text is not a number · lines: added and removed by the edits of the files counted;
 *   null where no number stands
 */
export function changesWords(counts, files = []) {
  const n = counts?.files ?? 0;
  const lines = { added: counts?.added ?? sumOver(files, 'added'), removed: counts?.removed ?? sumOver(files, 'removed') };
  if (counts?.filesAtLeast !== true) return { text: t('g.changes.v', { files: n }), tip: null, lines };
  const tip = t('g.changes.min.tip');
  if (n > 0) return { text: t('g.changes.v.min', { files: n }), tip, lines };
  const edited = Array.isArray(files) && files.some((f) => (f?.edits ?? 0) + (f?.writes ?? 0) > 0);
  const [text, whole] = edited ? [t('g.changes.v.unnamed.scratch'), t('g.changes.unnamed.scratch.tip')] : [t('g.changes.v.unnamed'), t('g.changes.unnamed.tip')];
  return { text, tip: `${whole} · ${tip}`, lines: null };
}
