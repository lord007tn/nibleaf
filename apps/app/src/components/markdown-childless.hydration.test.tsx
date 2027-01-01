// @vitest-environment jsdom
import { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import RichMarkdown from './markdown-rich';

it.each([
  '<svg><input value=x>text',
  '<svg><source>text',
  '<svg><track>text',
  '<File name="a.ts">\n\n## Next\n\nRead [Guide](/guide).',
  '<FileTree>\n<File name="a.ts">\n<File name="b.ts">\n</FileTree>',
  '<FileTree title="src">\n<File name="a.ts" />\n<File name="b.ts">\n</FileTree>',
  '> text\n<File name="g">',
  '<File name="x"> rest',
  'a <Icon name="x"><File name="q"> b',
  '<Icon name="n">\n<File name="g">',
  'w <Icon name="g">\n<Note>N</Note>',
  'w <Icon name="g">\n<Steps><Step>N</Step></Steps>',
  'w <Icon name="g">\n<FileTree><File name="f" /></FileTree>',
])('hydrates %s without rebuilding the article', async (content) => {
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
