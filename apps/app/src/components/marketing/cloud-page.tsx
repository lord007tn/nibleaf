import { MarketingShell } from '@/components/cloud-marketing';
import { CloudView } from './cloud-view';
import { cloudEn } from './copy/cloud.en';

/** `/cloud`: the Cloud view with the English copy. */
export function CloudPage({ stars = 0 }: { stars?: number }) {
  return (
    <MarketingShell stars={stars}>
      <CloudView copy={cloudEn} lang="en" />
    </MarketingShell>
  );
}
