import { AppUpdate, ReloadNotice as Notice } from '@nibleaf/design-system/components/ui/app-update';
import { useT } from '@nibleaf/i18n/react';
import { type ReactNode, useLayoutEffect } from 'react';
import { protectDashboardDrafts } from '@/lib/chunk-reload';
import { reloadDocument } from '@/lib/document-recovery';

export { availableUpdate, useUnknownEntry } from '@nibleaf/design-system/components/ui/app-update';

export function ReloadNotice() {
  return <Notice t={useT()} onReload={reloadDocument} />;
}

export function DashboardUpdate({ children, support }: { children: ReactNode; support?: ReactNode }) {
  useLayoutEffect(protectDashboardDrafts, []);
  return (
    <AppUpdate t={useT()} onReload={reloadDocument} support={support}>
      {children}
    </AppUpdate>
  );
}
