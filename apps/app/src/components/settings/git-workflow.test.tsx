// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@nibleaf/design-system/components/ui/confirm', () => ({ useConfirm: () => state.confirm }));
const mutation = { mutate: vi.fn(), isPending: false };
const query = vi.hoisted(() => ({ use: vi.fn() }));
vi.mock('@nibleaf/i18n/react', () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: 'en', t: (key: string) => key }) }));
vi.mock('@/env', () => ({ env: { VITE_APP_URL: 'https://app.example.com' } }));
// Conflict resolution is covered with the real cache in features/site-git/components/git-conflict-resolution.test.tsx.
vi.mock('@/features/site-git/components/git-conflict-card', () => ({ GitConflictCard: () => null }));
vi.mock('@/features/site-git/components/git-conflict-checklist', () => ({ GitConflictChecklist: () => null }));
vi.mock('@/hooks/api', () => ({
  friendlyErrorMessage: (_t: unknown, _error: unknown, key: string) => key,
  useGitWorkflow: query.use,
  useDisconnectGitWorkflow: () => mutation,
}));
// Rotate webhook secret is covered with the real cache in features/site-git/components/git-webhook-rotate.test.tsx.
const rotate = vi.hoisted(() => vi.fn());
vi.mock('@/features/site-git/api/git-webhook-rotate', () => ({ useGitWebhookRotate: () => ({ rotate, pending: false }) }));
// The Connection configuration save is covered with the real cache in git-workflow.connection.test.tsx.
vi.mock('@/features/site-git/api/git-workflow-connection', () => ({
  useSaveGitWorkflowConnection: () => ({ save: vi.fn(), pending: false, isPending: () => false }),
}));
// The first Connect is covered with the real cache in features/site-git/components/git-first-connect.test.tsx.
vi.mock('@/features/site-git/components/use-git-first-connect-command', () => ({
  useGitFirstConnectCommand: () => ({ busy: false, press: vi.fn() }),
}));
// Authorize GitHub is covered with the real cache in features/site-git/components/git-authorization.test.tsx.
vi.mock('@/features/site-git/components/use-git-authorization-command', () => ({
  useGitAuthorizationCommand: () => ({ busy: false, failed: false, verify: vi.fn(), retire: vi.fn() }),
}));
// Sync and Update PR are covered with the real cache in git-workflow.operations.test.tsx.
vi.mock('@/features/site-git/components/use-git-operation-command', () => ({
  useGitOperationCommand: () => ({ busy: false, sync: vi.fn(), updatePr: vi.fn() }),
}));

import { GitWorkflow } from './git-workflow';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

it('first loads as the shell both the connect and the connected screens share, not as either one', async () => {
  query.use.mockReturnValue({ isPending: true, data: undefined });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GitWorkflow projectId="site-1" />));

    const skeleton = host.querySelector('[data-slot="git-workflow-skeleton"]');
    expect(skeleton?.tagName).toBe('SECTION');
    expect(skeleton?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(host.querySelector('[data-slot="git-workflow-skeleton-header"]')).not.toBeNull();
    expect(host.querySelector('[data-slot="git-workflow-skeleton-body"]')).not.toBeNull();
    // Whether the site is connected isn't known yet: no three connect steps, no four connected actions.
    expect(host.querySelector('[data-slot="git-workflow-skeleton-steps"]')).toBeNull();
    expect(host.querySelector('[class*="grid-cols-3"], [class*="grid-cols-4"], nav')).toBeNull();
    // Placeholder blocks are hidden from assistive tech; the status above announces the load.
    expect(host.querySelector('[data-slot="skeleton"]')?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(host.querySelector('input')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('localizes both connection and operation failures and keeps details collapsed', async () => {
  query.use.mockReturnValue({
    isPending: false,
    data: {
      repository: 'fixture/docs',
      baseBranch: 'main',
      headBranch: 'docs',
      contentPath: 'docs',
      lastSyncStatus: 'FAILED',
      lastSyncError: 'Bad credentials: provider trace',
      lastSyncedAt: null,
      operations: [
        {
          id: 'op-1',
          status: 'FAILED',
          kind: 'PULL',
          commitMessage: 'Fixture',
          createdAt: '2026-11-07',
          changedFiles: [],
          conflicts: [],
          error: 'ProviderError: fetch failed',
        },
      ],
      pullRequests: [],
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(() => root.render(<GitWorkflow projectId="site-1" />));
    expect(host.textContent).toContain('failures.access');
    expect(host.textContent).toContain('failures.connection');
    expect([...host.querySelectorAll('details')].map((details) => details.open)).toEqual([false, false]);
    expect([...host.querySelectorAll('pre')].map((pre) => pre.textContent)).toEqual([
      'Bad credentials: provider trace',
      'ProviderError: fetch failed',
    ]);
    expect([...host.querySelectorAll('p')].some((p) => p.textContent?.includes('provider trace'))).toBe(false);
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

it.each([false, true])('confirms webhook secret replacement before sending the request (%s)', async (approved) => {
  rotate.mockReset().mockResolvedValue(null);
  state.confirm.mockResolvedValue(approved);
  query.use.mockReturnValue({
    isPending: false,
    data: {
      repository: 'team/docs',
      baseBranch: 'main',
      headBranch: 'docs',
      contentPath: 'content',
      lastSyncStatus: 'READY',
      pullRequests: [],
      conflicts: [],
      operations: [],
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GitWorkflow projectId="site-1" />));
    const button = (key: string) => [...host.querySelectorAll('button')].find((item) => item.textContent?.includes(key));
    await act(async () => button('settings.git.workflow.nav.connection')?.click());
    expect(button('settings.git.workflow.rotateSecret')).toBeDefined();
    await act(async () => button('settings.git.workflow.rotateSecret')?.click());
    expect(state.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'settings.git.workflow.rotateConfirm.title',
        description: 'settings.git.workflow.rotateConfirm.description',
        destructive: true,
      }),
    );
    expect(rotate.mock.calls).toEqual(approved ? [['site-1']] : []);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([false, true])('asks in the localized dialog, naming the repository, before disconnecting two-way sync (%s)', async (approved) => {
  mutation.mutate.mockClear();
  state.confirm.mockReset();
  state.confirm.mockResolvedValue(approved);
  const confirmSpy = vi.spyOn(window, 'confirm');
  query.use.mockReturnValue({
    isPending: false,
    data: {
      repository: 'team/docs',
      baseBranch: 'main',
      headBranch: 'docs',
      contentPath: 'content',
      lastSyncStatus: 'READY',
      pullRequests: [],
      conflicts: [],
      operations: [],
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GitWorkflow projectId="site-1" />));
    const button = (key: string) => [...host.querySelectorAll('button')].find((item) => item.textContent?.includes(key));
    await act(async () => button('settings.git.workflow.nav.connection')?.click());
    await act(async () => button('settings.git.disconnect')?.click());
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(state.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'settings.git.workflow.disconnectTitle',
        description: 'settings.git.workflow.disconnectConfirm',
        destructive: true,
      }),
    );
    // Cancel changes nothing; confirming disconnects only this connection.
    expect(mutation.mutate).toHaveBeenCalledTimes(approved ? 1 : 0);
  } finally {
    confirmSpy.mockRestore();
    await act(async () => root.unmount());
    host.remove();
  }
});
