// `centaur doctor`: is this installation healthy, and has Claude Code's on-disk format moved?
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Index, pidNamespace } from '../store/index.js';
import { State, decodeText, readOwnFile, isSafeId, DEFAULT_CONFIG } from '../store/state.js';
import { readMark, sameTower, shownMark, SKIP_MS } from '../store/unanswered.js';
import { AssistLog } from '../store/assistlog.js';
import { ko as assistKo, en as assistEn } from '../../web/js/strings/assist.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { GATE_RULE_IDS } from '../core/gate.js';
import { splitCommand } from '../core/shell.js';
import { INTERRUPT_MIN_CLAUDE, WAKE_MIN_CLAUDE, versionAtLeast, compareVersions, versionParts } from '../core/version.js';
import { safe } from './term.js';
import { bundleModules } from '../snapshot/bundle.js';
import { WEB_DIR } from './tower.js';
import { NODE_MIN } from './node.js';
import { inPluginCache } from './plugincache.js';
import { statuslineAt, STATUS_REFRESH_SEC } from './statussetup.js';
import { runsCentaur, refreshIntervalOf } from '../store/claudeSettings.js';

export { NODE_MIN };

/**
 * This checkout's version, read from its package.json here rather than through the hook's module: doctor has to run when
 * the hook cannot load, to say so. Null when it cannot be read or is not a plain version.
 * @returns {string|null}
 */
export function packageVersion() {
  try {
    const v = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
    return typeof v === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(v) ? v : null;
  } catch { return null; }
}

const UPDATE = 'update the plugin (claude plugin update centaur@centaur-tower) and run /reload-plugins in the sessions still open';
/** The remedy when the folder doctor runs from is the older side: updating the plugin does not move that folder. */
const NEWER_FOLDER = 'get the newer Release folder and restart the tower from it';
const sessions = (n) => `${n} session${n === 1 ? '' : 's'}`;

/** How a version read from a file another program wrote is printed: one line, controls marked, at most 40 characters. */
const shownVersion = (v) => { const s = safe(String(v)); return s.length > 40 ? `${s.slice(0, 39)}…` : s; };

/**
 * Which hooks started the sessions lately, against this checkout's version: a marketplace install keeps the
 * copy it first cached while the tower moves on, and a downloaded folder stays where it was while the plugin updates. A
 * warning when the newest session started under other hooks, naming which side is older by src/core/version.js: hooks
 * older than this checkout — or reporting no version, which hooks did before they reported one — want the plugin updated;
 * hooks newer than it mean this folder (the tower, doctor and a status line run from it) is the older one; a version that
 * cannot be compared says both. Earlier starts under other hooks are told, since those sessions keep their hooks until
 * reloaded. Shown only: the telemetry it reads is anyone's to write (D16).
 * @param {{ts:number|null, v:string|null}[]} starts newest first (State.hookStarts)
 * @param {string|null} tower this checkout's version
 * @returns {{level:'ok'|'warn', detail:string}|null} null when no session start was seen
 */
export function hookVersionCheck(starts, tower) {
  if (!starts.length) return null;
  const mine = tower ?? 'unknown';
  const counts = new Map();
  for (const s of starts) counts.set(s.v, (counts.get(s.v) ?? 0) + 1);
  const named = (v) => (v === null ? 'no version (hooks from before they reported one)' : shownVersion(v));
  const others = [...counts].filter(([v]) => v !== tower).map(([v, n]) => `${named(v)} in ${sessions(n)}`).join(', ');
  const [newest] = starts;
  if (newest.v === tower && !others) return { level: 'ok', detail: `hooks of ${mine}, as this tower (the last ${sessions(starts.length)} started)` };
  if (newest.v === tower) return { level: 'ok', detail: `the newest session started under hooks of ${mine}, as this tower; earlier starts under ${others} — run /reload-plugins in those still open` };
  const order = newest.v === null && tower !== null ? -1 : compareVersions(newest.v, tower);
  const said = order === -1 ? `older than this tower (${mine}): ${UPDATE}`
    : order === 1 ? `newer than this tower (${mine}): the downloaded folder this doctor runs from — the tower, doctor and the status line — is the older one; ${NEWER_FOLDER}`
      : `which cannot be compared with this tower's ${mine}, so which side is older is not known: if the hooks are, ${UPDATE}; if this folder is, ${NEWER_FOLDER}`;
  return { level: 'warn', detail: `the newest session started under hooks of ${named(newest.v)}, ${said}. The last ${sessions(starts.length)}: ${[...counts].map(([v, n]) => `${named(v)} in ${n}`).join(', ')}` };
}
const NEEDS = `the Interrupt hook needs ${INTERRUPT_MIN_CLAUDE} or newer, waking a resting session ${WAKE_MIN_CLAUDE} (docs)`;

/**
 * The Claude Code that speaks for this machine (C12): the newest registry entry that names a version — the Claude Code
 * running now — else the transcript written last that does. Null when none names one.
 * @param {{version:unknown, at:number|null, from:'registry'|'transcript'}[]} seen
 * @returns {{version:string, at:number|null, from:'registry'|'transcript'}|null}
 */
function newestClaude(seen) {
  const named = (Array.isArray(seen) ? seen : []).filter((x) => x && typeof x.version === 'string' && x.version);
  const newest = (from) => named.filter((x) => x.from === from).sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity))[0] ?? null;
  return newest('registry') ?? newest('transcript');
}
const seenWhere = (pick) => `(newest seen: ${pick.from === 'registry' ? 'a session registry entry' : 'the transcript written last'})`;

/**
 * Which Claude Code wrote here lately, against what 0.5.0 needs of it (C12): the Interrupt hook the plugin registers
 * (2.1.335) and waking a resting session (2.1.345) — the two versions src/core/version.js names, from Claude Code's
 * documents, not measured. The newest registry entry speaks for the Claude Code running now; without one, the transcript
 * written last. Nothing runs `claude`: what is read is the version a registry entry or a transcript record carries. A
 * warning at most — an older Claude Code may or may not take a plugin that names an event it does not know.
 * @param {{version:unknown, at:number|null, from:'registry'|'transcript'}[]} seen
 * @returns {{level:'ok'|'warn'|'info', detail:string}}
 */
export function claudeCodeCheck(seen) {
  const pick = newestClaude(seen);
  if (!pick) return { level: 'info', detail: `no session has said which version wrote it yet — ${NEEDS}` };
  const v = shownVersion(pick.version);
  const where = seenWhere(pick);
  const interrupt = versionAtLeast(pick.version, INTERRUPT_MIN_CLAUDE);
  if (interrupt === null) return { level: 'info', detail: `${v} ${where} is not a version form known here — ${NEEDS}` };
  if (!interrupt) return { level: 'warn', detail: `${v} ${where} is older than ${INTERRUPT_MIN_CLAUDE}: the Interrupt hook this plugin registers is not known to it (docs) — update Claude Code` };
  if (!versionAtLeast(pick.version, WAKE_MIN_CLAUDE)) return { level: 'ok', detail: `${v} ${where} — the Interrupt hook (${INTERRUPT_MIN_CLAUDE}+) runs; waking a resting session needs ${WAKE_MIN_CLAUDE} or newer (docs)` };
  return { level: 'ok', detail: `${v} ${where} — the Interrupt hook (${INTERRUPT_MIN_CLAUDE}+) and waking a resting session (${WAKE_MIN_CLAUDE}+) (docs)` };
}

/**
 * The versions the session registries of `roots` name (sessions/<pid>.json), with when each process started. Read as
 * regular files only; an entry that does not read, or names no version, is passed over: this only reports.
 * @param {string[]} roots @returns {{version:unknown, at:number|null, from:'registry'}[]}
 */
function registryVersions(roots) {
  const out = [];
  for (const root of roots) {
    const dir = path.join(root, 'sessions');
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { continue; }
    for (const name of names) {
      let entry = null;
      try { const bytes = readOwnFile(path.join(dir, name)); entry = bytes === null ? null : JSON.parse(decodeText(bytes)); } catch { continue; }
      if (!entry || typeof entry !== 'object') continue;
      const at = [entry.startedAt, entry.updatedAt].find((t) => typeof t === 'number' && Number.isFinite(t)) ?? null;
      out.push({ version: entry.version, at, from: 'registry' });
    }
  }
  return out;
}

// ── waking a resting session (D93, D94) ─────────────────────────────────────────────────────────────────────────────

/** The first version of the hooks that starts a wake waiter when a turn ends (D93): a session started under older hooks has none. */
export const WAKING_HOOKS = '0.5.0';

/**
 * doctor's wake lines (D93), said only while waking is on: off — the default (D94) — doctor's checks are the ones it gave
 * before. One line says what waking does, in the policy's numbers, and whether the newest Claude Code can (C12, the Claude
 * Code line's reading: the newest registry entry, else the transcript written last; WAKE_MIN_CLAUDE, docs): the tower wakes
 * no session older than that, nor one whose version it does not know (src/core/wake.js `unknown_claude`). A second warns
 * when the newest session started under hooks older than WAKING_HOOKS, which start no waiter — unless a waiter's own
 * telemetry (`Wait`, any phase) says one ran lately. This checkout's hooks.json is not read for it: it always holds the
 * waiter, while the sessions run the hooks they started under (D62). Nothing runs `claude`. Warnings at most: the
 * telemetry is anyone's to write (D16), so this is for showing.
 * @param {{wake?:{enabled?:unknown, windowMinutes?:number, maxSessions?:number}|null,
 *   seen?:{version:unknown, at:number|null, from:'registry'|'transcript'}[], starts?:{v:string|null}[], waited?:boolean}} o
 *   wake: the policy in effect · seen: the versions the registries and transcripts name · starts: the session starts,
 *   newest first (State.hookStarts) · waited: a waiter's line is in recent telemetry
 * @returns {{level:'ok'|'warn', detail:string}[]}
 */
export function wakeCheck({ wake = null, seen = [], starts = [], waited = false } = {}) {
  if (wake?.enabled !== true) return [];
  const out = [];
  const pick = newestClaude(seen);
  const known = `the tower wakes only a session it knows to run ${WAKE_MIN_CLAUDE} or newer (docs)`;
  const recent = pick ? versionAtLeast(pick.version, WAKE_MIN_CLAUDE) : null;
  if (!pick) out.push({ level: 'warn', detail: `on, but no session has said which Claude Code version wrote it: ${known}` });
  else if (recent === null) out.push({ level: 'warn', detail: `on, but Claude Code ${shownVersion(pick.version)} ${seenWhere(pick)} is not a version form known here: ${known}` });
  else if (!recent) out.push({ level: 'warn', detail: `on, but Claude Code ${shownVersion(pick.version)} ${seenWhere(pick)} is older than ${WAKE_MIN_CLAUDE}, which waking needs (docs): the tower wakes no session of an older version — update Claude Code` });
  else out.push({ level: 'ok', detail: `on — a resting session can be woken from the tower for up to ${wake.windowMinutes} min after its turn ends, up to ${wake.maxSessions} sessions at once (Claude Code ${shownVersion(pick.version)}, newest seen; ${WAKE_MIN_CLAUDE} or newer, docs)` });
  const [newest] = Array.isArray(starts) ? starts : [];
  if (newest && !waited && versionAtLeast(newest.v, WAKING_HOOKS) !== true) {
    out.push({ level: 'warn', detail: `on, but the newest session started under hooks of ${newest.v === null ? 'no version' : shownVersion(newest.v)}, which start no wake waiter when a turn ends (${WAKING_HOOKS} and newer do) — ${UPDATE}` });
  }
  return out;
}

// ── answering from the tower (D91, D92) ─────────────────────────────────────────────────────────────────────────────

/** The first version of the hooks that answers from the tower (D91): a session started under older hooks never asks it. */
export const ANSWERING_HOOKS = '0.5.0';
/** The outcomes of a hook's `Answered` line that mean it applied the tower's decision (design-answer §3.3, §3.6). */
const APPLIED = new Set(['answer', 'approve', 'reject', 'allow', 'deny']);
/** How much of the newest telemetry files the Answers check reads, as hookStarts reads them. */
const TELEMETRY_FILES = 20;
const TELEMETRY_TAIL = 1024 * 1024;

/**
 * The clause the policy line adds for answering from the tower, in the words of the policy's keys — or null while every
 * kind is off: then the line reads as it did before (D80: a line only where it changes what happens).
 * @param {{questions?:boolean, plans?:boolean, permissions?:boolean, timeoutSec?:number}|undefined} answer the policy in effect
 * @returns {string|null}
 */
export function answeringClause(answer) {
  const a = answer && typeof answer === 'object' ? answer : {};
  if (a.questions !== true && a.plans !== true && a.permissions !== true) return null;
  const on = (v) => (v === true ? 'on' : 'off');
  return `answering from the tower: questions ${on(a.questions)} · plans ${on(a.plans)} · permission checks ${on(a.permissions)} (the hooks wait up to ${a.timeoutSec} s)`;
}

/**
 * The clause the policy line adds for the north star (D105), in the words of the policy's keys: when it goes in — every
 * N prompts, after a compaction, on resume — and that it is only a goal pinned at the tower, while the tower runs. Null
 * while all three are off, the default: then the line reads as it did (D80), as answeringClause does.
 * @param {{everyPrompts?:number, onCompact?:boolean, onResume?:boolean}|undefined} star the policy in effect
 * @returns {string|null}
 */
export function northStarClause(star) {
  const s = star && typeof star === 'object' ? star : {};
  const when = [
    ...(Number.isInteger(s.everyPrompts) && s.everyPrompts > 0 ? [`every ${s.everyPrompts} prompts`] : []),
    ...(s.onCompact === true ? ['after a compaction'] : []),
    ...(s.onResume === true ? ['on resume'] : []),
  ];
  return when.length ? `north star: ${when.join(' · ')} (a goal pinned at the tower, while it runs)` : null;
}

/**
 * Values that were defaults before 0.5.3 and that 0.5.3 changed (D105, D107): a config.json that still writes one keeps the
 * old behaviour, whatever the new default is. Each is [section, key, the old value]; the new one is DEFAULT_CONFIG's.
 */
const OLD_DEFAULTS = [['gate', 'timeoutSec', 120], ['northStar', 'everyPrompts', 5], ['northStar', 'onCompact', true], ['northStar', 'onResume', true]];

/**
 * doctor's information lines for the old defaults the file itself holds: read from the file as written (`raw`, the parsed
 * config.json), not from the policy in effect, which cannot tell a value written from a default. Information only: the
 * value is the person's to keep.
 * @param {unknown} raw the parsed config.json, or null when there is none
 * @param {string} file where it is, for the line
 * @returns {{level:'info', detail:string}[]}
 */
export function oldDefaults(raw, file) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const out = [];
  for (const [section, key, old] of OLD_DEFAULTS) {
    const part = raw[section];
    if (!part || typeof part !== 'object' || Array.isArray(part) || part[key] !== old) continue;
    out.push({ level: 'info', detail: `${section}.${key} ${old} in ${file} was the default before 0.5.3; 0.5.3's default is ${DEFAULT_CONFIG[section][key]} — the file keeps ${old} (remove the key to take the new default)` });
  }
  return out;
}

/** A time of day on this machine's clock, as the tower's terminal prints it. */
const clockTime = (ms) => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':'); };
const HOUR_MS = 60 * 60_000;
/** How long ago, in the largest whole unit that says it: min under an hour, h under two days, then days. */
const ago = (ms) => (ms < HOUR_MS ? `${Math.max(1, Math.floor(ms / 60_000))} min` : ms < 48 * HOUR_MS ? `${Math.floor(ms / HOUR_MS)} h` : `${Math.floor(ms / (24 * HOUR_MS))} days`);

/**
 * doctor's line for the mark of a tower that did not answer in time (src/store/unanswered.js, D106), read by that module
 * alone: null unless the mark names the tower running now (sameTower) and is a mark (a first note, 'once', is not —
 * the tower never shows one). A warning while the tower would show it itself (shownMark: under SHOWN_MS), with its cause
 * and time; information once it is older, or when it is dated ahead of this clock (the hooks ignore such a mark).
 * Display only: anything local can write the file (D16).
 * @param {State} state @param {object|null} tower towerAlive's record @param {number} [now]
 * @returns {{level:'warn'|'info', detail:string}|null}
 */
export function unansweredCheck(state, tower, now = state.clock()) {
  if (!tower) return null;
  const mark = readMark(state);
  if (!mark || mark.cause === 'once' || !sameTower(mark, tower)) return null;
  const what = mark.cause === 'approval' ? 'a hook waited out an approval or answer request to this tower' : 'two hooks in a row waited out a stop check on this tower';
  if (mark.at > now) return { level: 'info', detail: `${what}, by a mark dated ahead of this machine's clock, so the hooks ignore it` };
  const shown = shownMark(state, tower, now);
  if (!shown) return { level: 'info', detail: `${what} ${ago(now - mark.at)} ago; the hooks skipped it for ${SKIP_MS / 1000} s after that` };
  const skip = shown.cause === 'approval' ? 'no stop checks or directives, and gated commands ask in the terminal' : 'no stop checks or directives; gated commands still come here';
  return { level: 'warn', detail: `${what} at ${clockTime(shown.at)} (${ago(now - shown.at)} ago); for ${SKIP_MS / 1000} s after that the hooks skip this tower: ${skip}` };
}

const NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
/** The last `max` bytes of a regular file as text, or null: nothing else at that name is waited on or followed. */
function tailOf(file, max) {
  try {
    if (!fs.lstatSync(file).isFile()) return null;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | NONBLOCK | NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return null;
      const start = Math.max(0, st.size - max);
      const bytes = Buffer.alloc(st.size - start);
      const n = fs.readSync(fd, bytes, 0, bytes.length, start);
      const lines = bytes.subarray(0, n).toString('utf8').split('\n');
      return start > 0 ? lines.slice(1) : lines;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

/**
 * The answers the hooks say they applied (their `Answered` lines with an applied outcome, design-answer §3.6), in the
 * newest telemetry files, each with its session, the request id it carried and when it was written (null when it says no
 * time). Telemetry is anyone's to write (D16): this is for showing.
 * @returns {{sessionId:string, id:string|null, outcome:string, ts:number|null}[]}
 */
function appliedAnswers(home) {
  const out = [];
  for (const { sessionId, lines } of recentTelemetry(home)) {
    for (const line of lines) {
      if (!line.includes('"Answered"')) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e?.event !== 'Answered' || !APPLIED.has(e.outcome)) continue;
      out.push({ sessionId, id: typeof e.id === 'string' && e.id ? e.id : null, outcome: e.outcome, ts: Number.isFinite(e.ts) ? e.ts : null });
    }
  }
  return out;
}

/**
 * The newest telemetry files' last lines, newest file first, each with its session: as much as hookStarts reads. A file
 * that cannot be read as a regular file is passed over.
 * @returns {Generator<{sessionId:string, lines:string[]}>}
 */
function* recentTelemetry(home) {
  const dir = path.join(home, 'events');
  let names;
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl') && isSafeId(n.slice(0, -'.jsonl'.length))); } catch { return; }
  const recent = names.flatMap((n) => { try { return [{ n, at: fs.lstatSync(path.join(dir, n)).mtimeMs }]; } catch { return []; } })
    .sort((a, b) => b.at - a.at).slice(0, TELEMETRY_FILES);
  for (const { n } of recent) yield { sessionId: n.slice(0, -'.jsonl'.length), lines: tailOf(path.join(dir, n), TELEMETRY_TAIL) ?? [] };
}

/** Whether a wake waiter wrote its line (`Wait`, any phase: src/hooks/waiter.js) in the newest telemetry files. */
function waiterSeen(home) {
  for (const { lines } of recentTelemetry(home)) {
    for (const line of lines) {
      if (!line.includes('"Wait"')) continue;
      try { if (JSON.parse(line)?.event === 'Wait') return true; } catch { /* a line torn mid-write */ }
    }
  }
  return false;
}

/**
 * doctor's Answers check (D92): the answers the hooks applied lately against the decisions in the approvals journal. An
 * applied answer whose request id names no decision there, or one other than it applied, was not this tower's — another
 * process of the user may have posed as the tower (design-answer §9.3). The journal is not an archive: past 4 MB it keeps
 * its newest half (State.appendLog), and a gate record keeps its whole command, so long commands push a real decision out
 * while the hook's line is still in its session's telemetry (V3-HOOK-2). So only a line written since the oldest decision
 * the journal still holds is judged; an older one that matches nothing cannot be checked, and is counted and said so,
 * never called a forgery. A line that says no time, or a journal that holds no decision at all, is judged. Whether a
 * running tower raised an alarm for a line is not known here, so the warning claims none. Null when nothing was applied
 * and answering is off. A warning at most: telemetry and the journal are the user's own files, which anything local can
 * write.
 * @param {{sessionId:string, id:string|null, outcome:string, ts?:number|null}[]} applied appliedAnswers()
 * @param {object[]} journal the approvals journal's records
 * @param {boolean} on whether any kind of answering is on
 * @returns {{level:'ok'|'warn', detail:string}|null}
 */
export function answersCheck(applied, journal, on) {
  if (!applied.length) return on ? { level: 'ok', detail: 'no answer a hook applied in recent telemetry' } : null;
  const decided = new Map();
  let oldest = null;
  for (const r of journal) {
    if (!r || typeof r.id !== 'string' || typeof r.decision !== 'string') continue;
    decided.set(r.id, r.decision);
    if (Number.isFinite(r.decidedAt) && (oldest === null || r.decidedAt < oldest)) oldest = r.decidedAt;
  }
  const matched = (a) => a.id !== null && decided.get(a.id) === a.outcome;
  const beforeJournal = (a) => oldest !== null && Number.isFinite(a.ts) && a.ts < oldest;
  const unchecked = applied.filter((a) => !matched(a) && beforeJournal(a));
  const unmatched = applied.filter((a) => !matched(a) && !beforeJournal(a));
  const answers = (n) => `${n} answer${n === 1 ? '' : 's'}`;
  const old = unchecked.length ? `${answers(unchecked.length)} older than the oldest decision the approvals journal still holds cannot be checked (the journal keeps only its newest records)` : '';
  if (!unmatched.length) {
    const checked = applied.length - unchecked.length;
    if (!checked) return { level: 'ok', detail: `${answers(unchecked.length)} a hook applied in recent telemetry, ${unchecked.length === 1 ? 'which is' : 'all'} older than the oldest decision the approvals journal still holds: ${unchecked.length === 1 ? 'it' : 'they'} cannot be checked (the journal keeps only its newest records)` };
    return { level: 'ok', detail: `${answers(checked)} a hook applied in recent telemetry, each matching a decision in the approvals journal${old ? `; ${old}` : ''}` };
  }
  const ids = [...new Set(unmatched.map((a) => a.sessionId))].sort();
  const shown = ids.slice(0, 5).join(', ') + (ids.length > 5 ? ` and ${ids.length - 5} more` : '');
  return { level: 'warn', detail: `${answers(unmatched.length)} a hook applied in recent telemetry ${unmatched.length === 1 ? 'matches' : 'match'} no decision in the approvals journal (session${ids.length === 1 ? '' : 's'} ${shown}) — another process may have posed as the tower${old ? `; ${old}` : ''}` };
}

/**
 * A status line's word as the shell would find it on disk: a leading `~`, `$HOME` or `${HOME}` is the home directory.
 * Null for any other variable or `~user`, which are not guessed at.
 */
function onDisk(word, home) {
  const m = /^(~|\$HOME|\$\{HOME\})(?=[\\/]|$)/.exec(word);
  const p = m ? home + word.slice(m[0].length) : word;
  return p.startsWith('~') || p.includes('$') ? null : p;
}

/** A regular file there (a link to one too), judged without reading it: Claude Code's `.orphaned_at` marker. */
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * Whether a word starts as a path does: /, ~, $HOME or ${HOME} (each one onDisk reads), %USERPROFILE%, a drive letter, a
 * share or ./ ../ (doctor's --then rule).
 */
const startsLikePath = (value) => /^(?:[\\/]|~|\$HOME\b|\$\{HOME\}|%USERPROFILE%|[A-Za-z]:[\\/]|\.{1,2}[\\/])/.test(String(value).trim());

/**
 * Status lines that run a file in Claude Code's plugin cache from a version that is gone or going. Each update moves the
 * cache path (the version is in it), and, as Claude Code's plugin loading reference says, an update or uninstall writes
 * an `.orphaned_at` marker into the old version directory and deletes it 14 days later: until then the status line runs
 * the old version's code, and after it shows nothing — Claude Code shows nothing of a status line command that fails.
 * The marker is judged a regular file by its metadata; what it says is not read.
 * @param {{file:string, scope:string, command:string|null}[]} entries statusLineSettings()
 * @param {{exists?:(p:string) => boolean, orphaned?:(dir:string) => boolean, home?:string, cacheRoot?:string|null}} [o]
 *   home: what `~` and `$HOME` name · cacheRoot: the plugins root CLAUDE_CODE_PLUGIN_CACHE_DIR names, when it is set
 * @returns {{level:'warn', name:string, detail:string}[]}
 */
export function staleStatusLines(entries, { exists = fs.existsSync, orphaned = (dir) => isFile(path.join(dir, '.orphaned_at')), home = os.homedir(), cacheRoot = null, ownThen = true } = {}) {
  const out = [];
  const root = typeof cacheRoot === 'string' && cacheRoot ? onDisk(cacheRoot, home) : null;
  const setup = '`centaur statusline --setup` prints the entry to use now';
  for (const s of entries) {
    if (typeof s.command !== 'string') continue;
    let segments;
    try { segments = splitCommand(s.command); } catch { continue; }
    // A word is one path, spaces and all, as the shell handed it over: `--setup` quotes a bin under "C:/Users/John Smith"
    // as one word. Only centaur's --then takes a command line (`--then '<command>'` or `--then=<command>`, as `--setup`
    // writes it), after `statusline` in the command that runs centaur's own status line (statuslineAt): its words are
    // read as the outer command's are (splitCommand), once — a command inside that one is not looked into. Another
    // program's --then value is one path when it starts like one (startsLikePath), else a command line (otherThen).
    const thenWords = (value) => {
      if (!/\s/.test(value.trim())) return false;
      let parts;
      try { parts = splitCommand(value); } catch { return true; }
      for (const part of parts) for (const w of part.argv) look(w);
      return true;
    };
    // Another program's --then value that starts like a path and has a space in it is one path, unless there is no file
    // by that whole name and, read as a command line, it hands a file in the cache to its program: a word after the
    // first that starts like a path and lies in the cache, or an option's value after "=" that does, as look() reads one
    // (`/usr/bin/node "<cache>/x.js"`, `./run.sh <cache>/x.sh`, `/usr/bin/node --script=<cache>/x.js`). Then the file it
    // runs is what is looked at. A cache file that is the program itself (`<cache>/x.sh --flag`) is not told from one
    // spaced path: splitCommand gives a program by its base name, so such a value is one path, and a warning that it is
    // gone is said while the file is there. True when the value was read as a command line.
    const otherThen = (value) => {
      if (!startsLikePath(value)) return thenWords(value);
      if (!/\s/.test(value.trim())) return false;
      const whole = onDisk(value, home);
      if (whole !== null && exists(whole)) return false;
      let parts;
      try { parts = splitCommand(value); } catch { return false; }
      const runs = parts.some((part) => part.argv.some((w, i) => {
        const eq = /^--?[A-Za-z][\w-]*=/.exec(w);
        const v = eq ? w.slice(eq[0].length) : w;
        const p = i > 0 && !(eq && v.startsWith('~')) && startsLikePath(v) ? onDisk(v, home) : null;
        return p !== null && inPluginCache(p, root) !== null;
      }));
      if (!runs) return false;
      for (const part of parts) for (const w of part.argv) look(w);
      return true;
    };
    // True while the words of centaur's own --then are looked at: a file gone there takes only the lines --then printed
    // (runThen gives nothing on a failure) and centaur's own line still shows; what to fix is the path --then names.
    let ownPart = false;
    const thenFix = 'point --then at where that file is now (the plugin\'s version is in the path)';
    const look = (word) => {
      // An option's value after "=" (`--file=<path>`) is the path, not the whole word. bash leaves a `~` there as it is.
      const eq = /^--?[A-Za-z][\w-]*=/.exec(word);
      const value = eq ? word.slice(eq[0].length) : word;
      const p = eq && value.startsWith('~') ? null : onDisk(value, home);
      if (p === null) return;
      const cached = inPluginCache(p, root);
      if (!cached) return;
      if (!exists(p)) {
        out.push({ level: 'warn', name: 'Status line path', detail: ownPart
          ? `${s.scope} settings (${s.file}) run ${word}, which is no longer there — the path moved when the plugin updated, so the lines centaur's --then printed are gone; centaur's line still shows; ${thenFix}`
          : `${s.scope} settings (${s.file}) run ${word}, which is no longer there — the path moved when the plugin updated, so this status line shows nothing; ${setup}` });
      } else if (cached.dir && orphaned(cached.dir)) {
        const fate = ownPart ? `until then centaur's --then runs that old copy's code, then only centaur's line shows; ${thenFix}` : `until then this status line runs that old copy's code, then it shows nothing; ${setup}`;
        out.push({ level: 'warn', name: 'Status line path', detail: `${s.scope} settings (${s.file}) run ${word}, from a plugin version Claude Code marked orphaned (${cached.dir} holds .orphaned_at, left when the plugin was updated or uninstalled); its cleanup deletes such a directory 14 days later, while any plugin is still installed — ${fate}` });
      }
    };
    for (const seg of segments) {
      const at = statuslineAt(seg.argv);
      const words = seg.argv.slice(1);
      for (let i = 0; i < words.length; i += 1) {
        const word = words[i];
        const own = at >= 0 && i >= at;
        // ownThen false (statusLineDark): what centaur's own --then runs is left out — its failure leaves centaur's line.
        if (own && word === '--then' && i + 1 < words.length) {
          i += 1;
          if (ownThen) { ownPart = true; if (!thenWords(words[i])) look(words[i]); ownPart = false; }
          continue;
        }
        if (own && word.startsWith('--then=')) {
          if (ownThen) { ownPart = true; if (!thenWords(word.slice('--then='.length))) look(word); ownPart = false; }
          continue;
        }
        // Another program's --then: a value that starts like a path is one path, spaces and all, unless it is no file and
        // runs one in the cache; one that does not start like a path (a command such as `node "<path>"`) is read as a
        // command line, so the file it runs is what is looked at (otherThen).
        if (!own && word === '--then' && i + 1 < words.length) { i += 1; if (!otherThen(words[i])) look(words[i]); continue; }
        if (!own && word.startsWith('--then=') && otherThen(word.slice('--then='.length))) continue;
        look(word);
      }
    }
  }
  return out;
}

/**
 * Entries of centaur's own status line that re-run it more often than the snippet does (STATUS_REFRESH_SEC): Claude Code
 * re-runs a line on each assistant message, and its refreshInterval adds a run every so many seconds in every open
 * session, idle or not (its documentation, statusline.md; not measured). The 0.5.2 snippet wrote 5. Centaur never edits
 * settings: this only says so.
 * @param {{file:string, command:string|null, refreshInterval?:number|null}[]} entries
 * @returns {{level:'warn', name:string, detail:string}[]}
 */
export function statusLineRefresh(entries) {
  const out = [];
  for (const s of entries) {
    const every = s.refreshInterval;
    if (!runsCentaur(s.command) || typeof every !== 'number' || !(every < STATUS_REFRESH_SEC)) continue;
    out.push({ level: 'warn', name: 'Status line refresh', detail: `${s.file}: refreshInterval ${every} re-runs the status line every ${every} s in every open session, idle or not, besides the run at each message — \`centaur statusline --setup\` now writes ${STATUS_REFRESH_SEC}; change it in that file` });
  }
  return out;
}

// ── the modules a hook loads on demand (D104) ───────────────────────────────────────────────────────────────────────

/**
 * What a hook loads where it uses it (src/hooks/hook.js, D104) — the gate and the shell parser behind it, the answer
 * cards, the release guard, the wake's words, the unanswered mark — and the two leaves it loads up front that those
 * share. Importing these loads what they import (text.js, redact.js, version.js): test/unit/doctor-hook-modules.test.js
 * holds them to the hook closure.
 */
export const HOOK_MODULES = Object.freeze(['src/core/gate.js', 'src/core/shell.js', 'src/core/answer.js', 'src/core/release.js', 'src/core/wake.js', 'src/store/unanswered.js', 'src/core/hooktools.js', 'src/core/ruleids.js']);
/** The first version whose hooks load modules where they use them (D104): older hooks load them all up front. */
export const LAZY_HOOKS = '0.5.3';

/** A version read from a package.json: a plain version string, else null. Regular files only (a FIFO is refused). */
function versionIn(file) {
  try {
    const bytes = readOwnFile(file, { follow: true });
    const v = bytes === null ? null : JSON.parse(decodeText(bytes))?.version;
    return typeof v === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(v) ? v : null;
  } catch { return null; }
}

/** This doctor's own folder: the one its package.json is in. */
const OWN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Where Claude Code caches this plugin under a plugins root: the marketplace and the plugin as UPDATE names them. */
const PLUGIN_CACHE = ['cache', 'centaur-tower', 'centaur'];
const REINSTALL = 'reinstall the plugin (claude plugin uninstall centaur@centaur-tower, then claude plugin install centaur@centaur-tower) and run /reload-plugins in the sessions still open';

/** Newest version first (src/core/version.js); a name that is not a version after those that are, by name. */
function newestFirst(a, b) {
  const order = compareVersions(b, a);
  if (order !== null) return order;
  if (versionParts(a)) return -1;
  if (versionParts(b)) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The installed plugin copy the hooks run (GROUND-TRUTH §1): under each plugins root, cache/centaur-tower/centaur/<version>
 * — a version directory that holds src/hooks/hook.js and that Claude Code has not marked orphaned (`.orphaned_at`, judged
 * a regular file by its metadata, as staleStatusLines judges it; never read). The newest by version when there are more.
 * @param {string[]} pluginsRoots CLAUDE_CODE_PLUGIN_CACHE_DIR when it is set, else <root>/plugins of each Claude Code root
 * @returns {{dir:string, version:string|null}|null} version: its package.json's
 */
export function installedCopy(pluginsRoots) {
  const found = [];
  for (const root of pluginsRoots) {
    const base = path.join(root, ...PLUGIN_CACHE);
    let names;
    try { names = fs.readdirSync(base); } catch { continue; }
    for (const name of names) {
      const dir = path.join(base, name);
      if (isFile(path.join(dir, 'src', 'hooks', 'hook.js')) && !isFile(path.join(dir, '.orphaned_at'))) found.push({ dir, name });
    }
  }
  found.sort((a, b) => newestFirst(a.name, b.name));
  return found.length ? { dir: found[0].dir, version: versionIn(path.join(found[0].dir, 'package.json')) } : null;
}

/** An error's first line, marked and cut: what a module that does not load says of itself. */
const firstLine = (e) => { const s = safe(String(e?.message ?? e).split('\n')[0]); return s.length > 200 ? `${s.slice(0, 199)}…` : s; };

/**
 * doctor's Hook modules check (D104): loads HOOK_MODULES from the copy the hooks run — the installed one (installedCopy),
 * else, said so, this doctor's own folder — so that one that does not load shows now, not at the event that needs it.
 * Loading runs the copy's module code in this process; the hooks run the same code at every event. A failure, by module,
 * when the copy is this doctor's version or its own folder; a warning when the copy is of another version, whose modules
 * this doctor does not know; information, loading nothing, for a copy older than LAZY_HOOKS, whose hooks load everything
 * up front (a module they cannot load shows under Hook errors).
 * @param {{pluginsRoots:string[], mine?:string|null, load?:(file:string) => Promise<unknown>}} o
 * @returns {Promise<{level:'ok'|'warn'|'fail'|'info', detail:string}>}
 */
export async function hookModulesCheck({ pluginsRoots, mine = packageVersion(), load = (file) => import(pathToFileURL(file).href) }) {
  const copy = installedCopy(pluginsRoots);
  const v = copy?.version ? shownVersion(copy.version) : null;
  if (copy && versionAtLeast(copy.version, LAZY_HOOKS) === false) {
    return { level: 'info', detail: `the installed copy ${safe(copy.dir)} is ${v}, older than ${LAZY_HOOKS}: its hooks load every module up front, so one they cannot load shows under Hook errors at the next event — nothing is loaded here` };
  }
  const dir = copy ? copy.dir : OWN_DIR;
  const failed = [];
  for (const rel of HOOK_MODULES) {
    try { await load(path.join(dir, ...rel.split('/'))); } catch (e) { failed.push(`${rel} (${firstLine(e)})`); }
  }
  const n = HOOK_MODULES.length;
  const from = copy
    ? `from the installed copy ${safe(copy.dir)}${v ? ` (${v})` : ''}`
    : `no installed plugin copy found under ${pluginsRoots.map((r) => safe(path.join(r, ...PLUGIN_CACHE))).join(', ') || 'any plugins root'} — loaded from this doctor's own folder ${safe(OWN_DIR)}`;
  if (!failed.length) return { level: 'ok', detail: copy ? `${n} modules the hooks load on demand load ${from}` : `${from}: the ${n} modules the hooks load on demand load` };
  const said = `${failed.length} of the ${n} modules the hooks load on demand do not load: ${failed.join('; ')}`;
  if (!copy) return { level: 'fail', detail: `${from}. ${said} — get this version's Release folder again` };
  if (copy.version !== mine) return { level: 'warn', detail: `${said}, ${from}. That copy is ${v ?? 'of a version not read'} and this doctor ${mine ?? 'unknown'}: the modules listed are this doctor's version's — if the hooks are that copy's, ${REINSTALL}` };
  return { level: 'fail', detail: `${said}, ${from}: the hooks fail where they need them (the gate asks for every call it sees once a tower runs) — ${REINSTALL}` };
}

/**
 * A path the shell finds as written, wherever the line runs: absolute, and on Windows from a drive letter or a share (a
 * Git Bash `/c/…` is not where Node would look).
 */
const absoluteHere = (p, platform = process.platform) => (platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(p) : path.isAbsolute(p));

/**
 * Entries that run centaur's status line from a folder of another version than this doctor: the package.json beside the
 * bin/centaur.js they run (`node '<folder>/bin/centaur.js' statusline`, as --setup writes it where centaur is not on the
 * PATH, and always on Windows). Updating the plugin does not move that folder, so the line keeps that folder's code.
 * Centaur from the PATH, or a folder whose version cannot be read, says nothing here. A bin/centaur.js that is not there
 * at all — a release folder deleted after the next one was unzipped beside it — is a "Status line path" warning, whatever
 * this doctor's version: Claude Code shows nothing of a status line command that fails. One in Claude Code's plugin
 * cache is left to staleStatusLines, which says why it moved; a relative path, or one a variable names, is not judged.
 * @param {{file:string, scope?:string, command:string|null}[]} entries
 * @param {{mine?:string|null, home?:string, cacheRoot?:string|null, exists?:(p:string) => boolean}} [o] mine: this
 *   doctor's version (packageVersion) · home: what `~` and `$HOME` name · cacheRoot: the plugins root
 *   CLAUDE_CODE_PLUGIN_CACHE_DIR names, when it is set
 * @returns {{level:'warn', name:string, detail:string}[]}
 */
export function statusLineVersion(entries, { mine = packageVersion(), home = os.homedir(), cacheRoot = null, exists = fs.existsSync } = {}) {
  const out = [];
  const root = typeof cacheRoot === 'string' && cacheRoot ? onDisk(cacheRoot, home) : null;
  for (const s of entries) {
    if (typeof s.command !== 'string') continue;
    let segments;
    try { segments = splitCommand(s.command); } catch { continue; }
    const where = s.scope ? `${s.scope} settings (${s.file})` : s.file;
    for (const seg of segments) {
      const at = statuslineAt(seg.argv);
      const word = at > 0 ? seg.argv[at - 1] : '';
      if (!/^centaur\.js$/i.test(path.win32.basename(word))) continue;
      const bin = onDisk(word, home);
      if (bin === null) continue;
      if (absoluteHere(bin) && inPluginCache(bin, root) === null && !exists(bin)) {
        out.push({ level: 'warn', name: 'Status line path', detail: `${where} run the status line from ${safe(bin)}, which is not there, so this status line shows nothing — point the entry at the folder centaur is in now (\`centaur statusline --setup\` run from it prints the entry)` });
        continue;
      }
      if (!mine) continue;
      const dir = path.dirname(path.dirname(bin));
      const theirs = versionIn(path.join(dir, 'package.json'));
      if (theirs === null || theirs === mine) continue;
      out.push({ level: 'warn', name: 'Status line version', detail: `${where} run the status line from ${safe(dir)}, which is ${shownVersion(theirs)}, and this doctor is ${mine}: the line runs that folder's code — point the entry at this folder (\`centaur statusline --setup\` run from it prints the entry) or put ${mine} in that folder` });
    }
  }
  return out;
}

/**
 * Whether an entry's status line shows nothing because a file it runs is not there: what a "Status line path" warning of
 * staleStatusLines (a plugin-cache path no longer there) or of statusLineVersion (a bin/centaur.js not there) says of it.
 * An orphaned cache copy, or a folder of another version, still runs, and is not this; nor is a file centaur's own --then
 * runs (a failed --then adds nothing, and centaur's line still prints). --integrations then does not call that entry, when it
 * is the status line in effect, fine.
 * @param {{file:string, scope?:string, command:string|null}} entry
 * @param {{home?:string, cacheRoot?:string|null, exists?:(p:string) => boolean}} [o]
 */
export function statusLineDark(entry, { home = os.homedir(), cacheRoot = null, exists = fs.existsSync } = {}) {
  return staleStatusLines([entry], { home, cacheRoot, exists, orphaned: () => false, ownThen: false }).length > 0
    || statusLineVersion([entry], { home, cacheRoot, exists, mine: null }).length > 0;
}

/**
 * The Claude Code each recent transcript wrote (its record's version), when it last wrote: what doctor names "the
 * transcript". Not the row's `version`, which is what runs now — a live registry entry's first (Index.versionOf).
 * @returns {{version:string|null, at:number|null, from:'transcript'}[]}
 */
export function transcriptVersions(index) {
  return index.overview().sessions.map((row) => ({ version: index.entries.get(row.id)?.session.version ?? null, at: row.lastTs ?? null, from: 'transcript' }));
}

/**
 * @param {{root?:string[], home?:string, json?:boolean, days?:string|number, integrations?:boolean}} opts
 *   integrations: also report where Centaur can show itself here (status line, tab ring, glance), outside the exit code
 * @param {{integrations?:object, userHome?:string, nodeVersion?:string, env?:object}} [io] integrations: what integrations() is given besides the state directory — the
 *   environment, the working directory, the files it reads (tests: so that none reads this machine's settings);
 *   userHome: the home directory `~` and `$HOME` name in a status line's command (tests);
 *   env: the environment CLAUDE_CODE_PLUGIN_CACHE_DIR is read from (default: the integrations', else this process's);
 *   nodeVersion: the Node.js version to judge in place of this process's (tests)
 * @returns {Promise<number>} process exit code: 1 if any check failed
 */
export async function runDoctor(opts = {}, io = {}) {
  const roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot()];
  const home = path.resolve(opts.home ?? centaurHome());
  const state = new State(home);
  const checks = [];
  const add = (level, name, detail) => checks.push({ level, name, detail });

  // What a report asks for first, and the way to type the commands the lines below name (most people never link `centaur`).
  add('ok', 'Centaur Tower', `${packageVersion() ?? 'unknown version'} — \`centaur …\` below is \`node bin/centaur.js …\` in this folder, unless \`npm i -g .\` put it on the PATH`);
  // The oldest line accepted is the oldest one CI runs (D59).
  const node = io.nodeVersion ?? process.versions.node;
  const major = Number(node.split('.')[0]);
  add(major >= NODE_MIN ? 'ok' : 'fail', 'Node.js', `${node}${major >= NODE_MIN ? '' : ` — version ${NODE_MIN} or newer is required`}`);

  for (const root of roots) {
    const projects = path.join(root, 'projects');
    if (!fs.existsSync(projects)) { add('warn', 'Claude Code data', `${projects} does not exist yet — start a Claude Code session, or point --root at your config directory`); continue; }
    add('ok', 'Claude Code data', projects);
    const registry = fs.existsSync(path.join(root, 'sessions'));
    // What the index does with an entry: with a start time to compare, a process id that answers is the session's;
    // without one it may be another process by now, and what the entry says is shown as inferred.
    const how = pidNamespace()
      ? 'live status is observed'
      : 'live status is inferred: process start times cannot be compared on this platform, so a process id that answers is not proof that the session still runs';
    add(registry ? 'ok' : 'warn', 'Session registry', registry ? `${path.join(root, 'sessions')} (${how})` : 'not found — live status will be inferred from transcripts');
  }

  const index = new Index({ roots, state, recentDays: Number(opts.days ?? 30) });
  await index.scan();
  const h = index.health();
  add('ok', 'Sessions', `${h.sessions} recent, ${h.archived} archived`);
  // Which Claude Code wrote here, against the versions 0.5.0's hooks need (C12): read, never run.
  const versions = [...registryVersions(roots), ...transcriptVersions(index)];
  const claude = claudeCodeCheck(versions);
  add(claude.level, 'Claude Code', claude.detail);
  const kinds = Object.entries(h.drift);
  add(kinds.length ? 'warn' : 'ok', 'Transcript format', kinds.length
    ? `unknown record kinds: ${kinds.map(([k, n]) => `${k} ×${n}`).join(', ')} — Claude Code's format has moved; see docs/GROUND-TRUTH.md`
    : 'every record kind is recognised');
  if (h.badLines) add('warn', 'Unreadable lines', `${h.badLines} line(s) could not be parsed`);

  try { state.assertUsable(); add('ok', 'State directory', home); } catch (e) { add('fail', 'State directory', e.message); }

  let answering = false;
  let wakePolicy = null;
  try {
    // Read the way the tower and the hooks read it, byte-order mark and all: all three have to agree on what the file says.
    // A regular file only (a link to one too): a FIFO planted there is refused, never waited on.
    const policy = readOwnFile(state.configFile(), { follow: true });
    const written = policy === null ? null : JSON.parse(decodeText(policy));
    const config = state.config();
    wakePolicy = config.wake;
    const { gate } = config;
    const off = new Set(gate.disable);
    // Answering from the tower (D91) is said only where a kind of it is on: off, the line reads as it did.
    const answers = answeringClause(config.answer);
    answering = answers !== null;
    // The north star (D105) is said only where it is on, as answering is: off — the default — the line reads as it did.
    const star = northStarClause(config.northStar);
    add('ok', 'Policy', `gate ${gate.enabled ? 'on' : 'off'}; ${GATE_RULE_IDS.filter((id) => !off.has(id)).length} built-in rule(s), ${gate.extraRules.length} of your own; approval ${gate.approveGrants ? 'grants permission' : 'only lifts the brake'}${star ? `; ${star}` : ''}${answers ? `; ${answers}` : ''}`);
    // The line above is what is in effect. These say where that differs from what the file's author wrote.
    for (const problem of state.configProblems()) add('warn', 'Policy', problem);
    // And where the file still writes a value that was a default before 0.5.3: kept, whatever the new default is.
    for (const c of oldDefaults(written, state.configFile())) add(c.level, 'Policy', c.detail);
    // A session started under hooks older than answering never asks the tower: it answers in the terminal, as before.
    const [newest] = answering ? state.hookStarts() : [];
    if (newest && versionAtLeast(newest.v, ANSWERING_HOOKS) !== true) {
      add('warn', 'Policy', `answering is on, but the newest session started under hooks of ${newest.v === null ? 'no version' : shownVersion(newest.v)}, which do not answer from the tower (${ANSWERING_HOOKS} and newer do) — ${UPDATE}`);
    }
  } catch (e) { add('fail', 'Policy', `${state.configFile()} ${e instanceof SyntaxError ? 'is not valid JSON' : 'cannot be read'}: ${e.message} — the defaults are in effect`); }
  // The answers the hooks applied lately, against the decisions the tower journaled (D92).
  const applied = appliedAnswers(home);
  const answered = answersCheck(applied, applied.length ? state.readLog('approvals', Number.MAX_SAFE_INTEGER) : [], answering);
  if (answered) add(answered.level, 'Answers', answered.detail);

  // The assisting session's run lock, when there is one: whether its holder still runs, as the lock itself judges it, and
  // the file the human may delete when that holder is gone or cannot be judged from here. Said in CENTAUR_LANG's
  // language (English, as the rest of doctor, unless it is ko).
  const held = new AssistLog(home).lockHolder();
  if (held.why !== 'none' && !(held.why === 'unread' && !held.stale)) {
    const words = process.env.CENTAUR_LANG === 'ko' ? assistKo : assistEn;
    const say = { alive: 'as.doctor.alive', mine: 'as.doctor.alive', gone: 'as.doctor.gone', reused: 'as.doctor.reused', earlier: 'as.doctor.reused', unread: 'as.doctor.unread', foreign: 'as.doctor.foreign' }[held.why];
    const file = path.join(home, 'assist', 'run.lock');
    add(say === 'as.doctor.alive' ? 'ok' : 'warn', 'Assisting session', words[say].replace(/\{(\w+)\}/g, (_, k) => String({ file, pid: held.pid ?? '?' }[k] ?? '')));
  }

  const tower = state.towerAlive();
  add('ok', 'Tower', tower
    ? `running on port ${tower.port} (pid ${tower.pid})`
    : 'not running — hooks record telemetry only; the north star, directives and the gate do nothing until you start it (one that runs but cannot write tower.json looks the same from here; its terminal says so)');
  // A hook that waited out a request to this tower (D106): what the tower shows of itself, said here too.
  const unanswered = unansweredCheck(state, tower);
  if (unanswered) add(unanswered.level, 'Tower unanswered', unanswered.detail);
  const userHome = io.userHome ?? os.homedir();
  // The plugins root Claude Code keeps its cache under when CLAUDE_CODE_PLUGIN_CACHE_DIR is set (else ~/.claude/plugins).
  const env = io.env ?? io.integrations?.env ?? process.env;
  const cacheRoot = typeof env?.CLAUDE_CODE_PLUGIN_CACHE_DIR === 'string' && env.CLAUDE_CODE_PLUGIN_CACHE_DIR ? env.CLAUDE_CODE_PLUGIN_CACHE_DIR : null;
  const pluginsRoots = cacheRoot ? [onDisk(cacheRoot, userHome) ?? cacheRoot] : roots.map((root) => path.join(root, 'plugins'));
  // A copy on disk says the files are there, not that the plugin is on nor that a session runs its hooks: only a signal does.
  const copy = h.hooked ? null : installedCopy(pluginsRoots);
  add(h.hooked ? 'ok' : 'warn', 'Hooks', h.hooked ? `signals seen from ${h.hooked} session(s)` : `no hook signal seen yet — ${copy
    ? `the plugin's files are there (${safe(copy.dir)}). A session opened before the install has no hooks: open a new one, or run /reload-plugins in it, and send one prompt. If none is seen after that, look in /plugin whether the plugin is switched off`
    : 'install the plugin to steer sessions (see README)'}`);
  const starts = state.hookStarts();
  const hooksAre = hookVersionCheck(starts, packageVersion());
  if (hooksAre) add(hooksAre.level, 'Hook version', hooksAre.detail);
  // Waking (D93) is said only while it is on: off — the default (D94) — nothing here reads more or says more.
  if (wakePolicy?.enabled === true) for (const c of wakeCheck({ wake: wakePolicy, seen: versions, starts, waited: waiterSeen(home) })) add(c.level, 'Wake', c.detail);
  const errors = path.join(home, 'hook-errors.log');
  // One entry per error, each opened by its timestamp: a stack trace spans several lines. The hook appends to a regular
  // file only, and only that is read here.
  try {
    const logged = readOwnFile(errors);
    if (logged !== null) add('warn', 'Hook errors', `${(logged.toString('utf8').match(/^\d{4}-\d\d-\d\dT/gm) ?? []).length} logged in ${errors}`);
  } catch (e) { add('warn', 'Hook errors', `${errors} cannot be read: ${e.message}`); }

  // The modules a hook loads on demand (D104), loaded now from the installed copy the hooks run: one that does not load
  // otherwise shows only at the event that needs it.
  const modules = await hookModulesCheck({ pluginsRoots });
  add(modules.level, 'Hook modules', modules.detail);

  // A status line left pointing at a plugin copy an update removed, one of centaur's that re-runs more often than the
  // snippet (statusLineRefresh), or one that runs centaur from a folder of another version (statusLineVersion), in the
  // user's settings of each root (where `centaur statusline --setup` and most people put it). Read as a regular file
  // only, as Claude Code's settings are read in src/store/claudeSettings.js. Warnings, never a failure. --integrations
  // also reads the other settings files.
  const userSettings = [];
  for (const root of roots) {
    const file = path.join(root, 'settings.json');
    let line;
    try { const bytes = readOwnFile(file, { follow: true }); line = bytes === null ? null : JSON.parse(decodeText(bytes))?.statusLine; } catch { continue; }
    userSettings.push(file);
    if (line && typeof line === 'object' && typeof line.command === 'string') {
      const entries = [{ file, scope: 'user', command: line.command, refreshInterval: refreshIntervalOf(line) }];
      for (const c of [...staleStatusLines(entries, { home: userHome, cacheRoot }), ...statusLineRefresh(entries), ...statusLineVersion(entries, { home: userHome, cacheRoot })]) add(c.level, c.name, c.detail);
    }
  }

  try { bundleModules(path.join(WEB_DIR, 'js'), 'main.js'); add('ok', 'UI bundle', 'builds'); } catch (e) { add('fail', 'UI bundle', e.message); }

  // Where Centaur can show itself on this machine (src/cli/integrations.js): reported, and never part of the exit code.
  // The other settings Claude Code reads here (managed, the project's, local) are read only here, from what the
  // integrations are given (tests: never this machine's); a file read above is not said twice.
  const shows = opts.integrations ? await import('./integrations.js').then(({ integrations, statusLineSettings }) => {
    const found = integrations({ ...io.integrations, home, dark: (entry) => statusLineDark(entry, { home: userHome, cacheRoot }) });
    const o = io.integrations ?? {};
    try {
      const entries = statusLineSettings({ ...(o.env ? { env: o.env } : {}), ...(o.cwd ? { cwd: o.cwd } : {}), ...(o.platform ? { platform: o.platform } : {}), ...(o.read ? { read: o.read, list: () => [] } : {}) });
      const others = entries.filter((e) => !userSettings.includes(e.file));
      found.checks.push(...staleStatusLines(others, { home: userHome, cacheRoot }), ...statusLineRefresh(others), ...statusLineVersion(others, { home: userHome, cacheRoot }));
    } catch (e) { found.checks.push({ level: 'warn', name: 'Status line path', detail: `could not be checked: ${e.message}` }); }
    return found;
  }).catch((e) => ({ checks: [{ level: 'warn', name: 'Integrations', detail: e.message }], facts: null })) : null;

  if (opts.json) console.log(JSON.stringify({ checks, health: h, ...(shows ? { integrations: shows } : {}) }, null, 2));
  else {
    const mark = { ok: '  ok  ', warn: ' warn ', fail: ' FAIL ', info: ' info ' };
    console.log('');
    for (const c of checks) console.log(`${mark[c.level]} ${c.name.padEnd(18)} ${c.detail}`);
    if (shows) {
      console.log('\n  Integrations\n');
      for (const c of shows.checks) console.log(`${mark[c.level]} ${c.name.padEnd(18)} ${c.detail}`);
    }
    console.log('');
  }
  return checks.some((c) => c.level === 'fail') ? 1 : 0;
}
