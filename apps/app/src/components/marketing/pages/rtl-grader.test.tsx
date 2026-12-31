// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import checklist from '@/content/blog/arabic-technical-documentation-rtl-checklist.mdx?raw';
import { blogEntry } from '@/lib/blog';
import { breadcrumbLd, canonicalHref, pageMeta } from '@/lib/marketing-seo';
import { parseAndGradeRtlHtml } from '@/lib/rtl-readiness';
import { ArticlePage } from '../blog';
import { loadMarketingPage, MarketingPage } from '../routes';

vi.mock('@/functions/marketing', () => ({ getGithubStarsFn: vi.fn(async () => 7) }));

const en = '/tools/rtl-documentation-readiness';
const ar = `/ar${en}`;

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([en, ar])(
  'serves the grader and preserves its rubric at %s',
  async (path) => {
    const arabic = path === ar;
    const data = await loadMarketingPage(path);
    expect(data.marketingPath).toBe(path);
    const container = document.createElement('div');
    const root = createRoot(container);
    const bodies: string[] = [];
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: navigator.userAgent, clipboard: { writeText } });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      return new Response();
    });
    try {
      await act(async () => root.render(<MarketingPage data={data} />));
      expect(container.firstElementChild?.getAttribute('dir')).toBe(arabic ? 'rtl' : 'ltr');
      expect(container.firstElementChild?.getAttribute('lang')).toBe(arabic ? 'ar' : 'en');
      expect(container.querySelector(`footer a[href="${path}"]`)).toBeTruthy();
      expect(container.querySelectorAll('h1')).toHaveLength(1);
      const sample = container.querySelector('textarea')?.value ?? '';
      const expected = parseAndGradeRtlHtml(sample);
      expect(expected.checks).toHaveLength(27);
      expect(expected.score).toBe(100);
      const analyze = container.querySelector<HTMLButtonElement>('main button');
      expect(analyze?.textContent).toBe(arabic ? 'تحليل HTML' : 'Analyze HTML');
      await act(async () => analyze?.click());
      expect(container.querySelector('details')?.textContent).toContain(arabic ? 'لغة الصفحة' : 'Root lang is ar.');
      expect(container.querySelector('main [aria-live]')?.textContent).toContain(String(expected.score));
      expect(bodies.map((body) => JSON.parse(body))).toContainEqual({
        event: 'free_tool_started',
        properties: expect.objectContaining({ page_path: path }),
      });
      const copyButton = container.querySelector<HTMLButtonElement>('main [aria-live] button');
      await act(async () => copyButton?.click());
      const report = JSON.parse(writeText.mock.calls[0]?.[0] ?? 'null');
      expect(report.band).toBe('strong evidence');
      expect(report.checks.map((check: { status: string }) => check.status)).toEqual(expected.checks.map((check) => check.status));
      if (arabic) {
        expect(report.bandLabel).toBe('أدلة قوية');
        expect(report.checks).toHaveLength(27);
        for (const check of report.checks) {
          for (const value of [check.label, check.actual, check.expected, check.reproduction, check.statusLabel]) expect(value).toMatch(/[ء-ي]/u);
        }
        writeText.mockRejectedValueOnce(new Error('denied'));
        await act(async () => copyButton?.click());
        expect(container.textContent).toContain('تعذّر الوصول إلى الحافظة');
      } else {
        expect(report).toEqual(expected);
        // Captured from main at 35613ec48. The final column records pass/fail/unknown in rubric order.
        const fragments = ['<p>text</p>', '<main dir="rtl"><nav data-breadcrumb><a href="/">Home</a></nav><img><button></button></main>'];
        const snapshot = [expected, ...fragments.map((html) => parseAndGradeRtlHtml(html))].map((r) => [
          r.rubricVersion,
          r.band,
          r.score,
          r.coverage,
          r.checksRun,
          r.checksUnknown,
          r.categories.map((category) => category.score),
          r.checks.map((check) => check.status[0]).join(''),
        ]);
        expect(snapshot).toEqual([
          ['0.1.0', 'strong evidence', 100, 68, 19, 8, [100, 100, 100, 100, 100, 100, 100, 100], 'pppppppppppuuppuuupupppuppu'],
          ['0.1.0', 'insufficient evidence', 0, 36, 10, 17, [0, 0, null, 0, 0, null, 0, 0], 'ffufffuuuufuufuuuuuufufufuu'],
          ['0.1.0', 'insufficient evidence', 22, 45, 13, 14, [50, 0, null, 50, 0, 0, 38, 0], 'fpufffuuuufpufuuufuupffufuu'],
        ]);
        expect(
          expected.checks
            .filter((check) => ['hreflang-set', 'breadcrumbs', 'media-alternatives', 'control-labels'].includes(check.id))
            .map((check) => check.expected),
        ).toEqual([
          'The page includes Arabic, English, and x-default alternate links.',
          'Breadcrumb navigation is marked up and contains links.',
          'Every image has non-empty alternative text, and every figure with an image has a caption.',
          'Buttons and form fields have text, a label, or a naming attribute.',
        ]);
      }
      const input = container.querySelector('textarea');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, 'private plain text');
        input?.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => analyze?.click());
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(arabic ? 'الصق' : 'Paste');
      expect(container.querySelector('details')).toBeNull();
      expect(bodies.filter((body) => body.includes('free_tool_completed'))).toHaveLength(1);
      expect(bodies.join('')).not.toMatch(/docs\.example\.com|private plain text/);
    } finally {
      await act(async () => root.unmount());
    }
  },
  60_000,
);

it('retains English metadata and pairs the two editions', async () => {
  const english = (await loadMarketingPage(en)).head;
  expect(english?.meta).toEqual(
    pageMeta({
      title: 'Free RTL documentation readiness grader | Nibleaf',
      description:
        'Paste HTML and get a private, browser-only RTL documentation readiness report with transparent checks, unknowns, and reproduction steps.',
      path: en,
    }),
  );
  expect(english?.scripts).toEqual([
    breadcrumbLd([
      { name: 'Home', path: '/' },
      { name: 'RTL documentation readiness grader', path: en },
    ]),
  ]);
  for (const path of [en, ar]) {
    const head = (await loadMarketingPage(path)).head;
    expect(head?.links).toEqual([
      { rel: 'canonical', href: canonicalHref(path) },
      { rel: 'alternate', hrefLang: 'en', href: canonicalHref(en) },
      { rel: 'alternate', hrefLang: 'ar', href: canonicalHref(ar) },
      { rel: 'alternate', hrefLang: 'x-default', href: canonicalHref(en) },
    ]);
    if (path === ar) {
      expect(head?.meta).toContainEqual({ title: expect.stringMatching(/^(?=.{1,60}$).*جاهزية/u) });
      expect(head?.meta).toContainEqual({ name: 'description', content: expect.stringMatching(/^(?=.{1,160}$).*[ء-ي]/u) });
      expect(JSON.stringify(head?.scripts)).toMatch(/BreadcrumbList.*الرئيسية.*جاهزية/u);
    }
  }
}, 60_000);

it('links to the Arabic grader from the comparison, checklist and article footer', async () => {
  const data = await loadMarketingPage('/ar/documentation-platforms');
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(<MarketingPage data={data} />);
  expect(root.querySelector(`main a[href="${ar}"]`)).toBeTruthy();
  expect(checklist).toContain(`](${ar})`);
  const entry = blogEntry('arabic-technical-documentation-rtl-checklist');
  if (!entry) throw new Error('Missing Arabic checklist');
  root.innerHTML = renderToStaticMarkup(<ArticlePage entry={entry}>{null}</ArticlePage>);
  expect(root.querySelector(`footer a[href="${ar}"]`)).toBeTruthy();
}, 60_000);
