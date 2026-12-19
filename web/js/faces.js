// Session faces (D95, which replaced D83's switch and places): the face of a session's kind of work, drawn unless the viewer
// turned faces off (the view popover's switch, D97, kept in this browser) — from 1200 px in a disc under each strip's tab,
// and from 981 px in the deck's head on its line of facts, before the name (styles.css); both a 28 px disc of the head,
// zoomed (faceCrop). This module is loaded only then (main.js asks for it with import()): the page's boot graph holds
// none of it, and a snapshot never draws a face. The kit —
// web/cast, from dj-assets, brought by scripts/dj-sync.js --faces and never edited here — reads the kind from what the
// session is called and asked (cast.js classify: its name, title, north star, branch and project, and how far it grew),
// and the face is that kind's character (cast.json roles[].cast). What else is on the board, its order and the
// session's state do not change it; a change of what it is read from can (a new title, branch or tag), and a page
// loaded again reads it afresh (the kind kept through a moment with nothing to read lives in this page only). A still
// picture, with no blink and no motion (the kit's cast.css is not loaded); only its expression changes, with the state
// the strip or the deck's status line says, and the alarm where the session's strip draws its now-line with the red tag —
// never a new signal. Its title says the kind in the interface's words,
// "(추정)" where the kit inferred it: the kind is the kit's guess, and says so. Never the character's name, which would
// read as a second name for the session (D70).
import { BASIS, STATES, classify } from '../cast/cast.js';
import { t, tOr } from './i18n.js';

/** Where the kit is served from, beside the page. */
const BASE = 'cast/';
/** How many sessions' kinds a page keeps read (the one read longest ago goes first). */
const KEPT = 1000;
/** A picture's path as cast.json writes it: <character>/bust/<state>.png, nothing that climbs out of web/cast. */
const PICTURE = /^[\w-]+\/bust\/[\w-]+\.png$/;

/** The face's box in a strip and in the deck's head (px), and how far its head is zoomed in it — styles.css's 28 px (unit test). */
export const FACE_BOX = 28;
export const FACE_ZOOM = 1.4;

/**
 * Where a character's still picture stands in its box (D95): drawn box × zoom wide, its head (cast.json head.center, a
 * share of the picture's width and height) as near the box's middle as the picture allows, the box cutting it. Whole
 * pixels; the picture always covers the box. A head the kit does not place, or places outside the picture, is taken at
 * the picture's middle, a little high (0.5, 0.4). @returns {{x:number, y:number, z:number}} the picture's left and top in
 * the box, and its size
 */
export function faceCrop(cast, character, box = FACE_BOX, zoom = FACE_ZOOM) {
  const z = Math.round(box * zoom);
  const held = cast?.characters && typeof cast.characters === 'object' && Object.hasOwn(cast.characters, character) ? cast.characters[character] : null;
  const h = held?.head?.center;
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  const [cx, cy] = Array.isArray(h) && ok(h[0]) && ok(h[1]) ? h : [0.5, 0.4];
  const clamp = (v) => Math.min(0, Math.max(box - z, Math.round(v)));
  return { x: clamp(box / 2 - cx * z), y: clamp(box / 2 - cy * z), z };
}

/** The kit's expression for a strip: the session's state, the alarm before it (the strip's now-line in the alarm colour). */
export function faceState(state, alarm) {
  if (alarm === true) return 'alarm';
  return STATES.includes(state) ? state : 'idle';
}

/** The character a kind's face is drawn with: the first of its cast the kit holds, else the kit's host; null if neither. */
export function faceCharacter(cast, kind) {
  const held = (id) => typeof id === 'string' && Object.hasOwn(cast.characters, id);
  const role = cast.roles.find((r) => r.id === kind);
  return (Array.isArray(role?.cast) ? role.cast.find(held) : null) ?? (held(cast.host) ? cast.host : null);
}

/** The still picture of a character in an expression, as the page asks for it (cast/<character>/bust/<state>.png); null for none. */
export function facePicture(cast, character, state) {
  const p = Object.hasOwn(cast.characters, character) ? cast.characters[character]?.bust?.[state] : null;
  return typeof p === 'string' && PICTURE.test(p) ? `${BASE}${p}` : null;
}

/** What the kit reads a kind from: while none of it changes, the kind is not read again. */
const readFrom = (s) => JSON.stringify([s.name ?? null, s.title ?? null, s.northStar ?? null, s.branch ?? null, s.project ?? null,
  s.counts?.files ?? null, s.agents?.total ?? null, s.taskProgress?.total ?? null]);

/**
 * The faces of a board. of(row, alarm, state) gives a session's face — { kind, character, state, src, crop, inferred, title } —
 * or null where the kit has no face, the interface no words for its kind, or the kit's data or rules fail (a decoration
 * never takes the board down with it). The kind is read from the row; the expression is `state` (the row's own unless
 * given: the deck gives the state its status line says) with the alarm before it. A kind is read once per change of what
 * it is read from; a moment with nothing to read (the kit falls to its default) keeps a kind read before from words or
 * shape, as the kit's own assign() does with its `prev`, and a tag the session is given is followed at once.
 * A page keeps the kinds of KEPT sessions. The tower's glance writer (src/cli/tower.js glanceFaces) passes `kept: Infinity`
 * and, once per pass over its whole fleet, keepOnly(the fleet's ids): it keeps one kind per session of its fleet and
 * forgets the sessions that left it. A cap below the fleet made every pass in the fleet's order read every session again.
 * @param {object} cast cast.json @param {{classify:Function, BASIS:object}} [kit] the kit's rules (cast.js)
 * @param {{kept?:number}} [o] how many sessions' kinds are kept (the one read longest ago goes first)
 */
export function faceMaker(cast, kit = { BASIS, classify }, { kept = KEPT } = {}) {
  const known = new Map();
  return {
    /** Forgets the kind of every session not in `ids` (a Set of session ids). */
    keepOnly(ids) { for (const id of known.keys()) if (!ids.has(id)) known.delete(id); },
    of(s, alarm = false, state = s?.status?.state) {
      if (!s || typeof s.id !== 'string') return null;
      try {
        const from = readFrom(s);
        let k = known.get(s.id);
        if (!k || k.from !== from) {
          let read = kit.classify(s, cast);
          const held = k && kit.BASIS[k.basis] > kit.BASIS.default && kit.BASIS[k.basis] < kit.BASIS.tag;
          if (read.basis === 'default' && held) read = { role: k.kind, basis: k.basis };
          k = { from, kind: read.role, basis: read.basis };
          known.delete(s.id);
          known.set(s.id, k);
          if (known.size > kept) known.delete(known.keys().next().value);
        }
        const character = faceCharacter(cast, k.kind);
        const look = faceState(state, alarm);
        const src = character ? facePicture(cast, character, look) : null;
        const words = tOr(`cast.role.${k.kind}`, '');
        if (!src || !words) return null;
        // Told, not inferred: a tag the session carries in its name, title or north star ([리뷰], #review).
        const inferred = k.basis !== 'tag' && k.basis !== 'override';
        return { kind: k.kind, character, state: look, src, crop: faceCrop(cast, character), inferred, title: inferred ? `${words} ${t('wd.inferred')}` : words };
      } catch { return null; }
    },
  };
}

/**
 * The board's faces, once the kit's data has come; null when it does not come or does not read as the kit's (the board is
 * then drawn without faces, and nothing is said: the viewer asked for a decoration, not for news).
 * @param {{get?:(url:string)=>Promise<{ok:boolean, json:()=>Promise<any>}>}} [o] get: fetch, unless given
 */
export async function loadFaces({ get = (url) => fetch(url) } = {}) {
  try {
    const res = await get(`${BASE}cast.json`);
    if (!res?.ok) return null;
    const cast = await res.json();
    if (!cast || typeof cast.characters !== 'object' || cast.characters === null || !Array.isArray(cast.roles)) return null;
    return faceMaker(cast);
  } catch { return null; }
}
