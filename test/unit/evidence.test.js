import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { redact } from '../../src/core/redact.js';

const F = '/work/shop-api/a.js';
const edit = (f) => f.tool('Edit', { file_path: F, old_string: 'a', new_string: 'b' });

test('a check whose exit status was hidden behind a pipe proves nothing either way', () => {
  const piped = edit(fake().prompt('go')).tool('Bash', { command: 'npm test 2>&1 | tail -20' }, { text: '3 failing' });
  assert.equal(evidenceFor(load(piped)).state, 'unclear');
});

test('text that merely mentions a test command is not a check', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: "cat > notes.md <<'EOF'\nnpm test\nEOF" }, { text: '' }).tool('Bash', { command: 'git commit -qm "make npm test pass"' }, { text: '' });
  assert.equal(evidenceFor(load(f)).state, 'none');
});

test('a file rewritten from the shell after a passing check makes it stale', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).tool('Bash', { command: "sed -i 's/a/b/' src/pay.js" }, { text: '' });
  const ev = evidenceFor(load(f));
  assert.deepEqual([ev.state, ev.editsAfter], ['stale', 1]);
});

test('files written outside the project (scratch notes, temp scripts) do not make a check stale', () => {
  const f = edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }).tool('Write', { file_path: '/tmp/scratch/notes.md', content: 'x' });
  assert.equal(evidenceFor(load(f)).state, 'verified');
  assert.equal(evidenceFor(load(fake().prompt('go').tool('Write', { file_path: '/tmp/scratch/notes.md', content: 'x' }))).state, 'na');
});

test('changes made only from the shell still count as changes', () => {
  const f = fake().prompt('go').tool('Bash', { command: "cat > src/a.js <<'EOF'\nx\nEOF" }, { text: '' });
  assert.equal(evidenceFor(load(f)).state, 'none');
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

test('a run carries the line its check was typed on (checkLine), from the session\'s command and from a subagent\'s run; anything else is null (FEED-1)', () => {
  const s = load(edit(fake().prompt('go')).tool('Bash', { command: "cat > N.md <<'EOF'\nnpm test\nEOF\nnpm test" }, { error: 'Exit code 1' }));
  assert.deepEqual(s.commands.map((c) => c.checkLine), [3], 'session.js records analyzeCommand\'s `line`: the check, not the heredoc line');
  const extra = { runs: [
    { ts: 1, cmd: 'x\nnpm run lint', check: 'npm run lint', category: 'lint', ok: true, masked: false, background: false, agentId: 'a1', checkLine: 1 },
    { ts: 2, cmd: 'npm run build', check: 'npm run build', category: 'build', ok: true, masked: false, background: false, agentId: 'a1', checkLine: '0' },
  ] };
  const ev = evidenceFor(s, extra);
  assert.deepEqual(ev.runs.map((r) => [r.category, r.checkLine]), [['lint', 1], ['build', null], ['test', 3]]);
  assert.equal(evidenceFor(load(edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }))).runs[0].checkLine, 0);
  const none = load(edit(fake().prompt('go')).tool('Bash', { command: 'npm test' }, { text: 'ok' }));
  delete none.commands[0].checkLine;
  assert.equal(evidenceFor(none).runs[0].checkLine, null, 'a command that records none');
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
