import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  contiguousFirstFilter,
} from '@nibleaf/design-system/components/ui/command';
import { SkeletonText } from '@nibleaf/design-system/components/ui/skeleton';
import { useT } from '@nibleaf/i18n/react';
import { QueryErrorState } from '@/components/query-error-state';
import { usePages } from '@/hooks/api';

/** Picks the page that should answer a reader problem, when none was found or the found one is wrong. */
export function ChoosePageDialog({
  projectId,
  languageLabel,
  onChoose,
  onClose,
}: {
  projectId: string;
  /** The page language's name; undefined on a site with one language. */
  languageLabel: (languageId: string) => string | undefined;
  onChoose: (pageId: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const pagesQuery = usePages(projectId);
  const pages = (pagesQuery.data ?? []).filter((page) => page.kind === 'PAGE');
  return (
    <CommandDialog
      filter={contiguousFirstFilter}
      label={t('overview.attention.searchPages')}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      title={t('overview.attention.choose')}
    >
      <CommandInput placeholder={t('overview.attention.searchPages')} />
      {pagesQuery.isError && !pagesQuery.data ? (
        <div className="p-2">
          <QueryErrorState onRetry={() => void pagesQuery.refetch()} retrying={pagesQuery.isFetching} title={t('command.pagesLoadError')} />
        </div>
      ) : null}
      {pagesQuery.isPending ? <SkeletonText className="p-3" /> : null}
      <CommandList>
        {pagesQuery.data ? <CommandEmpty>{t('command.noResults')}</CommandEmpty> : null}
        <CommandGroup>
          {pages.map((page) => {
            const title = page.config?.sidebarTitle?.trim() || page.title;
            const language = page.languageId ? languageLabel(page.languageId) : undefined;
            return (
              <CommandItem key={page.id} keywords={[title, page.slug]} onSelect={() => onChoose(page.id)} value={page.id}>
                <span className="min-w-0 truncate">
                  <bdi>{title}</bdi>
                </span>
                {language ? <span className="ms-auto shrink-0 text-muted-foreground text-xs">{language}</span> : null}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
