// The line that resumes a session where it ran, written for the shell it will be pasted into: bash, zsh or
// Git Bash (POSIX), PowerShell 7 or Windows PowerShell 5.1, cmd.exe. It builds text and never reads a
// command line (rule 11). Each shell gets the directory exactly as written:
//   POSIX       cd '<dir>' && claude --resume <id>            ' becomes '\''
//   PowerShell  Set-Location -LiteralPath '<dir>'; claude …   ' (and the typographic single quotes, which
//                                                              PowerShell also takes for quotes) doubled;
//                                                              -LiteralPath so [ ] is not a wildcard; ;
//                                                              works in 5.1, && does not
//   cmd.exe     cd /d "<dir>" && claude …                     /d to change drive; pushd for a \\share
// cmd.exe expands %name% even inside quotes and cannot quote ", so a directory holding % or " gets no cd,
// only a note; so does one holding a line break or another control character, in every shell: pasted, it
// would run the rest as a command. Used by the page's resume menu and the cockpit's copy menu.
import { t } from './i18n.js';

/** The shells a resume line is written for. */
export const SHELLS = ['posix', 'pwsh', 'powershell', 'cmd'];

// Built from code points: some of these characters cannot stand in the source as themselves (they end a line
// in JavaScript), and an editor or a tool may turn an escape for them into the character on the way.
const cp = (...codes) => String.fromCodePoint(...codes);
const span = (a, b) => `${cp(a)}-${cp(b)}`;
// Control characters (C0 but the tab, DEL, C1), the direction controls and the line separators.
const UNSAFE = new RegExp(`[${span(0x00, 0x08)}${span(0x0a, 0x1f)}${span(0x7f, 0x9f)}${cp(0x061c, 0x200e, 0x200f)}${span(0x202a, 0x202e)}${span(0x2066, 0x2069)}${cp(0x2028, 0x2029)}]`);
// What PowerShell takes for a single quote: the ASCII one and the four typographic ones.
const PS_QUOTES = new RegExp(`['${cp(0x2018, 0x2019, 0x201a, 0x201b)}]`, 'g');
const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;
const isWindowsPath = (p) => /^[A-Za-z]:([\\/]|$)/.test(p) || p.startsWith('\\\\');

/** The shell a resume line should be written for by default: PowerShell for a Windows directory or machine. */
export function shellOf({ platform = '', cwd = '' } = {}) {
  return platform === 'win32' || isWindowsPath(String(cwd ?? '')) ? 'powershell' : 'posix';
}

/**
 * The resume line for `shell` and a note to show beside it ('' when there is nothing to say).
 * @param {{cwd?:string, id:string}} session
 * @param {'posix'|'pwsh'|'powershell'|'cmd'} shell
 * @returns {{text:string, note:string}}
 */
export function resumeLine({ cwd = '', id } = {}, shell = 'posix') {
  const sid = String(id ?? '');
  if (!SAFE_ID.test(sid)) return { text: '', note: t('tty.resume.badId') };
  const run = `claude --resume ${sid}`;
  const dir = String(cwd ?? '');
  if (!dir) return { text: run, note: '' };
  if (UNSAFE.test(dir)) return { text: run, note: t('tty.resume.unsafe') };
  if (shell === 'cmd') {
    if (/[%"]/.test(dir)) return { text: run, note: t('tty.resume.cmdNoCd') };
    if (dir.startsWith('\\\\')) return { text: `pushd "${dir}" && ${run}`, note: t('tty.resume.pushd') };
    return { text: `cd /d "${dir}" && ${run}`, note: '' };
  }
  if (shell === 'pwsh' || shell === 'powershell') {
    return { text: `Set-Location -LiteralPath '${dir.replace(PS_QUOTES, (q) => q + q)}'; ${run}`, note: '' };
  }
  return { text: `cd '${dir.replace(/'/g, "'\\''")}' && ${run}`, note: isWindowsPath(dir) ? t('tty.resume.wsl') : '' };
}
