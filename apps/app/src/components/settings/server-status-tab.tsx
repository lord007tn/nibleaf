import { Button } from '@nibleaf/design-system/components/ui/button';
import { DataList, DataListItem } from '@nibleaf/design-system/components/ui/data-list';
import { SettingsSection } from '@nibleaf/design-system/components/ui/settings-section';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { StatusBadge } from '@nibleaf/design-system/components/ui/status-badge';
import type { MessageKey } from '@nibleaf/i18n';
import { useLocale, useT } from '@nibleaf/i18n/react';
import { useQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import { ExternalLink } from 'lucide-react';
import { InlineSkeleton } from '@/components/inline-skeleton';
import { QueryErrorState } from '@/components/query-error-state';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { type ReleaseCheck, releaseCheckQueryOptions, type ServerStatus, serverStatusQueryOptions } from '@/hooks/api/server-status';
import { docsUrl } from '@/lib/docs-url';

type Service = ServerStatus['services'][number];

/** `use` is what is missing without the service. The database and domains rows
 *  have none: whenever they don't work, they have an issue to show instead. */
const SERVICES: Record<Service['id'], { name: MessageKey; use?: MessageKey; guide: string }> = {
  database: { name: 'serverStatus.service.database.name', guide: 'self-hosting/backups-upgrades' },
  queue: { name: 'serverStatus.service.queue.name', use: 'serverStatus.service.queue.use', guide: 'self-hosting/troubleshooting' },
  worker: { name: 'serverStatus.service.worker.name', use: 'serverStatus.service.worker.use', guide: 'self-hosting/troubleshooting' },
  storage: { name: 'serverStatus.service.storage.name', use: 'serverStatus.service.storage.use', guide: 'self-hosting/configuration' },
  email: { name: 'serverStatus.service.email.name', use: 'serverStatus.service.email.use', guide: 'self-hosting/configuration' },
  search: { name: 'serverStatus.service.search.name', use: 'serverStatus.service.search.use', guide: 'self-hosting/search-ai' },
  ai: { name: 'serverStatus.service.ai.name', use: 'serverStatus.service.ai.use', guide: 'self-hosting/search-ai' },
  siteKeys: {
    name: 'serverStatus.service.siteKeys.name',
    use: 'serverStatus.service.siteKeys.use',
    guide: 'reference/environment-variables',
  },
  analytics: {
    name: 'serverStatus.service.analytics.name',
    use: 'serverStatus.service.analytics.use',
    guide: 'self-hosting/clickhouse-analytics',
  },
  domains: { name: 'serverStatus.service.domains.name', guide: 'reference/environment-variables' },
};
/** Every row but domains, which only a server that uses Cloudflare has. */
const SKELETON_ROWS = Object.keys(SERVICES).filter((id) => id !== 'domains');

/** Product names, the same in every language. */
const PROVIDERS: Record<NonNullable<Service['provider']>, string> = {
  postgresql: 'PostgreSQL',
  redis: 'Redis',
  maxio: 'Maxio',
  minio: 'MinIO',
  'amazon-s3': 'Amazon S3',
  'cloudflare-r2': 'Cloudflare R2',
  'backblaze-b2': 'Backblaze B2',
  postmark: 'Postmark',
  smtp: 'SMTP',
  qdrant: 'Qdrant',
  openrouter: 'OpenRouter',
  clickhouse: 'ClickHouse',
  cloudflare: 'Cloudflare',
};

const STATUS: Record<Service['status'], MessageKey> = {
  working: 'serverStatus.status.working',
  configured: 'serverStatus.status.configured',
  needs_attention: 'serverStatus.status.needsAttention',
  not_responding: 'serverStatus.status.notResponding',
  not_set_up: 'serverStatus.status.notSetUp',
  unknown: 'serverStatus.status.unknown',
};

const ISSUES: Record<NonNullable<Service['issue']>, MessageKey> = {
  migrations_pending: 'serverStatus.issue.migrationsPending',
  migrations_failed: 'serverStatus.issue.migrationsFailed',
  migrations_unknown: 'serverStatus.issue.migrationsUnknown',
  database_newer: 'serverStatus.issue.databaseNewer',
  worker_no_report: 'serverStatus.issue.workerNoReport',
  worker_queues: 'serverStatus.issue.workerQueues',
  worker_revision: 'serverStatus.issue.workerRevision',
  storage_refused: 'serverStatus.issue.storageRefused',
  storage_missing: 'serverStatus.issue.storageMissing',
  email_missing: 'serverStatus.issue.emailMissing',
  search_missing: 'serverStatus.issue.searchMissing',
  search_model: 'serverStatus.issue.searchModel',
  search_collection: 'serverStatus.issue.searchCollection',
  search_refused: 'serverStatus.issue.searchRefused',
  analytics_outdated: 'serverStatus.issue.analyticsOutdated',
  domains_incomplete: 'serverStatus.issue.domainsIncomplete',
};

const isProblem = ({ status }: Service) => status === 'needs_attention' || status === 'not_responding';

/** Keeps a version left to right inside a sentence in either direction. */
const isolated = (version: string) => `\u2066${version}\u2069`;

/** What this server runs and which of its services work. Read-only: everything
 *  here is changed in the server's environment. */
export function ServerStatusTab() {
  const t = useT();
  const status = useQuery(serverStatusQueryOptions());
  const release = useQuery(releaseCheckQueryOptions());

  if (status.isPending) return <ServerStatusSkeleton />;
  if (status.isError) {
    // The role was revoked while the page was open: the address no longer exists for them.
    if (status.error instanceof ApiResponseError && status.error.status === 404)
      return <Navigate replace search={{ tab: 'account' }} to="/app/settings" />;
    // Also after a failed recheck: the last answer may no longer be true.
    return <QueryErrorState description={t('serverStatus.loadError')} onRetry={() => void status.refetch()} retrying={status.isFetching} />;
  }

  const { version, revision, services } = status.data;
  return (
    <div className="@container flex flex-col gap-8">
      <div>
        <h2 className="font-semibold text-2xl tracking-tight">{version ? <bdi dir="ltr">Nibleaf {version}</bdi> : t('serverStatus.unreleased')}</h2>
        {revision ? (
          <p className="mt-1 break-all text-muted-foreground text-sm">
            {t('serverStatus.revision')}{' '}
            <code className="font-mono text-xs" dir="ltr">
              {revision}
            </code>
          </p>
        ) : null}
        {/* Holds its space while GitHub answers, so the list below doesn't move: two lines where the longest answer wraps. */}
        <div aria-live="polite" className="mt-1 min-h-10 text-muted-foreground text-sm @xl:min-h-5">
          {release.isPending ? null : <ReleaseLine check={release.data ?? { state: 'unavailable' }} />}
        </div>
      </div>
      <SettingsSection
        actions={
          <Button loading={status.isFetching} onClick={() => void status.refetch()} size="sm" type="button" variant="outline">
            {t('serverStatus.checkAgain')}
          </Button>
        }
        title={t('serverStatus.services')}
      >
        <DataList aria-label={t('serverStatus.services')}>
          {[...services]
            .sort((a, b) => Number(isProblem(b)) - Number(isProblem(a)))
            .map((service) => (
              <ServiceRow key={service.id} service={service} />
            ))}
        </DataList>
      </SettingsSection>
    </div>
  );
}

/** The same shape as the loaded page. The settings page also shows it while it
 *  finds out whether the person is a server admin, so it must not say what the
 *  page is about. */
export function ServerStatusSkeleton() {
  const t = useT();
  return (
    <div className="@container flex flex-col gap-8">
      <span className="sr-only" role="status">
        {t('common.loading')}
      </span>
      <div aria-hidden>
        <Skeleton className="h-8 w-48" />
        <Skeleton className="mt-2 h-4 w-80 max-w-full" />
        <div className="mt-1 min-h-10 pt-0.5 @xl:min-h-5">
          <Skeleton className="h-4 w-56" />
        </div>
      </div>
      <SettingsSection
        actions={<Skeleton className="h-(--control-size-compact) w-24" />}
        aria-hidden
        title={<InlineSkeleton className="my-0.5 h-5 w-20" />}
      >
        <DataList>
          {SKELETON_ROWS.map((id) => (
            <DataListItem key={id} title={<Skeleton className="my-0.5 h-4 w-40 max-w-full" />} trailing={<Skeleton className="my-0.5 h-4 w-20" />} />
          ))}
        </DataList>
      </SettingsSection>
    </div>
  );
}

function ReleaseLine({ check }: { check: ReleaseCheck }) {
  const t = useT();
  if (!('latest' in check)) return t(check.state === 'disabled' ? 'serverStatus.update.off' : 'serverStatus.update.unavailable');
  if (check.state === 'current') return t('serverStatus.update.current');
  const latest = isolated(check.latest);
  return (
    <>
      {check.state === 'unknown_build' ? (
        t('serverStatus.update.latest', { version: latest })
      ) : (
        <span className="text-foreground">
          {check.upgradeFirst
            ? t('serverStatus.update.availableStep', { version: latest, first: isolated(check.upgradeFirst) })
            : t('serverStatus.update.available', { version: latest })}
        </span>
      )}{' '}
      <a
        className="text-primary underline-offset-4 hover:underline"
        href={`https://github.com/lord007tn/nibleaf/releases/tag/${check.latest}`}
        rel="noreferrer"
        target="_blank"
      >
        {t('serverStatus.update.notes')}
      </a>
    </>
  );
}

function ServiceRow({ service }: { service: Service }) {
  const { locale, t } = useLocale();
  const { name, use, guide } = SERVICES[service.id];
  // A service that works needs no explanation. Otherwise: what to fix, or what is missing without it.
  const works = service.status === 'working' || service.status === 'configured';
  return (
    <DataListItem
      className="relative transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/50"
      description={service.issue ? <span className="text-foreground">{t(ISSUES[service.issue])}</span> : works || !use ? null : t(use)}
      title={
        <>
          {/* Its ::after covers the row, so the whole row opens the guide. */}
          <a
            className="outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            href={docsUrl(locale, guide)}
            rel="noreferrer"
            target="_blank"
          >
            {t(name)}
            <span className="sr-only"> {t('serverStatus.guide')}</span>
          </a>
          {service.provider ? (
            // The gap follows the page's direction, not the name's, and the name moves to the next line whole.
            <span className="ms-2 inline-block font-normal text-muted-foreground">
              <bdi>{PROVIDERS[service.provider]}</bdi>
            </span>
          ) : null}
        </>
      }
      trailing={
        <span className="flex items-center gap-3 text-sm">
          {isProblem(service) ? (
            <StatusBadge tone={service.status === 'not_responding' ? 'danger' : 'warning'}>{t(STATUS[service.status])}</StatusBadge>
          ) : (
            <span className="text-muted-foreground">
              {t(service.id === 'database' && service.status === 'working' ? 'serverStatus.status.migrated' : STATUS[service.status])}
            </span>
          )}
          <ExternalLink aria-hidden className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100" />
        </span>
      }
    />
  );
}
