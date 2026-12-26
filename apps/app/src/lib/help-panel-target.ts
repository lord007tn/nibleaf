import { matchSection } from '@nibleaf/shared/section-match';
import type { QueryClient } from '@tanstack/react-query';
import { redirect } from '@tanstack/react-router';
import { sitePageQueryOptions } from '@/hooks/api/site-query-options';
import type { SitePage } from '@/hooks/api/types';
import { isPublicReaderSite } from '@/lib/reader-site-access';
import { siteHref, siteLanguageParam } from '@/lib/site-paths';

/**
 * Where a help panel should go instead of the page it was sent to, or null to
 * stay. A product links one address in every language, so the page may have
 * another address in the reader's language, and its sections other ids there.
 * Only the panel loads this.
 */
async function helpPanelTarget({
  projectId,
  page,
  language,
  section,
  queryClient,
}: {
  projectId: string;
  page: SitePage;
  /** The language the address asks for; undefined for the default one. */
  language?: string;
  /** The section id the product named, in the language it was written for. */
  section?: string;
  queryClient: QueryClient;
}): Promise<string | null> {
  const defaultLanguage = page.languages.find((item) => item.isDefault);
  const version = page.versions.find((item) => item.slug === page.activeVersion && !item.isDefault)?.slug;
  const hrefOf = (path: string, code?: string) =>
    siteHref(projectId, path, { lang: siteLanguageParam(code, defaultLanguage?.code), version, languages: page.languages });

  if (language && language !== page.activeLanguage) {
    const translated = page.languages.find((item) => item.code === language)?.path;
    if (translated) {
      const search = new URLSearchParams({ embed: 'panel', ...(section ? { section } : {}) });
      return `${hrefOf(translated, language)}?${search}`;
    }
  }
  if (!section || page.page.headings.some((heading) => heading.id === section)) return null;
  if (!defaultLanguage?.path || defaultLanguage.code === page.activeLanguage) return null;
  const sourcePath = [version, defaultLanguage.path].filter(Boolean).join('/');
  const source = await queryClient
    .query(sitePageQueryOptions(projectId, sourcePath, defaultLanguage.code, sourcePath.split('/')[0], { fresh: isPublicReaderSite(projectId) }))
    .catch(() => null);
  const id = source ? matchSection(source.page.headings, page.page.headings, section) : null;
  return id ? `${hrefOf(page.page.path, page.activeLanguage)}?embed=panel#${encodeURIComponent(id)}` : null;
}

/** Sends the panel there, when it is somewhere else. */
export async function redirectToHelpPanelTarget(input: Parameters<typeof helpPanelTarget>[0]): Promise<void> {
  const href = await helpPanelTarget(input);
  if (href) throw redirect({ href, statusCode: 302, replace: true });
}
