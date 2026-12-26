import { useT } from '@nibleaf/i18n/react';
import { useNavigate } from '@tanstack/react-router';
import { useRef } from 'react';
import { toast } from 'sonner';
import { useLanguages } from '@/hooks/api';
import { useCreatePage } from '@/hooks/api/mutations';
import { isClientError } from '@/integrations/tanstack-query/query-client';

/**
 * Creates a draft page through the ordinary page-create mutation and opens it
 * in the editor. With `languageCode` the draft is created in that content
 * language when the site has it, so an Arabic question becomes an Arabic draft.
 */
export function useWriteArticle(projectId: string, languageCode?: string) {
  const t = useT();
  const navigate = useNavigate();
  const createPage = useCreatePage(projectId, { reportErrors: false });
  const languagesQuery = useLanguages(languageCode ? projectId : undefined);
  const languageId = languageCode ? languagesQuery.data?.find((language) => language.code === languageCode)?.id : undefined;
  // With a content language asked for, wait until the site's languages are known: submitting
  // before then would silently create the draft in the default language. A code the site
  // doesn't have (known list, no match) still falls back to the default language.
  const ready = !languageCode || languagesQuery.isSuccess;
  // The pending state only renders on the next frame; the ref blocks a same-frame double click.
  const inFlight = useRef(false);
  const write = (draft: { title: string; content?: string }, { onCreated, onFailed }: { onCreated?: () => void; onFailed: () => void }) => {
    if (inFlight.current || !ready) return;
    inFlight.current = true;
    const create = (id: string | undefined, retried: boolean) =>
      createPage.mutate(
        { title: draft.title, ...(draft.content ? { content: draft.content } : {}), ...(id ? { languageId: id } : {}) },
        {
          onSuccess: (page) => {
            toast.success(t('analytics.search.write.created'));
            void navigate({ to: '/app/projects/$projectId/editor', params: { projectId }, search: { page: page.id } });
            inFlight.current = false;
            onCreated?.();
          },
          onError: async (error) => {
            // The cached language may have been removed since the list was read: read the
            // languages again and retry once with the current match, or the default language.
            if (id && !retried && isClientError(error)) {
              const fresh = await languagesQuery.refetch();
              create(fresh.data?.find((language) => language.code === languageCode)?.id, true);
              return;
            }
            // This flow reports errors after its one language-refresh retry.
            inFlight.current = false;
            onFailed();
          },
        },
      );
    create(languageId, false);
  };
  return { write, ready, creating: createPage.isPending, languagesQuery };
}
