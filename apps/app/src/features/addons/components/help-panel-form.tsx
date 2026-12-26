import { CopyButton } from '@nibleaf/design-system/components/ui/copy-button';
import { SettingsSectionBody } from '@nibleaf/design-system/components/ui/settings-section';
import { Textarea } from '@nibleaf/design-system/components/ui/textarea';
import { useT } from '@nibleaf/i18n/react';
import { HELP_PANEL_MAX_ORIGINS } from '@nibleaf/shared/help-panel';
import { FormField } from '@/components/ui/form-field';
import { useProject } from '@/hooks/api';
import { useSiteRoot } from '@/hooks/use-site-root';
import { isolate } from '@/lib/bidi';
import { validateOnBlurThenChange } from '@/lib/forms/field-errors';
import { helpPanelConfig, helpPanelProblem, helpPanelValues, settingsDecision } from '../model/addons';
import { AddonFormFrame, type AddonFormProps, settingsReason, useAddonDraft } from './addon-settings-form';

/** The websites that may show the docs and, once one is saved, the code to add to them. */
export function HelpPanelForm(props: AddonFormProps) {
  const t = useT();
  const { form, draft, formProps } = useAddonDraft(props, helpPanelValues, helpPanelConfig);
  const disabled = settingsDecision(props.addon, props.status).kind !== 'allowed';
  const check = (value: string) => {
    const problem = helpPanelProblem(value);
    if (!problem) return;
    return problem.kind === 'tooMany'
      ? t('settings.addons.helpPanel.tooMany', { count: HELP_PANEL_MAX_ORIGINS })
      : t('settings.addons.helpPanel.invalid', { website: isolate(problem.website) });
  };
  return (
    <AddonFormFrame addon={props.addon} draft={draft} formProps={formProps} reason={settingsReason(t, props)}>
      <form.Field name="websites" validators={validateOnBlurThenChange(check)}>
        {(field) => (
          <FormField<string> field={field} label={t('settings.addons.helpPanel.websites')} layout="stacked">
            {({ controlProps, value, onValueChange }) => (
              <Textarea
                {...controlProps}
                autoCapitalize="off"
                autoComplete="off"
                dir="ltr"
                disabled={disabled}
                inputMode="url"
                onChange={(event) => onValueChange(event.target.value)}
                placeholder="https://app.example.com"
                rows={3}
                spellCheck={false}
                value={value}
              />
            )}
          </FormField>
        )}
      </form.Field>
      {helpPanelValues(props.addon.config).websites ? <EmbedCode projectId={props.projectId} /> : null}
    </AddonFormFrame>
  );
}

function EmbedCode({ projectId }: { projectId: string }) {
  const t = useT();
  const { data: project } = useProject(projectId);
  const root = new URL(useSiteRoot(projectId), window.location.origin).href.replace(/\/$/, '');
  const code = `<script src="${root}/embed.js" defer referrerpolicy="strict-origin"></script>`;
  return (
    <SettingsSectionBody>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <p className="font-medium text-sm">{t('settings.addons.helpPanel.code')}</p>
          <CopyButton
            copiedLabel={t('settings.aiAssistants.copied')}
            failedLabel={t('settings.apiKeys.copyFailed')}
            label={t('settings.addons.helpPanel.copyCode')}
            value={code}
          />
        </div>
        <pre className="overflow-x-auto rounded-lg bg-muted px-3 py-2.5 font-mono text-xs" dir="ltr">
          <code>{code}</code>
        </pre>
        {project?.config?.visibility === 'private' ? <p className="text-muted-foreground text-sm">{t('settings.addons.helpPanel.private')}</p> : null}
      </div>
    </SettingsSectionBody>
  );
}
