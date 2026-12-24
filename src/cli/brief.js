// `centaur brief`: asks the assisting session (D43) about one session — or the fleet — from this terminal. Only at a
// terminal, only with assist.enabled, never over the hourly cap, one run at a time per state directory (the run lock
// the tower takes too). It prints what it would send and how it would run (size, masks, sha, model, cap, time, setting
// sources; no tools, no transcript kept), lets the human page through those exact bytes with `v`, and sends them only
// on the confirm code (src/core/keymap.js) typed by a person: there is no --yes (I12). When the code is typed it checks
// again — still on, the policy as previewed, the cap — and refuses in words if not. What comes back is framed as a
// model's opinion, with its cost (an estimate), what it cites, and the turn it was made at. Ctrl+C stops a run; so does
// a signal, which removes what the run made at once. --demo asks about generated sessions, under the real state
// directory's policy, cap and lock. The run goes with this terminal's environment, whatever config folder (`--root`) the
// session was found under: the preview says so when the session is in another account than that environment's folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { State } from '../store/state.js';
import { Desk } from '../store/desk.js';
import { Index } from '../store/index.js';
import { PilotDesk } from '../store/pilotdesk.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { AssistLog, FLEET, sessionScope } from '../store/assistlog.js';
import { writeDemo } from '../demo/scenarios.js';
import { locateClaude } from '../assist/locate.js';
import { assistOnce, maskedSession, maskedFleet, previewOf, changedSince, reachFor, killAll, STOPPED } from '../assist/run.js';
import { citationsOf } from '../core/digest.js';
import { redact } from '../core/redact.js';
import { isWithin } from '../core/text.js';
import { newKeys, ask, step, pending, keyOf } from '../core/keymap.js';
import { startInput } from './tty/input.js';
import { safe, steady, paint, cells } from './term.js';
import { t, tOr, setLang } from '../../web/js/i18n.js';
import { dur, reachLines } from '../../web/js/words.js';

const KINDS = new Set(['brief', 'decide', 'drift']);
const TICK_MS = 100;

/**
 * A text's lines, each made safe and wrapped at `cols` cells: at a space where there is one, else where it is full.
 * `even`: in the steady alphabet (term.js steady()), as a window on the alternate screen draws and measures it.
 */
export function wrap(text, cols, { even = false } = {}) {
  const out = [];
  const max = Math.max(1, Math.floor(cols));
  for (const raw of String(text ?? '').split('\n')) {
    let cur = [];                    // [character, cells]
    let width = 0;
    for (const ch of (even ? steady(raw) : safe(raw))) {
      const w = cells(ch);
      if (width + w > max && cur.length) {
        const space = cur.findLastIndex(([c], i) => c === ' ' && i > 0);
        out.push((space > 0 ? cur.slice(0, space) : cur).map(([c]) => c).join(''));
        cur = space > 0 ? cur.slice(space + 1) : [];
        width = cur.reduce((n, [, cw]) => n + cw, 0);
      }
      cur.push([ch, w]); width += w;
    }
    out.push(cur.map(([c]) => c).join(''));
  }
  return out;
}
const minutes = (ms) => `${Math.max(1, Math.ceil(ms / 60_000))}m`;

// ── what is sent and what came back, as rows: the CLI prints them, the cockpit's brief window (b) draws them ──────────
/** The facts line of a preview, from the values the preview carries (what it says is what runs). */
export function factsOf(p) {
  return t('as.preview.facts', {
    chars: Number(p?.chars ?? 0).toLocaleString('en-US'), masked: p?.masked ?? 0, sha: String(p?.sha ?? '').slice(0, 12), model: p?.model || t('as.model.default'),
    usd: Number(p?.maxUsd ?? 0).toFixed(2), sec: p?.timeoutSec ?? '', sources: p?.settingSources ?? '',
  });
}

/**
 * What a kept answer says about itself: who answered, what it cost, how long it took, its citations, its turn, its age,
 * who sent it. How long and who sent it are said in the page card's words (web/js/assist.js Answer): the interface's
 * duration ("1초 미만" below a second, words.js dur), and "보낸 이" — each left out when the record does not have it.
 */
export function metaOf(r, { model = null } = {}) {
  const out = [
    r?.model || model || t('as.model.default'),
    r?.costUsd !== null && r?.costUsd !== undefined ? t('as.frame.cost', { usd: Number(r.costUsd).toFixed(4) }) : t('as.frame.costNone'),
  ];
  if (r?.ms) out.push(dur(r.ms));
  out.push(t('as.frame.cites', { total: r?.citations?.total ?? 0, missing: r?.citations?.missing ?? 0 }));
  if (Number.isFinite(r?.basis?.turn)) out.push(t('as.frame.basis', { turn: r.basis.turn }));
  if (r?.stale?.turns > 0) out.push(t('as.frame.stale', { n: r.stale.turns }));
  if (r?.fromDisk === true) out.push(t('as.frame.fromDisk'));
  if (r?.by) out.push(t('nt.as.by', { by: r.by }));
  return out.filter(Boolean);
}

/** An answer cut at its `## ` headings: what comes before the first (title null, left out when empty), then one section per heading. */
export function sectionsOf(text) {
  const out = [{ title: null, lines: [] }];
  for (const line of String(text ?? '').split('\n')) {
    const h = /^##\s+(.*)$/.exec(line);
    if (h) out.push({ title: h[1].trim(), lines: [] });
    else out.at(-1).lines.push(line);
  }
  // Blank lines at the edges of a section say nothing.
  for (const s of out) {
    while (s.lines.length && !s.lines[0].trim()) s.lines.shift();
    while (s.lines.length && !s.lines.at(-1).trim()) s.lines.pop();
  }
  return out[0].lines.length || out.length === 1 ? out : out.slice(1);
}

/** "── title ───": a heading row `cols` cells wide at most. */
const rule = (title, cols, lead = '── ') => [['bold', `${lead}${title} `], ['dim', '─'.repeat(Math.max(0, cols - cells(steady(title)) - cells(lead) - 1))]];
/** Rows of a text under a lead, wrapped to the width — in the steady alphabet unless `even` is false (term.js safe()). */
/**
 * Facts said one after another (` · ` between them), packed into lines of at most `cols` cells: a line breaks between
 * two facts, never inside one, so "보낸 이: terminal" is not cut after its colon. Only a fact wider than a whole line is
 * left to wrap() to cut. `even` as in wrap().
 */
function packFacts(facts, cols, { even = true } = {}) {
  const max = Math.max(1, Math.floor(cols));
  const width = (s) => [...(even ? steady(s) : safe(s))].reduce((n, ch) => n + cells(ch), 0);
  const lines = [];
  let cur = '';
  for (const fact of facts) {
    if (!cur) { cur = fact; continue; }
    if (width(`${cur} · ${fact}`) <= max) { cur = `${cur} · ${fact}`; continue; }
    lines.push(width(`${cur} ·`) <= max ? `${cur} ·` : cur);
    cur = fact;
  }
  if (cur) lines.push(cur);
  return lines;
}
const noted = (style, text, cols, lead = '', even = true) => wrap(text, Math.max(1, cols - cells(lead)), { even }).map((line) => ({ pieces: [['dim', lead], [style, line]] }));

/**
 * A preview as rows `{ pieces }`, for a window `cols` cells wide: a row takes at most cols − 1.
 * @param {object} p the tower's preview (routes/assist.js): its own values, never the cockpit's
 */
export function previewRows(p, { cols }) {
  const w = Math.max(8, cols - 1);
  const used = Number.isFinite(p?.maxRunsPerHour) && Number.isFinite(p?.runsLeft) ? Math.max(0, p.maxRunsPerHour - p.runsLeft) : null;
  const rows = [{ pieces: rule(t('as.preview.title', { kind: tOr(`as.kind.${p?.kind}`, String(p?.kind ?? '')) }), w) }];
  if (Number.isFinite(p?.basis?.turn)) rows.push({ pieces: [['dim', t('as.frame.basis', { turn: p.basis.turn })]] });
  rows.push(...noted('', factsOf(p), w));
  rows.push(...noted('bold', t('as.preview.none'), w));
  rows.push(...noted('dim', `${t('as.preview.to')}${used === null ? '' : ` · ${t('as.preview.used', { used, max: p.maxRunsPerHour })}`}`, w));
  // Which accounts the digest holds and whose login the run goes under, where that is not the sessions' own (D43).
  for (const line of reachLines(p?.reach)) rows.push(...noted('', line, w));
  if (p?.claude === false) rows.push(...noted('red', t('as.cli.noClaude'), w));
  return rows;
}

/**
 * An answer as rows `{ pieces, id? }`, a row at most cols − 1 cells, framed as what it is (an opinion, not evidence). Its
 * `## ` sections are folded unless `open` has their index; a section's heading row carries `id` (`s<index>`) for a window
 * to select. `even`: in the steady alphabet, as a window on the alternate screen draws and measures it; `centaur brief`
 * prints into scrollback, where nothing is measured after it, and passes false — what safe() lets through (Thai, Arabic…)
 * is printed as written, a control character still by its code point.
 * @param {object} r a kept answer (routes/assist.js) · @param {{cols:number, open?:Set<number>, model?:string|null, even?:boolean}} o
 */
export function answerRows(r, { cols, open = new Set(), model = null, even = true }) {
  const w = Math.max(8, cols - 1);
  const say = (style, text, lead) => noted(style, text, w, lead, even);
  const rows = [{ pieces: rule(t('as.frame.head'), w, '┌─ ') }];
  if (r?.error) {
    rows.push(...say('red', tOr(`as.err.${r.error}`, String(r.error)), '│ '));
    if (r.stderrHead) rows.push(...say('dim', r.stderrHead, '│ '));
  }
  const text = typeof r?.text === 'string' ? r.text : '';
  if (!text.trim() && !r?.error) rows.push(...say('dim', t('ov.br.empty'), '│ '));
  if (text.trim()) {
    sectionsOf(text).forEach((s, i) => {
      if (s.title === null) { for (const line of s.lines) rows.push(...say('', line, '│ ')); return; }
      const shown = open.has(i);
      rows.push({ id: `s${i}`, pieces: [['dim', '│ '], ['bold', `${shown ? '▾' : '▸'} ${even ? steady(s.title) : safe(s.title)}`], ['dim', shown ? '' : ` · ${t('ov.br.fold', { n: s.lines.length })}`]] });
      if (shown) for (const line of s.lines) rows.push(...say('', line, '│   '));
    });
  }
  for (const line of packFacts(metaOf(r, { model }), w - cells('└─ '), { even })) rows.push(...say('dim', line, '└─ '));
  return rows;
}
/** What went wrong, in a line that may be shown: masked, short. */
const why = (err) => redact(String(err?.message ?? err)).slice(0, 300);
/** How long the terminal is given to take its last write before it is taken for gone. */
const GIVE_BACK_MS = 1000;

/**
 * @param {{session?:string, fleet?:boolean, kind?:string, ask?:string, lang?:string, root?:string[], home?:string, days?:string,
 *          demo?:boolean, color?:boolean, inp?:NodeJS.ReadStream, out?:NodeJS.WriteStream, err?:NodeJS.WriteStream,
 *          now?:()=>number, env?:object, cwd?:string, onStop?:(stop:()=>Promise<void>)=>void}} opts
 * @returns {Promise<number>} the exit code: 0 an answer was shown · 1 cancelled, stopped or failed · 2 refused
 */
export async function runBrief(opts = {}) {
  const env = opts.env ?? process.env;
  setLang(opts.lang ?? env.CENTAUR_LANG ?? 'ko');
  const inp = opts.inp ?? process.stdin;
  const out = opts.out ?? process.stdout;
  const errOut = opts.err ?? process.stderr;
  const now = opts.now ?? Date.now;
  // A terminal that went away (EIO): what is written to it is dropped, and nothing about it ends the process.
  const gone = () => {};
  const streams = [...new Set([inp, out, errOut])].filter((s) => typeof s?.on === 'function');
  for (const s of streams) s.on('error', gone);
  const write = (stream, text) => { try { stream.write(text); } catch { /* gone */ } };
  try {
    return await brief({ ...opts, env, inp, out, errOut, now, write });
  } finally {
    for (const s of streams) s.removeListener('error', gone);
  }
}

async function brief(opts) {
  const { env, inp, out, errOut, now, write } = opts;
  const refuse = (text) => { write(errOut, `centaur brief: ${safe(text)}\n`); return 2; };
  if (!inp.isTTY || !out.isTTY) return refuse(t('as.cli.tty'));
  const kind = opts.fleet ? 'fleet' : (opts.kind ?? 'brief');
  if (kind !== 'fleet' && !KINDS.has(kind)) return refuse(t('as.cli.kind'));
  const color = opts.color ?? !env.NO_COLOR;
  const cols = () => Math.max(20, (out.columns || 100) - 1);
  const say = (pieces) => write(out, `${paint(pieces, { color, cols: cols() })}\n`);
  // A sentence a person must read whole (what it sends, where, what it cost) is wrapped, never cut.
  const note = (style, text, lead = '') => { for (const line of wrap(text, cols() - cells(lead))) say([['dim', lead], [style, line]]); };

  let roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot(env)];
  // The state directory in use: its policy, its hourly cap and count, its run lock, and where a run's own directory
  // goes (the assisting session is told it, CENTAUR_HOME). A demo reads generated sessions and a desk of its own from
  // a scratch directory, and keeps its answers there; all the rest is still this state directory's.
  const home = path.resolve(opts.home ?? centaurHome(env));
  let scratch = null;
  let input = null;
  let ac = null;
  const cleanup = async () => {
    ac?.abort();
    // The scratch goes first: nothing the terminal does may keep it.
    if (scratch) { try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); } catch { /* left in the temp folder */ } scratch = null; }
    const was = input;
    input = null;
    if (was) {
      let timer = null;
      try { await Promise.race([was.stop(), new Promise((r) => { timer = setTimeout(r, GIVE_BACK_MS); timer.unref?.(); })]); } catch { /* the terminal went away */ } finally { clearTimeout(timer); }
    }
  };
  // A signal (bin/centaur.js) ends it whatever it is doing: a run is stopped — what it made is removed and its record
  // kept, at once (killAll) — and the terminal is given back.
  let finish = null;
  opts.onStop?.(() => {
    ac?.abort(STOPPED);
    killAll();
    return finish ? finish(1) : cleanup();
  });
  try {
    const state = new State(home, now);
    // Refused before any session or journal is read.
    const policyNow = () => state.config().assist ?? {};
    // Taken before the policy is read: any change to the policy file after it (a write, a rename over it, its permissions)
    // makes the preview stale, whatever it changed.
    const stamp = state.configStamp();
    const policy = policyNow();
    if (policy.enabled !== true) return refuse(t('as.cli.off', { file: state.configFile() }));
    const runs = new AssistLog(home);
    const count = () => runs.runsSince(now());
    let used;
    try { used = count(); } catch (err) { if (err?.code === 'assist_unreadable') return refuse(t('as.cli.unreadable', { file: err.file })); throw err; }
    if (used.length >= policy.maxRunsPerHour) return refuse(t('as.cli.rate', { n: policy.maxRunsPerHour, wait: minutes(Math.min(...used) + 3_600_000 - now()) }));
    const claude = locateClaude({ env });
    if (!claude) return refuse(t('as.cli.noClaude'));
    let desk;
    let extra = {};
    let pick = opts.session ?? null;
    let answers = runs;
    if (opts.demo) {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-brief-'));
      roots = [path.join(scratch, 'claude')];
      const demoHome = path.join(scratch, 'home');
      fs.mkdirSync(demoHome, { recursive: true, mode: 0o700 });
      const demoState = new State(demoHome, now);
      desk = new Desk({ state: demoState, clock: now });
      const demo = writeDemo(roots[0], desk, demoState, now());
      pick ??= demo.pulse.id;
      extra = { state: demoState, isAlive: () => true, procStartOf: () => null };
      answers = new AssistLog(demoHome);
      note('yellow', t('as.cli.demo', { file: state.configFile() }));
    }
    if (!desk) {
      // What the human left (north star, queued directives, decisions) as the tower holds it, read and never taken over.
      desk = new Desk({ state, clock: now, readOnly: true });
      desk.reread?.();
    }

    // The accounts as the tower's desk knows them (each a config folder read, with the name a person declared), read and
    // never written: each session the masked index reads says its account, and the preview says where the run goes.
    const accounts = new PilotDesk({ state, roots, clock: now, readOnly: true });
    const source = { roots, state, desk, now, recentDays: Number(opts.days ?? 30), partitionFor: (root) => accounts.partitionFor(root), ...extra };
    let id = null;
    let detail;
    if (kind === 'fleet') detail = await maskedFleet(source);
    else {
      if (!pick) {
        // This folder's latest session, as `centaur watch` follows it.
        const index = new Index({ ...source });
        await index.scan();
        const cwd = path.resolve(opts.cwd ?? process.cwd());
        let best = null;
        for (const e of index.entries.values()) {
          if (e.stub || !(isWithin(e.session.cwd, cwd) || isWithin(e.session.cwdNow, cwd))) continue;
          if (!best || (e.session.lastTs ?? 0) > (best.session.lastTs ?? 0)) best = e;
        }
        if (!best) return refuse(t('as.cli.noSession'));
        pick = best.id;
      }
      detail = await maskedSession({ ...source, id: pick });
      if (!detail) return refuse(t('as.cli.unknown', { id: pick }));
      id = detail.id;
    }
    const reach = reachFor({ detail, kind, accounts: accounts.partitions(), env });
    const preview = previewOf({ detail, kind, ask: opts.ask ?? '', lang: opts.lang ?? env.CENTAUR_LANG ?? 'ko', now: now(), policy, reach });
    const { run } = preview;

    // What would be sent, before anything is: the brief window's rows (previewRows), the session named under the title.
    const shownRows = previewRows({
      ...preview, basis: id ? preview.basis : null, timeoutSec: run.timeoutSec, settingSources: run.settingSources,
      maxRunsPerHour: policy.maxRunsPerHour, runsLeft: policy.maxRunsPerHour - used.length,
    }, { cols: cols() + 1 });
    if (id) shownRows.splice(1, 0, { pieces: [['bold', detail.project ?? ''], ['dim', `  ${id}`]] });
    for (const row of shownRows) say(row.pieces);
    note('dim', t('as.preview.keys'));

    return await new Promise((resolve) => {
      let keys = newKeys();
      let mode = 'confirm';          // confirm · menu · page · running
      let codeShown = false;
      let page = null;               // { lines, at }
      let ticker = null;
      let settled = false;
      const end = async (code) => {
        if (settled) return;
        settled = true;
        clearInterval(ticker);
        await cleanup();
        resolve(code);
      };
      finish = end;
      const openConfirm = () => {
        keys = ask(newKeys(), 'brief', { now: now() }).s;
        mode = 'confirm';
        codeShown = false;
        say([['dim', t('as.confirm.wait')]]);
      };
      const showPage = () => {
        const rows = Math.max(5, (out.rows || 24) - 2);
        const slice = page.lines.slice(page.at, page.at + rows);
        for (const line of slice) write(out, `${line}\n`);
        page.at += rows;
        say([['dim', page.at >= page.lines.length ? t('as.page.end') : t('as.page.more')]]);
      };
      /** Refused when the code was typed: in words, nothing sent, nothing counted. */
      const refuseNow = async (text) => { refuse(text); await end(2); };
      /** Checks again what the preview was shown under, takes the run lock, counts the run, runs it, shows the answer. */
      const send = async () => {
        mode = 'running';
        let lock = null;
        try {
          const fresh = policyNow();
          if (fresh.enabled !== true) { await refuseNow(t('as.cli.off', { file: state.configFile() })); return; }
          const changed = changedSince(run, fresh);
          if (changed.length) { await refuseNow(t('as.cli.changed', { keys: changed.map((k) => `assist.${k}`).join(', ') })); return; }
          if (state.configStamp() !== stamp) { await refuseNow(t('as.cli.rewritten', { file: state.configFile() })); return; }
          try { lock = runs.lock(now()); } catch (err) {
            if (err?.code === 'assist_lock_elsewhere') { await refuseNow(t('as.cli.busyForeign', { file: err.file })); return; }
            if (err?.code === 'assist_busy') { await refuseNow(t('as.cli.busy')); return; }
            throw err;
          }
          // Counted and noted under the lock: no other process counts between the two.
          let usedNow;
          try { usedNow = count(); } catch (err) { if (err?.code === 'assist_unreadable') { lock.release(); await refuseNow(t('as.cli.unreadable', { file: err.file })); return; } throw err; }
          if (usedNow.length >= fresh.maxRunsPerHour) { lock.release(); await refuseNow(t('as.cli.rate', { n: fresh.maxRunsPerHour, wait: minutes(Math.min(...usedNow) + 3_600_000 - now()) })); return; }
          runs.noteRun(now());
          await go(fresh, lock);
        } catch (err) {
          lock?.release();
          if (settled) return;
          write(out, '\r\u001b[2K');
          note('red', t('as.err.send', { why: why(err) }));
          await end(1);
        }
      };
      const go = async (fresh, lock) => {
        ac = new AbortController();
        const t0 = Date.now();
        const going = () => `\r\u001b[2K${paint([['dim', t('as.run.going', { sec: Math.round((Date.now() - t0) / 1000) })]], { color, cols: cols() })}`;
        write(out, going());
        const spin = setInterval(() => write(out, going()), 1000);
        // The record is kept once, however the run ends — a stop included, at once — and then the lock goes.
        let shown = null;
        const keep = (result) => {
          if (shown) return;
          const text = redact(String(result?.text ?? ''));
          shown = { result, text, citations: citationsOf(text, preview.markers) };
          try {
            answers.append(id ? sessionScope(id) : FLEET, {
              runId: randomUUID(), kind, lang: preview.lang, at: now(), model: result?.model ?? (run.model || null), costUsd: result?.costUsd ?? null, ms: result?.ms ?? null,
              text, error: result?.error ?? null, stderrHead: result?.stderrHead || null, citations: shown.citations, basis: preview.basis, sha: preview.sha, by: 'terminal',
            });
          } catch { /* the answer is shown even when it cannot be kept */ }
          lock.release();
        };
        try {
          await assistOnce({ home, stdin: preview.stdin, system: preview.system, policy: { ...fresh, ...run }, claude, env, signal: ac.signal, timeoutMs: run.timeoutSec * 1000, keep });
        } finally { clearInterval(spin); }
        if (settled) return;
        write(out, '\r\u001b[2K');
        const { result, text, citations } = shown;
        if (result.error === 'cancelled' || result.error === 'stopped') { note('yellow', t('as.run.stopped')); await end(1); return; }
        // The answer, framed as what it is, as the brief window draws it (answerRows): a failure inside the frame, every
        // `## ` section open — this is scrollback, with nothing to unfold.
        const answer = {
          model: result.model, costUsd: result.costUsd, ms: result.ms, citations, basis: id ? preview.basis : null, text,
          error: result.ok ? null : (result.error ?? 'exit'), stderrHead: result.ok ? null : (result.stderrHead || null), by: 'terminal',
        };
        // Printed as written (safe()), not in the window's steady alphabet: scrollback is not redrawn or measured after.
        for (const row of answerRows(answer, { cols: cols() + 1, open: new Set(sectionsOf(text).map((_, i) => i)), model: run.model, even: false })) say(row.pieces);
        await end(result.ok ? 0 : 1);
      };
      input = startInput({
        inp, out, now,
        onKey: (k) => {
          if (settled) return;
          const name = keyOf(k);
          if (mode === 'running') { if (name === 'C-c') ac?.abort(); return; }
          // Esc and Ctrl+C end without sending, in the pager too; q there goes back to the confirm.
          if (name === 'C-c' || name === 'escape') { say([['dim', t('as.cancelled')]]); end(1); return; }
          if (mode === 'page') {
            if (name === 'q') { mode = 'menu'; openConfirm(); return; }
            if ((name === 'space' || name === 'pagedown') && page.at < page.lines.length) showPage();
            return;
          }
          if (name === 'v' && !k.burst) {
            mode = 'page';
            page = { lines: wrap(preview.stdin, cols()), at: 0 };
            showPage();
            return;
          }
          if (mode === 'menu') { if (name === 'b' && !k.burst) openConfirm(); return; }
          const r = step(keys, k, { now: now(), mode: 'normal' });
          keys = r.s;
          if (r.out?.kind === 'act') { send(); return; }
          if (r.out?.kind === 'hint' || r.out?.kind === 'lock') { mode = 'menu'; note('yellow', t('as.confirm.cancelled')); }
        },
      });
      ticker = setInterval(() => {
        if (mode !== 'confirm') return;
        const p = pending(keys, now());
        if (!p) { mode = 'menu'; note('yellow', t('as.confirm.cancelled')); return; }
        if (p.ready && !codeShown) { codeShown = true; say([['bold yellow', t('as.confirm.code', { code: p.code })]]); }
      }, TICK_MS);
      openConfirm();
    });
  } finally {
    await cleanup();
  }
}
