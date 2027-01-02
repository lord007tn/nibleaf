import { Prisma, prisma } from '@nibleaf/database';
import { folderDocumentLink } from '@nibleaf/shared/folder-links';
import { folderLinkFlags, folderLinkSource, folderLinkSources } from '@nibleaf/shared/git-folder-links';
import { PAGE_REVISION_MAX_BYTES } from '@nibleaf/shared/page-history';
import { oversizedPageContent } from '@nibleaf/shared/page-limits';
import {
  normalizeRedirectPath,
  type RedirectPair,
  snapshotRedirectOptions,
  summarizeRedirectIssues,
  validateRedirectGraph,
  validateSnapshotRedirects,
} from '@nibleaf/shared/redirects';
import { buildSnapshot, type SiteSnapshot } from '@nibleaf/shared/site';
import { AppError, notFound } from '@/errors';
import { preparePageLinks } from './rewrite-page-links';
import { sourceFingerprint, textFingerprint } from './translation-fingerprint';

/** Parsing happens before entering the structural transaction. */
export const prepareAddressLinks = async (projectId: string, override?: { id: string; content?: string }) => {
  const pages = await prisma.page.findMany({ where: { projectId }, select: { id: true, content: true, updatedAt: true } });
  return new Map(
    pages.map((page) => [
      page.id,
      {
        content: page.content,
        updatedAt: page.updatedAt,
        links: preparePageLinks(override?.id === page.id && override.content !== undefined ? override.content : page.content),
      },
    ]),
  );
};
type PreparedAddressLinks = Awaited<ReturnType<typeof prepareAddressLinks>>;

const addressLinkRace = () =>
  new AppError({
    code: 'page:address_conflict',
    message: 'Pages changed while links were prepared. Try the address change again.',
    details: { reason: 'address_raced' },
  });

export const assertAddressLinkRevisions = async (projectId: string, prepared: PreparedAddressLinks, tx: Prisma.TransactionClient) => {
  const pages = await tx.page.findMany({ where: { projectId }, select: { id: true, content: true, updatedAt: true } });
  if (
    pages.length !== prepared.size ||
    pages.some((page) => {
      const base = prepared.get(page.id);
      return !base || base.updatedAt.getTime() !== page.updatedAt.getTime() || base.content !== page.content;
    })
  )
    throw addressLinkRace();
};

const redirectFailure = (issues: import('@nibleaf/shared/redirects').RedirectValidationIssue[]) =>
  new AppError({ code: 'page:redirect_invalid', message: summarizeRedirectIssues(issues), details: { issues } });

export interface PagePathChange {
  id: string;
  branchId: string;
  languageId: string;
  oldLanguageId?: string;
  old: string;
  path: string;
}

const loadAddressContext = async (projectId: string, db: Prisma.TransactionClient, changes: PagePathChange[] = []) => {
  const project = await db.project.findUnique({
    where: { id: projectId },
    include: {
      ...folderLinkSources,
      languages: { orderBy: { position: 'asc' } },
      branches: { where: { importStagingAt: null }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }] },
    },
  });
  if (!project) throw notFound('project', { id: projectId });
  const pages = await db.page.findMany({
    where: { projectId, branch: { importStagingAt: null } },
    include: { ...folderLinkSource, language: { select: { code: true } } },
  });
  // Paths have already been updated in the transaction. Interpret the stored
  // Markdown against the addresses that matched the Git files before the move.
  const previous = new Map(changes.map((change) => [change.id, change.old]));
  const flags = folderLinkFlags(
    project,
    pages.map((page) => ({ ...page, path: previous.get(page.id) ?? page.path })),
  );
  const snapshot = buildSnapshot(
    project,
    pages.map(({ language, createdAt, updatedAt, ...page }) => ({
      ...page,
      ...flags(page),
      languageCode: language.code,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    })),
    new Date().toISOString(),
  );
  return { project, pages, snapshot };
};

const addressMappings = (snapshot: SiteSnapshot, languagesInput: { id: string; code: string; isDefault: boolean }[], changes: PagePathChange[]) => {
  const versions = new Map(snapshot.project.versions.map((version) => [version.id, version]));
  const languages = new Map(languagesInput.map((language) => [language.id, language]));
  const mappings = changes.flatMap((change) => {
    const version = versions.get(change.branchId);
    const language = languages.get(change.oldLanguageId ?? change.languageId);
    const targetLanguage = languages.get(change.languageId);
    if (!version || !language || !targetLanguage) return [];
    const prefix = version.isDefault ? '' : `${version.slug}/`;
    return [
      {
        ...change,
        from: normalizeRedirectPath(`${prefix}${change.old}`),
        to: normalizeRedirectPath(`${prefix}${change.path}`),
        language,
        targetLanguage,
      },
    ];
  });
  const options = snapshotRedirectOptions(snapshot);
  const occupied = new Set([...(options.routes ?? []).map((route) => route.path), ...(options.reservedPaths ?? [])]);
  const defaultCode = options.defaultLanguage;
  const rewriteHref = (href: string, languageCode: string, branchId?: string): string => {
    if (!href.startsWith('/') || href.startsWith('//')) return href;
    const split = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(href);
    if (!split) return href;
    let query = split[2] ?? '';
    const explicitLanguage = new URLSearchParams(query).get('lang');
    let path: string;
    try {
      path = normalizeRedirectPath(split[1] ?? '');
    } catch {
      return href;
    }
    let mapping = mappings.find(
      (entry) => entry.from === path && entry.language.code === (explicitLanguage ?? languageCode) && (!branchId || entry.branchId === branchId),
    );
    let destination = mapping?.to;
    // The reader adds the current version to root-relative Markdown links.
    if (!mapping && branchId) {
      mapping = mappings.find(
        (entry) => entry.old === path && entry.branchId === branchId && entry.language.code === (explicitLanguage ?? languageCode),
      );
      destination = mapping?.path;
    }
    // Retain explicitly authored locale prefixes, without mistaking a real page
    // named after a language for a language prefix.
    if (!mapping && branchId && !occupied.has(path)) {
      mapping = mappings.find((entry) => entry.branchId === branchId && `${entry.language.code}/${entry.from}` === path);
      destination = mapping ? `${mapping.targetLanguage.code}/${mapping.to}` : undefined;
      if (!mapping) {
        mapping = mappings.find((entry) => entry.branchId === branchId && `${entry.language.code}/${entry.old}` === path);
        destination = mapping ? `${mapping.targetLanguage.code}/${mapping.path}` : undefined;
      }
    }
    if (!mapping) return href;
    if (mapping.language.code !== mapping.targetLanguage.code) {
      const params = new URLSearchParams(query);
      if (mapping.targetLanguage.isDefault) params.delete('lang');
      else params.set('lang', mapping.targetLanguage.code);
      query = params.size ? `?${params}` : '';
    }
    return `/${destination}${query}${split[3] ?? ''}`;
  };

  const folderLinks = new Map(snapshot.pages.map((page) => [page.id, page.folderLinks]));
  return { mappings, options, occupied, defaultCode, rewriteHref, languages, folderLinks, project: snapshot.project };
};

const rewriteAddressDocument = (
  page: { id: string; path: string; branchId: string; languageId: string },
  changes: PagePathChange[],
  context: ReturnType<typeof addressMappings>,
  links: ReturnType<typeof preparePageLinks>,
) => {
  const { languages, rewriteHref } = context;
  const previousLanguageId = changes.find((change) => change.id === page.id)?.oldLanguageId;
  const sourceLanguage = languages.get(previousLanguageId ?? page.languageId)?.code ?? '';
  const oldPath = changes.find((change) => change.id === page.id)?.old ?? page.path;
  return links.rewrite((href) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/i.test(href)) return href;
    if (href.startsWith('/')) return rewriteHref(href, sourceLanguage, page.branchId);
    if (href.includes('\\')) return href;
    const flag = context.folderLinks.get(page.id);
    const file = folderDocumentLink(href, oldPath, flag, context.project);
    if (file) {
      const destination = rewriteHref(file.href, sourceLanguage, page.branchId);
      return folderDocumentLink(href, page.path, flag, context.project)?.href === destination ? href : destination;
    }
    const absolute = new URL(href, `https://nibleaf.invalid/${oldPath}`);
    if (absolute.origin !== 'https://nibleaf.invalid') return href;
    const resolved = `${absolute.pathname}${absolute.search}${absolute.hash}`;
    const rewritten = rewriteHref(resolved, sourceLanguage, page.branchId);
    return rewritten !== resolved || oldPath !== page.path ? rewritten : href;
  });
};

/** Parse outside locks and retain a revision baseline for every document in the affected branches. */
export const prepareReorderAddressLinks = async (projectId: string, changes: PagePathChange[]) => {
  const { project, pages, snapshot } = await loadAddressContext(projectId, prisma);
  const nextSnapshot = {
    ...snapshot,
    pages: snapshot.pages.map((page) => {
      const change = changes.find((entry) => entry.id === page.id);
      return change
        ? {
            ...page,
            path: change.path,
            languageCode: project.languages.find((language) => language.id === change.languageId)?.code ?? page.languageCode,
          }
        : page;
    }),
  };
  const context = addressMappings(nextSnapshot, project.languages, changes);
  const prepared: PreparedAddressLinks = new Map();
  const revisions = new Map<string, Date>();
  for (const page of pages) {
    if (!changes.some((change) => change.branchId === page.branchId)) continue;
    revisions.set(page.id, page.updatedAt);
    const links = preparePageLinks(page.content);
    const path = changes.find((change) => change.id === page.id)?.path ?? page.path;
    if (!rewriteAddressDocument({ ...page, path }, changes, context, links).linksUpdated) continue;
    prepared.set(page.id, { content: page.content, updatedAt: page.updatedAt, links });
  }
  return {
    documents: prepared,
    assertRevisions: async (tx: Prisma.TransactionClient) => {
      const current = await tx.page.findMany({
        where: { projectId, id: { in: [...revisions.keys()] } },
        select: { id: true, updatedAt: true },
      });
      if (current.length !== revisions.size) throw addressLinkRace();
      const changedIds = current.filter((page) => page.updatedAt.getTime() !== revisions.get(page.id)?.getTime()).map((page) => page.id);
      if (!changedIds.length) return;
      const changed = await tx.page.findMany({
        where: { projectId, id: { in: changedIds } },
        select: { id: true, path: true, branchId: true, languageId: true, content: true },
      });
      if (changed.length !== changedIds.length) throw addressLinkRace();
      for (const page of changed) {
        const path = changes.find((change) => change.id === page.id)?.path ?? page.path;
        const result = rewriteAddressDocument({ ...page, path }, changes, context, preparePageLinks(page.content));
        // A fresh preparation must replace any stale patch or newly relevant link.
        if (prepared.has(page.id) || result.linksUpdated) throw addressLinkRace();
      }
    },
  };
};

/** Called with the project and page locks held, after recomputing draft paths. */
export const preservePageAddresses = async (
  projectId: string,
  changes: PagePathChange[],
  tx: Prisma.TransactionClient,
  prepared: PreparedAddressLinks,
) => {
  const counts = { redirectsAdded: 0, linksUpdated: 0, documentsSkipped: 0 };
  if (changes.length === 0) return counts;
  const { project, pages, snapshot } = await loadAddressContext(projectId, tx, changes);
  const latest = await tx.deployment.findFirst({ where: { projectId, status: 'READY' }, orderBy: { version: 'desc' } });
  const live = latest?.snapshot as unknown as SiteSnapshot | null;
  const context = addressMappings(snapshot, project.languages, changes);
  const { mappings, options, occupied, defaultCode, rewriteHref } = context;
  const raw = snapshot.project.config?.redirects;
  // Use the shared validator to reject malformed existing rows without losing them.
  const existingValidation = validateSnapshotRedirects({
    ...snapshot,
    project: { ...snapshot.project, config: { redirects: raw === undefined ? [] : raw } },
  });
  const malformed = existingValidation.issues.filter((issue) => issue.code.startsWith('malformed'));
  if (malformed.length) throw redirectFailure(malformed);
  const existing = (raw ?? []) as RedirectPair[];
  const graph = validateRedirectGraph(existing);
  if (graph.issues.length) throw redirectFailure(graph.issues);
  const destinations = new Set(mappings.map((mapping) => mapping.to));
  const refuseUserRule = (rule: RedirectPair) => {
    throw new AppError({
      code: 'page:address_conflict',
      message: `The user redirect ${rule.from} → ${rule.to} conflicts with this address change. Edit or remove it in Settings → Redirects.`,
      details: { reason: 'user_redirect_conflict', from: rule.from, to: rule.to },
    });
  };
  for (const rule of graph.redirects) if (destinations.has(normalizeRedirectPath(rule.from)) && rule.generated !== true) refuseUserRule(rule);
  const redirects = graph.redirects
    .filter((redirect) => !destinations.has(normalizeRedirectPath(redirect.from)))
    .map((redirect) => ({ ...redirect, to: rewriteHref(redirect.to, defaultCode ?? '') }));
  const candidates: RedirectPair[] = [];
  for (const mapping of mappings) {
    const wasLive = live?.pages.some(
      (page) =>
        page.versionId === mapping.branchId &&
        page.languageCode === mapping.language.code &&
        page.path === mapping.old &&
        !page.hidden &&
        live.project.languages.some((language) => language.code === page.languageCode && (language.isDefault || language.enabled !== false)),
    );
    if (
      !wasLive ||
      occupied.has(mapping.from) ||
      !options.routes?.some((route) => route.path === mapping.to && route.languageCode === mapping.targetLanguage.code)
    )
      continue;
    const liveLanguages = new Set(
      live?.pages
        .filter(
          (page) =>
            page.versionId === mapping.branchId &&
            page.path === mapping.old &&
            !page.hidden &&
            live.project.languages.some((language) => language.code === page.languageCode && (language.isDefault || language.enabled !== false)),
        )
        .map((page) => page.languageCode),
    );
    if (liveLanguages.size > 1)
      throw new AppError({
        code: 'page:address_conflict',
        message: `Published languages share /${mapping.from}. A global redirect cannot safely select their destinations. Give these pages distinct addresses.`,
        details: { reason: 'locale_redirect_conflict', from: `/${mapping.from}`, languages: [...liveLanguages] },
      });
    const to = `/${mapping.to}${mapping.targetLanguage.isDefault ? '' : `?lang=${encodeURIComponent(mapping.targetLanguage.code)}`}`;
    const conflicting = candidates.find((rule) => rule.from === `/${mapping.from}` && rule.to !== to);
    if (conflicting)
      throw new AppError({
        code: 'page:address_conflict',
        message: `Languages need different redirects from /${mapping.from}. Use distinct source addresses or move one language at a time.`,
        details: { reason: 'locale_redirect_conflict', from: `/${mapping.from}`, destinations: [conflicting.to, to] },
      });
    candidates.push({ from: `/${mapping.from}`, to, generated: true });
  }
  for (const candidate of candidates) {
    const mappingFrom = normalizeRedirectPath(candidate.from);
    const previous = redirects.findIndex((redirect) => normalizeRedirectPath(redirect.from) === mappingFrom);
    if (previous >= 0) {
      const rule = redirects[previous];
      if (rule && rule.generated !== true) refuseUserRule(rule);
      redirects.splice(previous, 1);
    } else counts.redirectsAdded++;
    redirects.push(candidate);
  }
  if (JSON.stringify(redirects) !== JSON.stringify(existing)) {
    const validation = validateSnapshotRedirects({
      ...snapshot,
      project: { ...snapshot.project, config: { ...snapshot.project.config, redirects } },
    });
    if (validation.issues.length) throw redirectFailure(validation.issues);
    await tx.project.update({
      where: { id: projectId },
      data: { config: { ...(project.config as Prisma.JsonObject), redirects: validation.redirects.map((rule) => ({ ...rule })) } },
    });
  }
  const patches: { id: string; content: string; updatedAt: string }[] = [];
  for (const page of pages) {
    if (!changes.some((change) => change.branchId === page.branchId)) continue;
    const document = prepared.get(page.id);
    if (!document?.links) continue;
    const result = rewriteAddressDocument(page, changes, context, document.links);
    counts.documentsSkipped += result.documentsSkipped;
    if (!result.linksUpdated) continue;
    // Rewritten links must not grow a page past the size cap (the shared rule,
    // against the body read under the page locks). That page keeps its links
    // and is reported as skipped; the address change itself goes ahead.
    if (oversizedPageContent(result.content, page.content) !== null) {
      counts.documentsSkipped++;
      continue;
    }
    patches.push({ id: page.id, content: result.content, updatedAt: new Date(Math.max(Date.now(), page.updatedAt.getTime() + 1)).toISOString() });
    counts.linksUpdated += result.linksUpdated;
  }
  if (patches.length) {
    // A rewritten link is not a change to translate: a translation that matched
    // this page's text just before follows it to the new text, and one that was
    // already out of date stays so. Both updates read the rows as they were
    // before this statement; only the page rows are counted.
    const updated = await tx.$executeRaw`
      WITH patch AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(patches)}::jsonb) AS patch(id text, content text, "updatedAt" timestamp)
      ), carried AS (
        UPDATE "page_translation_review" AS r
        SET "sourceHash" = ${textFingerprint(Prisma.sql`s."title"`, Prisma.sql`s."description"`, Prisma.sql`patch.content`)},
          "sourceContent" = CASE WHEN octet_length(patch.content) <= ${PAGE_REVISION_MAX_BYTES} THEN patch.content END
        FROM "page" s JOIN patch ON patch.id = s.id
        WHERE r."sourcePageId" = s.id AND r."projectId" = ${projectId} AND s."projectId" = ${projectId} AND r."sourceHash" = ${sourceFingerprint()}
      )
      UPDATE "page" AS p SET content = patch.content, "updatedAt" = patch."updatedAt"
      FROM patch
      WHERE p.id = patch.id AND p."projectId" = ${projectId}`;
    if (updated !== patches.length) throw new AppError({ code: 'page:address_conflict', details: { reason: 'address_raced' } });
  }
  return counts;
};
