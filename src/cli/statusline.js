// `centaur statusline`: one line under Claude Code's prompt. Claude Code runs it with the session's facts on stdin
// (src/core/intake.js reads them) after each message and every `refreshInterval` seconds; it keeps what the tower
// cannot see (the exact context window, the cost as Claude Code counts it, the rate limits, the pull request) as the
// session's intake, and prints this session's line from the tower's glance (src/store/glance.js) — its state, a tower
// approval waiting for it, what it is doing — and then, when there is room, the session that most needs the human.
//
// It reads its stdin, its session's intake file (and writes it when it changed), the glance and tower.json, and never a
// transcript (it only looks at the transcript's time): it runs on every message of every session.
// It always prints something and always exits 0, since Claude Code shows nothing for a failure. What it prints is
// display only (D44): a line, never a decision. Each refresh is a new process, so this module loads only what drawing
// the line needs: --setup's half (the shell parser, the settings reader, the snippet) is statussetup.js, loaded only
// for --setup (D108).
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { State } from '../store/state.js';
import { stopTree } from '../store/proc.js';
import { centaurHome } from '../store/paths.js';
import { readGlance } from '../store/glance.js';
import { writeIntake } from '../store/intake.js';
import { intakeOf } from '../core/intake.js';
import { contextLevel } from '../core/metrics.js';
import { fleetOf, faceOf } from '../core/fleet.js';
import { t, setLang } from '../../web/js/i18n.js';
import { glanceLine, fleetLine, fleetPlan, signalLabel, contextLabel, accountWords, metaWords, rateStyle, ago, waitingWord, STATE_STYLE, STATE_GLYPH } from '../../web/js/words.js';
import { paint, cells, safe, safeCell, fit } from './term.js';
import { fitGroups, groupsOf } from './groups.js';
import { termFaces } from './termface.js';

/** stdin larger than this is not a status line's input: it is not read as one. */
const MAX_INPUT = 1024 * 1024;
/** How long stdin may take before the line is printed from what came (Claude Code closes it at once). */
const INPUT_WAIT_MS = 2000;
/** How long an existing status line (`--then`) may take before ours is printed without it. */
const THEN_TIMEOUT_MS = 1000;
const THEN_MAX_BYTES = 64 * 1024;
/** After it exits, how long what it wrote may take to come out of the pipe, when something it left behind holds the pipe open. */
const THEN_DRAIN_MS = 50;
/** Claude Code draws the line in COLUMNS less its own margin: four cells are left (its documentation). */
const MARGIN = 4;
const OTHER_LABEL = 16;
/** The second row keeps the rate limits only while the fleet still has this many cells beside them. */
const FLEET_MIN = 40;
/** --face: the face stands first only while the line still has this many cells beside it (D70: decoration goes first). */
const FACE_ROOM = 40;
const SEP = ['dim', ' · '];

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** When the transcript last changed: its file's time, looked at and never opened (a FIFO, a 40 MB file: one stat). */
const changedAtOf = (file) => { if (!file) return null; try { return fs.statSync(file).mtimeMs; } catch { return null; } };
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * stdin as text: all of it, or what came within `waitMs`; nothing from a terminal, and nothing when it is larger
 * than `maxBytes` (that is not a status line's input).
 */
function readInput(stream, { maxBytes = MAX_INPUT, waitMs = INPUT_WAIT_MS } = {}) {
  if (!stream || stream.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (over = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stream.off?.('data', onData);
      stream.pause?.();
      resolve(over ? '' : Buffer.concat(chunks).toString('utf8'));
    };
    const onData = (chunk) => { size += chunk.length; if (size > maxBytes) finish(true); else chunks.push(Buffer.from(chunk)); };
    const timer = setTimeout(() => finish(false), waitMs);
    timer.unref?.();
    stream.on('data', onData);
    stream.once('end', () => finish(false));
    stream.once('error', () => finish(false));
  });
}

/**
 * A glance entry with every text in it made safe for a terminal, so that what is measured is what is drawn: each
 * control character, a hidden one too, one mark of one cell (term.js safeCell), never its code point — the line has a
 * width of its own to share.
 */
function safeEntry(e) {
  const text = (v) => (typeof v === 'string' ? safeCell(v) : v);
  return {
    ...e,
    label: safeCell(e.label ?? ''), title: text(e.title), intent: text(e.intent), mode: text(e.mode),
    tool: e.tool && typeof e.tool === 'object' ? { ...e.tool, name: safeCell(e.tool.name ?? '') } : null,
    approvals: Array.isArray(e.approvals) ? e.approvals.map((a) => ({ ...a, rule: safeCell(a?.rule ?? '') })) : [],
  };
}

/**
 * This session's entry with Claude Code's own numbers, which are newer than the tower's: the context and the cost. The
 * line then shows one context figure, Claude Code's, and its warning comes from that percentage as the attention rule
 * raises one (src/core/attention.js): for a session that works or waits on the human, at contextLevel()'s level. The
 * tower's context signal takes that level, or goes below the rule's threshold; with no signal of the tower's, or a
 * quieter one, the warning takes the signal's place. A signal of the tower's at least as loud keeps it. How the line says
 * them is glanceLine's, as on every other surface: the signal it tells, else the warning as the figure, said once. The
 * figure's colour is its level's in every state (words.js contextLabel): a session whose turn has ended raises no signal,
 * and its figure is still red from 92 % — the human reads this line before typing the next prompt.
 */
function withOwnFacts(entry, record) {
  if (!record) return entry;
  const out = { ...entry };
  if (finite(record.context.usedPct)) {
    const pct = Math.round(record.context.usedPct);
    const live = entry.state === 'working' || entry.state === 'needs_you';
    const level = live ? contextLevel(pct) : 0;
    const tower = entry.signal?.code === 'context_high';
    if (tower) out.signal = level ? { ...entry.signal, n: pct, level } : null;
    else if (level && !(entry.signal?.level >= level)) out.signal = { code: 'context_high', level, n: pct };
    out.context = { pct, window: record.context.window, exact: true };
  }
  if (finite(record.cost.usd)) out.cost = { usd: record.cost.usd, live: true };
  return out;
}

const widthOf = (pieces) => pieces.reduce((n, p) => n + cells(Array.isArray(p) ? String(p[1] ?? '') : String(p ?? '')), 0);
const dimmed = (pieces) => pieces.map((p) => (Array.isArray(p) ? ['dim', p[1]] : ['dim', p]));

/**
 * Parts joined by " · ", dropped from the right until they fit — except the ones to keep; then the first part that may
 * be cut is cut to the room left; then the line is clipped.
 * @param {{pieces:any[], keep?:boolean, cut?:boolean}[]} parts
 */
function fitParts(parts, room) {
  const join = (list) => list.flatMap((p, i) => (i ? [SEP, ...p.pieces] : p.pieces));
  let list = parts.filter((p) => p && p.pieces.length);
  while (widthOf(join(list)) > room) {
    const at = list.findLastIndex((p) => !p.keep && !p.cut);
    if (at === -1) break;
    list = list.filter((_, i) => i !== at);
  }
  let line = join(list);
  const over = widthOf(line) - room;
  const cuttable = list.find((p) => p.cut);
  if (over > 0 && cuttable) {
    const text = cuttable.pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
    const to = cells(text) - over;
    const style = Array.isArray(cuttable.pieces[0]) ? cuttable.pieces[0][0] : '';
    list = to >= 3 ? list.map((p) => (p === cuttable ? { ...p, pieces: [[style, fit(text, to)]] } : p)) : list.filter((p) => p !== cuttable);
    line = join(list);
  }
  return line;
}

/**
 * The facts Claude Code gave about this session, each a part that may go: context, cost, 5-hour limit, pull request,
 * worktree — the last two in the words every surface says a session's facts with (words.js metaWords, D46), a group a
 * part, every text in them a hidden character a mark of one cell (safeCell). `rate`: false when a second row shows the
 * limits.
 */
export function factParts(record, { rate: withRate = true, now = null } = {}) {
  if (!record) return [];
  const parts = [];
  if (finite(record.context.usedPct)) parts.push({ pieces: contextLabel(Math.round(record.context.usedPct)) });
  if (finite(record.cost.usd) && record.cost.usd > 0) parts.push({ pieces: [['dim', t('wd.cost', { usd: record.cost.usd.toFixed(2) })]] });
  const rate = withRate ? rateParts(record.rate, now) : [];
  if (rate.length) parts.push(...rate);
  // The worktree's texts made safe for a terminal here, so that what is measured is what is drawn; and so is a pull
  // request's state, said as written where it has no words of its own (the intake keeps only states that have).
  const tree = record.worktree ? { name: safeCell(record.worktree.name ?? ''), branch: safeCell(record.worktree.branch ?? '') } : null;
  const pr = record.pr && typeof record.pr.state === 'string' ? { ...record.pr, state: safeCell(record.pr.state) } : record.pr;
  for (const pieces of groupsOf(metaWords({ pr, worktree: tree }))) parts.push({ pieces });
  return parts;
}

/**
 * The 5-hour limit as a part, in the colour the account band gives it (words.js rateStyle: yellow from 75 %, red from
 * 90 %); not when its window has already reset, as the band does not say one (D64).
 */
function rateParts(rate, now) {
  if (!finite(rate?.fiveHourPct) || (finite(rate.fiveHourResetsAt) && finite(now) && rate.fiveHourResetsAt <= now)) return [];
  return [{ pieces: [[rateStyle(rate.fiveHourPct), t('sl.rate5h', { n: Math.round(rate.fiveHourPct) })]] }];
}

/** Whether a glance entry has a tower approval waiting: only the tower can answer it, so only the line shows it outside the browser. */
const towerWaits = (e) => Array.isArray(e?.approvals) && e.approvals.length > 0;

/**
 * The session that most needs the human, other than this one: one with a tower approval waiting first, then the
 * fleet's order (waiting for the human, then an unread turn).
 */
function mostUrgent(sessions, id) {
  const others = sessions.filter((e) => e && e.id !== id && (e.state === 'needs_you' || (e.state === 'your_turn' && e.unread === true)));
  const top = others.find(towerWaits) ?? others[0] ?? null;
  return { top, more: Math.max(0, others.length - 1) };
}

/** The pieces' text and styles but the label's (glanceLine's first 'bold' piece; a first-level warning after it is bold too, D78): what must survive narrowing whole. */
const unlabelled = (pieces) => JSON.stringify(pieces.filter((p) => !(Array.isArray(p) && p[0] === 'bold')));

/**
 * This session's line narrowed to leave room for another session's waiting tower approval, which outranks its optional
 * pieces (the intention, the tool, the context, the cost and the rest): or null when its state words, their "(추정)"
 * and age, or its own approval would no longer fit whole beside it. The label may be cut, as glanceLine cuts it.
 */
function besideOther(entry, other, width, now) {
  const room = width - widthOf(other);
  if (room < 1) return null;
  const core = { ...entry, signal: null, intent: null, tool: null, evidence: 'na', context: null, agents: null, jobs: null, queued: 0, memos: 0, cost: null };
  if (unlabelled(glanceLine(core, now, { width: room, cells })) !== unlabelled(glanceLine(core, now, { width: Infinity, cells }))) return null;
  const line = glanceLine(entry, now, { width: room, cells });
  return widthOf(line) <= room ? [...line, ...other] : null;
}

/**
 * What a session's badge on the second row says after its name (words.js fleetTag, read through fleetLine: one rule for
 * both rows). For a finished turn: the alarm a line tells, else failing checks, else "보고" while its report is unread
 * ("중단됨" where the human cut the turn, "보고 없이 끝났습니다" where it left no text).
 */
function badgeTag(e, now) {
  const [, , ...tag] = fleetLine({ entries: [{ ...e, badge: '', label: '', basis: 'observed' }] }, { now, width: Infinity, cells });
  return tag;
}

/** "│ ⚑ mobile-app 권한 요청 1분 +2": the most urgent other session, short. */
function otherPieces({ top, more }, now) {
  if (!top) return [];
  const e = safeEntry(top);
  const pieces = [['dim', ' │ '], [STATE_STYLE[e.state] ?? '', `${STATE_GLYPH[e.state] ?? '·'} `], ['bold', fit(e.label, OTHER_LABEL)]];
  // A request waits at the tower: by its kind, a question, a plan or a permission check said as one (K9).
  if (e.approvals.length) pieces.push(['bold yellow', ` ${waitingWord(e.approvals[0])}`]);
  else if (e.state === 'your_turn') pieces.push(...badgeTag(e, now));
  else if (e.signal?.code) pieces.push(...signalLabel(e.signal.code, e.signal.n, e.signal.level, { until: e.signal.until, now }).map(([s, x]) => [s, ` ${x}`]));
  if (e.state === 'needs_you' && finite(e.since)) pieces.push(['dim', ` ${ago(now - e.since)}`]);
  if (more) pieces.push(['dim', ` ${t('sl.othersWaiting', { n: more })}`]);
  return pieces;
}

/**
 * The fleet's counts as the glance gives them (`fleet`, which counts every session even when the file left some out);
 * for a glance without them (another writer, another version), as fleetOf() counts its sessions.
 */
const countsOf = (file, sessions) => (file?.fleet && typeof file.fleet === 'object' ? file.fleet : fleetOf(sessions).counts);

/** A path as text to compare: its separators as one kind; a drive's or a share's in one case, as Windows reads it. */
const pathText = (p) => { const text = p.replaceAll('\\', '/'); return /^(?:[A-Za-z]:|\/\/)/.test(text) ? text.toLowerCase() : text; };
/**
 * Whether the account's band of a glance with one account is this session's too: one the glance lists, or one whose
 * transcript is in a config folder the tower reads (`folders`), by their text alone — a new session the tower has not read
 * yet. Another folder's session is of another account, which the tower knows nothing of. A glance that names no folders
 * (0.6.0's) and an input that names no transcript cannot tell, and the band is said.
 */
function bandIsOf({ own, folders, transcriptPath }) {
  if (own || !Array.isArray(folders) || !transcriptPath) return true;
  const file = pathText(transcriptPath);
  return folders.some((f) => { const folder = pathText(f); return file.startsWith(folder.endsWith('/') ? folder : `${folder}/`); });
}

/**
 * A badge's first piece as fleetLine draws it: in a state's style, the state's glyph and the session's number, if it has
 * one — at the line's start or after the bar between badges. Working's style is no colour (D78), as a name's is, so a
 * name that reads like a badge ("⚑2 ") is told from one by where it stands.
 */
const BADGE_HEAD = new RegExp(`^[${Object.values(STATE_GLYPH).join('')}]\\d* $`);
const BAR = ' │ ';
const isHead = (line, i) => {
  const p = line[i];
  return Array.isArray(p) && Object.values(STATE_STYLE).includes(p[0]) && BADGE_HEAD.test(String(p[1])) && (i === 0 || line[i - 1]?.[1] === BAR);
};

/**
 * The sessions fleetLine drew a badge for. It draws them in the fleet's order — each its glyph and number, then its name
 * as far as it fits — and folds the others into "외 n" and "○ n", so the k-th badge of the line is the k-th session it
 * drew: each badge is matched to the next session it can be, in order. Two sessions with the same glyph and no number
 * are two badges, never one taken for the other.
 */
function drawnOf(line, entries) {
  const heads = [];
  line.forEach((p, i) => { if (isHead(line, i)) heads.push(i); });
  const named = (piece, label) => piece === label || piece === '' || (piece.endsWith('…') && label.startsWith(piece.slice(0, -1)));
  const drawn = new Set();
  let k = 0;
  for (const e of entries) {
    const at = heads[k];
    if (at === undefined) break;
    const [style, head] = line[at];
    if (style === STATE_STYLE[e.state] && head === `${STATE_GLYPH[e.state]}${e.badge ?? ''} ` && named(String(line[at + 1]?.[1] ?? ''), String(e.label ?? ''))) {
      drawn.add(e);
      k += 1;
    }
  }
  return drawn;
}

/**
 * The fleet on the second row: its badges (fleetLine) while each session that needs the human keeps its own and some
 * active session shows by name; else the fleet's counts ("⚑1 ●3 ◆2"), which shorten instead of vanishing and keep the
 * ⚑ to the last. A fold into "외 n" never takes the session that needs the human: which sessions kept a badge is told
 * session by session (drawnOf), not by what a badge says. `foldIdle`: the resting sessions stay folded (fleetPlan).
 */
function fleetRow(entries, counts, { now, width, foldIdle = false }) {
  const line = fleetLine({ entries, counts }, { now, width, cells, foldIdle });
  const drawn = drawnOf(line, entries);
  const active = entries.filter((e) => e.state !== 'idle');
  if (active.every((e) => e.state !== 'needs_you' || drawn.has(e)) && (!active.length || active.some((e) => drawn.has(e)))) return line;
  return fleetLine({ counts }, { now, width, cells });
}

/**
 * The face that goes first on this session's line (--face, D99): its character's (the glance entry's `face`, which the
 * tower read from its whole row as the page does, held to glanceOf's rule: faceOf), as `face` gives it — or nothing, when
 * the tower does not know the session, gives it no face, or `face` has none or fails.
 */
function faceFirst(face, own) {
  if (typeof face !== 'function' || !own) return null;
  try {
    const character = faceOf(own.face)?.character;
    const text = character ? face(character) : null;
    return typeof text === 'string' && text ? text : null;
  } catch { return null; }
}

/**
 * The status line, as pieces for paint(): one row, or two with `rows: 2` (the fleet and the rate limits).
 * Writes the session's intake (throttled) unless `write` is false.
 * @param {{text?:string, home:string, now?:number, cols?:number, rows?:number, isAlive?:(pid:number)=>boolean, write?:boolean,
 *   face?:((character:string)=>string|null)|null}} o face: --face's faces (src/cli/termface.js termFaces): this session's
 *   face goes first, in no colour (D78) and a space after it, when the line keeps FACE_ROOM cells beside it; else none
 * @returns {{rows:any[][], info:object|null}}
 */
export function statusRows({ text = '', home, now = Date.now(), cols = 80, rows = 1, isAlive = pidAlive, write = true, face = null }) {
  const room = Math.max(10, (finite(cols) && cols > 0 ? cols : 80) - MARGIN);
  const info = intakeOf(text, { at: now });
  const record = info?.record ?? null;
  const state = new State(home, () => now);
  if (write && info?.sessionId && record) { try { writeIntake(state, info.sessionId, record, { now, changedAt: changedAtOf(info.transcriptPath) }); } catch { /* a line still goes out */ } }
  const glance = readGlance(home, { now, isAlive });
  const file = glance?.file ?? null;
  const sessions = Array.isArray(file?.sessions) ? file.sessions : [];
  const id = info?.sessionId ?? null;
  const label = safeCell(info?.name || (info?.cwd ? path.basename(info.cwd.replace(/[\\/]+$/, '')) : '') || 'Claude Code');
  const stale = glance?.stale ? [['dim', ` · ${t('sl.stale', { age: ago(glance.age) })}`]] : [];
  const own = id ? sessions.find((e) => e?.id === id) : null;
  // The face and its space come off the room first; with fewer than FACE_ROOM cells left, the face goes whole (D70).
  const faceText = faceFirst(face, own);
  const lead = faceText && room - widthOf(stale) - cells(faceText) - 1 >= FACE_ROOM ? [['', faceText], ['', ' ']] : [];
  const width = room - widthOf(stale) - widthOf(lead);
  let first;
  const urgent = mostUrgent(sessions, id);
  const other = otherPieces(urgent, now);
  if (own) {
    // Another session comes after this one's whole line when it fits; one with a tower approval waiting, also in the
    // place of this session's optional pieces (besideOther). Otherwise this session's line, narrowed alone.
    const entry = withOwnFacts(safeEntry(own), record);
    const whole = glanceLine(entry, now, { width: Infinity, cells });
    first = (other.length && widthOf(whole) + widthOf(other) <= width ? [...whole, ...other] : null)
      ?? (other.length && towerWaits(urgent.top) ? besideOther(entry, other, width, now) : null)
      ?? glanceLine(entry, now, { width, cells });
  } else if (file) {
    // The tower does not know this session yet (or no session asked): Claude Code's facts beside the fleet's counts.
    const counts = fleetLine({ counts: countsOf(file, sessions) }, { now, width: Math.max(8, Math.floor(width / 2)), cells });
    const parts = info ? [{ pieces: [['bold', label]], cut: true }, ...factParts(record, { rate: rows < 2, now })] : [];
    const fleet = { pieces: counts.length ? counts : [['dim', t('gl.empty')]], keep: true };
    const left = fitParts([...parts, fleet], width);
    const narrow = other.length && towerWaits(urgent.top) ? fitParts([...parts, fleet], width - widthOf(other)) : null;
    first = other.length && widthOf(left) + widthOf(other) <= width ? [...left, ...other]
      : narrow && widthOf(narrow) + widthOf(other) <= width ? [...narrow, ...other] : left;
  } else {
    // No glance: what Claude Code said, and that the tower is off — or on, without a glance to read.
    const tower = state.towerAlive(now);
    const words = tower
      ? [['dim', t('sl.towerOn')], SEP, ['dim', t('sl.noGlance')]]
      : [['dim', t('sl.towerOff')], SEP, ['dim', t('sl.gateOff')]];
    const parts = info ? [{ pieces: [['bold', label]], cut: true }, ...factParts(record, { rate: rows < 2, now })] : [];
    first = fitParts([...parts, { pieces: words, keep: true }], width);
  }
  const out = [glance?.stale ? [...dimmed([...lead, ...first]), ...stale] : [...lead, ...first]];
  if (rows >= 2) {
    // The fleet, then the account's band (accountWords, D44, D64): a usage-limit stop — this session's as it met it, another
    // session's marked (추정) — and each limit with when it resets, from this session's own report when it has one, else
    // the glance's. Narrow, the band's groups go from the right, whole, before the fleet has less than FLEET_MIN cells.
    // The names of the sessions at work come before the band's groups after its first: a group is kept only beside a fleet
    // that draws every session not at rest (fleetPlan keepActive) with names as wide as the fleet would give them in the
    // room the group frees — with the resting sessions still folded, so that room never goes to their names; and beside
    // the band's first group, only while the fleet's own rule there leaves no session at work out. Once a group is given
    // up the resting sessions stay folded, down to the band's first group, where the fleet lays itself out in what is
    // left by its own rule.
    const reported = finite(record?.rate?.fiveHourPct) || finite(record?.rate?.sevenDayPct) ? record.rate : null;
    // With several accounts the band is the one of the account this session is in, as the glance has it; with one, that
    // one's for a session of a folder the tower reads (bandIsOf). For a session of any other, or whose account the glance
    // does not know, this session's own report and no stop: another account's is not this one's.
    const accounts = Array.isArray(file?.accounts) ? file.accounts : null;
    const account = accounts ? (own?.account && accounts.find((a) => a?.id === own.account)) || null
      : bandIsOf({ own, folders: file?.folders, transcriptPath: info?.transcriptPath }) ? { stopped: file?.account?.stopped ?? null, intake: file?.rate ?? null } : null;
    // It starts the row when no session is there to go before it.
    const band = accountWords({ stopped: account?.stopped ?? null, intake: reported ?? account?.intake ?? null }, now, { sessionId: id, head: !sessions.length, several: !!accounts });
    const entries = sessions.map(safeEntry);
    const active = entries.filter((e) => e.state !== 'idle');
    const counts = countsOf(file, sessions);
    const fleetBeside = (rate, o) => fleetPlan({ entries, counts }, { now, width: room - widthOf(rate) - 3, cells, ...o });
    /** The cells the names of the sessions at work get beside `rate`, the resting sessions folded: 0 when one is left out. */
    const namesBeside = (rate) => {
      if (groupsOf(rate).length > 1) return fleetBeside(rate, { keepActive: true, foldIdle: true })?.name ?? 0;
      const plan = fleetBeside(rate, { foldIdle: true });
      return active.every((e) => plan.drawn.includes(e)) ? plan.name : 0;
    };
    let rateLine = fitGroups(band, sessions.length ? room - FLEET_MIN - 3 : room, { whole: true });
    let whole = null;
    let gaveUp = false;
    while (sessions.length && groupsOf(rateLine).length > 1) {
      const plan = fleetBeside(rateLine, { keepActive: true, foldIdle: gaveUp });
      const fewer = fitGroups(rateLine, widthOf(rateLine) - 1, { whole: true });
      if (plan && plan.name >= namesBeside(fewer)) { whole = plan; break; }
      rateLine = fewer;
      gaveUp = true;
    }
    const gap = rateLine.length && sessions.length ? [['dim', ' │ ']] : [];
    const fleet = !sessions.length ? [] : whole ? whole.pieces : fleetRow(entries, counts, { now, width: room - widthOf(rateLine) - widthOf(gap), foldIdle: gaveUp });
    const second = [...fleet, ...gap, ...rateLine];
    if (second.length) out.push(glance?.stale ? dimmed(second) : second);
  }
  return { rows: out, info };
}

const isFileOnDisk = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** Where Claude Code looks for Git Bash before the PATH, and for PowerShell (docs/GROUND-TRUTH.md §5). */
const GIT_BASH_FOLDERS = ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe'];
const POWERSHELLS = ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'];
const SHELL_NAMES = ['bash.exe', 'sh.exe', 'bash', 'sh'];

/** A variable of a Windows environment, whatever the case of its name (Path, PATH). */
function winEnv(env, name) {
  const key = Object.keys(env ?? {}).find((k) => k.toUpperCase() === name);
  return key === undefined ? '' : String(env[key] ?? '');
}

/**
 * Git Bash where Claude Code finds it on Windows: CLAUDE_CODE_GIT_BASH_PATH when it is an absolute path to a file named
 * bash or sh that exists; else Git for Windows' install folders; else bin\bash.exe beside the git on the PATH. Pure:
 * the environment and the file check are given.
 * @param {Record<string, string|undefined>} env @param {(p:string)=>boolean} exists
 * @returns {string|null}
 */
export function gitBashFor(env, exists) {
  const w = path.win32;
  const set = winEnv(env, 'CLAUDE_CODE_GIT_BASH_PATH');
  if (set && SHELL_NAMES.includes(w.basename(set).toLowerCase()) && /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(set) && exists(set)) return set;
  for (const p of GIT_BASH_FOLDERS) if (exists(p)) return p;
  const exts = (winEnv(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of winEnv(env, 'PATH').split(';').filter(Boolean)) {
    for (const ext of exts) {
      const git = w.join(dir, `git${ext.toLowerCase()}`);
      if (!exists(git)) continue;
      const bash = w.join(git, '..', '..', 'bin', 'bash.exe');
      return exists(bash) ? bash : null;
    }
  }
  return null;
}

/**
 * The shell Claude Code would have run an existing status line in. Windows: Git Bash when it finds one (gitBashFor),
 * else PowerShell as it starts it — whatever SHELL says, which Claude Code does not read there. Elsewhere: the user's
 * sh-like SHELL, else /bin/sh.
 * @param {string} platform @param {Record<string, string|undefined>} [env] @param {(p:string)=>boolean} [exists]
 * @returns {[string, string[]]} the program and the arguments before the command
 */
export function shellFor(platform, env = {}, exists = isFileOnDisk) {
  if (platform === 'win32') {
    const bash = gitBashFor(env, exists);
    if (bash) return [bash, ['-c']];
    const args = ['-NoProfile', '-NonInteractive', ...(winEnv(env, 'CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY') ? [] : ['-ExecutionPolicy', 'Bypass']), '-Command'];
    return [POWERSHELLS.find((p) => exists(p)) ?? 'powershell.exe', args];
  }
  const sh = typeof env.SHELL === 'string' ? env.SHELL : '';
  return ['sh', 'bash', 'zsh', 'dash', 'ksh'].includes(path.basename(sh).toLowerCase()) ? [sh, ['-c']] : ['/bin/sh', ['-c']];
}

/** What an existing status line printed, as its lines: unchanged, but for the one line break that ends it. */
const linesOf = (text) => (text === '' ? [] : text.replace(/\r?\n$/, '').split('\n'));

/**
 * Runs an existing status line command with the same input, as Claude Code would: its lines, as it printed them, when
 * it exits 0 within `timeoutMs`; nothing when it fails or hangs (it is stopped, with whatever it started). Its exit
 * decides, not the end of its output: something it left running in the background may hold that open.
 * @param {{env?:object, platform?:string, timeoutMs?:number, exists?:(p:string)=>boolean, spawn?:Function, stop?:typeof stopTree}} [o]
 * @returns {Promise<string[]>}
 */
export function runThen(command, input, { env = process.env, platform = process.platform, timeoutMs = THEN_TIMEOUT_MS, exists, spawn = nodeSpawn, stop = stopTree } = {}) {
  return new Promise((resolve) => {
    const [shell, args] = shellFor(platform, env, exists);
    let child;
    try { child = spawn(shell, [...args, command], { env, stdio: ['pipe', 'pipe', 'ignore'], detached: platform !== 'win32', windowsHide: true }); } catch { resolve([]); return; }
    const chunks = [];
    let size = 0;
    let done = false;
    let drain = null;
    const finish = (lines) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(drain);
      resolve(lines);
    };
    const kill = () => {
      stop(child, { platform, hard: true });
      child.stdout?.destroy();
      child.unref();
    };
    // What it printed; whatever it left running is left alone, but no longer listened to.
    const take = () => {
      if (done) return;
      child.stdout?.destroy();
      child.unref();
      finish(linesOf(Buffer.concat(chunks).toString('utf8')));
    };
    const timer = setTimeout(() => { kill(); finish([]); }, timeoutMs);
    child.on('error', () => finish([]));
    child.stdout.on('data', (c) => { if (size < THEN_MAX_BYTES) { chunks.push(c.subarray(0, THEN_MAX_BYTES - size)); size += c.length; } });
    child.on('exit', (code) => {
      // It ended within its time: it is not stopped now (on Windows its pid may soon be another process's), whatever
      // its output still takes.
      clearTimeout(timer);
      if (code !== 0) { finish([]); return; }
      // What it wrote before it exited may still be in the pipe: until its output ends, or a moment more.
      if (child.stdout.readableEnded) take();
      else { child.stdout.once('end', take); drain = setTimeout(take, THEN_DRAIN_MS); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** The room Claude Code gives the line: COLUMNS less its margin, never under 10 cells. */
const roomOf = (env) => Math.max(10, (Number(env.COLUMNS) || 80) - MARGIN);

/** A reader that went away has what it wanted; it is not an error, as in `centaur glance`. Windows can call it EOF. */
const quietPipe = (out) => { out.on?.('error', (err) => { if (err?.code !== 'EPIPE' && err?.code !== 'EOF') throw err; }); };

/**
 * The status line's own command line is in settings.json, where Claude Code shows nothing of a command that fails: a
 * wrong option there is said in the one line it prints, and the exit code stays 0.
 * @param {string} why what is wrong (src/cli/args.js) @param {{out?:{write:(s:string)=>void}, env?:object}} [io]
 */
export function refuseStatusline(why, io = {}) {
  // Typed with --setup, the command line is a person's at a terminal, not settings.json's: a usage error like any other.
  if (io.typed) { (io.err ?? process.stderr).write(`centaur statusline: ${safe(String(why ?? ''))} — see centaur --help\n`); return 2; }
  const env = io.env ?? process.env;
  const out = io.out ?? process.stdout;
  quietPipe(out);
  try { setLang(env.CENTAUR_LANG ?? 'ko'); } catch { /* the default language */ }
  out.write(`${paint([['yellow', t('sl.badOption', { why: safeCell(String(why ?? '')) })]], { color: !env.NO_COLOR, cols: roomOf(env) })}\n`);
  return 0;
}

/**
 * The command: prints the status line (and the lines of an existing one first, with --then), or with --setup the
 * settings.json entry. Always resolves, and always prints; the exit code stays 0.
 * @param {{setup?:boolean, rows?:string|number, then?:string, home?:string, face?:boolean}} opts
 * @param {{stdin?:NodeJS.ReadableStream, out?:{write:(s:string)=>void}, env?:object, now?:()=>number, platform?:string, thenTimeoutMs?:number, runThen?:typeof runThen,
 *   read?:(file:string)=>any, list?:(dir:string)=>string[]}} [io]
 *   thenTimeoutMs: how long --then's command may take, THEN_TIMEOUT_MS unless a test says otherwise; runThen: what runs it
 *   (tests) · read, list: how --setup reads the settings files and lists the managed drop-ins (statusLineSettings; tests)
 */
export async function runStatusline(opts = {}, io = {}) {
  const env = io.env ?? process.env;
  const out = io.out ?? process.stdout;
  quietPipe(out);
  const platform = io.platform ?? process.platform;
  const color = !env.NO_COLOR;
  const cols = roomOf(env);
  const failed = (err) => paint([['dim', t('sl.failed', { why: safeCell(String(err?.message ?? err)).slice(0, 80) })]], { color, cols });
  try { setLang(env.CENTAUR_LANG ?? 'ko'); } catch { /* the default language */ }
  if (opts.setup) {
    // --setup's half (statussetup.js) loads the shell parser and the settings reader: only here, never for the line.
    try { const { runSetup } = await import('./statussetup.js'); await runSetup(opts, { ...io, env, out, platform }); } catch (err) { out.write(`${failed(err)}\n`); }
    return;
  }
  let before = [];
  let lines;
  try {
    const text = await readInput(io.stdin ?? process.stdin);
    const thenMs = finite(io.thenTimeoutMs) && io.thenTimeoutMs > 0 ? io.thenTimeoutMs : THEN_TIMEOUT_MS;
    const theirs = opts.then ? (io.runThen ?? runThen)(String(opts.then), text, { env, platform, timeoutMs: thenMs }) : Promise.resolve([]);
    try {
      // dj's faces are read only with --face (D99): without it, nothing more is read.
      const face = opts.face === true ? termFaces() : null;
      const { rows } = statusRows({ text, home: path.resolve(opts.home ?? centaurHome(env)), now: (io.now ?? Date.now)(), cols: Number(env.COLUMNS) || 80, rows: Number(opts.rows ?? 1), face });
      lines = rows.map((r) => paint(r, { color, cols }));
    } catch (err) { lines = [failed(err)]; }
    before = await theirs;
  } catch (err) { lines ??= [failed(err)]; }
  out.write(`${[...before, ...lines].join('\n')}\n`);
}
