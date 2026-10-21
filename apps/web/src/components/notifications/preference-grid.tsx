'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import {
  NOTIFICATION_CHANNELS,
  isOptInCategory,
  notificationFamilyChannels,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationPreference,
} from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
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
 *
 * ## Consent is one family's switch, and only that family's (P90e · q742)
 *
 * `marketingOptIn` is stored per family, but only an opt-in family
 * (`isOptInCategory` — today `marketing`) reads it: there it is the consent
 * without which nothing in the family is sent, whatever the channels say
 * (`notificationPreferenceAllows`). On the six other families it has decided
 * nothing since P09, so a switch labelled "also send me offers about this" was
 * a promise nobody kept. Those rows no longer draw it; the stored value rides a
 * hidden field unchanged, so saving a family never rewrites what it cannot see.
 * The same goes for a channel no template in the family uses
 * (`notificationFamilyChannels`: no SMS for marketing or reviews).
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
  const optIn = isOptInCategory(preference.category);
  const offered = notificationFamilyChannels(preference.category);
  const current =
    result?.ok === true
      ? (result.data.find((entry) => entry.category === preference.category) ?? preference)
      : preference;

  return (
    <form
      action={formAction}
      className={glassPanel('flex flex-col gap-3 p-4')}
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

      {optIn ? (
        <div className="flex flex-col gap-1">
          <label className="flex items-center gap-2 type-body-sm font-medium text-foreground">
            <input type="hidden" name="marketingOptIn" value="false" />
            <input
              type="checkbox"
              name="marketingOptIn"
              value="true"
              defaultChecked={current.marketingOptIn}
            />
            {t('consent')}
          </label>
          <p className="type-caption text-foreground-muted">{t('consentHint')}</p>
        </div>
      ) : (
        // Decides nothing on this family (q742); kept as stored, never rewritten.
        <input type="hidden" name="marketingOptIn" value={String(current.marketingOptIn)} />
      )}

      <fieldset className="flex flex-wrap gap-4" disabled={transactional}>
        <legend className={optIn ? 'type-caption text-foreground-muted' : 'sr-only'}>
          {optIn ? t('consentChannelsLegend') : t('channelsLegend')}
        </legend>

        {NOTIFICATION_CHANNELS.map((channel) =>
          offered.includes(channel) ? (
            <label key={channel} className="flex items-center gap-2 type-body-sm text-foreground">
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
          ) : (
            // Nothing in this family is sent on it: kept as stored.
            <input
              key={channel}
              type="hidden"
              name={channel}
              value={String(current[channel as NotificationChannel])}
            />
          ),
        )}
      </fieldset>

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
