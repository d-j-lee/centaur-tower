// Round 8, server side: masking and the export. A masked export reads a fleet exactly as an
// unmasked one does — what ran, where, and with what result comes from what was written; only what
// is shown is masked (M1). Under a dotted, pathed, dashed or list key, a line below that is a
// credential pair or flag of its own is masked by its own rule (M2).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { growth, tmpDir } from '../helpers.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { createSession, ingestLine } from '../../src/core/session.js';
import { runSnapshot } from '../../src/snapshot/snapshot.js';
import { redact, redactDeep } from '../../src/core/redact.js';

const MASK = '‹redacted›';

// ── M1: a masked export reads what an unmasked one reads ────────────────────────────────────────
// Secrets are written with letters of which nothing else in an export holds three in a row (as in
// the round-7 tests): three of them in a row in the masked file are a piece of a secret.
const LETTERS = 'QXJKVYWZPB';
const PIECE = new RegExp(`[${LETTERS}]{3}`, 'g');
let seed = 20261202;
const body = (n) => { let out = ''; while (out.length < n) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; out += LETTERS[(seed >>> 8) % 10]; } return out; };

const quiet = async (fn) => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };
/** The data a snapshot file embeds, with the temporary directories it names taken out (their random names are letters too). */
const embedded = (html, ...dirs) => {
  const json = /window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(html)[1];
  return JSON.parse(dirs.reduce((t, d) => t.split(JSON.stringify(d).slice(1, -1)).join('<tmp>'), json));
};
/** The real export of a tree, masked or not, as the data it embeds. */
async function exported(root, redacted) {
  const home = tmpDir('centaur-home-');
  const out = path.join(tmpDir('centaur-out-'), 'snap.html');
  await quiet(() => runSnapshot({ root: [root], home, out, redact: redacted, days: 100_000 }));
  return embedded(fs.readFileSync(out, 'utf8'), root, home);
}

/**
 * Everything a reader takes from an export about how the work went, and nothing it only shows:
 * statuses, evidence, attention, counts, how each command was read, agents, files, the story's turns.
 */
function readings(data) {
  const turn = (t) => [t.n, t.state, t.human, t.wake, t.interrupted, t.stats, t.phases.length];
  const command = (c) => [c.line, c.category, c.ok, c.masked, c.mutating, c.elsewhere, c.background, c.exit, c.interrupted];
  const detail = (d) => ({
    commands: d.commands.map(command),
    files: d.files.map((f) => [f.reads, f.edits, f.writes, f.added, f.removed]),
    counts: d.counts, lines: d.lines, story: d.story.turns.map(turn),
  });
  const sessions = {};
  for (const s of data.overview.sessions) {
    const d = data.sessions[s.id];
    const ev = d.evidenceDetail;
    sessions[s.id] = {
      status: [s.status.state, s.status.reason, s.status.basis], evidence: s.evidence,
      attention: s.attention.map((a) => [a.code, a.level, a.n ?? null]), counts: s.counts, agents: s.agents, taskProgress: [s.taskProgress.done, s.taskProgress.total],
      evidenceDetail: [ev.state, ev.checks, ev.passed, ev.editsAfter, ev.runs.map((r) => [r.category, r.outcome, r.exit, r.elsewhere])],
      agentRows: d.agents.map((a) => [a.status, a.background, a.tools, a.errors, a.hasTranscript]),
      badLines: d.badLines, recordErrors: d.recordErrors, ...detail(d),
    };
  }
  const agents = Object.fromEntries(Object.entries(data.agents).map(([k, a]) => [k, detail(a)]));
  const lanes = data.timeline.lanes.map((l) => [l.id, l.state, l.turns.map((t) => t.state), l.errors.length, l.agents.map((a) => a.status)]);
  return { sessions, agents, lanes };
}

/** One session of a fleet: an edit, then the work `act` adds, then the end of the turn. */
const END = Date.now() - 2 * 3_600_000;
let made = 0;
function session(act) {
  made += 1;
  const f = new FakeSession({ id: `${String(made).padStart(8, '0')}-eeee-4eee-8eee-000000000000`, cwd: '/work/shop-api', start: END - 600_000 });
  f.prompt('Fix the bug.').tool('Edit', { file_path: '/work/shop-api/src/a.js', old_string: 'a', new_string: 'b' }, { text: 'The file has been updated.' });
  act(f);
  return f.end('Done.').endAt(END);
}
const PASSED = { text: 'Tests: 12 passed' };

test('M1: the skeptic\'s commands read in a masked export as they read unmasked', async () => {
  const cases = [
    // A shell change after the last check: the check no longer covers the tree.
    ['change after the check', (f) => f.tool('Bash', { command: 'npm test' }, PASSED).tool('Bash', { command: 'API_KEY=abc123def456&&sed -i s/a/b/ src/a.js' }, { text: '' }), { evidence: 'stale', unverified: true }],
    // A check that ran in another checkout says nothing about this one.
    ['check elsewhere', (f) => f.tool('Bash', { command: 'TOKEN=abc123def456&&cd ../other && npm test' }, PASSED), { evidence: 'none', unverified: true }],
    ['curl -u, then a change', (f) => f.tool('Bash', { command: 'npm test' }, PASSED).tool('Bash', { command: 'curl -u admin:pw1234567&&rm src/b.js' }, { text: '' }), { evidence: 'stale' }],
    ['curl -su, then a change', (f) => f.tool('Bash', { command: 'npm test' }, PASSED).tool('Bash', { command: 'curl -su admin:pw1234567&&rm src/b.js' }, { text: '' }), { evidence: 'stale' }],
    ['vault login; elsewhere', (f) => f.tool('Bash', { command: 'vault login s.abc123def456;cd ../other && npm test' }, PASSED), { evidence: 'none' }],
    ['http -a; elsewhere', (f) => f.tool('Bash', { command: 'http -a me:pw1234567;cd ../other && npm test' }, PASSED), { evidence: 'none' }],
    ['.netrc line; elsewhere', (f) => f.tool('Bash', { command: 'echo machine a.example login c password pw12345678;cd ../other && npm test' }, PASSED), { evidence: 'none' }],
    ['docker login -p ), then a change', (f) => f.tool('Bash', { command: 'npm test' }, PASSED).tool('Bash', { command: '(docker login -u me -p pw12345678) && rm src/b.js' }, { text: '' }), { evidence: 'stale' }],
    ['sshpass -p ), elsewhere', (f) => f.tool('Bash', { command: '(sshpass -p pw12345678 ssh h true) && cd ../other && npm test' }, PASSED), { evidence: 'none' }],
    ['aws configure set ), then a change', (f) => f.tool('Bash', { command: 'npm test' }, PASSED).tool('Bash', { command: '(aws configure set aws_secret_access_key abc123def456) && rm src/b.js' }, { text: '' }), { evidence: 'stale' }],
    ['mysql -p ), elsewhere', (f) => f.tool('Bash', { command: '(mysql -uroot -pS3cretPw12 -e "select 1") && cd ../other && npm test' }, PASSED), { evidence: 'none' }],
  ];
  const root = tmpDir('centaur-claude-');
  const sessions = cases.map(([, act]) => session(act));
  writeTree(root, sessions);
  const plain = readings(await exported(root, false));
  const masked = readings(await exported(root, true));
  cases.forEach(([what, , want], i) => {
    const id = sessions[i].id;
    assert.equal(plain.sessions[id].evidence, want.evidence, `${what}: unmasked`);
    if (want.unverified) assert.ok(plain.sessions[id].attention.some(([code]) => code === 'unverified'), `${what}: the unverified signal`);
    assert.deepEqual(masked.sessions[id], plain.sessions[id], `${what}: masked as unmasked`);
  });
  assert.deepEqual(masked, plain);
});

// Every shape of secret the masker knows, written so that the secret is the last thing before what follows it.
const SHAPES = [
  ['KEY=value', (x) => `TOKEN=${x}`],
  ['export KEY=value', (x) => `export API_KEY=${x}`],
  ['MYSQL_PWD=', (x) => `MYSQL_PWD=${x}`],
  ['--password value', (x) => `./deploy --password ${x}`],
  ['--token=value', (x) => `./deploy --token=${x}`],
  ['password: value', (x) => `echo password: ${x}`],
  ['${NAME:-default}', (x) => `echo \${DB_PASSWORD:-${x}}`],
  ['${NAME-default}', (x) => `echo \${DB_PASSWORD-${x}}`],
  ['curl -u', (x) => `curl -u admin:${x}`],
  ['curl -su', (x) => `curl -su admin:${x}`],
  ['curl --user', (x) => `curl --user admin:${x}`],
  ['http -a', (x) => `http -a me:${x}`],
  ['http --auth', (x) => `http --auth me:${x}`],
  ['vault login', (x) => `vault login hvs.${x}`],
  ['aws configure set', (x) => `aws configure set aws_secret_access_key ${x}`],
  ['docker login -p', (x) => `docker login -u me -p ${x}`],
  ['sshpass -p', (x) => `sshpass -p ${x} ssh h true`],
  ['mysql -p', (x) => `mysql -uroot -p${x}`],
  ['.netrc line', (x) => `echo machine a.example login c password ${x}`],
  ['URL password', (x) => `git clone https://me:${x}@x.example/r.git`],
  ['Basic', (x) => `curl -H "Authorization: Basic ${x}"`],
  ['Bearer', (x) => `curl -H "Authorization: Bearer ${x}"`],
  ['Slack webhook', (x) => `curl https://hooks.slack.com/services/T0/B0/${x}`],
  ['sk-ant-', (x) => `echo sk-ant-${x}`],
  ['sk-', (x) => `echo sk-${x}`],
  ['sk_live_', (x) => `echo sk_live_${x}`],
  ['ghp_', (x) => `echo ghp_${x}`],
  ['github_pat_', (x) => `echo github_pat_${x}`],
  ['glpat-', (x) => `echo glpat-${x}`],
  ['glptt-', (x) => `echo glptt-${x}`],
  ['whsec_', (x) => `echo whsec_${x}`],
  ['npm_', (x) => `echo npm_${x}`],
  ['hf_', (x) => `echo hf_${x}`],
  ['AIza', (x) => `echo AIza${x}`],
  ['AKIA', (x) => `echo AKIA${x.slice(0, 16)}`],
  ['xoxb-', (x) => `echo xoxb-${x}`],
  ['JWT', (x) => `echo eyJ${x.slice(0, 12)}.${x.slice(12, 24)}.${x.slice(24)}`],
  ['private key', (x) => `echo '-----BEGIN RSA PRIVATE KEY-----\n${x}\n-----END RSA PRIVATE KEY-----'`],
];
const OPERATORS = ['&&', '||', ';', '|', '&', ')', '\n'];
/** The commands of a session, to name it in a failure. */
const commandsOf = (exportData, id) => exportData.sessions[id].commands.map((c) => c.cmd).join(' ⏎ ');
const join = (left, op, right) => (op === ')' ? `(${left})&&${right}` : `${left}${op}${right}`);
// What comes after the secret: a check that passes or fails, a check in another directory, a change, and a check with an edit after it.
const NEXT = [
  ['check', (f, cmd) => f.tool('Bash', { command: cmd('npm test') }, PASSED)],
  ['failing check', (f, cmd) => f.tool('Bash', { command: cmd('npm test') }, { error: 'Exit code 1\nTests: 1 failed' })],
  ['cd', (f, cmd) => f.tool('Bash', { command: cmd('cd ../other && npm test') }, PASSED)],
  ['change', (f, cmd) => f.tool('Bash', { command: 'npm test' }, PASSED).tool('Bash', { command: cmd('sed -i s/a/b/ src/a.js') }, { text: '' })],
  ['edit', (f, cmd) => f.tool('Bash', { command: cmd('npm test') }, PASSED).tool('Edit', { file_path: '/work/shop-api/src/b.js', old_string: 'x', new_string: 'y' }, { text: 'The file has been updated.' })],
];

test('M1: a secret of any shape against any shell operator changes no reading of a masked export, and no piece of it is in the file', async () => {
  const root = tmpDir('centaur-claude-');
  const secrets = [];
  const sessions = [];
  for (const [, shape] of SHAPES) {
    for (const op of OPERATORS) {
      for (const [, next] of NEXT) {
        const secret = body(40);
        secrets.push(secret);
        sessions.push(session((f) => next(f, (right) => join(shape(secret), op, right))));
      }
    }
  }
  // The same commands run by a subagent: its runs and changes count for the session too.
  for (const [, shape] of SHAPES) {
    const secret = body(40);
    secrets.push(secret);
    sessions.push(session((f) => f.agent({ type: 'general-purpose', description: 'Run the checks', build: (sub) => sub.tool('Bash', { command: 'npm test' }, PASSED).tool('Bash', { command: `${shape(secret)}&&sed -i s/a/b/ src/a.js` }, { text: '' }).end('Done.') })));
  }
  writeTree(root, sessions);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.equal(masked.overview.sessions.length, sessions.length);
  const shown = JSON.stringify(plain);
  const unseen = secrets.filter((s) => !shown.includes(s.slice(0, 12)));
  assert.deepEqual(unseen, [], 'unmasked, every secret is in the export: "absent" below means masked');
  const a = readings(plain);
  const b = readings(masked);
  const differ = Object.keys(a.sessions).filter((id) => JSON.stringify(a.sessions[id]) !== JSON.stringify(b.sessions[id]));
  assert.deepEqual(differ.map((id) => commandsOf(plain, id)), [], 'sessions read differently once masked');
  assert.deepEqual(b, a);
  const pieces = JSON.stringify(masked).match(PIECE) ?? [];
  assert.deepEqual(pieces, [], 'pieces of secrets in the masked export');
});
test('M1: a session read with a mask reads as one read without; only what it shows is masked', () => {
  const f = session((x) => x.tool('Bash', { command: 'npm test' }, PASSED).tool('Bash', { command: 'API_KEY=abc123def456&&sed -i s/a/b/ src/a.js' }, { text: 'token: hunter2hunter2' }));
  const read = (mask) => {
    const s = createSession({ id: f.id, file: 'mem.jsonl', project: 'mem', mask });
    f.records.forEach((r, i) => ingestLine(s, JSON.stringify(r), i));
    return s;
  };
  const plain = read(null);
  const masked = read((value) => redactDeep(value));
  assert.deepEqual(masked.commands.map((c) => [c.category, c.mutating, c.elsewhere, c.masked]), plain.commands.map((c) => [c.category, c.mutating, c.elsewhere, c.masked]));
  assert.deepEqual(masked.changeLines, plain.changeLines);
  assert.equal(plain.commands[1].cmd, 'API_KEY=abc123def456&&sed -i s/a/b/ src/a.js');
  assert.equal(masked.commands[1].cmd, `API_KEY=${MASK} -i s/a/b/ src/a.js`);
  assert.equal(masked.events.find((ev) => ev.k === 'U' && ev.name === 'Bash' && ev.head.startsWith('token')).head, `token: ${MASK}`);
});

test('M1: what an export uses as a key — a tool\'s name, a record\'s type — is masked, and reading it masked changes nothing', async () => {
  const root = tmpDir('centaur-claude-');
  const name = body(24);
  const type = body(24);
  const f = session((x) => x.tool(`mcp__db__token=${name}`, { q: 1 }, { text: 'ok' }).raw({ type: `password=${type}` }).tool('Bash', { command: 'npm test' }, PASSED).pending('AskUserQuestion', { questions: [{ question: 'Ship it?' }] }));
  writeTree(root, [f]);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.deepEqual(readings(masked), readings(plain));
  assert.equal(masked.overview.sessions[0].status.reason, 'question');
  assert.ok(JSON.stringify(plain).includes(name) && JSON.stringify(plain).includes(type));
  assert.deepEqual(JSON.stringify(masked).match(PIECE) ?? [], []);
  assert.deepEqual(Object.keys(masked.sessions[f.id].tools).sort(), ['AskUserQuestion', 'Bash', 'Edit', `mcp__db__token=${MASK}`]);
  assert.deepEqual(Object.keys(masked.health.drift), [`password=${MASK}`]);
});

test('M1: names that are only shown — a branch, a file path, a subagent\'s type and model — are masked before they are cut', async () => {
  const root = tmpDir('centaur-claude-');
  const token = () => `npm_${body(40)}`;
  const f = new FakeSession({ id: 'cccccccc-0000-4000-8000-000000000001', cwd: '/work/shop-api', start: END - 600_000, branch: `feature/${'b'.repeat(180)}/${token()}` });
  f.prompt('Fix it.').tool('Edit', { file_path: `/work/shop-api/${'d'.repeat(1010)}/${token()}.js`, old_string: 'a', new_string: 'b' }, { text: 'ok' })
    .agent({ type: `t-${'e'.repeat(50)}-${token()}`, model: `m-${'c'.repeat(186)}-${token()}`, description: 'Check it', build: (sub) => sub.end('Done.') });
  writeTree(root, [f.end('Done.').endAt(END)]);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.deepEqual(readings(masked), readings(plain));
  assert.ok((JSON.stringify(plain).match(PIECE) ?? []).length > 0, 'unmasked, the pieces are there');
  assert.deepEqual(JSON.stringify(masked).match(PIECE) ?? [], []);
});

test('M1: an id, a status or a model id longer than its cut keeps no piece of a secret, and reading it masked changes nothing', async () => {
  // a token whose recognisable head sits just before the cut: cut first, the head and part of the body would be shown
  const across = (cut) => `${'x'.repeat(cut - 13)}-npm_${body(36)}`;
  const root = tmpDir('centaur-claude-');
  const fleet = [
    session((f) => { f.model = across(200); f.say('Working on it.'); }),
    session((f) => f.tool(`mcp__db__${across(200).slice(9)}`, { q: 1 }, { text: 'ok' })),
    session((f) => { const id = across(200); const next = f.toolId; f.toolId = () => id; f.tool('Bash', { command: 'npm test' }, PASSED); f.toolId = next; }),
    session((f) => f.tool('TaskUpdate', { taskId: across(64), status: 'in_progress', subject: 's' }, { text: 'ok' })),
    session((f) => f.tool('TaskUpdate', { taskId: '1', status: across(64), subject: 's' }, { text: 'ok' })),
    session((f) => f.tool('TodoWrite', { todos: [{ content: 'c', activeForm: 'c', status: across(64) }] }, { text: 'ok' })),
    session((f) => f.tool('Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose' }, { text: 'done', structured: { agentId: 'a1', status: across(64) } })),
    session((f) => f.tool('Agent', { description: 'd', prompt: 'p', subagent_type: 'general-purpose' }, { text: 'done', structured: { agentId: across(64), status: 'completed' } })),
    session((f) => f.tool('Workflow', { script: 'x' }, { text: 'launched', structured: { status: 'async_launched', taskId: across(64), runId: across(64), taskType: 'local_workflow', workflowName: 'w' } })),
    session((f) => { f.say('x'); f.wake('task', { taskId: 't1', status: across(64) }); f.say('ok'); }),
    session((f) => f.setTasks([{ subject: 's', status: across(300) }])),
    session((f) => f.live(across(300))),
  ];
  writeTree(root, fleet);
  const plain = await exported(root, false);
  const masked = await exported(root, true);
  assert.ok((JSON.stringify(plain).match(PIECE) ?? []).length >= fleet.length, 'unmasked, every secret is there');
  assert.deepEqual(JSON.stringify(masked).match(PIECE) ?? [], []);
  // An unknown status is shown as it is written, so where the reading is that very text, the masked one shows its
  // stand-in (round 9: a value cut short is replaced whole, see keptId); everything else — every state, count, match of
  // a call to its result — reads alike.
  const long = (v) => JSON.parse(JSON.stringify(v).replace(/"(?:x{20,}[^"]*|‹redacted›#[0-9a-f]{32})"/g, '"<long>"'));
  assert.deepEqual(long(readings(masked)), long(readings(plain)));
});

// ── M2: a line below a widened key that is a pair or a flag of its own ──────────────────────────
const masks = (cases) => {
  for (const [text, want] of cases) {
    assert.equal(redact(text), want);
    assert.equal(redact(want), want, `masking twice changes nothing: ${want}`);
  }
};

test('M2: under a dotted, pathed, dashed or list key, a credential pair or flag on the next line is masked by its own rule', () => {
  masks([
    ['db.password:\n  password = hunter2hunter2', `db.password:\n  password = ${MASK}`],
    ['db.password:\n  --password hunter2hunter2', `db.password:\n  --password ${MASK}`],
    ['a.b.password:\n  --token="hunter2 hunter2"', `a.b.password:\n  --token="${MASK}"`],
    ['- password:\n  api_key: sk-abc123def456ghi789', `- password:\n  api_key: ${MASK}`],
    ['a.bpassword:\n  --password = =P4ssword[1]', `a.bpassword:\n  --password = ${MASK}`],
    ['app/db/password:\n  token = hunter2hunter2', `app/db/password:\n  token = ${MASK}`],
    ['prod-db-password:\n  PASSWORD := hunter2hunter2', `prod-db-password:\n  PASSWORD := ${MASK}`],
    ['-   password:\n  --api-key hunter2hunter2', `-   password:\n  --api-key ${MASK}`],
    ['  - spring.datasource.password:\n      --client-secret=\'hunter2 hunter2\'', `  - spring.datasource.password:\n      --client-secret='${MASK}'`],
  ]);
  // A quoted value of three characters is too short for any key rule: as on 43adb9a, it stays.
  assert.equal(redact('a.b.password:\n  --token="x y"'), 'a.b.password:\n  --token="x y"');
  // A value of its own on the next line is still the key's (round 7).
  masks([
    ['db.password:\n  hunter2hunter2', `db.password:\n  ${MASK}`],
    ['spring.datasource.password:\n  "hunter2 hunter2"', `spring.datasource.password:\n  "${MASK}"`],
  ]);
});

test('M2: on a grid of keys over a pair or a flag, the line below reads as it reads alone', () => {
  // The dotted, pathed and list keys of round 7, and the plain and dashed keys that read the next line before it.
  const keys = ['db.password', 'spring.datasource.password', 'app/db/password', 'aws.secret_access_key', 'x.token', 'cfg.api_key', '-   password', '-\tpassword', '- - token', '  - db.password', 'prod-db-password', 'password', '- password', '  "token"'];
  const firsts = ['--password', '--token', '--api-key', '--secret', '--client-secret', '--db-password', 'PASSWORD', 'password', 'token', 'api_key'];
  const seps = ['=', ' = ', ' := ', ' : ', ' => '];
  const flagSeps = [' ', '\t', '=', ' = '];
  const values = ['hunter2hunter2', '"hunter2 hunter2"', "'S3cr3t!x9'", 'S3cr3t!x9'];
  const indents = ['\n  ', '\n    ', '\n\t'];
  let n = 0;
  for (const k of keys) for (const first of firsts) for (const sep of first.startsWith('-') ? flagSeps : seps) for (const v of values) for (const ind of indents) {
    const below = `${first}${sep}${v}`;
    if (sep === '=' && !first.startsWith('-')) continue;      // key=value is read as an assignment, as it always was
    n += 1;
    assert.equal(redact(`${k}:${ind}${below}`), `${k}:${ind}${redact(below)}`, JSON.stringify(`${k}:${ind}${below}`));
  }
  assert.ok(n > 1000);
});

test('M2: the next-line rule stays linear', () => {
  const rep = (unit, n) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
  const shapes = {
    'dotted keys over pairs': (n) => rep('a.password:\n  password = hunter2hunter2\n', n),
    'dotted keys over flags': (n) => rep('a.password:\n  --password hunter2hunter2\n', n),
    'one dotted key over a long flag name': (n) => `a.password:\n  --${rep('password', n)} x`,
    'one dotted key over a long key name': (n) => `a.password:\n  ${rep('token', n)} = x`,
  };
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(400_000), make(100_000), (text) => redact(text));
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
});
