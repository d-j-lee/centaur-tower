import { t } from './i18n.js';

/** Short elapsed time: "방금", "7분", "3시간", "2일". */
export function ago(ts, now) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 45) return t('t.now');
  if (s < 3600) return t('t.m', { n: Math.max(1, Math.round(s / 60)) });
  if (s < 86400) return t('t.h', { n: Math.round(s / 3600) });
  return t('t.d', { n: Math.round(s / 86400) });
}

/** ago() as a phrase: "7분 전" — and plain "방금" for something that just happened. */
export function since(ts, now) {
  if (!ts) return '';
  const text = ago(ts, now);
  return text === t('t.now') ? text : t('deck.ago', { t: text });
}

/** Duration of something that ran: "38초", "2분 10초", "1시간 4분". */
export function dur(ms) {
  if (ms === null || ms === undefined) return '';
  const s = Math.round(ms / 1000);
  if (s < 1) return t('t.lt1s');
  if (s < 60) return t('t.s', { n: s });
  if (s < 3600) return t('t.ms', { m: Math.floor(s / 60), s: s % 60 });
  return t('t.hm', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}

export function compact(n) {
  if (n === null || n === undefined) return '';
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** An exact count with digit grouping: 10448 → "10,448". */
export function count(n) {
  return Number(n ?? 0).toLocaleString('en-US');
}

/** "M/D" of a timestamp. */
export function monthDay(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function clock(ts, withDate = false) {
  if (!ts) return '';
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return withDate ? `${monthDay(ts)} ${hm}` : hm;
}

/** A calendar day that cannot be misread in either language or a year later: "2026-11-30". */
export function day(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The line that continues a session from a terminal, quoted for the shell it will be pasted into.
 * A POSIX directory is single-quoted for sh. A Windows one (drive letter or UNC) is quoted the
 * PowerShell way and joined with ";": `&&` does not parse in Windows PowerShell 5.1, while this
 * form reads the same in PowerShell 5.1, PowerShell 7 and Git Bash.
 * @param {{command:string, cwd?:string|null}} resume
 * @returns {{cd:string, run:string, line:string}} line = cd + run; cd is empty when the directory is not known
 */
export function resumeCommand(resume) {
  const run = resume.command;
  const cwd = resume.cwd;
  if (!cwd) return { cd: '', run, line: run };
  const windows = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith('\\\\');
  const cd = windows ? `cd '${cwd.replace(/'/g, "''")}'; ` : `cd '${cwd.replace(/'/g, "'\\''")}' && `;
  return { cd, run, line: cd + run };
}

/**
 * Why a request to the tower failed, in the interface language and with what to do about it.
 * @param {{status?:number, message?:string}} e an ApiError
 */
export function explain(e) {
  const status = e?.status;
  if (status === 0) return t('err.unreachable');
  if (status === 401) return t('err.locked');
  if (status >= 500) return t('err.internal');
  return t('err.refused', { m: e?.message ?? '' });
}
