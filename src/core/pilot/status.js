// The autopilot's status: the one state its screens tell, made here and nowhere else — every screen reads only this
// (D46). It also holds the predicate that decides whether the autopilot is on at all (D112): the journal, the account
// folders, the pilot's routes and the chip all ask this and nothing else, and whatever else comes to turn the
// autopilot on joins it here. No input or output; the time is the caller's.
import { restartGauge, effectiveLevel, loweredCount } from './gauge.js';

/** Whether the autopilot stands: only where the policy says `pilot.enabled` is true. @param {object|null} config */
export function standing(config) { return config?.pilot?.enabled === true; }

/** `map[key]` when `map` is an object that has `key` as its own, else undefined: a key never reaches a prototype. */
const own = (map, key) => (map !== null && typeof map === 'object' && Object.hasOwn(map, key) ? map[key] : undefined);
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The autopilot's status as the screens tell it. Off, it says it is off and nothing more. On, each account (the desk's
 * partitions, in their order, each spread as it is) carries what its gauge holds: its level — effectiveLevel's, so a
 * gauge whose level is no level, or whose lower or sessions is no map, says AP 0 —, how many kinds and sessions are
 * held below it, its rest (a copy of its own: none where the gauge's is no map), who set it, when and why — an account
 * with no gauge yet is a restarted one, AP 0 set by the tower —, the first 8 digits of its journal's last hash, the
 * line its chain broke at and why it broke there (`brokenWhy`: 'unreadable' for a journal that could not be read, which
 * broke before its first line, 0; 'outside' for lines found while the tower ran that it did not write, from that line
 * on; else 'parse', 'seq', 'prev', 'hash' or 'missing', the last for lines gone before a file's first line, with a file
 * moved aside) — and, where the break is in a file moved aside, that file's name (`brokenFile`, else null), for a journal
 * that could not be read why it could not be (`brokenCause`: 'folder', 'file' or 'fault', as the journal's check says
 * it; else null), and where in the journal the lines its chain does not vouch for begin (`brokenPlace`, as the journal
 * names a line's place: the page's marks follow it, whatever seq the lines carry; else null), and a last line cut short
 * that its journal's check cut off, which is no break (`torn`: {file, bytes, sha256}, a copy; else null). `levels` are
 * the accounts' levels in their order, each once; with no account, AP 0.
 * @param {{enabled:boolean, partitions?:object[], gauges?:Record<string, object>, heads?:Record<string, {seq:number, h:string}>,
 *   broken?:Record<string, number>, brokenWhy?:Record<string, string>, brokenFile?:Record<string, string>, brokenCause?:Record<string, string>,
 *   brokenPlace?:Record<string, string>, torn?:Record<string, {file:string, bytes:number, sha256:string}>, now:number}} input
 *   on only when `enabled` is `true`
 * @returns {{enabled:boolean, at:number, parts:object[], levels:number[]}}
 */
export function pilotStatus({ enabled, partitions = [], gauges = {}, heads = {}, broken = {}, brokenWhy = {}, brokenFile = {}, brokenCause = {}, brokenPlace = {}, torn = {}, now }) {
  if (enabled !== true) return { enabled: false, at: now, parts: [], levels: [] };
  if (typeof now !== 'number' || !Number.isFinite(now)) throw new TypeError('pilotStatus needs now: the time is the caller\'s to give');
  const parts = partitions.map((p) => {
    const gauge = own(gauges, p.id) ?? restartGauge(now);
    const h = own(heads, p.id)?.h;
    const cut = own(torn, p.id);
    return {
      ...p,
      level: effectiveLevel(gauge),
      lowered: loweredCount(gauge),
      rest: isMap(gauge.rest) ? { ...gauge.rest } : null,
      by: gauge.by,
      at: gauge.at,
      why: gauge.why,
      head8: typeof h === 'string' ? h.slice(0, 8) : null,
      brokenAt: own(broken, p.id) ?? null,
      brokenWhy: own(brokenWhy, p.id) ?? null,
      brokenFile: own(brokenFile, p.id) ?? null,
      brokenCause: own(brokenCause, p.id) ?? null,
      brokenPlace: own(brokenPlace, p.id) ?? null,
      torn: isMap(cut) ? { file: cut.file, bytes: cut.bytes, sha256: cut.sha256 } : null,
    };
  });
  const levels = parts.length > 0 ? [...new Set(parts.map((p) => p.level))] : [0];
  return { enabled: true, at: now, parts, levels };
}
