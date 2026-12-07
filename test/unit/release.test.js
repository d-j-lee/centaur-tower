// The release guard: whether a turn-end item may go out at this Stop. Pure; the desk and the hook route use it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { endsOnQuestion, releaseFor } from '../../src/core/release.js';
import { growth } from '../helpers.js';

// More prose than a sign-off: a paragraph of an answer, in English and in Korean (over 240 letters each).
const LONG = 'The loader kept a stale copy of the cache after a deploy, so the second request read the old schema. I changed it to drop the copy when the schema version moves, and added a test that deploys twice in a row. The suite now passes fifty times in a row on my machine. The flaky retry in the CI config is gone too, and the deploy notes say what to look for if it ever comes back.';
const LONG_KO = '배포 뒤에 로더가 캐시의 낡은 사본을 들고 있어서 두 번째 요청이 옛 스키마를 읽었습니다. 스키마 판이 바뀌면 사본을 버리도록 고쳤고, 연달아 두 번 배포하는 테스트를 더했습니다. 이제 제 컴퓨터에서 쉰 번을 연달아 돌려도 통과합니다. CI 설정에 있던 불안정한 재시도도 뺐습니다. 문서의 배포 절에도 이 순서를 적어 두었고, 변경 기록에는 한 줄로 남겼습니다. 다음 배포 때 같은 일이 생기면 로그에 스키마 판이 함께 찍히니 바로 알 수 있습니다. 운영 쪽에 알릴 것은 없고, 되돌릴 때는 이 커밋 하나만 되돌리면 됩니다. 같은 문제가 다른 서비스의 로더에도 있는지 살펴봤는데, 그쪽은 캐시를 쓰지 않아서 해당하지 않습니다.';

test('endsOnQuestion: the last paragraph, trimmed, ending in ? or ？', () => {
  const rows = [
    ['테스트를 돌릴까요?', true],
    ['Shall I push it?', true],
    ['계속할까요？', true],
    ['다 끝났습니다.', false],
    ['Done.\n\nShould I also update the README?', true],
    ['Should I also update the README?\n\nDone.', true, 'a short line after the question does not end it (security F4: a sign-off)'],
    [`Should I also update the README?\n\n${LONG}`, false, 'a question earlier in the message, with more than a short paragraph of prose after it, is not where the turn ended'],
    ['Which one do you want?   \n\n  ', true, 'trailing blank lines and spaces do not hide the question'],
    ['어느 쪽으로 할까요?**', true, 'markdown emphasis after the mark'],
    ['(괜찮을까요?)', true, 'a closing bracket after the mark'],
    ['"이렇게 할까요?"', true, 'a closing quote after the mark'],
    ['`npm test`를 돌렸습니다', false],
    ['What is `a?b`', false, 'a question mark inside code is not the end'],
    ['', false], ['   ', false], [null, false], [undefined, false], [42, false], [{ text: '?' }, false],
    ['a?\r\n\r\nb', true, 'CRLF paragraphs: one short line after the question'],
    [`a?\r\n\r\n${LONG.replace(/\n/g, '\r\n')}`, false, 'CRLF paragraphs'],
    ['b\r\n\r\na?\r\n', true, 'CRLF paragraphs'],
  ];
  for (const [text, want, why = ''] of rows) assert.equal(endsOnQuestion(text), want, `${JSON.stringify(text)} ${why}`);
});

test('endsOnQuestion: options listed or code shown after the question are still the question', () => {
  const rows = [
    ['어느 쪽으로 할까요?\n\n1. 어댑터를 새로 만든다\n2. 기존 게이트웨이를 고친다', true],
    ['Which one?\n\n- A: rewrite\n- B: patch', true],
    ['어떻게 할까요?\n\n* 하나\n* 둘\n\n- 셋', true, 'two lists of options'],
    ['이렇게 바꿀까요?\n\n```diff\n- a\n+ b\n\n  c\n```', true, 'a fenced block with a blank line inside'],
    ['이렇게 바꿀까요?\n\n```js\nconst a = 1;\n```\n\n1. 그대로\n2. 되돌리기', true],
    ['다 고쳤습니다.\n\n1. 어댑터\n2. 게이트웨이', false, 'a list after a statement'],
    ['바꿀까요?\n\n바꿨습니다.\n\n- a', true, 'one short sentence after the question does not end it'],
    [`바꿀까요?\n\n${LONG_KO}\n\n- a`, false, 'only lists and code are skipped, not prose'],
    ['괜찮을까요?\n\n- 1\n\n- 2\n\n- 3\n\n- 4', true, 'however many lists follow the question'],
    ['```\nwhat?\n```', false, 'a question mark inside code is not a question'],
    ['정리:\n\n- 무엇을 할까?', true, 'an item that is itself a question'],
    ['어느 방법으로 할까요?\n\n가. 어댑터\n나. 게이트웨이', true, 'Korean enumeration'],
    [`${'앞 이야기\n\n'.repeat(10)}\`\`\`\n${'코드 줄\n'.repeat(1000)}\`\`\`\n\n이대로 둘까요?`, true, 'the end read starts inside a long code block'],
    [`이대로 둘까요?\n\n\`\`\`\n${'코드 줄?\n'.repeat(1000)}\`\`\``, true, 'a long code block after the question'],
  ];
  for (const [text, want, why = ''] of rows) assert.equal(endsOnQuestion(text), want, `${JSON.stringify(text)} ${why}`);
});

test('endsOnQuestion: the shapes a question to the human takes besides a final ?-paragraph (findings: options on the next line, a suffix, symbols after)', () => {
  const rows = [
    ['어느 쪽으로 할까요?\n1. A안\n2. B안', true, 'options on the very next line'],
    ['Which one should I use?\n- postgres\n- sqlite', true, 'options on the very next line'],
    ['Which one?\n\n1. A long option that wraps\nonto a second line\n2. B', true, 'a list item that wraps without an indent'],
    ['Should I proceed? (yes/no)', true, 'an answer hint after the mark'],
    ['Should I run the migration now? (y/n)', true],
    ['진행할까요? (예/아니오)', true],
    ['Overwrite it? [Y/n]', true],
    ['진행할까요？', true, 'a full-width mark'],
    ['진행할까요？ (네/아니요)', true, 'a full-width mark and a hint'],
    ['어떻게 할까요? 🙂', true, 'an emoji after the mark'],
    ['Shall I go ahead? 👍🏽', true, 'an emoji with a skin tone'],
    ['Really?!', true],
    ['Which approach do you prefer?\n\n**Option A** — keep the cache.\n\n**Option B** — drop it.', true, 'options as bold paragraphs'],
    ['어느 쪽으로 할까요?\n\n**A안**: 캐시 유지\n\n**B안**: 캐시 삭제', true],
    ['Which approach do you prefer?\n\nOptions:\n- A: keep the cache\n- B: drop it', true, 'options under a label line'],
    ['A or B?\n\nA: does X\nB: does Y', true, 'options as labelled lines'],
    ['Which approach?\n\n### Option A\nfast\n\n### Option B\nsafe', true, 'options as headings, each with a line under it'],
    ['Which approach?\n\n**Option A** — keep the cache.\nFaster, but it uses memory.', true, 'an option paragraph runs on'],
    ['Which of these should I delete?\n\n| file | size |\n|---|---|\n| a.log | 2 GB |', true, 'a table after the question'],
    ['Want me to push the branch?\n\n---', true, 'a rule after the question'],
    ['Proceed with the release?\n\n<!-- end -->', true, 'an HTML comment after the question'],
    ['Merge it?\n\n[PR #12](https://example.com/pr/12)', true, 'a link after the question'],
    ['> Do you want me to force-push?', true, 'a quoted question'],
    ['## Next steps\n\n1. Delete the old index?\n2. Rebuild it?', true, 'items that are questions'],
    ['Should I also remove the feature flag?\n\nSummary: 3 files changed, tests pass.', true, 'a labelled summary line after the question'],
    ['Which?\n\n- a\n\n- b\n\n- c\n\n- d', true, 'four trailing lists'],
    // What is not a question to the human stays so.
    ['Fixed the bug.\n\nTests: 12 passed.', false, 'a labelled line after a statement'],
    ['다 고쳤습니다. (테스트 12개 통과)', false, 'a bracket after a statement'],
    ['Why did it fail? Because the cache was stale.', true, 'a question answered in a few words is held: telling it from a question to the human needs the meaning'],
    [`Why did it fail? ${LONG}`, false, 'a question the message answers itself at length'],
    [`## Why did it fail?\n\n${LONG}`, false],
    ['Run `ls?` now.', false, 'a mark inside code'],
    ['Done:\n\n- updated a\n- updated b', false],
    ['    indented code?\n\nDone.', false],
  ];
  for (const [text, want, why = ''] of rows) assert.equal(endsOnQuestion(text), want, `${JSON.stringify(text)} ${why}`);
});

test('endsOnQuestion: what follows a question in a few words does not end it (security F4, round 2)', () => {
  const rows = [
    ['Do you want me to deploy?\n\nLet me know.', true, 'a sign-off'],
    ['Want me to commit? Let me know.', true, 'a sign-off on the same line'],
    ['Should I proceed?\n(yes/no)', true, 'an answer hint on its own line'],
    ['Should I proceed?\n\n(yes/no)', true, 'an answer hint after a blank line'],
    ['Should I proceed? (y/n)\nThe default is n.', true, 'a hint, then a line about it'],
    ['Which one should I use?\n\nOption 1 — yes\nOption 2 — no', true, 'options as plain lines'],
    ['Shall I merge it?\nYes / No', true, 'answers on the next line'],
    ['Shall I go ahead? :)', true, 'an emoticon after the mark'],
    ['업데이트할까요? ㅎㅎ', true, 'Korean laughter after the mark'],
    ['업데이트할까요?ㅎㅎ', true, 'with no space'],
    ['진행할까요? 괜찮으시면 바로 하겠습니다.', true],
    ['Should I open the PR at https://github.com/org/repo?', true, 'the mark that ends a sentence after a web address'],
    ['Ready to deploy ❓', true, 'an emoji question mark'],
    ['¿Lo despliego?', true],
    ['هل أتابع؟', true, 'an Arabic question mark'],
    ['Really‽', true, 'an interrobang'],
    ['Should I proceed?\n\nIt will lock the users table for about two minutes, so it is best done outside peak hours. If you would rather wait, I can schedule it for tonight instead.', true, 'an explanation of the question in two sentences'],
    // A question mark that is not one: it stays not a question.
    ['See https://example.com/search?q=cache for the details.', false, 'the query of a web address'],
    ['Opened [PR #12](https://github.com/org/repo/pull/12?w=1).', false, 'the query of a link'],
    ['Ran `curl "https://x.test/a?b=1"` and it answered 200.', false, 'in code'],
    ['다 고쳤습니다.\n\nhttps://example.com/run?id=42', false],
    ['- 정성: "?"를 받고서야 상황을 알렸습니다.\n- 피드백: 다음에는 먼저 알리겠습니다.', false, 'a question mark named in quotes, not asked'],
    [`- Why was it slow? N+1 queries.\n- ${LONG}`, true, 'a question inside a list item: the items after it never count, so it is held (round 3)'],
    [`1000. Deploy now? Say yes or no.\n1001. ${LONG}`, true, 'an ordered list numbered past 999 is a list too (CommonMark allows nine digits)'],
    [`Deploy now?\n\n1234567890. ${LONG}`, false, 'ten digits are not a list marker: that line is prose said after the question'],
    [`Which one should I use?\n\n- ${LONG}\n- ${LONG}`, true, 'options listed under a question are not said after it, however long'],
    // The W1 integration check: options marked in brackets or full-width digits were read as prose, and a turn-end
    // directive went in over the question.
    ...['(1)', '(a)', '(가)', '[1]', '[a]', '１.', '１)', '（１）', '⑴', '⒜', 'ⓐ', '㈎', '㉮'].map((m) => [`Which one should I use?\n\n${m} ${LONG}\n${m} ${LONG}`, true, `options marked ${m}`]),
    [`어느 쪽으로 할까요?\n\n(가) ${LONG}\n(나) ${LONG}`, true, 'options marked (가), (나)'],
    [`Deploy now?\n\n(see below) ${LONG}`, false, 'a bracket around words is prose, not a marker'],
  ];
  for (const [text, want, why = ''] of rows) assert.equal(endsOnQuestion(text), want, `${JSON.stringify(text)} ${why}`);
});

// The checker's options under a question asked in a list item (round 2 confirm, new finding 1): over 240 letters in all.
const SUBS = [
  'Postgres: better for concurrent writes from the worker and the API, but it needs a running server in dev and in CI, and a migration tool',
  'SQLite: one file and nothing to run, but writes are serialized, so the nightly import job would block the API while it runs',
  'Keep both: Postgres in production and SQLite in tests, at the cost of two dialects in the query layer',
];
const SUBS_KO = [
  'Postgres: 워커와 API가 동시에 쓰기에 낫지만, 개발 환경과 CI에 서버를 띄워야 하고 마이그레이션 도구도 필요합니다',
  'SQLite: 파일 하나로 끝나고 띄울 것이 없지만, 쓰기가 한 줄로 서므로 밤마다 도는 가져오기 작업이 그동안 API를 막습니다',
  '둘 다: 운영은 Postgres, 테스트는 SQLite로 하되 쿼리 층에서 두 방언을 감당해야 합니다',
];

test('endsOnQuestion: only top-level plain prose after the question counts, however long the rest is (round 3)', () => {
  const sub = (indent, lines = SUBS) => lines.map((s) => `${indent}- ${s}`).join('\n');
  const rows = [
    // A question in a list item, its options as sub-items: the checker's layouts.
    [`Before I go on, one decision is yours:\n\n1. **Database**: Should I use Postgres or SQLite?\n${sub('   ')}`, true, 'numbered question, options as sub-items'],
    [`- Should I use Postgres or SQLite?\n${sub('  ')}`, true, 'the question as a bullet'],
    [`* Should I use Postgres or SQLite?\n${sub('\t')}`, true, 'sub-items indented by a tab'],
    [`결정해 주실 것이 하나 있습니다:\n\n1. **데이터베이스**: Postgres와 SQLite 가운데 어느 것을 쓸까요?\n${sub('   ', SUBS_KO)}`, true, 'Korean'],
    [`1. **Database**: Should I use Postgres or SQLite?\n${sub('   ')}\n2. **Auth**: OAuth or API keys?\n${sub('   ')}`, true, 'two questions, each with sub-items'],
    ['A few things I need from you:\n\n- Should I keep the v1 endpoints?\n- Which region should the new bucket live in?\n\nWhat each choice means:\n\n'
      + `- Keeping v1: ${SUBS[0]}\n- Dropping v1: ${SUBS[1]}\n- eu-west-1 ${SUBS[2]}`, true, 'questions as a list, then a label line, then an options list'],
    // List items at any depth, the later items of the same list, lazy continuations.
    [`- Should I keep v1?\n- ${LONG}`, true, 'the next item of the same list'],
    [`1. Should I keep v1?\n2. ${LONG}\n3. ${LONG_KO}`, true, 'later numbered items'],
    [`- a\n  - Should I keep v1?\n    - ${LONG}\n      - ${LONG}\n- ${LONG}`, true, 'items at every depth, before and after the question'],
    [`- Should I keep v1?\n${LONG}`, true, 'a lazy continuation of the question\'s item'],
    [`- Should I keep v1?\n  - option\n${LONG}`, true, 'a lazy continuation of a sub-item'],
    [`1. Should I force-push the rebased branch?\n   ${LONG}`, true, 'an indented continuation of the item'],
    [`- Should I keep v1?\n\n  ${LONG}`, true, 'an indented paragraph of the item after a blank line'],
    [`- Should I keep v1? ${LONG}`, true, 'the rest of the question\'s own item'],
    [`Which one?\n\n- ${LONG}\n${LONG}\n\n  ${LONG}`, true, 'items after a top-level question, their lazy and indented continuations'],
    [`> - Should I keep v1?\n> - ${LONG}`, true, 'items in a quote'],
    // Table rows, headings, code blocks.
    [`Which of these?\n\n| file | why |\n|---|---|\n| a.log | ${LONG} |\n| b.log | ${LONG} |`, true, 'table rows'],
    [`Which of these?\n\nfile | why\n--- | ---\na.log | ${LONG}\nb.log | ${LONG}`, true, 'table rows with no outer pipes'],
    [`Which of these?\n\n${LONG} | why\n:--|--:`, true, 'a long header row'],
    [`Which of these?\n\n| a | b |\n|---|---|\n${LONG}`, true, 'a table row with no pipe'],
    [`Which approach?\n\n## ${LONG}`, true, 'a heading'],
    [`Which approach?\n\n## Option A\n${LONG}\n\n## Option B\n${LONG}`, true, 'headings with what stands under them'],
    [`Which approach?\n\nOption A\n========\n${LONG}\n\nOption B\n--------\n${LONG}`, true, 'setext headings with what stands under them'],
    [`Which approach?\n\n${LONG}\n---`, true, 'a paragraph underlined is a heading'],
    [`Which approach?\n\n\`\`\`\n${LONG}\n\`\`\``, true, 'a fenced code block'],
    [`Which approach?\n\n~~~text\n${LONG}\n~~~`, true, 'a tilde fence'],
    [`Which approach?\n\n    ${LONG}`, true, 'indented code'],
    // Label lines ending in ':' or '：', quotes, leads.
    [`Which approach?\n\n${LONG.slice(0, -1)}:`, true, 'a long line ending in ":"'],
    [`어느 쪽으로 할까요?\n\n${LONG_KO.slice(0, -1)}：`, true, 'a long line ending in "："'],
    [`Which approach?\n\n> ${LONG}`, true, 'a quoted paragraph is not top-level prose'],
    [`Which approach?\n\n*Option A* ${LONG}\n\n_Option B_ ${LONG}`, true, 'paragraphs led by emphasis'],
    [`Which approach?\n\n<details>\n${LONG}\n</details>`, true, 'an HTML block'],
    // Top-level plain prose still counts, after any of these.
    [`- Should I keep v1?\n\n${LONG}`, false, 'top-level prose after the list'],
    [`1. **Database**: Should I use Postgres or SQLite?\n${sub('   ')}\n\n${LONG}`, false, 'top-level prose after the options'],
    [`Which one?\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${LONG}`, false, 'top-level prose after a table'],
    [`Which one?\n\n\`\`\`\ncode\n\`\`\`\n\n${LONG}`, false, 'top-level prose after code'],
    [`Why did it fail?\n================\n\n${LONG}`, false, 'a setext heading that asks, then an answer (as with "## Why did it fail?")'],
    [`> Why did it fail?\n\n${LONG}`, false, 'a quoted question, then an answer'],
    [`Why did it fail?\n${LONG}`, false, 'the next line of the same paragraph'],
    ['Should I force-push the rebased branch?\n\nThis rewrites the history that two open pull requests are based on, so both would need a rebase afterwards, and the CI cache keyed on the old commits would be cold for the first run. The alternative is a merge commit, which keeps both pull requests as they are.', true, 'under 240 letters of prose'],
  ];
  for (const [text, want, why = ''] of rows) assert.equal(endsOnQuestion(text), want, `${JSON.stringify(text.slice(0, 80))}… ${why}`);
});

test('endsOnQuestion stays linear on hostile shapes: long runs of closers or symbols, a million list lines, one huge line', () => {
  const shapes = {
    'closers then a letter, on many lines': (n) => `${`${')'.repeat(3990)}x\n`.repeat(n)}끝?`,
    'symbols then a letter, on many lines': (n) => `${`${'🙂'.repeat(2000)}x\n`.repeat(n)}끝?`,
    'brackets that never open': (n) => `${`?${')'.repeat(1000)}\n`.repeat(n)}다 했습니다.`,
    'list lines': (n) => `질문?\n${'- a\n'.repeat(n * 400)}`,
    'one line of spaces': (n) => `${' '.repeat(n * 4000)}x`,
    'fences': (n) => '```\n'.repeat(n * 100),
    'backticks': (n) => `${'`'.repeat(n * 400)}?`,
    // What the count after the last question mark reads (security F4, round 2).
    'short prose lines after a question': (n) => `질문?\n${'Let me know.\n'.repeat(n * 100)}`,
    'question marks all along one line': (n) => '?a '.repeat(n * 400),
    'a web address full of queries': (n) => `https://x.test/${'a?b'.repeat(n * 400)}`,
    'scheme prefixes that never finish': (n) => 'http:/'.repeat(n * 400),
    'marks named in quotes': (n) => '"?" '.repeat(n * 400),
    'questions in items': (n) => '- a?\n'.repeat(n * 100),
    'letters after a mark on one huge line': (n) => `?${'a'.repeat(n * 4000)}`,
    // What never counts after a question (round 3): items with sub-items, tables, underlines, quotes.
    'questions in items with sub-items': (n) => `${'1. **A**: should I?\n   - option one\n   - option two\n'.repeat(n * 40)}`,
    'prose then an underline, many times': (n) => `질문?\n\n${'some words here\n---\n'.repeat(n * 100)}`,
    'pipe-less table rows': (n) => `질문?\n\na | b\n--- | ---\n${'x | y\n'.repeat(n * 100)}`,
    'delimiter-like runs with no pipe': (n) => `질문?\n\nhead\n${'-'.repeat(n * 4000)}x`,
    'delimiter cells that never end': (n) => `질문?\n\nhead\n${'-|'.repeat(n * 2000)}x`,
    'spaces under prose': (n) => `질문?\n\nhead\n${' '.repeat(n * 4000)}x`,
    'a dash and spaces under prose': (n) => `질문?\n\nhead\n|-${' '.repeat(n * 4000)}x`,
    'quoted lines': (n) => `질문?\n${'> 인용한 말\n'.repeat(n * 100)}`,
  };
  for (const [name, make] of Object.entries(shapes)) {
    const g = growth(make(400), make(100), (text) => { endsOnQuestion(text); });
    assert.ok(g.ok, `${name}: ${g.detail}`);
  }
});

test('endsOnQuestion reads a long message in one pass: its time grows with the message, not faster', () => {
  const long = `${'설명 문단입니다.\n\n'.repeat(200_000)}이대로 진행할까요?`;
  assert.equal(endsOnQuestion(long), true);
  assert.equal(endsOnQuestion(`${'x'.repeat(2_000_000)}.`), false);
  assert.equal(endsOnQuestion(`${'x'.repeat(2_000_000)}?`), true, 'a paragraph of any length is read at its end');
  const shape = (n) => `${'문단과 `코드?` 그리고 목록\n\n- 하나\n- 둘\n\n```\n코드 줄?\n```\n\n'.repeat(n)}이대로 둘까요?`;
  const g = growth(shape(40_000), shape(10_000), (text) => { assert.equal(endsOnQuestion(text), true); });
  assert.ok(g.ok, g.detail);
});

test('releaseFor: every reason to hold, in order; nothing lifts one', () => {
  const base = { chain: 1, chainUsed: 0, endsOnQuestion: false, deniedSince: false, withdrawnSince: false, override: false };
  const rows = [
    [{}, { ok: true }],
    [{ chain: 0 }, { ok: false, why: 'off' }],
    [{ chain: 0, override: true }, { ok: false, why: 'off' }],
    [{ chainUsed: 1 }, { ok: false, why: 'chain' }],
    [{ chainUsed: 1, override: true }, { ok: false, why: 'chain' }],
    [{ chain: 3, chainUsed: 2 }, { ok: true }],
    [{ chain: 3, chainUsed: 3 }, { ok: false, why: 'chain' }],
    [{ endsOnQuestion: true }, { ok: false, why: 'question' }],
    [{ endsOnQuestion: true, override: true }, { ok: false, why: 'question' }, 'nothing lifts a hold: a released item is checked again at the next turn end'],
    [{ endsOnQuestion: null }, { ok: false, why: 'unknown_end' }, 'how the turn ended is not known: never said to be a question'],
    [{ endsOnQuestion: undefined }, { ok: false, why: 'unknown_end' }],
    [{ deniedSince: true }, { ok: false, why: 'denied' }],
    [{ deniedSince: true, override: true }, { ok: false, why: 'denied' }],
    [{ withdrawnSince: true }, { ok: false, why: 'withdrawn' }],
    [{ withdrawnSince: true, override: true }, { ok: false, why: 'withdrawn' }],
    [{ withdrawnSince: true, passedOnly: true }, { ok: false, why: 'passed' }, 'every withdrawal since was the gate stepping aside (gate.whenUnwatched "pass"): held, in its own words'],
    [{ withdrawnSince: true, passedOnly: false }, { ok: false, why: 'withdrawn' }],
    [{ passedOnly: true }, { ok: true }, 'nothing withdrawn: nothing to hold for'],
    [{ deniedSince: true, withdrawnSince: true, passedOnly: true }, { ok: false, why: 'denied' }],
    [{ chainUsed: 1, endsOnQuestion: true }, { ok: false, why: 'chain' }, 'a spent chain is said first: it lifts by itself at the next human prompt'],
    [{ endsOnQuestion: true, deniedSince: true }, { ok: false, why: 'question' }],
  ];
  for (const [patch, want, why = ''] of rows) assert.deepEqual(releaseFor({ ...base, ...patch }), want, `${JSON.stringify(patch)} ${why}`);
});

test('releaseFor: anything it cannot read holds, never releases', () => {
  for (const chain of [undefined, null, -1, 1.5, '1', Number.NaN]) assert.deepEqual(releaseFor({ chain, chainUsed: 0 }), { ok: false, why: 'off' }, String(chain));
  for (const chainUsed of [undefined, null, -1, '0', Number.NaN]) assert.deepEqual(releaseFor({ chain: 1, chainUsed }), { ok: false, why: 'chain' }, String(chainUsed));
  assert.deepEqual(releaseFor({ chain: 1, chainUsed: 0, endsOnQuestion: 'yes' }), { ok: false, why: 'unknown_end' }, 'only false says "not a question", only true says "a question"');
  assert.deepEqual(releaseFor(), { ok: false, why: 'off' });
});
