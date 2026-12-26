import { Button } from '@nibleaf/design-system/components/ui/button';
import { useT } from '@nibleaf/i18n/react';
import { Link } from '@tanstack/react-router';
import { Rocket } from 'lucide-react';
import { usePendingChanges } from '@/hooks/api';
import { useFormatters } from '@/lib/format';
import { type PendingState, pendingState } from '../model/pending';
import { usePublishLauncher } from './publish-launcher';

/** The site's pending-changes state, read from the same check the Publish button counts. */
export function useSitePendingState(projectId: string): PendingState {
  return pendingState(usePendingChanges(projectId).data);
}

/** "2 unpublished changes" or "Unpublished navigation or settings changes". */
export function usePendingLabel(state: PendingState): string | undefined {
  const t = useT();
  const { count } = useFormatters();
  if (state.kind === 'changes') return t('pending.count', count(state.count));
  if (state.kind === 'siteOnly') return t('pending.siteOnly');
  return undefined;
}

/**
 * Opens the publish sheet: the site top bar's when the page is in the site
 * shell, otherwise the editor's (`?publish=true`). Hidden for Viewers.
 */
export function ReviewAndPublishButton({ projectId, viewOnly }: { projectId: string; viewOnly: boolean }) {
  const t = useT();
  const launch = usePublishLauncher();
  if (viewOnly) return null;
  return launch ? (
    <Button onClick={launch} size="sm" type="button">
      <Rocket aria-hidden /> {t('pending.review')}
    </Button>
  ) : (
    <Button nativeButton={false} render={<Link params={{ projectId }} search={{ publish: true }} to="/app/projects/$projectId/editor" />} size="sm">
      <Rocket aria-hidden /> {t('pending.review')}
    </Button>
  );
}
