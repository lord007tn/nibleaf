import { Button } from '@nibleaf/design-system/components/ui/button';
import { Callout } from '@nibleaf/design-system/components/ui/callout';
import { DataList, DataListItem } from '@nibleaf/design-system/components/ui/data-list';
import { SettingsSection } from '@nibleaf/design-system/components/ui/settings-section';
import { StatusBadge } from '@nibleaf/design-system/components/ui/status-badge';
import { useT } from '@nibleaf/i18n/react';
import type { TranslationOverview } from '@nibleaf/shared/translation-freshness';
import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { Language } from '@/hooks/api';
import { useFormatters } from '@/lib/format';
import { languageDir } from '../model/languages';

const PAGE_SIZE = 25;

/**
 * The translations that are out of date, then the ones never reviewed; each row
 * opens its page. Absent until there is one; it is last, so it moves nothing.
 */
export function TranslationReviewList({
  projectId,
  languages,
  query,
}: {
  projectId: string;
  languages: Language[];
  query: { data?: TranslationOverview; isError: boolean; isFetching: boolean; refetch: () => unknown };
}) {
  const t = useT();
  const { number } = useFormatters();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const { data } = query;
  if (query.isError && !data) {
    return (
      <SettingsSection chrome="plain" title={t('settings.languages.toReview')}>
        <Callout
          action={
            <Button loading={query.isFetching} onClick={() => void query.refetch()} size="sm" type="button" variant="outline">
              {t('error.tryAgain')}
            </Button>
          }
          tone="danger"
        >
          {t('error.unexpected')}
        </Callout>
      </SettingsSection>
    );
  }
  if (!data || data.items.length === 0) return null;
  const byId = new Map(languages.map((language) => [language.id, language]));
  // With one translated language, naming it on every row says nothing.
  const namesLanguage = data.languages.length > 1;
  const more = data.items.length > limit;
  return (
    <SettingsSection
      footer={
        more ? (
          <Button onClick={() => setLimit(limit + PAGE_SIZE)} size="sm" type="button" variant="outline">
            {t('settings.languages.showMore')}
          </Button>
        ) : data.total > data.items.length ? (
          <p>{t('settings.languages.toReview.shown', { shown: number(data.items.length), total: number(data.total) })}</p>
        ) : undefined
      }
      title={t('settings.languages.toReview')}
    >
      <DataList aria-label={t('settings.languages.toReview')}>
        {data.items.slice(0, limit).map((item) => {
          const pageLanguage = byId.get(item.languageId);
          const language = namesLanguage ? pageLanguage : undefined;
          return (
            <DataListItem
              badges={item.state === 'outdated' ? <StatusBadge tone="warning">{t('editor.translation.outdated')}</StatusBadge> : null}
              className="relative hover:bg-muted/50 has-[a:focus-visible]:bg-muted/50"
              data-page-id={item.pageId}
              key={item.pageId}
              meta={
                language ? (
                  <span dir={languageDir(language)} lang={language.code}>
                    {language.label}
                  </span>
                ) : null
              }
              title={
                <Link
                  className="outline-none after:absolute after:inset-0 after:content-['']"
                  dir="auto"
                  lang={pageLanguage?.code}
                  params={{ projectId }}
                  search={{ page: item.pageId }}
                  to="/app/projects/$projectId/editor"
                >
                  {item.title}
                </Link>
              }
              trailing={<ChevronRight aria-hidden className="size-4 text-muted-foreground rtl:rotate-180" />}
            />
          );
        })}
      </DataList>
    </SettingsSection>
  );
}
