// Bindings to the vendored Preact + htm globals (loaded as classic scripts before this module).
const P = window.preact;
const H = window.preactHooks;

export const html = window.htm.bind(P.h);
export const render = P.render;
export const useState = H.useState;
export const useEffect = H.useEffect;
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
