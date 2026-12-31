import { pageContentFacts } from '@nibleaf/shared/publish-checks';
import { readerHeadings } from '@nibleaf/shared/reader-headings';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { Markdown } from '@/components/markdown';
import { loadArticleRenderer } from '@/lib/reader-hydration-modules';

/*
 * Pages where the raw HTML parser once hid, lost or revealed content.
 *
 * An unclosed component inside `<svg>` or `<math>` must not take in the rest of the page:
 * `Icon` and `File` show no children, and `Tabs` shows only its tabs. By the HTML standard,
 * and in parse5 8, `</title>` cannot close an SVG title while `<icon>` is open in it.
 * patches/hast-util-raw@9.1.0.patch closes it. These tests read the rendered page, because
 * the parsed tree still holds content that no reader sees.
 */

const html = (content: string): string =>
  renderToStaticMarkup(createElement(Markdown, { content }))
    // Only the article, without styling.
    .replace(/^<div[^>]*><div[^>]*>|<\/div><\/div>$/g, '')
    .replace(/ (?:class|tabindex)="[^"]*"/g, '');

// Loads the lazy renderer once, so no single test carries that cost.
beforeAll(async () => {
  await loadArticleRenderer('<div>raw</div>');
});

const NEXT = '\n\n## Next\n\nRead [Guide](/guide).';
const SHOWN = '\n<h2 dir="auto" id="next"><a href="#next">Next</a></h2>\n<p dir="auto">Read <a href="/guide">Guide</a>.</p>';

describe('content after an unclosed component in SVG or MathML', () => {
  it('shows the text after an SVG title', () => {
    expect(html('<svg><title><icon></title></svg>text')).toBe('<p dir="auto">text</p>');
  });

  it.each([
    ['an SVG description', '<svg><desc><Icon name="note"></desc></svg>'],
    ['a MathML text', '<math><mtext><Icon name="note"></mtext></math>'],
    ['a MathML identifier', '<math><mi><Icon name="note"></mi></math>'],
  ])('shows and indexes the page after %s', (_name, start) => {
    const content = start + NEXT;
    expect(html(content)).toBe(`<p><span></span></p>${SHOWN}`);
    expect(readerHeadings(content)).toEqual([{ depth: 2, text: 'Next', id: 'next' }]);
    expect(pageContentFacts(content, false).links).toEqual(['/guide']);
  });

  it.each(['Tabs', 'Accordion title="More"', 'Expandable title="More"', 'CodeGroup', 'File name="a.ts"'])('leaves the page out of <%s>', (tag) => {
    expect(html(`<svg><title><${tag}></title></svg>${NEXT}`).endsWith(`</p>${SHOWN}`)).toBe(true);
  });
});

/*
 * A fragment of raw HTML can end inside a character reference, such as `AT&T`. The parser
 * must not take that for the end of the page, which closes a `<template>` early.
 */
describe('a character reference at the end of a raw HTML fragment', () => {
  it.each([
    ['a paragraph', '<p>Draft</p>'],
    ['a heading and a link', '## Draft\n\nRead [Draft](/draft).'],
  ])('keeps %s in a template hidden', (_name, hidden) => {
    const content = `<div><template>AT&T\n\n${hidden}\n\n</template></div>\n\nPublic`;
    expect(html(content)).toBe('<div></div>\n<p dir="auto">Public</p>');
    expect(readerHeadings(content)).toEqual([]);
    expect(pageContentFacts(content, false).links).toEqual([]);
  });

  it.each(['title', 'textarea'])('shows what follows an unclosed <%s> in a table', (tag) => {
    const start = `<table><${tag}>AT&T`;
    expect(html(`${start}\n\n<p>Read the guide.</p>`)).toMatch(/^AT\nRead the guide\./);
    expect(html(`${start}${NEXT}`)).toContain('Read <a href="/guide">Guide</a>.');
  });

  it.each(['<svg><input>', '<math><input>', '<svg><source>', '<math><track>'])('renders the page around %s', (tags) => {
    expect(html(`<div>Before${tags}&amp`)).toContain('Before');
  });
});
