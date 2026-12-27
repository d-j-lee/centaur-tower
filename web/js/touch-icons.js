// 24-unit line drawings. Each control also has a name, including on narrow and rotated screens.
import { html } from './lib.js';

const paths = {
  tower: 'M3 4h18v4H3zM3 10h13v4H3zM3 16h8v4H3z',
  detail: 'M10 3a7 7 0 1 1 0 14 7 7 0 1 1 0-14ZM15 15l6 6M7 8h6m-6 4h4',
  flow: 'M2 12h5l3-8 4 16 3-8h5',
  reports: 'M5 3h11l3 3v15H5zM9 8h5m-5 4h7m-7 4h4',
  commands: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  workspace: 'M3 6h7l2 2h9v12H3zM3 11h18',
  jobs: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4m-6 4v-4h12v4',
  tasks: 'M3 6l2 2 3-4m-5 9 2 2 3-4m-5 8h5m4-13h9m-9 7h9m-9 6h9',
  pin: 'M13 3l8 8-3 1-4 4-1 4-9-9 4-1 4-4zM8 16l-5 5',
  next: 'M3 12h14m-6-6 6 6-6 6m10-14v16',
  attention: 'M12 3 2 20h20zM12 9v4m0 3v.5',
  term: 'm4 6 6 6-6 6m9 0h7',
  monitor: 'M3 4h18v13H3zM8 21h8m-4-4v4M6 11h3l2-4 3 7 2-3h2',
  validation: 'M3 12l6 6L21 5M3 5h5m8 14h5',
  criteria: 'M5 21V3l14 4-14 5',
  board: 'M3 4h18v16H3zM8 8v4m4-4v9m4-9v6',
  brief: 'M4 5h16M4 10h16M4 15h9M4 20h6',
  verify: 'M12 3 4 6v6c0 4 5 8 8 9 3-1 8-5 8-9V6zM8 12l3 3 5-6',
  repro: 'M4 10a8 8 0 1 1 2 8M4 4v6h6M12 8v5l3 2',
  audit: 'M2 12q10-15 20 0-10 15-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  danger: 'M9 3h6l6 6v6l-6 6H9l-6-6V9zM12 7v6m0 4v.1',
  options: 'M12 21v-4l-7-7V4m-3 3 3-3 3 3m4 10 7-7V4m-3 3 3-3 3 3',
  trim: 'M4 4l6 6m-6 0h6V4m10 16-6-6m0 6v-6h6M4 20l6-6m4-4 6-6',
  unblock: 'M5 11h14v10H5zM9 11V7a4 4 0 0 1 8 0m-5 8v2',
  handoff: 'M12 3H4v18h8m-3-9h12m-5-5 5 5-5 5',
  pool: 'M4 5h7v8l-4 5H4l3-6H4zM14 5h7v8l-4 5h-3l3-6h-3z',
  flight: 'M12 3 21 21l-9-5-9 5zM12 10v6',
  mark: 'M6 3h12v18l-6-4-6 4z',
  large: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  dense: 'M3 4h18M3 8h18M3 12h18M3 16h18M3 20h18',
  sort: 'M4 6h11M4 12h8M4 18h5m9-9v11m-4-4 4 4 4-4',
  before: 'm15 5-7 7 7 7',
  after: 'm9 5 7 7-7 7',
  full: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  link: 'm10 14 4-4M8 10l-3 3a4.2 4.2 0 1 0 6 6l3-3m-4-8 3-3a4.2 4.2 0 1 1 6 6l-3 3',
  edit: 'M4 15 16 3l5 5L9 20l-6 1ZM13 6l5 5',
  close: 'm5 5 14 14M5 19 19 5',
};

export function Icon({ name }) {
  return html`<svg class="touch-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d=${paths[name]} /></svg>`;
}
