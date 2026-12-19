// The ids of the gate's built-in rules, as src/core/gate.js names them (GATE_RULE_IDS), for what checks `gate.disable`
// without loading the rules: the store (src/store/state.js), which every hook and every status line run loads, would
// otherwise load the rule table and the shell parser with it (D_NEW_statusline). test/unit/statusline-load.test.js holds
// the two lists equal.
export const RULE_IDS = Object.freeze(['force-push', 'delete-remote', 'discard-changes', 'recursive-delete', 'merge-pr', 'publish', 'infra-destroy', 'drop-data', 'terminal-input', 'mcp-destructive']);
