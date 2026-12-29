import { ActionDialog } from '@nibleaf/design-system/components/ui/action-dialog';
import { Button } from '@nibleaf/design-system/components/ui/button';
import { Callout } from '@nibleaf/design-system/components/ui/callout';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@nibleaf/design-system/components/ui/dialog';
import { Input } from '@nibleaf/design-system/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@nibleaf/design-system/components/ui/select';
import { useLocale } from '@nibleaf/i18n/react';
import { LANGUAGE_CATALOG } from '@nibleaf/shared/languages';
import { deriveSiteSlug } from '@nibleaf/shared/site-slug';
import { type CreateProjectBody, createProjectBody, projectSlug } from '@nibleaf/validators';
import { useStore } from '@tanstack/react-form';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { FormField } from '@/components/ui/form-field';
import { env } from '@/env';
import { useCreateProject, useOrganizationProjects } from '@/hooks/api';
import { ApiResponseError } from '@/hooks/api/client-helpers';
import { useProjectAvailability } from '@/hooks/api/project-availability';
import { useServerDraftForm } from '@/lib/forms/use-server-draft';

const languageOptions = LANGUAGE_CATALOG.map((language) => ({ value: language.code, label: language.native }));

/**
 * How a create ended, recorded only while the dialog still owned it: the site
 * exists (`created`, with where to go); it was refused before any request
 * (`invalid`); or it failed, with the address the server refused if it did.
 * Whether the draft is settled on a created site is never recorded: it is read
 * live, right before each effect that depends on it.
 */
type Ended =
  | { kind: 'created'; project: { id: string; firstPageId?: string | null }; importInstead: boolean }
  | { kind: 'invalid' }
  | { kind: 'failed'; refusal?: { slug: string; suggestion: string } };

/**
 * Who a create is for, taken when Create is pressed (before validation) and
 * kept to the end: the dialog opening, the organization epoch and the draft
 * generation; and how it ended (`Ended`).
 */
type Owner = { opening: number; epoch: number; generation: number; ended?: Ended };

type CreateProblem = { owner: Owner; failure?: string; refusal?: { slug: string; suggestion: string } };

type NewProjectDialogProps = { open: boolean; onOpenChange: (open: boolean) => void; organizationId: string; organizationName?: string };

export function NewProjectDialog({ open, onOpenChange, organizationId, organizationName }: NewProjectDialogProps) {
  const { locale, t } = useLocale();
  const create = useCreateProject();
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [editingAddress, setEditingAddress] = useState(false);
  const [addressEdited, setAddressEdited] = useState(false);
  const [problem, setProblem] = useState<CreateProblem | null>(null);
  const [generation, setGeneration] = useState(0);
  /** The create whose site this opening moved on to; its close starts the dialog over. */
  const completed = useRef<Owner | undefined>(undefined);
  /** The latest Create press, whose end the dialog asks about (`isCurrentAction`). */
  const lastAction = useRef<Owner | undefined>(undefined);
  // Which opening of the dialog this is (`open` changes) and which organization
  // epoch (`organizationId` changes, so A → B → A counts twice). Counted while
  // rendering, so they move even while React keeps the dialog hidden
  // (<Activity> runs no effects then).
  const [seen, setSeen] = useState({ open, organizationId, opening: 0, epoch: 0 });
  let { opening, epoch } = seen;
  if (seen.open !== open || seen.organizationId !== organizationId) {
    if (seen.open !== open) opening += 1;
    if (seen.organizationId !== organizationId) epoch += 1;
    setSeen({ open, organizationId, opening, epoch });
  }
  const seenNow = useRef({ opening, epoch });
  useLayoutEffect(() => {
    seenNow.current = { opening, epoch };
  }, [opening, epoch]);
  /** The create in flight, if any. */
  const attempt = useRef<Owner | undefined>(undefined);
  // Whether the dialog is on screen (React can keep it hidden in an <Activity>).
  const shown = useRef(false);
  useLayoutEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const destination = useRef<'editor' | 'import'>('editor');
  const projects = useOrganizationProjects(organizationId);
  const draft = useServerDraftForm({
    identity: [organizationId, generation],
    source: {
      name: '',
      slug: '',
      language: (LANGUAGE_CATALOG.find((language) => language.code === (locale === 'zh-CN' ? 'zh' : locale))?.code ?? 'en') as NonNullable<
        CreateProjectBody['language']
      >,
      starter: 'product-docs' as NonNullable<CreateProjectBody['starter']>,
    },
    // Records how the create ended, while the dialog owns it; `createSite` applies it.
    onSubmit: async (submitted, save) => {
      const owner = attempt.current;
      if (!owner) return 'failed';
      const owns = () => save.isCurrent() && stillOwns(owner);
      if (!ready) {
        owner.ended = { kind: 'invalid' };
        return 'invalid';
      }
      if (owns()) setProblem(null);
      const importInstead = destination.current === 'import';
      try {
        const project = await create.mutateAsync(
          createProjectBody.parse({
            ...submitted,
            name: submitted.name.trim(),
            slug,
            organizationId,
            starter: importInstead ? 'blank' : submitted.starter,
          }),
        );
        // Always reported to the draft, which keeps it for a hidden form and drops it otherwise.
        save.succeeded(submitted);
        if (!owns()) return 'failed';
        owner.ended = { kind: 'created', project, importInstead };
        return 'saved';
      } catch (error) {
        save.failed();
        if (!owns()) return 'failed';
        const refused = error instanceof ApiResponseError && error.status === 409 && error.reason === 'slug_taken';
        const suggestion = error instanceof ApiResponseError && typeof error.details?.suggestedSlug === 'string' ? error.details.suggestedSlug : '';
        owner.ended = { kind: 'failed', refusal: refused ? { slug, suggestion } : undefined };
        return 'failed';
      }
    },
  });
  const { form, isSaving: pending } = draft;
  /**
   * Whether the dialog still owns a create: on screen, in the same opening,
   * organization epoch and draft generation as when Create was pressed. Read
   * live after each await, right before the effects it allows.
   */
  const stillOwns = (owner: Owner) =>
    shown.current &&
    seenNow.current.opening === owner.opening &&
    seenNow.current.epoch === owner.epoch &&
    draft.settlement().generation === owner.generation;
  // A result may have been applied just before the caller changes identity.
  // Keep its message and refused address local to that owner, rather than
  // writing the refused address into a draft that can outlive the opening.
  const ownedProblem =
    problem && problem.owner.opening === opening && problem.owner.epoch === epoch && problem.owner.generation === draft.settlement().generation
      ? problem
      : null;
  const refusal = ownedProblem?.refusal;
  const values = useStore(form.store, (state) => state.values);
  const name = values.name.trim();
  const derived = deriveSiteSlug(name);
  const showAddress = Boolean(refusal) || editingAddress || addressEdited || (Boolean(name) && derived.needsCustomAddress);
  const typedSlug = refusal?.slug ?? (addressEdited ? values.slug : undefined);
  const validSlug = typedSlug === undefined || projectSlug.safeParse(typedSlug).success;
  const [checked, setChecked] = useState({ name, slug: typedSlug });
  useEffect(() => {
    const timer = setTimeout(() => setChecked({ name, slug: typedSlug }), 250);
    return () => clearTimeout(timer);
  }, [name, typedSlug]);
  const current = checked.name === name && checked.slug === typedSlug;
  const availability = useProjectAvailability(
    organizationId,
    checked.name,
    checked.slug,
    open && !pending && Boolean(name) && name.length <= 120 && validSlug && current,
  );
  const result = current ? availability.data : undefined;
  const slug = typedSlug ?? result?.suggestion ?? (name ? derived.slug : 'site');
  // Without a base domain the site is served at `/sites/<id>`, and the id does not exist yet: show the name alone.
  const baseDomain = env.VITE_SITE_BASE_DOMAIN?.replace(/^\*\./, '').replace(/\.$/, '');
  const taken = Boolean(refusal || (result && !result.available && (addressEdited || !result.suggestion)));
  const suggestion = refusal?.suggestion ?? result?.suggestion;
  const nameTaken =
    projects.data?.some((site) => site.name.trim().normalize('NFC').toLocaleLowerCase() === name.normalize('NFC').toLocaleLowerCase()) ?? false;
  const ready = Boolean(name && validSlug && result && !nameTaken && !taken && !availability.isFetching && !availability.isError);
  // Why Continue can't be pressed yet. An empty name is the one case with no message of its own on the form.
  const continueReason = !ready && !pending && !name ? t('newSite.reason.name') : undefined;

  /**
   * The step-2 action, where a create has its effects, after its last await
   * and only while the dialog still owns it (`stillOwns`, read live): a created
   * site toasts; if the draft is settled on it (read live too) it navigates and
   * resolves, and the dialog closes; a newer value keeps the dialog open with
   * it. A failure shows here, or on the address step for a refused address.
   * A create the dialog no longer owns (hidden, closed and opened again,
   * another organization) has no effect: the dialog only stops being busy.
   * The dialog checks again before it closes or shows the error
   * (`isCurrentAction`), since it has an await of its own after this one.
   */
  const createSite = async () => {
    const owner: Owner = { opening, epoch, generation: draft.settlement().generation };
    lastAction.current = owner;
    // A create from an earlier opening still runs: this press starts nothing.
    if (attempt.current) return;
    attempt.current = owner;
    try {
      await draft.submit();
    } finally {
      attempt.current = undefined;
    }
    const end = owner.ended;
    if (!end || !stillOwns(owner)) return;
    if (end.kind === 'created') {
      toast.success(t('newSite.created'));
      // Moving on would drop a value newer than the site: stay, with the draft.
      if (!draft.settlement().settled) return;
      const { project, importInstead } = end;
      if (importInstead) {
        void navigate({ to: '/app/projects/$projectId/settings', params: { projectId: project.id }, search: { section: 'contentImport' } });
      } else {
        void navigate({
          to: '/app/projects/$projectId/editor',
          params: { projectId: project.id },
          search: { page: project.firstPageId ?? undefined },
        });
      }
      completed.current = owner;
      return;
    }
    if (end.kind === 'failed') {
      const { refusal } = end;
      setProblem(refusal ? { owner, refusal } : { owner, failure: t('newSite.error') });
    }
    throw new Error('Site creation was not saved');
  };
  /**
   * Asked by the dialog right before it closes on a success or shows a
   * failure: the latest press still owns what the dialog shows, and a success
   * closes only onto a created site the draft is still settled on.
   */
  const actionStillOwned = ({ ok }: { ok: boolean }) => {
    const owner = lastAction.current;
    if (!owner || !stillOwns(owner)) return false;
    return ok ? owner.ended?.kind === 'created' && draft.settlement().settled : true;
  };
  const description = organizationName ? t('newSite.descInOrganization', { org: organizationName }) : t('newSite.desc');

  if (step === 2 && !refusal)
    return (
      <ActionDialog
        open={open}
        onOpenChange={(next) => {
          onOpenChange(next);
          const done = completed.current;
          if (next || !done) return;
          completed.current = undefined;
          // The next opening starts over for a new site: only for the one this
          // opening created, while the draft is still settled on it.
          if (stillOwns(done) && draft.settlement().settled) {
            setGeneration((value) => value + 1);
            setStep(1);
            setAddressEdited(false);
            setEditingAddress(false);
            setProblem(null);
          }
        }}
        title={t('newSite.startingPoint')}
        description={description}
        confirmLabel={t('newSite.create')}
        cancelLabel={t('common.cancel')}
        pendingLabel={t('newSite.creating')}
        onConfirm={createSite}
        isCurrentAction={actionStillOwned}
        fallbackErrorMessage={t('newSite.error')}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
      >
        <fieldset className="grid min-w-0 gap-3" disabled={pending}>
          <legend className="sr-only">{t('newSite.startingPoint')}</legend>
          {(
            [
              ['product-docs', 'newSite.productDocs', 'newSite.productDocsDesc'],
              ['help-center', 'newSite.helpCenter', 'newSite.helpCenterDesc'],
              ['blank', 'newSite.blank', 'newSite.blankDesc'],
            ] as const
          ).map(([value, title, copy]) => (
            <label
              key={value}
              className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:ring-2 has-focus-visible:ring-ring"
            >
              <input
                type="radio"
                name="starter"
                value={value}
                checked={values.starter === value}
                onChange={() => form.setFieldValue('starter', value)}
                className="mt-1 size-4 shrink-0 accent-primary"
              />
              <span className="min-w-0">
                <span className="block font-medium text-sm">{t(title)}</span>
                <span className="block text-muted-foreground text-sm">{t(copy)}</span>
              </span>
            </label>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outline" onClick={() => setStep(1)}>
              {t('common.back')}
            </Button>
            <Button
              type="button"
              variant="link"
              onClick={(event) => {
                destination.current = 'import';
                event.currentTarget.form?.requestSubmit();
              }}
            >
              {t('newSite.importInstead')}
            </Button>
          </div>
        </fieldset>
      </ActionDialog>
    );

  return (
    <Dialog open={open} onOpenChange={onOpenChange} disablePointerDismissal={pending}>
      <DialogContent showCloseButton={false} aria-busy={pending || undefined} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form
          noValidate
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready) return;
            setProblem(null);
            destination.current = 'editor';
            setStep(2);
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('newSite.title')}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <fieldset className="grid min-w-0 gap-4" disabled={pending}>
            <form.Field name="name">
              {(field) => (
                <FormField<string>
                  field={field}
                  label={t('newSite.name')}
                  layout="stacked"
                  description={
                    nameTaken ? (
                      <span className="text-warning" role="status">
                        {t('newSite.nameTaken')}
                      </span>
                    ) : undefined
                  }
                >
                  {({ controlProps, value, onValueChange }) => (
                    <Input
                      {...controlProps}
                      autoFocus
                      dir="auto"
                      maxLength={120}
                      value={value}
                      placeholder={t('newSite.namePlaceholder')}
                      onChange={(event) => onValueChange(event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </form.Field>
            <div className="grid min-w-0 gap-1.5">
              {showAddress ? (
                <form.Field name="slug">
                  {(field) => (
                    <FormField<string>
                      field={field}
                      label={t('newSite.address')}
                      layout="stacked"
                      description={derived.needsCustomAddress ? t('newSite.addressLatinHint') : undefined}
                    >
                      {({ controlProps, value, onValueChange }) => (
                        <Input
                          {...controlProps}
                          aria-describedby={[controlProps['aria-describedby'], 'site-address-status'].filter(Boolean).join(' ')}
                          aria-invalid={!validSlug || taken}
                          autoCapitalize="none"
                          spellCheck={false}
                          dir="ltr"
                          maxLength={63}
                          value={refusal ? refusal.slug : addressEdited ? value : slug}
                          onChange={(event) => {
                            setProblem((current) => (current === ownedProblem && current?.refusal ? null : current));
                            setStep(1);
                            setAddressEdited(true);
                            onValueChange(event.target.value);
                          }}
                        />
                      )}
                    </FormField>
                  )}
                </form.Field>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-x-2">
                  <span className="font-medium text-sm">{t('newSite.address')}</span>
                  <Button
                    variant="link"
                    type="button"
                    className="min-h-11"
                    onClick={() => {
                      form.setFieldValue('slug', slug);
                      setEditingAddress(true);
                    }}
                  >
                    {t('newSite.editAddress')}
                  </Button>
                </div>
              )}
              {baseDomain || !showAddress ? (
                <output aria-label={t('newSite.address')} className="break-all text-muted-foreground text-sm" dir="ltr">
                  {baseDomain ? `${slug}.${baseDomain}` : slug}
                </output>
              ) : null}
              <div id="site-address-status" aria-live="polite" className="break-words text-sm">
                {!validSlug ? (
                  <p className="text-destructive">{t('newSite.slugInvalid')}</p>
                ) : taken && suggestion ? (
                  <>
                    <p className="text-destructive">{t('newSite.slugTaken', { slug: suggestion })}</p>
                    <Button
                      variant="link"
                      className="min-h-11 max-w-full whitespace-normal break-all"
                      type="button"
                      onClick={() => {
                        if (suggestion) {
                          form.setFieldValue('slug', suggestion);
                          setAddressEdited(true);
                          setProblem((current) => (current === ownedProblem && current?.refusal ? null : current));
                          setStep(1);
                        }
                      }}
                    >
                      {t('newSite.useSuggestion', { slug: suggestion })}
                    </Button>
                  </>
                ) : taken ? (
                  <p className="text-destructive">{t('newSite.addressUnavailable')}</p>
                ) : name && (!current || availability.isFetching) ? (
                  <p>{t('newSite.checking')}</p>
                ) : null}
              </div>
              {availability.isError ? (
                <Callout
                  tone="danger"
                  action={
                    <Button type="button" variant="outline" onClick={() => void availability.refetch()}>
                      {t('common.retry')}
                    </Button>
                  }
                >
                  {t('newSite.checkError')}
                </Callout>
              ) : null}
            </div>
            <form.Field name="language">
              {(field) => (
                <FormField<NonNullable<CreateProjectBody['language']>> field={field} label={t('newSite.language')} layout="stacked">
                  {({ controlProps, value, onValueChange }) => (
                    <Select
                      items={languageOptions}
                      value={value}
                      onValueChange={(next) => {
                        if (next) onValueChange(next);
                      }}
                    >
                      <SelectTrigger {...controlProps} className="min-h-11 w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {languageOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
              )}
            </form.Field>
          </fieldset>
          {ownedProblem?.failure ? (
            <Callout tone="danger" urgent>
              {ownedProblem.failure}
            </Callout>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              focusableWhenDisabled
              onClick={() => {
                onOpenChange(false);
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              disabled={!ready || pending}
              disabledReason={continueReason}
              focusableWhenDisabled
              loading={pending}
              loadingText={t('newSite.creating')}
              type="submit"
            >
              {t('newSite.continue')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
