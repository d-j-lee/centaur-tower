#!/usr/bin/env node
// The release ledger: whether each version that reached a branch's first-parent history has its v<version> tag.
// CLAUDE.md (판을 낼 때) has a released version tagged v<version> on main's merge commit once it is merged; written down
// alone, that rule let 0.5.2 and 0.5.3 go out with no tag. CI runs this on a push to main (.github/workflows/ci.yml, the
// ledger job, D62): a version other than the current one with no tag fails the job; the current one with no tag is a
// warning, since its merge is pushed before it can be tagged.
//
// A version's commits are the first-parent commits whose package.json carries it: a version merged over two pull
// requests has two, and its tag may be on either (which one is the version is the owner's call). Verdicts:
//   missing          no v<version> tag, and the version is not the current one      fails, unless KNOWN_UNTAGGED lists it
//   pending          no v<version> tag, and the version is the current one          warns, unless KNOWN_UNTAGGED lists it
//   tagged           the tag is on the version's one commit                          passes
//   tagged-one-of-n  the tag is on one of the version's n commits                    passes
//   tag-off-history  the tag is on none of them: a branch commit, another version's   warns
//                    commit, or not a commit. Whether the code there differs is not looked at
// A commit whose package.json is not JSON has a version nobody can read here, so it is no version's: it warns, by name,
// until it carries a v tag.
// The pure core (ledger, report) and a thin layer that reads git: the first-parent history, package.json at the commits
// that changed it, and the tags. No GitHub API: a checkout with its history and tags (fetch-depth 0) is all it reads.
//
// Usage: node scripts/release-ledger.js [--ref <ref>] [--since <version>] [--json]
//   --ref     the branch tip to read (default HEAD: in CI, the commit pushed to main)
//   --since   the first version judged (default SINCE)
//   --json    the rows as JSON, with whether the run failed (and unread: the commits that warn so, if any)
// Exit status: 0 nothing missing, 1 a version other than the current one has no tag and is no known gap, 2 the history
// could not be judged (not a checkout, a shallow one, no version from --since on in it, an argument it does not know). In
// GitHub Actions each failure and warning is also an annotation on the run.
import { execFileSync } from 'node:child_process';
import { compareVersions } from '../src/core/version.js';
import { startedItself } from './started.js';

/** The first version judged: the one main carried when the check came in. Older versions are the known gaps below, or
 * predate the tag rule (it came with 0.5.1). */
export const SINCE = '0.6.0';

/**
 * Versions that reached main with no tag, each with why: a run names them as known gaps instead of failing, or of asking
 * for the current one's tag. 0.5.2 and 0.5.3 are older than SINCE, so only a run from further back (--since 0.5.0) meets
 * them. A version from SINCE on belongs here when it was never released (withdrawn, or renumbered before its tag): there
 * is no release to tag, and it stays in the history, so without its line every later push to main would fail. When the
 * owner tags one late, or releases that number after all, its line comes off.
 */
export const KNOWN_UNTAGGED = Object.freeze({
  '0.5.2': 'merged into main on 2026-12-19 UTC (#21) while the tag rule was written down alone; no v0.5.2 tag was made',
  '0.5.3': 'merged into main on 2026-12-22 UTC (#22) while the tag rule was written down alone; no v0.5.3 tag was made',
});

const short = (sha) => sha.slice(0, 7);
const tagIn = (tags, name) => (tags instanceof Map ? { has: tags.has(name), sha: tags.get(name) ?? null } : { has: Object.hasOwn(tags, name), sha: tags[name] ?? null });

/**
 * One row per version from `since` on, in the order the versions reached the history.
 * @param {{sha: string, version: string|null}[]} commits the first-parent history, newest first, each with the version its
 *   package.json carries (null before there was one)
 * @param {Map<string, string|null>|Record<string, string|null>} tags tag name → the commit it is on (null: not a commit)
 * @param {{since?: string|null, current?: string|null}} options `since`: the first version judged; a version the
 *   comparison cannot read (not x.y.z) cannot be placed below it, so it is judged. `current`: the newest commit's version
 *   unless given.
 * @returns {{version: string, verdict: string, n: number, commits: string[], tag: string|null}[]} `commits` oldest first
 */
export function ledger(commits, tags, { since = null, current = commits[0]?.version ?? null } = {}) {
  const byVersion = new Map();
  for (let i = commits.length - 1; i >= 0; i -= 1) {
    const { sha, version } = commits[i];
    if (version === null || version === undefined) continue;
    if (!byVersion.has(version)) byVersion.set(version, []);
    byVersion.get(version).push(sha);
  }
  const rows = [];
  for (const [version, shas] of byVersion) {
    if (since !== null && since !== undefined && compareVersions(version, since) === -1) continue;
    const tag = tagIn(tags, `v${version}`);
    let verdict;
    if (!tag.has) verdict = version === current ? 'pending' : 'missing';
    else if (!shas.includes(tag.sha)) verdict = 'tag-off-history';
    else verdict = shas.length > 1 ? 'tagged-one-of-n' : 'tagged';
    rows.push({ version, verdict, n: shas.length, commits: shas, tag: tag.has ? tag.sha : null });
  }
  return rows;
}

/**
 * What each row does to the run, and a line that says why and what to do. `level` is fail, warn, note or ok; the run
 * fails when any row fails.
 * @param {ReturnType<typeof ledger>} rows
 * @param {{known?: Record<string, string>}} options the known gaps (KNOWN_UNTAGGED unless given)
 */
export function report(rows, { known = KNOWN_UNTAGGED } = {}) {
  const entries = rows.map((row) => {
    const { version, verdict, n, commits, tag } = row;
    const v = `v${version}`;
    const listed = commits.map(short).join(', ');
    // Where a tag would count: the version's one commit, or any of its n.
    const target = n > 1 ? `one of the ${n} first-parent commits that carry ${version} (${listed})` : `${short(commits[0])}, the first-parent commit that carries ${version}`;
    const why = Object.hasOwn(known, version) ? known[version] : null;
    let level;
    let text;
    if (why && (verdict === 'missing' || verdict === 'pending')) {
      level = 'note';
      text = `${v} has no tag, a known gap: ${why}`;
      // Still the current version: its number may be the one that is released now, and no later run warns while it is listed.
      if (verdict === 'pending') text += '; if it is being released now, take it off the list (KNOWN_UNTAGGED in scripts/release-ledger.js) and tag it';
    } else if (verdict === 'missing') {
      level = 'fail';
      text = `${v} is missing: ${version} is not the current version and has no tag. Tag ${target} (CLAUDE.md, 판을 낼 때), then run this job again; or, if ${version} was never released, list it with the reason in KNOWN_UNTAGGED (scripts/release-ledger.js)`;
    } else if (verdict === 'pending') {
      level = 'warn';
      text = `${v} is pending: ${version} is the current version and has no tag yet. Tag ${target}, before the next version reaches the history`;
    } else if (verdict === 'tag-off-history') {
      level = 'warn';
      text = tag === null
        ? `${v} is on no commit, so it does not say what was released. Its place is ${target}`
        : `${v} is on ${short(tag)}, not on ${target}. Nothing to do if ${short(tag)} is what was released`;
    } else {
      level = 'ok';
      text = n > 1 ? `${v} is on ${short(tag)}, ${target}` : `${v} is on ${short(tag)}`;
    }
    // A known gap that has a tag now: its line comes off the list.
    if (why && level !== 'note') {
      level = 'warn';
      text += `; KNOWN_UNTAGGED in scripts/release-ledger.js still lists ${version}: take it off the list`;
    }
    return { version, verdict, level, text };
  });
  return { entries, failed: entries.some((e) => e.level === 'fail') };
}

/** What a commit whose package.json is not JSON (`unread`) means for the ledger, and what to do about it. */
const unreadText = (sha) => `package.json at ${short(sha)} is not JSON, so whatever version came in there was not matched with its tag. See what it was to carry (git show ${short(sha)}:package.json), and if that version was released, tag that commit (CLAUDE.md, 판을 낼 때)`;

// The git layer. Every call reads; nothing is written.
const MAX_BUFFER = 256 * 1024 * 1024;
class Unreadable extends Error {}
function git(repo, args, options = {}) {
  try {
    return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: MAX_BUFFER, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...options });
  } catch (err) {
    const said = String(err.stderr ?? '').trim().split('\n')[0] || err.message;
    throw new Unreadable(`git ${args[0]}: ${said}`);
  }
}
const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

/**
 * The version in package.json at each of these commits: null where it has none, or there is no such file. One that is
 * there and is not JSON is `unread`, its version unknown; a byte order mark before the JSON is no part of it. One git process.
 */
function versionsAt(repo, shas) {
  const out = new Map();
  if (!shas.length) return out;
  const bytes = git(repo, ['cat-file', '--batch'], { input: Buffer.from(shas.map((sha) => `${sha}:package.json\n`).join('')), encoding: 'buffer' });
  let at = 0;
  for (const sha of shas) {
    const end = bytes.indexOf(0x0a, at);
    if (end < 0) { out.set(sha, { version: null }); continue; }
    const head = /^\S+ (\S+) (\d+)$/.exec(bytes.subarray(at, end).toString('utf8'));   // "<oid> missing" has no size
    at = end + 1;
    if (!head) { out.set(sha, { version: null }); continue; }
    const size = Number(head[2]);
    const body = bytes.subarray(at, at + size).toString('utf8');
    at += size + 1;
    let found = { version: null };
    if (head[1] === 'blob') {
      try { const v = JSON.parse(body.replace(/^\ufeff/, ''))?.version; if (typeof v === 'string') found = { version: v }; } catch { found = { version: null, unread: true }; }
    }
    out.set(sha, found);
  }
  return out;
}

/**
 * The first-parent history from `ref`, newest first, with the version package.json carries at each commit. A merge is
 * compared with its first parent alone, so the merge that brings a new version in is the commit where it starts. The
 * commit that brought in a package.json that is not JSON is `unread`; the ones after it that left the file alone are not.
 */
export function readHistory(repo, ref = 'HEAD') {
  if (git(repo, ['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    throw new Unreadable('the checkout is shallow, so the history before its tip is not there and an older version with no tag would go unseen: check out with fetch-depth: 0');
  }
  const shas = lines(git(repo, ['rev-list', '--first-parent', ref, '--']));
  // From the top of the checkout, as `<commit>:package.json` is read, whatever folder this runs in.
  const changed = versionsAt(repo, lines(git(repo, ['rev-list', '--first-parent', ref, '--', ':(top)package.json'])));
  const commits = [];
  let version = null;
  for (let i = shas.length - 1; i >= 0; i -= 1) {
    const here = changed.get(shas[i]);
    if (here) version = here.version;
    commits.push({ sha: shas[i], version, ...(here?.unread && { unread: true }) });
  }
  return commits.reverse();
}

/** Each tag whose name starts with v, and the commit it is on, through however many annotated tags: null when it is on no commit. */
export function readTags(repo) {
  const names = lines(git(repo, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/tags/v*']));
  // One line for each name asked, in order: the commit's id, or "<what was asked> missing".
  const found = lines(git(repo, ['cat-file', '--batch-check=%(objectname)'], { input: names.map((name) => `refs/tags/${name}^{commit}\n`).join('') }));
  return new Map(names.map((name, i) => [name, /^[0-9a-f]+$/.test(found[i] ?? '') ? found[i] : null]));
}

const USAGE = 'usage: node scripts/release-ledger.js [--ref <ref>] [--since <version>] [--json]';
function parseArgs(argv) {
  const opts = { ref: 'HEAD', since: SINCE, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if ((a === '--ref' || a === '--since') && i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts[a.slice(2)] = argv[(i += 1)];
    else return { error: `${a}: not an argument this takes` };
  }
  if (compareVersions(opts.since, opts.since) !== 0) return { error: `--since ${opts.since}: not a version (x.y.z)` };
  return { opts };
}
// A workflow command's message, escaped as GitHub reads it.
const annotation = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

function main(argv, env) {
  const { opts, error } = parseArgs(argv);
  if (error) { console.error(`${error}\n${USAGE}`); return 2; }
  let commits;
  let tags;
  try {
    commits = readHistory(process.cwd(), opts.ref);
    tags = readTags(process.cwd());
  } catch (err) {
    if (!(err instanceof Unreadable)) throw err;
    console.error(`release ledger: could not read the history: ${err.message}`);
    return 2;
  }
  const { version: current, sha: head } = commits[0];
  const rows = ledger(commits, tags, { since: opts.since, current });
  // Oldest first, as the rows are. One that carries a v tag has been looked at: the warning asks for no more.
  const tagged = new Set(tags.values());
  const unread = commits.filter((c) => c.unread && !tagged.has(c.sha)).map((c) => c.sha).reverse();
  // Nothing was matched with a tag, so nothing passed.
  if (!rows.length) {
    console.error(`release ledger: could not judge the history: no first-parent commit of ${opts.ref} has a package.json with a version from ${opts.since} on in it`);
    for (const sha of unread) console.error(`  ${unreadText(sha)}`);
    return 2;
  }
  const { entries, failed } = report(rows);
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ ref: opts.ref, head, since: opts.since, current, rows, failed, ...(unread.length && { unread }) }, null, 2)}\n`);
    return failed ? 1 : 0;
  }
  console.log(`release ledger: the first-parent history of ${opts.ref} (${short(head)}), versions from ${opts.since}, current ${current ?? 'none'}`);
  const width = Math.max(0, ...entries.map((e) => e.version.length));
  for (const e of entries) console.log(`${{ fail: ' FAIL ', warn: ' warn ', note: ' note ', ok: '  ok  ' }[e.level]} ${e.version.padEnd(width)}  ${e.verdict}  ${e.text}`);
  for (const sha of unread) console.log(` warn  ${unreadText(sha)}`);
  if (env.GITHUB_ACTIONS === 'true') {
    for (const e of entries) if (e.level === 'fail' || e.level === 'warn') console.log(`::${e.level === 'fail' ? 'error' : 'warning'} title=release ledger::${annotation(e.text)}`);
    for (const sha of unread) console.log(`::warning title=release ledger::${annotation(unreadText(sha))}`);
  }
  const count = (level) => entries.filter((e) => e.level === level).length;
  console.log(`${failed ? 'FAIL' : 'ok'}: ${entries.length} version(s), ${count('fail')} missing, ${count('warn') + unread.length} warning(s), ${count('note')} known gap(s)`);
  return failed ? 1 : 0;
}

// Run as a script, by whatever path (as scripts/hook-closure.js does).
if (startedItself(import.meta.url)) process.exitCode = main(process.argv.slice(2), process.env);
