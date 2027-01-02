import { normalizePublicMarkdownContent } from '@nibleaf/shared/public-markdown-content';
import type { SiteSnapshot } from '@nibleaf/shared/site';
import { THEME_PRESET_IDS } from '@nibleaf/shared/themes';
import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdownZip, renderPageMarkdown, renderPdfHtml, renderStaticHtml, selectPublishedAssets } from './render';

const log = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('@nibleaf/logger', () => ({ logger: log }));
afterEach(() => vi.clearAllMocks());

it('keeps the remaining literal tab and code text in rendered quoted fences (#607)', () => {
  const content = '> ```js\n>\t\tconst value = "<script>&#9;</script>";\n> ```';
  const page = { ...required(snapshot.pages[0]), content };
  const data = { ...snapshot, pages: [page] };
  const code = '<pre><code class="language-js">  \tconst value = &quot;&lt;script&gt;&amp;#9;&lt;/script&gt;&quot;;\n</code></pre>';
  expect(renderPageMarkdown(data, page, [])).toContain(code);
  expect(renderPdfHtml(data, [])).toContain(code);
});

describe('content-free export fallback telemetry', () => {
  const fixture = (content: string): SiteSnapshot => ({
    ...snapshot,
    pages: [{ ...required(snapshot.pages[0]), id: 'page_688', title: 'PRIVATE_TITLE', description: 'PRIVATE_SUMMARY', content }],
  });

  it('logs the page id once when the HTML renderer takes a literal fallback', () => {
    const data = fixture('<script>PRIVATE_BODY</script>');
    expect(renderPageMarkdown(data, required(data.pages[0]), [])).toBe('<p>&lt;script&gt;PRIVATE_BODY&lt;/script&gt;</p>\n');
    expect(log.info.mock.calls).toEqual([[{ pageId: 'page_688' }, 'Export literal-text fallback']]);
  });

  it('wires the PDF renderer without including content or metadata in its signal', () => {
    const data = fixture('<script>PRIVATE_BODY</script>');
    const html = renderPdfHtml(data, []);
    expect(html).toContain('<p>&lt;script&gt;PRIVATE_BODY&lt;/script&gt;</p>\n');
    expect(log.info.mock.calls).toEqual([[{ pageId: 'page_688' }, 'Export literal-text fallback']]);
  });

  it('reports each static HTML, search, Markdown and llms fallback once', () => {
    const data = fixture('> ~~~\n> PRIVATE_BODY\n  -->\n  > <SCRIPT>\n  > <script>\n</style>');
    const files = unzipSync(renderStaticHtml(data, []).bytes);
    expect(Object.keys(files)).toContain('llms-full.txt');
    // One HTML render, search projection, .md, and two llms-full projections.
    expect(log.info.mock.calls).toEqual(Array.from({ length: 5 }, () => [{ pageId: 'page_688' }, 'Export literal-text fallback']));
  });

  it('emits nothing for normal HTML, PDF or static exports, or the source ZIP', () => {
    const data = fixture('Normal **prose** and `code`.');
    renderPageMarkdown(data, required(data.pages[0]), []);
    renderPdfHtml(data, []);
    renderStaticHtml(data, []);
    renderMarkdownZip(fixture('<script>PRIVATE_BODY</script>'), []);
    expect(log.info).not.toHaveBeenCalled();
  });
});

const snapshot: SiteSnapshot = {
  project: {
    id: 'project_public',
    name: 'دليل المنتج',
    slug: 'guide',
    description: 'Published docs',
    icon: null,
    config: null,
    languages: [{ code: 'ar', label: 'العربية', direction: 'RTL', isDefault: true, enabled: true, config: null }],
    versions: [{ id: 'branch_main', name: 'main', slug: 'main', isDefault: true }],
  },
  generatedAt: '2026-08-16T00:00:00.000Z',
  pages: [
    {
      id: 'intro',
      parentId: null,
      versionId: 'branch_main',
      languageCode: 'ar',
      kind: 'PAGE',
      title: 'مقدمة',
      slug: 'intro',
      path: 'intro',
      icon: null,
      description: null,
      content:
        '# أهلاً\n\n[التالي](/setup)\n\n![صورة](/api/public/assets/projects/project_public/assets/logo.png)\n\n<script>globalThis.stolen=true</script>',
      config: null,
      translationKey: null,
      position: 0,
      hidden: false,
      updatedAt: '2026-08-16T00:00:00.000Z',
    },
    {
      id: 'setup',
      parentId: null,
      versionId: 'branch_main',
      languageCode: 'ar',
      kind: 'PAGE',
      title: 'الإعداد',
      slug: 'setup',
      path: 'setup',
      icon: null,
      description: null,
      content: '| أ | ب |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst ok = true\n```',
      config: null,
      translationKey: null,
      position: 1,
      hidden: false,
      updatedAt: '2026-08-16T00:00:00.000Z',
    },
  ],
};

const themedSnapshot: SiteSnapshot = {
  ...snapshot,
  project: {
    ...snapshot.project,
    config: {
      theme: {
        preset: 'signal',
        colors: { light: { accent: '#4f46e5', accentForeground: '#ffffff', focus: '#4f46e5' } },
      },
      styling: { theme: 'light' },
      typography: { bodyFont: 'نسق عربي', headingFont: 'Noto Sans Arabic', codeFont: 'JetBrains Mono', baseSize: '17', leading: '1.9' },
    },
  },
};

const assets = [
  {
    key: 'projects/project_public/assets/logo.png',
    url: '/api/public/assets/projects/project_public/assets/logo.png',
    contentType: 'image/png',
    bytes: new Uint8Array([1, 2, 3]),
  },
];

const text = (value: Uint8Array) => new TextDecoder().decode(value);
const required = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('Expected test fixture value.');
  return value;
};

describe('export renderers', () => {
  it('uses the shared live/static Markdown normalization contract', () => {
    const content =
      'import Exploit from "https://attacker.example/exploit.js"\n\n<Callout>**Portable**</Callout>\n\n<script>run()</script>\n\n<Raw onclick="run()">text</Raw>';
    const page = { ...required(snapshot.pages[0]), content };
    const files = unzipSync(renderStaticHtml({ ...snapshot, pages: [page] }, assets).bytes);

    expect(text(required(files['main/ar/intro/index.md']))).toBe(`# مقدمة\n\n${normalizePublicMarkdownContent(content)}\n`);
  });

  it('rewrites internal links and allowlisted assets for offline static output', () => {
    const files = unzipSync(renderStaticHtml(snapshot, assets).bytes);
    const intro = text(required(files['main/ar/intro/index.html']));
    expect(intro).toContain('href="../setup/index.html"');
    expect(intro).toContain('src="../../../assets/logo.png"');
    expect(intro).toContain('dir="rtl"');
    expect(files['theme/theme.css']).toBeDefined();
    expect(files['theme/theme.js']).toBeDefined();
    expect(files['assets/logo.png']).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('keeps explicit cross-language links inside the published static and PDF exports', () => {
    const intro = {
      ...required(snapshot.pages[0]),
      content: '[English](/setup?from=guide&lang=en#install)\n\n[Arabic](/setup)\n\n[Unknown](/setup?lang=fr)',
    };
    const englishSetup = { ...required(snapshot.pages[1]), id: 'setup-en', languageCode: 'en' };
    const bilingual = {
      ...snapshot,
      project: {
        ...snapshot.project,
        languages: [
          ...snapshot.project.languages,
          { code: 'en', label: 'English', direction: 'LTR' as const, isDefault: false, enabled: true, config: null },
        ],
      },
      pages: [intro, required(snapshot.pages[1]), englishSetup],
    };
    const files = unzipSync(renderStaticHtml(bilingual, []).bytes);
    const html = text(required(files['main/ar/intro/index.html']));
    expect(html).toContain('href="../../en/setup/index.html?from=guide&amp;lang=en#install"');
    expect(html).toContain('href="../setup/index.html"');
    expect(html).toContain('href="../setup/index.html?lang=fr"');
    expect(renderPdfHtml(bilingual, [])).toContain('href="#page-setup-en"');
  });

  it('projects the immutable deployment theme into static, PDF, and Markdown artifacts', () => {
    const staticFiles = unzipSync(renderStaticHtml(themedSnapshot, assets).bytes);
    expect(text(required(staticFiles['theme/theme.css']))).toContain('--accent:#4f46e5');
    expect(text(required(staticFiles['theme/theme.css']))).toContain("--font-body:'نسق عربي'");
    expect(text(required(staticFiles['theme/theme.css']))).toContain('--font-size:17px');
    expect(text(required(staticFiles['main/ar/intro/index.html']))).toContain('data-theme-id="signal"');
    expect(text(required(staticFiles['main/ar/intro/index.html']))).toContain('data-theme-shell="console"');
    expect(renderPdfHtml(themedSnapshot, assets)).toContain('--accent:#4f46e5');

    const markdownFiles = unzipSync(renderMarkdownZip(themedSnapshot, assets).bytes);
    expect(JSON.parse(text(required(markdownFiles['project.json'])))).toMatchObject({
      themeTemplate: { kind: 'nibleaf-theme', version: 1, config: { theme: { preset: 'signal' } } },
    });
  });

  it.each(THEME_PRESET_IDS)('exports a labelled RTL article, navigation and search for the %s theme', (preset) => {
    const themed = {
      ...snapshot,
      project: { ...snapshot.project, config: { theme: { preset }, search: { placeholder: 'ابحث في الدليل' } } },
    } satisfies SiteSnapshot;
    const files = unzipSync(renderStaticHtml(themed, assets).bytes);
    const html = text(required(files['main/ar/intro/index.html']));
    expect(html).toMatch(/<html\b[^>]*\blang="ar"[^>]*\bdir="rtl"/);
    expect(html).toMatch(/<main\b[^>]*\bid="content"[^>]*><article>/);
    expect(html).toMatch(/<nav\b[^>]*aria-label="العربية"[^>]*data-static-nav[^>]*>/);
    expect(html).toMatch(/<input\b[^>]*aria-label="ابحث في الدليل"/);
    expect(html).toMatch(/<link\b[^>]*rel="stylesheet"[^>]*href="[^"]*theme\/theme\.css"/);
    expect(files['theme/theme.css']).toBeDefined();
    if (preset === 'manuscript') {
      expect(html).toMatch(/<\/header><nav\b[^>]*data-static-nav[^>]*>/);
      expect(html).toMatch(/<aside\b[^>]*><div\b[^>]*>main\b[^<]*العربية/);
    } else {
      expect(html).toMatch(/<aside\b[^>]*><nav\b[^>]*data-static-nav[^>]*>/);
      const header = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)?.[1];
      expect(header).toMatch(preset === 'signal' ? /\bmain\/ar\b/ : /\bmain\b[^<]*العربية/);
    }
  });

  it('ships narrow-screen stacking and RTL layout rules in the exported stylesheet', () => {
    const files = unzipSync(renderStaticHtml(snapshot, assets).bytes);
    const css = text(required(files['theme/theme.css']));
    const narrowLayouts = css.split(/@media\s*\(\s*max-width\s*:[^)]*\)/).slice(1);
    expect(narrowLayouts.some((rules) => /display\s*:\s*block\b/.test(rules.split('@media', 1)[0] ?? ''))).toBe(true);
    expect(css).toMatch(/\[dir=["']rtl["']\]/);
    expect(css).toMatch(/\bborder-inline-end\s*:/);
  });

  it('emits canonical, robots, hreflang, Open Graph, and JSON-LD metadata', () => {
    const bilingual = {
      ...snapshot,
      project: {
        ...snapshot.project,
        languages: [
          ...snapshot.project.languages,
          { code: 'en', label: 'English', direction: 'LTR' as const, isDefault: false, enabled: true, config: null },
        ],
      },
      pages: [
        { ...required(snapshot.pages[0]), translationKey: 'getting-started', content: '# أهلاً\n\n## التثبيت\n\nابدأ هنا.' },
        { ...required(snapshot.pages[1]), translationKey: 'setup' },
        {
          ...required(snapshot.pages[0]),
          id: 'intro-en',
          languageCode: 'en',
          title: 'Introduction',
          translationKey: 'getting-started',
          content: '# Welcome\n\n## Install\n\nStart here.',
        },
      ],
    } satisfies SiteSnapshot;
    const files = unzipSync(renderStaticHtml(bilingual, assets).bytes);
    const html = text(required(files['main/ar/intro/index.html']));

    expect(html).toContain('<link rel="canonical" href="/main/ar/intro/index.html">');
    expect(html).toContain('hreflang="en" href="/main/en/intro/index.html"');
    expect(html).toContain('<meta name="robots" content="index,follow">');
    expect(html).toContain('<meta property="og:type" content="article">');
    expect(html).toContain('<link rel="sitemap" type="application/xml" href="/sitemap.xml">');
    expect(html).toContain('href="/main/ar/llms-full.txt"');
    expect(html).toContain('rel="alternate" type="text/markdown" href="/main/ar/intro/index.md"');
    expect(html).toContain('rel="describedby" href="/main/ar/llms.txt"');
    expect(html).toContain('<script type="application/ld+json">');
    expect(html).toContain('"@type":"TechArticle"');
    expect(html).toContain('id="التثبيت"');
    expect(html).toContain('href="#التثبيت"');
  });

  it('emits root and language/version-scoped machine-readable discovery files', () => {
    const files = unzipSync(renderStaticHtml(snapshot, assets).bytes);
    const rootIndex = text(required(files['llms.txt']));
    const rootFull = text(required(files['llms-full.txt']));
    const scopedIndex = text(required(files['main/ar/llms.txt']));
    const scopedFull = text(required(files['main/ar/llms-full.txt']));

    expect(text(required(files['robots.txt']))).toBe('User-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: *\nAllow: /\nSitemap: /sitemap.xml\n');
    expect(text(required(files['sitemap.xml']))).toContain('<loc>/main/ar/intro/index.html</loc>');
    expect(rootIndex).toContain('[مقدمة](main/ar/intro/index.md)');
    expect(scopedIndex).toContain('[مقدمة](intro/index.md)');
    expect(rootFull).toContain('Source: main/ar/intro/index.md');
    expect(scopedFull).toContain('Source: intro/index.md');
    expect(text(required(files['main/ar/intro/index.md']))).toContain('# مقدمة');
    expect(rootFull).not.toContain('globalThis.stolen');
    expect(rootFull).not.toContain('<script>');
  });

  it('drops active MDX and escapes retained authored markup in machine-readable files', () => {
    const page = {
      ...required(snapshot.pages[0]),
      content: `# Safe

Before <ScRiPt src="https://attacker.example/x.js">stolen
<iframe>nested</iframe></sCrIpT> after.

<object data="javascript:run()">object payload</object>
<embed src="https://attacker.example" /> after embed

<custom onclick="run()">Readable</custom>
<svg onload="run()"><a href="javascript:run()">svg link</a></svg>
<math href="javascript:run()">math link</math>

import Exploit from "https://attacker.example/exploit.js"
export const payload = run()
Before expression {globalThis.stolen({ nested: true })} after expression.

<Callout type="tip">**Portable guidance**</Callout>
<RelatedContent title="Continue"><RelatedCard title="Setup" href="/setup" /></RelatedContent>

<STYLE>unclosed style

\`\`\`html
<script onclick="shownAsCode()">const example = { safe: true };</script>
<svg onload="shownAsCode()"></svg>
\`\`\`

~~~mdx
<Callout type="tip">Code sample</Callout>
~~~

&lt;scr<script>ipt&gt;crafted`,
    };
    const files = unzipSync(renderStaticHtml({ ...snapshot, pages: [page] }, assets).bytes);
    const full = text(required(files['llms-full.txt']));

    expect(full).toContain('Before  after.');
    expect(full).toContain('&lt;custom onclick="run()"&gt;Readable&lt;/custom&gt;');
    expect(full).toContain('&lt;svg onload="run()"&gt;');
    expect(full).toContain('&lt;math href="javascript:run()"&gt;math link&lt;/math&gt;');
    // The crafted `&lt;scr<script>ipt&gt;` loses its active tag; the reference
    // already written stays a reference (text, never markup) rather than being
    // escaped again into `&amp;lt;` (#338).
    expect(full).toContain('&lt;scr');
    expect(full).not.toContain('&amp;lt;scr');
    // The callout is a real Markdown blockquote: its marker isn't escaped (#341).
    expect(full).toContain('> **Portable guidance**');
    expect(full).not.toContain('&gt; **Portable guidance**');
    expect(full).toContain('## Continue');
    expect(full).toContain('[Setup](/setup)');
    expect(full).toContain('Before expression  after expression.');
    expect(full).toContain(
      '```html\n<script onclick="shownAsCode()">const example = { safe: true };</script>\n<svg onload="shownAsCode()"></svg>\n```',
    );
    expect(full).toContain('~~~mdx\n<Callout type="tip">Code sample</Callout>\n~~~');
    expect(full).not.toMatch(/stolen|nested|object payload|unclosed style|crafted|Exploit|payload = run/);
    const prose = full.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '');
    expect(prose).not.toMatch(/<\/?(?:script|style|iframe|object|embed|svg|math)\b/i);
    expect(prose).not.toMatch(/<[a-z][^>]*\son(?:click|load)\s*=/i);
  });

  it('keeps private, noindex, and externally canonicalized pages out of discovery files', () => {
    const restrictedPages = [
      { ...required(snapshot.pages[0]), config: { seo: { noindex: true } } },
      { ...required(snapshot.pages[1]), config: { seo: { canonicalUrl: 'https://example.com/setup' } } },
    ];
    const files = unzipSync(renderStaticHtml({ ...snapshot, pages: restrictedPages }, assets).bytes);
    expect(text(required(files['sitemap.xml']))).not.toContain('<url>');
    expect(text(required(files['llms.txt']))).not.toContain('[مقدمة]');
    expect(files['main/ar/intro/index.md']).toBeUndefined();
    expect(text(required(files['main/ar/intro/index.html']))).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(text(required(files['main/ar/setup/index.html']))).toContain('<link rel="canonical" href="https://example.com/setup">');

    const privateFiles = unzipSync(
      renderStaticHtml({ ...snapshot, project: { ...snapshot.project, config: { visibility: 'private' } } }, assets).bytes,
    );
    expect(text(required(privateFiles['robots.txt']))).toBe('User-agent: *\nDisallow: /\n');
    expect(text(required(privateFiles['llms-full.txt']))).toBe('');
    expect(privateFiles['main/ar/intro/index.md']).toBeUndefined();
  });

  it('does not execute raw published HTML in static archives', () => {
    const html = renderPageMarkdown(snapshot, required(snapshot.pages[0]), assets);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders supported authored Callout Markdown while keeping unknown HTML inert', () => {
    const page = {
      ...required(snapshot.pages[0]),
      content:
        '<Callout type="tip">\n\n**Portable callout** with [guidance](/setup).\n\n</Callout>\n\nReadable <Tooltip tip="Auth token">credential</Tooltip> <Icon icon="star" />.\n\n<Unknown onclick="alert(1)">unsafe</Unknown>',
    };
    const html = renderPageMarkdown(snapshot, page, assets);

    expect(html).toContain('<blockquote>');
    expect(html).toContain('<strong>Portable callout</strong>');
    expect(html).toContain('href="../setup/index.html"');
    expect(html).toContain('Readable credential');
    expect(html).not.toContain('<Icon');
    expect(html).toContain('&lt;Unknown onclick=&quot;alert(1)&quot;&gt;unsafe&lt;/Unknown&gt;');
    expect(html).not.toContain('<Unknown onclick=');
  });

  describe('GitHub alert callouts', () => {
    const calloutContent = [
      '> [!TIP]\n> استخدم [دليل الإعداد](/setup).\n>\n> ![صورة](/api/public/assets/projects/project_public/assets/logo.png)',
      '> [!warning] Same-line warning',
      '> [!CAUTION]\n> Danger zone',
      '> [!NOTE]\n> > [!important]\n> > Nested',
      '> [!UNKNOWN]\n> Fallback',
      '> [!CHECK]',
      '> Plain quote',
      '```md\n> [!TIP]\n> Shown as code\n```',
    ].join('\n\n');
    const calloutSnapshot: SiteSnapshot = {
      ...snapshot,
      pages: [{ ...required(snapshot.pages[0]), content: calloutContent }, required(snapshot.pages[1])],
    };
    const withoutCode = (html: string) => html.replace(/<pre[\s\S]*?<\/pre>/g, '');

    it('renders alert markers as typed callouts without the literal marker', () => {
      const html = renderPageMarkdown(calloutSnapshot, required(calloutSnapshot.pages[0]), assets);

      expect(withoutCode(html)).not.toContain('[!');
      expect(html).toContain('<blockquote data-callout="tip">\n<p>استخدم <a href="../setup/index.html">دليل الإعداد</a>.</p>');
      expect(html).toContain('src="../../../assets/logo.png"');
      expect(html).toContain('<blockquote data-callout="warning">\n<p>Same-line warning</p>');
      expect(html).toContain('<blockquote data-callout="danger">\n<p>Danger zone</p>');
      expect(html).toContain('<blockquote data-callout="note">\n<blockquote data-callout="info">\n<p>Nested</p>');
      expect(html).toContain('<blockquote data-callout="note">\n<p>Fallback</p>');
      expect(html).toContain('<blockquote data-callout="check">\n</blockquote>');
      expect(html).toContain('<blockquote>\n<p>Plain quote</p>');
      expect(html).toContain('&gt; [!TIP]\n&gt; Shown as code');
    });

    it('keeps markers out of static HTML, search text, and PDF HTML', () => {
      const files = unzipSync(renderStaticHtml(calloutSnapshot, assets).bytes);
      const intro = text(required(files['main/ar/intro/index.html']));
      const css = text(required(files['theme/theme.css']));
      const search = text(required(files['theme/theme.js']));
      const pdf = renderPdfHtml(calloutSnapshot, assets);

      expect(withoutCode(intro)).not.toContain('[!');
      expect(intro).toContain('<blockquote data-callout="tip">');
      expect(search).not.toContain('[!');
      expect(search).not.toMatch(/\b(?:TIP|CAUTION|UNKNOWN)\b/);
      expect(search).toContain('Danger zone');
      // Each blockquote sets its own color, or a nested note inherits its parent's.
      expect(css).toContain('blockquote,blockquote[data-callout]{--callout:var(--info);');
      expect(css).toContain('blockquote[data-callout="warning"]{--callout:var(--warning)}');
      expect(css).toContain('body[data-theme-callouts="solid"] blockquote{background:var(--callout,var(--info))');

      expect(withoutCode(pdf)).not.toContain('[!');
      expect(pdf).toContain('<blockquote data-callout="tip">');
      expect(pdf).toContain('<blockquote data-callout="danger">');
      expect(pdf).toContain('href="#page-setup"');
      expect(pdf).toContain('data:image/png;base64,AQID');
      expect(pdf).toContain('blockquote[data-callout="danger"]{--callout:var(--danger)}');
    });

    it('keeps the authored alert markers in the Markdown archive', () => {
      const files = unzipSync(renderMarkdownZip(calloutSnapshot, assets).bytes);
      const markdown = text(required(files['main/ar/intro.md']));

      expect(markdown).toContain('> [!TIP]\n> استخدم [دليل الإعداد](/setup).');
      expect(markdown).toContain('> [!warning] Same-line warning');
    });
  });

  it('escapes malformed legacy theme values in static HTML attributes', () => {
    const malformed = {
      ...themedSnapshot,
      project: {
        ...themedSnapshot.project,
        config: {
          ...themedSnapshot.project.config,
          theme: {
            preset: 'signal',
            layout: { sidebar: 'soft" onmouseover="alert(1)' },
            components: { callouts: 'solid" autofocus="true' },
          },
        },
      },
    } as SiteSnapshot;
    const files = unzipSync(renderStaticHtml(malformed, assets).bytes);
    const html = text(required(files['main/ar/intro/index.html']));
    expect(html).not.toContain(' onmouseover="');
    expect(html).not.toContain(' autofocus="');
    expect(html).toContain('soft&quot; onmouseover=&quot;alert(1)');
    expect(html).toContain('solid&quot; autofocus=&quot;true');
  });

  it('sanitizes malformed legacy typography in static and PDF CSS', () => {
    const malformed = {
      ...themedSnapshot,
      project: {
        ...themedSnapshot.project,
        config: {
          ...themedSnapshot.project.config,
          typography: {
            baseSize: '17;}body{display:none',
            leading: '1.9;}html{display:none',
            flow: '1.25;}main{display:none',
          },
        },
      },
    } as SiteSnapshot;
    const files = unzipSync(renderStaticHtml(malformed, assets).bytes);
    const outputs = [text(required(files['theme/theme.css'])), renderPdfHtml(malformed, assets)];
    for (const output of outputs) {
      expect(output).not.toContain('display:none');
      expect(output).toContain('--font-size:15px');
      expect(output).toContain('--leading:1.6');
      expect(output).toContain('--flow:1em');
    }
  });

  it('omits hidden pages from static files and the offline search index', () => {
    const hidden = {
      ...required(snapshot.pages[1]),
      id: 'internal-plan',
      title: 'Internal launch plan',
      slug: 'internal-plan',
      path: 'internal-plan',
      content: 'Embargoed roadmap details',
      hidden: true,
    };
    const files = unzipSync(renderStaticHtml({ ...snapshot, pages: [...snapshot.pages, hidden] }, assets).bytes);

    expect(files['main/ar/internal-plan/index.html']).toBeUndefined();
    expect(text(required(files['theme/theme.js']))).not.toContain('Embargoed roadmap details');
  });

  it('follows folder landing files, document names, redirects and existing archive paths', () => {
    const landing = {
      ...required(snapshot.pages[0]),
      path: 'reference',
      folderLinks: true,
      content: '[child](./errors.md?view=full&mode=one#retry) [copy](/reference/errors.md) [old](/old#other) [archive](/reference/errors/index.html)',
    };
    const child = {
      ...required(snapshot.pages[1]),
      path: 'reference/errors',
      folderLinks: false,
      parentId: landing.id,
      content: '[back](./index.mdx) [sibling](./errors.mdx) [html](./errors.html#retry) [legacy](./errors.htm)',
    };
    const data = {
      ...snapshot,
      project: { ...snapshot.project, config: { redirects: [{ from: '/old', to: '/reference/errors#retry' }] } },
      pages: [landing, child],
    };
    const files = unzipSync(renderStaticHtml(data, []).bytes);
    const html = text(required(files['main/ar/reference/index.html']));
    expect(html).toContain('href="errors/index.html?view=full&amp;mode=one#retry">child</a>');
    expect(html).toContain('href="errors/index.html#retry">old</a>');
    for (const label of ['copy', 'archive']) expect(html).toContain(`href="errors/index.html">${label}</a>`);
    const nested = text(required(files['main/ar/reference/errors/index.html']));
    expect(nested).toContain('href="../index.html">back</a>');
    expect(nested).toContain('href="index.html#retry">html</a>');
    const pdf = renderPdfHtml(data, []);
    expect(pdf).toContain('href="#page-intro">back</a>');
    expect(pdf.match(/href="#page-setup"/g)).toHaveLength(7);
  });

  it('uses the served site for online destinations only when a public origin is available', () => {
    const page = { ...required(snapshot.pages[0]), content: '[**API**](./guides/../api?q=a&v=1#limits) [next](/setup) [missing](/unavailable)' };
    const origin = 'https://docs.example.test';
    const data = {
      ...snapshot,
      project: { ...snapshot.project, config: { visibility: 'public' } },
      openapi: { title: 'API', path: 'api', document: {}, contentHash: 'api', updatedAt: snapshot.generatedAt },
      pages: [page, required(snapshot.pages[1])],
    };
    const render = (site: SiteSnapshot, appUrl?: string) => [
      text(required(unzipSync(renderStaticHtml(site, [], appUrl).bytes)['main/ar/intro/index.html'])),
      renderPdfHtml(site, [], { appUrl }),
    ];
    for (const html of render(data, origin)) {
      expect(html).toContain('href="https://docs.example.test/sites/project_public/api?q=a&amp;v=1#limits"><strong>API</strong></a>');
      expect(html).toContain('>next</a> missing');
    }
    for (const html of [
      ...render(data),
      ...render(data, 'file:///tmp'),
      ...render({ ...data, project: { ...data.project, config: { visibility: 'private' } } }, origin),
    ]) {
      expect(html).toContain('<p><strong>API</strong> <a href="');
      expect(html).toContain('>next</a> missing');
    }
  });

  it('renders unavailable destinations identically and keeps links to included pages', () => {
    const base = required(snapshot.pages[0]);
    const languages = [
      ...snapshot.project.languages,
      { code: 'fr', label: 'fr', direction: 'LTR' as const, isDefault: false, enabled: false, config: null },
    ];
    const linked: SiteSnapshot = {
      ...snapshot,
      project: { ...snapshot.project, languages },
      pages: [
        { ...base, content: '[a](/setup#top) [b](/secret?x=1&y=2#top) [c](./secret) [d](/setup?lang=fr) [e](/nowhere)' },
        required(snapshot.pages[1]),
        { ...base, id: 'secret', path: 'secret', hidden: true },
        { ...base, id: 'setup-fr', path: 'setup', languageCode: 'fr' },
      ],
    };
    const links = (html: string) => [...html.matchAll(/<a href="([^"]*)">[a-e]<\/a>/g)].map((match) => match[1]);
    const site = { ...linked, project: { ...linked.project, config: { visibility: 'public' } } };
    const reduced = { ...site, pages: site.pages.slice(0, 2) };
    const appUrl = 'https://docs.example.test';
    const files = unzipSync(renderStaticHtml(site, [], appUrl).bytes);
    const pdf = renderPdfHtml(site, [], { appUrl });
    expect(links(text(required(files['main/ar/intro/index.html'])))).toEqual(['../setup/index.html#top', '../setup/index.html?lang=fr']);
    expect(links(pdf)).toEqual(['#page-setup', '#page-setup']);
    expect(files).toEqual(unzipSync(renderStaticHtml(reduced, [], appUrl).bytes));
    expect(pdf).toEqual(renderPdfHtml(reduced, [], { appUrl }));
  });

  it('produces PDF source with RTL, tables, code, page breaks, links, and metadata', () => {
    const html = renderPdfHtml(snapshot, assets);
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('<table>');
    expect(html).toContain('<pre><code class="language-ts">');
    expect(html).toContain('page-break-inside:avoid');
    expect(html).toContain('href="#page-setup"');
    expect(html).toContain('<meta name="generator" content="Nibleaf export">');
    expect(html).toContain('data:image/png;base64,AQID');
  });

  it('renders an article without repeating the cover and keeps links to other articles', () => {
    const html = renderPdfHtml(snapshot, assets, {
      pages: [required(snapshot.pages[0])],
      includeCover: false,
      internalLinkPrefix: 'https://nibleaf.invalid/export/page/',
    });
    expect(html).not.toContain('<header>');
    expect(html).toContain('<article id="page-intro"');
    expect(html).not.toContain('<article id="page-setup"');
    expect(html).toContain('href="https://nibleaf.invalid/export/page/setup"');
    expect(html).toContain('dir="rtl"');
  });

  it('does not encode assets absent from the rendered PDF article', () => {
    const unused = {
      key: 'assets/unused.png',
      url: '/assets/unused.png',
      contentType: 'image/png',
      get bytes(): Uint8Array {
        throw new Error('Unreferenced asset was encoded');
      },
    };
    expect(renderPdfHtml(snapshot, [...assets, unused])).toContain('data:image/png;base64,AQID');
  });

  it('retains Markdown and published metadata in a snapshot-backed zip', () => {
    const files = unzipSync(renderMarkdownZip(snapshot, assets).bytes);
    expect(text(required(files['main/ar/intro.md']))).toContain('[التالي](/setup)');
    expect(JSON.parse(text(required(files['project.json'])))).toMatchObject({ slug: 'guide', publishedAt: snapshot.generatedAt, pagesCount: 2 });
  });

  it('excludes draft-only assets and rejects a large published asset set', () => {
    const manifest = [
      { ...required(assets[0]), size: 3 },
      {
        key: 'projects/project_public/assets/private.png',
        url: '/api/public/assets/projects/project_public/assets/private.png',
        contentType: 'image/png',
        size: 1,
      },
    ];
    expect(selectPublishedAssets(snapshot, manifest, 3).map((asset) => asset.key)).toEqual([required(assets[0]).key]);
    expect(() => selectPublishedAssets(snapshot, manifest, 2)).toThrow('2-byte limit');
  });

  it('turns unsafe link destinations into "#" in HTML and PDF exports, wherever they come from', () => {
    const page = {
      ...required(snapshot.pages[0]),
      content: [
        '[body](javascript:alert(1)) and [entity](&#106;avascript:alert(2))',
        '',
        '<Card title="Card" href="<javascript:alert(3)>">',
        '',
        'Text',
        '',
        '</Card>',
        '',
        '<Button href="/) [Injected](javascript:alert%281%29">Go</Button>',
      ].join('\n'),
    };
    for (const html of [renderPageMarkdown(snapshot, page, assets), renderPdfHtml({ ...snapshot, pages: [page] }, assets)]) {
      // No destination starts with a script scheme, and the Button stays one link.
      expect(html).not.toMatch(/href="\s*(?:javascript|&#106;)/i);
      expect(html).not.toMatch(/>Injected</);
      expect(html).toContain('body');
      expect(html).toContain('Card');
    }
  });
});

describe('exports share the public Markdown projection (#341)', () => {
  const withContent = (content: string) => ({ ...required(snapshot.pages[0]), content });

  it('renders a code block inside a callout as quoted code, and the prose after it as prose', () => {
    const page = withContent('<Note>\nRun this:\n\n```html\n<div>hi</div>\nline2\n```\n\nafter\n</Note>\n\nnext para');
    for (const html of [renderPageMarkdown(snapshot, page, assets), renderPdfHtml({ ...snapshot, pages: [page] }, assets)]) {
      expect(html).toMatch(
        /<blockquote[^>]*>[\s\S]*<pre><code class="language-html">&lt;div&gt;hi&lt;\/div&gt;\nline2\n<\/code><\/pre>[\s\S]*after[\s\S]*<\/blockquote>/,
      );
      expect(html).toContain('<p>next para</p>');
      expect(html).not.toContain('```');
    }
  });

  it('keeps component examples in code exactly as written', () => {
    const page = withContent('````mdx\n<Callout title="Rotate">\nBody\n</Callout>\n````\n\nUse `<Tooltip tip="x">term</Tooltip>` inline.');
    const html = renderPageMarkdown(snapshot, page, assets);
    expect(html).toContain('&lt;Callout title=&quot;Rotate&quot;&gt;\nBody\n&lt;/Callout&gt;');
    expect(html).toContain('<code>&lt;Tooltip tip=&quot;x&quot;&gt;term&lt;/Tooltip&gt;</code>');
  });

  it('renders only correctly nested formatting tags', () => {
    const page = withContent('Crossed <u>a <sub>b</u> c</sub>, nested <u>d <sub>e</sub></u>, and 10<sup>-3</sup>.');
    const pdf = renderPdfHtml({ ...snapshot, pages: [page] }, assets);
    expect(pdf).toContain('nested <u>d <sub>e</sub></u>');
    expect(pdf).toContain('10<sup>-3</sup>');
    // Of crossed tags, only the pair that nests renders; the stray one stays text.
    expect(pdf).toContain('Crossed &lt;u&gt;a <sub>b&lt;/u&gt; c</sub>');
  });

  it('keeps H2O one word in search text', () => {
    const files = unzipSync(renderStaticHtml({ ...snapshot, pages: [withContent('Water is H<sub>2</sub>O.')] }, assets).bytes);
    expect(text(required(files['theme/theme.js']))).toContain('H2O');
  });

  it('escapes "&" in a PDF link query once', () => {
    const pdf = renderPdfHtml({ ...snapshot, pages: [withContent('[Search](https://example.com/find?a=1&b=2)')] }, assets);
    expect(pdf).toContain('href="https://example.com/find?a=1&amp;b=2"');
    expect(pdf).not.toContain('&amp;amp;');
  });
});

describe('an untitled page in exports', () => {
  const untitled: SiteSnapshot = {
    ...snapshot,
    pages: snapshot.pages.map((page) => (page.id === 'intro' ? { ...page, title: '', slug: 'untitled-2', path: 'untitled-2' } : page)),
  };
  const untitledAr = 'صفحة بدون عنوان';

  it('reads "Untitled" in the page language in the static site: heading, title, navigation, pager and search', () => {
    const files = unzipSync(renderStaticHtml(untitled, assets).bytes);
    const page = text(
      required(
        files['main/ar/untitled-2/index.html'] ?? Object.entries(files).find(([name]) => name.includes('untitled-2') && name.endsWith('.html'))?.[1],
      ),
    );
    expect(page).toContain(`<h1>${untitledAr}</h1>`);
    expect(page).toContain(`<title>${untitledAr} – `);
    expect(page).not.toMatch(/<a[^>]*>\s*<\/a>/);
    const setup = text(required(Object.entries(files).find(([name]) => name.includes('setup') && name.endsWith('.html'))?.[1]));
    // The other page's navigation and pager name the untitled one.
    expect(setup).toContain(`>${untitledAr}</a>`);
    expect(text(required(files['theme/theme.js']))).toContain(untitledAr);
    expect(text(required(files['llms.txt']))).toContain(`- [${untitledAr}](`);
  });

  it('writes no title line in the Markdown export, so re-importing keeps it untitled', () => {
    const files = unzipSync(renderMarkdownZip(untitled, assets).bytes);
    const markdown = text(required(Object.entries(files).find(([name]) => name.endsWith('untitled-2.md'))?.[1]));
    expect(markdown.startsWith('---\n---\n')).toBe(true);
    expect(markdown).not.toContain('title:');
  });
});

it('applies the ordinary HTML policy to indented component samples in every export', () => {
  const render = (indent: string) => {
    const content = `<Note>\n${indent}<b onclick="bad()">Label</b> <img src="/icon.png" onerror="bad()" />\n</Note>`;
    const page = { ...required(snapshot.pages[0]), content };
    const data = { ...snapshot, pages: [page] };
    const files = (bytes: Uint8Array, suffix: string) =>
      Object.entries(unzipSync(bytes))
        .filter(([name]) => name.endsWith(suffix))
        .map(([, file]) => new TextDecoder().decode(file));
    // The source archive copies authored Markdown verbatim. The rendered
    // site also ships projected .md and llms files for readers.
    expect(files(renderMarkdownZip(data, []).bytes, '.md')[0]).toContain(content);
    const site = renderStaticHtml(data, []).bytes;
    return [
      normalizePublicMarkdownContent(content),
      renderPageMarkdown(data, page, []),
      renderPdfHtml(data, []),
      ...files(site, '.html'),
      ...files(site, '.md'),
      ...files(site, '.txt'),
    ];
  };
  const outputs = render('    ');
  expect(outputs).toEqual(render(''));
  expect(outputs.length).toBeGreaterThanOrEqual(5);
  for (const output of outputs) expect(output).not.toMatch(/<(?:b|img)\b[^>]*\son(?:click|error)=/i);
});
