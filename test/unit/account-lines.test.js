// The words of several accounts: one line for each account that knows something, by name, the stopped one that lifts first
// at the head; and what the page's head keeps of the first line. With no accounts each is accountWords' one line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { accountLines, accountNameOf, accountWords, bandHead } from '../../web/js/words.js';
import { cells } from '../../src/cli/term.js';
import { setLang } from '../../web/js/i18n.js';

process.env.TZ = 'UTC';
const at = (clock) => Date.parse(`2026-12-23T${clock}:00Z`);
const NOW = at('11:00');
const text = (pieces) => pieces.map((p) => p[1]).join('');
const said = (account, accounts, now = NOW, o = {}) => accountLines(account, accounts, now, o).map(text);
const inEnglish = (fn) => { setLang('en'); try { return fn(); } finally { setLang('ko'); } };
const acc = (id, folder, over = {}) => ({ id, folder, name: null, kind: null, stopped: null, intake: null, ...over });
const stop = (resetsAt, type = 'five_hour') => ({ type, resetsAt, sessionId: `of-${resetsAt}`, observedAt: NOW - 1000 });
const uses = (five, fiveAt, seven, sevenAt) => ({ fiveHourPct: five, fiveHourResetsAt: fiveAt, sevenDayPct: seven, sevenDayResetsAt: sevenAt, at: NOW - 1000 });
const mine = acc('aaaaaaaa', '.claude', { intake: uses(12, at('13:00'), 20, at('21:00')) });
const work = acc('bbbbbbbb', '.claude-work', { stopped: stop(at('14:00')), intake: uses(100, at('14:00') + 20_000, 62, at('21:00')) });
test.after(() => setLang('ko'));

test('accountLines: one line for each account, the stopped one first, and the limit it met is not said twice', () => {
  assert.deepEqual(said(null, [work, mine]), [
    '.claude-work: 사용 한도로 멈춤 · 14:00에 풀림 · 5시간 한도 · 7일 62% 21:00 초기화',
    '.claude: 5시간 12% 13:00 초기화 · 7일 20% 21:00 초기화',
  ]);
  assert.deepEqual(inEnglish(() => said(null, [work, mine])), [
    '.claude-work: Stopped by a usage limit · lifts at 14:00 · 5-hour limit · 7d 62% resets 21:00',
    '.claude: 5h 12% resets 13:00 · 7d 20% resets 21:00',
  ]);
  assert.deepEqual(accountLines(null, [work], NOW)[0].slice(0, 3), [['dim name', '.claude-work'], ['dim', ': '], ['red', '사용 한도로 멈춤 · 14:00에 풀림']]);
  // The same window with another reset time (61 s away) is another reading: said. One all of whose limits were said is not "모름".
  assert.deepEqual(said(null, [{ ...work, intake: uses(100, at('14:00') + 61_000, null, null) }]), ['.claude-work: 사용 한도로 멈춤 · 14:00에 풀림 · 5시간 한도 · 5시간 100% 14:01 초기화']);
  assert.deepEqual(said(null, [{ ...work, intake: uses(100, at('14:00'), null, null) }]), ['.claude-work: 사용 한도로 멈춤 · 14:00에 풀림 · 5시간 한도']);
});

test('accountLines with `others`: the first line says the other stopped accounts too, in the group nothing drops', () => {
  const home = { ...mine, stopped: stop(at('14:00')), intake: null };
  const later = { ...work, stopped: stop(at('18:00')), intake: null };
  const kept = (accounts) => text(bandHead(accountLines(null, accounts, NOW, { others: true })).kept);
  assert.equal(said(null, [home, later], NOW, { others: true })[0], '.claude: 사용 한도로 멈춤 · 14:00에 풀림 · .claude-work도 멈춤(18:00에 풀림) · 5시간 한도 · 한도 사용률 모름');
  assert.equal(kept([home, later]), '.claude: 사용 한도로 멈춤 · 14:00에 풀림 · .claude-work도 멈춤(18:00에 풀림)');
  assert.equal(inEnglish(() => kept([home, later])), '.claude: Stopped by a usage limit · lifts at 14:00 · .claude-work also stopped (lifts at 18:00)');
  const third = acc('cccccccc', 'lab', { stopped: stop(at('19:00')) });
  assert.equal(kept([home, later, third]), '.claude: 사용 한도로 멈춤 · 14:00에 풀림 · 외 2개 계정도 멈춤');
  assert.equal(inEnglish(() => kept([home, later, third])), '.claude: Stopped by a usage limit · lifts at 14:00 · +2 more accounts stopped');
  // Another account's name is a piece of its own, which a head may cut; every piece of it is the warning's.
  const also = (accounts) => accountLines(null, accounts, NOW, { others: true })[0].slice(3, 6);
  assert.deepEqual(also([home, later]), [['red also', ' · '], ['red also name', '.claude-work'], ['red also', '도 멈춤(18:00에 풀림)']]);
  assert.deepEqual(inEnglish(() => also([home, later])), [['red also', ' · '], ['red also name', '.claude-work'], ['red also', ' also stopped (lifts at 18:00)']]);
  // A head without the room for the whole words says a named account's stop in fewer in English, and the others by their number.
  const short = (accounts) => bandHead(accountLines(null, accounts, NOW, { others: 'count' }));
  assert.equal(text(short([home, later]).kept), '.claude: 사용 한도로 멈춤 · 14:00에 풀림 · 외 1개 계정도 멈춤');
  assert.equal(inEnglish(() => text(short([home, later]).kept)), '.claude: Stopped · lifts at 14:00 · +1 stopped');
  assert.equal(text(short([home, later, third]).kept), kept([home, later, third]));
  assert.equal(inEnglish(() => text(short([home, later, third]).kept)), '.claude: Stopped · lifts at 14:00 · +2 stopped');
  const one = [{ ...later, intake: uses(100, at('18:00'), 62, at('21:00')) }, { ...home, stopped: null }];
  assert.equal(text(short(one).kept), '.claude-work: 사용 한도로 멈춤 · 18:00에 풀림');
  assert.equal(inEnglish(() => text(short(one).kept)), '.claude-work: Stopped · lifts at 18:00', 'one stopped of several: as short, so that its name has the room');
  const groups = (o) => { const h = bandHead(accountLines(null, one, NOW, o)); return [h.rest, h.both]; };
  for (const say of [(fn) => fn(), inEnglish]) assert.deepEqual(say(() => groups({ others: 'count' })), say(() => groups({ others: true })), 'what gives way after the stop is the same');
  // The title has every word, whatever the head leaves out.
  const whole = (accounts) => bandHead(accountLines(null, accounts, NOW, { others: true })).title;
  for (const accounts of [one, [home, later], [home, later, third]]) for (const say of [(fn) => fn(), inEnglish]) assert.equal(say(() => short(accounts).title), say(() => whole(accounts)));
  assert.match(short([home, later]).title, /\n\.claude-work: 사용 한도로 멈춤 · 18:00에 풀림/);
  assert.ok(!said(null, [home, later]).join('\n').includes('도 멈춤('), 'a terminal, which has a line for each, does not say it twice');
});

test('accountLines goes by the time it is drawn at, not the time the accounts were read', () => {
  const home = { ...mine, stopped: stop(at('12:00')), intake: uses(100, at('12:00'), 20, at('21:00')) };
  const later = { ...work, stopped: stop(at('18:00')) };
  assert.match(said(null, [home, later])[0], /^\.claude: 사용 한도로 멈춤/);
  const past = said(null, [home, later], at('12:01'), { others: true });
  assert.match(past[0], /^\.claude-work: 사용 한도로 멈춤 · 18:00에 풀림/, 'the stop that lifted no longer leads');
  assert.ok(!past[0].includes('도 멈춤('));
  assert.equal(past[1], '.claude: 7일 20% 21:00 초기화');
  assert.deepEqual(said(null, [home, later], at('18:01')).map((l) => l.split(':')[0]), ['.claude-work', '.claude'], 'none stopped: the most used window still running leads');
});

test('accountLines: an account nothing is known of has no line; when none is known, one unnamed line says so where it is asked for', () => {
  const blank = [acc('cccccccc', 'lab'), acc('dddddddd', 'x')];
  assert.equal(said(null, [work, ...blank]).length, 1);
  assert.deepEqual(accountLines(null, blank, NOW), [accountWords(null, NOW, { head: true })]);
  assert.deepEqual(accountLines(null, blank, NOW, { unknown: false }), []);
});

test('with no accounts there is one line, accountWords\' own, and the head keeps of it what it kept in 0.6.0', () => {
  const both = { stopped: work.stopped, intake: work.intake };
  for (const account of [both, { stopped: null, intake: uses(40, at('13:00'), 80, at('21:00')) }, { stopped: null, intake: uses(1, null, 2, null) }]) {
    for (const accounts of [undefined, null, []]) for (const others of [true, 'count']) for (const say of [(fn) => fn(), inEnglish]) {
      assert.deepEqual(say(() => accountLines(account, accounts, NOW, { others })), [say(() => accountWords(account, NOW, { head: true }))]);
    }
  }
  assert.deepEqual([accountLines(null, undefined, NOW), accountLines(null, undefined, NOW, { unknown: false })], [[accountWords(null, NOW, { head: true })], []]);
  const head = (account) => { const h = bandHead(accountLines(account, undefined, NOW, { unknown: false })); return [text(h.kept), h.rest.map(text), h.title, h.both]; };
  assert.deepEqual(head(both), ['사용 한도로 멈춤 · 14:00에 풀림', [' · 5시간 한도', ' · 5시간 100% 14:00 초기화', ' · 7일 62% 21:00 초기화'], '사용 한도로 멈춤 · 14:00에 풀림 · 5시간 한도 · 5시간 100% 14:00 초기화 · 7일 62% 21:00 초기화', false]);
  assert.deepEqual(head({ intake: uses(40, at('13:00'), 80, at('21:00')) }), ['5시간 40% 13:00 초기화 · 7일 80%', [' 21:00 초기화'], '5시간 40% 13:00 초기화 · 7일 80% 21:00 초기화', false]);
  assert.deepEqual(head({ intake: uses(1, null, 2, null) }), ['', ['5시간 1%', ' · 7일 2%'], '5시간 1% · 7일 2%', false]);
  assert.deepEqual(head(null), ['', [], '', false]);
});

test('bandHead: the title has every account\'s line; two stopped at once leave no group to drop', () => {
  const h = bandHead(accountLines(null, [work, mine], NOW, { unknown: false, others: true }));
  assert.deepEqual([text(h.kept), h.rest.map(text), h.both], ['.claude-work: 사용 한도로 멈춤 · 14:00에 풀림', [' · 5시간 한도', ' · 7일 62% 21:00 초기화'], false]);
  assert.equal(h.title, '.claude-work: 사용 한도로 멈춤 · 14:00에 풀림 · 5시간 한도 · 7일 62% 21:00 초기화\n.claude: 5시간 12% 13:00 초기화 · 7일 20% 21:00 초기화');
  const two = bandHead(accountLines(null, [work, { ...mine, stopped: stop(at('18:00')) }], NOW, { unknown: false, others: true }));
  assert.deepEqual([two.both, two.rest], [true, []]);
  assert.match(two.title, /5시간 한도 · 7일 62%/, 'what the head leaves out is in the title');
});

test('accountNameOf: the name given, else the kind confirmed, else the folder; two of one word are told apart by their folders', () => {
  assert.deepEqual([acc('a', '.claude'), acc('a', '.claude', { kind: 'personal' }), acc('a', '.claude', { name: '집', kind: 'personal' })].map((a) => accountNameOf(a)), ['.claude', '개인', '집']);
  const two = [acc('a', '.claude-work', { kind: 'work' }), acc('b', '.claude-lab', { kind: 'work' })];
  assert.deepEqual(two.map((a) => accountNameOf(a, two)), ['회사 (.claude-work)', '회사 (.claude-lab)']);
  assert.equal(inEnglish(() => accountNameOf(two[0], two)), 'Work (.claude-work)');
  assert.equal(accountNameOf(null), '');
  const long = acc('a', '아주긴폴더이름을가진설정폴더와그뒤의말', { stopped: stop(at('14:00')) });
  const [line] = accountLines(null, [long], NOW, { nameMax: 24, cells });
  assert.deepEqual([cells(line[0][1]) <= 24, line[0][1].endsWith('…'), line[1][1]], [true, true, ': '], 'a terminal cuts a long name');
});
