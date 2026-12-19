// What Claude Code writes about a workflow run besides its transcripts (GROUND-TRUTH §1): the run record
// (<session>/workflows/<run>.json, written once, when the run ends) and the run's journal
// (<session>/subagents/workflows/<run>/journal.jsonl, appended while it runs). Neither is a transcript — D3 holds for
// transcripts — so, like the registry and a subagent's meta, they are read here: every field that is used is
// type-checked, anything else is dropped, and a file or a line that cannot be read is counted as drift (P9).
// Run ids come from the directory listing, never from a transcript, so no record can point the reader elsewhere.
import fs from 'node:fs';
import path from 'node:path';
import { Tail } from './tail.js';

/** A run record is 26–186 KB (measured); one many times that is not one. */
export const RECORD_MAX = 4 * 1024 * 1024;
/** A journal is up to 161 KB (measured). */
export const JOURNAL_MAX = 32 * 1024 * 1024;
/** One journal line: a `result` holds the agent's structured answer, which can be large, but not this large. */
export const LINE_MAX = 1024 * 1024;
/** Every list a file can grow is capped (D16): agents of one run, phases, runs of one session. */
const AGENTS_MAX = 256;
const PHASES_MAX = 64;
const RUNS_MAX = 200;
const RESULT_KEEP = 300;
const RUN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const { O_RDONLY, O_NONBLOCK = 0, O_NOFOLLOW = 0 } = fs.constants;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const whole = (v) => { const n = num(v); return n === null ? null : Math.max(0, Math.round(n)); };
const timeOf = (v) => { if (typeof v === 'number') return num(v); const ms = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(ms) ? ms : null; };
/** A tally whose keys come from a file: "__proto__" is an ordinary key. */
function tally(counts, key, n = 1) {
  if (Object.hasOwn(counts, key)) counts[key] += n;
  else Object.defineProperty(counts, key, { value: n, writable: true, enumerable: true, configurable: true });
}
const kindOf = (v) => (typeof v === 'string' ? v.replace(/[^\w.-]/g, '').slice(0, 40) || '?' : '?');

/**
 * The text of a structured answer, to show: a string as it is, anything else as compact JSON — written only as far as
 * it is shown (an answer can be a megabyte, or nested deeper than JSON.stringify can follow).
 */
function answerText(value, max = RESULT_KEEP * 4) {
  if (typeof value === 'string') return value.slice(0, max);
  let out = '';
  const put = (v, depth) => {
    if (out.length > max) return;
    if (typeof v === 'string') out += JSON.stringify(v.slice(0, max));
    else if (v === null || typeof v !== 'object') out += String(v);
    else if (depth >= 6) out += Array.isArray(v) ? '[…]' : '{…}';
    else {
      const list = Array.isArray(v);
      out += list ? '[' : '{';
      let n = 0;
      for (const key of list ? v.keys() : Object.keys(v)) {
        if (out.length > max) break;
        out += `${n++ ? ',' : ''}${list ? '' : `${JSON.stringify(key.slice(0, 80))}:`}`;
        put(v[key], depth + 1);
      }
      out += list ? ']' : '}';
    }
  };
  put(value, 0);
  return out.slice(0, max);
}

/**
 * A run record (measured shape, GROUND-TRUTH §1), reduced to what the views use.
 * `show(value)`: what the index does to a text it only shows (masked, then cut) · `keep(value, max)`: to an id it reads by
 * · `seal(value)`: to an id it matches with a file's name (a subagent's id).
 * @returns {{record:object|null, drift:Record<string,number>}}
 */
export function parseRecord(value, { show = (v) => str(v) ?? '', keep = (v) => str(v) ?? '', seal = (v) => v } = {}) {
  const drift = {};
  if (!isObj(value) || typeof value.status !== 'string' || !value.status) { tally(drift, 'workflow-record'); return { record: null, drift }; }
  const phases = (Array.isArray(value.phases) ? value.phases : []).slice(0, PHASES_MAX).filter(isObj).map((p) => ({ title: show(p.title) || null })).filter((p) => p.title);
  const progress = Array.isArray(value.workflowProgress) ? value.workflowProgress : [];
  const agents = [];
  for (const p of progress) {
    if (!isObj(p) || p.type !== 'workflow_agent') continue;
    if (agents.length >= AGENTS_MAX) { tally(drift, 'workflow-record:agents'); break; }
    const startTs = timeOf(p.startedAt);
    const ms = whole(p.durationMs);
    const written = str(p.agentId);
    agents.push({
      agentId: written ? seal(written.slice(0, 200)) : null, label: show(p.label), phase: show(p.phaseTitle) || null, state: keep(p.state, 40) || null,
      model: show(p.model) || null, startTs, queuedAt: timeOf(p.queuedAt), ms, endTs: startTs !== null && ms !== null ? startTs + ms : null,
      tokens: whole(p.tokens) ?? 0, tools: whole(p.toolCalls) ?? 0,
      lastTool: str(p.lastToolName) ? { name: show(p.lastToolName), since: timeOf(p.lastProgressAt) } : null,
      result: str(p.resultPreview) !== null ? show(p.resultPreview) || null : null,
    });
  }
  const startTs = timeOf(value.startTime);
  return {
    record: {
      status: keep(value.status, 40), taskId: keep(value.taskId, 64) || null, name: show(value.workflowName) || null, summary: show(value.summary) || null, error: show(value.error) || null,
      startTs, ms: whole(value.durationMs), phases, agents,
      totals: { tokens: whole(value.totalTokens), tools: whole(value.totalToolCalls), agents: whole(value.agentCount) },
    },
    drift,
  };
}

export const newJournal = () => ({ launched: 0, agents: new Map(), drift: {} });

/**
 * Folds one parsed journal record (measured: `launched`; `started` {key, agentId, label, phase}; `result` {key,
 * agentId, result, toolsUsed}; `failed` named in 2.1.332). An agent is known by its id; a record that names none, or
 * a kind not known here, is counted as drift. At most AGENTS_MAX agents are kept.
 */
export function foldJournal(j, value, { show = (v) => str(v) ?? '', seal = (v) => v } = {}) {
  if (!isObj(value) || typeof value.type !== 'string') { tally(j.drift, 'workflow-journal'); return j; }
  if (value.type === 'launched') { j.launched += 1; return j; }
  if (value.type !== 'started' && value.type !== 'result' && value.type !== 'failed') { tally(j.drift, `workflow-journal:${kindOf(value.type)}`); return j; }
  const written = str(value.agentId);
  if (!written) { tally(j.drift, 'workflow-journal'); return j; }
  const id = seal(written.slice(0, 200));
  let a = j.agents.get(id);
  if (!a) {
    if (j.agents.size >= AGENTS_MAX) { tally(j.drift, 'workflow-journal:agents'); return j; }
    a = { agentId: id, label: '', phase: null, state: 'running', result: null, order: j.agents.size };
    j.agents.set(id, a);
  }
  if (value.type === 'started') {
    a.label = show(value.label) || a.label;
    a.phase = show(value.phase) || a.phase;
  } else if (value.type === 'result') {
    a.state = 'done';
    a.result = Object.hasOwn(value, 'result') ? show(answerText(value.result)) || null : a.result;
  } else a.state = 'failed';
  return j;
}

/** A journal as the core reads it: the agents in the order they started. */
export const journalView = (j) => ({ launched: j.launched, agents: [...j.agents.values()].sort((a, b) => a.order - b.order).map(({ order, ...a }) => a) });

/**
 * Reads a small regular file without following a link and without waiting on a FIFO: opened non-blocking, checked
 * on the descriptor (D40's lesson: a FIFO planted where a file is expected freezes a reader that just reads it).
 * @returns {{text:string|null, why:string|null, mtime:number, size:number}}
 */
function readSmall(file, max) {
  let fd;
  try { fd = fs.openSync(file, O_RDONLY | O_NONBLOCK | O_NOFOLLOW); } catch { return { text: null, why: 'unreadable', mtime: 0, size: 0 }; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { text: null, why: 'not-a-file', mtime: st.mtimeMs, size: st.size };
    if (st.size > max) return { text: null, why: 'too-large', mtime: st.mtimeMs, size: st.size };
    const buf = Buffer.alloc(st.size);
    let at = 0;
    while (at < st.size) { const n = fs.readSync(fd, buf, at, st.size - at, at); if (!n) break; at += n; }
    return { text: buf.subarray(0, at).toString('utf8'), why: null, mtime: st.mtimeMs, size: st.size };
  } catch { return { text: null, why: 'unreadable', mtime: 0, size: 0 }; } finally { try { fs.closeSync(fd); } catch { /* already closed */ } }
}

const statOf = (file) => { try { return fs.lstatSync(file); } catch { return null; } };
const listDir = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

/**
 * The run records and journals of one session folder, re-read only where a file changed (its size or its time).
 * `show`, `keep`, `seal`: as for parseRecord (the index's own, so a masked export reads them as it reads the rest).
 */
export class RunFiles {
  constructor({ dir, show, keep, seal }) {
    this.dir = dir;
    this.read = { show, keep, seal };
    this.runs = new Map();          // written run id → { record, recordKey, recordDrift, journal, tail, journalMtime }
    this.reads = 0;                 // run records parsed (a cache that works keeps this still)
  }

  /** The written ids of the runs this session folder has files for: a record, or a journal's folder. */
  names() {
    const names = new Set();
    for (const d of listDir(path.join(this.dir, 'workflows'))) if (d.isFile() && d.name.endsWith('.json')) names.add(d.name.slice(0, -5));
    for (const d of listDir(path.join(this.dir, 'subagents', 'workflows'))) if (d.isDirectory()) names.add(d.name);
    return [...names].filter((n) => RUN_NAME.test(n) && n !== '.' && n !== '..').sort().slice(0, RUNS_MAX);
  }

  /**
   * Reads what changed since the last call. A run whose files are gone is dropped. `settled(name)`: a run whose record
   * was read before and whose record and journal are not looked at this time (a hot look's, see Index#refreshEntry); the
   * runs are still listed, so one that comes or goes is seen at once.
   */
  async refresh({ settled = () => false } = {}) {
    const names = this.names();
    for (const gone of [...this.runs.keys()].filter((n) => !names.includes(n))) this.runs.delete(gone);
    for (const name of names) {
      let run = this.runs.get(name);
      if (!run) { run = { record: null, recordKey: '', recordDrift: {}, journal: newJournal(), view: null, tail: null, journalMtime: 0 }; this.runs.set(name, run); }
      if (run.record && settled(name)) continue;
      this.readRecord(name, run);
      await this.readJournal(name, run);
    }
  }

  readRecord(name, run) {
    const file = path.join(this.dir, 'workflows', `${name}.json`);
    const st = statOf(file);
    const key = st ? `${st.size}|${st.mtimeMs}` : '';
    if (key === run.recordKey) return;
    run.recordKey = key;
    run.record = null;
    run.recordDrift = {};
    if (!st) return;
    const { text, why } = readSmall(file, RECORD_MAX);
    this.reads += 1;
    if (text === null) { tally(run.recordDrift, why === 'too-large' ? 'workflow-record:too-large' : 'workflow-record'); return; }
    let value;
    try { value = JSON.parse(text); } catch { tally(run.recordDrift, 'workflow-record'); return; }
    const { record, drift } = parseRecord(value, this.read);
    run.record = record;
    run.recordDrift = drift;
  }

  async readJournal(name, run) {
    const file = path.join(this.dir, 'subagents', 'workflows', name, 'journal.jsonl');
    const st = statOf(file);
    if (!st) { run.journal = newJournal(); run.tail = null; run.journalMtime = 0; return; }
    run.journalMtime = st.mtimeMs;
    if (!st.isFile()) return;
    if (st.size > JOURNAL_MAX) {
      if (run.tail !== null || !Object.hasOwn(run.journal.drift, 'workflow-journal:too-large')) { run.journal = newJournal(); tally(run.journal.drift, 'workflow-journal:too-large'); }
      run.tail = null;
      return;
    }
    if (!run.tail) { run.tail = new Tail(file); run.journal = newJournal(); run.view = null; }
    const fold = (text) => {
      if (!text.trim()) return;
      if (text.length > LINE_MAX) { tally(run.journal.drift, 'workflow-journal:too-large'); return; }
      let value;
      try { value = JSON.parse(text); } catch { tally(run.journal.drift, 'workflow-journal'); return; }
      foldJournal(run.journal, value, this.read);
    };
    if (await run.tail.readNew(fold, () => { run.journal = newJournal(); }) !== 0) run.view = null;
  }

  /**
   * The runs as the core reads them (see jobsOf): {runId, record, journal, journalMtime}, under the id as `seal` shows it.
   * A journal's view is made again only when the journal changed.
   */
  list() {
    return [...this.runs].map(([name, run]) => {
      if (run.tail && !run.view) run.view = journalView(run.journal);
      return { runId: this.read.seal(name), record: run.record, journal: run.tail ? run.view : null, journalMtime: run.journalMtime };
    });
  }

  /** The runs a run record has closed, by their ids as `seal` shows them. */
  recorded() {
    return new Set([...this.runs].filter(([, run]) => run.record).map(([name]) => this.read.seal(name)));
  }

  /** What could not be read, by kind: record and journal problems of every run. */
  drift() {
    const out = {};
    for (const run of this.runs.values()) for (const counts of [run.recordDrift, run.journal.drift]) for (const [k, n] of Object.entries(counts)) tally(out, k, n);
    return out;
  }

  /** Changes whenever what the views read from these files does. */
  signature() {
    return [...this.runs].map(([name, run]) => `${name}:${run.recordKey}:${run.tail?.offset ?? 0}`).join(',');
  }
}
