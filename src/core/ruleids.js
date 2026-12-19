// The ids of the gate's built-in rules (src/core/gate.js GATE_RULE_IDS), as a leaf: the policy reader (src/store/state.js)
// checks gate.disable against them, and it is loaded by every hook and every status line run, which must not load the
// rules and the shell parser behind them for that (D_NEW_lean). test/unit/statusline-load.test.js holds the two lists equal.
export const RULE_IDS = Object.freeze(['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'terminal-input', 'mcp-destructive']);
