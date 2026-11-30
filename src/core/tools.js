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
export const ASK_TOOLS = { AskUserQuestion: 'question', ExitPlanMode: 'plan' };
/** Why a pending call of this tool waits for the human ('question' | 'plan'), or null. A tool named "toString" is not one of them. */
export const askKind = (name) => (typeof name === 'string' && Object.hasOwn(ASK_TOOLS, name) ? ASK_TOOLS[name] : null);

const LABEL_KEEP = 64;
const NAME_KEEP = 160;          // a file name is shown whole unless it is absurd
const DETAIL_KEEP = 600;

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
    // `questions` should be a list of {question}. A bare string or a single object in its place is still a question to show.
    const asked = (Array.isArray(given.questions) ? given.questions : [given.questions]).map((q) => asText(isObj(q) ? q.question : q)).filter(Boolean);
    return { label: clip(asked[0] ?? field('question'), 80), detail: clip(asked.join(' / '), DETAIL_KEEP) };
  }
  if (tool === 'ExitPlanMode') return { label: 'plan', detail: clip(field('plan'), DETAIL_KEEP) };
  if (tool.startsWith('mcp__')) {
    const [, server, ...rest] = tool.split('__');
    return { label: clip(`${server}·${rest.join('__')}`, 80), detail: preview(input, 300) };
  }
  const firstString = typeof input === 'string' ? input : Object.values(given).find((v) => typeof v === 'string') ?? '';
  return { label: clip(firstLine(firstString, 200), LABEL_KEEP) || clip(tool, LABEL_KEEP) || 'tool', detail: preview(input ?? {}, 300) };
}
