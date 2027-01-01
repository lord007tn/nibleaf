import { Button } from '@nibleaf/design-system/components/ui/button';
import { DataList, DataListItem } from '@nibleaf/design-system/components/ui/data-list';
import type { MessageKey } from '@nibleaf/i18n';
import { useLocale, useT } from '@nibleaf/i18n/react';
import { parseMarkdownParseOverflow } from '@nibleaf/shared/page-limits';
import { isLocatablePublishCheck, publishFixSearch } from '@nibleaf/shared/publish-check-codes';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useUnknownEntry } from '@/components/app/dashboard-update';
import type { PublishCheck } from '@/hooks/api/types';
import { useFormatters } from '@/lib/format';
import { languageName } from '@/lib/language-name';
import { markdownLimitMessage } from '@/lib/markdown-limit-message';
import { mdxWarningLabels } from '@/lib/mdx-warnings';
import { IntentionalMentions, type Mention, MentionsToReview, PagePath } from './api-mentions';
import { CheckRow, CheckRowSkeleton, ROW_ACTION, ROW_STEP, ShowMore } from './check-row';
import { RetryLine } from './retry-line';

type CheckCode = PublishCheck['code'];

/** Keeps a version name's own direction inside a translated sentence. */
const isolate = (value: string) => `\u2068${value}\u2069`;

/** Keeps an address left to right inside a translated sentence, its slashes in place. */
const isolateAddress = (value: string) => `\u2066${value}\u2069`;

/** Group order: what breaks the live site first, cosmetic issues last. */
const CHECK_META: Record<CheckCode, { title: MessageKey; hint: MessageKey; order: number }> = {
  'broken-internal-link': { title: 'publish.checks.brokenLink', hint: 'publish.checks.brokenLinkHint', order: 0 },
  'empty-page': { title: 'publish.checks.emptyPage', hint: 'publish.checks.emptyPageHint', order: 1 },
  'untitled-page': { title: 'publish.checks.untitledPage', hint: 'publish.checks.untitledPageHint', order: 2 },
  'video-not-https': { title: 'publish.checks.videoNotHttps', hint: 'publish.checks.videoNotHttpsHint', order: 3 },
  'missing-alt': { title: 'publish.checks.missingAlt', hint: 'publish.checks.missingAltHint', order: 4 },
  'embed-untitled': { title: 'publish.checks.embedUntitled', hint: 'publish.checks.embedUntitledHint', order: 5 },
  'embed-as-link': { title: 'publish.checks.embedAsLink', hint: 'publish.checks.embedAsLinkHint', order: 6 },
  'embed-unclosed': { title: 'publish.checks.embedUnclosed', hint: 'publish.checks.embedUnclosedHint', order: 7 },
  'video-poster-hidden': { title: 'publish.checks.videoPosterHidden', hint: 'publish.checks.videoPosterHiddenHint', order: 8 },
  'duplicate-title': { title: 'publish.checks.duplicateTitle', hint: 'publish.checks.duplicateTitleHint', order: 9 },
  'stray-characters': { title: 'publish.checks.strayCharacters', hint: 'publish.checks.strayCharactersHint', order: 10 },
  'api-mention': { title: 'publish.checks.apiMention', hint: 'publish.checks.apiMentionHint', order: 10.5 },
  'unreadable-slug': { title: 'publish.checks.unreadableSlug', hint: 'publish.checks.unreadableSlugHint', order: 11 },
  'home-untranslated': { title: 'publish.checks.homeUntranslated', hint: 'publish.checks.homeUntranslatedHint', order: 12 },
  'blog-root-group': { title: 'publish.checks.blogRootGroup', hint: 'publish.checks.blogRootGroupHint', order: 13 },
  'mdx-component': { title: mdxWarningLabels['mdx-component'], hint: 'publish.checks.mdxHint', order: 15 },
  'mdx-partial': { title: mdxWarningLabels['mdx-partial'], hint: 'publish.checks.mdxHint', order: 16 },
  'mdx-label': { title: mdxWarningLabels['mdx-label'], hint: 'publish.checks.mdxHint', order: 17 },
  'mdx-heading': { title: mdxWarningLabels['mdx-heading'], hint: 'publish.checks.mdxHint', order: 18 },
  'markdown-parse-limit': { title: 'publish.checks.markdownLimit', hint: 'publish.checks.markdownLimitHint', order: 14 },
};

/** One row per thing to fix: a page-level problem is one row for its page; a
 *  problem on the page (a broken link, an image) is one row per item, so each
 *  has its own Fix that opens the editor at it. */
interface CheckItem {
  pageId: string;
  versionId: string | undefined;
  title: string;
  path: string;
  languageCode: string;
  details: string[];
  /** Details that are links too long to serve. */
  tooLong: string[];
  /** An outdated API mention: one row per page and change. */
  apiChange?: PublishCheck['apiChange'];
}

interface CheckGroup {
  code: CheckCode;
  severity: PublishCheck['severity'];
  rows: CheckItem[];
}

const groupKey = ({ severity, code }: Pick<CheckGroup, 'severity' | 'code'>) => `${severity}:${code}`;
const MENTIONS = { code: 'api-mention', severity: 'warning' } as const;

/** `mentions`: outdated API mentions have something to say even without a warning. */
const groupChecks = (checks: readonly PublishCheck[], mentions: boolean): CheckGroup[] => {
  const groups = new Map<string, CheckGroup>();
  for (const check of checks) {
    if (!Object.hasOwn(CHECK_META, check.code)) continue;
    const key = groupKey(check);
    const group = groups.get(key) ?? { code: check.code, severity: check.severity, rows: [] };
    groups.set(key, group);
    const locatable = isLocatablePublishCheck(check.code);
    const row = group.rows.find(
      (candidate) =>
        candidate.pageId === check.pageId &&
        (!locatable || (candidate.details[0] === check.detail && candidate.apiChange?.key === check.apiChange?.key)),
    );
    if (row) {
      if (check.detail && !row.details.includes(check.detail)) row.details.push(check.detail);
      if (check.reason === 'path-too-long' && !row.tooLong.includes(check.detail)) row.tooLong.push(check.detail);
    } else {
      group.rows.push({
        pageId: check.pageId,
        versionId: check.versionId,
        title: check.title,
        path: check.path,
        languageCode: check.languageCode,
        details: check.detail ? [check.detail] : [],
        tooLong: check.reason === 'path-too-long' ? [check.detail] : [],
        apiChange: check.apiChange,
      });
    }
  }
  if (mentions && !groups.has(groupKey(MENTIONS))) groups.set(groupKey(MENTIONS), { ...MENTIONS, rows: [] });
  return [...groups.values()].sort(
    (a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) || CHECK_META[a.code].order - CHECK_META[b.code].order,
  );
};

const NONE: readonly PublishCheck[] = [];

interface PublishChecksProps {
  projectId: string;
  checks: readonly PublishCheck[];
  /** Outdated API mentions marked as intentional; absent from an older server. */
  intentional?: readonly PublishCheck[];
  loading: boolean;
  /** The checks could not be read: only the search questions are left. */
  failed?: boolean;
  /** The search questions' row, which opens and closes with the others. */
  questions?: (row: { open: boolean; onOpenChange: (open: boolean) => void }) => ReactNode;
  /** Closes the publish dialog when a Fix link opens the editor. */
  onFix: () => void;
  /** Docs version (branch) names by id, to tell apart same-address pages in
   *  different versions. */
  versionNames?: ReadonlyMap<string, string>;
}

/** Only a list that searches for outdated API mentions can miss them, and needs a way to try again. */
type MentionSearchProps =
  | { mentionsUnchecked?: undefined; onRetry?: undefined; retrying?: undefined }
  | {
      /** The pages could not be searched for outdated API mentions; absent from an older server. */
      mentionsUnchecked?: boolean;
      /** Reads the checks again. */
      onRetry: () => void;
      retrying: boolean;
    };

const QUESTIONS = 'questions';

/** Outdated mentions with the change they are about. */
const toMentions = (checks: readonly PublishCheck[]): Mention[] =>
  checks.flatMap(({ apiChange, ...mention }) => (apiChange ? [{ ...mention, apiChange }] : []));

/**
 * The "Checks" part of the publish sheet: one row per kind of problem with its
 * result, one open at a time. Warnings never block; errors (the publish would
 * fail) do, and the sheet disables Publish for them. The first error group
 * leads and starts open; every other row starts closed.
 */
export function PublishChecks({
  projectId,
  checks,
  intentional = NONE,
  mentionsUnchecked = false,
  onRetry,
  retrying = false,
  loading,
  failed = false,
  questions,
  onFix,
  versionNames,
}: PublishChecksProps & MentionSearchProps) {
  const t = useT();
  const { count } = useFormatters();
  const headingId = useId();
  const unknown = !loading && !failed && checks.some((check) => !Object.hasOwn(CHECK_META, check.code));
  const noticeTarget = useUnknownEntry(unknown);
  const groups = useMemo(
    () => (loading || failed ? [] : groupChecks(checks, intentional.length > 0 || mentionsUnchecked)),
    [checks, intentional, mentionsUnchecked, loading, failed],
  );
  const errors = groups.filter((group) => group.severity === 'error');
  const warnings = groups.filter((group) => group.severity !== 'error');
  const multiLang = new Set([...checks, ...intentional].map((check) => check.languageCode)).size > 1;

  const blocking = errors[0] ? groupKey(errors[0]) : null;
  const [openRow, setOpenRow] = useState(blocking);
  // A new first error opens, unless a search question may be half typed.
  const [lastBlocking, setLastBlocking] = useState(blocking);
  if (lastBlocking !== blocking) {
    setLastBlocking(blocking);
    if (openRow !== QUESTIONS && (blocking || !groups.some((group) => groupKey(group) === openRow))) setOpenRow(blocking);
  }
  const rowState = (key: string) => ({
    open: openRow === key,
    onOpenChange: (open: boolean) => setOpenRow(open ? key : null),
  });

  // A mark moves its row to the other list, and the button that was pressed goes
  // with it. Once the new lists are here, keep the focus where the reader was.
  const section = useRef<HTMLElement>(null);
  const focusNext = useRef<readonly string[] | null>(null);
  const [mentionsRow, marked] = ['[data-check-group="api-mention"] button', '[data-intentional] button[aria-expanded]'];
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when either list is replaced
  useLayoutEffect(() => {
    const targets = focusNext.current;
    focusNext.current = null;
    if (!targets || !document.activeElement?.contains(section.current)) return;
    const target = targets.map((selector) => section.current?.querySelector<HTMLElement>(selector)).find(Boolean);
    target?.focus();
  }, [checks, intentional]);
  // Name versions only when the checks span more than one known version; an
  // unknown or missing version is never guessed, so it gets no label.
  const knownVersions = new Set(checks.flatMap((check) => (check.versionId && versionNames?.has(check.versionId) ? [check.versionId] : [])));
  const versions = knownVersions.size > 1 ? versionNames : undefined;

  const row = (group: CheckGroup) => {
    const key = groupKey(group);
    const total = count(group.rows.length);
    const isMentions = group.code === 'api-mention';
    return (
      <CheckRow
        id={group.code}
        key={key}
        result={
          group.severity === 'error'
            ? { text: t('publish.checks.errorCount', total), tone: 'danger' }
            : group.rows.length > 0
              ? { text: t('publish.checks.warningCount', total), tone: 'warning' }
              : mentionsUnchecked
                ? { text: t('publish.checks.notChecked'), tone: 'warning' }
                : { text: t('publish.checks.intentionalCount', count(intentional.length)), tone: 'muted' }
        }
        title={t(CHECK_META[group.code].title)}
        {...rowState(key)}
      >
        {isMentions && mentionsUnchecked && onRetry ? (
          <RetryLine message={t('publish.checks.apiMentionFailed')} onRetry={onRetry} retrying={retrying} />
        ) : null}
        {group.rows.length > 0 ? (
          <GroupRows
            group={group}
            multiLang={multiLang}
            onFix={onFix}
            onMarked={() => {
              focusNext.current = [mentionsRow];
            }}
            projectId={projectId}
            versions={versions}
          />
        ) : null}
        {isMentions && intentional.length > 0 ? (
          <IntentionalMentions
            collapsed={group.rows.length > 0 || mentionsUnchecked}
            mentions={toMentions(intentional)}
            multiLang={multiLang}
            onRemove={() => {
              focusNext.current = [marked, mentionsRow];
            }}
            projectId={projectId}
          />
        ) : null}
      </CheckRow>
    );
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1" data-testid="publish-checks" ref={section}>
      <h3 className="font-medium text-sm" id={headingId}>
        {t('publish.checks.title')}
      </h3>
      <div aria-busy={loading || undefined} className="divide-y divide-border">
        {errors.map(row)}
        {/* Known before any result is: first among what does not block, so results arrive below it. */}
        {questions?.(rowState(QUESTIONS))}
        {warnings.map(row)}
        {loading ? ['a', 'b', 'c'].map((key) => <CheckRowSkeleton key={key} />) : null}
        {unknown ? (
          <div ref={noticeTarget}>{!noticeTarget && <p className="py-3 text-muted-foreground text-sm">{t('publish.preflightFailed')}</p>}</div>
        ) : !loading && !failed && groups.length === 0 ? (
          <p className="py-3 text-muted-foreground text-sm">{t('publish.checks.allClear')}</p>
        ) : null}
      </div>
    </section>
  );
}

/** Inside an open row: what the problem is, then a line for each, five at a time. */
function GroupRows({
  group,
  multiLang,
  projectId,
  onFix,
  onMarked,
  versions,
}: {
  group: CheckGroup;
  multiLang: boolean;
  projectId: string;
  onFix: () => void;
  onMarked: () => void;
  versions: ReadonlyMap<string, string> | undefined;
}) {
  const { locale, t } = useLocale();
  const listId = useId();
  const [shown, setShown] = useState(ROW_STEP);
  const locatable = isLocatablePublishCheck(group.code);
  const meta = CHECK_META[group.code];

  /** The page's Fix link. Its name is unique: the problem, its evidence, and the
   *  page's address (and language and version), so neither two problems on one
   *  page nor two pages with the same title share one. */
  const fixLink = (row: CheckItem) => {
    const evidence = row.details[0];
    const versionName = row.versionId ? versions?.get(row.versionId) : undefined;
    const version = versionName ? t('editor.branch.trigger', { name: isolate(versionName) }) : undefined;
    const where = multiLang && row.languageCode ? `/${row.path} · ${row.languageCode}` : `/${row.path}`;
    const problem = [t(meta.title), row.apiChange?.name ?? (locatable ? evidence : undefined), where, version].filter(Boolean).join(' · ');
    const title = row.title.trim() || t('editor.untitled');
    return {
      version,
      props: {
        'aria-label': t('publish.checks.fixProblem', { title, problem }),
        onClick: onFix,
        params: { projectId },
        search: publishFixSearch(group.code, row.pageId, evidence ? { detail: evidence, truncated: row.tooLong.includes(evidence) } : undefined),
        to: '/app/projects/$projectId/editor',
      } as const,
    };
  };

  const hint = <p className="text-muted-foreground text-sm">{t(meta.hint)}</p>;
  if (group.code === 'api-mention') {
    const items = new Map(
      group.rows.flatMap(
        (row): Array<[Mention, CheckItem]> => (row.apiChange ? [[{ ...row, apiChange: row.apiChange, detail: row.details[0] ?? '' }, row]] : []),
      ),
    );
    return (
      <>
        {hint}
        <MentionsToReview
          label={t(meta.title)}
          mentions={[...items.keys()]}
          multiLang={multiLang}
          name={(mention) => {
            const row = items.get(mention);
            return row ? (
              <Link className="underline underline-offset-4" {...fixLink(row).props}>
                {mention.apiChange.name}
              </Link>
            ) : null;
          }}
          onMarked={onMarked}
          projectId={projectId}
          versions={versions}
        />
      </>
    );
  }
  return (
    <>
      {hint}
      <DataList aria-label={t(meta.title)} className="divide-y-0" id={listId}>
        {group.rows.slice(0, shown).map((row) => {
          const { version, props } = fixLink(row);
          return (
            <DataListItem
              className="px-0 py-2 sm:px-0"
              data-row
              description={<CheckDetails code={group.code} details={row.details} tooLong={row.tooLong} />}
              key={`${row.pageId}:${locatable ? row.details[0] : ''}`}
              meta={
                <>
                  {multiLang && row.languageCode ? <span>{languageName(row.languageCode, undefined, locale)}</span> : null}
                  <PagePath path={row.path} />
                </>
              }
              title={<bdi>{row.title.trim() || t('editor.untitled')}</bdi>}
              trailing={
                <Button className={ROW_ACTION} nativeButton={false} render={<Link {...props} />} size="sm" variant="ghost">
                  {t('publish.checks.fix')}
                  {version ? (
                    <bdi className="max-w-36 truncate font-normal" title={version}>
                      {version}
                    </bdi>
                  ) : null}
                </Button>
              }
            />
          );
        })}
      </DataList>
      <ShowMore listId={listId} onShow={setShown} shown={shown} total={group.rows.length} />
    </>
  );
}

/** A `home-untranslated` detail: JSON from the server's check. */
const homeLanding = (detail: string): { language: string; landing: string; key: string | null; path: string } => {
  try {
    const parsed = JSON.parse(detail) as Partial<{ language: string; landing: string; key: string | null; path: string }>;
    return { language: parsed.language ?? '', landing: parsed.landing ?? '', key: parsed.key ?? null, path: parsed.path ?? '' };
  } catch {
    return { language: detail, landing: '', key: null, path: '' };
  }
};

/** The evidence under a row: the broken links, image sources or stray text,
 *  read left to right as code; or, for a duplicate, the other page. */
function CheckDetails({ code, details, tooLong = [] }: { code: CheckCode; details: string[]; tooLong?: string[] }) {
  const { locale, t } = useLocale();
  if (details.length === 0 || code === 'unreadable-slug') return null;
  if (code in mdxWarningLabels) return <span>{details.map((line) => t('publish.checks.mdxLine', { line })).join(', ')}</span>;
  if (code === 'markdown-parse-limit') {
    const overflow = parseMarkdownParseOverflow(details[0] ?? '');
    return overflow ? <span>{markdownLimitMessage(t, locale, overflow)}</span> : null;
  }
  if (code === 'duplicate-title') {
    return <span>{t('publish.checks.duplicateOf', { path: isolateAddress(`/${details[0] ?? ''}`) })}</span>;
  }
  if (code === 'home-untranslated') {
    // Who lands where instead of on a translation of this page, and the exact
    // change that sends them to one.
    return (
      <span className="flex flex-col gap-0.5">
        {details.map((detail) => {
          const landing = homeLanding(detail);
          const language = languageName(landing.language, undefined, locale);
          return (
            <span className="flex flex-col gap-0.5" key={detail}>
              <span>{t('publish.checks.homeUntranslatedLanding', { language, title: landing.landing })}</span>
              <span>
                {landing.key
                  ? t('publish.checks.homeUntranslatedFixKey', { language, key: landing.key })
                  : t('publish.checks.homeUntranslatedFixPath', { language, path: isolateAddress(`/${landing.path}`) })}
              </span>
            </span>
          );
        })}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap gap-1.5">
      {details.map((detail) => (
        <span className="inline-flex flex-wrap items-center gap-1" key={detail}>
          <code className="break-all rounded bg-muted px-1 py-0.5 text-foreground text-xs" dir="ltr">
            {detail}
          </code>
          {tooLong.includes(detail) ? <span className="text-muted-foreground">{t('publish.checks.pathTooLong')}</span> : null}
        </span>
      ))}
    </span>
  );
}
