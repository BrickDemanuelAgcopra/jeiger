'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import {
  DM_CONTROLS,
  PROFILE_FIELD_VISIBILITIES,
  type DmControl,
  type ProfileFieldValueView,
  type ProfileFieldVisibility,
  type ProfilePrivacy,
  type ProfileView,
} from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { setFieldVisibility, updatePrivacy } from '@/actions/profile.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface PrivacyFormProps {
  readonly privacy: ProfilePrivacy;
  readonly fields: readonly ProfileFieldValueView[];
  readonly csrf: string;
}

/**
 * `PROF-5`: hide groups and interests, DM controls, field-level privacy.
 *
 * ## Field privacy has three audiences and DM control has four
 *
 * `public | matches | hidden` is exactly what the visibility column can
 * distinguish, and there is deliberately no `friends` — "adding an audience no
 * stored value can name would create a question nothing answers". The DM
 * control has four because `modules/social` knows what a friend is; this module
 * only stores the setting.
 *
 * ## A sensitive field defaults to hidden, and the screen shows that
 *
 * Ethnicity, orientation, religion and political views are forced to `hidden`
 * on a first answer regardless of what a catalogue says, so answering one does
 * not publish it. The control renders the stored value, which for those four is
 * `hidden` until somebody deliberately changes it.
 */
export function PrivacyForm({ privacy, fields, csrf }: PrivacyFormProps): React.JSX.Element {
  const t = useTranslations('profile.privacy');
  const [result, formAction, pending] = useActionState(updatePrivacy, undefined);

  const current = result?.ok === true ? (result.data as ProfileView).privacy : privacy;

  return (
    <div className="flex flex-col gap-8">
      <form action={formAction} className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}>
        <CsrfField token={csrf} />

        <fieldset className="flex flex-col gap-2">
          <legend className="type-h3">{t('visibilityHeading')}</legend>

          {(['hideGroups', 'hideInterests', 'hideStats', 'hideFromLeaderboard'] as const).map(
            (key) => (
              <label key={key} className="flex items-center gap-2 type-body-sm text-foreground">
                {/* An unchecked box submits nothing; the hidden input is the "off". */}
                <input type="hidden" name={`privacy.${key}`} value="false" />
                <input
                  type="checkbox"
                  name={`privacy.${key}`}
                  value="true"
                  defaultChecked={current[key]}
                />
                {t(`fields.${key}`)}
              </label>
            ),
          )}
        </fieldset>

        <fieldset className="flex flex-col gap-2">
          <legend className="type-h3">{t('dmHeading')}</legend>
          <p className="type-caption text-foreground-subtle">{t('dmHint')}</p>

          {DM_CONTROLS.map((option: DmControl) => (
            <label key={option} className="flex items-center gap-2 type-body-sm text-foreground">
              <input
                type="radio"
                name="privacy.dmControl"
                value={option}
                defaultChecked={current.dmControl === option}
              />
              {t(`dm.${option}`)}
            </label>
          ))}
        </fieldset>

        <FormError result={result} />

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? t('saving') : t('save')}
          </Button>
          {result?.ok === true ? (
            <output aria-live="polite" className="type-body-sm text-success">
              {t('saved')}
            </output>
          ) : null}
        </div>
      </form>

      <section
        aria-labelledby="field-privacy-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="field-privacy-heading" className="type-h3">
          {t('fieldHeading')}
        </h2>

        {fields.length === 0 ? (
          <p className="type-body-sm text-foreground-muted">{t('noAnswers')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {fields.map((field) => (
              <FieldVisibilityRow key={field.fieldKey} field={field} csrf={csrf} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function FieldVisibilityRow({
  field,
  csrf,
}: {
  readonly field: ProfileFieldValueView;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('profile.privacy');
  const [result, formAction, pending] = useActionState(setFieldVisibility, undefined);

  const current =
    result?.ok === true ? (result.data as ProfileFieldValueView).visibility : field.visibility;

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-3 py-2">
      <span className="flex-1 type-body-sm text-foreground">
        {field.fieldKey}
        {field.sensitive ? (
          <span className="ml-2 type-caption text-foreground-subtle">{t('sensitive')}</span>
        ) : null}
      </span>

      <form action={formAction} className="flex items-center gap-2">
        <CsrfField token={csrf} />
        <input type="hidden" name="fieldKey" value={field.fieldKey} />

        <fieldset className="flex items-center gap-2">
          <legend className="sr-only">{t('visibilityFor', { field: field.fieldKey })}</legend>

          {PROFILE_FIELD_VISIBILITIES.map((option: ProfileFieldVisibility) => (
            <label key={option} className="flex items-center gap-1 type-caption text-foreground">
              <input
                type="radio"
                name="visibility"
                value={option}
                defaultChecked={current === option}
              />
              {t(`visibility.${option}`)}
            </label>
          ))}
        </fieldset>

        <Button type="submit" size="sm" variant="secondary" disabled={pending}>
          {t('apply')}
        </Button>
      </form>

      <FormError result={result} />
    </li>
  );
}
