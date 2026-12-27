// The cockpit's footer (src/cli/cockpit/footer.js): the rows under the stream, built from the fleet core and the
// interface's words. Pure: a model in, rows of pieces out. Every row fits one cell short of the window, as the screen
// draws it (the steady alphabet), whatever the labels, commands and widths; nothing from a transcript reaches a row as
// a control character.
import test from 'node:test';
import assert from 'node:assert/strict';
import { footerRows, waitingOf, FOOTER_HINT_ROWS } from '../../src/cli/cockpit/footer.js';
import { createSessions } from '../../src/cli/cockpit/overlays/sessions.js';
import { fleetOf } from '../../src/core/fleet.js';
import { glanceOf } from '../../src/core/glance.js';
import { inferStatus } from '../../src/core/status.js';
import { attentionFor } from '../../src/core/attention.js';
import { liveOf } from '../../src/core/feed.js';
import { liveLine } from '../../web/js/words.js';
import { fake, load } from '../helpers.js';
import { cells, paint, steady } from '../../src/cli/term.js';
import { setLang, t } from '../../web/js/i18n.js';

setLang('ko');
const NOW = Date.parse('2026-12-03T05:00:00Z');
const plain = (pieces) => pieces.map((p) => (Array.isArray(p) ? p[1] : p)).join('');
const width = (pieces) => cells(steady(plain(pieces)));

function row(id, { label, state = 'working', since = NOW - 7 * 60_000, signal = null, queued = 0 } = {}) {
  return {
    id, label, project: label, status: { state, basis: 'observed', since, reason: state === 'needs_you' ? 'approval' : null },
    attention: signal ? [signal] : [], activity: { tool: { name: 'Edit', since: NOW - 4000 }, task: null, said: '원장 반올림 규칙을 맞춥니다' },
    evidence: 'failing', context: { pct: 41 }, agents: { running: 1 }, directivesPending: queued,
  };
}
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const LONG = `결제-모듈-리팩터링-${'아주긴이름'.repeat(8)}${ESC}]0;evil${BEL}🚀⚠️👨‍👩‍👧`;
const APPROVAL = {
  id: 'ap1', sessionId: 's2', rule: 'force-push', requestedAt: NOW - 60_000, deadline: NOW + 108_000,
  command: `git push --force-with-lease origin release/2.4\n${ESC}[2J echo ${'x'.repeat(300)}`, segment: 'git push --force-with-lease origin release/2.4',
};

function model(over = {}) {
  const rows = [row('s1', { label: 'shop-api', queued: 1 }), row('s2', { label: 'mobile-app', state: 'needs_you', signal: { code: 'approval', level: 3, since: NOW - 60_000 } }),
    row('s3', { label: LONG, state: 'your_turn' }), row('s4', { label: 'infra', signal: { code: 'error_loop', level: 2, n: 3 } }), row('s5', { label: 'docs-site', state: 'idle' })];
  const fleet = fleetOf(rows.map((r) => glanceOf(r, { approvals: r.id === 's2' ? [APPROVAL] : [] })), null);
  return {
    fleet, focus: 's1', approvals: [APPROVAL],
    live: { sid: 's1', state: 'working', since: NOW - 7 * 60_000, turnStart: NOW - 7 * 60_000, phase: `원장 반올림 규칙을 맞춥니다 ${ESC}[31m빨강`, tool: { name: 'Edit', label: 'ledger.ts', since: NOW - 4000 }, evidence: 'failing', context: 41, agents: { running: 1, failed: 0 } },
    queued: 1, watchers: [{ kind: 'console', id: 'me', label: '관제 터미널' }, { kind: 'page', id: 'page', label: 'page' }], you: { kind: 'console', id: 'me' },
    can: { act: true, why: null }, line: null, deliver: null, ...over,
  };
}

test('the footer: the waiting approval, the fleet, the focused session; key hints only from 28 rows', () => {
  const short = footerRows(model(), { cols: 120, rows: 24, now: NOW });
  assert.equal(short.length, 3);
  assert.match(plain(short[0]), /^⚑ 승인 1 {2}/);
  assert.match(plain(short[0]), /git push --force-with-lease/);
  assert.match(plain(short[0]), /1분 48초 남음/);
  assert.match(plain(short[1]), /⚑\d mobile-app/);
  assert.match(plain(short[1]), /관제: 이 터미널·페이지/);
  assert.match(plain(short[2]), /^▶\d shop-api ● 작업 중/);
  assert.match(plain(short[2]), /⏎1/);
  const tall = footerRows(model(), { cols: 120, rows: FOOTER_HINT_ROWS, now: NOW });
  assert.equal(tall.length, 4);
  assert.match(plain(tall[3]), /i 지시/);
  assert.match(plain(tall[3]), /\? 도움말/);
  const none = footerRows(model({ approvals: [] }), { cols: 120, rows: 24, now: NOW });
  assert.equal(none.length, 2, 'no approval, no row A');
});

test('row C at 80, 100 and 120 columns, with Korean labels and the next compaction beside the context: one cell short of the window, the context never left out for the estimate (wave B)', () => {
  const compaction = { ceiling: 158_000, basis: 'history', distance: 117_400, count: 2, lastAt: NOW - 3600_000, cadenceMs: 3600_000 };
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const korean = model({ fleet: fleetOf([row('s1', { label: '결제-모듈-리팩터링' }), row('s2', { label: '모바일-앱', state: 'needs_you', signal: { code: 'question', level: 3, since: NOW - 60_000 } })].map((r) => glanceOf(r)), null), approvals: [], compaction,
      live: { ...model().live, phase: '원장 반올림 규칙을 맞춥니다', tool: { name: 'Edit', label: 'ledger.ts', since: NOW - 4000 } } });
    for (const cols of [80, 100, 120, 200]) {
      const rows = footerRows(korean, { cols, rows: 30, now: NOW });
      for (const r of rows) assert.ok(width(r) <= cols - 1, `${lang} ${cols}: ${width(r)} ${plain(r)}`);
      const c = plain(rows.find((r) => plain(r).startsWith('▶')));
      // What is shown of row C keeps its order: the estimate only ever after the context's figure.
      const context = c.indexOf(lang === 'ko' ? '컨텍스트 41%' : 'Context 41%');
      const near = c.indexOf(lang === 'ko' ? '다음 압축까지' : 'next compaction');
      if (near >= 0) assert.ok(context >= 0 && context < near, `${lang} ${cols}: ${c}`);
      // The estimate goes before the figure it stands beside is cut.
      if (near >= 0) assert.ok(c.includes(lang === 'ko' ? '컨텍스트 41% · 다음 압축까지' : 'Context 41% · next compaction'), `${lang} ${cols}: ${c}`);
      if (cols === 200) assert.match(c, lang === 'ko' ? /컨텍스트 41% · 다음 압축까지 117k \(추정\) · 1시간마다 압축/ : /Context 41% · next compaction in 117k \(est\.\) · compacts every 1h/, c);
    }
    // No compaction known: nothing said of it.
    assert.doesNotMatch(plain(footerRows({ ...korean, compaction: null }, { cols: 200, rows: 30, now: NOW }).at(-1)), /압축|compaction/);
  }
  setLang('ko');
});

test('every footer row fits one cell short of the window, at every width, with no control character in it', () => {
  const lines = [null, { kind: 'lock' }, { kind: 'hint', text: `글 ${LONG}` },
    { kind: 'editor', pieces: [['bold', '지시 [지금]> '], LONG] },
    { kind: 'confirm', what: `지시 보내기 → ${LONG}`, code: '374', entered: 1, ready: true, wait: 0, left: 8000 },
    { kind: 'confirm', what: '끝내기', code: '374', entered: 0, ready: false, wait: 1500, left: 11_000 }];
  for (const cols of [12, 20, 28, 40, 60, 80, 100, 120, 160]) {
    for (const line of lines) {
      for (const can of [{ act: true, why: null }, { act: false, why: 'revoked' }]) {
        const rows = footerRows(model({ line, can, deliver: line?.kind === 'editor' ? [['dim', `지시는 다음 도구 묶음 직후에 들어갑니다 ${LONG}`]] : null }), { cols, rows: 40, now: NOW });
        for (const r of rows) {
          assert.ok(width(r) <= cols - 1, `${cols} cols, ${line?.kind ?? 'live'}: ${width(r)} cells: ${plain(r)}`);
          assert.ok(!/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/.test(steady(plain(r))), `a control character in ${JSON.stringify(plain(r))}`);
        }
      }
    }
  }
});

test('the approval row counts down to the deadline, and says where a read-only cockpit\'s requests are decided', () => {
  const at = (ms) => plain(footerRows(model(), { cols: 140, rows: 24, now: NOW + ms })[0]);
  assert.match(at(0), /1분 48초 남음/);
  assert.match(at(100_000), /8초 남음/);
  assert.match(at(200_000), /시간 지남/);
  const ro = footerRows(model({ can: { act: false, why: 'read_only' }, approvals: [{ id: null, sessionId: 's2', rule: 'force-push', requestedAt: NOW - 60_000, deadline: NOW + 60_000, glance: true }] }), { cols: 140, rows: 24, now: NOW });
  assert.match(plain(ro[0]), /force-push/);
  assert.match(plain(ro[0]), /결정은 관제탑에서/);
  assert.doesNotMatch(plain(ro[0]), /v 보기/);
});

test('editing: the delivery words take the fleet row, the editor takes the live row; a confirm shows its code only when it may be typed', () => {
  const editing = footerRows(model({ line: { kind: 'editor', pieces: [['bold', '지시 [지금]> '], '반올림은 원 단위 버림'] }, deliver: [['', '▶1 shop-api · 지시는 다음 도구 묶음 직후에 들어갑니다']] }), { cols: 120, rows: 24, now: NOW });
  assert.match(plain(editing[1]), /다음 도구 묶음 직후/);
  assert.match(plain(editing[2]), /^지시 \[지금\]> 반올림은/);
  const waiting = footerRows(model({ line: { kind: 'confirm', what: '지시 보내기', code: '374', entered: 0, ready: false, wait: 1500, left: 11_000 } }), { cols: 120, rows: 24, now: NOW });
  assert.match(plain(waiting.at(-1)), /2초 뒤에 확인 숫자가 나옵니다/);
  assert.doesNotMatch(plain(waiting.at(-1)), /374/);
  const ready = footerRows(model({ line: { kind: 'confirm', what: '지시 보내기', code: '374', entered: 1, ready: true, wait: 0, left: 8000 } }), { cols: 120, rows: 24, now: NOW });
  assert.match(plain(ready.at(-1)), /확인 숫자 374/);
  assert.match(plain(ready.at(-1)), /1\/3/);
  const locked = footerRows(model({ line: { kind: 'lock' } }), { cols: 120, rows: 24, now: NOW });
  assert.match(plain(locked.at(-1)), /입력 잠김/);
});

test('a cockpit that cannot act says so on the fleet row, and how to attach again', () => {
  const revoked = footerRows(model({ can: { act: false, why: 'revoked' } }), { cols: 140, rows: 24, now: NOW });
  assert.match(plain(revoked[1]), /연결 끊김/);
  assert.match(plain(revoked[1]), /A 다시 연결/);
  const ro = footerRows(model({ can: { act: false, why: 'read_only' }, approvals: [] }), { cols: 140, rows: 24, now: NOW });
  assert.match(plain(ro[0]), /읽기 전용/);
});

test('with nobody watching, the fleet row says where an approval goes as the gate policy in force says it, the page\'s meaning (cl.away.*): the terminal under "ask", Claude Code\'s own check under "pass", nothing to approve with the gate off', () => {
  const ROWS = [
    // [gate, ko, en, says the terminal]
    [{ enabled: true, whenUnwatched: 'ask' }, '보는 사람 없음 — 승인은 터미널로', 'nobody watching — approvals go to the terminal', true],
    [{ enabled: true, whenUnwatched: 'pass' }, '보는 사람 없음 — 게이트가 비켜섬', 'nobody watching — the gate steps aside', false],
    [{ enabled: false, whenUnwatched: 'ask' }, '보는 사람 없음 — 게이트 꺼짐', 'nobody watching — the gate is off', false],
    [{ enabled: false, whenUnwatched: 'pass' }, '보는 사람 없음 — 게이트 꺼짐', 'nobody watching — the gate is off', false],
    // A policy the footer was not told: who watches, and no claim about where an approval goes.
    [null, '보는 사람 없음', 'nobody watching', false],
  ];
  try {
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      for (const [gate, ko, en, terminal] of ROWS) {
        const want = lang === 'ko' ? ko : en;
        const rows = footerRows(model({ watchers: [], gate, approvals: [] }), { cols: 200, rows: 24, now: NOW });
        const b = plain(rows[0]);
        assert.ok(b.endsWith(want), `${lang} ${JSON.stringify(gate)}: ${b}`);
        if (!terminal) assert.doesNotMatch(b, lang === 'ko' ? /터미널/ : /terminal/, `${lang} ${JSON.stringify(gate)}: ${b}`);
        for (const cols of [60, 80, 100]) {
          for (const r of footerRows(model({ watchers: [], gate, approvals: [] }), { cols, rows: 30, now: NOW })) assert.ok(width(r) <= cols - 1, `${lang} ${cols}: ${width(r)} ${plain(r)}`);
        }
        // Someone watching: who, whatever the policy.
        const watched = plain(footerRows(model({ gate, approvals: [] }), { cols: 200, rows: 24, now: NOW })[0]);
        assert.ok(watched.endsWith(lang === 'ko' ? '관제: 이 터미널·페이지' : 'Watching: this terminal·page'), `${lang}: ${watched}`);
      }
    }
  } finally { setLang('ko'); }
});

test('while hooks cannot find the tower, the fleet row says that and names nobody as watching, whoever watches and whatever the policy (state.found)', () => {
  try {
    for (const [lang, want] of [['ko', '훅이 이 관제탑을 찾지 못합니다'], ['en', 'Hooks cannot find this tower']]) {
      setLang(lang);
      for (const over of [{}, { watchers: [], gate: { enabled: true, whenUnwatched: 'ask' } }]) {
        for (const cols of [60, 80, 200]) {
          const rows = footerRows(model({ approvals: [], unfound: true, ...over }), { cols, rows: 30, now: NOW });
          const b = plain(rows[0]);
          assert.ok(b.endsWith(want), `${lang} ${cols}: ${b}`);
          assert.ok(!b.includes(lang === 'ko' ? '관제:' : 'Watching:') && !b.includes(lang === 'ko' ? '보는 사람' : 'nobody'), b);
          assert.match(rows[0].at(-1)[0], /red/, 'an alarm, not a dim word');
          for (const r of rows) assert.ok(width(r) <= cols - 1, `${lang} ${cols}: ${width(r)} ${plain(r)}`);
        }
      }
    }
    setLang('ko');
    const cut = plain(footerRows(model({ approvals: [], unfound: true, can: { act: false, why: 'revoked' } }), { cols: 140, rows: 24, now: NOW })[0]);
    assert.match(cut, /연결 끊김/, 'a cockpit that cannot act says why first');
    // One that only reads lost nothing of its own, and A finds no tower to attach to while hooks find none.
    for (const why of ['read_only', 'unattached']) {
      const reads = (unfound) => plain(footerRows(model({ approvals: [], unfound, can: { act: false, why } }), { cols: 140, rows: 24, now: NOW })[0]);
      assert.ok(reads(true).endsWith('훅이 이 관제탑을 찾지 못합니다'), `${why}: ${reads(true)}`);
      assert.ok(reads(false).endsWith(t(`ck.why.${why}.short`)), `${why}: ${reads(false)}`);
    }
    // What A answers there fits row C of a window of 80 columns whole: its end is where to look.
    for (const lang of ['ko', 'en']) {
      setLang(lang);
      const hint = footerRows(model({ approvals: [], unfound: true, line: { kind: 'hint', text: t('ck.attach.lost') }, can: { act: false, why: 'unattached' } }), { cols: 80, rows: 24, now: NOW })[1];
      assert.equal(plain(hint), t('ck.attach.lost'), lang);
    }
  } finally { setLang('ko'); }
});

test('whatever the policy, the words for nobody watching leave the fleet row the room the "ask" words leave it: a session waiting on the human keeps its ⚑ and its name', () => {
  const ASK = { enabled: true, whenUnwatched: 'ask' };
  const GATES = [ASK, { enabled: true, whenUnwatched: 'pass' }, { enabled: false, whenUnwatched: 'ask' }, null];
  // One session waits on the human, one works: the fleet row has room to name the one that waits.
  const one = (over) => ({ ...model({ watchers: [], approvals: [], ...over }), fleet: fleetOf([glanceOf(row('s2', { label: 'mobile-app', state: 'needs_you', signal: { code: 'approval', level: 3, since: NOW - 60_000 } }), { approvals: [APPROVAL] }), glanceOf(row('s1', { label: 'shop-api' }), { approvals: [] })], null) });
  try {
    for (const [lang, widths, lead] of [['ko', [60, 70, 80, 90, 100], '보는 사람'], ['en', [80, 90, 100], 'nobody']]) {
      setLang(lang);
      const wide = (gate) => { const b = plain(footerRows(model({ watchers: [], gate, approvals: [] }), { cols: 200, rows: 30, now: NOW })[0]); return b.slice(b.lastIndexOf(lead)); };
      for (const gate of GATES) {
        // The words themselves: no wider than the "ask" words, so the fleet keeps the room it has under "ask".
        assert.ok(cells(wide(gate)) <= cells(wide(ASK)), `${lang} ${JSON.stringify(gate)}: ${cells(wide(gate))} cells, "ask" ${cells(wide(ASK))}: ${wide(gate)}`);
        for (const cols of widths) {
          const b = plain(footerRows(one({ gate }), { cols, rows: 30, now: NOW })[0]);
          assert.match(b, /⚑\s*1 mobile-/, `${lang} ${cols} ${JSON.stringify(gate)}: the waiting session keeps its ⚑ and its name: ${b}`);
        }
      }
    }
  } finally { setLang('ko'); }
});

test('with no session followed the footer says how to find one', () => {
  const rows = footerRows(model({ fleet: fleetOf([], null), focus: null, live: null, approvals: [], queued: 0 }), { cols: 80, rows: 24, now: NOW });
  assert.ok(rows.length >= 1);
  assert.match(plain(rows.at(-1)), /따라갈 세션이 없습니다/);
});

test('a state that is inferred says so wherever the cockpit draws it: row C, with or without live data, and the sessions window', () => {
  const r = row('s1', { label: 'shop-api', state: 'needs_you', signal: { code: 'approval', level: 3, since: NOW - 60_000 } });
  r.status.basis = 'inferred';
  const fleet = fleetOf([glanceOf(r)], null);
  const base = { fleet, focus: 's1', approvals: [], queued: 0, watchers: [], you: null, can: { act: true, why: null }, line: null, deliver: null };
  const fallback = footerRows({ ...base, live: null }, { cols: 120, rows: 24, now: NOW });
  assert.match(plain(fallback.at(-1)), /나를 기다림 \(추정\)/, plain(fallback.at(-1)));
  const live = footerRows({ ...base, live: { sid: 's1', state: 'needs_you', since: NOW - 60_000 } }, { cols: 120, rows: 24, now: NOW });
  assert.match(plain(live.at(-1)), /나를 기다림 \(추정\)/, plain(live.at(-1)));
  const win = createSessions({ sessions: () => fleet.entries.map((e) => ({ ...e, row: r })), now: () => NOW, setFocus() {}, close() {} });
  const drawn = win.render({ cols: 120, rows: 10 }).map((x) => (Array.isArray(x) ? plain(x) : x));
  assert.ok(drawn.some((x) => /shop-api\s+나를 기다림 \(추정\)/.test(x)), drawn.join('\n'));
  // Observed, nothing is added.
  r.status.basis = 'observed';
  const seen = fleetOf([glanceOf(r)], null);
  assert.ok(!plain(footerRows({ ...base, fleet: seen, live: null }, { cols: 120, rows: 24, now: NOW }).at(-1)).includes('(추정)'));
});

test('row C at every width: a guess the live line says — the state, that a stopped session continues on its own, how far the next compaction is — is never left without its grade, whatever stands after it', () => {
  const GRADES = {
    ko: [[/작업 중|내 차례/, '(추정)'], [/스스로/, '(추정)'], [/압축까지/, '(추정)']],
    en: [[/Working|Your turn/, '(inferred)'], [/continues/, '(estimate)'], [/compaction/, '(est.)']],
  };
  const until = NOW + 3_600_000;
  const lives = [
    { state: 'working', since: NOW - 60_000, turnStart: NOW - 60_000, phase: '원장', tool: null, evidence: 'na', context: 41, agents: { running: 0, failed: 0 } },
    { state: 'your_turn', since: NOW - 60_000, reason: 'rate_limited', until, auto: true, signal: { code: 'rate_limited', level: 2, until, auto: true }, evidence: 'na', context: 41, agents: { running: 0, failed: 0 } },
  ];
  try {
    for (const [lang, grades] of Object.entries(GRADES)) {
      setLang(lang);
      for (const live of lives) {
        const r = row('s1', { label: '정산 스크립트', state: live.state });
        r.status.basis = 'inferred';
        const fleet = fleetOf([glanceOf(r)], null);
        for (const [stop, stopNote] of [[null, null], ['armed', 'unreached']]) {
          let whole = false;
          let line = '';
          for (let cols = 10; cols <= 240; cols += 1) {
            const m = { fleet, focus: 's1', approvals: [], live: { sid: 's1', ...live }, compaction: { ceiling: 180_000, distance: 123_000, cadenceMs: null }, queued: 0, stop, stopNote, watchers: [], you: null, can: { act: true, why: null }, line: null, deliver: null };
            line = plain(footerRows(m, { cols, rows: 24, now: NOW }).at(-1));
            for (const [says, grade] of grades) {
              // What the row says from the guess on, up to the next one.
              const said = says.exec(line);
              if (said) assert.ok(line.slice(said.index).split(' · ').slice(0, 2).join(' · ').includes(grade), `${lang} ${cols}: ${line}`);
            }
            whole ||= grades.every(([says]) => says.test(line) || (live.state === 'working' && /스스로|continues/.test(says.source)));
          }
          assert.ok(whole, `${lang} ${live.state}: wide enough, every guess is said: ${line}`);
        }
      }
    }
  } finally { setLang('ko'); }
});

test('the sessions window at every width: a state that is a guess is never left without its grade', () => {
  const r = row('s1', { label: 'shop-api' });
  r.status.basis = 'inferred';
  const fleet = fleetOf([glanceOf(r)], null);
  try {
    for (const [lang, says, grade] of [['ko', /작업|중/, '(추정)'], ['en', /Work/, '(inferred)']]) {
      setLang(lang);
      for (let cols = 10; cols <= 90; cols += 1) {
        const win = createSessions({ sessions: () => fleet.entries.map((e) => ({ ...e, row: r })), now: () => NOW, setFocus() {}, close() {} });
        const line = win.render({ cols, rows: 10 }).map((x) => paint(x, { cols: cols - 1 })).find((x) => x.includes('▶'));
        assert.ok(!says.test(line) || line.includes(grade), `${lang} ${cols}: ${line}`);
      }
    }
  } finally { setLang('ko'); }
});

test('an approval the footer learns of is told with the core\'s approval: the state, basis, signal and level the core gives a session its desk holds a request for (R-P15-6)', () => {
  // The core's own reading of such a session, through the rules the tower runs (status, attention, the live view).
  const s = load(fake().prompt('배포해줘').pending('Bash', { command: 'git push --force origin main' }));
  const status = inferStatus(s, { now: NOW, approvals: 1 });
  const attention = attentionFor(s, status, { now: NOW });
  const core = liveOf({ id: 's1', story: { turns: [] }, status, attention });
  assert.equal(core.signal?.code, 'approval');
  // The cockpit reads the same session as working: its own records do not show the request.
  const entry = { id: 's1', badge: 1, label: 'shop-api', state: 'working', basis: 'inferred', reason: 'busy', since: NOW - 60_000, signal: { code: 'error_loop', level: 2, n: 3 } };
  const m = { fleet: { entries: [entry], top: 's1' }, focus: 's1', approvals: [{ id: 'ap1', sessionId: 's1', rule: 'force-push', requestedAt: NOW - 30_000 }],
    live: { sid: 's1', state: 'working', turnStart: NOW - 90_000, phase: '푸시합니다', signal: { code: 'error_loop', level: 2, n: 3, text: '' } } };
  const w = waitingOf(m);
  const pick = (x) => ({ state: x.state, signal: x.signal && { code: x.signal.code, level: x.signal.level } });
  assert.deepEqual(pick(w.live), pick(core), 'row C\'s live view says what the core\'s does');
  const e = w.fleet.entries[0];
  assert.deepEqual({ ...pick(e), basis: e.basis, reason: e.reason }, { ...pick(core), basis: status.basis, reason: status.reason }, 'row B\'s entry says the core\'s status and signal');
  assert.equal(e.since, NOW - 30_000, 'waiting since the request');
  // Told as the core's live line tells it, whatever the footer was given.
  const said = (live) => liveLine(live, NOW).map((p) => (Array.isArray(p) ? p[1] : p)).join('');
  assert.match(said(w.live), /승인 대기/);
  assert.equal(said({ ...w.live, signal: { ...core.signal, text: '' } }), said(w.live), 'the footer has no text of the request: the rest is the core\'s');
  // A session that already waits on the human with a signal a line tells keeps it, and how long it has waited.
  const asked = { ...m, live: { sid: 's1', state: 'needs_you', since: NOW - 19 * 60_000, signal: { code: 'question', level: 3, text: 'A로 갈까요?' } } };
  assert.deepEqual(waitingOf(asked).live, asked.live);
});
