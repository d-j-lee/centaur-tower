// `centaur watch`: the refined second terminal. It stands beside a Claude Code terminal and tells what
// the session is doing at the size a person can follow: the prompt, each intention once work starts under
// it, each check and its result, a call for the human, and the report that hands the turn back. One line
// at the bottom stays live: the state, the intention, the tool running now. It reads the same transcripts
// as the tower, through the same index, and writes nothing. What to show is decided in src/core/feed.js;
// this file only words it (web/js/i18n.js) and draws it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Index } from '../store/index.js';
import { State } from '../store/state.js';
import { Desk } from '../store/desk.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { newMemory, observe, liveOf } from '../core/feed.js';
import { isWithin } from '../core/text.js';
import { writeDemo, startPulse } from '../demo/scenarios.js';
import { t, tOr, setLang } from '../../web/js/i18n.js';
import { paint, fit, cells } from './term.js';

const TICK_MS = 1000;
/** A session in scope that is neither live nor this recent is not followed (the latest one of the folder always is). */
const RECENT_MS = 12 * 3_600_000;
const STATE_STYLE = { working: 'green', needs_you: 'bold yellow', your_turn: 'bold cyan', idle: 'dim' };
const STATE_GLYPH = { working: '●', needs_you: '⚑', your_turn: '◆', idle: '○' };
const EVIDENCE_STYLE = { verified: 'green', failing: 'red', stale: 'yellow', none: 'yellow', unclear: 'yellow', na: 'dim' };
const TAG_STYLES = ['cyan', 'magenta', 'blue', 'green', 'yellow'];
const INDENT = '        ';
/** Where a line is cut when no terminal says how wide it is (a pipe, a file). */
const WIDE_LINE = 200;

/** "38초", "2분 10초", "1시간 4분" — as the interface says it. */
export function dur(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 1) return t('t.lt1s');
  if (s < 60) return t('t.s', { n: s });
  if (s < 3600) return t('t.ms', { m: Math.floor(s / 60), s: s % 60 });
  return t('t.hm', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}

/** How long ago, roughly: "40초", "26분", "3시간", "2일". */
export function ago(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return t('t.s', { n: s });
  if (s < 3600) return t('t.m', { n: Math.floor(s / 60) });
  if (s < 86400) return t('t.h', { n: Math.floor(s / 3600) });
  return t('t.d', { n: Math.floor(s / 86400) });
}

/** Local wall-clock time of a record: "14:02". */
export function hhmm(ts) {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '     ';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The work of a phase in one phrase: "탐색 6 · 편집 2 (pay.js, refund.js) · 실행 3 (오류 1)". */
function workOf(steps) {
  const by = new Map();
  for (const s of steps) {
    const g = by.get(s.cls) ?? { count: 0, errors: 0, labels: [], more: 0 };
    g.count += s.count; g.errors += s.errors; g.more += s.more ?? 0;
    for (const l of s.labels ?? []) if (!g.labels.includes(l)) g.labels.push(l);
    by.set(s.cls, g);
  }
  return [...by].map(([cls, g]) => {
    let text = `${tOr(`cls.${cls}`, cls)} ${g.count}`;
    if (cls === 'edit' && g.labels.length) text += ` (${g.labels.slice(0, 3).join(', ')}${g.labels.length > 3 || g.more ? ' …' : ''})`;
    if (g.errors) text += ` (${t('turn.errors', { n: g.errors })})`;
    return text;
  }).join(' · ');
}

const categoryOf = (c) => tOr(`cat.${c}`, c);

/**
 * The lines of one beat, each a list of pieces for paint(). Words come from the interface's strings.
 * @returns {(string|[string,string])[][]}
 */
export function linesOf(beat) {
  const time = ['dim', hhmm(beat.ts)];
  switch (beat.kind) {
    case 'hello': {
      const head = [['bold', `━━ ${beat.title ?? beat.sid.slice(0, 8)}`]];
      const where = [beat.project, beat.branch].filter(Boolean).join(' · ');
      if (where) head.push(['dim', `  ${where}`]);
      head.push(['dim', ' · '], [STATE_STYLE[beat.state] ?? '', tOr(`state.${beat.state}`, beat.state)]);
      const lines = [head];
      // The north star is told when it is more than the title: a pin, or an intention restated since.
      const title = String(beat.title ?? '').replace(/…$/, '');
      const north = String(beat.northStar ?? '').replace(/…$/, '');
      if (north && !north.startsWith(title) && !title.startsWith(north)) lines.push([['dim', `   ${t('deck.north')}  ${beat.northStar}`]]);
      return lines;
    }
    case 'turn':
      if (beat.continued) return [[time, ['dim', ` ▍${t('turn.continued')}`]]];
      if (!beat.human) return [[time, ['dim', ` ▍${tOr(`turn.wake.${beat.wake}`, beat.prompt ?? '')}`]]];
      return [[time, ' ', ['bold', `▍${t('w.you')}`], '  ', ['bold', beat.prompt ?? '']]];
    case 'phase':
      if (beat.src === 'steer') return [[time, ' ', ['bold', `▍${t('w.steer')}`], '  ', ['bold', beat.title ?? '']]];
      if (beat.src === 'compact') return [[time, ['dim', `   ⋯ ${beat.preTokens ? t('phase.compact', { n: beat.preTokens.toLocaleString() }) : t('phase.compact.plain')}`]]];
      return [[time, '   ', ['cyan', '▸'], ' ', beat.title ?? '']];
    case 'done': {
      const took = dur(beat.ms);
      return [[['dim', `${INDENT}${workOf(beat.steps)}${took ? ` · ${took}` : ''}`]]];
    }
    case 'skipped':
      return [[['dim', `   … ${t('w.skipped', { n: beat.n })}`]]];
    case 'check': {
      const what = categoryOf(beat.category);
      const who = beat.agent ? `${t('w.agent')} · ` : '';
      const took = dur(beat.ms);
      if (beat.elsewhere) return [[time, ['dim', `   · ${who}${what} (${t('w.elsewhere')})  ${beat.cmd}`]]];
      const cmd = beat.cmd + (beat.more ? ' …' : '');
      // A check whose exit status was hidden (a pipe, `|| true`) proved nothing: it is told, quietly.
      if (beat.outcome !== 'pass' && beat.outcome !== 'fail') return [[time, ['dim', `   · ${who}${t('w.masked', { what })}  ${cmd}`]]];
      const [style, glyph, label] = beat.outcome === 'pass' ? ['green', '✓', t('w.pass', { what })] : ['red', '✗', t('w.fail', { what })];
      return [[time, '   ', [style, glyph], ' ', [style, `${who}${label}`], '  ', cmd, ['dim', took ? `  ${took}` : '']]];
    }
    case 'signal': {
      if (beat.needsYou) {
        return [[time, ' ', ['bold yellow', `⚑ ${t('state.needs_you')} · ${tOr(`sig.${beat.code}`, beat.code)}`], ['yellow', beat.text ? ` — ${beat.text}` : '']]];
      }
      const label = tOr(`sig.${beat.code}`, beat.code, { n: beat.n ?? '' });
      return [[time, ' ', [beat.level >= 2 ? 'red' : 'yellow', `⚠ ${label}`], beat.text ? ` — ${beat.text}` : '']];
    }
    case 'end': {
      const lines = [];
      const head = beat.state === 'interrupted' ? ['yellow', `◆ ${t('turn.state.interrupted')}`]
        : beat.failed ? ['red', `◆ ${t('w.failed')}`] : ['bold cyan', `◆ ${t('w.report')}`];
      lines.push([time, ' ', head, '  ', beat.report ?? ['dim', t('w.noReport')]]);
      const facts = [];
      const st = beat.stats ?? {};
      if (st.files) facts.push(t('turn.files', { n: st.files }));
      if (st.tools) facts.push(t('turn.tools', { n: st.tools }));
      if (st.errors) facts.push(t('turn.errors', { n: st.errors }));
      if (beat.ms) facts.push(dur(beat.ms));
      const ev = beat.evidence;
      const line = [['dim', INDENT]];
      if (ev && ev.state !== 'na') {
        line.push([EVIDENCE_STYLE[ev.state] ?? '', tOr(`ev.${ev.state}`, ev.state)]);
        if (ev.last && ev.state !== 'none') line.push(['dim', ` (${categoryOf(ev.last.category)}: ${ev.last.cmd})`]);
        if ((ev.state === 'stale' || ev.state === 'none') && ev.editsAfter) line.push(['dim', ` · ${t('ev.editsAfter', { n: ev.editsAfter })}`]);
        if (facts.length) line.push(['dim', ' · ']);
      }
      if (facts.length) line.push(['dim', facts.join(' · ')]);
      if (line.length > 1) lines.push(line);
      if (beat.yourTurn) lines.push([['bold cyan', `──── ${t('state.your_turn')} ────`]]);
      return lines;
    }
    default:
      return [];
  }
}

/** The live line for one session: "● 작업 중 3분 12초 · ▸ 빌드를 확인합니다 · Bash npm run build 12초 · 수정 후 미검증 · 컨텍스트 64%". */
export function liveLine(live, now) {
  const pieces = [[STATE_STYLE[live.state] ?? '', `${STATE_GLYPH[live.state] ?? '·'} ${tOr(`state.${live.state}`, live.state)}`]];
  // Working: how long the turn has run. Otherwise: how long it has been so, roughly.
  const took = live.state === 'working' ? (typeof live.turnStart === 'number' ? dur(now - live.turnStart) : '') : (typeof live.since === 'number' ? ago(now - live.since) : '');
  if (took) pieces.push(['dim', ` ${took}`]);
  if (live.signal && live.state === 'needs_you') pieces.push(' · ', ['yellow', `${tOr(`sig.${live.signal.code}`, live.signal.code)}${live.signal.text ? ` — ${live.signal.text}` : ''}`]);
  if (live.phase && live.state !== 'idle') pieces.push(['dim', ' · '], `▸ ${live.phase}`);
  if (live.tool && live.state === 'working') {
    const running = typeof live.tool.since === 'number' && live.tool.since > 0 ? dur(now - live.tool.since) : '';
    pieces.push(['dim', ' · '], `${live.tool.name} ${live.tool.label ?? ''}`.trim(), ['dim', running ? ` ${running}` : '']);
  }
  if (live.evidence && live.evidence !== 'na') pieces.push(['dim', ' · '], [EVIDENCE_STYLE[live.evidence] ?? '', tOr(`ev.${live.evidence}`, live.evidence)]);
  if (typeof live.context === 'number' && live.context > 0) pieces.push(['dim', ` · ${t('sig.context_high', { n: live.context })}`]);
  if (live.agents) pieces.push(['dim', ` · ${t('w.agents', { n: live.agents })}`]);
  return pieces;
}

/** The view feed.js reads, from what the index's detail() returns. */
export function viewOf(d) {
  const agentsRunning = (d.agents ?? []).filter((a) => a.status === 'running').length + (d.background ?? []).filter((b) => b.status === 'running').length;
  return {
    id: d.id, title: d.title, project: d.project, branch: d.branch, northStar: d.northStar, status: d.status, attention: d.attention,
    story: d.story, evidence: d.evidenceDetail, activity: d.activity, context: d.context, agentsRunning,
  };
}

/**
 * Starts watching. Resolves once the first look has been printed; with `once`, after it, having stopped.
 * @param {{root?:string[], home?:string, days?:string|number, session?:string, all?:boolean, demo?:boolean, once?:boolean,
 *          lang?:string, color?:boolean, bell?:boolean, cwd?:string, out?:NodeJS.WriteStream, now?:()=>number,
 *          onStop?:(stop:()=>Promise<void>)=>void}} opts
 */
export async function runWatch(opts = {}) {
  setLang(opts.lang ?? process.env.CENTAUR_LANG ?? 'ko');
  const out = opts.out ?? process.stdout;
  const now = opts.now ?? Date.now;
  const live = !!out.isTTY && !opts.once;
  const color = opts.color ?? (!!out.isTTY && !process.env.NO_COLOR);
  const bell = opts.bell !== false && live;
  const depth = opts.all ? 'turn' : 'phase';
  const cwd = path.resolve(opts.cwd ?? process.cwd());

  let roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot()];
  let home = path.resolve(opts.home ?? centaurHome());
  let scratch = null;
  let stopPulse = () => {};
  let timer = null;
  let liveShown = false;
  let stopped = false;
  let pinned = opts.session ?? null;
  const stop = async () => {
    stopped = true;
    clearInterval(timer); stopPulse();
    if (liveShown) out.write('\r\u001b[2K');
    liveShown = false;
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  };
  opts.onStop?.(stop);

  let index;
  try {
    let extra = {};
    let desk;
    if (opts.demo) {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-watch-'));
      roots = [path.join(scratch, 'claude')];
      home = path.join(scratch, 'home');
      const state = new State(home);
      desk = new Desk({ state });
      const demo = writeDemo(roots[0], desk, state, now());
      if (!opts.once) stopPulse = startPulse(roots[0], demo.pulse, 4000);
      if (!opts.all && !pinned) pinned = demo.pulse.id;
      extra = { isAlive: () => true, procStartOf: () => null };
      index = new Index({ roots, state, desk, recentDays: Number(opts.days ?? 30), now, ...extra });
    } else {
      const state = new State(home);
      desk = new Desk({ state, readOnly: true });
      index = new Index({ roots, state, desk, recentDays: Number(opts.days ?? 30), now });
    }
    await index.scan();
  } catch (err) { await stop(); throw err; }

  // A reader that went away (`centaur watch | head`) ends the watch; it is not an error.
  out.on?.('error', (err) => { if (err?.code === 'EPIPE') { stopped = true; stop().finally(() => process.exit(0)); } });
  const cols = () => Math.max(40, (out.columns ?? 120) - 1);
  const followed = new Map();          // id → { mem, key, view, live, color, project }
  /** What a line of one session starts with when several are followed: its project, and an id when two share one. */
  const TAG_CELLS = 14;
  const tagOf = (id, f) => {
    const twins = [...followed.entries()].filter(([, g]) => g.project === f.project);
    const name = twins.length > 1 ? `${f.project ?? ''}#${id.slice(0, 4)}` : (f.project ?? id.slice(0, 8));
    const text = fit(name, TAG_CELLS);
    return [f.color, `${text}${' '.repeat(Math.max(0, TAG_CELLS - cells(text)))} │ `];
  };
  const write = (lines) => {
    if (!lines.length || stopped) return;
    if (liveShown) { out.write('\r\u001b[2K'); liveShown = false; }
    out.write(`${lines.join('\n')}\n`);
  };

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

  const look = async (changed = []) => {
    const latestHere = opts.all || pinned ? null : latestOfFolder();
    for (const e of index.entries.values()) {
      if (!followed.has(e.id) && inScope(e, latestHere)) {
        followed.set(e.id, { mem: newMemory(), key: null, view: null, live: null, color: TAG_STYLES[followed.size % TAG_STYLES.length], project: index.projectOf(e) });
      }
    }
    const lines = [];
    const many = followed.size > 1;
    let rang = false;
    for (const [id, f] of followed) {
      const e = index.entries.get(id);
      if (!e) continue;
      const row = index.row(e);
      const key = [e.session.rev, row.status.state, row.status.reason, row.status.since, row.evidence, row.agents.running,
        row.attention.map((a) => `${a.code}${a.level}@${a.since}`).join(',')].join('|');
      if (key === f.key && !changed.includes(id)) {
        // Nothing new in the story: the live line still follows the clock and the registry.
        if (f.view) f.live = liveOf({ ...f.view, status: row.status, attention: row.attention, activity: row.activity, context: row.context });
        continue;
      }
      f.key = key;
      const d = await index.detail(id);
      if (!d) continue;
      const view = viewOf(d);
      f.view = view; f.title = view.title;
      f.live = liveOf(view);
      for (const beat of observe(f.mem, view, { depth })) {
        if (bell && ((beat.kind === 'signal' && beat.needsYou) || (beat.kind === 'end' && beat.yourTurn))) rang = true;
        const tag = many ? [tagOf(id, f)] : [];
        for (const pieces of linesOf(beat)) lines.push(paint([...tag, ...pieces], { color, cols: live ? cols() : WIDE_LINE }));
      }
    }
    write(lines);
    if (rang) out.write('\u0007');
  };

  const drawLive = () => {
    if (!live || stopped) return;
    const at = now();
    const all = [...followed.entries()].filter(([, f]) => f.live);
    let pieces;
    if (!all.length) pieces = [['dim', t('w.waiting.short')]];
    else if (all.length === 1) pieces = liveLine(all[0][1].live, at);
    else {
      const order = ['needs_you', 'working', 'your_turn', 'idle'];
      const counts = order.map((s) => [s, all.filter(([, f]) => f.live.state === s).length]).filter(([, n]) => n);
      pieces = counts.flatMap(([s, n], i) => [i ? ['dim', ' · '] : '', [STATE_STYLE[s], `${STATE_GLYPH[s]} ${tOr(`state.${s}`, s)} ${n}`]]);
      const top = all.slice().sort(([, a], [, b]) => order.indexOf(a.live.state) - order.indexOf(b.live.state))[0];
      const [topId, topF] = top;
      pieces.push(['dim', '  │  '], tagOf(topId, topF), ...liveLine(topF.live, at));
    }
    out.write(`\r\u001b[2K${paint(pieces, { color, cols: cols() })}`);
    liveShown = true;
  };

  await look();
  if (!followed.size) {
    const waiting = pinned ? t('w.noSession', { id: pinned }) : opts.all ? t('w.waiting.all') : t('w.waiting', { dir: cwd });
    write([paint([['dim', waiting]], { color }), ...(opts.all ? [] : [paint([['dim', t('w.hint')]], { color })])]);
  } else if (live) {
    write([paint([['dim', t('w.following', { n: followed.size })]], { color })]);
  }
  if (opts.once) {
    const many = followed.size > 1;
    for (const [id, f] of followed) if (f.live) write([paint([...(many ? [tagOf(id, f)] : []), ...liveLine(f.live, now())], { color, cols: WIDE_LINE })]);
    await stop();
    return { stop, followed: followed.size };
  }
  drawLive();
  let ticks = 0;
  let busy = false;
  timer = setInterval(async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      ticks += 1;
      const changed = await index.scan({ hotOnly: ticks % 10 !== 0 });
      if (!stopped) await look(changed);
    } catch (err) {
      write([paint([['red', `${t('w.error')}: ${err?.message ?? err}`]], { color })]);
    } finally {
      busy = false;
      drawLive();
    }
  }, TICK_MS);
  return { stop, followed: followed.size };
}
