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
  // A --then value is a command (`centaur statusline --setup` writes `--then '<command>'`): its own words are the paths.
  assert.deepEqual(staleStatusLines(entry(`node ${bin} statusline --then 'node ${line}'`), o), [], 'a command as its own word');
  assert.deepEqual(staleStatusLines(entry(`node ${bin} statusline --then='node ${line}'`), o), [], 'a command after "="');
  const old = '/home/me/.claude/plugins/cache/other/line/0.9/line.sh';
  for (const command of [`node ${bin} statusline --then 'node ${old} --x'`, `node ${bin} statusline --then="bash ${old}"`]) {
    const said = staleStatusLines(entry(command), o);
    assert.equal(said.length, 1, `${command}: ${JSON.stringify(said)}`);
    assert.match(said[0].detail, new RegExp(`run ${old.replace(/[.]/g, '\\.')}, which is no longer there`), said[0].detail);
  }
});

test('doctor reads a word with a space as one path, as statusline --setup writes it — only a --then value is a command of its own (spaced, non-ASCII and Windows paths)', async () => {
  const { setupSnippet } = await import('../../src/cli/statussetup.js');
  const slashed = (p) => p.replaceAll('\\', '/');
  const entry = (command) => [{ file: 'settings.json', scope: 'user', command }];
  const homes = [
    ['win32', 'C:\\Users\\John Smith'], ['linux', '/home/John Smith'], ['darwin', '/Users/me/Library/Application Support/x'],
    ['linux', '/home/김 철수'], ['win32', 'D:\\사용자\\이 름'],
  ];
  for (const [platform, home] of homes) {
    const bin = `${home}${platform === 'win32' ? '\\' : '/'}.claude/plugins/cache/m/centaur/1.0.0/bin/centaur.js`;
    const old = `${home}/.claude/plugins/cache/other/line/0.9/line.js`;
    const now = `${home}/.claude/plugins/cache/other/line/1.0/line.js`;
    // The entry `centaur statusline --setup` prints for a bin in the cache, keeping an existing line that runs a cached file.
    for (const kept of [now, old]) {
      const { command } = setupSnippet({ platform, binPath: bin, existing: `node "${kept}" --x` });
      assert.ok(command && command.includes('--then'), `${platform} ${home}: ${command}`);
      for (const [binThere, lineThere] of [[true, true], [false, true], [true, false], [false, false]]) {
        if (!lineThere && kept === now) continue;
        const there = new Set([...(binThere ? [slashed(bin)] : []), ...(lineThere ? [slashed(kept)] : [])]);
        const o = { exists: (p) => there.has(slashed(p)), orphaned: () => false, home };
        const said = staleStatusLines(entry(command), o);
        const want = [...(binThere ? [] : [slashed(bin)]), ...(lineThere ? [] : [kept])];
        assert.equal(said.length, want.length, `${platform} ${command} (bin ${binThere}, line ${lineThere}): ${JSON.stringify(said)}`);
        said.forEach((s, i) => assert.ok(s.detail.includes(` run ${want[i]}, which is no longer there`), `${command}: ${s.detail}`));
      }
    }
  }
  // A Windows path written by hand with backslashes in double quotes: bash keeps them, and the whole of it is the path.
  const win = 'C:\\Users\\John Smith\\.claude\\plugins\\cache\\m\\centaur\\1.0.0\\bin\\centaur.js';
  const o = (there) => ({ exists: (p) => there && p === win, orphaned: () => false, home: 'C:\\Users\\John Smith' });
  assert.deepEqual(staleStatusLines(entry(`node "${win}" statusline`), o(true)), []);
  const gone = staleStatusLines(entry(`node "${win}" statusline`), o(false));
  assert.equal(gone.length, 1, JSON.stringify(gone));
  assert.ok(gone[0].detail.includes(` run ${win}, which is no longer there`), gone[0].detail);
  // An option other than --then carries a path, not a command, after "=" too: a space in it does not part it.
  const spaced = '/home/John Smith/.claude/plugins/cache/other/line/0.9/line.sh';
  const at = (there) => ({ exists: (p) => there && p === spaced, orphaned: () => false, home: '/home/John Smith' });
  assert.deepEqual(staleStatusLines(entry(`my-line '--file=${spaced}'`), at(true)), []);
  const said = staleStatusLines(entry(`my-line '--file=${spaced}'`), at(false));
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.ok(said[0].detail.includes(` run --file=${spaced}, which is no longer there`), said[0].detail);
});

test('doctor reads --then as a command line only where centaur\'s own statusline takes it: another tool\'s --then value is one path, spaces and all', () => {
  const entry = (command) => [{ file: 'settings.json', scope: 'user', command }];
  for (const [home, sep] of [['/home/John Smith', '/'], ['C:\\Users\\John Smith', '\\']]) {
    const line = (v) => `${home}${sep}.claude${sep}plugins${sep}cache${sep}m${sep}other${sep}${v}${sep}line.js`;
    // The path Windows reads is the same file whichever separator the entry wrote.
    const slashed = (p) => p.replaceAll('\\', '/');
    const o = (there) => ({ exists: (p) => there && slashed(p) === slashed(line('1.0')), orphaned: () => false, home });
    for (const value of [line('1.0'), slashed(line('1.0'))]) {
      if (sep === '\\') assert.equal(path.win32.basename(value), 'line.js', value);
      for (const command of [`other-tool --then '${value}'`, `other-tool '--then=${value}'`, `other-tool --x 1 --then "${value}" --y`]) {
        assert.deepEqual(staleStatusLines(entry(command), o(true)), [], `${command}: the path is there`);
        const said = staleStatusLines(entry(command), o(false));
        assert.equal(said.length, 1, `${command}: ${JSON.stringify(said)}`);
        assert.ok(said[0].detail.includes(` run ${command.includes('--then=') ? '--then=' : ''}${value}, which is no longer there`), said[0].detail);
      }
    }
    // Another tool's --then that holds a command line (it does not start like a path): its words are the paths, so a
    // file it runs that is there is not said gone, and one that is gone is named whole.
    for (const there of [true, false]) {
      const cmd = `other-tool --then 'node "${line('1.0')}" --x'`;
      const said = staleStatusLines(entry(cmd), o(there));
      assert.equal(said.length, there ? 0 : 1, `${cmd} (${there ? 'there' : 'gone'}): ${JSON.stringify(said)}`);
      if (!there) assert.ok(said[0].detail.includes(` run ${line('1.0')}, which is no longer there`), said[0].detail);
    }
    // centaur's own --then, in the same entry after another command, is still a command line: its words are the paths.
    const bin = `${home}${sep}.claude${sep}plugins${sep}cache${sep}m${sep}centaur${sep}1.0.0${sep}bin${sep}centaur.js`;
    const both = (there) => ({ exists: (p) => there.includes(slashed(p)), orphaned: () => false, home });
    for (const command of [`cd /tmp && node '${bin}' statusline --then 'node "${line('0.9')}" --x'`, `other-tool --then '${line('1.0')}'; node '${bin}' statusline --then 'node "${line('0.9')}"'`]) {
      const said = staleStatusLines(entry(command), both([slashed(bin), slashed(line('1.0'))]));
      assert.equal(said.length, 1, `${command}: ${JSON.stringify(said)}`);
      assert.ok(said[0].detail.includes(` run ${line('0.9')}, which is no longer there`), said[0].detail);
    }
  }
});

test('another tool\'s --then that starts with ${HOME} is one path, as one that starts with $HOME or ~ is: a space in it does not part it', () => {
  const home = '/home/me';
  const real = `${home}/.claude/plugins/cache/m/centaur/1.0.0/My Bin/centaur.js`;
  const entry = (command) => [{ file: 'settings.json', scope: 'user', command }];
  for (const start of ['${HOME}', '$HOME', '~']) {
    const value = `${start}/.claude/plugins/cache/m/centaur/1.0.0/My Bin/centaur.js`;
    // (a `~` after "=" is not read as home: bash leaves it as it is there)
    for (const command of [`other-tool --then '${value}'`, ...(start === '~' ? [] : [`other-tool '--then=${value}'`])]) {
      for (const there of [true, false]) {
        const said = staleStatusLines(entry(command), { exists: (p) => there && p === real, orphaned: () => false, home });
        assert.equal(said.length, there ? 0 : 1, `${command} (${there ? 'there' : 'gone'}): ${JSON.stringify(said)}`);
        if (!there) assert.ok(said[0].detail.includes(` run ${command.includes('--then=') ? '--then=' : ''}${value}, which is no longer there`), said[0].detail);
      }
    }
  }
});

test('another tool\'s --then that starts like a path but is no file there is read as a command line too, when it runs a file in the cache: an absolute interpreter, a ./script, a path an option carries after "="', () => {
  const home = '/home/me';
  const file = `${home}/.claude/plugins/cache/m/centaur/1.0.0/bin/centaur.js`;
  const entry = (command) => [{ file: 'settings.json', scope: 'user', command }];
  const o = (there) => ({ exists: (p) => there && p === file, orphaned: () => false, home });
  // [the value, the word the warning names when the file is gone]
  const values = [`/usr/bin/node "${file}" --x`, `./run.sh "${file}"`, `/usr/bin/node ${file}`, `C:/nodejs/node.exe "${file}"`, `${'${HOME}'}/bin/run "${file}" --x`].map((v) => [v, file]);
  // The interpreter takes the file as an option's value, as look() reads one (`--file=<path>`).
  values.push([`/usr/bin/node --script=${file}`, `--script=${file}`], [`/usr/bin/node "--script=${file}" --x`, `--script=${file}`]);
  for (const [value, word] of values) {
    for (const command of [`other-tool --then '${value}'`, `other-tool '--then=${value}'`]) {
      assert.deepEqual(staleStatusLines(entry(command), o(true)), [], `${command}: the file it runs is there`);
      const said = staleStatusLines(entry(command), o(false));
      assert.equal(said.length, 1, `${command} (gone): ${JSON.stringify(said)}`);
      assert.ok(said[0].detail.includes(` run ${word}, which is no longer there`), `${command}: ${said[0].detail}`);
    }
  }
});

test('one browser launcher for the tower and the cockpit: no shell reads the link, so a `&` in it stays in the link (WIN-1)', async () => {
  const { openBrowser } = await import('../../src/cli/browser.js');
  const link = 'http://127.0.0.1:7373/?ticket=abc&next=%2Fs%2Fx';
  const RUNDLL = 'C:\\Windows\\System32\\rundll32.exe';
  const system = { SystemRoot: 'C:\\Windows' };
  const there = (p) => p === RUNDLL;
  for (const [platform, cmd, args] of [['win32', RUNDLL, ['url.dll,FileProtocolHandler', link]], ['darwin', 'open', [link]], ['linux', 'xdg-open', [link]]]) {
    const ran = [];
    const run = (c, a, o) => { ran.push([c, a, o.detached]); return { on() { return this; }, unref() {} }; };
    assert.equal(openBrowser(link, { platform, run, env: system, exists: there }), true);
    assert.deepEqual(ran, [[cmd, args, true]], platform);
  }
  // Windows: rundll32 from the system's own place (D53), never whatever PATH finds first — a deep link (D89) goes the same
  // way; the first of SystemRoot, windir and C:\Windows that holds it; nowhere, no launcher at all.
  const ranWin = (env, exists) => { const ran = []; const ok = openBrowser(link, { platform: 'win32', env, exists, run: (c) => { ran.push(c); return { on() { return this; }, unref() {} }; } }); return { ok, ran }; };
  assert.deepEqual(ranWin({ SystemRoot: 'D:\\Win', PATH: 'C:\\fake' }, (p) => p === 'D:\\Win\\System32\\rundll32.exe'), { ok: true, ran: ['D:\\Win\\System32\\rundll32.exe'] });
  assert.deepEqual(ranWin({ SystemRoot: 'D:\\gone', windir: 'E:\\W' }, (p) => p === 'E:\\W\\System32\\rundll32.exe'), { ok: true, ran: ['E:\\W\\System32\\rundll32.exe'] });
  assert.deepEqual(ranWin({}, () => false), { ok: false, ran: [] }, 'no rundll32 in the system\'s place: nothing started, false');
  assert.equal(openBrowser(link, { platform: 'linux', run: () => { throw new Error('ENOENT'); } }), false, 'no launcher: false, never a throw');
  // Every caller reads this one: no other definition is left under src.
  const defined = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') && /function openBrowser\b/.test(fs.readFileSync(p, 'utf8'))) defined.push(path.relative(ROOT, p).replaceAll('\\', '/'));
    }
  };
  walk(path.join(ROOT, 'src'));
  assert.deepEqual(defined, ['src/cli/browser.js']);
  assert.match(fs.readFileSync(path.join(ROOT, 'src/cli/tower.js'), 'utf8'), /import \{ openBrowser \} from '\.\/browser\.js';/);
});

test('a skill that runs centaur names the plugin\'s CLI by ${CLAUDE_PLUGIN_ROOT}, as the hooks do, not by where the skill sits', () => {
  const skills = path.join(ROOT, 'skills');
  const running = [];
  for (const name of fs.readdirSync(skills)) {
    const file = path.join(skills, name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (!/`centaur \w/.test(text)) continue;
    running.push(name);
    assert.doesNotMatch(text, /two levels above/, `${name}: a skill's own directory is not the plugin's`);
    const forms = [...text.matchAll(/`node "\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)" (\w+)/g)];
    assert.ok(forms.length > 0, `${name}: ${text}`);
    for (const [, rel, command] of forms) {
      assert.equal(rel, 'bin/centaur.js', name);
      assert.ok(text.includes(`\`centaur ${command}`), `${name}: the same command as on the PATH`);
    }
  }
  assert.deepEqual(running.sort(), ['glance', 'snapshot']);
  // The hooks reach the CLI the same way.
  assert.match(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8'), /"\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/centaur\.js"/);
  assert.ok(fs.existsSync(path.join(ROOT, 'bin', 'centaur.js')));
});
