// That a person is watching (D90), and that they have seen the policy change: routes for people alone (HUMANS). A pilot's
// beat counts nobody as watching, and it cannot acknowledge a change for a person who has not seen it (D111).
import { HUMANS } from '../auth.js';

export function routes() {
  return [{
    // A tab in view beats; a hidden one says so only with notifications on (D90), and that beat counts as watching only
    // under gate.waitForNotified (Desk.watching). A hidden tab without them is not watching: it says nothing.
    name: 'presence.beat', method: 'POST', path: '/api/presence', scope: 'act', actors: HUMANS, remote: true,
    run: async (ctx) => {
      const body = await ctx.readJson();
      if (body.hidden === true) { if (body.notify === true) ctx.desk.markWatching(ctx.actor, { notified: true }); } else ctx.desk.markWatching(ctx.actor);
      return { status: 200, body: { ok: true } };
    },
  }, {
    name: 'policy.ack', method: 'POST', path: '/api/policy/ack', scope: 'act', actors: HUMANS, remote: true,
    run: async (ctx) => { await ctx.readJson(); ctx.ackPolicy(); return { status: 200, body: { ok: true } }; },
  }];
}
