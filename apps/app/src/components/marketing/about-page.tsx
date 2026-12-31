import { MarketingShell } from '@/components/cloud-marketing';
import { AboutView } from './about-view';
import { aboutEn } from './copy/about.en';

/** `/about`: the About view with the English copy. */
export function AboutPage({ stars = 0 }: { stars?: number }) {
  return (
    <MarketingShell stars={stars}>
      <AboutView copy={aboutEn} lang="en" />
    </MarketingShell>
  );
}
