// @vitest-environment jsdom
import { growthMs, growthTestsEnabled, linearGrowthLimit } from '@nibleaf/shared/testing/growth';
import { Editor } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

/** `n` sections a save by the serializer alone rewrites all of. */
const drifting = (n: number) =>
  Array.from({ length: n }, (_, index) => `Section ${index}\n---------\n\nSome _words_ in section ${index}.\n\n* One\n* Two\n`).join('\n');

/** `n` footnotes, each called by the one before it, with a link definition each. */
const chained = (n: number) =>
  `Start[^0] _here_.\n\n${Array.from({ length: n }, (_, index) => `[^${index}]: See [${index}][n${index}] and[^${index + 1}]\n\n[n${index}]: /n${index}\n`).join('\n')}`;

/** The page of `n` sections after a letter was typed in it. */
const edited = (n: number, page = drifting) => {
  const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
  const source = page(n);
  seedMarkdown(editor, source);
  const loaded = { source, serialized: getMarkdown(editor), doc: editor.state.doc };
  editor.view.dispatch(editor.state.tr.insertText('x', 2));
  // A fresh `loaded` each time: grouping the source is timed too, though it runs once per load.
  return { size: source.length, emit: () => emitPreservingSource(editor, { ...loaded }), source, destroy: () => editor.destroy() };
};

// Timing bounds, run on their own (pnpm test:growth; see @nibleaf/shared/testing/growth).
describe.runIf(growthTestsEnabled)('source splice growth', () => {
  it('keeps the source of a page of 800 sections in one pass, against 200', () => {
    const small = edited(200);
    const large = edited(800);
    try {
      expect(large.emit().markdown.split('\n').slice(2)).toEqual(large.source.split('\n').slice(3));
      const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
      expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
    } finally {
      small.destroy();
      large.destroy();
    }
  }, 120_000);

  it('takes back a chain of 800 footnotes nothing calls any more in one pass, against 200', () => {
    const small = edited(200, chained);
    const large = edited(800, chained);
    try {
      expect(large.emit().markdown).not.toMatch(/^\[/m);
      const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
      expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
    } finally {
      small.destroy();
      large.destroy();
    }
  }, 120_000);
});
