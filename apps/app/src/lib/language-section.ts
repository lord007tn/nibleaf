import { siteT } from '@nibleaf/i18n/site';
import { matchSection } from '@nibleaf/shared/section-match';
import type { PathLanguage } from '@nibleaf/shared/site-language';
import { parseSiteLanguagePath } from '@nibleaf/shared/site-language-prefix';
import type { AnyRouter } from '@tanstack/react-router';
import { announce } from '@/components/site/reader-content-controls';
import { selectActiveHeading } from '@/components/site/toc';
import { sitePageQueryOptions } from '@/hooks/api/site-query-options';
import type { SitePage } from '@/hooks/api/types';
import { isPublicReaderSite } from '@/lib/reader-site-access';
import { safeDecode, siteRoutePath } from '@/lib/site-paths';

/*
 * Switching language on a page keeps the reader's section (#966). Loaded when a
 * reader picks a language, so it adds nothing to a page's first load.
 */

/** A slower answer isn't worth waiting for: the page opens at the top, behind the router's own skeleton. */
const TARGET_BUDGET_MS = 4000;
/** How long the switch may take before the reader is told it is loading. */
const BUSY_AFTER_MS = 400;
/** The menu or drawer animates out; past this, open the page anyway. */
const POPUP_BUDGET_MS = 500;
const POPUPS = '[data-slot="dropdown-menu-content"], [data-slot="select-content"], [data-site-drawer]';

/**
 * The heading of the section being read, as the outline highlights it: the last
 * one above a quarter of the viewport. A heading the address names wins while it
 * is on screen, because one near the end of a page can't scroll that far up.
 * Null in the page's introduction. Headings that aren't rendered (in a closed
 * tab, say) are skipped.
 */
export function currentSection(headings: readonly { id: string }[]): string | null {
  const measured = headings.flatMap(({ id }) => {
    const element = document.getElementById(id);
    return element && element.getClientRects().length > 0 ? [{ id, top: element.getBoundingClientRect().top }] : [];
  });
  const linked = measured.find(({ id }) => id === safeDecode(window.location.hash.slice(1)));
  if (linked && linked.top >= 0 && linked.top < window.innerHeight) return linked.id;
  const threshold = window.innerHeight * 0.25;
  if (!measured[0] || measured[0].top > threshold) return null;
  // While a menu or the drawer is open the body can be the scroller (Base UI's scroll lock).
  const { body, documentElement } = document;
  const scrollTop = Math.max(window.scrollY, body.scrollTop);
  const atEnd = scrollTop > 0 && scrollTop + window.innerHeight >= Math.max(documentElement.scrollHeight, body.scrollHeight) - 2;
  return selectActiveHeading(measured, threshold, atEnd);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The open menu or drawer hands focus back to its button as it goes. Opening
 * the page before then would leave focus there instead of on the section. */
async function popupsClosed(): Promise<void> {
  const deadline = performance.now() + POPUP_BUDGET_MS;
  while (document.querySelector(POPUPS) && performance.now() < deadline) await wait(16);
  await wait(16);
}

/**
 * Open `href`, the current page in another language, at the section being read.
 * The page is loaded first, through the same access-checked query as its route
 * (which then reuses it on a public site), so there is one navigation and the
 * address names the section. Any doubt opens the top: a failed or slow load, an
 * outline that differs, the introduction.
 */
export async function openLanguageAtSection({
  router,
  projectId,
  href,
  language,
  languages,
  readerLanguage,
  isLatest,
  setBusy,
}: {
  router: AnyRouter;
  projectId: string;
  href: string;
  /** The language to load, or undefined for the site's default. */
  language?: string;
  languages: readonly PathLanguage[];
  readerLanguage?: string;
  /** False once the reader picks another language. */
  isLatest: () => boolean;
  setBusy: (busy: boolean) => void;
}): Promise<void> {
  const openPage = () => {
    const { pathname, searchStr } = router.state.location;
    return pathname + searchStr;
  };
  const startedOn = openPage();
  const headings = (router.state.matches.at(-1)?.loaderData as { page?: SitePage } | undefined)?.page?.page.headings ?? [];
  const section = currentSection(headings);

  const targetSection = async (): Promise<string | null> => {
    if (!section) return null;
    const { path } = parseSiteLanguagePath(safeDecode(siteRoutePath(new URL(href, window.location.origin).pathname)), languages);
    const version = path.split('/')[0] || undefined;
    const target = await router.options.context.queryClient.query(
      sitePageQueryOptions(projectId, path, language, version, { fresh: isPublicReaderSite(projectId) }),
    );
    return matchSection(headings, target.page.headings, section);
  };

  const busy = setTimeout(() => {
    if (!isLatest()) return;
    setBusy(true);
    announce(siteT(readerLanguage)('loading'));
  }, BUSY_AFTER_MS);
  const [id] = await Promise.all([
    // The navigation reports a page that can't be loaded; here it only means no section.
    Promise.race([targetSection().catch(() => null), wait(TARGET_BUDGET_MS).then(() => null)]),
    popupsClosed(),
  ]);
  clearTimeout(busy);
  if (!isLatest()) return;
  setBusy(false);
  // The reader went somewhere else while this was loading.
  if (openPage() !== startedOn) return;
  await router.navigate({ href: id ? `${href}#${id}` : href });
}
