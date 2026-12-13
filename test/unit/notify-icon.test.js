// A desktop notification carries the face of the session that calls (D96): the still picture its strip draws, as an
// absolute address on the tower's own origin, where faces are on and the kit has come. Without a face (faces off, the kit
// still coming or not come) a notification is as in 0.4.0: its words and its tag, no icon. The words are notifyBody's,
// untouched (design-waves C22: the tail is another package's). A picture path that is not the kit's own form is not
// followed. The browser globals the page's modules bind to at import are stubbed; nothing here renders.
import test from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const kept = new Map();
globalThis.window ??= {
  preact: { h: noop, render: noop }, htm: { bind: () => noop },
  preactHooks: { useState: noop, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };

const { notifyOptions, notifyBody, notify } = await import('../../web/js/notify.js');
const { setLang } = await import('../../web/js/i18n.js');

const BASE = 'http://127.0.0.1:7373/';
const a = { code: 'question', level: 3 };
const s = { id: 'b0000010-de00-4000-8000-000000000011', label: 'notify-1', status: { state: 'needs_you' }, headless: false };

test('with a face, the icon is the session\'s picture as an absolute address on the tower\'s origin; the words and the tag are 0.4.0\'s', () => {
  setLang('ko');
  const o = notifyOptions(a, s, { src: 'cast/dudeo/bust/needs_you.png' }, BASE);
  assert.equal(o.icon, 'http://127.0.0.1:7373/cast/dudeo/bust/needs_you.png');
  assert.equal(o.body, notifyBody(a, s));
  assert.equal(o.tag, `centaur:${s.id}`);
  // A page served under a path: the picture is beside the page.
  assert.equal(notifyOptions(a, s, { src: 'cast/dudeo/bust/needs_you.png' }, 'https://tower.example/centaur/').icon, 'https://tower.example/centaur/cast/dudeo/bust/needs_you.png');
});

test('without a face — faces off, the kit coming or not come — no icon key at all', () => {
  for (const face of [null, undefined, {}, { src: null }, { src: '' }]) {
    const o = notifyOptions(a, s, face, BASE);
    assert.deepEqual(Object.keys(o).sort(), ['body', 'tag'], JSON.stringify(face));
  }
  assert.deepEqual(Object.keys(notifyOptions(a, s, { src: 'cast/dudeo/bust/needs_you.png' }, undefined)).sort(), ['body', 'tag'], 'no base to resolve against');
});

test('a picture path that is not the kit\'s own form is not followed: nothing from another origin, no scheme, nothing that climbs out', () => {
  for (const src of ['https://evil.example/x.png', '//evil.example/cast/x/bust/idle.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA',
    'cast/../js/main.js', '../cast/x/bust/idle.png', 'cast/x/bust/idle.svg', '/cast/x/bust/idle.png']) {
    assert.equal('icon' in notifyOptions(a, s, { src }, BASE), false, src);
  }
});

test('notify() asks the faces for the session\'s face in its row\'s state and gives it to the notification; faces off, no icon', () => {
  setLang('ko');
  const shown = [];
  class FakeNotification {
    constructor(title, options = {}) { shown.push({ title, ...options }); }
    close() {}
  }
  FakeNotification.permission = 'granted';
  const was = { Notification: window.Notification, secure: window.isSecureContext, doc: globalThis.document };
  window.Notification = FakeNotification;
  window.isSecureContext = true;
  globalThis.document = { addEventListener: noop, visibilityState: 'hidden', baseURI: BASE };
  kept.set('centaur.notify', '1');
  try {
    const asked = [];
    const faces = { of: (row, alarm, state) => { asked.push([row.id, alarm, state]); return { src: 'cast/dudeo/bust/needs_you.png' }; } };
    assert.equal(notify([{ s, a }], { faces }), 1);
    assert.deepEqual(asked, [[s.id, false, undefined]], 'the row\'s own state, no alarm');
    assert.equal(shown[0].icon, 'http://127.0.0.1:7373/cast/dudeo/bust/needs_you.png');
    assert.equal(shown[0].body, notifyBody(a, s));
    assert.equal(notify([{ s, a }]), 1, 'no faces given: as in 0.4.0');
    assert.equal('icon' in shown[1], false);
    assert.equal(notify([{ s, a }], { faces: { of: () => null } }), 1, 'a session the kit has no face for');
    assert.equal('icon' in shown[2], false);
    assert.equal(notify([{ s, a }], { faces: { of: () => { throw new Error('the kit'); } } }), 1, 'a kit that throws: the words still go');
    assert.equal('icon' in shown[3], false);
  } finally {
    window.Notification = was.Notification;
    window.isSecureContext = was.secure;
    globalThis.document = was.doc;
    kept.delete('centaur.notify');
  }
});
