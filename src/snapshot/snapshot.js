// `centaur snapshot`: the tower as one self-contained HTML file.
// For places where a local server cannot be reached — an ephemeral cloud container, a hand-off to
// a colleague, an archive of how a long session went. Read-only by construction: no API, no token.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Index } from '../store/index.js';
import { State } from '../store/state.js';
import { Desk } from '../store/desk.js';
import { centaurHome, claudeRoot } from '../store/paths.js';
import { redactDeep } from '../core/redact.js';
import { bundleModules } from './bundle.js';
import { writeDemo } from '../demo/scenarios.js';
import { turnIndex, foldAuto, decisionsOf, fleetSince } from '../core/flow.js';
import { accountBand } from '../core/fleet.js';
import { WEB_DIR } from '../cli/tower.js';
import { resolveSession } from '../cli/scope.js';
import { autoContinueReader } from '../store/claudeSettings.js';

const TIMELINE_HOURS = 6;
/**
 * A row or a detail without the count of the human's memos, and without the autopilot's `partition` (null where the
 * autopilot never stood): a snapshot carries nothing of the autopilot. With two accounts or more a row of the whole
 * fleet's does keep its `account`: the key the screens tell accounts apart by, the same value as that id, whether the
 * autopilot is on or off. Nor the detail's
 * `filesOwn`: only the workspace viewer and the cockpit read it, and a snapshot has neither.
 */
const snapshotRow = ({ memos: _memos, partition: _partition, filesOwn: _filesOwn, ...rest }) => rest;

/**
 * Collects everything the UI needs, as plain data. Masking it here is the second net: the model
 * already holds shortened text (a step label, a title, a command), and a secret a cut falls in no
 * longer has its shape. The first is an index that masks the text it shows before it cuts it
 * (`mask`, as runSnapshot makes it), while it reads every record as written.
 * A snapshot holds nothing of the human's memos (the page says so): not their words, and not the count a live row
 * carries for the glance.
 * One session's snapshot is a file to hand to someone: it says nothing of another account's folder, stop or limits (D117).
 * @param {Index} index a scanned index
 * @param {{sessionId?:string, redact?:boolean, redactEmails?:boolean}} [opts]
 */
export async function buildSnapshot(index, opts = {}) {
  const overview = index.overview();
  // No autopilot skeleton, and no account by the name or the kind a person gave it there: the tower's own index carries
  // them while the autopilot stands. A snapshot carries none, and calls an account by its folder.
  delete overview.plan;
  if (overview.accounts) overview.accounts = overview.accounts.map((a) => ({ ...a, name: null, kind: null }));
  overview.sessions = overview.sessions.map(snapshotRow);
  if (opts.sessionId) {
    overview.sessions = overview.sessions.filter((s) => s.id === opts.sessionId);
    if (!overview.sessions.length) {
      const d = await index.detail(opts.sessionId);
      if (!d) throw new Error(`no session ${opts.sessionId}`);
      overview.sessions = index.overview().sessions.filter((s) => s.id === opts.sessionId).map(snapshotRow);
    }
    overview.approvals = overview.approvals.filter((a) => a.sessionId === opts.sessionId);
    // The fleet's since is the sum of the rows (D65): of the one row the file carries, or its briefing would say what
    // sessions left out of it did (D46).
    overview.fleetSince = fleetSince(overview.sessions);
    // Its own account's band, counted after the reading: a session out of the archive was in no band of the overview above.
    const own = index.accountKey(index.entries.get(opts.sessionId));
    overview.account = accountBand(index.bandRows().filter((row) => row.account === own), overview.generatedAt);
    delete overview.accounts;
    overview.sessions = overview.sessions.map(({ account: _account, ...row }) => row);
  }
  const ids = new Set(overview.sessions.map((s) => s.id));
  const redact = opts.redact !== false;
  const show = redact ? (value) => redactDeep(value, { emails: opts.redactEmails === true }) : (value) => value;
  // The page finds a session under its id as its row shows it, and a subagent under `<session id>/<agent id>` as their
  // rows show them: each key is made from the parts as they are shown, not masked again as one text.
  const sessions = {};
  const agents = {};
  for (const id of ids) {
    const d = snapshotRow(await index.detail(id));
    const key = show(id);
    // A note on a decided request is the human's own words; a hand-back's (withdrawn) is the tower's or the hook's reason.
    const decided = (d.approvalsDecided ?? []).map(({ note, ...a }) => (a.decision === 'withdrawn' && note ? { ...a, note } : a));
    const shown = show({ ...d, approvalsDecided: decided });
    // The turn index and the ledger the live tower sends in its lite detail (D38), made from the masked detail and from
    // the same inputs liteOf gives it (D46) — what left the machine comes from the commands, the subagents' sending
    // commands and the PR links, what followed a directive from the detail's list: the page reads Flow and Reports from
    // these and each turn from the detail's own story.
    const rows = turnIndex(shown.story, { commands: shown.commands, seenAt: shown.seenAt });
    shown.flow = {
      index: rows, folds: foldAuto(rows).filter((r) => r.auto).map(({ turns: _t, ...fold }) => fold),
      decisions: decisionsOf({ intents: shown.intents, story: shown.story, directives: shown.directives, directivesAfter: shown.directivesAfter, approvalsDecided: shown.approvalsDecided, northStar: shown.northStarFull,
        commands: shown.commands, prs: shown.prs, sentByAgents: shown.sentByAgents ?? [], stop: shown.stop ?? null }),
    };
    sessions[key] = shown;
    for (const a of d.agents) if (a.hasTranscript) agents[`${key}/${show(a.agentId)}`] = show(await index.detail(id, a.agentId));
  }
  // The span travels with the data (the live API says `hours` too), so the page can label the axis without guessing.
  const timeline = { ...index.timeline(index.now() - TIMELINE_HOURS * 3_600_000), hours: TIMELINE_HOURS };
  timeline.lanes = timeline.lanes.filter((lane) => ids.has(lane.id));
  // The same fields as GET /api/health, so the page needs no special case: a snapshot has no policy in force and writes nothing.
  const health = { ...index.health(), policyChanged: false, watching: false, policy: { problems: [] }, state: { writable: true, lastError: null } };
  if (opts.sessionId) {
    // Its own config folder and its own reading error: an error's text holds the path of the file it is about.
    const { root } = index.entries.get(opts.sessionId);
    health.roots = health.roots.filter((r) => r.root === root);
    health.errors = health.errors.filter((e) => e.id === opts.sessionId);
  }
  const out = { overview: show(overview), sessions, agents, timeline: show(timeline), health: show(health) };
  out.meta = { generatedAt: index.now(), redacted: redact, emailsRedacted: redact && opts.redactEmails === true, host: os.hostname() === 'localhost' ? null : null };
  return out;
}

const inlineFonts = (css, webDir) => css.replace(/url\("fonts\/([\w.-]+\.woff2)"\)/g, (_, name) => `url("data:font/woff2;base64,${fs.readFileSync(path.join(webDir, 'fonts', name)).toString('base64')}")`);
/** JSON that is safe inside a <script> element: no way to close the element or open a comment. */
const LINE_SEPARATORS = new RegExp("[" + String.fromCharCode(0x2028, 0x2029) + "]", "g");
const scriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c").replace(LINE_SEPARATORS, (c) => "\\u" + c.charCodeAt(0).toString(16));
const sha = (text) => `'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`;

/**
 * @param {object} data result of buildSnapshot
 * @param {string} [webDir]
 * @param {{csp?:boolean, fragment?:boolean, pad?:boolean}} [opts]
 *   csp:false omits the policy; fragment:true returns title + style + content only, for hosts that
 *   wrap pages in their own document shell (and enforce their own policy)
 *   pad:true starts in the tablet console unless the address specifies a view
 * @returns {string} an HTML document (or fragment) with no external references
 */
export function renderSnapshot(data, webDir = WEB_DIR, opts = {}) {
  const read = (rel) => fs.readFileSync(path.join(webDir, rel), 'utf8');
  const snapshot = opts.pad ? { ...data, meta: { ...data.meta, pad: true } } : data;
  const scripts = [
    `window.__CENTAUR_SNAPSHOT__ = ${scriptJson(snapshot)};`,
    read('vendor/preact.umd.js'), read('vendor/preact-hooks.umd.js'), read('vendor/htm.umd.js'),
    read('js/boot.js'),
    bundleModules(path.join(webDir, 'js'), 'main.js'),
  ].map((s) => s.replace(/<\/script/gi, '<\\/script'));
  // Every stylesheet the page links, in its order: styles.css, dj/theme.css (D77), then web/css/*.css.
  const sheets = [...read('index.html').matchAll(/<link rel="stylesheet" href="([\w./-]+\.css)">/g)].map((m) => m[1]).filter((rel) => !rel.includes('..'));
  const css = (sheets.length ? sheets : ['styles.css']).map((rel) => inlineFonts(read(rel), webDir)).join('\n').replace(/<\/style/gi, '<\\/style');
  const csp = `default-src 'none'; script-src ${scripts.map(sha).join(' ')}; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'`;
  const body = `<div id="app"><noscript>Centaur Tower는 JavaScript가 켜져 있어야 보입니다. · Centaur Tower needs JavaScript.</noscript></div>\n${scripts.map((s) => `<script>${s}</script>`).join('\n')}\n`;
  if (opts.fragment) return `<title>Centaur Tower</title>\n<style>\n${css}\n</style>\n${body}`;
  const icon = /<link rel="icon" href="([^"]+)">/.exec(read('index.html'))?.[1] ?? '';
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
${opts.csp === false ? '' : `<meta http-equiv="Content-Security-Policy" content="${csp}">\n`}<title>Centaur Tower</title>
<link rel="icon" href="${icon}">
<style>
${css}
</style>
</head>
<body>
${body}</body>
</html>
`.replace('<link rel="icon" href="">\n', '');
}

/**
 * CLI entry. `isAlive`/`procStartOf`: the process table the index reads registry entries against (Index's own
 * options), for a caller that must not depend on what runs on this machine; unsaid, the real one.
 */
export async function runSnapshot(opts = {}) {
  let roots = opts.root?.length ? opts.root.map((r) => path.resolve(r)) : [claudeRoot()];
  let home = path.resolve(opts.home ?? centaurHome());
  let scratch = null;
  let extra = typeof opts.isAlive === 'function' ? { isAlive: opts.isAlive, procStartOf: typeof opts.procStartOf === 'function' ? opts.procStartOf : () => null } : {};
  if (opts.demo) {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'centaur-demo-'));
    roots = [path.join(scratch, 'claude')];
    home = path.join(scratch, 'home');
    extra = { isAlive: () => true, procStartOf: () => null };
  }
  try {
    const state = new State(home);
    const desk = new Desk({ state, readOnly: !opts.demo });
    if (opts.demo) writeDemo(roots[0], desk, state);
    const redact = opts.redact !== false;
    const emails = opts.redactEmails === true;
    // --session takes an id or the start of one, as watch and the cockpit do, and names it from the file names
    // alone: an id that names no session, or several, is refused before anything is read, and only its projects are read.
    const one = opts.session ? resolveSession(roots, String(opts.session)) : null;
    const projects = one ? (name) => one.projects.includes(name) : null;
    // Read as written, show masked: the model reads each record as the live tower does, and masks the text it shows before it shortens it.
    const index = new Index({ roots, state, desk, recentDays: Number(opts.days ?? 30), ...extra, projects, mask: redact ? (value) => redactDeep(value, { emails }) : null, ...(opts.demo ? {} : { autoContinue: autoContinueReader() }) });
    await index.scan();
    const data = await buildSnapshot(index, { sessionId: one?.id, redact, redactEmails: emails });
    if (opts.demo) data.health.demo = true;
    const out = path.resolve(opts.out ?? 'centaur-snapshot.html');
    const html = renderSnapshot(data, WEB_DIR, { csp: opts.csp !== false, fragment: opts.fragment === true, pad: opts.pad === true });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    // Every session's prompts and commands: the owner's to hand on. The mode given at opening is only a new file's; one
    // that was there is made private before anything is written to it, where its mode can be set.
    const fd = fs.openSync(out, 'w', 0o600);
    try {
      try { if (fs.fstatSync(fd).isFile()) fs.fchmodSync(fd, 0o600); } catch { /* another owner's file, a disk without modes */ }
      fs.writeFileSync(fd, html);
    } finally { fs.closeSync(fd); }
    console.log(`wrote ${out} (${(html.length / 1024).toFixed(0)} KB, ${data.overview.sessions.length} session(s)${data.meta.redacted ? ', known credential patterns masked' : ''})`);
    return out;
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
}
