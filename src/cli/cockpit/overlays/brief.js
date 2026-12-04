// `b`: a brief of the focused session from the assisting session (P11, routes/assist.js), asked from the cockpit. The
// window shows what would be sent as the tower previewed it — its size, what was masked, the model, the spending cap, the
// runs left this hour: the preview's values, never the cockpit's own — then asks the confirm code (ctx.confirm). Only the
// code sends, and it sends the preview's sha: what the preview says is what runs. While the run goes the window says so;
// it goes on if the window closes, and its end comes back to the stream as the feed's assist beat (feed.js) — b then opens
// on that answer. The answer is framed as what it is (an opinion, not evidence: as.frame.head), with its citations and how
// many turns it is behind, its `## ` sections folded (brief.js answerRows, which `centaur brief` prints with too, every
// section open). Off, read-only or remote, the window says why and how to turn it on; a refusal is said by its code, with
// the numbers the tower gave. A preview that comes back after the window closed, or after the focus moved, asks nothing
// (ctx.shown). A run the cockpit gave up watching because it was not listed by the time it must have ended
// (ctx.assistLost) is said to be unreadable, not running. The key hint is the state's own: "it goes on" is said only
// while a run goes.
import { t, tOr, getLang } from '../../../../web/js/i18n.js';
import { previewRows, answerRows, sectionsOf, wrap } from '../../brief.js';
import { createList, refusal, letter } from './frame.js';

const KIND = 'brief';

export function createBrief(ctx) {
  const sid = ctx.focus();
  const view = createList();
  const pages = createList({ selectable: false });
  let state = 'off';                // off · preparing · preview · digest · sending · running · answer · refused · lost
  let why = null;                   // [style, text] rows for off and refused
  let p = null;                     // the preview, as the tower made it
  let cancelled = false;
  let runId = null;
  let startedAt = ctx.now();
  let record = null;
  let polling = null;
  const open = new Set();
  const redraw = () => ctx.redraw?.();
  const track = (x) => ctx.track?.(x) ?? x;
  const kindWord = (kind) => tOr(`as.kind.${kind}`, String(kind ?? ''));
  /** Is this window still the one on screen, on the session it was opened for? Only then may it ask a code. */
  const onScreen = () => (ctx.shown?.() ?? true) && ctx.focus?.() === sid;

  /** Why nothing can be asked from here, or null when it can. */
  function blocked() {
    const can = ctx.can?.() ?? { act: false, why: 'read_only', brief: false };
    if (ctx.port?.mode === 'read-only') return t('ov.br.ro');
    if (!can.act) return t('ov.br.cant', { why: tOr(`ck.why.${can.why}.short`, String(can.why ?? '')) });
    if (can.brief) return null;
    const a = ctx.assist?.() ?? null;
    if (a && a.enabled === true && a.reachable === false) return t('ov.br.remote');
    return t('as.cli.off', { file: ctx.policyFile?.() ?? 'config.json' });
  }

  function ask() {
    if (!p || p.claude === false) return;
    cancelled = false;
    // The wait for the human's code is not work on its way (cockpit.settle() does not wait for it); the send is.
    Promise.resolve(ctx.confirm('assist.send', t('ov.br.do', { kind: kindWord(p.kind), usd: Number(p.maxUsd ?? 0).toFixed(2) }))).then((ok) => {
      if (state !== 'preview' && state !== 'digest') return undefined;
      if (!ok) { cancelled = true; redraw(); return undefined; }
      return track(send());
    }, () => {});
  }

  async function send() {
    state = 'sending';
    redraw();
    try {
      const res = await ctx.port.act.assist(sid, p.sha);
      runId = res?.runId ?? null;
      startedAt = ctx.now();
      if (runId) ctx.watchAssist?.(sid, runId, { timeoutSec: Number.isFinite(p.timeoutSec) ? p.timeoutSec : null });
      state = 'running';
      redraw();
      await poll();
    } catch (err) {
      state = 'refused';
      why = refusal(err);
      redraw();
    }
  }

  function preview() {
    const no = blocked();
    if (no) { state = 'off'; why = no; return; }
    state = 'preparing';
    p = null;
    record = null;
    cancelled = false;
    track(Promise.resolve().then(() => ctx.port.assistPreview(sid, { kind: KIND, lang: getLang() })).then((res) => {
      if (!res) throw Object.assign(new Error('unknown session'), { code: 'unknown_session' });
      p = res;
      state = 'preview';
      redraw();
      // A window closed meanwhile, or moved to another session, asks nothing: a code on the main screen would send what nobody saw.
      if (onScreen()) ask();
    }, (err) => { state = 'refused'; why = refusal(err); redraw(); }));
  }

  const waiting = () => state === 'running' || state === 'lost';
  /**
   * Reads the session's kept answers once, and takes this run's when it is there. Not there, and given up by the cockpit
   * (not listed by the time it must have ended): the answer could not be read — said so, and read again on a refresh.
   */
  function poll() {
    if (!waiting() || !runId || polling) return polling;
    polling = track(Promise.resolve().then(() => ctx.port.assistList(sid)).then((rows) => rows, () => null).then((rows) => {
      if (!waiting()) return;
      const r = (Array.isArray(rows) ? rows : []).find((x) => x?.runId === runId);
      if (r) {
        record = r;
        state = 'answer';
        open.clear();
        const first = sectionsOf(r.text).findIndex((s) => s.title !== null);
        if (first >= 0) open.add(first);
        redraw();
      } else if (state === 'running' && ctx.assistLost?.(runId)) { state = 'lost'; redraw(); }
    }).finally(() => { polling = null; }));
    return polling;
  }

  if (!sid) { state = 'off'; why = t('ck.noFocus'); } else {
    const last = ctx.lastAssist?.(sid) ?? null;
    if (last && !blocked()) {
      runId = typeof last === 'string' ? last : last.runId;
      startedAt = typeof last === 'object' && Number.isFinite(last.at) ? last.at : ctx.now();
      state = ctx.assistLost?.(runId) ? 'lost' : 'running';
      poll();
    } else preview();
  }

  /** Each state's own keys: "it goes on" only while a run goes; an answer without sections has nothing to fold. */
  const KEYS = { off: 'ov.br.keys.off', preparing: 'ov.br.keys.off', preview: 'ov.br.keys.preview', digest: 'ov.br.keys.digest', sending: 'ov.br.keys.sending',
    running: 'ov.br.keys.running', refused: 'ov.br.keys.refused', lost: 'ov.br.keys.again' };
  function keysOf() {
    if (state !== 'answer') return KEYS[state] ?? 'ov.br.keys.off';
    if (record?.error) return 'ov.br.keys.failed';
    return sectionsOf(record?.text).some((x) => x.title !== null) ? 'ov.br.keys.answer' : 'ov.br.keys.again';
  }
  const lines = (style, text, cols) => wrap(text, Math.max(8, cols - 3), { even: true }).map((line) => ({ pieces: [[style, line]] }));

  return {
    title: () => t('key.brief'),
    render({ cols, rows }) {
      const head = [['bold', t('ov.br.title', { label: ctx.label?.(sid) ?? String(sid ?? '').slice(0, 8) })]];
      const keys = t(keysOf());
      if (state === 'digest') return pages.layout({ cols, rows, head, body: wrap(p?.stdin ?? '', Math.max(8, cols - 2), { even: true }).map((line) => ({ pieces: [['', line]] })), keys });
      let body;
      let note = null;
      switch (state) {
        case 'off': body = lines('yellow', why ?? '', cols); break;
        case 'preparing': body = lines('dim', t('ov.br.preparing'), cols); break;
        case 'preview': case 'sending':
          body = previewRows(p, { cols: cols - 2 });
          if (cancelled) note = [['yellow', t('as.confirm.cancelled')]];
          break;
        case 'running': body = lines('dim', t('ov.br.going', { sec: Math.max(0, Math.round((ctx.now() - startedAt) / 1000)) }), cols); break;
        case 'lost': body = lines('yellow', t('ov.br.lost'), cols); break;
        case 'answer': body = answerRows(record, { cols: cols - 2, open }); break;
        case 'refused': body = [...lines('red', t('as.err.send', { why: why ?? '' }), cols), ...lines('dim', t('ov.br.again'), cols)]; break;
        default: body = [];
      }
      return view.layout({ cols, rows, head, body, note, keys });
    },
    key(k) {
      const ch = letter(k);
      if (state === 'digest') { if (ch === 'v') { state = 'preview'; return true; } return pages.key(k); }
      if (state === 'preview') {
        if (ch === 'v') { state = 'digest'; return true; }
        if (ch === 'b') { ask(); return true; }
      }
      if (state === 'refused' && ch === 'b') { preview(); return true; }
      if ((state === 'answer' || state === 'running' || state === 'refused' || state === 'lost') && ch === 'n') { preview(); return true; }
      if (state === 'answer' && k?.name === 'return') {
        const at = /^s(\d+)$/.exec(view.selected ?? '');
        if (at) { const i = Number(at[1]); if (open.has(i)) open.delete(i); else open.add(i); }
        return true;
      }
      return view.key(k);
    },
    refresh() { if (waiting()) poll(); },
  };
}
