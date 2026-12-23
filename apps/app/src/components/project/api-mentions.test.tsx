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
const render = (checks: PublishCheck[]) =>
  act(async () =>
    root.render(
      <ConfirmProvider>
        <PublishChecks checks={checks} loading={false} onFix={() => undefined} projectId="project-1" />
      </ConfirmProvider>,
    ),
  );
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
      mention('keys', { key: 'b'.repeat(32), change: 'type', from: 'string', to: 'integer' }, 'expires_at'),
    ]);
    const text = (container.textContent ?? '').replace(/[\u2068\u2069]/g, '');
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

  it('marks all of five or more, only after a confirmation', async () => {
    await render(['a', 'b', 'c', 'd'].map((id) => mention(id)));
    expect(buttons('Mark all as intentional')).toHaveLength(0);
    await render(['a', 'b', 'c', 'd', 'e'].map((id) => mention(id)));
    await act(async () => buttons('Mark all as intentional')[0]?.click());
    expect(mocks.mark).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]');
    if (!dialog) throw new Error('No confirmation');
    await act(async () => buttons('Mark all as intentional', dialog)[0]?.click());
    expect(mocks.mark).toHaveBeenCalledOnce();
    expect(mocks.mark.mock.calls[0]?.[0].items.map(({ pageId }: { pageId: string }) => pageId)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
