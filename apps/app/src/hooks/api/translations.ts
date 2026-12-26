import type { PageTranslationStatus, TranslationChanges, TranslationOverview } from '@nibleaf/shared/translation-freshness';
import type { ReviewTranslationBody } from '@nibleaf/validators';
import { queryOptions, skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/services/api';
import { getData, mutateData } from './client-helpers';
import { queryKeys } from './query-keys';

// Every query here uses `staleTime: 0`: a save on the source page changes the
// answer for its translations, and someone may edit English and open Arabic
// within the default 30 seconds.

export const translationOverviewQueryOptions = (projectId: string) =>
  queryOptions({
    queryKey: queryKeys.translations.overview(projectId),
    queryFn: async () =>
      getData<TranslationOverview>(
        await api.app.projects[':projectId'].languages['translation-status'].$get({ param: { projectId } }),
        'translations to review',
      ),
    staleTime: 0,
  });

/** The site's translations that are out of date or not reviewed. */
export const useTranslationOverview = (projectId: string) => useQuery(translationOverviewQueryOptions(projectId));

const pageTranslationQueryOptions = (projectId: string, pageId: string | undefined) =>
  queryOptions({
    queryKey: queryKeys.translations.page(projectId, pageId ?? ''),
    queryFn: pageId
      ? async () =>
          getData<PageTranslationStatus>(
            await api.app.projects[':projectId'].pages[':id'].translation.$get({ param: { projectId, id: pageId } }),
            'translation status',
          )
      : skipToken,
    staleTime: 0,
  });

/** Whether a translated page still matches its source page. */
export const usePageTranslation = (projectId: string, pageId: string | undefined) => useQuery(pageTranslationQueryOptions(projectId, pageId));

const translationChangesQueryOptions = (projectId: string, pageId: string) =>
  queryOptions({
    queryKey: queryKeys.translations.changes(projectId, pageId),
    queryFn: async () =>
      getData<TranslationChanges>(
        await api.app.projects[':projectId'].pages[':id'].translation.changes.$get({ param: { projectId, id: pageId } }),
        'source page changes',
      ),
    staleTime: 0,
  });

/** What changed in the source page since this translation was last checked. */
export const useTranslationChanges = (projectId: string, pageId: string) => useQuery(translationChangesQueryOptions(projectId, pageId));

/** Server-confirmed: the server refuses when the source changed since it was shown. The caller owns the error. */
export const useReviewTranslation = (projectId: string, pageId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: ReviewTranslationBody) =>
      mutateData<PageTranslationStatus>(
        await api.app.projects[':projectId'].pages[':id'].translation.review.$post({ param: { projectId, id: pageId }, json: body }),
        'Could not save the review.',
      ),
    // Also after a refusal: the panel then shows the source's new changes.
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.translations.all(projectId) }),
  });
};

/** Server-confirmed: it writes one row for each unreviewed page. The caller owns the error. */
export const useStartTracking = (projectId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (languageId: string) =>
      mutateData<{ count: number }>(
        await api.app.projects[':projectId'].languages[':id']['start-tracking'].$post({ param: { projectId, id: languageId } }),
        'Could not start tracking.',
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.translations.all(projectId) }),
  });
};
