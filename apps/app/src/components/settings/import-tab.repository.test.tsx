// @vitest-environment jsdom
// The Mintlify and GitBook imports in ImportTab. Real QueryClient (the app's own), the real mutation and the real
// component; only the HTTP calls are replaced, and held until the test answers them.
//
// Which cases ordinary use reaches: a double press, choosing another source chip while a request runs (and coming
// back), leaving for another site (the settings page keys the tab by site, so that is an unmount) and returning.
// A site change on the *same* instance is not reachable through the settings page; those tests are marked
// "programmatic" and check identity only.
import { translateFn } from '@nibleaf/i18n';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  locale: 'en' as 'en' | 'ar',
  ghost: vi.fn(),
  mintlify: vi.fn(),
  gitbook: vi.fn(),
  rehearsal: vi.fn(),
  download: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { error: mocks.error, success: mocks.success } }));
vi.mock('@/lib/download-text', () => ({ downloadText: mocks.download }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <a className={className} href="#settings">
      {children}
    </a>
  ),
}));
vi.mock('@nibleaf/i18n/react', async () => {
  const { translateFn: translate } = await vi.importActual<typeof import('@nibleaf/i18n')>('@nibleaf/i18n');
  const t = (key: Parameters<typeof translate>[0], variables?: Parameters<typeof translate>[1]) => translate(key, variables, mocks.locale);
  return { useT: () => t, useLocale: () => ({ t, locale: mocks.locale }) };
});
vi.mock('@/services/api', () => ({
  api: {
    app: {
      projects: {
        ':projectId': {
          deployments: { changes: { $get: async () => json(200, { data: { hasRealContent: false } }) } },
          settings: {
            import: {
              ghost: { $post: mocks.ghost },
              mintlify: { $post: mocks.mintlify },
              gitbook: { $post: mocks.gitbook, rehearsal: { $post: mocks.rehearsal } },
            },
          },
        },
      },
    },
  },
}));

import type { ImportRehearsal } from '@nibleaf/shared/import-rehearsal';
import { queryKeys } from '@/hooks/api/query-keys';
import { createQueryClient } from '@/integrations/tanstack-query/query-client';
import { ImportTab } from './import-tab';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const t = (key: Parameters<typeof translateFn>[0], variables?: Parameters<typeof translateFn>[1]) => translateFn(key, variables, mocks.locale);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SUMMARY = { imported: 3, updated: 1, skipped: 0, warnings: [] };
const ok = () => json(200, { data: SUMMARY });
const REVISION = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const GUARD = { revision: REVISION, draft: 'draft-1', language: 'language-1', options: 'options-1' };
const REPORT: ImportRehearsal = {
  version: 1,
  provider: 'gitbook',
  createdAt: '2026-12-20T09:00:00.000Z',
  source: { repo: 'acme/handbook', ref: 'main', revision: REVISION },
  target: { language: 'en', replaceExisting: false },
  guard: GUARD,
  importable: true,
  blockers: [],
  pages: [{ source: 'intro.md', title: 'Intro', plannedPath: '/intro', path: '/intro', status: 'changed', editedAt: '2026-12-18T09:00:00.000Z' }],
  removed: [],
  redirects: [],
  images: [],
  links: [],
  anchors: [],
  blocks: [],
  skipped: [],
  untranslated: [],
};
const previewed = (part: Partial<ImportRehearsal> = {}) => json(200, { data: { ...REPORT, ...part } });
const refusal = (status: number, error: Record<string, unknown>) => async () => json(status, { error: { message: 'Refused', ...error } });
/** Lets mutations settle: TanStack tells React on a timer, so each tick gets its own act. */
const settle = async () => {
  for (let tick = 0; tick < 4; tick += 1) await act(async () => new Promise((done) => setTimeout(done, 0)));
};
function held() {
  let resolve: (value: Response) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<Response>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return {
    promise,
    answer: async (response: Response) => {
      await act(async () => resolve(response));
      await settle();
    },
    drop: async (error: unknown) => {
      await act(async () => reject(error));
      await settle();
    },
  };
}

let container: HTMLDivElement;
let root: Root;
let client: ReturnType<typeof createQueryClient>;
let refreshed: () => unknown[];

const render = async (node: ReactNode) => {
  await act(async () => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
  await settle();
};
const tab = (projectId: string | undefined, key?: string) => render(<ImportTab key={key} projectId={projectId} />);

const buttons = () => [...container.querySelectorAll('button')];
/** A source in the picker, found by its label. */
const chip = (label: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (item) => document.getElementById(item.getAttribute('aria-labelledby') ?? '')?.textContent?.trim() === label,
  );
/** The error shown under a field, by the field's id. */
const fieldError = (id: string) => container.querySelector(`#${id}-error`)?.textContent ?? '';
/** The button that sends the source's import, or shows that one runs: its running text is always in the markup (hidden while idle). */
const importButton = () => {
  const running = buttons().filter((item) => item.textContent?.includes(t('settings.import.running')));
  // GitBook's report has its own Import, after the form's preview button.
  return running.at(-1);
};
const previewButton = () =>
  buttons().find((item) =>
    (['settings.import.rehearsal.run', 'settings.import.rehearsal.again'] as const).some((key) => item.textContent?.includes(t(key))),
  );
const reportSection = () => container.querySelector('[data-slot="import-rehearsal"]');
const press = async (element: HTMLElement | undefined) => {
  await act(async () => element?.click());
  await settle();
};
const MINTLIFY = () => t('settings.import.mintlify.title');
const GITBOOK = () => t('settings.import.gitbook.title');
const chooseSource = (label: string) => press(chip(label));
const field = (selector: string) => {
  const input = container.querySelector<HTMLInputElement>(selector);
  if (!input) throw new Error(`no ${selector}`);
  return input;
};
const type = async (selector: string, value: string) => {
  const input = field(selector);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const replaceSwitch = () => {
  const element = container.querySelector<HTMLElement>('[role="switch"]');
  if (!element) throw new Error('no replace switch');
  return element;
};
/** A GitBook import is previewed first; its Import button is on the preview. */
const importGitbook = async () => {
  await press(previewButton());
  expect(reportSection()).not.toBeNull();
  await press(importButton());
};
/** A source chosen and a fictional repository typed, as people paste it. */
const ready = async (label: string, repo = '  https://github.com/acme/handbook.git  ') => {
  await chooseSource(label);
  await type('#import-repo', repo);
};
const isBusy = (button = importButton()) => button?.getAttribute('aria-busy') === 'true';
const isDisabled = (button = importButton()) => Boolean(button?.disabled || button?.getAttribute('aria-disabled') === 'true');
const mintlifyPosts = () => mocks.mintlify.mock.calls.map(([request]) => request);
const gitbookPosts = () => mocks.gitbook.mock.calls.map(([request]) => request);
const previewPosts = () => mocks.rehearsal.mock.calls.map(([request]) => request);
const errors = () => mocks.error.mock.calls.map(([message]) => message);
const showsResult = () => buttons().some((item) => item.textContent?.trim() === t('settings.import.again'));
const siteRefresh = (projectId: string) => [queryKeys.pages.allForProject(projectId), queryKeys.projects.detail(projectId), queryKeys.projects.all()];

beforeEach(() => {
  mocks.locale = 'en';
  client = createQueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  refreshed = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey);
  mocks.ghost.mockReset().mockImplementation(async () => ok());
  mocks.mintlify.mockReset().mockImplementation(async () => ok());
  mocks.gitbook.mockReset().mockImplementation(async () => ok());
  mocks.rehearsal.mockReset().mockImplementation(async () => previewed());
  mocks.download.mockReset();
  mocks.success.mockReset();
  mocks.error.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('Mintlify and GitBook imports own their request', () => {
  it.each([0, 2])('refreshes Trash and only shows a positive page count after replacement (%i pages)', async (trashed) => {
    mocks.mintlify.mockImplementation(async () => json(200, { data: { ...SUMMARY, trashed } }));
    await tab('site-a');
    await ready(MINTLIFY());
    await press(replaceSwitch());
    await press(importButton());
    if (trashed) expect(container.textContent).toContain('Pages moved to Trash: 2');
    else expect(container.textContent).not.toContain('Pages moved to Trash');
    expect(refreshed()).toContainEqual(queryKeys.pageTrash.all('site-a'));
  });

  it('sends the normalized Mintlify body for the site, omitting empty optional fields', async () => {
    await tab('site-a');
    await ready(MINTLIFY());
    await press(importButton());
    expect(mintlifyPosts()).toEqual([{ param: { projectId: 'site-a' }, json: { repo: 'acme/handbook', replaceExisting: false } }]);
    expect(gitbookPosts()).toEqual([]);
    expect(refreshed()).toEqual(siteRefresh('site-a'));
    expect(mocks.success).toHaveBeenCalledWith(t('settings.import.success'));
    expect(showsResult()).toBe(true);
  });

  it('sends every GitBook field as typed, trimmed, with the replace opt-in', async () => {
    await tab('site-a');
    await ready(GITBOOK(), 'acme/handbook');
    await type('#import-branch', '  release/v2  ');
    await type('#import-source-url', ' https://help.example.com/docs ');
    await type('#import-gitbook-path', '  /spaces/guides/  ');
    expect(replaceSwitch().getAttribute('aria-checked')).toBe('false');
    await press(replaceSwitch());
    await importGitbook();
    expect(gitbookPosts()).toEqual([
      {
        param: { projectId: 'site-a' },
        json: {
          sourceUrl: 'https://help.example.com/docs',
          repo: 'acme/handbook',
          branch: 'release/v2',
          replaceExisting: true,
          path: 'spaces/guides',
          expected: GUARD,
        },
      },
    ]);
    expect(mintlifyPosts()).toEqual([]);
  });

  it.each([
    ['not owner/repo', 'acme', '', 'import-repo', 'settings.import.mintlify.invalidRepo'],
    ['another host', 'https://gitlab.com/acme/handbook', '', 'import-repo', 'settings.import.mintlify.invalidRepo'],
    [
      'a source URL with credentials',
      'acme/handbook',
      'https://user:secret@help.example.com',
      'import-source-url',
      'settings.import.invalidSourceUrl',
    ],
    ['a source URL with another protocol', 'acme/handbook', 'ftp://help.example.com', 'import-source-url', 'settings.import.invalidSourceUrl'],
  ] as const)('refuses %s before sending, under the field, keeping what was typed', async (_case, repo, sourceUrl, id, message) => {
    await tab('site-a');
    await ready(MINTLIFY(), repo);
    if (sourceUrl) await type('#import-source-url', sourceUrl);
    await press(importButton());
    expect(fieldError(id)).toBe(t(message));
    expect(document.activeElement?.id).toBe(id);
    expect(errors()).toEqual([]);
    expect(mintlifyPosts()).toEqual([]);
    expect(isBusy()).toBe(false);
    expect(field('#import-repo').value).toBe(repo);
  });

  it('sends once for presses in the same tick, and stays busy (keeping focus) until the answer', async () => {
    await tab('site-a');
    await ready(MINTLIFY());
    const answer = held();
    mocks.mintlify.mockImplementation(() => answer.promise);
    const button = importButton();
    button?.focus();
    await act(async () => {
      button?.click();
      button?.click();
    });
    await settle();
    expect(isBusy()).toBe(true);
    expect(importButton()?.disabled).toBe(false);
    expect(importButton()?.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(importButton());
    await press(importButton());
    await answer.answer(ok());
    expect(mintlifyPosts()).toHaveLength(1);
    expect(mocks.success).toHaveBeenCalledTimes(1);
  });

  it('sends what was pressed, even when the fields change while it runs', async () => {
    await tab('site-a');
    await ready(MINTLIFY());
    const answer = held();
    mocks.mintlify.mockImplementation(() => answer.promise);
    await press(importButton());
    await type('#import-repo', 'other/repo');
    await press(replaceSwitch());
    await answer.answer(ok());
    expect(mintlifyPosts()).toEqual([{ param: { projectId: 'site-a' }, json: { repo: 'acme/handbook', replaceExisting: false } }]);
  });

  it('keeps the other providers busy while one runs (no simultaneous imports), with the chips still usable', async () => {
    await tab('site-a');
    await ready(MINTLIFY());
    const answer = held();
    mocks.mintlify.mockImplementation(() => answer.promise);
    await press(importButton());
    await chooseSource(GITBOOK());
    expect(chip(GITBOOK())?.getAttribute('aria-checked')).toBe('true');
    expect(isBusy()).toBe(true);
    await press(importButton());
    await chooseSource(t('settings.import.ghost.title'));
    expect(isBusy()).toBe(true);
    await press(importButton());
    expect(gitbookPosts()).toEqual([]);
    expect(mocks.ghost).not.toHaveBeenCalled();
    await answer.answer(ok());
    expect(isBusy()).toBe(false);
  });

  it('stays busy for Mintlify while a Ghost import runs', async () => {
    await tab('site-a');
    await chooseSource(t('settings.import.ghost.title'));
    await type('#import-ghost-url', 'https://blog.example.com');
    const input = field('#import-ghost-file');
    const file = new File([JSON.stringify({ db: [{ data: { posts: [] } }] })], 'journal.ghost.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    const answer = held();
    mocks.ghost.mockImplementation(() => answer.promise);
    await press(importButton());
    await vi.waitFor(() => expect(mocks.ghost).toHaveBeenCalledTimes(1));
    await ready(MINTLIFY());
    expect(isBusy()).toBe(true);
    await press(importButton());
    expect(mintlifyPosts()).toEqual([]);
    await answer.answer(ok());
    expect(isBusy()).toBe(false);
  });

  it('keeps an accepted Mintlify import after switching to GitBook: its site is refreshed, and its result does not replace the GitBook form', async () => {
    await tab('site-a');
    await ready(MINTLIFY());
    const answer = held();
    mocks.mintlify.mockImplementation(() => answer.promise);
    await press(importButton());
    await chooseSource(GITBOOK());
    await type('#import-repo', 'acme/other');
    await answer.answer(ok());
    expect(refreshed()).toEqual(siteRefresh('site-a'));
    expect(showsResult()).toBe(false);
    expect(mocks.success).not.toHaveBeenCalled();
    expect(chip(GITBOOK())?.getAttribute('aria-checked')).toBe('true');
    expect(field('#import-repo').value).toBe('acme/other');
    expect(isBusy()).toBe(false);
    expect(mintlifyPosts()).toHaveLength(1);
  });

  it('does not report a stale failure into another provider’s form', async () => {
    await tab('site-a');
    await ready(GITBOOK());
    const answer = held();
    mocks.gitbook.mockImplementation(() => answer.promise);
    await importGitbook();
    await chooseSource(MINTLIFY());
    await answer.answer(json(409, { error: { code: 'import:in_progress', message: 'Running' } }));
    expect(mocks.error).not.toHaveBeenCalled();
    expect(isBusy()).toBe(false);
  });

  it('stays busy after Mintlify → GitBook → Mintlify while it runs, and does not report into the reopened form', async () => {
    await tab('site-a');
    await ready(MINTLIFY());
    const answer = held();
    mocks.mintlify.mockImplementation(() => answer.promise);
    await press(importButton());
    await chooseSource(GITBOOK());
    await chooseSource(MINTLIFY());
    expect(isBusy()).toBe(true);
    await press(importButton());
    await answer.answer(ok());
    expect(mintlifyPosts()).toHaveLength(1);
    expect(mocks.success).not.toHaveBeenCalled();
    expect(showsResult()).toBe(false);
    expect(refreshed()).toEqual(siteRefresh('site-a'));
  });

  it('refreshes the site it was sent for after the tab leaves for another site (keyed), and reports nothing', async () => {
    await tab('site-a', 'import-site-a');
    await ready(GITBOOK());
    const answer = held();
    mocks.gitbook.mockImplementation(() => answer.promise);
    await importGitbook();
    await tab('site-b', 'import-site-b');
    await ready(GITBOOK());
    expect(isBusy()).toBe(false);
    await answer.answer(ok());
    expect(refreshed()).toEqual(siteRefresh('site-a'));
    expect(mocks.success).not.toHaveBeenCalled();
    expect(showsResult()).toBe(false);
  });

  it('shows the site busy after a keyed A → B → A remount while its import still runs, and sends nothing more', async () => {
    await tab('site-a', 'import-site-a');
    await ready(MINTLIFY());
    const answer = held();
    mocks.mintlify.mockImplementation(() => answer.promise);
    await press(importButton());
    await tab('site-b', 'import-site-b');
    await tab('site-a', 'import-site-a-again');
    await ready(MINTLIFY());
    expect(isBusy()).toBe(true);
    await press(importButton());
    expect(mintlifyPosts()).toHaveLength(1);
    await answer.answer(ok());
    expect(mocks.success).not.toHaveBeenCalled();
    expect(isBusy()).toBe(false);
  });

  it('programmatic: refreshes the site it was sent for when the same instance has moved to another', async () => {
    await tab('site-a');
    await ready(MINTLIFY());
    const answer = held();
    mocks.mintlify.mockImplementation(() => answer.promise);
    await press(importButton());
    await tab('site-b');
    await answer.answer(ok());
    expect(mintlifyPosts()).toEqual([{ param: { projectId: 'site-a' }, json: { repo: 'acme/handbook', replaceExisting: false } }]);
    expect(refreshed()).toEqual(siteRefresh('site-a'));
    expect(mocks.success).not.toHaveBeenCalled();
    expect(showsResult()).toBe(false);
  });

  it('programmatic: A → B → A on the same instance is a new panel, still busy for A', async () => {
    await tab('site-a');
    await ready(GITBOOK());
    const answer = held();
    mocks.gitbook.mockImplementation(() => answer.promise);
    await importGitbook();
    await tab('site-b');
    expect(isBusy()).toBe(false);
    await tab('site-a');
    expect(isBusy()).toBe(true);
    await answer.drop(new TypeError('fetch failed'));
    expect(mocks.error).not.toHaveBeenCalled();
    expect(refreshed()).toEqual([]);
    expect(gitbookPosts()).toHaveLength(1);
  });

  it('refreshes nothing after a refusal, keeps every field, and sends the same body on retry', async () => {
    await tab('site-a');
    await ready(GITBOOK(), 'acme/handbook');
    await type('#import-gitbook-path', 'docs');
    await press(replaceSwitch());
    mocks.gitbook.mockImplementationOnce(refusal(409, { code: 'import:in_progress' }));
    await importGitbook();
    expect(errors()).toEqual([t('settings.import.inProgress')]);
    expect(refreshed()).toEqual([]);
    expect(isBusy()).toBe(false);
    expect(isDisabled()).toBe(false);
    expect(field('#import-repo').value).toBe('acme/handbook');
    expect(field('#import-gitbook-path').value).toBe('docs');
    expect(replaceSwitch().getAttribute('aria-checked')).toBe('true');
    await press(importButton());
    const body = { repo: 'acme/handbook', replaceExisting: true, path: 'docs', expected: GUARD };
    expect(gitbookPosts()).toEqual([
      { param: { projectId: 'site-a' }, json: body },
      { param: { projectId: 'site-a' }, json: body },
    ]);
    expect(showsResult()).toBe(true);
  });

  it.each([
    ['import:busy', refusal(503, { code: 'import:busy' }), () => t('settings.import.busy')],
    [
      'import:timed_out with nothing changed',
      refusal(503, { code: 'import:timed_out', details: { mayHaveChanged: false } }),
      () => 'The import timed out. No pages were added or changed. Try again. If it times out again, import less content at a time.',
    ],
    [
      'import:timed_out after it may have changed something',
      refusal(503, { code: 'import:timed_out', details: { mayHaveChanged: true } }),
      () => 'The import timed out. Some pages, languages or versions may have changed. Check them, then import less content at a time.',
    ],
    [
      'import:failed with nothing changed',
      refusal(500, { code: 'import:failed', details: { mayHaveChanged: false } }),
      () =>
        'The import stopped because of a problem on the server. No pages were added or changed. Try again in a few minutes. If it keeps failing, contact Nibleaf support on Cloud or your server administrator if you self-host.',
    ],
    [
      'import:failed after it may have changed something',
      refusal(500, { code: 'import:failed', details: { mayHaveChanged: true } }),
      () =>
        'The import stopped because of a problem on the server. Some pages, languages or versions may have changed. Check them before you import again. If it keeps failing, contact Nibleaf support on Cloud or your server administrator if you self-host.',
    ],
    [
      'a section that cannot fit in Trash',
      refusal(413, { code: 'page:trash_too_large', details: { path: 'guides/manual' } }),
      () => `${t('editor.trash.tooLarge')} (/guides/manual)`,
    ],
    [
      'import:incomplete with its file and path',
      refusal(422, { code: 'import:incomplete', details: { path: 'guides/intro.mdx', sourceFile: 'docs.json' } }),
      () => `${t('settings.import.incomplete')} (docs.json: guides/intro.mdx)`,
    ],
    [
      '.mintignore limit',
      refusal(413, { code: 'import:limit', details: { reason: 'mintignore_limit' } }),
      () => t('settings.import.mintlify.ignoreLimit'),
    ],
    ['import:limit', refusal(413, { code: 'import:limit' }), () => t('settings.import.limit')],
    [
      'import:limit with a node limit',
      refusal(413, { code: 'import:limit', details: { limit: 500 } }),
      () => t('settings.import.nodeLimit', { limit: 500 }),
    ],
    ['import:invalid_document (not called invalid JSON)', refusal(400, { code: 'import:invalid_document' }), () => t('settings.import.error')],
    ['a 409', refusal(409, {}), () => t('settings.import.conflict')],
    ['a 400', refusal(400, {}), () => t('settings.import.error')],
    ['a missing or private repository', refusal(400, { details: { reason: 'repository_not_found' } }), () => 'Repository or branch not found.'],
    [
      'the GitHub rate limit',
      refusal(400, { details: { reason: 'github_rate_limited', retryMinutes: 12 } }),
      () => t('settings.import.reason.rateLimited', { wait: '12 minutes' }),
    ],
    [
      'a file that is not JSON',
      refusal(422, { code: 'import:invalid_document', details: { reason: 'invalid_json', path: 'docs.json' } }),
      () => t('settings.import.reason.invalidJson', { path: 'docs.json' }),
    ],
    [
      'an unsupported $ref, without what it points to',
      refusal(422, {
        code: 'import:unsupported',
        message: 'Unsupported "https://files.example.invalid/nav.json?token=fixture"',
        details: { reason: 'unsupported_reference', reference: 'https://files.example.invalid/nav.json?token=fixture' },
      }),
      () => 'A $ref in this repository cannot be imported.',
    ],
    ['GitHub giving no answer', refusal(400, { details: { reason: 'github_unavailable' } }), () => 'Could not reach GitHub. Try again shortly.'],
    [
      'a repository without a Mintlify configuration',
      refusal(400, { details: { reason: 'mintlify_config_missing' } }),
      () => 'No docs.json or mint.json found in this repository.',
    ],
    [
      'a missing referenced file',
      refusal(404, { code: 'import:not_found', details: { path: 'nav.json' } }),
      () => `${t('settings.import.incomplete')} (nav.json)`,
    ],
    [
      'a server error, without its text',
      refusal(500, { code: 'http:internal', message: 'connect ECONNREFUSED http://db.internal:5432', stack: 'Error: at run' }),
      () => t('settings.import.error'),
    ],
    [
      'a reason this version does not know, without the server text',
      refusal(400, { message: 'token ghp_fixture', details: { reason: 'constructor' } }),
      () => t('settings.import.error'),
    ],
  ])('maps %s to the existing copy', async (_case, answer, message) => {
    await tab('site-a');
    await ready(MINTLIFY());
    mocks.mintlify.mockImplementationOnce(answer);
    await press(importButton());
    expect(errors()).toEqual([message()]);
  });

  it.each([
    ['a gateway timeout', async () => json(504, { error: { message: 'Gateway Timeout' } })],
    ['a request timeout', async () => json(408, { error: { message: 'Request Timeout' } })],
    ['a dropped connection', async () => Promise.reject(new TypeError('fetch failed'))],
  ])('says the import may still be running after %s, for 20 seconds, and does not retry', async (_case, answer) => {
    await tab('site-a');
    await ready(GITBOOK());
    mocks.gitbook.mockImplementationOnce(answer);
    await importGitbook();
    expect(mocks.error.mock.calls).toEqual([[t('settings.import.mayStillRun'), { duration: 20_000 }]]);
    expect(gitbookPosts()).toHaveLength(1);
    expect(isDisabled()).toBe(false);
  });

  it('keeps the existing Arabic copy for busy and an unknown outcome', async () => {
    mocks.locale = 'ar';
    await tab('site-a');
    await ready(MINTLIFY());
    const answer = held();
    mocks.mintlify.mockImplementation(() => answer.promise);
    await press(importButton());
    expect(importButton()?.textContent).toContain('جارٍ الاستيراد…');
    expect(isBusy()).toBe(true);
    await answer.drop(new TypeError('fetch failed'));
    expect(mocks.error.mock.calls).toEqual([[t('settings.import.mayStillRun'), { duration: 20_000 }]]);
  });
});

it.each(['Mintlify', 'GitBook'])('says in the field label that the %s repository must be public', async (label) => {
  await tab('site-a');
  await press(chip(label));
  expect(container.querySelector('label[for="import-repo"]')?.textContent).toBe('Public GitHub repository');
  // Said once on the page.
  expect(container.textContent?.match(/public/gi)).toHaveLength(1);
});

describe('GitBook import preview', () => {
  it('previews without importing or refreshing, and moves to the report', async () => {
    await tab('site-a');
    await ready(GITBOOK());
    const answer = held();
    mocks.rehearsal.mockImplementation(() => answer.promise);
    previewButton()?.focus();
    await act(async () => {
      previewButton()?.click();
      previewButton()?.click();
    });
    await settle();
    expect(previewButton()?.textContent).toContain(t('settings.import.rehearsal.running'));
    expect(isBusy(previewButton())).toBe(true);
    expect(document.activeElement).toBe(previewButton());
    expect(field('#import-repo').disabled).toBe(true);
    await answer.answer(previewed());
    expect(previewPosts()).toEqual([{ param: { projectId: 'site-a' }, json: { repo: 'acme/handbook', replaceExisting: false } }]);
    expect(gitbookPosts()).toEqual([]);
    expect(refreshed()).toEqual([]);
    expect(document.activeElement).toBe(reportSection()?.querySelector('h2'));
    expect(reportSection()?.textContent).toContain('New: 0. Changed: 1. Unchanged: 0. Language: English.');
    expect(reportSection()?.textContent).toContain(t('settings.import.rehearsal.edits'));
    expect(field('#import-repo').disabled).toBe(false);
  });

  it('leaves what an import does to the preview, where the other sources explain it', async () => {
    await tab('site-a');
    await chooseSource(GITBOOK());
    expect(container.textContent).not.toContain(t('settings.import.summaryHint'));
    for (const label of [MINTLIFY(), t('settings.import.ghost.title')]) {
      await chooseSource(label);
      expect(container.textContent).toContain(t('settings.import.summaryHint'));
    }
  });

  it('draws no empty panel when nothing would change', async () => {
    mocks.rehearsal.mockImplementation(async () =>
      previewed({ pages: [{ source: 'intro.md', title: 'Intro', plannedPath: '/intro', path: '/intro', status: 'identical' }] }),
    );
    await tab('site-a');
    await ready(GITBOOK());
    await press(previewButton());
    expect(reportSection()?.textContent).toContain('Unchanged: 1.');
    expect(reportSection()?.querySelector('[data-section]')).toBeNull();
    expect(reportSection()?.querySelector('[data-slot="settings-section-panel"]')?.className).not.toContain('border-border bg-card');
  });

  it('imports exactly what was previewed, once, with the form locked', async () => {
    await tab('site-a');
    await ready(GITBOOK());
    await press(previewButton());
    const answer = held();
    mocks.gitbook.mockImplementation(() => answer.promise);
    await press(importButton());
    expect(isBusy()).toBe(true);
    expect(isDisabled(previewButton())).toBe(true);
    expect(isBusy(previewButton())).toBe(false);
    expect(field('#import-repo').disabled).toBe(true);
    await press(importButton());
    await answer.answer(ok());
    expect(gitbookPosts()).toEqual([{ param: { projectId: 'site-a' }, json: { repo: 'acme/handbook', replaceExisting: false, expected: GUARD } }]);
    expect(showsResult()).toBe(true);
    await press(buttons().find((item) => item.textContent?.trim() === t('settings.import.again')));
    expect(reportSection()).toBeNull();
  });

  it.each([
    ['the repository', () => type('#import-repo', 'acme/other')],
    ['the branch', () => type('#import-branch', 'next')],
    ['the site address', () => type('#import-source-url', 'https://help.example.com')],
    ['the folder', () => type('#import-gitbook-path', 'docs')],
    ['replace', () => press(replaceSwitch())],
    [
      'the source',
      async () => {
        await chooseSource(MINTLIFY());
        await chooseSource(GITBOOK());
      },
    ],
  ])('drops the report when %s changes', async (_case, change) => {
    await tab('site-a');
    await ready(GITBOOK());
    await press(previewButton());
    expect(reportSection()).not.toBeNull();
    await change();
    await settle();
    expect(reportSection()).toBeNull();
    expect(previewButton()?.textContent).toContain(t('settings.import.rehearsal.run'));
  });

  it('shows nothing for a preview whose source was left, and keeps other imports waiting for it', async () => {
    await tab('site-a');
    await ready(GITBOOK());
    const answer = held();
    mocks.rehearsal.mockImplementation(() => answer.promise);
    await press(previewButton());
    await chooseSource(MINTLIFY());
    const waiting = buttons().find((item) => item.textContent?.includes(t('settings.import.rehearsal.running')));
    expect(isBusy(waiting)).toBe(true);
    await press(waiting);
    expect(mintlifyPosts()).toEqual([]);
    await chooseSource(GITBOOK());
    await answer.answer(previewed());
    expect(reportSection()).toBeNull();
    expect(isBusy(previewButton())).toBe(false);
  });

  it('shows nothing for a preview of another site, nor its failure', async () => {
    await tab('site-a', 'import-site-a');
    await ready(GITBOOK());
    const answer = held();
    mocks.rehearsal.mockImplementation(() => answer.promise);
    await press(previewButton());
    await tab('site-b', 'import-site-b');
    await ready(GITBOOK());
    expect(isBusy(previewButton())).toBe(false);
    await answer.drop(new TypeError('fetch failed'));
    expect(reportSection()).toBeNull();
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it('programmatic: a report does not follow the same instance to another site', async () => {
    await tab('site-a');
    await ready(GITBOOK());
    await press(previewButton());
    await tab('site-b');
    expect(reportSection()).toBeNull();
    await tab('site-a');
    expect(reportSection()).toBeNull();
  });

  it.each([
    ['the draft changed since the preview', { code: 'import:rehearsal_outdated' }, 'settings.import.rehearsal.outdated'],
    [
      'the preview was made with other options',
      { code: 'import:rehearsal_outdated', details: { reason: 'preview_mismatch' } },
      'settings.import.rehearsal.mismatch',
    ],
    ['the draft changed during the import', {}, 'settings.import.conflict'],
  ] as const)('asks for a new preview when %s', async (_case, error, message) => {
    await tab('site-a');
    await ready(GITBOOK());
    mocks.gitbook.mockImplementationOnce(refusal(409, error));
    await importGitbook();
    expect(errors()).toEqual([t(message)]);
    expect(reportSection()).toBeNull();
    expect(document.activeElement).toBe(previewButton());
    expect(field('#import-repo').value).toContain('acme/handbook');
  });

  it('has no Import while there are blockers, and lists them first', async () => {
    mocks.rehearsal.mockImplementation(async () =>
      previewed({ importable: false, blockers: [{ kind: 'page', path: 'gone.md', from: 'SUMMARY.md' }] }),
    );
    await tab('site-a');
    await ready(GITBOOK());
    await press(previewButton());
    expect(reportSection()?.querySelector('[data-section]')?.getAttribute('data-section')).toBe('blockers');
    expect(reportSection()?.textContent).toContain('gone.md');
    expect([...(reportSection()?.querySelectorAll('button') ?? [])].some((item) => item.textContent?.includes(t('settings.import.run')))).toBe(false);
    expect(reportSection()?.textContent).toContain(t('settings.exportsSection.download'));
  });

  it('shows 20 rows, then the rest from the first new one', async () => {
    const pages = Array.from(
      { length: 30 },
      (_, index) => ({ ...REPORT.pages[0], title: `Page ${index}`, path: `/p-${index}` }) as ImportRehearsal['pages'][number],
    );
    mocks.rehearsal.mockImplementation(async () => previewed({ pages }));
    await tab('site-a');
    await ready(GITBOOK());
    await press(previewButton());
    const rows = () => reportSection()?.querySelectorAll('[data-section="edits"] li') ?? [];
    expect(rows()).toHaveLength(20);
    await press(buttons().find((item) => item.textContent === t('settings.import.rehearsal.more')));
    expect(rows()).toHaveLength(30);
    expect(document.activeElement).toBe(rows()[20]);
  });

  it('downloads the report as JSON as it came, and as Markdown', async () => {
    await tab('site-a');
    await ready(GITBOOK());
    await press(previewButton());
    const download = async (format: string) => {
      await press(buttons().find((item) => item.textContent?.trim() === t('settings.exportsSection.download')));
      await press([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === format));
    };
    await download('JSON');
    await download('Markdown');
    const [asJson, asMarkdown] = mocks.download.mock.calls;
    expect(asJson?.[0]).toBe('import-preview-handbook-1a2b3c4.json');
    expect(JSON.parse(asJson?.[1])).toEqual(REPORT);
    expect(asMarkdown?.[0]).toBe('import-preview-handbook-1a2b3c4.md');
    expect(asMarkdown?.[1]).toContain(REVISION);
  });

  it.each([
    ['a gateway timeout', async () => json(504, { error: { message: 'Gateway Timeout' } }), 'settings.import.rehearsal.unfinished'],
    ['a dropped connection', async () => Promise.reject(new TypeError('fetch failed')), 'settings.import.rehearsal.unfinished'],
    ['an unreadable repository', refusal(400, {}), 'settings.import.rehearsal.error'],
    ['a missing or private repository', refusal(400, { details: { reason: 'repository_not_found' } }), 'settings.import.reason.repositoryNotFound'],
    ['a repository without pages', refusal(400, { details: { reason: 'no_pages' } }), 'settings.import.reason.noPages'],
    ['too many imports', refusal(503, { code: 'import:busy' }), 'settings.import.busy'],
    ['a timeout', refusal(503, { code: 'import:timed_out', details: { mayHaveChanged: false } }), 'settings.import.rehearsal.failed'],
    ['a server problem', refusal(500, { code: 'import:failed', details: { mayHaveChanged: false } }), 'settings.import.rehearsal.failed'],
  ] as const)('never says a preview may still be importing: %s', async (_case, answer, message) => {
    await tab('site-a');
    await ready(GITBOOK());
    mocks.rehearsal.mockImplementationOnce(answer);
    await press(previewButton());
    expect(errors()).toEqual([t(message)]);
    expect(reportSection()).toBeNull();
    expect(previewPosts()).toHaveLength(1);
  });

  it('puts a refused repository under its field', async () => {
    await tab('site-a');
    await ready(GITBOOK(), 'acme');
    await press(previewButton());
    expect(fieldError('import-repo')).toBe(t('settings.import.mintlify.invalidRepo'));
    expect(previewPosts()).toEqual([]);
  });

  it('is in Arabic, with addresses left to right', async () => {
    mocks.locale = 'ar';
    await tab('site-a');
    await ready(GITBOOK());
    await press(previewButton());
    expect(reportSection()?.querySelector('h2')?.textContent).toBe('معاينة الاستيراد');
    expect(reportSection()?.textContent).toContain('تعديلات ستُستبدل');
    expect([...(reportSection()?.querySelectorAll('[dir="ltr"]') ?? [])].map((item) => item.textContent)).toContain('/intro');
  });
});
