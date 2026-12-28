import type { Prisma } from '@nibleaf/database';
import { type Locale, resolveLocale } from '@nibleaf/i18n/locales';
import { newsite_productdocs } from '@nibleaf/i18n/messages/newsite_productdocs';
// One module per message: the full catalog index is thousands of modules,
// too heavy for everything that imports site creation (route guards included).
import { newsite_starter_faq_content } from '@nibleaf/i18n/messages/newsite_starter_faq_content';
import { newsite_starter_faq_title } from '@nibleaf/i18n/messages/newsite_starter_faq_title';
import { newsite_starter_firstguide_content } from '@nibleaf/i18n/messages/newsite_starter_firstguide_content';
import { newsite_starter_firstguide_title } from '@nibleaf/i18n/messages/newsite_starter_firstguide_title';
import { newsite_starter_gettingstarted_content } from '@nibleaf/i18n/messages/newsite_starter_gettingstarted_content';
import { newsite_starter_gettingstarted_title } from '@nibleaf/i18n/messages/newsite_starter_gettingstarted_title';
import { newsite_starter_guides_content } from '@nibleaf/i18n/messages/newsite_starter_guides_content';
import { newsite_starter_guides_title } from '@nibleaf/i18n/messages/newsite_starter_guides_title';
import { newsite_starter_welcome_content } from '@nibleaf/i18n/messages/newsite_starter_welcome_content';
import { newsite_starter_welcome_title } from '@nibleaf/i18n/messages/newsite_starter_welcome_title';
import { LANGUAGE_CATALOG } from '@nibleaf/shared/languages';
import { starterBodyHash } from './starter-body.server';

export function starterSite(requested?: string) {
  const locale = resolveLocale(requested) ?? 'en';
  const language = LANGUAGE_CATALOG.find((entry) => entry.code === (locale === 'zh-CN' ? 'zh' : locale));
  if (!language || locale === 'en') {
    return {
      name: 'Documentation',
      description: 'Your first documentation site.',
      language: { code: 'en', label: 'English', direction: 'LTR' as const },
    };
  }
  return {
    name: newsite_productdocs(undefined, { locale }),
    description: null,
    language: { code: language.code, label: language.native, direction: language.rtl ? ('RTL' as const) : ('LTR' as const) },
  };
}

export const starterWelcome = (locale: Locale) => ({
  slug: 'welcome',
  title: newsite_starter_welcome_title(undefined, { locale }),
  content: newsite_starter_welcome_content(undefined, { locale }),
});

/** Draft pages share the new site's transaction, language and default branch. */
export async function createStarterPages(
  tx: Prisma.TransactionClient,
  projectId: string,
  branchId: string,
  languageId: string,
  code: string,
  starter: 'blank' | 'help-center' | 'product-docs',
) {
  const options = { locale: resolveLocale(code) ?? 'en' } as const;
  const welcome = starterWelcome(options.locale);
  const gettingStarted = {
    slug: 'getting-started',
    title: newsite_starter_gettingstarted_title(undefined, options),
    content: newsite_starter_gettingstarted_content(undefined, options),
  };
  const guides = {
    slug: 'guides',
    title: newsite_starter_guides_title(undefined, options),
    content: newsite_starter_guides_content(undefined, options),
  };
  const firstGuide = {
    slug: 'first-guide',
    title: newsite_starter_firstguide_title(undefined, options),
    content: newsite_starter_firstguide_content(undefined, options),
  };
  const faq = { slug: 'faq', title: newsite_starter_faq_title(undefined, options), content: newsite_starter_faq_content(undefined, options) };
  const pages =
    starter === 'blank' ? [welcome] : starter === 'help-center' ? [welcome, gettingStarted, faq] : [welcome, gettingStarted, guides, firstGuide];
  let firstPageId = '';
  let guidesId: string | null = null;
  for (const [position, page] of pages.entries()) {
    const parentId: string | null = page === firstGuide ? guidesId : null;
    const created: { id: string } = await tx.page.create({
      data: {
        projectId,
        branchId,
        languageId,
        ...page,
        parentId,
        path: parentId ? `guides/${page.slug}` : page.slug,
        position: parentId ? 0 : position,
      },
      select: { id: true },
    });
    if (position === 0) firstPageId = created.id;
    if (page === guides) guidesId = created.id;
  }
  await tx.projectStarterBaseline.createMany({
    data: pages.map((page) => ({ projectId, bodyHash: starterBodyHash(page.content), starterKey: `${options.locale}/${page.slug}` })),
    skipDuplicates: true,
  });
  return firstPageId;
}
