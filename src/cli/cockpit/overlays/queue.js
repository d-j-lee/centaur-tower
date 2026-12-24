// `p`: what the human left for the focused session (the desk's directives) by when it is delivered — now, at a turn's
// end in the order they would go, held back — each with its status and, for a held one, why in words; then what ended
// lately; then the memos for this session and for every session. Keys act on the selected item, each write behind the
// confirm code (ctx.confirm) and with the revision this window saw, so a change made elsewhere meanwhile is refused (409
// stale) instead of overwritten:
//   t   the next delivery time (지금 → 턴 끝 → 보류)       r   release a held item (a hold that lifts by itself is said, not asked)
//   Del cancel a directive, delete a memo                  c   copy; a directive is then marked copied at the door
//                                                          (not a text with a control character but its line breaks)
//   v   the whole text of the selected item (v again goes back)
//   i m open the editor for a new directive or memo (the window closes)
// There is no reorder: the desk keeps no order to write (seed S21). A row shows an item's first line and how many more
// it has (↵+n, words.js oneLine), and a confirm line names both, so what is confirmed is what was shown; v shows the rest,
// drawn as the screen draws everything (steady()). Where the row is narrow it is the first line that is cut, and then the
// status words before it, never the ↵+n; the confirm line gets its words in parts (ctx.confirm's third argument) so that
// it, too, cuts the quoted text first, then leaves the line count out whole, and keeps what the key does (footer.js
// confirmRow). What the desk restored from disk after a restart is marked restored, and the name a restored record gives
// is not shown as the cockpit's or the page's own.
import { t, tOr } from '../../../../web/js/i18n.js';
import { ago, oneLine } from '../../../../web/js/words.js';
import { SELF_LIFTING } from '../../../core/release.js';
import { waking } from '../../../../web/js/ledger.js';
import { nextWhen, pasteRefusal } from '../commands.js';
import { wrap } from '../../brief.js';
import { aside, cells, fit, steady, whole } from '../../term.js';
import { clip } from '../footer.js';
import { createList, loader, refusal, letter } from './frame.js';

// One whose wake was not confirmed (D93, C25) waits for the human — woken again from the page, queued again or withdrawn
// here as the desk lets any item it has not let go of be (src/store/desk.js EDITABLE) — and is never sent again by itself:
// it stands with the open ones. A woken one (a turn opened, its marker not seen) has gone.
const OPEN = new Set(['pending', 'claimed', 'held', 'draft', 'copied', 'unconfirmed']);
const EDITABLE = new Set(['pending', 'held', 'draft', 'copied', 'unconfirmed']);
/** How many of the items that ended are shown, the latest first. */
const DONE_SHOWN = 8;
const STYLE = { pending: 'cyan', claimed: 'cyan', held: 'yellow', draft: 'dim', copied: 'dim', delivered: 'green', woken: 'cyan', unconfirmed: 'yellow', cancelled: 'dim', failed: 'red', stale: 'yellow', undelivered: 'red' };

const list = (v) => (Array.isArray(v) ? v : []);
const firstLine = (text) => String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
/** How many lines a text has after its first, as oneLine() counts them (the row's ↵+n). */
const moreLines = (text) => { const lines = String(text ?? '').split(/\r?\n/); const at = lines.findIndex((l) => l.trim() !== ''); return at === -1 ? 0 : lines.slice(at + 1).filter((l) => l.trim() !== '').length; };
/** A text named in a confirm line: its first line, short, and how many lines follow it. */
const named = (text) => {
  const cs = [...firstLine(text)];
  const more = moreLines(text);
  return { text: cs.length > 40 ? `${cs.slice(0, 39).join('')}…` : cs.join(''), more: more ? t('ov.q.more', { n: more }) : '' };
};
/**
 * The words of a confirm line about `text`, whole and in parts: what comes before the quoted text (`lead`), the text as
 * named(), what closes the quote with the line count (`keep`, which ends in the line count `more`), and the rest
 * (`tail`). lead + quote + keep + tail is the whole; the line cuts the quote first, then leaves the line count out whole,
 * so what the key does stays (footer.js confirmRow).
 */
function asking(key, text, vars = {}) {
  const n = named(text);
  const [lead, a = ''] = t(key, { ...vars, text: '\u0001', more: `\u0002${n.more}\u0003` }).split('\u0001');
  const [close = '', b = ''] = a.split('\u0002');
  const [more = '', tail = ''] = b.split('\u0003');
  return { text: t(key, { ...vars, ...n }), parts: { lead, quote: n.text, keep: `${close}${more}`, more, tail } };
}
/** The cells a row's pieces take, as the screen draws them. */
const widthOf = (pieces) => pieces.reduce((w, p) => w + cells(steady(String(Array.isArray(p) ? p[1] : p))), 0);
/** The ▶ (or its blank) a selectable row starts with (frame.js createList). */
const GUTTER = 2;
/** The cells of an item's first line a row keeps before the words in front of it are cut. */
const FIRST_MIN = 10;
/**
 * An item's row on a window `cols` wide: the pieces `lead`, its text — the first line and its ↵+n (words.js oneLine) — and
 * the pieces `tail`. The ↵+n shows at every width: what follows the text gives way first, then the first line is cut, down
 * to FIRST_MIN cells, and then the lead's words are cut from their end, so its status word stays longest.
 */
function rowOf(lead, text, cols, { style = '', tail = [] } = {}) {
  const [first, more] = oneLine(text, { style });
  if (!more) return [...lead, first, ...tail];
  const room = Math.max(1, Math.floor(Number(cols) || 80) - 1) - GUTTER - widthOf([more]);
  if (widthOf(lead) + widthOf([first]) <= room) return [...lead, first, more, ...tail];
  const before = clip(lead, Math.max(0, room - Math.min(widthOf([first]), FIRST_MIN)));
  return [...before, [first[0], fit(steady(first[1]), Math.max(1, room - widthOf(before)))], more];
}
/** Who wrote it: a record restored from disk is named as that, never by the name it gives. */
const byOf = (x) => (x.fromDisk ? ` · ${t('ov.q.byRestored')}` : x.by ? ` · ${x.by}` : '');
const restored = (x) => (x.fromDisk ? [['dim', ' · '], ['yellow', t('ov.q.restored')]] : []);
const when = (w) => tOr(`f.when.${w}`, String(w ?? ''));
/**
 * An item's status in words: one a wake waiter holds is waking — the word the composer, the watch, the rail and the
 * ledger say (web/js/ledger.js waking, D46, D93; dir.waking, a status word the refusal's {status} takes) —, every other
 * by its status. Whole or not there wherever the window says it: "깨움(추정)" and "깨움 확인 못 함" cut say that it woke.
 */
const statusWord = (x) => (waking(x?.status, x?.via) ? t('dir.waking') : tOr(`ov.q.st.${x?.status}`, String(x?.status ?? '')));
const endedAt = (d) => d.deliveredAt ?? d.copiedAt ?? d.heldAt ?? d.claimedAt ?? d.queuedAt ?? 0;

export function createQueue(ctx) {
  const sid = ctx.focus();
  const view = createList();
  const pages = createList({ selectable: false });
  let note = null;                       // [style, text]: what the last key did
  let full = null;                       // the item whose whole text is shown (v), or null
  const d = loader(ctx, async () => {
    if (!sid) return null;
    const [detail, mine, all] = await Promise.all([ctx.port.detail(sid), Promise.resolve(ctx.port.memos?.(sid)).catch(() => []), Promise.resolve(ctx.port.memos?.('*')).catch(() => [])]);
    return { detail, memos: { [sid]: list(mine), '*': list(all) } };
  });
  d.load();

  /** The items as rows on a window `cols` wide, each selectable item keyed `d:<id>` or `m:<scope>:<id>`. */
  function itemsOf(now, cols = 80) {
    const ds = list(d.value?.detail?.directives);
    const open = ds.filter((x) => OPEN.has(x.status));
    const groups = [
      ['now', open.filter((x) => x.when === 'now').sort((a, b) => a.queuedAt - b.queuedAt)],
      ['turnEnd', open.filter((x) => x.when === 'turnEnd').sort((a, b) => (a.turnEndAt ?? a.queuedAt) - (b.turnEndAt ?? b.queuedAt) || a.queuedAt - b.queuedAt)],
      ['hold', open.filter((x) => x.when === 'hold').sort((a, b) => a.queuedAt - b.queuedAt)],
    ];
    const rows = [];
    const byId = new Map();
    const heading = (text) => { if (rows.length) rows.push({ pieces: [] }); rows.push({ pieces: [['bold', text]] }); };
    for (const [w, items] of groups) {
      if (!items.length) continue;
      heading(t(`ov.q.g.${w}`));
      for (const x of items) {
        const id = `d:${x.id}`;
        byId.set(id, { kind: 'directive', item: x });
        const why = x.status === 'held' && x.heldWhy ? ` · ${tOr(`f.held.${x.heldWhy}`, t('f.dir.held'))}` : '';
        const lead = [whole(STYLE[x.status] ?? '', statusWord(x)), [STYLE[x.status] ?? '', why], ...restored(x), ['dim', ' · ']];
        rows.push({ id, pieces: rowOf(lead, x.text, cols, { tail: [['dim', `${byOf(x)} · ${ago(Math.max(0, now - (x.queuedAt || now)))}${x.fromDisk ? ` · ${t('f.dir.fromDisk')}` : ''}`]] }) });
      }
    }
    if (!rows.length) rows.push({ pieces: [['dim', t('ov.q.none')]] });
    const done = ds.filter((x) => !OPEN.has(x.status)).sort((a, b) => endedAt(b) - endedAt(a)).slice(0, DONE_SHOWN);
    if (done.length) {
      heading(t('ov.q.g.done'));
      for (const x of done) {
        const id = `d:${x.id}`;
        byId.set(id, { kind: 'directive', item: x });
        const lead = [whole(STYLE[x.status] ?? 'dim', statusWord(x)), ...restored(x), ['dim', ` · ${when(x.when)} · `]];
        rows.push({ id, pieces: rowOf(lead, x.text, cols, { style: 'dim', tail: [['dim', ` · ${ago(Math.max(0, now - endedAt(x)))}`]] }) });
      }
    }
    for (const [scope, key] of [[sid, 'memo'], ['*', 'memoAll']]) {
      const memos = list(d.value?.memos?.[scope]);
      heading(t(`ov.q.g.${key}`));
      if (!memos.length) rows.push({ pieces: [['dim', `  ${t('ov.q.memoNone')}`]] });
      for (const m of memos) {
        const id = `m:${scope}:${m.id}`;
        byId.set(id, { kind: 'memo', scope, item: m });
        rows.push({ id, pieces: rowOf([], m.text, cols, { tail: [...restored(m), ['dim', `${byOf(m)} · ${ago(Math.max(0, now - (m.at || now)))}`]] }) });
      }
    }
    return { rows, byId };
  }

  /** Says what the last key did; `keep`: words of it that are whole or not there (term.js aside()). */
  const say = (style, text, keep = null) => { note = [keep === null ? [style, text] : aside(style, text, keep)]; ctx.redraw?.(); };
  /** Can this cockpit write at all? If not, says why and answers false. */
  function writable() {
    const can = ctx.can?.() ?? { act: false, why: 'read_only' };
    if (can.act) return true;
    say('yellow', tOr(`ck.why.${can.why}.short`, String(can.why ?? '')));
    return false;
  }
  /**
   * Asks the confirm code for `what` (asking()'s words, whole and in parts); once it is typed, `then()` runs as work on its
   * way (cockpit.settle() waits for it, not for the human).
   */
  function afterCode(id, what, then) {
    Promise.resolve(ctx.confirm(id, what.text, what.parts)).then((ok) => { if (ok) return ctx.track?.(then()) ?? then(); return undefined; }, () => {});
  }
  /** Asks the confirm code for `what`, then does `run()`; says what came of it and reads the queue again. */
  function confirmed(id, what, run, done) {
    if (!writable()) return;
    afterCode(id, what, async () => {
      try {
        await run();
        say('green', typeof done === 'function' ? done() : done);
      } catch (err) { say('red', refusal(err)); }
      await d.load();
    });
  }

  function act(ch, k) {
    const { byId } = itemsOf(ctx.now());
    const picked = byId.get(view.selected);
    if (!picked) return false;
    const x = picked.item;
    if (ch === 'c' && pasteRefusal(x.text)) { say('red', pasteRefusal(x.text)); return true; }
    /** Copies the text only: nothing is written at the door. */
    const copyOnly = () => { const ok = ctx.copy?.(x.text) !== false; say(ok ? 'green' : 'red', ok ? t('ov.q.done.copyOnly') : t('ck.copy.failed')); return true; };
    if (picked.kind === 'memo') {
      if (ch === 'c') return copyOnly();
      if (k?.name === 'delete') {
        confirmed('queue.drop', asking('ov.q.do.drop', x.text), () => ctx.port.act.dropMemo(picked.scope, x.id, x.rev), t('ov.q.done.drop'));
        return true;
      }
      return false;
    }
    if (ch === 'c') {
      if (x.status === 'copied' || !EDITABLE.has(x.status)) return copyOnly();
      if (!writable()) return true;
      afterCode('queue.copy', asking('ov.q.do.copy', x.text), async () => {
        if (ctx.copy?.(x.text) === false) { say('red', t('ck.copy.failed')); return; }
        try { await ctx.port.act.copied(sid, x.id, x.rev); say('green', t('ov.q.done.copy')); } catch (err) { say('red', t('ck.copy.unmarked', { why: refusal(err) })); }
        await d.load();
      });
      return true;
    }
    if (ch !== 't' && ch !== 'r' && k?.name !== 'delete') return false;
    if (!EDITABLE.has(x.status)) { say('yellow', t('ov.q.cant.edit', { status: statusWord(x) }), statusWord(x)); return true; }
    if (ch === 't') {
      const next = nextWhen(x.when);
      confirmed('queue.when', asking('ov.q.do.when', x.text, { when: when(next) }), () => ctx.port.act.editDirective(sid, x.id, { when: next, rev: x.rev }), t('ov.q.done.when', { when: when(next) }));
    } else if (ch === 'r') {
      if (x.status !== 'held') say('yellow', t('ov.q.cant.release'));
      else if (SELF_LIFTING.has(x.heldWhy)) say('yellow', t('ov.q.cant.self', { why: tOr(`f.held.${x.heldWhy}`, t('f.dir.held')) }));
      else confirmed('queue.release', asking('ov.q.do.release', x.text), () => ctx.port.act.release(sid, x.id, x.rev), t('ov.q.done.release'));
    } else {
      confirmed('queue.cancel', asking('ov.q.do.cancel', x.text), () => ctx.port.act.cancelDirective(sid, x.id, x.rev), t('ov.q.done.cancel'));
    }
    return true;
  }

  /** The whole text, line by line, each drawn as the screen draws it and wrapped to the window. */
  function fullRows(x, cols) {
    const width = Math.max(8, cols - 3);
    const rows = [];
    for (const line of String(x.text ?? '').split(/\r?\n/)) {
      const shown = steady(line);
      if (!shown.trim()) { rows.push({ pieces: [] }); continue; }
      for (const part of wrap(shown, width, { even: true })) rows.push({ pieces: [['', part]] });
    }
    return rows;
  }

  return {
    title: () => t('key.overlay.queue'),
    render({ cols, rows }) {
      const head = [['bold', t('ov.q.title', { label: ctx.label?.(sid) ?? String(sid ?? '').slice(0, 8) })]];
      if (full) {
        const x = full.item;
        const status = full.kind === 'memo' ? '' : statusWord(x);
        const what = status ? `${status} · ${when(x.when)}` : t('ov.q.full.memo');
        const fullHead = [...head, aside('dim', `  ${t('ov.q.full', { what })}`, status), ...restored(x)];
        return pages.layout({ cols, rows, head: fullHead, body: fullRows(x, cols), keys: t('ov.q.keys.full') });
      }
      let body;
      if (!sid) body = [{ pieces: [['dim', t('ck.noFocus')]] }];
      else if (d.error) body = [{ pieces: [['red', t('ov.failed', { why: refusal(d.error) })]] }];
      else if (!d.loaded) body = [{ pieces: [['dim', t('ov.loading')]] }];
      else body = itemsOf(ctx.now(), cols).rows;
      return view.layout({ cols, rows, head, body, note, keys: t('ov.q.keys') });
    },
    key(k) {
      note = null;
      const ch = letter(k);
      if (full) { if (ch === 'v') { full = null; return true; } return pages.key(k); }
      if (ch === 'v' && d.loaded) {
        const picked = itemsOf(ctx.now()).byId.get(view.selected);
        if (picked) { full = picked; pages.key({ name: 'home' }); return true; }
      }
      if (ch === 'i') { ctx.edit?.('', 'directive'); return true; }
      if (ch === 'm') { ctx.edit?.('', 'memo'); return true; }
      if (d.loaded && act(ch, k)) return true;
      return view.key(k);
    },
    refresh() { if (sid) d.load(); },
  };
}
