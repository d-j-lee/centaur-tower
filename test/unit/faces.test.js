// Session faces (D95, which replaced D83's switch and places; D96 the tower's own face): what the page draws — faces are on
// unless the viewer turned them off in the view popover (D97). The kit (web/cast, brought from dj-assets by
// scripts/dj-sync.js --faces) reads a session's kind of work from its name, title, north star, branch and project, and
// the face is that kind's character; its expression is the strip's state, the alarm before it. The face's title is the
// kind in the interface's words, "(추정)" when the kit inferred it — never the character's name, which would be a second
// name for the session (D70). A session keeps its face: other sessions, their order and its own state do not change it,
// and a moment with nothing to read keeps the kind read before. None of it is in the page's boot graph or a snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpDir, T0 } from '../helpers.js';
import { writeTree, FakeSession } from '../../src/demo/fabricate.js';
import { State } from '../../src/store/state.js';
import { Index } from '../../src/store/index.js';
import { bundleModules } from '../../src/snapshot/bundle.js';
import { buildSnapshot, renderSnapshot } from '../../src/snapshot/snapshot.js';
import { langKeys, setLang, t } from '../../web/js/i18n.js';
import * as kit from '../../web/cast/cast.js';
import { FACE_BOX, FACE_ZOOM, faceCharacter, faceCrop, faceMaker, facePicture, faceState, loadFaces } from '../../web/js/faces.js';

// The tool face and the briefing bind to the page's browser globals as they load. Nothing renders here: `h` records the
// element a template would make (htm is the vendored one, as markdown.test.js does), and useState keeps its values in
// `hooks.slots` between two calls of a component that a test makes, so a component can be drawn again after an event.
const noop = () => {};
const record = (type, props, ...children) => ({ type, props: props ?? {}, children });
const umd = (file) => { const module = { exports: {} }; new Function('module', 'exports', fs.readFileSync(fileURLToPath(new URL(`../../web/vendor/${file}`, import.meta.url)), 'utf8'))(module, module.exports); return module.exports; };
const hooks = { slots: [], at: 0 };
const useState = (init) => {
  const i = hooks.at++;
  if (!(i in hooks.slots)) hooks.slots[i] = typeof init === 'function' ? init() : init;
  return [hooks.slots[i], (v) => { hooks.slots[i] = typeof v === 'function' ? v(hooks.slots[i]) : v; }];
};
globalThis.window ??= {
  preact: { h: record, render: noop }, htm: umd('htm.umd.js'),
  preactHooks: { useState, useEffect: noop, useLayoutEffect: noop, useRef: noop, useMemo: noop, useCallback: noop },
};
globalThis.window.addEventListener ??= noop;
globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.location ??= { hash: '' };
globalThis.document ??= { addEventListener: noop };
const { TOOL_FACE, TOOL_STATES, toolFaceSrc, ToolFace } = await import('../../web/js/toolface.js');
const { briefToolFace } = await import('../../web/js/briefing.js');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WEB = path.join(ROOT, 'web');
const CAST = JSON.parse(fs.readFileSync(path.join(WEB, 'cast', 'cast.json'), 'utf8'));
const STATES = ['needs_you', 'working', 'your_turn', 'idle', 'alarm'];

/** An overview row with only what a face reads. */
const row = (id, o = {}) => ({
  id, name: null, title: id.slice(0, 8), northStar: null, branch: null, project: 'shop', status: { state: 'working' },
  counts: { files: 0 }, agents: { total: 0 }, taskProgress: { total: 0 }, ...o,
});

test('every kind of the kit has its words in Korean and in English', () => {
  const { ko, en } = langKeys();
  const missing = CAST.roles.flatMap((r) => [...(ko.includes(`cast.role.${r.id}`) ? [] : [`ko cast.role.${r.id}`]), ...(en.includes(`cast.role.${r.id}`) ? [] : [`en cast.role.${r.id}`])]);
  assert.deepEqual(missing, []);
});

test('every picture the page can ask for is under web/cast: each kind\'s face, in each expression', () => {
  const missing = [];
  for (const r of CAST.roles) {
    const who = faceCharacter(CAST, r.id);
    assert.ok(who, `the kind ${r.id} has a face`);
    for (const st of STATES) {
      const src = facePicture(CAST, who, st);
      if (!src || !fs.existsSync(path.join(WEB, src))) missing.push(`${r.id} ${who} ${st}: ${src}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('a face says the session\'s kind, "(추정)" when the kit inferred it, never the character\'s name', () => {
  const faces = faceMaker(CAST);
  try {
    setLang('ko');
    const read = faces.of(row('a1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay' }));
    assert.equal(read.kind, 'review');
    assert.equal(read.title, '리뷰 · 교차 점검 (추정)');
    const told = faces.of(row('a2', { title: '[리뷰] 결제 모듈' }));
    assert.equal(told.kind, 'review');
    assert.equal(told.title, '리뷰 · 교차 점검', 'a kind the session was tagged with is not inferred');
    const none = faces.of(row('a3'));
    assert.equal(none.kind, CAST.default);
    assert.match(none.title, /\(추정\)$/, 'the kit\'s default is a guess too');
    for (const f of [read, told, none]) {
      assert.ok(!f.title.includes(CAST.characters[f.character].name), `${f.title} does not name ${CAST.characters[f.character].name}`);
      assert.equal(f.character, faceCharacter(CAST, f.kind), 'the face is its kind\'s');
    }
    setLang('en');
    assert.equal(faces.of(row('a1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay' })).title, 'Review & second look (inferred)');
  } finally { setLang('ko'); }
});

test('the expression is the strip\'s state, the alarm before it; the picture is the kit\'s for that expression', () => {
  assert.equal(faceState('needs_you', false), 'needs_you');
  assert.equal(faceState('working', false), 'working');
  assert.equal(faceState('working', true), 'alarm');
  assert.equal(faceState('your_turn', true), 'alarm');
  assert.equal(faceState('idle', false), 'idle');
  assert.equal(faceState('gone', false), 'idle', 'a state the kit does not know rests');
  const faces = faceMaker(CAST);
  const at = faces.of(row('b1', { status: { state: 'your_turn' } }), true);
  assert.equal(at.state, 'alarm');
  assert.equal(at.src, facePicture(CAST, at.character, 'alarm'));
  assert.equal(at.src, `cast/${CAST.characters[at.character].bust.alarm}`);
});

test('a picture path from the kit\'s data is followed only as <character>/bust/<state>.png under web/cast: nothing that climbs out, no scheme, no host', () => {
  const at = (p) => ({ ...CAST, characters: { x: { name: 'x', bust: { idle: p, alarm: p } } }, roles: [{ id: 'misc', cast: ['x'] }], host: 'x', default: 'misc' });
  const refused = [];
  for (const p of ['../../js/x.png', 'x/bust/../../../js/idle.png', '/x/bust/idle.png', 'javascript:alert(1)', 'https://evil/x.png', '//evil/x/bust/idle.png',
    'data:image/png;base64,AAAA', 'x/bust/idle.png?x=1', 'x/bust/idle.svg', 'x\\bust\\idle.png', 'x/full/idle.png', '']) {
    if (facePicture(at(p), 'x', 'idle') !== null) refused.push(`facePicture took ${JSON.stringify(p)}`);
    if (faceMaker(at(p)).of(row('p1', { status: { state: 'idle' } })) !== null) refused.push(`a face drawn from ${JSON.stringify(p)}`);
  }
  assert.deepEqual(refused, []);
  assert.equal(facePicture(at('x/bust/idle.png'), 'x', 'idle'), 'cast/x/bust/idle.png', 'the kit\'s own form is followed');
});

test('a session keeps its face: other sessions, their order and its own state do not change it, and a moment with nothing to read keeps its kind', () => {
  const a = row('c1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay' });
  const b = row('c2', { title: '배포 스크립트 고쳐줘', branch: 'fix/deploy' });
  const one = faceMaker(CAST);
  const first = one.of(a).character;
  one.of(b);
  assert.equal(one.of(a).character, first);
  const other = faceMaker(CAST);
  other.of(b);
  assert.equal(other.of(a).character, first, 'a board in another order');
  assert.equal(one.of({ ...a, status: { state: 'idle' } }).character, first, 'a change of state is an expression, not a face');
  // The title gone for a moment (the row names it by its id), the branch with it: the kind read before stays.
  assert.equal(one.of({ ...a, title: 'c1', branch: null }).kind, 'review');
  // A tag the session is given is followed at once.
  assert.equal(one.of({ ...a, title: '[디버그] 결제 모듈' }).kind, 'recover');
});

test('the deck\'s face: the kind read from the board\'s row, the expression what the deck\'s own status line says', () => {
  const faces = faceMaker(CAST);
  const a = row('g1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay', status: { state: 'working' } });
  const deck = faces.of(a, false, 'needs_you');
  assert.equal(deck.kind, 'review');
  assert.equal(deck.state, 'needs_you', 'the state the deck says, not the row\'s');
  assert.equal(deck.src, facePicture(CAST, deck.character, 'needs_you'));
  assert.equal(faces.of(a, true, 'needs_you').state, 'alarm', 'the alarm of its line first');
  assert.equal(faces.of(a).state, 'working', 'a strip\'s: the row\'s own state');
});

test('a kit whose data or rules fail draws no face and throws nothing into the board', async () => {
  const odd = { ...CAST, roles: [] };
  assert.equal(faceMaker(odd).of(row('h1', { title: '결제 모듈 리뷰해줘' })), null, 'no kinds: the kit has no default to fall to');
  const loaded = await loadFaces({ get: async () => ({ ok: true, json: async () => odd }) });
  assert.equal(loaded?.of(row('h2')), null);
  const broken = faceMaker(CAST, { ...kit, classify: () => { throw new TypeError('the kit'); } });
  assert.equal(broken.of(row('h3')), null);
  assert.equal(faceMaker({ ...CAST, characters: { x: null } }).of(row('h4')), null, 'a character the kit holds as nothing');
});

test('a face is read once per change of what it is read from: a board drawn again reads no session again', () => {
  let read = 0;
  const faces = faceMaker(CAST, { ...kit, classify: (...args) => { read += 1; return kit.classify(...args); } });
  const a = row('d1', { title: '결제 모듈 리뷰해줘' });
  for (let i = 0; i < 5; i += 1) faces.of(a, i % 2 === 0);
  faces.of({ ...a, status: { state: 'needs_you' }, attention: [{ code: 'question' }] });
  assert.equal(read, 1);
  faces.of({ ...a, title: '결제 모듈 디버그' });
  assert.equal(read, 2);
});

test('a kit that does not load leaves the board without faces, and says nothing', async () => {
  const quiet = [];
  const was = console.error;
  console.error = (...args) => quiet.push(args);
  try {
    assert.equal(await loadFaces({ get: () => Promise.reject(new Error('offline')) }), null);
    assert.equal(await loadFaces({ get: async () => ({ ok: false, json: async () => CAST }) }), null);
    assert.equal(await loadFaces({ get: async () => ({ ok: true, json: async () => ({ roles: 'x' }) }) }), null);
    assert.equal(await loadFaces({ get: async () => ({ ok: true, json: async () => { throw new SyntaxError('not JSON'); } }) }), null);
    const faces = await loadFaces({ get: async (url) => { assert.equal(url, 'cast/cast.json'); return { ok: true, json: async () => CAST }; } });
    assert.equal(typeof faces?.of, 'function');
  } finally { console.error = was; }
  assert.deepEqual(quiet, []);
});

test('faces are not in the page\'s boot graph: main.js asks for faces.js with import() inside a line, and the page links no cast file', () => {
  const js = bundleModules(path.join(WEB, 'js'), 'main.js');
  const ids = [...js.matchAll(/__def\("([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.includes('./main.js') && ids.length > 20, ids.join(' '));
  assert.ok(!ids.includes('./faces.js'), 'faces.js is not imported at boot');
  assert.deepEqual(ids.filter((id) => id.includes('cast')), [], 'nothing of the kit is imported at boot');
  const main = fs.readFileSync(path.join(WEB, 'js', 'main.js'), 'utf8').split('\n');
  const asks = main.filter((l) => l.includes("import('./faces.js')"));
  assert.equal(asks.length, 1, 'one place asks for the faces');
  assert.ok(!/^import/.test(asks[0]), 'not at a line\'s head, where the bundler reads a static import');
  assert.ok(!fs.readFileSync(path.join(WEB, 'index.html'), 'utf8').includes('cast/'), 'index.html links nothing of the kit');
});

test('a snapshot carries no face: no faces.js, nothing of the kit, no picture', async () => {
  const root = tmpDir('centaur-claude-');
  writeTree(root, [new FakeSession({ id: 'f0000001-de00-4000-8000-000000000001', cwd: '/work/shop', start: 0, branch: 'review/pay' }).prompt('결제 모듈 리뷰해줘').end('끝')]);
  const index = new Index({ roots: [root], state: new State(tmpDir('centaur-home-')), now: () => T0 + 600_000, isAlive: () => true });
  await index.scan();
  const html = renderSnapshot(await buildSnapshot(index));
  assert.ok(!html.includes('__def("./faces.js"'), 'faces.js is not bundled');
  for (const what of ['cast/cast.js', 'cast.json', 'cast.css', '/bust/', '.png']) assert.ok(!html.includes(what), what);
  // Nor the tower's own face (D96): its module is never bundled, and its character is named nowhere in the bundle.
  assert.ok(!html.includes('__def("./toolface.js"'), 'toolface.js is not bundled');
  assert.ok(!html.includes(TOOL_FACE), `${TOOL_FACE} is named nowhere in a snapshot`);
});

test('a strip\'s and the deck head\'s face is a 28 px disc of the head zoomed 1.4 times (D95): the picture drawn box × zoom, whole pixels, covering the box', () => {
  assert.equal(FACE_BOX, 28);
  assert.equal(FACE_ZOOM, 1.4);
  for (const [id, c] of Object.entries(CAST.characters)) {
    const crop = faceCrop(CAST, id);
    assert.equal(crop.z, Math.round(28 * 1.4), id);
    assert.equal(crop.z, 39);
    for (const v of [crop.x, crop.y]) {
      assert.ok(Number.isInteger(v), `${id}: ${v} is a whole pixel`);
      assert.ok(v <= 0 && v >= FACE_BOX - crop.z, `${id}: ${v} keeps the picture over the whole box`);
    }
    // The head's centre as near the box's as the picture allows.
    const [cx, cy] = c.head.center;
    assert.ok(Math.abs(crop.x - Math.min(0, Math.max(FACE_BOX - crop.z, Math.round(14 - cx * 39)))) === 0, id);
    assert.ok(Math.abs(crop.y - Math.min(0, Math.max(FACE_BOX - crop.z, Math.round(14 - cy * 39)))) === 0, id);
  }
  // A head the kit does not place, or places outside the picture: the picture's own middle, a little high (0.5, 0.4).
  const fallback = { x: Math.round(14 - 0.5 * 39), y: Math.round(14 - 0.4 * 39), z: 39 };
  for (const head of [undefined, null, {}, { center: null }, { center: [2, 0.3] }, { center: [0.5, -1] }, { center: ['0.5', 0.3] }, { center: [NaN, 0.3] }, { center: [0.5] }]) {
    const cast = { characters: { x: { head } } };
    assert.deepEqual(faceCrop(cast, 'x'), fallback, JSON.stringify(head));
  }
  assert.deepEqual(faceCrop(null, 'x'), fallback, 'no kit at all');
  assert.deepEqual(faceCrop(CAST, 'nobody'), fallback, 'a character the kit does not hold');
});

test('a face carries its crop: the deck and the strips draw the same disc of the same character', () => {
  const faces = faceMaker(CAST);
  const f = faces.of(row('k1', { title: '결제 모듈 리뷰해줘', branch: 'review/pay' }));
  assert.deepEqual(f.crop, faceCrop(CAST, f.character));
});

test('the stylesheet\'s face boxes are FACE_BOX pixels: the strip\'s disc and the deck head\'s', () => {
  const css = fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const widths = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sels = m[1].split(',').map((x) => x.trim());
    if (!sels.some((x) => /\.(strip|deck)-face$/.test(x))) continue;
    for (const d of m[2].split(';')) {
      const [prop, value] = d.split(':').map((x) => x?.trim());
      if (prop === 'width' || prop === 'height') widths.push(`${sels.find((x) => /-face$/.test(x))} ${prop}: ${value}`);
    }
  }
  assert.ok(widths.some((w) => w.includes('.strip-face')) && widths.some((w) => w.includes('.deck-face')), widths.join('\n'));
  assert.deepEqual(widths.filter((w) => !w.endsWith(`: ${FACE_BOX}px`)), [], 'every face box is FACE_BOX px');
});

test('from 1200 px a strip with a face starts its words where a strip without one does (D95): the tab column 4 px wider, the words 4 px nearer to it, so the name, now-line and intent keep their room whatever the fonts; the disc in the column, clear of the words', () => {
  const css = fs.readFileSync(path.join(WEB, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
  /** Each selector's declarations, later rules over earlier ones, as the cascade takes rules of the same selector. */
  const rules = new Map();
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].split(',').map((x) => x.trim().replace(/\s+/g, ' '))) {
      const got = rules.get(sel) ?? {};
      for (const d of m[2].split(';')) {
        const at = d.indexOf(':');
        if (at > 0) got[d.slice(0, at).trim()] = d.slice(at + 1).trim();
      }
      rules.set(sel, got);
    }
  }
  const px = (v) => { assert.match(String(v), /^-?\d+(\.\d+)?px$|^0$/, `a length in px: ${v}`); return parseFloat(v); };
  const decl = (sel, prop) => { const v = rules.get(sel)?.[prop]; assert.ok(v !== undefined, `${sel} { ${prop} } is in the stylesheet`); return v; };
  const firstTrack = (sel) => px(decl(sel, 'grid-template-columns').split(/\s+/)[0]);
  /** A box's left padding: padding-left where the rule has one, else the padding shorthand's fourth, second or only value. */
  const padLeft = (sel) => {
    const r = rules.get(sel) ?? {};
    if (r['padding-left'] !== undefined) return px(r['padding-left']);
    const v = decl(sel, 'padding').split(/\s+/);
    return px(v[3] ?? v[1] ?? v[0]);
  };
  const BOXES = { call: ' .strip-call', now: ' .strip-nowline', intent: ' .strip-main .strip-intent' };
  const FACED = { call: ' > .strip-call', now: ' > .strip-main > .strip-nowline', intent: ' > .strip-main > .strip-intent' };
  const read = [];
  for (const w of ['.app.w-xl', '.app.w-l']) {
    for (const cocked of [false, true]) {
      const c = cocked ? '.is-cocked' : '';
      const tabOff = firstTrack(`${w} .strip${c}`);
      const tabOn = firstTrack(`${w} .strip.has-face${c}`);
      const disc = px(decl(`${w} .strip.has-face${c} > .strip-face`, 'left'));
      for (const box of Object.keys(BOXES)) {
        const off = tabOff + padLeft(`${w}${BOXES[box]}`);
        const on = tabOn + padLeft(`${w} .strip.has-face${FACED[box]}`);
        read.push({ at: `${w}${c} ${box}`, off, on, disc: [disc, disc + FACE_BOX], tab: tabOn });
      }
    }
  }
  // The words start at 32 px (38 pulled out), with a face or without.
  assert.deepEqual(read.filter((r) => r.on !== r.off), [], 'the words start where they do without a face');
  assert.deepEqual([...new Set(read.map((r) => r.off))], [32, 38], 'at 32 px, 38 pulled out');
  // The column is 26 px (32 pulled out); the disc stands in the strip's first 32 px and ends before the words start.
  assert.deepEqual([...new Set(read.map((r) => r.tab))], [26, 32], 'the tab column with a face');
  assert.deepEqual(read.filter((r) => r.disc[0] < 0 || r.disc[1] > 32 || r.disc[1] > r.on), [], 'the disc in the column, clear of the words');
});

test('the tower\'s own face is 녹녹이 (D96): a character the kit holds that leads no kind and is not the kit\'s stand-in, so it is never a session\'s face', () => {
  assert.equal(TOOL_FACE, 'noknogi');
  const c = CAST.characters[TOOL_FACE];
  assert.ok(c, 'the kit holds it');
  for (const r of CAST.roles) assert.notEqual(r.cast[0], TOOL_FACE, `${r.id} is led by another character`);
  for (const r of CAST.roles) assert.equal(faceCharacter(CAST, r.id) === TOOL_FACE, false, `${r.id}'s face is not the tower's`);
  assert.notEqual(CAST.host, TOOL_FACE, 'nor the kit\'s stand-in, which can stand as a session\'s face');
  assert.deepEqual(TOOL_STATES, ['idle', 'working'], 'only the expressions the tower\'s screens say: nothing works, or the fleet does');
  for (const st of TOOL_STATES) {
    assert.equal(toolFaceSrc(st), `cast/${c.bust[st]}`, st);
    assert.ok(fs.existsSync(path.join(WEB, toolFaceSrc(st))), `${st}: the picture is under web/cast`);
  }
  for (const st of ['your_turn', 'needs_you', 'alarm', 'meter-fresh', '../x', '', undefined]) assert.equal(toolFaceSrc(st), null, `${st}: a session's state is never the tower's face`);
});

test('a tool face whose picture does not load draws nothing, and another expression is tried afresh: the picture that failed is remembered, not that one did', () => {
  hooks.slots = [];
  const draw = (state) => { hooks.at = 0; return ToolFace({ state, cls: 'is-brief' }); };
  const idle = draw('idle');
  assert.deepEqual([idle?.type, idle?.props.src, idle?.props.alt], ['img', 'cast/noknogi/bust/idle.png', '']);
  idle.props.onError();
  assert.equal(draw('idle'), null, 'the picture that failed is not asked for again');
  const working = draw('working');
  assert.equal(working?.props.src, 'cast/noknogi/bust/working.png', 'the fleet at work: its picture is tried');
  assert.equal(draw('your_turn'), null, 'a session\'s state draws no tool face');
});

test('the briefing\'s tool face follows the headline\'s own branch (D96): working when the fleet works, rest when it is quiet; none when anything waits, a report is unread or a since line is shown, and none on an empty board', () => {
  const s = (state, o = {}) => ({ id: state + Math.random(), status: { state }, attention: [], unread: false, ...o });
  assert.equal(briefToolFace({ sessions: [s('working'), s('idle')], calm: true, since: false }), 'working');
  assert.equal(briefToolFace({ sessions: [s('idle'), s('your_turn')], calm: true, since: false }), 'idle');
  assert.equal(briefToolFace({ sessions: [s('needs_you')], calm: true, since: false }), null, 'a session waits for the human: the headline says so');
  assert.equal(briefToolFace({ sessions: [s('your_turn', { unread: true }), s('working')], calm: true, since: false }), null, 'a report to review: the headline says so');
  assert.equal(briefToolFace({ sessions: [s('working')], calm: false, since: false }), null, 'something in the queue or the band');
  assert.equal(briefToolFace({ sessions: [s('idle')], calm: true, since: true }), null, 'what happened since: the line keeps its room');
  assert.equal(briefToolFace({ sessions: [], calm: true, since: false }), null, 'the empty rack draws the face, not the briefing');
});

test('the tower\'s face is not in the boot graph either: main.js asks for toolface.js with import() inside a line, and no booted module is a face module', () => {
  const js = bundleModules(path.join(WEB, 'js'), 'main.js');
  const ids = [...js.matchAll(/__def\("([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids.filter((id) => /face/i.test(id)), [], ids.join(' '));
  assert.ok(!js.includes(TOOL_FACE), `${TOOL_FACE} is named nowhere the page boots`);
  const main = fs.readFileSync(path.join(WEB, 'js', 'main.js'), 'utf8').split('\n');
  const asks = main.filter((l) => l.includes("import('./toolface.js')"));
  assert.equal(asks.length, 1, 'one place asks for the tower\'s face');
  assert.ok(!/^import/.test(asks[0]), 'not at a line\'s head, where the bundler reads a static import');
});

test('the tower names each kind of work as the kit names it (web/cast/cast.json label · labelEn): one word for the kind in both (dj C-067)', () => {
  const kit = JSON.parse(fs.readFileSync(new URL('../../web/cast/cast.json', import.meta.url), 'utf8'));
  for (const lang of ['ko', 'en']) {
    setLang(lang);
    for (const role of kit.roles) assert.equal(t(`cast.role.${role.id}`), lang === 'ko' ? role.label : role.labelEn, `${lang} ${role.id}`);
  }
  setLang('ko');
});
