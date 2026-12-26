// The words of the refined terminal: each beat src/core/feed.js tells becomes a few lines of pieces for term.js
// paint(), and the index's detail becomes the view the feed reads. What is news is decided in the feed; how a state,
// a time or a person's text is said comes from web/js/words.js, which every surface shares (D46). Every text from a
// transcript is drawn by paint(), which marks its control characters; a person's text is one line (words.oneLine).
import { t, tOr } from '../../web/js/i18n.js';
import { STATE_STYLE, STATE_GLYPH, EVIDENCE_STYLE, clockAt, dur, hhmm, oneLine, signalLabel, signalWords, metaWords, stateWords, wakeGlyph, wakeLabel, wordlessLabel } from '../../web/js/words.js';
import { wrapGroups } from './groups.js';
import { aside, cells, fit, safe, whole } from './term.js';

const INDENT = '        ';
/** The words of each point at which the hook puts a pinned north star into the session, named whole (no prefix built). */
const STAR_WHEN = { compact: 'w.north.compact', resume: 'w.north.resume', every: 'w.north.every' };
/** The rule under a turn that is the human's now, in your turn's colour. */
const YOUR_TURN = () => [[STATE_STYLE.your_turn, `──── ${t('state.your_turn')} ────`]];

/** How many of the calls counted ended with an error, and after them how many did not run ("오류 1", "실행되지 않음 1"): those there are. */
const failedAndNotRun = ({ errors, denied }) => [errors ? t('turn.errors', { n: errors }) : '', denied ? t('turn.notRun', { n: denied }) : ''].filter(Boolean);

/**
 * The work of a phase in one phrase: "탐색 6 · 편집 3 (실행되지 않음 1) (pay.js, refund.js) · 실행 3 (오류 1) · 12초", with the facts
 * `after` it. What failed or did not run stands before the files' names, and the names take what the rest leaves of `room`
 * cells: a narrow row cuts the names first, and no call that was refused, an edit or one after it, reads as done.
 */
function workOf(steps, after, room) {
  const by = new Map();
  for (const s of steps) {
    const g = by.get(s.cls) ?? { count: 0, errors: 0, denied: 0, labels: [], more: 0 };
    g.count += s.count; g.errors += s.errors; g.denied += s.denied ?? 0; g.more += s.more ?? 0;
    for (const l of s.labels ?? []) if (!g.labels.includes(l)) g.labels.push(l);
    by.set(s.cls, g);
  }
  const said = (names) => [...[...by].map(([cls, g]) => {
    const beside = failedAndNotRun(g).join(' · ');
    return `${tOr(`cls.${cls}`, cls)} ${g.count}${beside ? ` (${beside})` : ''}${cls === 'edit' ? names : ''}`;
  }), ...after].filter(Boolean).join(' · ');
  const { labels = [], more = 0 } = by.get('edit') ?? {};
  const left = room - cells(said('')) - 3;      // the names' own " (" and ")"
  if (!labels.length || left < 1) return said('');
  return said(` (${fit(safe(`${labels.slice(0, 3).join(', ')}${labels.length > 3 || more ? ' …' : ''}`), left)})`);
}

const categoryOf = (c) => tOr(`cat.${c}`, c);
/** Text the human wrote, quoted on one line. */
const quoted = (text) => oneLine(text, { max: 200 });
/**
 * "⧉ 워크플로 시작 (추정)": words that end in what they infer ("시작", "started"), and their grade directly after them. A row
 * too narrow for both ends before that last word: no row says it without the grade (term.js aside()).
 */
function inferred(style, words) {
  const grade = t('wd.inferred');
  return aside(style, `${words} ${grade}`, `${words.slice(words.lastIndexOf(' ') + 1)} ${grade}`);
}
const agentName = (a) => [a.type, a.name ? `"${a.name}"` : ''].filter(Boolean).join(' ');

function agentLines(beat, time) {
  const list = beat.agents ?? [];
  const names = (group) => group.map(agentName).join(' · ');
  if (beat.step === 'start') {
    const bg = list.every((a) => a.background);
    // A start is read from the transcript moving, not from a record that says so: it says it is inferred.
    const words = `◇ ${t(bg ? 'f.agent.start.bg' : 'f.agent.start', { n: list.length })}`;
    return [[time, '   ', beat.basis === 'inferred' ? inferred('magenta', words) : ['magenta', words], '  ', names(list)]];
  }
  if (beat.step === 'quiet') {
    return [[time, '   ', inferred('dim', `◇ ${t('f.agent.quiet', { n: list.length })}`), '  ', ['dim', names(list)]]];
  }
  // Nobody can say it runs: never "started" or "running", as a run nobody vouches for is not (runLines).
  if (beat.step === 'unknown') {
    return [[time, '   ', ['yellow', `◇ ${t('f.agent.unknown', { n: list.length })}`], '  ', names(list), ['dim', ` — ${t('f.agent.unknown.why')}`]]];
  }
  const lines = [];
  for (const status of ['completed', 'failed', 'killed']) {
    const group = list.filter((a) => a.status === status);
    if (!group.length) continue;
    const [style, glyph, key] = status === 'completed' ? ['magenta', '◇', 'f.agent.end'] : status === 'failed' ? ['red', '✗', 'f.agent.failed'] : ['yellow', '◇', 'f.agent.killed'];
    const facts = group.length === 1 ? [dur(group[0].ms), group[0].tools ? t('turn.tools', { n: group[0].tools }) : '', ...failedAndNotRun(group[0])].filter(Boolean).join(' · ') : '';
    lines.push([time, '   ', [style, glyph], ' ', [style, t(key, { n: group.length })], '  ', names(group), aside('dim', facts ? `  ${facts}` : '')]);
  }
  return lines;
}

/** "⧉ 워크플로 시작 (추정) · 리뷰  단계 2 · 에이전트 6", "⧉ 리뷰 · Explore 단계 끝  Explore 3/3 · Design 0/3", "⧉ 워크플로 상태 모름 · 야간 — …", "⧉ 워크플로 잃음 · 야간 — …". */
function runLines(beat, time) {
  const label = beat.label ? ` · ${beat.label}` : '';
  const progress = (beat.phases ?? []).map((p) => `${p.name ?? '?'} ${p.done}/${p.total}`).join(' · ');
  const unknown = () => [[time, '   ', ['yellow', `⧉ ${t('f.run.unknown')}`], label, ['dim', ` — ${t('f.run.unknown.why')}`]]];
  if (beat.step === 'start') {
    if (beat.status === 'unknown') return unknown();
    const agents = (beat.phases ?? []).reduce((n, p) => n + p.total, 0);
    const facts = [beat.phases?.length ? t('f.run.phases', { n: beat.phases.length }) : '', agents ? t('f.run.agents', { n: agents }) : ''].filter(Boolean).join(' · ');
    const words = `⧉ ${t('f.run.start')}`;
    return [[time, '   ', beat.basis === 'inferred' ? inferred('magenta', words) : ['magenta', words], label, ['dim', facts ? `  ${facts}` : '']]];
  }
  if (beat.step === 'phase') return [[time, '   ', ['magenta', '⧉'], ` ${beat.label ?? ''} · ${(beat.finished ?? []).join(', ')} ${t('f.run.phase')}`, ['dim', progress ? `  ${progress}` : '']]];
  if (beat.status === 'unknown') return unknown();
  // A run a restart named: over, with no result to come. Its agents were stopped with it, so no phase progress is told.
  if (beat.status === 'lost') return [[time, '   ', ['yellow', `⧉ ${t('f.run.lost')}`], label, ['dim', ` — ${t('f.run.lost.why')}`]]];
  const [style, key] = { completed: ['magenta', 'f.run.completed'], failed: ['red', 'f.run.failed'], killed: ['yellow', 'f.run.killed'] }[beat.status] ?? ['yellow', 'f.run.unknown'];
  return [[time, '   ', [style, `⧉ ${t(key)}`], label, ['dim', progress ? `  ${progress}` : '']]];
}

function directiveLines(beat, time) {
  const when = tOr(`f.when.${beat.when}`, beat.when ?? '');
  const text = [['dim', ' — '], ...quoted(beat.text)];
  const origin = beat.origin && beat.origin !== 'typed' ? ['dim', ` · ${tOr(`f.origin.${beat.origin}`, beat.origin)}`] : '';
  switch (beat.step) {
    case 'queued': return [[time, '   ', ['cyan', `⧗ ${t('f.dir.queued')}`], ['dim', ` (${when})`], origin, ...text]];
    case 'delivered':
      if (beat.via === 'Stop') return [[time, '   ', ['cyan', `⏎ ${t('f.dir.turnEnd')}`], ...text]];
      return [[time, '   ', ['cyan', `→ ${t('f.dir.delivered')}`], ['dim', beat.via ? ` (${tOr(`f.via.${beat.via}`, beat.via)})` : ''], ...text]];
    // A wake (D93): handed to the session's waiter; a turn opened with its marker not yet seen in the record — inferred,
    // never delivered (C25, CHARTER P4), and said so before the words, where no row cuts it off —; or neither seen, and not
    // sent again by itself. Led by the glyph of a turn the tower woke (words.js wakeGlyph).
    case 'waking': return [[time, '   ', ['cyan', `${wakeGlyph('tower')} ${t('f.dir.waking')}`], ...text]];
    case 'woken': return [[time, '   ', ['cyan', `${wakeGlyph('tower')} `], aside('dim', `${t('wd.inferred')} `), ['cyan', t('f.dir.woken')], ...text]];
    // What was not seen is whole or not there: "깨움이 확인되지 않음" and "전달 확인 실패" cut say that it was.
    case 'unconfirmed': return [[time, '   ', aside('yellow', `⚠ ${t('f.dir.unconfirmed')}`, t('f.dir.unconfirmed').split(' · ')[0]), ...text]];
    case 'held': return [[time, '   ', ['yellow', `⏸ ${t('f.dir.held')}${beat.why ? `: ${tOr(`f.held.${beat.why}`, beat.why)}` : ''}`], ...text]];
    case 'draft': return [[time, '   ', ['dim', `✎ ${t('f.dir.draft')} (${when})`], ['yellow', beat.fromDisk ? ` · ${t('f.dir.fromDisk')}` : ''], ...text]];
    case 'stale': return [[time, '   ', ['yellow', `⚠ ${t('f.dir.stale')}`], ...text]];
    case 'undelivered': return [[time, '   ', aside('red', `✗ ${t('f.dir.undelivered')}`, t('f.dir.undelivered')), ...text]];
    case 'failed': return [[time, '   ', ['red', `✗ ${t('f.dir.failed')}`], ...text]];
    default: return [];
  }
}

/** The kind of an answer request (D91), where a gate request names its rule. */
const ANSWER_KIND = { question: 'f.ans.kind.question', plan: 'f.ans.kind.plan', permission: 'f.ans.kind.permission' };
/** The tower's decision on an answer request, applied by the hook (src/core/feed.js tellApprovals `tower`), with its style. */
const ANSWER_DECIDED = { answer: ['green', '✓', 'f.ans.answer'], approve: ['green', '✓', 'f.ans.approve'], allow: ['green', '✓', 'f.ans.allow'],
  reject: ['red', '✗', 'f.ans.reject'], deny: ['red', '✗', 'f.ans.deny'] };

/**
 * A question or a plan nobody watching went to the terminal because no page watched (routes/answer.js watchedFor: only a
 * page counts for those kinds, whoever else watches — an attached cockpit, the console), as the connection sheet says it
 * (cl.away.answer); a permission check, because nobody watched at all (F4). Explicit maps: no key is built.
 */
const UNWATCHED = { question: 'f.ans.unwatched.page', plan: 'f.ans.unwatched.page', permission: 'f.ans.unwatched' };
const UNWATCHED_HEADLESS = { question: 'f.ans.unwatched.page.headless', plan: 'f.ans.unwatched.page.headless' };
/**
 * A withdrawal whose reason is the whole account (explicit): an answer request still waiting when its session's turn or
 * process ended (the desk's note 'ended', ENDED) — the same words in a headless session, where it is not known to have
 * been denied, and never that the terminal asks.
 */
const WITHDRAWN_WHOLE = { ended: 'f.ans.ended' };

/**
 * An answer request's steps (D91): it waits with its kind, the tower's decision once the hook applied it (the human's
 * reason or feedback with a denial or a rejection), answered in the terminal first, sent back, withdrawn by the hook (a
 * question's or a plan's is its own step, src/core/feed.js answerStep) — or settled because its session's turn or process
 * ended first (ENDED) —, expired, or gone to the terminal because nobody watched (no page, for a question or a plan: F4).
 * In a headless session nobody sits at a terminal: a permission check handed back, withdrawn or unanswered there ended as
 * a denial (H8, as the gate's; -p denies what nobody answers), a question or a plan is said so without saying the
 * terminal asks, and one settled as the session went on was settled by Claude Code (K5).
 */
function answerLines(beat, time) {
  const kind = Object.hasOwn(ANSWER_KIND, beat.apKind) ? t(ANSWER_KIND[beat.apKind]) : '';
  const by = beat.by ? ` (${beat.by})` : '';
  const why = ['dim', beat.reason ? ` (${tOr(`f.ap.why.${beat.reason}`, beat.reason)})` : ''];
  const headless = beat.headless === true;
  const deniedHeadless = (because = ['dim', '']) => [time, '   ', ['red', `✗ ${t('flow.ap.withdrawn.headless')}`], because, ['dim', ` · ${kind}`]];
  const permission = beat.apKind === 'permission';
  switch (beat.step) {
    case 'requested': return [[time, ' ', [STATE_STYLE.needs_you, `${STATE_GLYPH.needs_you} ${t('f.ap.requested')} · ${kind}`], ['dim', ' — '], ...oneLine(beat.head, { max: 200 })]];
    case 'tower': {
      if (!Object.hasOwn(ANSWER_DECIDED, beat.decision)) return [];
      const [style, glyph, key] = ANSWER_DECIDED[beat.decision];
      return [[time, '   ', [style, `${glyph} ${t(key)}${by}`], ...(beat.reason ? [['dim', ' — '], ...quoted(beat.reason)] : [])]];
    }
    // Settled before the tower decided as the session went on: in a headless session no terminal answered it — Claude
    // Code settled it before an answer (K5, the page's words: web/js/ledger.js).
    case 'terminal': return [[time, '   ', ['yellow', `⤳ ${t(headless ? 'f.ans.elsewhere.headless' : 'f.ans.terminal')}`], ['dim', ` · ${kind}`]]];
    case 'handback':
      if (headless && permission) return [deniedHeadless()];
      return [[time, '   ', ['yellow', `⤳ ${t(headless ? 'f.ans.handback.headless' : 'f.ans.handback')}${by}`], ['dim', ` · ${kind}`]]];
    case 'withdrawn':
    case 'askWithdrawn': {
      if (Object.hasOwn(WITHDRAWN_WHOLE, beat.reason ?? '')) return [[time, '   ', ['yellow', `⤳ ${t(WITHDRAWN_WHOLE[beat.reason])}`], ['dim', ` · ${kind}`]]];
      if (headless && permission) return [deniedHeadless(why)];
      // The words already say the hook stopped waiting: a timeout is not said again (F5).
      const because = beat.reason === 'timeout' ? ['dim', ''] : why;
      return [[time, '   ', ['yellow', `⤳ ${t(headless ? 'f.ans.withdrawn.headless' : 'f.ans.withdrawn')}`], because, ['dim', ` · ${kind}`]]];
    }
    // The hook never withdrew it: in a headless session it ended with no terminal to ask, whether as a denial not known —
    // the gate's expired words.
    case 'expired': return [[time, '   ', ['yellow', `⤳ ${t(headless ? 'f.ap.expired.headless' : 'f.ap.expired')}`], ['dim', ` · ${kind}`]]];
    case 'unwatched': {
      if (headless && permission) return [deniedHeadless(['dim', ` (${t('f.ap.why.unwatched')})`])];
      const words = headless ? UNWATCHED_HEADLESS[beat.apKind] ?? 'f.ans.unwatched.headless' : UNWATCHED[beat.apKind] ?? 'f.ans.unwatched';
      return [[time, '   ', ['yellow', `⤳ ${t(words)}`], ['dim', ` · ${kind}`]]];
    }
    // The human's stop of the turn denied it (D85, C4): nobody read the card to deny it.
    case 'stopped': return [[time, '   ', ['red', `■ ${t('f.ap.stopped')}`], ['dim', ` · ${kind}`]]];
    default: return [];
  }
}

/**
 * How a call its person allowed ended (src/core/outcome.js callOutcome): the whole call, never that a command in it
 * worked. Explicit maps: no key is built.
 */
const CAME = { notRun: 'f.came.notRun', cut: 'f.came.cut', failed: 'f.came.failed', ended: 'f.came.ended' };
/** …and a call they denied that ran all the same. */
const CAME_ANYWAY = { failed: 'f.came.ran.failed', ended: 'f.came.ran.ended' };
/** The words that carry the exit code, where the record said one. */
const CAME_EXIT = { 'f.came.failed': 'f.came.failed.exit', 'f.came.ran.failed': 'f.came.ran.failed.exit' };
/** The words of an allowed call's end that a row cut inside them would turn round: "실행되…" reads as run, "ended…" as ended well. */
const CAME_KEEP = { notRun: 'flow.came.notRun', failed: 'f.came.failed.words' };

/**
 * "↳ 허용한 호출이 끝남(오류 기록 없음) · 걸린 규칙 force-push": how the call of a decided request ended (src/core/feed.js
 * tellCame), then its rule, or the kind of an answer request. A denied call that ran is the alarm's red. A row too narrow
 * for it ends before the parentheses, never inside them (term.js aside()), and says that a call failed whole or not at all.
 * A call found by its text says so first, where no row cuts it off: "↳ (추정) 허용한 호출이 …".
 */
function cameLines(beat, time) {
  const { what, exit, basis } = beat.came ?? {};
  const ran = beat.step === 'ran';
  const words = ran ? CAME_ANYWAY : CAME;
  if (!Object.hasOwn(words, what)) return [];
  const key = words[what];
  const said = Number.isInteger(exit) && Object.hasOwn(CAME_EXIT, key) ? t(CAME_EXIT[key], { n: exit }) : t(key);
  const of = beat.rule ? t('f.came.rule', { rule: beat.rule }) : Object.hasOwn(ANSWER_KIND, beat.apKind) ? t(ANSWER_KIND[beat.apKind]) : '';
  const line = `↳ ${basis === 'inferred' ? t('f.came.inferred', { came: said }) : said}`;
  const keep = !ran && Object.hasOwn(CAME_KEEP, what) ? t(CAME_KEEP[what]) : '';
  return [[time, '   ', aside(ran ? 'red' : 'dim', line, keep), ['dim', of ? ` · ${of}` : '']]];
}

function approvalLines(beat, time) {
  if (beat.step === 'came' || beat.step === 'ran') return cameLines(beat, time);
  if (Object.hasOwn(ANSWER_KIND, beat.apKind)) return answerLines(beat, time);
  const rule = beat.rule ? ` · ${beat.rule}` : '';
  const by = beat.by ? ` (${beat.by})` : '';
  switch (beat.step) {
    case 'requested': return [[time, ' ', [STATE_STYLE.needs_you, `${STATE_GLYPH.needs_you} ${t('f.ap.requested')}${rule}`], ['dim', ' — '], beat.head ?? '']];
    case 'allowed': return [[time, '   ', ['green', `✓ ${t('f.ap.allowed')}${rule}${by}`]]];
    case 'denied': return [[time, '   ', ['red', `✗ ${t('f.ap.denied')}${rule}${by}`], ...(beat.reason ? [['dim', ' — '], ...quoted(beat.reason)] : [])]];
    // A headless session (claude -p) had no terminal to ask: its request handed back ended as a denial, as the page's
    // ledger says it (H8, web/js/flow.js ledgerOutcome).
    case 'withdrawn': return [[time, '   ', beat.headless === true ? ['red', `✗ ${t('flow.ap.withdrawn.headless')}`] : ['yellow', `⤳ ${t('f.ap.withdrawn')}`],
      ['dim', `${beat.reason ? ` (${tOr(`f.ap.why.${beat.reason}`, beat.reason)})` : ''}${rule}`]]];
    // The human's stop of the turn denied it (D85): nobody read the card to deny it.
    case 'stopped': return [[time, '   ', ['red', `■ ${t('f.ap.stopped')}`], ['dim', rule]]];
    case 'passed': return [[time, '   ', ['yellow', `⤳ ${t('f.ap.passed')}`], ['dim', `${beat.reason ? ` (${tOr(`f.ap.why.${beat.reason}`, beat.reason)})` : ''}${rule}`]]];
    // One that expired in a headless session ended with no terminal to ask — whether as a denial is not known — as the
    // cockpit's away recap counts it (ck.away.ended) and the band names it (pg.gaveBack.h.headlessEnded): never handed on.
    case 'expired': return [[time, '   ', ['yellow', `⤳ ${t(beat.headless === true ? 'f.ap.expired.headless' : 'f.ap.expired')}`], ['dim', rule]]];
    default: return [];
  }
}

/**
 * The words of each of a stop's steps (src/core/feed.js tellStop, D85), with their style: not reaching the session is the
 * alarm; asked, taken and stopped are news, not warnings.
 */
const STOP_WORDS = {
  requested: ['yellow', 'f.stop.requested'], agent: ['yellow', 'f.stop.agent'], applied: ['yellow', 'f.stop.applied'], stopped: ['', 'f.stop.stopped'],
  first: ['dim', 'f.stop.first'], agentFirst: ['dim', 'f.stop.agentFirst'], failed: ['red', 'f.stop.failed'], unconfirmed: ['yellow', 'f.stop.unconfirmed'], cancelled: ['dim', 'f.stop.cancelled'],
  expired: ['yellow', 'f.stop.expired'], agentExpired: ['yellow', 'f.stop.agentExpired'], deniedExpired: ['yellow', 'f.stop.deniedExpired'], unreached: ['red', 'f.stop.unreached'],
};

/**
 * A step's words for a line with no room for its whole sentence, so the watch at 80 columns — one session followed, or
 * several with their 17-cell tag before each line — still says whole what became of the stop instead of cutting it off
 * before it (D85, D46): not reaching the session keeps what to do — Esc in its terminal — in the cockpit's row C words
 * (stop.unreached.row, src/cli/cockpit/footer.js: the same fact); the others keep their outcome — taken by a subagent, the
 * turn ended without it, the tower no longer waits (after a subagent took it, or after it denied the waiting request),
 * withdrawn, not confirmed. A step whose sentence fits there in both languages needs none.
 */
const STOP_NARROW = {
  unreached: 'stop.unreached.row', agent: 'f.stop.agent.short', agentFirst: 'f.stop.agentFirst.short', unconfirmed: 'f.stop.unconfirmed.short',
  expired: 'f.stop.expired.short', agentExpired: 'f.stop.agentExpired.short', deniedExpired: 'f.stop.deniedExpired.short',
};

/** "■ 훅이 멈춤을 받아 감 · 도구 호출 전": a stop's step, with the hook point a hook took it at. */
function stopLines(beat, time, width = Infinity) {
  const words = Object.hasOwn(STOP_WORDS, beat.step) ? STOP_WORDS[beat.step] : null;
  if (!words) return [];
  const [style, key] = words;
  const via = beat.step === 'applied' && beat.via ? ['dim', ` · ${tOr(`f.via.${beat.via}`, beat.via)}`] : '';
  const said = t(key);
  const narrow = Object.hasOwn(STOP_NARROW, beat.step) && cells(time[1]) + 3 + cells(said) > width;
  return [[time, '   ', [style, narrow ? t(STOP_NARROW[beat.step]) : said], via]];
}

/** What the away recap says, in order (fleet.js awayDigest's counts). */
const AWAY = ['waiting', 'reports', 'withdrawn', 'denied', 'ended', 'asks', 'asksEnded', 'gone', 'passed', 'agentsEnded', 'agentsFailed', 'delivered', 'woken', 'unconfirmed', 'held', 'health'];
/** The style each count's words take: who waited carries needs you's ⚑, what came back your turn's ◆ (D78). */
const AWAY_STYLE = { waiting: STATE_STYLE.needs_you, reports: STATE_STYLE.your_turn };

/**
 * The cockpit's recap when the human is back after `ms` away: a head row, then the counts of `digest` that are not 0
 * (each in its style, joined by dim dots), or a quiet row. A narrow row leaves out a count whole: cut inside its words, a
 * wake would be counted without its grade.
 * @param {Record<string, number>} digest awayDigest's counts @param {number} ms
 * @returns {Array<Array<[string, string]>>} rows of pieces
 */
export function awayRows(digest, ms) {
  const items = AWAY.filter((k) => digest[k] > 0).map((k) => whole(AWAY_STYLE[k] ?? '', t(`ck.away.${k}`, { n: digest[k] })));
  const head = [['bold', t('ck.away', { t: dur(ms) })]];
  if (!items.length) return [head, [['dim', t('ck.away.quiet')]]];
  return [head, [['', '   '], ...items.flatMap((p, i) => (i ? [['dim', ' · '], p] : [p]))]];
}

/**
 * The lines of one beat, each a list of pieces for paint(). Words come from the interface's strings.
 * @param {object} beat one of observe()'s or recap()'s beats; a `hello` may carry the session's `meta` (its row's), which
 *   a line under it says in metaWords' words
 * @param {{tag?:(string|[string,string])[], width?:number}} [opts] tag: pieces every line starts with (which session, when
 *   several are followed) · width: the cells a line has after its tag, where words of several groups wrap whole
 * @returns {(string|[string,string])[][]}
 */
export function linesOf(beat, { tag = null, width = Infinity } = {}) {
  const lines = beatLines(beat, width);
  return tag ? lines.map((pieces) => [...tag, ...pieces]) : lines;
}

/** An assisting session's answer that came back: ready to read with b, or why there is none. */
function assistLines(beat, time) {
  const kind = tOr(`as.kind.${beat.of}`, String(beat.of ?? ''));
  if (beat.step === 'failed') {
    const why = tOr(`as.err.${beat.error}`, String(beat.error ?? ''));
    return [[time, ' ', ['red', `✦ ${t('ov.assist.failed', { kind, why })}`]]];
  }
  // An answer to read is the human's move, as a report is: in your turn's colour.
  return [[time, ' ', [STATE_STYLE.your_turn, `✦ ${t('ov.assist.ready', { kind })}`]]];
}

function beatLines(beat, width = Infinity) {
  const time = ['dim', hhmm(beat.ts)];
  switch (beat.kind) {
    case 'assist': return assistLines(beat, time);
    case 'hello': {
      // The session's facts (D46: metaWords): its pull request, its worktree, the effort, the Claude Code that wrote it —
      // on the line under the head, which then leaves out where the session is when those facts say it: a worktree's name
      // (its folder, the project here) and its branch are said once, in metaWords' words (⑂ledger feat/close-books), as
      // the deck's head leaves out of its facts the worktree its name says.
      const meta = metaWords(beat.meta ?? null);
      const said = (meta ?? []).map((p) => p[1]).join('').split(/\s+/);
      const head = [['bold', `━━ ${beat.label ?? beat.title ?? beat.sid.slice(0, 8)}`]];
      const where = [beat.project && !said.includes(`⑂${beat.project}`) ? beat.project : null,
        beat.branch && !said.includes(beat.branch) ? beat.branch : null].filter(Boolean).join(' · ');
      if (where) head.push(['dim', `  ${where}`]);
      // The state is whole or not there: a guessed one says so, as the live line does, and no narrow row says it without that.
      head.push(['dim', ' · '], whole(STATE_STYLE[beat.state] ?? '', stateWords(beat.state, beat.basis)));
      const lines = [head];
      // The north star is told when it is more than the label: a pin, or an intention restated since.
      const label = String(beat.label ?? beat.title ?? '').replace(/…$/, '');
      const north = String(beat.northStar ?? '').replace(/…$/, '');
      if (north && !north.startsWith(label) && !label.startsWith(north)) lines.push([['dim', `   ${t('deck.north')}  `], ...oneLine(beat.northStar, { style: 'dim' })]);
      if (meta) lines.push(...wrapGroups(meta, Math.max(20, width), { first: [['', '   ']], indent: '   ' }));
      return lines;
    }
    case 'turn':
      if (beat.continued) return [[time, ['dim', ` ▍${t('turn.continued')}`]]];
      // A turn nobody typed leads with the glyph of what woke it (WAKE_GLYPH) and says it in the words of every surface
      // (wakeLabel: a background task's by how it ended), as the flow window and the page do.
      if (!beat.human) return [[time, ['dim', ` ▍${wakeGlyph(beat.wake)} ${wakeLabel(beat) ?? beat.prompt ?? ''}`]]];
      return [[time, ' ', ['bold', `▍${t('w.you')}`], '  ', ...(beat.prompt ? oneLine(beat.prompt, { style: 'bold' }) : [['dim', wordlessLabel(beat)]])]];
    case 'phase':
      if (beat.src === 'steer' || beat.src === 'directive') {
        const who = beat.src === 'steer' ? t('w.steer') : t('f.directive');
        return [[time, ' ', ['bold', `▍${who}`], '  ', ...oneLine(beat.text ?? beat.title ?? '', { style: 'bold' })]];
      }
      if (beat.src === 'compact') return [[time, ['dim', `   ⋯ ${beat.preTokens ? t('phase.compact', { n: beat.preTokens.toLocaleString() }) : t('phase.compact.plain')}`]]];
      return [[time, '   ', ['cyan', '▸'], ' ', beat.title ?? '']];
    case 'done': {
      const quiet = [];
      if (beat.quiet?.masked) quiet.push(t('f.quiet.masked', { n: beat.quiet.masked }));
      if (beat.quiet?.elsewhere) quiet.push(t('f.quiet.elsewhere', { n: beat.quiet.elsewhere }));
      const after = [...quiet, dur(beat.ms), beat.times ? t('f.times', { n: beat.times }) : ''];
      return [[aside('dim', `${INDENT}${workOf(beat.steps, after, width - INDENT.length)}`)]];
    }
    case 'skipped':
      return [[['dim', `   … ${t('w.skipped', { n: beat.n })}`]]];
    case 'wake': {
      // A small turn nobody typed, folded into one line: what woke it in the words a turn told in full is led with (and
      // every other surface says it with), then its report's head and how long it took.
      const took = dur(beat.ms);
      const lines = [[time, ['dim', ` ${wakeGlyph(beat.wake)} ${wakeLabel(beat) ?? t('turn.wake.other')}`], beat.report ? '  ' : '', beat.report ?? '', ['dim', took ? `  ${took}` : '']]];
      // A folded turn that handed the turn back says so as an end does: the turn is the human's now.
      if (beat.yourTurn) lines.push(YOUR_TURN());
      return lines;
    }
    case 'check': {
      const what = categoryOf(beat.category);
      const who = beat.agent ? `${t('w.agent')} · ` : '';
      const took = dur(beat.ms);
      if (beat.elsewhere) return [[time, ['dim', `   · ${who}${what} (${t('w.elsewhere')})  ${beat.cmd}`]]];
      const cmd = beat.cmd + (beat.more ? ' …' : '');
      // A check whose exit status was hidden (a pipe, `|| true`) proved nothing: told only with --checks all, and quietly.
      if (beat.outcome !== 'pass' && beat.outcome !== 'fail') return [[time, ['dim', `   · ${who}${t('w.masked', { what })}  ${cmd}`]]];
      const [style, glyph, label] = beat.outcome === 'pass' ? ['green', '✓', t('w.pass', { what })] : ['red', '✗', t('w.fail', { what })];
      return [[time, '   ', [style, glyph], ' ', [style, `${who}${label}`], '  ', cmd, ['dim', took ? `  ${took}` : '']]];
    }
    case 'agent': return agentLines(beat, time);
    case 'run': return runLines(beat, time);
    case 'directive': return directiveLines(beat, time);
    case 'approval': return approvalLines(beat, time);
    case 'stop': return stopLines(beat, time, width);
    // The pinned goal went into the session: said once, quietly, with the point it went in at.
    case 'north': return Object.hasOwn(STAR_WHEN, beat.trigger) ? [[time, '   ', ['dim', t('w.north.sent', { when: t(STAR_WHEN[beat.trigger]) })]]] : [];
    case 'signal': {
      if (beat.needsYou) {
        const words = `${t('state.needs_you')} · ${tOr(`sig.${beat.code}`, beat.code)}`;
        const said = `${STATE_GLYPH.needs_you} ${words}`;
        // A wait inferred from a call that does not end says so at its end ("응답 없음(추정)"): whole, or not there.
        return [[time, ' ', beat.code === 'maybe_blocked' ? aside(STATE_STYLE.needs_you, said, words) : [STATE_STYLE.needs_you, said], ['yellow', beat.text ? ` — ${beat.text}` : '']]];
      }
      // In its level's colour, as every surface draws a signal (signalLabel): a warning is no state's colour, the alarm red.
      const [[style, label]] = signalLabel(beat.code, beat.n ?? '', beat.level >= 2 ? 2 : 1);
      return [[time, ' ', [style, `⚠ ${label}`], beat.text ? ` — ${beat.text}` : '']];
    }
    case 'end': {
      const lines = [];
      // A turn a usage limit stopped is told as a failed one is, with the time the limit lifts (placed by the turn's end),
      // and that Claude Code continues on its own then where it is expected to (D87). One whose limit lifted with nobody
      // continuing it is the human's to prompt again: said so, at the level a failed turn was told. The ◆ is your
      // turn's, in its colour; how the turn ended keeps the colour of its words beside it.
      const glyph = [STATE_STYLE.your_turn, STATE_GLYPH.your_turn];
      // That it continues on its own is an estimate, and says so at its end: whole, or not there.
      const auto = beat.auto === true && clockAt(beat.until, beat.ts) ? ` ${t('sig.rate_limited.auto', { at: clockAt(beat.until, beat.ts) })}` : null;
      const limit = auto ? aside('red', auto, auto.slice(auto.indexOf(' · ') + 1)) : ['red', ` ${signalWords({ code: 'rate_limited', until: beat.until }, beat.ts)}`];
      const head = beat.state === 'interrupted' ? [glyph, ['yellow', ` ${t('turn.state.interrupted')}`]]
        : beat.failed ? [glyph, ['red', ` ${t('w.failed')}`]]
          : beat.lifted === true ? [glyph, ['red', ` ${signalWords({ code: 'limit_lifted' }, beat.ts)}`]]
            : beat.until !== undefined ? [glyph, limit]
              : beat.report ? [[STATE_STYLE.your_turn, `${STATE_GLYPH.your_turn} ${t('w.report')}`]] : null;
      // A turn that left no text is not named a report: that it left none is all its line says.
      lines.push(head ? [time, ' ', ...head, '  ', beat.report ?? ['dim', t('w.noReport')]] : [time, ' ', glyph, ['dim', ` ${t('w.noReport')}`]]);
      const facts = [];
      const st = beat.stats ?? {};
      if (st.files) facts.push(t('turn.files', { n: st.files }));
      if (st.tools) facts.push(t('turn.tools', { n: st.tools }));
      facts.push(...failedAndNotRun(st));
      if (beat.ms) facts.push(dur(beat.ms));
      const ev = beat.evidence;
      const line = [['dim', INDENT]];
      if (ev && ev.state !== 'na') {
        line.push([EVIDENCE_STYLE[ev.state] ?? '', tOr(`ev.${ev.state}`, ev.state)]);
        if (ev.last && ev.state !== 'none') line.push(['dim', ` (${categoryOf(ev.last.category)}: ${ev.last.cmd})`]);
        if ((ev.state === 'stale' || ev.state === 'none') && ev.editsAfter) line.push(['dim', ` · ${t('ev.editsAfter', { n: ev.editsAfter })}`]);
        if (facts.length) line.push(['dim', ' · ']);
      } else if (ev?.last?.outcome === 'fail') {
        // Nothing changed, so there is nothing to verify — but the last check failed, and that is worth a look.
        line.push(['red', t('f.failedNoChange')], ['dim', ` (${categoryOf(ev.last.category)}: ${ev.last.cmd})`]);
        if (facts.length) line.push(['dim', ' · ']);
      }
      if (facts.length) line.push(aside('dim', facts.join(' · ')));
      if (line.length > 1) lines.push(line);
      if (beat.yourTurn) lines.push(YOUR_TURN());
      return lines;
    }
    default:
      return [];
  }
}

/** One line of the index's, an object: a list or a word is none. */
const isLine = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The view feed.js reads, from what the index's detail() returns. Fields a later layer adds (jobs, the desk's directive
 * fields, decided approvals, the registry's name source, the desk's stop) pass through when they are there and are absent
 * otherwise.
 * The session's commands come as shell.js judged them (`mutating`): what lets a wake turn that only read fold into a line.
 */
export function viewOf(d) {
  return {
    id: d.id, title: d.title, project: d.project, branch: d.branch, northStar: d.northStar, status: d.status, attention: d.attention,
    story: d.story, evidence: d.evidenceDetail, activity: d.activity, context: d.context,
    agents: d.agents, jobs: d.jobs, directives: d.directives, approvals: d.approvals, approvalsDecided: d.approvalsDecided, commands: d.commands,
    name: d.name ?? null, nameSource: d.nameSource ?? null, mode: d.mode ?? null, lastPromptTs: d.lastPromptTs ?? null, hooked: d.hooked ?? null,
    label: d.label ?? null,
    // Nobody sits at a headless session (D63): its requests handed back ended as denials (H8). The desk's last stop of
    // the session (D85): its steps are told.
    headless: d.headless === true, stop: d.stop ?? null,
    // The hook's last Answered line, as the index's detail carries it ({n, id, kind, outcome, ts}, D91): an answer request
    // that went to the terminal because nobody watched the tower has no record on the desk, and only this says so.
    answered: isLine(d.hook?.lastAnswered) ? d.hook.lastAnswered : null,
    // The hook's last NorthStar line, as the index's detail carries it ({n, trigger, ts}): the pinned goal went into the session.
    northStarSent: isLine(d.hook?.lastNorthStar) ? d.hook.lastNorthStar : null,
  };
}

/**
 * Whether a view holds a subagent whose state the clock alone can change: one at work by its own transcript, which turns
 * quiet once that transcript has not moved for a while (src/store/index.js agentState) — no record says it, so no row
 * does. One with no transcript of its own (a foreground call with no result yet, a background one whose file is not
 * there) stays at work until the parent's transcript says otherwise, and that is a change its row tells: reading it again
 * for the clock would never end. The cockpit and the watch read such a view again every few seconds for this alone.
 * @param {{agents?:object[]}|null} view viewOf()'s
 */
export const clockMovesAgents = (view) => (Array.isArray(view?.agents) ? view.agents : []).some((a) => a?.status === 'running' && a?.hasTranscript === true);
