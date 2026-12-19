// Claude Code starts `centaur statusline` anew for every refresh of every open session, so what its run loads up front is
// paid each time (D_NEW_statusline). The --setup half (quoting, reading an entry with the shell parser, the snippet) lives
// in src/cli/statussetup.js, which only --setup, doctor and integrations load; the store reads the gate's rule ids from a
// leaf (src/core/ruleids.js), not from the rule table, which pulls in the shell parser.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A static import or re-export of a relative specifier, on a line of its own (CLAUDE.md rule 9 keeps them so). */
const STATIC = /^\s*(?:import|export)\s(?:[^;'"]*?\sfrom\s*)?['"](\.{1,2}\/[^'"]+)['"]/gm;

/** The modules `entry` loads before it runs, by repository path: itself and what it imports statically, transitively. */
function staticGraph(entry) {
  const seen = new Set();
  const todo = [entry];
  while (todo.length) {
    const rel = todo.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of src.matchAll(STATIC)) todo.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
  }
  return [...seen].sort();
}

/** What only --setup needs, never a status line's own run. */
const SETUP_ONLY = ['src/core/shell.js', 'src/core/gate.js', 'src/cli/args.js', 'src/cli/plugincache.js', 'src/cli/integrations.js', 'src/store/claudeSettings.js', 'src/cli/statussetup.js'];

test('a status line run loads up front none of what --setup needs: no shell parser, rule table, argument parser, plugin cache or settings reader', () => {
  const loads = staticGraph('src/cli/statusline.js');
  assert.ok(loads.includes('web/js/i18n.js') && loads.includes('src/store/state.js'), 'the walk follows the line\'s imports');
  assert.deepEqual(loads.filter((f) => SETUP_ONLY.includes(f)), []);
});

test('the store loads no rule table: state.js reads the rule ids from the leaf, which holds the same ids as the gate', async () => {
  assert.ok(!staticGraph('src/store/state.js').includes('src/core/gate.js'), 'state.js does not load gate.js');
  assert.deepEqual(staticGraph('src/core/ruleids.js'), ['src/core/ruleids.js'], 'the leaf imports nothing');
  const { RULE_IDS } = await import('../../src/core/ruleids.js');
  const { GATE_RULE_IDS } = await import('../../src/core/gate.js');
  assert.deepEqual([...RULE_IDS], GATE_RULE_IDS);
  assert.ok(Object.isFrozen(RULE_IDS));
});

test('statussetup.js holds the --setup half; statusline.js keeps the line, --then and its shell', async () => {
  const setup = await import('../../src/cli/statussetup.js');
  for (const name of ['setupSnippet', 'setupText', 'quoteFor', 'centaurOnPath', 'statuslineAt', 'shellFor', 'runSetup']) assert.equal(typeof setup[name], 'function', `statussetup.js exports ${name}`);
  const line = await import('../../src/cli/statusline.js');
  for (const name of ['statusRows', 'runStatusline', 'runThen', 'shellFor', 'gitBashFor', 'refuseStatusline']) assert.equal(typeof line[name], 'function', `statusline.js exports ${name}`);
  for (const name of ['setupSnippet', 'setupText', 'quoteFor', 'centaurOnPath', 'statuslineAt']) assert.ok(!(name in line), `statusline.js no longer exports ${name}`);
  assert.equal(setup.shellFor, line.shellFor, 'one shellFor');
});
