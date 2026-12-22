// Where Centaur's hooks can reach a turn mid-way (D85): the calls its PreToolUse hook runs for, as one predicate
// (src/core/hookpoints.js) that agrees with the plugin's own manifest — and what that density does to a stop's
// read-outs: a stop is "not reaching the session" only once calls that passed such a point went by without taking it,
// never because the session read and edited files, which no hook of ours sees.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, load } from '../helpers.js';
import { PRE_TOOL_USE_MATCHER, runsPreToolUse } from '../../src/core/hookpoints.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The PreToolUse matcher the plugin's manifest gives Claude Code, read from the file itself. */
function manifestMatcher() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
  const groups = manifest.hooks.PreToolUse;
  assert.equal(groups.length, 1, 'one PreToolUse group: the predicate mirrors its matcher');
  return groups[0].matcher;
}

/** Tool names a transcript may hold: the listed ones, the ones no hook of ours runs for, and near misses. */
const NAMES = [
  'Bash', 'PowerShell', 'Agent', 'Workflow', 'AskUserQuestion', 'ExitPlanMode', 'mcp__github__create_issue', 'mcp__x',
  'Read', 'Edit', 'MultiEdit', 'Write', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'NotebookEdit', 'TodoWrite', 'TaskCreate',
  'TaskUpdate', 'Task', 'Monitor', 'BashOutput', 'KillShell', 'Skill', 'EnterPlanMode',
  'bash', 'Bashful', 'xBash', 'PowerShellX', 'AgentX', 'mcp_', 'MCP__x', 'xmcp__y', '', ' Bash',
];

test('the PreToolUse hook point is one predicate, the manifest\'s own matcher: it agrees with hooks/hooks.json for every name', () => {
  assert.equal(PRE_TOOL_USE_MATCHER, manifestMatcher(), 'the matcher the predicate is built from is the one Claude Code is given');
  const asClaudeCode = new RegExp(manifestMatcher());
  for (const name of NAMES) assert.equal(runsPreToolUse(name), asClaudeCode.test(name), name);
  for (const name of ['Bash', 'PowerShell', 'Agent', 'Workflow', 'AskUserQuestion', 'ExitPlanMode', 'mcp__srv__tool']) assert.equal(runsPreToolUse(name), true, name);
  for (const name of ['Read', 'Edit', 'Write', 'Grep', 'Glob', 'MultiEdit', 'WebFetch']) assert.equal(runsPreToolUse(name), false, name);
  for (const v of [null, undefined, 3, {}, ['Bash']]) assert.equal(runsPreToolUse(v), false, String(v));
});

test('the session model counts the model messages that held a call our PreToolUse runs for — once per message, however many records or calls it came in', () => {
  const f = fake().prompt('결제 모듈을 고쳐줘')
    .tool('Read', { file_path: '/work/shop-api/a.js' }, { text: 'x' })
    .tool('Edit', { file_path: '/work/shop-api/a.js', old_string: 'a', new_string: 'b' }, { text: 'ok' })
    .tool('Bash', { command: 'npm test' }, { text: 'ok' })
    .tool('mcp__github__get_issue', { n: 1 }, { text: '{}' });
  // One message with narration, a Grep and two Bash calls (four records, one message id).
  f.say('두 가지를 함께 봅니다.');
  const shared = f.openMsg.id;
  f.block({ type: 'tool_use', id: 'toolu_shared_1', name: 'Grep', input: { pattern: 'x' } }, 'tool_use');
  f.block({ type: 'tool_use', id: 'toolu_shared_2', name: 'Bash', input: { command: 'git status' } }, 'tool_use');
  f.block({ type: 'tool_use', id: 'toolu_shared_3', name: 'Bash', input: { command: 'git diff' } }, 'tool_use');
  assert.ok(f.records.slice(-4).every((r) => r.message.id === shared), 'the four records are one message');
  f.openMsg = null;
  const s = load(f);
  assert.equal(s.counts.hookPoints, 3, 'the Bash message, the MCP message and the shared one — not the Read or the Edit');
  assert.ok(s.usage.messages >= 5, 'every call to the model is still counted as one');
});
