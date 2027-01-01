import { describe, expect, it } from 'vitest';
import { resolveGitBookRepoPath, rewriteGitBookImages } from './gitbook-assets';
import {
  ensureGitBookReadme,
  findGitBookSpace,
  inferGitBookNavigation,
  parseGitBookConfig,
  parseGitBookSummary,
  planGitBookNavigation,
  planGitBookRedirects,
} from './gitbook-mapping';

describe('findGitBookSpace / parseGitBookConfig', () => {
  it('prefers the config in the requested folder and resolves root/structure from it', () => {
    const paths = ['.gitbook.yaml', 'spaces/api/.gitbook.yaml', 'spaces/api/docs/INDEX.md'];
    expect(findGitBookSpace(paths)).toEqual({ configPath: '.gitbook.yaml', directory: '' });
    const space = findGitBookSpace(paths, 'spaces/api/');
    expect(space).toEqual({ configPath: 'spaces/api/.gitbook.yaml', directory: 'spaces/api' });
    const { config, warnings } = parseGitBookConfig(
      'root: ./docs/\nstructure:\n  readme: INDEX.md\n  summary: TOC.md\nredirects:\n  old/page: new/page.md\n',
      space?.configPath,
      space?.directory ?? '',
    );
    expect(warnings).toEqual([]);
    expect(config).toEqual({
      configPath: 'spaces/api/.gitbook.yaml',
      root: 'spaces/api/docs',
      readme: 'INDEX.md',
      summary: 'TOC.md',
      redirects: [{ from: 'old/page', to: 'new/page.md' }],
    });
  });

  it('falls back to the shallowest SUMMARY.md and rejects escaping paths', () => {
    expect(findGitBookSpace(['book/SUMMARY.md', 'book/a/SUMMARY.md'])).toEqual({ directory: 'book' });
    expect(findGitBookSpace([], '../etc')).toBeUndefined();
    const { config, warnings } = parseGitBookConfig('root: ../../outside', '.gitbook.yaml', '');
    expect(config.root).toBe('');
    expect(warnings).toHaveLength(1);
  });

  it.each(['root: [', 'just some text', '- a list'])('uses the defaults for settings it cannot read, with a warning: %s', (raw) => {
    const { config, warnings } = parseGitBookConfig(raw, '.gitbook.yaml', '');
    expect(config).toMatchObject({ root: '', readme: 'README.md', summary: 'SUMMARY.md', redirects: [] });
    expect(warnings).toHaveLength(1);
  });

  it.each(['', '# nothing set yet'])('accepts an empty settings file: %j', (raw) => {
    expect(parseGitBookConfig(raw, '.gitbook.yaml', '').warnings).toEqual([]);
  });
});

describe('parseGitBookSummary', () => {
  it('builds sections and nested pages, with labels and relative paths', () => {
    const { sections, warnings } = parseGitBookSummary(
      [
        '# Table of contents',
        '',
        '* [Welcome](README.md)',
        '',
        '## Guides <a href="#guides" id="guides"></a>',
        '',
        '* [Getting started](guides/README.md "Start here")',
        '  * [Install](<guides/install guide.md>)',
        '    * [Linux](guides/linux.md)',
        '  * [Configure](guides/configure.md)',
        '* [GitHub](https://github.com/acme)',
        '* [Twice](guides/configure.md)',
        '* [Configure options](guides/configure.md#options)',
      ].join('\n'),
    );
    expect(sections).toEqual([
      { nodes: [{ kind: 'page', path: 'README.md', title: 'Welcome', children: [] }] },
      {
        title: 'Guides',
        nodes: [
          {
            kind: 'page',
            path: 'guides/README.md',
            title: 'Getting started',
            label: 'Start here',
            children: [
              {
                kind: 'page',
                path: 'guides/install guide.md',
                title: 'Install',
                children: [{ kind: 'page', path: 'guides/linux.md', title: 'Linux', children: [] }],
              },
              { kind: 'page', path: 'guides/configure.md', title: 'Configure', children: [] },
            ],
          },
        ],
      },
    ]);
    expect(warnings).toHaveLength(3);
    expect(warnings[2]).toMatch(/section shortcuts are not imported/);
  });
});

describe('inferGitBookNavigation', () => {
  it('turns folders into README pages or groups, ignoring .gitbook and SUMMARY', () => {
    const sections = inferGitBookNavigation(
      [
        'docs/README.md',
        'docs/b.md',
        'docs/a.md',
        'docs/guides/README.md',
        'docs/guides/x.md',
        'docs/ref/y.md',
        'docs/.gitbook/includes/z.md',
        'docs/SUMMARY.md',
      ],
      'docs',
      'README.md',
      'SUMMARY.md',
    );
    expect(sections[0]?.nodes.map((node) => [node.kind, node.kind === 'page' ? node.path : node.title, node.children.length])).toEqual([
      ['page', 'README.md', 0],
      ['page', 'a.md', 0],
      ['page', 'b.md', 0],
      ['page', 'guides/README.md', 1],
      ['group', 'Ref', 1],
    ]);
  });
});

describe('planGitBookNavigation', () => {
  it('keeps GitBook URLs: sections are categories, folder READMEs use the folder slug', () => {
    const { sections } = parseGitBookSummary(
      '* [Welcome](README.md)\n\n## Guides\n\n* [Guides](guides/README.md)\n  * [Setup](guides/setup.md)\n* [Setup again](other/setup.md)\n',
    );
    const { nodes, routes, warnings } = planGitBookNavigation(ensureGitBookReadme(sections, 'README.md', true), 'README.md');
    expect(nodes.map((node) => [node.slug, node.route, node.category])).toEqual([
      ['welcome', '/welcome', undefined],
      ['guides', '/guides', 'Guides'],
      ['setup', '/setup', 'Guides'],
    ]);
    expect(nodes[1]?.children[0]?.route).toBe('/guides/setup');
    expect(routes.get('guides')).toBe('/guides');
    expect(routes.get('guides/README')).toBe('/guides');
    expect(routes.get('.')).toBe('/welcome');
    expect(warnings).toEqual([]);
  });

  it('disambiguates sibling slug collisions deterministically', () => {
    const { sections } = parseGitBookSummary('* [A](a/intro.md)\n* [B](b/intro.md)\n');
    const { nodes, warnings } = planGitBookNavigation(sections, 'README.md');
    expect(nodes.map((node) => node.slug)).toEqual(['intro', 'b-intro']);
    expect(warnings).toHaveLength(1);
  });

  it('names the group when a page has the same slug', () => {
    const { warnings } = planGitBookNavigation(
      [
        {
          nodes: [
            { kind: 'group', title: 'FAQ: billing', children: [] },
            { kind: 'page', path: 'faq-billing.md', title: 'FAQ', children: [] },
          ],
        },
      ],
      'README.md',
    );
    expect(warnings[0]).toContain('"FAQ: billing" and "faq-billing.md"');
  });

  it('prepends a README missing from SUMMARY.md', () => {
    const sections = ensureGitBookReadme([{ nodes: [{ kind: 'page', path: 'a.md', title: 'A', children: [] }] }], 'README.md', true);
    expect(sections[0]?.nodes[0]).toMatchObject({ path: 'README.md' });
  });
});

describe('planGitBookRedirects', () => {
  const routes = new Map([['guides/setup', '/guides/setup']]);
  const setup = { from: '/old/setup', to: '/guides/setup' };

  it('maps redirects to imported routes and reports unknown destinations', () => {
    const redirects = [
      { from: '/old/setup/', to: 'guides/setup.md' },
      { from: 'gone', to: 'missing.md' },
    ];
    const { apply, rules, warnings } = planGitBookRedirects(redirects, routes, false);
    expect(apply).toEqual([setup]);
    expect(rules).toEqual([
      { from: 'gone', to: 'missing.md', status: 'no_destination' },
      { ...setup, status: 'applied' },
    ]);
    expect(warnings).toEqual([expect.stringContaining('"gone"'), 'Applied 1 redirect from .gitbook.yaml.']);
  });

  it('keeps the redirects a site already has', () => {
    const plan = planGitBookRedirects([{ from: 'old/setup', to: 'guides/setup.md' }], routes, true);
    expect(plan.apply).toBeUndefined();
    expect(plan.rules).toEqual([{ ...setup, status: 'kept_existing' }]);
  });

  it('drops the ones over the limit, and all of them when one is invalid', () => {
    const many = Array.from({ length: 101 }, (_, index) => ({ from: `old-${index}`, to: 'guides/setup.md' }));
    const plan = planGitBookRedirects(many, routes, false);
    expect(plan.apply).toHaveLength(100);
    expect(plan.rules.filter(({ status }) => status === 'over_limit')).toEqual([{ from: '/old-100', to: '/guides/setup', status: 'over_limit' }]);
    const twice = planGitBookRedirects(
      [many[0], { from: '/old-0/', to: 'guides/setup.md' }].flatMap((rule) => rule ?? []),
      routes,
      false,
    );
    expect(twice.apply).toBeUndefined();
    expect(twice.warnings.join()).toContain('/old-0');
    expect(twice.rules.map(({ status }) => status)).toEqual(['invalid', 'invalid']);
  });
});

describe('GitBook assets', () => {
  const blobs = new Set(['docs/.gitbook/assets/image (1).png', 'docs/guides/local.png']);

  it('resolves relative, root-absolute, and misplaced .gitbook/assets references', () => {
    expect(resolveGitBookRepoPath('../.gitbook/assets/image%20(1).png', 'docs/guides/page.md', blobs, 'docs')).toBe(
      'docs/.gitbook/assets/image (1).png',
    );
    expect(resolveGitBookRepoPath('/.gitbook/assets/image (1).png', 'docs/guides/page.md', blobs, 'docs')).toBe('docs/.gitbook/assets/image (1).png');
    expect(resolveGitBookRepoPath('.gitbook/assets/image (1).png', 'docs/guides/page.md', blobs, 'docs')).toBe('docs/.gitbook/assets/image (1).png');
    expect(resolveGitBookRepoPath('../../../etc/passwd', 'docs/page.md', blobs, 'docs')).toBeUndefined();
  });

  it('rewrites bracketed and bare image paths to encoded raw URLs', () => {
    const rawUrl = (path: string) => `https://raw.example/${path.split('/').map(encodeURIComponent).join('/')}`;
    const { content, missing } = rewriteGitBookImages(
      '![a](<../.gitbook/assets/image (1).png>) ![b](local.png "Title") ![c](nope.png)\n\n```\n![d](local.png)\n```',
      'docs/guides/page.md',
      blobs,
      'docs',
      rawUrl,
    );
    expect(content).toBe(
      '![a](https://raw.example/docs/.gitbook/assets/image%20%281%29.png) ![b](https://raw.example/docs/guides/local.png "Title") ![c](nope.png)\n\n```\n![d](local.png)\n```',
    );
    expect(missing).toEqual(['nope.png']);
  });

  it('rewrites an image inside a link and leaves the link alone', () => {
    const { content, missing } = rewriteGitBookImages(
      '[![Badge](local.png)](https://x.io) [![Gone](nope.png)](https://x.io)',
      'docs/guides/page.md',
      blobs,
      'docs',
      (path) => `https://raw.example/${path}`,
    );
    expect(content).toBe('[![Badge](https://raw.example/docs/guides/local.png)](https://x.io) [![Gone](nope.png)](https://x.io)');
    expect(missing).toEqual(['nope.png']);
  });
});

it('keeps fallback slugs unique across repeated collisions', () => {
  const { nodes, warnings } = planGitBookNavigation(
    [
      {
        nodes: ['a/intro.md', 'b-intro.md', 'b/intro.md', 'b-intro-2.md'].map((path) => ({ kind: 'page' as const, path, title: path, children: [] })),
      },
    ],
    'README.md',
  );
  expect(new Set(nodes.map((node) => node.slug)).size).toBe(4);
  expect(nodes.slice(0, 3).map((node) => node.slug)).toEqual(['intro', 'b-intro', 'b-intro-2']);
  expect(warnings.find((warning) => warning.includes('b/intro.md'))).toContain('imported as "b-intro-2"');
});

it('decodes navigation labels before stripping markup', () => {
  const parsed = parseGitBookSummary('* [&lt;img src=x onerror=alert(1)&gt;Safe](safe.md)', 'SUMMARY.md');
  expect(parsed.sections[0]?.nodes[0]?.title).toBe('Safe');
});

it('infers a lowercase root readme using its actual repository path', () => {
  expect(inferGitBookNavigation(['space/readme.md'], 'space', 'README.md', 'SUMMARY.md')[0]?.nodes).toEqual([
    { kind: 'page', path: 'readme.md', title: 'Introduction', children: [] },
  ]);
});
