// The page test/e2e/markdown.test.js serves: one document, read from the JSON block the test writes into the page,
// drawn by the real markdown view. Bundled by the snapshot bundler (D10), so the modules are the page's own.
import { html, render, useState } from '../../../web/js/lib.js';
import { Markdown, MarkdownDoc } from '../../../web/js/markdown.js';

const input = JSON.parse(document.getElementById('md-input').textContent);
const md = { opened: [], setText: null };
window.__md = md;

function Page() {
  const [doc, setDoc] = useState({ text: input.text, base: input.base, memoryKey: input.memoryKey });
  md.setText = (text) => setDoc((d) => ({ ...d, text }));
  md.setDoc = setDoc;            // another document in the same view: its text, its path and where its folds are kept
  const { text, base, memoryKey } = doc;
  if (input.mode === 'compact') return html`<${Markdown} text=${text} clamp=${input.clamp} memoryKey=${memoryKey} />`;
  return html`<${MarkdownDoc} text=${text} base=${base} memoryKey=${memoryKey} self="#/doc"
    open=${(path, slug) => { md.opened.push({ path, slug }); }} hrefOf=${(p) => `#/f/${encodeURIComponent(p)}`} />`;
}
render(html`<${Page} />`, document.getElementById('app'));
