// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Markdown } from '@/components/markdown';
import { LanguageFallbackNotice } from '@/components/site/language-fallback-notice';
import { ArabicDocumentationPlatformsPage } from './arabic-seo';
import { DocumentationPlatformsPage } from './documentation-platforms';
import { DIRECTION_EXAMPLE, FALLBACK_EXAMPLE } from './platform-examples';

const parse = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
};

/** What a reader's browser shows for this Markdown. */
const reader = async (content: string) => {
  const container = document.createElement('div');
  const root = createRoot(container);
  await act(async () => root.render(<Markdown content={content} site={{ projectId: 'docs', lang: 'ar' }} />));
  return container;
};
const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, ' ').trim();

beforeAll(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  await import('@/components/markdown-rich');
}, 60_000);

it.each([
  ['English', DocumentationPlatformsPage],
  ['Arabic', ArabicDocumentationPlatformsPage],
] as const)('shows both examples as short code blocks in the %s platform guide', (_language, Page) => {
  const page = parse(renderToStaticMarkup(<Page />));
  // The mixed-direction passage on the same page has its own code block and its own test.
  const blocks = [...page.querySelectorAll('pre')].filter((block) => !block.closest('[data-example]')).map((block) => block.textContent);
  expect(blocks).toEqual([DIRECTION_EXAMPLE, FALLBACK_EXAMPLE]);
  for (const example of [DIRECTION_EXAMPLE, FALLBACK_EXAMPLE]) expect(example.split('\n').length).toBeLessThanOrEqual(15);
});

describe('platform guide examples', () => {
  it('sets a direction the reader applies, and would not have chosen itself', async () => {
    const set = await reader(DIRECTION_EXAMPLE);
    expect(set.querySelector('p')?.closest('[dir]')?.getAttribute('dir')).toBe('rtl');
    expect(set.querySelector('code')?.getAttribute('dir')).toBe('ltr');

    const paragraph = DIRECTION_EXAMPLE.split('\n').find((line) => line.includes('`')) ?? '';
    const inferred = (await reader(paragraph)).querySelector('p');
    expect(inferred?.getAttribute('dir')).toBe('ltr');
  });

  it('shows the notice the reader renders for a missing translation', () => {
    const shown = parse(FALLBACK_EXAMPLE);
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
