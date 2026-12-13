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
import { splitCommand, readsStdin, launchers } from './shell.js';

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
const PATH_MAX = 4096;                     // the longest path a plan file, a cwd or a home may be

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

// The fields of ExitPlanMode's input (docs). `allowedPrompts` is deprecated and ignored by Claude Code, but before v2.1.205 it
// asked for Bash permissions: no card shows it and an approval leaves it out (approvedPlan), so the approval covers the plan
// and its file alone. A field nobody described is not shown either, so it is not passed on: the plan is not shown at all.
const PLAN_KEYS = new Set(['plan', 'planFilePath', 'allowedPrompts']);
const approvedPlan = (input) => Object.fromEntries(Object.entries(input).filter(([k]) => k !== 'allowedPrompts'));

/**
 * What a plan card shows: the plan Claude Code put in the input, as written — not drawn as markdown, which can hide words —
 * its length, and the plan file. A plan that is missing, blank or longer than MAX_SHOWN is not shown, nor one whose input
 * holds a field nobody described ('unknown_field').
 * @param {unknown} input tool_input @returns {{ok:true, text:string, length:number, planFile:string|null}|{ok:false, why:string}}
 */
export function planCard(input) {
  if (!isObj(input)) return no('bad_input');
  if (Object.keys(input).some((k) => !PLAN_KEYS.has(k))) return no('unknown_field');
  if (blank(input.plan)) return no('no_plan');
  if (input.plan.length > MAX_SHOWN) return no('too_long');
  const file = input.planFilePath;
  if (own(input, 'planFilePath') && (typeof file !== 'string' || file.length > PATH_MAX)) return no('bad_plan_file');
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
// own recognition cannot be redone here, so a removal goes to the terminal whenever this reading cannot rule a target out
// of the docs' list — the root and the top-level directories, a drive's root and top-level directories, home and its
// parents, the working directory and its parents, the mounted drive paths, variables, substitutions, globs — whatever the
// tool, flag or launcher that runs it. It is a reading written from that list, not a proof: the docs' "Dangerous rm
// operation not ruled out" (Claude Code's own parser reads the line otherwise) cannot be redone, and a script a shell reads
// from a file is not read. Remove-Item and the cmd built-ins have checks of their own (docs) and are read the same way.
const REMOVERS = new Set(['rm', 'rmdir', 'remove-item', 'ri', 'del', 'erase', 'rd']);
const EXPANDS = /[$`%*?[\]{}]/;            // a variable, a substitution, a cmd variable, a glob, a brace: not known before it runs
const ROOTED = /^(?:[\\/~]|[A-Za-z]:)/;    // the root, a UNC or lone backslash, home, a drive
const SHORT_NAME = /~\d/;                  // a Windows 8.3 short name (C:\Users\LONGNA~1 is home)
// Where a relative target counts from moves: a directory change anywhere in the line, and a launcher that may run its
// command elsewhere (`env -C`, `sudo -D`) or hand it targets of its own (`xargs`) — any launcher, rather than a list of them.
const MOVES = new Set(['cd', 'pushd', 'popd', 'chdir', 'set-location', 'sl', 'push-location', 'pop-location']);
// A shell whose script comes at run time, from where no card shows it: a pipe, a file, a process substitution.
const STDIN_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash']);   // shell.js readsStdin's shells
const OTHER_SHELLS = new Set(['pwsh', 'powershell', 'cmd']);
const RUNS = /^-(?:exec|execdir|ok|okdir)$/;   // find runs a command on what it finds
const MAX_SCRIPTS = 4;                     // how deep heredoc scripts are read; past it, what they hold is not known
// The mounted drive prompt's paths under the root (docs): a segment list and the most segments a path under it may have.
const MOUNTS = [[['volumes'], 3], [['system', 'volumes'], 4], [['media'], 4], [['run', 'media'], 5]];
const nameOf = (w) => (typeof w === 'string' ? w.slice(Math.max(w.lastIndexOf('/'), w.lastIndexOf('\\')) + 1).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '') : '');

/**
 * An absolute path as its root ('/' or a drive, 'c:') and its segments — '.' dropped, '..' stepped back, case folded, as
 * macOS and Windows read it — or null when it is not one this can place: not text, relative, a UNC path. Git Bash's `/c/…`
 * is drive c.
 */
function placeOf(p) {
  if (typeof p !== 'string' || p === '' || p.length > PATH_MAX) return null;
  const s = p.replace(/\\/g, '/');
  let root;
  let rest;
  if (/^[A-Za-z]:(?:\/|$)/.test(s)) { root = s.slice(0, 2).toLowerCase(); rest = s.slice(2); }
  else if (/^\/[A-Za-z](?:\/|$)/.test(s)) { root = `${s[1].toLowerCase()}:`; rest = s.slice(2); }
  else if (s.startsWith('/') && !s.startsWith('//')) { root = '/'; rest = s; }
  else return null;
  const parts = [];
  for (const part of rest.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '' && part !== '.') parts.push(part.toLowerCase());
  }
  return { root, parts };
}

/** Where relative targets count from: the working directory and home, both placed, or null when either is not known. */
function baseOf(where) {
  if (!isObj(where)) return null;
  const cwd = placeOf(where.cwd);
  const home = placeOf(where.home);
  return cwd && home ? { cwd, home } : null;
}

/** Whether a placed path is on the docs' list: the root or a top-level directory (a drive's too), home or a parent of it, a mounted drive path. */
function onTheList({ root, parts }, home) {
  if (parts.length <= 1) return true;
  if (home.root === root && parts.length <= home.parts.length && parts.every((p, i) => home.parts[i] === p)) return true;
  if (root !== '/') return false;
  if (parts[0] === 'mnt') return parts.length === 2 || (parts.length === 3 && parts[1].length === 1);   // /mnt/<name>, /mnt/<letter>/<name>
  return MOUNTS.some(([under, most]) => parts.length <= most && under.every((p, i) => parts[i] === p));
}

/** Whether a removal target may be a critical path, counted from `base` (null: where it counts from is not known). */
function mayBeCritical(target, base) {
  if (target === '' || EXPANDS.test(target) || ROOTED.test(target) || SHORT_NAME.test(target)) return true;
  const parts = target.split(/[\\/]+/).filter((p) => p !== '' && p !== '.');
  if (parts.length === 0 || parts.includes('..')) return true;              // the working directory, or what stands above it
  if (base === null) return true;
  return onTheList({ root: base.cwd.root, parts: [...base.cwd.parts, ...parts.map((p) => p.toLowerCase())] }, base.home);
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

/**
 * Whether a shell command runs a removal whose target may be a critical path: true, false, or null when it cannot be read.
 * A remover's targets must all stand in the command: one fed by a PowerShell pipeline (which binds -Path), run by xargs or by
 * find -exec takes others. A shell's script is read where the command holds it — `sh -c`'s (shell.js reads it), a heredoc's
 * or a here-string's (read here, as `sh -c`'s) — and one that comes over a pipe, from a file or a process substitution is not
 * on the card at all.
 * @param {string} command @param {boolean} ps @param {{cwd:object, home:object}|null} base @param {number} [depth]
 */
function criticalRemoval(command, ps, base, depth = 0) {
  if (depth > MAX_SCRIPTS) return true;
  let segments;
  try { segments = splitCommand(command, { shell: ps ? 'powershell' : 'posix' }); } catch { return null; }
  const argvOf = (seg) => (Array.isArray(seg?.argv) ? seg.argv : []);
  const from = segments.some((seg) => MOVES.has(argvOf(seg)[0])) ? null : base;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const argv = argvOf(seg);
    const name = argv[0];
    const piped = i > 0 && segments[i - 1]?.sep === '|';
    const redirected = (Array.isArray(seg?.redirects) ? seg.redirects : []).some((r) => r?.op === '<');
    if (REMOVERS.has(name)) {
      if (ps && piped) return true;
      const targets = targetsOf(argv.slice(1));
      const counted = launchers(seg).length > 0 ? null : from;
      if (targets.length === 0 || targets.some((t) => mayBeCritical(t, counted))) return true;
    } else if (name === 'find') {
      if (argv.some((w, k) => RUNS.test(w) && REMOVERS.has(nameOf(argv[k + 1])))) return true;
    } else if (STDIN_SHELLS.has(name)) {
      if (argv.slice(1).some((w) => w.startsWith('<('))) return true;
      if (readsStdin(argv)) {
        if (piped || redirected) return true;
        if (typeof seg?.stdin === 'string' && seg.stdin !== '') {
          const inner = criticalRemoval(seg.stdin, false, from, depth + 1);
          if (inner !== false) return inner;
        }
      }
    } else if (OTHER_SHELLS.has(name) && (piped || redirected)) return true;
  }
  return false;
}

/**
 * What a permission card shows of a tool call, its length, and the flags the page words in its own language above it
 * ('unsandboxed', 'background', 'unknown'): those are chrome, so no text in the call can pose as one. A shell call with a
 * command shows the command as it runs and every other field around it; any other call — and a shell call without a
 * command — shows its whole input as JSON with a two-space indent. Not shown, with the reason:
 * - 'answer_tool': AskUserQuestion and ExitPlanMode are answered at PreToolUse, never twice.
 * - 'mcp': a hook's allow does not skip the prompt of an MCP tool marked requiresUserInteraction, and the hook's input does
 *   not say which tools carry the mark (docs), so until it is measured no MCP tool goes on a card (design-waves §6, item 2).
 * - 'removal': a removal that may reach a critical path (above). A relative target counts from `where.cwd`, and `where.home`
 *   says which paths above it are the human's own: without both, as absolute paths, every relative target may be one.
 * - 'bad_tool', 'bad_input', 'unreadable' (cannot be written out), 'too_long' (past MAX_SHOWN).
 * @param {unknown} tool @param {unknown} input tool_input
 * @param {{cwd?:unknown, home?:unknown}} [where] the hook input's cwd, and the home the caller is handed (no clock, no environment here)
 * @returns {{ok:true, text:string, length:number, flags:string[]}|{ok:false, why:string}}
 */
export function permissionCard(tool, input, where) {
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
    const removal = criticalRemoval(command, tool === 'PowerShell', baseOf(where));
    if (removal === null) return no('unreadable');
    if (removal) return no('removal');
  }
  return { ok: true, text: card.text, length: card.text.length, flags: card.flags };
}

/** permissionCard's text, or null when no card shows the call. */
export function permissionText(tool, input, where) {
  const card = permissionCard(tool, input, where);
  return card.ok ? card.text : null;
}

// ── the request ─────────────────────────────────────────────────────────────────────────────────────────────────────

const sortKeys = (key, value) => (isObj(value) ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])) : value);

/**
 * The hash of a tool input: the first 16 hex characters of SHA-256 over the UTF-16LE code units of its JSON with every
 * object's keys sorted (redact.js sha256 — not over its UTF-8 bytes, which differ even for ASCII), so the same input hashes
 * alike however its keys were ordered. Null when it cannot be written out (a cycle, too deep). The one form both sides use —
 * a decision answers the request whose input has this hash, and a permission check follows a gate allow of the same call
 * when the two hashes meet — so whoever compares one calls this function rather than writing the form again. It is not the
 * hook's telemetry hash.
 * @param {unknown} value @returns {string|null}
 */
export function inputHash(value) {
  try { return sha256(JSON.stringify(value ?? null, sortKeys)).slice(0, 16); } catch { return null; }
}

/**
 * What one card of `kind` shows for a tool call, with the input's hash: the card the hook sends and the desk rebuilds. The
 * tool must be the kind's: AskUserQuestion for a question, ExitPlanMode for a plan, any other for a permission check.
 * `where` ({cwd, home}) places a permission check's removal targets (permissionCard).
 * @returns {{ok:true, kind:string, inputHash:string, text:string, length:number}|{ok:false, why:string}} and the kind's own fields
 */
export function answerCard(kind, tool, input, where) {
  if (!ANSWER_KINDS.includes(kind)) return no('bad_kind');
  if (kind !== 'permission' && answerKindOf(tool) !== kind) return no('other_tool');
  const card = kind === 'question' ? questionCard(input) : kind === 'plan' ? planCard(input) : permissionCard(tool, input, where);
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
    // The input as received, less allowedPrompts (PLAN_KEYS): no updatedPermissions, no setMode — a mode the human did not
    // see is not chosen here.
    return {
      hookSpecificOutput: {
        hookEventName: PRE, permissionDecision: 'allow', permissionDecisionReason: 'Plan approved in Centaur Tower.',
        updatedInput: approvedPlan(request.input),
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
 * A stop is honoured on the request's id and kind alone: it lets nothing run.
 * @param {{id:string, kind:string, tool:string, toolUseId?:string|null, cwd?:string, input:object}} request the hook's own:
 *   its cwd places a permission check's removal targets
 * @param {{id:string, kind:string, decision:string|null, note?:unknown, stop?:boolean, picks?:unknown, interrupt?:unknown, toolUseId?:unknown, inputHash?:unknown}} decision
 *   the tower's answer to GET /hook/approval/:id
 * @param {{home?:unknown}} [where] the home the hook is handed (permissionCard)
 * @returns {{outcome:string, output:object|null, why:string|null}}
 */
export function answerOutput(request, decision, where) {
  if (!isObj(request)) return mismatch('bad_request');
  const { kind, tool, id } = request;
  if (!ANSWER_KINDS.includes(kind)) return mismatch('bad_kind');
  if (typeof id !== 'string' || !REQUEST_ID.test(id) || id.includes('..')) return mismatch('bad_id');
  const card = answerCard(kind, tool, request.input, { cwd: request.cwd, home: isObj(where) ? where.home : undefined });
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
