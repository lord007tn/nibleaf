import { Button } from '@nibleaf/design-system/components/ui/button';
import { Callout } from '@nibleaf/design-system/components/ui/callout';
import { useT } from '@nibleaf/i18n/react';
import { Link } from '@tanstack/react-router';
import { usePendingChanges } from '@/hooks/api';
import { useFormatters } from '@/lib/format';

/** Pages that still mention API names a save or refresh removed or changed.
 *  Nothing while unknown: the publish panel reports its own loading and errors. */
export function ApiMentionNotice({ projectId }: { projectId: string }) {
  const t = useT();
  const { count } = useFormatters();
  const { data } = usePendingChanges(projectId);
  const pages = new Set(data?.checks.filter(({ code }) => code === 'api-mention').map(({ pageId }) => pageId)).size;
  if (!pages) return null;
  return (
    <Callout
      action={
        <Button
          nativeButton={false}
          render={<Link params={{ projectId }} search={{ publish: true }} to="/app/projects/$projectId/editor" />}
          size="sm"
          variant="outline"
        >
          {t('settings.openapi.reviewMentions')}
        </Button>
      }
      className="mb-6"
      title={t('settings.openapi.mentions', count(pages))}
      tone="warning"
    />
  );
}
