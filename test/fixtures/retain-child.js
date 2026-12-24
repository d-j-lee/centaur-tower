// The child of test/unit/retain.test.js, run as `node --expose-gc retain-child.js <shape> <scratch dir>`: one shape per
// process, so nothing another shape left on the heap is counted. It prints {"ratio": n}: the heap still held after
// two collections, as a share of the large text it was given. A piece kept the way V8 cuts strings (slice, trim, split,
// a regex capture) holds the whole text it was cut from, so a leak reads at least about 1 for each large text a record
// carries; what the index means to keep of a record is bounded, so its share falls as the text grows.
import fs from 'node:fs';
import path from 'node:path';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { Index } from '../../src/store/index.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { clip, firstLine, nthLine, excerpt, headline } from '../../src/core/text.js';

const [shape, scratch] = process.argv.slice(2);
if (typeof globalThis.gc !== 'function') { console.log(JSON.stringify({ error: 'run with --expose-gc' })); process.exit(2); }
const settle = () => { globalThis.gc(); globalThis.gc(); return process.memoryUsage().heapUsed; };

const N = 48;
const SIZE = 192 * 1024;
/** A large text unique to record `i`, many short lines under a short first one, the way a tool's output reads. */
const big = (i, tag, size = SIZE) => `${tag} ${i} head line\n${`${tag}-${i}: const refund = ledger.recompute(${i});\n`.repeat(Math.ceil(size / 40))}`.slice(0, size);
const hex = (i) => i.toString(16).padStart(17, '0');

// Each shape adds record `i` to a session: one or two large texts (`per` of them) where the index keeps only a piece.
const SHAPES = {
  'tool result': { add: (s, i) => s.tool('Read', { file_path: `/w/f${i}.js` }, { text: big(i, 'read') }) },
  'error result': { add: (s, i) => s.tool('Bash', { command: 'npm test' }, { error: big(i, 'fail') }) },
  // A check that fits (`npm run test:unit -- --reporter=dot`) after a heredoc: the piece kept is never cut.
  'long command': { add: (s, i) => s.tool('Bash', { command: `cat <<'EOF' > /w/x${i}.txt\n${big(i, 'cmd')}\nEOF\nnpm run test:unit -- --reporter=dot`, description: 'write and test' }, { text: 'ok' }) },
  // A repository the end of a long command names, one long enough for V8 to point into the command for it.
  'pull request command': { add: (s, i) => s.tool('Bash', { command: `cat <<'EOF' > /w/x${i}.txt\n${big(i, 'cmd')}\nEOF\ngh pr merge ${i + 1} -R acme-company/some-long-repository-${i}` }, { text: 'ok' }) },
  'long prompt': { add: (s, i) => { s.prompt(big(i, 'ask')); s.end('done'); } },
  'long reply': { add: (s, i) => { s.prompt('go'); s.end(big(i, 'said')); } },
  'agent call': { per: 2, add: (s, i) => s.tool('Agent', { description: `check ${i}`, subagent_type: 'general-purpose', prompt: big(i, 'brief') }, { text: big(i, 'report'), structured: { agentId: `a${hex(i)}`, status: 'completed', isAsync: false, description: `check ${i}` } }) },
  // An Agent result whose record carries no structured result: the id is read from the result's text.
  'agent id in its result': { add: (s, i) => s.tool('Agent', { description: `check ${i}`, subagent_type: 'general-purpose', prompt: 'look' }, { text: `agentId: a${hex(i)} (use SendMessage to continue)\n${big(i, 'report')}` }) },
  'grep pattern': { add: (s, i) => s.tool('Grep', { pattern: big(i, 'pat'), path: '/w' }, { text: 'none' }) },
  'web fetch': { add: (s, i) => s.tool('WebFetch', { url: `https://x.test/${big(i, 'url').replace(/\s/g, '')}`, prompt: 'read' }, { text: 'page' }) },
};

// The text helpers, each over N distinct texts, the first line of which fits.
const HELPER_SIZE = 256 * 1024;
const prose = (i) => `  Heading ${i}: refund **ledger** recompute. More words follow here.\n${`${i}: const refund = ledger.recompute(${i});\n`.repeat(HELPER_SIZE / 32)}`.slice(0, HELPER_SIZE);
const HELPERS = {
  clip: (s) => clip(s, 160),
  firstLine: (s) => firstLine(s),
  nthLine: (s) => nthLine(s, 3),
  excerpt: (s) => excerpt(s),
  headline: (s) => headline(s),
};

async function indexShape({ add, per = 1 }) {
  const root = fs.mkdtempSync(path.join(scratch, 'claude-'));
  const home = fs.mkdtempSync(path.join(scratch, 'home-'));
  const now = Date.now();
  (() => {
    const s = new FakeSession({ id: '0000c000-aaaa-4bbb-8ccc-00000000c000', cwd: '/w', start: now - 3_600_000 });
    for (let i = 0; i < N; i += 1) add(s, i);
    s.endAt(now - 60_000);
    writeTree(root, [s]);
  })();
  const state = new State(home);
  const desk = new Desk({ state });
  const before = settle();
  const index = new Index({ roots: [root], state, desk, isAlive: () => false });
  await index.scan();
  const after = settle();
  if (!index.entries.size) throw new Error('the index found no session');
  return (after - before) / (N * SIZE * per);
}

function helperShape(use) {
  const before = settle();
  const kept = [];
  for (let i = 0; i < N; i += 1) kept.push(use(prose(i)));
  const after = settle();
  if (kept.some((k) => typeof k !== 'string' || k === '')) throw new Error('the helper kept nothing');
  return (after - before) / (N * HELPER_SIZE);
}

try {
  let ratio;
  if (Object.hasOwn(SHAPES, shape)) ratio = await indexShape(SHAPES[shape]);
  else if (Object.hasOwn(HELPERS, shape)) ratio = helperShape(HELPERS[shape]);
  else throw new Error(`no shape "${shape}"`);
  console.log(JSON.stringify({ ratio: +ratio.toFixed(3) }));
  process.exit(0);
} catch (err) {
  console.log(JSON.stringify({ error: String(err?.stack ?? err) }));
  process.exit(1);
}
