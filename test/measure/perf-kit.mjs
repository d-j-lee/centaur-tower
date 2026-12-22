#!/usr/bin/env node
// The speed kit: what Centaur Tower costs on this PC without a session, and what it cost inside your own sessions.
// Run it from the folder you downloaded (Windows PowerShell 5.1 or 7, or any shell elsewhere); it needs no npm install.
//
//   node test/measure/perf-kit.mjs                          every hook the plugins register, the status line, node's start
//   node test/measure/perf-kit.mjs --tree <older folder>    the same for an older release unzipped beside this one, side by side
//   node test/measure/perf-kit.mjs --parse-debug <f> [<f>]  hook times in `claude --debug-file <f>` logs, side by side
//   node test/measure/perf-kit.mjs --sample 300             CPU and memory of Centaur, Claude Code and Defender for 300 s
//   options: --runs <n> (15) · --no-tower · --hung · --only <regexp> · --json · --keep
//
// Measuring: each command hook of each plugin of .claude-plugin/marketplace.json is started as its manifest gives it
// (exec form, no shell, as Claude Code starts it) with a realistic input on stdin, and timed from start to exit. Handlers
// that differ only in `--if <name>` are one case. The status line runs twice: node alone, and as `statusline --setup`
// writes it, in the shell Claude Code uses on this OS. Cases take turns run by run, so a busy stretch of the machine falls
// on all of them; the first run of each is shown apart (cold). Then a tower is started on 127.0.0.1, port 0, on scratch
// state, and the hooks that ask it are timed again (--no-tower skips this). --hung times a prompt hook against a tower
// record whose port accepts and never answers.
// Every child gets a scratch HOME, USERPROFILE, APPDATA, CENTAUR_HOME, CLAUDE_CONFIG_DIR and TEMP in one folder under the
// temp folder, deleted at the end (--keep leaves it). The kit never starts claude, opens no connection off this PC, reads
// none of your settings, sessions or state, and writes nothing elsewhere.
// --parse-debug reads only the `Hooks:` lines (docs/GROUND-TRUTH.md §3); of a hook's path it keeps the plugin version.
// --sample reads process names and command lines to tell roles apart and keeps only the role. What the kit prints names
// no path and no user: paste the block between the two marker lines. Exit 0: done; 1: a case or a file could not be read;
// 2: the arguments were wrong.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const KIT = 'centaur.perf-kit/1';
/** Claude Code writes a `Hooks:` line with a duration for each hook run from this version on (GROUND-TRUTH §3). */
export const HOOK_TIMES_MIN_CLAUDE = '2.1.296';
export const MARK_OPEN = '----- paste from here -----';
export const MARK_CLOSE = '----- to here -----';
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A run whose first start takes longer than this (a slow Git Bash start) is cut to a few runs. */
const SLOW_COLD_MS = 10_000;
const SLOW_RUNS = 3;
/** A hook run at least this long likely waited for something (a gated command for the human): counted apart. */
const LONG_MS = 10_000;

// ── arguments ────────────────────────────────────────────────────────────────────────────────────

/** @returns {{mode:'measure'|'debug'|'sample'|'help', runs:number, tower:boolean, hung:boolean, only:RegExp|null, json:boolean, keep:boolean, files:string[], seconds:number, tree:string|null, problem:string|null}} */
export function parseArgs(argv) {
  const o = { mode: 'measure', runs: 15, tower: true, hung: false, only: null, json: false, keep: false, files: [], seconds: 0, tree: null, problem: null };
  const fail = (why) => ({ ...o, problem: why });
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => argv[++i];
    if (a === '-h' || a === '--help') o.mode = 'help';
    else if (a === '--runs') { const n = Number(value()); if (!Number.isInteger(n) || n < 1 || n > 500) return fail('--runs takes a whole number from 1 to 500'); o.runs = n; }
    else if (a === '--no-tower') o.tower = false;
    else if (a === '--hung') o.hung = true;
    else if (a === '--json') o.json = true;
    else if (a === '--keep') o.keep = true;
    else if (a === '--only') {
      const v = value();
      if (v === undefined) return fail('--only takes a regular expression');
      try { o.only = new RegExp(v); } catch { return fail('--only takes a regular expression'); }
    } else if (a === '--tree') {
      const v = value();
      if (v === undefined || v.startsWith('--')) return fail('--tree takes the folder of an older release, unzipped');
      o.tree = v;
    } else if (a === '--parse-debug') {
      o.mode = 'debug';
      while (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) o.files.push(argv[++i]);
      if (!o.files.length) return fail('--parse-debug takes one or more debug log files');
    } else if (a === '--sample') {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 5 || n > 3600) return fail('--sample takes seconds, from 5 to 3600');
      o.mode = 'sample'; o.seconds = n;
    } else return fail(`unknown argument ${JSON.stringify(a)}`);
  }
  return o;
}

// ── what the plugins register ────────────────────────────────────────────────────────────────────

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
/** A hooks value as a manifest may give it: the object, a file holding it, or a list of such files. */
function hooksFrom(value, root) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value.hooks && typeof value.hooks === 'object' ? value.hooks : value;
  const files = typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  const out = {};
  for (const f of files) {
    let got = {};
    try { got = readJson(path.resolve(root, f)).hooks ?? {}; } catch { /* no hooks there */ }
    for (const [event, groups] of Object.entries(got)) out[event] = [...(out[event] ?? []), ...(Array.isArray(groups) ? groups : [])];
  }
  return out;
}

/**
 * Each plugin of a checkout's marketplace with its hooks: [{plugin, marketplace, root, hooks}]. A plugin's hooks are, in
 * this order, its marketplace entry's `hooks`, its plugin.json's `hooks`, else its hooks/hooks.json; each may be an object
 * or a path relative to the plugin. Reading the manifests is what lets the kit time an older release as it was.
 */
export function manifestsOf(repo = REPO) {
  const market = readJson(path.join(repo, '.claude-plugin', 'marketplace.json'));
  return (market.plugins ?? []).map((p) => {
    const source = typeof p.source === 'string' ? p.source : typeof p.source?.path === 'string' ? p.source.path : '.';
    const root = path.resolve(repo, source);
    let hooks = null;
    if (p.hooks !== undefined) hooks = hooksFrom(p.hooks, root);
    if (!hooks) {
      try { const pj = readJson(path.join(root, '.claude-plugin', 'plugin.json')); if (pj.hooks !== undefined) hooks = hooksFrom(pj.hooks, root); } catch { /* no plugin.json */ }
    }
    if (!hooks) hooks = hooksFrom('hooks/hooks.json', root);
    return { plugin: p.name, marketplace: market.name, root, hooks };
  });
}

/** The arguments without a `--if <name>` or `--if=<name>`: what tells apart handlers that only name a filter. */
export function withoutIf(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--if') { i += 1; continue; }
    if (String(args[i]).startsWith('--if=')) continue;
    out.push(args[i]);
  }
  return out;
}

/**
 * Whether a matcher lets a value through, as hooks.md "Matcher patterns" says Claude Code reads one: empty or `*` lets
 * everything through; letters, digits, `_`, `-`, spaces, `,` and `|` alone are a list of exact names; anything else is
 * an unanchored regular expression. A value the input does not give (undefined) is let through.
 */
export function matcherAccepts(matcher, value) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*' || value === undefined || value === null) return true;
  if (/^[\w\- ,|]+$/.test(matcher)) return matcher.split(/[|,]/).map((s) => s.trim()).includes(value);
  try { return new RegExp(matcher).test(value); } catch { return true; }
}

/**
 * The command hooks a set of manifests registers, one per distinct program and arguments per event and matcher group —
 * handlers that differ only in `--if <name>` are one, with how many they are (`handlers`) and how many filter (`ifs`).
 */
export function hooksOf(manifests) {
  const out = [];
  for (const m of manifests) {
    const fill = (s) => String(s).replaceAll('${CLAUDE_PLUGIN_ROOT}', m.root);
    for (const [event, groups] of Object.entries(m.hooks ?? {})) {
      for (const g of Array.isArray(groups) ? groups : []) {
        for (const h of g?.hooks ?? []) {
          if (h?.type !== 'command') continue;
          const args = Array.isArray(h.args) ? h.args.map(fill) : null;
          const at = args ? args.indexOf('hook') : -1;
          const kind = at >= 0 ? (args[at + 1] ?? event) : event;
          const key = [m.plugin, event, g.matcher ?? '', h.command, JSON.stringify(args && withoutIf(args)), !!h.async, !!h.asyncRewake].join('\0');
          const seen = out.find((x) => x.key === key);
          if (seen) { seen.handlers += 1; seen.ifs += h.if ? 1 : 0; continue; }
          out.push({
            key, plugin: m.plugin, event, kind, command: fill(h.command), args, shellForm: !args, matcher: g.matcher ?? null,
            handlers: 1, ifs: h.if ? 1 : 0, async: !!h.async, asyncRewake: !!h.asyncRewake, timeout: h.timeout ?? null,
          });
        }
      }
    }
  }
  return out;
}

/** A line about the manifests, for the report: events, handlers, the async ones, `if` filters. */
export function manifestLine(hooks) {
  const events = new Set(hooks.map((h) => h.event));
  const plugins = [...new Set(hooks.map((h) => h.plugin))];
  const count = (pick) => hooks.reduce((n, h) => n + (pick(h) ? h.handlers ?? 1 : 0), 0);
  const pre = hooks.filter((h) => h.event === 'PreToolUse');
  return `${plugins.join(' + ') || '(no plugin)'}: ${events.size} events, ${count(() => true)} command hook handler(s) (${count((h) => h.async)} async, ${count((h) => h.asyncRewake)} asyncRewake); `
    + `PreToolUse: ${pre.reduce((n, h) => n + (h.handlers ?? 1), 0)} handler(s), ${pre.reduce((n, h) => n + (h.ifs ?? 0), 0)} with "if"`;
}

// ── inputs (keys as GROUND-TRUTH §3 records them) ────────────────────────────────────────────────

const SID = '7a1c0de5-0000-4000-8000-00000000c0de';
const LAST = `${'I changed the retry loop to back off exponentially and added tests for the three edge cases. '.repeat(13)}Shall I open the pull request now?`;
const common = (ctx, event) => ({ session_id: SID, transcript_path: ctx.transcript, cwd: ctx.cwd, hook_event_name: event });
const turn = { prompt_id: 'p-000001', permission_mode: 'default', effort: 'high' };
const pre = (ctx, tool, input) => ({ ...common(ctx, 'PreToolUse'), ...turn, tool_name: tool, tool_use_id: 'toolu_01', tool_input: input });
/**
 * Stdin samples per event: a name, the value the event's matcher is tested against (`on`), and how to make it. A hook is
 * timed with each sample its matcher group lets through. An event missing here runs on the common keys alone.
 */
export const INPUTS = {
  SessionStart: [{ name: 'startup', on: 'startup', make: (c) => ({ ...common(c, 'SessionStart'), source: 'startup', model: 'claude-model' }) }],
  UserPromptSubmit: [{ name: '', make: (c) => ({ ...common(c, 'UserPromptSubmit'), ...turn, prompt: 'Now make the backoff cap configurable through the environment.' }) }],
  PreToolUse: [
    { name: 'Bash, no rule', on: 'Bash', make: (c) => pre(c, 'Bash', { command: 'npm test -- --runInBand src/payments', description: 'Run tests' }) },
    { name: 'Bash, gate rule', on: 'Bash', make: (c) => pre(c, 'Bash', { command: 'git push --force origin main' }) },
    { name: 'mcp__ tool', on: 'mcp__github__list_issues', make: (c) => pre(c, 'mcp__github__list_issues', { owner: 'acme', repo: 'shop-api' }) },
  ],
  PermissionRequest: [{ name: 'Bash', on: 'Bash', make: (c) => ({ ...common(c, 'PermissionRequest'), permission_mode: 'default', tool_name: 'Bash', tool_input: { command: 'rm -rf ./build' }, permission_suggestions: [] }) }],
  PostToolBatch: [{
    name: '2 calls',
    make: (c) => ({ ...common(c, 'PostToolBatch'), ...turn, tool_calls: [0, 1].map((k) => ({ tool_use_id: `toolu_0${k}`, tool_name: 'Bash', tool_input: { command: `npm test -- retry_${k}` }, tool_response: { stdout: 'y'.repeat(2800), stderr: '', interrupted: false } })) }),
  }],
  Notification: [{ name: 'idle_prompt', on: 'idle_prompt', make: (c) => ({ ...common(c, 'Notification'), notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }) }],
  Stop: [{ name: '', make: (c) => ({ ...common(c, 'Stop'), ...turn, stop_hook_active: false, last_assistant_message: LAST, background_tasks: [], session_crons: [] }) }],
  Interrupt: [{ name: '', make: (c) => ({ ...common(c, 'Interrupt'), source: 'user', reason: 'stop', via: 'terminal' }) }],
  StopFailure: [{ name: '', on: 'rate_limit', make: (c) => ({ ...common(c, 'StopFailure'), error: 'rate_limit' }) }],
  // An automatic compaction has no instructions: Claude Code sends null (hooks.md, PreCompact input).
  PreCompact: [{ name: 'auto', on: 'auto', make: (c) => ({ ...common(c, 'PreCompact'), trigger: 'auto', custom_instructions: null }) }],
  SessionEnd: [{ name: '', on: 'prompt_input_exit', make: (c) => ({ ...common(c, 'SessionEnd'), prompt_id: 'p-000009', reason: 'prompt_input_exit' }) }],
};
/** The events whose hooks ask a running tower: timed again with one. PostToolBatch for a release that still has it. */
const ASKING = new Set(['UserPromptSubmit', 'PreToolUse', 'Stop', 'PostToolBatch']);

/**
 * The cases for a set of hooks: one per hook and input sample its matcher lets through. `mode` 'tower' keeps the hooks
 * that ask a tower and wait for it; `tag` names an older tree (its labels start with `[tag] `).
 */
export function casesOf(hooks, { mode = 'none', tag = null } = {}) {
  const cases = [];
  const labels = new Set();
  for (const h of hooks) {
    if (h.shellForm) continue;   // a shell-form hook would need a shell: Centaur registers none
    if (mode !== 'none' && (!ASKING.has(h.event) || h.async || h.asyncRewake)) continue;
    const all = INPUTS[h.event] ?? [{ name: 'common keys only', make: (c) => common(c, h.event) }];
    const fit = all.filter((s) => matcherAccepts(h.matcher, s.on));
    const samples = fit.length ? fit : [{ ...all[0], name: `${all[0].name || 'sample'} (outside its matcher)` }];
    for (const s of samples) {
      const many = (h.handlers ?? 1) > 1 ? ` (${h.handlers} handlers${h.ifs ? `, ${h.ifs} with if` : ''})` : '';
      let label = `${tag ? `[${tag}] ` : ''}hook ${h.kind === h.event ? h.event : `${h.event} (${h.kind})`}${s.name ? `, ${s.name}` : ''}${many}`
        + `${h.async ? ' [async]' : ''}${h.asyncRewake ? ' [asyncRewake]' : ''}${h.plugin && h.plugin !== 'centaur' ? ` [${h.plugin}]` : ''}${mode !== 'none' ? ` · ${mode}` : ''}`;
      for (let n = 2; labels.has(label); n += 1) label = `${label.replace(/ #\d+$/, '')} #${n}`;
      labels.add(label);
      cases.push({ label, cmd: h.command, args: h.args, input: s.make });
    }
  }
  return cases;
}

// ── numbers ──────────────────────────────────────────────────────────────────────────────────────

const rank = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
/** First run apart; median, p90 and max over the rest (or over all when there is only one). */
export function statsOf(samples, { coldFirst = true } = {}) {
  const ok = samples.filter(Number.isFinite);
  if (!ok.length) return { n: 0, first: null, median: null, p90: null, max: null };
  const rest = (coldFirst && ok.length > 1 ? ok.slice(1) : ok).slice().sort((a, b) => a - b);
  return { n: rest.length, first: coldFirst ? ok[0] : null, median: rank(rest, 0.5), p90: rank(rest, 0.9), max: rest.at(-1) };
}
const ms = (v) => (Number.isFinite(v) ? String(Math.round(v)) : '-');

// ── the debug log ────────────────────────────────────────────────────────────────────────────────

const OUTCOME = /\s(finished with status (-?\d+)|timed out after (\d+)\s*ms|cancelled|moved to the background|failed to start|completed with status (-?\d+))(?:\s*\((\d+(?:\.\d+)?)\s*ms\))?\s*$/;
const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\s+\[[A-Z]+\]\s+/;

/**
 * One `Hooks:` line of a debug log (hooks.md "Debug hooks"; GROUND-TRUTH §3): `<ts> [DEBUG] Hooks: <Event>[:<match>]
 * [<command>] <plugin, if any> <how it ended> (<n>ms)`. Null for any other line; {unparsed:true} for a `Hooks:` line of
 * another shape, so that a change of format is counted, not lost.
 */
export function parseDebugLine(line) {
  const text = String(line).replace(/\r$/, '');
  const at = text.indexOf('Hooks: ');
  if (at < 0) return null;
  const stamp = STAMP.exec(text);
  const body = text.slice(at + 7);
  const end = OUTCOME.exec(body);
  const head = /^([A-Za-z]+)(?::([^\s[]*))?\s+\[/.exec(body);
  if (!stamp || !end || !head) return { unparsed: true };
  // The command is the bracket that opens after the event, to its matching close: a command may hold brackets.
  let depth = 0; let close = -1;
  for (let i = head[0].length - 1; i < end.index; i += 1) {
    if (body[i] === '[') depth += 1;
    else if (body[i] === ']' && --depth === 0) { close = i; break; }
  }
  if (close < 0) return { unparsed: true };
  const how = end[1];
  const outcome = how.startsWith('finished') ? 'finished' : how.startsWith('timed') ? 'timed_out' : how.startsWith('completed') ? 'completed'
    : how === 'moved to the background' ? 'background' : how === 'failed to start' ? 'failed_to_start' : 'cancelled';
  const status = end[2] ?? end[4];
  const dur = end[5] !== undefined ? Number(end[5]) : end[3] !== undefined ? Number(end[3]) : null;
  return {
    ts: Date.parse(stamp[1]), event: head[1], match: head[2] || '', command: body.slice(head[0].length, close),
    source: body.slice(close + 1, end.index).trim(), outcome, status: status === undefined ? null : Number(status), ms: dur,
  };
}

/** Which Centaur hook a command runs ('PreToolUse', 'Wait', …), 'other' when only the plugin part names Centaur, else null. */
export function centaurKind(command, source = '') {
  const m = /centaur\.js['"]?\s+hook\s+([A-Za-z]+)/.exec(String(command));
  if (m) return m[1];
  return /\bcentaur@centaur-tower\b/.test(String(source)) ? 'other' : null;
}
/** The plugin version a hook ran from (…/centaur/<version>/bin/centaur.js in the plugin cache), or null: nothing else of the path. */
export function centaurVersion(command) {
  const m = /[\\/]centaur[\\/](\d+\.\d+\.\d+(?:[-+][\w.]+)?)[\\/]bin[\\/]centaur\.js/.exec(String(command));
  return m ? m[1] : null;
}
/** A match value fit to print: a tool's name, but an MCP tool's server and name are not said. */
const matchShown = (event, match) => (/^mcp__/.test(match) ? 'mcp__…' : ['PreToolUse', 'PermissionRequest', 'SessionStart', 'Notification'].includes(event) ? match : '');
/** Total length of the union of [start, end] intervals. */
function unionMs(spans) {
  let total = 0; let reach = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (b <= reach) continue;
    total += b - Math.max(a, reach); reach = b;
  }
  return total;
}

/**
 * What a debug log says about hooks: per event and source (Centaur's, by the version it ran from, or another's), runs,
 * how they ended, blocking milliseconds and runs of ten seconds or more; per turn (a Centaur UserPromptSubmit opens
 * one), the sum and the union of Centaur's blocking runs (a line is written as its run ends, so it spans [ts - ms, ts];
 * parallel runs overlap). A command seen moved to the background is not blocking in any of its lines.
 * @param {Iterable<string>} lines @param {{name?:string, total?:number}} [o] total: the log's line count when only some lines are given
 */
export function summarizeDebug(lines, { name = 'log', total = null } = {}) {
  const runs = []; let unparsed = 0; let all = 0; let first = null; let last = null; const shapes = new Set();
  for (const line of lines) {
    all += 1;
    const s = STAMP.exec(line);
    if (s) { const t = Date.parse(s[1]); first ??= t; last = t; }
    const r = parseDebugLine(line);
    if (!r) continue;
    if (r.unparsed) { unparsed += 1; if (shapes.size < 10) shapes.add(shapeOf(line)); continue; }
    runs.push(r);
  }
  const background = new Set(runs.filter((r) => r.outcome === 'background').map((r) => r.command));
  const rows = new Map();
  const turns = []; let current = { sum: 0, spans: [], pre: 0 }; let before = null;
  for (const r of runs.sort((a, b) => a.ts - b.ts)) {
    const kind = centaurKind(r.command, r.source);
    const version = kind ? centaurVersion(r.command) : null;
    const source = kind ? (version ? `centaur ${version}` : 'centaur') : 'other';
    const blocking = !background.has(r.command) && r.outcome !== 'background' && Number.isFinite(r.ms);
    const shownMatch = matchShown(r.event, r.match);
    const shown = kind ? `${r.event}${kind !== r.event && kind !== 'other' ? ` (${kind})` : ''}${shownMatch ? `:${shownMatch}` : ''}` : r.event;
    const key = `${source}\0${shown}`;
    const row = rows.get(key) ?? { source, event: shown, runs: 0, blocking: [], long: 0, outcomes: {} };
    row.runs += 1;
    row.outcomes[r.outcome] = (row.outcomes[r.outcome] ?? 0) + 1;
    if (blocking) { row.blocking.push(r.ms); if (r.ms >= LONG_MS) row.long += 1; }
    rows.set(key, row);
    if (kind) {
      if (r.event === 'UserPromptSubmit' && kind === 'UserPromptSubmit') { if (before === null) before = current; else turns.push(current); current = { sum: 0, spans: [], pre: 0 }; }
      if (blocking) { current.sum += r.ms; current.spans.push([r.ts - r.ms, r.ts]); }
      if (r.event === 'PreToolUse') current.pre += 1;
    }
  }
  if (before === null) before = current; else turns.push(current);
  const perTurn = turns.map((t) => ({ sum: t.sum, union: unionMs(t.spans), pre: t.pre }));
  const centaurRuns = runs.filter((r) => centaurKind(r.command, r.source)).length;
  // No line names Centaur: the plugin was off, or its lines have a shape the kit does not know. The shapes say which.
  if (runs.length && !centaurRuns) for (const r of runs.slice(0, 3)) shapes.add(shapeOf(`Hooks: ${r.event}:${r.match} [${r.command}] ${r.source}`));
  return {
    name, lines: total ?? all, unparsed, shapes: [...shapes], first, last, hookRuns: runs.length, centaurRuns,
    rows: [...rows.values()].map((r) => ({ ...r, total: r.blocking.reduce((a, b) => a + b, 0), stats: statsOf(r.blocking, { coldFirst: false }) })),
    beforeFirstPrompt: unionMs(before?.spans ?? []),
    turns: perTurn.length,
    turnUnion: statsOf(perTurn.map((t) => t.union), { coldFirst: false }),
    turnSum: statsOf(perTurn.map((t) => t.sum), { coldFirst: false }),
    turnPre: statsOf(perTurn.map((t) => t.pre), { coldFirst: false }),
  };
}

/** How a log is named in the report: its file name when that is plain, else its place on the command line. */
export function logName(file, i) {
  const base = String(file).split(/[\\/]/).pop() ?? '';
  return /^[\w.-]{1,60}$/.test(base) ? base : `log ${i + 1}`;
}

/** Reads a debug log line by line (a day's log can run to hundreds of megabytes), keeping only its `Hooks:` lines and its first and last time. */
export async function readDebug(file, i = 0) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  const kept = []; let firstStamp = null; let lastStamp = null; let count = 0;
  for await (const line of rl) {
    count += 1;
    const s = STAMP.exec(line);
    if (s) { firstStamp ??= s[0]; lastStamp = s[0]; }
    if (line.includes('Hooks: ')) kept.push(line);
  }
  const lines = [...(firstStamp ? [firstStamp] : []), ...kept, ...(lastStamp ? [lastStamp] : [])];
  return summarizeDebug(lines, { name: logName(file, i), total: count });
}

/** The debug summaries as a markdown table, one column group per log. */
export function debugTable(sums) {
  const out = [];
  for (const s of sums) {
    const span = s.first && s.last ? `${new Date(s.first).toISOString().slice(0, 16)}Z–${new Date(s.last).toISOString().slice(11, 16)}Z (${Math.round((s.last - s.first) / 60000)} min)` : 'no timestamps';
    out.push(`**${s.name}**: ${s.lines} lines, ${span}; hook runs ${s.hookRuns} (Centaur ${s.centaurRuns}), unread "Hooks:" lines ${s.unparsed}; turns opened by Centaur's UserPromptSubmit ${s.turns}`);
    if (s.turns) out.push(`Centaur's blocking hook time per turn: union median ${ms(s.turnUnion.median)} ms, p90 ${ms(s.turnUnion.p90)}, max ${ms(s.turnUnion.max)} (sum median ${ms(s.turnSum.median)}); PreToolUse runs per turn median ${ms(s.turnPre.median)}, max ${ms(s.turnPre.max)}`);
    if (!s.hookRuns) out.push(`No hook lines: is Claude Code older than ${HOOK_TIMES_MIN_CLAUDE} (\`claude --version\`), or was the log written without --debug-file?`);
    else if (!s.centaurRuns) out.push('No Centaur hook ran in this log: the plugin was off for this session (or its lines have a shape the kit does not know: see the shapes).');
    if (s.shapes.length) out.push(`Line shapes the kit could not place (content masked): ${s.shapes.map((x) => `\`${x}\``).join(' · ')}`);
  }
  out.push('');
  out.push(`| source | event | ${sums.map((s) => `${s.name} runs | blocking ms total | median | p90 | max | ≥10 s | not finished`).join(' | ')} |`);
  out.push(`|---|---|${sums.map(() => '---|---|---|---|---|---|---').join('|')}|`);
  const keys = [];
  for (const s of sums) for (const r of s.rows) if (!keys.some((k) => k.source === r.source && k.event === r.event)) keys.push({ source: r.source, event: r.event });
  const centaurFirst = (k) => (k.source.startsWith('centaur') ? 0 : 1);
  keys.sort((a, b) => centaurFirst(a) - centaurFirst(b) || a.source.localeCompare(b.source) || a.event.localeCompare(b.event));
  for (const k of keys) {
    const cells = sums.map((s) => {
      const r = s.rows.find((x) => x.source === k.source && x.event === k.event);
      if (!r) return '- | - | - | - | - | - | -';
      const odd = Object.entries(r.outcomes).filter(([o]) => o !== 'finished').map(([o, n]) => `${o} ${n}`).join(', ') || '-';
      return `${r.runs} | ${ms(r.total)} | ${ms(r.stats.median)} | ${ms(r.stats.p90)} | ${ms(r.stats.max)} | ${r.long || '-'} | ${odd}`;
    });
    out.push(`| ${k.source} | ${k.event} | ${cells.join(' | ')} |`);
  }
  return out.join('\n');
}

/** Words a line shape keeps: the format's own, the hook events, Centaur's names. Every other word becomes `a`, every number 0. */
const SHAPE_WORDS = new Set(['Hooks', 'finished', 'with', 'status', 'timed', 'out', 'after', 'ms', 'cancelled', 'moved', 'to', 'the', 'background', 'failed', 'start', 'completed', 'plugin', 'from', 'centaur', 'hook', 'node', 'js', 'mcp', 'DEBUG',
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolBatch', 'Notification', 'Stop', 'SubagentStop', 'Interrupt', 'StopFailure', 'PreCompact', 'SessionEnd', 'Wait', 'Bash', 'PowerShell']);
/** A `Hooks:` line with its content masked: enough to fix the parser after a format change, nothing of the session. */
export function shapeOf(line) {
  const at = String(line).indexOf('Hooks: ');
  return String(line).slice(Math.max(0, at)).replace(/\r$/, '').replace(/[A-Za-z]+/g, (w) => (SHAPE_WORDS.has(w) ? w : 'a')).replace(/\d+/g, '0');
}

/**
 * The few sentences above the table: node's floor, what every turn waits for (the blocking hooks of UserPromptSubmit
 * and Stop), each spawn a command costs, and the status line as Claude Code starts it, with how often --setup asks.
 * `tag` reads an older tree's rows (labels `[tag] …`) instead of this release's.
 */
export function summaryOf(rows, hooks, refresh, { tag = null } = {}) {
  const prefix = tag ? `[${tag}] ` : null;
  const mine = (label) => (prefix ? label.startsWith(prefix) : !label.startsWith('['));
  const bare = (label) => (prefix ? label.slice(prefix.length) : label);
  const med = (re) => rows.find((r) => mine(r.label) && !/ · /.test(r.label) && re.test(bare(r.label)))?.median;
  const floor = med(/^node -e 0/);
  const turnHooks = hooks.filter((h) => (h.event === 'UserPromptSubmit' || (h.event === 'Stop' && h.kind === 'Stop')) && !h.async && !h.asyncRewake);
  const turn = turnHooks.map((h) => med(new RegExp(`^hook ${h.event}(?:, | \\(\\d+ handlers|$)`))).filter(Number.isFinite);
  const pretool = med(/^hook PreToolUse, Bash, no rule/);
  const status = med(/^status line, as Claude Code starts it/) ?? med(/^status line, node alone/);
  const out = [];
  if (Number.isFinite(floor)) out.push(`Node starts in ${ms(floor)} ms on this PC.`);
  if (turn.length) out.push(`Every turn waits for ${turn.length} hook run(s): ${ms(turn.reduce((a, b) => a + b, 0))} ms.`);
  if (Number.isFinite(pretool)) out.push(`Each tool call that starts the PreToolUse hook waits ${ms(pretool)} ms.`);
  if (Number.isFinite(status)) out.push(`The status line costs ${ms(status)} ms a run; ${refresh ? `--setup asks for one every ${refresh} s besides each message` : '--setup asks for one only after a message'}.`);
  return out.length && tag ? `With ${tag}: ${out.join(' ')}` : out.join(' ');
}

// ── processes ────────────────────────────────────────────────────────────────────────────────────

/** The role of a process from its name and command line; the command line itself is never kept. */
export function roleOf(name, cmdline = '') {
  const n = String(name).toLowerCase(); const c = String(cmdline ?? '');
  if (n === 'msmpeng.exe') return 'Defender (MsMpEng)';
  if (n === 'windowsterminal.exe') return 'Windows Terminal';
  if (n === 'openconsole.exe' || n === 'conhost.exe') return 'console host';
  if (n === 'claude.exe' || n === 'claude') return 'Claude Code';
  const m = /centaur\.js['"]?\s+([a-z]+)(?:\s+([A-Za-z]+))?/.exec(c);
  if (m) return m[1] === 'hook' ? `centaur hook ${m[2] ?? '?'}` : `centaur ${m[1]}`;
  if (/[\\/]@anthropic-ai[\\/]claude-code[\\/]|[\\/]claude(?:\.exe)?['"]?(?:\s|$)/i.test(c)) return 'Claude Code';
  if (n === 'bash.exe' || n === 'bash') return 'shell (bash)';
  if (n === 'pwsh.exe' || n === 'powershell.exe') return 'shell (PowerShell)';
  if (n === 'node.exe' || n === 'node') return 'node (other)';
  return null;
}

/** Per role: distinct processes seen, CPU (% of one core, from the CPU time between two looks) and memory. */
export function aggregateSamples(ticks) {
  const prev = new Map(); const roles = new Map();
  for (const tick of ticks) {
    for (const p of tick.procs) {
      const role = roleOf(p.name, p.cmd);
      if (!role) continue;
      const r = roles.get(role) ?? { role, pids: new Set(), ws: 0, priv: 0, ticks: new Map() };
      r.pids.add(p.pid);
      r.ws = Math.max(r.ws, p.ws ?? 0); r.priv = Math.max(r.priv, p.priv ?? 0);
      const before = prev.get(p.pid);
      if (before && Number.isFinite(p.cpuMs) && Number.isFinite(before.cpuMs) && tick.t > before.t) {
        r.ticks.set(tick.t, (r.ticks.get(tick.t) ?? 0) + (100 * (p.cpuMs - before.cpuMs)) / (tick.t - before.t));
      }
      prev.set(p.pid, { cpuMs: p.cpuMs, t: tick.t });
      roles.set(role, r);
    }
  }
  return [...roles.values()].map((r) => {
    const per = [...r.ticks.values()];
    return {
      role: r.role, processes: r.pids.size, cpuAvg: per.length ? per.reduce((a, b) => a + b, 0) / Math.max(1, ticks.length - 1) : null,
      cpuMax: per.length ? Math.max(...per) : null, wsMaxMb: Math.round(r.ws / 1048576), privMaxMb: Math.round(r.priv / 1048576),
    };
  }).sort((a, b) => a.role.localeCompare(b.role));
}

/**
 * Windows PowerShell 5.1 that prints one JSON line a second for `seconds`: the processes the kit cares about, read by the
 * kit alone. Nothing newer than 5.1: [DateTime]::UtcNow for the clock (TickCount64 is .NET Core only), Get-CimInstance,
 * try/catch around a protected process's CPU time (MsMpEng refuses it), ConvertTo-Json -Compress. Its output is UTF-8
 * with no byte order mark, set first: 5.1 writes in the console's code page otherwise, and the kit reads UTF-8 — in cp932
 * or Big5 a character's second byte can be 0x5C, a backslash, and a command line holding one would not parse.
 */
export const PS_SAMPLER = (seconds) => [
  '$ErrorActionPreference = "SilentlyContinue"',
  'try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }',
  `for ($i = 0; $i -le ${seconds}; $i++) {`,
  '  $t = [long]([DateTime]::UtcNow.Ticks / 10000)',
  "  $ps = Get-CimInstance Win32_Process -Filter \"Name='node.exe' OR Name='claude.exe' OR Name='bash.exe' OR Name='pwsh.exe' OR Name='powershell.exe' OR Name='MsMpEng.exe' OR Name='WindowsTerminal.exe' OR Name='OpenConsole.exe' OR Name='conhost.exe'\"",
  '  $rows = foreach ($p in $ps) { if ($p.ProcessId -eq $PID) { continue }; $g = Get-Process -Id $p.ProcessId; if (-not $g) { continue }',
  '    $cpu = $null; try { $cpu = $g.TotalProcessorTime.TotalMilliseconds } catch { }',
  '    [pscustomobject]@{ pid = $p.ProcessId; name = $p.Name; cmd = $p.CommandLine; cpuMs = $cpu; ws = $g.WorkingSet64; priv = $g.PrivateMemorySize64 } }',
  '  [Console]::Out.WriteLine((@{ t = $t; procs = @($rows) } | ConvertTo-Json -Compress -Depth 3))',
  '  Start-Sleep -Milliseconds (1000 - (([long]([DateTime]::UtcNow.Ticks / 10000) - $t) % 1000))',
  '}',
].join('\n');

/** One look at /proc (Linux): the same shape as a PowerShell line. */
function procLook() {
  const HZ = 100;   // USER_HZ is 100 on every Linux the kit will meet
  const procs = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try {
      const cmd = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').join(' ').trim();
      const stat = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
      procs.push({ pid: Number(d), name, cmd, cpuMs: ((Number(f[11]) + Number(f[12])) * 1000) / HZ, ws: Number(f[21]) * 4096, priv: null });
    } catch { /* gone */ }
  }
  return { t: performance.now(), procs };
}

// ── the trees, the scratch folder, the report ─────────────────────────────────────────────────────

/** An older release unzipped beside this one: its root, version and hooks, or why it is not one. */
export function treeOf(dir) {
  const root = path.resolve(String(dir));
  const none = (problem) => ({ root, version: null, hooks: [], problem });
  if (!fs.existsSync(path.join(root, '.claude-plugin', 'marketplace.json')) || !fs.existsSync(path.join(root, 'bin', 'centaur.js'))) {
    return none('--tree: not a centaur-tower folder (it has no .claude-plugin/marketplace.json or bin/centaur.js)');
  }
  let version = null;
  try { version = readJson(path.join(root, 'package.json')).version ?? null; } catch { /* a folder without one */ }
  try { return { root, version, hooks: hooksOf(manifestsOf(root)), problem: null }; } catch (err) { return none(`--tree: its manifests do not read (${err.message})`); }
}

/**
 * The status line's setup of a checkout: setupSnippet and shellFor from src/cli/statussetup.js where it has one, else
 * from src/cli/statusline.js (a release from before the status line was made lean).
 */
export async function loadSetup(root) {
  const tried = ['statussetup.js', 'statusline.js'].map((f) => path.join(root, 'src', 'cli', f)).filter((f) => fs.existsSync(f));
  for (const file of tried) {
    const m = await import(pathToFileURL(file).href);
    if (typeof m.setupSnippet === 'function' && typeof m.shellFor === 'function') return { setupSnippet: m.setupSnippet, shellFor: m.shellFor };
  }
  throw new Error('no setupSnippet and shellFor under src/cli');
}

/** The environment of every child: a few system variables, and every home, state and temp folder in the scratch folder. */
export function scratchEnv(dirs, centaurHome) {
  const env = {};
  for (const k of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'SystemDrive', 'CLAUDE_CODE_GIT_BASH_PATH']) {
    if (process.env[k] !== undefined && !Object.keys(env).some((x) => x.toUpperCase() === k.toUpperCase())) env[k] = process.env[k];
  }
  return Object.assign(env, {
    HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.appdata, LOCALAPPDATA: dirs.local, TMPDIR: dirs.tmp, TEMP: dirs.tmp, TMP: dirs.tmp,
    CLAUDE_CONFIG_DIR: dirs.claude, CENTAUR_HOME: centaurHome, CLAUDE_PROJECT_DIR: dirs.work, COLUMNS: '120',
  });
}

/** The commit of a checkout, read from its .git (a worktree's .git file too; no git run), or null for a ZIP. */
export function commitOf(repo = REPO) {
  try {
    let git = path.join(repo, '.git');
    let common = git;
    if (fs.statSync(git).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(git, 'utf8'));
      if (!m) return null;
      git = path.resolve(repo, m[1].trim());
      try { common = path.resolve(git, fs.readFileSync(path.join(git, 'commondir'), 'utf8').trim()); } catch { common = git; }
    }
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return /^[0-9a-f]{7,}$/.test(head) ? head.slice(0, 7) : null;
    const ref = head.slice(5);
    for (const base of [git, common]) {
      try { const v = fs.readFileSync(path.join(base, ref), 'utf8').trim(); if (/^[0-9a-f]{7,}$/.test(v)) return v.slice(0, 7); } catch { /* packed */ }
    }
    const packed = fs.readFileSync(path.join(common, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`));
    return packed ? packed.slice(0, 7) : null;
  } catch { return null; }
}

/** The machine in words that name no person: OS, release, CPU, memory, Node. */
export function machineOf() {
  const cpu = os.cpus();
  return { platform: process.platform, release: os.release(), arch: process.arch, cpus: cpu.length, cpu: (cpu[0]?.model ?? '').replace(/\s+/g, ' ').trim(), memGb: Math.round(os.totalmem() / 2 ** 30), node: process.version };
}

/** The block to paste: markdown between the marker lines, no path, no name. */
export function pasteBlock(report) {
  const m = report.machine;
  const lines = [MARK_OPEN, `<details><summary>${report.kit} · ${report.title} · centaur-tower ${report.version}${report.commit ? ` (${report.commit})` : ''} · ${m.platform} ${m.release}</summary>`, ''];
  lines.push(`${m.platform} ${m.release} ${m.arch}, ${m.cpus} × ${m.cpu}, ${m.memGb} GB, Node ${m.node}${report.node ? `, "node": ${report.node}` : ''}${report.at ? `, ${report.at}` : ''}`);
  for (const note of report.notes ?? []) if (note) lines.push('', note);
  lines.push('', report.body, '', '</details>', MARK_CLOSE);
  return lines.join('\n');
}
const tableOf = (rows) => ['| case | n | first | median | p90 | max | exit |', '|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.label} | ${r.n} | ${ms(r.first)} | ${ms(r.median)} | ${ms(r.p90)} | ${ms(r.max)} | ${r.exit}${r.stderr ? ' stderr' : ''} |`)].join('\n');

// ── running things ───────────────────────────────────────────────────────────────────────────────

const sleep = (t) => new Promise((r) => { setTimeout(r, t); });

function runOnce(cmd, args, stdinText, env, cwd, timeoutMs = 30_000) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let child;
    try { child = spawn(cmd, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); } catch (err) { resolve({ ms: NaN, code: null, err: String(err) }); return; }
    let err = '';
    child.stdout.on('data', () => {});
    child.stderr.on('data', (d) => { if (err.length < 300) err += d; });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.on('error', (e) => { err += String(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ms: performance.now() - t0, code, err: err.slice(0, 300) }); });
    child.stdin.on('error', () => {});
    child.stdin.end(stdinText ?? '');
  });
}

/**
 * Runs the cases in turns (run 1 of every case, then run 2 …), so a busy stretch of the machine lands on all of them. A
 * case whose cold run took more than SLOW_COLD_MS gets SLOW_RUNS runs, and is named in `slow`.
 */
async function measureAll(cases, { runs, cwd, only, ctx, log }) {
  const todo = cases.filter((c) => !only || only.test(c.label));
  const samples = new Map(todo.map((c) => [c.label, []]));
  const codes = new Map(todo.map((c) => [c.label, new Set()]));
  const limit = new Map(todo.map((c) => [c.label, runs]));
  const errs = new Map();
  const slow = [];
  for (let i = 0; i <= runs; i += 1) {
    for (const c of todo) {
      if (i > limit.get(c.label)) continue;
      const r = await runOnce(c.cmd, c.args, c.input ? JSON.stringify(c.input(ctx)) : '', c.env, cwd, c.timeoutMs);
      samples.get(c.label).push(r.ms); codes.get(c.label).add(r.code);
      if (r.err && !errs.has(c.label)) errs.set(c.label, r.err);
      if (i === 0 && r.ms > SLOW_COLD_MS && runs > SLOW_RUNS) { limit.set(c.label, SLOW_RUNS); slow.push(c.label); }
    }
    log?.(i);
  }
  const rows = todo.map((c) => ({ label: c.label, ...statsOf(samples.get(c.label)), exit: [...codes.get(c.label)].join('/'), stderr: errs.has(c.label) ? 'yes' : '' }));
  return { rows, slow };
}

/** What `node` on the PATH is, in words that name no folder: startable as Claude Code starts it, or not (a .cmd shim). */
async function nodeOnPath(env, cwd) {
  const r = await runOnce('node', ['-e', '0'], '', env, cwd);
  if (r.code !== 0) return { kind: 'not startable without a shell (a .cmd shim?): this node is used instead', node: process.execPath };
  return { kind: 'on the PATH', node: 'node' };
}

/** Starts a tower on scratch state and waits for its record and glance: the child, and whether it came up within 30 s. */
async function startTower(node, root, home, claudeRoot, env, cwd) {
  const child = spawn(node, [path.join(root, 'bin', 'centaur.js'), 'tower', '--port', '0', '--home', home, '--root', claudeRoot], { env, cwd, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true, detached: process.platform !== 'win32' });
  child.on('error', () => {});
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      const rec = readJson(path.join(home, 'tower.json'));
      if (rec.port && fs.existsSync(path.join(home, 'glance.json'))) return { child, up: true };
    } catch { /* not yet */ }
    await sleep(200);
  }
  return { child, up: false };
}

/** Stops a child and its tree and waits a while for it to exit, so that its folder can go (Windows keeps open files). */
async function stopAndWait(child, stopTree) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const gone = new Promise((r) => { child.once('exit', r); });
  try { stopTree(child); } catch { try { child.kill(); } catch { /* gone */ } }
  await Promise.race([gone, sleep(5000)]);
  if (child.exitCode === null && !child.signalCode) { try { stopTree(child, { hard: true }); } catch { /* gone */ } await Promise.race([gone, sleep(2000)]); }
}

// Said in the report when Windows gave no answer, so a missing line is not read as "nothing to say" (it runs in the scratch
// environment, without the human's warm profile, and has 5 s).
const UNREAD = 'not read (PowerShell gave no answer in 5 s from the scratch environment)';

/**
 * Windows Defender's real-time protection, as Get-MpPreference says, best effort: 'on', 'off', or UNREAD on Windows when
 * no such answer came; null off Windows. A child like the others, so it runs in the scratch environment (`env`,
 * scratchEnv): Windows PowerShell expands its user folders from %USERPROFILE%, and run with the human's it leaves AppData
 * behind in whatever home it was handed.
 * @param {{env:object, platform?:string, run?:Function}} o
 */
export function defenderState({ env, platform = process.platform, run = spawnSync }) {
  if (platform !== 'win32') return null;
  try {
    const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-MpPreference).DisableRealtimeMonitoring'], { env, encoding: 'utf8', timeout: 5000, windowsHide: true });
    const v = String(r.stdout ?? '').trim();
    return v === 'False' ? 'on' : v === 'True' ? 'off' : UNREAD;
  } catch { return UNREAD; }
}

// ── main ─────────────────────────────────────────────────────────────────────────────────────────

export async function main(argv = process.argv.slice(2), io = { log: (s) => console.log(s), err: (s) => console.error(s) }) {
  const o = parseArgs(argv);
  if (o.problem) { io.err(`perf-kit: ${o.problem} (see --help)`); return 2; }
  if (o.mode === 'help') { io.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 25).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); return 0; }
  const pkg = readJson(path.join(REPO, 'package.json'));
  const base = { kit: KIT, version: pkg.version, commit: commitOf(), machine: machineOf(), at: `${new Date().toISOString().slice(0, 16)}Z` };

  if (o.mode === 'debug') {
    const sums = [];
    for (const [i, f] of o.files.entries()) {
      try { sums.push(await readDebug(f, i)); } catch (err) { io.err(`perf-kit: cannot read ${logName(f, i)}: ${err.code ?? err.message}`); return 1; }
    }
    if (o.json) { io.log(JSON.stringify({ ...base, mode: 'debug', logs: sums }, null, 2)); return 0; }
    io.log(pasteBlock({ ...base, title: 'hook times in Claude Code debug logs', body: debugTable(sums) }));
    return 0;
  }

  if (o.mode === 'sample') {
    const ticks = [];
    if (process.platform === 'win32') {
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_SAMPLER(o.seconds)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      ps.on('error', () => {});
      const rl = readline.createInterface({ input: ps.stdout });
      for await (const line of rl) { try { const j = JSON.parse(line.replace(/^\uFEFF/, '')); ticks.push({ t: j.t, procs: [].concat(j.procs ?? []) }); } catch { /* a partial line */ } }
    } else if (fs.existsSync('/proc/self/stat')) {
      for (let i = 0; i <= o.seconds; i += 1) { ticks.push(procLook()); io.err(`  ${i}/${o.seconds} s`); await sleep(1000); }
    } else { io.err('perf-kit: --sample reads processes on Windows and Linux only'); return 1; }
    if (!ticks.length) { io.err('perf-kit: the sampler printed nothing'); return 1; }
    const agg = aggregateSamples(ticks);
    if (o.json) { io.log(JSON.stringify({ ...base, mode: 'sample', seconds: o.seconds, roles: agg }, null, 2)); return 0; }
    const body = ['| role | processes seen | CPU % of a core, average | max | working set max MB | private max MB |', '|---|---|---|---|---|---|',
      ...agg.map((r) => `| ${r.role} | ${r.processes} | ${r.cpuAvg === null ? '-' : r.cpuAvg.toFixed(1)} | ${r.cpuMax === null ? '-' : r.cpuMax.toFixed(0)} | ${r.wsMaxMb} | ${r.privMaxMb || '-'} |`)].join('\n');
    io.log(pasteBlock({ ...base, title: `processes for ${o.seconds} s`, notes: ['One look a second: a process that lives less than a second is mostly missed (count hook runs with --parse-debug).'], body }));
    return 0;
  }

  // measure
  const tree = o.tree ? treeOf(o.tree) : null;
  if (tree?.problem) { io.err(`perf-kit: ${tree.problem}`); return 2; }
  const { stopTree } = await import(pathToFileURL(path.join(REPO, 'src', 'store', 'proc.js')).href);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-perf-'));
  const dirs = {};
  for (const d of ['home', 'appdata', 'local', 'tmp', 'claude', 'work', 'state-none', 'state-tower', 'state-hung', 'tree-none', 'tree-tower', 'tree-hung']) { dirs[d] = path.join(scratch, d); fs.mkdirSync(dirs[d], { recursive: true }); }
  const towers = []; let hole = null; const socks = new Set();
  const cleanupNow = () => {
    for (const t of towers) { try { stopTree(t, { hard: true }); } catch { /* gone */ } }
    if (hole) { for (const s of socks) s.destroy(); try { hole.close(); } catch { /* closed */ } }
    if (!o.keep) { try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left behind */ } }
  };
  const onSignal = () => { cleanupNow(); process.exit(130); };
  process.once('SIGINT', onSignal);
  try {
    const { FakeSession, encodeCwd } = await import(pathToFileURL(path.join(REPO, 'src', 'demo', 'fabricate.js')).href);
    const projectDir = path.join(dirs.claude, 'projects', encodeCwd(dirs.work));
    fs.mkdirSync(projectDir, { recursive: true });
    const transcript = path.join(projectDir, `${SID}.jsonl`);
    const s = new FakeSession({ id: SID, cwd: dirs.work, start: Date.now() - 3600e3, version: '2.1.353' });
    s.prompt('Refactor the payment retry logic in shop-api so that failed charges back off exponentially.');
    for (let i = 0; i < 40; i += 1) s.tool('Bash', { command: `npm test -- retry_${i}` }, { text: 'ok\n'.repeat(200) });
    s.end('Done.');
    fs.writeFileSync(transcript, s.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const ctx = { transcript, cwd: dirs.work };
    const node = await nodeOnPath(scratchEnv(dirs, dirs['state-none']), dirs.work);
    const fix = (env) => (c) => ({ ...c, cmd: c.cmd === 'node' ? node.node : c.cmd, env });
    const slInput = () => ({ session_id: SID, transcript_path: transcript, cwd: dirs.work, model: { id: 'claude-model', display_name: 'Model' }, workspace: { current_dir: dirs.work, project_dir: dirs.work }, version: '2.1.353', cost: { total_cost_usd: 1.2, total_duration_ms: 10000 }, context_window: { context_window_size: 200000, used_percentage: 40 } });

    // The releases measured: this one, and the older tree beside it when --tree names one.
    const sides = [{ tag: null, root: REPO, version: pkg.version, hooks: hooksOf(manifestsOf(REPO)), none: 'state-none', tower: 'state-tower', hung: 'state-hung' }];
    if (tree) sides.push({ tag: `tree ${tree.version ?? '?'}`, root: tree.root, version: tree.version, hooks: tree.hooks, none: 'tree-none', tower: 'tree-tower', hung: 'tree-hung' });
    for (const side of sides) {
      side.refresh = null;
      side.status = async (env, suffix) => {
        const pre = side.tag ? `[${side.tag}] ` : '';
        const out = [{ label: `${pre}status line, node alone${suffix}`, cmd: node.node, args: [path.join(side.root, 'bin', 'centaur.js'), 'statusline'], input: slInput, env }];
        try {
          const { setupSnippet, shellFor } = await loadSetup(side.root);
          const snip = setupSnippet({ platform: process.platform, binPath: path.join(side.root, 'bin', 'centaur.js') });
          const sl = snip?.json ? JSON.parse(snip.json).statusLine : null;
          side.refresh = sl?.refreshInterval ?? null;
          if (sl?.command) {
            const [sh, before] = shellFor(process.platform, process.env);
            out.push({ label: `${pre}status line, as Claude Code starts it (${path.basename(sh)})${suffix}`, cmd: sh, args: [...before, sl.command], input: slInput, env });
          }
        } catch (err) { side.setupProblem = String(err?.message ?? err).slice(0, 120); }
        return out;
      };
    }

    const cases = [{ label: 'node -e 0 (start floor)', cmd: node.node, args: ['-e', '0'], env: scratchEnv(dirs, dirs['state-none']) }];
    for (const side of sides) {
      const env = scratchEnv(dirs, dirs[side.none]);
      cases.push(...casesOf(side.hooks, { tag: side.tag }).map(fix(env)), ...await side.status(env, ', tower off'));
    }
    io.err(`perf-kit: centaur-tower ${pkg.version}${tree ? ` and the tree ${tree.version ?? '?'}` : ''} · ${o.runs} runs (+1 first) per case`);
    const first = await measureAll(cases, { runs: o.runs, cwd: dirs.work, only: o.only, ctx, log: (i) => io.err(`  run ${i}/${o.runs}`) });
    const rows = first.rows;
    const slow = [...first.slow];
    const notes = sides.map((side) => `${side.tag ? `${side.tag}: ` : ''}${manifestLine(side.hooks)}; status line setup: refreshInterval ${side.refresh ?? 'none'}${side.setupProblem ? ` (its setup did not load: ${side.setupProblem})` : ''}`);
    if (node.node !== 'node') notes.push(`"node" on the PATH is ${node.kind}.`);
    const defender = defenderState({ env: scratchEnv(dirs, dirs['state-none']) });
    if (defender) notes.push(`Defender real-time protection: ${defender}.`);

    if (o.tower) {
      const up = [];
      for (const side of sides) {
        const home = dirs[side.tower];
        const env = scratchEnv(dirs, home);
        const t = await startTower(node.node, side.root, home, dirs.claude, env, dirs.work);
        towers.push(t.child);
        if (!t.up) { notes.push(`${side.tag ?? 'this release'}: the scratch tower did not come up within 30 s: no tower cases`); continue; }
        up.push(...casesOf(side.hooks, { mode: 'tower', tag: side.tag }).map(fix(env)), ...await side.status(env, ', tower on'));
      }
      if (up.length) {
        io.err('perf-kit: again with a scratch tower');
        const again = await measureAll(up, { runs: o.runs, cwd: dirs.work, only: o.only, ctx, log: (i) => io.err(`  run ${i}/${o.runs}`) });
        rows.push(...again.rows); slow.push(...again.slow);
      }
      for (const t of towers.splice(0)) await stopAndWait(t, stopTree);
    }
    if (o.hung) {
      hole = net.createServer((sock) => { socks.add(sock); sock.on('error', () => {}); });
      await new Promise((r) => { hole.listen(0, '127.0.0.1', r); });
      for (const side of sides) {
        const home = dirs[side.hung];
        const env = scratchEnv(dirs, home);
        const record = () => fs.writeFileSync(path.join(home, 'tower.json'), JSON.stringify({ pid: process.pid, port: hole.address().port, host: '127.0.0.1', watchingAt: null, demo: false, heartbeatAt: Date.now() }));
        const ups = side.hooks.find((h) => h.event === 'UserPromptSubmit' && !h.async && !h.asyncRewake && !h.shellForm);
        if (!ups) continue;
        const times = [];
        for (let i = 0; i < 5; i += 1) {
          record();
          const r = await runOnce(ups.command === 'node' ? node.node : ups.command, ups.args, JSON.stringify(INPUTS.UserPromptSubmit[0].make(ctx)), env, dirs.work);
          times.push(Math.round(r.ms));
        }
        notes.push(`${side.tag ? `${side.tag}: ` : ''}tower record fresh, port never answers: 5 UserPromptSubmit in a row took ${times.join(', ')} ms`);
      }
      for (const sk of socks) sk.destroy();
      hole.close(); hole = null;
    }
    if (slow.length) notes.push(`A first run took over ${SLOW_COLD_MS / 1000} s, so these had ${SLOW_RUNS} runs: ${slow.join('; ')}`);
    const summary = sides.map((side) => summaryOf(rows, side.hooks, side.refresh, { tag: side.tag })).filter(Boolean);
    const report = { ...base, title: 'hooks and status line, no session', node: node.kind, notes: [...summary, ...notes], rows };
    if (o.json) io.log(JSON.stringify(report, null, 2));
    else io.log(pasteBlock({ ...report, body: tableOf(rows) }));
    return rows.some((r) => r.n === 0) ? 1 : 0;
  } finally {
    process.off('SIGINT', onSignal);
    for (const t of towers.splice(0)) await stopAndWait(t, stopTree);
    cleanupNow();
    if (o.keep) io.err(`perf-kit: kept the scratch folder ${scratch}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main();
