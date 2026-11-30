import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { classifyCommand, evidenceFor } from '../../src/core/evidence.js';
import { redact } from '../../src/core/redact.js';

const F = '/work/shop-api/a.js';
const edit = (f) => f.tool('Edit', { file_path: F, old_string: 'a', new_string: 'b' });

test('commands are categorised by what they verify', () => {
  const cases = {
    'npm test': 'test', 'cd api && pnpm run test:unit': 'test', 'node --test test/': 'test', 'node scripts/test.js unit': 'test', 'python -m pytest -q': 'test',
    'go test ./...': 'test', 'npx playwright test': 'test', 'npx tsc --noEmit': 'typecheck', 'ruff check .': 'lint', 'npm run build': 'build',
    'git status': 'git', 'cd x && gh pr list': 'git', 'npm install': 'install', 'ls -la': 'other', 'echo "run the test later"': 'other',
  };
  for (const [cmd, want] of Object.entries(cases)) assert.equal(classifyCommand(cmd), want, cmd);
});

test('no edits means verification is not applicable', () => {
  assert.equal(evidenceFor(load(fake().prompt('go').tool('Bash', { command: 'npm test' }, { text: 'ok' }))).state, 'na');
});

test('edits with no observed check are unverified', () => {
  const ev = evidenceFor(load(edit(fake().prompt('go'))));
  assert.deepEqual([ev.state, ev.editsAfter], ['none', 1]);
});

test('a passing check after the last edit verifies; an edit after it makes it stale', () => {
  const ok = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' });
  assert.equal(evidenceFor(load(ok)).state, 'verified');
  const ev = evidenceFor(load(edit(ok)));
  assert.deepEqual([ev.state, ev.editsAfter], ['stale', 1]);
});

test('a failing latest check is failing, and a still-running one is ignored', () => {
  const failing = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).tool('Bash', { command: 'npm test' }, { error: 'Exit code 1' });
  assert.equal(evidenceFor(load(failing)).state, 'failing');
  const running = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).pending('Bash', { command: 'npm test' });
  assert.equal(evidenceFor(load(running)).state, 'verified');
});

test('redaction masks credentials but keeps the surrounding text readable', () => {
  const out = redact('key sk-ant-api03-AAAABBBBCCCCDDDDEEEEFFFF and ghp_abcdefghijklmnopqrstuvwxyz0123456789 then API_KEY="s3cr3t-value-123" ok');
  assert.ok(!out.includes('AAAABBBBCCCC') && !out.includes('abcdefghijklmnopqrstuvwxyz') && !out.includes('s3cr3t-value-123'));
  assert.ok(out.startsWith('key ') && out.endsWith(' ok') && out.includes('API_KEY='));
  assert.equal(redact('plain text with no secrets'), 'plain text with no secrets');
});

test('redaction can also mask e-mail addresses on request', () => {
  assert.equal(redact('mail me@example.com now'), 'mail me@example.com now');
  assert.equal(redact('mail me@example.com now', { emails: true }), 'mail ‹email› now');
});
