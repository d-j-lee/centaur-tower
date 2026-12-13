// The tower's own face (D96): 녹녹이, a character of the kit that leads no kind of work and stands in for none (D82), so
// it is never a session's face. It stands where the screen is empty or quiet — the empty rack, the briefing when nothing
// waits for the human, the locked page — one on a screen, and only while faces are on (D95). Its expression says only what
// that screen already says: nothing at work, or the fleet at work; never a session's state (a report ready, a wait). A
// still picture, no motion. This module is loaded only then (main.js asks for it with import()): the page's boot graph
// and a snapshot hold none of it, nor the picture's path. The kit's data (cast.json) is not needed: the path is fixed.
import { html, cx, useState } from './lib.js';

/** The kit's id of the tower's face. */
export const TOOL_FACE = 'noknogi';
/** The expressions the tower's screens draw: nothing works (an empty or quiet board, the locked page), or the fleet works. */
export const TOOL_STATES = ['idle', 'working'];

/** The still picture of the tower's face in an expression (cast/<id>/bust/<state>.png), or null for any other. */
export function toolFaceSrc(state) {
  return TOOL_STATES.includes(state) ? `cast/${TOOL_FACE}/bust/${state}.png` : null;
}

/**
 * The tower's face, a decoration: alt-less, the screen's own words say what it shows. A picture that does not load draws
 * nothing — the picture that failed is remembered, so another expression is tried afresh.
 * @param {{state:string, cls?:string}} props
 */
export function ToolFace({ state, cls }) {
  const [lost, setLost] = useState(null);
  const src = toolFaceSrc(state);
  return src && src !== lost ? html`<img class=${cx('tool-face', cls)} src=${src} alt="" draggable=${false} data-motion="off" onError=${() => setLost(src)} />` : null;
}
