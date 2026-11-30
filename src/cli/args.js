// Minimal argument parser: `--flag`, `--key value`, `--key=value`, repeatable keys, positionals.
export function parseArgs(argv, { repeatable = [], booleans = [] } = {}) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const eq = a.indexOf('=');
    let key = (eq === -1 ? a.slice(2) : a.slice(2, eq));
    let value;
    if (key.startsWith('no-') && booleans.includes(key.slice(3))) { key = key.slice(3); value = false; }
    else if (booleans.includes(key)) value = eq === -1 ? true : a.slice(eq + 1) !== 'false';
    else if (eq !== -1) value = a.slice(eq + 1);
    else { value = argv[i + 1]; i += 1; if (value === undefined) throw new Error(`--${key} needs a value`); }
    const prop = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (repeatable.includes(key)) (out[prop] ??= []).push(value); else out[prop] = value;
  }
  return out;
}
