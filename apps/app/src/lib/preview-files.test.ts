import { describe, expect, it } from 'vitest';
import { rehypePreviewFiles } from './preview-files';

const FILES = 'https://app.example.test/api/public/git/previews/TOKEN/files/';
const KEY = 'projects/p/assets/photo.png';
const PUBLIC = `/api/public/assets/${KEY}`;
const PREVIEW = `/api/public/git/previews/TOKEN/files/${KEY}`;

type Properties = Record<string, unknown>;
const rendered = (tagName: string, properties: Properties): Properties => {
  const element = { type: 'element', tagName, properties: { ...properties }, children: [] };
  rehypePreviewFiles({ filesUrl: FILES, projectId: 'p' })({ type: 'root', children: [element] });
  return element.properties;
};

describe('files of a pull request preview', () => {
  it.each([
    ['a path', PUBLIC, PREVIEW],
    ['a full address of the app', `https://app.example.test${PUBLIC}`, PREVIEW],
    ['an encoded path', '/api/public/assets/projects%2Fp%2Fassets%2Fphoto.png', PREVIEW],
    ['a dot segment', '/api/public/assets/projects/p/assets/./photo.png', PREVIEW],
    ['a query and a fragment', `${PUBLIC}?w=1#top`, `${PREVIEW}?w=1#top`],
  ])('loads %s from the preview', (_case, src, expected) => {
    expect(rendered('img', { src })).toEqual({ src: expected });
  });

  it.each([
    ['another service given the address', `https://images.example/resize?src=${PUBLIC}`],
    ['another service without a scheme', `//images.example${PUBLIC}`],
    ['another service in its path', `https://images.example${PUBLIC}`],
    ['an address in a query of the app', `/image?src=${PUBLIC}`],
    ['an address in a fragment', `/page#${PUBLIC}`],
    ['the app on another port', `https://app.example.test:8443${PUBLIC}`],
    ['the app without encryption', `http://app.example.test${PUBLIC}`],
    ['a user name that looks like the app', `https://app.example.test@images.example${PUBLIC}`],
    ['another site', '/api/public/assets/projects/other/assets/photo.png'],
    ['an address that leaves the site', '/api/public/assets/projects/p/assets/../../other/assets/photo.png'],
  ])('never gives the token to %s', (_case, address) => {
    for (const [tag, name] of [
      ['img', 'src'],
      ['a', 'href'],
      ['video', 'poster'],
      ['img', 'srcSet'],
    ] as const) {
      expect(rendered(tag, { [name]: address })).toEqual({ [name]: address });
    }
  });

  it('gives links a full address, which the renderer leaves alone', () => {
    expect(rendered('a', { href: PUBLIC })).toEqual({ href: `https://app.example.test${PREVIEW}` });
  });

  it('reads each address of a srcset by itself', () => {
    const srcSet = `${PUBLIC} 1x, https://images.example/resize?src=${PUBLIC} 2x, ${PUBLIC}?w=2 3x`;
    expect(rendered('source', { srcSet })).toEqual({
      srcSet: `${PREVIEW} 1x, https://images.example/resize?src=${PUBLIC} 2x, ${PREVIEW}?w=2 3x`,
    });
  });

  it('leaves text and code alone', () => {
    const text = { type: 'text', value: PUBLIC };
    const code = { type: 'element', tagName: 'code', properties: { title: PUBLIC, dataTitle: PUBLIC }, children: [text] };
    const tree = { type: 'root', children: [code] };
    const before = structuredClone(tree);
    rehypePreviewFiles({ filesUrl: FILES, projectId: 'p' })(tree);
    expect(tree).toEqual(before);
  });
});
