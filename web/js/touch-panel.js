// A shortcut that involves text always stops at a preview. Escape discards that preview only.
import { html, store, useState, useRef } from './lib.js';
import { t, tOr } from './i18n.js';
import { hiddenIn, legible, legibleText, marked } from './format.js';
import { api, isSnapshot } from './api.js';
import { canSeedCompose, poolOrigin, seedCompose } from './notes.js';
import { useModal } from './modal.js';
import { Icon } from './touch-icons.js';
import { Details, titleOf, remaining } from './touch-cards.js';
import { PERSONAL_KEYS, supportsKey, slotsOf, slotFor } from './touch-model.js';

const SLOTS = 'centaur.touch.slots';
export function readSlots() {
  try { return slotsOf(JSON.parse(store(SLOTS))); } catch { return slotsOf(null); }
}

export async function readPool() {
  const data = await api.pool();
  return (Array.isArray(data) ? data : data?.pool ?? []).filter(p => p.snippet === true);
}

export function sourceOf(item) {
  return [tOr(`item.origin.${poolOrigin(item)}`, ''), item.fromDisk && t('item.fromDisk')].filter(Boolean).join(' · ');
}

function caption(key) {
  const label = t(`touch.key.${key}`);
  const tower = supportsKey({ row: {} }, key);
  const weave = supportsKey({ project: {} }, key);
  return tower && weave ? label : t('touch.keyOrigin', { key: label, source: t(tower ? 'touch.towerKey' : 'touch.weaveKey') });
}

function EditKeys({ keys, pool, onSave }) {
  const [draft, setDraft] = useState(keys);
  const choose = (n, value) => {
    const item = value.startsWith('@') ? pool[Number(value.slice(1))] : null;
    const ref = item ? { id: item.id, rev: item.rev } : value;
    setDraft(draft.map((old, i) => n === i ? ref : old));
  };
  const save = () => {
    const slots = slotsOf(draft);
    const json = JSON.stringify(slots);
    if (!isSnapshot) store(SLOTS, json);
    onSave(slots, isSnapshot || store(SLOTS) === json);
  };
  return html`<p>${t('touch.bind')}</p><div class="touch-assign">
    ${draft.map((slot, i) => {
      const ref = typeof slot === 'string' ? slot : '@' + pool.indexOf(slotFor(slot, pool));
      return html`<label key=${i}>${i + 1}
        <select value=${ref} onChange=${e => choose(i, e.currentTarget.value)}>
          ${ref === '@-1' && html`<option value="@-1" disabled>${t('touch.missing')}</option>`}
          ${PERSONAL_KEYS.map(k => html`<option key=${k} value=${k}>${caption(k)}</option>`)}
          ${pool.length > 0 && html`<optgroup label=${t('touch.pool')}>${pool.map((p, n) => html`<option key=${p.id} value=${'@' + n}
            translate=${false}>${sourceOf(p)} · ${legibleText(p.text).slice(0, 64)}</option>`)}</optgroup>`}
        </select>
      </label>`;
    })}
  </div>
  <div class="touch-buttons">
    <button onClick=${() => setDraft(slotsOf(null))}>${t('touch.reset')}</button>
    <button class="touch-primary" onClick=${save}>${t('touch.save')}</button>
  </div>`;
}

function Copy({ text, disabled }) {
  const [message, setMessage] = useState(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage({ text, label: t('touch.copied') });
    } catch { setMessage({ text, label: t('touch.copyFail') }); }
  };
  return html`<button disabled=${disabled} onClick=${copy}>${t('touch.copy')}</button>
    <span role="status">${message?.text === text && message.label}</span>`;
}

function Draft({ sheet, card, number, offline, pool, onOpen, onEdit }) {
  const [text, setText] = useState(sheet.text);
  const [refused, setRefused] = useState('');
  const [waiting, setWaiting] = useState(false);
  const page = useRef(null);
  const valid = useRef(false);
  const saved = sheet.ref && slotFor(sheet.ref, pool);
  const removed = sheet.ref && (!saved || saved.text !== sheet.text || sourceOf(saved) !== sheet.source);
  const hidden = hiddenIn(text).length > 0;
  const blocked = !card || !text.trim() || hidden || removed || waiting;
  const editing = card?.row && !canSeedCompose(card.row.id);
  valid.current = !offline && !!card?.row && !removed;
  const stage = async () => {
    if (blocked || isSnapshot || !valid.current) return;
    const id = card.row.id;
    setWaiting(true);
    try {
      // Read a versioned snippet again. The change event may be on its way, or this page may be a second tab.
      const item = sheet.ref ? slotFor(sheet.ref, await readPool()) : null;
      if (!page.current?.isConnected || !valid.current) return;
      if (sheet.ref && (!item || item.text !== sheet.text || sourceOf(item) !== sheet.source)) { setRefused(t('touch.old')); return; }
      if (!canSeedCompose(id)) { setRefused(t('touch.editing')); return; }
      seedCompose(id, text, item ? poolOrigin(item) : 'typed');
      onOpen(id, 'flow', true);
    } catch { setRefused(t('touch.poolFail')); } finally { setWaiting(false); }
  };
  const append = !!card?.row && !isSnapshot;
  return html`<div ref=${page}>
    <h3>${card ? html`<span translate=${false}>${String(number).padStart(2, '0')} · ${marked(titleOf(card))}</span>` : t('touch.gone')}</h3>
    ${sheet.source && html`<p class="touch-source">${sheet.source}</p>`}
    <p>${t(append ? 'touch.stageHint' : 'touch.manual')}</p>
    <textarea class="touch-draft" aria-label=${t('touch.draft')} readOnly=${waiting} translate=${false} value=${text}
      onInput=${e => {
        const value = e.currentTarget.value;
        setText(value);
        onEdit(value === sheet.text ? '' : value);
      }} />
    ${hidden && html`<p role="alert">${t('touch.hidden')}</p><p translate=${false}>${legible(text)}</p>`}
    ${(removed || editing || refused) && html`<p role="alert">${removed ? t('touch.old') : editing ? t('touch.editing') : refused}</p>`}
    <div class="touch-buttons">
      <${Copy} text=${text} disabled=${blocked} />
      ${append && html`<button class="touch-stage touch-primary" disabled=${blocked || offline || editing} onClick=${stage}>${t('touch.stage')}</button>`}
    </div>
  </div>`;
}

function Connect({ bridge, now }) {
  const { enabled, writing, live, issued, code, projects, failure } = bridge;
  return html`<p>${t(enabled ? 'touch.linkHint' : 'touch.restricted')}</p>
    ${enabled && html`<p>${t('touch.scope')}</p>
      ${issued && html`<p>${t(code ? 'touch.protect' : 'touch.pendingCode')} · ${remaining(issued, now)}</p>`}
      ${code && html`<input class="touch-code" type="text" readOnly autocomplete="off" spellcheck=${false} aria-label=${t('touch.code')}
          value=${code.code} onFocus=${e => e.currentTarget.select()} />`}
      ${live && html`<p role="status">${t('touch.linked', { n: projects.length })}</p>
        <ul>${projects.map(p => html`<li key=${p.ref} translate=${false}>${marked(p.label)} · ${p.provider}</li>`)}</ul>`}
      ${failure && html`<p role="alert">${failure}</p>`}
      <div class="touch-buttons">
        ${code && html`<${Copy} text=${code.code} disabled=${writing} />`}
        ${(live || issued) ? html`<button disabled=${writing} onClick=${bridge.leave}>${t(live ? 'touch.leave' : 'touch.revoke')}</button>`
          : html`<button class="touch-primary" disabled=${writing || !!failure} onClick=${bridge.pair}>${t('touch.offer')}</button>`}
      </div>`}
  `;
}

const titles = { edit: 'touch.edit', pair: 'touch.link', draft: 'touch.draft', detail: 'touch.key.detail' };
export function Panel({ sheet, card, number, now, offline, bridge, keys, pool, onSave, onClose, onOpen, onEdit }) {
  const panel = useRef(null);
  useModal(panel, onClose);
  const name = t(titles[sheet.type]);
  const view = () => {
    if (!card || offline) return;
    if (card.row) onOpen(card.row.id, 'flow');
    else { bridge.open(card.project, 'attention'); onClose(); }
  };
  return html`<div class="touch-shade">
    <section class="touch-sheet" role="dialog" tabIndex="-1" ref=${panel} aria-modal="true" aria-label=${name}>
      <div class="touch-heading"><h2>${name}</h2>
        <button aria-label=${t('act.close')} onClick=${onClose}><${Icon} name="close" /></button>
      </div>
      ${sheet.type === 'detail' && html`<${Details} card=${card} number=${number} now=${now}
        disabled=${offline || (card?.project && (bridge.waiting || bridge.writing))} onView=${view} />`}
      ${sheet.type === 'draft' && html`<${Draft} sheet=${sheet} card=${card} number=${number} offline=${offline} pool=${pool} onOpen=${onOpen} onEdit=${onEdit} />`}
      ${sheet.type === 'edit' && html`<${EditKeys} keys=${keys} pool=${pool} onSave=${onSave} />`}
      ${sheet.type === 'pair' && html`<${Connect} bridge=${bridge} now=${now} />`}
    </section>
  </div>`;
}
