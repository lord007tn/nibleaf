import { Readable } from 'node:stream';
import type { ExportFormat } from '@nibleaf/database';
import type { SiteSnapshot, SnapshotLanguage, SnapshotPage } from '@nibleaf/shared/site';
import { unzipSync } from 'fflate';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ find: vi.fn(), put: vi.fn(), read: vi.fn(), env: { EXPORT_MAX_ASSET_BYTES: 1024 } }));
vi.mock('@nibleaf/database', () => ({
  Prisma: {},
  prisma: {
    exportJob: { findUnique: mocks.find, update: vi.fn() },
    platformEvent: { create: vi.fn() },
    exportArtifact: { upsert: vi.fn() },
  },
}));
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
const visible = ['arabic.png', 'body.png', 'cover.png', 'old-version.png', 'shared.png'];
const settings = ['arabic-social.png', 'brochure.pdf', 'favicon.svg', 'logo.svg', 'manual.pdf', 'site-social.png'];
const leftOut = ['api-reference.png', 'french-social.png', 'group.svg', 'hidden-cover.png', 'hidden.png', 'switched-off-language.png'];
const stored = [...visible, 'encoded.png', ...settings, ...leftOut, ...unpublished];

const exportFiles = async (...formats: ExportFormat[]): Promise<Record<string, string[]>> => {
  mocks.find.mockResolvedValue({
    id: 'export-1',
    projectId: 'site-1',
    status: 'PENDING',
    createdById: null,
    attempts: 0,
    formats,
    snapshot: {
      snapshot,
      assets: stored.map((name) => ({ key: key(name), url: url(name), contentType: 'image/png', size: 3 })),
      deploymentVersion: 1,
    },
  });
  await handleExportJobs({
    id: 'queue-1',
    name: 'render-export',
    data: { exportJobId: 'export-1' },
    attemptsMade: 0,
    opts: { attempts: 1 },
  } as Parameters<typeof handleExportJobs>[0]);
  return Object.fromEntries(
    mocks.put.mock.calls.map(([storageKey, bytes]: [string, Uint8Array]) => [
      storageKey.split('/').at(-1),
      Object.keys(unzipSync(bytes))
        .filter((name) => name.startsWith('assets/'))
        .map((name) => name.slice('assets/'.length))
        .sort(),
    ]),
  );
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

it('keeps the files of hidden pages in a Markdown export, which keeps those pages', async () => {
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
