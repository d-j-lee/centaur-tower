// The release ledger (scripts/release-ledger.js, D62): each version that reached the branch's first-parent history is
// matched with its v<version> tag. The pure core is tested on tables; the git layer and the command on a repository
// built here with merges, annotated and lightweight tags, as main is built.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpDir } from '../helpers.js';
import { compareVersions } from '../../src/core/version.js';
import { KNOWN_UNTAGGED, SINCE, ledger, readHistory, readTags, report } from '../../scripts/release-ledger.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'release-ledger.js');

/** A first-parent history from spans written oldest first ([version, ...shas]), newest first as git lists it. */
const history = (...spans) => spans.flatMap(([version, ...shas]) => shas.map((sha) => ({ sha, version }))).reverse();
const brief = (rows) => rows.map((r) => [r.version, r.verdict, r.n]);

test('the five verdicts: missing, pending, tagged, tagged-one-of-n, tag-off-history', () => {
  const rows = [
    // An older version with no tag is missing; the current one with none is pending.
    { h: history(['0.6.0', 'a1'], ['0.7.0', 'b1']), tags: {}, want: [['0.6.0', 'missing', 1], ['0.7.0', 'pending', 1]] },
    // A tag on the one commit that carries the version.
    { h: history(['0.6.0', 'a1'], ['0.7.0', 'b1']), tags: { 'v0.6.0': 'a1', 'v0.7.0': 'b1' }, want: [['0.6.0', 'tagged', 1], ['0.7.0', 'tagged', 1]] },
    // A version over two first-parent commits: either may hold the tag (which one is the version is not decided, D62).
    { h: history(['0.6.0', 'a1', 'a2'], ['0.7.0', 'b1']), tags: { 'v0.6.0': 'a2' }, want: [['0.6.0', 'tagged-one-of-n', 2], ['0.7.0', 'pending', 1]] },
    { h: history(['0.6.0', 'a1', 'a2', 'a3']), tags: { 'v0.6.0': 'a1' }, want: [['0.6.0', 'tagged-one-of-n', 3]] },
    // A tag off the commits that carry the version: on a branch commit, on another version's commit, or on no commit.
    { h: history(['0.6.0', 'a1'], ['0.7.0', 'b1']), tags: { 'v0.6.0': 'zz', 'v0.7.0': 'b1' }, want: [['0.6.0', 'tag-off-history', 1], ['0.7.0', 'tagged', 1]] },
    { h: history(['0.6.0', 'a1'], ['0.7.0', 'b1']), tags: { 'v0.6.0': 'b1' }, want: [['0.6.0', 'tag-off-history', 1], ['0.7.0', 'pending', 1]] },
    { h: history(['0.6.0', 'a1']), tags: { 'v0.6.0': null }, want: [['0.6.0', 'tag-off-history', 1]] },
    // The current version's tag off its commits is not pending: there is a tag, in the wrong place.
    { h: history(['0.6.0', 'a1'], ['0.7.0', 'b1']), tags: { 'v0.6.0': 'a1', 'v0.7.0': 'zz' }, want: [['0.6.0', 'tagged', 1], ['0.7.0', 'tag-off-history', 1]] },
    // Only v<version> counts: another tag on the commit, a tag without the v, is not the version's.
    { h: history(['0.6.0', 'a1'], ['0.7.0', 'b1']), tags: { '0.6.0': 'a1', 'backup/x': 'a1', 'v0.6.0.1': 'a1' }, want: [['0.6.0', 'missing', 1], ['0.7.0', 'pending', 1]] },
  ];
  for (const { h, tags, want } of rows) {
    assert.deepEqual(brief(ledger(h, new Map(Object.entries(tags)))), want, JSON.stringify({ h, tags }));
    assert.deepEqual(brief(ledger(h, tags)), want, 'a plain object of tags reads the same');
  }
});

test('a row names the commits that carry its version, oldest first, and the commit its tag is on', () => {
  const [row] = ledger(history(['0.6.0', 'a1', 'a2']), { 'v0.6.0': 'a2' });
  assert.deepEqual(row, { version: '0.6.0', verdict: 'tagged-one-of-n', n: 2, commits: ['a1', 'a2'], tag: 'a2' });
  const [none] = ledger(history(['0.6.0', 'a1']), {});
  assert.equal(none.tag, null);
});

test('the current version is the newest commit\'s unless given; commits before package.json carried a version are not rows', () => {
  const h = history([null, 'o1', 'o2'], ['0.6.0', 'a1'], ['0.7.0', 'b1']);
  assert.deepEqual(brief(ledger(h, {})), [['0.6.0', 'missing', 1], ['0.7.0', 'pending', 1]]);
  assert.deepEqual(brief(ledger(h, {}, { current: '0.6.0' })), [['0.6.0', 'pending', 1], ['0.7.0', 'missing', 1]]);
  assert.deepEqual(ledger([], {}), []);
});

test('the since boundary: a version below it is not judged, the boundary itself and everything above it is', () => {
  const h = history(['0.5.9', 'p'], ['0.6.0', 'a'], ['0.6.1', 'b'], ['0.10.0', 'c'], ['0.11.0', 'd']);
  const versions = (since) => ledger(h, {}, { since }).map((r) => r.version);
  assert.deepEqual(versions('0.6.0'), ['0.6.0', '0.6.1', '0.10.0', '0.11.0']);
  assert.deepEqual(versions('0.6.1'), ['0.6.1', '0.10.0', '0.11.0'], 'by number, not as text: 0.10.0 comes after 0.6.1');
  assert.deepEqual(versions('0.11.0'), ['0.11.0']);
  assert.deepEqual(versions('1.0.0'), []);
  assert.deepEqual(versions(null), ['0.5.9', '0.6.0', '0.6.1', '0.10.0', '0.11.0'], 'no boundary: every version');
  assert.deepEqual(versions(undefined), ['0.5.9', '0.6.0', '0.6.1', '0.10.0', '0.11.0']);
  // A version written in a form the comparison does not read cannot be placed below the boundary, so it is judged.
  assert.deepEqual(ledger(history(['0.5.0', 'p'], ['0.7.0-rc.1', 'r']), {}, { since: '0.6.0' }).map((r) => r.version), ['0.7.0-rc.1']);
});

test('what each verdict does to the job: a missing tag fails unless it is a known gap, pending and a tag off history warn', () => {
  const h = history(['1.0.0', 'a'], ['1.1.0', 'b'], ['1.2.0', 'c1', 'c2'], ['1.3.0', 'd'], ['1.4.0', 'e']);
  const rows = ledger(h, { 'v1.0.0': 'a', 'v1.2.0': 'c2', 'v1.3.0': 'zz' });
  const r = report(rows, { known: {} });
  assert.deepEqual(r.entries.map((e) => [e.version, e.verdict, e.level]), [
    ['1.0.0', 'tagged', 'ok'],
    ['1.1.0', 'missing', 'fail'],
    ['1.2.0', 'tagged-one-of-n', 'ok'],
    ['1.3.0', 'tag-off-history', 'warn'],
    ['1.4.0', 'pending', 'warn'],
  ]);
  assert.equal(r.failed, true);
  // Each line says what to do: tag the version's commit, and on which commits a tag would count.
  const text = Object.fromEntries(r.entries.map((e) => [e.version, e.text]));
  assert.match(text['1.1.0'], /v1\.1\.0/);
  assert.match(text['1.1.0'], /\bb\b/);
  assert.match(text['1.1.0'], /never released.*KNOWN_UNTAGGED/, 'and the way out for a version nobody released');
  assert.match(text['1.2.0'], /one of the 2 first-parent commits/);
  assert.match(text['1.4.0'], /\be\b/);
  // A tag off the history: where it is and where it is not, and what to do. Whether the code differs was not looked at.
  assert.match(text['1.3.0'], /is on zz, not on d, the first-parent commit that carries 1\.3\.0/);
  assert.match(text['1.3.0'], /nothing to do if zz is what was released/i);
  assert.doesNotMatch(text['1.3.0'], /other code/);
  // One on no commit at all (a tree, a file) says that, and where it belongs.
  const nowhere = report(ledger(history(['1.0.0', 'a'], ['1.1.0', 'b']), { 'v1.0.0': null, 'v1.1.0': 'b' }), { known: {} }).entries[0];
  assert.equal(nowhere.level, 'warn');
  assert.match(nowhere.text, /v1\.0\.0 is on no commit.*\ba, the first-parent commit that carries 1\.0\.0/);
  // A known gap is named, with its reason, and does not fail.
  const known = report(rows, { known: { '1.1.0': 'released before the check' } });
  assert.equal(known.failed, false);
  assert.deepEqual(known.entries.find((e) => e.version === '1.1.0').level, 'note');
  assert.match(known.entries.find((e) => e.version === '1.1.0').text, /released before the check/);
  // A known gap that has its tag now is a line to take off the list, said as a warning.
  const backfilled = report(ledger(h, { 'v1.0.0': 'a', 'v1.1.0': 'b' }), { known: { '1.1.0': 'released before the check' } });
  assert.equal(backfilled.entries.find((e) => e.version === '1.1.0').level, 'warn');
  assert.match(backfilled.entries.find((e) => e.version === '1.1.0').text, /KNOWN_UNTAGGED/);
  // Nothing judged, nothing failed.
  assert.deepEqual(report([], { known: {} }), { entries: [], failed: false });
});

// Centaur's own main up to 0.6.0 (first parent, the version package.json carries), every commit from 0.5.0 on and, before
// it, only the first and last commit of each version (0.1.0 has 15, 0.3.0 7, 0.4.0 4): 0.5.1 over two merges (5c19774
// and the Windows pilot 34ce7cd), 0.6.0 over two (834ad8c and aeb593c, where v0.6.0 is). The v tags are the
// repository's: v0.5.0 and v0.5.1 annotated, v0.6.0 lightweight; 0.5.2 (f1a330a) and 0.5.3 (b805ffb) went out with no
// tag. backup/x is made up: a tag without the v, on a commit off the history, which counts for no version.
const CENTAUR = history(
  ['0.1.0', 'afa2335', '9291be4'], ['0.3.0', 'bb3208e', '4647ab0'], ['0.4.0', '1d71a73', '930eb15'],
  ['0.5.0', '2366415'], ['0.5.1', '5c19774', '34ce7cd'], ['0.5.2', 'f1a330a'], ['0.5.3', 'b805ffb'], ['0.6.0', '834ad8c', 'aeb593c'],
);
const CENTAUR_TAGS = { 'v0.5.0': '2366415', 'v0.5.1': '5c19774', 'v0.6.0': 'aeb593c', 'backup/x': 'zz' };
const upTo = (sha) => CENTAUR.slice(CENTAUR.findIndex((c) => c.sha === sha));

test('over Centaur\'s own history from 0.5.0, 0.5.2 and 0.5.3 are missing; from the baseline (0.6.0) main passes today', () => {
  const wide = ledger(CENTAUR, CENTAUR_TAGS, { since: '0.5.0' });
  assert.deepEqual(brief(wide), [
    ['0.5.0', 'tagged', 1], ['0.5.1', 'tagged-one-of-n', 2], ['0.5.2', 'missing', 1], ['0.5.3', 'missing', 1], ['0.6.0', 'tagged-one-of-n', 2],
  ]);
  const failing = report(wide, { known: {} });
  assert.equal(failing.failed, true);
  assert.deepEqual(failing.entries.filter((e) => e.level === 'fail').map((e) => e.version), ['0.5.2', '0.5.3']);
  // Listed as known, with a reason each, they are named and the run passes.
  const listed = report(wide, { known: { '0.5.2': 'went out with no tag', '0.5.3': 'went out with no tag' } });
  assert.equal(listed.failed, false);
  assert.deepEqual(listed.entries.filter((e) => e.level === 'note').map((e) => e.version), ['0.5.2', '0.5.3']);
  // The baseline: 0.6.0 alone, tagged on the second of its two merges.
  assert.deepEqual(brief(ledger(CENTAUR, CENTAUR_TAGS, { since: SINCE })), [['0.6.0', 'tagged-one-of-n', 2]]);
  assert.equal(report(ledger(CENTAUR, CENTAUR_TAGS, { since: SINCE })).failed, false);
});

test('had the check run from 0.5.0 on each push to main, 0.5.2\'s merge would have warned and 0.5.3\'s would have failed', () => {
  // At 0.5.2's merge: 0.5.2 is the current version, pending; nothing older is missing.
  const at052 = report(ledger(upTo('f1a330a'), CENTAUR_TAGS, { since: '0.5.0' }), { known: {} });
  assert.deepEqual(at052.entries.map((e) => [e.version, e.level]), [['0.5.0', 'ok'], ['0.5.1', 'ok'], ['0.5.2', 'warn']]);
  assert.equal(at052.failed, false);
  // At 0.5.3's merge: 0.5.2 never got its tag, and 0.5.3 is pending.
  const at053 = report(ledger(upTo('b805ffb'), CENTAUR_TAGS, { since: '0.5.0' }), { known: {} });
  assert.deepEqual(at053.entries.map((e) => [e.version, e.level]), [['0.5.0', 'ok'], ['0.5.1', 'ok'], ['0.5.2', 'fail'], ['0.5.3', 'warn']]);
  assert.equal(at053.failed, true);
});

// A version that reached main and was withdrawn, or renumbered before its tag: nothing was released, so there is no commit
// to tag, and it stays in the history for good. A line in KNOWN_UNTAGGED is its way out, at the baseline or above it too.
test('a version that reached main and was never released passes once it is listed with its reason, however new it is, the current one too', () => {
  const withdrawn = ledger(history(['0.7.0', 'a'], ['0.8.0', 'b'], ['0.7.0', 'c'], ['0.7.1', 'd']), { 'v0.7.0': 'a', 'v0.7.1': 'd' }, { since: SINCE });
  assert.deepEqual(brief(withdrawn), [['0.7.0', 'tagged-one-of-n', 2], ['0.8.0', 'missing', 1], ['0.7.1', 'tagged', 1]]);
  assert.equal(report(withdrawn, { known: {} }).failed, true, 'a number above the current version counts too');
  const listed = report(withdrawn, { known: { '0.8.0': 'reverted before it was released' } });
  assert.equal(listed.failed, false);
  assert.deepEqual(listed.entries.map((e) => e.level), ['ok', 'note', 'ok']);
  assert.equal(listed.entries[1].text, 'v0.8.0 has no tag, a known gap: reverted before it was released');
  // While it is still the current version too: the same line with its reason, and no warning. That number may also be
  // released after all, and no later run warns of it while it is listed, so the line says what to do then.
  const current = ledger(history(['0.7.0', 'a'], ['0.8.0', 'b']), { 'v0.7.0': 'a' }, { since: SINCE });
  assert.deepEqual(brief(current), [['0.7.0', 'tagged', 1], ['0.8.0', 'pending', 1]]);
  const early = report(current, { known: { '0.8.0': 'withdrawn before it was released' } });
  assert.deepEqual(early.entries[1], { version: '0.8.0', verdict: 'pending', level: 'note', text: 'v0.8.0 has no tag, a known gap: withdrawn before it was released; if it is being released now, take it off the list (KNOWN_UNTAGGED in scripts/release-ledger.js) and tag it' });
  assert.equal(report(current, { known: {} }).entries[1].level, 'warn', 'not listed, it is waiting for its tag');
});

test('the baseline is a version, and each known gap says why it has no tag', () => {
  assert.notEqual(compareVersions(SINCE, '0.0.0'), null, `SINCE is a version: ${SINCE}`);
  for (const [version, why] of Object.entries(KNOWN_UNTAGGED)) {
    assert.ok(typeof why === 'string' && why.trim().length > 20, `${version} says why it has no tag`);
  }
  assert.ok(Object.isFrozen(KNOWN_UNTAGGED));
  // The default report reads the list.
  const rows = ledger(CENTAUR, CENTAUR_TAGS, { since: '0.5.0' });
  const listed = Object.keys(KNOWN_UNTAGGED);
  for (const e of report(rows).entries) if (listed.includes(e.version)) assert.equal(e.level, 'note', e.version);
});

// A repository built here as main is built: each version comes in on a branch merged with --no-ff, so the merge is the
// first-parent commit that carries it.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY)$/.test(k)));
const GIT_CONFIG = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'init.defaultBranch=main'];
const git = (cwd, ...args) => {
  const r = spawnSync('git', [...GIT_CONFIG, ...args], { cwd, encoding: 'utf8', env: ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const hasGit = spawnSync('git', ['--version'], { env: ENV }).status === 0;

/** Writes package.json (and a file of its own) on a new branch, merges it into main, and returns [branch commit, merge]. */
function merged(repo, branch, { version, file }) {
  git(repo, 'checkout', '-q', '-b', branch, 'main');
  if (version) fs.writeFileSync(path.join(repo, 'package.json'), `${JSON.stringify({ name: 'x', version, scripts: { b: branch } }, null, 2)}\n`);
  if (file) fs.writeFileSync(path.join(repo, file), `${branch}\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', branch);
  const tip = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, branch);
  return [tip, git(repo, 'rev-parse', 'HEAD')];
}

/** main: 1.0.0 (annotated tag), 1.1.0 over two merges (the second leaves package.json alone, annotated tag on the first),
 * 1.2.0 (no tag), 1.3.0 over two merges (the second changes package.json but not the version; lightweight tag on it),
 * 1.4.0 (lightweight tag on its branch commit, not the merge), 1.5.0 (current, no tag). */
function buildRepo() {
  const repo = tmpDir('centaur-ledger-');
  git(repo, 'init', '-q');
  git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start, before package.json');
  const m = {};
  [, m.v100] = merged(repo, 'r100', { version: '1.0.0' });
  git(repo, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0', m.v100);
  [, m.v110] = merged(repo, 'r110', { version: '1.1.0' });
  git(repo, 'tag', '-a', 'v1.1.0', '-m', 'v1.1.0', m.v110);
  [, m.docs] = merged(repo, 'docs', { file: 'docs.md' });
  [, m.v120] = merged(repo, 'r120', { version: '1.2.0' });
  [, m.v130] = merged(repo, 'r130', { version: '1.3.0' });
  [, m.v130b] = merged(repo, 'r130b', { version: '1.3.0', file: 'fix.md' });
  git(repo, 'tag', 'v1.3.0', m.v130b);
  [m.tip140, m.v140] = merged(repo, 'r140', { version: '1.4.0' });
  git(repo, 'tag', 'v1.4.0', m.tip140);
  [, m.v150] = merged(repo, 'r150', { version: '1.5.0' });
  git(repo, 'tag', 'backup/old', m.v100);
  return { repo, m };
}
// Built once: the tests below only read it.
let built = null;
const repoOnce = () => (built ??= buildRepo());

test('the git layer reads main\'s first-parent history with the version at each commit, and each v tag\'s commit, annotated or not', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo, m } = repoOnce();
  const commits = readHistory(repo, 'HEAD');
  const shas = commits.map((c) => c.sha);
  assert.equal(shas.length, 9, 'the first commit and eight merges, none of the branch commits');
  assert.equal(shas[0], m.v150);
  assert.ok(!shas.includes(m.tip140), 'a branch commit is not on the first-parent history');
  const versionOf = Object.fromEntries(commits.map((c) => [c.sha, c.version]));
  assert.equal(versionOf[m.docs], '1.1.0', 'a merge that leaves package.json alone carries the version before it');
  assert.equal(versionOf[m.v130b], '1.3.0');
  assert.equal(commits.at(-1).version, null, 'before package.json, no version');
  const tags = readTags(repo);
  assert.deepEqual([...tags.keys()].sort(), ['v1.0.0', 'v1.1.0', 'v1.3.0', 'v1.4.0']);
  assert.equal(tags.get('v1.0.0'), m.v100, 'an annotated tag reads as its commit');
  assert.equal(tags.get('v1.3.0'), m.v130b, 'a lightweight one too');
  assert.deepEqual(brief(ledger(commits, tags)), [
    ['1.0.0', 'tagged', 1], ['1.1.0', 'tagged-one-of-n', 2], ['1.2.0', 'missing', 1], ['1.3.0', 'tagged-one-of-n', 2], ['1.4.0', 'tag-off-history', 1], ['1.5.0', 'pending', 1],
  ]);
  // An older ref: what the history was at 1.2.0's merge.
  assert.deepEqual(brief(ledger(readHistory(repo, m.v120), tags)), [['1.0.0', 'tagged', 1], ['1.1.0', 'tagged-one-of-n', 2], ['1.2.0', 'pending', 1]]);
});

const command = (cwd, args = [], env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: { ...ENV, GITHUB_ACTIONS: '', ...env } });

test('the command: a version other than the current one with no tag fails (1), and in GitHub Actions each failure and warning is an annotation', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo, m } = repoOnce();
  const r = command(repo);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FAIL\s+1\.2\.0\s+missing/);
  assert.match(r.stdout, /warn\s+1\.4\.0\s+tag-off-history/);
  assert.match(r.stdout, /warn\s+1\.5\.0\s+pending/);
  assert.match(r.stdout, /ok\s+1\.3\.0\s+tagged-one-of-n/);
  assert.doesNotMatch(r.stdout, /^::/m, 'no workflow commands outside GitHub Actions');
  const gh = command(repo, [], { GITHUB_ACTIONS: 'true' });
  assert.equal(gh.status, 1);
  const annotations = gh.stdout.split('\n').filter((l) => l.startsWith('::'));
  assert.deepEqual(annotations.map((l) => /^::(\w+) title=release ledger::v(\S+) /.exec(l)?.slice(1, 3)), [['error', '1.2.0'], ['warning', '1.4.0'], ['warning', '1.5.0']]);
  // From 1.3.0 on, nothing is missing: the warnings stay and the run passes.
  const later = command(repo, ['--since', '1.3.0']);
  assert.equal(later.status, 0, later.stdout + later.stderr);
  assert.doesNotMatch(later.stdout, /1\.2\.0/);
  // --ref: the history at 1.2.0's merge, where 1.2.0 is pending.
  const then = command(repo, ['--ref', m.v120]);
  assert.equal(then.status, 0, then.stdout + then.stderr);
  assert.match(then.stdout, /warn\s+1\.2\.0\s+pending/);
  // --json: the rows, and whether the run failed.
  const asked = command(repo, ['--json']);
  assert.equal(asked.status, 1, 'as without --json');
  const json = JSON.parse(asked.stdout);
  assert.equal(json.failed, true);
  assert.equal(json.since, SINCE);
  assert.equal(json.current, '1.5.0');
  assert.deepEqual(json.rows.map((row) => row.verdict), ['tagged', 'tagged-one-of-n', 'missing', 'tagged-one-of-n', 'tag-off-history', 'pending']);
  assert.deepEqual(Object.keys(json), ['ref', 'head', 'since', 'current', 'rows', 'failed'], 'and nothing about a package.json it could not read, where it read them all');
});

test('the command on a history whose every package.json reads prints a header, a line for each version and the counts, and nothing else', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo, m } = repoOnce();
  const at = Object.fromEntries(Object.entries(m).map(([k, sha]) => [k, sha.slice(0, 7)]));
  assert.equal(command(repo, ['--since', '1.3.0']).stdout, [
    `release ledger: the first-parent history of HEAD (${at.v150}), versions from 1.3.0, current 1.5.0`,
    `  ok   1.3.0  tagged-one-of-n  v1.3.0 is on ${at.v130b}, one of the 2 first-parent commits that carry 1.3.0 (${at.v130}, ${at.v130b})`,
    ` warn  1.4.0  tag-off-history  v1.4.0 is on ${at.tip140}, not on ${at.v140}, the first-parent commit that carries 1.4.0. Nothing to do if ${at.tip140} is what was released`,
    ` warn  1.5.0  pending  v1.5.0 is pending: 1.5.0 is the current version and has no tag yet. Tag ${at.v150}, the first-parent commit that carries 1.5.0, before the next version reaches the history`,
    'ok: 3 version(s), 0 missing, 2 warning(s), 0 known gap(s)',
    '',
  ].join('\n'));
});

/** main in straight commits: 1.0.0 (an annotated tag on an annotated tag), a package.json that is not JSON, 1.1.0 with
 * Korean text in it (a tag on its tree, not on a commit), no package.json, a version with a percent sign and a newline,
 * and 1.3.0 (current, tagged), with a folder that has a package.json of its own. */
function buildOddRepo() {
  const repo = tmpDir('centaur-ledger-odd-');
  git(repo, 'init', '-q');
  git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  const at = (text, message) => {
    if (text === null) fs.rmSync(path.join(repo, 'package.json')); else fs.writeFileSync(path.join(repo, 'package.json'), text);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', message);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const m = { v100: at('{"version":"1.0.0"}', '1.0.0') };
  git(repo, 'tag', '-a', 'inner', '-m', 'inner', m.v100);
  git(repo, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0', 'inner');
  m.broken = at('{"version":', 'not JSON');
  m.v110 = at('{"description":"세션을 사람이 관제하는 로컬 도구","version":"1.1.0"}', '1.1.0');
  git(repo, 'tag', 'v1.1.0', 'HEAD^{tree}');
  m.gone = at(null, 'no package.json');
  m.odd = at(JSON.stringify({ version: '1.2.0 50%\nnext' }), 'an odd version');
  fs.mkdirSync(path.join(repo, 'app'));
  fs.writeFileSync(path.join(repo, 'app', 'package.json'), '{"version":"9.9.9"}');
  m.v130 = at('{"version":"1.3.0"}', '1.3.0');
  git(repo, 'tag', 'v1.3.0');
  return { repo, m };
}
let odd = null;
const oddOnce = () => (odd ??= buildOddRepo());

test('a package.json that is not JSON or not there has no version at its commit, and one with text beyond ASCII is read to its end', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo, m } = oddOnce();
  assert.deepEqual(readHistory(repo).map((c) => [c.sha, c.version]), [
    [m.v130, '1.3.0'], [m.odd, '1.2.0 50%\nnext'], [m.gone, null], [m.v110, '1.1.0'], [m.broken, null], [m.v100, '1.0.0'],
  ]);
});

/** main in straight commits, each with this package.json (text or bytes) and this tag, if any: the repository, and the commits oldest first. */
function repoOf(...commits) {
  const repo = tmpDir('centaur-ledger-of-');
  git(repo, 'init', '-q');
  const shas = commits.map(([text, tag], i) => {
    fs.writeFileSync(path.join(repo, 'package.json'), text);
    fs.writeFileSync(path.join(repo, 'n'), String(i));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', `commit ${i}`);
    if (tag) git(repo, 'tag', tag);
    return git(repo, 'rev-parse', 'HEAD');
  });
  return { repo, shas };
}
const carries = (version) => JSON.stringify({ version });
/** As Windows PowerShell 5.1 writes it: `>` and Out-File in UTF-16, `-Encoding utf8` with a byte order mark. */
const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
const marked = (text) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);

test('a package.json with a byte order mark is read as without it, so its version needs its tag too', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo, shas } = repoOf([carries('1.0.0'), 'v1.0.0'], [marked(carries('1.1.0'))], [carries('1.2.0'), 'v1.2.0']);
  assert.deepEqual(readHistory(repo).map((c) => c.version), ['1.2.0', '1.1.0', '1.0.0']);
  const r = command(repo);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`FAIL\\s+1\\.1\\.0\\s+missing .*${shas[1].slice(0, 7)}`));
});

test('a commit whose package.json is not JSON is a warning that names it and says what to do, in the counts, the annotations and --json, and fails nothing', { skip: !hasGit && 'git is not installed' }, () => {
  // UTF-16; the same bytes at the next commit, which did not change them; and, as the newest commit, a file left in conflict.
  const { repo, shas } = repoOf([carries('1.0.0'), 'v1.0.0'], [utf16(carries('1.1.0'))], [utf16(carries('1.1.0'))], [carries('1.2.0'), 'v1.2.0'], [`<<<<<<< HEAD\n${carries('1.3.0')}`]);
  const unread = [shas[1], shas[4]];
  const gh = command(repo, [], { GITHUB_ACTIONS: 'true' });
  assert.equal(gh.status, 0, gh.stdout + gh.stderr);
  const said = gh.stdout.split('\n').filter((l) => /^ warn /.test(l));
  assert.equal(said.length, 2, gh.stdout);
  unread.forEach((sha, i) => {
    assert.ok(said[i].includes(`package.json at ${sha.slice(0, 7)} is not JSON`), said[i]);
    assert.match(said[i], new RegExp(`git show ${sha.slice(0, 7)}:package\\.json`), 'how to see the version it was to carry');
  });
  assert.match(said[0], /tag that commit/);
  assert.deepEqual(gh.stdout.split('\n').filter((l) => l.startsWith('::')), said.map((l) => `::warning title=release ledger::${l.replace(/^ warn +/, '')}`));
  assert.match(gh.stdout, /ok: 2 version\(s\), 0 missing, 2 warning\(s\), 0 known gap\(s\)/);
  const json = JSON.parse(command(repo, ['--json']).stdout);
  assert.deepEqual([json.unread, json.failed, json.current], [unread, false, null]);
  // One that is JSON and has no version, and one that is not there, are no such commit.
  const plain = repoOf([carries('1.0.0'), 'v1.0.0'], ['{"name":"x"}'], ['null'], [carries('1.1.0'), 'v1.1.0']);
  assert.doesNotMatch(command(plain.repo).stdout, /not JSON/);
  assert.equal(command(oddOnce().repo).stdout.split('\n').filter((l) => /is not JSON/.test(l)).length, 1, 'the broken one alone, not the commit without the file');
});

test('the warning for a package.json that is not JSON ends once its commit carries a v tag, as the warning says to give it one', { skip: !hasGit && 'git is not installed' }, () => {
  const broken = utf16(carries('1.1.0'));
  const history = (tag) => [[carries('1.0.0'), 'v1.0.0'], [broken, tag], [carries('1.2.0'), 'v1.2.0']];
  const warned = (r) => r.stdout.split('\n').filter((l) => /is not JSON/.test(l)).length;
  // Another tag says nothing of a release.
  for (const tag of [undefined, 'backup']) assert.equal(warned(command(repoOf(...history(tag)).repo)), 1, `tag ${tag}`);
  const { repo } = repoOf(...history('v1.1.0'));
  const gh = command(repo, [], { GITHUB_ACTIONS: 'true' });
  assert.deepEqual([gh.status, warned(gh), gh.stdout.includes('::warning')], [0, 0, false], gh.stdout);
  assert.match(gh.stdout, /ok: 2 version\(s\), 0 missing, 0 warning\(s\), 0 known gap\(s\)/);
  assert.ok(!Object.hasOwn(JSON.parse(command(repo, ['--json']).stdout), 'unread'));
  // Each commit by its own tag: the version's tag on the commit that repaired the file says nothing of the broken one.
  const { repo: repaired, shas } = repoOf([carries('1.0.0'), 'v1.0.0'], [broken], [carries('1.1.0'), 'v1.1.0'], ['{', 'v1.1.1'], [carries('1.2.0'), 'v1.2.0']);
  assert.deepEqual(JSON.parse(command(repaired, ['--json']).stdout).unread, [shas[1]]);
});

test('a tag on an annotated tag reads as its commit, and a tag on something that is not a commit as none', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo, m } = oddOnce();
  assert.deepEqual(Object.fromEntries(readTags(repo)), { 'v1.0.0': m.v100, 'v1.1.0': null, 'v1.3.0': m.v130 });
  assert.deepEqual([...readTags(emptyRepo())], [], 'no tags at all');
});

test('a history whose newest commit alone has no version is judged all the same, with no current version', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo, m } = oddOnce();
  const r = command(repo, ['--ref', m.gone]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /, current none\n/);
  assert.match(r.stdout, /ok\s+1\.0\.0\s+tagged/);
  assert.match(r.stdout, /warn\s+1\.1\.0\s+tag-off-history/);
});

test('the command says the same from any folder of the checkout, one with a package.json of its own too', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo } = oddOnce();
  const root = command(repo);
  assert.equal(root.status, 1, root.stdout + root.stderr);
  assert.match(root.stdout, /ok\s+1\.0\.0\s+tagged/);
  const inside = command(path.join(repo, 'app'));
  assert.deepEqual([inside.status, inside.stdout, inside.stderr], [root.status, root.stdout, root.stderr]);
});

test('an annotation is one line, with its percent signs and newlines escaped as GitHub reads them', { skip: !hasGit && 'git is not installed' }, () => {
  const gh = command(oddOnce().repo, [], { GITHUB_ACTIONS: 'true' });
  const errors = gh.stdout.split('\n').filter((l) => l.startsWith('::error'));
  assert.equal(errors.length, 1, gh.stdout);
  assert.ok(errors[0].startsWith('::error title=release ledger::v1.2.0 50%25%0Anext is missing: '), errors[0]);
  assert.match(errors[0], /run this job again/, 'the whole text is on it');
});

/** A checkout with one commit and no package.json. */
function emptyRepo() {
  const repo = tmpDir('centaur-ledger-empty-');
  git(repo, 'init', '-q');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'nothing yet');
  return repo;
}

test('the command cannot judge a shallow checkout, a folder that is not one, a history with no version in it or none from the baseline on, or arguments it does not know (2)', { skip: !hasGit && 'git is not installed' }, () => {
  const { repo } = repoOnce();
  // A shallow clone would show the current version alone, pending, and pass: it is refused instead.
  const shallow = path.join(tmpDir('centaur-ledger-shallow-'), 'c');
  git(path.dirname(shallow), 'clone', '-q', '--depth', '1', '--no-single-branch', pathToFileURL(repo).href, shallow);
  const s = command(shallow);
  assert.equal(s.status, 2, s.stdout + s.stderr);
  assert.match(s.stderr, /shallow/);
  assert.match(s.stderr, /fetch-depth: 0/);
  const none = command(tmpDir('centaur-ledger-none-'));
  assert.equal(none.status, 2, none.stdout + none.stderr);
  // Nothing was matched with a tag, so nothing passed.
  const empty = command(emptyRepo());
  assert.equal(empty.status, 2, empty.stdout + empty.stderr);
  assert.match(empty.stderr, /no .*version/);
  // As much when every version is below the first one judged: a baseline above them all, or a history that ends before it.
  const old = repoOf([carries('0.5.0'), 'v0.5.0'], [carries('0.5.1')]).repo;
  for (const [cwd, args, since] of [[repo, ['--since', '9.9.9'], '9.9.9'], [repo, ['--since', '9.9.9', '--json'], '9.9.9'], [old, [], SINCE]]) {
    const r = command(cwd, args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '', 'no line that reads as a pass');
    assert.ok(r.stderr.includes(`no first-parent commit of HEAD has a package.json with a version from ${since} on in it`), r.stderr);
  }
  // Where the one that may carry such a version did not read, it is named there.
  const lost = repoOf([carries('0.5.0'), 'v0.5.0'], [utf16(carries('0.7.0'))]);
  const l = command(lost.repo);
  assert.equal(l.status, 2, l.stdout + l.stderr);
  assert.ok(l.stderr.includes(`package.json at ${lost.shas[1].slice(0, 7)} is not JSON`), l.stderr);
  for (const args of [['--nope'], ['--since'], ['--since', 'one'], ['--ref'], ['extra']]) {
    const u = command(repo, args);
    assert.equal(u.status, 2, `${args.join(' ')}: ${u.stdout}${u.stderr}`);
    assert.match(u.stderr, /usage/i, args.join(' '));
  }
});
