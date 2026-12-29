import { describe, expect, it } from 'vitest';
import {
  AssetReferenceBudget,
  assetKeysIn,
  assetReferenceIndexBuild,
  assetReferenceText,
  buildAssetReferencesSync,
  mentionsAsset,
  pageReferencesAsset,
} from './asset-references';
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

  // What a browser requests for each of these is the stored file's address.
  it.each([
    ['a dot segment', '![](/api/public/assets/projects/project-1/assets/./ab12-diagram.png)'],
    ['a parent segment', '![](/api/public/assets/projects/project-1/assets/old/../ab12-diagram.png)'],
    ['a parent segment before the site', '![](/api/public/assets/projects/other/../project-1/assets/ab12-diagram.png)'],
    ['encoded dot segments', '![](/api/public/assets/projects/project-1/assets/old/%2E%2e/%2e/ab12-diagram.png)'],
    ['a relative address', '![](../../api/public/./assets/projects/project-1/assets/ab12-diagram.png)'],
    [
      'a full address with a port and capitals',
      `<img src="HTTPS://Docs.Example.com:443/api/public/assets/projects/project-1/./assets/ab12-diagram.png">`,
    ],
    ['mixed-case percent-encoding', '![](/api/public/assets/projects%2fproject-1%2Fassets%2fab12%2ddiagram%2Epng)'],
    ['backslashes for slashes', '<img src="/api\\public\\assets\\projects\\project-1\\assets\\ab12-diagram.png">'],
    ['a long hexadecimal reference', '<img src="/api/public/assets/projects/project-1/assets/ab12&#x002D;diagram.png">'],
    ['a long decimal reference', '<img src="/api/public/assets/projects/project-1/assets/ab12&#0000045;diagram.png">'],
    ['a reference without a semicolon', '<img src="/api/public/assets/projects/project-1/assets/ab12&#45diagram.png">'],
    ['named references', '<img src="&sol;api/public/assets/projects&sol;project-1/assets/ab12-diagram&period;png">'],
    ['a referenced dot segment', '<img src="/api/public/assets/projects/project-1/assets/&#46;/ab12-diagram.png">'],
    ['a srcset', `<img srcset="/x.png 1x, /api/public/assets/projects/project-1/assets/./ab12-diagram.png 2x">`],
    ['a style', `<div style="background:url(&quot;/api/public/assets/projects/project-1/assets/./ab12-diagram.png&quot;)">`],
    ['JSON', JSON.stringify({ src: '/api/public/assets/projects/project-1/assets/./ab12-diagram.png' }).replaceAll('/', '\\/')],
  ])('finds it when a browser would: %s', (_case, content) => {
    expect(finds(content)).toBe(true);
  });

  // A browser drops tabs and line breaks inside an address, and trims what stands around it.
  it.each([
    ['a named tab', '&Tab;'],
    ['a numbered tab', '&#9;'],
    ['a tab', '\t'],
    ['a line break', '\n'],
    ['a Windows line break', '\r\n'],
  ])('finds an address with %s inside', (_case, gap) => {
    const upload = 'projects/project-1/assets/A1b2C3d4E5f6G7h8I9_j-pic.png';
    const src = `/api/public/assets/projects/project-1/assets/A1b2C3d4E${gap}5f6G7h8I9_j-pic.png`;
    expect(finds(`First line.\n\n<img src="${src}">\n\nLast line.`, upload)).toBe(true);
    expect(finds(`<img alt="" src="${src.replace('/assets/projects', `/ass${gap}ets/projects`)}">`, upload)).toBe(true);
    expect(assetKeysIn(`<img src="${src}">`, [upload])).toEqual(new Set([upload]));
  });

  it('finds an address with spaces and control characters around it', () => {
    expect(finds(`<img src=" \u0001\t${URL_PATH.replace('/assets/projects', '/./assets/projects')}\u001f\n ">`)).toBe(true);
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
    const stored = ['screenshot-10-30.45 pm', 'a.png,w_100', 'unused.4 pm'].map((name, i) => key(`imports/gitbook-${String(i).repeat(24)}-${name}`));
    const source = snapshot([page('one', `![](/api/public/assets/${stored[0]?.replaceAll(' ', '%20')}) ![](</api/public/assets/${stored[1]}>)`)]);
    expect(readerKeys(source, stored)).toEqual(expect.arrayContaining(stored.slice(0, 2)));
    expect(readerKeys(source, stored)).not.toContain(stored[2]);
  });

  it('counts a file whose own id is anywhere in the text of a visible page, however its address is written', () => {
    const upload = key('V1StGXR8Z5jdHi6BmyTa-team-photo.png');
    const imported = key('imports/gitbook-0123456789abcdef01234567-photo.jpg');
    const other = key('V1StGXR8Z5jdHi6BmyTb-other.png');
    const text = '<Photo id="V1StGXR8Z5jdHi6BmyTa" /> 0123456789abcdef01234567-photo.jpg';
    expect(readerKeys(snapshot([page('one', text)]), [upload, imported, other])).toEqual([imported, upload].sort());
    expect(readerKeys(snapshot([page('one', text, { hidden: true })]), [upload, imported, other])).toEqual([]);
  });

  // An import names a file by the hash of its first address and the name at its last one.
  const [older, newer] = ['old.png', 'new.png'].map((name) => key(`imports/ghost-abcdef0123456789abcdef01-${name}`)) as [string, string];
  it.each([
    [older, newer],
    [newer, older],
  ])('tells imported files with one source hash apart: %s is visible, %s is hidden', (visible, hidden) => {
    const use = (name: string) => `![](/api/public/assets/${name})`;
    const pages = [page('visible', use(visible)), page('hidden', use(hidden), { hidden: true })];
    expect(readerKeys(snapshot(pages), [older, newer])).toEqual([visible]);
    expect(assetKeysIn(use(visible), [older, newer])).toEqual(new Set([visible]));
    expect(mentionsAsset(assetReferenceText(use(visible)), hidden)).toBe(false);
  });

  it('does not count an imported file by its source hash alone, nor by a name that could be two files', () => {
    const list = (text: string, stored: string[]) => readerKeys(snapshot([page('one', text)]), stored);
    expect(list('abcdef0123456789abcdef01', [older])).toEqual([]);
    expect(list('abcdef0123456789abcdef01-old.png', [older, newer])).toEqual([older]);
    expect(list('abcdef0123456789abcdef01-old.png@2x', [older, `${older}@2x`])).toEqual([`${older}@2x`]);
    expect(list('abcdef0123456789abcdef01-old.png@2x', [older])).toEqual([]);
    // The address itself still tells them apart.
    expect(list(`![](/api/public/assets/${older}@2x)`, [older, `${older}@2x`])).toContain(`${older}@2x`);
    expect(list(`![](/api/public/assets/${older}@2x)`, [older, `${older}@2x`])).not.toContain(older);
  });

  describe.each([
    ['an imported file', older],
    ['a file without an id of its own', key('old.png')],
  ])('settings that name %s', (_case, short) => {
    const long = `${short}@2x`;
    const names = (value: unknown, name: string) => mentionsAsset(assetReferenceText(value), name);

    it('name only that file, not one whose name is the start of it', () => {
      expect(names({ logo: `/api/public/assets/${long}` }, long)).toBe(true);
      expect(names({ logo: `/api/public/assets/${long}` }, short)).toBe(false);
      expect(names({ logo: `/api/public/assets/${short}` }, short)).toBe(true);
      expect(names({ logo: `/api/public/assets/${short}` }, long)).toBe(false);
      // The longer name first, then the shorter one.
      expect(names({ banner: `${long} ${short}` }, short)).toBe(true);
    });

    it.each(['?v=2', '#x', ')', ') and more', '"', "'", '>', ' next', '&quot;', '%22', '&w=1', '.', ', then', '\\"', '\n'])(
      'name it when %j follows',
      (after) => {
        expect(names({ banner: { message: `![](/api/public/assets/${short}${after}` } }, short)).toBe(true);
      },
    );
  });

  it('reads a long run of punctuation after a name promptly', () => {
    const run = `${older}${'!'.repeat(200_000)}`;
    const started = performance.now();
    expect(mentionsAsset(`${run}x`, older)).toBe(false);
    expect(mentionsAsset(run, older)).toBe(true);
    expect(mentionsAsset(`${run}x ${older}`, older)).toBe(true);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('lists a visible group’s icon, and not what only its unused settings name', () => {
    const at = (name: string) => `/api/public/assets/${key(name)}`;
    const config = { seo: { ogImage: at('group-social.png') } };
    const group = page('group', image('group-body.png'), { kind: 'GROUP', icon: at('group.svg'), config });
    const source = snapshot([group, page('one', '', { config })]);
    expect(readerKeys(source)).toEqual([key('group-social.png'), key('group.svg')]);
    expect(readerKeys(snapshot([group]))).toEqual([key('group.svg')]);
    // A reader granted the group itself still gets its icon, and only that.
    const index = buildAssetReferencesSync(snapshot([group]), () => undefined);
    const granted = (name: string) => pageReferencesAsset(index, key(name), new Set(['group']), new AssetReferenceBudget(10_000));
    expect(['group.svg', 'group-social.png', 'group-body.png'].map(granted)).toEqual([true, false, false]);
  });

  it('skips an address too long to be a stored file, and reads on', () => {
    const long = `/api/public/assets/${key('a'.repeat(5000))}`;
    const content = `${image('before.png')} ${long} ${image('after.png')} ${key('query.png')}&${'q'.repeat(5000)}`;
    const used = ['after.png', 'before.png', 'query.png'].map(key);
    expect(readerKeys(snapshot([page('one', content)]))).toEqual(expect.arrayContaining(used));
    expect(readerKeys(snapshot([], { openapi: { title: '', path: '', contentHash: '', updatedAt: '', document: { info: content } } }))).toEqual(
      expect.arrayContaining(used),
    );
    expect(assetKeysIn(content, [...used, key('unused.png')])).toEqual(new Set(used));
  });

  it.each([
    ['&fjlig;', 'photo.fj'],
    ['&eacute;', 'photo.é'],
    ['&NotEqualTilde;', 'photo.\u2242\u0338'],
  ])('reads the character reference %s', (reference, name) => {
    const stored = key(`imports/gitbook-0123456789abcdef01234567-${name}`);
    const src = `/api/public/assets/${key('imports/gitbook-0123456789abcdef01234567-photo.')}${reference}`;
    expect(assetKeysIn(`<img src="${src}">`, [stored])).toEqual(new Set([stored]));
  });

  it('makes no list when the stored names could not be read', () => {
    expect(readerKeys(snapshot([page('one', image('a.png'))]), null)).toBeUndefined();
  });
});
