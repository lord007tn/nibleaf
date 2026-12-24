import { Button } from '@nibleaf/design-system/components/ui/button';
import { useT } from '@nibleaf/i18n/react';

/** One line of the publish sheet for a part that could not be loaded or checked. */
export function RetryLine({ message, onRetry, retrying }: { message: string; onRetry: () => void; retrying: boolean }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
      <p>{message}</p>
      <Button loading={retrying} onClick={onRetry} size="sm" type="button" variant="outline">
        {t('error.tryAgain')}
      </Button>
    </div>
  );
}
