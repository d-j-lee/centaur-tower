import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveLine, oneLine, stateLabel, evidenceLabel, signalLabel, signalWords, toldSignal, glanceLine, fleetLine, dur, ago, hhmm, left, pilotWords, LEVEL_WORD, planWords, tokenEstimate } from '../../web/js/words.js';
import { t, setLang } from '../../web/js/i18n.js';
import { paint, cells } from '../../src/cli/term.js';
import { bundleModules } from '../../src/snapshot/bundle.js';
import { growth } from '../helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const NOW = 1_000_000_000;
/** Every live line of test/unit/watch.test.js, and the corners around them. */
const LIVES = [
  { state: 'working', turnStart: NOW - 192_000, phase: '빌드를 확인합니다.', tool: { name: 'Bash', label: 'npm run build', since: NOW - 12_000 }, evidence: 'stale', context: 64, agents: { running: 0, failed: 0 } },
  { state: 'needs_you', since: NOW - 420_000, signal: { code: 'question', level: 3, text: 'A로 갈까요?' }, phase: null, evidence: 'na' },
  { state: 'needs_you', since: NOW - 5_000, signal: { code: 'approval', level: 3, text: '' }, phase: '배포합니다', evidence: 'verified', context: 91, agents: { running: 2, failed: 0 } },
  { state: 'your_turn', since: NOW - 7_200_000, phase: '보고합니다', tool: { name: 'Read', label: 'a.js', since: 0 }, evidence: 'failing', context: 0, agents: { running: 1, failed: 0 } },
  { state: 'idle', since: NOW - 90_000_000, phase: '쉬는 중에는 보이지 않는 의도', evidence: 'unclear' },
  { state: 'working', turnStart: null, phase: null, tool: { name: 'Edit', since: NOW - 400 }, evidence: 'none', context: 12, agents: { running: 3, failed: 0 } },
  { state: 'working', turnStart: NOW - 5_000_000, phase: 'x', tool: { name: 'Bash', label: '', since: null }, evidence: null },
  { state: 'mystery', since: 'not a number', phase: 'p', evidence: 'invented', context: -1 },
  // A workflow run and its subagent, a failed subagent, a job whose run is unknown: counted apart, as glance counts them.
  { state: 'working', turnStart: NOW - 60_000, phase: '감사', evidence: 'na', context: 20, agents: { running: 1, failed: 1 }, jobs: { running: 1, unknown: 2 } },
  { state: 'your_turn', since: NOW - 60_000, evidence: 'na', context: 20, agents: { running: 0, failed: 1 }, jobs: { running: 0, unknown: 1 } },
];

test('words.liveLine: the live line watch.liveLine drew, its counts in the words glance says them with, in both languages', () => {
  const lines = {
    ko: [
      '● 작업 중 3분 12초 · ▸ 빌드를 확인합니다. · Bash npm run build 12초 · 수정 후 미검증 · 컨텍스트 64%',
      '⚑ 나를 기다림 7분 · 질문 — A로 갈까요?',
      '⚑ 나를 기다림 5초 · 승인 대기 · ▸ 배포합니다 · 검증됨 · 컨텍스트 91% · 에이전트 2',
      '◆ 내 차례 2시간 · ▸ 보고합니다 · 실패 중 · 에이전트 1',
      '○ 쉬는 중 1일 · 결과 가려짐',
      '● 작업 중 · Edit 1초 미만 · 검사 없음 · 컨텍스트 12% · 에이전트 3',
      '● 작업 중 1시간 23분 · ▸ x · Bash',
      '· mystery · ▸ p · invented',
      '● 작업 중 1분 0초 · ▸ 감사 · 컨텍스트 20% · 에이전트 1 실패 1 · 작업 1 상태 모름 2',
      '◆ 내 차례 1분 · 컨텍스트 20% · 에이전트 0 실패 1 · 작업 0 상태 모름 1',
    ],
    en: [
      '● Working 3m 12s · ▸ 빌드를 확인합니다. · Bash npm run build 12s · Unchecked edits · Context 64%',
      '⚑ Needs you 7m · Question — A로 갈까요?',
      '⚑ Needs you 5s · Approval · ▸ 배포합니다 · Verified · Context 91% · 2 agent(s)',
      '◆ Your turn 2h · ▸ 보고합니다 · Failing · 1 agent(s)',
      '○ Idle 1d · Result hidden',
      '● Working · Edit <1s · No checks run · Context 12% · 3 agent(s)',
      '● Working 1h 23m · ▸ x · Bash',
      '· mystery · ▸ p · invented',
      '● Working 1m 0s · ▸ 감사 · Context 20% · 1 agent(s) 1 failed · 1 job(s) 2 unknown',
      '◆ Your turn 1m · Context 20% · 0 agent(s) 1 failed · 0 job(s) 1 unknown',
    ],
  };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    assert.deepEqual(LIVES.map((live) => paint(liveLine(live, NOW))), lines[lang], lang);
  }
  setLang('ko');
  assert.deepEqual(liveLine(LIVES[1], NOW).slice(2), [' · ', ['yellow', '질문 — A로 갈까요?']], 'what the human is asked keeps its colour');
});

test('words.liveLine tells the signal every line tells, in any state; counts the edits after the check; says the context once', () => {
  setLang('ko');
  const at = (o) => paint(liveLine({ state: 'working', turnStart: NOW - 60_000, phase: null, evidence: 'na', context: 30, agents: 0, signal: null, ...o }, NOW));
  // A call that keeps failing, with its count; without the count the line does not make one up.
  assert.equal(at({ signal: { code: 'error_loop', level: 2, n: 3, text: 'npm run lint' } }), '● 작업 중 1분 0초 · 연속 실패 3회 — npm run lint · 컨텍스트 30%');
  assert.equal(at({ signal: { code: 'error_loop', level: 2, text: 'npm run lint' } }), '● 작업 중 1분 0초 · 컨텍스트 30%');
  // One refused again and again, the same way.
  assert.equal(at({ signal: { code: 'blocked_loop', level: 2, n: 4, text: 'git push' } }), '● 작업 중 1분 0초 · 연속 차단 4회 — git push · 컨텍스트 30%');
  assert.equal(at({ signal: { code: 'blocked_loop', level: 2, text: 'git push' } }), '● 작업 중 1분 0초 · 컨텍스트 30%');
  // The context signal is the context figure, said once.
  assert.equal(at({ signal: { code: 'context_high', level: 2, text: '' }, context: 93 }), '● 작업 중 1분 0초 · 컨텍스트 93%');
  // A report: a check failed with nothing changed; a turn that ended on an error; the edits after the last check.
  assert.equal(at({ state: 'your_turn', since: NOW - 60_000, signal: { code: 'check_failed', level: 2, text: 'npm test' } }), `◆ 내 차례 1분 · ${t('sig.check_failed')} — npm test · 컨텍스트 30%`);
  assert.equal(at({ state: 'your_turn', reason: 'turn_failed', since: NOW - 60_000 }), `◆ 내 차례 1분 · ${t('sig.turn_failed')} · 컨텍스트 30%`);
  assert.equal(at({ state: 'your_turn', since: NOW - 60_000, evidence: 'stale', editsAfter: 2 }), '◆ 내 차례 1분 · 수정 후 미검증 · 이후 수정 2건 · 컨텍스트 30%');
  // A signal below level 2, or one the line does not tell, stays out.
  assert.equal(at({ state: 'your_turn', since: NOW - 60_000, signal: { code: 'review', level: 1, text: 'x' } }), '◆ 내 차례 1분 · 컨텍스트 30%');
});

test('the time words are the interface\'s: durations, ages, clock times and countdowns', () => {
  setLang('ko');
  assert.deepEqual([dur(65_000), dur(400), dur(-1), ago(26 * 60_000), ago(3 * 86_400_000)], ['1분 5초', '1초 미만', '', '26분', '3일']);
  assert.equal(hhmm(null), '     ');
  assert.match(hhmm(Date.UTC(2026, 0, 1, 9, 5)), /^\d\d:\d\d$/);
  assert.deepEqual([left(108_000), left(4_200), left(-5)], ['1:48', '0:05', '0:00']);
});

test('a person\'s text is one line: its first line, then ↵+n; CR, ESC and U+2028 stay to be marked, a newline never shows as a code point', () => {
  const pieces = oneLine('결제 모듈을 리팩터링해줘.\n기존 응답은 유지\n\n테스트도 추가');
  assert.deepEqual(pieces, [['', '결제 모듈을 리팩터링해줘.'], ['dim', ' ↵+2']]);
  assert.deepEqual(oneLine('\n\n  둘째 줄부터\r\n셋째'), [['', '둘째 줄부터'], ['dim', ' ↵+1']]);
  assert.deepEqual(oneLine('한 줄'), [['', '한 줄']]);
  assert.deepEqual(oneLine('', { style: 'bold' }), [['bold', '']]);
  const hostile = paint(oneLine(`a\rb${String.fromCharCode(0x1b)}[2J c${String.fromCharCode(0x2028)}d\nnext`, { style: 'bold' }));
  assert.ok(hostile.includes('⟨U+000D⟩') && hostile.includes('⟨U+001B⟩') && hostile.includes('⟨U+2028⟩'), hostile);
  assert.ok(!hostile.includes('⟨U+000A⟩') && hostile.endsWith('↵+1'), hostile);
  assert.equal(oneLine('x'.repeat(500), { max: 10 })[0][1], `${'x'.repeat(9)}…`);
});

test('state, evidence and signal labels say the evidence words and nothing stronger, and mark an inference', () => {
  setLang('ko');
  assert.equal(paint(stateLabel('needs_you', 'inferred')), '⚑ 나를 기다림 (추정)');
  assert.equal(paint(stateLabel('working', 'observed')), '● 작업 중');
  assert.equal(paint(evidenceLabel('stale', 2)), '수정 후 미검증 · 이후 수정 2건');
  assert.equal(paint(evidenceLabel('verified', 3)), '검증됨');
  assert.equal(paint(signalLabel('error_loop', 3, 2)), '연속 실패 3회');
  assert.equal(paint(signalLabel('blocked_loop', 3, 2)), '연속 차단 3회');
  assert.deepEqual(signalLabel('question', null, 3), [['bold yellow', '질문']]);
  setLang('en');
  assert.equal(paint(stateLabel('your_turn', 'inferred')), '◆ Your turn (inferred)');
  assert.equal(paint(evidenceLabel('none', 1)), `${t('ev.none')} · ${t('ev.editsAfter', { n: 1 })}`);
  assert.equal(paint(signalLabel('error_loop', 3, 2)), '3 failures in a row');
  assert.equal(paint(signalLabel('blocked_loop', 3, 2)), '3 calls blocked in a row');
  setLang('ko');
});

const entry = (o = {}) => ({
  id: 'aaaaaaaa-1', label: 'shop-api', title: '결제 버그', state: 'working', basis: 'observed', reason: 'busy', since: NOW - 420_000,
  signal: null, intent: '원장 반올림 규칙을 맞춥니다', tool: { name: 'Edit', since: NOW - 4_000 }, evidence: 'failing', editsAfter: 0,
  context: { pct: 41, window: 200_000, exact: false }, agents: { running: 1, failed: 0 }, jobs: { running: 0, unknown: 0 },
  approvals: [], queued: 1, memos: 0, cost: { usd: null, live: false }, mode: null, rank: 1, ...o,
});

test('a glance line says the state first and fits its width: pieces go from the right, never the state or a waiting approval', () => {
  setLang('ko');
  const wide = paint(glanceLine(entry(), NOW, { width: 120, cells }));
  assert.equal(wide, '● shop-api · 작업 중 · ▸ 원장 반올림 규칙을 맞춥니다 · Edit 4초 · 실패 중 · 컨텍스트 41% · 에이전트 1 · 대기 1');
  for (const width of [40, 80, 120]) {
    for (const e of [entry(), entry({ intent: '🚀 배포 전에 ⚠️ 경고를 모두 정리하고 한글 설명을 덧붙입니다 '.repeat(3), label: '결제-서비스' })]) {
      // Measured as it comes out, not after a cut: a caller that cuts would lose what the line promises to keep.
      const line = paint(glanceLine(e, NOW, { width, cells }));
      assert.ok(cells(line) <= width, `${width}: ${line}`);
      assert.ok(line.startsWith('● '), line);
    }
  }
  const narrow = paint(glanceLine(entry(), NOW, { width: 30, cells }));
  assert.ok(narrow.includes('작업 중') && !narrow.includes('컨텍스트'), narrow);
  const waiting = entry({ state: 'needs_you', reason: 'approval', since: NOW - 60_000, approvals: [{ rule: 'force-push', since: NOW - 60_000, deadline: NOW + 42_000 }] });
  // Narrow, the label goes first; the state's words stay beside the approval's rule and countdown.
  assert.equal(paint(glanceLine(waiting, NOW, { width: 40, cells })), '⚑ 나를 기다림 1분 · ⚑ force-push · 0:42');
  assert.ok(paint(glanceLine(waiting, NOW, { width: 60, cells })).includes('⚑ 관제탑 승인 대기 · force-push · 0:42'));
  assert.ok(!paint(glanceLine(waiting, NOW, { width: 200, cells })).includes('원장'), 'the approval takes the intention\'s place');
});

test('a glance line never runs past its width, measured as it comes out: the label is cut first, the approval\'s rule and countdown are kept longest', () => {
  const raw = (pieces) => cells(paint(pieces));
  const asked = { id: 'x', label: 'centaur-tower', state: 'needs_you', basis: 'inferred', since: NOW - 90_000, intent: '원장 반올림', evidence: 'stale', context: { pct: 41 },
    approvals: [{ rule: 'git-force-push', since: NOW - 60_000, deadline: NOW + 105_000 }] };
  const long = 'x'.repeat(80);
  const korean = '한국어로 된 아주 긴 세션 이름이 여기에 들어갑니다 정말로 아주 길게 계속해서 이어집니다';
  const cases = [asked, { ...asked, label: long }, { ...asked, label: korean }, entry({ label: long }), entry({ label: korean, basis: 'inferred' }), entry({ state: 'idle', label: long, since: NOW - 9e6 })];
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (let width = 1; width <= 120; width += 1) {
      for (const e of cases) {
        const line = glanceLine(e, NOW, { width, cells });
        assert.ok(raw(line) <= width, `${lang} ${width}: ${paint(line)} (${raw(line)})`);
        // With no counter given, every non-ASCII character counts two cells: still never too wide.
        assert.ok(raw(glanceLine(e, NOW, { width })) <= width, `${lang} ${width} (rough): ${paint(glanceLine(e, NOW, { width }))}`);
        if (e.approvals?.length && width >= 30) {
          const text = paint(line);
          assert.ok(text.includes('git-force-push') && text.includes('1:45'), `${lang} ${width}: the rule and the countdown stay: ${text}`);
        }
      }
    }
  }
  setLang('ko');
  // The label is cut before anything the line says about the session goes; a short label is never cut while there is room.
  assert.equal(paint(glanceLine({ ...asked, label: long }, NOW, { width: 80, cells })), `⚑ ${'x'.repeat(7)}… · 나를 기다림 (추정) 1분 · ⚑ 관제탑 승인 대기 · git-force-push · 1:45`);
  // Cut to a third of the line, then given back what the pieces that went leave over: the line is used to its end.
  assert.equal(paint(glanceLine(entry({ label: long }), NOW, { width: 70, cells })), `● ${'x'.repeat(25)}… · 작업 중 · ▸ 원장 반올림 규칙을 맞춥니다`);
});

test('a glance line for a session with a very long name costs the name\'s length: its cut is found a piece at a time (D51)', () => {
  const PARA = '반올림은 원 단위 버림으로 하고, 부분 환불은 원래 결제의 통화로 돌려준다. Keep /charge response unchanged. ⚠️ 🇰🇷 ';
  const textOf = (n) => Array.from(PARA.repeat(Math.ceil(n / PARA.length) + 1)).slice(0, n).join('');
  const g = growth(textOf(80_000), textOf(20_000), (label) => { glanceLine(entry({ label }), NOW, { width: 120, cells }); });
  assert.ok(g.ok, g.detail);
});

test('a glance line gives its name the room the rest leaves: last of the parts it keeps, it is cut to fit and goes only when not even a stub fits', () => {
  const raw = (pieces) => cells(paint(pieces));
  const asked = { id: 'x', label: 'centaur-tower', state: 'needs_you', basis: 'inferred', since: NOW - 90_000, intent: '원장 반올림', evidence: 'stale', context: { pct: 41 },
    approvals: [{ rule: 'git-force-push', since: NOW - 60_000, deadline: NOW + 105_000 }] };
  const work = { id: 'y', label: 'centaur-tower', state: 'working', basis: 'inferred', since: NOW - 90_000, intent: '원장 반올림 규칙을 맞춥니다', evidence: 'stale', context: { pct: 41 } };
  const idle = { id: 'z', label: 'centaur-tower-payments-ledger', state: 'idle', basis: 'observed', since: NOW - 9e6, evidence: 'stale', editsAfter: 2, context: { pct: 41 }, queued: 2 };
  setLang('ko');
  assert.equal(paint(glanceLine(asked, NOW, { width: 85, cells })), '⚑ centaur-tower · 나를 기다림 (추정) 1분 · ⚑ 관제탑 승인 대기 · git-force-push · 1:45');
  assert.equal(paint(glanceLine(asked, NOW, { width: 81, cells })), '⚑ centaur-… · 나를 기다림 (추정) 1분 · ⚑ 관제탑 승인 대기 · git-force-push · 1:45');
  assert.equal(paint(glanceLine(asked, NOW, { width: 78, cells })), '⚑ centa… · 나를 기다림 (추정) 1분 · ⚑ 관제탑 승인 대기 · git-force-push · 1:45');
  assert.equal(paint(glanceLine(asked, NOW, { width: 72, cells })), '⚑ 나를 기다림 (추정) 1분 · ⚑ 관제탑 승인 대기 · git-force-push · 1:45');
  // The approval's words go before the state's; the age they leave room for comes back, and the name takes the rest.
  assert.equal(paint(glanceLine(asked, NOW, { width: 64, cells })), '⚑ centaur-to… · 나를 기다림 (추정) 1분 · ⚑ git-force-push · 1:45');
  assert.equal(paint(glanceLine(asked, NOW, { width: 46, cells })), '⚑ 나를 기다림 (추정) · ⚑ git-force-push · 1:45');
  // Too narrow for the state's words beside the rule and the countdown: the approval's ⚑ says the session needs the human.
  assert.equal(paint(glanceLine(asked, NOW, { width: 42, cells })), '⚑ 관제탑 승인 대기 · git-force-push · 1:45');
  assert.equal(paint(glanceLine(asked, NOW, { width: 40, cells })), '⚑ centaur-tow… · ⚑ git-force-push · 1:45');
  assert.equal(paint(glanceLine(asked, NOW, { width: 30, cells })), '⚑ git-force-push · 1:45');
  assert.equal(paint(glanceLine(work, NOW, { width: 30, cells })), '● centaur-to… · 작업 중 (추정)');
  assert.equal(paint(glanceLine(work, NOW, { width: 16, cells })), '● 작업 중 (추정)');
  assert.equal(paint(glanceLine(work, NOW, { width: 12, cells })), '● centaur-t…');
  setLang('en');
  assert.equal(paint(glanceLine(asked, NOW, { width: 72, cells })), '⚑ centaur-tower · Needs you (inferred) 1m · ⚑ git-force-push · 1:45');
  assert.equal(paint(glanceLine(asked, NOW, { width: 80, cells })), '⚑ Needs you (inferred) 1m · ⚑ Tower approval waiting · git-force-push · 1:45');
  assert.equal(paint(glanceLine(asked, NOW, { width: 46, cells })), '⚑ centaur-tower · ⚑ git-force-push · 1:45');
  /** The name as shown: what follows the state's glyph up to the first " · ", when the label starts with it. */
  const nameIn = (text, label) => { const m = text.match(/^\S (\S+?)(?: · |$)/); return m && label.startsWith(m[1].replace(/…$/, '')) ? m[1] : ''; };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (let width = 1; width <= 120; width += 1) {
      for (const e of [asked, work, idle]) {
        const line = glanceLine(e, NOW, { width, cells });
        const text = paint(line);
        assert.ok(raw(line) <= width, `${lang} ${width}: ${text}`);
        const shown = nameIn(text, e.label);
        // A name that is cut leaves no cell of the line unused (these names are ASCII: a cut is exact).
        if (shown.endsWith('…')) assert.equal(raw(line), width, `${lang} ${width}: ${text}`);
        // A name that is not there would not fit even as a stub of three cells ("ce…"): beside the state's words it takes
        // " · " more; with neither the words nor a state segment (a waiting approval's ⚑ stands for it), "⚑ " and " · ".
        if (!shown) {
          const words = text.includes(t(`state.${e.state}`));
          const extra = 3 + (words ? 3 : e.approvals?.length && e.state === 'needs_you' ? 5 : 1);
          assert.ok(raw(line) + extra > width, `${lang} ${width}: room for the name in ${JSON.stringify(text)} (${raw(line)})`);
        }
        // With no counter given, never wider than `width` by the rough count it lays out with ("…" is two there).
        const rough = paint(glanceLine(e, NOW, { width }));
        assert.ok([...rough].reduce((n, ch) => n + (ch.codePointAt(0) < 0x7f ? 1 : 2), 0) <= width, `${lang} ${width} (rough): ${rough}`);
      }
    }
  }
  setLang('ko');
});

test('a narrow glance line never loses the state: its words and their (추정) are kept over the label at every width they fit, 8 to 40', () => {
  setLang('ko');
  // A long label goes before the state's words: the line still says what the session is doing.
  assert.equal(paint(glanceLine(entry({ label: 'x'.repeat(80) }), NOW, { width: 12, cells })), '● 작업 중');
  assert.equal(paint(glanceLine(entry({ label: 'x'.repeat(80) }), NOW, { width: 16, cells })), '● xxx… · 작업 중');
  const glyphs = { needs_you: '⚑', working: '●', your_turn: '◆' };
  const asked = { rule: 'git-force-push', since: NOW - 60_000, deadline: NOW + 105_000 };
  const labels = ['centaur-tower', 'shop-api', 'x'.repeat(80), '한국어로 된 긴 세션 이름'];
  let rows = 0;
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const state of ['needs_you', 'working', 'your_turn']) {
      for (const basis of ['inferred', 'observed']) {
        // A waiting approval keeps its rule and countdown longest of all: the words are owed only beside them.
        for (const approval of state === 'needs_you' ? [null, asked] : [null]) {
          for (const label of labels) {
            const e = { id: 'a', label, state, basis, since: NOW - 90_000, intent: '원장 반올림', tool: { name: 'Edit', since: NOW - 4_000 }, evidence: 'stale',
              editsAfter: 2, context: { pct: 41 }, queued: 1, approvals: approval ? [approval] : [] };
            const word = t(`state.${state}`);
            const said = basis === 'inferred' ? `${word} ${t('wd.inferred')}` : word;
            const least = `${glyphs[state]} ${said}${approval ? ' · ⚑ git-force-push · 1:45' : ''}`;
            for (let width = 8; width <= 40; width += 1) {
              rows += 1;
              const line = glanceLine(e, NOW, { width, cells });
              const text = paint(line);
              const where = `${lang} ${state} ${basis}${approval ? ' approval' : ''} "${label}" ${width}: ${JSON.stringify(text)}`;
              assert.ok(cells(text) <= width, where);
              if (cells(least) <= width) assert.ok(text.startsWith(`${glyphs[state]} `) && text.includes(said), `the state's words are lost: ${where}`);
              // The words never stand without their basis: an inferred state is never shown as observed.
              if (text.includes(word)) assert.ok(text.includes(said) && (basis === 'inferred' || !text.includes(t('wd.inferred'))), `the basis: ${where}`);
            }
          }
        }
      }
    }
  }
  assert.equal(rows, 2 * (2 + 2 + 4) * 4 * 33);
  setLang('ko');
});

test('a fleet line of counts shortens instead of vanishing: the sessions that wait for the human last', () => {
  const counts = { needs_you: 2, working: 3, your_turn: 1, idle: 4, approvals: 1, queued: 2 };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (let width = 3; width <= 80; width += 1) {
      // (a waiting approval is a session that waits for the human: no approvals without needs_you)
      for (const c of [counts, { ...counts, needs_you: 0, approvals: 0 }]) {
        const line = paint(fleetLine(c, { width, cells }));
        assert.ok(line.length > 0 && cells(line) <= width, `${lang} ${width}: "${line}"`);
        assert.ok(line.startsWith(c.needs_you ? '⚑' : '●'), `${lang} ${width}: "${line}"`);
        const rough = paint(fleetLine(c, { width }));
        assert.ok(rough.length > 0 && cells(rough) <= width, `${lang} ${width} (rough): "${rough}"`);
      }
    }
  }
  setLang('ko');
  // Shorter first (no separators), then the least pressing go: idle, queued, your turn, working; approvals stay with the waiting.
  assert.equal(paint(fleetLine(counts, { width: 20, cells })), '⚑2 ●3 ◆1 승인 1');
  assert.equal(paint(fleetLine(counts, { width: 10, cells })), '⚑2 승인 1');
  // A fleet of sessions too wide even for "외 n" falls back to the counts, not to nothing.
  const many = Array.from({ length: 9 }, (_, i) => ({ id: String(i), badge: i + 1, label: `세션-${i}`, state: i % 2 ? 'working' : 'needs_you', since: NOW - 60_000 }));
  for (const width of [4, 8, 12, 16]) {
    const line = paint(fleetLine({ entries: many, counts: { needs_you: 5, working: 4, your_turn: 0, idle: 0, approvals: 0, queued: 0 } }, { now: NOW, width, cells }));
    assert.ok(line.length > 0 && cells(line) <= width, `${width}: "${line}"`);
  }
});

test('a glance line never carries a control from the intention to the terminal', () => {
  const hostile = entry({ intent: `${String.fromCharCode(0x1b)}]0;owned${String.fromCharCode(7)} ${String.fromCharCode(0x202e)}cba\rx` });
  const line = paint(glanceLine(hostile, NOW, { width: 200, cells }));
  assert.ok(!/[\u001b\u0007\u202e\r]/.test(line), JSON.stringify(line));
  assert.ok(line.includes('⟨U+001B⟩') && line.includes('⟨U+202E⟩'), line);
});

test('the fleet line of six sessions fits 80 columns; badges, then counts', () => {
  setLang('ko');
  const six = [
    { id: '1', badge: 2, label: 'mobile-app', state: 'needs_you', since: NOW - 60_000, signal: { code: 'approval', level: 3 } },
    { id: '2', badge: 1, label: 'shop-api', state: 'working', since: NOW - 420_000 },
    { id: '3', badge: 3, label: 'web-console', state: 'your_turn', unread: true, since: NOW - 10_000 },
    { id: '4', badge: 4, label: 'infrastructure-terraform', state: 'working', since: NOW - 30_000, signal: { code: 'error_loop', level: 2, n: 3 } },
    { id: '5', badge: 5, label: '문서-사이트', state: 'idle', since: NOW - 9e6 },
    { id: '6', badge: 6, label: 'data-pipeline', state: 'idle', since: NOW - 9e6 },
  ];
  const fleet = { entries: six, counts: { needs_you: 1, working: 2, your_turn: 1, idle: 2, approvals: 1, queued: 2 } };
  for (const width of [79, 60, 40]) {
    const line = paint(fleetLine(fleet, { now: NOW, width, cells }));
    assert.ok(cells(line) <= width, `${width}: ${line} (${cells(line)})`);
    assert.ok(line.startsWith('⚑2 '), line);
  }
  // At 120 every session is there by name; at 80 the names narrow and the idle sessions fold into a count.
  assert.equal(paint(fleetLine(fleet, { now: NOW, width: 119, cells })), '⚑2 mobile-app 1분 │ ●1 shop-api │ ◆3 web-console 보고 │ ●4 infrastructur… ⚠3 │ ○5 문서-사이트 │ ○6 data-pipeline');
  assert.equal(paint(fleetLine(fleet, { now: NOW, width: 79, cells })), '⚑2 mobile-app 1분 │ ●1 shop-api │ ◆3 web-conso… 보고 │ ●4 infrastru… ⚠3 │ ○ 2');
  // A session refused again and again has its count beside the ⚠ as one that keeps failing has.
  const blocked = { entries: [{ ...six[3], signal: { code: 'blocked_loop', level: 2, n: 5 } }], counts: { working: 1 } };
  assert.equal(paint(fleetLine(blocked, { now: NOW, width: 79, cells })), '●4 infrastructur… ⚠5');
  // Narrower still, the sessions that do not wait for the human go into "외 n" before a name is cut below 10 cells (UI-11).
  assert.equal(paint(fleetLine(fleet, { now: NOW, width: 40, cells })), '⚑2 mobile-app 1분 │ 외 3 │ ○ 2');
  assert.equal(paint(fleetLine(fleet.counts, { width: 79, cells })), '⚑ 1 · ● 2 · ◆ 1 · ○ 2 · 승인 1 · 대기열 2');
  // A result with counts and no entries (chimeOf()'s, or a fleet read back without its sessions) counts them too.
  assert.equal(paint(fleetLine({ counts: fleet.counts }, { width: 79, cells })), '⚑ 1 · ● 2 · ◆ 1 · ○ 2 · 승인 1 · 대기열 2');
  assert.equal(paint(fleetLine({ bell: false, counts: { working: 2 }, taskbar: 'indeterminate' }, { width: 79, cells })), '● 2');
});

test('a fleet badge says a finished turn\'s alarm and failing checks in the words and colour its glance line uses, and an inferred state, never "보고" over them (R-P15-8)', () => {
  const one = (o) => entry({ badge: 1, since: NOW - 60_000, tool: null, intent: null, queued: 0, context: null, agents: { running: 0, failed: 0 }, ...o });
  const badgeOf = (e) => fleetLine({ entries: [e] }, { now: NOW, width: 160, cells });
  const cases = {
    ko: [
      [{ state: 'your_turn', unread: true, evidence: 'failing', signal: { code: 'check_failed', level: 2 } }, '◆1 shop-api 검사 실패 · 변경 없음'],
      [{ state: 'your_turn', unread: true, reason: 'turn_failed', evidence: 'failing' }, '◆1 shop-api 오류로 턴이 끝남'],
      [{ state: 'your_turn', unread: true, evidence: 'failing' }, '◆1 shop-api 실패 중'],
      [{ state: 'your_turn', unread: true, evidence: 'verified' }, '◆1 shop-api 보고'],
      [{ state: 'your_turn', unread: false, evidence: 'verified' }, '◆1 shop-api'],
      [{ state: 'working', basis: 'inferred', evidence: 'stale' }, '●1 shop-api (추정)'],
      [{ state: 'needs_you', basis: 'inferred', reason: 'maybe_blocked', signal: { code: 'maybe_blocked', level: 2 } }, '⚑1 shop-api (추정) 1분'],
      [{ state: 'your_turn', basis: 'inferred', unread: true, evidence: 'failing', signal: { code: 'check_failed', level: 2 } }, '◆1 shop-api (추정) 검사 실패 · 변경 없음'],
    ],
    en: [
      [{ state: 'your_turn', unread: true, evidence: 'failing', signal: { code: 'check_failed', level: 2 } }, '◆1 shop-api Check failed · nothing changed'],
      [{ state: 'your_turn', unread: true, reason: 'turn_failed', evidence: 'failing' }, '◆1 shop-api Turn ended on an error'],
      [{ state: 'your_turn', unread: true, evidence: 'failing' }, '◆1 shop-api Failing'],
      [{ state: 'your_turn', unread: true, evidence: 'verified' }, '◆1 shop-api report'],
      [{ state: 'working', basis: 'inferred', evidence: 'stale' }, '●1 shop-api (inferred)'],
    ],
  };
  for (const [lang, list] of Object.entries(cases)) {
    setLang(lang);
    for (const [o, want] of list) {
      const e = one(o);
      assert.equal(paint(badgeOf(e)), want, `${lang} ${JSON.stringify(o)}`);
      // The tag is the very piece the session's glance line says first: the same words in the same colour.
      const tag = badgeOf(e).at(-1);
      if (o.signal?.code === 'check_failed' || o.reason === 'turn_failed' || (o.evidence === 'failing' && o.state === 'your_turn')) {
        const said = glanceLine(e, NOW, { width: 200, cells }).find(([, text]) => text === tag[1].trim());
        assert.ok(said, `${lang}: the glance line says "${tag[1].trim()}" too`);
        assert.equal(tag[0], said[0], `${lang}: "${tag[1].trim()}" in the glance line's colour`);
      }
    }
  }
  setLang('ko');
});

test('a stop by a usage limit is the alarm every line tells, by its reason, with the time it lifts: its date only on another day (C1)', () => {
  // Local wall-clock instants: the day a lift falls on is the same in every time zone the test runs in.
  const now = new Date(2026, 11, 5, 9, 0).getTime();
  const lifts = new Date(2026, 11, 5, 14, 20).getTime();
  const later = new Date(2026, 11, 8, 14, 20).getTime();
  const sig = { code: 'rate_limited', level: 2, since: now - 60_000, until: lifts };
  // Told by its reason, as a failed turn is, whatever the attention puts first: its time from the signal, else the status.
  assert.deepEqual(toldSignal({ state: 'your_turn', reason: 'rate_limited', signal: sig }), { code: 'rate_limited', level: 2, until: lifts });
  assert.deepEqual(toldSignal({ state: 'your_turn', reason: 'rate_limited', until: lifts, signal: { code: 'review', level: 1 } }), { code: 'rate_limited', level: 2, until: lifts });
  assert.deepEqual(toldSignal({ state: 'your_turn', reason: 'rate_limited', signal: null }), { code: 'rate_limited', level: 2, until: null });
  assert.equal(toldSignal({ state: 'idle', reason: 'rate_limited', signal: null }), null);
  const cases = {
    ko: ['사용 한도로 멈춤 · 14:20에 풀림', '사용 한도로 멈춤 · 12/8 14:20에 풀림', '사용 한도로 멈춤'],
    en: ['Stopped by a usage limit · lifts at 14:20', 'Stopped by a usage limit · lifts at 12/8 14:20', 'Stopped by a usage limit'],
  };
  for (const [lang, [today, another, unknown]] of Object.entries(cases)) {
    setLang(lang);
    assert.equal(signalWords(sig, now), today, lang);
    assert.equal(signalWords({ ...sig, until: later }, now), another, lang);
    assert.equal(signalWords({ code: 'rate_limited', level: 2, until: null }, now), unknown, lang);
    // Without the time to place it by, the date is said.
    assert.equal(signalWords(sig), cases[lang][0].replace('14:20', '12/5 14:20'), lang);
    // The other signals' words are unchanged: a count where they carry one.
    assert.equal(signalWords({ code: 'error_loop', level: 2, n: 3 }, now), t('sig.error_loop', { n: 3 }));
    assert.deepEqual(signalLabel('rate_limited', undefined, 2, { until: lifts, now }), [['red', today]], lang);
    // The live line, the glance line and the fleet badge: in the alarm's colour, as a failed turn is.
    const live = { state: 'your_turn', reason: 'rate_limited', until: lifts, since: now - 60_000, evidence: 'na', context: 20, signal: null };
    assert.deepEqual(liveLine(live, now).find((p) => Array.isArray(p) && p[1] === today), ['red', today], `${lang} live line`);
    const e = entry({ state: 'your_turn', reason: 'rate_limited', since: now - 60_000, signal: sig, tool: null, intent: null, evidence: 'na', unread: true, badge: 1, queued: 0, agents: { running: 0, failed: 0 }, context: { pct: 20 } });
    assert.deepEqual(glanceLine(e, now, { width: 300, cells }).find((p) => Array.isArray(p) && p[1] === today), ['red', today], `${lang} glance line`);
    assert.equal(paint(fleetLine({ entries: [e] }, { now, width: 160, cells })), `◆1 shop-api ${today}`, `${lang} fleet badge`);
  }
  setLang('ko');
});

test('words.js imports nothing but the strings and the grapheme splitter, and bundles into a snapshot', () => {
  const src = fs.readFileSync(path.join(ROOT, 'web/js/words.js'), 'utf8');
  const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['./i18n.js', './graphemes.js']);
  // the splitter is as plain: no imports of its own, so Node and the browser load it alike (D46)
  assert.deepEqual([...fs.readFileSync(path.join(ROOT, 'web/js/graphemes.js'), 'utf8').matchAll(/^import /gm)], []);
  const bundle = bundleModules(path.join(ROOT, 'web/js'), 'words.js');
  assert.match(bundle, /__exp\.glanceLine = glanceLine;/);
  assert.match(bundle, /__exp\.graphemesOf = graphemesOf;/);
  assert.match(bundle, /const \{ ko: feedKo, en: feedEn \} = __req\("\.\/strings\/feed\.js"\);/);
});

test('a label of emoji drawn wide by a variation selector (✈️, ❤️) is cut as the terminal draws it: the line fits and keeps the state\'s words', () => {
  setLang('ko');
  // term.js counts ❤ as one cell and ❤️ as two: the selector widens what it follows. A cut that adds up one code point
  // at a time measures the label at half its width.
  assert.equal(cells('❤️'), 2);
  const hearts = entry({ label: '❤️'.repeat(30), state: 'needs_you', basis: 'inferred', since: NOW - 60_000, reason: 'question' });
  const line = paint(glanceLine(hearts, NOW, { width: 40, cells }));
  assert.ok(cells(line) <= 40, `${cells(line)}: ${line}`);
  assert.ok(line.includes(`나를 기다림 ${t('wd.inferred')}`), line);
  for (const label of ['✈️✈️✈️✈️✈️✈️✈️✈️✈️✈️ trip', '❤️❤️❤️ shop-api ❤️❤️❤️❤️❤️❤️', '👩‍💻 결제-서비스 ❤️', 'ㅎㅏㄴ글 ❤️ 자모']) {
    for (let width = 8; width <= 60; width += 1) {
      const text = paint(glanceLine(entry({ label }), NOW, { width, cells }));
      assert.ok(cells(text) <= width, `${width}: ${cells(text)} ${text}`);
      // A cut never splits a character from the selector or the joiner that belongs to it.
      assert.ok(!/[‍]…|❤…|✈…/.test(text), text);
    }
  }
  const fleet = { entries: [{ id: 'a', label: '❤️'.repeat(20), state: 'working', badge: 1 }, { id: 'b', label: '✈️'.repeat(20), state: 'needs_you', badge: 2 }] };
  for (let width = 10; width <= 60; width += 1) {
    const text = paint(fleetLine(fleet, { now: NOW, width, cells }));
    assert.ok(cells(text) <= width, `${width}: ${text}`);
  }
});

test('what left the machine has words in both languages: the ledger\'s push and pull-request rows, where they went and what came of them', async () => {
  const { outboundWords } = await import('../../web/js/words.js');
  const { ko, en } = await import('../../web/js/strings/page.js');
  for (const table of [ko, en]) for (const kind of ['push', 'pr']) assert.ok(table[`flow.kind.d.${kind}`], `flow.kind.d.${kind}`);
  setLang('ko');
  assert.equal(outboundWords({ kind: 'push', text: 'main', remote: 'origin', n: 1 }), '→ origin');
  assert.equal(outboundWords({ kind: 'push', text: 'main', remote: 'origin', n: 3, force: true }), '→ origin · 강제 · 3번');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'merged', number: 12 }), '합치기 요청 #12');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'opened', number: null }), '만들기 요청');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'merged', number: 12, repo: 'acme/web' }), '합치기 요청 #12', 'one repository in the ledger: not said');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'merged', number: 12, repo: 'acme/web', showRepo: true }), '합치기 요청 acme/web#12');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'merged', number: 12, repo: null, showRepo: true }), '합치기 요청 #12');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'opened', number: null, repo: 'acme/web', showRepo: true }), '만들기 요청 acme/web');
  assert.equal(outboundWords({ kind: 'push', text: 'main', remote: 'origin', n: 2, force: true, cut: true }), '→ origin · 강제 · 2번 · 호출이 중간에 끊김');
  assert.equal(outboundWords({ kind: 'push', text: null, remote: null, n: 1, cut: true }), '호출이 중간에 끊김', 'a push that names nothing still says its call was cut off');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'merged', number: 12, cut: true }), '합치기 요청 #12 · 호출이 중간에 끊김');
  assert.equal(outboundWords({ kind: 'prompt', text: 'x' }), '', 'anything else is not this function\'s');
  setLang('en');
  assert.equal(outboundWords({ kind: 'push', text: 'main', remote: 'origin', n: 3, force: true }), '→ origin · forced · 3 times');
  assert.equal(outboundWords({ kind: 'pr', outcome: 'merged', number: 12 }), 'merge requested #12');
  setLang('ko');
});

test('a lift time outside what a clock can show is left out, never "NaN": a planted glance file cannot print one', async () => {
  const { clockAt, signalWords } = await import('../../web/js/words.js');
  const now = Date.UTC(2026, 11, 5, 12);
  for (const bad of [1e20, -1e20, 8.64e15 + 1]) assert.equal(clockAt(bad, now), '', String(bad));
  setLang('ko');
  const said = signalWords({ code: 'rate_limited', until: 1e20 }, now);
  assert.ok(!/NaN/.test(said) && said === t('sig.rate_limited'), said);
});

test('accountWords for the page\'s head (D100): told not to say "unknown", a band that knows neither a stop nor a limit is no words at all; what it knows is said as before', async () => {
  const { accountWords } = await import('../../web/js/words.js');
  const now = Date.UTC(2026, 11, 5, 12);
  const said = (pieces) => pieces.map((p) => p[1]).join('');
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const account of [null, undefined, {}, { stopped: null, intake: null }, { intake: { fiveHourPct: null, sevenDayPct: null } }]) {
        assert.deepEqual(accountWords(account, now, { head: true, unknown: false }), [], `${lang} ${JSON.stringify(account)}`);
        // Unchanged where nothing says otherwise: the status line, glance and the cockpit still say it.
        assert.deepEqual(accountWords(account, now, { head: true }), [['dim', t('acct.unknown.head')]], `${lang} ${JSON.stringify(account)}: the default says it`);
        assert.deepEqual(accountWords(account, now), [['dim', t('acct.unknown')]]);
      }
      // A limit known: the same pieces with or without the option.
      const intake = { fiveHourPct: 41.4, fiveHourResetsAt: now + 3_600_000, sevenDayPct: 90, sevenDayResetsAt: now + 86_400_000 };
      assert.deepEqual(accountWords({ intake }, now, { head: true, unknown: false }), accountWords({ intake }, now, { head: true }), lang);
      assert.ok(said(accountWords({ intake }, now, { head: true, unknown: false })).length > 0);
      // A stop known and no limit: the stop as before (a warning is never what goes), its words unchanged.
      const stopped = { sessionId: 'a', resetsAt: now + 3_600_000, type: 'five_hour' };
      assert.deepEqual(accountWords({ stopped }, now, { head: true, unknown: false }), accountWords({ stopped }, now, { head: true }), `${lang}: a stop`);
    }
  } finally { setLang('ko'); }
});

test('a turn the tower woke (wake \'tower\', D93) has a glyph and words of its own on every surface — never a notification\'s, and never in the legend\'s table of what a transcript can wake a turn with', async () => {
  const { WAKE_GLYPH, wakeGlyph, wakeLabel, isWakePrompt, sinceWords } = await import('../../web/js/words.js');
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      assert.equal(wakeLabel({ wake: 'tower' }), t('turn.wake.tower'), lang);
      assert.notEqual(wakeLabel({ wake: 'tower' }), t('turn.wake.other'), `${lang}: not "started automatically"`);
      assert.notEqual(wakeLabel({ wake: 'tower' }), t('turn.wake.peer'), `${lang}: not another session's message`);
    }
  } finally { setLang('ko'); }
  const glyph = wakeGlyph('tower');
  assert.equal(glyph, '⇢');
  assert.equal(cells(glyph), 1, 'one terminal cell');
  assert.ok(!Object.values(WAKE_GLYPH).includes(glyph), 'a glyph no transcript wake draws');
  // WAKE_GLYPH stays the kinds a transcript's own wake records name (normalize.js wakeKind): the legend lists those.
  assert.ok(!Object.hasOwn(WAKE_GLYPH, 'tower'));
  // The story's stand-in prompt for it is a stand-in, as the others are: a surface says its own words instead.
  assert.equal(isWakePrompt('woken by the tower'), true);
  // Since the human last looked: the tower's wakes are counted under their own glyph, not under other's.
  setLang('ko');
  const said = sinceWords({ turns: { human: 0, auto: { tower: 2, other: 1 } } }).map((p) => p[1]).join('');
  assert.ok(said.includes('⇢2') && said.includes('⟲1'), said);
});

test('pilotWords: off draws nothing; on, AP 0 끔 on the widest windows and AP 0 below; two accounts at 3 and 2 read AP 3·2 with no name; a lowering the tower made unasked is in the attention style (D78)', () => {
  setLang('ko');
  assert.deepEqual(pilotWords({ enabled: false, parts: [], levels: [] }, { wide: true }), []);
  assert.deepEqual(pilotWords(null), []);
  const on = { enabled: true, parts: [{ id: 'a', level: 0, by: 'tower', why: 'restart' }], levels: [0] };
  assert.deepEqual(pilotWords(on, { wide: true }), [['', 'AP 0 끔']]);
  assert.deepEqual(pilotWords(on), [['', 'AP 0']]);
  assert.deepEqual(pilotWords({ ...on, levels: [3, 2] }, { wide: true }), [['', 'AP 3·2']]);
  assert.deepEqual(pilotWords({ ...on, parts: [{ id: 'a', level: 0, by: 'tower', why: 'chain' }] }), [['yellow', 'AP 0']]);
  assert.deepEqual(pilotWords({ ...on, parts: [{ id: 'a', level: 0, by: 'human', why: 'off' }] }), [['', 'AP 0']]);
  setLang('en');
  assert.deepEqual(pilotWords(on, { wide: true }), [['', 'AP 0 Off']]);
  setLang('ko');
});

test('pilotWords: what a status that is not whole draws — no levels or an empty list read as AP 0, a level with no name draws none even wide, parts that are not a list or hold no account draw no attention style', () => {
  setLang('ko');
  assert.deepEqual(pilotWords({ enabled: true }, { wide: true }), [['', 'AP 0 끔']], 'no levels, no parts');
  assert.deepEqual(pilotWords({ enabled: true, levels: [], parts: [] }), [['', 'AP 0']]);
  assert.deepEqual(pilotWords({ enabled: true, levels: 'AP 3', parts: [] }, { wide: true }), [['', 'AP 0 끔']], 'levels that are not a list');
  assert.deepEqual(pilotWords({ enabled: true, levels: [7], parts: [] }, { wide: true }), [['', 'AP 7']], 'a level LEVEL_WORD has no name for');
  assert.deepEqual(pilotWords({ enabled: true, levels: ['toString'], parts: [] }, { wide: true }), [['', 'AP toString']], 'nor a name from a prototype');
  assert.deepEqual(pilotWords({ enabled: true, levels: [0], parts: { a: { by: 'tower', why: 'chain' } } }), [['', 'AP 0']], 'parts that are not a list');
  assert.deepEqual(pilotWords({ enabled: true, levels: [0], parts: [null, 'a', { by: 'tower' }] }), [['yellow', 'AP 0']], 'an account the tower lowered with no reason given is unasked; what is no account is skipped');
  assert.deepEqual(pilotWords({ enabled: 'yes', levels: [3], parts: [] }), [], 'on only when enabled is true');
});

test('ap.level: the five levels\' names, Korean and English, each picked by LEVEL_WORD', () => {
  assert.ok(Object.isFrozen(LEVEL_WORD));
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => LEVEL_WORD[n]), [0, 1, 2, 3, 4].map((n) => `ap.level.${n}`));
  for (const [lang, names] of [['ko', ['끔', '제안만', '묻고 함', '알아서 함', '맡김']], ['en', ['Off', 'Suggests', 'Asks first', 'Acts on its own', 'Delegated']]]) {
    setLang(lang);
    assert.deepEqual([0, 1, 2, 3, 4].map((n) => t(`ap.level.${n}`)), names, lang);
  }
  setLang('ko');
});

test('tokenEstimate: a Hangul, Han or Kana letter is about one token, any other four characters about one, rounded up', () => {
  assert.deepEqual([tokenEstimate(''), tokenEstimate('abcd'), tokenEstimate('abcde'), tokenEstimate('결제'), tokenEstimate('결제 abcd'), tokenEstimate('テスト')], [0, 1, 2, 2, 4, 3]);
});

test('planWords: done, in progress, waiting — the folded line\'s numbers, an account with no session at zero', () => {
  setLang('ko');
  const part = { at: 0, done: [{}, {}, {}], working: [{}, {}], waiting: [{}], resting: 4 };
  assert.deepEqual(planWords(part), [['', '끝남 3'], ['dim', ' · '], ['', '진행 2'], ['dim', ' · '], ['', '기다림 1']]);
  assert.equal(planWords(null).map((p) => p[1]).join(''), '끝남 0 · 진행 0 · 기다림 0');
  setLang('en');
  assert.equal(planWords(part).map((p) => p[1]).join(''), 'Done 3 · In progress 2 · Waiting 1');
  setLang('ko');
});

test('tokenEstimate counts characters, not UTF-16 units: an emoji is one of the other characters, and so is a Han letter past U+FFFF, which lies outside the letters that are about a token each', () => {
  assert.deepEqual([tokenEstimate('😀'), tokenEstimate('😀😀😀😀'), tokenEstimate('😀😀😀😀😀')], [1, 1, 2], 'four emoji are four characters, not eight units');
  assert.deepEqual([tokenEstimate('𠀀'), tokenEstimate('𠀀𠀀𠀀𠀀'), tokenEstimate('𠀀𠀀𠀀𠀀𠀀')], [1, 1, 2], 'U+20000 is outside U+3400–U+9FFF');
  assert.equal(tokenEstimate('결😀𠀀a'), 2, 'one Hangul letter, then three other characters');
});

