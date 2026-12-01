// Bindings to the vendored Preact + htm globals (loaded as classic scripts before this module).
//
// A convention used across the templates: an element that holds transcript content (a prompt, a
// command, a path, a report) rather than interface text is marked translate=${false}. Preact sets
// the DOM property, which is a boolean, so the attribute comes out as translate="no". It tells
// browser translation to leave code and transcripts alone, and it lets the tests tell the two apart:
// whatever is not marked must be in the interface language.
const P = window.preact;
const H = window.preactHooks;

export const html = window.htm.bind(P.h);
export const render = P.render;
export const useState = H.useState;
export const useEffect = H.useEffect;
export const useLayoutEffect = H.useLayoutEffect;
export const useRef = H.useRef;
export const useMemo = H.useMemo;
export const useCallback = H.useCallback;

/** Joins truthy class names. */
export function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

export function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch { /* storage unavailable */ }
  return value ?? null;
}
