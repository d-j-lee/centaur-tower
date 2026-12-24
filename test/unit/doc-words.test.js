// What README and GUIDE say of the screens' words, held against the strings and the code that choose them. A colleague is
// told in README which words changed since the last release, and in GUIDE what a word of the ledger does and does not say.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fake, load, T0 } from '../helpers.js';
import { callOutcome } from '../../src/core/outcome.js';
import { followedWords } from '../../web/js/ledger.js';
import { langKeys, setLang, t } from '../../web/js/i18n.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const linesOf = (file) => fs.readFileSync(path.join(ROOT, ...file.split('/')), 'utf8').split(/\r?\n/);

/** The lines under a heading, up to the next one of its level or above. */
function section(file, heading) {
  const lines = linesOf(file);
  const at = lines.indexOf(heading);
  assert.ok(at >= 0, `${file} has no heading "${heading}"`);
  const level = heading.indexOf(' ');
  const end = lines.findIndex((l, i) => i > at && /^#+ /.test(l) && l.indexOf(' ') <= level);
  return lines.slice(at + 1, end < 0 ? undefined : end);
}

/**
 * The words 0.6.0 had for what these strings say now, in Korean and in English (null: the same word still). README's
 * roll-out section compares with that release: when it comes to compare with a later one, this list is that one's.
 */
const RENAMED = [
  ['cmd.ok', '성공', 'ok'],
  ['cmd.fail', '실패 (exit n)', 'failed (exit n)'],
  ['cmd.denied', '거부됨 (돌지 않음)', 'denied (never ran)'],
  ['flow.kind.d.push', '푸시', 'Push'],
  ['flow.pr.merged', '합침', 'merged'],
  ['flow.pr.create', '열림', 'opened'],
  ['since.push', '푸시 n', 'pushes n'],
  ['f.ap.allowed', '승인됨', null],
  ['f.ap.denied', '거부됨', null],
];

test('README tells the one who spreads this version which words of the screens changed since 0.6.0, old and new, in both languages', () => {
  const english = linesOf('README.md').filter((l) => l.startsWith('- **What colleagues will notice.**'));
  assert.equal(english.length, 1, 'README has one English line on what colleagues will notice');
  const texts = { ko: section('README.md', '### 이 판을 퍼뜨릴 때').join('\n'), en: english[0] };
  try {
    for (const [lang, text] of Object.entries(texts)) {
      setLang(lang);
      const missing = RENAMED.flatMap(([key, ko, en]) => {
        const old = lang === 'ko' ? ko : en;
        return old === null ? [] : [old, t(key, { n: 'n' })].filter((word) => !text.includes(`\`${word}\``)).map((word) => `${key}: ${word}`);
      });
      assert.deepEqual(missing, [], lang);
    }
  } finally {
    setLang('ko');
  }
});

test('GUIDE says that a bare "거부함" tells nothing of a request without a call id: for one, the ledger does not look whether the call ran', () => {
  const command = 'git push --force origin main';
  const f = fake().prompt('올려줘').tool('Bash', { command }, { ms: 5000, text: 'ok' });
  const words = (toolUseId) => followedWords({ kind: 'approval', outcome: 'deny', came: callOutcome({ tool: 'Bash', command, toolUseId, requestedAt: T0 + 1000, decidedAt: T0 + 1500, decision: 'deny' }, load(f)) });
  setLang('ko');
  assert.equal(words(f.openedLast), '그래도 호출이 실행됨(오류 기록 없음)', 'the call ran, and its id says so');
  assert.equal(words(null), '', 'the same call, asked about by a hook that sent no id');
  const bare = section('docs/GUIDE.md', '### 장부 읽기').filter((l) => /`거부함`(?:만|뿐)/.test(l)).join('\n');
  assert.match(bare, /옛 훅.*권한 확인.*id가 없/, 'GUIDE, where it says what a bare 거부함 means');
});

test('GUIDE names the ledger\'s words as the ledger says them: that a call only launched something, why nobody can tell how one ended, and what followed a directive', () => {
  setLang('ko');
  const text = section('docs/GUIDE.md', '### 장부 읽기').join('\n');
  const plainWord = (k) => k.startsWith('flow.after.') && !k.endsWith('.tip') && !/[{}]/.test(t(k));      // one said with a number or beside a check is told by an example
  const said = langKeys().ko.filter((k) => k === 'flow.came.launched' || k.startsWith('flow.came.why.') || plainWord(k));
  assert.ok(said.length >= 15, said.join(' '));
  assert.deepEqual(said.filter((k) => !text.includes(`\`${t(k)}\``)).map((k) => `${k}: ${t(k)}`), []);
});
