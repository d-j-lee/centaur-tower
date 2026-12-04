// The session's workspace: the files it changed first, then the folders it worked in, one file at a time, and what the
// session did to that file. The lite detail carries the fifty files it touched most; the workspace reader (its own
// routes, src/server/routes/workspace.js) lists the session's directories and the files it changed, a folder, a file —
// masked and cut as src/store/workspace.js reads it — and the jobs routes what this session did to one file (its and its
// subagents' edit and write tool calls, re-read from its transcript, masked and cut), for any file opened, changed or
// only browsed to. A markdown file opens as a document (markdown.js): a table of contents, sections that fold, a mark on
// the sections that changed while it was shown. A snapshot carries none of that: only the list of files. Nothing a file
// or a transcript holds is inserted as HTML (rule 8): every piece is text, and its hidden characters are marked.
import { html, cx, useEffect, useMemo, useRef, useState } from './lib.js';
import { t, tOr } from './i18n.js';
import { ago, clock, count, explain, legible, legibleText, marked } from './format.js';
import { api, isSnapshot } from './api.js';
import { MarkdownDoc } from './markdown.js';
import { diffLines, foldRows, quietChanges, rebuild, REBUILD_MAX, splitLines, trailOf } from './diff.js';
import { sessionHash } from './route.js';

const TOUCHED_SHOWN = 200;
const DIFF_SHOWN = 120;         // rows of one diff drawn until the human asks for all of them
const IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
// What each session's viewer had open (a file, a folder), as the human left it: the tab comes back to it.
const OPENED = new Map();
const BROWSED = new Map();
const KEPT = 50;
const keep = (map, id, v) => { map.delete(id); map.set(id, v); while (map.size > KEPT) map.delete(map.keys().next().value); };
// The panes stand one above the other below this width (workspace.css): opening a file then brings it into sight.
const STACKED = '(max-width: 1199px)';

const n = (v) => (Number.isFinite(v) ? v : 0);
const list = (v) => (Array.isArray(v) ? v : []);
const windowsish = (p) => /^[A-Za-z]:[\\/]|^[\\/]{2}/.test(p);
const slashed = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
const nameOf = (p) => slashed(p).split('/').pop() || p;
const dirOf = (p) => { const s = slashed(p); const at = s.lastIndexOf('/'); return at > 0 ? s.slice(0, at) : s.slice(0, at + 1); };

/** A path inside a root, relative to it with "/" ("docs/a.md"), or null. Windows paths compare without case. */
function relIn(abs, root) {
  const win = windowsish(root) || windowsish(abs);
  const a = slashed(abs);
  const r = slashed(root);
  const same = (x, y) => (win ? x.toLowerCase() === y.toLowerCase() : x === y);
  if (a.length <= r.length + 1 || !same(a.slice(0, r.length), r) || a[r.length] !== '/') return null;
  return a.slice(r.length + 1);
}

/** A root's file as an absolute path, spelled as the root spells its separators. */
function absIn(root, rel) {
  const sep = windowsish(root) ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${sep}${sep === '\\' ? rel.replace(/\//g, '\\') : rel}`;
}

/** Why a path or a reading was refused, in words: the reader's reason when it gave one, else the refusal's. */
const whyOf = (e) => (e?.why ? tOr(`ws.why.${e.why}`, explain(e)) : explain(e));

/** The files the lite detail carries: the fifty the session touched most, with their counts. */
function LiteFiles({ d, now }) {
  const files = list(d.files);
  if (!files.length) return html`<p class="muted">${t('files.empty')}</p>`;
  return html`<div>
    <table class="table"><thead><tr><th>${t('files.path')}</th><th class="num">${t('files.reads')}</th><th class="num">${t('files.edits')}</th><th class="num">${t('files.lines')}</th><th class="num">${t('files.last')}</th></tr></thead>
      <tbody>${files.map((f) => html`<tr key=${f.path}><td class="mono" translate=${false}>${f.path}</td><td class="num">${n(f.reads) || ''}</td><td class="num">${n(f.edits) + n(f.writes) || ''}</td>
        <td class="num">${n(f.added) + n(f.removed) > 0 ? html`<span class="plus">+${n(f.added)}</span> <span class="minus">−${n(f.removed)}</span>` : ''}</td><td class="num muted">${ago(f.last, now)}</td></tr>`)}</tbody></table>
    ${d.filesTotal > files.length && html`<p class="muted">${t('pg.files.more', { n: d.filesTotal - files.length })}</p>`}
  </div>`;
}

// ── what the session did to a file ──────────────────────────────────────────────────────────────

/**
 * One line of a diff. On a changed line the spaces and tabs it ends with are drawn ("·", "→"): two lines that differ
 * only there would look the same.
 */
function Code({ text, changed }) {
  const n = changed ? trailOf(text) : 0;
  if (!n) return legible(text);
  const trail = text.slice(text.length - n);
  return html`${legible(text.slice(0, text.length - n))}<span class="ws-trail" title=${t('wsv.trail', { n })}>${trail.replace(/ /g, '·').replace(/\t/g, '→')}</span>`;
}

/** What differs between two texts the lines do not show (quietChanges()), in words: the line endings, the final line break. */
function quietWords(q) {
  const kind = (k) => tOr(`wsv.eol.${k}`, k);
  const out = [];
  if (q.eol) out.push(t('wsv.quiet.eol', { a: kind(q.eol[0]), b: kind(q.eol[1]) }));
  if (q.finalNewline) out.push(t(`wsv.quiet.nl.${q.finalNewline}`));
  // The lines are the same and so is the last line break: what moved is where some lines end.
  if (!out.length) out.push(t('wsv.quiet.eol.some'));
  return out.join(' · ');
}

/**
 * Two texts as the lines that changed, with three unchanged lines around each change and the rest folded; the first
 * DIFF_SHOWN rows until the human asks for all. `numbered`: the texts are the whole file, so the line numbers are the
 * file's (an edit's old and new text are pieces of it, whose line numbers would say nothing). When no line changed, the
 * count says what did instead ("+0 −0" alone would say nothing changed).
 */
function Diff({ before, after, numbered = false }) {
  const got = useMemo(() => diffLines(before ?? '', after ?? ''), [before, after]);
  const rows = useMemo(() => foldRows(got.rows, 3), [got]);
  const still = got.added + got.removed === 0;
  const quiet = useMemo(() => (still ? quietChanges(before ?? '', after ?? '') : null), [still, before, after]);
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, DIFF_SHOWN);
  return html`<div class="ws-diff-box">
    <p class="ws-diff-stat">${still
      ? html`<span class="muted ws-quiet">${quiet ? quietWords(quiet) : t('wsv.diff.same')}</span>`
      : html`<span class="plus">+${got.added}</span> <span class="minus">−${got.removed}</span>`}${got.capped ? html` · <span class="muted">${t('wsv.diff.capped')}</span>` : ''}</p>
    <table class=${cx('ws-diff', numbered && 'is-numbered')} translate=${false}><tbody>${shown.map((r, k) => (r.op === 'skip'
      ? html`<tr class="d-skip" key=${k}><td colspan=${numbered ? 4 : 2}>${t('wsv.diff.skip', { n: r.n })}</td></tr>`
      : html`<tr class=${r.op === '-' ? 'd-del' : r.op === '+' ? 'd-add' : 'd-same'} key=${k}>${numbered && html`<td class="ln">${r.a ?? ''}</td><td class="ln">${r.b ?? ''}</td>`}
        <td class="sign">${r.op === '=' ? '' : r.op === '-' ? '−' : '+'}</td><td class="code"><${Code} text=${r.text} changed=${r.op !== '='} /></td></tr>`))}</tbody></table>
    ${rows.length > shown.length && html`<button type="button" class="linkish ws-diff-more" onClick=${() => setAll(true)}>${t('wsv.diff.more', { n: rows.length - shown.length })}</button>`}
  </div>`;
}

const CELL_MODES = new Set(['replace', 'insert', 'delete']);

/** A NotebookEdit: one cell of the notebook — which, how, and its own text. Not the file, and never compared with another call. */
function Cell({ cell }) {
  const mode = CELL_MODES.has(cell.mode) ? cell.mode : 'edit';
  return html`<div class="ws-cell">
    <p class="muted">${t(`wsv.cell.${mode}`)}${cell.id ? html` · ${t('wsv.cell.id')} <span class="mono" translate=${false}>${legible(cell.id)}</span>` : ''}${cell.type ? html` · <span class="mono" translate=${false}>${legible(cell.type)}</span>` : ''}</p>
    ${mode !== 'delete' && html`<pre class="ws-cell-text" translate=${false}>${legible(cell.source ?? '')}</pre>`}
  </div>`;
}

/**
 * One Edit, MultiEdit, Write or NotebookEdit call of the session on the file: when, by whom, and the lines it changed.
 * `before`, `tooLarge`, `tooMuch`: from rebuild(). `shellsBefore`: commands that change project files ran since the call before.
 */
function Call({ c, before, tooLarge, tooMuch }) {
  const masked = n(c.masked?.values) + n(c.masked?.patterns);
  const kib = (b) => Math.max(1, Math.round(n(b) / 1024));
  return html`<li class=${cx('ws-call', c.failed && 'is-failed')} data-line=${c.line}>
    <p class="ws-call-head"><b>${c.tool}</b>
      ${Number.isInteger(c.turn) && html` <span>${t('wsv.call.turn', { n: c.turn })}</span>`}
      ${c.agentId && html` <span class="muted" translate=${false}>${t('wsv.call.agent')} ${marked(c.agent || c.agentId)}</span>`}
      ${Number.isFinite(c.ts) && html` <span class="muted" title=${clock(c.ts, true)}>${clock(c.ts)}</span>`}
      ${c.failed && html` <span class="flag is-alarm">${t('wsv.call.failed')}</span>`}
      ${c.pending && html` <span class="flag">${t('wsv.call.pending')}</span>`}
      ${masked > 0 && html` <span class="flag is-hold">${t('wsv.call.masked', { n: masked })}</span>`}
      ${c.cut && html` <span class="muted">${t('wsv.call.cut', { n: kib(c.bytes) })}</span>`}</p>
    ${n(c.shellsBefore) > 0 && html`<p class="muted ws-call-shell">${t('wsv.call.shell', { n: c.shellsBefore })}</p>`}
    ${c.why === 'too_large' && html`<p class="muted">${t('wsv.call.too_large', { n: kib(c.bytes) })}</p>`}
    ${c.why && c.why !== 'too_large' && html`<p class="muted">${t('wsv.call.unreadable')}</p>`}
    ${tooLarge && html`<p class="muted ws-call-big">${t('wsv.call.too_big', { n: Math.round(REBUILD_MAX / 1024 / 1024) })}</p>`}
    ${tooMuch && html`<p class="muted ws-call-much">${t('wsv.call.too_much')}</p>`}
    ${c.cell && typeof c.cell === 'object' && html`<${Cell} cell=${c.cell} />`}
    ${typeof c.content === 'string' && (before === null && !c.content
      // Nothing known before it: an empty write is an empty file, not "the same text as before".
      ? html`<p class="muted ws-call-empty">${t('wsv.call.empty')}</p>`
      : html`<p class="muted">${before !== null ? t('wsv.call.rewrite') : t('wsv.call.write', { n: splitLines(c.content).length })}</p>
      <${Diff} before=${before ?? ''} after=${c.content} numbered=${true} />`)}
    ${list(c.edits).map((e, k) => html`<div class="ws-edit" key=${k}>${e.all && html`<p class="muted">${t('wsv.call.all')}</p>`}<${Diff} before=${e.old} after=${e.new} /></div>`)}
  </li>`;
}

// One reading of a file's edits at a time, per session and file: an ask made while one is out waits for it, and every
// ask made meanwhile shares the one reading that follows it (the session moved since the first was sent).
const EDITS_READING = new Map();
function readEdits(id, path) {
  const k = `${id}\u0000${path}`;
  const out = EDITS_READING.get(k);
  if (out) return (out.next ??= out.reading.then(() => {}, () => {}).then(() => readEdits(id, path)));
  const entry = { reading: null, next: null };
  entry.reading = api.fileEdits(id, path).finally(() => { if (EDITS_READING.get(k) === entry) EDITS_READING.delete(k); });
  EDITS_READING.set(k, entry);
  return entry.reading;
}

/**
 * What this session did to one file, read when the file is opened and again when the session moves. `quiet`: a file
 * the session's touched list does not hold (browsed to): shown only when the session has calls on it.
 */
function FileEdits({ id, path, moved, quiet = false }) {
  const [got, setGot] = useState(null);
  useEffect(() => {
    let live = true;
    readEdits(id, path).then((x) => { if (live) setGot({ ok: x }); }, (e) => { if (live) setGot({ error: e }); });
    return () => { live = false; };
  }, [id, path, moved]);
  const calls = useMemo(() => {
    const given = list(got?.ok?.calls);
    const built = rebuild(given);
    return given.map((c, k) => ({ c, ...built[k] }));
  }, [got]);
  if (quiet && !(got?.ok && (calls.length || got.ok.earlier > 0))) return null;
  return html`<section class="ws-edits" aria-label=${t('wsv.edits')}>
    <h3>${t('wsv.edits')}</h3>
    <p class="muted ws-edits-scope">${t('wsv.edits.scope')}</p>
    ${!got && html`<p class="muted">${t('pg.loading')}</p>`}
    ${got?.error && html`<p class="muted" role="alert">${whyOf(got.error)}</p>`}
    ${got?.ok && !calls.length && html`<p class="muted">${t('wsv.edits.none')}</p>`}
    ${got?.ok?.earlier > 0 && html`<p class="muted">${t('wsv.edits.earlier', { n: got.ok.earlier, m: calls.length })}</p>`}
    ${calls.length > 0 && html`<ol class="ws-calls">${calls.map(({ c, before, tooLarge, tooMuch }) => html`<${Call} key=${c.agentId ? `${c.agentId}:${c.line}` : c.line} c=${c} before=${before} tooLarge=${tooLarge} tooMuch=${tooMuch} />`)}</ol>`}
  </section>`;
}

// ── one file ────────────────────────────────────────────────────────────────────────────────────

/**
 * One file as the reader sends it. The last reading stays on screen while the next is read, so a markdown document is
 * the same view across readings and can mark the sections that changed. `opened` goes up each time the human opens a
 * file: when the panes are stacked, the file is brought into sight and its name takes the focus (a screen reader hears
 * which file opened). Side by side, nothing moves.
 */
function FileView({ id, sel, roots, touched, moved, maxKiB, now, onOpen, opened = 0 }) {
  const [got, setGot] = useState(null);
  const [again, setAgain] = useState(0);
  const name = useRef(null);
  useEffect(() => {
    const el = name.current;
    if (!opened || !el || !window.matchMedia?.(STACKED).matches) return;
    el.scrollIntoView({ block: 'start' });
    el.focus({ preventScroll: true });
  }, [opened]);
  const key = sel.touched ? `t:${sel.touched}` : `r:${sel.root}\u0000${sel.path}`;
  useEffect(() => {
    let live = true;
    const where = sel.touched ? { touched: sel.touched } : { root: sel.root, path: sel.path };
    api.file(id, where).then((x) => { if (live) setGot({ ok: x, key }); }, (e) => { if (live) setGot({ error: e, key }); });
    return () => { live = false; };
  }, [id, key, moved, again]);
  // The file as an absolute path, and where it is in one of the session's folders (for its links to other files).
  const abs = sel.touched ?? absIn(sel.root, sel.path);
  const home = sel.touched ? roots.map((r) => ({ root: r.path, rel: relIn(sel.touched, r.path) })).find((x) => x.rel) ?? null : { root: sel.root, rel: sel.path };
  const own = touched.find((f) => (windowsish(f.path) ? slashed(f.path).toLowerCase() === slashed(abs).toLowerCase() : slashed(f.path) === slashed(abs)));
  const f = got?.key === key ? got.ok : null;
  const error = got?.key === key ? got.error : null;
  return html`<div class="ws-file-view" data-file=${abs}>
    <div class="ws-file-head">
      <h3 class="mono ws-file-name" tabindex="-1" ref=${name} translate=${false}>${legible(home?.rel ?? abs)}</h3>
      ${f?.kind && html` <span class="muted">${tOr(`ws.kind.${f.kind}`, f.kind)}</span>`}
      ${Number.isFinite(f?.size) && html` <span class="muted">${count(f.size)} B</span>`}
      ${Number.isFinite(f?.mtime) && html` <span class="muted" title=${clock(f.mtime, true)}>${ago(f.mtime, now)}</span>`}
      <button type="button" class="linkish" onClick=${() => setAgain((x) => x + 1)}>${t('wsv.reload')}</button>
    </div>
    ${f && (f.truncated || n(f.masked?.values) || n(f.masked?.patterns) || n(f.nlink) > 1) ? html`<p class="ws-notes">
      ${f.truncated && html`<span class="flag">${t('ws.truncated', { n: maxKiB })}</span> `}
      ${n(f.masked?.values) > 0 && html`<span class="flag is-hold ws-masked">${t('ws.masked.values', { n: f.masked.values })}</span> `}
      ${n(f.masked?.patterns) > 0 && html`<span class="flag is-hold ws-masked">${t('ws.masked.patterns', { n: f.masked.patterns })}</span> `}
      ${n(f.nlink) > 1 && html`<span class="flag is-alarm">${t('ws.nlink', { n: f.nlink })}</span>`}</p>` : ''}
    ${got?.key !== key && html`<p class="muted">${t('pg.loading')}</p>`}
    ${error && html`<p class="ws-refused" role="alert">${whyOf(error)}</p>`}
    ${f?.kind === 'markdown' && html`<${MarkdownDoc} text=${f.text ?? ''} base=${home?.rel ?? nameOf(abs)} memoryKey=${`ws:${id}:${abs}`} self=${sessionHash(id)}
      open=${home ? (p) => onOpen({ root: home.root, path: p }) : undefined} />`}
    ${f?.kind === 'text' && html`<pre class="ws-text" translate=${false}>${legible(f.text ?? '')}</pre>`}
    ${f?.kind === 'image' && (IMAGE.test(f.dataUrl ?? '') ? html`<img class="ws-image" src=${f.dataUrl} alt=${nameOf(abs)} />` : html`<p class="muted">${t('ws.why.not_text')}</p>`)}
    ${got?.key === key && error?.status !== 403 && html`<${FileEdits} id=${id} path=${own?.path ?? abs} moved=${moved} quiet=${!own} />`}
  </div>`;
}

// ── the folders ─────────────────────────────────────────────────────────────────────────────────

/** One folder of one of the session's directories: its entries, each opened or browsed into, or refused with its reason. */
function Folder({ id, root, path, moved, open, onOpen, onBrowse }) {
  const [got, setGot] = useState(null);
  useEffect(() => {
    let live = true;
    api.list(id, root, path).then((x) => { if (live) setGot({ ok: x, at: `${root}\u0000${path}` }); }, (e) => { if (live) setGot({ error: e, at: `${root}\u0000${path}` }); });
    return () => { live = false; };
  }, [id, root, path, moved]);
  const here = got?.at === `${root}\u0000${path}` ? got : null;
  const child = (name) => (path ? `${path}/${name}` : name);
  return html`<div class="ws-folder">
    <p class="ws-crumbs"><span class="mono" translate=${false}>${legible(path ? `${nameOf(root)}/${path}` : nameOf(root))}</span>
      ${path && html` <button type="button" class="linkish" onClick=${() => onBrowse(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')}>${t('wsv.up')}</button>`}</p>
    ${!here && html`<p class="muted">${t('pg.loading')}</p>`}
    ${here?.error && html`<p class="ws-refused" role="alert">${whyOf(here.error)}</p>`}
    ${here?.ok && !list(here.ok.entries).length && html`<p class="muted">${t('wsv.empty')}</p>`}
    ${here?.ok && html`<ul class="ws-entries">${list(here.ok.entries).map((e) => {
      const p = child(e.name);
      const label = html`<span class="mono" translate=${false}>${legible(e.kind === 'dir' ? `${e.name}/` : e.name)}</span>`;
      const at = open && open.root === root && open.path === p;
      return html`<li key=${e.name} class=${cx('ws-entry', `is-${e.kind}`, e.why && 'is-refused')} data-entry=${e.name}>
        ${e.why ? html`${label} <span class="muted ws-why">${tOr(`ws.why.${e.why}`, e.why)}</span>`
          : e.kind === 'dir' ? html`<button type="button" class="linkish ws-dir" onClick=${() => onBrowse(p)}>${label}</button>${e.heavy ? html` <span class="muted">${t('ws.heavy')}</span>` : ''}`
            : html`<button type="button" class=${cx('linkish', 'ws-open', at && 'is-open')} aria-current=${at ? 'true' : undefined} onClick=${() => onOpen({ root, path: p })}>${label}</button>
              ${e.kind === 'link' && e.target ? html` <span class="muted mono" translate=${false}>→ ${legible(e.target)}</span>` : ''}
              ${e.mask ? html` <span class="flag is-hold">${t('wsv.masked')}</span>` : ''}
              ${Number.isFinite(e.size) ? html` <span class="muted">${count(e.size)} B</span>` : ''}`}
      </li>`;
    })}</ul>`}
    ${here?.ok?.truncated && html`<p class="muted">${t('wsv.listed.cut', { m: list(here.ok.entries).length })}</p>`}
  </div>`;
}

/** The files this session changed, first: each opened as written, wherever it is (a plan in the scratch folder too). */
function Touched({ touched, open, onOpen }) {
  if (!touched.length) return html`<p class="muted">${t('wsv.touched.none')}</p>`;
  return html`<ul class="ws-touched">${touched.slice(0, TOUCHED_SHOWN).map((f) => {
    const at = open?.touched === f.path;
    return html`<li key=${f.path} data-touched=${f.path}>
      <button type="button" class=${cx('linkish', 'ws-open', at && 'is-open')} aria-current=${at ? 'true' : undefined} onClick=${() => onOpen({ touched: f.path })}>
        <span class="mono" translate=${false}>${legible(nameOf(f.path))}</span></button>
      ${f.scratch && html` <span class="flag">${t('ws.scratch')}</span>`}${f.outside && html` <span class="flag">${t('ws.outside')}</span>`}
      <div class="muted ws-where mono" translate=${false}>${legible(dirOf(f.path))}</div>
      <div class="muted">${t('wsv.touched.count', { e: n(f.edits), w: n(f.writes) })}</div>
    </li>`;
  })}
  ${touched.length > TOUCHED_SHOWN && html`<li class="muted">${t('ws.listed', { n: touched.length, m: TOUCHED_SHOWN })}</li>`}</ul>`;
}

/** The viewer: the files the session changed and the folders on one side, the file opened on the other. */
function Viewer({ d, now }) {
  const id = d.id;
  const [ws, setWs] = useState(null);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(() => OPENED.get(id) ?? null);
  const [browse, setBrowse] = useState(() => BROWSED.get(id) ?? null);
  const [opened, setOpened] = useState(0);
  // What moves the viewer to read again: the files the session touched, as the lite detail counts them.
  const moved = JSON.stringify([d.filesTotal ?? 0, list(d.files).map((f) => [f.path, n(f.edits), n(f.writes), f.last ?? null])]);
  useEffect(() => {
    let live = true;
    api.workspace(id).then((x) => { if (live) { setWs(x); setError(null); } }, (e) => { if (live) setError(e); });
    return () => { live = false; };
  }, [id, moved]);
  const roots = list(ws?.roots);
  const projects = roots.filter((r) => r.kind === 'project');
  const touched = list(ws?.touched);
  // The folder shown: the one the human browsed to. None until asked: a directory the transcript names need not be on
  // this disk (another machine's session, the demo), and reading it unasked would be a refusal nobody asked for.
  const folder = browse && projects.some((r) => r.path === browse.root) ? browse : null;
  const onOpen = (sel) => { keep(OPENED, id, sel); setOpen(sel); setOpened((x) => x + 1); };
  const onBrowse = (root, path) => { const b = { root, path }; keep(BROWSED, id, b); setBrowse(b); };
  if (error && !ws) {
    return html`<div class="ws-viewer is-off"><p class="muted ws-off" role="status">${whyOf(error)}</p><${LiteFiles} d=${d} now=${now} /></div>`;
  }
  if (!ws) return html`<p class="muted">${t('pg.loading')}</p>`;
  return html`<div class="ws-viewer">
    <div class="ws-panes">
      <aside class="ws-side">
        <section class="ws-side-touched" aria-label=${t('wsv.touched')}><h3>${t('wsv.touched')}</h3>
          <${Touched} touched=${touched} open=${open} onOpen=${onOpen} /></section>
        <section class="ws-side-tree" aria-label=${t('wsv.tree')}><h3>${t('wsv.tree')}</h3>
          ${projects.length > 1 && html`<label class="ws-root-pick">${t('wsv.root.pick')} <select value=${folder?.root ?? projects[0].path} onChange=${(e) => onBrowse(e.target.value, '')}>
            ${projects.map((r) => html`<option value=${r.path}>${legibleText(r.path)}</option>`)}</select></label>`}
          ${roots.filter((r) => r.kind !== 'project').map((r) => html`<p class="muted ws-root-note" key=${r.path}><span class="mono" translate=${false}>${legible(r.path)}</span> — ${tOr(`ws.root.${r.kind}`, r.kind)}</p>`)}
          ${!folder && projects.length > 0 && html`<button type="button" class="linkish ws-browse" onClick=${() => onBrowse(projects[0].path, '')}>${t('wsv.browse')}
            <span class="mono muted" translate=${false}>${legible(nameOf(projects[0].path))}</span></button>`}
          ${folder && html`<${Folder} id=${id} root=${folder.root} path=${folder.path} moved=${moved} open=${open} onOpen=${onOpen} onBrowse=${(p) => onBrowse(folder.root, p)} />`}
        </section>
      </aside>
      <section class="ws-main">
        ${open ? html`<${FileView} id=${id} sel=${open} roots=${projects} touched=${touched} moved=${moved} maxKiB=${ws.maxFileKiB ?? 1024} now=${now} onOpen=${onOpen} opened=${opened} />`
          : html`<p class="muted ws-pick">${t('wsv.pick')}</p>`}
      </section>
    </div>
    <details class="ws-all"><summary>${t('wsv.all', { n: d.filesTotal ?? list(d.files).length })}</summary><${LiteFiles} d=${d} now=${now} /></details>
  </div>`;
}

/**
 * The Workspace tab. In a snapshot, the list of files the lite detail carries, and a word that the viewer is not there.
 * @param {{d:object, now:number}} props d: the lite detail (files: the top fifty, filesTotal: how many there are)
 */
export function WorkspaceTab({ d, now }) {
  if (isSnapshot) return html`<div class="ws-viewer is-snapshot"><p class="muted">${t('wsv.snapshot')}</p><${LiteFiles} d=${d} now=${now} /></div>`;
  return html`<${Viewer} key=${d.id} d=${d} now=${now} />`;
}
