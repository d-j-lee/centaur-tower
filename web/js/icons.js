import { html } from './lib.js';

const PATHS = {
  needs_you: 'M8 2.2v7.2M8 12.4v1.4',
  working: 'M3.2 8h1.6M7.2 8h1.6M11.2 8h1.6',
  your_turn: 'M12.5 3.5v5a2 2 0 0 1-2 2H4M6.5 7.5l-3 3 3 3',
  idle: 'M4 8h8',
  explore: 'M7 12.2A5.2 5.2 0 1 0 7 1.8a5.2 5.2 0 0 0 0 10.4zM10.8 10.8l3.4 3.4',
  edit: 'M2.5 13.5l.7-3L11 2.7l2.3 2.3-7.8 7.8-3 .7zM9.6 4.1l2.3 2.3',
  run: 'M2.5 4l4 4-4 4M8.5 12.5h5',
  delegate: 'M4 2.5v11M4 6.5c0 2.5 2 3 4 3h1.5M9.5 7l2.5 2.5-2.5 2.5',
  ask: 'M5.6 6a2.4 2.4 0 1 1 3.6 2.1c-.8.5-1.2 1-1.2 1.9M8 12.6v1',
  skill: 'M3 2.5h7.5l2.5 2.5v8.5H3zM5.5 7h5M5.5 9.8h5',
  mcp: 'M6 2v3.5M10 2v3.5M4 5.5h8v2.5a4 4 0 0 1-8 0zM8 12v2.5',
  plan: 'M3 4h10M3 8h10M3 12h6',
  other: 'M8 7.2v1.6',
  unchecked: 'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM4.1 11.9l7.8-7.8',
  // a git branch: the trunk, a tip off it, and the curve that joins them (the deck's head draws it for ⎇)
  branch: 'M4 2v8M12 6a6 6 0 0 1-6 6M12 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM4 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
};

/** 16×16 stroke icon. `name` is a session state, a tool activity class, or a mark of the board. */
export function Icon({ name }) {
  return html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${PATHS[name] ?? PATHS.other} /></svg>`;
}
