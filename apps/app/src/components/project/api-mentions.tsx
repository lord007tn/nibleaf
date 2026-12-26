import { Button } from '@nibleaf/design-system/components/ui/button';
import { cn } from '@nibleaf/design-system/lib/utils';
import { useLocale, useT } from '@nibleaf/i18n/react';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { useMarkApiMentions } from '@/hooks/api/api-mentions';
import type { PublishCheck } from '@/hooks/api/types';
import { localeTag, useFormatters } from '@/lib/format';
import { languageName } from '@/lib/language-name';
import { InlineConfirm, ROW_ACTION, ROW_STEP, SHEET_TOAST, ShowMore } from './check-row';

type ApiChange = NonNullable<PublishCheck['apiChange']>;

/** One outdated name on one page. */
export type Mention = Pick<PublishCheck, 'pageId' | 'versionId' | 'title' | 'path' | 'languageCode' | 'detail'> & { apiChange: ApiChange };

/** From this many outdated API mentions on, one button marks them all. */
const MARK_ALL_FROM = 5;

/** Keeps a name's own direction inside a translated sentence. */
const isolate = (value: string) => `\u2068${value}\u2069`;

const markItems = (mentions: readonly Mention[]) => mentions.map(({ pageId, apiChange }) => ({ pageId, changeKey: apiChange.key }));

/** The mentions of each page together, in the order the pages first appear. */
const byPage = (mentions: readonly Mention[]): Mention[][] => {
  const pages = new Map<string, Mention[]>();
  for (const mention of mentions) pages.set(mention.pageId, [...(pages.get(mention.pageId) ?? []), mention]);
  return [...pages.values()];
};

/** A page as its buttons name it: its title, and its language on a site with several. */
const usePageName = (multiLang: boolean) => {
  const { locale, t } = useLocale();
  return ({ title, languageCode }: Mention) => {
    const name = title.trim() || t('editor.untitled');
    return isolate(multiLang && languageCode ? `${name} (${languageName(languageCode, undefined, locale)})` : name);
  };
};

/** What happened to the name, when the group's own line does not say it all. */
function MentionNote({ change }: { change: ApiChange }) {
  const { locale, t } = useLocale();
  const typeText = ({ names, format, list }: NonNullable<ApiChange['from']>) => {
    const joined = new Intl.ListFormat(localeTag(locale), { type: 'disjunction' }).format(names.map(isolate));
    const type = format ? `${joined} (${isolate(format)})` : joined;
    return list ? t('publish.checks.apiTypeArray', { type }) : type;
  };
  return (
    <>
      {change.change === 'type' && change.from && change.to ? (
        <span className="text-muted-foreground">{t('publish.checks.apiTypeChanged', { from: typeText(change.from), to: typeText(change.to) })}</span>
      ) : null}
      {change.suggestion ? (
        <span className="text-muted-foreground">{t('publish.checks.apiSuggestion', { name: isolate(change.suggestion) })}</span>
      ) : null}
    </>
  );
}

/** Outdated names under the page they are on, five at a time. */
function MentionList({
  mentions,
  multiLang,
  label,
  versions,
  name = (mention) => mention.apiChange.name,
  action,
}: {
  mentions: readonly Mention[];
  multiLang: boolean;
  label: string;
  /** Docs version names by id, on a site where the page's address alone is not enough. */
  versions?: ReadonlyMap<string, string>;
  name?: (mention: Mention) => ReactNode;
  /** The row's button; `pathId` names the page's address. */
  action: (mention: Mention, pathId: string) => ReactNode;
}) {
  const { locale, t } = useLocale();
  const id = useId();
  const [shown, setShown] = useState(ROW_STEP);
  const visible = byPage(mentions).flat().slice(0, shown);
  return (
    <>
      <ul aria-label={label} className="flex flex-col gap-3 text-sm" id={id}>
        {byPage(visible).map((onPage) => {
          const [page] = onPage;
          if (!page) return null;
          const pathId = `${id}-${page.pageId}`;
          const version = page.versionId ? versions?.get(page.versionId) : undefined;
          return (
            <li key={page.pageId}>
              <p className="flex flex-wrap items-baseline gap-x-3">
                <bdi className="font-medium">{page.title.trim() || t('editor.untitled')}</bdi>
                {multiLang && page.languageCode ? (
                  <span className="text-muted-foreground">{languageName(page.languageCode, undefined, locale)}</span>
                ) : null}
                {version ? <span className="text-muted-foreground">{t('editor.branch.trigger', { name: isolate(version) })}</span> : null}
                <PagePath id={pathId} path={page.path} />
              </p>
              <ul>
                {onPage.map((mention) => (
                  <li className="flex min-h-10 items-center justify-between gap-3 py-1" data-row key={mention.apiChange.key}>
                    <span className="flex min-w-0 flex-col items-start">
                      <code className="break-all font-mono text-xs" dir="ltr">
                        {name(mention)}
                      </code>
                      <MentionNote change={mention.apiChange} />
                    </span>
                    {action(mention, pathId)}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <ShowMore listId={id} onShow={setShown} shown={shown} total={mentions.length} />
    </>
  );
}

/** Hides mentions for the whole site, with Undo. The rows go once the checks are read again. */
const useMarkIntentional = (projectId: string, mentions: readonly Mention[], onMarked: () => void) => {
  const t = useT();
  const { count } = useFormatters();
  const { mutateAsync, isPending } = useMarkApiMentions(projectId);
  const save = async (intentional: boolean) => {
    try {
      await mutateAsync({ intentional, items: markItems(mentions) });
      return true;
    } catch {
      toast.error(t('publish.checks.intentionalError'), SHEET_TOAST);
      return false;
    }
  };
  const mark = async () => {
    onMarked();
    if (!(await save(true))) return;
    toast.success(t('publish.checks.intentionalCount', count(mentions.length)), {
      ...SHEET_TOAST,
      action: { label: t('editor.toolbar.undo'), onClick: () => void save(false) },
    });
  };
  return { mark: () => void mark(), isPending };
};

interface MarkProps {
  projectId: string;
  /** Called before a row goes, so its panel can keep the focus. */
  onMarked: () => void;
}

/** The mentions to review: each name opens the page at it. */
export function MentionsToReview({
  mentions,
  multiLang,
  label,
  versions,
  name,
  ...mark
}: MarkProps & {
  mentions: readonly Mention[];
  multiLang: boolean;
  label: string;
  versions?: ReadonlyMap<string, string>;
  name: (mention: Mention) => ReactNode;
}) {
  return (
    <>
      <MentionList
        action={(mention, pathId) => <MarkOne describedBy={pathId} mention={mention} multiLang={multiLang} {...mark} />}
        label={label}
        mentions={mentions}
        multiLang={multiLang}
        name={name}
        versions={versions}
      />
      {mentions.length >= MARK_ALL_FROM ? <MarkAll mentions={mentions} {...mark} /> : null}
    </>
  );
}

function MarkOne({
  projectId,
  mention,
  multiLang,
  describedBy,
  onMarked,
}: MarkProps & { mention: Mention; multiLang: boolean; describedBy: string }) {
  const t = useT();
  const pageName = usePageName(multiLang);
  const { mark, isPending } = useMarkIntentional(projectId, [mention], onMarked);
  return (
    <Button
      aria-describedby={describedBy}
      aria-label={t('publish.checks.intentionalFor', { name: isolate(mention.apiChange.name), title: pageName(mention) })}
      className={ROW_ACTION}
      loading={isPending}
      onClick={mark}
      size="sm"
      type="button"
      variant="ghost"
    >
      {t('publish.checks.intentional')}
    </Button>
  );
}

function MarkAll({ projectId, mentions, onMarked }: MarkProps & { mentions: readonly Mention[] }) {
  const t = useT();
  const { count } = useFormatters();
  const { mark, isPending } = useMarkIntentional(projectId, mentions, onMarked);
  const [confirming, setConfirming] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (confirming) {
    return (
      <InlineConfirm
        cancelLabel={t('common.cancel')}
        confirmLabel={t('publish.checks.markAll')}
        loading={isPending}
        onCancel={() => {
          flushSync(() => setConfirming(false));
          button.current?.focus();
        }}
        onConfirm={mark}
        question={`${t('publish.checks.markAllQuestion', count(mentions.length))} ${t('publish.checks.intentionalAllConfirm')}`}
      />
    );
  }
  return (
    <Button className="self-start pointer-coarse:min-h-11" onClick={() => setConfirming(true)} ref={button} size="sm" type="button" variant="outline">
      {t('publish.checks.intentionalAll', { count: count(mentions.length).count })}
    </Button>
  );
}

/** What the team marked as intentional. Under mentions still to review it is one
 *  closed line; on its own the row above already counts it. */
export function IntentionalMentions({
  projectId,
  mentions,
  multiLang,
  collapsed,
  onRemove,
}: {
  projectId: string;
  mentions: readonly Mention[];
  multiLang: boolean;
  collapsed: boolean;
  /** Called before the row goes, so its panel can keep the focus. */
  onRemove: () => void;
}) {
  const t = useT();
  const { count } = useFormatters();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const label = t('publish.checks.intentionalCount', count(mentions.length));
  const shown = open || !collapsed;
  return (
    <div className="flex flex-col gap-3" data-intentional>
      {collapsed ? (
        <button
          aria-controls={panelId}
          aria-expanded={open}
          className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-4 rounded-sm text-start text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
          onClick={() => setOpen((value) => !value)}
          type="button"
        >
          {label}
          <ChevronDown aria-hidden className={cn('size-4 shrink-0 transition-transform', open && 'rotate-180')} />
        </button>
      ) : null}
      <div className="flex flex-col gap-3" hidden={!shown} id={panelId}>
        <MentionList
          action={(mention, pathId) => (
            <RemoveMark describedBy={pathId} mention={mention} multiLang={multiLang} onRemove={onRemove} projectId={projectId} />
          )}
          label={label}
          mentions={mentions}
          multiLang={multiLang}
        />
      </div>
    </div>
  );
}

function RemoveMark({
  projectId,
  mention,
  multiLang,
  describedBy,
  onRemove,
}: {
  projectId: string;
  mention: Mention;
  multiLang: boolean;
  describedBy: string;
  onRemove: () => void;
}) {
  const t = useT();
  const pageName = usePageName(multiLang);
  const { mutateAsync, isPending } = useMarkApiMentions(projectId);
  const remove = async () => {
    onRemove();
    try {
      await mutateAsync({ intentional: false, items: markItems([mention]) });
    } catch {
      toast.error(t('publish.checks.intentionalError'), SHEET_TOAST);
    }
  };
  return (
    <Button
      aria-describedby={describedBy}
      aria-label={t('publish.checks.intentionalRemoveFor', { name: isolate(mention.apiChange.name), title: pageName(mention) })}
      className={ROW_ACTION}
      loading={isPending}
      onClick={() => void remove()}
      size="sm"
      type="button"
      variant="ghost"
    >
      {t('publish.checks.intentionalRemove')}
    </Button>
  );
}

export function PagePath({ id, path }: { id?: string; path: string }): ReactNode {
  return (
    <span className="break-all font-mono text-muted-foreground text-xs" dir="ltr" id={id}>
      /{path}
    </span>
  );
}
