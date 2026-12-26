import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { useT } from '@nibleaf/i18n/react';

/** The form while its page and the approvers load: the same fields, the same heights. */
export function ProposalFormSkeleton() {
  const t = useT();
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <p className="sr-only" role="status">
        {t('common.loading')}
      </p>
      {['h-9', 'h-16', 'h-96', 'h-9', 'h-16'].map((height, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholder fields never reorder
        <div className="grid gap-2" key={index}>
          <Skeleton className="h-4 w-24" />
          <Skeleton className={height} />
        </div>
      ))}
    </div>
  );
}
