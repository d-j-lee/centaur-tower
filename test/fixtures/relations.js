// A history whose right count is known: two config folders and a state folder, with sessions that meet in a folder, in a
// file and at a usage limit, approvals and a directive. test/measure/count-relations.mjs tests itself on it (--demo), and
// so does its unit test. Every name, path and text holds SECRET, so whatever a count lets through is seen in what it prints.
import fs from 'node:fs';
import path from 'node:path';
import { FakeSession, encodeCwd, writeTree } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';

export const SECRET = 'zq-planted';
const MIN = 60_000;
const WORK = `/work/${SECRET}`;
/** Folders stand where these files would: they are nobody's to open here, and what reads one anyway finds no file. */
export const PRIVATE = Object.freeze(['settings.json', 'settings.local.json', '.claude.json', '.credentials.json']);

/** What the planted history comes to, by the places the counts have in the output. */
export const PLANTED = Object.freeze({
  read: { accounts: 2, days: 30, sessions: 9, subagents: 1, unread: 0 },
  folder: { pairs: 1, sessions: 2, places: 1 },
  file: { pairs: 2, sessions: 4, places: 2 },
  overtaken: { passes: 3, overtaken: 1, sessions: 1 },
  stops: { stopped: 3, groups: 2, shared: 1, most: 2, unknown: 0, five_hour: 1, seven_day: 1, other: 0 },
  prs: { prs: 2, numbers: 1, sessions: 1 },
  recorded: 12,
  // The last ten of a session: calls 2 to 11. 2 is found by its text, 3 by nothing, 4 names another call, 11 failed.
  approvals: { counted: 10, allowed: 10, said: 10, inferred: 1, ended: 7, failed: 1, launched: 0, cut: 0, open: 0, notRun: 0, unseen: 2, agent: 0, no_call: 1, no_id: 0, mismatch: 1, ambiguous: 0, no_end: 0 },
  directives: { delivered: 1, files: 1, checks: 1, handed: 0, none: 0, stopped: 0 },
});

const edit = (f, file) => f.tool('Edit', { file_path: `${WORK}/${file}`, old_string: 'a', new_string: SECRET }, { text: `Updated ${SECRET}.` });
const check = (f) => f.tool('Bash', { command: `npm test -- ${SECRET}` }, { text: `12 passing ${SECRET}` });

/**
 * @param {string} dir an empty folder of the caller's @param {number} now the time the history ends at
 * @returns {{roots:[string, string], home:string, old:string}} the two config folders, the state folder, and the
 *   transcript of a session of folder a last written forty days before `now`
 */
export function plantRelations(dir, now) {
  const roots = [path.join(dir, `${SECRET}-one`), path.join(dir, `${SECRET}-two`)];
  const home = path.join(dir, `${SECRET}-home`);
  const session = (n, folder, minutesAgo) => new FakeSession({ id: `r${n}0000-${SECRET}`, cwd: `${WORK}/${folder}`, start: now - minutesAgo * MIN }).prompt(`Work ${SECRET}`);
  const done = (f) => f.end(`Done ${SECRET}.`);

  // Two sessions in one folder and one file: the second edits the file after the first one's check passed.
  const first = done(check(edit(session(1, 'a', 180), 'a/x.js')));
  const second = done(edit(session(2, 'a', 170), 'a/x.js'));
  // The same folder more than an hour later: a pair with neither, and what it edits after its own check is its own.
  const later = done(edit(check(edit(session(3, 'a', 60), 'a/y.js')), 'a/y.js'));
  // Two folders and one file, stopped by one limit: the times it resets at are half a minute apart.
  const resets = Math.floor(now / 1000) * 1000 + 120 * MIN;
  const here = edit(session(4, 'b', 50), 'b/z.js').rateLimited('five_hour', resets);
  const there = edit(session(5, 'c', 45), 'b/z.js').rateLimited('five_hour', resets + 30_000);
  // The other account, stopped by another kind of limit.
  const other = session(6, 'd', 40).rateLimited('seven_day', resets);
  const pulls = done(session(7, 'e', 35).prLink(7, { repo: `${SECRET}/shop` }).prLink(7, { repo: `${SECRET}/site` }));
  // Twelve force pushes, each allowed at the tower, the last one refused by the remote.
  const pushes = session(8, 'f', 30);
  const calls = [];
  for (let i = 0; i < 12; i += 1) {
    const command = `git push --force origin ${SECRET}-${i}`;
    pushes.tool('Bash', { command }, { ms: 2_000, ...(i === 11 ? { error: `Exit code 1\n! [rejected] ${SECRET}` } : { text: `forced update ${SECRET}` }) });
    calls.push({ command, id: pushes.openedLast, end: pushes.clock - 300 });   // tool() goes 300 ms past the result
  }
  done(pushes);
  // A directive read at a tool call, then a subagent that edits a file, an edit of the session's own, and a check that passes.
  const told = session(9, 'g', 20).tool('Read', { file_path: `${WORK}/g/notes.md` }, { text: SECRET }).directivesIn([{ id: `d-${SECRET}`, text: `And the notes ${SECRET}` }], 'Read')
    .agent({ type: 'general-purpose', description: `Notes ${SECRET}`, build: (sub) => done(edit(sub, 'g/notes.md')) });
  done(check(edit(told, 'g/x.js')));
  // It would be a third session in folder a, were its transcript not forty days old.
  const old = done(edit(session(0, 'a', 175), 'a/x.js'));

  writeTree(roots[0], [first, second, later, here, there, pulls, pushes, told, old]);
  writeTree(roots[1], [other]);
  const fileOf = (root, f) => path.join(root, 'projects', encodeCwd(f.cwd), `${f.id}.jsonl`);
  for (const f of [first, second, later, here, there, pulls, pushes, told]) fs.utimesSync(fileOf(roots[0], f), f.clock / 1000, f.clock / 1000);
  fs.utimesSync(fileOf(roots[1], other), other.clock / 1000, other.clock / 1000);
  const past = (now - 40 * 86_400_000) / 1000;
  fs.utimesSync(fileOf(roots[0], old), past, past);
  for (const root of roots) for (const name of PRIVATE) fs.mkdirSync(path.join(root, name));

  // One line of the journal a call, three of them bent: no id, an id the record does not hold, the id of the next call.
  const state = new State(home, () => now);
  const bent = new Map([[2, null], [3, 'toolu_none'], [4, calls[5].id]]);
  calls.forEach((call, i) => state.appendLog('approvals', {
    id: `ap-${SECRET}-${i}`, sessionId: pushes.id, tool: 'Bash', command: call.command, segment: call.command, rule: 'force-push', why: `Rewrites ${SECRET}.`, cwd: pushes.cwd,
    toolUseId: bent.has(i) ? bent.get(i) : call.id, grants: false, requestedAt: call.end - 800, decision: 'allow', decidedAt: call.end - 500, decidedBy: 'human', note: '',
  }));
  return { roots, home, old: fileOf(roots[0], old) };
}
