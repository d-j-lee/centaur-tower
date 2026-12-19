// What hooks/hooks.json registers, read as Claude Code reads it (hooks.md "Matcher patterns", 2026-12-12, document grade):
// a matcher of letters, digits, `_` and `|` only is a list of exact names; any other character makes it a regular
// expression, tested unanchored against the tool name. The PreToolUse matcher and isGatedTool are one pair (D88):
// every tool the gate sees must reach the hook, and the hook reaches no tool the gate does not see except the two
// answer tools, which the hook records and leaves alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isGatedTool } from '../../src/core/gate.js';
import { WAKE_HARD_SEC } from '../../src/hooks/waiter.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
const only = (event) => {
  assert.ok(Array.isArray(manifest[event]) && manifest[event].length === 1, `${event}: one group`);
  const [group] = manifest[event];
  assert.equal(group.hooks.length, 1, `${event}: one hook`);
  return { matcher: group.matcher, hook: group.hooks[0] };
};
/** Claude Code's reading of a matcher: an exact-name list, or else an unanchored regular expression. */
const matches = (matcher, name) => (/^[A-Za-z0-9_|]*$/.test(matcher) ? matcher.split('|').includes(name) : new RegExp(matcher).test(name));

const REACHED = ['Bash', 'PowerShell', 'Agent', 'Workflow', 'mcp__s__t', 'mcp__github__delete_repository', 'AskUserQuestion', 'ExitPlanMode'];
// The task-list and agent-listing tools an unanchored `Task`/`Agent` would catch, a `Task` tool
// 2.1.345 does not have, the edits and web requests the gate leaves to Claude Code's permission mode (D88), and names
// that only contain or extend a gated one.
const NOT_REACHED = ['TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList', 'TaskStop', 'Task', 'ListAgents', 'SubagentHandback',
  'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Grep', 'Glob',
  'Agents', 'SubAgent', 'BashTool', 'MyBash', 'PowerShellX', 'Workflows', 'xmcp__s__t', 'Mcp__s__t', 'AskUserQuestions', 'ExitPlanModeNow', ''];
const ANSWER_TOOLS = ['AskUserQuestion', 'ExitPlanMode'];

test('PreToolUse: the matcher is a regular expression anchored to whole names, read as Claude Code reads it', () => {
  const { matcher, hook } = only('PreToolUse');
  assert.equal(matcher, '^(?:Bash|PowerShell|Agent|Workflow|AskUserQuestion|ExitPlanMode)$|^mcp__');
  assert.ok(!/^[A-Za-z0-9_|]*$/.test(matcher), 'it holds other characters, so Claude Code reads it as a regular expression, not a list');
  for (const name of REACHED) assert.equal(matches(matcher, name), true, `${name} reaches the hook`);
  for (const name of NOT_REACHED) assert.equal(matches(matcher, name), false, `${name} does not reach the hook`);
  assert.equal(hook.timeout, 600, 'the gate and the answer wait up to 540 s inside it');
});

test('PreToolUse and isGatedTool are one pair: the gate sees what the hook is given, less the two answer tools', () => {
  const { matcher } = only('PreToolUse');
  for (const name of [...REACHED, ...NOT_REACHED]) {
    const reached = matches(matcher, name);
    if (isGatedTool(name)) assert.equal(reached, true, `the gate sees ${name}, so the hook must be given it`);
    else if (reached) assert.ok(ANSWER_TOOLS.includes(name), `${name} reaches the hook but not the gate: only the answer tools may`);
  }
  for (const name of ANSWER_TOOLS) assert.equal(isGatedTool(name), false, `${name} is never the gate's`);
});

test('PermissionRequest is given 600 s, as PreToolUse is: the answer waits inside it', () => {
  const { matcher, hook } = only('PermissionRequest');
  assert.equal(matcher, undefined, 'every permission check');
  assert.equal(hook.timeout, 600);
});

test('Notification: an exact list of the types both designs read, at a short timeout', () => {
  const { matcher, hook } = only('Notification');
  assert.match(matcher, /^[A-Za-z0-9_|]+$/, 'letters and `|` only: Claude Code reads it as exact names');
  assert.deepEqual(matcher.split('|').sort(), [
    'agent_completed', 'agent_needs_input', 'elicitation_complete', 'elicitation_dialog', 'elicitation_response', 'elicitation_url_dialog',
    'idle_prompt', 'permission_prompt', 'quota_auto_resume_disabled', 'quota_auto_resume_fired', 'quota_auto_resume_stale',
  ]);
  assert.equal(hook.timeout, 5);
});

test('Interrupt is registered for every interruption, observed only, at a short timeout', () => {
  const { matcher, hook } = only('Interrupt');
  assert.equal(matcher, undefined);
  assert.deepEqual([hook.type, hook.command, hook.args, hook.timeout], ['command', 'node', ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'Interrupt'], 5]);
});

/** The waiter's hook (D93): the one that runs `hook Wait`, wherever it is registered. */
const isWaiter = (h) => Array.isArray(h.args) && h.args[2] === 'Wait';

test('Stop runs two hooks: the Stop hook as it was, then the wake waiter in the background — registered with its handler (C1, D93)', () => {
  assert.ok(Array.isArray(manifest.Stop) && manifest.Stop.length === 1, 'Stop: one group');
  const [group] = manifest.Stop;
  assert.equal(group.matcher, undefined);
  assert.equal(group.hooks.length, 2, 'the Stop hook and the waiter');
  const [stop, waiter] = group.hooks;
  assert.deepEqual(stop, { type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'Stop'], timeout: 10 }, 'the Stop hook as it was');
  assert.equal(stop.asyncRewake, undefined, 'the Stop hook stays in the foreground: it continues a turn with a directive');
  // exec form, so a path with spaces needs no quoting (errors.md) and Windows runs node.exe itself.
  assert.deepEqual([waiter.type, waiter.command, waiter.args.slice(0, 3)], ['command', 'node', ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'Wait']]);
  assert.equal(waiter.asyncRewake, true, 'Claude Code leaves it in the background and wakes the session when it exits with 2');
  assert.equal(waiter.timeout, WAKE_HARD_SEC, 'the longest window (720 min) and room to end before it');
  // --hard tells the waiter when Claude Code would kill it, so it ends first: the same number as the timeout. The line
  // ends with the event it waits behind, as every hook's line ends with its event (scripts/check.js, manifests).
  assert.deepEqual(waiter.args.slice(3), ['--hard', String(waiter.timeout), '--after', 'Stop']);
});

test('no other event starts a waiter, and only the async groups below run in the background', () => {
  for (const [event, groups] of Object.entries(manifest)) {
    for (const group of groups) {
      for (const h of group.hooks) {
        if (event === 'Stop' && isWaiter(h)) continue;
        assert.ok(!isWaiter(h), `${event} starts no waiter`);
        assert.equal(h.asyncRewake, undefined, `${event}: no rewake`);
        if (h.async !== undefined) assert.equal(h.async, true, `${event}: async is true or absent`);
      }
    }
  }
});

// Which handlers run in the background (D_NEW_hooks; hooks.md "Run hooks in the background", document grade): an async hook
// decides nothing, its additionalContext and systemMessage reach Claude only on the next turn and are never shown, and
// Claude Code writes its terminalSequence for no background hook (hooks.md "terminalSequence"). So async only where the
// hook's answer is nothing: SessionStart other than a compaction or a resume, and SessionEnd where the process lives on.
/** The handlers that run in the background, as `<event> <matcher>`. */
const asyncGroups = () => Object.entries(manifest).flatMap(([event, groups]) => groups.filter((g) => g.hooks.some((h) => h.async === true)).map((g) => `${event} ${g.matcher ?? '*'}`));
/** The groups of an event a value (a source, a reason) reaches, as Claude Code picks them (hooks.md "Matcher patterns"). */
const reached = (event, value) => manifest[event].filter((g) => g.matcher === undefined || g.matcher === '' || g.matcher === '*' || matchesValue(g.matcher, value));
/** hooks.md: letters, digits, `_`, `-`, spaces, `,` and `|` only is a list of exact values; anything else an unanchored regular expression. */
const matchesValue = (matcher, value) => (/^[A-Za-z0-9_\-, |]*$/.test(matcher) ? matcher.split(/[|,]/).map((s) => s.trim()).includes(value) : new RegExp(matcher).test(value));
const isAsync = (g) => g.hooks.every((h) => h.async === true);

test('PostToolBatch is not registered: it spawned a hook after every tool batch, and its duties moved (D_NEW_hooks)', () => {
  assert.equal(manifest.PostToolBatch, undefined);
});

test('exactly two groups run in the background: SessionStart but compact and resume, SessionEnd at clear and resume', () => {
  assert.deepEqual(asyncGroups(), ['SessionStart ^(?!(?:compact|resume)$)', 'SessionEnd clear|resume']);
  for (const [event, groups] of Object.entries(manifest)) for (const g of groups) assert.ok(g.hooks.every((h) => h.async === true) || g.hooks.every((h) => h.async === undefined), `${event}: a group is all in the background or none of it`);
});

test('SessionStart: each source reaches one group — compact and resume the foreground one (they hand the north star), every other source the background one', () => {
  assert.equal(manifest.SessionStart.length, 2);
  for (const g of manifest.SessionStart) {
    assert.equal(g.hooks.length, 1);
    assert.deepEqual([g.hooks[0].type, g.hooks[0].command, g.hooks[0].args, g.hooks[0].timeout], ['command', 'node', ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'SessionStart'], 10]);
  }
  for (const source of ['compact', 'resume']) {
    const groups = reached('SessionStart', source);
    assert.equal(groups.length, 1, source);
    assert.equal(isAsync(groups[0]), false, `${source}: in the foreground, so its context reaches the first prompt`);
  }
  // Every source hooks.md lists, a source Claude Code may add later, and none at all.
  for (const source of ['startup', 'clear', 'fork', 'something_new', 'compactx', 'xresume', '']) {
    const groups = reached('SessionStart', source);
    assert.equal(groups.length, 1, JSON.stringify(source));
    assert.equal(isAsync(groups[0]), true, `${JSON.stringify(source)}: in the background`);
  }
});

test('SessionEnd: clear and resume in the background (the process lives on), every other reason in the foreground (exit: the tab ring is cleared)', () => {
  assert.equal(manifest.SessionEnd.length, 2);
  for (const g of manifest.SessionEnd) {
    assert.equal(g.hooks.length, 1);
    assert.deepEqual([g.hooks[0].type, g.hooks[0].command, g.hooks[0].args, g.hooks[0].timeout], ['command', 'node', ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook', 'SessionEnd'], 2]);
  }
  for (const reason of ['clear', 'resume']) {
    const groups = reached('SessionEnd', reason);
    assert.equal(groups.length, 1, reason);
    assert.equal(isAsync(groups[0]), true, `${reason}: in the background`);
  }
  for (const reason of ['logout', 'prompt_input_exit', 'other', 'something_new', '']) {
    const groups = reached('SessionEnd', reason);
    assert.equal(groups.length, 1, JSON.stringify(reason));
    assert.equal(isAsync(groups[0]), false, `${JSON.stringify(reason)}: in the foreground`);
  }
});

test('no handler that answers with context, a decision or the tab ring runs in the background', () => {
  // The events whose answer the hook gives in full or in part: context or a decision (the gate, a stop, a directive, an
  // answer, the north star), or the tab ring (terminalSequence, never written for a background hook).
  for (const event of ['UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'Stop', 'PreCompact', 'Notification', 'Interrupt', 'StopFailure']) {
    for (const g of manifest[event] ?? []) for (const h of g.hooks) assert.equal(h.async, undefined, `${event} stays in the foreground`);
  }
  for (const source of ['compact', 'resume']) for (const g of reached('SessionStart', source)) assert.equal(isAsync(g), false, `SessionStart ${source}`);
});

test('every hook is the plugin\'s own exec-form command, named for its event, with a timeout', () => {
  for (const [event, groups] of Object.entries(manifest)) {
    for (const group of groups) {
      for (const h of group.hooks) {
        assert.deepEqual([h.type, h.command, h.args.slice(0, 2), h.args.at(-1)], ['command', 'node', ['${CLAUDE_PLUGIN_ROOT}/bin/centaur.js', 'hook'], event], event);
        if (event === 'Stop' && isWaiter(h)) continue;     // its timeout is the waiter's own (above)
        assert.ok(Number.isInteger(h.timeout) && h.timeout > 0 && h.timeout <= 600, `${event}: ${h.timeout}`);
      }
    }
  }
});
