// Turns the UI's ES modules into one classic script, so a snapshot works from file://, inside an
// e-mail attachment, or under a strict CSP — places where module scripts cannot load each other.
//
// Deliberately tiny: it understands the import/export forms the UI is written in and refuses
// anything else, so an unsupported form fails the build (and the test suite) instead of shipping
// a page that silently does not start. That includes an import cycle: each import is bound once, at
// the top of the module, and a module's exports are filled in at its end, so a module in a cycle
// would read undefined where the browser's live bindings read the value.
import fs from 'node:fs';
import path from 'node:path';

const IMPORT = /^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?[ \t]*$/;
const EXPORT_DECL = /^export\s+((?:async\s+)?function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/;

/**
 * @param {string} source module source
 * @param {string} id module id, for error messages
 * @param {(spec:string) => string} resolve maps an import specifier to a module id
 */
export function transformModule(source, id, resolve) {
  const exported = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n').map((line) => {
    if (line.startsWith('import ') || line.startsWith('import{')) {
      const m = IMPORT.exec(line);
      if (!m) throw new Error(`unsupported import in ${id}: ${line.trim()}`);
      const names = m[1].split(',').map((n) => n.trim()).filter(Boolean).map((n) => n.replace(/\s+as\s+/, ': '));
      return `const { ${names.join(', ')} } = __req(${JSON.stringify(resolve(m[2]))});`;
    }
    if (line.startsWith('export ')) {
      const m = EXPORT_DECL.exec(line);
      if (!m) throw new Error(`unsupported export in ${id}: ${line.trim()}`);
      exported.push(m[2]);
      return line.slice('export '.length);
    }
    return line;
  });
  return `${lines.join('\n')}\n${exported.map((name) => `__exp.${name} = ${name};`).join('\n')}\n`;
}

/**
 * @param {string} dir directory holding the modules
 * @param {string} entry entry file name inside `dir`
 * @returns {string} a classic script that defines every reachable module and runs the entry
 */
export function bundleModules(dir, entry) {
  const seen = new Map();
  const visiting = [];                  // the chain of imports being followed now, entry first
  const visit = (file) => {
    const id = `./${path.relative(dir, file).split(path.sep).join('/')}`;
    if (visiting.includes(id)) throw new Error(`import cycle: ${[...visiting.slice(visiting.indexOf(id)), id].join(' → ')} — the bundle cannot order modules that import each other`);
    if (seen.has(id)) return id;
    seen.set(id, null);
    visiting.push(id);
    const resolve = (spec) => {
      if (!spec.startsWith('.')) throw new Error(`unsupported import in ${id}: only relative modules can be bundled (${spec})`);
      return visit(path.resolve(path.dirname(file), spec));
    };
    seen.set(id, transformModule(fs.readFileSync(file, 'utf8'), id, resolve));
    visiting.pop();
    return id;
  };
  const entryId = visit(path.join(dir, entry));
  const defs = [...seen].map(([id, code]) => `__def(${JSON.stringify(id)}, function (__exp) {\n${code}});`).join('\n');
  return `(function () {\n'use strict';\nvar __mods = {}, __cache = {};\nfunction __def(id, fn) { __mods[id] = fn; }\nfunction __req(id) { if (!__cache[id]) { __cache[id] = {}; __mods[id](__cache[id]); } return __cache[id]; }\n${defs}\n__req(${JSON.stringify(entryId)});\n})();\n`;
}
