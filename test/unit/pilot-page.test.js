// The page's autopilot, without a browser (web/js/pilot.js): when the chip's status changed, what a row of the popover
// says of an account and which buttons it holds, what the account sheet sends, how long "personal" waits (D19) and how
// long a name is as the tower counts it, which refusal makes the page read the health again, the words a row gives the
// level's reason and the account's journal, and the banner of a broken journal the health tells of — an alarm raised as
// the tower starts is sent before any page is there to hear it; the direction card's folded line (dirLine). And the
// timeline's decisions view (web/js/timeline.js): which journal lines it lists and what one line says, where its quoted
// words came from among it (D113). What the restart banner says, the body [방향 다시 켜기] sends, and the project's
// direction a session inherits; what of a direction's text is in view — the window's, or the part of it a pinch zoomed
// in on — and what of it was seen, kept only while it is laid out as it was. And that the accounts' skeleton on the
// page is the overview answer's own, never merged with the one before (web/js/api.js mergeOverview). The browser
// globals the page's modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const kept = new Map();
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.window.innerWidth ??= 1440;
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };

const { chipChanged, SETTLE_MS, CHIP_WORD_PX, partRow, sheetPlan, whyKey, journalKey, refilled, NAME_MAX, nameLength, offRefusal, journalBanners, journalBreak, dirLine, restartWords, inheritOf, confirmBody, partLabel, spansWith, seenWith, viewOf, inView } = await import('../../web/js/pilot.js');
const { decisionRows, decisionLine, newestOnto, olderOnto, decisionBand, emptyNote, unreadJournal } = await import('../../web/js/timeline.js');
const { setLang, t } = await import('../../web/js/i18n.js');
const { ko: pilotKo, en: pilotEn } = await import('../../web/js/strings/pilot.js');
const { mergeOverview } = await import('../../web/js/api.js');

test('chipChanged: a level, who set it, why or when, in any account, is a change; the same status read again is not; the first status is not', () => {
  const s = { enabled: true, levels: [0], parts: [{ id: 'a', level: 0, by: 'tower', why: 'restart', at: 1 }] };
  assert.equal(chipChanged(null, s), false);
  assert.equal(chipChanged(s, structuredClone(s)), false);
  assert.equal(chipChanged(s, { ...s, parts: [{ ...s.parts[0], by: 'human', why: 'off', at: 2 }] }), true);
  assert.equal(chipChanged(s, { enabled: false, levels: [], parts: [] }), true);
  assert.equal(SETTLE_MS, 800);
});

test('CHIP_WORD_PX: the chip draws its level\'s name only on windows of 1920 px or wider, where the head has room to spare for it', () => {
  assert.ok(Number.isInteger(CHIP_WORD_PX) && CHIP_WORD_PX >= 1920, String(CHIP_WORD_PX));
});

test('chipChanged: the time the status was read is no change, nor is what a row says beside the gauge; another account, one more or one fewer is', () => {
  const a = { id: 'a', level: 0, by: 'tower', why: 'restart', at: 1, head8: 'aaaaaaaa', rev: 1 };
  const s = { enabled: true, at: 10, levels: [0], parts: [a] };
  assert.equal(chipChanged(s, { ...s, at: 20, parts: [{ ...a, head8: 'bbbbbbbb', rev: 2 }] }), false, 'read again later, a line written and a revision later: the chip says the same');
  assert.equal(chipChanged(s, { ...s, parts: [{ ...a, id: 'b' }] }), true);
  assert.equal(chipChanged(s, { ...s, parts: [a, { ...a, id: 'b' }] }), true);
  assert.equal(chipChanged({ ...s, parts: [a, { ...a, id: 'b' }] }, s), true);
  assert.equal(chipChanged(s, { ...s, parts: [{ ...a, level: 1 }] }), true);
});

test('partRow: an account in the popover — its kind\'s word, a note while undeclared or only shown from disk, and 확인… only beside a declaration read from disk', () => {
  assert.deepEqual(partRow({ kind: 'work', declared: null, confirmed: false, fromDisk: false }), { kind: 'ap.part.work', note: 'ap.part.undeclared', actions: ['declare'] });
  assert.deepEqual(partRow({ kind: 'work', declared: 'personal', confirmed: false, fromDisk: true }), { kind: 'ap.part.work', note: 'ap.part.fromDisk', actions: ['declare', 'confirm'] });
  assert.deepEqual(partRow({ kind: 'work', declared: null, confirmed: false, fromDisk: true }), { kind: 'ap.part.work', note: 'ap.part.undeclared', actions: ['declare'] }, 'a name from disk alone is nothing to confirm');
  assert.deepEqual(partRow({ kind: 'personal', declared: 'personal', confirmed: true, fromDisk: false }), { kind: 'ap.part.personal', note: null, actions: ['declare'] });
});

test('sheetPlan: a declaration from disk is confirmed as it is or saved as a new one once changed; personal waits SETTLE_MS either way; the sheet marks what differs from the last confirmed record (D19)', () => {
  const disk = { id: 'a', name: '개인', declared: 'personal', fromDisk: true, confirmed: false, diskCheck: { kind: 'changed', name: 'same' } };
  assert.deepEqual(sheetPlan(disk, { name: ' 개인 ', kind: 'personal' }, { confirming: true }), { send: 'confirm', settle: true, marks: { name: null, kind: 'changed' } });
  assert.deepEqual(sheetPlan(disk, { name: '개인', kind: 'work' }, { confirming: true }), { send: 'declare', settle: false, marks: { name: null, kind: 'changed' } });
  assert.deepEqual(sheetPlan({ ...disk, diskCheck: { kind: 'unrecorded', name: 'unrecorded' } }, { name: '개인', kind: 'personal' }, { confirming: true }).marks, { name: 'unrecorded', kind: 'unrecorded' });
  assert.deepEqual(sheetPlan({ id: 'b', name: null, declared: null, fromDisk: false, confirmed: false, diskCheck: null }, { name: '', kind: 'personal' }), { send: 'declare', settle: true, marks: { name: null, kind: null } });
  assert.deepEqual(sheetPlan({ id: 'b', name: null, declared: null, fromDisk: false, confirmed: false, diskCheck: null }, { name: '', kind: 'work' }).settle, false);
});

test('sheetPlan: a name changed in the sheet is a new declaration; a name left empty is the same as none on disk', () => {
  const disk = { id: 'a', name: '개인', declared: 'personal', fromDisk: true, confirmed: false, diskCheck: { kind: 'same', name: 'same' } };
  assert.equal(sheetPlan(disk, { name: '집', kind: 'personal' }, { confirming: true }).send, 'declare');
  assert.equal(sheetPlan({ ...disk, name: null }, { name: '   ', kind: 'personal' }, { confirming: true }).send, 'confirm');
  assert.deepEqual(sheetPlan(disk, { name: '개인', kind: 'personal' }).send, 'declare', 'not confirming, the same words are a declaration');
  assert.deepEqual(sheetPlan(disk, { name: '개인', kind: 'personal' }).marks, { name: null, kind: null }, 'marks only while confirming');
});

test('whyKey: why an account is at its level, by an explicit map — a restart, a broken chain (its line), a journal that could not be read, a person\'s off or setting — and nothing for a reason it does not know', () => {
  const at = Date.parse('2026-12-21T09:05:00Z');
  assert.equal(whyKey({ why: 'restart', by: 'tower', at }).key, 'ap.down.restart');
  assert.deepEqual(whyKey({ why: 'chain', by: 'tower', at, brokenAt: 2, brokenWhy: 'hash' }), { key: 'ap.down.chain', vars: { line: 2 } });
  assert.equal(whyKey({ why: 'chain', by: 'tower', at, brokenAt: 0, brokenWhy: 'unreadable' }).key, 'ap.down.unreadable');
  assert.equal(whyKey({ why: 'off', by: 'human', at }).key, 'ap.by.off');
  assert.equal(whyKey({ why: 'set', by: 'human', at }).key, 'ap.by.set');
  assert.equal(typeof whyKey({ why: 'off', by: 'human', at }).vars.at, 'string');
  assert.equal(whyKey({ why: 'toString', by: 'tower', at }), null, 'a reason is looked up as the map\'s own key');
  assert.equal(whyKey({ why: 'later', by: 'tower', at }), null);
});

test('journalKey: an account\'s journal in its row — the line its chain broke at, or that it could not be read, whatever the level\'s reason says now; else its head\'s first 8 digits, or none yet', () => {
  assert.deepEqual(journalKey({ head8: 'a3f9c2e1', brokenAt: 2, brokenWhy: 'hash', why: 'off' }), { key: 'ap.journal.broken', vars: { line: 2 } }, 'turned off after the break, the row still says the chain broke');
  assert.deepEqual(journalKey({ head8: null, brokenAt: 0, brokenWhy: 'unreadable', why: 'chain' }), { key: 'ap.journal.unreadable', vars: {} });
  assert.deepEqual(journalKey({ head8: 'a3f9c2e1', brokenAt: null, brokenWhy: null }), { key: 'ap.journal', vars: { h: 'a3f9c2e1' } });
  assert.deepEqual(journalKey({ head8: null, brokenAt: null, brokenWhy: null }), { key: 'ap.journal.none', vars: {} });
});

test('refilled: after a refusal as stale, the sheet holds the account as the health has it now, the refusal\'s words kept and its round the next; it confirms only while that account still has a declaration from disk; an account the health no longer holds closes it', () => {
  const opened = { id: 'a', name: null, declared: null, fromDisk: false, confirmed: false, rev: 1, diskCheck: null };
  const now = { ...opened, name: '다른 탭', declared: 'personal', kind: 'personal', confirmed: true, rev: 2 };
  const status = { enabled: true, levels: [0], parts: [{ id: 'b', rev: 7 }, now] };
  assert.deepEqual(refilled({ part: opened, confirming: false }, status, '바뀜'), { part: now, confirming: false, said: '바뀜', round: 1 });
  assert.equal(refilled({ part: opened, confirming: false, round: 3 }, status, '바뀜').round, 4);
  const disk = { id: 'a', name: '개인', declared: 'personal', fromDisk: true, confirmed: false, rev: 1, diskCheck: { kind: 'changed', name: 'same' } };
  assert.equal(refilled({ part: disk, confirming: true }, { ...status, parts: [{ ...disk, rev: 2 }] }, '바뀜').confirming, true, 'still a declaration from disk to confirm');
  assert.equal(refilled({ part: disk, confirming: true }, status, '바뀜').confirming, false, 'confirmed elsewhere meanwhile: nothing from disk is left to confirm');
  assert.equal(refilled({ part: opened, confirming: false }, { ...status, parts: [{ id: 'b', rev: 7 }] }, '바뀜'), null);
  assert.equal(refilled({ part: opened, confirming: false }, { enabled: false, at: 1, parts: [], levels: [] }, '바뀜'), null);
  assert.equal(refilled({ part: opened, confirming: false }, null, '바뀜'), null);
});

test('nameLength: an account\'s name counted as the tower counts it — code points of the name trimmed, so an emoji is one, not two —, and NAME_MAX is the tower\'s 40', () => {
  assert.equal(NAME_MAX, 40);
  assert.equal(nameLength('😀'.repeat(30)), 30, 'thirty emoji are thirty, not the sixty UTF-16 units a maxlength counts');
  assert.equal(nameLength('  개인 계정  '), 5, 'trimmed, as the tower trims it');
  assert.equal(nameLength('😀'.repeat(41)) > NAME_MAX, true);
  assert.equal(nameLength(''), 0);
  assert.equal(nameLength(null), 0);
});

test('offRefusal: only the tower saying the autopilot is off (403 pilot_off) — the page then reads the health again; another refusal, or no answer, is not', () => {
  assert.equal(offRefusal({ status: 403, code: 'pilot_off' }), true);
  assert.equal(offRefusal({ status: 403, code: 'pilot_needs_auth' }), false);
  assert.equal(offRefusal({ status: 409, code: 'stale' }), false);
  assert.equal(offRefusal({ status: 0, code: null }), false);
  assert.equal(offRefusal(null), false);
});

test('the refusal of an account\'s name says what is refused: 40 characters, no control characters and no zero-width ones — the joiner inside some emoji among them —, in Korean and English', () => {
  const ko = pilotKo['err.code.bad_partition_name'];
  const en = pilotEn['err.code.bad_partition_name'];
  for (const words of ['40자', '제어 문자', '폭 없는 문자', '이모지']) assert.ok(ko.includes(words), `${words} in ${JSON.stringify(ko)}`);
  for (const words of ['40 characters', 'control characters', 'zero-width', 'emoji']) assert.ok(en.includes(words), `${words} in ${JSON.stringify(en)}`);
});

test('journalBanners: a broken journal the health tells of is a banner on the page as it loads — the alarm went out as the tower started, before any page was there —, one per account beside the alarm the stream brought, and none the person closed for that break', () => {
  const on = (parts) => ({ enabled: true, at: 1, levels: [0], parts });
  const part = (id, brokenAt, brokenWhy) => ({ id, level: 0, why: 'chain', brokenAt, brokenWhy });
  const door = { what: 'link_reused', kind: 'page', key: 'link_reused:page:1' };
  assert.deepEqual(journalBanners([door], on([part('a', 2, 'hash'), part('b', null, null)]), new Set()),
    [door, { what: 'journal_chain', partition: 'a', line: 2, why: 'hash', key: 'journal_chain:a:health' }], 'the door\'s alarm kept, the broken account\'s banner after it; an account that did not break has none');
  assert.deepEqual(journalBanners([], on([part('a', 0, 'unreadable')]), new Set()), [{ what: 'journal_chain', partition: 'a', line: 0, why: 'unreadable', key: 'journal_chain:a:health' }], 'a journal that could not be read broke at 0');
  assert.deepEqual(journalBanners([], on([{ ...part('a', 0, 'unreadable'), brokenCause: 'folder' }]), new Set()), [{ what: 'journal_chain', partition: 'a', line: 0, why: 'unreadable', cause: 'folder', key: 'journal_chain:a:health' }], 'and why, as the alarm says it');
  const heard = { what: 'journal_chain', partition: 'a', line: 2, why: 'hash', key: 'journal_chain:a:99' };
  assert.deepEqual(journalBanners([heard], on([part('a', 2, 'hash')]), new Set()), [heard], 'the stream\'s alarm for that account: one banner, not two');
  const closed = new Set([journalBreak({ partition: 'a', line: 2, why: 'hash' })]);
  assert.deepEqual(journalBanners([], on([part('a', 2, 'hash')]), closed), [], 'closed: not brought back by the next health read');
  assert.deepEqual(journalBanners([heard], on([part('a', 2, 'hash')]), closed), [], 'nor by the same break said again on the stream');
  assert.deepEqual(journalBanners([], on([part('a', 7, 'prev')]), closed).map((a) => a.line), [7], 'another break of that account is a banner of its own');
  assert.deepEqual(journalBanners([door, heard], { enabled: false, at: 1, parts: [], levels: [] }, new Set()), [door, heard], 'off: nothing from the health (alarmsShown puts the stream\'s away)');
  assert.deepEqual(journalBanners([door], null, new Set()), [door]);
  assert.equal(journalBreak({ partition: 'a', line: 2, why: 'hash' }) === journalBreak({ partition: 'a', line: 0, why: 'unreadable' }), false);
});

test('decisionLine: where a quoted text came from when the person did not type it — an assisting session\'s draft, a memo, the pool, the autopilot — by an explicit map, none for words typed or a line that says no origin', () => {
  const from = (origin) => decisionLine({ actor: { kind: 'human' }, trigger: { sessionId: null }, choice: { action: 'queue', params: { text: { head: '초안', len: 2, sha: '0123456789abcdef' } } },
    situation: { facts: origin === undefined ? {} : { when: 'now', origin }, gauge: { cls: 'reversible' } }, seen: { recommendation: false } }).origin;
  assert.equal(from('assistant'), 'item.origin.assistant');
  assert.equal(from('memo'), 'item.origin.memo');
  assert.equal(from('pool'), 'item.origin.pool');
  assert.equal(from('pilot'), 'item.origin.pilot');
  assert.equal(from('typed'), null, 'typed by the person: no marker');
  assert.equal(from(undefined), null, 'a line that says no origin (an answer\'s note, an account\'s name)');
  assert.equal(from('toString'), null, 'looked up as the map\'s own key');
  setLang('ko');
  assert.equal(t(from('assistant')), '보좌 세션에서');
  setLang('en');
  assert.equal(t(from('assistant')), 'from the assisting session');
  setLang('ko');
});

test('decisionRows: people\'s lines only when asked, one session\'s, one action\'s — the order kept', () => {
  const l = (seq, kind, sessionId, action) => ({ seq, actor: { kind }, trigger: { sessionId }, choice: { action } });
  const lines = [l(3, 'human', 's1', 'deny'), l(2, 'pilot', 's2', 'note'), l(1, 'human', 's2', 'queue')];
  assert.deepEqual(decisionRows(lines).map((x) => x.seq), [3, 2, 1]);
  assert.deepEqual(decisionRows(lines, { who: 'human' }).map((x) => x.seq), [3, 1]);
  assert.deepEqual(decisionRows(lines, { sessionId: 's2' }).map((x) => x.seq), [2, 1]);
  assert.deepEqual(decisionRows(lines, { action: 'deny' }).map((x) => x.seq), [3]);
});

test('decisionLine: what one line says — a denied gate with its rule, its wait and nobody\'s recommendation; a line with no session leaves the session empty and still stands', () => {
  const deny = { actor: { kind: 'human' }, trigger: { kind: 'approval', sessionId: 'abcdef1234', ref: 'a' }, choice: { action: 'deny' }, situation: { facts: { kind: 'gate', rule: 'force-push', waitedMs: 1200, watching: true }, gauge: { level: 0, cls: 'irreversible' } }, seen: { recommendation: false, followed: null } };
  assert.deepEqual(decisionLine(deny, [{ id: 'abcdef1234', label: 'shop-api 결제' }]), { who: 'ap.dec.human', session: 'shop-api 결제', scope: null, folder: null, action: 'ap.act.deny', text: null, origin: null, cls: 'ap.class.irreversible', rule: 'force-push', waited: 2, watching: true, seen: 'ap.dec.seen.none' });
  assert.equal(decisionLine(deny, []).session, 'abcdef12', 'no row: the id\'s first eight');
  const off = { actor: { kind: 'human' }, trigger: { kind: 'gauge', sessionId: null, ref: null }, choice: { action: 'off' }, situation: { facts: {}, gauge: { level: 0, cls: 'scope' } }, seen: { recommendation: false, followed: null } };
  assert.deepEqual([decisionLine(off).session, decisionLine(off).action, decisionLine(off).text, decisionLine(off).rule, decisionLine(off).waited], ['', 'ap.act.off', null, null, null]);
});

test('decisionLine: what the person wrote, as the line keeps it — the masked head of a directive\'s or a pin\'s text, an answer\'s note, an account\'s name; none where the line keeps none', () => {
  const said = (action, params) => decisionLine({ actor: { kind: 'human' }, trigger: { sessionId: null }, choice: { action, params }, situation: { facts: {}, gauge: { cls: 'reversible' } }, seen: { recommendation: false } }).text;
  const head = (h) => ({ head: h, len: h.length, sha: '0123456789abcdef' });
  assert.equal(said('queue', { text: head('healthcheck 먼저') }), 'healthcheck 먼저');
  assert.equal(said('answer', { note: head('원장 기준') }), '원장 기준');
  assert.equal(said('declare', { name: head('개인 계정'), kind: 'personal' }), '개인 계정');
  assert.equal(said('allow', { note: null }), null, 'an approval with no note');
  assert.equal(said('edit', { text: null }), null, 'an edit that changed only when it goes');
  assert.equal(said('set', { level: 0, lower: {}, sessions: {} }), null, 'a gauge line keeps no text');
  assert.equal(said('cancel', undefined), null);
  assert.equal(said('queue', { text: { head: 42 } }), null, 'a head that is no text is none');
  assert.equal(said('queue', { text: 'raw words' }), null, 'only a textParam\'s head: never a text kept whole');
});

/** Lines `from` down to `to` of a journal's current file whose first seq is 1, each with its place as the tower names it. */
const ls = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => ({ seq: from - i, place: `c1:${from - i - 1}` }));

test('newestOnto: the newest page read again keeps the pages read with [더 보기] where it reaches them — by place, no line twice and none missing; past a gap, for another account or a journal that fits a page, the newest page alone', () => {
  const seqs = (r) => r.lines.map((l) => l.seq);
  const shown = { partition: 'a', lines: ls(120, 1), more: false, tally: { human: 120 }, hours: 6 };
  const page = { partition: 'a', lines: ls(122, 23), more: true, tally: { human: 122 } };
  const got = newestOnto(shown, page);
  assert.deepEqual(seqs(got), ls(122, 1).map((l) => l.seq));
  assert.deepEqual([got.more, got.tally.human], [false, 122], 'the older pages\' end, and the new tally');
  assert.deepEqual(seqs(newestOnto({ ...shown, lines: ls(120, 21), more: true }, page)), ls(122, 21).map((l) => l.seq));
  assert.equal(newestOnto({ ...shown, lines: ls(120, 21), more: true }, page).more, true, 'more still below what was read');
  assert.deepEqual(seqs(newestOnto(shown, { ...page, lines: ls(121, 22) })), ls(121, 1).map((l) => l.seq), 'right above what was read: no gap');
  const far = { ...page, lines: ls(300, 201) };
  assert.equal(newestOnto(shown, far), far, 'past a gap (more new lines than a page): the newest page alone');
  assert.deepEqual(seqs(newestOnto(shown, { ...page, partition: 'b' })), ls(122, 23).map((l) => l.seq), 'another account');
  const whole = { partition: 'a', lines: ls(5, 1), more: false, tally: {} };
  assert.equal(newestOnto(shown, whole), whole, 'a journal that fits one page is that page');
});

test('newestOnto: the newest page reaches what was shown when its oldest line is the one right above the newest shown — one line further up is a gap, and the newest page alone', () => {
  const seqs = (r) => r.lines.map((l) => l.seq);
  const shown = { partition: 'a', lines: ls(120, 1), more: false, tally: { human: 120 }, hours: 6 };
  const above = { partition: 'a', lines: ls(220, 121), more: true, tally: { human: 220 } };
  assert.deepEqual(seqs(newestOnto(shown, above)), ls(220, 1).map((l) => l.seq), 'line 121 is right above line 120: one list, none missing');
  const gap = { partition: 'a', lines: ls(221, 122), more: true, tally: { human: 221 } };
  assert.equal(newestOnto(shown, gap), gap, 'line 121 is neither read again nor shown: the newest page alone, no list with a hole in it');
  const rolled = { partition: 'a', lines: [{ seq: 122, place: 'c122:0' }, { seq: 121, place: '1:120' }], more: true, tally: {} };
  assert.equal(newestOnto(shown, rolled), rolled, 'in another file (the current one moved aside since): no line right above can be told, the newest page alone');
});

test('newestOnto and olderOnto: lines out of seq order are kept by their place — each once — and a page read after the chain\'s break moved (brokenPlace) is not put together with pages read before it: their marks may no longer hold', () => {
  const seqs = (r) => r.lines.map((l) => l.seq);
  // A journal of five lines, a line of seq 2 put in after them, and the tower's line 3 after that: places c1:0 to c1:6.
  const lines = [3, 2, 5, 4, 3, 2, 1].map((seq, i) => ({ seq, place: `c1:${6 - i}` }));
  const shown = { partition: 'a', lines, more: false, next: null, brokenPlace: 'c1:5' };
  const page = { partition: 'a', lines: [{ seq: 4, place: 'c1:7' }, ...lines.slice(0, 2)], more: true, next: 'c1:5', brokenPlace: 'c1:5' };
  assert.deepEqual(seqs(newestOnto(shown, page)), [4, 3, 2, 5, 4, 3, 2, 1], 'the line above, then every line once, by place — none dropped for a seq below the newest page\'s oldest');
  assert.equal(newestOnto(shown, { ...page, brokenPlace: 'c1:2' }).lines.length, 3, 'the break moved: the newest page alone');
  assert.equal(newestOnto({ ...shown, brokenPlace: null }, page).lines.length, 3, 'a break found since: the newest page alone');
  const top = { partition: 'a', lines: lines.slice(0, 3), more: true, next: 'c1:4', brokenPlace: 'c1:5' };
  const older = { partition: 'a', lines: lines.slice(3), more: false, next: null, brokenPlace: 'c1:5' };
  assert.deepEqual(seqs(olderOnto(top, older, 'c1:4')), [3, 2, 5, 4, 3, 2, 1]);
  assert.equal(olderOnto(top, { ...older, brokenPlace: 'c1:2' }, 'c1:4'), top, 'read under another break: not taken');
});

test('decisionBand: the band names the hours it was read for — one hour in the singular, in English too —, then N and the counts by action, most first', () => {
  setLang('en');
  assert.equal(decisionBand({ human: 3, byAction: { allow: 1, deny: 2 } }, 1), 'Last 1 hour · N 3 · denied 2 · allowed 1');
  assert.equal(decisionBand({ human: 0, byAction: {} }, 6), 'Last 6 hours · N 0');
  setLang('ko');
  assert.equal(decisionBand({ human: 3, byAction: { allow: 1, deny: 2 } }, 1), '최근 1시간 · N 3 · 거부 2 · 허용 1');
  assert.equal(decisionBand({ human: 'x', byAction: { deny: 'y', robot: 4 } }, 24), '최근 24시간 · N 0 · robot 4', 'a count that is no number is left out; an action with no word is said as the line has it');
  assert.equal(decisionBand(null, 6), null, 'no tally yet: no band');
});

test('emptyNote: what the list says when it lists nothing — that nothing is recorded only where nothing was read; lines read but hidden by the choices are said as such', () => {
  assert.equal(emptyNote([], []), 'ap.dec.empty');
  assert.equal(emptyNote([{ seq: 2 }, { seq: 1 }], []), 'ap.dec.filtered');
  assert.equal(emptyNote([{ seq: 2 }], [{ seq: 2 }]), null, 'a list that lists something says nothing of the kind');
});

test('unreadJournal: nothing read of a journal whose chain broke — not read, gone, or its first line not one — is a journal that could not be read: the list says so and never that no decision is there; an empty journal keeps its words, and lines read from a broken one are listed or filtered as before', () => {
  for (const brokenPlace of ['*', 'c1:0']) {
    assert.equal(unreadJournal({ lines: [], brokenPlace }), true, brokenPlace);
    assert.equal(unreadJournal({ lines: [{ seq: 1 }], brokenPlace }), false, `${brokenPlace}, with a line read`);
  }
  assert.deepEqual([unreadJournal({ lines: [], brokenPlace: null }), unreadJournal({ lines: [] }), unreadJournal(null)], [false, false, false]);
  assert.equal(emptyNote([], [], true), 'ap.journal.unreadable');
  assert.equal(emptyNote([], [], false), 'ap.dec.empty');
  assert.deepEqual([pilotKo['ap.journal.unreadable'], pilotEn['ap.journal.unreadable']], ['일지를 읽지 못함', 'The journal could not be read']);
});

test('olderOnto: a page read further back goes onto what was shown only while the line it was read from is still the oldest shown', () => {
  const shown = { partition: 'a', lines: ls(120, 21), more: true, tally: { human: 120 }, hours: 6 };
  const older = { partition: 'a', lines: ls(20, 1), more: false, tally: { human: 999 } };
  const got = olderOnto(shown, older, 'c1:20');
  assert.deepEqual(got.lines.map((l) => l.seq), ls(120, 1).map((l) => l.seq));
  assert.deepEqual([got.more, got.tally.human, got.hours], [false, 120, 6], 'the band stays the newest page\'s');
  assert.equal(olderOnto({ ...shown, lines: ls(130, 31) }, older, 'c1:20').lines.length, 100, 'read again from the newest meanwhile: dropped');
  assert.equal(olderOnto(shown, { ...older, partition: 'b' }, 'c1:20'), shown, 'another account\'s: dropped');
  assert.equal(olderOnto(null, older, 'c1:20'), null);
});

test('dirLine: 방향 · 전체 v4 · 끝남 3 · 진행 2 · 기다림 1 — the account named only when there are two; with no whole direction, 비어 있음; an undeclared account by its kind', () => {
  setLang('ko');
  const plan = { at: 0, done: [{}, {}, {}], working: [{}, {}], waiting: [{}], resting: 0 };
  const part = { id: 'p1', name: '개인', kind: 'personal', all: { rev: 4 }, projects: [] };
  const text = (pieces) => pieces.map((p) => p[1]).join('');
  assert.equal(text(dirLine(part, plan)), '방향 · 전체 v4 · 끝남 3 · 진행 2 · 기다림 1');
  assert.equal(text(dirLine(part, plan, { many: true })), '방향 · 개인 · 전체 v4 · 끝남 3 · 진행 2 · 기다림 1');
  assert.equal(text(dirLine({ ...part, all: null }, null)), '방향 · 비어 있음 · 끝남 0 · 진행 0 · 기다림 0');
  assert.equal(text(dirLine({ ...part, name: null, kind: 'work' }, null, { many: true })), '방향 · 회사 · 전체 v4 · 끝남 0 · 진행 0 · 기다림 0');
});

test('dirLine: a direction read from disk and not confirmed is said shown only on the folded line, as the deck\'s inherited line says it — the whole one by its revision, the projects\' by how many; one that leads, or is confirmed, as before — in Korean and English', () => {
  const plan = { at: 0, done: [], working: [], waiting: [{}], resting: 0 };
  const text = (pieces) => pieces.map((p) => p[1]).join('');
  const shown = { rev: 1, text: 'x', fromDisk: true, confirmed: false };
  const led = { rev: 1, text: 'x', fromDisk: false, confirmed: true };
  const project = (key, direction) => ({ key, name: key, sessions: [], direction });
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const part = { id: 'p1', name: null, kind: 'work', all: shown, projects: [] };
    assert.equal(text(dirLine(part, plan)), lang === 'ko' ? '방향 · 전체 v1 · 보이기만 · 끝남 0 · 진행 0 · 기다림 1' : 'Direction · whole v1 · shown only · Done 0 · In progress 0 · Waiting 1');
    assert.equal(text(dirLine({ ...part, all: led }, plan)), lang === 'ko' ? '방향 · 전체 v1 · 끝남 0 · 진행 0 · 기다림 1' : 'Direction · whole v1 · Done 0 · In progress 0 · Waiting 1');
    const projects = [project('a', shown), project('b', shown), project('c', led), project('d', null)];
    assert.equal(text(dirLine({ ...part, all: led, projects }, plan)), lang === 'ko' ? '방향 · 전체 v1 · 프로젝트 2 보이기만 · 끝남 0 · 진행 0 · 기다림 1' : 'Direction · whole v1 · 2 project(s) shown only · Done 0 · In progress 0 · Waiting 1');
    assert.equal(text(dirLine({ ...part, all: null, projects: [project('a', shown)] }, plan)), lang === 'ko' ? '방향 · 비어 있음 · 프로젝트 1 보이기만 · 끝남 0 · 진행 0 · 기다림 1' : 'Direction · empty · 1 project(s) shown only · Done 0 · In progress 0 · Waiting 1');
  }
  setLang('ko');
});

test('decisionLine: a direction\'s line says its scope — 전체, or the project by the name the direction card gives it (the directions read), else the name the board gives its folder, else its folder —, from the line\'s own ref, and a project\'s folder for its title, so two of one name are told apart; other lines none', () => {
  const line = (ref, params, action = 'set_direction') => ({ actor: { kind: 'human' }, trigger: { kind: 'direction', ref, sessionId: undefined }, choice: { action, params },
    situation: { facts: {}, gauge: { cls: 'scope' } }, seen: { recommendation: false } });
  const head = (h) => ({ head: h, len: h.length, sha: '0123456789abcdef' });
  const rows = [{ id: 's1', label: 'a', cwd: '/work/short', project: 'short' }, { id: 's2', label: 'b', cwd: '/work/other', project: 'other' }];
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    const all = decisionLine(line('all', { scope: 'all', key: null, rev: 1, text: head('테스트를 먼저') }), rows);
    assert.equal(all.scope, t('ap.dir.scope.all'));
    const mine = decisionLine(line('project:/work/short', { scope: 'project', key: '/work/short', rev: 1, text: head('테스트를 먼저') }), rows);
    assert.equal(mine.scope, t('ap.dir.scope.project', { name: 'short' }));
    assert.notEqual(mine.scope, all.scope, 'the same words in two scopes are told apart');
    const confirmed = decisionLine(line('project:/work/other', { scope: 'project', key: '/work/other', rev: 2, text: head('x') }, 'confirm_direction'), rows);
    assert.equal(confirmed.scope, t('ap.dir.scope.project', { name: 'other' }));
    // A folder no session of the board started in: by the folder, as the card names a project with no name.
    const gone = decisionLine(line('project:/work/gone', { scope: 'project', key: '/work/gone', rev: 1, text: head('x') }), rows);
    assert.equal(gone.scope, t('ap.dir.scope.project', { name: '/work/gone' }));
    // Named as the direction card names it, from the directions read: a project with no session left on the board by
    // the name its direction kept on disk; one with no name by its folder.
    const cards = [{ key: '/work/gone', name: 'gone', sessions: [] }, { key: '/work/short', name: 'short', sessions: ['s1'] }, { key: '/work/bare', name: null, sessions: [] }];
    const kept = decisionLine(line('project:/work/gone', { scope: 'project', key: '/work/gone', rev: 1, text: head('x') }), rows, cards);
    assert.equal(kept.scope, t('ap.dir.scope.project', { name: 'gone' }));
    assert.equal(decisionLine(line('project:/work/short', { scope: 'project', key: '/work/short', rev: 1, text: head('x') }), rows, cards).scope, mine.scope);
    assert.equal(decisionLine(line('project:/work/bare', { scope: 'project', key: '/work/bare', rev: 1, text: head('x') }), rows, cards).scope, t('ap.dir.scope.project', { name: '/work/bare' }));
    const deny = decisionLine({ actor: { kind: 'human' }, trigger: { kind: 'approval', sessionId: 's1', ref: 'a' }, choice: { action: 'deny' }, situation: { facts: {}, gauge: { cls: 'irreversible' } }, seen: { recommendation: false } }, rows);
    assert.equal(deny.scope, null);
    // Two projects of one name — one on the board, one kept only on disk — read the same, as their cards do; the scope's
    // title names each by its folder, so they are told apart. 전체 and other lines name none.
    const twins = [{ key: '/work/payments', name: 'payments', sessions: ['s1'] }, { key: '/old/payments', name: 'payments', sessions: [] }];
    const [here, there] = ['/work/payments', '/old/payments'].map((key) => decisionLine(line(`project:${key}`, { scope: 'project', key, rev: 1, text: head('x') }), rows, twins));
    assert.deepEqual([here.scope, there.scope], [t('ap.dir.scope.project', { name: 'payments' }), t('ap.dir.scope.project', { name: 'payments' })]);
    assert.deepEqual([here.folder, there.folder], ['/work/payments', '/old/payments']);
    assert.deepEqual([all.folder, deny.folder], [null, null]);
  }
  setLang('ko');
});

test('mergeOverview and the plan: every answer that carries the plan puts it in place of the page\'s, an answer about some sessions too — never merged with the one before; an answer with none leaves the page none', () => {
  const row = (id, partition) => ({ id, partition, status: { state: 'working' }, score: 0, lastTs: 1 });
  const planOf = (ids) => ({ p1: { at: 1, done: [], working: ids.map((id) => ({ id, label: id })), waiting: [], resting: 0 } });
  const was = { generatedAt: 1, approvals: [], sessions: [row('a', 'p1'), row('b', 'p1')], plan: { ...planOf(['a', 'b']), p2: { at: 1, done: [], working: [], waiting: [], resting: 3 } } };
  const part = { generatedAt: 2, approvals: [], sessions: [row('b', 'p1')], only: ['a', 'b'], plan: planOf(['b']) };
  const board = mergeOverview(was, part);
  assert.deepEqual(board.plan, planOf(['b']), 'the answer\'s plan, whole: no account of the plan before is kept');
  assert.equal(board.plan, part.plan);
  const { plan: _gone, ...off } = part;
  assert.equal(mergeOverview(was, off).plan ?? null, null, 'an answer about some sessions with no plan (the policy off): none on the page');
  const whole = { generatedAt: 3, approvals: [], sessions: [row('a', 'p1')] };
  assert.equal(mergeOverview(was, whole).plan ?? null, null, 'a whole answer with no plan: none on the page');
  assert.deepEqual(mergeOverview(null, part).plan, planOf(['b']), 'nothing to merge into: the answer\'s plan');
});

test('confirmBody: the length the page says it showed is that of the text it was given — several lines, a list and bold count as written, not as drawn', () => {
  const text = '이번 주 결제 리팩터링을 끝낸다.\n- /charge 응답은 바꾸지 않는다.\n- **릴리스 노트는 금요일까지.**';
  const dir = { text, rev: 3, confirmed: false, fromDisk: true };
  const part = { id: 'p1', all: dir, projects: [{ key: 'k', name: 'shop-api', sessions: [], direction: { ...dir, text: '공개 타입은 바꾸지 않는다.', rev: 2 } }] };
  assert.deepEqual(confirmBody(part, 'all'), { partition: 'p1', scope: 'all', project: null, rev: 3, shownLength: text.length });
  assert.deepEqual(confirmBody(part, 'project', 'k'), { partition: 'p1', scope: 'project', project: 'k', rev: 2, shownLength: '공개 타입은 바꾸지 않는다.'.length });
  assert.deepEqual([confirmBody({ ...part, all: null }, 'all'), confirmBody(part, 'project', 'nope')], [null, null]);
});

test('restartWords: the head, then for each account its directions shown only and whether they match the last confirmed record; none left to confirm, no banner', () => {
  setLang('ko');
  const disk = { text: 'x', rev: 4, confirmed: false, fromDisk: true };
  const p = { id: 'p1', name: '개인', kind: 'personal', all: disk, projects: [{ key: 'k', name: 'shop-api', sessions: [], direction: { ...disk, rev: 2 } }, { key: 'k2', name: 'web', sessions: [], direction: { ...disk, rev: 1 } }],
    restart: { all: { rev: 4 }, projects: 2, matches: true, chain: false, changed: [] } };
  const tail = '방향 전체 v4 · 프로젝트 2 — 보이기만 합니다. 펼쳐 확인하면 다시 이끕니다 · ';
  assert.deepEqual(restartWords([p]), ['관제탑이 다시 시작됐습니다. 오토파일럿은 꺼져 있습니다.', `${tail}마지막 확인 기록과 맞음`]);
  const changed = { ...p.restart, matches: false, changed: [{ scope: 'all', key: null, name: null, lines: 3 }, { scope: 'project', key: 'k', name: 'shop-api', lines: null }] };
  assert.equal(restartWords([{ ...p, restart: changed }])[1], `${tail}마지막 확인 뒤 바뀜: 전체 방향 3줄 · 마지막 확인 기록에 없음: 프로젝트 shop-api 방향`);
  // A broken chain, as restartFacts says it: no line is a record, so every direction on disk is changed with no count.
  const unrecorded = [{ scope: 'all', key: null, name: null, lines: null }, { scope: 'project', key: 'k', name: 'shop-api', lines: null }, { scope: 'project', key: 'k2', name: 'web', lines: null }];
  assert.equal(restartWords([{ ...p, restart: { ...p.restart, matches: false, chain: true, changed: unrecorded } }])[1], `${tail}일지 사슬이 끊겨 마지막 확인 기록과 견주지 못함`);
  const done = { ...p, all: { ...disk, confirmed: true, fromDisk: false }, projects: p.projects.map((x) => ({ ...x, direction: { ...x.direction, confirmed: true, fromDisk: false } })) };
  assert.deepEqual([restartWords([done]), restartWords([{ ...p, restart: null }]), restartWords([])], [[], [], []]);
  const two = restartWords([p, { ...p, id: 'p2', name: null, kind: 'work' }]);
  assert.deepEqual(two.slice(1).map((l) => l.split(' · ')[0]), ['개인', '회사']);
});

test('restartWords: a direction recorded in the journal and not read from disk is named, with where the start of its text is — a project as its card names it, else by its folder —; what is left is then not said to match, and an account with nothing on disk but something gone has its line too', () => {
  const disk = { text: 'x', rev: 1, confirmed: false, fromDisk: true };
  const goneAll = { scope: 'all', key: null, name: null, rev: 4 };
  const goneOne = { scope: 'project', key: '/work/shop-api', name: 'shop-api', rev: 2 };
  const kept = { id: 'p1', name: null, kind: 'work', all: null, projects: [{ key: '/work/web', name: 'web', sessions: [], direction: disk }],
    restart: { all: null, projects: 1, matches: false, chain: false, changed: [], gone: [goneAll] } };
  const nothing = { ...kept, id: 'p2', name: 'Two', projects: [{ key: '/work/shop-api', name: 'Shop', sessions: ['s1'], direction: null }], restart: { ...kept.restart, projects: 0, gone: [goneAll, goneOne] } };
  setLang('ko');
  const said = (what) => `일지에는 있고 디스크에서 읽은 방향에는 없음: ${what} — 글의 앞부분(가린 뒤 120자까지)은 타임라인의 [결정]에 있습니다`;
  assert.deepEqual(restartWords([kept]), ['관제탑이 다시 시작됐습니다. 오토파일럿은 꺼져 있습니다.', `방향 프로젝트 1 — 보이기만 합니다. 펼쳐 확인하면 다시 이끕니다 · ${said('전체 방향')}`]);
  assert.deepEqual(restartWords([nothing]).slice(1), [`${said('전체 방향')} · ${said('프로젝트 Shop 방향')}`]);
  assert.deepEqual(restartWords([{ ...nothing, projects: [] }]).slice(1), [`${said('전체 방향')} · ${said('프로젝트 shop-api 방향')}`], 'on no card: by its folder');
  assert.deepEqual(restartWords([kept, nothing]).slice(1).map((l) => l.split(' · ')[0]), ['회사', 'Two']);
  setLang('en');
  const told = (what) => `in the journal, not among the directions read from disk: ${what} — the start of its text (120 characters at most, masked) is in the timeline's [Decisions]`;
  assert.deepEqual(restartWords([kept]).slice(1), [`Direction 1 project(s) — shown only. Open it and confirm to let it lead again · ${told('the whole direction')}`]);
  assert.deepEqual(restartWords([nothing]).slice(1), [`${told('the whole direction')} · ${told('the direction of project Shop')}`]);
  setLang('ko');
});

test('restartWords: only what is still so — a direction confirmed or rewritten since is no longer said shown only or changed, one gone and written again is no longer missed; an account with nothing left to say leaves the banner', () => {
  setLang('ko');
  const disk = (rev) => ({ text: 'x', rev, confirmed: false, fromDisk: true });
  const led = (rev) => ({ text: 'y', rev, confirmed: true, fromDisk: false });
  const project = (name, direction) => ({ key: `/work/${name}`, name, sessions: [], direction });
  const line = (all, projects, restart) => restartWords([{ id: 'p1', name: null, kind: 'work', all, projects, restart }])[1];
  const shown = (what) => `방향 ${what} — 보이기만 합니다. 펼쳐 확인하면 다시 이끕니다`;
  // Three from disk, the whole one changed while no tower ran.
  const facts = { all: { rev: 1 }, projects: 2, matches: false, chain: false, changed: [{ scope: 'all', key: null, name: null, lines: 1 }], gone: [] };
  const two = [project('a', disk(1)), project('b', disk(1))];
  assert.equal(line(disk(1), two, facts), `${shown('전체 v1 · 프로젝트 2')} · 마지막 확인 뒤 바뀜: 전체 방향 1줄`);
  assert.equal(line(led(1), two, facts), `${shown('프로젝트 2')} · 마지막 확인 기록과 맞음`, 'the whole one confirmed');
  assert.equal(line(led(2), [project('a', led(2)), two[1]], facts), `${shown('프로젝트 1')} · 마지막 확인 기록과 맞음`, 'the whole one and a project written again');
  assert.equal(line(disk(1), [project('a', led(1)), project('b', led(2))], facts), `${shown('전체 v1')} · 마지막 확인 뒤 바뀜: 전체 방향 1줄`, 'the projects lead, the changed one is left');
  assert.equal(line(led(1), [project('a', led(1)), project('b', led(1))], facts), undefined, 'all lead');
  // A chain that broke compared nothing: what is left is said so.
  const unrecorded = [{ scope: 'all', key: null, name: null, lines: null }, { scope: 'project', key: '/work/a', name: 'a', lines: null }];
  assert.equal(line(led(1), [project('a', disk(1))], { all: { rev: 1 }, projects: 1, matches: false, chain: true, changed: unrecorded, gone: [] }), `${shown('프로젝트 1')} · 일지 사슬이 끊겨 마지막 확인 기록과 견주지 못함`);
  // The whole one gone from disk, a project left.
  const gone = { all: null, projects: 1, matches: false, chain: false, changed: [], gone: [{ scope: 'all', key: null, name: null, rev: 1 }] };
  assert.ok(line(null, [two[0]], gone).includes('디스크에서 읽은 방향에는 없음: 전체 방향'));
  assert.equal(line(led(1), [two[0]], gone), `${shown('프로젝트 1')} · 마지막 확인 기록과 맞음`, 'the gone one written again');
  assert.match(line(null, [project('a', led(1))], gone), /^일지에는 있고 디스크에서 읽은 방향에는 없음: 전체 방향/, 'the project leads, the gone one is still missed');
  assert.equal(line(led(1), [project('a', led(1))], gone), undefined, 'nothing left to say');
});

test('inheritOf: the direction of the project the session started in, or none', () => {
  const dirs = { partitions: [{ id: 'p1', projects: [{ key: 'k', name: 'shop-api', sessions: ['s1'], direction: { text: '공개 타입은 바꾸지 않는다.', rev: 2, confirmed: true, fromDisk: false } },
    { key: 'k2', name: 'web', sessions: ['s2'], direction: null }] }] };
  assert.deepEqual(inheritOf(dirs, 's1'), { name: 'shop-api', text: '공개 타입은 바꾸지 않는다.', rev: 2, confirmed: true });
  assert.deepEqual([inheritOf(dirs, 's2'), inheritOf(dirs, 's9'), inheritOf(null, 's1')], [null, null, null]);
});

test('restartWords: with one of two accounts confirmed, the banner speaks of the other alone — its line still there, no longer led by the account\'s name', () => {
  setLang('ko');
  const disk = { text: 'x', rev: 4, confirmed: false, fromDisk: true };
  const restart = { all: { rev: 4 }, projects: 0, matches: true, chain: false, changed: [] };
  const p1 = { id: 'p1', name: '개인', kind: 'personal', root: '/home/u/.claude', all: disk, projects: [], restart };
  const p2 = { id: 'p2', name: null, kind: 'work', root: '/home/u/.claude-work', all: disk, projects: [], restart };
  const line = '방향 전체 v4 — 보이기만 합니다. 펼쳐 확인하면 다시 이끕니다 · 마지막 확인 기록과 맞음';
  assert.deepEqual(restartWords([p1, p2]).slice(1), [`개인 · ${line}`, `회사 · ${line}`]);
  const confirmed = { ...p1, all: { ...disk, confirmed: true, fromDisk: false } };
  assert.deepEqual(restartWords([confirmed, p2]), ['관제탑이 다시 시작됐습니다. 오토파일럿은 꺼져 있습니다.', line]);
});

test('partLabel: two listed accounts that would read the same — two nobody declared, both 회사 — are told apart by their folder\'s last segment, in the banner and the card heads; one alone, or a named one, reads as before', () => {
  setLang('ko');
  const a = { id: 'a', name: null, kind: 'work', root: '/home/u/.claude' };
  const b = { id: 'b', name: null, kind: 'work', root: 'C:\\Users\\u\\.claude-work\\' };
  const c = { id: 'c', name: '개인', kind: 'personal', root: '/home/u/.claude-me' };
  assert.deepEqual([a, b, c].map((p) => partLabel(p, [a, b, c])), ['회사 (.claude)', '회사 (.claude-work)', '개인']);
  assert.deepEqual([partLabel(a, [a, c]), partLabel(a), partLabel(a, [a])], ['회사', '회사', '회사']);
  const named = { ...c, id: 'd', root: '/srv/claude' };
  assert.deepEqual([partLabel(c, [c, named]), partLabel(named, [c, named])], ['개인 (.claude-me)', '개인 (claude)']);
  // The banner and the folded line name them so (the direction read from disk, shown only, said so on that line too).
  const disk = { text: 'x', rev: 1, confirmed: false, fromDisk: true };
  const restart = { all: { rev: 1 }, projects: 0, matches: true, chain: false, changed: [] };
  const parts = [{ ...a, all: disk, projects: [], restart }, { ...b, all: disk, projects: [], restart }];
  assert.deepEqual(restartWords(parts).slice(1).map((l) => l.split(' · ')[0]), ['회사 (.claude)', '회사 (.claude-work)']);
  const text = (pieces) => pieces.map((p) => p[1]).join('');
  assert.equal(text(dirLine(parts[1], null, { many: true, label: partLabel(parts[1], parts) })), '방향 · 회사 (.claude-work) · 전체 v1 · 보이기만 · 끝남 0 · 진행 0 · 기다림 0');
});

test('spansWith: the parts of a text that have been on screen, put together — where they meet, overlap or are less than the gap apart, one part; apart, each kept, in order', () => {
  assert.deepEqual(spansWith([], [0, 0.3]), [[0, 0.3]]);
  assert.deepEqual(spansWith([[0, 0.3]], [0.6, 1]), [[0, 0.3], [0.6, 1]], 'the middle never on screen');
  assert.deepEqual(spansWith([[0, 0.3], [0.6, 1]], [0.2, 0.7]), [[0, 1]]);
  assert.deepEqual(spansWith([[0, 0.3]], [0.3, 0.5]), [[0, 0.5]], 'meeting');
  assert.deepEqual(spansWith([[0, 0.3]], [0.305, 0.5], 0.01), [[0, 0.5]], 'less than the gap apart');
  assert.deepEqual(spansWith([[0, 0.3]], [0.32, 0.5], 0.01), [[0, 0.3], [0.32, 0.5]], 'more than the gap apart');
  assert.deepEqual(spansWith([[0.5, 0.6]], [0.1, 0.2]), [[0.1, 0.2], [0.5, 0.6]], 'in order');
  assert.deepEqual(spansWith([[0.1, 0.2], [0.4, 0.5], [0.7, 0.8]], [0.15, 0.75]), [[0.1, 0.8]]);
  assert.deepEqual(spansWith([[0.1, 0.9]], [0.3, 0.4]), [[0.1, 0.9]], 'inside what was seen');
});

test('seenWith: what has been on screen of a text is kept while the text is laid out at the same size, to a pixel; laid out at another width or height, a share of its height is not the same lines, and it starts from nothing', () => {
  const none = { spans: [], width: null, height: null };
  const top = seenWith(none, [0, 300, 1000], 600);
  assert.deepEqual(top, { spans: [[0, 0.3]], width: 600, height: 1000, whole: false });
  const ends = seenWith(top, [700, 1000, 1000], 600);
  assert.deepEqual(ends, { spans: [[0, 0.3], [0.7, 1]], width: 600, height: 1000, whole: false }, 'the middle never on screen');
  assert.deepEqual(seenWith(ends, [250, 750, 1000], 600), { spans: [[0, 1]], width: 600, height: 1000, whole: true }, 'the same size: put together, whole');
  assert.deepEqual(seenWith(ends, [250.5, 750, 1000.8], 600.6), { spans: [[0, 1]], width: 600, height: 1000, whole: true }, 'within a pixel: the same size');
  assert.deepEqual(seenWith(ends, [300, 1200, 1600], 380), { spans: [[0.1875, 0.75]], width: 380, height: 1600, whole: false }, 'narrower, its lines wrap elsewhere: from nothing');
  assert.deepEqual(seenWith(ends, [250, 750, 1000], 900), { spans: [[0.25, 0.75]], width: 900, height: 1000, whole: false }, 'another width, the same height: from nothing');
  assert.deepEqual(seenWith(ends, [250, 750, 1100], 600), { spans: [[250 / 1100, 750 / 1100]], width: 600, height: 1100, whole: false }, 'another height: from nothing');
  assert.equal(seenWith(none, [0.5, 999.5, 1000], 600).whole, true, 'a text on screen whole, to the pixel');
});

test('viewOf: what of the page is shown — the window\'s view, and where a visual viewport is (pinch zoom), only the part of it that viewport shows', () => {
  const layout = { width: 1366, height: 3400 };
  assert.deepEqual(viewOf(layout, null), { top: 0, bottom: 3400, left: 0, right: 1366 }, 'no visual viewport: the window');
  assert.deepEqual(viewOf(layout, { offsetTop: 0, offsetLeft: 0, width: 1366, height: 3400 }), { top: 0, bottom: 3400, left: 0, right: 1366 }, 'not zoomed: the same');
  assert.deepEqual(viewOf(layout, { offsetTop: 286, offsetLeft: 500, width: 341.5, height: 850 }), { top: 286, bottom: 1136, left: 500, right: 841.5 }, 'zoomed in four times');
  assert.deepEqual(viewOf({ width: 390, height: 700 }, { offsetTop: 0, offsetLeft: 0, width: 390, height: 780 }), { top: 0, bottom: 700, left: 0, right: 390 }, 'never past the window');
});

test('inView: what of a text is in view, from its top — [from, to, height] in px —: cut by the view, by each scroll container around it and below the gate\'s band over its top; none where none of it is, or where its width does not fit the view (zoomed in on a part of its lines)', () => {
  const view = { top: 0, bottom: 800, left: 0, right: 1366 };
  const text = (top, bottom, left = 300, right = 900) => ({ top, bottom, left, right });
  assert.deepEqual(inView(text(100, 300), view), [0, 200, 200], 'whole');
  assert.deepEqual(inView(text(-500, 1500), view), [500, 1300, 2000], 'its middle');
  assert.deepEqual(inView(text(600, 2600), view), [0, 200, 2000], 'its top');
  assert.equal(inView(text(900, 1200), view), null, 'below the view');
  assert.equal(inView(text(-300, -10), view), null, 'above the view');
  assert.equal(inView(text(100, 100), view), null, 'no height');
  // Zoomed in four times on a 1366 × 3400 window: the visual viewport shows 286–1136 of a text at 396–2916.
  assert.deepEqual(inView(text(396, 2916, 400, 700), { top: 286, bottom: 1136, left: 300, right: 741.5 }), [0, 740, 2520], 'what the visual viewport shows');
  assert.equal(inView(text(396, 2916, 300, 900), { top: 286, bottom: 1136, left: 300, right: 641.5 }), null, 'its lines wider than the visual viewport');
  assert.deepEqual(inView(text(100, 300, 0.5, 1366.5), view), [0, 200, 200], 'a pixel\'s rounding at either side');
  // A scroll container around it, and the gate's band over the top of the window.
  assert.deepEqual(inView(text(100, 900), view, [{ top: 200, bottom: 500 }]), [100, 400, 800], 'cut by a scroll container');
  assert.deepEqual(inView(text(100, 900), view, [{ top: 0, bottom: 2000 }, { top: 150, bottom: 700 }]), [50, 600, 800], 'by each');
  assert.equal(inView(text(100, 300), view, [{ top: 400, bottom: 700 }]), null, 'scrolled away in its container');
  assert.deepEqual(inView(text(-100, 700), view, [], { top: 0, bottom: 120 }), [220, 800, 800], 'below the band');
  assert.deepEqual(inView(text(200, 700), view, [], { top: 0, bottom: 120 }), [0, 500, 500], 'the band above it cuts nothing');
});

test('the words of the autopilot\'s refusals are sentences, each ending with a period, in Korean and English — confirm_first among them', () => {
  for (const [lang, words] of [['ko', pilotKo], ['en', pilotEn]]) {
    const codes = Object.entries(words).filter(([key]) => key.startsWith('err.code.'));
    assert.ok(codes.some(([key]) => key === 'err.code.confirm_first'), lang);
    assert.deepEqual(codes.filter(([, said]) => !said.endsWith('.')).map(([key]) => key), [], lang);
  }
});
