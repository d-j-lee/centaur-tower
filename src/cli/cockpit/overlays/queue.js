// `p`: what the human left for the focused session (the desk's directives) by when it is delivered — now, at a turn's
// end in the order they would go, held back — each with its status and, for a held one, why in words; then what ended
// lately; then the memos for this session and for every session. Keys act on the selected item, each write behind the
// confirm code (ctx.confirm) and with the revision this window saw, so a change made elsewhere meanwhile is refused (409
// stale) instead of overwritten:
//   t   the next delivery time (지금 → 턴 끝 → 보류)       r   release a held item (a hold that lifts by itself is said, not asked)
//   Del cancel a directive, delete a memo                  c   copy; a directive is then marked copied at the door
//   i m open the editor for a new directive or memo (the window closes)
import { t, tOr } from '../../../../web/js/i18n.js';
import { ago } from '../../../../web/js/words.js';
import { SELF_LIFTING } from '../../../core/release.js';
import { nextWhen } from '../commands.js';
import { createList, loader, refusal, letter } from './frame.js';

const OPEN = new Set(['pending', 'claimed', 'held', 'draft', 'copied']);
const EDITABLE = new Set(['pending', 'held', 'draft', 'copied']);
/** How many of the items that ended are shown, the latest first. */
const DONE_SHOWN = 8;
const STYLE = { pending: 'cyan', claimed: 'cyan', held: 'yellow', draft: 'dim', copied: 'dim', delivered: 'green', cancelled: 'dim', failed: 'red', stale: 'yellow', undelivered: 'red' };

const list = (v) => (Array.isArray(v) ? v : []);
const firstLine = (text) => String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
/** A text named in a confirm line: its first line, short. */
const named = (text) => { const cs = [...firstLine(text)]; return cs.length > 40 ? `${cs.slice(0, 39).join('')}…` : cs.join(''); };
const when = (w) => tOr(`f.when.${w}`, String(w ?? ''));
const statusWord = (s) => tOr(`ov.q.st.${s}`, String(s ?? ''));
const endedAt = (d) => d.deliveredAt ?? d.copiedAt ?? d.heldAt ?? d.claimedAt ?? d.queuedAt ?? 0;

export function createQueue(ctx) {
  const sid = ctx.focus();
  const view = createList();
  let note = null;                       // [style, text]: what the last key did
  const d = loader(ctx, async () => {
    if (!sid) return null;
    const [detail, mine, all] = await Promise.all([ctx.port.detail(sid), Promise.resolve(ctx.port.memos?.(sid)).catch(() => []), Promise.resolve(ctx.port.memos?.('*')).catch(() => [])]);
    return { detail, memos: { [sid]: list(mine), '*': list(all) } };
  });
  d.load();

  /** The items as rows, each selectable item keyed `d:<id>` or `m:<scope>:<id>`. */
  function itemsOf(now) {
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
        rows.push({ id, pieces: [[STYLE[x.status] ?? '', `${statusWord(x.status)}${why}`], ['dim', ' · '], ['', firstLine(x.text)],
          ['dim', `${x.by ? ` · ${x.by}` : ''} · ${ago(Math.max(0, now - (x.queuedAt || now)))}${x.fromDisk ? ` · ${t('f.dir.fromDisk')}` : ''}`]] });
      }
    }
    if (!rows.length) rows.push({ pieces: [['dim', t('ov.q.none')]] });
    const done = ds.filter((x) => !OPEN.has(x.status)).sort((a, b) => endedAt(b) - endedAt(a)).slice(0, DONE_SHOWN);
    if (done.length) {
      heading(t('ov.q.g.done'));
      for (const x of done) {
        const id = `d:${x.id}`;
        byId.set(id, { kind: 'directive', item: x });
        rows.push({ id, pieces: [[STYLE[x.status] ?? 'dim', statusWord(x.status)], ['dim', ` · ${when(x.when)} · `], ['dim', firstLine(x.text)], ['dim', ` · ${ago(Math.max(0, now - endedAt(x)))}`]] });
      }
    }
    for (const [scope, key] of [[sid, 'memo'], ['*', 'memoAll']]) {
      const memos = list(d.value?.memos?.[scope]);
      heading(t(`ov.q.g.${key}`));
      if (!memos.length) rows.push({ pieces: [['dim', `  ${t('ov.q.memoNone')}`]] });
      for (const m of memos) {
        const id = `m:${scope}:${m.id}`;
        byId.set(id, { kind: 'memo', scope, item: m });
        rows.push({ id, pieces: [['', firstLine(m.text)], ['dim', `${m.by ? ` · ${m.by}` : ''} · ${ago(Math.max(0, now - (m.at || now)))}`]] });
      }
    }
    return { rows, byId };
  }

  const say = (style, text) => { note = [[style, text]]; ctx.redraw?.(); };
  /** Can this cockpit write at all? If not, says why and answers false. */
  function writable() {
    const can = ctx.can?.() ?? { act: false, why: 'read_only' };
    if (can.act) return true;
    say('yellow', tOr(`ck.why.${can.why}.short`, String(can.why ?? '')));
    return false;
  }
  /**
   * Asks the confirm code for `what`; once it is typed, `then()` runs as work on its way (cockpit.settle() waits for it,
   * not for the human).
   */
  function afterCode(id, what, then) {
    Promise.resolve(ctx.confirm(id, what)).then((ok) => { if (ok) return ctx.track?.(then()) ?? then(); return undefined; }, () => {});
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
    /** Copies the text only: nothing is written at the door. */
    const copyOnly = () => { const ok = ctx.copy?.(x.text) !== false; say(ok ? 'green' : 'red', ok ? t('ov.q.done.copyOnly') : t('ck.copy.failed')); return true; };
    if (picked.kind === 'memo') {
      if (ch === 'c') return copyOnly();
      if (k?.name === 'delete') {
        confirmed('queue.drop', t('ov.q.do.drop', { text: named(x.text) }), () => ctx.port.act.dropMemo(picked.scope, x.id, x.rev), t('ov.q.done.drop'));
        return true;
      }
      return false;
    }
    if (ch === 'c') {
      if (x.status === 'copied' || !EDITABLE.has(x.status)) return copyOnly();
      if (!writable()) return true;
      afterCode('queue.copy', t('ov.q.do.copy', { text: named(x.text) }), async () => {
        if (ctx.copy?.(x.text) === false) { say('red', t('ck.copy.failed')); return; }
        try { await ctx.port.act.copied(sid, x.id, x.rev); say('green', t('ov.q.done.copy')); } catch (err) { say('red', t('ck.copy.unmarked', { why: refusal(err) })); }
        await d.load();
      });
      return true;
    }
    if (ch !== 't' && ch !== 'r' && k?.name !== 'delete') return false;
    if (!EDITABLE.has(x.status)) { say('yellow', t('ov.q.cant.edit', { status: statusWord(x.status) })); return true; }
    if (ch === 't') {
      const next = nextWhen(x.when);
      confirmed('queue.when', t('ov.q.do.when', { text: named(x.text), when: when(next) }), () => ctx.port.act.editDirective(sid, x.id, { when: next, rev: x.rev }), t('ov.q.done.when', { when: when(next) }));
    } else if (ch === 'r') {
      if (x.status !== 'held') say('yellow', t('ov.q.cant.release'));
      else if (SELF_LIFTING.has(x.heldWhy)) say('yellow', t('ov.q.cant.self', { why: tOr(`f.held.${x.heldWhy}`, t('f.dir.held')) }));
      else confirmed('queue.release', t('ov.q.do.release', { text: named(x.text) }), () => ctx.port.act.release(sid, x.id, x.rev), t('ov.q.done.release'));
    } else {
      confirmed('queue.cancel', t('ov.q.do.cancel', { text: named(x.text) }), () => ctx.port.act.cancelDirective(sid, x.id, x.rev), t('ov.q.done.cancel'));
    }
    return true;
  }

  return {
    title: () => t('key.overlay.queue'),
    render({ cols, rows }) {
      const head = [['bold', t('ov.q.title', { label: ctx.label?.(sid) ?? String(sid ?? '').slice(0, 8) })]];
      let body;
      if (!sid) body = [{ pieces: [['dim', t('ck.noFocus')]] }];
      else if (d.error) body = [{ pieces: [['red', t('ov.failed', { why: refusal(d.error) })]] }];
      else if (!d.loaded) body = [{ pieces: [['dim', t('ov.loading')]] }];
      else body = itemsOf(ctx.now()).rows;
      return view.layout({ cols, rows, head, body, note, keys: t('ov.q.keys') });
    },
    key(k) {
      note = null;
      const ch = letter(k);
      if (ch === 'i') { ctx.edit?.('', 'directive'); return true; }
      if (ch === 'm') { ctx.edit?.('', 'memo'); return true; }
      if (d.loaded && act(ch, k)) return true;
      return view.key(k);
    },
    refresh() { if (sid) d.load(); },
  };
}
