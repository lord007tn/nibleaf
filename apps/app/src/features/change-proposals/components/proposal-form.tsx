import { Button } from '@nibleaf/design-system/components/ui/button';
import { FieldError } from '@nibleaf/design-system/components/ui/form-field';
import { Input } from '@nibleaf/design-system/components/ui/input';
import { Label } from '@nibleaf/design-system/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@nibleaf/design-system/components/ui/select';
import { Skeleton } from '@nibleaf/design-system/components/ui/skeleton';
import { Textarea } from '@nibleaf/design-system/components/ui/textarea';
import { useT } from '@nibleaf/i18n/react';
import { useBlocker, useNavigate } from '@tanstack/react-router';
import { type FormEvent, lazy, type ReactElement, Suspense, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SourceRewriteNotice } from '@/components/editor/source-rewrite-notice';
import type { RewrittenPart } from '@/components/editor/source-splice';
import type { EditorDraftHandle } from '@/components/editor/tiptap-editor';
import { useConfirmSettingsDiscard } from '@/components/project-settings/shared';
import { friendlyErrorMessage } from '@/hooks/api';
import { type ProposalText, textChanged } from '../model/proposals';

// Tiptap is large, and the title and approver can be filled in while it loads.
const TiptapEditor = lazy(() => import('@/components/editor/tiptap-editor').then((module) => ({ default: module.TiptapEditor })));
const MarkdownSourceEditor = lazy(() =>
  import('@/components/editor/markdown-source-editor').then((module) => ({ default: module.MarkdownSourceEditor })),
);
const SourceRewriteDialog = lazy(() => import('@/components/editor/source-rewrite-dialog'));

/** The editor marks an edit before it is serialized; the form reads it on send or leave. */
const ignoreEdit = () => undefined;

interface Approver {
  value: string;
  label: string;
}

/** Write a proposal, or change one that is still open. Both send the page's
 *  whole text; the editor shows a private copy, never the shared draft. */
export function ProposalForm({
  projectId,
  initial,
  initialReviewerId,
  direction,
  languageCode,
  approvers,
  withNote,
  onSend,
  cancel,
}: {
  projectId: string;
  initial: ProposalText;
  initialReviewerId?: string;
  direction: 'LTR' | 'RTL';
  languageCode: string;
  approvers: readonly Approver[];
  withNote: boolean;
  onSend: (values: ProposalText & { reviewerId: string; note?: string }) => Promise<{ id: string }>;
  /** Where Cancel leads: a router link. */
  cancel: ReactElement;
}) {
  const t = useT();
  const id = useId();
  const navigate = useNavigate();
  const confirmDiscard = useConfirmSettingsDiscard();
  // The page can be read again while the form is open; the form keeps what it started from.
  const [start] = useState(initial);
  const [startReviewer] = useState(() => {
    if (approvers.some((approver) => approver.value === initialReviewerId)) return initialReviewerId ?? '';
    return approvers.length === 1 ? (approvers[0]?.value ?? '') : '';
  });
  const [title, setTitle] = useState(start.title);
  const [description, setDescription] = useState(start.description ?? '');
  const [content, setContent] = useState(start.content);
  const [reviewerId, setReviewerId] = useState(startReviewer);
  const [note, setNote] = useState('');
  const [markdown, setMarkdown] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [sending, setSending] = useState(false);
  // Markdown the editor changed that the writer did not edit, and whether they have been told.
  const [rewritten, setRewritten] = useState<readonly RewrittenPart[]>([]);
  const untold = useRef<readonly RewrittenPart[]>([]);
  const told = useRef<ReadonlySet<string>>(new Set());
  const [reviewed, setReviewed] = useState<readonly RewrittenPart[] | null>(null);
  const latestContent = useRef(start.content);
  const sent = useRef(false);
  const draftRef = useRef<EditorDraftHandle | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const approverRef = useRef<HTMLButtonElement>(null);
  const dir = direction === 'RTL' ? 'rtl' : 'ltr';

  const changeContent = (value: string) => {
    latestContent.current = value;
    setContent(value);
  };
  const changeRewritten = (parts: readonly RewrittenPart[]) => {
    untold.current = parts.filter(({ before }) => !told.current.has(before));
    setRewritten(parts);
  };
  const acknowledge = () => {
    told.current = new Set([...told.current, ...untold.current.map(({ before }) => before)]);
    untold.current = [];
  };
  const editSource = () => {
    acknowledge();
    setReviewed(null);
    setMarkdown(true);
  };
  const read = (): ProposalText => {
    draftRef.current?.flush();
    return { title, description: description || null, content: latestContent.current };
  };
  const isDirty = () => !sent.current && (textChanged(start, read()) || note.trim() !== '' || reviewerId !== startReviewer);

  useBlocker({
    shouldBlockFn: async () => isDirty() && !(await confirmDiscard()),
    enableBeforeUnload: isDirty,
  });

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (sending) return;
    setAttempted(true);
    if (!title.trim()) return titleRef.current?.focus();
    if (!reviewerId) return approverRef.current?.focus();
    // Sending is what saves the last edit, so this can be the first the writer hears of it.
    const text = read();
    if (untold.current.length > 0) return setReviewed(untold.current);
    setSending(true);
    try {
      const { id: proposalId } = await onSend({ ...text, reviewerId, ...(note.trim() ? { note: note.trim() } : {}) });
      sent.current = true;
      await navigate({ to: '/app/projects/$projectId/proposals/$proposalId', params: { projectId, proposalId } });
    } catch (error) {
      // Everything written stays in the form.
      toast.error(friendlyErrorMessage(t, error, 'proposals.sendFailed'));
    } finally {
      setSending(false);
    }
  };

  const titleMissing = attempted && !title.trim();
  const approverMissing = attempted && !reviewerId;
  return (
    <form className="flex flex-col gap-6" noValidate onSubmit={send}>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-title`}>{t('proposals.field.title')}</Label>
        <Input
          aria-describedby={titleMissing ? `${id}-title-error` : undefined}
          aria-invalid={titleMissing || undefined}
          // Focused from Send, far below: stops under the sticky top bar, with its label.
          className="scroll-mt-28"
          dir={dir}
          id={`${id}-title`}
          lang={languageCode}
          maxLength={200}
          onChange={(event) => setTitle(event.target.value)}
          ref={titleRef}
          value={title}
        />
        <FieldError errors={titleMissing ? [t('proposals.titleRequired')] : []} id={`${id}-title-error`} role="alert" />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-description`}>{t('proposals.field.description')}</Label>
        <Textarea
          dir={dir}
          id={`${id}-description`}
          lang={languageCode}
          maxLength={500}
          onChange={(event) => setDescription(event.target.value)}
          value={description}
        />
      </div>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="sr-only">{t('proposals.field.text')}</legend>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span aria-hidden className="font-medium text-sm">
            {t('proposals.field.text')}
          </span>
          <Button onClick={() => setMarkdown((value) => !value)} size="sm" type="button" variant="ghost">
            {t(markdown ? 'editor.backToVisual' : 'editor.editSource')}
          </Button>
        </div>
        <Suspense fallback={<Skeleton className="h-96" />}>
          {markdown ? (
            <div className="flex h-96 overflow-hidden rounded-md border border-input-edge">
              <MarkdownSourceEditor
                dir={dir}
                label={t('editor.markdownPlaceholder')}
                onChange={(value) => {
                  changeContent(value);
                  // Put back by hand: nothing to say any more.
                  changeRewritten(rewritten.filter(({ before }) => !value.includes(before)));
                }}
                placeholder={t('editor.markdownPlaceholder')}
                value={content}
              />
            </div>
          ) : (
            // Side padding leaves room for the block handle, which sits beside the text.
            <div className="min-h-96 rounded-md border border-input-edge px-4 focus-within:border-ring sm:px-14">
              <TiptapEditor
                dir={dir}
                draftRef={draftRef}
                lang={languageCode}
                onChange={changeContent}
                onEdit={ignoreEdit}
                onSourceRewrite={changeRewritten}
                value={content}
              />
            </div>
          )}
        </Suspense>
        <SourceRewriteNotice onDismiss={acknowledge} onEditSource={editSource} parts={markdown ? [] : rewritten} />
        {reviewed ? (
          <Suspense fallback={null}>
            <SourceRewriteDialog
              onClose={() => setReviewed(null)}
              onEditSource={editSource}
              onKeep={() => {
                acknowledge();
                setReviewed(null);
              }}
              parts={reviewed}
            />
          </Suspense>
        ) : null}
      </fieldset>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-approver`}>{t('proposals.approver')}</Label>
        {approvers.length > 0 ? (
          <Select items={approvers} onValueChange={(value) => setReviewerId(value ?? '')} value={reviewerId || null}>
            <SelectTrigger
              aria-describedby={approverMissing ? `${id}-approver-error` : undefined}
              aria-invalid={approverMissing || undefined}
              className="w-full scroll-mt-28"
              id={`${id}-approver`}
              ref={approverRef}
            >
              <SelectValue placeholder={t('proposals.chooseApprover')} />
            </SelectTrigger>
            <SelectContent>
              {approvers.map((approver) => (
                <SelectItem key={approver.value} value={approver.value}>
                  <bdi>{approver.label}</bdi>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <p className="text-sm">{t('proposals.noApprovers')}</p>
        )}
        <FieldError
          errors={approverMissing && approvers.length > 0 ? [t('proposals.approverRequired')] : []}
          id={`${id}-approver-error`}
          role="alert"
        />
      </div>
      {withNote ? (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-note`}>{t('proposals.field.note')}</Label>
          <Textarea id={`${id}-note`} maxLength={1000} onChange={(event) => setNote(event.target.value)} value={note} />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={approvers.length === 0} loading={sending} type="submit">
          {t('proposals.send')}
        </Button>
        <Button nativeButton={false} render={cancel} variant="ghost">
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}
