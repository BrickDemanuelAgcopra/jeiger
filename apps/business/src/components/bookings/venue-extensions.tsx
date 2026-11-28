'use client';

/**
 * Session extensions — TASK-243o (`RST-6`; PRD §12 q1430, q1431).
 *
 * On a booking's page: the extensions it already has (who pressed it, the new
 * end, and what the extra time added to the court payment or left owed), and —
 * while the booking is accepted and has not ended by the server's clock — a
 * form to extend it by a number of minutes. The API decides whether the same
 * lanes or courts are free for the extra time, turnaround included; a refusal
 * is worded here by its `reason` code (`refusal.*`), never by the API's English.
 */

import { useActionState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button, formatMoney, Input } from '@jeiger/ui';
import {
  VENUE_EXTENSION_MINUTES_MAX,
  VENUE_EXTENSION_MINUTES_MIN,
  VENUE_EXTENSION_MINUTES_STEP,
  VENUE_EXTENSION_REFUSALS,
  type VenueBookingExtension,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { extendBookingAction } from '@/actions/venue-booking.actions';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';

/** The refusal a result carries, when it is one this panel words. */
function refusalOf(state: ActionResult<null> | undefined): string | undefined {
  if (state === undefined || state.ok || state.code === undefined) return undefined;
  return (VENUE_EXTENSION_REFUSALS as readonly string[]).includes(state.code)
    ? state.code
    : undefined;
}

export function VenueExtensionsPanel({
  businessId,
  bookingId,
  extensions,
  open,
  timezone,
  csrfField,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly extensions: readonly VenueBookingExtension[];
  /** Accepted and not yet ended, by the server's clock. */
  readonly open: boolean;
  readonly timezone: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('bookings.extensions');
  const locale = useLocale();
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    extendBookingAction,
    IDLE,
  );
  const time = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const refusal = refusalOf(state);
  const minutesError =
    state === undefined || state.ok
      ? undefined
      : state.fieldErrors.find((error) => error.path === 'minutes')?.message;

  return (
    <div className="space-y-6">
      {extensions.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="space-y-3" data-testid="venue-extensions">
          {extensions.map((extension) => (
            <li key={extension.id} className="space-y-1 border-t border-border pt-3 text-sm">
              <p className="font-medium">
                {t('line', {
                  minutes: extension.minutes,
                  by: t(`by.${extension.by}`),
                  end: time(extension.newEnd),
                })}
              </p>
              {extension.amountMinor === null || extension.currency === null ? null : (
                <p className="text-foreground-muted">
                  {t(`payment.${extension.payment}`, {
                    amount: formatMoney(extension.amountMinor, extension.currency, locale),
                  })}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      {open ? (
        <form
          action={action}
          onSubmit={submitWithoutReset(action)}
          className="space-y-3"
          data-testid="venue-extension-form"
        >
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="bookingId" value={bookingId} />
          <p className="text-sm text-foreground-muted">{t('hint')}</p>
          <Input
            name="minutes"
            type="number"
            label={t('minutes')}
            hint={t('minutesHint', {
              min: VENUE_EXTENSION_MINUTES_MIN,
              max: VENUE_EXTENSION_MINUTES_MAX,
              step: VENUE_EXTENSION_MINUTES_STEP,
            })}
            min={VENUE_EXTENSION_MINUTES_MIN}
            max={VENUE_EXTENSION_MINUTES_MAX}
            step={VENUE_EXTENSION_MINUTES_STEP}
            defaultValue={30}
            error={minutesError}
            required
          />
          {refusal === undefined ? (
            state !== undefined && !state.ok && minutesError === undefined ? (
              <p role="alert" className="text-sm text-danger">
                {state.message}
              </p>
            ) : null
          ) : (
            <p role="alert" className="text-sm text-danger">
              {t(`refusal.${refusal}`)}
            </p>
          )}
          {state?.ok === true ? (
            <output className="block text-sm text-success">{t('extended')}</output>
          ) : null}
          <Button type="submit" loading={pending}>
            {t('extend')}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-foreground-muted">{t('closed')}</p>
      )}
    </div>
  );
}
