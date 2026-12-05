// Wave B, lane L6: the terminals' environment fixes — doctor's word in a status line's command, one browser launcher,
// the skills' path to the CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { staleStatusLines } from '../../src/cli/doctor.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('doctor reads the path an option carries after "=" (--then=<path>), not the whole word, so a path that is there is not "no longer there"', () => {
  const bin = '/home/me/.claude/plugins/cache/centaur-tower/centaur/0.3.0/bin/centaur.js';
  const line = '/home/me/.claude/plugins/cache/other/line/1.0/line.sh';
  const exists = (p) => p === bin || p === line;
  const entry = (command) => [{ file: '/home/me/.claude/settings.json', scope: 'user', command }];
  const o = { exists, orphaned: () => false, home: '/home/me' };
  assert.deepEqual(staleStatusLines(entry(`node ${bin} statusline --then=${line}`), o), [], 'both paths are there');
  assert.deepEqual(staleStatusLines(entry(`node ${bin} statusline --then='${line}'`), o), [], 'quoted after "="');
  // One that is not there is still said, by the word the entry wrote.
  const gone = staleStatusLines(entry(`node ${bin} statusline --then=/home/me/.claude/plugins/cache/other/line/0.9/line.sh`), o);
  assert.equal(gone.length, 1, JSON.stringify(gone));
  assert.match(gone[0].detail, /--then=\/home\/me\/\.claude\/plugins\/cache\/other\/line\/0\.9\/line\.sh, which is no longer there/);
  // bash leaves a `~` after "=" in an argument as it is: it is not guessed at here either.
  assert.deepEqual(staleStatusLines(entry(`node ${bin} statusline --then=~/.claude/plugins/cache/x/y/0.1/z.sh`), o), []);
});
