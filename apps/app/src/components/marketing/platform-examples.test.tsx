// @vitest-environment jsdom
import { PassThrough } from 'node:stream';
import type { ReactNode } from 'react';
import { renderToPipeableStream, renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { Markdown } from '@/components/markdown';
import { LanguageFallbackNotice } from '@/components/site/language-fallback-notice';
import { ArabicDocumentationPlatformsPage } from './arabic-seo';
import { DocumentationPlatformsPage } from './documentation-platforms';

const renderHtml = (node: ReactNode): Promise<string> =>
  new Promise((resolve, reject) => {
    const output = new PassThrough();
    let html = '';
    output.on('data', (chunk) => {
      html += chunk.toString();
    });
    output.on('end', () => resolve(html));
    output.on('error', reject);
    const { pipe } = renderToPipeableStream(node, { onAllReady: () => pipe(output), onError: reject });
  });

const parse = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
};

const reader = async (content: string) => parse(await renderHtml(<Markdown content={content} site={{ projectId: 'docs', lang: 'ar' }} />));
const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, ' ').trim();

beforeAll(async () => {
  await import('@/components/markdown-rich');
}, 60_000);

describe.each([
  ['English', DocumentationPlatformsPage],
  ['Arabic', ArabicDocumentationPlatformsPage],
] as const)('examples in the %s platform guide', (_language, Page) => {
  const examples = () => [...parse(renderToStaticMarkup(<Page />)).querySelectorAll('pre')].map((block) => block.textContent ?? '');

  it('shows two short code blocks', () => {
    expect(examples()).toHaveLength(2);
    for (const example of examples()) expect(example.split('\n').length).toBeLessThanOrEqual(15);
  });

  it('sets a direction the reader applies, and would not have chosen itself', async () => {
    const source = examples()[0] ?? '';
    const set = await reader(source);
    expect(set.querySelector('p')?.closest('[dir]')?.getAttribute('dir')).toBe('rtl');
    expect(set.querySelector('code')?.getAttribute('dir')).toBe('ltr');

    const paragraph = source.split('\n').find((line) => line.includes('`')) ?? '';
    const inferred = (await reader(paragraph)).querySelector('p');
    expect(inferred?.getAttribute('dir')).toBe('ltr');
  });

  it('shows the notice the reader renders for a missing translation', () => {
    const shown = parse(examples()[1] ?? '');
    const actual = parse(
      renderToStaticMarkup(<LanguageFallbackNotice requested="ar" shown="en" href="/getting-started" attributes={{ lang: 'ar', dir: 'rtl' }} />),
    );
    const article = shown.querySelector('article');
    expect([article?.getAttribute('lang'), article?.getAttribute('dir')]).toEqual(['en', 'ltr']);
    const note = article?.firstElementChild;
    const actualNote = actual.querySelector('[role="note"]');
    for (const name of ['role', 'lang', 'dir']) expect(note?.getAttribute(name)).toBe(actualNote?.getAttribute(name));
    expect(text(note?.querySelector('p'))).toBe(text(actualNote?.querySelector('p')));
    expect(text(note?.querySelector('a'))).toBe(text(actualNote?.querySelector('a')));
    for (const name of ['href', 'hreflang'])
      expect(note?.querySelector('a')?.getAttribute(name)).toBe(actualNote?.querySelector('a')?.getAttribute(name));
  });
});
