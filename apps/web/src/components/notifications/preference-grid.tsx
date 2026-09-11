'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import {
  NOTIFICATION_CHANNELS,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationPreference,
} from '@jeiger/contracts';

import { saveNotificationPreference } from '@/actions/notification.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { TRANSACTIONAL_CATEGORY } from '@/lib/notification-families';

export interface PreferenceGridProps {
  readonly preferences: readonly NotificationPreference[];
  readonly csrf: string;
}

/**
 * Per-category channel switches — `NOT-1`, feature map §32.
 *
 * ## One family per form, because that is what the API takes
 *
 * "A full-document write from a stale screen would silently revert a change
 * made on another device." So each family is its own `<form>` carrying its own
 * five switches, and saving one cannot touch another.
 *
 * ## Every checkbox is paired with a hidden `false`
 *
 * An unchecked checkbox submits nothing at all, which a `.strict()` schema
 * expecting five booleans reads as four fields and a missing one. The hidden
 * input before it means "off" arrives as `false` rather than as absence, and
 * `flag()` takes the last value — which is the checked one when it is checked.
 *
 * ## The Account family's switches are shown as inapplicable, not as controls
 *
 * Only that family is `transactional`, and a transactional template ignores
 * these settings entirely. Rendering switches that quietly do nothing would be
 * a promise the engine does not keep.
 */
export function PreferenceGrid({ preferences, csrf }: PreferenceGridProps): React.JSX.Element {
  const t = useTranslations('settings.notifications');

  return (
    <div className="flex flex-col gap-6">
      {preferences.map((preference) => (
        <FamilyRow key={preference.category} preference={preference} csrf={csrf} />
      ))}

      <p className="type-caption text-foreground-subtle">{t('transactionalNote')}</p>
    </div>
  );
}

function FamilyRow({
  preference,
  csrf,
}: {
  readonly preference: NotificationPreference;
  readonly csrf: string;
}): React.JSX.Element {
  const t = useTranslations('settings.notifications');
  const [result, formAction, pending] = useActionState(saveNotificationPreference, undefined);

  const transactional = preference.category === TRANSACTIONAL_CATEGORY;
  const current =
    result?.ok === true
      ? (result.data.find((entry) => entry.category === preference.category) ?? preference)
      : preference;

  return (
    <form
      action={formAction}
      className="flex flex-col gap-3 rounded-lg border border-border p-4"
      aria-labelledby={`family-${preference.category}`}
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="category" value={preference.category} />

      <h3 id={`family-${preference.category}`} className="type-h3">
        {t(`families.${preference.category}` as `families.${NotificationCategory}`)}
      </h3>

      {transactional ? (
        <p className="type-body-sm text-foreground-muted">{t('alwaysSent')}</p>
      ) : null}

      <fieldset className="flex flex-wrap gap-4" disabled={transactional}>
        <legend className="sr-only">{t('channelsLegend')}</legend>

        {NOTIFICATION_CHANNELS.map((channel) => (
          <label
            key={channel}
            className="flex items-center gap-2 type-body-sm text-foreground"
          >
            {/* See the header: an unchecked box submits nothing. */}
            <input type="hidden" name={channel} value="false" />
            <input
              type="checkbox"
              name={channel}
              value="true"
              defaultChecked={current[channel as NotificationChannel]}
            />
            {t(`channels.${channel}` as `channels.${NotificationChannel}`)}
          </label>
        ))}
      </fieldset>

      {transactional ? null : (
        <label className="flex items-center gap-2 type-body-sm text-foreground">
          <input type="hidden" name="marketingOptIn" value="false" />
          <input
            type="checkbox"
            name="marketingOptIn"
            value="true"
            defaultChecked={current.marketingOptIn}
          />
          {t('marketing')}
        </label>
      )}

      <FormError result={result} />

      {transactional ? null : (
        <div className="flex items-center gap-3">
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? t('saving') : t('save')}
          </Button>
          {result?.ok === true ? (
            <output aria-live="polite" className="type-caption text-success">
              {t('saved')}
            </output>
          ) : null}
        </div>
      )}
    </form>
  );
}
