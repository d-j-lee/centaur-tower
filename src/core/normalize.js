// Turns one raw transcript record into a small, stable shape the rest of the core understands.
// The transcript format is officially unstable (docs/GROUND-TRUTH.md), so this is the only module
// that looks at raw field names — and anything it does not recognise is surfaced as `unknown`.
// It is also total: whatever JSON a line holds, it returns a record whose fields have the types
// the reducer relies on, and it never throws. A transcript is input, not something to trust.
import { NAME_KEEP, clip } from './text.js';
import { keptId } from './redact.js';
import { holdsWakeText, isWakeText, WAKE_HEADER } from './wake.js';

const AUX_TYPES = new Set(['last-prompt', 'tools-used', 'atis-latch', 'file-history-snapshot', 'queue-operation', 'progress', 'tag', 'agent-name', 'api-request-route']);
/** How long a pull request's URL is kept: as long as any real one is, and never a megabyte of anything. */
const URL_KEEP = 500;
/** Marker the Centaur hook puts around a delivered directive, so delivery can be observed in the transcript. */
export const DIRECTIVE_MARK = /\[centaur:directive:([A-Za-z0-9_.-]+)\]/g;
const NOTICE_END = '</task-notification>';
/**
 * Where a background command's notice says how it exited (GROUND-TRUTH §2): "(exit code N)" or "failed with exit code N".
 * N as a process can end: up to 10 digits (a Windows NTSTATUS such as 3221225477), signed, or in hex (0xC0000005).
 */
const EXIT_CODE = /exit code (-?)(0[xX][0-9a-fA-F]+|\d+)/g;
const EXIT_DIGITS = 10;
/** The system reminder Claude Code adds after its container was restarted (measured, GROUND-TRUTH §2). */
const RESTARTED = /^\s*<system-reminder>\s*The container was restarted\b/;
/** What a hook's feedback, written back to the session as an isMeta record, starts with (measured: "Stop hook feedback:"). */
const HOOK_FEEDBACK = /^\s*(\w+) hook feedback:/;
/** What names the hook before its words in a hook's feedback (measured: "[command hook]: " on its own line). */
const HOOK_NAMED = /^\s*\[[^\]\n]{0,400}\]:\s*/;
/** A record that is a task notice starts with it: every copy Claude Code writes does (measured). Text that only quotes one does not. */
const NOTICE_START = /^\s*<task-notification>/;
const TITLE_FIELDS = { 'custom-title': 'customTitle', 'ai-title': 'aiTitle', summary: 'summary' };
const SYNTHETIC = /^\s*(<(local-command-stdout|local-command-stderr|local-command-caveat|task-notification|system-reminder|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)\b|Caveat: The messages below were generated)/;
const INTERRUPT = /^\s*\[Request interrupted by user/;
const LOCAL_OUTPUT = /^\s*<local-command-(stdout|stderr)>/;
/** A slash command is a record that *is* the wrapper — not a prompt that quotes one somewhere in its text. */
const COMMAND_WRAPPER = /^\s*<command-(name|message)>/;
const SCHEDULER = /schedul|cron|trigger|timer/i;
const NOTIFICATIONS_READ = 64;
/** A system reminder's wrapper around a text, as Claude Code writes its own reminders: the opening tag first, the closing one last. */
const REMINDER_OPEN = /^\s*<system-reminder>\s*/;
const REMINDER_CLOSE = /\s*<\/system-reminder>\s*$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v) => (isObj(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const count = (v) => Math.max(0, num(v) ?? 0);
/** Ids and names are strings; a number is tolerated, anything else is "none". */
const label = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
/**
 * A name or an id as the model keeps it: no longer than any real one is. A tool call and its
 * result are clipped alike, so they still find each other. `mask` (an export's): one that could show
 * a piece of a secret — it holds one, or it was cut — is replaced whole by its stand-in (see keptId),
 * the same for the call and its result.
 */
const name = (v, mask = null) => keptId(label(v), NAME_KEEP, mask);

const toMs = (ts) => {
  if (typeof ts === 'number') return num(ts);
  const ms = typeof ts === 'string' ? Date.parse(ts) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** Flattens string-or-block content to plain text (non-text blocks are skipped). */
function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b === 'string' ? b : b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).filter(Boolean).join('\n');
}

/** A text without the system reminder's wrapper it may come in (its opening tag the first thing in it); else the text. */
function unwrapped(text) {
  if (!REMINDER_OPEN.test(text)) return text;
  return text.replace(REMINDER_OPEN, '').replace(REMINDER_CLOSE, '');
}

/**
 * Whether a text is a wake's reminder (isWakeText) as it came: on its own, or inside a system reminder's wrapper. Only
 * its first words count — never a header somewhere in it (a prompt that quotes one is the human's).
 */
const wakeIn = (text) => typeof text === 'string' && isWakeText(unwrapped(text));

/**
 * The text of a wake's reminder that a hook's attachment carries in any of its fields, a few levels down: the first
 * that is one (wakeIn), or null.
 */
function wakeField(value, depth = 0) {
  if (typeof value === 'string') return wakeIn(value) ? value : null;
  if (value === null || typeof value !== 'object' || depth >= 6) return null;
  for (const v of Object.values(value)) {
    const found = wakeField(v, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

/**
 * A wake's reminder (D93) as a record that is not the human's own typing carries it (I6: where it lands is not measured,
 * so every shape below is read — A3): the woke mark and the directives its markers name, each with the words behind it.
 * The session model files it as a turn the tower woke, or into a turn that has not ended (src/core/session.js).
 */
const wokeOf = (text) => ({ woke: true, directives: directivesIn(text) });
/** The same for a record that is context, not a prompt: what it was handed through is the wake (hookEvent 'Wake'). */
const wokeMeta = (text) => ({ ...wokeOf(text), hookEvent: 'Wake' });

// The three readers below walk the text with indexOf instead of one lazy regex: a prompt or a
// notification can be a megabyte of anything, and `[\s\S]*?` between two tags backtracks for minutes.

/** Body of the first `<tag>…</tag>` that holds plain text (no nested tag), trimmed; null when there is none. */
function plainTag(text, tag) {
  const open = `<${tag}>`;
  for (let at = text.indexOf(open); at !== -1; at = text.indexOf(open, at + 1)) {
    const end = text.indexOf('<', at + open.length);
    if (end === -1) return null;
    const body = text.startsWith(`</${tag}>`, end) ? text.slice(at + open.length, end).trim() : '';
    if (body) return body;
  }
  return null;
}

/** Body of the first `<tag>…</tag>` that holds one word (an id, a status), trimmed; null when there is none. */
function wordTag(text, tag) {
  const open = `<${tag}>`;
  for (let at = text.indexOf(open); at !== -1; at = text.indexOf(open, at + 1)) {
    const end = text.indexOf('<', at + open.length);
    if (end === -1) return null;
    const body = text.startsWith(`</${tag}>`, end) ? text.slice(at + open.length, end).trim() : '';
    if (body && !/\s/.test(body)) return body;
  }
  return null;
}

/** Everything between the first `<tag>` and the next `</tag>`. */
function tagBody(text, tag) {
  const open = text.indexOf(`<${tag}>`);
  const close = open === -1 ? -1 : text.indexOf(`</${tag}>`, open);
  return close === -1 ? '' : text.slice(open + tag.length + 2, close);
}

/**
 * The exit code a background command's notice reports: the last one its summary names (the description before it is the
 * model's). A number longer than any exit code is none — not the code with its end cut off.
 */
function exitOf(summary) {
  let last = null;
  for (const m of summary.matchAll(EXIT_CODE)) last = m;
  if (last === null) return null;
  const [, sign, written] = last;
  const hex = /^0x/i.test(written);
  if ((hex ? written.length - 2 : written.length) > (hex ? 8 : EXIT_DIGITS)) return null;
  const n = Number(written);
  return sign && n !== 0 ? -n : n;
}

/**
 * Where a restart's reminder and its notice name a task they lost (measured: "- <desc> (task <id>)" and "\"<desc>\" (task <id>)").
 * The ids are the only thing that tells one restart's copies from another restart: a task is lost once.
 */
const LOST_TASK = /\(task ([A-Za-z0-9_-]{1,64})\)/g;
const LOST_KEPT = 64;

/**
 * What a container restart says about the background work: it stopped, and no task id says which work it was. `lost`:
 * the tasks its prose names (each once, in order, up to LOST_KEPT) — the description before each is the model's, so an id
 * written inside one is read as well; the same restart's copies name them alike.
 */
function restartNotice(text) {
  const lost = [];
  for (const m of text.matchAll(LOST_TASK)) {
    if (!lost.includes(m[1])) lost.push(m[1]);
    if (lost.length === LOST_KEPT) break;
  }
  return { taskId: null, status: 'stopped', exit: null, event: null, restart: true, lost };
}

/**
 * Background work reports back as `<task-notification>` (GROUND-TRUTH §2):
 *   a task that ended: `<task-id>`, `<status>`, a `<summary>` that for a background command names its exit code;
 *   a Monitor's event: `<task-id>` and `<event>`, no status (the last event of a stream that ended has both);
 *   a container restart: `<status>stopped</status>` and no task id at all — the work it lost is named only in prose.
 * Anything else (remote notifications waiting to be read: a status, no id) is not a notice about a task.
 * Only a text that is a notice — it starts with one — is read: words that quote one (a human asking what it means, a
 * subagent reporting on the format) are not. `restartOk`: the record says by its origin that Claude Code wrote it as a
 * task notification. A restart names no task to match, so only such a record tells one; the prompt queue, which holds a
 * human's mid-turn message as well, never does.
 * @returns {{taskId:string|null, status:string|null, exit:number|null, event:string|null, restart:boolean}|null}
 */
function taskNotice(text, restartOk = false) {
  if (!NOTICE_START.test(text)) return null;
  const start = text.indexOf('<task-notification>');
  const close = text.indexOf(NOTICE_END, start);
  const block = text.slice(start, close === -1 ? text.length : close);
  const word = (tag) => wordTag(block, tag);
  const taskId = word('task-id');
  const status = word('status');
  if (!taskId) return status === 'stopped' && restartOk ? restartNotice(tagBody(block, 'summary')) : null;
  const event = block.includes('<event>') ? tagBody(block, 'event') : null;
  if (!status && event === null) return null;
  return { taskId, status, exit: status ? exitOf(tagBody(block, 'summary')) : null, event, restart: false };
}

/**
 * The structured side of a tool result, reduced to the few fields the reducer uses.
 * launched: the result says the work went to the background (measured: status "async_launched") and
 *   names what will report back — an agent by its agent id, anything else (a workflow) by a task id.
 *   A background shell is not one of these: nothing says it will ever finish.
 * notified: what the notifications a ReadNotifications call returned were — 'schedule' when one of them
 *   is a trigger that fired (measured origin "trigger_fire"), 'other' for anything else ("github_webhook"), null for none.
 * bgTask: a Bash call that went to the background answers at once with `backgroundTaskId` (measured), and usually the
 *   file its output is written to and a note on its working directory. Its notice says how it ended.
 * watch: a Monitor answers with its task id, how long it may run and whether it outlives that (measured).
 * stopped: a TaskStop answers with the id and the kind of the task it stopped (measured: `task_id`, `task_type`).
 * A subagent's record of a call that did not fail has no structured side: there toldOutcome() reads bgTask and stopped in its text.
 */
function toolOutcome(value) {
  const o = obj(value);
  const status = str(o.status);
  const launched = status === 'async_launched' ? (label(o.taskId) || label(o.agentId) || null) : null;
  const origins = Array.isArray(o.notifications) ? o.notifications.slice(0, NOTIFICATIONS_READ).map((n) => label(obj(n).origin)).filter(Boolean) : [];
  const notified = origins.length ? (origins.some((x) => SCHEDULER.test(x)) ? 'schedule' : 'other') : null;
  const bgId = label(o.backgroundTaskId);
  const watchId = launched === null && num(o.timeoutMs) !== null ? label(o.taskId) : '';
  const stopId = typeof o.task_type === 'string' ? label(o.task_id) : '';
  return {
    interrupted: o.interrupted === true, agentId: str(o.agentId), status, taskId: label(obj(o.task).id) || null,
    launched, taskType: launched ? str(o.taskType) : null, runId: launched ? (label(o.runId) || null) : null, launchName: launched ? str(o.workflowName) : null, notified,
    bgTask: bgId ? { id: bgId, outputPath: str(o.backgroundOutputPath) || null, cwdHint: str(o.backgroundCwdHint) || null } : null,
    watch: watchId ? { id: watchId, timeoutMs: count(o.timeoutMs), persistent: o.persistent === true } : null,
    stopped: stopId ? { id: stopId, type: o.task_type } : null,
  };
}

/** Claude Code's words for a shell call that is in the background: the call asked for it, or was moved there (measured, GROUND-TRUTH §2). */
const BACK_ASKED = /^Command running in background with ID: ([A-Za-z0-9_-]{1,64})\./;
const BACK_MOVED = /^Command (?:did not complete within its \S{1,16} timeout and )?was moved to the background \(ID: ([A-Za-z0-9_-]{1,64})\)/;
const BACK_OUTPUT = 'Output is being written to: ';
/** The one line that can follow them. */
const BACK_CWD = 'Session cwd remains ';
/** What a TaskStop's result starts with: its text is the object its structured side holds. */
const STOP_TOLD = '{"message":"Successfully stopped task: ';

/**
 * The background task a result's text says its command is in, or null. The words are one line: the whole text where the
 * call asked for the background, and its end, after what the command had printed, where Claude Code moved it there. A
 * text that holds them anywhere else quotes them.
 */
function backTold(text) {
  let end = text.length;
  let at = text.lastIndexOf('\n') + 1;
  if (at > 0 && text.startsWith(BACK_CWD, at)) { end = at - 1; at = text.lastIndexOf('\n', end - 1) + 1; }
  const line = text.slice(at, end);
  const id = ((at === 0 && BACK_ASKED.exec(line)) || BACK_MOVED.exec(line))?.[1];
  if (!id) return null;
  const from = line.indexOf(BACK_OUTPUT);
  const file = `${id}.output`;
  const to = from === -1 ? -1 : line.indexOf(file, from);
  return { id, outputPath: to === -1 ? null : line.slice(from + BACK_OUTPUT.length, to + file.length), cwdHint: null };
}

/** What the text of a result with no structured side says of a background task: which one the call started, or stopped. */
function toldOutcome(text) {
  let stopped = null;
  if (text.startsWith(STOP_TOLD)) { try { ({ stopped } = toolOutcome(JSON.parse(text))); } catch { /* not the whole of it */ } }
  return { bgTask: backTold(text), stopped };
}

/**
 * What woke a session that no human prompted (GROUND-TRUTH §2, the tables of turns nobody typed):
 *   ci_review — remote notifications are waiting (`queued-remote-notifications`): a GitHub webhook — a CI result, a
 *               review — or a trigger that fired, which only the ReadNotifications result tells apart (session.js then
 *               names the turn `schedule`);
 *   monitor   — a Monitor's event, or the last one of a stream that ended (an `<event>`);
 *   restart   — the container was restarted and the background work it lists is lost;
 *   task_done — a background task (a command, an agent, a workflow run) reported how it ended;
 *   peer      — another agent's message;
 *   schedule  — an origin that names a scheduler (inferred: none has been seen);
 *   other     — anything this parser cannot name.
 */
function wakeKind(origin, notice, text) {
  if (origin === 'peer') return 'peer';
  if (origin === 'task-notification') {
    if (notice?.restart) return 'restart';
    if (typeof notice?.event === 'string') return 'monitor';
    if (notice?.taskId && notice.status) return 'task_done';
    return NOTICE_START.test(text) && wordTag(text, 'task-type') === 'queued-remote-notifications' ? 'ci_review' : 'other';
  }
  return SCHEDULER.test(origin) ? 'schedule' : 'other';
}

/**
 * Who sent a peer's message, and whether it is a subagent handing back its result: only the record's own `handback: true`
 * says that (measured, GROUND-TRUTH §2), never the message's text. `id`: the sender's, null when the record names none.
 */
const senderOf = (origin) => ({ id: str(origin.senderTaskId) || str(origin.from) || null, handback: origin.handback === true });

// A call that never ran says so (GROUND-TRUTH §2 `user`, §3): its record names the denial (`toolDenialKind`:
// "user-rejected", "permission-rule", "automode-blocked", measured 2.1.334–2.1.337), or its error body starts as one of
// these does: the human's rejection or a PreToolUse hook's deny (measured 2.1.332–2.1.334); a question nobody was there
// to answer, the gate's own or Claude Code's (`claude -p`, measured 2.1.333–2.1.347); a call Claude Code sent back unrun, a
// shell call or a worktree subagent's Edit outside its worktree (no `toolDenialKind`, measured 2.1.334–2.1.355). Only
// heads that were seen are here: any other error may have come after the call ran. One is from no record: a denial
// or a stop at a permission card was not measured, and its words are the hook's own (answer.js, src/hooks/hook.js).
const NEVER_RAN = new RegExp(`^(?:${[
  "The user doesn't want to proceed with this tool use\\.",
  'PreToolUse:[^\\s:]+ hook error: ',
  'Centaur Tower gate \\(',
  '(?:Denied|Stopped) in Centaur Tower',
  "Claude requested permissions to use \\S+, but you haven't granted it yet\\.",
  '<tool_use_error>This call has not run',
  '<tool_use_error>Blocked: sleep',
  '<tool_use_error>Blocked: standalone sleep',
  'This agent is isolated in the worktree',
  '<tool_use_error>This agent is isolated in the worktree',
].join('|')})`);
// Of the calls that never ran, those nothing but the human refused — in the terminal, or in the tower: the hook's words for
// a denial, a stop (src/hooks/hook.js) and a plan not approved (answer.js) — and those set aside for a message of theirs.
// Any other was refused by something else (`blocked`): a rule, a hook, the auto mode's classifier, Claude Code itself, or a
// check nobody was there to answer, whose record is named "user-rejected" too, so the body tells and not the kind.
const NOT_BLOCKED = new RegExp(`^(?:${[
  "The user doesn't want to proceed with this tool use\\.",
  '(?:PreToolUse:[^\\s:]+ hook error: )?(?:(?:Denied|Stopped) in Centaur Tower|\\[Centaur Tower\\] The operator did not approve this plan)',
  '<tool_use_error>This call has not run',
].join('|')})`);

function normalizeUser(raw, base, mask) {
  const content = obj(raw.message).content;
  if (Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) {
    const denial = typeof raw.toolDenialKind === 'string' && raw.toolDenialKind !== '';
    const results = content.filter((b) => b?.type === 'tool_result').map((b) => {
      const error = b.is_error === true;
      const text = contentText(b.content);
      const denied = error && (denial || NEVER_RAN.test(text));
      return { id: name(b.tool_use_id, mask), error, denied, blocked: denied && !NOT_BLOCKED.test(text), text };
    });
    const structured = toolOutcome(raw.toolUseResult);
    // A subagent's record of a call that did not fail (measured, GROUND-TRUTH §2): its text is all there is to read.
    if (raw.toolUseResult === undefined && results.length === 1 && !results[0].error) Object.assign(structured, toldOutcome(results[0].text));
    return { ...base, kind: 'tool_result', structured, results };
  }
  const text = contentText(content);
  const mode = str(raw.permissionMode);
  if (raw.isCompactSummary) return { ...base, kind: 'compact_summary', text };
  if (INTERRUPT.test(text)) return { ...base, kind: 'interrupt', text };
  // An origin this parser cannot read is still an origin — and not "human".
  const stated = obj(raw.origin).kind;
  const origin = stated == null ? null : str(stated) ?? '(unreadable)';
  // A turn nobody typed (measured, GROUND-TRUTH §2): the record that starts it says so in `turnOrigin`.
  // Without it the same text is only context put in front of the model — it starts nothing.
  // Only a record with the task-notification origin is a notice: a peer's message (a subagent's hand-back) can quote one.
  const fromTask = origin === 'task-notification';
  // A wake's reminder, read in every shape that is not the human's own typing: a record whose origin is the human's is
  // one they typed (measured), whatever it begins with (W4 F3); so is the prompt of `claude -p` (no origin, turnOrigin
  // "sdk", measured: below). A headless session gets a waiter only while background work is left (Desk.armWake), and a
  // woken turn written in that shape is then not read as one — the cautious side, measured shapes first (FA-5, D93).
  const typed = origin === 'human' || (!origin && raw.turnOrigin === 'sdk');
  const woke = !typed && wakeIn(text);
  // In a record nobody can have typed — one with an origin of its own, or one Claude Code injected — the wake's text with
  // the markers after its header is the wake whatever words stand before it (a hook's framing; FA-N1): a marker is there
  // only because the tower handed it over. Not in a task notice that quotes one (holdsWakeText), and not in a plain
  // record, which may be the human's (F3).
  const handed = woke || (!typed && holdsWakeText(text));
  if (origin && origin !== 'human' && str(raw.turnOrigin) && !base.sidechain) {
    // A turn nobody typed that a wake's reminder opened (not measured): the tower's turn, its directives delivered.
    if (handed) return { ...base, kind: 'prompt', human: false, text, mode, headless: false, ...wokeOf(text) };
    const notice = fromTask ? taskNotice(text, true) : null;
    const wake = { ...base, kind: 'wake', wake: wakeKind(origin, notice, text), origin, notice };
    if (origin === 'peer') wake.sender = senderOf(raw.origin);
    return wake;
  }
  // A container restart is also told as a system reminder (measured): the background work it lists has stopped. Claude
  // Code's own harness writes it (rowSource "harness", no origin); a skill body or a hook's text that says the same is not one.
  if (raw.isMeta && !(origin && origin !== 'human')) {
    // A hook's feedback (measured: a Stop hook's reason, rowSource "hook", hookText true — on 2.1.334 the only record
    // besides the stop_hook_summary): what the model was handed, so a directive marker in it was delivered (GROUND-TRUTH §2).
    const fed = !origin && (raw.rowSource === 'hook' || raw.hookText === true) ? HOOK_FEEDBACK.exec(text) : null;
    // A wake's reminder injected as Claude Code injects its own (isMeta, the harness's, inside a system reminder: not
    // measured). In a hook's feedback, only when the hook's own words begin with it: a turn-end directive may quote it.
    if (fed ? wakeIn(text.slice(fed[0].length).replace(HOOK_NAMED, '')) && !typed : handed) return { ...base, kind: 'meta', text, ...wokeMeta(text) };
    if (!origin && raw.rowSource === 'harness' && RESTARTED.test(text)) return { ...base, kind: 'meta', text, notice: restartNotice(text) };
    return fed ? { ...base, kind: 'meta', text, hookEvent: fed[1], directives: directivesIn(text) } : { ...base, kind: 'meta', text };
  }
  if (LOCAL_OUTPUT.test(text)) return { ...base, kind: 'meta', text, local: true };
  // Not typed by the human and starting no turn — but a task notice kept for the transcript still says a task ended.
  if (origin && origin !== 'human') {
    // A wake's reminder written with an origin of its own (not measured, isWakeText): its markers still say the
    // directives reached the session, as a hook's output does.
    if (handed) return { ...base, kind: 'meta', text, origin, notice: null, ...wokeMeta(text) };
    return { ...base, kind: 'meta', text, origin, notice: fromTask ? taskNotice(text, true) : null };
  }
  // The prompt of `claude -p` (measured 2.1.332–2.1.337, GROUND-TRUTH §2): no origin and turnOrigin "sdk". A cloud
  // session's prompt says "sdk" too, but in promptSource, beside origin "human" — that one is not read here.
  const headless = !origin && raw.turnOrigin === 'sdk';
  const command = COMMAND_WRAPPER.test(text) ? plainTag(text, 'command-name') : null;
  if (command) {
    const args = tagBody(text, 'command-args').trim();
    // A slash command that never reaches the model (measured 2.1.337: `/autocompact`): its wrapper is written with
    // rowSource "local" and neither origin nor turnOrigin, between a harness caveat and its system local_command record.
    const local = raw.rowSource === 'local' && !origin && raw.turnOrigin == null;
    return { ...base, kind: 'prompt', human: !base.sidechain, text: args ? `${command} ${args}` : command, mode, command, headless, ...(local ? { local: true } : {}) };
  }
  // A wake's reminder inside a system reminder's wrapper, in a plain user record (not measured): context, as a reminder is.
  if (!origin && woke && REMINDER_OPEN.test(text)) return { ...base, kind: 'meta', text, ...wokeMeta(text) };
  if (!origin && SYNTHETIC.test(text)) return { ...base, kind: 'meta', text };
  // A wake's reminder as a plain user record (where it lands is not measured: design-wake §1.2, isWakeText): it opens a
  // turn, the tower's — never the human's prompt — and hands over the directives its markers name.
  if (woke) return { ...base, kind: 'prompt', human: false, text, mode, headless: false, ...wokeOf(text) };
  return { ...base, kind: 'prompt', human: !base.sidechain, text, mode, headless };
}

function normalizeAssistant(raw, base, mask) {
  const m = obj(raw.message);
  const u = isObj(m.usage) ? m.usage : null;
  const blocks = (Array.isArray(m.content) ? m.content : []).map((b) => {
    if (b?.type === 'text') return { type: 'text', text: str(b.text) ?? '' };
    if (b?.type === 'thinking') return { type: 'thinking', text: str(b.thinking) ?? '' };
    // The input stays as it was written: tools.js is the one place that reads tool inputs, and it trusts none of it.
    // So does the name, which is read against the names of known tools. With a mask, `shown` is the name as it is
    // shown: masked before it is cut.
    if (b?.type === 'tool_use') {
      const block = { type: 'tool_use', id: name(b.id, mask), name: name(b.name) || '?', input: b.input ?? {} };
      return mask ? { ...block, shown: clip(label(mask(label(b.name))), NAME_KEEP) || '?' } : block;
    }
    return { type: str(b?.type) ?? 'other' };
  });
  const model = str(m.model);
  return {
    // modelId: the model id as written (cut as the model is): what is read — whether it is Claude Code's own, which window it names.
    ...base, kind: 'assistant', msgId: str(m.id), model: model === null ? null : name(model, mask), modelId: model === null ? null : name(model), stop: str(m.stop_reason), blocks,
    thinkingMs: count(raw.thinkingDurationMs),
    apiError: raw.isApiErrorMessage === true,
    // Claude Code writes its own messages (an API error, for one) under a model id in angle brackets; no model produced them.
    synthetic: raw.isApiErrorMessage === true || (str(m.model) ?? '').startsWith('<'),
    usage: u ? { input: count(u.input_tokens), output: count(u.output_tokens), cacheRead: count(u.cache_read_input_tokens), cacheCreate: count(u.cache_creation_input_tokens) } : null,
    // The effort the turn ran at (measured 2.1.337: `perTurnEffort` on every assistant record, "xhigh" and "medium" seen).
    effort: typeof raw.perTurnEffort === 'string' ? name(raw.perTurnEffort) || null : null,
    rateLimit: rateLimitOf(raw),
  };
}

/**
 * The limit a response ran into, when the API refused it for one (measured once, 2.1.337, GROUND-TRUTH §2 `assistant`):
 * Claude Code's own error message (`isApiErrorMessage`) carrying `quotaLimits` — which window (`rateLimitType`, "seven_day"
 * seen), its `status` ("rejected" seen) and when it lifts (`resetsAt`, Unix seconds, kept in ms). Null for anything else.
 */
function rateLimitOf(raw) {
  if (raw.isApiErrorMessage !== true || !isObj(raw.quotaLimits)) return null;
  const q = raw.quotaLimits;
  const secs = num(q.resetsAt);
  const resetsAt = secs !== null && secs > 0 ? secs * 1000 : null;
  return { type: name(str(q.rateLimitType)) || null, status: name(str(q.status)) || null, resetsAt: resetsAt !== null && Number.isFinite(new Date(resetsAt).getTime()) ? resetsAt : null };
}

// The tower's framing paragraph (src/hooks/hook.js stopText): what follows it is the tower speaking, not the human.
const FRAMING = /\n\n\[Centaur Tower\] /;

/**
 * Directive markers in a hook's output: a string, or strings a few levels down in lists and objects. Each comes
 * with the text that follows it, up to the next marker or the tower's next framing paragraph, whichever comes first:
 * the hook writes the human's words right after the marker, and a reason holding a turn-end item frames it anew.
 * @returns {{id:string, text:string}[]}
 */
function directivesIn(value, depth = 0, found = []) {
  if (typeof value === 'string') {
    value = unwrapped(value);
    const marks = [...value.matchAll(DIRECTIVE_MARK)];
    marks.forEach((m, i) => {
      const words = value.slice(m.index + m[0].length, marks[i + 1]?.index ?? value.length);
      const framed = words.search(FRAMING);
      found.push({ id: m[1], text: (framed === -1 ? words : words.slice(0, framed)).trim() });
    });
  } else if (value !== null && typeof value === 'object' && depth < 6) for (const v of Object.values(value)) directivesIn(v, depth + 1, found);
  return found;
}

/** A field that holds a hook's raw JSON answer as written (hook_success `stdout`, measured: GROUND-TRUTH §2). */
const JSON_ANSWER = /^\s*\{/;
const MARK_TEXT = '[centaur:directive:';

/**
 * A hook attachment's fields, for its markers and a wake's reminder: the measured ones that hold what the model was
 * handed (`content`, `blockingError`, GROUND-TRUTH §3) first, then the rest (W4 A3) — and a field that holds the hook's
 * raw JSON answer (`stdout`) read as that JSON, so the words come as the hook wrote them, never JSON-escaped (FA-4).
 */
function hookFields(a) {
  const decoded = (v) => {
    if (typeof v !== 'string' || !JSON_ANSWER.test(v) || (!v.includes(MARK_TEXT) && !v.includes(WAKE_HEADER))) return v;
    try { return JSON.parse(v); } catch { return v; }
  };
  return [a.content, a.blockingError, ...Object.entries(a).filter(([k]) => k !== 'content' && k !== 'blockingError').map(([, v]) => decoded(v))];
}

/** The directives of `value` (directivesIn), each id once — the first copy: a hook may write the same words to two fields. */
function onceEach(list) {
  const seen = new Set();
  return list.filter((d) => !seen.has(d.id) && seen.add(d.id));
}

/**
 * A record's four raw fields as short words — its type, its origin (origin.kind, or an origin written as a word), isMeta
 * and its attachment's type — and nothing of its text: what the measure script (test/measure/live-claude.mjs) keeps of
 * the record a wake's words landed in, to say in GROUND-TRUTH which shape Claude Code wrote. Raw fields are read here
 * and nowhere else (CLAUDE.md rule 2).
 * @param {unknown} raw a parsed transcript record
 * @returns {{type:string|null, origin:string|null, isMeta:boolean|null, attachment:string|null}}
 */
export function rawShapeOf(raw) {
  const r = isObj(raw) ? raw : {};
  const word = (v) => (typeof v === 'string' ? v.slice(0, 60) : null);
  const origin = isObj(r.origin) ? word(r.origin.kind) : word(r.origin);
  return { type: word(r.type), origin, isMeta: typeof r.isMeta === 'boolean' ? r.isMeta : null, attachment: isObj(r.attachment) ? word(r.attachment.type) : null };
}

/**
 * @param {any} record parsed JSONL record — any JSON value
 * @param {number} line zero-based line index in the transcript
 * @param {((value:any)=>any)|null} [mask] given when the record is read for an export (see createSession):
 *   the branch, the version and a tool's shown name, which are only shown, are masked before they are cut; a tool
 *   id, the model id and the mode are kept as keptId() keeps them. Every other field is as written.
 */
export function normalize(record, line, mask = null) {
  const raw = obj(record);
  const type = str(raw.type);
  const shownName = (v) => name(mask && v !== null ? mask(v) : v);
  const base = {
    line, kind: 'unknown', ts: toMs(raw.timestamp), uuid: str(raw.uuid), sidechain: raw.isSidechain === true,
    cwd: str(raw.cwd) || null, branch: shownName(str(raw.gitBranch)) || null, version: shownName(str(raw.version)) || null, entrypoint: str(raw.entrypoint) || null,
    // The record this one follows in the conversation's chain, when it names one: a transcript whose first record names
    // a parent the file does not hold starts mid-chain (measured once, 2.1.337, GROUND-TRUTH §2).
    ...(typeof raw.parentUuid === 'string' && raw.parentUuid ? { parent: raw.parentUuid } : {}),
  };
  if (type === 'user') return normalizeUser(raw, base, mask);
  if (type === 'assistant') return normalizeAssistant(raw, base, mask);
  if (type === 'system') {
    if (raw.subtype === 'compact_boundary') {
      const meta = obj(raw.compactMetadata);
      return { ...base, kind: 'compact', trigger: str(meta.trigger), preTokens: num(meta.preTokens), postTokens: num(meta.postTokens) };
    }
    // The output of a slash command that never reached the model (measured 2.1.337): `commandRun` names it
    // (`{command: "autocompact", args}`, 6 of 6). Its output is not carried: what a local command printed is not the work.
    if (raw.subtype === 'local_command') {
      const run = (str(obj(raw.commandRun).command) ?? '').trim().replace(/^\//, '');
      return { ...base, kind: 'local_command', command: /^[\w:.-]+$/.test(run) ? clip(`/${run}`, NAME_KEEP) : null };
    }
    return { ...base, kind: 'system', subtype: str(raw.subtype), text: str(raw.content) ?? '', level: str(raw.level) };
  }
  if (type === 'attachment') {
    const a = obj(raw.attachment);
    const kind = str(a.type);
    // A message typed while the model was busy is delivered as a queued command (shape partly inferred, see GROUND-TRUTH §2).
    // A wake's reminder may come so as well under any other origin (not measured): queued, the tower's (session.js). One
    // with the human's origin is their typing (measured), whatever it begins with (FA-5, as F3 for a prompt).
    const queuedWake = kind === 'queued_command' && obj(a.origin).kind !== 'human' && wakeIn(a.prompt);
    if (kind === 'queued_command' && typeof a.prompt === 'string' && (obj(a.origin).kind === 'human' || queuedWake)) {
      const by = queuedWake ? { human: false, ...wokeOf(a.prompt) } : { human: !base.sidechain };
      return { ...base, kind: 'prompt', ...by, queued: true, text: a.prompt, mode: null, headless: false, ts: base.ts ?? toMs(a.timestamp) };
    }
    // Only hook output can carry a delivery marker. The text sits in `content` (additional context)
    // or in `blockingError` (a Stop-hook continuation) — both measured, see GROUND-TRUTH §3 — and is read in any of the
    // attachment's fields (W4 A3: where a wake's reminder lands is not measured). One that carries a wake's reminder is
    // the tower's wake (wakeField), filed by the session model as a woken prompt is.
    // A task notice delivered to a busy session arrives as a queued command; it closes its task like the queue record does.
    const notice = kind === 'queued_command' && typeof a.prompt === 'string' && obj(a.origin).kind === 'task-notification' ? taskNotice(a.prompt, true) : null;
    const hook = kind?.startsWith('hook_') === true;
    const fields = hook ? hookFields(a) : null;
    const wake = hook ? wakeField(fields) : null;
    const out = { ...base, kind: 'attachment', attachment: kind ?? 'unknown', hookEvent: str(a.hookEvent), directives: hook ? onceEach(directivesIn(fields)) : [], notice };
    return wake === null ? out : { ...out, woke: true, text: wake };
  }
  if (type === 'cost-state') {
    return { ...base, kind: 'cost', usd: num(raw.totalCostUSD) ?? 0, apiMs: num(raw.totalAPIDuration), toolMs: num(raw.totalToolDuration), linesAdded: num(raw.totalLinesAdded), linesRemoved: num(raw.totalLinesRemoved) };
  }
  if (type !== null && Object.hasOwn(TITLE_FIELDS, type)) return { ...base, kind: 'title', source: type, text: str(raw[TITLE_FIELDS[type]]) ?? '' };
  // Measured on a resumed headless session (GROUND-TRUTH §2): `{type:"mode", mode:"normal", sessionId}`, nothing else.
  if (type === 'mode') return { ...base, kind: 'mode', mode: str(raw.mode) === null ? null : name(raw.mode, mask) };
  if (type === 'queue-operation' && raw.operation === 'enqueue') {
    // Background agents report back through the prompt queue (measured: GROUND-TRUTH §2). The queue names no origin and
    // holds a human's mid-turn message too: an entry that is a notice says a task ended; none says the container restarted.
    const notice = taskNotice(str(raw.content) ?? '', false);
    if (notice) return { ...base, kind: 'task_notice', ...notice };
  }
  // A pull request the session opened or worked on (measured 2.1.335–2.1.337: `prNumber`, `prRepository`, `prUrl`).
  if (type === 'pr-link') {
    const n = num(raw.prNumber);
    const url = str(raw.prUrl);
    // The URL and the repository are only shown: masked (for an export) before they are cut, as a branch is.
    return { ...base, kind: 'pr_link', pr: { number: n !== null && Number.isSafeInteger(n) && n > 0 ? n : null, url: url ? clip(label(mask ? mask(url) : url), URL_KEEP) || null : null, repo: shownName(str(raw.prRepository)) || null } };
  }
  if (type !== null && AUX_TYPES.has(type)) return { ...base, kind: 'aux', rawType: type };
  return { ...base, kind: 'unknown', rawType: type ?? '(no type)' };
}
