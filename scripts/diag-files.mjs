// Diagnostic only (branch diag/windows-hang): runs each unit test file on its own, with a time limit, and says which
// one does not finish, whether its process exited or only its pipes stayed open, and which processes were left.
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const LIMIT = Number(process.env.DIAG_LIMIT_MS || 180_000);
const only = process.argv.slice(2);
const files = (only.length ? only : readdirSync('test/unit').filter((f) => f.endsWith('.test.js')).sort().map((f) => `test/unit/${f}`));
const rows = [];

function processes() {
  if (process.platform !== 'win32') return spawnSync('ps', ['-eo', 'pid,ppid,etime,args'], { encoding: 'utf8' }).stdout;
  const ps = 'Get-CimInstance Win32_Process | Where-Object { $_.Name -match "node|bash|sh|cmd|powershell|pwsh|conhost|taskkill" } | ForEach-Object { "{0,7} {1,7} {2}" -f $_.ProcessId, $_.ParentProcessId, ($_.CommandLine -replace "\\s+", " ").Substring(0, [Math]::Min(220, ($_.CommandLine -replace "\\s+", " ").Length)) }';
  return spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).stdout;
}

for (const f of files) {
  const t0 = Date.now();
  const r = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', f], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let exitedAt = null;
    let exitCode = null;
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('exit', (code) => { exitedAt = Date.now() - t0; exitCode = code; });
    const timer = setTimeout(() => resolve({ timeout: true, out, exitedAt, exitCode, pid: child.pid }), LIMIT);
    child.on('close', (code) => { clearTimeout(timer); resolve({ timeout: false, code, out, exitedAt }); });
  });
  const ms = Date.now() - t0;
  rows.push({ f, ms, code: r.timeout ? 'TIMEOUT' : r.code, exitedAt: r.exitedAt });
  console.log(`${r.timeout ? 'TIMEOUT' : r.code === 0 ? 'ok     ' : 'FAIL   '} ${String(ms).padStart(7)} ms  ${f}${r.timeout ? `  (runner process ${r.exitedAt == null ? 'still running' : `exited at ${r.exitedAt} ms with ${r.exitCode}, but its pipes stayed open`})` : ''}`);
  if (r.timeout || r.code !== 0) {
    console.log(`----- output of ${f} (last 6000 chars) -----`);
    console.log(r.out.slice(-6000));
    console.log('----- processes -----');
    console.log(processes());
    if (r.timeout && process.platform === 'win32') spawnSync('taskkill', ['/PID', String(r.pid), '/T', '/F'], { stdio: 'inherit' });
    console.log('----- processes after taskkill of the runner tree -----');
    console.log(processes());
    console.log('-----');
  }
}
console.log('\nslowest:');
for (const r of [...rows].sort((a, b) => b.ms - a.ms).slice(0, 15)) console.log(`${String(r.ms).padStart(7)} ms  ${r.code}  ${r.f}`);
process.exit(0);
