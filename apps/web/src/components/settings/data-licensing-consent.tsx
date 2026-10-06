'use client';

/**
 * The data licensing consent switch (TASK-106r · `MON-3`; PRD §12 q1117,
 * q1118).
 *
 * ## What the switch shows is whether you are counted, not what you said
 *
 * `included` is the API's own answer to "would a release made now count
 * me?" — `dataLicensingIncludes(basis, granted)` — so under `opt_in` a person
 * who never answered sees it off, and under `opt_out` sees it on. Turning it
 * stores the answer the switch now shows (on = yes), so what you see after
 * saving is always what you said. The sentence under it says which: an
 * answer you gave, or the rule for people who have not answered.
 *
 * ## What it cannot do
 *
 * A release already made is not recalled by saying no later — it names
 * nobody — and the page says so (q1118). Saying no takes you out of every
 * release made after it.
 *
 * ## A form, so it works without JavaScript
 *
 * The Date Mode toggle's shape: the switch submits on change, and a submit
 * button stands in for it with scripting off. A privacy answer that needs
 * JavaScript to withdraw is one somebody cannot withdraw.
 */

import { useActionState, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Switch } from '@jeiger/ui';
import type { DataLicensingConsent } from '@jeiger/contracts';

import { setDataLicensingConsentAction } from '@/actions/data-licensing.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface DataLicensingConsentSwitchProps {
  readonly csrf: string;
  readonly initial: DataLicensingConsent;
}

/** Which sentence explains the switch: the person's own answer, or the rule for silence. */
export function consentStateOf(
  consent: Pick<DataLicensingConsent, 'granted' | 'basis'>,
): 'said_yes' | 'said_no' | 'silent_opt_in' | 'silent_opt_out' {
  if (consent.granted === true) return 'said_yes';
  if (consent.granted === false) return 'said_no';
  return consent.basis === 'opt_in' ? 'silent_opt_in' : 'silent_opt_out';
}

export function DataLicensingConsentSwitch({
  csrf,
  initial,
}: DataLicensingConsentSwitchProps): React.JSX.Element {
  const t = useTranslations('settings.dataLicensing');
  const [result, formAction] = useActionState<
    ActionResult<DataLicensingConsent> | undefined,
    FormData
  >(setDataLicensingConsentAction, undefined);
  // Radix's switch is a button with a hidden input beside it, so the form is a ref.
  const form = useRef<HTMLFormElement>(null);

  // The action's answer wins once there is one; no optimistic state, so a
  // refused change never looks like it was kept.
  const current = result?.ok === true ? result.data : initial;
  const state = consentStateOf(current);

  return (
    <div className="flex flex-col gap-3">
      <FormError result={result} />
      <form ref={form} action={formAction} className="flex flex-col gap-3">
        <CsrfField token={csrf} />
        <Switch
          // Remount on a stored change so the uncontrolled switch shows the answer.
          // A refusal remounts it too, back to the stored answer.
          key={`${String(current.included)}-${current.decidedAt ?? 'never'}-${result?.ok === false ? 'refused' : ''}`}
          name="granted"
          defaultChecked={current.included}
          label={t('label')}
          data-testid="data-licensing-consent"
          onCheckedChange={() => {
            // After Radix has updated its hidden input, or the old value posts.
            queueMicrotask(() => form.current?.requestSubmit());
          }}
        />
        <noscript>
          <Button type="submit">{t('save')}</Button>
        </noscript>
      </form>
      <p
        className="type-body-sm text-foreground-muted"
        data-testid="data-licensing-consent-state"
        data-state={state}
      >
        {t(`states.${state}`)}
      </p>
      <p className="type-caption text-foreground-subtle">{t('afterwards')}</p>
    </div>
  );
}
