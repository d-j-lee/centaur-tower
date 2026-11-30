// What a tool call *is* for a human reader: an activity class and a short label.
import { baseName, clip, firstLine, relPath } from './text.js';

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

export const FILE_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'NotebookRead']);
export const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
export const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
export const AGENT_TOOLS = new Set(['Agent', 'Task']);
/** Tools whose pending state means "the human has to answer". */
export const ASK_TOOLS = { AskUserQuestion: 'question', ExitPlanMode: 'plan' };

export function toolClass(name) {
  if (CLASS_OF[name]) return CLASS_OF[name];
  return typeof name === 'string' && name.startsWith('mcp__') ? 'mcp' : 'other';
}

export const filePathOf = (input) => input?.file_path ?? input?.notebook_path ?? input?.path ?? null;

/** @returns {{label:string, detail:string}} label for chips, detail for the expanded row */
export function describeTool(name, input = {}, cwd = '') {
  if (FILE_TOOLS.has(name)) {
    const p = relPath(filePathOf(input) ?? '', cwd);
    return { label: baseName(p) || name, detail: p };
  }
  if (SHELL_TOOLS.has(name)) {
    const cmd = String(input.command ?? '');
    return { label: clip(firstLine(cmd, 400), 64), detail: clip(cmd, 600) };
  }
  if (name === 'Grep' || name === 'Glob') {
    const where = input.path ? ` in ${relPath(input.path, cwd)}` : input.glob ? ` (${input.glob})` : '';
    return { label: clip(String(input.pattern ?? ''), 48), detail: clip(`${input.pattern ?? ''}${where}`, 300) };
  }
  if (name === 'WebFetch') return { label: clip(String(input.url ?? '').replace(/^https?:\/\//, ''), 56), detail: String(input.url ?? '') };
  if (name === 'WebSearch') return { label: clip(String(input.query ?? ''), 56), detail: String(input.query ?? '') };
  if (AGENT_TOOLS.has(name)) return { label: clip(String(input.description ?? input.subagent_type ?? 'agent'), 64), detail: clip(String(input.prompt ?? ''), 600) };
  if (name === 'Skill') return { label: String(input.skill ?? 'skill'), detail: String(input.args ?? '') };
  if (name === 'TodoWrite') return { label: `${input.todos?.length ?? 0} items`, detail: '' };
  if (name === 'TaskCreate') return { label: clip(String(input.subject ?? ''), 64), detail: clip(String(input.description ?? ''), 300) };
  if (name === 'TaskUpdate') return { label: `#${input.taskId ?? '?'}${input.status ? ` → ${input.status}` : ''}`, detail: '' };
  if (name === 'AskUserQuestion') {
    const q = input.questions?.[0]?.question ?? input.question ?? '';
    return { label: clip(String(q), 80), detail: clip((input.questions ?? []).map((x) => x.question).join(' / '), 600) };
  }
  if (name === 'ExitPlanMode') return { label: 'plan', detail: clip(String(input.plan ?? ''), 600) };
  if (typeof name === 'string' && name.startsWith('mcp__')) {
    const [, server, ...tool] = name.split('__');
    return { label: `${server}·${tool.join('__')}`, detail: clip(JSON.stringify(input), 300) };
  }
  const firstString = Object.values(input ?? {}).find((v) => typeof v === 'string') ?? '';
  return { label: clip(firstLine(firstString, 200), 64) || name, detail: clip(JSON.stringify(input ?? {}), 300) };
}
