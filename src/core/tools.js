// What a tool call *is* for a human reader: an activity class and a short label.
// A tool input is whatever JSON the transcript holds for it — a string where a list should be, a
// megabyte of text, nesting thousands of levels deep. Everything here answers for any of it and
// never throws: one odd tool call must not cost the session it belongs to, let alone the others.
import { asText, baseName, clip, firstLine, relPath } from './text.js';

/** Activity classes, ordered roughly by how much they change the world. */
const CLASS_OF = {
  Read: 'explore', Grep: 'explore', Glob: 'explore', LS: 'explore', NotebookRead: 'explore', WebFetch: 'explore', WebSearch: 'explore', ToolSearch: 'explore',
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Bash: 'run', PowerShell: 'run', BashOutput: 'run', KillShell: 'run', KillBash: 'run', Monitor: 'run',
  Agent: 'delegate', Task: 'delegate', SendMessage: 'delegate', Workflow: 'delegate',
  TodoWrite: 'plan', TaskCreate: 'plan', TaskUpdate: 'plan', TaskList: 'plan', TaskGet: 'plan', EnterPlanMode: 'plan',
  ExitPlanMode: 'ask', AskUserQuestion: 'ask',
  Skill: 'skill',
};

export const KNOWN_TOOLS = Object.keys(CLASS_OF);
export const FILE_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'NotebookRead']);
export const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
export const AGENT_TOOLS = new Set(['Agent', 'Task']);
/** Tools whose pending state means "the human has to answer". */
const ASK_TOOLS = { AskUserQuestion: 'question', ExitPlanMode: 'plan' };
/** Why a pending call of this tool waits for the human ('question' | 'plan'), or null. A tool named "toString" is not one of them. */
export const askKind = (name) => (typeof name === 'string' && Object.hasOwn(ASK_TOOLS, name) ? ASK_TOOLS[name] : null);
/** The GitHub MCP server's tools for a pull request, by the end of the name Claude Code gives them (`mcp__<server>__…`). */
const PR_TOOLS = [[/__create_pull_request$/, 'opened'], [/__merge_pull_request$/, 'merged']];
/** What a call of this tool does to a pull request ('opened' | 'merged'), or null. Whether the call came to it, its result says. */
export const prToolOutcome = (name) => (typeof name === 'string' ? PR_TOOLS.find(([tool]) => tool.test(name))?.[1] ?? null : null);

const LABEL_KEEP = 64;
const NAME_KEEP = 160;          // a file name is shown whole unless it is absurd
const DETAIL_KEEP = 600;
// What a human decides on is not clipped away: a plan is read whole up to this much, a question with its options.
const PLAN_KEEP = 20_000;
const QUESTIONS_KEPT = 8;
const OPTIONS_KEPT = 8;
const CHOICE_KEEP = 300;
// A failing check's output: the start (what ran), the end (the verdict) and the lines between that name a failure.
const FAIL_HEAD = 300;
const FAIL_TAIL = 1200;
const FAIL_MARKS = 20;
const MARK_KEEP = 200;
const FAILURE_LINE = /FAIL|Error|✗|failed|AssertionError|Tests:/;

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function toolClass(name) {
  if (typeof name !== 'string') return 'other';
  if (Object.hasOwn(CLASS_OF, name)) return CLASS_OF[name];
  return name.startsWith('mcp__') ? 'mcp' : 'other';
}

/** The file a tool call points at: a non-empty string, or null. */
export function filePathOf(input) {
  if (!isObj(input)) return null;
  for (const key of ['file_path', 'notebook_path', 'path']) {
    if (typeof input[key] === 'string' && input[key] !== '') return input[key];
  }
  return null;
}

const PREVIEW_DEPTH = 8;

/**
 * The beginning of an input as compact JSON, for the expanded row. It writes only what will be
 * shown: JSON.stringify would serialise a megabyte to keep 300 characters, and gives up with a
 * stack overflow on an input nested a few thousand levels deep.
 */
function preview(value, max) {
  let out = '';
  const put = (v, depth) => {
    if (typeof v === 'string') out += JSON.stringify(v.slice(0, max));
    else if (v === null || typeof v !== 'object') out += String(v);
    else if (depth >= PREVIEW_DEPTH) out += Array.isArray(v) ? '[…]' : '{…}';
    else {
      const list = Array.isArray(v);
      out += list ? '[' : '{';
      let n = 0;
      for (const key of list ? v.keys() : Object.keys(v)) {
        if (out.length > max) break;
        out += `${n++ ? ',' : ''}${list ? '' : `${JSON.stringify(key.slice(0, max))}:`}`;
        put(v[key], depth + 1);
      }
      out += list ? ']' : '}';
    }
  };
  put(value, 0);
  return clip(out, max);
}

/**
 * The questions an AskUserQuestion call put to the human, each with its options as it offered them: one line per
 * question (its header in brackets), then one numbered line per option ("label — description"). What the human is
 * asked to choose between is what they need to see; at most 8 questions of 8 options, each part cut at 300 characters.
 */
function questionsText(list) {
  const out = [];
  for (const q of list.slice(0, QUESTIONS_KEPT)) {
    const item = isObj(q) ? q : { question: q };
    const header = clip(asText(item.header), 60);
    const question = clip(asText(item.question), CHOICE_KEEP);
    if (!question && !header) continue;
    out.push(`${header ? `[${header}] ` : ''}${question}`);
    const options = Array.isArray(item.options) ? item.options : [];
    options.slice(0, OPTIONS_KEPT).forEach((o, i) => {
      const option = isObj(o) ? o : { label: o };
      const name = clip(asText(option.label), CHOICE_KEEP);
      const description = clip(asText(option.description), CHOICE_KEEP);
      if (name || description) out.push(`  ${i + 1}. ${name}${description ? ` — ${description}` : ''}`);
    });
    if (options.length > OPTIONS_KEPT) out.push(`  … +${options.length - OPTIONS_KEPT}`);
  }
  if (list.length > QUESTIONS_KEPT) out.push(`… +${list.length - QUESTIONS_KEPT}`);
  return out.join('\n');
}

/**
 * The output of a check that failed, as it is kept to show: the first 300 characters (what ran, a banner), up to
 * 20 lines between that name a failure (/FAIL|Error|✗|failed|AssertionError|Tests:/, each cut at 200), and the last
 * 1,200 characters (the summary a runner prints last). An output short enough is kept whole. Linear in its length.
 * The caller passes the text as it is shown (masked), so the cut never leaves part of a secret behind.
 */
export function checkOutput(text) {
  const all = asText(text).trim();
  if (all.length <= FAIL_HEAD + FAIL_TAIL) return all;
  const middle = all.slice(FAIL_HEAD, all.length - FAIL_TAIL);
  const marks = [];
  for (let at = 0; at < middle.length && marks.length < FAIL_MARKS;) {
    const end = middle.indexOf('\n', at);
    const line = middle.slice(at, end === -1 ? middle.length : end);
    if (FAILURE_LINE.test(line)) marks.push(clip(line.trim(), MARK_KEEP));
    at = end === -1 ? middle.length : end + 1;
  }
  return [all.slice(0, FAIL_HEAD), '…', ...marks, ...(marks.length ? ['…'] : []), all.slice(all.length - FAIL_TAIL)].join('\n');
}

/** @returns {{label:string, detail:string}} label for chips, detail for the expanded row */
export function describeTool(name, input = {}, cwd = '') {
  const tool = asText(name);
  const given = isObj(input) ? input : {};
  const field = (key) => asText(given[key]);
  if (FILE_TOOLS.has(tool)) {
    const p = relPath(filePathOf(given) ?? '', cwd);
    return { label: clip(baseName(p), NAME_KEEP) || tool, detail: clip(p, DETAIL_KEEP) };
  }
  if (SHELL_TOOLS.has(tool)) {
    const cmd = field('command');
    return { label: clip(firstLine(cmd, 400), LABEL_KEEP), detail: clip(cmd, DETAIL_KEEP) };
  }
  if (tool === 'Grep' || tool === 'Glob') {
    const where = field('path') ? ` in ${relPath(field('path'), cwd)}` : field('glob') ? ` (${field('glob')})` : '';
    return { label: clip(field('pattern'), 48), detail: clip(`${field('pattern')}${where}`, 300) };
  }
  if (tool === 'WebFetch') return { label: clip(field('url').replace(/^https?:\/\//, ''), 56), detail: clip(field('url'), DETAIL_KEEP) };
  if (tool === 'WebSearch') return { label: clip(field('query'), 56), detail: clip(field('query'), DETAIL_KEEP) };
  if (AGENT_TOOLS.has(tool)) return { label: clip(field('description') || field('subagent_type') || 'agent', LABEL_KEEP), detail: clip(field('prompt'), DETAIL_KEEP) };
  if (tool === 'Skill') return { label: clip(field('skill') || 'skill', LABEL_KEEP), detail: clip(field('args'), DETAIL_KEEP) };
  if (tool === 'TodoWrite') return { label: `${Array.isArray(given.todos) ? given.todos.length : 0} items`, detail: '' };
  if (tool === 'TaskCreate') return { label: clip(field('subject'), LABEL_KEEP), detail: clip(field('description'), 300) };
  if (tool === 'TaskUpdate') return { label: clip(`#${field('taskId') || '?'}${field('status') ? ` → ${field('status')}` : ''}`, LABEL_KEEP), detail: '' };
  if (tool === 'AskUserQuestion') {
    // `questions` should be a list of {question, header, options}. A bare string or a single object in its place is still a question to show.
    const list = Array.isArray(given.questions) ? given.questions : [given.questions];
    const asked = list.map((q) => asText(isObj(q) ? q.question : q)).filter(Boolean);
    // Questions with nothing to choose from read as one line; with options or headers, each on its own (questionsText).
    const plain = list.every((q) => !isObj(q) || ((!Array.isArray(q.options) || q.options.length === 0) && !asText(q.header)));
    return { label: clip(asked[0] ?? field('question'), 80), detail: plain ? clip(asked.join(' / '), DETAIL_KEEP) : questionsText(list) };
  }
  if (tool === 'ExitPlanMode') return { label: 'plan', detail: clip(field('plan'), PLAN_KEEP) };
  if (tool.startsWith('mcp__')) {
    const [, server, ...rest] = tool.split('__');
    return { label: clip(`${server}·${rest.join('__')}`, 80), detail: preview(input, 300) };
  }
  const firstString = typeof input === 'string' ? input : Object.values(given).find((v) => typeof v === 'string') ?? '';
  return { label: clip(firstLine(firstString, 200), LABEL_KEEP) || clip(tool, LABEL_KEEP) || 'tool', detail: preview(input ?? {}, 300) };
}
