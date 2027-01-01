// @vitest-environment jsdom
import { growthMs, growthTestsEnabled, linearGrowthLimit } from '@nibleaf/shared/testing/growth';
import { Editor } from '@tiptap/core';
import { Fragment, type Node as PMNode } from '@tiptap/pm/model';
import { afterAll, describe, expect, it } from 'vitest';
import { findFixMatches, loadFixCounter } from './publish-fix';
import { buildEditorExtensions, seedMarkdown } from './tiptap-editor';

/** `n` paragraphs, each with a link to a missing page and one to a page that exists. */
const page = (n: number) =>
  Array.from(
    { length: n },
    (_, index) => `<p>Step ${index}: read <a href="/guide">the guide</a> and <a href="/configuration">the configuration</a>.</p>`,
  ).join('');

/** Medians of five samples, each at least four calls of the large input and long enough
 *  that the 20 ms of slack in the limit is a small part of it. */
const SAMPLING = { budgetMs: 10_000, minMs: 12, samples: 5, largeRuns: 4 };

// Timing bounds, run on their own (pnpm test:growth; see @nibleaf/shared/testing/growth).
describe.runIf(growthTestsEnabled)('Publish check Fix growth', () => {
  const editors: Editor[] = [];
  const editorWith = () => {
    const editor = new Editor({ element: document.createElement('div'), extensions: buildEditorExtensions() });
    editors.push(editor);
    return editor;
  };
  afterAll(() => {
    for (const editor of editors) editor.destroy();
  });

  // Two pages opened separately can't be compared: where a page's nodes land in memory
  // makes some pages 2-3x slower to walk than others, whatever their size, for as long
  // as they live, so no number of samples helps (13x on CI, over 30 calls a sample).
  // The small input is instead the quarters of the large page, in turn: both sides walk
  // the same paragraph nodes, and only the length of each walk differs.
  it('finds every place a Fix names in one linear walk of the page', () => {
    const find = (doc: PMNode) => findFixMatches(doc, 'broken-internal-link', '/configuration');
    const editor = editorWith();
    editor.commands.setContent(page(4800), { emitUpdate: false });
    const whole = editor.state.doc;
    const paragraphs = Array.from({ length: whole.childCount }, (_, index) => whole.child(index));
    const quarters = [0, 1200, 2400, 3600].map((start) => whole.copy(Fragment.from(paragraphs.slice(start, start + 1200))));
    expect(find(whole)).toHaveLength(4800);
    expect(quarters.map((quarter) => find(quarter).length)).toEqual([1200, 1200, 1200, 1200]);

    let call = 0;
    const findInTurn = (docs: PMNode[]) => {
      const doc = docs[call++ % docs.length];
      return doc && find(doc);
    };
    const [smallMs, largeMs] = growthMs(findInTurn, quarters, [whole], SAMPLING);
    expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
  });

  it('a long malformed block kept as source is read once, with the check’s own count', async () => {
    const check = await loadFixCounter('broken-internal-link', '/configuration');
    if (!check) throw new Error('The check could not be loaded');
    // The check remembers what it read, which would hide its cost from the timing: count its calls instead.
    let reads = 0;
    const counter = (markdown: string) => {
      reads += 1;
      return check(markdown);
    };
    /** A broken link, then an unsupported component full of unfinished iframe tags. */
    const malformed = (n: number) => {
      const editor = editorWith();
      seedMarkdown(editor, `Read [the configuration](/configuration).\n\n<Unknown>${'<iframe {'.repeat(n)}</Unknown>`);
      return editor.state;
    };
    const [smallMs, largeMs] = growthMs(
      (state) => findFixMatches(state.doc, 'broken-internal-link', '/configuration', counter),
      malformed(4000),
      malformed(16_000),
      SAMPLING,
    );
    // The block doesn't hold the address, so one scan settles it and the check never parses it.
    expect(reads).toBe(0);
    expect(largeMs).toBeLessThanOrEqual(linearGrowthLimit(smallMs));
  });
});
