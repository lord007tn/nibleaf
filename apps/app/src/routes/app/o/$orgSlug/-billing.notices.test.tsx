// @vitest-environment jsdom
import { INTERFACE_LOCALES } from '@nibleaf/i18n/locales';
import { act, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The real page, overview and catalogs: what an Owner reads, in every language.
const mocks = vi.hoisted(() => ({ locale: 'en' as string, usage: {} as Record<string, unknown> }));

// The catalogs as files: compiling every message of 12 languages for one page takes over a minute.
vi.mock('@nibleaf/i18n/react', async () => {
  const { MESSAGE_IDS } = await import('../../../../../../../packages/i18n/src/message-ids');
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const catalogs = new Map<string, Record<string, unknown>>();
  const catalog = (locale: string) => {
    const loaded = catalogs.get(locale) ?? JSON.parse(readFileSync(resolve(process.cwd(), `../../packages/i18n/messages/${locale}.json`), 'utf8'));
    catalogs.set(locale, loaded);
    return loaded;
  };
  return {
    useT: () => (key: keyof typeof MESSAGE_IDS, variables?: Record<string, string>) => {
      const text = catalog(mocks.locale)[MESSAGE_IDS[key]];
      if (typeof text !== 'string') throw new Error(`No plain ${mocks.locale} text for ${key}`);
      return text.replace(/\{(\w+)\}/g, (_, name) => variables?.[name] ?? '');
    },
  };
});
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock('@/components/organization/organization-context', () => ({
  useCurrentOrganization: () => ({ id: 'org-1', slug: 'acme', name: 'Acme Docs', logo: null, orgRole: 'owner', canCreateWebsite: true }),
  isOrgAdmin: () => true,
}));
vi.mock('@/lib/format', () => ({ useFormatters: () => ({ date: () => 'Dec 1', number: (value: bigint | number) => String(value) }) }));
vi.mock('@/hooks/api', () => ({ useOrganizationUsage: () => mocks.usage, useProjectUsage: () => ({}) }));
vi.mock('@/hooks/api/organization-query-options', () => ({ organizationUsageQueryOptions: () => ({}) }));
vi.mock('@/integrations/tanstack-query/query-client', () => ({ prefetchRouteData: vi.fn() }));

import { Route } from './billing';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const BillingPage = Route.options.component as unknown as ComponentType;
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

const COUNTED = ['published_page', 'editor_seat', 'asset_storage_byte', 'custom_domain'];
const METERED = ['build', 'public_page_view', 'search_query', 'ai_answer', 'ai_input_token', 'ai_output_token', 'embedded_chunk'];

async function render(locale: string, metering: boolean) {
  mocks.locale = locale;
  const meters = [
    ...COUNTED.map((key) => ({ key, unit: 'count', quantity: '6', limit: null, ratio: null, state: 'unlimited', availability: 'complete' })),
    ...METERED.map((key) =>
      metering
        ? { key, unit: 'count', quantity: '9', limit: null, ratio: null, state: 'unlimited', availability: 'complete' }
        : {
            key,
            unit: 'count',
            quantity: null,
            limit: null,
            ratio: null,
            state: 'unknown',
            availability: 'unavailable',
            unavailableReason: 'metering_disabled',
          },
    ),
  ];
  mocks.usage = {
    isPending: false,
    data: {
      plan: { key: 'free' },
      availability: metering ? 'complete' : 'partial',
      period: { start: '2026-12-01T00:00:00.000Z', endExclusive: '2027-01-01T00:00:00.000Z' },
      meters,
      websites: [{ projectId: 'p-docs', name: 'Developer docs', meters }],
    },
  };
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<BillingPage />));
  return host;
}

/** Every notice carries an icon, and nothing else above the first meter does. */
const noticesAboveMeters = (host: HTMLElement) => {
  const firstMeter = host.querySelector('[data-meter]');
  if (!firstMeter) throw new Error('No meter rendered');
  return [...host.querySelectorAll('svg')].filter((icon) => icon.compareDocumentPosition(firstMeter) === Node.DOCUMENT_POSITION_FOLLOWING);
};
/** What is read or hovered: the text and the tooltips. */
const wording = (host: HTMLElement) =>
  [host.textContent, ...[...host.querySelectorAll('[title]')].map((element) => element.getAttribute('title'))].join('\n');

const CLOUD_OR_BETA = /cloud|beta|bêta|бета|বিটা|बीटा|بیٹا|بيتا|تجريبي|测试|公测/i;

// #956: the app can't tell Nibleaf Cloud from a self-hosted server, so the page says only what is true on both.
describe.each([
  ['metering on', true],
  ['metering off', false],
])('Usage & billing with %s', (_name, metering) => {
  it.each(INTERFACE_LOCALES.map(({ code }) => code))(
    'names neither Nibleaf Cloud nor a beta, and shows at most one notice above the meters (%s)',
    async (locale) => {
      const host = await render(locale, metering);
      expect(wording(host)).not.toMatch(CLOUD_OR_BETA);
      expect(noticesAboveMeters(host).length).toBeLessThanOrEqual(1);
    },
  );

  it('uses no infrastructure word', async () => {
    expect(wording(await render('en', metering))).not.toMatch(/server|operator|clickhouse|metering/i);
  });
});
