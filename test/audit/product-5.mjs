#!/usr/bin/env node
// product-5 — with no tower running, do the hooks put text into a session, and does the product say that they do?
//
//   node product-5.mjs <path-to-a-checkout>
//
// Scenario (audit, against 0851be3): a user installs the plugin and never starts the tower. Every
// fifth prompt, and after every resume and compaction, the session is handed a
// "[Centaur Tower] Reminder of what this session is for…" block built from its first prompt — while
// the README ("관제탑이 꺼져 있으면 훅은 기록만 하고 세션에는 아무 영향도 주지 않는다"), `centaur doctor`
// ("hooks only observe until you start it") and the hook's own header say that cannot happen.
// The finding is that contradiction: what the session gets against what the user is told.
//
// What this script does on any checkout: writes one transcript with that checkout's fixture builder,
// points CENTAUR_HOME at an empty directory (no tower.json: no tower), and runs that checkout's real
// hook (`bin/centaur.js hook <Event>`) with the JSON Claude Code would send. Then it reads what that
// checkout tells its user: README.md, the output of `bin/centaur.js doctor`, and the header comment
// of src/hooks/hook.js.
//   right   the hooks print nothing for a session without a tower — or they do and none of the three
//           says that hooks only record / only observe / have no effect
//   wrong   the hooks print a reminder and a statement denies it (each statement is named)
//   control   prompts 1–4, SessionStart(startup), a force push through PreToolUse and Stop print
//             nothing on every tree; every call exits 0, writes its telemetry line and no error log
//             (so "printed nothing" is the hook's answer, not a hook that never ran). Else UNDECIDED.
//   listed    the 5th prompt · SessionStart(resume)
//   variation SessionStart(compact) · the prompt after a PreCompact · the 10th prompt
//
// What differs between the trees: nothing in how the hook is driven. In 5bf42bf doctor and the
// hook's header were reworded to say that the reminder is given; the script reads whatever is there.
// The three statements are recognised by what they claim, in Korean or English: a sentence about a
// tower that is off / not running in which hooks "only record", "only observe" or have "no effect".
//
// Last line: FIXED (0) · OPEN (1) · UNDECIDED (2) · PARTIAL (3). LEDGER_VERBOSE=1 prints every call to stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const EXIT = { FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 };
const root = path.resolve(process.argv[2] ?? '.');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-'));
const claudeDir = path.join(tmp, 'claude');
const homeDir = path.join(tmp, 'home');
const childEnv = { ...process.env, HOME: tmp, USERPROFILE: tmp, CENTAUR_HOME: homeDir, CLAUDE_CONFIG_DIR: claudeDir, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
const SID = '0000a005-0000-4000-8000-000000000001';
const FIRST = 'Refactor the payments module. Do not change the /charge response format.';
const verbose = (...a) => { if (process.env.LEDGER_VERBOSE) console.error(...a); };
let said = false;

function finish(word, text) {
  if (said) return;
  said = true;
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  console.log(`${word}: ${String(text).replace(/\s+/g, ' ').trim()}`);
  process.exit(EXIT[word]);
}
setTimeout(() => finish('UNDECIDED', 'the script did not finish within 85 seconds'), 85_000).unref();
process.on('uncaughtException', (e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
process.on('unhandledRejection', (e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));

function cli(args, stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'bin', 'centaur.js'), ...args], { env: childEnv, cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ?? '');
  });
}

async function main() {
  if (!fs.existsSync(path.join(root, 'bin', 'centaur.js'))) throw new Error(`no checkout at ${root}`);
  const { FakeSession, writeTree } = await import(pathToFileURL(path.join(root, 'src/demo/fabricate.js')).href);
  writeTree(claudeDir, [new FakeSession({ id: SID, cwd: '/work/pay', start: Date.now() - 3_600_000, name: 'pay' }).prompt(FIRST).tool('Bash', { command: 'npm test' }, { text: 'ok', ms: 800 }).end('Split the module in two.')]);
  const transcript = path.join(claudeDir, 'projects', '-work-pay', `${SID}.jsonl`);
  if (!fs.existsSync(transcript)) throw new Error('the fixture transcript was not written where expected');
  fs.mkdirSync(homeDir, { recursive: true });
  if (fs.existsSync(path.join(homeDir, 'tower.json'))) throw new Error('the state directory already names a tower');

  const calls = [];
  /** One hook call. @returns what the session would be handed: the injected text, or '' */
  async function hook(event, extra, label, kind) {
    const run = await cli(['hook', event], JSON.stringify({ session_id: SID, hook_event_name: event, transcript_path: transcript, cwd: '/work/pay', ...extra }));
    let given = '';
    if (run.out.trim()) {
      try { const o = JSON.parse(run.out); given = o.hookSpecificOutput?.additionalContext ?? o.reason ?? JSON.stringify(o); } catch { given = run.out.trim(); }
    }
    calls.push({ event, label, kind, code: run.code, given, err: run.err.trim() });
    verbose(`[${kind}] ${label}: exit ${run.code}, ${given ? `handed to the session: ${given.slice(0, 110).replace(/\s+/g, ' ')}…` : 'nothing printed'}`);
    return given;
  }
  for (let i = 1; i <= 4; i += 1) await hook('UserPromptSubmit', { prompt: `prompt ${i}` }, `prompt ${i}`, 'control');
  await hook('UserPromptSubmit', { prompt: 'prompt 5' }, 'the 5th prompt', 'listed');
  await hook('SessionStart', { source: 'resume' }, 'SessionStart(resume)', 'listed');
  await hook('SessionStart', { source: 'startup' }, 'SessionStart(startup)', 'control');
  await hook('SessionStart', { source: 'compact' }, 'SessionStart(compact)', 'variation');
  await hook('PreToolUse', { tool_name: 'Bash', tool_use_id: 'toolu_ledger5', tool_input: { command: 'git push --force origin main' } }, 'a force push through PreToolUse', 'control');
  await hook('Stop', { stop_hook_active: false }, 'Stop', 'control');
  await hook('UserPromptSubmit', { prompt: 'prompt 6' }, 'prompt 6', 'control');
  await hook('PreCompact', { trigger: 'auto' }, 'PreCompact', 'control');
  await hook('UserPromptSubmit', { prompt: 'prompt 7' }, 'the prompt after a PreCompact', 'variation');
  for (let i = 8; i <= 9; i += 1) await hook('UserPromptSubmit', { prompt: `prompt ${i}` }, `prompt ${i}`, 'control');
  await hook('UserPromptSubmit', { prompt: 'prompt 10' }, 'the 10th prompt', 'variation');

  // Controls: the hook really ran each time, and is quiet where every tree is quiet.
  const failed = calls.filter((c) => c.code !== 0 || c.err);
  if (failed.length) return finish('UNDECIDED', `control failed: the hook did not run cleanly for ${failed.map((c) => `${c.label} (exit ${c.code}${c.err ? `, ${c.err.slice(0, 80)}` : ''})`).join(', ')}`);
  const events = path.join(homeDir, 'events', `${SID}.jsonl`);
  const recorded = fs.existsSync(events) ? fs.readFileSync(events, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  if (recorded !== calls.length) return finish('UNDECIDED', `control failed: ${calls.length} hook calls left ${recorded} telemetry lines — the hook did not process what it was sent`);
  if (fs.existsSync(path.join(homeDir, 'hook-errors.log'))) return finish('UNDECIDED', `control failed: the hook logged errors: ${fs.readFileSync(path.join(homeDir, 'hook-errors.log'), 'utf8').slice(0, 200)}`);
  if (fs.existsSync(path.join(homeDir, 'tower.json'))) return finish('UNDECIDED', 'control failed: a tower record appeared in the state directory');
  const noisy = calls.filter((c) => c.kind === 'control' && c.given);
  if (noisy.length) return finish('UNDECIDED', `control failed: the hook printed where every tree is quiet (${noisy.map((c) => c.label).join(', ')})`);

  const handed = calls.filter((c) => c.kind !== 'control' && c.given);
  const listed = calls.filter((c) => c.kind === 'listed');
  if (!handed.length) return finish('FIXED', `with no tower running the hooks print nothing: ${calls.filter((c) => c.kind !== 'control').map((c) => c.label).join(', ')} all silent (${recorded} telemetry lines written).`);
  const own = handed.filter((c) => c.given.includes(FIRST));

  // ── what the user is told ──
  // A sentence about a tower that is off in which hooks only record / only observe / have no effect.
  const denies = (sentence) => {
    const ko = /꺼져|실행(?:되지| 중이 아니| 안)|없으면/.test(sentence) && /훅/.test(sentence) && /(기록만|관측만|관찰만|아무\s*영향|영향을?\s*주지\s*않)/.test(sentence);
    const en = /(no tower|not running|tower is (?:off|down|stopped)|until you start)/i.test(sentence) && /hooks?/i.test(sentence) && /(only (?:observe|record|watch)|(?:observe|record) only|no effect|do(?:es)? nothing to (?:the|a|your) session|never (?:touch|change))/i.test(sentence);
    return ko || en;
  };
  const sentencesOf = (text) => text.split(/(?<=[.!?。])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const statements = [];
  // The user's documents are one statement: README, and docs/GUIDE.md where the checkout has it (README's reference
  // sections moved there, D75). Either denying is the documents denying.
  const docs = ['README.md', 'docs/GUIDE.md'].filter((r) => fs.existsSync(path.join(root, r)));
  const said = docs.map((rel) => { const text = fs.readFileSync(path.join(root, rel), 'utf8'); const hit = sentencesOf(text).find(denies); return { rel, hit, line: hit ? text.split('\n').findIndex((l) => l.includes(hit)) + 1 : 0 }; });
  const first = said.find((x) => x.hit);
  statements.push({ where: first ? first.rel : docs.join(' + '), denies: !!first, text: first?.hit ?? '', line: first?.line ?? 0 });
  const doctor = await cli(['doctor', '--root', claudeDir, '--home', homeDir]);
  const towerLine = doctor.out.split('\n').find((l) => /\bTower\b/.test(l) && /not running|running on/.test(l)) ?? '';
  if (!towerLine) return finish('UNDECIDED', `control failed: \`centaur doctor\` printed no line about the tower (exit ${doctor.code}): ${(doctor.err || doctor.out).trim().slice(0, 160)}`);
  if (!/not running/.test(towerLine)) return finish('UNDECIDED', `control failed: doctor sees a tower: ${towerLine.trim()}`);
  statements.push({ where: '`centaur doctor`', denies: denies(towerLine), text: towerLine.replace(/^\s*(ok|warn|FAIL)\s+Tower\s+/, '').trim() });
  const header = fs.readFileSync(path.join(root, 'src/hooks/hook.js'), 'utf8').split('\n').slice(0, 40).filter((l) => l.startsWith('//')).map((l) => l.replace(/^\/\/\s?/, '')).join(' ');
  const inHeader = sentencesOf(header).filter(denies);
  statements.push({ where: 'the header of src/hooks/hook.js', denies: inHeader.length > 0, text: inHeader[0] ?? (sentencesOf(header).find((x) => /no tower/i.test(x)) ?? '') });
  for (const st of statements) verbose(`[${st.denies ? 'DENIES' : 'agrees'}] ${st.where}${st.line ? `:${st.line}` : ''}: ${st.text || '(no sentence about hooks without a tower)'}`);

  const what = `with no tower running the hook hands the session a reminder ${own.length === handed.length ? 'built from its own first prompt' : ''} on ${handed.map((c) => c.label).join(', ')} (${handed[0].given.slice(0, 70).replace(/\s+/g, ' ')}…)`;
  const denying = statements.filter((st) => st.denies);
  const tell = (list) => list.map((st) => `${st.where}${st.line ? `:${st.line}` : ''} says "${st.text}"`).join('; ');
  if (!listed.some((c) => c.given)) {
    // The finding's two moments are quiet; only a variation still speaks.
    return finish(denying.length ? 'PARTIAL' : 'FIXED', `the 5th prompt and a resume print nothing, but ${what}${denying.length ? ` while ${tell(denying)}` : ' and no statement denies it'}`);
  }
  if (denying.length === statements.length) return finish('OPEN', `${what}, and all three statements deny it: ${tell(denying)}.`);
  if (denying.length) return finish('PARTIAL', `${what}. Still denied by: ${tell(denying)}. No longer denied by: ${tell(statements.filter((st) => !st.denies))}.`);
  return finish('FIXED', `${what} — and the user is told so: ${tell(statements.filter((st) => st.text))}. No statement says hooks only record or only observe.`);
}

main().catch((e) => finish('UNDECIDED', `harness failure: ${e?.message ?? e}`));
