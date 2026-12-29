// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { breadcrumbLd, canonicalHref, pageMeta } from '@/lib/marketing-seo';
import { parseAndGradeRtlHtml } from '@/lib/rtl-readiness';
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
      if (arabic) {
        expect(report.band).toBe('أدلة قوية');
        expect(report.checks).toHaveLength(27);
        for (const check of report.checks) {
          for (const value of [check.label, check.actual, check.expected, check.reproduction, check.status]) expect(value).toMatch(/[ء-ي]/u);
        }
        writeText.mockRejectedValueOnce(new Error('denied'));
        await act(async () => copyButton?.click());
        expect(container.textContent).toContain('تعذّر الوصول إلى الحافظة');
      } else {
        expect(report).toEqual(expected);
      }
      expect(bodies.join('')).not.toContain('docs.example.com');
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
