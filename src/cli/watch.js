// `centaur watch`: the refined second terminal. It stands beside a Claude Code terminal and tells what
// the session is doing at the size a person can follow: the prompt, each intention once work starts under
// it, a check that passed or failed, a call for the human, subagents and runs, what the human queued, and
// the report that hands the turn back. One line at the bottom stays live: the state, the intention, the tool
// running now. It reads the same transcripts as the tower, through the same index, and writes nothing.
// What to show is decided in src/core/feed.js; src/cli/lines.js and web/js/words.js word it; the screen of
// src/cli/tty/screen.js draws it: the live line is its footer, one row under the last line with the cursor resting
// on an empty row below it, redrawn in place and after a resize, so no terminal leaves a piece of it behind.
// A request the tower waits on is not in any file this watch reads (D30); the tower's glance (glance.json) says
// which session waits, by which rule, until when — that much is shown, and decided at the tower. A session it names
// waits on the human for as long as the glance says so, in the header, the live line and the counts: the cockpit's rule
// (src/cli/cockpit/footer.js waitingOf), so the two terminals tell one story beside the approval (D46). A stop the
// human asked for lives only in the tower's memory too (D85): the glance carries each session's as its detail has it,
// and a followed session's is told from there — each step once, and once that it is not reaching the session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Index } from '../store/index.js';
import { State } from '../store/state.js';
import { Desk } from '../store/desk.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { newMemory, observe, liveOf, liveCountsKey } from '../core/feed.js';
import { isWithin } from '../core/text.js';
import { writeDemo, startPulse } from '../demo/scenarios.js';
import { t, tOr, setLang } from '../../web/js/i18n.js';
import { liveLine, stateLabel, sinceWords, dur, ago, signalWords, waitingWord, STATE_STYLE, STATE_GLYPH, TAG_STYLES } from '../../web/js/words.js';
import { wrapGroups } from './groups.js';
import { readGlance } from '../store/glance.js';
import { glanceStopOf, glanceKind } from '../core/fleet.js';
import { linesOf, viewOf, clockMovesAgents } from './lines.js';
import { UsageError } from './args.js';
import { remember, KNOWN_MAX } from './cockpit/commands.js';
import { fit, cells } from './term.js';
import { createScreen } from './tty/screen.js';
import { waitingOf, besideContext } from './cockpit/footer.js';
import { projectsOf, projectsHolding, readingOf, megabytes } from './scope.js';
import { autoContinueReader } from '../store/claudeSettings.js';

const TICK_MS = 1000;
/** A session in scope that is neither live nor this recent is not followed (the latest one of the folder always is). */
const RECENT_MS = 12 * 3_600_000;
/** Where a line is cut when no terminal says how wide it is (a pipe, a file). */
const WIDE_LINE = 200;
/** How often a session this watch does not follow is looked at again only for the clock (a wait can begin in silence). */
const OTHERS_EVERY = 10;
/**
 * A session whose detail holds a subagent at work by its own transcript is read again this often though nothing changed:
 * such a subagent goes quiet by the clock alone (no record; src/store/index.js agentState), and the row still counts a
 * quiet background subagent as at work, so only the detail says it (feed.js tellAgents). One with no transcript is not
 * read again for it (lines.js clockMovesAgents). The cockpit reads by the same rule (cockpit/app.js).
 */
const AT_WORK_EVERY_MS = 10_000;

/**
 * The folder a watch stands in: an absolute one as it was written, a relative one resolved from `here`, and `here` when
 * none is given. Claude Code names a project folder after a session's cwd as it wrote it (docs/GROUND-TRUTH.md §1), so
 * an absolute folder is not resolved again: on Windows that would add a drive to '/work/shop-api' and name another
 * project.
 * @param {string|undefined} given @param {{pathMod?:typeof path, here?:()=>string}} [o]
 */
export function watchFolder(given, { pathMod = path, here = () => process.cwd() } = {}) {
  if (given == null || given === '') return here();
  return pathMod.isAbsolute(given) ? String(given) : pathMod.resolve(here(), given);
}

/**
 * Starts watching. Resolves once the first look has been printed; with `once`, after it, having stopped.
 * @param {{root?:string[], home?:string, days?:string|number, session?:string, all?:boolean, demo?:boolean, once?:boolean,
 *          checks?:'proof'|'all', lang?:string, color?:boolean, bell?:boolean, cwd?:string, out?:NodeJS.WriteStream,
 *          now?:()=>number, onStop?:(stop:()=>Promise<void>)=>void, screen?:typeof createScreen}} opts
 *   screen: what draws (tests wrap createScreen to see what was printed)
 */
/** An answer request's kind in the watch's words (D91), by an explicit map: no key is built. */
const KIND_WORD = { question: 'f.ans.kind.question', plan: 'f.ans.kind.plan', permission: 'f.ans.kind.permission' };
/**
 * The live line's head: how many wait, and the first named by its rule — or, for a request answered from the tower, by its
 * kind. Gate requests alone are approvals, as before answering; a list with any request answered from the tower is counted
 * as requests waiting, so a question or a plan is never counted as an approval (K9, N1).
 */
export function waitsHead(list) {
  const kindOf = (w) => (w?.kind && Object.hasOwn(KIND_WORD, w.kind) ? w.kind : null);
  if (!list.some((w) => kindOf(w))) return t('ck.w.waits', { n: list.length, rule: list[0].rule });
  const first = kindOf(list[0]);
  return t('ck.w.waits.ask', { n: list.length, what: first ? t(KIND_WORD[first]) : list[0].rule });
}

export async function runWatch(opts = {}) {
  setLang(opts.lang ?? process.env.CENTAUR_LANG ?? 'ko');
  if (opts.checks !== undefined && opts.checks !== 'proof' && opts.checks !== 'all') throw new UsageError(`option --checks takes proof or all, not "${opts.checks}"`);
  const out = opts.out ?? process.stdout;
  const now = opts.now ?? Date.now;
  const live = !!out.isTTY && !opts.once;
  const color = opts.color ?? (!!out.isTTY && !process.env.NO_COLOR);
  const bell = opts.bell !== false && live;
  const depth = opts.all ? 'turn' : 'phase';
  const checks = opts.checks ?? 'proof';
  const cwd = watchFolder(opts.cwd);

  let roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot()];
  let home = path.resolve(opts.home ?? centaurHome());
  let scratch = null;
  let stopPulse = () => {};
  let timer = null;
  let stopped = false;
  let stopping = null;
  let gone = false;            // the reader went away (EPIPE): nothing more is written
  let pinned = opts.session ?? null;
  // Without a terminal (a pipe, a file, --once) lines are printed one after another, each cut where a terminal of the
  // width would cut it (WIDE_LINE with no width), and no line is redrawn.
  const target = live ? out : {
    isTTY: false, columns: out.isTTY && out.columns > 0 ? out.columns - 1 : WIDE_LINE, rows: 50,
    write: (s, cb) => (gone ? (cb?.(), true) : out.write(s, cb)), on() {}, off() {},
  };
  const screen = (opts.screen ?? createScreen)({
    out: target, now, color, footerMax: 1, wt: false, sync: 'off', cursorRow: process.env.TERM_PROGRAM === 'vscode' ? 'keep' : 'ask',
  });
  /**
   * Stops for good and leaves the terminal as it was: the live line erased, the demo's files gone. Resolves once the
   * last write has reached the terminal, so a caller that exits next does not cut it off (Windows writes a TTY
   * asynchronously). Never exits the process itself: that is the caller's to decide.
   */
  const stop = () => {
    stopping ??= (async () => {
      stopped = true;
      clearInterval(timer); stopPulse();
      // Once stopped the screen writes nothing more; to a reader that went away it writes nothing at all.
      await screen.stop();
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    })();
    return stopping;
  };
  opts.onStop?.(stop);

  let index;
  let desk;
  let state;
  try {
    let extra = {};
    if (opts.demo) {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-watch-'));
      roots = [path.join(scratch, 'claude')];
      home = path.join(scratch, 'home');
      state = new State(home);
      desk = new Desk({ state });
      const demo = writeDemo(roots[0], desk, state, now());
      if (!opts.once) stopPulse = startPulse(roots[0], demo.pulse, 4000);
      if (!opts.all && !pinned) pinned = demo.pulse.id;
      extra = { isAlive: () => true, procStartOf: () => null };
      index = new Index({ roots, state, desk, recentDays: Number(opts.days ?? 30), now, ...extra });
    } else {
      state = new State(home);
      desk = new Desk({ state, readOnly: true });
      // Which project folders are read: with --all every one; with --session the ones that hold that id; else
      // this folder's and the folders under it (its worktrees) — none there, the nearest folder's above that has some,
      // short of a root (scope.js projectsOf). None found: every one, so a session that starts here later is found too.
      const projects = opts.all ? null : pinned ? projectsHolding(roots, pinned) : projectsOf(roots, cwd);
      index = new Index({ roots, state, desk, recentDays: Number(opts.days ?? 30), now, uptime: opts.uptime, projects, autoContinue: autoContinueReader() });
      // While a large read goes on, the live row says what is read rather than nothing.
      if (live) {
        const r = readingOf(roots, { now: now(), days: Number(opts.days ?? 30), projects });
        if (r.sessions) { screen.footer([[['dim', t('w.reading', { n: r.sessions, mb: megabytes(r.bytes) })]]]); await screen.flush(); }
      }
    }
    await index.scan();
  } catch (err) { await stop(); throw err; }

  // A reader that went away (`centaur watch | head`) ends the watch; it is not an error, and nothing more is written.
  out.on?.('error', (err) => { if (err?.code === 'EPIPE') { gone = true; stop(); } });
  // Every line is cut one cell short of the terminal's width, however narrow it is, by the screen: a line that fills the
  // last column wraps in some terminals. With no terminal (a pipe, a file) a line is cut at WIDE_LINE.
  const followed = new Map();          // id → { mem, key, view, live, color, label }
  /** A followed session's name: its one label (the row's: its name, else its checkout), and an id when two share one. */
  const nameOf = (id, f) => {
    const twins = [...followed.values()].filter((g) => g.label === f.label);
    return twins.length > 1 ? `${f.label ?? ''}#${id.slice(0, 4)}` : (f.label || id.slice(0, 8));
  };
  /** What a line of one session starts with when several are followed: its name. */
  const TAG_CELLS = 14;
  const tagOf = (id, f) => {
    const text = fit(nameOf(id, f), TAG_CELLS);
    return [f.color, `${text}${' '.repeat(Math.max(0, TAG_CELLS - cells(text)))} │ `];
  };
  const write = (lines) => {
    if (!lines.length || stopped) return;
    screen.print(lines);
  };
  const say = (pieces) => pieces;

  const inScope = (e, latestHere) => {
    if (pinned) return e.id === pinned || e.id.startsWith(pinned);
    if (e.stub || (e.session.lines === 0 && !e.error)) return false;
    const recent = index.registry.get(e.id)?.alive === true || now() - (e.session.lastTs ?? 0) < RECENT_MS;
    if (opts.all) return recent;
    const here = isWithin(e.session.cwd, cwd) || isWithin(e.session.cwdNow, cwd);
    return here && (recent || e.id === latestHere);
  };
  const latestOfFolder = () => {
    let best = null;
    for (const e of index.entries.values()) {
      if (e.stub || !(isWithin(e.session.cwd, cwd) || isWithin(e.session.cwdNow, cwd))) continue;
      if (!best || (e.session.lastTs ?? 0) > (best.session.lastTs ?? 0)) best = e;
    }
    return best?.id ?? null;
  };

  // Sessions this watch does not follow can still need the human: one line says which and why, when one more starts to.
  // A session waits when the tower's glance says a request waits for it — a request lives only in the tower
  // (D30), so this watch's own read-only rows cannot say it — and then it waits on that request, by its rule; else when its
  // row says so, on its top signal. Each session counts once, named by its one label, the longest wait first.
  const others = { waiting: new Set(), rows: new Map(), ticks: 0 };
  /** @returns {{label:string, why:string, since:number|null}[]|null} who waits, when one more began to; else null */
  const othersWaiting = (glanced = []) => {
    others.ticks += 1;
    const waiting = new Map();
    // The tower's glance knows every session of the fleet, this pane's projects or not: one it says waits on the
    // human is named as it names it, with its request's rule, else its signal.
    for (const s of glanced) {
      if (followed.has(String(s?.id))) continue;
      const a = (Array.isArray(s?.approvals) ? s.approvals : [])[0];
      const since = (v) => (Number.isFinite(v) ? v : null);
      // A request answered from the tower is named by its kind, as the status line names it (K9); the gate's by its rule.
      if (a) waiting.set(String(s.id), { label: String(s.label ?? ''), why: glanceKind(a) ? waitingWord({ kind: glanceKind(a) }) : `${t('sig.approval')} ${String(a.rule ?? '')}`.trim(), since: since(a.since) });
      else if (s.state === 'needs_you') waiting.set(String(s.id), { label: String(s.label ?? ''), why: s.signal?.code ? signalWords(s.signal, now()) : '', since: since(s.since) });
    }
    for (const e of index.entries.values()) {
      if (followed.has(e.id) || e.stub || (e.session.lines === 0 && !e.error)) continue;
      const reg = index.registry.get(e.id);
      if (reg?.alive !== true && now() - (e.session.lastTs ?? 0) >= RECENT_MS) continue;
      const key = `${e.session.rev}|${reg?.alive}|${reg?.status}|${reg?.updatedAt}`;
      let seen = others.rows.get(e.id);
      if (!seen || seen.key !== key || others.ticks % OTHERS_EVERY === 0) {
        const row = index.row(e);
        seen = { key, state: row.status.state, label: row.label, signal: row.attention?.[0] ?? null, since: row.status.since ?? null };
        others.rows.set(e.id, seen);
      }
      if (seen.state === 'needs_you' && !waiting.has(e.id)) waiting.set(e.id, { label: String(seen.label ?? ''), why: seen.signal ? signalWords(seen.signal, now()) : '', since: Number.isFinite(seen.since) ? seen.since : null });
    }
    for (const id of others.rows.keys()) if (!index.entries.has(id) || followed.has(id)) others.rows.delete(id);
    const more = [...waiting.keys()].some((id) => !others.waiting.has(id));
    others.waiting = new Set(waiting.keys());
    if (!more) return null;
    return [...waiting.values()].sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity) || a.label.localeCompare(b.label));
  };
  /** "⚑ 다른 세션 2개가 나를 기다림: refund-api 질문 9분 · release-cleanup 승인 대기 force-push 5분": cut from its end, never its ⚑. */
  const othersLine = (list) => [['bold yellow', `⚑ ${t('f.others', { n: list.length })}: `],
    ...list.flatMap((x, i) => [...(i ? [['dim', ' · ']] : []), ['bold', x.label], ...(x.why ? [['yellow', ` ${x.why}`]] : []),
      ...(x.since !== null && x.since <= now() ? [['dim', ` ${ago(now() - x.since)}`]] : [])])];

  // A request the tower waits on (D30): only what the tower's glance says — the session, the rule or the kind of a request
  // answered from the tower (a known word: glanceKind, K9), the times — of every session it names. A followed session's are
  // told as its own; another's count it among the others that wait.
  let waits = [];                      // [{ sid, rule, kind, since, deadline }] of followed sessions
  const waitsTold = new Set();         // at most KNOWN_MAX: a request adds one (I11)
  const glanceWaits = (sessions) => {
    const list = [];
    for (const s of sessions) {
      for (const a of Array.isArray(s.approvals) ? s.approvals : []) {
        list.push({ sid: String(s.id), rule: String(a?.rule ?? ''), kind: glanceKind(a), since: Number.isFinite(a?.since) ? a.since : null, deadline: Number.isFinite(a?.deadline) ? a.deadline : null });
      }
    }
    return list;
  };
  const untilOf = (w) => (w.deadline === null ? [] : [['dim', ' · '], w.deadline > now() ? ['yellow', t('arm.left', { t: dur(w.deadline - now()) })] : ['red', t('arm.over')]]);
  /**
   * A waiting request's line, as the attached cockpit says it from the desk's heads (D46, K9): a question or a plan waits to
   * be answered on the tower's page (ck.answer.page's account), a permission check to be decided at the tower; the gate's by
   * its rule. An explicit map: no key is built.
   */
  const WAIT_LINE = { question: 'ck.w.ask.question', plan: 'ck.w.ask.plan', permission: 'ck.w.ask.permission' };
  const waitLine = (w) => (w.kind && Object.hasOwn(WAIT_LINE, w.kind) ? t(WAIT_LINE[w.kind]) : t('ck.w.approval', { rule: w.rule }));
  /**
   * The stop the tower holds for each session its glance names (D85), held to the glance writer's rule (glanceStopOf: the
   * file can be planted). This watch's own desk is read-only and holds none, so while a fresh glance names one, it is the
   * followed session's stop (feed.js tellStop); a glance that names none, or none at all, leaves the detail's.
   */
  const glanceStops = (sessions) => {
    const stops = new Map();
    for (const s of sessions) { const stop = glanceStopOf(s?.stop); if (stop) stops.set(String(s.id), stop); }
    return stops;
  };
  const stopKey = (stop) => (stop ? [stop.id, stop.status, stop.outcome, stop.unreached, stop.awaiting, stop.agentHits, stop.appliedAt, stop.seenAt].join(',') : '');

  let firstLook = true;
  const look = async (changed = []) => {
    const latestHere = opts.all || pinned ? null : latestOfFolder();
    const lines = [];
    // A session that has not moved for RECENT_MS, and is neither the folder's latest nor the one asked for, is let go,
    // with its memory: one dim line says so. One that moves again is followed again, from its hello.
    for (const [id, f] of followed) {
      const e = index.entries.get(id);
      if (e && inScope(e, latestHere)) continue;
      if (e) lines.push(say([['dim', t('w.dropped', { label: nameOf(id, f), h: RECENT_MS / 3_600_000 })]]));
      followed.delete(id);
    }
    // The policy's own gate rules keep a wake turn they would ask about from folding, as the gate's do. Read on each
    // look: the human may add one while the watch runs.
    const { extraRules } = state.config().gate;
    for (const e of index.entries.values()) {
      if (!followed.has(e.id) && inScope(e, latestHere)) {
        followed.set(e.id, { mem: newMemory(), key: null, view: null, live: null, color: TAG_STYLES[followed.size % TAG_STYLES.length], label: index.row(e).label });
      }
    }
    const many = followed.size > 1;
    let rang = false;
    // The tower's waiting requests first: a session one is waiting for is told as waiting from its first line on.
    const glanced = readGlance(home, { now: now() })?.file?.sessions ?? [];
    const asked = glanceWaits(glanced);
    waits = asked.filter((w) => followed.has(w.sid));
    const stops = glanceStops(glanced);
    for (const [id, f] of followed) {
      const e = index.entries.get(id);
      if (!e) continue;
      const row = index.row(e);
      f.basis = row.status.basis ?? null;
      f.label = row.label;
      f.compaction = row.context?.compaction ?? null;
      const stop = stops.get(id) ?? null;
      const key = [e.session.rev, row.status.state, row.status.reason, row.status.since, row.evidence, liveCountsKey(row), row.directivesPending,
        row.attention.map((a) => `${a.code}${a.level}@${a.since}`).join(','), stopKey(stop)].join('|');
      const atWork = clockMovesAgents(f.view) && now() - (f.readAt ?? 0) >= AT_WORK_EVERY_MS;
      if (key === f.key && !changed.includes(id) && !atWork) {
        // Nothing new in the story: the live line still follows the clock and the registry.
        if (f.view) f.live = liveOf({ ...f.view, status: row.status, attention: row.attention, activity: row.activity, context: row.context });
        continue;
      }
      f.key = key;
      const d = await index.detail(id);
      if (!d) continue;
      f.readAt = now();
      const view = viewOf(d);
      if (stop) view.stop = stop;
      f.view = view; f.title = view.title;
      f.live = liveOf(view);
      const tag = many ? [tagOf(id, f)] : null;
      // The room the screen gives a line: a terminal's is one cell short of its width (tty/screen.js room()); the target
      // of --once or a pipe already is.
      const width = Math.max(20, screen.size().cols - (live ? 1 : 0) - (tag ? cells(tag[0][1]) : 0));
      let hello = false;
      for (const beat of observe(f.mem, view, { depth, checks, extraRules })) {
        // A session's first line says its state as one story tells it, and is followed by its facts (metaWords).
        if (beat.kind === 'hello') { Object.assign(beat, { state: toldOf(id, f).live.state, meta: row.meta ?? null }); hello = true; }
        if (bell && ((beat.kind === 'signal' && beat.needsYou) || ((beat.kind === 'end' || beat.kind === 'wake') && beat.yourTurn) || (beat.kind === 'approval' && beat.step === 'requested'))) rang = true;
        for (const pieces of linesOf(beat, { tag, width })) lines.push(say(pieces));
      }
      // As the watch opens on a session: what happened in it since the human last looked (sinceWords: counts only, the
      // one baseline, D65), under the latest turn it tells.
      const since = hello ? sinceWords(row.since ?? null) : null;
      if (since) for (const l of wrapGroups(since, width, { first: [['bold', t('since.h')], ['dim', ' · ']] })) lines.push(say([...(tag ?? []), ...l]));
    }
    const waiting = othersWaiting(glanced);
    if (waiting) {
      lines.push(say(othersLine(waiting)));
      if (bell) rang = true;
    }
    for (const w of waits) {
      const key = `${w.sid}|${w.since}|${w.rule}|${w.kind ?? ''}`;
      if (!remember(waitsTold, key, KNOWN_MAX)) continue;
      const f = followed.get(w.sid);
      lines.push([...(many && f ? [tagOf(w.sid, f)] : []), ['bold yellow', waitLine(w)], ...untilOf(w)]);
      if (bell) rang = true;
    }
    write(lines);
    // What is already there when the watch opens is not news: the bell rings for what begins after.
    if (rang && !stopped && !firstLook) screen.bell();
    firstLook = false;
  };

  /**
   * A followed session's live view and the basis of its state, as one story tells them: one the tower's glance says a
   * request waits for is waiting on the human — never "working" beside the approval line — by the cockpit footer's
   * rule (waitingOf: the core's approvalStatus and the signal it raises for it), from the session's earliest request.
   */
  const toldOf = (id, f) => {
    const approvals = waits.filter((w) => w.sid === id).map((w) => ({ sessionId: id, requestedAt: w.since }));
    if (!approvals.length || !f.live) return { live: f.live, basis: f.basis };
    const entry = { id, state: f.live.state, basis: f.basis, since: f.live.since };
    const m = waitingOf({ approvals, focus: id, live: f.live, fleet: { entries: [entry] } });
    return { live: m.live, basis: m.fleet.entries[0].basis };
  };
  /** A followed session's live line, its state as stateLabel() words it: an inferred one says so. */
  const liveOfF = (id, f, at) => {
    const { live: told, basis } = toldOf(id, f);
    // How far the next compaction is, beside the context's figure (compactionWords, D66), as the cockpit's row C says it.
    return besideContext([...stateLabel(told.state, basis), ...liveLine(told, at).slice(1)], f.compaction ?? null);
  };

  const drawLive = () => {
    if (!live || stopped) return;
    const at = now();
    const all = [...followed.entries()].filter(([, f]) => f.live);
    let pieces;
    const head = waits.length ? [['bold yellow', waitsHead(waits)], ...untilOf(waits[0]), ['dim', '  │  ']] : [];
    if (!all.length) pieces = [['dim', t('w.waiting.short')]];
    else if (all.length === 1) pieces = liveOfF(all[0][0], all[0][1], at);
    else {
      const order = ['needs_you', 'working', 'your_turn', 'idle'];
      const stateOf = ([id, f]) => toldOf(id, f).live.state;
      const counts = order.map((s) => [s, all.filter((x) => stateOf(x) === s).length]).filter(([, n]) => n);
      pieces = counts.flatMap(([s, n], i) => [i ? ['dim', ' · '] : '', [STATE_STYLE[s], `${STATE_GLYPH[s]} ${tOr(`state.${s}`, s)} ${n}`]]);
      const top = all.slice().sort((a, b) => order.indexOf(stateOf(a)) - order.indexOf(stateOf(b)))[0];
      const [topId, topF] = top;
      pieces.push(['dim', '  │  '], tagOf(topId, topF), ...liveOfF(topId, topF, at));
    }
    screen.footer([[...head, ...pieces]]);
  };

  await look();
  if (!followed.size) {
    const waiting = pinned ? t('w.noSession', { id: pinned }) : opts.all ? t('w.waiting.all') : t('w.waiting', { dir: cwd });
    write([say([['dim', waiting]]), ...(opts.all ? [] : [say([['dim', t('w.hint')]])])]);
  } else if (live) {
    write([say([['dim', t('w.following', { n: followed.size })]])]);
  }
  if (opts.once) {
    const many = followed.size > 1;
    for (const [id, f] of followed) if (f.live) write([say([...(many ? [tagOf(id, f)] : []), ...liveOfF(id, f, now())])]);
    await stop();
    return { stop, followed: followed.size, read: [...index.entries.keys()] };
  }
  drawLive();
  await screen.flush();
  let ticks = 0;
  let busy = false;
  timer = setInterval(async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      ticks += 1;
      const changed = await index.scan({ hotOnly: ticks % 10 !== 0 });
      // The desk's journals change without the transcripts changing: a tower running beside this watch queued,
      // delivered or held an item, or decided an approval. They are read again only when their files changed.
      const desked = desk.reread([...followed.keys()]);
      if (!stopped) await look([...new Set([...changed, ...desked])]);
    } catch (err) {
      write([say([['red', `${t('w.error')}: ${err?.message ?? err}`]])]);
    } finally {
      busy = false;
      drawLive();
    }
  }, TICK_MS);
  return { stop, followed: followed.size, read: [...index.entries.keys()] };
}
