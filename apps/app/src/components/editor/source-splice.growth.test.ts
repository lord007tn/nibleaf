// @vitest-environment jsdom
import { growthMs, growthTestsEnabled, linearGrowthLimit } from '@nibleaf/shared/testing/growth';
import { Editor } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { footnoteLabels } from './footnote-labels';
import { emitPreservingSource } from './source-splice';
import { buildEditorExtensions, getMarkdown, seedMarkdown } from './tiptap-editor';

/** `n` sections a save by the serializer alone rewrites all of. */
const drifting = (n: number) =>
  Array.from({ length: n }, (_, index) => `Section ${index}\n---------\n\nSome _words_ in section ${index}.\n\n* One\n* Two\n`).join('\n');

/** `n` footnotes, each called by the one before it, with a link definition each. */
const chained = (n: number) =>
  `Start[^0] _here_.\n\n${Array.from({ length: n }, (_, index) => `[^${index}]: See [${index}][n${index}] and[^${index + 1}]\n\n[n${index}]: /n${index}\n`).join('\n')}`;

/** `n` paragraphs that call a footnote each. */
const calling = (n: number) =>
  `Start _here_.\n\n${Array.from({ length: n }, (_, index) => `Limit ${index} applies.[^${index % 9}]\n`).join('\n')}\n${Array.from({ length: 9 }, (_, index) => `[^${index}]: See rule ${index}.\n`).join('\n')}`;

type Edit = (editor: Editor) => void;
const typeLetter: Edit = (editor) => editor.view.dispatch(editor.state.tr.insertText('x', 2));
/** The call in `Start[^0]`. */
const deleteFirstCall: Edit = (editor) => editor.view.dispatch(editor.state.tr.delete(6, 10));
const typeInEveryCaller =
  (typed: string): Edit =>
  (editor) => {
    const { tr } = editor.state;
    editor.state.doc.forEach((node, offset) => {
      if (node.textContent.startsWith('Limit')) tr.insertText(typed, tr.mapping.map(offset + 2));
    });
    editor.view.dispatch(tr);
  };

/** The page of `n` sections after an edit: a letter typed in it. */
const edited = (n: number, page = drifting, edit = typeLetter) => {
  const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
  const source = page(n);
  seedMarkdown(editor, source);
  const loaded = { source, serialized: getMarkdown(editor), doc: editor.state.doc };
  edit(editor);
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
    const small = edited(200, chained, deleteFirstCall);
    const large = edited(800, chained, deleteFirstCall);
    try {
      expect(large.emit().markdown).not.toMatch(/^\[/m);
      const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
      expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
    } finally {
      small.destroy();
      large.destroy();
    }
  }, 120_000);

  it('keeps 800 footnotes whose text was edited in one pass, against 200', () => {
    const noted = (n: number) =>
      `Start _here_.\n\n${Array.from({ length: n }, (_, index) => `Rule ${index}.[^${index}]\n\n[^${index}]: Limit ${index} applies.\n`).join('\n')}`;
    const editNotes: Edit = (editor) => {
      const { tr } = editor.state;
      editor.state.doc.forEach((node, offset) => {
        if (node.textContent.startsWith('[^')) tr.insertText('x', tr.mapping.map(offset + node.nodeSize - 2));
      });
      editor.view.dispatch(tr);
    };
    const small = edited(200, noted, editNotes);
    const large = edited(800, noted, editNotes);
    try {
      expect(large.emit()).toEqual({ markdown: large.source.replaceAll('applies.', 'appliesx.'), rewritten: [] });
      const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
      expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
    } finally {
      small.destroy();
      large.destroy();
    }
  }, 120_000);

  const joinAbove = (tr: Transaction, start: number, text: string) => tr.delete(start - 1, start + 1 + text.indexOf('Secret'));
  const splitNote = (tr: Transaction, start: number, text: string) => tr.split(start + 1 + text.indexOf('note'));
  it.each<[string, (tr: Transaction, start: number, text: string) => void, (index: number) => string]>([
    ['joined to the paragraph above without their label', joinAbove, (index) => `Rule${index}\n\n[^${index}]: Secret${index} note${index}`],
    ['split by Enter', splitNote, (index) => `Rule${index}\n\n[^${index}]: Secret${index} note${index}`],
    ['joined, all of the same word,', joinAbove, (index) => `Rule${index}\n\n[^${index}]: Secret`],
    ['joined, all of the same words between the same paragraphs,', joinAbove, (index) => `Rule\n\n[^${index}]: Secret note`],
    ['joined after a full stop, all of the same words,', joinAbove, (index) => `Rule${index}.\n\n[^${index}]: Secret note`],
    ['split by Enter, all of the same words,', splitNote, (index) => `Rule\n\n[^${index}]: Secret note`],
  ])(
    'reports 800 footnotes nothing calls that were %s in one pass, against 200',
    (_name, change, section) => {
      const uncalled = (n: number) => `Start _here_.\n\n${Array.from({ length: n }, (_, index) => `${section(index)}\n`).join('\n')}`;
      const changeNotes: Edit = (editor) => {
        const { tr } = editor.state;
        editor.state.doc.forEach((node, offset) => {
          if (node.textContent.startsWith('[^')) change(tr, tr.mapping.map(offset), node.textContent);
        });
        editor.view.dispatch(tr);
      };
      const small = edited(200, uncalled, changeNotes);
      const large = edited(800, uncalled, changeNotes);
      try {
        const { rewritten } = large.emit();
        expect(rewritten).toHaveLength(800);
        // Each says its own text and where that went, and no other's.
        expect(Math.max(...rewritten.map(({ before, after }) => before.length + after.length))).toBeLessThan(80);
        const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
        expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
      } finally {
        small.destroy();
        large.destroy();
      }
    },
    120_000,
  );

  it.each<[string, (n: number) => string, (n: number) => string]>([
    ['pasted in a footnote that says it', () => 'abc\n\n[^a]: abc\n', (n) => `${'abc'.repeat(n * 25)}x`],
    ['that joins as many paragraphs', (n) => `${'abc\n\n'.repeat(n)}[^a]: abc\n`, (n) => `${'abc'.repeat(n)}x`],
  ])(
    'reads a word of 800 repeats %s in one pass, against 200',
    (_name, page, typed) => {
      const replaceAll =
        (n: number): Edit =>
        (editor) => {
          const { doc, tr } = editor.state;
          const last = doc.content.size - 1;
          tr.insertText(typed(n), last - 3, last);
          if (doc.childCount > 2) tr.delete(3, doc.content.size - (doc.lastChild?.nodeSize ?? 0) - 1);
          editor.view.dispatch(tr);
        };
      const small = edited(200, page, replaceAll(200));
      const large = edited(800, page, replaceAll(800));
      try {
        expect(large.emit().markdown.endsWith(`[^a]: ${typed(800)}\n`)).toBe(true);
        const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
        expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
      } finally {
        small.destroy();
        large.destroy();
      }
    },
    120_000,
  );

  // Past SPLICE_MAX_BYTES the page is the serializer's, and what to report is still looked for: both ways are timed.
  describe.each([
    [15_000, 60_000],
    [51_000, 204_000],
  ])('a paste of %i characters, and of %i', (few, many) => {
    it.each([
      ['a word joined to it', 'abc', 'abc'],
      ['the same two words', 'ab ab ', 'ab ab '],
      ['what opens a label', '[^a]b ', '\\[^a\\]b '],
      ['brackets', ']', '\\]'],
    ])(
      'is followed in a footnote with an escaped label in one pass: %s',
      (_name, typed, written) => {
        const times = (text: string, n: number) => text.repeat(n / typed.length).trimEnd();
        const paste =
          (n: number): Edit =>
          (editor) => {
            const { doc, tr } = editor.state;
            const last = doc.child(1);
            const end = doc.child(0).nodeSize + last.nodeSize - 1;
            // The paragraph under it is joined too.
            editor.view.dispatch(tr.delete(end, end + 2).insertText(times(typed, n), end));
          };
        const page = () => 'Intro _here_[^x]\n\n[^a\\]b]: abc\n\nab ab end\n\nLast\n';
        const small = edited(few, page, paste(few));
        const large = edited(many, page, paste(many));
        try {
          const { markdown, rewritten } = large.emit();
          expect(markdown.includes(times(written, many))).toBe(true);
          expect(rewritten.length).toBeGreaterThan(0);
          const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
          expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
        } finally {
          small.destroy();
          large.destroy();
        }
      },
      120_000,
    );
  });

  it.each([
    ['labels that open and have no end', '[^a\\'],
    ['labels that open, as text', '\\[^a\\'],
    ['escaped ends', '\\]'],
    ['the start of the label', '[^a\\]'],
  ])(
    'looks for labels with a backslash in one pass: %s',
    (_name, text) => {
      const page = (n: number) => `[^a\\*b]: Private\n\n${text.repeat(n)}`;
      const written = '\\[^a\\*b\\]: Private\n\n';
      const find = (source: string) => {
        const { hide, show } = footnoteLabels(source, `${written}${source}`);
        return show(hide(source));
      };
      const large = page(80_000);
      expect(find(large) === large).toBe(true);
      const [smallMs, largeMs] = growthMs(find, page(20_000), large, { budgetMs: 60_000 });
      expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
    },
    120_000,
  );

  it('saves a page of labels that open and have no end in one pass', () => {
    const page = (n: number) => `Intro _here_\n\n[^a\\*b]: Private\n\n${'[^a\\'.repeat(n)}\n`;
    const small = edited(3000, page);
    const large = edited(12_000, page);
    try {
      expect(large.emit().markdown === large.source.replace('Intro _here_', 'Ixntro *here*')).toBe(true);
      const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
      expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
    } finally {
      small.destroy();
      large.destroy();
    }
  }, 120_000);

  it('keeps 800 footnotes with an escaped label each in one pass, against 200', () => {
    const noted = (n: number) =>
      `Start _here_.\n\n${Array.from({ length: n }, (_, index) => `Rule ${index}.[^${index}\\]]\n\n[^${index}\\]]: Limit applies.\n`).join('\n')}`;
    const editNotes: Edit = (editor) => {
      const { tr } = editor.state;
      editor.state.doc.forEach((node, offset) => {
        if (node.textContent.startsWith('[^')) tr.insertText('x', tr.mapping.map(offset + node.nodeSize - 2));
      });
      editor.view.dispatch(tr);
    };
    const small = edited(200, noted, editNotes);
    const large = edited(800, noted, editNotes);
    try {
      expect(large.emit()).toEqual({ markdown: large.source.replaceAll('applies.', 'appliesx.'), rewritten: [] });
      const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
      expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
    } finally {
      small.destroy();
      large.destroy();
    }
  }, 120_000);

  it.each([
    ['keeps', 'x', 800, 0],
    // Typed calls make every one uncertain, and the 9 footnotes are text then too.
    ['reports', '[^0][^1][^2][^3][^4][^5][^6][^7][^8]', 0, 809],
  ])(
    '%s the calls of 800 edited paragraphs in one pass, against 200',
    (_name, typed, kept, reported) => {
      const small = edited(200, calling, typeInEveryCaller(typed));
      const large = edited(800, calling, typeInEveryCaller(typed));
      try {
        const { markdown, rewritten } = large.emit();
        expect(rewritten).toHaveLength(reported);
        expect(markdown.split('applies.[^').length - 1).toBe(kept);
        const [smallMs, largeMs] = growthMs(({ emit }) => emit(), small, large, { budgetMs: 60_000 });
        expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
      } finally {
        small.destroy();
        large.destroy();
      }
    },
    120_000,
  );
});
