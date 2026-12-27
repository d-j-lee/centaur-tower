// The second display is an observer. Visibility here never means somebody is standing by to approve.
// Selection, number and position are three different things. Only the full, source-qualified key targets a control.
import { html, store, useState, useRef, useEffect, useLayoutEffect } from './lib.js';
import { t } from './i18n.js';
import { isSnapshot } from './api.js';
import { clock, marked, legibleText } from './format.js';
import { currentRoute } from './route.js';
import { TOWER_KEYS, WEAVE_KEYS, PROMPTS, cardsOf, orderOf, inLane, nextDecision, gridOf, touchKey, slotFor, slotsOf, supportsKey, nudgeOf, changeOf, markOf } from './touch-model.js';
import { Icon } from './touch-icons.js';
import { Card, Brief, titleOf, badgeOf } from './touch-cards.js';
import { Panel, readSlots, readPool, sourceOf } from './touch-panel.js';
import { useWeave } from './touch-link.js';

const lanes = { all: 'touch.all', decide: 'touch.decide', check: 'touch.check', report: 'touch.report', working: 'touch.working', pins: 'touch.pins', changed: 'touch.changed' };
const banks = { work: 'touch.work', prompt: 'touch.prompt', mine: 'touch.mine' };
const LAYOUT = 'centaur.touch.layout';
const dimensions = () => [window.innerWidth, window.innerHeight];
const renderNumber = n => String(n).padStart(2, '0');

function buttonName(k, pinned) {
  return pinned && k === 'pin' ? t('touch.unpin') : t(`touch.key.${k}`);
}

function useClock(at) {
  const [, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (isSnapshot) return;
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  // A response or a tap can be newer than the last clock tick. Never compare it to that older tick.
  return isSnapshot ? at : Date.now();
}

// Keep one slot fixed from pointer down to click. An SSE update or a second finger can change the active project.
function usePress(say) {
  const down = useRef(null);
  const space = useRef(null);
  return (target, fn) => ({
    // Space activates on release. Enter activates on press. Assistive clicks may have neither event.
    onKeyDown: e => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      if (e.repeat || e.isComposing || e.keyCode === 229) { e.preventDefault(); return; }
      space.current = e.key === ' ' ? { target, node: e.currentTarget } : null;
    },
    onBlur: () => { space.current = null; },
    onPointerDown: e => { down.current = e.isPrimary ? { target, node: e.currentTarget } : null; },
    onPointerCancel: () => { down.current = null; },
    onClick: e => {
      const was = e.detail ? down.current : space.current;
      down.current = space.current = null;
      if ((e.detail || was) && (target !== was?.target || e.currentTarget !== was.node)) { say(t('touch.stale')); return; }
      fn();
    },
  });
}

function DeckButton({ icon, title, run, disabled = false }) {
  return html`<button class="touch-tool" disabled=${disabled} aria-label=${title} title=${title} onClick=${run}><${Icon} name=${icon} /></button>`;
}

export function TouchDeck(props) {
  const { overview, offline, link, health } = props;
  const [alert, setAlert] = useState(null);
  const say = text => setAlert({ text });
  const now = useClock(overview.generatedAt);
  const available = !isSnapshot && !offline && link === 'live' && health?.weave?.available === true;
  const bridge = useWeave(available, now, say);
  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => setAlert(null), 4400);
    return () => clearTimeout(timer);
  }, [alert]);

  // Assign numbers and the initial selection only once the two local lists can be ranked together.
  // A slow or absent peer must not block the Tower, nor can a late response move a live target.
  const [elapsed, setElapsed] = useState(false);
  const started = useRef(false);
  const waiting = !started.current && !elapsed && !isSnapshot && !offline &&
    (!health || (health.weave?.available && !bridge.ready));
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setElapsed(true), 650);
    return () => clearTimeout(timer);
  }, [waiting]);
  if (waiting) return html`<main class="touch-none" role="status">${t('live.connecting')}</main>`;
  started.current = true;
  return html`<${Board} ...${props} now=${now} bridge=${bridge} say=${say} alert=${alert} setAlert=${setAlert} />`;
}

function Board({ overview, health, notice, poolStamp, offline, updatedAt, link, memory, onOpen, now, bridge, say, alert, setAlert }) {
  const [[width, height], resizeTo] = useState(dimensions);
  const [compact, setCompact] = useState(() => memory.compact ?? (isSnapshot || store(LAYOUT) !== 'large'));
  const grid = gridOf(width, height, compact);
  const layout = compact ? 'large' : 'dense';
  const layoutHint = t(compact ? 'touch.large' : 'touch.dense');
  const switchLayout = () => {
    memory.compact = !compact;
    setCompact(!compact);
    if (!isSnapshot) store(LAYOUT, layout);
  };
  const [bank, setBank] = useState(memory.bank ?? 'work');
  const [choice, setChoice] = useState(memory.choice ?? { lane: 'all', selected: undefined, page: 0 });
  const [pins, setPins] = useState(memory.pins ?? []);
  const [sheet, setSheet] = useState(null);
  const [baseline, setBaseline] = useState(memory.baseline ?? null);
  const [keys, setKeys] = useState(() => memory.keys ?? (isSnapshot ? slotsOf(null) : readSlots()));
  const [pool, setPool] = useState([]);
  const press = usePress(say);
  const cards = cardsOf(overview, bridge.projects, now);
  const byKey = new Map(cards.map(card => [card.key, card]));
  const order = orderOf(cards, memory.order ?? [], pins);
  const ordered = order.map(k => byKey.get(k));
  const { lane } = choice;
  const deltas = new Map(cards.map(c => [c.key, changeOf(c, baseline?.facts)]));
  const matches = (c, name) => name === 'changed' ? !!deltas.get(c.key) : inLane(c, name, pins);
  const match = name => ordered.filter(c => matches(c, name));
  const filtered = match(lane);
  const pages = Math.max(1, Math.ceil(filtered.length / grid.size));
  const selected = choice.selected === undefined ? filtered[0]?.key : choice.selected;
  const inView = filtered.findIndex(c => c.key === selected);
  const active = filtered[inView] ?? null;
  const page = inView >= 0 ? Math.floor(inView / grid.size) : Math.min(choice.page, pages - 1);
  const visible = filtered.slice(page * grid.size, (page + 1) * grid.size);
  // Keep the same column order. Spend unused rows on the goals and evidence of the visible sessions.
  const columns = grid.compact && visible.length === 1 ? 1 : grid.columns;
  const rows = grid.compact ? Math.max(1, Math.ceil(visible.length / columns)) : grid.rows;
  const next = nextDecision(cards, selected);
  const pinned = !!active && pins.includes(active.key);
  const numbers = memory.numbers ??= new Map();
  for (const c of ordered) if (!numbers.has(c.key)) numbers.set(c.key, numbers.size + 1);
  memory.order = order;
  memory.baseline = baseline;
  memory.bank = bank;
  memory.keys = keys;
  memory.pins = pins;
  // Once a selection disappears, a row that later comes back must not silently arm a shortcut.
  memory.choice = { lane, selected: selected === undefined ? undefined : active?.key ?? null, page };
  useLayoutEffect(() => {
    if (choice.selected !== memory.choice.selected || page !== choice.page) setChoice(memory.choice);
  }, [selected, choice.selected, active?.key, page]);
  useEffect(() => {
    const resize = () => resizeTo(dimensions());
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    if (isSnapshot || offline || bank !== 'mine') { setPool([]); return; }
    let closed = false;
    readPool().then(items => { if (!closed) setPool(items); }, () => {
      if (!closed) { setPool([]); say(t('touch.poolFail')); }
    });
    return () => { closed = true; };
  }, [bank, poolStamp, offline]);

  const openSheet = type => setSheet({ type, key: active?.key, rev: active?.project?.rev });
  const show = (name, index = 0) => {
    const list = match(name);
    setChoice({ lane: name, page: index, selected: list[index * grid.size]?.key });
  };
  const reorder = () => {
    memory.order = [];
    const top = orderOf(cards, [], pins).find(k => matches(byKey.get(k), lane));
    setChoice({ lane, selected: top, page: 0 });
  };
  const mark = () => {
    if (offline) return;
    setBaseline({ at: Date.now(), facts: markOf(cards) });
    if (lane === 'changed') setChoice({ lane: 'all', selected: active?.key, page: 0 });
    say(t('touch.markTip'));
  };
  const since = baseline && t('touch.since', { at: clock(baseline.at, true) });
  const pin = () => {
    setPins(pinned ? pins.filter(k => k !== active.key) : [...pins, active.key]);
    if (pinned && lane === 'pins') setChoice({ lane: 'all', selected: active.key, page: 0 });
  };
  const fullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { say(t('touch.fullFail')); }
  };

  const macros = bank === 'mine' ? keys : bank === 'prompt' ? PROMPTS : active?.project ? WEAVE_KEYS : TOWER_KEYS;
  const disabled = slot => {
    if (slot === 'next') return next === null;
    if (!active) return true;
    if (slot === 'detail' || slot === 'pin' || PROMPTS.includes(slot)) return false;
    if (typeof slot !== 'string') return !slotFor(slot, pool);
    return offline || !supportsKey(active, slot) || !!(active.project && (bridge.waiting || bridge.writing));
  };
  const fire = slot => {
    if (sheet || disabled(slot) || currentRoute().view !== 'touch' || document.hidden) return;
    if (slot === 'next') { setChoice({ lane: 'all', selected: next, page: 0 }); return; }
    if (slot === 'pin') { pin(); return; }
    if (slot === 'detail') { openSheet('detail'); return; }
    if (PROMPTS.includes(slot) || typeof slot !== 'string') {
      const item = typeof slot === 'string' ? null : slotFor(slot, pool);
      const text = item ? item.text : t(`touch.text.${slot}`);
      setSheet({ type: 'draft', key: active.key, rev: active.project?.rev, ref: item && slot, source: item && sourceOf(item), text });
      return;
    }
    if (active.project) bridge.open(active.project, slot);
    else onOpen(active.row.id, slot);
  };
  const command = useRef(null);
  command.current = e => {
    const index = touchKey(e);
    if (index < 0 || sheet || e.target?.closest?.('input,textarea,select,[contenteditable]')) return;
    e.preventDefault();
    fire(macros[index]);
  };
  useLayoutEffect(() => {
    const key = e => command.current(e);
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const status = isSnapshot ? t('live.snapshot') : offline ? t('live.off') : health?.demo ? t('touch.demo')
    : link === 'live' ? t('live.on') : t('live.connecting');
  const note = offline ? t('offline.banner', { at: clock(updatedAt, true) }) : notice ? t('touch.checkTower') : t('touch.observe');
  const snapshot = sheet && active?.key === sheet.key && active?.project?.rev === sheet.rev ? active : null;
  const bankKeys = (slot, i) => {
    const name = typeof slot === 'string' ? slot : 'pool';
    const label = name === 'pool' ? legibleText(slotFor(slot, pool)?.text || t('touch.missing')).slice(0, 48) : buttonName(name, pinned);
    const token = JSON.stringify([bank, i, slot, active?.key, active?.project?.rev, slot === 'next' && next]);
    const hint = bank === 'prompt' && nudgeOf(active) === name;
    const badge = bank === 'work' && badgeOf(name, active, next && numbers.get(next));
    const unavailable = active && name !== 'pool' && !supportsKey(active, name);
    return html`<button class="touch-key" data-pad=${name} key=${i} disabled=${disabled(slot)} data-hint=${String(hint)}
      title=${unavailable ? t(active.project ? 'touch.towerKey' : 'touch.weaveKey') : undefined}
      aria-keyshortcuts=${String(i + 1)} aria-pressed=${slot === 'pin' ? String(pinned) : undefined}
      ...${press(token, () => fire(slot))}>
      ${hint && html`<span class="touch-suggest">${t('touch.hint')}</span>`}
      ${badge && html`<span class="touch-badge">${badge}</span>`}
      <span class="touch-index" aria-hidden="true">${i + 1}</span><${Icon} name=${name} />
      <b translate=${name === 'pool' ? false : undefined}>${label}</b>
    </button>`;
  };

  return html`<main class="touch" data-compact=${String(!!grid.compact)} data-stack=${String(grid.portrait)} aria-label=${t('touch.h')}>
    <header class="touch-bar">
      <a class="touch-home" href="#/" aria-label=${t('touch.home')} title=${note}>
        <${Icon} name="tower" /><b>${t('touch.h')}</b>
        <span role="status" data-state=${offline || notice ? 'alarm' : isSnapshot || health?.demo ? 'park' : 'live'}>
          ${status}${offline && html`<time>${clock(updatedAt)}</time>`}${notice && html`<b aria-label=${t('touch.checkTower')}>!</b>`}
        </span>
      </a>
      <div class="touch-lanes">
        ${Object.keys(lanes).filter(name => name !== 'changed' || baseline).map(name => html`<button key=${name}
          title=${name === 'changed' ? since : undefined} data-lane=${name} aria-pressed=${String(name === lane)}
          onClick=${() => show(name)}>${t(lanes[name])} <b>${match(name).length}</b></button>`)}
        ${!isSnapshot && !baseline && html`<button class="touch-mark" title=${t('touch.markTip')} onClick=${mark} disabled=${offline || !cards.length}>
          <${Icon} name="mark" />${t('touch.mark')}</button>`}
        ${lane === 'changed' && html`<button class="touch-mark" title=${since} onClick=${mark} disabled=${offline}>${t('touch.renew')}</button>`}
      </div>
      <div class="touch-tools">
        ${width >= 1040 && height >= 250 && html`<button class="touch-tool" data-layout=${layout}
          aria-label=${layoutHint} title=${layoutHint} onClick=${switchLayout}><${Icon} name=${layout} /></button>`}
        <${DeckButton} icon="sort" title=${t('touch.sort')} run=${reorder} />
        <${DeckButton} icon="before" title=${t('touch.before')} disabled=${page < 1} run=${() => show(lane, page - 1)} />
        <span class="touch-page">${page + 1} / ${pages}</span>
        <${DeckButton} icon="after" title=${t('touch.after')} disabled=${page + 1 >= pages} run=${() => show(lane, page + 1)} />
        <button class="touch-pair" data-live=${String(bridge.live)} aria-label=${t('touch.link')} onClick=${() => openSheet('pair')}>
          <${Icon} name="link" /><b>Weave</b>${bridge.live ? ' ' + bridge.projects.length : bridge.failure ? ' !' : ''}</button>
        <${DeckButton} icon="full" title=${t('touch.fullscreen')} run=${fullscreen} />
      </div>
    </header>
    <div class="touch-body">
      <section class="touch-grid" aria-label=${t(lanes[lane])} style=${{ gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
        gridTemplateRows: `repeat(${rows},minmax(0,1fr))` }}>
        ${visible.map(c => html`<${Card} key=${c.key} card=${c} number=${numbers.get(c.key)} now=${now}
          expanded=${grid.portrait || rows < grid.rows} pinned=${pins.includes(c.key)} selected=${c === active} delta=${deltas.get(c.key)} actions=${press(c.key, () => {
            if (c === active) openSheet('detail');
            else setChoice({ lane, selected: c.key, page });
          })} />`)}
        ${!visible.length && html`<p class="touch-none">${lane === 'changed' ? `${since} · ${t('touch.emptyDelta')}` : t(cards.length ? 'touch.empty' : 'touch.emptyAll')}</p>`}
      </section>
      <section class="touch-controls" aria-label=${t('touch.h')}>
        <div class="touch-bank">
          <div class="touch-target" aria-live="polite">
            ${active ? html`<strong>${renderNumber(numbers.get(active.key))}</strong><b translate=${false}>${marked(titleOf(active))}</b>` : t('touch.pick')}
          </div>
          ${Object.keys(banks).map(name => html`<button key=${name} data-bank=${name} aria-pressed=${String(name === bank)}
            onClick=${() => setBank(name)}>${t(banks[name])}</button>`)}
          ${bank === 'mine' && html`<${DeckButton} icon="edit" title=${t('touch.edit')} run=${() => openSheet('edit')} />`}
        </div>
        <${Brief} card=${active} now=${now} nudge=${nudgeOf(active)} />
        <div class="touch-keys">${macros.map(bankKeys)}</div>
      </section>
    </div>
    ${!sheet && (alert || bridge.waiting) && html`<div role="status" class="touch-toast">
      ${alert?.text || t('touch.pending')}
      ${alert && html`<button aria-label=${t('act.close')} onClick=${() => setAlert(null)}><${Icon} name="close" /></button>`}
    </div>`}
    ${sheet && html`<${Panel} sheet=${sheet} card=${snapshot} number=${numbers.get(sheet.key)}
        now=${now} offline=${offline} bridge=${bridge} keys=${keys} pool=${pool} onOpen=${onOpen}
        onEdit=${text => { memory.draft = text; }}
        onClose=${() => { delete memory.draft; setSheet(null); }} onSave=${(slots, ok) => {
          setKeys(slots); setSheet(null);
          if (!ok) say(t('touch.nosave'));
        }} />`}
  </main>`;
}
