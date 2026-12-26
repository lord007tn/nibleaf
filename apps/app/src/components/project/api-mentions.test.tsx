// @vitest-environment jsdom
import { computeAccessibleName } from 'dom-accessibility-api';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublishCheck } from '@/hooks/api/types';
import { PublishChecks } from './publish-checks';

const mocks = vi.hoisted(() => ({ mark: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock('@/hooks/api/api-mentions', () => ({ useMarkApiMentions: () => ({ mutateAsync: mocks.mark, isPending: false }) }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    params,
    search,
    children,
    to: _to,
    ...props
  }: {
    params: { projectId: string };
    search: Record<string, string>;
    children: ReactNode;
    to: string;
  }) => (
    <a {...props} href={`/app/projects/${params.projectId}/editor?${new URLSearchParams(search)}`}>
      {children}
    </a>
  ),
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const mention = (pageId: string, change: Partial<NonNullable<PublishCheck['apiChange']>> = {}, detail = 'domain_id'): PublishCheck => ({
  code: 'api-mention',
  severity: 'warning',
  pageId,
  languageCode: 'en',
  title: `Page ${pageId}`,
  path: pageId,
  detail,
  apiChange: { key: 'a'.repeat(32), name: detail, change: 'removed', ...change },
});

let container: HTMLDivElement;
let root: Root;
const render = (checks: PublishCheck[], intentional?: PublishCheck[]) =>
  act(async () =>
    root.render(
      <PublishChecks
        checks={checks}
        intentional={intentional}
        loading={false}
        onFix={() => undefined}
        onRetry={() => undefined}
        projectId="project-1"
        retrying={false}
      />,
    ),
  );
const plain = (value: string | null | undefined) => (value ?? '').replace(/[\u2068\u2069]/g, '');
const inLocale = async (locale: string, run: () => Promise<void>) => {
  document.documentElement.setAttribute('data-locale', locale);
  try {
    await run();
  } finally {
    document.documentElement.removeAttribute('data-locale');
  }
};
/** Opens the row of outdated API mentions. */
const open = async () => {
  const trigger = container.querySelector<HTMLButtonElement>('[data-check-group="api-mention"] button');
  if (trigger?.getAttribute('aria-expanded') === 'false') await act(async () => trigger.click());
};
const items = () => [...container.querySelectorAll('[data-row]')];
const buttons = (text: string, scope: ParentNode = container) =>
  [...scope.querySelectorAll('button')].filter((item) => item.textContent?.trim() === text);

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  mocks.mark.mockResolvedValue({ count: 1 });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe('outdated API names in the publish panel', () => {
  it('names what changed and the possible new name, and opens the exact text in the editor', async () => {
    await render([
      mention('links', { suggestion: 'domainId' }),
      mention('keys', { key: 'b'.repeat(32), change: 'type', from: { names: ['string'] }, to: { names: ['integer'] } }, 'expires_at'),
    ]);
    await open();
    const text = plain(container.textContent);
    // The row says once what happened: a removed name does not repeat it.
    expect(text.split('These names were removed from the API reference or changed type.')).toHaveLength(2);
    expect(text).not.toContain('No longer in the API reference');
    expect(text).toContain('domain_id');
    expect(text).toContain('domainId');
    expect(text).toContain('string');
    expect(text).toContain('integer');
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/app/projects/project-1/editor?page=links&fix=api-mention&fixTarget=domain_id',
      '/app/projects/project-1/editor?page=keys&fix=api-mention&fixTarget=expires_at',
    ]);
    for (const code of container.querySelectorAll('code')) expect(code.getAttribute('dir')).toBe('ltr');
  });

  it('keeps two changes found through the same text on one page apart', async () => {
    await render([mention('links'), mention('links', { key: 'b'.repeat(32), name: 'Link.domain_id' })]);
    await open();
    expect(items()).toHaveLength(2);
    // Both under their page, which is named once.
    expect(container.textContent?.split('Page links')).toHaveLength(2);
    expect(container.textContent?.split('/links')).toHaveLength(2);
    const names = buttons('Mark as intentional').map((item) => computeAccessibleName(item));
    expect(new Set(names).size).toBe(2);
  });

  it('marks one mention, then Undo shows it again', async () => {
    await render([mention('links')]);
    await open();
    await act(async () => buttons('Mark as intentional')[0]?.click());
    const marked = [{ pageId: 'links', changeKey: 'a'.repeat(32) }];
    expect(mocks.mark).toHaveBeenLastCalledWith({ intentional: true, items: marked });
    expect(mocks.success.mock.calls[0]?.[0]).toBe('1 mention marked as intentional');
    const undo = mocks.success.mock.calls[0]?.[1]?.action;
    expect(undo.label).toBe('Undo');
    await act(async () => undo.onClick());
    expect(mocks.mark).toHaveBeenLastCalledWith({ intentional: false, items: marked });
  });

  it('says when a mention could not be marked, and offers no Undo', async () => {
    mocks.mark.mockRejectedValue(new Error('offline'));
    await render([mention('links')]);
    await open();
    await act(async () => buttons('Mark as intentional')[0]?.click());
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it('moves focus to the list when the marked row goes', async () => {
    await render([mention('links'), mention('keys')]);
    await open();
    mocks.mark.mockImplementation(async () => {
      await render([mention('keys')]);
    });
    const [first] = buttons('Mark as intentional');
    first?.focus();
    await act(async () => first?.click());
    expect(container.querySelector('[data-check-group="api-mention"]')?.contains(document.activeElement)).toBe(true);
  });

  it('marks all of five or more, and asks first, in the row', async () => {
    await render(['a', 'b', 'c', 'd'].map((id) => mention(id)));
    await open();
    expect(container.textContent).not.toContain('Mark all as intentional');
    await render(['a', 'b', 'c', 'd', 'e'].map((id) => mention(id)));
    await act(async () => buttons('Mark all as intentional (5)')[0]?.click());
    expect(mocks.mark).not.toHaveBeenCalled();
    // The sheet is a dialog already: no second one opens over it.
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull();
    expect(container.textContent).toContain('Mark all 5 as intentional? This hides them for everyone on this site.');
    expect(buttons('Mark all as intentional (5)')).toHaveLength(0);
    // Focus starts on the answer that changes nothing, and Cancel gives it back.
    expect(document.activeElement).toBe(buttons('Cancel')[0]);
    await act(async () => buttons('Cancel')[0]?.click());
    expect(mocks.mark).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(buttons('Mark all as intentional (5)')[0]);
    await act(async () => buttons('Mark all as intentional (5)')[0]?.click());
    await act(async () => buttons('Mark all')[0]?.click());
    expect(mocks.mark).toHaveBeenCalledOnce();
    expect(mocks.mark.mock.calls[0]?.[0].items.map(({ pageId }: { pageId: string }) => pageId)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(mocks.success.mock.calls[0]?.[0]).toBe('5 mentions marked as intentional');
  });

  it('keeps the question when marking all fails, so it can be tried again', async () => {
    mocks.mark.mockRejectedValueOnce(new Error('offline'));
    await render(['a', 'b', 'c', 'd', 'e'].map((id) => mention(id)));
    await open();
    await act(async () => buttons('Mark all as intentional (5)')[0]?.click());
    await act(async () => buttons('Mark all')[0]?.click());
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('Could not save. Try again.', expect.anything());
    expect(mocks.success).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Mark all 5 as intentional?');
    await act(async () => buttons('Mark all')[0]?.click());
    expect(mocks.mark).toHaveBeenCalledTimes(2);
    expect(mocks.success).toHaveBeenCalledOnce();
  });

  it('names each type in the interface language', async () => {
    const changes: PublishCheck[] = [
      mention('keys', { change: 'type', from: { names: ['string', 'null'], format: 'uuid' }, to: { names: ['Key'], list: true } }, 'key_id'),
    ];
    await render(changes);
    await open();
    expect(plain(container.textContent)).toContain('Type changed from string or null (uuid) to array of Key');
    await inLocale('ar', async () => {
      await render([...changes]);
      expect(plain(container.textContent)).toContain('تغيّر النوع من string أو null (uuid) إلى مصفوفة من Key');
      expect(container.textContent).not.toMatch(/array of| or /);
    });
  });

  it('names the button after the page and its language, not its address', async () => {
    await render([mention('links')]);
    await open();
    const name = () => plain(computeAccessibleName(buttons('Mark as intentional')[0] as Element));
    expect(name()).toBe('Mark domain_id on “Page links” as intentional');
    await render([mention('links'), { ...mention('links-ar'), languageCode: 'ar' }]);
    const names = buttons('Mark as intentional').map((item) => plain(computeAccessibleName(item)));
    expect(names).toEqual(['Mark domain_id on “Page links (English)” as intentional', 'Mark domain_id on “Page links-ar (Arabic)” as intentional']);
    // The address still tells apart two pages with one title, as the description.
    const described = buttons('Mark as intentional')[0]?.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe('/links');
  });

  it('opens on five mentions, then shows five more each time and moves on to the next one', async () => {
    const all = Array.from({ length: 200 }, (_, index) => mention(`p${index}`));
    await render(all.slice(0, 5));
    await open();
    expect(container.textContent).not.toMatch(/Show \d+ more/);
    await render(all);
    expect(items()).toHaveLength(5);
    // What is out of sight is still counted, and marked with the rest.
    expect(container.querySelector('h4')?.textContent).toContain('200 warnings');
    expect(buttons('Mark all as intentional (200)')).toHaveLength(1);
    for (const shown of [10, 15]) {
      await act(async () => buttons('Show 5 more')[0]?.click());
      expect(items()).toHaveLength(shown);
      expect(items()[shown - 5]?.contains(document.activeElement)).toBe(true);
    }
  });
});

describe('when the pages could not be checked', () => {
  const retry = vi.fn();
  const renderUnchecked = (checks: PublishCheck[], retrying = false) =>
    act(async () =>
      root.render(
        <PublishChecks
          checks={checks}
          loading={false}
          mentionsUnchecked
          onFix={() => undefined}
          onRetry={retry}
          projectId="project-1"
          retrying={retrying}
        />,
      ),
    );

  it('says so instead of saying that all checks passed, and tries again', async () => {
    await renderUnchecked([]);
    expect(container.querySelector('h4')?.textContent).toBe('Outdated API mentionsNot checked');
    await open();
    expect(container.textContent).toContain('Could not check for outdated API mentions.');
    expect(container.textContent).not.toContain('No broken links');
    await act(async () => buttons('Try again')[0]?.click());
    expect(retry).toHaveBeenCalledOnce();
  });

  it('keeps the other checks, and says nothing once the pages were checked', async () => {
    const other: PublishCheck = { ...mention('a'), code: 'empty-page', apiChange: undefined };
    await renderUnchecked([other]);
    expect(container.textContent).toContain('Empty pages1 warning');
    await open();
    expect(container.textContent).toContain('Could not check for outdated API mentions.');
    await render([]);
    expect(container.textContent).toContain('No broken links');
    expect(container.textContent).not.toContain('Could not check');
  });
});

describe('mentions marked as intentional', () => {
  const toggle = () => container.querySelector<HTMLButtonElement>('[data-intentional] button[aria-expanded]');

  it('are counted and listed by their row when nothing is left to review', async () => {
    await render([], [mention('links'), mention('keys', {}, 'key_id')]);
    expect(container.querySelector('h4')?.textContent).toBe('Outdated API mentions2 mentions marked as intentional');
    // Not beside a line that says there are none.
    expect(container.textContent).not.toContain('or outdated API names');
    await open();
    // The row counts them already: no second line to open.
    expect(toggle()).toBeNull();
    expect(container.textContent).toContain('Page links');
    expect(container.textContent).toContain('key_id');
    expect(mocks.mark).not.toHaveBeenCalled();
  });

  it('are one closed line under the mentions to review, and opening it only shows them', async () => {
    await render([mention('home')], [mention('links')]);
    await open();
    expect(toggle()?.textContent).toBe('1 mention marked as intentional');
    const list = document.getElementById(toggle()?.getAttribute('aria-controls') ?? '');
    expect(list?.hidden).toBe(true);
    for (const expanded of ['true', 'false', 'true']) {
      await act(async () => toggle()?.click());
      expect(toggle()?.getAttribute('aria-expanded')).toBe(expanded);
    }
    expect(list?.hidden).toBe(false);
    expect(list?.textContent).toContain('Page links');
    expect(mocks.mark).not.toHaveBeenCalled();
  });

  it('are absent without any, and from an older server', async () => {
    await render([mention('links')], []);
    await open();
    expect(toggle()).toBeNull();
    await render([mention('links')]);
    expect(toggle()).toBeNull();
  });

  it('lose their mark one at a time, by an action named after the page', async () => {
    await render([], [mention('links'), mention('keys')]);
    await open();
    const remove = buttons('Remove mark');
    expect(remove.map((item) => plain(computeAccessibleName(item)))).toEqual([
      'Remove mark from domain_id on “Page links”',
      'Remove mark from domain_id on “Page keys”',
    ]);
    await act(async () => remove[1]?.click());
    expect(mocks.mark).toHaveBeenCalledExactlyOnceWith({ intentional: false, items: [{ pageId: 'keys', changeKey: 'a'.repeat(32) }] });
    mocks.mark.mockRejectedValueOnce(new Error('offline'));
    await act(async () => remove[0]?.click());
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('Could not save. Try again.', expect.anything());
  });

  it('open on five rows too', async () => {
    await render(
      [],
      Array.from({ length: 12 }, (_, index) => mention(`p${index}`)),
    );
    await open();
    expect(items()).toHaveLength(5);
    await act(async () => buttons('Show 5 more')[0]?.click());
    expect(items()).toHaveLength(10);
    await act(async () => buttons('Show 2 more')[0]?.click());
    expect(items()).toHaveLength(12);
  });

  // The new checks can reach the page after the save has settled.
  it.each([
    ['the last row to review goes', [mention('links')], [], 'Mark as intentional', [], [mention('links')]],
    ['one of two marks goes', [], [mention('links'), mention('keys')], 'Remove mark', [mention('links')], [mention('keys')]],
    ['the last mark goes', [], [mention('links')], 'Remove mark', [mention('links')], []],
  ])('keep focus in the panel when %s', async (_, checks, marked, action, nextChecks, nextMarked) => {
    await render(checks, marked);
    await open();
    const button = buttons(action)[0];
    button?.focus();
    await act(async () => button?.click());
    await render(nextChecks, nextMarked);
    expect(container.querySelector('[data-check-group="api-mention"]')?.contains(document.activeElement)).toBe(true);
  });

  it('leaves focus alone when the checks change for another reason', async () => {
    await render([mention('links'), mention('keys')]);
    await render([mention('keys')]);
    expect(document.activeElement).toBe(document.body);
  });
});
