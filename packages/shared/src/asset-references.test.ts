import { describe, expect, it } from 'vitest';
import { AssetReferenceBudget, assetReferenceIndexBuild, buildAssetReferencesSync, pageReferencesAsset } from './asset-references';
import type { SiteSnapshot, SnapshotPage } from './site';

const KEY = 'projects/project-1/assets/ab12-diagram.png';
const URL_PATH = `/api/public/assets/${KEY}`;

const page = (id: string, content: string, over: Partial<SnapshotPage> = {}): SnapshotPage => ({
  id,
  parentId: null,
  versionId: 'v',
  updatedAt: '',
  languageCode: 'en',
  kind: 'PAGE',
  title: id,
  slug: id,
  path: id,
  icon: null,
  description: null,
  content,
  config: null,
  translationKey: null,
  position: 0,
  hidden: false,
  ...over,
});
const snapshot = (pages: SnapshotPage[], over: Partial<SiteSnapshot> = {}): SiteSnapshot => ({
  project: { id: 'project-1', name: 'Docs', slug: 'docs', config: {}, icon: null, description: null, languages: [], versions: [] },
  pages,
  generatedAt: '',
  ...over,
});
const finds = (content: string, key = KEY) =>
  pageReferencesAsset(
    buildAssetReferencesSync(snapshot([page('one', content)]), () => undefined),
    key,
    new Set(['one']),
    new AssetReferenceBudget(1_000_000),
  );

describe('finding a stored file in published text', () => {
  it.each([
    ['a Markdown image', `![Diagram](${URL_PATH})`],
    ['a Markdown link with a title', `[Diagram](${URL_PATH} "The diagram")`],
    ['a Markdown link in angle brackets', `[Diagram](<${URL_PATH}>)`],
    ['a reference definition', `[diagram]: ${URL_PATH} 'The diagram'`],
    ['a full stop', `See ${URL_PATH}.`],
    ['an ellipsis', `See ${URL_PATH}...`],
    ['a comma', `See ${URL_PATH}, then go on.`],
    ['a colon', `${URL_PATH}: the diagram`],
    ['a semicolon', `${URL_PATH}; the diagram`],
    ['an exclamation mark', `Look at ${URL_PATH}!`],
    ['a question mark', `Did you see ${URL_PATH}?`],
    ['a closing bracket', `(see ${URL_PATH})`],
    ['a closing square bracket', `[see ${URL_PATH}]`],
    ['a closing bracket and a full stop', `(see ${URL_PATH}).`],
    ['a query string', `![Diagram](${URL_PATH}?w=100&h=200)`],
    ['a fragment', `[Diagram](${URL_PATH}#page=2)`],
    ['a trailing slash', `[Diagram](${URL_PATH}/)`],
    ['emphasis with underscores', `_${URL_PATH}_`],
    ['strikethrough', `~~${URL_PATH}~~`],
    ['bold', `**${URL_PATH}**`],
    ['code', `\`${URL_PATH}\``],
    ['a table cell', `| ${URL_PATH}|`],
    ['Arabic punctuation', `انظر ${URL_PATH}، ثم تابع`],
    ['a double-quoted attribute', `<img src="${URL_PATH}" alt="">`],
    ['a single-quoted attribute', `<img src='${URL_PATH}' alt=''>`],
    ['an unquoted attribute', `<img src=${URL_PATH}>`],
    ['a JSX expression', `<Image src={"${URL_PATH}"} />`],
    ['a srcset', `<img srcset="${URL_PATH} 1x, ${URL_PATH}?w=2 2x">`],
    ['a style', `<div style="background:url(${URL_PATH});color:red">`],
    ['an escaped quote (&quot;)', `src=&quot;${URL_PATH}&quot;`],
    ['an escaped quote (&#34;)', `src=&#34;${URL_PATH}&#34;`],
    ['an escaped quote (&#x27;)', `src=&#x27;${URL_PATH}&#x27;`],
    ['an escaped angle bracket', `&lt;${URL_PATH}&gt;`],
    ['an escaped ampersand', `/image?url=${URL_PATH}&amp;w=100`],
    ['a following parameter', `/image?url=${URL_PATH}&w=100`],
    ['quotes in JSON', `{\\"src\\":\\"${URL_PATH}\\"}`],
    ['slashes escaped in JSON', URL_PATH.replaceAll('/', '\\/')],
    ['characters escaped in Markdown', URL_PATH.replaceAll('-', '\\-').replaceAll('.', '\\.')],
    ['slashes as entities', URL_PATH.replaceAll('/', '&#47;')],
    ['a percent-encoded address', `/image?url=${encodeURIComponent(URL_PATH)}&w=100`],
    ['a percent-encoded name', '![Diagram](/api/public/assets/projects/project-1/assets/ab12%2Ddiagram%2Epng)'],
    ['a full address', `![Diagram](https://docs.example.com${URL_PATH})`],
  ])('finds it next to or inside %s', (_case, content) => {
    expect(finds(content)).toBe(true);
  });

  it('keeps an unusual ending that belongs to the name', () => {
    expect(finds(`![](/api/public/assets/${KEY}@2x)`, `${KEY}@2x`)).toBe(true);
    expect(finds(`![](/api/public/assets/${KEY}@2x)`)).toBe(false);
    expect(finds(`![](/api/public/assets/${KEY}!w700)`, `${KEY}!w700`)).toBe(true);
  });

  it('does not find another file', () => {
    expect(finds(`![](${URL_PATH})`, 'projects/project-1/assets/ab12-diagram.pn')).toBe(false);
    expect(finds(`![](${URL_PATH})`, 'projects/project-1/assets/ab12-diagram')).toBe(false);
    expect(finds(`![](${URL_PATH})`, 'projects/project-2/assets/ab12-diagram.png')).toBe(false);
  });
});

describe('the files readers can reach', () => {
  const key = (name: string) => `projects/project-1/assets/${name}`;
  const image = (name: string) => `![](/api/public/assets/${key(name)})`;
  const readerKeys = (source: SiteSnapshot, stored?: string[] | null) => {
    const build = assetReferenceIndexBuild(source, undefined, stored);
    let step = build.next();
    while (!step.done) step = build.next();
    return step.value.readerKeys;
  };

  it('lists the files of visible pages, also when a hidden page uses them too', () => {
    const source = snapshot([
      page('visible', `${image('visible.png')} ${image('shared.png')}`, { config: { seo: { ogImage: `/api/public/assets/${key('social.png')}` } } }),
      page('hidden', `${image('hidden.png')} ${image('shared.png')}`, { hidden: true }),
      page('below', image('below.png'), { parentId: 'hidden' }),
      page('group', '', { kind: 'GROUP', icon: `/api/public/assets/${key('group.svg')}` }),
      page('arabic', image('arabic.png'), { languageCode: 'ar' }),
      page('old', image('old.png'), { versionId: 'v1' }),
    ]);
    expect(readerKeys(source)).toEqual(['arabic.png', 'below.png', 'group.svg', 'old.png', 'shared.png', 'social.png', 'visible.png'].map(key));
  });

  it('lists the files of the API reference and of published redirects', () => {
    const source = snapshot([], {
      openapi: {
        title: 'API',
        path: 'api',
        contentHash: 'h',
        updatedAt: '',
        document: { info: { description: image('api.png'), 'x-logo': { url: `/api/public/assets/${key('logo.svg')}` } } },
      },
    });
    source.project.config = { redirects: [{ from: '/manual', to: `/api/public/assets/${key('manual.pdf')}` }] };
    expect(readerKeys(source)).toEqual(['api.png', 'logo.svg', 'manual.pdf'].map(key));
  });

  it('finds an imported file whose name has characters an address usually has not', () => {
    const stored = [key('imports/gitbook-1-screenshot-10-30.45 pm'), key('imports/gitbook-2-a.png,w_100'), key('imports/gitbook-3-unused.4 pm')];
    const source = snapshot([
      page(
        'one',
        `![](/api/public/assets/${key('imports/gitbook-1-screenshot-10-30.45%20pm')}) ![](</api/public/assets/${key('imports/gitbook-2-a.png,w_100')}>)`,
      ),
    ]);
    expect(readerKeys(source, stored)).toEqual(expect.arrayContaining(stored.slice(0, 2)));
    expect(readerKeys(source, stored)).not.toContain(stored[2]);
  });

  it('makes no list when the stored names could not be read', () => {
    expect(readerKeys(snapshot([page('one', image('a.png'))]), null)).toBeUndefined();
  });
});
