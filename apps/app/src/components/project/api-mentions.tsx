import { Button } from '@nibleaf/design-system/components/ui/button';
import { useConfirm } from '@nibleaf/design-system/components/ui/confirm';
import { DataList, DataListItem } from '@nibleaf/design-system/components/ui/data-list';
import { cn } from '@nibleaf/design-system/lib/utils';
import { useLocale, useT } from '@nibleaf/i18n/react';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { useMarkApiMentions } from '@/hooks/api/api-mentions';
import type { PublishCheck } from '@/hooks/api/types';
import { localeTag, useFormatters } from '@/lib/format';
import { languageName } from '@/lib/language-name';

type ApiChange = NonNullable<PublishCheck['apiChange']>;
interface Mention {
  pageId: string;
  changeKey: string;
}

/** Mentions shown before "Show more". */
export const FIRST_ROWS = 5;

/** Keeps a name's own direction inside a translated sentence. */
const isolate = (value: string) => `\u2068${value}\u2069`;

/** A page as its buttons name it: its title, and its language on a site with several. */
const usePageName = (multiLang: boolean) => {
  const { locale, t } = useLocale();
  return ({ title, languageCode }: { title: string; languageCode: string }) => {
    const name = title.trim() || t('editor.untitled');
    return isolate(multiLang && languageCode ? `${name} (${languageName(languageCode, undefined, locale)})` : name);
  };
};

/** The outdated name, and what happened to it. */
export function ApiMentionDetails({ change }: { change: ApiChange }) {
  const { locale, t } = useLocale();
  const typeText = ({ names, format, list }: NonNullable<ApiChange['from']>) => {
    const joined = new Intl.ListFormat(localeTag(locale), { type: 'disjunction' }).format(names.map(isolate));
    const type = format ? `${joined} (${isolate(format)})` : joined;
    return list ? t('publish.checks.apiTypeArray', { type }) : type;
  };
  return (
    <span className="flex flex-col items-start gap-0.5">
      <code className="break-all rounded bg-muted px-1 py-0.5 text-foreground text-xs" dir="ltr">
        {change.name}
      </code>
      <span>
        {change.change === 'type' && change.from && change.to
          ? t('publish.checks.apiTypeChanged', { from: typeText(change.from), to: typeText(change.to) })
          : t('publish.checks.apiRemoved')}
      </span>
      {change.suggestion ? <span>{t('publish.checks.apiSuggestion', { name: isolate(change.suggestion) })}</span> : null}
    </span>
  );
}

/** Shows the rest of a list and moves on to its next row. */
export function ShowMoreRows({ listId, onShow }: { listId: string; onShow: () => void }) {
  const t = useT();
  const show = () => {
    flushSync(onShow);
    document.getElementById(listId)?.children[FIRST_ROWS]?.querySelector<HTMLElement>('a, button')?.focus();
  };
  return (
    <Button className="self-start" onClick={show} size="sm" type="button" variant="ghost">
      {t('publish.questions.showMore')}
    </Button>
  );
}

/** Hides mentions for the whole site, with Undo. The row goes once the checks are read again. */
export function MarkIntentional({
  projectId,
  mentions,
  page,
  describedBy,
  onMarked,
}: {
  projectId: string;
  mentions: readonly Mention[];
  /** One row: the name and page its button is about. Without it, all of them. */
  page?: { name: string; title: string; languageCode: string; multiLang: boolean };
  describedBy?: string;
  /** Called before the row goes, so its panel can keep the focus. */
  onMarked: () => void;
}) {
  const t = useT();
  const { count } = useFormatters();
  const confirm = useConfirm();
  const pageName = usePageName(page?.multiLang ?? false);
  const { mutateAsync, isPending } = useMarkApiMentions(projectId);
  const label = page ? t('publish.checks.intentional') : t('publish.checks.intentionalAll', { count: count(mentions.length).count });
  const save = async (intentional: boolean) => {
    try {
      await mutateAsync({ intentional, items: [...mentions] });
      return true;
    } catch {
      toast.error(t('publish.checks.intentionalError'));
      return false;
    }
  };
  const mark = async () => {
    if (!page && !(await confirm({ title: label, description: t('publish.checks.intentionalAllConfirm'), confirmLabel: label }))) return;
    onMarked();
    if (!(await save(true))) return;
    toast.success(t('publish.checks.intentionalDone'), { action: { label: t('editor.toolbar.undo'), onClick: () => void save(false) } });
  };
  return (
    <Button
      aria-describedby={describedBy}
      aria-label={page ? t('publish.checks.intentionalFor', { name: isolate(page.name), title: pageName(page) }) : undefined}
      className="min-h-9"
      loading={isPending}
      onClick={() => void mark()}
      size="sm"
      type="button"
      variant="outline"
    >
      {label}
    </Button>
  );
}

/** What the team marked as intentional. Opening it only shows it; each mark is
 *  removed by its own button. */
export function IntentionalMentions({
  projectId,
  mentions,
  multiLang,
  onRemove,
}: {
  projectId: string;
  mentions: readonly PublishCheck[];
  multiLang: boolean;
  /** Called before the row goes, so its panel can keep the focus. */
  onRemove: () => void;
}) {
  const t = useT();
  const { count } = useFormatters();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? mentions : mentions.slice(0, FIRST_ROWS);
  return (
    <div className="flex flex-col gap-2" data-intentional>
      <Button
        aria-controls={listId}
        aria-expanded={open}
        className="h-auto min-h-8 self-start whitespace-normal text-start text-muted-foreground"
        onClick={() => setOpen((value) => !value)}
        size="sm"
        type="button"
        variant="ghost"
      >
        {t('publish.checks.intentionalCount', count(mentions.length))}
        <ChevronDown aria-hidden className={cn('size-4 transition-transform', open && 'rotate-180')} />
      </Button>
      <DataList aria-label={t('publish.checks.intentionalCount', count(mentions.length))} bordered hidden={!open} id={listId}>
        {visible.map((mention) => (
          <IntentionalRow
            key={`${mention.pageId}:${mention.apiChange?.key}`}
            mention={mention}
            multiLang={multiLang}
            onRemove={onRemove}
            projectId={projectId}
          />
        ))}
      </DataList>
      {open && visible.length < mentions.length ? <ShowMoreRows listId={listId} onShow={() => setShowAll(true)} /> : null}
    </div>
  );
}

function IntentionalRow({
  projectId,
  mention,
  multiLang,
  onRemove,
}: {
  projectId: string;
  mention: PublishCheck;
  multiLang: boolean;
  onRemove: () => void;
}) {
  const t = useT();
  const pathId = useId();
  const pageName = usePageName(multiLang);
  const { mutateAsync, isPending } = useMarkApiMentions(projectId);
  const { apiChange, pageId } = mention;
  if (!apiChange) return null;
  const remove = async () => {
    onRemove();
    try {
      await mutateAsync({ intentional: false, items: [{ pageId, changeKey: apiChange.key }] });
    } catch {
      toast.error(t('publish.checks.intentionalError'));
    }
  };
  return (
    <DataListItem
      badges={multiLang && mention.languageCode ? <LanguageBadge code={mention.languageCode} /> : null}
      description={<ApiMentionDetails change={apiChange} />}
      meta={<PagePath id={pathId} path={mention.path} />}
      title={<bdi>{mention.title.trim() || t('editor.untitled')}</bdi>}
      trailing={
        <Button
          aria-describedby={pathId}
          aria-label={t('publish.checks.intentionalRemoveFor', { name: isolate(apiChange.name), title: pageName(mention) })}
          className="min-h-9"
          loading={isPending}
          onClick={() => void remove()}
          size="sm"
          type="button"
          variant="outline"
        >
          {t('publish.checks.intentionalRemove')}
        </Button>
      }
      trailingLayout="stack"
    />
  );
}

export function LanguageBadge({ code }: { code: string }): ReactNode {
  return <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground text-xs uppercase">{code}</span>;
}

export function PagePath({ id, path }: { id?: string; path: string }): ReactNode {
  return (
    <span className="break-all font-mono" dir="ltr" id={id}>
      /{path}
    </span>
  );
}
