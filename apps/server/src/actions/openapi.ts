import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { LookupFunction } from 'node:net';
import { type Prisma, prisma } from '@nibleaf/database';
import { logger } from '@nibleaf/logger';
import { readApiChanges, type StoredApiChanges, updateApiChanges } from '@nibleaf/shared/openapi-changes';
import type { GitConfig, OpenApiSourceInput, UpsertOpenApiBody } from '@nibleaf/validators';
import { bundle, type LoaderPlugin } from '@scalar/json-magic/bundle';
import { validate } from '@scalar/openapi-parser';
import got from 'got';
import { parseDocument } from 'yaml';
import { z } from 'zod';
import { badRequest, notFound } from '@/errors';
import { isPrivateIp } from '@/lib/client-ip';
import { readProjectGitSettings } from './project-settings-storage';
import { assertProjectInOrg } from './projects';

export const MAX_OPENAPI_BYTES = 5_000_000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_EXTERNAL_DOCUMENTS = 20;
/** Comparing two documents of the largest size and writing one takes a few seconds. */
const SAVE_TIMEOUT_MS = 30_000;

type OpenApiObject = Record<string, unknown>;

const sourceView = (row: { sourceType: 'UPLOAD' | 'URL' | 'REPOSITORY'; sourceUrl: string | null; sourcePath: string | null }) =>
  row.sourceType === 'URL'
    ? { type: 'url' as const, url: row.sourceUrl ?? '' }
    : row.sourceType === 'REPOSITORY'
      ? { type: 'repository' as const, path: row.sourcePath ?? '' }
      : { type: 'upload' as const };

export const publicOpenApiMetadata = (row: { title: string; path: string; contentHash: string; updatedAt: Date | string }) => ({
  title: row.title,
  path: row.path,
  contentHash: row.contentHash,
  updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt,
});

const openApiRecordView = (row: {
  title: string;
  path: string;
  sourceType: 'UPLOAD' | 'URL' | 'REPOSITORY';
  sourceUrl: string | null;
  sourcePath: string | null;
  contentHash: string;
  updatedAt: Date | string;
}) => ({ ...publicOpenApiMetadata(row), source: sourceView(row) });

const collectExternalRefs = (value: unknown, path = '$', refs: string[] = []): string[] => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectExternalRefs(item, `${path}[${index}]`, refs);
    });
    return refs;
  }
  const object = z.record(z.string(), z.unknown()).safeParse(value);
  if (!object.success) {
    return refs;
  }
  for (const [key, child] of Object.entries(object.data)) {
    const childPath = `${path}.${key}`;
    const reference = z.string().safeParse(child);
    if (key === '$ref' && reference.success && !reference.data.startsWith('#/')) {
      refs.push(`${childPath}: ${reference.data}`);
    } else {
      collectExternalRefs(child, childPath, refs);
    }
  }
  return refs;
};

/** Parse JSON/YAML with bounded aliases, require OpenAPI 3.x, securely bundle
 * public external references, then run Scalar's standards validator. */
export const parseAndValidateOpenApi = async (content: string, origin?: string): Promise<OpenApiObject> => {
  if (!content.trim()) {
    throw badRequest('The OpenAPI document is empty.');
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_OPENAPI_BYTES) {
    throw badRequest('The OpenAPI document is larger than 5 MB.');
  }

  const yaml = parseDocument(content, { uniqueKeys: true });
  if (yaml.errors.length > 0) {
    throw badRequest('The OpenAPI document is not valid JSON or YAML.', {
      errors: yaml.errors.slice(0, 10).map((error) => error.message),
    });
  }
  let parsed: unknown;
  try {
    parsed = yaml.toJS({ maxAliasCount: 20 }) as unknown;
  } catch (error) {
    throw badRequest('The OpenAPI document uses unsafe or excessively complex YAML aliases.', {
      errors: [error instanceof Error ? error.message : 'Could not expand YAML aliases.'],
    });
  }
  const object = z.record(z.string(), z.unknown()).safeParse(parsed);
  if (!object.success) {
    throw badRequest('The OpenAPI document must be an object.');
  }
  const document: OpenApiObject = object.data;
  const version = z
    .string()
    .regex(/^3\.\d+\.\d+(?:[-+].*)?$/)
    .safeParse(document.openapi);
  if (!version.success) {
    throw badRequest('Only OpenAPI 3.x documents are supported. Add an openapi field such as "3.1.0".');
  }

  const externalRefs = collectExternalRefs(document);
  let validatedDocument = document;
  if (externalRefs.length > 0) {
    let totalBytes = Buffer.byteLength(content, 'utf8');
    let referenceFailure: unknown;
    const fetchedUrls = new Set<string>();
    const unresolvedRefs: string[] = [];
    const publicReferenceLoader: LoaderPlugin = {
      type: 'loader',
      validate: (value) => /^https?:\/\//i.test(value),
      exec: async (url) => {
        if (!fetchedUrls.has(url)) {
          fetchedUrls.add(url);
          if (fetchedUrls.size > MAX_EXTERNAL_DOCUMENTS) {
            const error = badRequest(`The OpenAPI document references more than ${MAX_EXTERNAL_DOCUMENTS} external files.`);
            referenceFailure = error;
            return { ok: false };
          }
        }
        try {
          const referencedContent = await fetchPublicOpenApi(url, 'OpenAPI reference');
          totalBytes += Buffer.byteLength(referencedContent, 'utf8');
          if (totalBytes > MAX_OPENAPI_BYTES) {
            throw badRequest('The OpenAPI document and its external references are larger than 5 MB.');
          }
          const referencedYaml = parseDocument(referencedContent, { uniqueKeys: true });
          if (referencedYaml.errors.length > 0) {
            throw badRequest('An external OpenAPI reference is not valid JSON or YAML.', {
              errors: referencedYaml.errors.slice(0, 10).map((error) => error.message),
            });
          }
          let data: unknown;
          try {
            data = referencedYaml.toJS({ maxAliasCount: 20 }) as unknown;
          } catch (error) {
            throw badRequest('An external OpenAPI reference uses unsafe or excessively complex YAML aliases.', {
              errors: [error instanceof Error ? error.message : 'Could not expand YAML aliases.'],
            });
          }
          return { ok: true, data, raw: referencedContent };
        } catch (error) {
          referenceFailure = error;
          return { ok: false };
        }
      },
    };

    validatedDocument = (await bundle(document, {
      plugins: [publicReferenceLoader],
      treeShake: true,
      urlMap: false,
      depth: 12,
      ...(origin ? { origin } : {}),
      hooks: {
        onResolveError: (node) => unresolvedRefs.push(String(node.$ref ?? 'unknown reference')),
      },
    })) as OpenApiObject;

    if (referenceFailure) throw referenceFailure;
    const remainingRefs = collectExternalRefs(validatedDocument);
    if (unresolvedRefs.length > 0 || remainingRefs.length > 0) {
      throw badRequest(
        origin
          ? 'One or more external OpenAPI references could not be resolved from a public HTTP(S) location.'
          : 'Relative external references require a URL or repository source. Uploads may use absolute public HTTP(S) references.',
        { errors: [...unresolvedRefs, ...remainingRefs].slice(0, 10) },
      );
    }
  }

  const result = await validate(validatedDocument);
  if (!result.valid) {
    throw badRequest('The OpenAPI document failed validation.', {
      errors: result.errors.slice(0, 20).map((error) => ({
        path: Array.isArray(error.path) ? (error.path.length ? error.path.join('.') : '$') : typeof error.path === 'string' ? error.path : '$',
        message: error.message,
        ...(error.code ? { code: error.code } : {}),
      })),
    });
  }
  return validatedDocument;
};

/** Consume a response body incrementally so a missing or dishonest
 * Content-Length cannot make the server buffer an unbounded document. */
const readBoundedOpenApiBody = async (body: AsyncIterable<Uint8Array>) => {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > MAX_OPENAPI_BYTES) {
      throw badRequest('The OpenAPI document is larger than 5 MB.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total).toString('utf8');
};

export const readBoundedOpenApiResponse = async (response: Response) => {
  if (!response.body) return '';
  return readBoundedOpenApiBody(response.body);
};

type PinnedPublicUrl = {
  url: URL;
  address: string;
  family: 4 | 6;
};

/** Resolve once, reject every non-public answer, and retain one validated
 * address for the connection itself. The URL intentionally keeps its original
 * hostname so Undici still sends the correct Host header and TLS SNI. */
const normalizePublicUrl = async (value: string, label: string): Promise<PinnedPublicUrl> => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw badRequest(`Enter a valid ${label}.`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw badRequest(`${label} must use http(s).`);
  }
  if (url.username || url.password) {
    throw badRequest(`${label} must not include embedded credentials.`);
  }
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(url.hostname, { all: true, verbatim: true });
  } catch {
    throw badRequest(`${label} could not be resolved. Check the hostname and try again.`);
  }
  if (records.length === 0 || records.some((record) => (record.family !== 4 && record.family !== 6) || isPrivateIp(record.address))) {
    throw badRequest(`${label} must resolve only to public IP addresses.`);
  }
  const selected = records[0] as { address: string; family: 4 | 6 };
  return { url, address: selected.address, family: selected.family };
};

/** Bind Got's connection to the address that passed the public-network check.
 * This closes the DNS-rebinding gap while preserving Host and TLS SNI. */
const pinnedDnsLookup =
  ({ address, family }: PinnedPublicUrl): LookupFunction =>
  (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };

/** Fetch a public spec without credentials, following only a small number of
 *  revalidated public redirects. The response body is bounded before parsing. */
export const fetchPublicOpenApi = async (value: string, label = 'OpenAPI URL'): Promise<string> => {
  let current = await normalizePublicUrl(value, label);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    const request = got.stream(current.url, {
      headers: { Accept: 'application/json, application/yaml, text/yaml, text/plain', 'User-Agent': 'nibleaf-openapi' },
      followRedirect: false,
      retry: { limit: 0 },
      throwHttpErrors: false,
      timeout: { request: FETCH_TIMEOUT_MS },
      dnsLookup: pinnedDnsLookup(current),
    });
    let response: IncomingMessage;
    try {
      [response] = (await once(request, 'response')) as [IncomingMessage];
    } catch {
      request.destroy();
      throw badRequest(`Could not fetch the ${label.toLowerCase()}. Check that it is publicly reachable.`);
    }
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      const location = Array.isArray(response.headers.location) ? response.headers.location[0] : response.headers.location;
      if (!location || redirect === MAX_REDIRECTS) {
        request.destroy();
        throw badRequest(`The ${label.toLowerCase()} redirected too many times.`);
      }
      request.destroy();
      current = await normalizePublicUrl(new URL(location, current.url).toString(), label);
      continue;
    }
    if (status < 200 || status >= 300) {
      request.destroy();
      throw badRequest(`The ${label.toLowerCase()} returned HTTP ${status}.`);
    }
    const declaredHeader = Array.isArray(response.headers['content-length'])
      ? response.headers['content-length'][0]
      : response.headers['content-length'];
    const declared = Number(declaredHeader ?? '0');
    if (Number.isFinite(declared) && declared > MAX_OPENAPI_BYTES) {
      request.destroy();
      throw badRequest('The OpenAPI document is larger than 5 MB.');
    }
    return readBoundedOpenApiBody(request);
  }
  throw badRequest(`Could not fetch the ${label.toLowerCase()}.`);
};

const encodePath = (value: string): string => value.split('/').map(encodeURIComponent).join('/');

/** The repository this site is connected to, always by the site's own rows: sites
 * can share an organization. The Git page's connection comes first; the older
 * one-way import counts until someone disconnects it. */
const siteRepository = async (projectId: string): Promise<GitConfig> => {
  const connection = await prisma.gitConnection.findUnique({ where: { projectId }, select: { repository: true, baseBranch: true } });
  if (connection) return { provider: 'github', repo: connection.repository, branch: connection.baseBranch };
  const imported = (await readProjectGitSettings(projectId)) as GitConfig;
  return imported.connected === false ? {} : imported;
};

/** The file's public address. The connection's credential is never used, so a
 * private file can't end up on a public site. */
const repositorySpecUrl = async (projectId: string, filePath: string): Promise<string> => {
  const git = await siteRepository(projectId);
  const branch = git.branch?.trim() || 'main';
  const provider = git.provider ?? 'github';
  if (provider === 'github' && git.repo?.split('/').length === 2) {
    return `https://raw.githubusercontent.com/${encodePath(git.repo)}/${encodeURIComponent(branch)}/${encodePath(filePath)}`;
  }
  if (provider === 'gitlab' && git.repo?.includes('/')) {
    const { url: instance } = await normalizePublicUrl(git.instanceUrl?.trim() || 'https://gitlab.com', 'GitLab instance URL');
    instance.pathname = instance.pathname.replace(/\/+$/, '');
    const url = new URL(
      `${instance.toString().replace(/\/+$/, '')}/api/v4/projects/${encodeURIComponent(git.repo)}/repository/files/${encodeURIComponent(filePath)}/raw`,
    );
    url.searchParams.set('ref', branch);
    return url.toString();
  }
  throw badRequest('Repository-backed OpenAPI currently requires a configured public GitHub or GitLab repository.');
};

const sourceContent = async (projectId: string, source: OpenApiSourceInput): Promise<{ content: string; origin?: string }> => {
  if (source.type === 'upload') return { content: source.content };
  const origin = source.type === 'url' ? source.url : await repositorySpecUrl(projectId, source.path);
  return {
    content: await fetchPublicOpenApi(origin, source.type === 'url' ? 'OpenAPI URL' : 'repository OpenAPI file'),
    origin,
  };
};

export const getOpenApiDocument = async (organizationId: string, projectId: string) => {
  await assertProjectInOrg(organizationId, projectId);
  const row = await prisma.openApiDocument.findUnique({ where: { projectId } });
  return row ? openApiRecordView(row) : null;
};

/** The API names pages may still mention once `document` replaces `replaced`.
 *  It only advises, so a document that can't be compared is saved without it. */
const changesAfter = (
  projectId: string,
  replaced: { document: unknown; contentHash: string; changes?: unknown },
  document: OpenApiObject,
  contentHash: string,
): StoredApiChanges | null => {
  try {
    const previous = readApiChanges(replaced.changes, replaced.contentHash);
    return updateApiChanges({ before: replaced.document, after: document, contentHash, previous });
  } catch (error) {
    logger.warn({ err: error, projectId }, 'Could not compare the OpenAPI document with the one it replaces');
    return null;
  }
};

export const upsertOpenApiDocument = async (organizationId: string, projectId: string, body: UpsertOpenApiBody) => {
  await assertProjectInOrg(organizationId, projectId);
  if (['changelog', 'robots.txt', 'sitemap.xml', 'llms.txt', 'llms-full.txt'].includes(body.path)) {
    throw badRequest('That API Reference path is reserved by the published site.', { path: body.path });
  }
  // Every version counts, also one an import is filling: its pages move to main with their addresses.
  const collision = await prisma.page.findFirst({ where: { projectId, path: body.path }, select: { id: true } });
  if (collision) {
    throw badRequest('That API Reference path is already used by a documentation page.', { path: body.path });
  }
  const existing = body.source ? null : await prisma.openApiDocument.findUnique({ where: { projectId } });
  if (!(body.source || existing)) {
    throw badRequest('Choose an OpenAPI upload, URL, or repository file for the first save.');
  }
  const sourceDocument = body.source ? await sourceContent(projectId, body.source) : null;
  const document = sourceDocument
    ? await parseAndValidateOpenApi(sourceDocument.content, sourceDocument.origin)
    : (existing?.document as OpenApiObject);
  const contentHash = body.source ? createHash('sha256').update(JSON.stringify(document)).digest('hex') : (existing?.contentHash as string);
  const sourceType = body.source
    ? body.source.type === 'upload'
      ? 'UPLOAD'
      : body.source.type === 'url'
        ? 'URL'
        : 'REPOSITORY'
    : (existing?.sourceType as 'UPLOAD' | 'URL' | 'REPOSITORY');
  const sourceUrl = body.source ? (body.source.type === 'url' ? body.source.url : null) : (existing?.sourceUrl ?? null);
  const sourcePath = body.source ? (body.source.type === 'repository' ? body.source.path : null) : (existing?.sourcePath ?? null);
  const values = {
    title: body.title,
    path: body.path,
    sourceType,
    sourceUrl,
    sourcePath,
    document: document as Prisma.InputJsonValue,
    contentHash,
  };
  const row = await prisma.$transaction(
    async (tx) => {
      // Two saves at once each compare with what the other stored, so no removal is lost.
      await tx.$queryRaw`SELECT id FROM openapi_document WHERE "projectId" = ${projectId} FOR UPDATE`;
      const replaced = await tx.openApiDocument.findUnique({ where: { projectId } });
      const changes =
        body.source && replaced && replaced.contentHash !== contentHash ? changesAfter(projectId, replaced, document, contentHash) : null;
      const saved = await tx.openApiDocument.upsert({
        where: { projectId },
        create: { projectId, ...values },
        // Without a source only the name and address change, whatever document is stored by now.
        update: body.source
          ? { ...values, ...(changes ? { changes: changes as unknown as Prisma.InputJsonValue } : {}) }
          : { title: body.title, path: body.path },
      });
      // A name that comes back and is removed again is a new mention to look at.
      if (changes && replaced?.changes) {
        await tx.openApiMentionDismissal.deleteMany({ where: { projectId, changeKey: { notIn: changes.changes.map(({ key }) => key) } } });
      }
      return saved;
    },
    { timeout: SAVE_TIMEOUT_MS },
  );
  return openApiRecordView(row);
};

export const syncOpenApiDocument = async (organizationId: string, projectId: string) => {
  await assertProjectInOrg(organizationId, projectId);
  const existing = await prisma.openApiDocument.findUnique({ where: { projectId } });
  if (!existing) throw notFound('OpenAPI document', { projectId });
  if (existing.sourceType === 'UPLOAD') {
    throw badRequest('Uploaded OpenAPI documents cannot be synced. Upload a replacement file instead.');
  }
  const source: OpenApiSourceInput =
    existing.sourceType === 'URL' ? { type: 'url', url: existing.sourceUrl ?? '' } : { type: 'repository', path: existing.sourcePath ?? '' };
  return upsertOpenApiDocument(organizationId, projectId, { title: existing.title, path: existing.path, source });
};

export const deleteOpenApiDocument = async (organizationId: string, projectId: string) => {
  await assertProjectInOrg(organizationId, projectId);
  await prisma.openApiDocument.deleteMany({ where: { projectId } });
  return { projectId };
};
