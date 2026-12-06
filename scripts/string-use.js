// Which interface strings the code uses, for check.js's "interface strings" step. A key is used when the code that
// speaks names it as a string ('a.b', "a.b" or `a.b`) outside the string tables, or when it begins with one of
// DYNAMIC_PREFIXES: the code builds those keys from data, so no string names them whole. A test naming a key is no use:
// a key only tests read is one the interface never shows.
import fs from 'node:fs';
import path from 'node:path';

/** Where the code that speaks lives: the page, the terminal, the hooks, and the kits a person runs (test/measure). */
export const SPEAKERS = ['web/js', 'src', 'bin', 'hooks', 'test/measure'];

/**
 * The prefixes the code builds keys from at run time, each with where and from what. One list, as short as the code
 * allows: a prefix is as long as the template that builds it, and none lies inside another (the outer one covers it).
 */
export const DYNAMIC_PREFIXES = [
  ['acct.window.', 'web/js/words.js: an account limit\'s window (five_hour, seven_day)'],
  ['agent.', 'web/js/jobs.js, pending.js: a subagent\'s status'],
  ['approval.was.', 'web/js/approvals.js: how an approval was settled'],
  ['arm.armed.', 'src/cli/tty/approve.js: the decision the window is armed for'],
  ['arm.decision.', 'src/cli/tty/approve.js: the decision a key makes'],
  ['arm.wait.', 'src/cli/tty/approve.js: the decision the window waits to arm'],
  ['arm.why.', 'src/cli/tty/approve.js: why the window is not armed yet (src/core/arming.js)'],
  ['as.err.', 'web/js/assist.js, src/cli/brief.js, src/cli/lines.js: how a run of the assisting session ended'],
  ['as.kind.', 'web/js/assist.js, src/cli/brief.js, lines.js, cockpit/overlays/brief.js, src/core/digest.js: the kind asked for'],
  ['auth.alarm.', 'web/js/clients.js, main.js: what an alarm of the door is about'],
  ['auth.claim.', 'web/js/main.js: why a link could not be claimed'],
  ['basis.', 'web/js/deck.js: a status basis\'s explanation (basis.<basis>.tip)'],
  ['bay.empty.', 'web/js/rack.js: an empty bay\'s state'],
  ['cat.', 'web/js/deck.js, flow.js, src/cli/lines.js: a command\'s category'],
  ['ck.away.', 'src/cli/cockpit/app.js: what happened while the cockpit was away'],
  ['ck.deliver.', 'src/cli/cockpit/commands.js: the kind of message being written'],
  ['ck.do.send.', 'src/cli/cockpit/commands.js: the kind of message being sent'],
  ['ck.ed.', 'src/cli/cockpit/commands.js: the kind of message the editor holds'],
  ['ck.gone.', 'src/cli/cockpit/app.js: how the tower went away'],
  ['ck.help.cls.', 'src/cli/cockpit/overlays/help.js: a command\'s class'],
  ['ck.why.', 'src/cli/cockpit (app.js, commands.js, footer.js, overlays): why a command cannot run (ck.why.<why>.short)'],
  ['cls.', 'web/js/rack.js, story.js, src/cli/lines.js: a tool\'s class'],
  ['cmd.', 'web/js/deck.js: the commands tab\'s filter (cmd.<filter>, cmd.<filter>.held)'],
  ['dir.', 'web/js/flow.js, notes.js, cockpit/overlays/flow.js: a directive\'s status or outcome'],
  ['err.code.', 'web/js/format.js, cockpit/commands.js, overlays/frame.js, tty/approve.js: a refusal\'s code (HttpError)'],
  ['ev.', 'web/js/deck.js, flow.js, rack.js, words.js, pending.js, src/cli/lines.js: an evidence state, a check\'s outcome or kind'],
  ['f.ap.why.', 'web/js/pending.js, cockpit/overlays/flow.js, src/cli/lines.js: why an approval was given back'],
  ['f.held.', 'src/cli/cockpit/overlays/queue.js, src/cli/lines.js: why a directive is held'],
  ['f.origin.', 'src/cli/lines.js: where a pool draft\'s words came from'],
  ['f.via.', 'web/js/notes.js, src/cli/lines.js: the hook point a directive went out at'],
  ['f.when.', 'src/cli/cockpit (app.js, commands.js, overlays/queue.js), src/cli/lines.js: when a directive goes'],
  ['flow.ap.', 'web/js/flow.js, cockpit/overlays/flow.js: an approval\'s outcome'],
  ['flow.kind.', 'web/js/flow.js, cockpit/overlays/flow.js: a flow row\'s kind (flow.kind.<kind>, flow.kind.d.<kind>)'],
  ['flow.out.', 'web/js/flow.js, cockpit/overlays/flow.js: an outbound message\'s outcome'],
  ['flow.pr.', 'web/js/words.js: a pull request\'s outcome'],
  ['g.cost.', 'web/js/deck.js: how the cost was counted (g.cost.<how>, g.cost.<how>.tip)'],
  ['gate.why.', 'web/js/approvals.js, src/cli/tty/approve.js: the gate rule an approval stopped at'],
  ['item.held.', 'web/js/flow.js, notes.js, pending.js, cockpit/overlays/flow.js: why a desk item is held'],
  ['item.origin.', 'web/js/notes.js: where a draft\'s words came from'],
  ['item.when.', 'web/js/notes.js: when a desk item goes (item.when.<when>, item.when.<when>.tip)'],
  ['jb.basis.', 'web/js/jobs.js: a job basis\'s explanation (jb.basis.<basis>.tip)'],
  ['jb.fleet.more.', 'web/js/jobs.js: the fleet\'s jobs folded away, open or ended'],
  ['jb.since.', 'web/js/jobs.js: the window of the fleet\'s jobs'],
  ['job.agent.', 'web/js/jobs.js, cockpit/overlays/agents.js: a workflow agent\'s state'],
  ['job.basis.', 'web/js/words.js: what a job\'s state rests on'],
  ['job.status.', 'web/js/jobs.js, cockpit/overlays/agents.js: a job\'s status'],
  ['key.', 'src/cli/cockpit (commands.js, app.js, overlays/help.js): a command of src/core/keymap.js, its class and mode'],
  ['meta.entry.', 'web/js/deck.js: the entrypoint a transcript records'],
  ['mode.', 'web/js/deck.js, cockpit/overlays/sessions.js: the permission mode a transcript records'],
  ['nt.move.', 'web/js/notes.js: when a pool draft goes'],
  ['ov.fi.', 'src/cli/cockpit/overlays/files.js: a file\'s mark against the last check'],
  ['ov.q.g.', 'src/cli/cockpit/overlays/queue.js: a queue group'],
  ['ov.q.st.', 'src/cli/cockpit/overlays/queue.js: a queued item\'s status'],
  ['pg.alarm.kind.', 'web/js/clients.js, main.js: the kind of client an alarm is about'],
  ['pg.card.', 'web/js/pending.js: a rail card\'s name'],
  ['pg.clients.kind.', 'web/js/clients.js: a connected client\'s kind'],
  ['pg.gaveBack.', 'web/js/pending.js, cockpit/overlays/flow.js: why an approval was given back'],
  ['pg.info.', 'web/js/deck.js: a row of the session\'s info sheet'],
  ['pg.key.', 'web/js/main.js: a row of the page\'s key list (KEYS)'],
  ['pg.resume.for.', 'web/js/deck.js: the shell a resume line is for'],
  ['pg.shell.', 'web/js/deck.js: a shell the resume line can be written for'],
  ['reason.', 'web/js/rack.js: a status reason'],
  ['sig.', 'web/js/notify.js, words.js, src/cli/lines.js: an attention signal\'s code'],
  ['since.runs.', 'web/js/words.js: how runs ended since the human last looked'],
  ['sl.pr.', 'web/js/words.js: a pull request\'s review state'],
  ['state.', 'web/js (deck, jobs, main, rack, words), src/cli/lines.js, watch.js: a session\'s state'],
  ['turn.state.', 'web/js/flow.js, story.js: a turn\'s state'],
  ['turn.wake.', 'web/js/words.js: what woke a turn'],
  ['ws.kind.', 'web/js/workspace.js: a file\'s kind'],
  ['ws.root.', 'web/js/workspace.js: the kind of the workspace\'s root'],
  ['ws.why.', 'web/js/jobs.js, workspace.js: why a path was refused (src/core/pathpolicy.js)'],
  ['wsv.cell.', 'web/js/workspace.js: a changed cell\'s mode'],
  ['wsv.eol.', 'web/js/workspace.js: a file\'s line endings'],
  ['wsv.quiet.nl.', 'web/js/workspace.js: a change to the final newline'],
];

/** Where a file's string tables start and end: i18n.js's own KO and EN, a strings file's ko and en; none elsewhere. */
export function tablesIn(file, src) {
  const heads = file === 'web/js/i18n.js' ? [['ko', 'const KO = {'], ['en', 'const EN = {']]
    : /^web\/js\/strings\/[^/]+\.js$/.test(file) ? [['ko', 'export const ko = {'], ['en', 'export const en = {']] : [];
  return heads.map(([lang, head]) => {
    const start = src.indexOf(head);
    return start === -1 ? { lang, head, start: -1, end: -1 } : { lang, head, start, end: src.indexOf('};', start) };
  });
}

/** The keys a table's text defines. */
export const keysOf = (text) => [...text.matchAll(/'([\w.-]+)':\s/g)].map((m) => m[1]);

const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  if (d.name === 'node_modules') return [];
  const p = path.join(dir, d.name);
  return d.isDirectory() ? walk(p) : /\.m?js$/.test(d.name) ? [p] : [];
}) : []);

/**
 * Which of `keys` nothing uses, and which listed prefixes are not needed.
 * @param {string} root the checkout
 * @param {Iterable<string>} keys the keys the string tables define
 * @param {{prefixes?: [string, string][]}} [o]
 * @returns {{unused: string[], idle: string[], nested: [string, string][]}} unused: keys no code names and no prefix
 *   covers, sorted · idle: listed prefixes whose every key is named outright, or that cover none · nested: listed
 *   prefixes inside another listed prefix, with that one
 */
export function stringUse(root, keys, { prefixes = DYNAMIC_PREFIXES } = {}) {
  const named = new Set();
  for (const f of SPEAKERS.flatMap((d) => walk(path.join(root, d)))) {
    let src = fs.readFileSync(f, 'utf8');
    // The tables name every key they define; blank them so that only the code around them counts.
    for (const { start, end } of tablesIn(path.relative(root, f).split(path.sep).join('/'), src)) if (start >= 0 && end > start) src = src.slice(0, start) + ' '.repeat(end - start) + src.slice(end);
    for (const m of src.matchAll(/(['"`])([\w.-]+)\1/g)) named.add(m[2]);
  }
  const listed = prefixes.map(([p]) => p);
  const needed = new Set();
  const unused = [];
  for (const k of [...new Set(keys)].sort()) {
    if (named.has(k)) continue;
    const covering = listed.filter((p) => k.startsWith(p)).sort((a, b) => b.length - a.length)[0];
    if (covering) needed.add(covering);
    else unused.push(k);
  }
  return {
    unused,
    idle: listed.filter((p) => !needed.has(p)),
    nested: listed.flatMap((p) => listed.filter((q) => q !== p && p.startsWith(q)).map((q) => [p, q])),
  };
}
