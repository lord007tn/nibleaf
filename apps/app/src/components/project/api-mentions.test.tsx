// @vitest-environment jsdom
import { ConfirmProvider } from '@nibleaf/design-system/components/ui/confirm';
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
      <ConfirmProvider>
        <PublishChecks
          checks={checks}
          intentional={intentional}
          loading={false}
          onFix={() => undefined}
          onRetry={() => undefined}
          projectId="project-1"
          retrying={false}
        />
      </ConfirmProvider>,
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
    const text = plain(container.textContent);
    // The title and each row say it already: no hint repeats it.
    expect(text).not.toContain('These pages mention names');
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
    expect(container.querySelectorAll('li')).toHaveLength(2);
    const names = buttons('Mark as intentional').map((item) => computeAccessibleName(item));
    expect(new Set(names).size).toBe(2);
  });

  it('marks one mention, then Undo shows it again', async () => {
    await render([mention('links')]);
    await act(async () => buttons('Mark as intentional')[0]?.click());
    const items = [{ pageId: 'links', changeKey: 'a'.repeat(32) }];
    expect(mocks.mark).toHaveBeenLastCalledWith({ intentional: true, items });
    const undo = mocks.success.mock.calls[0]?.[1]?.action;
    expect(undo.label).toBe('Undo');
    await act(async () => undo.onClick());
    expect(mocks.mark).toHaveBeenLastCalledWith({ intentional: false, items });
  });

  it('says when a mention could not be marked, and offers no Undo', async () => {
    mocks.mark.mockRejectedValue(new Error('offline'));
    await render([mention('links')]);
    await act(async () => buttons('Mark as intentional')[0]?.click());
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it('moves focus to the list when the marked row goes', async () => {
    await render([mention('links'), mention('keys')]);
    mocks.mark.mockImplementation(async () => {
      await render([mention('keys')]);
    });
    const [first] = buttons('Mark as intentional');
    first?.focus();
    await act(async () => first?.click());
    expect(container.querySelector('[data-check-group="api-mention"]')?.contains(document.activeElement)).toBe(true);
  });

  it('marks all of five or more, says how many, and only after a confirmation', async () => {
    await render(['a', 'b', 'c', 'd'].map((id) => mention(id)));
    expect(container.textContent).not.toContain('Mark all as intentional');
    await render(['a', 'b', 'c', 'd', 'e'].map((id) => mention(id)));
    await act(async () => buttons('Mark all as intentional (5)')[0]?.click());
    expect(mocks.mark).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]');
    if (!dialog) throw new Error('No confirmation');
    await act(async () => buttons('Mark all as intentional (5)', dialog)[0]?.click());
    expect(mocks.mark).toHaveBeenCalledOnce();
    expect(mocks.mark.mock.calls[0]?.[0].items.map(({ pageId }: { pageId: string }) => pageId)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('names each type in the interface language', async () => {
    const changes: PublishCheck[] = [
      mention('keys', { change: 'type', from: { names: ['string', 'null'], format: 'uuid' }, to: { names: ['Key'], list: true } }, 'key_id'),
    ];
    await render(changes);
    expect(plain(container.textContent)).toContain('Type changed from string or null (uuid) to array of Key');
    await inLocale('ar', async () => {
      await render([...changes]);
      expect(plain(container.textContent)).toContain('تغيّر النوع من string أو null (uuid) إلى مصفوفة من Key');
      expect(container.textContent).not.toMatch(/array of| or /);
    });
  });

  it('names the button after the page and its language, not its address', async () => {
    await render([mention('links')]);
    const name = () => plain(computeAccessibleName(buttons('Mark as intentional')[0] as Element));
    expect(name()).toBe('Mark domain_id on “Page links” as intentional');
    await render([mention('links'), { ...mention('links-ar'), languageCode: 'ar' }]);
    const names = buttons('Mark as intentional').map((item) => plain(computeAccessibleName(item)));
    expect(names).toEqual(['Mark domain_id on “Page links (English)” as intentional', 'Mark domain_id on “Page links-ar (Arabic)” as intentional']);
    // The address still tells apart two pages with one title, as the description.
    const described = buttons('Mark as intentional')[0]?.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe('/links');
  });

  it('opens on five rows, then shows the rest and moves on to the next one', async () => {
    const all = Array.from({ length: 200 }, (_, index) => mention(`p${index}`));
    await render(all.slice(0, 5));
    expect(buttons('Show more')).toHaveLength(0);
    await render(all);
    expect(container.querySelectorAll('li')).toHaveLength(5);
    // What is out of sight is still counted, and marked with the rest.
    expect(buttons('Mark all as intentional (200)')).toHaveLength(1);
    await act(async () => buttons('Show more')[0]?.click());
    expect(container.querySelectorAll('li')).toHaveLength(200);
    expect(buttons('Show more')).toHaveLength(0);
    expect(container.querySelectorAll('li')[5]?.contains(document.activeElement)).toBe(true);
  });
});

describe('when the pages could not be checked', () => {
  const retry = vi.fn();
  const renderUnchecked = (checks: PublishCheck[], retrying = false) =>
    act(async () =>
      root.render(
        <ConfirmProvider>
          <PublishChecks
            checks={checks}
            loading={false}
            mentionsUnchecked
            onFix={() => undefined}
            onRetry={retry}
            projectId="project-1"
            retrying={retrying}
          />
        </ConfirmProvider>,
      ),
    );

  it('says so instead of saying that all checks passed, and tries again', async () => {
    await renderUnchecked([]);
    expect(container.textContent).toContain('Could not check for outdated API mentions.');
    expect(container.textContent).not.toContain('All checks passed');
    await act(async () => buttons('Try again')[0]?.click());
    expect(retry).toHaveBeenCalledOnce();
  });

  it('keeps the other checks, and says nothing once the pages were checked', async () => {
    const other: PublishCheck = { ...mention('a'), code: 'empty-page', apiChange: undefined };
    await renderUnchecked([other]);
    expect(container.textContent).toContain('Empty pages');
    expect(container.textContent).toContain('Could not check for outdated API mentions.');
    await render([]);
    expect(container.textContent).toContain('All checks passed');
    expect(container.textContent).not.toContain('Could not check');
  });
});

describe('mentions marked as intentional', () => {
  const toggle = () => container.querySelector<HTMLButtonElement>('[data-intentional] button[aria-expanded]');

  it('are listed when nothing is left to fix, and showing them only shows them', async () => {
    await render([], [mention('links'), mention('keys', {}, 'key_id')]);
    expect(container.textContent).toContain('2 mentions marked as intentional');
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
    const list = document.getElementById(toggle()?.getAttribute('aria-controls') ?? '');
    expect(list?.hidden).toBe(true);
    for (const expanded of ['true', 'false', 'true']) {
      await act(async () => toggle()?.click());
      expect(toggle()?.getAttribute('aria-expanded')).toBe(expanded);
    }
    expect(list?.hidden).toBe(false);
    expect(list?.textContent).toContain('Page links');
    expect(list?.textContent).toContain('key_id');
    expect(mocks.mark).not.toHaveBeenCalled();
  });

  it('are absent without any, and from an older server', async () => {
    await render([mention('links')], []);
    expect(toggle()).toBeNull();
    await render([mention('links')]);
    expect(toggle()).toBeNull();
  });

  it('lose their mark one at a time, by an action named after the page', async () => {
    await render([], [mention('links'), mention('keys')]);
    await act(async () => toggle()?.click());
    const remove = buttons('Remove mark');
    expect(remove.map((item) => plain(computeAccessibleName(item)))).toEqual([
      'Remove mark from domain_id on “Page links”',
      'Remove mark from domain_id on “Page keys”',
    ]);
    await act(async () => remove[1]?.click());
    expect(mocks.mark).toHaveBeenCalledExactlyOnceWith({ intentional: false, items: [{ pageId: 'keys', changeKey: 'a'.repeat(32) }] });
    mocks.mark.mockRejectedValueOnce(new Error('offline'));
    await act(async () => remove[0]?.click());
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('Could not save. Try again.');
  });

  it('open on five rows too', async () => {
    await render(
      [],
      Array.from({ length: 12 }, (_, index) => mention(`p${index}`)),
    );
    await act(async () => toggle()?.click());
    expect(container.querySelectorAll('li')).toHaveLength(5);
    await act(async () => buttons('Show more')[0]?.click());
    expect(container.querySelectorAll('li')).toHaveLength(12);
  });

  // The new checks can reach the page after the save has settled.
  it.each([
    ['the last row to review goes', [mention('links')], [], 'Mark as intentional', [], [mention('links')], '[data-intentional]'],
    ['one of two marks goes', [], [mention('links'), mention('keys')], 'Remove mark', [mention('links')], [mention('keys')], '[data-intentional]'],
    ['the last mark goes', [], [mention('links')], 'Remove mark', [mention('links')], [], '[data-check-group="api-mention"]'],
  ])('keep focus in the panel when %s', async (_, checks, marked, action, nextChecks, nextMarked, target) => {
    await render(checks, marked);
    await act(async () => toggle()?.click());
    const button = buttons(action)[0];
    button?.focus();
    await act(async () => button?.click());
    await render(nextChecks, nextMarked);
    expect(container.querySelector(target)?.contains(document.activeElement)).toBe(true);
  });

  it('leaves focus alone when the checks change for another reason', async () => {
    await render([mention('links'), mention('keys')]);
    await render([mention('keys')]);
    expect(document.activeElement).toBe(document.body);
  });
});
