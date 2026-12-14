#!/usr/bin/env node
// Brings the dj-assets materials into the tower: the bridge of a dj theme (dist/bridges/centaur-tower/<theme>.css) as
// web/dj/theme.css, which web/index.html links right after styles.css; always the terminal's materials (D99) under
// web/dj/terminal/ — the 16 colours of each scheme (ansi.json), the Windows Terminal fragment of the four schemes
// (dj-assets.json) and the one-line faces (faces.json); and with --faces the session-face kit (dist/public/: cast.js,
// cast.css, cast.json, README.md, every <character>/bust/*.png and marks/*.png) under web/cast/ at the same paths.
// Only from a clean git checkout, so that the commit it records is what was copied. It writes
// web/dj/SOURCE.json: the commit, the version of CHANGELOG.md's first versioned heading, the theme, whether faces came,
// and each file's sha256 (test/unit/dj-vendor.test.js holds the files to it). A file under web/cast/ or web/dj/ it did
// not copy goes, except the tower's own web/dj/README.md. The bridge must set only colour tokens in the tower's three
// root blocks (themeProblems), or nothing is written. Same author, same licence: web/dj/README.md.
// Usage: node scripts/dj-sync.js <dj-assets checkout> [--theme mosi|jjok] [--faces]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const THEMES = ['mosi', 'jjok'];
const BRIDGE = (theme) => `dist/bridges/centaur-tower/${theme}.css`;
const THEME_TO = 'web/dj/theme.css';
const SOURCE_TO = 'web/dj/SOURCE.json';
/** What the tower wrote itself under the synced folders: never removed. */
const OWN = new Set(['web/dj/README.md', SOURCE_TO]);
const SYNCED = ['web/dj', 'web/cast'];
/** The terminal's materials (D99): with every sync, whatever the theme and --faces say. */
const TERMINAL = [
  ['dist/terminal/ansi.json', 'web/dj/terminal/ansi.json'],
  ['dist/terminal/windows-terminal/dj-assets.json', 'web/dj/terminal/dj-assets.json'],
  ['dist/terminal/faces.json', 'web/dj/terminal/faces.json'],
];
const PUBLIC = 'dist/public';
const KIT = ['README.md', 'cast.css', 'cast.js', 'cast.json'];
const TEXT = /\.(css|js|mjs|json|md|txt|svg|html)$/i;
export const HASH = 'sha256 of each file; a text file (.css .js .mjs .json .md .txt .svg .html) is hashed with CRLF read as LF';
// The tower's three blocks of colour tokens (web/styles.css), as the bridge must name them, with each one's colour scheme.
const BLOCKS = new Map([
  [':root', 'light'],
  ['@media (prefers-color-scheme: dark) :root:not([data-theme="light"])', 'dark'],
  [':root[data-theme="dark"]', 'dark'],
]);
const BLOCK_NAMES = ':root, :root:not([data-theme="light"]) under @media (prefers-color-scheme: dark) and :root[data-theme="dark"]';

const posix = (p) => p.split(path.sep).join('/');
const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** Whether `p` itself is a directory, a symbolic link (or a Windows junction) not followed: what a sync walks in the tower. */
const isOwnDir = (p) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** The version CHANGELOG.md's first heading that names one says (`## v0.6.2 — …` → 'v0.6.2'), as written; null if none does. */
export function versionOf(changelog) {
  for (const line of changelog.split(/\r?\n/)) {
    const m = /^#{1,6}\s.*?(?<![\w.])(v?\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** A file's sha256: a text file's (by its extension) with CRLF read as LF, as a Windows checkout of it has; other files' bytes as they are. */
export function hashOf(rel, body) {
  const bytes = TEXT.test(rel) ? Buffer.from(body.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') : body;
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * What a sync copies from the checkout `dj`, in order: the bridge first, then the terminal's three materials, then with
 * faces the kit's files by their path.
 * @param {string} dj @param {{theme:string, faces:boolean}} o
 * @returns {{from:string, to:string}[]} paths from the checkout and from the tower, with forward slashes
 */
export function planOf(dj, { theme, faces }) {
  if (!THEMES.includes(theme)) throw new Error(`theme "${theme}": the bridges for the tower are ${THEMES.join(', ')}`);
  const plan = [{ from: BRIDGE(theme), to: THEME_TO }, ...TERMINAL.map(([from, to]) => ({ from, to }))];
  if (!faces) return plan;
  const kit = KIT.map((name) => `${PUBLIC}/${name}`);
  const pictures = (dir) => (isDir(path.join(dj, dir)) ? fs.readdirSync(path.join(dj, dir)).filter((n) => n.endsWith('.png') && isFile(path.join(dj, dir, n))).map((n) => `${dir}/${n}`) : []);
  const top = isDir(path.join(dj, PUBLIC)) ? fs.readdirSync(path.join(dj, PUBLIC), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
  const busts = top.filter((n) => n !== 'marks').flatMap((n) => pictures(`${PUBLIC}/${n}/bust`));
  const marks = pictures(`${PUBLIC}/marks`);
  const faced = [...kit, ...busts, ...marks].map((from) => ({ from, to: `web/cast/${from.slice(PUBLIC.length + 1)}` }));
  return [...plan, ...faced.sort((a, b) => byPath(a.to, b.to))];
}

/**
 * The rules of a stylesheet with no nesting but @media: { ctx (the @media around it, or ''), sel, decls [[prop, value]] },
 * and what stands outside any rule. Throws on braces or quotes left open.
 */
function cssRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const rules = [];
  const stray = [];
  const stack = [];
  let from = 0;
  let quote = null;
  const squash = (s) => s.replace(/\s+/g, ' ').trim();
  const statements = (chunk) => {
    const parts = chunk.split(';');
    for (const s of parts.slice(0, -1)) if (squash(s)) stray.push(squash(s));
    return squash(parts.at(-1));
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === '\\') i += 1; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === '\'') { quote = c; continue; }
    if (c === '{') {
      if (stack.length && !stack.at(-1).startsWith('@')) throw new Error('a rule inside a rule');
      stack.push(statements(text.slice(from, i)));
      from = i + 1;
    } else if (c === '}') {
      if (!stack.length) throw new Error('a closing brace with nothing open');
      const head = stack.pop();
      if (head.startsWith('@')) { if (squash(text.slice(from, i))) stray.push(squash(text.slice(from, i))); } else {
        const decls = [];
        for (const part of text.slice(from, i).split(';')) {
          const m = /^\s*([-\w]+)\s*:([\s\S]*)$/.exec(part);
          if (m) decls.push([m[1].toLowerCase(), squash(m[2])]);
          else if (squash(part)) stray.push(squash(part));
        }
        rules.push({ ctx: stack.join(' '), sel: head, decls });
      }
      from = i + 1;
    }
  }
  if (stack.length || quote) throw new Error('a brace or a quote is left open');
  if (squash(text.slice(from))) stray.push(squash(text.slice(from)));
  return { rules, stray };
}

/**
 * What a bridge does besides setting the tower's colour tokens: a declaration outside the three root blocks, a property in
 * them that is not a custom one (color-scheme is, as long as it is the block's own), anything outside a rule. The bridge is
 * a palette, and the tower's own sheets keep the layout (test/unit/dj-vendor.test.js holds web/dj/theme.css to the same).
 * @param {string} css @returns {string[]} empty when it only sets tokens
 */
export function themeProblems(css) {
  let read;
  try { read = cssRules(css); } catch (e) { return [`theme.css does not read as CSS: ${e.message}`]; }
  const out = read.stray.map((s) => `"${s.slice(0, 60)}" stands outside a rule's declarations`);
  for (const { ctx, sel, decls } of read.rules) {
    const where = `${ctx ? `${ctx} ` : ''}${sel.replace(/\s*,\s*/g, ', ')}`;
    const scheme = BLOCKS.get(where);
    for (const [prop, value] of decls) {
      if (!scheme) out.push(`${where} sets ${prop}: only ${BLOCK_NAMES} may`);
      else if (prop === 'color-scheme' && value !== scheme) out.push(`${where} sets color-scheme: ${value}: only custom properties, and color-scheme as the block's own`);
      else if (!prop.startsWith('--') && prop !== 'color-scheme') out.push(`${where} sets ${prop}: only custom properties, and color-scheme as the block's own`);
    }
  }
  return out;
}

/** The commit a git checkout is at and what `git status --porcelain` lists. Throws when `dj` is not the top of a checkout. */
export function djState(dj) {
  const git = (...args) => spawnSync('git', ['-C', dj, ...args], { encoding: 'utf8' });
  const top = git('rev-parse', '--show-toplevel');
  if (top.error || top.status !== 0) throw new Error(`${dj} is not a git checkout (git: ${top.error?.message ?? top.stderr.trim()})`);
  const same = (a, b) => { try { return path.relative(fs.realpathSync.native(a), fs.realpathSync.native(b)) === ''; } catch { return false; } };
  if (!same(top.stdout.trim(), dj)) throw new Error(`${dj} is inside the git checkout ${top.stdout.trim()}: name the checkout itself`);
  const head = git('rev-parse', 'HEAD');
  const status = git('status', '--porcelain');
  if (head.status !== 0 || status.status !== 0) throw new Error(`git could not read ${dj}: ${(head.stderr || status.stderr).trim()}`);
  return { commit: head.stdout.trim(), dirty: status.stdout.split(/\r?\n/).filter(Boolean) };
}

/** Every file under `dir` (a path from `root`), by its path from `root`. Links are not followed (linksIn refuses them first). */
const filesUnder = (root, dir) => {
  const walk = (p) => (isOwnDir(p) ? fs.readdirSync(p).flatMap((n) => walk(path.join(p, n))) : [posix(path.relative(root, p))]);
  return isOwnDir(path.join(root, dir)) ? walk(path.join(root, dir)) : [];
};
/**
 * The symbolic links (junctions too) a sync would write or remove through: web, web/dj and web/cast themselves, and
 * anything under the last two. A sync writes and removes only the tower's own files, so one link refuses it.
 */
export function linksIn(root) {
  const out = ['web', ...SYNCED].filter((dir) => isLink(path.join(root, dir)));
  const walk = (p) => {
    for (const n of fs.readdirSync(p)) {
      const q = path.join(p, n);
      if (isLink(q)) out.push(posix(path.relative(root, q)));
      else if (isOwnDir(q)) walk(q);
    }
  };
  for (const dir of SYNCED) if (!out.includes(dir) && !out.includes('web') && isOwnDir(path.join(root, dir))) walk(path.join(root, dir));
  return out.sort(byPath);
}
/** Removes the folders left empty under `dir`, `dir` too. */
const prune = (p) => {
  if (!isOwnDir(p)) return;
  for (const n of fs.readdirSync(p)) prune(path.join(p, n));
  if (!fs.readdirSync(p).length) fs.rmdirSync(p);
};

/**
 * Copies what planOf lists from the checkout `dj` into the tower at `root`, removes what an earlier sync left that is no
 * longer listed, and writes web/dj/SOURCE.json. Everything is read and checked before anything is written: a dirty
 * checkout, an unknown theme, a missing file, a bridge that does more than set tokens or a CHANGELOG with no version
 * throws and leaves the tower as it was.
 * @param {{dj:string, root:string, theme?:string, faces?:boolean, state?:{commit:string, dirty:string[]}}} o state: djState(dj) unless given
 * @returns {{written:string[], removed:string[], source:object}}
 */
export function sync({ dj, root, theme = 'mosi', faces = false, state = undefined }) {
  const { commit, dirty } = state ?? djState(dj);
  if (dirty.length) {
    throw new Error(`the dj-assets checkout ${dj} is not clean (git status --porcelain): ${dirty.slice(0, 5).join('; ')}${dirty.length > 5 ? `; and ${dirty.length - 5} more` : ''}. Commit or set the changes aside first, so that the commit SOURCE.json records is what was copied`);
  }
  const changelog = path.join(dj, 'CHANGELOG.md');
  const version = isFile(changelog) ? versionOf(fs.readFileSync(changelog, 'utf8')) : null;
  if (!version) throw new Error(`${posix(path.join(dj, 'CHANGELOG.md'))} names no version in a heading: SOURCE.json records it`);
  const plan = planOf(dj, { theme, faces }).map((p) => {
    if (isLink(path.join(dj, p.from))) throw new Error(`${p.from} in the checkout ${dj} is a symbolic link: the sync copies only files the commit holds`);
    if (!isFile(path.join(dj, p.from))) throw new Error(`${p.from} is not in the checkout ${dj}`);
    return { ...p, body: fs.readFileSync(path.join(dj, p.from)) };
  });
  const problems = themeProblems(plan[0].body.toString('utf8'));
  if (problems.length) throw new Error(`${plan[0].from} does more than set the tower's colour tokens, and the tower links it after its own sheet:\n  ${problems.join('\n  ')}`);
  const links = linksIn(root);
  if (links.length) throw new Error(`a symbolic link stands where the sync writes and removes: ${links.join(', ')}. The sync touches only the tower's own files: make these real folders or files first`);

  // A new file renamed over the old one: a hard link at the old name keeps the file it shares.
  const put = (to, body) => {
    const at = path.join(root, to);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(`${at}.dj-sync`, body);
    fs.renameSync(`${at}.dj-sync`, at);
  };
  for (const { to, body } of plan) put(to, body);
  const keep = new Set([...plan.map((p) => p.to), ...OWN]);
  const removed = SYNCED.flatMap((dir) => filesUnder(root, dir)).filter((f) => !keep.has(f)).sort(byPath);
  for (const f of removed) fs.rmSync(path.join(root, f));
  for (const dir of SYNCED) prune(path.join(root, dir));
  const source = {
    from: 'dj-assets', commit, version, theme, faces, hash: HASH,
    files: Object.fromEntries(plan.map((p) => [p.to, hashOf(p.to, p.body)]).sort(([a], [b]) => byPath(a, b))),
  };
  put(SOURCE_TO, `${JSON.stringify(source, null, 2)}\n`);
  return { written: plan.map((p) => p.to), removed, source };
}

const USAGE = `Usage: node scripts/dj-sync.js <dj-assets checkout> [--theme mosi|jjok] [--faces]
  Copies the dj theme's bridge to web/dj/theme.css (default theme: mosi), the terminal's colours, Windows Terminal
  fragment and one-line faces to web/dj/terminal/ and, with --faces, the session-face kit to web/cast/, from a clean
  checkout, and records the commit, version and hashes in web/dj/SOURCE.json.`;

/** The command line: { dj, theme, faces, help, wrong } (wrong: what it does not take). */
function parseArgs(argv) {
  const out = { dj: null, theme: 'mosi', faces: false, help: false, wrong: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--faces') out.faces = true;
    else if (a === '--theme') { if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) out.theme = argv[++i]; else out.wrong.push('--theme with no name'); }
    else if (a.startsWith('--theme=')) out.theme = a.slice('--theme='.length);
    else if (a === '-h' || a === '--help') out.help = true;
    else if (a.startsWith('-')) out.wrong.push(a);
    else if (out.dj === null) out.dj = a;
    else out.wrong.push(a);
  }
  return out;
}

// Run as a script, by whatever path (one through a link to the checkout names this file too).
const realFile = (p) => { try { return fs.statSync(p).isFile() ? fs.realpathSync(p) : null; } catch { return null; } };
const ran = process.argv[1] && (realFile(process.argv[1]) ?? realFile(`${process.argv[1]}.js`));
if (ran && ran === realFile(fileURLToPath(import.meta.url))) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
  } else if (args.wrong.length || !args.dj) {
    console.error(`${args.wrong.length ? `not taken: ${args.wrong.join(' ')}\n` : ''}${USAGE}`);
    process.exitCode = 2;
  } else if (!isFile(path.join(root, 'web', 'styles.css'))) {
    console.error(`${root} is not a Centaur Tower checkout (no web/styles.css)`);
    process.exitCode = 1;
  } else {
    try {
      const dj = path.resolve(args.dj);
      const { written, removed, source } = sync({ dj, root, theme: args.theme, faces: args.faces });
      console.log(`dj-assets ${source.commit.slice(0, 7)} ${source.version} · theme ${source.theme} · faces ${source.faces ? 'on' : 'off'}`);
      console.log(`  ${THEME_TO}  ← ${BRIDGE(source.theme)}`);
      for (const [from, to] of TERMINAL) console.log(`  ${to}  ← ${from}`);
      const cast = written.filter((f) => f.startsWith('web/cast/'));
      if (cast.length) console.log(`  web/cast/  ← ${PUBLIC}/ (${cast.length} files)`);
      if (removed.length) console.log(`  removed, no longer listed: ${removed.length > 10 ? `${removed.slice(0, 10).join(', ')} and ${removed.length - 10} more` : removed.join(', ')}`);
      console.log(`  ${SOURCE_TO}  (${written.length} file${written.length === 1 ? '' : 's'})`);
      console.log('Then: npm run check (test/unit/dj-vendor.test.js compares the files with SOURCE.json).');
    } catch (e) {
      console.error(`dj-sync: ${e.message}`);
      process.exitCode = 1;
    }
  }
}
