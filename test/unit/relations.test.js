// The six wrong relations 0.7.0 puts right: one test for each, each of which 0.6.0 fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { evidenceFor } from '../../src/core/evidence.js';
import { buildStory } from '../../src/core/story.js';
import { decisionsOf, sinceOf } from '../../src/core/flow.js';

test('the same number in two repositories is two pull requests', () => {
  const s = load(fake().prompt('go').prLink(7, { repo: 'acme/shop-api' }).tick(1000).prLink(7, { repo: 'acme/web' }).end('ok'));
  const rows = decisionsOf({ intents: s.intents, story: buildStory(s), commands: s.commands, prs: s.prs }).filter((d) => d.kind === 'pr');
  assert.deepEqual(rows.map((d) => [d.outcome, d.repo, d.number]), [['opened', 'acme/shop-api', 7], ['opened', 'acme/web', 7]]);
  assert.deepEqual(sinceOf(s, null).outbound, { push: 0, pr: 2 });
});

test('a failed check whose line ends in git diff is not verified', () => {
  const s = load(fake().prompt('고쳐줘').tool('Edit', { file_path: '/work/shop-api/src/pay.js', old_string: 'a', new_string: 'b' })
    .tool('Bash', { command: 'npm test && git diff --stat' }, { text: '1 failing' }).end('끝'));
  const ev = evidenceFor(s);
  assert.deepEqual([ev.state, ev.checks], ['unclear', { test: 'masked' }]);
});
