#!/usr/bin/env node
// Counts how far your Claude Code sessions really meet: in one folder, on one file, at one usage limit, and what became
// of what you approved and of what you sent them, so that what is built next rests on numbers and not on a guess.
// A person runs it, on the machine the sessions are on; no check and no build does.
//
//   node test/measure/count-relations.mjs
//   options: --root <config folder>, once for each account ($CLAUDE_CONFIG_DIR, else ~/.claude) · --home <the tower's
//            state folder> ($CENTAUR_HOME, else ~/.centaur) · --days <1 to 3650> (30) · --json · --demo · --help
//
// It only reads. It counts what is in the transcripts written to within --days, those of subagents and workflow runs too,
// and in the approvals and directives the tower kept. The product's reader, which it uses for them, opens more: the config
// folder's list of running sessions (sessions/<pid>.json) and the task lists, and in the tower's folder what its hooks
// noted, the pinned north stars, the marks of what was seen, the memos and the prompt pool. None of that is printed.
// It opens no settings and no login, starts nothing and sends nothing. What it prints is a table of whole numbers under
// labels that are written in this file: no name, path or text of yours is in it, so the block can be pasted as it is.
//
// What happened within one session is the product's own reading: what became of an approved call, what followed a
// directive, which checks passed. The three rules between sessions are this script's own, and the product has no such
// judgement: when two sessions share a folder, when they share a file, and when a passing check was overtaken. The output
// begins with them. "at least" stands where the record can hide more: what a script, an MCP tool or a session older than
// --days changed is not seen, and neither is when, within its run, a shell command changed files.
//
// --demo makes a history whose answer is known in the temp folder, counts it, says whether every number is the planted
// one, and deletes it. Exit 0: done; 1: a file or a folder was not read, the demo's numbers are not the planted ones, or
// an error of its own; 2: an argument was wrong, and nothing was read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { startedItself } from '../../scripts/started.js';
import { MARK_CLOSE, MARK_OPEN } from './perf-kit.mjs';
import { decides, fileKeyOf, inTree, wholePath } from '../../src/core/evidence.js';
import { decisionsOf } from '../../src/core/flow.js';
import { CALL_OUTCOMES, UNSEEN_WHY } from '../../src/core/outcome.js';
import { pathKey } from '../../src/core/partition.js';
import { prRef, repoOf } from '../../src/core/refs.js';
import { changesProject, cwdAt } from '../../src/core/session.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';
import { centaurHome, claudeRoot } from '../../src/store/paths.js';
import { State, readOwnFile } from '../../src/store/state.js';

const SELF = fileURLToPath(import.meta.url);
const KIT = 'centaur.count-relations/1';
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Two reset times this near are one limit's: the records of one stop do not all name the same second. */
const SAME_RESET_MS = 60_000;
/** Sessions one index opens. An index keeps what it has read, so another takes over: a history is not held at once. */
const HELD = 8;
const PROGRESS = 50;

/**
 * What is printed: a label, the place of its number in the counts, and whether the record can hide more of it (`least`).
 * `head` begins a part. Nothing else of the counts reaches the output, and a place whose value is no whole number is 0.
 */
export const TABLE = Object.freeze([
  { head: 'What was read', label: 'config folders', at: 'read.accounts' },
  { label: 'days looked back', at: 'read.days' },
  { label: 'sessions read', at: 'read.sessions' },
  { label: 'subagents read', at: 'read.subagents' },
  { label: 'files not read', at: 'read.unread' },
  { label: 'records not understood', at: 'read.bad' },
  { label: 'seconds it took', at: 'read.seconds' },
  { label: 'memory at its peak, in MB', at: 'read.peakMB' },
  { head: 'Two sessions in one folder within an hour', label: 'pairs of sessions in one folder', at: 'folder.pairs', least: true },
  { label: 'sessions in such a pair', at: 'folder.sessions', least: true },
  { label: 'folders with such a pair', at: 'folder.places', least: true },
  { head: 'Two sessions on one file within an hour', label: 'pairs of sessions on one file', at: 'file.pairs', least: true },
  { label: 'sessions that shared a file', at: 'file.sessions', least: true },
  { label: 'files that two sessions changed', at: 'file.places', least: true },
  { head: 'Checks another session overtook', label: 'checks that passed', at: 'overtaken.passes', least: true },
  { label: 'of them, overtaken within an hour', at: 'overtaken.overtaken', least: true },
  { label: 'sessions with an overtaken check', at: 'overtaken.sessions', least: true },
  { head: 'Usage limits (the last one of each session)', label: 'sessions a limit stopped', at: 'stops.stopped', least: true },
  { label: 'limits that stopped them', at: 'stops.groups', least: true },
  { label: 'limits that stopped two sessions or more', at: 'stops.shared', least: true },
  { label: 'most sessions one limit stopped', at: 'stops.most', least: true },
  { label: 'sessions whose limit is not fully known', at: 'stops.unknown', least: true },
  { label: 'five-hour limits', at: 'stops.five_hour', least: true },
  { label: 'seven-day limits', at: 'stops.seven_day', least: true },
  { label: 'other limits', at: 'stops.other', least: true },
  { head: 'Pull requests', label: 'pull requests sessions are linked to', at: 'prs.prs' },
  { label: 'numbers that two repositories share', at: 'prs.numbers' },
  { label: 'sessions linked to two of one number', at: 'prs.sessions' },
  { head: 'Approvals (the last 50 of all sessions, at most 10 a session)', label: 'in the record', at: 'recorded' },
  { label: 'counted here', at: 'approvals.counted' },
  { label: 'allowed', at: 'approvals.allowed' },
  { label: 'that say what became of the call', at: 'approvals.said' },
  { label: 'of them, inferred', at: 'approvals.inferred' },
  { label: 'the call ended, no error recorded', at: 'approvals.ended' },
  { label: 'the call ended with an error', at: 'approvals.failed' },
  { label: 'the call launched work in the background', at: 'approvals.launched' },
  { label: 'the call was cut off', at: 'approvals.cut' },
  { label: 'the call has no result yet', at: 'approvals.open' },
  { label: 'the call did not run', at: 'approvals.notRun' },
  { label: 'the result is not known', at: 'approvals.unseen' },
  { label: 'not known: no record of the subagent', at: 'approvals.agent' },
  { label: 'not known: that call was not found', at: 'approvals.no_call' },
  { label: 'not known: the request carries no call id', at: 'approvals.no_id' },
  { label: 'not known: that id is another call', at: 'approvals.mismatch' },
  { label: 'not known: several calls with one command', at: 'approvals.ambiguous' },
  { label: 'not known: its end was not recorded', at: 'approvals.no_end' },
  { head: 'Directives, and what stands in the record after them', label: 'directives a session read', at: 'directives.delivered' },
  { label: 'then an edit or a command that changes files', at: 'directives.files' },
  { label: 'then a check ran', at: 'directives.checks' },
  { label: 'then subagents at work, or background jobs started', at: 'directives.handed' },
  { label: 'then no edit and no check was seen', at: 'directives.none' },
  { label: 'then the turn stopped before its end', at: 'directives.stopped' },
].map(Object.freeze));

/** What the output begins with: the script's own rules, as a person needs them to read the numbers. No "/" in it. */
const RULES = `Whole numbers only: no name, path or text of a session is in here.
"at least": the record can hide more of them than were counted.

Rules of this script, not of the product:
- A change or a check counts at the time its call was over, and not at all if the
  call was denied or has no result.
- When a shell command changed files is not known, only that it was between the time
  it was asked for and its end. A pair or an overtaken check that rests on one is
  counted only if it is one for every time in between.
- One folder: two sessions changed files of the folder both started in, a change of
  one at most an hour from a change of the other. A shell command that changes files
  counts only if it ran in that folder. A temporary file counts for nothing.
- One file: the same, of one file by its whole path, wherever each session started.
- Overtaken: within an hour after a check passed, the first change in its folder was
  another session's, and its own session had not checked again before it.
One limit: the same account, kind and reset time, give or take a minute.
What a session copied from the one it was forked from counts once, and never as a
meeting of the two.`;

// ── the rules ──────────────────────────────────────────────────────────────────

const inTime = (list) => [...list].sort((a, b) => a.t - b.t);
/** A path that says where it is from the root on: only such a one can be the same as another session's. */
const FROM_ROOT = /^(?:\/|[a-z]:\/)/;
const keyOf = (p) => { const key = fileKeyOf(p); return key !== null && FROM_ROOT.test(key) ? key : null; };
/** The ledger's rows of a directive: one handed over at a tool call, and one at the end of a turn. */
const DIRECTIVE = new Set(['directive', 'queued']);
/** The ends of a turn that did not come of itself (outcome.js afterDirectives). */
const STOPPED = new Set(['interrupted', 'stopped', 'limit', 'failed']);

const NO_CALL = Object.freeze({ from: NaN, to: NaN });
/**
 * When each call of a session was asked for and when it was over, by its line: what it did, it did between the two, and it
 * may have waited for a person or run for long. A call that was denied is not in it, and neither is one with no result:
 * nothing says that it did anything. NaN: its record says no time. A command in the background is answered when it is
 * launched, but is over when its notice says so, which is what its own `ms` counts to (session.js endJob); without one it
 * can still go on: Infinity.
 */
function callsOf(session) {
  const calls = new Map();
  for (const ev of session.events) if (ev.k === 'U' && ev.done && ev.denied !== true) calls.set(ev.l, { from: ev.t, to: Number.isFinite(ev.ms) ? ev.t + ev.ms : NaN });
  for (const { line, ts, ms, background } of session.commands) if (background && calls.has(line)) calls.get(line).to = ms === null ? Infinity : ts + ms;
  return calls;
}

/**
 * The changes in one transcript, the session's or a subagent's, as reduceSession takes them. An edit is made at the end of
 * its call, whatever that waited for. A shell command says nothing of when it changed its files: `sed … && npm test` did it
 * at its start and `npm test && prettier …` near its end. What a command changed after its own check stands half a line
 * after the command (session.js markLateChange), and so its latest time is half a millisecond after that check.
 */
function changesOf(session) {
  if (session.changes.length === 0) return [];
  const calls = callsOf(session);
  return session.changes.map((c) => {
    const line = Math.floor(c.l);
    const cwd = cwdAt(session, line);
    const { from, to } = calls.get(line) ?? NO_CALL;
    const t = to + (c.l - line);
    return { from: c.p === undefined ? from : t, t, path: c.p === undefined ? null : wholePath(c.p, cwd), cwd, open: !calls.has(line) };
  });
}

/**
 * The files the detail says its subagents changed, each with the time the last edit of it was over; null where none of
 * them has a result. The detail's own time is the one the last edit was asked for at, whatever came of it.
 */
function agentFilesOf(detail, agents) {
  const last = new Map();
  for (const { session } of agents) {
    for (const c of changesOf(session)) {
      const key = c.open || c.path === null ? null : keyOf(c.path);
      if (key !== null && c.t > (last.get(key) ?? -Infinity)) last.set(key, c.t);      // never one whose record says no time
    }
  }
  return detail.filesByAgents.map(({ abs }) => ({ abs, last: last.get(keyOf(abs)) ?? null }));
}

/**
 * What the counts need of one session, as small as it can be: the index that read it is let go after it.
 * @param {object} detail Index#detail's, its filesByAgents with the times of agentFilesOf
 * @param {{from:number|null, t:number|null, path:string|null, cwd?:string|null, open?:boolean}[]} ownChanges the session's
 *   own changes: from, t: the earliest and the latest time it can have been made, one and the same for an edit, and t
 *   Infinity while its command goes on · path: the file, whole, or null where a shell command changed files it does not
 *   name · cwd: where the session stood · open: it was denied or has no result, so nothing says that anything changed
 * @param {{account:string, ord:number}} o ord: the session's number, which stands for it from here on
 */
export function reduceSession(detail, ownChanges, { account, ord }) {
  const folder = keyOf(detail.cwd);
  const stood = { cwd: detail.cwd ?? null, cwdNow: detail.resume?.cwd ?? null };
  const inFolder = (key) => folder !== null && inTree({ cwd: folder }, key) === true;
  const known = new Map();                                      // a path as written → what a change of it is, or null: none
  const placed = (p) => {
    let place = known.get(p);
    if (place === undefined) {
      const file = changesProject(stood, p) ? keyOf(p) : null;
      place = file === null ? null : { file, here: inFolder(file) };
      known.set(p, place);
    }
    return place;
  };
  const changes = [];
  for (const { from, t, path: file, cwd, open } of ownChanges) {
    if (open === true || !Number.isFinite(from) || !(t >= from)) continue;
    const place = file === null ? { file: null, here: inFolder(keyOf(cwd) ?? folder) } : placed(file);
    if (place !== null && (place.here || place.file !== null)) changes.push({ from, t, ...place });
  }
  // Of a file its subagents changed only the last time is known here.
  for (const { abs, last } of detail.filesByAgents ?? []) {
    const place = Number.isFinite(last) ? placed(abs) : null;
    if (place !== null) changes.push({ from: last, t: last, ...place });
  }
  return {
    ord, account, folder, changes,
    agents: (detail.agents ?? []).filter((a) => a.hasTranscript).length,
    runs: (detail.evidenceDetail?.runs ?? []).filter((r) => decides(r) && Number.isFinite(r.ts) && Number.isFinite(r.ms)).map((r) => ({ t: r.ts + r.ms, pass: r.outcome === 'pass' })),
    stop: detail.rateLimit ? { type: detail.rateLimit.type, resetsAt: detail.rateLimit.resetsAt, t: detail.rateLimit.t } : null,
    prs: (detail.prs ?? []).map((pr) => ({ repo: repoOf(pr), number: pr.number })),
    decisions: decisionsOf({ ...detail, northStar: detail.northStarFull }).filter((d) => d.kind === 'approval' || (DIRECTIVE.has(d.kind) && d.outcome === 'delivered'))
      .map(({ kind, outcome, came, after, id }) => ({ kind, outcome, came, after, id })),
  };
}

/**
 * The sessions, with what one of them copied from another told once: a transcript can begin with the records of the session
 * it was forked from, times and all, and nothing known of them says which of the two was first. What sessions hold of one
 * place at one and the same millisecond is told of the one whose last change or check is the latest, not of the one listed
 * first: that hangs on their ids. One that may still go on counts from when it was asked for. A change and a check that
 * more than one holds stay in each of them and say so, for they are no meeting of those. `of`: every session that holds it
 * · `told`: whether it is this one it is counted of.
 */
export function copiesOnce(sessions) {
  const until = new Map(sessions.map((s) => [s.ord, [...s.changes, ...s.runs].reduce((last, x) => Math.max(last, Number.isFinite(x.t) ? x.t : x.from ?? -Infinity), -Infinity)]));
  const holders = new Map();
  const keys = {
    change: (s, c) => `change ${c.from} ${c.t} ${c.file ?? s.folder}`, run: (s, r) => `run ${r.t} ${s.folder}`,
    stop: (s) => `stop ${s.stop.t} ${s.account}`, directive: (s, d) => `directive ${d.id ?? s.ord}`,
  };
  const hold = (s, what) => { const of = holders.get(what); if (of === undefined) holders.set(what, [s.ord]); else if (of.at(-1) !== s.ord) of.push(s.ord); };
  const longest = [...sessions].sort((a, b) => (until.get(b.ord) > until.get(a.ord)) - (until.get(b.ord) < until.get(a.ord)));
  for (const s of longest) {
    for (const c of s.changes) hold(s, keys.change(s, c));
    for (const r of s.runs) hold(s, keys.run(s, r));
    if (s.stop !== null) hold(s, keys.stop(s));
    for (const d of s.decisions) if (d.kind !== 'approval') hold(s, keys.directive(s, d));
  }
  const told = (s, what) => holders.get(what)[0] === s.ord;
  const marked = (s, x, what) => (holders.get(what).length > 1 ? { ...x, of: holders.get(what), told: told(s, what) } : x);
  return sessions.map((s) => ({
    ...s,
    changes: s.changes.map((c) => marked(s, c, keys.change(s, c))),
    runs: s.runs.map((r) => marked(s, r, keys.run(s, r))),
    stop: s.stop !== null && told(s, keys.stop(s)) ? s.stop : null,
    decisions: s.decisions.filter((d) => d.kind === 'approval' || told(s, keys.directive(s, d))),
  }));
}

/**
 * The pairs of sessions that changed one folder, or one file, at most `windowMs` apart, whenever between its two times each
 * change was made. A session's changes of one place that follow each other within the window are one stretch, and stretches
 * are compared, not changes: a change of another session that falls inside a stretch is within the window of the change
 * before it or after it. `first`: the latest its first change can have been made · `last`: the earliest its last can have.
 * What other sessions hold too (copiesOnce's `of`) is a stretch apart from what this one did alone: it meets none of them.
 * @param {object[]} sessions reduceSession's, copiesOnce's where one can be forked from another @param {'folder'|'file'} by
 * @returns {{pairs:number, sessions:number, places:number}} each pair once, however many files or stretches it shares
 */
export function pairsWithin(sessions, by, windowMs = HOUR_MS) {
  const stretches = new Map();                                  // place → every session's stretches there
  for (const s of sessions) {
    const latest = new Map();                                   // place, and who else holds it → this session's last stretch there
    for (const c of inTime(s.changes)) {
      const place = by === 'file' ? c.file : c.here ? s.folder : null;
      if (place === null || c.told === false) continue;
      const kind = `${c.of ?? ''} ${place}`;
      const last = latest.get(kind);
      if (last !== undefined && c.t - last.last <= windowMs) { last.last = Math.max(last.last, c.from); continue; }
      const stretch = { ord: s.ord, of: c.of ?? [s.ord], first: c.t, last: c.from };
      latest.set(kind, stretch);
      if (!stretches.has(place)) stretches.set(place, []);
      stretches.get(place).push(stretch);
    }
  }
  const pairs = new Set();
  const met = new Set();
  let places = 0;
  for (const list of stretches.values()) {
    let near = [];                                              // those the next one can still be within the window of
    let shared = false;
    for (const x of list.sort((a, b) => a.first - b.first)) {
      near = near.filter((y) => x.first - y.last <= windowMs);
      for (const y of near) {
        if (y.of.includes(x.ord) || x.of.includes(y.ord)) continue;       // its own, or held by both
        if (y.first - x.last > windowMs) continue;              // x can have been made long before y
        pairs.add(x.ord < y.ord ? `${x.ord} ${y.ord}` : `${y.ord} ${x.ord}`);
        met.add(x.ord).add(y.ord);
        shared = true;
      }
      near.push(x);
    }
    if (shared) places += 1;
  }
  return { pairs: pairs.size, sessions: met.size, places };
}

/** Tells, for any time, which of the items whose `after` is later than it has the least `least`; undefined where none is later. */
function leastAfter(items, after, least) {
  const list = [...items].sort((a, b) => a[after] - b[after]);
  const best = [...list];                                       // of each item and those later than it
  for (let i = list.length - 2; i >= 0; i -= 1) if (best[i + 1][least] <= best[i][least]) best[i] = best[i + 1];
  return (t) => {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid][after] <= t) lo = mid + 1; else hi = mid; }
    return best[lo];
  };
}

/**
 * The passing checks after which the first change in the folder, within `windowMs`, was another session's, and no check of
 * the session's own came before it. A check that still ran at that change said nothing yet: the one before it is overtaken.
 * What counts is so whenever between its two times each change was made: the other session's was asked for after the check
 * was over, and no change of the session's own can lie between the two. Where more than one session holds the check
 * (copiesOnce's `of`), it is the own check of each: what any of them did next is no other session's.
 * @returns {{passes:number, overtaken:number, sessions:number}}
 */
export function overtakenPasses(sessions, windowMs = HOUR_MS) {
  const folders = new Map();
  for (const s of sessions) for (const c of s.changes) if (c.here) { if (!folders.has(s.folder)) folders.set(s.folder, []); folders.get(s.folder).push(c); }
  for (const [folder, list] of folders) folders.set(folder, leastAfter(list, 'from', 't'));
  const own = new Map(sessions.map((s) => [s.ord, { change: leastAfter(s.changes.filter((c) => c.here), 't', 'from'), check: leastAfter(s.runs, 't', 't') }]));
  let passes = 0;
  let overtaken = 0;
  const met = new Set();
  for (const s of sessions) {
    const runs = inTime(s.runs);
    runs.forEach((run, i) => {
      if (!run.pass || run.told === false) return;
      passes += 1;
      const next = folders.get(s.folder)?.(run.t);              // the soonest to be over: where it is the session's own, `own` says so
      if (next === undefined || next.t - run.t > windowMs || runs[i + 1]?.t <= next.t) return;
      if ((run.of ?? [s.ord]).some((ord) => own.get(ord).change(run.t)?.from <= next.t || own.get(ord).check(run.t)?.t <= next.t)) return;
      overtaken += 1;
      met.add(s.ord);
    });
  }
  return { passes, overtaken, sessions: met.size };
}

/**
 * The usage limits that stopped the sessions, one for all the sessions of an account that it stopped at once: a session's
 * record says the kind and when it resets, not which other session it stopped. `most`: the sessions the widest one stopped.
 */
export function stopGroups(sessions) {
  const stopped = sessions.filter((s) => s.stop !== null);
  const known = stopped.filter(({ stop }) => stop.type && Number.isFinite(stop.resetsAt)).sort((a, b) => a.stop.resetsAt - b.stop.resetsAt);
  const latest = new Map();                                     // account and kind → the last limit found of it
  const groups = [];
  for (const { account, stop } of known) {
    const kind = `${account} ${stop.type}`;
    let group = latest.get(kind);
    if (group === undefined || stop.resetsAt - group.resetsAt > SAME_RESET_MS) {
      group = { type: stop.type, resetsAt: stop.resetsAt, size: 0 };
      latest.set(kind, group);
      groups.push(group);
    }
    group.size += 1;
  }
  const five = groups.filter((g) => g.type === 'five_hour').length;
  const seven = groups.filter((g) => g.type === 'seven_day').length;
  return {
    stopped: stopped.length, groups: groups.length, shared: groups.filter((g) => g.size > 1).length, most: groups.reduce((most, g) => Math.max(most, g.size), 0),
    unknown: stopped.length - known.length, five_hour: five, seven_day: seven, other: groups.length - five - seven,
  };
}

/** The pull requests whose repository is known, and the numbers that are a pull request in more than one repository. */
export function samePrNumbers(sessions) {
  const all = new Map();                                        // number → its pull requests, by reference
  let both = 0;
  for (const s of sessions) {
    const own = new Map();
    for (const pr of s.prs) {
      const ref = prRef(pr);
      if (ref === null) continue;
      for (const of of [all, own]) { if (!of.has(pr.number)) of.set(pr.number, new Set()); of.get(pr.number).add(ref); }
    }
    if ([...own.values()].some((refs) => refs.size > 1)) both += 1;
  }
  const sizes = [...all.values()].map((refs) => refs.size);
  return { prs: sizes.reduce((sum, n) => sum + n, 0), numbers: sizes.filter((n) => n > 1).length, sessions: both };
}

/** What the ledger's rows say of the approvals and of the directives that were read, counted: nothing is judged here. */
export function decisionCounts(sessions) {
  const rows = sessions.flatMap((s) => s.decisions);
  const approvals = rows.filter((d) => d.kind === 'approval');
  const came = approvals.flatMap((d) => d.came ?? []);
  const read = rows.filter((d) => d.kind !== 'approval');
  const after = read.flatMap((d) => d.after ?? []);
  const n = (list, holds) => list.filter(holds).length;
  return {
    approvals: {
      counted: approvals.length, allowed: n(approvals, (d) => d.outcome === 'allow'), said: came.length, inferred: n(came, (c) => c.basis === 'inferred'),
      ...Object.fromEntries([...CALL_OUTCOMES.map((what) => [what, n(came, (c) => c.what === what)]), ...UNSEEN_WHY.map((why) => [why, n(came, (c) => c.why === why)])]),
    },
    directives: {
      delivered: read.length, files: n(after, (a) => a.files > 0 || a.shellOnly === true), checks: n(after, (a) => a.checks?.length > 0),
      handed: n(after, (a) => a.agents > 0 || a.jobs > 0), none: n(after, (a) => a.none === true), stopped: n(after, (a) => STOPPED.has(a.end)),
    },
  };
}

// ── reading ────────────────────────────────────────────────────────────────────

/** How many of a session's folders of subagents, its own and its workflow runs', are there and cannot be listed: the index passes over them. */
function agentFoldersUnread(dir) {
  const list = (at) => { try { return fs.readdirSync(at, { withFileTypes: true }); } catch (err) { return err?.code === 'ENOENT' ? [] : null; } };
  const own = path.join(dir, 'subagents');
  if (list(own) === null) return 1;
  const runs = list(path.join(own, 'workflows'));
  return runs === null ? 1 : runs.filter((run) => run.isDirectory() && list(path.join(own, 'workflows', run.name)) === null).length;
}

/**
 * Reads the sessions written to in the last `days` days and leaves of each what the counts need. The index is given no
 * reader of Claude Code's settings (`autoContinue`): it would open them.
 * @param {{roots:string[], home:string, days:number, now?:() => number, err?:(line:string) => void, onIndex?:(index:Index) => void}} o
 *   roots: each config folder once · onIndex: told of each index that opens sessions, before it does
 * @returns {Promise<{sessions:object[], unread:number, bad:number, recorded:number, ms:number}>} unread: files that are
 *   there and could not be read, folders of a project or of subagents that could not be listed, and config folders without
 *   transcripts · bad: records nothing could be made of · recorded: the approvals the tower's journal holds, decided,
 *   questions and plans aside
 */
export async function countIn({ roots, home, days, now = Date.now, err = () => {}, onIndex = () => {} }) {
  const began = performance.now();
  const state = new State(home, now);
  const desk = new Desk({ state, clock: now, readOnly: true });
  const indexOf = (projects = null) => new Index({ roots, projects, recentDays: 0, state, desk, now });
  let unread = 0;
  const readable = (read) => { try { read(); } catch { unread += 1; } };
  for (const root of roots) {
    const projects = path.join(root, 'projects');
    let listed = [];
    readable(() => { listed = fs.readdirSync(projects, { withFileTypes: true }); });
    // The index passes over a folder it cannot list, and its sessions are then missing from the counts.
    for (const project of listed) if (project.isDirectory()) readable(() => fs.readdirSync(path.join(projects, project.name)));
  }
  readable(() => readOwnFile(path.join(home, 'approvals.jsonl')));
  const decided = state.readLog('approvals', Infinity).filter((a) => a?.decision && a.kind !== 'question' && a.kind !== 'plan');

  const found = indexOf();
  found.discover();
  const since = now() - days * DAY_MS;
  const projects = new Map();                                   // project folder → the ids of its sessions to read
  let total = 0;
  for (const e of found.entries.values()) {
    if (e.mtime < since) continue;
    total += 1;
    if (!projects.has(e.projectDir)) projects.set(e.projectDir, []);
    projects.get(e.projectDir).push(e.id);
  }
  found.entries.clear();                                        // it holds one for every transcript there is
  const sessions = [];
  let bad = 0;
  let done = 0;
  for (const [project, ids] of projects) {
    for (let i = 0; i < ids.length; i += HELD) {
      const index = indexOf((name) => name === project);
      onIndex(index);
      index.readRegistry();
      index.discover();
      const batch = new Set(ids.slice(i, i + HELD));
      for (const id of [...index.entries.keys()]) if (!batch.has(id)) index.entries.delete(id);
      for (const id of batch) {
        done += 1;
        if (done % PROGRESS === 0) err(`count-relations: ${done} of ${total} sessions`);
        const e = index.entries.get(id);
        if (e === undefined) { unread += 1; continue; }         // gone since it was found
        e.stub = true;                                          // detail() reads a stub; one whose process lives is found as none
        const detail = await index.detail(id);
        if (e.error !== null) unread += 1;
        unread += agentFoldersUnread(e.dir);
        for (const { session } of [e, ...e.agents.values()]) bad += session.badLines + session.errors;
        if (e.session.lines === 0) continue;
        sessions.push(reduceSession({ ...detail, filesByAgents: agentFilesOf(detail, e.agents.values()) }, changesOf(e.session), { account: index.accountKey(e), ord: sessions.length }));
      }
    }
  }
  return { sessions: copiesOnce(sessions), unread: unread + desk.unread().length, bad, recorded: new Set(decided.map((a) => a.id)).size, ms: performance.now() - began };
}

/** Every count, under the places TABLE reads. @param {Awaited<ReturnType<typeof countIn>>} got */
export function tally(got, { accounts, days, peakMB }) {
  const { sessions } = got;
  const subagents = sessions.reduce((sum, s) => sum + s.agents, 0);
  return {
    read: { accounts, days, sessions: sessions.length, subagents, unread: got.unread, bad: got.bad, seconds: Math.round(got.ms / 1000), peakMB },
    folder: pairsWithin(sessions, 'folder'), file: pairsWithin(sessions, 'file'), overtaken: overtakenPasses(sessions), stops: stopGroups(sessions), prs: samePrNumbers(sessions),
    recorded: got.recorded, ...decisionCounts(sessions),
  };
}

// ── output ─────────────────────────────────────────────────────────────────────

const at = (counts, place) => place.split('.').reduce((o, key) => o?.[key], counts);
/** The number at a place of TABLE: a whole one, or 0. Nothing else can come out of the counts. */
const numberAt = (counts, place) => { const v = at(counts, place); return Number.isSafeInteger(v) && v >= 0 ? v : 0; };
const versionOf = () => JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

function tableOf(counts, { fabricated }) {
  const wide = Math.max(...TABLE.map((row) => row.label.length));
  const lines = [MARK_OPEN, `${KIT} · centaur-tower ${versionOf()}`];
  if (fabricated) lines.push('Fabricated data: these numbers describe a planted history, not yours.');
  lines.push('', RULES);
  for (const { head, label, at: place, least } of TABLE) {
    if (head) lines.push('', head);
    lines.push(`  ${label.padEnd(wide)}  ${least ? 'at least' : '        '} ${String(numberAt(counts, place)).padStart(6)}`);
  }
  lines.push(MARK_CLOSE);
  return lines.join('\n');
}

function jsonOf(counts, { fabricated }) {
  const out = { kit: KIT, version: versionOf(), ...(fabricated ? { fabricated } : {}) };
  for (const { at: place } of TABLE) {
    const [part, key] = place.split('.');
    if (key === undefined) out[part] = numberAt(counts, place);
    else (out[part] ??= {})[key] = numberAt(counts, place);
  }
  return JSON.stringify(out, null, 2);
}

/** One line for each count that is not the planted one, or the line that says there is none. */
function selfTest(counts, planted) {
  const lines = [];
  for (const { label, at: place } of TABLE) {
    const right = at(planted, place);
    if (right !== undefined && numberAt(counts, place) !== right) lines.push(`self-test: ${label} is ${numberAt(counts, place)}, planted ${right}`);
  }
  return { ok: lines.length === 0, said: lines.length ? lines.join('\n') : 'self-test: every count is the planted one' };
}

// ── the command ────────────────────────────────────────────────────────────────

/** `problem` says what is wrong with an argument, never what was given: that can be a path. */
export function parseArgs(argv) {
  const o = { mode: 'count', roots: [], home: null, days: 30, json: false, problem: null };
  const wrong = (problem) => ({ ...o, problem });
  const valued = new Set(['--root', '--home', '--days']);
  let chosen = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { ...o, mode: 'help' };
    if (arg === '--json') { o.json = true; continue; }
    if (arg === '--demo') { o.mode = 'demo'; continue; }
    if (!valued.has(arg)) return wrong('there is an argument it does not know');
    chosen = true;
    i += 1;
    const value = argv[i];
    if (arg === '--days') {
      o.days = /^\d{1,4}$/.test(value ?? '') ? Number(value) : 0;
      if (o.days < 1 || o.days > 3650) return wrong('--days takes a whole number from 1 to 3650');
    } else if (!value || value.startsWith('--')) return wrong(`${arg} takes a folder`);
    else if (arg === '--root') o.roots.push(value);
    else o.home = value;
  }
  return o.mode === 'demo' && chosen ? wrong('--demo counts a history of its own: no other folder and no other days') : o;
}

/** The config folders as whole paths, one given in two spellings once. */
function foldersOf(roots) {
  const byKey = new Map();
  for (const root of roots.map((r) => path.resolve(r))) { const key = pathKey(root, { win: process.platform === 'win32' }) ?? root; if (!byKey.has(key)) byKey.set(key, root); }
  return [...byKey.values()];
}

/** --help: this file's own header. */
function helpText() {
  const lines = fs.readFileSync(SELF, 'utf8').split('\n').slice(1);
  return lines.slice(0, lines.findIndex((l) => !l.startsWith('//'))).map((l) => l.replace(/^\/\/ ?/, '').trimEnd()).join('\n');
}

/**
 * @param {string[]} [argv] @param {{log?:Function, err?:Function, env?:object, now?:() => number}} [io]
 * @param {object|null} [planted] what --demo is to find; left out, the answer the planted history comes with
 * @returns {Promise<0|1|2>} the exit code
 */
export async function main(argv = process.argv.slice(2), { log = console.log, err = console.error, env = process.env, now = Date.now } = {}, planted = null) {
  const o = parseArgs(argv);
  if (o.mode === 'help') { log(helpText()); return 0; }
  if (o.problem) { err(`count-relations: ${o.problem} (see --help)`); return 2; }
  const fabricated = o.mode === 'demo';
  let made = null;
  try {
    let roots = foldersOf(o.roots.length ? o.roots : [claudeRoot(env)]);
    let home = path.resolve(o.home ?? centaurHome(env));
    let answer = planted;
    if (fabricated) {
      const { PLANTED, plantRelations } = await import('../fixtures/relations.js');
      made = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-count-'));
      ({ roots, home } = plantRelations(made, now()));
      answer ??= PLANTED;
    }
    const got = await countIn({ roots, home, days: o.days, now, err });
    const counts = tally(got, { accounts: roots.length, days: o.days, peakMB: Math.round(process.resourceUsage().maxRSS / 1024) });
    log((o.json ? jsonOf : tableOf)(counts, { fabricated }));
    if (!fabricated) return got.unread ? 1 : 0;
    const { ok, said } = selfTest(counts, answer);
    (o.json ? err : log)(said);
    return ok ? 0 : 1;
  } catch (error) {
    // Its message can hold a path. A code is a word of Node's or of the system's.
    err(`count-relations: stopped: ${/^[A-Z][A-Z0-9_]*$/.test(error?.code) ? error.code : 'an error of its own'}`);
    return 1;
  } finally {
    if (made !== null) { try { fs.rmSync(made, { recursive: true, force: true, maxRetries: 3 }); } catch { err('count-relations: the planted history could not be deleted: it is in the temp folder'); } }
  }
}

if (startedItself(import.meta.url)) process.exitCode = await main();
