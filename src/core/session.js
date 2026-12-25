// The session reducer: folds normalized records into one compact, append-only session model.
// It keeps summaries and line references, never whole transcripts — raw content is re-read on demand.
import { normalize } from './normalize.js';
import { northStarOf, runsLocally, slashAfter } from './northstar.js';
import { keptId, sealOf, sealed } from './redact.js';
import { namesLargeWindow } from './metrics.js';
import { tailOpenOf } from './status.js';
import { VERIFYING, analyzeCommand, changedAfter, checkOf } from './shell.js';
import { wholePath } from './evidence.js';
import { asText, clip, countLines, firstLine, headline, isScratchPath, own, relPath } from './text.js';
import { AGENT_TOOLS, EDIT_TOOLS, FILE_TOOLS, SHELL_TOOLS, checkOutput, describeTool, filePathOf, isObj, prToolOutcome, toolClass } from './tools.js';
import { repoOf } from './refs.js';
import { runsPreToolUse } from './hookpoints.js';

const TEXT_KEEP = 4000;
const EVENT_KEEP = 300;           // a Monitor event, as it is shown
const EVENTS_HELD = 256;          // Monitor event texts queued and not yet seen delivered (see countEvent)
const RESTART_LOST_KEPT = 1024;   // task ids the restarts named as lost, remembered to tell a restart told again (see onRestart)
const DIRECTIVES_KEPT = 16;       // directives one hook output is read for
export const COMMAND_KEEP = 600;  // of a command's text: its `cmd`. A longer one is cut there, and says so (`cut`)
const SUBJECT_KEEP = 300;
const WORD_KEEP = 64;
const PATH_KEEP = 1024;
const ERROR_KEEP = 300;
const PRS_KEPT = 64;              // pull requests one session is linked to, the latest ones
const COMPACTIONS_KEPT = 512;     // compactions remembered with their sizes, the latest ones: a 90-hour session had 40
/**
 * Command lines longer than this are not analysed. shell.js reads a command in one pass (200,000
 * characters in about 100 ms), but every session's commands are read on the same thread: a
 * megabyte of text in one tool call must not hold up the others.
 */
const ANALYZE_MAX = 200_000;
/** A directory written as a Windows device path: `\\?\C:\x`, `\\?\UNC\host\share`. */
const DEVICE_PATH = /^[\\/]{2}[?.][\\/]/;
/** The cautious reading of a command that could not be analysed: not a check, and it may have changed files. */
const UNANALYSED = { category: 'other', masked: false, mutating: true };
/** A command that sends nothing off the machine (analyzeCommand's `outbound`): one shared empty list, not one per command. */
const NONE_SENT = Object.freeze([]);
/** A slash command's name, as one is kept: a word after the slash, never its arguments. */
const COMMAND_NAME = /^\/[\w:.-]{1,64}$/;

/**
 * @param {{id:string, file:string, project:string, agent?:object|null, mask?:((value:any)=>any)|null}} o
 *   mask: given when the session is read for an export (src/store/index.js). Every reading is
 *   taken from the records as written; the text the model keeps only to show — prompts, replies,
 *   results, commands, labels, subjects, titles, tool names, file paths, branch — is masked before it
 *   is cut, so that no cut leaves part of a secret behind. What the model also reads by — ids,
 *   statuses, the model id — is kept as written, or, where it could show a piece of a secret, as its
 *   stand-in (see keptId in redact.js), on every side of every comparison: equal stays equal, distinct stays distinct.
 */
export function createSession({ id, file, project, agent = null, mask = null }) {
  return withLedger({
    id, file, project, agent, mask,
    cwd: null,                // where the session started — it names the project
    cwdNow: null,             // where it is now: a session can change directory, and its paths are relative to this
    cwdLog: [],               // every directory it has been in, as {l: first line written there, cwd} — see cwdAt()
    branch: null, version: null, entrypoint: null, model: null,
    modelNamesLarge: null,    // when `model` shows a stand-in: whether the id as written names the large window (contextInfo reads it)
    mode: null,               // what the latest `mode` record says ("normal" is the one value measured)
    titles: { custom: null, ai: null, summary: null },
    firstTs: null, lastTs: null, lines: 0, badLines: 0, rev: 0,
    lastLine: -1,             // the line in the file of the last record read; `lines` counts the records, not the blank and broken lines between them
    lastAssistantTs: null,    // when the main transcript's last assistant record was written: Claude Code runs the status line after one (GROUND-TRUTH §5)
    errors: 0, firstError: null,   // records the reducer could not digest (see ingestLine), and the first reason
    events: [],
    // hookPoints: the model messages that held a call Centaur's PreToolUse hook runs for (src/core/hookpoints.js) — the
    // hook points a turn passed, as a stop reads them (src/store/index.js unreached, D85); hookPointMsg: the last one counted.
    counts: { prompts: 0, assistant: 0, tools: 0, toolErrors: 0, edits: 0, thinkingMs: 0, compactions: 0, meta: 0, interrupts: 0, sidechain: 0, wakes: 0, hookPoints: 0 },
    hookPointMsg: null,
    usage: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, context: 0, contextPeak: 0, messages: 0 },
    usageByMsg: new Map(),
    tools: {},
    files: new Map(),
    changeLines: [],          // lines of every observed project change: Edit/Write calls and mutating shell commands
    changes: [],              // the same changes as {l: line, t: time}; time is what orders them against a subagent's work.
                              // An Edit's or a Write's also names its file and its size (markChange). Both read through withLedger
    changesRev: 0,            // moves when a change is added, when an edit or a command that changes files has its result, which may take it back,
                              // and when a command's clock went back: a count from a time stops at a command before it (changedFilesOf)
    commands: [],
    commandById: new Map(),
    intents: [],
    pending: new Map(),
    agents: [],
    agentByTool: new Map(),
    agentsDenied: [],         // the rows of Agent calls whose result says they never ran, out of `agents`: they started no subagent
    background: [],           // work a tool call sent to the background that is not a subagent (a workflow run), by task id
    shells: [],               // Bash calls that went to the background: how each ended is its notice's (see startShell)
    monitors: [],             // Monitor calls, and the events they reported
    jobById: new Map(),       // a shell's or a monitor's task id, as it is matched → the shell or the monitor
    watching: new Map(),      // Monitor calls waiting for the task id in their result: what they watch
    restart: null,            // the latest container restart the transcript tells of, as {l, t}: what ran before it is gone
    restartLost: new Map(),   // task id → time of the restart that first named it as lost: a copy of a restart names only these (see onRestart)
    // The permission mode as far as the records say: the one the human's last prompt was written under, as written
    // ("default", "auto", …), "plan" once the session entered plan mode after it, and null once an approved plan ended that.
    // The mode the human picks later, at the approval or by a key, is in no record read here; the hooks may know it, so when
    // the records last said it is kept too (Index.modeOf).
    promptMode: null,
    promptModeTs: null,       // when the human's last prompt that named a mode was written
    // When a call after that prompt last took the session into plan mode, or out of it by a plan the human approved. A result
    // written without a time came after the records before it (0: none had one).
    planCallTs: null,
    lastPromptMode: null,     // the mode of the human's last prompt that named one other than plan mode, and when: {mode, ts}
    lastPromptTs: null,       // when the human last spoke to it: a prompt, or a message typed mid-turn
    // When the newest record that opens a turn was written, and what it was: 'prompt' (the human's, or a wake's reminder —
    // the tower's turn; a slash command that ran locally is none) or 'wake' (a turn Claude Code opened on a notification,
    // a message or a schedule). Its clock is the transcript's: the index compares it with the transcript's own times only,
    // to tell a waiter's late Stop answer from a newer turn's (src/store/desk.js wakeLateAnswer, W4-WAKE-1).
    lastTurnOpenTs: null, lastTurnOpenBy: null,
    headless: false,          // every prompt the human gave it came from `claude -p` (GROUND-TRUTH §2): nobody sits at it
    effort: null,             // the effort its latest response ran at (perTurnEffort, 2.1.337)
    rateLimit: null,          // the latest response the API refused for a rate limit: {type, status, resetsAt, t}
    prs: [],                  // pull requests it is linked to, each once: {number, url, repo, t: first seen}
    compactions: [],          // its compactions in order: {t, preTokens, postTokens, trigger}
    autocompactAt: null,      // when `/autocompact` last ran (it sets where compaction starts)
    headLost: false,          // the file starts mid-chain and was compacted before any prompt: its first request is not in it
    chainHead: null,          // the first record that carries the chain: 'orphan' when its parent is not in the file, else 'root'
    lastLocal: null,          // the slash command that last ran locally: the one a local_command record that names none is
    tasks: [],
    taskReads: new WeakMap(), // task → the id it is matched by, where the one it shows was chosen from the text around it (see taskNumberIn)
    taskLog: [],
    deliveredDirectives: new Set(),
    toldDirectives: new Set(),  // directives told as a D event since the model last spoke: one continuation's second copy is not told again
    cost: null,               // Claude Code's own end-of-session cost record, when present
    drift: { unknown: {}, attachments: {} },
    last: { kind: null, ts: null, stop: null, line: -1, apiError: false },
    lastText: null,
    lastTextMsg: null,        // API message the last text block belongs to: one report can arrive as several records
    lastMsg: null,            // API message the last assistant record belongs to
    unheard: null,            // the human's words no response has been written after yet: {msg, evs} (see holdWords)
    creating: new Map(),      // TaskCreate calls waiting for the id in their result
    editing: new Map(),       // Edit/Write calls waiting for their result: what to take back if the call failed
    wake: null,               // the event of the wake that opened the current turn, if a wake did
    slash: null,              // the most recent slash-command prompt, in case it turns out to be local
  });
}

/**
 * The ledger of changes behind `changes` and `changeLines`. A change is withdrawn (an edit whose result is an error) by
 * marking it, and the marked ones leave the next time either is read, in one pass: n edits that all fail while the
 * others are still out cost n, not n² — finding each in the arrays and splicing it out did.
 */
const LEDGER = new WeakMap();
function withLedger(s) {
  const book = { changes: [], lines: [], gone: new Set() };
  LEDGER.set(s, book);
  const read = () => {
    if (book.gone.size) {
      let k = 0;
      for (let i = 0; i < book.changes.length; i += 1) {
        if (book.gone.has(book.changes[i])) continue;
        book.changes[k] = book.changes[i]; book.lines[k] = book.lines[i]; k += 1;
      }
      book.changes.length = k; book.lines.length = k;
      book.gone.clear();
    }
    return book;
  };
  return Object.defineProperties(s, {
    changes: { enumerable: true, configurable: true, get: () => read().changes },
    changeLines: { enumerable: true, configurable: true, get: () => read().lines },
  });
}

/**
 * What the session is called: a title Claude Code or the human gave it, else the first prompt that says what the work
 * is — the one the north star falls back on (northStarOf: not "?", not "ok", not a slash command) —, else its first prompt.
 */
export function sessionTitle(s) {
  const first = northStarOf(s.intents) ?? s.intents[0];
  return s.titles.custom || s.titles.ai || s.titles.summary || (first ? headline(first.text, 80) : '') || s.agent?.description || '';
}

/**
 * Adds to a tally kept in a plain object. The keys are tool names and record types read from a
 * transcript, so "constructor" and "__proto__" have to be ordinary keys.
 */
export function tally(counts, key, n = 1) {
  if (Object.hasOwn(counts, key)) counts[key] += n;
  else Object.defineProperty(counts, key, { value: n, writable: true, enumerable: true, configurable: true });
}

/** A value the model keeps only to show, as this session shows it: masked when it has a mask (see createSession). */
const shown = (s, value) => (s.mask ? s.mask(value) : value);
/**
 * An id or a status the model reads by, cut to `max`: as written, or — when the export masks and it could show a piece
 * of a secret — its stand-in (keptId). Whatever it is compared with goes through the same: kept() when it is kept with a
 * cut, seal() when the unmasked model compares it uncut. Then two read equal masked exactly when they read equal unmasked.
 */
const kept = (s, value, max) => keptId(asText(value), max, s.mask);
const seal = (s, value) => sealed(asText(value), s.mask);

/**
 * The id an Agent result's text names (measured: a line `agentId: <id>`), as it is shown. The letters and digits after
 * "agentId: " can be the head of a longer run (`agentId: AIza…-…`), or lie inside a quoted password. So masked, the id
 * must also stand in the text as the export shows it; where it does not, it lies in something the masker took for a
 * secret, and it is shown as its stand-in, whatever it reads like on its own. That choice depends on the text around
 * it, not on the id alone, so the id is not matched by what it shows: see `readId` in onToolResult.
 */
const AGENT_ID = /agentId: ([a-zA-Z0-9]+)/;
function agentIdIn(s, written, shownText) {
  // A capture of the agent's whole report: kept as a string of its own, not as a pointer into the report (D109).
  const id = own(AGENT_ID.exec(written)?.[1] ?? '');
  if (!id) return null;
  return s.mask && AGENT_ID.exec(shownText)?.[1] !== id ? sealOf(id) : seal(s, id);
}
/**
 * The same for the number a TaskCreate result's text gives its task (`Task #7`): `shown` is what the task shows, `read`
 * what it is matched by — the number through seal(), as every other task id goes through kept().
 */
const TASK_NUMBER = /Task #(\d+)/;
function taskNumberIn(s, written, shownText) {
  const n = TASK_NUMBER.exec(written)?.[1];
  if (!n) return null;
  const read = seal(s, n);
  return { read, shown: s.mask && TASK_NUMBER.exec(shownText)?.[1] !== n ? sealOf(n) : read };
}
/** What a task is matched by: its id, unless it shows another (taskReads). */
const readOf = (s, task) => s.taskReads.get(task) ?? task.id;

/**
 * Enters a change in the ledger.
 * @param {{file:string, added:number, removed:number, write:boolean}|null} [edit] what an Edit or a Write changed: the
 *   file's full path — where the change landed, whoever made it and from wherever —, the lines it added and removed, and
 *   whether it wrote the whole file. A shell command's change names no file. An edit's change is `open` until its result
 *   comes; one whose result never came stays open.
 */
function markChange(s, ev, edit = null) {
  const book = LEDGER.get(s);
  const change = edit ? { l: ev.l, t: ev.t, p: clip(edit.file, PATH_KEEP), added: edit.added, removed: edit.removed, write: edit.write, open: true } : { l: ev.l, t: ev.t };
  book.lines.push(ev.l);
  book.changes.push(change);
  s.changesRev += 1;
  return change;
}

/**
 * A shell command that changes files after its own check (`npm test && prettier --write .`, see changedAfter): the change
 * stands after the command's line, before the next line — so its own check is before it, and a check issued after it is
 * after it —, and, for a subagent's work, which is placed by its clock, after the command started; once its result is
 * in, at the time the command ended (LATE). A change before its check keeps the command's line and time: the check came last.
 */
const LATE = new WeakMap();
function markLateChange(s, ev, c) {
  const change = markChange(s, { l: ev.l + 0.5, t: ev.t === null ? null : ev.t + 1 });
  LATE.set(c, change);
}

/** Where the session was when it wrote line `line`: the directory of the last record up to that line that names one, or null. */
export function cwdAt(s, line) {
  const log = Array.isArray(s?.cwdLog) ? s.cwdLog : [];
  let lo = 0;
  let hi = log.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (log[mid].l <= line) lo = mid + 1; else hi = mid;
  }
  return lo ? log[lo - 1].cwd : null;
}

/**
 * Does writing this file change the project? Only a scratch file does not. A file at or below the
 * directory the session started in, or the one it is in now, is judged by its path inside that
 * directory, both read alike (wholePath): where the project itself lives — under /tmp, in
 * ~/.claude/skills — says nothing.
 * `s` needs only `cwd` and `cwdNow`: the cockpit's files window asks it of a file with the directories
 * the session had when it edited it.
 */
export function changesProject(s, raw) {
  const full = wholePath(raw);
  const own = s.cwd === s.cwdNow ? [s.cwd] : [s.cwdNow, s.cwd];
  const inside = own.map((dir) => (dir ? relPath(full, wholePath(dir)) : full)).filter((rel) => rel !== full);
  return inside.length ? inside.some((rel) => !isScratchPath(rel)) : !isScratchPath(full);
}

/**
 * A file's latest edit (its id; in `editing` while its result is out). A file's edits are a chain in the order they
 * were made (`before`, `after`): a failed edit leaves the chain, and its directory goes to the edit after it if that one
 * is still out, or to the file if it was the last.
 */
const EDIT_OUT = new WeakMap();

function touchFile(s, input, name, ev) {
  const raw = filePathOf(input);
  if (!raw) return;
  const rel = relPath(raw, s.cwdNow);
  const key = clip(rel, PATH_KEEP);         // the file, as written: which files there are is a reading
  let f = s.files.get(key);
  const fresh = !f;
  if (!f) { f = { path: clip(shown(s, rel), PATH_KEEP), reads: 0, edits: 0, writes: 0, added: 0, removed: 0, first: ev.t, last: ev.t, lastLine: ev.l }; s.files.set(key, f); }
  f.last = ev.t; f.lastLine = ev.l;
  if (!EDIT_TOOLS.has(name)) { f.reads += 1; return; }
  const kind = name === 'Write' ? 'writes' : 'edits';
  let added = 0;
  let removed = 0;
  if (name === 'Write') added = countLines(input.content);
  else for (const e of Array.isArray(input.edits) ? input.edits : [input]) { added += countLines(e?.new_string); removed += countLines(e?.old_string); }
  f[kind] += 1; f.added += added; f.removed += removed;
  s.counts.edits += 1;
  // The directory this edit was written from, which its relative path is relative to: a later read of the same relative
  // path from another directory (after a `cd`) is another file, and moves `lastLine`, not this (E14).
  const editCwd = f.editCwd;
  f.editCwd = s.cwdNow;
  // Only scratch files do not change what a check verified. A file in a sibling repository does. Where the session stands
  // says what "//x" and "/c/x" are; a relative path stays relative, placed by the directory of the change's line.
  const file = wholePath(raw, /^[\\/]/.test(raw) ? s.cwdNow : null);
  const change = changesProject(s, file) ? markChange(s, ev, { file, added, removed, write: name === 'Write' }) : null;
  // Counted when it is issued — the cautious reading while the result is out — and taken back if the result is an error.
  const prev = EDIT_OUT.get(f) ?? null;
  const before = s.editing.get(prev);
  if (before) before.after = ev.id;
  s.editing.set(ev.id, { key, kind, added, removed, change, fresh, editCwd, before: prev, after: null });
  EDIT_OUT.set(f, ev.id);
}

/** An Edit or Write whose result is an error did not change the file: its line in the ledger and its change are withdrawn. */
function retractEdit(s, ev) {
  const e = s.editing.get(ev.id);
  const f = e && s.files.get(e.key);
  if (!f) return;
  f[e.kind] -= 1; f.added -= e.added; f.removed -= e.removed;
  s.counts.edits -= 1;
  // This edit leaves the file's chain of edits. The last one made gives the file back the directory before it. One made
  // before a later edit takes nothing back: that one set the directory. If it is still out, it takes over the directory
  // before this edit, for when it fails too; if its result came first (and it stood), the directory is its own. Nothing
  // here depends on the order the results come in.
  const earlier = e.before === null ? undefined : s.editing.get(e.before);
  if (earlier) earlier.after = e.after;
  if (e.after === null) {
    EDIT_OUT.set(f, e.before);
    if (e.editCwd === undefined) delete f.editCwd; else f.editCwd = e.editCwd;
  } else {
    const later = s.editing.get(e.after);
    if (later) { later.editCwd = e.editCwd; later.before = e.before; }
  }
  if (e.fresh && f.reads + f.edits + f.writes === 0) s.files.delete(e.key);
  if (e.change) LEDGER.get(s).gone.add(e.change);
}

/**
 * What shell.js makes of a command line — or the cautious reading, when it is too long or shell.js gives up on it. A
 * directory written as a device path (`\\?\C:\x`) is handed over as the drive or the share it names, as an edit reads it.
 */
function analyze(command, cwd, toolName) {
  if (command.length > ANALYZE_MAX) return UNANALYSED;
  try { return analyzeCommand(command, DEVICE_PATH.test(cwd) ? wholePath(cwd) : cwd, { shell: toolName === 'PowerShell' ? 'powershell' : 'posix' }); } catch { return UNANALYSED; }
}

function setTaskStatus(s, id, status, subject, ev) {
  let task = s.tasks.find((t) => readOf(s, t) === id);
  if (!task) { task = { id, subject: subject || `#${id}`, activeForm: null, status: 'pending' }; s.tasks.push(task); }
  if (subject) task.subject = subject;
  if (!status || status === task.status) return;
  task.status = status;
  s.taskLog.push({ id, subject: task.subject, status, ts: ev.t, line: ev.l });
  s.events.push({ k: 'K', l: ev.l, t: ev.t, id, subject: task.activeForm || task.subject, status });
}

/** Tool calls nobody is waiting for any more: the human moved on or interrupted. */
function orphanPending(s) {
  for (const ev of s.pending.values()) ev.orphan = true;
  s.pending.clear();
  s.creating.clear();
  s.editing.clear();
  s.watching.clear();
}

// ── background shells and monitors ────────────────────────────────────────────────────────────────
// A Bash call sent to the background (GROUND-TRUTH §2) answers at once: its result says where its output goes, not
// how it ended. It ends with its notice — or with a TaskStop, or with nothing at all when the container restarts.
// What the session model keeps is what the transcript says; whether one with no ending is still running is
// a reading src/core/jobs.js makes with the liveness of the process.

/** The command a background shell was started by: its outcome is the notice's, once that arrives. */
const SHELL_COMMAND = new WeakMap();

/**
 * The commands whose line is a check that ends in a command after which Claude Code does not record exit status 1 as an
 * error (analyzeCommand's softEnd). One that ends with no error recorded, and no exit code named, has not said how its
 * check went: it is `masked` from then on, with `ok` still true.
 */
const SOFT_END = new WeakSet();

function startShell(s, c, bg) {
  // Gone to the background: the launch's result proves nothing about the command (evidence.js counts no background run).
  c.background = true; c.ok = null; c.exit = null; c.ms = null;
  const taskId = kept(s, bg.id, WORD_KEEP);
  if (s.jobById.has(taskId)) return;
  const job = { kind: 'shell', taskId, toolUseId: c.id, line: c.line, startTs: c.ts, cmd: c.cmd, desc: c.desc, outputPath: bg.outputPath === null ? null : clip(shown(s, bg.outputPath), PATH_KEEP), status: null, exit: null, endTs: null, by: null };
  s.shells.push(job);
  s.jobById.set(taskId, job);
  SHELL_COMMAND.set(job, c);
}

function startMonitor(s, w, desc, ev) {
  const taskId = kept(s, w.id, WORD_KEEP);
  if (s.jobById.has(taskId)) return;
  const job = { kind: 'monitor', taskId, toolUseId: ev.id, line: ev.l, startTs: ev.t, desc, timeoutMs: w.timeoutMs || null, persistent: w.persistent, status: null, endTs: null, by: null, events: 0, lastEvent: null, lastEventTs: null, held: new Map() };
  s.monitors.push(job);
  s.jobById.set(taskId, job);
}

/** `by`: what said it ended — 'notice' (its task notice) or 'stop' (a TaskStop). */
function endJob(job, status, exit, t, by) {
  job.status = status; job.exit = exit; job.endTs = t; job.by = by;
  const c = SHELL_COMMAND.get(job);
  if (!c) return;
  c.ms = typeof t === 'number' && typeof c.ts === 'number' ? Math.max(0, t - c.ts) : null;
  if (status === 'completed') { c.exit = exit ?? 0; c.ok = c.exit === 0; if (exit === null && SOFT_END.has(c)) c.masked = true; }
  else if (status === 'failed') { c.exit = exit ?? 1; c.ok = false; if (exit === null) c.exitUnsaid = true; }
}

/**
 * One event a Monitor reported. A notice enters the prompt queue first (`queued`) and is then written once more
 * where it is delivered (GROUND-TRUTH §2): that second copy is the same event, not another. A busy session queues
 * many before it takes any, so the held copies are counted by text: up to EVENTS_HELD different texts wait for their
 * delivered copies, and past that the oldest text is let go (its delivered copy would count again).
 */
function countEvent(s, m, event, t, queued) {
  const text = clip(asText(shown(s, event)).trim(), EVENT_KEEP);
  const held = m.held.get(text) ?? 0;
  if (!queued && held > 0) { if (held === 1) m.held.delete(text); else m.held.set(text, held - 1); return; }
  m.events += 1; m.lastEvent = text; m.lastEventTs = t;
  if (queued) {
    m.held.set(text, held + 1);
    if (m.held.size > EVENTS_HELD) m.held.delete(m.held.keys().next().value);
  }
}

/** A TaskStop that worked: the task it names was stopped by the session itself. */
function stopTask(s, written, t) {
  const id = seal(s, written);
  const b = s.background.find((x) => x.taskId === id && x.endTs === null);
  if (b) { b.status = 'killed'; b.endTs = t; }
  const job = s.jobById.get(id);
  if (job && job.endTs === null) endJob(job, 'killed', null, t, 'stop');
}

/**
 * The pull request a GitHub MCP tool's input names: a number only where it is written as one, and its repository as it is
 * shown. A name that had to be cut is no repository (repoOf), so none is ever half said.
 * @returns {{number:number|null, repo:string|null}}
 */
function pullRequestIn(input, view) {
  const n = input.pullNumber;
  return { number: Number.isSafeInteger(n) && n > 0 ? n : null, repo: repoOf({ repo: `${clip(asText(view.owner), WORD_KEEP)}/${clip(asText(view.repo), SUBJECT_KEEP)}` }) };
}

function onToolUse(s, rec, block) {
  // Anything but an object is an input with no fields; describeTool still gets to show what was there.
  const input = isObj(block.input) ? block.input : {};
  // What is read comes from the input as written (`input`); what is kept to show, from the input as shown.
  const given = shown(s, block.input);
  const view = isObj(given) ? given : {};
  // The name is shown masked too (normalize masks it before it cuts it): a label is cut from it, and the tool tally and the
  // story's steps use it as a key. Nothing reads it but against fixed names, which no mask changes; what is read is block.name.
  const name = block.shown ?? block.name;
  const cwd = s.cwdNow ?? '';
  const { label, detail } = describeTool(name, given, cwd);
  const ev = { k: 'U', l: rec.line, t: rec.ts ?? s.lastTs, id: block.id, name, cls: toolClass(block.name), label, detail, done: false, err: false, ms: null, head: '', rl: null };
  // Task bookkeeping is applied when it is issued, so it keeps its place among parallel tool calls.
  if (block.name === 'TaskUpdate') setTaskStatus(s, kept(s, input.taskId, WORD_KEEP), kept(s, input.status, WORD_KEEP), clip(asText(view.subject), SUBJECT_KEEP), ev);
  if (block.name === 'TodoWrite' && Array.isArray(input.todos)) {
    const before = new Map(s.tasks.map((t) => [t.subject, t.status]));
    const todos = Array.isArray(view.todos) ? view.todos : [];
    s.tasks = input.todos.map((item, i) => {
      const t = isObj(item) ? item : {};
      const v = isObj(todos[i]) ? todos[i] : {};
      return { id: String(i + 1), subject: clip(asText(v.content), SUBJECT_KEEP), activeForm: clip(asText(v.activeForm), SUBJECT_KEEP) || null, status: kept(s, t.status, WORD_KEEP) || 'pending' };
    });
    for (const t of s.tasks) {
      if (before.get(t.subject) === t.status) continue;
      s.taskLog.push({ id: t.id, subject: t.subject, status: t.status, ts: ev.t, line: ev.l });
      if (t.status === 'in_progress') s.events.push({ k: 'K', l: ev.l, t: ev.t, id: t.id, subject: t.activeForm || t.subject, status: t.status });
    }
  }
  if (prToolOutcome(block.name)) ev.pr = pullRequestIn(input, view);
  s.events.push(ev);
  s.pending.set(block.id, ev);
  s.counts.tools += 1;
  tally(s.tools, ev.name);
  if (FILE_TOOLS.has(block.name)) touchFile(s, input, block.name, ev);
  if (SHELL_TOOLS.has(block.name)) {
    const full = asText(input.command);
    const a = analyze(full, cwd, block.name);
    const c = { id: block.id, line: rec.line, ts: ev.t, cmd: clip(asText(view.command), COMMAND_KEEP), cut: asText(view.command).length > COMMAND_KEEP, desc: clip(asText(view.description), 200), category: a.category, check: clip(asText(shown(s, checkOf(a))), COMMAND_KEEP) || null, masked: a.masked, mutating: a.mutating, elsewhere: a.elsewhere === true, checkLine: Number.isInteger(a.line) ? a.line : null, outbound: Array.isArray(a.outbound) && a.outbound.length ? a.outbound : NONE_SENT, ok: null, denied: false, exit: null, ms: null, interrupted: false, background: input.run_in_background === true };
    if (c.ts < s.commands.at(-1)?.ts) s.changesRev += 1;
    s.commands.push(c);
    s.commandById.set(block.id, c);
    if (a.softEnd) SOFT_END.add(c);
    if (a.mutating && changedAfter(a)) markLateChange(s, ev, c);
    else if (a.mutating) markChange(s, ev);
  }
  if (AGENT_TOOLS.has(block.name)) {
    const a = { toolUseId: block.id, line: rec.line, type: clip(asText(view.subagent_type), WORD_KEEP) || 'general-purpose', description: clip(asText(view.description), SUBJECT_KEEP), background: input.run_in_background === true, startTs: ev.t, endTs: null, agentId: null, status: 'running' };
    s.agents.push(a);
    s.agentByTool.set(block.id, a);
  }
  // Only its subject and form are taken from it, to show.
  if (block.name === 'TaskCreate') s.creating.set(block.id, view);
  if (block.name === 'Monitor') s.watching.set(block.id, clip(asText(view.description), SUBJECT_KEEP) || label);
}

/** A shell error whose text says its exit code: it starts with it. */
const EXIT_SAID = /^Exit code \d+/;

function onToolResult(s, rec, result) {
  const ev = s.pending.get(result.id);
  if (!ev) return;
  s.pending.delete(result.id);
  ev.done = true; ev.err = result.error; ev.rl = rec.line;
  ev.ms = rec.ts !== null && ev.t !== null ? Math.max(0, rec.ts - ev.t) : null;
  const text = shown(s, result.text);
  ev.head = result.error ? clip(text.trim(), 300) : firstLine(text, 160);
  ev.bytes = result.text.length;
  // A call that never ran is no tool error (GROUND-TRUTH §2): `denied` says so on its event, beside the `err` it keeps.
  // They are counted apart, under a key only a transcript that holds one has.
  // `blocked`: something other than the human refused it.
  if (result.blocked) ev.blocked = true;
  if (result.denied) { ev.denied = true; s.counts.denied = (s.counts.denied ?? 0) + 1; }
  else if (result.error) s.counts.toolErrors += 1;
  // A session may enter plan mode itself in the middle of a turn. A plan the human approved ends plan mode, and no record
  // read here says which mode follows it, until their next prompt. Where a key had taken the session into plan mode, the
  // prompt's own mode stands — but not the default one: a loose mode they may have picked is not to be called that.
  if ((ev.name === 'EnterPlanMode' || ev.name === 'ExitPlanMode') && !result.error) {
    if (ev.name === 'EnterPlanMode') s.promptMode = 'plan';
    else if (s.promptMode === 'plan' || s.promptMode === 'default') s.promptMode = null;
    s.planCallTs = rec.ts ?? s.lastTs ?? 0;
  }
  if (result.error) retractEdit(s, ev);
  // Set, not deleted: an object that lost a key is kept as a dictionary, several times the size, and a session holds many changes.
  const change = s.editing.get(result.id)?.change;
  if (change) { change.open = false; s.changesRev += 1; }
  s.editing.delete(result.id);
  const st = rec.structured;
  const c = s.commandById.get(result.id);
  if (c) {
    c.ok = !result.error; c.denied = result.denied === true; c.ms = ev.ms; c.interrupted = st.interrupted; c.rl = rec.line;
    c.exit = result.error ? Number(/Exit code (\d+)/.exec(result.text)?.[1] ?? 1) : 0;
    // Any other number above is filled in, or is one the text quotes. The key is there only on such a command.
    if (result.error && !EXIT_SAID.test(result.text)) c.exitUnsaid = true;
    if (c.mutating) s.changesRev += 1;
    const late = LATE.get(c);
    if (late && rec.ts !== null && (late.t === null || rec.ts > late.t)) late.t = rec.ts;
    // A check that failed is what the human decides on next: its head, its tail and the lines that name failures.
    if (result.error && VERIFYING.has(c.category)) ev.head = checkOutput(asText(text));
    if (st.bgTask && !result.error) startShell(s, c, st.bgTask);
    else if (!result.error && SOFT_END.has(c)) c.masked = true;
  }
  const watched = s.watching.get(result.id);
  if (watched !== undefined) {
    s.watching.delete(result.id);
    if (st.watch && !result.error) startMonitor(s, st.watch, watched, ev);
  }
  if (st.stopped && !result.error) stopTask(s, st.stopped.id, rec.ts ?? ev.t);
  const a = s.agentByTool.get(result.id);
  if (a) {
    // readId: the id as the unmasked model reads it — what its notice and its transcript are matched by (never shown).
    // The id read from the result's text is a capture of that text: clip() makes it a string of its own (D109).
    a.readId = clip(asText(st.agentId), WORD_KEEP) || clip(AGENT_ID.exec(asText(result.text))?.[1], WORD_KEEP) || null;
    a.agentId = kept(s, st.agentId, WORD_KEEP) || agentIdIn(s, result.text, text);
    // resultStatus: the status the result itself gave, null where it gave none. `status` says how the subagent stands, and
    // its notice writes over it: how the call ended is read from this one (outcome.js doneOf).
    a.resultStatus = kept(s, st.status, WORD_KEEP) || null;
    a.status = result.error ? 'failed' : (a.resultStatus ?? 'completed');
    a.endTs = a.status === 'async_launched' ? null : rec.ts;
    // Claude Code can send an agent to the background by itself: the result says so, whatever the call asked for.
    if (a.status === 'async_launched') a.background = true;
    if (result.denied) {
      // Taken out where it stands, looked for from the end, where a call just answered is: the list is not copied for each.
      const at = s.agents.lastIndexOf(a);
      if (at >= 0) s.agents.splice(at, 1);
      s.agentsDenied.push(a);
    }
  } else if (st.launched && !result.error && !s.background.some((b) => b.taskId === seal(s, st.launched))) {
    // Any other tool whose result says "launched in the background" (a workflow run): open until its task notice arrives.
    s.background.push({ taskId: kept(s, st.launched, WORD_KEEP), toolUseId: result.id, tool: ev.name, type: clip(shown(s, st.taskType), WORD_KEEP) || null, runId: kept(s, st.runId, WORD_KEEP) || null, label: clip(shown(s, st.launchName), SUBJECT_KEEP) || ev.label, line: ev.l, startTs: ev.t, endTs: null, status: 'running' });
  }
  // What the notifications were is only known once they are read: a fired trigger makes this turn a scheduled check-in.
  if (st.notified === 'schedule' && (s.wake?.wake === 'ci_review' || s.wake?.wake === 'other')) s.wake.wake = 'schedule';
  const created = s.creating.get(result.id);
  if (created) {
    s.creating.delete(result.id);
    if (result.error) return;
    const given = kept(s, st.taskId, WORD_KEEP);
    const number = given ? null : taskNumberIn(s, result.text, text);
    const fallback = String(s.tasks.length + 1);
    const read = given || (number?.read ?? fallback);
    const id = given || (number?.shown ?? fallback);
    if (s.tasks.some((t) => readOf(s, t) === read)) return;
    const task = { id, subject: clip(asText(created.subject), SUBJECT_KEEP), activeForm: clip(asText(created.activeForm), SUBJECT_KEEP) || null, status: 'pending' };
    s.tasks.push(task);
    if (id !== read) s.taskReads.set(task, read);
  }
}

/**
 * The human's words (a P or a D event) that the session has not read yet. A response already being written when they
 * arrived was asked for without them, and it goes on for as many records as it has: `msg` is its id. The first record
 * of another message is the first thing written after they were read: its line is their `heard` (heardAt).
 */
function holdWords(s, ev) {
  s.unheard ??= { msg: s.lastMsg, evs: [] };
  s.unheard.evs.push(ev);
}
/** A record that names no message is a message of its own. */
function heardAt(s, rec) {
  if (s.unheard && (!rec.msgId || rec.msgId !== s.unheard.msg)) {
    for (const ev of s.unheard.evs) ev.heard = rec.line;
    s.unheard = null;
  }
  s.lastMsg = rec.msgId;
}

function onAssistant(s, rec) {
  s.counts.assistant += 1;
  s.toldDirectives.clear();
  heardAt(s, rec);
  // Read as written; shown as normalize keeps it (masked, a stand-in may stand for it — then what it names is kept beside it).
  if (rec.modelId && !rec.modelId.startsWith('<')) {
    s.model = rec.model;
    s.modelNamesLarge = rec.model === rec.modelId ? null : namesLargeWindow(rec.modelId);
  }
  // A message Claude Code wrote itself (an API error) reports no usage of its own: the gauge keeps the last real reading.
  if (rec.usage && rec.msgId && !rec.synthetic) {
    const prev = s.usageByMsg.get(rec.msgId);
    const u = s.usage;
    if (prev) { u.input -= prev.input; u.output -= prev.output; u.cacheRead -= prev.cacheRead; u.cacheCreate -= prev.cacheCreate; } else u.messages += 1;
    u.input += rec.usage.input; u.output += rec.usage.output; u.cacheRead += rec.usage.cacheRead; u.cacheCreate += rec.usage.cacheCreate;
    s.usageByMsg.set(rec.msgId, rec.usage);
    u.context = rec.usage.input + rec.usage.cacheRead + rec.usage.cacheCreate;
    u.contextPeak = Math.max(u.contextPeak, u.context);
  }
  if (rec.thinkingMs) s.counts.thinkingMs += rec.thinkingMs;
  if (rec.effort) s.effort = kept(s, rec.effort, WORD_KEEP);
  if (rec.rateLimit) s.rateLimit = { type: kept(s, rec.rateLimit.type, WORD_KEEP) || null, status: kept(s, rec.rateLimit.status, WORD_KEEP) || null, resetsAt: rec.rateLimit.resetsAt, t: rec.ts ?? s.lastTs };
  for (const b of rec.blocks) {
    if (b.type === 'text' && b.text.trim()) {
      const said = shown(s, b.text);
      const text = clip(said, TEXT_KEEP);
      // cont: another text block of the message the previous text belongs to — one report, not two. cut: the text is
      // the first part of a longer one (clip() ends it in "…"); only this says so, not its length or its last character.
      // limited: the API's refusal for a rate limit, in Claude Code's words.
      const ev = { k: 'A', l: rec.line, t: rec.ts ?? s.lastTs, text, stop: rec.stop, apiError: rec.apiError, cont: rec.msgId !== null && rec.msgId === s.lastTextMsg };
      if (said.length > TEXT_KEEP) ev.cut = true;
      if (rec.rateLimit) ev.limited = true;
      s.events.push(ev);
      s.lastText = { line: rec.line, ts: rec.ts, text };
      s.lastTextMsg = rec.msgId;
    } else if (b.type === 'thinking') {
      s.events.push({ k: 'H', l: rec.line, t: rec.ts ?? s.lastTs, ms: rec.thinkingMs });
    } else if (b.type === 'tool_use') onToolUse(s, rec, b);
  }
  // A message that held a call our PreToolUse runs for passed a hook point, once however many of its records or calls
  // say so: a message's records come one after another. Counted as its usage is (a message Claude Code wrote itself has none).
  if (rec.msgId && !rec.synthetic && rec.msgId !== s.hookPointMsg && rec.blocks.some((b) => b.type === 'tool_use' && runsPreToolUse(b.name))) {
    s.counts.hookPoints += 1;
    s.hookPointMsg = rec.msgId;
  }
  // rateLimited: the response is the API's refusal for a rate limit (s.rateLimit says which): the turn waits for it to lift.
  s.last = { kind: 'assistant', ts: rec.ts ?? s.lastTs, stop: rec.stop, line: rec.line, apiError: rec.apiError === true, ...(rec.rateLimit ? { rateLimited: true } : {}) };
  s.lastAssistantTs = rec.ts ?? s.lastTs;
}

function onPrompt(s, rec, t) {
  // A wake's reminder (normalize marks it, isWakeText; never the human's prompt), whatever record it came in (W4 A3): the
  // directives it hands over were delivered, and the story tells them from here, each in full — the text below is cut at
  // TEXT_KEEP, a wake's may run past. A directive already told since the model last spoke is not told again (M9): a
  // reminder written twice, in two shapes, is one wake — its copy tells nothing and opens nothing.
  let handed = null;
  if (rec.woke === true) {
    const carried = (Array.isArray(rec.directives) ? rec.directives : []).slice(0, DIRECTIVES_KEPT);
    for (const d of carried) s.deliveredDirectives.add(d.id);
    handed = carried.filter((d) => !s.toldDirectives.has(d.id));
    if (carried.length && !handed.length) return;
    for (const d of handed) s.toldDirectives.add(d.id);
  }
  // A wake's reminder that came as context (a queued command, a meta record, a hook's output) goes into the turn that has
  // not ended, if one has not; once that turn has ended — and always as a record that opens a turn — it opens the tower's
  // (W4 A4: whether the turn ended, not whether there is one). A message the human typed mid-turn stays in the turn.
  const queued = rec.woke === true ? rec.queued === true && tailOpenOf(s) : rec.queued === true;
  const text = clip(shown(s, rec.text), TEXT_KEEP);
  const ev = { k: 'P', l: rec.line, t, text, human: rec.human, mode: rec.mode, queued, ...(rec.command ? { slash: true } : {}) };
  if (handed) Object.assign(ev, { woke: true, directives: handed.map((d) => ({ id: kept(s, d.id, WORD_KEEP), text: clip(shown(s, d.text), TEXT_KEEP) })) });
  s.events.push(ev);
  holdWords(s, ev);
  const prevPrompt = { ts: s.lastPromptTs, mode: s.promptMode, modeTs: s.promptModeTs, planTs: s.planCallTs, lastMode: s.lastPromptMode, headless: s.headless, openTs: s.lastTurnOpenTs, openBy: s.lastTurnOpenBy };
  s.lastTurnOpenTs = t;
  s.lastTurnOpenBy = 'prompt';
  if (rec.human) {
    // Headless while every prompt it was given is a `claude -p` one: a human-origin prompt after them (the session was
    // resumed at a terminal) makes it a session somebody sits at, for good.
    s.headless = rec.headless === true && (s.headless || s.intents.length === 0);
    s.lastPromptTs = t;
    if (rec.mode) {
      s.promptMode = kept(s, rec.mode, WORD_KEEP);
      s.promptModeTs = t;
      s.planCallTs = null;
      if (rec.mode !== 'plan') s.lastPromptMode = { mode: s.promptMode, ts: t };
    }
  }
  if (queued) {                                             // a steer typed mid-turn: the turn keeps running
    if (rec.human) s.intents.push({ n: s.intents.length + 1, line: rec.line, ts: t, text, queued: true });
    return;
  }
  const prevLast = s.last;
  let intent = null;
  s.wake = null;
  if (rec.human) {
    orphanPending(s);
    s.counts.prompts += 1;
    intent = { n: s.intents.length + 1, line: rec.line, ts: t, text };
    s.intents.push(intent);
  }
  s.last = { kind: 'prompt', ts: t, stop: null, line: rec.line, apiError: false };
  s.slash = rec.command ? { ev, intent, prevLast, prevPrompt, command: rec.command } : null;
  // A wrapper written as local (rowSource "local", 2.1.337) never reached the model, whatever its name (runsLocally).
  if (runsLocally(rec)) markLocal(s);
}

/** Undoes the bookkeeping of a slash command that turned out to run locally (it never reached the model). */
function markLocal(s) {
  const { ev, intent, prevLast, prevPrompt, command } = s.slash;
  s.slash = null;
  ev.local = true;
  if (intent) {
    s.intents.splice(s.intents.indexOf(intent), 1);
    s.intents.forEach((x, i) => { x.n = i + 1; });
    s.counts.prompts -= 1;
  }
  s.last = prevLast;
  s.lastPromptTs = prevPrompt.ts; s.promptMode = prevPrompt.mode; s.promptModeTs = prevPrompt.modeTs; s.planCallTs = prevPrompt.planTs; s.lastPromptMode = prevPrompt.lastMode; s.headless = prevPrompt.headless;
  s.lastTurnOpenTs = prevPrompt.openTs; s.lastTurnOpenBy = prevPrompt.openBy;
  // Only its name is kept (a word: never its arguments), and only to tell which command a local_command record is.
  s.lastLocal = { command: COMMAND_NAME.test(command ?? '') ? command : null, line: ev.l };
}

/**
 * The record a local slash command's output is written as (system local_command, 2.1.337): it proves the command before
 * it ran locally, and says which command ran — itself (`commandRun`), or as the wrapper right before it named it.
 */
function onLocalCommand(s, rec, t) {
  if (s.slash) markLocal(s);
  const command = rec.command ?? s.lastLocal?.command ?? null;
  s.lastLocal = null;
  if (command === '/autocompact') s.autocompactAt = t;
}

/**
 * A pull request the session is linked to: kept once (by repository and number), at the time it was first seen. Its URL
 * and repository come as normalize keeps what is only shown (masked for an export).
 */
function onPrLink(s, rec, t) {
  const { number, url, repo } = rec.pr;
  if (number === null) return;
  if (s.prs.some((p) => p.number === number && p.repo === repo)) return;
  s.prs.push({ number, url, repo, t });
  if (s.prs.length > PRS_KEPT) s.prs.shift();
}

/**
 * A background task reported back (see taskNotice in normalize.js): the agent, the launched task, the shell or the
 * monitor with that id is closed — or a Monitor's event is counted. A container restart closes nothing by id: it is
 * remembered, and what was launched before it and never reported back is not known to run any more (src/core/jobs.js).
 * `rec`: the record the notice came in — a queue record is the notice's first copy.
 */
function closeBackground(s, notice, t, rec) {
  if (notice.restart) { onRestart(s, notice.lost ?? [], t, rec.line); return; }
  const id = seal(s, notice.taskId);
  const job = s.jobById.get(id);
  if (job?.kind === 'monitor' && typeof notice.event === 'string') countEvent(s, job, notice.event, t, rec.kind === 'task_notice');
  if (!notice.status) return;
  const status = kept(s, notice.status, WORD_KEEP);
  const a = s.agents.find((x) => x.readId === notice.taskId);
  if (a) { a.status = status; a.endTs = t; }
  const b = s.background.find((x) => x.taskId === id);
  if (b) { b.status = status; b.endTs = t; }
  if (job && job.endTs === null) endJob(job, status, notice.exit ?? null, t, 'notice');
}

/**
 * A container restart, where it was first told. Claude Code tells one restart more than once — its harness reminder, and
 * its notice delivered when the session is next free, measured 4.5 minutes later with turns and launches in between
 * (GROUND-TRUTH §2) — and each copy names the work it lost by task id. A task is lost once, so a restart that names only
 * tasks a restart already told of is that restart told again: it does not move the line past what was launched since.
 * One that names none cannot be told from a new restart, and is read as one.
 */
function onRestart(s, lost, t, line) {
  const ids = lost.map((id) => seal(s, id));
  if (ids.length && ids.every((id) => s.restartLost.has(id))) return;
  for (const id of ids) {
    if (!s.restartLost.has(id)) s.restartLost.set(id, t);
    if (s.restartLost.size > RESTART_LOST_KEPT) s.restartLost.delete(s.restartLost.keys().next().value);
  }
  s.restart = { l: line, t };
}

/**
 * A hook handed the session the human's directives: they were delivered (observed), and the story can tell where, with
 * the words they arrived with (GROUND-TRUTH §2–§3). One Stop continuation can be written twice — the hook_blocking_error
 * attachment (2.1.332) and the isMeta feedback record (2.1.332 and 2.1.334) — and is one D event, at the first copy: a
 * directive already told since the model last spoke is not told again. Before anything else happened there is no turn
 * to tell it in.
 */
function onDirectives(s, rec, t) {
  for (const d of rec.directives) s.deliveredDirectives.add(d.id);
  const fresh = rec.directives.slice(0, DIRECTIVES_KEPT).filter((d) => !s.toldDirectives.has(d.id));
  if (!fresh.length || s.last.kind === null) return;
  for (const d of fresh) s.toldDirectives.add(d.id);
  const ev = { k: 'D', l: rec.line, t, hook: kept(s, rec.hookEvent, WORD_KEEP) || null, directives: fresh.map((d) => ({ id: kept(s, d.id, WORD_KEEP), text: clip(shown(s, d.text), TEXT_KEEP) })) };
  s.events.push(ev);
  holdWords(s, ev);
}

/** Applies one normalized record. Mutates and returns the session. */
export function apply(s, rec) {
  s.rev += 1;
  // Older versions stored subagent traffic inline; it must not bleed into the main session's numbers.
  if (rec.sidechain && !s.agent) { s.counts.sidechain += 1; return s; }
  if (rec.ts !== null) { s.firstTs ??= rec.ts; s.lastTs = Math.max(s.lastTs ?? 0, rec.ts); }
  if (rec.cwd) {
    s.cwd ??= rec.cwd;
    if (rec.cwd !== s.cwdNow) s.cwdLog.push({ l: rec.line, cwd: clip(rec.cwd, PATH_KEEP) });
    s.cwdNow = rec.cwd;
  }
  if (rec.branch) s.branch = rec.branch;
  if (rec.version) s.version = rec.version;
  if (rec.entrypoint) s.entrypoint = rec.entrypoint;
  // The first record of the conversation's chain: does the file hold the record it follows? (GROUND-TRUTH §2)
  if (s.chainHead === null && rec.uuid !== null) s.chainHead = typeof rec.parent === 'string' ? 'orphan' : 'root';
  const t = rec.ts ?? s.lastTs;
  // What this record says of a slash command still pending (slashAfter): it ran locally, or the conversation went on past
  // it and it stands as the human's prompt. A local_command record is its own case below: it also says which command ran.
  const after = s.slash ? slashAfter(rec) : null;
  if (after === 'local' && rec.kind !== 'local_command') markLocal(s);
  else if (after === 'sent') s.slash = null;
  switch (rec.kind) {
    case 'prompt': onPrompt(s, rec, t); break;
    case 'assistant': onAssistant(s, rec); break;
    case 'tool_result':
      for (const r of rec.results) onToolResult(s, rec, r);
      s.last = { kind: 'tool_result', ts: t, stop: null, line: rec.line, apiError: false };
      break;
    case 'meta':
      s.counts.meta += 1;
      if (rec.notice) closeBackground(s, rec.notice, t, rec);
      // A wake's reminder injected as context (W4 A3): filed as a woken prompt is, into a turn that has not ended or as the
      // tower's turn (onPrompt).
      if (rec.woke === true) onPrompt(s, { ...rec, human: false, queued: true, mode: null }, t);
      else if (rec.directives?.length) onDirectives(s, rec, t);
      break;
    case 'interrupt':
      s.counts.interrupts += 1;
      orphanPending(s);
      s.events.push({ k: 'I', l: rec.line, t });
      s.last = { kind: 'interrupt', ts: t, stop: null, line: rec.line, apiError: false };
      break;
    case 'compact':
      s.counts.compactions += 1;
      s.events.push({ k: 'C', l: rec.line, t, trigger: rec.trigger, preTokens: rec.preTokens });
      s.compactions.push({ t, preTokens: rec.preTokens, postTokens: rec.postTokens ?? null, trigger: rec.trigger === null ? null : kept(s, rec.trigger, WORD_KEEP) });
      if (s.compactions.length > COMPACTIONS_KEPT) s.compactions.shift();
      // Compacted before any prompt, in a file whose first record follows one it does not hold: what the session was
      // first asked is not in this file (measured once, GROUND-TRUTH §2). The north star then names a later request.
      if (s.chainHead === 'orphan' && s.intents.length === 0) s.headLost = true;
      break;
    case 'local_command': onLocalCommand(s, rec, t); break;
    case 'pr_link': onPrLink(s, rec, t); break;
    case 'task_notice': closeBackground(s, rec, t, rec); break;
    case 'wake': {
      // A turn the human did not start. It is a turn boundary like a prompt, but nobody's intent.
      s.counts.wakes += 1;
      s.wake = { k: 'W', l: rec.line, t, wake: rec.wake, status: rec.notice?.status ? kept(s, rec.notice.status, WORD_KEEP) : null };
      // A subagent's result, handed back: said in `status`, where a background task's wake says how the task ended, with
      // the subagent's id when the record names it.
      if (rec.sender?.handback) {
        s.wake.status = 'handback';
        const agentId = kept(s, rec.sender.id, WORD_KEEP);
        if (agentId) s.wake.agentId = agentId;
      }
      s.events.push(s.wake);
      s.lastTurnOpenTs = t;
      s.lastTurnOpenBy = 'wake';
      if (rec.notice) closeBackground(s, rec.notice, t, rec);
      s.last = { kind: 'wake', ts: t, stop: null, line: rec.line, apiError: false };
      break;
    }
    case 'mode': if (rec.mode) s.mode = rec.mode; break;
    case 'cost': s.cost = { usd: rec.usd, apiMs: rec.apiMs, toolMs: rec.toolMs, linesAdded: rec.linesAdded, linesRemoved: rec.linesRemoved }; break;
    case 'title': if (rec.text) s.titles[rec.source === 'custom-title' ? 'custom' : rec.source === 'ai-title' ? 'ai' : 'summary'] = clip(shown(s, rec.text), 160); break;
    case 'system': if (rec.level === 'error' || rec.subtype === 'api_error') s.events.push({ k: 'S', l: rec.line, t, text: clip(shown(s, rec.text || rec.subtype || 'error'), 300) }); break;
    case 'attachment':
      tally(s.drift.attachments, rec.attachment);
      // A hook's output that carries a wake's reminder (W4 A3): filed as a woken prompt is (onPrompt).
      if (rec.woke === true) onPrompt(s, { ...rec, human: false, queued: true, mode: null }, t);
      else if (rec.directives?.length) onDirectives(s, rec, t);
      if (rec.notice) closeBackground(s, rec.notice, t, rec);
      break;
    case 'unknown': tally(s.drift.unknown, shown(s, rec.rawType)); break;      // a key, shown: see onToolUse
    default: break;
  }
  return s;
}

/**
 * Parses and applies one transcript line. Blank lines are ignored; broken JSON is counted.
 * It never throws. normalize() and apply() are written to take any record, but if one of them
 * fails anyway that is a bug here, not a reason to lose the session — or, since one scan reads
 * every session, all of them. The record is counted in `errors` and reading goes on.
 */
export function ingestLine(s, text, line) {
  if (typeof text !== 'string' || !text.trim()) return false;
  let raw;
  try { raw = JSON.parse(text); } catch { s.badLines += 1; return false; }
  s.lines += 1;
  s.lastLine = line;
  try {
    apply(s, normalize(raw, line, s.mask));
  } catch (err) {
    s.errors += 1;
    s.firstError ??= clip(asText(err?.message) || 'unknown error', ERROR_KEEP);
    s.rev += 1;                                           // the model did change: a record was lost
  }
  return true;
}
