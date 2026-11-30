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

/** Duration of something that ran: "38초", "2분 10초", "1시간 4분". */
export function dur(ms) {
  if (ms === null || ms === undefined) return '';
  const s = Math.round(ms / 1000);
  if (s < 1) return '<1s';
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

export function clock(ts, withDate = false) {
  if (!ts) return '';
  const d = new Date(ts);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return withDate ? `${d.getMonth() + 1}/${d.getDate()} ${hm}` : hm;
}
