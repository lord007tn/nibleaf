import { Readable } from 'node:stream';
import type { ExportFormat } from '@nibleaf/database';
import type { SiteSnapshot, SnapshotLanguage, SnapshotPage } from '@nibleaf/shared/site';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  put: vi.fn(),
  read: vi.fn(),
  launch: vi.fn(),
  live: vi.fn(),
  deployment: vi.fn(),
  assets: vi.fn(),
  capture: vi.fn(),
  schedules: vi.fn(),
  env: { EXPORT_MAX_ASSET_BYTES: 1024, EXPORT_MAX_PAGES: 100, EXPORT_MAX_SNAPSHOT_BYTES: 1024 * 1024 },
}));
vi.mock('@nibleaf/database', () => {
  const tx = {
    exportSnapshot: { create: mocks.capture },
    exportJob: { findUnique: mocks.find, findMany: async () => [], update: vi.fn(), create: async () => ({ id: 'export-1' }) },
    exportSchedule: { findMany: mocks.schedules, findUnique: async () => ({ enabled: true }), update: vi.fn() },
  };
  return {
    Prisma: { PrismaClientKnownRequestError: class extends Error {} },
    deliveryPlanSelect: {},
    loadDefaultDeliveryPlan: async () => null,
    prisma: {
      ...tx,
      asset: { findMany: mocks.assets },
      deployment: { findFirst: mocks.deployment },
      project: { findUnique: mocks.live },
      platformEvent: { create: vi.fn() },
      exportArtifact: { upsert: vi.fn() },
      $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
    },
  };
});
vi.mock('playwright-core', () => ({ chromium: { launch: mocks.launch } }));
vi.mock('@nibleaf/logger', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }), logger: { info: vi.fn() } }));
vi.mock('@nibleaf/bullmq', () => ({ createJob: vi.fn(), QueueNames: { EXPORT: 'export' } }));
vi.mock('@nibleaf/storage', () => ({ deleteObject: vi.fn(), deletePrefix: vi.fn(), getObjectStream: mocks.read, putObject: mocks.put }));
vi.mock('../env', () => ({ env: mocks.env }));
vi.mock('../lib/export-analytics', () => ({ trackExportLifecycle: vi.fn() }));

import { handleExportJobs } from './export';

const key = (name: string) => `projects/site-1/assets/${name}`;
const url = (name: string) => `/api/public/assets/${key(name)}`;
const image = (...names: string[]) => names.map((name) => `![image](${url(name)})`).join('\n\n');

const page = (id: string, over: Partial<SnapshotPage>): SnapshotPage => ({
  id,
  parentId: null,
  versionId: 'v2',
  updatedAt: '2026-08-16T00:00:00.000Z',
  languageCode: 'en',
  kind: 'PAGE',
  title: id,
  slug: id,
  path: id,
  icon: null,
  description: null,
  content: '',
  config: null,
  translationKey: null,
  position: 0,
  hidden: false,
  ...over,
});
const language = (code: string, over: Partial<SnapshotLanguage> = {}): SnapshotLanguage => ({
  code,
  label: code,
  direction: 'LTR',
  isDefault: false,
  enabled: true,
  config: null,
  ...over,
});

const snapshot: SiteSnapshot = {
  project: {
    id: 'site-1',
    name: 'Guide',
    slug: 'guide',
    description: null,
    icon: null,
    config: {
      logo: { light: url('logo.svg') },
      favicon: url('favicon.svg'),
      styling: { css: `.hero { background: url("${url('css.png')}") }` },
      seo: { socialImage: url('site-social.png') },
      navbar: { links: [{ label: 'Brochure', href: url('brochure.pdf') }] },
      redirects: [{ source: '/manual', destination: url('manual.pdf') }],
    },
    languages: [
      language('en', { isDefault: true }),
      language('ar', { config: { seo: { socialImage: url('arabic-social.png') } } }),
      language('fr', { enabled: false, config: { seo: { socialImage: url('french-social.png') } } }),
    ],
    versions: [
      { id: 'v2', name: 'v2', slug: 'v2', isDefault: true },
      { id: 'v1', name: 'v1', slug: 'v1', isDefault: false },
    ],
  },
  pages: [
    page('home', { content: image('body.png', 'shared.png'), config: { seo: { ogImage: url('cover.png') } } }),
    page('parts', { content: `<Card title="Card" img="${url('component.png')}">Text</Card>` }),
    page('encoded', { content: `<img src="${url('encoded').replace(/encoded$/, 'enc%6Fded.png')}">` }),
    page('arabic', { languageCode: 'ar', content: image('arabic.png') }),
    page('old', { versionId: 'v1', content: image('old-version.png') }),
    page('secret', { hidden: true, content: image('hidden.png', 'shared.png'), config: { seo: { ogImage: url('hidden-cover.png') } } }),
    page('french', { languageCode: 'fr', content: image('switched-off-language.png') }),
    page('group', { kind: 'GROUP', icon: url('group.svg') }),
  ],
  openapi: {
    title: 'API',
    path: 'api',
    contentHash: 'hash',
    updatedAt: '',
    document: { info: { 'x-logo': url('api-reference.png') } },
  },
  generatedAt: '2026-08-16T00:00:00.000Z',
};

// A page in Trash and a version still being imported are not in a publish:
// their files are known only from the site's list of stored files.
const unpublished = ['trash.png', 'unpublished-version.png'];
const visible = ['arabic.png', 'body.png', 'component.png', 'cover.png', 'old-version.png', 'shared.png'];
const settings = ['arabic-social.png', 'brochure.pdf', 'css.png', 'favicon.svg', 'logo.svg', 'manual.pdf', 'site-social.png'];
const leftOut = ['api-reference.png', 'french-social.png', 'group.svg', 'hidden-cover.png', 'hidden.png', 'switched-off-language.png'];
const stored = [...visible, 'encoded.png', ...settings, ...leftOut, ...unpublished];

const manifest = stored.map((name) => ({ key: key(name), url: url(name), contentType: 'image/png', size: 3 }));

const run = async (captured: unknown, ...formats: ExportFormat[]): Promise<void> => {
  mocks.find.mockResolvedValue({
    id: 'export-1',
    projectId: 'site-1',
    status: 'PENDING',
    createdById: null,
    attempts: 0,
    formats,
    snapshot: { snapshot: captured, assets: manifest, deploymentVersion: 1 },
  });
  await handleExportJobs({
    id: 'queue-1',
    name: 'render-export',
    data: { exportJobId: 'export-1' },
    attemptsMade: 0,
    opts: { attempts: 1 },
  } as Parameters<typeof handleExportJobs>[0]);
};

/** The entries of each written archive. */
const archives = (): Record<string, Record<string, Uint8Array>> =>
  Object.fromEntries(
    mocks.put.mock.calls
      .filter(([storageKey]) => String(storageKey).endsWith('.zip'))
      .map(([storageKey, bytes]) => [String(storageKey).split('/').at(-1), unzipSync(bytes)]),
  );
const files = (archive: Record<string, Uint8Array> | undefined): string[] =>
  Object.keys(archive ?? {})
    .filter((name) => name.startsWith('assets/'))
    .map((name) => name.slice('assets/'.length))
    .sort();

const exportFiles = async (...formats: ExportFormat[]): Promise<Record<string, string[]>> => {
  await run(snapshot, ...formats);
  return Object.fromEntries(Object.entries(archives()).map(([name, archive]) => [name, files(archive)]));
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.EXPORT_MAX_ASSET_BYTES = 1024;
  mocks.read.mockImplementation(async () => Readable.from([Buffer.from([1, 2, 3])]));
});

const staticFiles = [...visible, 'encoded.png', ...settings].sort();
const markdownFiles = [...visible, ...settings, ...leftOut].sort();

it('packs only the files its own pages and the site settings use into a static HTML export', async () => {
  await expect(exportFiles('STATIC_HTML')).resolves.toEqual({ 'guide-v1-static-html.zip': staticFiles });
  expect(mocks.read.mock.calls.map(([name]) => name)).not.toContain(key('hidden.png'));
});

it('keeps hidden pages and switched-off languages in a Markdown export, with their files', async () => {
  await expect(exportFiles('MARKDOWN')).resolves.toEqual({ 'guide-v1-markdown.zip': markdownFiles });
});

it('gives each format its own files when one export makes both, and reads each file once', async () => {
  await expect(exportFiles('MARKDOWN', 'STATIC_HTML')).resolves.toEqual({
    'guide-v1-markdown.zip': markdownFiles,
    'guide-v1-static-html.zip': staticFiles,
  });
  expect(mocks.read).toHaveBeenCalledTimes(new Set([...markdownFiles, ...staticFiles]).size);
});

it('counts only the files it packs towards the size limit, and reads none past it', async () => {
  mocks.env.EXPORT_MAX_ASSET_BYTES = staticFiles.length * 3;
  await expect(exportFiles('STATIC_HTML')).resolves.toEqual({ 'guide-v1-static-html.zip': staticFiles });
  mocks.read.mockClear();
  await expect(exportFiles('MARKDOWN', 'STATIC_HTML')).rejects.toThrow('Export assets exceed');
  expect(mocks.read).not.toHaveBeenCalled();
});

/** The HTML of each part of the PDF, as Chromium gets it. */
const pdfHtml = (): string[] => {
  const html: string[] = [];
  mocks.launch.mockResolvedValue({
    close: vi.fn(),
    newPage: async () => ({
      route: vi.fn(),
      close: vi.fn(),
      setContent: async (content: string) => html.push(content),
      pdf: async () => {
        const part = await PDFDocument.create();
        part.addPage();
        return part.save();
      },
    }),
  });
  return html;
};

it('leaves hidden pages and switched-off languages out of a PDF export, with their files', async () => {
  const html = pdfHtml();
  await run(snapshot, 'PDF');
  const text = html.join();
  for (const id of ['home', 'arabic', 'old']) expect(text).toContain(`id="page-${id}"`);
  for (const id of ['secret', 'french', 'group']) expect(text).not.toContain(`id="page-${id}"`);
  expect(mocks.read.mock.calls.map(([name]) => String(name).split('/').at(-1)).sort()).toEqual(staticFiles);
  const document = await PDFDocument.load(mocks.put.mock.calls[0]?.[1]);
  expect(document.getKeywords()).toBe('en ar');
});

describe('a site whose settings changed after it was published', () => {
  const languages = snapshot.project.languages.map((item) => ({ ...item, enabled: true }));
  const published: SiteSnapshot = { ...snapshot, project: { ...snapshot.project, languages } };
  const liveLanguage = (code: string, enabled: boolean) => ({ code, enabled, config: null, projectTranslations: [] });
  const live = {
    name: 'Renamed guide',
    description: null,
    icon: null,
    config: { logo: { light: url('logo.svg') }, visibility: 'public' },
    accessMode: 'WORKSPACE',
    languages: [liveLanguage('en', true), liveLanguage('ar', true), liveLanguage('fr', false)],
    addons: [],
    organization: { usagePlan: null },
  };

  /** What a scheduled export captures, as the database returns it. */
  const capture = async (): Promise<unknown> => {
    mocks.schedules.mockResolvedValue([
      { id: 'schedule-1', projectId: 'site-1', formats: ['STATIC_HTML'], frequency: 'DAILY', timezone: 'UTC', hour: 3, minute: 0 },
    ]);
    mocks.deployment.mockResolvedValue({ id: 'deployment-1', version: 1, pagesCount: 7, snapshot: published });
    mocks.live.mockResolvedValue(live);
    mocks.assets.mockResolvedValue(manifest);
    mocks.capture.mockResolvedValue({ id: 'snapshot-1' });
    await handleExportJobs({ id: 'queue-1', name: 'dispatch-export-schedules', data: {} } as Parameters<typeof handleExportJobs>[0]);
    expect(mocks.capture).toHaveBeenCalledOnce();
    const [created] = mocks.capture.mock.calls[0] ?? [];
    return JSON.parse(JSON.stringify(created.data.snapshot));
  };

  it('exports what readers are served now as static HTML and PDF', async () => {
    const captured = await capture();
    const html = pdfHtml();
    await run(captured, 'STATIC_HTML', 'PDF');
    const archive = archives()['guide-v1-static-html.zip'] ?? {};
    expect(Object.keys(archive).filter((name) => name.includes('/fr/'))).toEqual([]);
    expect(Object.keys(archive)).toContain('v2/ar/arabic/index.html');
    expect(files(archive)).not.toContain('switched-off-language.png');
    // Files of settings that were removed or belong to the switched-off language go too.
    expect(files(archive)).not.toContain('french-social.png');
    expect(files(archive)).not.toContain('brochure.pdf');
    const text = (name: string) => new TextDecoder().decode(archive[name]);
    expect(text('theme/theme.js')).not.toContain('french');
    expect(text('v2/en/home/index.html')).toContain('Renamed guide');
    // The site is no longer public.
    expect(text('robots.txt')).toContain('Disallow: /');
    expect(html.join()).toContain('id="page-home"');
    expect(html.join()).not.toContain('id="page-french"');
  });

  it('exports everything that was published as Markdown', async () => {
    const captured = await capture();
    await run(captured, 'MARKDOWN');
    const archive = archives()['guide-v1-markdown.zip'] ?? {};
    expect(Object.keys(archive)).toEqual(expect.arrayContaining(['v2/en/secret.md', 'v2/fr/french.md']));
    expect(files(archive)).toEqual(markdownFiles);
    const manifestFile = JSON.parse(new TextDecoder().decode(archive['project.json']));
    expect(manifestFile).toMatchObject({ name: 'Guide', languages });
  });
});
