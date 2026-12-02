// windows-3 — A project file changed through the PowerShell tool (Set-Content, Remove-Item, del, …)
// after a passing check must take the evidence from "verified" to "stale".
//
//   node windows-3.mjs <path-to-a-checkout>
//
// Every case is a small transcript in cwd D:\Users\Kim Minsu\OneDrive - Contoso\shop-api —
// Edit src\pay.js, PowerShell `npm test` passes, then one PowerShell command — folded by the
// checkout's own session model and judged by its evidenceFor(), which is what the deck shows as
// "Verification".
//
// Differences between the trees: none in the interface used here. The audited tree read every
// shell command as POSIX; the current tree tells shell.js which shell it is (the session model
// does that from the tool name, so the transcript is the same for both).
//
// Three groups of inputs:
//   finding   — the spellings the audit lists. Any of them still "verified" → OPEN.
//   close     — other spellings of the same operations: aliases of those cmdlets and cmd built-ins,
//               and cmdlets whose whole purpose is writing a file. Any still "verified" → PARTIAL.
//   reported  — other ways PowerShell writes a file (.NET calls, downloads, archives). Shown in the
//               final line, not counted: no shell reader lists every program that can write.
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
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'src/core/session.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  const { FakeSession } = await load('src/demo/fabricate.js');
  const { createSession, ingestLine } = await load('src/core/session.js');
  const { evidenceFor } = await load('src/core/evidence.js');

  const CWD = 'D:\\Users\\Kim Minsu\\OneDrive - Contoso\\shop-api';
  const FILE = `${CWD}\\src\\pay.js`;
  let n = 0;
  /** Evidence after: Edit src\pay.js, PowerShell `npm test` passes, then `command` (none: nothing more). */
  const after = (command) => {
    const f = new FakeSession({ id: `${String(++n).padStart(8, '0')}-aaaa-4bbb-8ccc-000000000000`, cwd: CWD, start: Date.parse('2026-11-30T09:00:00Z') });
    f.prompt('go');
    f.tool('Edit', { file_path: FILE, old_string: 'a', new_string: 'b' }, { text: 'ok' });
    f.tool('PowerShell', { command: 'npm test' }, { text: 'ok' });
    if (command !== null) f.tool('PowerShell', { command }, { text: '' });
    f.end('done, tests pass');
    const s = createSession({ id: f.id, file: 'mem', project: 'mem' });
    f.records.forEach((r, i) => ingestLine(s, JSON.stringify(r), i));
    return evidenceFor(s).state;
  };

  // Controls: what both trees are known to get right.
  const controls = [
    [null, 'verified'],                                        // nothing after the test
    ['Get-Content src\\pay.js', 'verified'],                   // reading changes nothing
    ['Get-ChildItem src -Recurse', 'verified'],
    ['Write-Host "Set-Content src\\pay.js"', 'verified'],      // a cmdlet's name inside a string is no command
    ['"x" > src\\pay.js', 'stale'],                            // the redirect was always caught
    ['rm src\\pay.js', 'stale'],                               // … and so was the rm alias
  ];
  const badControl = controls.map(([c, want]) => [c, after(c), want]).filter(([, got, want]) => got !== want);
  if (badControl.length) done('UNDECIDED', `controls failed — ${badControl.map(([c, got, want]) => `${c ?? '(no command)'}: ${got}, expected ${want}`).join(' | ')}`);

  const finding = [
    'Set-Content -Path src\\pay.js -Value "broken"',
    '(Get-Content src\\pay.js) -replace "a","b" | Set-Content src\\pay.js',
    'Remove-Item src\\pay.js',
    'Remove-Item -Recurse -Force src',
    'Move-Item src\\a.js src\\b.js',
    'Copy-Item ..\\o\\pay.js src\\pay.js -Force',
    'Add-Content src\\pay.js "x"',
    '"x" | Out-File src\\pay.js',
    'New-Item src\\new.js -ItemType File',
    'Rename-Item src\\a.js b.js',
    'del src\\pay.js',
    'ren src\\a.js b.js',
    'move src\\a.js src\\b.js',
    'copy a.js b.js',
  ];
  const close = [
    'set-content -path src\\pay.js -value "broken"',           // cmdlet names are case-insensitive
    'SET-CONTENT src\\pay.js "x"',
    "Set-Content -Path 'src\\pay.js' -Value 'broken'",
    `Set-Content -LiteralPath "${FILE}" -Value "x"`,
    'Clear-Content src\\pay.js',
    'Out-File -FilePath src\\pay.js -InputObject "x"',
    '$obj | ConvertTo-Json | Out-File -FilePath src\\cfg.json -Encoding utf8',
    'Get-ChildItem src -Filter *.js | ForEach-Object { Set-Content $_.FullName "x" }',
    'if (Test-Path src\\pay.js) { Remove-Item src\\pay.js }',
    'Set-Location src; Set-Content pay.js "x"',
    'erase src\\pay.js',
    'ri src\\pay.js',                                          // aliases of Remove-Item, Move-Item, New-Item, Rename-Item, Copy-Item, Clear-Content
    'mi src\\a.js src\\b.js',
    'ni src\\new.js',
    'rni src\\a.js b.js',
    'cpi a.js src\\pay.js',
    'clc src\\pay.js',
    'ac src\\pay.js "x"',                                      // alias of Add-Content
    'rd src -Recurse -Force',                                  // rd and rmdir are both Remove-Item in PowerShell
    'rmdir src -Recurse -Force',
    'cmd /c del src\\pay.js',
    'cmd /c rd /s /q src',
    'cmd /c rmdir /s /q src',
    '"x" | Tee-Object -FilePath src\\pay.js',                  // cmdlets that exist to write a file
    'Get-Process | Export-Csv src\\data.csv',
  ];
  const reported = [
    'sc src\\pay.js "x"',                                      // Set-Content in Windows PowerShell 5.1, sc.exe in PowerShell 7
    '[System.IO.File]::WriteAllText("src\\pay.js", "x")',
    'Invoke-WebRequest https://example.com/x.js -OutFile src\\pay.js',
    'Expand-Archive dist.zip -DestinationPath src',
    'robocopy ..\\other src /E',
  ];

  const missed = (list) => list.filter((c) => after(c) !== 'stale');
  const missFinding = missed(finding);
  const missClose = missed(close);
  const missReported = missed(reported);
  const aside = missReported.length ? ` (not counted, also still "verified": ${missReported.join(' ; ')})` : '';
  if (missFinding.length) done('OPEN', `after Edit + passing \`npm test\`, ${missFinding.length} of the finding's ${finding.length} PowerShell commands leave the evidence "verified" — ${missFinding.join(' ; ')}${missClose.length ? ` — and ${missClose.length} of ${close.length} close spellings too` : ''}`);
  if (missClose.length) done('PARTIAL', `the finding's ${finding.length} commands now give "stale"; these close spellings still leave "verified" — ${missClose.join(' ; ')}${aside}`);
  done('FIXED', `all ${finding.length} of the finding's PowerShell commands and all ${close.length} close spellings turn "verified" into "stale"${aside}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
