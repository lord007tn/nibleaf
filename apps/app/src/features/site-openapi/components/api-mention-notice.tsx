import { Button } from '@nibleaf/design-system/components/ui/button';
import { Callout } from '@nibleaf/design-system/components/ui/callout';
import { useT } from '@nibleaf/i18n/react';
import { Link } from '@tanstack/react-router';
import { toast } from 'sonner';
import { usePendingChanges } from '@/hooks/api';
import { useMarkApiMentions } from '@/hooks/api/api-mentions';
import { useFormatters } from '@/lib/format';

/** Pages that still mention API names a save or refresh removed or changed.
 *  Nothing while unknown: the publish panel reports its own loading and errors. */
export function ApiMentionNotice({ projectId }: { projectId: string }) {
  const t = useT();
  const { count } = useFormatters();
  const { data } = usePendingChanges(projectId);
  const restore = useMarkApiMentions(projectId);
  const pages = new Set(data?.checks.filter(({ code }) => code === 'api-mention').map(({ pageId }) => pageId)).size;
  // Absent from an older server.
  const intentional = data?.apiMentionsDismissed ?? 0;
  if (!(pages || intentional)) return null;

  const showAgain = async () => {
    try {
      await restore.mutateAsync({ intentional: false });
    } catch {
      toast.error(t('publish.checks.intentionalError'));
    }
  };
  return (
    <div className="mb-6 flex flex-col items-start gap-2">
      {pages ? (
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
          title={t('settings.openapi.mentions', count(pages))}
          tone="warning"
        />
      ) : null}
      {intentional ? (
        <Button
          className="h-auto whitespace-normal px-0 text-start"
          loading={restore.isPending}
          onClick={() => void showAgain()}
          size="sm"
          variant="link"
        >
          {t('settings.openapi.restoreMentions', count(intentional))}
        </Button>
      ) : null}
    </div>
  );
}
