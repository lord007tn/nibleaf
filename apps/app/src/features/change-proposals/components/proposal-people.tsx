import { useT } from '@nibleaf/i18n/react';
import { isolate } from '@/lib/bidi';

/** Who proposed the change and who approves it. A deleted account has no name to show. */
export function ProposalPeople({ author, reviewer }: { author: { name: string } | null; reviewer: { name: string } | null }) {
  const t = useT();
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5">
      {author ? <span>{t('proposals.author', { name: isolate(author.name) })}</span> : null}
      {reviewer ? <span>{t('proposals.approverName', { name: isolate(reviewer.name) })}</span> : null}
    </span>
  );
}
