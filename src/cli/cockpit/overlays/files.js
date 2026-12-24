// `w`: the files the focused session and its subagents changed — those its count counts (counts.files), a row each, and its
// scratch files — and which of them were edited after its last passing check. Which checks stand is evidence.js's rule
// (standingPasses, isAfter) — the one the state word in the header is made of: each category's latest run that decides, a
// subagent's included, and an edit is checked when one of them passed after it. When the session last edited a file is
// read from the story's edit steps, and the window says so: a step keeps at most 40 items (story.js), so a step after the
// check that held more may hide a file, and the files' own last line moves on a read too, so it does not say when. A file
// the session's own list has no row for takes the line the count keeps (filesOwn), and what a subagent changed the time it
// changed it (filesByAgents). A scratch file (session.js changesProject) changes nothing a check verified, as the evidence
// counts it. A counted file's whole path is the count's; a scratch file's is made absolute against the directory the
// session was in when it edited the file (the story item's `cwd`), not the one it is in now, or, past the items its step
// kept, against its step's (placer); one under "~/" is a home folder's, which no directory places. A path in the session's
// tree is a link (OSC 8, where the terminal takes them) to that absolute file:// URL, every segment encoded, a drive letter
// kept on Windows — none for a network or device path, a path outside the tree, or a file of a type the opener runs on
// open: Windows' (and a possible 8.3 short name) where Windows opens it, macOS's or Linux's elsewhere, where a file inside a
// bundle below the tree is none either (linkFor). `c` copies the absolute path as shown, linked or not — never a path with
// a control character in it, which a paste would run as more than one line — and says what it copied, that "~" is the home
// folder in one under "~/" and that any other no directory places is relative (both are copied as shown), and to quote
// one that holds a character a shell reads, after its "~/"; where the row is short, by what a paste risks (fitNotes).
import path from 'node:path';
import { t } from '../../../../web/js/i18n.js';
import { ago, evidenceLabel } from '../../../../web/js/words.js';
import { fileKeyOf, isAfter, standingPasses } from '../../../core/evidence.js';
import { insideDir, isNetworkPath } from '../../../core/pathpolicy.js';
import { changesProject } from '../../../core/session.js';
import { relPath } from '../../../core/text.js';
import { wrap } from '../../brief.js';
import { safe } from '../../term.js';
import { createList, fitNotes, messageNotes, loader, refusal, letter } from './frame.js';

const list = (v) => (Array.isArray(v) ? v : []);
const firstLine = (text) => String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
const isWin = (p) => /^[A-Za-z]:([\\/]|$)/.test(p) || /^\\\\/.test(p);
const enc = (segments) => segments.filter((s) => s !== '').map(encodeURIComponent).join('/');

/**
 * The path made absolute against `base` (the directory the session works in), in its own platform's form. The session model
 * keeps a share's path with "/": "//host/share/…" is a share where `base` is on Windows, and "/host/share/…" elsewhere.
 */
export function absoluteOf(p, base) {
  const s = String(p ?? '');
  if (!s) return null;
  if (isWin(s) || (isNetworkPath(s) && isWin(String(base ?? '')))) return path.win32.normalize(s);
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

// What Windows runs when a link to it is opened: PATHEXT, the types Explorer runs on open, and what common installs add
// (Git for Windows runs .sh, the Python launcher .py/.pyw/.pyz); and the handlers Windows itself ships that run code or
// reach a host on open (HTML Help, Remote Desktop, themes, libraries and search connectors, the troubleshooter, app
// packages and their installer, pinned sites) — and .xll, which Excel loads. A type another installed program registers
// is not known here: what is safe to open is decided by the programs installed, so the list refuses, it does not allow.
const EXEC = new Set(['bat', 'cmd', 'exe', 'com', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msi', 'msp', 'msc', 'lnk', 'scr', 'hta', 'cpl',
  'pif', 'reg', 'inf', 'scf', 'url', 'application', 'appref-ms', 'settingcontent-ms', 'jar', 'sh', 'py', 'pyw', 'pyz',
  'chm', 'rdp', 'theme', 'themepack', 'deskthemepack', 'library-ms', 'searchconnector-ms', 'search-ms', 'diagcab', 'msix', 'msixbundle', 'appx', 'appxbundle',
  'appinstaller', 'website', 'xll']);
// What the system's own opener runs, or hands to a program that runs it, where the terminal opens a link with it (macOS
// `open`, Linux `xdg-open`): Terminal.app's commands and settings, apps, Automator workflows and actions, Finder's
// location files, desktop entries, installer packages, AppleScripts — and .sh, refused everywhere.
const OPENER = new Set(['command', 'terminal', 'tool', 'app', 'workflow', 'action', 'fileloc', 'webloc', 'inetloc', 'desktop', 'pkg', 'mpkg', 'scpt', 'scptd',
  'applescript', 'sh']);
// Of those, the ones that are a directory the opener runs as one, a macOS bundle: an app, an Automator workflow or action,
// a script bundle, an installer package. A file inside one is a link to the bundle's code, so a directory of these types
// below the tree takes the link away; a directory of any other type opens nothing — the file inside opens by its own.
const BUNDLE = new Set(['app', 'workflow', 'action', 'scptd', 'pkg', 'mpkg']);
/**
 * The type of a name as its opener reads it: after its last dot, a name that starts with one included (".js" is a js).
 * A name with no dot has none, so an executable without one ("scripts/setup" after chmod +x) is linked: the mode bit is
 * not in the text, and reading it is I/O per row (D54's accepted limit).
 */
const extOf = (name) => { const at = name.lastIndexOf('.'); return at >= 0 ? name.slice(at + 1).toLowerCase() : ''; };
/** A component Windows may resolve as an 8.3 short name ("SCRIPT~1.APP"): it names a file of any type, so its own type says nothing. */
const shortName = (part) => /~\d/.test(part);
/**
 * The components of the path a link names, as the opener gets them: the segments of fileUrl()'s URL — so a trailing
 * separator or "." is gone, as it is from the link — split again at a backslash where Windows opens it, where a "."
 * then found ("x.bat\.") names the component before it, as Windows reads it (insideDir has refused a "..").
 */
const linkedParts = (url, windows) => url.replace(/^file:\/\/[^/]*\//, '').split('/').map(decodeURIComponent)
  .flatMap((s) => (windows ? s.split('\\') : [s])).filter((s) => s !== '' && s !== '.');

/**
 * The link for a file the session changed, or null. The path is the session's choice and opening a link hands it to the
 * OS, so it is judged as text before it is a link: inside the session's tree (`tree`, the directory it started in) by
 * insideDir — never a network or device spelling, "..", a root or the tree itself, a Windows path with its case folded
 * and by Win32's rules — and then by what the opener does with it, read from the components of the path the link names
 * (fileUrl drops a trailing separator or ".") below the tree: the tree's own are the human's, not the session's choice.
 * Where Windows opens the link (`windows`: the cockpit runs on Windows or in WSL) or the path is a Windows one, that is
 * Windows' rule: the file is not of a type Windows runs on open (EXEC) and is not named by what may be an 8.3 short name;
 * a directory is not judged, since Windows opens a file inside "x.chm\" by the file's own type. Elsewhere it is the
 * system opener's: the file is not of a type it runs (OPENER), and no directory below the tree is a bundle it runs as
 * one (BUNDLE), so a file inside "Tool.app/…" is no link either.
 * @param {string|null} abs @param {string|null} tree @param {{windows?:boolean}} [o] @returns {string|null}
 */
export function linkFor(abs, tree, { windows = false } = {}) {
  if (typeof abs !== 'string' || !abs || typeof tree !== 'string' || isNetworkPath(abs)) return null;
  if (!insideDir(abs, [tree], { win: windows })) return null;
  const url = fileUrl(abs);
  const home = fileUrl(tree);
  if (!url || !home) return null;
  const win = windows || isWin(abs);
  const below = linkedParts(url, win).slice(linkedParts(home, win).length);
  const file = below.pop();
  if (file === undefined) return null;
  if (win) return EXEC.has(extOf(file)) || shortName(file) ? null : url;
  return OPENER.has(extOf(file)) || below.some((dir) => BUNDLE.has(extOf(dir))) ? null : url;
}

/** The path as the story's items name it, relative to the session's directory. */
function relOf(p, base) {
  const s = String(p ?? '');
  if (!base || !s) return s;
  const b = String(base).replace(/[\\/]+$/, '');
  return s.startsWith(`${b}/`) || s.startsWith(`${b}\\`) ? s.slice(b.length + 1) : s;
}

const dirOf = (x) => (typeof x?.cwd === 'string' && x.cwd ? x.cwd : null);   // the directory an edit item or step carries

/**
 * Where a file the story kept no item of was edited: the directory of its step. A file's path is relative to the
 * directory the session was in when it touched it, and an edit step carries the one its calls were made in (story.js).
 * Which step held the file is not kept; but when every edit step was made in one directory, that is it; otherwise it is
 * the one step whose lines hold the file's last touch (`lastLine`), when that is an edit step — a read since, a step
 * that shares those lines or one made in two directories leaves the file unplaced (null).
 * The steps are put in the order of the line they start on; `reach` is the furthest line any step up to there ends on, so
 * a second step that holds a line is seen without a scan: each file is placed in log time.
 * @returns {(f:{lastLine?:number}) => string|null}
 */
function placer(story) {
  const steps = [];
  for (const turn of list(story?.turns)) for (const p of list(turn.phases)) for (const step of list(p.steps)) if (Number.isFinite(step.from) && Number.isFinite(step.to)) steps.push(step);
  const dirs = new Set(steps.filter((step) => step.cls === 'edit').map(dirOf));
  if (dirs.size <= 1) { const [only = null] = dirs; return () => only; }
  steps.sort((a, b) => a.from - b.from);
  const reach = [];
  for (const step of steps) reach.push(Math.max(reach.at(-1) ?? -Infinity, step.to));
  return (f) => {
    const line = f?.lastLine;
    if (!Number.isFinite(line)) return null;
    let lo = 0;
    let hi = steps.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (steps[mid].from <= line) lo = mid + 1; else hi = mid; }
    const step = steps[lo - 1];
    if (!step || step.to < line || (lo > 1 && reach[lo - 2] >= line)) return null;   // no step holds it, or not one alone
    return step.cls === 'edit' ? dirOf(step) : null;
  };
}

/** Is it written as a path in the writer's home directory? "~name/a.md" is not taken for one (as store/workspace.js). */
const underHome = (p) => /^~[\\/]/.test(p);

/** The rows of the detail's list `rows` (filesOwn, filesByAgents), each under the key its file is counted by. */
const byKey = (rows, cwd) => new Map(list(rows).map((f) => [fileKeyOf(f.abs, cwd), f]));

/**
 * The files and their marks: a row for each file the session's count counts (`filesOwn`, `filesByAgents`), and one for
 * each scratch file. The session's own list (`files`) comes first: two rows of one file, spelled from two directories,
 * are one here, the one it edited last. A counted file with no row there — a second file of the same relative path, or
 * one only a subagent changed (`byAgents`) — follows. The edits and writes of a counted file are the count's, its
 * subagents' added.
 *
 * `pass` is the latest check that stands as passed (evidence.js standingPasses: each category's latest run that decides,
 * a subagent's included); a file is edited after it when its last edit is after every one that stands — isAfter, the rule
 * the evidence state uses —, the session's own or a subagent's, which only its time places. The session's own is the
 * file's latest item in the story's edit steps, with the directory the session was in then (`cwd`), or, where its list
 * holds no such edit, the count's last line. `abs` is the count's whole path; for a file it does not count, the path made
 * absolute against that directory — for one past the items a step keeps, the directory of its step (placer) — or null when
 * it is relative and no directory places it, or is under "~/". `missed` counts the edit steps after the check that held
 * more items than were kept.
 */
export function editsAfterCheck(d, o = {}) {
  const base = d?.resume?.cwd ?? d?.cwd ?? null;
  const passes = standingPasses(list(d?.evidenceDetail?.runs));
  const pass = passes.at(-1) ?? null;
  const checked = (change) => passes.some((run) => !isAfter(change, run));
  const lastEdit = new Map();
  let missed = 0;
  let place = null;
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
  const own = byKey(d?.filesOwn, d?.cwd);
  const theirs = byKey(d?.filesByAgents, d?.cwd);
  const rows = new Map();                                  // the key a file is counted by → its row
  for (const f of list(d?.files)) {
    if (!((f.edits ?? 0) + (f.writes ?? 0) > 0)) continue;
    const item = lastEdit.get(relOf(f.path, base)) ?? null;
    const where = item ? dirOf(item) : typeof f.editCwd === 'string' && f.editCwd ? f.editCwd : (place ??= placer(d?.story))(f);
    const written = item ? item.detail : f.path;
    const joined = absoluteOf(written, where);
    const scratch = !!item && !changesProject({ cwd: d?.cwd ?? null, cwdNow: where }, joined ?? String(item.detail));
    // A name that begins with "~" is a home folder's as it was written, and one in this directory cut short: whichever is
    // counted. One under "~/" that neither count holds is the home folder's.
    const keys = [fileKeyOf(written, where), fileKeyOf(joined)];
    const counted = keys.find((k) => own.has(k) || theirs.has(k));
    const abs = counted === undefined && underHome(written) ? null : joined;
    const key = counted ?? (abs && keys[1]) ?? keys[0];
    const same = rows.get(key);
    const row = { f, item, abs, scratch };
    if (!same) { rows.set(key, row); continue; }
    const kept = (item?.l ?? -1) > (same.item?.l ?? -1) ? row : same;
    const sum = (what) => (f[what] ?? 0) + (same.f[what] ?? 0);
    rows.set(key, { ...kept, f: { ...kept.f, edits: sum('edits'), writes: sum('writes'), reads: sum('reads') } });
  }
  for (const [key, c] of own) if (!rows.has(key)) rows.set(key, { f: { path: relPath(c.abs, base), edits: 0, writes: 0, reads: 0 }, added: true });
  for (const [key, c] of theirs) if (!rows.has(key)) rows.set(key, { f: { path: relPath(c.abs, base), edits: 0, writes: 0, reads: 0, byAgents: true }, added: true });
  const files = [...rows].map(([key, { f, item = null, abs = null, scratch = false, added = false }]) => {
    const mine = own.get(key) ?? null;
    const delegated = theirs.get(key) ?? null;
    const counted = mine ?? delegated;
    const whole = counted ? absoluteOf(counted.abs, null) : abs;
    // An edit of a counted file made as scratch, from another directory, is none a check verifies: the count's last one is.
    const last = item && !(counted && scratch) ? { l: item.l, t: item.t ?? null } : mine && (item || added) ? { l: mine.line, t: mine.last } : null;
    const after = [last, delegated && { l: null, t: delegated.last }].some((change) => change && !checked(change));
    const mark = scratch && !counted ? 'scratch' : !pass ? 'unchecked' : after ? 'after' : !item && !added ? 'unknown' : 'before';
    const changed = (what) => ((mine ?? f)[what] ?? 0) + (delegated?.[what] ?? 0);
    return { ...f, edits: changed('edits'), writes: changed('writes'), mark, lastEdit: last?.l ?? null, abs: whole, link: whole ? linkFor(whole, d?.cwd ?? null, o) : null };
  });
  const RANK = { after: 0, unknown: 1, unchecked: 2, before: 3, scratch: 4 };
  files.sort((a, b) => RANK[a.mark] - RANK[b.mark]);
  return { pass, files, missed, base };
}

const MARK = { after: ['yellow', '✗'], before: ['green', '✓'], unchecked: ['yellow', '·'], unknown: ['dim', '?'], scratch: ['dim', '–'] };
/** A message's words before its first " — ", and after it: the note, and the note that follows it. */
const notesOf = (s) => { const at = s.indexOf(' — '); return at < 0 ? [s, ''] : [s.slice(0, at), s.slice(at + 3)]; };
/** A character a shell reads as more than itself (expansion, quoting, globbing, a separator, history), or whitespace. */
const SHELL_READS = /[$`;|&<>()*?[\]{}!'"\\\s]/;

/** What names a row: the whole path, since two files can have one relative path. */
const idOf = (f) => f.abs ?? f.path;

export function createFiles(ctx) {
  const sid = ctx.focus();
  const view = createList();
  let note = null;                       // what the last key did: notes ranked by what a paste risks, fitted when drawn (fitNotes)
  let shown = new Map();                 // a row's id → the file as last drawn: what `c` copies
  const d = loader(ctx, () => (sid ? ctx.port.detail(sid) : null));
  d.load();

  function bodyOf(cols) {
    const { pass, files, missed } = editsAfterCheck(d.value, { windows: !!ctx.windows });
    shown = new Map(files.map((f) => [idOf(f), f]));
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
      body.push({ id: idOf(f), pieces: [[style, `${glyph} `], ['', String(f.path), f.link], [style, ` · ${t(`ov.fi.${f.mark}`)}`],
        ...(f.byAgents ? [['dim', ` · ${t('ov.fi.byAgent')}`]] : []),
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
      return view.layout({ cols, rows, head, body, note: note && fitNotes(note, Math.max(1, Math.floor(Number(cols) || 80) - 1)), keys: t('ov.fi.keys') });
    },
    key(k) {
      note = null;
      if (letter(k) === 'c' && view.selected) {
        const f = shown.get(view.selected);
        const text = f?.abs ?? String(view.selected);
        // A line break in a path would paste as a second command line; no control character is put on the clipboard. The
        // path goes as shown, unquoted — no one quoting suits every shell — and one a shell would read as more than a name
        // says so. The notes stand as: what was copied — that a relative path is relative, or what "~" is · to quote it —
        // why. Where the row is short they give way by what a paste risks (fitNotes): what the path is first, cut at a
        // word; then the quote note, whole or not at all; what was copied last. The quote's reason goes only with it, after
        // it: whole wherever it fits in the room the three above leave, else not at all.
        if (safe(text) !== text) note = messageNotes('red', t('ov.fi.copyControl'));
        else if (ctx.copy?.(text) === false) note = messageNotes('red', t('ck.copy.failed'));
        else {
          const home = !f?.abs && underHome(text);
          const [copied, kind] = notesOf(t(f?.abs ? 'ov.fi.copied' : home ? 'ov.fi.copiedHome' : 'ov.fi.copiedAsShown'));
          note = [{ style: 'green', text: copied, rank: 1 }];
          if (kind) note.push({ style: 'green', text: kind, joint: ' — ', rank: 3, cut: 'words' });
          if (SHELL_READS.test(text)) {
            const [quote, why] = notesOf(t(home ? 'ov.fi.quoteHome' : 'ov.fi.quote'));
            note.push({ style: 'yellow', text: quote, joint: ' · ', rank: 2 });
            if (why) note.push({ style: 'yellow', text: why, joint: ' — ', rank: 4, needs: note.length - 1 });
          }
        }
        return true;
      }
      return view.key(k);
    },
    refresh() { if (sid) d.load(); },
  };
}
