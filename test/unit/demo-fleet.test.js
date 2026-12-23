// The demo's fleet is one a person could have (src/demo/scenarios.js): what its sessions say of each other can be true.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemo } from '../../src/demo/scenarios.js';
import { isScratchPath } from '../../src/core/text.js';

const NOW = Date.parse('2026-12-23T09:00:00.000Z');
/** The checkout a path is in: a worktree under .claude/worktrees is one of its own, else /work/<name>. */
const checkoutOf = (p) => /^\/work\/[^/]+\/\.claude\/worktrees\/[^/]+/.exec(p)?.[0] ?? /^\/work\/[^/]+/.exec(p)?.[0] ?? null;
/** From a session's first record to its last, or to now while its process runs. */
function spanOf(s) {
  const at = s.records.map((r) => Date.parse(r.timestamp)).filter(Number.isFinite);
  return [Math.min(...at), s.registry ? NOW : Math.max(...at)];
}
const name = (s) => `${s.name} (${s.cwd}, ${s.branch})`;

test('no two sessions of the demo that overlap in time share a checkout on two branches', () => {
  const { sessions } = buildDemo(NOW);
  const clash = [];
  for (const [i, a] of sessions.entries()) {
    for (const b of sessions.slice(i + 1)) {
      const [[aFrom, aTo], [bFrom, bTo]] = [spanOf(a), spanOf(b)];
      if (checkoutOf(a.cwd) === checkoutOf(b.cwd) && a.branch !== b.branch && aFrom <= bTo && bFrom <= aTo) clash.push(`${name(a)} with ${name(b)}`);
    }
  }
  assert.deepEqual(clash, []);
});

test('every file a session of the demo reads or writes is in the checkout it stands in, or a scratch file', () => {
  const { sessions } = buildDemo(NOW);
  const stray = [];
  let seen = 0;
  for (const s of sessions) {
    const calls = s.records.flatMap((r) => (Array.isArray(r.message?.content) ? r.message.content : [])).filter((b) => b.type === 'tool_use');
    for (const { input } of calls) {
      for (const p of [input?.file_path, input?.path]) {
        if (typeof p !== 'string' || !p.startsWith('/')) continue;
        seen += 1;
        if (checkoutOf(p) !== checkoutOf(s.cwd) && !isScratchPath(p)) stray.push(`${name(s)}: ${p}`);
      }
    }
  }
  assert.ok(seen > 40, `${seen} paths looked at`);
  assert.deepEqual(stray, []);
});
