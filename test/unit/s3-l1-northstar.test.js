// Whether a transcript's first request is the session's (the session model's headLost, GROUND-TRUTH §2): the file starts
// mid-chain and a compaction comes before any prompt of the human's. The hook no longer reads transcripts or puts the
// first request back into a session (D_NEW_northstar: test/unit/northstar-pin.test.js); the index still says this of the
// first request it shows (the deck's "첫 프롬프트에서 가져옴").
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, load } from '../helpers.js';
import { normalize } from '../../src/core/normalize.js';

const SID = '44444444-aaaa-4bbb-8ccc-000000000004';
const CWD = '/work/pay';
const WORK = 'Refactor the payment module and add a partial refund endpoint';

/** Claude Code's own work, a compaction, a woken turn, and only then a human prompt. Its first record starts the chain. */
const compactedFirst = () => fake({ id: SID, cwd: CWD }).say('continuing the earlier work').compact().wake('task', { taskId: 'b1' }).end('noted').prompt(WORK).end('ok');
/** The same, in a file that starts mid-chain: its first record follows one the file does not hold (GROUND-TRUTH §2). */
const midChain = () => {
  const f = compactedFirst();
  f.records[0].parentUuid = 'u-not-in-this-file';
  return f;
};
/** Whether normalize names a record's parent: without it no file is seen to start mid-chain. */
const parentRead = normalize(midChain().records[0], 0).parent === 'u-not-in-this-file';

/** A file that starts mid-chain with a slash command of `shape` before its first compaction, then the work. */
const slashMidChain = (shape) => {
  const f = fake({ id: SID, cwd: CWD }).say('continuing the earlier work');
  shape(f);
  f.compact().prompt(WORK).end('ok');
  f.records[0].parentUuid = 'u-not-in-this-file';
  return f;
};
const wrapperOf = (f) => f.records.findLast((r) => r.rowSource === 'local');

test('a transcript compacted before its first prompt has lost its start only when the file starts mid-chain', { skip: !parentRead && 'normalize does not name a record\'s parent' }, () => {
  assert.equal(load(compactedFirst()).headLost, false, 'its first record starts the chain');
  assert.equal(load(midChain()).headLost, true);
  assert.equal(load(fake({ id: SID, cwd: CWD }).prompt(WORK).end('ok').compact().prompt('next part').end('ok')).headLost, false);
  assert.equal(load(fake({ id: SID, cwd: CWD }).prompt('/init').end('ok').compact().prompt(WORK).end('ok')).headLost, false, 'a slash command first: the start is in the file');
});

test('a slash command that ran locally before the first compaction is no request: the session model says the start was lost (C4)', { skip: !parentRead && 'normalize does not name a record\'s parent' }, () => {
  const shapes = {
    '/autocompact, written as local (2.1.337)': [(f) => f.localCommand('autocompact', 'Auto-compact is on'), true],
    'a command that always runs locally': [(f) => { f.localCommand('model', 'Set model'); delete wrapperOf(f).rowSource; }, true],
    'a command its output proves local': [(f) => { f.localCommand('frobnicate', 'done'); delete wrapperOf(f).rowSource; }, true],
    'a command the model answered': [(f) => { f.localCommand('review'); delete wrapperOf(f).rowSource; f.records.pop(); f.say('Reviewing the change.'); }, false],
  };
  for (const [name, [shape, lost]] of Object.entries(shapes)) assert.equal(load(slashMidChain(shape)).headLost, lost, name);
});
