// @vitest-environment jsdom

import { computeAccessibleName } from 'dom-accessibility-api';
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishCheck } from '@/hooks/api/types';
import { PublishChecks } from './publish-checks';

vi.mock('@/hooks/api/api-mentions', () => ({ useMarkApiMentions: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ params, search, children, ...props }: { params: { projectId: string }; search: Record<string, string>; children: ReactNode }) => (
    <a {...props} href={`/app/projects/${params.projectId}/editor?${new URLSearchParams(search)}`}>
      {children}
    </a>
  ),
}));

const check = (overrides: Partial<PublishCheck> & Pick<PublishCheck, 'code'>): PublishCheck => ({
  severity: 'warning',
  pageId: 'home',
  languageCode: 'en',
  title: 'Get started',
  path: 'get-started',
  detail: '',
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const render = (checks: PublishCheck[], props: Partial<Parameters<typeof PublishChecks>[0]> = {}) =>
  act(async () =>
    root.render(
      <PublishChecks
        checks={checks}
        loading={false}
        onFix={() => undefined}
        onRetry={() => undefined}
        projectId="project-1"
        retrying={false}
        {...(props as object)}
      />,
    ),
  );
const rows = () =>
  [...container.querySelectorAll<HTMLElement>('[data-check-group]')].map((group) => [
    group.dataset.checkGroup,
    group.querySelector('button')?.getAttribute('aria-expanded'),
  ]);
const toggle = async (code: PublishCheck['code']) => {
  const trigger = container.querySelector<HTMLButtonElement>(`[data-check-group="${code}"] button`);
  if (!trigger) throw new Error(`No row for ${code}`);
  await act(async () => trigger.click());
};
const button = (text: string) => [...container.querySelectorAll('button')].find((item) => item.textContent === text);
const fixes = () => [...container.querySelectorAll('a[href*="editor"]')];

describe('the rows', () => {
  it('keeps known rows and never reports all clear for a check from a newer server', async () => {
    const unknown = check({ code: 'future-check' as PublishCheck['code'], severity: 'error' });
    await render([unknown, check({ code: 'empty-page' })]);
    expect(rows()).toEqual([['empty-page', 'false']]);
    await render([unknown]);
    expect(container.textContent).toContain('Reload to use the updated version of Nibleaf.');
  });

  const images = (count: number) => Array.from({ length: count }, (_, index) => check({ code: 'missing-alt', detail: `/${index}.png` }));

  it('start closed when nothing blocks, each with its name and result, and open one at a time', async () => {
    await render([...images(2), check({ code: 'empty-page' })]);
    expect(rows()).toEqual([
      ['empty-page', 'false'],
      ['missing-alt', 'false'],
    ]);
    expect([...container.querySelectorAll('h4')].map((heading) => heading.textContent)).toEqual([
      'Empty pages1 warning',
      'Images without alt text2 warnings',
    ]);
    expect(fixes()).toHaveLength(0);
    await toggle('empty-page');
    await toggle('missing-alt');
    expect(rows()).toEqual([
      ['empty-page', 'false'],
      ['missing-alt', 'true'],
    ]);
    // The explanation is there once, and no group repeats its severity.
    expect(container.textContent?.split('Add alt text to each one.')).toHaveLength(2);
    await toggle('missing-alt');
    expect(rows()[1]).toEqual(['missing-alt', 'false']);
  });

  it('put the group that blocks publishing first and open it', async () => {
    await render([check({ code: 'empty-page' }), check({ code: 'broken-internal-link', severity: 'error', detail: '/gone' })]);
    expect(rows()).toEqual([
      ['broken-internal-link', 'true'],
      ['empty-page', 'false'],
    ]);
    expect(container.querySelector('h4')?.textContent).toBe('Broken links1 error');
  });

  it('open a blocking group that a new check finds, but never over the questions', async () => {
    const error = check({ code: 'broken-internal-link', severity: 'error', detail: '/gone' });
    const questions = ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) => (
      <button data-questions={open} onClick={() => onOpenChange(!open)} type="button">
        Questions
      </button>
    );
    await render([], { questions });
    await render([error], { questions });
    expect(rows()).toEqual([['broken-internal-link', 'true']]);
    await render([], { questions });
    await act(async () => button('Questions')?.click());
    await render([error], { questions });
    expect(rows()).toEqual([['broken-internal-link', 'false']]);
    expect(button('Questions')?.dataset.questions).toBe('true');
  });

  it('open a blocking group that a new check finds over a warning that was open', async () => {
    await render(images(1));
    await toggle('missing-alt');
    expect(rows()).toEqual([['missing-alt', 'true']]);
    await render([...images(1), check({ code: 'broken-internal-link', severity: 'error', detail: '/gone' })]);
    expect(rows()).toEqual([
      ['broken-internal-link', 'true'],
      ['missing-alt', 'false'],
    ]);
  });

  it('are there while the checks load, without a verdict', async () => {
    await render([], { loading: true, questions: () => <p>Questions</p> });
    expect(container.querySelectorAll('[data-testid="check-row-skeleton"]')).toHaveLength(3);
    expect(container.textContent).toBe('ChecksQuestions');
    await render(images(1), { questions: () => <p>Questions</p> });
    expect(container.querySelector('[data-testid="check-row-skeleton"]')).toBeNull();
    // The one row that was already named stays where it was: results arrive below it.
    expect(container.textContent).toBe('ChecksQuestionsImages without alt text1 warning');
  });

  it('list five problems, then five more each time, moving on to the first new one', async () => {
    await render(images(12));
    await toggle('missing-alt');
    const items = () => container.querySelectorAll('[data-row]');
    expect(items()).toHaveLength(5);
    await act(async () => button('Show 5 more')?.click());
    expect(items()).toHaveLength(10);
    expect(items()[5]?.contains(document.activeElement)).toBe(true);
    await act(async () => button('Show 2 more')?.click());
    expect(items()).toHaveLength(12);
    expect(items()[10]?.contains(document.activeElement)).toBe(true);
    expect(container.textContent).not.toMatch(/Show \d+ more/);
  });

  it('say once, in one line, what was checked when there is nothing to report', async () => {
    await render([]);
    expect(rows()).toEqual([]);
    expect(container.textContent).toBe('ChecksNo broken links, images without alt text, untitled pages, leftover characters or outdated API names.');
  });

  it('keep the other page’s address left to right inside the sentence', async () => {
    await render([check({ code: 'duplicate-title', detail: 'api/quick-start/' })]);
    await toggle('duplicate-title');
    expect(container.textContent).toContain('Same title as \u2066/api/quick-start/\u2069');
  });
});

describe('site structure checks in the publish dialog', () => {
  it('names the line and what went over each Markdown parse limit, and keeps the publish warning advisory', async () => {
    await render(
      ['pageBytes:0:600000', 'lineCharacters:3:140000', 'syntaxMarkers:9:2048', 'nesting:12:70', 'nesting:412:70:tags', 'lineCharacters'].map(
        (detail) => check({ code: 'markdown-parse-limit', pageId: detail, detail }),
      ),
    );
    await toggle('markdown-parse-limit');
    // Six limits: the list opens on five.
    await act(async () => button('Show 1 more')?.click());
    const text = container.textContent ?? '';
    expect(text).toContain('Readers see the part over the limit as plain text and the rest of the page as usual.');
    expect(text).toContain('The page has 586 KiB of source text (limit 512 KiB), so all of it shows as plain text.');
    expect(text).toContain('Line 3 has 140,000 characters (limit 131,072).');
    expect(text).toContain('The paragraph starting on line 9 has 2,048 Markdown markers (limit 1,024).');
    expect(text).toContain('Line 12 nests 70 levels of quotes, lists or brackets (limit 64).');
    expect(text).toContain('Line 412 nests 70 tags (limit 64).');
    expect(container.querySelector('a[href*="fix=markdown-parse-limit"]')).not.toBeNull();
  });

  it('lists the Markdown parse limit after every other check, not beside empty pages', async () => {
    await render([
      check({ code: 'markdown-parse-limit', pageId: 'long', detail: 'nesting:412:70:tags' }),
      check({ code: 'empty-page', pageId: 'empty' }),
      check({ code: 'blog-root-group', pageId: 'blog' }),
    ]);
    const text = container.textContent ?? '';
    const titles = ['Empty pages', 'Docs filed under “Blog”', 'Markdown parsing limit'].map((title) => text.indexOf(title));
    expect(titles.every((at) => at >= 0)).toBe(true);
    expect([...titles].sort((a, b) => a - b)).toEqual(titles);
  });

  it('names, for each language, the page its readers land on instead of the home page, and opens the home page to fix it', async () => {
    await render([
      check({
        code: 'home-untranslated',
        detail: JSON.stringify({ language: 'ar', landing: 'كيف نضيف وسما', key: 'start', path: 'get-started' }),
      }),
      check({ code: 'home-untranslated', detail: JSON.stringify({ language: 'fr', landing: 'Étiquettes', key: null, path: 'get-started' }) }),
    ]);
    await toggle('home-untranslated');
    expect(container.textContent).toContain('Home page not translated');
    expect(container.textContent).toContain('Arabic readers who open your site land on “كيف نضيف وسما”.');
    expect(container.textContent).toContain('French readers who open your site land on “Étiquettes”.');
    // The exact change: the home page's translation key, or (without one) its address.
    expect(container.textContent).toContain('To fix it, set the Translation key of the Arabic home page to “start” in Page settings.');
    expect(container.textContent).toContain(
      'To fix it, give the French home page the address “\u2066/get-started\u2069”, or give both pages the same Translation key in Page settings.',
    );
    // One row for the home page, with its Fix link.
    expect([...container.querySelectorAll('a[href*="editor"]')].map((link) => link.getAttribute('href'))).toEqual([
      '/app/projects/project-1/editor?page=home&fix=home-untranslated',
    ]);
  });

  it('flags docs under a "Blog" section with a hint to rename it', async () => {
    await render([check({ code: 'blog-root-group', pageId: 'blog', title: 'Blog', path: 'blog' })]);
    await toggle('blog-root-group');
    expect(container.textContent).toContain('Docs filed under “Blog”');
    expect(container.textContent).toContain('Rename the section to what its pages are');
  });
});

describe('Fix buttons', () => {
  const versions = new Map([
    ['v1', 'Stable مستقر'],
    ['v2', 'Next تجريبي'],
  ]);
  const firstVersionCheck = check({
    code: 'broken-internal-link',
    severity: 'error',
    pageId: 'page-v1',
    versionId: 'v1',
    title: 'Guide',
    path: 'guide',
    detail: '/gone?x=1&y=2#intro',
  });
  const secondVersionCheck = { ...firstVersionCheck, pageId: 'page-v2', versionId: 'v2' };
  const versionChecks = [firstVersionCheck, secondVersionCheck];
  const renderChecks = (checks: PublishCheck[], versionNames?: ReadonlyMap<string, string>) => {
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      <PublishChecks
        checks={checks}
        loading={false}
        onFix={() => undefined}
        onRetry={() => undefined}
        projectId="project-1"
        retrying={false}
        versionNames={versionNames}
      />,
    );
    return container;
  };

  it('shows each known version inside its Fix link and accessible name, preserving its page and evidence', () => {
    const container = renderChecks(versionChecks, versions);
    const links = [...container.querySelectorAll('a')];
    expect(links.map((link) => link.textContent)).toEqual(['FixVersion: \u2068Stable مستقر\u2069', 'FixVersion: \u2068Next تجريبي\u2069']);
    expect(links.map((link) => link.querySelector('bdi')?.textContent)).toEqual([
      'Version: \u2068Stable مستقر\u2069',
      'Version: \u2068Next تجريبي\u2069',
    ]);
    expect(links.map((link) => computeAccessibleName(link))).toEqual([
      'Fix “Guide”: Broken links · /gone?x=1&y=2#intro · /guide · Version: \u2068Stable مستقر\u2069',
      'Fix “Guide”: Broken links · /gone?x=1&y=2#intro · /guide · Version: \u2068Next تجريبي\u2069',
    ]);
    expect(links.map((link) => Object.fromEntries(new URL(link.href, 'https://app.test').searchParams))).toEqual([
      { page: 'page-v1', fix: 'broken-internal-link', fixTarget: '/gone?x=1&y=2#intro' },
      { page: 'page-v2', fix: 'broken-internal-link', fixTarget: '/gone?x=1&y=2#intro' },
    ]);
  });

  it('keeps single-version markup identical and ignores unknown or absent version metadata', () => {
    const single = [firstVersionCheck, { ...firstVersionCheck, pageId: 'other' }];
    expect(renderChecks(single, versions).innerHTML).toBe(renderChecks(single).innerHTML);
    const mixed = [
      ...versionChecks,
      { ...firstVersionCheck, pageId: 'unknown', versionId: 'unknown' },
      { ...firstVersionCheck, pageId: 'legacy', versionId: undefined },
    ];
    const links = [...renderChecks(mixed, versions).querySelectorAll('a')];
    expect(links.slice(2).map((link) => link.textContent)).toEqual(['Fix', 'Fix']);
    expect(renderChecks(mixed, new Map([['v1', 'Stable']])).querySelector('a bdi')).toBeNull();
    expect(renderChecks(mixed).querySelector('a bdi')).toBeNull();
  });

  it('translates the version label in Arabic and isolates mixed-direction version names', () => {
    document.documentElement.setAttribute('data-locale', 'ar');
    try {
      const links = [...renderChecks(versionChecks, versions).querySelectorAll('a')];
      expect(links.map((link) => link.querySelector('bdi')?.textContent)).toEqual([
        'الإصدار: \u2068Stable مستقر\u2069',
        'الإصدار: \u2068Next تجريبي\u2069',
      ]);
      expect(links.map((link) => computeAccessibleName(link))).toEqual([
        expect.stringContaining('الإصدار: \u2068Stable مستقر\u2069'),
        expect.stringContaining('الإصدار: \u2068Next تجريبي\u2069'),
      ]);
    } finally {
      document.documentElement.removeAttribute('data-locale');
    }
  });

  it('closes on Fix without altering truncated evidence navigation', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement('div');
    const root = createRoot(container);
    const onFix = vi.fn();
    try {
      await act(async () =>
        root.render(
          <PublishChecks
            checks={[{ ...firstVersionCheck, reason: 'path-too-long' }, secondVersionCheck]}
            loading={false}
            onFix={onFix}
            onRetry={() => undefined}
            projectId="project-1"
            retrying={false}
            versionNames={versions}
          />,
        ),
      );
      const link = container.querySelector('a');
      if (!link) throw new Error('Missing Fix link');
      link.addEventListener('click', (event) => event.preventDefault());
      await act(async () => link.click());
      expect(onFix).toHaveBeenCalledOnce();
      expect(new URL(link.href, 'https://app.test').searchParams.get('fixTarget')).toBeNull();
      expect(new URL(link.href, 'https://app.test').searchParams.get('page')).toBe('page-v1');
    } finally {
      await act(async () => root.unmount());
    }
  });

  // P1-ED-002: two problems on one page produced two identical "Fix Get started in the editor".
  it('names each Fix after its page and its problem, so no two buttons share a name', async () => {
    await render([
      check({ code: 'broken-internal-link', severity: 'error', detail: '/configuration' }),
      check({ code: 'broken-internal-link', severity: 'error', detail: '/setup' }),
      check({ code: 'untitled-page' }),
      check({ code: 'empty-page' }),
    ]);
    const names = fixes().map((link) => link.getAttribute('aria-label'));
    for (const code of ['empty-page', 'untitled-page'] as const) {
      await toggle(code);
      names.push(...fixes().map((link) => link.getAttribute('aria-label')));
    }
    expect(names).toEqual([
      'Fix “Get started”: Broken links · /configuration · /get-started',
      'Fix “Get started”: Broken links · /setup · /get-started',
      'Fix “Get started”: Empty pages · /get-started',
      'Fix “Get started”: Untitled pages · /get-started',
    ]);
    expect(new Set(names).size).toBe(names.length);
  });

  // Sol review of #616: two pages with the same title shared one name.
  it('tells apart two pages with the same title by their address', async () => {
    await render([
      check({ code: 'duplicate-title', pageId: 'a', title: 'Guide', path: 'web/guide', detail: 'cli/guide' }),
      check({ code: 'duplicate-title', pageId: 'b', title: 'Guide', path: 'cli/guide', detail: 'web/guide' }),
    ]);
    await toggle('duplicate-title');
    const names = fixes().map((link) => link.getAttribute('aria-label'));
    expect(names).toEqual(['Fix “Guide”: Duplicate titles · /web/guide', 'Fix “Guide”: Duplicate titles · /cli/guide']);
  });
});

it('shows omitted components as warnings and lists each affected line', async () => {
  await render(['5', '9'].map((detail) => check({ code: 'mdx-component', detail })));
  if (rows()[0]?.[1] === 'false') await toggle('mdx-component');
  expect(container.textContent).toContain('Component omitted');
  expect(container.textContent).toContain('Line 5, Line 9');
  expect(container.textContent).toContain('Get started');
});
