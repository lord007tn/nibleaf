import { StatusBadge } from '@nibleaf/design-system/components/ui/status-badge';
import { useT } from '@nibleaf/i18n/react';
import type { ProposalState } from '../model/proposals';

const BADGE = {
  returned: { tone: 'warning', label: 'proposals.state.returned' },
  publish_failed: { tone: 'danger', label: 'proposals.state.publishFailed' },
  withdrawn: { tone: 'neutral', label: 'proposals.state.withdrawn' },
} as const;

/** Only a proposal that didn't take the usual path is marked. */
export function ProposalBadge({ state }: { state: ProposalState }) {
  const t = useT();
  if (state === 'open' || state === 'publishing' || state === 'published') return null;
  return <StatusBadge tone={BADGE[state].tone}>{t(BADGE[state].label)}</StatusBadge>;
}
