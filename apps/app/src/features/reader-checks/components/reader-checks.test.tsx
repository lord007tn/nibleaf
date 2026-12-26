// @vitest-environment jsdom
import { Sheet, SheetContent, SheetTitle } from '@nibleaf/design-system/components/ui/sheet';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { computeAccessibleName } from 'dom-accessibility-api';
import { act, type ReactNode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@/hooks/api/types';
import type { ReaderCheck, ReaderCheckResult } from '../model/results';
import { ReaderChecks } from './reader-checks';

type Reply = { status: number; body: unknown };
const server = vi.hoisted(() => ({
  checks: [] as unknown[],
  list: null as null | { status: number; body: unknown },
  results: undefined as undefined | ((input: unknown) => Promise<{ status: number; body: unknown }>),
  write: vi.fn(),
  pages: [] as unknown[],
  pagesFail: false,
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
  pagesQueryOptions: () => ({
    queryKey: ['pages'],
    queryFn: async () => {
      if (server.pagesFail) throw new Error('offline');
      return server.pages;
    },
  }),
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
    results: {
      $get: async (input: unknown) => respond(await (server.results?.(input) ?? Promise.resolve({ status: 200, body: { data: ready([]) } }))),
    },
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
  return { status: 'ready', hasLiveVersion: true, accessMode: 'PUBLIC', results, ...over };
}
const runs = (results: ReaderCheckResult[], over?: object) => {
  server.results = async () => ({ status: 200, body: { data: ready(results, over) } });
};

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
const onNavigate = vi.fn();
const onSheetChange = vi.fn();

const pause = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
/** Wait until nothing is loading or saving. A request a test holds back ends the wait after a while. */
const settle = async () => {
  await pause();
  for (let tries = 0; tries < 20 && client.isFetching() + client.isMutating() > 0; tries += 1) await pause();
  await pause();
};
/** Let React and the queries go on until `check` holds, however slow the machine is. */
const until = async (check: () => void) => {
  for (let tries = 0; tries < 50; tries += 1) {
    try {
      return check();
    } catch {
      await pause();
    }
  }
  check();
};
/** The row starts open here; the sheet's tests cover the closed one. */
const Row = ({ stateHash, ready: settled, startOpen }: { stateHash: string; ready: boolean; startOpen: boolean }) => {
  const [open, setOpen] = useState(startOpen);
  return (
    <ReaderChecks
      onNavigate={onNavigate}
      onOpenChange={setOpen}
      open={open}
      project={project}
      ready={settled}
      site={{ slug: 'docs' }}
      stateHash={stateHash}
    />
  );
};
const render = async (props: { stateHash?: string; ready?: boolean; startOpen?: boolean } = {}) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Sheet onOpenChange={onSheetChange} open>
          <SheetContent>
            <SheetTitle>Publish</SheetTitle>
            <Row ready={props.ready ?? true} startOpen={props.startOpen ?? true} stateHash={props.stateHash ?? 'hash'} />
          </SheetContent>
        </Sheet>
      </QueryClientProvider>,
    ),
  );
  await settle();
};
/** Close the panel and open it again, by default with what the app still holds. */
const reopen = async (next: QueryClient = client) => {
  await act(async () => root.unmount());
  client = next;
  root = createRoot(container);
  await render();
};
const section = () => document.querySelector<HTMLElement>('[data-testid="reader-checks"]');
/** The whole section's row: its name and its result. */
const summary = () => {
  const found = section()?.querySelector<HTMLButtonElement>('h4 button');
  if (!found) throw new Error('No row');
  return found;
};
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
  server.pagesFail = false;
  server.pages = [
    { id: 'p1', kind: 'PAGE', title: 'Install guide', path: 'install', languageId: 'l-en' },
    { id: 'p2', kind: 'PAGE', title: 'Export', path: 'export', languageId: 'l-en' },
    { id: 'g1', kind: 'GROUP', title: 'Guides', path: 'guides', languageId: 'l-en' },
  ];
  server.languages = [{ id: 'l-en', code: 'en', label: 'English', isDefault: true }];
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
    // Nothing to report: the row says only its name.
    expect(summary().textContent).toBe('publish.questions.title');
    expect(server.results).not.toHaveBeenCalled();
  });

  it('is absent on a site without pages and with an API that does not have the feature', async () => {
    server.pages = [{ id: 'g1', kind: 'GROUP', title: 'Guides', path: 'guides' }];
    await render();
    expect(section()).toBeNull();
    server.pages = [{ id: 'p1', kind: 'PAGE', title: 'Page', path: 'page' }];
    server.list = { status: 404, body: { message: 'Not found' } };
    await reopen(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    expect(section()).toBeNull();
  });

  it('puts what needs attention first, says only what slipped, and counts it in the row', async () => {
    server.checks = ['same', 'up', 'none', 'down', 'gone'].map((id) => check(id));
    runs([
      result('same'),
      result('up', { change: 'improved', live: landing(7), draft: landing(2) }),
      result('none', { draft: landing(null), live: landing(null) }),
      result('down', { change: 'slipped', live: landing(4), draft: landing(5) }),
      result('gone', { problem: 'page-missing', change: 'slipped', draft: landing(null) }),
    ]);
    await render({ startOpen: false });
    expect(summary().textContent).toMatch(/^publish\.questions\.titlepublish\.questions\.attentionCount 3 .* 5$/);
    // Results that came before the row was opened decide the order it opens in.
    await click(summary());
    expect(questions()).toEqual(['Question gone', 'Question down', 'Question none', 'Question up', 'Question same']);
    expect(row('gone').textContent).toContain('publish.questions.pageMissing');
    expect(row('gone').textContent).not.toContain('publish.questions.slipped');
    expect(row('down').textContent).toContain('publish.questions.slippedpublish.questions.moved 4 5');
    expect(row('none').textContent).toContain('publish.questions.notFound');
    expect(row('up').textContent).toBe('Question uppublish.questions.moved 7 2');
    expect(row('same').textContent).toBe('Question samepublish.questions.rank 1 \u2068Install guide\u2069');
  });

  it('names the section a result opens, so a change of section explains itself', async () => {
    runs([result('a', { change: 'slipped', draft: { ...landing(1, { id: 'faq', title: 'FAQ' }), level: 2 } })]);
    await render();
    expect(row('a').textContent).toContain('publish.questions.rank 1 \u2068FAQ\u2069');
  });

  it.each([
    ['slipped to another section while its position rose', 'slipped', landing(2), 1],
    ['improved to the right section while its position fell', 'improved', landing(1), 2],
  ] as const)('explains a result that %s by where it opens, not by its position', async (_name, change, live, rank) => {
    runs([result('a', { change, live, draft: landing(rank, { id: 'faq', title: 'FAQ' }) })]);
    await render();
    expect(row('a').textContent).toBe(
      `Question a${change === 'slipped' ? 'publish.questions.slipped' : ''}publish.questions.rank ${rank} \u2068FAQ\u2069`,
    );
  });

  it('says once that a question is not found, and what search opens instead', async () => {
    server.checks = ['never', 'lost', 'found'].map((id) => check(id));
    runs([
      result('never', { live: { ...landing(null), lands: null }, draft: { ...landing(null), lands: null } }),
      result('lost', { change: 'slipped', live: landing(1), draft: landing(null) }),
      result('found', { change: 'improved', live: landing(null), draft: landing(1) }),
    ]);
    await render();
    for (const id of ['never', 'lost', 'found']) await click(row(id));
    const text = (id: string) => row(id).closest('li')?.textContent ?? '';
    expect(text('never').split('publish.questions.notFound')).toHaveLength(2);
    expect(row('never').closest('li')?.querySelector('dl')).toBeNull();
    expect(text('lost').split('publish.questions.notFound')).toHaveLength(2);
    expect(text('lost')).toContain('publish.questions.draftpublish.questions.rank 1 \u2068Install guide\u2069');
    // Here the row's own line is about the draft: only the details can say it of the live site.
    expect(row('found').textContent).not.toContain('publish.questions.notFound');
    expect(text('found')).toContain('publish.questions.livepublish.questions.notFound');
  });

  it('shows five questions, then the rest on request', async () => {
    server.checks = Array.from({ length: 7 }, (_, index) => check(String(index)));
    await render();
    expect(questions()).toHaveLength(5);
    await click(button('publish.showMore 2 other'));
    expect(questions()).toHaveLength(7);
    expect(document.activeElement).toBe(row('5'));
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
    server.results = async () => ({ status: 500, body: { message: 'No' } });
    await render();
    expect(questions()).toEqual(['Question a']);
    expect(section()?.querySelector('[role="alert"]')?.textContent).toContain('publish.questions.failed');
    expect(summary().textContent).toContain('publish.checks.notChecked');
    server.results = async () => ({ status: 429, body: { message: 'Slow down' } });
    await click(button('error.tryAgain'));
    expect(section()?.querySelector('[role="alert"]')?.textContent).toContain('error.rateLimited');
    runs([result('a')]);
    await click(button('error.tryAgain'));
    expect(row('a').textContent).toContain('publish.questions.rank');
    expect(section()?.querySelector('[role="alert"]')).toBeNull();
  });

  it('offers Try again when the questions cannot be loaded', async () => {
    server.list = { status: 500, body: { message: 'No' } };
    await render();
    expect(section()?.querySelector('[role="alert"]')?.textContent).toContain('publish.questions.loadFailed');
    server.list = null;
    await click(button('error.tryAgain'));
    expect(questions()).toEqual(['Question a']);
  });

  it.each([
    ['WORKSPACE', 'membersOnly'],
    ['READERS', 'readersNote'],
  ])('says who the results are for when they do not hold for every visitor: %s', async (accessMode, note) => {
    runs([result('a')], { accessMode });
    await render();
    expect(section()?.textContent).toContain(`publish.questions.${note}`);
  });

  it('has nothing to explain on a public site, and says when a site is too large', async () => {
    runs([result('a')]);
    await render();
    expect(section()?.textContent).not.toMatch(/membersOnly|readersNote/);
    expect(summary().textContent).toContain('publish.questions.noProblems');
    server.results = async () => ({ status: 200, body: { data: { status: 'too-large' } } });
    await reopen(new QueryClient());
    expect(section()?.textContent).toContain('publish.questions.tooLarge');
    expect(summary().textContent).toContain('publish.checks.notChecked');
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

describe('results that arrive while the row is open', () => {
  /** What decides a closed question's height: a one-line result under the question, whatever it says. */
  const resultLines = () =>
    [...(section()?.querySelectorAll('li > button') ?? [])].map((element) => {
      const lines = [...(element.querySelector(':scope > span')?.children ?? [])];
      expect(lines).toHaveLength(2);
      expect(lines[1]?.className).toContain('min-h-5');
      return lines[1] as HTMLElement;
    });

  it('keep every question in its place and its height', async () => {
    server.checks = ['a', 'b', 'c'].map((id) => check(id));
    let finish: () => void = () => undefined;
    server.results = async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      const renamedSection = { pageId: 'p1', fromId: 'old', id: 'new', title: 'New name' };
      const slipped = { change: 'slipped', live: landing(1), draft: landing(4) } as const;
      return { status: 200, body: { data: ready([result('a'), result('b', slipped), result('c', { renamedSection })]) } };
    };
    await render();
    const before = ['Question a', 'Question b', 'Question c'];
    expect(questions()).toEqual(before);
    for (const line of resultLines()) expect(line.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    finish();
    await until(() => expect(row('b').textContent).toContain('publish.questions.moved 1 4'));
    expect(questions()).toEqual(before);
    // A long result is cut to its line until its question is opened, and nothing else joins the row.
    for (const line of resultLines()) expect(line.lastElementChild?.className).toContain('truncate');
    expect([...(section()?.querySelectorAll('li > :not(button)') ?? [])].every((element) => (element as HTMLElement).hidden)).toBe(true);
    // Opened again, what needs attention leads.
    await click(summary());
    await click(summary());
    expect(questions()).toEqual(['Question c', 'Question b', 'Question a']);
  });

  it('keep the second line when the check fails', async () => {
    server.checks = ['a', 'b'].map((id) => check(id));
    server.results = async () => ({ status: 500, body: { message: 'No' } });
    await render();
    expect(questions()).toEqual(['Question a', 'Question b']);
    expect(resultLines().map((line) => line.textContent)).toEqual(['publish.checks.notChecked', 'publish.checks.notChecked']);
  });
});

describe('results of questions that change', () => {
  /** Answers each run about the questions the server holds at that moment. */
  const runsByWording = () => {
    const run = vi.fn(async (_input: unknown) => ({
      status: 200,
      body: {
        data: ready((server.checks as ReaderCheck[]).map(({ id, question }) => result(id, { change: 'slipped', draft: landing(question.length) }))),
      },
    }));
    server.results = run;
    return run;
  };

  it('names the draft it asks about', async () => {
    const run = runsByWording();
    await render({ stateHash: 'draft-hash' });
    expect(run).toHaveBeenCalledWith({ param: { projectId: 'site' }, query: { draft: 'draft-hash' } });
  });

  it.each([
    ['changes one', () => [check('a', { question: 'Question a, now longer' })], ['a']],
    ['adds one', () => [check('a'), check('b')], ['a', 'b']],
  ])('runs again when a colleague %s, for the same draft', async (_name, change, ids) => {
    const run = runsByWording();
    await render();
    expect(run).toHaveBeenCalledOnce();
    // Nothing changed: what the app holds still answers.
    await reopen();
    expect(run).toHaveBeenCalledOnce();
    server.checks = change();
    await reopen();
    for (const id of ids) {
      const { question } = (server.checks as ReaderCheck[]).find((saved) => saved.id === id) as ReaderCheck;
      await until(() => expect(row(id).textContent).toContain(`publish.questions.moved 1 ${question.length}`));
    }
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('checks an edited question again, keeping the other results meanwhile', async () => {
    server.checks = [check('a'), check('b')];
    runsByWording();
    await render();
    await click(row('a'));
    await click(button('publish.questions.edit'));
    await type(questionField(), 'Question a2');
    server.write.mockImplementation(async () => {
      server.checks = [check('a', { question: 'Question a2' }), check('b')];
      return { status: 200, body: { data: server.checks[0] } };
    });
    let finish: () => void = () => undefined;
    const run = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return {
        status: 200,
        body: { data: ready([result('a', { change: 'slipped', draft: landing(9) }), result('b', { change: 'slipped', draft: landing(8) })]) },
      };
    });
    server.results = run;
    await click(button('publish.questions.save'));
    await until(() => expect(run).toHaveBeenCalledOnce());
    expect(row('a').querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(row('b').textContent).toContain('publish.questions.moved 1 10');
    finish();
    await until(() => expect(row('a').textContent).toContain('publish.questions.moved 1 9'));
    expect(row('b').textContent).toContain('publish.questions.moved 1 8');
    expect(run).toHaveBeenCalledOnce();
  });

  it('keeps the results, without a new run, when a question is deleted', async () => {
    server.checks = [check('a'), check('b')];
    const run = runsByWording();
    await render();
    await click(row('a'));
    await click(button('publish.questions.delete'));
    server.write.mockImplementation(async () => {
      server.checks = [check('b')];
      return { status: 200, body: { data: { id: 'a' } } };
    });
    await click(button('publish.questions.delete'));
    expect(questions()).toEqual(['Question b']);
    expect(row('b').textContent).toContain('publish.questions.moved 1 10');
    expect(run).toHaveBeenCalledOnce();
    // The kept run still holds the deleted question's result: it is no longer counted.
    expect(summary().textContent).toMatch(/publish\.questions\.slippedCount 1 .* 1$/);
  });

  it('shows no endless placeholder for a question the run did not answer', async () => {
    runs([]);
    await render();
    expect(row('a').querySelector('[data-slot="skeleton"]')).toBeNull();
  });
});

describe('an open form', () => {
  it('stays in its place, with what was typed, when a run ends', async () => {
    server.checks = Array.from({ length: 6 }, (_, index) => check(String(index)));
    let finish: () => void = () => undefined;
    server.results = async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      const slipped = { change: 'slipped', live: landing(1), draft: landing(4) } as const;
      return { status: 200, body: { data: ready([0, 1, 2, 3, 4, 5].map((id) => result(String(id), id === 0 ? {} : slipped))) } };
    };
    await render();
    await click(row('0'));
    await click(button('publish.questions.edit'));
    await type(questionField(), 'Half typed');
    const field = questionField();
    finish();
    await until(() => expect(row('1').textContent).toContain('publish.questions.slipped'));
    // The same field in the same place, so typing goes on.
    expect(questionField()).toBe(field);
    expect(field.value).toBe('Half typed');
    expect(section()?.querySelector('li')?.contains(field)).toBe(true);
    await click(button('common.cancel'));
    expect(questions()[0]).toBe('Question 0');
  });

  it.each(['list', 'pages'])('stays when reading the %s again fails', async (read) => {
    await render();
    await click(button('publish.questions.add'));
    await type(questionField(), 'Half typed');
    if (read === 'list') server.list = { status: 404, body: { message: 'No' } };
    else server.pagesFail = true;
    await act(async () => void (await client.refetchQueries()));
    await settle();
    expect(questionField().value).toBe('Half typed');
    expect(questions()).toEqual(['Question a']);
    expect(section()?.textContent).not.toContain('publish.questions.loadFailed');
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
      { id: 'l-en', code: 'en', label: 'English', isDefault: false },
      { id: 'l-ar', code: 'ar', label: 'العربية', isDefault: true },
    ];
    await render();
    await click(button('publish.questions.add'));
    const label = [...document.querySelectorAll('label')].find((element) => element.textContent === 'publish.questions.language');
    expect(document.getElementById(label?.htmlFor ?? '')?.textContent).toContain('العربية');
  });

  it('tells translations of a page apart, with the reader’s language first', async () => {
    server.languages = [
      { id: 'l-en', code: 'en', label: 'English', isDefault: false },
      { id: 'l-ar', code: 'ar', label: 'العربية', isDefault: true },
    ];
    server.pages = [
      { id: 'api-en', kind: 'PAGE', title: 'API', path: 'api', languageId: 'l-en' },
      { id: 'api-ar', kind: 'PAGE', title: 'API', path: 'api', languageId: 'l-ar' },
    ];
    server.write.mockResolvedValue({ status: 201, body: { data: check('new') } });
    await render();
    await click(button('publish.questions.add'));
    await click(button('publish.questions.page: publish.questions.choosePage'));
    const options = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')];
    expect(options.map((option) => option.textContent)).toEqual(['API/apiالعربية', 'API/apiEnglish']);
    await click(options[1] as HTMLElement);
    // The chosen page still says which one it is.
    expect(button('publish.questions.page: API (English)').textContent).toBe('APIEnglish');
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
    expect(row('a').textContent).toContain('publish.questions.renamed \u2068New name\u2069');
    await click(row('a'));
    await click(button('publish.questions.useHeading'));
    expect(server.write).toHaveBeenCalledWith('PATCH', {
      param: { projectId: 'site', id: 'a' },
      json: { targets: [{ pageId: 'p1', sectionId: 'new', sectionTitle: 'New name' }, { pageId: 'p2' }] },
    });
    expect(document.activeElement).toBe(row('a'));
  });
});
