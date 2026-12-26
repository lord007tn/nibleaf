import { Button } from '@nibleaf/design-system/components/ui/button';
import { FieldError } from '@nibleaf/design-system/components/ui/form-field';
import { IconButton } from '@nibleaf/design-system/components/ui/icon-button';
import { Input } from '@nibleaf/design-system/components/ui/input';
import { Label } from '@nibleaf/design-system/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@nibleaf/design-system/components/ui/select';
import { useT } from '@nibleaf/i18n/react';
import { extractHeadings, interpolateVariables, variablesFromConfig } from '@nibleaf/shared/site';
import { READER_CHECK_LIMIT, READER_CHECK_TARGET_LIMIT, type ReaderCheckTarget } from '@nibleaf/validators';
import { SEARCH_QUERY_MAX_LENGTH } from '@nibleaf/validators/search';
import { useQuery } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { SHEET_TOAST } from '@/components/project/check-row';
import { friendlyErrorMessage } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { pageQueryOptions } from '@/hooks/api/query-options';
import type { Language, PageNode, Project } from '@/hooks/api/types';
import { useCreateReaderCheck, useUpdateReaderCheck } from '../api/mutations';
import type { ReaderCheck } from '../model/results';
import { PagePicker } from './page-picker';

/** Select items need a value; this one stands for no section. */
const ANY_SECTION = '';
const MAX_SECTION_LENGTH = 300;

interface TargetDraft {
  key: number;
  target: ReaderCheckTarget;
}

/** Add a question, or change `check`. Shown in place of the row it edits. */
export function ReaderCheckForm({
  project,
  pages,
  languages,
  check,
  onClose,
}: {
  project: Project;
  pages: readonly PageNode[];
  languages: readonly Language[];
  check?: ReaderCheck;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const create = useCreateReaderCheck(project.id);
  const update = useUpdateReaderCheck(project.id);
  const [question, setQuestion] = useState(check?.question ?? '');
  const [languageCode, setLanguageCode] = useState(
    check?.languageCode ?? languages.find((language) => language.isDefault)?.code ?? languages[0]?.code ?? '',
  );
  const [targets, setTargets] = useState<TargetDraft[]>(() => (check?.targets ?? [{ pageId: '' }]).map((target, key) => ({ key, target })));
  const [duplicate, setDuplicate] = useState(false);
  const saving = create.isPending || update.isPending;
  const languageOptions = languages.map((language) => ({ value: language.code, label: language.label }));

  const setTarget = (key: number, target: ReaderCheckTarget) => setTargets((list) => list.map((item) => (item.key === key ? { key, target } : item)));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const body = { question, languageCode, targets: targets.map((item) => item.target) };
    try {
      if (check) await update.mutateAsync({ id: check.id, ...body });
      else await create.mutateAsync(body);
      onClose();
    } catch (error) {
      const reason = error instanceof ApiResponseError ? error.reason : undefined;
      if (reason === 'reader_check_duplicate') setDuplicate(true);
      else if (reason === 'reader_check_limit') toast.error(t('publish.questions.limit', { count: READER_CHECK_LIMIT }), SHEET_TOAST);
      else toast.error(friendlyErrorMessage(t, error, 'publish.questions.saveFailed'), SHEET_TOAST);
    }
  };

  const cancelOnEscape = (event: KeyboardEvent<HTMLFormElement>) => {
    // A list opened from this form is outside its element and closes itself.
    if (event.key !== 'Escape' || !event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    // Only the form closes, not the Publish panel around it.
    event.stopPropagation();
    onClose();
  };

  const chosen = targets.map(({ target }) => JSON.stringify([target.pageId, target.sectionId]));
  const complete = question.trim() !== '' && targets.every(({ target }) => target.pageId) && new Set(chosen).size === chosen.length;

  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: it only watches the Escape its fields' keydowns bubble up; Cancel does the same.
    <form className="flex flex-col gap-4 py-2" onKeyDown={cancelOnEscape} onSubmit={save}>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-question`}>{t('publish.questions.question')}</Label>
        <Input
          aria-describedby={duplicate ? `${id}-question-error` : undefined}
          aria-invalid={duplicate || undefined}
          autoFocus
          dir="auto"
          id={`${id}-question`}
          maxLength={SEARCH_QUERY_MAX_LENGTH}
          onChange={(event) => {
            setQuestion(event.target.value);
            setDuplicate(false);
          }}
          value={question}
        />
        <FieldError errors={duplicate ? [t('publish.questions.duplicate')] : []} id={`${id}-question-error`} role="alert" />
      </div>
      {languages.length > 1 ? (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-language`}>{t('publish.questions.language')}</Label>
          <Select
            items={languageOptions}
            onValueChange={(value) => {
              setLanguageCode(value ?? languageCode);
              setDuplicate(false);
            }}
            value={languageCode}
          >
            <SelectTrigger className="w-full" id={`${id}-language`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {languageOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  <bdi>{option.label}</bdi>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {targets.map(({ key, target }) => (
        <TargetFields
          id={`${id}-target-${key}`}
          key={key}
          languageCode={languageCode}
          languages={languages}
          onChange={(next) => setTarget(key, next)}
          onRemove={targets.length > 1 ? () => setTargets((list) => list.filter((item) => item.key !== key)) : undefined}
          pages={pages}
          project={project}
          target={target}
        />
      ))}
      {targets.length < READER_CHECK_TARGET_LIMIT ? (
        <Button
          className="self-start"
          onClick={() => setTargets((list) => [...list, { key: Math.max(...list.map((item) => item.key)) + 1, target: { pageId: '' } }])}
          size="sm"
          type="button"
          variant="ghost"
        >
          <Plus aria-hidden /> {t('publish.questions.addPage')}
        </Button>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!complete} loading={saving} size="sm" type="submit" variant="outline">
          {t('publish.questions.save')}
        </Button>
        <Button onClick={onClose} size="sm" type="button" variant="ghost">
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

/** One page that answers the question and, when it has headings, the section. */
function TargetFields({
  id,
  project,
  pages,
  languages,
  languageCode,
  target,
  onChange,
  onRemove,
}: {
  id: string;
  project: Project;
  pages: readonly PageNode[];
  languages: readonly Language[];
  /** The reader's language. */
  languageCode: string;
  target: ReaderCheckTarget;
  onChange: (target: ReaderCheckTarget) => void;
  onRemove?: () => void;
}) {
  const t = useT();
  const known = pages.some((page) => page.id === target.pageId);
  const page = useQuery(pageQueryOptions(project.id, known ? target.pageId : undefined));
  const content = page.data?.content;
  const sections = useMemo(() => {
    // Published pages have their variables filled in, which changes heading ids.
    const headings = extractHeadings(interpolateVariables(content ?? '', variablesFromConfig(project.config)))
      .filter((heading) => heading.depth > 1 && heading.text && heading.id && heading.id.length <= MAX_SECTION_LENGTH)
      .map((heading) => ({ value: heading.id, label: heading.text.slice(0, MAX_SECTION_LENGTH) }));
    // A saved section stays selected while the page loads, and after its heading is gone.
    const saved = target.sectionId && target.sectionTitle ? { value: target.sectionId, label: target.sectionTitle } : null;
    return saved && !headings.some((heading) => heading.value === saved.value) ? [saved, ...headings] : headings;
  }, [content, project.config, target.sectionId, target.sectionTitle]);
  const options = [{ value: ANY_SECTION, label: t('publish.questions.anySection') }, ...sections];
  return (
    <div className="grid gap-3">
      <div className="grid gap-2">
        <Label htmlFor={`${id}-page`}>{t('publish.questions.page')}</Label>
        <div className="flex min-w-0 items-center gap-1">
          <div className="min-w-0 flex-1">
            <PagePicker
              firstLanguage={languageCode}
              id={`${id}-page`}
              label={t('publish.questions.page')}
              languages={languages}
              onChange={(pageId) => {
                if (pageId !== target.pageId) onChange({ pageId });
              }}
              pages={pages}
              value={target.pageId}
            />
          </div>
          {onRemove ? (
            <IconButton label={t('publish.questions.removePage')} onClick={onRemove} size="icon-sm" type="button" variant="ghost">
              <X aria-hidden />
            </IconButton>
          ) : null}
        </div>
      </div>
      {known && (sections.length > 0 || page.isPending) ? (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-section`}>{t('publish.questions.section')}</Label>
          <Select
            disabled={page.isPending}
            items={options}
            onValueChange={(value) => {
              const section = sections.find((option) => option.value === value);
              onChange({ pageId: target.pageId, ...(section ? { sectionId: section.value, sectionTitle: section.label } : {}) });
            }}
            value={target.sectionId ?? ANY_SECTION}
          >
            <SelectTrigger className="w-full" id={`${id}-section`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  <bdi>{option.label}</bdi>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </div>
  );
}
