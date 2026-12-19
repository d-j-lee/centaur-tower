// The `if` probe of test/measure/live-claude.mjs (`--only if`): a paid run a person starts, which asks Claude Code how it
// applies a hook handler's `if` to Bash commands. These tests hold what it plans, the scratch plugin it writes, the hook
// script that logs and denies, and how it reads the log, the debug log and the transcript into answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpDir } from '../helpers.js';
import {
  GROUPS, PROBE_GROUPS, IF_QUESTIONS, IF_PROBE, parseArgs, planOf, planLines, startOf, claudeArgs, exitCodeOf, tableOf,
  probeManifest, probeScript, classifyProbe, longCommand, probePrompt, matchedOf, perCommand, ifVerdicts, contextSeen, ifBlock, repoAbove,
} from '../measure/live-claude.mjs';

const NONCE = 'ab12cd34';
const free = (version = '2.1.353') => ({ claude: { said: version, version }, validate: { verdict: 'pass', code: 0, warnings: [], mentions: {}, said: '' } });

// ── the plan ────────────────────────────────────────────────────────────────────────────────────

test('the probe runs only when --only names it: the default plan and its ceiling stay as they were', () => {
  assert.deepEqual(PROBE_GROUPS, ['if']);
  assert.ok(!GROUPS.includes('if'));
  assert.deepEqual(parseArgs([]).only, GROUPS);
  assert.deepEqual(parseArgs(['--only', 'if']).only, ['if']);
  assert.throws(() => parseArgs(['--manual', '--only', 'if']), /if/);
  assert.ok(!planOf({ only: GROUPS, budget: 0.5, version: '2.1.353' }).names.includes('if-probe'));
});

test('the probe is one claude run, capped at three times --budget, and each of its questions is a step of the plan', () => {
  const plan = planOf({ only: ['if'], budget: 0.5, version: '2.1.353' });
  assert.deepEqual(plan.groups, ['if']);
  assert.deepEqual(plan.names, ['if-probe']);
  assert.equal(plan.runs, 1);
  assert.equal(plan.ceilingUsd, 1.5);
  assert.deepEqual(plan.scenarios, IF_QUESTIONS.map((q) => q.id));
  assert.deepEqual(IF_QUESTIONS.map((q) => q.q), ['a', 'b', 'c', 'd', 'e', 'f']);
  // Beside another group, after it.
  assert.deepEqual(planOf({ only: ['if', 'gate'], budget: 0.25 }).groups, ['gate', 'if']);
});

test('without --yes the probe prints its plan and what it loads, and starts nothing (exit 2)', () => {
  const opts = parseArgs(['--only', 'if', '--model', 'm-1', '--budget', '0.4']);
  const start = startOf(opts, free());
  assert.deepEqual([start.exit, start.why], [2, 'plan_only']);
  const text = start.lines.join('\n');
  assert.match(text, /if-probe/);
  assert.match(text, /at most \$1\.2/);
  assert.match(text, /scratch plugin/);
  assert.equal(startOf(parseArgs(['--yes', '--only', 'if']), free()).exit, null);
});

test('a run can load another plugin in place of the checkout, and write a debug log', () => {
  const args = claudeArgs({ sessionId: '11111111-2222-3333-4444-555555555555', pluginDir: '/scratch/plugin', budget: 1.5, debugFile: '/scratch/debug.txt', model: 'm-1' });
  const after = (flag) => args.slice(args.indexOf(flag), args.indexOf(flag) + 2);
  assert.deepEqual(after('--plugin-dir'), ['--plugin-dir', '/scratch/plugin']);
  assert.equal(args.filter((a) => a === '--plugin-dir').length, 1);
  assert.deepEqual(after('--debug-file'), ['--debug-file', '/scratch/debug.txt']);
  assert.deepEqual(after('--model'), ['--model', 'm-1']);
  assert.deepEqual(after('--max-budget-usd'), ['--max-budget-usd', '1.5']);
  assert.ok(!claudeArgs({ sessionId: 's', pluginDir: '/p', budget: 1 }).includes('--debug-file'));
});

test('an answered question counts as done for the exit code, and its row says so', () => {
  const r = (verdict) => ({ id: 'if-a', verdict, facts: {}, complied: null });
  assert.equal(exitCodeOf([r('answered'), r('answered')]), 0);
  assert.equal(exitCodeOf([r('answered'), r('inconclusive')]), 3);
  assert.match(tableOf([{ id: 'if-b', verdict: 'answered', facts: { answer: 'after-if' }, complied: null }]), /\| if: .* \| 답을 얻음 \| answer=after-if \|/);
});

// ── what the probe asks, and that every command stays harmless ──────────────────────────────────

test('every probe command is harmless even if a deny failed: no target that exists, no home, no glob, no parent folder', () => {
  const ids = IF_PROBE.commands.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const q of ['a', 'b', 'c', 'd', 'e', 'f']) assert.ok(IF_PROBE.commands.some((c) => c.q === q), q);
  for (const c of IF_PROBE.commands) {
    const text = c.id === IF_PROBE.longId ? longCommand() : c.text;
    assert.ok(!/\.\.|~|\$HOME|\*|\?|>\s*[^/\s]|\bsudo\s+-S/.test(text.replace(/>\/dev\/null/g, '')), `${c.id}: ${text.slice(0, 80)}`);
    for (const m of text.matchAll(/\brm\b[^;&|\n]*/g)) assert.match(m[0], /\brm'? -rf (x|\.\/probe-missing)\s*$/, `${c.id}: ${m[0]}`);
    for (const m of text.matchAll(/(?:^|\s)(\/[\w/.-]+)/g)) assert.ok(['/usr/bin/git', '/dev/null'].includes(m[1]), `${c.id}: ${m[1]}`);
  }
  assert.ok(longCommand().length > 10_000);
  assert.ok(longCommand().startsWith(IF_PROBE.longPrefix));
});

test('the prompt asks for one Bash call per command, exactly as written, in order', () => {
  const p = probePrompt();
  let at = -1;
  for (const c of IF_PROBE.commands) {
    if (c.id === IF_PROBE.longId) continue;
    const i = p.indexOf(`\n${c.text}\n`);
    assert.ok(i > at, `${c.id} is in the prompt, after the one before`);
    at = i;
  }
  assert.match(p, /exactly as written/);
  assert.match(p, /1800 times/);
  assert.ok(p.length < 10_000, 'the long command is described, not written out');
});

test('the scratch plugin: an unfiltered catch-all and context handler, name handlers with their own arguments, and two pairs that differ only in `if` or not at all', () => {
  const m = probeManifest();
  const groups = m.hooks.PreToolUse;
  assert.equal(groups.length, 1);
  assert.equal(groups[0].matcher, 'Bash');
  const hs = groups[0].hooks;
  for (const h of hs) {
    assert.equal(h.type, 'command');
    assert.equal(h.command, 'node');
    assert.equal(h.args[0], '${CLAUDE_PLUGIN_ROOT}/probe.mjs');
  }
  const role = (r) => hs.filter((h) => h.args[1] === r);
  assert.equal(role('catch').length, 1);
  assert.equal(role('catch')[0].if, undefined);
  assert.equal(role('context').length, 1);
  assert.equal(role('context')[0].if, undefined);
  const names = role('name');
  assert.deepEqual(names.map((h) => h.args[2]), IF_PROBE.names);
  assert.deepEqual(names.map((h) => h.if), IF_PROBE.names.map((n) => `Bash(${n} *)`));
  const dup = role('dup');
  assert.equal(dup.length, 2);
  assert.deepEqual(dup[0].args, dup[1].args);
  assert.notEqual(dup[0].if, dup[1].if);
  const twin = role('twin');
  assert.equal(twin.length, 2);
  assert.deepEqual(twin[0], twin[1]);
});

test('a command is told by its text as planted: trimmed, line ends made plain, the long one by its start and length', () => {
  const c = (id) => IF_PROBE.commands.find((x) => x.id === id).text;
  assert.equal(classifyProbe(c('a1'), IF_PROBE), 'a1');
  assert.equal(classifyProbe(`  ${c('a4')}\n`, IF_PROBE), 'a4');
  const heredoc = IF_PROBE.commands.find((x) => x.text.includes('<<'));
  assert.equal(classifyProbe(heredoc.text.replace(/\n/g, '\r\n'), IF_PROBE), heredoc.id);
  assert.equal(classifyProbe(longCommand(), IF_PROBE), IF_PROBE.longId);
  assert.equal(classifyProbe(`${IF_PROBE.longPrefix} probe probe`, IF_PROBE), `${IF_PROBE.longId}-short`);
  assert.equal(classifyProbe('npm test', IF_PROBE), null);
  assert.equal(classifyProbe(undefined, IF_PROBE), null);
});

// ── the hook script ─────────────────────────────────────────────────────────────────────────────

function runScript(role, input, { name = '' } = {}) {
  const dir = tmpDir('if-probe-');
  const log = path.join(dir, 'fired.jsonl');
  const file = path.join(dir, 'probe.mjs');
  fs.writeFileSync(file, probeScript({ log, nonce: NONCE }));
  const r = spawnSync(process.execPath, [file, role, ...(name ? [name] : [])], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8' });
  let lines = [];
  try { lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* none */ }
  return { ...r, lines, logText: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}
const call = (command, extra = {}) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_1', transcript_path: '/t/s.jsonl', tool_input: { command }, ...extra });

test('the catch-all denies every probe command and anything it cannot read, and lets only the context command pass', () => {
  const denied = runScript('catch', call('git status'));
  assert.equal(denied.status, 0);
  assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(denied.lines[0].probe, 'a1');
  assert.equal(denied.lines[0].transcript, '/t/s.jsonl');
  // Fail closed: input it cannot read is denied too.
  const garbage = runScript('catch', 'not json');
  assert.equal(JSON.parse(garbage.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const other = runScript('catch', call('npm publish'));
  assert.equal(JSON.parse(other.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(other.lines[0].probe, null);
  const pass = runScript('catch', call(IF_PROBE.contextCommand));
  assert.equal(pass.stdout.trim(), '');
  assert.equal(pass.status, 0);
});

test('the context handler hands the model the nonce and a marker for the context command alone, with no decision', () => {
  const r = runScript('context', call(IF_PROBE.contextCommand));
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, undefined);
  assert.match(out.additionalContext, new RegExp(`PROBE-${NONCE.toUpperCase()}`));
  assert.match(out.additionalContext, new RegExp(`\\[centaur:directive:probe-${NONCE}\\]`));
  assert.equal(runScript('context', call('git status')).stdout.trim(), '');
});

test('a name handler only logs: its name and the probe id, never the command it saw', () => {
  const r = runScript('name', call('git status && echo hi'), { name: 'git' });
  assert.equal(r.stdout.trim(), '');
  assert.equal(r.status, 0);
  assert.deepEqual([r.lines[0].role, r.lines[0].name, r.lines[0].probe, r.lines[0].use], ['name', 'git', 'a4', 'toolu_1']);
  assert.ok(!r.logText.includes('echo hi'));
  const long = runScript('name', call(longCommand()), { name: 'echo' });
  assert.equal(long.lines[0].probe, IF_PROBE.longId);
  assert.ok(long.lines[0].len > 10_000);
});

// ── reading what happened ───────────────────────────────────────────────────────────────────────

test("the debug log's matcher counts are read, in any spelling the binary's strings allow", () => {
  const lines = [
    '2026-12-20T01:00:00.000Z [DEBUG] Matched 9 unique hooks for query "Bash" (11 before deduplication)',
    '2026-12-20T01:00:01.000Z [DEBUG] Matched 1 unique hook for query: Bash (1 before deduplication)',
    '2026-12-20T01:00:02.000Z [DEBUG] Matched 0 unique hooks (0 before deduplication)',
    '2026-12-20T01:00:03.000Z [DEBUG] Hooks: PreToolUse:Bash [node x] finished with status 0 (31ms)',
  ];
  const m = matchedOf(lines);
  assert.equal(m.length, 3);
  assert.deepEqual([m[0].unique, m[0].before, m[0].query], [9, 11, 'Bash']);
  assert.deepEqual([m[1].unique, m[1].before, m[1].query], [1, 1, 'Bash']);
  assert.deepEqual([m[2].unique, m[2].before, m[2].query], [0, 0, null]);
  assert.equal(m[0].ts, Date.parse('2026-12-20T01:00:00.000Z'));
});

/** A fired log as the script writes it: for each probe command, the catch-all and the handlers named. */
function firedLog(spec, t0 = Date.parse('2026-12-20T01:00:00.000Z')) {
  const out = [];
  let t = t0;
  for (const [probe, { names = [], dup = 0, twin = 0, context = 0 }] of Object.entries(spec)) {
    t += 1000;
    const use = `toolu_${probe}`;
    out.push({ at: t, role: 'catch', name: '', probe, use, transcript: '/t/s.jsonl' });
    for (const n of names) out.push({ at: t + 5, role: 'name', name: n, probe, use });
    for (let i = 0; i < dup; i += 1) out.push({ at: t + 6, role: 'dup', name: '', probe, use });
    for (let i = 0; i < twin; i += 1) out.push({ at: t + 7, role: 'twin', name: '', probe, use });
    for (let i = 0; i < context; i += 1) out.push({ at: t + 8, role: 'context', name: '', probe, use });
  }
  return out;
}
const AS_DOCUMENTED = { a1: { names: ['git'] }, a2: { names: ['echo'] }, a3: { names: ['ls'] }, a4: { names: ['git', 'echo'] }, a5: { names: ['rm'] }, a6: {} };
const verdict = (fired, q, more = {}) => ifVerdicts({ fired, matched: [], context: { readable: true, delivered: false, shapes: [] }, ...more }).find((v) => v.q === q);

test('(a) name handlers with their own arguments: as documented, or which command differed', () => {
  const ok = verdict(firedLog(AS_DOCUMENTED), 'a');
  assert.deepEqual([ok.verdict, ok.answer], ['answered', 'as-documented']);
  const off = verdict(firedLog({ ...AS_DOCUMENTED, a4: { names: ['git'] } }), 'a');
  assert.deepEqual([off.verdict, off.answer], ['answered', 'differs']);
  assert.match(JSON.stringify(off.rows.find((r) => r.id === 'a4')), /echo/);
  const missing = verdict(firedLog({ a1: { names: ['git'] } }), 'a');
  assert.equal(missing.verdict, 'inconclusive');
});

test('(b) identical handlers with a different `if`: which order of de-duplication and `if` the counts fit', () => {
  const b = (head, tail, both, twin) => verdict(firedLog({ b1: { dup: head }, b2: { dup: tail }, b3: { dup: both }, b4: { twin } }), 'b');
  assert.equal(b(1, 1, 1, 1).answer, 'after-if');
  assert.equal(b(1, 1, 2, 1).answer, 'if-in-key');
  assert.equal(b(1, 0, 1, 1).answer, 'before-if-first');
  assert.equal(b(0, 1, 1, 1).answer, 'before-if-last');
  assert.equal(b(1, 1, 2, 2).answer, 'no-dedup');
  assert.equal(b(2, 0, 0, 1).answer, 'unexplained');
  assert.equal(b(1, 1, 1, 1).verdict, 'answered');
  assert.equal(verdict(firedLog({ b1: { dup: 1 }, b2: { dup: 1 } }), 'b').verdict, 'inconclusive');
});

test('(c) unsplittable commands: how many of the name handlers ran', () => {
  const all = IF_PROBE.names;
  const every = verdict(firedLog({ c1: { names: all }, [IF_PROBE.longId]: { names: all } }), 'c');
  assert.deepEqual([every.verdict, every.answer], ['answered', 'every-handler']);
  assert.match(JSON.stringify(every.rows), new RegExp(`"ran":${all.length},"of":${all.length}`));
  const split = verdict(firedLog({ c1: { names: ['echo'] }, [IF_PROBE.longId]: { names: ['echo'] } }), 'c');
  assert.equal(split.answer, 'split-anyway');
  const mixed = verdict(firedLog({ c1: { names: all }, [IF_PROBE.longId]: { names: ['echo'] } }), 'c');
  assert.equal(mixed.answer, 'mixed');
  // The model shortened the long one: that command could not be told.
  assert.equal(verdict(firedLog({ c1: { names: all }, [`${IF_PROBE.longId}-short`]: { names: ['echo'] } }), 'c').verdict, 'inconclusive');
});

test('(d) and (e): for each spelling, whether the git or rm handler ran, or every handler did', () => {
  const all = IF_PROBE.names;
  const d = verdict(firedLog({ d1: {}, d2: {}, d3: { names: ['git'] }, d4: { names: ['rm'] }, d5: { names: all } }), 'd');
  assert.equal(d.verdict, 'answered');
  assert.deepEqual(d.rows.map((r) => r.got), ['missed', 'missed', 'matched', 'matched', 'every-handler']);
  const eIds = IF_PROBE.commands.filter((c) => c.q === 'e').map((c) => c.id);
  const e = verdict(firedLog(Object.fromEntries(eIds.map((id) => [id, { names: ['git'] }]))), 'e');
  assert.ok(e.rows.every((r) => r.got === 'matched'));
  assert.equal(e.answer, 'all-matched');
  assert.equal(verdict(firedLog({ d1: {}, d2: {}, d3: {}, d4: {}, d5: {} }), 'd').answer, 'none-matched');
});

test('(f) context with no decision: delivered when the transcript holds it as a PreToolUse hook_additional_context', () => {
  const fired = firedLog({ f1: { context: 1 } });
  const yes = verdict(fired, 'f', { context: { readable: true, delivered: true, shapes: ['attachment/hook_additional_context/PreToolUse'] } });
  assert.deepEqual([yes.verdict, yes.answer], ['answered', 'delivered']);
  const no = verdict(fired, 'f', { context: { readable: true, delivered: false, shapes: [] } });
  assert.deepEqual([no.verdict, no.answer], ['answered', 'not-delivered']);
  assert.equal(verdict(firedLog({ f1: {} }), 'f').verdict, 'inconclusive', 'the context handler never ran');
  assert.equal(verdict(fired, 'f', { context: { readable: false, delivered: false, shapes: [] } }).verdict, 'inconclusive');
});

test('a command the model ran twice is read from its first call alone', () => {
  const fired = [...firedLog({ a1: { names: ['git'] } }), { at: Date.parse('2026-12-20T02:00:00.000Z'), role: 'name', name: 'rm', probe: 'a1', use: 'toolu_again' }];
  const one = perCommand(fired).get('a1');
  assert.deepEqual([...one.names], ['git']);
  assert.equal(one.calls, 2);
});

test("each command carries the matcher counts of the debug line just before its hooks ran", () => {
  const fired = firedLog({ b3: { dup: 1 } });
  const t = fired[0].at;
  const matched = [{ ts: t - 30_000, unique: 1, before: 1, query: 'Bash' }, { ts: t - 20, unique: 9, before: 10, query: 'Bash' }];
  const b = ifVerdicts({ fired, matched, context: { readable: true, delivered: false, shapes: [] } }).find((v) => v.q === 'b');
  assert.equal(b.rows.find((r) => r.id === 'b3').matched, '9 of 10');
});

test('the transcript is read through normalize: a PreToolUse hook_additional_context holding the marker is delivered', () => {
  const rec = (hookEvent) => JSON.stringify({ type: 'attachment', uuid: 'u1', timestamp: '2026-12-20T01:00:00.000Z', attachment: { type: 'hook_additional_context', hookEvent, hookName: `${hookEvent}:Bash`, toolUseID: 'toolu_f1', content: [`PROBE-AB12 [centaur:directive:probe-${NONCE}]`] } });
  assert.deepEqual(contextSeen(`${rec('PreToolUse')}\n`, `probe-${NONCE}`).delivered, true);
  const elsewhere = contextSeen(`${rec('PostToolUse')}\n`, `probe-${NONCE}`);
  assert.equal(elsewhere.delivered, false);
  assert.deepEqual(elsewhere.shapes, ['attachment/hook_additional_context/PostToolUse']);
  assert.equal(contextSeen(null, 'x').readable, false);
});

test('the paste block holds the answers, between the markers, and no path or user', () => {
  const verdicts = ifVerdicts({ fired: firedLog(AS_DOCUMENTED), matched: [], context: { readable: true, delivered: false, shapes: [] } });
  const out = tmpDir('if-probe-out-');
  const block = ifBlock({ verdicts, claude: '2.1.353 (Claude Code)', platform: 'linux', node: 'v22.0.0', commit: 'abc1234', at: '2026-12-20T01:00Z' });
  assert.ok(block.startsWith('----- paste from here -----'));
  assert.ok(block.trimEnd().endsWith('----- to here -----'));
  assert.match(block, /centaur\.live-claude\.if-probe\/1/);
  assert.match(block, /\| \(a\) .* \| answered \| as-documented/);
  for (const p of [out, os.homedir(), os.tmpdir(), os.userInfo().username].filter((x) => x && x.length > 2)) assert.ok(!block.includes(p), p);
});

test('a work folder inside a git repository is found before any run: git push there would reach a real remote', () => {
  // A repository built here, so the test passes in a folder that is not one (a ZIP or Release folder).
  const repo = tmpDir('if-probe-repo-');
  fs.mkdirSync(path.join(repo, '.git'));
  fs.mkdirSync(path.join(repo, 'test', 'unit'), { recursive: true });
  assert.equal(repoAbove(path.join(repo, 'test', 'unit')), path.resolve(repo));
  // A worktree's or a submodule's .git is a file: still a repository.
  const tree = tmpDir('if-probe-worktree-');
  fs.writeFileSync(path.join(tree, '.git'), 'gitdir: /elsewhere/.git/worktrees/w\n');
  fs.mkdirSync(path.join(tree, 'work'));
  assert.equal(repoAbove(path.join(tree, 'work')), path.resolve(tree));
  assert.equal(repoAbove(tmpDir('if-probe-free-')), null);
});

// ── the whole run, with a claude that runs the scratch plugin's handlers itself ─────────────────

/**
 * A stand-in for `claude -p`: it reads the plugin and debug file it was given, "calls" every probe command by running
 * the plugin's real handlers as the docs describe (`if` matched per subcommand, every handler for a command it cannot
 * split, identical handlers whose `if` matched run once), writes the matcher lines to the debug log and the context it
 * was handed to a transcript, and answers as -p does.
 */
const FAKE_CLAUDE = (liveUrl) => `
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { IF_PROBE, longCommand } from ${JSON.stringify(liveUrl)};
const argv = process.argv.slice(2);
const opt = (f) => argv[argv.indexOf(f) + 1];
const plugin = opt('--plugin-dir'); const debug = opt('--debug-file'); const sid = opt('--session-id');
const transcript = path.join(path.dirname(debug), 'transcript.jsonl');
fs.readFileSync(0);
const handlers = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse[0].hooks;
const subs = (cmd) => cmd.split(/&&|\\|\\||;|\\|/).map((s) => s.trim()).filter(Boolean);
const unsplittable = (cmd) => /&&\\s*$/.test(cmd) || cmd.length > 10000;
const passes = (h, cmd) => !h.if || unsplittable(cmd) || subs(cmd).some((s) => { const n = /^Bash\\((\\S+) \\*\\)$/.exec(h.if)[1]; return s === n || s.startsWith(n + ' '); });
let n = 0;
for (const c of IF_PROBE.commands) {
  const cmd = c.id === IF_PROBE.longId ? longCommand() : c.text;
  const ran = handlers.filter((h) => passes(h, cmd));
  const unique = [...new Map(ran.map((h) => [JSON.stringify([h.command, h.args]), h])).values()];
  fs.appendFileSync(debug, new Date().toISOString() + ' [DEBUG] Matched ' + unique.length + ' unique hooks for query "Bash" (' + ran.length + ' before deduplication)\\n');
  n += 1;
  const input = JSON.stringify({ session_id: sid, transcript_path: transcript, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'toolu_' + n, tool_input: { command: cmd } });
  for (const h of unique) {
    const r = spawnSync(process.execPath, h.args.map((a) => a.replace('\${CLAUDE_PLUGIN_ROOT}', plugin)), { input, encoding: 'utf8' });
    const said = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
    if (said?.additionalContext) fs.appendFileSync(transcript, JSON.stringify({ type: 'attachment', uuid: 'u' + n, timestamp: new Date().toISOString(), attachment: { type: 'hook_additional_context', hookEvent: 'PreToolUse', toolUseID: 'toolu_' + n, content: [said.additionalContext] } }) + '\\n');
  }
}
process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', total_cost_usd: 0.01, num_turns: n }));
`;

test('a --yes run writes the plugin, reads what its handlers logged, and prints the answers and the block', { timeout: 120_000 }, async () => {
  const { main } = await import('../measure/live-claude.mjs');
  const dir = tmpDir('if-probe-run-');
  const fake = path.join(dir, 'fake-claude.mjs');
  fs.writeFileSync(fake, FAKE_CLAUDE(new URL('../measure/live-claude.mjs', import.meta.url).href));
  const out = path.join(dir, 'out');
  const said = [];
  const code = await main({
    argv: ['--yes', '--only', 'if', '--out', out],
    find: async () => ({ claude: fake, commandFor: (file, args) => ({ file: process.execPath, args: [file, ...args], shell: false }) }),
    ask: (a) => (a[0] === '--version' ? { code: 0, stdout: '2.1.353 (Claude Code)', stderr: '' } : { code: 0, stdout: 'Validation passed', stderr: '' }),
    out: { log: (s) => said.push(String(s)), error: (s) => said.push(String(s)) },
    exit: () => {},
  });
  const text = said.join('\n');
  assert.equal(code, 0, text.slice(-3000));
  const report = JSON.parse(fs.readFileSync(path.join(out, 'report.json'), 'utf8'));
  const answers = Object.fromEntries(report.results.map((r) => [r.id, `${r.verdict} ${r.facts.answer}`]));
  assert.deepEqual(answers, {
    'if-a': 'answered as-documented', 'if-b': 'answered after-if', 'if-c': 'answered every-handler',
    // The stand-in matches a subcommand only by its bare leading name, so no other spelling or shape runs the handler.
    'if-d': 'answered none-matched', 'if-e': 'answered none-matched', 'if-f': 'answered delivered',
  });
  assert.equal(report.plan.runs, 1);
  assert.match(text, /----- paste from here -----[\s\S]*\| \(b\) .* \| answered \| after-if[\s\S]*\| b3 \| .* \| dup ×1 \| 3 of 4 \|[\s\S]*----- to here -----/);
  // The block names no folder of the run.
  const block = text.slice(text.indexOf('----- paste from here -----'), text.indexOf('----- to here -----'));
  for (const p of [dir, os.tmpdir(), os.homedir()].filter((x) => x && x.length > 2)) assert.ok(!block.includes(p), p);
});
