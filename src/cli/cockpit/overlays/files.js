// `w`: the files the focused session changed, and which of them it edited after its last passing check. Which checks
// stand is evidence.js's rule (standingPasses, isAfter) — the one the state word in the header is made of: each
// category's latest run that decides, a subagent's included, and an edit is checked when one of them passed after it.
// When a file was last edited is read from the story's edit steps — the index adds nothing for this — and the window
// says so: a step keeps at most 40 items (story.js), so a step after the check that held more may hide a file, and the
// files' own last line moves on a read too, so it is not used. A scratch file (session.js changesProject) changes
// nothing a check verified, as the evidence counts it. Each path is a link (OSC 8, where the terminal takes them) to an
// absolute file:// URL, every segment encoded, a drive letter kept on Windows, made against the directory the session
// was in when it edited the file (the story item's `cwd`), not the one it is in now. `c` copies that absolute path —
// never a path with a control character in it, which a paste would run as more than one line.
import path from 'node:path';
import { t } from '../../../../web/js/i18n.js';
import { ago, evidenceLabel } from '../../../../web/js/words.js';
import { isAfter, standingPasses } from '../../../core/evidence.js';
import { changesProject } from '../../../core/session.js';
import { wrap } from '../../brief.js';
import { safe } from '../../term.js';
import { createList, loader, refusal, letter } from './frame.js';

const list = (v) => (Array.isArray(v) ? v : []);
const firstLine = (text) => String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
const isWin = (p) => /^[A-Za-z]:([\\/]|$)/.test(p) || /^\\\\/.test(p);
const enc = (segments) => segments.filter((s) => s !== '').map(encodeURIComponent).join('/');

/** The path made absolute against `base` (the directory the session works in), in its own platform's form. */
export function absoluteOf(p, base) {
  const s = String(p ?? '');
  if (!s) return null;
  if (isWin(s)) return path.win32.normalize(s);
  if (s.startsWith('/')) return path.posix.normalize(s);
  if (!base) return null;
  const b = String(base);
  return isWin(b) ? path.win32.join(b, s) : path.posix.join(b, s);
}

/**
 * A file:// URL for a path, or null when there is none to give: a relative path with no base, or a path cut short ("…").
 * Every segment is percent-encoded (a space, %, # and ? included), so the terminal opens the file the row names.
 */
export function fileUrl(p, base = null) {
  if (/…$/.test(String(p ?? ''))) return null;
  const abs = absoluteOf(p, base);
  if (!abs) return null;
  if (abs.startsWith('\\\\')) {
    const [host, ...rest] = abs.slice(2).split(/[\\/]+/);
    return `file://${encodeURIComponent(host ?? '')}/${enc(rest)}`;
  }
  if (isWin(abs)) {
    const [drive, ...rest] = abs.split(/[\\/]+/);
    return `file:///${drive.toUpperCase()}/${enc(rest)}`;
  }
  return `file:///${enc(abs.split('/'))}`;
}

/** The path as the story's items name it, relative to the session's directory. */
function relOf(p, base) {
  const s = String(p ?? '');
  if (!base || !s) return s;
  const b = String(base).replace(/[\\/]+$/, '');
  return s.startsWith(`${b}/`) || s.startsWith(`${b}\\`) ? s.slice(b.length + 1) : s;
}

/**
 * The marks. `pass` is the latest check that stands as passed (evidence.js standingPasses: each category's latest run
 * that decides, a subagent's included); a file is edited after it when its last edit is after every one that stands —
 * isAfter, the rule the evidence state uses. A file's last edit is its latest item in the story's edit steps, with the
 * directory the session was in then (`cwd`); `abs` is the path made absolute against that directory, or null when it
 * is relative and that directory is not known. `missed` counts the edit steps after the check that held more items
 * than were kept.
 */
export function editsAfterCheck(d) {
  const base = d?.resume?.cwd ?? d?.cwd ?? null;
  const passes = standingPasses(list(d?.evidenceDetail?.runs));
  const pass = passes.at(-1) ?? null;
  const checked = (change) => passes.some((run) => !isAfter(change, run));
  const lastEdit = new Map();
  let missed = 0;
  for (const turn of list(d?.story?.turns)) {
    for (const p of list(turn.phases)) {
      for (const step of list(p.steps)) {
        if (step.cls !== 'edit') continue;
        if (pass && step.itemsMore > 0 && Number.isFinite(step.to) && !checked({ l: step.to, t: step.end ?? null })) missed += 1;
        for (const item of list(step.items)) {
          if (item.err || !item.detail || !Number.isFinite(item.l)) continue;
          const key = relOf(item.detail, base);
          if (!(lastEdit.get(key)?.l > item.l)) lastEdit.set(key, item);
        }
      }
    }
  }
  const files = list(d?.files).filter((f) => (f.edits ?? 0) + (f.writes ?? 0) > 0).map((f) => {
    const item = lastEdit.get(relOf(f.path, base)) ?? null;
    const where = typeof item?.cwd === 'string' && item.cwd ? item.cwd : null;
    const abs = item ? absoluteOf(item.detail, where) : absoluteOf(f.path, null);
    const scratch = !!item && !changesProject({ cwd: d?.cwd ?? null, cwdNow: where }, abs ?? String(item.detail));
    const mark = scratch ? 'scratch' : !pass ? 'unchecked' : !item ? 'unknown' : checked({ l: item.l, t: item.t ?? null }) ? 'before' : 'after';
    return { ...f, mark, lastEdit: item?.l ?? null, abs };
  });
  const RANK = { after: 0, unknown: 1, unchecked: 2, before: 3, scratch: 4 };
  files.sort((a, b) => RANK[a.mark] - RANK[b.mark]);
  return { pass, files, missed, base };
}

const MARK = { after: ['yellow', '✗'], before: ['green', '✓'], unchecked: ['yellow', '·'], unknown: ['dim', '?'], scratch: ['dim', '–'] };

export function createFiles(ctx) {
  const sid = ctx.focus();
  const view = createList();
  let note = null;
  let shown = new Map();                 // path → the file as last drawn: what `c` copies
  const d = loader(ctx, () => (sid ? ctx.port.detail(sid) : null));
  d.load();

  function bodyOf(cols) {
    const { pass, files, missed } = editsAfterCheck(d.value);
    shown = new Map(files.map((f) => [f.path, f]));
    const width = Math.max(8, cols - 3);
    const body = [];
    if (pass) {
      body.push({ pieces: [['green', t('ov.fi.pass', { cmd: firstLine(pass.check ?? pass.cmd), ago: Number.isFinite(pass.ts) ? ago(Math.max(0, ctx.now() - pass.ts)) : '—' })],
        ...(pass.line === null ? [['dim', ` · ${t('ov.fi.delegated')}`]] : [])] });
    } else body.push({ pieces: [['yellow', t('ov.fi.noPass')]] });
    if (missed) for (const line of wrap(t('ov.fi.missed', { n: missed }), width, { even: true })) body.push({ pieces: [['yellow', line]] });
    body.push({ pieces: [] });
    for (const f of files) {
      const [style, glyph] = MARK[f.mark];
      body.push({ id: f.path, pieces: [[style, `${glyph} `], ['', String(f.path), f.abs ? fileUrl(f.abs) : null], [style, ` · ${t(`ov.fi.${f.mark}`)}`],
        ['dim', ` · ${t('ov.fi.counts', { edits: f.edits ?? 0, writes: f.writes ?? 0, reads: f.reads ?? 0 })}`]] });
    }
    if (!files.length) body.push({ pieces: [['dim', t('ov.fi.none')]] });
    body.push({ pieces: [] });
    for (const line of wrap(t('ov.fi.basis'), width, { even: true })) body.push({ pieces: [['dim', line]] });
    return body;
  }

  return {
    title: () => t('key.overlay.files'),
    render({ cols, rows }) {
      const ev = d.value?.evidenceDetail;
      const head = [['bold', t('ov.fi.title', { label: ctx.label?.(sid) ?? String(sid ?? '').slice(0, 8) })], ['', '  '], ...(ev ? evidenceLabel(ev.state, ev.editsAfter ?? 0) : [])];
      let body;
      if (!sid) body = [{ pieces: [['dim', t('ck.noFocus')]] }];
      else if (d.error) body = [{ pieces: [['red', t('ov.failed', { why: refusal(d.error) })]] }];
      else if (!d.loaded) body = [{ pieces: [['dim', t('ov.loading')]] }];
      else body = bodyOf(cols);
      return view.layout({ cols, rows, head, body, note, keys: t('ov.fi.keys') });
    },
    key(k) {
      note = null;
      if (letter(k) === 'c' && view.selected) {
        const f = shown.get(view.selected);
        const text = f?.abs ?? String(view.selected);
        // A line break in a path would paste as a second command line; no control character is put on the clipboard.
        if (safe(text) !== text) note = [['red', t('ov.fi.copyControl')]];
        else if (ctx.copy?.(text) === false) note = [['red', t('ck.copy.failed')]];
        else note = [['green', t(f?.abs ? 'ov.fi.copied' : 'ov.fi.copiedAsShown')]];
        return true;
      }
      return view.key(k);
    },
    refresh() { if (sid) d.load(); },
  };
}
