#!/usr/bin/env node
// Replays one transcript through the feed as `centaur watch` would meet it while it grows, and counts what the feed
// tells: lines printed, beats by kind, and the beats a person must never miss (an end of a turn, a call for the human,
// a check that passed or failed in the session's tree, a prompt the human typed). Core only — no subagent transcripts,
// registry, hooks or desk — so it measures the feed's own judgement, not what the index adds around it.
//
// Usage: node test/measure/feed-replay.mjs <transcript.jsonl> [--base <dir>] [--every <n>] [--checks proof|all] [--depth phase|turn]
//   --base <dir>  the same replay with another checkout's modules (e.g. `git archive 491c1c8 | tar -x -C <dir>`), then
//                 both side by side: how many fewer lines, and whether the beats that must not be missed are the same set
//   --every <n>   look after every n records (default 20: about what a one-second tick sees of a busy session)
// Prints one JSON document. Reads the transcript only; writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function args(argv) {
  const out = { file: null, base: null, every: 20, checks: 'proof', depth: 'phase' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--base') out.base = argv[++i];
    else if (a === '--every') out.every = Math.max(1, Number(argv[++i]) || 20);
    else if (a === '--checks') out.checks = argv[++i];
    else if (a === '--depth') out.depth = argv[++i];
    else if (!out.file) out.file = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!out.file) throw new Error('usage: feed-replay.mjs <transcript.jsonl> [--base <dir>] [--every <n>] [--checks proof|all] [--depth phase|turn]');
  return out;
}

/** The modules of one checkout. A checkout from before src/cli/lines.js words its beats in src/cli/watch.js. */
async function modules(repo) {
  const mod = (p) => import(pathToFileURL(path.join(repo, p)).href);
  const lines = fs.existsSync(path.join(repo, 'src/cli/lines.js')) ? 'src/cli/lines.js' : 'src/cli/watch.js';
  const [session, story, status, attention, evidence, metrics, feed, words, i18n] = await Promise.all([
    mod('src/core/session.js'), mod('src/core/story.js'), mod('src/core/status.js'), mod('src/core/attention.js'), mod('src/core/evidence.js'),
    mod('src/core/metrics.js'), mod('src/core/feed.js'), mod(lines), mod('web/js/i18n.js'),
  ]);
  return { ...session, ...story, ...status, ...attention, ...evidence, ...metrics, ...feed, linesOf: words.linesOf, setLang: i18n.setLang };
}

/** What a person must not miss, as one key per beat, so two feeds can be compared as sets. */
function keysOf(b) {
  switch (b.kind) {
    case 'turn': return b.human && !b.continued ? [`turn:${b.turn}`] : [];
    case 'end': return [`end:${b.turn}`];
    case 'wake': return [`end:${b.turn}`];          // a folded wake turn is told once, at its end
    case 'signal': return [`signal:${b.code}:${b.since}`];
    case 'check': return !b.elsewhere && (b.outcome === 'pass' || b.outcome === 'fail') ? [`check:${b.ts}:${b.outcome}:${b.cmd}`] : [];
    default: return [];
  }
}

async function replay(repo, records, opts) {
  const m = await modules(repo);
  m.setLang('ko');
  const s = m.createSession({ id: 'replay', file: opts.file, project: 'replay' });
  const mem = m.newMemory();
  const out = { repo, linesTold: 0, kinds: {}, checksTold: {}, wakeBeats: 0, keys: new Set() };
  const look = (now) => {
    const status = m.inferStatus(s, { now });
    const evidence = m.evidenceFor(s);
    // As src/cli/lines.js viewOf passes them from the index's detail: the commands, as shell.js judged them, are what
    // tells a wake turn that changed nothing from one that ran `rm -rf` (a base that does not read them ignores them).
    const view = {
      id: 'replay', title: m.sessionTitle(s), project: 'replay', branch: s.branch, northStar: null, status,
      attention: m.attentionFor(s, status, { now, evidence }), story: m.buildStory(s), evidence, context: m.contextInfo(s), commands: s.commands,
    };
    for (const b of m.observe(mem, view, { depth: opts.depth, checks: opts.checks })) {
      out.kinds[b.kind] = (out.kinds[b.kind] ?? 0) + 1;
      if (b.kind === 'check') { const k = b.elsewhere ? 'elsewhere' : b.outcome; out.checksTold[k] = (out.checksTold[k] ?? 0) + 1; }
      for (const k of keysOf(b)) out.keys.add(k);
      out.linesTold += m.linesOf(b).length;
    }
  };
  records.forEach((text, i) => {
    m.ingestLine(s, text, i);
    if (i % opts.every === 0) look((s.lastTs ?? 0) + 3000);
  });
  look((s.lastTs ?? 0) + 3000);
  out.hours = Number((((s.lastTs ?? 0) - (s.firstTs ?? 0)) / 3.6e6).toFixed(1));
  out.turns = m.buildStory(s).turns.length;
  return out;
}

const plain = (r) => ({ repo: r.repo, linesTold: r.linesTold, linesPerHour: r.hours ? Math.round(r.linesTold / r.hours) : null, kinds: r.kinds, checksTold: r.checksTold, keys: r.keys.size });

const opts = args(process.argv.slice(2));
const records = fs.readFileSync(opts.file, 'utf8').split('\n');
const head = await replay(HERE, records, opts);
const report = { transcript: path.basename(opts.file), records: records.filter(Boolean).length, hours: head.hours, turns: head.turns, head: plain(head) };
if (opts.base) {
  // The base reads the way it always did: its observe() ignores options it does not have.
  const base = await replay(path.resolve(opts.base), records, opts);
  report.base = plain(base);
  report.fewerLines = base.linesTold ? Number((1 - head.linesTold / base.linesTold).toFixed(3)) : null;
  report.missing = [...base.keys].filter((k) => !head.keys.has(k));
  report.added = [...head.keys].filter((k) => !base.keys.has(k));
  report.sameKeys = report.missing.length === 0 && report.added.length === 0;
}
process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
