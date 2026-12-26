import { useQuery } from '@tanstack/react-query';
import { getSiteFn } from '@/functions/site';
import type { SiteShell } from '@/hooks/api/types';
import { isClientError } from '@/integrations/tanstack-query/query-client';
import { isListedEmbedder } from '@/lib/help-panel';

/** How often an open panel asks whether it may still show the docs. */
const RECHECK_MS = 60_000;

/** The panel shows only a public site that has the add-on on, and only to a website on its list. */
const allowsPanel = ({ project: { config }, signedIn }: SiteShell): boolean =>
  config?.visibility === 'public' && !signedIn && isListedEmbedder(config.addons?.helpPanel?.allowedOrigins ?? []);

/**
 * Whether the open panel may keep showing the docs. The browser checks the
 * frame's permission only when the document loads, and a panel can stay open
 * for hours. So the site is asked again with every page opened (`site`, from
 * the route's loader), once a minute while the tab is visible, and as soon as
 * someone returns to a tab that was hidden for longer.
 *
 * A check that gets no answer (offline, a server error) changes nothing: what
 * is on screen was public when it loaded, and nothing new can open either.
 */
export function usePanelAccess(projectId: string, site: SiteShell): boolean {
  const { data: stillAllowed } = useQuery({
    queryKey: ['site', projectId, 'help-panel'],
    queryFn: async () => {
      try {
        return allowsPanel(await getSiteFn({ data: { projectId } }));
      } catch (error) {
        // Refused or gone is an answer; asking too often is not.
        if (isClientError(error) && (error as { status: number }).status !== 429) return false;
        throw error;
      }
    },
    initialData: true,
    staleTime: RECHECK_MS,
    refetchInterval: RECHECK_MS,
    refetchOnWindowFocus: true,
  });
  return stillAllowed && allowsPanel(site);
}
