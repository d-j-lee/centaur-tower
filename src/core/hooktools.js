// Which tools go where, by name alone, as a leaf: the hook routes each PreToolUse by these before it knows whether it needs
// the gate's rules or the answer cards, both of which load the shell parser (D_NEW_lean). src/core/gate.js and
// src/core/answer.js re-export them, so each rule is said once.

/**
 * The tools the gate sees (D88): the two shells, agent and workflow starts, and MCP tools — whole names, as the anchored
 * PreToolUse matcher in hooks/hooks.json names them. The two must stay one pair (test/unit/hooks-manifest.test.js): that
 * matcher also hands the hook the question and plan tools, which are never the gate's, whatever a policy rule names. File
 * edits and web requests are not seen: Claude Code's permission mode decides those.
 */
const GATED_TOOL = /^(?:Bash|PowerShell|Agent|Workflow)$|^mcp__/;
/** @param {unknown} name a tool name @returns {boolean} */
export const isGatedTool = (name) => typeof name === 'string' && GATED_TOOL.test(name);

// The tools the tower answers at PreToolUse, by their whole names — the same pair tools.js `askKind` names (a test holds them
// together; tools.js is not loaded by the hook).
const ANSWERED_BY_TOOL = { AskUserQuestion: 'question', ExitPlanMode: 'plan' };

/** The kind of answer a tool's call asks for ('question' | 'plan'), or null: whole names, a tool called "toString" is none. */
export const answerKindOf = (tool) => (typeof tool === 'string' && Object.hasOwn(ANSWERED_BY_TOOL, tool) ? ANSWERED_BY_TOOL[tool] : null);
