import TurndownService from 'turndown';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  byPublishedAt,
  convertGhostHtml,
  GhostExportError,
  ghostImportSourceUrl,
  ghostItemSlug,
  ghostItemToMarkdown,
  htmlToPlainText,
  isGhostPlaceholder,
  parseGhostExport,
  resolveGhostLanguage,
} from './ghost-mapping';

const post = (over: Record<string, unknown>) => ({
  title: 'Hello world',
  slug: 'hello-world',
  html: '<p>Hi</p>',
  status: 'published',
  ...over,
});

/** Full Ghost export document (`ghost-export.json` shape). */
const fullExport = {
  db: [
    {
      meta: { exported_on: 1_721_000_000_000, version: '5.82.0' },
      data: {
        posts: [
          post({ id: 'post-1', slug: 'first', published_at: '2024-01-01T00:00:00.000Z' }),
          post({ slug: 'draft', status: 'draft' }),
          post({ slug: 'members-only', visibility: 'members' }),
          post({ slug: 'about', type: 'page', published_at: '2024-02-01T00:00:00.000Z' }),
          post({ slug: 'legacy-page', page: 1 }),
        ],
        tags: [
          { id: 'tag-news', name: 'News', slug: 'news' },
          { id: 'tag-en', name: 'English', slug: 'en' },
        ],
        posts_tags: [
          { post_id: 'post-1', tag_id: 'tag-news' },
          { post_id: 'post-1', tag_id: 'tag-en' },
        ],
        users: [{ name: 'author' }],
      },
    },
  ],
};

describe('parseGhostExport', () => {
  it('reads db[0].data, keeps only published items, and splits posts from pages', () => {
    const { posts, pages } = parseGhostExport(fullExport);
    expect(posts.map((p) => p.slug)).toEqual(['first']);
    expect(posts[0]?.tags).toEqual(['news', 'en']);
    expect(pages.map((p) => p.slug)).toEqual(['about', 'legacy-page']);
    expect(parseGhostExport(fullExport).restricted).toBe(1);
  });

  it('accepts the bare inner document and a separate pages collection', () => {
    const { posts, pages } = parseGhostExport({
      data: { posts: [post({ slug: 'a' })], pages: [post({ slug: 'standalone-page' })] },
    });
    expect(posts.map((p) => p.slug)).toEqual(['a']);
    expect(pages.map((p) => p.slug)).toEqual(['standalone-page']);
  });

  it('rejects documents that are not Ghost exports', () => {
    expect(() => parseGhostExport(null)).toThrow(GhostExportError);
    expect(() => parseGhostExport({ hello: 'world' })).toThrow(GhostExportError);
    expect(() => parseGhostExport({ db: [{ data: { posts: 'nope' } }] })).toThrow(GhostExportError);
    expect(() => parseGhostExport({})).toThrow(GhostExportError);
  });

  it('reads empty collections as an empty export', () => {
    expect(parseGhostExport({ posts: [] })).toMatchObject({ posts: [], pages: [] });
    expect(parseGhostExport({ db: [{ data: { posts: [] } }] })).toMatchObject({ posts: [], pages: [] });
  });

  it('extracts excerpt and feature image fields', () => {
    const { posts } = parseGhostExport({
      data: { posts: [post({ custom_excerpt: 'The summary', feature_image: '/content/images/x.png' })] },
    });
    expect(posts[0]?.description).toBe('The summary');
    expect(posts[0]?.featureImage).toBe('/content/images/x.png');
  });
});

describe('ghostImportSourceUrl', () => {
  it('reads and normalizes the dashboard metadata without trusting credentials or non-http schemes', () => {
    expect(ghostImportSourceUrl({ __nibleafImport: { ghostUrl: 'https://ghost.example.com/some/path' } })).toBe('https://ghost.example.com');
    expect(ghostImportSourceUrl({ __nibleafImport: { ghostUrl: 'file:///tmp/ghost' } })).toBeUndefined();
    expect(ghostImportSourceUrl({ __nibleafImport: { ghostUrl: 'https://user:secret@example.com' } })).toBeUndefined();
  });
});

describe('resolveGhostLanguage', () => {
  const item = (tags: string[], title = 'English title') => ({ tags, title, plaintext: null, html: null });

  it('uses an exact language tag and supports a base tag for one regional locale', () => {
    expect(resolveGhostLanguage(item(['news', 'ar']), ['en', 'ar'], 'en')).toEqual({ code: 'ar', reason: 'tag' });
    expect(resolveGhostLanguage(item(['pt']), ['en', 'pt-BR'], 'en')).toEqual({ code: 'pt-BR', reason: 'tag' });
  });

  it('uses Arabic script to disambiguate items carrying both ar and en tags', () => {
    expect(resolveGhostLanguage(item(['ar', 'en'], 'إدارة الحجوزات'), ['en', 'ar'], 'en')).toEqual({ code: 'ar', reason: 'ambiguous-tags' });
    expect(resolveGhostLanguage(item(['ar', 'en']), ['en', 'ar'], 'en')).toEqual({ code: 'en', reason: 'ambiguous-tags' });
  });

  it('falls back to the project default when no configured language tag exists', () => {
    expect(resolveGhostLanguage(item(['news']), ['en', 'ar'], 'en')).toEqual({ code: 'en', reason: 'default' });
  });
});

describe('ghostItemSlug', () => {
  it('keeps Latin slugs verbatim without a fallback', () => {
    expect(ghostItemSlug({ slug: 'hello-world', title: 'Hello' }, 0)).toEqual({ slug: 'hello-world', usedHashFallback: false });
    expect(ghostItemSlug({ slug: '', title: 'From Title' }, 0)).toEqual({ slug: 'from-title', usedHashFallback: false });
  });

  it('gives two Arabic posts distinct, stable hash slugs instead of one shared literal', () => {
    const first = ghostItemSlug({ slug: 'مرحبا-بالعالم', title: 'مرحبا بالعالم' }, 0);
    const second = ghostItemSlug({ slug: 'مقالة-ثانية', title: 'مقالة ثانية' }, 1);
    expect(first.usedHashFallback).toBe(true);
    expect(second.usedHashFallback).toBe(true);
    expect(first.slug).toMatch(/^post-[0-9a-f]{8}$/);
    expect(second.slug).toMatch(/^post-[0-9a-f]{8}$/);
    expect(first.slug).not.toBe(second.slug);
    // Re-import determinism: the hash depends on the item's slug, not its position.
    expect(ghostItemSlug({ slug: 'مرحبا-بالعالم', title: 'مرحبا بالعالم' }, 7).slug).toBe(first.slug);
  });
});

describe('byPublishedAt', () => {
  it('orders oldest first, undated entries last', () => {
    const items = [
      { publishedAt: '2024-03-01T00:00:00.000Z' as string | null, slug: 'c' },
      { publishedAt: null, slug: 'undated' },
      { publishedAt: '2024-01-01T00:00:00.000Z', slug: 'a' },
    ].map((over) => ({
      id: '',
      tags: [],
      title: '',
      html: null,
      lexical: null,
      mobiledoc: null,
      plaintext: null,
      status: null,
      visibility: null,
      featureImage: null,
      description: null,
      ...over,
    }));
    expect([...items].sort(byPublishedAt).map((i) => i.slug)).toEqual(['a', 'c', 'undated']);
  });
});

describe('isGhostPlaceholder', () => {
  it('recognizes the stock Ghost Coming soon post without hiding a real similarly titled article', () => {
    expect(
      isGhostPlaceholder({
        title: 'Coming soon',
        slug: 'coming-soon',
        plaintext: "This is Acme, a brand new site that's just getting started. Things will be up and running here shortly.",
      }),
    ).toBe(true);
    expect(isGhostPlaceholder({ title: 'Coming soon', slug: 'coming-soon', plaintext: 'A real product launch announcement.' })).toBe(false);
  });
});

describe('convertGhostHtml', () => {
  it('keeps plain HTML video embeds and dividers from Ghost exports', () => {
    const result = convertGhostHtml('<p>Tour</p><iframe src="https://youtu.be/abcdefghijk" title="Tour"></iframe><hr><p>Next</p>');
    expect(result.markdown).toContain('<iframe src="https://www.youtube-nocookie.com/embed/abcdefghijk" title="Tour"></iframe>');
    expect(result.markdown).toContain('\n\n---\n\n');
  });

  it('converts headings, emphasis, code blocks, images, and tables to Markdown', () => {
    const html = [
      '<h2>Title</h2>',
      '<p>Some <strong>bold</strong> and <em>italic</em> text.</p>',
      '<pre><code class="language-js">const x = 1;</code></pre>',
      '<figure><img src="/content/images/pic.png" alt="A pic"><figcaption>Caption</figcaption></figure>',
      '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
    ].join('');
    const { markdown, usedFallback } = convertGhostHtml(html);
    expect(usedFallback).toBe(false);
    expect(markdown).toContain('## Title');
    expect(markdown).toContain('**bold**');
    expect(markdown).toContain('_italic_');
    expect(markdown).toContain('```js\nconst x = 1;\n```');
    expect(markdown).toContain('![A pic](/content/images/pic.png)');
    expect(markdown).toContain('| A | B |');
    expect(markdown).toContain('| 1 | 2 |');
  });

  it('resolves ordinary Ghost content image paths against the publication origin', () => {
    const { markdown } = convertGhostHtml('<img src="/content/images/pic.png" alt="A pic">', 'https://ghost.example.com');
    expect(markdown).toContain('![A pic](https://ghost.example.com/content/images/pic.png)');
  });

  it('rewrites __GHOST_URL__ placeholders to relative URLs and flags them', () => {
    const { markdown, hadGhostUrls } = convertGhostHtml('<img src="__GHOST_URL__/content/images/a.png" alt="a">');
    expect(hadGhostUrls).toBe(true);
    expect(markdown).toBe('![a](/content/images/a.png)');
  });

  it('resolves __GHOST_URL__ placeholders against the source publication when provided', () => {
    const { markdown, hadGhostUrls } = convertGhostHtml('<img src="__GHOST_URL__/content/images/a.png" alt="a">', 'https://ghost.example.com');
    expect(hadGhostUrls).toBe(true);
    expect(markdown).toBe('![a](https://ghost.example.com/content/images/a.png)');
  });

  it('preserves legacy help-site links exactly', () => {
    const { markdown } = convertGhostHtml('<p><a href="http://help.joodbooking.com/en/getting-started/">Return to setup</a></p>');
    expect(markdown).toBe('[Return to setup](http://help.joodbooking.com/en/getting-started/)');
  });
});

describe('htmlToPlainText (conversion fallback)', () => {
  it('strips tags, scripts, and entities into readable text', () => {
    const text = htmlToPlainText('<script>evil()</script><h1>Header</h1><p>Line &amp; one</p><p>Line two</p>');
    expect(text).not.toContain('evil');
    expect(text).toContain('Header');
    expect(text).toContain('Line & one');
    expect(text).toContain('Line two');
  });

  it('decodes each original HTML entity only once', () => {
    expect(htmlToPlainText('&amp;lt;script&amp;gt;')).toBe('&lt;script&gt;');
  });
});

describe('ghostItemToMarkdown', () => {
  const paid = '<!--kg-gated-block:begin nonMember:false memberSegment:"status:-free" -->';
  const open = '<!--kg-gated-block:begin nonMember:true memberSegment:"" -->';
  const end = '<!--kg-gated-block:end-->';
  it.each([
    ['paid card', `${paid}<p>PAIDCARD</p>${end}`, 'Open'],
    ['unknown field', `<!--kg-gated-block:begin unknown:true -->private${end}`, 'Open'],
    ['unknown opener', `<!--kg-gated-block:start nonMember:false -->private${end}`, 'Open'],
    ['extra space', `<!--kg-gated-block :begin nonMember:true -->private${end}`, 'Open'],
    ['reordered fields', `<!--kg-gated-block:begin memberSegment:"" nonMember:true -->private${end}`, 'Open'],
    ['uppercase marker', `<!--KG-GATED-BLOCK:BEGIN nonMember:true -->private${end}`, 'Open'],
    ['invalid flag', `<!--kg-gated-block:begin nonMember:trueish -->private${end}`, 'Open'],
    ['missing end', `${open}<p>private</p>`, 'Open'],
    ['public card', `${open}<p>Visible</p>${end}`, 'Open\n\nVisible'],
    ['nested restriction', `${open}<p>A</p>${paid}private${end}<p>B</p>${end}`, 'Open\n\nA\n\nB'],
    ['restricted parent', `${paid}${open}private${end}hidden${end}`, 'Open'],
    ['two cards', `${paid}one${end}<p>Middle</p>${paid}two${end}`, 'Open\n\nMiddle'],
  ])('respects Ghost visibility for %s', async (_name, body, expected) => {
    const { posts } = parseGhostExport({ posts: [{ title: 'Post', html: `<p>Open</p>${body}`, plaintext: 'private' }] });
    const post = posts[0];
    if (!post) throw new Error('Expected a public post');
    expect(await ghostItemToMarkdown(post)).toMatchObject({ markdown: expected });
  });

  it('reports plain-text fallback when converting stored HTML fails', async () => {
    const convert = vi.spyOn(TurndownService.prototype, 'turndown').mockImplementationOnce(() => {
      throw new Error('Synthetic conversion failure');
    });
    try {
      const result = await ghostItemToMarkdown({
        id: 'conversion-failure',
        title: 'Synthetic article',
        slug: 'synthetic-article',
        html: '<p><strong>Preserved text</strong></p>',
        lexical: null,
        mobiledoc: null,
        plaintext: null,
        status: 'published',
        featureImage: null,
        description: null,
        publishedAt: null,
        tags: [],
      });
      expect(result).toMatchObject({ markdown: 'Preserved text', usedFallback: true });
    } finally {
      convert.mockRestore();
    }
  });

  const base = {
    id: 'post',
    tags: [],
    title: 'Post',
    slug: 'post',
    lexical: null,
    mobiledoc: null,
    plaintext: null,
    status: 'published',
    featureImage: null,
    description: null,
    publishedAt: null,
  };

  it('prepends the feature image as a leading Markdown image', async () => {
    const { markdown } = await ghostItemToMarkdown({ ...base, html: '<p>Body</p>', featureImage: '__GHOST_URL__/content/images/hero.png' });
    expect(markdown).toBe('![Post](/content/images/hero.png)\n\nBody');
  });

  it('resolves feature-image placeholders using the source publication URL', async () => {
    const { markdown } = await ghostItemToMarkdown(
      { ...base, html: '<p>Body</p>', featureImage: '__GHOST_URL__/content/images/hero.png' },
      'https://ghost.example.com',
    );
    expect(markdown).toBe('![Post](https://ghost.example.com/content/images/hero.png)\n\nBody');
  });

  it('falls back to plaintext when there is no rich editor document', async () => {
    const { markdown, usedFallback } = await ghostItemToMarkdown({ ...base, html: null, plaintext: 'Just text' });
    expect(markdown).toBe('Just text');
    expect(usedFallback).toBe(false);
  });

  const lexical = JSON.stringify({
    root: {
      children: [
        {
          children: [{ detail: 0, format: 0, mode: 'normal', style: '', text: 'Lexical body', type: 'text', version: 1 }],
          direction: null,
          format: '',
          indent: 0,
          type: 'paragraph',
          version: 1,
        },
      ],
      direction: null,
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  });
  const mobiledoc = JSON.stringify({
    version: '0.3.1',
    atoms: [],
    cards: [],
    markups: [],
    sections: [[1, 'p', [[0, [], 0, 'Mobiledoc body']]]],
  });

  // The first render loads and initializes Ghost's renderers, CPU-bound work
  // that a loaded machine can't be expected to finish inside one test's
  // timeout (#330). Do it once here, outside the test, which then measures
  // only the conversion.
  beforeAll(async () => {
    await ghostItemToMarkdown({ ...base, html: null, lexical });
    await ghostItemToMarkdown({ ...base, html: null, mobiledoc });
  }, 120_000);

  it('uses Ghost official renderers for Lexical and legacy Mobiledoc exports', async () => {
    await expect(ghostItemToMarkdown({ ...base, html: null, lexical })).resolves.toMatchObject({ markdown: 'Lexical body', usedFallback: false });
    await expect(ghostItemToMarkdown({ ...base, html: null, mobiledoc })).resolves.toMatchObject({ markdown: 'Mobiledoc body', usedFallback: false });
  });

  const everyone = { web: { nonMember: true, memberSegment: 'status:free,status:-free' }, email: { memberSegment: 'status:free,status:-free' } };
  const intro = { type: 'html', version: 1, html: '<p>Intro</p>' };
  const unknown = { type: 'image', version: 1, src: 'https://example.org/photo.jpg' };
  const lexicalPost = (children: unknown[]) => ({
    ...base,
    html: null,
    plaintext: 'Intro and the rest',
    lexical: JSON.stringify({ root: { ...JSON.parse(lexical).root, children } }),
  });

  it('keeps public HTML card links and images', async () => {
    const html = '<p>Keep <a href="https://example.org/guide">this link</a></p><img alt="Photo" src="https://example.org/photo.jpg">';
    await expect(ghostItemToMarkdown(lexicalPost([{ ...intro, html, visibility: everyone }]))).resolves.toMatchObject({
      markdown: 'Keep [this link](https://example.org/guide)\n\n![Photo](https://example.org/photo.jpg)',
      usedFallback: false,
      omitted: false,
    });
  });

  it('reports cards Ghost hides for an unknown web segment and never recovers them from plaintext', async () => {
    const visibility = { ...everyone, web: { nonMember: true, memberSegment: 'unknown' } };
    const hidden = { ...intro, visibility };
    for (const nodes of [[hidden], [unknown, hidden]]) {
      await expect(ghostItemToMarkdown(lexicalPost(nodes))).resolves.toMatchObject({ markdown: '', omitted: true, usedFallback: false });
    }
  });

  it.each([
    [{ emailOnly: false, segment: '' }, true],
    [{ emailOnly: true, segment: '' }, false],
    [{ showOnWeb: true, showOnEmail: false, segment: '' }, true],
    [{ showOnWeb: false, showOnEmail: true, segment: '' }, false],
    [{ unknown: true }, false],
  ] as const)('checks older and unknown visibility shapes (%#)', async (visibility, visible) => {
    const result = await ghostItemToMarkdown(lexicalPost([{ ...intro, visibility }]));
    expect(result).toMatchObject({ markdown: visible ? 'Intro' : '', omitted: !visible });
  });

  it.each([
    [intro, { type: 'paragraph', version: 1, children: [{ type: 'extended-text', version: 1, text: 'Rest' }] }],
    [unknown, { ...intro, visibility: everyone }],
    [intro, unknown],
  ])('falls back to the full public post when Lexical cannot parse every node (%#)', async (first, second) => {
    const result = await ghostItemToMarkdown(lexicalPost([first, second]));
    expect(result).toMatchObject({ markdown: 'Intro and the rest', usedFallback: true, omitted: false });
  });

  it('refuses plaintext if a nested restriction or a marker survives outside the rendered nodes', async () => {
    const nested = { type: 'paragraph', children: [{ ...intro, visibility: { web: { nonMember: false } } }] };
    for (const post of [
      lexicalPost([unknown, nested]),
      { ...lexicalPost([unknown]), description: paid },
      { ...lexicalPost([unknown]), lexical: '{broken' },
    ]) {
      expect(await ghostItemToMarkdown(post)).toMatchObject({ markdown: '', omitted: true });
    }
  });

  it('checks card visibility before rendering either JSON format', async () => {
    const cards = [true, false].map((nonMember) => ({
      html: nonMember ? '<p>Visible</p>' : '<p>Private</p>',
      visibility: { web: { nonMember, memberSegment: 'status:-free' }, email: { memberSegment: 'status:-free' } },
    }));
    const root = { ...JSON.parse(lexical).root, children: cards.map((card) => ({ ...card, type: 'html', version: 1 })) };
    const legacy = {
      ...JSON.parse(mobiledoc),
      cards: cards.map((card) => ['html', card]),
      sections: [
        [10, 0],
        [10, 1],
      ],
    };
    for (const source of [{ lexical: JSON.stringify({ root }) }, { mobiledoc: JSON.stringify(legacy) }]) {
      const result = await ghostItemToMarkdown({ ...base, ...source, html: null, plaintext: 'Private' });
      expect(result).toMatchObject({ markdown: 'Visible', omitted: true });
    }
  });

  it('never falls back to an unrestricted copy when protected JSON fails to render', async () => {
    for (const source of [{ lexical: '{"visibility":' }, { mobiledoc: '{"visibility":' }]) {
      const result = await ghostItemToMarkdown({ ...base, ...source, html: null, plaintext: 'Private' });
      expect(result).toMatchObject({ markdown: '', omitted: true });
    }
  });

  it('preserves Arabic headings, formatting and links through the Lexical renderer', async () => {
    const text = (value: string, format = 0) => ({ detail: 0, format, mode: 'normal', style: '', text: value, type: 'text', version: 1 });
    const document = JSON.stringify({
      root: {
        children: [
          { children: [text('مرحبا بالعالم')], direction: 'rtl', format: '', indent: 0, tag: 'h2', type: 'heading', version: 1 },
          {
            children: [
              text('Bold', 1),
              text(' and '),
              {
                children: [text('Guide')],
                direction: null,
                format: '',
                indent: 0,
                rel: null,
                target: null,
                title: null,
                type: 'link',
                url: 'https://docs.example.invalid/guide',
                version: 1,
              },
            ],
            direction: null,
            format: '',
            indent: 0,
            type: 'paragraph',
            version: 1,
          },
        ],
        direction: null,
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
      },
    });
    await expect(ghostItemToMarkdown({ ...base, html: null, lexical: document })).resolves.toMatchObject({
      markdown: '## مرحبا بالعالم\n\n**Bold** and [Guide](https://docs.example.invalid/guide)',
      usedFallback: false,
    });
  });

  it('preserves Arabic headings, formatting and links through the Mobiledoc renderer', async () => {
    const document = JSON.stringify({
      version: '0.3.1',
      atoms: [],
      cards: [],
      markups: [['strong'], ['a', ['href', 'https://docs.example.invalid/guide']]],
      sections: [
        [1, 'h2', [[0, [], 0, 'مرحبا بالعالم']]],
        [
          1,
          'p',
          [
            [0, [0], 1, 'Bold'],
            [0, [], 0, ' and '],
            [0, [1], 1, 'Guide'],
          ],
        ],
      ],
    });
    await expect(ghostItemToMarkdown({ ...base, html: null, mobiledoc: document })).resolves.toMatchObject({
      markdown: '## مرحبا بالعالم\n\n**Bold** and [Guide](https://docs.example.invalid/guide)',
      usedFallback: false,
    });
  });
});
