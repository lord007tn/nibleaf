// @vitest-environment jsdom
import { Activity, type AnchorHTMLAttributes, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigDirtyProvider } from '@/components/project-settings/shared';
import type { Project, ReaderAccessData } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { ReaderAccessSettings } from './reader-access-settings';

const MUTATIONS = [
  'setMode',
  'inviteOne',
  'inviteMany',
  'resend',
  'revoke',
  'saveDomains',
  'requests',
  'approve',
  'decline',
  'createAudience',
  'deleteAudience',
  'saveJwt',
  'testJwt',
  'unlink',
  'emergency',
  'emergencyRestore',
  'restore',
] as const;
type MutationMock = { mutateAsync: ReturnType<typeof vi.fn>; isPending: boolean; variables: string | undefined };
const mutation = (): MutationMock => ({ mutateAsync: vi.fn(), isPending: false, variables: undefined });
const mocks = vi.hoisted(() => ({
  data: undefined as unknown,
  pages: { data: [] as unknown, isPending: false, isError: false, isFetching: false, refetch: vi.fn() },
  status: 'admin' as 'admin' | 'notAdmin' | 'pending',
  edit: 'edit',
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
  m: {} as Record<(typeof MUTATIONS)[number], MutationMock>,
}));
vi.mock('@nibleaf/i18n/react', () => ({
  useT: () => (key: string, variables?: Record<string, unknown>) => (variables ? `${key} ${JSON.stringify(variables)}` : key),
  translateFn: (key: string) => key,
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/hooks/api/errors', () => ({ friendlyErrorMessage: (_t: unknown, _error: unknown, key: string) => key }));
vi.mock('@/lib/bidi', () => ({ isolate: (value: string) => value }));
vi.mock('@/lib/format', () => ({
  useFormatters: () => ({
    date: () => 'Nov 9',
    dateTime: () => 'Nov 9, 10:00',
    relativeTime: () => '3h ago',
    count: (n: number) => ({ count: String(n) }),
  }),
}));
vi.mock('@/hooks/use-project-admin-status', () => ({ useProjectAdminStatus: () => ({ status: mocks.status, edit: mocks.edit }) }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: AnchorHTMLAttributes<HTMLAnchorElement> & { children: ReactNode }) => (
    <a className={className} href="/settings?section=members">
      {children}
    </a>
  ),
  useBlocker: () => undefined,
}));
// Class per mutation (api/hooks.ts): every write is server-confirmed; none is optimistic.
vi.mock('../api/hooks', () => ({
  useReaderAccessSettings: () => ({ data: mocks.data, isPending: false, isError: false, isFetching: false, refetch: vi.fn() }),
  useAudiencePages: () => mocks.pages,
  useSetAccessMode: () => mocks.m.setMode,
  useInviteOneReader: () => mocks.m.inviteOne,
  useInviteManyReaders: () => mocks.m.inviteMany,
  useResendInvitation: () => mocks.m.resend,
  useRevokeReaderAccess: () => mocks.m.revoke,
  useSaveEmailDomains: () => mocks.m.saveDomains,
  useSetAccessRequests: () => mocks.m.requests,
  useApproveRequest: () => mocks.m.approve,
  useDeclineRequest: () => mocks.m.decline,
  useCreateAudience: () => mocks.m.createAudience,
  useDeleteAudience: () => mocks.m.deleteAudience,
  useSaveJwtConfig: () => mocks.m.saveJwt,
  useUnlinkPortalSubject: () => mocks.m.unlink,
  useTestJwt: () => mocks.m.testJwt,
  useEmergencyRevoke: () => mocks.m.emergency,
  useEmergencyRestore: () => mocks.m.emergencyRestore,
  useRestoreReaderAccess: () => mocks.m.restore,
}));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const JWT = {
  enabled: true,
  issuer: 'https://portal.example.com',
  audience: 'nibleaf-docs',
  jwksUrl: 'https://portal.example.com/.well-known/jwks.json',
  publicJwks: null,
  groupsClaim: 'groups',
  claimMapping: {},
  sessionTtlMinutes: 480,
  maxTokenAgeSeconds: 300,
  clockToleranceSecs: 30,
};

const readerData = (overrides: Partial<ReaderAccessData> = {}): ReaderAccessData => ({
  accessMode: 'READERS',
  readerEmailDomains: [],
  readerAccessRequests: false,
  accessRequests: [],
  readers: [
    {
      id: 'r-invited',
      email: 'ana@example.com',
      name: null,
      status: 'INVITED',
      createdAt: '2026-11-09T00:00:00.000Z',
      activatedAt: null,
      revokedAt: null,
      lastSeenAt: null,
      audiences: [],
      _count: { sessions: 0 },
    },
    {
      id: 'r-revoked',
      email: 'sam@example.com',
      name: 'Sam',
      status: 'REVOKED',
      createdAt: '2026-11-01T00:00:00.000Z',
      activatedAt: '2026-11-02T00:00:00.000Z',
      revokedAt: '2026-11-05T00:00:00.000Z',
      lastSeenAt: null,
      audiences: [],
      _count: { sessions: 0 },
    },
  ],
  audiences: [],
  jwt: { ...JWT },
  audit: [],
  restorableEmergency: null,
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;
let dirty: Set<string>;
/** Keeps the screen in a hidden <Activity> while true: React keeps it, off screen. */
let hidden = false;
/** The site the screen shows; the same screen can move to another. */
let site = 'site-1';
const render = () =>
  act(async () =>
    root.render(
      <ConfigDirtyProvider report={(id, changed) => (changed ? dirty.add(id) : dirty.delete(id))}>
        <Activity mode={hidden ? 'hidden' : 'visible'}>
          <ReaderAccessSettings project={{ id: site } as Project} />
        </Activity>
      </ConfigDirtyProvider>,
    ),
  );
const hide = (next: boolean) => {
  hidden = next;
  return render();
};
/** A refetch: the query hands back a new object (here with whatever changed on the server). */
const refetch = (data: ReaderAccessData) => {
  mocks.data = data;
  return render();
};

beforeEach(() => {
  hidden = false;
  site = 'site-1';
  mocks.data = readerData();
  mocks.pages = { data: [], isPending: false, isError: false, isFetching: false, refetch: vi.fn() };
  mocks.status = 'admin';
  mocks.edit = 'edit';
  mocks.m = Object.fromEntries(MUTATIONS.map((name) => [name, mutation()])) as typeof mocks.m;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  dirty = new Set();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

const buttons = (scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>('button')];
const button = (scope: ParentNode, text: string) => buttons(scope).find((b) => b.textContent?.trim().startsWith(text));
const control = (label: string) => {
  const labelEl = [...container.querySelectorAll('label')].find((el) => el.textContent === label);
  const found = labelEl ? document.getElementById(labelEl.htmlFor) : null;
  if (!(found instanceof HTMLInputElement || found instanceof HTMLTextAreaElement || found instanceof HTMLButtonElement)) {
    throw new Error(`No control for ${label}`);
  }
  return found;
};
const field = (label: string) => {
  const found = control(label);
  if (found instanceof HTMLButtonElement) throw new Error(`${label} is not a text field`);
  return found;
};
const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(async () => {
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const blur = (el: HTMLElement) =>
  act(async () => {
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
  });
const submitFormOf = (el: HTMLElement) =>
  act(async () => {
    el.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
/**
 * Enter in a field: the key reaches the field's form, then the browser's
 * implicit submission clicks that form's default button (if it has one).
 */
const pressEnterIn = (el: HTMLElement, init: KeyboardEventInit = {}) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
    el.closest('form')?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** The save bar's polite status; it stays mounted after the bar hides, as the page's last live region. */
const barStatus = () => [...container.querySelectorAll('[role="status"]')].at(-1)?.textContent;
const errorOf = (el: HTMLElement) =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id))
    .find((node) => node?.dataset.slot === 'settings-row-error')?.textContent;
/** The visibility choices: the design-system RadioGroup's radios (base-ui), not native inputs. */
const radios = () => [...container.querySelectorAll<HTMLElement>('[role="radiogroup"] [role="radio"]')];
const isChecked = (radio: HTMLElement | undefined) => radio?.getAttribute('aria-checked') === 'true';
const nameOf = (radio: HTMLElement) => document.getElementById(radio.getAttribute('aria-labelledby') ?? '')?.textContent;
const region = () => container.querySelector('[data-slot="save-region"]');
const saveBar = () => act(async () => button(region() ?? document, 'common.save')?.click());
const dialog = () => document.querySelector<HTMLElement>('[data-slot="action-dialog"]');
const confirmDialog = () =>
  act(async () =>
    buttons(dialog() ?? document)
      .find((b) => b.type === 'submit')
      ?.click(),
  );
const rows = () => [...container.querySelectorAll<HTMLElement>('[data-slot="data-list-item"]')];
const chooseAction = async (scope: ParentNode, text: string) => {
  const trigger = buttons(scope).find((b) => b.getAttribute('aria-label')?.startsWith('settings.visibility.actionsFor'));
  if (!trigger) throw new Error('Expected the row actions');
  await act(async () => trigger.click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.startsWith(text));
  if (!item) throw new Error(`Expected the ${text} action`);
  await act(async () => item.click());
};
const openAdvanced = () => act(async () => button(container, 'settings.visibility.advanced.title')?.click());
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
/** The reader controls (invitations, list, requests, advanced access) are mounted and on screen. */
const readerControlsShown = () => {
  const controls = container.querySelector('[data-reader-controls]');
  return Boolean(controls) && !controls?.classList.contains('hidden');
};
const enabledSwitch = () => {
  const label = [...container.querySelectorAll<HTMLElement>('[id]')].find((el) => el.textContent === 'settings.authentication.reader.jwtEnable');
  const toggle = label ? container.querySelector<HTMLElement>(`[role="switch"][aria-labelledby~="${label.id}"]`) : null;
  if (!toggle) throw new Error('Expected the JWT switch');
  return toggle;
};

describe('who can read the site', () => {
  it('offers three plain choices as radio buttons under one page heading, with nothing to save at first', async () => {
    mocks.data = readerData({ accessMode: 'PUBLIC' });
    await render();
    expect(container.querySelector('h1')?.textContent).toBe('settings.authentication');
    expect(radios().map((radio) => [nameOf(radio), isChecked(radio)])).toEqual([
      ['settings.visibility.public.titlesettings.visibility.current', true],
      ['settings.visibility.team.title', false],
      ['settings.visibility.readers.title', false],
    ]);
    expect(container.querySelector('input[type="radio"]:not([aria-hidden="true"])')).toBeNull();
    expect(container.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('settings.visibility.title');
    expect(container.textContent).toContain('settings.visibility.current');
    expect(button(container, 'settings.visibility.save')).toBeUndefined();
    // Reader controls only show for an Invited readers site.
    expect(container.textContent).not.toContain('settings.visibility.readersHeading');
  });

  it('saves a new choice only after a confirmation that says what changes for readers', async () => {
    mocks.data = readerData({ accessMode: 'PUBLIC' });
    mocks.m.setMode.mutateAsync.mockResolvedValue(undefined);
    await render();
    await act(async () => radios()[2]?.click());
    expect(dirty.size).toBeGreaterThan(0);
    await act(async () => button(container, 'settings.visibility.save')?.click());
    expect(dialog()?.textContent).toContain('settings.visibility.confirmPrivateTitle');
    // Making a site private is not the exposing change, so its confirmation isn't styled as destructive.
    expect(buttons(dialog() ?? document).find((b) => b.type === 'submit')?.className).not.toContain('bg-destructive');
    await act(async () => button(dialog() ?? document, 'common.cancel')?.click());
    expect(mocks.m.setMode.mutateAsync).not.toHaveBeenCalled();

    await act(async () => button(container, 'settings.visibility.save')?.click());
    await confirmDialog();
    expect(mocks.m.setMode.mutateAsync).toHaveBeenCalledWith({ mode: 'READERS' });
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.visibility.saved');
  });

  it('keeps the dialog open with a plain-language error when the change fails', async () => {
    mocks.data = readerData({ accessMode: 'PUBLIC' });
    mocks.m.setMode.mutateAsync.mockRejectedValue(new Error('boom'));
    await render();
    await act(async () => radios()[1]?.click());
    await act(async () => button(container, 'settings.visibility.save')?.click());
    await confirmDialog();
    expect(dialog()?.querySelector('[data-slot="action-dialog-error"]')?.textContent).toBe('settings.saveError');
    expect(isChecked(radios()[1])).toBe(true);
  });

  // Regression (operations/ui-overhaul.md §4.1): a useEffect copied the server's
  // mode into local state on every refetch, so an unsaved choice snapped back.
  it('keeps an unsaved choice when the reader-access data is refetched', async () => {
    mocks.data = readerData({ accessMode: 'PUBLIC' });
    await render();
    await act(async () => radios()[2]?.click());
    await refetch(readerData({ accessMode: 'PUBLIC', readerEmailDomains: ['acme.com'] }));
    expect(isChecked(radios()[2])).toBe(true);
    expect(button(container, 'settings.visibility.save')).toBeDefined();
    expect(dirty.size).toBeGreaterThan(0);
  });

  // The design-system RadioGroup (#483): one tab stop, and arrow keys only preview a choice; nothing is saved without the dialog.
  it('previews a choice with the arrow keys from one tab stop, without saving it', async () => {
    mocks.data = readerData({ accessMode: 'PUBLIC' });
    await render();
    expect(radios().map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);
    const first = radios()[0] as HTMLElement;
    await act(async () => first.focus());
    await act(async () => {
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    expect(isChecked(radios()[1])).toBe(true);
    expect(document.activeElement).toBe(radios()[1]);
    expect(mocks.m.setMode.mutateAsync).not.toHaveBeenCalled();
    expect(button(container, 'settings.visibility.save')).toBeDefined();
    // Cancel goes back to the saved choice.
    await act(async () => button(container, 'common.cancel')?.click());
    expect(isChecked(radios()[0])).toBe(true);
    expect(button(container, 'settings.visibility.save')).toBeUndefined();
  });

  it('points a Team only site at Members', async () => {
    mocks.data = readerData({ accessMode: 'WORKSPACE' });
    await render();
    expect(container.textContent).toContain('settings.visibility.teamNote');
    expect(container.querySelector('a')?.textContent).toBe('settings.visibility.openMembers');
  });
});

describe('inviting readers', () => {
  it('invites one reader to the whole site and offers the link to share', async () => {
    mocks.m.inviteOne.mutateAsync.mockResolvedValue({ activationUrl: 'https://docs.example.com/api/public/reader-access/activate?token=t' });
    await render();
    const emails = field('settings.visibility.invite.label');
    await type(emails, ' Lee@Example.com ');
    await submitFormOf(emails);
    expect(mocks.m.inviteOne.mutateAsync).toHaveBeenCalledWith({ email: 'lee@example.com', audienceIds: [] });
    expect(container.querySelector<HTMLInputElement>('input[readonly]')?.value).toContain('activate?token=t');
    expect(emails.value).toBe('');
  });

  // Council #445: the add form reset itself after every send, wiping what was typed meanwhile.
  it('keeps addresses typed while an invitation is sent, and sends one at a time', async () => {
    const pending = deferred<{ activationUrl: string }>();
    mocks.m.inviteOne.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    const emails = field('settings.visibility.invite.label');
    await type(emails, 'lee@example.com');
    await submitFormOf(emails);
    await type(emails, 'kim@example.com');
    // Enter again while the first is in flight sends nothing more.
    await submitFormOf(emails);
    expect(mocks.m.inviteOne.mutateAsync).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ activationUrl: 'https://docs.example.com/activate?token=t' }));
    expect(emails.value).toBe('kim@example.com');
    expect(dirty.size).toBeGreaterThan(0);
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.visibility.invite.sentOne {"email":"lee@example.com"}');
  });

  it('invites several readers at once and refuses a list with a typo, under the field', async () => {
    mocks.m.inviteMany.mutateAsync.mockResolvedValue({ invited: 2, readers: [], notQueued: [], notInvited: [] });
    await render();
    const emails = field('settings.visibility.invite.label');
    await type(emails, 'a@example.com, b@example');
    await submitFormOf(emails);
    expect(mocks.m.inviteMany.mutateAsync).not.toHaveBeenCalled();
    expect(errorOf(emails)).toContain('b@example');
    expect(emails.getAttribute('aria-invalid')).toBe('true');
    await type(emails, 'a@example.com\nb@example.com');
    await submitFormOf(emails);
    expect(mocks.m.inviteMany.mutateAsync).toHaveBeenCalledWith({ emails: ['a@example.com', 'b@example.com'], audienceIds: [] });
  });

  it('saves allowed domains from the save bar and rejects ones that are not domains', async () => {
    mocks.m.saveDomains.mutateAsync.mockResolvedValue({ domains: ['partner.example'] });
    await render();
    const domains = field('settings.visibility.domains.label');
    await type(domains, 'not a domain');
    await saveBar();
    expect(mocks.m.saveDomains.mutateAsync).not.toHaveBeenCalled();
    expect(errorOf(domains)).toContain('settings.visibility.domains.invalid');
    await type(domains, '@Partner.Example');
    await saveBar();
    expect(mocks.m.saveDomains.mutateAsync).toHaveBeenCalledWith({ domains: ['partner.example'] });
    expect(domains.value).toBe('partner.example');
    expect(region()).toBeNull();
  });

  it('refuses a public email provider as an allowed domain, inline, without saving', async () => {
    await render();
    const domains = field('settings.visibility.domains.label');
    await type(domains, 'acme.com, Gmail.com');
    await saveBar();
    expect(mocks.m.saveDomains.mutateAsync).not.toHaveBeenCalled();
    expect(errorOf(domains)).toBe('settings.visibility.domains.publicProvider {"domain":"gmail.com"}');
    expect(domains.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('an invitation email that could not be sent', () => {
  const notSent = (emails: string) => `settings.visibility.invite.notSent {"emails":"${emails}"}`;

  it('is said next to the form, for one address or several, and only the sent ones count as sent', async () => {
    mocks.m.inviteOne.mutateAsync.mockResolvedValue({ activationUrl: 'https://docs.example.com/activate?token=t', delivery: 'failed' });
    await render();
    const emails = field('settings.visibility.invite.label');
    await type(emails, 'lee@example.com');
    await submitFormOf(emails);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(notSent('lee@example.com'));
    expect(container.querySelector<HTMLInputElement>('input[readonly]')?.value).toContain('activate?token=t');
    expect(mocks.toast.success).not.toHaveBeenCalled();

    mocks.m.inviteMany.mutateAsync.mockResolvedValue({
      invited: 3,
      readers: [],
      notQueued: ['a@example.com', 'b@example.com'],
      notInvited: ['d@example.com'],
    });
    await type(emails, 'a@example.com, b@example.com, c@example.com, d@example.com');
    await submitFormOf(emails);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(notSent('a@example.com, b@example.com'));
    expect(container.querySelectorAll('[role="alert"]')[1]?.textContent).toBe('settings.visibility.invite.notInvited {"emails":"d@example.com"}');
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.visibility.invite.sentMany {"count":1}');
  });

  it('keeps the active status beside a failed delivery', async () => {
    const data = readerData();
    mocks.data = { ...data, readers: data.readers.map((reader) => ({ ...reader, status: 'ACTIVE', invitationDeliveryFailed: true })) };
    await render();
    expect(rows()[0]?.textContent).toContain('settings.authentication.reader.status.active');
    expect(rows()[0]?.textContent).toContain('settings.visibility.list.notDelivered');
  });

  it('shows a failed invitation beside its resend action until the list refreshes', async () => {
    const data = readerData();
    mocks.data = { ...data, readers: data.readers.map((r) => ({ ...r, invitationDeliveryFailed: r.status === 'INVITED' })) };
    mocks.m.resend.mutateAsync.mockResolvedValue({ delivery: 'queued' });
    await render();
    expect(container.textContent).toContain('settings.visibility.list.notDelivered');
    await act(async () => button(container, 'settings.visibility.list.resend')?.click());
    expect(mocks.m.resend.mutateAsync).toHaveBeenCalledWith('r-invited');
    await refetch(readerData());
    expect(container.textContent).not.toContain('settings.visibility.list.notDelivered');
  });

  it('is said when it is sent again and when a request is approved', async () => {
    mocks.m.resend.mutateAsync.mockResolvedValue({ delivery: 'failed' });
    mocks.m.approve.mutateAsync.mockResolvedValue({ delivery: 'failed' });
    mocks.data = readerData({
      readerAccessRequests: true,
      accessRequests: [{ id: 'q1', email: 'kim@example.com', name: 'Kim', note: null, createdAt: '2026-11-09T00:00:00.000Z' }],
    });
    await render();
    const invited = rows().find((row) => row.textContent?.includes('settings.visibility.status.invited'));
    if (!invited) throw new Error('Expected the invited reader');
    await chooseAction(invited, 'settings.visibility.list.resend');
    expect(mocks.toast.error).toHaveBeenLastCalledWith(notSent('ana@example.com'));
    await act(async () => button(container, 'settings.visibility.requests.approve')?.click());
    expect(mocks.toast.error).toHaveBeenLastCalledWith(notSent('kim@example.com'));
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
});

describe('access requests', () => {
  it('turns access requests on, and approves or declines a request in one click', async () => {
    mocks.m.approve.mutateAsync.mockResolvedValue({ delivery: 'queued' });
    mocks.m.requests.mutateAsync.mockResolvedValue(undefined);
    await render();
    expect(container.textContent).not.toContain('settings.visibility.requests.empty');
    await act(async () => (control('settings.visibility.requests.toggle') as HTMLButtonElement).click());
    expect(mocks.m.requests.mutateAsync).toHaveBeenCalledWith({ enabled: true });
    expect(container.textContent).toContain('common.saved');

    await refetch(
      readerData({
        readerAccessRequests: true,
        accessRequests: [{ id: 'q1', email: 'kim@example.com', name: 'Kim', note: 'For the pilot', createdAt: '2026-11-09T00:00:00.000Z' }],
      }),
    );
    expect(container.textContent).toContain('For the pilot');
    await act(async () => button(container, 'settings.visibility.requests.approve')?.click());
    expect(mocks.m.approve.mutateAsync).toHaveBeenCalledWith('q1');
    await act(async () => button(container, 'settings.visibility.requests.decline')?.click());
    expect(mocks.m.decline.mutateAsync).toHaveBeenCalledWith('q1');
    // Each button names the person it answers.
    expect(button(container, 'settings.visibility.requests.approve')?.textContent).toContain('Kim');
  });

  it('says there are none while requests are on and nobody has asked', async () => {
    mocks.data = readerData({ readerAccessRequests: true });
    await render();
    expect(container.textContent).toContain('settings.visibility.requests.empty');
  });
});

describe('the reader list', () => {
  const readerRows = () => rows().filter((row) => row.closest('[aria-label="settings.visibility.list.title"]'));

  it('lists each reader with status and dates, and offers actions only while they have access', async () => {
    mocks.m.resend.mutateAsync.mockResolvedValue({ delivery: 'queued' });
    await render();
    const [invited, revoked] = readerRows();
    expect(invited?.textContent).toContain('settings.visibility.status.invited');
    expect(invited?.textContent).toContain('settings.visibility.list.neverSeen');
    expect(revoked?.textContent).toContain('settings.authentication.reader.status.revoked');
    expect(revoked?.textContent).toContain('settings.visibility.list.revokedOn');
    if (!revoked) throw new Error('Expected the revoked reader');
    mocks.m.restore.mutateAsync.mockResolvedValue(undefined);
    await chooseAction(revoked, 'settings.authentication.reader.restore');
    expect(mocks.m.restore.mutateAsync).toHaveBeenCalledWith('r-revoked');
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.authentication.reader.restored {"name":"Sam"}');
    if (!invited) throw new Error('Expected the invited reader');
    // The menu is named after the reader.
    expect(buttons(invited)[0]?.getAttribute('aria-label')).toBe('settings.visibility.actionsFor {"name":"ana@example.com"}');
    await chooseAction(invited, 'settings.visibility.list.resend');
    expect(mocks.m.resend.mutateAsync).toHaveBeenCalledWith('r-invited');
  });

  it('removes a reader after asking, and says so', async () => {
    mocks.m.revoke.mutateAsync.mockResolvedValue(undefined);
    await render();
    const [invited] = readerRows();
    if (!invited) throw new Error('Expected the invited reader');
    await chooseAction(invited, 'settings.authentication.reader.revoke');
    expect(dialog()?.textContent).toContain('settings.authentication.reader.revokeConfirm {"name":"ana@example.com"}');
    await confirmDialog();
    expect(mocks.m.revoke.mutateAsync).toHaveBeenCalledWith('r-invited');
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.visibility.list.revoked {"name":"ana@example.com"}');
  });

  it('shows an empty state when nobody has been invited', async () => {
    mocks.data = readerData({ readers: [] });
    await render();
    expect(container.textContent).toContain('settings.visibility.list.empty');
  });
});

describe('advanced access', () => {
  // Regression (operations/ui-overhaul.md §4.1): a useEffect copied data.jwt into
  // seven useState on every refetch, so creating an audience wiped JWT edits.
  it('keeps in-progress JWT edits when creating an audience refetches reader access', async () => {
    mocks.m.createAudience.mutateAsync.mockResolvedValue({ id: 'aud-2' });
    await render();
    await openAdvanced();
    const issuer = field('settings.visibility.jwt.issuer');
    await type(issuer, 'https://login.acme.example');

    const name = field('settings.visibility.audiences.name');
    await type(name, 'Customers');
    await submitFormOf(name);
    expect(mocks.m.createAudience.mutateAsync).toHaveBeenCalledWith({ name: 'Customers', pageIds: [] });
    // The mutation's invalidation refetches: a new object, the same JWT settings, one more audience.
    await refetch(
      readerData({ jwt: { ...JWT }, audiences: [{ id: 'aud-2', name: 'Customers', grants: [{ pageId: null }], _count: { readers: 0 } }] }),
    );

    expect(field('settings.visibility.jwt.issuer').value).toBe('https://login.acme.example');
    expect(region()).not.toBeNull();
    expect(dirty.size).toBeGreaterThan(0);
  });

  // Council #445: the create form reset itself after every create, wiping what was typed meanwhile.
  it('keeps an audience name typed while another audience is created', async () => {
    const pending = deferred<{ id: string }>();
    mocks.m.createAudience.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await openAdvanced();
    const name = field('settings.visibility.audiences.name');
    await type(name, 'Customers');
    await submitFormOf(name);
    await type(name, 'Partners');
    await submitFormOf(name);
    expect(mocks.m.createAudience.mutateAsync).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ id: 'aud-2' }));
    expect(name.value).toBe('Partners');
    expect(dirty.size).toBeGreaterThan(0);
  });

  // Council #445: the reader controls were mounted only for Invited readers, so
  // a refetch that changed visibility unmounted them with their drafts.
  it('keeps unsaved JWT edits and their conflicts when another admin changes visibility', async () => {
    await render();
    await openAdvanced();
    await type(field('settings.visibility.jwt.issuer'), 'https://login.acme.example');
    await refetch(readerData({ accessMode: 'WORKSPACE', jwt: { ...JWT, issuer: 'https://sso.acme.example' } }));

    expect(readerControlsShown()).toBe(true);
    expect(container.textContent).toContain('settings.visibility.readersKept');
    expect(field('settings.visibility.jwt.issuer').value).toBe('https://login.acme.example');
    expect(container.textContent).toContain('forms.changedElsewhere');
    expect(region()).not.toBeNull();
    expect(dirty.size).toBeGreaterThan(0);

    // Once nothing is unsaved, the controls of a site that no longer invites readers go away.
    await act(async () => button(region() ?? document, 'forms.discard')?.click());
    expect(readerControlsShown()).toBe(false);
    expect(dirty.size).toBe(0);
  });

  it('keeps the reader controls through a pending save when visibility changes', async () => {
    const pending = deferred<undefined>();
    mocks.m.saveJwt.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await openAdvanced();
    // The groups claim doesn't change who can sign in, so it saves without asking.
    await type(field('settings.visibility.jwt.groupsClaim'), 'teams');
    await saveBar();
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ groupsClaim: 'teams' }));
    await refetch(readerData({ accessMode: 'PUBLIC' }));
    expect(readerControlsShown()).toBe(true);
    expect(field('settings.visibility.jwt.groupsClaim').value).toBe('teams');

    await act(async () => pending.resolve(undefined));
    expect(region()).toBeNull();
    expect(readerControlsShown()).toBe(false);
  });

  it('keeps unsaved reader settings when the admin makes the site public', async () => {
    mocks.m.setMode.mutateAsync.mockResolvedValue(undefined);
    await render();
    const domains = field('settings.visibility.domains.label');
    await type(domains, 'partner.example');
    await act(async () => radios()[0]?.click());
    await act(async () => button(container, 'settings.visibility.save')?.click());
    await confirmDialog();
    expect(mocks.m.setMode.mutateAsync).toHaveBeenCalledWith({ mode: 'PUBLIC' });
    await refetch(readerData({ accessMode: 'PUBLIC' }));
    expect(readerControlsShown()).toBe(true);
    expect(field('settings.visibility.domains.label').value).toBe('partner.example');
    expect(region()).not.toBeNull();
  });

  // Council #445: JWT access changes saved straight through the save bar.
  it('asks before turning the handoff off, and says sessions run on', async () => {
    mocks.m.saveJwt.mutateAsync.mockResolvedValue(undefined);
    await render();
    await openAdvanced();
    await act(async () => enabledSwitch().click());
    await saveBar();
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain('settings.visibility.jwt.confirm.title');
    expect(dialog()?.textContent).toContain('settings.visibility.jwt.impact.disable');
    expect(buttons(dialog() ?? document).find((b) => b.type === 'submit')?.className).toContain('bg-destructive');

    // Cancel: nothing is saved and the edit stays.
    await act(async () => button(dialog() ?? document, 'common.cancel')?.click());
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(region()).not.toBeNull();

    await saveBar();
    await confirmDialog();
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    expect(region()).toBeNull();
  });

  // Council #456: the save bar showed "Saving…" behind the confirmation.
  it('keeps the save bar idle while it asks, and saves only once confirmed', async () => {
    const pending = deferred<undefined>();
    mocks.m.saveJwt.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await openAdvanced();
    await type(field('settings.visibility.jwt.audience'), 'docs-v2');
    await saveBar();
    expect(dialog()?.textContent).toContain('settings.visibility.jwt.impact.audience');
    // Its Save button is not busy: nothing is being saved yet.
    expect(region()?.querySelector('[aria-busy="true"]')).toBeNull();
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();

    await confirmDialog();
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledOnce();
    expect(region()?.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => pending.resolve(undefined));
    expect(region()).toBeNull();
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.authentication.reader.jwtSaved');
  });

  it('saves the other reader settings while the JWT change waits for an answer', async () => {
    mocks.m.saveDomains.mutateAsync.mockResolvedValue({ domains: ['partner.example'] });
    await render();
    await openAdvanced();
    await type(field('settings.visibility.jwt.issuer'), 'https://login.acme.example');
    await type(field('settings.visibility.domains.label'), 'partner.example');
    await saveBar();
    expect(mocks.m.saveDomains.mutateAsync).toHaveBeenCalledWith({ domains: ['partner.example'] });
    expect(dialog()?.textContent).toContain('settings.visibility.jwt.impact.issuer');
    // Nothing claims "Saved" while the JWT change is still unanswered.
    expect(region()?.textContent).not.toContain('common.saved');
  });

  it('names a new issuer and key set in the confirmation, and keeps a failure in the dialog', async () => {
    mocks.m.saveJwt.mutateAsync.mockRejectedValueOnce(new Error('boom'));
    await render();
    await openAdvanced();
    await type(field('settings.visibility.jwt.issuer'), 'https://login.acme.example');
    await type(field('settings.visibility.jwt.jwksUrl'), 'https://login.acme.example/jwks.json');
    await saveBar();
    const text = dialog()?.textContent ?? '';
    expect(text).toContain('settings.visibility.jwt.impact.issuer');
    expect(text).toContain('settings.visibility.jwt.impact.keys');
    expect(text).toContain('settings.visibility.jwt.impact.sessions');
    expect(text).not.toContain('settings.visibility.jwt.impact.audience');
    await confirmDialog();
    expect(dialog()?.querySelector('[data-slot="action-dialog-error"]')?.textContent).toBe('settings.saveError');
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(field('settings.visibility.jwt.issuer').value).toBe('https://login.acme.example');
  });

  it('masks a pasted test token and keeps it out of browser autofill', async () => {
    await render();
    await openAdvanced();
    const token = field('settings.authentication.reader.jwtTest');
    expect(token.type).toBe('text');
    expect(token.className).toContain('[-webkit-text-security:disc]');
    expect(token.getAttribute('autocomplete')).toBe('off');
    expect(token.getAttribute('data-1p-ignore')).toBe('true');
    expect(token.getAttribute('data-lpignore')).toBe('true');
    expect(token.getAttribute('name')).toBe('reader-jwt-test-token');
  });

  it('takes a server change to a JWT field nobody edited without touching an edited one', async () => {
    await render();
    await openAdvanced();
    await type(field('settings.visibility.jwt.issuer'), 'https://login.acme.example');
    await refetch(readerData({ jwt: { ...JWT, audience: 'docs-v2' } }));
    expect(field('settings.visibility.jwt.issuer').value).toBe('https://login.acme.example');
    expect(field('settings.visibility.jwt.audience').value).toBe('docs-v2');
  });

  it('saves the JWT settings from the save bar with the named session policy', async () => {
    mocks.m.saveJwt.mutateAsync.mockResolvedValue(undefined);
    await render();
    await openAdvanced();
    await type(field('settings.visibility.jwt.audience'), 'docs-v2');
    await saveBar();
    // A new audience refuses tokens made for the old one, so it asks first.
    expect(dialog()?.textContent).toContain('settings.visibility.jwt.impact.audience');
    await confirmDialog();
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ audience: 'docs-v2', jwksUrl: JWT.jwksUrl, publicJwks: null, sessionTtlMinutes: 480, maxTokenAgeSeconds: 300 }),
    );
    expect(region()).toBeNull();
  });

  it.each(['unknown', 'empty'])('focuses and describes the invalid mapping on Enter (%s)', async (issue) => {
    await render();
    await openAdvanced();
    const mapping = field('settings.visibility.jwt.claimMapping');
    const details = mapping.closest('details');
    await type(mapping, issue === 'unknown' ? '{"staff":"gone"}' : '{"":"gone"}');
    const issuer = field('settings.visibility.jwt.issuer');
    issuer.focus();
    await pressEnterIn(issuer);
    const target = issue === 'unknown' ? container.querySelector<HTMLElement>('[aria-label="staff"]') : mapping;
    expect(details?.open).toBe(issue === 'empty');
    expect(document.activeElement).toBe(target);
    expect(errorOf(target as HTMLElement)).toBe(
      issue === 'unknown' ? 'settings.visibility.jwt.replaceUnknown' : 'settings.visibility.jwt.error.invalid',
    );
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
  });

  it('picks audiences by name, distinguishes duplicates and retains unknown mappings', async () => {
    mocks.data = readerData({
      jwt: { ...JWT, claimMapping: { customer: 'gone', staff: 'a' } },
      audiences: ['a', 'b'].map((id) => ({ id, name: 'Staff', grants: [], _count: { readers: 0 } })),
    });
    await render();
    await openAdvanced();
    mocks.m.saveJwt.mutateAsync.mockRejectedValue(new ApiResponseError('One or more audiences do not belong to this site.', 400));
    expect(container.textContent).toContain('settings.visibility.jwt.unknownAudience');
    expect(container.textContent).toContain('gone');
    const pick = container.querySelector<HTMLButtonElement>('[aria-label="staff"]');
    await act(async () => pick?.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(['Staff (a)', 'Staff (b)']);
    await act(async () => options[1]?.click());
    expect(JSON.parse(field('settings.visibility.jwt.claimMapping').value)).toEqual({ customer: 'gone', staff: 'b' });
    await saveBar();
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(container.textContent).toContain('settings.visibility.jwt.replaceUnknown');
    await act(async () => button(container, 'common.delete')?.click());
    expect(JSON.parse(field('settings.visibility.jwt.claimMapping').value)).toEqual({ staff: 'b' });
  });

  it.each([true, false])('offers the portal confirmation only for eligible readers (revoked=%s)', async (revoked) => {
    mocks.m.testJwt.mutateAsync.mockRejectedValue(
      new ApiResponseError('refused', 400, undefined, undefined, undefined, undefined, undefined, {
        reason: 'jwt_two_readers',
        readerId: 'r1',
        readerEmail: 'sam@example.com',
        targetEmail: 'ana@example.com',
        revokedReader: revoked ? 'sam@example.com' : undefined,
      }),
    );
    await render();
    await openAdvanced();
    await type(field('settings.authentication.reader.jwtTest'), 'sample');
    await act(async () => button(container, 'settings.authentication.reader.jwtTest')?.click());
    const action = button(container, 'settings.visibility.jwt.unlink');
    if (revoked) {
      expect(action).toBeUndefined();
      expect(container.textContent).toContain('settings.visibility.jwt.revokedConflict');
      expect(container.textContent).toContain('sam@example.com');
    } else {
      await act(async () => action?.click());
      expect(dialog()?.textContent).toContain('ana@example.com');
      await confirmDialog();
      expect(mocks.m.unlink.mutateAsync).toHaveBeenCalledWith({ readerId: 'r1', token: 'sample' });
    }
  });

  it('labels every JWT input and shows a problem after the field is left', async () => {
    await render();
    await openAdvanced();
    for (const label of [
      'settings.visibility.jwt.issuer',
      'settings.visibility.jwt.audience',
      'settings.visibility.jwt.jwksUrl',
      'settings.visibility.jwt.publicJwks',
      'settings.visibility.jwt.groupsClaim',
      'settings.visibility.jwt.claimMapping',
    ]) {
      expect(field(label)).toBeTruthy();
    }
    const mapping = field('settings.visibility.jwt.claimMapping');
    await type(mapping, '{oops');
    expect(mapping.getAttribute('aria-invalid')).toBeNull();
    await blur(mapping);
    expect(errorOf(mapping)).toBe('settings.authentication.reader.jsonError');
  });

  it('puts a value the server schema refuses on its field, not in a toast', async () => {
    await render();
    await openAdvanced();
    await type(field('settings.visibility.jwt.jwksUrl'), '');
    await type(field('settings.visibility.jwt.publicJwks'), '{"keys": [{"kty": "oct", "k": "secret"}]}');
    await saveBar();
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    const keys = field('settings.visibility.jwt.publicJwks');
    expect(errorOf(keys)).toBe('settings.visibility.jwt.error.invalid');
    expect(document.activeElement).toBe(keys);
  });

  it('needs one key source and says so on the JWKS URL field', async () => {
    await render();
    await openAdvanced();
    await type(field('settings.visibility.jwt.jwksUrl'), '');
    await saveBar();
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(errorOf(field('settings.visibility.jwt.jwksUrl'))).toBe('settings.visibility.jwt.error.keySource');
  });

  it('says when the pages could not be loaded and retries', async () => {
    mocks.pages = { data: undefined, isPending: false, isError: true, isFetching: false, refetch: vi.fn() };
    await render();
    await openAdvanced();
    expect(container.textContent).toContain('settings.visibility.audiences.pagesError');
    await act(async () => button(container, 'common.retry')?.click());
    expect(mocks.pages.refetch).toHaveBeenCalled();
  });

  it('runs the emergency revocation from a confirmation', async () => {
    mocks.m.emergency.mutateAsync.mockResolvedValue({ readers: 3 });
    mocks.data = readerData({ audit: [{ id: 'e1', action: 'READER_REVOKED', createdAt: '2026-11-09T10:00:00.000Z' }] });
    await render();
    await openAdvanced();
    expect(container.textContent).toContain('settings.authentication.reader.audit.action.readerRevoked');
    await act(async () => button(container, 'settings.authentication.reader.emergencyAction')?.click());
    expect(dialog()?.textContent).toContain('settings.authentication.reader.emergencyConfirm');
    await confirmDialog();
    expect(mocks.m.emergency.mutateAsync).toHaveBeenCalled();
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.authentication.reader.emergencySuccess {"count":3}');
    expect(button(container, 'settings.authentication.reader.restoreEmergencyAction')).toBeUndefined();
  });

  it('lists what an emergency revocation turned off, and restores its readers from a confirmation', async () => {
    mocks.m.emergencyRestore.mutateAsync.mockResolvedValue({ readers: 3 });
    const metadata = { readers: 3, emailDomains: ['a.example', 'b.example'], accessRequestsDisabled: false, jwtDisabled: true };
    mocks.data = readerData({
      restorableEmergency: { id: 'e1', createdAt: '2026-11-09T10:00:00.000Z', readers: 3 },
      audit: [{ id: 'e1', action: 'EMERGENCY_REVOKE', createdAt: '2026-11-09T10:00:00.000Z', metadata }],
    });
    await render();
    await openAdvanced();
    expect(container.textContent).toContain('settings.authentication.reader.emergencyReaders {"count":3}');
    expect(container.textContent).toContain('settings.authentication.reader.emergencyDomains {"domains":"a.example, b.example"}');
    expect(container.textContent).toContain('settings.authentication.reader.emergencyJwt');
    expect(container.textContent).not.toContain('settings.authentication.reader.emergencyRequests');
    await act(async () => button(container, 'settings.authentication.reader.restoreEmergencyAction')?.click());
    const confirmation = 'settings.authentication.reader.restoreEmergencyConfirm {"date":"Nov 9, 10:00","count":3}';
    expect(dialog()?.textContent).toContain(confirmation);
    expect(mocks.m.emergencyRestore.mutateAsync).not.toHaveBeenCalled();
    // A second emergency shows up behind the open confirmation: it still says, and sends, what was reviewed.
    mocks.data = readerData({ restorableEmergency: { id: 'e2', createdAt: '2026-11-09T11:00:00.000Z', readers: 5 } });
    await render();
    expect(dialog()?.textContent).toContain(confirmation);
    await confirmDialog();
    expect(mocks.m.emergencyRestore.mutateAsync).toHaveBeenCalledWith({ emergencyId: 'e1', readers: 3 });
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.authentication.reader.restoreEmergencySuccess {"count":3}');
  });

  it('shows a tested token as a success only when it would be accepted, with its audiences by name', async () => {
    const audiences = [{ id: 'a1', name: 'Customers' }];
    await render();
    await openAdvanced();
    await type(field('settings.authentication.reader.jwtTest'), 'header.payload.signature');
    const test = () => act(async () => button(container, 'settings.authentication.reader.jwtTest')?.click());
    mocks.m.testJwt.mutateAsync.mockRejectedValueOnce(new Error('no audience'));
    await test();
    expect(mocks.toast.error).toHaveBeenCalledWith('settings.authentication.reader.jwtInvalid');
    mocks.m.testJwt.mutateAsync.mockResolvedValueOnce({ enabled: false, audiences });
    await test();
    expect(mocks.toast.warning).toHaveBeenCalledWith('settings.authentication.reader.jwtValidOff {"audiences":"Customers"}');
    expect(mocks.toast.success).not.toHaveBeenCalled();
    mocks.m.testJwt.mutateAsync.mockResolvedValueOnce({ enabled: true, audiences });
    await test();
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.authentication.reader.jwtValid {"audiences":"Customers"}');
  });
});

describe('Enter in a reader setting', () => {
  it('saves the allowed domains it was pressed in, and says so, leaving the invitation alone', async () => {
    mocks.m.saveDomains.mutateAsync.mockResolvedValue({ domains: ['partner.example'] });
    await render();
    const emails = field('settings.visibility.invite.label');
    await type(emails, 'lee@example.com');
    const domains = field('settings.visibility.domains.label');
    await type(domains, '@Partner.Example');
    await pressEnterIn(domains);
    expect(mocks.m.saveDomains.mutateAsync).toHaveBeenCalledOnce();
    expect(mocks.m.saveDomains.mutateAsync).toHaveBeenCalledWith({ domains: ['partner.example'] });
    expect(domains.value).toBe('partner.example');
    expect(barStatus()).toBe('common.saved');
    expect(region()).toBeNull();
    expect(mocks.m.inviteOne.mutateAsync).not.toHaveBeenCalled();
    expect(emails.value).toBe('lee@example.com');
  });

  it('sends no domains that are not domains, focuses the field and says what to fix', async () => {
    await render();
    const domains = field('settings.visibility.domains.label');
    await type(domains, 'acme.com, Gmail.com');
    await act(async () => field('settings.visibility.invite.label').focus());
    await pressEnterIn(domains);
    expect(mocks.m.saveDomains.mutateAsync).not.toHaveBeenCalled();
    expect(errorOf(domains)).toBe('settings.visibility.domains.publicProvider {"domain":"gmail.com"}');
    expect(document.activeElement).toBe(domains);
    expect(barStatus()).toBe('forms.fixHighlighted');
  });

  it('claims nothing for unchanged domains, a refused save, or a save already running', async () => {
    await render();
    const domains = field('settings.visibility.domains.label');
    await pressEnterIn(domains);
    expect(mocks.m.saveDomains.mutateAsync).not.toHaveBeenCalled();

    mocks.m.saveDomains.mutateAsync.mockRejectedValueOnce(new Error('boom'));
    await type(domains, 'partner.example');
    await pressEnterIn(domains);
    expect(mocks.toast.error).toHaveBeenCalledWith('settings.saveError');
    expect(barStatus()).toBe('');
    expect(region()).not.toBeNull();

    const pending = deferred<{ domains: string[] }>();
    mocks.m.saveDomains.mutateAsync.mockReturnValueOnce(pending.promise);
    await pressEnterIn(domains);
    await pressEnterIn(domains);
    expect(mocks.m.saveDomains.mutateAsync).toHaveBeenCalledTimes(2);
    expect(barStatus()).toBe('');
    await act(async () => pending.resolve({ domains: ['partner.example'] }));
    expect(barStatus()).toBe('common.saved');
  });

  // Non-admins get no reader controls at all; while access is unknown they are shown locked.
  it('changes nothing while the reader controls are locked', async () => {
    mocks.status = 'pending';
    await render();
    const domains = field('settings.visibility.domains.label');
    expect(domains.disabled).toBe(true);
    await pressEnterIn(domains);
    expect(mocks.m.saveDomains.mutateAsync).not.toHaveBeenCalled();
    expect(region()).toBeNull();
  });

  it('asks before a JWT change on Enter, saving nothing and claiming nothing until confirmed', async () => {
    const pending = deferred<undefined>();
    mocks.m.saveJwt.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await openAdvanced();
    const audience = field('settings.visibility.jwt.audience');
    await type(audience, 'docs-v2');
    await pressEnterIn(audience);
    expect(dialog()?.textContent).toContain('settings.visibility.jwt.impact.audience');
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(region()?.querySelector('[aria-busy="true"]')).toBeNull();
    expect(barStatus()).toBe('');

    await confirmDialog();
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledOnce();
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ audience: 'docs-v2' }));
    await act(async () => pending.resolve(undefined));
    expect(mocks.toast.success).toHaveBeenCalledWith('settings.authentication.reader.jwtSaved');
    expect(region()).toBeNull();
    // The confirmation reported it; the bar never claims a save it did not run.
    expect(barStatus()).toBe('');
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledOnce();
  });

  it('keeps the JWT edit when the confirmation opened by Enter is cancelled', async () => {
    await render();
    await openAdvanced();
    const issuer = field('settings.visibility.jwt.issuer');
    await type(issuer, 'https://login.acme.example');
    await pressEnterIn(issuer);
    await act(async () => button(dialog() ?? document, 'common.cancel')?.click());
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(issuer.value).toBe('https://login.acme.example');
    expect(region()).not.toBeNull();
    expect(barStatus()).toBe('');
  });

  it('keeps a refused JWT save in the dialog after Enter, with the edit kept', async () => {
    mocks.m.saveJwt.mutateAsync.mockRejectedValueOnce(new Error('boom'));
    await render();
    await openAdvanced();
    const issuer = field('settings.visibility.jwt.issuer');
    await type(issuer, 'https://login.acme.example');
    await pressEnterIn(issuer);
    await confirmDialog();
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledOnce();
    expect(dialog()?.querySelector('[data-slot="action-dialog-error"]')?.textContent).toBe('settings.saveError');
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(issuer.value).toBe('https://login.acme.example');
    expect(barStatus()).toBe('');
  });

  it('keeps Enter in the JSON boxes, the token tester and the confirmation out of the JWT save', async () => {
    await render();
    await openAdvanced();
    // A newline in a key set, or a token being tested, never saves or asks.
    const keys = field('settings.visibility.jwt.publicJwks');
    await type(keys, '{"keys": []}');
    await pressEnterIn(keys);
    const token = field('settings.authentication.reader.jwtTest');
    await type(token, 'header.payload.signature');
    await pressEnterIn(token);
    expect(dialog()).toBeNull();
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(mocks.m.testJwt.mutateAsync).not.toHaveBeenCalled();

    // The confirmation's own form (in a portal) submits only itself: one request, no second confirmation.
    mocks.m.saveJwt.mutateAsync.mockResolvedValue(undefined);
    await type(keys, '');
    const audience = field('settings.visibility.jwt.audience');
    await type(audience, 'docs-v2');
    await pressEnterIn(audience);
    const confirmForm = dialog()?.querySelector('form');
    if (!confirmForm) throw new Error('Expected the confirmation form');
    await act(async () => confirmForm.requestSubmit());
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledOnce();
    expect(dialog()).toBeNull();
  });

  it('focuses a JWT field to fix on Enter and sends nothing', async () => {
    await render();
    await openAdvanced();
    const jwksUrl = field('settings.visibility.jwt.jwksUrl');
    await type(jwksUrl, '');
    await pressEnterIn(field('settings.visibility.jwt.groupsClaim'));
    expect(mocks.m.saveJwt.mutateAsync).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(errorOf(jwksUrl)).toBe('settings.visibility.jwt.error.keySource');
    expect(document.activeElement).toBe(jwksUrl);
    expect(barStatus()).toBe('forms.fixHighlighted');
  });
});

describe('access', () => {
  it('tells non-admins once why there is nothing to change, without an error', async () => {
    mocks.status = 'notAdmin';
    mocks.data = undefined;
    await render();
    expect(container.querySelectorAll('[data-slot="callout"]')).toHaveLength(1);
    expect(container.textContent).toContain('settings.permissions.body');
    expect(radios()).toHaveLength(0);
  });

  it('words the note for Viewers', async () => {
    mocks.status = 'notAdmin';
    mocks.edit = 'viewOnly';
    await render();
    expect(container.textContent).toContain('settings.permissions.viewerBody');
  });

  it('locks the controls without a reason while access is unknown', async () => {
    mocks.status = 'pending';
    await render();
    expect(container.querySelector('[data-slot="callout"]')).toBeNull();
    expect(radios()).toHaveLength(3);
    expect(radios().every((radio) => radio.hasAttribute('data-disabled'))).toBe(true);
    expect(container.querySelector('[role="radiogroup"]')?.getAttribute('aria-describedby')).toBeNull();
    // A locked choice can't be picked.
    await act(async () => radios()[0]?.click());
    expect(radios().map(isChecked)).toEqual([false, false, true]);
    expect(field('settings.visibility.invite.label').disabled).toBe(true);
  });
});

describe('a confirmed save that ends while React hides the screen (<Activity>, #767)', () => {
  it('visibility: saved while hidden, the dialog closes once shown, with nothing else said', async () => {
    const pending = deferred<undefined>();
    mocks.m.setMode.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await act(async () => radios()[0]?.click());
    await act(async () => button(container, 'settings.visibility.save')?.click());
    await confirmDialog();
    expect(mocks.m.setMode.mutateAsync).toHaveBeenCalledWith({ mode: 'PUBLIC' });
    await hide(true);
    await act(async () => pending.resolve(undefined));
    await hide(false);
    expect(dialog()).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.m.setMode.mutateAsync).toHaveBeenCalledOnce();
  });

  it('visibility: refused while hidden, the dialog shows why once shown, free to retry', async () => {
    const pending = deferred<undefined>();
    mocks.m.setMode.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await act(async () => radios()[0]?.click());
    await act(async () => button(container, 'settings.visibility.save')?.click());
    await confirmDialog();
    await hide(true);
    await act(async () => pending.reject(new Error('500')));
    await hide(false);
    expect(dialog()).not.toBeNull();
    expect(dialog()?.getAttribute('aria-busy')).toBeNull();
    expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('JWT: saved while hidden, the confirmation closes once shown, with nothing else said', async () => {
    const pending = deferred<undefined>();
    mocks.m.saveJwt.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await openAdvanced();
    await act(async () => enabledSwitch().click());
    await saveBar();
    await confirmDialog();
    expect(mocks.m.saveJwt.mutateAsync).toHaveBeenCalledOnce();
    await hide(true);
    await act(async () => pending.resolve(undefined));
    await hide(false);
    expect(dialog()).toBeNull();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });
});

describe('a confirmed save still running when the screen moves to another site', () => {
  it('visibility: the other site starts without the confirmation, and the answer says nothing there', async () => {
    const pending = deferred<undefined>();
    mocks.m.setMode.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await act(async () => radios()[0]?.click());
    await act(async () => button(container, 'settings.visibility.save')?.click());
    await confirmDialog();
    site = 'site-2';
    await render();
    expect(dialog()).toBeNull();
    await act(async () => pending.resolve(undefined));
    expect(dialog()).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it('JWT: the other site starts without the confirmation, and the answer says nothing there', async () => {
    const pending = deferred<undefined>();
    mocks.m.saveJwt.mutateAsync.mockReturnValueOnce(pending.promise);
    await render();
    await openAdvanced();
    await act(async () => enabledSwitch().click());
    await saveBar();
    await confirmDialog();
    site = 'site-2';
    await render();
    expect(dialog()).toBeNull();
    await act(async () => pending.resolve(undefined));
    expect(dialog()).toBeNull();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });
});
