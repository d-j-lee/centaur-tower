// The briefing's queue as it is drawn (web/js/briefing.js): a folded row opens in place to the rows as they always were.
// The headline and the rows say a report only of a turn that left one.
// Nothing renders in a browser: `h` records the element a template makes (htm is the vendored one, as faces.test.js does)
// and the components under the queue are called, each keeping its own state between two drawings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

process.env.TZ = 'UTC';
const noop = () => {};
const umd = (file) => { const module = { exports: {} }; new Function('module', 'exports', fs.readFileSync(fileURLToPath(new URL(`../../web/vendor/${file}`, import.meta.url)), 'utf8'))(module, module.exports); return module.exports; };
const states = new Map();
let at = '';
const useState = (init) => {
  const key = at;
  if (!states.has(key)) states.set(key, typeof init === 'function' ? init() : init);
  return [states.get(key), (v) => states.set(key, typeof v === 'function' ? v(states.get(key)) : v)];
};
globalThis.window = {
  preact: { h: (type, props, ...children) => ({ type, props: props ?? {}, children }), render: noop }, htm: umd('htm.umd.js'),
  preactHooks: { useState, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop }, addEventListener: noop, innerWidth: 1440,
};
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop, getElementById: () => null, documentElement: { dataset: {} } };
const { Briefing } = await import('../../web/js/briefing.js');
const { setLang } = await import('../../web/js/i18n.js');

const NOW = Date.parse('2026-12-23T11:00:00Z');
const LIFTS = Date.parse('2026-12-23T14:00:00Z');
const stopped = (id, minutes, over = {}) => ({
  id, label: id, title: `${id} 일`, status: { state: 'your_turn' }, unread: true, account: 'bbbbbbbb', rateLimit: { type: 'five_hour', resetsAt: LIFTS },
  attention: [{ code: 'rate_limited', level: 2, since: NOW - minutes * 60_000, until: LIFTS, text: '한도' }], ...over,
});
const accounts = ['.claude-work', '.claude'].map((folder, i) => ({ id: ['bbbbbbbb', 'aaaaaaaa'][i], folder, name: null, kind: null, stopped: null, intake: null }));

/** The components of a drawing, called where they stand. */
const call = (node, key) => {
  if (Array.isArray(node)) return node.flatMap((n, i) => call(n, `${key}.${n?.props?.key ?? i}`));
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node !== 'object') return [String(node)];
  if (typeof node.type === 'function') { at = key; return call(node.type({ ...node.props, children: node.children }), `${key}>`); }
  return [{ ...node, children: call(node.children, key) }];
};
const text = (n) => (typeof n === 'string' ? n : n.children.map(text).join(''));
const under = (n, cls) => (typeof n === 'string' ? [] : [...((n.props.class ?? '').split(' ').includes(cls) ? [n] : []), ...n.children.flatMap((c) => under(c, cls))]);
/** The queue's rows, drawn; every other part of the briefing is left out. */
const queue = (sessions, more = {}) => {
  at = 'briefing';
  const top = [Briefing({ overview: { sessions, approvals: [], archived: 0, fleetSince: null, ...more }, health: null, timeline: null, now: NOW, offline: false })].flat(9);
  const find = (n) => (n && typeof n === 'object' ? (n.props?.class === 'queue' ? [n] : n.children.flat(9).flatMap(find)) : []);
  const [q] = top.flatMap(find);
  return q ? call(q, 'q')[0].children : [];
};
const said = (row) => [row.props.class, ...['queue-who', 'queue-what', 'queue-age', 'btn'].map((c) => text(under(row, c)[0]))];
const API = ['queue-item st-your_turn lv-2', 'apiapi 일', '사용 한도로 멈춤 · 14:00에 풀림한도', '12분', '열기'];
test.beforeEach(() => { states.clear(); setLang('ko'); });

test('one usage limit that stopped three sessions of an account is one row; opened, each is the row it always was', () => {
  const sessions = [stopped('api', 12), stopped('web', 5), stopped('infra', 9)];
  const [fold, ...rest] = queue(sessions, { accounts });
  assert.equal(rest.length, 0, 'one row');
  assert.deepEqual(said(fold), ['queue-item is-fold st-your_turn lv-2', '세션 3개api · infra · web', '사용 한도로 멈춤 · 14:00에 풀림.claude-work · 5시간 한도', '12분', '펼치기']);
  assert.equal(under(fold, 'btn')[0].props['aria-expanded'], false);
  under(fold, 'btn')[0].props.onClick();
  const [open, ...members] = queue(sessions, { accounts });
  assert.deepEqual([text(under(open, 'btn')[0]), under(open, 'btn')[0].props['aria-expanded']], ['접기', true]);
  assert.deepEqual(said(members[0]), [`${API[0]} is-member`, ...API.slice(1)]);
  assert.deepEqual(members.map((m) => under(m, 'btn')[0].props.href), ['#/s/api', '#/s/infra', '#/s/web'], 'each with its own way in');
  under(open, 'btn')[0].props.onClick();
  assert.equal(queue(sessions, { accounts }).length, 1, 'closed again');
});

test('a queue with nothing to fold is drawn as 0.6.0 drew it: a stop alone, and signals of other kinds', () => {
  const asks = stopped('ask', 1, { status: { state: 'needs_you' }, attention: [{ code: 'question', level: 3, since: NOW - 60_000, text: '무엇을?' }, { code: 'rate_limited', level: 2, since: NOW, until: LIFTS }] });
  assert.deepEqual(queue([stopped('api', 12), asks]).map(said), [['queue-item st-needs_you lv-3', 'askask 일', '질문무엇을?', '1분', '열기'], API]);
  assert.deepEqual(queue([{ ...stopped('api', 12), attention: [] }]), [], 'nothing waits: no queue');
});

test('the briefing says a report only of a turn that left one: a turn the human cut or one that ended with no text is a session to look at, and its row says so', () => {
  const done = (id, over = {}) => ({ id, label: id, title: `${id} 일`, status: { state: 'your_turn', reason: 'turn_done' }, unread: true, attention: [{ code: 'review', level: 1, since: NOW - 60_000, text: '고쳤습니다.' }], ...over });
  const cut = done('cut', { status: { state: 'your_turn', reason: 'interrupted' }, attention: [{ code: 'review', level: 1, since: NOW - 120_000, text: '보고 있습니다.' }, { code: 'interrupted', level: 0, since: NOW - 120_000 }] });
  const quiet = done('quiet', { status: { state: 'your_turn', reason: 'turn_done', noReport: true }, attention: [{ code: 'review', level: 1, since: NOW - 90_000, text: '' }] });
  const headline = (sessions) => {
    at = 'briefing';
    const find = (n) => (n && typeof n === 'object' ? (n.type === 'h1' ? [n] : (n.children ?? []).flat(9).flatMap(find)) : []);
    const [h1] = [Briefing({ overview: { sessions, approvals: [], archived: 0, fleetSince: null }, health: null, timeline: null, now: NOW, offline: false })].flat(9).flatMap(find);
    return text(call(h1, 'h')[0]);
  };
  const says = { ko: ['확인할 보고가 2개 있습니다', '확인할 세션이 2개 있습니다'], en: ['2 report(s) to review', '2 session(s) to look at'] };
  for (const [lang, [reports, sessions]] of Object.entries(says)) {
    setLang(lang);
    assert.equal(headline([done('a'), done('b')]), reports);
    assert.equal(headline([done('a'), cut]), sessions, 'one of them was cut');
    assert.equal(headline([done('a'), quiet]), sessions, 'one of them ended with no text');
    assert.equal(headline([done('a'), stopped('api', 12, { status: { state: 'your_turn', reason: 'rate_limited' } })]), sessions, 'one of them was stopped by a usage limit');
    assert.equal(headline([done('a'), done('b', { status: { state: 'your_turn', reason: 'turn_failed' } })]), sessions, 'one of them ended on an error');
    assert.equal(headline([done('a'), done('b'), { ...cut, unread: false }]), reports, 'the cut one was looked at');
  }
  setLang('ko');
  assert.deepEqual(queue([cut, quiet, done('a')]).map((row) => text(under(row, 'tag')[0])), ['중단됨', '보고 없이 끝났습니다', '보고 도착']);
  setLang('en');
  assert.deepEqual(queue([cut, quiet, done('a')]).map((row) => text(under(row, 'tag')[0])), ['Interrupted', 'Ended without a report', 'Report ready']);
});

test('each row\'s link is told from the others by its name: the word it shows, then the session\'s name, its hidden characters as marks', () => {
  const sessions = [stopped('api', 12), stopped('web', 5, { label: 'w\u202eeb', project: 'site', attention: [{ code: 'your_turn', level: 2, since: NOW, text: '끝' }] })];
  const names = () => queue(sessions).map((r) => under(r, 'btn')[0]).map((b) => [text(b), b.props['aria-label']]);
  assert.deepEqual(names(), [['열기', '열기 api'], ['열기', '열기 w⟨U+202E⟩eb · site']]);
  setLang('en');
  assert.deepEqual(names(), [['Open', 'Open api'], ['Open', 'Open w⟨U+202E⟩eb · site']]);
});
