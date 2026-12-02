// windows-4 — The approval gate must see the gated operations in the forms PowerShell and cmd users
// actually write (a block body, an assignment, a .exe/.cmd suffix, abbreviated switches, `cmd /c`),
// and must not ask for a harmless cleanup just because the line carries `-ErrorAction …` or `2>$null`.
//
//   node windows-4.mjs <path-to-a-checkout>
//
// The gate's rule book is asked directly: gateCheck(tool, { command }) of the checkout. A verdict
// (non-null) is what makes the PreToolUse hook raise an approval request; null lets the call through.
//
// Differences between the trees: gateCheck has the same signature in both. Rule ids are the same;
// the script only looks at "gated or not".
//
// Verdict:
//   OPEN     all four PowerShell block/assignment forms the audit counted as the defect still pass ungated
//   PARTIAL  some of the finding's inputs (or close variations of them) still go wrong — they are listed
//   FIXED    every input below is judged right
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
  const gated = (tool, command) => gateCheck(tool, { command }) !== null;
  const P = 'PowerShell';
  const B = 'Bash';

  // Controls: bare one-line spellings and plain harmless commands, right on every tree.
  const controls = [
    [P, 'Remove-Item -Recurse -Force .\\src', true],
    [P, 'Remove-Item .\\src -Recurse -Force', true],
    [P, 'git push --force origin main', true],
    [B, 'rm -rf src', true],
    [P, 'git push origin main', false],
    [P, 'Remove-Item src\\pay.js', false],
    [P, 'Remove-Item -Recurse -Force node_modules', false],
    [P, 'Write-Host "git push --force origin main"', false],
    [P, 'if (Test-Path src) { Get-ChildItem src }', false],
    [B, 'if [ -d src ]; then ls src; fi', false],
  ];
  const badControl = controls.filter(([tool, command, want]) => gated(tool, command) !== want);
  if (badControl.length) done('UNDECIDED', `controls failed — ${badControl.map(([tool, command, want]) => `[${tool}] ${command}: expected ${want ? 'gated' : 'pass'}`).join(' | ')}`);

  // The four forms the audit counted as the defect.
  const core = [
    [P, 'if (Test-Path C:\\Users\\me\\proj\\src) { Remove-Item -Recurse -Force C:\\Users\\me\\proj\\src }', true],
    [P, 'Get-ChildItem .. | ForEach-Object { Remove-Item -Recurse -Force $_.FullName }', true],
    [P, 'try { git push --force origin main } catch { Write-Host $_ }', true],
    [P, '$out = git push --force origin main 2>&1', true],
  ];
  // The finding's other inputs: spellings it lists as passing ungated, and harmless cleanup it lists as gated.
  const named = [
    [P, 'git.exe push --force origin main', true],
    [P, 'git.exe reset --hard HEAD~5', true],
    [P, 'Remove-Item -r -fo src', true],
    [P, 'Remove-Item src -Recurse:$true -Force', true],
    [P, 'cmd /c rd /s /q C:\\Users\\me\\proj', true],
    [P, 'cmd.exe /c del /s /q C:\\Users\\me\\proj\\src', true],
    [P, 'npm.cmd publish', true],
    [P, 'gh.exe pr merge', true],
    [P, 'kubectl.exe delete ns prod', true],
    [P, 'Remove-Item -Recurse -Force $env:TEMPLATES', true],
    [B, 'if [ -d src ]; then rm -rf src; fi', true],
    [B, 'for d in a b; do rm -rf "$d"; done', true],
    [B, '{ rm -rf src; }', true],
    [P, 'Remove-Item -Recurse -Force node_modules -ErrorAction SilentlyContinue', false],
    [P, 'Remove-Item -Recurse -Force .\\dist 2>$null', false],
    [B, 'rm -rf node_modules 2>/dev/null', false],
    [P, 'Remove-Item -Recurse -Force C:\\Users\\me\\AppData\\Local\\Temp\\x', false],
  ];
  // Close variations of those inputs.
  const close = [
    [P, 'if (Test-Path src) { Remove-Item src -Recurse -Force -ErrorAction SilentlyContinue }', true],
    [P, 'if (Test-Path src) { Remove-Item -Recurse -Force src } else { Write-Host none }', true],
    [P, 'foreach ($d in "a","b") { Remove-Item -Recurse -Force $d }', true],
    [P, 'Get-ChildItem src -Recurse | Remove-Item -Force', true],
    [P, 'Get-ChildItem . -Directory | % { Remove-Item -Recurse -Force $_.FullName }', true],
    [P, 'try { Remove-Item -Recurse -Force src } finally { Write-Host done }', true],
    [P, 'if ($LASTEXITCODE -eq 0) { git push --force origin main }', true],
    [P, '$out = git push --force origin main', true],
    [P, '$r = git reset --hard HEAD~5', true],
    [P, '$result = Remove-Item -Recurse -Force src', true],
    [P, '$null = kubectl delete ns prod', true],
    [P, '$out = (git push --force origin main 2>&1)', true],
    [P, 'Git.EXE push --force origin main', true],
    [P, '& "C:\\Program Files\\Git\\cmd\\git.exe" push --force origin main', true],
    [P, 'Remove-Item -Recurse:$true -Force src', true],
    [P, 'cmd /c "rd /s /q C:\\Users\\me\\proj"', true],
    [P, 'cmd /c rmdir /s /q src', true],
    [P, 'pnpm.cmd publish', true],
    [P, 'terraform.exe destroy', true],
    [B, 'git.exe push --force origin main', true],
    [B, 'cmd.exe /c "rd /s /q src"', true],
    [B, 'cmd //c "rd /s /q src"', true],                      // Git Bash turns a lone /c into C:\, so this is how cmd is called from it
    [B, 'while read d; do rm -rf "$d"; done < list.txt', true],
    [B, 'test -d src && { rm -rf src; }', true],
    [P, 'if (Test-Path node_modules) { Remove-Item -Recurse -Force node_modules }', false],
    [P, 'Remove-Item -Recurse -Force node_modules -ea 0', false],
    [P, 'Remove-Item -Recurse -Force node_modules, dist', false],
    [P, 'Remove-Item -Recurse -Force node_modules 2>&1 | Out-Null', false],
    [P, 'npm.cmd publish --dry-run', false],
    [P, 'git.exe status', false],
    [P, 'git commit -m "Remove-Item -Recurse -Force src"', false],
    [B, 'rm -rf node_modules dist 2>/dev/null || true', false],
    [B, 'if [ -d node_modules ]; then rm -rf node_modules; fi', false],
  ];

  const say = ([tool, command, want]) => `[${tool}] ${command} → ${want ? 'passes ungated' : 'gated though harmless'}`;
  const wrongIn = (rows) => rows.filter(([tool, command, want]) => gated(tool, command) !== want);
  const wrongCore = wrongIn(core);
  const wrongNamed = wrongIn(named);
  const wrongClose = wrongIn(close);
  const total = core.length + named.length + close.length;
  const wrong = [...wrongCore, ...wrongNamed, ...wrongClose];
  if (wrongCore.length === core.length) done('OPEN', `all ${core.length} block and assignment forms pass the gate; wrong on ${wrong.length} of ${total} inputs — ${wrong.map(say).join(' | ')}`);
  if (wrong.length) done('PARTIAL', `${total - wrong.length} of ${total} inputs are judged right; still wrong — ${wrong.map(say).join(' | ')}`);
  done('FIXED', `all ${total} inputs are judged right: block bodies, assignments, .exe/.cmd names, abbreviated switches and cmd /c are gated; cleanup of rebuildable and temp directories with -ErrorAction or a redirect passes`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
