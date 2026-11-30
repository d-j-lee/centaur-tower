// Observed verification evidence: which checks actually ran, what their exit status proved, and
// whether project files changed afterwards. It reports what the transcript shows and never judges
// whether the work is *correct*.
import { VERIFYING } from './shell.js';

/**
 * @returns {{state:'na'|'none'|'failing'|'unclear'|'stale'|'verified', last:object|null, editsAfter:number, runs:object[]}}
 *  na: nothing changed · none: changes but no check observed · failing: the latest check failed ·
 *  unclear: the latest check ran but its exit status was masked (pipe, `|| true`, `;`) ·
 *  stale: a check passed but files changed afterwards · verified: the latest check passed after the last change.
 */
export function evidenceFor(session) {
  const runs = session.commands
    .filter((c) => VERIFYING.has(c.category) && c.ok !== null && !c.background)
    .map((c) => ({ line: c.line, ts: c.ts, cmd: c.cmd, category: c.category, ms: c.ms, exit: c.exit, outcome: c.masked ? 'masked' : c.ok ? 'pass' : 'fail' }));
  const changes = session.changeLines;
  const last = runs.at(-1) ?? null;
  if (!changes.length) return { state: 'na', last, editsAfter: 0, runs };
  if (!last) return { state: 'none', last: null, editsAfter: changes.length, runs };
  const editsAfter = changes.filter((line) => line > last.line).length;
  if (last.outcome === 'fail') return { state: 'failing', last, editsAfter, runs };
  if (last.outcome === 'masked') return { state: 'unclear', last, editsAfter, runs };
  return { state: editsAfter ? 'stale' : 'verified', last, editsAfter, runs };
}
