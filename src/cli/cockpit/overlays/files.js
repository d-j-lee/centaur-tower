// `w`: the files the focused session changed, and which of them it edited after its last passing check. The check is the
// latest own run that passed (evidenceDetail.runs: outcome pass, a line in this transcript, not run in another tree);
// when a file was last edited is read from the story's edit steps — the index adds nothing for this — and the window says
// so: a step keeps at most 40 items (story.js), so a step after the check that held more may hide a file, and the files'
// own last line moves on a read too, so it is not used. Each path is a link (OSC 8, where the terminal takes them) to an
// absolute file:// URL, every segment encoded, a drive letter kept on Windows. `c` copies the selected path.
import path from 'node:path';
import { t } from '../../../../web/js/i18n.js';
import { ago, evidenceLabel } from '../../../../web/js/words.js';
import { wrap } from '../../brief.js';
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
 * The marks: the last passing own check, the line each file was last edited at (from the story's edit steps), and the
 * edit steps after the check that held more items than were kept.
 */
export function editsAfterCheck(d) {
  const base = d?.resume?.cwd ?? d?.cwd ?? null;
  const pass = list(d?.evidenceDetail?.runs).filter((r) => r?.outcome === 'pass' && !r.elsewhere && Number.isFinite(r.line)).at(-1) ?? null;
  const lastEdit = new Map();
  let missed = 0;
  for (const turn of list(d?.story?.turns)) {
    for (const p of list(turn.phases)) {
      for (const step of list(p.steps)) {
        if (step.cls !== 'edit') continue;
        if (pass && step.itemsMore > 0 && Number.isFinite(step.to) && step.to > pass.line) missed += 1;
        for (const item of list(step.items)) {
          if (item.err || !item.detail || !Number.isFinite(item.l)) continue;
          const key = relOf(item.detail, base);
          lastEdit.set(key, Math.max(lastEdit.get(key) ?? -Infinity, item.l));
        }
      }
    }
  }
  const files = list(d?.files).filter((f) => (f.edits ?? 0) + (f.writes ?? 0) > 0).map((f) => {
    const at = lastEdit.get(relOf(f.path, base));
    const mark = !pass ? 'unchecked' : at === undefined ? 'unknown' : at > pass.line ? 'after' : 'before';
    return { ...f, mark, lastEdit: at ?? null };
  });
  const RANK = { after: 0, unknown: 1, unchecked: 2, before: 3 };
  files.sort((a, b) => RANK[a.mark] - RANK[b.mark]);
  return { pass, files, missed, base };
}

const MARK = { after: ['yellow', '✗'], before: ['green', '✓'], unchecked: ['yellow', '·'], unknown: ['dim', '?'] };

export function createFiles(ctx) {
  const sid = ctx.focus();
  const view = createList();
  let note = null;
  const d = loader(ctx, () => (sid ? ctx.port.detail(sid) : null));
  d.load();

  function bodyOf(cols) {
    const { pass, files, missed, base } = editsAfterCheck(d.value);
    const width = Math.max(8, cols - 3);
    const body = [];
    if (pass) body.push({ pieces: [['green', t('ov.fi.pass', { cmd: firstLine(pass.check ?? pass.cmd), ago: Number.isFinite(pass.ts) ? ago(Math.max(0, ctx.now() - pass.ts)) : '—' })]] });
    else body.push({ pieces: [['yellow', t('ov.fi.noPass')]] });
    if (missed) for (const line of wrap(t('ov.fi.missed', { n: missed }), width, { even: true })) body.push({ pieces: [['yellow', line]] });
    body.push({ pieces: [] });
    for (const f of files) {
      const [style, glyph] = MARK[f.mark];
      body.push({ id: f.path, pieces: [[style, `${glyph} `], ['', String(f.path), fileUrl(f.path, base)], [style, ` · ${t(`ov.fi.${f.mark}`)}`],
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
        const abs = absoluteOf(view.selected, d.value?.resume?.cwd ?? d.value?.cwd ?? null) ?? view.selected;
        note = ctx.copy?.(abs) === false ? [['red', t('ck.copy.failed')]] : [['green', t('ov.fi.copied')]];
        return true;
      }
      return view.key(k);
    },
    refresh() { if (sid) d.load(); },
  };
}
