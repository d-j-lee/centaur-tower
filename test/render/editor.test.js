// editor.js drawn by screen.js into the terminal models of VS Code and Windows Terminal: the terminal's cursor
// stands on the grapheme the editor's caret is before, so Backspace and typed text act where the human looks,
// and an IME composes there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScreen } from '../../src/cli/tty/screen.js';
import { createEditor } from '../../src/cli/tty/editor.js';
import { steady } from '../../src/cli/term.js';
import { FakeTTY, MODELS } from './harness.js';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const split = (s) => Array.from(segmenter.segment(s), (x) => x.segment);
/** The first character the row draws for a grapheme. */
const firstDrawn = (x) => (x === '\n' ? '↵' : [...(steady(x) || '⟨')][0]);

// Text the terminals measure differently from each other or from a plain count: VS16 and keycap emoji, flags,
// ZWJ families, skin tones, NFD Hangul, a lone mark, a zero-width space, Devanagari and Thai clusters, a line break.
const TEXTS = ['경고 ⚠️ 확인 후 진행', '🇰🇷 서버 점검', '👨‍👩‍👧 사진', '1️⃣ ✔️ 👍🏽 🏴󠁧󠁢󠁥󠁮󠁧󠁿 끝', '한글 é ́ a​b',
  'क्षत्रिय ไทย 漢字', '첫 줄\n둘째 ⚠️ 줄'];

for (const model of ['vscode', 'wt']) {
  for (const cols of [80, 24]) {
    test(`${model}, ${cols} columns: the terminal's cursor stands on the grapheme after the editor's caret, at every caret position`, async () => {
      const tty = new FakeTTY({ cols, rows: 10, model });
      const screen = createScreen({ out: tty, now: Date.now, color: false, wt: MODELS[model].wt, cursorRow: 'keep', resizeDelayMs: 0, pollMs: 0 });
      const wrong = [];
      for (const text of TEXTS) {
        const ed = createEditor({ prompt: '지시> ', text });
        const gs = split(text);
        for (let i = gs.length; i >= 0; i -= 1) {
          const r = ed.render(cols);
          screen.footer([r.pieces]);
          screen.caret(r.caret);
          await screen.flush();
          await tty.settled();
          const b = tty.term.buffer.active;
          const under = b.getLine(b.baseY + b.cursorY)?.getCell(b.cursorX)?.getChars() ?? '';
          const want = i < gs.length ? [firstDrawn(gs[i]), '›'] : [''];
          if (!want.includes(under)) wrong.push(`${JSON.stringify(text)} before grapheme ${i}: ${JSON.stringify(under)} under the cursor, want ${JSON.stringify(want[0])}`);
          ed.key({ name: 'left' });
        }
      }
      await screen.stop();
      tty.dispose();
      assert.deepEqual(wrong, []);
    });
  }
}
