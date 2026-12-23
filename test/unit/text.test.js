// One spelling of a mounted drive (src/core/text.js), read by each of its readers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake, tmpDir } from '../helpers.js';
import { writeTree } from '../../src/demo/fabricate.js';
import { wholePath } from '../../src/core/evidence.js';
import { MOUNTED, MOUNTED_DRIVE, isWithin, relPath } from '../../src/core/text.js';
import { State } from '../../src/store/state.js';
import { Desk } from '../../src/store/desk.js';
import { Index } from '../../src/store/index.js';

/** How many of the calls that wrote `written` (one each) from the directory `cwd` the index reads as edits of `asked`. */
async function editsOf(asked, written, cwd, win) {
  const f = fake({ cwd }).prompt('go');
  for (const p of written) f.tool('Write', { file_path: p, content: 'x' });
  f.end('ok');
  const root = tmpDir('centaur-claude-');
  writeTree(root, [f]);
  const state = new State(tmpDir('centaur-home-'), () => f.clock);
  const index = new Index({ roots: [root], state, desk: new Desk({ state, clock: () => f.clock }), now: () => f.clock, isAlive: () => true });
  await index.scan();
  return (await index.fileEdits(f.id, asked, { home: '/nonexistent-home', tmp: '/nonexistent-tmp', state: '/nonexistent-home/.centaur', claude: '/nonexistent-home/.claude', win })).calls.length;
}

test('a drive written the Git Bash, Cygwin and WSL way is the same drive to every reader, and a folder to a session on a POSIX path', async () => {
  const drive = ['/c/Repo/src/A.ts', '/C/Repo/src/A.ts', '/cygdrive/c/Repo/src/A.ts', '/mnt/c/Repo/src/A.ts'];
  const folder = ['/cd/Repo/src/A.ts', '/mnt/Repo/src/A.ts', '/cygdrive/Repo/src/A.ts', '/home/c/Repo/src/A.ts'];
  for (const p of drive) {
    assert.deepEqual([relPath(p, 'C:\\Repo'), wholePath(p, 'C:\\Repo').toLowerCase()], ['src/A.ts', 'c:/repo/src/a.ts'], p);
    assert.deepEqual([relPath(p, '/work'), wholePath(p, '/work')], [p, p], `${p} from /work`);
  }
  for (const p of folder) assert.deepEqual([relPath(p, 'C:\\Repo'), wholePath(p, 'C:\\Repo')], [p, p], p);
  assert.equal(await editsOf('C:\\Repo\\src\\A.ts', [...drive, ...folder], 'C:\\Repo', true), drive.length);
  assert.equal(await editsOf(drive[0], drive, '/work', false), 1);
});

test('the drive alone is the drive to MOUNTED_DRIVE only: a path to a file goes on after it', () => {
  for (const p of ['/c', '/cygdrive/c', '/mnt/c']) {
    assert.deepEqual([p.replace(MOUNTED, '$1:/'), p.replace(MOUNTED_DRIVE, '$1:')], [p, 'c:'], p);
    assert.deepEqual([`${p}/x`.replace(MOUNTED, '$1:/'), `${p}/x`.replace(MOUNTED_DRIVE, '$1:')], ['c:/x', 'c:/x'], p);
    assert.deepEqual([relPath(p, 'C:\\Repo'), wholePath(p, 'C:\\Repo')], [p, p], p);
  }
});

test('relPath: a separator written twice after the directory is one: what is left is a path inside it, never one from a root', () => {
  for (const [p, cwd] of [['C:\\Repo\\\\src\\A.ts', 'C:\\Repo'], ['/c/Repo//src/A.ts', 'C:\\Repo'], ['/work/shop//src/A.ts', '/work/shop'], ['\\\\Host\\Share\\Repo\\\\src\\A.ts', '\\\\Host\\Share\\Repo']]) {
    assert.equal(relPath(p, cwd), 'src/A.ts', p);
  }
  assert.equal(relPath('//Host/Share/A.ts', 'C:\\Repo'), '//Host/Share/A.ts', 'outside the directory: as it was written');
});

test('relPath and isWithin: the case of a letter tells no two folders apart on a drive or a network share, and does on a POSIX path', () => {
  for (const [p, cwd, rel] of [
    ['c:\\repo\\Src\\A.ts', 'C:\\Repo', 'Src/A.ts'], ['\\\\host\\share\\repo\\Src\\A.ts', '\\\\Host\\Share\\Repo', 'Src/A.ts'], ['//HOST/share/repo/Src/A.ts', '\\\\Host\\Share\\Repo\\', 'Src/A.ts'],
    ['/Work/shop/Src/A.ts', '/work/shop', '/Work/shop/Src/A.ts'], ['\\\\host\\share\\repository\\A.ts', '\\\\Host\\Share\\Repo', '//host/share/repository/A.ts'], ['//c/repo/A.ts', '//C/Repo', 'A.ts'], ['/c/repo/A.ts', '//C/Repo', '/c/repo/A.ts'],
  ]) {
    const inside = rel === 'Src/A.ts' || rel === 'A.ts';
    assert.deepEqual([relPath(p, cwd), isWithin(p, cwd)], [rel, inside], `${p} from ${cwd}`);
  }
  assert.deepEqual([isWithin('\\\\host\\share\\repo', '\\\\Host\\Share\\Repo'), isWithin('/Work/shop', '/work/shop')], [true, false]);
});
