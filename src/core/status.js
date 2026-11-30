// Where a session stands from the human's point of view.
//   needs_you — it cannot continue without you     working — it is making progress
//   your_turn — it finished a turn; review/respond  idle    — nothing is happening
// `basis` says whether the state was observed (registry, hook, pending question) or inferred from the tail.
import { ASK_TOOLS } from './tools.js';

export const TIMING = { activeMs: 120_000, parkMs: 12 * 3_600_000, blockedMs: 6 * 3_600_000 };

/**
 * @param {object} s session model
 * @param {{now?:number, mtime?:number, registry?:{alive:boolean,status?:string,waitingFor?:string}|null, registryKnown?:boolean,
 *          hook?:{permissionSince?:number|null, endedAt?:number|null}|null, approvals?:number, seenTs?:number|null}} ctx
 */
export function inferStatus(s, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const lastActivity = Math.max(s.lastTs ?? 0, ctx.mtime ?? 0);
  const age = now - lastActivity;
  const out = (state, reason, basis, since = lastActivity) => ({ state, reason, basis, since });

  const asking = [...s.pending.values()].find((p) => p.name in ASK_TOOLS);
  if (asking) return out('needs_you', ASK_TOOLS[asking.name], 'observed', asking.t ?? lastActivity);
  if (ctx.approvals > 0) return out('needs_you', 'approval', 'observed');
  const perm = ctx.hook?.permissionSince;
  if (perm && perm >= (s.lastTs ?? 0)) return out('needs_you', 'permission', 'observed', perm);

  const tailOpen = s.pending.size > 0 || s.last.kind === 'prompt' || s.last.kind === 'tool_result' || (s.last.kind === 'assistant' && s.last.stop === 'tool_use');
  const ended = ctx.hook?.endedAt && ctx.hook.endedAt >= (s.lastTs ?? 0);
  const reg = ctx.registry?.alive ? ctx.registry : null;

  if (reg && !ended) {
    if (reg.status === 'waiting') return out('needs_you', 'waiting', 'observed');
    if (reg.status === 'busy') return out('working', 'busy', 'observed');
    if (reg.status === 'idle') return tailOpen ? out('working', 'recent_activity', 'inferred') : out('your_turn', 'turn_done', 'observed');
  }
  const processGone = ended || (ctx.registryKnown && !reg);
  const basis = processGone ? 'observed' : 'inferred';

  if (tailOpen) {
    if (processGone) return out('idle', 'interrupted', 'observed');
    if (age < TIMING.activeMs) return out('working', 'recent_activity', 'inferred');
    if (s.pending.size > 0 && age < TIMING.blockedMs) return out('needs_you', 'maybe_blocked', 'inferred');
    return out('idle', 'abandoned', 'inferred');
  }
  if (!s.lastTs) return out('idle', 'empty', basis);
  const reviewed = (ctx.seenTs ?? 0) >= s.lastTs;
  if (processGone && reviewed) return out('idle', 'reviewed', 'observed');
  if (age >= TIMING.parkMs) return out('idle', 'parked', basis);
  return out('your_turn', 'turn_done', basis);
}
