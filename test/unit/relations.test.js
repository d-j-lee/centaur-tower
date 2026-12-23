// The six wrong relations 0.7.0 puts right: one test for each, each of which 0.6.0 fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { buildStory } from '../../src/core/story.js';
import { decisionsOf, sinceOf } from '../../src/core/flow.js';

test('row 2: the same number in two repositories is two pull requests', () => {
  const s = load(fake().prompt('go').prLink(7, { repo: 'acme/shop-api' }).tick(1000).prLink(7, { repo: 'acme/web' }).end('ok'));
  const rows = decisionsOf({ intents: s.intents, story: buildStory(s), commands: s.commands, prs: s.prs }).filter((d) => d.kind === 'pr');
  assert.deepEqual(rows.map((d) => [d.outcome, d.repo, d.number]), [['opened', 'acme/shop-api', 7], ['opened', 'acme/web', 7]]);
  assert.deepEqual(sinceOf(s, null).outbound, { push: 0, pr: 2 });
});
