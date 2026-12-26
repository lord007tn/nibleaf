import { env } from '@/env';
import { useDomains, useProject } from '@/hooks/api';
import { pickLiveDomain } from '@/hooks/api/domain-state';

/**
 * Where a site's published docs are, by the same live-site rule as the site
 * overview: a live custom domain (ownership, DNS and HTTPS), then the free
 * subdomain when one is configured, then the always-working `/sites/:id`.
 */
export function useSiteRoot(projectId: string): string {
  const { data: project } = useProject(projectId);
  const { data: domains } = useDomains(projectId);
  const primary = domains ? pickLiveDomain(domains) : undefined;
  const baseDomain = env.VITE_SITE_BASE_DOMAIN?.replace(/^\*\./, '').replace(/\.$/, '') || undefined;
  const liveDomain = primary?.domain ?? (project && baseDomain ? `${project.slug}.${baseDomain}` : null);
  return liveDomain ? `https://${liveDomain}` : `/sites/${projectId}`;
}
