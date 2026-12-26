// Compresses a session's event stream into a hierarchy a person can hold in their head:
// turn (one human prompt, or one wake) → phase (one stated intention) → step (one burst of similar tool calls).
import { AGENT_TOOLS, askKind } from './tools.js';
import { headline } from './text.js';
import { DIRECTIVE_MARK } from './normalize.js';
import { cwdAt } from './session.js';
import { unfinishedOf, handedAtEnd } from './status.js';

/** Phases that hold the human's words, not the session's: a message typed mid-turn, a queued prompt a hook delivered. */
export const HUMAN_SOURCES = new Set(['steer', 'directive']);
/** The human's text of a delivered directive, without the markers the hook put around it. */
const directiveText = (text) => String(text ?? '').replace(DIRECTIVE_MARK, '').replace(/^\s+/, '').trimEnd();
/** How many directives one continuation opens phases for: what a hook delivers at once is a handful, never a list to grow. */
const DIRECTIVES_KEPT = 8;

const LABELS_KEPT = 4;
const ITEMS_KEPT = 40;
/**
 * What a turn nobody typed is called, by what woke it (normalize.js wakeKind; `tower`: the tower's wake waiter, D93, known
 * by its record: normalize.js marks it `woke`, isWakeText). The interface words it from `wake`; this is the plain-English fallback.
 */
const WAKE_LABELS = {
  ci_review: 'PR or CI event', monitor: 'monitor event', restart: 'container restarted', task_done: 'background task finished',
  peer: 'message from another agent', schedule: 'scheduled check-in', tower: 'woken by the tower', other: 'notification',
};
/** The same where the kind alone does not say it: a background task's notice that does not say the task finished, a subagent's hand-back. */
const STATUS_LABELS = { 'task_done.failed': 'background task failed', 'task_done.update': 'background task update', 'peer.handback': 'a subagent handed back its report' };

/**
 * What woke a turn, as the key its words are kept under — the kind (an unknown one is other's), a background task's by how
 * it ended ('task_done.failed', any end but finished or failed 'task_done.update'), and a peer's message by whether it is
 * a subagent's result handed back ('peer.handback'). The interface words a turn by the same rule (web/js/words.js
 * wakeLabel); here it names the stand-in prompt and what a run of automatic turns counts (flow.js foldAuto).
 * @param {{wake?:string|null, status?:string|null}} x a W event, a turn or an index row
 * @returns {string}
 */
export function wakeKeyOf(x) {
  const kind = typeof x?.wake === 'string' && Object.hasOwn(WAKE_LABELS, x.wake) ? x.wake : 'other';
  if (kind === 'peer' && x.status === 'handback') return 'peer.handback';
  if (kind !== 'task_done' || typeof x.status !== 'string' || !x.status || x.status === 'completed') return kind;
  return x.status === 'failed' ? 'task_done.failed' : 'task_done.update';
}
const wakeLabel = (ev) => STATUS_LABELS[wakeKeyOf(ev)] ?? WAKE_LABELS[wakeKeyOf(ev)];

function newTurn(n, ev) {
  const woken = ev?.k === 'W';
  const turn = {
    n, line: ev?.l ?? 0, ts: ev?.t ?? null, prompt: woken ? wakeLabel(ev) : ev?.text ?? null, human: woken ? false : ev?.human ?? false,
    slash: !woken && ev?.slash === true,                                                    // the prompt was a slash command
    wake: woken ? (Object.hasOwn(WAKE_LABELS, ev.wake) ? ev.wake : 'other') : null,       // what started it when no prompt did
    start: ev?.t ?? null, end: ev?.t ?? null, phases: [], final: null, state: 'done', interrupted: false,
    stats: { tools: 0, errors: 0, edits: 0, commands: 0, agents: 0, files: 0, thinkingMs: 0, compactions: 0 },
    _text: null, _files: new Set(),
  };
  // How the background task that woke it ended, as its notice says, or that the peer's message is a subagent's result
  // handed back (session.js keeps both): every surface words the turn by it (web/js/words.js wakeLabel), the turn index
  // and the feed's beats carry it on.
  if (woken && turn.wake === 'task_done' && typeof ev.status === 'string' && ev.status) turn.status = ev.status;
  if (woken && turn.wake === 'peer' && ev.status === 'handback') turn.status = ev.status;
  if (!woken && ev?.heard !== undefined) turn.heard = ev.heard;      // where the prompt that opened it was read (session.js)
  return turn;
}

/** `heard`: where the human's words that opened the phase were read (session.js); no key while they are not, or in any other phase. */
const newPhase = (title, src, ev) => {
  const phase = { title, src, note: null, line: ev.l, start: ev.t, end: ev.t, steps: [], tools: 0, errors: 0 };
  if (ev.heard !== undefined) phase.heard = ev.heard;
  return phase;
};
/** A text that ended a turn, when the turn then went on anyway: it stays what it was — a report, with its words. */
const reportPhase = (ev) => ({ ...newPhase(headline(ev.text), 'report', ev), text: ev.text, ...(ev.cut ? { cut: true } : {}) });

/**
 * `session` gives an edit's item the directory the session was in when it made it (`cwd`): its `detail` is the path as
 * the session wrote it, relative to that directory, and a reader that opens the file needs it after the session moved.
 * An edit step carries it too (`cwd`), for the files past the items it keeps: a run of edit calls is made in one directory
 * (a `cd` is a command, which ends the run). A step whose calls were made in two carries null: it names neither.
 */
function addTool(turn, phase, ev, session) {
  let step = phase.steps.at(-1);
  const cwd = ev.cls === 'edit' ? cwdAt(session, ev.l) : undefined;
  if (!step || step.cls !== ev.cls) {
    step = { cls: ev.cls, count: 0, names: {}, labels: [], more: 0, errors: 0, from: ev.l, to: ev.l, start: ev.t, end: ev.t, ms: 0, open: 0, items: [], itemsMore: 0 };
    if (ev.cls === 'edit') step.cwd = cwd;
    phase.steps.push(step);
  } else if (ev.cls === 'edit' && step.cwd !== cwd) step.cwd = null;
  step.count += 1; step.to = ev.rl ?? ev.l; step.end = ev.t; step.ms += ev.ms ?? 0;
  step.names[ev.name] = (step.names[ev.name] ?? 0) + 1;
  if (!step.labels.includes(ev.label)) { if (step.labels.length < LABELS_KEPT) step.labels.push(ev.label); else step.more += 1; }
  // A denied call never ran: no error of the turn's, and no work done either. It is counted apart (`denied`), and there is
  // no such key where there was none.
  if (ev.denied) { for (const x of [step, phase, turn.stats]) x.denied = (x.denied ?? 0) + 1; }
  else if (ev.err) { step.errors += 1; phase.errors += 1; turn.stats.errors += 1; }
  if (!ev.done && !ev.orphan) step.open += 1;
  if (step.items.length < ITEMS_KEPT) {
    const item = { l: ev.l, rl: ev.rl, t: ev.t, name: ev.name, label: ev.label, detail: ev.detail, err: ev.err, done: ev.done, orphan: !!ev.orphan, ms: ev.ms, head: ev.head };
    if (ev.cls === 'edit') item.cwd = cwd;
    if (ev.denied) item.denied = true;
    // A question's or a plan's tool call keeps its id: the ledger ties it to the tower's answer by that id alone (src/core/
    // flow.js decisionsOf, D91), never by comparing the desk's clock with the transcript's. Only these: every other item
    // stays as it was, and so do the bytes of a session with no such call.
    if (askKind(ev.name) && typeof ev.id === 'string' && ev.id) item.id = ev.id;
    if (ev.pr) item.pr = ev.pr;      // the pull request a GitHub tool's input names (session.js), for the ledger's row
    step.items.push(item);
  }
  else step.itemsMore += 1;
  phase.tools += 1; phase.end = ev.t;
  turn.stats.tools += 1;
  if (ev.cls === 'edit' && !ev.err) { turn.stats.edits += 1; turn._files.add(ev.detail); }      // a failed edit changed no file
  if (ev.cls === 'run') turn.stats.commands += 1;
  // The calls that start a subagent: a message to another agent and a workflow run share their class and are none. Nor is a
  // denied one, though it did run where its subagent left a transcript: that is on the disk, which only the index reads
  // (agentRows).
  if (AGENT_TOOLS.has(ev.name) && !ev.denied) turn.stats.agents += 1;
}

/** @returns {{turns: object[]}} */
export function buildStory(session) {
  const turns = [];
  let turn = null;
  let phase = null;
  const close = (isLast) => {
    if (!turn) return;
    const text = turn._text;
    // A trailing text is the turn's report — unless the model said it would continue and the last turn is unfinished: still
    // open, or cut. Said beside a call that only keeps the task list, with the turn over, it is all the turn had to say.
    if (text && !(isLast && text.stop === 'tool_use' && unfinishedOf(session))) {
      turn.final = { line: text.l, text: text.text };
      if (text.cut) turn.final.cut = true;
      if (text.limited) turn.final.limited = true;
      if (text.apiError) turn.final.apiError = true;
    } else if (text) turn.phases.push({ ...newPhase(headline(text.text), 'narration', text) });
    turn.stats.files = turn._files.size;
    turn.ms = turn.start !== null && turn.end !== null ? turn.end - turn.start : 0;
    if (turn.interrupted) turn.state = 'interrupted';
    delete turn._text; delete turn._files;
  };
  const open = (ev) => {
    close(false);
    const n = ev ? (turns.length ? turns.at(-1).n + 1 : 1) : 0;
    turn = newTurn(n, ev); turns.push(turn); phase = null;
  };
  /**
   * A text that closed a turn (stop reason end_turn, or the API error a turn died on) is that turn's
   * report. If the session went on without a new turn being recorded — a Stop hook sent it back to
   * work, a retry got through, an old wake record — the report is filed where it was said. It never
   * becomes the title of what came after it. `ended`: the turn is known to have ended, so whatever it said last is one.
   */
  const fileReport = (ended = false) => {
    if (!turn._text || (!ended && turn._text.stop !== 'end_turn' && !turn._text.apiError)) return;
    turn.phases.push(reportPhase(turn._text));
    turn._text = null; phase = null;
  };

  /**
   * What the human queued, handed over by a hook (`hook`: the hook point) or a wake (`Wake`): the session goes on in the
   * same turn — but these are the human's words, not a report or an intention: each directive is a phase of its own, in
   * the order handed over, and what the session says next answers the last. Handed over at the turn's end, they come after
   * its report, words said beside a call that only keeps the task list included, as in close().
   */
  const handOver = (directives, ev, hook) => {
    fileReport(handedAtEnd(ev));
    const list = (Array.isArray(directives) ? directives : []).filter((d) => d !== null && typeof d === 'object').slice(0, DIRECTIVES_KEPT);
    for (const d of list) {
      const text = directiveText(d.text);
      const id = typeof d.id === 'string' && d.id ? d.id : null;
      phase = { ...newPhase(text ? headline(text) : null, 'directive', ev), text: text || null, directives: id ? [id] : [], hook };
      turn.phases.push(phase);
    }
    if (list.length) turn._text = null;
    turn.interrupted = false;
  };

  for (const ev of session.events) {
    if (ev.k === 'P') {
      if (ev.local) continue;
      if (ev.woke === true) {
        // A wake's reminder (D93), whatever record it came in: the tower woke the session with the human's directives. It
        // opens a turn of its own, as any wake does — unless it came as context into a turn that had not ended, where it
        // is filed in that turn: the session model says which (`queued`: whether that turn had ended, not whether there
        // was one — W4 A4). Never the human's prompt.
        if (!(ev.queued && turn)) open({ k: 'W', l: ev.l, t: ev.t, wake: 'tower' });
        handOver(Array.isArray(ev.directives) ? ev.directives : [], ev, 'Wake');
        continue;
      }
      if (ev.queued && turn) {                      // typed while the model was busy: a steer inside the running turn
        fileReport();
        phase = { ...newPhase(headline(ev.text), 'steer', ev), text: ev.text ?? null }; turn.phases.push(phase); turn._text = null;
      } else if (ev.human || !turn) open(ev);
      continue;
    }
    if (ev.k === 'W') { open(ev); continue; }       // woken by a notification, a message or a schedule: a turn of its own
    if (!turn) open(null);
    if (ev.t !== null) { turn.start ??= ev.t; turn.end = Math.max(turn.end ?? 0, ev.t); }
    if (ev.k === 'D') {
      // What the human queued, handed over by a hook — a Stop hook's continuation at the turn's end, as session.js reads
      // it from the records that carry the directive's marker: { k: 'D', l, t, hook, directives: [{ id, text }] }.
      handOver(ev.directives, ev, typeof ev.hook === 'string' ? ev.hook : null);
    } else if (ev.k === 'A') { if (!ev.cont) fileReport(); turn._text = ev; turn.interrupted = false; }
    else if (ev.k === 'H') turn.stats.thinkingMs += ev.ms ?? 0;
    else if (ev.k === 'I') turn.interrupted = true;
    else if (ev.k === 'C') {
      fileReport();
      turn.phases.push({ ...newPhase(null, 'compact', ev), preTokens: ev.preTokens, trigger: ev.trigger });
      turn.stats.compactions += 1; phase = null;
    } else if (ev.k === 'K') {
      if (ev.status !== 'in_progress') continue;
      fileReport();
      if (phase && phase.steps.length === 0 && !HUMAN_SOURCES.has(phase.src)) { phase.title = ev.subject; phase.src = 'task'; }
      else { phase = newPhase(ev.subject, 'task', ev); turn.phases.push(phase); }
    } else if (ev.k === 'U') {
      turn.interrupted = false;
      fileReport();
      if (ev.cls === 'plan') continue;
      if (turn._text) {
        const said = headline(turn._text.text);
        if (phase && (phase.src === 'task' || HUMAN_SOURCES.has(phase.src)) && phase.steps.length === 0) phase.note = said;
        else { phase = newPhase(said, 'narration', turn._text); turn.phases.push(phase); }
        turn._text = null;
      }
      if (!phase) { phase = newPhase(null, 'auto', ev); turn.phases.push(phase); }
      addTool(turn, phase, ev, session);
    }
  }
  if (turn) {
    close(true);
    const asking = [...session.pending.values()].some((p) => askKind(p.name));
    if (asking) turn.state = 'waiting';
    else if (turn.state !== 'interrupted' && !turn.final) turn.state = 'open';
  }
  return { turns };
}
