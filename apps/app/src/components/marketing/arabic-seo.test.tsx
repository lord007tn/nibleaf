import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ArabicDocumentationPlatformsPage } from '@/components/marketing/arabic-seo';
import { DocumentationPlatformsPage } from '@/components/marketing/documentation-platforms';

it.each([
  ['', DocumentationPlatformsPage],
  ['ar/', ArabicDocumentationPlatformsPage],
] as const)('links the %splatform guide to localized product docs', (prefix, Page) => {
  const html = renderToStaticMarkup(<Page />);
  for (const slug of ['arabic-rtl', 'migrate-from-gitbook']) {
    expect(html).toContain(`href="https://docs.nibleaf.com/${prefix}use-nibleaf/${slug}"`);
  }
  expect(html).not.toMatch(/Essential|\$65\b|free Starter|Mintlify Starter is free/i);
});

describe('Arabic marketing pages', () => {
  it('renders a disclosed, source-backed six-platform comparison', () => {
    const html = renderToStaticMarkup(<ArabicDocumentationPlatformsPage />);

    expect(html).toContain('الإفصاح: نحن نبني Nibleaf');
    expect(html).toContain('Mintlify');
    expect(html).toContain('GitBook');
    expect(html).toContain('Docusaurus');
    expect(html).toContain('Material for MkDocs');
    expect(html).toContain('Apidog');
    expect(html).toContain('29 ديسمبر 2026');
    expect(html).toContain('لخطة Enterprise تصديرًا ثابتًا');
    expect(html).toContain('اختر Mintlify');
    expect(html).toContain('Premium');
    expect(html).toContain('$125');
    expect(html).toContain('https://www.mintlify.com/pricing');
    expect(html).toContain('https://gitbook.com/docs/manage-your-site/customization/extra-configuration');
    expect(html).toContain('https://gitbook.com/docs/manage-your-site/site-structure/variants');
    expect(html).toContain('https://www.gitbook.com/pricing');
    expect(html).toContain('https://docusaurus.io/docs/i18n/introduction');
    expect(html).toContain('https://squidfunk.github.io/mkdocs-material/setup/changing-the-language/');
    expect(html).toContain('https://apidog.com/ar/blog/documentation-tools/');
  });
});
