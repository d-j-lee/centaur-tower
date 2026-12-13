// Answering from the tower (D91): the pure part the hook and the desk share — the hook builds a card and the JSON it writes
// with these functions, the desk rebuilds and checks the card with the same ones, so each side checks the other. No input
// or output and no clock (CLAUDE.md rule 3); it imports only modules the hook already loads (the hook closure, D62).
//
// What it holds to:
// - A card shows the whole of what a decision covers. A permission card shows every field of the call, not only a shell's
//   command: an allow passes the input through as it is, `dangerouslyDisableSandbox` included, so a field left off the
//   card would be granted unseen. A field nobody described here is shown too. What a card cannot show whole — too long,
//   a shape a card does not draw, a tool whose prompt a hook's allow may not settle — is not shown at all: the terminal
//   asks (silence is not consent).
// - The answer's shape is the hook's. The tower says which option, approve or not, allow or not, and the human's words;
//   the hook writes the rest from the tool input it was handed. A decision that is not the request's own (id, kind, input
//   hash, tool call), or does not fit it, gives no output. So no tower, real or forged, changes what runs — only whether.
// - Telemetry gets lengths and the input's hash, never its text (CLAUDE.md rule 7).
import { sha256 } from './redact.js';
import { splitCommand } from './shell.js';

export const ANSWER_KINDS = Object.freeze(['question', 'plan', 'permission']);
/** What a card shows whole: the gate's command limit. A longer text is asked about in the terminal. */
export const MAX_SHOWN = 60_000;
/** A question card's bounds: past them it is not one a card draws. */
export const MAX_QUESTIONS = 8;
export const MAX_OPTIONS = 12;
/** What the human writes at the tower: an "Other" answer, a plan's feedback, a permission's reason for denying. */
export const MAX_OTHER = 2000;
export const MAX_PLAN_NOTE = 4000;
export const MAX_DENY_NOTE = 500;

// The tools the tower answers at PreToolUse, by their whole names — the same pair tools.js `askKind` names (a test holds them
// together; tools.js is not loaded by the hook).
const ANSWERED_BY_TOOL = { AskUserQuestion: 'question', ExitPlanMode: 'plan' };
const DECISIONS = { question: ['answer'], plan: ['approve', 'reject'], permission: ['allow', 'deny'] };
const SETTLED_ELSEWHERE = { handback: 'handback', withdrawn: 'withdrawn', expired: 'withdrawn' };
const NOTE_MAX = { plan: MAX_PLAN_NOTE, permission: MAX_DENY_NOTE };
// The desk's request ids (state.js isSafeId's form): one also stands in a mark in Claude's context, which it must not break out of.
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
// What a human's text may not hold: C0 controls but tab and line feed, DEL, C1 controls.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const PLAN_FILE_MAX = 4096;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.hasOwn(o, k);
const blank = (s) => typeof s !== 'string' || s.trim() === '';
const no = (why) => ({ ok: false, why });

/** The kind of answer a tool's call asks for ('question' | 'plan'), or null: whole names, a tool called "toString" is none. */
export const answerKindOf = (tool) => (typeof tool === 'string' && own(ANSWERED_BY_TOOL, tool) ? ANSWERED_BY_TOOL[tool] : null);

// ── questions (AskUserQuestion) ─────────────────────────────────────────────────────────────────────────────────────

const QUESTION_KEYS = new Set(['question', 'header', 'options', 'multiSelect']);
const OPTION_KEYS = new Set(['label', 'description']);

/**
 * A question list as a card shows it: shape, bounds, no preview, no field nobody described (the card would not show it),
 * no question text twice (the answers are keyed by it), no empty label, and its text within MAX_SHOWN. The questions come
 * back with only what a card shows, the defaults made explicit.
 * @param {unknown} raw tool_input.questions
 * @returns {{ok:true, questions:{question:string, header:string, multiSelect:boolean, options:{label:string, description:string}[]}[]}|{ok:false, why:string}}
 */
export function checkQuestions(raw) {
  if (!Array.isArray(raw)) return no('not_list');
  if (raw.length === 0) return no('no_questions');
  if (raw.length > MAX_QUESTIONS) return no('too_many_questions');
  const questions = [];
  const seen = new Set();
  for (const q of raw) {
    if (!isObj(q)) return no('question_not_object');
    if (blank(q.question)) return no('no_question');
    if (own(q, 'header') && typeof q.header !== 'string') return no('bad_header');
    if (own(q, 'multiSelect') && typeof q.multiSelect !== 'boolean') return no('bad_multi');
    if (!Array.isArray(q.options)) return no('options_not_list');
    if (q.options.length === 0) return no('no_options');
    if (q.options.length > MAX_OPTIONS) return no('too_many_options');
    const options = [];
    for (const o of q.options) {
      if (!isObj(o)) return no('option_not_object');
      if (blank(o.label)) return no('bad_label');
      if (own(o, 'description') && typeof o.description !== 'string') return no('bad_description');
      if (own(o, 'preview')) return no('preview');
      if (Object.keys(o).some((k) => !OPTION_KEYS.has(k))) return no('unknown_field');
      options.push({ label: o.label, description: o.description ?? '' });
    }
    if (Object.keys(q).some((k) => !QUESTION_KEYS.has(k))) return no('unknown_field');
    if (seen.has(q.question)) return no('duplicate_question');
    seen.add(q.question);
    questions.push({ question: q.question, header: q.header ?? '', multiSelect: q.multiSelect ?? false, options });
  }
  if (questionText(questions).length > MAX_SHOWN) return no('too_long');
  return { ok: true, questions };
}

/**
 * The one text a question card shows, in order: the header, the question, "n. label — description" per option; the
 * questions a blank line apart. Claude's words as written: the page and the console mark what is hidden where they draw.
 * @param {unknown} questions checkQuestions(...).questions
 */
export function questionText(questions) {
  if (!Array.isArray(questions)) return '';
  const text = (v) => (typeof v === 'string' ? v : '');
  return questions.filter(isObj).map((q) => [
    ...(text(q.header) ? [q.header] : []),
    text(q.question),
    ...(Array.isArray(q.options) ? q.options : []).filter(isObj).map((o, i) => `${i + 1}. ${text(o.label)}${text(o.description) ? ` — ${o.description}` : ''}`),
  ].join('\n')).join('\n\n');
}

// A question answersFrom can read: what checkQuestions gives, or anything with the same words in the same places.
const fits = (q) => isObj(q) && typeof q.question === 'string' && Array.isArray(q.options) && q.options.every((o) => isObj(o) && typeof o.label === 'string');

/**
 * Claude Code's answers map from the human's picks, one per question in order: `{ options: number[], other: string|null }`.
 * The labels come from the questions, in the order the options stand (not the order they were pressed), then the "Other"
 * text, ", " between (docs). One choice takes exactly one of them; several take at least one.
 * @param {unknown} questions checkQuestions(...).questions @param {unknown} picks
 * @returns {{ok:true, answers:Record<string,string>}|{ok:false, why:string}}
 */
export function answersFrom(questions, picks) {
  if (!Array.isArray(questions) || !questions.every(fits)) return no('bad_questions');
  if (!Array.isArray(picks)) return no('picks_not_list');
  if (picks.length !== questions.length) return no('picks_count');
  const answers = {};
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    const pick = picks[i];
    if (!isObj(pick)) return no('pick_not_object');
    if (!Array.isArray(pick.options)) return no('options_not_list');
    if (!pick.options.every((n) => Number.isInteger(n) && n >= 0 && n < q.options.length)) return no('option_out_of_range');
    if (new Set(pick.options).size !== pick.options.length) return no('option_twice');
    const other = pick.other ?? null;
    if (other !== null && textProblem(other, MAX_OTHER, { required: true })) return no('bad_other');
    const chosen = pick.options.length + (other !== null ? 1 : 0);
    const several = q.multiSelect === true;
    if (several ? chosen === 0 : chosen !== 1) return no(several ? 'no_answer' : 'not_one');
    const words = [...pick.options].sort((a, b) => a - b).map((n) => q.options[n].label);
    if (other !== null) words.push(other.trim());
    Object.defineProperty(answers, q.question, { value: words.join(', '), enumerable: true, writable: true, configurable: true });
  }
  return { ok: true, answers };
}

/**
 * What a question card shows: the questions, their text and its length. A field next to `questions` other than `metadata` is
 * not one a card shows — Claude does not set `answers` itself (docs), and one already there would not be the human's.
 * @param {unknown} input tool_input @returns {{ok:true, questions:object[], text:string, length:number}|{ok:false, why:string}}
 */
export function questionCard(input) {
  if (!isObj(input)) return no('bad_input');
  if (Object.keys(input).some((k) => k !== 'questions' && k !== 'metadata')) return no('unknown_field');
  const checked = checkQuestions(input.questions);
  if (!checked.ok) return checked;
  const text = questionText(checked.questions);
  return { ok: true, questions: checked.questions, text, length: text.length };
}

// ── plans (ExitPlanMode) ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a plan card shows: the plan Claude Code put in the input, as written — not drawn as markdown, which can hide words —
 * its length, and the plan file. A plan that is missing, blank or longer than MAX_SHOWN is not shown. The other fields
 * (`allowedPrompts`: deprecated, ignored by Claude Code) change nothing the approval covers.
 * @param {unknown} input tool_input @returns {{ok:true, text:string, length:number, planFile:string|null}|{ok:false, why:string}}
 */
export function planCard(input) {
  if (!isObj(input)) return no('bad_input');
  if (blank(input.plan)) return no('no_plan');
  if (input.plan.length > MAX_SHOWN) return no('too_long');
  const file = input.planFilePath;
  if (own(input, 'planFilePath') && (typeof file !== 'string' || file.length > PLAN_FILE_MAX)) return no('bad_plan_file');
  return { ok: true, text: input.plan, length: input.plan.length, planFile: typeof file === 'string' ? file : null };
}

// ── permission checks (PermissionRequest) ───────────────────────────────────────────────────────────────────────────

const SHELLS = new Set(['Bash', 'PowerShell']);
// A shell call's fields besides the command (BashInput, docs). The two that change where or how the command runs stand
// above it, flagged, unless said false; a field nobody described here stands there too, since nothing says what it does;
// the description and the timeout follow the command. A field's value is written as JSON, on one line: nothing in it can
// pose as a line of its own, and nothing the command says can push a real field off the top.
const RAISED = ['dangerouslyDisableSandbox', 'run_in_background'];
const FLAG_OF = { dangerouslyDisableSandbox: 'unsandboxed', run_in_background: 'background' };
const LOWERED = ['description', 'timeout'];
const PLAIN_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const fieldLine = (key, value) => `${PLAIN_KEY.test(key) ? key : JSON.stringify(key)}: ${JSON.stringify(value) ?? 'null'}`;

function shellCard(input) {
  const keys = Object.keys(input).filter((k) => k !== 'command');
  const raised = RAISED.filter((k) => own(input, k) && input[k] !== false);
  const unknown = keys.filter((k) => !RAISED.includes(k) && !LOWERED.includes(k)).sort();
  const lowered = [...LOWERED, ...RAISED].filter((k) => own(input, k) && !raised.includes(k));
  const above = [...raised, ...unknown].map((k) => fieldLine(k, input[k]));
  const below = lowered.map((k) => fieldLine(k, input[k]));
  const text = [...above, ...(above.length ? [''] : []), input.command, ...(below.length ? ['', ...below] : [])].join('\n');
  const flags = [...raised.map((k) => FLAG_OF[k]), ...(unknown.length ? ['unknown'] : [])];
  return { text, flags };
}

// Removals Claude Code keeps for the human: no allow rule and no PreToolUse allow approves a recognized critical-path
// `rm`/`rmdir` (docs), and whether a PermissionRequest allow does is not measured (design-waves §6, item 2). Claude Code's
// own recognition — home, the working directory and its parents, variables, globs — cannot be redone here without its
// session, so a removal goes to the terminal whenever a target may be one: anything but a named path under the working
// directory. Remove-Item and the cmd built-ins have checks of their own (docs) and are read the same way.
const REMOVERS = new Set(['rm', 'rmdir', 'remove-item', 'ri', 'del', 'erase', 'rd']);
const EXPANDS = /[$`%*?[\]{}]/;            // a variable, a substitution, a cmd variable, a glob, a brace: not known before it runs
const ROOTED = /^(?:[\\/~]|[A-Za-z]:)/;    // the root, a UNC or lone backslash, home, a drive

function mayBeCritical(target) {
  if (target === '' || EXPANDS.test(target) || ROOTED.test(target)) return true;
  const parts = target.split(/[\\/]+/).filter(Boolean);
  return parts.includes('..') || parts.every((p) => p === '.');
}

function targetsOf(words) {
  const out = [];
  let ended = false;
  for (const w of words) {
    if (!ended && w === '--') ended = true;
    else if (!ended && w.startsWith('-')) { const at = w.search(/[:=]/); if (at > 0) out.push(w.slice(at + 1)); }   // -Path:C:\, --x=y
    else out.push(w);
  }
  return out;
}

/** Whether a shell command runs a removal whose target may be a critical path: true, false, or null when it cannot be read. */
function criticalRemoval(command, ps) {
  let segments;
  try { segments = splitCommand(command, { shell: ps ? 'powershell' : 'posix' }); } catch { return null; }
  return segments.some((seg) => {
    const argv = Array.isArray(seg?.argv) ? seg.argv : [];
    if (!REMOVERS.has(argv[0])) return false;
    const targets = targetsOf(argv.slice(1));
    return targets.length === 0 || targets.some(mayBeCritical);   // no target: it comes from somewhere else (xargs, stdin)
  });
}

/**
 * What a permission card shows of a tool call, its length, and the flags the page words in its own language above it
 * ('unsandboxed', 'background', 'unknown'): those are chrome, so no text in the call can pose as one. A shell call with a
 * command shows the command as it runs and every other field around it; any other call — and a shell call without a
 * command — shows its whole input as JSON with a two-space indent. Not shown, with the reason:
 * - 'answer_tool': AskUserQuestion and ExitPlanMode are answered at PreToolUse, never twice.
 * - 'mcp': a hook's allow does not skip the prompt of an MCP tool marked requiresUserInteraction, and the hook's input does
 *   not say which tools carry the mark (docs), so until it is measured no MCP tool goes on a card (design-waves §6, item 2).
 * - 'removal': a removal that may reach a critical path (above).
 * - 'bad_tool', 'bad_input', 'unreadable' (cannot be written out), 'too_long' (past MAX_SHOWN).
 * @param {unknown} tool @param {unknown} input tool_input
 * @returns {{ok:true, text:string, length:number, flags:string[]}|{ok:false, why:string}}
 */
export function permissionCard(tool, input) {
  if (typeof tool !== 'string' || tool === '') return no('bad_tool');
  if (answerKindOf(tool)) return no('answer_tool');
  if (tool.startsWith('mcp__')) return no('mcp');
  if (!isObj(input)) return no('bad_input');
  const shell = SHELLS.has(tool) && typeof input.command === 'string' && input.command !== '';
  let card;
  try { card = shell ? shellCard(input) : { text: JSON.stringify(input, null, 2), flags: [] }; } catch { return no('unreadable'); }
  if (card.text.length > MAX_SHOWN) return no('too_long');
  const command = shell || tool === 'Monitor' ? input.command : null;
  if (typeof command === 'string' && command !== '') {
    const removal = criticalRemoval(command, tool === 'PowerShell');
    if (removal === null) return no('unreadable');
    if (removal) return no('removal');
  }
  return { ok: true, text: card.text, length: card.text.length, flags: card.flags };
}

/** permissionCard's text, or null when no card shows the call. */
export function permissionText(tool, input) {
  const card = permissionCard(tool, input);
  return card.ok ? card.text : null;
}

// ── the request ─────────────────────────────────────────────────────────────────────────────────────────────────────

const sortKeys = (key, value) => (isObj(value) ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])) : value);

/**
 * The hash of a tool input: the first 16 hex characters of SHA-256 over its JSON with every object's keys sorted, so the
 * same input hashes alike however its keys were ordered. Null when it cannot be written out (a cycle, too deep). The one
 * form both sides use: a decision answers the request whose input has this hash, and a permission check follows a gate
 * allow of the same call when the two hashes meet.
 * @param {unknown} value @returns {string|null}
 */
export function inputHash(value) {
  try { return sha256(JSON.stringify(value ?? null, sortKeys)).slice(0, 16); } catch { return null; }
}

/**
 * What one card of `kind` shows for a tool call, with the input's hash: the card the hook sends and the desk rebuilds. The
 * tool must be the kind's: AskUserQuestion for a question, ExitPlanMode for a plan, any other for a permission check.
 * @returns {{ok:true, kind:string, inputHash:string, text:string, length:number}|{ok:false, why:string}} and the kind's own fields
 */
export function answerCard(kind, tool, input) {
  if (!ANSWER_KINDS.includes(kind)) return no('bad_kind');
  if (kind !== 'permission' && answerKindOf(tool) !== kind) return no('other_tool');
  const card = kind === 'question' ? questionCard(input) : kind === 'plan' ? planCard(input) : permissionCard(tool, input);
  if (!card.ok) return card;
  const hash = inputHash(input);
  return hash === null ? no('unreadable') : { ...card, kind, inputHash: hash };
}

/**
 * What is wrong with a text the human wrote at the tower, or null: not text, empty (when `required`; a blank text counts as
 * none), longer than `max`, or holding a control character other than tab and line feed. The desk refuses such a text, and
 * the hook gives no output for a decision that carries one.
 * @param {unknown} text @param {number} max @param {{required?:boolean}} [opts]
 * @returns {null|'not_text'|'empty'|'too_long'|'control'}
 */
export function textProblem(text, max, opts = {}) {
  const required = isObj(opts) && opts.required === true;
  if (text === null || text === undefined) return required ? 'not_text' : null;
  if (typeof text !== 'string') return 'not_text';
  if (text.trim() === '') return required ? 'empty' : null;
  if (text.length > max) return 'too_long';
  return CONTROL.test(text) ? 'control' : null;
}

// ── the reply ───────────────────────────────────────────────────────────────────────────────────────────────────────

const PRE = 'PreToolUse';

/** The JSON for a decision that fits its request; `d` holds what answerOutput checked: the answers, the note, interrupt. */
function written(kind, decision, request, d) {
  if (kind === 'question') {
    return {
      hookSpecificOutput: {
        hookEventName: PRE, permissionDecision: 'allow', permissionDecisionReason: 'Answered in Centaur Tower.',
        updatedInput: { ...request.input, answers: d.answers },
        additionalContext: '[Centaur Tower] The operator answered this question in the control tower, not in the terminal.',
      },
      systemMessage: 'Centaur Tower: answered in the tower.',
    };
  }
  if (decision === 'approve') {
    // The input exactly as received: no updatedPermissions, no setMode — a mode the human did not see is not chosen here.
    return {
      hookSpecificOutput: {
        hookEventName: PRE, permissionDecision: 'allow', permissionDecisionReason: 'Plan approved in Centaur Tower.',
        updatedInput: { ...request.input },
        additionalContext: '[Centaur Tower] The operator approved this plan in the control tower, not in the terminal.',
      },
      systemMessage: 'Centaur Tower: plan approved in the tower.',
    };
  }
  if (decision === 'reject') {
    const lead = '[Centaur Tower] The operator did not approve this plan in the control tower. Stay in plan mode, revise the plan, and present it again with ExitPlanMode.';
    return {
      hookSpecificOutput: { hookEventName: PRE, permissionDecision: 'deny', permissionDecisionReason: d.note ? `${lead}\n\nTheir feedback:\n[centaur:answer:${request.id}]\n${d.note}` : lead },
      systemMessage: 'Centaur Tower: plan not approved in the tower.',
    };
  }
  if (decision === 'allow') {
    // This call only: the input runs as it is and no rule or mode is left behind.
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } }, systemMessage: 'Centaur Tower: allowed in the tower (this call only).' };
  }
  const message = d.note ? `Denied in Centaur Tower by its operator. Reason: ${d.note}` : 'Denied in Centaur Tower by its operator.';
  return {
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message, ...(d.interrupt ? { interrupt: true } : {}) } },
    systemMessage: 'Centaur Tower: denied in the tower.',
  };
}

const none = (outcome, why = null) => ({ outcome, output: null, why });
const mismatch = (why) => none('mismatch', why);

/**
 * The JSON the hook writes for a decision the tower gave, built from the request the hook posted and the tool input it was
 * handed — never from the tower's words, beyond the human's own text (an "Other" answer, a plan's feedback, a reason).
 * `outcome` is the word the hook's telemetry records: 'answer', 'approve', 'reject', 'allow', 'deny' (with output); 'handback'
 * and 'withdrawn' (the terminal asks); 'stopped' (a stop settled the request: the hook writes the stop's own reply, D85);
 * 'mismatch' with `why` when the decision is not this request's, or does not fit it, or the request is one no card shows.
 * @param {{id:string, kind:string, tool:string, toolUseId?:string|null, input:object}} request
 * @param {{id:string, kind:string, decision:string|null, note?:unknown, stop?:boolean, picks?:unknown, interrupt?:unknown, toolUseId?:unknown, inputHash?:unknown}} decision
 *   the tower's answer to GET /hook/approval/:id
 * @returns {{outcome:string, output:object|null, why:string|null}}
 */
export function answerOutput(request, decision) {
  if (!isObj(request)) return mismatch('bad_request');
  const { kind, tool, id } = request;
  if (!ANSWER_KINDS.includes(kind)) return mismatch('bad_kind');
  if (typeof id !== 'string' || !REQUEST_ID.test(id) || id.includes('..')) return mismatch('bad_id');
  const card = answerCard(kind, tool, request.input);
  if (!card.ok) return mismatch(card.why);
  if (!isObj(decision)) return mismatch('not_object');
  if (decision.id !== id) return mismatch('other_request');
  if (decision.kind !== kind) return mismatch('other_kind');
  if (decision.stop === true) return none('stopped');
  if (decision.inputHash !== card.inputHash) return mismatch('other_input');
  const call = kind === 'permission' ? null : request.toolUseId;
  if (kind !== 'permission' && blank(call)) return mismatch('bad_request');
  if ((decision.toolUseId ?? null) !== call) return mismatch('other_call');
  const word = decision.decision;
  if (typeof word === 'string' && own(SETTLED_ELSEWHERE, word)) return none(SETTLED_ELSEWHERE[word]);
  if (typeof word !== 'string' || !DECISIONS[kind].includes(word)) return mismatch('bad_decision');
  const interrupt = decision.interrupt ?? false;
  if (typeof interrupt !== 'boolean' || (interrupt && word !== 'deny')) return mismatch('bad_interrupt');
  const d = { interrupt };
  if (kind === 'question') {
    const answered = answersFrom(card.questions, decision.picks);
    if (!answered.ok) return mismatch(answered.why);
    d.answers = answered.answers;
  }
  if (word === 'reject' || word === 'deny') {
    if (textProblem(decision.note, NOTE_MAX[kind])) return mismatch('bad_note');
    d.note = typeof decision.note === 'string' ? decision.note.trim() : '';
  }
  return { outcome: word, output: written(kind, word, request, d), why: null };
}
