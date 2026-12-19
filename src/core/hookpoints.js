// Where a hook of Centaur's can reach a turn while it runs (D85): the calls its PreToolUse hook runs for. The plugin's
// manifest (hooks/hooks.json) gives Claude Code this matcher; a test reads the manifest and holds the two together. A
// read, an edit, a search or a file write passes no hook of ours, so a stop or a directive waits for one of these — a
// shell or PowerShell command, an MCP call, a subagent or workflow start, a question or a plan put to the human — for a
// permission prompt (PermissionRequest), or for the turn's end. One predicate: every reading of "a hook point went by"
// asks it (src/core/session.js counts the model messages that held such a call). Pure: no I/O.

/** The PreToolUse matcher of hooks/hooks.json, as Claude Code reads it: a regular expression tested against the tool's name. */
export const PRE_TOOL_USE_MATCHER = '^(?:Bash|PowerShell|Agent|Workflow|AskUserQuestion|ExitPlanMode)$|^mcp__';
const PRE_TOOL_USE = new RegExp(PRE_TOOL_USE_MATCHER);

/**
 * Whether Centaur's PreToolUse hook runs before a call to this tool: a hook point where a stop is taken (and, at a call of
 * the main session, a directive handed over). Anything but a name is no call.
 * @param {unknown} name the tool's name as the transcript wrote it
 * @returns {boolean}
 */
export function runsPreToolUse(name) {
  return typeof name === 'string' && PRE_TOOL_USE.test(name);
}
