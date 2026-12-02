// Round 10, the export. A token may start after "_" (round 9), so a short token can match inside a longer
// credential whose own rule runs later: Bearer, Basic, a JWT, AIza, glpat-, glptt-, github_pat_, a Slack hook.
// Masked first, it left too little of the longer one for that rule, and the head and tail of the longer one
// stayed in a masked export. Every rule is now also read on the text as written, and all they found is
// masked: no rule's match keeps a visible piece, a JWT is masked whole — and what was masked before still is.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { growth, tmpDir } from '../helpers.js';
import { FakeSession, writeTree } from '../../src/demo/fabricate.js';
import { runSnapshot } from '../../src/snapshot/snapshot.js';
import { redact, redactDeep, sealed } from '../../src/core/redact.js';
import { createSession, ingestLine } from '../../src/core/session.js';

const MASK = '‹redacted›';
// Secrets are written with letters of which nothing else holds three in a row (as in rounds 7 to 9): three of
// them in a row in a masked text are a piece of a secret.
const LETTERS = 'QXJKVYWZPB';
const PIECE = new RegExp(`[${LETTERS}]{3}`, 'g');
let seed = 20261210;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 8; };
const body = (n) => { let out = ''; while (out.length < n) out += LETTERS[rnd() % 10]; return out; };
const pieces = (text) => text.match(PIECE) ?? [];
/** Stand-ins next to one another read as one: what is shown between them is what counts. */
const collapsed = (text) => text.replace(/(?:‹redacted›)+/g, MASK);

// The short tokens a rule finds after "_" or "-": each could start inside a longer credential.
const INNER = [
  ['sk-ant-', () => `sk-ant-${body(24)}`],
  ['sk-', () => `sk-${body(30)}`],
  ['sk_live_', () => `sk_live_${body(20)}`],
  ['rk_test_', () => `rk_test_${body(20)}`],
  ['ghp_', () => `ghp_${body(36)}`],
  ['ghs_', () => `ghs_${body(36)}`],
  ['github_pat_', () => `github_pat_${body(40)}`],
  ['glpat-', () => `glpat-${body(24)}`],
  ['glptt-', () => `glptt-${body(24)}`],
  ['whsec_', () => `whsec_${body(32)}`],
  ['npm_', () => `npm_${body(36)}`],
  ['hf_', () => `hf_${body(34)}`],
  ['AIza', () => `AIza${body(36)}`],
  ['AKIA', () => `AKIA${body(16)}`],
  ['xoxb-', () => `xoxb-${body(20)}`],
];
// Longer credentials, each with a token of INNER inside it after `glue`; `dash`: whether "-" may stand inside
// one (a token with a dash in it does not lie inside github_pat_, whose rule stops at a dash).
const OUTER = [
  ['Bearer', true, (g, t) => `Authorization: Bearer ${body(4)}${g}${t}${g}${body(8)}`],
  ['Bearer in a header', true, (g, t) => `curl -H "Authorization: Bearer ${body(12)}${g}${t}" https://api.example.com/v1`],
  ['Basic', true, (g, t) => `Authorization: Basic ${body(4)}${g}${t}${g}${body(6)}==`],
  ['JWT payload', true, (g, t) => `eyJ${body(17)}.${body(12)}${g}${t}${g}${body(6)}.${body(20)}`],
  ['JWT header', true, (g, t) => `eyJ${body(10)}${g}${t}.${body(30)}.${body(20)}`],
  ['JWT signature', true, (g, t) => `eyJ${body(17)}.${body(30)}.${body(6)}${g}${t}`],
  ['AIza', true, (g, t) => `key AIza${body(12)}${g}${t}${g}${body(4)}`],
  ['glpat-', true, (g, t) => `glpat-${body(4)}${g}${t}${g}${body(4)}`],
  ['glptt-', true, (g, t) => `glptt-${body(4)}${g}${t}${g}${body(4)}`],
  ['github_pat_', false, (g, t) => `github_pat_${body(22)}${g}${t}${g}${body(4)}`],
  ['sk-', true, (g, t) => `sk-${body(4)}${g}${t}${g}${body(4)}`],
  ['Slack hook', true, (g, t) => `https://hooks.slack.com/services/${body(9)}${g}${t}/${body(9)}/${body(24)}`],
  ['URL password', true, (g, t) => `https://deploy:${body(6)}${g}${t}${g}${body(6)}@git.example.com/repo`],
  ['password:', true, (g, t) => `password: ${body(6)}${g}${t}${g}${body(6)}`],
  ['"token": "…"', true, (g, t) => `{"token": "${body(6)}${g}${t}${g}${body(6)}"}`],
  ['netrc', true, (g, t) => `machine api.example.com login me password ${body(6)}${g}${t}${g}${body(6)}`],
  ['curl -u', true, (g, t) => `curl -u me:${body(6)}${g}${t}${g}${body(6)} https://api.example.com`],
  ['mysql -p', true, (g, t) => `mysql -u root -p${body(6)}${g}${t}${g}${body(6)} shop`],
];

test('M1: the finding: a token inside a longer credential leaves the longer one masked whole', () => {
  const sk = 'sk-QXJKVYWZPBQXJKVYWZPBQXJKVYWZPB';
  const ghp = `ghp_${'QXJKVYWZPB'.repeat(4)}`;
  const rows = [
    // What the checker showed: head and tail of the longer credential were left.
    [`Authorization: Bearer abc_${sk}`, `Authorization: ${MASK}`],
    [`eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIx_${ghp}.c2lnbmF0dXJlc2ln`, MASK],
    [`curl -H "Authorization: Bearer ya29a0AfB_${ghp}" https://x`, `curl -H "Authorization: ${MASK}" https://x`],
    [`Authorization: Basic dXNl_xoxb-${'QXJKVYWZPB'.repeat(2)}`, `Authorization: Basic ${MASK}`],
    [`key AIzaSyD12345_whsec_${'QXJKVYWZPB'.repeat(3)}`, `key ${MASK}`],
    [`glpat-ab_sk_live_${'QXJKVYWZPB'.repeat(2)}`, MASK],
    [`glptt-ab_npm_${'QXJKVYWZPB'.repeat(4)}`, MASK],
    [`github_pat_11ABCDEFG0123456789_${ghp}`, MASK],
    [`https://hooks.slack.com/services/T0000_${ghp}/B0000/XXXXXXXXXXXXXXXXXXXXXXXX`, `https://hooks.slack.com/services/${MASK}`],
    // A key that a token runs into: the key's rule still finds the key, and its value is masked.
    [`${ghp}password=hunter22`, `${MASK}=${MASK}`],
    // A JWT after "Bearer" whose payload holds "-sk-…": before, the signature after it was left.
    [`Authorization: Bearer eyJ${'a1B2'.repeat(8)}.${'c3D4'.repeat(10)}-sk-${'e5F6'.repeat(8)}.${'g7H8'.repeat(10)}`, `Authorization: ${MASK}`],
    [`Authorization: Bearer eyJ${'a1B2'.repeat(8)}.${'c3D4'.repeat(10)}_hf_${'e5F6'.repeat(9)}.${'g7H8'.repeat(10)}`, `Authorization: ${MASK}`],
  ];
  for (const [text, want] of rows) assert.equal(collapsed(redact(text)), want, text);
});

test('M1: no rule\'s match on the text as written keeps a piece: every short token inside every longer credential, after "_" or "-"', () => {
  const left = [];
  let made = 0;
  for (const [outer, dash, build] of OUTER) {
    for (const [inner, token] of INNER) {
      if (!dash && /-/.test(inner)) continue;
      for (const glue of dash ? ['_', '-'] : ['_']) {
        const text = build(glue, token());
        made += 1;
        const shown = redact(text);
        if (pieces(shown).length) left.push(`${outer} ∋ ${glue}${inner}: ${shown}`);
      }
    }
  }
  assert.ok(made > 400, `${made} texts`);
  assert.deepEqual(left, []);
});

test('M1: a JWT is masked whole, header, payload and signature, whatever its segments hold', () => {
  // Every short token after "-" or "_" in each segment, after "Bearer" and on its own.
  const seg = (n) => body(n);
  const left = [];
  for (const [inner, token] of INNER) {
    for (const glue of ['-', '_']) {
      const jwts = [
        `eyJ${seg(33)}${glue}${token()}.${seg(60)}.${seg(43)}`,
        `eyJ${seg(33)}.${seg(30)}${glue}${token()}${glue}${seg(30)}.${seg(43)}`,
        `eyJ${seg(33)}.${seg(60)}.${seg(20)}${glue}${token()}`,
      ];
      for (const jwt of jwts) {
        for (const [text, want] of [[`Authorization: Bearer ${jwt}`, `Authorization: ${MASK}`], [`X-Id: ${jwt} sent`, `X-Id: ${MASK} sent`]]) {
          const shown = redact(text);
          if (collapsed(shown) !== want) left.push(`${inner} after ${glue}: ${shown}`);
        }
      }
    }
  }
  assert.deepEqual(left, []);
  // Random JWTs over the whole alphabet of the segments, "-" and "_" included: tokens turn up inside them by chance.
  const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const rand = (n) => { let out = ''; for (let i = 0; i < n; i += 1) out += ALPHA[rnd() & 63]; return out; };
  for (let i = 0; i < 3000; i += 1) {
    // A token-shaped run planted in the payload, where chance puts one a few times in 100,000 random JWTs.
    const plant = ['-sk-', '_sk-', '_hf_', '-ghp_', '_glpat-', '-xoxb-'][i % 6];
    const payload = `${rand(150)}${plant}${rand(250)}`;
    const text = `Authorization: Bearer eyJ${rand(33)}.${payload}.${rand(43)}`;
    assert.equal(collapsed(redact(text)), `Authorization: ${MASK}`, text);
  }
});

test('M1: what was masked before still is, and a text with nothing in it is returned as it is', () => {
  // Shapes from the earlier rounds, word for word.
  const rows = [
    ['curl -H "Authorization: Bearer $TOKEN" https://x', 'curl -H "Authorization: Bearer $TOKEN" https://x'],
    ['The header was Authorization: Bearer abcdefghij0123456789ABCDEFGHIJ.', `The header was Authorization: ${MASK}.`],
    [`mcp__srv__ghp_${'a1'.repeat(18)}`, `mcp__srv__${MASK}`],
    [`x_AKIA${'A1'.repeat(8)}_y`, `x_${MASK}_y`],
    ['DB_PASSWORD=hunter2hunter2 npm test', `DB_PASSWORD=${MASK} npm test`],
    [`password: "abc_ghp_${body(36)}"`, `password: "${MASK}"`],
    [`token=getX(ghp_${body(36)})`, `token=${MASK}`],
  ];
  for (const [text, want] of rows) assert.equal(redact(text), want, text);
  const plain = 'npm test -- --grep "token rules" && echo done';
  assert.equal(redact(plain), plain);
  // A masked value stands in an id as one stand-in, as in round 9.
  const mask = (v) => redactDeep(v);
  assert.match(sealed(`id-Bearer abc_sk-${body(30)}`, mask), /^‹redacted›#[0-9a-f]{32}$/);
});

test('M1: in a masked export the longer credential around a token shows nothing, in a command, a reply and a tool\'s name', async () => {
  const root = tmpDir('centaur-claude-');
  const home = tmpDir('centaur-home-');
  const end = Date.now() - 3_600_000;
  const fleet = OUTER.slice(0, 12).map(([, , build], i) => {
    const f = new FakeSession({ id: `${String(i + 1).padStart(8, '0')}-eeee-4eee-8eee-000000000000`, cwd: '/work/app', start: end - 600_000 });
    const secret = build('_', INNER[i % INNER.length][1]());
    f.prompt('Check the API.').tool('Bash', { command: secret }, { text: `sent ${secret}` });
    f.tool(`mcp__srv__${'x'.repeat(180)}-${build('-', `sk-${body(30)}`)}`, { q: 1 }, { text: 'ok' });
    return f.end(`It sent ${secret}.`).endAt(end);
  });
  writeTree(root, fleet);
  const out = path.join(tmpDir('centaur-out-'), 'snap.html');
  const log = console.log;
  console.log = () => {};
  try { await runSnapshot({ root: [root], home, out, redact: true, days: 100_000 }); } finally { console.log = log; }
  const json = /window\.__CENTAUR_SNAPSHOT__ = (.*?);<\/script>/s.exec(fs.readFileSync(out, 'utf8'))[1];
  const text = [root, home].reduce((t, d) => t.split(JSON.stringify(d).slice(1, -1)).join('<tmp>'), json);
  assert.equal(JSON.parse(text).overview.sessions.length, fleet.length);
  assert.deepEqual(pieces(text), []);
});

test('M1: masking stays linear when every credential holds a token', () => {
  const make = (n) => Array.from({ length: n }, (_, i) => `Authorization: Bearer ab${i}_sk-${'Qx'.repeat(15)}_x password=p${i}_ghp_${'Zy'.repeat(18)} eyJ${'a'.repeat(10)}.${'b'.repeat(10)}-sk-${'c'.repeat(24)}.${'d'.repeat(10)}`).join('\n');
  const g = growth(make(8000), make(2000), (text) => { redact(text); });
  assert.ok(g.ok, g.detail);
  const one = (n) => `Bearer x_${'sk-'.repeat(n)}${'a'.repeat(30)}`;
  const h = growth(one(200_000), one(50_000), (text) => { redact(text); });
  assert.ok(h.ok, h.detail);
});

test('the check a command is named by is masked before it is cut', () => {
  const token = `npm_${'QXJKVY'.repeat(6)}`;
  const command = `npm test ${'a'.repeat(575)} ${token}`;
  const mask = (v) => redactDeep(v);
  const f = new FakeSession({ id: '11111111-aaaa-4bbb-8ccc-000000000000', cwd: '/work/app', start: Date.parse('2026-11-30T09:00:00Z') })
    .prompt('go').tool('Bash', { command }, { text: 'ok' });
  const s = createSession({ id: f.id, file: 'm.jsonl', project: 'm', mask });
  f.records.forEach((r, i) => ingestLine(s, JSON.stringify(r), i));
  const [c] = s.commands;
  assert.equal(c.category, 'test');
  assert.ok(!/QXJKVY/.test(c.check ?? ''), c.check);
  assert.ok(!/QXJKVY/.test(c.cmd), c.cmd);
});
