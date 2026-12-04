// The briefing helper: a session asked to read another and brief the human. Its panel comes with the assisting
// session's own work; until then the rail card says only that it is not here.
import { html } from './lib.js';
import { t } from './i18n.js';

/**
 * The rail card's body for one session.
 * @param {{d:object, now:number, assisted?:{sessionId:string|null, runId:string, state:'running'|'done'|'failed'}|null}} props
 *   assisted: the last run that started or ended, as the stream said (any session's, or the fleet's: sessionId null)
 */
export function AssistCard() {
  return html`<p class="muted">${t('pg.assist.none')}</p>`;
}

/** The fleet-wide briefing on the board (nothing until the assisting session's panel is here). */
export function FleetAssist() {
  return null;
}
