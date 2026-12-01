// windows-2 — With a drive-letter cwd (C:\Users\me\proj), a shell change that names project files
// the Git Bash way (/c/Users/me/proj/…) must take the evidence from "verified" to "stale", and an
// Edit/Write whose file_path is in that form must count as a project change.
//
//   node windows-2.mjs <path-to-a-checkout>
//
// Every case is a small transcript — Edit, `npm test` passes, then the command — folded by the
// checkout's own session model (ingestLine) and judged by its evidenceFor(), which is what the deck
// shows as "Verification".
//
// Differences between the trees: none in the interface used here (FakeSession, createSession,
// ingestLine, evidenceFor). The audited tree exempted "absolute and outside the project"; the
// current tree exempts only scratch paths, so the same scenario is driven unchanged.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] ?? '');
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const done = (verdict, text) => {
  console.log(`${verdict}: ${text}`);
  process.exit({ FIXED: 0, OPEN: 1, UNDECIDED: 2, PARTIAL: 3 }[verdict]);
};

try {
  if (!process.argv[2] || !fs.existsSync(path.join(root, 'src/core/session.js'))) done('UNDECIDED', `not a checkout: ${root}`);
  const { FakeSession } = await load('src/demo/fabricate.js');
  const { createSession, ingestLine } = await load('src/core/session.js');
  const { evidenceFor } = await load('src/core/evidence.js');

  let n = 0;
  /** Evidence of a session in `cwd` after the given steps. */
  const evidence = (cwd, steps) => {
    const f = new FakeSession({ id: `${String(++n).padStart(8, '0')}-aaaa-4bbb-8ccc-000000000000`, cwd, start: Date.parse('2026-11-30T09:00:00Z') });
    f.prompt('go'); steps(f); f.end('done, tests pass');
    const s = createSession({ id: f.id, file: 'mem', project: 'mem' });
    f.records.forEach((r, i) => ingestLine(s, JSON.stringify(r), i));
    const ev = evidenceFor(s);
    return `${ev.state}/${ev.editsAfter}`;
  };
  const edit = (f, p) => f.tool('Edit', { file_path: p, old_string: 'a', new_string: 'b' }, { text: 'ok' });
  const test = (f) => f.tool('Bash', { command: 'npm test' }, { text: 'ok' });
  /** Edit a project file, pass the tests, then run `command` in Git Bash. */
  const afterShell = (cwd, file, command) => evidence(cwd, (f) => { edit(f, file); test(f); f.tool('Bash', { command }, { text: '' }); });

  const C = 'C:\\Users\\me\\proj';
  const CF = 'C:\\Users\\me\\proj\\src\\pay.js';
  const D = 'D:\\Users\\Kim Minsu\\OneDrive - Contoso\\shop-api';
  const DF = `${D}\\src\\pay.js`;
  const T = 'C:\\Users\\me\\AppData\\Local\\Temp\\proj';           // a project that itself lives under the temp directory
  const TF = `${T}\\src\\pay.js`;

  // Controls: the same sequence with spellings both trees understand, and a real scratch write.
  const controls = [
    ['relative path', afterShell(C, CF, "sed -i 's/a/b/' src/pay.js"), 'stale/1'],
    ['C:/ path', afterShell(C, CF, "sed -i 's/a/b/' C:/Users/me/proj/src/pay.js"), 'stale/1'],
    ['no change after the test', evidence(C, (f) => { edit(f, CF); test(f); }), 'verified/0'],
    ['rm in /tmp', afterShell(C, CF, 'rm /tmp/scratch.txt'), 'verified/0'],
    ['redirect into the Windows temp directory', afterShell(C, CF, 'echo x > /c/Users/me/AppData/Local/Temp/scratch.txt'), 'verified/0'],
  ];
  const badControl = controls.filter(([, got, want]) => got !== want);
  if (badControl.length) done('UNDECIDED', `controls failed — ${badControl.map(([l, got, want]) => `${l}: ${got}, expected ${want}`).join(' | ')}`);

  // The finding's inputs first, then close variations. Each must leave the evidence "stale".
  const shellCases = [
    ['sed -i /c/', C, CF, "sed -i 's/a/b/' /c/Users/me/proj/src/pay.js"],
    ['rm /c/', C, CF, 'rm /c/Users/me/proj/src/pay.js'],
    ['mv /c/', C, CF, 'mv /c/Users/me/proj/src/a.js /c/Users/me/proj/src/b.js'],
    ['cp into /c/', C, CF, 'cp /c/Users/me/tmpl/pay.js /c/Users/me/proj/src/pay.js'],
    ['echo > /c/', C, CF, 'echo x > /c/Users/me/proj/src/pay.js'],
    ['sed -i /cygdrive/c/', C, CF, "sed -i 's/a/b/' /cygdrive/c/Users/me/proj/src/pay.js"],
    // variations
    ['sed -i /mnt/c/ (WSL)', C, CF, "sed -i 's/a/b/' /mnt/c/Users/me/proj/src/pay.js"],
    ['sed -i /C/ (upper-case drive)', C, CF, "sed -i 's/a/b/' /C/Users/me/proj/src/pay.js"],
    ['echo >> /c/', C, CF, 'echo x >> /c/Users/me/proj/src/pay.js'],
    ['tee /c/', C, CF, 'echo x | tee /c/Users/me/proj/src/pay.js'],
    ['truncate /c/', C, CF, 'truncate -s 0 /c/Users/me/proj/src/pay.js'],
    ['rm -rf /c/ directory', C, CF, 'rm -rf /c/Users/me/proj/src'],
    ['quoted /d/ path with spaces', D, DF, "sed -i 's/a/b/' \"/d/Users/Kim Minsu/OneDrive - Contoso/shop-api/src/pay.js\""],
    ['rm quoted /d/ path with spaces', D, DF, "rm '/d/Users/Kim Minsu/OneDrive - Contoso/shop-api/src/pay.js'"],
    ['project under Temp, sed -i /c/', T, TF, "sed -i 's/a/b/' /c/Users/me/AppData/Local/Temp/proj/src/pay.js"],
    ['project under Temp, echo > /c/', T, TF, 'echo x > /c/Users/me/AppData/Local/Temp/proj/src/pay.js'],
    ['project under Temp, sed -i /mnt/c/', T, TF, "sed -i 's/a/b/' /mnt/c/Users/me/AppData/Local/Temp/proj/src/pay.js"],
    ['project under Temp, sed -i /cygdrive/c/', T, TF, "sed -i 's/a/b/' /cygdrive/c/Users/me/AppData/Local/Temp/proj/src/pay.js"],
    ['project under Temp, cd /c/… then a relative path', T, TF, "cd /c/Users/me/AppData/Local/Temp/proj && sed -i 's/a/b/' src/pay.js"],
    ['other letter case /c/users/ME', C, CF, "sed -i 's/a/b/' /c/users/ME/proj/src/pay.js"],
    ['cd /c/…/src then rm a relative path', C, CF, 'cd /c/Users/me/proj/src && rm pay.js'],
    ['heredoc into /c/', C, CF, "cat > /c/Users/me/proj/src/pay.js <<'EOF'\nhello\nEOF"],
  ];
  const MAIN = 6;                                              // the first six are the finding's own inputs
  const results = shellCases.map(([label, cwd, file, command]) => [label, afterShell(cwd, file, command), 'stale']);
  // Edit / Write whose file_path is spelled the Git Bash way.
  results.push(['Edit with a /c/ file_path alone', evidence(C, (f) => { edit(f, '/c/Users/me/proj/src/pay.js'); }), 'none']);
  results.push(['Edit, test, Edit with a /c/ file_path', evidence(C, (f) => { edit(f, CF); test(f); edit(f, '/c/Users/me/proj/src/pay.js'); }), 'stale']);
  results.push(['Edit, test, Write with a /c/ file_path', evidence(C, (f) => { edit(f, CF); test(f); f.tool('Write', { file_path: '/c/Users/me/proj/src/new.js', content: 'x\n' }, { text: 'ok' }); }), 'stale']);
  results.push(['project under Temp: Edit, test, Edit with a /c/ file_path', evidence(T, (f) => { edit(f, TF); test(f); edit(f, '/c/Users/me/AppData/Local/Temp/proj/src/pay.js'); }), 'stale']);

  const wrong = results.filter(([, got, want]) => got.split('/')[0] !== want);
  const mainWrong = results.slice(0, MAIN).concat([results[shellCases.length]]).filter(([, got, want]) => got.split('/')[0] !== want);
  const list = (rows) => rows.map(([l, got, want]) => `${l} → ${got.split('/')[0]} (expected ${want})`).join(' | ');
  if (!wrong.length) done('FIXED', `all ${results.length} Git Bash / Cygwin / WSL spellings of a project file are counted as a change after the passing test (sed -i /c/… → ${results[0][1].split('/')[0]}, Edit with /c/ path → ${results[shellCases.length][1].split('/')[0]})`);
  if (mainWrong.length) done('OPEN', `a passed check still reads as current after these changes — ${list(wrong)}`);
  done('PARTIAL', `the finding's own inputs are right, these still go wrong — ${list(wrong)}`);
} catch (err) {
  done('UNDECIDED', `harness failed: ${err?.stack?.split('\n').slice(0, 2).join(' ') ?? err}`);
}
