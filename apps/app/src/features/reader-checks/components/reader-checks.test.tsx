// @vitest-environment jsdom
import { Sheet, SheetContent, SheetTitle } from '@nibleaf/design-system/components/ui/sheet';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { computeAccessibleName } from 'dom-accessibility-api';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@/hooks/api/types';
import type { ReaderCheck, ReaderCheckResult } from '../model/results';
import { ReaderChecks } from './reader-checks';

type Reply = { status: number; body: unknown };
const server = vi.hoisted(() => ({
  checks: [] as unknown[],
  list: null as null | { status: number; body: unknown },
  results: undefined as undefined | (() => Promise<{ status: number; body: unknown }>),
  write: vi.fn(),
  pages: [] as unknown[],
  languages: [] as unknown[],
  toast: { error: vi.fn() },
}));
const respond = ({ status, body }: Reply) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

vi.mock('@nibleaf/i18n/react', () => {
  const t = (key: string, variables?: Record<string, unknown>) => (variables ? `${key} ${Object.values(variables).join(' ')}` : key);
  return { useT: () => t, useLocale: () => ({ locale: 'en', t }) };
});
vi.mock('sonner', () => ({ toast: server.toast }));
vi.mock('@/hooks/api', () => ({ friendlyErrorMessage: (_t: unknown, _error: unknown, key: string) => key }));
vi.mock('@/components/project/deploy-pipeline', () => ({
  publishedPageUrl: (_id: string, page: { path: string }) => `https://docs.test/${page.path}`,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, params, search, ...props }: { to: string; params: { projectId: string }; search: Record<string, string>; children: ReactNode }) => (
    <a {...props} href={`${to.replace('$projectId', params.projectId)}?${new URLSearchParams(search)}`} />
  ),
}));
vi.mock('@/hooks/api/query-options', () => ({
  pagesQueryOptions: () => ({ queryKey: ['pages'], queryFn: async () => server.pages }),
  languagesQueryOptions: () => ({ queryKey: ['languages'], queryFn: async () => server.languages }),
  pageQueryOptions: (_projectId: string, id?: string) => ({
    queryKey: ['page', id],
    queryFn: async () => ({ content: '# Page\n\n## Install {{product}}\n\n## Update\n' }),
    enabled: Boolean(id),
  }),
}));
vi.mock('@/services/api', () => {
  const checks = {
    $get: async () => respond(server.list ?? { status: 200, body: { data: server.checks } }),
    results: { $get: async () => respond(await (server.results?.() ?? Promise.resolve({ status: 200, body: { data: ready([]) } }))) },
    $post: async (input: unknown) => respond(await server.write('POST', input)),
    ':id': {
      $patch: async (input: unknown) => respond(await server.write('PATCH', input)),
      $delete: async (input: unknown) => respond(await server.write('DELETE', input)),
    },
  };
  return { api: { app: { projects: { ':projectId': { 'reader-checks': checks } } } } };
});
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const project = { id: 'site', config: { variables: { product: 'Acme' } } } as unknown as Project;
const check = (id: string, over: Partial<ReaderCheck> = {}): ReaderCheck => ({
  id,
  question: `Question ${id}`,
  languageCode: 'en',
  targets: [{ pageId: 'p1' }],
  ...over,
});
const landing = (rank: number | null, section: { id: string; title: string } | null = null): ReaderCheckResult['draft'] => ({
  level: rank === null ? 0 : 3,
  rank,
  lands: { pageId: 'p1', title: 'Install guide', path: 'install', languageCode: 'en', section },
});
const result = (id: string, over: Partial<ReaderCheckResult> = {}): ReaderCheckResult => ({
  id,
  change: 'same',
  problem: null,
  renamedSection: null,
  live: landing(1),
  draft: landing(1),
  ...over,
});
function ready(results: ReaderCheckResult[], over: object = {}) {
  return { status: 'ready', hasLiveVersion: true, accessMode: 'PUBLIC', keywordOnly: false, results, ...over };
}
const runs = (results: ReaderCheckResult[], over?: object) => {
  server.results = async () => ({ status: 200, body: { data: ready(results, over) } });
};

let root: Root;
let container: HTMLDivElement;
const onNavigate = vi.fn();
const onSheetChange = vi.fn();

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
const render = async (props: { stateHash?: string; ready?: boolean } = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Sheet onOpenChange={onSheetChange} open>
          <SheetContent>
            <SheetTitle>Publish</SheetTitle>
            <ReaderChecks
              onNavigate={onNavigate}
              project={project}
              ready={props.ready ?? true}
              site={{ slug: 'docs' }}
              stateHash={props.stateHash ?? 'hash'}
            />
          </SheetContent>
        </Sheet>
      </QueryClientProvider>,
    ),
  );
  await settle();
};
const section = () => document.querySelector<HTMLElement>('[data-testid="reader-checks"]');
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find((element) => computeAccessibleName(element) === name);
  if (!found)
    throw new Error(
      `No button "${name}" in: ${[...document.querySelectorAll('button')].map((element) => computeAccessibleName(element)).join(' | ')}`,
    );
  return found;
};
const click = async (element: HTMLElement) => {
  await act(async () => element.click());
  await settle();
};
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const press = async (key: string) => {
  await act(async () => void document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  await settle();
};
const questions = () => [...(section()?.querySelectorAll('li > button[aria-expanded] [dir="auto"]') ?? [])].map((element) => element.textContent);
const row = (id: string) => {
  const found = [...(section()?.querySelectorAll<HTMLButtonElement>('li > button[aria-expanded]') ?? [])].find((element) =>
    element.textContent?.includes(`Question ${id}`),
  );
  if (!found) throw new Error(`No row for ${id}`);
  return found;
};
const questionField = () => {
  const input = document.querySelector<HTMLInputElement>('form input');
  if (!input) throw new Error('No question field');
  return input;
};

beforeEach(() => {
  vi.clearAllMocks();
  server.checks = [check('a')];
  server.list = null;
  server.results = undefined;
  server.pages = [
    { id: 'p1', kind: 'PAGE', title: 'Install guide', path: 'install', languageCode: 'en' },
    { id: 'p2', kind: 'PAGE', title: 'Export', path: 'export', languageCode: 'en' },
    { id: 'g1', kind: 'GROUP', title: 'Guides', path: 'guides', languageCode: 'en' },
  ];
  server.languages = [{ code: 'en', label: 'English', isDefault: true }];
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.replaceChildren();
});

describe('what the panel shows', () => {
  it('shows only the heading and Add question, and runs nothing, before the first question', async () => {
    server.checks = [];
    server.results = vi.fn();
    await render();
    expect(section()?.textContent).toBe('publish.questions.title publish.questions.add');
    expect(server.results).not.toHaveBeenCalled();
  });

  it('is absent on a site without pages and with an API that does not have the feature', async () => {
    server.pages = [{ id: 'g1', kind: 'GROUP', title: 'Guides', path: 'guides' }];
    await render();
    expect(section()).toBeNull();
    server.pages = [{ id: 'p1', kind: 'PAGE', title: 'Page', path: 'page' }];
    server.list = { status: 404, body: { message: 'Not found' } };
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(section()).toBeNull();
  });

  it('puts what needs attention first and badges only a change', async () => {
    server.checks = ['same', 'up', 'none', 'down', 'gone'].map((id) => check(id));
    runs([
      result('same'),
      result('up', { change: 'improved', live: landing(7), draft: landing(2) }),
      result('none', { draft: landing(null), live: landing(null) }),
      result('down', { change: 'slipped', live: landing(4), draft: landing(5) }),
      result('gone', { problem: 'page-missing', change: 'slipped', draft: landing(null) }),
    ]);
    await render();
    expect(questions()).toEqual(['Question gone', 'Question down', 'Question none', 'Question up', 'Question same']);
    expect(row('gone').textContent).toContain('publish.questions.pageMissing');
    expect(row('gone').textContent).not.toContain('publish.questions.slipped');
    expect(row('down').textContent).toContain('publish.questions.slippedpublish.questions.moved 4 5');
    expect(row('none').textContent).toContain('publish.questions.notFound');
    expect(row('up').textContent).toContain('publish.questions.improvedpublish.questions.moved 7 2');
    expect(row('same').textContent).toBe('Question samepublish.questions.rank 1 \u2068Install guide\u2069');
  });

  it('names the section a result opens, so a change of section explains itself', async () => {
    runs([result('a', { change: 'slipped', draft: { ...landing(1, { id: 'faq', title: 'FAQ' }), level: 2 } })]);
    await render();
    expect(row('a').textContent).toContain('publish.questions.rank 1 \u2068FAQ\u2069');
  });

  it('shows five questions, then the rest on request', async () => {
    server.checks = Array.from({ length: 7 }, (_, index) => check(String(index)));
    await render();
    expect(questions()).toHaveLength(5);
    await click(button('publish.questions.showMore'));
    expect(questions()).toHaveLength(7);
  });

  it('opens a row to the live page in a new tab and the draft page in the editor', async () => {
    runs([result('a', { live: landing(1, { id: 'set up', title: 'Set up' }) })]);
    await render();
    expect(row('a').getAttribute('aria-expanded')).toBe('false');
    await click(row('a'));
    const [live, draft] = [...(section()?.querySelectorAll('dl a') ?? [])];
    expect(live?.getAttribute('href')).toBe('https://docs.test/install#set%20up');
    expect(live?.getAttribute('target')).toBe('_blank');
    expect(draft?.getAttribute('href')).toBe('/app/projects/site/editor?page=p1');
    await click(draft as HTMLElement);
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  it('shows the questions at once and says that they are being checked', async () => {
    server.results = () => new Promise(() => undefined);
    await render();
    expect(questions()).toEqual(['Question a']);
    expect(section()?.querySelector('[role="status"]')?.textContent).toBe('publish.questions.running');
    expect(row('a').querySelector('[data-slot="skeleton"]')).not.toBeNull();
  });

  it('waits for the panel’s own checks before it runs', async () => {
    server.results = vi.fn(async () => ({ status: 200, body: { data: ready([]) } }));
    await render({ ready: false });
    expect(server.results).not.toHaveBeenCalled();
  });

  it('keeps the questions when a run fails, and tries again on request', async () => {
    server.results = async () => ({ status: 429, body: { message: 'Slow down' } });
    await render();
    expect(questions()).toEqual(['Question a']);
    expect(section()?.querySelector('[role="alert"]')?.textContent).toContain('publish.questions.failed');
    runs([result('a')]);
    await click(button('error.tryAgain'));
    expect(row('a').textContent).toContain('publish.questions.rank');
    expect(section()?.querySelector('[role="alert"]')).toBeNull();
  });

  it('offers Try again when the questions cannot be loaded', async () => {
    server.list = { status: 500, body: { message: 'No' } };
    await render();
    expect(section()?.textContent).toContain('publish.questions.failed');
    server.list = null;
    await click(button('error.tryAgain'));
    expect(questions()).toEqual(['Question a']);
  });

  it.each([
    [{ status: 'too-large' }, ['tooLarge']],
    [ready([], { accessMode: 'WORKSPACE' }), ['membersOnly']],
    [ready([], { accessMode: 'READERS', keywordOnly: true }), ['readersNote', 'keywordNote']],
    [ready([]), []],
  ])('says when results do not hold for every reader: %#', async (data, notes) => {
    server.results = async () => ({ status: 200, body: { data } });
    await render();
    const shown = [...(section()?.querySelectorAll(':scope > p') ?? [])].map((note) => note.textContent);
    expect(shown).toEqual(notes.map((note) => `publish.questions.${note}`));
  });

  it('says why no more questions can be added at 50', async () => {
    server.checks = Array.from({ length: 50 }, (_, index) => check(String(index)));
    await render();
    const add = button('publish.questions.add');
    expect(add.getAttribute('aria-disabled') ?? String(add.disabled)).toBe('true');
    await click(add);
    expect(document.querySelector('form')).toBeNull();
  });
});

describe('adding and changing questions', () => {
  const choosePage = async (name: string, title: string) => {
    await click(button(name));
    const option = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find((item) => item.textContent?.includes(title));
    if (!option) throw new Error(`No page ${title}`);
    await click(option);
  };

  it('saves a new question and returns focus to Add question', async () => {
    server.checks = [];
    server.write.mockImplementation(async (_method: string, { json }: { json: object }) => {
      server.checks = [{ id: 'new', ...json }];
      return { status: 201, body: { data: server.checks[0] } };
    });
    await render();
    await click(button('publish.questions.add'));
    expect(document.activeElement).toBe(questionField());
    expect(questionField().dir).toBe('auto');
    // One language: no choice to make.
    expect(section()?.textContent).not.toContain('publish.questions.language');
    expect(button('publish.questions.save').disabled).toBe(true);
    await type(questionField(), 'How do I export?');
    await choosePage('publish.questions.page: publish.questions.choosePage', 'Export');
    expect([...document.querySelectorAll('[cmdk-item]')].map((item) => item.textContent)).not.toContain('Guides/guides');
    await click(button('publish.questions.save'));
    expect(server.write).toHaveBeenCalledWith('POST', {
      param: { projectId: 'site' },
      json: { question: 'How do I export?', languageCode: 'en', targets: [{ pageId: 'p2' }] },
    });
    expect(document.querySelector('form')).toBeNull();
    expect(questions()).toEqual(['How do I export?']);
    expect(document.activeElement).toBe(button('publish.questions.add'));
  });

  it('asks for the reader’s language only when the site has several', async () => {
    server.languages = [
      { code: 'en', label: 'English', isDefault: false },
      { code: 'ar', label: 'العربية', isDefault: true },
    ];
    await render();
    await click(button('publish.questions.add'));
    const label = [...document.querySelectorAll('label')].find((element) => element.textContent === 'publish.questions.language');
    expect(document.getElementById(label?.htmlFor ?? '')?.textContent).toContain('العربية');
  });

  it('keeps what was typed and marks the question when it is already saved', async () => {
    server.write.mockResolvedValue({
      status: 409,
      body: { error: { code: 'database:conflict', message: 'No', details: { reason: 'reader_check_duplicate' } } },
    });
    await render();
    await click(row('a'));
    await click(button('publish.questions.edit'));
    await type(questionField(), 'Taken');
    await click(button('publish.questions.save'));
    expect(questionField().value).toBe('Taken');
    expect(questionField().getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('form [role="alert"]')?.textContent).toBe('publish.questions.duplicate');
    expect(server.toast.error).not.toHaveBeenCalled();
  });

  it('closes the form, not the Publish panel, on Escape', async () => {
    await render();
    await click(row('a'));
    await click(button('publish.questions.edit'));
    await act(async () => questionField().focus());
    await press('Escape');
    expect(document.querySelector('form')).toBeNull();
    expect(onSheetChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(row('a'));
    // Outside the form, Escape still belongs to the panel.
    await press('Escape');
    expect(onSheetChange).toHaveBeenCalled();
  });

  it('asks before deleting, in place, starting on Keep question', async () => {
    server.write.mockImplementation(async () => {
      server.checks = [];
      return { status: 200, body: { data: { id: 'a' } } };
    });
    await render();
    await click(row('a'));
    await click(button('publish.questions.delete'));
    expect(document.activeElement).toBe(button('publish.questions.keep'));
    await click(button('publish.questions.keep'));
    expect(server.write).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button('publish.questions.delete'));
    await click(button('publish.questions.delete'));
    await click(button('publish.questions.delete'));
    expect(server.write).toHaveBeenCalledWith('DELETE', { param: { projectId: 'site', id: 'a' } });
    expect(questions()).toEqual([]);
    expect(document.activeElement).toBe(button('publish.questions.add'));
  });

  it('saves a renamed section under its new heading', async () => {
    const targets = [{ pageId: 'p1', sectionId: 'old', sectionTitle: 'Old' }, { pageId: 'p2' }];
    server.checks = [check('a', { targets })];
    runs([result('a', { renamedSection: { pageId: 'p1', fromId: 'old', id: 'new', title: 'New name' } })]);
    server.write.mockResolvedValue({ status: 200, body: { data: check('a') } });
    await render();
    expect(section()?.textContent).toContain('publish.questions.renamed \u2068New name\u2069');
    await click(button('publish.questions.useHeading'));
    expect(server.write).toHaveBeenCalledWith('PATCH', {
      param: { projectId: 'site', id: 'a' },
      json: { targets: [{ pageId: 'p1', sectionId: 'new', sectionTitle: 'New name' }, { pageId: 'p2' }] },
    });
    expect(document.activeElement).toBe(row('a'));
  });
});
