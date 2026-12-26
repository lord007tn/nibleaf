import { ActionDialog } from '@nibleaf/design-system/components/ui/action-dialog';
import { Input } from '@nibleaf/design-system/components/ui/input';
import { Label } from '@nibleaf/design-system/components/ui/label';
import { useT } from '@nibleaf/i18n/react';
import type { ReaderProblem } from '@nibleaf/validators';
import { useId, useState } from 'react';
import { useWriteArticle } from '@/components/analytics/insights/use-write-article';
import { PAGE_TITLE_LIMIT, repeatsQuestion } from '../model/attention';

/** Why the draft wasn't created, when the person can fix it in the form. */
class DraftProblem extends Error {
  constructor(readonly key: 'overview.attention.titleMissing' | 'overview.attention.ownWords' | 'analytics.search.write.languagesError') {
    super(key);
  }
}

/**
 * Names a new page for a reader problem and opens the draft. A search term
 * (public sites only, already cleaned) starts as the title. A question asked in
 * a chat can hold private details and titles are public, so it is only shown
 * for reference: the title starts empty and can't be the question again.
 */
export function WritePageDialog({ projectId, problem, onClose }: { projectId: string; problem: ReaderProblem; onClose: () => void }) {
  const t = useT();
  const titleId = useId();
  const { subject } = problem;
  const question = subject.kind === 'question' ? subject.text : null;
  const [title, setTitle] = useState(question === null ? subject.text.slice(0, PAGE_TITLE_LIMIT) : '');
  const article = useWriteArticle(projectId, subject.language ?? undefined);

  const create = async () => {
    const name = title.trim();
    if (!name) throw new DraftProblem('overview.attention.titleMissing');
    if (question !== null && repeatsQuestion(name, question)) throw new DraftProblem('overview.attention.ownWords');
    if (!article.ready) {
      void article.languagesQuery.refetch();
      throw new DraftProblem('analytics.search.write.languagesError');
    }
    await new Promise<void>((resolve, reject) => {
      article.write({ title: name }, { onCreated: resolve, onFailed: () => reject(new Error('The draft was not created.')) });
    });
  };

  return (
    <ActionDialog
      // A long question shows in full, so on a short screen the whole dialog scrolls.
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
      cancelLabel={t('common.cancel')}
      confirmLabel={t('overview.attention.createDraft')}
      errorMessage={(error) => (error instanceof DraftProblem ? t(error.key) : null)}
      fallbackErrorMessage={t('analytics.search.write.failed')}
      initialFocus="content"
      onConfirm={create}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      title={t('overview.attention.write')}
    >
      {question === null ? null : (
        <p className="break-words text-muted-foreground text-sm" dir="auto">
          {question}
        </p>
      )}
      <div className="flex min-w-0 flex-col gap-1.5">
        <Label htmlFor={titleId}>{t('editor.pageTitlePlaceholder')}</Label>
        <Input
          autoComplete="off"
          autoFocus
          dir="auto"
          id={titleId}
          maxLength={PAGE_TITLE_LIMIT}
          onChange={(event) => setTitle(event.target.value)}
          value={title}
        />
      </div>
    </ActionDialog>
  );
}
