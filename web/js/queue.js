// The control queue's rows (D80): each session that needs the human, by its most urgent signal, and one row for the
// sessions of one account that one usage limit stopped together. The briefing draws them (briefing.js) and opens such a
// row to the sessions' own rows. Only the queue folds: a tab's count, the headline and the rack count sessions.
// Imports only ./i18n.js and ./words.js, in the forms the snapshot bundler knows (D10).
import { t, tOr } from './i18n.js';
import { SAME_LIFT_MS, accountNameOf, signalWords } from './words.js';

/** How long after the first of a folded row's stops another may lift and still be in the row: the times words.js reads as one limit's. */
export const FOLD_NEAR_MS = SAME_LIFT_MS;

/** How many sessions a folded row names; the rest are counted. */
const NAMED = 3;

const mostUrgent = (x, y) => y.level - x.level || x.since - y.since;

/** Whether a row is a stop by a usage limit whose kind and time to lift are both known. A stop whose kind or time to lift is not known is not folded. */
const foldable = ({ s, a }) => a.code === 'rate_limited' && Number.isFinite(a.until) && typeof s.rateLimit?.type === 'string' && s.rateLimit.type !== '';

/** The folded row of `group`: rows of one account and one limit, by when they lift. Its key is made of the data, so a queue drawn again keeps it open. */
function foldOf(group) {
  const [first] = group;
  const members = [...group].sort((x, y) => x.since - y.since);
  return {
    fold: true, key: `limit:${first.s.account ?? ''}:${first.s.rateLimit.type}:${first.a.until}`,
    account: first.s.account ?? null, type: first.s.rateLimit.type, until: group[group.length - 1].a.until, since: members[0].since,
    auto: group.every(({ a }) => a.auto === true), level: Math.max(...group.map((row) => row.level)),
    members: members.map(({ s, a }) => ({ s, a })),
  };
}

/**
 * The queue's rows, the most urgent first and then the one waiting longest. A session's row is its first signal of level
 * 1 or more, a request at the gate aside (those sit above the pane). Sessions of one account stopped by the same kind of
 * limit, each lifting within FOLD_NEAR_MS of the first of them to lift, are one row; a session with a more urgent signal
 * is not among them, for that signal is its row.
 * @param {object[]} sessions the overview's rows; `account` only where there are several accounts
 * @returns {({fold:false, key:string, s:object, a:object, level:number, since:number}
 *   | {fold:true, key:string, account:string|null, type:string, until:number, since:number, auto:boolean, level:number, members:{s:object, a:object}[]})[]}
 *   auto: Claude Code goes on by itself in every one of them · members: the longest stopped first
 */
export function queueRows(sessions) {
  const rows = sessions.flatMap((s) => s.attention.filter((a) => a.level >= 1 && a.code !== 'approval').slice(0, 1)
    .map((a) => ({ fold: false, key: s.id + a.code, s, a, level: a.level, since: a.since ?? 0 })));
  const groups = [];
  const last = new Map();        // an account's limit → its last group begun
  for (const row of rows.filter(foldable).sort((x, y) => x.a.until - y.a.until)) {
    const limit = `${row.s.account ?? ''}:${row.s.rateLimit.type}`;
    const group = last.get(limit);
    if (group && row.a.until - group[0].a.until <= FOLD_NEAR_MS) group.push(row);
    else { groups.push([row]); last.set(limit, groups[groups.length - 1]); }
  }
  const folds = groups.filter((group) => group.length > 1);
  const folded = new Set(folds.flat());
  return [...rows.filter((row) => !folded.has(row)), ...folds.map(foldOf)].sort(mostUrgent);
}

/**
 * What a folded row says: how many sessions, their labels, what stopped them until when (the last of them to lift), and
 * whose limit it is — the account's name only where there are several, the limit only where the page has a word for it.
 * @param {{account:string|null, type:string, until:number, auto:boolean, members:{s:object}[]}} row
 * @param {object[]|null|undefined} accounts the overview's `accounts` @param {number} now
 * @returns {{count:string, names:string, what:string, where:string}}
 */
export function foldWords(row, accounts, now) {
  const names = row.members.map(({ s }) => s.label || s.id.slice(0, 8));
  const more = names.length - NAMED;
  const account = (accounts ?? []).find((acc) => acc.id === row.account) ?? null;
  return {
    count: t('brief.limit.n', { n: names.length }),
    names: [...names.slice(0, NAMED), ...(more > 0 ? [t('fleet.more', { n: more })] : [])].join(' · '),
    what: signalWords({ code: 'rate_limited', until: row.until, auto: row.auto }, now),
    where: [accountNameOf(account, accounts), tOr(`acct.window.${row.type}`, '')].filter(Boolean).join(' · '),
  };
}
