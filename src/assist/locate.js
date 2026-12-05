// Which `claude` the assisting session starts (D43). Only two places may say: CENTAUR_CLAUDE in the environment the
// tower (or `centaur brief`) was started with, or the PATH of that environment. Never the policy file, never anything
// a page or a request can write: what runs on this machine is decided by whoever started the tower.
import fs from 'node:fs';
import path from 'node:path';

const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
/** An environment variable whatever its letter case (Windows writes Path; a copied object is not case-blind as process.env is there). */
const envOf = (env, name) => {
  if (typeof env?.[name] === 'string') return env[name];
  const key = Object.keys(env ?? {}).find((k) => k.toUpperCase() === name);
  return key && typeof env[key] === 'string' ? env[key] : '';
};

/**
 * @param {{env?:Record<string,string|undefined>, platform?:string, exists?:(file:string)=>boolean}} [o]
 * @returns {{file:string, kind:'exe'|'cmd'|'sh'}|null}
 *   exe: a Windows program, started as it is · cmd: a Windows batch shim (npm's claude.cmd), started through cmd.exe
 *   with every argument quoted where it needs to be (run.js) · sh: anything elsewhere that the system starts itself
 *   (a program, or a script with its #! line)
 */
export function locateClaude({ env = process.env, platform = process.platform, exists = isFile } = {}) {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const kindOf = (file) => {
    if (!win) return 'sh';
    const ext = p.extname(file).toLowerCase();
    return ext === '.exe' ? 'exe' : ext === '.cmd' ? 'cmd' : null;
  };
  const forced = envOf(env, 'CENTAUR_CLAUDE').trim();
  if (forced) {
    // Named outright, it is that file or nothing: falling back to PATH would run something the person did not name.
    if (!p.isAbsolute(forced) || !exists(forced)) return null;
    const kind = kindOf(forced);
    return kind ? { file: forced, kind } : null;
  }
  const dirs = envOf(env, 'PATH').split(win ? ';' : ':').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => d && p.isAbsolute(d));
  if (win) {
    // A program is started as it is; a .cmd only through cmd.exe. So a claude.exe anywhere on Path comes first.
    for (const ext of ['.exe', '.cmd']) for (const dir of dirs) { const file = p.join(dir, `claude${ext}`); if (exists(file)) return { file, kind: ext.slice(1) }; }
    return null;
  }
  for (const dir of dirs) { const file = p.join(dir, 'claude'); if (exists(file)) return { file, kind: 'sh' }; }
  return null;
}
