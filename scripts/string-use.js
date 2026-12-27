// Which interface strings the code uses, for check.js's "interface strings" step. A key is used when the code that
// speaks names it as a string ('a.b', "a.b" or `a.b`) outside the string tables and outside comments, or when it begins
// with one of DYNAMIC_PREFIXES: the code builds those keys from data, so no string names them whole. A test naming a key
// is no use: a key only tests read is one the interface never shows. Nor is a comment: it may name a key that is gone.
import fs from 'node:fs';
import path from 'node:path';

/** Where the code that speaks lives: the page, the terminal, the hooks, and the kits a person runs (test/measure). */
export const SPEAKERS = ['web/js', 'src', 'bin', 'hooks', 'test/measure'];

/**
 * The prefixes the code builds keys from at run time, each with where and from what. One list, as short as the code
 * allows: a prefix is as long as the template that builds it, and none lies inside another (the outer one covers it).
 */
export const DYNAMIC_PREFIXES = [
  ['touch.delta.', 'web/js/touch-cards.js: differences from the comparison point'],
  ['touch.key.', 'web/js/touch.js, touch-panel.js, touch-cards.js: fixed actions, project screens and prompt names'],
  ['touch.text.', 'web/js/touch.js: the nine draft templates'],
  ['touch.phase.', 'web/js/touch-cards.js: the optional Weave project phase'],
  ['touch.signal.', 'web/js/touch-cards.js: the optional Weave work queue signal'],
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
  ['basis.', 'web/js/deck.js, rack.js (the key sheet\'s guide): a status basis\'s explanation (basis.<basis>.tip)'],
  ['bay.empty.', 'web/js/rack.js: an empty bay\'s state'],
  ['cast.role.', 'web/js/faces.js: the kind of work a session\'s face says (web/cast/cast.json roles)'],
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

/** Words after which a `/` begins a regular expression: an expression comes next, not an operator. */
const BEFORE_EXPRESSION = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
/** Words whose `( … )` is a condition or a loop's head: after its `)` a statement begins, so a `/` begins a regular expression. */
const HEADS = new Set(['if', 'while', 'for', 'with']);

/**
 * What a reader of `src` tells apart from its code: its comments, and the text of its strings and templates. Strings,
 * templates (their substitutions too) and regular expressions are read through, so a `//` or a quote inside one opens
 * nothing. Whether a `/` begins a regular expression or divides is told from what comes before it; one read as a regular
 * expression that does not close on its line is taken as a division.
 * @param {string} src JavaScript
 * @returns {{comments: [number, number][], strings: {at: number, text: string, spans: [number, number][]}[], regexes: [number, number][]}}
 *   comments: where each starts and ends · strings: where each string or template opens, its text as written (escapes
 *   kept; each of a template's substitutions as `{}`), and where that text lies in `src` (one span for a quoted string,
 *   one for each piece of a template between its backticks and substitutions), in the order they open · regexes: where
 *   each regular expression starts and ends, its flags included
 */
export function jsPieces(src) {
  const n = src.length;
  const comments = [];
  const strings = [];
  const regexes = [];
  /** Just past the quoted string that opens at `at` (or at its line's end, if it does not close). */
  const string = (at) => {
    let i = at + 1;
    for (; i < n && src[i] !== src[at] && src[i] !== '\n'; i++) if (src[i] === '\\') i += 1;
    strings.push({ at, text: src.slice(at + 1, Math.min(i, n)), spans: [[at + 1, Math.min(i, n)]] });
    return Math.min(i + 1, n);
  };
  /** Just past the regular expression that opens at `at`, flags included; -1 when it does not close on its line. */
  const regex = (at) => {
    let inClass = false;
    for (let i = at + 1; i < n && src[i] !== '\n'; i++) {
      if (src[i] === '\\') i += 1;
      else if (src[i] === '[') inClass = true;
      else if (src[i] === ']') inClass = false;
      else if (src[i] === '/' && !inClass) { let j = i + 1; while (j < n && /\w/.test(src[j])) j += 1; return j; }
    }
    return -1;
  };
  const subs = [];   // for each open `${`, the brace depth its `}` returns to, and the template it returns to
  let depth = 0;
  let regexHere = true;   // whether a `/` here begins a regular expression
  let dot = false;        // whether the last token was a `.` (not `...`): the word after it names a property, not a keyword
  let word = null;        // the keyword just read, if the last token was one, for the `(` after it
  const heads = [];       // for each open `(`, whether it is the head of an if, while, for or with (HEADS)
  /** Reads `piece`'s text from `at` to its closing backtick, or into its next `${`; returns where reading goes on. */
  const template = (at, piece) => {
    for (let i = at; i < n; i++) {
      if (src[i] === '\\') i += 1;
      else if (src[i] === '`') { piece.text += src.slice(at, i); piece.spans.push([at, i]); strings.push(piece); regexHere = false; return i + 1; }
      else if (src[i] === '$' && src[i + 1] === '{') {
        piece.text += `${src.slice(at, i)}{}`;
        piece.spans.push([at, i]);
        subs.push({ depth, piece });
        depth += 1;
        regexHere = true;
        return i + 2;
      }
    }
    piece.text += src.slice(at);
    piece.spans.push([at, n]);
    strings.push(piece);
    return n;
  };
  let i = src.startsWith('#!') ? Math.max(src.indexOf('\n'), 0) : 0;
  while (i < n) {
    const c = src[i];
    // A comment or a space changes nothing about what comes next.
    if (c === '/' && src[i + 1] === '/') { const end = src.indexOf('\n', i); const to = end === -1 ? n : end; comments.push([i, to]); i = to; continue; }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); const to = end === -1 ? n : end + 2; comments.push([i, to]); i = to; continue; }
    if (/\s/.test(c)) { i += 1; continue; }
    const afterDot = dot;
    const keyword = word;
    dot = false;
    word = null;
    if (c === '\'' || c === '"') { i = string(i); regexHere = false; continue; }
    if (c === '`') { i = template(i + 1, { at: i, text: '', spans: [] }); continue; }
    if (c === '/') {
      const end = regexHere ? regex(i) : -1;
      if (end === -1) { regexHere = true; i += 1; } else { regexes.push([i, end]); regexHere = false; i = end; }
      continue;
    }
    // A number, its point and exponent included (`1./2`, `.5`, `0x1f`, `1e3`): a value, so a `/` after it divides.
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < n && /[\w$.]/.test(src[j])) j += 1;
      regexHere = false;
      i = j;
      continue;
    }
    if (/[\w$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(src[j])) j += 1;
      const name = src.slice(i, j);
      // After a `.` a word names a property (`y.return / 2`): a value, whatever keyword it is spelled like.
      regexHere = !afterDot && BEFORE_EXPRESSION.has(name);
      word = afterDot ? null : name === 'await' && keyword === 'for' ? 'for' : name;   // `for await (…)` is a loop's head
      i = j;
      continue;
    }
    // A postfix `++` or `--` ends a value (`a++ / 2`); a prefix one is followed by its operand, never by a `/`.
    if ((c === '+' || c === '-') && src[i + 1] === c) { regexHere = false; i += 2; continue; }
    if (c === '.') {
      if (src.startsWith('...', i)) { regexHere = true; i += 3; continue; }   // a spread: an expression comes next
      dot = true;
      i += 1;
      continue;
    }
    // A `)` ends a value (`f(a) / 2`), except the one that closes the head of an if, while, for or with: a statement
    // begins after it (`if (x) /re/.test(y)`).
    if (c === '(') { heads.push(HEADS.has(keyword)); regexHere = true; i += 1; continue; }
    if (c === ')') { regexHere = heads.pop() === true; i += 1; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (subs.length && depth === subs.at(-1).depth) { i = template(i + 1, subs.pop().piece); continue; }
    }
    regexHere = c !== ']';
    i += 1;
  }
  return { comments, strings: strings.sort((a, b) => a.at - b.at), regexes };
}

/**
 * `src` with every comment (as jsPieces finds them) blanked to spaces and its newlines kept, so that every offset keeps
 * its place and its line.
 * @param {string} src JavaScript
 * @returns {string}
 */
export function blankComments(src) {
  const out = src.split('');
  for (const [from, to] of jsPieces(src).comments) for (let j = from; j < to; j++) if (out[j] !== '\n') out[j] = ' ';
  return out.join('');
}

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
    let src = blankComments(fs.readFileSync(f, 'utf8'));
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
