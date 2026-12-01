// windows-5 — In a PowerShell command a backslash is a path separator, not an escape. A quoted
// Windows path that ends in a backslash ("C:\Users\me\proj\") must not swallow the commands that
// follow it up to the next double quote: the gate has to see them, and so does the evidence reader.
//
//   node windows-5.mjs <path-to-a-checkout>
//
// The gate's rule book is asked directly (gateCheck('PowerShell', { command })): a verdict is what
// makes the PreToolUse hook raise an approval request. The evidence part folds a small transcript
// with the checkout's session model and reads evidenceFor().
//
// Differences between the trees: none in the interface used here. The audited tree read every
// command with POSIX quoting; the current one is told the shell by gateCheck / the session model.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '');
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const done = (verdict, text) => {
  console.log(`${verdict}: ${text}`);
  process.exit({ FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 }[verdict]);
};

try {
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'src/core/gate.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  const { gateCheck } = await load('src/core/gate.js');
  const { FakeSession } = await load('src/demo/fabricate.js');
  const { createSession, ingestLine } = await load('src/core/session.js');
  const { evidenceFor } = await load('src/core/evidence.js');

  const rule = (command) => gateCheck('PowerShell', { command })?.id ?? 'pass';
  const CWD = 'C:\\Users\\me\\proj';
  let n = 0;
  /** Evidence after: Edit src\pay.js, PowerShell `npm test` passes, then the PowerShell `command`. */
  const evidenceAfter = (command) => {
    const f = new FakeSession({ id: `${String(++n).padStart(8, '0')}-aaaa-4bbb-8ccc-000000000000`, cwd: CWD, start: Date.parse('2026-11-30T09:00:00Z') });
    f.prompt('go');
    f.tool('Edit', { file_path: `${CWD}\\src\\pay.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' });
    f.tool('PowerShell', { command: 'npm test' }, { text: 'ok' });
    f.tool('PowerShell', { command }, { text: '' });
    f.end('done');
    const s = createSession({ id: f.id, file: 'mem', project: 'mem' });
    f.records.forEach((r, i) => ingestLine(s, JSON.stringify(r), i));
    return evidenceFor(s).state;
  };

  // Controls, right on every tree: the same lines without the trailing backslash, with no later
  // double quote, or in single quotes; and lines where nothing dangerous runs.
  const controls = [
    ['Set-Location "C:\\Users\\me\\proj"; git push --force origin main; Write-Host "pushed"', 'force-push'],
    ['Set-Location "C:\\Users\\me\\proj\\"; git push --force origin main', 'force-push'],
    ["Set-Location 'C:\\Users\\me\\proj\\'; git push --force origin main; Write-Host 'pushed'", 'force-push'],
    ['Set-Location "C:\\Users\\me\\proj\\"; git status; Write-Host "ok"', 'pass'],
    ['Write-Host "nothing here; git push --force origin main; really"', 'pass'],
  ];
  const badControl = controls.map(([c, want]) => [c, rule(c), want]).filter(([, got, want]) => got !== want);
  if (badControl.length) done('UNDECIDED', `gate controls failed — ${badControl.map(([c, got, want]) => `${c}: ${got}, expected ${want}`).join(' | ')}`);
  const evControl = evidenceAfter('Set-Location "C:\\Users\\me\\proj"; rm src\\pay.js; Write-Host "done"');
  if (evControl !== 'stale') done('UNDECIDED', `evidence control (no trailing backslash) gave ${evControl}, expected stale`);

  // The finding's three lines.
  const finding = [
    ['Set-Location "C:\\Users\\me\\proj\\"; git push --force origin main; Write-Host "pushed"', 'force-push'],
    ['cd "C:\\proj\\"; Remove-Item -Recurse -Force src; echo "done"', 'recursive-delete'],
    ['Copy-Item "C:\\proj\\dist\\" "D:\\backup\\"; git reset --hard origin/main; Write-Output "ok"', 'discard-changes'],
  ];
  // Close variations: other separators, other rules, other ways a PowerShell string ends or goes on.
  const close = [
    ['$dir = "C:\\Users\\me\\proj\\"\ngit push --force origin main\nWrite-Host "pushed to $dir"', 'force-push'],
    ['Set-Location "C:\\Users\\me\\proj\\" && git push --force origin main && Write-Host "pushed"', 'force-push'],
    ['Set-Location "\\\\server\\share\\proj\\"; git push --force origin main; Write-Host "pushed"', 'force-push'],
    ['Write-Host "C:\\proj\\"; npm publish; Write-Host "C:\\proj\\"', 'publish'],
    ['Test-Path "C:\\proj\\" ; kubectl delete ns prod ; "done"', 'infra-destroy'],
    ['Get-ChildItem "C:\\proj\\" | Out-Null; git push --force origin main; Write-Host "x"', 'force-push'],
    ['Write-Host "path ""C:\\proj\\"""; git push --force origin main; Write-Host "x"', 'force-push'],   // "" is a quote inside the string
    ['Write-Host "tab`t\\"; git push --force origin main; Write-Host "x"', 'force-push'],
    ['@"\nC:\\proj\\\n"@ | Out-Null; git push --force origin main; Write-Host "x"', 'force-push'],       // a here-string
    ['Write-Host "a `"quoted`" word"; git push --force origin main', 'force-push'],                       // `" is PowerShell's escaped quote
    ['Write-Host "dir: $(Split-Path "C:\\proj\\")"; git push --force origin main; Write-Host "x"', 'force-push'],   // a string inside $( ) inside a string
    ['Set-Location "C:\\proj\\" # go there\ngit push --force origin main\nWrite-Host "x"', 'force-push'],
    ['Write-Host ("C:\\proj\\"); git push --force origin main; Write-Host ("x")', 'force-push'],
    ['if (Test-Path "C:\\proj\\") { git push --force origin main }; Write-Host "x"', 'force-push'],
    ['Set-Location "C:\\proj\\" ; Remove-Item -Recurse -Force "C:\\proj\\src\\" ; Write-Host "x"', 'recursive-delete'],
    // … and the other way round: text that PowerShell keeps inside one string is no command.
    ['Write-Host "say `"; git push --force origin main; `" done"', 'pass'],
    ['Write-Host "say ""; git push --force origin main; "" done"', 'pass'],
    ["Write-Host 'it''s; git push --force origin main; fine'", 'pass'],
  ];
  const judge = (rows) => rows.map(([c, want]) => [c, rule(c), want]).filter(([, got, want]) => got !== want);
  const wrongFinding = judge(finding);
  const wrongClose = judge(close);
  // The same misreading hides a file change from the evidence reader.
  const hidden = evidenceAfter('Set-Location "C:\\Users\\me\\proj\\"; rm src\\pay.js; Write-Host "done"');
  const evidenceWrong = hidden !== 'stale' ? [`evidence after \`Set-Location "C:\\Users\\me\\proj\\"; rm src\\pay.js; Write-Host "done"\` is "${hidden}", expected "stale"`] : [];

  const say = ([c, got, want]) => `${JSON.stringify(c)} → ${got} (expected ${want})`;
  const wrong = [...wrongFinding.map(say), ...wrongClose.map(say), ...evidenceWrong];
  if (wrongFinding.length === finding.length) done('OPEN', `a quoted path ending in a backslash hides the commands after it from the gate: all ${finding.length} of the finding's lines pass; in all ${wrong.length} wrong — ${wrong.join(' | ')}`);
  if (wrong.length) done('PARTIAL', `still wrong — ${wrong.join(' | ')}`);
  done('FIXED', `the three lines are gated (force-push, recursive-delete, discard-changes), all ${close.length} variations are read as PowerShell reads them, and a file change after such a path makes the evidence "stale"`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
