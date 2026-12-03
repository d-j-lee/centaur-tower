// Attaching a cockpit to a tower that already runs for this state directory (D32): the tower is found by its heartbeat
// (tower.json and a live pid), a one-time ticket is read from the keyboard with echo off — never from the command line,
// the environment or a file, and never printed or written — and claimed for a credential that lives in this process only.
import { pidAlive } from '../../store/index.js';
import { startInput } from '../tty/input.js';
import { createEditor } from '../tty/editor.js';
import { paint } from '../term.js';
import { t } from '../../../web/js/i18n.js';
import { call, PortError } from './port.js';

/** A ticket as the tower mints it. */
const TICKET = /^[A-Za-z0-9_-]{32}$/;

/** The address a tower record names, as a URL base. */
export function baseOf(record) {
  const host = String(record?.host ?? '127.0.0.1');
  return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${record?.port}`;
}

/**
 * The tower that runs for this state directory, or null: a fresh heartbeat and a process that is alive. Unlike the tower's
 * own check, this process counts too (a cockpit beside a tower started in the same process, as the tests do).
 * @param {import('../../store/state.js').State} state
 */
export function findTower(state, { now } = {}) {
  const rec = now === undefined ? state.towerAlive() : state.towerAlive(now);
  if (!rec || !Number.isInteger(rec.pid) || rec.pid <= 0 || !Number.isInteger(rec.port) || !pidAlive(rec.pid)) return null;
  return { ...rec, base: baseOf(rec) };
}

/** The ticket in what was typed or pasted: a bare ticket, or a page link that carries one. Null when there is none. */
export function parseTicket(text) {
  const s = String(text ?? '').trim();
  if (TICKET.test(s)) return s;
  const m = /[#?&]ticket=([A-Za-z0-9_-]{32})(?![A-Za-z0-9_-])/.exec(s);
  return m ? m[1] : null;
}

/**
 * Claims a ticket at the tower. Resolves what it was minted for: `{ kind: 'terminal', id, credential, label }` or
 * `{ kind: 'page', token }`. A refusal (unknown, used, expired…) is a PortError with the door's code.
 */
export async function claimTicket(base, ticket) {
  let res;
  try { res = await call(base, 'POST', '/api/claim', { headers: { 'x-centaur-ticket': String(ticket ?? '') }, body: {} }); } catch (err) {
    throw new PortError(0, 'unreachable', err?.message ?? String(err), { why: 'unreachable' });
  }
  if (res.status !== 200 || !res.body || (res.body.kind !== 'terminal' && res.body.kind !== 'page')) {
    throw new PortError(res.status, res.body?.code ?? null, res.body?.error ?? `the tower answered ${res.status}`);
  }
  return res.body;
}

/**
 * Reads a ticket from the keyboard, echo off: what is typed shows as dots. Enter takes it; Enter alone or Esc answers
 * null (read-only); Ctrl+C answers `{ aborted: true }`. The text is held only here, in memory, until it is claimed.
 * @param {{inp:NodeJS.ReadStream, out:NodeJS.WriteStream, now?:()=>number, color?:boolean, prompt?:string, cancel?:(stop:()=>Promise<void>)=>void}} o
 *   cancel: is handed the prompt's own stop, for a stop from outside (SIGTERM): it answers `{ aborted: true }`
 * @returns {Promise<{text:string|null, aborted?:boolean}>}
 */
export function readTicket({ inp, out, now = Date.now, color = false, prompt = t('ck.ticket.prompt'), cancel = () => {} }) {
  return new Promise((resolve) => {
    const ed = createEditor({ prompt: [['bold', prompt]], echo: false, max: 4096 });
    let done = false;
    const cols = () => Math.max(20, (out.columns > 0 ? out.columns : 80));
    const draw = () => { if (!done) out.write(`\r\u001b[2K${paint(ed.render(cols()).pieces, { color, cols: cols() - 1 })}`); };
    let input = null;
    const finish = async (value) => {
      if (done) return;
      done = true;
      out.write('\r\u001b[2K');
      await input?.stop();
      resolve(value);
    };
    input = startInput({
      inp, out, now,
      onKey: (k) => {
        if (done) return;
        if (k.ctrl && k.name === 'c') { finish({ text: null, aborted: true }); return; }
        if (k.name === 'return' && !k.paste) { const text = ed.text().trim(); finish({ text: text || null }); return; }
        if (k.name === 'escape' && !k.meta) { finish({ text: null }); return; }
        ed.key(k);
        draw();
      },
    });
    // A stop from outside (SIGTERM) ends the prompt as Ctrl+C does: the keyboard and the terminal's modes are given back.
    cancel(() => finish({ text: null, aborted: true }));
    draw();
  });
}
