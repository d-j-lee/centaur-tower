import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resumeLine, shellOf, SHELLS } from '../../web/js/shellquote.js';
import { setLang } from '../../web/js/i18n.js';
import { tmpDir } from '../helpers.js';

const ID = '7d3f2c1a-5b6e-4c8d-9f0a-1b2c3d4e5f60';

// ── How each shell reads a pasted line. PowerShell and cmd.exe cannot run here; these models of their documented
// syntax are the audit's (test/audit/windows-7.mjs), which judged the copied line the same way. ─────────────────
const PS_SPECIAL = { 0: '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
const PS_QUOTES = "'\u2018\u2019\u201a\u201b";
function powershellStatements(text, version) {
  const statements = [];
  let words = [];
  let cur = null;
  const word = () => (cur ??= { text: '', expands: false });
  const endWord = () => { if (cur) { words.push(cur); cur = null; } };
  const endStatement = () => { endWord(); if (words.length) statements.push(words); words = []; };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (PS_QUOTES.includes(c)) {
      // PowerShell takes the typographic single quotes for ' too, and a doubled one for itself
      word();
      for (i += 1; ; i += 1) {
        if (i >= text.length) return { error: 'a string is never closed' };
        if (PS_QUOTES.includes(text[i])) { if (PS_QUOTES.includes(text[i + 1] ?? '\0')) { cur.text += text[i]; i += 1; continue; } break; }
        cur.text += text[i];
      }
    } else if (c === '"') {
      word();
      for (i += 1; ; i += 1) {
        if (i >= text.length) return { error: 'a string is never closed' };
        const d = text[i];
        if (d === '`') { i += 1; cur.text += PS_SPECIAL[text[i]] ?? text[i] ?? ''; continue; }
        if (d === '"') { if (text[i + 1] === '"') { cur.text += '"'; i += 1; continue; } break; }
        if (d === '$' && /[A-Za-z_({?$^:]/.test(text[i + 1] ?? '')) cur.expands = true;
        cur.text += d;
      }
    } else if (c === ';' || c === '\n') endStatement();
    else if (c === '\r' || c === ' ' || c === '\t') endWord();
    else if ((c === '&' || c === '|') && text[i + 1] === c) {
      if (version < 7) return { error: `"${c}${c}" is a parse error before PowerShell 7` };
      i += 1; endStatement();
    } else if (c === '`') { i += 1; word().text += PS_SPECIAL[text[i]] ?? text[i] ?? ''; } else if ('&|(){}<>'.includes(c)) return { error: `an unquoted "${c}" is an operator to PowerShell` };
    else { if (c === '$') word().expands = true; word().text += c; }
  }
  endStatement();
  return { statements };
}
const PS_CD = new Set(['cd', 'chdir', 'sl', 'set-location', 'pushd', 'push-location']);
function powershellFlaw(text, cwd, id, version) {
  const read = powershellStatements(text, version);
  if (read.error) return read.error;
  const at = read.statements.findIndex((s) => PS_CD.has(s[0].text.toLowerCase()));
  if (at < 0) return 'no change of directory';
  const args = read.statements[at].slice(1).filter((w) => !/^-(?:literalpath|path)$/i.test(w.text));
  if (args.length !== 1) return `the directory is read as ${args.length} arguments`;
  if (args[0].expands) return 'the directory is expanded';
  if (args[0].text !== cwd) return `the directory is read as ${JSON.stringify(args[0].text)}`;
  const literal = read.statements[at].some((w) => /^-literalpath$/i.test(w.text));
  if (!literal && /[[\]]/.test(cwd)) return '[ ] is a wildcard without -LiteralPath';
  const runs = read.statements.slice(at + 1).some((s) => s.map((w) => w.text).join(' ') === `claude --resume ${id}`);
  return runs ? null : 'claude --resume is not a statement of its own after the change of directory';
}
function cmdCommands(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      if (c === '"') { quoted = !quoted; cur += c; } else if (!quoted && c === '^') { i += 1; cur += line[i] ?? ''; } else if (!quoted && (c === '&' || c === '|')) { if (line[i + 1] === c) i += 1; out.push(cur.trim()); cur = ''; } else cur += c;
    }
    out.push(cur.trim());
  }
  return out.filter(Boolean);
}
function cmdFlaw(text, cwd, id) {
  const commands = cmdCommands(text);
  const unc = cwd.startsWith('\\\\');
  const strip = (s) => s.trim().replace(/^"(.*)"$/, '$1');
  if (/%[^%\s]+%/.test(text)) return 'a %name% is expanded by cmd.exe even inside quotes';
  const at = commands.findIndex((c) => {
    const cd = /^(?:cd|chdir)\s+\/d\s+(.*)$/i.exec(c);
    const pushd = /^pushd\s+(.*)$/i.exec(c);
    return (cd && !unc && strip(cd[1]) === cwd) || (pushd && strip(pushd[1]) === cwd);
  });
  if (at < 0) return 'no change of directory that cmd.exe accepts';
  return commands.slice(at + 1).includes(`claude --resume ${id}`) ? null : 'claude --resume is not a command of its own after the change of directory';
}

const WINDOWS = [
  'D:\\Users\\Kim Minsu\\OneDrive - Contoso\\shop-api',
  'C:\\Users\\me\\proj',
  "D:\\Users\\O'Brien\\my proj",
  'C:\\Users\\me\\$work\\proj (x86)',
  'C:\\dev\\R&D\\shop-api',
  'D:\\[work]\\centaur-tower',
  'C:\\a^b\\c',
  'C:\\Users\\Kim’s\\proj',
  'D:\\',
  '\\\\fileserver\\share\\Kim Minsu\\shop-api',
];

test('PowerShell 5.1 and 7 read every Windows directory as written, then run claude --resume', () => {
  for (const shell of ['powershell', 'pwsh']) {
    for (const cwd of WINDOWS) {
      const { text, note } = resumeLine({ cwd, id: ID }, shell);
      for (const version of [5, 7]) assert.equal(powershellFlaw(text, cwd, ID, version), null, `${shell} ${version}: ${text}`);
      assert.equal(note, '', `${cwd}: ${note}`);
    }
  }
});

test('cmd.exe: cd /d on any drive, pushd for a share, and no cd at all where cmd cannot be given the name safely', () => {
  setLang('ko');
  for (const cwd of WINDOWS) {
    const { text, note } = resumeLine({ cwd, id: ID }, 'cmd');
    assert.equal(cmdFlaw(text, cwd, ID), null, `${cwd}: ${text}`);
    if (cwd.startsWith('\\\\')) { assert.match(text, /^pushd "/); assert.match(note, /pushd/); } else { assert.match(text, /^cd \/d "/); assert.equal(note, ''); }
  }
  for (const cwd of ['C:\\100%\\proj', 'C:\\%USERPROFILE%\\x', 'C:\\a"b', 'C:\\line\nbreak']) {
    const { text, note } = resumeLine({ cwd, id: ID }, 'cmd');
    assert.equal(text, `claude --resume ${ID}`, cwd);
    assert.ok(note.length > 0, 'a note says why and what to do');
  }
});

test('POSIX lines run in bash and sh and start claude in the directory, whatever the name holds', { skip: process.platform === 'win32' || spawnSync('bash', ['-c', 'exit 0']).status !== 0 }, () => {
  const tmp = fs.realpathSync(tmpDir('shellquote-'));
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\npwd -P > "$LEDGER_OUT"\nprintf \'%s\\n\' "$@" >> "$LEDGER_OUT"\n', { mode: 0o755 });
  const names = ['plain', 'my proj', "it's here", 'a $b "c" & d; e', '[work] (x86)', 'back`tick', '한글 폴더', 'semi;colon|pipe', 'star*q?', 'tab\there'];
  for (const name of names) {
    const cwd = path.join(tmp, name);
    fs.mkdirSync(cwd);
    const { text, note } = resumeLine({ cwd, id: ID }, 'posix');
    assert.equal(note, '');
    for (const sh of ['bash', 'sh']) {
      const ledger = path.join(tmp, `out-${sh}`);
      fs.rmSync(ledger, { force: true });
      spawnSync(sh, ['-c', text], { cwd: tmp, env: { PATH: `${bin}:${process.env.PATH}`, LEDGER_OUT: ledger, HOME: tmp }, encoding: 'utf8' });
      assert.equal(fs.readFileSync(ledger, 'utf8'), `${cwd}\n--resume\n${ID}\n`, `${sh}: ${text}`);
    }
  }
});

test('Git Bash: a Windows directory is handed to cd as written; the note says WSL wants /mnt/…', () => {
  setLang('ko');
  for (const cwd of WINDOWS) {
    const { text, note } = resumeLine({ cwd, id: ID }, 'posix');
    const quoted = /^cd '(.*)' && claude --resume (\S+)$/s.exec(text);
    assert.ok(quoted, text);
    assert.equal(quoted[1].replace(/'\\''/g, "'"), cwd);
    assert.equal(quoted[2], ID);
    assert.match(note, /WSL/);
  }
});

test('a line break or another control character in a directory: no cd for any shell, a note instead', () => {
  for (const shell of SHELLS) {
    for (const cwd of ['/home/kim/evil\nrm -rf ~', 'C:\\x\u001b]0;t\u0007']) {
      const { text, note } = resumeLine({ cwd, id: ID }, shell);
      assert.equal(text, `claude --resume ${ID}`, `${shell}: ${JSON.stringify(text)}`);
      assert.ok(note);
    }
  }
});

test('no cwd: only the command; a session id that is not one gives no line at all', () => {
  assert.deepEqual(resumeLine({ cwd: '', id: ID }, 'posix'), { text: `claude --resume ${ID}`, note: '' });
  for (const shell of SHELLS) {
    const r = resumeLine({ cwd: '/w', id: `${ID}; rm -rf ~` }, shell);
    assert.equal(r.text, '');
    assert.ok(r.note);
  }
});

test('shellOf(): PowerShell for a Windows directory or on Windows, POSIX otherwise', () => {
  assert.equal(shellOf({ platform: 'win32', cwd: 'C:\\x' }), 'powershell');
  assert.equal(shellOf({ platform: 'linux', cwd: 'D:\\Users\\x' }), 'powershell');
  assert.equal(shellOf({ platform: 'linux', cwd: '\\\\server\\share' }), 'powershell');
  assert.equal(shellOf({ platform: 'linux', cwd: '/home/kim' }), 'posix');
  assert.equal(shellOf({ platform: 'darwin', cwd: '/Users/x' }), 'posix');
  assert.equal(shellOf({ cwd: '' }), 'posix');
});
