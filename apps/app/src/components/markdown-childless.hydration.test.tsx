// @vitest-environment jsdom
import { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import RichMarkdown from './markdown-rich';

it.each(['<svg><input value=x>text', '<svg><source>text', '<svg><track>text'])('hydrates %s without rebuilding the article', async (content) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const article = <RichMarkdown content={content} />;
  const host = document.createElement('div');
  host.innerHTML = renderToString(article);
  const original = host.firstElementChild;
  const errors: unknown[] = [];
  let root: Root | undefined;
  try {
    await act(async () => {
      root = hydrateRoot(host, article, { onRecoverableError: (error) => errors.push(error) });
    });
    expect(errors).toEqual([]);
    expect(host.firstElementChild).toBe(original);
  } finally {
    await act(async () => root?.unmount());
  }
});
